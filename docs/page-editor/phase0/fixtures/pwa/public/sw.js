/* Phase 0 fixture Service Worker: root scope, never caches the token-injected entry page. */
const CACHE = 'sf-phase0-sw-v1';
const PRECACHE = [
  '/page-editor/offline.html',
  '/page-editor/offline.js',
  '/page-editor/editor.js',
  '/js/app.js',
  '/css/app.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('sf-phase0-sw-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API, preview outputs and site assets are never intercepted/cached.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/preview/') || url.pathname.startsWith('/site-assets/') || url.pathname.startsWith('/page-editor-preview/')) return;
  // Entry page: network-first, NEVER cached; offline fallback = token-free offline shell.
  if (req.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
    event.respondWith((async () => {
      try {
        return await fetch(req);
      } catch {
        const cache = await caches.open(CACHE);
        const fallback = await cache.match('/page-editor/offline.html');
        return fallback || Response.error();
      }
    })());
    return;
  }
  // Same-origin static GET: network-first, cache only successful responses.
  if (url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/') || url.pathname.startsWith('/page-editor/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        const cached = await cache.match(req);
        return cached || Response.error();
      }
    })());
  }
});
