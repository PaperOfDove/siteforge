#!/usr/bin/env node
/**
 * SiteForge · 织站工坊 —— 本地服务
 * 零第三方依赖，仅监听 127.0.0.1；负责站点内容管理、构建、部署与 GitHub 集成。
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  PORT, HOST, PUBLIC_DIR, HOME_DIR, LOGS_DIR, DOCS_DIR, ROOT_DIR, KEYS_DIR, ensureRuntimeDirs,
} from './src/paths.mjs';
import {
  readJsonBody, sendJson, sendText, mimeFor, HttpError, openExternal, openPath,
  slugify, safeJoin, parseRepoRef, isGithubRepoName, isoNow, formatBytes, toPosix,
} from './src/util.mjs';
import {
  initStore, getConfig, getSecrets, updateConfig, updateSecrets, publicServer, publicGithub,
  findSite, activeSite, requireSite, findServer, requireServer, serverPrivateKey,
  setServerKey, removeServerKey, saveGithubProfile, clearGithub, addHistory,
} from './src/store.mjs';
import {
  publicTemplates, templateById,
} from './src/templates.mjs';
import {
  createSiteFromTemplate, createSiteRecord, detectProject, inspectSite, listPosts, readPost,
  savePost, deletePost, listMedia, saveMedia, deleteMedia, readBrand, writeBrand,
  patchSiteDeployConfig, outDirFiles, findOutDir, publicRootOf,
} from './src/projects.mjs';
import { renderMarkdown } from './src/markdown.mjs';
import { runBuild, buildZipBuffer } from './src/build.mjs';
import { startJob, getJob, listJobs } from './src/jobs.mjs';
import { jobInfo, jobStep, jobOk, jobWarn, jobError } from './src/jobs.mjs';
import {
  deployLocalToServers, deployToGithubPages, deployViaActions, runServerTest,
  runServerBackups, runRollback, createGithubClient, recordJobFailure,
} from './src/deploy.mjs';
import { GitHubClient, startDeviceFlow, pollDeviceFlow, GithubError } from './src/github.mjs';
import { checkRemotePath, normalizeRemotePath } from './src/ssh.mjs';
import { diagnostics, toolAvailability, defaultSiteBaseDir } from './src/env.mjs';
import { logLine, info as logInfo, warn as logWarn, error as logError } from './src/logger.mjs';
import {
  PREVIEW_SANDBOX_CSP, ASSET_SANDBOX_CSP, CANVAS_SHELL_CSP,
  needsSandbox, isBlockedRelPath, rewritePreviewHtml, rewritePreviewCss,
} from './src/page-editor/preview-policy.mjs';
import { registerPageEditor, recoverPageEditorJournals } from './src/page-editor/routes.mjs';
import {
  getDefaultPreviewRegistry, handlePreviewRequest, cleanupPreviewDataOnStartup,
} from './src/page-editor/preview/registry.mjs';

const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '1.0.0';
  } catch { return '1.0.0'; }
})();

const SESSION_TOKEN = crypto.randomBytes(24).toString('hex');

const STARTED_AT = isoNow();
let actualPort = PORT;
let allowedHosts = new Set();
let allowedOrigins = new Set();
const deviceFlows = new Map();
let repoCache = { at: 0, token: '', data: [] };

ensureRuntimeDirs();

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const rx = new RegExp(`^${pattern.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_m, key) => {
    keys.push(key);
    return '([^/]+)';
  })}$`);
  routes.push({ method, rx, keys, handler });
}

function publicSettings() {
  const settings = getConfig().settings || {};
  return {
    theme: settings.theme || 'auto',
    githubApiBase: settings.githubApiBase || 'https://api.github.com',
    githubIp: settings.githubIp || '',
    githubWebIp: settings.githubWebIp || '',
    defaultDeployMode: settings.defaultDeployMode || 'local',
  };
}

async function inspectSafe(site) {
  try {
    return await inspectSite(site);
  } catch (e) {
    return {
      id: site.id,
      name: site.name,
      path: site.path,
      error: e.message,
      stats: { posts: 0, media: 0, outFiles: 0, outSize: 0, outExists: false },
      project: { type: 'unknown', typeLabel: '无法读取' },
      repo: site.repo || {},
    };
  }
}

async function bootstrap() {
  const config = getConfig();
  const sites = [];
  for (const site of config.sites) sites.push(await inspectSafe(site));
  const activeRecord = config.activeSiteId ? findSite(config.activeSiteId) : null;
  const current = activeRecord ? await inspectSafe(activeRecord) : null;
  return {
    app: {
      name: 'SiteForge',
      version: VERSION,
      port: actualPort,
      platform: process.platform,
      startedAt: STARTED_AT,
      dataDir: HOME_DIR,
      logsDir: LOGS_DIR,
      homeDir: os.homedir(),
      defaultSiteBaseDir: defaultSiteBaseDir(),
      node: process.version,
    },
    sites,
    site: current,
    servers: config.servers.map(publicServer),
    github: publicGithub(),
    settings: publicSettings(),
    templates: publicTemplates(),
    jobs: listJobs(8),
    history: (config.history || []).slice(0, 16),
    diagnostics: diagnostics(),
  };
}

function requireGithub() {
  if (!getSecrets().githubToken) {
    throw new HttpError(401, '需要先连接 GitHub 账号', 'GITHUB_REQUIRED');
  }
}

function expandHome(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2));
  return path.resolve(raw);
}

function normalizeHost(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/[\s]/.test(raw)) throw new HttpError(400, '服务器地址不能包含空格');
  return raw.replace(/^(ssh|https?):\/\//i, '').replace(/\/.*$/, '');
}

function validateRepo(repoInput) {
  const parsed = parseRepoRef(`${repoInput?.owner || ''}/${repoInput?.name || ''}`.replace(/^\/+|\/+$/g, ''));
  const owner = String(repoInput?.owner || '').trim();
  const name = String(repoInput?.name || '').trim();
  if ((owner && !isGithubRepoName(owner)) || (name && !isGithubRepoName(name))) {
    throw new HttpError(400, '仓库 owner / name 格式不合法');
  }
  const branch = String(repoInput?.branch || 'main').trim();
  const pagesBranch = String(repoInput?.pagesBranch || 'gh-pages').trim();
  if (!/^[A-Za-z0-9._\/-]{1,120}$/.test(branch) || !/^[A-Za-z0-9._\/-]{1,120}$/.test(pagesBranch)) {
    throw new HttpError(400, '分支名格式不合法');
  }
  const customDomain = String(repoInput?.customDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (customDomain && !/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(customDomain)) {
    throw new HttpError(400, '自定义域名格式不合法');
  }
  return {
    owner: owner || (parsed ? parsed.owner : ''),
    name: name || (parsed ? parsed.repo : ''),
    branch,
    pagesBranch,
    customDomain,
  };
}

/* ------------------------------------------------------------------ */
/* API：站点                                                            */
/* ------------------------------------------------------------------ */

