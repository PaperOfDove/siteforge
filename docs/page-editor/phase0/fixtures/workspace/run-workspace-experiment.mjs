#!/usr/bin/env node
/**
 * Phase 0 Experiment B: isolated-workspace build with the REAL built-in Astro template.
 *
 * What it does (all under a throwaway directory in the OS temp folder):
 *  1. Materializes SiteForge's built-in `astro-journal` template (from src/templates.mjs)
 *     into a temporary "source site" and installs its dependencies from the local npm
 *     cache (`npm install --offline`), because this Phase 0 has no network installs.
 *  2. Copies the buildable sources into an isolated workspace, attaches node_modules,
 *     overlays draft files, and runs the site's own `npm run build` inside the workspace.
 *     It snapshots the source site (files + lockfile + node_modules) before/after to prove
 *     what does and does not get written.
 *  3. Tests three dependency strategies:
 *       A. shallow junction farm (workspace/node_modules is a real dir whose entries are
 *          junctions into the site's node_modules) — candidate mitigation for cache writes
 *       B. single node_modules junction (workspace/node_modules -> site/node_modules)
 *       C. T5-B: independent `npm install` inside the workspace (no site write at all)
 *  4. Tests the missing-dependency behavior and verifies built artifacts are previewable
 *     over HTTP, and compares workspace output with an in-place build of the same inputs.
 *
 * Usage: node run-workspace-experiment.mjs [--out report.json] [--keep] [--root <dir>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-modals';
const CACHE_DIR_NAMES = new Set(['.astro', '.vite', '.cache']);
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.astro', '.vite', '.git', '.siteforge', '.vercel', '.netlify']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256File = (p) => sha256(fs.readFileSync(p));
const ms = (t0) => Math.round(performance.now() - t0);
const posix = (p) => p.split(path.sep).join('/');
const tail = (s, n = 4000) => (s.length > n ? s.slice(-n) : s);

/** Decode child output: UTF-8 if valid, otherwise GBK (Chinese Windows console messages). */
function decodeSmart(buf) {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (utf8.includes('\uFFFD')) {
    try { return new TextDecoder('gbk').decode(buf); } catch { /* ignore */ }
  }
  return utf8;
}

function dirSizeBytes(root) {
  let bytes = 0;
  let files = 0;
  if (!fs.existsSync(root)) return { bytes: 0, files: 0 };
  walkAll(root, (abs, e) => {
    if (e.isFile() && !e.isSymbolicLink()) { bytes += fs.statSync(abs).size; files += 1; }
  });
  return { bytes, files };
}

function run(cmd, args, cwd, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 180000;
  const t0 = performance.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      shell: process.platform === 'win32',
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1', ...(opts.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutBufs = [];
    const stderrBufs = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdoutBufs.push(d); });
    child.stderr.on('data', (d) => { stderrBufs.push(d); });
    child.on('error', (e) => {
      clearTimeout(timer);
      const stdout = decodeSmart(Buffer.concat(stdoutBufs));
      const stderr = decodeSmart(Buffer.concat(stderrBufs));
      resolve({ cmd: [cmd, ...args].join(' '), cwd, exitCode: -1, durationMs: ms(t0), timedOut, stdout, stderr: stderr + `\nspawn error: ${e.message}` });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      let stdout = decodeSmart(Buffer.concat(stdoutBufs));
      let stderr = decodeSmart(Buffer.concat(stderrBufs));
      if (stdout.length > 200000) stdout = stdout.slice(-150000);
      if (stderr.length > 200000) stderr = stderr.slice(-150000);
      resolve({ cmd: [cmd, ...args].join(' '), cwd, exitCode: code, durationMs: ms(t0), timedOut, stdout, stderr });
    });
  });
}

function walkAll(root, visit) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      visit(abs, e, dir);
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(abs);
    }
  }
}

