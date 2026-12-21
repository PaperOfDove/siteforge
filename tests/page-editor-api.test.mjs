import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  SF_BASE_START, SF_BASE_END, SF_BLOCKS_START, SF_BLOCKS_END, SF_THEME_START, SF_THEME_END, SF_BASE_RULE,
} from '../src/page-editor/managed-css.mjs';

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

const GLOBAL_CSS = `:root {
  --bg: #f7f3ec;
  --accent: #b45309;
  --shadow: 0 18px 40px -28px rgba(0, 0, 0, 0.35);
  --serif: 'Noto Serif SC', Georgia, serif;
}
html[data-theme='dark'] {
  --bg: #161310;
}
body { margin: 0; }
`;

const SF_CUSTOM = `${SF_BASE_START}
${SF_BASE_RULE}
${SF_BASE_END}

${SF_BLOCKS_START}
${SF_BLOCKS_END}

${SF_THEME_START}
${SF_THEME_END}
`;

const BASE_ASTRO = `---
import site from '../data/site.json';
import '../styles/global.css';
import '../styles/sf-custom.css';
---
<!-- sf-contract:1 -->
<html lang="zh-CN">
<body>
  <header data-sf-block="layout-site-header" data-sf-block-type="site-header" data-sf-required>
    <nav data-sf-block="layout-site-nav" data-sf-block-type="site-nav" data-sf-required>nav</nav>
  </header>
  <main data-sf-block="layout-main" data-sf-block-type="main" data-sf-required><slot /></main>
  <footer data-sf-block="layout-site-footer" data-sf-block-type="site-footer" data-sf-required>f</footer>
</body>
</html>
`;

const INDEX_ASTRO = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <h1 data-sf-bind="title">{site.title}</h1>
    <p data-sf-field="hero-note">你好，世界</p>
  </section>
  {tags.length > 0 && (
    <div data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>{tags.length}</div>
  )}
  <section data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable>
    <h2>最新文章</h2>
  </section>
</Base>
`;

const ABOUT_ASTRO = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="about-card" data-sf-block="about-card" data-sf-block-type="about-card" data-sf-replaceable>
    <h1 data-sf-field="about-title">关于</h1>
    <p>第一版正文</p>
  </section>
</Base>
`;

const ARTICLE_ASTRO = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <article>
    <header data-sf-block="article-head" data-sf-block-type="article-head" data-sf-required>
      <h1 data-sf-bind="title">{site.title}</h1>
    </header>
    <div data-sf-block="article-prose" data-sf-block-type="prose" data-sf-required><Content /></div>
    <footer data-sf-block="article-foot" data-sf-block-type="article-foot"><a href="/">返回</a></footer>
  </article>
</Base>
`;

function l1SiteFiles() {
  return {
    'package.json': `${JSON.stringify({
      name: 'api-fixture', type: 'module', private: true,
      scripts: { build: 'astro build' },
      dependencies: { astro: '^5.0.0' },
    }, null, 2)}\n`,
    'astro.config.mjs': 'export default {};\n',
    'src/layouts/Base.astro': BASE_ASTRO,
    'src/pages/index.astro': INDEX_ASTRO,
    'src/pages/about.astro': ABOUT_ASTRO,
    'src/pages/posts/[...slug].astro': ARTICLE_ASTRO,
    'src/styles/global.css': GLOBAL_CSS,
    'src/styles/sf-custom.css': SF_CUSTOM,
    'src/data/site.json': `${JSON.stringify({
      title: 'API 测试站点',
      description: '描述',
      author: '作者',
      brand: '纸间',
      url: 'https://example.com',
      nav: [{ href: '/', label: '首页' }],
      footer: '© 测试',
      extraUnknown: { keep: true },
    }, null, 2)}\n`,
    '.env': 'SECRET_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123\n',
    'secrets.json': '{"githubToken":"ghp_should_never_leak_1234567890"}\n',
    '.git/config': '[remote "origin"]\n\turl = https://user:supersecret@github.com/a/b.git\n',
    'dist/index.html': '<!doctype html><html><head><link rel="stylesheet" href="/css/a.css"></head><body><img src="/cover.svg" srcset="/cover.svg 1x, /cover2.svg 2x"></body></html>',
    'dist/css/a.css': 'body { background: url(/img/bg.png); }',
    'dist/evil.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    'dist/feed.xml': '<?xml version="1.0"?><rss/>',
    'public/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
}

function staticSiteFiles() {
  return {
    'index.html': '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"></head><body><h1>Static Home</h1></body></html>\n',
    'about.html': '<!doctype html><html><body><h1>Static About</h1></body></html>\n',
    'css/app.css': ':root { --bg: #fff; --accent: #b45309; }\nbody { color: var(--bg); }\n',
    'dist/index.html': '<html>built</html>\n',
    'package.json': '{"name":"static-fixture"}\n',
  };
}

function hexoSiteFiles() {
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
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath, headers: reqHeaders,
    }, (res) => {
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

function openEventStream(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];
    let buffer = '';
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: urlPath, headers }, (res) => {
      if (res.statusCode !== 200) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), events, close() {} }));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (!line.trim()) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          events.push(ev);
          for (const waiter of [...waiters]) {
            if (waiter.pred(ev)) {
              waiters.splice(waiters.indexOf(waiter), 1);
              clearTimeout(waiter.timer);
              waiter.resolve(ev);
            }
          }
        }
      });
      resolve({
        status: res.statusCode,
        headers: res.headers,
        events,
        waitFor(pred, timeout = 5000) {
          const existing = events.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((resolveWait, rejectWait) => {
            const waiter = { pred, resolve: resolveWait, timer: null };
            waiter.timer = setTimeout(() => {
              const i = waiters.indexOf(waiter);
              if (i >= 0) waiters.splice(i, 1);
              rejectWait(new Error('等待事件超时'));
            }, timeout);
            waiters.push(waiter);
          });
        },
        close() {
          try { req.destroy(); res.destroy(); } catch { /* ignore */ }
        },
      });
    });
    req.on('error', (e) => {
      if (e.code === 'ECONNRESET') return;
      reject(e);
    });
    req.end();
  });
}

async function startServer(t, { l1 = true, extraSites = [] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pe-api-home-'));
  const tempRoots = [home];
  const sites = [];
  let l1Dir = '';
  if (l1) {
    l1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pe-api-l1-'));
    tempRoots.push(l1Dir);
    writeFiles(l1Dir, l1SiteFiles());
    sites.push({
      id: 'site_l1', name: 'L1 测试站点', path: l1Dir,
      templateId: 'astro-journal', brandFile: 'src/data/site.json',
      contentDir: 'src/content/posts', mediaDir: 'public/img', outDir: 'dist',
      packageManager: 'npm', buildCmd: 'astro build', repo: {},
    });
  }
  for (const extra of extraSites) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-pe-api-${extra.id}-`));
    tempRoots.push(dir);
    writeFiles(dir, extra.files);
    sites.push({
      id: extra.id, name: extra.name || extra.id, path: dir,
      templateId: extra.templateId || '', brandFile: extra.brandFile || '',
      contentDir: 'content/posts', mediaDir: 'public/img', outDir: extra.outDir || 'dist',
      packageManager: 'npm', buildCmd: '', repo: {},
    });
  }
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    version: 1,
    activeSiteId: sites[0]?.id || null,
    sites,
    servers: [],
    github: {},
    settings: {},
    history: [],
  }, null, 2));
  const portBase = 47000 + Math.floor(Math.random() * 1500);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      SITEFORGE_HOME: home,
      SITEFORGE_PORT: String(portBase),
      SITEFORGE_NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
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
    port, token, home, l1Dir, sites, child, output: () => output,
    auth: { 'x-siteforge-token': token },
    dirOf: (id) => sites.find((s) => s.id === id)?.path || '',
  };
}

