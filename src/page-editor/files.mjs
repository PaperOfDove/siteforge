/**
 * 文件读取与多文件保存事务：
 *  - 安全路径（白名单 + 规范化 + 真实路径/符号链接拒绝）
 *  - UTF-8/BOM/EOL/frontmatter 只读与字节保真（源码为唯一事实源）
 *  - 保存请求校验（大小/扩展名/契约/frontmatter/site.json 白名单键/托管 CSS）
 *  - 基线哈希冲突检测、显式覆盖（expected）、幂等 requestId、保存前快照、
 *    journal + 原子写 + 回读校验 + 补偿恢复、写后自动清理旧快照。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError, sha256,
} from '../util.mjs';
import { detectSensitiveContent } from '../projects.mjs';
import {
  DEFAULT_BRAND_FILE, findFrontmatterSpan, detectSiteImport, validateContract, buildBlockTree,
} from './contract.mjs';
import {
  checkCssBalance, ensureManagedCss,
} from './managed-css.mjs';
import {
  BRAND_WRITABLE_KEYS, MANAGED_CSS_REL, GLOBAL_CSS_REL, MAX_BYTES,
  BLOCKED_DIR_PARTS, publicPages,
} from './policy.mjs';
import {
  normalizeRel, resolveSafePath, ensureSafeParent, computeFileState, fireFailpoint,
  beginWrite, defaultIdempotency, assertSiteId, isSafeRelativeRel, executeJournaledWrite,
} from './tx.mjs';
import { createSnapshot, cleanupSnapshots } from './snapshots.mjs';

const BOM = Buffer.from([0xEF, 0xBB, 0xBF]);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/* ------------------------------------------------------------------ */
/* 错误与工具                                                          */
/* ------------------------------------------------------------------ */

export function pathDeniedError(check) {
  const reason = check?.reason || check?.code || 'NOT_IN_WHITELIST';
  if (check?.code === 'LEVEL_READ_ONLY') {
    return new HttpError(403, '当前站点层级仅只读，不支持编辑', 'LEVEL_READ_ONLY', { reason });
  }
  return new HttpError(403, `路径不在可写白名单或已被禁止（${reason}）`, 'PATH_FORBIDDEN', { reason });
}

function fail(status, message, code, details) {
  return new HttpError(status, message, code, details);
}

export function detectBom(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 3
    && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF;
}

export function detectEol(text) {
  const s = String(text ?? '');
  const crlf = (s.match(/\r\n/g) || []).length;
  const bareLf = (s.replace(/\r\n/g, '').match(/\n/g) || []).length;
  return crlf > bareLf ? '\r\n' : '\n';
}

function decodeUtf8Text(buffer) {
  if (detectBom(buffer)) {
    const body = buffer.subarray(3);
    if (body.includes(0)) return { ok: false, reason: 'BINARY_CONTENT' };
    try { return { ok: true, text: UTF8_DECODER.decode(body), bom: true }; } catch { return { ok: false, reason: 'INVALID_ENCODING', bom: true }; }
  }
  if (buffer.includes(0)) return { ok: false, reason: 'BINARY_CONTENT' };
  try { return { ok: true, text: UTF8_DECODER.decode(buffer), bom: false }; } catch { return { ok: false, reason: 'INVALID_ENCODING', bom: false }; }
}

function readMtimeMs(abs) {
  try { return fs.statSync(abs).mtimeMs; } catch { return 0; }
}

/* ------------------------------------------------------------------ */
/* 读取                                                                */
/* ------------------------------------------------------------------ */

/**
 * 读取一个可写白名单内的文本文件（只读接口与保存基线共用）。
 * 不泄露绝对路径；不可解码/二进制文件返回 readOnly:true + content:null。
 */
