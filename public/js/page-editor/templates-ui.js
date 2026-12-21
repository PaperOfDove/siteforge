/**
 * 页面编辑器 · Phase 4B 模板库 / 导入预检 / 沙箱预览 / 应用与回滚 纯逻辑（无 DOM 访问，可在 Node 直接导入）。
 *
 * 覆盖：模板列表/详情映射与兼容性、scope 规则与禁用原因、本地导入大小/路径前置校验与 base64/请求构造、
 * 预检/导入结果模型、沙箱预览文档（无脚本/无外部资源）、plan/apply payload 与 expected/requestId 幂等、
 * 应用结果/回滚引导、中文错误与警告文案。所有预览/导入均在本地完成，不做 URL/Git/市场抓取。
 */
import { formatSnapshotTime } from './reliability.js';

export const TEMPLATE_IMPORT_LIMITS = {
  maxArchiveBytes: 10 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
  maxFiles: 256,
  maxJsonBytes: 14 * 1024 * 1024,
};

export const TEMPLATE_COPYRIGHT_NOTICE = '模板版权与来源：模板由作者或用户提供，你应确保拥有其使用与分发权利；SiteForge 不主张模板版权、不进行实质性版权审查，也不提供 URL / Git / 在线市场抓取。';

export const TEMPLATE_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";

export const TEMPLATE_SCOPE_LABELS = {
  site: '整站（主题令牌 + 模板样式 + 可替换区块）',
  page: '仅当前页面（仅当前页标记区块替换，不含主题令牌/主题样式）',
};
export const TEMPLATE_SCOPE_SHORT = { site: '整站', page: '仅当前页面' };

/** 当前站点层级未开放模板应用能力时的统一错误码/禁用原因（后端 TEMPLATE_LEVEL_UNSUPPORTED 对应） */
export const TEMPLATE_LEVEL_UNSUPPORTED_CODE = 'TEMPLATE_LEVEL_UNSUPPORTED';
export const TEMPLATE_LEVEL_UNSUPPORTED_REASON = '当前站点层级不支持模板应用';

export function templateLevelUnsupportedReason(level = '') {
  const lv = String(level || '').trim();
  return lv
    ? `${TEMPLATE_LEVEL_UNSUPPORTED_REASON}（当前层级：${lv}；仅 L1 与满足契约条件的 L2a 支持模板应用）`
    : TEMPLATE_LEVEL_UNSUPPORTED_REASON;
}

export const TEMPLATE_ACTION_LABELS = {
  'replace-block': '替换可替换区块',
  'update-token': '更新主题令牌',
  'add-file': '新建文件',
  'ensure-base-css': '补齐基础样式',
  'replace-theme-css': '替换主题样式',
  'add-tokens': '添加令牌',
  'replace-tokens': '更新令牌',
};

export const TEMPLATE_WARNING_LABELS = {
  SKIPPED_PROTECTED: '跳过受保护区块（正文/受保护内容不会被模板替换）',
  NO_REPLACEABLE_TARGET: '跳过不可替换区块（仅替换 data-sf-replaceable 区块）',
  SITE_PLACEHOLDER_INLINED: '站点占位符已按当前站点信息内联',
  PLACEHOLDER_EMPTY: '站点信息缺失，占位符已内联为空',
  TOKEN_NOT_FOUND: '站点缺少对应令牌，已跳过',
  TOKEN_FILE_MISSING: '站点缺少可写令牌文件，已跳过',
  TEMPLATE_FRONTMATTER: 'frontmatter 保留不变',
};

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const INVALID_PATH_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;

function makeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function extractAssetPath(thumbnailUrl) {
  const text = String(thumbnailUrl || '');
  const match = text.match(/[?&]path=([^&]+)/);
  if (!match) return '';
  try { return decodeURIComponent(match[1]); } catch { return ''; }
}

function formatTargets(targets) {
  if (!Array.isArray(targets) || !targets.length) return '未声明目标';
  return targets.map((t) => {
    if (!t || typeof t !== 'object') return String(t || '');
    const parts = [String(t.framework || '?')];
    if (t.contract) parts.push(String(t.contract));
    if (t.templateId) parts.push(`${t.templateId}${t.templateVersion ? `@${t.templateVersion}` : ''}`);
    return parts.join(' / ');
  }).join('；');
}

/** 模板摘要（列表项）映射：内置只读、兼容性、缩略图与 scope 文案 */
export function normalizeTemplateSummary(template) {
  if (!template || typeof template !== 'object') return null;
  const id = String(template.id || '');
  const version = String(template.version || '');
  if (!id || !version) return null;
  const scope = Array.isArray(template.scope) ? template.scope.filter((s) => s === 'site' || s === 'page') : [];
  const builtin = Boolean(template.builtin);
  const compatible = template.compatible === undefined ? true : Boolean(template.compatible);
  const thumbnailPath = String(template.thumbnail || extractAssetPath(template.thumbnailUrl) || '');
  const rawBlocks = Array.isArray(template.blocks) ? template.blocks : [];
  const blocks = rawBlocks.map((b) => (typeof b === 'string' ? b : String(b?.blockType || ''))).filter(Boolean);
  const warnings = Array.isArray(template.warnings) ? normalizeTemplateWarnings(template.warnings) : [];
  return {
    key: `${id}@${version}`,
    id,
    version,
    name: String(template.name || id),
    author: String(template.author || ''),
    license: String(template.license || ''),
    source: String(template.source || ''),
    description: String(template.description || ''),
    scope,
    scopeText: scope.map((s) => TEMPLATE_SCOPE_SHORT[s]).join(' / ') || '未声明',
    targets: Array.isArray(template.targets) ? template.targets : [],
    targetText: formatTargets(template.targets),
    blocks,
    hasTokens: Boolean(template.hasTokens),
    hasThemeCss: Boolean(template.hasThemeCss),
    filesCount: Number.isFinite(Number(template.files)) ? Number(template.files) : 0,
    builtin,
    readOnly: builtin,
    canDelete: !builtin,
    deleteReason: builtin ? '内置模板只读，不可删除' : '',
    thumbnailPath,
    thumbnailUrl: String(template.thumbnailUrl || ''),
    hasThumbnail: Boolean(thumbnailPath || template.thumbnailUrl),
    importedAt: String(template.importedAt || ''),
    importedAtText: template.importedAt ? formatSnapshotTime(template.importedAt) : '',
    packageHash: String(template.packageHash || ''),
    warnings,
    compatible,
    incompatibleReason: compatible ? '' : String(template.incompatibleReason || '模板目标与当前站点不兼容'),
    canApply: compatible,
    applyDisabledReason: compatible ? '' : String(template.incompatibleReason || '模板目标与当前站点不兼容'),
  };
}

