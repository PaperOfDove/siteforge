import { icon } from '../icons.js';
import { api, APP_VERSION } from '../api.js';
import { state, navigate, refreshBootstrap, requestRerender, applyTheme, confirmLeave } from '../core.js';
import { toast, setButtonLoading, confirmDialog, formValues } from '../ui.js';
import { esc, formatDate, timeAgo } from '../utils.js';

const settingsState = {
  brand: null,
  brandSiteId: null,
  brandLoading: false,
  siteId: null,
  draft: { site: null, brand: null, tools: null, clientId: null },
  dirty: { site: false, brand: false, tools: false, clientId: false },
};

let brandRequestSeq = 0;

function draftValue(key, field, fallback) {
  if (settingsState.dirty[key] && settingsState.draft[key]) {
    const draft = settingsState.draft[key];
    if (Object.prototype.hasOwnProperty.call(draft, field)) return draft[field];
  }
  return fallback;
}

function resetSettingsDrafts() {
  settingsState.draft = { site: null, brand: null, tools: null, clientId: null };
  settingsState.dirty = { site: false, brand: false, tools: false, clientId: false };
}

function snapshotDraft(key) {
  if (!settingsState.dirty[key]) return null;
  const draft = settingsState.draft[key];
  return draft == null ? null : JSON.parse(JSON.stringify(draft));
}

/** 保存成功后只清理「保存期间未被继续修改」的草稿，避免覆盖保存请求期间的新输入 */
function clearDraftIfUnchanged(key, before) {
  const current = settingsState.dirty[key]
    ? JSON.parse(JSON.stringify(settingsState.draft[key] ?? null))
    : null;
  if (JSON.stringify(current) !== JSON.stringify(before)) return false;
  settingsState.dirty[key] = false;
  settingsState.draft[key] = null;
  return true;
}

function readFormDraft(form) {
  const values = {};
  if (!form) return values;
  for (const element of form.elements) {
    if (!element.name) continue;
    values[element.name] = element.value ?? '';
  }
  return values;
}

function collectNavRaw() {
  return [...document.querySelectorAll('[data-nav-row]')].map((row) => ({
    label: row.querySelector('[data-nav-label]')?.value ?? '',
    href: row.querySelector('[data-nav-href]')?.value ?? '',
  }));
}

function navRow(row = { label: '', href: '/' }) {
  return `<div class="row" data-nav-row style="gap:8px">
    <input class="input" data-nav-label value="${esc(row.label)}" placeholder="导航名称" style="max-width:160px">
    <input class="input mono" data-nav-href value="${esc(row.href)}" placeholder="/posts/" style="flex:1">
    <button type="button" class="icon-btn" data-nav-remove aria-label="移除">${icon('trash', 14)}</button>
  </div>`;
}

function renderNavRows(navInput) {
  const nav = Array.isArray(navInput)
    ? navInput
    : (Array.isArray(navInput?.nav) ? navInput.nav : []);
  const rows = nav.length ? nav : [{ label: '首页', href: '/' }];
  return rows.map((row) => navRow(row || {})).join('');
}

