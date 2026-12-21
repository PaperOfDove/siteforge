import test from 'node:test';
import assert from 'node:assert/strict';
import { buttonLoadingState } from '../public/js/utils.js';
import {
  openModal, openDrawer, closeAllOverlays, nextFocusIndex, escapeClosableEntry,
} from '../public/js/ui.js';

/**
 * 按 ui.js setButtonLoading 的方式把纯状态写回一个最小按钮对象。
 * 真实 DOM 行为由浏览器验证覆盖；ui.js 的浮层逻辑用下面的最小假 DOM 验证。
 */
function applyButtonState(button, next) {
  button.disabled = next.disabled;
  if (next.originalHtml === undefined) delete button.dataset.originalHtml;
  else button.dataset.originalHtml = next.originalHtml;
  if (next.html !== null) button.innerHTML = next.html;
}

function setButtonLoading(button, loading, label = '处理中…') {
  applyButtonState(button, buttonLoadingState({
    loading,
    currentHtml: button.innerHTML,
    originalHtml: button.dataset.originalHtml,
    label,
  }));
}

function makeButton(html) {
  return { innerHTML: html, disabled: false, dataset: {} };
}

test('setButtonLoading：连续 loading=true 不会把 spinner HTML 当成原始内容保存', () => {
  const original = '<span class="icon">save</span><span>保存文章</span>';
  const button = makeButton(original);

  setButtonLoading(button, true, '保存中…');
  assert.equal(button.disabled, true);
  assert.equal(button.dataset.originalHtml, original);
  assert.equal(button.innerHTML, '<span class="spinner"></span><span>保存中…</span>');

  // 并发保存会第二次进入 loading=true（旧实现会在这里用 spinner HTML 覆盖 originalHtml）
  const spinnerHtml = button.innerHTML;
  setButtonLoading(button, true, '保存中…');
  assert.equal(button.dataset.originalHtml, original, '原始按钮 HTML 必须保持第一次记录的值');
  assert.equal(button.innerHTML, spinnerHtml);
  assert.equal(button.disabled, true);

  // 完成一次后按钮必须恢复原始文案并可点击
  setButtonLoading(button, false);
  assert.equal(button.disabled, false);
  assert.equal(button.innerHTML, original);
  assert.equal(button.dataset.originalHtml, undefined);

  // 再次保存-恢复仍正常
  setButtonLoading(button, true, '保存中…');
  setButtonLoading(button, false);
  assert.equal(button.innerHTML, original);
  assert.equal(button.disabled, false);
});

test('setButtonLoading：标签文本转义，退出时无记录不覆盖按钮内容', () => {
  const button = makeButton('<b>保存</b>');
  setButtonLoading(button, true, '<保存>');
  assert.equal(button.innerHTML, '<span class="spinner"></span><span>&lt;保存&gt;</span>');

  // 没有保存过原始 HTML（例如直接调用 loading=false）：只恢复可点击，不清空内容
  const fresh = makeButton('保持原样');
  fresh.disabled = true;
  setButtonLoading(fresh, false);
  assert.equal(fresh.innerHTML, '保持原样');
  assert.equal(fresh.disabled, false);
});

test('setButtonLoading：原始内容为空字符串时也能正确恢复', () => {
  const button = makeButton('');
  setButtonLoading(button, true, '保存中…');
  assert.equal(button.dataset.originalHtml, '');
  setButtonLoading(button, false);
  assert.equal(button.innerHTML, '');
  assert.equal(button.disabled, false);
  assert.equal(button.dataset.originalHtml, undefined);
});

/* ------------------------------------------------------------------ */
/* 浮层：栈、Escape、焦点陷阱与清理（最小假 DOM）                       */
/* ------------------------------------------------------------------ */