/**
 * 模板列表映射。支持站点能力与后端列表兼容性字段：
 * - options.templatesSupported === false（来自 overview/openResponse 的 capabilities.templates=false）
 * - 响应顶层 compatible:false / incompatibleReason（后端返回的站点级不支持模板应用原因）
 * - 响应顶层 capabilities.templates === false
 * 任一命中时，所有模板统一标记为不可应用并显示层级/能力原因；后端给出的 incompatibleReason 优先原样使用。
 */
export function normalizeTemplateList(response, options = {}) {
  const raw = Array.isArray(response?.templates) ? response.templates : [];
  const topCompatible = response && response.compatible !== undefined ? Boolean(response.compatible) : null;
  const topReason = typeof response?.incompatibleReason === 'string' ? response.incompatibleReason.trim() : '';
  const responseCaps = response && response.capabilities && typeof response.capabilities === 'object' ? response.capabilities : null;
  const capabilityBlocked = options?.templatesSupported === false || responseCaps?.templates === false;
  const topBlocked = topCompatible === false || Boolean(topReason);
  const siteBlockReason = (capabilityBlocked || topBlocked)
    ? (topReason || String(options?.siteIncompatibleReason || '') || templateLevelUnsupportedReason(options?.level || ''))
    : '';
  const items = raw.map(normalizeTemplateSummary).filter(Boolean).map((item) => {
    if (!siteBlockReason) return item;
    let reason = siteBlockReason;
    if (item.compatible === false && item.incompatibleReason) {
      reason = (item.incompatibleReason.includes(siteBlockReason) || item.incompatibleReason.includes('当前站点层级不支持模板应用'))
        ? item.incompatibleReason
        : `${siteBlockReason}；${item.incompatibleReason}`;
    }
    return { ...item, compatible: false, canApply: false, incompatibleReason: reason, applyDisabledReason: reason };
  });
  const builtinCount = Number.isFinite(Number(response?.builtinCount))
    ? Number(response.builtinCount) : items.filter((t) => t.builtin).length;
  return {
    items,
    builtinCount,
    importedCount: items.length - builtinCount,
    total: items.length,
    notice: typeof response?.notice === 'string' ? response.notice : '',
    siteCompatible: siteBlockReason ? false : (topCompatible === null ? null : true),
    siteIncompatibleReason: siteBlockReason,
    templatesSupported: !siteBlockReason,
    capabilityBlocked,
  };
}

export function normalizeTemplateWarnings(warnings) {
  const list = Array.isArray(warnings) ? warnings : [];
  return list.map((warning) => {
    if (typeof warning === 'string') return { code: 'WARNING', label: '提醒', message: warning, rel: '', pageId: '', blockId: '', token: '' };
    const code = String(warning?.code || 'WARNING');
    const label = TEMPLATE_WARNING_LABELS[code] || '提醒';
    return {
      code,
      label,
      message: String(warning?.message || label),
      rel: String(warning?.rel || ''),
      pageId: String(warning?.pageId || ''),
      blockId: String(warning?.blockId || ''),
      blockType: String(warning?.blockType || ''),
      token: String(warning?.token || warning?.key || ''),
      mode: String(warning?.mode || ''),
      reason: String(warning?.reason || ''),
    };
  });
}

/** 模板详情（含经后端校验的片段/令牌/主题 CSS；前端二次过滤后用于沙箱预览） */
export function normalizeTemplateDetail(response) {
  const raw = response && typeof response === 'object'
    ? (response.template && typeof response.template === 'object' && response.template.id ? response.template : response)
    : {};
  const summary = normalizeTemplateSummary({ ...raw, builtin: raw.builtin !== undefined ? raw.builtin : response?.builtin, compatible: raw.compatible !== undefined ? raw.compatible : response?.compatible, incompatibleReason: raw.incompatibleReason ?? response?.incompatibleReason });
  if (!summary) return null;
  const rawBlocks = Array.isArray(raw.blocks) ? raw.blocks : [];
  const blocksDetailed = rawBlocks.map((b, index) => {
    if (typeof b === 'string') return { index, blockType: String(b), path: '', html: '' };
    return {
      index,
      blockType: String(b?.blockType || ''),
      path: String(b?.path || ''),
      html: typeof b?.html === 'string' ? b.html : '',
    };
  });
  const filesDetailed = Array.isArray(raw.files) ? raw.files.map((f) => (typeof f === 'string' ? { path: f } : { ...f })) : [];
  return {
    ...summary,
    notes: String(raw.notes || ''),
    blocksDetailed,
    tokens: raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : null,
    themeCss: typeof raw.themeCss === 'string' ? raw.themeCss : '',
    filesDetailed,
    fileCount: filesDetailed.length || summary.filesCount,
  };
}

/** 模板支持的 scope 选项（默认整站优先） */
export function templateScopeOptions(template) {
  const scope = Array.isArray(template?.scope) ? template.scope : [];
  return scope.filter((s) => s === 'site' || s === 'page').map((s) => ({
    scope: s,
    label: TEMPLATE_SCOPE_LABELS[s],
    short: TEMPLATE_SCOPE_SHORT[s],
  }));
}

export function defaultTemplateScope(template) {
  const options = templateScopeOptions(template);
  if (options.some((o) => o.scope === 'site')) return 'site';
  return options[0]?.scope || '';
}

/** 应用/计划禁用原因（空字符串表示可以生成计划）：必须 scope 兼容、持写锁、站点空闲、有当前页面（page scope） */
export function templateApplyDisabledReason({
  template, scope, lock, taskBusy = false, pageId = '', siteId = 'site', planning = false, applying = false, offline = false,
  templatesSupported = undefined, siteIncompatibleReason = '', level = '',
} = {}) {
  if (!template) return '请先选择模板';
  // 层级/能力原因优先：capabilities.templates=false 或后端 list 顶层 incompatibleReason
  if (templatesSupported === false) return String(siteIncompatibleReason || templateLevelUnsupportedReason(level));
  if (siteIncompatibleReason) return String(siteIncompatibleReason);
  if (template.compatible === false) return template.incompatibleReason || '模板目标与当前站点不兼容，无法应用';
  const allowed = Array.isArray(template.scope) ? template.scope : [];
  if (!scope || !allowed.includes(scope)) {
    return allowed.length ? `当前模板仅支持：${allowed.map((s) => TEMPLATE_SCOPE_SHORT[s] || s).join('、')}` : '模板未声明可应用范围';
  }
  if (!siteId) return '缺少站点信息，无法应用模板';
  if (offline) return '离线（仅草稿）状态下无法生成计划或应用模板；本地编辑与草稿仍保留';
  if (!lock || lock.status !== 'held' || !lock.lockId) {
    if (lock?.status === 'readonly') return '当前只读（写锁被其他会话占用），无法应用模板';
    if (lock?.status === 'lost') return '写锁已丢失，请重新获取或接管写锁后再应用模板';
    if (lock?.status === 'error') return '写锁获取失败，无法应用模板';
    if (lock?.status === 'acquiring') return '正在获取写锁…';
    return '未持有写锁，无法应用模板';
  }
  if (taskBusy) return '站点有任务正在进行（构建 / 预览 / 保存等），暂不可应用模板';
  if (scope === 'page' && !pageId) return '仅当前页面应用需要打开一个具体页面';
  if (applying) return '模板应用处理中，请稍候…';
  if (planning) return '模板计划生成中，请稍候…';
  return '';
}

