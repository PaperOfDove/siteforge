/**
 * 隔离预览工作区：源文件清单/排除规则、增量同步、草稿叠加限制、
 * 工作区清理/保留与站点目录零写入快照断言。
 *
 * 工作区布局（数据目录内）：
 *   <home>/page-editor/sites/<siteId>/preview/
 *     ├─ workspace/            # 站点源码副本（排除 .git/.siteforge/node_modules/outDir/缓存/敏感文件/临时文件）
 *     ├─ workspace-state.json  # 增量同步状态（manifest + 上次草稿覆盖的 rel）
 *     ├─ deps.json             # T5-B 依赖准备记录（deps.mjs 维护）
 *     └─ previews/<previewId>/ # 已发布产物（registry.mjs 维护）
 *
 * 只读取站点目录；所有写入都发生在预览数据目录内。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, sha256, atomicWriteFile, isPathInsideReal } from '../../util.mjs';
import { isSensitiveFile, detectProject } from '../../projects.mjs';
import { assertSiteId, siteDataDir, ensureDataDir, normalizeRel } from '../tx.mjs';

export const WORKSPACE_LIMITS = {
  maxSourceFiles: 50000,
  maxSourceBytes: 200 * 1024 * 1024,
  maxDraftFiles: 30,
  maxDraftFileBytes: 256 * 1024,
  maxDraftTotalBytes: 2 * 1024 * 1024,
};

/** 数据目录内的预览路径集合 */
export function previewPaths(siteId, options = {}) {
  const siteDir = siteDataDir(siteId, options);
  const previewDir = path.join(siteDir, 'preview');
  return {
    siteDir,
    previewDir,
    workspaceDir: path.join(previewDir, 'workspace'),
    depsFile: path.join(previewDir, 'deps.json'),
    workspaceStateFile: path.join(previewDir, 'workspace-state.json'),
    previewsDir: path.join(previewDir, 'previews'),
  };
}

const EXCLUDED_DIR_NAMES = new Set([
  '.git', '.siteforge', 'node_modules', '.astro', '.vercel', '.netlify',
  'logs', '.cache', 'coverage', '.idea', '.vscode', '.turbo', '.next', '.nuxt',
  '.svelte-kit', '.output', '.parcel-cache', '.svn', '.hg', '.github',
]);

const OUTPUT_CANDIDATES = ['dist', 'build', '_site', 'out', '.vitepress/dist', '.vuepress/dist'];
const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']);
const PRESERVED_TOP_DIRS = new Set(['node_modules', '.astro', '.vite', '.cache']);

function normalizeOutDir(value) {
  const raw = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!raw || raw === '.') return '';
  if (raw.includes('..') || path.isAbsolute(raw)) return '';
  return raw;
}

/** 计算需要排除的产物目录前缀（按项目类型解析 outDir；Astro/静态的 public 是源目录） */
export function computeSyncExclusions({ site = null, detection = null } = {}) {
  const type = detection?.type || 'unknown';
  const outputPrefixes = new Set(OUTPUT_CANDIDATES);
  for (const value of [site?.outDir, detection?.outDir]) {
    const out = normalizeOutDir(value);
    if (!out) continue;
    if (out === 'public') {
      // 仅当项目类型中 public 是产物目录（hexo/hugo/gatsby 等）时排除；Astro/静态的 public 是源目录
      if (type !== 'astro' && type !== 'static') outputPrefixes.add('public');
      continue;
    }
    outputPrefixes.add(out);
  }
  return { type, outputPrefixes };
}

function matchesPrefix(relLower, prefixes) {
  for (const prefix of prefixes) {
    const p = String(prefix).toLowerCase();
    if (relLower === p || relLower.startsWith(`${p}/`)) return true;
  }
  return false;
}

function isExcludedDir(name, rel, outputPrefixes) {
  const lower = name.toLowerCase();
  if (EXCLUDED_DIR_NAMES.has(lower)) return true;
  return matchesPrefix(rel.toLowerCase(), outputPrefixes);
}