route('GET', '/api/health', async () => ({ ok: true, app: 'siteforge', version: VERSION }));
route('GET', '/api/bootstrap', bootstrap);
route('GET', '/api/templates', async () => ({ templates: publicTemplates() }));
route('GET', '/api/diagnostics', async () => diagnostics());

route('POST', '/api/sites/create', async (ctx) => {
  const body = await readJsonBody(ctx.req, 2 * 1024 * 1024);
  const name = String(body.name || '').trim() || '我的站点';
  const templateId = String(body.templateId || 'astro-journal');
  const directory = body.directory
    ? expandHome(body.directory)
    : path.join(defaultSiteBaseDir(), slugify(name, 'site'));
  if (!path.isAbsolute(directory)) throw new HttpError(400, '请填写完整的站点目录');
  const record = await createSiteFromTemplate({
    templateId,
    dir: directory,
    name,
    title: String(body.title || name).trim(),
    description: String(body.description || '记录想法、作品与日常。').trim(),
    author: String(body.author || '站长').trim(),
  });
  await updateConfig((cfg) => {
    cfg.sites.push(record);
    cfg.activeSiteId = record.id;
  });
  logInfo(`创建站点：${record.name} → ${record.path}`);
  return { ok: true, site: await inspectSite(record), sites: await Promise.all(getConfig().sites.map(inspectSafe)) };
});

route('POST', '/api/sites/open', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const dir = expandHome(body.path);
  if (!dir) throw new HttpError(400, '请填写站点目录');
  let stat;
  try { stat = await fsp.stat(dir); } catch { throw new HttpError(404, '目录不存在：' + dir); }
  if (!stat.isDirectory()) throw new HttpError(400, '请选择一个目录');
  const real = await fsp.realpath(dir);
  const existing = getConfig().sites.find((s) => path.resolve(s.path).toLowerCase() === real.toLowerCase());
  if (existing) {
    await updateConfig((cfg) => { cfg.activeSiteId = existing.id; });
    return { ok: true, site: await inspectSite(existing), activated: true };
  }
  const detection = detectProject(real);
  const record = createSiteRecord({
    name: String(body.name || '').trim() || path.basename(real),
    dir: real,
    detection,
  });
  if (detection.brandFile) record.brandFile = detection.brandFile;
  await updateConfig((cfg) => {
    cfg.sites.push(record);
    cfg.activeSiteId = record.id;
  });
  logInfo(`导入站点：${record.name} → ${record.path}`);
  return { ok: true, site: await inspectSite(record) };
});

route('POST', '/api/sites/activate', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.id);
  await updateConfig((cfg) => { cfg.activeSiteId = site.id; });
  return { ok: true, site: await inspectSite(site) };
});

route('PATCH', '/api/site', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.id);
  const nextRepo = body.repo !== undefined ? validateRepo(body.repo) : null;
  for (const key of ['contentDir', 'mediaDir', 'outDir']) {
    if (body[key] === undefined) continue;
    const value = String(body[key]).trim();
    if (value) {
      try { safeJoin(site.path, value); } catch { throw new HttpError(400, `${key} 必须是站点目录内的相对路径`); }
    }
  }
  await updateConfig((cfg) => {
    const record = cfg.sites.find((s) => s.id === site.id);
    if (!record) throw new HttpError(404, '站点不存在');
    if (body.name !== undefined) record.name = String(body.name).trim() || record.name;
    for (const key of ['contentDir', 'mediaDir', 'outDir', 'buildCmd', 'packageManager']) {
      if (body[key] !== undefined) {
        const value = String(body[key]).trim();
        if (value.includes('\u0000')) throw new HttpError(400, '字段包含非法字符');
        record[key] = value;
      }
    }
    if (nextRepo) record.repo = nextRepo;
  });
  const refreshed = requireSite(site.id);
  return { ok: true, site: await inspectSite(refreshed) };
});

route('DELETE', '/api/site', async (ctx) => {
  const id = ctx.url.searchParams.get('id');
  const site = requireSite(id);
  await updateConfig((cfg) => {
    cfg.sites = cfg.sites.filter((s) => s.id !== site.id);
    if (cfg.activeSiteId === site.id) cfg.activeSiteId = cfg.sites[0]?.id || null;
  });
  logInfo(`移除站点（未删除文件）：${site.path}`);
  return { ok: true, sites: await Promise.all(getConfig().sites.map(inspectSafe)) };
});

route('GET', '/api/site/brand', async () => {
  const site = requireSite();
  const brand = readBrand(site);
  return brand ? { ok: true, path: brand.relPath, data: brand.data } : { ok: false, data: null };
});

route('POST', '/api/site/brand', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const result = await writeBrand(site, body.data || {});
  return { ok: true, ...result };
});

route('POST', '/api/site/deploy-config', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const result = await patchSiteDeployConfig(site, body);
  return { ok: true, ...result };
});

route('POST', '/api/site/open-folder', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const target = body.target === 'dist' ? (await findOutDir(site)).abs : site.path;
  if (!fs.existsSync(target)) throw new HttpError(404, '目录不存在：' + target);
  openPath(target);
  return { ok: true, path: target };
});

/* ------------------------------------------------------------------ */
/* API：内容                                                            */
/* ------------------------------------------------------------------ */

route('GET', '/api/posts', async () => {
  const site = requireSite();
  const result = await listPosts(site);
  return { ok: true, ...result };
});

route('GET', '/api/posts/post', async (ctx) => {
  const site = requireSite();
  const slug = ctx.url.searchParams.get('slug') || '';
  return { ok: true, ...(await readPost(site, slug)) };
});

route('POST', '/api/posts/save', async (ctx) => {
  const body = await readJsonBody(ctx.req, 8 * 1024 * 1024);
  const site = requireSite(body.siteId);
  if (body.body && String(body.body).length > 4 * 1024 * 1024) throw new HttpError(413, '文章内容过大（上限 4MB）');
  const result = await savePost(site, body);
  return { ok: true, ...result };
});

