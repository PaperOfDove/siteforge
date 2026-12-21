/**
 * 页面编辑器路由薄层（/api/page-editor/*）。
 * 复用 server.mjs 的 route() 注册机制；Host/Origin/令牌/JSON 校验由现有 handle() 统一完成。
 * 已实现：overview、pages、state、page/open、files/read、save、snapshots（列表/详情/文件/
 * plan/rollback/delete）、lock、events，Phase 3A 的 preview-build / cancel / previews，以及
 * Phase 4A 的 templates（列表/import/detail/asset/delete/plan/apply）；不实现 drafts/*。
 */
import { readJsonBody, HttpError } from '../util.mjs';
import { findSite } from '../store.mjs';
import { HOME_DIR } from '../paths.mjs';
import { analyzeSite, publicPolicy, publicPages, MAX_BYTES } from './policy.mjs';
import { readFilesBatch, openPageData, saveFilesTransaction } from './files.mjs';
import {
  listSnapshots, getSnapshot, readSnapshotFile, planRollback, rollbackSnapshot,
  deleteSnapshot, DEFAULT_RETENTION,
} from './snapshots.mjs';
import { getLockManager } from './locks.mjs';
import { siteJobInfo, acquireSiteLease, releaseSiteLease } from '../jobs.mjs';
import { getDefaultEventHub, encodeEvent } from './events.mjs';
import { getDefaultWatcherHub } from './watcher.mjs';
import { readJournal, recoverJournals } from './tx.mjs';
import { getDefaultPreviewRegistry } from './preview/registry.mjs';
import { submitPreviewBuild, cancelPreviewBuild } from './preview/build.mjs';
import {
  listTemplates, getTemplateDetail, getTemplateAsset, importTemplate, deleteTemplate,
} from './templates/library.mjs';
import { planTemplate, applyTemplate } from './templates/apply.mjs';
import {
  readZip, readPackageFromFiles, ZipReadError, decodeBase64Strict, ZIP_LIMITS,
} from './templates/zip-read.mjs';

const BODY_LIMIT_SMALL = 64 * 1024;
const BODY_LIMIT_SAVE = MAX_BYTES.request + 512 * 1024;
const BODY_LIMIT_IMPORT = 14 * 1024 * 1024; // 模板导入：JSON/base64 请求体 ≤14MB

function requireEditorSite(siteId) {
  const id = String(siteId || '');
  const site = id ? findSite(id) : null;
  if (!site) throw new HttpError(404, '站点不存在', 'SITE_NOT_FOUND');
  return site;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function readJsonObject(req, maxBytes, allowedKeys) {
  let body;
  try {
    body = await readJsonBody(req, maxBytes);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, '请求体不是合法 JSON', 'INVALID_JSON');
  }
  if (!isPlainObject(body)) throw new HttpError(400, '请求体必须为 JSON 对象', 'INVALID_BODY');
  if (allowedKeys) {
    for (const key of Object.keys(body)) {
      if (!allowedKeys.includes(key)) {
        throw new HttpError(400, `请求包含未知字段：${key}`, 'UNKNOWN_FIELD');
      }
    }
  }
  return body;
}

/**
 * 导入模板专用：请求体超限时先把剩余字节排空再返回 413，避免客户端仍在上传时被重置连接。
 * 超限后不再缓存任何块（内存受 maxBytes 约束）。
 */
async function readJsonObjectDrain(req, maxBytes, allowedKeys) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) {
    throw new HttpError(413, `请求体过大（模板导入上限 ${Math.round(maxBytes / 1024 / 1024)}MB）`, 'REQUEST_TOO_LARGE');
  }
  if (!chunks.length) throw new HttpError(400, '请求体不能为空', 'INVALID_BODY');
  const raw = Buffer.concat(chunks).toString('utf8');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON', 'INVALID_JSON');
  }
  if (!isPlainObject(body)) throw new HttpError(400, '请求体必须为 JSON 对象', 'INVALID_BODY');
  if (allowedKeys) {
    for (const key of Object.keys(body)) {
      if (!allowedKeys.includes(key)) {
        throw new HttpError(400, `请求包含未知字段：${key}`, 'UNKNOWN_FIELD');
      }
    }
  }
  return body;
}

