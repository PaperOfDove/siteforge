import { icon } from '../icons.js';
import { api, downloadBuildZip } from '../api.js';
import { state, navigate, watchJob, requestRerender } from '../core.js';
import { toast, setButtonLoading, copyWithToast, confirmDialog } from '../ui.js';
import { consoleHtml } from '../console.js';
import {
  esc, timeAgo, formatDate, formatBytes, formatDuration, modeLabel, statusLabel, truncate, redactText,
  pagesPendingNotice, nextDeployPanelState, toggleDeployPanel,
} from '../utils.js';

const deployState = {
  siteId: null,
  open: { local: true, pages: false, actions: false },
  appliedMode: '',
  selectedServers: [],
  selectionInitialized: false,
  serverSignature: '',
  buildFirst: true,
  pages: { repo: '', customDomain: '', adapt: true },
  actions: { repo: '', syncSource: 'full', dispatch: true, privateRepo: true },
  repos: [],
  reposLoaded: false,
  reposLoading: false,
  jobListener: null,
  doneListener: null,
  defaultsApplied: false,
};

function siteBusy() {
  return state.activeJob?.status === 'running'
    && (!state.activeJob.siteId || state.activeJob.siteId === state.site?.id);
}

function siteRepoDefault() {
  // 只在切换站点后补一次默认值：用户清空自定义域名（用于解除此前由 SiteForge 绑定的域名）后
  // 不能被后续重渲染重新填回 repo.customDomain
  if (deployState.defaultsApplied) return;
  deployState.defaultsApplied = true;
  const repo = state.site?.repo;
  if (!deployState.pages.repo && repo?.name) deployState.pages.repo = repo.name;
  if (!deployState.pages.customDomain && repo?.customDomain) deployState.pages.customDomain = repo.customDomain;
  if (!deployState.actions.repo && repo?.name) deployState.actions.repo = repo.name;
}

/**
 * 服务器集合指纹：服务器 id、启用状态与密钥可用性变化时才重新初始化选择。
 * 仅修改名称/备注等不会触发重新初始化；用户手动勾选/取消只改 selectedServers，不改指纹。
 */
export function serverSelectionSignature(servers = []) {
  return (servers || []).map((server) => [
    server?.id || '',
    server?.enabled === false ? '0' : '1',
    server?.keyConfigured ? '1' : '0',
    server?.authType || '',
    server?.keyPath || '',
  ].join(':')).join('|');
}

/**
 * 默认勾选：优先「已启用且密钥可用」的服务器；全部不可用时退回到所有已启用服务器；
 * 绝不自动选中停用服务器（没有任何已启用服务器时返回空数组）。
 */
export function defaultServerSelection(servers = []) {
  const enabled = (servers || []).filter((server) => server && server.enabled !== false);
  if (!enabled.length) return [];
  const usable = enabled.filter((server) => server.keyConfigured || server.authType === 'agent');
  return (usable.length ? usable : enabled).map((server) => server.id);
}

/**
 * 站点切换 / 服务器集合变化时重新初始化选择：
 * - 保留仍然存在且已启用的已选服务器（不误清空有效选择）；
 * - 已删除或已停用的服务器移出选择（不自动选中停用服务器）；
 * - 合并默认勾选，使新增服务器与默认规则生效。
 */
export function reconcileServerSelection(selected = [], servers = []) {
  const enabledIds = new Set((servers || []).filter((server) => server && server.enabled !== false).map((server) => server.id));
  const kept = [...new Set(selected || [])].filter((id) => enabledIds.has(id));
  return [...new Set([...kept, ...defaultServerSelection(servers)])];
}

/** 纯逻辑：勾选/取消某台服务器后的新选择（两个面板与提交共用同一份 selectedServers） */
export function applyServerToggle(selected = [], id, checked) {
  if (!id) return [...(selected || [])];
  if (checked) return (selected || []).includes(id) ? [...selected] : [...(selected || []), id];
  return (selected || []).filter((item) => item !== id);
}

function initSelection() {
  const servers = state.servers || [];
  const signature = serverSelectionSignature(servers);
  if (deployState.selectionInitialized && deployState.serverSignature === signature) return;
  deployState.selectionInitialized = true;
  deployState.serverSignature = signature;
  deployState.selectedServers = reconcileServerSelection(deployState.selectedServers, servers);
}