route('POST', '/api/posts/delete', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  await deletePost(site, body.slug);
  return { ok: true };
});

route('GET', '/api/media', async () => {
  const site = requireSite();
  return { ok: true, ...(await listMedia(site)) };
});

route('POST', '/api/media/upload', async (ctx) => {
  const body = await readJsonBody(ctx.req, 40 * 1024 * 1024);
  const site = requireSite(body.siteId);
  const item = await saveMedia(site, { name: body.name, dataUrl: body.dataUrl });
  return { ok: true, item };
});

route('POST', '/api/media/delete', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  await deleteMedia(site, body.path);
  return { ok: true };
});

route('POST', '/api/preview', async (ctx) => {
  const body = await readJsonBody(ctx.req, 8 * 1024 * 1024);
  if (typeof body.markdown !== 'string') throw new HttpError(400, '缺少 markdown 内容');
  const site = activeSite();
  const html = renderMarkdown(body.markdown, {
    rewriteImage: site
      ? (src) => (src.startsWith('/') && !src.startsWith('//') ? `/site-assets/${site.id}${src}` : src)
      : null,
  });
  return { ok: true, html };
});

/* ------------------------------------------------------------------ */
/* API：构建与任务                                                      */
/* ------------------------------------------------------------------ */

route('POST', '/api/build', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const job = startJob({ type: 'build', title: `构建 ${site.name}`, meta: { siteId: site.id } }, async (j) => {
    const result = await runBuild(site, j, { install: true });
    await updateConfig((cfg) => {
      const record = cfg.sites.find((item) => item.id === site.id);
      if (record) record.lastBuildAt = new Date().toISOString();
    });
    return result;
  });
  jobInfo(job, `任务已创建，站点：${site.path}`);
  return { ok: true, jobId: job.id };
});