async function acquireLock(app, siteId, clientId, tabId = 'tab-1', extra = {}) {
  const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth,
    body: { op: 'acquire', clientId, tabId, holderLabel: extra.holderLabel || clientId },
  });
  assert.equal(res.status, 200, res.body);
  return res.json;
}

async function readFileInfo(app, siteId, rel) {
  const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, {
    headers: app.auth, body: { paths: [rel] },
  });
  assert.equal(res.status, 200, res.body);
  return res.json.files[0];
}

/* ================================================================== */
/* 1. 安全基线                                                         */
/* ================================================================== */

test('API 安全基线：无令牌/坏 Origin/坏 Host/非 JSON/未知字段/no-store/未实现接口 404', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const noAuth = [
    ['GET', `/api/page-editor/sites/${siteId}/overview`],
    ['GET', `/api/page-editor/sites/${siteId}/pages?rescan=1`],
    ['GET', `/api/page-editor/sites/${siteId}/state`],
    ['POST', `/api/page-editor/sites/${siteId}/page/open`],
    ['POST', `/api/page-editor/sites/${siteId}/files/read`],
    ['POST', `/api/page-editor/sites/${siteId}/save`],
    ['GET', `/api/page-editor/sites/${siteId}/snapshots`],
    ['POST', `/api/page-editor/sites/${siteId}/snapshots/plan`],
    ['POST', `/api/page-editor/sites/${siteId}/snapshots/rollback`],
    ['DELETE', `/api/page-editor/sites/${siteId}/snapshots/snap_x`],
    ['POST', `/api/page-editor/sites/${siteId}/lock`],
    ['GET', `/api/page-editor/sites/${siteId}/events`],
  ];
  for (const [method, url] of noAuth) {
    const res = await makeRequest(app.port, method, url, {
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'POST' || method === 'DELETE' ? { body: {} } : {}),
    });
    assert.equal(res.status, 401, `${method} ${url} 无令牌应 401`);
    assert.equal(res.json?.code, 'SESSION_INVALID');
  }
  // 令牌放查询串无效
  const queryToken = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/overview?token=${app.token}`);
  assert.equal(queryToken.status, 401);
  // 坏 Origin / 坏 Host
  const badOrigin = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/overview`, {
    headers: { ...app.auth, Origin: 'http://evil.example' },
  });
  assert.equal(badOrigin.status, 403);
  const badOriginSave = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: { ...app.auth, Origin: 'http://evil.example' }, body: {},
  });
  assert.equal(badOriginSave.status, 403);
  const badHost = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/overview`, {
    headers: { ...app.auth, Host: 'evil.example' },
  });
  assert.equal(badHost.status, 403);
  // 非 JSON 写请求 415
  const nonJson = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: { ...app.auth, 'Content-Type': 'text/plain' }, rawBody: '{"op":"acquire"}', contentType: null,
  });
  assert.equal(nonJson.status, 415);
  const nonJsonDelete = await makeRequest(app.port, 'DELETE', `/api/page-editor/sites/${siteId}/snapshots/snap_x`, {
    headers: { ...app.auth, 'Content-Type': 'text/plain' }, rawBody: '', contentType: null,
  });
  assert.equal(nonJsonDelete.status, 415);
  // 非法 JSON
  const badJson = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth, rawBody: '{not-json',
  });
  assert.equal(badJson.status, 400);
  // 未知顶层字段
  const unknownField = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth, body: { op: 'acquire', clientId: 'c1', evil: 1 },
  });
  assert.equal(unknownField.status, 400);
  assert.equal(unknownField.json.code, 'UNKNOWN_FIELD');
  const unknownSave = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: app.auth, body: { requestId: 'r1', lockId: 'x', files: [], extra: true },
  });
  assert.equal(unknownSave.status, 400);
  assert.equal(unknownSave.json.code, 'UNKNOWN_FIELD');
  // 非法 op
  const badOp = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth, body: { op: 'steal', clientId: 'c1' },
  });
  assert.equal(badOp.status, 400);
  assert.equal(badOp.json.code, 'INVALID_LOCK_OP');
  // 未知站点 404，且不泄露站点路径/数据目录
  const unknownSite = await makeRequest(app.port, 'GET', '/api/page-editor/sites/site_nope/overview', { headers: app.auth });
  assert.equal(unknownSite.status, 404);
  assert.equal(unknownSite.json.code, 'SITE_NOT_FOUND');
  assert.equal(unknownSite.body.includes(app.l1Dir), false);
  assert.equal(unknownSite.body.includes(app.home), false);
  // 响应安全头 no-store
  const overview = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/overview`, { headers: app.auth });
  assert.equal(overview.status, 200);
  assert.equal(String(overview.headers['cache-control']), 'no-store');
  assert.equal(String(overview.headers['x-content-type-options']), 'nosniff');
  // 不实现 Phase 3B/5 接口（templates 与 preview-build 已实现）
  for (const [method, url, body] of [
    ['POST', `/api/page-editor/sites/${siteId}/drafts`, {}],
    ['GET', `/api/page-editor/sites/${siteId}/drafts?pageId=x`, undefined],
    ['GET', `/page-editor-preview/${siteId}/pv1/index.html`, undefined],
  ]) {
    const res = await makeRequest(app.port, method, url, {
      headers: app.auth,
      ...(body !== undefined ? { body } : {}),
    });
    assert.equal(res.status, 404, `${method} ${url} 应未实现（404）`);
  }
});

/* ================================================================== */
/* 2. 只读信息接口                                                     */
/* ================================================================== */

