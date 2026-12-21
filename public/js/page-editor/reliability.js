/**
 * 页面编辑器 · Phase 2B-2 可靠性纯逻辑（无 DOM / IndexedDB 访问，可在 Node 直接导入）。
 *
 * 覆盖：IndexedDB 草稿适配（记录构建/恢复计划/共享文件合并）、冲突状态机（差异/采用磁盘/覆盖/手动合并基线与草稿副本）、
 * NDJSON 事件流客户端与 /state 轮询降级、R-06 锁对账决策、快照历史/回滚辅助、保存 requestId 幂等复用、状态栏派生。
 */
import { diffSummary, unifiedDiff, diffHunks } from './diff.js';
import { compareBaseline } from './drafts.js';
import { sha256Hex } from './hash.js';

/* ================================================================== */
/* 草稿适配                                                            */
/* ================================================================== */

/** 仅保存脏文件（不含只读文件与任何令牌/认证字段） */
export function buildDraftFiles({ files = {}, dirtyRels = [] } = {}) {
  const out = {};
  for (const rel of Array.isArray(dirtyRels) ? dirtyRels : []) {
    const file = files[rel];
    if (!file || file.readOnly || typeof file.content !== 'string') continue;
    const baseline = file.baseline && typeof file.baseline.sha256 === 'string'
      ? { sha256: file.baseline.sha256, ...(Number.isFinite(file.baseline.size) ? { size: file.baseline.size } : {}) }
      : null;
    out[rel] = { content: file.content, baseline };
  }
  return out;
}

/** 构建草稿元信息：只保留页面标识/时间等非敏感字段（绝不包含会话令牌） */
export function buildDraftMeta({ pageId, pageRel, pageTitle, level, dirtyRels, origin } = {}) {
  return {
    pageId: String(pageId || ''),
    pageRel: String(pageRel || ''),
    pageTitle: String(pageTitle || '').slice(0, 120),
    level: String(level || ''),
    dirtyRels: Array.isArray(dirtyRels) ? dirtyRels.map(String) : [],
    origin: String(origin || 'autosave'),
  };
}

/** 草稿记录中是否意外混入敏感键（单测/防御用） */
export function findSensitiveDraftKeys(value, path = '') {
  const hits = [];
  if (!value || typeof value !== 'object') return hits;
  for (const [key, child] of Object.entries(value)) {
    if (/token|authorization|password|secret|cookie/i.test(key)) hits.push(`${path}${key}`);
    else if (child && typeof child === 'object') hits.push(...findSensitiveDraftKeys(child, `${path}${key}.`));
  }
  return hits;
}

/**
 * 计算打开页面时的草稿恢复计划（不修改输入）：
 *  - 当前页草稿优先；其他页面草稿中影响本次文件的共享改动（overlay）作为补充；
 *  - 每个文件保留当前磁盘基线，草稿内容若与磁盘基线不同则恢复后为脏；
 *  - diskChanged 标记「草稿保存后磁盘/基线又变过」，仅作提示不阻止恢复。
 */
export function prepareDraftRestore({ files = {}, record = null, overlay = null } = {}) {
  const applied = [];
  const skipped = [];
  const missing = [];
  const sources = [];
  const own = record && record.files && typeof record.files === 'object' ? record.files : {};
  const other = overlay && overlay.files && typeof overlay.files === 'object' ? overlay.files : {};
  const rels = [];
  for (const rel of Object.keys(own)) if (!rels.includes(rel)) rels.push(rel);
  for (const rel of Object.keys(other)) if (!rels.includes(rel)) rels.push(rel);
  for (const rel of rels) {
    const fromOwn = Object.prototype.hasOwnProperty.call(own, rel);
    const draft = fromOwn ? own[rel] : other[rel];
    if (!draft || typeof draft.content !== 'string') continue;
    const file = files[rel];
    if (!file) { missing.push(rel); continue; }
    if (file.readOnly) { skipped.push({ rel, reason: 'readOnly' }); continue; }
    const current = file.baseline && file.baseline.sha256
      ? { sha256: file.baseline.sha256 }
      : (file.sha256 ? { sha256: file.sha256 } : (file.exists === false ? null : 'unknown'));
    const compare = draft.baseline
      ? compareBaseline(draft.baseline, current)
      : 'unknown';
    const source = fromOwn ? 'page' : 'shared';
    sources.push({ rel, source, pageId: draft.pageId || (source === 'page' ? record?.pageId : '') });
    applied.push({
      rel,
      content: draft.content,
      source,
      fromPageId: draft.pageId || (source === 'page' ? record?.pageId : ''),
      diskChanged: compare === 'changed' || compare === 'deleted',
      diskState: compare,
      draftBaseline: draft.baseline || null,
    });
  }
  const conflicts = Array.isArray(overlay?.conflicts) ? overlay.conflicts : [];
  const pageIds = Array.from(new Set(sources.map((s) => s.fromPageId).filter(Boolean)));
  return {
    applied, skipped, missing, conflicts, pageIds,
    hasOwnDraft: Boolean(record),
    hasSharedDraft: applied.some((a) => a.source === 'shared'),
    updatedAt: Math.max(Number(record?.updatedAt) || 0, ...Object.values(other).map((f) => Number(f?.updatedAt) || 0)),
  };
}