export async function readEditableFile(site, policy, rawRel, options = {}) {
  const rel = normalizeRel(rawRel);
  const check = policy.classify(rel);
  if (!check.allowed) throw pathDeniedError(check);
  const resolved = await resolveSafePath(site.path, rel, { mustExist: false });
  const base = {
    rel,
    kind: check.kind,
    exists: false,
    content: null,
    sha256: null,
    size: 0,
    mtimeMs: 0,
    eol: '\n',
    bom: false,
    frontmatterSpan: null,
    siteImport: false,
    readOnly: true,
    reason: 'NOT_FOUND',
    maxBytes: check.maxBytes,
    managed: Boolean(check.managed),
    tokens: Boolean(check.tokens),
    baseline: null,
    rules: {
      kind: check.kind,
      maxBytes: check.maxBytes,
      managed: Boolean(check.managed),
      tokens: Boolean(check.tokens),
      frontmatterLocked: check.kind === 'astro',
      editable: false,
    },
  };
  if (!resolved.exists) return base;
  let buffer;
  try { buffer = await fsp.readFile(resolved.abs); } catch (e) {
    if (e?.code === 'ENOENT') return base;
    throw e;
  }
  const mtimeMs = readMtimeMs(resolved.abs);
  const hash = sha256(buffer);
  const size = buffer.length;
  const baseline = { sha256: hash, size, mtimeMs };
  const decoded = decodeUtf8Text(buffer);
  const overSize = size > check.maxBytes;
  if (!decoded.ok) {
    return {
      ...base,
      exists: true,
      sha256: hash,
      size,
      mtimeMs,
      bom: Boolean(decoded.bom),
      readOnly: true,
      reason: decoded.reason,
      baseline,
      rules: { ...base.rules, editable: false },
    };
  }
  const content = decoded.text;
  let frontmatterSpan = null;
  let siteImport = false;
  if (check.kind === 'astro') {
    const fm = findFrontmatterSpan(content);
    if (fm) frontmatterSpan = { start: fm.start, end: fm.end, sha256: fm.sha256, unterminated: Boolean(fm.unterminated) };
    try { siteImport = detectSiteImport(rel, content, policy.brandFile || DEFAULT_BRAND_FILE); } catch { siteImport = false; }
  }
  return {
    ...base,
    exists: true,
    content,
    sha256: hash,
    size,
    mtimeMs,
    eol: detectEol(content),
    bom: decoded.bom,
    frontmatterSpan,
    siteImport,
    readOnly: overSize,
    reason: overSize ? 'FILE_TOO_LARGE' : '',
    baseline,
    rules: { ...base.rules, editable: !overSize },
  };
}

/** POST files/read：按需读取白名单文件（≤16 个、总量 ≤4MB） */
export async function readFilesBatch({ site, policy, paths }) {
  if (!Array.isArray(paths) || paths.length < 1) throw fail(400, 'paths 必须为非空数组', 'INVALID_PATHS');
  if (paths.length > policy.rules.maxReadFiles) throw fail(400, `一次最多读取 ${policy.rules.maxReadFiles} 个文件`, 'TOO_MANY_PATHS');
  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const raw of paths) {
    if (typeof raw !== 'string') throw fail(400, 'paths 元素必须为字符串', 'INVALID_PATHS');
    const rel = normalizeRel(raw);
    if (seen.has(rel)) throw fail(400, `路径重复：${rel}`, 'DUPLICATE_PATH');
    seen.add(rel);
    const check = policy.classify(rel);
    if (!check.allowed) throw pathDeniedError(check);
    const file = await readEditableFile(site, policy, rel);
    totalBytes += file.size || 0;
    if (totalBytes > MAX_BYTES.readTotal) throw fail(413, '读取内容总量超过 4MB 上限', 'READ_TOO_LARGE');
    files.push(file);
  }
  return { files, totalBytes };
}

/* ------------------------------------------------------------------ */
/* 页面数据拼装（page/open）                                           */
/* ------------------------------------------------------------------ */