/** Source snapshot: every file except node_modules/dist/.astro/.vite/.git etc. */
function snapshotSource(root) {
  const map = {};
  walkAll(root, (abs, e) => {
    const rel = posix(path.relative(root, abs));
    const parts = rel.split('/');
    if (parts.some((p) => EXCLUDE_DIRS.has(p))) return;
    if (e.isSymbolicLink()) { map[rel] = { type: 'symlink', target: fs.readlinkSync(abs) }; return; }
    if (e.isDirectory()) return;
    const st = fs.statSync(abs);
    map[rel] = { type: 'file', size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: sha256File(abs) };
  });
  return map;
}

/** node_modules snapshot: every entry, content hash included. */
function snapshotTree(root) {
  const map = {};
  if (!fs.existsSync(root)) return { exists: false, entries: map };
  walkAll(root, (abs, e) => {
    const rel = posix(path.relative(root, abs));
    if (e.isSymbolicLink()) { map[rel] = { type: 'symlink', target: fs.readlinkSync(abs) }; return; }
    if (e.isDirectory()) { map[rel] = { type: 'dir' }; return; }
    const st = fs.statSync(abs);
    map[rel] = { type: 'file', size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: sha256File(abs) };
  });
  return { exists: true, entries: map };
}

function diffSnapshots(before, after) {
  const b = before.entries || before;
  const a = after.entries || after;
  const added = [];
  const removed = [];
  const modified = [];
  const mtimeOnly = [];
  for (const k of Object.keys(a)) {
    if (!(k in b)) { added.push(k); continue; }
    if (a[k].type !== b[k].type) { modified.push(k); continue; }
    if (a[k].type === 'file' && (a[k].sha256 !== b[k].sha256 || a[k].size !== b[k].size)) modified.push(k);
    else if (a[k].type === 'file' && a[k].mtimeMs !== b[k].mtimeMs) mtimeOnly.push(k);
    else if (a[k].type === 'symlink' && a[k].target !== b[k].target) modified.push(k);
  }
  for (const k of Object.keys(b)) if (!(k in a)) removed.push(k);
  return {
    addedCount: added.length, removedCount: removed.length, modifiedCount: modified.length, mtimeOnlyCount: mtimeOnly.length,
    added: added.slice(0, 60), removed: removed.slice(0, 60), modified: modified.slice(0, 60), mtimeOnly: mtimeOnly.slice(0, 30),
  };
}

function copySource(from, to) {
  const t0 = performance.now();
  let files = 0;
  let bytes = 0;
  const stack = [[from, to]];
  while (stack.length) {
    const [src, dst] = stack.pop();
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (EXCLUDE_DIRS.has(e.name) || e.name.endsWith('.tmp') || e.name.startsWith('.sf-')) continue;
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push([s, d]); continue; }
      fs.copyFileSync(s, d);
      files += 1;
      bytes += fs.statSync(s).size;
    }
  }
  return { files, bytes, durationMs: ms(t0) };
}

function makeShallowNodeModules(siteNm, wsNm) {
  const t0 = performance.now();
  fs.mkdirSync(wsNm, { recursive: true });
  const linked = [];
  const copied = [];
  const skipped = [];
  for (const e of fs.readdirSync(siteNm, { withFileTypes: true })) {
    if (CACHE_DIR_NAMES.has(e.name)) { skipped.push(e.name); continue; }
    const target = path.join(siteNm, e.name);
    const link = path.join(wsNm, e.name);
    if (e.isDirectory()) {
      fs.symlinkSync(target, link, 'junction');
      linked.push(e.name);
    } else if (e.isFile()) {
      fs.copyFileSync(target, link);
      copied.push(e.name);
    } else {
      skipped.push(e.name);
    }
  }
  return { linkedCount: linked.length, copied, skipped, durationMs: ms(t0), sample: linked.slice(0, 12) };
}

function listTop(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).map((e) => `${e.name}${e.isSymbolicLink() || e.isDirectory() ? '/' : ''}`).sort(); } catch { return []; }
}

function distSnapshot(distDir) {
  const map = {};
  if (!fs.existsSync(distDir)) return map;
  walkAll(distDir, (abs, e) => {
    if (e.isDirectory()) return;
    const rel = posix(path.relative(distDir, abs));
    map[rel] = { size: fs.statSync(abs).size, sha256: sha256File(abs) };
  });
  return map;
}