function isExcludedFile(name, rel, outputPrefixes) {
  const lowerRel = rel.toLowerCase();
  if (matchesPrefix(lowerRel, outputPrefixes)) return true;
  if (/^\.sf-/i.test(name)) return true;
  if (/\.tmp$/i.test(name) || /~$/.test(name) || /\.swp$/i.test(name)) return true;
  if (name === '.DS_Store' || name === 'Thumbs.db') return true;
  return false;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('预览构建已取消');
    err.code = 'CANCELED';
    throw err;
  }
}

/**
 * 列出站点"可构建源文件清单"（不跟随符号链接，不复制敏感文件/产物目录/缓存/临时文件）。
 * 超过 50,000 文件或 200MB → HttpError(413, code=WORKSPACE_LIMIT)。
 */
export function walkSiteSource(sitePath, options = {}) {
  const { site = null, detection = null, limits = WORKSPACE_LIMITS } = options;
  const { outputPrefixes } = computeSyncExclusions({ site, detection });
  const lim = { ...WORKSPACE_LIMITS, ...limits };
  const files = [];
  let totalBytes = 0;
  const skipped = { excludedDirs: 0, excludedFiles: 0, sensitive: 0, symlinks: 0 };
  const walk = (absDir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) { skipped.symlinks += 1; continue; }
      if (entry.isDirectory()) {
        if (isExcludedDir(entry.name, rel, outputPrefixes)) { skipped.excludedDirs += 1; continue; }
        walk(path.join(absDir, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isExcludedFile(entry.name, rel, outputPrefixes)) { skipped.excludedFiles += 1; continue; }
      if (isSensitiveFile(rel)) { skipped.sensitive += 1; continue; }
      let stat;
      try { stat = fs.lstatSync(path.join(absDir, entry.name)); } catch { continue; }
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (files.length + 1 > lim.maxSourceFiles) {
        throw new HttpError(413, `站点源文件超过上限（最多 ${lim.maxSourceFiles} 个文件），无法同步预览工作区`, 'WORKSPACE_LIMIT', {
          reason: 'TOO_MANY_FILES', limit: lim.maxSourceFiles,
        });
      }
      totalBytes += stat.size;
      if (totalBytes > lim.maxSourceBytes) {
        throw new HttpError(413, `站点源文件超过大小上限（${Math.floor(lim.maxSourceBytes / 1024 / 1024)} MB），无法同步预览工作区`, 'WORKSPACE_LIMIT', {
          reason: 'TOO_LARGE', limit: lim.maxSourceBytes,
        });
      }
      files.push({ rel, abs: path.join(absDir, entry.name), size: stat.size, mtimeMs: stat.mtimeMs });
    }
  };
  walk(sitePath, '');
  return { files, totalBytes, outputPrefixes: [...outputPrefixes], skipped };
}

/**
 * 草稿文件校验：≤30 文件、单文件 ≤256KB、总量 ≤2MB、白名单路径/扩展名、
 * 合法 UTF-8（含孤立代理项检查）、无 NUL；返回 [{rel, content}]。
 */
