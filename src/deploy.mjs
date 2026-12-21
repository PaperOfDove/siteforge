/**
 * 三种部署方式的编排：
 *   1. 本地构建 + 直连服务器（SSH，多服务器）
 *   2. 本地构建 + GitHub Pages（gh-pages 分支）
 *   3. GitHub Actions 构建 + 部署服务器（工作流 + Secrets + 触发）
 */
import fs from 'node:fs';
import {
  getConfig, getSecrets, requireSite, requireServer, serverPrivateKey, updateConfig, addHistory,
  findSite, findServer,
} from './store.mjs';
import { GitHubClient, GithubError } from './github.mjs';
import { runBuild } from './build.mjs';
import {
  outDirFiles, sourceFileScan, patchSiteDeployConfig, findOutDir,
  snapshotDeployConfig, restoreDeployConfig, scanFilesForSecrets,
} from './projects.mjs';
import { deployToServer, testServer, rollbackServer, listBackups, checkUrl, checkRemotePath } from './ssh.mjs';
import { buildWorkflowYaml, secretEntriesForServers, WORKFLOW_FILE, workflowPath } from './workflow.mjs';
import { jobInfo, jobOk, jobWarn, jobStep, jobError } from './jobs.mjs';
import { HttpError, formatDuration, formatBytes, sleep, isoNow, isGithubRepoName } from './util.mjs';

export function createGithubClient() {
  const token = getSecrets().githubToken;
  if (!token) throw new HttpError(401, '需要先连接 GitHub 账号', 'GITHUB_REQUIRED');
  const settings = getConfig().settings || {};
  return new GitHubClient(token, {
    apiBase: settings.githubApiBase || 'https://api.github.com',
    apiIp: settings.githubIp || '',
    webIp: settings.githubWebIp || '',
  });
}

function serverWithKey(server) {
  return { ...server, __keyText: serverPrivateKey(server) };
}

function assertServerReady(server, { needKey = true } = {}) {
  if (!server.host) throw new Error(`服务器「${server.name}」缺少主机地址`);
  if (!server.user) throw new Error(`服务器「${server.name}」缺少 SSH 用户名`);
  const pathError = checkRemotePath(server.remotePath);
  if (pathError) throw new Error(`服务器「${server.name}」：${pathError}`);
  if (needKey && server.authType !== 'agent' && !serverPrivateKey(server)) {
    throw new Error(`服务器「${server.name}」尚未配置 SSH 私钥`);
  }
}

/** 内容级粗筛：命中疑似硬编码凭据的文件不推送，并在任务日志里点名 */
function filterSecretFiles(files, job, label) {
  const hits = scanFilesForSecrets(files);
  if (!hits.length) return files;
  jobWarn(job, `${label}内容级扫描命中疑似硬编码凭据，已跳过 ${hits.length} 个文件：`
    + `${hits.slice(0, 8).map((h) => `${h.path}（${h.kind}）`).join('、')}${hits.length > 8 ? '…' : ''}`);
  const blocked = new Set(hits.map((h) => h.path));
  return files.filter((file) => !blocked.has(file.path));
}

function attachServerKeyForActions(server) {
  const key = serverPrivateKey(server);
  if (!key) {
    throw new Error(`服务器「${server.name}」使用密钥文件或 SSH Agent 认证，Actions 部署需要私钥内容。请在服务器设置中改用「粘贴私钥」`);
  }
  return key;
}

async function recordDeploy({ site, mode, status, summary, servers = [], extra = {} }) {
  const now = isoNow();
  await updateConfig((cfg) => {
    const siteRecord = cfg.sites.find((s) => s.id === site.id);
    if (siteRecord) {
      siteRecord.lastDeployAt = now;
      siteRecord.lastDeployStatus = status;
      if (extra.pagesUrl) siteRecord.pagesUrl = extra.pagesUrl;
      if (extra.repo) siteRecord.repo = { ...siteRecord.repo, ...extra.repo };
    }
    for (const item of servers) {
      const record = cfg.servers.find((s) => s.id === item.id);
      if (!record) continue;
      record.lastDeployAt = now;
      record.lastDeployStatus = status === 'pending' ? 'pending' : (item.ok ? 'success' : 'failed');
    }
    cfg.history.unshift({
      id: `dep_${Date.now().toString(36)}`,
      at: now,
      siteId: site.id,
      siteName: site.name,
      mode,
      status,
      summary,
      servers: servers.map((s) => ({ id: s.id, name: s.name, ok: s.ok })),
      ...extra,
    });
    cfg.history = cfg.history.slice(0, 40);
  });
}

