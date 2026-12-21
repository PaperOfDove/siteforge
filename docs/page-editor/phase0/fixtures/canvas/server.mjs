#!/usr/bin/env node
/**
 * Phase 0 fixture server for the "editing canvas" sandbox experiments.
 *
 * It serves:
 *  - a workbench-like parent page (same CSP as SiteForge public/index.html) at /
 *  - a static "canvas shell" page at /page-editor/canvas*.html
 *  - preview/site-asset fixtures at /preview/site/* and /site-assets/site/*
 *  - a second "remote" HTTP server on another port, used only to observe
 *    whether the canvas tries to contact a different origin.
 *
 * It never modifies any project file. Run: `node server.mjs [--port 8791]`.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

/** Same directives as the existing SiteForge workbench CSP (server.mjs). */
export const WORKBENCH_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "frame-src 'self'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
].join('; ');

/** Existing SiteForge preview CSP: opaque origin, scripts allowed. Must NOT be relaxed. */
export const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-modals';
export const ASSET_SANDBOX_CSP = 'sandbox';

const CANVAS_CSP = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

/** CSP for the opaque-origin postMessage bridge fallback (scripts allowed for the shell only). */
export const BRIDGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function mimeFor(p) {
  return MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
}

function safePath(...parts) {
  const target = path.resolve(PUBLIC_DIR, ...parts);
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) return null;
  return target;
}

export function startServer(opts = {}) {
  const port = opts.port ?? 0;
  const state = { requests: [], remoteHits: [], startedAt: new Date().toISOString() };

  function record(req, label) {
    state.requests.push({ label, method: req.method, url: req.url, at: Date.now() });
  }

  function send(res, status, headers, body) {
    res.writeHead(status, {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    });
    res.end(body);
  }

  function sendJson(res, value) {
    send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(value));
  }

  function serveStatic(res, rel, headers = {}) {
    const file = safePath(rel);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'not found');
      return;
    }
    send(res, 200, { 'Content-Type': mimeFor(file), ...headers }, fs.readFileSync(file));
  }

  const remoteServer = http.createServer((req, res) => {
    state.remoteHits.push({ method: req.method, url: req.url, at: Date.now() });
    if (req.url && req.url.endsWith('.css')) {
      send(res, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, 'body{background:url(/remote/css-bg.png)}');
    } else if (req.url && req.url.endsWith('.svg')) {
      send(res, 200, { 'Content-Type': 'image/svg+xml', 'Access-Control-Allow-Origin': '*' }, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
    } else {
      send(res, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, 'remote-ok');
    }
  });

  const mainServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);
    record(req, 'main');

    if (p === '/api/requests') return sendJson(res, state);
    if (p === '/api/reset') {
      state.requests.length = 0;
      state.remoteHits.length = 0;
      return sendJson(res, { ok: true });
    }
    if (p === '/remote-origin.js') {
      const remoteOrigin = `http://127.0.0.1:${remotePort}`;
      return send(res, 200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      }, `export const REMOTE_ORIGIN = ${JSON.stringify(remoteOrigin)};\nexport const MAIN_ORIGIN = ${JSON.stringify(`http://127.0.0.1:${actualPort}`)};\n`);
    }

    // Workbench-like parent page: injected CSP exactly like SiteForge index.html.
    if (p === '/' || p === '/index.html') {
      const file = path.join(PUBLIC_DIR, 'index.html');
      return send(res, 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': WORKBENCH_CSP,
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-cache',
      }, fs.readFileSync(file));
    }

    // Canvas shells. The meta-CSP shell relies on its own <meta>; the header shell
    // also receives the same policy as an HTTP header (defense in depth experiment).
    if (p === '/page-editor/canvas.html' || p === '/page-editor/canvas-nocsp.html' || p === '/page-editor/canvas-bridge-self.html'
      || p === '/page-editor/canvas-bridge-nonce.html' || p === '/page-editor/canvas-bridge-nocsp.html') {
      return serveStatic(res, `page-editor/${path.basename(p)}`, { 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
    }
    if (p === '/page-editor/canvas-header.html') {
      return serveStatic(res, `page-editor/${path.basename(p)}`, {
        'Cache-Control': 'no-store',
        'Content-Security-Policy': CANVAS_CSP,
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
    }
    if (p === '/page-editor/canvas-bridge-header.html') {
      return serveStatic(res, `page-editor/${path.basename(p)}`, {
        'Cache-Control': 'no-store',
        'Content-Security-Policy': BRIDGE_CSP,
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
    }

    // Preview output (existing /preview semantics: HTML/SVG/XML sandboxed, opaque origin).
    if (p.startsWith('/preview/site/')) {
      const rel = p.slice('/preview/site/'.length) || 'index.html';
      const file = safePath('preview', 'site', rel);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { 'Content-Type': 'text/plain' }, 'not found');
      const isDoc = /\.(html?|svg|xml)$/i.test(rel);
      return send(res, 200, {
        'Content-Type': mimeFor(file),
        ...(isDoc ? { 'Content-Security-Policy': PREVIEW_SANDBOX_CSP } : {}),
      }, fs.readFileSync(file));
    }

    if (p.startsWith('/site-assets/site/')) {
      const rel = p.slice('/site-assets/site/'.length);
      const file = safePath('site-assets', 'site', rel);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { 'Content-Type': 'text/plain' }, 'not found');
      const isDoc = /\.(html?|svg|xml)$/i.test(rel);
      return send(res, 200, {
        'Content-Type': mimeFor(file),
        ...(isDoc ? { 'Content-Security-Policy': ASSET_SANDBOX_CSP } : {}),
      }, fs.readFileSync(file));
    }

    // Any other same-origin path is served from public/ (test JS, CSS, target pages).
    const file = safePath(p.replace(/^\/+/, ''));
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'not found');
    }
    return send(res, 200, { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-store' }, fs.readFileSync(file));
  });

  let actualPort = port;
  let remotePort = 0;

  return new Promise((resolve, reject) => {
    remoteServer.on('error', reject);
    remoteServer.listen(0, '127.0.0.1', () => {
      remotePort = remoteServer.address().port;
      mainServer.on('error', reject);
      mainServer.listen(port, '127.0.0.1', () => {
        actualPort = mainServer.address().port;
        resolve({
          port: actualPort,
          remotePort,
          origin: `http://127.0.0.1:${actualPort}`,
          remoteOrigin: `http://127.0.0.1:${remotePort}`,
          state,
          close: () => new Promise((done) => {
            mainServer.close(() => remoteServer.close(() => done()));
            mainServer.closeAllConnections?.();
            remoteServer.closeAllConnections?.();
          }),
        });
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argPort = Number(process.argv[process.argv.indexOf('--port') + 1]);
  const port = process.argv.includes('--port') && Number.isFinite(argPort) ? argPort : 0;
  const s = await startServer({ port });
  process.stdout.write(JSON.stringify({ origin: s.origin, remoteOrigin: s.remoteOrigin, port: s.port, remotePort: s.remotePort }) + '\n');
  const shutdown = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