export function validateDraftFiles({ files, policy } = {}) {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files)) throw new HttpError(400, 'files 必须为数组', 'INVALID_FILES');
  if (files.length > WORKSPACE_LIMITS.maxDraftFiles) {
    throw new HttpError(400, `草稿文件最多 ${WORKSPACE_LIMITS.maxDraftFiles} 个`, 'TOO_MANY_DRAFTS');
  }
  const out = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const item of files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'files 元素必须为对象', 'INVALID_FILES');
    }
    for (const key of Object.keys(item)) {
      if (!['rel', 'content'].includes(key)) {
        throw new HttpError(400, `files 元素包含未知字段：${key}`, 'INVALID_FIELD');
      }
    }
    if (typeof item.rel !== 'string') throw new HttpError(400, 'rel 必须为字符串', 'INVALID_PATH');
    const rel = normalizeRel(item.rel);
    if (seen.has(rel)) throw new HttpError(400, `草稿文件重复：${rel}`, 'DUPLICATE_REL');
    seen.add(rel);
    if (!policy || typeof policy.classify !== 'function') {
      throw new HttpError(500, '缺少站点编辑策略，无法校验草稿', 'POLICY_MISSING');
    }
    const check = policy.classify(rel);
    if (!check.allowed) {
      if (check.code === 'LEVEL_READ_ONLY') {
        throw new HttpError(403, '当前站点层级仅只读，不能构建预览', 'LEVEL_READ_ONLY', { reason: 'LEVEL_READ_ONLY' });
      }
      throw new HttpError(403, `草稿路径不在可写白名单或已被禁止（${check.reason || check.code || 'NOT_IN_WHITELIST'}）`, 'PATH_FORBIDDEN', {
        reason: check.reason || check.code || 'NOT_IN_WHITELIST',
      });
    }
    if (typeof item.content !== 'string') throw new HttpError(400, `${rel} 的 content 必须为字符串`, 'INVALID_CONTENT');
    if (item.content.includes('\u0000')) throw new HttpError(400, `${rel} 包含 NUL 字符`, 'INVALID_CONTENT');
    const buffer = Buffer.from(item.content, 'utf8');
    if (buffer.toString('utf8') !== item.content) {
      throw new HttpError(400, `${rel} 不是合法 UTF-8 文本`, 'INVALID_CONTENT');
    }
    const maxBytes = Math.min(WORKSPACE_LIMITS.maxDraftFileBytes, check.maxBytes || WORKSPACE_LIMITS.maxDraftFileBytes);
    if (buffer.length > maxBytes) {
      throw new HttpError(413, `${rel} 超过草稿大小上限（${Math.floor(maxBytes / 1024)} KB）`, 'DRAFT_TOO_LARGE', { rel, maxBytes });
    }
    totalBytes += buffer.length;
    if (totalBytes > WORKSPACE_LIMITS.maxDraftTotalBytes) {
      throw new HttpError(413, '草稿总量超过 2MB 上限', 'DRAFT_TOTAL_TOO_LARGE');
    }
    out.push({ rel, content: item.content });
  }
  return out;
}

async function readWorkspaceState(file) {
  const empty = { files: {}, overlaid: [] };
  let raw;
  try { raw = await fsp.readFile(file, 'utf8'); } catch { return empty; }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    const files = parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files) ? parsed.files : {};
    const overlaid = Array.isArray(parsed.overlaid) ? parsed.overlaid.filter((r) => typeof r === 'string') : [];
    return { files, overlaid };
  } catch {
    return empty;
  }
}

async function assertTargetNotSymlink(abs, rel) {
  let st = null;
  try { st = await fsp.lstat(abs); } catch { return; }
  if (st.isSymbolicLink()) {
    throw new HttpError(403, `预览工作区路径异常（符号链接）：${rel}`, 'WORKSPACE_UNSAFE');
  }
  if (st.isDirectory()) {
    throw new HttpError(409, `预览工作区目标为目录：${rel}`, 'WORKSPACE_TARGET_DIRECTORY');
  }
}

/**
 * 写入前逐级检查目标 rel 的父目录：已存在的每一级必须是真实目录（非 symlink/junction），
 * 防止预置 workspace/src -> 外部目录 的 junction 导致文件被写到工作区外。
 * 缺失的父目录允许由后续 mkdir 创建；已检查目录可缓存以减少大站点同步开销。
 */
async function assertSafeParentChain(workspaceDir, rel, checkedDirs = null) {
  const parts = String(rel || '').replaceAll('\\', '/').split('/').slice(0, -1);
  let cur = workspaceDir;
  for (const part of parts) {
    if (!part) continue;
    cur = path.join(cur, part);
    if (checkedDirs && checkedDirs.has(cur)) continue;
    let st = null;
    try {
      st = await fsp.lstat(cur);
    } catch (e) {
      if (e?.code === 'ENOENT') break;
      throw new HttpError(403, `预览工作区父目录无法检查：${rel}`, 'WORKSPACE_UNSAFE');
    }
    if (st.isSymbolicLink()) {
      throw new HttpError(403, `预览工作区父目录为符号链接/目录联接：${rel}`, 'WORKSPACE_UNSAFE');
    }
    if (!st.isDirectory()) {
      throw new HttpError(409, `预览工作区父路径不是目录：${rel}`, 'WORKSPACE_TARGET_DIRECTORY');
    }
    if (checkedDirs) checkedDirs.add(cur);
  }
}

