import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as workspace from '../src/page-editor/preview/workspace.mjs';
import * as deps from '../src/page-editor/preview/deps.mjs';
import * as registryMod from '../src/page-editor/preview/registry.mjs';
import * as previewBuild from '../src/page-editor/preview/build.mjs';
import { analyzeSite } from '../src/page-editor/policy.mjs';
import { PREVIEW_SANDBOX_CSP } from '../src/page-editor/preview-policy.mjs';
import * as jobs from '../src/jobs.mjs';
import { HttpError } from '../src/util.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const uid = (prefix = 'site') => `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
const tmpDirs = [];

function mkTmp(prefix = 'sf-pv-core-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of tmpDirs) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* Windows 句柄未释放时重试 */ }
    }
  }
});

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

async function waitFor(predicate, timeoutMs = 15000, stepMs = 40) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await tick(stepMs);
  }
  return false;
}

async function waitJobDone(jobId, timeoutMs = 20000) {
  let detail = null;
  const ok = await waitFor(() => {
    detail = jobs.getJob(jobId, 0);
    return detail && detail.status !== 'running';
  }, timeoutMs);
  assert.equal(ok, true, `任务 ${jobId} 未在 ${timeoutMs}ms 内结束：${JSON.stringify(detail)}`);
  return detail;
}

function makeJunction(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

function listFilesRecursive(root) {
  const out = [];
  const walk = (absDir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) { out.push(`${rel}@link`); continue; }
      if (entry.isDirectory()) walk(path.join(absDir, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
}

const DEFAULT_BUILD_SCRIPT = `import fs from 'node:fs';
const page = fs.readFileSync('src/pages/index.astro', 'utf8');
const title = JSON.parse(fs.readFileSync('src/data/site.json', 'utf8')).title;
fs.mkdirSync('dist/css', { recursive: true });
fs.mkdirSync('dist/img', { recursive: true });
fs.mkdirSync('dist/about', { recursive: true });
fs.writeFileSync('dist/index.html', '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"></head><body><h1>' + title + '</h1><div id="page">' + page + '</div><img src="/img/pic.svg"></body></html>');
fs.writeFileSync('dist/css/app.css', 'body{background:url(/img/pic.svg)} .x{color:red}');
fs.copyFileSync('public/pic.svg', 'dist/img/pic.svg');
fs.writeFileSync('dist/about/index.html', '<h1>About preview</h1>');
fs.writeFileSync('dist/evil.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
fs.writeFileSync('dist/feed.xml', '<?xml version="1.0"?><rss/>');
fs.writeFileSync('dist/404.html', '<h1>custom-404</h1>');
`;

function createPreviewSite(options = {}) {
  const root = mkTmp('sf-pv-site-');
  const home = mkTmp('sf-pv-home-');
  const baseFiles = {
    'package.json': `${JSON.stringify({
      name: 'preview-fixture', type: 'module', version: '0.1.0',
      ...(options.deps ? { dependencies: options.deps } : {}),
    }, null, 2)}\n`,
    'astro.config.mjs': 'export default {};\n',
    'build.mjs': options.buildScript || DEFAULT_BUILD_SCRIPT,
    'src/pages/index.astro': '<!-- sf-contract:1 -->\n<section data-sf-block="home-hero" data-sf-block-type="hero">site-index-content</section>\n',
    'src/pages/about.astro': '<!-- sf-contract:1 -->\n<section data-sf-block="about-card" data-sf-block-type="about-card">site-about-content</section>\n',
    'src/data/site.json': `${JSON.stringify({ title: 'Fixture Site' }, null, 2)}\n`,
    'src/styles/global.css': ':root { --bg: #f7f3ec; --accent: #b45309; }\nbody{background:url(/img/pic.svg)}\n',
    'public/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'dist/index.html': '<h1>official-site-output</h1>',
    'node_modules/site-marker.txt': 'site-node-modules-untouched',
    'package-lock.json': `${JSON.stringify({ name: 'preview-fixture', lockfileVersion: 3, packages: {} }, null, 2)}\n`,
    '.env': 'SECRET_TOKEN=ghp_ NEVER_LEAK\n',
    'secrets.json': '{"token":"never-leak"}\n',
    '.git/config': '[remote "origin"]\n\turl = https://user:secret@github.com/a/b.git\n',
    '.siteforge/x': 'x',
    'README.md': '# fixture\n',
  };
  if (options.extraFiles) Object.assign(baseFiles, options.extraFiles);
  if (options.removeFiles) for (const rel of options.removeFiles) delete baseFiles[rel];
  writeFiles(root, baseFiles);
  const site = {
    id: options.id || uid('site'),
    name: '预览测试站点',
    path: root,
    templateId: options.templateId === undefined ? '' : options.templateId,
    brandFile: options.brandFile === undefined ? 'src/data/site.json' : options.brandFile,
    contentDir: 'src/content/posts',
    mediaDir: 'public/img',
    outDir: options.outDir === undefined ? 'dist' : options.outDir,
    packageManager: options.packageManager || 'npm',
    buildCmd: options.buildCmd === undefined ? 'node build.mjs' : options.buildCmd,
    repo: {},
  };
  const analysis = analyzeSite(site);
  return { root, home, site, analysis, policy: analysis.policy };
}

function fakeRes() {
  const chunks = [];
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers || {}; this.headersSent = true; return this; },
    write(chunk) { if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk)); return true; },
    end(chunk) { if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk)); this.writableEnded = true; return this; },
    on() { return this; },
    once() { return this; },
    emit() { return false; },
    body() { return Buffer.concat(chunks).toString('utf8'); },
    chunks,
  };
}

async function handlePreview(registry, siteIdLookup, urlPath) {
  const url = new URL(urlPath, 'http://127.0.0.1');
  const res = fakeRes();
  const handled = await registryMod.handlePreviewRequest({}, res, url, {
    registry,
    findSite: (id) => siteIdLookup.includes(id) || siteIdLookup === true,
    sendText: (r, status, text, headers = {}) => {
      r.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
      r.end(text);
    },
    baseHeaders: (extra = {}) => ({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN', ...extra,
    }),
  });
  return { handled, status: res.statusCode, headers: res.headers, body: res.body() };
}

/* ================================================================== */
/* 1. 隔离工作区 workspace.mjs                                         */
/* ================================================================== */

test('workspace：源清单排除规则（.git/.siteforge/node_modules/outDir/缓存/敏感/临时/符号链接），public 作为 Astro 源目录保留', async () => {
  const extraFiles = {
    'src/pages/extra.astro': '<!-- sf-contract:1 -->\n<p>extra</p>\n',
    'assets/data.txt': 'asset',
    '.astro/cache': 'x',
    '.vercel/x': 'x',
    '.netlify/x': 'x',
    'logs/build.log': 'log',
    '.cache/x': 'x',
    'coverage/x': 'x',
    'temp.tmp': 'tmp',
    '.sf-tmp-leftover': 'tmp',
    'backup~': 'tmp',
    'nested/dist/out.js': 'out',
    'nested/.git/config': 'x',
  };
  const { root, home, site, policy } = createPreviewSite({ extraFiles });
  writeFiles(root, {
    '.git/objects/x': 'git',
    'node_modules/pkg/index.js': 'nm',
    'dist/assets/old.js': 'dist',
    'src/pages/legacy.astro.tmp': 'tmp',
    'src/pages/.sf-tmp-1': 'tmp',
  });
  // 站点内符号链接/目录联接：不跟随、不复制
  const outside = mkTmp('sf-pv-outside-');
  writeFiles(outside, { 'secret.txt': 'outside-secret' });
  fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true });
  const linked = makeJunction(outside, path.join(root, 'src/pages/linked-dir'));
  assert.equal(linked, true, '当前平台应支持创建目录链接/junction，以真实验证符号链接排除');
  const manifest = workspace.walkSiteSource(root, { site, detection: { type: 'astro', outDir: 'dist' } });
  const rels = manifest.files.map((f) => f.rel);
  for (const expected of ['package.json', 'package-lock.json', 'astro.config.mjs', 'build.mjs', 'src/pages/index.astro', 'src/pages/extra.astro', 'src/data/site.json', 'src/styles/global.css', 'public/pic.svg', 'assets/data.txt']) {
    assert.ok(rels.includes(expected), `源清单应包含 ${expected}`);
  }
  for (const excluded of [
    '.git/config', 'node_modules/site-marker.txt', 'node_modules/pkg/index.js', 'dist/index.html',
    '.siteforge/x', '.astro/cache', '.vercel/x', '.netlify/x', 'logs/build.log', '.cache/x',
    'coverage/x', 'temp.tmp', '.sf-tmp-leftover', 'backup~', 'src/pages/legacy.astro.tmp',
    'src/pages/.sf-tmp-1', 'nested/.git/config', '.env', 'secrets.json',
    'src/pages/linked-dir/secret.txt',
  ]) {
    assert.equal(rels.includes(excluded), false, `源清单不应包含 ${excluded}`);
  }
  assert.ok(manifest.skipped.symlinks >= 1, '符号链接/目录联接应被跳过并计数');

  const before = workspace.snapshotSiteTree(root);
  const sync = await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.ok(sync.totalFiles >= 10);
  const wsFiles = listFilesRecursive(sync.workspaceDir);
  assert.ok(wsFiles.includes('src/pages/index.astro'));
  assert.ok(wsFiles.includes('public/pic.svg'));
  assert.ok(wsFiles.includes('package-lock.json'));
  assert.equal(wsFiles.includes('node_modules/site-marker.txt'), false);
  assert.equal(wsFiles.includes('dist/index.html'), false);
  assert.equal(wsFiles.some((f) => f.startsWith('.git/') || f === '.env' || f === 'secrets.json'), false);
  assert.equal(wsFiles.some((f) => f.includes('linked-dir')), false);
  // 站点零写入
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));

  // 第二次同步：无变化不复制
  const sync2 = await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.equal(sync2.synced, 0);
  assert.equal(sync2.removed, 0);
});

test('workspace：增量同步（修改/新增/删除）并保留 node_modules 与工作区生成锁文件', async () => {
  const { root, home, site, policy } = createPreviewSite({ removeFiles: ['package-lock.json'] });
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  const first = await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.ok(first.synced > 0);
  const before = workspace.snapshotSiteTree(root);
  // 工作区内 T5-B 生成的 node_modules 与 package-lock.json 必须保留
  writeFiles(paths.workspaceDir, {
    'node_modules/fake-dep/index.js': 'module.exports = 1;',
    'node_modules/.bin/astro.cmd': '@echo off\n',
    'package-lock.json': '{"name":"generated-in-workspace","lockfileVersion":3}\n',
  });
  // 修改源文件内容与 mtime（同大小也需被检测：mtimeMs 变化）
  const pagePath = path.join(root, 'src/pages/index.astro');
  const original = fs.readFileSync(pagePath, 'utf8');
  const modified = original.replace('site-index-content', 'site-index-change!');
  assert.equal(modified.length, original.length);
  fs.writeFileSync(pagePath, modified);
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(pagePath, future, future);
  // 新增源文件
  writeFiles(root, { 'src/styles/extra.css': 'body { color: red; }\n' });
  // 删除源文件
  fs.rmSync(path.join(root, 'public/pic.svg'));

  const beforeSync = workspace.snapshotSiteTree(root);
  const second = await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.ok(second.synced >= 2, '修改与新增文件应被复制');
  assert.ok(second.removed >= 1, '源端删除的文件应从工作区移除');
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/pages/index.astro'), 'utf8'), modified);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'src/styles/extra.css')), true);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'public/pic.svg')), false);
  // 保留安装产物
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/fake-dep/index.js')), true);
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'package-lock.json'), 'utf8'), '{"name":"generated-in-workspace","lockfileVersion":3}\n');
  // 站点零写入
  workspace.assertSiteUnchanged(beforeSync, workspace.snapshotSiteTree(root));

  // 站点加入 package-lock.json 后同步覆盖生成锁文件；再移除后工作区旧锁文件被清理
  writeFiles(root, { 'package-lock.json': '{"name":"site-lock","lockfileVersion":3}\n' });
  await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'package-lock.json'), 'utf8'), '{"name":"site-lock","lockfileVersion":3}\n');
  fs.rmSync(path.join(root, 'package-lock.json'));
  await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'package-lock.json')), false);

  // 源文件删除后工作区 .sf-tmp-* 临时文件也会被清理
  fs.writeFileSync(path.join(paths.workspaceDir, '.sf-tmp-junk'), 'x');
  await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, '.sf-tmp-junk')), false);
});