/** 把 selectedServers 同步到两个面板的复选框、行选中样式、已选计数与部署按钮 */
function syncServerSelectorDom() {
  const selected = new Set(deployState.selectedServers);
  document.querySelectorAll('[data-server-check]').forEach((input) => {
    input.checked = selected.has(input.dataset.serverCheck);
  });
  document.querySelectorAll('[data-server-row]').forEach((row) => {
    row.classList.toggle('selected', selected.has(row.dataset.serverRow));
  });
  document.querySelectorAll('[data-server-count]').forEach((label) => {
    label.textContent = serverCountHint();
  });
  const canDeploy = Boolean(state.servers?.length && deployState.selectedServers.length && !siteBusy());
  document.querySelectorAll('[data-deploy-submit]').forEach((button) => {
    // setButtonLoading 正在提交（已记录 originalHtml）时不要覆盖它的禁用状态
    if (button.dataset.originalHtml !== undefined) return;
    button.disabled = !canDeploy;
  });
}

function serverSelector() {
  if (!state.servers?.length) {
    return `<div class="info-banner">${icon('server', 16)}
      <div>还没有配置服务器。<strong>本地构建 + 直连服务器</strong>需要至少一台服务器，或改用 GitHub Pages。</div>
    </div>
    <div style="margin-top:10px"><button type="button" class="btn" data-action="deploy.manageServers">${icon('plus', 14)} 添加服务器</button></div>`;
  }
  return `<div class="server-select-list">
    ${state.servers.map((server) => `
      <label class="server-select ${deployState.selectedServers.includes(server.id) ? 'selected' : ''}" data-server-row="${esc(server.id)}">
        <input type="checkbox" data-server-check="${esc(server.id)}" ${deployState.selectedServers.includes(server.id) ? 'checked' : ''}>
        <span class="server-select-main">
          <span class="server-select-name">${esc(server.name)} ${server.enabled ? '' : '<span class="chip warn">已停用</span>'}</span>
          <span class="server-select-meta">${esc(server.user)}@${esc(server.host)}:${server.port} · ${esc(server.remotePath)}</span>
        </span>
        <span class="chip ${server.lastDeployStatus === 'success' ? 'ok' : ''}">${server.lastDeployStatus ? esc(statusLabel(server.lastDeployStatus)) : '未部署'}</span>
      </label>`).join('')}
  </div>`;
}

function serverCountHint() {
  const count = deployState.selectedServers.length;
  if (!state.servers?.length) return '未配置服务器';
  return `已选择 ${count} / ${state.servers.length} 台服务器`;
}

function pagesPreviewUrl() {
  const login = state.github?.login || '<用户名>';
  const repo = deployState.pages.repo || '<仓库名>';
  const domain = deployState.pages.customDomain.trim();
  if (domain) return `https://${domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}/`;
  if (repo === `${login}.github.io`) return `https://${login}.github.io/`;
  return `https://${login}.github.io/${repo}/`;
}

function panelHead(mode, num, iconName, title, desc, locked = false) {
  const bodyId = `mode-panel-body-${mode}`;
  return `
    <div class="mode-panel-head" data-action="deploy.toggle" data-mode="${mode}" role="button" tabindex="0"
      aria-expanded="${deployState.open[mode] ? 'true' : 'false'}" aria-controls="${bodyId}">
      <div class="mode-panel-num">${num}</div>
      <div style="min-width:0">
        <div class="mode-panel-title">${icon(iconName, 17)} ${title}
          ${locked ? `<span class="chip warn">${icon('lock', 11)} 需要 GitHub</span>` : ''}
        </div>
        <div class="mode-panel-desc">${desc}</div>
      </div>
      <span class="mode-panel-toggle">${icon('chevronDown', 18)}</span>
    </div>`;
}