/** 合并恢复计划摘要（供横幅提示文案） */
export function summarizeDraftRestore(plan) {
  if (!plan || !plan.applied?.length) return null;
  const parts = [];
  parts.push(`共 ${plan.applied.length} 个文件`);
  const shared = plan.applied.filter((a) => a.source === 'shared');
  if (shared.length) parts.push(`其中共享文件 ${shared.map((s) => s.rel).join('、')}`);
  if (plan.applied.some((a) => a.diskChanged)) parts.push('部分文件在草稿保存后磁盘又有更新，恢复后请核对并合并');
  if (plan.conflicts?.length) parts.push(`其他页面草稿存在 ${plan.conflicts.length} 处共享文件分歧`);
  return parts.join('；');
}

/* ================================================================== */
/* 冲突状态机辅助                                                      */
/* ================================================================== */

export const CONFLICT_REASON_LABELS = {
  modified: '文件已被外部修改',
  deleted: '磁盘上的文件已被删除',
  created: '磁盘上已存在同名文件',
};

export const CONFLICT_ACTION_LABELS = {
  'use-disk': '采用磁盘版本（保留我的草稿副本）',
  overwrite: '覆盖磁盘（需确认）',
  'keep-draft': '保留本地草稿并暂缓保存',
  'manual-merge': '在源码面板手动合并',
};

/** 从保存错误构造冲突条目（本地内容来自 state.files） */
export function buildConflictEntries({ error, files = {} } = {}) {
  const details = error?.details || error || {};
  const raw = Array.isArray(details.conflicts) ? details.conflicts : [];
  const entries = raw.map((item) => {
    const rel = String(item?.rel || '');
    const file = files[rel] || null;
    return {
      rel,
      reason: String(item?.reason || 'modified'),
      reasonLabel: CONFLICT_REASON_LABELS[item?.reason] || '文件与磁盘不一致',
      baselineSha: item?.baselineSha || null,
      disk: {
        exists: Boolean(item?.disk?.exists),
        sha256: item?.disk?.sha256 || null,
        size: Number.isFinite(item?.disk?.size) ? item.disk.size : 0,
        mtimeMs: Number.isFinite(item?.disk?.mtimeMs) ? item.disk.mtimeMs : 0,
      },
      diskContent: null,
      diskKnown: false,
      localContent: file ? String(file.content ?? '') : '',
      localExists: Boolean(file),
      localReadOnly: Boolean(file?.readOnly),
    };
  });
  return { entries, diskTime: details.diskTime || '', rawCount: raw.length };
}

/** 把 api.readFiles 的结果（磁盘最新内容/基线）附加到冲突条目 */
export function attachDiskContents(entries = [], readFiles = []) {
  const byRel = new Map();
  for (const item of Array.isArray(readFiles) ? readFiles : []) {
    if (item && typeof item.rel === 'string') byRel.set(item.rel, item);
  }
  return entries.map((entry) => {
    const item = byRel.get(entry.rel);
    if (!item) {
      // 未提供新的磁盘读取结果时保留之前已附加的内容（例如先 attach 后再构造覆盖 payload）
      return entry.diskKnown ? entry : { ...entry, diskKnown: false, diskContent: null };
    }
    const exists = item.exists !== false && typeof item.content === 'string';
    const sha = item.sha256 || item.baseline?.sha256 || null;
    const size = Number.isFinite(item.size) ? item.size : (typeof item.content === 'string' ? BufferLength(item.content) : 0);
    return {
      ...entry,
      diskKnown: true,
      diskExists: exists,
      diskContent: exists ? item.content : null,
      disk: {
        exists,
        sha256: sha,
        size,
        mtimeMs: Number.isFinite(item.mtimeMs) ? item.mtimeMs : entry.disk?.mtimeMs || 0,
      },
      diskBaseline: exists && sha ? { sha256: sha, size } : null,
      diskFrontmatterSpan: item.frontmatterSpan || null,
      reason: entry.reason,
    };
  });
}

