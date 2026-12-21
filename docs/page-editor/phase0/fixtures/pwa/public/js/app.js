/* Phase 0 fixture harness: register the SW, reload once to become controlled, inspect Cache Storage. */
(async () => {
  const R = { ua: navigator.userAgent, steps: [] };
  const finish = (extra = {}) => {
    Object.assign(R, extra);
    window.__PWA_RESULTS__ = R;
    window.__PWA_DONE__ = true;
  };
  try {
    if (!('serviceWorker' in navigator)) return finish({ fatal: 'serviceWorker unsupported' });
    if (!navigator.serviceWorker.controller) {
      if (sessionStorage.getItem('sf-pwa-reloaded') === '1') {
        return finish({ fatal: 'page still not controlled after reload' });
      }
      sessionStorage.setItem('sf-pwa-reloaded', '1');
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      R.registration = { scope: reg.scope, active: !!reg.active, installing: !!reg.installing, waiting: !!reg.waiting };
      await navigator.serviceWorker.ready;
      R.steps.push('registered; reloading');
      const u = new URL(location.href);
      u.searchParams.set('controlled', '1');
      location.replace(u.href);
      return;
    }
    R.steps.push('controlled load');
    await new Promise((r) => setTimeout(r, 500));
    const token = document.querySelector('meta[name="sf-token"]')?.content || null;
    R.token = token;
    const health = await fetch('/api/health', { cache: 'no-store' });
    R.health = { status: health.status, body: await health.json() };
    const preview = await fetch('/preview/site/index.html');
    R.preview = { status: preview.status };
    await preview.text();
    // Force a fresh entry navigation in this same page? Not possible without reloading;
    // the runner reloads once more online to prove the token changes while cache stays clean.
    const cacheNames = await caches.keys();
    const keys = [];
    let tokenFoundInCache = null;
    for (const name of cacheNames) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        keys.push(new URL(req.url).pathname);
        const res = await cache.match(req);
        if (res) {
          const text = await res.text();
          if (token && text.includes(token)) tokenFoundInCache = name;
          if (/TOKEN_\d+_[0-9a-f]{8}/.test(text)) tokenFoundInCache = tokenFoundInCache || `${name}:pattern`;
        }
      }
    }
    const expected = ['/page-editor/offline.html', '/page-editor/offline.js', '/page-editor/editor.js', '/js/app.js', '/css/app.css'];
    R.checks = {
      controlled: !!navigator.serviceWorker.controller,
      tokenInDom: token,
      cacheNames,
      cacheKeys: keys.sort(),
      staticExpectedPresent: expected.filter((p) => keys.includes(p)),
      staticExpectedMissing: expected.filter((p) => !keys.includes(p)),
      rootOrIndexCached: keys.includes('/') || keys.includes('/index.html'),
      apiCached: keys.some((p) => p.startsWith('/api/')),
      previewCached: keys.some((p) => p.startsWith('/preview/') || p.startsWith('/site-assets/') || p.startsWith('/page-editor-preview/')),
      offlineHtmlCached: keys.includes('/page-editor/offline.html'),
      tokenFoundInCache: tokenFoundInCache || false,
      cacheMatchRoot: !!(await caches.match('/')),
      cacheMatchIndex: !!(await caches.match('/index.html')),
      cacheMatchApi: !!(await caches.match('/api/health')),
    };
    finish();
  } catch (e) {
    finish({ fatal: String((e && e.stack) || e) });
  }
})();
