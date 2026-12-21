/** SiteForge 前端入口：外壳、路由、全局动作与登录/站点弹窗 */
import { icon } from './icons.js';
import { api, APP_VERSION, onSessionInvalid } from './api.js';
import {
  state, loadBootstrap, applyTheme, toggleTheme, getRoute, navigate, watchJob, run,
  refreshBootstrap, confirmLeave, commitRouteHash, restoreRouteHash,
} from './core.js';
import { toast, openModal, confirmDialog, copyWithToast, formValues, setButtonLoading, closeAllOverlays } from './ui.js';
import {
  esc, greeting, timeAgo, formatDate, initials, slugify, modeLabel, statusLabel, qs, qsa, redactText,
  createDeviceFlowPoller,
} from './utils.js';
import { consoleHtml } from './console.js';

import * as dashboard from './views/dashboard.js';
import * as content from './views/content.js';
import * as media from './views/media.js';
import * as deploy from './views/deploy.js';
import * as servers from './views/servers.js';
import * as settings from './views/settings.js';

/* 页面编辑器：懒加载视图（仅进入路由后才动态加载视图桥与编辑器资源；见 docs/page-editor §8.3） */
const pageEditorView = {
  loadTicket: 0,
  bridge: null,
  render() {
    return `<div class="empty pe-boot" role="status" aria-live="polite" style="margin-top:32px">
      <span class="spinner" aria-hidden="true"></span>
      <p>正在加载页面编辑器…</p>
    </div>`;
  },
  bind(state, route) {
    const ticket = ++this.loadTicket;
    this.bridge = null;
    import('./views/page-editor.js')
      .then((mod) => {
        this.bridge = mod;
        if (ticket !== this.loadTicket) return;
        if (getRoute().name !== 'page-editor') return;
        const host = document.getElementById('view');
        if (!host) return;
        mod.mount(host, state, route);
      })
      .catch((error) => {
        if (ticket !== this.loadTicket) return;
        // 不把异常抛到全局：显示加载失败并提供重试
        console.error('页面编辑器视图加载失败', error);
        const host = document.getElementById('view');
        if (!host) return;
        host.innerHTML = `<div class="empty pe-boot" role="alert" style="margin-top:32px">
          <h3>页面编辑器加载失败</h3>
          <p>${esc(error?.message || '页面编辑器视图加载失败')}。请检查本地服务是否仍在运行，然后重试。</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" id="pe-view-retry">重试</button>
            <a class="btn" href="#/dashboard">前往工作台</a>
          </div>
        </div>`;
        host.querySelector('#pe-view-retry')?.addEventListener('click', () => {
          if (ticket !== this.loadTicket) return;
          this.bind(state, route);
        });
      });
  },
  destroy() {
    this.loadTicket += 1;
    try { this.bridge?.unmount?.(); } catch (error) { console.error(error); }
  },
};

const views = { dashboard, content, 'page-editor': pageEditorView, media, deploy, servers, settings };
const meta = {
  dashboard: { kicker: 'WORKSPACE', title: '工作台' },
  content: { kicker: 'CONTENT', title: '内容' },
  'page-editor': { kicker: 'PAGE EDITOR', title: '页面编辑器' },
  media: { kicker: 'MEDIA', title: '素材库' },
  deploy: { kicker: 'DEPLOY', title: '部署' },
  servers: { kicker: 'SERVERS', title: '服务器' },
  settings: { kicker: 'SETTINGS', title: '连接与设置' },
};

let currentView = null;
let jobDockTimer = null;
let jobModal = null;
let lastJobUiKey = '';
let routeTicket = 0;

/* ------------------------------------------------------------------ */
/* 全部动作                                                            */
/* ------------------------------------------------------------------ */

const globalActions = {
  'theme.toggle': () => toggleTheme(),
  'site.switch': () => openSiteModal(),
  'site.create': () => openCreateSiteModal(),
  'site.import': () => openImportSiteModal(),
  'github.handle': () => {
    if (state.github?.connected) navigate('settings');
    else openLoginModal();
  },
  'github.login': () => openLoginModal(),
  'github.logout': async () => {
    if (!(await confirmDialog({ title: '断开 GitHub', message: '断开后，GitHub Pages 与 Actions 部署将不可用；本地直连服务器部署不受影响。', confirmText: '断开', danger: true }))) return;
    await run(async () => {
      await api.post('/api/github/logout');
      await refreshBootstrap({ silent: true });
      toast('已断开 GitHub 账号', { type: 'ok' });
      updateChrome(getRoute());
      rerender();
    });
  },
  'job.view': (el) => openJobModal(el?.dataset?.jobId || state.activeJob?.id),
  'job.dock.console': () => openJobModal(state.activeJob?.id),
  'job.dock.close': () => {
    qs('#job-dock').hidden = true;
  },
  'help.open': () => openHelpModal(),
  'app.refresh': async () => {
    await refreshBootstrap({ silent: false });
    updateChrome(getRoute());
    rerender();
    toast('状态已刷新', { type: 'ok', duration: 1600 });
  },
  'app.shutdown': async () => {
    if (!(await confirmDialog({ title: '退出 SiteForge', message: '退出后编辑界面将无法继续使用。已保存的文章与配置不会丢失。', confirmText: '退出', danger: true }))) return;
    try { await api.post('/api/shutdown'); } catch { /* ignore */ }
    document.body.innerHTML = '<div style="min-height:100vh;display:grid;place-content:center;text-align:center;font-family:serif;color:#786d5e"><h2>SiteForge 已退出</h2><p>可以关闭这个页面了。</p></div>';
  },
};

