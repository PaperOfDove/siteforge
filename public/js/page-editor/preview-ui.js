/**
 * 页面编辑器 · Phase 3B 真实构建预览 UI 纯逻辑（无 DOM 访问，可在 Node 直接导入）。
 *
 * 覆盖：预览请求 payload（仅脏文件、无脏时空数组、requestId/lockId/pageId）、幂等键、
 * 错误中文文案、阶段/进度/日志/状态/耗时派生、任务轮询器（自封装 GET /api/jobs/:id?since=seq）、
 * 结果模型（previewUrl/pagePath/基于提交时草稿）、安全打开（noopener）、复制链接、预览列表模型。
 */
import { sha256Hex } from './hash.js';
import { formatSnapshotTime } from './reliability.js';

export const PREVIEW_POLL_INTERVAL_MS = 750;
export const PREVIEW_OPEN_FEATURES = 'noopener';
export const PREVIEW_URL_PREFIX = '/page-editor-preview/';

export const PREVIEW_STAGES = [
  { index: 1, id: 'sync', label: '1/5 同步工作区' },
  { index: 2, id: 'deps', label: '2/5 准备依赖' },
  { index: 3, id: 'build', label: '3/5 生成构建' },
  { index: 4, id: 'verify', label: '4/5 校验产物' },
  { index: 5, id: 'publish', label: '5/5 发布预览' },
];

export const PREVIEW_JOB_STATUS = {
  running: { key: 'running', label: '构建中…' },
  success: { key: 'succeeded', label: '构建成功' },
  error: { key: 'failed', label: '构建失败' },
  canceled: { key: 'canceled', label: '已取消' },
};

const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function previewError(code, title, message, hint, retryable = true) {
  return { code, title, message, hint, retryable, keepLocal: true };
}