export async function openPageData({ site, policy, analysis, pageId }) {
  const id = String(pageId || '');
  if (!id || id.length > 400) throw fail(400, '缺少 pageId', 'INVALID_PAGE_ID');
  const page = (analysis.pages || []).find((item) => item.id === id);
  if (!page) throw fail(404, '页面不存在或不在可编辑范围内', 'PAGE_NOT_FOUND');
  const rels = [];
  const addRel = (rel) => { if (rel && !rels.includes(rel)) rels.push(rel); };
  if (page.kind === 'page-type') {
    for (const rel of page.files || []) addRel(rel);
  } else {
    addRel(page.rel);
    if (page.kind === 'page') {
      const layout = (analysis.pages || []).find((item) => item.kind === 'layout' && /\/Base\.astro$/i.test(item.rel))
        || (analysis.pages || []).find((item) => item.kind === 'layout');
      if (layout) addRel(layout.rel);
    }
  }
  for (const item of analysis.editableFiles || []) {
    if (item.kind === 'css' || item.kind === 'brand') addRel(item.rel);
  }
  if (['L1', 'L1-old', 'L2a'].includes(analysis.supportLevel)) {
    if (policy.isAllowed(MANAGED_CSS_REL)) addRel(MANAGED_CSS_REL);
    if (policy.isAllowed(GLOBAL_CSS_REL)) addRel(GLOBAL_CSS_REL);
  }

  const files = [];
  const warnings = [...(page.warnings || [])];
  for (const rel of rels) {
    const check = policy.classify(rel);
    if (!check.allowed) continue;
    try {
      files.push(await readEditableFile(site, policy, rel));
    } catch (e) {
      if (e instanceof HttpError && (e.status === 403 || e.status === 400)) {
        warnings.push({ code: 'RELATED_FILE_UNREADABLE', rel, message: e.message });
        continue;
      }
      throw e;
    }
  }

  // 区块树：页面/布局（及 page-type 的全部文件）的区块汇总
  const duplicateIds = new Set(analysis.duplicateBlockIds || []);
  const blocks = [];
  const blockRels = page.kind === 'page-type' ? (page.files || []) : [page.rel, ...(page.kind === 'page' ? ((analysis.pages || []).filter((p) => p.kind === 'layout' && /\/Base\.astro$/i.test(p.rel)).map((p) => p.rel)) : [])];
  const seenBlockRel = new Set();
  for (const rel of blockRels) {
    if (seenBlockRel.has(rel)) continue;
    seenBlockRel.add(rel);
    const parsed = analysis.parsedFiles?.get(rel);
    if (!parsed) continue;
    const shared = rel.startsWith('src/layouts/') || rel.startsWith('src/components/');
    for (const block of parsed.blocks) {
      const isDup = duplicateIds.has(block.blockId) || block.duplicate;
      blocks.push({
        ...block,
        shared,
        impact: shared ? 'site' : 'page',
        duplicate: Boolean(isDup),
        allowedOps: isDup ? [] : block.allowedOps,
        fields: block.fields,
        binds: block.binds,
        images: block.images,
      });
    }
  }
  return {
    page: publicPages({ pages: [page] })[0],
    files,
    blocks,
    blockTree: buildBlockTree(blocks),
    duplicateBlockIds: [...duplicateIds],
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 保存校验                                                            */
/* ------------------------------------------------------------------ */

function assertRequestId(requestId) {
  const value = typeof requestId === 'string' ? requestId.trim() : '';
  if (!value || value.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw fail(400, '缺少或非法的 requestId（1-128 位字母数字/._:-）', 'INVALID_REQUEST_ID');
  }
  return value;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 校验 site.json 结构（纯语法/形状；字段白名单在租约内与磁盘对比） */
export function validateBrandShape(content) {
  let data;
  try { data = JSON.parse(content); } catch {
    throw fail(400, '站点信息不是合法 JSON', 'INVALID_BRAND');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw fail(400, '站点信息必须是 JSON 对象', 'INVALID_BRAND');
  }
  for (const key of ['title', 'description', 'author', 'brand', 'footer', 'github', 'email', 'url']) {
    if (data[key] !== undefined && typeof data[key] !== 'string') {
      throw fail(400, `站点信息字段 ${key} 必须为字符串`, 'INVALID_BRAND');
    }
  }
  for (const key of ['title', 'description', 'author', 'brand', 'footer', 'github', 'email', 'url']) {
    if (typeof data[key] === 'string' && data[key].length > 4000) {
      throw fail(400, `站点信息字段 ${key} 过长`, 'INVALID_BRAND');
    }
  }
  if (data.nav !== undefined) {
    if (!Array.isArray(data.nav)) throw fail(400, '导航格式不合法（需为数组）', 'INVALID_BRAND');
    if (data.nav.length > 40) throw fail(400, '导航项过多', 'INVALID_BRAND');
    for (const item of data.nav) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw fail(400, '导航项格式不合法', 'INVALID_BRAND');
      }
      if (typeof item.label !== 'string' || !item.label.trim()) {
        throw fail(400, '导航项缺少 label', 'INVALID_BRAND');
      }
      if (item.label.length > 30) throw fail(400, '导航 label 不能超过 30 个字符', 'INVALID_BRAND');
      if (item.href !== undefined && typeof item.href !== 'string') {
        throw fail(400, '导航 href 必须为字符串', 'INVALID_BRAND');
      }
      if (typeof item.href === 'string' && item.href.length > 2048) {
        throw fail(400, '导航 href 过长', 'INVALID_BRAND');
      }
    }
  }
  if (data.about !== undefined) {
    if (typeof data.about === 'string') {
      if (data.about.length > 8000) throw fail(400, 'about 内容过长', 'INVALID_BRAND');
    } else if (Array.isArray(data.about)) {
      if (data.about.length > 100) throw fail(400, 'about 段落过多', 'INVALID_BRAND');
      for (const para of data.about) {
        if (typeof para !== 'string') throw fail(400, 'about 段落必须为字符串', 'INVALID_BRAND');
        if (para.length > 4000) throw fail(400, 'about 段落过长', 'INVALID_BRAND');
      }
    } else {
      throw fail(400, 'about 必须为字符串或字符串数组', 'INVALID_BRAND');
    }
  }
  return data;
}

function brandFieldLockCheck(submitted, current) {
  const allowed = new Set(BRAND_WRITABLE_KEYS);
  const keys = new Set([...Object.keys(submitted || {}), ...Object.keys(current || {})]);
  for (const key of keys) {
    const a = submitted ? submitted[key] : undefined;
    const b = current ? current[key] : undefined;
    if (stableStringify(a) === stableStringify(b)) continue;
    if (!allowed.has(key)) {
      throw fail(409, `站点信息字段 ${key} 不允许通过页面编辑器修改`, 'FIELD_LOCKED', { field: key });
    }
  }
}

/** 收集同站点其它页面/布局源文件，用于保存时全站区块 ID 唯一性校验 */
async function collectContractPeers(sitePath, policy, excludeRels) {
  const peers = [];
  const exclude = new Set(excludeRels);
  const roots = [];
  const level = policy?.supportLevel || policy?.level;
  if (level === 'L1' || level === 'L1-old' || level === 'L2a') {
    roots.push('src/pages', 'src/layouts');
    if (level === 'L2a') roots.push('src/components');
  } else if (level === 'L2b') {
    roots.push('');
  }
  const walk = async (absDir, relPrefix, depth) => {
    if (peers.length >= 400 || depth > 8) return;
    let entries;
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (BLOCKED_DIR_PARTS.has(entry.name.toLowerCase())) continue;
        if (level === 'L2b' && ['dist', 'build', '_site', 'out', 'public', 'node_modules'].includes(entry.name.toLowerCase())) continue;
        await walk(path.join(absDir, entry.name), rel, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.posix.extname(entry.name).toLowerCase();
        const want = level === 'L2b' ? ['.html'] : ['.astro'];
        if (!want.includes(ext)) continue;
        if (exclude.has(rel)) continue;
        if (rel.length > 260) continue;
        try {
          const st = await fsp.stat(path.join(absDir, entry.name));
          if (st.size > 1024 * 1024) continue;
          const content = await fsp.readFile(path.join(absDir, entry.name), 'utf8');
          peers.push({ rel, content });
        } catch { /* skip unreadable */ }
      }
    }
  };
  for (const root of roots) {
    if (!root) await walk(sitePath, '', 0);
    else await walk(path.join(sitePath, root), root, 0);
  }
  return peers;
}

