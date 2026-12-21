import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createSiteFromTemplate } from '../src/projects.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function rmDir(dir) {
  for (let i = 0; i < 6; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* retry */ }
  }
}

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function stripContractMarkers(dir) {
  const walk = (abs) => {
    for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
      const p = path.join(abs, item.name);
      if (item.isDirectory()) {
        walk(p);
      } else if (item.isFile() && p.toLowerCase().endsWith('.astro')) {
        const text = fs.readFileSync(p, 'utf8');
        const stripped = text.replace(/<!--\s*sf-contract:1\s*-->\r?\n?/g, '');
        if (stripped !== text) fs.writeFileSync(p, stripped);
      }
    }
  };
  walk(dir);
}

function snapshotTree(dir) {
  const map = new Map();
  const walk = (abs, rel) => {
    for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${item.name}` : item.name;
      const a = path.join(abs, item.name);
      if (item.isDirectory()) walk(a, r);
      else if (item.isFile()) map.set(r, sha256(fs.readFileSync(a)));
    }
  };
  walk(dir, '');
  return map;
}

function assertTreeUnchanged(before, dir, msg = '站点目录不应被修改') {
  const after = snapshotTree(dir);
  assert.deepEqual([...after.entries()].sort(), [...before.entries()].sort(), msg);
}

function crc32(buffer) {
  const table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buffer.length; i += 1) crc = table[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function makeZip(entries, opts = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '');
    const method = e.method ?? 8;
    const compressed = e.compressed ?? (method === 8 ? zlib.deflateRawSync(data) : data);
    const crcVal = e.crc ?? crc32(data);
    const uncomp = e.uncomp ?? data.length;
    const comp = e.comp ?? compressed.length;
    const nameBytes = Buffer.from(e.name, 'utf8');
    const flags = e.flags ?? 0;
    const ext = e.externalAttr ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crcVal, 14);
    local.writeUInt32LE(comp, 18);
    local.writeUInt32LE(uncomp, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crcVal, 16);
    central.writeUInt32LE(comp, 20);
    central.writeUInt32LE(uncomp, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(e.diskStart ?? 0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(ext, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += 30 + nameBytes.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  const total = opts.totalEntries ?? entries.length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.diskNumber ?? 0, 4);
  eocd.writeUInt16LE(opts.cdStartDisk ?? 0, 6);
  eocd.writeUInt16LE(opts.entriesOnDisk ?? total, 8);
  eocd.writeUInt16LE(total, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const ABOUT_CARD_HTML = `<section class="sf-api-about" data-sf-block-type="about-card">
  <h1 class="sf-api-title" data-sf-field="about-title">关于</h1>
  <p class="sf-api-desc">{{site.description}}</p>
</section>
`;
const HERO_HTML = `<section class="hero sf-api-hero" data-sf-block-type="hero">
  <span class="sf-api-eyebrow">{{site.author}} · 站点</span>
  <h1 class="sf-api-hero-title">{{site.title}}</h1>
  <p class="sf-api-hero-desc">{{site.description}}</p>
</section>
`;
const TOKENS_JSON = `${JSON.stringify({ light: { '--accent': '#0e7490' }, dark: { '--accent': '#67e8f9' } }, null, 2)}\n`;
const THEME_CSS = `[data-sf-block-type="hero"] .sf-api-hero-title {
  color: var(--accent);
}

[data-sf-block-type="about-card"] .sf-api-desc {
  color: var(--muted);
}
`;
const TARGETS = [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }];

function makeTemplatePackage(spec = {}) {
  const {
    id = 'api-card', version = '1.0.0', name = 'API 卡片主题', license = 'MIT', author = 'API 作者',
    source = 'https://example.test/api-card', description = 'API 测试模板', scope = ['site', 'page'],
    targets = TARGETS,
    files: inputFiles,
  } = spec;
  const defaults = {
    'blocks/about-card.html': ABOUT_CARD_HTML,
    'blocks/hero.html': HERO_HTML,
    'theme/tokens.json': TOKENS_JSON,
    'theme/theme.css': THEME_CSS,
    'assets/thumbnail.png': TINY_PNG,
  };
  const files = inputFiles || defaults;
  const fileMap = new Map();
  for (const [rel, content] of Object.entries(files)) fileMap.set(rel, Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'));
  const manifestFiles = [];
  for (const [rel, data] of [...fileMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    let role = null;
    if (/^blocks\/.*\.html$/.test(rel)) role = 'block';
    else if (rel === 'theme/tokens.json') role = 'tokens';
    else if (rel === 'theme/theme.css') role = 'theme-css';
    else if (/^assets\/thumbnail\.(png|jpe?g|webp|avif)$/i.test(rel)) role = 'thumbnail';
    if (!role) continue;
    const entry = { path: rel, role, sha256: sha256(data) };
    if (role === 'block') {
      entry.blockType = (data.toString('utf8').match(/data-sf-block-type="([a-z0-9-]+)"/) || [])[1] || 'hero';
    }
    manifestFiles.push(entry);
  }
  const manifest = {
    format: 'siteforge-page-template',
    formatVersion: 1,
    id, name, version, license, author, source, description,
    scope, targets,
    ...(fileMap.has('assets/thumbnail.png') ? { thumbnail: 'assets/thumbnail.png' } : {}),
    files: manifestFiles,
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const entries = [{ path: 'manifest.json', data: Buffer.from(manifestText, 'utf8') }];
  for (const [rel, data] of [...fileMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) entries.push({ path: rel, data });
  return { entries, manifest, manifestText };
}

function zipOf(pkg, prefix = '') {
  return makeZip(pkg.entries.map((e) => ({ name: `${prefix}${e.path}`, data: e.data })));
}

function makeRequest(port, method, urlPath, { headers = {}, body = undefined, rawBody = undefined, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    let payload = null;
    if (rawBody !== undefined) payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    else if (body !== undefined) payload = Buffer.from(JSON.stringify(body), 'utf8');
    const reqHeaders = { ...headers };
    if (payload) reqHeaders['Content-Length'] = payload.length;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && contentType && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      reqHeaders['Content-Type'] = contentType;
    }
    let responseStarted = false;
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: reqHeaders }, (res) => {
      responseStarted = true;
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        done({ status: res.statusCode, headers: res.headers, body: text, raw: buf, json });
      });
      res.on('error', () => { /* 由 req error / end 统一处理 */ });
    });
    req.on('error', (e) => {
      if (responseStarted || settled) return;
      if (!settled) { settled = true; reject(e); }
    });
    if (payload) req.write(payload);
    req.end();
  });
}

async function startServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tpl-api-'));
  const home = path.join(root, 'home');
  const l1Dir = path.join(root, 'site_l1');
  const leaseDir = path.join(root, 'site_l1_lease');
  const hexoDir = path.join(root, 'site_hexo');
  const l1OldDir = path.join(root, 'site_l1_old');
  const l2aNoContractDir = path.join(root, 'site_l2a_nocontract');
  const l2aContractDir = path.join(root, 'site_l2a_contract');
  const l2bDir = path.join(root, 'site_l2b');
  const l4Dir = path.join(root, 'site_l4');
  fs.mkdirSync(home, { recursive: true });
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir: l1Dir, name: 'API L1 站',
    title: 'API 标题', description: 'API 描述 <b>&"', author: 'API 作者',
  });
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir: leaseDir, name: '租约测试站',
    title: '租约标题', description: '租约描述', author: '租约作者',
  });
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir: l1OldDir, name: 'L1-old 降级站',
    title: '旧模板标题', description: '旧模板描述', author: '旧模板作者',
  });
  stripContractMarkers(l1OldDir);
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir: l2aNoContractDir, name: 'L2a 无契约站',
    title: 'L2a 标题', description: 'L2a 描述', author: 'L2a 作者',
  });
  stripContractMarkers(l2aNoContractDir);
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir: l2aContractDir, name: 'L2a 契约站',
    title: 'L2a 契约标题', description: 'L2a 契约描述', author: 'L2a 契约作者',
  });
  writeFiles(l2bDir, {
    'index.html': '<!doctype html><html><body><h1>L2b Static</h1></body></html>\n',
    'about.html': '<!doctype html><html><body><h1>L2b About</h1></body></html>\n',
    'style.css': ':root { --accent: #b45309; --bg: #fffdf8; }\nbody { margin: 0; }\n',
  });
  writeFiles(l4Dir, { 'main.js': 'console.log("unknown project");\n' });
  // 租约互斥用站点：去掉依赖声明并配置挂起构建脚本，预览任务不会触发 npm/网络
  fs.writeFileSync(path.join(leaseDir, 'package.json'), '{"name":"lease-fixture","type":"module"}\n');
  fs.writeFileSync(path.join(leaseDir, 'hang.mjs'), 'setTimeout(() => {}, 30000);\n');
  writeFiles(hexoDir, {
    '_config.yml': 'title: Hexo\n',
    'package.json': '{"dependencies":{"hexo":"^7"}}\n',
    'source/_posts/a.md': '# a\n',
    'themes/x/source/style.css': 'body{}\n',
  });
  const siteRecord = (id, name, dir, extra = {}) => ({
    id, name, path: dir, templateId: 'astro-journal', brandFile: 'src/data/site.json',
    contentDir: 'src/content/posts', mediaDir: 'public/img', outDir: 'dist',
    packageManager: 'npm', buildCmd: '', repo: {}, ...extra,
  });
  const sites = [
    siteRecord('site_l1', 'API L1 站', l1Dir),
    siteRecord('site_l1_lease', '租约测试站', leaseDir, { buildCmd: 'node hang.mjs' }),
    siteRecord('site_l1_old', 'L1-old 降级站', l1OldDir),
    siteRecord('site_l2a_nocontract', 'L2a 无契约站', l2aNoContractDir, { templateId: '' }),
    siteRecord('site_l2a_contract', 'L2a 契约站', l2aContractDir, { templateId: '' }),
    {
      id: 'site_l2b', name: 'L2b 静态站', path: l2bDir, templateId: '', brandFile: '',
      contentDir: '', mediaDir: '', outDir: '', packageManager: 'npm', buildCmd: '', repo: {},
    },
    {
      id: 'site_l4', name: 'L4 未知站', path: l4Dir, templateId: '', brandFile: '',
      contentDir: '', mediaDir: '', outDir: 'dist', packageManager: 'npm', buildCmd: '', repo: {},
    },
    {
      id: 'site_hexo', name: 'Hexo 只读站', path: hexoDir, templateId: '', brandFile: '',
      contentDir: 'source/_posts', mediaDir: 'themes/x/source', outDir: 'public',
      packageManager: 'npm', buildCmd: '', repo: {},
    },
  ];
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    version: 1, activeSiteId: 'site_l1', sites, servers: [], github: {}, settings: {}, history: [],
  }, null, 2));
  const portBase = 51000 + Math.floor(Math.random() * 1500);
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
    rmDir(root);
    throw new Error(`服务未在 20 秒内启动：${output.slice(-600)}`);
  }
  const page = await makeRequest(port, 'GET', '/');
  const token = (page.body.match(/name="siteforge-token" content="([^"]+)"/) || [])[1];
  assert.ok(token, '应能从页面读出会话令牌');
  t.after(async () => {
    try { child.kill(); } catch { /* ignore */ }
    await tick(250);
    rmDir(root);
  });
  return {
    root, home, port, token, auth: { 'x-siteforge-token': token },
    dirs: {
      site_l1: l1Dir, site_l1_lease: leaseDir, site_hexo: hexoDir,
      site_l1_old: l1OldDir, site_l2a_nocontract: l2aNoContractDir, site_l2a_contract: l2aContractDir,
      site_l2b: l2bDir, site_l4: l4Dir,
    },
  };
}

async function acquireLock(app, siteId, clientId = 'client-1') {
  const res = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/lock`, {
    headers: app.auth, body: { op: 'acquire', clientId, tabId: 'tab-1', holderLabel: clientId },
  });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.granted, true, res.body);
  return res.json;
}