/** 应用计划请求体（后端白名单字段：siteId/templateId/version/scope/pageId/lockId） */
export function buildTemplatePlanPayload({ siteId, template, scope, pageId = '', lockId = '' } = {}) {
  const sid = String(siteId || '');
  if (!sid) throw makeError('SITE_ID_REQUIRED', '缺少站点 ID，无法生成模板计划');
  const templateId = String(template?.id || '');
  const version = String(template?.version || '');
  if (!templateId || !version) throw makeError('INVALID_TEMPLATE_ID', '缺少模板 id/version，无法生成模板计划');
  if (scope !== 'site' && scope !== 'page') throw makeError('INVALID_SCOPE', 'scope 必须为 site 或 page');
  if (scope === 'page' && !String(pageId || '')) throw makeError('INVALID_PAGE_ID', 'scope=page 时必须提供当前页面 ID');
  const lid = String(lockId || '');
  if (!lid) throw makeError('LOCK_LOST', '未持有写锁，无法生成模板计划');
  const payload = { siteId: sid, templateId, version, scope, lockId: lid };
  if (scope === 'page') payload.pageId = String(pageId);
  return payload;
}

export function normalizeTemplatePlan(response) {
  const raw = response && typeof response === 'object' ? response : {};
  const changes = (Array.isArray(raw.changes) ? raw.changes : []).map((c) => ({
    rel: String(c?.rel || ''),
    action: String(c?.action || ''),
    actionLabel: TEMPLATE_ACTION_LABELS[c?.action] || String(c?.action || '变更'),
    diffSummary: String(c?.diffSummary || ''),
    blockId: String(c?.blockId || ''),
    blockType: String(c?.blockType || ''),
    token: String(c?.token || ''),
    mode: String(c?.mode || ''),
  }));
  const impacts = (Array.isArray(raw.impacts) ? raw.impacts : []).map((i) => ({
    pageId: String(i?.pageId || ''),
    title: String(i?.title || i?.pageId || ''),
  }));
  const warnings = normalizeTemplateWarnings(raw.warnings);
  const files = Array.from(new Set([
    ...(Array.isArray(raw.files) ? raw.files.map((f) => (typeof f === 'string' ? f : String(f?.rel || ''))) : []),
    ...changes.map((c) => c.rel),
  ].filter(Boolean)));
  const template = raw.template && typeof raw.template === 'object' ? raw.template : {};
  return {
    ok: raw.ok !== false && Boolean(raw.planId),
    planId: String(raw.planId || ''),
    siteId: String(raw.siteId || ''),
    template: { id: String(template.id || ''), version: String(template.version || ''), name: String(template.name || template.id || ''), builtin: Boolean(template.builtin) },
    scope: raw.scope === 'page' ? 'page' : 'site',
    scopeLabel: TEMPLATE_SCOPE_LABELS[raw.scope === 'page' ? 'page' : 'site'],
    pageId: String(raw.pageId || ''),
    expiresAt: String(raw.expiresAt || ''),
    expiresAtText: raw.expiresAt ? formatSnapshotTime(raw.expiresAt) : '',
    changes,
    impacts,
    warnings,
    requiresConfirm: raw.requiresConfirm !== false,
    files,
    changeCount: changes.length,
    impactCount: impacts.length,
  };
}

/** expected：来自当前编辑器基线（plan 涉及文件）；未知文件不写入，由后端按计划 beforeSha 再次校验 */
export function buildTemplateApplyExpected({ plan, files } = {}) {
  const expected = {};
  const rels = Array.from(new Set([
    ...(Array.isArray(plan?.files) ? plan.files : []),
    ...(Array.isArray(plan?.changes) ? plan.changes.map((c) => c?.rel) : []),
  ].filter((rel) => typeof rel === 'string' && rel)));
  for (const rel of rels) {
    const file = files && typeof files === 'object' ? files[rel] : null;
    if (!file) continue;
    if (file.baseline && typeof file.baseline.sha256 === 'string') expected[rel] = file.baseline.sha256;
    else if (file.exists === false || file.baseline === null) expected[rel] = null;
  }
  return expected;
}

export function templateApplyAttemptKey({ planId = '', lockId = '', expected = {} } = {}) {
  return JSON.stringify({ planId: String(planId), lockId: String(lockId), expected: expected || {} });
}

/** apply requestId：同一计划+锁+expected 的网络错误重试复用同一 requestId；否则新 ID */
export function pickTemplateApplyRequestId({ previous = null, payload = {}, generate } = {}) {
  const key = templateApplyAttemptKey(payload);
  if (previous && previous.key === key && previous.reusable && previous.requestId) {
    return { key, requestId: previous.requestId, reused: true };
  }
  const requestId = typeof generate === 'function' ? String(generate() || '') : '';
  return { key, requestId, reused: false };
}

/** apply 请求体（后端白名单字段：siteId/planId/requestId/lockId/expected） */
export function buildTemplateApplyPayload({ siteId, plan, lockId = '', requestId, expected = {} } = {}) {
  const sid = String(siteId || '');
  if (!sid) throw makeError('SITE_ID_REQUIRED', '缺少站点 ID，无法应用模板');
  const planId = String(plan?.planId || plan || '');
  if (!planId) throw makeError('INVALID_PLAN_ID', '缺少应用计划 ID，请重新生成计划');
  const rid = String(requestId || '');
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(rid)) throw makeError('INVALID_REQUEST_ID', '缺少或非法的 requestId');
  const lid = String(lockId || '');
  if (!lid) throw makeError('LOCK_LOST', '未持有写锁，无法应用模板');
  return { siteId: sid, planId, requestId: rid, lockId: lid, expected: expected && typeof expected === 'object' && !Array.isArray(expected) ? { ...expected } : {} };
}