/** 预览相关错误 → 中文可读反馈（含服务端错误码/状态回退；保留本地编辑与草稿） */
export function describePreviewError(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status) || 0;
  const detail = String(error?.message || error?.detail || '').trim();
  const withDetail = (text) => (detail && !text.includes(detail) ? `${text}（${detail}）` : text);
  switch (code) {
    case 'SITE_BUSY':
      return previewError(code, '站点正忙，暂时无法构建预览（SITE_BUSY）', withDetail('站点正在执行正式构建、部署或保存操作，请等待当前任务结束后再试。'), '你的编辑与草稿已保留，稍后可重新构建预览。', true);
    case 'LOCK_LOST':
      return previewError(code, '写锁已失效（LOCK_LOST）', withDetail('当前编辑锁已过期或被其他会话接管，无法提交或取消预览构建。'), '请先重新获取或接管写锁，再重新构建预览；本地编辑与草稿不会丢失。', false);
    case 'DEPS_UNAVAILABLE':
      return previewError(code, '预览依赖不可用（DEPS_UNAVAILABLE）', withDetail('预览工作区无法准备构建依赖（不会联网自动安装）。'), '请检查站点依赖目录与包管理器环境；修复后可重新构建预览。', true);
    case 'BUILD_FAILED':
      return previewError(code, '构建失败（BUILD_FAILED）', withDetail('预览构建命令执行失败，未发布新的预览。'), '展开下方日志查看失败原因；旧预览已保留，修复后可重新构建。', true);
    case 'LEVEL_READ_ONLY':
      return previewError(code, '当前层级只读，不能构建预览（LEVEL_READ_ONLY）', withDetail('当前站点支持层级仅允许只读访问，不开放预览构建。'), '请切换到可编辑层级的站点后再试。', false);
    case 'ARTIFACT_INVALID':
      return previewError(code, '预览产物校验失败（ARTIFACT_INVALID）', withDetail('构建产物缺少有效的 index.html 或产物目录异常。'), '请检查构建配置与输出目录后重试；旧预览已保留。', true);
    case 'ARTIFACT_OUTSIDE_WORKSPACE':
      return previewError(code, '预览产物目录异常（ARTIFACT_OUTSIDE_WORKSPACE）', withDetail('构建产物不在隔离预览工作区内，已拒绝发布。'), '请检查构建输出目录配置后重试。', true);
    case 'PREVIEW_TOO_LARGE':
      return previewError(code, '预览产物超过上限（PREVIEW_TOO_LARGE）', withDetail('预览产物文件数或总大小超过限制，未发布。'), '请精简产物或排除大文件后重试。', true);
    case 'WORKSPACE_LIMIT':
      return previewError(code, '站点文件超过预览上限（WORKSPACE_LIMIT）', withDetail('同步到预览工作区的站点源文件过多或过大。'), '请减少站点源文件体积后重试。', true);
    case 'PATH_FORBIDDEN':
      return previewError(code, '草稿包含不可预览的文件（PATH_FORBIDDEN）', withDetail('待预览草稿中存在不在可写白名单/被禁止的路径。'), '请先移除或恢复这些文件后重试；本地编辑与草稿仍保留。', false);
    case 'DRAFT_TOO_LARGE':
    case 'DRAFT_TOTAL_TOO_LARGE':
    case 'TOO_MANY_DRAFTS':
      return previewError(code, '草稿文件超过预览上限', withDetail('提交预览的未保存草稿文件数或大小超过限制。'), '请先保存或减少改动文件后重试；草稿仍保留。', true);
    case 'INVALID_REQUEST_ID':
    case 'INVALID_PAGE_ID':
    case 'INVALID_FILES':
    case 'INVALID_FIELD':
    case 'INVALID_PATH':
    case 'INVALID_CONTENT':
    case 'INVALID_BODY':
    case 'UNKNOWN_FIELD':
    case 'INVALID_ARGUMENT':
    case 'DUPLICATE_REL':
      return previewError(code, `预览请求参数不合法（${code}）`, withDetail('提交预览的请求参数未通过校验。'), '请刷新页面或重新打开页面后重试；本地编辑与草稿仍保留。', false);
    case 'PREVIEW_JOB_NOT_FOUND':
      return previewError(code, '预览任务不存在（PREVIEW_JOB_NOT_FOUND）', withDetail('任务可能已结束并被清理，或不属于当前站点。'), '可重新构建预览；旧预览列表仍可查看。', true);
    case 'CANCELED':
      return previewError(code, '预览构建已取消（CANCELED）', withDetail('预览构建已取消，未发布新的预览。'), '旧预览已保留，本地修改与草稿未丢失；可重新构建。', true);
    case 'POLL_FAILED':
      return previewError(code, '无法读取预览任务状态（POLL_FAILED）', withDetail('轮询任务状态连续失败，已停止读取；任务可能仍在后台运行或已结束。'), '请稍后重新构建预览；如提示站点正忙，请等待当前任务结束。本地编辑与草稿仍保留。', true);
    case 'OFFLINE':
      return previewError(code, '离线状态下无法构建真实预览（OFFLINE）', withDetail('当前处于离线（仅草稿）模式，真实预览需要在隔离工作区执行构建。'), '可继续本地编辑与草稿/撤销；恢复连接后重新载入再构建预览，本地编辑与草稿不会丢失。', true);
    case 'NETWORK':
      return previewError(code, '无法连接本地服务（NETWORK）', withDetail('提交预览请求时无法连接本地 SiteForge 服务。'), '请确认 SiteForge 仍在运行后重试；相同内容重试会复用同一 requestId 以保持幂等。', true);
    case 'SESSION_INVALID':
    case 'AUTH_REQUIRED':
      return previewError(code, '会话已失效，请刷新页面', withDetail('本地服务会话令牌无效或已过期。'), '刷新页面后重新打开编辑器；本地草稿仍保存在 IndexedDB。', false);
    case 'PREVIEW_FAILED':
    case 'INSTALL_FAILED':
      return previewError(code, `预览构建失败（${code || 'PREVIEW_FAILED'}）`, withDetail('预览构建任务执行失败。'), '展开下方日志查看原因；旧预览已保留，修复后可重新构建。', true);
    default:
      break;
  }
  if (status === 401) return previewError(code || 'UNAUTHORIZED', '会话未授权（401）', withDetail('预览请求未通过本地服务鉴权。'), '请刷新页面后重试。', false);
  if (status === 403) return previewError(code || 'FORBIDDEN', '当前层级或路径不允许预览（403）', withDetail('预览请求被服务端拒绝。'), '请确认站点层级与文件可写范围；本地编辑与草稿仍保留。', false);
  if (status === 404) return previewError(code || 'NOT_FOUND', '预览接口或任务不存在（404）', withDetail('未找到对应的预览接口或任务。'), '请确认后端版本与任务状态后重试。', false);
  if (status === 409) return previewError(code || 'CONFLICT', '站点状态冲突，暂时无法预览（409）', withDetail('站点当前有冲突或其它操作正在进行。'), '请稍后重试；本地编辑与草稿仍保留。', true);
  if (status === 413) return previewError(code || 'PAYLOAD_TOO_LARGE', '预览请求内容过大（413）', withDetail('提交的草稿内容超过服务端限制。'), '请减少改动文件或内容体积后重试。', false);
  if (status === 400) return previewError(code || 'BAD_REQUEST', '预览请求不合法（400）', withDetail('预览请求未通过服务端校验。'), '请刷新页面或重新打开页面后重试。', false);
  if (code) {
    return previewError(code, `预览构建失败（${code}）`, withDetail('预览请求或构建任务失败。'), '请查看日志或稍后重试；本地编辑与草稿仍保留。', true);
  }
  return previewError('PREVIEW_FAILED', '预览构建失败', withDetail('预览请求或构建任务失败。'), '请查看日志或稍后重试；本地编辑与草稿仍保留。', true);
}