async function assertParentDirInsideWorkspace(workspaceReal, targetAbs, rel) {
  const parentAbs = path.dirname(targetAbs);
  let parentReal;
  try {
    parentReal = await fsp.realpath(parentAbs);
  } catch {
    throw new HttpError(403, `预览工作区父目录无法解析：${rel}`, 'WORKSPACE_UNSAFE');
  }
  if (!isPathInsideReal(parentReal, workspaceReal)) {
    throw new HttpError(403, `预览工作区父目录越界（链接/目录联接）：${rel}`, 'WORKSPACE_UNSAFE');
  }
}

function samePath(a, b) {
  let left = path.resolve(String(a));
  let right = path.resolve(String(b));
  if (process.platform === 'win32') {
    left = left.toLowerCase();
    right = right.toLowerCase();
  }
  return left === right;
}

/**
 * 从 siteDataDir 到 workspaceDir 逐级 lstat 父链（含 previewDir / workspace 根）：
 *  - 任一级为 symlink/junction：不 readdir、不递归、不跟随，返回 symlinkPath 供调用方只 unlink 链接自身；
 *  - 任一级存在但非目录，或 realpath 不严格位于上一级 realpath 内 → 拒绝；
 *  - 路径缺失返回 { ok:true, missing:true }（正常首次创建场景）。
 */
async function inspectWorkspaceChain(pathsArr) {
  const reals = [];
  for (let i = 0; i < pathsArr.length; i += 1) {
    const target = pathsArr[i];
    let st = null;
    try {
      st = await fsp.lstat(target);
    } catch (e) {
      if (e?.code === 'ENOENT') return { ok: true, missing: true, reals };
      return {
        ok: false,
        reason: 'WORKSPACE_UNREADABLE',
        path: target,
        message: `预览工作区路径无法检查：${target}`,
      };
    }
    if (st.isSymbolicLink()) {
      const isRoot = i === pathsArr.length - 1;
      return {
        ok: false,
        reason: isRoot ? 'WORKSPACE_ROOT_SYMLINK' : 'WORKSPACE_PARENT_SYMLINK',
        symlinkPath: target,
        path: target,
        message: `预览工作区${isRoot ? '根目录' : '父目录'}为符号链接/目录联接（拒绝，不跟随）：${target}`,
      };
    }
    if (!st.isDirectory()) {
      const isRoot = i === pathsArr.length - 1;
      return {
        ok: false,
        reason: isRoot ? 'WORKSPACE_ROOT_NOT_DIRECTORY' : 'WORKSPACE_PARENT_NOT_DIRECTORY',
        path: target,
        message: `预览工作区${isRoot ? '根目录' : '父路径'}不是目录：${target}`,
      };
    }
    let real;
    try {
      real = await fsp.realpath(target);
    } catch {
      return { ok: false, reason: 'WORKSPACE_UNREADABLE', path: target, message: `预览工作区路径无法解析：${target}` };
    }
    reals.push(real);
    if (i > 0 && (!isPathInsideReal(real, reals[i - 1]) || samePath(real, reals[i - 1]))) {
      return {
        ok: false,
        reason: 'WORKSPACE_OUTSIDE',
        path: target,
        message: `预览工作区路径 realpath 越界（不在预期预览目录内）：${target}`,
      };
    }
  }
  return { ok: true, missing: false, reals };
}

/** 标准布局（…/preview/workspace）下把 siteDataDir 也纳入父链检查；其它路径至少检查父目录与根 */
function workspaceChainFor(workspaceDir) {
  const root = path.resolve(String(workspaceDir));
  const parent = path.dirname(root);
  const chain = [parent, root];
  if (path.basename(parent).toLowerCase() === 'preview') chain.unshift(path.dirname(parent));
  return chain;
}

