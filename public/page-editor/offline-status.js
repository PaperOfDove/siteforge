/**
 * 离线壳纯逻辑（无 DOM / 无网络 / 无令牌 / 无敏感数据）。
 * Phase 5B：离线草稿列表/源码编辑视图构建（严格转义用户内容，防缓存内容 XSS）、
 * 离线边界文案、重连提示与健康检查归一化。
 */

export const OFFLINE_SHELL_VERSION = 2;
export const OFFLINE_BANNER = '离线（仅草稿）；保存/真实预览/模板导入不可用';
export const OFFLINE_PHASE_NOTE = '离线（仅草稿）：可查看最近缓存的页面并编辑源码，保存草稿仅写入本机 IndexedDB；不写磁盘、不发令牌、不排队写入，联网后请重新载入工作台并确认保存。';
export const OFFLINE_RECONNECT_MESSAGE = '已连接：请重新载入工作台（/）获取新会话令牌；不会自动保存或覆盖磁盘。';
export const OFFLINE_RECONNECT_DETAIL = '离线期间编辑的草稿已保存在本机 IndexedDB；重新载入工作台后进入页面编辑器可恢复草稿，并经冲突检查/用户确认后再保存；不会自动保存或覆盖磁盘。';
export const OFFLINE_LIMITS_NOTE = '离线能力边界：保存落盘、真实预览、模板导入/应用、站点切换与接管锁在离线时不可用；不会排队自动写盘，也不会覆盖磁盘文件。';

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 根据浏览器网络状态与本机服务健康检查结果生成状态文案。
 * @param {{online?: boolean, serviceOnline?: boolean|null}} state
 */
export function describeNetworkState(state = {}) {
  const online = state.online !== false;
  const serviceOnline = state.serviceOnline;
  if (serviceOnline === true) {
    return {
      code: 'service-online',
      title: '已连接：请重新载入工作台（/）获取新会话令牌',
      detail: OFFLINE_RECONNECT_DETAIL,
      canReload: true,
    };
  }
  if (serviceOnline === false || !online) {
    return {
      code: 'offline',
      title: OFFLINE_BANNER,
      detail: '本机 SiteForge 服务不可达（或浏览器处于离线状态）：可查看最近缓存页面并在本地编辑源码/保存草稿到 IndexedDB；草稿不会自动落盘到站点，也不会排队写入。',
      canReload: true,
    };
  }
  return {
    code: 'unknown',
    title: '正在确认本机服务状态…',
    detail: '可点击「检查本机服务」确认 SiteForge 是否在线；离线时仅可编辑本地草稿。',
    canReload: true,
  };
}

/** 将健康检查响应归一为 {ok:boolean}；不读取或保存响应中的任何令牌/序列值。 */
export function normalizeHealthResult(ok) {
  return { ok: Boolean(ok) };
}

export function healthCheckMessage(ok) {
  return ok
    ? '健康检查通过：本机 SiteForge 服务在线，可重新载入工作台（/）获取新令牌。'
    : '健康检查失败：本机 SiteForge 服务不可达；保存/真实预览/模板导入不可用，离线壳仍可查看并编辑本地草稿。';
}

export function formatOfflineTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '时间未知';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '时间未知';
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function offlinePageKey(siteId, pageId) {
  return `${encodeURIComponent(String(siteId || ''))}::${encodeURIComponent(String(pageId || ''))}`;
}

