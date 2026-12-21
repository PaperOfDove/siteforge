/**
 * SiteForge v1 模板包 manifest 校验、文件覆盖/sha256/大小/类型校验、目标兼容判定。
 * format: "siteforge-page-template", formatVersion: 1。
 */
import { sha256 } from '../../util.mjs';
import { detectSensitiveContent } from '../../projects.mjs';
import { validateEntryPath, ZIP_LIMITS } from './zip-read.mjs';
import { validateBlockFragment, validateThemeCss, validateTokensJson, PROTECTED_FRAGMENT_TYPES } from './sanitize.mjs';

export const TEMPLATE_FORMAT = 'siteforge-page-template';
export const TEMPLATE_FORMAT_VERSION = 1;
export const TEMPLATE_LIMITS = {
  maxEntries: 256,
  maxSingleFileBytes: 1024 * 1024,
  maxThumbnailBytes: 512 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
};

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const BLOCK_TYPE_RE = /^[a-z][a-z0-9-]{0,47}$/;
const FRAMEWORK_RE = /^[a-z][a-z0-9-]{0,31}$/;
const TEMPLATE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CONTRACT_RE = /^sf-contract@\d+$/;
const THUMBNAIL_PATH_RE = /^assets\/thumbnail\.(png|jpe?g|webp|avif)$/i;
const BLOCK_PATH_RE = /^blocks\/[A-Za-z0-9._-]+\.html$/;
const MANIFEST_ALLOWED_KEYS = ['format', 'formatVersion', 'id', 'name', 'version', 'license', 'author', 'source', 'description', 'scope', 'targets', 'thumbnail', 'files', 'notes'];
const FILE_ALLOWED_KEYS = ['path', 'role', 'blockType', 'sha256'];
const TARGET_ALLOWED_KEYS = ['framework', 'contract', 'templateId', 'templateVersion'];
const ROLES = ['block', 'tokens', 'theme-css', 'thumbnail'];
const THUMBNAIL_TYPES = {
  '.png': { mime: 'image/png', magic: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A },
  '.jpg': { mime: 'image/jpeg', magic: (b) => b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  '.jpeg': { mime: 'image/jpeg', magic: (b) => b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  '.webp': { mime: 'image/webp', magic: (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  '.avif': { mime: 'image/avif', magic: (b) => b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(b.toString('ascii', 8, 16)) },
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function checkString(errors, value, label, { required = false, max = 200, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (required) errors.push(`manifest 缺少必填字段：${label}`);
    return '';
  }
  if (typeof value !== 'string') { errors.push(`manifest.${label} 必须为字符串`); return ''; }
  const s = value;
  if (!allowEmpty && !s.trim()) { errors.push(`manifest.${label} 不能为空`); return ''; }
  if (s.length > max) errors.push(`manifest.${label} 过长（最多 ${max} 字符）`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) errors.push(`manifest.${label} 包含非法控制字符`);
  return s;
}

function parseVersionSegments(str) {
  const m = String(str).trim().match(/^(\d+(?:\.\d+)*)(?:\.x)?$/i);
  if (!m) return null;
  const nums = m[1].split('.').map((n) => Number(n));
  while (nums.length < 3) nums.push(0);
  return nums;
}

function compareVersion(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 解析模板版本约束（如 ">=2"、">=2,<3"、"^2"、"~2"、"2"）；不合法返回 null。 */
export function parseVersionRange(range) {
  const text = String(range ?? '').trim();
  if (!text) return null;
  const tokens = text.split(/[,\s]+/).filter(Boolean);
  if (!tokens.length) return null;
  const comparators = [];
  for (const token of tokens) {
    if (token.startsWith('^') || token.startsWith('~')) {
      const base = parseVersionSegments(token.slice(1));
      if (!base) return null;
      const op = token[0];
      comparators.push({ op: '>=', version: base });
      const upper = [...base];
      if (op === '^') {
        if (upper[0] > 0) { upper[0] += 1; upper[1] = 0; upper[2] = 0; }
        else if (upper[1] > 0) { upper[1] += 1; upper[2] = 0; }
        else { upper[2] += 1; }
      } else {
        upper[1] += 1;
        upper[2] = 0;
      }
      comparators.push({ op: '<', version: upper });
      continue;
    }
    const m = token.match(/^(>=|<=|==|>|<|=)?(.+)$/);
    if (!m) return null;
    const rawVersion = m[2];
    const base = parseVersionSegments(rawVersion);
    if (!base) return null;
    const op = m[1] || '=';
    if (/\.x$/i.test(rawVersion) && !m[1]) {
      const upper = [...base];
      upper[0] += 1; upper[1] = 0; upper[2] = 0;
      comparators.push({ op: '>=', version: base });
      comparators.push({ op: '<', version: upper });
      continue;
    }
    comparators.push({ op: op === '==' ? '=' : op, version: base });
  }
  return comparators;
}

function satisfiesVersion(version, range) {
  const comparators = parseVersionRange(range);
  if (!comparators) return false;
  const ver = typeof version === 'number' ? [version, 0, 0] : parseVersionSegments(String(version));
  if (!ver) return false;
  for (const c of comparators) {
    const cmp = compareVersion(ver, c.version);
    if (c.op === '>=' && !(cmp >= 0)) return false;
    if (c.op === '<=' && !(cmp <= 0)) return false;
    if (c.op === '>' && !(cmp > 0)) return false;
    if (c.op === '<' && !(cmp < 0)) return false;
    if (c.op === '=' && !(cmp === 0)) return false;
  }
  return true;
}

export function templateMatchesSite(template, site, analysis) {
  const type = String(analysis?.projectType || '').toLowerCase();
  const contract = analysis?.contract || null;
  const siteTemplateId = String(site?.templateId || '');
  const siteVersion = Number(analysis?.templateVersion) || 0;
  const targets = Array.isArray(template?.targets) ? template.targets : [];
  for (const target of targets) {
    const fw = String(target.framework || '').toLowerCase();
    if (fw !== type) continue;
    if (target.contract && target.contract !== contract) continue;
    if (target.templateId && target.templateId !== siteTemplateId) continue;
    if (target.templateVersion && !satisfiesVersion(siteVersion, target.templateVersion)) continue;
    return { ok: true, target };
  }
  const targetDesc = targets.map((t) => `${t.framework || '?'}${t.contract ? `/${t.contract}` : ''}${t.templateId ? `/${t.templateId}` : ''}${t.templateVersion ? `@${t.templateVersion}` : ''}`).join('、') || '无';
  return {
    ok: false,
    reason: `模板目标不兼容当前站点（模板目标：${targetDesc}；当前站点：${type || '未知类型'}，契约 ${contract || '无'}，模板 ${siteTemplateId || '无'} v${siteVersion}）`,
  };
}

/** 模板层级能力不满足时的统一中文原因（plan/apply 拒绝与列表 incompatibleReason 共用） */
export const TEMPLATE_LEVEL_UNSUPPORTED_REASON = '当前站点层级不支持模板应用';

function validateTargets(targets, errors) {
  if (!Array.isArray(targets) || targets.length === 0) {
    errors.push('manifest.targets 必须为非空数组');
    return [];
  }
  if (targets.length > 20) errors.push('manifest.targets 条目过多（最多 20 个）');
  const out = [];
  targets.forEach((target, idx) => {
    const label = `targets[${idx}]`;
    if (!isPlainObject(target)) { errors.push(`manifest.${label} 必须为对象`); return; }
    for (const key of Object.keys(target)) {
      if (!TARGET_ALLOWED_KEYS.includes(key)) errors.push(`manifest.${label} 包含未知字段：${key}`);
    }
    const framework = checkString(errors, target.framework, `${label}.framework`, { required: true, max: 32 });
    if (framework && !FRAMEWORK_RE.test(framework)) errors.push(`manifest.${label}.framework 不合法：${framework}`);
    if (target.contract !== undefined) {
      const c = checkString(errors, target.contract, `${label}.contract`, { max: 64 });
      if (c && !CONTRACT_RE.test(c)) errors.push(`manifest.${label}.contract 不合法：${c}`);
    }
    if (target.templateId !== undefined) {
      const tid = checkString(errors, target.templateId, `${label}.templateId`, { max: 64 });
      if (tid && !TEMPLATE_ID_RE.test(tid)) errors.push(`manifest.${label}.templateId 不合法：${tid}`);
    }
    if (target.templateVersion !== undefined) {
      const tv = checkString(errors, target.templateVersion, `${label}.templateVersion`, { max: 64 });
      if (tv && !parseVersionRange(tv)) errors.push(`manifest.${label}.templateVersion 版本范围不合法：${tv}`);
    }
    out.push({
      framework,
      ...(target.contract !== undefined ? { contract: String(target.contract) } : {}),
      ...(target.templateId !== undefined ? { templateId: String(target.templateId) } : {}),
      ...(target.templateVersion !== undefined ? { templateVersion: String(target.templateVersion) } : {}),
    });
  });
  return out;
}

/**
 * 校验模板包（entries: [{path, data:Buffer}]，路径已由 zip-read/调用方规范化）。
 * 返回 { ok, errors:[string], warnings:[{code,message}], template }。
 */
export function validateTemplatePackage(entries, options = {}) {
  const errors = [];
  const warnings = [];
  const limits = { ...TEMPLATE_LIMITS, ...(options.limits || {}) };
  if (!Array.isArray(entries)) return { ok: false, errors: ['模板包条目列表不合法'], warnings, template: null };
  if (entries.length === 0) return { ok: false, errors: ['模板包为空'], warnings, template: null };
  if (entries.length > limits.maxEntries) errors.push(`模板包条目数超过上限（最多 ${limits.maxEntries} 个）`);

  const fileMap = new Map(); // lower -> {path, data}
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') { errors.push('模板包条目格式不合法'); continue; }
    let path;
    try { path = validateEntryPath(entry.path); } catch (e) { errors.push(e.message); continue; }
    const key = path.toLowerCase();
    if (fileMap.has(key)) { errors.push(`模板包包含重复条目（大小写不敏感）：${path}`); continue; }
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    fileMap.set(key, { path, data });
    totalBytes += data.length;
  }
  if (totalBytes > limits.maxTotalBytes) errors.push('模板包解压总量超过 10MB 上限');
  else if (totalBytes > ZIP_LIMITS.maxTotalUncompressed) errors.push('模板包解压总量超过 10MB 上限');

  const manifestEntry = fileMap.get('manifest.json');
  if (!manifestEntry) {
    errors.push('模板包缺少根级 manifest.json');
    return { ok: false, errors, warnings, template: null };
  }
  if (manifestEntry.data.length > limits.maxSingleFileBytes) rowsPushSize(errors, 'manifest.json', limits);
  let manifestText = '';
  let manifest;
  try {
    manifestText = new TextDecoder('utf-8', { fatal: true }).decode(manifestEntry.data);
    if (manifestText.includes('\u0000')) throw new Error('nul');
    manifest = JSON.parse(manifestText);
  } catch {
    errors.push('manifest.json 不是合法的 UTF-8 JSON 文本');
    return { ok: false, errors, warnings, template: null };
  }
  if (!isPlainObject(manifest)) {
    errors.push('manifest.json 必须为 JSON 对象');
    return { ok: false, errors, warnings, template: null };
  }
  const manifestSensitive = detectSensitiveContent(manifestText);
  if (manifestSensitive) errors.push(`manifest.json 疑似包含敏感内容（${manifestSensitive}），已拒绝`);
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_ALLOWED_KEYS.includes(key)) errors.push(`manifest.json 包含未知字段：${key}`);
  }
  if (manifest.format !== TEMPLATE_FORMAT) errors.push(`manifest.format 必须为 "${TEMPLATE_FORMAT}"`);
  if (manifest.formatVersion !== TEMPLATE_FORMAT_VERSION) errors.push(`manifest.formatVersion 必须为 ${TEMPLATE_FORMAT_VERSION}`);
  const id = checkString(errors, manifest.id, 'id', { required: true, max: 64 });
  if (id && !ID_RE.test(id)) errors.push(`manifest.id 不合法（需匹配 [a-z0-9][a-z0-9._-]{0,63}）：${id}`);
  const name = checkString(errors, manifest.name, 'name', { required: true, max: 100 });
  const version = checkString(errors, manifest.version, 'version', { required: true, max: 64 });
  if (version && !VERSION_RE.test(version)) errors.push(`manifest.version 必须为语义化版本（如 1.0.0）：${version}`);
  const license = checkString(errors, manifest.license, 'license', { required: true, max: 200 });
  const author = checkString(errors, manifest.author, 'author', { max: 100, allowEmpty: true });
  if (!author) warnings.push({ code: 'AUTHOR_MISSING', message: '模板未提供 author（建议提供作者/许可说明；不强制）' });
  const source = checkString(errors, manifest.source, 'source', { max: 300, allowEmpty: true });
  const description = checkString(errors, manifest.description, 'description', { max: 1000, allowEmpty: true });
  const notes = checkString(errors, manifest.notes, 'notes', { max: 2000, allowEmpty: true });
  if (manifest.thumbnail !== undefined) checkString(errors, manifest.thumbnail, 'thumbnail', { max: 200, allowEmpty: true });
  const targets = validateTargets(manifest.targets, errors);
  if (!Array.isArray(manifest.scope) || manifest.scope.length === 0) {
    errors.push('manifest.scope 必须为非空数组（元素仅允许 "site" | "page"）');
  } else {
    if (manifest.scope.length > 2) errors.push('manifest.scope 包含重复或非法取值');
    const seenScope = new Set();
    for (const s of manifest.scope) {
      if (s !== 'site' && s !== 'page') errors.push(`manifest.scope 包含非法取值：${JSON.stringify(s)}`);
      else if (seenScope.has(s)) errors.push(`manifest.scope 包含重复取值：${s}`);
      seenScope.add(s);
    }
  }
  const scope = Array.isArray(manifest.scope) ? [...new Set(manifest.scope.filter((s) => s === 'site' || s === 'page'))] : [];

  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    errors.push('manifest.files 必须为非空数组');
    return { ok: false, errors, warnings, template: null };
  }
  if (manifest.files.length > limits.maxEntries) errors.push(`manifest.files 条目数超过上限（最多 ${limits.maxEntries} 个）`);
  const declared = new Map(); // lower -> entry
  const declaredInfo = [];
  const blockTypes = new Set();
  const roleCounts = { block: 0, tokens: 0, 'theme-css': 0, thumbnail: 0 };
  const addDeclaredError = (msg) => errors.push(msg);
  manifest.files.forEach((file, idx) => {
    const label = `files[${idx}]`;
    if (!isPlainObject(file)) { addDeclaredError(`manifest.${label} 必须为对象`); return; }
    for (const key of Object.keys(file)) {
      if (!FILE_ALLOWED_KEYS.includes(key)) addDeclaredError(`manifest.${label} 包含未知字段：${key}`);
    }
    let path = '';
    if (typeof file.path !== 'string' || !file.path) { addDeclaredError(`manifest.${label}.path 缺失或非字符串`); return; }
    try { path = validateEntryPath(file.path); } catch (e) { addDeclaredError(`manifest.${label}.path 不合法：${e.message}`); return; }
    const key = path.toLowerCase();
    if (path === 'manifest.json') { addDeclaredError('manifest.files 不应声明 manifest.json（清单自身不入列）'); return; }
    if (declared.has(key)) { addDeclaredError(`manifest.files 存在重复路径：${path}`); return; }
    if (typeof file.sha256 !== 'string' || !SHA256_RE.test(file.sha256)) {
      addDeclaredError(`${path} 的 sha256 缺失或不合法（需 64 位小写十六进制）`);
    }
    if (!ROLES.includes(file.role)) {
      addDeclaredError(`${path} 的 role 不合法：${JSON.stringify(file.role)}（仅允许 block/tokens/theme-css/thumbnail）`);
      return;
    }
    roleCounts[file.role] += 1;
    if (file.role === 'block') {
      if (typeof file.blockType !== 'string' || !BLOCK_TYPE_RE.test(file.blockType)) {
        addDeclaredError(`${path} 的 blockType 缺失或不合法`);
      } else if (PROTECTED_FRAGMENT_TYPES.has(file.blockType)) {
        addDeclaredError(`${path} 的 blockType 不允许为受保护/保留类型：${file.blockType}`);
      } else if (blockTypes.has(file.blockType)) {
        addDeclaredError(`模板包包含重复 blockType 的区块片段：${file.blockType}`);
      } else {
        blockTypes.add(file.blockType);
      }
      if (!BLOCK_PATH_RE.test(path)) addDeclaredError(`${path} 路径不符合区块片段规则（仅允许 blocks/<name>.html）`);
    } else if (file.blockType !== undefined) {
      addDeclaredError(`${path} 仅 role=block 允许声明 blockType`);
    }
    if (file.role === 'tokens' && path !== 'theme/tokens.json') addDeclaredError(`${path} 路径不符合 tokens 角色规则（必须为 theme/tokens.json）`);
    if (file.role === 'theme-css' && path !== 'theme/theme.css') addDeclaredError(`${path} 路径不符合 theme-css 角色规则（必须为 theme/theme.css）`);
    if (file.role === 'thumbnail' && !THUMBNAIL_PATH_RE.test(path)) {
      addDeclaredError(`${path} 路径不符合缩略图规则（仅允许 assets/thumbnail.png|jpg|jpeg|webp|avif）`);
    }
    if (file.role !== 'block' && roleCounts[file.role] > 1) addDeclaredError(`模板包中 ${file.role} 角色文件重复`);
    const info = {
      path,
      role: file.role,
      ...(file.role === 'block' ? { blockType: file.blockType || '' } : {}),
      sha256: typeof file.sha256 === 'string' ? file.sha256 : '',
      size: 0,
    };
    declared.set(key, info);
    declaredInfo.push(info);
  });

  // 文件覆盖：包内除 manifest.json 外每个条目都必须被 declared 覆盖，且每个声明都必须存在
  for (const [key, entry] of fileMap) {
    if (key === 'manifest.json') continue;
    if (!declared.has(key)) errors.push(`模板包包含未声明文件：${entry.path}`);
  }
  for (const [key, info] of declared) {
    const entry = fileMap.get(key);
    if (!entry) { errors.push(`manifest.files 声明的文件不存在：${info.path}`); continue; }
    info.size = entry.data.length;
    info.sha256Actual = sha256(entry.data);
    if (info.sha256 && info.sha256 !== info.sha256Actual) {
      errors.push(`文件 sha256 不匹配：${info.path}`);
    }
  }

  // scope 与文件组合约束
  if (roleCounts.tokens > 0 || roleCounts['theme-css'] > 0) {
    if (!scope.includes('site')) errors.push('含 tokens.json 或 theme.css 的模板包 scope 必须包含 "site"');
  }
  if (scope.includes('page') && roleCounts.block === 0) {
    errors.push('scope 包含 "page" 的模板包必须至少包含一个区块片段（blocks/*.html）');
  }
  if (roleCounts.block === 0 && roleCounts.tokens === 0 && roleCounts['theme-css'] === 0) {
    errors.push('模板包至少需要包含一个区块片段、tokens.json 或 theme.css');
  }
  const thumbnailPath = declaredInfo.find((f) => f.role === 'thumbnail')?.path || '';
  if (thumbnailPath) {
    if (typeof manifest.thumbnail !== 'string' || manifest.thumbnail !== thumbnailPath) {
      errors.push(`manifest.thumbnail 必须指向缩略图文件：${thumbnailPath}`);
    }
  } else if (manifest.thumbnail !== undefined) {
    errors.push('manifest.thumbnail 指向的文件未在 manifest.files 中声明或不存在');
  }

  // 内容消毒与校验
  const blocks = [];
  let tokens = null;
  let themeCss = null;
  let thumb = null;
  for (const info of declaredInfo) {
    const entry = fileMap.get(info.path.toLowerCase());
    if (!entry) continue;
    const data = entry.data;
    if (info.role === 'thumbnail') {
      if (data.length > limits.maxThumbnailBytes) { errors.push(`缩略图超过 512KB 上限：${info.path}`); continue; }
      const ext = (info.path.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
      const spec = THUMBNAIL_TYPES[ext];
      if (!spec) { errors.push(`缩略图类型不支持：${info.path}`); continue; }
      if (!spec.magic(data)) { errors.push(`缩略图不是合法的 ${spec.mime} 图片：${info.path}`); continue; }
      if (detectSensitiveContent(data)) errors.push(`缩略图疑似包含敏感内容：${info.path}`);
      thumb = { path: info.path, contentType: spec.mime, size: data.length, sha256: info.sha256Actual };
      continue;
    }
    if (data.length > limits.maxSingleFileBytes) {
      errors.push(`单文件超过 1MB 上限：${info.path}`);
      continue;
    }
    if (data.includes(0)) { errors.push(`文本文件包含 NUL/二进制内容：${info.path}`); continue; }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      errors.push(`文件不是合法 UTF-8 文本：${info.path}`);
      continue;
    }
    if (info.role === 'block') {
      const result = validateBlockFragment(text);
      if (!result.ok) {
        for (const err of result.errors) errors.push(`${info.path}：${err}`);
      } else if (result.blockType !== info.blockType) {
        errors.push(`${info.path} 根元素 data-sf-block-type="${result.blockType}" 与 manifest.blockType="${info.blockType}" 不一致`);
      } else {
        blocks.push({ blockType: info.blockType, path: info.path, html: text });
      }
    } else if (info.role === 'tokens') {
      const result = validateTokensJson(text);
      if (!result.ok) {
        for (const err of result.errors) errors.push(`${info.path}：${err}`);
      } else {
        tokens = result.tokens;
      }
    } else if (info.role === 'theme-css') {
      const result = validateThemeCss(text);
      if (!result.ok) {
        for (const err of result.errors) errors.push(`${info.path}：${err}`);
      } else {
        themeCss = result.css;
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings, template: null };
  }
  const manifestNormalized = {
    format: TEMPLATE_FORMAT,
    formatVersion: TEMPLATE_FORMAT_VERSION,
    id,
    name,
    version,
    license,
    author: author || '',
    source: source || '',
    description: description || '',
    notes: notes || '',
    scope,
    targets,
    thumbnail: thumbnailPath || null,
    files: declaredInfo.map(({ path, role, blockType, sha256, size }) => ({
      path, role, ...(role === 'block' ? { blockType } : {}), sha256, size,
    })),
  };
  blocks.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const template = {
    id,
    version,
    name,
    license,
    author: author || '',
    source: source || '',
    description: description || '',
    notes: notes || '',
    scope,
    targets,
    thumbnail: thumbnailPath || null,
    files: manifestNormalized.files,
    blocks,
    tokens,
    themeCss,
    thumb,
    manifest: manifestNormalized,
    warnings,
  };
  return { ok: true, errors: [], warnings, template };
}

function rowsPushSize(errors, path, limits) {
  errors.push(`单文件超过 1MB 上限：${path}`);
}

export { satisfiesVersion };