test('API overview / pages / state / page/open / files/read：白名单与敏感路径拦截', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  // overview
  const overview = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/overview`, { headers: app.auth });
  assert.equal(overview.status, 200, overview.body);
  const ov = overview.json;
  assert.equal(ov.ok, true);
  assert.equal(ov.site.id, siteId);
  assert.equal(ov.supportLevel, 'L1');
  assert.equal(ov.contract, 'sf-contract@1');
  assert.equal(ov.templateVersion, 2);
  assert.equal(ov.capabilities.blocks, true);
  assert.equal(ov.capabilities.source, true);
  assert.equal(ov.capabilities.css, true);
  assert.equal(ov.capabilities.tokens, true);
  assert.equal(ov.capabilities.preview, true);
  assert.equal(ov.capabilities.templates, true);
  assert.deepEqual(ov.duplicateBlockIds, []);
  assert.equal(Array.isArray(ov.templates), true);
  assert.equal(ov.templates.length, 0);
  assert.equal(ov.lock.active, false);
  assert.equal(ov.task.busy, false);
  assert.ok(ov.pages.some((p) => p.id === 'page:src/pages/index.astro'));
  assert.ok(ov.pages.some((p) => p.id === 'layout:src/layouts/Base.astro'));
  assert.ok(ov.pages.some((p) => p.id === 'page-type:article'));
  assert.ok(ov.editableFiles.some((f) => f.rel === 'src/styles/sf-custom.css'));
  assert.equal(overview.body.includes(app.l1Dir), false, '不得泄露站点绝对路径');
  assert.equal(overview.body.includes(app.home), false, '不得泄露数据目录');

  // pages
  const pages = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/pages?rescan=1`, { headers: app.auth });
  assert.equal(pages.status, 200);
  assert.equal(pages.json.rescan, true);
  const homePage = pages.json.pages.find((p) => p.id === 'page:src/pages/index.astro');
  assert.equal(homePage.pageKey, 'home');
  assert.equal(homePage.blockEditing, true);
  assert.equal(homePage.siteImport, true);
  assert.deepEqual(homePage.blocks.map((b) => b.blockId), ['home-hero', 'home-tag-cloud', 'home-section-head']);
  const tagCloud = homePage.blocks.find((b) => b.blockId === 'home-tag-cloud');
  assert.equal(tagCloud.inExpression, true);
  assert.deepEqual(tagCloud.allowedOps, ['select', 'style', 'hide']);

  // state
  const state = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state`, { headers: app.auth });
  assert.equal(state.status, 200);
  assert.equal(state.json.contract, 'sf-contract@1');
  assert.equal(state.json.cursor, 0);
  assert.equal(state.json.lock.active, false);
  assert.equal(state.json.lock.role, 'read');
  assert.equal(state.json.task.busy, false);
  assert.equal(state.json.canWrite, false);
  assert.equal(typeof state.json.time, 'string');
  const stateWithMine = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state?clientId=nobody&tabId=t1&lockId=lock_x`, { headers: app.auth });
  assert.equal(stateWithMine.json.lock.mine, false);

  // page/open
  const open = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/page/open`, {
    headers: app.auth, body: { pageId: 'page:src/pages/index.astro' },
  });
  assert.equal(open.status, 200, open.body);
  const openJson = open.json;
  const rels = openJson.files.map((f) => f.rel);
  for (const rel of ['src/pages/index.astro', 'src/layouts/Base.astro', 'src/styles/global.css', 'src/styles/sf-custom.css', 'src/data/site.json']) {
    assert.ok(rels.includes(rel), `page/open 应包含 ${rel}`);
  }
  const idxFile = openJson.files.find((f) => f.rel === 'src/pages/index.astro');
  assert.equal(idxFile.exists, true);
  assert.equal(idxFile.content, INDEX_ASTRO);
  assert.equal(idxFile.siteImport, true);
  assert.ok(idxFile.frontmatterSpan && idxFile.frontmatterSpan.sha256);
  assert.equal(idxFile.readOnly, false);
  assert.equal(idxFile.rules.frontmatterLocked, true);
  assert.ok(idxFile.baseline.sha256);
  assert.ok(openJson.blocks.some((b) => b.blockId === 'home-hero' && b.allowedOps.includes('replace')));
  assert.ok(openJson.blocks.some((b) => b.blockId === 'layout-main' && b.shared === true && b.impact === 'site'));
  assert.ok(openJson.blockTree.length >= 1);
  assert.equal(openJson.draft, null);
  assert.equal(openJson.lock.active, false);
  assert.equal(openJson.task.busy, false);
  assert.equal(open.body.includes(app.l1Dir), false);
  // page-type article
  const openArticle = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/page/open`, {
    headers: app.auth, body: { pageId: 'page-type:article' },
  });
  assert.equal(openArticle.status, 200);
  assert.ok(openArticle.json.files.some((f) => f.rel === 'src/pages/posts/[...slug].astro'));
  assert.ok(openArticle.json.blocks.some((b) => b.blockId === 'article-prose' && b.hideable === false));
  // 错误 pageId
  const noPageId = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/page/open`, { headers: app.auth, body: {} });
  assert.equal(noPageId.status, 400);
  const badPage = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/page/open`, { headers: app.auth, body: { pageId: 'page:src/pages/nope.astro' } });
  assert.equal(badPage.status, 404);
  assert.equal(badPage.json.code, 'PAGE_NOT_FOUND');
  const traversalPage = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/page/open`, { headers: app.auth, body: { pageId: 'page:../.env' } });
  assert.equal(traversalPage.status, 404);

  // files/read 白名单
  const read = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, {
    headers: app.auth, body: { paths: ['src/styles/global.css', 'src/pages/index.astro'] },
  });
  assert.equal(read.status, 200);
  assert.equal(read.json.files.length, 2);
  assert.ok(read.json.files[0].content.includes('--accent'));
  // 被拒路径：敏感文件/禁止目录/穿越/越界/敏感配置
  for (const rel of [
    '.env', 'secrets.json', '.git/config', 'node_modules/pkg/index.js', 'dist/index.html',
    'package.json', 'astro.config.mjs', 'src/styles/theme.css', '../outside.astro',
    'src/pages/../../.env', '%2e%2e/secret', 'src\\pages\\index.astro', 'C:/Windows/win.ini',
    'src/pages/CON.astro', 'public/pic.svg',
  ]) {
    const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, {
      headers: app.auth, body: { paths: [rel] },
    });
    assert.ok([400, 403, 404].includes(res.status), `${rel} 应被拒绝，实际 ${res.status} ${res.body}`);
    assert.equal(res.body.includes('ghp_'), false, `${rel} 响应不得泄露凭据`);
    assert.equal(res.body.includes('supersecret'), false);
    assert.equal(res.body.includes('SECRET_TOKEN'), false);
    assert.equal(res.body.includes(app.l1Dir), false);
  }
  // 数量限制/重复/空
  const tooMany = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, {
    headers: app.auth, body: { paths: Array.from({ length: 17 }, (_v, i) => `src/pages/p${i}.astro`) },
  });
  assert.equal(tooMany.status, 400);
  const dup = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, {
    headers: app.auth, body: { paths: ['src/pages/index.astro', 'src/pages/index.astro'] },
  });
  assert.equal(dup.status, 400);
  const empty = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/files/read`, { headers: app.auth, body: { paths: [] } });
  assert.equal(empty.status, 400);
});

/* ================================================================== */
/* 3. 编辑锁全链路                                                     */
/* ================================================================== */