test('workspace：草稿叠加（覆盖/新增/下次同步回源）与白名单/UTF-8/NUL 校验', async () => {
  const { root, home, site, policy } = createPreviewSite();
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  const before = workspace.snapshotSiteTree(root);
  const draftIndex = '<!-- sf-contract:1 -->\n<section data-sf-block="home-hero" data-sf-block-type="hero">draft-hero</section>\n';
  const draftNew = '<!-- sf-contract:1 -->\n<section data-sf-block="draft-new" data-sf-block-type="hero">new</section>\n';
  const sync = await workspace.syncWorkspace({
    site, homeDir: home, policy,
    drafts: [
      { rel: 'src/pages/index.astro', content: draftIndex },
      { rel: 'src/pages/draft-new.astro', content: draftNew },
      { rel: 'src/data/site.json', content: '{"title":"Draft Title"}\n' },
    ],
  });
  assert.equal(sync.overlaid, 3);
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/pages/index.astro'), 'utf8'), draftIndex);
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/pages/draft-new.astro'), 'utf8'), draftNew);
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/data/site.json'), 'utf8'), '{"title":"Draft Title"}\n');
  // 站点零写入
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));
  const stateRaw = JSON.parse(fs.readFileSync(paths.workspaceStateFile, 'utf8'));
  assert.deepEqual(stateRaw.overlaid, ['src/data/site.json', 'src/pages/draft-new.astro', 'src/pages/index.astro']);

  // 下一次无草稿同步：覆盖文件回源、草稿新增文件删除
  const resync = await workspace.syncWorkspace({ site, homeDir: home, drafts: [], policy });
  assert.ok(resync.synced >= 1, '上次草稿覆盖的文件应强制回写站点版本');
  assert.ok(resync.removed >= 1, '上次草稿新增的文件应被移除');
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/pages/index.astro'), 'utf8'), fs.readFileSync(path.join(root, 'src/pages/index.astro'), 'utf8'));
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'src/pages/draft-new.astro')), false);
  assert.equal(fs.readFileSync(path.join(paths.workspaceDir, 'src/data/site.json'), 'utf8'), fs.readFileSync(path.join(root, 'src/data/site.json'), 'utf8'));
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));

  // 草稿校验：数量/大小/总量/路径/白名单/编码
  const call = (files) => workspace.validateDraftFiles({ files, policy });
  assert.throws(() => call(Array.from({ length: 31 }, (_v, i) => ({ rel: `src/pages/p${i}.astro`, content: 'x' }))),
    (e) => e.status === 400 && e.code === 'TOO_MANY_DRAFTS');
  assert.throws(() => call([{ rel: 'src/pages/index.astro', content: 'a' }, { rel: 'src/pages/index.astro', content: 'b' }]),
    (e) => e.status === 400 && e.code === 'DUPLICATE_REL');
  for (const bad of [
    { rel: '../escape.astro', content: 'x', code: 'PATH_INVALID', status: 400 },
    { rel: '/abs.astro', content: 'x', code: 'PATH_INVALID', status: 400 },
    { rel: '.env', content: 'x', code: 'PATH_FORBIDDEN', status: 403 },
    { rel: 'secrets.json', content: 'x', code: 'PATH_FORBIDDEN', status: 403 },
    { rel: 'package.json', content: 'x', code: 'PATH_FORBIDDEN', status: 403 },
    { rel: 'dist/index.html', content: 'x', code: 'PATH_FORBIDDEN', status: 403 },
    { rel: 'node_modules/x.css', content: 'x', code: 'PATH_FORBIDDEN', status: 403 },
  ]) {
    assert.throws(() => call([{ rel: bad.rel, content: bad.content }]), (e) => e.status === bad.status && e.code === bad.code, `应拒绝草稿 ${bad.rel}`);
  }
  assert.throws(() => call([{ rel: 'src/pages/x.astro', content: 'x'.repeat(256 * 1024 + 1) }]),
    (e) => e.status === 413 && e.code === 'DRAFT_TOO_LARGE');
  const nineBig = Array.from({ length: 9 }, (_v, i) => ({ rel: `src/pages/big${i}.astro`, content: 'x'.repeat(250 * 1024) }));
  assert.throws(() => call(nineBig), (e) => e.status === 413 && e.code === 'DRAFT_TOTAL_TOO_LARGE');
  assert.throws(() => call([{ rel: 'src/pages/x.astro', content: 'bad\u0000nul' }]), (e) => e.code === 'INVALID_CONTENT');
  assert.throws(() => call([{ rel: 'src/pages/x.astro', content: 'bad\uD800surrogate' }]), (e) => e.code === 'INVALID_CONTENT');
  assert.throws(() => call([{ rel: 'src/pages/x.astro', content: 123 }]), (e) => e.code === 'INVALID_CONTENT');
  assert.throws(() => call([{ rel: 'src/pages/x.astro', content: 'x', extra: 1 }]), (e) => e.code === 'INVALID_FIELD');
  assert.throws(() => call([{ rel: 'src/pages/x.astro' }]), (e) => e.code === 'INVALID_CONTENT');
  assert.equal(call(undefined).length, 0);
  assert.equal(call([]).length, 0);
  const ok = call([{ rel: 'src/pages/x.astro', content: '中文 ✓' }]);
  assert.deepEqual(ok, [{ rel: 'src/pages/x.astro', content: '中文 ✓' }]);
});

test('workspace：源文件数/总大小上限（默认 50000 文件 / 200MB）与可注入阈值', async () => {
  assert.equal(workspace.WORKSPACE_LIMITS.maxSourceFiles, 50000);
  assert.equal(workspace.WORKSPACE_LIMITS.maxSourceBytes, 200 * 1024 * 1024);
  assert.equal(workspace.WORKSPACE_LIMITS.maxDraftFiles, 30);
  assert.equal(workspace.WORKSPACE_LIMITS.maxDraftFileBytes, 256 * 1024);
  assert.equal(workspace.WORKSPACE_LIMITS.maxDraftTotalBytes, 2 * 1024 * 1024);
  const { root, home, site, policy } = createPreviewSite();
  assert.throws(() => workspace.walkSiteSource(root, { site, detection: { type: 'astro', outDir: 'dist' }, limits: { maxSourceFiles: 3 } }),
    (e) => e.status === 413 && e.code === 'WORKSPACE_LIMIT' && e.details.reason === 'TOO_MANY_FILES');
  // 大小上限：超过阈值即拒绝（不盲目复制）
  const smallHome = mkTmp('sf-pv-home-limit-');
  const smallSite = { ...site, id: uid('site') };
  const wsRoot = workspace.previewPaths(smallSite.id, { homeDir: smallHome }).workspaceDir;
  await assert.rejects(
    () => workspace.syncWorkspace({ site: smallSite, homeDir: smallHome, drafts: [], policy, limits: { maxSourceBytes: 20 } }),
    (e) => e.status === 413 && e.code === 'WORKSPACE_LIMIT' && e.details.reason === 'TOO_LARGE',
  );
  assert.equal(fs.existsSync(wsRoot), false, '超限时不应创建工作区/复制文件');
});

test('workspace：cleanWorkspace 默认保留 node_modules/deps.json；removeDependencies 全清；临时文件清理', async () => {
  const { home, site, policy } = createPreviewSite();
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  await workspace.syncWorkspace({ site, homeDir: home, policy, drafts: [{ rel: 'src/pages/index.astro', content: 'draft' }] });
  writeFiles(paths.workspaceDir, {
    'node_modules/fake/index.js': 'x',
    '.sf-tmp-abc': 'tmp',
    'sub/.sf-tmp-def': 'tmp',
  });
  fs.writeFileSync(paths.depsFile, JSON.stringify({ ok: true, depsKey: 'k' }));
  const cleanedTemp = await workspace.cleanupWorkspaceTempFiles(paths.workspaceDir);
  assert.equal(cleanedTemp, 2);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, '.sf-tmp-abc')), false);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/fake/index.js')), true);

  const res = await workspace.cleanWorkspace({ siteId: site.id, homeDir: home });
  assert.equal(res.ok, true);
  assert.equal(res.keptDependencies, true);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'src/pages/index.astro')), false);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/fake/index.js')), true);
  assert.equal(fs.existsSync(paths.depsFile), true);
  assert.equal(fs.existsSync(paths.workspaceStateFile), false);

  const res2 = await workspace.cleanWorkspace({ siteId: site.id, homeDir: home, removeDependencies: true });
  assert.equal(res2.keptDependencies, false);
  assert.equal(fs.existsSync(paths.workspaceDir), false);
  assert.equal(fs.existsSync(paths.depsFile), false);
});

test('workspace：snapshotSiteTree / assertSiteUnchanged 检出增删改', () => {
  const root = mkTmp('sf-pv-snap-site-');
  writeFiles(root, { 'a.txt': 'a', 'src/b.txt': 'b' });
  const before = workspace.snapshotSiteTree(root);
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed');
  const diff1 = workspace.diffSiteSnapshots(before, workspace.snapshotSiteTree(root));
  assert.equal(diff1.unchanged, false);
  assert.deepEqual(diff1.modified, ['a.txt']);
  assert.throws(() => workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root)), (e) => e.code === 'SITE_DIR_MODIFIED');
  fs.writeFileSync(path.join(root, 'new.txt'), 'n');
  const diff2 = workspace.diffSiteSnapshots(before, workspace.snapshotSiteTree(root));
  assert.deepEqual(diff2.added, ['new.txt']);
  fs.rmSync(path.join(root, 'src/b.txt'));
  const diff3 = workspace.diffSiteSnapshots(before, workspace.snapshotSiteTree(root));
  assert.deepEqual(diff3.removed, ['src/b.txt']);
});

test('workspace：预置父目录 junction（workspace/src -> 外部）拒绝同步且外部零写入；清理不跟随链接', async () => {
  const { root, home, site, policy } = createPreviewSite();
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  const outside = mkTmp('sf-pv-parent-out-');
  writeFiles(outside, { 'sentinel.txt': 'keep-me', 'keep/other.txt': 'also-keep' });
  fs.mkdirSync(paths.workspaceDir, { recursive: true });
  assert.equal(makeJunction(outside, path.join(paths.workspaceDir, 'src')), true, '当前平台应支持创建 workspace/src junction');
  const beforeOutside = workspace.snapshotSiteTree(outside);
  const beforeSite = workspace.snapshotSiteTree(root);

  // 1) 顶层父目录 junction：预检拒绝，外部零写入，状态文件不写入
  let err = null;
  try {
    await workspace.syncWorkspace({
      site, homeDir: home, policy,
      drafts: [{ rel: 'src/pages/index.astro', content: '<section data-sf-block="home-hero" data-sf-block-type="hero">draft</section>\n' }],
    });
  } catch (e) { err = e; }
  assert.ok(err, '父目录为 junction 时同步必须拒绝');
  assert.equal(err.status, 403);
  assert.equal(err.code, 'WORKSPACE_UNSAFE');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, '外部目录必须零写入/零删除');
  assert.equal(fs.existsSync(path.join(outside, 'pages')), false, '不得经由 src junction 在外部创建目录/文件');
  assert.equal(fs.existsSync(paths.workspaceStateFile), false, '同步失败前不得写入工作区状态');
  assert.equal(fs.lstatSync(path.join(paths.workspaceDir, 'src')).isSymbolicLink(), true, '不得移除/替换预置链接');
  workspace.assertSiteUnchanged(beforeSite, workspace.snapshotSiteTree(root), '父目录防护失败不得写站点');

  // 2) cleanWorkspace 不跟随链接清理外部数据
  const clean = await workspace.cleanWorkspace({ siteId: site.id, homeDir: home });
  assert.equal(clean.ok, true);
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'cleanWorkspace 不得跟随 junction 删除外部数据');
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'src')), false, '链接本身应被清理');
  assert.equal(fs.existsSync(path.join(outside, 'sentinel.txt')), true, '外部文件必须保留');

  // 3) 嵌套父目录 junction：workspace/src 为真实目录，workspace/src/pages -> 外部
  fs.mkdirSync(path.join(paths.workspaceDir, 'src'), { recursive: true });
  assert.equal(makeJunction(outside, path.join(paths.workspaceDir, 'src', 'pages')), true, '应创建嵌套 junction');
  err = null;
  try {
    await workspace.syncWorkspace({ site, homeDir: home, policy, drafts: [] });
  } catch (e) { err = e; }
  assert.ok(err, '嵌套父目录为 junction 时同步必须拒绝');
  assert.equal(err.status, 403);
  assert.equal(err.code, 'WORKSPACE_UNSAFE');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, '嵌套 junction 不得导致外部写入');
  assert.equal(fs.existsSync(path.join(outside, 'index.astro')), false);
  assert.equal(fs.existsSync(paths.workspaceStateFile), false);
  await workspace.cleanWorkspace({ siteId: site.id, homeDir: home });
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, '清理嵌套 junction 不得删除外部数据');
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'src', 'pages')), false, '嵌套链接应被清理');

  // 4) cleanWorkspaceOutputs 对输出目录 junction 只删链接，不删除外部目录
  fs.mkdirSync(paths.workspaceDir, { recursive: true });
  assert.equal(makeJunction(outside, path.join(paths.workspaceDir, 'dist')), true, '应创建 dist junction');
  const beforeOutsideDist = workspace.snapshotSiteTree(outside);
  await workspace.cleanWorkspaceOutputs(paths.workspaceDir, { site });
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'dist')), false, '输出目录链接应被移除');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutsideDist, 'cleanWorkspaceOutputs 不得跟随链接删除外部数据');
});

