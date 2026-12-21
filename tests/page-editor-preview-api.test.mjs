import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { PREVIEW_SANDBOX_CSP, CANVAS_SHELL_CSP } from '../src/page-editor/preview-policy.mjs';
import { snapshotSiteTree, diffSiteSnapshots, previewPaths } from '../src/page-editor/preview/workspace.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function rmDir(dir) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* Windows 句柄未释放时重试 */ }
  }
}

function assertSiteUnchanged(before, after, message = '站点目录在预览构建期间发生变化') {
  const diff = diffSiteSnapshots(before, after);
  assert.equal(diff.unchanged, true, `${message}：新增 ${JSON.stringify(diff.added)} 删除 ${JSON.stringify(diff.removed)} 修改 ${JSON.stringify(diff.modified)}`);
}

const BUILD_SCRIPT = `import fs from 'node:fs';
const page = fs.readFileSync('src/pages/index.astro', 'utf8');
const title = JSON.parse(fs.readFileSync('src/data/site.json', 'utf8')).title;
fs.mkdirSync('dist/css', { recursive: true });
fs.mkdirSync('dist/img', { recursive: true });
fs.mkdirSync('dist/about', { recursive: true });
fs.writeFileSync('dist/index.html', '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"></head><body><h1>' + title + '</h1><div id="page">' + page + '</div><img src="/img/pic.svg"></body></html>');
fs.writeFileSync('dist/css/app.css', 'body{background:url(/img/pic.svg)} .x{color:red}');
fs.copyFileSync('public/pic.svg', 'dist/img/pic.svg');
fs.writeFileSync('dist/about/index.html', '<h1>About preview</h1>');
fs.writeFileSync('dist/evil.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
fs.writeFileSync('dist/feed.xml', '<?xml version="1.0"?><rss/>');
fs.writeFileSync('dist/404.html', '<h1>custom-404</h1>');
fs.mkdirSync('dist/.GIT', { recursive: true });
fs.mkdirSync('dist/Node_Modules/pkg', { recursive: true });
fs.writeFileSync('dist/.GIT/config', 'PREVIEW_GIT_SECRET');
fs.writeFileSync('dist/Node_Modules/pkg/index.js', 'PREVIEW_NM_SECRET');
`;

const FAIL_BUILD_SCRIPT = `import fs from 'node:fs';
const page = fs.readFileSync('src/pages/index.astro', 'utf8');
if (page.includes('FAIL_BUILD')) {
  fs.mkdirSync('dist', { recursive: true });
  fs.writeFileSync('dist/index.html', 'partial-failed-output');
  process.exit(2);
}
const title = JSON.parse(fs.readFileSync('src/data/site.json', 'utf8')).title;
fs.mkdirSync('dist/css', { recursive: true });
fs.writeFileSync('dist/index.html', '<!doctype html><html><body><h1>' + title + '</h1><div id="page">' + page + '</div></body></html>');
fs.writeFileSync('dist/css/app.css', 'body{background:url(/img/pic.svg)}');
`;