async function pendingJournalWarning(siteId) {
  try {
    const journal = await readJournal(siteId, { homeDir: HOME_DIR });
    if (!journal) return null;
    return {
      pending: true,
      phase: journal.phase || '',
      kind: journal.kind || '',
      snapshotId: journal.snapshotId || null,
      createdAt: journal.createdAt || '',
      message: journal.phase === 'recovery-required'
        ? '检测到上次写入未完成且磁盘内容混杂，请选择恢复到快照或忽略'
        : '检测到未完成或刚中断的写事务日志，请检查站点文件',
    };
  } catch (e) {
    return { pending: true, phase: 'corrupt', message: e?.message || '写前日志损坏' };
  }
}

function lockQueryFromUrl(url) {
  const query = {};
  for (const key of ['clientId', 'tabId', 'lockId']) {
    const value = url.searchParams.get(key);
    if (value !== null && value !== '') query[key] = value;
  }
  return query;
}

export function registerPageEditor({ route, sendJson, sendText, baseHeaders }) {

  /* ---------------- 只读信息 ---------------- */

  route('GET', '/api/page-editor/sites/:siteId/overview', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const analysis = analyzeSite(site);
    const pages = publicPages(analysis);
    const hub = getDefaultEventHub();
    const state = hub.state(site.id, { contract: analysis.contract, query: lockQueryFromUrl(ctx.url) });
    const recovery = await pendingJournalWarning(site.id);
    return {
      ok: true,
      apiVersion: 1,
      site: { id: site.id, name: site.name },
      projectType: analysis.projectType,
      projectTypeLabel: analysis.projectTypeLabel,
      supportLevel: analysis.supportLevel,
      level: analysis.level,
      label: analysis.label,
      reason: analysis.reason,
      readOnly: analysis.readOnly,
      contract: analysis.contract,
      templateVersion: analysis.templateVersion,
      contractEligible: analysis.contractEligible,
      contractReasons: analysis.contractReasons,
      capabilities: analysis.capabilities,
      policy: publicPolicy(analysis.policy),
      pageCount: pages.length,
      pages,
      editableFiles: analysis.editableFiles,
      duplicateBlockIds: analysis.duplicateBlockIds,
      warnings: analysis.warnings,
      templates: [],
      templateLibraryAvailable: false,
      lock: state.lock,
      task: state.task,
      recovery,
    };
  });

  route('GET', '/api/page-editor/sites/:siteId/pages', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const analysis = analyzeSite(site);
    return {
      ok: true,
      siteId: site.id,
      projectType: analysis.projectType,
      projectTypeLabel: analysis.projectTypeLabel,
      supportLevel: analysis.supportLevel,
      level: analysis.level,
      label: analysis.label,
      reason: analysis.reason,
      readOnly: analysis.readOnly,
      contract: analysis.contract,
      templateVersion: analysis.templateVersion,
      contractEligible: analysis.contractEligible,
      contractReasons: analysis.contractReasons,
      capabilities: analysis.capabilities,
      policy: publicPolicy(analysis.policy),
      pages: publicPages(analysis),
      editableFiles: analysis.editableFiles,
      duplicateBlockIds: analysis.duplicateBlockIds,
      warnings: analysis.warnings,
      rescan: ctx.url.searchParams.get('rescan') === '1',
    };
  });

  route('GET', '/api/page-editor/sites/:siteId/state', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const analysis = analyzeSite(site);
    const hub = getDefaultEventHub();
    const query = lockQueryFromUrl(ctx.url);
    const sinceRaw = ctx.url.searchParams.get('since');
    const state = hub.state(site.id, {
      contract: analysis.contract,
      query,
      since: sinceRaw === null ? undefined : sinceRaw,
    });
    const task = siteJobInfo(site.id);
    return {
      ok: true,
      siteId: site.id,
      lock: state.lock,
      task: state.task,
      cursor: state.cursor,
      contract: state.contract,
      canWrite: Boolean(state.lock.active && state.lock.mine && !task.busy && !task.leaseLabel),
      time: state.time,
      ...(state.events ? { events: state.events } : {}),
    };
  });

  /* ---------------- 页面打开 / 文件读取 ---------------- */

  route('POST', '/api/page-editor/sites/:siteId/page/open', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['pageId']);
    const analysis = analyzeSite(site);
    const data = await openPageData({
      site,
      policy: analysis.policy,
      analysis,
      pageId: body.pageId,
    });
    const hub = getDefaultEventHub();
    const state = hub.state(site.id, { contract: analysis.contract, query: lockQueryFromUrl(ctx.url) });
    const recovery = await pendingJournalWarning(site.id);
    return {
      ok: true,
      siteId: site.id,
      supportLevel: analysis.supportLevel,
      contract: analysis.contract,
      capabilities: analysis.capabilities,
      ...data,
      lock: state.lock,
      task: state.task,
      draft: null,
      recovery,
    };
  });

  route('POST', '/api/page-editor/sites/:siteId/files/read', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL + 4 * 1024 * 1024, ['paths']);
    const analysis = analyzeSite(site);
    const result = await readFilesBatch({ site, policy: analysis.policy, paths: body.paths });
    return {
      ok: true,
      siteId: site.id,
      contract: analysis.contract,
      duplicateBlockIds: analysis.duplicateBlockIds,
      files: result.files,
      totalBytes: result.totalBytes,
    };
  });

  /* ---------------- 保存 ---------------- */

  route('POST', '/api/page-editor/sites/:siteId/save', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SAVE, [
      'requestId', 'lockId', 'files', 'mode', 'expected', 'note',
    ]);
    const analysis = analyzeSite(site);
    const result = await saveFilesTransaction(site, analysis.policy, body, { homeDir: HOME_DIR });
    if (!result.unchanged) {
      const watcher = getDefaultWatcherHub();
      for (const file of result.files || []) {
        if (file && file.exists && file.sha256) {
          watcher.notifySelfWrite(site.id, file.rel, file.sha256);
        }
      }
    }
    return result;
  });

  /* ---------------- 快照 / 回滚 ---------------- */

  route('GET', '/api/page-editor/sites/:siteId/snapshots', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const limitRaw = ctx.url.searchParams.get('limit');
    const before = ctx.url.searchParams.get('before');
    const data = await listSnapshots({
      siteId: site.id,
      homeDir: HOME_DIR,
      limit: limitRaw === null ? undefined : limitRaw,
      before: before === null ? undefined : before,
    });
    return { ok: true, siteId: site.id, ...data, retention: { ...DEFAULT_RETENTION } };
  });

  route('GET', '/api/page-editor/sites/:siteId/snapshots/:snapshotId', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const snapshot = await getSnapshot({ siteId: site.id, homeDir: HOME_DIR, snapshotId: ctx.params.snapshotId });
    return { ok: true, siteId: site.id, snapshot };
  });

  route('GET', '/api/page-editor/sites/:siteId/snapshots/:snapshotId/file', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const rel = ctx.url.searchParams.get('rel');
    const data = await readSnapshotFile({
      siteId: site.id,
      homeDir: HOME_DIR,
      snapshotId: ctx.params.snapshotId,
      rel: rel === null ? '' : rel,
    });
    return { ok: true, siteId: site.id, snapshotId: ctx.params.snapshotId, ...data };
  });

  route('POST', '/api/page-editor/sites/:siteId/snapshots/plan', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['snapshotId']);
    const analysis = analyzeSite(site);
    const plan = await planRollback({
      site,
      policy: analysis.policy,
      siteId: site.id,
      homeDir: HOME_DIR,
      snapshotId: body.snapshotId,
    });
    return { ok: true, siteId: site.id, ...plan };
  });

  route('POST', '/api/page-editor/sites/:siteId/snapshots/rollback', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SAVE, [
      'snapshotId', 'planId', 'requestId', 'lockId', 'expected',
    ]);
    const analysis = analyzeSite(site);
    const result = await rollbackSnapshot({
      site,
      policy: analysis.policy,
      siteId: site.id,
      homeDir: HOME_DIR,
      snapshotId: body.snapshotId,
      planId: body.planId,
      requestId: body.requestId,
      lockId: body.lockId,
      expected: body.expected,
    });
    if (!result.unchanged) {
      const watcher = getDefaultWatcherHub();
      for (const file of result.files || []) {
        if (file && file.exists && file.sha256) watcher.notifySelfWrite(site.id, file.rel, file.sha256);
        else if (file && file.exists === false) { /* 删除类变更由 watcher 作为 tree-changed 感知 */ }
      }
    }
    return result;
  });

  route('DELETE', '/api/page-editor/sites/:siteId/snapshots/:snapshotId', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const token = acquireSiteLease(site.id, '清理快照');
    try {
      const result = await deleteSnapshot({
        siteId: site.id,
        homeDir: HOME_DIR,
        snapshotId: ctx.params.snapshotId,
      });
      return { ok: true, siteId: site.id, ...result };
    } finally {
      releaseSiteLease(site.id, token);
    }
  });

  /* ---------------- 真实构建预览（Phase 3A：隔离工作区构建） ---------------- */

  route('POST', '/api/page-editor/sites/:siteId/preview-build', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SAVE, ['requestId', 'pageId', 'files', 'lockId']);
    return submitPreviewBuild({
      site,
      homeDir: HOME_DIR,
      registry: getDefaultPreviewRegistry(),
      request: body,
    });
  });

  route('POST', '/api/page-editor/sites/:siteId/preview-build/:jobId/cancel', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['lockId']);
    return cancelPreviewBuild({
      site,
      jobId: ctx.params.jobId,
      lockId: body.lockId,
    });
  });

  route('GET', '/api/page-editor/sites/:siteId/previews', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const registry = getDefaultPreviewRegistry();
    return {
      ok: true,
      siteId: site.id,
      previews: registry.list(site.id),
      retention: { maxPreviews: registry.maxPreviews },
    };
  });

  /* ---------------- 模板库与模板应用（Phase 4A） ---------------- */

  route('GET', '/api/page-editor/templates', async (ctx) => {
    const siteId = ctx.url.searchParams.get('siteId');
    let site = null;
    let analysis = null;
    if (siteId !== null && siteId !== '') {
      site = requireEditorSite(siteId);
      analysis = analyzeSite(site);
    }
    const templates = await listTemplates({ homeDir: HOME_DIR, site, analysis });
    return {
      ok: true,
      ...(site ? { siteId: site.id } : {}),
      templates,
      builtinCount: templates.filter((t) => t.builtin).length,
      notice: '模板仅支持 SiteForge v1 受限本地模板包（不含脚本/.astro/外链/站点资产写入）；内置模板只读，外部模板仅保存在本机数据目录。',
    };
  });

  route('POST', '/api/page-editor/templates/import', async (ctx) => {
    const body = await readJsonObjectDrain(ctx.req, BODY_LIMIT_IMPORT, ['kind', 'fileName', 'base64', 'files', 'dryRun', 'siteId', 'package']);
    // 兼容两种请求形态：扁平 {kind, fileName, base64|files, dryRun} 与文档形态 {package:{kind,...}, siteId?, dryRun?}
    let source = body;
    if (body.package !== undefined) {
      const pkg = body.package;
      if (!isPlainObject(pkg)) throw new HttpError(400, 'package 必须为对象', 'INVALID_BODY');
      for (const key of Object.keys(pkg)) {
        if (!['kind', 'fileName', 'base64', 'files', 'dryRun'].includes(key)) {
          throw new HttpError(400, `package 包含未知字段：${key}`, 'UNKNOWN_FIELD');
        }
      }
      if (body.kind !== undefined || body.base64 !== undefined || body.files !== undefined) {
        throw new HttpError(400, '不能同时提供 package 与顶层导入字段', 'INVALID_IMPORT_BODY');
      }
      source = {
        kind: pkg.kind,
        fileName: pkg.fileName ?? body.fileName,
        base64: pkg.base64,
        files: pkg.files,
        dryRun: pkg.dryRun ?? body.dryRun,
      };
    }
    if (body.siteId !== undefined && body.siteId !== '') requireEditorSite(body.siteId);
    if (source.dryRun !== undefined && typeof source.dryRun !== 'boolean') {
      throw new HttpError(400, 'dryRun 必须为布尔值', 'INVALID_DRYRUN');
    }
    if (source.fileName !== undefined && (typeof source.fileName !== 'string' || source.fileName.length > 255)) {
      throw new HttpError(400, 'fileName 必须为不超过 255 字符的字符串', 'INVALID_FILE_NAME');
    }
    const dryRun = source.dryRun === true;
    let entries;
    if (source.kind === 'zip') {
      if (source.files !== undefined) throw new HttpError(400, 'kind=zip 时不能同时提供 files', 'INVALID_IMPORT_BODY');
      if (typeof source.base64 !== 'string' || !source.base64.trim()) {
        throw new HttpError(400, 'kind=zip 时必须提供 base64 字段', 'MISSING_BASE64');
      }
      try {
        const buffer = decodeBase64Strict(source.base64, 'base64');
        if (buffer.length > ZIP_LIMITS.maxArchiveBytes) {
          throw new ZipReadError(`模板包原始大小超过 10MB 上限（当前 ${buffer.length} 字节）`);
        }
        entries = readZip(buffer);
      } catch (e) {
        if (e instanceof ZipReadError) {
          throw new HttpError(422, `模板包校验失败：${e.message}`, 'TEMPLATE_INVALID', { errors: [e.message] });
        }
        throw e;
      }
    } else if (source.kind === 'files' || source.kind === 'folder') {
      if (source.base64 !== undefined) throw new HttpError(400, 'kind=files 时不能同时提供 base64', 'INVALID_IMPORT_BODY');
      try {
        entries = readPackageFromFiles(source.files);
      } catch (e) {
        if (e instanceof ZipReadError) {
          throw new HttpError(422, `模板包校验失败：${e.message}`, 'TEMPLATE_INVALID', { errors: [e.message] });
        }
        throw e;
      }
    } else {
      throw new HttpError(400, 'kind 必须为 zip 或 files', 'INVALID_KIND');
    }
    const result = await importTemplate({
      homeDir: HOME_DIR,
      entries,
      dryRun,
      sourceFileName: typeof source.fileName === 'string' ? source.fileName : '',
    });
    return result;
  });

  route('POST', '/api/page-editor/templates/plan', async (ctx) => {
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['siteId', 'templateId', 'version', 'scope', 'pageId', 'lockId']);
    const site = requireEditorSite(body.siteId);
    const result = await planTemplate({ site, homeDir: HOME_DIR, request: { ...body, siteId: site.id } });
    return { ok: true, ...result };
  });

  route('POST', '/api/page-editor/templates/apply', async (ctx) => {
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['siteId', 'planId', 'requestId', 'lockId', 'expected']);
    const site = requireEditorSite(body.siteId);
    const result = await applyTemplate({ site, homeDir: HOME_DIR, request: { ...body, siteId: site.id } });
    const watcher = getDefaultWatcherHub();
    for (const file of result.files || []) {
      if (file && file.exists && file.sha256) watcher.notifySelfWrite(site.id, file.rel, file.sha256);
    }
    return result;
  });

  route('GET', '/api/page-editor/templates/:templateId/:version/detail', async (ctx) => {
    const siteId = ctx.url.searchParams.get('siteId');
    let site = null;
    let analysis = null;
    if (siteId !== null && siteId !== '') {
      site = requireEditorSite(siteId);
      analysis = analyzeSite(site);
    }
    const template = await getTemplateDetail({
      homeDir: HOME_DIR, id: ctx.params.templateId, version: ctx.params.version, site, analysis,
    });
    // 同时提供 template 包裹与顶层字段，兼容详情消费者
    return { ok: true, ...(site ? { siteId: site.id } : {}), ...template, template };
  });

  route('GET', '/api/page-editor/templates/:templateId/:version/asset', async (ctx) => {
    const relPath = ctx.url.searchParams.get('path') || '';
    const asset = await getTemplateAsset({
      homeDir: HOME_DIR, id: ctx.params.templateId, version: ctx.params.version, path: relPath,
    });
    const res = ctx.res;
    res.writeHead(200, baseHeaders({
      'Content-Type': asset.contentType,
      'Content-Length': String(asset.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }));
    res.end(asset.buffer);
    return { handled: true };
  });

  route('DELETE', '/api/page-editor/templates/:templateId/:version', async (ctx) => {
    const result = await deleteTemplate({
      homeDir: HOME_DIR, id: ctx.params.templateId, version: ctx.params.version,
    });
    return result;
  });

  /* ---------------- 编辑锁 ---------------- */

  route('POST', '/api/page-editor/sites/:siteId/lock', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const body = await readJsonObject(ctx.req, BODY_LIMIT_SMALL, ['op', 'clientId', 'lockId', 'tabId', 'holderLabel']);
    const op = String(body.op || '');
    if (!['acquire', 'heartbeat', 'release', 'takeover'].includes(op)) {
      throw new HttpError(400, 'op 必须为 acquire / heartbeat / release / takeover', 'INVALID_LOCK_OP');
    }
    const manager = getLockManager();
    let result;
    if (op === 'acquire') {
      result = manager.acquire(site.id, { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel });
    } else if (op === 'heartbeat') {
      result = manager.heartbeat(site.id, { clientId: body.clientId, tabId: body.tabId, lockId: body.lockId });
    } else if (op === 'release') {
      result = manager.release(site.id, { clientId: body.clientId, tabId: body.tabId, lockId: body.lockId });
    } else {
      result = manager.takeover(site.id, { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel });
    }
    return { ok: true, siteId: site.id, ...result };
  });

  /* ---------------- 事件流 / 轮询兜底 ---------------- */

  route('GET', '/api/page-editor/sites/:siteId/events', async (ctx) => {
    const site = requireEditorSite(ctx.params.siteId);
    const analysis = analyzeSite(site);
    const hub = getDefaultEventHub();
    const query = lockQueryFromUrl(ctx.url);
    const poll = ctx.url.searchParams.get('poll') === '1';
    const sinceRaw = ctx.url.searchParams.get('since');
    if (poll) {
      const state = hub.state(site.id, {
        contract: analysis.contract,
        query,
        since: sinceRaw === null ? undefined : sinceRaw,
      });
      return {
        ok: true,
        siteId: site.id,
        poll: true,
        lock: state.lock,
        task: state.task,
        cursor: state.cursor,
        contract: state.contract,
        time: state.time,
        ...(state.events ? { events: state.events } : {}),
      };
    }
    const res = ctx.res;
    res.writeHead(200, baseHeaders({
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    }));
    let unsubscribe = null;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      const fn = unsubscribe;
      unsubscribe = null;
      if (fn) { try { fn(); } catch { /* ignore */ } }
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    ctx.req.on('close', cleanup);
    const write = (event) => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      try { res.write(encodeEvent(event)); } catch { cleanup(); }
    };
    unsubscribe = hub.subscribeStream({
      siteId: site.id,
      siteRoot: site.path,
      policy: analysis.policy,
      write,
      contract: () => analysis.contract,
      lockQuery: query,
    });
    if (sinceRaw !== null && sinceRaw !== '') {
      const state = hub.state(site.id, { contract: analysis.contract, query, since: sinceRaw });
      for (const event of state.events || []) write(event);
    }
    return { handled: true };
  });
}

/** 启动时恢复各站点未完成写事务（由 server.mjs 在 initStore 后调用一次） */
export async function recoverPageEditorJournals(sites) {
  return recoverJournals(sites || [], { homeDir: HOME_DIR });
}
