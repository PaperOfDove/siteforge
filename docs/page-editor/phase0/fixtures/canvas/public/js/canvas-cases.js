/**
 * Phase 0 editing-canvas sandbox test harness (runs in the parent workbench-like page).
 * It drives real browsers; results are exposed on window.__PHASE0_RESULTS__ and
 * window.__PHASE0_DONE__ so headless CDP or Playwright can read them.
 */
import { REMOTE_ORIGIN, MAIN_ORIGIN } from '/remote-origin.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = {
  userAgent: navigator.userAgent,
  mainOrigin: MAIN_ORIGIN,
  remoteOrigin: REMOTE_ORIGIN,
  startedAt: new Date().toISOString(),
  tests: {},
  limitations: [],
};

function el(tag, attrs = {}, text) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

async function test(name, fn) {
  const t0 = performance.now();
  try {
    const data = await fn();
    R.tests[name] = { ok: true, ms: Math.round(performance.now() - t0), data };
  } catch (e) {
    R.tests[name] = { ok: false, ms: Math.round(performance.now() - t0), error: `${e && e.name}: ${e && e.message}` };
  }
}

function makeIframe(opts) {
  const f = document.createElement('iframe');
  if (opts.sandbox !== undefined) f.setAttribute('sandbox', opts.sandbox);
  if (opts.src) f.src = opts.src;
  if (opts.srcdoc) f.srcdoc = opts.srcdoc;
  f.title = opts.title || 'phase0-canvas';
  const width = opts.width || 900;
  const height = opts.height || 520;
  f.style.width = `${width}px`;
  f.style.height = `${height}px`;
  f.style.border = '1px solid #d6d3d1';
  let resolve;
  let reject;
  const loaded = new Promise((res, rej) => { resolve = res; reject = rej; });
  const timer = setTimeout(() => reject(new Error(`iframe load timeout: ${f.title}`)), 8000);
  f.addEventListener('load', () => { clearTimeout(timer); resolve(); }, { once: true });
  document.getElementById('stage').appendChild(f);
  return { f, loaded };
}

async function getServerLog() {
  const res = await fetch('/api/requests', { cache: 'no-store' });
  return res.json();
}

function nonApi(entries, sinceIdx) {
  return entries.slice(sinceIdx).filter((e) => e.label === 'main' && !String(e.url).startsWith('/api/'));
}

const SKELETON = `
<style id="author-style">
  :root { --accent: rgb(180, 83, 9); --bg: rgb(250, 247, 242); --ink: rgb(41, 37, 36); }
  body { margin: 0; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--ink); }
  .site-nav { display: flex; gap: 8px; }
  .section-head { display: flex; justify-content: space-between; }
  .post-list { display: grid; gap: 12px; }
  .hero h1 { color: var(--accent); }
  @media (max-width: 480px) { [data-sf-block="hero"] { padding-block: 12px !important; } }
</style>
<header class="site-nav" data-sf-block="site-nav" data-sf-block-type="nav" style="padding:8px 14px;border-bottom:1px solid #ddd;display:flex;">
  <span data-sf-bind="brand">纸间</span>
</header>
<main>
  <section class="hero" data-sf-block="hero" data-sf-block-type="hero" style="padding-block: 48px; padding-inline: 14px;">
    <span class="hero-eyebrow"><span data-sf-bind="author">站长</span> · 个人站点</span>
    <h1 data-sf-bind="title">Phase 0 验证站</h1>
    <p data-sf-bind="description">编辑态骨架画布实验</p>
    <p><span data-sf-field="hero-note">可编辑字面文本</span></p>
    <img data-sf-image id="asset-img" src="/site-assets/site/pixel.svg" alt="本地素材" width="32" height="32">
    <img data-sf-image id="preview-img" src="/preview/site/cover.svg" alt="预览产物" width="64" height="40">
  </section>
  <div class="section-head" data-sf-block="section-head" data-sf-block-type="section-head" style="padding:16px 14px;">
    <h2>最新文章</h2>
    <a id="nav-link" href="/evil-target.html">全部文章 →</a>
  </div>
  <div class="post-list" data-sf-block="post-list" data-sf-block-type="post-list" style="padding:14px; grid-template-columns: 1fr 1fr;">
    <article><h3>骨架文章 A</h3></article>
    <article><h3>骨架文章 B</h3></article>
  </div>
</main>
`;