test('workspace：workspaceDir/previewDir 根为 junction 时清理入口只 unlink 链接自身、不删除外部 sentinel；prepareDependencies/preflight 拒绝不安装', async () => {
  const { home, site, policy } = createPreviewSite();
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  const outside = mkTmp('sf-pv-rootj-out-');
  writeFiles(outside, {
    'sentinel.txt': 'root-junction-sentinel',
    'dist/sentinel-dist.txt': 'external-dist-sentinel',
    'src/keep.js': 'external-src',
    '.sf-tmp-old': 'external-tmp',
    'package.json': '{"name":"outside-pkg","dependencies":{"astro":"^5"}}\n',
    'node_modules/.bin/astro': '#!/bin/sh\n',
    'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
  });
  const beforeOutside = workspace.snapshotSiteTree(outside);
  fs.mkdirSync(paths.previewDir, { recursive: true });

  // 1) workspaceDir 根 junction → cleanWorkspace 只移除链接，外部 sentinel/文件全部保留
  assert.equal(makeJunction(outside, paths.workspaceDir), true, '应创建 workspace 根 junction');
  let res = await workspace.cleanWorkspace({ siteId: site.id, homeDir: home });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'WORKSPACE_UNSAFE');
  assert.match(String(res.reason), /WORKSPACE_ROOT_SYMLINK/);
  assert.equal(fs.existsSync(paths.workspaceDir), false, '根 junction 链接本身应被移除（只 unlink 链接）');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'cleanWorkspace 不得删除/修改外部目标中的任何文件');

  // 2) cleanWorkspaceOutputs 根 junction → 只 unlink 链接，外部 dist/sentinel 保留
  assert.equal(makeJunction(outside, paths.workspaceDir), true, '应重建 workspace 根 junction');
  const outRes = await workspace.cleanWorkspaceOutputs(paths.workspaceDir, { site });
  assert.equal(outRes.ok, false);
  assert.equal(outRes.code, 'WORKSPACE_UNSAFE');
  assert.deepEqual(outRes.removed, [], '不得报告/执行外部输出目录删除');
  assert.equal(fs.existsSync(paths.workspaceDir), false, '根 junction 链接本身应被移除');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'cleanWorkspaceOutputs 不得删除外部 dist/ 或 sentinel');

  // 3) cleanupWorkspaceTempFiles 根 junction → 只 unlink 链接并抛 WORKSPACE_UNSAFE，外部保留
  assert.equal(makeJunction(outside, paths.workspaceDir), true, '应重建 workspace 根 junction');
  await assert.rejects(
    () => workspace.cleanupWorkspaceTempFiles(paths.workspaceDir),
    (e) => e.code === 'WORKSPACE_UNSAFE' && e.status === 403,
  );
  assert.equal(fs.existsSync(paths.workspaceDir), false, '根 junction 链接本身应被移除');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'cleanupWorkspaceTempFiles 不得清理外部 .sf-tmp 或任何文件');

  // 4) preflight 不把外部目录 realpath 当工作区根；prepareDependencies 只 unlink 根链接、拒绝且不安装
  assert.equal(makeJunction(outside, paths.workspaceDir), true, '应重建 workspace 根 junction');
  const pre = deps.preflightDependencies({ workspaceRoot: paths.workspaceDir, site });
  assert.equal(pre.ok, false);
  assert.equal(pre.code, 'WORKSPACE_UNSAFE');
  assert.equal(pre.reason, 'WORKSPACE_ROOT_SYMLINK');
  assert.equal(pre.fatal, true);
  assert.equal(fs.existsSync(paths.workspaceDir), true, 'preflight 为只读检查，不应删除链接');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'preflight 不得读写外部目标');
  let installCalled = false;
  await assert.rejects(
    () => deps.prepareDependencies({
      site: { ...site, packageManager: 'no-such-pkg-manager-xyz' }, homeDir: home, workspaceRoot: paths.workspaceDir,
      runInstall: async () => { installCalled = true; return { code: 0 }; },
    }),
    (e) => e.code === 'WORKSPACE_UNSAFE' && e.status === 403 && e.details?.reason === 'WORKSPACE_ROOT_SYMLINK',
  );
  assert.equal(installCalled, false, '根 junction 时不得尝试安装依赖');
  assert.equal(fs.existsSync(paths.workspaceDir), false, 'prepareDependencies 应只 unlink 根链接');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'prepareDependencies 不得触碰外部目录');
  assert.equal((await deps.readDepsRecord(site.id, { homeDir: home })), null, '根链接异常时不应把外部目录当工作区写入 deps 记录');

  // 5) previewDir 容器本身为 junction：父链检查拒绝，只 unlink previewDir 链接、外部保留
  fs.rmSync(paths.workspaceDir, { force: true });
  fs.rmSync(paths.previewDir, { recursive: true, force: true });
  assert.equal(makeJunction(outside, paths.previewDir), true, '应创建 previewDir junction');
  const cleanPreview = await workspace.cleanWorkspace({ siteId: site.id, homeDir: home });
  assert.equal(cleanPreview.ok, false);
  assert.equal(cleanPreview.code, 'WORKSPACE_UNSAFE');
  assert.match(String(cleanPreview.reason), /WORKSPACE_PARENT_SYMLINK/);
  assert.equal(fs.existsSync(paths.previewDir), false, 'previewDir junction 链接本身应被移除');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, 'previewDir junction 场景不得删除外部文件');
  // 站点目录零写入
  assert.equal(fs.existsSync(path.join(site.path, 'node_modules')), true);
});

/* ================================================================== */
/* 2. 依赖准备 deps.mjs（T5-B）                                        */
/* ================================================================== */

test('deps.computeDepsKey：确定性、对 package.json/锁文件/包管理器/platform/lockfileVersion 敏感', () => {
  const ws = mkTmp('sf-pv-deps-key-');
  writeFiles(ws, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'package-lock.json': '{"name":"x","lockfileVersion":3,"packages":{}}\n',
  });
  const k0 = deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' });
  assert.match(k0, /^[0-9a-f]{64}$/);
  assert.equal(deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' }), k0);
  assert.notEqual(deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'pnpm', platform: 'win32' }), k0);
  assert.notEqual(deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'linux' }), k0);
  writeFiles(ws, { 'package.json': '{"name":"x","dependencies":{"astro":"^5","vite":"^5"}}\n' });
  const k1 = deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' });
  assert.notEqual(k1, k0);
  writeFiles(ws, { 'package-lock.json': '{"name":"x","lockfileVersion":2,"packages":{}}\n' });
  const k2 = deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' });
  assert.notEqual(k2, k1);
  // 更换锁文件类型
  fs.rmSync(path.join(ws, 'package-lock.json'));
  writeFiles(ws, { 'pnpm-lock.yaml': 'lockfileVersion: 9.0\n' });
  const k3 = deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'pnpm', platform: 'win32' });
  assert.notEqual(k3, k2);
  // 无锁文件也稳定
  fs.rmSync(path.join(ws, 'pnpm-lock.yaml'));
  assert.equal(
    deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' }),
    deps.computeDepsKey({ workspaceRoot: ws, packageManager: 'npm', platform: 'win32' }),
  );
});

test('deps.preflightDependencies：跳过、缺 node_modules、符号链接/悬挂 junction、缺 core 包/.bin、完整依赖', () => {
  const wsNoPkg = mkTmp('sf-pv-pre1-');
  assert.deepEqual(
    { ok: deps.preflightDependencies({ workspaceRoot: wsNoPkg, site: { buildCmd: 'astro build' } }).ok, skipped: deps.preflightDependencies({ workspaceRoot: wsNoPkg }).skipped, reason: deps.preflightDependencies({ workspaceRoot: wsNoPkg }).reason },
    { ok: true, skipped: true, reason: 'NO_PACKAGE_JSON' },
  );
  const wsNoDeps = mkTmp('sf-pv-pre2-');
  writeFiles(wsNoDeps, { 'package.json': '{"name":"x"}\n' });
  const noDeps = deps.preflightDependencies({ workspaceRoot: wsNoDeps, site: { buildCmd: 'node build.mjs' } });
  assert.equal(noDeps.ok, true);
  assert.equal(noDeps.skipped, true);
  assert.equal(noDeps.reason, 'NO_DEPENDENCIES');

  const site = { buildCmd: 'astro build' };
  const ws = mkTmp('sf-pv-pre3-');
  writeFiles(ws, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  const missing = deps.preflightDependencies({ workspaceRoot: ws, site });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'DEPS_UNAVAILABLE');
  assert.equal(missing.reason, 'NODE_MODULES_MISSING');
  assert.notEqual(missing.fatal, true);

  // 真实 node_modules 缺 .bin
  fs.mkdirSync(path.join(ws, 'node_modules'), { recursive: true });
  let pre = deps.preflightDependencies({ workspaceRoot: ws, site });
  assert.equal(pre.ok, false);
  assert.equal(pre.reason, 'BIN_DIR_MISSING');
  // .bin 存在但缺 core 包
  fs.mkdirSync(path.join(ws, 'node_modules/.bin'), { recursive: true });
  pre = deps.preflightDependencies({ workspaceRoot: ws, site });
  assert.equal(pre.reason, 'PACKAGE_MISSING');
  assert.equal(pre.pkg, 'astro');
  // 有 core 包但缺可读 bin
  writeFiles(ws, { 'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n' });
  pre = deps.preflightDependencies({ workspaceRoot: ws, site });
  assert.equal(pre.reason, 'BIN_NOT_READABLE');
  assert.equal(pre.bin, 'astro');
  // 增加可读 bin 后通过
  writeFiles(ws, { 'node_modules/.bin/astro': '#!/bin/sh\necho astro\n', 'node_modules/.bin/astro.cmd': '@echo off\r\n' });
  pre = deps.preflightDependencies({ workspaceRoot: ws, site });
  assert.equal(pre.ok, true, JSON.stringify(pre));
  assert.deepEqual(pre.bins, ['astro']);
  assert.deepEqual(pre.packages, ['astro']);

  // node_modules 为指向站点的 junction/符号链接 → 拒绝并标记 fatal
  const wsLink = mkTmp('sf-pv-pre-link-');
  const outside = mkTmp('sf-pv-pre-out-');
  writeFiles(outside, { 'astro/package.json': '{"name":"astro"}\n', '.bin/astro': 'x' });
  writeFiles(wsLink, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  const linked = makeJunction(outside, path.join(wsLink, 'node_modules'));
  assert.equal(linked, true, '当前平台应支持创建 junction，以真实验证 node_modules 链接拒绝');
  const linkedPre = deps.preflightDependencies({ workspaceRoot: wsLink, site });
  assert.equal(linkedPre.ok, false);
  assert.equal(linkedPre.reason, 'NODE_MODULES_SYMLINK');
  assert.equal(linkedPre.fatal, true);
  // 悬挂 junction/链接（目标不存在）→ 拒绝
  const wsDangling = mkTmp('sf-pv-pre-dangling-');
  writeFiles(wsDangling, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  const danglingTarget = path.join(mkTmp('sf-pv-gone-'), 'not-exists');
  const dangling = makeJunction(danglingTarget, path.join(wsDangling, 'node_modules'));
  assert.equal(dangling, true, '当前平台应支持创建悬挂 junction，以验证悬挂链接拒绝');
  const danglingPre = deps.preflightDependencies({ workspaceRoot: wsDangling, site });
  assert.equal(danglingPre.ok, false);
  assert.equal(danglingPre.reason, 'NODE_MODULES_SYMLINK');
  assert.equal(danglingPre.fatal, true);
  // .bin 中的悬挂链接不可读 → BIN_NOT_READABLE
  const wsBadBin = mkTmp('sf-pv-pre-badbin-');
  writeFiles(wsBadBin, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'node_modules/astro/package.json': '{"name":"astro"}\n',
  });
  fs.mkdirSync(path.join(wsBadBin, 'node_modules/.bin'), { recursive: true });
  const badBinLinked = makeJunction(path.join(mkTmp('sf-pv-gone2-'), 'nope'), path.join(wsBadBin, 'node_modules/.bin/astro'));
  assert.equal(badBinLinked, true, '当前平台应支持创建 .bin 悬挂链接，以验证不可读 bin 拒绝');
  const badBinPre = deps.preflightDependencies({ workspaceRoot: wsBadBin, site });
  assert.equal(badBinPre.ok, false);
  assert.equal(badBinPre.reason, 'BIN_NOT_READABLE');
});

test('deps realpath 预检：核心包目录与 .bin 候选 realpath 必须位于工作区 realpath 内（嵌套/作用域 junction 拒绝、pnpm 工作区内链接允许）', async () => {
  const site = { buildCmd: 'astro build' };
  // 1) node_modules/<pkg> 为指向外部的 junction（嵌套链接）→ fatal DEPS_LINK_OUTSIDE_WORKSPACE
  const ws1 = mkTmp('sf-pv-real1-');
  const outside = mkTmp('sf-pv-realout-');
  writeFiles(outside, { 'astro/package.json': '{"name":"astro","version":"5.0.0"}\n', 'astro/bin.js': 'x\n' });
  writeFiles(ws1, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'node_modules/.bin/astro': '#!/bin/sh\necho astro\n',
  });
  assert.equal(makeJunction(path.join(outside, 'astro'), path.join(ws1, 'node_modules/astro')), true, '应创建嵌套包 junction');
  let pre = deps.preflightDependencies({ workspaceRoot: ws1, site });
  assert.equal(pre.ok, false);
  assert.equal(pre.code, 'DEPS_UNAVAILABLE');
  assert.equal(pre.reason, 'DEPS_LINK_OUTSIDE_WORKSPACE');
  assert.equal(pre.fatal, true);
  assert.equal(pre.pkg, 'astro');
  assert.match(pre.message, /工作区之外|拒绝/);

  // 2) 作用域包目录 junction 指向外部（node_modules/@docusaurus/core）
  const ws2 = mkTmp('sf-pv-real2-');
  const outside2 = mkTmp('sf-pv-realout2-');
  writeFiles(outside2, { 'core/package.json': '{"name":"@docusaurus/core"}\n' });
  writeFiles(ws2, {
    'package.json': '{"name":"x","dependencies":{"@docusaurus/core":"^3"}}\n',
    'node_modules/.bin/docusaurus.cmd': '@echo off\r\n',
  });
  // 确保 @docusaurus 是真实目录
  fs.mkdirSync(path.join(ws2, 'node_modules/@docusaurus'), { recursive: true });
  assert.equal(makeJunction(path.join(outside2, 'core'), path.join(ws2, 'node_modules/@docusaurus/core')), true, '应创建作用域包 junction');
  pre = deps.preflightDependencies({ workspaceRoot: ws2, site: { buildCmd: 'docusaurus build' } });
  assert.equal(pre.ok, false);
  assert.equal(pre.reason, 'DEPS_LINK_OUTSIDE_WORKSPACE');
  assert.equal(pre.fatal, true);
  assert.equal(pre.pkg, '@docusaurus/core');

  // 3) .bin 候选为指向外部的 junction → fatal DEPS_LINK_OUTSIDE_WORKSPACE（不当作普通不可读）
  const ws3 = mkTmp('sf-pv-real3-');
  const outsideBin = mkTmp('sf-pv-realout3-');
  writeFiles(outsideBin, { 'fake.txt': 'outside' });
  writeFiles(ws3, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
  });
  fs.mkdirSync(path.join(ws3, 'node_modules/.bin'), { recursive: true });
  assert.equal(makeJunction(outsideBin, path.join(ws3, 'node_modules/.bin/astro')), true, '应创建 .bin 候选 junction');
  pre = deps.preflightDependencies({ workspaceRoot: ws3, site });
  assert.equal(pre.ok, false);
  assert.equal(pre.reason, 'DEPS_LINK_OUTSIDE_WORKSPACE');
  assert.equal(pre.fatal, true);
  assert.equal(pre.bin, 'astro');

  // 4) 根 node_modules/.bin 链接拒绝保持（BIN_DIR_SYMLINK）
  const ws4 = mkTmp('sf-pv-real4-');
  writeFiles(ws4, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
  });
  assert.equal(makeJunction(outsideBin, path.join(ws4, 'node_modules/.bin')), true, '应创建 .bin 根 junction');
  pre = deps.preflightDependencies({ workspaceRoot: ws4, site });
  assert.equal(pre.ok, false);
  assert.equal(pre.reason, 'BIN_DIR_SYMLINK');
  assert.equal(pre.fatal, true);

  // 5) pnpm 工作区内链接合法：node_modules/astro -> node_modules/.pnpm/.../astro（仍在工作区内）允许
  const ws5 = mkTmp('sf-pv-real5-');
  writeFiles(ws5, {
    'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n',
    'node_modules/.pnpm/astro@5.0.0/node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
    'node_modules/.bin/astro.cmd': '@echo off\r\n',
    'node_modules/.bin/astro': '#!/bin/sh\necho astro\n',
  });
  assert.equal(
    makeJunction(
      path.join(ws5, 'node_modules/.pnpm/astro@5.0.0/node_modules/astro'),
      path.join(ws5, 'node_modules/astro'),
    ),
    true,
    '应创建 pnpm 工作区内链接',
  );
  pre = deps.preflightDependencies({ workspaceRoot: ws5, site });
  assert.equal(pre.ok, true, JSON.stringify(pre));
  assert.deepEqual(pre.packages, ['astro']);
  assert.deepEqual(pre.bins, ['astro']);
});