/** 部署任务抛错时补一条失败历史，方便在界面里看到完整轨迹 */
export async function recordJobFailure(job, error) {
  if (job?.meta?.recordedFailure) return;
  const siteId = job?.meta?.siteId;
  const site = siteId ? findSite(siteId) : null;
  if (!site) return;
  const mode = job.meta?.mode
    || (job.type === 'rollback' ? 'rollback' : job.type === 'deploy-pages' ? 'pages' : job.type === 'deploy-actions' ? 'actions' : 'local-ssh');
  const serverIds = job.meta?.serverIds || (job.meta?.serverId ? [job.meta.serverId] : []);
  const servers = serverIds.map((id) => {
    const server = findServer(id);
    return { id, name: server?.name || id, ok: false };
  });
  await recordDeploy({
    site,
    mode,
    status: 'failed',
    summary: `失败：${String(error?.message || error || '未知错误').slice(0, 140)}`,
    servers,
    extra: {},
  });
}

/* ------------------------------------------------------------------ */
/* 模式一：本地构建 + SSH 直连服务器                                    */
/* ------------------------------------------------------------------ */

export async function deployLocalToServers(job, { siteId, serverIds, build = true }) {
  const site = requireSite(siteId);
  const servers = (serverIds || []).map((id) => requireServer(id));
  if (!servers.length) throw new Error('请至少选择一台服务器');
  for (const server of servers) assertServerReady(server);

  jobStep(job, '模式一 · 本地构建 + 直连服务器');
  jobInfo(job, `站点：${site.name}（${site.path}）`);
  jobInfo(job, `目标服务器：${servers.map((s) => s.name).join('、')}`);

  const started = Date.now();
  if (build) {
    await runBuild(site, job, { install: true });
  } else {
    const out = await findOutDir(site);
    if (!(await outDirFiles(site)).files.length) throw new Error('产物目录为空，请先构建');
    jobInfo(job, `跳过构建，使用现有产物：${out.rel}`);
  }

  const collected = await outDirFiles(site);
  if (!collected.files.length) throw new Error('构建产物为空，无法部署');
  if (collected.truncated) jobWarn(job, '产物文件数超过 30000，仅部署已扫描到的文件');
  if (!collected.files.some((f) => f.rel === 'index.html')) {
    throw new Error('构建产物根层缺少 index.html，请检查输出目录设置');
  }
  jobInfo(job, `部署包：${collected.files.length} 个文件，${formatBytes(collected.size)}`);

  const results = [];
  for (const server of servers) {
    const prepared = serverWithKey(server);
    const result = await deployToServer(prepared, site, collected.files, job);
    results.push({ id: server.id, name: server.name, ...result });
    if (!result.ok) {
      jobError(job, `「${server.name}」部署失败：${result.error}`);
      break;
    }
  }

  const ok = results.every((r) => r.ok);
  const duration = Date.now() - started;
  const summary = ok
    ? `已部署到 ${results.length} 台服务器`
    : `部署中断：${results.filter((r) => r.ok).length}/${servers.length} 台成功`;
  await recordDeploy({
    site,
    mode: 'local-ssh',
    status: ok ? 'success' : 'failed',
    summary,
    servers: results,
    extra: { duration, commit: '', url: results.find((r) => r.verify?.ok)?.url || '' },
  });

  if (!ok) {
    job.meta.recordedFailure = true;
    throw new Error(results.find((r) => !r.ok)?.error || '部署失败');
  }
  jobOk(job, `全部完成：${summary}，用时 ${formatDuration(duration)}`);
  return {
    mode: 'local-ssh',
    servers: results.map((r) => ({ name: r.name, files: r.files, verify: r.verify || null })),
    duration,
    outDir: collected.rel,
    url: results[0]?.verify?.url || '',
  };
}

/* ------------------------------------------------------------------ */
/* 服务器运维                                                          */
/* ------------------------------------------------------------------ */

export async function runServerTest(serverId) {
  const server = requireServer(serverId);
  assertServerReady(server);
  return testServer(serverWithKey(server));
}

export async function runServerBackups(serverId, siteId) {
  const server = requireServer(serverId);
  assertServerReady(server);
  return listBackups(serverWithKey(server), requireSite(siteId));
}

export async function runRollback(job, { serverId, siteId, backup }) {
  const site = requireSite(siteId);
  const server = requireServer(serverId);
  assertServerReady(server);
  jobStep(job, `回滚「${server.name}」`);
  const result = await rollbackServer(serverWithKey(server), site, backup, job);
  await recordDeploy({
    site,
    mode: 'rollback',
    status: 'success',
    summary: `回滚 ${server.name} → ${result.backup}`,
    servers: [{ id: server.id, name: server.name, ok: true }],
  });
  return result;
}

/* ------------------------------------------------------------------ */
/* 模式二：本地构建 + GitHub Pages                                      */
/* ------------------------------------------------------------------ */

/**
 * 规范化用户输入的自定义域名：去掉协议头、路径与首尾空白。
 * 规范化后为空串表示「未填写 / 已清空」（例如 `/`、`https://`、`https:///` 都应视为空）。
 * 目标地址、解除判断、构建前 CNAME 处理与最终记录的 customDomain 必须统一使用本函数的结果。
 */