function localPanel() {
  return `
    <section class="mode-panel ${deployState.open.local ? 'open' : ''}">
      ${panelHead('local', '01', 'server', '本地构建 · 直连服务器', '在本机构建，然后通过 SSH 把产物同步到你的服务器；支持多服务器与回滚。')}
      <div class="mode-panel-body" id="mode-panel-body-local" ${deployState.open.local ? '' : 'hidden'}>
        <div class="mode-form">
          <div class="mode-form-main">
            <div class="field">
              <label>目标服务器 <span class="faint tiny" data-server-count>${esc(serverCountHint())}</span></label>
              ${serverSelector()}
            </div>
            <div class="row" style="justify-content:space-between;flex-wrap:wrap">
              <label class="check">
                <input type="checkbox" data-deploy-toggle="buildFirst" ${deployState.buildFirst ? 'checked' : ''}>
                部署前重新构建（首次会自动安装依赖）
              </label>
              <button type="button" class="btn btn-sm btn-ghost" data-action="deploy.zip">${icon('download', 13)} 下载构建包</button>
            </div>
            <div class="info-banner">${icon('info', 16)}
              <div>服务器端会先备份当前版本，再用 rsync（或 cp）替换站点目录。部署完成后可在「服务器」页回滚。</div>
            </div>
          </div>
          <aside class="mode-form-side">
            <h4>${icon('server', 15)} 这条路线适合</h4>
            <ol>
              <li>拥有自己的云服务器（Nginx / 宝塔）</li>
              <li>想在本地完全掌控每次构建</li>
              <li>需要同时发布到多台机器</li>
            </ol>
            <div class="divider" style="margin:4px 0"></div>
            <div class="row between">
              <span class="small muted">服务器</span>
              <span class="mono small">${state.servers?.length || 0} 台</span>
            </div>
            <div class="row between">
              <span class="small muted">SSH</span>
              <span class="mono small">${state.diagnostics?.tools?.ssh?.available ? '可用' : '未检测到'}</span>
            </div>
            <button type="button" class="btn btn-primary btn-block" data-action="deploy.local" data-deploy-submit="local" ${state.servers?.length && deployState.selectedServers.length && !siteBusy() ? '' : 'disabled'}>${icon('rocket', 15)} 构建并部署</button>
          </aside>
        </div>
      </div>
    </section>`;
}

