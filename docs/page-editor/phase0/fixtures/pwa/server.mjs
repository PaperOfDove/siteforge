#!/usr/bin/env node
/**
 * Phase 0 optional PWA fixture: a minimal Service Worker cache-policy proof.
 * It serves an entry page with a rotating injected session token (like SiteForge's
 * server-injected `public/index.html`), a root-scope SW that never caches the entry
 * page/API/preview responses, a token-free offline shell, and static editor assets.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const WORKBENCH_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob: https:; font-src 'self' data:";
const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-modals';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8' };

function mimeFor(p) { return MIME[path.extname(p).toLowerCase()] || 'application/octet-stream'; }

export function startPwaServer() {
  const state = { tokensIssued: [], requests: [], startedAt: new Date().toISOString() };
  let tokenSeq = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);
    state.requests.push({ method: req.method, path: p, search: url.search, at: Date.now() });
    const send = (status, headers, body) => {
      res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers });
      res.end(body);
    };

    if (p === '/api/state') {
      return send(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(state));
    }
    if (p === '/api/health') {
      return send(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify({ ok: true, tokenSeq, at: Date.now() }));
    }
    if (p === '/' || p === '/index.html') {
      tokenSeq += 1;
      const token = `TOKEN_${tokenSeq}_${Math.random().toString(16).slice(2, 10)}`;
      state.tokensIssued.push(token);
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="sf-token" content="${token}">
  <title>SiteForge 工作台（注入令牌模拟）</title>
  <link rel="stylesheet" href="/css/app.css">
</head>
<body>
  <main><h1>SiteForge 工作台入口</h1><p id="token-state">token injected</p></main>
  <script type="module" src="/js/app.js"></script>
</body>
</html>`;
      return send(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': WORKBENCH_CSP,
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
      }, html);
    }
    if (p === '/sw.js') {
      const file = path.join(PUBLIC_DIR, 'sw.js');
      return send(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }, fs.readFileSync(file));
    }
    if (p.startsWith('/preview/site/')) {
      const rel = p.slice('/preview/site/'.length) || 'index.html';
      const file = path.join(PUBLIC_DIR, 'preview', 'site', rel);
      if (!fs.existsSync(file)) return send(404, { 'Content-Type': 'text/plain' }, 'not found');
      return send(200, {
        'Content-Type': mimeFor(file),
        'Content-Security-Policy': PREVIEW_SANDBOX_CSP,
      }, fs.readFileSync(file));
    }
    const file = path.resolve(PUBLIC_DIR, p.replace(/^\/+/, ''));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'not found');
    }
    return send(200, { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-store' }, fs.readFileSync(file));
  });
  let closed = false;
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      port: server.address().port,
      state,
      close: () => {
        if (closed) return Promise.resolve();
        closed = true;
        return new Promise((done) => { server.close(() => done()); server.closeAllConnections?.(); });
      },
    }));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startPwaServer();
  process.stdout.write(JSON.stringify({ origin: s.origin, port: s.port }) + '\n');
  const shutdown = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
