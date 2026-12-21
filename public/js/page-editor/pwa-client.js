/**
 * 页面编辑器 · Phase 5B PWA 客户端（仅进入编辑器后按需启动；模块导入时不访问 DOM/window/navigator）。
 *
 * 职责：
 *  - 动态注入 <link rel="manifest" href="/page-editor/manifest.webmanifest" data-page-editor-manifest>；
 *  - 首次进入且在线时注册 /sw.js（scope: '/'），处理不支持/注册失败；
 *  - 更新采用安全流程：检测 updatefound/statechange/waiting → 只在就绪时提示用户重新载入，不自动 skipWaiting/强制刷新；
 *  - 监听 online/offline/visibility/focus 触发更新检测；destroy() 时移除注入的 manifest link、回调与监听（不注销 SW）；
 *  - 提供不带令牌的本机健康探活辅助（GET /api/health, no-store）。
 * 不在未进入编辑器前加载/注入任何 manifest 或 SW 注册。
 */

export const PWA_MANIFEST_HREF = '/page-editor/manifest.webmanifest';
export const PWA_MANIFEST_ATTR = 'data-page-editor-manifest';
export const PWA_SW_URL = '/sw.js';
export const PWA_SW_SCOPE = '/';
export const PWA_UPDATE_NOTICE = '离线能力已更新：请重新载入页面以使用新版本。';
export const PWA_REGISTER_FAILED_NOTICE = '离线能力注册失败（不影响在线编辑）：';
export const PWA_HEALTH_URL = '/api/health';
export const PWA_HEALTH_INTERVAL_MS = 15000;

export function isPwaSupported(win = null) {
  try {
    const nav = win && win.navigator;
    return Boolean(nav && nav.serviceWorker && typeof nav.serviceWorker.register === 'function');
  } catch {
    return false;
  }
}

export function isBrowserOnline(win = null) {
  try {
    if (win && win.navigator && typeof win.navigator.onLine === 'boolean') return win.navigator.onLine;
  } catch { /* ignore */ }
  return true;
}

export function describePwaError(error) {
  const message = String(error?.message || error || '').trim();
  if (!message) return '未知错误';
  return message.slice(0, 160);
}

/** 无令牌健康检测：GET /api/health no-store；只读取 response.ok，不读取/保存任何令牌/会话值 */
export async function fetchServiceHealth({ fetchImpl = null, timeoutMs = 0, setTimeoutFn = null, clearTimeoutFn = null } = {}) {
  const doFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!doFetch) return { ok: false, error: 'FETCH_UNAVAILABLE' };
  let timer = null;
  const controller = timeoutMs > 0 && typeof AbortController === 'function' ? new AbortController() : null;
  if (controller) {
    const setT = typeof setTimeoutFn === 'function' ? setTimeoutFn : (fn, ms) => setTimeout(fn, ms);
    timer = setT(() => { try { controller.abort(); } catch { /* ignore */ } }, timeoutMs);
  }
  try {
    const response = await doFetch(PWA_HEALTH_URL, {
      method: 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    return { ok: Boolean(response && response.ok), status: Number(response?.status) || 0 };
  } catch (error) {
    return { ok: false, error: describePwaError(error) };
  } finally {
    if (timer !== null) {
      try { (typeof clearTimeoutFn === 'function' ? clearTimeoutFn : clearTimeout)(timer); } catch { /* ignore */ }
    }
  }
}

function addListener(target, type, fn) {
  try {
    if (target && typeof target.addEventListener === 'function') target.addEventListener(type, fn);
  } catch { /* ignore */ }
}
function removeListener(target, type, fn) {
  try {
    if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, fn);
  } catch { /* ignore */ }
}

/**
 * 注入 manifest link（已存在时不重复注入；返回是否由本客户端注入/复用）。
 * 不访问全局 document，必须传入 doc（或 win.document）。
 */