/** 合并 pagesIndex/sessions/drafts 为离线列表模型（按最近活动排序） */
export function buildOfflinePageListModel({ pages = [], sessions = [], drafts = [] } = {}) {
  const sessionBySite = new Map();
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (session && session.siteId) sessionBySite.set(String(session.siteId), session);
  }
  const draftByKey = new Map();
  for (const draft of Array.isArray(drafts) ? drafts : []) {
    if (draft && draft.siteId && draft.pageId) {
      draftByKey.set(offlinePageKey(draft.siteId, draft.pageId), draft);
    }
  }
  const items = [];
  const seen = new Set();
  for (const page of Array.isArray(pages) ? pages : []) {
    if (!page || !page.siteId || !page.pageId) continue;
    const key = offlinePageKey(page.siteId, page.pageId);
    if (seen.has(key)) continue;
    seen.add(key);
    const session = sessionBySite.get(String(page.siteId)) || null;
    const draft = draftByKey.get(key) || null;
    const files = page.files && typeof page.files === 'object' ? Object.keys(page.files) : [];
    const draftFiles = draft && draft.files && typeof draft.files === 'object' ? Object.keys(draft.files) : [];
    const updatedAt = Math.max(Number(page.updatedAt) || 0, Number(draft?.updatedAt) || 0);
    items.push({
      key,
      siteId: String(page.siteId),
      pageId: String(page.pageId),
      siteName: String(page.siteName || session?.siteName || page.siteId),
      title: String(page.pageTitle || page.pageRel || page.pageId),
      pageRel: String(page.pageRel || ''),
      level: String(page.level || session?.level || ''),
      fileCount: files.length,
      files,
      updatedAt,
      updatedText: formatOfflineTime(updatedAt),
      hasDraft: Boolean(draft),
      draftUpdatedAt: Number(draft?.updatedAt) || 0,
      draftUpdatedText: draft ? formatOfflineTime(draft.updatedAt) : '',
      draftFileCount: draftFiles.length,
      dirtyRels: Array.isArray(page.dirtyRels) ? [...page.dirtyRels] : [],
    });
  }
  items.sort((a, b) => b.updatedAt - a.updatedAt || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  return { items, count: items.length, hasAny: items.length > 0 };
}

/** 离线草稿列表视图 HTML（所有用户内容严格转义；不注入节点/事件） */
export function buildOfflineDraftListView({ pages = [], sessions = [], drafts = [], message = '', error = '' } = {}) {
  const model = buildOfflinePageListModel({ pages, sessions, drafts });
  const parts = [];
  if (message) parts.push(`<p class="offline-inline-status" role="status" data-offline-status-message>${escapeHtml(message)}</p>`);
  if (error) parts.push(`<p class="offline-inline-error" role="alert" data-offline-error>${escapeHtml(error)}</p>`);
  if (!model.hasAny) {
    parts.push('<p class="offline-empty" data-offline-empty>尚无离线缓存页面：请先在线进入页面编辑器打开任意页面一次（会缓存最近页面与可编辑源文件）；之后离线也可在此编辑草稿。</p>');
    return parts.join('');
  }
  parts.push(`<p class="offline-list-meta" data-offline-count>最近离线页面：${model.count} 个（仅缓存可编辑源文件；不缓存令牌/敏感文件/构建产物）</p>`);
  parts.push('<ul class="offline-page-list" data-offline-list>');
  for (const item of model.items) {
    parts.push(`<li class="offline-page-item" data-offline-page-key="${escapeHtml(item.key)}" data-site-id="${escapeHtml(item.siteId)}" data-page-id="${escapeHtml(item.pageId)}">
      <div class="offline-page-meta">
        <strong class="offline-page-title">${escapeHtml(item.title)}</strong>
        <span class="offline-chip">${escapeHtml(item.siteName)}</span>
        ${item.level ? `<span class="offline-chip">${escapeHtml(item.level)}</span>` : ''}
        ${item.hasDraft ? `<span class="offline-chip offline-chip-draft" data-offline-draft-chip>有草稿 ${escapeHtml(item.draftUpdatedText)}</span>` : ''}
        <div class="offline-page-sub"><code>${escapeHtml(item.pageRel || item.pageId)}</code> · ${item.fileCount} 个缓存文件 · 更新于 ${escapeHtml(item.updatedText)}</div>
      </div>
      <div class="offline-page-actions">
        <button type="button" class="offline-btn" data-offline-action="open" data-offline-key="${escapeHtml(item.key)}">打开编辑源码</button>
        ${item.hasDraft ? `<button type="button" class="offline-btn offline-btn-danger" data-offline-action="discard" data-offline-key="${escapeHtml(item.key)}">丢弃草稿</button>` : ''}
      </div>
    </li>`);
  }
  parts.push('</ul>');
  return parts.join('');
}

