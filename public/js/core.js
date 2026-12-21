/** 全局状态、引导加载、主题、后台任务订阅 */
import { api } from './api.js';
import { toast } from './ui.js';
import { pagesPendingNotice, pickRunningJob } from './utils.js';

export const state = {
  app: null,
  site: null,
  sites: [],
  servers: [],
  github: null,
  settings: { theme: 'auto' },
  templates: [],
  jobs: [],
  history: [],
  diagnostics: null,
  activeJob: null,
  jobLogs: [],
  jobSince: 0,
  repos: [],
  reposAt: 0,
  loaded: false,
};

let jobTimer = null;
let jobListener = null;
let leaveGuard = null;
let committedHash = (typeof location !== 'undefined' && location.hash) || '#/dashboard';

export function setLeaveGuard(fn) { leaveGuard = fn; }
export function clearLeaveGuard() { leaveGuard = null; }
export async function confirmLeave() {
  if (!leaveGuard) return true;
  try { return await leaveGuard(); } catch { return false; }
}

/** 记录浏览器当前已接受的 hash（hashchange 通过守卫或视图用 replaceState 同步地址时调用） */
export function commitRouteHash(hash = location.hash) {
  committedHash = hash || '#/dashboard';
  return committedHash;
}

/** 静默替换地址栏 hash（不触发 hashchange），同时保持「已提交 hash」与当前视图/编辑器一致 */
export function replaceRouteHash(hash) {
  if (location.hash !== hash) history.replaceState(null, '', hash);
  committedHash = hash;
  return hash;
}

/** 离开守卫取消后把地址栏恢复为当前视图/编辑器对应的地址，避免 URL 漂移 */
export function restoreRouteHash() {
  if (location.hash !== committedHash) history.replaceState(null, '', committedHash);
}

export function getCommittedRouteHash() {
  return committedHash;
}

export function resolveTheme(setting) {
  if (setting === 'dark') return 'dark';
  if (setting === 'light') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme() {
  const theme = resolveTheme(state.settings?.theme || localStorage.getItem('sf-theme') || 'auto');
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export async function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  state.settings.theme = next;
  localStorage.setItem('sf-theme', next);
  applyTheme();
  window.dispatchEvent(new CustomEvent('sf:theme'));
  try { await api.patch('/api/settings', { theme: next }); } catch { /* 离线也不影响使用 */ }
}

export async function loadBootstrap({ silent = false } = {}) {
  const data = await api.get('/api/bootstrap');
  Object.assign(state, {
    app: data.app,
    site: data.site,
    sites: data.sites || [],
    servers: data.servers || [],
    github: data.github || null,
    settings: data.settings || {},
    templates: data.templates || [],
    jobs: filterWorkbenchJobs(data.jobs || []),
    history: data.history || [],
    diagnostics: data.diagnostics || null,
    loaded: true,
  });
  applyTheme();
  recoverRunningJob();
  window.dispatchEvent(new CustomEvent('sf:boot', { detail: data }));
  return data;
}

/**
 * 刷新/重开页面后，根据 bootstrap 返回的 jobs 自动恢复运行中任务的跟踪。
 * 只在当前没有任务轮询时恢复一条运行中任务（watchJob 内部也以单飞方式清理旧监听），
 * 已完成/失败的任务不会恢复。
 */
/** 页面编辑器的真实预览构建任务（preview-build / origin=page-editor）不进入 SiteForge 工作台任务恢复与展示 */
export function isPreviewJob(job) {
  if (!job || typeof job !== 'object') return false;
  if (job.type === 'preview-build') return true;
  if (job.origin === 'page-editor') return true;
  if (job.meta && job.meta.origin === 'page-editor') return true;
  return false;
}

/** 过滤掉预览构建任务，保留正式构建/部署/回滚等 SiteForge 工作台任务 */
export function filterWorkbenchJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => job && !isPreviewJob(job));
}

/** 选取应由 SiteForge 工作台恢复的运行中任务（忽略预览任务） */
export function pickWorkbenchRunningJob(jobs, siteId = '') {
  return pickRunningJob(filterWorkbenchJobs(jobs), siteId);
}

function recoverRunningJob() {
  if (jobListener) return;
  const running = pickWorkbenchRunningJob(state.jobs, state.site?.id);
  if (!running || isPreviewJob(running)) return;
  watchJob(running.id, { label: running.title, job: running });
}

export async function refreshBootstrap(options = {}) {
  try {
    const data = await loadBootstrap(options);
    return data;
  } catch (e) {
    if (!silentSafe(options)) toast(e.message, { type: 'error' });
    return null;
  }
}

function silentSafe(options) { return options?.silent !== false; }

export function activeSite() { return state.site; }

export function getRoute() {
  const hash = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [name, queryString = ''] = hash.split('?');
  const params = Object.fromEntries(new URLSearchParams(queryString));
  return { name: name || 'dashboard', params };
}

export function navigate(name, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();
  const hash = `#/${name}${query ? `?${query}` : ''}`;
  if (location.hash === hash) {
    window.dispatchEvent(new CustomEvent('sf:route', { detail: getRoute() }));
    return;
  }
  location.hash = hash;
}

export function updateRouteParams(params = {}) {
  const route = getRoute();
  navigate(route.name, { ...route.params, ...params });
}

export function requestRerender() {
  window.dispatchEvent(new CustomEvent('sf:rerender'));
}