function astroFiles({ packageJson, buildScript = BUILD_SCRIPT, buildCmdFile = 'build.mjs', withSiteDist = false }) {
  const files = {
    'package.json': packageJson || `${JSON.stringify({ name: 'preview-api-fixture', type: 'module', version: '0.1.0' }, null, 2)}\n`,
    'astro.config.mjs': 'export default {};\n',
    'build.mjs': buildScript,
    'src/pages/index.astro': '<!-- sf-contract:1 -->\n<section data-sf-block="home-hero" data-sf-block-type="hero">site-index-content</section>\n',
    'src/pages/about.astro': '<!-- sf-contract:1 -->\n<section data-sf-block="about-card" data-sf-block-type="about-card">site-about-content</section>\n',
    'src/data/site.json': `${JSON.stringify({ title: 'Preview API Site' }, null, 2)}\n`,
    'src/styles/global.css': ':root { --bg: #f7f3ec; --accent: #b45309; }\nbody{background:url(/img/pic.svg)}\n',
    'public/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'public/.GIT/config': 'PUBLIC_GIT_SECRET',
    'public/Node_Modules/pkg/index.js': 'PUBLIC_NM_SECRET',
    'public/secrets.json': 'PUBLIC_SECRETS_SECRET',
    'public/server.key': 'PUBLIC_KEY_SECRET',
    'public/.npmrc': 'PUBLIC_NPMRC_SECRET',
    'public/secrets/note.txt': 'PUBLIC_SECRETS_DIR_SECRET',
    'public/private/note.txt': 'PUBLIC_PRIVATE_DIR_SECRET',
    'node_modules/site-marker.txt': 'site-node-modules-untouched',
    'package-lock.json': `${JSON.stringify({ name: 'preview-api-fixture', lockfileVersion: 3, packages: {} }, null, 2)}\n`,
    '.env': 'SECRET_TOKEN=ghp_never_leak_preview\n',
    'secrets.json': '{"githubToken":"ghp_never_leak_secret"}\n',
    '.git/config': '[remote "origin"]\n\turl = https://user:supersecret@github.com/a/b.git\n',
    'README.md': '# fixture\n',
  };
  if (buildCmdFile !== 'build.mjs') {
    files[buildCmdFile] = buildScript;
    files['build.mjs'] = BUILD_SCRIPT;
  }
  if (withSiteDist) {
    files['dist/index.html'] = '<!doctype html><html><head><link rel="stylesheet" href="/official.css"></head><body><h1>official-site-output</h1></body></html>';
    files['dist/official.css'] = 'body{background:url(/official.svg)}';
    files['dist/evil.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    files['dist/feed.xml'] = '<?xml version="1.0"?><rss/>';
    files['dist/.GIT/config'] = 'OFFICIAL_GIT_SECRET';
    files['dist/Node_Modules/pkg/index.js'] = 'OFFICIAL_NM_SECRET';
    files['dist/secrets.json'] = 'OFFICIAL_SECRETS_SECRET';
    files['dist/server.key'] = 'OFFICIAL_KEY_SECRET';
    files['dist/.npmrc'] = 'OFFICIAL_NPMRC_SECRET';
    files['dist/secrets/note.txt'] = 'OFFICIAL_SECRETS_DIR_SECRET';
    files['dist/private/note.txt'] = 'OFFICIAL_PRIVATE_DIR_SECRET';
  }
  return files;
}

function staticFiles() {
  return {
    'index.html': '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"></head><body><h1>Static Official</h1></body></html>\n',
    'about.html': '<!doctype html><html><body><h1>Static About</h1></body></html>\n',
    'css/app.css': 'body{background:url(/pic.svg)} .static{color:green}\n',
    'pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'package.json': '{"name":"static-preview-fixture"}\n',
    'package-lock.json': '{"name":"static-preview-fixture","lockfileVersion":3}\n',
    'npm-shrinkwrap.json': '{"name":"static-preview-fixture","lockfileVersion":3}\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'yarn.lock': '# yarn lockfile static-preview-fixture\n',
    'bun.lock': '{}\n',
    'bun.lockb': 'bun-lockb-static-preview-fixture\n',
    'secrets.json': '{"token":"never_leak"}\n',
    'site.json': '{"title":"Static Meta Site","description":"meta"}\n',
    'assets/app.js': 'console.log("static-app");\n',
    'node_modules/static-marker.txt': 'static-node-modules-untouched',
    '.env': 'STATIC_SECRET=never_leak\n',
    'README.md': '# static readme\n',
  };
}

function hexoFiles() {
  return {
    '_config.yml': 'title: Hexo\n',
    'package.json': '{"dependencies":{"hexo":"^7"}}\n',
    'source/_posts/a.md': '# a\n',
    'themes/x/source/style.css': 'body{}\n',
  };
}

function makeRequest(port, method, urlPath, { headers = {}, body = undefined, rawBody = undefined, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    let payload = null;
    if (rawBody !== undefined) payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    else if (body !== undefined) payload = Buffer.from(JSON.stringify(body), 'utf8');
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders['Content-Length'] = payload.length;
      if (contentType && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        reqHeaders['Content-Type'] = contentType;
      }
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function startServer(t, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pe-pv-api-home-'));
  const tempRoots = [home];
  const siteDefs = [
    { id: 'site_build', name: '构建预览站点', files: astroFiles({ withSiteDist: true }), buildCmd: 'node build.mjs', outDir: 'dist', brandFile: 'src/data/site.json', linkWorkspaceNodeModules: false },
    { id: 'site_fail', name: '失败构建站点', files: astroFiles({ buildScript: FAIL_BUILD_SCRIPT }), buildCmd: 'node build.mjs', outDir: 'dist', brandFile: 'src/data/site.json' },
    { id: 'site_hang', name: '挂起构建站点', files: astroFiles({ buildScript: 'setTimeout(() => {}, 30000);\n', buildCmdFile: 'hang.mjs' }), buildCmd: 'node hang.mjs', outDir: 'dist', brandFile: 'src/data/site.json' },
    { id: 'site_deps', name: '缺依赖站点', files: astroFiles({ packageJson: '{"name":"deps-fixture","type":"module","dependencies":{"astro":"^5"}}\n' }), buildCmd: 'node build.mjs', packageManager: 'no-such-pkg-manager-xyz', outDir: 'dist', brandFile: 'src/data/site.json' },
    { id: 'site_symlink', name: '链接依赖站点', files: astroFiles({ packageJson: '{"name":"symlink-fixture","type":"module","dependencies":{"astro":"^5"}}\n' }), buildCmd: 'node build.mjs', packageManager: 'no-such-pkg-manager-xyz', outDir: 'dist', brandFile: 'src/data/site.json', linkWorkspaceNodeModules: true },
    { id: 'site_static', name: '静态站点', files: staticFiles(), buildCmd: '', outDir: 'dist', brandFile: '' },
    { id: 'site_hexo', name: 'Hexo 只读站点', files: hexoFiles(), buildCmd: '', outDir: 'public', brandFile: '' },
  ];
  const sites = [];
  const dirs = {};
  for (const def of siteDefs) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-pe-pv-api-${def.id}-`));
    tempRoots.push(dir);
    writeFiles(dir, def.files);
    dirs[def.id] = dir;
    sites.push({
      id: def.id, name: def.name, path: dir,
      templateId: '', brandFile: def.brandFile,
      contentDir: 'src/content/posts', mediaDir: 'public/img', outDir: def.outDir,
      packageManager: def.packageManager || 'npm', buildCmd: def.buildCmd, repo: {},
    });
    if (def.linkWorkspaceNodeModules) {
      // 在工作区预置指向站点 node_modules 的目录联接，验证构建前预检拒绝且不跟随
      const paths = previewPaths(def.id, { homeDir: home });
      fs.mkdirSync(paths.workspaceDir, { recursive: true });
      fs.symlinkSync(path.join(dir, 'node_modules'), path.join(paths.workspaceDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    }
  }
  if (typeof options.preSpawn === 'function') await options.preSpawn({ home, dirs, sites });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    version: 1, activeSiteId: 'site_build', sites, servers: [], github: {}, settings: {}, history: [],
  }, null, 2));
  const portBase = 49000 + Math.floor(Math.random() * 1500);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, SITEFORGE_HOME: home, SITEFORGE_PORT: String(portBase), SITEFORGE_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  let port = 0;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !port) {
    const m = output.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
    if (m) port = Number(m[1]);
    else await tick(80);
  }
  if (!port) {
    try { child.kill(); } catch { /* ignore */ }
    for (const dir of tempRoots) rmDir(dir);
    throw new Error(`服务未在 20 秒内启动：${output.slice(-600)}`);
  }
  const app = await makeRequest(port, 'GET', '/');
  const token = (app.body.match(/name="siteforge-token" content="([^"]+)"/) || [])[1];
  assert.ok(token, '应能从页面读出会话令牌');
  t.after(async () => {
    try { child.kill(); } catch { /* ignore */ }
    await tick(250);
    for (const dir of tempRoots) rmDir(dir);
  });
  return {
    port, envPort: portBase, token, home, dirs, sites, auth: { 'x-siteforge-token': token },
    homeOf: (id) => dirs[id],
    previewPathsOf: (id) => previewPaths(id, { homeDir: home }),
  };
}

async function acquireLock(app, siteId, clientId = 'client-1', tabId = 'tab-1') {
  const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth, body: { op: 'acquire', clientId, tabId, holderLabel: clientId },
  });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.granted, true, res.body);
  return res.json;
}

async function waitJob(app, jobId, timeoutMs = 20000) {
  let detail = null;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const res = await makeRequest(app.port, 'GET', `/api/jobs/${jobId}?since=0`, { headers: app.auth });
    assert.equal(res.status, 200, res.body);
    detail = res.json.job;
    if (detail.status !== 'running') return detail;
    await tick(40);
  }
  assert.fail(`任务 ${jobId} 未在 ${timeoutMs}ms 内结束：${JSON.stringify(detail)}`);
}

async function submitPreview(app, siteId, lockId, request, extra = {}) {
  const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/preview-build`, {
    headers: { ...app.auth, ...extra.headers },
    body: { lockId, ...request },
  });
  return res;
}

function draftPage(marker) {
  return '<!-- sf-contract:1 -->\n<section data-sf-block="home-hero" data-sf-block-type="hero">' + marker + '</section>\n';
}

/* ================================================================== */
/* 1. 安全/权限/请求校验基线                                           */
/* ================================================================== */

test('API 预览基线：鉴权/Host/Origin/JSON、只读层级 403、写锁 409、请求校验 400/403/413、未知任务 404', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_build';
  const buildUrl = `/api/page-editor/sites/${siteId}/preview-build`;
  // 未授权
  for (const [method, url, body] of [
    ['POST', buildUrl, {}],
    ['POST', `${buildUrl}/job_x/cancel`, {}],
    ['GET', `/api/page-editor/sites/${siteId}/previews`, undefined],
  ]) {
    const res = await makeRequest(app.port, method, url, { headers: { 'Content-Type': 'application/json' }, ...(body ? { body } : {}) });
    assert.equal(res.status, 401, `${method} ${url} 无令牌应 401`);
    assert.equal(res.json?.code, 'SESSION_INVALID');
  }
  // 坏 Origin / 坏 Host / 非 JSON
  const badOrigin = await makeRequest(app.port, 'POST', buildUrl, { headers: { ...app.auth, Origin: 'http://evil.example' }, body: {} });
  assert.equal(badOrigin.status, 403);
  const badHostApi = await makeRequest(app.port, 'POST', buildUrl, { headers: { ...app.auth, Host: 'evil.example' }, body: {} });
  assert.equal(badHostApi.status, 403);
  const badHostPreview = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/0123456789abcdef/`, { headers: { Host: 'evil.example' } });
  assert.equal(badHostPreview.status, 403);
  const nonJson = await makeRequest(app.port, 'POST', buildUrl, { headers: { ...app.auth, 'Content-Type': 'text/plain' }, rawBody: '{}', contentType: null });
  assert.equal(nonJson.status, 415);
  // previews 列表无需写锁
  const list0 = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth });
  assert.equal(list0.status, 200);
  assert.deepEqual(list0.json.previews, []);
  assert.deepEqual(list0.json.retention, { maxPreviews: 2 });
  // 未知站点
  const unknownSite = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_nope/preview-build', { headers: app.auth, body: { requestId: 'r1', pageId: 'p', files: [] } });
  assert.equal(unknownSite.status, 404);
  assert.equal(unknownSite.json.code, 'SITE_NOT_FOUND');
  const unknownList = await makeRequest(app.port, 'GET', '/api/page-editor/sites/site_nope/previews', { headers: app.auth });
  assert.equal(unknownList.status, 404);
  // 写锁校验：无 lockId / 错误 lockId → 409 LOCK_LOST
  for (const extraBody of [{}, { lockId: 'lock_wrong' }]) {
    const res = await makeRequest(app.port, 'POST', buildUrl, {
      headers: app.auth,
      body: { requestId: 'req-lock-fail', pageId: 'page:src/pages/index.astro', files: [], ...extraBody },
    });
    assert.equal(res.status, 409, res.body);
    assert.equal(res.json.code, 'LOCK_LOST');
  }
  const lock = await acquireLock(app, siteId);
  // 只读层级 L3（hexo）→ 403 LEVEL_READ_ONLY
  const hexoLock = await acquireLock(app, 'site_hexo', 'hexo-client');
  const readOnlyRes = await submitPreview(app, 'site_hexo', hexoLock.lockId, { requestId: 'req-hexo', pageId: 'page:x', files: [] });
  assert.equal(readOnlyRes.status, 403, readOnlyRes.body);
  assert.equal(readOnlyRes.json.code, 'LEVEL_READ_ONLY');
  // 请求字段校验
  const badCases = [
    [{ ...{ requestId: 'ok', pageId: 'page:src/pages/index.astro', files: [] }, evil: 1 }, 400, 'UNKNOWN_FIELD'],
    [{ requestId: '', pageId: 'page:src/pages/index.astro', files: [] }, 400, 'INVALID_REQUEST_ID'],
    [{ requestId: 'bad id', pageId: 'page:src/pages/index.astro', files: [] }, 400, 'INVALID_REQUEST_ID'],
    [{ requestId: 'req-x1', files: [] }, 400, 'INVALID_PAGE_ID'],
    [{ requestId: 'req-x2', pageId: '', files: [] }, 400, 'INVALID_PAGE_ID'],
    [{ requestId: 'req-x3', pageId: 'page:x', files: 'not-array' }, 400, 'INVALID_FILES'],
    [{ requestId: 'req-x4', pageId: 'page:x', files: [{ rel: '../escape.astro', content: 'x' }] }, 400, 'PATH_INVALID'],
    [{ requestId: 'req-x5', pageId: 'page:x', files: [{ rel: '.env', content: 'x' }] }, 403, 'PATH_FORBIDDEN'],
    [{ requestId: 'req-x6', pageId: 'page:x', files: [{ rel: 'package.json', content: 'x' }] }, 403, 'PATH_FORBIDDEN'],
    [{ requestId: 'req-x7', pageId: 'page:x', files: [{ rel: 'src/pages/x.astro', content: 'x'.repeat(256 * 1024 + 1) }] }, 413, 'DRAFT_TOO_LARGE'],
    [{ requestId: 'req-x8', pageId: 'page:x', files: Array.from({ length: 31 }, (_v, i) => ({ rel: `src/pages/p${i}.astro`, content: 'x' })) }, 400, 'TOO_MANY_DRAFTS'],
    [{ requestId: 'req-x9', pageId: 'page:x', files: [{ rel: 'src/pages/x.astro', content: 'x', extra: 1 }] }, 400, 'INVALID_FIELD'],
  ];
  for (const [body, status, code] of badCases) {
    const res = await makeRequest(app.port, 'POST', buildUrl, { headers: app.auth, body: { lockId: lock.lockId, ...body } });
    assert.equal(res.status, status, `${JSON.stringify(body).slice(0, 80)} → ${res.body}`);
    assert.equal(res.json.code, code);
  }
  // 取消未知任务（先归属校验→404；缺锁对已存在任务→LOCK_LOST 在取消测试中验证）
  const unknownJob = await makeRequest(app.port, 'POST', `${buildUrl}/job_nope/cancel`, { headers: app.auth, body: { lockId: lock.lockId } });
  assert.equal(unknownJob.status, 404);
  assert.equal(unknownJob.json.code, 'PREVIEW_JOB_NOT_FOUND');
  // 未实现的 drafts 仍 404（templates 已于 Phase 4A 实现，已移除 templates 占位）
  for (const [method, url, body] of [
    ['POST', `/api/page-editor/sites/${siteId}/drafts`, {}],
  ]) {
    const res = await makeRequest(app.port, method, url, { headers: app.auth, ...(body ? { body } : {}) });
    assert.equal(res.status, 404, `${method} ${url} 应未实现`);
  }
  // 所有失败的预览请求都不应产生预览/写站点
  const afterList = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth });
  assert.equal(afterList.json.previews.length, 0);
  assert.equal(fs.existsSync(app.previewPathsOf(siteId).previewsDir), false);
});

/* ================================================================== */
/* 2. 成功发布 + 路由安全 + 站点零改动 + 幂等 + jobs 过滤              */
/* ================================================================== */

test('API 预览全链路：成功发布/草稿生效/preview 路由 CSP 与改写/目录与 404 回落/路径安全/站点零写入/幂等/jobs 过滤/既有 preview 不变', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_build';
  const siteDir = app.homeOf(siteId);
  const lock = await acquireLock(app, siteId);
  const before = snapshotSiteTree(siteDir);
  const configBefore = fs.readFileSync(path.join(app.home, 'config.json'), 'utf8');
  const base = `/api/page-editor/sites/${siteId}`;

  const draftContent = draftPage('DRAFT-API-MARKER-1');
  const submit = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-pv-1',
    pageId: 'page:src/pages/index.astro',
    files: [
      { rel: 'src/pages/index.astro', content: draftContent },
      { rel: 'src/styles/global.css', content: ':root { --bg: #fff; }\n/* draft css */\n' },
    ],
  });
  assert.equal(submit.status, 200, submit.body);
  assert.equal(submit.json.ok, true);
  assert.equal(submit.json.reused, false);
  assert.match(submit.json.jobId, /^job_/);
  assert.equal(submit.json.previewId, null);
  // 幂等重放（同 requestId 返回同一 jobId）
  const replay = await submitPreview(app, siteId, 'lock_wrong_or_lost', {
    requestId: 'api-pv-1', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(replay.status, 200, replay.body);
  assert.equal(replay.json.jobId, submit.json.jobId);
  assert.equal(replay.json.reused, true);

  const job = await waitJob(app, submit.json.jobId);
  assert.equal(job.status, 'success', JSON.stringify(job));
  assert.equal(job.type, 'preview-build');
  assert.equal(job.errorCode, '');
  assert.equal(job.origin, 'page-editor');
  const result = job.result;
  assert.match(result.previewId, /^[0-9a-f]{16}$/);
  assert.equal(result.previewUrl, `/page-editor-preview/${siteId}/${result.previewId}/`);
  assert.equal(result.pagePath, '');
  assert.equal(result.pageId, 'page:src/pages/index.astro');
  assert.ok(result.files >= 7);
  assert.ok(result.size > 0);
  assert.ok(result.duration >= 0);
  assert.ok(Date.parse(result.builtAt) > 0);
  const logText = job.logs.map((l) => l.text).join('\n');
  for (const stage of ['[预览] 1/5 同步工作区', '[预览] 2/5 准备依赖', '[预览] 3/5 生成构建', '[预览] 4/5 校验产物', '[预览] 5/5 发布预览']) {
    assert.ok(logText.includes(stage), `日志缺少阶段 ${stage}`);
  }
  const previewId = result.previewId;
  const previewBase = `/page-editor-preview/${siteId}/${previewId}`;

  // 预览列表
  const list = await makeRequest(app.port, 'GET', `${base}/previews`, { headers: app.auth });
  assert.equal(list.status, 200);
  assert.equal(list.json.previews.length, 1);
  const item = list.json.previews[0];
  assert.equal(item.previewId, previewId);
  assert.equal(item.previewUrl, result.previewUrl);
  assert.equal(item.files, result.files);
  assert.equal('outDir' in item, false, '列表不得暴露产物目录');
  assert.equal(list.body.includes(app.home), false);
  assert.equal(list.body.includes(siteDir), false);

  // 站点零写入（源文件 + node_modules + package.json + lockfile + 既有 dist 全部不变）
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
  assert.equal(fs.readFileSync(path.join(app.home, 'config.json'), 'utf8'), configBefore, '预览构建不得更新 config.json（站点 lastBuildAt 等）');
  assert.equal(fs.readFileSync(path.join(siteDir, 'dist/index.html'), 'utf8').includes('official-site-output'), true);
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8').includes('site-index-content'), true);

  // 预览路由（无令牌）：HTML/CSP/改写/草稿
  const html = await makeRequest(app.port, 'GET', `${previewBase}/`);
  assert.equal(html.status, 200, html.body);
  assert.equal(html.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  assert.equal(String(html.headers['cache-control']), 'no-store');
  assert.equal(String(html.headers['x-content-type-options']), 'nosniff');
  assert.equal(String(html.headers['referrer-policy']), 'no-referrer');
  assert.equal(html.headers['cross-origin-resource-policy'], undefined);
  assert.ok(html.body.includes('DRAFT-API-MARKER-1'));
  assert.ok(html.body.includes(`href="${previewBase}/css/app.css"`));
  assert.ok(html.body.includes(`src="${previewBase}/img/pic.svg"`));
  assert.equal(html.body.includes('href="/css/app.css"'), false);
  // CSS：根路径改写、无 CSP
  const css = await makeRequest(app.port, 'GET', `${previewBase}/css/app.css`);
  assert.equal(css.status, 200);
  assert.match(String(css.headers['content-type']), /text\/css/);
  assert.ok(css.body.includes(`url(${previewBase}/img/pic.svg)`));
  assert.equal(css.headers['content-security-policy'], undefined);
  // SVG / XML 带 sandbox CSP
  for (const name of ['img/pic.svg', 'evil.svg', 'feed.xml']) {
    const res = await makeRequest(app.port, 'GET', `${previewBase}/${name}`);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers['content-security-policy'], PREVIEW_SANDBOX_CSP, `${name} 应有 sandbox CSP`);
    assert.doesNotMatch(String(res.headers['content-security-policy']), /allow-same-origin|allow-top-navigation/);
  }
  // 目录回落 index.html（带/不带尾斜杠）
  for (const urlPath of [`${previewBase}/about/`, `${previewBase}/about`]) {
    const about = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(about.status, 200, urlPath);
    assert.ok(about.body.includes('About preview'));
  }
  // 不存在 → 404.html 回落（带 sandbox CSP）
  const missing = await makeRequest(app.port, 'GET', `${previewBase}/nope`);
  assert.equal(missing.status, 404);
  assert.ok(missing.body.includes('custom-404'));
  assert.equal(missing.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  // 预览路径安全：敏感文件/源文件/穿越/跨站点/伪 ID/坏站点/畸形路径
  for (const urlPath of [
    `${previewBase}/.env`,
    `${previewBase}/secrets.json`,
    `${previewBase}/.git/config`,
    `${previewBase}/package.json`,
    `${previewBase}/src/pages/index.astro`,
    `${previewBase}/..%2f..%2fpackage.json`,
    `${previewBase}/%2e%2e/%2e%2e/package.json`,
    `${previewBase}/css/..%2f..%2fpackage.json`,
    `${previewBase}/.siteforge/x`,
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.ok([403, 404].includes(res.status), `${urlPath} 应被拒绝，实际 ${res.status}`);
    assert.equal(res.body.includes('ghp_never_leak'), false);
    assert.equal(res.body.includes('supersecret'), false);
    assert.equal(res.body.includes('SECRET_TOKEN'), false);
  }
  const wrongSite = await makeRequest(app.port, 'GET', `/page-editor-preview/site_static/${previewId}/`);
  assert.equal(wrongSite.status, 404);
  const unknownPreview = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/0123456789abcdef/`);
  assert.equal(unknownPreview.status, 404);
  const badPreviewId = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/zzz/`);
  assert.equal(badPreviewId.status, 404);
  const malformed = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}`);
  assert.equal(malformed.status, 404);

  // 既有 /preview 行为与安全头不变（站点的正式 dist 未被预览构建触碰）
  const official = await makeRequest(app.port, 'GET', `/preview/${siteId}/`);
  assert.equal(official.status, 200);
  assert.equal(official.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  assert.ok(official.body.includes('official-site-output'));
  assert.ok(official.body.includes(`href="/preview/${siteId}/official.css"`));
  const officialBlocked = await makeRequest(app.port, 'GET', `/preview/${siteId}/.git/config`);
  assert.equal(officialBlocked.status, 404);
  assert.equal(officialBlocked.body.includes('supersecret'), false);
  const officialSvg = await makeRequest(app.port, 'GET', `/preview/${siteId}/evil.svg`);
  assert.equal(officialSvg.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  const asset = await makeRequest(app.port, 'GET', `/site-assets/${siteId}/pic.svg`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers['content-security-policy'], 'sandbox');

  // jobs 展示隔离：/api/jobs 与 /api/bootstrap 过滤 preview-build；/api/jobs/:id 仍可取
  const jobsList = await makeRequest(app.port, 'GET', '/api/jobs', { headers: app.auth });
  assert.equal(jobsList.status, 200);
  assert.equal(jobsList.json.jobs.some((j) => j.id === submit.json.jobId), false, '/api/jobs 应过滤预览任务');
  const boot = await makeRequest(app.port, 'GET', '/api/bootstrap', { headers: app.auth });
  assert.equal(boot.status, 200);
  assert.equal(boot.json.jobs.some((j) => j.id === submit.json.jobId), false, '/api/bootstrap jobs 应过滤预览任务');
  const jobDetail = await makeRequest(app.port, 'GET', `/api/jobs/${submit.json.jobId}`, { headers: app.auth });
  assert.equal(jobDetail.status, 200);
  assert.equal(jobDetail.json.job.id, submit.json.jobId);
  assert.equal(jobDetail.json.job.status, 'success');
  assert.equal(jobDetail.json.job.result.previewId, previewId);
});

/* ================================================================== */
/* 3. 保留最近 2 个、构建失败保留旧预览                                 */
/* ================================================================== */

test('API 预览保留最近 2 个（旧预览 URL 失效）；构建失败/取消不发布且旧预览保留、错误码与零写入', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_build';
  const lock = await acquireLock(app, siteId);
  const before = snapshotSiteTree(app.homeOf(siteId));
  const ids = [];
  for (let i = 1; i <= 3; i += 1) {
    const sub = await submitPreview(app, siteId, lock.lockId, {
      requestId: `api-ret-${i}`, pageId: 'page:src/pages/index.astro',
      files: [{ rel: 'src/pages/index.astro', content: draftPage(`RETENTION-${i}`) }],
    });
    assert.equal(sub.status, 200, sub.body);
    const job = await waitJob(app, sub.json.jobId);
    assert.equal(job.status, 'success', JSON.stringify(job));
    ids.push(job.result.previewId);
  }
  const list = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth });
  assert.equal(list.json.previews.length, 2);
  assert.deepEqual(list.json.previews.map((p) => p.previewId), [ids[2], ids[1]]);
  const oldUrl = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/${ids[0]}/`);
  assert.equal(oldUrl.status, 404, '被淘汰的旧预览路由应 404');
  for (const id of [ids[1], ids[2]]) {
    const res = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/${id}/`);
    assert.equal(res.status, 200);
  }
  assert.equal(fs.existsSync(path.join(app.previewPathsOf(siteId).previewsDir, ids[0])), false);
  assertSiteUnchanged(before, snapshotSiteTree(app.homeOf(siteId)));

  // 构建失败：不发布，旧预览保留
  const failSite = 'site_fail';
  const failLock = await acquireLock(app, failSite);
  const failBefore = snapshotSiteTree(app.homeOf(failSite));
  const okSub = await submitPreview(app, failSite, failLock.lockId, {
    requestId: 'api-fail-ok', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(okSub.status, 200, okSub.body);
  const okJob = await waitJob(app, okSub.json.jobId);
  assert.equal(okJob.status, 'success', JSON.stringify(okJob));
  const oldId = okJob.result.previewId;
  const failSub = await submitPreview(app, failSite, failLock.lockId, {
    requestId: 'api-fail-1', pageId: 'page:src/pages/index.astro',
    files: [{ rel: 'src/pages/index.astro', content: draftPage('FAIL_BUILD') }],
  });
  assert.equal(failSub.status, 200, failSub.body);
  const failJob = await waitJob(app, failSub.json.jobId);
  assert.equal(failJob.status, 'error');
  assert.equal(failJob.errorCode, 'BUILD_FAILED');
  assert.match(failJob.error, /构建失败/);
  assert.equal(failJob.result, null);
  const failList = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${failSite}/previews`, { headers: app.auth });
  assert.equal(failList.json.previews.length, 1);
  assert.equal(failList.json.previews[0].previewId, oldId);
  const oldPreview = await makeRequest(app.port, 'GET', `/page-editor-preview/${failSite}/${oldId}/`);
  assert.equal(oldPreview.status, 200, '失败构建后旧预览仍可用');
  assert.ok(oldPreview.body.includes('Preview API Site'));
  assert.equal(fs.existsSync(path.join(app.previewPathsOf(failSite).workspaceDir, 'package.json')), true, '构建失败保留工作区');
  assertSiteUnchanged(failBefore, snapshotSiteTree(app.homeOf(failSite)));
  assert.equal(fs.readdirSync(app.previewPathsOf(failSite).previewsDir).some((n) => n.startsWith('.sf-publish-')), false);
  // 失败结果不进入 /api/jobs 列表（仍是 preview-build 任务），但 /api/jobs/:id 可取
  const jobsList = await makeRequest(app.port, 'GET', '/api/jobs', { headers: app.auth });
  assert.equal(jobsList.json.jobs.some((j) => j.id === failSub.json.jobId), false);
  const failDetail = await makeRequest(app.port, 'GET', `/api/jobs/${failSub.json.jobId}`, { headers: app.auth });
  assert.equal(failDetail.status, 200);
  assert.equal(failDetail.json.job.status, 'error');
  assert.equal(failDetail.json.job.errorCode, 'BUILD_FAILED');
});

/* ================================================================== */
/* 4. 取消与并发互斥                                                   */
/* ================================================================== */

test('API 预览取消与互斥：任务锁/租约互斥（preview vs preview/build/save）、取消需写锁、取消后不发布且可再次发起', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_hang';
  const siteDir = app.homeOf(siteId);
  const lock = await acquireLock(app, siteId);
  const before = snapshotSiteTree(siteDir);
  const base = `/api/page-editor/sites/${siteId}`;
  const sub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-hang-1', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(sub.status, 200, sub.body);
  const jobId = sub.json.jobId;
  // 等任务进入构建阶段（任务锁/租约已占位）
  let runningDetail = null;
  const reached = await (async () => {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const res = await makeRequest(app.port, 'GET', `/api/jobs/${jobId}?since=0`, { headers: app.auth });
      runningDetail = res.json.job;
      if (runningDetail.logs.some((l) => l.text.includes('生成构建'))) return true;
      await tick(40);
    }
    return false;
  })();
  assert.equal(reached, true, JSON.stringify(runningDetail));
  // 并发预览：不同 requestId → 409 SITE_BUSY
  const second = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-hang-2', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(second.status, 409, second.body);
  assert.equal(second.json.code, 'SITE_BUSY');
  // SiteForge 正式构建任务与预览任务互斥 → 409 SITE_BUSY
  const siteBuild = await makeRequest(app.port, 'POST', '/api/build', { headers: app.auth, body: { siteId } });
  assert.equal(siteBuild.status, 409, siteBuild.body);
  assert.equal(siteBuild.json.code, 'SITE_BUSY');
  // 保存短写操作与任务互斥（租约）→ 409 SITE_BUSY，零写入
  const read = await makeRequest(app.port, 'POST', `${base}/files/read`, { headers: app.auth, body: { paths: ['src/pages/index.astro'] } });
  assert.equal(read.status, 200, read.body);
  const idxFile = read.json.files[0];
  const saveDuring = await makeRequest(app.port, 'POST', `${base}/save`, {
    headers: app.auth,
    body: {
      requestId: 'api-hang-save', lockId: lock.lockId,
      files: [{ rel: 'src/pages/index.astro', content: idxFile.content.replace('site-index-content', 'SAVE-DURING-PREVIEW'), baseline: { sha256: idxFile.sha256, size: idxFile.size } }],
    },
  });
  assert.equal(saveDuring.status, 409, saveDuring.body);
  assert.equal(saveDuring.json.code, 'SITE_BUSY');
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8').includes('site-index-content'), true);
  // 取消：缺锁/错锁 → 409 LOCK_LOST；正确写锁 → 200
  const cancelNoLock = await makeRequest(app.port, 'POST', `${base}/preview-build/${jobId}/cancel`, { headers: app.auth, body: {} });
  assert.equal(cancelNoLock.status, 409, cancelNoLock.body);
  assert.equal(cancelNoLock.json.code, 'LOCK_LOST');
  const cancelWrongLock = await makeRequest(app.port, 'POST', `${base}/preview-build/${jobId}/cancel`, { headers: app.auth, body: { lockId: 'lock_wrong' } });
  assert.equal(cancelWrongLock.status, 409);
  assert.equal(cancelWrongLock.json.code, 'LOCK_LOST');
  const canceled = await makeRequest(app.port, 'POST', `${base}/preview-build/${jobId}/cancel`, { headers: app.auth, body: { lockId: lock.lockId } });
  assert.equal(canceled.status, 200, canceled.body);
  assert.equal(canceled.json.ok, true);
  assert.equal(canceled.json.jobId, jobId);
  assert.equal(canceled.json.canceled, true);
  assert.equal(canceled.json.status, 'canceled');
  // 等取消收尾：errorCode=CANCELED、任务锁释放
  let canceledDetail = null;
  const doneCancel = await (async () => {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const res = await makeRequest(app.port, 'GET', `/api/jobs/${jobId}?since=0`, { headers: app.auth });
      canceledDetail = res.json.job;
      const state = await makeRequest(app.port, 'GET', `${base}/state`, { headers: app.auth });
      if (canceledDetail.status === 'canceled' && canceledDetail.errorCode === 'CANCELED' && state.json.task.busy === false) return true;
      await tick(50);
    }
    return false;
  })();
  assert.equal(doneCancel, true, JSON.stringify(canceledDetail));
  assert.equal(canceledDetail.status, 'canceled');
  assert.equal(canceledDetail.errorCode, 'CANCELED');
  assert.equal(canceledDetail.result, null);
  assert.match(canceledDetail.logs.map((l) => l.text).join('\n'), /取消|CANCELED/);
  // 取消不发布、保留旧预览（此前无预览→列表为空）、保留工作区、站点零改动
  const listAfterCancel = await makeRequest(app.port, 'GET', `${base}/previews`, { headers: app.auth });
  assert.equal(listAfterCancel.json.previews.length, 0);
  assert.equal(fs.existsSync(path.join(app.previewPathsOf(siteId).workspaceDir, 'src/pages/index.astro')), true, '取消后工作区保留');
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
  // 取消后可再次发起预览（任务锁已释放）；再次取消确认清理
  const again = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-hang-3', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(again.status, 200, again.body);
  const canceled2 = await makeRequest(app.port, 'POST', `${base}/preview-build/${again.json.jobId}/cancel`, { headers: app.auth, body: { lockId: lock.lockId } });
  assert.equal(canceled2.status, 200, canceled2.body);
  assert.equal(canceled2.json.canceled, true);
  // 跨站点取消：site_build 的锁不能取消 site_hang 的任务 / 用错站点路径查询任务 → 404
  const otherLock = await acquireLock(app, 'site_build', 'other-client');
  const crossCancel = await makeRequest(app.port, 'POST', `/api/page-editor/sites/site_build/preview-build/${again.json.jobId}/cancel`, { headers: app.auth, body: { lockId: otherLock.lockId } });
  assert.equal(crossCancel.status, 404);
  assert.equal(crossCancel.json.code, 'PREVIEW_JOB_NOT_FOUND');
  // 等第二次取消收尾，释放任务锁
  await (async () => {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const state = await makeRequest(app.port, 'GET', `${base}/state`, { headers: app.auth });
      if (state.json.task.busy === false) return true;
      await tick(50);
    }
    return false;
  })();
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
});

/* ================================================================== */
/* 5. 依赖失败 DEPS_UNAVAILABLE / 链接拒绝                             */
/* ================================================================== */

test('API 依赖失败：DEPS_UNAVAILABLE（缺依赖/安装失败）保留工作区可重试、站点零写入；node_modules 链接 junction 拒绝且不安装', async (t) => {
  const app = await startServer(t);
  // —— 缺依赖（包管理器不存在，快速失败且不联网）——
  const siteId = 'site_deps';
  const siteDir = app.homeOf(siteId);
  const lock = await acquireLock(app, siteId);
  const before = snapshotSiteTree(siteDir);
  const sub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-deps-1', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(sub.status, 200, sub.body);
  const job = await waitJob(app, sub.json.jobId);
  assert.equal(job.status, 'error');
  assert.equal(job.errorCode, 'DEPS_UNAVAILABLE');
  assert.match(job.error, /预览工作区的依赖未准备成功/);
  assert.match(job.error, /页面编辑器不会写入站点/);
  assert.match(job.logs.map((l) => l.text).join('\n'), /DEPS_UNAVAILABLE/);
  const depsFile = app.previewPathsOf(siteId).depsFile;
  assert.equal(fs.existsSync(depsFile), true);
  const record = JSON.parse(fs.readFileSync(depsFile, 'utf8'));
  assert.equal(record.ok, false);
  assert.ok(record.depsKey);
  assert.ok(record.error);
  assert.equal(record.manager, 'no-such-pkg-manager-xyz');
  // 工作区保留（可重试）
  assert.equal(fs.existsSync(path.join(app.previewPathsOf(siteId).workspaceDir, 'package.json')), true);
  assert.equal(fs.existsSync(path.join(app.previewPathsOf(siteId).workspaceDir, 'package-lock.json')), true);
  // 不发布、站点零写入
  const list = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth });
  assert.equal(list.json.previews.length, 0);
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
  // 重试仍失败（保留工作区；不会改为在站点安装）
  const retry = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-deps-2', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(retry.status, 200, retry.body);
  const retryJob = await waitJob(app, retry.json.jobId);
  assert.equal(retryJob.status, 'error');
  assert.equal(retryJob.errorCode, 'DEPS_UNAVAILABLE');
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
  // —— 嵌套 package 链接：node_modules 为真实目录，node_modules/astro 为指向外部的 junction → fatal 拒绝、不安装 ——
  const nestedWs = app.previewPathsOf(siteId).workspaceDir;
  fs.mkdirSync(path.join(nestedWs, 'node_modules/.bin'), { recursive: true });
  writeFiles(nestedWs, { 'node_modules/.bin/astro.cmd': '@echo off\r\n' });
  const outsidePkg = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pe-pv-api-out-'));
  t.after(() => rmDir(outsidePkg));
  writeFiles(outsidePkg, { 'astro/package.json': '{"name":"astro","version":"5.0.0"}\n' });
  fs.symlinkSync(path.join(outsidePkg, 'astro'), path.join(nestedWs, 'node_modules', 'astro'), process.platform === 'win32' ? 'junction' : 'dir');
  const nestedSub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-deps-nested-link', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(nestedSub.status, 200, nestedSub.body);
  const nestedJob = await waitJob(app, nestedSub.json.jobId);
  assert.equal(nestedJob.status, 'error');
  assert.equal(nestedJob.errorCode, 'DEPS_UNAVAILABLE');
  const nestedDeps = JSON.parse(fs.readFileSync(depsFile, 'utf8'));
  assert.equal(nestedDeps.ok, false);
  assert.equal(nestedDeps.reason, 'DEPS_LINK_OUTSIDE_WORKSPACE');
  assert.match(nestedDeps.error, /工作区之外/);
  assert.equal(fs.lstatSync(path.join(nestedWs, 'node_modules', 'astro')).isSymbolicLink(), true, '嵌套 junction 不得被跟随/替换');
  assert.equal(fs.existsSync(path.join(siteDir, 'node_modules', 'astro')), false, '不得在站点 node_modules 中安装');
  assert.equal((await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth })).json.previews.length, 0);
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));

  // —— 工作区 node_modules 为指向站点 node_modules 的 junction → 拒绝且不跟随/不安装 ——
  const symSite = 'site_symlink';
  const symDir = app.homeOf(symSite);
  const symLock = await acquireLock(app, symSite);
  const symBefore = snapshotSiteTree(symDir);
  const wsNodeModules = path.join(app.previewPathsOf(symSite).workspaceDir, 'node_modules');
  const linked = (() => { try { return fs.lstatSync(wsNodeModules).isSymbolicLink(); } catch { return false; } })();
  assert.equal(linked, true, '当前平台应成功创建 workspace/node_modules junction，以真实验证链接逃逸被拒');
  {
    const symSub = await submitPreview(app, symSite, symLock.lockId, {
      requestId: 'api-sym-1', pageId: 'page:src/pages/index.astro', files: [],
    });
    assert.equal(symSub.status, 200, symSub.body);
    const symJob = await waitJob(app, symSub.json.jobId);
    assert.equal(symJob.status, 'error');
    assert.equal(symJob.errorCode, 'DEPS_UNAVAILABLE');
    const symDeps = JSON.parse(fs.readFileSync(app.previewPathsOf(symSite).depsFile, 'utf8'));
    assert.equal(symDeps.ok, false);
    assert.equal(symDeps.reason, 'NODE_MODULES_SYMLINK');
    assert.match(symDeps.error, /符号链接|目录联接/);
    const symList = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${symSite}/previews`, { headers: app.auth });
    assert.equal(symList.json.previews.length, 0);
    // 站点 node_modules 与站点目录零改动；未跟随链接在站点内安装
    assertSiteUnchanged(symBefore, snapshotSiteTree(symDir));
    assert.equal(fs.existsSync(path.join(symDir, 'node_modules', 'astro')), false);
  }
});

