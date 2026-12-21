#!/usr/bin/env node
/**
 * Phase 0 optional Experiment C2: minimal template-marking-contract sample on the
 * REAL built-in Astro template.
 *
 *  - v1: unmarked baseline build
 *  - v2-marked: adds data-sf-block / data-sf-bind attributes only (no CSS import)
 *  - v2-hidden: v2-marked + src/styles/sf-custom.css `[data-sf-block][hidden]{display:none!important}`
 *               imported in Base.astro
 *
 * Verifies: Astro keeps data-sf-* attributes in built HTML; v2 output is identical to
 * v1 once those attributes are stripped (no structural change); dynamic blocks inside
 * `{...}` expressions still render; and the hidden fix actually hides flex/grid blocks
 * with the real built CSS (checked in headless Chrome via CDP).
 *
 * Usage: node run-contract-experiment.mjs [--out report.json] [--keep]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.astro', '.vite', '.git', '.siteforge']);
const CACHE_DIR_NAMES = new Set(['.astro', '.vite', '.cache']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (t0) => Math.round(performance.now() - t0);
const tail = (s, n = 3000) => (s.length > n ? s.slice(-n) : s);

function decodeSmart(buf) {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (utf8.includes('\uFFFD')) { try { return new TextDecoder('gbk').decode(buf); } catch { /* ignore */ } }
  return utf8;
}
function run(cmd, args, cwd, timeoutMs = 180000) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, shell: process.platform === 'win32', windowsHide: true, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const ob = []; const eb = [];
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout.on('data', (d) => ob.push(d));
    child.stderr.on('data', (d) => eb.push(d));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ cmd: [cmd, ...args].join(' '), cwd, exitCode: code, durationMs: ms(t0), stdout: decodeSmart(Buffer.concat(ob)), stderr: decodeSmart(Buffer.concat(eb)) }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ cmd: [cmd, ...args].join(' '), cwd, exitCode: -1, durationMs: ms(t0), stdout: '', stderr: String(e.message) }); });
  });
}
function copySource(from, to) {
  const stack = [[from, to]];
  let files = 0;
  while (stack.length) {
    const [src, dst] = stack.pop();
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (EXCLUDE_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const s = path.join(src, e.name); const d = path.join(dst, e.name);
      if (e.isDirectory()) stack.push([s, d]); else { fs.copyFileSync(s, d); files += 1; }
    }
  }
  return files;
}
function makeShallowNodeModules(siteNm, wsNm) {
  fs.mkdirSync(wsNm, { recursive: true });
  let linked = 0; let copied = 0;
  for (const e of fs.readdirSync(siteNm, { withFileTypes: true })) {
    if (CACHE_DIR_NAMES.has(e.name)) continue;
    const target = path.join(siteNm, e.name); const link = path.join(wsNm, e.name);
    if (e.isDirectory()) { fs.symlinkSync(target, link, 'junction'); linked += 1; }
    else if (e.isFile()) { fs.copyFileSync(target, link); copied += 1; }
  }
  return { linked, copied };
}
function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = httpCreate(rootDir);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((d) => { server.close(() => d()); server.closeAllConnections?.(); }) }));
  });
}
import http from 'node:http';
function httpCreate(rootDir) {
  const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.xml': 'application/xml; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
  return http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    let rel = p.replace(/^\/+/, '');
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(rootDir, rel);
    if (!file.startsWith(path.resolve(rootDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(fs.readFileSync(file));
  });
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => {
        this.ws.addEventListener('message', (ev) => {
          let m; try { m = JSON.parse(ev.data); } catch { return; }
          if (m.id && this.pending.has(m.id)) {
            const { resolve: res, reject: rej } = this.pending.get(m.id); this.pending.delete(m.id);
            if (m.error) rej(new Error(m.error.message)); else res(m.result);
          }
        });
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('ws error')), { once: true });
      setTimeout(() => reject(new Error('ws connect timeout')), 10000);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

function findChrome() {
  const c = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe')];
  return c.find((p) => fs.existsSync(p)) || null;
}

async function runChromeEval(url, expression) {
  const exe = findChrome();
  if (!exe) return { ok: false, error: 'chrome not found' };
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-phase0-contract-cdp-'));
  const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderrBuf = ''; let browser = null; let page = null;
  try {
    const browserWs = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`devtools timeout ${stderrBuf.slice(0, 300)}`)), 20000);
      child.stderr.on('data', (d) => { stderrBuf += d.toString(); const m = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`chrome exited ${code}`)); });
    });
    const port = new URL(browserWs).port;
    browser = new CDP(browserWs); await browser.connect();
    const version = await browser.send('Browser.getVersion');
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find((t) => t.id === targetId) || targets.find((t) => t.type === 'page');
    page = new CDP(target.webSocketDebuggerUrl); await page.connect();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Page.navigate', { url });
    await sleep(1000);
    const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${JSON.stringify(r.exceptionDetails).slice(0, 400)}`);
    return { ok: true, product: version.product, ua: version.userAgent, value: r.result ? r.result.value : null };
  } catch (e) {
    return { ok: false, error: `${e.name}: ${e.message}` };
  } finally {
    try { if (browser) await browser.send('Browser.close'); } catch { /* ignore */ }
    try { page && page.close(); } catch { /* ignore */ }
    try { browser && browser.close(); } catch { /* ignore */ }
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(2000)]);
    if (!child.killed) { try { child.kill(); } catch { /* ignore */ } }
    await sleep(250);
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* ignore */ }
  }
}

const MARK_REPLACEMENTS = [
  ['<section class="hero">', '<section class="hero" data-sf-block="hero" data-sf-block-type="hero">'],
  ['<h1>{site.title}</h1>', '<h1 data-sf-bind="title">{site.title}</h1>'],
  ['<div class="tag-cloud">', '<div class="tag-cloud" data-sf-block="tag-cloud" data-sf-block-type="tag-cloud">'],
  ['<div class="section-head">', '<div class="section-head" data-sf-block="section-head" data-sf-block-type="section-head">'],
  ['<div class="post-list">', '<div class="post-list" data-sf-block="post-list" data-sf-block-type="post-list">'],
];
const SF_CUSTOM_CSS = `/* sf:blocks:start（由页面编辑器维护） */\n[data-sf-block][hidden] { display: none !important; }\n/* sf:blocks:end */\n`;

async function main() {
  const argv = process.argv.slice(2);
  const getArg = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  const outPath = getArg('--out', '');
  const keep = argv.includes('--keep');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-phase0-contract-'));
  const R = { generatedAt: new Date().toISOString(), node: process.version, platform: `${process.platform} ${os.release()}`, tempRoot, steps: {}, checks: {} };
  try {
    const baseSite = path.join(tempRoot, 'base-site');
    const { TEMPLATES } = await import(pathToFileURL(path.join(REPO_ROOT, 'src', 'templates.mjs')).href);
    const tpl = TEMPLATES.find((t) => t.id === 'astro-journal');
    const files = tpl.files({ title: 'Phase 0 验证站', description: '标记契约最小样例', author: '验证员', siteUrl: 'https://example.com', slug: 'phase0-contract', brand: '纸间' });
    for (const [rel, content] of Object.entries(files)) { const abs = path.join(baseSite, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content, 'utf8'); }
    const install = await run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], baseSite, 240000);
    R.steps.siteInstall = { exitCode: install.exitCode, durationMs: install.durationMs };
    if (install.exitCode !== 0) throw new Error(`offline install failed: ${tail(install.stderr, 600)}`);
    R.astroVersion = JSON.parse(fs.readFileSync(path.join(baseSite, 'node_modules', 'astro', 'package.json'), 'utf8')).version;

    const variants = ['v1', 'v2-marked', 'v2-hidden'];
    const dirs = {};
    for (const v of variants) {
      const dir = path.join(tempRoot, v);
      dirs[v] = dir;
      copySource(baseSite, dir);
      makeShallowNodeModules(path.join(baseSite, 'node_modules'), path.join(dir, 'node_modules'));
      if (v !== 'v1') {
        const idxPath = path.join(dir, 'src', 'pages', 'index.astro');
        let text = fs.readFileSync(idxPath, 'utf8');
        const applied = [];
        for (const [from, to] of MARK_REPLACEMENTS) {
          const count = text.split(from).length - 1;
          if (count !== 1) throw new Error(`expected exactly 1 occurrence of ${from}, got ${count}`);
          text = text.replace(from, to);
          applied.push(from);
        }
        fs.writeFileSync(idxPath, text, 'utf8');
        R.steps[`${v}_marks`] = applied;
      }
      if (v === 'v2-hidden') {
        fs.writeFileSync(path.join(dir, 'src', 'styles', 'sf-custom.css'), SF_CUSTOM_CSS, 'utf8');
        const basePath = path.join(dir, 'src', 'layouts', 'Base.astro');
        let base = fs.readFileSync(basePath, 'utf8');
        const anchor = "import '../styles/global.css';";
        if (!base.includes(anchor)) throw new Error('Base.astro import anchor not found');
        base = base.replace(anchor, `${anchor}\nimport '../styles/sf-custom.css';`);
        fs.writeFileSync(basePath, base, 'utf8');
      }
      const build = await run('npm', ['run', 'build'], dir, 240000);
      R.steps[`${v}_build`] = { exitCode: build.exitCode, durationMs: build.durationMs, stdoutTail: tail(build.stdout, 900), stderrTail: tail(build.stderr, 900) };
    }
    R.checks.v1BuildOk = R.steps.v1_build.exitCode === 0;
    R.checks.v2MarkedBuildOk = R.steps['v2-marked_build'].exitCode === 0;
    R.checks.v2HiddenBuildOk = R.steps['v2-hidden_build'].exitCode === 0;

    const v1Html = fs.readFileSync(path.join(dirs.v1, 'dist', 'index.html'), 'utf8');
    const v2Html = fs.readFileSync(path.join(dirs['v2-marked'], 'dist', 'index.html'), 'utf8');
    const v2hHtml = fs.readFileSync(path.join(dirs['v2-hidden'], 'dist', 'index.html'), 'utf8');
    const stripMarks = (html) => html.replace(/\sdata-sf-[a-z-]+(?:="[^"]*")?/g, '');
    const stripped = stripMarks(v2Html);
    const firstDiff = (() => {
      if (stripped === v1Html) return null;
      let i = 0; while (i < Math.min(stripped.length, v1Html.length) && stripped[i] === v1Html[i]) i += 1;
      return { at: i, v1: v1Html.slice(Math.max(0, i - 80), i + 160), v2stripped: stripped.slice(Math.max(0, i - 80), i + 160) };
    })();
    R.indexComparison = {
      v1Bytes: Buffer.byteLength(v1Html), v2Bytes: Buffer.byteLength(v2Html), v2StrippedBytes: Buffer.byteLength(stripped),
      identicalAfterStrippingMarks: stripped === v1Html, firstDiff,
      markersInV2Html: {
        hero: (v2Html.match(/data-sf-block="hero"/g) || []).length,
        tagCloud: (v2Html.match(/data-sf-block="tag-cloud"/g) || []).length,
        sectionHead: (v2Html.match(/data-sf-block="section-head"/g) || []).length,
        postList: (v2Html.match(/data-sf-block="post-list"/g) || []).length,
        bindTitle: (v2Html.match(/data-sf-bind="title"/g) || []).length,
      },
      renderedDynamicContent: {
        v1TagLinks: (v1Html.match(/class="tag"/g) || []).length,
        v2TagLinks: (v2Html.match(/class="tag"/g) || []).length,
        v1PostRows: (v1Html.match(/class="post-row"/g) || []).length,
        v2PostRows: (v2Html.match(/class="post-row"/g) || []).length,
      },
    };
    R.checks.markersPreservedInBuiltHtml = ['hero', 'tag-cloud', 'section-head', 'post-list'].every((b) => (v2Html.match(new RegExp(`data-sf-block="${b}"`, 'g')) || []).length === 1) && (v2Html.match(/data-sf-bind="title"/g) || []).length === 1;
    R.checks.v2StructureEquivalentToV1 = stripped === v1Html;
    R.checks.dynamicBlocksStillRender = R.indexComparison.renderedDynamicContent.v1TagLinks === R.indexComparison.renderedDynamicContent.v2TagLinks && R.indexComparison.renderedDynamicContent.v1PostRows === R.indexComparison.renderedDynamicContent.v2PostRows && R.indexComparison.renderedDynamicContent.v2TagLinks > 0 && R.indexComparison.renderedDynamicContent.v2PostRows > 0;

    const cssDir = path.join(dirs['v2-hidden'], 'dist', '_astro');
    const cssFiles = fs.existsSync(cssDir) ? fs.readdirSync(cssDir).filter((f) => f.endsWith('.css')) : [];
    const cssText = cssFiles.map((f) => fs.readFileSync(path.join(cssDir, f), 'utf8')).join('\n');
    R.steps.v2HiddenCss = { files: cssFiles, containsHiddenRule: cssText.includes('[data-sf-block][hidden]') && cssText.includes('display:none!important') };
    R.checks.v2HiddenRuleInCss = R.steps.v2HiddenCss.containsHiddenRule;

    // Real-browser check of the hidden fix against built CSS.
    const srv = await startStaticServer(path.join(dirs['v2-hidden'], 'dist'));
    try {
      R.steps.hiddenFixBrowser = await runChromeEval(`${srv.origin}/`, `(() => {
        const sh = document.querySelector('.section-head');
        const pl = document.querySelector('.post-list');
        if (!sh || !pl) return { error: 'elements not found' };
        const cs = (el) => getComputedStyle(el).display;
        const before = { sectionHead: cs(sh), postList: cs(pl) };
        sh.hidden = true; pl.hidden = true;
        const withHidden = { sectionHead: cs(sh), postList: cs(pl) };
        sh.hidden = false; pl.hidden = false;
        const restored = { sectionHead: cs(sh), postList: cs(pl) };
        return { before, withHidden, restored, blocks: [...document.querySelectorAll('[data-sf-block]')].map((e) => e.getAttribute('data-sf-block')) };
      })()`);
      const v = R.steps.hiddenFixBrowser.value;
      R.checks.hiddenFixWorksInBuiltSite = !!(v && v.before.sectionHead === 'flex' && v.before.postList === 'grid' && v.withHidden.sectionHead === 'none' && v.withHidden.postList === 'none' && v.restored.sectionHead === 'flex' && v.restored.postList === 'grid');
    } finally {
      await srv.close();
    }
  } catch (e) {
    R.fatal = `${e && e.stack || e}`;
  } finally {
    if (keep) R.cleanup = { removed: false, tempRoot };
    else { try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); R.cleanup = { removed: true }; } catch (e) { R.cleanup = { removed: false, error: e.message }; } }
  }
  R.finishedAt = new Date().toISOString();
  const text = JSON.stringify(R, null, 2);
  if (outPath) { fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true }); fs.writeFileSync(outPath, text, 'utf8'); process.stdout.write(`written ${path.resolve(outPath)} (${text.length} bytes)\n`); }
  else process.stdout.write(text + '\n');
  process.stdout.write('CHECKS ' + JSON.stringify(R.checks, null, 2) + '\n');
  if (R.fatal) process.exitCode = 1;
}

main().catch((e) => { process.stderr.write(`[contract-experiment] fatal: ${e && e.stack || e}\n`); process.exitCode = 1; });