test('deps.prepareDependencies：嵌套包 junction 指向站点/外部 → DEPS_LINK_OUTSIDE_WORKSPACE，不调用安装并保留工作区', async () => {
  const { root: siteRoot, home, site } = createPreviewSite({ deps: { astro: '^5' } });
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  await workspace.syncWorkspace({ site, homeDir: home, policy: analyzeSite(site).policy, drafts: [] });
  const outside = mkTmp('sf-pv-real-inst-out-');
  writeFiles(outside, { 'astro/package.json': '{"name":"astro","version":"5.0.0"}\n' });
  fs.mkdirSync(path.join(paths.workspaceDir, 'node_modules/.bin'), { recursive: true });
  writeFiles(paths.workspaceDir, { 'node_modules/.bin/astro': '#!/bin/sh\n' });
  assert.equal(makeJunction(outside, path.join(paths.workspaceDir, 'node_modules/astro')), true, '应创建嵌套包 junction');
  const beforeSite = workspace.snapshotSiteTree(siteRoot);
  const beforeOutside = workspace.snapshotSiteTree(outside);
  let called = false;
  await assert.rejects(
    () => deps.prepareDependencies({
      site, homeDir: home, workspaceRoot: paths.workspaceDir,
      runInstall: async () => { called = true; return { code: 0 }; },
    }),
    (e) => e.code === 'DEPS_UNAVAILABLE' && e.details.reason === 'DEPS_LINK_OUTSIDE_WORKSPACE' && /工作区之外/.test(e.message),
  );
  assert.equal(called, false, '嵌套 junction 指向外部时不得尝试安装');
  const record = await deps.readDepsRecord(site.id, { homeDir: home });
  assert.equal(record.ok, false);
  assert.equal(record.reason, 'DEPS_LINK_OUTSIDE_WORKSPACE');
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'package.json')), true, '工作区应保留以便修复后重试');
  assert.equal(fs.lstatSync(path.join(paths.workspaceDir, 'node_modules/astro')).isSymbolicLink(), true, '不得跟随/替换嵌套链接');
  workspace.assertSiteUnchanged(beforeSite, workspace.snapshotSiteTree(siteRoot), '嵌套 junction 失败不得写站点');
  assert.deepEqual(workspace.snapshotSiteTree(outside), beforeOutside, '外部目录不得被写入');
});