/* ================================================================== */
/* 6. 静态站点无构建命令预览                                           */
/* ================================================================== */

test('API 静态站点无构建命令预览：发布过滤后的工作区根（不暴露 package.json/node_modules/.env/README），草稿新增文件可访问，站点零写入', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_static';
  const siteDir = app.homeOf(siteId);
  const lock = await acquireLock(app, siteId);
  const before = snapshotSiteTree(siteDir);
  const sub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-static-1', pageId: 'page:index.html',
    files: [
      { rel: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"><link rel="stylesheet" href="/extra.css"></head><body><h1>Static Draft</h1></body></html>\n' },
      { rel: 'extra.css', content: '.draft{background:url(/pic.svg)}\n' },
    ],
  });
  assert.equal(sub.status, 200, sub.body);
  assert.equal(sub.json.pagePath, 'index.html');
  const job = await waitJob(app, sub.json.jobId);
  assert.equal(job.status, 'success', JSON.stringify(job));
  const result = job.result;
  assert.equal(result.pagePath, 'index.html');
  assert.equal(result.previewUrl, `/page-editor-preview/${siteId}/${result.previewId}/index.html`);
  const base = `/page-editor-preview/${siteId}/${result.previewId}`;
  // 根路径（目录回落 index.html）与 pagePath 均可访问
  const rootHtml = await makeRequest(app.port, 'GET', `${base}/`);
  assert.equal(rootHtml.status, 200);
  assert.equal(rootHtml.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  assert.ok(rootHtml.body.includes('Static Draft'));
  assert.ok(rootHtml.body.includes(`href="${base}/css/app.css"`));
  assert.ok(rootHtml.body.includes(`href="${base}/extra.css"`));
  const css = await makeRequest(app.port, 'GET', `${base}/css/app.css`);
  assert.equal(css.status, 200);
  assert.ok(css.body.includes(`url(${base}/pic.svg)`));
  const extraCss = await makeRequest(app.port, 'GET', `${base}/extra.css`);
  assert.equal(extraCss.status, 200);
  assert.ok(extraCss.body.includes(`url(${base}/pic.svg)`), '草稿新增 CSS 应发布并改写根路径');
  const svg = await makeRequest(app.port, 'GET', `${base}/pic.svg`);
  assert.equal(svg.status, 200);
  assert.equal(svg.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
  // 静态根发布过滤：不暴露服务器/源文件/敏感文件
  for (const rel of ['package.json', 'package-lock.json', 'README.md', '.env', 'node_modules/static-marker.txt', 'secrets.json']) {
    const res = await makeRequest(app.port, 'GET', `${base}/${rel}`);
    assert.ok([403, 404].includes(res.status), `静态预览不应暴露 ${rel}（实际 ${res.status}）`);
    assert.equal(res.body.includes('never_leak'), false);
  }
  assert.equal(fs.existsSync(path.join(siteDir, 'extra.css')), false, '草稿文件不写入站点');
  assertSiteUnchanged(before, snapshotSiteTree(siteDir));
});

