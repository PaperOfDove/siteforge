import { icon } from './icons.js';
import { esc, buttonLoadingState } from './utils.js';

/* ------------------------------------------------------------------ */
/* 浮层（弹窗 / 抽屉）统一生命周期：栈管理、焦点陷阱、清理               */
/* ------------------------------------------------------------------ */

/** 可聚焦元素选择器（隐藏、禁用、tabindex=-1 的排除） */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** 当前打开的浮层栈：最后一项是最上层 */
const overlayStack = [];
let overlayListenersBound = false;

/** 延迟读取根节点：纯逻辑（焦点/浮层判定）可在没有 document 的 Node 单测中导入 */
function domRoots() {
  return {
    modalRoot: document.getElementById('modal-root'),
    drawerRoot: document.getElementById('drawer-root'),
    toastRoot: document.getElementById('toast-root'),
  };
}

function dialogOf(overlay) {
  return overlay?.querySelector?.('[role="dialog"]') || overlay;
}

/** 元素是否真正可见/可聚焦（隐藏面板里的控件不参与 Tab 循环） */
function isFocusableCandidate(element) {
  if (!element || element.hidden) return false;
  if (element.getAttribute?.('aria-hidden') === 'true') return false;
  const rects = element.getClientRects?.();
  if (rects && rects.length === 0) return false;
  return true;
}

/** 浮层内可见的可聚焦元素（按 DOM 顺序） */
export function focusableElements(root) {
  if (!root?.querySelectorAll) return [];
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter(isFocusableCandidate);
}

/**
 * 纯逻辑：Tab / Shift+Tab 在可聚焦列表里的下一个下标。
 * currentIndex 不在列表内（-1 或越界）时回到首项 / 末项；列表为空返回 -1。
 */
export function nextFocusIndex({ count, currentIndex = -1, shiftKey = false } = {}) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  if (!Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  return (currentIndex + (shiftKey ? -1 : 1) + count) % count;
}

/**
 * 纯逻辑：Escape 应该关闭哪一层的浮层。
 * 只返回栈顶且可关闭（dismissible）的浮层；栈顶不可关闭时不穿透到下层。
 */
export function escapeClosableEntry(stack = []) {
  const top = Array.isArray(stack) && stack.length ? stack[stack.length - 1] : null;
  if (!top || !top.dismissible) return null;
  return top;
}

function bindOverlayListeners() {
  if (overlayListenersBound || typeof document === 'undefined') return;
  overlayListenersBound = true;
  // 整个页面只挂一组监听器，随浮层栈清空而移除，不会残留 keydown/focusin 监听
  document.addEventListener('keydown', onOverlayKeydown);
  document.addEventListener('focusin', onOverlayFocusin);
}

function unbindOverlayListeners() {
  if (!overlayListenersBound || typeof document === 'undefined') return;
  overlayListenersBound = false;
  document.removeEventListener('keydown', onOverlayKeydown);
  document.removeEventListener('focusin', onOverlayFocusin);
}

function onOverlayKeydown(event) {
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return;
  if (event.key === 'Escape') {
    const target = escapeClosableEntry(overlayStack);
    if (!target) return;
    event.preventDefault();
    target.close();
    return;
  }
  if (event.key === 'Tab') {
    trapTabKey(top, event);
  }
}

function onOverlayFocusin(event) {
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return;
  if (top.overlay.contains(event.target)) return;
  focusIntoOverlay(top);
}

function initialFocusTarget(dialog) {
  const explicit = dialog.querySelector('[autofocus]');
  if (explicit && isFocusableCandidate(explicit)) return explicit;
  const body = dialog.querySelector('.modal-body, .drawer-body');
  if (body) {
    const inBody = focusableElements(body);
    if (inBody.length) return inBody[0];
  }
  const foot = dialog.querySelector('.modal-foot, .drawer-foot');
  if (foot) {
    const inFoot = focusableElements(foot);
    if (inFoot.length) return inFoot[0];
  }
  return focusableElements(dialog)[0] || null;
}