test('API 编辑锁：acquire/只读/心跳/接管/释放/state 对账；写操作缺锁 409 LOCK_LOST', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const lockUrl = `/api/page-editor/sites/${siteId}/lock`;
  const lockA = await acquireLock(app, siteId, 'client-a', 'tab-a');
  assert.equal(lockA.granted, true);
  assert.equal(lockA.role, 'write');
  assert.match(lockA.lockId, /^lock_[0-9a-f]+$/);
  assert.equal(lockA.holder.clientId, 'client-a');
  assert.ok(Date.parse(lockA.expiresAt) > Date.now());
  // 第二个会话 acquire → 只读，返回持有者
  const lockB = await acquireLock(app, siteId, 'client-b', 'tab-b');
  assert.equal(lockB.granted, false);
  assert.equal(lockB.role, 'read');
  assert.equal(lockB.holder.clientId, 'client-a');
  assert.equal(lockB.lockId, undefined);
  // state 对账
  const stateA = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state?clientId=client-a&tabId=tab-a`, { headers: app.auth });
  assert.equal(stateA.json.lock.active, true);
  assert.equal(stateA.json.lock.mine, true);
  assert.equal(stateA.json.lock.role, 'write');
  assert.equal(stateA.json.lock.holder.clientId, 'client-a');
  const stateB = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state?clientId=client-b&tabId=tab-b`, { headers: app.auth });
  assert.equal(stateB.json.lock.mine, false);
  assert.equal(stateB.json.lock.role, 'read');
  const stateByLockId = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state?lockId=${lockA.lockId}`, { headers: app.auth });
  assert.equal(stateByLockId.json.lock.mine, true);
  assert.equal(stateByLockId.json.canWrite, true);
  // 心跳续期
  const hb = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'heartbeat', clientId: 'client-a', tabId: 'tab-a', lockId: lockA.lockId } });
  assert.equal(hb.status, 200);
  assert.equal(hb.json.granted, true);
  assert.equal(hb.json.role, 'write');
  assert.equal(hb.json.lockId, lockA.lockId);
  // 错误 lockId 心跳 → taken_over / 只读
  const hbWrong = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'heartbeat', clientId: 'client-b', tabId: 'tab-b', lockId: 'lock_wrong' } });
  assert.equal(hbWrong.json.granted, false);
  assert.equal(hbWrong.json.role, 'read');
  assert.equal(hbWrong.json.reason, 'taken_over');
  assert.equal(hbWrong.json.code, 'LOCK_LOST');

  // 保存缺锁/错锁 → 409 LOCK_LOST，零写入
  const about = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const newContent = about.content.replace('第一版正文', '第二版正文');
  const saveBase = {
    requestId: 'api-lock-save-1',
    files: [{ rel: 'src/pages/about.astro', content: newContent, baseline: { sha256: about.sha256, size: about.size } }],
  };
  for (const lockId of [undefined, 'lock_wrong']) {
    const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
      headers: app.auth,
      body: { ...saveBase, requestId: `api-lock-save-${lockId || 'none'}`, ...(lockId ? { lockId } : {}) },
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'LOCK_LOST');
  }
  assert.equal(fs.readFileSync(path.join(app.l1Dir, 'src/pages/about.astro'), 'utf8'), ABOUT_ASTRO);
  // 合法 lockId 保存成功
  const saveOk = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: app.auth, body: { ...saveBase, requestId: 'api-lock-save-ok', lockId: lockA.lockId },
  });
  assert.equal(saveOk.status, 200, saveOk.body);
  assert.equal(saveOk.json.ok, true);
  assert.match(saveOk.json.snapshotId, /^snap_/);
  // 幂等重放
  const replay = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: app.auth, body: { ...saveBase, requestId: 'api-lock-save-ok', lockId: lockA.lockId },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.snapshotId, saveOk.json.snapshotId);
  const snaps = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth });
  assert.equal(snaps.json.snapshots.length, 1);
  // 同一会话重新 acquire 续期保持 lockId
  const lockA2 = await acquireLock(app, siteId, 'client-a', 'tab-a');
  assert.equal(lockA2.granted, true);
  assert.equal(lockA2.lockId, lockA.lockId);

  // 接管：B takeover → 新 lockId；A 心跳 taken_over，A 保存 LOCK_LOST
  const takeover = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'takeover', clientId: 'client-b', tabId: 'tab-b', holderLabel: '接管B' } });
  assert.equal(takeover.status, 200);
  assert.equal(takeover.json.granted, true);
  assert.equal(takeover.json.role, 'write');
  assert.notEqual(takeover.json.lockId, lockA.lockId);
  assert.equal(takeover.json.previousHolder.clientId, 'client-a');
  const hbA = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'heartbeat', clientId: 'client-a', tabId: 'tab-a', lockId: lockA.lockId } });
  assert.equal(hbA.json.granted, false);
  assert.equal(hbA.json.reason, 'taken_over');
  // A 不得自动抢占，返回只读与当前持有者
  const acqA2 = await acquireLock(app, siteId, 'client-a', 'tab-a');
  assert.equal(acqA2.granted, false);
  assert.equal(acqA2.role, 'read');
  assert.equal(acqA2.holder.clientId, 'client-b');
  // A 旧 lockId 保存被拒
  const about2 = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const saveStale = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: app.auth,
    body: {
      requestId: 'api-lock-save-stale', lockId: lockA.lockId,
      files: [{ rel: 'src/pages/about.astro', content: about2.content.replace('第二版正文', '第三版'), baseline: { sha256: about2.sha256, size: about2.size } }],
    },
  });
  assert.equal(saveStale.status, 409);
  assert.equal(saveStale.json.code, 'LOCK_LOST');
  // 错误会话释放无效
  const relWrong = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'release', clientId: 'client-a', tabId: 'tab-a', lockId: takeover.json.lockId } });
  assert.equal(relWrong.json.released, false);
  // B 正确释放
  const relB = await makeRequest(app.port, 'POST', lockUrl, { headers: app.auth, body: { op: 'release', clientId: 'client-b', tabId: 'tab-b', lockId: takeover.json.lockId } });
  assert.equal(relB.json.released, true);
  const stateAfter = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state`, { headers: app.auth });
  assert.equal(stateAfter.json.lock.active, false);
  // 释放后 A 可重新获取写锁
  const lockA3 = await acquireLock(app, siteId, 'client-a', 'tab-a');
  assert.equal(lockA3.granted, true);
  assert.equal(lockA3.role, 'write');
});

/* ================================================================== */
/* 4. 保存事务全链路                                                   */
/* ================================================================== */