async function copyFileAtomic(sourceAbs, targetAbs, entry, { workspaceDir, workspaceReal } = {}) {
  await assertSafeParentChain(workspaceDir, entry.rel);
  await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
  await assertParentDirInsideWorkspace(workspaceReal, targetAbs, entry.rel);
  await assertTargetNotSymlink(targetAbs, entry.rel);
  const tmp = path.join(path.dirname(targetAbs), `.sf-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.copyFile(sourceAbs, tmp);
    await fsp.rename(tmp, targetAbs);
    const mtime = new Date(entry.mtimeMs);
    try { await fsp.utimes(targetAbs, mtime, mtime); } catch { /* 忽略时间戳设置失败 */ }
  } catch (e) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

async function overlayDraftFile(workspaceDir, draft, options = {}) {
  const targetAbs = path.join(workspaceDir, draft.rel);
  const workspaceReal = options.workspaceReal || await fsp.realpath(workspaceDir);
  await assertSafeParentChain(workspaceDir, draft.rel);
  await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
  await assertParentDirInsideWorkspace(workspaceReal, targetAbs, draft.rel);
  await assertTargetNotSymlink(targetAbs, draft.rel);
  const tmp = path.join(path.dirname(targetAbs), `.sf-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.writeFile(tmp, draft.content, 'utf8');
    await fsp.rename(tmp, targetAbs);
    const now = new Date(options.nowMs || Date.now());
    try { await fsp.utimes(targetAbs, now, now); } catch { /* ignore */ }
  } catch (e) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

async function cleanupWorkspaceStale(workspaceDir, currentRels, options = {}) {
  const { prevFiles = {}, signal = null } = options;
  let removed = 0;
  const walk = async (absDir, relDir) => {
    throwIfAborted(signal);
    let entries;
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (!relDir && PRESERVED_TOP_DIRS.has(entry.name.toLowerCase())) continue;
      let lst = null;
      try { lst = await fsp.lstat(abs); } catch { continue; }
      // lstat 判断，绝不跟随 symlink/junction 递归或删除外部目标
      if (lst.isSymbolicLink()) {
        try { await fsp.unlink(abs); removed += 1; } catch { /* ignore */ }
        continue;
      }
      if (lst.isDirectory()) {
        await walk(abs, rel);
        try {
          const left = await fsp.readdir(abs);
          if (!left.length) await fsp.rmdir(abs);
        } catch { /* ignore */ }
        continue;
      }
      if (!lst.isFile()) continue;
      if (currentRels.has(rel)) continue;
      // 保留 T5-B 在工作区内生成的锁文件（站点源清单原本没有它时）
      if (LOCKFILE_NAMES.has(entry.name.toLowerCase()) && !Object.prototype.hasOwnProperty.call(prevFiles, rel)) continue;
      try { await fsp.unlink(abs); removed += 1; } catch { /* ignore */ }
    }
  };
  await walk(workspaceDir, '');
  return { removed };
}

/**
 * 增量同步站点源文件到隔离工作区并叠加草稿：
 *  - 首次/变化文件按 (rel, size, mtimeMs) 判断后复制（临时文件 + rename）；
 *  - 删除工作区中已不在源清单的源文件（保留 node_modules/ 与工作区生成的锁文件）；
 *  - 上次被草稿覆盖的文件在本次同步时强制回写站点源版本，再叠加本次草稿；
 *  - 草稿只写工作区，绝不写站点。
 */