function BufferLength(text) {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  } catch { /* ignore */ }
  return String(text).length;
}

/** 行级差异视图模型（磁盘 → 本地；+ 为本地新增/修改，- 为磁盘原有） */
export function buildConflictDiff(entry, options = {}) {
  const diskText = entry?.diskExists && typeof entry.diskContent === 'string' ? entry.diskContent : '';
  const localText = String(entry?.localContent ?? '');
  const summary = diffSummary(diskText, localText);
  const context = Number.isInteger(options.context) ? options.context : 2;
  const unified = unifiedDiff(diskText, localText, {
    oldName: `磁盘/${entry?.rel || 'file'}`,
    newName: `本地/${entry?.rel || 'file'}`,
    context,
  });
  const hunks = diffHunks(diskText, localText, { context });
  return { summary, unified, hunks, diskText, localText, diskExists: Boolean(entry?.diskExists) };
}

/** 采用磁盘版本：把磁盘最新内容/基线写回本地文件表（缺失的文件置空基线） */
export function planUseDisk({ files = {}, entries = [], readFiles = [] } = {}) {
  const attached = attachDiskContents(entries, readFiles);
  const changed = [];
  const skipped = [];
  for (const entry of attached) {
    const file = files[entry.rel];
    if (!file) { skipped.push({ rel: entry.rel, reason: 'missing' }); continue; }
    if (file.readOnly) { skipped.push({ rel: entry.rel, reason: 'readOnly' }); continue; }
    if (!entry.diskKnown) { skipped.push({ rel: entry.rel, reason: 'disk-unknown' }); continue; }
    if (entry.diskExists) {
      file.content = entry.diskContent;
      file.baseline = entry.diskBaseline || (entry.disk.sha256 ? { sha256: entry.disk.sha256, size: entry.disk.size } : null);
      file.sha256 = entry.disk.sha256;
      file.size = entry.disk.size;
      file.mtimeMs = entry.disk.mtimeMs;
      file.exists = true;
    } else {
      // 磁盘已删除：本地改动无效化（空内容 + 空基线 = 不脏；草稿副本已另存）
      file.content = '';
      file.baseline = null;
      file.sha256 = null;
      file.size = 0;
      file.exists = false;
    }
    changed.push(entry.rel);
  }
  return { files, attached, changed, skipped };
}

/** 手动合并：以磁盘最新 sha 作为新基线（不写磁盘、不改本地内容），使合并后的内容可重新保存 */
export function planManualMergeRebase({ files = {}, entries = [], readFiles = [] } = {}) {
  const attached = attachDiskContents(entries, readFiles);
  const rebased = [];
  for (const entry of attached) {
    const file = files[entry.rel];
    if (!file || file.readOnly || !entry.diskKnown) continue;
    file.baseline = entry.diskExists && entry.disk.sha256
      ? { sha256: entry.disk.sha256, size: entry.disk.size }
      : null;
    file.sha256 = entry.disk.sha256;
    file.size = entry.disk.size;
    if (entry.diskExists) file.exists = true;
    rebased.push(entry.rel);
  }
  return { attached, rebased };
}

/** 覆盖磁盘 payload：需最新磁盘 sha 作为 expected（已删除为 null），显式 mode=overwrite，绝不静默 */
export function planOverwritePayload({ files = {}, dirtyRels = [], entries = [], readFiles = [], lockId, requestId, note } = {}) {
  const attached = attachDiskContents(entries, readFiles);
  const expected = {};
  let missingDisk = false;
  for (const entry of attached) {
    if (!entry.diskKnown) { missingDisk = true; continue; }
    expected[entry.rel] = entry.diskExists ? entry.disk.sha256 : null;
    if (entry.diskExists && !entry.disk.sha256) missingDisk = true;
  }
  if (missingDisk || !attached.length) return { ok: false, reason: '无法取得磁盘最新版本哈希，请刷新后重试覆盖' };
  const rels = Array.isArray(dirtyRels) && dirtyRels.length ? dirtyRels : attached.map((e) => e.rel);
  const items = [];
  for (const rel of rels) {
    const file = files[rel];
    if (!file || file.readOnly) continue;
    const baseline = file.baseline && typeof file.baseline.sha256 === 'string'
      ? { sha256: file.baseline.sha256, size: Number.isFinite(file.baseline.size) ? file.baseline.size : 0 }
      : null;
    items.push({ rel, content: file.content, baseline });
  }
  if (!items.length) return { ok: false, reason: '没有可覆盖保存的本地文件' };
  return {
    ok: true,
    payload: {
      requestId: String(requestId || ''),
      lockId: String(lockId || ''),
      mode: 'overwrite',
      expected,
      files: items,
      ...(note ? { note: String(note).slice(0, 500) } : {}),
    },
    entries: attached,
  };
}