route('POST', '/api/export/zip', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const zip = await buildZipBuffer(site);
  try { logInfo(`导出构建包：${site.name} ${formatBytes(zip.size)}`); } catch { /* ignore */ }
  ctx.res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zip.filename)}`,
    'Content-Length': zip.buffer.length,
    'Cache-Control': 'no-store',
  });
  ctx.res.end(zip.buffer);
  return { handled: true };
});

route('GET', '/api/jobs', async () => ({ ok: true, jobs: listJobs(20) }));
route('GET', '/api/jobs/:id', async (ctx) => {
  const since = Number(ctx.url.searchParams.get('since') || 0);
  const job = getJob(ctx.params.id, since);
  if (!job) throw new HttpError(404, '任务不存在或已过期');
  return { ok: true, job };
});

/* ------------------------------------------------------------------ */
/* API：服务器                                                          */
/* ------------------------------------------------------------------ */

function serverPayload(body, existing = null) {
  const host = normalizeHost(body.host ?? existing?.host);
  if (!host) throw new HttpError(400, '请填写服务器地址');
  const user = String(body.user ?? existing?.user ?? '').trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(user)) throw new HttpError(400, 'SSH 用户名格式不合法');
  const port = Number(body.port ?? existing?.port ?? 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'SSH 端口需在 1-65535 之间');
  const rawRemotePath = String(body.remotePath ?? existing?.remotePath ?? '').trim();
  const remotePathError = checkRemotePath(rawRemotePath);
  if (remotePathError) throw new HttpError(400, remotePathError);
  const remotePath = normalizeRemotePath(rawRemotePath);
  if (/[\r\n]/.test(remotePath)) throw new HttpError(400, '站点根目录不能包含换行');
  const authType = ['keyFile', 'keyText', 'agent'].includes(body.authType)
    ? body.authType
    : (existing?.authType || 'keyFile');
  let keyPath = String(body.keyPath ?? existing?.keyPath ?? '').trim();
  if (keyPath) keyPath = expandHome(keyPath);
  let url = String(body.url ?? existing?.url ?? '').trim();
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (url) {
    try { new URL(url); } catch { throw new HttpError(400, '站点地址格式不合法'); }
  }
  const deployMode = ['rsync', 'copy'].includes(body.deployMode) ? body.deployMode : (existing?.deployMode || 'rsync');
  const backupKeep = Math.min(20, Math.max(1, Number(body.backupKeep ?? existing?.backupKeep ?? 5) || 5));
  const name = String(body.name ?? existing?.name ?? host).trim() || host;
  const postCommand = String(body.postCommand ?? existing?.postCommand ?? '');
  if (postCommand.length > 2000) throw new HttpError(400, '后置命令过长');
  const rawFingerprint = String(body.hostFingerprint ?? existing?.hostFingerprint ?? '').trim();
  const fingerprintMatch = rawFingerprint.match(/SHA256:[A-Za-z0-9+/=]+/);
  const hostFingerprint = fingerprintMatch ? fingerprintMatch[0] : rawFingerprint;
  if (hostFingerprint && !/^SHA256:[A-Za-z0-9+/=]{10,}$/.test(hostFingerprint)) {
    throw new HttpError(400, '主机指纹格式不合法（应为 ssh-keygen -lf 输出的 SHA256:… 单行文本）');
  }
  return {
    name,
    host,
    port,
    user,
    authType,
    keyPath,
    remotePath,
    hostFingerprint,
    url,
    deployMode,
    postCommand,
    backupKeep,
    enabled: body.enabled === undefined ? (existing?.enabled !== false) : Boolean(body.enabled),
    note: String(body.note ?? existing?.note ?? '').slice(0, 500),
  };
}

route('GET', '/api/servers', async () => ({ ok: true, servers: getConfig().servers.map(publicServer) }));

route('POST', '/api/servers', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const payload = serverPayload(body);
  const record = { id: `srv_${crypto.randomBytes(6).toString('hex')}`, createdAt: isoNow(), ...payload };
  if (body.keyText) {
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(String(body.keyText))) {
      throw new HttpError(400, '私钥格式不正确（需包含 BEGIN PRIVATE KEY 行）');
    }
    await setServerKey(record.id, body.keyText);
  }
  await updateConfig((cfg) => { cfg.servers.push(record); });
  logInfo(`添加服务器：${record.name} ${record.user}@${record.host}:${record.port}`);
  return { ok: true, server: publicServer(record) };
});

route('PATCH', '/api/servers/:id', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const existing = requireServer(ctx.params.id);
  const payload = serverPayload(body, existing);
  if (body.clearKey) await removeServerKey(existing.id);
  if (body.keyText) {
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(String(body.keyText))) {
      throw new HttpError(400, '私钥格式不正确（需包含 BEGIN PRIVATE KEY 行）');
    }
    await setServerKey(existing.id, body.keyText);
  }
  await updateConfig((cfg) => {
    const record = cfg.servers.find((s) => s.id === existing.id);
    Object.assign(record, payload);
  });
  return { ok: true, server: publicServer(requireServer(existing.id)) };
});

route('DELETE', '/api/servers/:id', async (ctx) => {
  const server = requireServer(ctx.params.id);
  await removeServerKey(server.id);
  await updateConfig((cfg) => { cfg.servers = cfg.servers.filter((s) => s.id !== server.id); });
  logInfo(`删除服务器：${server.name}`);
  return { ok: true };
});

route('POST', '/api/servers/:id/test', async (ctx) => {
  requireServer(ctx.params.id);
  const result = await runServerTest(ctx.params.id);
  return { ok: Boolean(result.ok), result };
});

route('GET', '/api/servers/:id/backups', async (ctx) => {
  requireServer(ctx.params.id);
  const siteId = ctx.url.searchParams.get('siteId') || undefined;
  const backups = await runServerBackups(ctx.params.id, siteId);
  return { ok: true, backups };
});

route('POST', '/api/servers/:id/rollback', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const server = requireServer(ctx.params.id);
  const job = startJob({
    type: 'rollback',
    title: `回滚 ${server.name} → ${site.name}`,
    meta: { siteId: site.id, serverId: server.id },
    onError: recordJobFailure,
  }, (j) => runRollback(j, { serverId: server.id, siteId: site.id, backup: body.backup }));
  return { ok: true, jobId: job.id };
});

/* ------------------------------------------------------------------ */
/* API：部署                                                            */
/* ------------------------------------------------------------------ */

route('POST', '/api/deploy/local', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const serverIds = Array.isArray(body.serverIds) ? body.serverIds.filter(Boolean) : [];
  if (!serverIds.length) throw new HttpError(400, '请至少选择一台服务器');
  for (const id of serverIds) requireServer(id);
  const job = startJob({
    type: 'deploy-local',
    title: `部署 ${site.name} → ${serverIds.length} 台服务器`,
    meta: { siteId: site.id, serverIds, mode: 'local-ssh' },
    onError: recordJobFailure,
  }, (j) => deployLocalToServers(j, { siteId: site.id, serverIds, build: body.build !== false }));
  return { ok: true, jobId: job.id };
});

route('POST', '/api/deploy/pages', async (ctx) => {
  requireGithub();
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const job = startJob({
    type: 'deploy-pages',
    title: `发布 ${site.name} → GitHub Pages`,
    meta: { siteId: site.id, mode: 'pages' },
    onError: recordJobFailure,
  }, (j) => deployToGithubPages(j, {
    siteId: site.id,
    repoName: body.repoName,
    privateRepo: Boolean(body.privateRepo),
    customDomain: body.customDomain || '',
    adaptConfig: body.adaptConfig !== false,
  }));
  return { ok: true, jobId: job.id };
});

route('POST', '/api/deploy/actions', async (ctx) => {
  requireGithub();
  const body = await readJsonBody(ctx.req);
  const site = requireSite(body.siteId);
  const serverIds = Array.isArray(body.serverIds) ? body.serverIds.filter(Boolean) : [];
  if (!serverIds.length) throw new HttpError(400, '请至少选择一台服务器');
  for (const id of serverIds) requireServer(id);
  const job = startJob({
    type: 'deploy-actions',
    title: `Actions 部署 ${site.name} → ${serverIds.length} 台服务器`,
    meta: { siteId: site.id, serverIds, mode: 'actions' },
    onError: recordJobFailure,
  }, (j) => deployViaActions(j, {
    siteId: site.id,
    repoName: body.repoName,
    serverIds,
    // 未显式传值时交给 deployViaActions 的默认值（私有），避免调用方漏传就变成公开仓库
    privateRepo: body.privateRepo === undefined ? undefined : Boolean(body.privateRepo),
    syncSource: body.syncSource === 'workflow-only' ? 'workflow-only' : 'full',
    dispatch: body.dispatch !== false,
  }));
  return { ok: true, jobId: job.id };
});

/* ------------------------------------------------------------------ */
/* API：GitHub                                                          */
/* ------------------------------------------------------------------ */

route('POST', '/api/github/client-id', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const clientId = String(body.clientId || '').trim();
  if (clientId.length > 200) throw new HttpError(400, 'Client ID 过长');
  await updateConfig((cfg) => { cfg.github.clientId = clientId; });
  return { ok: true, clientId };
});

route('POST', '/api/github/device/start', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const config = getConfig();
  const clientId = String(body.clientId || config.github.clientId || '').trim();
  if (!clientId) throw new HttpError(400, '请先填写 GitHub OAuth App 的 Client ID，或改用令牌登录');
  if (body.clientId && body.clientId !== config.github.clientId) {
    await updateConfig((cfg) => { cfg.github.clientId = clientId; });
  }
  const settings = config.settings || {};
  const flow = await startDeviceFlow({
    clientId,
    webBase: 'https://github.com',
    webIp: settings.githubWebIp || '',
  });
  const flowId = crypto.randomBytes(12).toString('hex');
  deviceFlows.set(flowId, {
    deviceCode: flow.deviceCode,
    clientId,
    expiresAt: Date.now() + (flow.expiresIn || 900) * 1000,
    interval: flow.interval || 5,
    lastPoll: 0,
  });
  return {
    ok: true,
    flowId,
    userCode: flow.userCode,
    verificationUri: flow.verificationUri,
    expiresIn: flow.expiresIn,
    interval: flow.interval,
  };
});

route('POST', '/api/github/device/poll', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const flow = deviceFlows.get(body.flowId);
  if (!flow) throw new HttpError(400, '登录流程已失效，请重新开始');
  // 按 RFC 8628 的 interval 节流：既不替用户狂刷 GitHub，也避免本地接口被循环调用
  const minInterval = Math.max(1, Number(flow.interval) || 5) * 1000;
  if (flow.lastPoll && Date.now() - flow.lastPoll < minInterval) return { ok: true, status: 'pending' };
  flow.lastPoll = Date.now();
  if (Date.now() > flow.expiresAt) {
    deviceFlows.delete(body.flowId);
    return { ok: true, status: 'expired' };
  }
  const settings = getConfig().settings || {};
  const result = await pollDeviceFlow({
    clientId: flow.clientId,
    deviceCode: flow.deviceCode,
    webIp: settings.githubWebIp || '',
  });
  if (result.error === 'authorization_pending') return { ok: true, status: 'pending' };
  if (result.error === 'slow_down') return { ok: true, status: 'slow_down' };
  if (result.error === 'expired_token') { deviceFlows.delete(body.flowId); return { ok: true, status: 'expired' }; }
  if (result.error === 'access_denied') { deviceFlows.delete(body.flowId); return { ok: true, status: 'denied' }; }
  if (result.error) throw new HttpError(400, result.errorDescription || result.error);
  if (!result.token) throw new HttpError(400, 'GitHub 未返回访问令牌');

  const client = new GitHubClient(result.token, {
    apiBase: settings.githubApiBase || 'https://api.github.com',
    apiIp: settings.githubIp || '',
  });
  const user = await client.getUser();
  await updateSecrets((s) => { s.githubToken = result.token; });
  await saveGithubProfile({
    login: user.login,
    name: user.name || '',
    avatar: user.avatar_url || '',
    scopes: user.scopes || result.scope || '',
  });
  deviceFlows.delete(body.flowId);
  logInfo(`GitHub 登录成功：${user.login}`);
  return { ok: true, status: 'authorized', github: publicGithub() };
});

route('POST', '/api/github/token', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const token = String(body.token || '').trim();
  if (!token) throw new HttpError(400, '请填写 GitHub Token');
  const settings = getConfig().settings || {};
  const client = new GitHubClient(token, {
    apiBase: settings.githubApiBase || 'https://api.github.com',
    apiIp: settings.githubIp || '',
  });
  let user;
  try {
    user = await client.getUser();
  } catch (e) {
    if (e instanceof GithubError && (e.status === 401 || e.status === 403)) {
      throw new HttpError(401, 'Token 无效或已过期', 'GITHUB_TOKEN_INVALID');
    }
    throw e;
  }
  await updateSecrets((s) => { s.githubToken = token; });
  await saveGithubProfile({
    login: user.login,
    name: user.name || '',
    avatar: user.avatar_url || '',
    scopes: user.scopes || '',
  });
  logInfo(`GitHub 登录成功（Token）：${user.login}`);
  return { ok: true, github: publicGithub() };
});

route('POST', '/api/github/logout', async () => {
  await clearGithub();
  logInfo('已断开 GitHub 账号');
  return { ok: true, github: publicGithub() };
});

route('GET', '/api/github/me', async () => {
  requireGithub();
  const client = createGithubClient();
  const user = await client.getUser();
  await saveGithubProfile({
    login: user.login,
    name: user.name || '',
    avatar: user.avatar_url || '',
    scopes: user.scopes || '',
  });
  return { ok: true, github: publicGithub() };
});

route('GET', '/api/github/repos', async (ctx) => {
  requireGithub();
  const token = getSecrets().githubToken;
  const query = String(ctx.url.searchParams.get('q') || '').toLowerCase();
  if (!query && repoCache.data.length && Date.now() - repoCache.at < 120000 && repoCache.token === token) {
    return { ok: true, repos: repoCache.data };
  }
  const client = createGithubClient();
  const repos = await client.listRepos();
  repoCache = { at: Date.now(), token, data: repos };
  return { ok: true, repos: query ? repos.filter((r) => r.fullName.toLowerCase().includes(query)) : repos };
});

/* ------------------------------------------------------------------ */
/* API：设置与系统                                                      */
/* ------------------------------------------------------------------ */

route('PATCH', '/api/settings', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const next = {};
  if (['auto', 'light', 'dark'].includes(body.theme)) next.theme = body.theme;
  if (body.githubApiBase !== undefined) {
    const raw = String(body.githubApiBase).trim().replace(/\/+$/, '');
    // Token 会以 Bearer 方式发给该地址，因此只允许 https，避免明文外泄
    if (raw && !/^https:\/\/[^\s/]+(\/[^\s]*)?$/i.test(raw)) {
      throw new HttpError(400, 'GitHub API 地址必须是 https:// URL（Token 会以 Bearer 方式发给该地址）');
    }
    next.githubApiBase = raw || 'https://api.github.com';
  }
  for (const key of ['githubIp', 'githubWebIp']) {
    if (body[key] === undefined) continue;
    const ip = String(body[key]).trim();
    if (ip && !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new HttpError(400, 'IP 地址格式不合法');
    if (ip && ip.split('.').some((part) => Number(part) > 255)) throw new HttpError(400, 'IP 地址格式不合法');
    next[key] = ip;
  }
  if (['local', 'pages', 'actions'].includes(body.defaultDeployMode)) next.defaultDeployMode = body.defaultDeployMode;
  await updateConfig((cfg) => {
    Object.assign(cfg.settings, next);
  });
  return { ok: true, settings: publicSettings() };
});

route('POST', '/api/open-url', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  openExternal(String(body.url || ''));
  return { ok: true };
});

route('POST', '/api/open-path', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  const site = activeSite();
  const targets = {
    data: HOME_DIR,
    logs: LOGS_DIR,
    docs: fs.existsSync(DOCS_DIR) ? DOCS_DIR : ROOT_DIR,
    root: ROOT_DIR,
    site: site?.path || '',
    dist: site ? (await findOutDir(site)).abs : '',
  };
  const target = targets[body.target] || '';
  if (!target || !fs.existsSync(target)) throw new HttpError(404, '目标目录不存在');
  openPath(target);
  return { ok: true, path: target };
});

route('POST', '/api/client-log', async (ctx) => {
  const body = await readJsonBody(ctx.req);
  logLine('FRONT', `[前端] ${String(body.message || '').slice(0, 600)}${body.stack ? ' :: ' + String(body.stack).slice(0, 800) : ''}`);
  return { ok: true };
});

route('POST', '/api/shutdown', async (ctx) => {
  sendJson(ctx.res, 200, { ok: true, closing: true });
  logInfo('收到关闭请求，SiteForge 即将退出');
  setTimeout(() => process.exit(0), 300);
  return { handled: true };
});

/* ------------------------------------------------------------------ */
/* 页面编辑器（Phase 1 后端地基；/api/page-editor/*）                    */
/* ------------------------------------------------------------------ */

registerPageEditor({ route, sendJson, sendText, baseHeaders, HttpError });

/* ------------------------------------------------------------------ */
/* 静态资源与预览                                                       */
/* ------------------------------------------------------------------ */

function tokenMatches(req) {
  const supplied = Buffer.from(String(req.headers['x-siteforge-token'] || ''));
  const expected = Buffer.from(SESSION_TOKEN);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN',
    ...extra,
  };
}

async function serveAppFile(res, filePath, { inject = false, extraHeaders = null } = {}) {
  let data;
  try { data = await fsp.readFile(filePath); } catch { return false; }
  let body = data;
  if (inject) {
    body = Buffer.from(
      data.toString('utf8')
        .replaceAll('__SITEFORGE_TOKEN__', SESSION_TOKEN)
        .replaceAll('__SITEFORGE_VERSION__', VERSION),
      'utf8',
    );
  }
  const headers = baseHeaders({
    'Content-Type': mimeFor(filePath),
    'Cache-Control': 'no-cache',
    // 工作台自身的静态资源不允许被其它站点跨源嵌入（预览文档是 opaque origin，故不能全局加此头）
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (inject) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self' data:",
      "frame-src 'self'",
      "form-action 'self'",
    ].join('; ');
  }
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) headers[key] = value;
  }
  res.writeHead(200, headers);
  res.end(body);
  return true;
}

async function servePreview(req, res, url) {
  const match = url.pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
  if (!match) return false;
  const site = findSite(decodeURIComponent(match[1]));
  if (!site) { sendText(res, 404, 'Preview not found'); return true; }
  let rel;
  try {
    rel = decodeURIComponent(match[2] || '/');
  } catch {
    sendText(res, 400, 'Bad Request');
    return true;
  }
  if (isBlockedRelPath(rel)) {
    sendText(res, 404, 'Not Found');
    return true;
  }
  let full;
  try {
    full = safeJoin((await findOutDir(site)).abs, rel.replace(/^\/+/, ''));
  } catch {
    sendText(res, 403, 'Forbidden');
    return true;
  }
  let stat;
  try { stat = await fsp.stat(full); } catch { stat = null; }
  if (stat && stat.isDirectory()) full = path.join(full, 'index.html');
  if (!stat || stat.isDirectory()) {
    const index = path.join((await findOutDir(site)).abs, 'index.html');
    if (rel === '/' || rel === '') full = index;
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    // 未构建时，允许直接预览 public 目录中的图片等静态资源
    const publicRoot = publicRootOf(site);
    const publicFile = (() => {
      try { return safeJoin(publicRoot, rel.replace(/^\/+/, '')); } catch { return ''; }
    })();
    if (publicFile && fs.existsSync(publicFile) && fs.statSync(publicFile).isFile()) {
      const publicHeaders = baseHeaders({ 'Content-Type': mimeFor(publicFile), 'Cache-Control': 'no-store' });
      if (needsSandbox(mimeFor(publicFile))) {
        publicHeaders['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
      }
      res.writeHead(200, publicHeaders);
      fs.createReadStream(publicFile).pipe(res);
      return true;
    }
    const notFound = path.join((await findOutDir(site)).abs, '404.html');
    if (fs.existsSync(notFound)) {
      res.writeHead(404, baseHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': PREVIEW_SANDBOX_CSP }));
      res.end(await fsp.readFile(notFound));
      return true;
    }
    sendText(res, 404, 'Not Found');
    return true;
  }
  const type = mimeFor(full);
  if (type.startsWith('text/html')) {
    let html = await fsp.readFile(full, 'utf8');
    // 把根路径资源改成预览前缀，保证构建产物在工具内也能正确加载
    html = rewritePreviewHtml(html, site.id);
    res.writeHead(200, baseHeaders({ 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': PREVIEW_SANDBOX_CSP }));
    res.end(html);
    return true;
  }
  if (type.startsWith('text/css')) {
    let css = await fsp.readFile(full, 'utf8');
    css = rewritePreviewCss(css, site.id);
    res.writeHead(200, baseHeaders({ 'Content-Type': type, 'Cache-Control': 'no-store' }));
    res.end(css);
    return true;
  }
  // 构建产物主路径：SVG / XML 与 HTML 一样需要 sandbox，否则与工作台同源
  const previewHeaders = baseHeaders({ 'Content-Type': type, 'Cache-Control': 'no-store' });
  if (needsSandbox(type)) previewHeaders['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
  res.writeHead(200, previewHeaders);
  fs.createReadStream(full).pipe(res);
  return true;
}

/**
 * 预览页里的根路径资源（字体、JS 动态资源等）会带着 preview 的 Referer 命中根路径；
 * 根据 Referer 找回对应站点产物，避免本地预览样式/图片 404。
 */
async function servePreviewReferer(req, res, url) {
  const referer = String(req.headers.referer || '');
  const match = referer.match(/\/preview\/([^/?#]+)/);
  if (!match) return false;
  const site = findSite(decodeURIComponent(match[1]));
  if (!site) return false;
  let rel;
  try { rel = decodeURIComponent(url.pathname).replace(/^\/+/, ''); } catch { return false; }
  if (!rel || rel === 'index.html') return false;
  if (isBlockedRelPath(rel)) return false;
  const candidates = [];
  try { candidates.push(safeJoin((await findOutDir(site)).abs, rel)); } catch { /* ignore */ }
  try { candidates.push(safeJoin(publicRootOf(site), rel)); } catch { /* ignore */ }
  for (const full of candidates) {
    try {
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
      const headers = baseHeaders({ 'Content-Type': mimeFor(full), 'Cache-Control': 'no-store' });
      if (needsSandbox(mimeFor(full))) {
        headers['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
      }
      res.writeHead(200, headers);
      fs.createReadStream(full).pipe(res);
      return true;
    } catch { /* next */ }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 请求处理                                                            */
/* ------------------------------------------------------------------ */

async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${actualPort}`);
  const p = url.pathname;

  // 只接受本机 Host（防 DNS rebinding）
  const hostHeader = String(req.headers.host || '');
  if (!allowedHosts.has(hostHeader)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  if (p.startsWith('/api/')) {
    if (String(req.headers.origin || '') && !allowedOrigins.has(String(req.headers.origin))) {
      sendText(res, 403, 'Forbidden');
      return;
    }
    if (p !== '/api/health' && !tokenMatches(req)) {
      sendJson(res, 401, { error: '编辑器会话无效或已过期，请刷新页面', code: 'SESSION_INVALID' });
      return;
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && p !== '/api/export/zip') {
      const type = String(req.headers['content-type'] || '');
      if (!/^application\/json\b/i.test(type)) {
        sendJson(res, 415, { error: '请求必须为 application/json' });
        return;
      }
    }
  }

  if (req.method === 'GET' && p.startsWith('/preview/')) {
    if (await servePreview(req, res, url)) return;
  }
  // 页面编辑器隔离预览产物（只读、无令牌，沿用全局 Host 校验；与 /preview 同等 sandbox CSP）
  if (req.method === 'GET' && p.startsWith('/page-editor-preview/')) {
    if (await handlePreviewRequest(req, res, url, {
      registry: getDefaultPreviewRegistry(),
      findSite,
      sendText,
      baseHeaders,
    })) return;
  }
  if (req.method === 'GET' && !p.startsWith('/api/') && !p.startsWith('/preview/') && !p.startsWith('/site-assets/') && !p.startsWith('/page-editor-preview/')) {
    if (await servePreviewReferer(req, res, url)) return;
  }

  // 站点素材（public 目录）：供编辑器预览与素材库直接展示，无需会话令牌
  if (req.method === 'GET' && p.startsWith('/site-assets/')) {
    const match = p.match(/^\/site-assets\/([^/]+)(\/.*)?$/);
    if (match) {
      const site = findSite(decodeURIComponent(match[1]));
      if (!site) { sendText(res, 404, 'Not Found'); return; }
      let rel;
      try { rel = decodeURIComponent(match[2] || '/'); } catch { sendText(res, 400, 'Bad Request'); return; }
      // 站点没有 public/ 时会回落到站点根目录，必须排除 .git/ 等目录（可能含 remote 凭据与草稿）
      if (isBlockedRelPath(rel)) { sendText(res, 404, 'Not Found'); return; }
      let full;
      try { full = safeJoin(publicRootOf(site), rel.replace(/^\/+/, '')); } catch { sendText(res, 403, 'Forbidden'); return; }
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const headers = baseHeaders({ 'Content-Type': mimeFor(full), 'Cache-Control': 'no-store' });
        if (needsSandbox(mimeFor(full))) {
          headers['Content-Security-Policy'] = ASSET_SANDBOX_CSP;
        }
        res.writeHead(200, headers);
        fs.createReadStream(full).pipe(res);
      } else {
        sendText(res, 404, 'Not Found');
      }
      return;
    }
  }

  for (const item of routes) {
    if (item.method !== req.method) continue;
    const m = p.match(item.rx);
    if (!m) continue;
    const params = {};
    item.keys.forEach((key, index) => { params[key] = decodeURIComponent(m[index + 1]); });
    const ctx = { req, res, url, params };
    try {
      const result = await item.handler(ctx);
      if (result && result.handled) return;
      if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : (e instanceof GithubError ? (e.status === 401 ? 401 : 502) : 500);
      const code = e instanceof HttpError ? e.code : (e instanceof GithubError ? 'GITHUB_ERROR' : '');
      if (status >= 500) logError(`${req.method} ${p} → ${status} :: ${e.stack || e.message}`);
      else logWarn(`${req.method} ${p} → ${status} :: ${e.message}`);
      const payload = { error: e.message || '服务器内部错误', code };
      if (e instanceof HttpError && e.details && typeof e.details === 'object') Object.assign(payload, e.details);
      sendJson(res, status, payload);
    }
    return;
  }

  if (req.method === 'GET') {
    // 静态分支使用原始 request-target 的 path 部分（不使用 new URL 的 pathname）：
    // 以 `//` 开头的路径（重复斜杠别名）不会被 WHATWG URL 误解析为协议相对主机而变成 `/`。
    const rawTarget = String(req.url || '');
    const rawPath = rawTarget.startsWith('/') ? rawTarget.split('?')[0] : p;
    let rel;
    try {
      rel = decodeURIComponent(rawPath);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }
    // 令牌注入沿用原有语义：只有解码后 rel 精确为 ''、'/' 或 '/index.html' 的真正入口才 inject:true。
    // 规范化后相等的大小写/点段/重复斜杠/编码分隔符等别名绝不注入令牌（下方按 404 处理）。
    const isExactEntry = rel === '' || rel === '/' || rel === '/index.html';
    // 规范化静态路径（折叠重复斜杠/反斜杠与 . 段），并对安全关键文件做大小写不敏感匹配：
    // /page-editor//canvas.html、/page-editor/Canvas.HTML 等等价路径也必须拿到 CANVAS_SHELL_CSP，
    // 避免仅靠精确字符串匹配导致同文件经别名路径漏发 HTTP CSP。
    const normalizedRel = (() => {
      const raw = String(rel || '').replaceAll('\\', '/');
      const stripped = raw.replace(/^\/+/, '');
      if (!stripped) return '/index.html';
      const normalized = path.posix.normalize(stripped);
      if (normalized === '..' || normalized.startsWith('../')) return null;
      if (normalized === '.' || normalized === '') return '/index.html';
      return `/${normalized.replace(/^\/+/, '')}`;
    })();
    if (normalizedRel) {
      const lowerRel = normalizedRel.toLowerCase();
      if (lowerRel === '/index.html') {
        if (isExactEntry && await serveAppFile(res, path.join(PUBLIC_DIR, 'index.html'), { inject: true })) return;
      } else {
        try {
          // 安全关键文件按小写规范路径解析（跨平台一致），其它静态资源保留原规范化路径
          const knownFiles = new Map([
            ['/page-editor/canvas.html', ['page-editor', 'canvas.html']],
            ['/sw.js', ['sw.js']],
          ]);
          const known = knownFiles.get(lowerRel);
          // 普通静态文件不提供含冒号（ADS/盘符）或尾随点/空格的段，防止隐式别名绕过入口判定
          const hasUnsafeSegment = normalizedRel.split('/').some((seg) => seg.includes(':') || /[. ]$/.test(seg));
          const full = known
            ? path.join(PUBLIC_DIR, ...known)
            : (hasUnsafeSegment ? null : safeJoin(PUBLIC_DIR, normalizedRel.replace(/^\/+/, '')));
          if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
            // 纵深防御：非入口请求即使经文件系统别名解析到 index.html 也不提供原始入口文件
            let sameAsIndex = false;
            try {
              const realFull = fs.realpathSync.native(full);
              const realIndex = fs.realpathSync.native(path.join(PUBLIC_DIR, 'index.html'));
              sameAsIndex = process.platform === 'win32'
                ? realFull.toLowerCase() === realIndex.toLowerCase()
                : realFull === realIndex;
            } catch { /* 解析失败按不存在处理 */ }
            // 画布壳页同时以 HTTP 头下发与 meta 一致的严格 CSP（Phase 0 报告 v1.0 §2.2）；
            // 其它静态资源与工作台 index.html 的 CSP 保持不变。
            if (!sameAsIndex) {
              let extraHeaders = null;
              if (lowerRel === '/page-editor/canvas.html') {
                extraHeaders = { 'Content-Security-Policy': CANVAS_SHELL_CSP };
              } else if (lowerRel === '/sw.js') {
                // 根作用域 Service Worker：显式声明允许作用域 /；静态响应仍沿用 no-cache（更新始终走 network-first/直接请求）
                extraHeaders = { 'Service-Worker-Allowed': '/' };
              }
              if (await serveAppFile(res, full, { extraHeaders })) return;
            }
          }
        } catch { /* ignore */ }
      }
    }
  }

  sendText(res, 404, 'Not Found');
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

