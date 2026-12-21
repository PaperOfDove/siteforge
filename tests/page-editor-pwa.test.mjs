import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const SW_PATH = path.join(PUBLIC, 'sw.js');
const OFFLINE_HTML_PATH = path.join(PUBLIC, 'page-editor', 'offline.html');
const MANIFEST_PATH = path.join(PUBLIC, 'page-editor', 'manifest.webmanifest');
const CHECK_SCRIPT = path.join(ROOT, 'scripts', 'check-sw-manifest.mjs');
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function rmDir(dir) {
  for (let i = 0; i < 6; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* retry */ }
  }
}

function mkTmp(t, prefix = 'sf-pwa-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmDir(dir));
  return dir;
}

function parseSwPrecache(source) {
  const version = (source.match(/const\s+CACHE_VERSION\s*=\s*['"]([^'"]+)['"]\s*;/) || [])[1] || '';
  const arrMatch = source.match(/const\s+PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]\s*;/);
  const urls = [];
  if (arrMatch) {
    const re = /['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(arrMatch[1]))) urls.push(m[1]);
  }
  return { version, cacheName: `sf-pe-${version}`, urls };
}

function pngInfo(file) {
  const buf = fs.readFileSync(file);
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  for (let i = 0; i < sig.length; i += 1) assert.equal(buf[i], sig[i], `${file} 不是有效 PNG 签名`);
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), size: buf.length };
}

const EXPECTED_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'";
const EXPECTED_BANNER = '离线（仅草稿）；保存/真实预览/模板导入不可用';