export function normalizeCustomDomainInput(value) {
  return String(value ?? '').trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
}

export function normalizePagesTarget(owner, repoName, customDomain) {
  const domain = normalizeCustomDomainInput(customDomain);
  if (domain) {
    return { siteUrl: `https://${domain}`, base: '/', customDomain: domain, url: `https://${domain}/` };
  }
  if (repoName.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
    return { siteUrl: `https://${owner}.github.io`, base: '/', customDomain: '', url: `https://${owner}.github.io/` };
  }
  return {
    siteUrl: `https://${owner}.github.io`,
    base: `/${repoName}`,
    customDomain: '',
    url: `https://${owner}.github.io/${repoName}/`,
  };
}

/**
 * 判断本次 Pages 部署是否属于「解除此前由 SiteForge 绑定的自定义域名」：
 * 仅当站点记录里已有由 SiteForge 管理过的域名、且本次传入为空时才成立。
 * 从未记录过域名的站点即使存在 public/CNAME（用户手动维护），也不会被删除。
 */
export function shouldClearCustomDomain(previousDomain, requestedDomain) {
  // 两侧都先规范化：`/`、`https://` 等输入规范化后为空，应视为「本次清空」
  return Boolean(normalizeCustomDomainInput(previousDomain)) && !normalizeCustomDomainInput(requestedDomain);
}

/**
 * 构建前应用自定义域名变更：需要解除时移除 public/CNAME。
 * @returns {Promise<{clearing:boolean, previousDomain:string, nextDomain:string, removed:string[]}>}
 */
export async function preparePagesDomainChange(site, requestedDomain) {
  const previousDomain = normalizeCustomDomainInput(site?.repo?.customDomain);
  const nextDomain = normalizeCustomDomainInput(requestedDomain);
  const clearing = shouldClearCustomDomain(previousDomain, nextDomain);
  let removed = [];
  if (clearing) {
    const result = await patchSiteDeployConfig(site, { customDomain: '' });
    removed = Array.isArray(result?.patched) ? result.patched : [];
  }
  return { clearing, previousDomain, nextDomain, removed };
}

/**
 * 构建前临时修改部署配置 → 构建 → 恢复本地配置。
 * 恢复失败必须显式报告：
 * - 构建本身也失败时，保留（并抛出）原构建错误，恢复失败只记录到任务日志与返回值；
 * - 构建成功但恢复失败时，抛出恢复失败错误，调用方必须中止后续推送与成功记录。
 * @returns {Promise<{result:any, restore:{ok:boolean, restored:string[], failed:Array<{rel:string,file:string,error:string}>}}>}
 */
export async function buildWithDeployConfigRestore(site, job, { snapshot = [], beforeBuild = null } = {}) {
  let buildResult = null;
  let buildError = null;
  try {
    if (beforeBuild) await beforeBuild();
    buildResult = await runBuild(site, job, { install: true });
  } catch (e) {
    buildError = e;
  }
  let restore = { ok: true, restored: [], failed: [] };
  if (snapshot.length) {
    // 构建完成后恢复本地配置，避免之后切换到服务器部署时仍带着 Pages 的 base
    restore = await restoreDeployConfig(snapshot);
    if (restore.restored.length) jobInfo(job, `已恢复本地部署配置：${restore.restored.join('、')}`);
  }
  if (!restore.ok) {
    const detail = restore.failed.map((item) => `${item.rel}（${item.error}）`).join('、');
    jobError(job, `部署配置恢复失败：${detail}。请手动检查这些配置文件，避免残留 Pages 的 site / base 配置`);
    if (buildError) {
      // 不覆盖原构建错误：恢复失败已在上方明确记录，这里继续抛出构建错误
      throw buildError;
    }
    throw new Error(`构建已完成，但部署配置恢复失败：${detail}。为避免仓库残留 Pages 的 site / base 配置，已中止发布；请手动恢复配置文件后重试`);
  }
  if (buildError) throw buildError;
  return { result: buildResult, restore };
}

/**
 * 判定 GitHub Pages 部署的最终状态（纯函数）：
 * - 构建出错（errored）→ failed；
 * - 构建在等待时间内未完成（非 built）→ pending（build-unfinished）；
 * - 构建完成（built）但访问校验未通过 → pending（verify-failed）；
 * - 构建完成且访问校验通过 → success。
 * 只有 success 才允许记为部署成功。
 */