/** 白名单校验预览 URL：仅允许同源路径 `/page-editor-preview/<siteId>/<previewId>/...` */
export function isSafePreviewUrl(url, { siteId = '' } = {}) {
  if (typeof url !== 'string' || !url) return false;
  if (!url.startsWith(PREVIEW_URL_PREFIX)) return false;
  if (url.includes('\\') || url.includes('//') || /[\u0000-\u001f\u007f]/.test(url)) return false;
  if (url.includes('?') || url.includes('#')) return false;
  const segs = url.slice(1).split('/').filter((s) => s.length > 0);
  if (segs.length < 3) return false;
  if (segs.length === 3 && !url.endsWith('/')) return false;
  if (segs[0] !== 'page-editor-preview') return false;
  if (segs.some((seg) => seg === '.' || seg === '..')) return false;
  let decoded = [];
  try { decoded = segs.map((seg) => decodeURIComponent(seg)); } catch { return false; }
  if (decoded.some((seg) => seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\'))) return false;
  if (siteId) {
    const sid = String(siteId);
    if (segs[1] !== encodeURIComponent(sid) && segs[1] !== sid) return false;
  }
  return true;
}

/** 由 map 组装预览 URL（与后端 previewUrlFor 规则一致） */
export function previewUrlForPath({ siteId, previewId, pagePath = '' } = {}) {
  const base = `${PREVIEW_URL_PREFIX}${encodeURIComponent(String(siteId || ''))}/${encodeURIComponent(String(previewId || ''))}/`;
  const segs = String(pagePath || '').split('/').filter(Boolean);
  if (!segs.length) return base;
  if (segs.some((seg) => seg === '.' || seg === '..' || seg.includes('\\') || seg.includes('\0'))) return base;
  return `${base}${segs.map((seg) => encodeURIComponent(seg)).join('/')}${String(pagePath).endsWith('/') ? '/' : ''}`;
}

/** 打开独立预览的调用参数（noopener 防 opener 泄漏） */
export function buildPreviewOpenCall(url, options = {}) {
  if (!isSafePreviewUrl(url, options)) return { ok: false, reason: '预览地址不合法（必须为 /page-editor-preview/ 下的同源路径），已拒绝打开。' };
  return { ok: true, url, target: '_blank', features: PREVIEW_OPEN_FEATURES };
}

/** 通过 window.open 打开独立预览：仅接受受控预览 URL，且固定 noopener（避免 opener 泄漏） */
export function openPreviewWindow({ url, siteId = '', win = null } = {}) {
  const call = buildPreviewOpenCall(url, { siteId });
  if (!call.ok) return { ok: false, opened: false, reason: call.reason };
  const targetWin = win || (typeof window !== 'undefined' ? window : null);
  if (!targetWin || typeof targetWin.open !== 'function') {
    return { ok: false, opened: false, reason: '当前环境不支持打开新标签页，请使用「复制预览链接」。' };
  }
  try {
    const opened = targetWin.open(call.url, call.target, call.features);
    if (opened && typeof opened === 'object') {
      try { opened.opener = null; } catch { /* ignore */ }
    }
    return { ok: true, opened: Boolean(opened), url: call.url, target: call.target, features: call.features };
  } catch (error) {
    return { ok: false, opened: false, reason: error?.message || '无法打开新标签页，请使用「复制预览链接」。' };
  }
}

/** 复制预览链接（优先 Clipboard API，回退 execCommand）；返回是否成功 */
export async function copyPreviewText({ text, navigator: nav = null, doc = null } = {}) {
  const value = String(text ?? '');
  if (!value) return false;
  const targetNav = nav || (typeof navigator !== 'undefined' ? navigator : null);
  const clipboard = targetNav && targetNav.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try { await clipboard.writeText(value); return true; } catch { /* fallback */ }
  }
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  if (targetDoc && typeof targetDoc.createElement === 'function' && targetDoc.body) {
    try {
      const area = targetDoc.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      targetDoc.body.appendChild(area);
      if (typeof area.select === 'function') area.select();
      const ok = typeof targetDoc.execCommand === 'function' ? Boolean(targetDoc.execCommand('copy')) : false;
      try { targetDoc.body.removeChild(area); } catch { /* ignore */ }
      return ok;
    } catch { /* ignore */ }
  }
  return false;
}

/**
 * 组装预览构建请求体：只包含当前脏文件（含新增文件）的 rel/content；无脏文件时按后端契约提交空数组。
 * 不包含 baseline/其它字段（后端 files 元素仅允许 rel/content）；不触发任何保存或部署。
 */
export function buildPreviewPayload({ pageId, lockId, files = {}, dirtyRels = [], requestId } = {}) {
  const pid = String(pageId ?? '').trim();
  if (!pid || pid.length > 400) {
    const err = new Error('缺少或非法的 pageId，无法提交真实预览');
    err.code = 'INVALID_PAGE_ID';
    throw err;
  }
  const rid = String(requestId ?? '');
  if (!REQUEST_ID_RE.test(rid)) {
    const err = new Error('缺少或非法的 requestId，无法提交真实预览');
    err.code = 'INVALID_REQUEST_ID';
    throw err;
  }
  const lid = String(lockId ?? '');
  if (!lid) {
    const err = new Error('未持有写锁或写锁已失效，无法提交真实预览');
    err.code = 'LOCK_LOST';
    throw err;
  }
  const rels = Array.from(new Set((Array.isArray(dirtyRels) ? dirtyRels : []).filter((r) => typeof r === 'string' && r)));
  rels.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const outFiles = [];
  for (const rel of rels) {
    const file = files[rel];
    if (!file || file.readOnly || typeof file.content !== 'string') continue;
    outFiles.push({ rel, content: file.content });
  }
  return { requestId: rid, pageId: pid, lockId: lid, files: outFiles };
}

/** 同一预览请求内容（pageId/lockId/文件 rel+内容哈希）的幂等键 */
export function previewAttemptKey(payload = {}) {
  const files = (Array.isArray(payload.files) ? payload.files : []).map((f) => ({
    rel: String(f?.rel || ''),
    hash: sha256Hex(String(f?.content ?? '')),
  }));
  return JSON.stringify({ pageId: String(payload.pageId || ''), lockId: String(payload.lockId || ''), files });
}

/** 选择预览 requestId：同一内容在响应丢失后重试复用；内容/锁变化或任务已终止后生成新 ID */
export function pickPreviewRequestId({ previous = null, payload = {}, generate } = {}) {
  const key = previewAttemptKey(payload);
  if (previous && previous.key === key && previous.reusable && previous.requestId) {
    return { requestId: previous.requestId, key, reused: true };
  }
  const requestId = typeof generate === 'function' ? String(generate() || '') : '';
  return { requestId, key, reused: false };
}

/** 预览按钮禁用原因（空字符串表示可用）：必须持当前写锁且站点空闲且无进行中预览 */
export function previewBlockReason({ lock, taskBusy = false, status = 'idle', offline = false } = {}) {
  if (status === 'submitting' || status === 'running') return '预览构建进行中，请等待完成或取消后再试';
  if (offline) return '离线（仅草稿）状态下无法构建真实预览；本地编辑与草稿仍保留';
  if (!lock || lock.status !== 'held' || !lock.lockId) {
    if (lock?.status === 'readonly') return '当前只读（写锁被其他会话占用），无法构建真实预览';
    if (lock?.status === 'lost') return '写锁已丢失，请重新获取或接管写锁后再构建预览';
    if (lock?.status === 'error') return '写锁获取失败，无法构建真实预览';
    if (lock?.status === 'acquiring') return '正在获取写锁…';
    return '未持有写锁，无法构建真实预览';
  }
  if (taskBusy) return '站点有任务正在进行（构建/部署等），暂不可构建预览';
  return '';
}

export function formatDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return `${Math.round(n)} 毫秒`;
  return `${(n / 1000).toFixed(1)} 秒`;
}

