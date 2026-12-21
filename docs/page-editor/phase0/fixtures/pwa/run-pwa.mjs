#!/usr/bin/env node
/**
 * Zero-dependency CDP runner for the optional PWA cache-policy fixture.
 * Runs Chrome and Edge headless with a throwaway profile:
 *  - registers the root-scope SW, reloads, inspects Cache Storage;
 *  - re-navigates online to prove the injected token rotates and is not cached;
 *  - goes offline via CDP and reloads to prove the token-free offline shell is served.
 *
 * Usage: node run-pwa.mjs [--out pwa-results.json] [--browser chrome|edge|all]
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPwaServer } from './server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANDIDATES = {
  chrome: [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
  edge: [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ],
};
const findExe = (name) => (CANDIDATES[name] || []).find((p) => fs.existsSync(p)) || null;
function fileVersion(exe) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${exe.replaceAll("'", "''")}').VersionInfo.ProductVersion`], { encoding: 'utf8', timeout: 10000 }).trim();
  } catch { return null; }
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.events = []; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => {
        this.ws.addEventListener('message', (ev) => {
          let msg; try { msg = JSON.parse(ev.data); } catch { return; }
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(`${msg.error.message} (${msg.error.code})`)); else res(msg.result);
          } else this.events.push(msg);
        });
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('ws error')), { once: true });
      setTimeout(() => reject(new Error('ws connect timeout')), 10000);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function evalJs(page, expression, awaitPromise = true) {
  const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.text || JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result ? r.result.value : undefined;
}

async function runBrowser(exe, name, srv) {
  const origin = srv.origin;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-phase0-pwa-${name}-`));
  const child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
    '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const out = { name, exe, fileVersion: fileVersion(exe), startedAt: new Date().toISOString() };
  let browser = null;
  let page = null;
  let stderrBuf = '';
  try {
    const browserWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`DevTools timeout: ${stderrBuf.slice(0, 500)}`)), 20000);
      child.stderr.on('data', (d) => {
        stderrBuf += d.toString();
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`browser exited code=${code}`)); });
    });
    const debugPort = new URL(browserWsUrl).port;
    browser = new CDP(browserWsUrl);
    await browser.connect();
    const version = await browser.send('Browser.getVersion');
    out.product = version.product;
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const target = targets.find((t) => t.id === targetId) || targets.find((t) => t.type === 'page');
    page = new CDP(target.webSocketDebuggerUrl);
    await page.connect();
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    await page.send('Page.navigate', { url: origin + '/' });

    // Wait for SW registration + reload + controlled checks.
    let swResults = null;
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const v = await evalJs(page, `window.__PWA_DONE__ ? JSON.stringify({ ua: navigator.userAgent, results: window.__PWA_RESULTS__ }) : ""`, false);
        if (v) { swResults = JSON.parse(v); break; }
      } catch { /* page navigating */ }
      await sleep(350);
    }
    out.userAgent = swResults ? swResults.ua : null;
    out.serviceWorker = swResults ? swResults.results : null;
    if (!swResults) {
      out.ok = false;
      out.error = 'PWA harness did not finish';
      out.bodyText = await evalJs(page, 'document.body ? document.body.innerText.slice(0,1000) : ""', false).catch(() => null);
      return out;
    }
    const firstToken = swResults.results.token;

    // Online reload => new token must come from network, cache must stay clean.
    await page.send('Page.navigate', { url: origin + '/' });
    await sleep(1200);
    const second = await evalJs(page, `(async () => {
      const token = document.querySelector('meta[name="sf-token"]')?.content || null;
      const keys = [];
      let tokenInCache = false;
      for (const name of await caches.keys()) {
        const c = await caches.open(name);
        for (const req of await c.keys()) {
          keys.push(new URL(req.url).pathname);
          const res = await c.match(req);
          if (res && token && (await res.text()).includes(token)) tokenInCache = true;
        }
      }
      return { token, controlled: !!navigator.serviceWorker.controller, keys: keys.sort(), tokenInCache };
    })()`);
    out.onlineRenavigation = {
      firstToken,
      secondToken: second.token,
      tokenRotated: !!second.token && second.token !== firstToken,
      controlled: second.controlled,
      cacheKeys: second.keys,
      tokenInCache: second.tokenInCache,
      cacheStillClean: !second.keys.includes('/') && !second.keys.includes('/index.html') && !second.tokenInCache,
    };

    // "Server unreachable" offline reload: stop the local server first (CDP network
    // emulation does not reliably apply to Service Worker fetches), then reload.
    // The SW's network-first fetch fails => token-free offline shell from precache.
    await srv.close();
    let reloadError = null;
    try { await page.send('Page.reload', { ignoreCache: true }); } catch (e) { reloadError = String(e.message || e); }
    await sleep(1800);
    let offlineDoc = null;
    try {
      offlineDoc = await evalJs(page, `({ title: document.title, pathname: location.pathname, hasTokenMeta: !!document.querySelector('meta[name="sf-token"]'), offlineMarker: !!document.querySelector('[data-offline-shell]'), bodyText: document.body ? document.body.innerText.slice(0, 200) : '' })`, false);
    } catch (e) { offlineDoc = { error: String(e.message || e) }; }
    out.offlineReload = { reloadError, document: offlineDoc };
    out.ok = true;
    out.checks = {
      swControlled: !!(swResults.results.checks && swResults.results.checks.controlled),
      noRootOrIndexInCache: !!(swResults.results.checks && swResults.results.checks.rootOrIndexCached === false),
      noApiInCache: !!(swResults.results.checks && swResults.results.checks.apiCached === false),
      noPreviewInCache: !!(swResults.results.checks && swResults.results.checks.previewCached === false),
      offlineShellPrecached: !!(swResults.results.checks && swResults.results.checks.offlineHtmlCached),
      tokenNotInCache: !!(swResults.results.checks && swResults.results.checks.tokenFoundInCache === false),
      tokenRotatedOnReload: out.onlineRenavigation.tokenRotated,
      cacheStillCleanAfterReload: out.onlineRenavigation.cacheStillClean,
      offlineReloadServesOfflineShell: !!(offlineDoc && offlineDoc.offlineMarker && offlineDoc.hasTokenMeta === false && String(offlineDoc.title || '').includes('离线')),
    };
  } catch (e) {
    out.ok = false;
    out.error = `${e && e.name}: ${e && e.message}`;
    out.stderr = stderrBuf.slice(0, 800);
  } finally {
    try { if (browser) await browser.send('Browser.close'); } catch { /* ignore */ }
    try { page && page.close(); } catch { /* ignore */ }
    try { browser && browser.close(); } catch { /* ignore */ }
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2500)]);
    if (!child.killed) { try { child.kill(); } catch { /* ignore */ } }
    await sleep(300);
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* ignore */ }
  }
  out.finishedAt = new Date().toISOString();
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const getArg = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  const outPath = getArg('--out', '');
  const browserArg = getArg('--browser', 'all');
  const names = browserArg === 'all' ? ['chrome', 'edge'] : [browserArg];
  const targets = names.map((n) => ({ name: n, exe: findExe(n) })).filter((t) => t.exe);
  if (!targets.length) throw new Error('no supported browser found');
  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${os.release()}`,
    browsers: [],
  };
  for (const t of targets) {
    const srv = await startPwaServer();
    try {
      const res = await runBrowser(t.exe, t.name, srv);
      res.server = { tokensIssued: srv.state.tokensIssued, requests: srv.state.requests.map((r) => `${r.method} ${r.path}${r.search}`) };
      report.browsers.push(res);
    } finally {
      await srv.close();
    }
  }
  const text = JSON.stringify(report, null, 2);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, text, 'utf8');
    process.stdout.write(`written ${path.resolve(outPath)} (${text.length} bytes)\n`);
  } else {
    process.stdout.write(text + '\n');
  }
}

main().catch((e) => { process.stderr.write(`[run-pwa] fatal: ${e && e.stack || e}\n`); process.exitCode = 1; });