test('API 保存：冲突/显式覆盖/frontmatter/重复 ID/托管 CSS/brand 白名单/路径安全/413', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const lock = await acquireLock(app, siteId, 'client-save', 'tab-save');
  const lockId = lock.lockId;
  const saveUrl = `/api/page-editor/sites/${siteId}/save`;
  const idxDisk = path.join(app.l1Dir, 'src/pages/index.astro');
  const aboutDisk = path.join(app.l1Dir, 'src/pages/about.astro');

  // 成功保存：改正文、保留 frontmatter
  const idx = await readFileInfo(app, siteId, 'src/pages/index.astro');
  const idxV1 = idx.content.replace('你好，世界', '第二版正文');
  const ok = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-1', lockId,
      files: [{ rel: 'src/pages/index.astro', content: idxV1, baseline: { sha256: idx.sha256, size: idx.size } }],
    },
  });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.unchanged, false);
  assert.match(ok.json.snapshotId, /^snap_/);
  assert.equal(ok.json.files[0].rel, 'src/pages/index.astro');
  assert.equal(ok.json.files[0].sha256, crypto.createHash('sha256').update(idxV1).digest('hex'));
  assert.equal(fs.readFileSync(idxDisk, 'utf8'), idxV1);
  assert.ok(fs.readFileSync(idxDisk, 'utf8').startsWith('---\nimport site from \'../data/site.json\';\n'));
  // 幂等重放
  const replay = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-1', lockId,
      files: [{ rel: 'src/pages/index.astro', content: idxV1, baseline: { sha256: idx.sha256, size: idx.size } }],
    },
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, ok.json);
  const snapsAfter1 = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth });
  assert.equal(snapsAfter1.json.snapshots.length, 1);
  const snapId1 = ok.json.snapshotId;
  // 快照文件读取旧内容
  const snapFile = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots/${snapId1}/file?rel=${encodeURIComponent('src/pages/index.astro')}`, { headers: app.auth });
  assert.equal(snapFile.status, 200);
  assert.equal(snapFile.json.content, INDEX_ASTRO);

  // frontmatter 修改 → 409 FRONTMATTER_LOCKED 零写入
  const curIdx = await readFileInfo(app, siteId, 'src/pages/index.astro');
  const changedFm = curIdx.content.replace('import Base from', '// touched\nimport Base from');
  const fmRes = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-fm', lockId,
      files: [{ rel: 'src/pages/index.astro', content: changedFm, baseline: { sha256: curIdx.sha256, size: curIdx.size } }],
    },
  });
  assert.equal(fmRes.status, 409);
  assert.equal(fmRes.json.code, 'FRONTMATTER_LOCKED');
  assert.equal(fs.readFileSync(idxDisk, 'utf8'), idxV1);

  // 外部修改 → 409 CONFLICT（含 conflicts/diskTime），零写入；explicit overwrite 校验 expected
  const externalContent = `${idxV1}\n<!-- external edit -->\n`;
  fs.writeFileSync(idxDisk, externalContent);
  const diskSha = crypto.createHash('sha256').update(externalContent).digest('hex');
  const staleBaseline = { sha256: curIdx.sha256, size: curIdx.size };
  const submitV2 = curIdx.content.replace('第二版正文', '我的覆盖');
  const conflict = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-conflict', lockId, files: [{ rel: 'src/pages/index.astro', content: submitV2, baseline: staleBaseline }] },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, 'CONFLICT');
  assert.equal(Array.isArray(conflict.json.conflicts), true);
  assert.equal(conflict.json.conflicts[0].rel, 'src/pages/index.astro');
  assert.equal(conflict.json.conflicts[0].reason, 'modified');
  assert.equal(conflict.json.conflicts[0].baselineSha, curIdx.sha256);
  assert.equal(conflict.json.conflicts[0].disk.sha256, diskSha);
  assert.ok(conflict.json.diskTime);
  assert.equal(fs.readFileSync(idxDisk, 'utf8'), externalContent);
  const snapsBeforeOverwrite = (await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth })).json.snapshots.length;
  assert.equal(snapsBeforeOverwrite, 1, '冲突不创建快照');
  // 错误 expected → 仍冲突
  const wrongExpected = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-overwrite-bad', lockId, mode: 'overwrite', expected: { 'src/pages/index.astro': '0'.repeat(64) },
      files: [{ rel: 'src/pages/index.astro', content: submitV2, baseline: staleBaseline }],
    },
  });
  assert.equal(wrongExpected.status, 409);
  assert.equal(wrongExpected.json.code, 'CONFLICT');
  // 正确 expected → 覆盖成功，快照保留磁盘版本
  const overwrite = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-overwrite-ok', lockId, mode: 'overwrite', expected: { 'src/pages/index.astro': diskSha },
      files: [{ rel: 'src/pages/index.astro', content: submitV2, baseline: staleBaseline }],
    },
  });
  assert.equal(overwrite.status, 200, overwrite.body);
  assert.equal(fs.readFileSync(idxDisk, 'utf8'), submitV2);
  const overwriteSnapFile = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots/${overwrite.json.snapshotId}/file?rel=${encodeURIComponent('src/pages/index.astro')}`, { headers: app.auth });
  assert.equal(overwriteSnapFile.json.content, externalContent);

  // 重复区块 ID（修改 about.astro 的 about-card → home-hero）→ 409 BLOCK_ID_DUPLICATE 零写入
  const about = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const dupContent = about.content.replace('data-sf-block="about-card"', 'data-sf-block="home-hero"');
  const dupRes = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-dup', lockId, files: [{ rel: 'src/pages/about.astro', content: dupContent, baseline: { sha256: about.sha256, size: about.size } }] },
  });
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.json.code, 'BLOCK_ID_DUPLICATE');
  assert.equal(fs.readFileSync(aboutDisk, 'utf8'), ABOUT_ASTRO);
  // 非法区块 ID → 400
  const badId = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-badid', lockId, files: [{ rel: 'src/pages/about.astro', content: about.content.replace('data-sf-block="about-card"', 'data-sf-block="Bad_ID"'), baseline: { sha256: about.sha256, size: about.size } }] },
  });
  assert.equal(badId.status, 400);
  assert.equal(badId.json.code, 'BLOCK_ID_INVALID');

  // brand：url 改动 → 409 FIELD_LOCKED；允许字段 → 200
  const brand = await readFileInfo(app, siteId, 'src/data/site.json');
  const brandData = JSON.parse(brand.content);
  const urlBad = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-brand-url', lockId, files: [{ rel: 'src/data/site.json', content: JSON.stringify({ ...brandData, url: 'https://evil.example' }), baseline: { sha256: brand.sha256, size: brand.size } }] },
  });
  assert.equal(urlBad.status, 409);
  assert.equal(urlBad.json.code, 'FIELD_LOCKED');
  assert.equal(urlBad.json.field, 'url');
  const brandOk = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-brand-ok', lockId, files: [{ rel: 'src/data/site.json', content: `${JSON.stringify({ ...brandData, title: 'API 新标题' }, null, 2)}\n`, baseline: { sha256: brand.sha256, size: brand.size } }] },
  });
  assert.equal(brandOk.status, 200, brandOk.body);
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.l1Dir, 'src/data/site.json'), 'utf8')).title, 'API 新标题');

  // 托管 CSS：损坏标记 409 MANAGED_CSS_BROKEN；缺 base 自动补齐；全局 CSS 括号错 400
  const sf = await readFileInfo(app, siteId, 'src/styles/sf-custom.css');
  const sfBroken = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-sf-broken', lockId, files: [{ rel: 'src/styles/sf-custom.css', content: `${SF_BASE_START}\n${SF_BASE_RULE}\n`, baseline: { sha256: sf.sha256, size: sf.size } }] },
  });
  assert.equal(sfBroken.status, 409);
  assert.equal(sfBroken.json.code, 'MANAGED_CSS_BROKEN');
  assert.equal(fs.readFileSync(path.join(app.l1Dir, 'src/styles/sf-custom.css'), 'utf8'), SF_CUSTOM);
  const sfNoBase = `${SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 12px; }\n${SF_BLOCKS_END}\n`;
  const sfOk = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-sf-ok', lockId, files: [{ rel: 'src/styles/sf-custom.css', content: sfNoBase, baseline: { sha256: sf.sha256, size: sf.size } }] },
  });
  assert.equal(sfOk.status, 200, sfOk.body);
  const sfDisk = fs.readFileSync(path.join(app.l1Dir, 'src/styles/sf-custom.css'), 'utf8');
  assert.match(sfDisk, /sf:base:start/);
  assert.match(sfDisk, /\[data-sf-block\]\[hidden\] \{ display: none !important; \}/);
  assert.match(sfDisk, /\[data-sf-block="home-hero"\] \{ padding-block: 12px; \}/);
  const globalCss = await readFileInfo(app, siteId, 'src/styles/global.css');
  const cssBad = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: { requestId: 'api-save-css-bad', lockId, files: [{ rel: 'src/styles/global.css', content: `${globalCss.content}\n.broken {`, baseline: { sha256: globalCss.sha256, size: globalCss.size } }] },
  });
  assert.equal(cssBad.status, 400);
  assert.equal(cssBad.json.code, 'CSS_INVALID');

  // 路径/白名单/大小/请求校验
  const forbiddenCases = [
    ['../escape.astro', 400],
    ['.env', 403],
    ['secrets.json', 403],
    ['package.json', 403],
    ['dist/index.html', 403],
    ['src/styles/theme.css', 403],
    ['src/pages/brand-new/deep.astro', 404],
  ];
  for (const [rel, status] of forbiddenCases) {
    const res = await makeRequest(app.port, 'POST', saveUrl, {
      headers: app.auth,
      body: { requestId: `api-save-path-${Math.random().toString(16).slice(2, 8)}`, lockId, files: [{ rel, content: 'x', baseline: null }] },
    });
    assert.equal(res.status, status, `${rel} 应返回 ${status}，实际 ${res.status} ${res.body}`);
  }
  const tooLarge = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth,
    body: {
      requestId: 'api-save-big', lockId,
      files: [{ rel: 'src/pages/about.astro', content: 'x'.repeat(256 * 1024 + 10), baseline: null }],
    },
  });
  assert.equal(tooLarge.status, 413);
  const badRequestId = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth, body: { requestId: 'bad id', lockId, files: [] },
  });
  assert.equal(badRequestId.status, 400);
  const noFiles = await makeRequest(app.port, 'POST', saveUrl, {
    headers: app.auth, body: { requestId: 'api-save-nofiles', lockId, files: [] },
  });
  assert.equal(noFiles.status, 400);
  // 保存后 about 仍为原内容（失败请求零写入）
  assert.equal(fs.readFileSync(aboutDisk, 'utf8'), ABOUT_ASTRO);
});