function siteSection(appState) {
  const site = appState.site;
  if (!site) {
    return `<div class="card card-pad">
      <div class="empty" style="border:0;background:transparent">
        <div class="empty-icon">${icon('folder', 22)}</div>
        <h3>还没有站点</h3>
        <p>创建或导入站点后，可以在这里修改路径、构建命令与 GitHub 仓库绑定。</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-action="site.create">创建站点</button>
          <button type="button" class="btn" data-action="site.import">导入已有项目</button>
        </div>
      </div>
    </div>`;
  }
  const repo = site.repo || {};
  const v = (field, fallback) => draftValue('site', field, fallback);
  return `<form class="card card-pad form-section" id="site-settings-form">
    <div class="form-section-title">${icon('folderOpen', 17)} 项目与构建</div>
    <div class="field-row">
      <div class="field">
        <label for="set-site-name">显示名称</label>
        <input class="input" id="set-site-name" name="name" value="${esc(v('name', site.name))}">
      </div>
      <div class="field">
        <label for="set-pm">包管理器</label>
        <select class="select" id="set-pm" name="packageManager">
          ${['npm', 'pnpm', 'yarn', 'bun'].map((pm) => `<option value="${pm}" ${v('packageManager', site.packageManager) === pm ? 'selected' : ''}>${pm}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="field-row">
      <div class="field">
        <label for="set-content">文章目录</label>
        <input class="input mono" id="set-content" name="contentDir" value="${esc(v('contentDir', site.contentDir))}">
        <div class="field-hint">相对于站点根目录，例如 src/content/posts 或 source/_posts。</div>
      </div>
      <div class="field">
        <label for="set-media">素材目录</label>
        <input class="input mono" id="set-media" name="mediaDir" value="${esc(v('mediaDir', site.mediaDir))}">
        <div class="field-hint">图片上传位置，通常为 public/img。</div>
      </div>
    </div>
    <div class="field-row">
      <div class="field">
        <label for="set-out">构建产物目录</label>
        <input class="input mono" id="set-out" name="outDir" value="${esc(v('outDir', site.outDir))}">
      </div>
      <div class="field">
        <label for="set-build">构建命令</label>
        <input class="input mono" id="set-build" name="buildCmd" value="${esc(v('buildCmd', site.buildCmd || ''))}" placeholder="npm run build">
      </div>
    </div>
    <div class="field-hint">当前项目：${esc(site.project?.typeLabel || '未知')} · 路径 <span class="mono">${esc(site.path)}</span></div>

    <div class="form-section">
      <div class="form-section-title">${icon('gitBranch', 17)} GitHub 仓库绑定</div>
      <div class="field-hint">绑定后，Pages 与 Actions 部署会默认使用这个仓库；也可以每次部署时单独填写。</div>
      <div class="field-row">
        <div class="field">
          <label for="set-repo-owner">仓库 Owner</label>
          <input class="input mono" id="set-repo-owner" name="repo.owner" value="${esc(v('repo.owner', repo.owner || ''))}" placeholder="${esc(state.github?.login || '你的 GitHub 用户名')}">
        </div>
        <div class="field">
          <label for="set-repo-name">仓库名</label>
          <input class="input mono" id="set-repo-name" name="repo.name" value="${esc(v('repo.name', repo.name || ''))}" placeholder="my-site">
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="set-repo-branch">源码分支</label>
          <input class="input mono" id="set-repo-branch" name="repo.branch" value="${esc(v('repo.branch', repo.branch || 'main'))}">
        </div>
        <div class="field">
          <label for="set-repo-pages">Pages 分支</label>
          <input class="input mono" id="set-repo-pages" name="repo.pagesBranch" value="${esc(v('repo.pagesBranch', repo.pagesBranch || 'gh-pages'))}">
        </div>
      </div>
      <div class="field">
        <label for="set-repo-domain">自定义域名（可选）</label>
        <input class="input mono" id="set-repo-domain" name="repo.customDomain" value="${esc(v('repo.customDomain', repo.customDomain || ''))}" placeholder="blog.example.com">
      </div>
    </div>

    <div class="form-actions">
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openSite">${icon('folder', 13)} 打开项目目录</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openDist">${icon('package', 13)} 打开产物目录</button>
      <button type="button" class="btn btn-danger btn-sm" data-action="settings.removeSite">${icon('trash', 13)} 移除站点</button>
      <button type="button" class="btn btn-primary" data-action="settings.saveSite">${icon('save', 14)} 保存设置</button>
    </div>
  </form>`;
}

function brandSection(appState) {
  const site = appState.site;
  if (!site) return '';
  const brand = settingsState.brand;
  if (settingsState.brandLoading && !brand) {
    return `<div class="card card-pad"><div class="skeleton" style="height:200px"></div></div>`;
  }
  if (!brand) {
    return `<div class="card card-pad">
      <div class="form-section-title">${icon('sparkles', 17)} 站点信息</div>
      <div class="info-banner" style="margin-top:12px">${icon('info', 16)}
        <div>这个项目没有 SiteForge 认识的站点信息文件（例如 <span class="mono">src/data/site.json</span>）。你仍然可以编辑文章与部署，站点外观请在项目源码中修改。</div>
      </div>
    </div>`;
  }
  const v = (field, fallback) => draftValue('brand', field, fallback);
  const navDraft = settingsState.dirty.brand && settingsState.draft.brand ? settingsState.draft.brand.nav : null;
  const navRows = Array.isArray(navDraft) ? navDraft : brand.nav;
  const aboutText = v('about', (brand.about || []).join('\n\n'));
  return `<form class="card card-pad form-section" id="brand-form">
    <div class="form-section-title">${icon('sparkles', 17)} 站点信息 <span class="faint tiny mono">${esc(site.brandFile || '')}</span></div>
    <div class="field-row">
      <div class="field">
        <label for="brand-title">站点标题</label>
        <input class="input" id="brand-title" name="title" value="${esc(v('title', brand.title || ''))}">
      </div>
      <div class="field">
        <label for="brand-author">作者</label>
        <input class="input" id="brand-author" name="author" value="${esc(v('author', brand.author || ''))}">
      </div>
    </div>
    <div class="field">
      <label for="brand-desc">站点简介</label>
      <input class="input" id="brand-desc" name="description" value="${esc(v('description', brand.description || ''))}">
    </div>
    <div class="field-row">
      <div class="field">
        <label for="brand-url">站点地址</label>
        <input class="input mono" id="brand-url" name="url" value="${esc(v('url', brand.url || ''))}" placeholder="https://blog.example.com">
      </div>
      <div class="field">
        <label for="brand-footer">页脚文字</label>
        <input class="input" id="brand-footer" name="footer" value="${esc(v('footer', brand.footer || ''))}">
      </div>
    </div>
    <div class="field-row">
      <div class="field">
        <label for="brand-github">GitHub 主页</label>
        <input class="input mono" id="brand-github" name="github" value="${esc(v('github', brand.github || ''))}" placeholder="https://github.com/you">
      </div>
      <div class="field">
        <label for="brand-email">联系邮箱</label>
        <input class="input mono" id="brand-email" name="email" value="${esc(v('email', brand.email || ''))}" placeholder="you@example.com">
      </div>
    </div>
    <div class="field">
      <label>导航菜单 <span class="faint tiny">名称 + 链接</span></label>
      <div class="col" style="gap:8px" data-nav-list>${renderNavRows(navRows)}</div>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.addNav" style="align-self:flex-start;margin-top:4px">${icon('plus', 13)} 添加导航项</button>
    </div>
    <div class="field">
      <label for="brand-about">关于页文案 <span class="faint tiny">空行分段</span></label>
      <textarea class="textarea" id="brand-about" name="about" rows="4">${esc(aboutText)}</textarea>
    </div>
    <div class="form-actions">
      <button type="button" class="btn btn-primary" data-action="settings.saveBrand">${icon('save', 14)} 保存站点信息</button>
    </div>
  </form>`;
}

function githubSection(appState) {
  const github = appState.github || {};
  const clientId = settingsState.dirty.clientId && settingsState.draft.clientId !== null
    ? settingsState.draft.clientId
    : (github.clientId || '');
  return `<div class="card card-pad github-card">
    <div class="section-head" style="margin-bottom:4px">
      <div>
        <div class="form-section-title">${icon('github', 17)} GitHub</div>
        <div class="section-sub">Pages 与 Actions 部署需要连接账号</div>
      </div>
      ${github.connected ? `<span class="chip ok"><span class="dot ok"></span> 已连接</span>` : `<span class="chip">${icon('lock', 11)} 未连接</span>`}
    </div>

    ${github.connected ? `
      <div class="github-identity">
        ${github.avatar ? `<img class="avatar" src="${esc(github.avatar)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${icon('github', 18)}</span>`}
        <div>
          <div class="github-login">${esc(github.login)}</div>
          <div class="github-role">${esc(github.name || 'GitHub 账号')}${github.connectedAt ? ` · 连接于 ${esc(formatDate(github.connectedAt))}` : ''}</div>
        </div>
      </div>
      <div class="github-scopes">Token 权限范围：${esc(github.scopes || '未知（Token 未返回 scopes）')}</div>
      <div class="row" style="flex-wrap:wrap">
        <button type="button" class="btn btn-sm" data-action="settings.refreshGithub">${icon('refresh', 13)} 刷新账号</button>
        <a class="btn btn-sm btn-ghost" href="https://github.com/${esc(github.login)}" target="_blank" rel="noreferrer">${icon('external', 13)} 打开 GitHub</a>
        <button type="button" class="btn btn-sm btn-danger" data-action="github.logout">${icon('logOut', 13)} 断开连接</button>
      </div>
    ` : `
      <div class="info-banner">${icon('lock', 16)}<div>不登录也可以使用「本地构建 + 直连服务器」。连接 GitHub 后可解锁 Pages 与 Actions。</div></div>
      <button type="button" class="btn btn-primary" data-action="github.login">${icon('github', 15)} 连接 GitHub 账号</button>
    `}

    <div class="divider" style="margin:4px 0"></div>
    <div class="field">
      <label for="set-client-id">OAuth App Client ID（设备码登录用）</label>
      <div class="row">
        <input class="input mono" id="set-client-id" value="${esc(clientId)}" placeholder="Iv1.0123456789abcdef" spellcheck="false">
        <button type="button" class="btn btn-sm" data-action="settings.saveClientId">保存</button>
      </div>
      <div class="field-hint">在 GitHub Settings → Developer settings → OAuth Apps 新建应用，勾选 Enable Device Flow，把 Client ID 填到这里。</div>
    </div>
    <div class="row">
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openOauth">${icon('external', 13)} 创建 OAuth App</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openToken">${icon('key', 13)} 创建访问令牌</button>
    </div>
  </div>`;
}

function toolsSection(appState) {
  const settings = appState.settings || {};
  const v = (field, fallback) => draftValue('tools', field, fallback);
  return `<form class="card card-pad form-section" id="tools-form">
    <div class="form-section-title">${icon('settings', 17)} 工具偏好</div>
    <div class="field">
      <label>外观主题</label>
      <div class="segmented" data-theme-choice>
        ${[['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([value, label]) => `<button type="button" class="${(settings.theme || 'auto') === value ? 'active' : ''}" data-action="settings.theme" data-theme-value="${value}">${label}</button>`).join('')}
      </div>
    </div>
    <details>
      <summary class="small muted" style="cursor:pointer">GitHub 网络 / 高级设置</summary>
      <div class="col" style="gap:12px;margin-top:12px">
        <div class="field">
          <label for="set-api-base">GitHub API 地址</label>
          <input class="input mono" id="set-api-base" name="githubApiBase" value="${esc(v('githubApiBase', settings.githubApiBase || 'https://api.github.com'))}">
          <div class="field-hint">默认 https://api.github.com；使用 GitHub Enterprise 时填写企业 API 地址（必须是 https，Token 会以 Bearer 方式发往该地址）。</div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="set-api-ip">api.github.com IPv4（可选）</label>
            <input class="input mono" id="set-api-ip" name="githubIp" value="${esc(v('githubIp', settings.githubIp || ''))}" placeholder="203.0.113.10">
          </div>
          <div class="field">
            <label for="set-web-ip">github.com IPv4（可选）</label>
            <input class="input mono" id="set-web-ip" name="githubWebIp" value="${esc(v('githubWebIp', settings.githubWebIp || ''))}" placeholder="203.0.113.10">
          </div>
        </div>
        <div class="field-hint">境内网络访问 GitHub 不稳定时，可以填入可用 IP，工具会固定解析该地址。</div>
      </div>
    </details>
    <div class="form-actions">
      <button type="button" class="btn btn-primary" data-action="settings.saveTools">${icon('save', 14)} 保存偏好</button>
    </div>
  </form>`;
}

function diagnosticsSection(appState) {
  const diag = appState.diagnostics || {};
  const tools = diag.tools || {};
  const rows = [
    ['Node', tools.node?.available, tools.node?.version || diag.node],
    ['npm', tools.npm?.available, tools.npm?.path],
    ['pnpm', tools.pnpm?.available, tools.pnpm?.path],
    ['Git', tools.git?.available, tools.git?.path],
    ['SSH', tools.ssh?.available, tools.ssh?.path],
    ['数据目录', diag.dataWritable, diag.homeDir],
  ];
  return `<div class="card card-pad">
    <div class="form-section-title">${icon('wifi', 17)} 环境自检</div>
    <div class="diag-list" style="margin-top:12px">
      ${rows.map(([name, ok, value]) => `<div class="diag-row">
        <span class="dot ${ok ? 'ok' : 'danger'}"></span>
        <span class="name">${esc(name)}</span>
        <span class="val" title="${esc(value || '')}">${esc(ok ? (value || '可用') : '未检测到')}</span>
      </div>`).join('')}
    </div>
    <div class="row" style="margin-top:12px;flex-wrap:wrap">
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openData">${icon('database', 13)} 打开数据目录</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openLogs">${icon('file', 13)} 打开日志</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openDocs">${icon('book', 13)} 打开文档</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="app.refresh">${icon('refresh', 13)} 重新检测</button>
    </div>
  </div>`;
}

function aboutSection(appState) {
  return `<div class="card card-pad about-block">
    <div class="logo-row">
      <span class="brand-mark" aria-hidden="true"></span>
      <div>
        <div class="form-section-title" style="margin:0">SiteForge · 织站工坊</div>
        <div class="faint tiny mono">v${esc(APP_VERSION)} · 本地优先的静态建站工作台</div>
      </div>
    </div>
    <p class="about-text">把内容编辑、构建、SSH 多服务器部署、GitHub Pages 与 Actions 放进同一个工作台。所有站点文件与密钥都保存在你自己的电脑上；不登录 GitHub 也能完成「本地构建 + 直连服务器」的完整流程。</p>
    <div class="about-links">
      <button type="button" class="btn btn-sm btn-ghost" data-action="help.open">${icon('book', 13)} 使用说明</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings.openData">${icon('folder', 13)} 配置目录</button>
      <button type="button" class="btn btn-sm btn-danger" data-action="app.shutdown">${icon('power', 13)} 退出 SiteForge</button>
    </div>
    <div class="kv-list">
      <div class="kv-item"><span class="k">数据目录</span><span class="v">${esc(appState.app?.dataDir || '')}</span></div>
      <div class="kv-item"><span class="k">Node.js</span><span class="v">${esc(appState.app?.node || '')}</span></div>
      <div class="kv-item"><span class="k">启动时间</span><span class="v">${esc(appState.app?.startedAt ? timeAgo(appState.app.startedAt) : '')}</span></div>
    </div>
  </div>`;
}

export function render(appState) {
  const siteId = appState.site?.id || null;
  if (settingsState.siteId !== siteId) {
    if (settingsState.siteId !== null) {
      resetSettingsDrafts();
      settingsState.brand = null;
      settingsState.brandSiteId = null;
      settingsState.brandLoading = false;
      brandRequestSeq += 1;
    }
    settingsState.siteId = siteId;
  }
  if (settingsState.brandSiteId && settingsState.brandSiteId !== appState.site?.id) {
    settingsState.brand = null;
    settingsState.brandSiteId = null;
  }
  return `
    <div class="settings-grid">
      <div class="settings-stack">
        ${siteSection(appState)}
        ${brandSection(appState)}
        ${githubSection(appState)}
      </div>
      <div class="settings-side">
        ${toolsSection(appState)}
        ${diagnosticsSection(appState)}
        ${aboutSection(appState)}
      </div>
    </div>`;
}

async function loadBrand(siteId = state.site?.id) {
  if (!siteId || !state.site) return;
  const requestId = ++brandRequestSeq;
  settingsState.brandLoading = true;
  try {
    const response = await api.get('/api/site/brand');
    if (requestId !== brandRequestSeq || state.site?.id !== siteId) return;
    settingsState.brand = response.data || null;
    settingsState.brandSiteId = siteId;
  } catch {
    if (requestId !== brandRequestSeq || state.site?.id !== siteId) return;
    settingsState.brand = null;
    settingsState.brandSiteId = siteId;
  } finally {
    if (requestId === brandRequestSeq) {
      settingsState.brandLoading = false;
      requestRerender();
    }
  }
}

function trackBrandDraft() {
  const form = document.querySelector('#brand-form');
  if (!form) return;
  const draft = readFormDraft(form);
  draft.nav = collectNavRaw();
  settingsState.draft.brand = draft;
  settingsState.dirty.brand = true;
}

function collectNav() {
  return [...document.querySelectorAll('[data-nav-row]')]
    .map((row) => ({
      label: row.querySelector('[data-nav-label]').value.trim(),
      href: row.querySelector('[data-nav-href]').value.trim() || '/',
    }))
    .filter((item) => item.label);
}

async function saveSite(button) {
  const form = document.querySelector('#site-settings-form');
  if (!form || !state.site) return;
  const siteId = state.site.id;
  const values = formValues(form);
  const beforeDraft = snapshotDraft('site');
  setButtonLoading(button, true, '保存中…');
  try {
    await api.patch('/api/site', {
      id: siteId,
      name: values.name,
      contentDir: values.contentDir,
      mediaDir: values.mediaDir,
      outDir: values.outDir,
      buildCmd: values.buildCmd,
      packageManager: values.packageManager,
      repo: {
        owner: values['repo.owner'],
        name: values['repo.name'],
        branch: values['repo.branch'],
        pagesBranch: values['repo.pagesBranch'],
        customDomain: values['repo.customDomain'],
      },
    });
    const boot = await refreshBootstrap({ silent: true });
    if (state.site?.id === siteId) {
      if (boot) clearDraftIfUnchanged('site', beforeDraft);
      else if (!settingsState.dirty.site) {
        settingsState.draft.site = readFormDraft(form);
        settingsState.dirty.site = true;
      }
    }
    toast('站点设置已保存', { type: 'ok' });
    requestRerender();
  } catch (error) {
    toast(error.message, { type: 'error', duration: 7000 });
  } finally {
    setButtonLoading(button, false);
  }
}

async function saveBrand(button) {
  const form = document.querySelector('#brand-form');
  if (!form || !state.site) return;
  const siteId = state.site.id;
  const values = formValues(form);
  const about = String(form.querySelector('[name="about"]')?.value || '')
    .split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const beforeDraft = snapshotDraft('brand');
  const formDraft = readFormDraft(form);
  formDraft.nav = collectNavRaw();
  setButtonLoading(button, true, '保存中…');
  try {
    await api.post('/api/site/brand', {
      siteId,
      data: {
        title: values.title,
        description: values.description,
        author: values.author,
        url: values.url,
        footer: values.footer,
        github: values.github,
        email: values.email,
        nav: collectNav(),
        about,
      },
    });
    const boot = await refreshBootstrap({ silent: true });
    const sameSite = state.site?.id === siteId;
    if (sameSite) {
      if (boot) clearDraftIfUnchanged('brand', beforeDraft);
      else if (!settingsState.dirty.brand) {
        settingsState.draft.brand = formDraft;
        settingsState.dirty.brand = true;
      }
      settingsState.brand = null;
      settingsState.brandSiteId = null;
      await loadBrand(siteId);
    }
    toast('站点信息已保存', { type: 'ok' });
    requestRerender();
  } catch (error) {
    toast(error.message, { type: 'error', duration: 7000 });
  } finally {
    setButtonLoading(button, false);
  }
}

export function bind(appState) {
  if (appState.site && settingsState.brandSiteId !== appState.site.id && !settingsState.brandLoading) {
    loadBrand(appState.site.id);
  }
  const siteForm = document.querySelector('#site-settings-form');
  if (siteForm && siteForm.dataset.draftBound !== '1') {
    siteForm.dataset.draftBound = '1';
    const onInput = () => {
      settingsState.draft.site = readFormDraft(siteForm);
      settingsState.dirty.site = true;
    };
    siteForm.addEventListener('input', onInput);
    siteForm.addEventListener('change', onInput);
  }
  const brandForm = document.querySelector('#brand-form');
  if (brandForm && brandForm.dataset.draftBound !== '1') {
    brandForm.dataset.draftBound = '1';
    const onInput = () => trackBrandDraft();
    brandForm.addEventListener('input', onInput);
    brandForm.addEventListener('change', onInput);
  }
  const toolsForm = document.querySelector('#tools-form');
  if (toolsForm && toolsForm.dataset.draftBound !== '1') {
    toolsForm.dataset.draftBound = '1';
    const onInput = () => {
      settingsState.draft.tools = readFormDraft(toolsForm);
      settingsState.dirty.tools = true;
    };
    toolsForm.addEventListener('input', onInput);
    toolsForm.addEventListener('change', onInput);
  }
  const clientInput = document.querySelector('#set-client-id');
  if (clientInput && clientInput.dataset.draftBound !== '1') {
    clientInput.dataset.draftBound = '1';
    const onInput = () => {
      settingsState.draft.clientId = clientInput.value;
      settingsState.dirty.clientId = true;
    };
    clientInput.addEventListener('input', onInput);
    clientInput.addEventListener('change', onInput);
  }
  document.querySelectorAll('[data-nav-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      const rows = document.querySelectorAll('[data-nav-row]');
      if (rows.length <= 1) { toast('至少保留一个导航项', { type: 'warn' }); return; }
      button.closest('[data-nav-row]').remove();
      trackBrandDraft();
    });
  });
}

