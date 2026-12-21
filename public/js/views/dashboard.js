import { icon } from '../icons.js';
import { api, previewUrl, downloadBuildZip } from '../api.js';
import { state, navigate, watchJob, run, refreshBootstrap, requestRerender } from '../core.js';
import { toast, setButtonLoading } from '../ui.js';
import {
  esc, greeting, timeAgo, formatDate, formatBytes, truncate, statusLabel, modeLabel,
} from '../utils.js';

function modeCard({ num, iconName, title, desc, bullets, locked, action, mode, available, foot }) {
  return `
    <article class="mode-card ${locked ? 'locked' : ''}">
      <div class="mode-card-top">
        <span class="mode-index">${num}</span>
        <span class="mode-icon">${icon(iconName, 20)}</span>
      </div>
      <h3>${title}</h3>
      <p>${desc}</p>
      <ul class="mode-list">
        ${bullets.map((text) => `<li>${icon('check', 12)}<span>${text}</span></li>`).join('')}
      </ul>
      <div class="mode-foot">
        ${locked
          ? `<span class="mode-lock">${icon('lock', 12)} 需要 GitHub 登录</span>`
          : `<span class="mode-lock">${icon(locked ? 'lock' : 'checkCircle', 12)} ${esc(foot || '可用')}</span>`}
        <button type="button" class="btn btn-sm ${locked ? '' : 'btn-primary'}" data-action="${locked ? 'github.login' : action}" data-mode="${mode}" ${!available ? 'disabled' : ''} aria-label="${esc(locked ? `连接 GitHub：${title}` : `开始：${title}`)}">
          ${locked ? '连接 GitHub' : '开始'}
        </button>
      </div>
    </article>`;
}