let allActions = {
  ...globalActions,
  ...(dashboard.actions || {}),
  ...(content.actions || {}),
  ...(media.actions || {}),
  ...(deploy.actions || {}),
  ...(servers.actions || {}),
  ...(settings.actions || {}),
};

document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const handler = allActions[action];
  if (!handler) return;
  event.preventDefault();
  Promise.resolve()
    .then(() => handler(target, event))
    .catch((e) => {
      if (e?.code === 'SESSION_INVALID') return;
      toast(e?.message || '操作失败', { type: 'error' });
    });
});

/* ------------------------------------------------------------------ */
/* 外壳                                                                */
/* ------------------------------------------------------------------ */

function navItems() {
  return [
    { id: 'dashboard', icon: 'dashboard', label: '工作台' },
    { id: 'content', icon: 'pen', label: '内容' },
    { id: 'page-editor', icon: 'layout', label: '页面编辑器' },
    { id: 'media', icon: 'image', label: '素材' },
    { id: 'deploy', icon: 'rocket', label: '部署' },
    { id: 'servers', icon: 'server', label: '服务器' },
    { id: 'settings', icon: 'settings', label: '连接与设置' },
  ];
}

function renderShell() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <aside class="sidebar">
      <a class="brand" href="#/dashboard" aria-label="SiteForge 工作台">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-text">
          <span class="brand-name">织站工坊</span>
          <span class="brand-sub">SiteForge</span>
        </span>
      </a>
      <button type="button" class="site-switcher" id="site-switcher-slot" data-action="site.switch"></button>
      <nav class="nav" id="nav-list"></nav>
      <div class="sidebar-spacer"></div>
      <button type="button" class="github-mini" id="github-mini-slot" data-action="github.handle"></button>
      <div class="sidebar-foot">
        <button type="button" class="theme-toggle" data-action="theme.toggle" data-theme-toggle title="切换深浅色" aria-label="切换深浅色" id="theme-btn"></button>
        <span class="version">v${esc(APP_VERSION)}</span>
      </div>
    </aside>
    <div class="main-shell">
      <header class="topbar">
        <div class="topbar-title">
          <div class="eyebrow" id="topbar-kicker"></div>
          <h1 id="topbar-title"></h1>
        </div>
        <div class="topbar-actions" id="topbar-actions"></div>
      </header>
      <main class="view" id="view"></main>
    </div>`;
  qs('#app').classList.remove('app-shell');
  qs('#app').classList.add('app-shell');
  updateChrome(getRoute());
}

function updateChrome(route = getRoute()) {
  if (!qs('#topbar-title')) return;
  const info = meta[route.name] || meta.dashboard;
  qs('#topbar-kicker').textContent = info.kicker;
  qs('#topbar-title').textContent = info.title;
  qs('#theme-btn').innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 16);
  renderNav(route);
  renderSiteSwitcher();
  renderGithubMini();
  renderTopbarActions();
}

function renderNav(route) {
  const host = qs('#nav-list');
  if (!host) return;
  host.innerHTML = `<div class="nav-label">工作区</div>` + navItems().map((item) => {
    const active = route.name === item.id;
    const running = item.id === 'deploy' && state.activeJob?.status === 'running';
    return `<a class="nav-item ${active ? 'active' : ''}" href="#/${item.id}" title="${item.label}" aria-label="${item.label}" ${active ? 'aria-current="page"' : ''}>
      <span class="nav-icon">${icon(item.icon, 18)}</span>
      <span>${item.label}</span>
      ${running ? '<span class="nav-badge" title="部署进行中">•</span>' : ''}
    </a>`;
  }).join('');
}

function renderSiteSwitcher() {
  const host = qs('#site-switcher-slot');
  if (!host) return;
  const site = state.site;
  if (!site) {
    host.innerHTML = `
      <span class="site-switcher-mark">${icon('plus', 15)}</span>
      <span class="site-switcher-text">
        <span class="site-switcher-name">选择站点</span>
        <span class="site-switcher-meta">尚未创建站点</span>
      </span>
      <span class="site-switcher-chevron">${icon('chevronDown', 14)}</span>`;
    return;
  }
  host.innerHTML = `
    <span class="site-switcher-mark">${esc(initials(site.name))}</span>
    <span class="site-switcher-text">
      <span class="site-switcher-name">${esc(site.name)}</span>
      <span class="site-switcher-meta">${esc(site.project?.typeLabel || '站点')}</span>
    </span>
    <span class="site-switcher-chevron">${icon('chevronDown', 14)}</span>`;
}

function renderGithubMini() {
  const host = qs('#github-mini-slot');
  if (!host) return;
  const github = state.github;
  if (github?.connected) {
    host.innerHTML = `
      ${github.avatar ? `<img class="avatar" src="${esc(github.avatar)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${esc(initials(github.login))}</span>`}
      <span class="github-mini-text">
        <span class="github-mini-title">${esc(github.login || 'GitHub')}</span>
        <span class="github-mini-sub">已连接 GitHub</span>
      </span>
      <span class="dot ok"></span>`;
  } else {
    host.innerHTML = `
      <span class="avatar" style="border-radius:10px">${icon('github', 16)}</span>
      <span class="github-mini-text">
        <span class="github-mini-title">连接 GitHub</span>
        <span class="github-mini-sub">Pages / Actions</span>
      </span>
      <span class="dot"></span>`;
  }
}

function renderTopbarActions() {
  const host = qs('#topbar-actions');
  if (!host) return;
  const site = state.site;
  const pieces = [];
  if (site) {
    pieces.push(`<span class="chip ${site.stats?.outExists ? 'ok' : ''}">
      <span class="dot ${site.stats?.outExists ? 'ok' : ''}"></span>
      ${site.stats?.outExists ? '产物就绪' : '尚未构建'}
    </span>`);
  }
  if (state.activeJob?.status === 'running') {
    pieces.push(`<button type="button" class="btn btn-sm" data-action="job.dock.console">
      <span class="spinner"></span> 任务进行中
    </button>`);
  }
  const github = state.github;
  pieces.push(`<button type="button" class="btn btn-sm" data-action="github.handle" title="GitHub 账号">
    ${icon('github', 15)}
    <span>${github?.connected ? esc(github.login) : '未登录 GitHub'}</span>
  </button>`);
  pieces.push(`<button type="button" class="icon-btn" data-action="theme.toggle" data-theme-toggle title="切换深浅色" aria-label="切换深浅色">
    ${icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 16)}
  </button>`);
  pieces.push(`<button type="button" class="icon-btn" data-action="help.open" title="使用说明" aria-label="使用说明">${icon('book', 17)}</button>`);
  host.innerHTML = pieces.join('');
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

export function rerender() {
  const route = getRoute();
  const name = views[route.name] ? route.name : 'dashboard';
  const view = views[name];
  document.title = `${meta[name]?.title || '工作台'} · SiteForge 织站工坊`;
  if (currentView && currentView !== view) currentView.destroy?.();
  currentView = view;
  const root = qs('#view');
  root.innerHTML = view.render(state, route);
  try { view.bind(state, route); } catch (e) { console.error(e); toast('页面渲染失败：' + e.message, { type: 'error' }); }
  updateChrome(route);
}

window.addEventListener('hashchange', async () => {
  const ticket = ++routeTicket;
  const allowed = await confirmLeave();
  if (ticket !== routeTicket) return;   // 守卫期间又有新导航，由最新的导航接管
  if (!allowed) {
    restoreRouteHash();
    return;
  }
  commitRouteHash(location.hash || '#/dashboard');
  rerender();
  // 主工作区现在由 #view 自身滚动（全局布局），路由切换时重置其滚动位置，而不是整页 window。
  const viewEl = qs('#view');
  if (viewEl && typeof viewEl.scrollTo === 'function') viewEl.scrollTo({ top: 0, behavior: 'smooth' });
  else window.scrollTo({ top: 0, behavior: 'smooth' });
});

window.addEventListener('sf:rerender', () => rerender());
window.addEventListener('sf:boot', () => { if (qs('#app')?.querySelector('.sidebar')) { updateChrome(getRoute()); } });
window.addEventListener('sf:theme', () => {
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 16);
  });
});
window.addEventListener('sf:job', (event) => {
  clearTimeout(jobDockTimer);
  updateJobDock(event.detail);
  // 只在任务状态变化时重建外壳（nav/topbar），避免任务轮询每 750ms 重建整块 DOM
  const uiKey = `${event.detail?.id || ''}:${event.detail?.status || ''}`;
  if (uiKey !== lastJobUiKey) {
    lastJobUiKey = uiKey;
    updateChrome(getRoute());
  }
});
window.addEventListener('sf:job-done', (event) => {
  const job = event.detail;
  lastJobUiKey = `${job?.id || ''}:${job?.status || ''}`;
  updateJobDock(job);
  updateChrome(getRoute());
  clearTimeout(jobDockTimer);
  jobDockTimer = setTimeout(() => { const dock = qs('#job-dock'); if (dock) dock.hidden = true; }, 8000);
  if (['dashboard', 'deploy', 'servers', 'settings'].includes(getRoute().name)) rerender();
});
window.addEventListener('sf:github-required', () => openLoginModal());

/* ------------------------------------------------------------------ */
/* 任务浮窗                                                            */
/* ------------------------------------------------------------------ */

function updateJobDock(job) {
  const dock = qs('#job-dock');
  if (!dock || !job) return;
  if (job.status === 'running' || job.status === 'success' || job.status === 'error') {
    dock.hidden = false;
    const logs = (state.jobLogs || []).slice(-3);
    dock.innerHTML = `
      <div class="job-dock-head">
        <span class="dot ${job.status === 'running' ? 'accent' : job.status === 'success' ? 'ok' : 'danger'}"></span>
        <span class="job-dock-title">${esc(job.title || '后台任务')}</span>
        <span class="job-dock-status">${job.status === 'running' ? '进行中' : job.status === 'success' ? '已完成' : '失败'}</span>
        <button type="button" class="icon-btn" data-action="job.dock.close" aria-label="收起">${icon('x', 13)}</button>
      </div>
      <div class="job-dock-log">
        ${logs.length ? logs.map((l) => `<div>${esc(l.text)}</div>`).join('') : '<div>等待输出…</div>'}
      </div>
      <div class="job-dock-foot">
        <button type="button" class="btn btn-sm btn-ghost" data-action="job.dock.console">查看日志</button>
        <button type="button" class="btn btn-sm" data-action="job.view">打开控制台</button>
      </div>`;
  }
}

function openJobModal(jobId) {
  const job = state.activeJob;
  if (!job && !jobId) { toast('还没有可查看的任务', { type: 'info' }); return; }
  const id = jobId || job.id;
  if (jobModal) { jobModal.close(); jobModal = null; }
  jobModal = openModal({
    title: job?.title || '任务日志',
    subtitle: '构建与部署输出会实时刷新',
    size: 'wide',
    body: `<div id="job-modal-console">${consoleHtml(job, state.jobLogs, { height: 420 })}</div>`,
    footer: `<button type="button" class="btn" data-copy-log>复制日志</button>
             <button type="button" class="btn btn-primary" data-close>关闭</button>`,
    onMount(el, close) {
      el.querySelector('[data-copy-log]').addEventListener('click', () => {
        copyWithToast(redactText(state.jobLogs.map((l) => `[${l.level}] ${l.text}`).join('\n')), '日志已复制（已脱敏）');
      });
      const onJob = () => {
        const host = el.querySelector('#job-modal-console');
        if (host) {
          host.innerHTML = consoleHtml(state.activeJob, state.jobLogs, { height: 420 });
          const body = host.querySelector('[data-console-body]');
          if (body) body.scrollTop = body.scrollHeight;
        }
      };
      window.addEventListener('sf:job', onJob);
      el.addEventListener('sf:closed', () => window.removeEventListener('sf:job', onJob));
      el.__cleanup = () => window.removeEventListener('sf:job', onJob);
    },
    onClose() {
      jobModal = null;
    },
  });
}

/* ------------------------------------------------------------------ */
/* 登录                                                                */
/* ------------------------------------------------------------------ */

function openLoginModal() {
  const github = state.github || {};
  let closed = false;
  let starting = false;
  let finishing = false;
  let deviceFlow = null;
  let flowToken = 0;
  const stopDeviceFlow = () => {
    flowToken += 1;
    if (deviceFlow) {
      deviceFlow.stop();
      deviceFlow = null;
    }
  };

  const modal = openModal({
    title: '连接 GitHub',
    subtitle: '用于创建仓库、GitHub Pages 与 Actions 自动部署',
    size: 'wide',
    body: `
      <div class="tabs" data-login-tabs>
        <button type="button" class="tab active" data-tab="device">设备码登录（推荐）</button>
        <button type="button" class="tab" data-tab="token">访问令牌登录</button>
      </div>
      <div data-pane="device" style="padding-top:18px">
        <ol class="login-steps">
          <li>在 GitHub 创建 OAuth App，并勾选 <strong>Enable Device Flow</strong>；</li>
          <li>把它的 <strong>Client ID</strong> 填到下面（一次即可，保存在本机）；</li>
          <li>点击「获取登录码」，在打开的 GitHub 页面输入验证码。</li>
        </ol>
        <div class="field" style="margin-top:14px">
          <label for="login-client-id">OAuth App Client ID</label>
          <div class="row">
            <input class="input mono" id="login-client-id" value="${esc(github.clientId || '')}" placeholder="例如 Iv1.0123456789abcdef" autocomplete="off" spellcheck="false">
            <button type="button" class="btn btn-sm" data-open-oauth-app>创建 OAuth App ${icon('external', 13)}</button>
          </div>
          <div class="field-hint">回调地址可以留空；创建后在应用页面确认已启用 Device Flow。</div>
        </div>
        <div class="row" style="margin-top:14px">
          <button type="button" class="btn btn-primary" data-start-device>${icon('github', 15)} 获取登录码</button>
          <span class="faint small" data-device-hint></span>
        </div>
        <div data-device-result></div>
      </div>
      <div data-pane="token" hidden style="padding-top:18px">
        <ol class="login-steps">
          <li>在 GitHub <strong>Settings → Developer settings → Personal access tokens</strong> 创建 Token；</li>
          <li>经典 Token 勾选 <code class="mono">repo</code> 与 <code class="mono">workflow</code>；Fine-grained 需要仓库 Contents / Actions / Workflows / Pages 读写权限；</li>
          <li>粘贴到下面，仅保存在本机（不会回传到浏览器）。</li>
        </ol>
        <div class="field" style="margin-top:14px">
          <label for="login-token">Personal Access Token</label>
          <textarea class="textarea mono" id="login-token" rows="3" placeholder="ghp_… 或 github_pat_…" spellcheck="false"></textarea>
        </div>
        <div class="row" style="margin-top:14px">
          <button type="button" class="btn btn-primary" data-token-login>${icon('key', 15)} 使用令牌连接</button>
          <button type="button" class="btn btn-ghost" data-open-token-page>打开 Token 创建页 ${icon('external', 13)}</button>
        </div>
      </div>
      <div class="info-banner" style="margin-top:18px">
        ${icon('shield', 16)}
        <div><strong>权限说明：</strong>Token 只保存在本机数据目录（权限 600），不会写入站点源码或仓库。不登录也可以使用「本地构建 + 直连服务器」。</div>
      </div>`,
    footer: `<button type="button" class="btn" data-close>稍后再说</button>`,
    onMount(el, close) {
      const tabs = el.querySelectorAll('[data-tab]');
      const panes = el.querySelectorAll('[data-pane]');
      tabs.forEach((tab) => tab.addEventListener('click', () => {
        tabs.forEach((t) => t.classList.toggle('active', t === tab));
        panes.forEach((pane) => { pane.hidden = pane.dataset.pane !== tab.dataset.tab; });
      }));

      const finish = async () => {
        if (finishing || closed) return;
        finishing = true;
        stopDeviceFlow();
        try {
          await refreshBootstrap({ silent: true });
          toast('GitHub 已连接', { type: 'ok' });
          closed = true;
          close();
          rerender();
        } finally {
          finishing = false;
        }
      };

      el.querySelector('[data-open-oauth-app]').addEventListener('click', () => {
        window.open('https://github.com/settings/applications/new', '_blank', 'noopener');
      });
      el.querySelector('[data-open-token-page]').addEventListener('click', () => {
        window.open('https://github.com/settings/tokens/new?scopes=repo,workflow&description=SiteForge', '_blank', 'noopener');
      });

      el.querySelector('[data-start-device]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (starting || finishing) return;   // 申请中/完成中重复点击不创建第二个流程
        const clientId = el.querySelector('#login-client-id').value.trim();
        if (!clientId) { toast('请先填写 OAuth App 的 Client ID', { type: 'warn' }); return; }
        starting = true;
        stopDeviceFlow();   // 重新获取登录码前完整清理上一轮轮询与迟到响应
        const token = flowToken;
        setButtonLoading(button, true, '申请中…');
        try {
          const res = await api.post('/api/github/device/start', { clientId });
          if (closed || token !== flowToken) return;
          const result = el.querySelector('[data-device-result]');
          result.innerHTML = `
            <div class="device-code">
              <span class="device-code-value" data-code>${esc(res.userCode)}</span>
              <button type="button" class="btn btn-sm" data-copy-code>复制</button>
            </div>
            <div class="row" style="justify-content:center;gap:8px">
              <button type="button" class="btn btn-primary" data-open-verify>打开 GitHub 并输入验证码 ${icon('external', 13)}</button>
            </div>
            <div class="device-status"><span class="spinner"></span><span data-device-status>等待你在 GitHub 中确认…</span></div>`;
          result.querySelector('[data-copy-code]').addEventListener('click', () => copyWithToast(res.userCode, '验证码已复制'));
          result.querySelector('[data-open-verify]').addEventListener('click', () => {
            const verifyUrl = /^https?:\/\//i.test(String(res.verificationUri || ''))
              ? res.verificationUri
              : 'https://github.com/login/device';
            window.open(verifyUrl, '_blank', 'noopener');
          });
          const statusEl = result.querySelector('[data-device-status]');
          const poller = createDeviceFlowPoller({
            request: () => api.post('/api/github/device/poll', { flowId: res.flowId }),
            onStatus: (status, info = {}) => {
              if (closed) return;
              if (status === 'authorized') {
                statusEl.textContent = '授权成功，正在完成登录…';
                finish();
                return;
              }
              if (status === 'expired') { statusEl.textContent = '验证码已过期，请重新获取'; return; }
              if (status === 'denied') { statusEl.textContent = '你取消了授权'; return; }
              if (status === 'error') { statusEl.textContent = info.message || '轮询失败，稍后自动重试'; return; }
              statusEl.textContent = '等待你在 GitHub 中确认…';
            },
          });
          deviceFlow = poller;
          poller.start(res.interval);
        } catch (error) {
          if (!closed && token === flowToken) toast(error.message, { type: 'error', duration: 6000 });
        } finally {
          starting = false;
          if (!closed) setButtonLoading(button, false);
        }
      });

      el.querySelector('[data-token-login]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const input = el.querySelector('#login-token');
        const token = input.value.trim();
        if (!token) { toast('请填写 GitHub Token', { type: 'warn' }); return; }
        setButtonLoading(button, true, '验证中…');
        try {
          await api.post('/api/github/token', { token });
          await finish();
        } catch (error) {
          toast(error.message, { type: 'error', duration: 7000 });
        } finally {
          input.value = '';   // 成功或失败都清空，避免明文滞留在 DOM
          setButtonLoading(button, false);
        }
      });
    },
    onClose() {
      closed = true;
      stopDeviceFlow();
    },
  });
  return modal;
}

/* ------------------------------------------------------------------ */
/* 站点弹窗                                                            */
/* ------------------------------------------------------------------ */

function openSiteModal() {
  const sites = state.sites || [];
  const body = `
    <div class="site-list">
      ${sites.length ? sites.map((site) => `
        <button type="button" class="site-option ${state.site?.id === site.id ? 'active' : ''}" data-site-id="${esc(site.id)}">
          <span class="site-switcher-mark">${esc(initials(site.name))}</span>
          <span class="site-option-main">
            <span class="site-option-name">${esc(site.name)} ${state.site?.id === site.id ? '<span class="chip accent">当前</span>' : ''}</span>
            <span class="site-option-path">${esc(site.path)}</span>
          </span>
          <span class="chip">${esc(site.project?.typeLabel || '站点')}</span>
        </button>`).join('') : `<div class="empty"><p>还没有站点，先创建一个吧。</p></div>`}
    </div>
    <div class="row" style="margin-top:14px">
      <button type="button" class="btn btn-primary" data-create-site>${icon('plus', 15)} 创建新站点</button>
      <button type="button" class="btn" data-import-site>${icon('folderOpen', 15)} 导入已有项目</button>
    </div>`;
  openModal({
    title: '切换站点',
    subtitle: '每个站点可以是独立的 Astro / Hexo / Hugo 等静态项目',
    body,
    footer: `<button type="button" class="btn" data-close>关闭</button>`,
    onMount(el, close) {
      el.querySelectorAll('[data-site-id]').forEach((button) => button.addEventListener('click', async () => {
        const id = button.dataset.siteId;
        if (id === state.site?.id) { close(); return; }
        // 切换站点会丢弃未保存的编辑内容，必须先过离开守卫
        if (!(await confirmLeave())) return;
        await run(async () => {
          await api.post('/api/sites/activate', { id });
          await refreshBootstrap({ silent: true });
          close();
          toast('已切换站点', { type: 'ok' });
          navigate('dashboard');
          rerender();
        });
      }));
      el.querySelector('[data-create-site]').addEventListener('click', () => { close(); openCreateSiteModal(); });
      el.querySelector('[data-import-site]').addEventListener('click', () => { close(); openImportSiteModal(); });
    },
  });
}

function openCreateSiteModal() {
  const baseDir = state.app?.defaultSiteBaseDir || '';
  const template = state.templates?.[0];
  let directoryTouched = false;
  const initialName = '';
  const body = `
    <form id="create-site-form" class="col" style="gap:16px">
      ${template ? `<button type="button" class="template-card selected">
        <span class="template-preview" aria-hidden="true"></span>
        <span>
          <h4>${esc(template.name)}</h4>
          <p>${esc(template.description || template.tagline || '')}</p>
          <span class="chip" style="margin-top:8px">${esc(template.stack || 'Astro')}</span>
        </span>
      </button>` : ''}
      <div class="field-row">
        <div class="field">
          <label for="site-name">站点名称</label>
          <input class="input" id="site-name" name="name" value="${esc(initialName)}" placeholder="例如：我的笔记" required>
        </div>
        <div class="field">
          <label for="site-author">作者</label>
          <input class="input" id="site-author" name="author" placeholder="你的名字">
        </div>
      </div>
      <div class="field">
        <label for="site-title">站点标题</label>
        <input class="input" id="site-title" name="title" placeholder="显示在首页与浏览器标签上的标题">
      </div>
      <div class="field">
        <label for="site-desc">一句话简介</label>
        <input class="input" id="site-desc" name="description" placeholder="记录想法、作品与日常。">
      </div>
      <div class="field">
        <label for="site-dir">站点目录</label>
        <input class="input mono" id="site-dir" name="directory" value="${esc(baseDir ? `${baseDir}${baseDir.includes('\\') ? '\\' : '/'}my-site` : '')}" placeholder="选择一个空目录" required>
        <div class="field-hint">目录必须为空。创建后会自动写入 Astro 博客模板，构建前需要安装依赖（工具会提示）。</div>
      </div>
      <div class="info-banner">
        ${icon('sparkles', 16)}
        <div>创建完成后，可以在「内容」里写第一篇文章，再去「部署」把站点送上线。</div>
      </div>
    </form>`;
  openModal({
    title: '创建新站点',
    subtitle: '从模板开始，或之后导入已有项目',
    body,
    footer: `<button type="button" class="btn" data-close>取消</button>
             <button type="button" class="btn btn-primary" data-submit-site>${icon('sparkles', 15)} 创建站点</button>`,
    onMount(el, close) {
      const form = el.querySelector('#create-site-form');
      const nameInput = el.querySelector('#site-name');
      const titleInput = el.querySelector('#site-title');
      const dirInput = el.querySelector('#site-dir');
      const updateDir = () => {
        if (directoryTouched) return;
        const slug = slugify(nameInput.value) || 'my-site';
        const base = state.app?.defaultSiteBaseDir || '';
        dirInput.value = base ? `${base}${base.includes('\\') ? '\\' : '/'}${slug}` : slug;
      };
      nameInput.addEventListener('input', () => {
        updateDir();
        if (!titleInput.value) titleInput.placeholder = nameInput.value || '显示在首页与浏览器标签上的标题';
      });
      dirInput.addEventListener('input', () => { directoryTouched = true; });
      const submit = async (event) => {
        event.preventDefault();
        const values = formValues(form);
        values.templateId = template?.id || 'astro-journal';
        if (!values.name) { toast('请填写站点名称', { type: 'warn' }); return; }
        if (!values.directory) { toast('请填写站点目录', { type: 'warn' }); return; }
        const button = el.querySelector('[data-submit-site]');
        if (!(await confirmLeave())) return;
        setButtonLoading(button, true, '创建中…');
        try {
          await api.post('/api/sites/create', values);
          await refreshBootstrap({ silent: true });
          close();
          toast('站点已创建', { type: 'ok' });
          navigate('dashboard');
          rerender();
        } catch (error) {
          toast(error.message, { type: 'error', duration: 7000 });
        } finally {
          setButtonLoading(button, false);
        }
      };
      form.addEventListener('submit', submit);
      el.querySelector('[data-submit-site]').addEventListener('click', () => form.requestSubmit());
      setTimeout(() => nameInput.focus(), 60);
    },
  });
}

function openImportSiteModal() {
  openModal({
    title: '导入已有项目',
    subtitle: '支持 Astro、Hexo、Hugo、VitePress、Vite 与普通静态目录',
    body: `
      <form id="import-site-form" class="col" style="gap:14px">
        <div class="field">
          <label for="import-path">项目目录</label>
          <input class="input mono" id="import-path" name="path" placeholder="例如 D:\\Blogs\\my-astro-site" required>
          <div class="field-hint">工具会自动识别内容目录、构建命令与产物目录，并保留你原有的项目结构。</div>
        </div>
        <div class="field">
          <label for="import-name">显示名称（可选）</label>
          <input class="input" id="import-name" name="name" placeholder="默认使用目录名">
        </div>
      </form>`,
    footer: `<button type="button" class="btn" data-close>取消</button>
             <button type="button" class="btn btn-primary" data-submit-import>${icon('folderOpen', 15)} 导入站点</button>`,
    onMount(el, close) {
      const form = el.querySelector('#import-site-form');
      el.querySelector('[data-submit-import]').addEventListener('click', () => form.requestSubmit());
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const values = formValues(form);
        if (!values.path) { toast('请填写项目目录', { type: 'warn' }); return; }
        const button = el.querySelector('[data-submit-import]');
        if (!(await confirmLeave())) return;
        setButtonLoading(button, true, '导入中…');
        try {
          await api.post('/api/sites/open', values);
          await refreshBootstrap({ silent: true });
          close();
          toast('站点已导入', { type: 'ok' });
          navigate('dashboard');
          rerender();
        } catch (error) {
          toast(error.message, { type: 'error', duration: 7000 });
        } finally {
          setButtonLoading(button, false);
        }
      });
      setTimeout(() => el.querySelector('#import-path').focus(), 60);
    },
  });
}

function openHelpModal() {
  openModal({
    title: 'SiteForge 使用说明',
    subtitle: '本地优先，三条部署路线随时可切换',
    size: 'wide',
    body: `
      <div class="col" style="gap:16px">
        <div class="info-banner">
          ${icon('info', 16)}
          <div>所有内容都存在你自己的电脑上；密钥与 Token 只写入本机数据目录，不随站点源码提交。</div>
        </div>
        <div>
          <div class="section-title" style="font-size:1rem">${icon('pen', 17)} 写作与构建</div>
          <ol class="login-steps" style="margin-top:8px">
            <li>在「内容」中新建文章，支持 Markdown、实时预览、拖拽或粘贴图片；</li>
            <li>「素材」统一管理 public 目录下的图片，复制 Markdown / URL 直接引用；</li>
            <li>点「构建站点」执行 npm run build，产物默认在 dist；</li>
            <li>构建成功后可本地预览，或下载 zip 手动上传。</li>
          </ol>
        </div>
        <div>
          <div class="section-title" style="font-size:1rem">${icon('rocket', 17)} 三种部署路线</div>
          <ol class="login-steps" style="margin-top:8px">
            <li><strong>本地构建 → 直连服务器：</strong>SSH 上传 tar 包，服务器端自动备份 + rsync 替换；支持多服务器与回滚；</li>
            <li><strong>本地构建 → GitHub Pages：</strong>自动创建仓库、推送 gh-pages 分支、开启 Pages，返回访问地址；</li>
            <li><strong>Actions 构建 → 服务器：</strong>生成工作流并写入 Secrets，推送源码后由 GitHub 构建并部署。</li>
          </ol>
        </div>
        <div>
          <div class="section-title" style="font-size:1rem">${icon('key', 17)} 快捷键</div>
          <div class="row" style="margin-top:8px;flex-wrap:wrap">
            <span class="kbd">Ctrl</span><span class="kbd">S</span><span class="small muted">保存文章</span>
            <span class="kbd">Esc</span><span class="small muted">关闭弹窗</span>
          </div>
        </div>
        <div class="row" style="justify-content:space-between;flex-wrap:wrap">
          <span class="faint small">数据目录：<span class="mono">${esc(state.app?.dataDir || '')}</span></span>
          <button type="button" class="btn btn-sm" data-open-data-folder>打开数据目录</button>
        </div>
      </div>`,
    footer: `<button type="button" class="btn btn-primary" data-close>知道了</button>`,
    onMount(el) {
      el.querySelector('[data-open-data-folder]')?.addEventListener('click', () => {
        api.post('/api/open-path', { target: 'data' }).catch((e) => toast(e.message, { type: 'error' }));
      });
    },
  });
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

onSessionInvalid(() => {
  closeAllOverlays();
  document.getElementById('app').innerHTML = `
    <div style="min-height:100vh;display:grid;place-content:center;justify-items:center;gap:10px;text-align:center;padding:24px">
      <div class="brand-mark" aria-hidden="true"></div>
      <h2 style="font-family:var(--serif)">编辑会话已失效</h2>
      <p class="muted small">刷新页面即可重新获取会话令牌。</p>
      <button class="btn btn-primary" id="reload-btn">刷新页面</button>
    </div>`;
  document.getElementById('reload-btn')?.addEventListener('click', () => location.reload());
});

async function start() {
  applyTheme();
  try {
    await loadBootstrap();
  } catch (e) {
    document.getElementById('app').innerHTML = `
      <div style="min-height:100vh;display:grid;place-content:center;justify-items:center;gap:12px;text-align:center;padding:24px">
        <div class="brand-mark"></div>
        <h2 style="font-family:var(--serif)">无法载入 SiteForge</h2>
        <p class="muted small">${esc(e.message)}</p>
        <button class="btn btn-primary" id="retry-btn">重试</button>
      </div>`;
    document.getElementById('retry-btn')?.addEventListener('click', () => location.reload());
    return;
  }
  renderShell();
  rerender();
  window.addEventListener('beforeunload', (event) => {
    if (content?.hasUnsaved?.()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

start();

// 前端异常上报到本机日志，便于排查（不上传任何第三方）
window.addEventListener('error', (event) => {
  if (event.target && event.target !== window) return; // 资源加载失败不当作脚本异常
  api.post('/api/client-log', {
    level: 'ERROR',
    message: redactText(event.message || '前端脚本错误'),
    stack: redactText(event.error?.stack || ''),
  }).catch(() => {});
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  api.post('/api/client-log', {
    level: 'ERROR',
    message: redactText(reason?.message || String(reason || '未处理的 Promise 拒绝')),
    stack: redactText(reason?.stack || ''),
  }).catch(() => {});
});
