/**
 * 后台任务：构建、部署、回滚等耗时操作统一建模。
 * 前端通过轮询 /api/jobs/:id?since=N 获取增量日志。
 */
import { randomId, isoNow, HttpError } from './util.mjs';

const MAX_JOBS = 30;
const MAX_LOG_LINES = 5000;

/** @type {Map<string, any>} */
const jobs = new Map();
const order = [];
/** siteId -> 正在运行的 jobId，用于阻止同一站点并发构建/部署 */
const runningBySite = new Map();
/** siteId -> 站点租约（保存/模板应用/回滚等短写操作；与任务锁互斥） */
const siteLeases = new Map();
/** 任务状态变化监听（事件流用；不创建任何定时器） */
const jobListeners = new Set();

function notifyJobs(event, job) {
  if (!jobListeners.size) return;
  const info = {
    id: job.id,
    type: job.type,
    title: job.title,
    status: job.status,
    siteId: job.meta?.siteId || '',
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
  for (const listener of [...jobListeners]) {
    try { listener(event, info); } catch { /* 监听失败不影响任务 */ }
  }
}

/** 订阅任务生命周期事件；返回取消订阅函数（同步、无定时器） */
export function subscribeJobs(listener) {
  if (typeof listener !== 'function') return () => {};
  jobListeners.add(listener);
  return () => { jobListeners.delete(listener); };
}

export function createJob({ type, title, meta = {} }) {
  const job = {
    id: randomId('job_'),
    type,
    title,
    status: 'running',
    startedAt: isoNow(),
    finishedAt: '',
    logs: [],
    result: null,
    error: '',
    seq: 0,
    truncated: false,
    meta,
  };
  jobs.set(job.id, job);
  order.unshift(job.id);
  prune();
  notifyJobs('created', job);
  return job;
}

export function jobLine(job, level, text) {
  if (!job) return;
  const lines = String(text ?? '').split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    job.seq += 1;
    job.logs.push({ seq: job.seq, t: isoNow(), level: normalizeLevel(level), text: line });
  }
  if (job.logs.length > MAX_LOG_LINES) {
    job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
    job.truncated = true;
  }
}

export function jobInfo(job, text) { jobLine(job, 'info', text); }
export function jobOk(job, text) { jobLine(job, 'ok', text); }
export function jobWarn(job, text) { jobLine(job, 'warn', text); }
export function jobError(job, text) { jobLine(job, 'error', text); }
export function jobStep(job, text) { jobLine(job, 'step', text); }

function normalizeLevel(level) {
  return ['info', 'ok', 'warn', 'error', 'step', 'debug'].includes(level) ? level : 'info';
}

export function finishJob(job, result = null) {
  if (!job || job.status !== 'running') return job;
  job.status = 'success';
  job.result = result;
  job.finishedAt = isoNow();
  notifyJobs('finished', job);
  return job;
}

export function failJob(job, error) {
  if (!job || job.status !== 'running') return job;
  job.status = 'error';
  job.error = String(error?.message || error || '未知错误');
  job.finishedAt = isoNow();
  notifyJobs('failed', job);
  return job;
}

/**
 * 给任务注册取消钩子（例如终止子进程、触发 AbortController）。
 * 返回取消注册函数。任务正常结束不会调用钩子；仅 cancelJob 触发。
 */
export function attachCancelHook(job, fn) {
  if (!job || typeof fn !== 'function') return () => {};
  if (!Array.isArray(job._cancelHooks)) job._cancelHooks = [];
  job._cancelHooks.push(fn);
  return () => {
    if (Array.isArray(job._cancelHooks)) job._cancelHooks = job._cancelHooks.filter((item) => item !== fn);
  };
}

export function cancelJob(job) {
  if (!job || job.status !== 'running') return job;
  job.status = 'canceled';
  job.finishedAt = isoNow();
  const hooks = Array.isArray(job._cancelHooks) ? job._cancelHooks.splice(0) : [];
  for (const fn of hooks) {
    try { fn(job); } catch (e) {
      try { jobWarn(job, '取消钩子执行失败：' + (e?.message || e)); } catch { /* ignore */ }
    }
  }
  notifyJobs('canceled', job);
  return job;
}

function summary(job) {
  return {
    id: job.id,
    type: job.type,
    title: job.title,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error,
    result: job.result,
    lineCount: job.logs.length,
    seq: job.seq,
    truncated: Boolean(job.truncated),
    siteId: job.meta?.siteId || '',
    origin: job.meta?.origin || '',
    errorCode: job.errorCode || '',
  };
}

export function getJob(id, since = 0) {
  const job = jobs.get(id);
  if (!job) return null;
  // since 是单调递增的行序号：即使前面的日志被裁剪，新行也一定能取到
  const cursor = Math.max(0, Number(since) || 0);
  return {
    ...summary(job),
    logs: job.logs.filter((line) => line.seq > cursor),
    from: cursor,
    total: job.seq,
  };
}

export function listJobs(limit = 12) {
  const out = [];
  for (const id of order) {
    if (out.length >= limit) break;
    const job = jobs.get(id);
    if (!job) continue;
    // 页面编辑器的预览构建任务不进入 SiteForge 工作台任务列表（/api/jobs/:id 仍可取）
    if (job.type === 'preview-build' && job.meta?.origin === 'page-editor') continue;
    out.push(summary(job));
  }
  return out;
}