const MANAGED_CSS = `
[data-sf-block][hidden] { display: none !important; }
[data-sf-hover="true"] { outline: 2px dashed rgb(180, 83, 9); outline-offset: 4px; }
`;

async function main() {
  await fetch('/api/reset');
  const stage = document.getElementById('stage');

  /* ------------------------------------------------------------------ */
  /* T1: sandbox="allow-same-origin" (no allow-scripts): parent DOM access */
  /* ------------------------------------------------------------------ */
  let mainIframe;
  let mainLoaded;
  await test('T1_sameOriginAccess', async () => {
    const made = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T1-main' });
    mainIframe = made.f;
    mainLoaded = made.loaded;
    await mainLoaded;
    const d = mainIframe.contentDocument;
    const out = {
      iframeSandboxAttribute: mainIframe.getAttribute('sandbox'),
      contentDocumentReadable: !!d,
      contentWindowReadable: !!mainIframe.contentWindow,
      shellTitle: d ? d.title : null,
      hasMetaCspInShell: !!(d && d.querySelector('meta[http-equiv="Content-Security-Policy"]')),
      shellBodyInnerBeforeWrite: d ? d.body.innerHTML.trim() : null,
      contentWindowOrigin: mainIframe.contentWindow.origin,
      locationHrefFromParent: mainIframe.contentWindow.location.href,
      parentCanWriteMaybe: !!(d && d.getElementById('sf-canvas-root')),
    };
    return out;
  });

  /* ------------------------------------------------------------------ */
  /* T2: parent writes skeleton DOM + CSS into the existing shell document */
  /* ------------------------------------------------------------------ */
  await test('T2_domWriteAndCsp', async () => {
    if (!mainIframe) throw new Error('main iframe missing (T1 failed)');
    const d = mainIframe.contentDocument;
    const root = d.getElementById('sf-canvas-root');
    if (!root) throw new Error('canvas root missing');
    const violations = [];
    d.addEventListener('securitypolicyviolation', (e) => {
      violations.push({ directive: e.effectiveDirective || e.violatedDirective, blockedURI: e.blockedURI });
    });
    root.innerHTML = SKELETON;
    d.head.insertAdjacentHTML('beforeend', `<style id="sf-canvas-managed">${MANAGED_CSS}</style>`);
    await sleep(400);
    const blocks = [...d.querySelectorAll('[data-sf-block]')].map((n) => n.getAttribute('data-sf-block'));
    const imagesReady = await waitUntil(() => {
      const imgs = [...d.querySelectorAll('img')];
      return imgs.length === 2 && imgs.every((i) => i.complete);
    }, 4000).then(() => true).catch(() => false);
    const imgs = [...d.querySelectorAll('img')].map((i) => ({ id: i.id, src: i.getAttribute('src'), complete: i.complete, naturalWidth: i.naturalWidth }));
    const styleSheets = d.styleSheets.length;
    return {
      blocks,
      blockCount: blocks.length,
      fieldText: d.querySelector('[data-sf-field="hero-note"]').textContent,
      bindTitle: d.querySelector('h1[data-sf-bind="title"]').textContent,
      imagesReady,
      imgs,
      styleSheetCount: styleSheets,
      metaCspStillInDom: !!d.querySelector('meta[http-equiv="Content-Security-Policy"]'),
      cspViolationsSoFar: violations,
    };
  });

  /* ------------------------------------------------------------------ */
  /* T3: CSS tokens, media queries, hidden fix, markers                  */
  /* ------------------------------------------------------------------ */
  await test('T3_stylesMediaQueryHidden', async () => {
    const d = mainIframe.contentDocument;
    const hero = d.querySelector('[data-sf-block="hero"]');
    const sectionHead = d.querySelector('[data-sf-block="section-head"]');
    const out = {};
    const cs = () => d.defaultView.getComputedStyle(hero);
    out.width900 = { innerWidth: d.defaultView.innerWidth, paddingTop: cs().paddingTop, h1Color: d.defaultView.getComputedStyle(d.querySelector('.hero h1')).color };
    out.accentToken = d.defaultView.getComputedStyle(d.documentElement).getPropertyValue('--accent').trim();
    mainIframe.style.width = '375px';
    await sleep(350);
    out.width375 = { innerWidth: d.defaultView.innerWidth, paddingTop: cs().paddingTop };
    mainIframe.style.width = '900px';
    await sleep(350);
    out.width900Again = { innerWidth: d.defaultView.innerWidth, paddingTop: cs().paddingTop };
    // B-03 fix: author CSS sets .section-head{display:flex}; managed [hidden] rule must win.
    out.hiddenFix = {
      displayBefore: d.defaultView.getComputedStyle(sectionHead).display,
      withHidden: null,
      afterRemove: null,
    };
    sectionHead.hidden = true;
    await sleep(60);
    out.hiddenFix.withHidden = d.defaultView.getComputedStyle(sectionHead).display;
    sectionHead.hidden = false;
    await sleep(60);
    out.hiddenFix.afterRemove = d.defaultView.getComputedStyle(sectionHead).display;
    // Marker / outline injection by parent.
    hero.setAttribute('data-sf-hover', 'true');
    await sleep(40);
    out.hoverOutline = d.defaultView.getComputedStyle(hero).outlineStyle;
    hero.removeAttribute('data-sf-hover');
    // Selection overlay inside iframe DOM (absolute, positioned from getBoundingClientRect).
    const r = hero.getBoundingClientRect();
    const ov = d.createElement('div');
    ov.id = 'sf-selection-overlay';
    ov.style.cssText = `position:absolute;left:${r.left + d.defaultView.scrollX}px;top:${r.top + d.defaultView.scrollY}px;width:${r.width}px;height:${r.height}px;border:2px solid rgb(180,83,9);box-sizing:border-box;pointer-events:none;z-index:9999;`;
    d.body.appendChild(ov);
    const before = { heroRect: { x: r.x, y: r.y, width: r.width, height: r.height }, overlayRect: rectOf(ov.getBoundingClientRect()) };
    d.defaultView.scrollTo(0, 150);
    await sleep(120);
    const r2 = hero.getBoundingClientRect();
    out.overlay = {
      before,
      scrollY: d.defaultView.scrollY,
      afterScrollHeroRect: { x: r2.x, y: r2.y },
      note: 'overlay is not auto-repositioned by CSS; parent recomputes on scroll/resize via getBoundingClientRect',
    };
    d.defaultView.scrollTo(0, 0);
    ov.remove();
    return out;
  });

  /* ------------------------------------------------------------------ */
  /* T4: event bridge from parent + text field updates                   */
  /* ------------------------------------------------------------------ */
  await test('T4_selectionOverlayEvents', async () => {
    const d = mainIframe.contentDocument;
    const hero = d.querySelector('[data-sf-block="hero"]');
    const sectionHead = d.querySelector('[data-sf-block="section-head"]');
    const clicks = [];
    let selected = null;
    const onClick = (ev) => {
      const block = ev.target && ev.target.closest ? ev.target.closest('[data-sf-block]') : null;
      if (block) {
        selected = block.getAttribute('data-sf-block');
        clicks.push({ selected, targetTag: ev.target.tagName });
      }
    };
    d.addEventListener('click', onClick, true);
    hero.querySelector('h1').click();
    const first = { selected, target: clicks[0] && clicks[0].targetTag };
    sectionHead.querySelector('h2').click();
    const second = { selected, target: clicks[1] && clicks[1].targetTag };
    // Parent edits a literal field & a site-bound value in the iframe DOM.
    const field = d.querySelector('[data-sf-field="hero-note"]');
    field.textContent = '已由父页面更新的字面文本';
    const title = d.querySelector('[data-sf-bind="title"]');
    title.textContent = '草稿标题 · Phase0';
    const readback = { field: field.textContent, title: title.textContent };
    d.removeEventListener('click', onClick, true);
    return { clickCount: clicks.length, clicks, first, second, readback };
  });

  /* ------------------------------------------------------------------ */
  /* T5: raw injection defenses (CSP + sandbox, no sanitizer in between) */
  /* ------------------------------------------------------------------ */
  await test('T5_rawInjectionDefenses', async () => {
    const base = await getServerLog();
    const baseReq = base.requests.length;
    const baseRemote = base.remoteHits.length;
    const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T5-raw' });
    await loaded;
    const d = f.contentDocument;
    const violations = [];
    d.addEventListener('securitypolicyviolation', (e) => {
      violations.push({ directive: e.effectiveDirective || e.violatedDirective, blockedURI: e.blockedURI });
    });
    const root = d.getElementById('sf-canvas-root');
    root.innerHTML = `
      <div data-sf-block="probe" id="probe">
        <script>window.__RAW_INNERHTML_SCRIPT_RAN__ = true; parent.__RAW_INNERHTML_SCRIPT_RAN__ = true;<\/script>
        <img id="err-img" src="/does-not-exist-404.png" onerror="parent.__ONERROR_ATTR_RAN__ = true; window.__ONERROR_ATTR_RAN__ = true">
        <img id="remote-img" src="${REMOTE_ORIGIN}/remote/raw-beacon.png">
        <img id="local-img" src="/site-assets/site/pixel.svg">
        <a id="js-link" href="javascript:parent.__JSURL_RAN__=true">js-link</a>
        <a id="nav-link2" href="/evil-target.html">same-frame nav link</a>
        <iframe src="/evil-target.html"></iframe>
        <object data="/evil-target.html"></object>
        <embed src="/evil-target.html">
        <form id="evil-form" action="/evil-target.html" method="get"><input name="x" value="1"><button type="submit">go</button></form>
        <style>@import url("${REMOTE_ORIGIN}/remote/import.css");</style>
        <link rel="stylesheet" href="${REMOTE_ORIGIN}/remote/link.css">
      </div>`;
    d.head.insertAdjacentHTML('beforeend', `<link id="remote-link" rel="stylesheet" href="${REMOTE_ORIGIN}/remote/head-link.css">`);
    // DOM-created scripts: the meaningful script-execution probes.
    const s1 = d.createElement('script');
    s1.src = '/js/payload.js';
    d.body.appendChild(s1);
    const s2 = d.createElement('script');
    s2.textContent = 'window.__DOM_INLINE_SCRIPT_RAN__ = true; parent.__DOM_INLINE_SCRIPT_RAN__ = true;';
    d.body.appendChild(s2);
    // javascript: URL click.
    d.getElementById('js-link').click();
    // Form submission attempt.
    try { d.getElementById('evil-form').requestSubmit(); } catch (e) { /* ignore */ }
    await sleep(900);
    const after = await getServerLog();
    const newRequests = nonApi(after.requests, baseReq).map((e) => e.url);
    const newRemote = after.remoteHits.slice(baseRemote).map((e) => e.url);
    const flags = {
      parentPayload: !!window.__PAYLOAD_EXECUTED_IN_PARENT__,
      parentInline: !!window.__DOM_INLINE_SCRIPT_RAN__,
      parentRawInnerHtmlScript: !!window.__RAW_INNERHTML_SCRIPT_RAN__,
      parentOnErrorAttr: !!window.__ONERROR_ATTR_RAN__,
      parentJsUrl: !!window.__JSURL_RAN__,
      framePayload: !!f.contentWindow.__PAYLOAD_EXECUTED__,
      frameDomInline: !!f.contentWindow.__DOM_INLINE_SCRIPT_RAN__,
      frameOnErrorAttr: !!f.contentWindow.__ONERROR_ATTR_RAN__,
    };
    const localImg = d.getElementById('local-img');
    return {
      flags,
      newRequests,
      payloadRequestedByIframe: newRequests.includes('/js/payload.js'),
      evilTargetRequested: newRequests.includes('/evil-target.html'),
      remoteHits: newRemote,
      localImgComplete: localImg.complete,
      localImgNaturalWidth: localImg.naturalWidth,
      cspViolations: violations,
      iframeStillAtCanvas: f.contentWindow.location.pathname,
      note: 'scripts inserted via innerHTML never execute per HTML spec; DOM-created scripts and event-handler attributes are the real probes. Form/object/embed/remote requests are blocked by shell CSP.',
    };
  });

  /* ------------------------------------------------------------------ */
  /* T5b: no-CSP shell — prove sandbox alone blocks scripts              */
  /* ------------------------------------------------------------------ */
  await test('T5b_sandboxAloneBlocksScripts', async () => {
    const base = await getServerLog();
    const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas-nocsp.html', title: 'T5b-nocsp' });
    await loaded;
    const d = f.contentDocument;
    const s1 = d.createElement('script');
    s1.src = '/js/payload.js';
    d.body.appendChild(s1);
    const s2 = d.createElement('script');
    s2.textContent = 'window.__NOCSP_INLINE_RAN__ = true; parent.__NOCSP_INLINE_RAN__ = true;';
    d.body.appendChild(s2);
    const img = d.createElement('img');
    img.src = `${REMOTE_ORIGIN}/remote/nocsp-beacon.png`;
    d.body.appendChild(img);
    await sleep(900);
    const after = await getServerLog();
    const newRequests = nonApi(after.requests, base.requests.length).map((e) => e.url);
    const newRemote = after.remoteHits.slice(base.remoteHits.length).map((e) => e.url);
    return {
      parentPayload: !!window.__PAYLOAD_EXECUTED_IN_PARENT__,
      parentInline: !!window.__NOCSP_INLINE_RAN__,
      framePayload: !!f.contentWindow.__PAYLOAD_EXECUTED__,
      frameInline: !!f.contentWindow.__NOCSP_INLINE_RAN__,
      payloadRequestedByIframe: newRequests.includes('/js/payload.js'),
      remoteImageRequested: newRemote.length > 0,
      remoteHits: newRemote,
      conclusion: 'with no CSP, the DOM-created external script is neither fetched nor executed because the sandbox lacks allow-scripts; the remote image IS loaded. The shell CSP is still required for network confinement.',
    };
  });

  /* ------------------------------------------------------------------ */
  /* T6: navigation vectors that CSP does not block (meta refresh, link) */
  /* ------------------------------------------------------------------ */
  await test('T6_metaRefreshAndAnchorNavigation', async () => {
    const base = await getServerLog();
    const out = {};
    // meta refresh via static HTML page (initial parse)
    {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/meta-refresh.html', title: 'T6-meta-static' });
      await loaded;
      await sleep(1200);
      out.metaRefreshStaticPage = { navigatedTo: f.contentWindow.location.pathname, title: f.contentDocument.title };
    }
    // meta refresh appended to head dynamically after load
    {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T6-meta' });
      await loaded;
      const d = f.contentDocument;
      const meta = d.createElement('meta');
      meta.setAttribute('http-equiv', 'refresh');
      meta.setAttribute('content', '0;url=/evil-target.html');
      d.head.appendChild(meta);
      await sleep(1200);
      out.metaRefreshDynamicHead = { navigatedTo: f.contentWindow.location.pathname, title: f.contentDocument.title };
    }
    // meta refresh injected through body innerHTML (as a raw skeleton write might do)
    {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T6-meta-body' });
      await loaded;
      const d = f.contentDocument;
      d.getElementById('sf-canvas-root').innerHTML = '<meta http-equiv="refresh" content="0;url=/evil-target.html"><div data-sf-block="x">meta body</div>';
      await sleep(1200);
      out.metaRefreshBodyInnerHtml = { navigatedTo: f.contentWindow.location.pathname, title: f.contentDocument.title };
    }
    // anchor click navigation (same-frame)
    {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T6-anchor' });
      await loaded;
      const d = f.contentDocument;
      d.getElementById('sf-canvas-root').innerHTML = '<div data-sf-block="x"><a id="a" href="/evil-target.html">go</a></div>';
      d.getElementById('a').click();
      await sleep(900);
      out.anchorNavigation = { navigatedTo: f.contentWindow.location.pathname, title: f.contentDocument.title };
    }
    // top navigation from sandboxed frame (should be blocked: no allow-top-navigation)
    {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src: '/page-editor/canvas.html', title: 'T6-top' });
      await loaded;
      const d = f.contentDocument;
      const a = d.createElement('a');
      a.href = '/evil-target.html';
      a.target = '_top';
      a.id = 'top-a';
      a.textContent = 'top';
      d.body.appendChild(a);
      a.click();
      await sleep(700);
      out.topNavigation = { parentLocationStillTestPage: location.pathname === '/' };
    }
    const after = await getServerLog();
    out.newRequests = nonApi(after.requests, base.requests.length).map((e) => e.url);
    out.note = 'Same-frame anchor clicks navigate the iframe away even with the shell CSP; sanitizer must strip href. Static-HTML meta refresh is also tested; dynamic meta refresh results are reported as observed. Top-level navigation is blocked by sandbox.';
    return out;
  });

  /* ------------------------------------------------------------------ */
  /* T7: document.open/write replaces the document — does CSP survive?   */
  /* ------------------------------------------------------------------ */
  await test('T7_documentWriteCspLoss', async () => {
    const base = await getServerLog();
    const out = {};
    async function runWrite(src, key) {
      const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', src, title: `T7-${key}` });
      await loaded;
      const d = f.contentDocument;
      const before = await getServerLog();
      const html = `<!doctype html><html><head><title>after-write-${key}</title></head><body>`
        + `<img id="w-local" src="/site-assets/site/pixel.svg">`
        + `<img id="w-remote" src="${REMOTE_ORIGIN}/remote/write-beacon-${key}.png">`
        + `<script>window.parent.__WRITE_INLINE_RAN_${key}__=true; window.__WRITE_INLINE_RAN__=true;<\/script>`
        + `<script src="/js/payload.js"><\/script>`
        + `</body></html>`;
      d.open();
      d.write(html);
      d.close();
      await sleep(900);
      const after = await getServerLog();
      const newRequests = nonApi(after.requests, before.requests.length).map((e) => e.url);
      const newRemote = after.remoteHits.slice(before.remoteHits.length).map((e) => e.url);
      return {
        titleAfterWrite: f.contentDocument.title,
        metaCspInDomAfterWrite: !!f.contentDocument.querySelector('meta[http-equiv="Content-Security-Policy"]'),
        localImgLoaded: f.contentDocument.getElementById('w-local') ? f.contentDocument.getElementById('w-local').naturalWidth > 0 : null,
        remoteHitsAfterWrite: newRemote,
        payloadRequestedAfterWrite: newRequests.includes('/js/payload.js'),
        inlineScriptRan: !!f.contentWindow.__WRITE_INLINE_RAN__,
        payloadExecuted: !!f.contentWindow.__PAYLOAD_EXECUTED__ || !!window.__PAYLOAD_EXECUTED_IN_PARENT__,
        newRequests,
      };
    }
    out.metaCspShell = await runWrite('/page-editor/canvas.html', 'meta');
    out.headerCspShell = await runWrite('/page-editor/canvas-header.html', 'header');
    out.note = 'document.open()/write() replaces the shell document DOM (meta node is gone) but sandbox flags and both meta-/header-delivered CSP still blocked remote images and script fetches in the tested browsers. Still recommended: write into the existing shell document instead of document.write().';
    return out;
  });

  /* ------------------------------------------------------------------ */
  /* T8: postMessage bridge fallback (sandbox="allow-scripts", opaque)   */
  /* ------------------------------------------------------------------ */
  await test('T8_bridgeOpaqueOrigin', async () => {
    const messages = [];
    window.addEventListener('message', (ev) => {
      messages.push({ source: ev.source, origin: ev.origin, data: ev.data });
    });
    async function waitMsg(srcWin, predicate, timeout = 1800) {
      const t0 = performance.now();
      while (performance.now() - t0 < timeout) {
        const hit = messages.find((m) => m.source === srcWin && predicate(m.data));
        if (hit) return hit;
        await sleep(40);
      }
      return null;
    }
    const variants = [
      { key: 'meta_self_external', src: '/page-editor/canvas-bridge-self.html' },
      { key: 'header_self_external', src: '/page-editor/canvas-bridge-header.html' },
      { key: 'meta_nonce_inline', src: '/page-editor/canvas-bridge-nonce.html' },
      { key: 'no_csp_external', src: '/page-editor/canvas-bridge-nocsp.html' },
      { key: 'same_origin_no_scripts_control', src: '/page-editor/canvas.html' },
    ];
    const out = {};
    for (const v of variants) {
      const base = await getServerLog();
      const { f, loaded } = makeIframe({ sandbox: 'allow-scripts', src: v.src, title: `T8-${v.key}` });
      await loaded;
      const entry = { sandbox: f.getAttribute('sandbox') };
      try {
        const doc = f.contentDocument;
        entry.contentDocumentFromParent = doc === null ? null : 'non-null (unexpected)';
        try { entry.bodyRead = doc && doc.body ? 'ok' : null; } catch (e) { entry.bodyReadError = `${e.name}: ${e.message}`; }
      } catch (e) {
        entry.contentDocumentAccessError = `${e.name}: ${e.message}`;
      }
      entry.locationReadable = (() => { try { return f.contentWindow.location.href; } catch (e) { return `${e.name}: ${e.message}`; } })();
      const ready = await waitMsg(f.contentWindow, (d) => d && d.type === 'sf:bridge-ready', 1500);
      entry.shellScriptRan = !!ready;
      entry.readyMessage = ready ? { origin: ready.origin, variant: ready.data.variant } : null;
      if (ready) {
        f.contentWindow.postMessage({ type: 'sf:ping' }, '*');
        const pong = await waitMsg(f.contentWindow, (d) => d && d.type === 'sf:pong', 1000);
        entry.pong = pong ? { origin: pong.origin, variant: pong.data.variant } : null;
        const renderHtml = `<div data-sf-block="hero" id="b-hero"><h1>桥接标题</h1><img src="${REMOTE_ORIGIN}/remote/bridge-beacon-${v.key}.png"></div><div data-sf-block="post-list">2</div>`;
        f.contentWindow.postMessage({ type: 'sf:render', html: renderHtml }, '*');
        const rendered = await waitMsg(f.contentWindow, (d) => d && d.type === 'sf:rendered', 1200);
        entry.rendered = rendered ? { blocks: rendered.data.blocks } : null;
        f.contentWindow.postMessage({ type: 'sf:select', block: 'hero' }, '*');
        const selected = await waitMsg(f.contentWindow, (d) => d && d.type === 'sf:selected', 1200);
        entry.selected = selected ? { origin: selected.origin, rect: selected.data.rect } : null;
        f.contentWindow.postMessage({ type: 'sf:selftest' }, '*');
        const click = await waitMsg(f.contentWindow, (d) => d && d.type === 'sf:click', 1200);
        entry.clickForwarded = click ? click.data.block : null;
        await sleep(500);
        const after = await getServerLog();
        entry.remoteHitsDuringBridgeRender = after.remoteHits.slice(base.remoteHits.length).map((e) => e.url);
        entry.payloadRequests = nonApi(after.requests, base.requests.length).map((e) => e.url).filter((u) => u === '/js/payload.js');
      }
      entry.messagesFromThisFrame = messages.filter((m) => m.source === f.contentWindow).map((m) => ({ origin: m.origin, type: m.data && m.data.type }));
      out[v.key] = entry;
    }
    out.note = 'Opaque-origin iframe reports event.origin === "null". Script loading under CSP script-src \'self\' / nonce / header is measured per variant.';
    return out;
  });

  /* ------------------------------------------------------------------ */
  /* T9: srcdoc + sandbox="allow-same-origin" under parent frame-src 'self' */
  /* ------------------------------------------------------------------ */
  await test('T9_srcdocAlternative', async () => {
    const base = await getServerLog();
    const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: blob:"><title>srcdoc-canvas</title></head><body><div id="sf-canvas-root"></div></body></html>`;
    const { f, loaded } = makeIframe({ sandbox: 'allow-same-origin', srcdoc, title: 'T9-srcdoc' });
    const out = {};
    try {
      await loaded;
      out.loadEventFired = true;
    } catch (e) {
      out.loadError = `${e.name}: ${e.message}`;
    }
    try {
      const d = f.contentDocument;
      out.contentDocumentReadable = !!d;
      out.title = d && d.title;
      if (d && d.getElementById('sf-canvas-root')) {
        d.getElementById('sf-canvas-root').innerHTML = `<div data-sf-block="hero" style="padding:20px"><h1>srcdoc</h1><img id="s-local" src="/site-assets/site/pixel.svg"><img id="s-remote" src="${REMOTE_ORIGIN}/remote/srcdoc-beacon.png"><script>window.parent.__SRCDOC_INLINE_RAN__=true; window.__SRCDOC_INLINE_RAN__=true;<\/script></div>`;
        const scriptEl = d.createElement('script');
        scriptEl.src = '/js/payload.js';
        d.body.appendChild(scriptEl);
        await sleep(700);
        out.localImgLoaded = d.getElementById('s-local').naturalWidth > 0;
        out.localImgComplete = d.getElementById('s-local').complete;
        out.inlineRan = !!f.contentWindow.__SRCDOC_INLINE_RAN__ || !!window.__SRCDOC_INLINE_RAN__;
        out.payloadExecuted = !!f.contentWindow.__PAYLOAD_EXECUTED__ || !!window.__PAYLOAD_EXECUTED_IN_PARENT__;
        const after = await getServerLog();
        out.remoteHits = after.remoteHits.slice(base.remoteHits.length).map((e) => e.url);
        out.newRequests = nonApi(after.requests, base.requests.length).map((e) => e.url);
      }
    } catch (e) {
      out.accessError = `${e.name}: ${e.message}`;
    }
    out.note = 'Checks whether parent CSP frame-src \'self\' permits about:srcdoc and whether a meta CSP inside srcdoc confines the frame.';
    return out;
  });
}

function rectOf(r) {
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

async function waitUntil(fn, timeout = 3000) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    if (fn()) return true;
    await sleep(40);
  }
  throw new Error('waitUntil timeout');
}

main()
  .catch((e) => { R.fatal = `${e && e.name}: ${e && e.message}\n${e && e.stack}`; })
  .finally(async () => {
    try {
      const log = await getServerLog();
      R.serverLog = {
        requests: log.requests.map((e) => `${e.method} ${e.url}`),
        remoteHits: log.remoteHits.map((e) => `${e.method} ${e.url}`),
      };
    } catch { /* ignore */ }
    R.finishedAt = new Date().toISOString();
    window.__PHASE0_RESULTS__ = R;
    window.__PHASE0_DONE__ = true;
    const report = document.getElementById('report');
    if (report) report.textContent = JSON.stringify(R, null, 2);
  });