export async function syncWorkspace(options = {}) {
  const { site, homeDir, drafts = [], policy, signal = null } = options;
  const siteId = assertSiteId(site?.id);
  if (!site?.path) throw new HttpError(404, '站点目录不存在', 'SITE_PATH_MISSING');
  const limits = { ...WORKSPACE_LIMITS, ...(options.limits || {}) };
  const validatedDrafts = validateDraftFiles({ files: drafts, policy });
  let detection;
  try { detection = detectProject(site.path); } catch { detection = { type: 'unknown', outDir: '' }; }
  const manifest = walkSiteSource(site.path, { site, detection, limits });
  const paths = previewPaths(siteId, { homeDir });
  // 父链（siteDataDir → previewDir → workspaceDir）任何一级是链接都拒绝，绝不跟随外部目录
  const chain = await inspectWorkspaceChain([paths.siteDir, paths.previewDir, paths.workspaceDir]);
  if (!chain.ok) {
    throw new HttpError(403, chain.message || '预览工作区目录异常（符号链接或非目录）', 'WORKSPACE_UNSAFE');
  }
  await ensureDataDir(paths.previewDir);
  if (chain.missing) await ensureDataDir(paths.workspaceDir);
  const workspaceReal = await fsp.realpath(paths.workspaceDir);

  // 复制/叠加/写入前先预检所有目标父目录链（预置的符号链接/junction 直接拒绝，零写入）
  const checkedParents = new Set();
  for (const entry of manifest.files) {
    await assertSafeParentChain(paths.workspaceDir, entry.rel, checkedParents);
  }
  for (const draft of validatedDrafts) {
    await assertSafeParentChain(paths.workspaceDir, draft.rel, checkedParents);
  }

  const prevState = await readWorkspaceState(paths.workspaceStateFile);
  const prevFiles = prevState.files;
  const prevOverlaid = new Set(prevState.overlaid);
  const newFiles = {};
  const newOverlaid = new Set();
  let synced = 0;
  let copiedBytes = 0;

  for (const entry of manifest.files) {
    throwIfAborted(signal);
    newFiles[entry.rel] = { size: entry.size, mtimeMs: entry.mtimeMs };
    const wsAbs = path.join(paths.workspaceDir, entry.rel);
    const prev = prevFiles[entry.rel];
    const wasOverlaid = prevOverlaid.has(entry.rel);
    let wsStatNow = null;
    try { wsStatNow = await fsp.lstat(wsAbs); } catch { /* missing */ }
    if (wsStatNow && (wsStatNow.isSymbolicLink() || !wsStatNow.isFile())) {
      throw new HttpError(403, `预览工作区路径异常：${entry.rel}`, 'WORKSPACE_UNSAFE');
    }
    const unchanged = !wasOverlaid && Boolean(prev)
      && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs
      && Boolean(wsStatNow) && wsStatNow.isFile() && wsStatNow.size === entry.size;
    if (unchanged) continue;
    await copyFileAtomic(entry.abs, wsAbs, entry, { workspaceDir: paths.workspaceDir, workspaceReal });
    synced += 1;
    copiedBytes += entry.size;
  }

  const currentRels = new Set(manifest.files.map((f) => f.rel));
  const cleanup = await cleanupWorkspaceStale(paths.workspaceDir, currentRels, { prevFiles, signal });

  let overlaid = 0;
  for (const draft of validatedDrafts) {
    throwIfAborted(signal);
    await overlayDraftFile(paths.workspaceDir, draft, { nowMs: options.nowMs, workspaceReal });
    newOverlaid.add(draft.rel);
    overlaid += 1;
  }

  const nextState = {
    version: 1,
    updatedAt: new Date().toISOString(),
    files: newFiles,
    overlaid: [...newOverlaid].sort(),
  };
  await atomicWriteFile(paths.workspaceStateFile, `${JSON.stringify(nextState, null, 2)}\n`, 0o600, { tmpPrefix: '.sf-tmp-' });

  return {
    workspaceDir: paths.workspaceDir,
    synced,
    removed: cleanup.removed,
    overlaid,
    drafts: validatedDrafts.length,
    totalFiles: manifest.files.length,
    totalBytes: manifest.totalBytes,
    copiedBytes,
    skipped: manifest.skipped,
    outputPrefixes: manifest.outputPrefixes,
  };
}

/**
 * 构建前清理工作区内的旧产物目录，避免构建失败/无输出时误用上一次产物。
 * 不删除 public（Astro/静态源目录）与工作区源码。
 */