export function formatPreviewBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/** 日志摘要：级别计数 + 最后若干行 + 最后错误行 */
export function summarizePreviewLogs(logs = [], { maxLines = 3 } = {}) {
  const list = (Array.isArray(logs) ? logs : []).filter((line) => line && typeof line.text === 'string');
  const counts = { total: list.length, info: 0, ok: 0, warn: 0, error: 0, step: 0, debug: 0 };
  let errorLine = '';
  for (const line of list) {
    const level = String(line.level || 'info');
    if (Object.prototype.hasOwnProperty.call(counts, level)) counts[level] += 1;
    if (level === 'error' && line.text.trim()) errorLine = line.text.trim();
  }
  const lastLines = list.slice(-Math.max(1, maxLines)).map((line) => ({ level: line.level || 'info', text: line.text, seq: line.seq ?? null }));
  return { counts, lastLines, errorLine, lastLine: lastLines.length ? lastLines[lastLines.length - 1] : null };
}

export function normalizeJobStatus(status) {
  return PREVIEW_JOB_STATUS[String(status || '')] ? String(status) : (status ? 'error' : 'idle');
}

function jobDurationMs(job, now = Date.now()) {
  const raw = job?.result && Number.isFinite(Number(job.result.duration)) ? Number(job.result.duration) : null;
  if (raw !== null) return raw;
  const started = Date.parse(job?.startedAt || '');
  if (!Number.isFinite(started)) return null;
  const finished = job?.finishedAt ? Date.parse(job.finishedAt) : NaN;
  if (Number.isFinite(finished) && finished >= started) return finished - started;
  if (job?.status === 'running') return Math.max(0, now - started);
  return null;
}