export function render(appState) {
  const site = appState.site;
  if (!site) {
    return `
      <section class="hero-panel">
        <div class="hero-top">
          <div>
            <div class="hero-greet">SITEFORGE · 本地优先的建站工坊</div>
            <h1 class="hero-title">把想法织成站点，<br>再把它送上线。</h1>
            <p class="hero-desc">内容编辑、构建、SSH 服务器与 GitHub Pages 部署，在一个本地工作台里完成。所有文件都在你自己的电脑上。</p>
            <div class="hero-actions">
              <button type="button" class="btn btn-primary btn-lg" data-action="site.create">${icon('sparkles', 16)} 创建第一个站点</button>
              <button type="button" class="btn btn-lg" data-action="site.import">${icon('folderOpen', 16)} 导入已有项目</button>
            </div>
          </div>
          <span class="hero-badge"><span class="dot accent"></span> 无需注册即可开始</span>
        </div>
        <div class="hero-stats">
          <div class="hero-stat"><div class="hero-stat-value">3</div><div class="hero-stat-label">种部署路线</div></div>
          <div class="hero-stat"><div class="hero-stat-value">∞</div><div class="hero-stat-label">多服务器管理</div></div>
          <div class="hero-stat"><div class="hero-stat-value">1</div><div class="hero-stat-label">个本地工作台</div></div>
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <div>
            <div class="section-title">${icon('rocket', 18)} 不仅要能写，还要能上线</div>
            <div class="section-sub">三条路线共用同一份内容与构建产物，随时可以切换。</div>
          </div>
        </div>
        <div class="mode-grid">
          ${modeCard({
            num: '01', iconName: 'server', title: '本地构建 · 直连服务器',
            desc: '把构建产物通过 SSH 直接推到自己的云服务器，适合首次上线与完全掌控。',
            bullets: ['多服务器管理与连接测试', '服务器端自动备份与 rsync 替换', '支持一键回滚最近版本'],
            locked: false, action: 'dash.noop', mode: 'local', available: false, foot: '先创建站点',
          })}
          ${modeCard({
            num: '02', iconName: 'globe', title: '本地构建 · GitHub Pages',
            desc: '本地构建后发布到 GitHub 免费托管，不需要云服务器，HTTPS 自动就绪。',
            bullets: ['一键创建仓库并开启 Pages', '自动适配 base 子路径', '支持自定义域名'],
            locked: !appState.github?.connected, action: 'dash.noop', mode: 'pages', available: false, foot: '先创建站点',
          })}
          ${modeCard({
            num: '03', iconName: 'gitBranch', title: 'Actions 构建 · 服务器',
            desc: '把构建交给 GitHub Actions，每次 push 自动构建并部署到服务器。',
            bullets: ['自动生成部署工作流', '自动写入 SSH Secrets', '在 GitHub 查看每次运行日志'],
            locked: !appState.github?.connected, action: 'dash.noop', mode: 'actions', available: false, foot: '先创建站点',
          })}
        </div>
      </section>

      <section class="section">
        <div class="grid-2">
          <div class="card card-pad">
            <div class="section-title" style="font-size:1rem">${icon('sparkles', 17)} 为什么是本地优先</div>
            <div class="col" style="margin-top:14px;gap:12px">
              <div class="row-top"><span class="mode-icon" style="width:32px;height:32px;border-radius:9px">${icon('shield', 15)}</span><div><div class="activity-title">密钥不离开本机</div><div class="activity-sub">SSH 私钥与 GitHub Token 保存在本机数据目录，不会写进仓库。</div></div></div>
              <div class="row-top"><span class="mode-icon" style="width:32px;height:32px;border-radius:9px">${icon('terminal', 15)}</span><div><div class="activity-title">用你熟悉的构建链</div><div class="activity-sub">Astro / Hexo / Hugo / VitePress 或纯静态目录，自动识别构建命令与产物。</div></div></div>
              <div class="row-top"><span class="mode-icon" style="width:32px;height:32px;border-radius:9px">${icon('gitBranch', 15)}</span><div><div class="activity-title">随时切换部署方式</div><div class="activity-sub">今天直连服务器，明天用 Actions，内容和配置都不用重来。</div></div></div>
            </div>
          </div>
          <div class="card card-pad">
            <div class="section-title" style="font-size:1rem">${icon('book', 17)} 三步开始</div>
            <div class="activity" style="margin-top:8px">
              <div class="activity-item"><span class="activity-dot">1</span><div><div class="activity-title">创建或导入站点</div><div class="activity-sub">内置 Astro 博客模板，也可以直接打开现有项目。</div></div></div>
              <div class="activity-item"><span class="activity-dot">2</span><div><div class="activity-title">写文章、改站点设置</div><div class="activity-sub">Markdown 编辑器 + 实时预览 + 图片素材库。</div></div></div>
              <div class="activity-item"><span class="activity-dot">3</span><div><div class="activity-title">构建并部署</div><div class="activity-sub">直连服务器、GitHub Pages 或 Actions，任选其一。</div></div></div>
            </div>
          </div>
        </div>
      </section>`;
  }

  const brand = site.brand || {};
  const stats = site.stats || {};
  const lastDeploy = appState.history?.[0];
  const lastSiteDeploy = (appState.history || []).find((item) => item.siteId === site.id);
  const ghConnected = appState.github?.connected;
  const author = brand.author || '';
  const busy = state.activeJob?.status === 'running'
    && (!state.activeJob.siteId || state.activeJob.siteId === site.id);
  // pending 的文案按路线区分：Pages 是「待确认」，Actions 保持原有的「已触发，仍在运行」
  const pendingDeployLabel = lastSiteDeploy?.mode === 'pages'
    ? '最近部署（Pages 待确认）'
    : '最近部署（已触发，仍在运行）';

  return `
    <section class="hero-panel">
      <div class="hero-top">
        <div style="min-width:0">
          <div class="hero-greet">${greeting()}${author ? `，${esc(author)}` : ''} · ${esc(site.project?.typeLabel || '站点')}</div>
          <h1 class="hero-title">${esc(site.name)}</h1>
          <p class="hero-desc">${esc(brand.description || '从这里开始写下一篇文章，或把站点部署上线。')}</p>
          <div class="hero-meta">
            <span class="chip">${icon('file', 12)} ${stats.posts || 0} 篇文章</span>
            <span class="chip">${icon('image', 12)} ${stats.media || 0} 个素材</span>
            <span class="chip ${stats.outExists ? 'ok' : ''}">
              <span class="dot ${stats.outExists ? 'ok' : ''}"></span>
              ${stats.outExists ? `产物就绪 · ${stats.outFiles} 文件` : '尚未构建'}
            </span>
            <span class="chip ${ghConnected ? 'teal' : ''}">${icon(ghConnected ? 'github' : 'lock', 12)} ${ghConnected ? 'GitHub 已连接' : '仅本地模式'}</span>
          </div>
          <div class="hero-actions">
            <button type="button" class="btn btn-primary" data-action="dash.newPost">${icon('pen', 15)} 写新文章</button>
            <button type="button" class="btn" data-action="dash.build" ${busy ? 'disabled title="该站点已有任务正在运行"' : ''}>${icon('play', 14)} 构建站点</button>
            <button type="button" class="btn" data-action="dash.preview" ${stats.outExists ? '' : 'disabled'}>${icon('eye', 15)} 本地预览</button>
            <button type="button" class="btn btn-ghost" data-action="dash.folder">${icon('folder', 15)} 打开目录</button>
          </div>
        </div>
        <span class="hero-badge">
          <span class="dot ${ghConnected ? 'ok' : 'accent'}"></span>
          ${ghConnected ? '工作区已同步' : '本地工作区'}
        </span>
      </div>
      <div class="hero-stats">
        <div class="hero-stat"><div class="hero-stat-value">${stats.posts || 0}</div><div class="hero-stat-label">篇文章</div></div>
        <div class="hero-stat"><div class="hero-stat-value">${stats.outFiles ? stats.outFiles.toLocaleString('zh-CN') : '—'}</div><div class="hero-stat-label">构建产物文件 · ${formatBytes(stats.outSize)}</div></div>
            <div class="hero-stat"><div class="hero-stat-value">${site.lastDeployAt ? timeAgo(site.lastDeployAt) : '尚未部署'}</div><div class="hero-stat-label">${site.lastDeployStatus === 'failed' ? '最近部署（失败）' : site.lastDeployStatus === 'pending' ? pendingDeployLabel : '最近一次部署'}</div></div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div>
          <div class="section-title">${icon('rocket', 18)} 部署路线</div>
          <div class="section-sub">当前站点：${esc(site.path)}</div>
        </div>
        <a class="btn btn-sm btn-ghost" href="#/deploy">进入部署中心 ${icon('arrowRight', 14)}</a>
      </div>
      <div class="mode-grid">
        ${modeCard({
          num: '01', iconName: 'server', title: '本地构建 · 直连服务器',
          desc: '在当前电脑构建，再通过 SSH 上传到一台或多台服务器。',
          bullets: [
            appState.servers?.length ? `${appState.servers.length} 台服务器已配置` : '还没有添加服务器',
            '自动备份 + rsync 原子替换',
            '部署失败可回滚到最近版本',
          ],
          locked: false, action: 'dash.deploy', mode: 'local', available: true,
          foot: appState.servers?.length ? '可用' : '先添加服务器',
        })}
        ${modeCard({
          num: '02', iconName: 'globe', title: '本地构建 · GitHub Pages',
          desc: '发布到 GitHub 免费托管，无需服务器；自动创建仓库并开启 Pages。',
          bullets: ['一键创建公开仓库', '自动写入 site / base 配置', 'HTTPS 与自定义域名'],
          locked: !ghConnected, action: 'dash.deploy', mode: 'pages', available: true,
          foot: githubRepoLabel(site),
        })}
        ${modeCard({
          num: '03', iconName: 'gitBranch', title: 'Actions 构建 · 服务器',
          desc: '把构建交给 GitHub Actions，自动生成工作流并写入服务器 Secrets。',
          bullets: ['每次 push 自动构建', '多服务器并行部署', '运行日志留在 GitHub'],
          locked: !ghConnected, action: 'dash.deploy', mode: 'actions', available: true,
          foot: site.repo?.name ? esc(`${site.repo.owner || ''}/${site.repo.name}`) : '首次配置一键完成',
        })}
      </div>
    </section>

    <section class="section">
      <div class="grid-2">
        <div class="card card-pad">
          <div class="section-head" style="margin-bottom:10px">
            <div>
              <div class="section-title" style="font-size:1rem">${icon('clock', 16)} 最近动态</div>
              <div class="section-sub">构建、部署与回滚记录</div>
            </div>
            <a class="btn btn-sm btn-ghost" href="#/deploy">查看全部</a>
          </div>
          <div class="activity">
            ${(appState.history || []).length ? appState.history.slice(0, 5).map((item) => `
              <div class="activity-item">
                <span class="activity-dot">${icon(item.mode === 'pages' ? 'globe' : item.mode === 'actions' ? 'gitBranch' : item.mode === 'rollback' ? 'rotate' : 'server', 13)}</span>
                <div style="min-width:0">
                  <div class="activity-title">${esc(item.summary || modeLabel(item.mode))}</div>
                  <div class="activity-sub">${esc(modeLabel(item.mode))} · ${esc(item.siteName || '')}</div>
                </div>
                <span class="activity-time">${esc(timeAgo(item.at))}</span>
              </div>`).join('') : `<div class="empty" style="padding:28px 16px"><p>还没有部署记录。构建并部署一次后，这里会留下轨迹。</p></div>`}
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-head" style="margin-bottom:10px">
            <div>
              <div class="section-title" style="font-size:1rem">${icon('wifi', 16)} 环境状态</div>
              <div class="section-sub">构建与部署依赖的工具链</div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-action="dash.refresh">${icon('refresh', 13)} 刷新</button>
          </div>
          <div class="env-strip vertical" style="border-radius:12px">
            ${environmentRow('Node.js', appState.diagnostics?.tools?.node?.available, appState.diagnostics?.node || '')}
            ${environmentRow('npm', appState.diagnostics?.tools?.npm?.available, appState.site?.packageManager || 'npm')}
            ${environmentRow('Git', appState.diagnostics?.tools?.git?.available, '')}
            ${environmentRow('SSH', appState.diagnostics?.tools?.ssh?.available, '')}
            ${environmentRow('GitHub', ghConnected, appState.github?.login || '未连接', ghConnected ? 'ok' : 'neutral')}
          </div>
          <div class="help-callout" style="margin-top:14px">
            缺少 ssh 时，直连服务器部署不可用；可以在「服务器」页面检查每台机器的连通性。
          </div>
        </div>
      </div>
    </section>

    <div class="row" style="margin-top:22px;justify-content:flex-end;flex-wrap:wrap">
      <button type="button" class="btn btn-sm" data-action="dash.downloadZip">${icon('download', 14)} 下载构建包 (zip)</button>
    </div>`;
}

