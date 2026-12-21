/**
 * 真实构建预览任务编排：
 *  - submitPreviewBuild：校验请求（requestId/pageId/files/lockId）、写锁、草稿限制、只读层级、
 *    requestId 幂等去重、站点任务锁/租约互斥（startJob type='preview-build', meta.origin='page-editor'）
 *  - runPreviewBuildJob：同步工作区 → 准备依赖(T5-B) → 生成构建(runBuildAt install:false updateSite:false)
 *    → 校验产物 → 原子发布预览 → 保留最近 2 个；失败/取消不发布且保留旧预览；不写站点目录/不更新 lastBuildAt
 *  - cancelPreviewBuild：校验任务归属/类型/站点与写锁后取消（终止构建/安装进程树）
 */
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, formatBytes } from '../../util.mjs';
import {
  startJob, getJob, getJobRecord, cancelJob, attachCancelHook,
  jobStep, jobInfo, jobOk, jobWarn, jobError,
} from '../../jobs.mjs';
import { runBuildAt } from '../../build.mjs';
import { detectProject } from '../../projects.mjs';
import { isPathInsideReal } from '../../util.mjs';
import { analyzeSite } from '../policy.mjs';
import { getLockManager } from '../locks.mjs';
import { assertSiteId } from '../tx.mjs';
import {
  syncWorkspace, validateDraftFiles, cleanWorkspaceOutputs, previewPaths,
} from './workspace.mjs';
import { prepareDependencies } from './deps.mjs';
import { publishPreviewArtifacts, getDefaultPreviewRegistry, previewUrlFor } from './registry.mjs';

export const PREVIEW_JOB_TYPE = 'preview-build';
export const PREVIEW_JOB_ORIGIN = 'page-editor';

const MAX_REQUEST_ID_LENGTH = 128;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]+$/;
const MAX_PREVIEW_REQUESTS = 200;

/** siteId:requestId -> { jobId, siteId, requestId, pageId, createdAt }（进程内存幂等去重） */
const previewRequests = new Map();

export function clearPreviewRequestsForTests() {
  previewRequests.clear();
}

export function previewRequestCountForTests() {
  return previewRequests.size;
}

function assertPreviewRequestId(requestId) {
  const value = typeof requestId === 'string' ? requestId.trim() : '';
  if (!value || value.length > MAX_REQUEST_ID_LENGTH || !REQUEST_ID_RE.test(value)) {
    throw new HttpError(400, '缺少或非法的 requestId（1-128 位字母数字/._:-）', 'INVALID_REQUEST_ID');
  }
  return value;
}

function normalizeOutDir(value) {
  const raw = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!raw || raw === '.') return '';
  if (raw.includes('..') || path.isAbsolute(raw)) return '';
  return raw;
}

function sanitizePagePathSegs(value) {
  const segs = String(value || '').split('/').filter(Boolean);
  if (segs.some((seg) => seg === '.' || seg === '..' || seg.includes('\\') || seg.includes('\0'))) return '';
  return segs.join('/');
}

/**
 * pageId → 预览页路径（相对预览根；空字符串表示根 index.html）。
 * 仅做静态规则映射；动态路由页面（[...slug] 等）回落到根 index.html，由用户在预览中继续导航。
 */
export function previewPagePathFor(pageId) {
  const id = String(pageId || '');
  if (!id || id.startsWith('page-type:')) return '';
  const match = id.match(/^(?:page|layout|component):(.+)$/);
  if (!match) return '';
  const rel = match[1].replaceAll('\\', '/');
  if (rel.startsWith('src/pages/')) {
    const inner = rel.slice('src/pages/'.length);
    if (inner === 'index.astro') return '';
    if (inner === '404.astro') return '404.html';
    if (inner.endsWith('/index.astro')) {
      const dir = sanitizePagePathSegs(inner.slice(0, -'index.astro'.length));
      return dir ? `${dir}/` : '';
    }
    if (inner.includes('[')) return '';
    if (inner.endsWith('.astro')) {
      const noExt = sanitizePagePathSegs(inner.slice(0, -'.astro'.length));
      return noExt ? `${noExt}/` : '';
    }
    if (/\.[A-Za-z0-9]+$/.test(inner)) return sanitizePagePathSegs(inner);
    return '';
  }
  if (/\.html?$/i.test(rel)) return sanitizePagePathSegs(rel);
  return '';
}

/**
 * 校验 preview-build 请求结构；返回 { requestId, pageId, lockId, files, hasLockId }。
 */