/**
 * 从 job + 累计日志派生阶段/进度/状态/耗时/日志摘要：
 * 阶段来自日志中的 `[预览] N/5 ...` step 行；成功=5/5 100%，失败/取消保留当前阶段。
 */
export function derivePreviewProgress({ job = null, logs = [], now = Date.now() } = {}) {
  const list = (Array.isArray(logs) ? logs : []).filter((line) => line && typeof line.text === 'string');
  let reachedStage = 0;
  for (const line of list) {
    const match = String(line.text).match(/\[预览\]\s*(\d)\s*\/\s*5\s*([^\n]*)/);
    if (match) {
      const idx = Number(match[1]);
      if (idx >= 1 && idx <= 5 && idx > reachedStage) reachedStage = idx;
    }
  }
  const statusRaw = String(job?.status || '');
  const isSuccess = statusRaw === 'success';
  const isFailed = statusRaw === 'error';
  const isCanceled = statusRaw === 'canceled';
  const isRunning = statusRaw === 'running';
  const terminal = isSuccess || isFailed || isCanceled;
  const currentStage = isSuccess ? 5 : reachedStage;
  const stages = PREVIEW_STAGES.map((stage) => {
    let status = 'pending';
    if (isSuccess || stage.index < currentStage) status = 'done';
    else if (stage.index === currentStage) status = isFailed ? 'failed' : isCanceled ? 'canceled' : 'active';
    return { ...stage, status };
  });
  let progress = 0;
  if (isSuccess) progress = 100;
  else if (currentStage > 0) progress = Math.min(statusRaw ? 95 : 100, Math.round((currentStage / 5) * 100));
  const meta = PREVIEW_JOB_STATUS[statusRaw] || { key: statusRaw ? 'failed' : 'idle', label: statusRaw ? statusRaw : '尚未开始' };
  const durationMs = jobDurationMs(job, now);
  const logSummary = summarizePreviewLogs(list);
  const errorCode = String(job?.errorCode || '');
  const errorMessage = String(job?.error || logSummary.errorLine || '');
  return {
    statusRaw,
    statusKey: meta.key,
    statusLabel: meta.label,
    running: isRunning,
    terminal,
    stages,
    currentStage,
    progress,
    durationMs,
    durationText: formatDurationMs(durationMs),
    elapsedText: formatDurationMs(durationMs),
    logSummary,
    counts: logSummary.counts,
    errorCode,
    errorMessage,
    jobId: job?.id || '',
    title: job?.title || '',
    result: job?.result || null,
  };
}