export function normalizeTemplateApplyResult(response) {
  const raw = response && typeof response === 'object' ? response : {};
  const files = (Array.isArray(raw.files) ? raw.files : []).map((f) => {
    if (typeof f === 'string') return { rel: f, exists: true, sha256: '', size: 0 };
    return {
      rel: String(f?.rel || ''),
      exists: f?.exists !== false,
      sha256: String(f?.sha256 || ''),
      size: Number.isFinite(Number(f?.size)) ? Number(f.size) : 0,
    };
  }).filter((f) => f.rel);
  const applied = raw.appliedTemplate && typeof raw.appliedTemplate === 'object' ? raw.appliedTemplate : {};
  const snapshotId = String(raw.snapshotId || '');
  return {
    ok: Boolean(snapshotId) && raw.ok !== false,
    snapshotId,
    appliedTemplate: { id: String(applied.id || ''), version: String(applied.version || '') },
    files,
    filesCount: files.length,
    warnings: normalizeTemplateWarnings(raw.warnings),
    rollbackHint: snapshotId
      ? `应用前快照已创建：${snapshotId}；可在版本历史中回滚到该快照。`
      : '未返回应用前快照 ID；请打开版本历史确认并回滚。',
  };
}

/* ------------------------------------------------------------------ */
/* 本地导入：大小/路径前置校验、base64、请求体、预检模型               */
/* ------------------------------------------------------------------ */

export function utf8ByteLength(text) {
  const value = String(text ?? '');
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  return unescape(encodeURIComponent(value)).length;
}

/** 字节 → base64（分块避免栈溢出；Node 测试与浏览器均可用） */
export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + chunk)));
    }
    return btoa(binary);
  }
  if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
  throw new Error('当前环境不支持 base64 编码');
}

export function base64DecodedSize(base64) {
  const text = String(base64 || '');
  if (!text) return 0;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((text.length * 3) / 4) - pad);
}

export function formatTemplateBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/** 本地路径基础校验（与后端 zip-read 路径规则对齐的基本前置检查；最终以后端校验为准） */
export function validateTemplateEntryPath(rawPath) {
  const raw = String(rawPath ?? '');
  if (!raw) return '路径为空';
  if (raw.length > 260) return '路径超过 260 字符';
  if (raw.includes('\\')) return '不能包含反斜杠';
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return '不能为绝对路径或盘符路径';
  if (INVALID_PATH_CHARS.test(raw)) return '包含非法字符';
  const segs = raw.split('/');
  for (const seg of segs) {
    if (!seg) return '包含空路径段';
    if (seg === '.' || seg === '..') return '不能包含 . 或 .. 路径段';
    if (seg.startsWith('.')) return '不能包含隐藏文件/目录';
    if (seg.endsWith('.') || seg.endsWith(' ')) return '路径段不能以点或空格结尾';
    if (WINDOWS_RESERVED.test(seg.split('.')[0])) return '包含 Windows 保留设备名';
  }
  return '';
}

/**
 * 本地文件选择前置校验（仅基于元数据，不读取内容、不发起网络）：
 * zip：单个 ≤10MB 的 .zip；文件夹：非空、≤256 文件、单文件 ≤2MB、总量 ≤10MB、路径基本合法。
 */
export function validateLocalTemplateSelection({ kind = 'zip', files = [] } = {}) {
  const list = Array.isArray(files) ? files : [];
  const errors = [];
  const warnings = [];
  let totalBytes = 0;
  for (const file of list) {
    totalBytes += Number.isFinite(Number(file?.size)) ? Number(file.size) : 0;
  }
  if (kind === 'zip') {
    if (!list.length) errors.push('请选择本地 .zip 模板包');
    else if (list.length > 1) errors.push('一次只能导入一个 .zip 模板包');
    if (list.length === 1) {
      const file = list[0];
      const name = String(file.name || '');
      if (!/\.zip$/i.test(name)) errors.push(`仅支持本地 .zip 模板包：${name || '未命名文件'}（不支持 URL / 在线抓取）`);
      if (!Number.isFinite(Number(file.size)) || Number(file.size) <= 0) errors.push(`模板包为空：${name || '未命名文件'}`);
      else if (Number(file.size) > TEMPLATE_IMPORT_LIMITS.maxArchiveBytes) {
        errors.push(`模板包原始大小超过 10MB 上限（当前 ${formatTemplateBytes(file.size)}）`);
      }
    }
    return { ok: errors.length === 0, errors, warnings, totalBytes, fileCount: list.length, kind: 'zip' };
  }
  if (kind === 'files' || kind === 'folder') {
    if (!list.length) errors.push('请选择模板文件夹（包含 manifest.json）');
    if (list.length > TEMPLATE_IMPORT_LIMITS.maxFiles) {
      errors.push(`模板文件数超过上限（最多 ${TEMPLATE_IMPORT_LIMITS.maxFiles} 个，当前 ${list.length} 个）`);
    }
    if (totalBytes > TEMPLATE_IMPORT_LIMITS.maxTotalBytes) {
      errors.push(`模板文件夹总大小超过 10MB 上限（当前 ${formatTemplateBytes(totalBytes)}）`);
    }
    for (const file of list) {
      const path = String(file?.path || file?.webkitRelativePath || file?.name || '');
      const size = Number.isFinite(Number(file?.size)) ? Number(file.size) : 0;
      const pathErr = validateTemplateEntryPath(path);
      if (pathErr) errors.push(`模板路径不合法：${path || '（空）'}（${pathErr}）`);
      if (size > TEMPLATE_IMPORT_LIMITS.maxFileBytes) {
        errors.push(`单个文件超过 2MB 上限：${path || '（未知文件）'}（${formatTemplateBytes(size)}）`);
      }
    }
    return { ok: errors.length === 0, errors, warnings, totalBytes, fileCount: list.length, kind: 'files' };
  }
  return { ok: false, errors: ['仅支持本地 .zip 模板包或本地文件夹导入'], warnings, totalBytes, fileCount: list.length, kind: '' };
}

/** 导入请求体（仅 kind/fileName/base64/files/dryRun；不包含其它字段） */
export function buildTemplateImportRequest({ kind = 'zip', fileName = '', base64 = '', files = null, dryRun = true } = {}) {
  const dry = Boolean(dryRun);
  if (kind === 'zip') {
    if (typeof base64 !== 'string' || !base64) throw makeError('MISSING_BASE64', 'zip 模板包缺少本地内容');
    const request = { kind: 'zip', base64, dryRun: dry };
    if (fileName) request.fileName = String(fileName).slice(0, 255);
    return request;
  }
  if (kind === 'files' || kind === 'folder') {
    if (!Array.isArray(files) || !files.length) throw makeError('INVALID_IMPORT_BODY', '模板文件夹内容为空');
    const entries = files.map((f) => ({ path: String(f?.path || ''), base64: String(f?.base64 || '') }));
    if (entries.some((f) => !f.path || !f.base64)) throw makeError('INVALID_IMPORT_BODY', '模板文件夹条目缺少路径或内容');
    const request = { kind: 'files', files: entries, dryRun: dry };
    if (fileName) request.fileName = String(fileName).slice(0, 255);
    return request;
  }
  throw makeError('INVALID_KIND', '仅支持 zip 或文件夹导入');
}