function makeRequest(port, method, urlPath, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, raw: buf, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/* ================================================================== */
/* 1. SW 静态声明与 precache                                           */
/* ================================================================== */

test('PWA 静态资源：sw.js 显式 CACHE_VERSION/precache 清单，覆盖离线壳/图标/manifest，禁止项不在清单，index.html 不写 manifest', () => {
  const swSource = readText(SW_PATH);
  const { version, cacheName, urls } = parseSwPrecache(swSource);
  assert.ok(version, 'sw.js 必须有显式 CACHE_VERSION');
  assert.equal(cacheName, 'sf-pe-v1');
  assert.ok(swSource.includes('Phase 5B 说明'), 'Phase 5B 未递增 CACHE_VERSION 时应在 sw.js 中说明原因（新增 precache 依赖闭包仍由 addAll 补齐）');
  assert.match(swSource, /const\s+CACHE_PREFIX\s*=\s*'sf-pe-'/);
  assert.ok(swSource.includes('sf-pe-'), '缓存名使用 sf-pe- 前缀');
  assert.ok(swSource.includes('cache.addAll(PRECACHE_URLS)'), 'install 使用 addAll 预缓存清单');
  assert.ok(swSource.includes('startsWith(CACHE_PREFIX)') && swSource.includes('key !== CACHE_NAME'), 'activate 仅过滤 sf-pe-* 旧缓存');
  assert.ok(swSource.includes('NAV_TIMEOUT_MS = 2000'), '导航超时约 2 秒');
  assert.ok(swSource.includes("OFFLINE_URL = '/page-editor/offline.html'"));
  assert.ok(swSource.includes("'/api'") && swSource.includes("'/page-editor-preview'"));
  assert.equal(new Set(urls).size, urls.length, 'precache 清单不能重复');
  assert.deepEqual([...urls].sort(), [
    '/css/app.css',
    '/favicon.svg',
    '/js/page-editor/drafts.js',
    '/js/page-editor/hash.js',
    '/js/page-editor/offline-cache.js',
    '/page-editor/icons/icon-192.png',
    '/page-editor/icons/icon-512.png',
    '/page-editor/manifest.webmanifest',
    '/page-editor/offline-status.js',
    '/page-editor/offline.css',
    '/page-editor/offline.html',
    '/page-editor/offline.js',
  ]);
  for (const url of urls) {
    assert.ok(url.startsWith('/') && !url.startsWith('//'), `precache 条目必须为站内根相对路径：${url}`);
    assert.equal(/[?#\s\\]/.test(url), false, `precache URL 不应含查询/片段/空白/反斜杠：${url}`);
    const abs = path.join(PUBLIC, ...url.slice(1).split('/'));
    assert.equal(fs.existsSync(abs) && fs.statSync(abs).isFile(), true, `precache 文件必须存在：${url}`);
    assert.ok(fs.statSync(abs).size > 0, `precache 文件不能为空：${url}`);
  }
  // 禁止进入 precache 的条目：入口 HTML、API、预览产物/素材、构建产物、令牌
  const forbidden = [
    '/', '/index.html', '/index.htm', '/api', '/api/health', '/api/page-editor/sites/s1/state',
    '/preview/site/index.html', '/site-assets/site/pic.svg', '/page-editor-preview/site/pv/',
    '/dist/index.html', '/node_modules/x.js', '/.env', '/secrets.json',
  ];
  for (const bad of forbidden) {
    assert.equal(urls.includes(bad), false, `precache 不得包含 ${bad}`);
  }
  assert.equal(urls.some((u) => /(?:api|preview|site-assets|page-editor-preview|token|secret)/i.test(u)), false, 'precache 条目不得包含 API/预览/令牌相关路径');
  // 未进入编辑器零 manifest/零 SW 注册：public/index.html 不得写 manifest link / serviceWorker.register
  const indexHtml = readText(path.join(PUBLIC, 'index.html'));
  assert.equal(/rel\s*=\s*["']manifest["']/i.test(indexHtml), false, 'public/index.html 不得静态写 manifest link');
  assert.equal(indexHtml.includes('manifest.webmanifest'), false);
  assert.equal(indexHtml.includes('serviceWorker.register'), false, '本阶段不在入口 HTML 注册 SW');
  assert.ok(indexHtml.includes('name="siteforge-token"'), '入口页面保留令牌注入占位，行为不变');
});

/* ================================================================== */
/* 2. manifest 与图标                                                  */
/* ================================================================== */

test('PWA manifest 与图标：字段/纸感主题色/192 与 512 图标存在且 PNG 尺寸匹配', () => {
  const manifest = JSON.parse(readText(MANIFEST_PATH));
  assert.equal(manifest.name, 'SiteForge 页面编辑器');
  assert.equal(manifest.short_name, 'SiteForge 页面编辑器');
  assert.equal(manifest.start_url, '/#/page-editor');
  assert.equal(manifest.scope, '/');
  assert.ok(['standalone', 'minimal-ui'].includes(manifest.display));
  const css = readText(path.join(PUBLIC, 'css', 'app.css'));
  const lightBg = (css.match(/:root\s*\{[\s\S]*?--bg:\s*(#[0-9a-fA-F]{3,8})/) || [])[1] || '';
  const lightAccent = (css.match(/:root\s*\{[\s\S]*?--accent:\s*(#[0-9a-fA-F]{3,8})/) || [])[1] || '';
  assert.match(manifest.theme_color, /^#[0-9a-fA-F]{6}$/);
  assert.match(manifest.background_color, /^#[0-9a-fA-F]{6}$/);
  assert.equal(manifest.background_color.toLowerCase(), lightBg.toLowerCase(), 'background_color 应与纸感浅色主题 --bg 一致');
  assert.equal(manifest.theme_color.toLowerCase(), lightAccent.toLowerCase(), 'theme_color 应与纸感浅色主题 --accent 一致');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  const bySize = new Map(manifest.icons.map((icon) => [icon.sizes, icon]));
  for (const [size, dim] of [['192x192', 192], ['512x512', 512]]) {
    const icon = bySize.get(size);
    assert.ok(icon, `manifest.icons 缺少 ${size}`);
    assert.equal(icon.type, 'image/png');
    assert.ok(icon.src.startsWith('/page-editor/icons/'));
    const abs = path.join(PUBLIC, ...icon.src.slice(1).split('/'));
    assert.equal(fs.existsSync(abs), true, `图标文件必须存在：${icon.src}`);
    const info = pngInfo(abs);
    assert.deepEqual({ width: info.width, height: info.height }, { width: dim, height: dim }, `PNG 尺寸应与声明 ${size} 一致`);
    assert.ok(info.size > 200, '图标文件不应为空壳');
  }
  for (const icon of manifest.icons) {
    assert.equal(/^https?:|^\/\//i.test(icon.src), false, '图标必须为本地静态资源');
  }
});

/* ================================================================== */
/* 3. 离线壳                                                           */
/* ================================================================== */

test('离线壳：严格 CSP meta、无内联脚本/无令牌/无敏感存储、明确离线文案、静态引用与 import 图存在', async () => {
  const html = readText(OFFLINE_HTML_PATH);
  const cspMatch = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content="([^"]+)"\s*\/?>/i);
  assert.ok(cspMatch, 'offline.html 必须带 CSP meta');
  assert.equal(cspMatch[1], EXPECTED_CSP, 'CSP meta 必须与方案完全一致');
  assert.equal(/\*|unsafe-eval|https?:|http:\/\//i.test(cspMatch[1]), false);
  assert.ok(html.includes(EXPECTED_BANNER), '离线壳顶部必须显示离线边界文案');
  assert.ok(html.includes('离线 · SiteForge 页面编辑器'), '离线壳标题');

  // 无内联脚本：所有 <script> 必须带 src 且无内联内容；仅加载 /page-editor/offline.js；无内联事件属性
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptTags.length >= 1);
  for (const [, attrs, body] of scriptTags) {
    assert.match(attrs, /\bsrc\s*=\s*["']\/page-editor\/offline\.js["']/);
    assert.equal(body.trim(), '', '不允许内联脚本');
  }
  assert.equal(/<script\b[^>]*>\s*[^<\s]/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, '不允许内联事件处理器');

  // 无令牌/无敏感数据：离线壳 HTML/JS/CSS 不得包含令牌 meta 或令牌存取；Phase 5B 允许通过离线缓存模块读取 IndexedDB（不写浏览器 localStorage/sessionStorage）
  const assetFiles = ['offline.html', 'offline.js', 'offline-status.js', 'offline.css'];
  for (const name of assetFiles) {
    const text = readText(path.join(PUBLIC, 'page-editor', name));
    assert.equal(/siteforge-token|__SITEFORGE_TOKEN__|x-siteforge-token/i.test(text), false, `${name} 不得含令牌标识`);
    assert.equal(/localStorage|sessionStorage/i.test(text), false, `${name} 不得在离线壳存取浏览器存储/令牌`);
    assert.equal(/indexedDB\s*\.\s*open/i.test(text), false, `${name} 不得直接打开 IndexedDB（经 drafts/offline-cache 适配器统一升级迁移）`);
  }
  assert.equal(/<meta[^>]+siteforge-token/i.test(html), false);

  // 静态引用存在且均为本地资源；无外部 URL/协议相对引用；引用文件都在 precache
  const { urls: precache } = parseSwPrecache(readText(SW_PATH));
  const refs = [];
  for (const m of html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    refs.push(m[1]);
  }
  assert.ok(refs.includes('/page-editor/offline.js'));
  assert.ok(refs.includes('/page-editor/offline.css'));
  assert.ok(refs.includes('/css/app.css'));
  for (const ref of refs) {
    assert.equal(/^(?:[a-z]+:|\/\/)/i.test(ref), false, `离线壳不得引用外部 URL：${ref}`);
    const resolved = ref.startsWith('/') ? ref : new URL(ref, 'http://local/page-editor/offline.html').pathname;
    const abs = path.join(PUBLIC, ...resolved.slice(1).split('/'));
    assert.equal(fs.existsSync(abs), true, `离线壳引用文件必须存在：${ref}`);
    assert.ok(precache.includes(resolved), `离线壳引用必须在 precache 中：${resolved}`);
  }
  assert.equal(/https?:\/\//i.test(html), false, '离线壳无外链');

  // offline.js 静态 import 图：仅同源静态相对 import，文件存在且已 precache；无动态 import
  const offlineJs = readText(path.join(PUBLIC, 'page-editor', 'offline.js'));
  const imports = [...offlineJs.matchAll(/(?:^|[;\n])\s*import\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.includes('./offline-status.js'));
  assert.ok(imports.includes('../js/page-editor/drafts.js'), 'Phase 5B 离线壳应复用 drafts store（与在线相同 key/结构/revision）');
  assert.ok(imports.includes('../js/page-editor/offline-cache.js'), 'Phase 5B 离线壳应复用 offline-cache 读取 pagesIndex/sessions');
  for (const spec of imports) {
    assert.equal(/^(?:[a-z]+:|\/\/)/i.test(spec), false);
    const resolved = new URL(spec, 'http://local/page-editor/offline.js').pathname;
    assert.equal(fs.existsSync(path.join(PUBLIC, ...resolved.slice(1).split('/'))), true, `import 文件必须存在：${spec}`);
    assert.ok(precache.includes(resolved), `offline.js import 必须在 precache 中：${resolved}`);
  }
  assert.equal(/\bimport\s*\(/.test(offlineJs), false, '离线壳脚本不使用动态 import');

  // 纯逻辑模块可直接在 Node 导入；离线壳基础入口存在且不访问 DOM/令牌即可安全导入
  const statusMod = await import(pathToFileURL(path.join(PUBLIC, 'page-editor', 'offline-status.js')).href);
  assert.equal(statusMod.OFFLINE_BANNER, EXPECTED_BANNER);
  assert.equal(statusMod.OFFLINE_SHELL_VERSION, 2);
  assert.match(statusMod.describeNetworkState({ online: false }).title, /离线（仅草稿）/);
  assert.match(statusMod.describeNetworkState({ online: true, serviceOnline: true }).title, /重新载入/);
  assert.equal(statusMod.healthCheckMessage(true).includes('在线'), true);
  assert.equal(statusMod.healthCheckMessage(false).includes('不可用'), true);
  const offlineMod = await import(pathToFileURL(path.join(PUBLIC, 'page-editor', 'offline.js')).href);
  assert.equal(offlineMod.OFFLINE_SHELL_META.version, 2);
  assert.equal(offlineMod.OFFLINE_SHELL_META.phase, '5B');
  assert.equal(offlineMod.OFFLINE_SHELL_META.entry, '#offline-drafts-root');
  assert.equal(typeof offlineMod.initOfflineShell, 'function');
  assert.equal(offlineMod.initOfflineShell(null), null);
  assert.equal(offlineMod.OFFLINE_HEALTH_INTERVAL_MS, 15000, '离线壳每 15s 做 /api/health 无令牌健康检测');
  assert.equal(/fetch\('\/api\/health'/.test(offlineJs) || offlineJs.includes("'/api/health'"), true);
  // 离线壳 HTTP 请求仅为同源 /api/health（无令牌）；不得引用 api.js/core.js/editor.js 等在线模块
  const offlineJsCode = offlineJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\/api\//.test(offlineJsCode.replace(/\/api\/health/g, '')), false, '离线壳仅可请求 /api/health');
  for (const onlineModule of ['api.js', 'core.js', 'editor.js', 'workspace.js']) {
    assert.equal(imports.some((spec) => spec.endsWith(onlineModule)), false, `离线壳不得静态依赖在线模块 ${onlineModule}`);
  }
});

/* ================================================================== */
/* 4. Service Worker 行为（Node VM 沙箱）                              */
/* ================================================================== */

function loadSwHarness(options = {}) {
  const origin = options.origin || 'http://127.0.0.1:4517';
  const swSource = readText(SW_PATH);
  const { cacheName } = parseSwPrecache(swSource);
  const listeners = {};
  const cacheStore = new Map();
  const calls = { addAll: [], put: [], match: [], deletes: [], keys: 0 };
  for (const [name, entries] of Object.entries(options.initialCaches || {})) {
    cacheStore.set(name, new Map(Object.entries(entries || {})));
  }
  const abs = (u) => new URL(u, origin).href;
  const normalizeKey = (key) => {
    if (typeof key === 'string') return abs(key);
    if (key && typeof key.url === 'string') return abs(key.url);
    return abs(String(key));
  };
  const makeCache = (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const store = cacheStore.get(name);
    return {
      async addAll(urls) {
        calls.addAll.push({ name, urls: [...urls] });
        for (const url of urls) {
          const key = abs(url);
          if (store.has(key)) continue;
          const preloaded = options.preloaded && options.preloaded[url];
          store.set(key, preloaded ? preloaded.clone() : new Response(`precached:${url}`, { status: 200 }));
        }
      },
      async put(key, response) {
        const k = normalizeKey(key);
        calls.put.push({ name, key: k });
        store.set(k, response);
      },
      async match(key) {
        const k = normalizeKey(key);
        calls.match.push({ name, key: k });
        return store.get(k);
      },
    };
  };
  const caches = {
    async open(name) { return makeCache(name); },
    async keys() { calls.keys += 1; return [...cacheStore.keys()]; },
    async delete(name) { calls.deletes.push(name); return cacheStore.delete(name); },
  };
  let fetchImpl = options.fetch || (async () => new Response('network', { status: 200 }));
  const fetchCalls = [];
  const fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchCalls.push({ url, method: input && input.method ? input.method : 'GET', init: init || null });
    return fetchImpl(input, init);
  };
  const selfObj = {
    location: { origin, href: `${origin}/sw.js` },
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const context = {
    self: selfObj,
    caches,
    fetch,
    Response,
    Request,
    URL,
    AbortController,
    setTimeout: options.setTimeout || ((fn, ms) => setTimeout(fn, ms)),
    clearTimeout: (id) => clearTimeout(id),
    console,
  };
  vm.createContext(context);
  vm.runInContext(swSource, context, { filename: 'public/sw.js' });
  return {
    origin, cacheName, listeners, cacheStore, calls, fetchCalls, abs,
    setFetch(fn) { fetchImpl = fn; },
    async runInstall() {
      let p;
      assert.equal(typeof listeners.install, 'function');
      listeners.install({ waitUntil(promise) { p = promise; } });
      assert.ok(p, 'install 必须 waitUntil 预缓存');
      await p;
    },
    async fireFetch(url, init = {}) {
      const request = url instanceof Request ? url : new Request(abs(url), init);
      let responded = null;
      const event = {
        request,
        respondWith(promise) { responded = Promise.resolve(promise); },
        waitUntil() {},
      };
      listeners.fetch(event);
      return { responded: Boolean(responded), response: responded ? await responded : null };
    },
  };
}

test('Service Worker 行为：install addAll / activate 仅清 sf-pe-* / 导航 network-first 不缓存并离线回退无令牌壳 / API、预览、素材、非 GET、跨域旁路 / 静态缓存键无令牌', async (t) => {
  const offlineHtml = readText(OFFLINE_HTML_PATH);
  const swSource = readText(SW_PATH);
  const { urls: precache, cacheName } = parseSwPrecache(swSource);
  const offlineResponse = () => new Response(offlineHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

  // —— install：addAll 显式清单 ——
  const h = loadSwHarness({
    preloaded: { '/page-editor/offline.html': offlineResponse() },
    setTimeout: (fn, ms) => setTimeout(fn, ms === 2000 ? 25 : ms),
  });
  await h.runInstall();
  assert.equal(h.calls.addAll.length, 1);
  assert.equal(h.calls.addAll[0].name, cacheName);
  assert.deepEqual(h.calls.addAll[0].urls, precache);
  assert.equal(h.cacheStore.get(cacheName).size, precache.length);

  // —— activate：只清理旧 sf-pe-*，不动其它缓存与当前版本 ——
  const hAct = loadSwHarness({
    initialCaches: {
      'sf-pe-v0': {},
      'sf-pe-old': {},
      'other-app-cache': {},
      [cacheName]: {},
    },
  });
  let actPromise;
  hAct.listeners.activate({ waitUntil(p) { actPromise = p; } });
  assert.ok(actPromise);
  await actPromise;
  assert.deepEqual([...hAct.calls.deletes].sort(), ['sf-pe-old', 'sf-pe-v0']);
  assert.deepEqual([...hAct.cacheStore.keys()].sort(), ['other-app-cache', cacheName].sort());

  // —— 导航 / 与 /index.html：network-first、绝不缓存、失败/超时回退无令牌离线壳 ——
  const TOKEN = 'SECRET_SESSION_TOKEN_1234567890';
  const navHtml = `<!doctype html><meta name="siteforge-token" content="${TOKEN}"><h1>workbench</h1>`;
  let fetchMode = 'online';
  h.setFetch(async (input, init) => {
    const u = new URL(input.url);
    if (u.pathname === '/api/health') return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/api/page-editor/sites/s1/state') return new Response('{"ok":true}', { status: 200 });
    if (u.pathname.startsWith('/preview/')) return new Response('<h1>preview</h1>', { status: 200 });
    if (u.pathname.startsWith('/site-assets/')) return new Response('asset', { status: 200 });
    if (u.pathname.startsWith('/page-editor-preview/')) return new Response('<h1>pv</h1>', { status: 200 });
    if (u.pathname === '/js/app.js') return new Response('console.log("network")', { status: 200, headers: { 'Content-Type': 'text/javascript' } });
    if (u.pathname === '/css/app.css') return new Response('body{}', { status: 200, headers: { 'Content-Type': 'text/css' } });
    if (u.pathname === '/page-editor/manifest.webmanifest') return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/manifest+json' } });
    if (u.pathname === '/favicon.svg') return new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    if (u.pathname === '/icon-256.png') return new Response('PNG', { status: 200, headers: { 'Content-Type': 'image/png' } });
    if (u.pathname === '/js/missing.js') return new Response('not found', { status: 404 });
    if (u.pathname === '/js/offline-fail.js') throw new Error('offline');
    if (u.pathname === '/speed-test.js' || u.pathname === '/css/app.css') {
      if (fetchMode === 'timeout') {
        return await new Promise((_resolve, reject) => {
          const signal = init && init.signal;
          if (signal) {
            if (signal.aborted) reject(new Error('aborted'));
            else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }
        });
      }
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      if (fetchMode === 'offline') throw new Error('network down');
      return new Response(navHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (u.pathname === '/sw.js') return new Response('sw', { status: 200 });
    if (u.pathname === '/siteforge.ico') return new Response('ico', { status: 200 });
    return new Response('ok', { status: 200 });
  });

  const putsBeforeNav = h.calls.put.length;
  const onlineRoot = await h.fireFetch('/');
  assert.equal(onlineRoot.responded, true);
  assert.equal(await onlineRoot.response.clone().text(), navHtml);
  const onlineIndex = await h.fireFetch('/index.html');
  assert.equal(onlineIndex.responded, true);
  assert.equal(await onlineIndex.response.clone().text(), navHtml);
  assert.equal(h.calls.put.length, putsBeforeNav, '导航响应绝不写入缓存');
  assert.equal(h.cacheStore.get(cacheName).has(h.abs('/')), false);
  assert.equal(h.cacheStore.get(cacheName).has(h.abs('/index.html')), false);

  // 导航失败 → 回退缓存的无令牌离线壳
  fetchMode = 'offline';
  const offlineRoot = await h.fireFetch('/');
  assert.equal(offlineRoot.responded, true);
  const offlineBody = await offlineRoot.response.clone().text();
  assert.equal(offlineBody, offlineHtml);
  assert.ok(offlineBody.includes(EXPECTED_BANNER));
  assert.equal(offlineBody.includes(TOKEN), false);
  assert.equal(h.calls.put.length, putsBeforeNav, '离线回退不写缓存');
  const offlineIndex = await h.fireFetch('/index.html');
  assert.equal(await offlineIndex.response.clone().text(), offlineHtml);
  assert.equal(h.cacheStore.get(cacheName).has(h.abs('/')), false);
  assert.equal(h.cacheStore.get(cacheName).has(h.abs('/index.html')), false);

  // 导航超时（约 2s 逻辑，测试中缩短定时器）→ 回退离线壳，不缓存
  const hTimeout = loadSwHarness({
    preloaded: { '/page-editor/offline.html': offlineResponse() },
    setTimeout: (fn, ms) => setTimeout(fn, ms === 2000 ? 25 : ms),
  });
  await hTimeout.runInstall();
  hTimeout.setFetch(async (input, init) => await new Promise((_resolve, reject) => {
    const signal = init && init.signal;
    if (signal) {
      if (signal.aborted) reject(new Error('aborted'));
      else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }
  }));
  const started = Date.now();
  const timedOut = await hTimeout.fireFetch('/');
  assert.equal(timedOut.responded, true);
  assert.equal(await timedOut.response.clone().text(), offlineHtml);
  assert.ok(Date.now() - started < 1000, '超时回退应快速发生');
  assert.equal(hTimeout.calls.put.length, 0, '超时回退不写缓存');

  // —— /api/*、/preview/*、/site-assets/*、/page-editor-preview/*：完全旁路（不拦截、不缓存、不额外 fetch）——
  fetchMode = 'online';
  const fetchCallsBeforeSkip = h.fetchCalls.length;
  for (const skipUrl of [
    '/api/health',
    '/api/page-editor/sites/s1/state',
    '/preview/site/index.html',
    '/site-assets/site/pic.svg',
    '/page-editor-preview/site/pv/index.html',
    '/sw.js',
    '/siteforge.ico',
    '/other-unknown-path',
  ]) {
    const r = await h.fireFetch(skipUrl);
    assert.equal(r.responded, false, `不应拦截：${skipUrl}`);
  }
  assert.equal(h.fireCalls, undefined);
  assert.equal(h.fetchCalls.length, fetchCallsBeforeSkip, '旁路请求不应由 SW 发起 fetch');
  assert.equal(h.calls.put.some((p) => /\/(?:api|preview|site-assets|page-editor-preview)\b/.test(p.key)), false);

  // 非 GET 不拦截
  const postStatic = await h.fireFetch(h.abs('/js/app.js'), { method: 'POST' });
  assert.equal(postStatic.responded, false, 'POST 不应拦截');
  // 跨域不拦截、不转发
  const crossOrigin = await h.fireFetch('https://evil.example/tracker.js');
  assert.equal(crossOrigin.responded, false, '跨域请求不拦截');
  assert.equal(h.fetchCalls.some((c) => c.url.startsWith('https://evil.example')), false, '不得向第三方转发/缓存');

  // —— 同源静态 GET：network-first + 成功缓存 + 离线回退缓存；缓存键干净不含查询/令牌/请求头 ——
  const staticPutsBefore = h.calls.put.length;
  const appJs = await h.fireFetch('/js/app.js');
  assert.equal(appJs.responded, true);
  assert.equal(await appJs.response.clone().text(), 'console.log("network")');
  assert.equal(h.calls.put.length, staticPutsBefore + 1);
  assert.equal(h.calls.put[h.calls.put.length - 1].key, h.abs('/js/app.js'));
  for (const staticPath of ['/css/app.css', '/page-editor/offline.js', '/page-editor/manifest.webmanifest', '/favicon.svg', '/icon-256.png']) {
    const res = await h.fireFetch(staticPath);
    assert.equal(res.responded, true, `静态资源应被拦截缓存：${staticPath}`);
    assert.equal(h.calls.put[h.calls.put.length - 1].key, h.abs(staticPath), `缓存键应为干净 URL：${staticPath}`);
  }
  // 带查询串/请求头的静态请求：缓存键不含令牌/查询串
  const withToken = await h.fireFetch(`${h.origin}/css/app.css?token=${TOKEN}`, { headers: { 'x-siteforge-token': TOKEN } });
  assert.equal(withToken.responded, true);
  const lastKey = h.calls.put[h.calls.put.length - 1].key;
  assert.equal(lastKey, h.abs('/css/app.css'));
  assert.equal(lastKey.includes(TOKEN) || lastKey.includes('token'), false);
  assert.equal(h.calls.put.every((p) => !p.key.includes(TOKEN)), true, '缓存键不得包含令牌');

  // 非成功响应（404）不缓存
  const putsBefore404 = h.calls.put.length;
  const missing = await h.fireFetch('/js/missing.js');
  assert.equal(missing.responded, true);
  assert.equal(missing.response.status, 404);
  assert.equal(h.calls.put.length, putsBefore404, '非 200 静态响应不写入缓存');

  // 静态离线回退：命中缓存
  fetchMode = 'offline';
  const cacheMap = h.cacheStore.get(cacheName);
  cacheMap.set(h.abs('/js/app.js'), new Response('console.log("cached")', { status: 200 }));
  h.setFetch(async (input) => {
    if (new URL(input.url).pathname === '/js/app.js') throw new Error('offline');
    return fetchMode === 'offline' ? Promise.reject(new Error('offline')) : new Response('ok', { status: 200 });
  });
  const fallbackStatic = await h.fireFetch('/js/app.js');
  assert.equal(fallbackStatic.responded, true);
  assert.equal(await fallbackStatic.response.clone().text(), 'console.log("cached")');
  // 静态离线且未缓存：503 且不缓存
  const putsBeforeUncached = h.calls.put.length;
  const uncached = await h.fireFetch('/js/offline-fail.js');
  assert.equal(uncached.responded, true);
  assert.equal(uncached.response.status, 503);
  assert.equal(h.calls.put.length, putsBeforeUncached);

  // 缓存内容终检：无入口 HTML、无 API/预览/构建产物、无令牌
  for (const [name, store] of h.cacheStore) {
    for (const [key, response] of store) {
      const pathname = new URL(key).pathname;
      assert.equal(pathname === '/' || pathname === '/index.html', false, `缓存键不得为入口 HTML：${key}`);
      assert.equal(/\/(?:api|preview|site-assets|page-editor-preview)(?:\/|$)/.test(pathname), false, `缓存键不得含 API/预览路径：${key}`);
      assert.equal(key.includes(TOKEN), false, `缓存键不得包含令牌：${name}`);
      const body = await response.clone().text();
      assert.equal(body.includes(TOKEN), false, `缓存内容不得包含令牌：${key}`);
      assert.equal(body.includes('siteforge-token'), false, `缓存内容不得包含入口令牌 meta：${key}`);
    }
  }
});

/* ================================================================== */
/* 5. 预缓存校验脚本                                                   */
/* ================================================================== */

function makeFixtureRoot(t) {
  const root = mkTmp(t, 'sf-pwa-root-');
  const files = [
    'public/sw.js',
    'public/css/app.css',
    'public/favicon.svg',
    'public/page-editor/offline.html',
    'public/page-editor/offline.css',
    'public/page-editor/offline.js',
    'public/page-editor/offline-status.js',
    'public/js/page-editor/drafts.js',
    'public/js/page-editor/hash.js',
    'public/js/page-editor/offline-cache.js',
    'public/js/page-editor/api.js',
    'public/page-editor/manifest.webmanifest',
    'public/page-editor/icons/icon-192.png',
    'public/page-editor/icons/icon-512.png',
  ];
  for (const rel of files) {
    const dest = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ...rel.split('/')), dest);
  }
  return root;
}

function runChecker(args = [], cwd = ROOT) {
  const res = spawnSync(process.execPath, [CHECK_SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', output: `${res.stdout || ''}${res.stderr || ''}` };
}

test('check-sw-manifest.mjs：仓库校验通过；缺失/多余/不存在/禁止项/重复/import 图/manifest 图标/缺 CACHE_VERSION 均非零退出并输出清单', (t) => {
  // 脚本零外部依赖（仅 node: 内置模块）
  const scriptText = readText(CHECK_SCRIPT);
  const importSpecs = [...scriptText.matchAll(/^\s*import\s+[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.ok(importSpecs.length >= 3);
  assert.ok(importSpecs.every((s) => s.startsWith('node:')), `校验脚本仅可使用 node: 内置模块：${importSpecs.join(', ')}`);

  const base = runChecker();
  assert.equal(base.status, 0, base.output);
  assert.match(base.stdout, /OK/);
  assert.match(base.stdout, /CACHE_VERSION=v1/);
  assert.match(base.stdout, /precache 12 项/);
  assert.match(base.stdout, /\/page-editor\/offline\.html/);
  assert.match(base.stdout, /\/js\/page-editor\/offline-cache\.js/);
  assert.match(base.stdout, /\/js\/page-editor\/drafts\.js/);

  // 临时根通过 --root / 位置参数运行
  const okRoot = makeFixtureRoot(t);
  const okTemp = runChecker(['--root', okRoot]);
  assert.equal(okTemp.status, 0, okTemp.output);
  assert.equal(runChecker([okRoot]).status, 0);

  const mutateAndExpectFail = (label, mutate, patterns) => {
    const root = makeFixtureRoot(t);
    mutate(root);
    const res = runChecker(['--root', root]);
    assert.notEqual(res.status, 0, `${label} 应以非零退出（输出：${res.output}）`);
    for (const re of patterns) {
      assert.match(res.output, re, `${label} 输出应匹配 ${re}：\n${res.output}`);
    }
    return res.output;
  };
  const edit = (root, rel, fn) => {
    const file = path.join(root, ...rel.split('/'));
    fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')));
  };

  mutateAndExpectFail('缺失 offline.js precache', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/page-editor/offline.js',\n", ''));
  }, [/缺失的 precache 条目/, /\/page-editor\/offline\.js/]);
  mutateAndExpectFail('缺失 drafts.js precache（离线草稿复用依赖）', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/js/page-editor/drafts.js',\n", ''));
  }, [/缺失的 precache 条目/, /\/js\/page-editor\/drafts\.js/]);
  mutateAndExpectFail('缺失 offline-cache.js precache（离线数据缓存依赖）', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/js/page-editor/offline-cache.js',\n", ''));
  }, [/缺失的 precache 条目/, /\/js\/page-editor\/offline-cache\.js/]);
  mutateAndExpectFail('缺失 512 图标 precache', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/page-editor/icons/icon-512.png',\n", ''));
  }, [/缺失的 precache 条目/, /icon-512\.png/]);
  mutateAndExpectFail('缺失 css/app.css precache（offline.html 引用）', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/css/app.css',\n", ''));
    edit(root, 'public/sw.js', (s) => s.replace("  '/favicon.svg',\n  '/css/app.css',\n", "  '/favicon.svg',\n"));
  }, [/缺失的 precache 条目/, /\/css\/app\.css/]);
  mutateAndExpectFail('precache 含禁止项 /api 与 /', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace('const PRECACHE_URLS = [\n', "const PRECACHE_URLS = [\n  '/api/health',\n  '/',\n"));
  }, [/禁止进入 precache/, /\/api\/health/, /(?:^|\s)-\s\/\s*$/m]);
  mutateAndExpectFail('precache 含不存在文件', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace('const PRECACHE_URLS = [\n', "const PRECACHE_URLS = [\n  '/js/not-exist.js',\n"));
  }, [/不存在|不可读/, /\/js\/not-exist\.js/]);
  mutateAndExpectFail('precache 含多余文件（存在但未被离线壳依赖）', (root) => {
    const extra = path.join(root, 'public', 'js', 'app.js');
    fs.mkdirSync(path.dirname(extra), { recursive: true });
    fs.writeFileSync(extra, '// extra\n');
    edit(root, 'public/sw.js', (s) => s.replace('const PRECACHE_URLS = [\n', "const PRECACHE_URLS = [\n  '/js/app.js',\n"));
  }, [/多余\/未被离线壳依赖/, /\/js\/app\.js/]);
  mutateAndExpectFail('precache 重复条目', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace("  '/page-editor/offline.html',\n", "  '/page-editor/offline.html',\n  '/page-editor/offline.html',\n"));
  }, [/重复条目/, /offline\.html/]);
  mutateAndExpectFail('offline.js import 的模块缺失', (root) => {
    edit(root, 'public/page-editor/offline.js', (s) => `import './missing-mod.js';\n${s}`);
  }, [/离线壳 JS import 图问题/, /\/page-editor\/missing-mod\.js/]);
  mutateAndExpectFail('offline.js import 模块存在但未 precache', (root) => {
    fs.writeFileSync(path.join(root, 'public', 'page-editor', 'offline-extra.js'), 'export const extra = 1;\n');
    edit(root, 'public/page-editor/offline.js', (s) => `import './offline-extra.js';\n${s}`);
  }, [/缺失的 precache 条目/, /\/page-editor\/offline-extra\.js/]);
  mutateAndExpectFail('offline.js 引入在线 API 模块（禁止离线壳依赖在线模块）', (root) => {
    edit(root, 'public/page-editor/offline.js', (s) => `import '../js/page-editor/api.js';\n${s}`);
  }, [/离线壳 JS import 图问题/, /不得依赖在线编辑器\/API 模块/, /\/js\/page-editor\/api\.js/]);
  mutateAndExpectFail('manifest 图标不存在', (root) => {
    const mf = path.join(root, 'public', 'page-editor', 'manifest.webmanifest');
    const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
    manifest.icons[0].src = '/page-editor/icons/missing.png';
    fs.writeFileSync(mf, JSON.stringify(manifest));
  }, [/manifest\/图标问题/, /missing\.png/]);
  mutateAndExpectFail('manifest 图标实际尺寸与声明不符', (root) => {
    const mf = path.join(root, 'public', 'page-editor', 'manifest.webmanifest');
    const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
    manifest.icons[1].sizes = '256x256';
    fs.writeFileSync(mf, JSON.stringify(manifest));
  }, [/manifest\/图标问题|尺寸/]);
  mutateAndExpectFail('缺少 CACHE_VERSION', (root) => {
    edit(root, 'public/sw.js', (s) => s.replace(/const CACHE_VERSION = 'v1';[^\n]*\n/, ''));
  }, [/CACHE_VERSION/]);
  mutateAndExpectFail('offline.html 引用外部资源', (root) => {
    edit(root, 'public/page-editor/offline.html', (s) => s.replace('</head>', '<script src="https://evil.example/x.js"></script>\n</head>'));
  }, [/离线壳 HTML 引用问题|外部资源/, /evil\.example/]);
});

/* ================================================================== */
/* 6. 服务端静态服务与最小兼容                                         */
/* ================================================================== */

test('server：/sw.js 与 .webmanifest MIME/headers 正确、离线壳/图标无令牌可访问、入口 index 仍无 manifest link 且原有令牌注入保留', async (t) => {
  const home = mkTmp(t, 'sf-pwa-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    version: 1, activeSiteId: null, sites: [], servers: [], github: {}, settings: {}, history: [],
  }, null, 2));
  const portBase = 53000 + Math.floor(Math.random() * 1500);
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
  assert.ok(port, `服务未启动：${output.slice(-500)}`);
  t.after(async () => {
    try { child.kill(); } catch { /* ignore */ }
    await tick(250);
    rmDir(home);
  });

  // 入口页：仍注入会话令牌；不含 manifest link / SW 注册（Phase 5B 动态注入）
  const indexRes = await makeRequest(port, 'GET', '/');
  assert.equal(indexRes.status, 200);
  const token = (indexRes.body.match(/name="siteforge-token" content="([^"]+)"/) || [])[1];
  assert.ok(token, '入口页应注入会话令牌');
  assert.equal(/rel\s*=\s*["']manifest["']/i.test(indexRes.body), false);
  assert.equal(indexRes.body.includes('manifest.webmanifest'), false);
  assert.equal(indexRes.body.includes('serviceWorker.register'), false);

  // /sw.js：根作用域 JS、no-cache、Service-Worker-Allowed: /、无令牌可访问、不注入令牌
  const swRes = await makeRequest(port, 'GET', '/sw.js');
  assert.equal(swRes.status, 200);
  assert.match(String(swRes.headers['content-type']), /^text\/javascript\b/);
  assert.equal(String(swRes.headers['cache-control']), 'no-cache');
  assert.equal(String(swRes.headers['service-worker-allowed']), '/');
  assert.equal(String(swRes.headers['x-content-type-options']), 'nosniff');
  assert.equal(swRes.body, readText(SW_PATH));
  assert.equal(swRes.body.includes(token), false);
  assert.equal(swRes.body.includes('__SITEFORGE_TOKEN__'), false);

  // manifest：application/manifest+json、无令牌、有效 JSON
  const mfRes = await makeRequest(port, 'GET', '/page-editor/manifest.webmanifest');
  assert.equal(mfRes.status, 200);
  assert.equal(String(mfRes.headers['content-type']).split(';')[0].trim(), 'application/manifest+json');
  assert.equal(String(mfRes.headers['cache-control']), 'no-cache');
  assert.equal(mfRes.body, readText(MANIFEST_PATH));
  assert.equal(JSON.parse(mfRes.body).start_url, '/#/page-editor');
  assert.equal(mfRes.body.includes(token), false);

  // 离线壳与静态资源：无需令牌可访问、无令牌注入
  const offlineRes = await makeRequest(port, 'GET', '/page-editor/offline.html');
  assert.equal(offlineRes.status, 200);
  assert.match(String(offlineRes.headers['content-type']), /^text\/html\b/);
  assert.equal(offlineRes.body, readText(OFFLINE_HTML_PATH));
  assert.ok(offlineRes.body.includes(`content="${EXPECTED_CSP}"`));
  assert.ok(offlineRes.body.includes(EXPECTED_BANNER));
  assert.equal(offlineRes.body.includes(token), false);
  assert.equal(offlineRes.body.includes('__SITEFORGE_TOKEN__'), false);
  assert.equal(offlineRes.body.includes('siteforge-token'), false);
  for (const [urlPath, typeRe] of [
    ['/page-editor/offline.js', /^text\/javascript\b/],
    ['/page-editor/offline-status.js', /^text\/javascript\b/],
    ['/page-editor/offline.css', /^text\/css\b/],
    ['/css/app.css', /^text\/css\b/],
    ['/page-editor/icons/icon-192.png', /^image\/png\b/],
    ['/page-editor/icons/icon-512.png', /^image\/png\b/],
    ['/favicon.svg', /^image\/svg\+xml\b/],
  ]) {
    const res = await makeRequest(port, 'GET', urlPath);
    assert.equal(res.status, 200, `${urlPath} 应 200`);
    assert.match(String(res.headers['content-type']), typeRe, `${urlPath} MIME`);
    assert.equal(res.body.includes(token), false, `${urlPath} 不得注入令牌`);
  }
  const icon192 = await makeRequest(port, 'GET', '/page-editor/icons/icon-192.png');
  assert.equal(icon192.raw.equals(fs.readFileSync(path.join(PUBLIC, 'page-editor', 'icons', 'icon-192.png'))), true);
});