/* ================================================================== */
/* 7. 启动清理（重启后内存注册表清空/旧预览目录清理/工作区保留）        */
/* ================================================================== */

test('API 启动清理：服务启动清理 previews 与 staging，保留 workspace/deps.json/workspace-state.json；注册表清空后旧 previewId 404', async (t) => {
  const app = await startServer(t, {
    preSpawn: ({ home }) => {
      const paths = previewPaths('site_build', { homeDir: home });
      writeFiles(paths.previewsDir, {
        '0123456789abcdef/index.html': '<h1>old preview before restart</h1>',
        '.sf-publish-leftover/index.html': 'staging',
      });
      writeFiles(paths.workspaceDir, {
        'package.json': '{"name":"keep"}',
        'node_modules/keep/index.js': 'keep',
        '.sf-tmp-old': 'tmp',
        'src/pages/index.astro': 'ws-source',
      });
      writeFiles(paths.previewDir, { '.sf-tmp-root': 'tmp' });
      fs.writeFileSync(paths.depsFile, '{"ok":true,"depsKey":"k"}');
      fs.writeFileSync(paths.workspaceStateFile, '{"files":{}}');
    },
  });
  const paths = app.previewPathsOf('site_build');
  // 旧预览目录与 staging/临时文件已清理
  assert.equal(fs.existsSync(path.join(paths.previewsDir, '0123456789abcdef')), false);
  assert.equal(fs.existsSync(path.join(paths.previewsDir, '.sf-publish-leftover')), false);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, '.sf-tmp-old')), false);
  assert.equal(fs.existsSync(path.join(paths.previewDir, '.sf-tmp-root')), false);
  // 工作区、依赖记录与同步状态保留
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'package.json')), true);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/keep/index.js')), true);
  assert.equal(fs.existsSync(paths.depsFile), true);
  assert.equal(fs.existsSync(paths.workspaceStateFile), true);
  // 内存注册表清空：旧 previewId 路由 404，列表为空
  const oldPreview = await makeRequest(app.port, 'GET', '/page-editor-preview/site_build/0123456789abcdef/');
  assert.equal(oldPreview.status, 404);
  const list = await makeRequest(app.port, 'GET', '/api/page-editor/sites/site_build/previews', { headers: app.auth });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.previews, []);
});