function openBrowser(url) {
  if (process.env.SITEFORGE_NO_OPEN === '1') return;
  // 复用 openExternal：Windows 上不经 cmd.exe，避免 URL 里的元字符被当命令解析
  try { openExternal(url); } catch { /* 打不开浏览器不影响服务启动 */ }
}

function probeExisting(candidatePort) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: candidatePort, path: '/api/health', timeout: 1200 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(data.app === 'siteforge');
        } catch { resolve(false); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function listenAt(port) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      logError(`请求处理异常：${e.stack || e.message}`);
      if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' });
    });
  });
  return new Promise((resolve, reject) => {
    const onError = (e) => { server.removeListener('listening', onListening); reject(e); };
    const onListening = () => { server.removeListener('error', onError); resolve(server); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function main() {
  await initStore();
  try {
    const journalReports = await recoverPageEditorJournals(getConfig().sites);
    for (const report of journalReports) {
      if (report.status === 'recovery-required') {
        logWarn(`页面编辑器写日志需人工确认：站点 ${report.siteId}（${(report.warnings || []).map((w) => w.message).join('；')}）`);
      } else if (report.status === 'corrupt' || report.status === 'error') {
        logWarn(`页面编辑器写日志检查异常：站点 ${report.siteId} ${report.error || ''}`);
      }
    }
  } catch (e) {
    logWarn(`页面编辑器写日志恢复检查失败：${e?.message || e}`);
  }
  let server = null;
  for (let offset = 0; offset < 10; offset += 1) {
    const candidate = PORT + offset;
    try {
      server = await listenAt(candidate);
      actualPort = candidate;
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
      if (await probeExisting(candidate)) {
        const url = `http://${HOST}:${candidate}/`;
        logWarn(`SiteForge 已在运行：${url}`);
        openBrowser(url);
        process.exit(0);
      }
      logWarn(`端口 ${candidate} 被占用，尝试下一个端口`);
    }
  }
  if (!server) throw new Error('无法找到可用端口（4517-4526 均被占用）');

  // 清理只在本实例成功监听之后执行：若同一数据目录已有实例在运行，上面会直接退出，
  // 不能删掉另一实例正在使用的临时私钥，也不能清理它正在写的 .tmp 文件。
  try {
    for (const file of fs.readdirSync(KEYS_DIR)) {
      if (!file.startsWith('deploy-')) continue;
      fs.rmSync(path.join(KEYS_DIR, file), { force: true });
    }
  } catch { /* ignore */ }
  try {
    for (const file of fs.readdirSync(HOME_DIR)) {
      if (/^(?:secrets|config)\.json\.\d+\.\d+\.tmp$/.test(file)) {
        fs.rmSync(path.join(HOME_DIR, file), { force: true });
      }
    }
  } catch { /* ignore */ }
  // 页面编辑器预览清理同样只在本实例成功监听之后执行：若同一数据目录已有实例在运行，
  // 上面会直接退出，不能清理另一实例正在使用的预览产物/暂存目录/临时文件。
  try {
    const previewCleanup = await cleanupPreviewDataOnStartup({ homeDir: HOME_DIR });
    if (previewCleanup.removedEntries || previewCleanup.removedTempFiles) {
      logInfo(`页面编辑器预览清理：清理 ${previewCleanup.removedEntries} 个旧预览条目、${previewCleanup.removedTempFiles} 个临时文件`);
    }
    for (const err of previewCleanup.errors || []) logWarn(`页面编辑器预览清理失败：站点 ${err.siteId} ${err.entry} ${err.message}`);
  } catch (e) {
    logWarn(`页面编辑器预览清理检查失败：${e?.message || e}`);
  }

  allowedHosts = new Set([
    `${HOST}:${actualPort}`,
    `localhost:${actualPort}`,
  ]);
  allowedOrigins = new Set([
    `http://${HOST}:${actualPort}`,
    `http://localhost:${actualPort}`,
  ]);

  const url = `http://${HOST}:${actualPort}/`;
  console.log('================================================');
  console.log(`  ⚒  SiteForge · 织站工坊 v${VERSION}`);
  console.log(`  工作台：${url}`);
  console.log(`  数据目录：${HOME_DIR}`);
  console.log('  使用期间请保持这个窗口开启');
  console.log('================================================');
  logInfo(`SiteForge 启动：${url}`);

  server.on('error', (e) => {
    logError(`HTTP 服务异常：${e.stack || e.message}`);
  });

  if (process.env.SITEFORGE_NO_OPEN !== '1') openBrowser(url);

  // 定期清理过期的设备码登录流程
  setInterval(() => {
    const now = Date.now();
    for (const [id, flow] of deviceFlows) if (now > flow.expiresAt + 60000) deviceFlows.delete(id);
  }, 10 * 60 * 1000).unref();
}

process.on('uncaughtException', (e) => {
  logError(`uncaughtException: ${e.stack || e.message}`);
});
process.on('unhandledRejection', (e) => {
  logError(`unhandledRejection: ${e?.stack || e}`);
});

main().catch((e) => {
  logError(`启动失败：${e.stack || e.message}`);
  console.error('启动失败：', e.message);
  process.exit(1);
});