test('deps.prepareDependencies：安装/成功后复用/package.json 变化重装/失败记录与重试/取消/链接拒绝不安装', async () => {
  const { root: siteRoot, home, site } = createPreviewSite({ deps: { astro: '^5' } });
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  // 准备初始工作区内容（只含 package.json）
  await workspace.syncWorkspace({ site, homeDir: home, policy: analyzeSite(site).policy, drafts: [] });
  const beforeSite = workspace.snapshotSiteTree(siteRoot);
  let installCalls = [];
  const fakeInstall = async (info) => {
    installCalls.push({ workspaceRoot: info.workspaceRoot, manager: info.manager, command: info.command });
    assert.ok(info.workspaceRoot.endsWith(`${path.sep}preview${path.sep}workspace`), '安装必须在工作区内执行');
    assert.ok(!info.workspaceRoot.startsWith(siteRoot), '安装目录不得位于站点目录内');
    writeFiles(info.workspaceRoot, {
      'node_modules/.bin/astro': '#!/bin/sh\necho astro\n',
      'node_modules/.bin/astro.cmd': '@echo off\r\n',
      'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
      'node_modules/.bin/vite': '#!/bin/sh\necho vite\n',
      'node_modules/.bin/vite.cmd': '@echo off\r\n',
      'node_modules/vite/package.json': '{"name":"vite","version":"5.0.0"}\n',
    });
    return { code: 0 };
  };
  const first = await deps.prepareDependencies({ site, homeDir: home, workspaceRoot: paths.workspaceDir, runInstall: fakeInstall });
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(installCalls.length, 1);
  assert.equal(installCalls[0].manager, 'npm');
  assert.match(installCalls[0].command, /npm/);
  let record = await deps.readDepsRecord(site.id, { homeDir: home });
  assert.equal(record.ok, true);
  assert.equal(record.manager, 'npm');
  assert.equal(record.depsKey, deps.computeDepsKey({ workspaceRoot: paths.workspaceDir, packageManager: 'npm' }));
  assert.ok(record.installedAt);
  // 第二次：depsKey 匹配且预检通过 → 复用，不安装
  const second = await deps.prepareDependencies({ site, homeDir: home, workspaceRoot: paths.workspaceDir, runInstall: fakeInstall });
  assert.equal(second.reused, true);
  assert.equal(installCalls.length, 1);
  // package.json 变化 → depsKey 变化 → 重新安装
  writeFiles(paths.workspaceDir, { 'package.json': '{"name":"preview-fixture","dependencies":{"astro":"^5","vite":"^5"},"description":"changed"}\n' });
  const third = await deps.prepareDependencies({ site, homeDir: home, workspaceRoot: paths.workspaceDir, runInstall: fakeInstall });
  assert.equal(third.reused, false);
  assert.equal(installCalls.length, 2);
  // 站点零写入
  workspace.assertSiteUnchanged(beforeSite, workspace.snapshotSiteTree(siteRoot));

  // 失败：安装抛错 → DEPS_UNAVAILABLE + deps.json ok:false + 工作区保留；重试成功
  const siteFail = { ...site, id: uid('site') };
  const pathsFail = workspace.previewPaths(siteFail.id, { homeDir: home });
  writeFiles(pathsFail.workspaceDir, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  const failInstall = async () => { throw new Error('simulated network failure'); };
  await assert.rejects(
    () => deps.prepareDependencies({ site: siteFail, homeDir: home, workspaceRoot: pathsFail.workspaceDir, runInstall: failInstall }),
    (e) => e instanceof HttpError && e.code === 'DEPS_UNAVAILABLE' && /simulated network failure/.test(e.message) && /页面编辑器不会写入站点/.test(e.message),
  );
  record = await deps.readDepsRecord(siteFail.id, { homeDir: home });
  assert.equal(record.ok, false);
  assert.match(record.error, /simulated network failure/);
  assert.equal(fs.existsSync(path.join(pathsFail.workspaceDir, 'package.json')), true, '安装失败保留工作区');
  // 非抛出式 runner 返回 code=1 也视为失败
  await assert.rejects(
    () => deps.prepareDependencies({ site: siteFail, homeDir: home, workspaceRoot: pathsFail.workspaceDir, runInstall: async () => ({ code: 1 }) }),
    (e) => e.code === 'DEPS_UNAVAILABLE' && e.details.reason === 'INSTALL_FAILED',
  );
  // 安装成功但没产出依赖 → 安装后预检失败 → DEPS_UNAVAILABLE
  await assert.rejects(
    () => deps.prepareDependencies({ site: siteFail, homeDir: home, workspaceRoot: pathsFail.workspaceDir, runInstall: async () => ({ code: 0 }) }),
    (e) => e.code === 'DEPS_UNAVAILABLE' && e.details.reason === 'NODE_MODULES_MISSING',
  );
  record = await deps.readDepsRecord(siteFail.id, { homeDir: home });
  assert.equal(record.ok, false);
  // 重试成功
  const retried = await deps.prepareDependencies({ site: siteFail, homeDir: home, workspaceRoot: pathsFail.workspaceDir, runInstall: fakeInstall });
  assert.equal(retried.ok, true);
  record = await deps.readDepsRecord(siteFail.id, { homeDir: home });
  assert.equal(record.ok, true);

  // 取消：runner 返回 canceled → CANCELED 且 deps.json 失败记录
  const siteCancel = { ...site, id: uid('site') };
  const pathsCancel = workspace.previewPaths(siteCancel.id, { homeDir: home });
  writeFiles(pathsCancel.workspaceDir, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  await assert.rejects(
    () => deps.prepareDependencies({ site: siteCancel, homeDir: home, workspaceRoot: pathsCancel.workspaceDir, runInstall: async () => ({ canceled: true }) }),
    (e) => e.code === 'CANCELED',
  );
  assert.equal((await deps.readDepsRecord(siteCancel.id, { homeDir: home })).ok, false);

  // node_modules 为链接/junction → 致命预检失败，绝不调用安装
  const siteLink = { ...site, id: uid('site') };
  const pathsLink = workspace.previewPaths(siteLink.id, { homeDir: home });
  writeFiles(pathsLink.workspaceDir, { 'package.json': '{"name":"x","dependencies":{"astro":"^5"}}\n' });
  const outside = mkTmp('sf-pv-install-out-');
  writeFiles(outside, { 'astro/package.json': '{"name":"astro"}\n', '.bin/astro': 'x' });
  assert.equal(makeJunction(outside, path.join(pathsLink.workspaceDir, 'node_modules')), true, '当前平台应支持创建 junction');
  let called = false;
  await assert.rejects(
    () => deps.prepareDependencies({ site: siteLink, homeDir: home, workspaceRoot: pathsLink.workspaceDir, runInstall: async () => { called = true; return { code: 0 }; } }),
    (e) => e.code === 'DEPS_UNAVAILABLE' && e.details.reason === 'NODE_MODULES_SYMLINK',
  );
  assert.equal(called, false, '链接/junction 情况下不得尝试安装');
  record = await deps.readDepsRecord(siteLink.id, { homeDir: home });
  assert.equal(record.ok, false);
  assert.equal(record.reason, 'NODE_MODULES_SYMLINK');
});

/* ================================================================== */
/* 3. 注册表 / 产物发布 / 预览路由 registry.mjs                        */
/* ================================================================== */

test('registry：内存注册表保留最近 2 个/按站点隔离/公开视图不泄露目录/URL 编码', () => {
  const reg = registryMod.createPreviewRegistry({ maxPreviews: 2 });
  const siteA = uid('site');
  const siteB = uid('site');
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    const id = crypto.randomBytes(8).toString('hex');
    ids.push(id);
    const { removed } = reg.register({ previewId: id, siteId: siteA, outDir: path.join('/tmp/pv', id), pagePath: i === 1 ? 'about/' : '', files: i + 1, size: 100 + i, createdAt: new Date(1000 + i).toISOString() });
    if (i === 2) assert.deepEqual(removed.map((r) => r.previewId), [ids[0]]);
  }
  assert.equal(reg.size(), 2);
  assert.equal(reg.get(ids[0]), null);
  const list = reg.list(siteA);
  assert.deepEqual(list.map((p) => p.previewId), [ids[2], ids[1]]);
  assert.equal('outDir' in list[0], false, '公开视图不得包含 outDir');
  assert.equal(list[0].previewUrl, `/page-editor-preview/${siteA}/${ids[2]}/`);
  assert.equal(list[1].previewUrl, `/page-editor-preview/${siteA}/${ids[1]}/about/`);
  assert.equal(reg.getForSite(siteB, ids[1]), null);
  assert.equal(reg.getForSite(siteA, ids[1]).previewId, ids[1]);
  assert.equal(reg.list(siteB).length, 0);

  // previewUrlFor 编码 & 危险 pagePath 回落为空
  assert.equal(registryMod.previewUrlFor({ siteId: 's1', previewId: 'abcdabcdabcdabcd', pagePath: 'a b/中文.html' }), '/page-editor-preview/s1/abcdabcdabcdabcd/a%20b/%E4%B8%AD%E6%96%87.html');
  assert.equal(registryMod.previewUrlFor({ siteId: 's1', previewId: 'abcdabcdabcdabcd', pagePath: '../secret' }), '/page-editor-preview/s1/abcdabcdabcdabcd/');
  assert.throws(() => reg.register({ previewId: 'short', siteId: siteA, outDir: '/tmp/x' }), (e) => e.code === 'PREVIEW_ID_INVALID');
  assert.throws(() => reg.register({ previewId: crypto.randomBytes(8).toString('hex'), siteId: '../bad', outDir: '/tmp/x' }), (e) => e.code === 'SITE_ID_INVALID');
  // clearSite / clear
  assert.equal(reg.clearSite(siteA).length, 2);
  assert.equal(reg.size(), 0);
});

test('registry.publishPreviewArtifacts：staging+原子上报、保留最近 2 个并删旧目录、失败/取消不发布且旧预览保留、静态根过滤', async () => {
  const home = mkTmp('sf-pv-reg-home-');
  const siteId = uid('site');
  const paths = workspace.previewPaths(siteId, { homeDir: home });
  const wsRoot = paths.workspaceDir;
  writeFiles(wsRoot, {
    'dist/index.html': '<h1>v1</h1>',
    'dist/css/app.css': 'body{background:url(/img/pic.svg)}',
    'dist/img/pic.svg': '<svg/>',
    'dist/about/index.html': '<h1>about</h1>',
    'dist/404.html': '<h1>custom-404</h1>',
    'dist/evil.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    'dist/feed.xml': '<?xml version="1.0"?><rss/>',
    'dist/.nojekyll': '',
    // 大小写变体的危险目录不得被发布（Windows 大小写不敏感）
    'dist/.GIT/config': 'GIT_DIR_SECRET',
    'dist/Node_Modules/pkg/index.js': 'NODE_MODULES_SECRET',
    // 敏感文件/凭据目录也不得发布
    'dist/secrets.json': 'DIST_SECRETS_SECRET',
    'dist/server.key': 'DIST_KEY_SECRET',
    'dist/.npmrc': 'DIST_NPMRC_SECRET',
    'dist/secrets/note.txt': 'DIST_SECRETS_DIR_SECRET',
    'dist/private/note.txt': 'DIST_PRIVATE_DIR_SECRET',
  });
  // dist 内的符号链接不发布
  const outside = mkTmp('sf-pv-art-out-');
  writeFiles(outside, { 'secret.txt': 'outside' });
  assert.equal(makeJunction(outside, path.join(wsRoot, 'dist/linked')), true, '当前平台应支持创建 dist 内 junction');
  const reg = registryMod.createPreviewRegistry();
  const pub1 = await registryMod.publishPreviewArtifacts({
    siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: path.join(wsRoot, 'dist'), pagePath: '',
  });
  assert.match(pub1.previewId, /^[0-9a-f]{16}$/);
  assert.equal(pub1.previewUrl, `/page-editor-preview/${siteId}/${pub1.previewId}/`);
  assert.equal(pub1.files, 8);
  assert.ok(pub1.size > 0);
  assert.equal(reg.list(siteId).length, 1);
  const dir1 = path.join(paths.previewsDir, pub1.previewId);
  assert.equal(fs.existsSync(path.join(dir1, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(dir1, 'linked')), false);
  assert.equal(fs.existsSync(path.join(dir1, '.GIT')), false, '产物中的 .GIT 变体不得发布');
  assert.equal(fs.existsSync(path.join(dir1, 'Node_Modules')), false, '产物中的 Node_Modules 变体不得发布');
  for (const secretFile of ['secrets.json', 'server.key', '.npmrc', 'secrets', 'private']) {
    assert.equal(fs.existsSync(path.join(dir1, secretFile)), false, `敏感文件/目录不得发布：${secretFile}`);
  }
  assert.equal(fs.readdirSync(paths.previewsDir).some((n) => n.startsWith('.sf-publish-')), false, 'staging 不应残留');

  fs.writeFileSync(path.join(wsRoot, 'dist/index.html'), '<h1>v2</h1>');
  const pub2 = await registryMod.publishPreviewArtifacts({ siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: path.join(wsRoot, 'dist'), pagePath: 'about/' });
  assert.equal(reg.list(siteId).length, 2);
  assert.equal(pub2.pagePath, 'about/');
  assert.match(pub2.previewUrl, /\/about\/$/);
  fs.writeFileSync(path.join(wsRoot, 'dist/index.html'), '<h1>v3</h1>');
  const pub3 = await registryMod.publishPreviewArtifacts({ siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: path.join(wsRoot, 'dist'), pagePath: '' });
  assert.deepEqual(pub3.removedPreviews, [pub1.previewId]);
  assert.equal(reg.list(siteId).length, 2);
  assert.deepEqual(reg.list(siteId).map((p) => p.previewId), [pub3.previewId, pub2.previewId]);
  assert.equal(fs.existsSync(dir1), false, '超过保留数的旧预览目录应被删除');
  assert.equal(fs.existsSync(path.join(paths.previewsDir, pub2.previewId, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(paths.previewsDir, pub3.previewId, 'index.html')), true);

  // 失败：缺少 index.html → ARTIFACT_INVALID；旧预览保留；无 staging 残留
  writeFiles(wsRoot, { 'dist2/css/app.css': 'body{}' });
  await assert.rejects(
    () => registryMod.publishPreviewArtifacts({ siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: path.join(wsRoot, 'dist2'), pagePath: '' }),
    (e) => e.status === 422 && e.code === 'ARTIFACT_INVALID',
  );
  // 失败：产物目录指向工作区外 → 拒绝
  await assert.rejects(
    () => registryMod.publishPreviewArtifacts({ siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: outside, pagePath: '' }),
    (e) => e.status === 403 || e.code === 'ARTIFACT_OUTSIDE_WORKSPACE',
  );
  // 取消：已中止 → CANCELED、不注册、无 staging
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => registryMod.publishPreviewArtifacts({ siteId, homeDir: home, registry: reg, workspaceRoot: wsRoot, sourceOutDir: path.join(wsRoot, 'dist'), pagePath: '', signal: ac.signal }),
    (e) => e.code === 'CANCELED',
  );
  assert.equal(reg.list(siteId).length, 2);
  assert.deepEqual(reg.list(siteId).map((p) => p.previewId), [pub3.previewId, pub2.previewId]);
  assert.equal(fs.readdirSync(paths.previewsDir).some((n) => n.startsWith('.sf-publish-')), false);

  // 静态站点根发布（filterWorkspaceRoot）：排除 package.json/lockfile/.env/node_modules/README.md/敏感文件/隐藏文件
  const siteStatic = uid('site');
  const pathsStatic = workspace.previewPaths(siteStatic, { homeDir: home });
  writeFiles(pathsStatic.workspaceDir, {
    'index.html': '<h1>static root</h1>',
    'css/app.css': 'body{background:url(/pic.svg)}',
    'pic.svg': '<svg/>',
    'about/index.html': '<h1>about</h1>',
    'package.json': '{"name":"static"}',
    'package-lock.json': '{}',
    'README.md': '# readme',
    '.env': 'SECRET=1',
    '.git/config': 'git',
    'node_modules/pkg/index.js': 'nm',
    'secrets.json': '{"token":"x"}',
    'draft-extra.css': '.draft{}',
  });
  const reg2 = registryMod.createPreviewRegistry();
  const pubStatic = await registryMod.publishPreviewArtifacts({
    siteId: siteStatic, homeDir: home, registry: reg2, workspaceRoot: pathsStatic.workspaceDir,
    sourceOutDir: pathsStatic.workspaceDir, filterWorkspaceRoot: true, pagePath: '',
  });
  const artifactDir = path.join(pathsStatic.previewsDir, pubStatic.previewId);
  const artifactFiles = listFilesRecursive(artifactDir);
  assert.ok(artifactFiles.includes('index.html'));
  assert.ok(artifactFiles.includes('css/app.css'));
  assert.ok(artifactFiles.includes('draft-extra.css'));
  for (const excluded of ['package.json', 'package-lock.json', 'README.md', '.env', '.git/config', 'secrets.json', 'node_modules/pkg/index.js']) {
    assert.equal(artifactFiles.includes(excluded), false, `静态根发布不应包含 ${excluded}`);
  }
});

test('registry.handlePreviewRequest：路由匹配/归属校验/目录回落/404 回落/CSP 与根路径改写/路径穿越与敏感拦截', async () => {
  const home = mkTmp('sf-pv-handler-home-');
  const siteId = uid('site');
  const otherSiteId = uid('site');
  const paths = workspace.previewPaths(siteId, { homeDir: home });
  writeFiles(paths.workspaceDir, {
    'dist/index.html': '<!doctype html><html><head><link rel="stylesheet" href="/css/app.css"></head><body><img src="/img/pic.svg" srcset="/img/pic.svg 1x, /img/pic2.svg 2x"></body></html>',
    'dist/css/app.css': 'body{background:url(/img/pic.svg)}',
    'dist/about/index.html': '<h1>about</h1>',
    'dist/404.html': '<h1>custom-404</h1>',
    'dist/evil.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    'dist/.env': 'SECRET=1',
    'dist/secrets.json': '{"token":"x"}',
    'dist/.GIT/config': 'CASE_GIT_SECRET',
    'dist/Node_Modules/pkg/index.js': 'CASE_NM_SECRET',
    'dist/secrets.json': 'CASE_SECRETS_SECRET',
    'dist/server.key': 'CASE_KEY_SECRET',
    'dist/.npmrc': 'CASE_NPMRC_SECRET',
    'dist/secrets/note.txt': 'CASE_SECRETS_DIR_SECRET',
    'dist/private/note.txt': 'CASE_PRIVATE_DIR_SECRET',
  });
  const reg = registryMod.createPreviewRegistry();
  const pub = await registryMod.publishPreviewArtifacts({
    siteId, homeDir: home, registry: reg, workspaceRoot: paths.workspaceDir,
    sourceOutDir: path.join(paths.workspaceDir, 'dist'), pagePath: '',
  });
  const base = `/page-editor-preview/${siteId}/${pub.previewId}`;
  const known = [siteId, otherSiteId];
  const artifactDir = path.join(paths.previewsDir, pub.previewId);
  assert.equal(fs.existsSync(path.join(artifactDir, '.GIT')), false, '构建产物中的 .GIT 变体不得发布');
  assert.equal(fs.existsSync(path.join(artifactDir, 'Node_Modules')), false, '构建产物中的 Node_Modules 变体不得发布');
  // 即使产物目录内人为放入大小写变体危险文件，路由也必须拒绝（不应仅靠发布过滤）
  writeFiles(artifactDir, {
    '.GIT/config': 'CASE_ROUTE_GIT_SECRET',
    'Node_Modules/pkg/index.js': 'CASE_ROUTE_NM_SECRET',
    'secrets.json': 'CASE_ROUTE_SECRETS_SECRET',
    'server.key': 'CASE_ROUTE_KEY_SECRET',
    '.npmrc': 'CASE_ROUTE_NPMRC_SECRET',
    'secrets/note.txt': 'CASE_ROUTE_SECRETS_DIR_SECRET',
    'private/note.txt': 'CASE_ROUTE_PRIVATE_DIR_SECRET',
  });

  // HTML：CSP sandbox + 根路径改写为 /page-editor-preview/<site>/<preview>/…
  const html = await handlePreview(reg, known, `${base}/`);
  assert.equal(html.handled, true);
  assert.equal(html.status, 200);
  assert.equal(html.headers['Content-Security-Policy'], PREVIEW_SANDBOX_CSP);
  assert.equal(html.headers['Cache-Control'], 'no-store');
  assert.equal(html.headers['Cross-Origin-Resource-Policy'], undefined);
  assert.match(html.body, new RegExp(`href="${base}/css/app\\.css"`));
  assert.match(html.body, new RegExp(`src="${base}/img/pic\\.svg"`));
  assert.match(html.body, new RegExp(`srcset="${base}/img/pic\\.svg 1x, ${base}/img/pic2\\.svg 2x"`));
  // 无尾斜杠根路径也可
  const htmlNoSlash = await handlePreview(reg, known, base);
  assert.equal(htmlNoSlash.status, 200);
  // CSS：改写 url() 且不带 CSP
  const css = await handlePreview(reg, known, `${base}/css/app.css`);
  assert.equal(css.status, 200);
  assert.equal(css.headers['Content-Security-Policy'], undefined);
  assert.match(css.body, new RegExp(`url\\(${base}/img/pic\\.svg\\)`));
  // 目录回落 index.html（带/不带尾斜杠）
  for (const urlPath of [`${base}/about/`, `${base}/about`]) {
    const about = await handlePreview(reg, known, urlPath);
    assert.equal(about.status, 200, urlPath);
    assert.equal(about.body, '<h1>about</h1>');
  }
  // 不存在 → 404.html 回落（带 sandbox CSP）
  const missing = await handlePreview(reg, known, `${base}/nope`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body, '<h1>custom-404</h1>');
  assert.equal(missing.headers['Content-Security-Policy'], PREVIEW_SANDBOX_CSP);

  // 安全：敏感文件/伪站点/未知 previewId/路径穿越/跨站点归属
  for (const urlPath of [
    `${base}/.env`,
    `${base}/secrets.json`,
    `${base}/.git/config`,
    `${base}/.GIT/config`,
    `${base}/Node_Modules/pkg/index.js`,
    `${base}/secrets.json::$DATA`,
    `${base}/server.key:$DATA`,
    `${base}/.npmrc::$DATA`,
    `${base}/secrets./note.txt`,
    `${base}/private./note.txt`,
    `${base}/secrets.json.`,
    `${base}/.npmrc.`,
    `${base}/..%2f..%2fpackage.json`,
    `${base}/%2e%2e/%2e%2e/package.json`,
    `${base}/about/..%2f..%2fpackage.json`,
  ]) {
    const res = await handlePreview(reg, known, urlPath);
    assert.ok([403, 404].includes(res.status), `${urlPath} 应被拒绝，实际 ${res.status}`);
    assert.equal(res.body.includes('SECRET'), false);
    assert.equal(res.body.includes('CASE_ROUTE'), false);
    assert.equal(res.body.includes('never-leak'), false);
  }
  const wrongSite = await handlePreview(reg, known, `/page-editor-preview/${otherSiteId}/${pub.previewId}/`);
  assert.equal(wrongSite.status, 404);
  const unknownSite = await handlePreview(reg, [siteId], `/page-editor-preview/${otherSiteId}/${pub.previewId}/`);
  assert.equal(unknownSite.status, 404);
  const fakePreview = await handlePreview(reg, known, `/page-editor-preview/${siteId}/0123456789abcdef/`);
  assert.equal(fakePreview.status, 404);
  const badId = await handlePreview(reg, known, `/page-editor-preview/${siteId}/not-a-valid-id/`);
  assert.equal(badId.status, 404);
  const malformed = await handlePreview(reg, known, `/page-editor-preview/${siteId}`);
  assert.equal(malformed.handled, true);
  assert.equal(malformed.status, 404);
  const notPreview = await handlePreview(reg, known, '/preview/foo/index.html');
  assert.equal(notPreview.handled, false);
});

test('registry.cleanupPreviewDataOnStartup：清理 previews 与 staging/临时文件，保留 workspace/deps.json/workspace-state.json', async () => {
  const home = mkTmp('sf-pv-clean-home-');
  const siteId = uid('site');
  const paths = workspace.previewPaths(siteId, { homeDir: home });
  writeFiles(paths.previewsDir, {
    '0123456789abcdef/index.html': 'old preview',
    '.sf-publish-abc/index.html': 'staging',
  });
  writeFiles(paths.workspaceDir, {
    'package.json': '{"name":"x"}',
    'node_modules/pkg/index.js': 'dep',
    '.sf-tmp-leftover': 'tmp',
    'src/pages/index.astro': 'src',
  });
  writeFiles(paths.previewDir, {
    '.sf-tmp-root': 'tmp',
  });
  fs.writeFileSync(paths.depsFile, '{"ok":true}');
  fs.writeFileSync(paths.workspaceStateFile, '{"files":{}}');
  const report = await registryMod.cleanupPreviewDataOnStartup({ homeDir: home });
  assert.equal(report.cleanedSites >= 1, true);
  assert.equal(report.removedEntries >= 2, true);
  assert.equal(fs.existsSync(path.join(paths.previewsDir, '0123456789abcdef')), false);
  assert.equal(fs.existsSync(path.join(paths.previewsDir, '.sf-publish-abc')), false);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, '.sf-tmp-leftover')), false);
  assert.equal(fs.existsSync(path.join(paths.previewDir, '.sf-tmp-root')), false);
  // 保留工作区与依赖记录
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'package.json')), true);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/pkg/index.js')), true);
  assert.equal(fs.existsSync(paths.depsFile), true);
  assert.equal(fs.existsSync(paths.workspaceStateFile), true);
  // 无数据目录时安全返回
  const emptyHome = mkTmp('sf-pv-clean-empty-');
  const emptyReport = await registryMod.cleanupPreviewDataOnStartup({ homeDir: emptyHome });
  assert.equal(emptyReport.removedEntries, 0);
});