function focusIntoOverlay(entry, { initial = false } = {}) {
  if (typeof document === 'undefined') return;
  const dialog = dialogOf(entry.overlay);
  if (!dialog) return;
  // onMount 已主动把焦点放进弹窗时尊重它的选择
  if (initial && dialog.contains(document.activeElement)) return;
  let target = initial ? initialFocusTarget(dialog) : null;
  if (!target) {
    const focusables = focusableElements(dialog);
    target = focusables[0] || null;
  }
  if (target) {
    try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { /* ignore */ } }
  }
  if (!dialog.contains(document.activeElement)) {
    // 没有任何可聚焦子元素时让对话框本身接住焦点
    try { dialog.focus({ preventScroll: true }); } catch { try { dialog.focus(); } catch { /* ignore */ } }
  }
}

function trapTabKey(entry, event) {
  const dialog = dialogOf(entry.overlay);
  if (!dialog) return;
  const focusables = focusableElements(dialog);
  if (!focusables.length) {
    event.preventDefault();
    focusIntoOverlay(entry);
    return;
  }
  const currentIndex = focusables.indexOf(document.activeElement);
  const nextIndex = nextFocusIndex({ count: focusables.length, currentIndex, shiftKey: event.shiftKey });
  if (nextIndex < 0) return;
  event.preventDefault();
  focusables[nextIndex].focus();
}

function pushOverlay(entry) {
  overlayStack.push(entry);
  if (typeof document === 'undefined') return;
  document.body.style.overflow = 'hidden';
  bindOverlayListeners();
}

function removeOverlayEntry(entry) {
  const index = overlayStack.indexOf(entry);
  if (index !== -1) overlayStack.splice(index, 1);
  if (overlayStack.length || typeof document === 'undefined') return;
  unbindOverlayListeners();
  document.body.style.overflow = '';
}

function restoreFocus(element) {
  if (!element || typeof element.focus !== 'function') return;
  if (element.isConnected === false) return;
  try {
    element.focus({ preventScroll: true });
  } catch {
    try { element.focus(); } catch { /* ignore */ }
  }
}

/**
 * 把浮层挂载到页面并接入栈：点击遮罩 / [data-close] / Escape / closeAllOverlays 都走同一个 close()。
 * close() 幂等：出栈、调用 __cleanup 与 onClose、移除节点、归还焦点、恢复滚动。
 */
function mountOverlay({ overlay, root, dismissible, onMount, onClose }) {
  const previousFocus = typeof document !== 'undefined' ? document.activeElement : null;
  let closed = false;
  const entry = { overlay, dismissible, previousFocus, close: null };
  const close = () => {
    if (closed) return;
    closed = true;
    removeOverlayEntry(entry);
    try { overlay.__cleanup?.(); } catch (error) { console.error(error); }
    overlay.remove();
    restoreFocus(previousFocus);
    try { onClose?.(); } catch (error) { console.error(error); }
  };
  entry.close = close;
  if (root) root.appendChild(overlay);
  pushOverlay(entry);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && dismissible) close();
  });
  overlay.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', close));
  onMount?.(overlay, close);
  if (!closed) focusIntoOverlay(entry, { initial: true });
  return entry;
}

/**
 * 打开弹窗
 * @returns {{element: HTMLElement, close: Function}}
 */
export function openModal({ title, subtitle = '', body = '', footer = '', size = '', dismissible = true, onMount = null, onClose = null }) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="modal-head">
        <div>
          <div class="modal-title">${esc(title)}</div>
          ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ''}
        </div>
        ${dismissible ? `<button type="button" class="icon-btn modal-close" data-close aria-label="关闭">${icon('x', 18)}</button>` : ''}
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  const entry = mountOverlay({
    overlay,
    root: domRoots().modalRoot,
    dismissible,
    onMount,
    onClose,
  });
  return { element: overlay, close: entry.close };
}