/** 内部路由使用：按 id 取任务原始记录（含 meta / 取消钩子），不对外序列化 */
export function getJobRecord(id) {
  return jobs.get(id) || null;
}

function prune() {
  // 只淘汰已结束的任务：仍在运行的任务被驱逐后，前端会收到 404 而任务还在后台跑
  for (let i = order.length - 1; i >= 0 && order.length > MAX_JOBS; i -= 1) {
    const job = jobs.get(order[i]);
    if (job && job.status === 'running') continue;
    jobs.delete(order[i]);
    order.splice(i, 1);
  }
}

/** 同一站点已有任务在跑时抛 409，防止并发构建/部署互相写坏产物 */
export function assertSiteFree(siteId, label = '任务') {
  if (!siteId) return;
  const id = runningBySite.get(siteId);
  // 以 runningBySite 占位为准：任务被 cancel 后 runner 可能仍在终止进程树/清理，
  // 必须等 finally 真正释放 runningBySite 后才允许同站点新任务或短写租约。
  if (id) {
    throw new HttpError(409, `该站点已有${label}正在运行，请等待其结束后再试`, 'SITE_BUSY');
  }
  const lease = siteLeases.get(siteId);
  if (lease) {
    throw new HttpError(409, `该站点正在执行${lease.label || '保存'}操作，请稍后重试`, 'SITE_BUSY');
  }
}

/* ------------------------------------------------------------------ */
/* 站点租约（保存/模板应用/回滚的短写操作；与任务锁互斥）              */
/* ------------------------------------------------------------------ */

/**
 * 同步获取站点租约；已有运行中任务或租约被占则抛 409 SITE_BUSY。
 * @returns {string} 租约令牌，用于释放时校验归属
 */
export function acquireSiteLease(siteId, label = '保存') {
  if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
  const runningId = runningBySite.get(siteId);
  // 取消后到 finally 释放 runningBySite 前的窗口仍视为忙，防止并发保存/任务写同一站点
  if (runningId) {
    throw new HttpError(409, '该站点有任务正在运行，请等待其结束后再试', 'SITE_BUSY');
  }
  const existing = siteLeases.get(siteId);
  if (existing) {
    throw new HttpError(409, `该站点正在执行${existing.label || '保存'}操作，请稍后重试`, 'SITE_BUSY');
  }
  const token = randomId('lease_');
  siteLeases.set(siteId, {
    token,
    siteId,
    label: String(label || '保存').slice(0, 60),
    acquiredAt: Date.now(),
  });
  return token;
}

/** 释放站点租约；token 不匹配（或不存在）返回 false */
export function releaseSiteLease(siteId, token) {
  if (!siteId) return false;
  const existing = siteLeases.get(siteId);
  if (!existing) return false;
  if (token && existing.token !== token) return false;
  siteLeases.delete(siteId);
  return true;
}

/** 站点是否正忙（运行中任务 或 站点租约） */
export function isSiteBusy(siteId) {
  if (!siteId) return false;
  if (siteLeases.has(siteId)) return true;
  // runningBySite 由 startJob 占位、仅在 runner finally 中释放；cancelJob 只改 status，
  // 因此取消后到进程树退出/清理完成前仍为忙，避免窗口期并发写入。
  return runningBySite.has(siteId);
}

/** 站点忙闲详情（供 /state、/overview 与错误提示使用） */
export function siteJobInfo(siteId) {
  const lease = siteId ? siteLeases.get(siteId) : null;
  const id = siteId ? runningBySite.get(siteId) : null;
  const job = id ? jobs.get(id) : null;
  // 与 isSiteBusy/assertSiteFree 一致：以 runningBySite 占位为准（含 cancel 后尚未 finally 的窗口）
  if (job) {
    return {
      busy: true,
      jobId: job.id,
      jobType: job.type,
      jobTitle: job.title,
      startedAt: job.startedAt,
      leaseLabel: lease ? lease.label : '',
    };
  }
  return {
    busy: false,
    jobId: '',
    jobType: '',
    jobTitle: '',
    startedAt: '',
    leaseLabel: lease ? lease.label : '',
  };
}

/** 创建一个任务并异步执行；出错自动记为失败，不会抛到调用方 */
export function startJob({ type, title, meta, onError = null }, runner) {
  const siteId = meta?.siteId;
  // 在创建任务前就占住站点锁，避免创建后再判断带来的竞态
  if (siteId) assertSiteFree(siteId);
  const job = createJob({ type, title, meta });
  if (siteId) {
    runningBySite.set(siteId, job.id);
    notifyJobs('started', job);
  }
  const release = () => {
    if (siteId && runningBySite.get(siteId) === job.id) {
      runningBySite.delete(siteId);
      notifyJobs('released', job);
    }
  };
  Promise.resolve()
    .then(() => runner(job))
    .then((result) => {
      if (job.status === 'running') finishJob(job, result ?? null);
    })
    .catch(async (err) => {
      try { jobError(job, err?.stack || String(err)); } catch { /* ignore */ }
      failJob(job, err);
      if (onError) {
        try { await onError(job, err); } catch (e2) { try { jobError(job, '记录失败状态时出错：' + e2.message); } catch { /* ignore */ } }
      }
    })
    .finally(release);
  return job;
}