export const actions = {
  'settings.saveSite': (el) => saveSite(el),
  'settings.saveBrand': (el) => saveBrand(el),
  'settings.addNav': () => {
    const list = document.querySelector('[data-nav-list]');
    if (!list) return;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = navRow({ label: '', href: '/' });
    const row = wrapper.firstElementChild;
    row.querySelector('[data-nav-remove]').addEventListener('click', () => {
      if (document.querySelectorAll('[data-nav-row]').length <= 1) { toast('至少保留一个导航项', { type: 'warn' }); return; }
      row.remove();
      trackBrandDraft();
    });
    list.appendChild(row);
    trackBrandDraft();
    row.querySelector('[data-nav-label]').focus();
  },
  'settings.saveClientId': async () => {
    const input = document.querySelector('#set-client-id');
    const clientId = input?.value.trim() || '';
    const beforeDraft = snapshotDraft('clientId');
    try {
      await api.post('/api/github/client-id', { clientId });
      const boot = await refreshBootstrap({ silent: true });
      if (boot) clearDraftIfUnchanged('clientId', beforeDraft);
      else if (!settingsState.dirty.clientId && input) {
        settingsState.draft.clientId = input.value;
        settingsState.dirty.clientId = true;
      }
      toast('Client ID 已保存', { type: 'ok' });
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  },
  'settings.refreshGithub': async () => {
    try {
      await api.get('/api/github/me');
      await refreshBootstrap({ silent: true });
      toast('GitHub 账号信息已刷新', { type: 'ok' });
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  },
  'settings.openOauth': () => window.open('https://github.com/settings/applications/new', '_blank', 'noopener'),
  'settings.openToken': () => window.open('https://github.com/settings/tokens/new?scopes=repo,workflow&description=SiteForge', '_blank', 'noopener'),
  'settings.openSite': () => api.post('/api/site/open-folder', { siteId: state.site?.id }).catch((e) => toast(e.message, { type: 'error' })),
  'settings.openDist': () => api.post('/api/site/open-folder', { siteId: state.site?.id, target: 'dist' }).catch((e) => toast(e.message, { type: 'error' })),
  'settings.openData': () => api.post('/api/open-path', { target: 'data' }).catch((e) => toast(e.message, { type: 'error' })),
  'settings.openLogs': () => api.post('/api/open-path', { target: 'logs' }).catch((e) => toast(e.message, { type: 'error' })),
  'settings.openDocs': () => api.post('/api/open-path', { target: 'docs' }).catch((e) => toast(e.message, { type: 'error' })),
  'settings.saveTools': async (el) => {
    const form = document.querySelector('#tools-form');
    if (!form) return;
    const values = formValues(form);
    const beforeDraft = snapshotDraft('tools');
    const formDraft = readFormDraft(form);
    setButtonLoading(el, true, '保存中…');
    try {
      await api.patch('/api/settings', {
        githubApiBase: values.githubApiBase,
        githubIp: values.githubIp,
        githubWebIp: values.githubWebIp,
      });
      const boot = await refreshBootstrap({ silent: true });
      if (boot) clearDraftIfUnchanged('tools', beforeDraft);
      else if (!settingsState.dirty.tools) {
        settingsState.draft.tools = formDraft;
        settingsState.dirty.tools = true;
      }
      toast('偏好已保存', { type: 'ok' });
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    } finally {
      setButtonLoading(el, false);
    }
  },
  'settings.theme': async (el) => {
    const value = el.dataset.themeValue;
    document.querySelectorAll('[data-theme-choice] button').forEach((button) => button.classList.toggle('active', button === el));
    state.settings.theme = value;
    localStorage.setItem('sf-theme', value);
    applyTheme();
    try { await api.patch('/api/settings', { theme: value }); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('sf:theme'));
  },
  'settings.removeSite': async () => {
    if (!state.site) return;
    const ok = await confirmDialog({
      title: '移除站点',
      message: `将从工作台移除「${state.site.name}」。只删除本机记录，不会删除项目文件，之后可以重新导入。`,
      confirmText: '移除',
      danger: true,
    });
    if (!ok) return;
    if (!(await confirmLeave())) return;
    try {
      await api.del(`/api/site?id=${encodeURIComponent(state.site.id)}`);
      await refreshBootstrap({ silent: true });
      settingsState.brand = null;
      settingsState.brandSiteId = null;
      settingsState.brandLoading = false;
      brandRequestSeq += 1;
      resetSettingsDrafts();
      toast('站点已移除', { type: 'ok' });
      navigate('dashboard');
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  },
};