/* ================================================================== */
/* 4. 构建与任务编排 build.mjs                                         */
/* ================================================================== */

test('build.buildWorkspacePreview：隔离工作区构建、清理旧产物、失败码、静态特例与无 index 报错', async () => {
  // —— 正常构建 ——
  const ws1 = mkTmp('sf-pv-build-ws-');
  writeFiles(ws1, {
    'package.json': '{"name":"x","type":"module"}\n',
    'astro.config.mjs': 'export default {};\n',
    'build.mjs': DEFAULT_BUILD_SCRIPT,
    'src/pages/index.astro': 'INDEX_MARK',
    'src/data/site.json': '{"title":"Build Title"}',
    'public/pic.svg': '<svg/>',
    'dist/stale-old.txt': 'stale',
    'dist/index.html': '<h1>stale index</h1>',
  });
  const site1 = { id: uid('site'), name: 'B', path: '/not-used', buildCmd: 'node build.mjs', packageManager: 'npm', outDir: 'dist' };
  const job1 = jobs.createJob({ type: 'preview-build', title: 'build test' });
  const out1 = await previewBuild.buildWorkspacePreview({ site: site1, workspaceRoot: ws1, job: job1 });
  assert.equal(out1.kind, 'build');
  assert.equal(out1.outDir, path.join(ws1, 'dist'));
  assert.equal(out1.fromWorkspaceRoot, false);
  assert.equal(fs.readFileSync(path.join(ws1, 'dist/index.html'), 'utf8').includes('INDEX_MARK'), true);
  assert.equal(fs.existsSync(path.join(ws1, 'dist/stale-old.txt')), false, '构建前应清理工作区旧产物');
  assert.equal(site1.lastBuildAt, undefined, '不得更新站点 lastBuildAt');
  const validated = await previewBuild.validatePreviewArtifacts({ outDir: out1.outDir, workspaceRoot: ws1 });
  assert.equal(validated.hasIndex, true);
  await assert.rejects(() => previewBuild.validatePreviewArtifacts({ outDir: path.join(ws1, 'nope'), workspaceRoot: ws1 }), (e) => e.code === 'ARTIFACT_INVALID');
  await assert.rejects(() => previewBuild.validatePreviewArtifacts({ outDir: ws1, workspaceRoot: ws1 }), (e) => e.code === 'ARTIFACT_INVALID');

  // —— 构建失败：即使写了 index.html 也失败；旧产物已清理 ——
  const ws2 = mkTmp('sf-pv-build-fail-');
  writeFiles(ws2, {
    'package.json': '{"name":"x","type":"module"}\n',
    'astro.config.mjs': 'export default {};\n',
    'build.mjs': "import fs from 'node:fs';\nfs.mkdirSync('dist',{recursive:true});\nfs.writeFileSync('dist/index.html','partial');\nprocess.exit(3);\n",
    'dist/index.html': '<h1>old</h1>',
  });
  const job2 = jobs.createJob({ type: 'preview-build', title: 'fail build' });
  await assert.rejects(
    () => previewBuild.buildWorkspacePreview({ site: site1, workspaceRoot: ws2, job: job2 }),
    (e) => e.code === 'BUILD_FAILED' && /构建失败/.test(e.message),
  );
  assert.equal(fs.existsSync(path.join(ws2, 'dist/index.html')), true, '失败脚本写的 partial 产物存在但不发布');

  // —— 静态站点无构建命令特例 ——
  const wsStatic = mkTmp('sf-pv-build-static-');
  writeFiles(wsStatic, { 'index.html': '<h1>static root</h1>', 'css/app.css': 'body{}', 'package.json': '{"name":"static"}' });
  const staticSite = { id: uid('site'), name: 'S', path: '/not-used', buildCmd: '', outDir: 'dist' };
  const job3 = jobs.createJob({ type: 'preview-build', title: 'static' });
  const outS = await previewBuild.buildWorkspacePreview({ site: staticSite, workspaceRoot: wsStatic, job: job3 });
  assert.equal(outS.kind, 'static');
  assert.equal(outS.outDir, wsStatic);
  assert.equal(outS.fromWorkspaceRoot, true);
  // public/index.html 优先于无 index 的情况
  const wsPublic = mkTmp('sf-pv-build-public-');
  writeFiles(wsPublic, { 'public/index.html': '<h1>public</h1>', 'package.json': '{"name":"static"}' });
  const outP = await previewBuild.buildWorkspacePreview({ site: staticSite, workspaceRoot: wsPublic, job: jobs.createJob({ type: 'preview-build', title: 'p' }) });
  assert.equal(outP.kind, 'static');
  assert.equal(outP.outDir, path.join(wsPublic, 'public'));
  assert.equal(outP.fromWorkspaceRoot, false);
  // 无构建命令且无 index.html → 明确报错
  const wsNoIndex = mkTmp('sf-pv-build-noindex-');
  writeFiles(wsNoIndex, { 'package.json': '{"name":"static"}' });
  await assert.rejects(
    () => previewBuild.buildWorkspacePreview({ site: staticSite, workspaceRoot: wsNoIndex, job: jobs.createJob({ type: 'preview-build', title: 'n' }) }),
    (e) => e.code === 'STATIC_SOURCE_MISSING' && /没有构建命令/.test(e.message),
  );
  // 已取消信号：CONCELED
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => previewBuild.buildWorkspacePreview({ site: site1, workspaceRoot: ws1, job: jobs.createJob({ type: 'preview-build', title: 'c' }), signal: ac.signal }),
    (e) => e.code === 'CANCELED',
  );
});