export function validatePreviewRequestShape(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new HttpError(400, '请求体必须为对象', 'INVALID_BODY');
  }
  const allowed = ['requestId', 'pageId', 'files', 'lockId'];
  for (const key of Object.keys(request)) {
    if (!allowed.includes(key)) throw new HttpError(400, `请求包含未知字段：${key}`, 'UNKNOWN_FIELD');
  }
  const requestId = assertPreviewRequestId(request.requestId);
  if (typeof request.pageId !== 'string' || !request.pageId.trim() || request.pageId.length > 400) {
    throw new HttpError(400, '缺少或非法的 pageId', 'INVALID_PAGE_ID');
  }
  if (request.files !== undefined && !Array.isArray(request.files)) {
    throw new HttpError(400, 'files 必须为数组', 'INVALID_FILES');
  }
  if (request.lockId !== undefined && typeof request.lockId !== 'string') {
    throw new HttpError(400, 'lockId 必须为字符串', 'INVALID_LOCK_REQUEST');
  }
  return {
    requestId,
    pageId: request.pageId,
    lockId: request.lockId,
    files: request.files === undefined ? [] : request.files,
  };
}

function replayResultFor(record) {
  const job = getJob(record.jobId, 0);
  const raw = getJobRecord(record.jobId);
  if (!job || !raw) return null;
  const result = job.result || null;
  const out = {
    ok: true,
    jobId: record.jobId,
    status: job.status,
    previewId: result?.previewId || null,
    previewUrl: result?.previewUrl || null,
    pagePath: result?.pagePath ?? previewPagePathFor(record.pageId),
    reused: true,
  };
  if (job.errorCode) out.errorCode = job.errorCode;
  if (job.error) out.error = job.error;
  return out;
}

function prunePreviewRequests() {
  while (previewRequests.size > MAX_PREVIEW_REQUESTS) {
    const oldest = previewRequests.keys().next().value;
    if (oldest === undefined) break;
    previewRequests.delete(oldest);
  }
}

/**
 * 提交真实预览构建任务。
 * options: { lockCheck?, runInstall?, now?, registry?, timeoutPoll? }（测试/内部注入）
 */
export async function submitPreviewBuild({ site, homeDir, request, registry = null, options = {} } = {}) {
  const siteId = assertSiteId(site?.id);
  const normalized = validatePreviewRequestShape(request);
  const key = `${siteId}:${normalized.requestId}`;

  // 幂等：同一 requestId 重复提交返回同一 jobId（任务完成后返回最近结果；不重复启动任务）
  const existing = previewRequests.get(key);
  if (existing) {
    const replay = replayResultFor(existing);
    if (replay) return replay;
    previewRequests.delete(key);
  }

  const analysis = analyzeSite(site);
  if (analysis.readOnly || !analysis.policy?.capabilities?.preview) {
    throw new HttpError(403, '当前站点层级仅只读，不能构建预览', 'LEVEL_READ_ONLY', {
      supportLevel: analysis.supportLevel,
    });
  }
  const drafts = validateDraftFiles({ files: normalized.files, policy: analysis.policy });

  const lockCheck = options.lockCheck || ((sid, lid) => getLockManager().checkWriteLock(sid, lid));
  lockCheck(siteId, normalized.lockId);

  const targetRegistry = registry || options.registry || getDefaultPreviewRegistry();
  const job = startJob({
    type: PREVIEW_JOB_TYPE,
    title: `预览构建 · ${site.name || site.id}`,
    meta: { siteId, origin: PREVIEW_JOB_ORIGIN, pageId: normalized.pageId },
  }, async (j) => runPreviewBuildJob(j, {
    site,
    homeDir,
    policy: analysis.policy,
    drafts,
    pageId: normalized.pageId,
    registry: targetRegistry,
    runInstall: options.runInstall,
    now: options.now,
  }));
  previewRequests.set(key, {
    jobId: job.id,
    siteId,
    requestId: normalized.requestId,
    pageId: normalized.pageId,
    createdAt: new Date().toISOString(),
  });
  prunePreviewRequests();
  return {
    ok: true,
    jobId: job.id,
    status: job.status,
    previewId: null,
    previewUrl: null,
    pagePath: previewPagePathFor(normalized.pageId),
    reused: false,
  };
}

/** 取消进行中的预览构建（校验任务归属/类型/站点 + 当前写锁） */
export async function cancelPreviewBuild({ site, jobId, lockId, options = {} } = {}) {
  if (!site?.id) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
  const id = String(jobId || '');
  const record = getJobRecord(id);
  if (!record || record.type !== PREVIEW_JOB_TYPE || record.meta?.origin !== PREVIEW_JOB_ORIGIN || record.meta?.siteId !== site.id) {
    throw new HttpError(404, '预览任务不存在', 'PREVIEW_JOB_NOT_FOUND');
  }
  const lockCheck = options.lockCheck || ((sid, lid) => getLockManager().checkWriteLock(sid, lid));
  lockCheck(site.id, lockId);
  const wasRunning = record.status === 'running';
  if (wasRunning) cancelJob(record);
  return {
    ok: true,
    jobId: id,
    status: record.status,
    canceled: record.status === 'canceled',
    wasRunning,
  };
}