function createFakeDocument() {
  let activeElement = null;
  const listeners = { keydown: new Set(), focusin: new Set() };

  const makeElement = (tag = 'div') => {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      hidden: false,
      style: {},
      dataset: {},
      parent: null,
      isConnected: true,
      _listeners: {},
      _children: [],
      _innerHTML: '',
      _dialog: null,
      _closeButtons: [],
      _focusables: [],
      addEventListener(type, fn) {
        (this._listeners[type] ||= []).push(fn);
      },
      removeEventListener() {},
      getAttribute() { return null; },
      getClientRects() { return [{ width: 1, height: 1 }]; },
      focus() { activeElement = this; },
      contains(node) {
        for (let current = node; current; current = current.parent) {
          if (current === this) return true;
        }
        return false;
      },
      appendChild(child) {
        child.parent = this;
        this._children.push(child);
        return child;
      },
      remove() {
        this.isConnected = false;
        if (this.parent) this.parent._children = this.parent._children.filter((item) => item !== this);
        if (activeElement === this) activeElement = null;
      },
      querySelector(selector) {
        if (selector === '[role="dialog"]') return this._dialog || null;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === '[data-close]') return this._closeButtons;
        if (selector.startsWith('a[href]')) return this._focusables;
        return [];
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(value) {
        this._innerHTML = String(value);
        if (!this._innerHTML) this._children = [];
        if (this._innerHTML.includes('role="dialog"')) {
          const dialog = makeElement('div');
          dialog.parent = this;
          const first = makeElement('button');
          const second = makeElement('button');
          first.parent = dialog;
          second.parent = dialog;
          dialog._focusables = [first, second];
          this._dialog = dialog;
        }
        this._closeButtons = [...this._innerHTML.matchAll(/data-close/g)].map(() => {
          const button = makeElement('button');
          button.parent = this;
          return button;
        });
      },
    });
    return el;
  };

  const makeRoot = () => {
    const root = makeElement('div');
    return root;
  };

  const roots = {
    'modal-root': makeRoot(),
    'drawer-root': makeRoot(),
    'toast-root': makeRoot(),
  };
  roots['modal-root'].id = 'modal-root';
  roots['drawer-root'].id = 'drawer-root';

  const doc = {
    body: { style: { overflow: '' } },
    get activeElement() { return activeElement; },
    getElementById(id) { return roots[id] || null; },
    createElement(tag) { return makeElement(tag); },
    addEventListener(type, fn) { listeners[type]?.add(fn); },
    removeEventListener(type, fn) { listeners[type]?.delete(fn); },
  };

  const dispatchKeydown = (event) => {
    const payload = {
      key: '',
      shiftKey: false,
      prevented: false,
      preventDefault() { this.prevented = true; },
      ...event,
    };
    for (const handler of [...listeners.keydown]) handler(payload);
    return payload;
  };

  return {
    document: doc,
    roots,
    listeners,
    dispatchKeydown,
    activeElement: () => activeElement,
    focusTrigger() {
      const trigger = makeElement('button');
      trigger.focus();
      return trigger;
    },
  };
}

function withFakeDocument(fn) {
  const previous = globalThis.document;
  const dom = createFakeDocument();
  globalThis.document = dom.document;
  try {
    closeAllOverlays(); // 清掉上一个用例可能残留的浮层状态
    return fn(dom);
  } finally {
    try { closeAllOverlays(); } finally { globalThis.document = previous; }
  }
}

test('焦点循环与 Escape 栈顶判定（纯逻辑）', () => {
  assert.equal(nextFocusIndex({ count: 0 }), -1);
  assert.equal(nextFocusIndex({ count: 3, currentIndex: 0 }), 1);
  assert.equal(nextFocusIndex({ count: 3, currentIndex: 2 }), 0, 'Tab 到末尾回到首项');
  assert.equal(nextFocusIndex({ count: 3, currentIndex: 0, shiftKey: true }), 2, 'Shift+Tab 到首项回到末项');
  assert.equal(nextFocusIndex({ count: 3, currentIndex: -1 }), 0, '焦点不在浮层内时 Tab 落到首项');
  assert.equal(nextFocusIndex({ count: 3, currentIndex: -1, shiftKey: true }), 2);
  assert.equal(nextFocusIndex({ count: 1, currentIndex: 0 }), 0);

  const lower = { dismissible: true };
  const upper = { dismissible: true };
  const locked = { dismissible: false };
  assert.equal(escapeClosableEntry([]), null);
  assert.equal(escapeClosableEntry(null), null);
  assert.equal(escapeClosableEntry([lower, upper]), upper, '只关闭栈顶浮层');
  assert.equal(escapeClosableEntry([lower, locked]), null, '栈顶不可关闭时不得穿透关闭下层');
  assert.equal(escapeClosableEntry([locked]), null);
});