export function pagesDeployState({ pagesStatus = '', pagesError = '', verify = null } = {}) {
  const status = String(pagesStatus || 'queued');
  if (status === 'errored' || pagesError) {
    return {
      state: 'failed',
      reason: 'build-errored',
      message: `GitHub Pages 构建失败：${pagesError || 'Pages 构建出错'}`,
    };
  }
  if (status !== 'built') {
    return {
      state: 'pending',
      reason: 'build-unfinished',
      message: `GitHub Pages 构建在等待时间内仍未完成（当前状态：${status}），尚未确认发布成功；请稍后刷新或在仓库 Pages 页面查看。`,
    };
  }
  if (!verify || verify.ok !== true) {
    const detail = verify?.error || (verify?.status ? `HTTP ${verify.status}` : '访问检查未通过');
    return {
      state: 'pending',
      reason: 'verify-failed',
      message: `GitHub Pages 构建已完成，但站点地址访问校验未通过（${detail}）；可能是 DNS、自定义域名或 CDN 尚未生效，请稍后手动访问确认。`,
    };
  }
  return {
    state: 'success',
    reason: 'verified',
    message: 'GitHub Pages 构建完成且站点地址可访问',
  };
}

export async function deployToGithubPages(job, options) {
  const { siteId, repoName, privateRepo = false, customDomain = '', adaptConfig = true } = options;
  // 入参只在这里规范化一次：目标地址、解除判断、CNAME 处理与最终记录都基于同一份结果
  const requestedDomain = normalizeCustomDomainInput(customDomain);
  const site = requireSite(siteId);
  const client = createGithubClient();

  jobStep(job, '模式二 · 本地构建 + GitHub Pages');
  const user = await client.getUser();
  jobInfo(job, `GitHub 账号：${user.login}${user.scopes ? `（${user.scopes}）` : ''}`);

  const name = String(repoName || site.repo?.name || '').trim();
  if (!isGithubRepoName(name)) throw new Error('请填写合法的仓库名（字母、数字、点、下划线、短横线）');
  if (privateRepo) {
    jobWarn(job, 'GitHub Pages 在免费账户下只支持公开仓库；本次将创建公开仓库');
  }
  const owner = String(site.repo?.owner || user.login);
  if (owner.toLowerCase() !== String(user.login).toLowerCase()) {
    const existing = await client.getRepo(owner, name);
    if (!existing) throw new Error('只能在自己的账号下创建仓库；如需部署到组织仓库，请先在 GitHub 上创建并授权');
  }

  jobInfo(job, `目标仓库：${owner}/${name}`);
  const repo = await client.ensureRepo({ owner, name, privateRepo: false, description: `由 SiteForge 部署：${site.name}` });
  if (repo.private) throw new Error('该仓库是私有仓库，GitHub Pages 需要 Pro 套餐。请改用公开仓库或改用服务器部署');
  jobOk(job, '仓库已就绪');

  const target = normalizePagesTarget(owner, name, requestedDomain);
  jobInfo(job, `站点地址：${target.url}`);
  jobInfo(job, `子路径 base：${target.base}`);

  const buildStarted = Date.now();
  const configSnapshot = adaptConfig ? snapshotDeployConfig(site) : [];
  let domainChange = { clearing: false, previousDomain: '', nextDomain: '', removed: [] };
  const { result: buildResult } = await buildWithDeployConfigRestore(site, job, {
    snapshot: configSnapshot,
    beforeBuild: async () => {
      // 自定义域名解除：仅当站点记录里已有 SiteForge 管理过的域名、本次清空时才移除 public/CNAME
      domainChange = await preparePagesDomainChange(site, requestedDomain);
      if (domainChange.clearing) {
        jobInfo(job, domainChange.removed.length
          ? `已移除 public/CNAME（此前由 SiteForge 管理的自定义域名：${domainChange.previousDomain}）`
          : `本次将解除此前绑定的自定义域名：${domainChange.previousDomain}`);
      }
      if (adaptConfig) {
        const patched = await patchSiteDeployConfig(site, {
          siteUrl: target.siteUrl,
          base: target.base,
          customDomain: target.customDomain || undefined,
        });
        if (patched.patched.length) {
          jobOk(job, `已写入部署配置：${patched.patched.join('、')}`);
        } else {
          jobWarn(job, '未找到可自动修改的配置文件（src/site.config.mjs 或 astro.config.mjs），请手动确认 site / base');
        }
      } else {
        jobWarn(job, '已跳过硬编码 site/base 适配，请确认站点配置与部署路径一致');
      }
    },
  });
  jobOk(job, `构建完成（${buildResult.files} 个文件，${formatBytes(buildResult.size)}）`);

  const collected = await outDirFiles(site);
  if (!collected.files.some((f) => f.rel === 'index.html')) throw new Error('产物根层缺少 index.html');
  if (collected.truncated) jobWarn(job, '产物文件数超过 30000，仅推送已扫描到的文件');
  let files = collected.files.map((file) => ({ path: file.rel, buffer: fs.readFileSync(file.abs) }));
  files = filterSecretFiles(files, job, '构建产物');
  if (!files.some((file) => file.path === 'index.html')) {
    throw new Error('产物 index.html 命中疑似硬编码凭据扫描并已被跳过，已中止发布；请先移除其中的密钥');
  }
  // 推送产物时补一个空的 .nojekyll：否则分支构建会跑 Jekyll，忽略 _astro/ 等下划线开头的目录
  if (!files.some((file) => file.path === '.nojekyll')) files.push({ path: '.nojekyll', buffer: Buffer.alloc(0) });

  const pagesBranch = site.repo?.pagesBranch || 'gh-pages';
  jobStep(job, `推送构建产物到 ${pagesBranch} 分支`);
  const pushStartedAt = Date.now();
  const push = await client.pushSnapshot(owner, name, pagesBranch, files, `deploy(pages): ${new Date().toISOString()}`, {
    prune: true,
    onProgress: (message) => jobInfo(job, message),
  });
  if (push.unchanged) jobInfo(job, '产物没有变化，仍会刷新 Pages 状态');
  else jobOk(job, `已推送 ${push.changed} 个文件${push.deleted ? `，删除 ${push.deleted} 个` : ''}`);

  jobStep(job, '开启 / 更新 GitHub Pages');
  const pagesUpdated = await client.enablePages(owner, name, pagesBranch);
  if (!pagesUpdated) jobWarn(job, 'Pages 设置返回 404：请确认仓库有内容且 Pages 功能可用');
  if (target.customDomain) {
    try {
      const updated = await client.updatePages(owner, name, { cname: target.customDomain, https_enforced: true });
      if (updated) jobOk(job, `已绑定自定义域名：${target.customDomain}`);
      else jobWarn(job, '自定义域名设置未生效（GitHub Pages 返回 404），请稍后在仓库设置中手动配置');
    } catch (e) {
      jobWarn(job, `自定义域名设置未成功（可稍后重试）：${e.message}`);
    }
  }
  // 清空此前由 SiteForge 绑定的自定义域名：调用 Pages API 将 cname 置为 null 解除绑定；失败只告警，不阻断发布
  if (domainChange.clearing) {
    try {
      const updated = await client.updatePages(owner, name, { cname: null });
      if (updated) {
        jobOk(job, `已解除 GitHub Pages 自定义域名绑定：${domainChange.previousDomain}`);
      } else {
        jobWarn(job, `解除 GitHub Pages 自定义域名绑定未生效（Pages 返回 404），已继续发布；请稍后在仓库设置中手动解除 ${domainChange.previousDomain}`);
      }
    } catch (e) {
      jobWarn(job, `解除 GitHub Pages 自定义域名绑定失败（${e.message}），已继续发布；请稍后在仓库设置中手动解除 ${domainChange.previousDomain}`);
    }
  }
  jobOk(job, 'Pages 已启用，等待构建完成');

  let pagesStatus = 'queued';
  let pagesError = '';
  for (let i = 0; i < 20; i += 1) {
    await sleep(5000);
    try {
      const build = await client.latestPagesBuild(owner, name);
      if (!build) { jobInfo(job, 'Pages 构建尚未开始，继续等待…'); continue; }
      const buildTime = new Date(build.updated_at || build.created_at || 0).getTime();
      if (buildTime && buildTime < pushStartedAt - 5000) {
        jobInfo(job, 'Pages 仍在排队新的构建，继续等待…');
        continue;
      }
      pagesStatus = build.status || 'queued';
      if (pagesStatus === 'built') { jobOk(job, 'Pages 构建完成'); break; }
      if (pagesStatus === 'errored') {
        pagesError = build.error?.message || 'Pages 构建失败';
        jobError(job, pagesError);
        break;
      }
      if (i % 3 === 0) jobInfo(job, `Pages 状态：${pagesStatus}`);
    } catch (e) {
      if (e instanceof GithubError && e.status === 404) { jobInfo(job, 'Pages 构建排队中…'); continue; }
      throw e;
    }
  }

  let verify = null;
  for (let i = 0; i < 3; i += 1) {
    verify = await checkUrl(target.url);
    if (verify.ok) break;
    await sleep(6000);
  }
  const outcome = pagesDeployState({ pagesStatus, pagesError, verify });
  if (outcome.state === 'failed') {
    // errored 仍视为失败：抛出后由任务错误处理记录失败历史
    throw new Error(pagesError || outcome.message);
  }
  if (outcome.state === 'pending') jobWarn(job, outcome.message);
  else jobOk(job, `站点已可访问：${target.url}（HTTP ${verify.status}）`);

  // Pages-only 仓库的默认分支可能是 gh-pages，不能把它当作源码分支，否则后续 Actions 会把源码推错分支
  const sourceBranch = site.repo?.branch && site.repo.branch !== pagesBranch
    ? site.repo.branch
    : (repo.default_branch && repo.default_branch !== pagesBranch ? repo.default_branch : 'main');

  await recordDeploy({
    site,
    mode: 'pages',
    status: outcome.state,
    summary: outcome.state === 'success' ? `已发布到 GitHub Pages：${target.url}` : outcome.message,
    servers: [],
    extra: {
      repo: { owner, name, branch: sourceBranch, pagesBranch, customDomain: target.customDomain },
      pagesUrl: target.url,
      duration: Date.now() - buildStarted,
      url: target.url,
      commit: push.sha,
      pagesReason: outcome.reason,
    },
  });

  return {
    mode: 'pages',
    state: outcome.state,
    reason: outcome.reason,
    message: outcome.message,
    url: target.url,
    repo: `${owner}/${name}`,
    branch: pagesBranch,
    commit: push.sha,
    pagesStatus,
    verify,
  };
}