/** JSON 请求体大小上限（≤14MB） */
export function checkTemplateImportJsonSize(payload) {
  const bytes = utf8ByteLength(JSON.stringify(payload ?? {}));
  const ok = bytes <= TEMPLATE_IMPORT_LIMITS.maxJsonBytes;
  return {
    ok,
    bytes,
    sizeText: formatTemplateBytes(bytes),
    error: ok ? '' : `导入请求超过 14MB JSON 上限（当前 ${formatTemplateBytes(bytes)}），请减小模板包体积后重试`,
  };
}

/** 导入预检结果模型（dryRun 响应） */
export function buildTemplateImportPreflight(response, { fileName = '', kind = 'zip' } = {}) {
  const raw = response && typeof response === 'object' ? response : {};
  const template = normalizeTemplateSummary(raw.template || raw.detail || {});
  const warnings = normalizeTemplateWarnings(raw.warnings);
  const name = template ? `${template.name}（${template.id}@${template.version}）` : String(fileName || '模板包');
  return {
    ok: raw.ok !== false && Boolean(template || raw.dryRun),
    dryRun: raw.dryRun !== false,
    template,
    warnings,
    fileName: String(fileName || ''),
    kind: kind === 'zip' ? 'zip' : 'files',
    message: `预检通过：${name}。确认后将导入本地模板库；不会修改站点或联网。`,
  };
}

/** 导入成功结果模型 */
export function buildTemplateImportResult(response, { fileName = '' } = {}) {
  const raw = response && typeof response === 'object' ? response : {};
  const template = normalizeTemplateSummary(raw.template || raw.detail || {});
  const warnings = normalizeTemplateWarnings(raw.warnings);
  const name = template ? `${template.name}（${template.id}@${template.version}）` : '模板';
  return {
    ok: raw.ok === true || Boolean(template),
    template,
    warnings,
    fileName: String(fileName || ''),
    message: `已导入模板：${name}，模板库已刷新；不会改动已应用模板的站点文件。`,
  };
}

/* ------------------------------------------------------------------ */
/* 沙箱预览文档拼装（无脚本 / 无外部资源 / 二次过滤）                   */
/* ------------------------------------------------------------------ */

/** 主题 CSS 过滤：移除 @import、远程 url()、expression/javascript/behavior 与可逃逸 style 的字符 */
export function sanitizeTemplateCss(css) {
  let text = String(css ?? '');
  text = text.replace(/<\/?style\b[^>]*>/gi, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  text = text.replace(/@import\b[^;]*;?/gi, '');
  text = text.replace(/@font-face\s*\{[^}]*\}/gi, '');
  text = text.replace(/expression\s*\(/gi, 'blocked(');
  text = text.replace(/javascript\s*:/gi, 'blocked:');
  text = text.replace(/behavior\s*:[^;}]*/gi, '');
  text = text.replace(/-moz-binding\s*:[^;}]*/gi, '');
  // url(): 仅允许 data: 图片/字体，其余（http/https//、file、相对路径）一律移除
  text = text.replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (match, quote, value) => {
    const target = String(value || '').trim();
    if (/^data:(?:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml)|font\/)/i.test(target)) return `url("${target.replace(/["')<>]/g, '')}")`;
    return 'none';
  });
  text = text.replace(/[<>]/g, '');
  return text;
}

const PREVIEW_VOID_TAGS = new Set(['br', 'hr', 'img']);
const PREVIEW_ALLOWED_TAGS = new Set([
  'article', 'aside', 'b', 'blockquote', 'br', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
  'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre',
  's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'time', 'tr', 'u', 'ul',
]);
const PREVIEW_DANGEROUS_WITH_CONTENT = /<(script|style|iframe|object|embed|svg|math|template|noscript|textarea|title|form|select|button|canvas|audio|video)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const PREVIEW_DANGEROUS_TAGS = /<\/?(?:script|style|iframe|object|embed|svg|math|template|noscript|textarea|title|form|select|button|input|canvas|audio|video|source|track|link|meta|base|frame|frameset|applet)\b[^>]*\/?>/gi;
const PREVIEW_ALLOWED_ATTRS = new Set(['class', 'id', 'role', 'title', 'alt', 'width', 'height', 'colspan', 'rowspan', 'scope', 'aria-label', 'aria-hidden', 'aria-level']);

/**
 * 模板片段 HTML 二次过滤（纵深防御：后端已拒绝脚本；此处仍仅保留无脚本/无外部加载的标签与属性）。
 * 丢弃 script/style/iframe/表单/svg 等危险标签与内容；仅保留安全标签；仅保留允许属性与 data-sf-*；
 * 丢弃全部事件属性、href/src/style 属性；非标签文本仅转义 < >。
 */
export function sanitizeTemplateHtml(html) {
  let text = String(html ?? '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(PREVIEW_DANGEROUS_WITH_CONTENT, '');
  text = text.replace(PREVIEW_DANGEROUS_TAGS, '');
  const tokens = text.split(/(<\/?[a-zA-Z][^>]*>)/g);
  const out = [];
  for (const token of tokens) {
    if (!token) continue;
    if (!/^<\/?[a-zA-Z]/.test(token)) {
      out.push(token.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
      continue;
    }
    const closing = /^<\//.test(token);
    const nameMatch = token.match(/^<\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/);
    const tag = String(nameMatch?.[1] || '').toLowerCase();
    if (!PREVIEW_ALLOWED_TAGS.has(tag)) continue;
    if (closing) { out.push(`</${tag}>`); continue; }
    const selfClosing = /\/\s*>$/.test(token);
    const attrText = token.replace(/^<\s*[a-zA-Z][a-zA-Z0-9-]*/, '').replace(/\/?\s*>$/, '');
    const kept = [];
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = attrRe.exec(attrText)) !== null) {
      const attrName = String(m[1] || '').toLowerCase();
      if (attrName.startsWith('on') || attrName === 'style' || attrName === 'href' || attrName === 'src' || attrName === 'srcdoc' || attrName === 'action' || attrName === 'formaction' || attrName === 'xlink:href' || attrName === 'target') continue;
      const allowed = PREVIEW_ALLOWED_ATTRS.has(attrName) || /^data-(?:sf-[a-z0-9-]+|[a-z0-9-]+)$/.test(attrName) || attrName === 'aria-hidden' || attrName === 'aria-label';
      if (!allowed) continue;
      const value = m[2] ?? m[3] ?? m[4] ?? '';
      kept.push(`${attrName}="${escapeHtml(value)}"`);
    }
    if (PREVIEW_VOID_TAGS.has(tag)) out.push(`<${tag}${kept.length ? ` ${kept.join(' ')}` : ''}>`);
    else out.push(`<${tag}${kept.length ? ` ${kept.join(' ')}` : ''}>`);
    if (selfClosing && !PREVIEW_VOID_TAGS.has(tag)) out.push(`</${tag}>`);
  }
  return out.join('');
}