/** 为冲突本地修改生成副本草稿输入（采用磁盘/暂缓保存前调用，保证可找回） */
export function conflictCopyInput({ siteId, pageId, pageRel = '', entries = [], files = {}, origin = 'conflict' } = {}) {
  const copyPageId = `${pageId}::${origin}:${Date.now()}`;
  const copyFiles = {};
  for (const entry of entries) {
    const file = files[entry.rel];
    if (!file || typeof file.content !== 'string') continue;
    const baseline = file.baseline && typeof file.baseline.sha256 === 'string'
      ? { sha256: file.baseline.sha256, ...(Number.isFinite(file.baseline.size) ? { size: file.baseline.size } : {}) }
      : null;
    copyFiles[entry.rel] = { content: file.content, baseline };
  }
  return {
    siteId,
    pageId: copyPageId,
    files: copyFiles,
    baseline: { pageId, pageRel, copy: true },
    meta: buildDraftMeta({
      pageId, pageRel, level: '', dirtyRels: Object.keys(copyFiles), origin: `conflict-copy:${origin}`,
    }),
  };
}

export function describeConflictResolution(action, context = {}) {
  switch (action) {
    case 'use-disk':
      return { ok: true, message: `已采用磁盘版本（${context.changed?.length || 0} 个文件）；你的本地修改已另存为草稿副本，可在恢复草稿时找回。` };
    case 'overwrite':
      return { ok: true, message: `已确认覆盖磁盘（${context.changed?.length || 0} 个文件）并创建快照。` };
    case 'keep-draft':
      return { ok: true, message: '已保留本地修改并另存草稿副本，暂缓保存；可继续编辑或稍后重新保存。' };
    case 'manual-merge':
      return { ok: true, message: '已用磁盘最新版本作为新基线（未写入磁盘）。请在源码面板手动合并本地与磁盘内容，然后重新保存。' };
    default:
      return { ok: false, message: '未知冲突处理操作' };
  }
}

/* ================================================================== */
/* 事件流（NDJSON）与 /state 轮询降级                                  */
/* ================================================================== */

/** 增量 NDJSON 行解析器：处理跨 chunk 行拆分、CRLF 与空行；坏行计数不中断 */
export function createNdjsonParser(onEvent, onError = null) {
  let buffer = '';
  let dropped = 0;
  const handleLine = (line) => {
    const text = String(line || '').replace(/\r$/, '').trim();
    if (!text) return;
    let parsed;
    try { parsed = JSON.parse(text); } catch { dropped += 1; if (onError) { try { onError(text); } catch { /* ignore */ } } return; }
    if (parsed && typeof parsed === 'object') onEvent(parsed);
  };
  return {
    push(chunk) {
      buffer += String(chunk ?? '');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    },
    flush() {
      if (buffer) { const line = buffer; buffer = ''; handleLine(line); }
    },
    getDropped: () => dropped,
  };
}

/**
 * 解释单个服务器事件（不修改输入）：返回 {kind, rel, affectedRels, external, selfEcho, lock, task, cursor, raw}
 *  - file-changed：外部文件变更（rel 命中当前工作区文件时 affected）
 *  - tree-changed：目录/整树变化（标记当前工作区全部文件待核对）
 *  - self-saved：自身写入回声，不视为外部变更
 *  - lock/task：状态同步；hello：握手（cursor/lock/task）
 */
export function interpretServerEvent(event, context = {}) {
  const relSet = context.relSet instanceof Set ? context.relSet : new Set(Array.isArray(context.rels) ? context.rels : []);
  const type = String(event?.type || '');
  const cursor = Number.isFinite(Number(event?.cursor)) ? Number(event.cursor) : null;
  const rel = typeof event?.rel === 'string' ? event.rel : '';
  if (type === 'hello') {
    return { kind: 'hello', cursor, lock: event.lock || null, task: event.task || null, contract: event.contract ?? null, raw: event };
  }
  if (type === 'ping') return { kind: 'ping', cursor, raw: event };
  if (type === 'file-changed') {
    const affected = Boolean(rel && relSet.has(rel));
    return { kind: 'file-changed', rel, affectedRels: affected ? [rel] : [], external: affected, selfEcho: false, cursor, raw: event };
  }
  if (type === 'tree-changed') {
    return { kind: 'tree-changed', rel, affectedRels: [...relSet], external: true, selfEcho: false, cursor, raw: event };
  }
  if (type === 'self-saved') {
    return { kind: 'self-saved', rel, affectedRels: [], external: false, selfEcho: true, cursor, raw: event };
  }
  if (type === 'lock') {
    return { kind: 'lock', lock: event.lock || null, cursor, raw: event };
  }
  if (type === 'task') {
    return { kind: 'task', task: event.task || null, event: event.event || '', cursor, raw: event };
  }
  return { kind: 'unknown', cursor, raw: event };
}