test('API 重复启动：相同 SITEFORGE_HOME/SITEFORGE_PORT 的第二实例退出码 0、日志含“已在运行”，且不清理第一实例的预览产物', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_build';
  const lock = await acquireLock(app, siteId);
  // 第一实例发布一个真实预览
  const sub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-dupe-start-1',
    pageId: 'page:src/pages/index.astro',
    files: [{ rel: 'src/pages/index.astro', content: draftPage('DUPE-START-PREVIEW-MARKER') }],
  });
  assert.equal(sub.status, 200, sub.body);
  const job = await waitJob(app, sub.json.jobId);
  assert.equal(job.status, 'success', JSON.stringify(job));
  const previewId = job.result.previewId;
  const paths = app.previewPathsOf(siteId);
  const previewIndex = path.join(paths.previewsDir, previewId, 'index.html');
  const workspaceFile = path.join(paths.workspaceDir, 'package.json');
  const stateFile = paths.workspaceStateFile;
  assert.equal(fs.existsSync(previewIndex), true, '第一实例应已发布预览产物');
  assert.equal(fs.existsSync(workspaceFile), true);
  assert.equal(fs.existsSync(stateFile), true);

  // 以相同 SITEFORGE_HOME / SITEFORGE_PORT（A 实际监听端口，正常即 A 的 SITEFORGE_PORT）启动第二实例 B
  const childB = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, SITEFORGE_HOME: app.home, SITEFORGE_PORT: String(app.port), SITEFORGE_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outputB = '';
  childB.stdout.on('data', (c) => { outputB += c; });
  childB.stderr.on('data', (c) => { outputB += c; });
  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { childB.kill(); } catch { /* ignore */ }
      resolve({ code: null, timedOut: true });
    }, 15000);
    childB.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut: false }); });
    childB.on('error', () => { clearTimeout(timer); resolve({ code: -1, timedOut: false }); });
  });
  assert.equal(exit.timedOut, false, `第二实例未在 15 秒内退出：${outputB.slice(-800)}`);
  assert.equal(exit.code, 0, `第二实例退出码应为 0：${outputB.slice(-800)}`);
  assert.match(outputB, /已在运行/);

  // 第一实例的预览产物、工作区与同步状态未被第二实例的启动清理破坏
  assert.equal(fs.existsSync(previewIndex), true, '第二实例不得清理第一实例的 previews/<id>/index.html');
  assert.equal(fs.existsSync(workspaceFile), true, '第二实例不得清理第一实例的 workspace');
  assert.equal(fs.existsSync(stateFile), true, '第二实例不得清理第一实例的 workspace-state.json');
  // 第一实例服务仍健康：预览路由可访问、列表仍含该预览
  const previewRes = await makeRequest(app.port, 'GET', `/page-editor-preview/${siteId}/${previewId}/`);
  assert.equal(previewRes.status, 200, previewRes.body.slice(0, 200));
  assert.ok(previewRes.body.includes('DUPE-START-PREVIEW-MARKER'));
  const list = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/previews`, { headers: app.auth });
  assert.equal(list.status, 200);
  assert.equal(list.json.previews.some((p) => p.previewId === previewId), true);
  const status = await makeRequest(app.port, 'GET', '/api/health');
  assert.equal(status.status, 200);
});

/* ================================================================== */
/* 8. 加固：路径大小写不敏感拦截（/preview、/site-assets、/page-editor-preview） */
/* ================================================================== */

test('API 路径大小写变体拦截：.GIT/config 与 Node_Modules/... 在 /preview、/site-assets、/page-editor-preview 均被拒，合法路径不受影响', async (t) => {
  const app = await startServer(t);
  // /preview：站点正式 dist 中真实存在 .GIT/config 与 Node_Modules/pkg/index.js（Windows 大小写不敏感也会命中）
  for (const [urlPath, secret] of [
    ['/preview/site_build/.GIT/config', 'OFFICIAL_GIT_SECRET'],
    ['/preview/site_build/.Git/config', 'OFFICIAL_GIT_SECRET'],
    ['/preview/site_build/Node_Modules/pkg/index.js', 'OFFICIAL_NM_SECRET'],
    ['/preview/site_build/node_MODULES/pkg/index.js', 'OFFICIAL_NM_SECRET'],
    ['/preview/site_build/.git/config', 'supersecret'],
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 404, `${urlPath} 应被拒绝（实际 ${res.status}）`);
    assert.equal(res.body.includes(secret), false, `${urlPath} 不得泄露危险目录内容`);
  }
  // 敏感文件/凭据目录的 ADS 流与尾随点/空格变体（Windows 真实文件存在，必须 404 且不泄漏内容）
  for (const [urlPath, secret] of [
    ['/preview/site_build/secrets.json::$DATA', 'OFFICIAL_SECRETS_SECRET'],
    ['/preview/site_build/secrets.json:$DATA', 'OFFICIAL_SECRETS_SECRET'],
    ['/preview/site_build/server.key:$DATA', 'OFFICIAL_KEY_SECRET'],
    ['/preview/site_build/.npmrc::$DATA', 'OFFICIAL_NPMRC_SECRET'],
    ['/preview/site_build/secrets./note.txt', 'OFFICIAL_SECRETS_DIR_SECRET'],
    ['/preview/site_build/private./note.txt', 'OFFICIAL_PRIVATE_DIR_SECRET'],
    ['/preview/site_build/secrets.json.', 'OFFICIAL_SECRETS_SECRET'],
    ['/preview/site_build/.npmrc.', 'OFFICIAL_NPMRC_SECRET'],
    ['/preview/site_build/server.key.', 'OFFICIAL_KEY_SECRET'],
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 404, `${urlPath} 应被拒绝（实际 ${res.status}）`);
    assert.equal(res.body.includes(secret), false, `${urlPath} 不得泄露敏感内容`);
  }
  // 合法 /preview 行为不变
  const official = await makeRequest(app.port, 'GET', '/preview/site_build/');
  assert.equal(official.status, 200);
  assert.ok(official.body.includes('official-site-output'));
  const officialCss = await makeRequest(app.port, 'GET', '/preview/site_build/official.css');
  assert.equal(officialCss.status, 200);

  // /site-assets：站点 public 中真实存在 .GIT/config 与 Node_Modules/pkg/index.js
  for (const [urlPath, secret] of [
    ['/site-assets/site_build/.GIT/config', 'PUBLIC_GIT_SECRET'],
    ['/site-assets/site_build/.Git/config', 'PUBLIC_GIT_SECRET'],
    ['/site-assets/site_build/Node_Modules/pkg/index.js', 'PUBLIC_NM_SECRET'],
    ['/site-assets/site_build/node_MODULES/pkg/index.js', 'PUBLIC_NM_SECRET'],
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 404, `${urlPath} 应被拒绝（实际 ${res.status}）`);
    assert.equal(res.body.includes(secret), false, `${urlPath} 不得泄露危险目录内容`);
  }
  for (const [urlPath, secret] of [
    ['/site-assets/site_build/secrets.json::$DATA', 'PUBLIC_SECRETS_SECRET'],
    ['/site-assets/site_build/server.key:$DATA', 'PUBLIC_KEY_SECRET'],
    ['/site-assets/site_build/.npmrc::$DATA', 'PUBLIC_NPMRC_SECRET'],
    ['/site-assets/site_build/secrets./note.txt', 'PUBLIC_SECRETS_DIR_SECRET'],
    ['/site-assets/site_build/private./note.txt', 'PUBLIC_PRIVATE_DIR_SECRET'],
    ['/site-assets/site_build/secrets.json.', 'PUBLIC_SECRETS_SECRET'],
    ['/site-assets/site_build/.npmrc.', 'PUBLIC_NPMRC_SECRET'],
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 404, `${urlPath} 应被拒绝（实际 ${res.status}）`);
    assert.equal(res.body.includes(secret), false, `${urlPath} 不得泄露敏感内容`);
  }
  const asset = await makeRequest(app.port, 'GET', '/site-assets/site_build/pic.svg');
  assert.equal(asset.status, 200);

  // /page-editor-preview：真实预览构建产物中包含 .GIT/config 与 Node_Modules/pkg/index.js（构建脚本生成）
  const lock = await acquireLock(app, 'site_build');
  const sub = await submitPreview(app, 'site_build', lock.lockId, {
    requestId: 'api-case-path-preview', pageId: 'page:src/pages/index.astro', files: [],
  });
  assert.equal(sub.status, 200, sub.body);
  const job = await waitJob(app, sub.json.jobId);
  assert.equal(job.status, 'success', JSON.stringify(job));
  const previewBase = job.result.previewUrl.replace(/\/$/, '');
  const artifactDir = path.join(app.previewPathsOf('site_build').previewsDir, job.result.previewId);
  // 人为在产物目录放入敏感文件，验证 /page-editor-preview 路由本身对 ADS/尾随点变体也不泄漏
  writeFiles(artifactDir, {
    'secrets.json': 'PREVIEW_SECRETS_SECRET',
    'server.key': 'PREVIEW_KEY_SECRET',
    '.npmrc': 'PREVIEW_NPMRC_SECRET',
    'secrets/note.txt': 'PREVIEW_SECRETS_DIR_SECRET',
    'private/note.txt': 'PREVIEW_PRIVATE_DIR_SECRET',
  });
  for (const [urlPath, secret] of [
    [`${previewBase}/.GIT/config`, 'PREVIEW_GIT_SECRET'],
    [`${previewBase}/.Git/config`, 'PREVIEW_GIT_SECRET'],
    [`${previewBase}/Node_Modules/pkg/index.js`, 'PREVIEW_NM_SECRET'],
    [`${previewBase}/node_MODULES/pkg/index.js`, 'PREVIEW_NM_SECRET'],
    [`${previewBase}/secrets.json::$DATA`, 'PREVIEW_SECRETS_SECRET'],
    [`${previewBase}/secrets.json:$DATA`, 'PREVIEW_SECRETS_SECRET'],
    [`${previewBase}/server.key:$DATA`, 'PREVIEW_KEY_SECRET'],
    [`${previewBase}/.npmrc::$DATA`, 'PREVIEW_NPMRC_SECRET'],
    [`${previewBase}/secrets./note.txt`, 'PREVIEW_SECRETS_DIR_SECRET'],
    [`${previewBase}/private./note.txt`, 'PREVIEW_PRIVATE_DIR_SECRET'],
    [`${previewBase}/secrets.json.`, 'PREVIEW_SECRETS_SECRET'],
    [`${previewBase}/.npmrc.`, 'PREVIEW_NPMRC_SECRET'],
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.ok([403, 404].includes(res.status), `${urlPath} 应被拒绝（实际 ${res.status}）`);
    assert.equal(res.body.includes(secret), false, `${urlPath} 不得泄露危险目录内容`);
  }
  // 预览产物本身不应包含这些危险目录（发布器同样大小写不敏感跳过）
  assert.equal(fs.existsSync(path.join(artifactDir, '.GIT')), false, '产物中 .GIT 变体不得发布');
  assert.equal(fs.existsSync(path.join(artifactDir, 'Node_Modules')), false, '产物中 Node_Modules 变体不得发布');
  const previewLegal = await makeRequest(app.port, 'GET', job.result.previewUrl);
  assert.equal(previewLegal.status, 200, '合法预览页面仍可访问');
  assert.equal(previewLegal.headers['content-security-policy'], PREVIEW_SANDBOX_CSP);
});

/* ================================================================== */
/* 9. 加固：静态路径规范化与 canvas CSP（等价路径/大小写变体）          */
/* ================================================================== */

test('API 静态路径规范化/CSP：/page-editor//canvas.html 与大小写变体均拿到 CANVAS_SHELL_CSP；其它静态/工作台 CSP 不变', async (t) => {
  const app = await startServer(t);
  const canvasBody = fs.readFileSync(path.join(ROOT, 'public', 'page-editor', 'canvas.html'), 'utf8');
  for (const urlPath of [
    '/page-editor/canvas.html',
    '/page-editor//canvas.html',
    '/page-editor/./canvas.html',
    '/page-editor/Canvas.HTML',
    '/page-editor//Canvas.html?x=1',
    '/PAGE-EDITOR/CANVAS.HTML',
  ]) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 200, `${urlPath} 应返回画布壳页（实际 ${res.status}）`);
    assert.equal(res.headers['content-security-policy'], CANVAS_SHELL_CSP, `${urlPath} 必须带与 CANVAS_SHELL_CSP 一致的 HTTP CSP`);
    assert.equal(res.body, canvasBody, `${urlPath} 应返回同一画布壳页内容`);
  }

  // 工作台根页面 CSP 保持（注入令牌 + 工作台 CSP，不是 canvas CSP）
  const root = await makeRequest(app.port, 'GET', '/');
  assert.equal(root.status, 200);
  assert.ok(root.body.includes('name="siteforge-token"'));
  assert.notEqual(root.headers['content-security-policy'], CANVAS_SHELL_CSP);
  assert.match(String(root.headers['content-security-policy']), /^default-src 'self';/);
  assert.match(String(root.headers['content-security-policy']), /script-src 'self'/);
  // 其它静态资源（css/js/离线壳）不新增 CSP 头
  for (const urlPath of ['/css/app.css', '/page-editor/offline.html', '/page-editor/offline.js', '/favicon.svg']) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    assert.equal(res.status, 200, `${urlPath} 应正常提供`);
    assert.equal(res.headers['content-security-policy'], undefined, `${urlPath} 不应新增 HTTP CSP`);
  }
  // /sw.js 大小写等价路径仍以 JS + Service-Worker-Allowed 提供（不改变 SW 行为）
  const sw = await makeRequest(app.port, 'GET', '/SW.JS');
  assert.equal(sw.status, 200);
  assert.match(String(sw.headers['content-type']), /^text\/javascript\b/);
  assert.equal(String(sw.headers['service-worker-allowed']), '/');
  assert.equal(sw.body, fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'));
});

/* ================================================================== */
/* 10. 加固：令牌只注入真正入口；等价别名不得返回含令牌入口页          */
/* ================================================================== */

test('API 令牌注入仅限真正入口 / 与 /index.html：规范化等价别名不注入令牌（404 或普通静态）；canvas 等价路径 CSP 仍保留', async (t) => {
  const app = await startServer(t);
  const rootRes = await makeRequest(app.port, 'GET', '/');
  assert.equal(rootRes.status, 200);
  const token = (rootRes.body.match(/name="siteforge-token" content="([^"]+)"/) || [])[1];
  assert.ok(token, '真正入口 / 必须注入会话令牌');
  assert.equal(rootRes.body.includes('__SITEFORGE_TOKEN__'), false);
  const indexRes = await makeRequest(app.port, 'GET', '/index.html');
  assert.equal(indexRes.status, 200);
  assert.ok(indexRes.body.includes(token), '真正入口 /index.html 必须注入会话令牌');
  assert.ok(indexRes.body.includes('name="siteforge-token"'));

  // 规范化后等价 /index.html 的别名：不得得到含令牌入口页（404 或普通静态 inject:false）
  const aliases = [
    '/page-editor/..%2findex.html',
    '/%2e%2e%2findex.html',
    '/js/..%2findex.html',
    '/css/%2e%2e%2findex.html',
    '/page-editor/..%2f..%2findex.html',
    '/INDEX.HTML',
    '/Index.Html',
    '/./index.html',
    '/js/../index.html',
    '/js/../INDEX.HTML',
    '/page-editor/../index.html',
    '/page-editor/./index.html',
    '/page-editor//index.html',
    '/page-editor/%2e%2e/index.html',
    '/page-editor/..%5cindex.html',
    '/page-editor/..%5c..%5cindex.html',
    '/%2findex.html',
    '//index.html',
    '/page-editor//../index.html',
    '/page-editor/..%2findex.html?x=1',
  ];
  for (const urlPath of aliases) {
    const res = await makeRequest(app.port, 'GET', urlPath);
    if (res.status === 200) {
      assert.equal(res.body.includes(token), false, `${urlPath} 200 时不得含会话令牌`);
      assert.equal(/name=["']siteforge-token["']/i.test(res.body), false, `${urlPath} 200 时不得返回入口 HTML`);
      assert.equal(res.body.includes('__SITEFORGE_TOKEN__'), false, `${urlPath} 200 时不得返回原始入口占位`);
    } else {
      assert.equal(res.status, 404, `${urlPath} 应 404 或为不含令牌的普通静态响应（实际 ${res.status}）`);
      assert.equal(res.body.includes(token), false, `${urlPath} 错误响应不得含令牌`);
    }
  }

  // 普通静态文件的点段/编码别名仍按普通静态提供且无令牌（不扩大注入面）
  const cssAlias = await makeRequest(app.port, 'GET', '/css/..%2fcss%2fapp.css');
  assert.equal(cssAlias.status, 200);
  assert.match(String(cssAlias.headers['content-type']), /^text\/css\b/);
  assert.equal(cssAlias.body.includes(token), false);
  assert.equal(cssAlias.headers['content-security-policy'], undefined);
  // canvas 等价路径仍拿到 CANVAS_SHELL_CSP（F5 行为保留）
  for (const canvasPath of ['/page-editor//canvas.html', '/page-editor/Canvas.HTML', '/PAGE-EDITOR/CANVAS.HTML']) {
    const canvasRes = await makeRequest(app.port, 'GET', canvasPath);
    assert.equal(canvasRes.status, 200, `${canvasPath} 仍应提供画布壳页`);
    assert.equal(canvasRes.headers['content-security-policy'], CANVAS_SHELL_CSP, `${canvasPath} 仍应带 CANVAS_SHELL_CSP`);
    assert.equal(canvasRes.body.includes(token), false, `${canvasPath} 不得含令牌`);
  }
});

/* ================================================================== */
/* 11. 加固：无 public/static 站点的预览/素材元文件拦截                */
/* ================================================================== */

test('API 预览元文件拦截：无 public/static 站点经 publicRoot 回落也不暴露 package.json/lockfile；/preview、/site-assets、referer、/page-editor-preview 均拒绝，普通资源与既有 secrets 行为正常', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_static';
  const siteDir = app.dirs[siteId];
  assert.equal(fs.existsSync(path.join(siteDir, 'public')), false, 'fixture 站点不应有 public/');
  assert.equal(fs.existsSync(path.join(siteDir, 'static')), false, 'fixture 站点不应有 static/');
  const metaFiles = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
  const secretsForLeak = ['static-preview-fixture', 'never_leak', 'bun-lockb-static-preview-fixture'];

  for (const base of [`/preview/${siteId}/`, `/site-assets/${siteId}/`]) {
    for (const name of metaFiles) {
      for (const variant of [name, name.toUpperCase(), `${name}.`, `${name} `, `${name}::$DATA`, `${name}:$DATA`]) {
        const res = await makeRequest(app.port, 'GET', `${base}${encodeURIComponent(variant)}`);
        assert.equal(res.status, 404, `${base}${variant} 应被拒绝（实际 ${res.status}）`);
        for (const leak of secretsForLeak) assert.equal(res.body.includes(leak), false, `${base}${variant} 不得泄露 ${leak}`);
      }
    }
    // 既有 secrets/.env 拦截不回归
    for (const secretPath of ['secrets.json', '.env', 'secrets.json::$DATA']) {
      const res = await makeRequest(app.port, 'GET', `${base}${secretPath}`);
      assert.ok([403, 404].includes(res.status), `${base}${secretPath} 应被拒绝（实际 ${res.status}）`);
      assert.equal(res.body.includes('never_leak'), false, `${base}${secretPath} 不得泄露敏感内容`);
    }
    // 普通 HTML/CSS/JS/图片/site.json 资源不受误伤
    for (const [rel, expected] of [
      ['index.html', 'Static Official'],
      ['about.html', 'Static About'],
      ['css/app.css', 'background'],
      ['pic.svg', '<svg'],
      ['site.json', 'Static Meta Site'],
      ['assets/app.js', 'static-app'],
    ]) {
      const res = await makeRequest(app.port, 'GET', `${base}${rel}`);
      assert.equal(res.status, 200, `${base}${rel} 应正常提供（实际 ${res.status}）`);
      assert.ok(res.body.includes(expected), `${base}${rel} 内容应包含 ${expected}`);
    }
  }

  // 预览 Referer 根路径回落：/package.json 与 lockfile 不得泄露；普通资源仍可经 referer 提供
  const refererHeaders = { Referer: `http://127.0.0.1:${app.port}/preview/${siteId}/` };
  for (const name of metaFiles) {
    for (const variant of [name, name.toUpperCase(), `${name}.`, `${name}::$DATA`]) {
      const res = await makeRequest(app.port, 'GET', `/${encodeURIComponent(variant)}`, { headers: refererHeaders });
      assert.equal(res.status, 404, `referer ${variant} 应 404（实际 ${res.status}）`);
      for (const leak of secretsForLeak) assert.equal(res.body.includes(leak), false, `referer ${variant} 不得泄露 ${leak}`);
    }
  }
  const refApp = await makeRequest(app.port, 'GET', '/assets/app.js', { headers: refererHeaders });
  assert.equal(refApp.status, 200, 'referer 普通 JS 资源仍应可提供');
  assert.ok(refApp.body.includes('static-app'));
  const refSiteJson = await makeRequest(app.port, 'GET', '/site.json', { headers: refererHeaders });
  assert.equal(refSiteJson.status, 200, 'referer site.json 仍应可提供');
  assert.ok(refSiteJson.body.includes('Static Meta Site'));
  const refSecret = await makeRequest(app.port, 'GET', '/secrets.json', { headers: refererHeaders });
  assert.equal(refSecret.status, 404, 'referer secrets.json 仍应被拒绝');
  assert.equal(refSecret.body.includes('never_leak'), false);

  // /page-editor-preview 产物路由：发布过滤 + 路由本身都拒绝元文件
  const lock = await acquireLock(app, siteId);
  const sub = await submitPreview(app, siteId, lock.lockId, {
    requestId: 'api-meta-preview-1', pageId: 'page:index.html',
    files: [{ rel: 'index.html', content: '<!doctype html><html><body><h1>Meta Preview</h1></body></html>\n' }],
  });
  assert.equal(sub.status, 200, sub.body);
  const job = await waitJob(app, sub.json.jobId);
  assert.equal(job.status, 'success', JSON.stringify(job));
  const base = `/page-editor-preview/${siteId}/${job.result.previewId}`;
  const artifactDir = path.join(app.previewPathsOf(siteId).previewsDir, job.result.previewId);
  // 人为在产物目录放入元文件，验证路由自身 isBlockedRelPath 拒绝（不只是发布过滤）
  writeFiles(artifactDir, {
    'package.json': '{"name":"artifact-meta-secret"}\n',
    'package-lock.json': '{"lockfileVersion":3,"marker":"artifact-lock-secret"}\n',
    'npm-shrinkwrap.json': '{"marker":"artifact-shrinkwrap-secret"}\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9.0 artifact-pnpm-secret\n',
    'yarn.lock': 'artifact-yarn-secret\n',
    'bun.lock': 'artifact-bun-secret\n',
    'bun.lockb': 'artifact-bunb-secret\n',
  });
  for (const name of metaFiles) {
    for (const variant of [name, name.toUpperCase(), `${name}.`, `${name}::$DATA`]) {
      const res = await makeRequest(app.port, 'GET', `${base}/${encodeURIComponent(variant)}`);
      assert.ok([403, 404].includes(res.status), `/page-editor-preview ${variant} 应被拒绝（实际 ${res.status}）`);
      assert.equal(res.body.includes('artifact-'), false, `/page-editor-preview ${variant} 不得泄露产物元文件内容`);
    }
  }
  for (const [rel, expected] of [['index.html', 'Meta Preview'], ['site.json', 'Static Meta Site'], ['assets/app.js', 'static-app']]) {
    const res = await makeRequest(app.port, 'GET', `${base}/${rel}`);
    assert.equal(res.status, 200, `/page-editor-preview ${rel} 应正常提供（实际 ${res.status}）`);
    assert.ok(res.body.includes(expected));
  }
  const previewSecret = await makeRequest(app.port, 'GET', `${base}/secrets.json`);
  assert.ok([403, 404].includes(previewSecret.status));
  assert.equal(previewSecret.body.includes('never_leak'), false);
});