/** 成功结果模型（只沿用受控预览 URL；不把预览 HTML 嵌入编辑器 DOM） */
export function buildPreviewResultModel({ job = null, logs = [], siteId = '', submittedAt = 0, submittedDirty = [], submittedFiles = null } = {}) {
  const progress = derivePreviewProgress({ job, logs });
  const raw = job?.result && typeof job.result === 'object' ? job.result : {};
  const previewId = String(raw.previewId || '');
  const pagePath = String(raw.pagePath ?? '');
  let previewUrl = typeof raw.previewUrl === 'string' ? raw.previewUrl : '';
  if (!previewUrl && previewId) previewUrl = previewUrlForPath({ siteId, previewId, pagePath });
  const validUrl = isSafePreviewUrl(previewUrl, { siteId });
  const dirtyList = Array.from(new Set((Array.isArray(submittedDirty) ? submittedDirty : []).map(String)));
  const fileList = Array.isArray(submittedFiles) ? submittedFiles.map(String) : dirtyList;
  const durationMs = Number.isFinite(Number(raw.duration)) ? Number(raw.duration) : progress.durationMs;
  return {
    ok: Boolean(previewId) && validUrl,
    previewId,
    previewUrl: validUrl ? previewUrl : '',
    rawPreviewUrl: previewUrl,
    pagePath,
    pageId: String(raw.pageId || ''),
    files: Number.isFinite(Number(raw.files)) ? Number(raw.files) : 0,
    filesText: `${Number.isFinite(Number(raw.files)) ? Number(raw.files) : 0} 个产物文件`,
    size: Number.isFinite(Number(raw.size)) ? Number(raw.size) : 0,
    sizeText: formatPreviewBytes(raw.size),
    durationMs,
    durationText: formatDurationMs(durationMs),
    builtAt: String(raw.builtAt || job?.finishedAt || ''),
    builtAtText: formatSnapshotTime(raw.builtAt || job?.finishedAt || ''),
    createdAt: String(raw.createdAt || ''),
    submittedAt: Number.isFinite(Number(submittedAt)) ? Number(submittedAt) : 0,
    submittedAtText: submittedAt ? formatSnapshotTime(submittedAt) : '时间未知',
    submittedDirty: dirtyList,
    submittedFiles: fileList,
    submittedFileCount: dirtyList.length,
    basedOnDraft: true,
    note: '基于提交预览时的草稿',
    error: validUrl ? '' : '预览结果缺少合法的 previewUrl（必须为 /page-editor-preview/ 下的同源路径）',
  };
}

/** 预览列表（GET previews）视图模型；仅允许受控预览 URL 可打开 */
export function buildPreviewListModel(response = {}, currentPreviewId = '') {
  const raw = Array.isArray(response?.previews) ? response.previews : [];
  const items = raw.map((entry) => {
    const previewUrl = typeof entry?.previewUrl === 'string' ? entry.previewUrl : '';
    const validUrl = isSafePreviewUrl(previewUrl);
    return {
      previewId: String(entry?.previewId || ''),
      previewUrl: validUrl ? previewUrl : '',
      pagePath: String(entry?.pagePath || ''),
      createdAt: String(entry?.createdAt || ''),
      builtAt: String(entry?.builtAt || entry?.createdAt || ''),
      timeText: formatSnapshotTime(entry?.builtAt || entry?.createdAt || ''),
      files: Number.isFinite(Number(entry?.files)) ? Number(entry.files) : 0,
      size: Number.isFinite(Number(entry?.size)) ? Number(entry.size) : 0,
      sizeText: formatPreviewBytes(entry?.size),
      isCurrent: Boolean(currentPreviewId && String(entry?.previewId || '') === String(currentPreviewId)),
      canOpen: validUrl,
      safe: validUrl,
    };
  });
  return {
    items,
    total: items.length,
    retention: response?.retention && Number.isFinite(Number(response.retention.maxPreviews))
      ? { maxPreviews: Number(response.retention.maxPreviews) }
      : null,
  };
}