/** 计算离线编辑页面的文件集合（草稿内容覆盖离线缓存内容；保留缓存基线） */
export function buildOfflineEditorModel({ page = {}, draft = null, selectedRel = '', edits = {} } = {}) {
  const cached = page && typeof page.files === 'object' ? page.files : {};
  const draftFiles = draft && typeof draft.files === 'object' ? draft.files : {};
  const editMap = edits && typeof edits === 'object' ? edits : {};
  const rels = Object.keys(cached).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files = [];
  for (const rel of rels) {
    const cachedFile = cached[rel] || {};
    const draftFile = draftFiles[rel];
    const cachedContent = typeof cachedFile.content === 'string' ? cachedFile.content : '';
    const draftContent = draftFile && typeof draftFile.content === 'string' ? draftFile.content : null;
    const baseContent = draftContent !== null ? draftContent : cachedContent;
    const content = Object.prototype.hasOwnProperty.call(editMap, rel) ? String(editMap[rel]) : baseContent;
    files.push({
      rel,
      kind: String(cachedFile.kind || ''),
      cachedContent,
      content,
      hasDraft: draftContent !== null && draftContent !== cachedContent,
      draftContent,
      dirty: content !== cachedContent,
      baseline: cachedFile.baseline || null,
    });
  }
  let activeRel = selectedRel && files.some((f) => f.rel === selectedRel) ? selectedRel : '';
  if (!activeRel && files.length) {
    // 默认优先选中含草稿/未保存修改的文件；否则优先 index.astro，最后回退到排序后的第一个文件
    const draftFile = files.find((f) => f.dirty || f.hasDraft);
    const indexFile = files.find((f) => /(^|\/)index\.astro$/i.test(f.rel));
    activeRel = (draftFile || indexFile || files[0]).rel;
  }
  const activeFile = files.find((f) => f.rel === activeRel) || null;
  return { files, activeRel, activeFile, dirtyRels: files.filter((f) => f.dirty).map((f) => f.rel) };
}