function compareDist(a, b) {
  const onlyA = Object.keys(a).filter((k) => !(k in b));
  const onlyB = Object.keys(b).filter((k) => !(k in a));
  const differing = Object.keys(a).filter((k) => k in b && (a[k].sha256 !== b[k].sha256 || a[k].size !== b[k].size));
  return { identical: onlyA.length === 0 && onlyB.length === 0 && differing.length === 0, fileCountA: Object.keys(a).length, fileCountB: Object.keys(b).length, onlyA, onlyB, differing };
}

function startStaticServer(rootDir) {
  const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.xml': 'application/xml; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(rootDir, rel);
    if (!file.startsWith(path.resolve(rootDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const isDoc = ['.html', '.svg', '.xml'].includes(ext);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      ...(isDoc ? { 'Content-Security-Policy': PREVIEW_SANDBOX_CSP } : {}),
    });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
    }));
  });
}

async function verifyPreview(distDir, draftTitle) {
  const srv = await startStaticServer(distDir);
  const out = { origin: srv.origin, fetched: [] };
  try {
    const indexRes = await fetch(`${srv.origin}/`);
    const html = await indexRes.text();
    out.indexStatus = indexRes.status;
    out.indexCsp = indexRes.headers.get('content-security-policy');
    out.indexHasDraftTitle = html.includes(draftTitle);
    out.indexBytes = Buffer.byteLength(html);
    const refs = [...new Set([...html.matchAll(/(?:href|src)="(\/[^"#?]+)"/g)].map((m) => m[1]))];
    out.referencedAssets = refs;
    for (const ref of refs) {
      const r = await fetch(`${srv.origin}${ref}`);
      const buf = await r.arrayBuffer();
      out.fetched.push({ url: ref, status: r.status, contentType: r.headers.get('content-type'), bytes: buf.byteLength });
    }
    const draftRes = await fetch(`${srv.origin}/sf-draft.txt`);
    out.draftNewFile = { status: draftRes.status, body: (await draftRes.text()).trim() };
    const notFound = await fetch(`${srv.origin}/__missing__`);
    out.missingStatus = notFound.status;
  } finally {
    await srv.close();
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const getArg = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  const outPath = getArg('--out', '');
  const keep = argv.includes('--keep');
  const existingRoot = getArg('--root', '');
  const tempRoot = existingRoot ? path.resolve(existingRoot) : fs.mkdtempSync(path.join(os.tmpdir(), 'sf-phase0-ws-'));
  fs.mkdirSync(tempRoot, { recursive: true });

  const R = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    npm: null,
    platform: `${process.platform} ${os.release()}`,
    repoRoot: REPO_ROOT,
    tempRoot,
    steps: {},
    checks: {},
  };
  const npmVer = await run('npm', ['--version'], tempRoot, { timeoutMs: 20000 });
  R.npm = npmVer.stdout.trim();
  R.steps.npmVersion = { exitCode: npmVer.exitCode, version: R.npm };
  R.steps.npmConfigCache = (await run('npm', ['config', 'get', 'cache'], tempRoot, { timeoutMs: 20000 })).stdout.trim();

  const siteDir = path.join(tempRoot, 'site');
  const siteNm = path.join(siteDir, 'node_modules');

  /* ---------- 0. Materialize the real built-in template ---------- */
  {
    const { TEMPLATES } = await import(pathToFileURL(path.join(REPO_ROOT, 'src', 'templates.mjs')).href);
    const tpl = TEMPLATES.find((t) => t.id === 'astro-journal');
    const files = tpl.files({
      title: 'Phase 0 验证站',
      description: '隔离工作区构建验证',
      author: '验证员',
      siteUrl: 'https://example.com',
      slug: 'phase0-site',
      brand: '纸间',
    });
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(siteDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
    R.steps.materialize = { templateId: tpl.id, fileCount: Object.keys(files).length, files: Object.keys(files), dir: siteDir, topLevelAfter: listTop(siteDir) };
  }

  /* ---------- 1. Install site dependencies offline (preparation step) ---------- */
  {
    const install = await run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], siteDir, { timeoutMs: 240000 });
    R.steps.siteInstall = {
      cmd: install.cmd, exitCode: install.exitCode, durationMs: install.durationMs, timedOut: install.timedOut,
      stdoutTail: tail(install.stdout, 1200), stderrTail: tail(install.stderr, 1200),
      nodeModulesExists: fs.existsSync(siteNm), lockfileExists: fs.existsSync(path.join(siteDir, 'package-lock.json')),
      topLevelAfter: listTop(siteDir),
    };
    if (install.exitCode !== 0) throw new Error(`offline site install failed: ${install.stderr.slice(-800)}`);
  }
  const astroVersion = JSON.parse(fs.readFileSync(path.join(siteNm, 'astro', 'package.json'), 'utf8')).version;
  R.astroVersion = astroVersion;

  /* ---------- Draft overlay definition ---------- */
  const DRAFT_TITLE = '草稿标题 · Phase0';
  function applyDraftOverlay(wsDir) {
    const siteJsonPath = path.join(wsDir, 'src', 'data', 'site.json');
    const siteJson = JSON.parse(fs.readFileSync(siteJsonPath, 'utf8'));
    const before = { title: siteJson.title, description: siteJson.description };
    siteJson.title = DRAFT_TITLE;
    siteJson.description = '草稿叠加验证';
    fs.writeFileSync(siteJsonPath, JSON.stringify(siteJson, null, 2) + '\n', 'utf8');
    const aboutPath = path.join(wsDir, 'src', 'pages', 'about.astro');
    fs.appendFileSync(aboutPath, '\n<!-- sf-phase0-draft:about -->\n', 'utf8');
    fs.mkdirSync(path.join(wsDir, 'public'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'public', 'sf-draft.txt'), 'phase0-draft-new-file\n', 'utf8');
    return { files: ['src/data/site.json', 'src/pages/about.astro', 'public/sf-draft.txt'], siteJsonBefore: before, siteJsonAfter: { title: siteJson.title, description: siteJson.description } };
  }
  const DRAFT_FILES = ['src/data/site.json', 'src/pages/about.astro', 'public/sf-draft.txt'];

  /* ---------- snapshots before any workspace build ---------- */
  const siteSourceBaseline = snapshotSource(siteDir);
  const siteNmBaseline = snapshotTree(siteNm);
  R.baseline = {
    siteSourceFiles: Object.keys(siteSourceBaseline).length,
    siteNodeModulesEntries: Object.keys(siteNmBaseline.entries).length,
    siteTopLevel: listTop(siteDir),
    siteHasDist: fs.existsSync(path.join(siteDir, 'dist')),
    siteNodeModulesSizeBytes: dirSizeBytes(siteNm).bytes,
  };

  async function runWorkspaceCase(key, setup) {
    const wsDir = path.join(tempRoot, `ws-${key}`);
    const caseOut = { workspace: wsDir };
    const copy = copySource(siteDir, wsDir);
    caseOut.sync = copy;
    const overlay = applyDraftOverlay(wsDir);
    caseOut.overlay = overlay;
    caseOut.setup = await setup(wsDir);
    const srcBefore = snapshotSource(siteDir);
    const nmBefore = snapshotTree(siteNm);
    const build = await run('npm', ['run', 'build'], wsDir, { timeoutMs: 240000 });
    caseOut.build = {
      cmd: build.cmd, exitCode: build.exitCode, durationMs: build.durationMs, timedOut: build.timedOut,
      stdoutTail: tail(build.stdout, 1600), stderrTail: tail(build.stderr, 1600),
    };
    const srcAfter = snapshotSource(siteDir);
    const nmAfter = snapshotTree(siteNm);
    caseOut.siteSourceDiff = diffSnapshots(srcBefore, srcAfter);
    caseOut.siteNodeModulesDiff = diffSnapshots(nmBefore, nmAfter);
    caseOut.siteAfterTopLevel = listTop(siteDir);
    caseOut.workspaceAfterTopLevel = listTop(wsDir);
    const distDir = path.join(wsDir, 'dist');
    caseOut.dist = { exists: fs.existsSync(distDir), files: Object.keys(distSnapshot(distDir)), snapshot: distSnapshot(distDir) };
    caseOut.workspaceNodeModules = {
      exists: fs.existsSync(path.join(wsDir, 'node_modules')),
      isSymlink: (() => { try { return fs.lstatSync(path.join(wsDir, 'node_modules')).isSymbolicLink(); } catch { return null; } })(),
      readlink: (() => { try { return fs.readlinkSync(path.join(wsDir, 'node_modules')); } catch { return null; } })(),
      hasAstroCache: fs.existsSync(path.join(wsDir, 'node_modules', '.astro')),
      hasViteCache: fs.existsSync(path.join(wsDir, 'node_modules', '.vite')),
      cacheEntries: listTop(path.join(wsDir, 'node_modules')).filter((n) => n.startsWith('.')),
      sizeBytes: dirSizeBytes(path.join(wsDir, 'node_modules')).bytes,
    };
    if (build.exitCode === 0 && fs.existsSync(path.join(distDir, 'index.html'))) {
      caseOut.preview = await verifyPreview(distDir, DRAFT_TITLE);
    }
    return { wsDir, caseOut };
  }

  /* ---------- Mode A: shallow junction farm ---------- */
  let distShallow = null;
  let distSingle = null;
  let distT5b = null;
  let distOfficial = null;
  {
    const { wsDir, caseOut } = await runWorkspaceCase('shallow', async (ws) => {
      const r = makeShallowNodeModules(siteNm, path.join(ws, 'node_modules'));
      return { strategy: 'shallow-junction-farm', nodeModules: r };
    });
    R.steps.modeShallowJunction = caseOut;
    distShallow = caseOut.dist.snapshot;
    R.checks.modeShallow_siteSourceUnchanged = caseOut.siteSourceDiff.addedCount + caseOut.siteSourceDiff.removedCount + caseOut.siteSourceDiff.modifiedCount === 0;
    R.checks.modeShallow_siteNodeModulesUnchanged = caseOut.siteNodeModulesDiff.addedCount + caseOut.siteNodeModulesDiff.removedCount + caseOut.siteNodeModulesDiff.modifiedCount === 0;
    R.checks.modeShallow_buildOk = caseOut.build.exitCode === 0;
    R.checks.modeShallow_draftTitleInDist = fs.existsSync(path.join(wsDir, 'dist', 'index.html')) && fs.readFileSync(path.join(wsDir, 'dist', 'index.html'), 'utf8').includes(DRAFT_TITLE);
    R.checks.modeShallow_previewOk = !!caseOut.preview && caseOut.preview.indexStatus === 200 && caseOut.preview.indexHasDraftTitle && caseOut.preview.fetched.every((f) => f.status === 200);
  }

  /* ---------- Mode B: single node_modules junction ---------- */
  {
    const { wsDir, caseOut } = await runWorkspaceCase('single', async (ws) => {
      const link = path.join(ws, 'node_modules');
      fs.symlinkSync(siteNm, link, 'junction');
      return { strategy: 'single-junction', linkage: { isSymlink: fs.lstatSync(link).isSymbolicLink(), readlink: fs.readlinkSync(link) } };
    });
    R.steps.modeSingleJunction = caseOut;
    distSingle = caseOut.dist.snapshot;
    R.checks.modeSingle_siteSourceUnchanged = caseOut.siteSourceDiff.addedCount + caseOut.siteSourceDiff.removedCount + caseOut.siteSourceDiff.modifiedCount === 0;
    R.checks.modeSingle_siteNodeModulesUnchanged = caseOut.siteNodeModulesDiff.addedCount + caseOut.siteNodeModulesDiff.removedCount + caseOut.siteNodeModulesDiff.modifiedCount === 0;
    R.checks.modeSingle_buildOk = caseOut.build.exitCode === 0;
    R.checks.modeSingle_previewOk = !!caseOut.preview && caseOut.preview.indexStatus === 200 && caseOut.preview.indexHasDraftTitle;
    // Remove the cache directories the build created inside the real site node_modules so
    // later cases start from the same baseline (all inside the temp copy).
    const cleanup = [];
    for (const name of CACHE_DIR_NAMES) {
      const p = path.join(siteNm, name);
      if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); cleanup.push(name); }
    }
    R.steps.modeSingleJunction.cleanupAfterCase = { removedFromSiteNodeModules: cleanup };
  }

  /* ---------- Mode C: T5-B independent install inside workspace ---------- */
  {
    const { wsDir, caseOut } = await runWorkspaceCase('t5b', async (ws) => {
      const install = await run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], ws, { timeoutMs: 240000 });
      return {
        strategy: 'T5-B-independent-install',
        install: { cmd: install.cmd, exitCode: install.exitCode, durationMs: install.durationMs, stdoutTail: tail(install.stdout, 800), stderrTail: tail(install.stderr, 800) },
        nodeModulesExists: fs.existsSync(path.join(ws, 'node_modules')),
        nodeModulesIsSymlink: fs.existsSync(path.join(ws, 'node_modules')) ? fs.lstatSync(path.join(ws, 'node_modules')).isSymbolicLink() : null,
        lockfileExists: fs.existsSync(path.join(ws, 'package-lock.json')),
      };
    });
    R.steps.modeT5bIndependent = caseOut;
    distT5b = caseOut.dist.snapshot;
    R.checks.modeT5b_siteSourceUnchanged = caseOut.siteSourceDiff.addedCount + caseOut.siteSourceDiff.removedCount + caseOut.siteSourceDiff.modifiedCount === 0;
    R.checks.modeT5b_siteNodeModulesUnchanged = caseOut.siteNodeModulesDiff.addedCount + caseOut.siteNodeModulesDiff.removedCount + caseOut.siteNodeModulesDiff.modifiedCount === 0;
    R.checks.modeT5b_installOk = caseOut.setup.install.exitCode === 0;
    R.checks.modeT5b_buildOk = caseOut.build.exitCode === 0;
    R.checks.modeT5b_previewOk = !!caseOut.preview && caseOut.preview.indexStatus === 200 && caseOut.preview.indexHasDraftTitle;
  }

  /* ---------- Missing dependency behavior ---------- */
  {
    const wsDir = path.join(tempRoot, 'ws-missing');
    copySource(siteDir, wsDir);
    applyDraftOverlay(wsDir);
    const build = await run('npm', ['run', 'build'], wsDir, { timeoutMs: 60000 });
    R.steps.missingDeps = {
      workspace: wsDir,
      hasNodeModules: fs.existsSync(path.join(wsDir, 'node_modules')),
      build: { exitCode: build.exitCode, durationMs: build.durationMs, timedOut: build.timedOut, stdoutTail: tail(build.stdout, 1500), stderrTail: tail(build.stderr, 1500) },
    };
    R.checks.missingDeps_failsClearly = build.exitCode !== 0 && /astro|Cannot find|not recognized|not found/i.test(build.stdout + build.stderr);
  }
  {
    // Dangling junction: workspace/node_modules -> (non-existent) site/node_modules
    const wsDir = path.join(tempRoot, 'ws-dangling');
    copySource(siteDir, wsDir);
    applyDraftOverlay(wsDir);
    const link = path.join(wsDir, 'node_modules');
    let linkResult;
    try {
      fs.symlinkSync(path.join(tempRoot, 'does-not-exist', 'node_modules'), link, 'junction');
      linkResult = { created: true, isSymlink: fs.lstatSync(link).isSymbolicLink(), readlink: fs.readlinkSync(link), targetExists: false };
    } catch (e) {
      linkResult = { created: false, error: `${e.code}: ${e.message}` };
    }
    let build = null;
    if (linkResult.created) {
      const b = await run('npm', ['run', 'build'], wsDir, { timeoutMs: 60000 });
      build = { exitCode: b.exitCode, durationMs: b.durationMs, stdoutTail: tail(b.stdout, 1000), stderrTail: tail(b.stderr, 1000) };
      try { fs.rmSync(link, { recursive: false, force: true }); } catch { /* ignore */ }
    }
    R.steps.danglingJunction = { linkResult, build };
  }

  /* ---------- Official in-place build comparison (same inputs as workspace) ---------- */
  {
    const officialDir = path.join(tempRoot, 'official');
    copySource(siteDir, officialDir);
    applyDraftOverlay(officialDir);
    makeShallowNodeModules(siteNm, path.join(officialDir, 'node_modules'));
    const build = await run('npm', ['run', 'build'], officialDir, { timeoutMs: 240000 });
    const dist = distSnapshot(path.join(officialDir, 'dist'));
    distOfficial = dist;
    R.steps.officialBuild = {
      dir: officialDir,
      build: { exitCode: build.exitCode, durationMs: build.durationMs, stdoutTail: tail(build.stdout, 1000), stderrTail: tail(build.stderr, 1000) },
      distFiles: Object.keys(dist),
    };
    const wsOfficial = compareDist(distShallow || {}, dist);
    const wsSingle = compareDist(distSingle || {}, dist);
    const wsT5b = compareDist(distT5b || {}, dist);
    R.checks.dist_shallow_equals_official = wsOfficial.identical;
    R.checks.dist_single_equals_official = wsSingle.identical;
    R.checks.dist_t5b_equals_official = wsT5b.identical;
    R.steps.distComparisons = { shallowVsOfficial: wsOfficial, singleVsOfficial: wsSingle, t5bVsOfficial: wsT5b };
  }

  /* ---------- Final integrity checks ---------- */
  {
    const finalSource = snapshotSource(siteDir);
    const finalNm = snapshotTree(siteNm);
    R.finalSite = {
      sourceDiffVsBaseline: diffSnapshots(siteSourceBaseline, finalSource),
      nodeModulesDiffVsBaseline: diffSnapshots(siteNmBaseline, finalNm),
      topLevel: listTop(siteDir),
      hasDist: fs.existsSync(path.join(siteDir, 'dist')),
    };
    R.checks.finalSiteSourceUnchanged = R.finalSite.sourceDiffVsBaseline.addedCount + R.finalSite.sourceDiffVsBaseline.removedCount + R.finalSite.sourceDiffVsBaseline.modifiedCount === 0;
    R.checks.finalSiteNodeModulesUnchanged = R.finalSite.nodeModulesDiffVsBaseline.addedCount + R.finalSite.nodeModulesDiffVsBaseline.removedCount + R.finalSite.nodeModulesDiffVsBaseline.modifiedCount === 0;
    R.checks.finalSiteNoDist = !R.finalSite.hasDist;
  }

  R.finishedAt = new Date().toISOString();

  // Strip bulky dist snapshots from the report bodies but keep hashes summarized.
  for (const key of Object.keys(R.steps)) {
    const s = R.steps[key];
    if (s && s.dist && s.dist.snapshot) {
      s.dist.fileCount = Object.keys(s.dist.snapshot).length;
      s.dist.sha256OfIndex = s.dist.snapshot['index.html'] ? s.dist.snapshot['index.html'].sha256 : null;
      delete s.dist.snapshot;
    }
  }
  for (const key of ['shallowVsOfficial', 'singleVsOfficial', 't5bVsOfficial']) {
    if (R.steps.distComparisons && R.steps.distComparisons[key]) delete R.steps.distComparisons[key].snapshot;
  }

  if (!keep) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); R.cleanup = { removed: true, tempRoot }; }
    catch (e) { R.cleanup = { removed: false, tempRoot, error: e.message }; }
  } else {
    R.cleanup = { removed: false, retainedTempRoot: tempRoot };
  }

  const text = JSON.stringify(R, null, 2);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, text, 'utf8');
    process.stdout.write(`written ${path.resolve(outPath)} (${text.length} bytes)\n`);
  } else {
    process.stdout.write(text + '\n');
  }
  process.stdout.write('CHECKS ' + JSON.stringify(R.checks, null, 2) + '\n');
}

main().catch((e) => {
  process.stderr.write(`[workspace-experiment] fatal: ${e && e.stack || e}\n`);
  process.exitCode = 1;
});