test('preview job：成功发布（草稿生效）、保留最近 2 个、失败不发布且旧预览保留、jobs 列表过滤、站点零改动', async () => {
  const { root, home, site, policy } = createPreviewSite();
  const reg = registryMod.createPreviewRegistry();
  const before = workspace.snapshotSiteTree(root);
  const lockCheck = () => {};
  const draft = (marker) => '<!-- sf-contract:1 -->\n<section data-sf-block="home-hero" data-sf-block-type="hero">' + marker + '</section>\n';

  async function runPreview(requestId, content, extraFiles = []) {
    const sub = await previewBuild.submitPreviewBuild({
      site, homeDir: home, registry: reg,
      request: { requestId, pageId: 'page:src/pages/index.astro', lockId: 'lock_test', files: [{ rel: 'src/pages/index.astro', content }, ...extraFiles] },
      options: { lockCheck },
    });
    assert.equal(sub.ok, true);
    const detail = await waitJobDone(sub.jobId);
    return { sub, detail };
  }

  const first = await runPreview('req-pv-1', draft('draft-one'));
  assert.equal(first.detail.status, 'success', JSON.stringify(first.detail));
  assert.equal(first.detail.errorCode, '');
  assert.equal(first.detail.origin, 'page-editor');
  assert.equal(first.detail.type, 'preview-build');
  const result = first.detail.result;
  assert.match(result.previewId, /^[0-9a-f]{16}$/);
  assert.equal(result.previewUrl, `/page-editor-preview/${site.id}/${result.previewId}/`);
  assert.equal(result.pagePath, '');
  assert.equal(result.pageId, 'page:src/pages/index.astro');
  assert.ok(result.files >= 6);
  assert.ok(result.size > 0);
  assert.ok(result.builtAt && result.duration >= 0);
  const logText = first.detail.logs.map((l) => l.text).join('\n');
  for (const stage of ['同步工作区', '准备依赖', '生成构建', '校验产物', '发布预览']) {
    assert.ok(logText.includes(stage), `日志应包含阶段：${stage}`);
  }
  assert.ok(logText.includes('[预览]'));
  const artifactIndex = path.join(home, 'page-editor', 'sites', site.id, 'preview', 'previews', result.previewId, 'index.html');
  assert.ok(fs.readFileSync(artifactIndex, 'utf8').includes('draft-one'), '草稿应进入工作区构建产物');
  assert.equal(fs.readFileSync(path.join(root, 'src/pages/index.astro'), 'utf8').includes('site-index-content'), true, '站点源文件未被草稿写入');
  assert.equal(fs.existsSync(path.join(root, 'dist/index.html')), true);
  assert.equal(fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8'), '<h1>official-site-output</h1>');
  // SiteForge 任务列表过滤 preview-build（/api/jobs/:id 的 getJob 仍可取）
  assert.equal(jobs.listJobs(50).some((j) => j.id === first.sub.jobId), false, 'listJobs 应过滤 preview-build');
  assert.ok(jobs.getJob(first.sub.jobId, 0), 'getJob 仍可取');
  assert.ok(jobs.getJobRecord(first.sub.jobId)?.meta, 'getJobRecord 可取 meta');
  // 普通任务仍在列表中
  const normal = jobs.startJob({ type: 'build', title: '普通任务测试' }, async () => ({ ok: true }));
  await tick(20);
  assert.ok(jobs.listJobs(50).some((j) => j.id === normal.id), '普通任务不被过滤');

  // 第二次 / 第三次预览：保留最近 2 个，旧目录被删除
  const second = await runPreview('req-pv-2', draft('draft-two'));
  assert.equal(second.detail.status, 'success', JSON.stringify(second.detail));
  const third = await runPreview('req-pv-3', draft('draft-three'));
  assert.equal(third.detail.status, 'success', JSON.stringify(third.detail));
  const list = reg.list(site.id);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((p) => p.previewId), [third.detail.result.previewId, second.detail.result.previewId]);
  assert.deepEqual(third.detail.result.previewId ? reg.get(first.detail.result.previewId) : null, null);
  assert.equal(fs.existsSync(path.join(home, 'page-editor', 'sites', site.id, 'preview', 'previews', first.detail.result.previewId)), false);
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));

  // 失败构建：不发布，旧预览保留
  const failScript = "import fs from 'node:fs';\nconst page = fs.readFileSync('src/pages/index.astro', 'utf8');\n"
    + "if (page.includes('FAIL_BUILD')) { fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', 'partial'); process.exit(2); }\n"
    + DEFAULT_BUILD_SCRIPT.replace(/^import fs from 'node:fs';\n/, '').replace(/^const page = fs\.readFileSync[^\n]*\n/, '');
  const failSite = createPreviewSite({ buildScript: failScript });
  const failBefore = workspace.snapshotSiteTree(failSite.root);
  const failReg = registryMod.createPreviewRegistry();
  const okSub = await previewBuild.submitPreviewBuild({
    site: failSite.site, homeDir: failSite.home, registry: failReg,
    request: { requestId: 'req-fail-ok', pageId: 'page:src/pages/index.astro', lockId: 'lk', files: [] },
    options: { lockCheck },
  });
  const okDetail = await waitJobDone(okSub.jobId);
  assert.equal(okDetail.status, 'success', JSON.stringify(okDetail));
  const oldPreviewId = okDetail.result.previewId;
  const failSub = await previewBuild.submitPreviewBuild({
    site: failSite.site, homeDir: failSite.home, registry: failReg,
    request: { requestId: 'req-fail-1', pageId: 'page:src/pages/index.astro', lockId: 'lk', files: [{ rel: 'src/pages/index.astro', content: draft('FAIL_BUILD') }] },
    options: { lockCheck },
  });
  const failDetail = await waitJobDone(failSub.jobId);
  assert.equal(failDetail.status, 'error');
  assert.equal(failDetail.errorCode, 'BUILD_FAILED');
  assert.match(failDetail.error, /构建失败/);
  assert.equal(failReg.list(failSite.site.id).length, 1, '失败构建不得发布新预览');
  assert.equal(failReg.list(failSite.site.id)[0].previewId, oldPreviewId);
  assert.equal(fs.existsSync(path.join(failSite.home, 'page-editor', 'sites', failSite.site.id, 'preview', 'previews', oldPreviewId, 'index.html')), true, '旧预览保留');
  assert.equal(fs.existsSync(path.join(failSite.home, 'page-editor', 'sites', failSite.site.id, 'preview', 'workspace', 'package.json')), true, '失败后工作区保留');
  workspace.assertSiteUnchanged(failBefore, workspace.snapshotSiteTree(failSite.root));
});

test('preview job：requestId 幂等/并发 SITE_BUSY/写锁/只读层级/请求校验/错误码', async () => {
  const { root, home, site } = createPreviewSite();
  const beforeSubmit = workspace.snapshotSiteTree(root);
  const reg = registryMod.createPreviewRegistry();
  const lockOk = () => {};
  const lockLost = () => { throw new HttpError(409, '编辑锁已过期或未获取，请先获取写锁', 'LOCK_LOST'); };
  const req = { requestId: 'req-idem-1', pageId: 'page:src/pages/index.astro', lockId: 'lock_1', files: [] };

  // 缺写锁 → 409 LOCK_LOST
  await assert.rejects(() => previewBuild.submitPreviewBuild({ site, homeDir: home, registry: reg, request: req, options: { lockCheck: lockLost } }),
    (e) => e.status === 409 && e.code === 'LOCK_LOST');
  // 请求校验
  for (const [badReq, code, status] of [
    [{ ...req, requestId: '' }, 'INVALID_REQUEST_ID', 400],
    [{ ...req, requestId: 'bad id' }, 'INVALID_REQUEST_ID', 400],
    [{ ...req, pageId: '' }, 'INVALID_PAGE_ID', 400],
    [{ ...req, pageId: 5 }, 'INVALID_PAGE_ID', 400],
    [{ ...req, files: 'x' }, 'INVALID_FILES', 400],
    [{ ...req, lockId: 5 }, 'INVALID_LOCK_REQUEST', 400],
    [{ ...req, extra: 1 }, 'UNKNOWN_FIELD', 400],
    [{ ...req, files: [{ rel: '../x.astro', content: 'x' }] }, 'PATH_INVALID', 400],
    [{ ...req, files: [{ rel: '.env', content: 'x' }] }, 'PATH_FORBIDDEN', 403],
    [{ ...req, files: [{ rel: 'src/pages/x.astro', content: 'x'.repeat(256 * 1024 + 1) }] }, 'DRAFT_TOO_LARGE', 413],
  ]) {
    await assert.rejects(() => previewBuild.submitPreviewBuild({ site, homeDir: home, registry: reg, request: badReq, options: { lockCheck: lockOk } }),
      (e) => e.code === code && e.status === status, `期望 ${code}/${status}`);
  }
  // 只读层级（L3 hexo）→ 403 LEVEL_READ_ONLY
  const hexoRoot = mkTmp('sf-pv-hexo-');
  writeFiles(hexoRoot, { '_config.yml': 'title: x\n', 'package.json': '{"dependencies":{"hexo":"^7"}}\n', 'source/_posts/a.md': '# a\n' });
  const hexoHome = mkTmp('sf-pv-hexo-home-');
  const hexoSite = { id: uid('site'), name: 'hexo', path: hexoRoot, templateId: '', brandFile: '', contentDir: 'source/_posts', mediaDir: 'source/images', outDir: 'public', packageManager: 'npm', buildCmd: '', repo: {} };
  await assert.rejects(() => previewBuild.submitPreviewBuild({ site: hexoSite, homeDir: hexoHome, registry: reg, request: req, options: { lockCheck: lockOk } }),
    (e) => e.status === 403 && e.code === 'LEVEL_READ_ONLY');

  // 正常提交 + 幂等重放（即使锁已失效也返回同一 jobId）
  const first = await previewBuild.submitPreviewBuild({ site, homeDir: home, registry: reg, request: req, options: { lockCheck: lockOk } });
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(first.pagePath, '');
  assert.match(first.jobId, /^job_/);
  const replay = await previewBuild.submitPreviewBuild({ site, homeDir: home, registry: reg, request: req, options: { lockCheck: lockLost } });
  assert.equal(replay.jobId, first.jobId);
  assert.equal(replay.reused, true);
  const detail = await waitJobDone(first.jobId);
  assert.equal(detail.status, 'success');
  const replayAfterDone = await previewBuild.submitPreviewBuild({ site, homeDir: home, registry: reg, request: req, options: { lockCheck: lockLost } });
  assert.equal(replayAfterDone.jobId, first.jobId);
  assert.equal(replayAfterDone.reused, true);
  assert.equal(replayAfterDone.status, 'success');
  assert.equal(replayAfterDone.previewId, detail.result.previewId);
  assert.equal(reg.list(site.id).length, 1, '幂等重放不应重复创建任务/预览');
  workspace.assertSiteUnchanged(beforeSubmit, workspace.snapshotSiteTree(root), '幂等重放/预览任务不得写入站点目录');

  // 并发：任务运行中不同 requestId → 409 SITE_BUSY
  const hangSite = createPreviewSite({ buildScript: "setTimeout(() => {}, 30000);\n", buildCmd: 'node hang.mjs', extraFiles: { 'hang.mjs': "setTimeout(() => {}, 30000);\n" } });
  const hangBefore = workspace.snapshotSiteTree(hangSite.root);
  // 确保使用 hang.mjs 作为 buildCmd：createPreviewSite buildCmd 参数覆盖
  hangSite.site.buildCmd = 'node hang.mjs';
  const hangReg = registryMod.createPreviewRegistry();
  const start = await previewBuild.submitPreviewBuild({
    site: hangSite.site, homeDir: hangSite.home, registry: hangReg,
    request: { requestId: 'req-hang-1', pageId: 'page:src/pages/index.astro', lockId: 'lock_h', files: [] },
    options: { lockCheck: lockOk },
  });
  // 等任务进入构建阶段（runningBySite 已占位）
  await waitFor(() => (jobs.getJob(start.jobId, 0)?.logs || []).some((l) => l.text.includes('生成构建')), 5000);
  await assert.rejects(() => previewBuild.submitPreviewBuild({
    site: hangSite.site, homeDir: hangSite.home, registry: hangReg,
    request: { requestId: 'req-hang-2', pageId: 'page:src/pages/index.astro', lockId: 'lock_h', files: [] },
    options: { lockCheck: lockOk },
  }), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  // 取消：未知 job / 缺锁 / 正常取消
  await assert.rejects(() => previewBuild.cancelPreviewBuild({ site: hangSite.site, jobId: 'job_nope', lockId: 'lock_h', options: { lockCheck: lockOk } }),
    (e) => e.status === 404 && e.code === 'PREVIEW_JOB_NOT_FOUND');
  await assert.rejects(() => previewBuild.cancelPreviewBuild({ site: hangSite.site, jobId: start.jobId, lockId: 'bad', options: { lockCheck: lockLost } }),
    (e) => e.status === 409 && e.code === 'LOCK_LOST');
  const canceled = await previewBuild.cancelPreviewBuild({ site: hangSite.site, jobId: start.jobId, lockId: 'lock_h', options: { lockCheck: lockOk } });
  assert.equal(canceled.ok, true);
  assert.equal(canceled.canceled, true);
  assert.equal(canceled.status, 'canceled');
  const canceledDetail = await waitJobDone(start.jobId);
  assert.equal(canceledDetail.status, 'canceled');
  assert.equal(canceledDetail.errorCode, 'CANCELED');
  assert.equal(hangReg.list(hangSite.site.id).length, 0, '取消不得发布预览');
  assert.equal(await waitFor(() => jobs.isSiteBusy(hangSite.site.id) === false, 5000), true, '取消后任务锁应释放');
  assert.equal(fs.existsSync(path.join(hangSite.home, 'page-editor', 'sites', hangSite.site.id, 'preview', 'workspace', 'src/pages/index.astro')), true, '取消后工作区保留');
  // 取消非预览任务 → 404
  const normal = jobs.startJob({ type: 'build', title: '普通任务', meta: { siteId: site.id } }, async () => ({}));
  await tick(20);
  await assert.rejects(() => previewBuild.cancelPreviewBuild({ site, jobId: normal.id, lockId: 'lock_1', options: { lockCheck: lockOk } }),
    (e) => e.status === 404 && e.code === 'PREVIEW_JOB_NOT_FOUND');
  workspace.assertSiteUnchanged(hangBefore, workspace.snapshotSiteTree(hangSite.root), '预览取消/并发任务不得写入站点目录');
});

test('preview job：依赖失败 DEPS_UNAVAILABLE（保留工作区可重试、站点零改动）与安装成功后重试成功', async () => {
  const { root, home, site, policy } = createPreviewSite({ deps: { astro: '^5' } });
  const reg = registryMod.createPreviewRegistry();
  const before = workspace.snapshotSiteTree(root);
  const lockOk = () => {};
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  let shouldFail = true;
  const calls = [];
  const fakeInstall = async (info) => {
    calls.push(info.workspaceRoot);
    if (shouldFail) throw new Error('fake registry unreachable');
    writeFiles(info.workspaceRoot, {
      'node_modules/.bin/astro': '#!/bin/sh\necho astro\n',
      'node_modules/.bin/astro.cmd': '@echo off\r\n',
      'node_modules/astro/package.json': '{"name":"astro","version":"5.0.0"}\n',
    });
    return { code: 0 };
  };
  const submit = (requestId) => previewBuild.submitPreviewBuild({
    site, homeDir: home, registry: reg,
    request: { requestId, pageId: 'page:src/pages/index.astro', lockId: 'lk', files: [] },
    options: { lockCheck: lockOk, runInstall: fakeInstall },
  });
  const sub1 = await submit('req-deps-1');
  const detail1 = await waitJobDone(sub1.jobId);
  assert.equal(detail1.status, 'error');
  assert.equal(detail1.errorCode, 'DEPS_UNAVAILABLE');
  assert.match(detail1.error, /依赖未准备成功/);
  assert.match(detail1.logs.map((l) => l.text).join('\n'), /DEPS_UNAVAILABLE/);
  let record = await deps.readDepsRecord(site.id, { homeDir: home });
  assert.equal(record.ok, false);
  assert.match(record.error, /fake registry unreachable/);
  assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'package.json')), true, '依赖失败保留工作区');
  assert.equal(reg.list(site.id).length, 0, '依赖失败不得发布预览');
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));

  // 重试（修复后）成功
  shouldFail = false;
  const sub2 = await submit('req-deps-2');
  const detail2 = await waitJobDone(sub2.jobId);
  assert.equal(detail2.status, 'success', JSON.stringify(detail2));
  record = await deps.readDepsRecord(site.id, { homeDir: home });
  assert.equal(record.ok, true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c === paths.workspaceDir), '安装只在工作区内');
  assert.equal(reg.list(site.id).length, 1);
  workspace.assertSiteUnchanged(before, workspace.snapshotSiteTree(root));
  // 站点 node_modules 标记文件仍在（未被预览构建改动）
  assert.equal(fs.readFileSync(path.join(root, 'node_modules/site-marker.txt'), 'utf8'), 'site-node-modules-untouched');
});