/**
 * 编辑器自封装任务轮询器：GET /api/jobs/:id?since=<seq>（不使用 SiteForge 全局 watchJob）。
 * 增量合并日志；running 时按 intervalMs 继续轮询；非 running 调 onDone；连续失败超过 maxFailures 调 onError。
 */
export function createPreviewJobPoller(options = {}) {
  const {
    api, jobId,
    intervalMs = PREVIEW_POLL_INTERVAL_MS,
    maxFailures = 5,
    since = 0,
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id),
    onUpdate = null, onDone = null, onError = null,
  } = options;
  let stopped = false;
  let started = false;
  let timer = null;
  let failures = 0;
  let inFlight = false;
  let cursor = Number.isFinite(Number(since)) ? Number(since) : 0;
  let snapshot = { job: null, logs: [], seq: cursor, total: cursor, status: 'running', pollFailures: 0 };

  function isTerminal(job) {
    const s = String(job?.status || '');
    return s === 'success' || s === 'error' || s === 'canceled';
  }

  async function tick() {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const res = typeof api?.getJob === 'function' ? await api.getJob(jobId, cursor) : null;
      if (stopped) return;
      const job = res?.job;
      if (!job || typeof job !== 'object') throw new Error('预览任务不存在或响应异常');
      failures = 0;
      let logs = snapshot.logs;
      if (Array.isArray(job.logs) && job.logs.length) {
        if (typeof job.seq === 'number' && job.seq < cursor && logs.length) logs = [];
        logs = logs.concat(job.logs);
      }
      if (typeof job.seq === 'number') {
        cursor = Math.max(cursor, job.seq);
      } else {
        const total = Number.isFinite(Number(job.total)) ? Number(job.total) : (Number(job.from) || 0) + (Array.isArray(job.logs) ? job.logs.length : 0);
        cursor = Math.max(cursor, total);
      }
      if (logs.length > 6000) logs = logs.slice(-5000);
      snapshot = { job, logs, seq: cursor, total: Number.isFinite(Number(job.total)) ? Number(job.total) : cursor, status: job.status || 'running', pollFailures: 0, pollError: '' };
      if (typeof onUpdate === 'function') { try { onUpdate({ ...snapshot }); } catch { /* ignore */ } }
      if (isTerminal(job)) {
        stopped = true;
        timer = null;
        if (typeof onDone === 'function') { try { onDone({ ...snapshot }); } catch { /* ignore */ } }
        return;
      }
      if (!stopped) timer = setTimeoutFn(tick, intervalMs);
    } catch (error) {
      if (stopped) return;
      failures += 1;
      snapshot = { ...snapshot, pollFailures: failures, pollError: error?.message || '任务状态读取失败' };
      if (typeof onUpdate === 'function') { try { onUpdate({ ...snapshot }); } catch { /* ignore */ } }
      if (failures > maxFailures) {
        stopped = true;
        timer = null;
        if (typeof onError === 'function') { try { onError(error, { ...snapshot }); } catch { /* ignore */ } }
        return;
      }
      timer = setTimeoutFn(tick, Math.min(intervalMs * 2, 1800));
    } finally {
      inFlight = false;
    }
  }

  return {
    start() {
      if (started) return;
      started = true;
      stopped = false;
      tick();
    },
    stop() {
      stopped = true;
      if (timer !== null) { try { clearTimeoutFn(timer); } catch { /* ignore */ } timer = null; }
    },
    pollNow() { if (started && !stopped && !inFlight) return tick(); return Promise.resolve(); },
    isPolling: () => started && !stopped,
    getState: () => ({ ...snapshot }),
    jobId,
  };
}

export default {
  PREVIEW_POLL_INTERVAL_MS,
  PREVIEW_OPEN_FEATURES,
  PREVIEW_URL_PREFIX,
  PREVIEW_STAGES,
  PREVIEW_JOB_STATUS,
  describePreviewError,
  isSafePreviewUrl,
  previewUrlForPath,
  buildPreviewOpenCall,
  openPreviewWindow,
  copyPreviewText,
  buildPreviewPayload,
  previewAttemptKey,
  pickPreviewRequestId,
  previewBlockReason,
  formatDurationMs,
  formatPreviewBytes,
  summarizePreviewLogs,
  normalizeJobStatus,
  derivePreviewProgress,
  buildPreviewResultModel,
  buildPreviewListModel,
  createPreviewJobPoller,
};