/* ------------------------------------------------------------------ */
/* 模式三：Actions 构建 + 部署服务器                                    */
/* ------------------------------------------------------------------ */

async function waitForWorkflowRun(client, owner, repo, startTime, job, headSha = '') {
  for (let i = 0; i < 20; i += 1) {
    await sleep(4000);
    try {
      const runs = await client.workflowRuns(owner, repo, WORKFLOW_FILE);
      const candidate = runs.find((run) => (!headSha || run.head_sha === headSha)
        && new Date(run.created_at).getTime() >= startTime - 60 * 1000);
      if (candidate) return candidate;
    } catch (e) {
      if (e instanceof GithubError && e.status === 404) {
        jobInfo(job, '工作流尚未在 GitHub 上注册，继续等待…');
      } else {
        throw e;
      }
    }
  }
  return null;
}

/** 根据工作流最终状态判定部署结果：只有 completed + success 才是 success */
export function actionsRunState(run) {
  if (!run || run.status !== 'completed') return 'pending';
  return run.conclusion === 'success' ? 'success' : 'failed';
}

export async function waitForRunFinish(client, owner, repo, run, job, { intervalMs = 7000, timeoutMs = 8 * 60 * 1000 } = {}) {
  let lastStatus = '';
  let lastJobSummary = '';
  const started = Date.now();
  let finalRun = run;
  while (Date.now() - started < timeoutMs) {
    if (finalRun.status !== lastStatus) {
      lastStatus = finalRun.status;
      if (finalRun.status === 'queued') jobInfo(job, '工作流已排队');
      if (finalRun.status === 'in_progress') jobInfo(job, '工作流正在运行');
    }
    if (finalRun.status === 'completed') break;
    await sleep(intervalMs);
    try {
      finalRun = await client.run(owner, repo, run.id);
    } catch (e) {
      jobWarn(job, `读取工作流状态失败：${e.message}`);
      continue;
    }
    try {
      const jobs = await client.runJobs(owner, repo, run.id);
      const summary = jobs.map((j) => `${j.name}:${j.status}${j.conclusion ? '/' + j.conclusion : ''}`).join('  ');
      if (summary && summary !== lastJobSummary) {
        lastJobSummary = summary;
        jobInfo(job, summary);
      }
    } catch { /* 忽略步骤读取失败 */ }
  }
  return finalRun;
}

