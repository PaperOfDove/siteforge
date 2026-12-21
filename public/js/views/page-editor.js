/**
 * 页面编辑器 · 懒加载桥（由 app.js 的 page-editor 懒加载视图在进入路由后动态导入）。
 * render 壳 → 动态 import ../page-editor/editor.js → mount；处理加载竞态与加载失败重试。
 * 仅被 app.js 的懒加载视图引用，未进入「页面编辑器」前不会请求本文件与 editor.js / editor.css。
 */

let activeController = null;
let loadTicket = 0;

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderLoadingShell() {
  return `<div class="empty pe-boot" role="status" aria-live="polite" style="margin-top:32px">
    <span class="spinner" aria-hidden="true"></span>
    <p>正在加载页面编辑器…</p>
  </div>`;
}

export function renderLoadFailure(error) {
  const message = error?.message || '页面编辑器模块加载失败';
  return `<div class="empty pe-boot" role="alert" style="margin-top:32px">
    <h3>页面编辑器加载失败</h3>
    <p>${esc(message)}。请检查本地服务是否仍在运行，然后重试。</p>
    <div class="empty-actions">
      <button type="button" class="btn btn-primary" data-pe-bridge-retry>重试</button>
      <a class="btn" href="#/dashboard">前往工作台</a>
    </div>
  </div>`;
}

function loadEditor(root, state, route, token) {
  import('../page-editor/editor.js')
    .then((mod) => {
      if (token !== loadTicket) return;
      activeController = mod.mount(root, state, route);
    })
    .catch((error) => {
      if (token !== loadTicket) return;
      // 不把异常抛到全局：显示失败状态并提供重试
      if (typeof console !== 'undefined') console.error('页面编辑器加载失败', error);
      root.innerHTML = renderLoadFailure(error);
      const retry = root.querySelector('[data-pe-bridge-retry]');
      if (retry) retry.addEventListener('click', () => { mount(root, state, route); });
    });
}

/** 挂载编辑器（重复调用会先卸载上一个实例） */
export function mount(root, state, route) {
  const token = ++loadTicket;
  if (activeController) {
    try { activeController.destroy?.(); } catch { /* ignore */ }
    activeController = null;
  }
  if (!root) return token;
  root.innerHTML = renderLoadingShell();
  loadEditor(root, state, route, token);
  return token;
}

/** 卸载编辑器并作废进行中的动态导入（加载完成后也不会再挂载） */
export function unmount() {
  loadTicket += 1;
  if (activeController) {
    try { activeController.destroy?.(); } catch { /* ignore */ }
    activeController = null;
  }
}

export default { mount, unmount, renderLoadingShell, renderLoadFailure };