/** 模板 tokens（light/dark）→ CSS 变量（过滤属性名与危险值） */
export function buildTemplateTokensCss(tokens) {
  if (!tokens || typeof tokens !== 'object') return '';
  const collect = (mode) => {
    const obj = tokens[mode];
    if (!obj || typeof obj !== 'object') return '';
    const decls = [];
    for (const [name, rawValue] of Object.entries(obj)) {
      if (!/^--[A-Za-z0-9_-]+$/.test(name)) continue;
      const value = String(rawValue ?? '')
        .replace(/[;{}<>]/g, '')
        .replace(/url\s*\(/gi, 'none(')
        .replace(/expression\s*\(/gi, 'blocked(')
        .replace(/javascript\s*:/gi, 'blocked:')
        .trim();
      if (!value) continue;
      decls.push(`${name}: ${value};`);
    }
    return decls.join(' ');
  };
  const light = collect('light');
  const dark = collect('dark');
  let css = '';
  if (light) css += `:root { ${light} }\n`;
  if (dark) css += `@media (prefers-color-scheme: dark) { :root { ${dark} } }\n`;
  return css;
}

/** 构建无脚本、无外部资源的沙箱预览文档（用于 iframe sandbox="" srcdoc） */
export function buildTemplatePreviewDoc({ detail, template } = {}) {
  const d = detail || template || {};
  const blocks = Array.isArray(d.blocksDetailed)
    ? d.blocksDetailed
    : (Array.isArray(d.blocks) ? d.blocks : []);
  const bodyParts = [];
  for (const block of blocks) {
    const blockType = String(block?.blockType || '');
    const html = typeof block === 'string' ? block : String(block?.html || '');
    if (!html.trim()) continue;
    bodyParts.push(`<section class="tpl-block" data-template-block-type="${escapeHtml(blockType)}">${sanitizeTemplateHtml(html)}</section>`);
  }
  if (!bodyParts.length) bodyParts.push('<p class="tpl-empty">该模板未提供可预览的区块片段。</p>');
  const baseCss = [
    'html,body{margin:0;padding:0;background:#f7f6f3;color:#1c1917;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}',
    'body{padding:16px;line-height:1.55}',
    '.tpl-block{margin:0 0 14px;padding:14px;border:1px solid #e5e0d8;border-radius:12px;background:#fff}',
    '.tpl-block h1,.tpl-block h2,.tpl-block h3{margin:0 0 8px;line-height:1.2}',
    '.tpl-block p{margin:0 0 8px}',
    '.tpl-empty{color:#78716c;font-size:13px}',
    '.tpl-preview-note{margin:16px 0 0;padding-top:8px;border-top:1px dashed #d6d3d1;color:#78716c;font-size:11px}',
    '*{max-width:100%}',
  ].join('\n');
  const themeCss = sanitizeTemplateCss(d.themeCss || '');
  const tokensCss = buildTemplateTokensCss(d.tokens || null);
  // meta content 使用双引号属性，单引号无需转义（保持 CSP 原文，浏览器解析后严格生效）
  const csp = escapeHtml(TEMPLATE_PREVIEW_CSP).replace(/&#39;/g, "'");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${baseCss}\n${tokensCss}\n${themeCss}</style></head><body>${bodyParts.join('\n')}<p class="tpl-preview-note">模板沙箱预览（sandbox 无脚本、不加载外部资源，仅展示经校验的片段/令牌/主题样式）</p></body></html>`;
}

/** 详情元数据视图模型 */
export function buildTemplateDetailModel(detail) {
  const d = detail || {};
  return {
    key: d.key || `${d.id || ''}@${d.version || ''}`,
    id: d.id || '',
    version: d.version || '',
    name: d.name || d.id || '模板',
    author: d.author || '未声明',
    license: d.license || '未声明',
    source: d.source || '本地模板库',
    description: d.description || '',
    notes: d.notes || '',
    scope: Array.isArray(d.scope) ? d.scope : [],
    scopeText: d.scopeText || '',
    targetText: d.targetText || '',
    blocks: Array.isArray(d.blocksDetailed) ? d.blocksDetailed.map((b) => b.blockType).filter(Boolean) : [],
    blocksDetailed: Array.isArray(d.blocksDetailed) ? d.blocksDetailed : [],
    hasTokens: Boolean(d.tokens),
    hasThemeCss: Boolean(d.themeCss),
    themeCssLength: String(d.themeCss || '').length,
    tokens: d.tokens || null,
    filesDetailed: Array.isArray(d.filesDetailed) ? d.filesDetailed : [],
    fileCount: Number.isFinite(Number(d.fileCount)) ? Number(d.fileCount) : (Array.isArray(d.filesDetailed) ? d.filesDetailed.length : 0),
    builtin: Boolean(d.builtin),
    builtinText: d.builtin ? '内置模板（只读）' : '已导入模板',
    compatible: d.compatible !== false,
    incompatibleReason: d.incompatibleReason || '',
    warnings: Array.isArray(d.warnings) ? d.warnings : [],
  };
}

/* ------------------------------------------------------------------ */
/* 中文错误映射                                                        */
/* ------------------------------------------------------------------ */

function templateError(code, title, message, hint, extra = {}) {
  return {
    code,
    title,
    message,
    hint,
    retryable: extra.retryable !== undefined ? Boolean(extra.retryable) : true,
    keepLocal: true,
    errors: Array.isArray(extra.errors) ? extra.errors.map(String).filter(Boolean) : [],
    warnings: normalizeTemplateWarnings(extra.warnings),
    status: Number(extra.status) || 0,
  };
}

export function extractTemplateErrorItems(error) {
  const rawErrors = error?.details?.errors ?? error?.errors ?? null;
  const list = Array.isArray(rawErrors) ? rawErrors : [];
  return list.map((item) => (typeof item === 'string' ? item : String(item?.message || item || ''))).filter(Boolean);
}

export function describeTemplateError(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status) || 0;
  const detail = String(error?.message || error?.detail || '').trim();
  const errors = extractTemplateErrorItems(error);
  const warnings = Array.isArray(error?.details?.warnings) ? error.details.warnings : (Array.isArray(error?.warnings) ? error.warnings : []);
  const withDetail = (text) => (detail && !text.includes(detail) ? `${text}（${detail}）` : text);
  const base = { errors, warnings, status };
  switch (code) {
    case 'TEMPLATE_INVALID':
      return templateError(code, '模板包校验失败（TEMPLATE_INVALID）', withDetail('模板包未通过校验，未导入任何文件；模板库与站点保持不变。'), '请根据逐条错误修正模板包后重新预检；模板不允许脚本、外部资源或非法路径。', { ...base, retryable: true });
    case 'TEMPLATE_EXISTS':
      return templateError(code, '模板已存在（TEMPLATE_EXISTS）', withDetail('相同 id@version 的模板已存在（内置模板只读）'), '请修改 manifest 中的 id/version，或先删除已导入的旧版本。', { ...base, retryable: false });
    case 'TEMPLATE_BUILTIN_READONLY':
      return templateError(code, '内置模板只读，不可删除（TEMPLATE_BUILTIN_READONLY）', withDetail('内置模板随 SiteForge 提供，不可删除或修改。'), '已导入模板可删除；内置模板请保留使用。', { ...base, retryable: false });
    case 'TEMPLATE_NOT_FOUND':
      return templateError(code, '模板不存在（TEMPLATE_NOT_FOUND）', withDetail('模板库中未找到该模板 id@version。'), '请刷新模板库列表后重试；已删除的模板需重新导入。', { ...base, retryable: false });
    case 'TEMPLATE_ASSET_NOT_FOUND':
      return templateError(code, '模板缩略图不可用（TEMPLATE_ASSET_NOT_FOUND）', withDetail('该模板未提供缩略图或资产不存在。'), '不影响模板列表与详情查看，将显示无图占位。', { ...base, retryable: false });
    case 'TEMPLATE_CORRUPT':
      return templateError(code, '模板库条目损坏（TEMPLATE_CORRUPT）', withDetail('已导入模板的本地文件校验失败，可能被外部修改。'), '请删除该导入模板后重新导入合法模板包。', { ...base, retryable: false });
    case 'TEMPLATE_SCOPE_NOT_ALLOWED':
      return templateError(code, '模板不支持所选应用范围（TEMPLATE_SCOPE_NOT_ALLOWED）', withDetail('该模板的 scope 不包含当前选择的应用范围。'), '请切换为模板支持的范围（整站 / 仅当前页面）后重新生成计划。', { ...base, retryable: true });
    case 'TEMPLATE_NOT_APPLICABLE_TO_PAGE':
      return templateError(code, '模板不适用于当前页面（TEMPLATE_NOT_APPLICABLE_TO_PAGE）', withDetail('仅当前页面应用要求页面具备对应契约与可替换区块。'), '请切换到适用的页面或改用整站范围；本地编辑与草稿未受影响。', { ...base, retryable: true });
    case 'TEMPLATE_INCOMPATIBLE':
      return templateError(code, '模板与当前站点不兼容（TEMPLATE_INCOMPATIBLE）', withDetail('模板声明的目标框架/契约与当前站点不匹配。'), '请选择与当前站点类型兼容的模板；仍可查看详情与沙箱预览。', { ...base, retryable: false });
    case 'TEMPLATE_LEVEL_UNSUPPORTED':
      return templateError(code, `${TEMPLATE_LEVEL_UNSUPPORTED_REASON}（TEMPLATE_LEVEL_UNSUPPORTED）`, withDetail(`${TEMPLATE_LEVEL_UNSUPPORTED_REASON}：当前站点未开放模板应用能力；未修改任何文件、未创建快照、未写入站点。`), '模板库仍可查看详情、沙箱预览、导入与删除（库级操作）；如需应用模板请切换到支持模板应用的层级（L1 或满足契约条件的 L2a）；本地编辑与草稿已保留。', { ...base, retryable: false });
    case 'TEMPLATE_NO_APPLICABLE_BLOCK':
      return templateError(code, '没有可应用的目标区块（TEMPLATE_NO_APPLICABLE_BLOCK）', withDetail('模板未产生任何可应用的变更，未修改站点文件、未创建快照。'), '请确认当前页面包含对应类型且可替换（非受保护 / 非嵌套 / 非表达式内）的区块，或改用其他模板；本地修改与草稿未受影响。', { ...base, retryable: true });
    case 'PLAN_STALE':
      return templateError(code, '应用计划已过期或基线已变化（PLAN_STALE）', withDetail('计划生成后目标文件或区块发生变化，需要重新生成计划。'), '请重新生成应用计划后再次确认应用；本地编辑与草稿已保留。', { ...base, retryable: true });
    case 'PLAN_EXPIRED':
    case 'TEMPLATE_PLAN_NOT_FOUND':
    case 'INVALID_PLAN_ID':
      return templateError(code, '应用计划已过期或不存在（PLAN_STALE）', withDetail('计划可能已超过 10 分钟有效期或已被使用/清理。'), '请重新生成应用计划；本地编辑与草稿未受影响。', { ...base, retryable: true });
    case 'TEMPLATE_PLAN_CONFLICT':
      return templateError(code, '模板目标区块区间冲突（TEMPLATE_PLAN_CONFLICT）', withDetail('目标区块替换区间重叠，无法安全生成或应用计划。'), '请重新生成计划或改用其他模板；未修改任何文件。', { ...base, retryable: true });
    case 'CONFLICT':
      return templateError(code, '文件基线冲突（CONFLICT）', withDetail('磁盘文件在计划生成后被修改，与应用基线不一致。'), '请重新生成应用计划并确认最新基线；本地编辑与草稿已保留。', { ...base, retryable: true });
    case 'TEMPLATE_FRONTMATTER_CHANGED':
      return templateError(code, '模板应用不得修改 frontmatter（TEMPLATE_FRONTMATTER_CHANGED）', withDetail('应用结果会改变目标文件 frontmatter，已拒绝。'), '请重新生成计划或更换模板；frontmatter 不会被修改。', { ...base, retryable: false });
    case 'TEMPLATE_PLACEHOLDER_INVALID':
      return templateError(code, '模板占位符渲染失败（TEMPLATE_PLACEHOLDER_INVALID）', withDetail('模板中的站点占位符无法安全渲染（可能残留未知占位符）。'), '请检查模板 manifest/片段中的 {{site.*}} 占位符后重新导入；站点未被修改。', { ...base, retryable: false });
    case 'TEMPLATE_CONTRACT_INVALID':
    case 'TEMPLATE_BLOCK_ID_DUPLICATE':
      return templateError(code, '模板应用后的区块契约校验失败（TEMPLATE_CONTRACT_INVALID）', withDetail('应用模板后会导致区块契约无效或块 ID 重复，已拒绝。'), '请更换模板或调整页面区块；站点文件未被修改。', { ...base, retryable: false });
    case 'TEMPLATE_TARGET_UNREADABLE':
      return templateError(code, '目标文件不可编辑（TEMPLATE_TARGET_UNREADABLE）', withDetail('目标文件只读、不可读或超出可写范围。'), '请确认站点层级与文件可写范围；本地编辑与草稿未受影响。', { ...base, retryable: false });
    case 'LOCK_LOST':
      return templateError(code, '写锁已失效（LOCK_LOST）', withDetail('当前编辑锁已过期或被其他会话接管，无法应用模板。'), '请重新获取或接管写锁后重新生成计划；本地编辑与草稿未丢失。', { ...base, retryable: false });
    case 'SITE_BUSY':
      return templateError(code, '站点正忙（SITE_BUSY）', withDetail('站点正在执行构建、预览、保存或其它模板操作。'), '请等待当前任务结束后重试；本地编辑与草稿已保留。', { ...base, retryable: true });
    case 'LEVEL_READ_ONLY':
      return templateError(code, '当前站点层级仅只读（LEVEL_READ_ONLY）', withDetail('当前支持层级不开放模板应用写入。'), '可浏览模板库与详情，但不能应用模板；请切换到可写站点。', { ...base, retryable: false });
    case 'MISSING_BASE64':
    case 'INVALID_KIND':
    case 'INVALID_DRYRUN':
    case 'INVALID_FILE_NAME':
    case 'INVALID_IMPORT_BODY':
    case 'UNKNOWN_FIELD':
      return templateError(code, `模板导入请求不合法（${code}）`, withDetail('导入请求参数未通过校验。'), '请重新选择本地 .zip 或文件夹后再预检；未修改模板库与站点。', { ...base, retryable: false });
    case 'INVALID_SCOPE':
    case 'INVALID_TEMPLATE_ID':
    case 'INVALID_TEMPLATE_VERSION':
    case 'INVALID_PAGE_ID':
    case 'INVALID_REQUEST_ID':
      return templateError(code, `模板应用请求不合法（${code}）`, withDetail('应用请求参数未通过校验。'), '请刷新模板详情后重试；本地编辑与草稿未受影响。', { ...base, retryable: false });
    case 'SITE_ID_REQUIRED':
      return templateError(code, '缺少站点信息（SITE_ID_REQUIRED）', withDetail('当前工作区缺少站点 ID。'), '请重新打开站点后重试。', { ...base, retryable: false });
    case 'NETWORK':
      return templateError(code, '无法连接本地服务（NETWORK）', withDetail('请求本地 SiteForge 服务失败。'), '请确认 SiteForge 仍在运行后重试；本地编辑与草稿已保留。', { ...base, retryable: true });
    case 'OFFLINE':
      return templateError(code, '离线状态下无法执行该模板操作（OFFLINE）', withDetail('当前处于离线（仅草稿）模式，模板预检/列表/计划/应用/删除需要连接本机 SiteForge 服务。'), '可继续本地编辑与草稿/撤销；恢复连接后重新载入再操作，本地编辑与草稿不会丢失。', { ...base, retryable: true });
    case 'SESSION_INVALID':
    case 'AUTH_REQUIRED':
      return templateError(code, '会话已失效，请刷新页面', withDetail('本地服务会话令牌无效或已过期。'), '刷新页面后重试；本地草稿仍保存在 IndexedDB。', { ...base, retryable: false });
    default:
      break;
  }
  if (status === 413) return templateError(code || 'PAYLOAD_TOO_LARGE', '模板包或请求内容过大（413）', withDetail('导入 JSON 或模板包超过服务端大小上限（原始/解压 ≤10MB，JSON ≤14MB）。'), '请减小模板包体积后重新预检；未修改模板库与站点。', { ...base, retryable: true });
  if (status === 422) return templateError(code || 'TEMPLATE_INVALID', `模板校验或应用失败（${code || '422'}）`, withDetail('模板包或应用请求未通过服务端校验。'), '请查看错误详情并按提示修正后重试；本地编辑与草稿未受影响。', { ...base, retryable: true });
  if (status === 409) return templateError(code || 'CONFLICT', `模板操作冲突（${code || '409'}）`, withDetail('模板库或站点状态与请求不一致。'), '请刷新模板库或重新生成计划后重试；未静默覆盖任何文件。', { ...base, retryable: true });
  if (status === 404) return templateError(code || 'NOT_FOUND', `模板或接口不存在（${code || '404'}）`, withDetail('未找到对应的模板、计划或接口。'), '请刷新模板库列表后重试。', { ...base, retryable: false });
  if (status === 403) return templateError(code || 'FORBIDDEN', `当前操作被拒绝（${code || '403'}）`, withDetail('当前层级或权限不允许该模板操作。'), '请确认站点层级与写锁状态后重试。', { ...base, retryable: false });
  if (status === 400) return templateError(code || 'BAD_REQUEST', `模板请求不合法（${code || '400'}）`, withDetail('请求参数未通过服务端校验。'), '请刷新模板库后重试。', { ...base, retryable: false });
  if (code) return templateError(code, `模板操作失败（${code}）`, withDetail('模板操作未成功完成。'), '请查看详情或稍后重试；本地编辑与草稿已保留。', { ...base, retryable: true });
  return templateError('TEMPLATE_FAILED', '模板操作失败', withDetail('模板操作未成功完成。'), '请稍后重试；本地编辑与草稿已保留。', { ...base, retryable: true });
}

export default {
  TEMPLATE_IMPORT_LIMITS,
  TEMPLATE_COPYRIGHT_NOTICE,
  TEMPLATE_PREVIEW_CSP,
  TEMPLATE_SCOPE_LABELS,
  TEMPLATE_SCOPE_SHORT,
  TEMPLATE_ACTION_LABELS,
  TEMPLATE_WARNING_LABELS,
  escapeHtml,
  normalizeTemplateSummary,
  normalizeTemplateList,
  normalizeTemplateWarnings,
  normalizeTemplateDetail,
  templateScopeOptions,
  defaultTemplateScope,
  TEMPLATE_LEVEL_UNSUPPORTED_CODE,
  TEMPLATE_LEVEL_UNSUPPORTED_REASON,
  templateLevelUnsupportedReason,
  templateApplyDisabledReason,
  buildTemplatePlanPayload,
  normalizeTemplatePlan,
  buildTemplateApplyExpected,
  templateApplyAttemptKey,
  pickTemplateApplyRequestId,
  buildTemplateApplyPayload,
  normalizeTemplateApplyResult,
  utf8ByteLength,
  bytesToBase64,
  base64DecodedSize,
  formatTemplateBytes,
  validateTemplateEntryPath,
  validateLocalTemplateSelection,
  buildTemplateImportRequest,
  checkTemplateImportJsonSize,
  buildTemplateImportPreflight,
  buildTemplateImportResult,
  sanitizeTemplateCss,
  sanitizeTemplateHtml,
  buildTemplateTokensCss,
  buildTemplatePreviewDoc,
  buildTemplateDetailModel,
  extractTemplateErrorItems,
  describeTemplateError,
};