/**
 * 编辑器事件流客户端（fetch + x-siteforge-token 读取 NDJSON，不用 EventSource）；
 * 流失败/断开时降级为 /state 轮询（带 since=cursor 补拉遗漏事件），并周期性重试流；stop 时中止流与定时器。
 */
export function createEventStreamClient(options = {}) {
  const {
    api, siteId, params = {},
    onEvent = null, onStatus = null,
    pollMs = 5000, retryMs = 15000,
    setIntervalFn = (fn, ms) => setInterval(fn, ms),
    clearIntervalFn = (id) => clearInterval(id),
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id),
    AbortControllerImpl = typeof AbortController !== 'undefined' ? AbortController : null,
    fetchImpl = null,
  } = options;
  let mode = 'stopped'; // stopped | connecting | stream | polling
  let cursor = Number.isFinite(Number(options.cursor)) ? Number(options.cursor) : 0;
  let controller = null;
  let pollTimer = null;
  let retryTimer = null;
  let stopped = true;
  let lastError = '';
  let pollFailures = 0;
  let streamOk = false;
  let lastEventAt = 0;
  let connecting = false;

  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  function status() {
    return { mode, streamOk, cursor, pollFailures, lastError, lastEventAt };
  }
  function emitStatus() {
    if (typeof onStatus === 'function') { try { onStatus(status()); } catch { /* ignore */ } }
  }
  function setMode(next) {
    if (mode === next) return;
    mode = next;
    emitStatus();
  }
  function deliver(event) {
    if (!event || typeof event !== 'object') return;
    const cursorValue = Number(event.cursor);
    if (Number.isFinite(cursorValue) && cursorValue > cursor) cursor = cursorValue;
    lastEventAt = now();
    if (typeof onEvent === 'function') { try { onEvent(event); } catch { /* ignore */ } }
  }
  function clearPoll() {
    if (pollTimer !== null) { try { clearIntervalFn(pollTimer); } catch { /* ignore */ } pollTimer = null; }
  }
  function clearRetry() {
    if (retryTimer !== null) { try { clearTimeoutFn(retryTimer); } catch { /* ignore */ } retryTimer = null; }
  }
  function abortStream() {
    if (controller) { try { controller.abort(); } catch { /* ignore */ } controller = null; }
  }
  function scheduleRetry() {
    clearRetry();
    if (stopped) return;
    retryTimer = setTimeoutFn(() => { retryTimer = null; if (!stopped && mode === 'polling') connect(); }, retryMs);
  }
  async function pollOnce() {
    if (stopped) return;
    try {
      const res = await api.state(siteId, { ...params, ...(cursor > 0 ? { since: String(cursor) } : {}) });
      if (stopped) return;
      pollFailures = 0;
      lastError = '';
      if (res && res.cursor !== undefined) {
        const stateCursor = Number(res.cursor);
        if (Number.isFinite(stateCursor) && stateCursor > cursor) cursor = stateCursor;
      }
      deliver({ type: 'state-sync', lock: res?.lock || null, task: res?.task || null, cursor: res?.cursor, time: res?.time, events: Array.isArray(res?.events) ? res.events : [] });
      for (const ev of Array.isArray(res?.events) ? res.events : []) deliver(ev);
      emitStatus();
    } catch (error) {
      if (stopped) return;
      pollFailures += 1;
      lastError = error?.message || '轮询失败';
      emitStatus();
    }
  }
  function startPolling() {
    clearPoll();
    if (stopped) return;
    setMode('polling');
    pollTimer = setIntervalFn(() => { pollOnce(); }, pollMs);
    scheduleRetry();
  }
  async function connect() {
    if (stopped || connecting) return;
    connecting = true;
    abortStream();
    clearPoll();
    clearRetry();
    setMode('connecting');
    let res = null;
    try {
      const fetchFn = typeof fetchImpl === 'function'
        ? (siteIdArg, paramsArg, opts) => fetchImpl(siteIdArg, paramsArg, opts)
        : ((siteIdArg, paramsArg, opts) => api.eventsFetch(siteIdArg, paramsArg, opts));
      const ctrl = AbortControllerImpl ? new AbortControllerImpl() : null;
      controller = ctrl;
      res = await fetchFn(siteId, { ...params }, { signal: ctrl?.signal });
      if (stopped) { abortStream(); return; }
      if (!res || !res.ok || !res.body || typeof res.body.getReader !== 'function') {
        throw new Error(`事件流不可用（HTTP ${res?.status || 0}）`);
      }
      streamOk = true;
      lastError = '';
      setMode('stream');
      const reader = res.body.getReader();
      const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
      const parser = createNdjsonParser((ev) => deliver(ev));
      while (!stopped) {
        const { value, done } = await reader.read();
        if (stopped) { try { await reader.cancel(); } catch { /* ignore */ } break; }
        if (done) break;
        const text = decoder ? decoder.decode(value, { stream: true }) : String(value);
        parser.push(text);
      }
      parser.flush();
      if (stopped) return;
      streamOk = false;
      lastError = '事件流已断开，已降级为状态轮询';
      startPolling();
    } catch (error) {
      if (stopped) return;
      streamOk = false;
      if (error?.name !== 'AbortError') lastError = error?.message || '事件流连接失败，已降级为状态轮询';
      else lastError = '事件流连接已中止';
      startPolling();
    } finally {
      connecting = false;
      if (!stopped && mode === 'stream') { /* 保持流 */ }
    }
  }
  function start() {
    if (!stopped) return;
    stopped = false;
    connect();
  }
  function reconnect() {
    if (stopped) { start(); return; }
    clearRetry();
    connect();
  }
  function stop() {
    stopped = true;
    abortStream();
    clearPoll();
    clearRetry();
    streamOk = false;
    mode = 'stopped';
    emitStatus();
  }
  function setCursor(value) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) cursor = n;
  }
  return {
    start, stop, reconnect, setCursor,
    getStatus: status,
    getCursor: () => cursor,
  };
}