function pagesPanel() {
  const github = state.github;
  if (!github?.connected) {
    return `
      <section class="mode-panel ${deployState.open.pages ? 'open' : ''}">
        ${panelHead('pages', '02', 'globe', '本地构建 · GitHub Pages', '发布到 GitHub 免费托管，无需服务器；自动创建仓库并开启 Pages。', true)}
        <div class="mode-panel-body" id="mode-panel-body-pages" ${deployState.open.pages ? '' : 'hidden'}>
          <div class="empty" style="padding:34px">
            <div class="empty-icon">${icon('lock', 22)}</div>
            <h3>需要连接 GitHub</h3>
            <p>连接后可一键创建仓库、发布 gh-pages 分支并开启 Pages。不登录时仍可使用左侧的服务器部署。</p>
            <button type="button" class="btn btn-primary" data-action="github.login">${icon('github', 15)} 连接 GitHub</button>
          </div>
        </div>
      </section>`;
  }
  const repoHint = deployState.pages.repo === `${github.login}.github.io`
    ? '这是专属仓库，站点会部署到根路径（base 为 /）。'
    : '普通仓库会部署到 /仓库名 子路径，工具会自动写入 base 配置。';

  return `
    <section class="mode-panel ${deployState.open.pages ? 'open' : ''}">
      ${panelHead('pages', '02', 'globe', '本地构建 · GitHub Pages', '本地构建后发布到 gh-pages 分支，由 GitHub 免费托管并自动配置 HTTPS。')}
      <div class="mode-panel-body" id="mode-panel-body-pages" ${deployState.open.pages ? '' : 'hidden'}>
        <div class="mode-form">
          <div class="mode-form-main">
            <div class="field">
              <label>仓库</label>
              <div class="row">
                <span class="mono small muted">${esc(github.login)} /</span>
                <input class="input mono" data-deploy-field="pages.repo" value="${esc(deployState.pages.repo)}" placeholder="my-site" spellcheck="false">
                <button type="button" class="btn btn-sm" data-action="deploy.repos" ${deployState.reposLoading ? 'disabled' : ''}>
                  ${deployState.reposLoading ? '<span class="spinner"></span>' : icon('refresh', 13)} 仓库列表
                </button>
              </div>
              <div class="field-hint">仓库不存在会自动创建为公开仓库（Pages 免费版只支持公开仓库）。</div>
            </div>
            ${deployState.repos.length ? `
              <div class="field">
                <label>或从已有仓库选择</label>
                <select class="select" data-repo-pick>
                  <option value="">手动填写 / 新建仓库</option>
                  ${deployState.repos.map((repo) => `<option value="${esc(repo.name)}" ${deployState.pages.repo === repo.name ? 'selected' : ''}>${esc(repo.fullName)}${repo.private ? '（私有）' : ''}${repo.hasPages ? ' · Pages' : ''}</option>`).join('')}
                </select>
              </div>` : ''}
            <div class="field-row">
              <div class="field">
                <label>自定义域名（可选）</label>
                <input class="input mono" data-deploy-field="pages.customDomain" value="${esc(deployState.pages.customDomain)}" placeholder="blog.example.com">
                <div class="field-hint">清空后发布可解除此前由 SiteForge 写入 <span class="mono">public/CNAME</span> 并绑定到 GitHub Pages 的自定义域名；你手动维护的 CNAME 不会被删除。</div>
              </div>
              <div class="field">
                <label>部署地址预览</label>
                <div class="input mono" style="display:flex;align-items:center;color:var(--muted);overflow:auto">${esc(pagesPreviewUrl())}</div>
              </div>
            </div>
            <label class="check">
              <input type="checkbox" data-deploy-toggle="pages.adapt" ${deployState.pages.adapt ? 'checked' : ''}>
              自动写入 site / base 配置（Astro 项目）
            </label>
            <div class="info-banner">${icon('info', 16)}
              <div>${esc(repoHint)} 构建产物会强制覆盖 <span class="mono">gh-pages</span> 分支；GitHub 通常需要 30–90 秒完成发布。</div>
            </div>
          </div>
          <aside class="mode-form-side">
            <h4>${icon('globe', 15)} 这条路线适合</h4>
            <ol>
              <li>没有云服务器，想零成本上线</li>
              <li>博客 / 作品集 / 文档站</li>
              <li>可以接受 github.io 的访问速度</li>
            </ol>
            <div class="divider" style="margin:4px 0"></div>
            <div class="row between"><span class="small muted">账号</span><span class="mono small">${esc(github.login)}</span></div>
            <div class="row between"><span class="small muted">分支</span><span class="mono small">gh-pages</span></div>
            ${state.site?.pages?.url && /^https?:\/\//i.test(state.site.pages.url) ? `<a class="btn btn-sm btn-block" href="${esc(state.site.pages.url)}" target="_blank" rel="noreferrer">${icon('external', 13)} 打开当前站点</a>` : ''}
            <button type="button" class="btn btn-primary btn-block" data-action="deploy.pages" ${siteBusy() ? 'disabled' : ''}>${icon('rocket', 15)} 构建并发布</button>
          </aside>
        </div>
      </div>
    </section>`;
}