export function openDrawer({ title, subtitle = '', body = '', footer = '', onMount = null, onClose = null }) {
  const overlay = document.createElement('div');
  overlay.className = 'drawer-overlay';
  overlay.innerHTML = `
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="drawer-head">
        <div>
          <div class="modal-title">${esc(title)}</div>
          ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ''}
        </div>
        <button type="button" class="icon-btn" data-close aria-label="关闭">${icon('x', 18)}</button>
      </div>
      <div class="drawer-body">${body}</div>
      ${footer ? `<div class="drawer-foot">${footer}</div>` : ''}
    </aside>`;
  const entry = mountOverlay({
    overlay,
    root: domRoots().drawerRoot,
    dismissible: true,
    onMount,
    onClose,
  });
  return { element: overlay, close: entry.close };
}

/**
 * 关闭所有浮层：从最上层开始逐个调用各自的 close()，
 * 因此每一层的 __cleanup / onClose（例如设备码登录轮询定时器的清理）都会执行。
 */
export function closeAllOverlays() {
  while (overlayStack.length) {
    const top = overlayStack[overlayStack.length - 1];
    try { top.close(); } catch (error) { console.error(error); }
    if (overlayStack[overlayStack.length - 1] === top) removeOverlayEntry(top);
  }
  unbindOverlayListeners();
  if (typeof document === 'undefined') return;
  const { modalRoot, drawerRoot } = domRoots();
  if (modalRoot) modalRoot.innerHTML = '';
  if (drawerRoot) drawerRoot.innerHTML = '';
  document.body.style.overflow = '';
}

export function toast(message, { type = 'info', title = '', duration = 4200 } = {}) {
  const { toastRoot } = domRoots();
  if (!toastRoot) return;
  const names = { ok: 'checkCircle', error: 'alert', warn: 'alert', info: 'info' };
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `
    <span class="toast-icon">${icon(names[type] || 'info', 17)}</span>
    <div class="toast-text">
      ${title ? `<div class="toast-title">${esc(title)}</div>` : ''}
      <div class="toast-desc">${esc(message)}</div>
    </div>
    <button type="button" class="toast-close" aria-label="关闭">${icon('x', 14)}</button>`;
  const remove = () => el.remove();
  el.querySelector('.toast-close').addEventListener('click', remove);
  toastRoot.appendChild(el);
  if (duration > 0) setTimeout(remove, duration);
  return el;
}

export function copyWithToast(text, label = '已复制') {
  return navigator.clipboard.writeText(String(text))
    .then(() => { toast(label, { type: 'ok', duration: 1800 }); return true; })
    .catch(() => {
      const ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast(label, { type: 'ok', duration: 1800 }); } catch { toast('复制失败，请手动复制', { type: 'error' }); }
      ta.remove();
      return false;
    });
}

export function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const modal = openModal({
      title,
      size: 'narrow',
      body: `<p class="muted" style="font-size:.84rem;line-height:1.7">${esc(message)}</p>`,
      footer: `<button type="button" class="btn" data-cancel>${esc(cancelText)}</button>
               <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${esc(confirmText)}</button>`,
      onMount(el, close) {
        const finish = (value) => { resolve(value); close(); };
        el.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
        el.querySelector('[data-confirm]').addEventListener('click', () => finish(true));
        setTimeout(() => el.querySelector('[data-confirm]')?.focus(), 60);
      },
      // 点击遮罩 / 关闭按钮 / Esc 都会走 close() → onClose，统一在这里 resolve(false)
      onClose: () => resolve(false),
    });
    return modal;
  });
}

export function formValues(form) {
  const values = {};
  for (const element of form.elements) {
    if (!element.name) continue;
    if (element.type === 'checkbox') values[element.name] = element.checked;
    else values[element.name] = element.value.trim();
  }
  return values;
}

export function setButtonLoading(button, loading, label = '处理中…') {
  if (!button) return;
  const next = buttonLoadingState({
    loading,
    currentHtml: button.innerHTML,
    originalHtml: button.dataset.originalHtml,
    label,
  });
  button.disabled = next.disabled;
  if (next.originalHtml === undefined) delete button.dataset.originalHtml;
  else button.dataset.originalHtml = next.originalHtml;
  if (next.html !== null) button.innerHTML = next.html;
}
