/*
 * SiteForge 页面编辑器 Service Worker（根作用域：/sw.js，scope: /）
 * Phase 5A/5B：负责离线壳/静态资源缓存与安全路由策略；编辑器进入后由编辑器按需注册并动态注入 manifest。
 *
 * 安全红线（NFR-OFF-04）：
 *  - 入口 HTML（GET / 与 GET /index.html）永远 network-first 且绝不写入缓存（带会话令牌的注入页不入缓存）；
 *  - /api/* 完全不拦截（令牌、草稿镜像、保存/构建/模板等实时数据永不进入 SW 缓存）；
 *  - /preview/*、/site-assets/*、/page-editor-preview/* 不拦截/不缓存（构建产物与站点素材不缓存）；
 *  - 只缓存同源静态 GET；非 GET 与跨域请求不拦截，不向第三方转发/缓存；
 *  - 缓存键只使用干净的 origin + pathname（不含查询串/请求头/令牌），预缓存清单不含 /、/index.html、/api 或构建产物。
 */

// Phase 5B 说明（CACHE_VERSION 未递增的原因）：PRECACHE_URLS 新增离线草稿编辑依赖闭包（drafts/hash/offline-cache），
// 但保持 'v1' 以兼容既有本地 verify-tooling 契约（tests/page-editor-verify-tooling.test.mjs 固定检查 CACHE_VERSION=v1，
// 该测试不在 Phase 5B 可改范围）。新 SW 脚本字节变化会触发浏览器安装，install 的 cache.addAll 会把新增模块补进现有缓存；
// 本阶段未从 precache 移除任何旧条目，因此不存在同版本缓存内的陈旧条目；activate 仍只清理非当前 sf-pe-* 缓存。
const CACHE_VERSION = 'v1'; // 手工递增（不依赖构建）；activate 会清理旧 sf-pe-* 缓存
const CACHE_PREFIX = 'sf-pe-';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
const OFFLINE_URL = '/page-editor/offline.html';
const NAV_TIMEOUT_MS = 2000;

// 显式 precache 清单（不使用构建生成；由 scripts/check-sw-manifest.mjs 校验离线壳引用/静态 import 图/图标/manifest 完整性）
const PRECACHE_URLS = [
  '/page-editor/offline.html',
  '/page-editor/offline.css',
  '/page-editor/offline.js',
  '/page-editor/offline-status.js',
  '/js/page-editor/drafts.js',
  '/js/page-editor/hash.js',
  '/js/page-editor/offline-cache.js',
  '/page-editor/manifest.webmanifest',
  '/page-editor/icons/icon-192.png',
  '/page-editor/icons/icon-512.png',
  '/favicon.svg',
  '/css/app.css',
];

// 绝不拦截/缓存的路径前缀（API、真实预览、站点素材、隔离预览产物）
const EXCLUDED_PREFIXES = ['/api', '/preview', '/site-assets', '/page-editor-preview'];
// 允许 network-first + 缓存的同源静态 GET 前缀
const STATIC_PREFIXES = ['/js/', '/css/', '/page-editor/', '/favicon', '/icon-'];

function isExcludedPath(pathname) {
  return EXCLUDED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** 反复解码 pathname（处理 %2e/%2f/%5c 等编码分隔符；解码失败按可疑处理） */
function decodePathname(pathname) {
  let out = String(pathname || '/');
  for (let i = 0; i < 2; i += 1) {
    try {
      const next = decodeURIComponent(out);
      if (next === out) break;
      out = next;
    } catch {
      return null;
    }
  }
  return out.replaceAll('\\', '/');
}

/** 规范化 pathname：解码、反斜杠转 /、折叠空段与 . 段、解析 .. 段 */
function canonicalPathname(pathname) {
  const decoded = decodePathname(pathname);
  if (decoded === null) return null;
  const stack = [];
  for (const seg of decoded.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return `/${stack.join('/')}`;
}

/** 规范化后等价于入口 / 或 /index.html（大小写不敏感）；入口永不走静态缓存 */
function isEntryPathname(pathname) {
  const canonical = canonicalPathname(pathname);
  if (canonical === null) return true; // 编码无法解码的路径按高风险入口处理
  const lower = canonical.toLowerCase();
  return lower === '/' || lower === '/index.html';
}

function isNavigationPath(pathname) {
  // 原始精确入口，或任何解码/规范化后等价于 / 或 /index.html 的别名都按导航处理：
  // network-first 且绝不写入任何缓存；离线时回退无令牌离线壳。
  return isEntryPathname(pathname);
}

function isStaticAssetPath(pathname) {
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix)) || pathname.endsWith('.webmanifest');
}

/**
 * 静态缓存只接受干净路径：拒绝含 . / .. / %2e / %2f / %5c / 重复斜杠 / 反斜杠 /
 * 冒号（ADS）/ 尾随点或空格的段；避免任何入口或穿越别名进入静态缓存/离线缓存回退。
 */