/**
 * 多文件保存事务（保存 / 未来模板应用共用核心）。
 * request: { requestId, lockId, files:[{rel, content, baseline:{sha256,size}|null}], mode:'normal'|'overwrite', expected?, note? }
 * options: { homeDir, lockCheck, lease, failpoint, idempotencyCache, now, keepRecent/keepDays/minKeep, pageId }
 */
export async function saveFilesTransaction(site, policy, request, options = {}) {
  const siteId = assertSiteId(site?.id);
  const homeDir = options.homeDir;
  const nowFn = typeof options.now === 'function' ? options.now : () => (typeof options.now === 'number' ? options.now : Date.now());
  const requestId = assertRequestId(request?.requestId);
  const mode = request?.mode === undefined ? 'normal' : request.mode;
  if (!['normal', 'overwrite'].includes(mode)) throw fail(400, 'mode 必须为 normal 或 overwrite', 'INVALID_MODE');
  const note = request?.note === undefined ? '' : String(request.note);
  if (note.length > 500) throw fail(400, 'note 过长（上限 500 字符）', 'INVALID_NOTE');
  const expected = request?.expected && typeof request.expected === 'object' && !Array.isArray(request.expected)
    ? request.expected : {};
  if (request?.expected !== undefined && (typeof request.expected !== 'object' || request.expected === null || Array.isArray(request.expected))) {
    throw fail(400, 'expected 必须为对象', 'INVALID_EXPECTED');
  }
  if (!Array.isArray(request?.files) || request.files.length < 1) {
    throw fail(400, 'files 必须为非空数组', 'INVALID_FILES');
  }
  if (request.files.length > policy.rules.maxSaveFiles) {
    throw fail(400, `一次最多保存 ${policy.rules.maxSaveFiles} 个文件`, 'TOO_MANY_FILES');
  }

  // —— 第 1 步：请求校验（路径/白名单/大小/扩展名/重复 rel/纯内容规则）——
  const seenRels = new Set();
  let totalBytes = 0;
  const prepared = [];
  for (const rawFile of request.files) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      throw fail(400, 'files 元素必须为对象', 'INVALID_FILES');
    }
    for (const key of Object.keys(rawFile)) {
      if (!['rel', 'kind', 'content', 'baseline'].includes(key)) {
        throw fail(400, `files 元素包含未知字段：${key}`, 'INVALID_FIELD');
      }
    }
    if (typeof rawFile.rel !== 'string') throw fail(400, 'rel 必须为字符串', 'INVALID_PATH');
    const rel = normalizeRel(rawFile.rel);
    if (seenRels.has(rel)) throw fail(400, `文件重复：${rel}`, 'DUPLICATE_REL');
    seenRels.add(rel);
    const check = policy.classify(rel);
    if (!check.allowed) throw pathDeniedError(check);
    if (rawFile.kind !== undefined) {
      if (typeof rawFile.kind !== 'string' || !['astro', 'html', 'css', 'brand'].includes(rawFile.kind)) {
        throw fail(400, 'kind 不合法', 'INVALID_KIND');
      }
    }
    if (typeof rawFile.content !== 'string') throw fail(400, `${rel} 的 content 必须为字符串`, 'INVALID_CONTENT');
    if (rawFile.content.includes('\0')) throw fail(400, `${rel} 包含 NUL 字符`, 'INVALID_CONTENT');
    let baseline;
    if (rawFile.baseline === null) baseline = null;
    else if (rawFile.baseline && typeof rawFile.baseline === 'object' && !Array.isArray(rawFile.baseline)) {
      const sha = rawFile.baseline.sha256;
      if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
        throw fail(400, `${rel} 的 baseline.sha256 不合法`, 'INVALID_BASELINE');
      }
      const size = rawFile.baseline.size;
      if (size !== undefined && (!Number.isInteger(size) || size < 0)) {
        throw fail(400, `${rel} 的 baseline.size 不合法`, 'INVALID_BASELINE');
      }
      baseline = { sha256: sha, size: size === undefined ? 0 : size };
    } else {
      throw fail(400, `${rel} 缺少 baseline（现有文件需 sha256/size，新建文件传 null）`, 'INVALID_BASELINE');
    }
    const contentBytes = Buffer.byteLength(rawFile.content, 'utf8');
    if (contentBytes > check.maxBytes) {
      throw fail(413, `${rel} 超过大小上限（${Math.floor(check.maxBytes / 1024)} KB）`, 'FILE_TOO_LARGE', { rel, maxBytes: check.maxBytes });
    }
    totalBytes += contentBytes;
    if (totalBytes > MAX_BYTES.request) {
      throw fail(413, '保存请求体超过 2MB 上限', 'PAYLOAD_TOO_LARGE');
    }

    // 纯内容校验/规范化
    let finalContent = rawFile.content;
    let brandData = null;
    if (check.kind === 'brand') {
      brandData = validateBrandShape(finalContent);
    } else if (check.kind === 'css') {
      const balance = checkCssBalance(finalContent);
      if (!balance.ok) {
        throw fail(400, `${rel} CSS 校验失败：${balance.errors[0].message}`, 'CSS_INVALID', { errors: balance.errors, rel });
      }
      if (check.managed || rel === MANAGED_CSS_REL) {
        finalContent = ensureManagedCss(finalContent);
      }
    }
    prepared.push({
      rel, kind: check.kind, check, baseline, submittedContent: rawFile.content,
      finalContent, brandData,
    });
  }

  // —— 幂等入口：同一 requestId 进行中 → 409 IN_PROGRESS；已完成 → 返回缓存结果 ——
  const cache = options.idempotencyCache || defaultIdempotency;
  const ticket = cache.begin(`save:${siteId}:${requestId}`);
  if (ticket.hit) return ticket.result;

  let session = null;
  try {
    // —— 第 2 步：写锁校验 + 获取站点租约 ——
    session = beginWrite({ siteId, lockId: request?.lockId, label: '保存', lockCheck: options.lockCheck, lease: options.lease });

    // —— 第 3 步：冲突检查（在租约内重新读取磁盘）——
    const diskStates = new Map();
    const conflicts = [];
    for (const item of prepared) {
      const resolved = await resolveSafePath(site.path, item.rel, { mustExist: false });
      if (!resolved.exists) {
        // 新建文件只允许在已存在的合法父目录下进行
        await ensureSafeParent(site.path, item.rel);
      }
      const state = resolved.exists ? await computeFileState(resolved.abs) : { exists: false, buffer: null, sha256: null, size: 0 };
      const mtimeMs = resolved.exists ? readMtimeMs(resolved.abs) : 0;
      const disk = {
        exists: state.exists,
        sha256: state.exists ? state.sha256 : null,
        size: state.exists ? state.size : 0,
        mtimeMs,
      };
      diskStates.set(item.rel, { ...state, mtimeMs, abs: resolved.abs, disk });
      let conflictReason = '';
      if (!item.baseline) {
        if (disk.exists) conflictReason = 'created';
      } else if (!disk.exists) {
        conflictReason = 'deleted';
      } else if (disk.sha256 !== item.baseline.sha256) {
        conflictReason = 'modified';
      }
      if (!conflictReason) continue;
      if (mode === 'overwrite') {
        const hasExpected = Object.prototype.hasOwnProperty.call(expected, item.rel);
        const exp = expected[item.rel];
        const expMatches = hasExpected && (disk.exists
          ? exp === disk.sha256
          : (exp === null || exp === '' || exp === undefined));
        if (expMatches) continue;
      }
      conflicts.push({
        rel: item.rel,
        reason: conflictReason,
        baselineSha: item.baseline ? item.baseline.sha256 : null,
        disk,
      });
    }
    if (conflicts.length) {
      throw fail(409, '文件已被外部修改，请先处理冲突后再保存', 'CONFLICT', {
        conflicts,
        diskTime: new Date().toISOString(),
      });
    }

    // —— 第 3.5 步：依赖磁盘当前内容的语义校验（frontmatter 只读 / 契约 / brand 白名单 / 托管 CSS）——
    for (const item of prepared) {
      const state = diskStates.get(item.rel);
      if (item.kind === 'astro' && state.exists) {
        const diskDecoded = decodeUtf8Text(state.buffer);
        if (!diskDecoded.ok) {
          throw fail(409, `${item.rel} 源文件编码异常，无法校验 frontmatter`, 'FRONTMATTER_LOCKED', { rel: item.rel });
        }
        const diskFm = findFrontmatterSpan(diskDecoded.text);
        const submittedText = item.submittedContent.startsWith('\uFEFF')
          ? item.submittedContent.slice(1) : item.submittedContent;
        const subFm = findFrontmatterSpan(submittedText);
        const same = (!diskFm && !subFm) || (diskFm && subFm && diskFm.raw === subFm.raw && Boolean(diskFm.unterminated) === Boolean(subFm.unterminated));
        if (!same) {
          throw fail(409, `${item.rel} 的 frontmatter 区不可修改（只读）`, 'FRONTMATTER_LOCKED', { rel: item.rel });
        }
      }
      if (item.kind === 'brand') {
        let currentData = {};
        if (state.exists) {
          const decoded = decodeUtf8Text(state.buffer);
          if (!decoded.ok) throw fail(409, '站点信息文件编码异常，无法校验字段白名单', 'BRAND_CORRUPT');
          try { currentData = JSON.parse(decoded.text); } catch {
            throw fail(409, '站点信息文件损坏，无法校验字段白名单', 'BRAND_CORRUPT');
          }
          if (!currentData || typeof currentData !== 'object' || Array.isArray(currentData)) {
            throw fail(409, '站点信息文件损坏，无法校验字段白名单', 'BRAND_CORRUPT');
          }
        }
        brandFieldLockCheck(item.brandData, currentData);
      }
    }

    const textFiles = prepared.filter((item) => item.kind === 'astro' || item.kind === 'html');
    if (textFiles.length) {
      const peerExclude = new Set(prepared.map((item) => item.rel));
      const peers = await collectContractPeers(site.path, policy, peerExclude);
      const validation = validateContract({
        files: textFiles.map((item) => ({ rel: item.rel, content: item.submittedContent })),
        existing: peers,
        brandFile: policy.brandFile || DEFAULT_BRAND_FILE,
      });
      if (!validation.ok) {
        const dup = validation.errors.find((e) => e.code === 'BLOCK_ID_DUPLICATE');
        if (dup) {
          throw fail(409, dup.message, 'BLOCK_ID_DUPLICATE', { errors: validation.errors, blockId: dup.blockId });
        }
        const first = validation.errors[0];
        throw fail(400, first?.message || '区块契约校验失败', first?.code || 'CONTRACT_INVALID', { errors: validation.errors });
      }
    }

    // —— 第 4 步：计算变更集（字节保真：保留 BOM；内容与磁盘完全相同则跳过）——
    const changes = [];
    for (const item of prepared) {
      const state = diskStates.get(item.rel);
      let contentText = item.finalContent;
      let bom = false;
      if (contentText.startsWith('\uFEFF')) {
        bom = true;
        contentText = contentText.slice(1);
      } else if (state.exists) {
        bom = detectBom(state.buffer);
      }
      if (item.kind === 'brand' && contentText.startsWith('\uFEFF')) contentText = contentText.slice(1);
      const body = Buffer.from(contentText, 'utf8');
      const newBuffer = bom ? Buffer.concat([BOM, body]) : body;
      const newSha = sha256(newBuffer);
      const unchanged = state.exists && state.sha256 === newSha && state.size === newBuffer.length;
      item.finalBuffer = newBuffer;
      item.finalSha = newSha;
      if (!unchanged) changes.push({ item, state, newBuffer, newSha });
    }

    if (!changes.length) {
      const baselines = [];
      for (const item of prepared) {
        const state = diskStates.get(item.rel);
        baselines.push({
          rel: item.rel,
          exists: state.exists,
          sha256: state.exists ? state.sha256 : null,
          size: state.exists ? state.size : 0,
          mtimeMs: state.exists ? state.mtimeMs : 0,
        });
      }
      const result = { ok: true, unchanged: true, snapshotId: null, files: baselines, warnings: [] };
      ticket.finish(result);
      return result;
    }

    // 写入前内容级敏感扫描（仅提示，不阻断）
    const warnings = [];
    for (const change of changes) {
      const hit = detectSensitiveContent(change.newBuffer);
      if (hit) {
        warnings.push({
          code: 'SENSITIVE_CONTENT', rel: change.item.rel,
          message: `检测到疑似凭据内容（${hit}），保存后将公开在站点源码中，请确认`,
        });
      }
    }

    // —— 第 5 步：保存前快照 ——
    await fireFailpoint(options.failpoint, 'snapshot:before', { phase: 'save' });
    const snapshotEntries = changes.map((change) => (change.state.exists
      ? { rel: change.item.rel, content: change.state.buffer }
      : { rel: change.item.rel, existed: false }));
    const labelRel = changes[0].item.rel;
    const label = changes.length > 1 ? `保存 ${labelRel} 等 ${changes.length} 个文件` : `保存 ${labelRel}`;
    const snapshot = await createSnapshot({
      siteId,
      homeDir,
      kind: 'save',
      label,
      pageId: options.pageId || '',
      template: null,
      note,
      entries: snapshotEntries,
      now: nowFn(),
    });
    await fireFailpoint(options.failpoint, 'snapshot:after', { snapshotId: snapshot.id });

    // —— 第 6-8 步：journal + 逐文件原子写 + 回读校验 + 失败补偿 ——
    const items = changes.map((change) => ({
      rel: change.item.rel,
      abs: change.state.abs,
      action: 'write',
      oldExists: change.state.exists,
      oldContent: change.state.exists ? change.state.buffer : null,
      oldSha256: change.state.exists ? change.state.sha256 : null,
      oldSize: change.state.exists ? change.state.size : 0,
      newContent: change.newBuffer,
      newSha256: change.newSha,
    }));
    await executeJournaledWrite({
      siteId,
      homeDir,
      journal: { kind: 'save', requestId, snapshotId: snapshot.id, note },
      items,
      failpoint: options.failpoint,
      verifyParent: async (rel) => { await ensureSafeParent(site.path, rel); },
    });

    // —— 第 9 步：写后基线 + 清理旧快照 ——
    const baselines = [];
    for (const item of prepared) {
      const resolved = await resolveSafePath(site.path, item.rel, { mustExist: false });
      if (resolved.exists) {
        const state = await computeFileState(resolved.abs);
        baselines.push({
          rel: item.rel,
          exists: true,
          sha256: state.sha256,
          size: state.size,
          mtimeMs: readMtimeMs(resolved.abs),
        });
      } else {
        baselines.push({ rel: item.rel, exists: false, sha256: null, size: 0, mtimeMs: 0 });
      }
    }
    try {
      await cleanupSnapshots({
        siteId,
        homeDir,
        keepRecent: options.keepRecent,
        keepDays: options.keepDays,
        minKeep: options.minKeep,
        now: nowFn(),
      });
    } catch { /* 清理失败不影响保存结果 */ }
    const result = {
      ok: true,
      unchanged: false,
      snapshotId: snapshot.id,
      files: baselines,
      warnings,
    };
    ticket.finish(result);
    return result;
  } catch (e) {
    ticket.abort();
    throw e;
  } finally {
    if (session) session.release();
  }
}