test('previewPagePathFor：页面 ID 到预览页路径映射', () => {
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/index.astro'), '');
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/about.astro'), 'about/');
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/posts/index.astro'), 'posts/');
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/404.astro'), '404.html');
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/posts/[...slug].astro'), '');
  assert.equal(previewBuild.previewPagePathFor('page:src/pages/tags/[tag].astro'), '');
  assert.equal(previewBuild.previewPagePathFor('page-type:article'), '');
  assert.equal(previewBuild.previewPagePathFor('layout:src/layouts/Base.astro'), '');
  assert.equal(previewBuild.previewPagePathFor('page:index.html'), 'index.html');
  assert.equal(previewBuild.previewPagePathFor('page:about.html'), 'about.html');
  assert.equal(previewBuild.previewPagePathFor('page:../evil.html'), '');
  assert.equal(previewBuild.previewPagePathFor(''), '');
  assert.equal(previewBuild.previewPagePathFor('garbage'), '');
});

test('deps：默认安装路径（PATH 中的本地假包管理器）只在工作区 cwd 执行，不触碰站点', async () => {
  const { root: siteRoot, home, site } = createPreviewSite({ deps: { astro: '^5' } });
  const paths = workspace.previewPaths(site.id, { homeDir: home });
  await workspace.syncWorkspace({ site, homeDir: home, policy: analyzeSite(site).policy, drafts: [] });
  const beforeSite = workspace.snapshotSiteTree(siteRoot);
  const binDir = mkTmp('sf-pv-fake-bin-');
  const fakeScript = `import fs from 'node:fs';
import path from 'node:path';
const cwd = process.cwd();
fs.writeFileSync(path.join(cwd, 'fake-pm-call.json'), JSON.stringify({ args: process.argv.slice(2), cwd }));
fs.mkdirSync('node_modules/.bin', { recursive: true });
fs.mkdirSync('node_modules/astro', { recursive: true });
fs.writeFileSync('node_modules/.bin/astro', '#!/bin/sh\\necho astro\\n');
fs.writeFileSync('node_modules/.bin/astro.cmd', '@echo off\\r\\n');
fs.writeFileSync('node_modules/astro/package.json', '{"name":"astro","version":"5.0.0"}');
`;
  writeFiles(binDir, {
    'fake-npm.mjs': fakeScript,
    'npm.cmd': '@echo off\r\nnode "%~dp0fake-npm.mjs" %*\r\n',
    'npm': `#!/bin/sh\nexec node "$(dirname "$0")/fake-npm.mjs" "$@"\n`,
  });
  try { fs.chmodSync(path.join(binDir, 'npm'), 0o755); } catch { /* Windows 忽略 */ }
  const originalPath = process.env.PATH || '';
  process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;
  try {
    const res = await deps.prepareDependencies({ site, homeDir: home, workspaceRoot: paths.workspaceDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.reused, false);
    const call = JSON.parse(fs.readFileSync(path.join(paths.workspaceDir, 'fake-pm-call.json'), 'utf8'));
    assert.equal(path.resolve(call.cwd), path.resolve(paths.workspaceDir), '包管理器必须在工作区 cwd 执行');
    assert.ok(call.args.includes('install') || call.args.includes('ci'), `假包管理器参数不符合预期：${JSON.stringify(call)}`);
    assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'node_modules/astro/package.json')), true);
    const record = await deps.readDepsRecord(site.id, { homeDir: home });
    assert.equal(record.ok, true);
    assert.equal(record.manager, 'npm');
    // 站点目录零改动（site package.json/lockfile/node_modules 均未变）
    workspace.assertSiteUnchanged(beforeSite, workspace.snapshotSiteTree(siteRoot));
    // 再次准备：复用，不再调用包管理器
    fs.rmSync(path.join(paths.workspaceDir, 'fake-pm-call.json'));
    const res2 = await deps.prepareDependencies({ site, homeDir: home, workspaceRoot: paths.workspaceDir });
    assert.equal(res2.reused, true);
    assert.equal(fs.existsSync(path.join(paths.workspaceDir, 'fake-pm-call.json')), false, '复用不应再次执行安装');
  } finally {
    process.env.PATH = originalPath;
  }
});

/* ================================================================== */
/* 4. 加固：Service Worker 不把入口别名/编码穿越路径写入静态缓存        */
/* ================================================================== */

function loadSwCacheHarness(fetchImpl) {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  const origin = 'http://127.0.0.1:4517';
  const listeners = {};
  const cacheStore = new Map();
  const calls = { put: [], match: [] };
  const normalizeKey = (key) => {
    const raw = typeof key === 'string' ? key : (key && typeof key.url === 'string' ? key.url : String(key));
    return new URL(raw, origin).href;
  };
  const makeCache = (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const store = cacheStore.get(name);
    return {
      async addAll() {},
      async put(key, response) {
        const k = normalizeKey(key);
        calls.put.push(k);
        store.set(k, response);
      },
      async match(key) {
        const k = normalizeKey(key);
        calls.match.push(k);
        return store.get(k);
      },
    };
  };
  const caches = {
    async open(name) { return makeCache(name); },
    async keys() { return [...cacheStore.keys()]; },
    async delete(name) { return cacheStore.delete(name); },
  };
  const selfObj = {
    location: { origin, href: `${origin}/sw.js` },
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const context = {
    self: selfObj,
    caches,
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      return fetchImpl(url, init);
    },
    Response,
    Request,
    URL,
    AbortController,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'public/sw.js' });
  return {
    origin,
    cacheStore,
    calls,
    async fireFetch(urlPath, init = {}) {
      const absolute = urlPath.startsWith('//') ? `${origin}${urlPath}` : new URL(urlPath, origin).href;
      const request = new Request(absolute, init);
      let responded = null;
      listeners.fetch({
        request,
        respondWith(promise) { responded = Promise.resolve(promise); },
        waitUntil() {},
      });
      return { responded: Boolean(responded), response: responded ? await responded : null };
    },
  };
}

test('public/sw.js：规范化后等价入口的别名与编码穿越路径绝不写入静态缓存（不把含 token 响应当静态缓存）', async () => {
  const TOKEN_HTML = '<!doctype html><meta name="siteforge-token" content="SW_TOKEN_MUST_NOT_BE_CACHED"><h1>entry</h1>';
  const aliases = [
    '/page-editor/..%2findex.html',
    '/js/..%2findex.html',
    '/css/%2e%2e%2findex.html',
    '/%2e%2e%2findex.html',
    '/page-editor/%2e%2e/index.html',
    '/page-editor/..%5cindex.html',
    '/INDEX.HTML',
    '/./index.html',
    '/js/../index.html',
    '/%2findex.html',
    '//index.html',
    '/page-editor//index.html',
    '/page-editor/./index.html',
  ];
  for (const alias of aliases) {
    const h = loadSwCacheHarness(async () => new Response(TOKEN_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }));
    const res = await h.fireFetch(alias);
    // 允许作为导航走 network-first 返回网络响应（含 token），但绝不能写缓存/静态缓存回退
    if (res.responded) {
      assert.equal(res.response.status, 200);
      assert.ok((await res.response.clone().text()).includes('SW_TOKEN_MUST_NOT_BE_CACHED'));
    }
    assert.equal(h.calls.put.length, 0, `${alias} 不得触发 cache.put`);
    for (const [, store] of h.cacheStore) {
      for (const [key, response] of store) {
        assert.equal(key.includes(alias), false, `${alias} 不得进入缓存键`);
        assert.equal((await response.clone().text()).includes('SW_TOKEN_MUST_NOT_BE_CACHED'), false, `${alias} 的含 token 响应不得进入缓存`);
      }
    }
  }

  // 正常静态路径仍可 network-first 缓存（缓存键干净、内容不含 token）
  const hSafe = loadSwCacheHarness(async (url) => {
    if (new URL(url).pathname === '/js/app.js') {
      return new Response('console.log("safe-static")', { status: 200, headers: { 'Content-Type': 'text/javascript' } });
    }
    if (new URL(url).pathname === '/page-editor/manifest.webmanifest') {
      return new Response('{"name":"SiteForge 页面编辑器"}', { status: 200, headers: { 'Content-Type': 'application/manifest+json' } });
    }
    return new Response('not found', { status: 404 });
  });
  const safe = await hSafe.fireFetch('/js/app.js');
  assert.equal(safe.responded, true);
  assert.equal(safe.response.status, 200);
  assert.equal(hSafe.calls.put.length, 1);
  assert.equal(hSafe.calls.put[0], `${hSafe.origin}/js/app.js`);
  const manifest = await hSafe.fireFetch('/page-editor/manifest.webmanifest');
  assert.equal(manifest.responded, true);
  assert.equal(hSafe.calls.put[1], `${hSafe.origin}/page-editor/manifest.webmanifest`);
  for (const [, store] of hSafe.cacheStore) {
    for (const [key, response] of store) {
      assert.equal(key.includes('SW_TOKEN_MUST_NOT_BE_CACHED'), false);
      assert.equal((await response.clone().text()).includes('SW_TOKEN_MUST_NOT_BE_CACHED'), false);
    }
  }

  // 含穿越编码/重复斜杠的静态前缀路径不拦截、不缓存
  const hUnsafe = loadSwCacheHarness(async () => new Response('console.log("alias")', { status: 200 }));
  for (const unsafeStatic of ['/js/%2e%2e/app.js', '/js/../app.js', '/js//app.js', '/page-editor//offline.js']) {
    const res = await hUnsafe.fireFetch(unsafeStatic);
    if (res.responded) assert.equal(res.response.status, 200);
    assert.equal(hUnsafe.calls.put.length, 0, `${unsafeStatic} 不得写入缓存`);
  }
});
