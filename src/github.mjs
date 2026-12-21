/**
 * GitHub REST API 客户端：设备码登录、仓库快照推送、Pages、Actions 与 Secrets。
 * 只使用 Node 内置 https，支持自定义 API 地址与 IPv4 固定解析（改善境内网络）。
 */
import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import { sleep, gitBlobSha, HttpError } from './util.mjs';
import { encryptSecret } from './sealedbox.mjs';

const USER_AGENT = 'SiteForge/1.0';
const API_VERSION = '2022-11-28';

export class GithubError extends Error {
  constructor(status, message, data = null, path = '') {
    super(message);
    this.name = 'GithubError';
    this.status = status;
    this.data = data;
    this.path = path;
  }
}

function friendlyMessage(status, data, path) {
  const apiMessage = data && data.message ? String(data.message) : '';
  if (status === 401) return 'GitHub 登录已失效，请重新连接 GitHub 账号';
  if (status === 403 && /rate limit/i.test(apiMessage)) return 'GitHub API 频率已用尽，请稍后再试';
  if (status === 403 && /workflow/i.test(apiMessage)) return 'Token 缺少 workflow 权限，无法写入 GitHub Actions 工作流文件';
  if (status === 404) return path.startsWith('/repos/') ? '仓库不存在，或当前 Token 没有访问权限' : 'GitHub 资源不存在';
  if (status === 422 && /already exists/i.test(apiMessage)) return '仓库已存在';
  if (status === 409 && /Git Repository is empty/i.test(apiMessage)) return '仓库还是空的（Git Repository is empty）';
  return apiMessage ? `${apiMessage}（HTTP ${status}）` : `GitHub 请求失败（HTTP ${status}）`;
}