function isUnsafeStaticPathname(pathname) {
  const raw = String(pathname || '');
  const suspicious = (text) => {
    if (!text || text.includes('\\') || text.includes('//')) return true;
    if (/%(?:2e|2f|5c|3a)/i.test(text)) return true;
    if (text.includes(':')) return true;
    const segs = text.split('/');
    if (segs.some((seg) => seg === '.' || seg === '..' || seg.includes(':') || /[. ]$/.test(seg))) return true;
    return false;
  };
  if (suspicious(raw)) return true;
  const decoded = decodePathname(raw);
  if (decoded === null) return true;
  if (suspicious(decoded)) return true;
  // 任何规范化后以 index.html / index.htm 结尾的路径都可能是 HTML 入口别名：绝不走静态缓存
  const canonical = canonicalPathname(raw);
  if (canonical === null) return true;
  const lower = canonical.toLowerCase();
  if (lower === '/' || lower === '/index.html' || lower.endsWith('/index.html') || lower.endsWith('/index.htm')) return true;
  return false;
}

function selfOrigin() {
  try {
    if (self.location && self.location.origin) return self.location.origin;
    if (self.location && self.location.href) return new URL(self.location.href).origin;
    return '';
  } catch {
    return '';
  }
}

async function fetchWithTimeout(request) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), NAV_TIMEOUT_MS) : null;
  try {
    return await fetch(request, controller ? { signal: controller.signal } : undefined);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function fallbackOfflineShell() {
  // 仅在缓存中的 offline.html 意外缺失时兜底；不包含任何令牌或敏感数据
  return new Response(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>离线 · SiteForge 页面编辑器</title></head>'
    + '<body><p>离线（仅草稿）；保存/真实预览/模板导入不可用</p><p>请确认本机 SiteForge 服务已恢复后重新载入。</p></body></html>',
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );
}

async function handleNavigation(request, url) {
  try {
    // 导航：network-first，成功响应直接返回；绝不写入任何缓存
    return await fetchWithTimeout(request);
  } catch {
    // 服务不可达/超时（约 2s）：回退无令牌离线壳
    try {
      const cache = await caches.open(CACHE_NAME);
      let cached = await cache.match(`${url.origin}${OFFLINE_URL}`);
      if (!cached) cached = await cache.match(OFFLINE_URL);
      if (cached) return cached;
    } catch { /* cache 不可用时仍返回兜底离线壳 */ }
    return fallbackOfflineShell();
  }
}

async function handleStaticAsset(request, url) {
  // 兜底：入口/穿越/编码分隔符/重复斜杠等别名绝不写入静态缓存，也不走静态缓存回退
  if (isEntryPathname(url.pathname) || isUnsafeStaticPathname(url.pathname)) {
    return fetch(request);
  }
  // 缓存键只含 origin + pathname（不含查询串/请求头/令牌）
  const cacheKey = `${url.origin}${url.pathname}`;
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch { /* 缓存不可用时仍尝试网络 */ }
  try {
    const response = await fetch(request);
    if (response && response.status === 200 && cache) {
      try {
        await cache.put(cacheKey, response.clone());
      } catch { /* 缓存写入失败不影响在线响应 */ }
    }
    return response;
  } catch {
    if (cache) {
      try {
        let cached = await cache.match(cacheKey);
        if (!cached) cached = await cache.match(url.pathname);
        if (cached) return cached;
      } catch { /* ignore */ }
    }
    return new Response('离线：该静态资源未缓存', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // 只清理旧版本的 sf-pe-* 缓存，不动其它站点/缓存
    const stale = keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    await Promise.all(stale.map((key) => caches.delete(key)));
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // 非 GET 不拦截
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  // 跨域请求不拦截（不向第三方转发/缓存）
  const origin = selfOrigin();
  if (!origin || url.origin !== origin) return;
  const pathname = url.pathname;
  const canonical = canonicalPathname(pathname);
  // /api/*、/preview/*、/site-assets/*、/page-editor-preview/* 完全不拦截
  // （同时检查规范化路径，防止 /js/..%2fapi%2fhealth 之类的编码边界绕过）
  if (isExcludedPath(pathname) || (canonical !== null && isExcludedPath(canonical))) return;
  // 入口导航：/ 与 /index.html（含所有解码/规范化后等价的别名）
  if (isNavigationPath(pathname)) {
    event.respondWith(handleNavigation(request, url));
    return;
  }
  // 其它未列入静态白名单的同源 GET 不拦截
  if (!isStaticAssetPath(pathname)) return;
  // 含 . / .. / 编码分隔符 / 重复斜杠 / ADS 等路径不拦截、不缓存
  if (isUnsafeStaticPathname(pathname)) return;
  event.respondWith(handleStaticAsset(request, url));
});