async function waitJob(app, jobId, timeoutMs = 15000) {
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

async function waitIdle(app, siteId, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const res = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/state`, { headers: app.auth });
    if (res.status === 200 && res.json.task && res.json.task.busy === false) return true;
    await tick(50);
  }
  return false;
}

/* ================================================================== */
/* 1. 安全基线                                                         */
/* ================================================================== */

test('API 模板安全基线：鉴权/Host/Origin/JSON/未知字段/未知站点/只读层级/写锁与参数校验', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const readOnlyEndpoints = [
    ['GET', '/api/page-editor/templates', undefined],
    ['POST', '/api/page-editor/templates/import', {}],
    ['POST', '/api/page-editor/templates/plan', {}],
    ['POST', '/api/page-editor/templates/apply', {}],
    ['GET', '/api/page-editor/templates/warm-paper/1.0.0/detail', undefined],
    ['GET', '/api/page-editor/templates/warm-paper/1.0.0/asset?path=assets/thumbnail.png', undefined],
    ['DELETE', '/api/page-editor/templates/warm-paper/1.0.0', undefined],
  ];
  for (const [method, url, body] of readOnlyEndpoints) {
    const res = await makeRequest(app.port, method, url, body !== undefined ? { body } : {});
    assert.equal(res.status, 401, `${method} ${url} 无令牌应 401`);
    assert.equal(res.json?.code, 'SESSION_INVALID');
  }
  // Host / Origin / JSON
  assert.equal((await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: { ...app.auth, Origin: 'http://evil.example' }, body: {} })).status, 403);
  assert.equal((await makeRequest(app.port, 'GET', '/api/page-editor/templates', { headers: { ...app.auth, Host: 'evil.example' } })).status, 403);
  assert.equal((await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: { ...app.auth, 'Content-Type': 'text/plain' }, rawBody: '{}', contentType: null })).status, 415);
  assert.equal((await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, rawBody: '{bad', contentType: 'application/json' })).status, 400);
  // 未知字段
  const unknownImport = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, body: { kind: 'zip', base64: 'e30=', evil: 1 } });
  assert.equal(unknownImport.status, 400);
  assert.equal(unknownImport.json.code, 'UNKNOWN_FIELD');
  const unknownPlan = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', { headers: app.auth, body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'x', evil: 1 } });
  assert.equal(unknownPlan.status, 400);
  assert.equal(unknownPlan.json.code, 'UNKNOWN_FIELD');
  const unknownApply = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', { headers: app.auth, body: { siteId, planId: 'p', requestId: 'r', lockId: 'x', evil: 1 } });
  assert.equal(unknownApply.status, 400);
  // 未知站点 / 未知模板
  const listUnknownSite = await makeRequest(app.port, 'GET', '/api/page-editor/templates?siteId=site_nope', { headers: app.auth });
  assert.equal(listUnknownSite.status, 404);
  assert.equal(listUnknownSite.json.code, 'SITE_NOT_FOUND');
  const detailUnknown = await makeRequest(app.port, 'GET', '/api/page-editor/templates/nope/1.0.0/detail', { headers: app.auth });
  assert.equal(detailUnknown.status, 404);
  assert.equal(detailUnknown.json.code, 'TEMPLATE_NOT_FOUND');
  const detailUnknownSite = await makeRequest(app.port, 'GET', '/api/page-editor/templates/warm-paper/1.0.0/detail?siteId=site_nope', { headers: app.auth });
  assert.equal(detailUnknownSite.status, 404);
  const importUnknownSite = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, body: { kind: 'zip', base64: 'e30=', siteId: 'site_nope' } });
  assert.equal(importUnknownSite.status, 404);
  const planMissingSite = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', { headers: app.auth, body: { templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'x' } });
  assert.equal(planMissingSite.status, 404);
  // 只读层级 L3（capabilities.templates=false）→ 403 TEMPLATE_LEVEL_UNSUPPORTED（即便有写锁）
  const hexoLock = await acquireLock(app, 'site_hexo', 'hexo-client');
  const hexoPlan = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
    headers: app.auth, body: { siteId: 'site_hexo', templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: hexoLock.lockId },
  });
  assert.equal(hexoPlan.status, 403, hexoPlan.body);
  assert.equal(hexoPlan.json.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
  assert.match(String(hexoPlan.json.error || ''), /当前站点层级不支持模板应用/);
  // 写锁校验
  const lock = await acquireLock(app, siteId, 'tpl-client');
  for (const extra of [{}, { lockId: 'lock_wrong' }]) {
    const res = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
      headers: app.auth, body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'site', ...extra },
    });
    assert.equal(res.status, 409, res.body);
    assert.equal(res.json.code, 'LOCK_LOST');
  }
  // 参数校验
  const badPlanCases = [
    [{ siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'global', lockId: lock.lockId }, 400, 'INVALID_SCOPE'],
    [{ siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'page', lockId: lock.lockId }, 400, 'INVALID_PAGE_ID'],
    [{ siteId, templateId: '', version: '1.0.0', scope: 'site', lockId: lock.lockId }, 400, 'INVALID_TEMPLATE_ID'],
    [{ siteId, templateId: 'nope', version: '1.0.0', scope: 'site', lockId: lock.lockId }, 404, 'TEMPLATE_NOT_FOUND'],
    [{ siteId, templateId: 'warm-paper', version: '9.9.9', scope: 'site', lockId: lock.lockId }, 404, 'TEMPLATE_NOT_FOUND'],
    [{ siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'bad' }, 409, 'LOCK_LOST'],
  ];
  for (const [body, status, code] of badPlanCases) {
    const res = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', { headers: app.auth, body });
    assert.equal(res.status, status, `${JSON.stringify(body)} → ${res.body}`);
    assert.equal(res.json.code, code);
  }
  // 合法计划已验证；apply 请求参数/锁错误（不消费计划）
  const plan = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
    headers: app.auth, body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: lock.lockId },
  });
  assert.equal(plan.status, 200, plan.body);
  for (const [body, status, code] of [
    [{ siteId, planId: plan.json.planId, requestId: 'bad id', lockId: lock.lockId }, 400, 'INVALID_REQUEST_ID'],
    [{ siteId, planId: plan.json.planId, requestId: 'req-1', lockId: 'wrong' }, 409, 'LOCK_LOST'],
    [{ siteId, planId: plan.json.planId, requestId: 'req-1' }, 409, 'LOCK_LOST'],
    [{ siteId, planId: 'plan_0000000000000000', requestId: 'req-1', lockId: lock.lockId }, 409, 'PLAN_STALE'],
    [{ siteId, planId: plan.json.planId, requestId: 'req-1', lockId: lock.lockId, expected: 'bad' }, 400, 'INVALID_EXPECTED'],
  ]) {
    const res = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', { headers: app.auth, body });
    assert.equal(res.status, status, `${JSON.stringify(body)} → ${res.body}`);
    assert.equal(res.json.code, code);
  }
  // GET 模板列表响应安全头与信息
  const list = await makeRequest(app.port, 'GET', `/api/page-editor/templates?siteId=${siteId}`, { headers: app.auth });
  assert.equal(list.status, 200);
  assert.equal(String(list.headers['cache-control']), 'no-store');
  assert.equal(String(list.headers['x-content-type-options']), 'nosniff');
  assert.equal(list.json.builtinCount >= 3, true);
  assert.equal(list.body.includes(app.root), false);
  assert.equal(list.body.includes(app.home), false);
});

/* ================================================================== */
/* 2. 导入 / 库 / 详情 / 资源 / 删除 / 限制                            */
/* ================================================================== */

test('API 模板导入与库：dryRun/恶意包 422 逐条错误/409/files 形态/详情/asset nosniff/内置只读/删除/14MB 与 10MB 上限/零站点写入', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const siteDir = app.dirs[siteId];
  const siteBefore = snapshotTree(siteDir);
  const configBefore = fs.readFileSync(path.join(app.home, 'config.json'), 'utf8');
  const libDir = path.join(app.home, 'page-editor', 'library');
  const templatesDir = path.join(libDir, 'templates');

  // 库列表（内置）
  const list0 = await makeRequest(app.port, 'GET', `/api/page-editor/templates?siteId=${siteId}`, { headers: app.auth });
  assert.equal(list0.status, 200, list0.body);
  const builtins = list0.json.templates.filter((x) => x.builtin);
  assert.ok(builtins.length >= 3 && builtins.length <= 5);
  assert.ok(builtins.every((x) => x.compatible === true && x.license === 'MIT' && x.scope.includes('site')));
  assert.equal(list0.json.templates.some((x) => !x.builtin), false);
  const listNoSite = await makeRequest(app.port, 'GET', '/api/page-editor/templates', { headers: app.auth });
  assert.equal(listNoSite.status, 200);
  assert.ok(listNoSite.json.templates.length >= 3);

  const pkg = makeTemplatePackage();
  const wrappedZip = zipOf(pkg, 'api-card-1.0.0/');
  // dryRun：不落盘
  const dry = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', fileName: 'api-card.zip', base64: wrappedZip.toString('base64'), dryRun: true, siteId },
  });
  assert.equal(dry.status, 200, dry.body);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.template.id, 'api-card');
  assert.equal(fs.existsSync(templatesDir), false, 'dryRun 不应写入模板库');
  // 文档形态 {package:{kind,...}, siteId?} 同样支持
  const dryWrappedBody = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth,
    body: { package: { kind: 'zip', fileName: 'wrapped-shape.zip', base64: wrappedZip.toString('base64') }, dryRun: true, siteId },
  });
  assert.equal(dryWrappedBody.status, 200, dryWrappedBody.body);
  assert.equal(dryWrappedBody.json.dryRun, true);
  assert.equal(dryWrappedBody.json.template.id, 'api-card');
  assert.equal(fs.existsSync(templatesDir), false);

  // 恶意包：422 逐条中文错误（含文件路径与原因），不落库不留临时
  const evilPkg = makeTemplatePackage({
    id: 'evil-tpl',
    files: { 'blocks/hero.html': '<section data-sf-block-type="hero"><script>alert(1)</script></section>\n' },
  });
  const evil = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', base64: zipOf(evilPkg).toString('base64') },
  });
  assert.equal(evil.status, 422, evil.body);
  assert.equal(evil.json.code, 'TEMPLATE_INVALID');
  assert.ok(Array.isArray(evil.json.errors) && evil.json.errors.length >= 1);
  assert.ok(evil.json.errors.some((e) => e.includes('blocks/hero.html') && /script/.test(e)), JSON.stringify(evil.json.errors));
  assert.equal(fs.existsSync(path.join(templatesDir, 'evil-tpl')), false);
  // 实体编码绕过（href javascript/&colon;/编码 //、/&#x2f;/ 协议相对、img 实体外链）→ 422 且库/站点零写入
  const entityBypasses = [
    ['evil-entity-0', '<a href="&#106;avascript:alert(1)">x</a>'],
    ['evil-entity-1', '<a href="javascript&colon;alert(1)">x</a>'],
    ['evil-entity-2', '<a href="&#47;&#47;evil.test/x">x</a>'],
    ['evil-entity-3', '<a href="/&#x2f;/evil.test/x">x</a>'],
    ['evil-entity-4', '<img src="&#x68;ttps://evil.test/x.png" alt="x">'],
    ['evil-entity-5', '<img data-sf-image src="/&#x2f;evil.test/x.png" alt="x">'],
  ];
  for (const [id, inner] of entityBypasses) {
    const entityPkg = makeTemplatePackage({
      id,
      files: { 'blocks/hero.html': `<section class="hero sf-hero" data-sf-block-type="hero">${inner}</section>\n` },
    });
    const entityRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
      headers: app.auth, body: { kind: 'zip', base64: zipOf(entityPkg).toString('base64') },
    });
    assert.equal(entityRes.status, 422, `${id} → ${entityRes.body}`);
    assert.equal(entityRes.json.code, 'TEMPLATE_INVALID');
    assert.ok(entityRes.json.errors.some((e) => e.includes('blocks/hero.html')), JSON.stringify(entityRes.json.errors));
    assert.equal(fs.existsSync(path.join(templatesDir, id)), false, `${id} 不应落库`);
  }
  if (fs.existsSync(libDir)) {
    assert.deepEqual(fs.readdirSync(libDir).filter((n) => n.startsWith('.tmp-') || n.startsWith('.trash-')), [], '实体编码失败导入不留临时残留');
  }
  assertTreeUnchanged(siteBefore, siteDir, '实体编码恶意模板导入不得写站点');
  // 注释边界绕过（--!> / 内部 -- / abrupt <!--> / <!--->，含 <img onerror>/<script>）→ 422 且库/站点零写入
  const commentPayloads = [
    ['evil-comment-0', '<section class="hero sf-hero" data-sf-block-type="hero"><!-- x --!><img src="/a.png" onerror="alert(1)"> --></section>\n'],
    ['evil-comment-1', '<section class="hero sf-hero" data-sf-block-type="hero"><!-- x --!><script>alert(1)</script> --></section>\n'],
    ['evil-comment-2', '<section class="hero sf-hero" data-sf-block-type="hero"><!--><img src="/a.png" onerror="alert(1)"><p>x</p></section>\n'],
    ['evil-comment-3', '<section class="hero sf-hero" data-sf-block-type="hero"><!---><script>alert(1)</script><p>x</p></section>\n'],
    ['evil-comment-4', '<section class="hero sf-hero" data-sf-block-type="hero"><!-- a -- b --><p>x</p></section>\n'],
  ];
  for (const [id, html] of commentPayloads) {
    const commentPkg = makeTemplatePackage({ id, files: { 'blocks/hero.html': html } });
    const commentRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
      headers: app.auth, body: { kind: 'zip', base64: zipOf(commentPkg).toString('base64') },
    });
    assert.equal(commentRes.status, 422, `${id} → ${commentRes.body}`);
    assert.equal(commentRes.json.code, 'TEMPLATE_INVALID');
    assert.ok(commentRes.json.errors.some((e) => e.includes('blocks/hero.html')), JSON.stringify(commentRes.json.errors));
    assert.equal(fs.existsSync(path.join(templatesDir, id)), false, `${id} 不应落库`);
  }
  // CSS 反斜杠转义 / image-set 等图片函数绕过 → 422 且库/站点零写入
  const cssPayloads = [
    ['evil-css-0', '.sf-card { background: \\75 rl(\\68 ttps://evil.test/x.png); }\n'],
    ['evil-css-1', '.sf-card { background: image-set("\\68 ttps://evil.test/x.png"); }\n'],
    ['evil-css-2', '.sf-card { background: image-set("//evil.test/x.png"); }\n'],
    ['evil-css-3', '.sf-card { background: -webkit-image-set("//evil.test/x.png"); }\n'],
    ['evil-css-4', '.sf-card { background: cross-fade("//evil.test/x.png", url("/a.png")); }\n'],
    ['evil-css-5', '.sf-card { background: element(#foo); }\n'],
  ];
  for (const [id, css] of cssPayloads) {
    const cssPkg = makeTemplatePackage({ id, scope: ['site'], files: { 'theme/theme.css': css } });
    const cssRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
      headers: app.auth, body: { kind: 'zip', base64: zipOf(cssPkg).toString('base64') },
    });
    assert.equal(cssRes.status, 422, `${id} → ${cssRes.body}`);
    assert.equal(cssRes.json.code, 'TEMPLATE_INVALID');
    assert.ok(cssRes.json.errors.some((e) => e.includes('theme/theme.css')), JSON.stringify(cssRes.json.errors));
    assert.equal(fs.existsSync(path.join(templatesDir, id)), false, `${id} 不应落库`);
  }
  // 合法 data:image（base64 内含 //）dryRun 通过，且不落库
  const dataCssPkg = makeTemplatePackage({
    id: 'css-data-ok', scope: ['site'],
    files: { 'theme/theme.css': '.sf-card { background: url("data:image/png;base64,AAAA//BB"); }\n' },
  });
  const dataDry = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', base64: zipOf(dataCssPkg).toString('base64'), dryRun: true },
  });
  assert.equal(dataDry.status, 200, dataDry.body);
  assert.equal(dataDry.json.dryRun, true);
  assert.equal(dataDry.json.template.id, 'css-data-ok');
  assert.equal(fs.existsSync(path.join(templatesDir, 'css-data-ok')), false);
  if (fs.existsSync(libDir)) {
    assert.deepEqual(fs.readdirSync(libDir).filter((n) => n.startsWith('.tmp-') || n.startsWith('.trash-')), [], '注释/CSS 绕过失败导入不留临时残留');
  }
  assertTreeUnchanged(siteBefore, siteDir, '注释/CSS 绕过恶意模板导入不得写站点');
  // 穿越条目
  const traversalZip = makeZip([
    { name: 'manifest.json', data: '{}' },
    { name: '../evil.html', data: 'x' },
  ]);
  const traversal = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', base64: traversalZip.toString('base64') },
  });
  assert.equal(traversal.status, 422, traversal.body);
  assert.ok(traversal.json.errors.some((e) => /\.\.|穿越|不允许/.test(e)), JSON.stringify(traversal.json.errors));
  // 非法 base64 / kind / 缺字段
  for (const [body, status, code] of [
    [{ kind: 'zip', base64: '@@@bad' }, 422, 'TEMPLATE_INVALID'],
    [{ kind: 'zip' }, 400, 'MISSING_BASE64'],
    [{ kind: 'rar', base64: 'e30=' }, 400, 'INVALID_KIND'],
    [{ kind: 'zip', base64: 'e30=', fileName: 123 }, 400, 'INVALID_FILE_NAME'],
    [{ kind: 'zip', base64: 'e30=', dryRun: 'yes' }, 400, 'INVALID_DRYRUN'],
    [{ kind: 'files', files: [] }, 422, 'TEMPLATE_INVALID'],
    [{ kind: 'files', files: [{ path: 'manifest.json', base64: '!!!' }] }, 422, 'TEMPLATE_INVALID'],
  ]) {
    const res = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, body });
    assert.equal(res.status, status, `${JSON.stringify(body).slice(0, 60)} → ${res.body}`);
    assert.equal(res.json.code, code);
  }

  // 真实导入 zip（顶层目录包裹）
  const imp = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', fileName: 'api-card.zip', base64: wrappedZip.toString('base64'), siteId },
  });
  assert.equal(imp.status, 200, imp.body);
  assert.equal(imp.json.ok, true);
  assert.equal(imp.json.dryRun, false);
  assert.equal(imp.json.template.id, 'api-card');
  assert.equal(imp.json.template.builtin, false);
  const extDir = path.join(templatesDir, 'api-card', '1.0.0');
  assert.equal(fs.existsSync(path.join(extDir, 'manifest.json')), true);
  assert.equal(fs.existsSync(path.join(extDir, 'record.json')), true);
  assert.deepEqual(fs.readdirSync(libDir).filter((n) => n.startsWith('.tmp-') || n.startsWith('.trash-')), []);
  // 重复导入 → 409；与内置同 id@version → 409
  const dup = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', base64: wrappedZip.toString('base64') },
  });
  assert.equal(dup.status, 409, dup.body);
  assert.equal(dup.json.code, 'TEMPLATE_EXISTS');
  const builtinDupPkg = makeTemplatePackage({ id: 'warm-paper', version: '1.0.0', files: { 'blocks/hero.html': HERO_HTML } });
  const builtinDup = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth, body: { kind: 'zip', base64: zipOf(builtinDupPkg).toString('base64') },
  });
  assert.equal(builtinDup.status, 409, builtinDup.body);
  assert.equal(builtinDup.json.code, 'TEMPLATE_EXISTS');

  // files 形态导入第二个外部模板（无 tokens/theme、scope=page）
  const filesPkg = makeTemplatePackage({ id: 'api-files', scope: ['page'], files: { 'blocks/hero.html': HERO_HTML } });
  const filesImport = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
    headers: app.auth,
    body: {
      kind: 'files',
      files: filesPkg.entries.map((e) => ({ path: `api-files/${e.path}`, base64: e.data.toString('base64') })),
    },
  });
  assert.equal(filesImport.status, 200, filesImport.body);
  assert.equal(filesImport.json.template.id, 'api-files');

  // 列表含内置 + 外部，兼容性标注
  const list = await makeRequest(app.port, 'GET', `/api/page-editor/templates?siteId=${siteId}`, { headers: app.auth });
  assert.equal(list.status, 200);
  const ext = list.json.templates.find((x) => x.id === 'api-card');
  assert.ok(ext);
  assert.equal(ext.builtin, false);
  assert.equal(ext.compatible, true);
  assert.equal(ext.hasTokens, true);
  assert.equal(ext.hasThemeCss, true);
  assert.ok(ext.blocks.includes('about-card'));
  assert.equal(list.body.includes(app.root), false);

  // 详情
  const detail = await makeRequest(app.port, 'GET', `/api/page-editor/templates/api-card/1.0.0/detail?siteId=${siteId}`, { headers: app.auth });
  assert.equal(detail.status, 200, detail.body);
  assert.ok(Array.isArray(detail.json.blocks) && detail.json.blocks.length === 2, 'detail 同时提供顶层 blocks');
  assert.equal(typeof detail.json.themeCss, 'string');
  assert.equal(detail.json.template.id, 'api-card');
  assert.equal(detail.json.template.compatible, true);
  assert.equal(detail.json.template.blocks.length, 2);
  assert.ok(detail.json.template.blocks.find((b) => b.blockType === 'about-card').html.includes('sf-api-about'));
  assert.equal(detail.json.template.themeCss, THEME_CSS);
  assert.equal(detail.json.template.tokens.light['--accent'], '#0e7490');
  assert.ok(detail.json.template.thumbnailUrl.includes('/asset?path=assets%2Fthumbnail.png'));
  assert.equal((await makeRequest(app.port, 'GET', '/api/page-editor/templates/api-card/1.0.0/detail', { headers: app.auth })).status, 200);
  assert.equal((await makeRequest(app.port, 'GET', '/api/page-editor/templates/api-card/9.9.9/detail', { headers: app.auth })).status, 404);

  // 缩略图 asset：仅库内图片，nosniff、no-store、字节一致
  const asset = await makeRequest(app.port, 'GET', `/api/page-editor/templates/api-card/1.0.0/asset?path=assets/thumbnail.png`, { headers: app.auth });
  assert.equal(asset.status, 200, asset.body.slice(0, 120));
  assert.equal(String(asset.headers['content-type']), 'image/png');
  assert.equal(String(asset.headers['x-content-type-options']), 'nosniff');
  assert.equal(String(asset.headers['cache-control']), 'no-store');
  assert.equal(asset.raw.equals(TINY_PNG), true);
  for (const [url, status, code] of [
    ['/api/page-editor/templates/api-card/1.0.0/asset?path=blocks/hero.html', 403, 'TEMPLATE_ASSET_FORBIDDEN'],
    ['/api/page-editor/templates/api-card/1.0.0/asset?path=../manifest.json', 403, 'TEMPLATE_ASSET_FORBIDDEN'],
    ['/api/page-editor/templates/api-card/1.0.0/asset?path=assets/thumbnail.svg', 403, 'TEMPLATE_ASSET_FORBIDDEN'],
    ['/api/page-editor/templates/api-card/1.0.0/asset', 400, 'INVALID_PATH'],
    ['/api/page-editor/templates/api-files/1.0.0/asset?path=assets/thumbnail.png', 404, 'TEMPLATE_ASSET_NOT_FOUND'],
    ['/api/page-editor/templates/warm-paper/1.0.0/asset?path=assets/thumbnail.png', 404, 'TEMPLATE_ASSET_NOT_FOUND'],
  ]) {
    const res = await makeRequest(app.port, 'GET', url, { headers: app.auth });
    assert.equal(res.status, status, `${url} → ${res.body.slice(0, 100)}`);
    assert.equal(res.json.code, code);
  }

  // 内置只读：删除拒绝；外部删除成功且不影响站点
  const delBuiltin = await makeRequest(app.port, 'DELETE', '/api/page-editor/templates/warm-paper/1.0.0', { headers: app.auth });
  assert.equal(delBuiltin.status, 403, delBuiltin.body);
  assert.equal(delBuiltin.json.code, 'TEMPLATE_BUILTIN_READONLY');
  const delMissing = await makeRequest(app.port, 'DELETE', '/api/page-editor/templates/api-card/9.9.9', { headers: app.auth });
  assert.equal(delMissing.status, 404);
  const delExt = await makeRequest(app.port, 'DELETE', '/api/page-editor/templates/api-card/1.0.0', { headers: app.auth });
  assert.equal(delExt.status, 200, delExt.body);
  assert.equal(delExt.json.ok, true);
  assert.equal(fs.existsSync(extDir), false);
  const detailAfterDelete = await makeRequest(app.port, 'GET', '/api/page-editor/templates/api-card/1.0.0/detail', { headers: app.auth });
  assert.equal(detailAfterDelete.status, 404);
  assert.equal((await makeRequest(app.port, 'DELETE', '/api/page-editor/templates/api-card/1.0.0', { headers: app.auth })).status, 404);
  // 站点与 config 零改动
  assertTreeUnchanged(siteBefore, siteDir, '模板导入/删除不得触碰站点文件');
  assert.equal(fs.readFileSync(path.join(app.home, 'config.json'), 'utf8'), configBefore);

  // 请求体上限：JSON >14MB → 413
  const tooBigData = Buffer.alloc(10.6 * 1024 * 1024, 0x41);
  const tooBigBody = JSON.stringify({ kind: 'zip', base64: tooBigData.toString('base64') });
  assert.ok(Buffer.byteLength(tooBigBody) > 14 * 1024 * 1024);
  const tooBig = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, rawBody: tooBigBody, contentType: 'application/json' });
  assert.equal(tooBig.status, 413, tooBig.body.slice(0, 120));
  // 请求体 <14MB 但解码后原始包 >10MB → 422 TEMPLATE_INVALID
  const overDecoded = Buffer.alloc(10.1 * 1024 * 1024, 0x42);
  const overBody = JSON.stringify({ kind: 'zip', base64: overDecoded.toString('base64') });
  assert.ok(Buffer.byteLength(overBody) < 14 * 1024 * 1024);
  const over = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', { headers: app.auth, rawBody: overBody, contentType: 'application/json' });
  assert.equal(over.status, 422, over.body.slice(0, 160));
  assert.equal(over.json.code, 'TEMPLATE_INVALID');
  assert.ok(over.json.errors.some((e) => /10MB/.test(e)), JSON.stringify(over.json.errors));
});

/* ================================================================== */
/* 3. plan / apply / 回滚 全链路                                       */
/* ================================================================== */

test('API 模板 plan/apply/回滚：写锁与 expected 校验、零写入计划、应用快照、Phase1 回滚恢复、scope=page、删除已应用模板库不影响站点', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1';
  const siteDir = app.dirs[siteId];
  const before = snapshotTree(siteDir);
  const origIndex = fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8');
  const orig404 = fs.readFileSync(path.join(siteDir, 'src/pages/404.astro'), 'utf8');
  const origAbout = fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8');
  const configBefore = fs.readFileSync(path.join(app.home, 'config.json'), 'utf8');
  const lock = await acquireLock(app, siteId, 'tpl-apply-client');
  const base = `/api/page-editor/templates`;

  // 1) plan（内置 warm-paper，site 范围）
  const planRes = await makeRequest(app.port, 'POST', `${base}/plan`, {
    headers: app.auth,
    body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: lock.lockId },
  });
  assert.equal(planRes.status, 200, planRes.body);
  const plan = planRes.json;
  assert.equal(plan.ok, true);
  assert.match(plan.planId, /^plan_[0-9a-f]{16}$/);
  assert.equal(plan.template.id, 'warm-paper');
  assert.equal(plan.template.builtin, true);
  assert.equal(plan.scope, 'site');
  assert.equal(plan.requiresConfirm, true);
  assert.ok(Date.parse(plan.expiresAt) > Date.now());
  assert.ok(plan.changes.some((c) => c.action === 'replace-block' && c.rel === 'src/pages/index.astro'));
  assert.ok(plan.changes.some((c) => c.action === 'update-token'));
  assert.ok(plan.changes.some((c) => c.action === 'replace-theme-css'));
  assert.ok(plan.warnings.some((w) => w.code === 'SITE_PLACEHOLDER_INLINED' && w.rel === 'src/pages/404.astro'));
  assert.deepEqual(plan.impacts.map((i) => i.pageId).sort(), ['page:src/pages/404.astro', 'page:src/pages/index.astro']);
  assert.ok(plan.impacts.every((i) => i.pageId && typeof i.title === 'string' && Object.keys(i).length === 2));
  assert.deepEqual(plan.files, ['src/pages/404.astro', 'src/pages/index.astro', 'src/styles/global.css', 'src/styles/sf-custom.css']);
  // 计划阶段零写入、响应不含绝对路径
  assertTreeUnchanged(before, siteDir, 'plan 不得写站点');
  assert.equal(fs.readFileSync(path.join(app.home, 'config.json'), 'utf8'), configBefore);
  assert.equal(planRes.body.includes(app.root), false);
  assert.equal(planRes.body.includes(siteDir), false);
  assert.equal(planRes.body.includes(app.home), false);

  // 2) apply 前置错误：写锁 / expected → 409 且零写入/未建快照
  const badLock = await makeRequest(app.port, 'POST', `${base}/apply`, {
    headers: app.auth, body: { siteId, planId: plan.planId, requestId: 'api-tpl-badlock', lockId: 'wrong' },
  });
  assert.equal(badLock.status, 409, badLock.body);
  assert.equal(badLock.json.code, 'LOCK_LOST');
  const badExpected = await makeRequest(app.port, 'POST', `${base}/apply`, {
    headers: app.auth,
    body: { siteId, planId: plan.planId, requestId: 'api-tpl-badexp', lockId: lock.lockId, expected: { 'src/pages/index.astro': '0'.repeat(64) } },
  });
  assert.equal(badExpected.status, 409, badExpected.body);
  assert.equal(badExpected.json.code, 'PLAN_STALE');
  assertTreeUnchanged(before, siteDir, 'apply 校验失败不得写站点');
  const snaps0 = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth });
  assert.equal(snaps0.status, 200);
  assert.equal(snaps0.json.snapshots.length, 0, 'apply 前置校验失败不应创建快照');

  // 3) 正常 apply（带正确 expected），幂等重放
  const expected = {};
  for (const rel of plan.files) {
    expected[rel] = crypto.createHash('sha256').update(fs.readFileSync(path.join(siteDir, rel))).digest('hex');
  }
  const applyBody = { siteId, planId: plan.planId, requestId: 'api-tpl-apply-1', lockId: lock.lockId, expected };
  const applied = await makeRequest(app.port, 'POST', `${base}/apply`, { headers: app.auth, body: applyBody });
  assert.equal(applied.status, 200, applied.body);
  assert.equal(applied.json.ok, true);
  assert.match(applied.json.snapshotId, /^snap_[0-9a-f]{16}$/);
  assert.deepEqual(applied.json.appliedTemplate, { id: 'warm-paper', version: '1.0.0' });
  assert.deepEqual(applied.json.files.map((f) => f.rel), plan.files);
  const replay = await makeRequest(app.port, 'POST', `${base}/apply`, { headers: app.auth, body: applyBody });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, applied.json, '相同 requestId 应幂等重放');
  const reusePlan = await makeRequest(app.port, 'POST', `${base}/apply`, {
    headers: app.auth, body: { siteId, planId: plan.planId, requestId: 'api-tpl-apply-1b', lockId: lock.lockId },
  });
  assert.equal(reusePlan.status, 409);
  assert.equal(reusePlan.json.code, 'PLAN_STALE');

  // 4) 磁盘断言：frontmatter 不变、目标块 ID/属性保留、占位符内联/表达式、令牌/主题生效、非目标文件不变
  const fm = (text) => { const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/); return m ? m[0] : ''; };
  assert.equal(fm(origIndex), fm(fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8')), 'frontmatter 必须逐字节不变');
  const afterIndex = fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8');
  const after404 = fs.readFileSync(path.join(siteDir, 'src/pages/404.astro'), 'utf8');
  assert.ok(afterIndex.includes('data-sf-block="home-hero"'));
  assert.ok(afterIndex.includes('data-sf-replaceable'));
  assert.ok(afterIndex.includes('<h1 class="sf-hero-title" data-sf-bind="title">{site.title}</h1>'));
  assert.equal(afterIndex.includes('{{site.'), false);
  assert.ok(after404.includes('API 标题'));
  assert.ok(after404.includes('API 描述 &lt;b&gt;&amp;&quot;'));
  assert.equal(after404.includes('{site.'), false);
  assert.equal(after404.includes('data-sf-bind'), false);
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8'), origAbout);
  const afterTree = snapshotTree(siteDir);
  for (const [rel, hash] of before) {
    if (!plan.files.includes(rel)) assert.equal(afterTree.get(rel), hash, `非目标文件不应修改：${rel}`);
  }
  assert.ok(fs.readFileSync(path.join(siteDir, 'src/styles/global.css'), 'utf8').includes('--accent: #b45309;'));
  const sfCss = fs.readFileSync(path.join(siteDir, 'src/styles/sf-custom.css'), 'utf8');
  assert.ok(sfCss.includes('[data-sf-block-type="hero"] .sf-hero-title'));
  assert.ok(sfCss.includes('/* sf:base:start'));
  assert.equal(fs.readFileSync(path.join(app.home, 'config.json'), 'utf8'), configBefore, '模板应用不得更新 config.json（lastBuildAt 等）');

  // 5) 快照列表含 template-apply 元数据；通过 Phase 1 快照接口回滚恢复
  const snaps = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth });
  assert.equal(snaps.status, 200);
  const snap = snaps.json.snapshots.find((s) => s.id === applied.json.snapshotId);
  assert.ok(snap);
  assert.equal(snap.kind, 'template-apply');
  assert.deepEqual(snap.template, { id: 'warm-paper', version: '1.0.0' });
  assert.deepEqual(snap.files.map((f) => f.rel).sort(), [...plan.files].sort());
  const rbPlanRes = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/snapshots/plan`, {
    headers: app.auth, body: { snapshotId: applied.json.snapshotId },
  });
  assert.equal(rbPlanRes.status, 200, rbPlanRes.body);
  const rbPlan = rbPlanRes.json;
  const rbExpected = Object.fromEntries(rbPlan.changes.map((c) => [c.rel, c.currentSha]));
  const rb = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/snapshots/rollback`, {
    headers: app.auth,
    body: { snapshotId: applied.json.snapshotId, planId: rbPlan.planId, requestId: 'api-tpl-rb-1', lockId: lock.lockId, expected: rbExpected },
  });
  assert.equal(rb.status, 200, rb.body);
  assert.equal(rb.json.ok, true);
  assert.equal(rb.json.unchanged, false);
  assertTreeUnchanged(before, siteDir, '通过 Phase 1 快照回滚后站点应恢复应用前状态');
  assert.equal(fs.readFileSync(path.join(app.home, 'config.json'), 'utf8'), configBefore);

  // 6) scope=page：只改 pageId 对应文件（不含 tokens/theme）；再次相同 plan → 422 无有效变更
  const pagePlanRes = await makeRequest(app.port, 'POST', `${base}/plan`, {
    headers: app.auth,
    body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: lock.lockId },
  });
  assert.equal(pagePlanRes.status, 200, pagePlanRes.body);
  assert.deepEqual(pagePlanRes.json.files, ['src/pages/index.astro']);
  assert.deepEqual([...new Set(pagePlanRes.json.changes.map((c) => c.action))], ['replace-block']);
  const pageApply = await makeRequest(app.port, 'POST', `${base}/apply`, {
    headers: app.auth,
    body: { siteId, planId: pagePlanRes.json.planId, requestId: 'api-tpl-page-1', lockId: lock.lockId },
  });
  assert.equal(pageApply.status, 200, pageApply.body);
  assert.deepEqual(pageApply.json.files.map((f) => f.rel), ['src/pages/index.astro']);
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/404.astro'), 'utf8'), orig404, 'scope=page 不得改其它页面');
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8'), origAbout, 'scope=page 不得改其它页面');
  const pageAgain = await makeRequest(app.port, 'POST', `${base}/plan`, {
    headers: app.auth,
    body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: lock.lockId },
  });
  assert.equal(pageAgain.status, 422, pageAgain.body);
  assert.equal(pageAgain.json.code, 'TEMPLATE_NO_APPLICABLE_BLOCK');

  // 7) 外部模板：导入 → plan/apply → 删除模板库不影响已应用站点
  const pkg = makeTemplatePackage({
    id: 'api-about', scope: ['page'],
    files: { 'blocks/about-card.html': ABOUT_CARD_HTML },
  });
  const imp = await makeRequest(app.port, 'POST', `${base}/import`, {
    headers: app.auth, body: { kind: 'zip', base64: zipOf(pkg).toString('base64') },
  });
  assert.equal(imp.status, 200, imp.body);
  const extPlanRes = await makeRequest(app.port, 'POST', `${base}/plan`, {
    headers: app.auth,
    body: { siteId, templateId: 'api-about', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/about.astro', lockId: lock.lockId },
  });
  assert.equal(extPlanRes.status, 200, extPlanRes.body);
  const extApply = await makeRequest(app.port, 'POST', `${base}/apply`, {
    headers: app.auth,
    body: { siteId, planId: extPlanRes.json.planId, requestId: 'api-tpl-ext-1', lockId: lock.lockId },
  });
  assert.equal(extApply.status, 200, extApply.body);
  const aboutAfter = fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8');
  assert.ok(aboutAfter.includes('sf-api-about'));
  assert.ok(aboutAfter.includes('data-sf-block="about-card"'));
  assert.ok(aboutAfter.includes('{site.description}'));
  assert.ok(aboutAfter.includes('data-sf-bind="description"'));
  const delExt = await makeRequest(app.port, 'DELETE', `${base}/api-about/1.0.0`, { headers: app.auth });
  assert.equal(delExt.status, 200, delExt.body);
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8'), aboutAfter, '删除模板库不得影响已应用站点文件');
  const planMissingTpl = await makeRequest(app.port, 'POST', `${base}/plan`, {
    headers: app.auth,
    body: { siteId, templateId: 'api-about', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/about.astro', lockId: lock.lockId },
  });
  assert.equal(planMissingTpl.status, 404);
  assert.equal(planMissingTpl.json.code, 'TEMPLATE_NOT_FOUND');
  // 外部模板应用也可回滚
  const rb2Plan = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/snapshots/plan`, {
    headers: app.auth, body: { snapshotId: extApply.json.snapshotId },
  });
  assert.equal(rb2Plan.status, 200, rb2Plan.body);
  const rb2 = await makeRequest(app.port, 'POST', `/api/page-editor/sites/${siteId}/snapshots/rollback`, {
    headers: app.auth,
    body: {
      snapshotId: extApply.json.snapshotId, planId: rb2Plan.json.planId, requestId: 'api-tpl-rb-2', lockId: lock.lockId,
      expected: Object.fromEntries(rb2Plan.json.changes.map((c) => [c.rel, c.currentSha])),
    },
  });
  assert.equal(rb2.status, 200, rb2.body);
  assert.equal(fs.readFileSync(path.join(siteDir, 'src/pages/about.astro'), 'utf8'), origAbout, '外部模板应用回滚后 about.astro 应恢复');
});