function requestOnce(url, { method = 'GET', headers = {}, body = null, timeout = 30000, lookup } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(
      typeof body === 'string' ? body : JSON.stringify(body),
      'utf8',
    );
    const req = client.request({
      method,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...headers,
      },
      timeout,
      ...(lookup ? { lookup } : {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        if (raw) {
          try { data = JSON.parse(raw); } catch { data = raw; }
        }
        resolve({ status: res.statusCode, headers: res.headers, data, raw });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求 GitHub 超时')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const RETRYABLE = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'EPIPE']);

export class GitHubClient {
  constructor(token, { apiBase = 'https://api.github.com', apiIp = '', webBase = 'https://github.com', webIp = '' } = {}) {
    this.token = token || '';
    this.apiBase = String(apiBase || 'https://api.github.com').replace(/\/+$/, '');
    this.apiIp = apiIp || '';
    this.webBase = String(webBase || 'https://github.com').replace(/\/+$/, '');
    this.webIp = webIp || '';
    this.user = null;
  }

  lookupFor(hostname) {
    if (hostname === 'api.github.com' && this.apiIp) return (_host, _opts, cb) => cb(null, this.apiIp, 4);
    if (hostname === 'github.com' && this.webIp) return (_host, _opts, cb) => cb(null, this.webIp, 4);
    return null;
  }

  url(path, base = this.apiBase) {
    return `${base}${path.startsWith('/') ? path : '/' + path}`;
  }

  async request(method, path, { body = null, allowStatus = [], raw = false } = {}) {
    const url = this.url(path);
    // 纵深防御：自定义 API 地址若不是 https，一律不带 Token，避免明文外泄
    const sendToken = Boolean(this.token) && url.toLowerCase().startsWith('https://');
    const headers = sendToken ? { Authorization: `Bearer ${this.token}` } : {};
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await requestOnce(url, {
          method,
          headers,
          body,
          lookup: this.lookupFor(new URL(url).hostname),
          timeout: 40000,
        });
        if (res.status >= 200 && res.status < 300) {
          return raw ? res : res.data;
        }
        if (res.status === 403 && res.headers['x-ratelimit-remaining'] === '0' && attempt < 2) {
          const reset = Number(res.headers['x-ratelimit-reset'] || 0) * 1000;
          const wait = Math.min(10000, Math.max(1000, reset - Date.now()));
          await sleep(wait);
          continue;
        }
        if (res.status === 429 || (res.status >= 500 && attempt < 2)) {
          await sleep(800 * (attempt + 1));
          continue;
        }
        if (res.status === 404 && allowStatus.includes(404)) return null;
        if (allowStatus.includes(res.status)) return res.data;
        throw new GithubError(res.status, friendlyMessage(res.status, res.data, path), res.data, path);
      } catch (e) {
        lastError = e;
        if (e instanceof GithubError) throw e;
        if (RETRYABLE.has(e.code) && attempt < 2) {
          await sleep(700 * (attempt + 1));
          continue;
        }
        throw new GithubError(0, `连接 GitHub 失败：${e.message}。可检查网络，或在设置中配置 GitHub API 地址/IP`, null, path);
      }
    }
    throw lastError || new GithubError(0, 'GitHub 请求失败', null, path);
  }

  async getUser() {
    const res = await this.request('GET', '/user', { raw: true });
    const scopes = String(res.headers['x-oauth-scopes'] || '');
    this.user = { ...res.data, scopes };
    return this.user;
  }

  async listRepos() {
    const repos = await this.request('GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
    return (repos || []).map((repo) => ({
      owner: repo.owner.login,
      name: repo.name,
      fullName: repo.full_name,
      private: repo.private,
      defaultBranch: repo.default_branch,
      hasPages: Boolean(repo.has_pages),
      pagesUrl: repo.has_pages ? `https://${repo.owner.login}.github.io/${repo.name}/` : '',
      pushedAt: repo.pushed_at,
    }));
  }

  async getRepo(owner, repo) {
    return this.request('GET', `/repos/${owner}/${repo}`, { allowStatus: [404] });
  }

  async createRepo({ name, privateRepo = false, description = '' }) {
    const data = await this.request('POST', '/user/repos', {
      body: {
        name,
        private: Boolean(privateRepo),
        description,
        // 空仓库无法使用 Git Data API；让 GitHub 直接生成首个提交，避免首次推送 409
        auto_init: true,
        has_issues: true,
        has_projects: false,
        has_wiki: false,
      },
    });
    return data;
  }

  async ensureRepo({ owner, name, privateRepo = false, description = '' }) {
    const existing = await this.getRepo(owner, name);
    if (existing) return existing;
    let created;
    try {
      created = await this.createRepo({ name, privateRepo, description });
    } catch (e) {
      if (e instanceof GithubError && e.status === 422 && /已存在|already exists/i.test(e.message)) {
        throw new GithubError(403, '同名仓库已存在，但当前 Token 无权访问。请检查 Token 权限，或换一个仓库名', null, '');
      }
      throw e;
    }
    await sleep(800);
    return created;
  }

  async getRef(owner, repo, branch) {
    try {
      const data = await this.request('GET', `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, { allowStatus: [404] });
      return data ? data.object.sha : null;
    } catch (e) {
      if (e.status === 409) return null;
      throw e;
    }
  }

  /** 仓库是否尚无任何提交；空仓库无法使用 Git Data API */
  async isRepoEmpty(owner, repo) {
    const data = await this.request('GET', `/repos/${owner}/${repo}/commits?per_page=1`, { allowStatus: [409] });
    return Boolean(data && !Array.isArray(data) && /Git Repository is empty/i.test(String(data.message || '')));
  }

  /** 用 Contents API 写入占位 README，为已存在的空仓库创建首个提交与默认分支 */
  async initializeRepo(owner, repo) {
    return this.request('PUT', `/repos/${owner}/${repo}/contents/README.md`, {
      body: {
        message: 'chore: 初始化 SiteForge 仓库',
        content: Buffer.from('# SiteForge\n\n此仓库由 SiteForge 自动初始化。\n', 'utf8').toString('base64'),
      },
    });
  }

  async getCommit(owner, repo, sha) {
    return this.request('GET', `/repos/${owner}/${repo}/git/commits/${sha}`);
  }

  async getTree(owner, repo, sha) {
    return this.request('GET', `/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
  }

  async createBlob(owner, repo, buffer) {
    const data = await this.request('POST', `/repos/${owner}/${repo}/git/blobs`, {
      body: { content: Buffer.from(buffer).toString('base64'), encoding: 'base64' },
    });
    return data.sha;
  }

  async createTree(owner, repo, tree, baseTree = null) {
    const data = await this.request('POST', `/repos/${owner}/${repo}/git/trees`, {
      body: { ...(baseTree ? { base_tree: baseTree } : {}), tree },
    });
    return data.sha;
  }

  async createCommit(owner, repo, { message, tree, parents = [] }) {
    const data = await this.request('POST', `/repos/${owner}/${repo}/git/commits`, {
      body: { message, tree, parents },
    });
    return data.sha;
  }

  async createRef(owner, repo, branch, sha) {
    return this.request('POST', `/repos/${owner}/${repo}/git/refs`, {
      body: { ref: `refs/heads/${branch}`, sha },
    });
  }

  async updateRef(owner, repo, branch, sha, force = false) {
    return this.request('PATCH', `/repos/${owner}/${repo}/git/refs/heads/${branch}`, {
      body: { sha, force },
    });
  }

  async getContent(owner, repo, filePath, ref) {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    return this.request('GET', `/repos/${owner}/${repo}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}${query}`, { allowStatus: [404] });
  }

  async putContent(owner, repo, filePath, content, message, branch) {
    const existing = await this.getContent(owner, repo, filePath, branch);
    const body = {
      message: message || 'chore: SiteForge 更新工作流',
      content: Buffer.from(String(content), 'utf8').toString('base64'),
      ...(branch ? { branch } : {}),
      ...(existing && existing.sha ? { sha: existing.sha } : {}),
    };
    return this.request('PUT', `/repos/${owner}/${repo}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}`, { body });
  }

  /**
   * 把一组文件同步到分支。
   * @param {Array<{path:string, buffer:Buffer, mode?:string}>} files
   * @returns {Promise<{sha:string, changed:number, deleted:number, unchanged:boolean}>}
   */
  async pushSnapshot(owner, repo, branch, files, message, options = {}) {
    const { prune = false, onProgress = () => {}, maxFileSize = 60 * 1024 * 1024 } = options;
    const local = new Map();
    for (const file of files) {
      const rel = String(file.path || '').replaceAll('\\', '/').replace(/^\/+/, '');
      if (!rel || rel.split('/').some((part) => part === '..')) continue;
      if (file.buffer.length > maxFileSize) {
        throw new Error(`文件 ${rel} 超过 ${Math.round(maxFileSize / 1024 / 1024)}MB，GitHub 无法接收`);
      }
      local.set(rel, file);
    }

    let headSha = await this.getRef(owner, repo, branch);
    if (!headSha && await this.isRepoEmpty(owner, repo)) {
      onProgress('仓库还是空的，先创建初始化提交…');
      await this.initializeRepo(owner, repo);
      headSha = await this.getRef(owner, repo, branch);
    }
    let baseTree = null;
    let remote = new Map();
    if (headSha) {
      const commit = await this.getCommit(owner, repo, headSha);
      baseTree = commit.tree.sha;
      const tree = await this.getTree(owner, repo, baseTree);
      if (tree.truncated && prune) {
        onProgress('警告：仓库文件过多，GitHub 返回的目录树被截断，本次不执行删除操作');
        prune = false;
      }
      for (const entry of tree.tree || []) {
        if (entry.type === 'blob' || entry.type === 'commit') remote.set(entry.path, entry);
      }
    }

    const changedFiles = [];
    for (const [rel, file] of local) {
      const remoteEntry = remote.get(rel);
      const sha = gitBlobSha(file.buffer);
      if (remoteEntry && remoteEntry.type === 'blob' && remoteEntry.sha === sha) continue;
      changedFiles.push({ rel, file, sha });
    }

    const deletes = [];
    if (prune) {
      for (const [rel, entry] of remote) {
        if (entry.type !== 'blob') continue;
        if (!local.has(rel)) deletes.push(rel);
      }
    }

    onProgress(`本地 ${local.size} 个文件，需上传 ${changedFiles.length} 个${deletes.length ? `，删除 ${deletes.length} 个` : ''}`);
    if (!changedFiles.length && !deletes.length) {
      return { sha: headSha, changed: 0, deleted: 0, unchanged: true };
    }

    const uploaded = new Map();
    let done = 0;
    const concurrency = 4;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, changedFiles.length) }, async () => {
      while (cursor < changedFiles.length) {
        const index = cursor;
        cursor += 1;
        const item = changedFiles[index];
        const blobSha = await this.createBlob(owner, repo, item.file.buffer);
        uploaded.set(item.rel, blobSha);
        done += 1;
        if (done % 10 === 0 || done === changedFiles.length) onProgress(`已上传 ${done}/${changedFiles.length} 个文件`);
      }
    });
    await Promise.all(workers);

    const treeEntries = [];
    for (const item of changedFiles) {
      const mode = item.file.mode === '100755' ? '100755' : '100644';
      treeEntries.push({ path: item.rel, mode, type: 'blob', sha: uploaded.get(item.rel) });
    }
    for (const rel of deletes) {
      const entry = remote.get(rel);
      treeEntries.push({ path: rel, mode: entry.mode || '100644', type: 'blob', sha: null });
    }

    const newTree = await this.createTree(owner, repo, treeEntries, baseTree);
    const commit = await this.createCommit(owner, repo, {
      message: message || 'chore: SiteForge 部署',
      tree: newTree,
      parents: headSha ? [headSha] : [],
    });

    if (headSha) await this.updateRef(owner, repo, branch, commit);
    else await this.createRef(owner, repo, branch, commit);

    return {
      sha: commit,
      changed: changedFiles.length,
      deleted: deletes.length,
      unchanged: false,
    };
  }

  /* ----------------------------- Pages ----------------------------- */

  async getPages(owner, repo) {
    return this.request('GET', `/repos/${owner}/${repo}/pages`, { allowStatus: [404] });
  }

  async enablePages(owner, repo, branch, path = '/') {
    const existing = await this.getPages(owner, repo);
    if (existing) {
      if (existing.source && existing.source.branch === branch) return existing;
      // 不再强制 legacy 构建：配合部署时推送的 .nojekyll，避免 Jekyll 忽略 _astro/ 等下划线目录
      return this.updatePages(owner, repo, { source: { branch, path } });
    }
    return this.request('POST', `/repos/${owner}/${repo}/pages`, {
      body: { source: { branch, path } },
    });
  }

  async updatePages(owner, repo, patch) {
    return this.request('PUT', `/repos/${owner}/${repo}/pages`, { body: patch, allowStatus: [404] });
  }

  async latestPagesBuild(owner, repo) {
    return this.request('GET', `/repos/${owner}/${repo}/pages/builds/latest`, { allowStatus: [404] });
  }

  /* ---------------------------- Actions ---------------------------- */

  async setSecret(owner, repo, name, value) {
    const key = await this.request('GET', `/repos/${owner}/${repo}/actions/secrets/public-key`);
    const encrypted = encryptSecret(String(value), key.key);
    return this.request('PUT', `/repos/${owner}/${repo}/actions/secrets/${encodeURIComponent(name)}`, {
      body: { encrypted_value: encrypted, key_id: key.key_id },
    });
  }

  async setSecrets(owner, repo, entries, onProgress = () => {}) {
    for (const [name, value] of Object.entries(entries)) {
      await this.setSecret(owner, repo, name, value);
      onProgress(name);
    }
  }

  async dispatchWorkflow(owner, repo, workflowFile, ref) {
    return this.request('POST', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, {
      body: { ref },
    });
  }

  async workflowRuns(owner, repo, workflowFile, branch) {
    const query = new URLSearchParams({ per_page: '10' });
    if (branch) query.set('branch', branch);
    const data = await this.request('GET', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?${query}`);
    return data.workflow_runs || [];
  }

  async run(owner, repo, runId) {
    return this.request('GET', `/repos/${owner}/${repo}/actions/runs/${runId}`);
  }

  async runJobs(owner, repo, runId) {
    const data = await this.request('GET', `/repos/${owner}/${repo}/actions/runs/${runId}/jobs?per_page=30`);
    return data.jobs || [];
  }
}

/* ------------------------------------------------------------------ */
/* 设备码登录                                                          */
/* ------------------------------------------------------------------ */

async function postForm(url, form, lookup = null) {
  const body = Buffer.from(new URLSearchParams(form).toString(), 'utf8');
  const res = await requestOnce(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': body.length,
    },
    body,
    lookup,
    timeout: 30000,
  });
  let data = res.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = {}; }
  }
  return { status: res.status, data: data || {} };
}

export async function startDeviceFlow({
  clientId,
  scope = process.env.SITEFORGE_GITHUB_SCOPE || 'repo workflow read:user',
  webBase = 'https://github.com',
  webIp = '',
}) {
  if (!clientId) throw new HttpError(400, '请先填写 GitHub OAuth App 的 Client ID');
  const lookup = webIp ? (_h, _o, cb) => cb(null, webIp, 4) : null;
  const { data } = await postForm(`${webBase}/login/device/code`, {
    client_id: clientId,
    scope,
  }, lookup);
  if (data.error) throw new HttpError(400, `GitHub 设备码申请失败：${data.error_description || data.error}`);
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://github.com/login/device',
    expiresIn: data.expires_in,
    interval: data.interval || 5,
  };
}

export async function pollDeviceFlow({ clientId, deviceCode, webBase = 'https://github.com', webIp = '' }) {
  const lookup = webIp ? (_h, _o, cb) => cb(null, webIp, 4) : null;
  const { data } = await postForm(`${webBase}/login/oauth/access_token`, {
    client_id: clientId,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  }, lookup);
  return {
    token: data.access_token || '',
    scope: data.scope || '',
    error: data.error || '',
    errorDescription: data.error_description || '',
  };
}