/* ================================================================== */
/* R-06 锁对账决策                                                     */
/* ================================================================== */

/**
 * 根据 GET /state 的 lock 信息决定锁动作：
 *  - 活跃且属于自己 → 'held'
 *  - 活跃且属于其他会话 → 'taken-over'（只读 + 持有者 + 接管入口；不自动抢占）
 *  - 无活跃持有者：若本会话此前持有/正在获取/刚因过期丢失 → 'silent-reacquire'（同 clientId/tabId 静默重取）
 *    否则（只读/空闲/错误）→ 'offer-reacquire'（显示获取按钮，不自动抢占）
 */
export function decideLockReconcile({ stateLock, status, clientId, tabId = '' } = {}) {
  const holder = stateLock?.holder || null;
  const active = Boolean(stateLock?.active);
  const sameClient = Boolean(holder && clientId && holder.clientId === clientId
    && (!holder.tabId || !tabId || holder.tabId === tabId));
  const mine = Boolean(stateLock?.mine) || (active && sameClient);
  if (active && mine) return { action: 'held', holder };
  if (active && !mine) return { action: 'taken-over', holder, reason: 'taken_over' };
  if (['held', 'acquiring', 'lost'].includes(status)) return { action: 'silent-reacquire', holder: null };
  return { action: 'offer-reacquire', holder: null };
}

export function isLockWritable(lock) {
  return Boolean(lock && lock.status === 'held' && lock.lockId);
}

/* ================================================================== */
/* 快照历史 / 回滚辅助                                                 */
/* ================================================================== */

export const SNAPSHOT_KIND_LABELS = {
  save: '保存',
  'pre-rollback': '回滚前快照',
  rollback: '回滚',
  'apply-template': '应用模板',
  manual: '手动快照',
  initial: '初始快照',
  import: '导入',
};

export function snapshotKindLabel(kind) {
  return SNAPSHOT_KIND_LABELS[kind] || String(kind || '快照');
}