/* ================================================================== */
/* 4. 租约互斥                                                         */
/* ================================================================== */

test('API 模板应用租约互斥：预览任务运行中 apply → 409 SITE_BUSY 零写入/无快照；取消后可应用；幂等重放', async (t) => {
  const app = await startServer(t);
  const siteId = 'site_l1_lease';
  const siteDir = app.dirs[siteId];
  const lock = await acquireLock(app, siteId, 'lease-client');
  const base = `/api/page-editor/sites/${siteId}`;
  const before = snapshotTree(siteDir);
  const planRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
    headers: app.auth,
    body: { siteId, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: lock.lockId },
  });
  assert.equal(planRes.status, 200, planRes.body);
  const planId = planRes.json.planId;
  // 启动挂起的预览构建（占用站点任务锁/租约；无依赖声明，不联网）
  const sub = await makeRequest(app.port, 'POST', `${base}/preview-build`, {
    headers: app.auth,
    body: { requestId: 'api-lease-hang-1', pageId: 'page:src/pages/index.astro', files: [], lockId: lock.lockId },
  });
  assert.equal(sub.status, 200, sub.body);
  const jobId = sub.json.jobId;
  let reached = false;
  const endReach = Date.now() + 10000;
  while (Date.now() < endReach) {
    const detail = await makeRequest(app.port, 'GET', `/api/jobs/${jobId}?since=0`, { headers: app.auth });
    if (detail.json?.job?.logs?.some((l) => l.text.includes('生成构建'))) { reached = true; break; }
    await tick(40);
  }
  assert.equal(reached, true, '预览任务应进入构建阶段并占用租约');
  // 运行中 apply → 409 SITE_BUSY，零写入、无快照、计划仍可用
  const busy = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', {
    headers: app.auth,
    body: { siteId, planId, requestId: 'api-lease-apply-1', lockId: lock.lockId },
  });
  assert.equal(busy.status, 409, busy.body);
  assert.equal(busy.json.code, 'SITE_BUSY');
  assertTreeUnchanged(before, siteDir, 'SITE_BUSY 时不得写站点');
  const snapsBusy = await makeRequest(app.port, 'GET', `${base}/snapshots`, { headers: app.auth });
  assert.equal(snapsBusy.json.snapshots.length, 0, 'SITE_BUSY 时不应创建快照');
  // 取消预览任务，等租约释放
  const cancel = await makeRequest(app.port, 'POST', `${base}/preview-build/${jobId}/cancel`, {
    headers: app.auth, body: { lockId: lock.lockId },
  });
  assert.equal(cancel.status, 200, cancel.body);
  assert.equal(cancel.json.canceled, true);
  assert.equal(await waitIdle(app, siteId), true, '取消后站点租约应释放');
  assertTreeUnchanged(before, siteDir, '取消预览任务后站点仍未被修改');
  // 使用同一 planId 重试 apply 成功
  const applyBody = { siteId, planId, requestId: 'api-lease-apply-2', lockId: lock.lockId };
  const applied = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', { headers: app.auth, body: applyBody });
  assert.equal(applied.status, 200, applied.body);
  assert.equal(applied.json.ok, true);
  const replay = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', { headers: app.auth, body: applyBody });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, applied.json);
  const idx = fs.readFileSync(path.join(siteDir, 'src/pages/index.astro'), 'utf8');
  assert.ok(idx.includes('data-sf-bind="title"'));
  assert.ok(idx.includes('sf-hero-title'));
  assert.ok(fs.readFileSync(path.join(siteDir, 'src/styles/global.css'), 'utf8').includes('--accent: #b45309;') === false, 'scope=page 不应更新令牌');
});