/* ================================================================== */
/* 5. 快照列表/详情/文件/plan/rollback/delete                          */
/* ================================================================== */

test('API 快照与回滚：列表/详情/文件/plan/rollback/幂等/PLAN_STALE/删除保护', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const lock = await acquireLock(app, siteId, 'client-rb', 'tab-rb');
  const lockId = lock.lockId;
  const base = `/api/page-editor/sites/${siteId}`;
  const aboutDisk = path.join(app.l1Dir, 'src/pages/about.astro');

  // 连续两次保存：v1（原）→ v2 → v3
  const f0 = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const v2 = f0.content.replace('第一版正文', '第二版正文');
  const save1 = await makeRequest(app.port, 'POST', `${base}/save`, {
    headers: app.auth,
    body: { requestId: 'api-rb-save1', lockId, files: [{ rel: 'src/pages/about.astro', content: v2, baseline: { sha256: f0.sha256, size: f0.size } }] },
  });
  assert.equal(save1.status, 200, save1.body);
  const snap1 = save1.json.snapshotId;
  const f1 = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const v3 = f1.content.replace('第二版正文', '第三版正文');
  const save2 = await makeRequest(app.port, 'POST', `${base}/save`, {
    headers: app.auth,
    body: { requestId: 'api-rb-save2', lockId, files: [{ rel: 'src/pages/about.astro', content: v3, baseline: { sha256: f1.sha256, size: f1.size } }] },
  });
  assert.equal(save2.status, 200, save2.body);
  const snap2 = save2.json.snapshotId;
  assert.notEqual(snap1, snap2);
  assert.equal(fs.readFileSync(aboutDisk, 'utf8'), v3);

  // 列表/详情/文件
  const list = await makeRequest(app.port, 'GET', `${base}/snapshots`, { headers: app.auth });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.snapshots.map((s) => s.id), [snap2, snap1]);
  assert.deepEqual(list.json.retention, { keepRecent: 20, keepDays: 30, minKeep: 1 });
  const listLimit = await makeRequest(app.port, 'GET', `${base}/snapshots?limit=1`, { headers: app.auth });
  assert.deepEqual(listLimit.json.snapshots.map((s) => s.id), [snap2]);
  assert.equal(listLimit.json.hasMore, true);
  const listBefore = await makeRequest(app.port, 'GET', `${base}/snapshots?limit=1&before=${snap2}`, { headers: app.auth });
  assert.deepEqual(listBefore.json.snapshots.map((s) => s.id), [snap1]);
  const detail = await makeRequest(app.port, 'GET', `${base}/snapshots/${snap1}`, { headers: app.auth });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.snapshot.id, snap1);
  assert.equal(detail.json.snapshot.kind, 'save');
  const missingDetail = await makeRequest(app.port, 'GET', `${base}/snapshots/snap_nope`, { headers: app.auth });
  assert.equal(missingDetail.status, 404);
  const file = await makeRequest(app.port, 'GET', `${base}/snapshots/${snap1}/file?rel=${encodeURIComponent('src/pages/about.astro')}`, { headers: app.auth });
  assert.equal(file.status, 200);
  assert.equal(file.json.content, ABOUT_ASTRO);
  const fileMissingRel = await makeRequest(app.port, 'GET', `${base}/snapshots/${snap1}/file?rel=${encodeURIComponent('src/pages/index.astro')}`, { headers: app.auth });
  assert.equal(fileMissingRel.status, 404);
  const fileTraversal = await makeRequest(app.port, 'GET', `${base}/snapshots/${snap1}/file?rel=${encodeURIComponent('../.env')}`, { headers: app.auth });
  assert.ok([400, 404].includes(fileTraversal.status));
  assert.equal(fileTraversal.body.includes('SECRET_TOKEN'), false);

  // plan
  const planRes = await makeRequest(app.port, 'POST', `${base}/snapshots/plan`, { headers: app.auth, body: { snapshotId: snap1 } });
  assert.equal(planRes.status, 200, planRes.body);
  const plan = planRes.json;
  assert.match(plan.planId, /^plan_/);
  assert.ok(Date.parse(plan.expiresAt) > Date.now());
  const change = plan.changes.find((c) => c.rel === 'src/pages/about.astro');
  assert.equal(change.action, 'restore');
  assert.equal(change.differs, true);
  assert.equal(change.targetSha, crypto.createHash('sha256').update(ABOUT_ASTRO).digest('hex'));
  assert.equal(change.currentSha, crypto.createHash('sha256').update(v3).digest('hex'));
  assert.equal(plan.warnings.length, 0);

  // rollback 错误分支：expected 不符 / planId 错 / 缺锁 → PLAN_STALE / LOCK_LOST，零写入
  const expected = { 'src/pages/about.astro': change.currentSha };
  const staleExpected = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: plan.planId, requestId: 'api-rb-bad1', lockId, expected: { 'src/pages/about.astro': '0'.repeat(64) } },
  });
  assert.equal(staleExpected.status, 409);
  assert.equal(staleExpected.json.code, 'PLAN_STALE');
  const stalePlan = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: 'plan_nope', requestId: 'api-rb-bad2', lockId, expected },
  });
  assert.equal(stalePlan.status, 409);
  assert.equal(stalePlan.json.code, 'PLAN_STALE');
  const noLock = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: plan.planId, requestId: 'api-rb-bad3', expected },
  });
  assert.equal(noLock.status, 409);
  assert.equal(noLock.json.code, 'LOCK_LOST');
  assert.equal(fs.readFileSync(aboutDisk, 'utf8'), v3, '失败回滚零写入');

  // rollback 成功：先建 pre-rollback 快照（保存当前 v3），恢复 v1
  const rollback = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: plan.planId, requestId: 'api-rb-ok', lockId, expected },
  });
  assert.equal(rollback.status, 200, rollback.body);
  assert.equal(rollback.json.ok, true);
  assert.equal(rollback.json.unchanged, false);
  assert.equal(rollback.json.rolledBackTo, snap1);
  assert.match(rollback.json.snapshotId, /^snap_/);
  assert.equal(fs.readFileSync(aboutDisk, 'utf8'), ABOUT_ASTRO);
  const preSnap = await makeRequest(app.port, 'GET', `${base}/snapshots/${rollback.json.snapshotId}`, { headers: app.auth });
  assert.equal(preSnap.status, 200);
  assert.equal(preSnap.json.snapshot.kind, 'pre-rollback');
  const preFile = await makeRequest(app.port, 'GET', `${base}/snapshots/${rollback.json.snapshotId}/file?rel=${encodeURIComponent('src/pages/about.astro')}`, { headers: app.auth });
  assert.equal(preFile.json.content, v3, '回滚前快照应保存当前（v3）内容');
  // 幂等重放
  const replay = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: plan.planId, requestId: 'api-rb-ok', lockId, expected },
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, rollback.json);
  // 回滚后同一快照再次 plan：无差异 → rollback unchanged
  const plan2Res = await makeRequest(app.port, 'POST', `${base}/snapshots/plan`, { headers: app.auth, body: { snapshotId: snap1 } });
  assert.equal(plan2Res.status, 200);
  assert.equal(plan2Res.json.changes.find((c) => c.rel === 'src/pages/about.astro').differs, false);
  const rollback2 = await makeRequest(app.port, 'POST', `${base}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: snap1, planId: plan2Res.json.planId, requestId: 'api-rb-unchanged', lockId, expected: {} },
  });
  assert.equal(rollback2.status, 200, rollback2.body);
  assert.equal(rollback2.json.unchanged, true);
  assert.equal(rollback2.json.snapshotId, null);

  // 删除：最新 1 个不可删（409），其它可删，未知 404
  const listAfter = await makeRequest(app.port, 'GET', `${base}/snapshots`, { headers: app.auth });
  assert.equal(listAfter.json.snapshots.length, 3);
  const newest = listAfter.json.snapshots[0].id;
  const deleteHeaders = { ...app.auth, 'Content-Type': 'application/json' };
  const delProtected = await makeRequest(app.port, 'DELETE', `${base}/snapshots/${newest}`, { headers: deleteHeaders });
  assert.equal(delProtected.status, 409);
  assert.equal(delProtected.json.code, 'SNAPSHOT_PROTECTED');
  const delOk = await makeRequest(app.port, 'DELETE', `${base}/snapshots/${snap1}`, { headers: deleteHeaders });
  assert.equal(delOk.status, 200, delOk.body);
  assert.equal(delOk.json.deleted, snap1);
  const delMissing = await makeRequest(app.port, 'DELETE', `${base}/snapshots/snap_missing`, { headers: deleteHeaders });
  assert.equal(delMissing.status, 404);
});

/* ================================================================== */
/* 6. 多层级站点（L2b / L3）                                           */
/* ================================================================== */

test('API 多层级站点：L2b 静态站点保存与限制；L3 只读拒绝写入', async (t) => {
  const app = await startServer(t, {
    extraSites: [
      { id: 'site_static', name: '静态站点', files: staticSiteFiles(), outDir: 'dist' },
      { id: 'site_hexo', name: 'Hexo 站点', files: hexoSiteFiles(), outDir: 'public' },
    ],
  });
  // —— L2b 静态 ——
  const ov = await makeRequest(app.port, 'GET', '/api/page-editor/sites/site_static/overview', { headers: app.auth });
  assert.equal(ov.status, 200, ov.body);
  assert.equal(ov.json.supportLevel, 'L2b');
  assert.equal(ov.json.capabilities.blocks, false);
  assert.equal(ov.json.capabilities.source, true);
  assert.equal(ov.json.capabilities.css, true);
  assert.equal(ov.json.capabilities.tokens, true);
  assert.equal(ov.json.capabilities.siteInfo, false);
  assert.ok(ov.json.pages.some((p) => p.id === 'page:index.html' && p.blockEditing === false));
  const lock = await acquireLock(app, 'site_static', 'client-static', 'tab-static');
  const open = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_static/page/open', { headers: app.auth, body: { pageId: 'page:index.html' } });
  assert.equal(open.status, 200);
  const htmlFile = open.json.files.find((f) => f.rel === 'index.html');
  assert.ok(htmlFile && htmlFile.content.includes('Static Home'));
  assert.ok(open.json.files.some((f) => f.rel === 'css/app.css' && f.content.includes('--accent')));
  const newHtml = htmlFile.content.replace('Static Home', 'Static Home Edited');
  // 保存 .html + .css 允许
  const cssFile = open.json.files.find((f) => f.rel === 'css/app.css');
  const saveStatic = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_static/save', {
    headers: app.auth,
    body: {
      requestId: 'api-static-save-1', lockId: lock.lockId,
      files: [
        { rel: 'index.html', content: newHtml, baseline: { sha256: htmlFile.sha256, size: htmlFile.size } },
        { rel: 'css/app.css', content: `${cssFile.content}\n/* ok */\n`, baseline: { sha256: cssFile.sha256, size: cssFile.size } },
      ],
    },
  });
  assert.equal(saveStatic.status, 200, saveStatic.body);
  assert.ok(fs.readFileSync(path.join(app.dirOf('site_static'), 'index.html'), 'utf8').includes('Static Home Edited'));
  // 不可写路径：package.json / dist / ../ / public
  for (const [rel, status] of [['package.json', 403], ['dist/index.html', 403], ['../x.html', 400], ['public/x.html', 403]]) {
    const res = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_static/save', {
      headers: app.auth,
      body: { requestId: `api-static-bad-${Math.random().toString(16).slice(2, 8)}`, lockId: lock.lockId, files: [{ rel, content: 'x', baseline: null }] },
    });
    assert.equal(res.status, status, `${rel} 应 ${status}`);
  }
  const staticRead = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_static/files/read', {
    headers: app.auth, body: { paths: ['../etc/passwd', 'dist/index.html', 'package.json'] },
  });
  assert.ok([400, 403].includes(staticRead.status));

  // —— L3 只读 ——
  const ov3 = await makeRequest(app.port, 'GET', '/api/page-editor/sites/site_hexo/overview', { headers: app.auth });
  assert.equal(ov3.status, 200);
  assert.equal(ov3.json.supportLevel, 'L3');
  assert.equal(ov3.json.readOnly, true);
  assert.equal(ov3.json.capabilities.source, false);
  assert.equal(ov3.json.capabilities.css, false);
  assert.deepEqual(ov3.json.pages, []);
  assert.deepEqual(ov3.json.editableFiles, []);
  assert.ok(ov3.json.warnings.some((w) => w.code === 'READ_ONLY_LEVEL'));
  const lock3 = await acquireLock(app, 'site_hexo', 'client-hexo', 'tab-hexo');
  const hexoBefore = fs.readFileSync(path.join(app.dirOf('site_hexo'), 'themes/x/source/style.css'), 'utf8');
  const save3 = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_hexo/save', {
    headers: app.auth,
    body: {
      requestId: 'api-hexo-save', lockId: lock3.lockId,
      files: [{ rel: 'themes/x/source/style.css', content: 'body{display:none}', baseline: null }],
    },
  });
  assert.equal(save3.status, 403);
  assert.equal(save3.json.code, 'LEVEL_READ_ONLY');
  assert.equal(fs.readFileSync(path.join(app.dirOf('site_hexo'), 'themes/x/source/style.css'), 'utf8'), hexoBefore);
  const read3 = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_hexo/files/read', {
    headers: app.auth, body: { paths: ['_config.yml'] },
  });
  assert.equal(read3.status, 403);
  const open3 = await makeRequest(app.port, 'POST', '/api/page-editor/sites/site_hexo/page/open', { headers: app.auth, body: { pageId: 'page:_config.yml' } });
  assert.equal(open3.status, 404);
});

/* ================================================================== */
/* 7. 事件流                                                           */
/* ================================================================== */

test('API 事件流：无令牌 401、poll=1 状态、NDJSON hello/lock/file-changed/self-saved 与断开清理', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const eventsUrl = `/api/page-editor/sites/${siteId}/events`;
  // 无令牌 / 坏 Origin
  const noAuth = await makeRequest(app.port, 'GET', eventsUrl);
  assert.equal(noAuth.status, 401);
  const badOrigin = await makeRequest(app.port, 'GET', `${eventsUrl}?poll=1`, { headers: { ...app.auth, Origin: 'http://evil.example' } });
  assert.equal(badOrigin.status, 403);
  // poll=1 退化状态读取
  const poll = await makeRequest(app.port, 'GET', `${eventsUrl}?poll=1`, { headers: app.auth });
  assert.equal(poll.status, 200);
  assert.equal(poll.json.poll, true);
  assert.equal(poll.json.contract, 'sf-contract@1');
  assert.equal(poll.json.cursor, 0);
  assert.equal(poll.json.lock.active, false);
  assert.equal(poll.json.task.busy, false);
  assert.equal(String(poll.headers['cache-control']), 'no-store');

  // 打开事件流（fetch 头传令牌模型的等价验证）
  const stream = await openEventStream(app.port, eventsUrl, app.auth);
  t.after(() => stream.close());
  assert.equal(stream.status, 200);
  assert.match(String(stream.headers['content-type'] || ''), /application\/x-ndjson/);
  assert.equal(String(stream.headers['cache-control']), 'no-store');
  const hello = await stream.waitFor((e) => e.type === 'hello', 3000);
  assert.equal(hello.siteId, siteId);
  assert.equal(hello.contract, 'sf-contract@1');
  assert.equal(hello.cursor, 0);
  assert.equal(hello.lock.active, false);
  assert.equal(hello.task.busy, false);

  // 锁事件
  const lock = await acquireLock(app, siteId, 'client-stream', 'tab-stream');
  const lockEvent = await stream.waitFor((e) => e.type === 'lock' && e.lock && e.lock.active === true, 3000);
  assert.equal(lockEvent.lock.holder.clientId, 'client-stream');
  assert.equal(lockEvent.lock.role, 'read');
  assert.ok(lockEvent.cursor >= 1);
  const stateAfterLock = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state`, { headers: app.auth });
  assert.equal(stateAfterLock.json.lock.active, true);
  assert.ok(stateAfterLock.json.cursor >= lockEvent.cursor);

  // 外部文件改动 → file-changed（watcher 启动于首个流订阅）
  const cssPath = path.join(app.l1Dir, 'src/styles/global.css');
  fs.appendFileSync(cssPath, '\n.external-api-change { color: teal; }\n');
  const fileEvent = await stream.waitFor((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css', 6000);
  assert.equal(typeof fileEvent.mtimeMs, 'number');
  assert.equal(typeof fileEvent.size, 'number');
  assert.equal(Object.prototype.hasOwnProperty.call(fileEvent, 'content'), false);

  // 自身保存 → self-saved（不报 file-changed）
  await stream.waitFor((e) => e.type === 'lock' && e.lock.holder && e.lock.holder.clientId === 'client-stream', 1000).catch(() => null);
  const about = await readFileInfo(app, siteId, 'src/pages/about.astro');
  const savedContent = about.content.replace('第一版正文', '事件流自保存');
  const saveRes = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/save`, {
    headers: app.auth,
    body: { requestId: 'api-events-save', lockId: lock.lockId, files: [{ rel: 'src/pages/about.astro', content: savedContent, baseline: { sha256: about.sha256, size: about.size } }] },
  });
  assert.equal(saveRes.status, 200, saveRes.body);
  const selfEvent = await stream.waitFor((e) => e.type === 'self-saved' && e.rel === 'src/pages/about.astro', 6000);
  assert.equal(selfEvent.type, 'self-saved');
  await tick(300);
  assert.equal(stream.events.some((e) => e.type === 'file-changed' && e.rel === 'src/pages/about.astro'), false, '自身写入不得报 file-changed');

  // /state?since=cursor 兜底能拿到遗漏事件
  const sinceState = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state?since=0`, { headers: app.auth });
  assert.equal(sinceState.status, 200);
  assert.ok(Array.isArray(sinceState.json.events));
  assert.ok(sinceState.json.events.some((e) => e.type === 'lock'));
  assert.ok(sinceState.json.cursor >= selfEvent.cursor);

  // 断开流后再连：服务保持健康，新流可收到 hello；订阅计数释放不崩溃
  stream.close();
  await tick(150);
  const stream2 = await openEventStream(app.port, eventsUrl, app.auth);
  t.after(() => stream2.close());
  const hello2 = await stream2.waitFor((e) => e.type === 'hello', 3000);
  assert.equal(hello2.type, 'hello');
  assert.ok(hello2.cursor >= selfEvent.cursor);
  stream2.close();
  const health = await makeRequest(app.port, 'GET', '/api/health');
  assert.equal(health.status, 200);
});