export async function cleanWorkspaceOutputs(workspaceRoot, { site = null, detection = null } = {}) {
  const chain = await inspectWorkspaceChain(workspaceChainFor(workspaceRoot));
  if (!chain.ok) {
    // 根/父级是链接：只 unlink 链接自身，绝不经链接 readdir/递归删除外部内容
    if (chain.symlinkPath) {
      try { await fsp.unlink(chain.symlinkPath); } catch { /* ignore */ }
    }
    return {
      removed: [],
      ok: false,
      code: 'WORKSPACE_UNSAFE',
      reason: chain.reason,
      message: chain.message,
    };
  }
  if (chain.missing) return { removed: [] };
  const rels = new Set(OUTPUT_CANDIDATES);
  for (const value of [site?.outDir, detection?.outDir]) {
    const out = normalizeOutDir(value);
    if (out && out !== 'public') rels.add(out);
  }
  const removed = [];
  for (const rel of rels) {
    const abs = path.join(workspaceRoot, rel);
    let st = null;
    try { st = await fsp.lstat(abs); } catch { continue; }
    try {
      if (st.isSymbolicLink()) await fsp.unlink(abs);
      else await fsp.rm(abs, { recursive: true, force: true });
      removed.push(rel);
    } catch { /* ignore */ }
  }
  return { removed };
}

/** 清理预览工作区（默认保留 node_modules 与 deps.json，便于下次复用依赖） */
export async function cleanWorkspace({ siteId, homeDir, removeDependencies = false } = {}) {
  const id = assertSiteId(siteId);
  const paths = previewPaths(id, { homeDir });
  const chain = await inspectWorkspaceChain([paths.siteDir, paths.previewDir, paths.workspaceDir]);
  if (!chain.ok) {
    // 根/父级是链接：只 unlink 链接自身，不 readdir/不递归、不跟随外部目标
    if (chain.symlinkPath) {
      try { await fsp.unlink(chain.symlinkPath); } catch { /* ignore */ }
    }
    return {
      ok: false,
      code: 'WORKSPACE_UNSAFE',
      reason: chain.reason,
      message: chain.message,
      removedEntries: 0,
      keptDependencies: false,
      keptNodeModules: false,
    };
  }
  if (chain.missing) {
    // 工作区不存在（首次/已清理）：保持原有清理状态文件/依赖记录语义，但不触碰任何链接目标
    try { await fsp.rm(paths.workspaceStateFile, { force: true }); } catch { /* ignore */ }
    if (removeDependencies) {
      try { await fsp.rm(paths.depsFile, { force: true }); } catch { /* ignore */ }
    }
    return {
      ok: true,
      removedEntries: 0,
      keptDependencies: !removeDependencies,
      keptNodeModules: false,
    };
  }
  let removedEntries = 0;
  let entries = [];
  try { entries = await fsp.readdir(paths.workspaceDir, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (entry.name === 'node_modules' && !removeDependencies) continue;
    const abs = path.join(paths.workspaceDir, entry.name);
    try {
      const lst = await fsp.lstat(abs);
      if (lst.isSymbolicLink()) await fsp.unlink(abs);
      else await fsp.rm(abs, { recursive: true, force: true });
      removedEntries += 1;
    } catch { /* ignore */ }
  }
  try { await fsp.rm(paths.workspaceStateFile, { force: true }); } catch { /* ignore */ }
  if (removeDependencies) {
    try {
      let wsStat = null;
      try { wsStat = await fsp.lstat(paths.workspaceDir); } catch { /* missing */ }
      if (wsStat?.isSymbolicLink()) await fsp.unlink(paths.workspaceDir);
      else if (wsStat) await fsp.rm(paths.workspaceDir, { recursive: true, force: true });
    } catch { /* ignore */ }
    try { await fsp.rm(paths.depsFile, { force: true }); } catch { /* ignore */ }
  }
  return {
    ok: true,
    removedEntries,
    keptDependencies: !removeDependencies,
    keptNodeModules: !removeDependencies && fs.existsSync(path.join(paths.workspaceDir, 'node_modules')),
  };
}

/** 清理工作区内残留的 `.sf-tmp-*` 临时文件（跳过 node_modules） */
export async function cleanupWorkspaceTempFiles(workspaceDir) {
  const chain = await inspectWorkspaceChain(workspaceChainFor(workspaceDir));
  if (!chain.ok) {
    // 根/父级是链接：只 unlink 链接自身，绝不 readdir/递归进入外部目标
    if (chain.symlinkPath) {
      try { await fsp.unlink(chain.symlinkPath); } catch { /* ignore */ }
    }
    throw new HttpError(403, chain.message || '预览工作区目录异常（符号链接或非目录）', 'WORKSPACE_UNSAFE');
  }
  if (chain.missing) return 0;
  let removed = 0;
  const walk = async (absDir, relDir) => {
    let entries;
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.name === 'node_modules') continue;
      const abs = path.join(absDir, entry.name);
      let lst = null;
      try { lst = await fsp.lstat(abs); } catch { continue; }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) { await walk(abs, rel); continue; }
      if (lst.isFile() && /^\.sf-tmp-/i.test(entry.name)) {
        try { await fsp.unlink(abs); removed += 1; } catch { /* ignore */ }
      }
    }
  };
  await walk(workspaceDir, '');
  return removed;
}