function actionsPanel() {
  const github = state.github;
  if (!github?.connected) {
    return `
      <section class="mode-panel ${deployState.open.actions ? 'open' : ''}">
        ${panelHead('actions', '03', 'gitBranch', 'Actions 构建 · 部署服务器', '把构建交给 GitHub Actions，每次 push 自动构建并部署到服务器。', true)}
        <div class="mode-panel-body" id="mode-panel-body-actions" ${deployState.open.actions ? '' : 'hidden'}>
          <div class="empty" style="padding:34px">
            <div class="empty-icon">${icon('lock', 22)}</div>
            <h3>需要连接 GitHub</h3>
            <p>连接后可自动生成部署工作流、写入 Secrets，并在 GitHub 云端完成构建。</p>
            <button type="button" class="btn btn-primary" data-action="github.login">${icon('github', 15)} 连接 GitHub</button>
          </div>
        </div>
      </section>`;
  }
  return `
    <section class="mode-panel ${deployState.open.actions ? 'open' : ''}">
      ${panelHead('actions', '03', 'gitBranch', 'Actions 构建 · 部署服务器', '自动生成工作流与仓库 Secrets，由 GitHub 构建并直接部署到服务器。')}
      <div class="mode-panel-body" id="mode-panel-body-actions" ${deployState.open.actions ? '' : 'hidden'}>
        <div class="mode-form">
          <div class="mode-form-main">
            <div class="field">
              <label>仓库</label>
              <div class="row">
                <span class="mono small muted">${esc(github.login)} /</span>
                <input class="input mono" data-deploy-field="actions.repo" value="${esc(deployState.actions.repo)}" placeholder="my-site" spellcheck="false">
              </div>
              <div class="field-hint">源码会同步到这个仓库（不会提交 node_modules 与构建产物），工作流写在 .github/workflows/siteforge-deploy.yml。</div>
            </div>
            <label class="check">
              <input type="checkbox" data-deploy-toggle="actions.privateRepo" ${deployState.actions.privateRepo ? 'checked' : ''}>
              创建为私有仓库（推荐：源码不公开；已存在的仓库不会改变可见性）
            </label>
            <div class="field">
              <label>部署目标 <span class="faint tiny" data-server-count>${esc(serverCountHint())}</span></label>
              ${serverSelector()}
            </div>
            <div class="field-row">
              <div class="field">
                <label>源码同步方式</label>
                <select class="select" data-deploy-field="actions.syncSource">
                  <option value="full" ${deployState.actions.syncSource === 'full' ? 'selected' : ''}>同步本机源码到仓库（推荐）</option>
                  <option value="workflow-only" ${deployState.actions.syncSource === 'workflow-only' ? 'selected' : ''}>只写工作流与 Secrets（源码由 git push 维护）</option>
                </select>
              </div>
              <div class="field">
                <label>完成后</label>
                <label class="check" style="min-height:38px">
                  <input type="checkbox" data-deploy-toggle="actions.dispatch" ${deployState.actions.dispatch ? 'checked' : ''}>
                  立即触发并等待运行结果
                </label>
              </div>
            </div>
            <div class="info-banner">${icon('shield', 16)}
              <div>服务器私钥会通过 GitHub Secrets API 使用 libsodium sealed box 加密后写入仓库，不会以明文出现在工作流或源码里。Token 需要 <span class="mono">workflow</span> 权限。</div>
            </div>
          </div>
          <aside class="mode-form-side">
            <h4>${icon('gitBranch', 15)} 这条路线适合</h4>
            <ol>
              <li>拥有云服务器并希望自动发布</li>
              <li>更新频繁，不想每次手动构建</li>
              <li>希望部署日志留在 GitHub</li>
            </ol>
            <div class="divider" style="margin:4px 0"></div>
            <div class="row between"><span class="small muted">Secrets</span><span class="mono small">${state.servers.length * 5} 项</span></div>
            <div class="row between"><span class="small muted">工作流</span><span class="mono small">siteforge-deploy.yml</span></div>
            <button type="button" class="btn btn-primary btn-block" data-action="deploy.actions" data-deploy-submit="actions" ${state.servers?.length && deployState.selectedServers.length && !siteBusy() ? '' : 'disabled'}>${icon('gitBranch', 15)} 生成并部署</button>
          </aside>
        </div>
      </div>
    </section>`;
}