export function formatSnapshotTime(value) {
  if (value === null || value === undefined || value === '') return '时间未知';
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function snapshotFileList(snapshot) {
  const files = Array.isArray(snapshot?.files) ? snapshot.files : [];
  return files.map((file) => ({
    rel: String(file?.rel || ''),
    existed: file?.existed !== false,
    sha256: file?.sha256 || null,
    size: Number.isFinite(file?.size) ? file.size : 0,
  }));
}

export function summarizeSnapshotFiles(snapshot) {
  const files = snapshotFileList(snapshot);
  return {
    files,
    count: files.length,
    existedCount: files.filter((f) => f.existed).length,
    missingCount: files.filter((f) => !f.existed).length,
    totalBytes: files.reduce((sum, f) => sum + (f.existed ? f.size : 0), 0),
  };
}

/** 列表视图模型：按服务端顺序（最新在前），最新一条不可删除 */
export function buildSnapshotListModel(response) {
  const list = Array.isArray(response?.snapshots) ? response.snapshots : [];
  const items = list.map((snap, index) => ({
    id: snap.id,
    kind: snap.kind || '',
    kindLabel: snapshotKindLabel(snap.kind),
    label: snap.label || snapshotKindLabel(snap.kind),
    note: snap.note || '',
    createdAt: snap.createdAt || '',
    timeText: formatSnapshotTime(snap.createdAt),
    pageId: snap.pageId || '',
    fileCount: Array.isArray(snap.files) ? snap.files.length : 0,
    files: snapshotFileList(snap),
    isLatest: index === 0,
    canDelete: index > 0,
    deleteReason: index === 0 ? '最新快照不可删除（至少保留最近 1 个快照）' : '',
  }));
  return {
    items,
    total: Number.isFinite(response?.total) ? response.total : items.length,
    hasMore: Boolean(response?.hasMore),
    nextBefore: response?.nextBefore || null,
  };
}

export function canDeleteSnapshot(snapshotId, snapshots = []) {
  const list = Array.isArray(snapshots) ? snapshots : [];
  if (!snapshotId || !list.length) return { allowed: false, reason: '快照不存在' };
  if (list[0]?.id === snapshotId) return { allowed: false, reason: '最新快照不可删除（至少保留最近 1 个快照）' };
  if (!list.some((s) => s.id === snapshotId)) return { allowed: false, reason: '快照不在当前列表中' };
  return { allowed: true, reason: '' };
}

/** 回滚 plan 视图模型：动作标签、影响文件、预计变化与警告 */
export function buildRollbackPlanSummary(plan = {}) {
  const changes = (Array.isArray(plan.changes) ? plan.changes : []).map((change) => ({
    rel: String(change.rel || ''),
    action: String(change.action || ''),
    actionLabel: change.action === 'create' ? '创建（回滚时磁盘无此文件）' : change.action === 'delete' ? '删除（回滚时移除该文件）' : '恢复（写入快照版本）',
    differs: Boolean(change.differs),
    blocked: Boolean(change.blocked),
    reason: change.reason || '',
    currentSha: change.currentSha ?? null,
    targetSha: change.targetSha ?? null,
    currentSize: Number.isFinite(change.currentSize) ? change.currentSize : 0,
    targetSize: Number.isFinite(change.targetSize) ? change.targetSize : 0,
  }));
  const actionable = changes.filter((c) => !c.blocked && c.differs);
  return {
    planId: plan.planId || '',
    snapshotId: plan.snapshotId || '',
    expiresAt: plan.expiresAt || '',
    changes,
    actionable,
    blocked: changes.filter((c) => c.blocked),
    unchanged: changes.filter((c) => !c.blocked && !c.differs),
    warnings: Array.isArray(plan.warnings) ? plan.warnings : [],
    hasChanges: actionable.length > 0,
    affectedRels: actionable.map((c) => c.rel),
  };
}

/** 回滚请求 payload：expected 采用 plan 中的当前磁盘 sha（无文件为 null），由服务端再次校验 */
export function buildRollbackPayload({ snapshotId, plan, lockId, requestId } = {}) {
  const summary = plan && Array.isArray(plan.changes) && plan.planId !== undefined ? plan : buildRollbackPlanSummary(plan || {});
  const expected = {};
  for (const change of summary.changes || []) {
    if (change.blocked) continue;
    expected[change.rel] = change.currentSha === undefined ? null : change.currentSha;
  }
  return {
    snapshotId: String(snapshotId || summary.snapshotId || ''),
    planId: String(summary.planId || ''),
    requestId: String(requestId || ''),
    lockId: String(lockId || ''),
    expected,
  };
}

export function summarizeRollbackResult(result = {}, targetSnapshotId = '') {
  const preSnapshotId = result.snapshotId || '';
  const unchanged = Boolean(result.unchanged);
  const files = Array.isArray(result.files) ? result.files.map((f) => f.rel) : [];
  return {
    ok: result.ok !== false,
    unchanged,
    preSnapshotId,
    rolledBackTo: result.rolledBackTo || targetSnapshotId,
    files,
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    message: unchanged
      ? `快照 ${targetSnapshotId || result.rolledBackTo || ''} 与当前磁盘内容一致，无需回滚。`
      : `已回滚到快照 ${result.rolledBackTo || targetSnapshotId || ''}；回滚前已自动再快照${preSnapshotId ? `（${preSnapshotId}）` : ''}。`,
  };
}

/* ================================================================== */
/* 保存幂等键复用 / 状态栏                                             */
/* ================================================================== */

/** 同一保存内容（含 mode/expected 与目标基线）的幂等指纹 */
export function saveAttemptKey(payload = {}) {
  const files = (Array.isArray(payload.files) ? payload.files : []).map((f) => ({
    rel: f.rel,
    baseline: f.baseline ? `${f.baseline.sha256}:${f.baseline.size ?? ''}` : null,
    contentHash: sha256Hex(String(f.content ?? '')),
  }));
  return JSON.stringify({
    files,
    mode: payload.mode || 'normal',
    expected: payload.expected || null,
  });
}

/** 响应丢失后重试同一内容时复用上次 requestId；内容/模式变化则生成新 ID */
export function pickSaveRequestId({ previous = null, payload, generate } = {}) {
  const key = saveAttemptKey(payload || {});
  if (previous && previous.key === key && previous.requestId) {
    return { requestId: previous.requestId, key, reused: true };
  }
  const requestId = typeof generate === 'function' ? String(generate() || '') : '';
  return { requestId, key, reused: false };
}

/** 状态栏派生：区分已保存/未保存/草稿已本地保存/离线/冲突/只读，并携带时间 */
export function deriveStatusModel({
  dirtyRels = [], lock = {}, validation = {}, draft = null, online = true,
  saving = false, lastError = null, conflict = false,
} = {}) {
  const dirty = dirtyRels.length;
  const writable = Boolean(lock && lock.status === 'held' && lock.lockId);
  let kind = 'saved';
  let label = '已保存';
  let tone = 'ok';
  if (conflict || lastError?.conflict) { kind = 'conflict'; label = '存在冲突'; tone = 'danger'; }
  else if (!online) { kind = 'offline'; label = dirty ? '离线 · 有未保存修改' : '离线'; tone = 'warn'; }
  else if (!writable) { kind = 'readonly'; label = lock?.status === 'lost' ? '写锁已丢失 · 只读' : (lock?.status === 'readonly' ? '只读（写锁被占用）' : (lock?.status === 'error' ? '写锁获取失败 · 只读' : '未持有写锁 · 只读')); tone = 'warn'; }
  else if (saving) { kind = 'saving'; label = '正在保存…'; tone = 'info'; }
  else if (dirty) {
    kind = draft?.saved ? 'draft-saved' : 'dirty';
    label = dirty ? `未保存 ${dirty} 个文件` : '已保存';
    tone = 'warn';
  }
  if (kind === 'saved' && !writable && lock?.status !== 'held') {
    // 已保存但无写权限：仍显示已保存；只读原因由锁 chip/横幅呈现
  }
  return {
    kind, label, tone, dirtyCount: dirty, writable,
    offline: !online,
    conflict: Boolean(conflict || lastError?.conflict),
    draftSaved: Boolean(draft?.saved),
    draftSavedAt: draft?.savedAt || 0,
    draftSavedAtText: draft?.savedAt ? formatSnapshotTime(draft.savedAt) : '',
    savedAt: draft?.savedAt || 0,
    validationFailed: validation && validation.ok === false,
  };
}

export default {
  buildDraftFiles,
  buildDraftMeta,
  findSensitiveDraftKeys,
  prepareDraftRestore,
  summarizeDraftRestore,
  CONFLICT_REASON_LABELS,
  CONFLICT_ACTION_LABELS,
  buildConflictEntries,
  attachDiskContents,
  buildConflictDiff,
  planUseDisk,
  planManualMergeRebase,
  planOverwritePayload,
  conflictCopyInput,
  describeConflictResolution,
  createNdjsonParser,
  interpretServerEvent,
  createEventStreamClient,
  decideLockReconcile,
  isLockWritable,
  SNAPSHOT_KIND_LABELS,
  snapshotKindLabel,
  formatSnapshotTime,
  snapshotFileList,
  summarizeSnapshotFiles,
  buildSnapshotListModel,
  canDeleteSnapshot,
  buildRollbackPlanSummary,
  buildRollbackPayload,
  summarizeRollbackResult,
  saveAttemptKey,
  pickSaveRequestId,
  deriveStatusModel,
};