/** 离线源码编辑视图 HTML（严格转义页面元数据、文件名与源码内容；无内联脚本/事件） */
export function buildOfflineEditorView({ page = {}, draft = null, selectedRel = '', edits = {}, message = '', error = '', busy = false, online = false } = {}) {
  const model = buildOfflineEditorModel({ page, draft, selectedRel, edits });
  const title = String(page.pageTitle || page.pageRel || page.pageId || '未命名页面');
  const siteName = String(page.siteName || page.siteId || '');
  const parts = [];
  parts.push(`<div class="offline-editor-head" data-offline-editor-head>
    <h3>${escapeHtml(title)}</h3>
    <div class="offline-editor-meta"><span class="offline-chip">${escapeHtml(siteName)}</span>${page.level ? `<span class="offline-chip">${escapeHtml(page.level)}</span>` : ''}<code>${escapeHtml(page.pageRel || page.pageId || '')}</code></div>
    <p class="offline-restriction" data-offline-restriction>${OFFLINE_BANNER}；草稿仅保存到本机 IndexedDB，不写磁盘、不发会话令牌、不排队写入。</p>
  </div>`);
  if (message) parts.push(`<p class="offline-inline-status" role="status" data-offline-status-message>${escapeHtml(message)}</p>`);
  if (error) parts.push(`<p class="offline-inline-error" role="alert" data-offline-error>${escapeHtml(error)}</p>`);
  if (!model.files.length) {
    parts.push('<p class="offline-empty" data-offline-empty-files>该页面没有缓存的可编辑源文件；请在线重新打开页面后再离线使用。</p>');
    parts.push('<button type="button" class="offline-btn" data-offline-action="back-list">返回最近页面</button>');
    return parts.join('');
  }
  const options = model.files.map((file) => `<option value="${escapeHtml(file.rel)}" ${file.rel === model.activeRel ? 'selected' : ''}>${escapeHtml(file.rel)}${file.hasDraft ? '（草稿）' : ''}</option>`).join('');
  const active = model.activeFile;
  const content = active ? active.content : '';
  parts.push(`<div class="offline-editor-toolbar">
    <label class="offline-file-label">编辑文件
      <select data-offline-file-select aria-label="选择要编辑的离线源文件">${options}</select>
    </label>
    <div class="offline-editor-actions">
      <button type="button" class="offline-btn offline-btn-primary" data-offline-action="save-draft" ${busy ? 'disabled' : ''}>保存草稿</button>
      <button type="button" class="offline-btn offline-btn-danger" data-offline-action="discard-draft" data-offline-key="${escapeHtml(offlinePageKey(page.siteId, page.pageId))}" ${busy ? 'disabled' : ''}>丢弃草稿</button>
      <button type="button" class="offline-btn" data-offline-action="refresh">刷新离线数据</button>
      <button type="button" class="offline-btn" data-offline-action="back-list">返回最近页面</button>
    </div>
  </div>
  <p class="offline-editor-status" data-offline-editor-status>${active && active.dirty ? '当前文件与离线缓存不同（未保存草稿）' : '当前内容与离线缓存一致'} · 缓存文件 ${model.files.length} 个${model.dirtyRels.length ? ` · 未保存修改文件 ${model.dirtyRels.length} 个` : ''}</p>
  <textarea class="offline-source-editor" data-offline-editor data-offline-rel="${escapeHtml(model.activeRel)}" aria-label="离线源码编辑器（${escapeHtml(model.activeRel)}）" spellcheck="false" autocomplete="off" autocapitalize="off">${escapeHtml(content)}</textarea>`);
  if (!online) parts.push('<p class="offline-note" data-offline-save-note>保存草稿只写入本机 IndexedDB；不会写入站点磁盘，也不会自动提交。联网后请重新载入工作台（/）获取新令牌，再在编辑器中恢复草稿并确认保存。</p>');
  else parts.push(`<p class="offline-inline-status" data-offline-reconnect-inline>${escapeHtml(OFFLINE_RECONNECT_MESSAGE)}</p>`);
  return parts.join('');
}

/** 重连提示视图（联网/健康检查恢复后显示，不自动保存） */
export function buildOfflineReconnectView({ online = false, serviceOnline = null } = {}) {
  const state = describeNetworkState({ online, serviceOnline });
  if (state.code !== 'service-online') return '';
  return `<div class="offline-reconnect" role="status" data-offline-reconnect>
    <strong>${escapeHtml(OFFLINE_RECONNECT_MESSAGE)}</strong>
    <p>${escapeHtml(OFFLINE_RECONNECT_DETAIL)}</p>
    <button type="button" class="offline-btn offline-btn-primary" data-offline-action="reload-app">重新载入工作台（/）</button>
  </div>`;
}

export default {
  OFFLINE_SHELL_VERSION,
  OFFLINE_BANNER,
  OFFLINE_PHASE_NOTE,
  OFFLINE_RECONNECT_MESSAGE,
  OFFLINE_RECONNECT_DETAIL,
  OFFLINE_LIMITS_NOTE,
  escapeHtml,
  describeNetworkState,
  normalizeHealthResult,
  healthCheckMessage,
  formatOfflineTime,
  offlinePageKey,
  buildOfflinePageListModel,
  buildOfflineDraftListView,
  buildOfflineEditorModel,
  buildOfflineEditorView,
  buildOfflineReconnectView,
};