/* ================================================================== */
/* 5. 模板层级能力强制（capabilities.templates）                       */
/* ================================================================== */

test('API 模板层级能力强制：L1-old/L2a无契约/L2b/L3/L4 的列表 incompatible 且 plan/apply 403 TEMPLATE_LEVEL_UNSUPPORTED 零写入无快照；L2a 契约与 L1 正常允许', async (t) => {
  const app = await startServer(t);
  const REASON = '当前站点层级不支持模板应用';
  const broadAstro = makeTemplatePackage({
    id: 'broad-astro', name: '宽泛 Astro 模板', scope: ['site'],
    targets: [{ framework: 'astro' }], files: { 'theme/tokens.json': TOKENS_JSON },
  });
  const broadStatic = makeTemplatePackage({
    id: 'broad-static', name: '宽泛静态模板', scope: ['site'],
    targets: [{ framework: 'static' }], files: { 'theme/tokens.json': TOKENS_JSON },
  });
  for (const pkg of [broadAstro, broadStatic]) {
    const imp = await makeRequest(app.port, 'POST', '/api/page-editor/templates/import', {
      headers: app.auth, body: { kind: 'zip', base64: zipOf(pkg).toString('base64') },
    });
    assert.equal(imp.status, 200, imp.body);
    assert.equal(imp.json.template.id, pkg.manifest.id);
  }

  // 1) 列表兼容性：capabilities.templates=false 的站点所有模板（含宽泛 targets 自定义模板）均 incompatible
  for (const siteId of ['site_l1_old', 'site_l2a_nocontract', 'site_l2b', 'site_hexo', 'site_l4']) {
    const res = await makeRequest(app.port, 'GET', `/api/page-editor/templates?siteId=${siteId}`, { headers: app.auth });
    assert.equal(res.status, 200, `${siteId} list → ${res.status} ${res.body}`);
    assert.ok(res.json.templates.length >= 6, `${siteId} 列表应包含内置与导入模板`);
    for (const tpl of res.json.templates) {
      assert.equal(tpl.compatible, false, `${siteId} 模板 ${tpl.id} 应 incompatible`);
      assert.equal(tpl.incompatibleReason, REASON, `${siteId} 模板 ${tpl.id} incompatibleReason`);
    }
    assert.ok(res.json.templates.some((x) => x.id === 'broad-astro'));
    assert.ok(res.json.templates.some((x) => x.id === 'broad-static'));
  }
  // 无 siteId 的列表不改变：不附带 compatible/incompatibleReason，模板集合与带 siteId 列表一致
  const noSite = await makeRequest(app.port, 'GET', '/api/page-editor/templates', { headers: app.auth });
  assert.equal(noSite.status, 200);
  const withSite = await makeRequest(app.port, 'GET', '/api/page-editor/templates?siteId=site_l1_old', { headers: app.auth });
  assert.deepEqual(noSite.json.templates.map((x) => `${x.id}@${x.version}`).sort(), withSite.json.templates.map((x) => `${x.id}@${x.version}`).sort());
  assert.ok(noSite.json.templates.every((x) => x.compatible === undefined && x.incompatibleReason === undefined));

  // 2) 拒绝：各 templates=false 层级 plan 与 apply 均 403 TEMPLATE_LEVEL_UNSUPPORTED，零写入/无快照/无成功计划
  const rejected = [
    { siteId: 'site_l1_old', templateId: 'broad-astro' },
    { siteId: 'site_l2a_nocontract', templateId: 'broad-astro' },
    { siteId: 'site_l2b', templateId: 'broad-static' },
    { siteId: 'site_hexo', templateId: 'broad-astro' },
    { siteId: 'site_l4', templateId: 'broad-astro' },
  ];
  for (const item of rejected) {
    const dir = app.dirs[item.siteId];
    const before = snapshotTree(dir);
    const beforeGlobalPath = path.join(dir, 'src/styles/global.css');
    const beforeGlobal = fs.existsSync(beforeGlobalPath) ? fs.readFileSync(beforeGlobalPath, 'utf8') : null;
    const lock = await acquireLock(app, item.siteId, `layer-${item.siteId}`);
    const planRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
      headers: app.auth,
      body: { siteId: item.siteId, templateId: item.templateId, version: '1.0.0', scope: 'site', lockId: lock.lockId },
    });
    assert.equal(planRes.status, 403, `${item.siteId} plan → ${planRes.status} ${planRes.body}`);
    assert.equal(planRes.json.code, 'TEMPLATE_LEVEL_UNSUPPORTED', `${item.siteId} plan code`);
    assert.match(String(planRes.json.error || ''), /当前站点层级不支持模板应用/);
    // apply 即便使用伪造/不存在的 planId，也必须先被层级能力拒绝（不得返回 PLAN_STALE/成功）
    const applyRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', {
      headers: app.auth,
      body: { siteId: item.siteId, planId: 'plan_0000000000000000', requestId: `api-layer-${item.siteId}`, lockId: lock.lockId },
    });
    assert.equal(applyRes.status, 403, `${item.siteId} apply → ${applyRes.status} ${applyRes.body}`);
    assert.equal(applyRes.json.code, 'TEMPLATE_LEVEL_UNSUPPORTED', `${item.siteId} apply code`);
    assert.match(String(applyRes.json.error || ''), /当前站点层级不支持模板应用/);
    assertTreeUnchanged(before, dir, `${item.siteId} 模板层级拒绝后站点零写入`);
    if (beforeGlobal !== null) assert.equal(fs.readFileSync(beforeGlobalPath, 'utf8'), beforeGlobal, `${item.siteId} global.css 不变`);
    const snaps = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${item.siteId}/snapshots`, { headers: app.auth });
    assert.equal(snaps.status, 200, snaps.body);
    assert.equal(snaps.json.snapshots.length, 0, `${item.siteId} 不得创建快照`);
  }

  // 3) L2a 自带契约（capabilities.templates=true）与 L1 正常允许 plan+apply
  for (const { siteId, lockClient } of [
    { siteId: 'site_l2a_contract', lockClient: 'layer-l2a-contract' },
    { siteId: 'site_l1', lockClient: 'layer-l1' },
  ]) {
    const listRes = await makeRequest(app.port, 'GET', `/api/page-editor/templates?siteId=${siteId}`, { headers: app.auth });
    assert.equal(listRes.status, 200);
    const broad = listRes.json.templates.find((x) => x.id === 'broad-astro');
    assert.equal(broad.compatible, true, `${siteId} broad-astro 应兼容：${JSON.stringify(broad)}`);
    if (siteId === 'site_l1') {
      assert.ok(listRes.json.templates.filter((x) => x.builtin).every((x) => x.compatible === true));
    }
    const lock = await acquireLock(app, siteId, lockClient);
    const planRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/plan', {
      headers: app.auth,
      body: { siteId, templateId: 'broad-astro', version: '1.0.0', scope: 'site', lockId: lock.lockId },
    });
    assert.equal(planRes.status, 200, `${siteId} plan → ${planRes.status} ${planRes.body}`);
    assert.match(String(planRes.json.planId), /^plan_[0-9a-f]{16}$/);
    const applyRes = await makeRequest(app.port, 'POST', '/api/page-editor/templates/apply', {
      headers: app.auth,
      body: { siteId, planId: planRes.json.planId, requestId: `api-layer-ok-${siteId}`, lockId: lock.lockId },
    });
    assert.equal(applyRes.status, 200, `${siteId} apply → ${applyRes.status} ${applyRes.body}`);
    assert.equal(applyRes.json.ok, true);
    assert.match(String(applyRes.json.snapshotId || ''), /^snap_[0-9a-f]{16}$/);
    const globalCss = fs.readFileSync(path.join(app.dirs[siteId], 'src/styles/global.css'), 'utf8');
    assert.ok(globalCss.includes('#0e7490'), `${siteId} 应用后 global.css 应包含模板令牌值`);
    const snaps = await makeRequest(app.port, 'GET', `/api/page-editor/sites/${siteId}/snapshots`, { headers: app.auth });
    assert.equal(snaps.json.snapshots.length, 1, `${siteId} 成功应用应创建 1 个快照`);
  }
});