function renderJobResult(job) {
  if (!job) return '';
  const result = job.result;
  const links = [];
  const pendingIsPages = job.type === 'deploy-pages' || result?.mode === 'pages';
  const pendingNote = result?.state === 'pending'
    ? `<div class="info-banner" style="margin-top:10px">${icon('info', 14)}<div>${pendingIsPages
        ? esc(pagesPendingNotice(result))
        : '工作流已触发但仍在运行，本次任务记为「已触发」；请点「查看 Actions」确认最终结果。'}</div></div>`
    : '';
  if (result?.url && /^https?:/.test(result.url)) links.push(`<a class="btn btn-sm" href="${esc(result.url)}" target="_blank" rel="noreferrer">${icon('external', 13)} 打开站点</a>`);
  if (result?.runUrl && /^https?:\/\//i.test(result.runUrl)) links.push(`<a class="btn btn-sm" href="${esc(result.runUrl)}" target="_blank" rel="noreferrer">${icon('github', 13)} 查看 Actions</a>`);
  if (result?.repo) links.push(`<a class="btn btn-sm" href="https://github.com/${esc(result.repo)}" target="_blank" rel="noreferrer">${icon('gitBranch', 13)} 仓库</a>`);
  if (!links.length && !pendingNote) return '';
  return `${pendingNote}<div class="row" style="margin-top:10px;flex-wrap:wrap">${links.join('')}</div>`;
}

export function render(appState) {
  const site = appState.site;
  if (!site) {
    return `<div class="empty">
      <div class="empty-icon">${icon('rocket', 24)}</div>
      <h3>还没有站点</h3>
      <p>创建或导入站点后，可以选择服务器、GitHub Pages 或 Actions 发布。</p>
      <div class="empty-actions"><button type="button" class="btn btn-primary" data-action="site.create">创建站点</button></div>
    </div>`;
  }
  if (deployState.siteId !== site.id) {
    deployState.siteId = site.id;
    deployState.selectedServers = [];
    deployState.selectionInitialized = false;
    deployState.serverSignature = '';
    deployState.pages = { repo: '', customDomain: '', adapt: true };
    deployState.actions = { repo: '', syncSource: 'full', dispatch: true, privateRepo: true };
    deployState.appliedMode = '';
    deployState.defaultsApplied = false;
  }
  siteRepoDefault();
  initSelection();

  const job = state.activeJob;
  const hasGithub = appState.github?.connected;
  const available = [
    { label: '直连服务器', ok: true },
    { label: 'GitHub Pages', ok: hasGithub },
    { label: 'Actions', ok: hasGithub },
  ];

  return `
    <div class="deploy-hero">
      <div>
        <h2>把 ${esc(site.name)} 送上线</h2>
        <p>三条路线相互独立又共用同一份内容与构建配置。当前站点：<span class="mono">${esc(site.path)}</span></p>
      </div>
      <div class="row" style="flex-wrap:wrap">
        ${available.map((item) => `<span class="chip ${item.ok ? 'ok' : ''}"><span class="dot ${item.ok ? 'ok' : ''}"></span>${esc(item.label)}</span>`).join('')}
        <button type="button" class="btn btn-sm btn-ghost" data-action="app.refresh">${icon('refresh', 13)} 刷新</button>
      </div>
    </div>

    ${localPanel()}
    ${pagesPanel()}
    ${actionsPanel()}

    <section class="section">
      <div class="section-head">
        <div>
          <div class="section-title">${icon('terminal', 18)} 任务控制台</div>
          <div class="section-sub">构建与部署输出会实时显示在这里</div>
        </div>
        <div class="row" style="gap:6px">
          ${job?.status === 'running' ? '<span class="chip"><span class="spinner"></span> 运行中</span>' : ''}
          <button type="button" class="btn btn-sm btn-ghost" data-action="deploy.copyLog" ${state.jobLogs?.length ? '' : 'disabled'}>${icon('copy', 13)} 复制日志</button>
        </div>
      </div>
      <div data-deploy-console>${consoleHtml(job, state.jobLogs, { height: 320 })}</div>
      <div data-job-result>${renderJobResult(job)}</div>
    </section>

    <section class="section">
      <div class="section-head">
        <div>
          <div class="section-title">${icon('clock', 18)} 部署历史</div>
          <div class="section-sub">最近 16 条记录</div>
        </div>
      </div>
      ${(appState.history || []).length ? `<div class="card card-pad">
        <div class="history-list">
          ${appState.history.slice(0, 12).map((item) => `
            <div class="history-row">
              <span class="dot ${item.status === 'success' ? 'ok' : item.status === 'failed' ? 'danger' : 'warn'}"></span>
              <div style="min-width:0">
                <div class="history-title">${esc(truncate(item.summary || modeLabel(item.mode), 110))}</div>
                <div class="history-sub faint tiny">${esc(item.siteName || '')}${item.repo ? ` · ${esc(typeof item.repo === 'object' ? `${item.repo.owner || ''}/${item.repo.name || ''}` : item.repo)}` : ''}</div>
              </div>
              <span class="history-mode chip">${esc(modeLabel(item.mode))}</span>
              <span class="history-time">${esc(timeAgo(item.at))}</span>
            </div>`).join('')}
        </div>
      </div>` : `<div class="empty"><p>还没有部署记录。</p></div>`}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function updateConsole(job) {
  const host = document.querySelector('[data-deploy-console]');
  if (host) {
    host.innerHTML = consoleHtml(job, state.jobLogs, { height: 320 });
    const body = host.querySelector('[data-console-body]');
    if (body) body.scrollTop = body.scrollHeight;
  }
  const result = document.querySelector('[data-job-result]');
  if (result) result.innerHTML = renderJobResult(job);
}

async function startDeploy(kind, button) {
  if (!state.site) return;
  if (kind !== 'pages' && !deployState.selectedServers.length) {
    toast('请至少选择一台服务器', { type: 'warn' });
    return;
  }
  if ((kind === 'pages' || kind === 'actions')) {
    if (!state.github?.connected) { toast('请先连接 GitHub', { type: 'warn' }); return; }
    const repoName = kind === 'pages' ? deployState.pages.repo : deployState.actions.repo;
    if (!repoName.trim()) { toast('请填写仓库名', { type: 'warn' }); return; }
    if (kind === 'actions' && deployState.actions.syncSource === 'full') {
      const ok = await confirmDialog({
        title: '同步源码到仓库',
        message: `将把当前站点源码同步到 ${state.github.login}/${repoName.trim()}（${deployState.actions.privateRepo ? '私有' : '公开'}仓库），并写入工作流。`
          + '已有文件不会删除，但同名文件会被覆盖；含密码、Token 等敏感内容的文件不会同步。',
        confirmText: '继续',
      });
      if (!ok) return;
    }
  }

  setButtonLoading(button, true, '创建任务…');
  try {
    let response;
    if (kind === 'local') {
      response = await api.post('/api/deploy/local', {
        siteId: state.site.id,
        serverIds: deployState.selectedServers,
        build: deployState.buildFirst,
      });
    } else if (kind === 'pages') {
      response = await api.post('/api/deploy/pages', {
        siteId: state.site.id,
        repoName: deployState.pages.repo.trim(),
        customDomain: deployState.pages.customDomain.trim(),
        adaptConfig: deployState.pages.adapt,
      });
    } else {
      response = await api.post('/api/deploy/actions', {
        siteId: state.site.id,
        repoName: deployState.actions.repo.trim(),
        serverIds: deployState.selectedServers,
        privateRepo: Boolean(deployState.actions.privateRepo),
        syncSource: deployState.actions.syncSource,
        dispatch: deployState.actions.dispatch,
      });
    }
    const label = kind === 'local' ? '本地构建 → 服务器' : kind === 'pages' ? '发布到 GitHub Pages' : 'Actions 构建 → 服务器';
    watchJob(response.jobId, { label });
    requestRerender();
    toast('部署任务已开始', { type: 'info', title: label });
  } catch (error) {
    toast(error.message, { type: 'error', duration: 7000 });
  } finally {
    setButtonLoading(button, false);
  }
}

export function bind(appState, route) {
  if (!appState.site) return;
  if (deployState.jobListener) {
    window.removeEventListener('sf:job', deployState.jobListener);
    deployState.jobListener = null;
  }
  // 路由 ?mode= 只在出现新的路线时聚焦一次面板；用户点击面板标题后 appliedMode 保持不变，
  // 重渲染触发 bind 重跑时不会再把面板状态重置回 ?mode= 指定的路线。
  const transition = nextDeployPanelState({
    routeMode: route?.params?.mode,
    appliedMode: deployState.appliedMode,
  });
  if (transition) {
    deployState.appliedMode = transition.appliedMode;
    deployState.open = transition.open;
    requestRerender();
    return;
  }

  document.querySelectorAll('[data-deploy-toggle]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.deployToggle;
      if (key === 'buildFirst') deployState.buildFirst = input.checked;
      if (key === 'pages.adapt') deployState.pages.adapt = input.checked;
      if (key === 'actions.dispatch') deployState.actions.dispatch = input.checked;
      if (key === 'actions.privateRepo') deployState.actions.privateRepo = input.checked;
    });
  });

  document.querySelectorAll('[data-deploy-field]').forEach((input) => {
    const key = input.dataset.deployField;
    input.addEventListener('input', () => {
      if (key === 'pages.repo') deployState.pages.repo = input.value;
      if (key === 'pages.customDomain') deployState.pages.customDomain = input.value;
      if (key === 'actions.repo') deployState.actions.repo = input.value;
      if (key === 'actions.syncSource') deployState.actions.syncSource = input.value;
    });
    input.addEventListener('change', () => {
      if (key === 'actions.syncSource') deployState.actions.syncSource = input.value;
    });
  });

  // 面板头是 role="button" 的 div：补上 Enter/Space 键盘操作（走同一套 click → deploy.toggle 流程）
  document.querySelectorAll('.mode-panel-head[data-action="deploy.toggle"]').forEach((head) => {
    head.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      if (event.repeat) return;
      event.preventDefault();
      head.click();
    });
  });

  document.querySelectorAll('[data-server-check]').forEach((input) => {
    input.addEventListener('change', () => {
      deployState.selectedServers = applyServerToggle(
        deployState.selectedServers,
        input.dataset.serverCheck,
        input.checked,
      );
      syncServerSelectorDom();
    });
  });

  const repoPick = document.querySelector('[data-repo-pick]');
  repoPick?.addEventListener('change', () => {
    if (!repoPick.value) return;
    deployState.pages.repo = repoPick.value;
    const input = document.querySelector('[data-deploy-field="pages.repo"]');
    if (input) input.value = repoPick.value;
  });

  const consoleHost = document.querySelector('[data-deploy-console]');
  if (consoleHost) {
    deployState.jobListener = () => updateConsole(state.activeJob);
    window.addEventListener('sf:job', deployState.jobListener);
  }
}

export function destroy() {
  if (deployState.jobListener) {
    window.removeEventListener('sf:job', deployState.jobListener);
    deployState.jobListener = null;
  }
  // 离开部署页后清除已应用的路由模式：下次从工作台带同一个 ?mode= 进入时仍会重新聚焦对应路线
  deployState.appliedMode = '';
}

export const actions = {
  'deploy.toggle': (el) => {
    const mode = el?.dataset?.mode;
    deployState.open = toggleDeployPanel(deployState.open, mode);
    requestRerender();
    // 重渲染会替换面板头节点：把焦点交还给同一路线的面板头，便于连续键盘操作
    if (typeof document === 'undefined') return;
    const head = [...document.querySelectorAll('.mode-panel-head[data-action="deploy.toggle"]')]
      .find((item) => item.dataset.mode === mode);
    head?.focus?.();
  },
  'deploy.local': (el) => startDeploy('local', el),
  'deploy.pages': (el) => startDeploy('pages', el),
  'deploy.actions': (el) => startDeploy('actions', el),
  'deploy.manageServers': () => navigate('servers'),
  'deploy.zip': async (el) => {
    if (!state.site) return;
    setButtonLoading(el, true, '打包中…');
    try {
      const { blob, filename } = await downloadBuildZip(state.site.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('构建包已开始下载', { type: 'ok' });
    } catch (error) {
      toast(error.message, { type: 'error' });
    } finally {
      setButtonLoading(el, false);
    }
  },
  'deploy.repos': async (el) => {
    if (!state.github?.connected) { toast('请先连接 GitHub', { type: 'warn' }); return; }
    deployState.reposLoading = true;
    requestRerender();
    try {
      const res = await api.get('/api/github/repos');
      deployState.repos = res.repos || [];
      deployState.reposLoaded = true;
      toast(`已加载 ${deployState.repos.length} 个仓库`, { type: 'ok', duration: 1800 });
    } catch (error) {
      toast(error.message, { type: 'error' });
    } finally {
      deployState.reposLoading = false;
      requestRerender();
    }
  },
  'deploy.copyLog': () => {
    if (!state.jobLogs?.length) return;
    copyWithToast(redactText(state.jobLogs.map((line) => `[${line.level}] ${line.text}`).join('\n')), '日志已复制（已脱敏）');
  },
};