test('浮层栈：Escape 只关闭最上层，监听器随栈清空移除并归还焦点', () => withFakeDocument((dom) => {
  const trigger = dom.focusTrigger();
  const closed = [];
  const lower = openModal({ title: '底层弹窗', onClose: () => closed.push('lower') });
  assert.equal(dom.listeners.keydown.size, 1, '多个浮层共用一组 keydown 监听');
  assert.equal(dom.document.body.style.overflow, 'hidden');
  const lowerDialog = lower.element.querySelector('[role="dialog"]');
  assert.equal(lowerDialog.contains(dom.document.activeElement), true, '打开后焦点移入弹窗内');

  const upper = openModal({ title: '顶层弹窗', onClose: () => closed.push('upper') });
  assert.equal(dom.listeners.keydown.size, 1, '叠加浮层不会重复挂 document 监听');
  const upperDialog = upper.element.querySelector('[role="dialog"]');
  assert.equal(upperDialog.contains(dom.document.activeElement), true, '焦点落在最上层弹窗内');

  dom.dispatchKeydown({ key: 'Escape' });
  assert.deepEqual(closed, ['upper'], '第一次 Escape 只关闭最上层');
  assert.equal(dom.roots['modal-root']._children.length, 1, '底层弹窗保持打开');
  assert.equal(lowerDialog.contains(dom.document.activeElement), true, '关闭顶层后焦点回到下层弹窗内');
  assert.equal(dom.listeners.keydown.size, 1);

  dom.dispatchKeydown({ key: 'Escape' });
  assert.deepEqual(closed, ['upper', 'lower']);
  assert.equal(dom.roots['modal-root']._children.length, 0);
  assert.equal(dom.listeners.keydown.size, 0, '全部关闭后不残留 keydown 监听');
  assert.equal(dom.listeners.focusin.size, 0, '全部关闭后不残留 focusin 监听');
  assert.equal(dom.document.body.style.overflow, '');
  assert.equal(dom.document.activeElement, trigger, '全部关闭后焦点回到最初触发元素');
}));

test('不可关闭的顶层弹窗阻止 Escape 穿透，但 Tab 仍在弹窗内循环', () => withFakeDocument((dom) => {
  const closed = [];
  const lower = openModal({ title: '可关闭', onClose: () => closed.push('lower') });
  const top = openModal({ title: '不可关闭', dismissible: false, onClose: () => closed.push('top') });
  dom.dispatchKeydown({ key: 'Escape' });
  assert.deepEqual(closed, [], '栈顶不可关闭时 Escape 不应关闭任何一层');
  assert.equal(dom.roots['modal-root']._children.length, 2);

  // 点击遮罩：不可关闭的顶层不关闭，可关闭的下层不会被误关
  top.element._listeners.mousedown[0]({ target: top.element });
  assert.deepEqual(closed, []);
  assert.equal(lower.element.isConnected, true);

  top.close();
  assert.deepEqual(closed, ['top']);
  dom.dispatchKeydown({ key: 'Escape' });
  assert.deepEqual(closed, ['top', 'lower'], '顶层关闭后 Escape 才作用于下一层');

  // Tab 循环：焦点在弹窗内首尾循环，Shift+Tab 反向循环
  const modal = openModal({ title: '焦点陷阱' });
  const dialog = modal.element.querySelector('[role="dialog"]');
  const [first, second] = dialog._focusables;
  assert.equal(dom.document.activeElement, first, '打开弹窗后焦点移入弹窗');
  second.focus();
  const forward = dom.dispatchKeydown({ key: 'Tab' });
  assert.equal(forward.prevented, true, 'Tab 必须被拦截，不能逃逸到背后页面');
  assert.equal(dom.document.activeElement, first, '最后一项 Tab 回到第一项');
  first.focus();
  const backward = dom.dispatchKeydown({ key: 'Tab', shiftKey: true });
  assert.equal(backward.prevented, true);
  assert.equal(dom.document.activeElement, second, '第一项 Shift+Tab 回到最后一项');
  modal.close();
}));