function throwIfCanceled(job, signal) {
  if (job?.status === 'canceled' || signal?.aborted) {
    const err = new Error('预览构建已取消');
    err.code = 'CANCELED';
    throw err;
  }
}

function artifactInvalid(message) {
  return new HttpError(422, message, 'ARTIFACT_INVALID');
}

/**
 * 校验产物目录：必须位于工作区内、非符号链接；index.html 必须存在且为普通文件。
 */
export async function validatePreviewArtifacts({ outDir, workspaceRoot } = {}) {
  if (!outDir || !workspaceRoot) throw artifactInvalid('缺少产物目录');
  const wsReal = fs.realpathSync.native(path.resolve(workspaceRoot));
  let dirStat;
  try { dirStat = fs.lstatSync(path.resolve(outDir)); } catch { throw artifactInvalid('构建产物目录不存在'); }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw artifactInvalid('构建产物目录不是真实目录');
  const outReal = fs.realpathSync.native(path.resolve(outDir));
  if (!isPathInsideReal(outReal, wsReal)) throw artifactInvalid('构建产物目录不在预览工作区内');
  const indexAbs = path.join(outReal, 'index.html');
  let indexStat;
  try { indexStat = fs.lstatSync(indexAbs); } catch { throw artifactInvalid('构建产物缺少 index.html'); }
  if (indexStat.isSymbolicLink() || !indexStat.isFile()) throw artifactInvalid('构建产物 index.html 不是普通文件');
  return { outDir: path.resolve(outDir), realOutDir: outReal, hasIndex: true };
}

/**
 * 在隔离工作区内执行构建：
 *  - buildCmd 非空：清理旧产物 → runBuildAt(workspaceRoot, site, job, {install:false, updateSite:false, signal})
 *  - buildCmd 为空：静态站点特例（工作区已有 index.html / 对应 outDir 的 index.html 时直接作为产物）
 * 返回 { kind:'build'|'static', outDir, rel, fromWorkspaceRoot, detection }
 */
export async function buildWorkspacePreview({ site, workspaceRoot, job, signal = null } = {}) {
  if (!workspaceRoot) throw new HttpError(400, '缺少预览工作区', 'INVALID_ARGUMENT');
  let detection;
  try { detection = detectProject(workspaceRoot); } catch { detection = { type: 'unknown', outDir: '', buildCmd: '' }; }
  const buildCmd = site?.buildCmd !== undefined
    ? String(site.buildCmd || '').trim()
    : String(detection.buildCmd || '').trim();
  throwIfCanceled(job, signal);

  if (buildCmd) {
    await cleanWorkspaceOutputs(workspaceRoot, { site, detection });
    throwIfCanceled(job, signal);
    const workSite = { ...site, path: workspaceRoot };
    let result;
    try {
      result = await runBuildAt(workspaceRoot, workSite, job, { install: false, updateSite: false, signal });
    } catch (e) {
      if (e?.code === 'CANCELED' || signal?.aborted || job?.status === 'canceled') {
        const err = new Error('预览构建已取消');
        err.code = 'CANCELED';
        throw err;
      }
      if (e && typeof e === 'object' && !e.code) e.code = 'BUILD_FAILED';
      throw e;
    }
    throwIfCanceled(job, signal);
    const outDir = path.resolve(result.outDir);
    return {
      kind: 'build',
      outDir,
      rel: result.rel,
      fromWorkspaceRoot: outDir === path.resolve(workspaceRoot),
      duration: result.duration,
      detection,
      buildCmd,
    };
  }

  // 静态无构建命令特例
  const ordered = [];
  const configured = normalizeOutDir(site?.outDir);
  if (configured) ordered.push(configured);
  ordered.push(''); // 工作区根
  const detOut = normalizeOutDir(detection.outDir);
  if (detOut && !ordered.includes(detOut)) ordered.push(detOut);
  for (const cand of ['public', 'dist', 'build', '_site', 'out']) {
    if (!ordered.includes(cand)) ordered.push(cand);
  }
  let chosen = null;
  for (const rel of ordered) {
    const dirAbs = rel ? path.join(workspaceRoot, rel) : workspaceRoot;
    try {
      const st = fs.statSync(path.join(dirAbs, 'index.html'));
      if (st.isFile()) { chosen = rel; break; }
    } catch { /* next */ }
  }
  if (chosen === null) {
    const err = new Error('该站点没有构建命令，无法预览（工作区中未找到 index.html）');
    err.code = 'STATIC_SOURCE_MISSING';
    throw err;
  }
  const outDir = chosen ? path.join(workspaceRoot, chosen) : workspaceRoot;
  return {
    kind: 'static',
    outDir,
    rel: chosen || '.',
    fromWorkspaceRoot: chosen === '',
    detection,
    buildCmd: '',
  };
}