function githubRepoLabel(site) {
  if (site.repo?.owner && site.repo?.name) return `已绑定 ${esc(site.repo.owner)}/${esc(site.repo.name)}`;
  return '一键创建仓库';
}

function environmentRow(label, ok, detail, status = '') {
  const dotClass = status === 'neutral' ? '' : (ok ? 'ok' : 'danger');
  return `<div class="env-item" style="background:transparent">
    <span class="dot ${dotClass}"></span>
    <span class="env-label">${esc(label)}</span>
    <span class="env-value">${esc(ok ? (detail || '可用') : (status === 'neutral' ? (detail || '未连接') : '未检测到'))}</span>
  </div>`;
}

async function runBuildFromDashboard(button) {
  if (!state.site) { toast('请先创建或选择站点', { type: 'warn' }); return; }
  setButtonLoading(button, true, '构建中…');
  try {
    const result = await api.post('/api/build', { siteId: state.site.id });
    toast('构建任务已开始', { type: 'info', title: state.site.name });
    watchJob(result.jobId, { label: `构建 ${state.site.name}` });
    requestRerender();
  } catch (error) {
    toast(error.message, { type: 'error', duration: 6000 });
  } finally {
    setButtonLoading(button, false);
  }
}

export const actions = {
  'dash.newPost': () => navigate('content', { new: '1' }),
  'dash.build': (el) => runBuildFromDashboard(el),
  'dash.preview': () => {
    if (!state.site?.stats?.outExists) { toast('还没有构建产物，先点「构建站点」', { type: 'warn' }); return; }
    window.open(previewUrl(state.site.id), '_blank', 'noopener');
  },
  'dash.folder': () => run(() => api.post('/api/site/open-folder', { siteId: state.site?.id })),
  'dash.deploy': (el) => navigate('deploy', { mode: el?.dataset?.mode || 'local' }),
  'dash.refresh': async () => {
    await refreshBootstrap({ silent: false });
    requestRerender();
    toast('环境状态已刷新', { type: 'ok', duration: 1600 });
  },
  'dash.downloadZip': async (el) => {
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
  'dash.noop': () => {},
};

export function bind() {}
