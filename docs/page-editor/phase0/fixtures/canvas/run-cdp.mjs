#!/usr/bin/env node
/**
 * Reusable zero-dependency CDP runner for the Phase 0 canvas fixture.
 * Launches installed Chrome/Edge in headless mode with a throwaway profile,
 * navigates to the fixture page, waits for window.__PHASE0_DONE__, and prints
 * (or writes) the collected results as JSON.
 *
 * Usage:
 *   node run-cdp.mjs [--out canvas-cdp.json] [--browser chrome|edge|all] [--exe <path>] [--port 0]
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './server.mjs';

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

function findExe(name) {
  for (const p of CANDIDATES[name] || []) if (fs.existsSync(p)) return p;
  return null;
}

function fileVersion(exe) {
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `(Get-Item -LiteralPath '${exe.replaceAll("'", "''")}').VersionInfo.ProductVersion`,
    ], { encoding: 'utf8', timeout: 10000 });
    return out.trim();
  } catch {
    return null;
  }
}

class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => {
        this.ws.addEventListener('message', (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch { return; }
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(`${msg.error.message} (${msg.error.code})`));
            else res(msg.result);
          } else {
            this.events.push(msg);
          }
        });
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', () => reject(new Error(`WebSocket error connecting to ${this.url}`)), { once: true });
      setTimeout(() => reject(new Error('WebSocket connect timeout')), 10000);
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

async function launchAndRun(exe, name, url) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-phase0-cdp-${name}-`));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const startedAt = new Date().toISOString();
  let browserWsUrl = null;
  let stderrBuf = '';
  let browser = null;
  let page = null;
  const out = { name, exe, fileVersion: fileVersion(exe), startedAt };
  try {
    browserWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for DevTools stderr: ${stderrBuf.slice(0, 600)}`)), 20000);
      child.stderr.on('data', (d) => {
        stderrBuf += d.toString();
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`browser exited early code=${code} stderr=${stderrBuf.slice(0, 600)}`)); });
    });
    const debugPort = new URL(browserWsUrl).port;
    browser = new CDP(browserWsUrl);
    await browser.connect();
    const version = await browser.send('Browser.getVersion');
    out.product = version.product;
    out.userAgentFull = version.userAgent;
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const listRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = await listRes.json();
    const target = targets.find((t) => t.id === targetId) || targets.find((t) => t.type === 'page');
    if (!target || !target.webSocketDebuggerUrl) throw new Error('no page target with webSocketDebuggerUrl');
    page = new CDP(target.webSocketDebuggerUrl);
    await page.connect();
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Page.navigate', { url });
    const deadline = Date.now() + 75000;
    let parsed = null;
    while (Date.now() < deadline) {
      const r = await page.send('Runtime.evaluate', {
        expression: `window.__PHASE0_DONE__ ? JSON.stringify({ ua: navigator.userAgent, done: true, results: window.__PHASE0_RESULTS__ }) : ""`,
        returnByValue: true,
        awaitPromise: true,
      });
      const v = r && r.result && r.result.value;
      if (v) { parsed = JSON.parse(v); break; }
      await sleep(400);
    }
    if (!parsed) {
      const diag = await page.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText.slice(0, 3000) : "(no body)"', returnByValue: true });
      out.timeoutDiagnostics = diag && diag.result && diag.result.value;
      const errors = page.events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'));
      out.consoleErrors = errors.slice(0, 20).map((e) => JSON.stringify(e.params).slice(0, 800));
      out.ok = false;
    } else {
      out.userAgent = parsed.ua;
      out.ok = true;
      out.results = parsed.results;
      out.consoleErrors = page.events
        .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
        .slice(0, 20)
        .map((e) => JSON.stringify(e.params).slice(0, 500));
    }
  } catch (e) {
    out.ok = false;
    out.error = `${e && e.name}: ${e && e.message}`;
    out.stderr = stderrBuf.slice(0, 1500);
  } finally {
    try { if (browser) await browser.send('Browser.close'); } catch { /* ignore */ }
    try { page && page.close(); } catch { /* ignore */ }
    try { browser && browser.close(); } catch { /* ignore */ }
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(2500),
    ]);
    if (!child.killed) { try { child.kill(); } catch { /* ignore */ } }
    await sleep(300);
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* ignore */ }
  }
  out.finishedAt = new Date().toISOString();
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const getArg = (flag, def) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
  };
  const outPath = getArg('--out', '');
  const browserArg = getArg('--browser', 'all');
  const explicitExe = getArg('--exe', '');
  const port = Number(getArg('--port', '0')) || 0;

  let targets;
  if (explicitExe) targets = [{ name: path.basename(explicitExe, '.exe'), exe: explicitExe }];
  else {
    const names = browserArg === 'all' ? ['chrome', 'edge'] : [browserArg];
    targets = names.map((n) => ({ name: n, exe: findExe(n) })).filter((t) => t.exe);
  }
  if (!targets.length) throw new Error('no supported browser found (chrome/edge)');

  const fixture = await startServer({ port });
  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${os.release()}`,
    fixtureUrl: `${fixture.origin}/`,
    remoteOrigin: fixture.remoteOrigin,
    browsers: [],
  };
  try {
    for (const t of targets) {
      process.stderr.write(`[run-cdp] launching ${t.name}: ${t.exe}\n`);
      report.browsers.push(await launchAndRun(t.exe, t.name, `${fixture.origin}/`));
    }
  } finally {
    await fixture.close();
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

main().catch((e) => { process.stderr.write(`[run-cdp] fatal: ${e && e.stack || e}\n`); process.exitCode = 1; });