/**
 * 预览任务执行主体（同步工作区 → 准备依赖 → 生成构建 → 校验产物 → 发布预览）。
 * 任何阶段失败/取消：不发布、保留旧预览、保留工作区、不写站点目录。
 */
export async function runPreviewBuildJob(job, ctx = {}) {
  const { site, homeDir, policy, drafts = [], pageId = '', registry = null, runInstall = null } = ctx;
  const started = Date.now();
  const siteId = assertSiteId(site?.id);
  const paths = previewPaths(siteId, { homeDir });
  const workspaceRoot = paths.workspaceDir;
  const targetRegistry = registry || getDefaultPreviewRegistry();
  const controller = new AbortController();
  const detach = attachCancelHook(job, () => {
    try { job.errorCode = 'CANCELED'; } catch { /* ignore */ }
    try { controller.abort(); } catch { /* ignore */ }
  });
  try {
    throwIfCanceled(job, controller.signal);
    /* 1. 同步工作区 */
    jobStep(job, '[预览] 1/5 同步工作区');
    const sync = await syncWorkspace({
      site, homeDir, drafts, policy, signal: controller.signal,
    });
    jobInfo(job, `[预览] 工作区同步完成：源文件 ${sync.totalFiles} 个（${formatBytes(sync.totalBytes)}），更新 ${sync.synced} 个，删除 ${sync.removed} 个，叠加草稿 ${sync.overlaid} 个`);
    throwIfCanceled(job, controller.signal);

    /* 2. 准备依赖（T5-B） */
    jobStep(job, '[预览] 2/5 准备依赖');
    await prepareDependencies({
      site, homeDir, workspaceRoot, job, signal: controller.signal, runInstall,
    });
    throwIfCanceled(job, controller.signal);

    /* 3. 生成构建 */
    jobStep(job, '[预览] 3/5 生成构建');
    const buildInfo = await buildWorkspacePreview({ site, workspaceRoot, job, signal: controller.signal });
    throwIfCanceled(job, controller.signal);
    jobOk(job, `[预览] 构建完成（${buildInfo.kind === 'static' ? '静态站点无构建命令，直接使用工作区产物' : '隔离工作区构建'}）：${buildInfo.rel || '.'}`);

    /* 4. 校验产物 */
    jobStep(job, '[预览] 4/5 校验产物');
    await validatePreviewArtifacts({ outDir: buildInfo.outDir, workspaceRoot });
    jobInfo(job, '[预览] 产物校验通过：index.html 存在');
    throwIfCanceled(job, controller.signal);

    /* 5. 发布预览 */
    jobStep(job, '[预览] 5/5 发布预览');
    const pagePath = previewPagePathFor(pageId);
    const published = await publishPreviewArtifacts({
      siteId,
      homeDir,
      registry: targetRegistry,
      workspaceRoot,
      sourceOutDir: buildInfo.outDir,
      filterWorkspaceRoot: buildInfo.fromWorkspaceRoot,
      pagePath,
      signal: controller.signal,
      checkCanceled: () => throwIfCanceled(job, controller.signal),
      now: ctx.now,
    });
    const duration = Date.now() - started;
    const builtAt = new Date().toISOString();
    jobOk(job, `[预览] 发布完成：previewId=${published.previewId}（${published.files} 个文件，${formatBytes(published.size)}，用时 ${(duration / 1000).toFixed(1)} 秒）`);
    return {
      previewId: published.previewId,
      previewUrl: published.previewUrl || previewUrlFor({ siteId, previewId: published.previewId, pagePath }),
      pagePath: published.pagePath,
      pageId,
      files: published.files,
      size: published.size,
      duration,
      builtAt,
      createdAt: published.createdAt,
    };
  } catch (err) {
    let code = err?.code || '';
    if (job.status === 'canceled' || controller.signal.aborted) code = 'CANCELED';
    else if (!code) code = 'PREVIEW_FAILED';
    try { job.errorCode = code; } catch { /* ignore */ }
    try {
      if (code === 'CANCELED') {
        jobWarn(job, `[预览] 已取消（CANCELED）：${err?.message || '预览构建已取消'}`);
        if (job.status === 'canceled' && !job.error) job.error = '预览构建已取消';
      } else {
        jobError(job, `[预览] 失败（${code}）：${err?.message || err}`);
      }
    } catch { /* ignore */ }
    if (err && typeof err === 'object' && !err.code) {
      try { err.code = code; } catch { /* ignore */ }
    }
    throw err;
  } finally {
    detach();
  }
}