/* ------------------------------------------------------------------ */
/* 任务订阅                                                            */
/* ------------------------------------------------------------------ */

export function stopJobWatch() {
  if (jobTimer) clearTimeout(jobTimer);
  jobTimer = null;
  if (jobListener) {
    window.removeEventListener('sf:job-cancel', jobListener);
    jobListener = null;
  }
}

export function watchJob(jobId, { label = '', onDone = null, job: initialJob = null } = {}) {
  // 预览构建任务只由页面编辑器自己的工作区轮询，不占用 SiteForge 工作台任务跟踪
  if (isPreviewJob(initialJob)) return null;
  stopJobWatch();
  const base = initialJob && typeof initialJob === 'object' ? initialJob : {};
  state.activeJob = {
    ...base,
    id: jobId,
    title: label || base.title || '后台任务',
    status: 'running',
    startedAt: base.startedAt || new Date().toISOString(),
    logs: [],
  };
  state.jobLogs = [];
  state.jobSince = 0;
  window.dispatchEvent(new CustomEvent('sf:job', { detail: state.activeJob }));

  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    stopJobWatch();
  };
  jobListener = cancel;
  window.addEventListener('sf:job-cancel', cancel);
  let failures = 0;

  const tick = async () => {
    if (!active || jobListener !== cancel) return;
    try {
      const response = await api.get(`/api/jobs/${encodeURIComponent(jobId)}?since=${state.jobSince}`);
      // 等待期间任务被停止/替换（例如关闭任务跟踪或重新 watch）：丢弃过期响应，避免重复轮询
      if (!active || jobListener !== cancel) return;
      const job = response.job;
      if (!job) throw new Error('任务不存在');
      if (isPreviewJob(job)) {
        // 防御：即使误跟踪到预览任务，也不展示、不提示、不触发工作台刷新
        active = false;
        stopJobWatch();
        return;
      }
      if (job.logs?.length) state.jobLogs = state.jobLogs.concat(job.logs);
      // since 是单调递增的行序号（seq），日志被服务端裁剪后也能继续拿到新行
      if (typeof job.seq === 'number') {
        if (job.seq < state.jobSince) state.jobLogs = [];
        state.jobSince = job.seq;
      } else {
        state.jobSince = job.total ?? job.from + (job.logs?.length || 0);
      }
      if (state.jobLogs.length > 6000) state.jobLogs = state.jobLogs.slice(-5000);
      state.activeJob = { ...job, logs: state.jobLogs };
      window.dispatchEvent(new CustomEvent('sf:job', { detail: state.activeJob }));
      if (job.status === 'running') {
        jobTimer = setTimeout(tick, 750);
        return;
      }
      active = false;
      stopJobWatch();
      const finishedJob = state.activeJob;
      if (job.status === 'success') {
        // Actions 等待超时/未捕获运行时任务本身成功，但工作流仍在跑，必须单独提示；
        // Pages 未确认发布（构建超时或访问校验未通过）同样记为 pending，使用 Pages 专属文案
        if (job.result?.state === 'pending') {
          const isPages = job.type === 'deploy-pages' || job.result?.mode === 'pages';
          toast(isPages
            ? pagesPendingNotice(job.result)
            : 'Actions 已触发，工作流仍在运行；请到仓库 Actions 页面查看最终结果', {
            type: 'warn',
            title: job.title,
            duration: 7000,
          });
        } else {
          toast(job.type?.startsWith('deploy') || job.type === 'rollback' ? '部署已完成' : '构建已完成', {
            type: 'ok',
            title: job.title,
          });
        }
      } else if (job.status === 'canceled') {
        toast('任务已取消', { type: 'warn', title: job.title });
      } else {
        toast(job.error || '任务失败，请查看日志', { type: 'error', title: job.title, duration: 7000 });
      }
      await refreshBootstrap({ silent: true });
      window.dispatchEvent(new CustomEvent('sf:job-done', { detail: finishedJob }));
      onDone?.(finishedJob);
    } catch (e) {
      if (!active || jobListener !== cancel) return;
      failures += 1;
      if (failures > 5) {
        active = false;
        stopJobWatch();
        state.activeJob = { ...(state.activeJob || {}), status: 'error', error: e.message };
        window.dispatchEvent(new CustomEvent('sf:job', { detail: state.activeJob }));
        toast('无法读取任务状态，请刷新页面后重试', { type: 'error', duration: 7000 });
        return;
      }
      // 任务可能被清理或服务正在重启；短暂重试
      state.activeJob = { ...(state.activeJob || {}), status: 'running', error: e.message };
      window.dispatchEvent(new CustomEvent('sf:job', { detail: state.activeJob }));
      jobTimer = setTimeout(tick, 1800);
    }
  };
  tick();
}

export function jobStatusLabel(status) {
  return { running: '运行中', success: '已完成', error: '失败', canceled: '已取消' }[status] || status || '';
}

/** 统一错误提示；GitHub 未登录时唤起登录弹窗 */
export async function run(fn, { quiet = false } = {}) {
  try {
    return await fn();
  } catch (e) {
    if (e?.code === 'GITHUB_REQUIRED') {
      toast('这个功能需要先连接 GitHub 账号', { type: 'warn' });
      window.dispatchEvent(new CustomEvent('sf:github-required'));
      return undefined;
    }
    if (e?.code === 'SESSION_INVALID') return undefined;
    if (!quiet) toast(e?.message || '操作失败', { type: 'error', duration: 6000 });
    return undefined;
  }
}
