/* ==========================================================================
   SiteForge 页面编辑器 · 概念原型：状态、核心逻辑与交互
   纯本地演示：不发起任何网络请求，不读写任何真实站点文件。
   ========================================================================== */
(function () {
  'use strict';

  const SFPE = window.SFPE;
  const e = SFPE.esc;
  const C = SFPE.clone;

  /* ==========================================================================
     图标（内联 SVG，无外部字体/图片依赖）
     ========================================================================== */
  const ICON_PATHS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 16-5-5L6 20"/>',
    layout: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18M9 9v11"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    rocket: '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.8-.9.8-2.2-.1-3-.8-.8-2.1-.8-2.9 0Z"/><path d="m12 15-3-3a22 22 0 0 1 2-4A12.5 12.5 0 0 1 22 2c0 2.5-.8 7.5-6 11a22 22 0 0 1-4 2Z"/><path d="M9 12H4s.5-2.5 2-4c1.5-1.6 5-1 5-1"/><path d="M12 15v5s2.5-.5 4-2c1.6-1.5 1-5 1-5"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 6 6 6-6 6"/>',
    chevronLeft: '<path d="m15 6-6 6 6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="m3 3 18 18"/><path d="M10.6 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.3 6.3A17 17 0 0 0 2 12s3.6 7 10 7c1.3 0 2.5-.3 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/>',
    tablet: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    play: '<path d="M7 4.5v15l13-7.5Z"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
    check: '<path d="m4 12.5 5 5L20 6.5"/>',
    alert: '<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 9.5v4.5M12 17.2h.01"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    info: '<circle cx="12" cy="12" r="9.2"/><path d="M12 11v5.5M12 7.7h.01"/>',
    wifiOff: '<path d="m2 2 20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.5a10 10 0 0 1 4-2.4M19 12.5a10 10 0 0 0-7.5-2.4"/><path d="M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8a15.5 15.5 0 0 0-9.2-3.5"/><path d="M12 20h.01"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/><path d="M12 7.5V12l3 2"/>',
    more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    code: '<path d="m8 6-6 6 6 6M16 6l6 6-6 6M13.5 4.5l-3 15"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>',
    quote: '<path d="M9.5 6C6 7 4 10 4 13.5V18h6v-6H7c0-2 1-3.2 3-3.8ZM19 6c-3.5 1-5.5 4-5.5 7.5V18h6v-6h-3c0-2 1-3.2 3-3.8Z"/>',
    megaphone: '<path d="M3 10v4l3 .8V9.2L3 10Z"/><path d="M6 9.2 19 4v16L6 14.8"/><path d="M9 15.6V19a2 2 0 0 0 4 0v-2.8"/>',
    footer: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 15h18"/>',
    article: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    text: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    nav: '<path d="M3 6h18M3 12h18M3 18h12"/>',
    grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.9-3.5L3 10"/><path d="M3 4v6h6"/><path d="M4 13a8 8 0 0 0 14.9 3.5L21 14"/><path d="M21 20v-6h-6"/>',
    grip: '<circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.3" fill="currentColor" stroke="none"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2.2-1 2.2-2 0-1.4-.9-1.8-.9-2.9 0-1 .8-1.8 1.9-1.8H17a4 4 0 0 0 4-4.1C21 6 17 3 12 3Z"/><circle cx="7.8" cy="11" r="1.1" fill="currentColor" stroke="none"/><circle cx="10.4" cy="7.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.6" cy="7.4" r="1.1" fill="currentColor" stroke="none"/>',
    globe: '<circle cx="12" cy="12" r="9.2"/><path d="M3 12h18M12 2.8c2.8 2.5 4.2 5.6 4.2 9.2s-1.4 6.7-4.2 9.2c-2.8-2.5-4.2-5.6-4.2-9.2S9.2 5.3 12 2.8Z"/>',
    folder: '<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.5h7.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
    shield: '<path d="M12 22s8-3.5 8-10V5.5L12 2.5 4 5.5V12c0 6.5 8 10 8 10Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
    spinner: '<path d="M12 3a9 9 0 1 0 9 9" />',
    zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
    link: '<path d="M10 13.5a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.3 1.3"/><path d="M14 10.5a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3"/>',
    cursor: '<path d="M5 3l14 7-6.2 1.8L11 18Z"/>',
    sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
    cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A3.8 3.8 0 0 1 17.5 18Z"/>',
    home: '<path d="m3 11 9-7 9 7"/><path d="M5.5 9.5V20h13V9.5"/>',
    heart: '<path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.3 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10Z"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    clock: '<circle cx="12" cy="12" r="9.2"/><path d="M12 7v5l3.2 2"/>',
    command: '<path d="M9 6V5a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v14a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z"/>'
  };

  function ic(name, extra) {
    const p = ICON_PATHS[name] || ICON_PATHS.info;
    return '<svg class="ic' + (extra ? ' ' + extra : '') + '" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + p + '</svg>';
  }
  SFPE.ic = ic;

  /* ==========================================================================
     本地存储（容错：file:// 或隐私模式下可能不可用）
     ========================================================================== */
  const STORE_PREFIX = 'sfpe-proto:';
  function storeGet(k) { try { return window.localStorage.getItem(STORE_PREFIX + k); } catch (err) { return null; } }
  function storeSet(k, v) { try { window.localStorage.setItem(STORE_PREFIX + k, v); return true; } catch (err) { return false; } }
  function storeRemove(k) { try { window.localStorage.removeItem(STORE_PREFIX + k); } catch (err) { /* ignore */ } }

  /* ==========================================================================
     状态
     ========================================================================== */
  const initialSites = SFPE.buildInitialSites();

  function emptyPreview() {
    return { status: 'idle', siteId: null, pageId: null, pageName: '', file: '', startedAt: 0, duration: 0, resultAt: 0, doc: '', logs: [], currentStep: 0, progress: 0, error: '', stale: false, changedDuring: false, failPlanned: false, timers: [], ticker: null, sourceDirtyAtStart: false };
  }
  function emptyDeploy() {
    return { building: false, built: false, builtAt: 0, builtDuration: 0, deploying: false, deployed: false, deployedAt: 0, logs: [], timers: [], step: 0 };
  }

  const APP = {
    route: { name: 'dashboard' },
    siteId: 'shanjian',
    data: C(initialSites),
    savedBase: C(initialSites),
    templates: C(SFPE.TEMPLATES),
    snapshots: {},
    conflictCopies: [],
    externalDisk: null,
    conflictAcknowledged: false,
    startupDraft: {},
    draftSavedAt: {},
    draftPending: false,
    draftTimer: null,
    saving: false,
    pendingAfterSave: null,
    undoCoalesce: null,
    history: {},
    lastSave: null,
    preview: emptyPreview(),
    deploy: emptyDeploy(),
    sim: { offline: false, task: null, previewFail: false, readonly: false },
    ui: {
      editorTab: 'structure', inspectorTab: 'props', tplFilter: 'all', pendingTab: null,
      device: 'desktop', zoomMode: 'fit', zoom: 0.6,
      sourceMode: false, sourceTab: 'html', sourceDraft: null, sourceNote: '', mergeContext: null,
      selectedBlockId: null, hoverBlockId: '',
      iframe: null, iframeReady: false, canvasHeight: 620, canvasTimer: null, pendingScroll: false,
      dialog: null, listLoading: false, listTimer: null, bannerSig: '',
      importWizard: null, tplApplyScope: 'site', tplPreview: null,
      pendingRollbackId: null, saveTimer: null, previewRefreshTimer: null,
      lastWorkspaceKey: null, initialised: false
    }
  };
  window.SFPE_APP = APP;

  const DEVICES = [
    { id: 'desktop', label: '桌面', icon: 'monitor', width: 1200, aria: '桌面宽度 1200 像素（桌面优先）' },
    { id: 'tablet', label: '平板', icon: 'tablet', width: 834, aria: '平板宽度 834 像素' },
    { id: 'mobile', label: '手机', icon: 'phone', width: 390, aria: '手机宽度 390 像素' }
  ];
  function deviceInfo(id) { return DEVICES.find(function (d) { return d.id === id; }) || DEVICES[0]; }

  /* ==========================================================================
     基础选择器
     ========================================================================== */
  function currentSite() { return APP.data[APP.siteId]; }
  function isEditableSite(site) { return !!site && Array.isArray(site.pages) && site.pages.length > 0; }
  function isSourceOnlySite(site) { return !!site && !!site.sourceOnly && isEditableSite(site); }
  function sourceOnlyReason(site) {
    return site && site.legacyTemplate
      ? 'L1-old 旧模板站点已降级（T2）：MVP 只提供源码（.astro 模板主体，frontmatter 只读）+ CSS + 预览 + 保存/回滚，不提供区块可视化与模板应用；「升级标记」列 P1。'
      : 'L2b 静态 HTML（X5）：MVP 只提供源码 + CSS/主题 token + 预览 + 保存/回滚；启发式区块编辑与模板应用列 P1，当前不提供。';
  }
  function currentPage() {
    if (APP.route.name !== 'workspace') return null;
    const site = currentSite();
    if (!site) return null;
    return site.pages.find(function (p) { return p.id === APP.route.pageId; }) || null;
  }
  function selectedBlock() {
    const page = currentPage();
    if (!page) return null;
    return page.blocks.find(function (b) { return b.id === APP.ui.selectedBlockId; }) || null;
  }
  function findTemplate(id) { return APP.templates.find(function (t) { return t.id === id; }) || null; }
  function isDirty(siteId) {
    const id = siteId || APP.siteId;
    return JSON.stringify(APP.data[id]) !== JSON.stringify(APP.savedBase[id]);
  }
  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function fmtFull(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function activeFkey() {
    const a = document.activeElement;
    return a && a.getAttribute ? a.getAttribute('data-fkey') : null;
  }
  function rerenderRegion(el, html) {
    if (!el) return;
    if (el.__sfpeHtml === html) return;
    const a = document.activeElement;
    const inside = !!(a && el.contains(a));
    const key = inside ? a.getAttribute('data-fkey') : null;
    el.__sfpeHtml = html;
    el.innerHTML = html;
    if (inside && key) {
      const target = el.querySelector('[data-fkey="' + key.replace(/"/g, '\\"') + '"]');
      if (target && !target.disabled) { try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); } }
    }
  }
  function announce(msg) {
    const live = document.getElementById('sr-live');
    if (!live) return;
    live.textContent = '';
    window.setTimeout(function () { live.textContent = msg; }, 40);
  }

  /* ==========================================================================
     主题（SiteForge 暖色纸感 / 深色模式）
     ========================================================================== */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    storeSet('theme', theme);
  }
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
  function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    renderSidebar();
    renderTopbar();
    announce(next === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
    if (APP.ui.dialog && APP.ui.dialog.kind === 'demo') refreshDialog();
  }

  /* ==========================================================================
     Toast
     ========================================================================== */
  let toastSeq = 0;
  const toastActionMap = {};
  function toast(message, opts) {
    opts = opts || {};
    const region = document.getElementById('toast-region');
    if (!region) return;
    const kind = opts.kind || 'info';
    const icons = { info: 'info', ok: 'check', warn: 'alert', danger: 'alert' };
    const id = 'toast_' + (++toastSeq);
    let actionHtml = '';
    if (opts.action && typeof opts.action.onClick === 'function') {
      const key = 'ta_' + toastSeq;
      toastActionMap[key] = opts.action.onClick;
      actionHtml = '<button type="button" class="toast-btn" data-act="toast.custom" data-toast-key="' + key + '">' + e(opts.action.label || '撤销') + '</button>';
    }
    const el = document.createElement('div');
    el.className = 'toast toast-' + kind;
    el.dataset.toastId = id;
    el.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
    el.innerHTML = '<span class="toast-ic">' + ic(icons[kind] || 'info') + '</span><div class="toast-msg">' + e(message) + '</div>' + actionHtml + '<button type="button" class="toast-x" data-act="toast.dismiss" aria-label="关闭提示">' + ic('x') + '</button>';
    region.appendChild(el);
    while (region.children.length > 4) region.removeChild(region.firstElementChild);
    const ttl = opts.duration || (kind === 'danger' ? 9000 : kind === 'warn' ? 7000 : 4800);
    window.setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ttl);
    announce(message);
    return id;
  }
  function removeToast(el) {
    const t = el && el.closest ? el.closest('.toast') : null;
    if (t && t.parentNode) t.parentNode.removeChild(t);
  }
  SFPE.toast = toast;

  /* ==========================================================================
     对话框基础
     ========================================================================== */
  function openDialog(state) {
    const prevOpener = APP.ui.dialog && APP.ui.dialog.opener ? APP.ui.dialog.opener : document.activeElement;
    APP.ui.dialog = Object.assign({ opener: prevOpener, size: 'md', kind: 'generic' }, state);
    renderDialog(true);
  }
  function closeDialog(skipHook) {
    const d = APP.ui.dialog;
    if (!d) return;
    if (!skipHook && typeof d.onClose === 'function') {
      if (d.onClose() === false) return;
    }
    APP.ui.dialog = null;
    const root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
    const opener = d.opener;
    if (opener && document.body.contains(opener) && typeof opener.focus === 'function') {
      try { opener.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  }
  function dialogFocusFirst() {
    const root = document.getElementById('modal-root');
    const dlg = root ? root.querySelector('.dialog') : null;
    if (!dlg) return;
    const auto = dlg.querySelector('[data-autofocus]');
    if (auto && !auto.disabled) { try { auto.focus(); } catch (err) { /* ignore */ } return; }
    try { dlg.focus(); } catch (err) { /* ignore */ }
  }
  function renderDialog(fresh) {
    const root = document.getElementById('modal-root');
    if (!root) return;
    const d = APP.ui.dialog;
    if (!d) { root.innerHTML = ''; return; }
    const html = dialogHtml(d);
    const scrollInfo = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-dlg-scroll]'), function (n) { scrollInfo[n.getAttribute('data-dlg-scroll')] = n.scrollTop; });
    root.innerHTML = '<div class="dialog-backdrop" data-act="dialog.backdrop"><div class="dialog dialog-' + (d.size || 'md') + '" role="dialog" aria-modal="true" aria-labelledby="dialog-title" tabindex="-1">' + html + '</div></div>';
    // 恢复内部滚动位置
    Array.prototype.forEach.call(root.querySelectorAll('[data-dlg-scroll]'), function (n) {
      const k = n.getAttribute('data-dlg-scroll');
      if (scrollInfo[k] != null) n.scrollTop = scrollInfo[k];
    });
    if (fresh) { dialogFocusFirst(); return; }
    const key = d._focusKey;
    if (key) {
      const target = root.querySelector('[data-fkey="' + key.replace(/"/g, '\\"') + '"]');
      if (target && !target.disabled) { try { target.focus({ preventScroll: true }); return; } catch (err) { /* ignore */ } }
    }
    const dlg = root.querySelector('.dialog');
    if (dlg && !dlg.contains(document.activeElement)) { try { dlg.focus(); } catch (err) { /* ignore */ } }
  }
  function refreshDialog() {
    const a = document.activeElement;
    const root = document.getElementById('modal-root');
    if (!root || !APP.ui.dialog) return;
    const key = a && a.getAttribute ? a.getAttribute('data-fkey') : null;
    APP.ui.dialog._focusKey = key || null;
    renderDialog(false);
  }
  SFPE.openDialog = openDialog;
  SFPE.closeDialog = closeDialog;
  SFPE.refreshDialog = refreshDialog;

  /* ==========================================================================
     快捷状态判断
     ========================================================================== */
  function externalForCurrentPage() {
    const d = APP.externalDisk;
    if (!d) return null;
    if (d.siteId !== APP.siteId) return null;
    if (APP.route.name !== 'workspace') return null;
    if (d.pageId !== APP.route.pageId) return null;
    return d;
  }
  function pageConflict() {
    const d = externalForCurrentPage();
    if (!d || APP.conflictAcknowledged) return null;
    return d;
  }
  function hasPendingOverwrite() {
    return !!(externalForCurrentPage() && APP.conflictAcknowledged);
  }
  function saveBlockReasons() {
    const r = [];
    if (APP.sim.offline) r.push({ key: 'offline', text: '离线状态下无法保存到站点：修改仅保存在本地草稿，恢复连接后需你确认再保存' });
    if (APP.sim.task) r.push({ key: 'task', text: '站点正在' + (APP.sim.task === 'build' ? '构建' : '部署') + '中（SiteForge 任务锁占用）：完成后才能保存' });
    if (APP.sim.readonly) r.push({ key: 'readonly', text: '只读模式：另一个页面编辑器标签页持有可写锁，接管后才能保存' });
    if (pageConflict()) r.push({ key: 'conflict', text: '文件被外部修改：请先处理冲突，不会静默覆盖' });
    return r;
  }
  function previewBlockReasons() {
    const r = [];
    if (APP.sim.offline) r.push({ key: 'offline', text: '离线状态下无法执行真实构建预览：请恢复连接后重试' });
    if (APP.sim.task) r.push({ key: 'task', text: '站点正在' + (APP.sim.task === 'build' ? '构建' : '部署') + '中：预览构建需等待任务锁释放' });
    if (APP.sim.readonly) r.push({ key: 'readonly', text: '只读模式下无法触发预览构建' });
    return r;
  }
  function statusInfo() {
    const dirty = isEditableSite(currentSite()) ? isDirty(APP.siteId) : false;
    const draftTime = APP.draftSavedAt[APP.siteId] ? fmtTime(APP.draftSavedAt[APP.siteId]) : '';
    let key, label, title;
    if (APP.sim.readonly) { key = 'readonly'; label = '只读'; title = '另一个页面编辑器标签页持有可写锁，当前为只读；可点击顶部提示条中的「接管编辑」。'; }
    else if (pageConflict()) { key = 'conflict'; label = '冲突待处理'; title = '磁盘文件被外部程序修改，保存前需要你选择处理方式。'; }
    else if (hasPendingOverwrite()) { key = 'conflict'; label = dirty ? '冲突 · 待确认覆盖' : '待确认覆盖磁盘修改'; title = '已选择保留编辑器版本：保存时会再次确认并生成保存前快照（含磁盘上的外部修改），可回滚。'; }
    else if (APP.saving) { key = 'saving'; label = '保存中…'; title = '正在生成保存前快照并原子写入站点源文件。'; }
    else if (APP.sim.offline) { key = 'offline'; label = dirty ? '离线 · 仅本地草稿' : '已保存 · 离线'; title = '离线：修改只保存在本地草稿，不会假装保存成功；恢复连接后再确认保存。'; }
    else if (dirty) { key = 'dirty'; label = '有未保存修改'; title = '修改尚未写入站点源文件，已自动保存到本地草稿。'; }
    else { key = 'saved'; label = '已保存到站点'; title = '当前编辑内容与站点源文件一致。'; }
    let draftNote = '';
    if (APP.sim.readonly) draftNote = '可接管编辑';
    else if (pageConflict()) draftNote = '不会静默覆盖磁盘';
    else if (hasPendingOverwrite()) draftNote = '保存前将再次确认';
    else if (APP.sim.offline) draftNote = dirty ? '仅保存在本地草稿' : '与站点源文件一致';
    else if (dirty && APP.draftPending) draftNote = '草稿写入本地中…';
    else if (dirty && draftTime) draftNote = '草稿已本地保存 ' + draftTime;
    else if (dirty) draftNote = '将自动保存本地草稿';
    else draftNote = '与站点源文件一致';
    return { key: key, label: label, title: title, draftNote: draftNote, dirty: dirty };
  }
  function ensureInitialSnapshot(siteId) {
    const site = APP.data[siteId];
    if (!isEditableSite(site)) return;
    if (!APP.snapshots[siteId]) APP.snapshots[siteId] = [];
    if (APP.snapshots[siteId].length) return;
    APP.snapshots[siteId].push({
      id: 'snap_' + siteId + '_init',
      time: Date.now() - 32 * 60 * 1000,
      reason: '初始版本（打开站点时的基线）',
      files: SFPE.allFiles(site),
      data: C(APP.savedBase[siteId])
    });
  }
  function addSnapshot(siteId, opt) {
    if (!APP.snapshots[siteId]) APP.snapshots[siteId] = [];
    const snap = {
      id: 'snap_' + siteId + '_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1000),
      time: opt.time || Date.now(),
      reason: opt.reason,
      files: opt.files || [],
      data: C(opt.data)
    };
    APP.snapshots[siteId].unshift(snap);
    while (APP.snapshots[siteId].length > 20) APP.snapshots[siteId].pop();
    return snap;
  }

  /* ==========================================================================
     撤销 / 重做（按站点保存编辑数据快照，不跨会话）
     ========================================================================== */
  function hist() {
    if (!APP.history[APP.siteId]) APP.history[APP.siteId] = { undo: [], redo: [] };
    return APP.history[APP.siteId];
  }
  function pushUndo(label) {
    if (!isEditableSite(currentSite())) return;
    const st = hist();
    st.undo.push({ label: label || '编辑', data: C(APP.data[APP.siteId]) });
    if (st.undo.length > 40) st.undo.shift();
    st.redo.length = 0;
    APP.undoCoalesce = null;
  }
  function pushUndoCoalesced(label) {
    const now = Date.now();
    const c = APP.undoCoalesce;
    if (c && c.label === label && c.siteId === APP.siteId && now - c.t < 900) { c.t = now; return; }
    pushUndo(label);
    APP.undoCoalesce = { label: label, siteId: APP.siteId, t: now };
  }
  function restoreSiteData(data, afterLabel) {
    APP.data[APP.siteId] = C(data);
    const page = currentPage();
    if (page && APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
    if (APP.ui.sourceMode) { initSourceDrafts(); }
    afterChange({ immediate: true, structural: true });
    if (afterLabel) announce(afterLabel);
  }
  function undo() {
    if (!isEditableSite(currentSite()) || APP.saving) return;
    if (APP.sim.readonly) { toast('只读模式下无法撤销编辑，请先接管编辑', { kind: 'warn' }); return; }
    const st = hist();
    if (!st.undo.length) { toast('没有可撤销的操作', { kind: 'info' }); return; }
    const entry = st.undo.pop();
    st.redo.push({ label: entry.label, data: C(APP.data[APP.siteId]) });
    APP.undoCoalesce = null;
    restoreSiteData(entry.data, '已撤销：' + entry.label);
    toast('已撤销：' + entry.label, { kind: 'info', duration: 2600 });
  }
  function redo() {
    if (!isEditableSite(currentSite()) || APP.saving) return;
    if (APP.sim.readonly) { toast('只读模式下无法重做编辑，请先接管编辑', { kind: 'warn' }); return; }
    const st = hist();
    if (!st.redo.length) { toast('没有可重做的操作', { kind: 'info' }); return; }
    const entry = st.redo.pop();
    st.undo.push({ label: entry.label, data: C(APP.data[APP.siteId]) });
    APP.undoCoalesce = null;
    restoreSiteData(entry.data, '已重做：' + entry.label);
    toast('已重做：' + entry.label, { kind: 'info', duration: 2600 });
  }

  /* ==========================================================================
     草稿（本地 mock：localStorage 保存，防抖约 1 秒写入）
     ========================================================================== */
  function draftKey(siteId) { return 'draft:' + siteId; }
  function loadStartupDrafts() {
    SFPE.SITE_ORDER.forEach(function (siteId) {
      const raw = storeGet(draftKey(siteId));
      if (!raw) return;
      try {
        const payload = JSON.parse(raw);
        if (!payload || !payload.data || !Array.isArray(payload.data.pages)) { storeRemove(draftKey(siteId)); return; }
        if (JSON.stringify(payload.data) === JSON.stringify(APP.savedBase[siteId])) { storeRemove(draftKey(siteId)); return; }
        APP.startupDraft[siteId] = payload;
      } catch (err) { storeRemove(draftKey(siteId)); }
    });
  }
  function currentPageIdForDraft(siteId) {
    if (APP.route.name === 'workspace' && APP.route.siteId === siteId) return APP.route.pageId;
    return null;
  }
  function writeDraft(siteId, opts) {
    opts = opts || {};
    if (APP.draftTimer) { window.clearTimeout(APP.draftTimer); APP.draftTimer = null; }
    const site = APP.data[siteId];
    if (!isEditableSite(site)) { APP.draftPending = false; return; }
    if (!isDirty(siteId)) {
      storeRemove(draftKey(siteId));
      APP.draftSavedAt[siteId] = null;
      APP.draftPending = false;
      updateStatusChipLive();
      return;
    }
    const payload = { savedAt: Date.now(), activePageId: currentPageIdForDraft(siteId) || (APP.startupDraft[siteId] && APP.startupDraft[siteId].activePageId) || null, data: C(site) };
    const ok = storeSet(draftKey(siteId), JSON.stringify(payload));
    APP.draftPending = false;
    if (ok) {
      APP.draftSavedAt[siteId] = payload.savedAt;
    } else {
      toast('浏览器本地存储不可用：草稿未能写入本地缓存（真实实现中会提示并保留在内存中）', { kind: 'warn' });
    }
    updateStatusChipLive();
  }
  function scheduleDraft() {
    if (!isEditableSite(currentSite())) return;
    APP.draftPending = true;
    if (APP.draftTimer) window.clearTimeout(APP.draftTimer);
    APP.draftTimer = window.setTimeout(function () { APP.draftTimer = null; writeDraft(APP.siteId); }, 1000);
    updateStatusChipLive();
  }
  function flushDraftIfPending() {
    if (APP.draftPending) writeDraft(APP.siteId);
  }
  function clearDraftForSite(siteId) {
    if (APP.draftTimer) { window.clearTimeout(APP.draftTimer); APP.draftTimer = null; }
    storeRemove(draftKey(siteId));
    APP.draftSavedAt[siteId] = null;
    APP.draftPending = false;
    delete APP.startupDraft[siteId];
  }
  function restoreDraft(siteId) {
    const draft = APP.startupDraft[siteId];
    if (!draft) { toast('没有可恢复的本地草稿', { kind: 'info' }); return; }
    pushUndo('恢复本地草稿');
    APP.data[siteId] = C(draft.data);
    delete APP.startupDraft[siteId];
    APP.draftSavedAt[siteId] = draft.savedAt;
    APP.history[siteId] = { undo: [], redo: [] };
    ensureInitialSnapshot(siteId);
    const site = APP.data[siteId];
    const targetPage = draft.activePageId && site.pages.some(function (p) { return p.id === draft.activePageId; }) ? draft.activePageId : (site.pages[0] && site.pages[0].id);
    toast('已恢复本地草稿（保存于 ' + fmtTime(draft.savedAt) + '）；尚未写入站点源文件', { kind: 'ok' });
    if (targetPage) location.hash = '#/editor/' + siteId + '/' + targetPage;
    else { renderView(); }
  }
  function doDiscardDraft(siteId) {
    delete APP.startupDraft[siteId];
    storeRemove(draftKey(siteId));
    if (APP.draftSavedAt[siteId]) APP.draftSavedAt[siteId] = null;
    toast('已丢弃该站点的本地草稿（站点源文件未受影响）', { kind: 'info' });
    renderView();
  }

  /* ==========================================================================
     保存 / 预览构建 / 部署 模拟
     ========================================================================== */
  function markPreviewStaleOnEdit() {
    const p = APP.preview;
    if (p.status === 'running' && p.siteId === APP.siteId) p.changedDuring = true;
    if (p.status === 'success' && p.siteId === APP.siteId) p.stale = true;
  }
  function afterChange(opts) {
    opts = opts || {};
    const dirtyNow = isEditableSite(currentSite()) && isDirty(APP.siteId);
    if (dirtyNow) {
      scheduleDraft();
    } else {
      if (APP.draftTimer) { window.clearTimeout(APP.draftTimer); APP.draftTimer = null; }
      APP.draftPending = false;
      if (APP.draftSavedAt[APP.siteId]) { storeRemove(draftKey(APP.siteId)); APP.draftSavedAt[APP.siteId] = null; }
    }
    markPreviewStaleOnEdit();
    if (!APP.ui.sourceMode) {
      if (opts.immediate) renderCanvasImmediate(); else scheduleCanvas();
    }
    if (APP.route.name === 'workspace') {
      renderToolbar();
      renderBanners();
      updateCanvasEmptyState();
      if (opts.structural) { renderLeftPanel(); renderInspector(); }
      updateHoverLabel();
    }
  }

  function performSave(options) {
    options = options || {};
    if (!currentPage() || APP.saving) return;
    const reasons = saveBlockReasons();
    if (reasons.length) { toast(reasons[0].text, { kind: 'warn' }); return; }
    const conflict = pageConflict();
    if (conflict) { openConflictDialog(); return; }
    const ext = externalForCurrentPage();
    if (ext && APP.conflictAcknowledged && !options.overwriteConfirmed) { openOverwriteConfirm(); return; }
    const overwritePending = !!ext && APP.conflictAcknowledged;
    if (!isDirty(APP.siteId) && !overwritePending) { toast('没有需要保存的修改', { kind: 'info' }); return; }
    if (APP.draftTimer) { window.clearTimeout(APP.draftTimer); APP.draftTimer = null; }
    APP.saving = true;
    renderToolbar();
    APP.ui.saveTimer = window.setTimeout(function () {
      APP.ui.saveTimer = null;
      APP.saving = false;
      const siteId = APP.siteId;
      const site = APP.data[siteId];
      const base = APP.savedBase[siteId];
      let files = SFPE.changedFiles(site, base);
      const ext2 = (APP.externalDisk && APP.externalDisk.siteId === siteId && APP.externalDisk.pageId === APP.route.pageId) ? APP.externalDisk : null;
      if (!files.length && ext2) files = [ext2.file];
      if (!files.length) { renderToolbar(); toast('没有需要保存的修改', { kind: 'info' }); return; }
      const preData = ext2 ? C(ext2.diskSite) : C(base);
      const reason = ext2 ? '保存前快照（覆盖外部修改前）' : '保存前快照';
      addSnapshot(siteId, { reason: reason, files: files, data: preData });
      APP.savedBase[siteId] = C(site);
      if (ext2) { APP.externalDisk = null; APP.conflictAcknowledged = false; }
      clearDraftForSite(siteId);
      APP.lastSave = { siteId: siteId, time: Date.now(), files: files };
      if (APP.route.name === 'workspace') {
        renderToolbar(); renderBanners(); renderInspector(); renderLeftPanel();
        if (!ext2) { /* unchanged canvas */ }
      }
      if (APP.pendingAfterSave) {
        const hash = APP.pendingAfterSave;
        APP.pendingAfterSave = null;
        closeDialog(true);
        toast('已保存到站点源文件，正在离开…', { kind: 'ok', duration: 3000 });
        location.hash = hash;
        return;
      }
      openDialog({ kind: 'saveSuccess', size: 'md', data: { files: files, time: Date.now(), overwritten: !!ext2 } });
    }, 650);
  }

  function openOverwriteConfirm() {
    openDialog({
      kind: 'conflictConfirm', size: 'md',
      onClose: function () { APP.conflictAcknowledged = false; renderBanners(); return true; }
    });
  }

  const PREVIEW_STEPS = [
    { key: 'isolate', label: '准备隔离构建副本', detail: '复制站点源文件与当前编辑状态到预览工作区，不改动站点源文件（T4）' },
    { key: 'deps', label: '检查隔离工作区依赖', detail: '在隔离工作区准备/复用依赖；不在站点目录安装，不写站点 node_modules 与 lockfile（T5-B）' },
    { key: 'build', label: '执行构建命令', detail: 'npm run build → astro build' },
    { key: 'verify', label: '校验产物与隔离性', detail: '检查 dist/index.html；确认站点源文件、node_modules 与 lockfile 未变化' }
  ];

  function previewStepsHtml(p, failedAll) {
    return PREVIEW_STEPS.map(function (s, i) {
      let cls;
      if (p.status === 'success' || failedAll === 'success') cls = 'is-done';
      else if (p.status === 'failed' || failedAll === 'failed') cls = i < p.currentStep ? 'is-done' : (i === p.currentStep ? 'is-failed' : 'is-pending');
      else cls = i < p.currentStep ? 'is-done' : (i === p.currentStep ? 'is-active' : 'is-pending');
      const icon = cls === 'is-done' ? ic('check') : cls === 'is-active' ? ic('spinner', 'spin') : cls === 'is-failed' ? ic('x') : '<span class="step-dot"></span>';
      return '<li class="build-step ' + cls + '"><span class="step-ic">' + icon + '</span><div class="step-text"><strong>' + e(s.label) + '</strong><span>' + e(s.detail) + '</span></div></li>';
    }).join('');
  }
  function updatePreviewDialogLive() {
    const p = APP.preview;
    if (!p || p.status !== 'running') return;
    if (!document.getElementById('pv-live')) return;
    const elapsed = ((Date.now() - p.startedAt) / 1000).toFixed(1);
    const el = document.getElementById('pv-elapsed');
    if (el) el.textContent = '已用时 ' + elapsed + ' 秒';
    const bar = document.getElementById('pv-progress-bar');
    if (bar) bar.style.width = p.progress + '%';
    const prog = document.getElementById('pv-progress');
    if (prog) prog.setAttribute('aria-valuenow', String(p.progress));
    const cur = document.getElementById('pv-current-step');
    if (cur) cur.textContent = PREVIEW_STEPS[p.currentStep].label;
    const steps = document.getElementById('pv-steps');
    if (steps) steps.innerHTML = previewStepsHtml(p);
    const log = document.getElementById('pv-log');
    if (log) {
      const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 28;
      log.textContent = p.logs.length ? p.logs.join('\n') : '等待构建输出…';
      if (stick) log.scrollTop = log.scrollHeight;
    }
  }

  function updatePreviewChipLive() {
    const p = APP.preview;
    if (!p || p.status !== 'running') return;
    const chip = document.querySelector('#ed-toolbar [data-fkey="pv-chip"]');
    if (chip) chip.innerHTML = ic('spinner', 'spin') + ' 构建中 ' + p.progress + '%';
  }
  function openPreviewDialog() {
    if (APP.preview.status === 'idle' || APP.preview.status === 'cancelled') { toast('还没有可查看的预览结果，请先点击「预览」', { kind: 'info' }); return; }
    openDialog({ kind: 'preview', size: 'xl' });
  }

  function startPreviewBuild() {
    const page = currentPage();
    if (!page) return;
    if (APP.preview.status === 'running') { openPreviewDialog(); return; }
    const reasons = previewBlockReasons();
    if (reasons.length) { toast(reasons[0].text, { kind: 'warn' }); return; }
    const site = currentSite();
    const doc = SFPE.renderPageDoc(site, page, 'preview');
    const fail = !!APP.sim.previewFail;
    APP.preview = Object.assign(emptyPreview(), {
      status: 'running', siteId: site.id, pageId: page.id, pageName: page.name, file: page.file,
      startedAt: Date.now(), doc: doc, failPlanned: fail, progress: 4, currentStep: 0,
      sourceDirtyAtStart: !!(APP.ui.sourceDraft && (APP.ui.sourceDraft.dirty.html || APP.ui.sourceDraft.dirty.css))
    });
    const p = APP.preview;
    openDialog({ kind: 'preview', size: 'xl' });
    const log = function (text) { p.logs.push('[' + fmtTime(Date.now()) + '] ' + text); };
    const total = fail ? 1800 : 2400;
    const plan = fail ? [
      { at: 300, fn: function () { p.currentStep = 0; log('准备隔离构建副本到 ~/.siteforge/page-editor/sites/' + p.siteId + '/preview/（不修改站点源文件）'); log('已复制 ' + SFPE.allFiles(site).length + ' 个可编辑文件与当前编辑状态'); } },
      { at: 700, fn: function () { p.currentStep = 1; log('检查隔离工作区依赖：不在站点目录执行安装，不写站点 node_modules/lockfile（T5-B）'); } },
      { at: 1100, fn: function () { log('缺少依赖：隔离工作区未找到可复用的 astro 包'); log('T5-B：预览缺依赖时直接报错并提示先回 SiteForge 构建，不会在站点目录安装'); } },
      { at: 1700, fn: function () {
        p.currentStep = 1;
        log("error  Cannot find package 'astro' in isolated workspace (" + p.file + ')');
        log('构建失败（阶段：检查隔离工作区依赖，模拟缺少依赖）');
        log('已丢弃隔离副本；站点源文件、node_modules 与 lockfile 均未变化；本地草稿保留');
        p.error = "Cannot find package 'astro'（模拟预览缺少依赖；T5-B：请先回 SiteForge 完成构建/依赖准备后重试）";
        finishPreview('failed');
      } }
    ] : [
      { at: 300, fn: function () { p.currentStep = 0; log('准备隔离构建副本到 ~/.siteforge/page-editor/sites/' + p.siteId + '/preview/（不修改站点源文件）'); log('已复制 ' + SFPE.allFiles(site).length + ' 个可编辑文件与当前编辑状态'); } },
      { at: 700, fn: function () { p.currentStep = 1; log('检查隔离工作区依赖：复用隔离工作区已有依赖（不在站点目录安装，不写站点 node_modules/lockfile）'); } },
      { at: 1050, fn: function () { p.currentStep = 2; log('$ npm run build'); } },
      { at: 1350, fn: function () { log('> astro build'); } },
      { at: 1850, fn: function () { log('[build] 6 page(s) built in 1.21s'); log('校验产物：dist/index.html 存在（48.2 KB）'); } },
      { at: 2300, fn: function () { log('确认站点源文件、node_modules 与 lockfile 未被修改（基线哈希一致）'); log('预览构建完成，已清理隔离状态并释放站点任务锁'); finishPreview('success'); } }
    ];
    plan.forEach(function (item) {
      p.timers.push(window.setTimeout(function () {
        if (APP.preview !== p || p.status !== 'running') return;
        item.fn();
        if (APP.preview === p && p.status === 'running' && APP.ui.dialog && APP.ui.dialog.kind === 'preview') updatePreviewDialogLive();
        else if (APP.preview === p && p.status === 'running') updatePreviewChipLive();
      }, item.at));
    });
    p.ticker = window.setInterval(function () {
      if (APP.preview !== p || p.status !== 'running') return;
      const elapsed = Date.now() - p.startedAt;
      p.progress = Math.min(96, Math.max(p.progress, Math.round(4 + (elapsed / total) * 92)));
      const dlgOpen = APP.ui.dialog && APP.ui.dialog.kind === 'preview';
      if (dlgOpen) updatePreviewDialogLive(); else updatePreviewChipLive();
    }, 200);
  }
  function finishPreview(status) {
    const p = APP.preview;
    if (!p || p.status !== 'running') return;
    (p.timers || []).forEach(function (t) { window.clearTimeout(t); });
    p.timers = [];
    if (p.ticker) { window.clearInterval(p.ticker); p.ticker = null; }
    p.status = status;
    p.resultAt = Date.now();
    p.duration = ((p.resultAt - p.startedAt) / 1000).toFixed(1);
    p.progress = 100;
    if (status === 'failed' && p.currentStep > 1) p.currentStep = 1;
    const dlgOpen = APP.ui.dialog && APP.ui.dialog.kind === 'preview';
    if (dlgOpen) { refreshDialog(); }
    else {
      if (APP.route.name === 'workspace') renderToolbar();
      toast(status === 'success' ? '预览构建成功：已基于 ' + fmtTime(p.startedAt) + ' 的编辑状态构建完成（模拟）' : '预览构建失败：草稿与源文件保持不变，可查看日志后重试', {
        kind: status === 'success' ? 'ok' : 'danger',
        action: { label: status === 'success' ? '打开预览' : '查看日志', onClick: function () { openPreviewDialog(); } }
      });
    }
  }
  function cancelPreviewBuild() {
    const p = APP.preview;
    if (!p || p.status !== 'running') return;
    (p.timers || []).forEach(function (t) { window.clearTimeout(t); });
    p.timers = [];
    if (p.ticker) { window.clearInterval(p.ticker); p.ticker = null; }
    p.status = 'cancelled';
    p.resultAt = Date.now();
    closeDialog();
    if (APP.route.name === 'workspace') renderToolbar();
    toast('已取消预览构建：隔离副本已丢弃，已释放任务锁；站点源文件未受影响', { kind: 'warn' });
  }
  function openPreviewNewTab() {
    const p = APP.preview;
    if (!p.doc) { toast('没有可打开的预览内容', { kind: 'warn' }); return; }
    try {
      const blob = new Blob([p.doc], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank', 'noopener');
      window.setTimeout(function () { try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ } }, 60000);
      if (!w) toast('浏览器阻止了新窗口：请允许本站点弹出窗口后重试', { kind: 'warn' });
      else toast('已在新标签页打开独立预览（MVP 打开方式，noopener；本地内容，无网络请求）', { kind: 'ok' });
    } catch (err) {
      toast('打开新窗口失败：' + (err && err.message ? err.message : '未知原因'), { kind: 'danger' });
    }
  }

  /* ---------- SiteForge 部署视图（模拟） ---------- */
  function clearDeployTimers() {
    (APP.deploy.timers || []).forEach(function (t) { window.clearTimeout(t); });
    APP.deploy.timers = [];
  }
  function startDeployBuild() {
    const d = APP.deploy;
    if (d.building) return;
    clearDeployTimers();
    d.building = true; d.built = false; d.deployed = false; d.deployedAt = 0; d.logs = []; d.step = 0;
    d.buildingStartedAt = Date.now();
    renderView();
    const log = function (t) { d.logs.push('[' + fmtTime(Date.now()) + '] ' + t); };
    const plan = [
      { at: 250, fn: function () { log('[SiteForge] 读取站点配置与磁盘上已保存的源文件（未保存草稿不参与构建）'); } },
      { at: 700, fn: function () { log('[SiteForge] $ npm run build'); } },
      { at: 1000, fn: function () { log('[SiteForge] > astro build'); } },
      { at: 1600, fn: function () { log('[SiteForge] 生成 6 个页面 → dist/'); } },
      { at: 2000, fn: function () {
        log('[SiteForge] 构建成功（模拟，用时 1.8 秒）');
        d.building = false; d.built = true; d.builtAt = Date.now(); d.builtDuration = 1.8;
        if (APP.route.name === 'deploy') renderView();
        toast('SiteForge 构建完成（模拟）：产物已生成到 dist/', { kind: 'ok' });
      } }
    ];
    plan.forEach(function (item) {
      d.timers.push(window.setTimeout(function () {
        if (!d.building) return;
        item.fn();
        if (APP.route.name === 'deploy' && d.building) rerenderDeployLogs();
      }, item.at));
    });
  }
  function startDeployDeploy() {
    const d = APP.deploy;
    if (d.deploying || !d.built) return;
    clearDeployTimers();
    d.deploying = true; d.deployed = false; d.step = 0;
    renderView();
    const log = function (t) { d.logs.push('[' + fmtTime(Date.now()) + '] ' + t); };
    const plan = [
      { at: 300, fn: function () { log('[SiteForge] 准备部署产物 dist/（GitHub Pages 路线，模拟）'); } },
      { at: 800, fn: function () { log('[SiteForge] 上传 6 个页面文件…'); } },
      { at: 1300, fn: function () { log('[SiteForge] 部署完成（模拟，未发起任何真实网络请求）'); } },
      { at: 1500, fn: function () {
        d.deploying = false; d.deployed = true; d.deployedAt = Date.now();
        if (APP.route.name === 'deploy') renderView();
        toast('SiteForge 部署完成（模拟）：页面已发布', { kind: 'ok' });
      } }
    ];
    plan.forEach(function (item) {
      d.timers.push(window.setTimeout(function () {
        if (!d.deploying) return;
        item.fn();
        if (APP.route.name === 'deploy' && d.deploying) rerenderDeployLogs();
      }, item.at));
    });
  }
  function rerenderDeployLogs() {
    const box = document.getElementById('deploy-log');
    if (box) {
      box.textContent = APP.deploy.logs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
    const label = document.getElementById('deploy-progress-label');
    if (label) label.textContent = APP.deploy.building ? '正在构建（模拟）…' : '正在部署（模拟）…';
  }

  /* ==========================================================================
     路由与外壳
     ========================================================================== */
  function parseRoute(hash) {
    const raw = String(hash != null ? hash : (location.hash || '')).replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean).map(function (p) { try { return decodeURIComponent(p); } catch (err) { return p; } });
    if (!parts.length) return { name: 'dashboard' };
    if (parts[0] === 'editor') {
      if (parts[1] && SFPE.SITE_ORDER.indexOf(parts[1]) >= 0) {
        if (parts[2]) return { name: 'workspace', siteId: parts[1], pageId: parts[2] };
        return { name: 'list', siteId: parts[1], pageId: null };
      }
      return { name: 'list', siteId: APP.siteId, pageId: null };
    }
    if (['dashboard', 'content', 'media', 'deploy', 'servers', 'settings'].indexOf(parts[0]) >= 0) return { name: parts[0] };
    return { name: 'dashboard' };
  }
  function routeMeta() {
    const r = APP.route;
    const site = currentSite();
    switch (r.name) {
      case 'dashboard': return { eyebrow: 'WORKSPACE', title: '工作台', sub: '' };
      case 'content': return { eyebrow: 'CONTENT', title: '内容', sub: 'SiteForge 文章编辑器（原型不展开）' };
      case 'media': return { eyebrow: 'MEDIA', title: '素材', sub: 'SiteForge 素材库（原型不展开）' };
      case 'deploy': return { eyebrow: 'DEPLOY', title: '部署', sub: '部署仍由 SiteForge 负责' };
      case 'servers': return { eyebrow: 'SERVERS', title: '服务器', sub: 'SiteForge 现有能力（原型不展开）' };
      case 'settings': return { eyebrow: 'SETTINGS', title: '连接与设置', sub: 'SiteForge 现有能力（原型不展开）' };
      case 'list': return { eyebrow: 'PAGE EDITOR', title: '页面编辑器', sub: site ? site.name : '' };
      case 'workspace': {
        return { eyebrow: 'PAGE EDITOR · 编辑工作区', title: '页面编辑器', sub: site ? site.name + ' · ' + (currentPage() ? currentPage().file : '') : '' };
      }
      default: return { eyebrow: 'WORKSPACE', title: '工作台', sub: '' };
    }
  }
  function requestGo(hash) {
    const target = parseRoute(hash);
    const cur = APP.route;
    if (cur.name === 'workspace' && !(target.name === 'workspace' && target.siteId === APP.siteId && target.pageId === cur.pageId)) {
      if (isEditableSite(currentSite()) && isDirty(APP.siteId)) {
        openDialog({ kind: 'leave', size: 'sm', data: { hash: hash } });
        return;
      }
    }
    flushDraftIfPending();
    if (location.hash === hash) { handleRouteChange(); return; }
    location.hash = hash;
  }
  function startListLoading(ms, opts) {
    opts = opts || {};
    if (APP.ui.listTimer) window.clearTimeout(APP.ui.listTimer);
    APP.ui.listLoading = true;
    if (APP.route.name === 'list') renderView();
    APP.ui.listTimer = window.setTimeout(function () {
      APP.ui.listTimer = null;
      APP.ui.listLoading = false;
      if (APP.route.name === 'list') {
        if (isEditableSite(currentSite())) ensureInitialSnapshot(APP.siteId);
        renderView();
        if (opts.toast) toast(opts.toast, { kind: 'ok' });
      }
    }, ms || 650);
  }
  function handleRouteChange() {
    flushDraftIfPending();
    const next = parseRoute();
    const prev = APP.route;
    const prevSite = APP.siteId;
    APP.route = next;
    if (next.siteId) {
      const changed = next.siteId !== prevSite;
      APP.siteId = next.siteId;
      if (changed) {
        APP.ui.selectedBlockId = null;
        APP.ui.sourceMode = false;
        APP.ui.sourceDraft = null;
        APP.ui.mergeContext = null;
        APP.ui.sourceNote = '';
        APP.ui.hoverBlockId = '';
        APP.ui.iframeReady = false;
        APP.undoCoalesce = null;
        const site = currentSite();
        if (next.name === 'list' || (next.name === 'workspace' && !isEditableSite(site))) startListLoading(650, {});
      }
    }
    if (next.name === 'workspace') {
      const site = currentSite();
      const page = site && isEditableSite(site) ? site.pages.find(function (p) { return p.id === next.pageId; }) : null;
      if (!site || !page) {
        APP.route = { name: 'list', siteId: APP.siteId, pageId: null };
        if (isEditableSite(site)) ensureInitialSnapshot(APP.siteId);
        if (next.siteId !== prevSite) startListLoading(650, {});
      } else {
        if (isEditableSite(site)) ensureInitialSnapshot(APP.siteId);
        APP.ui.selectedBlockId = null;
        APP.ui.hoverBlockId = '';
      }
    } else if (next.name === 'list') {
      if (isEditableSite(currentSite())) ensureInitialSnapshot(APP.siteId);
    }
    renderShell();
  }

  function renderShell() {
    const app = document.getElementById('app');
    if (!app) return;
    const isWs = APP.route.name === 'workspace';
    app.innerHTML = '<div class="app-shell' + (isWs ? ' is-workspace' : '') + '">' +
      '<button type="button" class="skip-link" data-act="skip.view">跳到主内容</button>' +
      '<aside class="sidebar" id="sidebar" aria-label="SiteForge 侧栏"></aside>' +
      '<div class="main-col">' +
      '<header class="topbar" id="topbar"></header>' +
      '<main class="view" id="view" tabindex="-1"></main>' +
      '</div></div>';
    renderSidebar();
    renderTopbar();
    renderView();
  }

  function renderSidebar() {
    const el = document.getElementById('sidebar');
    if (!el) return;
    const site = currentSite() || { name: '未选择站点', level: '—', levelName: '' };
    const active = APP.route.name === 'workspace' ? 'editor' : APP.route.name;
    const items = [
      { id: 'dashboard', icon: 'dashboard', label: '工作台', href: '#/dashboard' },
      { id: 'content', icon: 'pen', label: '内容', href: '#/content' },
      { id: 'media', icon: 'image', label: '素材', href: '#/media' },
      { id: 'editor', icon: 'layout', label: '页面编辑器', href: '#/editor/' + APP.siteId, badge: '新' },
      { id: 'deploy', icon: 'rocket', label: '部署', href: '#/deploy' },
      { id: 'servers', icon: 'server', label: '服务器', href: '#/servers' },
      { id: 'settings', icon: 'settings', label: '连接与设置', href: '#/settings' }
    ];
    const dark = currentTheme() === 'dark';
    el.innerHTML =
      '<button type="button" class="brand" data-act="nav" data-href="#/dashboard" aria-label="织站工坊 SiteForge · 返回工作台">' +
      '<span class="brand-mark" aria-hidden="true"><i></i><i></i></span>' +
      '<span class="brand-text"><span class="brand-name">织站工坊</span><span class="brand-sub">SITEFORGE</span></span>' +
      '</button>' +
      '<button type="button" class="site-switcher" data-act="site.open" aria-label="切换站点：当前 ' + e(site.name) + '" data-fkey="site-switcher">' +
      '<span class="site-switcher-ic">' + ic('folder') + '</span>' +
      '<span class="site-switcher-text"><span class="site-switcher-label">选择站点</span><strong>' + e(site.name) + '</strong><span class="site-switcher-sub">' + e(site.level + ' · ' + site.levelName) + '</span></span>' +
      '<span class="site-switcher-chev">' + ic('chevronDown') + '</span>' +
      '</button>' +
      '<div class="nav-label">工作区</div>' +
      '<nav class="nav" aria-label="主导航">' +
      items.map(function (it) {
        const isActive = active === it.id;
        return '<button type="button" class="nav-item' + (isActive ? ' is-active' : '') + '" data-act="nav" data-href="' + it.href + '"' + (isActive ? ' aria-current="page"' : '') + ' data-fkey="nav-' + it.id + '">' +
          ic(it.icon) + '<span class="nav-text">' + it.label + '</span>' +
          (it.badge ? '<span class="nav-badge">' + it.badge + '</span>' : '') +
          (it.id === 'editor' && APP.preview.status === 'running' ? '<span class="nav-dot" title="预览构建进行中"></span>' : '') +
          '</button>';
      }).join('') +
      '</nav>' +
      '<div class="sidebar-spacer"></div>' +
      '<div class="proto-note"><span class="proto-dot" aria-hidden="true"></span><div><strong>概念原型 · 非上线功能</strong><p>仅本地演示：不连接真实后端，不发网络请求，不改真实站点文件。</p></div></div>' +
      '<div class="sidebar-foot">' +
      '<button type="button" class="theme-toggle" data-act="theme.toggle" aria-label="切换深色/浅色主题" title="切换深浅色" data-fkey="theme-toggle">' + ic(dark ? 'sun' : 'moon') + '<span>' + (dark ? '浅色模式' : '深色模式') + '</span></button>' +
      '<span class="version">原型 v0.2</span>' +
      '</div>';
  }

  function renderTopbar() {
    const el = document.getElementById('topbar');
    if (!el) return;
    const meta = routeMeta();
    el.innerHTML =
      '<div class="topbar-left"><p class="eyebrow">' + e(meta.eyebrow) + '</p>' +
      '<div class="topbar-title-row"><h1 class="topbar-title">' + e(meta.title) + '</h1>' + (meta.sub ? '<span class="topbar-sub">' + e(meta.sub) + '</span>' : '') + '</div></div>' +
      '<div class="topbar-right">' +
      '<span class="proto-pill" title="本页面是概念原型，仅用于交互演示，不代表已上线功能">' + ic('spark') + ' 概念原型 · 非上线功能</span>' +
      '<button type="button" class="btn btn-sm" data-act="demo.open" data-fkey="topbar-demo">' + ic('sliders') + ' 场景模拟</button>' +
      '</div>';
  }

  function renderView() {
    const view = document.getElementById('view');
    if (!view) return;
    if (APP.ui.dialog) closeDialog(true);
    APP.ui.hoverBlockId = '';
    APP.ui.bannerSig = '';
    if (APP.route.name === 'workspace') {
      mountWorkspace();
      return;
    }
    view.classList.remove('view-workspace');
    let html = '';
    switch (APP.route.name) {
      case 'list': html = listPageHtml(); break;
      case 'dashboard': html = dashboardHtml(); break;
      case 'deploy': html = deployPageHtml(); break;
      case 'content': html = placeholderHtml('content'); break;
      case 'media': html = placeholderHtml('media'); break;
      case 'servers': html = placeholderHtml('servers'); break;
      case 'settings': html = placeholderHtml('settings'); break;
      default: html = dashboardHtml();
    }
    view.innerHTML = html;
    window.scrollTo(0, 0);
  }

  /* ==========================================================================
     通用小片段
     ========================================================================== */
  function levelChip(level, text) {
    return '<span class="level-chip level-' + e(level) + '">' + e(level) + ' · ' + e(text) + '</span>';
  }
  function protoBannerHtml() {
    return '<div class="proto-strip" role="note">' + ic('info') + '<span><strong>概念原型 · 非上线功能</strong>：以下界面与数据均为交互演示（本地假数据 + JavaScript 模拟），不连接真实后端、不发起网络请求、不修改任何真实站点文件。</span></div>';
  }
  function emptyStateHtml(icon, title, text, actionsHtml) {
    return '<div class="empty-state">' + ic(icon) + '<strong>' + e(title) + '</strong><p>' + e(text) + '</p>' + (actionsHtml ? '<div class="empty-actions">' + actionsHtml + '</div>' : '') + '</div>';
  }

  /* ==========================================================================
     工作台 / 部署 / 占位视图
     ========================================================================== */
  function dashboardHtml() {
    const site = currentSite();
    const counts = { pages: 0 };
    SFPE.SITE_ORDER.forEach(function (id) {
      const s = APP.data[id];
      if (s && s.pages) counts.pages += s.pages.length;
    });
    const saved = APP.lastSave;
    return '<div class="view-inner dash-page">' +
      protoBannerHtml() +
      '<section class="dash-hero card">' +
      '<div class="dash-hero-main">' +
      '<p class="eyebrow">SITEFORGE · 本地优先的建站工坊（原型示意）</p>' +
      '<h2>把想法织成站点，<br>再把它送上线。</h2>' +
      '<p class="lead">内容编辑、构建、SSH 服务器与 GitHub Pages 部署，在一个本地工作台里完成。现在多了一个新入口——<strong>页面编辑器</strong>：可视化地设计页面视觉层，保存后回到 SiteForge 构建与部署。</p>' +
      '<div class="hero-actions">' +
      '<button type="button" class="btn btn-primary" data-act="nav" data-href="#/editor/' + APP.siteId + '" data-fkey="dash-editor">' + ic('layout') + ' 打开页面编辑器</button>' +
      '<button type="button" class="btn" data-act="nav" data-href="#/deploy" data-fkey="dash-deploy">' + ic('rocket') + ' 去部署（由 SiteForge 负责）</button>' +
      '</div>' +
      '<div class="dash-stats"><div><strong>' + SFPE.SITE_ORDER.length + '</strong><span>已登记站点</span></div><div><strong>' + counts.pages + '</strong><span>可编辑 / 源码模式页面</span></div><div><strong>' + APP.templates.length + '</strong><span>模板（含已导入）</span></div><div><strong>' + (saved ? fmtTime(saved.time) : '—') + '</strong><span>最近一次页面保存</span></div></div>' +
      '</div>' +
      '<div class="dash-hero-art" aria-hidden="true"><span class="orb orb-a"></span><span class="orb orb-b"></span><span class="orb orb-c"></span></div>' +
      '</section>' +
      '<section class="dash-section">' +
      '<div class="section-head"><h2>选择站点</h2><span class="muted">页面编辑器一次只编辑一个活动站点；多站点数据各自独立保存</span></div>' +
      '<div class="site-grid">' + SFPE.SITE_ORDER.map(function (id) {
        const s = APP.data[id];
        const editable = isEditableSite(s);
        const sourceOnly = isSourceOnlySite(s);
        return '<article class="site-card card' + (id === APP.siteId ? ' is-current' : '') + '">' +
          '<div class="site-card-head"><span class="site-card-ic">' + ic(sourceOnly ? 'code' : (editable ? 'globe' : 'lock')) + '</span>' + levelChip(s.level, s.levelName) + '</div>' +
          '<h3>' + e(s.name) + '</h3><p class="muted">' + e(s.desc) + '</p>' +
          '<dl class="site-facts"><div><dt>框架</dt><dd>' + e(s.framework) + '</dd></div><div><dt>' + (sourceOnly ? '源码/CSS 页面' : editable ? '可编辑页面' : '编辑能力') + '</dt><dd>' + (editable ? s.pages.length + ' 个' + (sourceOnly ? '（无区块编辑）' : '') : '只读说明') + '</dd></div></dl>' +
          '<div class="site-card-foot"><button type="button" class="btn btn-sm ' + (editable ? 'btn-primary' : '') + '" data-act="nav" data-href="#/editor/' + id + '" data-fkey="dash-site-' + id + '">' + (editable ? (sourceOnly ? '打开源码/CSS 编辑' : '进入页面编辑器') : '查看支持说明') + ' ' + ic('chevronRight') + '</button></div>' +
          '</article>';
      }).join('') + '</div>' +
      '</section>' +
      '<section class="dash-section">' +
      '<div class="section-head"><h2>支持层级口径</h2><span class="muted">已确认（D4 / T2 / T3 / X5）：界面明示实际支持程度，不静默降级</span></div>' +
      '<div class="card support-levels">' +
      [
        ['L1', '模板 v2 完整', '新建内置 Astro 模板 v2 站点（sf-contract:1）：区块可视化编辑、模板应用、HTML/CSS 源码、整站主题变量、预览、保存与回滚。MVP 验收基准。'],
        ['L1-old', '旧模板降级', '旧版内置模板站点（无 sf-contract 标记；现有内置模板站点大概率属于此类）：仅源码（.astro 模板主体，frontmatter 只读）+ CSS + 预览 + 保存/回滚；不提供区块可视化与模板应用；「升级标记」列 P1。'],
        ['L2a', '其他 Astro（收窄）', '源码 + CSS/token + 预览 + 保存/回滚；区块可视化与模板应用需项目自带 sf-contract:1。'],
        ['L2b', '静态 HTML（收窄）', '仅源码 + CSS/主题 token（:root 变量）+ 预览 + 保存/回滚；启发式区块编辑与模板应用列 P1（X5）。'],
        ['L3', '仅识别 · 只读说明', 'Hexo / Hugo / VitePress / Docusaurus / Gatsby：MVP 不读取也不写入任何文件；主题 CSS/源码编辑列 P1 再评估（T3）。'],
        ['L4', '不支持', '组件驱动 SPA 等无法定位页面/样式源文件的项目：明确说明原因，不读写任何文件。']
      ].map(function (r) {
        return '<div class="support-level-row">' + levelChip(r[0], r[1]) + '<span>' + e(r[2]) + '</span></div>';
      }).join('') +
      '</div>' +
      '</section>' +
      '<section class="dash-section">' +
      '<div class="section-head"><h2>端到端路径</h2><span class="muted">页面编辑器只负责保存；正式构建与部署仍在 SiteForge</span></div>' +
      '<ol class="flow-list card">' +
      '<li><span class="flow-num">1</span><div><strong>选站点 → 打开页面</strong><p>在侧栏点击「页面编辑器」，选择站点与要设计的页面（单页或共享布局）。</p></div></li>' +
      '<li><span class="flow-num">2</span><div><strong>可视化编辑 + 真实构建预览</strong><p>L1 模板 v2 站点可换模板、调区块与整站主题（主题令牌仅整站生效）；预览基于当前编辑状态在隔离工作区真实构建（含未保存修改），MVP 以新标签页打开独立预览。</p></div></li>' +
      '<li><span class="flow-num">3</span><div><strong>保存到站点源文件</strong><p>保存前自动快照，可回滚；保存不会自动触发构建或部署。</p></div></li>' +
      '<li><span class="flow-num">4</span><div><strong>回到 SiteForge 构建与部署</strong><p>部署、服务器与 GitHub 全部由 SiteForge 负责；未保存草稿不会进入正式构建。</p><button type="button" class="btn btn-sm" data-act="nav" data-href="#/deploy" data-fkey="dash-flow-deploy">' + ic('rocket') + ' 查看部署视图（模拟）</button></div></li>' +
      '</ol>' +
      '</section>' +
      '</div>';
  }

  function placeholderHtml(key) {
    const map = {
      content: { icon: 'pen', title: '内容 · 文章编辑器', desc: '文章正文与 frontmatter 由 SiteForge 文章编辑器维护。页面编辑器独立于文章编辑器，不提供写作辅助，也不会改写文章内容或业务字段。', bullets: ['Markdown 写作与 frontmatter 编辑', '文章列表与标签管理', '发布状态'] },
      media: { icon: 'image', title: '素材 · 素材库', desc: '素材沿用 SiteForge 原有目录与路径（如 public/img 或站点设置中的 mediaDir）。页面编辑器不新建独立素材库，只引用这里的图片。', bullets: ['本地上传与路径管理', '站点素材目录', '页面编辑器通过原有素材路径选图'] },
      servers: { icon: 'server', title: '服务器', desc: 'SSH 服务器连接、密钥与部署目标由 SiteForge 管理；页面编辑器不接触服务器、SSH、GitHub 与密钥。', bullets: ['多服务器管理与连接测试', '服务器端自动备份', '部署目标配置'] },
      settings: { icon: 'settings', title: '连接与设置', desc: '站点、主题、GitHub 与全局设置由 SiteForge 管理；页面编辑器复用同一份配置与会话令牌。', bullets: ['站点与活动站点', 'GitHub 登录与仓库', '主题与界面偏好'] }
    };
    const m = map[key] || map.content;
    return '<div class="view-inner">' + protoBannerHtml() +
      '<section class="card placeholder-card">' +
      '<div class="placeholder-ic">' + ic(m.icon) + '</div>' +
      '<p class="eyebrow">SITEFORGE EXISTING AREA</p>' +
      '<h2>' + e(m.title) + '</h2>' +
      '<p class="lead">' + e(m.desc) + '</p>' +
      '<ul class="check-list">' + m.bullets.map(function (b) { return '<li>' + ic('check') + '<span>' + e(b) + '</span></li>'; }).join('') + '</ul>' +
      '<div class="placeholder-note">' + ic('info') + ' 此区域属于 SiteForge 现有功能范围，本概念原型不展开实现。</div>' +
      '<div class="hero-actions"><button type="button" class="btn btn-primary" data-act="nav" data-href="#/editor/' + APP.siteId + '" data-fkey="ph-editor">' + ic('layout') + ' 打开页面编辑器</button><button type="button" class="btn" data-act="nav" data-href="#/dashboard" data-fkey="ph-home">' + ic('home') + ' 返回工作台</button></div>' +
      '</section></div>';
  }

  function deployPageHtml() {
    const d = APP.deploy;
    const saved = APP.lastSave;
    const builtStale = d.built && saved && saved.time > d.builtAt;
    return '<div class="view-inner deploy-page">' + protoBannerHtml() +
      '<section class="card deploy-head">' +
      '<div><p class="eyebrow">DEPLOY · SITEFORGE 负责</p><h2>构建与部署由 SiteForge 负责</h2>' +
      '<p class="lead">页面编辑器只负责「保存到站点源文件」。这里演示保存之后回到 SiteForge 构建与部署的路径；构建与部署均为本地模拟，不发起任何真实网络请求。</p></div>' +
      '<div class="deploy-head-actions"><button type="button" class="btn" data-act="nav" data-href="#/editor/' + APP.siteId + '" data-fkey="dep-back">' + ic('chevronLeft') + ' 返回页面编辑器</button></div>' +
      '</section>' +
      '<div class="deploy-grid">' +
      '<section class="card deploy-card">' +
      '<div class="deploy-step">步骤 1</div><h3>' + ic('folder') + ' 当前磁盘内容</h3>' +
      (saved
        ? '<p class="deploy-saved">' + ic('check') + ' 检测到页面编辑器保存的改动（' + fmtTime(saved.time) + '）：</p><div class="file-chips">' + saved.files.map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join('') + '</div>'
        : '<p class="muted">尚未通过页面编辑器保存改动，磁盘内容为初始版本。可以先到页面编辑器修改并保存，再回来体验构建与部署。</p>') +
      '<p class="tiny">未保存的草稿不会进入本次构建；正式构建只读取磁盘上已保存的内容。</p>' +
      '</section>' +
      '<section class="card deploy-card">' +
      '<div class="deploy-step">步骤 2</div><h3>' + ic('zap') + ' 构建站点</h3>' +
      '<p class="muted">执行站点构建命令（模拟：npm run build → astro build），产物输出到 dist/。</p>' +
      (d.building
        ? '<div class="deploy-progress"><span class="spin">' + ic('spinner') + '</span><span id="deploy-progress-label">正在构建（模拟）…</span></div>'
        : d.built
          ? '<div class="deploy-result ok">' + ic('check') + '<div><strong>构建成功（模拟）</strong><span>用时 ' + d.builtDuration + ' 秒 · 产物 dist/index.html · ' + fmtTime(d.builtAt) + '</span></div></div>' + (builtStale ? '<p class="notice-soft warn">' + ic('alert') + ' 构建之后又有新的保存：产物可能已过期，建议重新构建。</p>' : '')
          : '<div class="deploy-result">' + ic('clock') + '<div><strong>尚未构建</strong><span>点击下方按钮模拟 SiteForge 构建</span></div></div>') +
      '<div class="deploy-actions"><button type="button" class="btn ' + (d.built ? '' : 'btn-primary') + '" data-act="deploy.build" data-fkey="deploy-build"' + (d.building ? ' disabled' : '') + '>' + ic('zap') + ' ' + (d.building ? '构建中…' : (d.built ? '重新构建（模拟）' : '构建站点（模拟）')) + '</button></div>' +
      '</section>' +
      '<section class="card deploy-card">' +
      '<div class="deploy-step">步骤 3</div><h3>' + ic('rocket') + ' 部署到 GitHub Pages</h3>' +
      '<p class="muted">三条部署路线（本地直连服务器 / GitHub Pages / Actions）由 SiteForge 负责；页面编辑器不提供部署入口。本原型以 GitHub Pages 路线作模拟演示。</p>' +
      (d.deployed
        ? '<div class="deploy-result ok">' + ic('check') + '<div><strong>部署完成（模拟）</strong><span>' + fmtTime(d.deployedAt) + ' · 未发起真实网络请求</span></div></div>'
        : d.deploying
          ? '<div class="deploy-progress"><span class="spin">' + ic('spinner') + '</span><span id="deploy-progress-label">正在部署（模拟）…</span></div>'
          : '<div class="deploy-result">' + ic('cloud') + '<div><strong>' + (d.built ? '已就绪，可部署' : '需要先完成构建') + '</strong><span>部署会读取 dist/ 中已生成的产物</span></div></div>') +
      '<div class="deploy-actions"><button type="button" class="btn ' + (d.built && !d.deployed ? 'btn-primary' : '') + '" data-act="deploy.deploy" data-fkey="deploy-go"' + (d.built && !d.deploying ? '' : ' disabled') + '>' + ic('rocket') + ' ' + (d.deploying ? '部署中…' : (d.deployed ? '重新部署（模拟）' : '部署到 GitHub Pages（模拟）')) + '</button>' + (d.built || d.deployed ? '<button type="button" class="btn btn-ghost btn-sm" data-act="deploy.reset" data-fkey="deploy-reset">重置演示</button>' : '') + '</div>' +
      '</section>' +
      '</div>' +
      '<section class="card deploy-log-card"><div class="section-head"><h3>' + ic('text') + ' 任务日志（模拟）</h3><span class="muted">对应 SiteForge 现有构建/部署任务日志入口</span></div><pre class="deploy-log" id="deploy-log" tabindex="0" aria-label="构建与部署日志">' + e(d.logs.length ? d.logs.join('\n') : '（还没有任务日志。点击「构建站点（模拟）」开始。）') + '</pre></section>' +
      '</div>';
  }

  /* ==========================================================================
     页面列表视图
     ========================================================================== */
  function draftBannerListHtml(site) {
    const draft = APP.startupDraft[site.id];
    if (!draft) return '';
    return '<div class="banner banner-info" role="status">' +
      '<span class="banner-ic">' + ic('history') + '</span>' +
      '<div class="banner-body"><strong>发现本地草稿（保存于 ' + fmtTime(draft.savedAt) + '，来自上一次编辑会话）</strong>' +
      '<p>草稿保存在浏览器本地，尚未写入站点源文件。恢复后会重新进入编辑；丢弃只会删除这份本地草稿，不影响站点文件。</p></div>' +
      '<div class="banner-actions"><button type="button" class="btn btn-sm" data-act="draft.discard" data-site="' + site.id + '" data-fkey="draft-discard">丢弃草稿</button>' +
      '<button type="button" class="btn btn-sm btn-primary" data-act="draft.restore" data-site="' + site.id + '" data-fkey="draft-restore">' + ic('history') + ' 恢复草稿</button></div></div>';
  }
  function listSkeletonHtml() {
    return '<div class="list-skeleton" role="status" aria-live="polite">' +
      '<div class="skel-title"><span class="spin">' + ic('spinner') + '</span> 正在识别站点结构与可编辑范围…</div>' +
      '<div class="skel-grid">' + [1, 2, 3].map(function () { return '<div class="skel-card"><span class="skel skel-title-line"></span><span class="skel skel-line"></span><span class="skel skel-line short"></span><span class="skel skel-btn"></span></div>'; }).join('') + '</div>' +
      '<p class="tiny">原型演示：真实实现中会读取站点类型、页面文件与可编辑范围（≤ 1 秒）。</p></div>';
  }
  function pageCardHtml(site, page, base, themeDirty) {
    const basePage = base.pages.find(function (p) { return p.id === page.id; });
    const pageDirty = isDirty(site.id) && (themeDirty || JSON.stringify(page) !== JSON.stringify(basePage));
    const ext = APP.externalDisk && APP.externalDisk.siteId === site.id && APP.externalDisk.pageId === page.id && !APP.conflictAcknowledged;
    const kind = page.kind === 'layout';
    const sourceOnly = isSourceOnlySite(site);
    return '<article class="page-card card' + (kind ? ' is-layout' : '') + '">' +
      '<div class="page-card-top"><span class="page-ic' + (kind ? ' is-layout' : '') + '">' + ic(kind ? 'layers' : 'file') + '</span>' +
      '<div class="page-card-title"><h3>' + e(page.name) + '</h3><code>' + e(page.file) + '</code></div>' +
      '<span class="chip' + (kind ? ' chip-warn' : '') + '">' + (kind ? '共享布局' : '单页') + '</span></div>' +
      '<p class="page-desc">' + e(page.desc) + '</p>' +
      '<div class="page-tags"><span class="chip">' + e(page.scope) + '</span>' +
      (sourceOnly ? '<span class="chip chip-warn">' + ic('code') + ' 仅源码/CSS</span>' : '') +
      (pageDirty ? '<span class="chip chip-warn">' + ic('pen') + ' 未保存修改</span>' : '') +
      (ext ? '<span class="chip chip-danger">' + ic('alert') + ' 外部修改待处理</span>' : '') +
      '</div>' +
      (kind ? '<p class="page-warn">' + ic('alert') + ' 修改此页面等于修改共享布局 Base.astro：会作用于全站所有文章页，请谨慎操作。</p>' : '') +
      '<div class="page-card-foot"><span class="muted small">' + (sourceOnly ? '源码/CSS 编辑（无区块可视化）' : page.blocks.length + ' 个区块') + '</span>' +
      '<div class="page-card-actions">' +
      (sourceOnly ? '' : '<button type="button" class="btn btn-sm" data-act="page.open" data-page="' + page.id + '" data-tab="templates" data-fkey="page-tpl-' + page.id + '" title="进入编辑并打开模板库">' + ic('grid') + ' 模板</button>') +
      '<button type="button" class="btn btn-primary btn-sm" data-act="page.open" data-page="' + page.id + '" data-fkey="page-open-' + page.id + '">' + ic(sourceOnly ? 'code' : 'pen') + ' ' + (sourceOnly ? '编辑源码/CSS' : '编辑页面') + '</button>' +
      '</div></div></article>';
  }
  function listPageHtml() {
    const site = currentSite();
    if (!site) return '<div class="view-inner">' + emptyStateHtml('alert', '未找到站点', '请先在 SiteForge 中创建或导入站点。', '') + '</div>';
    if (!isEditableSite(site)) return unsupportedPageHtml(site);
    const base = APP.savedBase[site.id];
    const themeDirty = JSON.stringify([site.tokens, site.customCss, site.templateId, site.brand]) !== JSON.stringify([base.tokens, base.customCss, base.templateId, base.brand]);
    const tpl = findTemplate(site.templateId);
    const ext = APP.externalDisk && APP.externalDisk.siteId === site.id && !APP.conflictAcknowledged ? APP.externalDisk : null;
    const sourceOnly = isSourceOnlySite(site);
    const legacy = !!site.legacyTemplate;
    const layoutCount = site.pages.filter(function (p) { return p.kind === 'layout'; }).length;
    return '<div class="view-inner list-page">' +
      protoBannerHtml() +
      '<section class="page-hero card">' +
      '<div class="page-hero-main">' +
      '<p class="eyebrow">PAGE EDITOR · ' + e((tpl ? tpl.name : site.templateId) + ' 主题') + (sourceOnly ? ' · ' + (legacy ? '旧模板站点 L1-old 降级' : 'L2b 静态 HTML') : ' · L1 模板 v2') + '</p>' +
      '<h2>' + (sourceOnly ? (legacy ? '旧模板站点：以源码与 CSS 编辑页面' : '静态 HTML 站点：以源码与 CSS 编辑页面') : '选择一个页面，开始设计它的样子') + '</h2>' +
      (sourceOnly
        ? '<p class="lead">当前站点按已确认口径' + (legacy ? '降级（L1-old / T2）' : '收窄（L2b / X5）') + '为<strong>源码 + CSS + 预览 + 保存/回滚</strong>，不提供区块可视化与模板应用；<strong>部署仍然由 SiteForge 负责</strong>。</p>'
        : '<p class="lead">页面编辑器独立于文章编辑器：只负责页面视觉层的编辑、真实构建预览与保存；<strong>部署仍然由 SiteForge 负责</strong>。主题令牌/主题模板仅整站生效（页面级主题覆盖不在 MVP）；「仅当前页面」应用模板只替换标记区块（不含 tokens/theme）。</p>') +
      '<div class="hero-actions">' +
      '<button type="button" class="btn" data-act="list.rescan" data-fkey="list-rescan">' + ic('refresh') + ' 重新扫描站点</button>' +
      '<button type="button" class="btn" data-act="editor.history" data-fkey="list-history">' + ic('history') + ' 版本历史</button>' +
      '<button type="button" class="btn btn-ghost" data-act="nav" data-href="#/dashboard" data-fkey="list-home">' + ic('home') + ' 返回工作台</button>' +
      '</div>' +
      '</div>' +
      '<div class="page-hero-side"><div class="site-mini">' +
      '<div class="site-mini-row"><span class="muted">站点</span><strong>' + e(site.name) + '</strong></div>' +
      '<div class="site-mini-row"><span class="muted">类型</span><span>' + e(site.framework) + '</span></div>' +
      '<div class="site-mini-row"><span class="muted">路径</span><code>' + e(site.path) + '</code></div>' +
      '<div class="site-mini-row"><span class="muted">编辑范围</span><span>' + (sourceOnly ? site.pages.length + ' 个页面 · 仅源码/CSS' : site.pages.length + ' 个可编辑页面 · ' + layoutCount + ' 个共享布局') + '</span></div>' +
      '<div class="site-mini-row"><span class="muted">当前主题</span><span>' + e(tpl ? tpl.name + ' · ' + tpl.en : site.templateId) + '</span></div>' +
      '</div></div>' +
      '</section>' +
      (APP.ui.listLoading ? listSkeletonHtml() : '') +
      draftBannerListHtml(site) +
      (sourceOnly ? '<div class="banner banner-warn" role="status"><span class="banner-ic">' + ic('lock') + '</span><div class="banner-body"><strong>' + (legacy ? '旧模板站点已降级（L1-old / T2）' : 'L2b 静态 HTML（X5 收窄）') + '</strong><p>' + e(sourceOnlyReason(site)) + '</p></div><div class="banner-actions"><button type="button" class="btn btn-sm" data-act="support.open" data-fkey="list-support">' + ic('shield') + ' 查看支持层级</button></div></div>' : '') +
      (ext ? '<div class="banner banner-warn" role="status"><span class="banner-ic">' + ic('alert') + '</span><div class="banner-body"><strong>「' + e(ext.pageName) + '」存在未处理的外部修改（' + e(ext.source) + ' · ' + fmtTime(ext.time) + '）</strong><p>进入该页面后再保存会被阻止，需先选择处理方式；不会静默覆盖磁盘内容。</p></div><div class="banner-actions"><button type="button" class="btn btn-sm btn-primary" data-act="page.open" data-page="' + ext.pageId + '" data-fkey="list-ext">去处理</button></div></div>' : '') +
      '<section class="support-card card">' +
      '<div class="support-main"><div class="support-head">' + levelChip(site.level, site.levelName) + '<h3>支持层级与视觉层边界</h3></div>' +
      '<p class="muted">' + e(site.levelDesc) + '</p>' +
      '<div class="scope-cols">' +
      (sourceOnly
        ? '<div class="scope-col"><h4>' + ic('check') + ' MVP 可编辑</h4><ul><li>' + (legacy ? '页面与布局源码主体：<code>src/pages/*.astro</code>、<code>src/layouts/Base.astro</code>（frontmatter 只读，UI 只读 + 服务端字节校验）' : '静态页面源码：<code>index.html</code>、<code>about.html</code>（页面主体片段）') + '</li><li>样式文件与主题变量：<code>' + e(site.cssFile) + '</code>（整站生效；<code>:root</code> token）</li><li>真实构建预览（隔离工作区，不写正式源文件与站点依赖）、保存、版本历史与回滚</li></ul></div>'
        : '<div class="scope-col"><h4>' + ic('check') + ' 可编辑（视觉层白名单）</h4><ul><li>页面与布局文件：<code>src/pages/*.astro</code>、<code>src/layouts/Base.astro</code></li><li>样式文件与整站主题变量：<code>' + e(site.cssFile) + '</code>（<code>sf-custom.css</code> 托管段；页面级主题覆盖不在 MVP）</li><li>视觉站点信息：标题、简介、页脚、导航（' + e(site.brandFile) + '）</li><li>模板包导入：仅接受 SiteForge v1 受限本地模板包（中性 HTML 区块 + tokens + 受限 CSS + manifest；无 JS/.astro/外链/站点资产）</li><li>图片沿用站点原有素材目录，不新建素材库</li></ul></div>') +
      '<div class="scope-col"><h4>' + ic('lock') + ' 只读保护（不会被改写）</h4><ul><li>文章 Markdown 正文与 frontmatter 业务字段（归文章编辑器）</li><li>构建 / 部署配置：<code>astro.config.mjs</code>、<code>package.json</code>、依赖与 lockfile</li><li>密钥与敏感文件：<code>.env*</code>、<code>secrets.json</code>、<code>.git/</code>、<code>node_modules/</code></li><li>构建产物 <code>dist/</code> 不属于源文件；模板不替换受保护/正文承载区块（B-05）</li></ul></div>' +
      '</div>' +
      '</div>' +
      '</section>' +
      '<section class="pages-section">' +
      '<div class="section-head"><h2>页面清单</h2><span class="muted">' + (sourceOnly ? site.pages.length + ' 个页面 · 仅源码/CSS（无区块可视化与模板应用）' : site.pages.length + ' 个可编辑页面 · 共享布局的修改会作用于全站') + '</span></div>' +
      '<div class="page-grid">' + site.pages.map(function (p) { return pageCardHtml(site, p, base, themeDirty); }).join('') + '</div>' +
      '</section>' +
      (sourceOnly
        ? '<section class="tpl-teaser card"><div><h3>' + ic('lock') + ' 模板应用：当前不可用</h3><p class="muted">' + (legacy ? '旧模板站点已降级（T2）：不提供区块可视化与模板应用；「升级标记」列 P1（升级前先快照）。' : 'L2b 不提供模板应用（X5）；模板应用需要模板 v2 或自带 sf-contract:1 的项目。') + '</p></div></section>'
        : '<section class="tpl-teaser card">' +
          '<div><h3>' + ic('grid') + ' 模板库</h3><p class="muted">内置 ' + SFPE.TEMPLATES.length + ' 套风格，已导入 ' + APP.templates.filter(function (t) { return t.tag === '已导入'; }).length + ' 套。外部模板只接受 <strong>SiteForge v1 受限本地模板包</strong>（中性 HTML 区块 + tokens + 受限 CSS + manifest；无 JS/.astro/外链/站点资产；不做 URL/市场抓取）。整站应用更新主题与所有页面；「仅当前页面」只替换标记区块、不改变主题令牌。应用前自动快照，可撤销/回滚。</p></div>' +
          '<div class="tpl-teaser-actions"><button type="button" class="btn" data-act="page.open" data-page="' + site.pages[0].id + '" data-tab="templates" data-fkey="teaser-tpl">' + ic('grid') + ' 打开模板库</button><button type="button" class="btn" data-act="import.open" data-fkey="teaser-import">' + ic('upload') + ' 导入外部模板</button></div>' +
          '</section>') +
      '</div>';
  }
  function unsupportedPageHtml(site) {
    const isL3 = site.level === 'L3';
    const bullets = isL3
      ? [
          '<li>' + ic('x') + '<span>项目类型：' + e(site.framework) + '；主题与布局差异大，MVP 不为其建立统一区块模型</span></li>',
          '<li>' + ic('shield') + '<span>仅识别与只读说明（T3）：编辑器不会读取或写入该项目的任何文件，也不会创建临时文件</span></li>',
          '<li>' + ic('check') + '<span>主题 CSS / 源码编辑列 P1 再评估；你仍可以在 SiteForge 中正常写文章、构建、部署与使用服务器功能</span></li>'
        ]
      : [
          '<li>' + ic('x') + '<span>项目类型：' + e(site.framework) + '，无法定位页面与样式源文件</span></li>',
          '<li>' + ic('shield') + '<span>编辑器不会读取或写入该项目的任何文件，也不会创建临时文件</span></li>',
          '<li>' + ic('check') + '<span>你仍可以在 SiteForge 中正常写文章、构建、部署与使用服务器功能</span></li>'
        ];
    return '<div class="view-inner">' + protoBannerHtml() +
      '<section class="card unsupported-card">' +
      '<div class="unsupported-ic">' + ic('lock') + '</div>' +
      '<p class="eyebrow">' + e(site.level) + ' · ' + e(site.levelName) + '</p>' +
      '<h2>' + (isL3 ? '「' + e(site.name) + '」为 L3 有限支持：仅识别与只读说明' : '无法对「' + e(site.name) + '」进行视觉编辑') + '</h2>' +
      '<p class="lead">' + e(site.levelDesc) + '</p>' +
      '<ul class="check-list">' +
      bullets.join('') +
      '</ul>' +
      '<div class="placeholder-note">' + ic('info') + ' 已确认口径（D4 / T2 / T3 / X5）：L1 模板 v2 完整 / L1-old 旧模板降级 / L2a 其他 Astro 源码与 CSS / L2b 静态 HTML 源码与 CSS / L3 仅识别与只读说明 / L4 不支持；界面明示实际支持程度，不静默降级。</div>' +
      '<div class="hero-actions"><button type="button" class="btn btn-primary" data-act="site.open" data-fkey="unsup-sites">' + ic('folder') + ' 切换到其他站点</button><button type="button" class="btn" data-act="support.open" data-fkey="unsup-support">查看支持层级</button><button type="button" class="btn btn-ghost" data-act="nav" data-href="#/dashboard" data-fkey="unsup-home">' + ic('home') + ' 返回工作台</button></div>' +
      '</section></div>';
  }

  /* ==========================================================================
     编辑工作区
     ========================================================================== */
  function blockTypeLabel(type) { const d = SFPE.BLOCK_TYPES[type]; return d ? d.name : type; }
  function blockIcon(type) { const d = SFPE.BLOCK_TYPES[type]; return d ? d.icon : 'layout'; }
  function statusIcon(key) {
    return { saved: 'check', dirty: 'pen', saving: 'spinner', offline: 'wifiOff', conflict: 'alert', readonly: 'lock' }[key] || 'info';
  }

  function workspaceSkeletonHtml() {
    return '<div class="editor" id="editor">' +
      '<div class="ed-toolbar" id="ed-toolbar"></div>' +
      '<div class="ed-banners" id="ed-banners" aria-live="polite"></div>' +
      '<div class="ed-body">' +
      '<aside class="ed-left" id="ed-left" aria-label="结构、区块与模板"></aside>' +
      '<section class="ed-center" aria-label="画布与源码">' +
      '<div class="canvas-bar" id="canvas-bar"></div>' +
      '<div class="canvas-wrap" id="canvas-wrap">' +
      '<div class="canvas-stage" id="canvas-stage">' +
      '<div class="device-frame" id="device-frame"><iframe id="canvas-iframe" class="canvas-iframe" title="编辑态画布（原型模拟：sandbox=allow-scripts + postMessage 桥；生产设计为同源无脚本 sandbox iframe，父页写 DOM）" sandbox="allow-scripts"></iframe></div>' +
      '<div class="canvas-empty" id="canvas-empty" hidden></div>' +
      '</div>' +
      '<div class="source-panel" id="source-panel" hidden></div>' +
      '</div>' +
      '</section>' +
      '<aside class="ed-right" id="ed-right" aria-label="属性、主题与站点"></aside>' +
      '</div></div>';
  }

  function mountWorkspace() {
    const site = currentSite();
    const page = currentPage();
    const view = document.getElementById('view');
    if (!view || !site || !page) return;
    if (APP.ui.pendingTab) { APP.ui.editorTab = APP.ui.pendingTab; APP.ui.pendingTab = null; }
    APP.ui.selectedBlockId = null;
    APP.ui.hoverBlockId = '';
    APP.ui.sourceMode = false;
    APP.ui.sourceDraft = null;
    APP.ui.mergeContext = null;
    APP.ui.sourceNote = '';
    APP.ui.sourceTab = 'html';
    APP.ui.iframeReady = false;
    APP.ui.iframe = null;
    APP.ui.canvasHeight = 620;
    APP.ui.pendingScroll = false;
    APP.ui.bannerSig = '';
    view.classList.add('view-workspace');
    view.innerHTML = workspaceSkeletonHtml();
    APP.ui.iframe = document.getElementById('canvas-iframe');
    if (isSourceOnlySite(site)) {
      /* L1-old / L2b：仅源码 + CSS 模式（无区块可视化、无模板应用） */
      APP.ui.sourceMode = true;
      APP.ui.sourceTab = 'html';
      initSourceDrafts();
      renderToolbar();
      renderBanners();
      renderLeftPanel();
      renderInspector();
      updateSourceVisibility();
      renderCanvasBar();
      window.scrollTo(0, 0);
      return;
    }
    renderToolbar();
    renderBanners();
    renderLeftPanel();
    renderInspector();
    renderCanvasBar();
    updateSourceVisibility();
    renderCanvasImmediate();
    updateCanvasFrame();
    window.scrollTo(0, 0);
  }

  function previewChipHtml() {
    const p = APP.preview;
    const page = currentPage();
    if (!page || !p.siteId || p.siteId !== APP.siteId || p.pageId !== page.id) return '';
    if (p.status === 'running') return '<button type="button" class="mini-chip tone-info" data-act="preview.open" data-fkey="pv-chip" title="预览构建进行中：点击查看进度；可后台运行并继续编辑">' + ic('spinner', 'spin') + ' 构建中 ' + p.progress + '%</button>';
    if (p.status === 'success' && p.stale) return '<button type="button" class="mini-chip tone-warn" data-act="editor.preview" data-fkey="pv-chip" title="构建之后又修改了内容：点击重新构建以查看最新效果">' + ic('refresh') + ' 预览已过期</button>';
    if (p.status === 'success') return '<button type="button" class="mini-chip tone-ok" data-act="preview.open" data-fkey="pv-chip" title="查看最近一次成功构建的独立预览（' + fmtTime(p.resultAt) + '）">' + ic('check') + ' 预览就绪 ' + fmtTime(p.resultAt) + '</button>';
    if (p.status === 'failed') return '<button type="button" class="mini-chip tone-danger" data-act="preview.open" data-fkey="pv-chip" title="预览构建失败：查看失败阶段、日志与重试">' + ic('alert') + ' 预览失败 · 查看</button>';
    if (p.status === 'cancelled') return '<span class="mini-chip tone-muted">' + ic('x') + ' 预览已取消</span>';
    return '';
  }

  function statusChipHtml(st) {
    return '<span class="status-chip st-' + st.key + '" role="status" title="' + e(st.title) + '"><span class="status-row">' + ic(statusIcon(st.key), st.key === 'saving' ? 'spin' : '') + '<span class="status-main">' + e(st.label) + '</span></span><span class="status-sub">' + e(st.draftNote) + '</span></span>';
  }
  function updateStatusChipLive() {
    if (APP.route.name !== 'workspace') return;
    const el = document.getElementById('ed-toolbar');
    if (!el) return;
    const old = el.querySelector('.status-chip');
    if (!old) return;
    const tmp = document.createElement('span');
    tmp.innerHTML = statusChipHtml(statusInfo());
    const next = tmp.firstElementChild;
    if (next && old.outerHTML !== next.outerHTML) {
      old.replaceWith(next);
    }
    // 同步刷新缓存，避免下一次 renderToolbar 因状态文案不同而重建按钮
    el.__sfpeHtml = null;
  }
  function renderToolbar() {
    const el = document.getElementById('ed-toolbar');
    if (!el) return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    const st = statusInfo();
    const reasonsSave = saveBlockReasons();
    const reasonsPreview = previewBlockReasons();
    const conflict = !!pageConflict();
    const h = APP.history[APP.siteId] || { undo: [], redo: [] };
    const undoLabel = h.undo.length ? h.undo[h.undo.length - 1].label : '';
    const redoLabel = h.redo.length ? h.redo[h.redo.length - 1].label : '';
    const overwritePending = hasPendingOverwrite();
    const saveBlocked = APP.saving || reasonsSave.length > 0 || conflict || (!st.dirty && !overwritePending);
    let saveTitle = '保存到站点源文件（Ctrl+S）';
    if (APP.saving) saveTitle = '正在保存：生成保存前快照并写入站点源文件…';
    else if (reasonsSave.length) saveTitle = reasonsSave[0].text;
    else if (conflict) saveTitle = '文件被外部修改：请先查看差异并处理冲突';
    else if (overwritePending) saveTitle = '将你的版本覆盖磁盘上的外部修改（需再次确认并生成快照）';
    else if (!st.dirty) saveTitle = '没有需要保存的修改';
    const previewBlocked = reasonsPreview.length > 0;
    const previewTitle = reasonsPreview.length ? reasonsPreview[0].text : '对当前编辑状态（含未保存修改）执行真实构建预览（模拟）';
    const sourceMode = APP.ui.sourceMode;
    const sourceOnly = isSourceOnlySite(site);
    const visualTitle = sourceOnly
      ? (site.legacyTemplate ? 'L1-old 旧模板站点已降级：MVP 不提供区块可视化（T2）' : 'L2b 静态 HTML：启发式区块编辑列 P1（X5），MVP 仅源码/CSS')
      : '可视化区块编辑';
    const p = APP.preview;
    const html = '<div class="tb-inner">' +
      '<div class="tb-left">' +
      '<button type="button" class="btn btn-ghost btn-sm tb-back" data-act="nav" data-href="#/editor/' + site.id + '" data-fkey="tb-back" title="返回页面列表">' + ic('chevronLeft') + ' 页面列表</button>' +
      '<div class="tb-title">' +
      '<div class="tb-title-top"><strong>' + e(page.name) + '</strong>' + (page.kind === 'layout' ? '<span class="chip chip-warn">' + ic('layers') + ' 共享布局 · 影响全站</span>' : '<span class="chip">单页</span>') + '</div>' +
      '<code class="file-chip" title="源文件">' + e(page.file) + '</code>' +
      '</div>' +
      '</div>' +
      '<div class="tb-mid"><div class="seg seg-sm" role="group" aria-label="编辑模式">' +
      '<button type="button" class="' + (!sourceMode ? 'is-active' : '') + '" aria-pressed="' + (!sourceMode) + '" data-act="editor.viewMode" data-mode="visual" data-fkey="vm-visual" title="' + e(visualTitle) + '"' + (sourceOnly ? ' disabled' : '') + '>' + ic('layout') + ' 可视化</button>' +
      '<button type="button" class="' + (sourceMode ? 'is-active' : '') + '" aria-pressed="' + sourceMode + '" data-act="editor.viewMode" data-mode="source" data-fkey="vm-source" title="HTML / CSS 源码编辑">' + ic('code') + ' 源码</button>' +
      '</div></div>' +
      '<div class="tb-right">' +
      statusChipHtml(st) +
      previewChipHtml() +
      '<div class="tb-group">' +
      '<button type="button" class="icon-btn" data-act="editor.undo" aria-label="撤销' + (undoLabel ? '：' + e(undoLabel) : '') + '（Ctrl+Z）" title="' + (undoLabel ? '撤销：' + e(undoLabel) : '没有可撤销的操作') + ' (Ctrl+Z)" data-fkey="tb-undo"' + (h.undo.length && !APP.saving ? '' : ' disabled') + '>' + ic('undo') + '</button>' +
      '<button type="button" class="icon-btn" data-act="editor.redo" aria-label="重做' + (redoLabel ? '：' + e(redoLabel) : '') + '（Ctrl+Shift+Z）" title="' + (redoLabel ? '重做：' + e(redoLabel) : '没有可重做的操作') + ' (Ctrl+Shift+Z)" data-fkey="tb-redo"' + (h.redo.length && !APP.saving ? '' : ' disabled') + '>' + ic('redo') + '</button>' +
      '</div>' +
      '<button type="button" class="btn btn-sm tb-preview' + (p.status === 'running' ? ' is-running' : '') + '" data-act="editor.preview" data-fkey="tb-preview" title="' + e(previewTitle) + '"' + (previewBlocked ? ' disabled' : '') + '>' + (p.status === 'running' ? ic('spinner', 'spin') + ' 构建中' : ic('play') + ' 预览') + '</button>' +
      '<button type="button" class="btn btn-primary btn-sm tb-save" data-act="editor.save" data-fkey="tb-save" title="' + e(saveTitle) + '"' + (saveBlocked ? ' disabled' : '') + '>' + (APP.saving ? ic('spinner', 'spin') + ' 保存中…' : ic('save') + ' 保存') + '</button>' +
      '<button type="button" class="icon-btn" data-act="editor.more" data-fkey="tb-more" aria-label="更多操作" title="更多操作" aria-haspopup="dialog">' + ic('more') + '</button>' +
      '</div>' +
      '</div>';
    rerenderRegion(el, html);
    const ro = APP.sim.readonly;
    const edEl = document.getElementById('editor');
    if (edEl) edEl.classList.toggle('is-readonly', ro);
    ['ed-left', 'ed-right'].forEach(function (id) {
      const n = document.getElementById(id);
      if (n) n.inert = ro;
    });
    const stageEl = document.getElementById('canvas-stage');
    if (stageEl) stageEl.inert = ro;
  }

  function renderBanners() {
    const el = document.getElementById('ed-banners');
    if (!el) return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) { el.innerHTML = ''; APP.ui.bannerSig = ''; return; }
    const items = [];
    if (isSourceOnlySite(site)) items.push({ key: 'source-only', tone: 'warn', icon: 'lock', title: (site.legacyTemplate ? '旧模板站点 · 源码/CSS 模式（L1-old 降级 / T2）' : 'L2b 静态 HTML · 源码/CSS 模式（X5）'), sub: sourceOnlyReason(site) + ' 主题令牌与样式仍为整站生效（无页面级主题覆盖，X1）。', actions: '<button type="button" class="btn btn-sm" data-act="support.open" data-fkey="bn-support">' + ic('shield') + ' 查看支持层级</button>' });
    if (APP.sim.offline) items.push({ key: 'offline', tone: 'warn', icon: 'wifiOff', title: '离线 · 仅本地草稿', sub: '编辑仍可继续，修改会自动保存到本地草稿；保存到站点、真实构建预览与模板导入已暂停。恢复连接后需要你确认再保存，不会自动覆盖磁盘。', actions: '<button type="button" class="btn btn-sm" data-act="sim.reconnect" data-fkey="bn-reconnect">' + ic('refresh') + ' 模拟重连</button>' });
    if (APP.sim.task) items.push({ key: 'task-' + APP.sim.task, tone: 'warn', icon: 'lock', title: '站点正在' + (APP.sim.task === 'build' ? '构建' : '部署') + '中 · SiteForge 任务锁占用', sub: '你仍可继续编辑并保存本地草稿；保存到站点与预览构建已暂停，任务完成后可重试。SiteForge 侧并发任务会按现有 409 机制提示。', actions: '<button type="button" class="btn btn-sm" data-act="sim.finishTask" data-fkey="bn-finish">模拟任务完成，解除锁</button>' });
    if (APP.sim.readonly) items.push({ key: 'readonly', tone: 'warn', icon: 'lock', title: '只读模式 · 另一个页面编辑器标签页正在编辑此站点', sub: '草稿仍保留在本地，编辑控件暂不可用。接管后原标签页会转为只读，它未保存的草稿也会保留。', actions: '<button type="button" class="btn btn-sm btn-primary" data-act="sim.takeover" data-fkey="bn-takeover">' + ic('lock') + ' 接管编辑</button>' });
    const ext = externalForCurrentPage();
    if (ext) {
      if (APP.conflictAcknowledged) items.push({ key: 'ext-ack', tone: 'info', icon: 'info', title: '外部修改已标记为手动合并', sub: '保存时会再次确认覆盖磁盘版本，并自动生成保存前快照（包含磁盘上的外部修改），保存后可回滚。', actions: '<button type="button" class="btn btn-sm" data-act="conflict.open" data-fkey="bn-conflict">查看差异</button>' });
      else items.push({ key: 'ext', tone: 'warn', icon: 'alert', title: '文件监听：' + ext.file + ' 被外部修改（' + ext.source + ' · ' + fmtTime(ext.time) + '）', sub: '保存前会再次比对基线，不会静默覆盖。请查看「我的修改 vs 磁盘最新」差异后再决定处理方式；草稿仍保留在本地。', actions: '<button type="button" class="btn btn-sm btn-primary" data-act="conflict.open" data-fkey="bn-conflict">' + ic('alert') + ' 查看差异并处理</button>' });
    }
    if (!items.length) { if (el.innerHTML !== '') el.innerHTML = ''; APP.ui.bannerSig = ''; return; }
    const sig = JSON.stringify(items.map(function (i) { return [i.key, i.title, i.tone]; }));
    if (sig === APP.ui.bannerSig) return;
    APP.ui.bannerSig = sig;
    rerenderRegion(el, items.map(function (i) {
      return '<div class="banner banner-' + i.tone + '" role="status"><span class="banner-ic">' + ic(i.icon) + '</span><div class="banner-body"><strong>' + e(i.title) + '</strong><p>' + e(i.sub) + '</p></div><div class="banner-actions">' + i.actions + '</div></div>';
    }).join(''));
  }

  /* ---------- 画布工具条与 iframe ---------- */
  function hoverLabelText() {
    const page = currentPage();
    if (!page) return '';
    const selected = page.blocks.find(function (b) { return b.id === APP.ui.selectedBlockId; });
    if (APP.ui.hoverBlockId) {
      const hov = page.blocks.find(function (b) { return b.id === APP.ui.hoverBlockId; });
      if (hov) return '悬停：' + hov.name;
    }
    if (selected) return '已选中：' + selected.name;
    return '编辑态画布 · 实时反馈（非真实构建）';
  }
  function updateHoverLabel() {
    const el = document.getElementById('hover-label');
    if (el) el.textContent = hoverLabelText();
  }
  function updateZoomReadout() {
    const zl = document.getElementById('zoom-readout');
    if (zl) zl.textContent = Math.round(APP.ui.zoom * 100) + '%';
  }
  function renderCanvasBar() {
    const el = document.getElementById('canvas-bar');
    if (!el) return;
    if (APP.ui.sourceMode) { if (el.innerHTML !== '') el.innerHTML = ''; return; }
    const dev = deviceInfo(APP.ui.device);
    const html = '<div class="cb-inner">' +
      '<div class="seg seg-sm" role="group" aria-label="设备宽度">' + DEVICES.map(function (d) {
        return '<button type="button" class="' + (d.id === APP.ui.device ? 'is-active' : '') + '" aria-pressed="' + (d.id === APP.ui.device) + '" title="' + e(d.aria) + '" data-act="editor.device" data-device="' + d.id + '" data-fkey="dev-' + d.id + '">' + ic(d.icon) + '<span>' + d.label + '</span></button>';
      }).join('') + '</div>' +
      '<span class="cb-size" title="画布逻辑宽度">' + dev.width + 'px</span>' +
      '<div class="seg seg-sm" role="group" aria-label="画布缩放">' + [['fit', '适应'], ['0.75', '75%'], ['1', '100%']].map(function (z) {
        return '<button type="button" class="' + (APP.ui.zoomMode === z[0] ? 'is-active' : '') + '" aria-pressed="' + (APP.ui.zoomMode === z[0]) + '" data-act="editor.zoom" data-mode="' + z[0] + '" data-fkey="zoom-' + z[0] + '">' + z[1] + '</button>';
      }).join('') + '</div>' +
      '<span class="zoom-readout" id="zoom-readout" title="当前缩放比例">' + Math.round(APP.ui.zoom * 100) + '%</span>' +
      '<span class="cb-spacer"></span>' +
      '<span class="cb-hint" id="hover-label" aria-live="off" title="画布机制（I-01）：生产设计为同源无脚本 sandbox iframe（Phase 0 已验证，父页写 DOM）；原型为离线模拟，使用 sandbox=allow-scripts + postMessage 桥">' + e(hoverLabelText()) + '</span>' +
      '</div>';
    rerenderRegion(el, html);
  }
  function updateCanvasFrame() {
    const stage = document.getElementById('canvas-stage');
    const frame = document.getElementById('device-frame');
    const iframe = APP.ui.iframe;
    if (!stage || !frame || !iframe || stage.hidden) return;
    const devW = deviceInfo(APP.ui.device).width;
    const avail = Math.max(240, stage.clientWidth - 44);
    let zoom;
    if (APP.ui.zoomMode === 'fit') zoom = Math.min(1, avail / devW);
    else if (APP.ui.zoomMode === '1') zoom = 1;
    else zoom = 0.75;
    zoom = Math.max(0.2, Math.round(zoom * 100) / 100);
    APP.ui.zoom = zoom;
    const h = APP.ui.canvasHeight || 620;
    frame.style.width = Math.round(devW * zoom) + 'px';
    frame.style.height = Math.round(h * zoom) + 'px';
    iframe.style.width = devW + 'px';
    iframe.style.height = h + 'px';
    iframe.style.transform = 'scale(' + zoom + ')';
    updateZoomReadout();
  }
  function setCanvasHeight(h) {
    APP.ui.canvasHeight = Math.max(240, Math.min(20000, Math.round(h || 620)));
    updateCanvasFrame();
  }
  function renderCanvasImmediate() {
    if (!APP.ui.iframe || APP.route.name !== 'workspace') return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    if (APP.ui.canvasTimer) { window.clearTimeout(APP.ui.canvasTimer); APP.ui.canvasTimer = null; }
    APP.ui.iframeReady = false;
    APP.ui.iframe.srcdoc = SFPE.renderPageDoc(site, page, 'canvas');
    updateCanvasEmptyState();
  }
  function scheduleCanvas() {
    if (!APP.ui.iframe || APP.ui.sourceMode) return;
    if (APP.ui.canvasTimer) window.clearTimeout(APP.ui.canvasTimer);
    APP.ui.canvasTimer = window.setTimeout(function () { APP.ui.canvasTimer = null; renderCanvasImmediate(); }, 110);
  }
  function sendSelection(scroll) {
    if (!APP.ui.iframe || !APP.ui.iframeReady) return;
    try {
      APP.ui.iframe.contentWindow.postMessage({ __sfpe: true, type: 'selection', selected: APP.ui.selectedBlockId || '', scroll: !!scroll }, '*');
    } catch (err) { /* ignore */ }
  }
  function scrollStageTo(top) {
    const stage = document.getElementById('canvas-stage');
    if (!stage) return;
    const y = Math.max(0, top * APP.ui.zoom - 90);
    try { stage.scrollTo({ top: y, behavior: 'smooth' }); } catch (err) { stage.scrollTop = y; }
  }
  function updateCanvasEmptyState() {
    const page = currentPage();
    const empty = document.getElementById('canvas-empty');
    const stage = document.getElementById('canvas-stage');
    if (!page || !empty || !stage) return;
    const visible = page.blocks.filter(function (b) { return !b.hidden; });
    if (!visible.length) {
      empty.hidden = false;
      empty.innerHTML = '<div class="empty-card">' + ic('layout', 'empty-big') + '<strong>' + (page.blocks.length ? '所有区块都已隐藏' : '这个页面还没有区块') + '</strong>' +
        '<p>' + (page.blocks.length ? '在左侧「结构」中重新显示区块，或从区块库添加新区块。' : '从左侧「区块」库添加区块，或在「模板」中应用一套风格开始。') + '</p>' +
        '<div class="empty-actions"><button type="button" class="btn btn-sm btn-primary" data-act="editor.tab" data-tab="blocks" data-fkey="empty-open-blocks">打开区块库</button><button type="button" class="btn btn-sm" data-act="editor.tab" data-tab="templates" data-fkey="empty-open-tpl">浏览模板</button></div></div>';
      stage.classList.add('is-empty');
    } else {
      empty.hidden = true;
      empty.innerHTML = '';
      stage.classList.remove('is-empty');
    }
  }
  function onCanvasMessage(ev) {
    const d = ev.data;
    if (!d || !d.__sfpe) return;
    if (!APP.ui.iframe || ev.source !== APP.ui.iframe.contentWindow) return;
    if (d.type === 'ready') {
      APP.ui.iframeReady = true;
      if (d.height) setCanvasHeight(d.height);
      sendSelection(!!APP.ui.pendingScroll);
      if (!APP.ui.pendingScroll) sendSelection(false);
    } else if (d.type === 'height') {
      setCanvasHeight(d.height);
    } else if (d.type === 'select') {
      selectBlock(d.id, { fromCanvas: true });
    } else if (d.type === 'hover') {
      APP.ui.hoverBlockId = d.id || '';
      updateHoverLabel();
    } else if (d.type === 'pos') {
      if (APP.ui.pendingScroll) { scrollStageTo(d.top || 0); APP.ui.pendingScroll = false; }
    }
  }
  function selectBlock(id, opts) {
    opts = opts || {};
    const page = currentPage();
    if (!page) return;
    if (id && !page.blocks.some(function (b) { return b.id === id; })) return;
    APP.ui.selectedBlockId = id || null;
    if (id && APP.ui.inspectorTab !== 'props') APP.ui.inspectorTab = 'props';
    if (!APP.ui.sourceMode) {
      if (opts.scroll) {
        APP.ui.pendingScroll = true;
        sendSelection(true);
      } else {
        APP.ui.pendingScroll = false;
        sendSelection(false);
      }
    }
    if (APP.ui.editorTab === 'structure') renderLeftPanel();
    renderInspector();
    updateHoverLabel();
  }

  /* ---------- 左侧面板：结构 / 区块 / 模板 ---------- */
  function structurePaneHtml(page) {
    const blocks = page.blocks;
    if (!blocks.length) {
      return '<div class="pane-head"><span>页面区块</span><span class="muted">0 个</span></div>' +
        '<div class="empty-state compact">' + ic('layout') + '<strong>还没有区块</strong><p>从「区块」库添加第一个区块，或打开「模板」应用一套风格。</p></div>';
    }
    const items = blocks.map(function (b, i) {
      const selected = b.id === APP.ui.selectedBlockId;
      return '<li class="tree-item' + (selected ? ' is-selected' : '') + (b.hidden ? ' is-hidden' : '') + '" data-tree-block="' + e(b.id) + '" draggable="true">' +
        '<span class="tree-grip" aria-hidden="true" title="拖动排序">' + ic('grip') + '</span>' +
        '<button type="button" class="tree-main" data-act="block.select" data-id="' + e(b.id) + '" aria-pressed="' + selected + '" aria-label="选中区块：' + e(b.name) + (b.hidden ? '（已隐藏）' : '') + '" data-fkey="tree-' + e(b.id) + '">' +
        '<span class="tree-ic">' + ic(blockIcon(b.type)) + '</span>' +
        '<span class="tree-text"><span class="tree-name">' + e(b.name) + '</span><span class="tree-meta">' + e(blockTypeLabel(b.type)) + ((SFPE.BLOCK_TYPES[b.type] && SFPE.BLOCK_TYPES[b.type].dynamic) ? ' · 动态' : '') + (b.hidden ? ' · 已隐藏' : '') + '</span></span>' +
        '</button>' +
        '<span class="tree-actions">' +
        '<button type="button" class="mini-btn" data-act="block.move" data-id="' + e(b.id) + '" data-dir="-1" aria-label="上移 ' + e(b.name) + '" title="上移"' + (i === 0 ? ' disabled' : '') + ' data-fkey="up-' + e(b.id) + '">' + ic('arrowUp') + '</button>' +
        '<button type="button" class="mini-btn" data-act="block.move" data-id="' + e(b.id) + '" data-dir="1" aria-label="下移 ' + e(b.name) + '" title="下移"' + (i === blocks.length - 1 ? ' disabled' : '') + ' data-fkey="down-' + e(b.id) + '">' + ic('arrowDown') + '</button>' +
        '<button type="button" class="mini-btn' + (b.hidden ? ' is-on' : '') + '" data-act="block.toggleHidden" data-id="' + e(b.id) + '" aria-label="' + (b.hidden ? '显示 ' : '隐藏 ') + e(b.name) + '" aria-pressed="' + b.hidden + '" title="' + (b.hidden ? '显示区块' : '隐藏区块') + '" data-fkey="hide-' + e(b.id) + '">' + ic(b.hidden ? 'eyeOff' : 'eye') + '</button>' +
        '<button type="button" class="mini-btn danger" data-act="block.delete" data-id="' + e(b.id) + '" aria-label="删除 ' + e(b.name) + '" title="删除区块" data-fkey="del-' + e(b.id) + '">' + ic('trash') + '</button>' +
        '</span></li>';
    }).join('');
    return '<div class="pane-head"><span>页面区块</span><span class="muted">' + blocks.length + ' 个 · 拖动或用 ↑↓ 排序</span></div>' +
      '<p class="pane-hint">点击选中区块；隐藏的区块不参与预览，但保留在源码与保存结果中（<code>hidden</code>，托管规则以 <code>!important</code> 保证生效，B-03）。拖拽可排序，按钮是键盘可用的替代方式。动态内容区块的调序/复制/删除/显隐以模板 v2 契约为准（I-03），原型以示意图呈现。</p>' +
      '<ol class="tree" id="block-tree" aria-label="页面区块列表">' + items + '</ol>';
  }
  function blocksPaneHtml() {
    const cards = SFPE.BLOCK_LIBRARY_ORDER.map(function (type) {
      const d = SFPE.BLOCK_TYPES[type];
      return '<article class="lib-card">' +
        '<span class="lib-ic">' + ic(d.icon) + '</span>' +
        '<div class="lib-text"><div class="lib-title"><strong>' + e(d.name) + '</strong><span class="chip">' + e(d.group) + '</span></div><p>' + e(d.desc) + '</p></div>' +
        '<button type="button" class="btn btn-sm" data-act="block.add" data-type="' + type + '" data-fkey="add-' + type + '" aria-label="添加区块：' + e(d.name) + '">' + ic('plus') + ' 添加</button>' +
        '</article>';
    }).join('');
    return '<div class="pane-head"><span>区块库</span><span class="muted">' + SFPE.BLOCK_LIBRARY_ORDER.length + ' 种区块</span></div>' +
      '<p class="pane-hint">新块会插入到当前选中区块之后；未选中时插入到页脚之前。添加后可撤销（Ctrl+Z）。</p>' +
      '<div class="lib-list">' + cards + '</div>' +
      '<div class="pane-foot">' + ic('info') + ' 区块是编辑器的抽象模型：保存时映射回页面文件中的视觉层片段（原型以 data-block-* 属性示意 data-sf-block* 标记契约）；区块样式按页面作用域写入，不串页（B-01）。</div>';
  }
  function templateThumbHtml(t) {
    const k = t.tokens;
    return '<div class="tpl-thumb" style="background:' + k.bg + '" aria-hidden="true">' +
      '<div class="tt-bar"><span class="tt-dot" style="background:' + k.accent + '"></span><i style="background:' + k.ink + ';opacity:.8"></i><i style="background:' + k.muted + ';opacity:.55"></i><i style="background:' + k.muted + ';opacity:.55"></i></div>' +
      '<div class="tt-hero"><b style="background:' + k.ink + '"></b><b style="background:' + k.accent + ';width:68%"></b><i style="background:' + k.muted + ';opacity:.6"></i></div>' +
      '<div class="tt-cards">' + [1, 2, 3].map(function (n) {
        return '<span style="background:' + k.card + ';border-color:' + k.line + '"><em style="background:' + (n === 2 ? k.accent2 : k.accent) + '"></em><i style="background:' + k.ink + ';opacity:.5"></i><i style="background:' + k.muted + ';opacity:.45"></i></span>';
      }).join('') + '</div>' +
      '<div class="tt-foot"><i style="background:' + k.muted + ';opacity:.5"></i><i style="background:' + k.muted + ';opacity:.5"></i></div>' +
      '</div>';
  }
  function templateCardHtml(t, site, page) {
    const current = SFPE.effectiveTemplateId(site, page) === t.id;
    const removable = t.tag === '已导入' || t.tag === '我的';
    const tagClass = t.tag === '已导入' ? 'chip-ok' : t.tag === '我的' ? 'chip-info' : '';
    return '<article class="tpl-card' + (current ? ' is-current' : '') + '">' +
      templateThumbHtml(t) +
      '<div class="tpl-info">' +
      '<div class="tpl-name-row"><strong>' + e(t.name) + '</strong><span class="chip ' + tagClass + '">' + e(t.tag) + '</span>' + (current ? '<span class="chip chip-ok">' + ic('check') + ' 当前</span>' : '') + '</div>' +
      '<p class="tpl-en">' + e(t.en || '') + (t.mood ? ' · ' + e(t.mood) : '') + '</p>' +
      '<p class="tpl-desc">' + e(t.desc) + '</p>' +
      (t.source ? '<p class="tpl-src">' + ic('file') + ' ' + e(t.source) + (t.version ? ' · v' + e(t.version) : '') + (t.license ? ' · ' + e(t.license) : '') + '</p>' : '') +
      '<div class="tpl-actions">' +
      '<button type="button" class="btn btn-sm" data-act="template.preview" data-id="' + e(t.id) + '" data-fkey="tpl-p-' + e(t.id) + '" aria-label="预览模板：' + e(t.name) + '">' + ic('eye') + ' 预览</button>' +
      '<button type="button" class="btn btn-sm btn-primary" data-act="template.apply" data-id="' + e(t.id) + '" data-fkey="tpl-a-' + e(t.id) + '" aria-label="应用模板：' + e(t.name) + '">' + ic('spark') + ' 应用</button>' +
      (removable ? '<button type="button" class="icon-btn danger" data-act="template.delete" data-id="' + e(t.id) + '" data-fkey="tpl-d-' + e(t.id) + '" aria-label="删除已导入模板：' + e(t.name) + '" title="删除模板（不影响已保存的站点文件）">' + ic('trash') + '</button>' : '') +
      '</div></div></article>';
  }
  function templatesPaneHtml(site, page) {
    const filter = APP.ui.tplFilter || 'all';
    const filters = [['all', '全部'], ['builtin', '内置'], ['imported', '已导入'], ['mine', '我的']];
    const list = APP.templates.filter(function (t) {
      if (filter === 'builtin') return t.tag === '内置';
      if (filter === 'imported') return t.tag === '已导入';
      if (filter === 'mine') return t.tag === '我的';
      return true;
    });
    let body = '';
    if (!list.length) {
      body = '<div class="empty-state compact">' + ic('grid') + '<strong>' + (filter === 'mine' ? '还没有「我的模板」' : '还没有导入的模板') + '</strong>' +
        '<p>' + (filter === 'mine' ? 'P1 示意：在页面中调出满意的风格后，可通过右上角「更多」→「另存为我的模板」保存到这里。' : '导入 SiteForge v1 受限本地模板包（.zip 或文件夹）后，可以像内置模板一样预览、应用与回滚。模板包格式与安全/版权说明见导入向导。') + '</p>' +
        '<div class="empty-actions"><button type="button" class="btn btn-sm btn-primary" data-act="import.open" data-fkey="tpl-empty-import">' + ic('upload') + ' 导入外部模板</button></div></div>';
    } else {
      body = '<div class="tpl-list">' + list.map(function (t) { return templateCardHtml(t, site, page); }).join('') + '</div>';
    }
    return '<div class="pane-head"><span>模板库</span><span class="muted">' + APP.templates.length + ' 套可用</span></div>' +
      '<div class="filter-row" role="group" aria-label="筛选模板">' + filters.map(function (f) {
        return '<button type="button" class="filter-btn' + (filter === f[0] ? ' is-active' : '') + '" aria-pressed="' + (filter === f[0]) + '" data-act="tpl.filter" data-filter="' + f[0] + '" data-fkey="tplf-' + f[0] + '">' + f[1] + '</button>';
      }).join('') + '</div>' +
      '<p class="pane-hint">应用模板前会展示将改写的文件清单并自动生成快照；应用后可一键撤销或在「版本历史」中回滚。整站应用会更新主题令牌、模板样式与所有页面的标记区块；「仅当前页面」只替换标记区块（不含 tokens/theme）。模板只作用于视觉层，不替换受保护/正文承载区块。模板库筛选/删除/「另存为我的模板」为需求 P1 的示意。</p>' +
      body +
      '<div class="tpl-foot"><button type="button" class="btn btn-sm btn-block" data-act="import.open" data-fkey="tpl-import">' + ic('upload') + ' 导入外部模板</button><p class="tiny">只导入你信任并有使用权的模板包；不支持的格式与风险内容会在预检阶段被拒绝，站点文件零改动。</p></div>';
  }
  function renderLeftPanel() {
    const el = document.getElementById('ed-left');
    if (!el) return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    if (isSourceOnlySite(site)) {
      const legacy = !!site.legacyTemplate;
      const html = '<div class="pane-head"><span>编辑范围</span><span class="muted">' + e(site.level) + '</span></div>' +
        '<div class="notice-soft warn">' + ic('lock') + '<span>' + e(sourceOnlyReason(site)) + '</span></div>' +
        '<section class="insp-section"><h3 class="insp-h">' + ic('check') + ' MVP 可编辑</h3><ul class="readonly-list">' +
        '<li>' + (legacy ? '页面/布局源码主体（<code>.astro</code>，frontmatter 只读）' : '静态页面源码（<code>.html</code>）') + '</li>' +
        '<li>样式 CSS 与整站主题变量（<code>' + e(site.cssFile) + '</code>，整站生效）</li>' +
        '<li>真实构建预览、保存与回滚</li></ul></section>' +
        '<section class="insp-section"><h3 class="insp-h">' + ic('x') + ' 当前不提供</h3><ul class="readonly-list">' +
        '<li>区块可视化编辑与区块库</li>' +
        '<li>模板应用与外部模板导入' + (legacy ? '（升级标记列 P1）' : '（P1）') + '</li>' +
        '<li>页面级主题覆盖（MVP 整体不提供，X1）</li></ul></section>' +
        '<div class="pane-foot">' + ic('info') + ' 当前页面：<code>' + e(page.file) + '</code>；在中间源码面板编辑后点击「应用源码」，再「预览 / 保存」。' + (page.kind === 'layout' ? ' 这是共享布局，修改会影响全站文章页。' : '') + '</div>';
      rerenderRegion(el, '<div class="ed-left-body" id="ed-left-body">' + html + '</div>');
      return;
    }
    const tab = APP.ui.editorTab;
    const tabs = [
      { id: 'structure', label: '结构', icon: 'layers', count: page.blocks.length },
      { id: 'blocks', label: '区块', icon: 'plus' },
      { id: 'templates', label: '模板', icon: 'grid', count: APP.templates.length }
    ];
    let body = '';
    if (tab === 'structure') body = structurePaneHtml(page);
    else if (tab === 'blocks') body = blocksPaneHtml();
    else body = templatesPaneHtml(site, page);
    const html = '<div class="ed-tabs" role="tablist" aria-label="左侧面板">' + tabs.map(function (t) {
      return '<button type="button" role="tab" id="ltab-' + t.id + '" class="ed-tab' + (tab === t.id ? ' is-active' : '') + '" aria-selected="' + (tab === t.id) + '" aria-controls="ed-left-body" data-act="editor.tab" data-tab="' + t.id + '" data-fkey="ltab-' + t.id + '">' + ic(t.icon) + '<span>' + t.label + '</span>' + (t.count != null ? '<span class="tab-count">' + t.count + '</span>' : '') + '</button>';
    }).join('') + '</div>' +
      '<div class="ed-left-body" id="ed-left-body" role="tabpanel" aria-labelledby="ltab-' + tab + '">' + body + '</div>';
    rerenderRegion(el, html);
  }

  /* ---------- 右侧属性面板 ---------- */
  function toPickerHex(value, tokens) {
    let v = value;
    if (v === 'transparent' || !v) v = tokens.bg;
    const m = /^var\((--p-[a-z0-9-]+)\)$/.exec(String(v).trim());
    if (m) {
      const map = { '--p-bg': tokens.bg, '--p-surface': tokens.surface, '--p-ink': tokens.ink, '--p-muted': tokens.muted, '--p-accent': tokens.accent, '--p-accent-2': tokens.accent2, '--p-line': tokens.line, '--p-card': tokens.card, '--p-on-accent': tokens.onAccent };
      v = map[m[1]] || tokens.ink;
    }
    if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
    if (/^#[0-9a-fA-F]{3}$/.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    return '#ffffff';
  }
  function resolveSwatch(value, tokens) {
    if (!value || value === 'transparent') return 'transparent';
    const m = /^var\((--p-[a-z0-9-]+)\)$/.exec(String(value).trim());
    if (m) {
      const map = { '--p-bg': tokens.bg, '--p-surface': tokens.surface, '--p-ink': tokens.ink, '--p-muted': tokens.muted, '--p-accent': tokens.accent, '--p-accent-2': tokens.accent2, '--p-line': tokens.line, '--p-card': tokens.card, '--p-on-accent': tokens.onAccent };
      return map[m[1]] || tokens.ink;
    }
    return value;
  }
  function rangeField(opt) {
    const id = 'rng-' + opt.key.replace(/[^a-zA-Z0-9]/g, '-');
    return '<div class="field"><div class="field-head"><label for="' + id + '">' + e(opt.label) + '</label><output for="' + id + '" data-out="' + e(opt.key) + '">' + opt.value + e(opt.unit || '') + '</output></div>' +
      '<input type="range" id="' + id + '" min="' + opt.min + '" max="' + opt.max + '" step="' + opt.step + '" value="' + opt.value + '" data-bind="' + e(opt.bind) + '" data-out-key="' + e(opt.key) + '" data-unit="' + e(opt.unit || '') + '">' +
      (opt.hint ? '<p class="field-hint">' + e(opt.hint) + '</p>' : '') + '</div>';
  }
  function segField(opt) {
    return '<div class="field"><span class="field-label">' + e(opt.label) + '</span><div class="seg seg-full" role="group" aria-label="' + e(opt.label) + '">' +
      opt.options.map(function (o) {
        const active = opt.current === o.value;
        return '<button type="button" class="' + (active ? 'is-active' : '') + '" aria-pressed="' + active + '" data-act="' + opt.act + '" data-key="' + e(opt.key) + '" data-value="' + e(o.value) + '" data-fkey="seg-' + e(opt.key + '-' + o.value) + '">' + e(o.label) + '</button>';
      }).join('') + '</div></div>';
  }
  function swatchField(opt) {
    const tokens = opt.tokens;
    const sw = opt.options.map(function (o) {
      const active = opt.current === o.value;
      const bg = o.value === 'transparent' ? '' : resolveSwatch(o.value, tokens);
      return '<button type="button" class="swatch-btn' + (active ? ' is-active' : '') + (o.value === 'transparent' ? ' is-transparent' : '') + '" style="--sw:' + bg + '" data-act="block.setStyle" data-key="' + e(opt.key) + '" data-value="' + e(o.value) + '" aria-pressed="' + active + '" aria-label="' + e(opt.label) + '：' + e(o.label) + '" title="' + e(o.label) + '" data-fkey="sw-' + e(opt.key + '-' + (o.value || 'inherit')) + '"><span class="swatch"></span><span>' + e(o.label) + '</span></button>';
    }).join('');
    const hexVal = toPickerHex(opt.current || (opt.key === 'color' ? 'var(--p-ink)' : 'var(--p-bg)'), tokens);
    const currentText = opt.current ? opt.current : '继承';
    return '<div class="field"><span class="field-label">' + e(opt.label) + '</span><div class="swatches">' + sw + '</div>' +
      '<div class="color-row"><label class="color-pick"><input type="color" value="' + hexVal + '" data-bind="' + e(opt.bind) + '" aria-label="' + e(opt.label) + '：自定义颜色"><span>自定义</span></label><code class="hex" data-hex-for="' + e(opt.bind) + '">' + e(currentText) + '</code></div></div>';
  }
  function pageFactsHtml(site, page) {
    return '<section class="page-facts">' +
      '<div class="fact-row"><span class="muted">站点</span><strong>' + e(site.name) + '</strong></div>' +
      '<div class="fact-row"><span class="muted">页面</span><span>' + e(page.name) + ' · ' + e(page.file) + '</span></div>' +
      '<div class="fact-row"><span class="muted">影响范围</span><span>' + e(page.scope) + '</span></div>' +
      '<div class="fact-row"><span class="muted">说明</span><span>' + e(page.desc) + '</span></div>' +
      '<div class="fact-row"><span class="muted">支持层级</span><span>' + e(site.level + ' · ' + site.levelName) + '</span></div>' +
      '</section>';
  }
  function propsPaneHtml(site, page) {
    const block = selectedBlock();
    if (!block) {
      return '<div class="empty-state compact">' + ic('cursor') + '<strong>选择一个区块</strong><p>在画布或左侧「结构」中点击区块，即可在这里调整内容、布局、间距、颜色、字体、背景图与显隐。</p>' +
        '<div class="empty-actions"><button type="button" class="btn btn-sm" data-act="editor.tab" data-tab="blocks" data-fkey="empty-open-blocks2">' + ic('plus') + ' 打开区块库</button><button type="button" class="btn btn-sm" data-act="editor.tab" data-tab="templates" data-fkey="empty-open-tpl2">' + ic('grid') + ' 浏览模板</button></div></div>' +
        pageFactsHtml(site, page);
    }
    const def = SFPE.BLOCK_TYPES[block.type];
    const st = block.style;
    const tokens = SFPE.effectiveTokens(site, page);
    const idx = page.blocks.indexOf(block);
    const dynamic = !!(def && def.dynamic);
    let fieldsHtml = '';
    if (def.fields && def.fields.length) {
      fieldsHtml = def.fields.map(function (f) {
        const exists = SFPE.fieldExists(block, f);
        const val = exists ? SFPE.getBlockField(block, f) : '';
        const id = 'fld-' + f.key;
        const input = f.kind === 'textarea'
          ? '<textarea id="' + id + '" rows="3" data-bind="field:' + e(f.key) + '"' + (exists ? '' : ' disabled') + '>' + e(val) + '</textarea>'
          : '<input id="' + id + '" type="text" data-bind="field:' + e(f.key) + '" value="' + e(val) + '"' + (exists ? '' : ' disabled') + '>';
        return '<div class="field"><label for="' + id + '">' + e(f.label) + (f.kind === 'attr' ? ' <span class="muted">(href)</span>' : '') + '</label>' + input + (exists ? '' : '<p class="field-hint">源码中未找到该字段，可在源码面板中调整或点击「还原」。</p>') + '</div>';
      }).join('');
    }
    const bgOptions = [
      { value: 'transparent', label: '透明' },
      { value: 'var(--p-bg)', label: '纸色' },
      { value: 'var(--p-surface)', label: '表面' },
      { value: 'var(--p-ink)', label: '墨色' },
      { value: 'var(--p-accent)', label: '强调色' }
    ];
    const colorOptions = [
      { value: '', label: '继承' },
      { value: 'var(--p-ink)', label: '正文色' },
      { value: 'var(--p-muted)', label: '次要色' },
      { value: 'var(--p-accent)', label: '强调色' },
      { value: 'var(--p-on-accent)', label: '反差色' }
    ];
    const bgImages = SFPE.BG_IMAGE_PRESETS.map(function (p) {
      const active = (st.bgImage || '') === p.path;
      const fk = 'bgi-' + (p.path ? p.path.split('/').pop().replace('.svg', '') : 'none');
      return '<button type="button" class="bgimg-btn' + (active ? ' is-active' : '') + '" aria-pressed="' + active + '" data-act="block.setStyle" data-key="bgImage" data-value="' + e(p.path) + '" aria-label="背景图：' + e(p.label) + '" title="' + e(p.label) + '" data-fkey="' + fk + '">' +
        (p.path ? '<img src="' + SFPE.assetUri(p.path) + '" alt="">' : '<span class="bgi-none">' + ic('x') + '</span>') + '<span>' + e(p.label) + '</span></button>';
    }).join('');
    return '<div class="insp-head"><div class="insp-title"><strong>' + e(block.name) + '</strong><span class="chip">' + e(def.name) + '</span>' + (block.hidden ? '<span class="chip chip-warn">已隐藏</span>' : '') + '</div>' +
      '<button type="button" class="icon-btn" data-act="editor.deselect" data-fkey="insp-deselect" aria-label="取消选择区块" title="取消选择 (Esc)">' + ic('x') + '</button></div>' +
      (def.hint ? '<p class="notice-soft">' + ic('info') + '<span>' + e(def.hint) + '</span></p>' : '') +
      (dynamic ? '<p class="notice-soft warn">' + ic('alert') + '<span>动态内容区块（表达式/循环/文章数据）：调序、复制、删除与显隐以模板 v2 契约为准，可能受限（I-03）；原型中的操作按钮为交互示意。</span></p>' : '') +
      (fieldsHtml ? '<section class="insp-section"><h3 class="insp-h">' + ic('pen') + ' 内容</h3>' +
        '<p class="field-hint">文案字段为交互示意（I-07）：L1 可编辑文案 = 站点视觉信息（见「站点」面板）+ 模板 v2 显式标记的字面文本（<code>data-sf-field</code>）；绑定 <code>site.*</code> 或文章数据的文案由对应数据源维护。</p>' + fieldsHtml + '</section>' : '') +
      '<section class="insp-section"><h3 class="insp-h">' + ic('layout') + ' 布局</h3>' +
      '<p class="field-hint">区块样式仅写入当前页面作用域的该区块（B-01 / AC-21），不会影响其他页面。</p>' +
      segField({ label: '对齐方式', act: 'block.setStyle', key: 'align', current: st.align, options: [{ value: 'left', label: '左对齐' }, { value: 'center', label: '居中' }] }) +
      segField({ label: '内容宽度', act: 'block.setStyle', key: 'maxW', current: st.maxW, options: [{ value: 'narrow', label: '窄版' }, { value: 'normal', label: '标准' }, { value: 'full', label: '全宽' }] }) +
      rangeField({ label: '圆角', bind: 'style:radius', key: 'style:radius', min: 0, max: 40, step: 2, value: st.radius || 0, unit: 'px' }) +
      '</section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('sliders') + ' 间距</h3>' +
      rangeField({ label: '上下留白', bind: 'style:padY', key: 'style:padY', min: 0, max: 128, step: 4, value: st.padY, unit: 'px', hint: '控制区块顶部与底部的内边距，不改变相邻区块的间距。' }) +
      '</section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('palette') + ' 颜色与字体</h3>' +
      swatchField({ label: '背景色', key: 'bg', bind: 'style:bg', current: st.bg || 'transparent', options: bgOptions, tokens: tokens }) +
      swatchField({ label: '文字颜色', key: 'color', bind: 'style:color', current: st.color || '', options: colorOptions, tokens: tokens }) +
      '<div class="field"><label for="insp-font">标题字体</label><select id="insp-font" data-bind="style:font" data-fkey="insp-font">' +
      '<option value=""' + (!st.font ? ' selected' : '') + '>继承主题字体</option>' +
      '<option value="serif"' + (st.font === 'serif' ? ' selected' : '') + '>衬线体（书卷气）</option>' +
      '<option value="sans"' + (st.font === 'sans' ? ' selected' : '') + '>无衬线体（干净现代）</option>' +
      '</select></div></section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('image') + ' 背景图</h3>' +
      '<div class="bgimgs">' + bgImages + '</div>' +
      '<p class="field-hint">使用内置示意素材；真实实现中从站点原有素材目录（public/img 或 mediaDir）选择，不新建素材库。</p></section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('eye') + ' 显隐</h3>' +
      '<div class="switch-row"><button type="button" class="switch' + (!block.hidden ? ' is-on' : '') + '" role="switch" aria-checked="' + (!block.hidden) + '" data-act="block.toggleHidden" data-id="' + e(block.id) + '" data-fkey="insp-hidden" aria-label="在页面中显示此区块"><span class="switch-thumb"></span></button>' +
      '<div><strong>在页面中显示此区块</strong><p class="field-hint">隐藏后仍保留在源码与保存结果中（<code>hidden</code> + <code>data-hidden="true"</code>，B-03），只是不参与画布与真实预览。</p></div></div></section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('layers') + ' 区块操作</h3>' +
      '<div class="op-grid">' +
      '<button type="button" class="btn btn-sm" data-act="block.move" data-id="' + e(block.id) + '" data-dir="-1" data-fkey="insp-up"' + (idx === 0 ? ' disabled' : '') + '>' + ic('arrowUp') + ' 上移</button>' +
      '<button type="button" class="btn btn-sm" data-act="block.move" data-id="' + e(block.id) + '" data-dir="1" data-fkey="insp-down"' + (idx === page.blocks.length - 1 ? ' disabled' : '') + '>' + ic('arrowDown') + ' 下移</button>' +
      '<button type="button" class="btn btn-sm" data-act="block.duplicate" data-id="' + e(block.id) + '" data-fkey="insp-dup">' + ic('copy') + ' 复制</button>' +
      '<button type="button" class="btn btn-sm btn-danger-ghost" data-act="block.delete" data-id="' + e(block.id) + '" data-fkey="insp-del">' + ic('trash') + ' 删除</button>' +
      '</div></section>';
  }
  function themePaneHtml(site, page) {
    const tokens = SFPE.effectiveTokens(site, page);
    const tplId = SFPE.effectiveTemplateId(site, page);
    const tpl = findTemplate(tplId);
    const colorRows = [
      ['accent', '主强调色', '按钮、链接、强调文字与大色块'],
      ['accent2', '辅助色', '与主色搭配的渐变与装饰'],
      ['bg', '页面背景', '整页底色'],
      ['surface', '卡片 / 表面', '页脚、引用块、输入与浅色面板'],
      ['ink', '正文色', '标题与正文的主要文字颜色'],
      ['muted', '次要文字', '说明、日期与辅助信息']
    ];
    const colorsHtml = colorRows.map(function (row) {
      const key = row[0];
      return '<div class="token-row"><div class="token-label"><label for="tok-' + key + '">' + e(row[1]) + '</label><span class="field-hint">' + e(row[2]) + '</span></div>' +
        '<div class="token-control"><span class="hex" data-hex-for="token:' + key + '">' + e(tokens[key]) + '</span><input type="color" id="tok-' + key + '" value="' + toPickerHex(tokens[key], tokens) + '" data-bind="token:' + key + '" aria-label="' + e(row[1]) + '"></div></div>';
    }).join('');
    return '<div class="insp-head"><div class="insp-title"><strong>主题变量</strong><span class="chip">' + e(tpl ? tpl.name : tplId) + '</span><span class="chip chip-info">整站生效</span></div></div>' +
      '<p class="notice-soft">' + ic('info') + '<span>已确认口径（X1）：MVP 主题令牌与主题模板<strong>仅整站生效</strong>，修改将写入 <code>' + e(site.cssFile) + '</code>，影响整站所有页面；页面级主题覆盖不在 MVP（列 P1）。</span></p>' +
      '<div class="insp-actions">' +
      '<button type="button" class="btn btn-sm btn-block" data-act="editor.tab" data-tab="templates" data-fkey="theme-open-tpl">' + ic('grid') + ' 打开模板库</button>' +
      '</div>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('palette') + ' 颜色</h3>' + colorsHtml + '</section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('text') + ' 字体与形状</h3>' +
      '<div class="field"><label for="tok-headfont">标题字体</label><select id="tok-headfont" data-bind="token:headFont" data-fkey="tok-headfont"><option value="serif"' + (tokens.headFont === 'serif' ? ' selected' : '') + '>衬线体（宋体 / Georgia）</option><option value="sans"' + (tokens.headFont === 'sans' ? ' selected' : '') + '>无衬线体（雅黑 / Segoe UI）</option></select></div>' +
      '<div class="field"><label for="tok-bodyfont">正文字体</label><select id="tok-bodyfont" data-bind="token:bodyFont" data-fkey="tok-bodyfont"><option value="sans"' + (tokens.bodyFont === 'sans' ? ' selected' : '') + '>无衬线体（雅黑 / Segoe UI）</option><option value="serif"' + (tokens.bodyFont === 'serif' ? ' selected' : '') + '>衬线体（宋体 / Georgia）</option></select></div>' +
      rangeField({ label: '基础字号', bind: 'token:baseSize', key: 'token:baseSize', min: 14, max: 20, step: 1, value: tokens.baseSize, unit: 'px' }) +
      rangeField({ label: '圆角', bind: 'token:radius', key: 'token:radius', min: 0, max: 32, step: 2, value: tokens.radius, unit: 'px' }) +
      '</section>' +
      '<p class="pane-foot">' + ic('info') + ' 主题变量保存在样式文件的 <code>:root</code> 中；「整站应用」模板会重写这些变量与模板样式，「仅当前页面」应用只替换标记区块、不改主题。也可以在「源码」→「样式 CSS」中直接编辑。</p>';
  }
  function sitePaneHtml(site, page) {
    const brand = site.brand || {};
    return '<div class="insp-head"><div class="insp-title"><strong>站点视觉信息</strong></div></div>' +
      '<p class="notice-soft">' + ic('info') + '<span>仅白名单字段可改：标题、简介、页脚与导航。写入 <code>' + e(site.brandFile) + '</code>，不会触碰部署地址、构建配置与文章内容。</span></p>' +
      '<section class="insp-section">' +
      '<div class="field"><label for="brand-title">站点标题</label><input id="brand-title" type="text" data-bind="brand:title" value="' + e(brand.title || '') + '" data-fkey="brand-title"></div>' +
      '<div class="field"><label for="brand-tagline">站点简介</label><textarea id="brand-tagline" rows="3" data-bind="brand:tagline" data-fkey="brand-tagline">' + e(brand.tagline || '') + '</textarea></div>' +
      '<div class="field"><label for="brand-footer">页脚版权 / 说明</label><textarea id="brand-footer" rows="2" data-bind="brand:footer" data-fkey="brand-footer">' + e(brand.footer || '') + '</textarea></div>' +
      '<div class="field"><label for="brand-nav">导航链接（每行一个，最多 6 个）</label><textarea id="brand-nav" rows="4" data-bind="brand:nav" data-fkey="brand-nav">' + e((brand.nav || []).join('\n')) + '</textarea></div>' +
      '<p class="field-hint">使用 <code>data-bind="site.title / site.tagline / site.footer / site.nav"</code> 的导航栏与页脚区块会随这些字段自动更新；导航高亮在原型中固定为第一项。</p>' +
      '</section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('globe') + ' 站点信息</h3>' +
      '<div class="fact-row"><span class="muted">站点</span><strong>' + e(site.name) + '</strong></div>' +
      '<div class="fact-row"><span class="muted">项目类型</span><span>' + e(site.framework) + '</span></div>' +
      '<div class="fact-row"><span class="muted">支持层级</span><span>' + e(site.level + ' · ' + site.levelName) + '</span></div>' +
      '<div class="fact-row"><span class="muted">站点路径</span><code>' + e(site.path) + '</code></div>' +
      '<div class="fact-row"><span class="muted">可编辑页面</span><span>' + site.pages.length + ' 个（含 ' + site.pages.filter(function (p) { return p.kind === 'layout'; }).length + ' 个共享布局）</span></div>' +
      '</section>' +
      '<section class="insp-section"><h3 class="insp-h">' + ic('shield') + ' 只读保护</h3>' +
      '<ul class="readonly-list"><li>文章 Markdown 正文与 frontmatter 业务字段</li><li><code>astro.config.mjs</code>、<code>src/site.config.mjs</code>、<code>src/content.config.ts</code></li><li><code>package.json</code>、lockfile、依赖与 <code>node_modules/</code></li><li><code>.env*</code>、密钥、<code>.git/</code> 与构建产物 <code>dist/</code></li></ul>' +
      '<p class="field-hint">任何超出白名单的读取/写入都会被服务端拒绝（原型仅做界面说明）。</p></section>';
  }
  function renderInspector() {
    const el = document.getElementById('ed-right');
    if (!el) return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    if (isSourceOnlySite(site)) {
      const legacy = !!site.legacyTemplate;
      const html = '<div class="ed-right-body" id="ed-inspector">' +
        '<div class="insp-head"><div class="insp-title"><strong>' + (legacy ? '旧模板站点 · 源码/CSS' : 'L2b 静态 HTML · 源码/CSS') + '</strong>' + levelChip(site.level, site.levelName) + '</div></div>' +
        '<p class="notice-soft warn">' + ic('lock') + '<span>' + e(sourceOnlyReason(site)) + '</span></p>' +
        '<section class="insp-section"><h3 class="insp-h">' + ic('globe') + ' 当前页面</h3>' +
        '<div class="fact-row"><span class="muted">站点</span><strong>' + e(site.name) + '</strong></div>' +
        '<div class="fact-row"><span class="muted">页面</span><span>' + e(page.name) + ' · ' + e(page.file) + '</span></div>' +
        '<div class="fact-row"><span class="muted">影响范围</span><span>' + e(page.scope) + '</span></div>' +
        '<div class="fact-row"><span class="muted">项目类型</span><span>' + e(site.framework) + '</span></div>' +
        '<div class="fact-row"><span class="muted">样式文件</span><code>' + e(site.cssFile) + '</code></div>' +
        '</section>' +
        '<section class="insp-section"><h3 class="insp-h">' + ic('check') + ' 可编辑范围</h3><ul class="readonly-list">' +
        '<li>' + (legacy ? '页面/布局源码主体（<code>.astro</code> 模板主体；<strong>frontmatter 只读</strong>，UI 只读 + 服务端字节校验，T9）' : '静态页面源码（页面主体片段与原始 HTML）') + '</li>' +
        '<li>样式 CSS 与主题变量（整站生效；页面级主题覆盖不在 MVP，X1）</li>' +
        '<li>真实构建预览（隔离工作区，T4/T5-B）、保存与回滚</li></ul></section>' +
        '<section class="insp-section"><h3 class="insp-h">' + ic('x') + ' 当前不提供</h3><ul class="readonly-list">' +
        '<li>区块可视化编辑、区块样式属性面板与区块库</li>' +
        '<li>模板应用与外部模板导入' + (legacy ? '（「升级标记」列 P1）' : '（P1）') + '</li></ul></section>' +
        '<p class="pane-foot">' + ic('info') + ' 在中间源码面板修改后点击「应用源码」；切换「页面 HTML / 样式 CSS」页签分别编辑。源码可写出无法构建的内容，保存后请用「预览」验证并可回滚。</p>' +
        '</div>';
      rerenderRegion(el, html);
      return;
    }
    const tab = APP.ui.inspectorTab;
    const tabs = [
      { id: 'props', label: '属性', icon: 'sliders' },
      { id: 'theme', label: '主题', icon: 'palette' },
      { id: 'site', label: '站点', icon: 'globe' }
    ];
    let body = '';
    if (tab === 'props') body = propsPaneHtml(site, page);
    else if (tab === 'theme') body = themePaneHtml(site, page);
    else body = sitePaneHtml(site, page);
    const html = '<div class="ed-tabs" role="tablist" aria-label="右侧面板">' + tabs.map(function (t) {
      return '<button type="button" role="tab" id="rtab-' + t.id + '" class="ed-tab' + (tab === t.id ? ' is-active' : '') + '" aria-selected="' + (tab === t.id) + '" aria-controls="ed-inspector" data-act="editor.inspectorTab" data-tab="' + t.id + '" data-fkey="rtab-' + t.id + '">' + ic(t.icon) + '<span>' + t.label + '</span></button>';
    }).join('') + '</div>' +
      '<div class="ed-right-body" id="ed-inspector" role="tabpanel" aria-labelledby="rtab-' + tab + '">' + body + '</div>';
    rerenderRegion(el, html);
  }

  /* ---------- 源码面板 ---------- */
  function initSourceDrafts() {
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    APP.ui.sourceDraft = {
      html: SFPE.renderPageBody(site, page),
      css: SFPE.sourceCssText(site, page),
      dirty: { html: false, css: false }
    };
    APP.ui.sourceNote = '';
  }
  function renderSourcePanel() {
    const panel = document.getElementById('source-panel');
    if (!panel) return;
    if (!APP.ui.sourceMode) { panel.hidden = true; panel.innerHTML = ''; return; }
    const site = currentSite(), page = currentPage(), sd = APP.ui.sourceDraft;
    if (!site || !page || !sd) return;
    const tab = APP.ui.sourceTab === 'css' ? 'css' : 'html';
    const dirty = !!sd.dirty[tab];
    const fileLabel = tab === 'html' ? page.file + '（页面主体片段）' : site.cssFile + '（整站共享；无页面级主题覆盖）';
    const isMerge = !!(APP.ui.mergeContext && APP.ui.mergeContext.pageId === page.id && tab === 'html');
    const value = tab === 'html' ? sd.html : sd.css;
    const html = '<div class="source-head">' +
      '<div class="source-title">' + ic('code') + '<strong>源码模式</strong><span class="chip">以源码文本为唯一事实源</span></div>' +
      '<div class="seg seg-sm" role="group" aria-label="源码文件">' +
      '<button type="button" class="' + (tab === 'html' ? 'is-active' : '') + '" aria-pressed="' + (tab === 'html') + '" data-act="editor.sourceTab" data-tab="html" data-fkey="src-tab-html">页面 HTML</button>' +
      '<button type="button" class="' + (tab === 'css' ? 'is-active' : '') + '" aria-pressed="' + (tab === 'css') + '" data-act="editor.sourceTab" data-tab="css" data-fkey="src-tab-css">样式 CSS</button>' +
      '</div>' +
      '<div class="source-actions">' +
      '<span class="source-file">' + ic('file') + ' <code>' + e(fileLabel) + '</code>' + (dirty ? '<span class="chip chip-warn" id="source-dirty">未应用</span>' : '<span class="chip" id="source-dirty">与模型一致</span>') + '</span>' +
      '<button type="button" class="btn btn-sm" data-act="editor.resetSource" data-fkey="src-reset">' + ic('refresh') + ' 还原</button>' +
      '<button type="button" class="btn btn-sm btn-primary" id="source-apply" data-act="editor.applySource" data-fkey="src-apply"' + ((dirty || isMerge) ? '' : ' disabled') + '>' + ic('check') + ' ' + (isMerge ? '应用合并结果' : '应用源码') + '</button>' +
      '</div></div>' +
      (APP.ui.sourceNote ? '<div class="notice-soft source-note" role="status">' + ic('info') + '<span>' + e(APP.ui.sourceNote) + '</span></div>' : '') +
      '<div class="source-hint">' + ic('info') + '<span>' + (tab === 'html' ? '保留 <code>data-block-id</code> / <code>data-sf-block</code> 等标记的区块会映射回可视化结构；其它顶层节点会作为「自定义 HTML」区块保留。原型展示页面主体片段，真实实现会保留 frontmatter 与未修改行' + (isSourceOnlySite(site) ? '；' + (site.legacyTemplate ? 'L1-old 站点仅源码/CSS 编辑，.astro frontmatter 只读（T9）' : 'L2b 站点仅源码 + CSS/token，不提供区块可视化（X5）') : '') + '。' : '编辑 <code>:root</code> 中的主题变量（<code>--p-*</code>）与模板样式（整站共享，无页面级覆盖，X1）；<code>@import</code> 与外链 <code>url()</code> 会被移除（原型不发起外部请求）。') + '</span></div>' +
      (isMerge ? '<div class="merge-bar"><div class="merge-info">' + ic('alert') + '<span><strong>手动合并</strong>：磁盘最新版本附在下方（只读参考）。把需要保留的片段合并进编辑区后，点击「应用合并结果」；之后保存时还会再次确认覆盖磁盘版本。</span></div><div class="merge-actions"><button type="button" class="btn btn-sm" data-act="merge.loadDisk" data-fkey="merge-load">载入磁盘版本到编辑区</button></div><details class="merge-details"><summary>查看磁盘最新版本（' + e(APP.ui.mergeContext.file) + '）</summary><pre class="merge-pre" tabindex="0" aria-label="磁盘最新版本源码">' + e(APP.ui.mergeContext.diskSource) + '</pre></details></div>' : '') +
      '<textarea id="source-editor" class="code-editor" spellcheck="false" wrap="off" autocomplete="off" autocapitalize="off"' + (APP.sim.readonly ? ' readonly' : '') + ' aria-label="' + (tab === 'html' ? 'HTML 源码' : 'CSS 源码') + '：' + e(fileLabel) + '" data-bind="source:' + tab + '" data-fkey="source-editor">' + e(value) + '</textarea>' +
      '<div class="source-foot">' + ic('shield') + '<span>原型会对源码做基础清洗（移除脚本、内联事件、<code>@import</code> 与外部 <code>url()</code>），不会执行任何外部代码或发起网络请求。</span><span class="tiny">Ctrl+S 保存 · 在源码框内 Ctrl+Z 为输入框原生撤销</span></div>';
    panel.innerHTML = html;
  }
  function setSourceDirtyUi() {
    const sd = APP.ui.sourceDraft;
    if (!sd) return;
    const tab = APP.ui.sourceTab === 'css' ? 'css' : 'html';
    const dirty = !!sd.dirty[tab];
    const apply = document.getElementById('source-apply');
    const isMerge = !!(APP.ui.mergeContext && APP.ui.mergeContext.pageId === APP.route.pageId && tab === 'html');
    if (apply) apply.disabled = !(dirty || isMerge);
    const chip = document.getElementById('source-dirty');
    if (chip) {
      chip.className = 'chip' + (dirty ? ' chip-warn' : '');
      chip.textContent = dirty ? '未应用' : '与模型一致';
    }
  }
  function updateSourceVisibility() {
    const stage = document.getElementById('canvas-stage');
    const bar = document.getElementById('canvas-bar');
    const panel = document.getElementById('source-panel');
    if (!stage || !bar || !panel) return;
    if (APP.ui.sourceMode) {
      stage.hidden = true;
      bar.hidden = true;
      panel.hidden = false;
      renderSourcePanel();
    } else {
      stage.hidden = false;
      bar.hidden = false;
      panel.hidden = true;
      panel.innerHTML = '';
      updateCanvasFrame();
    }
  }

  /* ==========================================================================
     模型操作
     ========================================================================== */
  function blockedReadonly() {
    if (APP.sim.readonly) { toast('只读模式：请先点击顶部提示条中的「接管编辑」', { kind: 'warn' }); return true; }
    return false;
  }
  function setSourceMode(mode) {
    const page = currentPage();
    if (!page) return;
    const toSource = mode === 'source';
    if (toSource === APP.ui.sourceMode) return;
    const site = currentSite();
    if (toSource) {
      APP.ui.sourceTab = 'html';
      initSourceDrafts();
      APP.ui.sourceMode = true;
      updateSourceVisibility();
      renderCanvasBar();
      renderToolbar();
      renderBanners();
      announce('已切换到 HTML / CSS 源码模式');
      const ed = document.getElementById('source-editor');
      if (ed) { try { ed.focus(); } catch (err) { /* ignore */ } }
    } else {
      if (isSourceOnlySite(site)) {
        toast(site.legacyTemplate ? 'L1-old 旧模板站点已降级：MVP 不提供区块可视化（T2）' : 'L2b 静态 HTML：启发式区块编辑列 P1（X5），MVP 仅源码/CSS', { kind: 'info' });
        return;
      }
      const sd = APP.ui.sourceDraft;
      const hadDirty = sd && (sd.dirty.html || sd.dirty.css);
      const hadMerge = !!APP.ui.mergeContext;
      APP.ui.sourceMode = false;
      APP.ui.sourceDraft = null;
      APP.ui.sourceNote = '';
      if (hadMerge) { APP.ui.mergeContext = null; toast('已取消手动合并：冲突仍待处理', { kind: 'warn' }); }
      else if (hadDirty) toast('已返回可视化模式：未应用的源码修改已丢弃', { kind: 'warn' });
      updateSourceVisibility();
      renderCanvasBar();
      renderToolbar();
      renderBanners();
      renderCanvasImmediate();
    }
  }
  function applySource() {
    const site = currentSite(), page = currentPage(), sd = APP.ui.sourceDraft;
    if (!site || !page || !sd) return;
    if (blockedReadonly()) return;
    if (APP.ui.sourceTab === 'html') {
      const parsed = SFPE.parseSourceHtml(sd.html);
      if (!parsed.blocks.length) {
        APP.ui.sourceNote = (parsed.warnings.length ? parsed.warnings.join(' ') : '未识别到任何区块。') + ' 画布保持不变。';
        toast('源码未通过校验：未识别到带 data-block-id 的区块，画布保持不变', { kind: 'danger' });
        renderSourcePanel();
        return;
      }
      const isMerge = !!(APP.ui.mergeContext && APP.ui.mergeContext.pageId === page.id);
      pushUndo(isMerge ? '应用手动合并结果' : '应用 HTML 源码');
      page.blocks = parsed.blocks;
      if (APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
      if (isMerge) { APP.conflictAcknowledged = true; APP.ui.mergeContext = null; }
      sd.html = SFPE.renderPageBody(site, page);
      sd.dirty.html = false;
      APP.ui.sourceNote = parsed.warnings.length ? parsed.warnings.join(' ') : (isMerge ? '已应用合并结果；保存时会再次确认覆盖磁盘版本，并生成包含磁盘版本的保存前快照。' : '已应用 HTML 源码：' + page.blocks.length + ' 处区块（含自定义 HTML）已同步' + (isSourceOnlySite(site) ? '到源码渲染与预览。' : '到画布与结构树。'));
      afterChange({ immediate: true, structural: true });
      renderSourcePanel();
      toast(APP.ui.sourceNote, { kind: parsed.warnings.length ? 'warn' : 'ok' });
      return;
    }
    const parsedCss = SFPE.parseSourceCss(sd.css);
    pushUndo('应用 CSS 源码');
    Object.keys(parsedCss.tokens || {}).forEach(function (k) { site.tokens[k] = parsedCss.tokens[k]; });
    site.customCss = parsedCss.customCss;
    sd.css = SFPE.sourceCssText(site, page);
    sd.dirty.css = false;
    APP.ui.sourceNote = parsedCss.warnings.length ? parsedCss.warnings.join(' ') : '已应用 CSS 源码：主题变量与模板样式已更新（' + site.cssFile + '，整站生效；MVP 无页面级主题覆盖）。';
    afterChange({ immediate: true, structural: true });
    renderSourcePanel();
    toast(APP.ui.sourceNote, { kind: parsedCss.warnings.length ? 'warn' : 'ok' });
  }
  function resetSourceDraft() {
    const site = currentSite(), page = currentPage(), sd = APP.ui.sourceDraft;
    if (!site || !page || !sd) return;
    const tab = APP.ui.sourceTab === 'css' ? 'css' : 'html';
    if (tab === 'html') { sd.html = SFPE.renderPageBody(site, page); sd.dirty.html = false; }
    else { sd.css = SFPE.sourceCssText(site, page); sd.dirty.css = false; }
    APP.ui.sourceNote = '已还原为当前画布/主题生成的源码（画布未改动）。';
    renderSourcePanel();
    toast('已还原源码编辑区', { kind: 'info' });
  }
  function blockById(id) {
    const page = currentPage();
    return page ? page.blocks.find(function (b) { return b.id === id; }) || null : null;
  }
  function addBlock(type) {
    if (blockedReadonly()) return;
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    const def = SFPE.BLOCK_TYPES[type];
    if (!def) return;
    pushUndo('添加区块「' + def.name + '」');
    const blk = SFPE.makeBlock(type, site);
    const tpl = findTemplate(SFPE.effectiveTemplateId(site, page));
    if (tpl) SFPE.applyTemplateToBlocks([blk], tpl);
    let idx = page.blocks.length;
    const selIdx = page.blocks.findIndex(function (b) { return b.id === APP.ui.selectedBlockId; });
    if (selIdx >= 0) idx = selIdx + 1;
    else {
      const footIdx = page.blocks.findIndex(function (b) { return b.type === 'footer'; });
      if (footIdx >= 0) idx = footIdx;
    }
    page.blocks.splice(idx, 0, blk);
    APP.ui.selectedBlockId = blk.id;
    APP.ui.inspectorTab = 'props';
    afterChange({ immediate: true, structural: true });
    toast('已添加「' + def.name + '」区块', { kind: 'ok', action: { label: '撤销', onClick: function () { undo(); } } });
  }
  function deleteBlock(id) {
    if (blockedReadonly()) return;
    const page = currentPage();
    if (!page) return;
    const idx = page.blocks.findIndex(function (b) { return b.id === id; });
    if (idx < 0) return;
    pushUndo('删除区块「' + page.blocks[idx].name + '」');
    const removed = page.blocks.splice(idx, 1)[0];
    if (APP.ui.selectedBlockId === id) {
      const next = page.blocks[Math.min(idx, page.blocks.length - 1)] || null;
      APP.ui.selectedBlockId = next ? next.id : null;
    }
    afterChange({ immediate: true, structural: true });
    toast('已删除「' + removed.name + '」区块', { kind: 'ok', action: { label: '撤销', onClick: function () { undo(); } } });
  }
  function duplicateBlock(id) {
    if (blockedReadonly()) return;
    const page = currentPage();
    if (!page) return;
    const idx = page.blocks.findIndex(function (b) { return b.id === id; });
    if (idx < 0) return;
    const src = page.blocks[idx];
    pushUndo('复制区块「' + src.name + '」');
    const copy = C(src);
    copy.id = SFPE.newBlockId(src.type);
    copy.name = src.name + ' 副本';
    page.blocks.splice(idx + 1, 0, copy);
    APP.ui.selectedBlockId = copy.id;
    APP.ui.inspectorTab = 'props';
    afterChange({ immediate: true, structural: true });
    toast('已复制「' + src.name + '」区块', { kind: 'ok', action: { label: '撤销', onClick: function () { undo(); } } });
  }
  function moveBlock(id, dir) {
    if (blockedReadonly()) return;
    const page = currentPage();
    if (!page) return;
    const idx = page.blocks.findIndex(function (b) { return b.id === id; });
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= page.blocks.length) return;
    pushUndo('移动区块「' + page.blocks[idx].name + '」');
    const tmp = page.blocks[idx];
    page.blocks[idx] = page.blocks[target];
    page.blocks[target] = tmp;
    afterChange({ immediate: true, structural: true });
    announce('已将「' + tmp.name + '」' + (dir < 0 ? '上移' : '下移') + '一位，当前第 ' + (target + 1) + ' 个区块');
  }
  function dropBlock(dragId, targetId) {
    if (blockedReadonly()) return;
    const page = currentPage();
    if (!page || dragId === targetId) return;
    const from = page.blocks.findIndex(function (b) { return b.id === dragId; });
    if (from < 0) return;
    const dragBlock = page.blocks[from];
    pushUndo('拖动排序区块「' + dragBlock.name + '」');
    page.blocks.splice(from, 1);
    const to = page.blocks.findIndex(function (b) { return b.id === targetId; });
    const insertAt = to < 0 ? page.blocks.length : to;
    page.blocks.splice(insertAt, 0, dragBlock);
    afterChange({ immediate: true, structural: true });
    announce('已将「' + dragBlock.name + '」移动到新位置（第 ' + (insertAt + 1) + ' 个区块）');
  }
  function toggleHidden(id) {
    if (blockedReadonly()) return;
    const block = blockById(id);
    if (!block) return;
    pushUndo((block.hidden ? '显示' : '隐藏') + '区块「' + block.name + '」');
    block.hidden = !block.hidden;
    afterChange({ immediate: true, structural: true });
    announce('「' + block.name + '」' + (block.hidden ? '已隐藏' : '已显示'));
  }
  function setBlockStyle(key, value) {
    if (blockedReadonly()) return;
    const block = selectedBlock();
    if (!block) return;
    pushUndo('修改区块样式');
    if (key === 'padY' || key === 'radius') block.style[key] = Number(value);
    else block.style[key] = value;
    afterChange({ structural: true });
  }
  function buildBlockStylesFromPage(page) {
    const out = {};
    page.blocks.forEach(function (b) {
      if (out[b.type]) return;
      out[b.type] = { padY: b.style.padY, align: b.style.align, maxW: b.style.maxW, radius: b.style.radius, bg: b.style.bg };
    });
    return out;
  }

  /* ---------- 模板 ---------- */
  function openTemplatePreview(id) {
    const tpl = findTemplate(id);
    if (!tpl) return;
    if (!currentPage()) { toast('请先进入一个页面，再预览或应用模板', { kind: 'info' }); return; }
    if (isSourceOnlySite(currentSite())) { toast(sourceOnlyReason(currentSite()) + ' 模板应用在当前站点不可用', { kind: 'info' }); return; }
    openDialog({ kind: 'templatePreview', size: 'lg', data: { templateId: id } });
  }
  function openTemplateApply(id) {
    const tpl = findTemplate(id);
    if (!tpl) return;
    if (!currentPage()) { toast('请先进入一个页面，再预览或应用模板', { kind: 'info' }); return; }
    if (isSourceOnlySite(currentSite())) { toast(sourceOnlyReason(currentSite()) + ' 模板应用在当前站点不可用', { kind: 'info' }); return; }
    if (blockedReadonly()) return;
    APP.ui.tplApplyScope = 'site';
    openDialog({ kind: 'templateApply', size: 'lg', data: { templateId: id } });
  }
  function applyTemplateConfirmed(scope) {
    if (blockedReadonly()) return;
    const d = APP.ui.dialog;
    if (!d || !d.data) return;
    const template = findTemplate(d.data.templateId);
    const site = currentSite(), page = currentPage();
    if (!template || !site || !page) return;
    const before = C(APP.data[APP.siteId]);
    const probe = C(APP.data[APP.siteId]);
    const probePage = probe.pages.find(function (p) { return p.id === page.id; });
    SFPE.applyTemplate(probe, probePage, template, scope);
    const files = SFPE.changedFiles(probe, before);
    if (!files.length) {
      closeDialog();
      toast(scope === 'page'
        ? '当前页面的可替换标记区块（Hero / 引用 / CTA）已经与「' + template.name + '」一致，或页面仅包含受保护/动态区块（不替换），没有需要应用的改动'
        : '当前站点已经与「' + template.name + '」一致，没有需要应用的改动', { kind: 'info' });
      return;
    }
    pushUndo('应用模板「' + template.name + '」');
    SFPE.applyTemplate(site, page, template, scope);
    if (APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
    addSnapshot(APP.siteId, {
      reason: '模板应用前快照 · ' + template.name + '（' + (scope === 'site' ? '整站：主题令牌+模板样式+标记区块' : '仅当前页面：标记区块替换，不含 tokens/theme') + '）',
      files: files,
      data: before
    });
    closeDialog(true);
    afterChange({ immediate: true, structural: true });
    toast('已应用模板「' + template.name + '」（' + (scope === 'site' ? '整站：' + site.pages.length + ' 个页面 + 主题令牌/模板样式' : '仅当前页面「' + page.name + '」的标记区块，主题不变') + '），受保护/动态区块未替换；已自动生成快照', {
      kind: 'ok', duration: 6500,
      action: { label: '撤销', onClick: function () { undo(); } }
    });
  }
  function saveTemplateConfirmed() {
    const input = document.getElementById('tpl-name');
    const site = currentSite(), page = currentPage();
    if (!site || !page) return;
    const mineCount = APP.templates.filter(function (t) { return t.tag === '我的'; }).length;
    const name = ((input && input.value) || '').trim().slice(0, 24) || ('我的模板 ' + (mineCount + 1));
    const blocks = {};
    page.blocks.forEach(function (b) {
      if (SFPE.isProtectedBlockType(b.type) || blocks[b.type]) return;
      blocks[b.type] = SFPE.wrapTemplateBlock(b.type, b.html);
    });
    const tpl = {
      id: 'custom-' + Date.now().toString(36),
      name: name,
      en: 'My Template',
      tag: '我的',
      desc: 'P1 示意：从「' + page.name + '」当前风格保存的自定义模板（整站主题变量 + 模板样式 + 区块样式 + 可替换标记区块片段）。',
      mood: '自定义 · 本地保存',
      tokens: C(SFPE.effectiveTokens(site)),
      css: SFPE.effectiveCustomCss(site),
      blocks: blocks,
      blockStyles: buildBlockStylesFromPage(page),
      version: '1.0.0',
      license: '本地自建（示意）',
      scope: ['site', 'page'],
      source: '保存在本地模板库（原型内存；P1 示意）'
    };
    const t8 = SFPE.validateTemplateContent(tpl.blocks, tpl.css, tpl.tokens);
    tpl.t8Ok = t8.ok;
    tpl.t8Errors = t8.errors;
    APP.templates.push(tpl);
    closeDialog(true);
    APP.ui.editorTab = 'templates';
    APP.ui.tplFilter = 'all';
    renderLeftPanel();
    toast('已保存为模板「' + tpl.name + '」，可在「模板」→「我的」中找到', { kind: 'ok' });
  }

  /* ---------- 冲突 ---------- */
  function tweakDiskPage(diskPage) {
    const hero = diskPage.blocks.find(function (b) { return b.type === 'hero'; });
    if (hero) {
      const f = SFPE.BLOCK_TYPES.hero.fields.find(function (x) { return x.key === 'title'; });
      SFPE.setBlockField(hero, f, SFPE.getBlockField(hero, f) + '（外部修改）');
      return 'hero';
    }
    const h1 = /(<h1[^>]*>)([^<]+)(<\/h1>)/;
    for (let i = 0; i < diskPage.blocks.length; i++) {
      const b = diskPage.blocks[i];
      if (h1.test(b.html)) { b.html = b.html.replace(h1, '$1$2（外部修改）$3'); return 'h1'; }
    }
    diskPage.blocks.push(SFPE.makeBlock('custom', currentSite(), { name: '外部追加区块', html: '<div class="blk-inner"><p>这一段是在编辑器之外追加的内容（外部修改）。</p></div>' }));
    return 'append';
  }
  function simulateExternalChange() {
    if (APP.route.name !== 'workspace' || !currentPage()) { toast('请先进入一个页面，再模拟外部修改', { kind: 'info' }); return; }
    if (APP.externalDisk) { openConflictDialog(); return; }
    const siteId = APP.siteId, pageId = APP.route.pageId;
    const diskSite = C(APP.savedBase[siteId]);
    const diskPage = diskSite.pages.find(function (p) { return p.id === pageId; });
    if (!diskPage) return;
    tweakDiskPage(diskPage);
    APP.externalDisk = { siteId: siteId, pageId: pageId, pageName: diskPage.name, file: diskPage.file, source: 'VS Code', time: Date.now(), diskSite: diskSite };
    APP.conflictAcknowledged = false;
    APP.ui.bannerSig = '';
    renderBanners();
    renderToolbar();
    openConflictDialog();
    toast('文件监听：' + diskPage.file + ' 在约 1.5 秒内被标记为外部修改（VS Code，模拟）', { kind: 'warn', duration: 5200 });
  }
  function openConflictDialog() {
    const ext = externalForCurrentPage();
    if (!ext) { toast('当前页面没有待处理的外部修改', { kind: 'info' }); return; }
    openDialog({ kind: 'conflict', size: 'lg' });
  }
  function resolveConflict(choice) {
    const ext = externalForCurrentPage();
    if (!ext) { closeDialog(true); toast('冲突已不存在', { kind: 'info' }); return; }
    if (blockedReadonly()) return;
    if (choice === 'overwrite') {
      APP.conflictAcknowledged = true;
      closeDialog(true);
      renderBanners();
      performSave();
      return;
    }
    if (choice === 'draft') {
      writeDraft(APP.siteId);
      closeDialog(true);
      renderBanners();
      toast('已另存为本地草稿；冲突仍待处理，可稍后点击「查看差异并处理」继续', { kind: 'info' });
      return;
    }
    if (choice === 'merge') { openMergeInSource(); return; }
    if (choice === 'disk') {
      const siteId = APP.siteId;
      const site = APP.data[siteId], base = APP.savedBase[siteId];
      const diskPage = ext.diskSite.pages.find(function (p) { return p.id === ext.pageId; });
      if (!diskPage) { closeDialog(true); toast('无法读取磁盘版本（模拟数据缺失）', { kind: 'danger' }); return; }
      pushUndo('采用磁盘版本');
      APP.conflictCopies.unshift({ id: 'copy_' + Date.now().toString(36), time: Date.now(), siteId: siteId, pageId: ext.pageId, pageName: ext.pageName, file: ext.file, data: C(APP.data[siteId]) });
      const idx = site.pages.findIndex(function (p) { return p.id === ext.pageId; });
      const bIdx = base.pages.findIndex(function (p) { return p.id === ext.pageId; });
      if (idx >= 0) site.pages[idx] = C(diskPage);
      if (bIdx >= 0) base.pages[bIdx] = C(diskPage);
      APP.externalDisk = null;
      APP.conflictAcknowledged = false;
      const page = currentPage();
      if (page && APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
      if (APP.ui.sourceMode) initSourceDrafts();
      closeDialog(true);
      afterChange({ immediate: true, structural: true });
      toast('已采用磁盘版本；你的修改已保留为「冲突副本」，可在版本历史中找回', { kind: 'ok', duration: 6500 });
    }
  }
  function openMergeInSource() {
    const ext = externalForCurrentPage(), page = currentPage();
    if (!ext || !page) return;
    closeDialog(true);
    APP.ui.sourceTab = 'html';
    initSourceDrafts();
    APP.ui.sourceMode = true;
    const diskPage = ext.diskSite.pages.find(function (p) { return p.id === ext.pageId; });
    APP.ui.mergeContext = { pageId: ext.pageId, file: ext.file, diskSource: diskPage ? SFPE.renderPageBody(ext.diskSite, diskPage) : '' };
    APP.ui.sourceNote = '手动合并：对照磁盘最新版本，把需要保留的内容合并进编辑区后点击「应用合并结果」。';
    updateSourceVisibility();
    renderCanvasBar();
    renderToolbar();
    renderBanners();
    const ed = document.getElementById('source-editor');
    if (ed) { try { ed.focus(); } catch (err) { /* ignore */ } }
    toast('已打开源码面板并进入手动合并；磁盘最新版本在编辑区上方可展开查看', { kind: 'info' });
  }
  function loadDiskIntoSource() {
    const mc = APP.ui.mergeContext, sd = APP.ui.sourceDraft;
    if (!mc || !sd) return;
    sd.html = mc.diskSource;
    sd.dirty.html = true;
    APP.ui.sourceNote = '已把磁盘最新版本载入编辑区；请在此基础上补充自己的修改，再点击「应用合并结果」。';
    renderSourcePanel();
    const ed = document.getElementById('source-editor');
    if (ed) { try { ed.focus(); } catch (err) { /* ignore */ } }
  }

  /* ---------- 历史 / 回滚 ---------- */
  function doRollback(snapId) {
    const reasons = saveBlockReasons();
    if (reasons.length) { toast(reasons[0].text, { kind: 'warn' }); return; }
    if (APP.saving) { toast('正在保存中，请稍后再试', { kind: 'warn' }); return; }
    const siteId = APP.siteId;
    const snaps = APP.snapshots[siteId] || [];
    const snap = snaps.find(function (s) { return s.id === snapId; });
    if (!snap) { closeDialog(true); toast('未找到该快照', { kind: 'danger' }); return; }
    pushUndo('回滚到 ' + fmtTime(snap.time) + ' 的版本');
    const changed = SFPE.changedFiles(APP.data[siteId], APP.savedBase[siteId]);
    addSnapshot(siteId, { reason: '回滚前自动快照', files: changed.length ? changed : SFPE.allFiles(APP.data[siteId]), data: C(APP.data[siteId]) });
    APP.data[siteId] = C(snap.data);
    APP.savedBase[siteId] = C(snap.data);
    if (APP.externalDisk && APP.externalDisk.siteId === siteId) { APP.externalDisk = null; APP.conflictAcknowledged = false; }
    clearDraftForSite(siteId);
    const page = currentPage();
    if (page && APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
    if (APP.ui.sourceMode) initSourceDrafts();
    closeDialog(true);
    if (APP.route.name === 'workspace') { afterChange({ immediate: true, structural: true }); }
    else renderView();
    renderSidebar();
    toast('已回滚到 ' + fmtTime(snap.time) + ' 的版本；回滚前状态已自动快照', { kind: 'ok', duration: 6000 });
  }
  function restoreConflictCopy(copyId) {
    if (blockedReadonly()) return;
    const copy = APP.conflictCopies.find(function (c) { return c.id === copyId && c.siteId === APP.siteId; });
    if (!copy) return;
    pushUndo('恢复冲突副本');
    APP.data[APP.siteId] = C(copy.data);
    APP.conflictCopies = APP.conflictCopies.filter(function (c) { return c.id !== copyId; });
    const page = currentPage();
    if (page && APP.ui.selectedBlockId && !page.blocks.some(function (b) { return b.id === APP.ui.selectedBlockId; })) APP.ui.selectedBlockId = null;
    if (APP.ui.sourceMode) initSourceDrafts();
    closeDialog(true);
    if (APP.route.name === 'workspace') afterChange({ immediate: true, structural: true });
    else renderView();
    toast('已把冲突副本恢复为当前编辑内容（尚未保存到站点）', { kind: 'ok' });
  }
  function discardUnsavedChanges() {
    if (blockedReadonly()) return;
    const siteId = APP.siteId;
    pushUndo('放弃未保存修改');
    APP.data[siteId] = C(APP.savedBase[siteId]);
    if (APP.externalDisk && APP.externalDisk.siteId === siteId) { APP.externalDisk = null; APP.conflictAcknowledged = false; }
    clearDraftForSite(siteId);
    APP.ui.selectedBlockId = null;
    if (APP.ui.sourceMode) initSourceDrafts();
    APP.ui.mergeContext = null;
    closeDialog(true);
    afterChange({ immediate: true, structural: true });
    toast('已放弃未保存修改，恢复到上次保存到站点的状态（可撤销）', { kind: 'info' });
  }
  /* ---------- 场景模拟 ---------- */
  function refreshAfterSim() {
    if (APP.route.name === 'workspace') {
      renderToolbar();
      renderBanners();
      renderInspector();
      renderLeftPanel();
      if (APP.ui.sourceMode) renderSourcePanel();
      renderCanvasBar();
      updateHoverLabel();
    } else {
      renderView();
    }
    renderSidebar();
    if (APP.ui.dialog && APP.ui.dialog.kind === 'demo') refreshDialog();
  }
  function handleReconnect() {
    const dirty = isEditableSite(currentSite()) && isDirty(APP.siteId);
    closeDialog(true);
    refreshAfterSim();
    if (!dirty) { toast('已恢复连接：没有需要同步的本地修改', { kind: 'ok' }); return; }
    openDialog({ kind: 'reconnect', size: 'md' });
  }
  function confirmReconnectSave() {
    closeDialog(true);
    APP.sim.offline = false;
    refreshAfterSim();
    performSave();
  }

  /* ==========================================================================
     对话框内容
     ========================================================================== */
  function dlgHeader(title, sub, opts) {
    opts = opts || {};
    return '<header class="dialog-head"><div class="dialog-head-text">' +
      (opts.eyebrow ? '<p class="eyebrow">' + e(opts.eyebrow) + '</p>' : '') +
      '<h2 id="dialog-title">' + title + '</h2>' +
      (sub ? '<p class="dialog-sub">' + sub + '</p>' : '') +
      '</div><button type="button" class="icon-btn" data-act="dialog.close" aria-label="关闭对话框" title="关闭 (Esc)" data-fkey="dlg-close">' + ic('x') + '</button></header>';
  }
  function dialogHtml(d) {
    switch (d.kind) {
      case 'demo': return demoDialogHtml();
      case 'sitePicker': return sitePickerDialogHtml();
      case 'leave': return leaveDialogHtml(d);
      case 'import': return importDialogHtml(d);
      case 'templateApply': return templateApplyDialogHtml(d);
      case 'templatePreview': return templatePreviewDialogHtml(d);
      case 'conflict': return conflictDialogHtml();
      case 'conflictConfirm': return conflictConfirmDialogHtml();
      case 'history': return historyDialogHtml();
      case 'rollback': return rollbackDialogHtml(d);
      case 'preview': return previewDialogHtml();
      case 'saveSuccess': return saveSuccessDialogHtml(d);
      case 'reconnect': return reconnectDialogHtml();
      case 'more': return moreDialogHtml();
      case 'saveTemplate': return saveTemplateDialogHtml();
      case 'confirm': return confirmDialogHtml(d);
      case 'shortcuts': return shortcutsDialogHtml();
      case 'support': return supportDialogHtml();
      default: return dlgHeader('提示', '') + '<div class="dialog-body"><p>未定义的对话框。</p></div>';
    }
  }
  function confirmDialogHtml(d) {
    const data = d.data || {};
    return dlgHeader(e(data.title || '请确认'), '', { eyebrow: data.eyebrow || '请确认' }) +
      '<div class="dialog-body"><div class="confirm-body"><span class="confirm-ic ' + (data.tone || '') + '">' + ic(data.icon || 'alert') + '</span><div class="confirm-text">' + (data.html || '<p>' + e(data.message || '') + '</p>') + '</div></div></div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="confirm-cancel">' + e(data.cancelLabel || '取消') + '</button>' +
      '<button type="button" class="btn ' + (data.tone === 'danger' ? 'btn-danger' : 'btn-primary') + '" data-act="confirm.go" data-fkey="confirm-ok">' + e(data.confirmLabel || '确认') + '</button></div>';
  }

  function sitePickerDialogHtml() {
    const cards = SFPE.SITE_ORDER.map(function (id) {
      const s = APP.data[id];
      const editable = isEditableSite(s);
      const sourceOnly = isSourceOnlySite(s);
      const current = id === APP.siteId;
      return '<button type="button" class="site-pick' + (current ? ' is-current' : '') + '" data-act="site.choose" data-site="' + id + '" data-fkey="site-pick-' + id + '">' +
        '<span class="site-pick-ic">' + ic(sourceOnly ? 'code' : (editable ? 'globe' : 'lock')) + '</span>' +
        '<span class="site-pick-main"><span class="site-pick-top"><strong>' + e(s.name) + '</strong>' + levelChip(s.level, s.levelName) + (current ? '<span class="chip chip-ok">当前活动站点</span>' : '') + '</span>' +
        '<span class="site-pick-desc">' + e(s.desc) + ' · ' + e(s.framework) + '</span>' +
        '<span class="site-pick-meta">' + (editable ? s.pages.length + ' 个页面 · ' + (sourceOnly ? (s.legacyTemplate ? '旧模板降级：仅源码/CSS' : 'L2b：仅源码/CSS') : '可区块编辑') : (s.level === 'L3' ? '仅识别 · 只读说明（不读写文件）' : '不支持视觉编辑（只读说明）')) + ' · ' + e(s.path) + '</span></span>' +
        '<span class="site-pick-arrow">' + ic('chevronRight') + '</span></button>';
    }).join('');
    return dlgHeader('选择要编辑的站点', '一次只编辑一个活动站点；多站点数据各自独立保存。切换前若有未保存修改，会提示保存或保留为本地草稿。', { eyebrow: 'SITE CONTEXT' }) +
      '<div class="dialog-body"><div class="site-pick-list">' + cards + '</div>' +
      '<p class="tiny">原型提示：站点列表为本地假数据；无站点时真实实现会引导回 SiteForge 创建或导入站点。</p></div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="site-pick-close">关闭</button></div>';
  }

  function switchHtml(act, attrs, on, label, fkey) {
    return '<button type="button" class="switch' + (on ? ' is-on' : '') + '" role="switch" aria-checked="' + !!on + '" data-act="' + act + '" ' + attrs + ' aria-label="' + e(label) + '" data-fkey="' + e(fkey) + '"><span class="switch-thumb"></span></button>';
  }
  function demoDialogHtml() {
    const s = APP.sim;
    const inWs = APP.route.name === 'workspace';
    const editable = isEditableSite(currentSite());
    const ext = APP.externalDisk;
    const stored = APP.startupDraft[APP.siteId];
    const draftText = stored ? '检测到本地草稿（' + currentSite().name + '，保存于 ' + fmtTime(stored.savedAt) + '）' : (Object.keys(APP.startupDraft).length ? '其他站点存在本地草稿（' + Object.keys(APP.startupDraft).map(function (id) { return APP.data[id].name; }).join('、') + '）' : '当前没有待恢复的本地草稿');
    return dlgHeader('场景模拟 · 原型演示控制台', '这些开关用于模拟真实实现中的系统状态。原型不发起真实网络请求；所有状态都只存在于当前页面内存中。', { eyebrow: 'DEMO CONTROLS' }) +
      '<div class="dialog-body demo-body" data-dlg-scroll="demo">' +
      '<section class="demo-section"><div class="demo-row"><div class="demo-text"><strong>模拟断网（离线）</strong><p>离线时仍可编辑并自动保存本地草稿；保存、预览构建、模板导入暂停并说明原因。关闭开关会触发重连检查：不自动覆盖磁盘，由你确认后保存。</p></div>' + switchHtml('demo.toggle', 'data-key="offline"', s.offline, '模拟断网（离线）', 'demo-offline') + '</div>' +
      (s.offline ? '<button type="button" class="btn btn-sm" data-act="sim.reconnect" data-fkey="demo-reconnect">' + ic('refresh') + ' 模拟恢复连接并检查草稿</button>' : '') + '</section>' +
      '<section class="demo-section"><div class="demo-text"><strong>站点任务锁（SiteForge 构建 / 部署）</strong><p>占用站点时，编辑器允许继续编辑与本地草稿，但禁止保存落盘与预览构建，并显示明确说明。</p></div>' +
      '<div class="seg seg-full" role="group" aria-label="模拟站点任务">' + [['', '空闲'], ['build', '正在构建'], ['deploy', '正在部署']].map(function (t) {
        const on = (s.task || '') === t[0];
        return '<button type="button" class="' + (on ? 'is-active' : '') + '" aria-pressed="' + on + '" data-act="demo.task" data-value="' + t[0] + '" data-fkey="demo-task-' + (t[0] || 'idle') + '">' + t[1] + '</button>';
      }).join('') + '</div>' +
      (s.task ? '<button type="button" class="btn btn-sm" data-act="sim.finishTask" data-fkey="demo-finish">' + ic('check') + ' 模拟任务完成，解除站点锁</button>' : '') + '</section>' +
      '<section class="demo-section"><div class="demo-row"><div class="demo-text"><strong>其他标签页持有可写锁（当前只读）</strong><p>同一站点同一时刻只允许一个可写的页面编辑器会话。只读时编辑区不可操作，可通过顶部提示条「接管编辑」接管，原标签页转为只读并保留草稿。</p></div>' + switchHtml('demo.toggle', 'data-key="readonly"', s.readonly, '其他标签页持有可写锁', 'demo-readonly') + '</div>' +
      (s.readonly ? '<button type="button" class="btn btn-sm" data-act="sim.takeover" data-fkey="demo-takeover">' + ic('lock') + ' 接管编辑</button>' : '') + '</section>' +
      '<section class="demo-section"><div class="demo-row"><div class="demo-text"><strong>外部文件修改（文件监听冲突）</strong><p>模拟在编辑器打开文件后，磁盘文件被 VS Code 等外部程序修改：约 1.5 秒内被文件监听标记；保存时阻止静默覆盖并展示差异与处理选项。' + (inWs ? '' : '（请先进入一个页面）') + '</p></div><button type="button" class="btn btn-sm" data-act="sim.external" data-fkey="demo-external"' + (!inWs || ext || !editable || s.readonly ? ' disabled' : '') + '>' + ic('alert') + ' 模拟外部修改当前页面</button></div>' +
      (ext ? '<div class="demo-inline-info">' + ic('info') + ' 当前待处理：' + e(ext.file) + '（来自 ' + e(ext.source) + '，' + fmtTime(ext.time) + '）<button type="button" class="link-btn" data-act="conflict.open" data-fkey="demo-conflict">查看差异并处理</button></div>' : '') + '</section>' +
      '<section class="demo-section"><div class="demo-row"><div class="demo-text"><strong>下一次预览构建失败</strong><p>模拟缺少依赖导致构建失败：展示失败阶段、错误摘要与日志；草稿与源文件保持不变，可重试。</p></div>' + switchHtml('demo.toggle', 'data-key="previewFail"', s.previewFail, '下一次预览构建失败', 'demo-previewfail') + '</div></section>' +
      '<section class="demo-section"><div class="demo-text"><strong>本地草稿与离开保护（X3 / FR-45）</strong><p>' + e(draftText) + '。草稿保存在浏览器 localStorage（键名前缀 <code>sfpe-proto:draft:</code>），输入停顿约 1 秒后写入；有未保存修改时刷新/关闭标签页会触发浏览器原生 <code>beforeunload</code> 尽力提示（浏览器可能不显示，不作可靠拦截承诺），同时草稿在页面隐藏/卸载前尽力同步写入，重新打开后可「恢复草稿 / 丢弃草稿」。应用内切换页面/站点/离开编辑器有确认；不承诺拦截浏览器后退/前进。</p></div>' +
      '<button type="button" class="btn btn-sm" data-act="demo.clearDrafts" data-fkey="demo-cleardrafts">' + ic('trash') + ' 清除本机全部草稿</button></section>' +
      '<section class="demo-section demo-danger"><div class="demo-text"><strong>重置全部演示数据</strong><p>恢复初始站点、模板库、快照与草稿，并清空模拟状态。只影响本原型的内存与 <code>sfpe-proto:</code> 本地键，不会触碰任何真实 SiteForge 数据。</p></div>' +
      '<button type="button" class="btn btn-sm btn-danger-ghost" data-act="demo.reset" data-fkey="demo-reset">' + ic('refresh') + ' 重置演示数据</button></section>' +
      '</div>' +
      '<div class="dialog-foot"><span class="tiny">提示：先完成一次编辑并点「保存」，再到「部署」视图体验 SiteForge 的构建与部署（模拟）。</span><button type="button" class="btn btn-primary" data-act="dialog.close" data-fkey="demo-close">完成</button></div>';
  }

  function leaveDialogHtml(d) {
    const hash = d.data && d.data.hash ? d.data.hash : '#/dashboard';
    const target = parseRoute(hash);
    const site = currentSite(), page = currentPage();
    let label = '离开当前页面';
    if (target.name === 'workspace') {
      const ts = APP.data[target.siteId];
      const tp = ts && ts.pages ? ts.pages.find(function (p) { return p.id === target.pageId; }) : null;
      label = '前往「' + (tp ? tp.name : '页面') + '」';
    } else if (target.name === 'list') label = '返回页面列表';
    else label = '离开编辑工作区';
    const files = isEditableSite(site) ? SFPE.changedFiles(site, APP.savedBase[APP.siteId]) : [];
    const reasons = saveBlockReasons();
    const draftNote = APP.draftPending ? '正在保存本地草稿…' : (APP.draftSavedAt[APP.siteId] ? '草稿已本地保存（' + fmtTime(APP.draftSavedAt[APP.siteId]) + '）' : '草稿将在离开前自动保存到本地');
    return dlgHeader('离开前，有未保存的修改', label + '前请确认如何处理当前页面的修改。', { eyebrow: 'LEAVE GUARD' }) +
      '<div class="dialog-body">' +
      '<div class="leave-card"><div class="leave-row"><span class="muted">当前页面</span><strong>' + e(page ? page.name : '') + '</strong><code class="file-chip">' + e(page ? page.file : '') + '</code></div>' +
      '<div class="leave-row"><span class="muted">可能改写的文件</span><span>' + files.map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join(' ') + '</span></div>' +
      '<div class="leave-row"><span class="muted">本地草稿</span><span>' + e(draftNote) + '</span></div></div>' +
      '<p class="notice-soft">' + ic('info') + '<span>只有「保存并离开」会把修改写入站点源文件；选择「直接离开」时修改仍保留在本地草稿中，下次打开站点可恢复。</span></p>' +
      '<p class="notice-soft">' + ic('globe') + '<span>离开保护口径（X3）：应用内切换页面/站点/离开编辑器需确认；刷新或关闭标签页采用浏览器原生 <code>beforeunload</code> <strong>尽力提示</strong>（浏览器可能不显示，不作可靠拦截承诺）+ 草稿实时落盘 + 重开恢复；不承诺拦截浏览器后退/前进。</span></p>' +
      '</div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="leave.stay" data-fkey="leave-stay">留下继续编辑</button>' +
      '<div class="foot-group"><button type="button" class="btn" data-act="leave.discard" data-fkey="leave-discard">直接离开（保留草稿）</button>' +
      '<button type="button" class="btn btn-primary" data-act="leave.save" data-fkey="leave-save"' + (reasons.length || APP.saving ? ' disabled title="' + e(reasons.length ? reasons[0].text : '正在保存中') + '"' : '') + '>' + ic('save') + ' 保存并离开</button></div></div>';
  }

  function importDialogHtml() {
    const wiz = APP.ui.importWizard || { step: 'choose', pkgId: null, importedId: null };
    if (wiz.step === 'choose') {
      const pkgs = SFPE.DEMO_PACKAGES.map(function (p) {
        return '<button type="button" class="pkg-card" data-act="import.pick" data-pkg="' + p.id + '" data-fkey="pkg-' + p.id + '">' +
          '<span class="pkg-ic ' + (p.valid ? 'ok' : 'bad') + '">' + ic(p.valid ? 'upload' : 'alert') + '</span>' +
          '<span class="pkg-main"><strong>' + e(p.label) + '</strong><span class="pkg-meta"><code>' + e(p.file) + '</code> · ' + e(p.size) + '</span><span class="pkg-desc">' + e(p.summary) + '</span></span>' +
          '<span class="chip ' + (p.valid ? 'chip-ok' : 'chip-danger') + '">' + (p.valid ? '预检将通过' : '预检将拒绝') + '</span></button>';
      }).join('');
      return dlgHeader('导入外部模板（SiteForge v1 受限模板包）', '已确认口径（D2 / T8）：只接受 <strong>SiteForge v1 受限本地模板包</strong>（本地 .zip 或文件夹，≤10 MB）导入本地模板库，不直接导入任意网页主题或现有主题，不做 URL / 在线市场 / Git 抓取。原型内置演示包用于展示导入成功与校验不通过等状态。', { eyebrow: 'IMPORT TEMPLATE' }) +
        '<div class="dialog-body" data-dlg-scroll="import">' +
        '<div class="risk-box">' + ic('shield') + '<div><strong>格式与版权风险提示</strong><p>只导入你信任并拥有使用权的模板与素材；模板包视为不可信输入：不执行其中任何代码、不联网抓取；预检不通过时站点文件与模板库零改动。因使用来源不明的模板产生的版权或许可纠纷由导入者自行承担。</p></div></div>' +
        '<h3 class="dlg-section-title">模板包规范（SiteForge v1 受限格式，D2 / T8 已确认）</h3><ul class="rule-list">' + SFPE.IMPORT_RULES.map(function (r) { return '<li>' + ic('check') + '<span>' + e(r) + '</span></li>'; }).join('') + '</ul>' +
        '<h3 class="dlg-section-title">选择演示模板包</h3><div class="pkg-list">' + pkgs + '</div>' +
        '<p class="tiny">原型说明：不读取真实文件；演示包的预检结果由原型自带预检（<code>SFPE.precheckTemplatePackage</code>）按 v1 规则实际计算（manifest 字段/scope/files、路径安全、文件类型、大小、单根片段与 data-sf-block-type、禁止 data-sf-block/data-sf-bind、受限 CSS 选择器/消毒、tokens），不是硬编码。真实的完整预检（ZIP 解析、SHA-256 哈希、压缩炸弹、内容敏感扫描等）由后端实现完成；模板包内图片/字体资产写入站点为 P1，MVP 不写入任何站点资产。</p>' +
        '</div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="import-cancel">取消</button></div>';
    }
    const pkg = SFPE.DEMO_PACKAGES.find(function (p) { return p.id === wiz.pkgId; });
    if (!pkg) { APP.ui.importWizard = { step: 'choose', pkgId: null, importedId: null }; return importDialogHtml(); }
    if (wiz.step === 'precheck') {
      const existing = pkg.valid && APP.templates.some(function (t) { return t.id === pkg.template.id; });
      const checks = pkg.valid
        ? '<h3 class="dlg-section-title">预检执行项（原型预检实际通过）</h3><ul class="rule-list">' + (pkg.checks || []).map(function (r) { return '<li class="ok">' + ic('check') + '<span>' + e(r) + '</span></li>'; }).join('') + '</ul>'
        : '<h3 class="dlg-section-title">预检未通过项（原型预检实际检出）</h3><ul class="error-list">' + (pkg.errors || []).map(function (err) { return '<li>' + ic('x') + '<span>' + e(err) + '</span></li>'; }).join('') + '</ul>';
      return dlgHeader('模板包预检', '导入前在不写入任何站点文件的前提下完成结构与安全检查。', { eyebrow: 'PRECHECK' }) +
        '<div class="dialog-body" data-dlg-scroll="import">' +
        '<div class="pkg-summary"><span class="pkg-ic ' + (pkg.valid ? 'ok' : 'bad') + '">' + ic(pkg.valid ? 'upload' : 'alert') + '</span><div><strong>' + e(pkg.label) + '</strong><span class="pkg-meta"><code>' + e(pkg.file) + '</code> · ' + e(pkg.size) + '</span><p>' + e(pkg.summary) + '</p></div></div>' +
        (pkg.files ? '<div class="apply-files"><h3 class="dlg-section-title">包内文件清单（原型示意）</h3><ul class="file-list">' + pkg.files.map(function (f) { return '<li><code class="file-chip">' + e(f) + '</code></li>'; }).join('') + '</ul></div>' : '') +
        (pkg.valid
          ? '<div class="check-result ok">' + ic('check') + '<span>预检通过：SiteForge v1 受限包（T8 规则自检通过），可以导入本地模板库（尚未写入任何站点文件）</span></div>'
          : '<div class="check-result bad">' + ic('x') + '<span>预检未通过：已拒绝导入，站点文件与模板库零改动</span></div>') +
        checks +
        (existing ? '<p class="notice-soft warn">' + ic('info') + '<span>同名模板已存在于本地模板库；确认导入会覆盖同名模板，不影响已保存的站点文件。</span></p>' : '') +
        (pkg.valid ? '<p class="tiny">导入后仅加入本地模板库；应用模板前会展示将改写的文件清单并自动生成快照。应用时只替换可替换的静态视觉区块（Hero / 引用 / CTA）；受保护/动态区块（导航、页脚、文章列表、文章标题区、正文、画廊）不会被替换。合规片段的 <code>blocks/*.html</code> 以单根元素声明 <code>data-sf-block-type</code>、仅含 <code>data-sf-field</code> 与 <code>sf-*</code> 类；主题 CSS 选择器仅使用 <code>[data-sf-block-type="…"]</code>/<code>[data-sf-block="…"]</code>/<code>.sf-*</code>。</p>' : '<p class="tiny">模板包未被写入模板库；修复上述问题后可重新选择导入。非法模板不会导致站点文件或模板库任何变化。</p>') +
        '</div><div class="dialog-foot"><button type="button" class="btn" data-act="import.back" data-fkey="imp-back">' + ic('chevronLeft') + ' 返回重新选择</button>' +
        '<div class="foot-group"><button type="button" class="btn btn-ghost" data-act="dialog.close" data-fkey="imp-cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="import.confirm" data-fkey="imp-confirm"' + (pkg.valid ? '' : ' disabled') + '>' + ic('upload') + ' ' + (existing ? '覆盖导入到模板库' : '确认导入到模板库') + '</button></div></div>';
    }
    if (wiz.step === 'done') {
      const tpl = findTemplate(wiz.importedId);
      if (!tpl) { APP.ui.importWizard = { step: 'choose', pkgId: null, importedId: null }; return importDialogHtml(); }
      return dlgHeader('导入完成', '', { eyebrow: 'IMPORTED' }) +
        '<div class="dialog-body">' +
        '<div class="done-card"><span class="done-ic">' + ic('check') + '</span><h3>已导入「' + e(tpl.name) + '」到本地模板库</h3>' +
        '<p>来源：<code>' + e(tpl.source || '') + '</code>' + (tpl.author ? ' · 作者：' + e(tpl.author) : '') + (tpl.version ? ' · v' + e(tpl.version) : '') + (tpl.license ? ' · 许可：' + e(tpl.license) : '') + '</p></div>' +
        '<ul class="rule-list"><li class="ok">' + ic('check') + '<span>仅加入本地模板库，未改写任何站点文件、未写入任何站点图片/字体资产</span></li><li class="ok">' + ic('check') + '<span>应用前会展示将改写的文件清单并自动生成快照，可撤销/回滚；整站应用更新主题令牌/模板样式与标记区块，「仅当前页面」只替换标记区块（不含 tokens/theme）</span></li><li class="ok">' + ic('check') + '<span>可在「模板」→「已导入」中删除（P1 示意）；删除不影响已保存的站点文件</span></li></ul>' +
        '</div><div class="dialog-foot"><button type="button" class="btn" data-act="import.closeDone" data-fkey="imp-done">完成</button>' +
        (currentPage() ? '<div class="foot-group"><button type="button" class="btn" data-act="template.preview" data-id="' + e(tpl.id) + '" data-fkey="imp-preview">' + ic('eye') + ' 立即预览</button><button type="button" class="btn btn-primary" data-act="template.apply" data-id="' + e(tpl.id) + '" data-fkey="imp-apply">' + ic('spark') + ' 立即应用</button></div>' : '') +
        '</div>';
    }
    APP.ui.importWizard = { step: 'choose', pkgId: null, importedId: null };
    return importDialogHtml();
  }

  function templateApplyDialogHtml(d) {
    const tpl = findTemplate(d.data && d.data.templateId);
    const site = currentSite(), page = currentPage();
    if (!tpl || !site || !page) return dlgHeader('模板不存在', '') + '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close">关闭</button></div>';
    const scope = APP.ui.tplApplyScope === 'page' ? 'page' : 'site';
    const replaceNamesOf = function (p) {
      return (p.blocks || []).filter(function (b) { return tpl.blocks && tpl.blocks[b.type] && !SFPE.isProtectedBlockType(b.type); }).map(function (b) { return b.name; });
    };
    const pageReplaceDesc = function (p) {
      const names = replaceNamesOf(p);
      return names.length ? '标记区块替换（' + names.join('、') + '）+ 区块样式' : '区块样式（无可替换的静态视觉区块）';
    };
    const pageReplaceable = replaceNamesOf(page);
    let filesHtml = '';
    let impact = '';
    if (scope === 'site') {
      filesHtml = site.pages.map(function (p) { return '<li><code class="file-chip">' + e(p.file) + '</code><span>' + e(pageReplaceDesc(p)) + (p.kind === 'layout' ? '（共享布局，影响全站文章页）' : '') + '</span></li>'; }).join('') +
        '<li><code class="file-chip">' + e(site.cssFile) + '</code><span>主题变量（tokens）+ 模板样式（theme.css），整站共享；MVP 无页面级主题覆盖（X1）</span></li>';
      impact = '整站 ' + site.pages.length + ' 个页面 + 整站主题令牌/模板样式；受保护/动态区块（导航、页脚、文章列表、文章标题区、正文、画廊）不会被替换，主题不做页面级覆盖。';
    } else {
      filesHtml = '<li><code class="file-chip">' + e(page.file) + '</code><span>' + e(pageReplaceDesc(page)) + '（仅本页；不含 tokens/theme）</span></li>';
      impact = '仅当前页面「' + page.name + '」的可替换标记区块；整站主题令牌、模板样式与其他页面不受影响；受保护/动态区块不会被替换。' + (pageReplaceable.length ? '' : ' 注意：当前页面仅包含受保护/动态区块，仅当前页面应用可能没有可替换内容。');
    }
    const t8line = tpl.t8Ok === true ? ' · T8 自检通过（片段单根 + data-sf-block-type、无 data-sf-block/data-sf-bind；CSS 仅 [data-sf-block-type]/[data-sf-block]/.sf-* 选择器）' : (tpl.t8Ok === false ? ' · T8 自检未通过（仅示意模板；真实实现会在导入/应用前拒绝）' : '');
    const manifestLine = '<p class="tiny">模板包（SiteForge v1 受限格式）：' + (tpl.version ? 'v' + e(tpl.version) + ' · ' : '') + (tpl.license ? '许可 ' + e(tpl.license) + ' · ' : '') + (tpl.author ? '作者 ' + e(tpl.author) + ' · ' : '') + (tpl.source ? '来源 ' + e(tpl.source) : '内置模板') + t8line + '；只替换可替换的静态视觉区块（Hero / 引用 / CTA）。</p>';
    return dlgHeader('应用模板：' + e(tpl.name), e(tpl.desc), { eyebrow: 'APPLY TEMPLATE' }) +
      '<div class="dialog-body" data-dlg-scroll="tplapply">' +
      '<div class="apply-tpl-top">' + templateThumbHtml(tpl) + '<div><strong>' + e(tpl.name) + ' · ' + e(tpl.en) + '</strong><p class="muted">' + e(tpl.mood || '') + '</p><p class="tiny">模板只作用于视觉层：整站应用 = 主题令牌 + 模板样式 + 标记区块；仅当前页面 = 仅标记区块替换（不含 tokens/theme）。不替换受保护/正文承载区块，不改写文章正文、frontmatter、构建/部署配置与依赖。</p></div></div>' +
      '<fieldset class="scope-set"><legend>应用范围</legend>' +
      '<label class="scope-opt' + (scope === 'site' ? ' is-active' : '') + '"><input type="radio" name="tpl-scope" value="site" data-act="template.chooseScope" data-scope="site"' + (scope === 'site' ? ' checked' : '') + '><span><strong>整站应用</strong><em>更新整站主题令牌与模板样式 + 所有页面的标记区块（区块样式 + 标记区块替换）</em></span></label>' +
      '<label class="scope-opt' + (scope === 'page' ? ' is-active' : '') + '"><input type="radio" name="tpl-scope" value="page" data-act="template.chooseScope" data-scope="page"' + (scope === 'page' ? ' checked' : '') + '><span><strong>仅当前页面（标记区块替换）</strong><em>只替换「' + e(page.name) + '」的可替换标记区块（Hero / 引用 / CTA），不含 tokens/theme；其他页面与整站主题不变</em></span></label>' +
      '</fieldset>' +
      '<div class="apply-files"><h3 class="dlg-section-title">将改写的文件</h3><ul class="file-list">' + filesHtml + '</ul>' +
      '<p class="impact-line">' + ic('alert') + ' <strong>影响范围：</strong>' + e(impact) + '</p></div>' +
      manifestLine +
      '<div class="notice-soft">' + ic('shield') + '<span>应用前会自动为将被改写的文件生成快照（存于数据目录，不写入站点仓库，不依赖 .git）；应用后可通过提示条的「撤销」或「版本历史」回滚。受保护/动态区块（' + Object.keys(SFPE.TEMPLATE_PROTECTED).map(function (k) { return blockTypeLabel(k); }).join('、') + '）不会被替换（B-05）。</span></div>' +
      '</div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="tpl-cancel">取消</button>' +
      '<button type="button" class="btn btn-primary" data-act="template.confirmApply" data-scope="' + scope + '" data-fkey="tpl-apply-ok">' + ic('spark') + ' 应用模板并生成快照</button></div>';
  }

  function templatePreviewDialogHtml(d) {
    const tpl = findTemplate(d.data && d.data.templateId);
    const site = currentSite(), page = currentPage();
    if (!tpl || !site || !page) return dlgHeader('模板不存在', '') + '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close">关闭</button></div>';
    const probeSite = C(APP.data[APP.siteId]);
    const probePage = probeSite.pages.find(function (p) { return p.id === page.id; });
    SFPE.applyTemplate(probeSite, probePage, tpl, 'site');
    const doc = SFPE.renderTemplatePreviewDoc(probeSite, probePage);
    return dlgHeader('模板预览：' + e(tpl.name), '按「整站应用」预览当前页面效果（含主题令牌与模板样式；不写入任何文件）。确认后可在应用对话框选择「整站应用」或「仅当前页面（只替换标记区块，不含 tokens/theme）」。', { eyebrow: 'PREVIEW TEMPLATE' }) +
      '<div class="dialog-body">' +
      '<div class="tpl-preview-meta"><span class="chip">' + e(tpl.en) + '</span><span class="chip">' + e(tpl.mood || '') + '</span><span class="chip">整站应用预览</span><span class="chip">' + ic('shield') + ' 无脚本沙箱</span><span class="chip">' + ic('eye') + ' 仅预览，未写入文件</span></div>' +
      '<div class="tpl-preview-frame-wrap"><iframe class="tpl-preview-frame" title="模板预览：' + e(tpl.name) + '（无脚本沙箱 iframe：sandbox 不含 allow-scripts / allow-same-origin）" sandbox="" srcdoc="' + e(doc) + '"></iframe></div>' +
      '<p class="tiny"><strong>模板预览沙箱（R-05 / 技术方案 §7.4）：</strong>iframe 使用无脚本沙箱 <code>sandbox=""</code>（不含 <code>allow-scripts</code>、不含 <code>allow-same-origin</code>，opaque origin）+ <code>srcdoc</code>；文档内附带生产同款模板预览 CSP <code>default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:</code>，不执行脚本、不联网。原型以 <code>srcdoc</code> 内 meta CSP 近似生产约束，生产由服务端响应头/只读模板预览路由下发。模板预览文档不包含任何脚本；受保护/动态区块（导航、页脚、文章列表、文章标题区、正文、画廊）不会被模板替换（B-05）。</p>' +
      '</div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="tpl-prev-close">关闭</button>' +
      '<div class="foot-group"><button type="button" class="btn btn-primary" data-act="template.apply" data-id="' + e(tpl.id) + '" data-fkey="tpl-prev-apply">' + ic('spark') + ' 应用此模板…</button></div></div>';
  }

  function conflictDialogHtml() {
    const ext = externalForCurrentPage();
    const site = currentSite(), page = currentPage();
    if (!ext || !page) {
      return dlgHeader('冲突已不存在', '') + '<div class="dialog-body"><p>当前页面没有待处理的外部修改。</p></div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="cf-close">关闭</button></div>';
    }
    const mySource = SFPE.renderPageBody(site, page);
    const diskPage = ext.diskSite.pages.find(function (p) { return p.id === ext.pageId; });
    const diskSource = diskPage ? SFPE.renderPageBody(ext.diskSite, diskPage) : '';
    const rows = SFPE.compactDiff(SFPE.diffLines(mySource, diskSource), 2);
    const diffHtml = rows.map(function (r) {
      if (r.tag === 'gap') return '<div class="diff-row diff-gap"><span class="diff-text">' + e(r.text) + '</span></div>';
      return '<div class="diff-row diff-' + r.tag + '"><span class="diff-sign">' + (r.tag === 'mine' ? '−' : r.tag === 'disk' ? '+' : ' ') + '</span><span class="diff-text">' + e(r.text) + '</span></div>';
    }).join('');
    return dlgHeader('检测到外部文件修改', '文件监听在约 1.5 秒内标记了该文件；保存前再次比对基线，<strong>不会静默覆盖</strong>磁盘内容。请选择处理方式：', { eyebrow: 'CONFLICT · 保存被阻止' }) +
      '<div class="dialog-body" data-dlg-scroll="conflict">' +
      '<div class="conflict-meta"><div><span class="muted">文件</span><code class="file-chip">' + e(ext.file) + '</code></div><div><span class="muted">外部来源</span><strong>' + e(ext.source) + '</strong></div><div><span class="muted">时间</span><strong>' + fmtFull(ext.time) + '</strong></div><div><span class="muted">页面</span><strong>' + e(ext.pageName) + '</strong></div></div>' +
      '<div class="diff-legend"><span class="diff-key mine">− 我的版本（编辑器内，未保存）</span><span class="diff-key disk">+ 磁盘最新（外部修改）</span><span class="muted small">仅显示差异附近 2 行上下文</span></div>' +
      '<div class="diff-box" data-dlg-scroll="conflict-diff" tabindex="0" role="region" aria-label="我的修改与磁盘最新的差异">' + diffHtml + '</div>' +
      (!isDirty(APP.siteId) ? '<p class="notice-soft">' + ic('info') + '<span>当前编辑器里还没有未保存的修改：建议直接「采用磁盘版本」载入最新内容；若选择覆盖，会用编辑器中的版本恢复并覆盖外部修改（需再次确认，可回滚）。</span></p>' : '') +
      '<div class="conflict-options">' +
      '<button type="button" class="conflict-option" data-act="conflict.resolve" data-choice="disk" data-fkey="cf-disk"><span class="co-ic">' + ic('download') + '</span><strong>采用磁盘版本</strong><span>载入磁盘最新内容；你当前的修改会保留为「冲突副本」，可在版本历史中找回。草稿不会静默丢失。</span></button>' +
      '<button type="button" class="conflict-option" data-act="conflict.resolve" data-choice="overwrite" data-fkey="cf-overwrite"><span class="co-ic">' + ic('save') + '</span><strong>保留我的修改并覆盖磁盘版本</strong><span>保存时会再次确认；保存前自动快照磁盘版本（含外部修改），保存后可一键回滚。</span></button>' +
      '<button type="button" class="conflict-option" data-act="conflict.resolve" data-choice="draft" data-fkey="cf-draft"><span class="co-ic">' + ic('history') + '</span><strong>仅保存到本地草稿</strong><span>暂不写入站点；冲突保持待处理，稍后可继续查看差异并处理。</span></button>' +
      '<button type="button" class="conflict-option" data-act="conflict.resolve" data-choice="merge" data-fkey="cf-merge"><span class="co-ic">' + ic('code') + '</span><strong>在源码面板手动合并</strong><span>打开 HTML 源码，对照磁盘最新版本合并后应用，再经确认覆盖保存。</span></button>' +
      '</div>' +
      '</div>' +
      '<div class="dialog-foot"><span class="tiny">冲突处理前不会写入任何文件。关闭对话框 = 保留冲突待处理。</span><button type="button" class="btn" data-act="dialog.close" data-fkey="cf-close">暂不处理</button></div>';
  }
  function conflictConfirmDialogHtml() {
    const ext = externalForCurrentPage();
    if (!ext) return dlgHeader('冲突已不存在', '') + '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close">关闭</button></div>';
    return dlgHeader('确认覆盖磁盘版本？', '文件在编辑器打开后被外部程序修改过。保存将用你在编辑器中的版本覆盖磁盘上的外部修改。', { eyebrow: 'CONFIRM OVERWRITE' }) +
      '<div class="dialog-body"><div class="confirm-body"><span class="confirm-ic danger">' + ic('alert') + '</span><div class="confirm-text">' +
      '<p>文件：<code class="file-chip">' + e(ext.file) + '</code>（外部来源：' + e(ext.source) + ' · ' + fmtTime(ext.time) + '）</p>' +
      '<p>保存前会自动生成快照，其中包含磁盘上的外部修改；保存后可在「版本历史」中一键回滚到磁盘版本。你的草稿不会因此丢失。</p>' +
      '</div></div></div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="conflict.cancelOverwrite" data-fkey="cf-ow-cancel">取消</button>' +
      '<button type="button" class="btn btn-danger" data-act="conflict.confirmOverwrite" data-fkey="cf-ow-ok">' + ic('save') + ' 确认覆盖并保存</button></div>';
  }

  function historyDialogHtml() {
    const site = currentSite();
    if (!isEditableSite(site)) {
      return dlgHeader('版本历史', '') + '<div class="dialog-body">' + emptyStateHtml('history', '此站点没有版本快照', '当前站点不支持视觉编辑，不会产生页面编辑快照。', '') + '</div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="hist-close">关闭</button></div>';
    }
    ensureInitialSnapshot(APP.siteId);
    const snaps = APP.snapshots[APP.siteId] || [];
    const curJson = JSON.stringify(APP.data[APP.siteId]);
    const list = snaps.map(function (s) {
      const same = JSON.stringify(s.data) === curJson;
      return '<div class="hist-row' + (same ? ' is-current' : '') + '">' +
        '<div class="hist-main"><div class="hist-top"><strong>' + e(s.reason) + '</strong><span class="hist-time">' + ic('clock') + ' ' + fmtFull(s.time) + '</span>' + (same ? '<span class="chip chip-ok">与当前编辑状态一致</span>' : '') + '</div>' +
        '<div class="hist-files">' + (s.files || []).map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join('') + '</div></div>' +
        '<div class="hist-actions"><button type="button" class="btn btn-sm" data-act="history.rollback" data-id="' + e(s.id) + '" data-fkey="hist-rb-' + e(s.id) + '"' + (same ? ' disabled title="当前编辑状态与该快照一致"' : '') + '>' + ic('history') + ' 回滚到此版本</button></div></div>';
    }).join('');
    const copies = APP.conflictCopies.filter(function (c) { return c.siteId === APP.siteId; });
    const copyHtml = copies.length
      ? '<h3 class="dlg-section-title">' + ic('copy') + ' 冲突副本（采用磁盘版本时保留的「我的修改」）</h3><div class="copy-list">' + copies.map(function (c) {
        return '<div class="copy-row"><div><strong>' + e(c.pageName) + ' · ' + fmtFull(c.time) + '</strong><span class="muted small"><code class="file-chip">' + e(c.file) + '</code></span></div><button type="button" class="btn btn-sm" data-act="history.restoreCopy" data-id="' + e(c.id) + '" data-fkey="copy-' + e(c.id) + '">' + ic('history') + ' 恢复为编辑内容</button></div>';
      }).join('') + '</div>'
      : '';
    const draft = APP.startupDraft[APP.siteId];
    return dlgHeader('版本历史', '每次保存与模板应用前都会自动生成快照（不写入站点仓库、不依赖 .git）；回滚前还会为当前状态再建一次快照。', { eyebrow: 'VERSION HISTORY · ' + e(site.name) }) +
      '<div class="dialog-body" data-dlg-scroll="history">' +
      '<div class="hist-current">' + ic('info') + '<span>当前编辑状态：<strong>' + (isDirty(APP.siteId) ? '有未保存修改' : '已保存到站点') + '</strong> · 本地草稿：' + (draft ? '待恢复（保存于 ' + fmtTime(draft.savedAt) + '）' : (APP.draftSavedAt[APP.siteId] ? '已保存 ' + fmtTime(APP.draftSavedAt[APP.siteId]) : '无')) + ' · 快照 ' + snaps.length + ' 个</span></div>' +
      '<div class="hist-list">' + list + '</div>' +
      '<p class="tiny">保留策略（已确认 D7 / X6）：每站点保留最近 20 个快照且不少于 30 天；快照存于数据目录 <code>~/.siteforge/page-editor/sites/&lt;siteId&gt;/snapshots/</code>（不写入站点仓库；MVP 不做站点内可携带副本）。原型中快照保存在内存，刷新后重置。</p>' +
      copyHtml +
      '</div><div class="dialog-foot"><span class="tiny">回滚等同于写回旧内容，需要联网、无任务锁、非只读，并会自动为当前状态再快照。</span><button type="button" class="btn" data-act="dialog.close" data-fkey="hist-close">关闭</button></div>';
  }
  function rollbackDialogHtml(d) {
    const snap = (APP.snapshots[APP.siteId] || []).find(function (s) { return s.id === (d.data && d.data.snapId); });
    if (!snap) return dlgHeader('快照不存在', '') + '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close">关闭</button></div>';
    const reasons = saveBlockReasons();
    return dlgHeader('回滚到此版本？', '将把当前站点恢复到该快照的内容，相当于把旧内容写回站点源文件。', { eyebrow: 'ROLLBACK' }) +
      '<div class="dialog-body"><div class="leave-card"><div class="leave-row"><span class="muted">快照</span><strong>' + e(snap.reason) + '</strong></div><div class="leave-row"><span class="muted">时间</span><span>' + fmtFull(snap.time) + '</span></div><div class="leave-row"><span class="muted">涉及文件</span><span>' + (snap.files || []).map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join(' ') + '</span></div></div>' +
      '<p class="notice-soft">' + ic('shield') + '<span>回滚前会自动为当前状态再创建一个「回滚前自动快照」，因此可以再次回滚回来。当前未保存的修改会先保存在该快照中（不丢失）。</span></p>' +
      (reasons.length ? '<p class="notice-soft warn">' + ic('alert') + '<span>' + e(reasons[0].text) + '</span></p>' : '') +
      '</div><div class="dialog-foot"><button type="button" class="btn" data-act="editor.history" data-fkey="rb-back">' + ic('chevronLeft') + ' 返回版本历史</button>' +
      '<button type="button" class="btn btn-primary" data-act="history.confirmRollback" data-id="' + e(snap.id) + '" data-fkey="rb-ok"' + (reasons.length ? ' disabled' : '') + '>' + ic('history') + ' 确认回滚</button></div>';
  }

  function previewDialogHtml() {
    const p = APP.preview;
    if (p.status === 'running') {
      const elapsed = ((Date.now() - p.startedAt) / 1000).toFixed(1);
      return dlgHeader('预览构建中', '正在对当前编辑状态（含未保存修改）执行真实构建的模拟：在隔离工作区副本中构建（T4），不写正式源文件、站点 node_modules 与 lockfile；依赖在隔离工作区准备或复用，缺失时报错（T5-B）。', { eyebrow: 'PREVIEW BUILD' }) +
        '<div class="dialog-body" data-dlg-scroll="preview" id="pv-live">' +
        '<div class="build-card">' +
        '<div class="build-top"><span class="build-status">' + ic('spinner', 'spin') + ' <strong id="pv-current-step">' + e(PREVIEW_STEPS[p.currentStep].label) + '</strong></span><span class="build-elapsed" id="pv-elapsed" aria-live="off">已用时 ' + elapsed + ' 秒</span></div>' +
        '<div class="progress" id="pv-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p.progress + '" aria-label="预览构建进度"><span id="pv-progress-bar" style="width:' + p.progress + '%"></span></div>' +
        '<ol class="build-steps" id="pv-steps">' + previewStepsHtml(p) + '</ol>' +
        '<pre class="build-log" id="pv-log" tabindex="0" aria-label="预览构建日志">' + e(p.logs.length ? p.logs.join('\n') : '等待构建输出…') + '</pre>' +
        '</div>' +
        (p.sourceDirtyAtStart ? '<p class="notice-soft warn">' + ic('info') + '<span>源码面板中有未应用的修改：本次预览基于当前画布/主题状态，不包含源码框里尚未应用的文本。</span></p>' : '') +
        '<p class="tiny">构建期间可点击「后台运行」并继续编辑草稿（编辑器不会阻塞）；完成后会在顶部提示。结果以构建开始时的编辑状态为准。保存不会自动触发构建（D6）；正式构建仍由 SiteForge 执行且只读已保存内容。</p>' +
        '</div><div class="dialog-foot"><button type="button" class="btn" data-act="preview.cancel" data-fkey="pv-cancel">' + ic('x') + ' 取消构建</button>' +
        '<button type="button" class="btn btn-primary" data-act="preview.background" data-fkey="pv-bg">' + ic('play') + ' 后台运行，继续编辑</button></div>';
    }
    if (p.status === 'failed') {
      const steps = previewStepsHtml(p);
      return dlgHeader('预览构建失败', '失败阶段：检查隔离工作区依赖（模拟缺少依赖，T5-B）· 用时 ' + p.duration + ' 秒。草稿与站点源文件保持不变，可重试。', { eyebrow: 'PREVIEW FAILED' }) +
        '<div class="dialog-body" data-dlg-scroll="preview">' +
        '<div class="build-card failed">' +
        '<div class="build-top"><span class="build-status bad">' + ic('x') + ' <strong>构建失败</strong></span><span class="build-elapsed">' + e(p.file) + '</span></div>' +
        '<div class="error-banner">' + ic('alert') + '<div><strong>错误摘要</strong><span>' + e(p.error || '构建命令返回非零退出码') + '</span></div></div>' +
        '<ol class="build-steps">' + steps + '</ol>' +
        '<pre class="build-log" data-dlg-scroll="preview-log" tabindex="0" aria-label="预览构建失败日志">' + e(p.logs.join('\n')) + '</pre>' +
        '</div>' +
        '<ul class="rule-list"><li class="ok">' + ic('check') + '<span>隔离工作区已丢弃，站点源文件、node_modules 与 lockfile 未变化</span></li><li class="ok">' + ic('check') + '<span>本地草稿保留，可继续编辑后重试</span></li><li class="ok">' + ic('check') + '<span>预览失败不会当作保存失败，也不影响已保存内容；预览缺依赖时不会在站点目录安装</span></li></ul>' +
        '<p class="tiny">真实实现（T5-B）：预览依赖在隔离工作区准备或复用；缺失时直接报错并提示先回 SiteForge 构建，不写站点依赖。构建命令上限 20 分钟，并可跳转任务日志。</p>' +
        '</div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="pv-close">关闭</button>' +
        '<button type="button" class="btn btn-primary" data-act="preview.retry" data-fkey="pv-retry">' + ic('refresh') + ' 重试构建</button></div>';
    }
    const dirtyNow = isEditableSite(currentSite()) && isDirty(APP.siteId);
    const staleNote = p.changedDuring || p.stale;
    return dlgHeader('预览构建成功', '基于 ' + fmtTime(p.startedAt) + ' 的编辑状态完成真实构建（模拟）· 用时 ' + p.duration + ' 秒 · 产物 <code>dist/index.html</code>。', { eyebrow: 'PREVIEW READY' }) +
      '<div class="dialog-body" data-dlg-scroll="preview">' +
      '<div class="tpl-preview-meta"><span class="chip chip-ok">' + ic('check') + ' 构建成功</span><span class="chip">' + e(p.pageName) + ' · ' + e(p.file) + '</span><span class="chip">' + ic('shield') + ' 源文件未被修改</span><span class="chip">' + ic('lock') + ' 独立预览沙箱隔离</span></div>' +
      (staleNote ? '<p class="notice-soft warn">' + ic('alert') + '<span>构建开始后你又修改了内容：当前预览基于构建开始时的状态，可能已过期，重新构建可查看最新效果。</span></p>' : '') +
      '<p class="notice-soft">' + ic('info') + '<span>打开方式（X2 / FR-52）：MVP 构建成功后在<strong>新标签页（noopener）</strong>打开独立真实预览；本对话框内嵌预览仅用于原型评审，内嵌预览与预览内视口切换列 P1。桌面/平板/手机视口切换由编辑态画布承担（FR-28，需求优先级 P1，原型已演示）。</span></p>' +
      '<p class="notice-soft">' + ic('globe') + '<span>外链口径（T10 / X4 / FR-93）：真实预览是用户站点自身产物，允许加载用户站点源码自带的外部资源（沿用现有 <code>/preview</code> 行为，不新增屏蔽）；<strong>编辑器自身代码</strong>不发起任何第三方请求。</span></p>' +
      '<div class="preview-frame-wrap"><iframe class="preview-frame" title="独立预览：' + e(p.pageName) + '（沙箱隔离）" sandbox="allow-scripts" srcdoc="' + e(p.doc) + '"></iframe></div>' +
      '<p class="tiny">独立预览以 sandbox iframe 呈现（opaque origin，父页面不读取其 DOM）；与编辑态画布使用同一份编辑数据。原型中构建为模拟过程（隔离工作区副本，不写正式源文件、node_modules 与 lockfile）；真实实现产物经新预览路由 <code>/page-editor-preview/&lt;siteId&gt;/&lt;previewId&gt;/…</code> 提供，与现有 <code>/preview</code> 同等 sandbox 隔离。</p>' +
      '</div><div class="dialog-foot"><button type="button" class="btn" data-act="preview.retry" data-fkey="pv-retry">' + ic('refresh') + ' 重新构建</button>' +
      '<div class="foot-group"><button type="button" class="btn" data-act="preview.newTab" data-fkey="pv-newtab">' + ic('external') + ' 在新标签页打开（MVP 方式）</button>' +
      (dirtyNow ? '<button type="button" class="btn" data-act="preview.save" data-fkey="pv-save">' + ic('save') + ' 保存到站点</button>' : '') +
      '<button type="button" class="btn btn-primary" data-act="dialog.close" data-fkey="pv-close">关闭，继续编辑</button></div></div>';
  }

  function saveSuccessDialogHtml(d) {
    const data = d.data || { files: [], time: Date.now() };
    return dlgHeader('已保存到站点源文件', '写入成功（模拟）：已生成保存前快照并原子写入以下文件。', { eyebrow: 'SAVED · ' + fmtTime(data.time) }) +
      '<div class="dialog-body">' +
      '<div class="save-files">' + (data.files || []).map(function (f) { return '<code class="file-chip">' + ic('check') + ' ' + e(f) + '</code>'; }).join('') + '</div>' +
      '<ul class="rule-list">' +
      '<li class="ok">' + ic('shield') + '<span>保存前快照已生成，可在「版本历史」中一键回滚到保存前状态。</span></li>' +
      (data.overwritten ? '<li class="ok">' + ic('alert') + '<span>本次保存覆盖了磁盘上的外部修改；快照中保留了含外部修改的磁盘版本，可回滚找回。</span></li>' : '') +
      '<li class="ok">' + ic('info') + '<span>保存<strong>不会自动触发构建或部署</strong>；部署仍由 SiteForge 负责，未保存草稿不会进入正式构建。</span></li>' +
      '<li class="ok">' + ic('check') + '<span>本地草稿已清理；当前编辑状态与站点源文件一致。</span></li>' +
      '</ul></div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="editor.history" data-fkey="save-history">' + ic('history') + ' 版本历史</button>' +
      '<div class="foot-group"><button type="button" class="btn" data-act="dialog.close" data-fkey="save-stay">继续编辑</button>' +
      '<button type="button" class="btn btn-primary" data-act="save.gotoDeploy" data-fkey="save-deploy">' + ic('rocket') + ' 去 SiteForge 构建与部署</button></div></div>';
  }

  function reconnectDialogHtml() {
    const site = currentSite();
    const editable = isEditableSite(site);
    const files = editable ? SFPE.changedFiles(site, APP.savedBase[APP.siteId]) : [];
    const ext = externalForCurrentPage();
    return dlgHeader('已恢复连接 · 同步离线期间的草稿', '网络已恢复。离线期间的修改已保存在本地草稿中；重新连接后不会自动覆盖磁盘，也不会静默丢弃草稿。', { eyebrow: 'BACK ONLINE' }) +
      '<div class="dialog-body">' +
      '<div class="leave-card"><div class="leave-row"><span class="muted">站点</span><strong>' + e(site.name) + '</strong></div>' +
      '<div class="leave-row"><span class="muted">待保存文件</span><span>' + (files.length ? files.map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join(' ') : '没有需要保存的修改') + '</span></div>' +
      '<div class="leave-row"><span class="muted">本地草稿</span><span>已保存在浏览器本地' + (APP.draftSavedAt[APP.siteId] ? '（' + fmtTime(APP.draftSavedAt[APP.siteId]) + '）' : '') + '</span></div></div>' +
      (ext ? '<p class="notice-soft warn">' + ic('alert') + '<span>磁盘上的 <code>' + e(ext.file) + '</code> 在你离线期间被外部修改过：点击「检查并保存」后会先进入冲突处理，不会覆盖你的修改。</span></p>' : '') +
      '<ul class="rule-list"><li class="ok">' + ic('check') + '<span>保存前重新做冲突检查（基线比对）</span></li><li class="ok">' + ic('check') + '<span>由你逐个确认后再写入站点源文件</span></li><li class="ok">' + ic('check') + '<span>不自动重试覆盖磁盘，不静默丢弃草稿</span></li></ul>' +
      '<p class="tiny">若服务曾重启导致会话失效，真实实现会提示刷新；草稿仍保留在本地，刷新后可恢复。</p>' +
      '</div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="rc-later">稍后处理</button>' +
      '<button type="button" class="btn btn-primary" data-act="reconnect.confirm" data-fkey="rc-save"' + (files.length ? '' : ' disabled') + '>' + ic('check') + ' 检查并保存到站点</button></div>';
  }

  function moreDialogHtml() {
    const dirty = isEditableSite(currentSite()) && isDirty(APP.siteId);
    const items = [
      { act: 'editor.history', icon: 'history', title: '版本历史与回滚', desc: '查看保存/模板应用前的快照，一键回滚；查看冲突副本。' },
      { act: 'editor.saveTemplate', icon: 'copy', title: '另存为我的模板（P1 示意）', desc: '把当前整站主题变量、模板样式、区块样式与可替换标记区块片段保存到本地模板库。' },
      { act: 'save.gotoDeploy', icon: 'rocket', title: '去 SiteForge 构建与部署', desc: '页面编辑器只负责保存；部署仍由 SiteForge 负责。' },
      { act: 'editor.discardChanges', icon: 'undo', title: '放弃未保存的修改', desc: dirty ? '恢复到上次保存到站点的状态（可撤销）；本地草稿会被清除。' : '当前没有未保存的修改。', disabled: !dirty },
      { act: 'editor.shortcuts', icon: 'command', title: '键盘快捷键与可访问性', desc: '查看关键键盘路径与操作说明。' },
      { act: 'support.open', icon: 'shield', title: '支持层级与视觉层边界', desc: 'L1 / L1-old / L2a / L2b / L3 / L4 已确认口径、可编辑/只读文件范围。' },
      { act: 'about.open', icon: 'info', title: '关于这个概念原型', desc: '原型范围、数据说明与不发起网络请求的承诺。' }
    ];
    return dlgHeader('更多操作', '当前页面：' + (currentPage() ? e(currentPage().name) : '') + ' · ' + (currentPage() ? e(currentPage().file) : ''), { eyebrow: 'MORE' }) +
      '<div class="dialog-body"><div class="menu-list">' + items.map(function (it) {
        return '<button type="button" class="menu-item" data-act="' + it.act + '" data-fkey="more-' + it.act.replace(/\./g, '-') + '"' + (it.disabled ? ' disabled' : '') + '>' + ic(it.icon) + '<span><strong>' + e(it.title) + '</strong><em>' + e(it.desc) + '</em></span>' + ic('chevronRight') + '</button>';
      }).join('') + '</div></div><div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="more-close">关闭</button></div>';
  }
  function saveTemplateDialogHtml() {
    const page = currentPage();
    const def = '我的风格 · ' + (page ? page.name : '');
    return dlgHeader('另存为我的模板（P1 示意）', '把当前视觉风格保存到本地模板库（原型保存在内存中，刷新后重置）。「我的模板」与模板库管理属需求 P1，原型仅作交互示意。', { eyebrow: 'SAVE AS TEMPLATE' }) +
      '<div class="dialog-body"><div class="field"><label for="tpl-name">模板名称</label><input id="tpl-name" type="text" maxlength="24" value="' + e(def) + '" data-autofocus data-fkey="tpl-name-input"></div>' +
      '<p class="notice-soft">' + ic('info') + '<span>将保存：当前整站主题变量（' + e(page ? SFPE.effectiveTokens(currentSite()).accent : '') + ' 主色等）、模板样式、当前页面各区块类型的样式预设与可替换标记区块片段（Hero / 引用 / CTA）；不含受保护/动态区块。不会保存文章内容。</span></p></div>' +
      '<div class="dialog-foot"><button type="button" class="btn" data-act="dialog.close" data-fkey="tpl-save-cancel">取消</button>' +
      '<button type="button" class="btn btn-primary" data-act="saveTemplate.confirm" data-fkey="tpl-save-ok">' + ic('check') + ' 保存模板</button></div>';
  }
  function shortcutsDialogHtml() {
    const rows = [
      ['Ctrl + S', '保存到站点源文件（在工作区且无对话框时）'],
      ['Ctrl + Z', '撤销上次编辑（焦点不在输入框 / 源码框时；输入框内为原生撤销）'],
      ['Ctrl + Shift + Z / Ctrl + Y', '重做'],
      ['Esc', '关闭对话框；无对话框时取消区块选择'],
      ['Tab / Shift + Tab', '在侧栏、工具栏、结构树、属性面板与对话框之间移动焦点'],
      ['Enter / Space', '激活按钮；在画布 iframe 内选中聚焦的区块（区块可 Tab 聚焦）'],
      ['结构树 ↑ ↓ 按钮', '非拖拽的区块排序方式；也可在右侧「区块操作」中上移 / 下移'],
      ['拖动结构树条目', '拖拽排序区块（鼠标操作的补充，不替代按钮）'],
      ['撤销成功提示', '顶部 Toast 通过 aria-live 播报；状态变化同时用文字 + 颜色 / 图标表达']
    ];
    return dlgHeader('键盘快捷键与可访问性', '阶段 1 可访问性基线：语义化控件、可见焦点、非拖拽的排序替代路径、文字+图标双通道状态。完整 WCAG 2.2 AA 审计与屏幕阅读器实测为下一阶段（团队建议）。', { eyebrow: 'KEYBOARD & A11Y' }) +
      '<div class="dialog-body" data-dlg-scroll="shortcuts"><table class="shortcut-table"><thead><tr><th scope="col">按键</th><th scope="col">作用</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td><kbd>' + e(r[0]) + '</kbd></td><td>' + e(r[1]) + '</td></tr>'; }).join('') +
      '</tbody></table><p class="tiny"><strong>画布机制口径（I-01 / A-01，Phase 0 已同步）</strong>：生产设计为 <code>sandbox="allow-same-origin"</code>（<strong>无 allow-scripts</strong>）+ 严格 CSP 的同源沙箱 iframe，由父页面读写 DOM、注入骨架/CSS（Phase 0 在 Chrome/Edge 已实测：DOM 读写、媒体查询、hidden 覆盖、选中覆盖与事件委托）。本原型为离线直接打开（file:// / 静态服务器、无服务端 CSP 注入）改用 <code>sandbox="allow-scripts"</code> + <code>postMessage</code> 桥（opaque origin，父页面不读取其 DOM）演示交互，<strong>仅为原型模拟，不代表生产实现，也不以原型替代 Phase 0 结论或扩大已验证范围</strong>。</p>' +
      '<p class="tiny">P1 标注（M-05）：撤销/重做（FR-27）、编辑态画布视口切换（FR-28 / X2）、模板库筛选/删除/「另存为我的模板」（FR-31 等）在需求 v0.2 中为 P1 或团队建议，原型已演示但不构成 MVP 承诺。</p></div>' +
      '<div class="dialog-foot"><button type="button" class="btn btn-primary" data-act="dialog.close" data-fkey="shortcuts-close">知道了</button></div>';
  }
  function supportDialogHtml() {
    const rows = [
      ['L1', '完整支持（模板 v2）', '新建内置 Astro 模板 v2 站点（data-sf-* 标记、sf-contract:1、sf-custom.css；及结构相同的模板衍生站点）', '区块可视化编辑 + 模板应用 + HTML/CSS 源码 + 整站主题变量 + 预览/保存/回滚。MVP 验收基准。示例：山间笔记。'],
      ['L1-old', '旧模板降级', '旧版内置 Astro 模板站点（无 sf-contract:1 标记；现有内置模板站点大概率属于此类）', '源码（.astro 模板主体，frontmatter 只读）+ CSS + 预览 + 保存/回滚；不提供区块可视化与模板应用；「升级标记」列 P1（升级前先快照，T2）。示例：山间旧站。'],
      ['L2a', '其他 Astro（收窄）', '其他 Astro 项目', '源码 + CSS/token + 预览 + 保存/回滚；区块可视化与模板应用需项目自带 sf-contract:1。'],
      ['L2b', '静态 HTML（收窄）', '普通静态 HTML/CSS 项目（根目录含 index.html）', 'MVP 仅源码 + CSS/主题 token（:root 变量）+ 预览 + 保存/回滚；启发式区块编辑与模板应用列 P1（X5），当前不提供。示例：陶土工作室。'],
      ['L3', '仅识别 · 只读说明', 'Hexo、Hugo、VitePress、Docusaurus、Gatsby 等', 'MVP 仅识别并说明不可视觉编辑的原因，不读取也不写入任何文件；主题 CSS/源码编辑列 P1 再评估（T3）。示例：竹影博客。'],
      ['L4', '不支持', '组件驱动 SPA、仅产物目录等无法定位页面/样式的项目', '明确提示不支持及原因，不读写任何文件；仍可回 SiteForge 正常使用。示例：林间作品集。']
    ];
    return dlgHeader('支持层级与视觉层边界', '已确认口径（D4 / T2 / T3 / X5，用户 2026-12-16 按推荐确认）：界面必须明确标注当前站点/页面的实际支持程度，不支持时只读而非静默降级或猜测写入；MVP 验收以 L1 模板 v2 为准。', { eyebrow: 'SUPPORT LEVELS' }) +
      '<div class="dialog-body" data-dlg-scroll="support"><table class="support-table"><thead><tr><th scope="col">层级</th><th scope="col">说明</th><th scope="col">项目类型</th><th scope="col">支持内容</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + levelChip(r[0], r[1]) + '</td><td><strong>' + e(r[1]) + '</strong></td><td>' + e(r[2]) + '</td><td>' + e(r[3]) + '</td></tr>'; }).join('') +
      '</tbody></table>' +
      '<div class="scope-cols"><div class="scope-col"><h4>' + ic('check') + ' 可编辑（视觉层白名单）</h4><ul><li>页面与布局模板文件：<code>src/pages/*.astro</code>、<code>src/layouts/*.astro</code>、静态 <code>.html</code>（按层级）</li><li>样式文件与 CSS 变量 / token：<code>src/styles/*.css</code>、<code>sf-custom.css</code> 托管段（主题仅整站生效，无页面级覆盖，X1）</li><li>视觉站点信息：标题、简介、导航、页脚、品牌（白名单字段）</li><li>模板包导入：仅接受 SiteForge v1 受限本地模板包（中性 HTML 区块 + tokens + 受限 CSS + manifest；无 JS/.astro/外链/站点资产；不做 URL/市场抓取）；仅 L1 模板 v2 站点可应用（T8）</li></ul></div>' +
      '<div class="scope-col"><h4>' + ic('lock') + ' 只读 / 不可编辑</h4><ul><li>文章 Markdown 正文与 frontmatter 业务字段</li><li>构建/部署配置：<code>package.json</code>、lockfile、<code>astro.config.*</code>、<code>src/site.config.mjs</code>、<code>src/content.config.ts</code>、<code>.github/workflows/*</code>、<code>scripts/</code></li><li>依赖与工具目录、构建产物、<code>.git/</code>、<code>.siteforge/</code></li><li>密钥与敏感文件：<code>secrets.json</code>、<code>.env*</code>、<code>*.key</code>、<code>.ssh/</code> 等</li></ul></div></div>' +
      '<p class="tiny">本期后置字段：TOML、复杂 YAML、未知/嵌套字段、日期时区、多语言字段——不解析、不改写、原样保留（沿用现有字段推断规则）。</p></div>' +
      '<div class="dialog-foot"><button type="button" class="btn btn-primary" data-act="dialog.close" data-fkey="support-close">知道了</button></div>';
  }

  /* ==========================================================================
     站点切换与重置
     ========================================================================== */
  function chooseSite(siteId) {
    if (!APP.data[siteId]) return;
    closeDialog(true);
    const target = '#/editor/' + siteId;
    if (APP.route.name === 'workspace' && siteId === APP.siteId) return;
    if (APP.route.name === 'workspace' && isEditableSite(currentSite()) && isDirty(APP.siteId)) {
      openDialog({ kind: 'leave', size: 'sm', data: { hash: target } });
      return;
    }
    flushDraftIfPending();
    if (location.hash === target) handleRouteChange();
    else location.hash = target;
  }
  function resetDemo() {
    if (APP.ui.saveTimer) { window.clearTimeout(APP.ui.saveTimer); APP.ui.saveTimer = null; }
    if (APP.ui.draftTimer) { window.clearTimeout(APP.ui.draftTimer); APP.ui.draftTimer = null; }
    if (APP.ui.listTimer) { window.clearTimeout(APP.ui.listTimer); APP.ui.listTimer = null; }
    if (APP.ui.canvasTimer) { window.clearTimeout(APP.ui.canvasTimer); APP.ui.canvasTimer = null; }
    if (APP.preview.ticker) { window.clearInterval(APP.preview.ticker); APP.preview.ticker = null; }
    (APP.preview.timers || []).forEach(function (t) { window.clearTimeout(t); });
    clearDeployTimers();
    SFPE.SITE_ORDER.forEach(function (id) { storeRemove(draftKey(id)); });
    APP.data = C(initialSites);
    APP.savedBase = C(initialSites);
    APP.templates = C(SFPE.TEMPLATES);
    APP.snapshots = {};
    APP.conflictCopies = [];
    APP.externalDisk = null;
    APP.conflictAcknowledged = false;
    APP.startupDraft = {};
    APP.draftSavedAt = {};
    APP.draftPending = false;
    APP.saving = false;
    APP.pendingAfterSave = null;
    APP.undoCoalesce = null;
    APP.history = {};
    APP.lastSave = null;
    APP.preview = emptyPreview();
    APP.deploy = emptyDeploy();
    APP.sim = { offline: false, task: null, previewFail: false, readonly: false };
    APP.siteId = 'shanjian';
    APP.route = { name: 'dashboard' };
    APP.ui.selectedBlockId = null;
    APP.ui.hoverBlockId = '';
    APP.ui.sourceMode = false;
    APP.ui.sourceDraft = null;
    APP.ui.mergeContext = null;
    APP.ui.sourceNote = '';
    APP.ui.editorTab = 'structure';
    APP.ui.inspectorTab = 'props';
    APP.ui.tplFilter = 'all';
    APP.ui.device = 'desktop';
    APP.ui.zoomMode = 'fit';
    APP.ui.importWizard = null;
    APP.ui.listLoading = false;
    APP.ui.iframeReady = false;
    APP.ui.iframe = null;
    APP.ui.dialog = null;
    APP.ui.pendingTab = null;
    const root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
    if (location.hash === '#/editor/shanjian') handleRouteChange();
    else location.hash = '#/editor/shanjian';
    renderSidebar();
    renderTopbar();
    toast('已重置全部演示数据（站点、模板库、快照与草稿）', { kind: 'ok' });
  }

  /* ==========================================================================
     事件动作表（data-act）
     ========================================================================== */
  const ACTIONS = {
    'skip.view': function () {
      const v = document.getElementById('view');
      if (v) v.focus();
    },
    'nav': function (el) { if (el.dataset.href) requestGo(el.dataset.href); },
    'theme.toggle': function () { toggleTheme(); },
    'site.open': function () { openDialog({ kind: 'sitePicker', size: 'md' }); },
    'site.choose': function (el) { chooseSite(el.dataset.site); },
    'dialog.close': function () { closeDialog(); },
    'dialog.backdrop': function (el, ev) { if (ev.target === el) closeDialog(); },
    'confirm.go': function () {
      const d = APP.ui.dialog;
      if (!d || !d.data || typeof d.data.onConfirm !== 'function') { closeDialog(true); return; }
      const fn = d.data.onConfirm;
      closeDialog(true);
      fn();
    },
    'toast.custom': function (el) {
      const key = el.dataset.toastKey;
      const fn = toastActionMap[key];
      removeToast(el);
      if (typeof fn === 'function') { try { fn(); } catch (err) { /* ignore */ } }
    },
    'toast.dismiss': function (el) { removeToast(el); },

    /* ---- 编辑器工具栏 ---- */
    'editor.tab': function (el) {
      APP.ui.editorTab = el.dataset.tab || 'structure';
      renderLeftPanel();
    },
    'editor.inspectorTab': function (el) {
      APP.ui.inspectorTab = el.dataset.tab || 'props';
      renderInspector();
    },
    'editor.device': function (el) {
      APP.ui.device = el.dataset.device || 'desktop';
      renderCanvasBar();
      updateCanvasFrame();
      announce('画布设备宽度：' + deviceInfo(APP.ui.device).width + ' 像素');
    },
    'editor.zoom': function (el) {
      APP.ui.zoomMode = el.dataset.mode || 'fit';
      renderCanvasBar();
      updateCanvasFrame();
      const stage = document.getElementById('canvas-stage');
      if (stage) stage.scrollLeft = 0;
      announce('画布缩放：' + Math.round(APP.ui.zoom * 100) + '%');
    },
    'editor.viewMode': function (el) { setSourceMode(el.dataset.mode === 'source' ? 'source' : 'visual'); },
    'editor.sourceTab': function (el) { APP.ui.sourceTab = el.dataset.tab === 'css' ? 'css' : 'html'; renderSourcePanel(); },
    'editor.applySource': function () { applySource(); },
    'editor.resetSource': function () { resetSourceDraft(); },
    'editor.undo': function () { undo(); },
    'editor.redo': function () { redo(); },
    'editor.save': function () { performSave(); },
    'editor.preview': function () { startPreviewBuild(); },
    'editor.deselect': function () { selectBlock(null); },
    'editor.more': function () { openDialog({ kind: 'more', size: 'sm' }); },
    'editor.history': function () { openDialog({ kind: 'history', size: 'lg' }); },
    'editor.saveTemplate': function () { openDialog({ kind: 'saveTemplate', size: 'sm' }); },
    'editor.shortcuts': function () { openDialog({ kind: 'shortcuts', size: 'lg' }); },
    'support.open': function () { openDialog({ kind: 'support', size: 'xl' }); },
    'about.open': function () {
      openDialog({
        kind: 'confirm', size: 'sm',
        data: {
          title: '关于这个概念原型', eyebrow: 'ABOUT THIS PROTOTYPE', icon: 'info', tone: '', confirmLabel: '知道了', cancelLabel: '关闭', onConfirm: function () { },
          html: '<p><strong>SiteForge 页面编辑器 · 概念原型 v0.2（非上线功能）</strong></p><p>用于交互评审：所有页面、站点、模板、构建与部署均为本地假数据与 JavaScript 模拟；不连接真实后端、不发起任何网络请求、不修改任何真实文件。</p><p>设计依据：需求确认单 <code>docs/page-editor/requirements.md</code>（v0.2 定稿回填）。用户已于 2026-12-16 按推荐确认 D1–D9、T1–T10、X1–X6；本原型同步 v0.2 口径：主题令牌/模板仅整站生效（无页面级主题覆盖）、模板包仅接受 SiteForge v1 受限格式、L1-old 旧模板站点降级、L2b 收窄为源码/CSS、L3 只读说明、预览以新标签页（noopener）打开、刷新/关闭采用 beforeunload 尽力提示 + 草稿恢复、真实预览允许用户站点自身外链。</p><p class="muted">画布机制（I-01）：生产设计＝Phase 0 已实测的同源无脚本沙箱 iframe（sandbox="allow-same-origin"，父页写 DOM）；本原型为离线直接打开，采用 sandbox="allow-scripts" + postMessage 桥模拟交互，不代表生产实现，也不替代 Phase 0 结论。</p><p class="muted">已保存状态、快照与已导入模板不会跨刷新保留；仅「本地草稿」写入浏览器 localStorage（键名前缀 <code>sfpe-proto:</code>），用于演示刷新后恢复草稿。撤销/重做、画布视口切换、模板库管理/「另存为我的模板」等为需求 P1 的示意，不构成 MVP 承诺。</p>'
        }
      });
    },
    'editor.gotoSource': function () { closeDialog(true); setSourceMode('source'); },
    'editor.discardChanges': function () {
      if (blockedReadonly()) return;
      const site = currentSite();
      const files = isEditableSite(site) ? SFPE.changedFiles(site, APP.savedBase[APP.siteId]) : [];
      openDialog({
        kind: 'confirm', size: 'sm',
        data: {
          title: '放弃未保存的修改？', eyebrow: 'DISCARD CHANGES', tone: 'danger', icon: 'alert', confirmLabel: '放弃修改',
          html: '<p>将把当前站点恢复到上次保存到站点的状态，并清除本地草稿。</p><p class="muted">涉及文件：' + (files.map(function (f) { return '<code class="file-chip">' + e(f) + '</code>'; }).join(' ') || '—') + '。</p><p class="muted">放弃后仍可在本页面通过撤销（Ctrl+Z）找回本次修改。</p>',
          onConfirm: discardUnsavedChanges
        }
      });
    },

    /* ---- 区块 ---- */
    'block.select': function (el) { selectBlock(el.dataset.id, { scroll: true }); },
    'block.add': function (el) { addBlock(el.dataset.type); },
    'block.move': function (el) { moveBlock(el.dataset.id, Number(el.dataset.dir)); },
    'block.delete': function (el) { deleteBlock(el.dataset.id); },
    'block.duplicate': function (el) { duplicateBlock(el.dataset.id); },
    'block.toggleHidden': function (el) { toggleHidden(el.dataset.id); },
    'block.setStyle': function (el) { setBlockStyle(el.dataset.key, el.dataset.value == null ? '' : el.dataset.value); },

    /* ---- 模板 ---- */
    'tpl.filter': function (el) { APP.ui.tplFilter = el.dataset.filter || 'all'; renderLeftPanel(); },
    'template.preview': function (el) { openTemplatePreview(el.dataset.id); },
    'template.apply': function (el) { openTemplateApply(el.dataset.id); },
    'template.chooseScope': function (el) {
      APP.ui.tplApplyScope = el.dataset.scope === 'page' ? 'page' : 'site';
      refreshDialog();
    },
    'template.confirmApply': function (el) { applyTemplateConfirmed(el.dataset.scope === 'page' ? 'page' : 'site'); },
    'template.delete': function (el) {
      const tpl = findTemplate(el.dataset.id);
      if (!tpl) return;
      openDialog({
        kind: 'confirm', size: 'sm',
        data: {
          title: '删除模板「' + e(tpl.name) + '」？', eyebrow: 'DELETE TEMPLATE', tone: 'danger', icon: 'trash', confirmLabel: '删除模板',
          html: '<p>将把该模板从本地模板库移除。已经应用到站点的样式已经写入站点文件，不会因此改变。</p>',
          onConfirm: function () {
            APP.templates = APP.templates.filter(function (t) { return t.id !== tpl.id; });
            renderLeftPanel();
            toast('已删除模板「' + tpl.name + '」；已保存的站点文件不受影响', { kind: 'info' });
          }
        }
      });
    },

    /* ---- 导入向导 ---- */
    'import.open': function () {
      if (!isEditableSite(currentSite())) { toast('当前站点不支持视觉编辑，无法打开模板导入', { kind: 'info' }); return; }
      if (isSourceOnlySite(currentSite())) { toast(sourceOnlyReason(currentSite()) + ' 模板导入在当前站点不可用', { kind: 'info' }); return; }
      APP.ui.importWizard = { step: 'choose', pkgId: null, importedId: null };
      openDialog({ kind: 'import', size: 'lg' });
    },
    'import.pick': function (el) {
      const wiz = APP.ui.importWizard;
      if (!wiz) return;
      wiz.pkgId = el.dataset.pkg;
      wiz.step = 'precheck';
      refreshDialog();
    },
    'import.back': function () {
      const wiz = APP.ui.importWizard;
      if (!wiz) return;
      wiz.step = 'choose';
      wiz.pkgId = null;
      refreshDialog();
    },
    'import.confirm': function () {
      const wiz = APP.ui.importWizard;
      if (!wiz) return;
      const pkg = SFPE.DEMO_PACKAGES.find(function (p) { return p.id === wiz.pkgId; });
      if (!pkg || !pkg.valid) return;
      const tpl = C(pkg.template);
      tpl.importedAt = Date.now();
      tpl.source = pkg.file;
      tpl.tag = '已导入';
      tpl.t8Ok = !!pkg.valid;
      const idx = APP.templates.findIndex(function (t) { return t.id === tpl.id; });
      if (idx >= 0) APP.templates[idx] = tpl; else APP.templates.push(tpl);
      wiz.step = 'done';
      wiz.importedId = tpl.id;
      refreshDialog();
      if (APP.route.name === 'workspace' && APP.ui.editorTab === 'templates') renderLeftPanel();
      announce('已导入模板「' + tpl.name + '」到本地模板库');
    },
    'import.closeDone': function () {
      closeDialog(true);
      APP.ui.importWizard = null;
      if (APP.route.name === 'workspace') {
        APP.ui.editorTab = 'templates';
        APP.ui.tplFilter = 'all';
        renderLeftPanel();
      }
    },
    'saveTemplate.confirm': function () { saveTemplateConfirmed(); },

    /* ---- 草稿 ---- */
    'draft.restore': function (el) { restoreDraft(el.dataset.site); },
    'draft.discard': function (el) {
      const siteId = el.dataset.site;
      const draft = APP.startupDraft[siteId];
      if (!draft) return;
      openDialog({
        kind: 'confirm', size: 'sm',
        data: {
          title: '丢弃本地草稿？', eyebrow: 'DISCARD DRAFT', tone: 'danger', icon: 'trash', confirmLabel: '丢弃草稿',
          html: '<p>将删除保存于 ' + fmtTime(draft.savedAt) + ' 的本地草稿。站点源文件与版本快照不受影响，此操作不可撤销。</p>',
          onConfirm: function () { doDiscardDraft(siteId); }
        }
      });
    },

    /* ---- 页面列表 / 部署 ---- */
    'page.open': function (el) {
      if (el.dataset.tab) APP.ui.pendingTab = el.dataset.tab;
      requestGo('#/editor/' + APP.siteId + '/' + el.dataset.page);
    },
    'list.rescan': function () {
      const site = currentSite();
      if (!isEditableSite(site)) return;
      startListLoading(700, { toast: '已重新扫描站点：识别到 ' + site.pages.length + ' 个可视觉编辑页面；未保存草稿与外部修改提示已保留' });
      announce('正在重新扫描站点文件…');
    },
    'deploy.build': function () { startDeployBuild(); },
    'deploy.deploy': function () { startDeployDeploy(); },
    'deploy.reset': function () {
      clearDeployTimers();
      APP.deploy = emptyDeploy();
      if (APP.route.name === 'deploy') renderView();
      toast('已重置部署演示状态', { kind: 'info' });
    },

    /* ---- 保存流 ---- */
    'save.gotoDeploy': function () { closeDialog(true); requestGo('#/deploy'); },
    'leave.stay': function () { closeDialog(); },
    'leave.discard': function () {
      const d = APP.ui.dialog;
      const hash = d && d.data ? d.data.hash : '#/dashboard';
      flushDraftIfPending();
      closeDialog(true);
      if (location.hash === hash) handleRouteChange(); else location.hash = hash;
    },
    'leave.save': function () {
      const d = APP.ui.dialog;
      const hash = d && d.data ? d.data.hash : '#/dashboard';
      closeDialog(true);
      APP.pendingAfterSave = hash;
      performSave();
    },

    /* ---- 冲突 ---- */
    'conflict.open': function () { openConflictDialog(); },
    'conflict.resolve': function (el) { resolveConflict(el.dataset.choice); },
    'conflict.confirmOverwrite': function () { closeDialog(true); performSave({ overwriteConfirmed: true }); },
    'conflict.cancelOverwrite': function () {
      APP.conflictAcknowledged = false;
      closeDialog(true);
      renderBanners();
      toast('已取消覆盖：冲突仍待处理', { kind: 'info' });
    },

    /* ---- 版本历史 ---- */
    'history.rollback': function (el) { openDialog({ kind: 'rollback', size: 'sm', data: { snapId: el.dataset.id } }); },
    'history.confirmRollback': function (el) { doRollback(el.dataset.id); },
    'history.restoreCopy': function (el) { restoreConflictCopy(el.dataset.id); },

    /* ---- 预览 ---- */
    'preview.open': function () { openPreviewDialog(); },
    'preview.background': function () { closeDialog(true); toast('预览构建在后台继续；完成后会在顶部提示（可点「打开预览」）', { kind: 'info' }); if (APP.route.name === 'workspace') renderToolbar(); },
    'preview.cancel': function () { cancelPreviewBuild(); },
    'preview.retry': function () { closeDialog(true); startPreviewBuild(); },
    'preview.newTab': function () { openPreviewNewTab(); },
    'preview.save': function () {
      closeDialog(true);
      if (isEditableSite(currentSite()) && isDirty(APP.siteId)) performSave();
      else toast('没有需要保存的修改', { kind: 'info' });
    },

    /* ---- 场景模拟 ---- */
    'demo.open': function () { openDialog({ kind: 'demo', size: 'lg' }); },
    'demo.toggle': function (el) {
      const key = el.dataset.key;
      if (key === 'offline') {
        if (!APP.sim.offline) {
          APP.sim.offline = true;
          if (APP.draftPending) writeDraft(APP.siteId);
          refreshAfterSim();
          toast('已进入离线状态：仍可编辑并自动保存本地草稿；保存、预览构建与模板导入已暂停', { kind: 'warn' });
        } else {
          APP.sim.offline = false;
          handleReconnect();
        }
        return;
      }
      if (key === 'readonly') {
        APP.sim.readonly = !APP.sim.readonly;
        if (APP.sim.readonly && APP.draftPending) writeDraft(APP.siteId);
        refreshAfterSim();
        toast(APP.sim.readonly ? '已模拟其他标签页持有可写锁：当前为只读，可点击提示条或下方按钮「接管编辑」' : '已模拟可写锁释放：当前恢复可写', { kind: 'info' });
        return;
      }
      if (key === 'previewFail') {
        APP.sim.previewFail = !APP.sim.previewFail;
        refreshAfterSim();
        toast(APP.sim.previewFail ? '已设置：下一次预览构建将失败（模拟缺少依赖）' : '已取消「下一次预览构建失败」模拟', { kind: 'info' });
        return;
      }
    },
    'demo.task': function (el) {
      APP.sim.task = el.dataset.value || null;
      refreshAfterSim();
      if (APP.sim.task) toast('已模拟站点正在' + (APP.sim.task === 'build' ? '构建' : '部署') + '：保存与预览被站点锁禁止，但仍可继续编辑并保存本地草稿', { kind: 'warn' });
    },
    'sim.finishTask': function () {
      APP.sim.task = null;
      refreshAfterSim();
      toast('站点任务已完成：站点锁已释放，现在可以保存与预览', { kind: 'ok' });
    },
    'sim.reconnect': function () {
      if (!APP.sim.offline) return;
      APP.sim.offline = false;
      handleReconnect();
    },
    'sim.takeover': function () {
      APP.sim.readonly = false;
      refreshAfterSim();
      toast('已接管编辑权：原标签页将转为只读（其未保存草稿保留）', { kind: 'ok' });
    },
    'sim.external': function () { closeDialog(true); simulateExternalChange(); },
    'demo.reset': function () { resetDemo(); },
    'demo.clearDrafts': function () {
      SFPE.SITE_ORDER.forEach(function (id) { clearDraftForSite(id); });
      APP.startupDraft = {};
      APP.draftSavedAt = {};
      APP.draftPending = false;
      refreshAfterSim();
      toast('已清除本机全部草稿（站点源文件与快照未受影响）', { kind: 'info' });
    },
    'reconnect.confirm': function () { confirmReconnectSave(); },
    'merge.loadDisk': function () { loadDiskIntoSource(); }
  };

  /* ==========================================================================
     输入绑定与事件监听
     ========================================================================== */
  function updateRangeOutput(t, v) {
    const key = t.getAttribute && t.getAttribute('data-out-key');
    if (!key) return;
    const field = t.closest ? t.closest('.field') : null;
    const out = field ? field.querySelector('[data-out]') : null;
    if (out) out.textContent = v + (t.getAttribute('data-unit') || '');
  }
  function updateHexFor(bind, v) {
    const list = document.querySelectorAll('[data-hex-for="' + bind.replace(/"/g, '\\"') + '"]');
    Array.prototype.forEach.call(list, function (n) { n.textContent = v; });
  }
  function clearActiveSwatches(t) {
    const field = t.closest ? t.closest('.field') : null;
    if (!field) return;
    Array.prototype.forEach.call(field.querySelectorAll('.swatch-btn'), function (b) { b.classList.remove('is-active'); b.setAttribute('aria-pressed', 'false'); });
  }
  function handleBind(t) {
    if (!t || !t.getAttribute) return;
    const bind = t.getAttribute('data-bind');
    if (!bind) return;
    const idx = bind.indexOf(':');
    const kind = idx >= 0 ? bind.slice(0, idx) : bind;
    const key = idx >= 0 ? bind.slice(idx + 1) : '';
    const site = currentSite(), page = currentPage();
    if (kind === 'source') {
      const sd = APP.ui.sourceDraft;
      if (!sd) return;
      if (key === 'html') { if (sd.html !== t.value) { sd.html = t.value; sd.dirty.html = true; } }
      else { if (sd.css !== t.value) { sd.css = t.value; sd.dirty.css = true; } }
      setSourceDirtyUi();
      return;
    }
    if (!site || !page) return;
    if (APP.sim.readonly) return;
    const block = selectedBlock();
    if (kind === 'style') {
      if (!block) return;
      const v = t.type === 'range' ? Number(t.value) : t.value;
      updateRangeOutput(t, v);
      updateHexFor(bind, v);
      if (t.type === 'color') clearActiveSwatches(t);
      const cur = block.style[key];
      if (typeof cur === 'number' ? cur === Number(v) : cur === v) return;
      pushUndoCoalesced('调整区块样式');
      block.style[key] = v;
      afterChange({});
      return;
    }
    if (kind === 'field') {
      if (!block) return;
      const def = SFPE.BLOCK_TYPES[block.type];
      if (!def || !def.fields) return;
      const f = def.fields.find(function (x) { return x.key === key; });
      if (!f) return;
      const probe = document.createElement('div');
      probe.innerHTML = block.html || '';
      const node = probe.querySelector(f.sel);
      if (!node) return;
      const cur = f.kind === 'attr' ? (node.getAttribute(f.attr) || '') : (node.textContent || '');
      if (cur === t.value) return;
      pushUndoCoalesced('修改「' + f.label + '」');
      if (SFPE.setBlockField(block, f, t.value)) afterChange({});
      return;
    }
    if (kind === 'token') {
      const v = (key === 'radius' || key === 'baseSize') ? Number(t.value) : t.value;
      const target = site.tokens;
      updateRangeOutput(t, v);
      updateHexFor(bind, v);
      if (target[key] === v) return;
      pushUndoCoalesced('调整主题变量');
      target[key] = v;
      afterChange({});
      return;
    }
    if (kind === 'brand') {
      if (key === 'nav') {
        const nextNav = String(t.value).split('\n').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 6);
        if (JSON.stringify(site.brand.nav) === JSON.stringify(nextNav)) return;
        pushUndoCoalesced('修改站点信息');
        site.brand.nav = nextNav;
      } else {
        if (site.brand[key] === t.value) return;
        pushUndoCoalesced('修改站点信息');
        site.brand[key] = t.value;
      }
      SFPE.syncSiteBindings(site);
      afterChange({});
      return;
    }
  }

  function trapFocus(ev) {
    const root = document.getElementById('modal-root');
    const dlg = root ? root.querySelector('.dialog') : null;
    if (!dlg) return;
    const nodes = Array.prototype.filter.call(
      dlg.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      function (n) { return n.offsetParent !== null || n === document.activeElement; }
    );
    if (!nodes.length) { ev.preventDefault(); return; }
    const first = nodes[0], last = nodes[nodes.length - 1];
    if (ev.shiftKey) {
      if (document.activeElement === first || !dlg.contains(document.activeElement)) { ev.preventDefault(); last.focus(); }
    } else {
      if (document.activeElement === last || !dlg.contains(document.activeElement)) { ev.preventDefault(); first.focus(); }
    }
  }

  document.addEventListener('click', function (ev) {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!t) return;
    const act = t.getAttribute('data-act');
    if (!act) return;
    if (t.tagName === 'INPUT' && t.type === 'radio') return;
    const fn = ACTIONS[act];
    if (!fn) return;
    if (act !== 'dialog.backdrop') ev.preventDefault();
    fn(t, ev);
  });

  document.addEventListener('input', function (ev) {
    const t = ev.target;
    if (t && t.getAttribute && t.getAttribute('data-bind')) handleBind(t);
  });
  document.addEventListener('change', function (ev) {
    const t = ev.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('data-act') === 'template.chooseScope') {
      ACTIONS['template.chooseScope'](t, ev);
      return;
    }
    if (t.getAttribute('data-bind')) handleBind(t);
  });

  document.addEventListener('keydown', function (ev) {
    const dlgOpen = !!APP.ui.dialog;
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (dlgOpen) { ev.preventDefault(); closeDialog(); return; }
      if (APP.route.name === 'workspace' && APP.ui.selectedBlockId) { ev.preventDefault(); selectBlock(null); return; }
      return;
    }
    if (dlgOpen) {
      if (ev.key === 'Tab') trapFocus(ev);
      return;
    }
    const t = ev.target;
    const tag = t && t.tagName ? t.tagName : '';
    const editingText = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable);
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && (ev.key === 's' || ev.key === 'S')) {
      if (APP.route.name === 'workspace') { ev.preventDefault(); performSave(); }
      return;
    }
    if (APP.route.name !== 'workspace') return;
    if (mod && !ev.shiftKey && (ev.key === 'z' || ev.key === 'Z')) {
      if (editingText) return;
      ev.preventDefault();
      undo();
      return;
    }
    if (mod && ((ev.shiftKey && (ev.key === 'z' || ev.key === 'Z')) || ev.key === 'y' || ev.key === 'Y')) {
      if (editingText) return;
      ev.preventDefault();
      redo();
    }
  });

  document.addEventListener('dragstart', function (ev) {
    const li = ev.target && ev.target.closest ? ev.target.closest('[data-tree-block]') : null;
    if (!li) return;
    APP.ui.treeDragId = li.getAttribute('data-tree-block');
    li.classList.add('is-dragging');
    try {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', APP.ui.treeDragId);
    } catch (err) { /* ignore */ }
  });
  document.addEventListener('dragover', function (ev) {
    if (!APP.ui.treeDragId) return;
    const li = ev.target && ev.target.closest ? ev.target.closest('[data-tree-block]') : null;
    if (!li) return;
    ev.preventDefault();
    try { ev.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
    Array.prototype.forEach.call(document.querySelectorAll('.tree-item.is-dragover'), function (n) { if (n !== li) n.classList.remove('is-dragover'); });
    if (li.getAttribute('data-tree-block') !== APP.ui.treeDragId) li.classList.add('is-dragover');
  });
  document.addEventListener('drop', function (ev) {
    const dragId = APP.ui.treeDragId;
    if (!dragId) return;
    const li = ev.target && ev.target.closest ? ev.target.closest('[data-tree-block]') : null;
    APP.ui.treeDragId = null;
    if (!li) return;
    ev.preventDefault();
    dropBlock(dragId, li.getAttribute('data-tree-block'));
  });
  document.addEventListener('dragend', function () {
    APP.ui.treeDragId = null;
    Array.prototype.forEach.call(document.querySelectorAll('.tree-item.is-dragging, .tree-item.is-dragover'), function (n) {
      n.classList.remove('is-dragging');
      n.classList.remove('is-dragover');
    });
  });

  window.addEventListener('hashchange', function () { handleRouteChange(); });
  window.addEventListener('message', onCanvasMessage);
  // 页面隐藏 / 卸载前尽力写入草稿（对应 E7：浏览器崩溃或误关时的草稿兜底）
  function flushDraftOnHide() {
    if (APP.draftPending && isEditableSite(currentSite()) && isDirty(APP.siteId)) {
      writeDraft(APP.siteId);
    }
  }
  // 离开保护口径（X3 / FR-45）：有未保存修改时尽力触发浏览器原生 beforeunload 提示（浏览器可能不显示，不作可靠拦截承诺）；
  // 应用内离开另行确认；浏览器后退/前进不拦截；草稿在 pagehide/beforeunload/visibilitychange 尽力落盘，重开后可恢复。
  window.addEventListener('beforeunload', function (ev) {
    flushDraftOnHide();
    if (APP.route.name === 'workspace' && isEditableSite(currentSite()) && isDirty(APP.siteId)) {
      ev.preventDefault();
      ev.returnValue = '';
      return '';
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushDraftOnHide();
  });
  let resizeTimer = null;
  window.addEventListener('resize', function () {
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(function () {
      resizeTimer = null;
      if (APP.route.name === 'workspace') { updateCanvasFrame(); }
    }, 120);
  });

  /* ==========================================================================
     启动
     ========================================================================== */
  function init() {
    applyTheme(storeGet('theme') === 'dark' ? 'dark' : 'light');
    loadStartupDrafts();
    APP.route = { name: 'dashboard' };
    handleRouteChange();
    APP.ui.initialised = true;
  }
  init();

})();