/* ================================================================== */
/* 8. 预览策略等价回归（/preview、/site-assets、工作台 CSP）            */
/* ================================================================== */

test('预览策略等价回归：/preview CSP/路径改写/拦截，/site-assets sandbox，工作台 CSP 不变', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  // 预览 HTML：sandbox CSP + 根路径改写
  const html = await makeRequest(app.port, 'GET', `/preview/${siteId}/`);
  assert.equal(html.status, 200);
  assert.equal(String(html.headers['content-security-policy']), 'sandbox allow-scripts allow-forms allow-popups allow-modals');
  assert.match(html.body, /href="\/preview\/site_l1\/css\/a\.css"/);
  assert.match(html.body, /src="\/preview\/site_l1\/cover\.svg"/);
  assert.match(html.body, /srcset="\/preview\/site_l1\/cover\.svg 1x, \/preview\/site_l1\/cover2\.svg 2x"/);
  // 预览 CSS：根路径 url() 改写、无 CSP sandbox
  const css = await makeRequest(app.port, 'GET', `/preview/${siteId}/css/a.css`);
  assert.equal(css.status, 200);
  assert.match(css.body, /url\(\/preview\/site_l1\/img\/bg\.png\)/);
  assert.equal(css.headers['content-security-policy'], undefined);
  // SVG / XML 带 sandbox CSP；不含 allow-top-navigation
  for (const name of ['evil.svg', 'feed.xml']) {
    const res = await makeRequest(app.port, 'GET', `/preview/${siteId}/${name}`);
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-security-policy'] || ''), /sandbox/);
    assert.doesNotMatch(String(res.headers['content-security-policy'] || ''), /allow-top-navigation/);
  }
  // 预览/素材路径拦截
  for (const url of [
    `/preview/${siteId}/.git/config`, `/preview/${siteId}/.env`, `/preview/${siteId}/secrets.json`,
    `/site-assets/${siteId}/.git/config`, `/site-assets/${siteId}/.env`,
  ]) {
    const res = await makeRequest(app.port, 'GET', url);
    assert.equal(res.status, 404, `${url} 应 404`);
    assert.equal(res.body.includes('supersecret'), false);
    assert.equal(res.body.includes('SECRET_TOKEN'), false);
    assert.equal(res.body.includes('ghp_'), false);
  }
  // 素材路由 sandbox 更严格（无脚本）
  const asset = await makeRequest(app.port, 'GET', `/site-assets/${siteId}/pic.svg`);
  assert.equal(asset.status, 200);
  assert.equal(String(asset.headers['content-security-policy']), 'sandbox');
  assert.equal(String(asset.headers['cross-origin-resource-policy'] || ''), '');
  // 工作台自身静态资源带 CORP 与原 CSP，index 注入令牌
  const index = await makeRequest(app.port, 'GET', '/');
  assert.equal(index.status, 200);
  assert.equal(String(index.headers['cross-origin-resource-policy']), 'same-origin');
  const indexCsp = String(index.headers['content-security-policy'] || '');
  assert.match(indexCsp, /script-src 'self'/);
  assert.match(indexCsp, /frame-src 'self'/);
  assert.match(indexCsp, /connect-src 'self'/);
  assert.match(indexCsp, /img-src 'self' data: blob: https:/);
  assert.equal(index.body.includes(app.token), true);
  // 普通静态资源不带页面 CSP（保持原行为）
  const appJs = await makeRequest(app.port, 'GET', '/js/app.js');
  assert.equal(appJs.status, 200);
  assert.equal(appJs.headers['content-security-policy'], undefined);
  assert.equal(String(appJs.headers['cross-origin-resource-policy']), 'same-origin');
  // /api/health 无令牌可用；已有接口不受影响
  const health = await makeRequest(app.port, 'GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.app, 'siteforge');
  const bootstrap = await makeRequest(app.port, 'GET', '/api/bootstrap', { headers: app.auth });
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.json.app.name, 'SiteForge');
});