test('点击遮罩与关闭按钮仍关闭浮层，closeAllOverlays 逐层执行 __cleanup 与 onClose', () => withFakeDocument((dom) => {
  const closed = [];
  const first = openModal({ title: '遮罩关闭', onClose: () => closed.push('backdrop') });
  first.element._listeners.mousedown[0]({ target: first.element });
  assert.deepEqual(closed, ['backdrop']);
  assert.equal(dom.roots['modal-root']._children.length, 0);

  // 点击弹窗内容区（target 不是遮罩）不关闭
  const second = openModal({ title: '内容点击', onClose: () => closed.push('content') });
  second.element._listeners.mousedown[0]({ target: second.element.querySelector('[role="dialog"]') });
  assert.deepEqual(closed, ['backdrop'], '点击弹窗内容不应关闭');
  // 关闭按钮
  second.element._closeButtons[0]._listeners.click[0]();
  assert.deepEqual(closed, ['backdrop', 'content']);

  // closeAllOverlays：抽屉与弹窗叠加时，从最上层开始逐层调用清理与 onClose
  const order = [];
  openDrawer({
    title: '抽屉',
    onMount(el) { el.__cleanup = () => order.push('drawer-cleanup'); },
    onClose: () => order.push('drawer-close'),
  });
  openModal({
    title: '弹窗',
    onMount(el) { el.__cleanup = () => order.push('modal-cleanup'); },
    onClose: () => order.push('modal-close'),
  });
  assert.equal(dom.listeners.keydown.size, 1);
  closeAllOverlays();
  assert.deepEqual(order, ['modal-cleanup', 'modal-close', 'drawer-cleanup', 'drawer-close']);
  assert.equal(dom.roots['modal-root']._children.length, 0);
  assert.equal(dom.roots['drawer-root']._children.length, 0);
  assert.equal(dom.listeners.keydown.size, 0);
  assert.equal(dom.listeners.focusin.size, 0);
  assert.equal(dom.document.body.style.overflow, '');

  // onClose 抛错不应中断同一次关闭里的其它清理
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    let cleanupRan = false;
    let secondCloseRan = false;
    openModal({
      title: '清理抛错',
      onMount(el) { el.__cleanup = () => { cleanupRan = true; }; },
      onClose: () => { throw new Error('onClose boom'); },
    });
    openModal({ title: '第二层', onClose: () => { secondCloseRan = true; } });
    closeAllOverlays();
    assert.equal(cleanupRan, true);
    assert.equal(secondCloseRan, true, '一层 onClose 抛错不应阻止其他层关闭');
    assert.equal(errors.length, 1);
  } finally {
    console.error = originalError;
  }
}));

test('dashboard 部署路线按钮具备可读 aria-label（区分三条路线）', async () => {
  const previous = globalThis.document;
  globalThis.document = { querySelector: () => null };
  try {
    const { render } = await import('../public/js/views/dashboard.js');
    const noSite = render({ site: null, github: null, servers: [] });
    assert.match(noSite, /aria-label="开始：本地构建 · 直连服务器"/);
    assert.match(noSite, /aria-label="连接 GitHub：本地构建 · GitHub Pages"/);
    assert.match(noSite, /aria-label="连接 GitHub：Actions 构建 · 服务器"/);

    const withSite = render({
      site: { id: 'site_a', name: '演示站点', path: '/tmp/demo', repo: {} },
      servers: [{ id: 'srv_1', enabled: true }],
      github: { connected: true, login: 'tester' },
      history: [],
      diagnostics: null,
    });
    assert.match(withSite, /aria-label="开始：本地构建 · 直连服务器"/);
    assert.match(withSite, /aria-label="开始：本地构建 · GitHub Pages"/);
    assert.match(withSite, /aria-label="开始：Actions 构建 · 服务器"/);
  } finally {
    globalThis.document = previous;
  }
});
