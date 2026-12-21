/**
 * SiteForge 页面编辑器离线壳（Phase 5B：离线最近页面列表、缓存源码编辑、草稿保存到 IndexedDB、重连提示）。
 * 安全：不读取/不保存会话令牌，不写浏览器本地键值存储，不发起第三方请求；不写站点磁盘、不排队写入。
 * 离线壳静态 import 闭包：offline-status.js、drafts.js、hash.js、offline-cache.js（全部同源本地模块，均被 SW 预缓存）。
 */
import {
  OFFLINE_SHELL_VERSION,
  OFFLINE_PHASE_NOTE,
  OFFLINE_BANNER,
  OFFLINE_LIMITS_NOTE,
  OFFLINE_RECONNECT_MESSAGE,
  describeNetworkState,
  normalizeHealthResult,
  healthCheckMessage,
  buildOfflineDraftListView,
  buildOfflineEditorView,
  buildOfflineEditorModel,
  buildOfflineReconnectView,
  offlinePageKey,
} from './offline-status.js';
import { createDraftStore, createIndexedDbAdapter, createMemoryAdapter } from '../js/page-editor/drafts.js';
import { createOfflineCacheStore } from '../js/page-editor/offline-cache.js';

export const OFFLINE_SHELL_META = Object.freeze({
  version: OFFLINE_SHELL_VERSION,
  phase: '5B',
  entry: '#offline-drafts-root',
});
export const OFFLINE_HEALTH_INTERVAL_MS = 15000;

async function checkServiceHealth(fetchImpl = null) {
  const doFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof fetch !== 'undefined' && typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return normalizeHealthResult(false);
  try {
    // /api/* 不被 Service Worker 拦截；健康检查不需要也不发送会话令牌
    const response = await doFetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    return normalizeHealthResult(response && response.ok);
  } catch {
    return normalizeHealthResult(false);
  }
}

/**
 * 初始化离线壳 UI（导出以便测试或复用；不访问令牌/浏览器存储 API 之外的持久化）。
 * deps 可注入：{ window, indexedDB, cacheStore, draftStore, fetchImpl, setIntervalFn, clearIntervalFn, interval }
 */