export function injectManifestLink(doc = null) {
  try {
    if (!doc || typeof doc.createElement !== 'function') return { injected: false, owned: false, existing: false };
    const head = doc.head || null;
    const existing = typeof doc.querySelector === 'function' ? doc.querySelector('link[rel="manifest"]') : null;
    if (existing) return { injected: false, owned: false, existing: true, link: existing };
    const link = doc.createElement('link');
    link.setAttribute('rel', 'manifest');
    link.setAttribute('href', PWA_MANIFEST_HREF);
    link.setAttribute(PWA_MANIFEST_ATTR, '1');
    if (head && typeof head.appendChild === 'function') head.appendChild(link);
    else return { injected: false, owned: false, existing: false };
    return { injected: true, owned: true, existing: false, link };
  } catch {
    return { injected: false, owned: false, existing: false };
  }
}

/**
 * 创建 PWA 客户端：start() 注入 manifest 并在支持且在线时注册 /sw.js；destroy() 清理监听与注入节点。
 * 仅在进入页面编辑器后调用；对不支持的浏览器/注册失败安全降级，不影响编辑器功能。
 */
export function createPwaClient({ doc = null, win = null, onNotice = null, onStateChange = null } = {}) {
  const targetDoc = doc || (win && win.document) || null;
  let started = false;
  let destroyed = false;
  let manifestState = { injected: false, owned: false };
  let registration = null;
  let updateReady = false;
  let status = 'idle';
  let error = '';
  let scope = '';
  let swSupported = false;
  let swRegister = null;
  const listeners = [];
  const workerListeners = [];

  function snapshot() {
    return {
      status, updateReady, error, scope, swSupported,
      registered: Boolean(registration),
      manifestInjected: Boolean(manifestState.injected || manifestState.existing),
      manifestOwned: Boolean(manifestState.owned),
    };
  }
  function emit(patch = {}) {
    if (patch.status !== undefined) status = patch.status;
    if (patch.error !== undefined) error = String(patch.error || '');
    if (patch.scope !== undefined) scope = String(patch.scope || '');
    if (patch.updateReady !== undefined) updateReady = Boolean(patch.updateReady);
    if (typeof onStateChange === 'function') {
      try { onStateChange(snapshot()); } catch { /* ignore */ }
    }
    return snapshot();
  }
  function notify(notice) {
    if (destroyed || typeof onNotice !== 'function') return;
    try { onNotice(notice); } catch { /* ignore */ }
  }
  function listen(target, type, fn) {
    addListener(target, type, fn);
    listeners.push({ target, type, fn });
  }
  function listenWorker(worker, type, fn) {
    addListener(worker, type, fn);
    workerListeners.push({ worker, type, fn });
  }
  function markUpdateReady(reason = 'update') {
    if (destroyed || updateReady) return;
    updateReady = true;
    emit({ status: 'update-ready', updateReady: true, error: '' });
    notify({ type: 'update', reason, message: PWA_UPDATE_NOTICE, action: 'reload' });
  }
  function watchInstalling(reg) {
    const installing = reg && reg.installing;
    if (!installing) return;
    listenWorker(installing, 'statechange', () => {
      if (destroyed) return;
      try {
        // 已有 controller 时，新 worker 进入 installed/waiting 表示更新已就绪；不自动跳过等待/不强制刷新
        if ((installing.state === 'installed' || installing.state === 'activating') && (registration?.waiting || swRegister?.controller)) {
          markUpdateReady('statechange');
        }
      } catch { /* ignore */ }
    });
  }
  function watchRegistration(reg) {
    if (!reg || typeof reg.addEventListener !== 'function') return;
    listen(reg, 'updatefound', () => {
      if (destroyed) return;
      try { watchInstalling(reg); } catch { /* ignore */ }
    });
    if (reg.installing) {
      try { watchInstalling(reg); } catch { /* ignore */ }
    }
    if (reg.waiting && (swRegister?.controller || reg.active)) {
      // 注册时已有等待中的新版本：仅提示，不自动激活/刷新
      try { markUpdateReady('waiting'); } catch { /* ignore */ }
    }
  }
  async function checkForUpdate() {
    if (destroyed || !registration || !isBrowserOnline(win)) return;
    try {
      if (typeof registration.update === 'function') await registration.update();
      if (registration.waiting) markUpdateReady('waiting');
    } catch { /* 更新检测失败不影响在线编辑 */ }
  }
  function onVisibility() {
    try {
      if (targetDoc && targetDoc.visibilityState === 'hidden') return;
      void checkForUpdate();
    } catch { /* ignore */ }
  }
  function onFocus() { void checkForUpdate(); }
  function onOnline() {
    if (destroyed) return;
    if (!registration) { void registerServiceWorker(); return; }
    void checkForUpdate();
  }
  function onOffline() { /* 保留已注册 SW；离线期间由离线壳/编辑器横幅处理 */ }

  async function registerServiceWorker() {
    if (destroyed) return null;
    if (!swSupported || !swRegister) {
      return emit({ status: 'unsupported', error: '' }) && null;
    }
    if (registration) return registration;
    if (!isBrowserOnline(win)) {
      emit({ status: 'deferred-offline', error: '' });
      return null;
    }
    try {
      emit({ status: 'registering', error: '' });
      const reg = await swRegister.register(PWA_SW_URL, { scope: PWA_SW_SCOPE });
      if (destroyed) return null;
      registration = reg || null;
      scope = String(reg?.scope || PWA_SW_SCOPE);
      emit({ status: 'registered', scope, error: '' });
      watchRegistration(reg);
      if (reg && reg.waiting && swRegister.controller) markUpdateReady('waiting');
      return reg;
    } catch (err) {
      if (destroyed) return null;
      const message = describePwaError(err);
      emit({ status: 'error', error: message });
      notify({ type: 'error', message: `${PWA_REGISTER_FAILED_NOTICE}${message}` });
      return null;
    }
  }

  function start() {
    if (started || destroyed) return client;
    started = true;
    // 1) 动态注入 manifest link（不重复注入）
    manifestState = injectManifestLink(targetDoc);
    // 2) SW 支持与在线时注册（scope /）；未支持/离线安全降级
    swSupported = isPwaSupported(win);
    swRegister = swSupported ? win.navigator.serviceWorker : null;
    if (swSupported) {
      listen(win, 'online', onOnline);
      listen(win, 'offline', onOffline);
      listen(targetDoc, 'visibilitychange', onVisibility);
      listen(win, 'focus', onFocus);
      if (isBrowserOnline(win)) void registerServiceWorker();
      else emit({ status: 'deferred-offline', error: '' });
    } else {
      emit({ status: 'unsupported', error: '' });
    }
    emit({});
    return client;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const item of listeners) removeListener(item.target, item.type, item.fn);
    listeners.length = 0;
    for (const item of workerListeners) removeListener(item.worker, item.type, item.fn);
    workerListeners.length = 0;
    // 移除由本客户端注入的 manifest link（不注销 SW：离线壳仍需 SW 缓存）
    try {
      if (manifestState.owned && manifestState.link) {
        const link = manifestState.link;
        if (link.parentNode && typeof link.parentNode.removeChild === 'function') link.parentNode.removeChild(link);
        else if (typeof link.remove === 'function') link.remove();
      }
    } catch { /* ignore */ }
    manifestState = { injected: false, owned: false };
    registration = null;
    emit({ status: 'destroyed' });
  }

  const client = {
    start,
    destroy,
    registerServiceWorker,
    checkForUpdate,
    getState: snapshot,
    reloadPage() {
      try {
        if (win && win.location && typeof win.location.reload === 'function') win.location.reload();
      } catch { /* ignore */ }
    },
  };
  return client;
}

export default {
  PWA_MANIFEST_HREF,
  PWA_MANIFEST_ATTR,
  PWA_SW_URL,
  PWA_SW_SCOPE,
  PWA_UPDATE_NOTICE,
  PWA_REGISTER_FAILED_NOTICE,
  PWA_HEALTH_URL,
  PWA_HEALTH_INTERVAL_MS,
  isPwaSupported,
  isBrowserOnline,
  describePwaError,
  fetchServiceHealth,
  injectManifestLink,
  createPwaClient,
};