/* ------------------------------------------------------------------ */
/* 站点目录零写入断言（测试/诊断）                                     */
/* ------------------------------------------------------------------ */

/** 全量站点目录快照（源文件 + node_modules + package.json + lockfile 等；逐文件 sha256/size/mtimeMs） */
export function snapshotSiteTree(root) {
  const files = {};
  const dirs = [];
  const walk = (absDir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) {
        let target = '';
        try { target = fs.readlinkSync(abs); } catch { /* ignore */ }
        files[rel] = { type: 'symlink', target };
        continue;
      }
      if (entry.isDirectory()) {
        dirs.push(rel);
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = fs.lstatSync(abs);
        const buffer = fs.readFileSync(abs);
        files[rel] = { type: 'file', sha256: sha256(buffer), size: stat.size, mtimeMs: stat.mtimeMs };
      } catch {
        files[rel] = { type: 'error' };
      }
    }
  };
  walk(root, '');
  return { root, files, dirs: dirs.sort() };
}

export function diffSiteSnapshots(before, after) {
  const added = [];
  const removed = [];
  const modified = [];
  const beforeFiles = before?.files || {};
  const afterFiles = after?.files || {};
  for (const rel of Object.keys(afterFiles)) {
    if (!(rel in beforeFiles)) { added.push(rel); continue; }
    const a = beforeFiles[rel];
    const b = afterFiles[rel];
    if (a.type !== b.type || a.sha256 !== b.sha256 || a.size !== b.size || a.mtimeMs !== b.mtimeMs || a.target !== b.target) {
      modified.push(rel);
    }
  }
  for (const rel of Object.keys(beforeFiles)) {
    if (!(rel in afterFiles)) removed.push(rel);
  }
  const beforeDirs = new Set(before?.dirs || []);
  const afterDirs = new Set(after?.dirs || []);
  const addedDirs = [...afterDirs].filter((d) => !beforeDirs.has(d));
  const removedDirs = [...beforeDirs].filter((d) => !afterDirs.has(d));
  return {
    unchanged: added.length === 0 && removed.length === 0 && modified.length === 0 && addedDirs.length === 0 && removedDirs.length === 0,
    added, removed, modified, addedDirs, removedDirs,
  };
}

export function assertSiteUnchanged(before, after) {
  const diff = diffSiteSnapshots(before, after);
  if (!diff.unchanged) {
    const err = new Error(`站点目录在预览构建期间发生变化：新增 ${diff.added.length}、删除 ${diff.removed.length}、修改 ${diff.modified.length}`);
    err.code = 'SITE_DIR_MODIFIED';
    err.diff = diff;
    throw err;
  }
  return true;
}