export function initOfflineShell(doc = typeof document !== 'undefined' ? document : null, deps = {}) {
  if (!doc) return null;
  const win = deps.window || (typeof window !== 'undefined' ? window : null);
  const root = doc.getElementById('offline-drafts-root');
  const statusEl = doc.getElementById('offline-status');
  const detailEl = doc.getElementById('offline-detail');
  const reloadBtn = doc.getElementById('offline-reload');
  const healthBtn = doc.getElementById('offline-health');
  const phaseEl = doc.getElementById('offline-phase-note');
  const noteEl = doc.getElementById('offline-limits-note');
  if (phaseEl) phaseEl.textContent = OFFLINE_PHASE_NOTE;
  if (noteEl) noteEl.textContent = OFFLINE_LIMITS_NOTE;
  if (!root) return null;

  const indexedDB = deps.indexedDB !== undefined ? deps.indexedDB : (win && win.indexedDB ? win.indexedDB : undefined);
  const cacheStore = deps.cacheStore || createOfflineCacheStore({ indexedDB });
  const draftAdapter = deps.draftStore
    ? null
    : (indexedDB ? createIndexedDbAdapter({ indexedDB, storeName: 'drafts' }) : createMemoryAdapter());
  const draftStore = deps.draftStore || createDraftStore({ adapter: draftAdapter });
  const fetchImpl = deps.fetchImpl || (win && typeof win.fetch === 'function' ? win.fetch.bind(win) : null);
  const setIntervalFn = deps.setIntervalFn || (win && typeof win.setInterval === 'function' ? win.setInterval.bind(win) : (typeof setInterval === 'function' ? setInterval : null));
  const clearIntervalFn = deps.clearIntervalFn || (win && typeof win.clearInterval === 'function' ? win.clearInterval.bind(win) : (typeof clearInterval === 'function' ? clearInterval : null));
  const setTimeoutFn = deps.setTimeoutFn || (win && typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : (typeof setTimeout === 'function' ? setTimeout : null));
  const clearTimeoutFn = deps.clearTimeoutFn || (win && typeof win.clearTimeout === 'function' ? win.clearTimeout.bind(win) : (typeof clearTimeout === 'function' ? clearTimeout : null));
  const AUTO_SAVE_DELAY_MS = deps.autoSaveDelayMs !== undefined && Number.isFinite(Number(deps.autoSaveDelayMs)) ? Number(deps.autoSaveDelayMs) : 1200;

  const state = {
    view: 'list',
    pages: [],
    sessions: [],
    drafts: [],
    message: '',
    error: '',
    selectedKey: '',
    selectedRel: '',
    edits: {},
    busy: false,
    autoSaveTimer: null,
    autoSavedAt: 0,
    lastServiceOnline: null,
    reconnectOnline: false,
    destroyed: false,
  };

  function navigatorOnline() {
    try {
      return win && win.navigator && typeof win.navigator.onLine === 'boolean' ? win.navigator.onLine : true;
    } catch { return true; }
  }

  function selectedPage() {
    if (!state.selectedKey) return null;
    return state.pages.find((page) => offlinePageKey(page.siteId, page.pageId) === state.selectedKey) || null;
  }
  function selectedDraft() {
    if (!state.selectedKey) return null;
    return state.drafts.find((draft) => offlinePageKey(draft.siteId, draft.pageId) === state.selectedKey) || null;
  }

  function renderStatus() {
    const online = navigatorOnline();
    const desc = describeNetworkState({ online, serviceOnline: state.lastServiceOnline });
    if (statusEl) statusEl.textContent = desc.title;
    if (detailEl) detailEl.textContent = desc.detail;
  }
  function renderReconnect() {
    const el = doc.getElementById('offline-reconnect');
    if (el) {
      const html = buildOfflineReconnectView({ online: navigatorOnline(), serviceOnline: state.lastServiceOnline });
      if (html) { el.hidden = false; el.innerHTML = html; } else { el.hidden = true; el.innerHTML = ''; }
    }
    renderStatus();
  }
  function render() {
    if (state.destroyed) return;
    const online = state.lastServiceOnline === true;
    if (state.view === 'editor' && selectedPage()) {
      root.innerHTML = buildOfflineEditorView({
        page: selectedPage(), draft: selectedDraft(), selectedRel: state.selectedRel,
        edits: state.edits, message: state.message, error: state.error, busy: state.busy, online,
      });
    } else {
      root.innerHTML = buildOfflineDraftListView({
        pages: state.pages, sessions: state.sessions, drafts: state.drafts,
        message: state.message, error: state.error,
      });
    }
    renderReconnect();
  }

  async function loadData() {
    try {
      const pages = await cacheStore.listPages({ full: true });
      const sessions = await cacheStore.listSessions();
      const siteIds = [...new Set([...pages.map((p) => p.siteId), ...sessions.map((s) => s.siteId)].filter(Boolean))];
      const drafts = [];
      for (const sid of siteIds) {
        try {
          const list = await draftStore.list(sid);
          for (const record of list) drafts.push(record);
        } catch { /* 单个站点草稿读取失败不影响离线页面列表 */ }
      }
      state.pages = pages;
      state.sessions = sessions;
      state.drafts = drafts;
      state.error = '';
      return true;
    } catch (error) {
      state.error = `读取离线缓存/草稿失败：${error?.message || 'IndexedDB 不可用'}；仍可重新载入工作台后在线编辑。`;
      return false;
    }
  }

  function captureEditorEdits() {
    if (state.view !== 'editor') return;
    try {
      const ta = root.querySelector ? root.querySelector('[data-offline-editor]') : null;
      if (!ta || typeof ta.getAttribute !== 'function') return;
      const rel = ta.getAttribute('data-offline-rel') || state.selectedRel;
      if (rel && typeof ta.value === 'string') state.edits[rel] = ta.value;
    } catch { /* ignore */ }
  }

  /** 已有草稿中的文件条目（仅含 content 为字符串的有效项；保留基线与原字段） */
  function pageDraftFileEntries(draft) {
    const out = {};
    const files = draft && draft.files && typeof draft.files === 'object' ? draft.files : {};
    for (const [rel, entry] of Object.entries(files)) {
      if (entry && typeof entry.content === 'string') {
        out[rel] = { content: entry.content, baseline: entry.baseline || null };
      }
    }
    return out;
  }

  /** 当前源码编辑相对“已保存草稿（无草稿则相对离线缓存内容）”的未保存文件集合（仅本地计算，不发请求/不写盘） */
  function collectUnsavedInfo() {
    const page = selectedPage();
    if (!page || state.view !== 'editor') {
      return { page: null, draft: null, model: null, draftEntries: {}, unsavedFiles: [], unsavedRels: [] };
    }
    captureEditorEdits();
    const draft = selectedDraft();
    const draftEntries = pageDraftFileEntries(draft);
    const model = buildOfflineEditorModel({ page, draft, selectedRel: state.selectedRel, edits: state.edits });
    const unsavedFiles = model.files.filter((file) => {
      const savedContent = Object.prototype.hasOwnProperty.call(draftEntries, file.rel)
        ? draftEntries[file.rel].content
        : file.cachedContent;
      return file.content !== savedContent;
    });
    return { page, draft, model, draftEntries, unsavedFiles, unsavedRels: unsavedFiles.map((file) => file.rel) };
  }

  function clearAutoSaveTimer() {
    if (state.autoSaveTimer !== null && typeof clearTimeoutFn === 'function') {
      try { clearTimeoutFn(state.autoSaveTimer); } catch { /* ignore */ }
    }
    state.autoSaveTimer = null;
  }

  function setEditorStatusDom(text) {
    if (state.view !== 'editor') return;
    try {
      const el = root.querySelector ? root.querySelector('[data-offline-editor-status]') : null;
      if (el) el.textContent = String(text || '');
    } catch { /* ignore */ }
  }
  function setInlineMessageDom(text) {
    if (state.view !== 'editor') return;
    try {
      const el = root.querySelector ? root.querySelector('[data-offline-status-message]') : null;
      if (el) el.textContent = String(text || '');
    } catch { /* ignore */ }
  }

  /** 编辑停顿后自动把未保存编辑落为 IndexedDB 草稿（不写盘、不排队服务端；不重建 textarea 保留焦点/光标） */
  function scheduleAutoSave() {
    if (state.destroyed || state.view !== 'editor') return;
    clearAutoSaveTimer();
    if (typeof setTimeoutFn !== 'function') return;
    state.autoSaveTimer = setTimeoutFn(() => {
      state.autoSaveTimer = null;
      if (state.destroyed || state.view !== 'editor') return;
      const info = collectUnsavedInfo();
      if (!info.unsavedFiles.length) return;
      void saveDraft({ auto: true }).catch(() => {});
    }, AUTO_SAVE_DELAY_MS);
  }

  /**
   * 离开当前编辑（重载工作台/刷新/切换）前：优先把未保存编辑自动落为 IndexedDB 草稿；
   * 失败（如配额）时保持编辑不丢并阻止离开，除非调用方明确要求确认丢弃。
   */
  async function flushUnsavedBeforeLeave({ confirmDiscard = false } = {}) {
    if (state.view !== 'editor') return true;
    const info = collectUnsavedInfo();
    if (!info.unsavedFiles.length) return true;
    const saved = await saveDraft({ auto: true });
    if (saved) return true;
    if (!state.error && !collectUnsavedInfo().unsavedFiles.length) return true;
    if (confirmDiscard) {
      let ok = false;
      try {
        if (win && typeof win.confirm === 'function') {
          ok = win.confirm('有未保存的离线源码编辑尚未写入 IndexedDB，继续离开将丢失这些修改。是否仍要继续？');
        }
      } catch { ok = false; }
      return ok;
    }
    return false;
  }

  async function openPage(key) {
    const page = state.pages.find((p) => offlinePageKey(p.siteId, p.pageId) === key);
    if (!page) {
      state.error = '未找到该离线缓存页面；请刷新列表后重试。';
      render();
      return false;
    }
    state.selectedKey = key;
    state.selectedRel = '';
    state.edits = {};
    state.message = '';
    state.error = '';
    state.view = 'editor';
    const model = buildOfflineEditorModel({ page, draft: selectedDraft(), selectedRel: '', edits: {} });
    state.selectedRel = model.activeRel || '';
    render();
    return true;
  }

  async function backToList() {
    if (state.destroyed) return false;
    captureEditorEdits();
    const info = collectUnsavedInfo();
    if (info.unsavedFiles.length) {
      const count = info.unsavedFiles.length;
      let ok = true;
      try {
        if (win && typeof win.confirm === 'function') {
          ok = win.confirm(`有 ${count} 个文件的离线源码编辑尚未保存为草稿，返回最近页面将丢弃这些未保存修改。\n点击「取消」可继续编辑；如需保留请先点击「保存草稿」（仅写入本机 IndexedDB，不写磁盘）。`);
        }
      } catch { ok = false; }
      if (!ok) {
        state.message = `已取消返回：${count} 个文件的未保存离线编辑仍保留在编辑器中，请先点击「保存草稿」。`;
        state.error = '';
        render();
        return false;
      }
    }
    clearAutoSaveTimer();
    state.view = 'list';
    state.selectedKey = '';
    state.selectedRel = '';
    state.edits = {};
    state.message = '';
    state.error = '';
    render();
    return true;
  }

  async function saveDraft(options = {}) {
    const auto = Boolean(options && options.auto);
    if (state.destroyed || state.busy) return false;
    const page = selectedPage();
    if (!page) return false;
    captureEditorEdits();
    const draft = selectedDraft();
    const draftEntries = pageDraftFileEntries(draft);
    const model = buildOfflineEditorModel({ page, draft, selectedRel: state.selectedRel, edits: state.edits });
    clearAutoSaveTimer();
    // 以“相对离线缓存（cachedContent）的 dirty 集合”为准重建完整草稿：
    // 包含所有与离线缓存不同的文件（不管是否等于旧草稿），避免只保存当前文件时丢失其它文件草稿；
    // 另外保留既有草稿中不属于当前缓存页面文件集合的条目（如共享文件/额外 rel），不静默删减。
    const dirtyFiles = model.files.filter((file) => file.dirty);
    const modelRels = new Set(model.files.map((file) => file.rel));
    const nextFiles = {};
    for (const [rel, entry] of Object.entries(draftEntries)) {
      if (modelRels.has(rel)) continue;
      nextFiles[rel] = { content: entry.content, baseline: entry.baseline || null };
    }
    for (const file of dirtyFiles) {
      nextFiles[file.rel] = { content: file.content, baseline: file.baseline || null };
    }
    const nextEntries = Object.entries(nextFiles);
    const draftEntryList = Object.entries(draftEntries);
    const sameAsDraft = Boolean(draft)
      && nextEntries.length === draftEntryList.length
      && nextEntries.every(([rel, entry]) => Object.prototype.hasOwnProperty.call(draftEntries, rel) && draftEntries[rel].content === entry.content);

    // 全部改回离线缓存内容：清除陈旧草稿，避免在线恢复时找回旧内容
    if (!nextEntries.length) {
      if (draft) {
        if (!auto) {
          state.busy = true;
          state.error = '';
          render();
        }
        try {
          await draftStore.remove({ siteId: page.siteId, pageId: page.pageId });
        } catch (error) {
          if (state.destroyed) return false;
          if (!auto) state.busy = false;
          state.error = `清除离线草稿失败：${error?.message || 'IndexedDB 错误'}；现有草稿保留。`;
          state.message = '';
          if (!auto) render(); else setEditorStatusDom(state.error);
          return false;
        }
        if (state.destroyed) return false;
        if (!auto) state.busy = false;
        state.edits = {};
        state.autoSavedAt = 0;
        state.message = '当前编辑内容已与离线缓存一致，已清除本机离线草稿（不会写入磁盘）。';
        state.error = '';
        await loadData();
        if (state.destroyed) return false;
        if (auto && state.view === 'editor') {
          setEditorStatusDom('已改回离线缓存内容，已清除本机草稿（不会写入磁盘）');
          setInlineMessageDom(state.message);
        } else {
          render();
        }
        return false;
      }
      if (auto) return false;
      state.message = '没有需要保存的草稿修改（内容与离线缓存一致）。';
      state.error = '';
      render();
      return false;
    }
    // 现有草稿的文件集合与各文件内容已经与 dirty 集完全一致 → 跳过保存（不增 revision）
    if (sameAsDraft) {
      if (auto) return false;
      state.message = '当前离线编辑与已保存草稿一致，无需重复保存（未新增 revision）。';
      state.error = '';
      render();
      return false;
    }
    const files = {};
    const baselineFiles = {};
    for (const [rel, entry] of nextEntries) {
      files[rel] = { content: entry.content, baseline: entry.baseline || null };
      baselineFiles[rel] = entry.baseline || null;
    }
    const dirtyRels = nextEntries.map(([rel]) => rel);
    state.busy = true;
    state.message = '';
    state.error = '';
    if (!auto) render();
    try {
      const record = await draftStore.save({
        siteId: page.siteId,
        pageId: page.pageId,
        files,
        meta: {
          pageId: page.pageId, pageRel: page.pageRel || '', pageTitle: page.pageTitle || '',
          siteName: page.siteName || '', level: page.level || '',
          dirtyRels, origin: 'offline-shell', siteId: page.siteId,
        },
        baseline: { pageId: page.pageId, pageRel: page.pageRel || '', files: baselineFiles },
      });
      if (state.destroyed) return false;
      state.busy = false;
      state.edits = {};
      state.autoSavedAt = auto ? Date.now() : 0;
      state.message = auto
        ? `已自动保存草稿到本机 IndexedDB（${dirtyRels.length} 个文件，rev ${record?.rev || 1}）；不会写入磁盘。`
        : `草稿已保存到本机 IndexedDB（${dirtyRels.length} 个文件，rev ${record?.rev || 1}）；不会写入磁盘。联网后请重新载入工作台（/）获取新令牌，再在编辑器中恢复草稿并确认保存。`;
      state.error = '';
      await loadData();
      if (state.destroyed) return true;
      if (auto && state.view === 'editor') {
        // 自动保存不重建编辑区，避免打断输入焦点/光标；状态保留在 state.message，下一次渲染仍可见
        setEditorStatusDom(`已自动保存草稿到本机 IndexedDB（${dirtyRels.length} 个文件，rev ${record?.rev || 1}；不会写入磁盘）`);
        setInlineMessageDom(state.message);
      } else {
        render();
      }
      return true;
    } catch (error) {
      if (state.destroyed) return false;
      state.busy = false;
      state.error = `草稿保存失败：${error?.message || 'IndexedDB 错误'}（可能超出草稿配额）；未写入磁盘，现有草稿保留。`;
      state.message = '';
      if (auto && state.view === 'editor') setEditorStatusDom(state.error);
      else render();
      return false;
    }
  }

  async function discardDraft(key = '') {
    if (state.busy) return false;
    const targetKey = key || state.selectedKey;
    const page = state.pages.find((p) => offlinePageKey(p.siteId, p.pageId) === targetKey);
    if (!page) return false;
    const unsavedCount = (state.view === 'editor' && state.selectedKey === targetKey)
      ? collectUnsavedInfo().unsavedFiles.length
      : 0;
    let ok = true;
    try {
      if (win && typeof win.confirm === 'function') {
        ok = win.confirm(unsavedCount
          ? `确认丢弃该页面的离线草稿以及当前 ${unsavedCount} 个文件尚未保存的源码编辑吗？丢弃后本机 IndexedDB 中的草稿与这些未保存修改将无法恢复（不会影响磁盘文件或离线缓存源码）。`
          : '确认丢弃该页面的离线草稿吗？丢弃后本机 IndexedDB 中的草稿将无法恢复（不会影响磁盘文件或离线缓存源码）。');
      }
    } catch { ok = false; }
    if (!ok) return false;
    clearAutoSaveTimer();
    try {
      await draftStore.remove({ siteId: page.siteId, pageId: page.pageId });
    } catch (error) {
      state.error = `丢弃草稿失败：${error?.message || 'IndexedDB 错误'}；草稿仍保留。`;
      render();
      return false;
    }
    if (state.destroyed) return false;
    state.edits = {};
    state.autoSavedAt = 0;
    if (state.selectedKey === targetKey) state.selectedRel = state.selectedRel || '';
    await loadData();
    state.message = '已丢弃该页面的离线草稿（离线缓存页面仍保留，可继续编辑）；不会影响磁盘文件。';
    state.error = '';
    if (state.view === 'editor' && state.selectedKey === targetKey && selectedPage()) {
      const model = buildOfflineEditorModel({ page: selectedPage(), draft: null, selectedRel: state.selectedRel, edits: {} });
      state.selectedRel = model.activeRel || '';
    }
    render();
    return true;
  }

  async function runHealthCheck() {
    if (state.destroyed) return false;
    const result = await checkServiceHealth(fetchImpl);
    if (state.destroyed) return result.ok;
    const changed = state.lastServiceOnline !== result.ok;
    state.lastServiceOnline = result.ok;
    if (result.ok) state.reconnectOnline = true;
    if (healthBtn) healthBtn.disabled = false;
    if (changed) {
      captureEditorEdits();
      // 在线/离线状态变化时重绘，显示重连提示；不自动保存任何草稿
      render();
    } else {
      renderReconnect();
    }
    return result.ok;
  }

  function navigateTo(path) {
    try {
      if (win && win.location) {
        if (typeof win.location.assign === 'function') win.location.assign(path);
        else win.location.href = path;
      }
    } catch { /* ignore */ }
  }

  /** 重新载入工作台（/）：未保存编辑先自动落为 IndexedDB 草稿；失败则保留编辑并取消跳转，避免静默丢失 */
  function reloadToApp() {
    if (state.view === 'editor' && collectUnsavedInfo().unsavedFiles.length) {
      return (async () => {
        const ok = await flushUnsavedBeforeLeave();
        if (!ok) {
          if (!state.error) state.error = '未保存的离线源码编辑尚未写入 IndexedDB，已取消重新载入以免丢失；请先保存草稿或处理存储错误。';
          state.message = '';
          render();
          return false;
        }
        navigateTo('/');
        return true;
      })();
    }
    navigateTo('/');
    return true;
  }
  function reload() {
    if (state.view === 'editor' && collectUnsavedInfo().unsavedFiles.length) {
      return (async () => {
        const ok = await flushUnsavedBeforeLeave();
        if (!ok) {
          if (!state.error) state.error = '未保存的离线源码编辑尚未写入 IndexedDB，已取消重新载入以免丢失；请先保存草稿。';
          render();
          return false;
        }
        try { if (win && win.location && typeof win.location.reload === 'function') win.location.reload(); } catch { /* ignore */ }
        return true;
      })();
    }
    try { if (win && win.location && typeof win.location.reload === 'function') win.location.reload(); } catch { /* ignore */ }
    return true;
  }

  async function refreshData() {
    if (state.destroyed) return false;
    captureEditorEdits();
    let saveError = '';
    if (state.view === 'editor') {
      const info = collectUnsavedInfo();
      if (info.unsavedFiles.length) {
        const saved = await saveDraft({ auto: true });
        if (!saved && state.error) saveError = state.error;
      }
    }
    await loadData();
    if (state.destroyed) return false;
    if (saveError) {
      state.error = saveError;
      state.message = '已刷新离线页面与草稿列表；未保存编辑仍保留在编辑器中（自动保存草稿失败，请点击「保存草稿」重试）。';
    } else {
      state.error = '';
      state.message = '已刷新离线页面与草稿列表（来自本机 IndexedDB）。';
    }
    render();
    return true;
  }

  const onClick = (event) => {
    if (state.destroyed) return;
    const target = event && event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-offline-action]')
      : null;
    if (!target) return;
    const action = target.getAttribute('data-offline-action');
    const key = target.getAttribute('data-offline-key') || '';
    try { event.preventDefault(); } catch { /* ignore */ }
    if (action === 'open') { void openPage(key); return; }
    if (action === 'back-list') { void backToList(); return; }
    if (action === 'refresh') { void refreshData(); return; }
    if (action === 'save-draft') { void saveDraft(); return; }
    if (action === 'discard' || action === 'discard-draft') { void discardDraft(key || state.selectedKey); return; }
    if (action === 'reload-app') { void reloadToApp(); return; }
  };
  const onChange = async (event) => {
    if (state.destroyed) return;
    const target = event && event.target;
    if (!target || typeof target.getAttribute !== 'function') return;
    if (target.getAttribute('data-offline-file-select') !== null || (target.matches && target.matches('[data-offline-file-select]'))) {
      captureEditorEdits();
      const nextRel = String(target.value || '');
      if (state.view === 'editor' && nextRel !== state.selectedRel) {
        // 切换文件前优先把未保存编辑自动落为 IndexedDB 草稿；即使保存失败，内存 edits 仍保留，切换不丢编辑
        const info = collectUnsavedInfo();
        if (info.unsavedFiles.length) {
          const saved = await saveDraft({ auto: true });
          if (state.destroyed) return;
          if (!saved && state.error) {
            state.selectedRel = nextRel;
            render();
            return;
          }
        }
        state.selectedRel = nextRel;
        state.message = '';
        state.error = '';
        if (state.view === 'editor') render();
      }
    }
  };
  const onInput = (event) => {
    if (state.destroyed) return;
    const target = event && event.target;
    if (!target || typeof target.getAttribute !== 'function') return;
    if (target.getAttribute('data-offline-editor') === null && !(target.matches && target.matches('[data-offline-editor]'))) return;
    const rel = target.getAttribute('data-offline-rel') || state.selectedRel;
    if (!rel) return;
    state.edits[rel] = String(target.value ?? '');
    try {
      const status = root.querySelector('[data-offline-editor-status]');
      if (status) status.textContent = '已修改（未保存草稿；停顿后会自动保存到本机 IndexedDB，也可点击「保存草稿」）· 不会写入磁盘';
    } catch { /* ignore */ }
    scheduleAutoSave();
  };
  const onOnline = () => {
    state.reconnectOnline = true;
    void runHealthCheck();
  };
  const onOffline = () => {
    state.lastServiceOnline = false;
    state.reconnectOnline = false;
    captureEditorEdits();
    render();
  };
  /** 关闭/刷新页面时若有未保存源码编辑：beforeunload 触发浏览器确认（preventDefault + returnValue） */
  const onBeforeUnload = (event) => {
    if (state.destroyed || state.view !== 'editor') return undefined;
    const info = collectUnsavedInfo();
    if (!info.unsavedFiles.length) return undefined;
    const message = `有 ${info.unsavedFiles.length} 个文件的离线源码编辑尚未保存为草稿，确定离开吗？`;
    try {
      if (event) {
        event.preventDefault();
        event.returnValue = message;
      }
    } catch { /* ignore */ }
    return message;
  };
  /** pagehide：尽力把未保存编辑写出到 IndexedDB 草稿（不写盘/不排队服务端）；不立即销毁以免中断进行中的写入 */
  const onPageHide = () => {
    if (state.destroyed) return;
    try {
      if (state.view === 'editor') {
        const info = collectUnsavedInfo();
        if (info.unsavedFiles.length) {
          clearAutoSaveTimer();
          void saveDraft({ auto: true }).catch(() => {});
          return;
        }
      }
    } catch { /* ignore */ }
    destroy();
  };

  doc.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('online', onOnline);
    win.addEventListener('offline', onOffline);
    win.addEventListener('beforeunload', onBeforeUnload);
    win.addEventListener('pagehide', onPageHide);
  }
  const onReloadClick = () => { void reloadToApp(); };
  if (reloadBtn) reloadBtn.addEventListener('click', onReloadClick);
  if (healthBtn) healthBtn.addEventListener('click', () => {
    if (healthBtn) healthBtn.disabled = true;
    if (statusEl) statusEl.textContent = '正在检查本机服务…';
    if (detailEl) detailEl.textContent = '健康检查请求不携带会话令牌；/api/* 不会被离线缓存拦截。';
    void runHealthCheck().then((ok) => {
      if (healthBtn) healthBtn.disabled = false;
      if (statusEl) statusEl.textContent = describeNetworkState({ online: navigatorOnline(), serviceOnline: ok }).title;
      if (detailEl) detailEl.textContent = `${healthCheckMessage(ok)} ${describeNetworkState({ online: navigatorOnline(), serviceOnline: ok }).detail}`;
    });
  });

  let healthTimer = null;
  const intervalEnabled = deps.interval !== false;
  if (intervalEnabled && typeof setIntervalFn === 'function') {
    healthTimer = setIntervalFn(() => { void runHealthCheck(); }, OFFLINE_HEALTH_INTERVAL_MS);
  }

  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    state.destroyed = true;
    clearAutoSaveTimer();
    if (healthTimer !== null && typeof clearIntervalFn === 'function') { try { clearIntervalFn(healthTimer); } catch { /* ignore */ } healthTimer = null; }
    try { doc.removeEventListener('click', onClick); } catch { /* ignore */ }
    try { root.removeEventListener('change', onChange); } catch { /* ignore */ }
    try { root.removeEventListener('input', onInput); } catch { /* ignore */ }
    try { if (win && typeof win.removeEventListener === 'function') { win.removeEventListener('online', onOnline); win.removeEventListener('offline', onOffline); win.removeEventListener('beforeunload', onBeforeUnload); win.removeEventListener('pagehide', onPageHide); } } catch { /* ignore */ }
    try { if (reloadBtn && typeof reloadBtn.removeEventListener === 'function') reloadBtn.removeEventListener('click', onReloadClick); } catch { /* ignore */ }
  };

  const ready = (async () => {
    await loadData();
    if (state.destroyed) return false;
    render();
    // 初始健康检查（不带令牌）；不阻塞首屏列表展示
    void runHealthCheck();
    return true;
  })();

  const handle = {
    version: OFFLINE_SHELL_VERSION,
    banner: OFFLINE_BANNER,
    ready,
    refresh: refreshData,
    reload,
    reloadToApp,
    checkServiceHealth: runHealthCheck,
    openPage,
    backToList,
    saveDraft,
    discardDraft,
    loadData,
    destroy,
    getState: () => {
      let unsavedRels = [];
      try { unsavedRels = collectUnsavedInfo().unsavedRels; } catch { unsavedRels = []; }
      return {
        view: state.view, selectedKey: state.selectedKey, selectedRel: state.selectedRel,
        pageCount: state.pages.length, draftCount: state.drafts.length,
        lastServiceOnline: state.lastServiceOnline, reconnectOnline: state.reconnectOnline,
        edits: { ...state.edits }, message: state.message, error: state.error, busy: state.busy,
        unsavedRels, hasUnsaved: unsavedRels.length > 0,
        autoSaveScheduled: state.autoSaveTimer !== null, autoSavedAt: state.autoSavedAt,
      };
    },
  };
  return handle;
}

function bootOfflineShell() {
  try {
    initOfflineShell(document);
  } catch { /* 离线壳极简兜底：即使初始化失败也保留静态文案 */ }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootOfflineShell, { once: true });
  } else {
    bootOfflineShell();
  }
}

export default {
  OFFLINE_SHELL_META,
  OFFLINE_HEALTH_INTERVAL_MS,
  initOfflineShell,
  checkServiceHealth,
};