export async function deployViaActions(job, options) {
  const {
    siteId, repoName, serverIds, privateRepo = true, syncSource = 'full', dispatch = true,
  } = options;
  const site = requireSite(siteId);
  const servers = (serverIds || []).map((id) => requireServer(id));
  if (!servers.length) throw new Error('请至少选择一台服务器');
  const client = createGithubClient();

  jobStep(job, '模式三 · Actions 构建 + 部署服务器');
  if (!site.buildCmd && String(site.outDir || '').replaceAll('\\', '/') !== '.') {
    throw new Error('该站点没有构建命令，产物目录又不在源码根目录中。Actions 无法在云端生成产物，请改用「本地构建 + 直连服务器」或「GitHub Pages」');
  }
  const user = await client.getUser();
  jobInfo(job, `GitHub 账号：${user.login}`);
  for (const server of servers) {
    if (server.authType === 'agent' || server.authType === 'keyFile') {
      if (server.authType === 'keyFile' && serverPrivateKey(server)) continue;
      if (server.authType === 'agent') throw new Error(`服务器「${server.name}」使用 SSH Agent，Actions 无法使用。请改用「粘贴私钥」`);
      throw new Error(`服务器「${server.name}」无法读取私钥文件内容，请改用「粘贴私钥」`);
    }
    if (!serverPrivateKey(server)) throw new Error(`服务器「${server.name}」尚未保存私钥`);
  }
  const missingFingerprint = servers.filter((server) => !String(server.hostFingerprint || '').trim());
  if (missingFingerprint.length) {
    jobWarn(job, `服务器「${missingFingerprint.map((s) => s.name || s.host).join('、')}」未配置主机指纹：`
      + 'Actions 部署将不会校验服务器主机密钥。建议在服务器设置中填写 ssh-keygen -lf 得到的 SHA256 指纹');
  }

  const name = String(repoName || site.repo?.name || '').trim();
  if (!isGithubRepoName(name)) throw new Error('请填写合法的仓库名');
  const owner = String(site.repo?.owner || user.login);
  if (owner.toLowerCase() !== String(user.login).toLowerCase()) {
    const existing = await client.getRepo(owner, name);
    if (!existing) throw new Error('只能在自己的账号下创建仓库；请先在 GitHub 创建组织仓库并授权');
  }
  jobInfo(job, `目标仓库：${owner}/${name}`);

  const repo = await client.ensureRepo({ owner, name, privateRepo, description: `由 SiteForge 部署：${site.name}` });
  if (privateRepo && !repo.private) {
    jobWarn(job, '目标仓库已存在且为公开仓库：本次不会改变它的可见性，源码与工作流仍会公开。'
      + '如需私有，请先在 GitHub 上把该仓库改为私有');
  }
  let branch = String(site.repo?.branch || repo.default_branch || 'main');
  if (branch === String(site.repo?.pagesBranch || 'gh-pages')) {
    jobWarn(job, `源码分支 ${branch} 与 Pages 分支相同，已自动改用 main`);
    branch = 'main';
  }
  const defaultBranch = repo.default_branch || '';
  if (defaultBranch && branch !== defaultBranch) {
    jobWarn(job, `当前部署分支 ${branch} 不是仓库默认分支 ${defaultBranch}。手动触发工作流需要工作流存在于默认分支`);
  }
  jobOk(job, `仓库已就绪（默认分支：${defaultBranch || '新建'}）`);

  const workflow = buildWorkflowYaml({ site, servers, branch });
  const workflowRel = workflowPath();
  jobInfo(job, `生成工作流：${workflowRel}`);
  // 后置命令会被原样写进工作流 YAML；公开仓库里出现密码/Token 等于直接泄露
  const looksSecret = /(?:password|passwd|pwd|token|secret|api[_-]?key|authorization|bearer)\s*[=:]|\bmysql\b[^\n]*\s-p\S|--password/i;
  const riskyServers = servers.filter((server) => looksSecret.test(String(server.postCommand || '')));
  if (riskyServers.length) {
    jobWarn(job, `注意：服务器「${riskyServers.map((s) => s.name || s.host).join('、')}」的部署后命令疑似包含密码或 Token。`
      + '该命令会被原样写入仓库工作流文件，公开仓库里等于公开凭据，建议改用 Secrets 环境变量');
  }

  // 先写 Secrets 再推送源码：否则 push 触发的 Actions 可能在 Secrets 就绪前开跑
  jobStep(job, '写入仓库 Secrets');
  const privateKeys = Object.fromEntries(servers.map((server) => [server.id, serverPrivateKey(server)]));
  const secretEntries = secretEntriesForServers(servers, privateKeys);
  await client.setSecrets(owner, name, secretEntries, (secretName) => jobInfo(job, `  ✓ ${secretName}`));
  jobOk(job, `已写入 ${Object.keys(secretEntries).length} 个 Secrets（SSH_HOST / PORT / USER / KEY / PATH）`);

  let pushed = false;
  let headSha = '';
  if (syncSource === 'workflow-only') {
    const ref = await client.getRef(owner, name, branch);
    if (!ref) {
      jobWarn(job, '仓库还是空的，改为推送工作流文件创建初始分支');
      const created = await client.pushSnapshot(owner, name, branch, [{ path: workflowRel, buffer: Buffer.from(workflow) }], 'chore: 添加 SiteForge 工作流', { onProgress: (m) => jobInfo(job, m) });
      headSha = created.sha || '';
      pushed = true;
    } else {
      headSha = ref;
      const existingFile = await client.getContent(owner, name, workflowRel, branch);
      const currentContent = existingFile?.content
        ? Buffer.from(existingFile.content, 'base64').toString('utf8')
        : '';
      if (currentContent === workflow) {
        jobInfo(job, '工作流内容没有变化，跳过提交');
      } else {
        const put = await client.putContent(owner, name, workflowRel, workflow, 'chore: 更新 SiteForge 工作流', branch);
        headSha = put?.commit?.sha || headSha;
        pushed = true;
        jobOk(job, '工作流文件已更新（仅同步工作流）');
      }
    }
  } else {
    jobStep(job, '同步站点源码到仓库');
    const scan = await sourceFileScan(site);
    const source = scan.files;
    const skipped = [];
    const files = [];
    for (const file of source) {
      if (file.size > 40 * 1024 * 1024) { skipped.push(file.rel); continue; }
      files.push({ path: file.rel, buffer: fs.readFileSync(file.abs) });
    }
    const sourceFilesWithoutWorkflow = filterSecretFiles(files, job, '源码');
    files.length = 0;
    files.push(...sourceFilesWithoutWorkflow);
    files.push({ path: workflowRel, buffer: Buffer.from(workflow) });
    if (skipped.length) jobWarn(job, `以下文件超过 40MB，已跳过：${skipped.slice(0, 5).join('、')}${skipped.length > 5 ? '…' : ''}`);
    if (scan.truncated) jobWarn(job, '源码文件数超过 8000，仅同步已扫描到的文件；请检查是否混入了依赖或缓存目录');
    if (scan.blocked.length) {
      jobWarn(job, `已按敏感文件规则跳过 ${scan.blocked.length} 个文件：${scan.blocked.slice(0, 8).join('、')}${scan.blocked.length > 8 ? '…' : ''}`);
    }
    jobInfo(job, `待同步文件：${files.length} 个`);
    const push = await client.pushSnapshot(owner, name, branch, files, `deploy(actions): ${new Date().toISOString()}`, {
      prune: false,
      onProgress: (m) => jobInfo(job, m),
    });
    pushed = !push.unchanged;
    if (pushed) headSha = push.sha || '';
    if (push.unchanged) jobInfo(job, '源码没有变化，直接使用已有提交');
    else jobOk(job, `源码已推送（${push.changed} 个文件，${push.sha.slice(0, 7)}）`);
  }

  let run = null;
  const startTime = Date.now();
  if (dispatch) {
    if (pushed) {
      if (!headSha) {
        try { headSha = (await client.getRef(owner, name, branch)) || ''; } catch { /* ignore */ }
      }
      jobStep(job, '等待本次推送触发 GitHub Actions 工作流');
      run = await waitForWorkflowRun(client, owner, name, startTime, job, headSha);
    }
    if (!run) {
      jobStep(job, '触发 GitHub Actions 工作流');
      const dispatchTime = Date.now();
      try {
        await client.dispatchWorkflow(owner, name, WORKFLOW_FILE, branch);
        jobOk(job, '已发送 workflow_dispatch 请求');
      } catch (e) {
        if (e instanceof GithubError && (e.status === 404 || e.status === 422)) {
          jobWarn(job, `无法手动触发（${e.message}）。若源码已推送，push 会自动触发工作流`);
          if (!pushed) throw e;
        } else {
          throw e;
        }
      }
      if (!headSha) {
        try { headSha = (await client.getRef(owner, name, branch)) || ''; } catch { /* ignore */ }
      }
      run = await waitForWorkflowRun(client, owner, name, dispatchTime, job, headSha);
    }
  }

  let conclusion = '';
  let runUrl = '';
  let runState = 'pending';
  let finalStatus = '';
  if (run) {
    jobInfo(job, `工作流运行：${run.html_url || `#${run.id}`}`);
    const finalRun = await waitForRunFinish(client, owner, name, run, job);
    conclusion = finalRun.conclusion || '';
    runUrl = finalRun.html_url || '';
    finalStatus = finalRun.status || '';
    runState = actionsRunState(finalRun);
    if (runState === 'pending') {
      jobWarn(job, '等待超时，工作流仍在运行。本次记为「已触发」，请到 Actions 页面查看最终结果');
    } else if (runState === 'success') {
      jobOk(job, 'Actions 构建与服务器部署成功');
    } else {
      jobError(job, `工作流结束，结论：${conclusion || '未知'}`);
    }
  } else if (pushed) {
    jobWarn(job, '未捕获到本次工作流运行，请到仓库 Actions 页面确认');
  }

  // 只有「工作流已完成且结论为 success」才算成功；未捕获到运行或等待超时记为 pending
  const success = runState === 'success';
  const status = runState === 'pending' ? 'pending' : (success ? 'success' : 'failed');
  await recordDeploy({
    site,
    mode: 'actions',
    status,
    summary: run
      ? (runState === 'pending' ? 'Actions 已触发，仍在运行' : `Actions 运行完成：${conclusion || finalStatus || '未知'}`)
      : (dispatch ? '已触发 GitHub Actions' : '已跳过工作流触发'),
    servers: servers.map((server) => ({ id: server.id, name: server.name, ok: success })),
    extra: {
      repo: { owner, name, branch, pagesBranch: site.repo?.pagesBranch || 'gh-pages', customDomain: site.repo?.customDomain || '' },
      url: runUrl,
      commit: run?.head_sha || '',
    },
  });

  if (runState === 'failed') {
    job.meta.recordedFailure = true;
    throw new Error(`GitHub Actions 部署失败（${conclusion || finalStatus || '未知'}），请查看运行日志：${runUrl}`);
  }

  return {
    mode: 'actions',
    repo: `${owner}/${name}`,
    branch,
    runUrl,
    conclusion: conclusion || (runState === 'pending' ? 'in_progress' : ''),
    state: runState,
    secrets: Object.keys(secretEntries).length,
    workflow: workflowRel,
  };
}
