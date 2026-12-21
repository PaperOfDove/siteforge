import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import * as previewPolicy from '../src/page-editor/preview-policy.mjs';
import * as contract from '../src/page-editor/contract.mjs';
import * as managed from '../src/page-editor/managed-css.mjs';
import * as policyMod from '../src/page-editor/policy.mjs';
import * as tx from '../src/page-editor/tx.mjs';
import * as files from '../src/page-editor/files.mjs';
import * as snapshots from '../src/page-editor/snapshots.mjs';
import * as locks from '../src/page-editor/locks.mjs';
import * as jobs from '../src/jobs.mjs';
import * as buildMod from '../src/build.mjs';
import * as watcher from '../src/page-editor/watcher.mjs';
import * as events from '../src/page-editor/events.mjs';
import { atomicWriteFile, sha256OfFile, isPathInsideReal, HttpError, sha256 } from '../src/util.mjs';

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const uid = (prefix = 'site') => `${prefix}_${crypto.randomBytes(4).toString('hex')}`;

function mkTmp(t, prefix = 'sf-pe-core-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* Windows 句柄未释放时重试 */ }
    }
  });
  return dir;
}

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

const L1_GLOBAL_CSS = `:root {
  --bg: #f7f3ec;
  --paper: #fffdf8;
  --ink: #1f1a17;
  --muted: #6b6158;
  --faint: #a79c90;
  --line: #e5ddd2;
  --line-strong: #c9bfb2;
  --accent: #b45309;
  --accent-soft: rgba(180, 83, 9, 0.12);
  --shadow: 0 18px 40px -28px rgba(0, 0, 0, 0.35);
  --serif: 'Noto Serif SC', Georgia, serif;
  --sans: system-ui, sans-serif;
  --mono: ui-monospace, monospace;
}
html[data-theme='dark'] {
  --bg: #161310;
  --ink: #f5efe7;
  --accent: #f59e0b;
}
body { margin: 0; font-family: var(--sans); }
`;

const L1_SF_CUSTOM = `${managed.SF_BASE_START}
${managed.SF_BASE_RULE}
${managed.SF_BASE_END}

${managed.SF_BLOCKS_START}
${managed.SF_BLOCKS_END}

${managed.SF_THEME_START}
${managed.SF_THEME_END}
`;

const L1_BASE = `---
import site from '../data/site.json';
import '../styles/global.css';
import '../styles/sf-custom.css';
---
<!-- sf-contract:1 -->
<html lang="zh-CN">
<head><meta charset="utf-8"><title>{site.title}</title></head>
<body>
  <header class="site-header" data-sf-block="layout-site-header" data-sf-block-type="site-header" data-sf-required>
    <a class="brand" href="/">{site.brand}</a>
    <nav class="site-nav" data-sf-block="layout-site-nav" data-sf-block-type="site-nav" data-sf-required>
      {site.nav.map((item) => <a href={item.href}>{item.label}</a>)}
    </nav>
  </header>
  <main class="site-main" data-sf-block="layout-main" data-sf-block-type="main" data-sf-required>
    <slot />
  </main>
  <footer class="site-footer" data-sf-block="layout-site-footer" data-sf-block-type="site-footer" data-sf-required>
    <span data-sf-bind="footer">{site.footer}</span>
  </footer>
</body>
</html>
`;

const L1_INDEX = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <p class="hero-eyebrow" data-sf-bind="author">{site.author}</p>
    <h1 data-sf-bind="title">{site.title}</h1>
    <p data-sf-field="hero-note">你好，世界</p>
  </section>
  {tags.length > 0 && (
    <div class="tag-cloud" data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>
      {tags.map((t) => <a href={\`/tags/\${t}\`}>{t}</a>)}
    </div>
  )}
  <section class="section-head" data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable>
    <h2>最新文章</h2>
    <a data-sf-field="section-head-more">全部文章 →</a>
  </section>
  {latest.length === 0 ? (
    <p>暂无文章</p>
  ) : (
    <div class="post-list" data-sf-block="home-post-list" data-sf-block-type="post-list" data-sf-required>
      {latest.map((p) => <article>{p.title}</article>)}
    </div>
  )}
</Base>
`;

const L1_POSTS_INDEX = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="page-head" data-sf-block="posts-page-head" data-sf-block-type="page-head" data-sf-replaceable>
    <h1 data-sf-field="posts-title">文章</h1>
  </section>
  {posts.length === 0 ? (
    <p>暂无文章</p>
  ) : (
    <div class="post-list" data-sf-block="posts-post-list" data-sf-block-type="post-list" data-sf-required>
      {posts.map((p) => <article>{p.title}</article>)}
    </div>
  )}
</Base>
`;

const L1_ARTICLE = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <article>
    <header data-sf-block="article-head" data-sf-block-type="article-head" data-sf-required>
      <h1 data-sf-bind="title">{site.title}</h1>
    </header>
    <div data-sf-block="article-prose" data-sf-block-type="prose" data-sf-required>
      <Content />
    </div>
    <footer data-sf-block="article-foot" data-sf-block-type="article-foot">
      <a href="/">返回</a>
    </footer>
  </article>
</Base>
`;

const L1_TAGS = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="page-head" data-sf-block="tags-page-head" data-sf-block-type="page-head" data-sf-replaceable>
    <h1>{tag}</h1>
  </section>
  <div class="post-list" data-sf-block="tags-post-list" data-sf-block-type="post-list" data-sf-required>
    {posts.map((p) => <article>{p.title}</article>)}
  </div>
</Base>
`;

const L1_ABOUT = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="about-card" data-sf-block="about-card" data-sf-block-type="about-card" data-sf-replaceable>
    <h1 data-sf-field="about-title">关于</h1>
    <p data-sf-bind="description">{site.description}</p>
  </section>
</Base>
`;

const L1_404 = `---
import site from '../data/site.json';
import Base from '../layouts/Base.astro';
---
<!-- sf-contract:1 -->
<Base>
  <section class="hero" data-sf-block="notfound-hero" data-sf-block-type="hero" data-sf-replaceable>
    <p data-sf-field="notfound-eyebrow">404</p>
    <h1 data-sf-field="notfound-title">未找到页面</h1>
  </section>
</Base>
`;

function l1Files() {
  return {
    'package.json': `${JSON.stringify({
      name: 'fixture-l1', type: 'module', private: true,
      scripts: { build: 'astro build' },
      dependencies: { astro: '^5.0.0' },
    }, null, 2)}\n`,
    'astro.config.mjs': 'export default {};\n',
    '.gitignore': 'node_modules/\ndist/\n',
    'src/layouts/Base.astro': L1_BASE,
    'src/pages/index.astro': L1_INDEX,
    'src/pages/posts/index.astro': L1_POSTS_INDEX,
    'src/pages/posts/[...slug].astro': L1_ARTICLE,
    'src/pages/tags/[...tag].astro': L1_TAGS,
    'src/pages/about.astro': L1_ABOUT,
    'src/pages/404.astro': L1_404,
    'src/styles/global.css': L1_GLOBAL_CSS,
    'src/styles/sf-custom.css': L1_SF_CUSTOM,
    'src/data/site.json': `${JSON.stringify({
      title: '测试站点',
      description: '站点描述',
      author: '作者',
      brand: '纸间',
      url: 'https://example.com',
      nav: [{ href: '/', label: '首页' }],
      footer: '© 测试',
      github: '',
      email: '',
      about: ['段落一'],
      extraUnknown: { keep: true },
    }, null, 2)}\n`,
    'src/content/posts/welcome.md': '---\ntitle: Hello\ndraft: true\n---\n\n正文\n',
    'public/img/cover.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '.env': 'SECRET_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123\n',
  };
}

function makeSite(t, files, overrides = {}) {
  const root = mkTmp(t, 'sf-pe-site-');
  writeFiles(root, files);
  const home = mkTmp(t, 'sf-pe-home-');
  const site = {
    id: overrides.id || uid(),
    name: overrides.name || '测试站点',
    path: root,
    templateId: overrides.templateId === undefined ? 'astro-journal' : overrides.templateId,
    brandFile: overrides.brandFile === undefined ? 'src/data/site.json' : overrides.brandFile,
    outDir: overrides.outDir || 'dist',
    ...overrides,
  };
  return { root, home, site };
}

/* ================================================================== */
/* 1. preview-policy 等价抽取                                          */
/* ================================================================== */

test('preview-policy：CSP 常量与 needsSandbox 类型判定', () => {
  assert.equal(previewPolicy.PREVIEW_SANDBOX_CSP, 'sandbox allow-scripts allow-forms allow-popups allow-modals');
  assert.equal(previewPolicy.ASSET_SANDBOX_CSP, 'sandbox');
  assert.match(previewPolicy.CANVAS_SHELL_CSP, /^default-src 'none';/);
  assert.match(previewPolicy.CANVAS_SHELL_CSP, /script-src|connect-src 'none'/);
  for (const type of ['text/html', 'text/html; charset=utf-8', 'application/xhtml+xml', 'image/svg+xml', 'application/xml', 'text/xml']) {
    assert.equal(previewPolicy.needsSandbox(type), true, `${type} 需要 sandbox`);
  }
  for (const type of ['text/css', 'application/javascript', 'image/png', 'application/json', '', null, undefined]) {
    assert.equal(previewPolicy.needsSandbox(type), false, `${type} 不需要 sandbox`);
  }
});

test('preview-policy：isBlockedRelPath 拦截敏感文件与危险目录', () => {
  const blocked = [
    '.git/config', '/a/.git/config', 'node_modules/pkg/index.js', awaitish('src/.ssh/id_rsa'),
    '.env', 'sub/.env.local', 'secrets.json', 'deploy.pem', 'private/notes.txt', 'secrets/a.txt',
    'id_rsa', 'my_id_rsa.old', 'credentials.json', '.npmrc',
    // 大小写不敏感目录段变体（Windows 文件系统大小写不敏感，必须同样拒绝）
    '.GIT/config', '/a/.Git/config', 'Node_Modules/pkg/index.js', 'src/Node_Modules/pkg/x.js',
    '.SiteForge/x', '.SSH/id_rsa', 'a/.Aws/credentials', '.git./config', 'node_modules./pkg/index.js',
    'src\\Node_Modules\\pkg\\index.js',
    // Windows ADS（冒号段）与敏感文件/凭据目录的尾随点/大小写变体
    'secrets.json::$DATA', 'secrets.json:$DATA', 'server.key:$DATA', '.npmrc::$DATA',
    'credentials.json::$DATA', 'a/b:c', 'secrets./x', 'private./x', 'Secrets./x', 'PRIVATE./x',
    '.npmrc.', 'secrets.json.', 'server.key.', 'SECRETS.JSON.', 'credentials.json.',
    // 站点根元文件（无 public/static 目录回落站点根时不得经预览/素材读取）：大小写/尾随点空格/ADS 变体
    'package.json', 'PACKAGE.JSON', 'sub/package.json', 'package.json.', 'package.json ',
    'package.json::$DATA', 'package.json:$DATA', 'Package.Json.',
    'package-lock.json', 'PACKAGE-LOCK.JSON', 'sub/package-lock.json', 'package-lock.json.', 'package-lock.json::$DATA',
    'npm-shrinkwrap.json', 'NPM-SHRINKWRAP.JSON', 'sub/npm-shrinkwrap.json.',
    'pnpm-lock.yaml', 'PNPM-LOCK.YAML', 'sub/pnpm-lock.yaml ',
    'yarn.lock', 'YARN.LOCK', 'sub/yarn.lock.', 'yarn.lock::$DATA',
    'bun.lock', 'BUN.LOCK', 'bun.lockb', 'BUN.LOCKB', 'sub/bun.lockb.',
  ];
  for (const rel of blocked) assert.equal(previewPolicy.isBlockedRelPath(rel), true, `应拦截 ${rel}`);
  for (const rel of ['index.html', '/assets/app.css', 'posts/hello/index.html', 'img/cover.svg', 'a/b/c.js', '', 'src/NodeModuleDocs/x.js', 'assets/node_modules_backup/a.txt', 'src/git/config.json',
    'site.json', 'src/data/site.json', 'data/site.json', 'manifest.webmanifest', 'package-info.json', 'data/config.json',
    'assets/app.js', 'about.html', 'style.css', 'images/cover.png']) {
    assert.equal(previewPolicy.isBlockedRelPath(rel), false, `不应拦截 ${rel}`);
  }
  for (const name of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']) {
    assert.equal(previewPolicy.BLOCKED_META_FILE_NAMES.has(name), true, `元文件名单应包含 ${name}`);
  }
  // 反斜杠按路径分隔处理
  assert.equal(previewPolicy.isBlockedRelPath('foo\\.git\\config'), true);
});

function awaitish(v) { return v; }

test('preview-policy：rewritePreviewHtml 等价改写根路径（不碰协议相对地址）', () => {
  const html = [
    '<link href="/css/app.css">',
    "<script src='/js/app.js'></script>",
    '<a href="/about/">关于</a>',
    '<form action="/search"></form>',
    '<video poster="/cover.png"></video>',
    '<a href="//cdn.example.com/x.js">外链</a>',
    '<img src="https://example.com/a.png">',
    '<img srcset="/a.png 1x, /b.png 2x" src="/a.png">',
    '<a href=/unquoted>u</a>',
  ].join('\n');
  const out = previewPolicy.rewritePreviewHtml(html, 'site_1');
  assert.match(out, /href="\/preview\/site_1\/css\/app\.css"/);
  assert.match(out, /src='\/preview\/site_1\/js\/app\.js'/);
  assert.match(out, /href="\/preview\/site_1\/about\/"/);
  assert.match(out, /action="\/preview\/site_1\/search"/);
  assert.match(out, /poster="\/preview\/site_1\/cover\.png"/);
  assert.match(out, /href="\/\/cdn\.example\.com\/x\.js"/);
  assert.match(out, /src="https:\/\/example\.com\/a\.png"/);
  assert.match(out, /srcset="\/preview\/site_1\/a\.png 1x, \/preview\/site_1\/b\.png 2x"/);
  assert.match(out, /href=\/unquoted/);
});

test('preview-policy：rewritePreviewCss 只改写根路径 url()', () => {
  const css = [
    'body{background:url(/img/bg.png)}',
    "a{background:url('/img/a.png')}",
    'b{background:url("/img/b.png")}',
    'c{background:url(//cdn.example.com/x.png)}',
    'd{background:url(https://example.com/y.png)}',
    'e{background:url(relative.png)}',
    'f{src:url( /fonts/a.woff2 )}',
  ].join('\n');
  const out = previewPolicy.rewritePreviewCss(css, 'site_x');
  assert.match(out, /url\(\/preview\/site_x\/img\/bg\.png\)/);
  assert.match(out, /url\('\/preview\/site_x\/img\/a\.png'\)/);
  assert.match(out, /url\("\/preview\/site_x\/img\/b\.png"\)/);
  assert.match(out, /url\(\/\/cdn\.example\.com\/x\.png\)/);
  assert.match(out, /url\(https:\/\/example\.com\/y\.png\)/);
  assert.match(out, /url\(relative\.png\)/);
  assert.match(out, /url\(\/preview\/site_x\/fonts\/a\.woff2 \)/);
});

/* ================================================================== */
/* 2. util 增强                                                         */
/* ================================================================== */

test('util.atomicWriteFile：注入 rename 失败两次后重试成功且清理临时文件', async (t) => {
  const dir = mkTmp(t);
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'old');
  let attempts = 0;
  const renameImpl = async (from, to) => {
    attempts += 1;
    if (attempts <= 2) {
      const err = new Error('busy');
      err.code = attempts === 1 ? 'EPERM' : 'EBUSY';
      throw err;
    }
    await fs.promises.rename(from, to);
  };
  await atomicWriteFile(file, 'new-content', 0o600, { retries: 3, tmpPrefix: '.sf-tmp-', renameImpl });
  assert.equal(attempts, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new-content');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.sf-tmp-')), []);
});

test('util.atomicWriteFile：重试耗尽抛错且保留原文件、清理临时文件；默认行为不变', async (t) => {
  const dir = mkTmp(t);
  const file = path.join(dir, 'b.txt');
  fs.writeFileSync(file, 'original');
  const renameImpl = async () => {
    const err = new Error('locked');
    err.code = 'EPERM';
    throw err;
  };
  await assert.rejects(() => atomicWriteFile(file, 'nope', 0o600, { retries: 2, tmpPrefix: '.sf-tmp-', renameImpl }));
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.sf-tmp-')), []);

  // 非重试错误立即抛出
  let calls = 0;
  await assert.rejects(() => atomicWriteFile(file, 'x', 0o600, {
    retries: 3,
    renameImpl: async () => { calls += 1; const e = new Error('disk'); e.code = 'ENOSPC'; throw e; },
  }));
  assert.equal(calls, 1);

  // 默认调用：写入成功
  const plain = path.join(dir, 'plain.txt');
  await atomicWriteFile(plain, 'hello');
  assert.equal(fs.readFileSync(plain, 'utf8'), 'hello');
});

test('util.atomicWriteFile：preserveMode 保留既有权限位（类 Unix）', async (t) => {
  if (process.platform === 'win32') return;
  const dir = mkTmp(t);
  const file = path.join(dir, 'mode.txt');
  fs.writeFileSync(file, 'x');
  fs.chmodSync(file, 0o640);
  await atomicWriteFile(file, 'y', 0o600, { preserveMode: true });
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  await atomicWriteFile(file, 'z', 0o600);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('util：sha256OfFile 与 isPathInsideReal', async (t) => {
  const dir = mkTmp(t);
  const file = path.join(dir, 'h.txt');
  fs.writeFileSync(file, 'abc');
  assert.equal(await sha256OfFile(file), sha256('abc'));
  assert.equal(isPathInsideReal(path.join(dir, 'a', 'b.txt'), dir), true);
  assert.equal(isPathInsideReal(dir, dir), true);
  assert.equal(isPathInsideReal(path.join(dir, '..', 'evil.txt'), dir), false);
  assert.equal(isPathInsideReal('C:\\Work\\Site\\a.txt', 'c:\\work\\site', 'win32'), true);
  assert.equal(isPathInsideReal('C:\\Work\\Site2\\a.txt', 'c:\\work\\site', 'win32'), false);
  assert.equal(isPathInsideReal('/site/a.txt', '/site', 'linux'), true);
  assert.equal(isPathInsideReal('/site/a.txt', '/site2', 'linux'), false);
});

/* ================================================================== */
/* 3. contract.mjs                                                     */
/* ================================================================== */

test('contract：文件标记 / frontmatter / siteImport 检测（别名、其他来源、缺失）', () => {
  const fm = contract.findFrontmatterSpan('---\ntitle: x\n---\n<body/>');
  assert.equal(fm.start, 0);
  assert.ok(fm.end > 10);
  assert.match(fm.raw, /^---\ntitle: x\n---\n$/);
  assert.equal(contract.findFrontmatterSpan('<div>no fm</div>'), null);
  const unclosed = contract.findFrontmatterSpan('---\ntitle: x\n');
  assert.equal(unclosed.unterminated, true);

  const base = 'src/pages/index.astro';
  assert.equal(contract.detectSiteImport(base, `---\nimport site from '../data/site.json';\n---\n<div/>`, 'src/data/site.json'), true);
  assert.equal(contract.detectSiteImport(base, `---\nimport s from '../data/site.json';\n---\n<div/>`, 'src/data/site.json'), false);
  const aliasInfo = contract.analyzeSiteImport(base, `---\nimport s from '../data/site.json';\n---\n<div/>`, 'src/data/site.json');
  assert.equal(aliasInfo.reason, 'alias');
  assert.equal(contract.detectSiteImport(base, `---\nimport site from './other.json';\n---\n<div/>`, 'src/data/site.json'), false);
  assert.equal(contract.analyzeSiteImport(base, `---\nimport site from './other.json';\n---\n<div/>`, 'src/data/site.json').reason, 'other-source');
  assert.equal(contract.detectSiteImport(base, `---\nconst x = 1;\n---\n<div/>`, 'src/data/site.json'), false);
  assert.equal(contract.detectSiteImport(base, '<div/>', 'src/data/site.json'), false);
  // 布局目录相对路径 ../data/site.json
  assert.equal(contract.detectSiteImport('src/layouts/Base.astro', `---\nimport site from '../data/site.json';\n---\n`, 'src/data/site.json'), true);
  // 非 .astro 不检测
  assert.equal(contract.detectSiteImport('src/pages/index.html', `---\nimport site from '../data/site.json';\n---\n`, 'src/data/site.json'), false);
});

test('contract：解析区块属性（含 > 的属性值、表达式内区块、script/style 原样跳过）', () => {
  // 属性值里出现 >
  const src = `<!-- sf-contract:1 -->
<section data-sf-block="x-hero" data-sf-block-type="hero" data-sf-replaceable title="a > b">
  <h1 data-sf-field="title">标题</h1>
</section>
<script>const a = '<div data-sf-block="ghost" data-sf-block-type="hero">';</script>
<style>.x::after{content:"<span data-sf-block=\\"ghost2\\">"}</style>
`;
  const parsed = contract.parseContractSource('src/pages/x.astro', src);
  assert.equal(parsed.contract, 'sf-contract@1');
  assert.equal(parsed.hasMarker, true);
  assert.deepEqual(parsed.blocks.map((b) => b.blockId), ['x-hero']);
  assert.equal(parsed.blocks[0].fields[0].key, 'title');
  assert.equal(parsed.blocks[0].fields[0].editable, true);
  assert.equal(parsed.blocks[0].fields[0].text, '标题');
});

test('contract：L1 模板解析——受保护原因、可替换判定、操作矩阵、嵌套与表达式内区块', () => {
  const layout = contract.parseContractSource('src/layouts/Base.astro', L1_BASE);
  const byId = Object.fromEntries(layout.blocks.map((b) => [b.blockId, b]));
  // 共享布局结构区块：受保护、只能样式/显隐
  for (const id of ['layout-site-header', 'layout-main', 'layout-site-footer']) {
    assert.equal(byId[id].protected, true, `${id} 受保护`);
    assert.ok(byId[id].protectedReasons.includes('data-sf-required'));
    assert.equal(byId[id].hideable, false);
    assert.deepEqual(byId[id].allowedOps, ['select', 'style']);
  }
  assert.equal(byId['layout-main'].protectedReasons.includes('contains-slot'), true);
  // site-nav 嵌套在 header 内：可显隐但禁止调序/复制/删除/替换
  assert.equal(byId['layout-site-nav'].nested, true);
  assert.equal(byId['layout-site-nav'].parentId, 'layout-site-header');
  assert.equal(byId['layout-site-nav'].hideable, true);
  assert.deepEqual(byId['layout-site-nav'].allowedOps, ['select', 'style', 'hide']);
  assert.equal(byId['layout-site-header'].nested, true);

  const page = contract.parseContractSource('src/pages/index.astro', L1_INDEX);
  const p = Object.fromEntries(page.blocks.map((b) => [b.blockId, b]));
  assert.equal(p['home-hero'].protected, false);
  assert.equal(p['home-hero'].replaceable, true);
  assert.equal(p['home-hero'].allowedOps.includes('replace'), true);
  assert.equal(p['home-hero'].allowedOps.includes('delete'), true);
  assert.equal(p['home-hero'].allowedOps.includes('reorder'), false); // 被表达式隔开，无可调序伙伴
  assert.match(p['home-hero'].group, /^index-base-static-1$/);
  // 表达式内动态区块：仅样式/显隐
  assert.equal(p['home-tag-cloud'].inExpression, true);
  assert.equal(p['home-tag-cloud'].protected, true);
  assert.ok(p['home-tag-cloud'].protectedReasons.includes('protected-type:tag-cloud'));
  assert.equal(p['home-tag-cloud'].hideable, true);
  assert.deepEqual(p['home-tag-cloud'].allowedOps, ['select', 'style', 'hide']);
  assert.equal(p['home-tag-cloud'].group, null);
  assert.equal(p['home-post-list'].inExpression, true);
  assert.deepEqual(p['home-post-list'].allowedOps, ['select', 'style', 'hide']);
  // 静态普通区块：可替换
  assert.equal(p['home-section-head'].replaceable, true);
  assert.equal(p['home-section-head'].allowedOps.includes('replace'), true);
  assert.ok(p['home-section-head'].fields.some((f) => f.key === 'section-head-more' && f.editable));
  // 绑定字段
  assert.ok(p['home-hero'].binds.some((b) => b.key === 'title' && b.valid));
  assert.equal(page.siteImport, true);
});

test('contract：正文承载区块（<Content/> / prose / article-head）、article-foot 与文章页矩阵', () => {
  const parsed = contract.parseContractSource('src/pages/posts/[...slug].astro', L1_ARTICLE);
  const p = Object.fromEntries(parsed.blocks.map((b) => [b.blockId, b]));
  assert.equal(p['article-prose'].protected, true);
  assert.ok(p['article-prose'].protectedReasons.includes('contains-Content'));
  assert.ok(p['article-prose'].protectedReasons.includes('protected-type:prose'));
  assert.equal(p['article-prose'].hideable, false);
  assert.deepEqual(p['article-prose'].allowedOps, ['select', 'style']);
  assert.equal(p['article-prose'].replaceable, false);
  assert.equal(p['article-head'].protected, true);
  assert.equal(p['article-head'].hideable, true);
  assert.deepEqual(p['article-head'].allowedOps, ['select', 'style', 'hide']);
  // article-foot：非受保护静态区块，可复制/删除/显隐，但未标 replaceable → 不可替换
  assert.equal(p['article-foot'].protected, false);
  assert.equal(p['article-foot'].replaceable, false);
  assert.equal(p['article-foot'].replaceableDeclared, false);
  assert.deepEqual(p['article-foot'].allowedOps, ['select', 'style', 'hide', 'duplicate', 'delete']);
  assert.equal(p['article-foot'].allowedOps.includes('replace'), false);
});

test('contract：data-sf-replaceable 在受保护/表达式内/嵌套块上不生效（纵深防御）', () => {
  const src = `<!-- sf-contract:1 -->
<div data-sf-block="x-prose" data-sf-block-type="prose" data-sf-required data-sf-replaceable><Content /></div>
{cond && <div data-sf-block="x-cond" data-sf-block-type="hero" data-sf-replaceable>c</div>}
<div data-sf-block="x-outer" data-sf-block-type="hero" data-sf-replaceable>
  <div data-sf-block="x-inner" data-sf-block-type="hero" data-sf-replaceable>i</div>
</div>
`;
  const parsed = contract.parseContractSource('src/pages/x.astro', src);
  const p = Object.fromEntries(parsed.blocks.map((b) => [b.blockId, b]));
  assert.equal(p['x-prose'].replaceableDeclared, true);
  assert.equal(p['x-prose'].replaceable, false);
  assert.equal(p['x-prose'].allowedOps.includes('replace'), false);
  assert.equal(p['x-cond'].replaceable, false);
  assert.equal(p['x-outer'].replaceable, false);
  assert.equal(p['x-inner'].replaceable, false);
  assert.equal(p['x-outer'].nested, true);
  assert.equal(p['x-inner'].nested, true);
});

test('contract：可调序组（同父相邻静态块、表达式/非可移动块打断）', () => {
  const src = `<!-- sf-contract:1 -->
<div>
  <section data-sf-block="aa-one" data-sf-block-type="hero" data-sf-replaceable>1</section>

  <section data-sf-block="aa-two" data-sf-block-type="hero" data-sf-replaceable>2</section>
  {cond && <p>break</p>}
  <section data-sf-block="aa-three" data-sf-block-type="hero" data-sf-replaceable>3</section>
  <section data-sf-block="aa-four" data-sf-block-type="section-head" data-sf-replaceable>4</section>
</div>
`;
  const parsed = contract.parseContractSource('src/pages/aa.astro', src);
  const p = Object.fromEntries(parsed.blocks.map((b) => [b.blockId, b]));
  assert.equal(p['aa-one'].group, 'aa-div-static-1');
  assert.equal(p['aa-two'].group, 'aa-div-static-1');
  assert.equal(p['aa-one'].allowedOps.includes('reorder'), true);
  assert.equal(p['aa-two'].allowedOps.includes('reorder'), true);
  // 表达式打断：aa-three 与 aa-four 形成新组
  assert.notEqual(p['aa-three'].group, p['aa-one'].group);
  assert.equal(p['aa-three'].group, p['aa-four'].group);
  assert.equal(p['aa-three'].allowedOps.includes('reorder'), true);
});

test('contract：字段边界（纯文本/子元素/表达式/注释/重复 key）、绑定边界、图片边界', () => {
  const src = `<!-- sf-contract:1 -->
<div data-sf-block="f-one" data-sf-block-type="hero">
  <span data-sf-field="plain">纯文本 & 符号</span>
  <span data-sf-field="with-el"><b>子元素</b></span>
  <span data-sf-field="with-expr">{site.title}</span>
  <span data-sf-field="with-comment"><!-- c -->x</span>
  <span data-sf-field="dup">a</span>
  <span data-sf-field="dup">b</span>
  <h1 data-sf-bind="title">{site.title}</h1>
  <p data-sf-bind="url">{site.url}</p>
  <p data-sf-bind="author">{site.brand}</p>
  <p data-sf-bind="brand">{site.brand} extra</p>
  <img data-sf-image src="/img/a.png" alt="图">
  <img data-sf-image src="https://evil.test/x.png" alt="外链">
  <img data-sf-image src={withBase('/img/b.png')} alt="表达式">
  <div data-sf-image src="/img/c.png" alt="非 img">x</div>
</div>
`;
  const parsed = contract.parseContractSource('src/pages/f.astro', src);
  const fields = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
  assert.equal(fields.plain.editable, true);
  assert.equal(fields.plain.reason, '');
  assert.equal(fields.plain.text, '纯文本 & 符号');
  assert.equal(fields['with-el'].editable, false);
  assert.equal(fields['with-el'].reason, 'contains-element');
  assert.equal(fields['with-expr'].editable, false);
  assert.equal(fields['with-expr'].reason, 'contains-expression');
  assert.equal(fields['with-comment'].editable, false);
  assert.equal(fields['with-comment'].reason, 'contains-comment');
  const dupFields = parsed.fields.filter((f) => f.key === 'dup');
  assert.equal(dupFields.length, 2);
  assert.ok(dupFields.every((f) => !f.editable && f.reason === 'duplicate-field-key'));
  assert.ok(parsed.warnings.some((w) => w.code === 'FIELD_KEY_DUPLICATE'));

  const binds = Object.fromEntries(parsed.binds.map((b) => [b.key, b]));
  assert.equal(binds.title.valid, true);
  assert.equal(binds.url.valid, false);
  assert.equal(binds.url.reason, 'key-not-allowed');
  assert.equal(binds.author.valid, false);
  assert.equal(binds.author.reason, 'key-mismatch');
  assert.equal(binds.brand.valid, false);
  assert.equal(binds.brand.reason, 'content-not-expression');

  const imgs = parsed.images;
  assert.equal(imgs.length, 4);
  assert.equal(imgs[0].editable, true);
  assert.equal(imgs[0].src, '/img/a.png');
  assert.equal(imgs[1].editable, false);
  assert.equal(imgs[1].reason, 'src-not-local');
  assert.equal(imgs[2].editable, false);
  assert.equal(imgs[2].reason, 'src-expression');
  assert.equal(imgs[3].editable, false);
  assert.equal(imgs[3].reason, 'not-img');
});

test('contract：validateContract 全站唯一/非法 ID/非法属性/缺失类型', () => {
  const ok = contract.validateContract({
    files: [{ rel: 'src/pages/a.astro', content: '<!-- sf-contract:1 --><div data-sf-block="a-one" data-sf-block-type="hero">x</div>' }],
    existing: [{ rel: 'src/pages/b.astro', content: '<!-- sf-contract:1 --><div data-sf-block="b-one" data-sf-block-type="hero">x</div>' }],
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.errors, []);

  const dupAcross = contract.validateContract({
    files: [{ rel: 'src/pages/a.astro', content: '<div data-sf-block="same-id" data-sf-block-type="hero">x</div>' }],
    existing: [{ rel: 'src/pages/b.astro', content: '<div data-sf-block="same-id" data-sf-block-type="hero">y</div>' }],
  });
  assert.equal(dupAcross.ok, false);
  assert.equal(dupAcross.errors.some((e) => e.code === 'BLOCK_ID_DUPLICATE' && e.blockId === 'same-id'), true);

  const dupWithin = contract.validateContract({
    files: [{ rel: 'src/pages/a.astro', content: '<div data-sf-block="dup-id" data-sf-block-type="hero">1</div><div data-sf-block="dup-id" data-sf-block-type="hero">2</div>' }],
  });
  assert.equal(dupWithin.errors.some((e) => e.code === 'BLOCK_ID_DUPLICATE'), true);

  const invalid = contract.validateContract({
    files: [{
      rel: 'src/pages/bad.astro',
      content: '<div data-sf-block="Bad_ID" data-sf-block-type="hero">x</div><div data-sf-block="ok-id">m</div><span data-sf-required>r</span>',
    }],
  });
  const codes = invalid.errors.map((e) => e.code);
  assert.ok(codes.includes('BLOCK_ID_INVALID'));
  assert.ok(codes.includes('BLOCK_TYPE_MISSING'));
  assert.ok(codes.includes('BLOCK_ATTRIBUTE_INVALID'));
  // 现有文件里的重复 ID 不归咎于未涉及的拟保存文件
  const unrelated = contract.validateContract({
    files: [{ rel: 'src/pages/c.astro', content: '<div data-sf-block="c-one" data-sf-block-type="hero">x</div>' }],
    existing: [
      { rel: 'src/pages/e1.astro', content: '<div data-sf-block="old-dupe" data-sf-block-type="hero">1</div>' },
      { rel: 'src/pages/e2.astro', content: '<div data-sf-block="old-dupe" data-sf-block-type="hero">2</div>' },
    ],
  });
  assert.equal(unrelated.ok, true);
});

test('contract：blockTree 嵌套结构与自闭合/void 元素', () => {
  const src = `<!-- sf-contract:1 -->
<header data-sf-block="h-header" data-sf-block-type="site-header" data-sf-required>
  <nav data-sf-block="h-nav" data-sf-block-type="site-nav" data-sf-required>nav</nav>
</header>
<img data-sf-block="h-img" data-sf-block-type="hero" data-sf-replaceable src="/a.png">
`;
  const parsed = contract.parseContractSource('src/pages/h.astro', src);
  assert.equal(parsed.blocks.length, 3);
  assert.equal(parsed.blockTree.length, 2);
  assert.equal(parsed.blockTree[0].blockId, 'h-header');
  assert.equal(parsed.blockTree[0].children[0].blockId, 'h-nav');
  assert.equal(parsed.blockTree[1].blockId, 'h-img');
  assert.equal(parsed.blockTree[1].children.length, 0);
});

/* ================================================================== */
/* 4. managed-css.mjs                                                  */
/* ================================================================== */

test('managed-css：托管段解析（缺失/完整/标记缺失/重复/交错）', () => {
  const parsed = managed.parseManagedCss(L1_SF_CUSTOM);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.sections.base);
  assert.ok(parsed.sections.blocks);
  assert.ok(parsed.sections.theme);
  assert.match(parsed.sections.base.content, /\[data-sf-block\]\[hidden\]/);

  const missing = managed.parseManagedCss('/* user */\n.x { color: red; }\n');
  assert.equal(missing.ok, true);
  assert.equal(missing.sections.base, null);
  assert.equal(missing.sections.blocks, null);

  const noEnd = managed.parseManagedCss(`${managed.SF_BASE_START}\n[data-sf-block][hidden] { display: none !important; }\n`);
  assert.equal(noEnd.ok, false);
  assert.equal(noEnd.errors[0].code, 'MANAGED_CSS_BROKEN');

  const dupStart = managed.parseManagedCss(`${managed.SF_BASE_START}\n${managed.SF_BASE_START}\n[data-sf-block][hidden]{display:none!important;}\n${managed.SF_BASE_END}\n`);
  assert.equal(dupStart.ok, false);
  assert.equal(dupStart.errors[0].code, 'MANAGED_CSS_BROKEN');

  const interleaved = managed.parseManagedCss(`${managed.SF_BASE_START}\n${managed.SF_BLOCKS_START}\n${managed.SF_BASE_END}\n${managed.SF_BLOCKS_END}\n`);
  assert.equal(interleaved.ok, false);
  assert.match(interleaved.errors.map((e) => e.message).join(' '), /交错/);
});

test('managed-css：ensureManagedCss 自动补齐、幂等、保留手工 CSS 字节', () => {
  const def = managed.defaultManagedCss();
  assert.match(def, /sf:base:start/);
  assert.match(def, /sf:blocks:start/);
  assert.match(def, /sf:theme:start/);
  assert.match(def, /\[data-sf-block\]\[hidden\] \{ display: none !important; \}/);
  assert.equal(managed.ensureManagedCss(def), def);
  assert.equal(managed.ensureManagedCss(''), def);
  const ws = managed.ensureManagedCss('   \n');
  assert.ok(ws.startsWith('   \n'));
  assert.match(ws, /sf:base:start/);

  const manual = '.my-card { color: red; }\n/* 手工注释 */\n';
  const ensured = managed.ensureManagedCss(manual);
  assert.ok(ensured.startsWith(manual), '手工 CSS 字节应位于开头且未被修改');
  assert.match(ensured, /sf:base:start/);
  assert.match(ensured, /sf:blocks:start/);
  assert.match(ensured, /sf:theme:start/);
  // 再次规范化保持幂等
  assert.equal(managed.ensureManagedCss(ensured), ensured);
});

test('managed-css：sf:base 缺失/被改坏时由服务端补齐为锁定规则', () => {
  const brokenBase = `${managed.SF_BASE_START}
/* 用户删掉了规则 */
${managed.SF_BASE_END}

${managed.SF_BLOCKS_START}
${managed.SF_BLOCKS_END}

.manual { color: blue; }
`;
  const out = managed.ensureManagedCss(brokenBase);
  const parsed = managed.parseManagedCss(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.sections.base.content.trim(), managed.SF_BASE_RULE);
  assert.ok(out.includes('.manual { color: blue; }'));

  const missingBase = `${managed.SF_BLOCKS_START}\n${managed.SF_BLOCKS_END}\n`;
  const out2 = managed.ensureManagedCss(missingBase);
  const p2 = managed.parseManagedCss(out2);
  assert.equal(p2.ok, true);
  assert.equal(p2.sections.base.content.trim(), managed.SF_BASE_RULE);
  // 原本已有的 blocks 段位置/内容不受影响（无样式规则）
  assert.ok(out2.startsWith(managed.SF_BLOCKS_START));
});

test('managed-css：托管段损坏抛 409 MANAGED_CSS_BROKEN', () => {
  assert.throws(
    () => managed.ensureManagedCss(`${managed.SF_BLOCKS_START}\n[data-sf-block="a-b"] { color: red; }\n`),
    (err) => err instanceof HttpError && err.status === 409 && err.code === 'MANAGED_CSS_BROKEN',
  );
});

test('managed-css：sf:blocks 归并/稳定排序/属性白名单/值校验', () => {
  const content = `
[data-sf-block="z-last"] { color: #111; padding-block: 10px; }
[data-sf-block="a-first"] { margin-top: 1px; color: red; }
[data-sf-block="z-last"] { color: #222; }
`;
  const norm = managed.normalizeBlocksSection(content);
  assert.equal(norm.ok, true);
  assert.equal(norm.normalized, [
    '[data-sf-block="a-first"] { margin-top: 1px; color: red; }',
    '[data-sf-block="z-last"] { color: #222; padding-block: 10px; }',
    '',
  ].join('\n'));
  const styles = managed.extractBlockStyles(norm.normalized);
  assert.equal(styles['z-last'].color, '#222');
  assert.equal(styles['z-last']['padding-block'], '10px');

  for (const [bad, code] of [
    ['.hero-title { color: red; }', 'MANAGED_CSS_SELECTOR_INVALID'],
    ['[data-sf-block="a-b"] .x { color: red; }', 'MANAGED_CSS_SELECTOR_INVALID'],
    ['[data-sf-block="a-b"], [data-sf-block="c-d"] { color: red; }', 'MANAGED_CSS_SELECTOR_INVALID'],
    ['[data-sf-block="a-b"] { position: fixed; }', 'MANAGED_CSS_PROP_INVALID'],
    ['[data-sf-block="a-b"] { color: red !important; }', 'MANAGED_CSS_VALUE_INVALID'],
    ['[data-sf-block="a-b"] { background-image: url(https://evil.test/x.png); }', 'MANAGED_CSS_VALUE_INVALID'],
    ['[data-sf-block="a-b"] { color: expression(alert(1)); }', 'MANAGED_CSS_VALUE_INVALID'],
    ['@media (max-width: 10px) { [data-sf-block="a-b"] { color: red; } }', 'CSS_AT_RULE_FORBIDDEN'],
  ]) {
    const res = managed.normalizeBlocksSection(bad);
    assert.equal(res.ok, false, `应拒绝：${bad}`);
    assert.ok(res.errors.some((e) => e.code === code || e.code.startsWith('CSS_')), `期望错误码 ${code}，实际 ${JSON.stringify(res.errors)}`);
  }
  // 本地 url 允许
  const localUrl = managed.normalizeBlocksSection('[data-sf-block="a-b"] { background-image: url(/img/bg.png); }');
  assert.equal(localUrl.ok, true);
});

test('managed-css：setBlockStyles 写入并规范化；跨页隔离（home-hero 与 notfound-hero 互不影响）', () => {
  const css = managed.setBlockStyles(managed.defaultManagedCss(), {
    'home-hero': { 'padding-block': '26px', color: '#111111' },
    'notfound-hero': { 'padding-block': '12px' },
  });
  const styles = managed.extractBlockStyles(css);
  assert.deepEqual(styles['home-hero'], { 'padding-block': '26px', color: '#111111' });
  assert.deepEqual(styles['notfound-hero'], { 'padding-block': '12px' });
  // 选择器按全局唯一 ID 精确匹配，不存在交叉
  assert.match(css, /\[data-sf-block="home-hero"\] \{/);
  assert.match(css, /\[data-sf-block="notfound-hero"\] \{/);
  const parsed = managed.parseManagedCss(css);
  const blockLines = parsed.sections.blocks.content.trim().split('\n');
  assert.equal(blockLines.length, 2);
  assert.ok(blockLines[0].startsWith('[data-sf-block="home-hero"]'));
  assert.ok(blockLines[1].startsWith('[data-sf-block="notfound-hero"]'));
  assert.equal(/home-post-list.*posts-post-list|posts-post-list.*home-post-list/.test(parsed.sections.blocks.content), false);
  // 更新属性并删除属性
  const css2 = managed.setBlockStyles(css, { 'home-hero': { color: null, 'font-size': '18px' } });
  const styles2 = managed.extractBlockStyles(css2);
  assert.deepEqual(styles2['home-hero'], { 'padding-block': '26px', 'font-size': '18px' });
});

test('managed-css：setBlockStyles 拒绝非法属性/值/ID', () => {
  const def = managed.defaultManagedCss();
  assert.throws(() => managed.setBlockStyles(def, { 'Bad_ID': { color: 'red' } }), (e) => e.code === 'BLOCK_ID_INVALID');
  assert.throws(() => managed.setBlockStyles(def, { 'home-hero': { position: 'fixed' } }), (e) => e.code === 'MANAGED_CSS_PROP_INVALID');
  assert.throws(() => managed.setBlockStyles(def, { 'home-hero': { color: 'red !important' } }), (e) => e.code === 'MANAGED_CSS_VALUE_INVALID');
});

test('managed-css：受限模板 CSS 接受合法规则与 @media / data:image', () => {
  const css = `
[data-sf-block-type="hero"] { padding-block: 48px; background-image: url("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="); }
.sf-card { border-radius: 12px; color: rgba(0, 0, 0, 0.8); }
[data-sf-block="home-hero"].sf-card[data-sf-block-type="hero"] { color: #123456; }
@media (max-width: 600px) {
  .sf-card { padding: 8px; }
}
/* comment */
`;
  const result = managed.validateTemplateCss(css);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const sanitized = managed.sanitizeTemplateCss('.sf-card { color: red; }');
  assert.equal(sanitized.ok, true);
  assert.equal(sanitized.css, '.sf-card { color: red; }');
  assert.equal(managed.sanitizeTemplateCss('body { color: red; }').ok, false);
});

test('managed-css：受限模板 CSS 拒绝 !important/[hidden]/任意选择器/@import/远程 url/expression', () => {
  const cases = [
    ['[data-sf-block-type="hero"] { color: red !important; }', 'TEMPLATE_CSS_IMPORTANT'],
    ['[data-sf-block][hidden] { display: none; }', 'TEMPLATE_CSS_HIDDEN_SELECTOR'],
    ['.sf-card[hidden] { display: none; }', 'TEMPLATE_CSS_HIDDEN_SELECTOR'],
    ['body { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['html { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    [':root { --x: 1; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['* { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['.hero-title { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['#main { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['[data-sf-block-type="hero"] .sf-title { color: red; }', 'TEMPLATE_CSS_SELECTOR_FORBIDDEN'],
    ['@import "https://evil.test/x.css";', 'TEMPLATE_CSS_IMPORT|TEMPLATE_CSS_AT_RULE_FORBIDDEN'],
    ['@font-face { font-family: x; src: url(https://evil.test/x.woff); }', 'TEMPLATE_CSS_AT_RULE_FORBIDDEN'],
    ['.sf-card { background: url(https://evil.test/x.png); }', 'TEMPLATE_CSS_REMOTE_URL'],
    ['.sf-card { background: url(//evil.test/x.png); }', 'TEMPLATE_CSS_REMOTE_URL'],
    ['.sf-card { width: expression(alert(1)); }', 'TEMPLATE_CSS_EXPRESSION'],
    ['.sf-card { behavior: url(x.htc); }', 'TEMPLATE_CSS_DANGEROUS_PROP'],
    ['.sf-card { background: url("javascript:alert(1)"); }', 'TEMPLATE_CSS_JAVASCRIPT|TEMPLATE_CSS_REMOTE_URL'],
    ['.sf-card { color: red; } } .sf-x { color: blue; }', 'TEMPLATE_CSS_UNEXPECTED_BRACE|TEMPLATE_UNEXPECTED_BRACE|TEMPLATE_CSS_INVALID_RULE'],
  ];
  for (const [css, expected] of cases) {
    const res = managed.validateTemplateCss(css);
    assert.equal(res.ok, false, `应拒绝：${css}`);
    const codes = res.errors.map((e) => e.code);
    const expectedCodes = expected.split('|');
    assert.ok(expectedCodes.some((code) => codes.some((c) => c === code || c.startsWith(code))), `期望 ${expected} 实际 ${JSON.stringify(codes)}`);
  }
  // data:image 超过 32KB 拒绝
  const big = `.sf-card { background-image: url("data:image/png;base64,${'A'.repeat(33000)}"); }`;
  const bigRes = managed.validateTemplateCss(big);
  assert.equal(bigRes.ok, false);
  assert.ok(bigRes.errors.some((e) => e.code === 'TEMPLATE_CSS_DATA_URI_TOO_LARGE'));
});

test('managed-css：tokens 解析与替换仅动声明值区间（CRLF 与其它字节保留）', () => {
  const css = "/* head */\r\n:root {\r\n  --bg: #fff;\r\n  --accent: #b45309;\r\n}\r\nhtml[data-theme='dark'] {\r\n  --bg: #000;\r\n  --accent: #f59e0b;\r\n}\r\n.keep { color: var(--accent); }\r\n";
  const parsed = managed.parseTokens(css);
  assert.equal(parsed.light['--bg'].value, '#fff');
  assert.equal(parsed.dark['--accent'].value, '#f59e0b');
  const out = managed.replaceTokens(css, {
    light: { '--accent': '#123456', '--bg': 'rgb(250, 250, 250)' },
    dark: { '--accent': 'hsl(30, 90%, 50%)' },
  });
  assert.ok(out.includes('light') === false);
  assert.ok(out.includes('--accent: #123456;'));
  assert.ok(out.includes('--bg: rgb(250, 250, 250);'));
  assert.ok(out.includes('--accent: hsl(30, 90%, 50%);'));
  assert.ok(out.includes('.keep { color: var(--accent); }'));
  assert.ok(out.includes('/* head */\r\n'));
  assert.ok(out.includes('\r\n'));
  // 只替换目标值的区间，其它字节完全一致
  assert.equal(out.length, css.length + ('#123456'.length - '#b45309'.length) + ('rgb(250, 250, 250)'.length - '#fff'.length) + ('hsl(30, 90%, 50%)'.length - '#f59e0b'.length));
  // 未知令牌 / 非法值
  assert.throws(() => managed.replaceTokens(css, { light: { '--nope': '#fff' } }), (e) => e.code === 'TOKEN_UNKNOWN');
  assert.throws(() => managed.replaceTokens(css, { light: { '--bg': 'url(https://evil.test/x)' } }), (e) => e.code === 'TOKEN_VALUE_UNSAFE');
  assert.throws(() => managed.replaceTokens(css, { light: { '--bg': 'not-a-color' } }), (e) => e.code === 'TOKEN_VALUE_INVALID');
});

test('managed-css：令牌值类型校验与 tokens.json 结构校验', () => {
  const valid = {
    light: {
      '--bg': '#f7f3ec',
      '--ink': '#1f1a17',
      '--accent': 'rgb(180, 83, 9)',
      '--accent-soft': 'rgba(180, 83, 9, 0.12)',
      '--muted': 'slategrey',
      '--shadow': '0 18px 40px -28px rgba(0, 0, 0, 0.35)',
      '--shadow2': undefined,
      '--serif': "'Noto Serif SC', Georgia, serif",
      '--sans': 'system-ui, -apple-system, sans-serif',
    },
    dark: { '--bg': '#161310', '--shadow': '0 1px 2px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)' },
  };
  delete valid.light['--shadow2'];
  const res = managed.validateTokensObject(valid);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  for (const [name, value] of [
    ['--bg', 'red; background:url(x)'],
    ['--bg', 'var(--other)'],
    ['--accent', '#12'],
    ['--shadow', '0 0 10px url(https://x)'],
    ['--shadow', 'expression(alert(1))'],
    ['--serif', 'Inter; color: red'],
    ['--serif', 'url(https://x/f.woff)'],
    ['--serif', ''],
  ]) {
    const r = managed.validateTokenValue(name, value);
    assert.equal(r.ok, false, `应拒绝 ${name}=${value}`);
  }
  assert.equal(managed.validateTokensObject({ light: { '--unknown': '#fff' } }).ok, false);
  assert.equal(managed.validateTokensObject({ light: { '--bg': 123 } }).ok, false);
  assert.equal(managed.validateTokensObject({ light: [], extra: {} }).ok, false);
  assert.equal(managed.validateTokensObject(null).ok, false);
  // 白名单 13 个令牌
  assert.equal(managed.TOKEN_NAMES.length, 13);
  assert.equal(managed.TOKEN_NAME_SET.has('--bg'), true);
  assert.equal(managed.TOKEN_NAME_SET.has('--radius'), false);
});

test('managed-css：checkCssBalance / assertCssBalanced', () => {
  assert.equal(managed.checkCssBalance('body { color: red; }').ok, true);
  assert.equal(managed.checkCssBalance('body { content: "}"; }').ok, true);
  const bad = managed.checkCssBalance('body { color: red;');
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, 'CSS_UNBALANCED_BRACE');
  assert.equal(managed.checkCssBalance('a { content: "x; }').ok, false);
  assert.equal(managed.checkCssBalance('/* unclosed').ok, false);
  assert.equal(managed.checkCssBalance('a { width: calc(1px + (2px); }').ok, false);
  assert.throws(() => managed.assertCssBalanced('a {'), (e) => e instanceof HttpError && e.status === 400 && e.code === 'CSS_INVALID');
});

/* ================================================================== */
/* 5. policy.mjs                                                       */
/* ================================================================== */

test('policy：L1 识别、能力矩阵、页面发现与共享影响提示', (t) => {
  const { site } = makeSite(t, l1Files());
  const analysis = policyMod.analyzeSite(site);
  assert.equal(analysis.supportLevel, 'L1');
  assert.equal(analysis.contract, 'sf-contract@1');
  assert.equal(analysis.templateVersion, 2);
  assert.deepEqual(analysis.capabilities, {
    blocks: true, blockEditing: true, source: true, css: true, tokens: true, preview: true, templates: true, siteInfo: true,
  });
  assert.deepEqual(analysis.duplicateBlockIds, []);
  assert.equal(analysis.warnings.some((w) => w.code === 'SHARED_LAYOUT_IMPACT'), true);

  const pages = policyMod.publicPages(analysis);
  const ids = pages.map((p) => p.id);
  assert.ok(ids.includes('page:src/pages/index.astro'));
  assert.ok(ids.includes('page:src/pages/posts/index.astro'));
  assert.ok(ids.includes('page:src/pages/posts/[...slug].astro'));
  assert.ok(ids.includes('page:src/pages/tags/[...tag].astro'));
  assert.ok(ids.includes('page:src/pages/about.astro'));
  assert.ok(ids.includes('page:src/pages/404.astro'));
  assert.ok(ids.includes('layout:src/layouts/Base.astro'));
  assert.ok(ids.includes('page-type:article'));
  const home = pages.find((p) => p.id === 'page:src/pages/index.astro');
  assert.equal(home.pageKey, 'home');
  assert.equal(home.title, '首页');
  assert.equal(home.kind, 'page');
  assert.equal(home.shared, false);
  assert.equal(home.impact, 'page');
  assert.equal(home.blockEditing, true);
  assert.equal(home.siteImport, true);
  assert.deepEqual(home.blocks.map((b) => b.blockId), ['home-hero', 'home-tag-cloud', 'home-section-head', 'home-post-list']);
  const layout = pages.find((p) => p.id === 'layout:src/layouts/Base.astro');
  assert.equal(layout.pageKey, 'layout');
  assert.equal(layout.title, '共享布局（全站）');
  assert.equal(layout.shared, true);
  assert.equal(layout.impact, 'site');
  assert.equal(layout.siteImport, true);
  const article = pages.find((p) => p.id === 'page-type:article');
  assert.equal(article.kind, 'page-type');
  assert.deepEqual(article.files, ['src/layouts/Base.astro', 'src/pages/posts/[...slug].astro']);
  assert.equal(article.shared, true);
  assert.equal(article.impact, 'site');
  // 可编辑文件
  const editRels = analysis.editableFiles.map((f) => f.rel);
  assert.ok(editRels.includes('src/styles/global.css'));
  assert.ok(editRels.includes('src/styles/sf-custom.css'));
  assert.ok(editRels.includes('src/data/site.json'));
  assert.equal(analysis.tokensAvailable, true);
  // 公开策略不包含绝对路径
  const pub = policyMod.publicPolicy(analysis.policy);
  assert.equal(JSON.stringify(pub).includes(site.path), false);
});

test('policy：L1-old 降级（无 sf-contract 标记）→ 仅源码/CSS，不区块不模板', (t) => {
  const files = l1Files();
  files['src/pages/index.astro'] = files['src/pages/index.astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/pages/about.astro'] = files['src/pages/about.astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/layouts/Base.astro'] = files['src/layouts/Base.astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/pages/404.astro'] = files['src/pages/404.astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/pages/posts/index.astro'] = files['src/pages/posts/index.astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/pages/posts/[...slug].astro'] = files['src/pages/posts/[...slug].astro'].replace('<!-- sf-contract:1 -->\n', '');
  files['src/pages/tags/[...tag].astro'] = files['src/pages/tags/[...tag].astro'].replace('<!-- sf-contract:1 -->\n', '');
  const { site } = makeSite(t, files);
  const analysis = policyMod.analyzeSite(site);
  assert.equal(analysis.supportLevel, 'L1-old');
  assert.equal(analysis.contract, null);
  assert.equal(analysis.templateVersion, 1);
  assert.equal(analysis.capabilities.blocks, false);
  assert.equal(analysis.capabilities.templates, false);
  assert.equal(analysis.capabilities.source, true);
  assert.equal(analysis.capabilities.css, true);
  assert.equal(analysis.capabilities.preview, true);
  assert.equal(analysis.capabilities.tokens, true);
  const home = policyMod.publicPages(analysis).find((p) => p.id === 'page:src/pages/index.astro');
  assert.equal(home.blockEditing, false);
  assert.ok(home.warnings.some((w) => w.code === 'NO_CONTRACT_MARKER'));
  // 允许页面/布局 astro 与已有 CSS
  assert.equal(analysis.policy.classify('src/pages/index.astro').allowed, true);
  assert.equal(analysis.policy.classify('src/styles/global.css').allowed, true);
  // 不新建 sf-custom.css（不存在时拒绝；旧模板未引入）
  fs.rmSync(path.join(site.path, 'src/styles/sf-custom.css'));
  const analysis2 = policyMod.analyzeSite(site);
  assert.equal(analysis2.policy.classify('src/styles/sf-custom.css').allowed, false);
  assert.equal(analysis2.policy.classify('src/styles/sf-custom.css').code, 'SF_CUSTOM_NOT_ALLOWED');
  assert.equal(analysis2.policy.classify('src/styles/new-style.css').allowed, false);
  assert.equal(analysis2.policy.classify('src/styles/new-style.css').code, 'NOT_FOUND_NOT_CREATABLE');
});

test('policy：L2a 识别与契约资格（marker/唯一 ID/sf-custom 引入与 sf:base）', (t) => {
  // 无 marker 的普通 Astro 项目
  const plain = l1Files();
  for (const key of Object.keys(plain)) {
    if (key.endsWith('.astro')) plain[key] = plain[key].replace('<!-- sf-contract:1 -->\n', '');
  }
  const s1 = makeSite(t, plain, { templateId: '' });
  const a1 = policyMod.analyzeSite(s1.site);
  assert.equal(a1.supportLevel, 'L2a');
  assert.equal(a1.contract, null);
  assert.equal(a1.contractEligible, false);
  assert.equal(a1.capabilities.blocks, false);
  assert.equal(a1.capabilities.source, true);
  assert.equal(a1.capabilities.css, true);
  assert.equal(a1.capabilities.preview, true);
  assert.ok(a1.contractReasons.includes('NO_CONTRACT_MARKER'));
  assert.equal(a1.policy.classify('src/pages/index.astro').allowed, true);
  assert.equal(a1.policy.classify('src/components/Widget.astro').allowed, true);
  assert.equal(a1.policy.classify('src/components/Widget.css').allowed, true);
  assert.equal(a1.policy.classify('src/styles/extra.css').allowed, true);
  assert.equal(a1.policy.classify('src/styles/sf-custom.css').allowed, false);
  assert.equal(a1.policy.classify('src/styles/sf-custom.css').code, 'SF_CUSTOM_NOT_ALLOWED');

  // 完整满足契约：marker + 唯一 ID + sf-custom 已引入且含 sf:base
  const full = makeSite(t, l1Files(), { templateId: '' });
  const a2 = policyMod.analyzeSite(full.site);
  assert.equal(a2.supportLevel, 'L2a');
  assert.equal(a2.contract, 'sf-contract@1');
  assert.equal(a2.contractEligible, true);
  assert.equal(a2.capabilities.blocks, true);
  assert.equal(a2.capabilities.templates, true);
  assert.equal(a2.policy.classify('src/styles/sf-custom.css').allowed, true);
  assert.equal(a2.policy.classify('src/styles/sf-custom.css').managed, true);
  assert.equal(policyMod.publicPages(a2).find((p) => p.id === 'page:src/pages/index.astro').blockEditing, true);
});

test('policy：L2a 因重复 ID / 缺少 sf-custom 引入 / 缺少 sf:base 不具备区块资格', (t) => {
  // 重复 ID
  const dupFiles = l1Files();
  dupFiles['src/pages/about.astro'] = dupFiles['src/pages/about.astro'].replace('data-sf-block="about-card"', 'data-sf-block="home-hero"');
  const d = makeSite(t, dupFiles, { templateId: '' });
  const ad = policyMod.analyzeSite(d.site);
  assert.equal(ad.supportLevel, 'L2a');
  assert.equal(ad.contractEligible, false);
  assert.ok(ad.duplicateBlockIds.includes('home-hero'));
  assert.equal(ad.capabilities.blocks, false);
  assert.equal(ad.policy.classify('src/styles/sf-custom.css').code, 'SF_CUSTOM_NOT_ALLOWED');
  const homeDup = policyMod.publicPages(ad).find((p) => p.id === 'page:src/pages/index.astro');
  assert.ok(homeDup.blocks.find((b) => b.blockId === 'home-hero').duplicate);
  assert.deepEqual(homeDup.blocks.find((b) => b.blockId === 'home-hero').allowedOps, []);
  assert.ok(homeDup.warnings.some((w) => w.code === 'BLOCK_ID_DUPLICATE'));
  assert.ok(ad.warnings.some((w) => w.code === 'BLOCK_ID_DUPLICATE'));

  // 缺少 sf-custom.css
  const noCss = l1Files();
  delete noCss['src/styles/sf-custom.css'];
  const n = makeSite(t, noCss, { templateId: '' });
  const an = policyMod.analyzeSite(n.site);
  assert.equal(an.contractEligible, false);
  assert.ok(an.contractReasons.includes('SF_CUSTOM_MISSING'));

  // sf-custom.css 存在但未被任何页面/布局引入
  const noImport = l1Files();
  noImport['src/layouts/Base.astro'] = noImport['src/layouts/Base.astro'].replace("import '../styles/sf-custom.css';\n", '');
  noImport['src/pages/index.astro'] = noImport['src/pages/index.astro'].replace("import '../styles/sf-custom.css';\n", '');
  const ni = makeSite(t, noImport, { templateId: '' });
  const ani = policyMod.analyzeSite(ni.site);
  assert.equal(ani.contractEligible, false);
  assert.ok(ani.contractReasons.includes('SF_CUSTOM_NOT_IMPORTED'));

  // sf:base 规则缺失
  const badBase = l1Files();
  badBase['src/styles/sf-custom.css'] = `/* sf:base:start（x） */\n/* 无隐藏规则 */\n/* sf:base:end */\n`;
  const bb = makeSite(t, badBase, { templateId: '' });
  const abb = policyMod.analyzeSite(bb.site);
  assert.equal(abb.contractEligible, false);
  assert.ok(abb.contractReasons.includes('SF_BASE_RULE_MISSING'));
  assert.ok(abb.warnings.some((w) => w.code === 'BLOCK_EDITING_DISABLED'));
});

test('policy：L2b 静态 HTML/CSS 项目识别、白名单与限制', (t) => {
  const files = {
    'index.html': '<!doctype html><html><body><h1>Home</h1></body></html>\n',
    'about.html': '<!doctype html><html><body><h1>About</h1></body></html>\n',
    '404.html': '<!doctype html><html><body>404</body></html>\n',
    'css/app.css': ':root { --bg: #fff; --accent: #b45309; }\nbody{color:var(--bg)}\n',
    'assets/theme.css': 'body { margin: 0; }\n',
    'dist/index.html': '<html>build output</html>\n',
    'public/extra.html': '<html>public</html>\n',
    'package.json': '{"name":"static-site"}\n',
    '.env': 'SECRET=1\n',
    'node_modules/pkg/index.css': 'body{}\n',
    'package-lock.json': '{}\n',
    'secrets.json': '{"token":"x"}\n',
    '.hidden/x.html': '<html></html>\n',
  };
  const { site } = makeSite(t, files, { templateId: '', brandFile: '' });
  const analysis = policyMod.analyzeSite(site);
  assert.equal(analysis.projectType, 'static');
  assert.equal(analysis.supportLevel, 'L2b');
  assert.equal(analysis.capabilities.blocks, false);
  assert.equal(analysis.capabilities.templates, false);
  assert.equal(analysis.capabilities.source, true);
  assert.equal(analysis.capabilities.css, true);
  assert.equal(analysis.capabilities.tokens, true);
  assert.equal(analysis.capabilities.siteInfo, false);
  const pages = policyMod.publicPages(analysis);
  assert.ok(pages.some((p) => p.id === 'page:index.html' && p.pageKey === 'home' && p.blockEditing === false));
  assert.ok(pages.some((p) => p.id === 'page:about.html'));
  assert.equal(pages.some((p) => p.rel === 'dist/index.html'), false);
  assert.equal(pages.some((p) => p.rel === 'public/extra.html'), false);
  assert.equal(analysis.policy.classify('index.html').allowed, true);
  assert.equal(analysis.policy.classify('css/app.css').allowed, true);
  assert.equal(analysis.policy.classify('css/app.css').tokens, true);
  for (const bad of ['dist/index.html', 'public/extra.html', 'package.json', '.env', 'node_modules/pkg/index.css', 'package-lock.json', 'secrets.json', '.hidden/x.html', 'about.md', 'app.js']) {
    const c = analysis.policy.classify(bad);
    assert.equal(c.allowed, false, `应拒绝 ${bad}`);
  }
});

test('policy：L3 有限（hexo/hugo/vitepress/docusaurus/gatsby）只读且不读写站点', (t) => {
  const fixtures = [
    ['hexo', { 'package.json': '{"dependencies":{"hexo":"^7"}}', '_config.yml': 'title: x\n', 'source/_posts/a.md': '# a\n', 'themes/x/source/style.css': 'body{}' }],
    ['hugo', { 'hugo.toml': 'baseURL = "/"\n', 'content/posts/a.md': '# a\n', 'static/css/a.css': 'body{}', 'themes/x/layouts/index.html': '<html></html>' }],
    ['vitepress', { 'package.json': '{"devDependencies":{"vitepress":"^1"}}', 'docs/index.md': '# x\n' }],
    ['docusaurus', { 'package.json': '{"dependencies":{"@docusaurus/core":"^3"}}', 'docs/a.md': '# x\n' }],
    ['gatsby', { 'package.json': '{"dependencies":{"gatsby":"^5"}}', 'src/pages/index.js': 'export default () => null;\n' }],
  ];
  for (const [type, files] of fixtures) {
    const { site } = makeSite(t, files, { templateId: '', brandFile: '' });
    const analysis = policyMod.analyzeSite(site);
    assert.equal(analysis.projectType, type);
    assert.equal(analysis.supportLevel, 'L3', `${type} 应为 L3`);
    assert.equal(analysis.readOnly, true);
    assert.equal(analysis.capabilities.source, false);
    assert.equal(analysis.capabilities.css, false);
    assert.equal(analysis.capabilities.blocks, false);
    assert.deepEqual(policyMod.publicPages(analysis), []);
    assert.deepEqual(analysis.editableFiles, []);
    const before = fs.readFileSync(path.join(site.path, Object.keys(files)[0]), 'utf8');
    for (const rel of Object.keys(files)) {
      const c = analysis.policy.classify(rel);
      assert.equal(c.allowed, false, `${type} 不应允许写 ${rel}`);
    }
    // classify 不写任何文件
    assert.equal(fs.readFileSync(path.join(site.path, Object.keys(files)[0]), 'utf8'), before);
  }
});

test('policy：L4 不支持（SPA/未知/路径不存在）', (t) => {
  const vite = makeSite(t, {
    'package.json': '{"dependencies":{"vite":"^5","react":"^18"}}',
    'index.html': '<div id="root"></div>\n',
    'src/App.jsx': 'export default function App(){return null}\n',
  }, { templateId: '', brandFile: '' });
  const a1 = policyMod.analyzeSite(vite.site);
  assert.equal(a1.projectType, 'vite');
  assert.equal(a1.supportLevel, 'L4');
  assert.equal(a1.readOnly, true);
  assert.deepEqual(policyMod.publicPages(a1), []);
  assert.equal(a1.policy.classify('index.html').allowed, false);
  assert.equal(a1.policy.classify('index.html').code, 'LEVEL_READ_ONLY');

  const empty = makeSite(t, { 'notes.txt': 'x' }, { templateId: '', brandFile: '' });
  const a2 = policyMod.analyzeSite(empty.site);
  assert.equal(a2.supportLevel, 'L4');
  assert.equal(a2.readOnly, true);

  const missing = makeSite(t, {}, { templateId: '', brandFile: '' });
  fs.rmSync(missing.site.path, { recursive: true, force: true });
  const a3 = policyMod.analyzeSite(missing.site);
  assert.equal(a3.supportLevel, 'L4');
  assert.ok(a3.warnings.some((w) => w.code === 'SITE_PATH_MISSING'));
});

test('policy：L1 可写白名单/路径/扩展名/大小/敏感文件边界', (t) => {
  const { site } = makeSite(t, l1Files());
  const { policy } = policyMod.analyzeSite(site);
  const allowedExpect = [
    ['src/pages/index.astro', 'astro'],
    ['src/pages/sub/deep/page.astro', 'astro'],
    ['src/layouts/Base.astro', 'astro'],
    ['src/styles/global.css', 'css'],
    ['src/styles/sf-custom.css', 'css'],
    ['src/data/site.json', 'brand'],
  ];
  for (const [rel, kind] of allowedExpect) {
    const c = policy.classify(rel);
    assert.equal(c.allowed, true, `应允许 ${rel}`);
    assert.equal(c.kind, kind);
  }
  assert.equal(policy.classify('src/pages/index.astro').maxBytes, 256 * 1024);
  assert.equal(policy.classify('src/styles/global.css').maxBytes, 512 * 1024);
  assert.equal(policy.classify('src/data/site.json').maxBytes, 128 * 1024);
  assert.equal(policy.classify('src/styles/global.css').tokens, true);
  assert.equal(policy.classify('src/styles/sf-custom.css').managed, true);
  const denied = [
    'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'astro.config.mjs', 'vite.config.ts',
    'src/site.config.mjs', 'src/content.config.ts', 'src/content/posts/welcome.md',
    'src/pages/notes.md', 'src/styles/other.css', 'src/styles/theme.css', 'src/components/X.astro',
    'public/img/cover.svg', 'public/x.html', 'dist/index.html', 'index.html',
    '.env', '.env.local', 'secrets.json', 'private/a.css', 'src/.hidden.astro',
    'src/pages/.hidden.astro', 'node_modules/pkg/a.css', '.git/config', '.siteforge/x.json',
    'scripts/deploy.mjs', '.github/workflows/ci.yml', 'src/styles/global.css.bak',
    'src/data/other.json', 'deploy.pem', 'id_rsa', 'src/pages/.env',
  ];
  for (const rel of denied) {
    const c = policy.classify(rel);
    assert.equal(c.allowed, false, `应拒绝 ${rel}`);
  }
  // 类别化原因
  assert.equal(policy.classify('package.json').code, 'BLOCKED_FILE');
  assert.equal(policy.classify('.env').code, 'SENSITIVE_FILE');
  assert.equal(policy.classify('node_modules/pkg/a.css').code, 'BLOCKED_DIR');
  assert.equal(policy.classify('dist/index.html').code, 'OUT_DIR');
  assert.equal(policy.classify('src/pages/.hidden.astro').code, 'HIDDEN_PATH');
  assert.equal(policy.classify('src/pages/index.astro').allowed, true);
  // 路径形态非法
  for (const bad of ['../x.astro', 'src/pages/../../x.astro', '/abs.astro', 'C:/x.astro', 'src\\pages\\index.astro', 'src/pages/index.astro/', 'src//pages/x.astro', 'src/pages/CON.astro', 'src/pages/x.astro.']) {
    assert.equal(policy.classify(bad).allowed, false, `应拒绝 ${bad}`);
  }
});

test('policy：publicPolicy/publicPages 不泄露站点绝对路径，页面字段摘要完整', (t) => {
  const { site } = makeSite(t, l1Files());
  const analysis = policyMod.analyzeSite(site);
  const json = JSON.stringify(policyMod.publicPolicy(analysis.policy)) + JSON.stringify(policyMod.publicPages(analysis));
  assert.equal(json.includes(site.path), false);
  assert.equal(json.includes(site.path.replaceAll('\\', '/')), false);
  const home = policyMod.publicPages(analysis).find((p) => p.id === 'page:src/pages/index.astro');
  const hero = home.blocks.find((b) => b.blockId === 'home-hero');
  assert.equal(hero.type, 'hero');
  assert.equal(hero.required, false);
  assert.equal(hero.replaceable, true);
  assert.equal(hero.inExpression, false);
  assert.equal(hero.hideable, true);
  assert.equal(Array.isArray(hero.allowedOps), true);
  assert.equal(Array.isArray(hero.protectedReasons), true);
});

/* ================================================================== */
/* 6. tx 路径安全 / 日志恢复 / 幂等                                     */
/* ================================================================== */

test('tx.normalizeRel：拒绝穿越/绝对路径/盘符/UNC/ADS/保留名/编码穿越/控制字符/超长', () => {
  const bad = [
    '', ' ', ' a.txt', 'a.txt ', '../a', 'a/../../b', 'a/./b', '/etc/passwd', 'C:\\Windows\\x',
    'C:/x', '\\\\server\\share\\x', '//server/share/x', 'a\\b', 'a//b', 'a/b/', 'a:b', 'file.txt:stream',
    'CON', 'con.txt', 'PRN', 'aux.astro', 'NUL.txt', 'COM1', 'LPT9.log',
    'a./b', 'a /b', 'a.', 'a ', 'x\u0000y', 'x\u0001y', '%2e%2e/a', '%2E%2E%2Fa', 'a/%2f/b', 'a?b', 'a*b', 'a<b', 'a>b', 'a|b', 'a"b',
    'a'.repeat(261), 'src/pages/../../secret.astro',
  ];
  for (const rel of bad) {
    assert.throws(() => tx.normalizeRel(rel), (e) => e instanceof HttpError, `应拒绝 ${JSON.stringify(rel)}`);
  }
  for (const good of ['index.html', 'src/pages/index.astro', 'src/pages/posts/[...slug].astro', '中文 目录/页面.astro', 'a/b.c.d.css', 'src/pages/2024-01-01.astro']) {
    assert.equal(tx.normalizeRel(good), good);
  }
});

test('tx：resolveSafePath 拒绝符号链接/目录联接（junction）且真实路径必须落在站点内', async (t) => {
  const root = mkTmp(t, 'sf-pe-safe-');
  const outside = mkTmp(t, 'sf-pe-out-');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'ok.astro'), 'ok');
  fs.writeFileSync(path.join(outside, 'secret.astro'), 'secret');
  // 站点内合法文件
  const ok = await tx.resolveSafePath(root, 'src/ok.astro', { mustExist: true });
  assert.equal(ok.exists, true);
  assert.equal(fs.readFileSync(ok.abs, 'utf8'), 'ok');
  // 创建一个目录联接（Windows 无需管理员；其它平台用普通符号链接）
  const linkPath = path.join(root, 'src', 'linked');
  fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, '当前平台应支持创建目录链接/junction，以真实验证链接逃逸拒绝');
  await assert.rejects(
    () => tx.resolveSafePath(root, 'src/linked/secret.astro', { mustExist: false }),
    (e) => e instanceof HttpError && e.code === 'PATH_SYMLINK' && e.status === 403,
  );
  await assert.rejects(
    () => tx.ensureSafeParent(root, 'src/linked/new.astro'),
    (e) => e instanceof HttpError && (e.code === 'PATH_SYMLINK' || e.status === 403),
  );
  // 写入不存在文件时必须父目录真实存在且合法
  await assert.rejects(() => tx.ensureSafeParent(root, 'src/missing/new.astro'), (e) => e.code === 'PARENT_NOT_FOUND' || e.status === 404);
  // 不存在的文件返回 exists:false，不创建任何目录
  const miss = await tx.resolveSafePath(root, 'src/new-file.astro');
  assert.equal(miss.exists, false);
  assert.equal(fs.existsSync(path.join(root, 'src', 'new-file.astro')), false);
  await assert.rejects(() => tx.resolveSafePath(root, 'src/new-file.astro', { mustExist: true }), (e) => e.status === 404);
  // 敏感路径辅助
  assert.equal(tx.isSafeRelativeRel('.git/config'), false);
  assert.equal(tx.isSafeRelativeRel('node_modules/a.js'), false);
  assert.equal(tx.isSafeRelativeRel('.env'), false);
  assert.equal(tx.isSafeRelativeRel('src/pages/index.astro'), true);
});

test('tx：journal 崩溃恢复（全提交/全回滚/混合保留并警告）与临时文件清理', async (t) => {
  const root = mkTmp(t, 'sf-pe-journal-site-');
  const home = mkTmp(t, 'sf-pe-journal-home-');
  writeFiles(root, { 'src/a.astro': 'old-a', 'src/b.astro': 'old-b' });
  const siteId = uid();
  const oldA = sha256('old-a');
  const oldB = sha256('old-b');
  const newA = sha256('new-a');
  const newB = sha256('new-b');
  const baseJournal = {
    version: 1, siteId, kind: 'save', requestId: 'req-j', snapshotId: 'snap_x', phase: 'writing',
    files: [
      { rel: 'src/a.astro', action: 'write', existed: true, oldSha256: oldA, oldSize: 5, newSha256: newA, newSize: 5 },
      { rel: 'src/b.astro', action: 'write', existed: true, oldSha256: oldB, oldSize: 5, newSha256: newB, newSize: 5 },
    ],
  };
  // 混合：a 新内容、b 旧内容 → 保留 journal 并告警
  fs.writeFileSync(path.join(root, 'src/a.astro'), 'new-a');
  fs.writeFileSync(path.join(root, 'src/b.astro'), 'third-content');
  fs.writeFileSync(path.join(root, 'src/.sf-tmp-1-2-abcd'), 'leftover');
  await tx.writeJournal(siteId, baseJournal, { homeDir: home });
  const mixed = await tx.recoverSiteJournal(siteId, root, { homeDir: home });
  assert.equal(mixed.status, 'recovery-required');
  assert.deepEqual(mixed.mixed, ['src/b.astro']);
  assert.ok(mixed.warnings.some((w) => w.code === 'JOURNAL_RECOVERY_REQUIRED'));
  assert.ok(await tx.readJournal(siteId, { homeDir: home }), '混合状态必须保留 journal');
  assert.equal(fs.existsSync(path.join(root, 'src/.sf-tmp-1-2-abcd')), false, '残留临时文件应被清理');

  // 全旧 → 视为未发生（移除 journal，不覆盖磁盘）
  fs.writeFileSync(path.join(root, 'src/a.astro'), 'old-a');
  fs.writeFileSync(path.join(root, 'src/b.astro'), 'old-b');
  const rolledBack = await tx.recoverSiteJournal(siteId, root, { homeDir: home });
  assert.equal(rolledBack.status, 'rolled-back');
  assert.equal(await tx.readJournal(siteId, { homeDir: home }), null);
  assert.equal(fs.readFileSync(path.join(root, 'src/a.astro'), 'utf8'), 'old-a');

  // 全新 → 视为已提交（移除 journal）
  await tx.writeJournal(siteId, baseJournal, { homeDir: home });
  fs.writeFileSync(path.join(root, 'src/a.astro'), 'new-a');
  fs.writeFileSync(path.join(root, 'src/b.astro'), 'new-b');
  const committed = await tx.recoverSiteJournal(siteId, root, { homeDir: home });
  assert.equal(committed.status, 'committed');
  assert.equal(await tx.readJournal(siteId, { homeDir: home }), null);
  assert.equal(fs.readFileSync(path.join(root, 'src/b.astro'), 'utf8'), 'new-b');

  // 删除类 journal：action=delete 且文件已不存在 → 新状态
  const delJournal = {
    version: 1, siteId, kind: 'rollback', requestId: 'req-del', snapshotId: 'snap_y', phase: 'writing',
    files: [{ rel: 'src/a.astro', action: 'delete', existed: true, oldSha256: oldA, oldSize: 5, newSha256: null, newSize: 0 }],
  };
  fs.rmSync(path.join(root, 'src/a.astro'));
  await tx.writeJournal(siteId, delJournal, { homeDir: home });
  const delReport = await tx.recoverSiteJournal(siteId, root, { homeDir: home });
  assert.equal(delReport.status, 'committed');

  // 未知站点的 journal 不影响其它站点
  const reports = await tx.recoverJournals([{ id: siteId, path: root }], { homeDir: home });
  assert.deepEqual(reports, []);
});

test('tx：幂等缓存（完成缓存/进行中 409/过期失效/容量上限）', () => {
  let clock = 1000;
  const cache = tx.createIdempotencyCache({ ttlMs: 100, max: 2, now: () => clock });
  const t1 = cache.begin('k1');
  assert.equal(t1.hit, false);
  assert.throws(() => cache.begin('k1'), (e) => e.code === 'IN_PROGRESS' && e.status === 409);
  t1.finish({ value: 1 });
  const hit = cache.begin('k1');
  assert.equal(hit.hit, true);
  assert.deepEqual(hit.result, { value: 1 });
  const t2 = cache.begin('k2'); t2.abort();
  const t2b = cache.begin('k2');
  assert.equal(t2b.hit, false, 'abort 后可重新执行');
  t2b.finish({ value: 2 });
  const t3 = cache.begin('k3'); t3.finish({ value: 3 });
  // 容量 2：k1 被淘汰
  const k1b = cache.begin('k1');
  assert.equal(k1b.hit, false);
  k1b.abort();
  clock += 500;
  const k2c = cache.begin('k2');
  assert.equal(k2c.hit, false);
  k2c.abort();
});

/* ================================================================== */
/* 7. files.mjs：读取、保存事务、冲突、故障注入                         */
/* ================================================================== */

function setupL1(t, extraFiles = {}) {
  const filesMap = { ...l1Files(), ...extraFiles };
  const { root, home, site } = makeSite(t, filesMap);
  const analysis = policyMod.analyzeSite(site);
  const mgr = locks.createLockManager();
  const lock = mgr.acquire(site.id, { clientId: 'client-a', tabId: 'tab-1', holderLabel: '测试会话' });
  const lockCheck = (siteId, lockId) => mgr.checkWriteLock(siteId, lockId);
  return { root, home, site, analysis, mgr, lock, lockCheck, filesMap };
}

async function baselineOf(site, policy, rel) {
  const file = await files.readEditableFile(site, policy, rel);
  return { file, baseline: file.exists ? { sha256: file.sha256, size: file.size } : null };
}

test('files.readEditableFile：UTF-8/BOM/EOL/frontmatter/siteImport 元数据与只读降级', async (t) => {
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  const crlfContent = '---\r\nimport site from \'../data/site.json\';\r\n---\r\n<!-- sf-contract:1 -->\r\n<section data-sf-block="crlf-hero" data-sf-block-type="hero" data-sf-replaceable>正文</section>\r\n';
  const { root, site, analysis } = setupL1(t);
  fs.writeFileSync(path.join(root, 'src/pages/crlf.astro'), Buffer.concat([bom, Buffer.from(crlfContent, 'utf8')]));
  fs.writeFileSync(path.join(root, 'src/pages/bin.astro'), Buffer.from([0x41, 0x00, 0x42]));
  fs.writeFileSync(path.join(root, 'src/pages/badutf.astro'), Buffer.from([0xFF, 0xFE, 0x41]));
  fs.writeFileSync(path.join(root, 'src/pages/huge.astro'), 'x'.repeat(256 * 1024 + 10));

  const index = await files.readEditableFile(site, analysis.policy, 'src/pages/index.astro');
  assert.equal(index.exists, true);
  assert.equal(index.kind, 'astro');
  assert.equal(index.readOnly, false);
  assert.equal(index.eol, '\n');
  assert.equal(index.bom, false);
  assert.equal(index.siteImport, true);
  assert.equal(index.sha256, sha256(fs.readFileSync(path.join(root, 'src/pages/index.astro'))));
  assert.equal(index.size, fs.statSync(path.join(root, 'src/pages/index.astro')).size);
  assert.ok(index.frontmatterSpan && index.frontmatterSpan.end > 0);
  assert.equal(index.frontmatterSpan.sha256, sha256(index.content.slice(0, index.frontmatterSpan.end)));
  assert.equal(index.rules.frontmatterLocked, true);
  assert.equal(index.baseline.sha256, index.sha256);

  const crlf = await files.readEditableFile(site, analysis.policy, 'src/pages/crlf.astro');
  assert.equal(crlf.bom, true);
  assert.equal(crlf.content.charCodeAt(0) === 0xFEFF, false, 'content 不包含 BOM 字符');
  assert.equal(crlf.eol, '\r\n');
  assert.equal(crlf.siteImport, true);
  assert.equal(crlf.frontmatterSpan.sha256, sha256(crlf.content.slice(0, crlf.frontmatterSpan.end)));

  const bin = await files.readEditableFile(site, analysis.policy, 'src/pages/bin.astro');
  assert.equal(bin.exists, true);
  assert.equal(bin.content, null);
  assert.equal(bin.readOnly, true);
  assert.equal(bin.reason, 'BINARY_CONTENT');
  assert.equal(bin.rules.editable, false);

  const bad = await files.readEditableFile(site, analysis.policy, 'src/pages/badutf.astro');
  assert.equal(bad.content, null);
  assert.equal(bad.readOnly, true);
  assert.equal(bad.reason, 'INVALID_ENCODING');

  const huge = await files.readEditableFile(site, analysis.policy, 'src/pages/huge.astro');
  assert.equal(huge.exists, true);
  assert.equal(huge.readOnly, true);
  assert.equal(huge.reason, 'FILE_TOO_LARGE');

  // 缺失文件返回 exists:false，不抛错
  const missing = await files.readEditableFile(site, analysis.policy, 'src/pages/none.astro');
  assert.equal(missing.exists, false);
  assert.equal(missing.reason, 'NOT_FOUND');
  assert.equal(missing.readOnly, true);
  // 不可写路径/穿越被拒
  await assert.rejects(() => files.readEditableFile(site, analysis.policy, 'package.json'), (e) => e.status === 403 && e.code === 'PATH_FORBIDDEN');
  await assert.rejects(() => files.readEditableFile(site, analysis.policy, '../outside.astro'), (e) => e.status === 400 && e.code === 'PATH_INVALID');
  await assert.rejects(() => files.readEditableFile(site, analysis.policy, '.env'), (e) => e.status === 403);
});

test('files.readFilesBatch：数量/重复/越界/总量限制与白名单', async (t) => {
  const { root, site, analysis } = setupL1(t);
  const res = await files.readFilesBatch({ site, policy: analysis.policy, paths: ['src/pages/index.astro', 'src/styles/global.css', 'src/data/site.json'] });
  assert.equal(res.files.length, 3);
  assert.ok(res.totalBytes > 0);
  await assert.rejects(() => files.readFilesBatch({ site, policy: analysis.policy, paths: [] }), (e) => e.code === 'INVALID_PATHS');
  await assert.rejects(() => files.readFilesBatch({ site, policy: analysis.policy, paths: ['src/pages/index.astro', 'src/pages/index.astro'] }), (e) => e.code === 'DUPLICATE_PATH');
  await assert.rejects(() => files.readFilesBatch({ site, policy: analysis.policy, paths: ['package.json'] }), (e) => e.status === 403);
  await assert.rejects(() => files.readFilesBatch({ site, policy: analysis.policy, paths: ['src/pages/../../secret.astro'] }), (e) => e.status === 400);
  const many = Array.from({ length: 17 }, (_v, i) => `src/pages/p${i}.astro`);
  await assert.rejects(() => files.readFilesBatch({ site, policy: analysis.policy, paths: many }), (e) => e.code === 'TOO_MANY_PATHS');
  // 总量 > 4MB 拒绝（L2a 允许任意多个 CSS）
  const l2aFiles = { 'package.json': '{"dependencies":{"astro":"^5"}}', 'src/styles/a.css': 'a{}' };
  for (let i = 0; i < 9; i += 1) l2aFiles[`src/styles/big${i}.css`] = `${'x'.repeat(500 * 1024)}`;
  const l2a = makeSite(t, l2aFiles, { templateId: '', brandFile: '' });
  const l2aAnalysis = policyMod.analyzeSite(l2a.site);
  await assert.rejects(
    () => files.readFilesBatch({ site: l2a.site, policy: l2aAnalysis.policy, paths: Object.keys(l2aFiles).filter((r) => r.endsWith('.css')) }),
    (e) => e.status === 413 && e.code === 'READ_TOO_LARGE',
  );
  // 读取本身不修改文件
  assert.equal(fs.readFileSync(path.join(root, 'src/pages/index.astro'), 'utf8'), L1_INDEX);
});

test('files.saveFilesTransaction：多文件保存、frontmatter 字节保真、快照/日志/基线/lease 释放', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const idxRel = 'src/pages/index.astro';
  const cssRel = 'src/styles/global.css';
  const brandRel = 'src/data/site.json';
  const { file: idxFile } = await baselineOf(site, analysis.policy, idxRel);
  const { file: cssFile } = await baselineOf(site, analysis.policy, cssRel);
  const { file: brandFile } = await baselineOf(site, analysis.policy, brandRel);
  const fmRaw = idxFile.content.slice(0, idxFile.frontmatterSpan.end);
  const newIdx = idxFile.content.replace('你好，世界', '欢迎来到新站点');
  const newCss = `${cssFile.content}\n/* appended */\n.hero { color: red; }\n`;
  const brandData = JSON.parse(brandFile.content);
  brandData.title = '新标题';
  const newBrand = `${JSON.stringify(brandData, null, 2)}\n`;

  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-save-happy-1',
    lockId: lock.lockId,
    files: [
      { rel: idxRel, content: newIdx, baseline: { sha256: idxFile.sha256, size: idxFile.size } },
      { rel: cssRel, content: newCss, baseline: { sha256: cssFile.sha256, size: cssFile.size } },
      { rel: brandRel, content: newBrand, baseline: { sha256: brandFile.sha256, size: brandFile.size } },
    ],
  }, { homeDir: home, lockCheck });
  assert.equal(res.ok, true);
  assert.equal(res.unchanged, false);
  assert.match(res.snapshotId, /^snap_[0-9a-f]{16}$/);
  assert.equal(res.files.length, 3);
  for (const b of res.files) {
    const disk = fs.readFileSync(path.join(root, b.rel));
    assert.equal(b.sha256, sha256(disk));
    assert.equal(b.size, disk.length);
    assert.equal(b.exists, true);
    assert.ok(b.mtimeMs > 0);
  }
  // 磁盘内容与 frontmatter 字节保真
  const diskIdx = fs.readFileSync(path.join(root, idxRel), 'utf8');
  assert.equal(diskIdx, newIdx);
  assert.ok(diskIdx.includes('欢迎来到新站点'));
  assert.equal(diskIdx.slice(0, fmRaw.length), fmRaw);
  assert.equal(sha256(diskIdx.slice(0, fmRaw.length)), idxFile.frontmatterSpan.sha256);
  assert.equal(fs.readFileSync(path.join(root, cssRel), 'utf8'), newCss);
  const diskBrand = JSON.parse(fs.readFileSync(path.join(root, brandRel), 'utf8'));
  assert.equal(diskBrand.title, '新标题');
  assert.deepEqual(diskBrand.extraUnknown, { keep: true });
  // 快照记录保存前内容 + journal 已移除 + lease 释放
  const snap = await snapshots.getSnapshot({ siteId: site.id, homeDir: home, snapshotId: res.snapshotId });
  assert.equal(snap.kind, 'save');
  assert.deepEqual(snap.files.map((f) => f.rel).sort(), [brandRel, cssRel, idxRel].sort());
  assert.ok(snap.files.every((f) => f.existed));
  const oldIdx = await snapshots.readSnapshotFile({ siteId: site.id, homeDir: home, snapshotId: res.snapshotId, rel: idxRel });
  assert.equal(oldIdx.content, idxFile.content);
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 保存后读取新的基线
  const after = await files.readEditableFile(site, analysis.policy, idxRel);
  assert.equal(after.sha256, res.files.find((f) => f.rel === idxRel).sha256);
});

test('files.saveFilesTransaction：BOM 与 CRLF 字节保真（未改区间原样写回）', async (t) => {
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  const crlfContent = '---\r\nimport site from \'../data/site.json\';\r\n---\r\n<!-- sf-contract:1 -->\r\n<section data-sf-block="crlf-hero" data-sf-block-type="hero" data-sf-replaceable>旧文本</section>\r\n';
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t, { 'src/pages/crlf.astro': Buffer.concat([bom, Buffer.from(crlfContent, 'utf8')]) });
  const read = await files.readEditableFile(site, analysis.policy, 'src/pages/crlf.astro');
  assert.equal(read.bom, true);
  assert.equal(read.eol, '\r\n');
  const updated = read.content.replace('旧文本', '新文本');
  assert.equal(updated.includes('\r\n'), true);
  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-crlf-1', lockId: lock.lockId,
    files: [{ rel: 'src/pages/crlf.astro', content: updated, baseline: { sha256: read.sha256, size: read.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(res.ok, true);
  const bytes = fs.readFileSync(path.join(root, 'src/pages/crlf.astro'));
  assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM 应保留');
  const text = bytes.subarray(3).toString('utf8');
  assert.ok(text.includes('新文本'));
  assert.equal(text.includes('\n') && !text.includes('\r\n'), false, 'CRLF 不应被改成 LF');
  assert.equal((text.match(/\r\n/g) || []).length, (crlfContent.match(/\r\n/g) || []).length);
  assert.equal(text.slice(0, read.frontmatterSpan.end), crlfContent.slice(0, read.frontmatterSpan.end));
});

test('files.saveFilesTransaction：frontmatter 区只读（改/删 frontmatter → 409 FRONTMATTER_LOCKED 零写入）', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const rel = 'src/pages/index.astro';
  const { file } = await baselineOf(site, analysis.policy, rel);
  const originalDisk = fs.readFileSync(path.join(root, rel));
  // 改 frontmatter 内的注释文本（等价改 import 路径）
  const changedFm = file.content.replace("import site from '../data/site.json';", "import site from '../data/other.json';");
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fm-1', lockId: lock.lockId,
    files: [{ rel, content: changedFm, baseline: { sha256: file.sha256, size: file.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'FRONTMATTER_LOCKED');
  assert.deepEqual(fs.readFileSync(path.join(root, rel)), originalDisk);
  // 删掉 frontmatter
  const noFm = file.content.slice(file.frontmatterSpan.end);
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fm-2', lockId: lock.lockId,
    files: [{ rel, content: noFm, baseline: { sha256: file.sha256, size: file.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.code === 'FRONTMATTER_LOCKED');
  // 只改正文（frontmatter 原样）→ 成功
  const okContent = file.content.replace('最新文章', '最近的文字');
  const ok = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fm-3', lockId: lock.lockId,
    files: [{ rel, content: okContent, baseline: { sha256: file.sha256, size: file.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(ok.ok, true);
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, 1);
});

test('files.saveFilesTransaction：基线冲突（modified/deleted/created）零写入、显式覆盖需匹配 expected', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const idxRel = 'src/pages/index.astro';
  const { file: idx } = await baselineOf(site, analysis.policy, idxRel);
  const submitted = idx.content.replace('你好，世界', '我的修改');
  const external = idx.content.replace('你好，世界', '外部修改');
  fs.writeFileSync(path.join(root, idxRel), external);
  const diskSha = sha256(fs.readFileSync(path.join(root, idxRel)));
  const snapCount0 = (await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total;
  // normal 冲突
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-1', lockId: lock.lockId,
    files: [{ rel: idxRel, content: submitted, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'CONFLICT');
    assert.equal(e.details.conflicts.length, 1);
    const c = e.details.conflicts[0];
    assert.equal(c.rel, idxRel);
    assert.equal(c.reason, 'modified');
    assert.equal(c.baselineSha, idx.sha256);
    assert.equal(c.disk.exists, true);
    assert.equal(c.disk.sha256, diskSha);
    assert.ok(c.disk.size > 0);
    assert.ok(typeof c.disk.mtimeMs === 'number');
    assert.ok(e.details.diskTime);
    return true;
  });
  assert.equal(fs.readFileSync(path.join(root, idxRel), 'utf8'), external, '冲突时磁盘零写入');
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, snapCount0, '冲突不建快照');
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);

  // overwrite 但 expected 不匹配 → 仍冲突
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-2', lockId: lock.lockId, mode: 'overwrite', expected: { [idxRel]: '0'.repeat(64) },
    files: [{ rel: idxRel, content: submitted, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.code === 'CONFLICT');
  assert.equal(fs.readFileSync(path.join(root, idxRel), 'utf8'), external);

  // overwrite 且 expected 匹配磁盘当前哈希 → 覆盖成功，快照保留磁盘版本
  const overwrite = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-3', lockId: lock.lockId, mode: 'overwrite', expected: { [idxRel]: diskSha },
    files: [{ rel: idxRel, content: submitted, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(overwrite.ok, true);
  assert.equal(fs.readFileSync(path.join(root, idxRel), 'utf8'), submitted);
  const snapOver = await snapshots.readSnapshotFile({ siteId: site.id, homeDir: home, snapshotId: overwrite.snapshotId, rel: idxRel });
  assert.equal(snapOver.content, external, '覆盖前快照必须保存磁盘版本');

  // 文件被外部删除 → deleted 冲突；overwrite expected null 可重建
  const afterOv = await files.readEditableFile(site, analysis.policy, idxRel);
  fs.rmSync(path.join(root, idxRel));
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-4', lockId: lock.lockId,
    files: [{ rel: idxRel, content: afterOv.content.replace('我的修改', '重建'), baseline: { sha256: afterOv.sha256, size: afterOv.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.code === 'CONFLICT' && e.details.conflicts[0].reason === 'deleted');
  const recreated = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-5', lockId: lock.lockId, mode: 'overwrite', expected: { [idxRel]: null },
    files: [{ rel: idxRel, content: afterOv.content.replace('我的修改', '重建'), baseline: { sha256: afterOv.sha256, size: afterOv.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(recreated.ok, true);
  const snapRecreated = await snapshots.getSnapshot({ siteId: site.id, homeDir: home, snapshotId: recreated.snapshotId });
  assert.equal(snapRecreated.files.find((f) => f.rel === idxRel).existed, false, '文件缺失时保存前快照记录 existed:false');
  assert.ok(fs.readFileSync(path.join(root, idxRel), 'utf8').includes('重建'));

  // 客户端认为新建（baseline null）但磁盘已存在 → created 冲突
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-conf-6', lockId: lock.lockId,
    files: [{ rel: idxRel, content: submitted.replace('我的修改', '新建?'), baseline: null }],
  }, { homeDir: home, lockCheck }), (e) => e.code === 'CONFLICT' && e.details.conflicts[0].reason === 'created');
});

test('files.saveFilesTransaction：新建文件（baseline null）与父目录规则', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const rel = 'src/pages/fresh.astro';
  const content = '---\nconst n = 1;\n---\n<!-- sf-contract:1 -->\n<section data-sf-block="fresh-hero" data-sf-block-type="hero" data-sf-replaceable>新页面</section>\n';
  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-new-1', lockId: lock.lockId,
    files: [{ rel, content, baseline: null }],
  }, { homeDir: home, lockCheck });
  assert.equal(res.ok, true);
  assert.equal(fs.readFileSync(path.join(root, rel), 'utf8'), content);
  const snap = await snapshots.getSnapshot({ siteId: site.id, homeDir: home, snapshotId: res.snapshotId });
  assert.equal(snap.files[0].existed, false);
  const missingParent = 'src/pages/brand-new/deep.astro';
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-new-2', lockId: lock.lockId,
    files: [{ rel: missingParent, content, baseline: null }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 404 && e.code === 'PARENT_NOT_FOUND');
  assert.equal(fs.existsSync(path.join(root, missingParent)), false);
});

test('files.saveFilesTransaction：区块 ID 全站唯一（跨文件/文件内）与契约校验零写入', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const idxRel = 'src/pages/index.astro';
  const aboutRel = 'src/pages/about.astro';
  const { file: idx } = await baselineOf(site, analysis.policy, idxRel);
  const { file: about } = await baselineOf(site, analysis.policy, aboutRel);
  const origIdx = fs.readFileSync(path.join(root, idxRel));
  const origAbout = fs.readFileSync(path.join(root, aboutRel));

  // 文件内重复 ID
  const dupInFile = idx.content.replace('data-sf-block="home-section-head"', 'data-sf-block="home-hero"');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-1', lockId: lock.lockId,
    files: [{ rel: idxRel, content: dupInFile, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'BLOCK_ID_DUPLICATE');
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx);

  // 与其它现有页面重复（about-card 改成 home-hero）
  const dupAcross = about.content.replace('data-sf-block="about-card"', 'data-sf-block="home-hero"');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-2', lockId: lock.lockId,
    files: [{ rel: aboutRel, content: dupAcross, baseline: { sha256: about.sha256, size: about.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'BLOCK_ID_DUPLICATE' && e.details.blockId === 'home-hero');
  assert.deepEqual(fs.readFileSync(path.join(root, aboutRel)), origAbout);

  // 同一次保存内两个文件互相重复
  const idxNew = idx.content.replace('data-sf-block="home-section-head"', 'data-sf-block="shared-new"');
  const aboutNew = about.content.replace('data-sf-block="about-card"', 'data-sf-block="shared-new"');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-3', lockId: lock.lockId,
    files: [
      { rel: idxRel, content: idxNew, baseline: { sha256: idx.sha256, size: idx.size } },
      { rel: aboutRel, content: aboutNew, baseline: { sha256: about.sha256, size: about.size } },
    ],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'BLOCK_ID_DUPLICATE');
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx);
  assert.deepEqual(fs.readFileSync(path.join(root, aboutRel)), origAbout);
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, 0);

  // 非法 ID / 缺 type / 属性不在区块上
  const badId = idx.content.replace('data-sf-block="home-hero"', 'data-sf-block="Bad_ID"');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-4', lockId: lock.lockId,
    files: [{ rel: idxRel, content: badId, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'BLOCK_ID_INVALID');
  const missingType = idx.content.replace(' data-sf-block-type="hero"', '');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-5', lockId: lock.lockId,
    files: [{ rel: idxRel, content: missingType, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'BLOCK_TYPE_MISSING');
  const badAttr = idx.content.replace('<h2>最新文章</h2>', '<h2 data-sf-required>最新文章</h2>');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-dup-6', lockId: lock.lockId,
    files: [{ rel: idxRel, content: badAttr, baseline: { sha256: idx.sha256, size: idx.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'BLOCK_ATTRIBUTE_INVALID');
});

test('files.saveFilesTransaction：site.json 字段白名单（url/未知字段锁定，非法 JSON/形状拒绝）', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const rel = 'src/data/site.json';
  const { file } = await baselineOf(site, analysis.policy, rel);
  const data = JSON.parse(file.content);
  const baseline = { sha256: file.sha256, size: file.size };

  // 修改 url → FIELD_LOCKED
  const urlChanged = { ...data, url: 'https://evil.example' };
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-brand-1', lockId: lock.lockId,
    files: [{ rel, content: JSON.stringify(urlChanged, null, 2), baseline }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'FIELD_LOCKED' && e.details.field === 'url');
  // 删除未知字段 → FIELD_LOCKED
  const dropped = { ...data }; delete dropped.extraUnknown;
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-brand-2', lockId: lock.lockId,
    files: [{ rel, content: JSON.stringify(dropped, null, 2), baseline }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'FIELD_LOCKED');
  // 非法 JSON
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-brand-3', lockId: lock.lockId,
    files: [{ rel, content: '{ bad json', baseline }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'INVALID_BRAND');
  // 非法形状
  for (const badShape of [
    { ...data, nav: 'x' },
    { ...data, nav: [{ href: '/' }] },
    { ...data, nav: [{ label: 'x'.repeat(31), href: '/' }] },
    { ...data, nav: [{ label: 'x', href: 5 }] },
    { ...data, about: 5 },
    { ...data, about: ['ok', 3] },
    { ...data, title: 5 },
  ]) {
    await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
      requestId: `req-brand-shape-${Math.random().toString(16).slice(2, 8)}`, lockId: lock.lockId,
      files: [{ rel, content: JSON.stringify(badShape), baseline }],
    }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'INVALID_BRAND');
  }
  // 允许字段变更 + 未知字段保留
  const okData = { ...data, title: '新标题', nav: [{ label: '首页', href: '/' }], about: ['新段落'] };
  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-brand-4', lockId: lock.lockId,
    files: [{ rel, content: `${JSON.stringify(okData, null, 2)}\n`, baseline }],
  }, { homeDir: home, lockCheck });
  assert.equal(res.ok, true);
  const saved = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  assert.equal(saved.title, '新标题');
  assert.deepEqual(saved.extraUnknown, { keep: true });
  assert.equal(saved.url, 'https://example.com');
});

test('files.saveFilesTransaction：托管 CSS 校验/补齐、损坏 409 与普通 CSS 括号检查', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const sfRel = 'src/styles/sf-custom.css';
  const cssRel = 'src/styles/global.css';
  const { file: sf } = await baselineOf(site, analysis.policy, sfRel);
  const { file: css } = await baselineOf(site, analysis.policy, cssRel);
  const origSf = fs.readFileSync(path.join(root, sfRel));
  const origCss = fs.readFileSync(path.join(root, cssRel));

  // 缺失 sf:base 段 → 保存时补齐并规范化 blocks
  const noBase = `${managed.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 10px; color: #111; }\n${managed.SF_BLOCKS_END}\n`;
  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-1', lockId: lock.lockId,
    files: [{ rel: sfRel, content: noBase, baseline: { sha256: sf.sha256, size: sf.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(res.ok, true);
  const diskSf = fs.readFileSync(path.join(root, sfRel), 'utf8');
  const parsed = managed.parseManagedCss(diskSf);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.sections.base.content.trim(), managed.SF_BASE_RULE);
  assert.match(diskSf, /\[data-sf-block="home-hero"\] \{ padding-block: 10px; color: #111; \}/);

  // 托管段损坏（缺结束标记）→ 409 MANAGED_CSS_BROKEN 零写入
  fs.writeFileSync(path.join(root, sfRel), origSf);
  const sf2 = await baselineOf(site, analysis.policy, sfRel);
  const broken = `${managed.SF_BASE_START}\n${managed.SF_BASE_RULE}\n`;
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-2', lockId: lock.lockId,
    files: [{ rel: sfRel, content: broken, baseline: { sha256: sf2.file.sha256, size: sf2.file.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'MANAGED_CSS_BROKEN');
  assert.deepEqual(fs.readFileSync(path.join(root, sfRel)), origSf);

  // sf:blocks 非法属性 → 409 MANAGED_CSS_INVALID 零写入
  const badBlocks = `${managed.SF_BASE_START}\n${managed.SF_BASE_RULE}\n${managed.SF_BASE_END}\n\n${managed.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { position: fixed; }\n${managed.SF_BLOCKS_END}\n`;
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-3', lockId: lock.lockId,
    files: [{ rel: sfRel, content: badBlocks, baseline: { sha256: sf2.file.sha256, size: sf2.file.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'MANAGED_CSS_INVALID');
  assert.deepEqual(fs.readFileSync(path.join(root, sfRel)), origSf);

  // sf:theme 含 !important → 409 MANAGED_CSS_INVALID 零写入
  const badTheme = `${managed.SF_BASE_START}\n${managed.SF_BASE_RULE}\n${managed.SF_BASE_END}\n\n${managed.SF_BLOCKS_START}\n${managed.SF_BLOCKS_END}\n\n${managed.SF_THEME_START}\n.sf-card { color: red !important; }\n${managed.SF_THEME_END}\n`;
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-4', lockId: lock.lockId,
    files: [{ rel: sfRel, content: badTheme, baseline: { sha256: sf2.file.sha256, size: sf2.file.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 409 && e.code === 'MANAGED_CSS_INVALID');
  assert.deepEqual(fs.readFileSync(path.join(root, sfRel)), origSf);

  // global.css 括号不配对 → 400 CSS_INVALID 零写入
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-5', lockId: lock.lockId,
    files: [{ rel: cssRel, content: `${css.content}\n.broken { color: red;\n`, baseline: { sha256: css.sha256, size: css.size } }],
  }, { homeDir: home, lockCheck }), (e) => e.status === 400 && e.code === 'CSS_INVALID');
  assert.deepEqual(fs.readFileSync(path.join(root, cssRel)), origCss);
  // 合法 CSS 编辑保存成功
  const okCss = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-css-6', lockId: lock.lockId,
    files: [{ rel: cssRel, content: `${css.content}\n/* fine */\n`, baseline: { sha256: css.sha256, size: css.size } }],
  }, { homeDir: home, lockCheck });
  assert.equal(okCss.ok, true);
});

test('files.saveFilesTransaction：请求字段/大小/baseline/mode/文件数校验', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const rel = 'src/pages/index.astro';
  const { file } = await baselineOf(site, analysis.policy, rel);
  const base = { sha256: file.sha256, size: file.size };
  const opts = { homeDir: home, lockCheck };
  const run = (req) => files.saveFilesTransaction(site, analysis.policy, { lockId: lock.lockId, ...req }, opts);
  await assert.rejects(() => run({ files: [] }), (e) => e.code === 'INVALID_REQUEST_ID');
  await assert.rejects(() => run({ requestId: 'bad id with space', files: [{ rel, content: file.content, baseline: base }] }), (e) => e.code === 'INVALID_REQUEST_ID');
  await assert.rejects(() => run({ requestId: 'req-val-1', files: [{ rel, content: file.content, baseline: base }], mode: 'weird' }), (e) => e.code === 'INVALID_MODE');
  await assert.rejects(() => run({ requestId: 'req-val-2', files: [] }), (e) => e.code === 'INVALID_FILES');
  await assert.rejects(() => run({ requestId: 'req-val-3', files: [{ rel, content: file.content }] }), (e) => e.code === 'INVALID_BASELINE');
  await assert.rejects(() => run({ requestId: 'req-val-4', files: [{ rel, content: file.content, baseline: { sha256: 'xyz', size: 1 } }] }), (e) => e.code === 'INVALID_BASELINE');
  await assert.rejects(() => run({ requestId: 'req-val-5', files: [{ rel, content: file.content, baseline: base, extra: 1 }] }), (e) => e.code === 'INVALID_FIELD');
  await assert.rejects(() => run({ requestId: 'req-val-6', files: [{ rel, content: file.content, baseline: base, kind: 'weird' }] }), (e) => e.code === 'INVALID_KIND');
  await assert.rejects(() => run({ requestId: 'req-val-7', files: [{ rel, content: 'x'.repeat(256 * 1024 + 1), baseline: base }] }), (e) => e.status === 413 && e.code === 'FILE_TOO_LARGE');
  await assert.rejects(() => run({ requestId: 'req-val-8', files: [{ rel: 'package.json', content: '{}', baseline: null }] }), (e) => e.status === 403);
  await assert.rejects(() => run({ requestId: 'req-val-9', files: [{ rel: '.env', content: 'SECRET=1', baseline: null }] }), (e) => e.status === 403);
  await assert.rejects(() => run({ requestId: 'req-val-10', files: [{ rel: '../evil.astro', content: 'x', baseline: null }] }), (e) => e.status === 400);
  await assert.rejects(() => run({ requestId: 'req-val-11', files: [{ rel, content: file.content, baseline: base }, { rel, content: file.content, baseline: base }] }), (e) => e.code === 'DUPLICATE_REL');
  await assert.rejects(() => run({ requestId: 'req-val-12', files: [{ rel, content: file.content, baseline: base }], note: 'n'.repeat(501) }), (e) => e.code === 'INVALID_NOTE');
  // 批量总量 > 2MB（L2a 允许任意 css）
  const l2aFiles = { 'package.json': '{"dependencies":{"astro":"^5"}}' };
  for (let i = 0; i < 5; i += 1) l2aFiles[`src/styles/big${i}.css`] = 'a{}';
  const l2a = makeSite(t, l2aFiles, { templateId: '', brandFile: '' });
  const l2aAnalysis = policyMod.analyzeSite(l2a.site);
  const mgr2 = locks.createLockManager();
  const lock2 = mgr2.acquire(l2a.site.id, { clientId: 'c2', tabId: 't2' });
  const bigFiles = Object.keys(l2aFiles).filter((r) => r.endsWith('.css')).map((r) => ({
    rel: r, content: 'a'.repeat(500 * 1024), baseline: null,
  }));
  await assert.rejects(() => files.saveFilesTransaction(l2a.site, l2aAnalysis.policy, {
    requestId: 'req-val-13', lockId: lock2.lockId, files: bigFiles,
  }, { homeDir: l2a.home, lockCheck: (sid, lid) => mgr2.checkWriteLock(sid, lid) }), (e) => e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE');
  // 未改变内容 → unchanged:true，不建快照
  const unchanged = await run({ requestId: 'req-val-14', files: [{ rel, content: file.content, baseline: base }] });
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.snapshotId, null);
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, 0);
  assert.deepEqual(fs.readFileSync(path.join(root, rel)), fs.readFileSync(path.join(root, rel)));
});

test('files.saveFilesTransaction：幂等重放返回同一结果、进行中 409 IN_PROGRESS', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const rel = 'src/pages/index.astro';
  const { file } = await baselineOf(site, analysis.policy, rel);
  const opts = { homeDir: home, lockCheck };
  const req = {
    requestId: 'req-idem-1', lockId: lock.lockId,
    files: [{ rel, content: file.content.replace('你好，世界', '第一次'), baseline: { sha256: file.sha256, size: file.size } }],
  };
  const first = await files.saveFilesTransaction(site, analysis.policy, req, opts);
  assert.equal(first.ok, true);
  const snapshotCount = (await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total;
  const diskAfterFirst = fs.readFileSync(path.join(root, rel));
  // 同一 requestId 重放（即使 baseline 已过期）→ 返回同一结果，不重复写/快照
  const replay = await files.saveFilesTransaction(site, analysis.policy, req, opts);
  assert.deepEqual(replay, first);
  assert.deepEqual(fs.readFileSync(path.join(root, rel)), diskAfterFirst);
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, snapshotCount);

  // 进行中重复 requestId → 409 IN_PROGRESS
  const rel2 = 'src/pages/about.astro';
  const { file: about } = await baselineOf(site, analysis.policy, rel2);
  const req2 = {
    requestId: 'req-idem-2', lockId: lock.lockId,
    files: [{ rel: rel2, content: about.content.replace('关于</h1>', '关于我们</h1>'), baseline: { sha256: about.sha256, size: about.size } }],
  };
  let reachedResolve; const reached = new Promise((r) => { reachedResolve = r; });
  let releaseResolve; const gate = new Promise((r) => { releaseResolve = r; });
  const failpoint = async (event) => {
    if (event === 'write:before') { reachedResolve(); await gate; }
  };
  const p1 = files.saveFilesTransaction(site, analysis.policy, req2, { ...opts, failpoint });
  await reached;
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, req2, opts), (e) => e.status === 409 && e.code === 'IN_PROGRESS');
  releaseResolve();
  const ok = await p1;
  assert.equal(ok.ok, true);
});

test('files.saveFilesTransaction：故障注入（写后失败/写前外部改动/journal 失败/snapshot 失败）补偿恢复', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const idxRel = 'src/pages/index.astro';
  const aboutRel = 'src/pages/about.astro';
  const origIdx = fs.readFileSync(path.join(root, idxRel));
  const origAbout = fs.readFileSync(path.join(root, aboutRel));
  const { file: idx } = await baselineOf(site, analysis.policy, idxRel);
  const { file: about } = await baselineOf(site, analysis.policy, aboutRel);
  const opts = { homeDir: home, lockCheck };

  // 1) 第二个文件写后失败 → 第一个文件补偿恢复，journal 清理，lease 释放，快照保留
  let journalDuringWrite = null;
  const failSecond = async (event, info) => {
    if (event === 'write:afterWrite' && info.rel === aboutRel) throw new Error('injected write failure');
    if (event === 'write:afterVerify' && info.rel === idxRel) {
      journalDuringWrite = await tx.readJournal(site.id, { homeDir: home });
    }
  };
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fault-1', lockId: lock.lockId,
    files: [
      { rel: idxRel, content: idx.content.replace('你好，世界', '不应保留-1'), baseline: { sha256: idx.sha256, size: idx.size } },
      { rel: aboutRel, content: about.content.replace('关于</h1>', '不应保留-1</h1>'), baseline: { sha256: about.sha256, size: about.size } },
    ],
  }, { ...opts, failpoint: failSecond }), (e) => /injected write failure/.test(e.message));
  assert.ok(journalDuringWrite, '写入过程中应存在 journal');
  assert.equal(journalDuringWrite.phase, 'writing');
  assert.equal(journalDuringWrite.files.length, 2);
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx, '已写文件必须补偿恢复');
  assert.deepEqual(fs.readFileSync(path.join(root, aboutRel)), origAbout, '失败文件必须恢复为旧内容');
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null, '补偿后 journal 应移除');
  assert.equal(jobs.isSiteBusy(site.id), false, '失败后租约必须释放');
  const snaps1 = await snapshots.listSnapshots({ siteId: site.id, homeDir: home });
  assert.equal(snaps1.total, 1);
  assert.equal(snaps1.snapshots[0].kind, 'save');
  // 同一 requestId 失败后可重试（未缓存失败结果）
  const retry = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fault-1', lockId: lock.lockId,
    files: [{ rel: idxRel, content: idx.content.replace('你好，世界', '重试成功'), baseline: { sha256: idx.sha256, size: idx.size } }],
  }, opts);
  assert.equal(retry.ok, true);
  assert.ok(fs.readFileSync(path.join(root, idxRel), 'utf8').includes('重试成功'));

  // 2) 写前复核发现外部修改（CAS 窗口）→ 409 CONFLICT 且补偿已写文件
  const curIdx = await files.readEditableFile(site, analysis.policy, idxRel);
  const curAbout = await files.readEditableFile(site, analysis.policy, aboutRel);
  const origIdx2 = fs.readFileSync(path.join(root, idxRel));
  const origAbout2 = fs.readFileSync(path.join(root, aboutRel));
  const externalContent = curAbout.content.replace('关于', '外部横改');
  const injectExternal = async (event, info) => {
    if (event === 'write:before' && info.rel === aboutRel) {
      fs.writeFileSync(path.join(root, aboutRel), externalContent);
    }
  };
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fault-2', lockId: lock.lockId,
    files: [
      { rel: idxRel, content: curIdx.content.replace('重试成功', '不应保留-2'), baseline: { sha256: curIdx.sha256, size: curIdx.size } },
      { rel: aboutRel, content: curAbout.content.replace('关于', '我的-2'), baseline: { sha256: curAbout.sha256, size: curAbout.size } },
    ],
  }, { ...opts, failpoint: injectExternal }), (e) => e.status === 409 && e.code === 'CONFLICT');
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx2, '前一个文件应补偿回旧内容');
  assert.equal(fs.readFileSync(path.join(root, aboutRel), 'utf8'), externalContent, '外部修改保留，不被覆盖');
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 恢复 external 修改以便后续
  fs.writeFileSync(path.join(root, aboutRel), origAbout2);

  // 3) journal 写入后失败 → 零写入并清理 journal
  const curIdx3 = await files.readEditableFile(site, analysis.policy, idxRel);
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fault-3', lockId: lock.lockId,
    files: [{ rel: idxRel, content: curIdx3.content.replace('重试成功', '不应保留-3'), baseline: { sha256: curIdx3.sha256, size: curIdx3.size } }],
  }, { ...opts, failpoint: (event) => { if (event === 'journal:afterWrite') throw new Error('journal boom'); } }), (e) => /journal boom/.test(e.message));
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx2);
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);

  // 4) 快照后失败 → 零写入、journal 不存在、lease 释放
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-fault-4', lockId: lock.lockId,
    files: [{ rel: idxRel, content: curIdx3.content.replace('重试成功', '不应保留-4'), baseline: { sha256: curIdx3.sha256, size: curIdx3.size } }],
  }, { ...opts, failpoint: (event) => { if (event === 'snapshot:after') throw new Error('snapshot boom'); } }), (e) => /snapshot boom/.test(e.message));
  assert.deepEqual(fs.readFileSync(path.join(root, idxRel)), origIdx2);
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);
});

test('files.saveFilesTransaction：写锁 LOCK_LOST、站点租约/任务锁 SITE_BUSY（零写入）', async (t) => {
  const { root, home, site, analysis, lock, lockCheck, mgr } = setupL1(t);
  const rel = 'src/pages/index.astro';
  const { file } = await baselineOf(site, analysis.policy, rel);
  const req = {
    requestId: 'req-lock-1', lockId: lock.lockId,
    files: [{ rel, content: file.content.replace('你好，世界', '写锁测试'), baseline: { sha256: file.sha256, size: file.size } }],
  };
  const opts = { homeDir: home, lockCheck };
  // 缺少/错误 lockId → 409 LOCK_LOST 零写入（不产生快照、不占租约）
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, { ...req, lockId: undefined }, opts), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, { ...req, lockId: 'lock_wrong' }, opts), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home })).total, 0);
  assert.equal(jobs.isSiteBusy(site.id), false);

  // 站点租约被占（另一个短写操作）→ 409 SITE_BUSY 零写入
  const leaseToken = jobs.acquireSiteLease(site.id, '其它保存');
  try {
    assert.equal(jobs.isSiteBusy(site.id), true);
    await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, req, opts), (e) => e.status === 409 && e.code === 'SITE_BUSY');
    assert.equal(fs.readFileSync(path.join(root, rel), 'utf8'), L1_INDEX);
    assert.equal(jobs.isSiteBusy(site.id), true, '外部租约不应被保存失败释放');
  } finally {
    assert.equal(jobs.releaseSiteLease(site.id, leaseToken), true);
  }
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 释放后成功
  const ok = await files.saveFilesTransaction(site, analysis.policy, req, opts);
  assert.equal(ok.ok, true);
  assert.equal(jobs.isSiteBusy(site.id), false);

  // 站点有运行中任务 → 保存 409 SITE_BUSY
  let jobDone;
  const job = jobs.startJob({ type: 'build', title: '占用站点任务', meta: { siteId: site.id } }, async () => {
    await new Promise((resolve) => { jobDone = resolve; });
    return {};
  });
  try {
    await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, {
      ...req, requestId: 'req-lock-2',
      files: [{ rel, content: file.content.replace('你好，世界', '任务占用中'), baseline: { sha256: ok.files[0].sha256, size: ok.files[0].size } }],
    }, opts), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  } finally {
    jobDone();
  }
  await tick(30);
  assert.equal(jobs.getJob(job.id, 0).status, 'success');
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 旧锁被接管后保存 → LOCK_LOST
  const taken = mgr.takeover(site.id, { clientId: 'client-b', tabId: 'tab-2' });
  await assert.rejects(() => files.saveFilesTransaction(site, analysis.policy, { ...req, requestId: 'req-lock-3' }, opts), (e) => e.code === 'LOCK_LOST');
  assert.ok(taken.lockId);
});

test('files.openPageData：page/open 相关文件、区块树与页面类型', async (t) => {
  const { site, analysis } = setupL1(t);
  const home = await files.openPageData({ site, policy: analysis.policy, analysis, pageId: 'page:src/pages/index.astro' });
  const rels = home.files.map((f) => f.rel);
  for (const rel of ['src/pages/index.astro', 'src/layouts/Base.astro', 'src/styles/global.css', 'src/styles/sf-custom.css', 'src/data/site.json']) {
    assert.ok(rels.includes(rel), `相关文件应包含 ${rel}`);
  }
  assert.ok(home.blocks.some((b) => b.blockId === 'home-hero' && b.rel === 'src/pages/index.astro'));
  assert.ok(home.blocks.some((b) => b.blockId === 'layout-main' && b.rel === 'src/layouts/Base.astro' && b.shared && b.impact === 'site'));
  assert.equal(home.blockTree.length > 0, true);
  const pageEntry = home.page;
  assert.equal(pageEntry.id, 'page:src/pages/index.astro');
  assert.equal(JSON.stringify(home).includes(site.path), false, '响应不得包含绝对路径');

  const article = await files.openPageData({ site, policy: analysis.policy, analysis, pageId: 'page-type:article' });
  const articleRels = article.files.map((f) => f.rel);
  assert.ok(articleRels.includes('src/layouts/Base.astro'));
  assert.ok(articleRels.includes('src/pages/posts/[...slug].astro'));
  assert.ok(article.blocks.some((b) => b.blockId === 'article-prose'));
  await assert.rejects(() => files.openPageData({ site, policy: analysis.policy, analysis, pageId: 'page:src/pages/nope.astro' }), (e) => e.status === 404 && e.code === 'PAGE_NOT_FOUND');
  await assert.rejects(() => files.openPageData({ site, policy: analysis.policy, analysis, pageId: '' }), (e) => e.status === 400 && e.code === 'INVALID_PAGE_ID');
});

/* ================================================================== */
/* 8. snapshots.mjs：内容寻址、保留策略、回滚                          */
/* ================================================================== */

test('snapshots：内容寻址去重、列表分页、详情与损坏检测', async (t) => {
  const home = mkTmp(t, 'sf-pe-snap-home-');
  const siteId = uid();
  const s1 = await snapshots.createSnapshot({
    siteId, homeDir: home, kind: 'save', label: '第一次', pageId: 'page:src/pages/index.astro', note: 'n1',
    entries: [
      { rel: 'src/pages/a.astro', content: 'same-content' },
      { rel: 'src/pages/b.astro', content: 'same-content' },
      { rel: 'src/pages/new.astro', existed: false },
    ],
    now: 1000,
  });
  const s2 = await snapshots.createSnapshot({
    siteId, homeDir: home, kind: 'save', label: '第二次',
    entries: [{ rel: 'src/pages/a.astro', content: 'other-content' }],
    now: 2000,
  });
  const s3 = await snapshots.createSnapshot({
    siteId, homeDir: home, kind: 'pre-rollback', label: '第三次',
    entries: [{ rel: 'src/pages/a.astro', content: 'same-content' }],
    now: 3000,
  });
  // 内容去重：只有一个 blob 存 same-content
  const { blobsDir } = snapshots.snapshotPaths(siteId, { homeDir: home });
  const blobs = fs.readdirSync(blobsDir);
  assert.equal(blobs.length, 2);
  assert.equal(blobs.includes(sha256('same-content')), true);
  assert.equal(blobs.includes(sha256('other-content')), true);
  assert.deepEqual(s1.files.find((f) => f.rel === 'src/pages/new.astro'), { rel: 'src/pages/new.astro', existed: false, sha256: '', size: 0 });
  assert.equal(s1.totalBytes, 'same-content'.length * 2);
  assert.equal(s1.siteId, siteId);
  assert.equal(s1.template, null);

  const list = await snapshots.listSnapshots({ siteId, homeDir: home });
  assert.deepEqual(list.snapshots.map((s) => s.id), [s3.id, s2.id, s1.id], '按时间倒序');
  const page = await snapshots.listSnapshots({ siteId, homeDir: home, limit: 2 });
  assert.deepEqual(page.snapshots.map((s) => s.id), [s3.id, s2.id]);
  assert.equal(page.hasMore, true);
  const next = await snapshots.listSnapshots({ siteId, homeDir: home, limit: 2, before: s2.id });
  assert.deepEqual(next.snapshots.map((s) => s.id), [s1.id]);
  assert.equal(next.hasMore, false);
  const detail = await snapshots.getSnapshot({ siteId, homeDir: home, snapshotId: s2.id });
  assert.equal(detail.label, '第二次');
  await assert.rejects(() => snapshots.getSnapshot({ siteId, homeDir: home, snapshotId: 'snap_missing' }), (e) => e.status === 404 && e.code === 'SNAPSHOT_NOT_FOUND');

  // 读取快照文件
  const f = await snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s1.id, rel: 'src/pages/a.astro' });
  assert.equal(f.content, 'same-content');
  assert.equal(f.sha256, sha256('same-content'));
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s1.id, rel: 'src/pages/not-recorded.astro' }), (e) => e.status === 404 && e.code === 'SNAPSHOT_FILE_NOT_FOUND');
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s1.id, rel: 'src/pages/new.astro' }), (e) => e.status === 404 && e.code === 'SNAPSHOT_FILE_MISSING');
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s1.id, rel: '.env' }), (e) => e.status === 400 || e.status === 404);
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s1.id, rel: '../x.astro' }), (e) => e.status === 400);
  // 快照 blob 损坏 → 409 SNAPSHOT_CORRUPT
  fs.writeFileSync(path.join(blobsDir, sha256('other-content')), 'tampered');
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s2.id, rel: 'src/pages/a.astro' }), (e) => e.status === 409 && e.code === 'SNAPSHOT_CORRUPT');
  fs.rmSync(path.join(blobsDir, sha256('other-content')));
  await assert.rejects(() => snapshots.readSnapshotFile({ siteId, homeDir: home, snapshotId: s2.id, rel: 'src/pages/a.astro' }), (e) => e.status === 409 && e.code === 'SNAPSHOT_CORRUPT');
  // 快照索引损坏
  const { indexFile } = snapshots.snapshotPaths(siteId, { homeDir: home });
  fs.writeFileSync(indexFile, '{ broken');
  await assert.rejects(() => snapshots.listSnapshots({ siteId, homeDir: home }), (e) => e.status === 409 && e.code === 'SNAPSHOT_CORRUPT');
});

test('snapshots：保留策略（最近 20 ∪ 近 30 天，永不删最近 1 个）与 blob GC', async (t) => {
  const day = 24 * 60 * 60 * 1000;
  const base = Date.parse('2026-01-01T00:00:00Z');
  const make = async (siteId, homeDir, count, ageDays, startOffset = 0) => {
    const ids = [];
    for (let i = 0; i < count; i += 1) {
      const snap = await snapshots.createSnapshot({
        siteId, homeDir, label: `s-${startOffset + i}`,
        entries: [{ rel: `src/f-${startOffset + i}.astro`, content: `content-${startOffset + i}` }],
        now: base - ageDays * day + i * 1000,
      });
      ids.push(snap.id);
    }
    return ids;
  };

  // A) 25 个全超过 30 天：仅保留最近 20 个
  const homeA = mkTmp(t, 'sf-pe-snap-a-');
  const siteA = uid();
  const idsA = await make(siteA, homeA, 25, 60);
  const resA = await snapshots.cleanupSnapshots({ siteId: siteA, homeDir: homeA, now: base, keepRecent: 20, keepDays: 30, minKeep: 1 });
  assert.equal(resA.kept, 20);
  assert.equal(resA.removed, 5);
  assert.deepEqual(resA.removedIds.sort(), idsA.slice(0, 5).sort());
  const leftA = (await snapshots.listSnapshots({ siteId: siteA, homeDir: homeA, limit: 200 })).snapshots.map((s) => s.id);
  assert.deepEqual(leftA.sort(), idsA.slice(5).sort());
  assert.equal(fs.readdirSync(snapshots.snapshotPaths(siteA, { homeDir: homeA }).blobsDir).length, 20);

  // B) 25 个旧 + 5 个近 5 天：保留集合 = 最近 20 ∪ 近 30 天（近 5 天全保留 + 较新的旧快照补足 20 个中的位置）
  const homeB = mkTmp(t, 'sf-pe-snap-b-');
  const siteB = uid();
  const oldB = await make(siteB, homeB, 25, 60);
  const recentB = await make(siteB, homeB, 5, 5, 100);
  const resB = await snapshots.cleanupSnapshots({ siteId: siteB, homeDir: homeB, now: base, keepRecent: 20, keepDays: 30, minKeep: 1 });
  assert.equal(resB.kept, 20, '最近 20 个（含 5 个近期）+ 近 30 天其余都在最近 20 内');
  assert.equal(resB.removed, 10);
  const leftB = (await snapshots.listSnapshots({ siteId: siteB, homeDir: homeB, limit: 200 })).snapshots.map((s) => s.id);
  for (const id of recentB) assert.ok(leftB.includes(id), '近 30 天的快照必须保留');
  assert.deepEqual(leftB.filter((id) => oldB.slice(0, 10).includes(id)), []);

  // C) 25 个旧 + 25 个近期（近期 > keepRecent）：近期全部保留，旧的只保留最近 20 个之外的被清理
  const homeC = mkTmp(t, 'sf-pe-snap-c-');
  const siteC = uid();
  const oldC = await make(siteC, homeC, 25, 60);
  const recentC = await make(siteC, homeC, 25, 2, 200);
  const resC = await snapshots.cleanupSnapshots({ siteId: siteC, homeDir: homeC, now: base, keepRecent: 20, keepDays: 30, minKeep: 1 });
  assert.equal(resC.kept, 25, '近 30 天内的 25 个近期快照全部保留');
  assert.equal(resC.removed, 25);
  const leftC = (await snapshots.listSnapshots({ siteId: siteC, homeDir: homeC, limit: 200 })).snapshots.map((s) => s.id);
  for (const id of recentC) assert.ok(leftC.includes(id));
  for (const id of oldC) assert.equal(leftC.includes(id), false);

  // D) 永不删除最近 1 个（即使 keepRecent=0/keepDays=0）
  const homeD = mkTmp(t, 'sf-pe-snap-d-');
  const siteD = uid();
  const idsD = await make(siteD, homeD, 4, 100);
  const resD = await snapshots.cleanupSnapshots({ siteId: siteD, homeDir: homeD, now: base, keepRecent: 0, keepDays: 0, minKeep: 1 });
  assert.equal(resD.kept, 1);
  assert.equal(resD.removed, 3);
  const leftD = (await snapshots.listSnapshots({ siteId: siteD, homeDir: homeD })).snapshots.map((s) => s.id);
  assert.deepEqual(leftD, [idsD[idsD.length - 1]]);
});

test('snapshots.deleteSnapshot：不删最近 1 个、删除后回收未引用 blob、未知 404', async (t) => {
  const home = mkTmp(t, 'sf-pe-snap-del-');
  const siteId = uid();
  const s1 = await snapshots.createSnapshot({ siteId, homeDir: home, entries: [{ rel: 'a.astro', content: '1' }], now: 1000 });
  const s2 = await snapshots.createSnapshot({ siteId, homeDir: home, entries: [{ rel: 'a.astro', content: '2' }], now: 2000 });
  const s3 = await snapshots.createSnapshot({ siteId, homeDir: home, entries: [{ rel: 'a.astro', content: '3' }], now: 3000 });
  await assert.rejects(() => snapshots.deleteSnapshot({ siteId, homeDir: home, snapshotId: s3.id }), (e) => e.status === 409 && e.code === 'SNAPSHOT_PROTECTED');
  await assert.rejects(() => snapshots.deleteSnapshot({ siteId, homeDir: home, snapshotId: 'snap_nope' }), (e) => e.status === 404);
  const del = await snapshots.deleteSnapshot({ siteId, homeDir: home, snapshotId: s2.id });
  assert.equal(del.deleted, s2.id);
  assert.equal(del.remaining, 2);
  const blobsDir = snapshots.snapshotPaths(siteId, { homeDir: home }).blobsDir;
  assert.equal(fs.existsSync(path.join(blobsDir, sha256('2'))), false, '未被引用的 blob 应被回收');
  assert.equal(fs.existsSync(path.join(blobsDir, sha256('1'))), true);
  assert.equal(fs.existsSync(path.join(blobsDir, sha256('3'))), true);
  // 删除到只剩 1 个时不可再删
  await snapshots.deleteSnapshot({ siteId, homeDir: home, snapshotId: s1.id });
  await assert.rejects(() => snapshots.deleteSnapshot({ siteId, homeDir: home, snapshotId: s3.id }), (e) => e.status === 409 && e.code === 'SNAPSHOT_PROTECTED');
});

test('snapshots：保存成功后自动按保留策略清理旧快照', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const oldIds = [];
  for (let i = 0; i < 3; i += 1) {
    const snap = await snapshots.createSnapshot({
      siteId: site.id, homeDir: home, kind: 'save', label: `old-${i}`,
      entries: [{ rel: 'src/pages/index.astro', content: `ancient-${i}` }],
      now: 1000 + i * 1000,
    });
    oldIds.push(snap.id);
  }
  const { file } = await baselineOf(site, analysis.policy, 'src/pages/index.astro');
  const res = await files.saveFilesTransaction(site, analysis.policy, {
    requestId: 'req-autoclean-1', lockId: lock.lockId,
    files: [{ rel: 'src/pages/index.astro', content: file.content.replace('你好，世界', '自动清理'), baseline: { sha256: file.sha256, size: file.size } }],
  }, { homeDir: home, lockCheck, keepRecent: 1, keepDays: 0, minKeep: 1 });
  assert.equal(res.ok, true);
  const left = await snapshots.listSnapshots({ siteId: site.id, homeDir: home, limit: 200 });
  assert.equal(left.total, 1, '保存成功后自动清理旧快照（仅保留最近 1 个）');
  assert.equal(left.snapshots[0].id, res.snapshotId);
  for (const id of oldIds) assert.equal(left.snapshots.some((s) => s.id === id), false);
  const blobsDir = snapshots.snapshotPaths(site.id, { homeDir: home }).blobsDir;
  assert.equal(fs.readdirSync(blobsDir).length, 1, '旧快照 blob 应被回收');
  assert.deepEqual(fs.readFileSync(path.join(root, 'src/pages/index.astro'), 'utf8'), file.content.replace('你好，世界', '自动清理'));
});

test('snapshots：回滚 plan（restore/create/delete/blocked）与 plan 过期/不匹配', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const aRel = 'src/pages/a.astro';
  const bRel = 'src/pages/b.astro';
  const cRel = 'src/pages/c.astro';
  const blockedRel = 'src/styles/theme.css';
  writeFiles(root, {
    [aRel]: 'disk-a',
    [bRel]: 'current-b',
    [cRel]: 'current-c',
    [blockedRel]: 'disk-theme',
  });
  const snap = await snapshots.createSnapshot({
    siteId: site.id, homeDir: home, kind: 'save', label: 'plan-target',
    entries: [
      { rel: aRel, content: 'snap-a' },
      { rel: bRel, content: 'snap-b' },
      { rel: cRel, existed: false },
      { rel: blockedRel, content: 'snap-theme' },
    ],
  });
  const plan = await snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id });
  assert.match(plan.planId, /^plan_[0-9a-f]{16}$/);
  assert.equal(plan.snapshotId, snap.id);
  assert.ok(Date.parse(plan.expiresAt) > Date.now());
  const byRel = Object.fromEntries(plan.changes.map((c) => [c.rel, c]));
  // a 磁盘存在但缺文件？这里 a 磁盘存在且内容不同 → restore differs:true
  assert.equal(byRel[aRel].action, 'restore');
  assert.equal(byRel[aRel].differs, true);
  assert.equal(byRel[aRel].currentSha, sha256('disk-a'));
  assert.equal(byRel[aRel].targetSha, sha256('snap-a'));
  assert.equal(byRel[bRel].action, 'restore');
  assert.equal(byRel[bRel].differs, true);
  // c 快照时不存在（模板新增文件）→ delete
  assert.equal(byRel[cRel].action, 'delete');
  assert.equal(byRel[cRel].targetSha, null);
  assert.equal(byRel[cRel].currentSha, sha256('current-c'));
  assert.equal(byRel[cRel].differs, true);
  // 快照中的 theme.css 不在 L1 白名单 → blocked + warning
  assert.equal(byRel[blockedRel].blocked, true);
  assert.equal(byRel[blockedRel].reason, 'NOT_IN_WHITELIST');
  assert.ok(plan.warnings.some((w) => w.code === 'ROLLBACK_PATH_BLOCKED' && w.rel === blockedRel));
  assert.ok(plan.blocked.some((b) => b.rel === blockedRel));

  // 不存在的快照 → 404
  await assert.rejects(() => snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: 'snap_nope' }), (e) => e.status === 404);
  // 只读层级 policy → 全部 blocked
  const roPolicy = { ...analysis.policy, classify: () => ({ allowed: false, reason: 'LEVEL_READ_ONLY', code: 'LEVEL_READ_ONLY' }) };
  const roPlan = await snapshots.planRollback({ site, policy: roPolicy, siteId: site.id, homeDir: home, snapshotId: snap.id });
  assert.equal(roPlan.changes.every((c) => c.blocked), true);
  assert.equal(roPlan.blocked.length, 4);
});

test('snapshots.rollbackSnapshot：先快照当前、恢复/创建/删除、跳过 blocked、幂等重放', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const aRel = 'src/pages/a.astro';
  const bRel = 'src/pages/b.astro';
  const cRel = 'src/pages/c.astro';
  const blockedRel = 'src/styles/theme.css';
  writeFiles(root, { [aRel]: 'disk-a', [cRel]: 'current-c', [blockedRel]: 'disk-theme' });
  const snap = await snapshots.createSnapshot({
    siteId: site.id, homeDir: home, kind: 'save', label: 'target',
    entries: [
      { rel: aRel, content: 'snap-a' },
      { rel: bRel, content: 'snap-b' },
      { rel: cRel, existed: false },
      { rel: blockedRel, content: 'snap-theme' },
    ],
    now: 1000,
  });
  const opts = { homeDir: home, lockCheck };
  const plan = await snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id });
  const expected = Object.fromEntries(plan.changes.filter((c) => !c.blocked).map((c) => [c.rel, c.currentSha]));
  const res = await snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: plan.planId, requestId: 'req-rb-1', lockId: lock.lockId, expected,
  }, opts);
  assert.equal(res.ok, true);
  assert.equal(res.unchanged, false);
  assert.equal(res.rolledBackTo, snap.id);
  assert.match(res.snapshotId, /^snap_[0-9a-f]{16}$/);
  // 恢复/创建/删除结果
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), 'snap-a');
  assert.equal(fs.readFileSync(path.join(root, bRel), 'utf8'), 'snap-b', '缺失文件应被创建');
  assert.equal(fs.existsSync(path.join(root, cRel)), false, '模板新增文件（existed:false）应被删除');
  assert.equal(fs.readFileSync(path.join(root, blockedRel), 'utf8'), 'disk-theme', '不在白名单的文件应跳过不恢复');
  assert.ok(res.skippedBlocked.some((s) => s.rel === blockedRel));
  // 先为当前状态建了 pre-rollback 快照
  const pre = await snapshots.getSnapshot({ siteId: site.id, homeDir: home, snapshotId: res.snapshotId });
  assert.equal(pre.kind, 'pre-rollback');
  const preA = await snapshots.readSnapshotFile({ siteId: site.id, homeDir: home, snapshotId: pre.id, rel: aRel });
  assert.equal(preA.content, 'disk-a');
  const preC = pre.files.find((f) => f.rel === cRel);
  assert.equal(preC.existed, true);
  const preB = pre.files.find((f) => f.rel === bRel);
  assert.equal(preB.existed, false);
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 幂等重放（plan 已消费，仍应返回缓存结果）
  const replay = await snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: plan.planId, requestId: 'req-rb-1', lockId: lock.lockId, expected,
  }, opts);
  assert.deepEqual(replay, res);
  // 再次规划同一快照：已无差异 → rollback unchanged:true，不建新快照
  const plan2 = await snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id });
  assert.equal(plan2.changes.filter((c) => !c.blocked).every((c) => !c.differs), true);
  const snapCountBefore = (await snapshots.listSnapshots({ siteId: site.id, homeDir: home, limit: 200 })).total;
  const res2 = await snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: plan2.planId, requestId: 'req-rb-2', lockId: lock.lockId, expected: {},
  }, opts);
  assert.equal(res2.ok, true);
  assert.equal(res2.unchanged, true);
  assert.equal(res2.snapshotId, null);
  assert.equal((await snapshots.listSnapshots({ siteId: site.id, homeDir: home, limit: 200 })).total, snapCountBefore);
});

test('snapshots.rollbackSnapshot：PLAN_STALE（plan 过期/expected 不符/磁盘变更/错 plan）与 LOCK_LOST、故障注入补偿', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const aRel = 'src/pages/index.astro';
  const bRel = 'src/pages/about.astro';
  const { file: idxFile } = await baselineOf(site, analysis.policy, aRel);
  const { file: aboutFile } = await baselineOf(site, analysis.policy, bRel);
  const snap = await snapshots.createSnapshot({
    siteId: site.id, homeDir: home, kind: 'save', label: 'rb-target',
    entries: [{ rel: aRel, content: 'snap-index' }, { rel: bRel, content: 'snap-about' }],
  });
  const opts = { homeDir: home, lockCheck };
  const makePlan = () => snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id });

  // 缺锁 → LOCK_LOST
  const p0 = await makePlan();
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: p0.planId, requestId: 'req-stale-lock', lockId: 'lock_bad', expected: {},
  }, opts), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), L1_INDEX);

  // 错误的 planId
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: 'plan_nope', requestId: 'req-stale-1', lockId: lock.lockId, expected: {},
  }, opts), (e) => e.status === 409 && e.code === 'PLAN_STALE');

  // expected 不符
  const p1 = await makePlan();
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: p1.planId, requestId: 'req-stale-2', lockId: lock.lockId,
    expected: { [aRel]: '0'.repeat(64) },
  }, opts), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), L1_INDEX);

  // plan 过期（伪时钟）
  const pExp = await snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id, now: 1000, planTtlMs: 100 });
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: pExp.planId, requestId: 'req-stale-3', lockId: lock.lockId, expected: {}, now: () => 5000,
  }, opts), (e) => e.status === 409 && e.code === 'PLAN_STALE');

  // 规划后磁盘被外部修改 → PLAN_STALE，零写入
  const p2 = await makePlan();
  const modifiedIdx = `${L1_INDEX}\n<!-- external -->\n`;
  fs.writeFileSync(path.join(root, aRel), modifiedIdx);
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: p2.planId, requestId: 'req-stale-4', lockId: lock.lockId, expected: {},
  }, opts), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), modifiedIdx);
  // 重新规划后成功（顺便为故障注入准备）
  const p3 = await makePlan();
  const expected3 = Object.fromEntries(p3.changes.map((c) => [c.rel, c.currentSha]));
  await assert.rejects(() => snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: p3.planId, requestId: 'req-rb-fault', lockId: lock.lockId, expected: expected3,
    now: () => Date.now(),
    ...opts,
    failpoint: (event, info) => {
      if (event === 'write:afterWrite' && info.rel === bRel) throw new Error('rollback injected failure');
    },
  }, opts), (e) => /rollback injected failure/.test(e.message));
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), modifiedIdx, '回滚失败时第一个文件应补偿回当前内容');
  assert.equal(fs.readFileSync(path.join(root, bRel), 'utf8'), L1_ABOUT);
  assert.equal(await tx.readJournal(site.id, { homeDir: home }), null);
  assert.equal(jobs.isSiteBusy(site.id), false);
  // 失败后同一 requestId 可重试；重新规划（plan 仍有效但磁盘未变，可直接复用？rollback 未删除 plan）→ 成功
  const p4 = await makePlan();
  const expected4 = Object.fromEntries(p4.changes.map((c) => [c.rel, c.currentSha]));
  const ok = await snapshots.rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: p4.planId, requestId: 'req-rb-fault', lockId: lock.lockId, expected: expected4,
  }, opts);
  assert.equal(ok.ok, true);
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), 'snap-index');
  assert.equal(fs.readFileSync(path.join(root, bRel), 'utf8'), 'snap-about');
});

test('snapshots.rollbackSnapshot：幂等重放（requestId）与进行中 409', async (t) => {
  const { root, home, site, analysis, lock, lockCheck } = setupL1(t);
  const aRel = 'src/pages/index.astro';
  const snap = await snapshots.createSnapshot({ siteId: site.id, homeDir: home, entries: [{ rel: aRel, content: 'snap-x' }] });
  const opts = { homeDir: home, lockCheck };
  const plan = await snapshots.planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: snap.id });
  const expected = { [aRel]: plan.changes[0].currentSha };
  const req = {
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: snap.id, planId: plan.planId, requestId: 'req-rb-idem', lockId: lock.lockId, expected,
  };
  const first = await snapshots.rollbackSnapshot(req, opts);
  assert.equal(first.ok, true);
  const second = await snapshots.rollbackSnapshot(req, opts);
  assert.deepEqual(second, first);
  assert.equal(fs.readFileSync(path.join(root, aRel), 'utf8'), 'snap-x');
});

/* ================================================================== */
/* 9. locks.mjs / jobs.mjs / build.mjs                                 */
/* ================================================================== */

async function waitFor(predicate, timeoutMs = 2000, stepMs = 20) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await tick(stepMs);
  }
  return false;
}

test('locks：TTL 30s / 心跳续期 / 只读拒绝 / 过期后同会话静默重取新 lockId', () => {
  assert.equal(locks.LOCK_TTL_MS, 30 * 1000);
  assert.equal(locks.LOCK_HEARTBEAT_MS, 10 * 1000);
  let clock = 10_000;
  const mgr = locks.createLockManager({ now: () => clock });
  const a = mgr.acquire('s1', { clientId: 'c1', tabId: 't1', holderLabel: '标签A' });
  assert.equal(a.granted, true);
  assert.equal(a.role, 'write');
  assert.match(a.lockId, /^lock_[0-9a-f]+$/);
  assert.equal(a.holder.clientId, 'c1');
  assert.equal(a.expiresAt, new Date(clock + 30000).toISOString());
  // 其它会话只读
  const b = mgr.acquire('s1', { clientId: 'c2', tabId: 't2' });
  assert.equal(b.granted, false);
  assert.equal(b.role, 'read');
  assert.equal(b.holder.clientId, 'c1');
  assert.equal(b.lockId, undefined);
  // 跨站点互不影响
  const otherSite = mgr.acquire('s2', { clientId: 'c2', tabId: 't2' });
  assert.equal(otherSite.granted, true);
  // 心跳续期
  clock += 10000;
  const hb = mgr.heartbeat('s1', { clientId: 'c1', tabId: 't1', lockId: a.lockId });
  assert.equal(hb.granted, true);
  assert.equal(hb.expiresAt, new Date(clock + 30000).toISOString());
  assert.equal(hb.lockId, a.lockId);
  // 同一会话重复 acquire 保持 lockId 并续期
  clock += 5000;
  const same = mgr.acquire('s1', { clientId: 'c1', tabId: 't1' });
  assert.equal(same.granted, true);
  assert.equal(same.lockId, a.lockId);
  // 超过 TTL：心跳返回 reason=expired / code=LOCK_LOST
  clock += 40000;
  const hbExpired = mgr.heartbeat('s1', { clientId: 'c1', tabId: 't1', lockId: a.lockId });
  assert.equal(hbExpired.granted, false);
  assert.equal(hbExpired.role, 'read');
  assert.equal(hbExpired.reason, 'expired');
  assert.equal(hbExpired.code, 'LOCK_LOST');
  // 锁过期且无其它持有者：同一 clientId/tabId 立即静默重取为可写（签发新 lockId）
  const recovered = mgr.acquire('s1', { clientId: 'c1', tabId: 't1' });
  assert.equal(recovered.granted, true);
  assert.equal(recovered.role, 'write');
  assert.notEqual(recovered.lockId, a.lockId);
  // 旧 lockId 写入被拒
  assert.throws(() => mgr.checkWriteLock('s1', a.lockId), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  assert.equal(mgr.checkWriteLock('s1', recovered.lockId).lockId, recovered.lockId);
  // 错误会话释放无效
  const wrongRelease = mgr.release('s1', { clientId: 'c2', tabId: 't2', lockId: recovered.lockId });
  assert.equal(wrongRelease.released, false);
  assert.equal(mgr.state('s1').holder.clientId, 'c1');
  // 正确释放
  const release = mgr.release('s1', { clientId: 'c1', tabId: 't1', lockId: recovered.lockId });
  assert.equal(release.released, true);
  assert.equal(mgr.state('s1').active, false);
  // 无锁时心跳 → expired；其它会话此时可获取
  assert.equal(mgr.heartbeat('s1', { clientId: 'c1', lockId: recovered.lockId }).reason, 'expired');
  const c2 = mgr.acquire('s1', { clientId: 'c2', tabId: 't2' });
  assert.equal(c2.granted, true);
  assert.equal(c2.role, 'write');
  // 非法请求
  assert.throws(() => mgr.acquire('s1', { clientId: '' }), (e) => e.status === 400 && e.code === 'INVALID_LOCK_REQUEST');
  assert.throws(() => mgr.acquire('', { clientId: 'c1' }), (e) => e.status === 400);
});

test('locks：接管（新 lockId、原会话 taken_over 转只读、不得自动抢占）；状态 mine/role', () => {
  let clock = 100;
  const mgr = locks.createLockManager({ now: () => clock });
  const a = mgr.acquire('s1', { clientId: 'c1', tabId: 't1' });
  clock = 200;
  const b = mgr.takeover('s1', { clientId: 'c2', tabId: 't2', holderLabel: '接管者' });
  assert.equal(b.granted, true);
  assert.equal(b.role, 'write');
  assert.notEqual(b.lockId, a.lockId);
  assert.equal(b.tookOver, true);
  assert.equal(b.previousHolder.clientId, 'c1');
  assert.equal(b.holder.holderLabel, '接管者');
  // 原会话心跳 → taken_over
  const hbA = mgr.heartbeat('s1', { clientId: 'c1', tabId: 't1', lockId: a.lockId });
  assert.equal(hbA.granted, false);
  assert.equal(hbA.role, 'read');
  assert.equal(hbA.reason, 'taken_over');
  assert.equal(hbA.code, 'LOCK_LOST');
  assert.equal(hbA.holder.clientId, 'c2');
  // 原会话旧 lockId 写入被拒
  assert.throws(() => mgr.checkWriteLock('s1', a.lockId), (e) => e.code === 'LOCK_LOST');
  // 原会话恢复时 acquire 返回只读（不得自动抢占他人锁）
  const acqA = mgr.acquire('s1', { clientId: 'c1', tabId: 't1' });
  assert.equal(acqA.granted, false);
  assert.equal(acqA.role, 'read');
  assert.equal(acqA.holder.clientId, 'c2');
  assert.equal(acqA.lockId, undefined);
  // 状态查询 mine/role
  const stA = mgr.state('s1', { lockId: a.lockId });
  assert.equal(stA.mine, false);
  assert.equal(stA.role, 'read');
  assert.equal(stA.holder.clientId, 'c2');
  const stB = mgr.state('s1', { lockId: b.lockId });
  assert.equal(stB.mine, true);
  assert.equal(stB.role, 'write');
  assert.equal(stB.expiresAt, new Date(200 + 30000).toISOString());
  // 订阅锁变化事件
  const seen = [];
  const unsub = mgr.subscribe((siteId, state) => seen.push([siteId, state.holder?.clientId || null, state.active]));
  mgr.release('s1', { clientId: 'c2', tabId: 't2', lockId: b.lockId });
  assert.ok(seen.length >= 1);
  assert.deepEqual(seen[seen.length - 1], ['s1', null, false]);
  unsub();
  // 接管后原 lockId 被拒、新 lockId 可用；接管可反复进行
  const c = mgr.takeover('s1', { clientId: 'c3', tabId: 't3' });
  assert.equal(c.granted, true);
  assert.equal(mgr.checkWriteLock('s1', c.lockId).clientId, 'c3');
  mgr.release('s1', { clientId: 'c3', tabId: 't3', lockId: c.lockId });
});

test('locks 与 jobs 站点租约衔接：beginWriteSession 先验写锁再取租约', () => {
  const mgr = locks.createLockManager();
  const siteId = uid('lk');
  const lock = mgr.acquire(siteId, { clientId: 'c1', tabId: 't1' });
  // 缺/错 lockId：抛 LOCK_LOST，且不占用租约
  assert.throws(() => locks.beginWriteSession(siteId, 'lock_bad', '保存', { manager: mgr }), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  assert.equal(jobs.isSiteBusy(siteId), false);
  const session = locks.beginWriteSession(siteId, lock.lockId, '保存', { manager: mgr });
  assert.match(session.token, /^lease_/);
  assert.equal(jobs.isSiteBusy(siteId), true);
  // 租约已被占用 → 409 SITE_BUSY（即使锁有效）
  assert.throws(() => locks.beginWriteSession(siteId, lock.lockId, '保存2', { manager: mgr }), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  session.release();
  assert.equal(jobs.isSiteBusy(siteId), false);
  session.release(); // 幂等
  assert.equal(jobs.isSiteBusy(siteId), false);
});

test('jobs：站点租约 API 与任务锁互斥、释放、跨站点隔离、isSiteBusy/siteJobInfo', async () => {
  const siteId = uid('lease');
  const other = uid('lease');
  const token = jobs.acquireSiteLease(siteId, '保存');
  assert.match(token, /^lease_/);
  assert.equal(jobs.isSiteBusy(siteId), true);
  assert.throws(
    () => jobs.acquireSiteLease(siteId, '保存2'),
    (e) => e.status === 409 && e.code === 'SITE_BUSY' && /保存/.test(e.message),
  );
  // 租约持有期间不能启动同站点任务
  assert.throws(
    () => jobs.startJob({ type: 'build', title: '租约中构建', meta: { siteId } }, async () => ({ ok: true })),
    (e) => e.status === 409 && e.code === 'SITE_BUSY',
  );
  // 其它站点不受影响
  assert.equal(jobs.isSiteBusy(other), false);
  const otherToken = jobs.acquireSiteLease(other, '其它');
  assert.equal(jobs.isSiteBusy(other), true);
  // 错误 token 不释放
  assert.equal(jobs.releaseSiteLease(siteId, 'lease_wrong'), false);
  assert.equal(jobs.isSiteBusy(siteId), true);
  const info = jobs.siteJobInfo(siteId);
  assert.equal(info.busy, false);
  assert.equal(info.leaseLabel, '保存');
  // 正确释放后可启动任务
  assert.equal(jobs.releaseSiteLease(siteId, token), true);
  assert.equal(jobs.releaseSiteLease(other, otherToken), true);
  assert.equal(jobs.isSiteBusy(siteId), false);
  assert.equal(jobs.releaseSiteLease(siteId, token), false);
  let releaseJob;
  const job = jobs.startJob({ type: 'build', title: '占位任务', meta: { siteId } }, async () => {
    await new Promise((resolve) => { releaseJob = resolve; });
    return { done: true };
  });
  assert.equal(jobs.isSiteBusy(siteId), true, '运行中任务视为站点忙');
  assert.throws(() => jobs.acquireSiteLease(siteId, '保存'), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  assert.equal(jobs.siteJobInfo(siteId).busy, true);
  assert.equal(jobs.siteJobInfo(siteId).jobId, job.id);
  assert.equal(jobs.siteJobInfo(siteId).jobType, 'build');
  // 已有任务时 startJob 仍按原有语义 409
  assert.throws(() => jobs.startJob({ type: 'build', title: '第二个', meta: { siteId } }, async () => ({})), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  await tick(20);
  releaseJob();
  await tick(40);
  assert.equal(jobs.getJob(job.id, 0).status, 'success');
  assert.equal(jobs.isSiteBusy(siteId), false);
  // 释放后租约可再次获取
  const token2 = jobs.acquireSiteLease(siteId, '保存');
  assert.equal(jobs.releaseSiteLease(siteId, token2), true);
  // 缺少 siteId
  assert.throws(() => jobs.acquireSiteLease('', '保存'), (e) => e.status === 400);
});

test('jobs：cancelJob 调用取消钩子、异常隔离、取消后结果不覆盖状态', async () => {
  const siteId = uid('cancel');
  let runnerFinished = false;
  const job = jobs.startJob({ type: 'preview-build', title: '取消测试', meta: { siteId } }, async () => {
    await tick(120);
    runnerFinished = true;
    return { shouldNotApply: true };
  });
  let calls = 0;
  let hookArg = null;
  jobs.attachCancelHook(job, (j) => { calls += 1; hookArg = j; throw new Error('hook 故意抛错'); });
  jobs.attachCancelHook(job, () => { calls += 1; });
  const returned = jobs.cancelJob(job);
  assert.equal(returned, job);
  assert.equal(job.status, 'canceled');
  assert.equal(calls, 2);
  assert.equal(hookArg.id, job.id);
  assert.ok(jobs.getJob(job.id, 0).logs.some((l) => l.level === 'warn'));
  // 重复取消不重复调用钩子
  jobs.cancelJob(job);
  assert.equal(calls, 2);
  await tick(180);
  assert.equal(runnerFinished, true);
  const detail = jobs.getJob(job.id, 0);
  assert.equal(detail.status, 'canceled', '已取消任务不得被完成结果覆盖');
  assert.equal(detail.result, null);
  assert.equal(jobs.isSiteBusy(siteId), false, '取消后任务锁在 runner 结束后释放');
  // 已完成任务取消无效
  const finished = jobs.startJob({ type: 'build', title: '快速完成' }, async () => ({ v: 1 }));
  await tick(20);
  jobs.cancelJob(finished);
  assert.equal(jobs.getJob(finished.id, 0).status, 'success');
  // 取消注册函数
  const j2 = jobs.startJob({ type: 'build', title: '注销钩子' }, async () => { await tick(60); return {}; });
  let detachedCalls = 0;
  const detach = jobs.attachCancelHook(j2, () => { detachedCalls += 1; });
  detach();
  jobs.cancelJob(j2);
  assert.equal(detachedCalls, 0);
  await tick(80);
});

test('jobs：cancelJob 后 runner 尚未 finally 释放 runningBySite 的窗口内站点仍判忙（保存/任务/租约 SITE_BUSY），释放后恢复', async () => {
  const siteId = uid('cancelbusy');
  const otherSiteId = uid('cancelbusy');
  let releaseRunner;
  const job = jobs.startJob({ type: 'preview-build', title: '取消窗口任务', meta: { siteId } }, async () => {
    await new Promise((resolve) => { releaseRunner = resolve; });
    return { ok: true };
  });
  try {
    await tick(10);
    assert.equal(typeof releaseRunner, 'function', 'runner 应已启动并等待清理释放');
    assert.equal(jobs.isSiteBusy(siteId), true);
    jobs.cancelJob(job);
    assert.equal(job.status, 'canceled');
    // 关键窗口：status 已为 canceled，但 runner 尚未 finally 释放 runningBySite
    assert.equal(jobs.isSiteBusy(siteId), true, 'cancel 后到 finally 释放前站点仍应视为忙');
    assert.throws(
      () => jobs.acquireSiteLease(siteId, '保存'),
      (e) => e.status === 409 && e.code === 'SITE_BUSY',
      '取消后窗口期内同站点保存租约必须被拒',
    );
    assert.throws(
      () => jobs.assertSiteFree(siteId, '任务'),
      (e) => e.status === 409 && e.code === 'SITE_BUSY',
    );
    assert.throws(
      () => jobs.startJob({ type: 'build', title: '同站点新任务', meta: { siteId } }, async () => ({})),
      (e) => e.status === 409 && e.code === 'SITE_BUSY',
      '取消后窗口期内同站点新任务必须被拒',
    );
    // 等价保存入口（write lock 校验通过后取站点租约）也必须被拒
    assert.throws(
      () => tx.beginWrite({ siteId, lockId: 'lock_x', label: '保存', lockCheck: () => {} }),
      (e) => e.status === 409 && e.code === 'SITE_BUSY',
      '取消后窗口期内保存事务入口必须被拒',
    );
    const info = jobs.siteJobInfo(siteId);
    assert.equal(info.busy, true, 'siteJobInfo 在取消后窗口期仍应报告忙');
    assert.equal(info.jobId, job.id);
    assert.equal(info.jobType, 'preview-build');
    // 其它站点不受该窗口影响
    assert.equal(jobs.isSiteBusy(otherSiteId), false);
    const otherToken = jobs.acquireSiteLease(otherSiteId, '保存');
    assert.match(otherToken, /^lease_/);
    assert.equal(jobs.releaseSiteLease(otherSiteId, otherToken), true);
  } finally {
    if (typeof releaseRunner === 'function') releaseRunner();
  }
  await tick(40);
  // runner 完成 → finally 释放 runningBySite
  assert.equal(jobs.getJob(job.id, 0).status, 'canceled', '取消状态不得被 runner 返回结果覆盖');
  assert.equal(jobs.isSiteBusy(siteId), false, 'finally 释放 runningBySite 后恢复空闲');
  assert.equal(jobs.siteJobInfo(siteId).busy, false);
  const token = jobs.acquireSiteLease(siteId, '保存');
  assert.match(token, /^lease_/);
  assert.equal(jobs.releaseSiteLease(siteId, token), true);
  const nextJob = jobs.startJob({ type: 'build', title: '释放后的新任务', meta: { siteId } }, async () => ({ ok: true }));
  await tick(30);
  assert.equal(jobs.getJob(nextJob.id, 0).status, 'success');
});

function makeBuildProject(t, buildScript) {
  const dir = mkTmp(t, 'sf-pe-build-');
  writeFiles(dir, {
    'package.json': `${JSON.stringify({ name: 'fake-site', type: 'module', version: '0.1.0', dependencies: { astro: '^5.0.0' }, scripts: { build: 'astro build' } }, null, 2)}\n`,
    'build.mjs': buildScript || "import fs from 'node:fs';\nfs.mkdirSync('dist', { recursive: true });\nfs.writeFileSync('dist/index.html', '<h1>built</h1>');\n",
    'node_modules/.keep': '',
  });
  return dir;
}

test('build.runBuildAt：在指定 root 构建、install:false、updateSite:false 不写站点记录', async (t) => {
  const dir = makeBuildProject(t);
  const site = {
    id: uid('build'), name: 'fake', path: path.join(dir, 'record-path-not-used'),
    buildCmd: 'node build.mjs', packageManager: 'npm', outDir: 'dist',
  };
  const job = jobs.createJob({ type: 'build', title: 'runBuildAt 测试' });
  const res = await buildMod.runBuildAt(dir, site, job, { install: false, updateSite: false });
  assert.equal(res.skipped, false);
  assert.equal(res.rel, 'dist');
  assert.equal(res.outDir, path.join(dir, 'dist'));
  assert.equal(res.files, 1);
  assert.ok(res.duration >= 0);
  assert.equal(fs.existsSync(path.join(dir, 'dist/index.html')), true);
  assert.equal(fs.readFileSync(path.join(dir, 'dist/index.html'), 'utf8'), '<h1>built</h1>');
  assert.equal(site.lastBuildAt, undefined, 'updateSite:false 不写 site.lastBuildAt');
  assert.equal(site.lastBuildOutDir, undefined);
  const detail = jobs.getJob(job.id, 0);
  assert.ok(detail.logs.some((l) => l.text.includes('项目目录') && l.text.includes(dir)));
  assert.equal(site.path, path.join(dir, 'record-path-not-used'), '不修改原 site 对象 path');
});

test('build.runBuild 默认行为不变：更新 site.lastBuildAt/lastBuildOutDir；静态站点 skipped', async (t) => {
  const dir = makeBuildProject(t);
  const site = {
    id: uid('build'), name: 'fake', path: dir,
    buildCmd: 'node build.mjs', packageManager: 'npm', outDir: 'dist',
  };
  const job = jobs.createJob({ type: 'build', title: 'runBuild 测试' });
  const res = await buildMod.runBuild(site, job, { install: true });
  assert.equal(res.skipped, false);
  assert.ok(typeof site.lastBuildAt === 'string' && site.lastBuildAt.length > 10);
  assert.equal(site.lastBuildOutDir, 'dist');
  // install:true 且 node_modules 已存在 → 跳过安装，不联网
  const detail = jobs.getJob(job.id, 0);
  assert.ok(detail.logs.some((l) => /跳过安装/.test(l.text)));

  // 静态站点（无 buildCmd，已有 dist/index.html）→ skipped:true，不更新 lastBuildAt
  const staticDir = mkTmp(t, 'sf-pe-build-static-');
  writeFiles(staticDir, { 'dist/index.html': '<h1>static</h1>', 'index.html': '<h1>root</h1>' });
  const staticSite = { id: uid('build'), name: 'static', path: staticDir, buildCmd: '', packageManager: 'npm', outDir: 'dist' };
  const job2 = jobs.createJob({ type: 'build', title: '静态构建' });
  const res2 = await buildMod.runBuild(staticSite, job2);
  assert.equal(res2.skipped, true);
  assert.equal(res2.files, 1);
  assert.equal(staticSite.lastBuildAt, undefined);
});

test('build：AbortSignal 取消（已取消立即拒绝；运行中终止进程树并抛 CANCELED）', async (t) => {
  // 已取消的信号：不启动构建
  const dir0 = makeBuildProject(t);
  const site0 = { id: uid('build'), name: 'b0', path: dir0, buildCmd: 'node build.mjs', packageManager: 'npm', outDir: 'dist' };
  const job0 = jobs.createJob({ type: 'build', title: '已取消' });
  const c0 = new AbortController();
  c0.abort();
  await assert.rejects(() => buildMod.runBuildAt(dir0, site0, job0, { install: false, signal: c0.signal }), (e) => e.code === 'CANCELED');
  assert.equal(fs.existsSync(path.join(dir0, 'dist/index.html')), false);

  // 运行中取消：构建脚本挂起，abort 后快速结束
  const dir = makeBuildProject(t, "setTimeout(() => { console.log('late'); }, 30000);\n");
  const site = { id: uid('build'), name: 'b1', path: dir, buildCmd: 'node build.mjs', packageManager: 'npm', outDir: 'dist' };
  const job = jobs.createJob({ type: 'build', title: '取消构建' });
  const controller = new AbortController();
  const promise = buildMod.runBuildAt(dir, site, job, { install: false, signal: controller.signal });
  await tick(150);
  const startedAbort = Date.now();
  controller.abort();
  await assert.rejects(() => promise, (e) => e.code === 'CANCELED');
  assert.ok(Date.now() - startedAbort < 5000, '取消后应快速结束');
  assert.equal(site.lastBuildAt, undefined);
  const logs = jobs.getJob(job.id, 0).logs.map((l) => l.text).join('\n');
  assert.match(logs, /已取消|取消/);
});

/* ================================================================== */
/* 10. watcher.mjs / events.mjs                                        */
/* ================================================================== */

test('watcher：轮询降级模式检测 file-changed / tree-changed（新增与删除）', async (t) => {
  const { root, site } = setupL1(t);
  const analysis = policyMod.analyzeSite(site);
  const hub = watcher.createWatcherHub({ forcePolling: true, debounceMs: 15, pollIntervalMs: 25, stopDelayMs: 60 });
  t.after(() => hub.stopAll());
  const events = [];
  const unsub = hub.subscribe(site.id, { siteRoot: root, policy: analysis.policy, onEvent: (ev) => events.push(ev) });
  assert.equal(hub.subscriberCount(site.id), 1);
  assert.equal(hub.getState(site.id).mode, 'poll');
  assert.equal(hub.getState(site.id).active, true);

  const cssPath = path.join(root, 'src/styles/global.css');
  fs.appendFileSync(cssPath, '\n.external { color: red; }\n');
  assert.equal(await waitFor(() => events.some((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css'), 1500), true);
  const ev = events.find((e) => e.rel === 'src/styles/global.css');
  assert.equal(typeof ev.mtimeMs, 'number');
  assert.equal(typeof ev.size, 'number');
  assert.equal(Object.prototype.hasOwnProperty.call(ev, 'content'), false, '事件不得携带内容');

  // 新增文件 → tree-changed
  const newRel = 'src/pages/new-page.astro';
  writeFiles(root, { [newRel]: '<!-- sf-contract:1 -->\n<section data-sf-block="new-hero" data-sf-block-type="hero">x</section>\n' });
  assert.equal(await waitFor(() => events.some((e) => e.type === 'tree-changed' && e.rel === newRel), 1500), true);
  // 删除文件 → tree-changed
  fs.rmSync(path.join(root, newRel));
  assert.equal(await waitFor(() => events.filter((e) => e.type === 'tree-changed' && e.rel === newRel).length >= 2, 1500), true);
  unsub();
  assert.equal(hub.subscriberCount(site.id), 0);
  // 订阅者数量归零后 stopDelayMs 到点停止 watcher
  assert.equal(await waitFor(() => !hub.getState(site.id).active, 1000), true);
});

test('watcher：fs.watch 去抖合并事件、忽略 .git/dist、error 降级轮询、工厂抛错降级', async (t) => {
  const { root, site } = setupL1(t);
  const analysis = policyMod.analyzeSite(site);
  // —— fs.watch 模式（fake watcher）——
  let captured = null;
  let closed = false;
  const fakeWatcher = new EventEmitter();
  fakeWatcher.close = () => { closed = true; };
  const hub = watcher.createWatcherHub({
    debounceMs: 25, pollIntervalMs: 1000, stopDelayMs: 50,
    watchFactory: (_root, _opts, listener) => { captured = listener; return fakeWatcher; },
  });
  t.after(() => hub.stopAll());
  const events = [];
  const unsub = hub.subscribe(site.id, { siteRoot: root, policy: analysis.policy, onEvent: (ev) => events.push(ev) });
  assert.equal(hub.getState(site.id).mode, 'watch');
  assert.equal(typeof captured, 'function');
  const cssPath = path.join(root, 'src/styles/global.css');
  fs.appendFileSync(cssPath, '\n.debounce { color: red; }\n');
  for (let i = 0; i < 6; i += 1) captured('change', 'src/styles/global.css');
  assert.equal(await waitFor(() => events.some((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css'), 1200), true);
  await tick(120);
  assert.equal(events.filter((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css').length, 1, '去抖应合并多次事件');
  // 忽略 .git / dist 变更
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git/config'), 'x');
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist/index.html'), 'built');
  const countBefore = events.length;
  captured('change', '.git/config');
  captured('change', 'dist/index.html');
  await tick(100);
  assert.equal(events.length, countBefore, '非监管目录事件应被忽略');
  // watcher error → 自动降级为轮询
  fakeWatcher.emit('error', new Error('watch unavailable'));
  await tick(20);
  assert.equal(hub.getState(site.id).mode, 'poll');
  assert.equal(closed, true, '降级时应关闭原 watcher');
  unsub();

  // —— 工厂抛错 → 直接降级轮询并仍能检测变更 ——
  const hub2 = watcher.createWatcherHub({
    debounceMs: 10, pollIntervalMs: 25, stopDelayMs: 50,
    watchFactory: () => { throw new Error('recursive not supported'); },
  });
  t.after(() => hub2.stopAll());
  const site2 = makeSite(t, l1Files());
  const analysis2 = policyMod.analyzeSite(site2.site);
  const events2 = [];
  const unsub2 = hub2.subscribe(site2.site.id, { siteRoot: site2.root, policy: analysis2.policy, onEvent: (ev) => events2.push(ev) });
  assert.equal(hub2.getState(site2.site.id).mode, 'poll');
  fs.appendFileSync(path.join(site2.root, 'src/styles/global.css'), '\n.fallback { color: blue; }\n');
  assert.equal(await waitFor(() => events2.some((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css'), 1500), true);
  unsub2();
  hub2.stopAll();
});

test('watcher：自身写入回声抑制（匹配 rel+sha256 → self-saved，不报 file-changed）', async (t) => {
  const { root, site } = setupL1(t);
  const analysis = policyMod.analyzeSite(site);
  const hub = watcher.createWatcherHub({ forcePolling: true, debounceMs: 10, pollIntervalMs: 25, stopDelayMs: 50 });
  t.after(() => hub.stopAll());
  const events = [];
  const unsub = hub.subscribe(site.id, { siteRoot: root, policy: analysis.policy, onEvent: (ev) => events.push(ev) });
  const cssPath = path.join(root, 'src/styles/global.css');
  const nextContent = `${fs.readFileSync(cssPath, 'utf8')}\n.self { color: green; }\n`;
  fs.writeFileSync(cssPath, nextContent);
  hub.notifySelfWrite(site.id, 'src/styles/global.css', sha256(nextContent));
  assert.equal(await waitFor(() => events.some((e) => e.type === 'self-saved' && e.rel === 'src/styles/global.css'), 1500), true);
  await tick(80);
  assert.equal(events.some((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css'), false, '自身写入不得报 file-changed');
  // 外部再次修改 → file-changed
  const externalContent = `${nextContent}\n.external { color: purple; }\n`;
  fs.writeFileSync(cssPath, externalContent);
  assert.equal(await waitFor(() => events.some((e) => e.type === 'file-changed' && e.rel === 'src/styles/global.css'), 1500), true);
  // 记录对象形式 notifySelfWrite 也可用（先写后通知）
  const thirdContent = `${externalContent}\n.self2 { color: black; }\n`;
  fs.writeFileSync(cssPath, thirdContent);
  hub.notifySelfWrite(site.id, { rel: 'src/styles/global.css', sha256: sha256(thirdContent) });
  assert.equal(await waitFor(() => events.filter((e) => e.type === 'self-saved' && e.rel === 'src/styles/global.css').length >= 2, 1500), true);
  unsub();
});

test('watcher：订阅计数生命周期（多订阅/归零后延迟停止/停止前重订阅取消停止）', async (t) => {
  const { root, site } = setupL1(t);
  const analysis = policyMod.analyzeSite(site);
  const hub = watcher.createWatcherHub({ forcePolling: true, debounceMs: 10, pollIntervalMs: 25, stopDelayMs: 90 });
  t.after(() => hub.stopAll());
  assert.equal(hub.getState(site.id).active, false);
  assert.equal(hub.getState(site.id).mode, 'stopped');
  const events = [];
  const input = { siteRoot: root, policy: analysis.policy, onEvent: (ev) => events.push(ev) };
  const u1 = hub.subscribe(site.id, input);
  const u2 = hub.subscribe(site.id, input);
  assert.equal(hub.subscriberCount(site.id), 2);
  assert.equal(hub.getState(site.id).active, true);
  // 非监管目录（.git / node_modules / style 隐藏文件）不产生事件
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git/config'), 'x');
  fs.mkdirSync(path.join(root, 'node_modules/pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules/pkg/index.css'), 'body{}');
  await tick(120);
  assert.equal(events.length, 0);
  u1();
  assert.equal(hub.subscriberCount(site.id), 1);
  assert.equal(hub.getState(site.id).active, true);
  u2();
  assert.equal(hub.subscriberCount(site.id), 0);
  assert.equal(hub.getState(site.id).stopping, true);
  // 停止延迟内重新订阅 → 取消停止，watcher 继续运行
  const u3 = hub.subscribe(site.id, input);
  assert.equal(hub.getState(site.id).active, true);
  assert.equal(hub.getState(site.id).stopping, false);
  assert.equal(hub.subscriberCount(site.id), 1);
  await tick(150);
  assert.equal(hub.getState(site.id).active, true, '重订阅后不应被旧的停止定时器关闭');
  u3();
  assert.equal(await waitFor(() => !hub.getState(site.id).active, 1000), true, '最后一个订阅者断开后延迟停止 watcher');
  assert.equal(hub.getState(site.id).mode, 'stopped');
  // 停止后再次订阅可重新启动
  const u4 = hub.subscribe(site.id, input);
  assert.equal(hub.getState(site.id).active, true);
  u4();
  hub.stopAll();
  assert.equal(hub.getState(site.id).active, false);
});

test('events：事件流 hello/事件游标/ping 心跳/状态快照/退订清理；encodeEvent NDJSON', async () => {
  assert.equal(events.encodeEvent({ type: 'x', cursor: 1 }), '{"type":"x","cursor":1}\n');
  const fakeWatcherHub = {
    count: 0,
    input: null,
    subscribe(siteId, input) {
      this.count += 1;
      this.input = input;
      this.siteId = siteId;
      return () => { this.count -= 1; this.input = null; };
    },
  };
  const hub = events.createEventHub({ watcherHub: fakeWatcherHub, heartbeatMs: 25, now: () => 1_700_000_000_000 });
  const lines = [];
  const unsub = hub.subscribeStream({
    siteId: 'site_ev',
    siteRoot: '/tmp/fake',
    policy: { supportLevel: 'L1' },
    contract: 'sf-contract@1',
    write: (ev) => lines.push(ev),
  });
  assert.equal(fakeWatcherHub.count, 1);
  assert.equal(hub.streamCount('site_ev'), 1);
  const hello = lines[0];
  assert.equal(hello.type, 'hello');
  assert.equal(hello.siteId, 'site_ev');
  assert.equal(hello.cursor, 0);
  assert.equal(hello.contract, 'sf-contract@1');
  assert.ok(hello.lock && typeof hello.lock.active === 'boolean');
  assert.ok(hello.task && typeof hello.task.busy === 'boolean');
  // 发布事件与 watcher 桥接事件 → 游标递增并广播
  const c1 = hub.publish('site_ev', { type: 'file-changed', rel: 'a.astro' });
  assert.equal(c1, 1);
  assert.equal(lines[1].cursor, 1);
  assert.equal(lines[1].type, 'file-changed');
  fakeWatcherHub.input.onEvent({ type: 'tree-changed', rel: 'b.astro' });
  assert.equal(lines[2].cursor, 2);
  assert.equal(lines[2].type, 'tree-changed');
  // 状态快照
  const st = hub.state('site_ev', { contract: 'sf-contract@1' });
  assert.equal(st.cursor, 2);
  assert.equal(st.contract, 'sf-contract@1');
  assert.ok(st.lock && st.task);
  assert.equal(typeof st.time, 'string');
  // since 拉取遗漏事件
  const stSince = hub.state('site_ev', { contract: 'sf-contract@1', since: 1 });
  assert.deepEqual(stSince.events.map((e) => e.cursor), [2]);
  // 心跳 ping
  assert.equal(await waitFor(() => lines.some((e) => e.type === 'ping'), 500), true);
  const pingCount = lines.filter((e) => e.type === 'ping').length;
  assert.ok(pingCount >= 1);
  unsub();
  assert.equal(fakeWatcherHub.count, 0);
  assert.equal(hub.streamCount('site_ev'), 0);
  const countAfterUnsub = lines.length;
  await tick(70);
  assert.equal(lines.length, countAfterUnsub, '退订后不再发送心跳');
  hub.dispose();

  // 多个流共享同一个 watcher 订阅；最后一个流断开时释放
  const fake2 = { count: 0, subscribe() { this.count += 1; return () => { this.count -= 1; }; } };
  const hub2 = events.createEventHub({ watcherHub: fake2, heartbeatMs: 0 });
  const u1 = hub2.subscribeStream({ siteId: 's', write: () => {} });
  const u2 = hub2.subscribeStream({ siteId: 's', write: () => {} });
  assert.equal(fake2.count, 1, '同一站点多个流共享一个 watcher 订阅');
  assert.equal(hub2.streamCount('s'), 2);
  u1();
  assert.equal(fake2.count, 1);
  assert.equal(hub2.streamCount('s'), 1);
  u2();
  assert.equal(fake2.count, 0);
  hub2.dispose();
  // 默认 hub 惰性：模块导入不启动 watcher/定时器
  const probe = watcher.createWatcherHub();
  assert.equal(probe.getState('never-subscribed').active, false);
  assert.equal(probe.subscriberCount('never-subscribed'), 0);
  probe.stopAll();
  assert.equal(watcher.getDefaultWatcherHub().getState('never-subscribed').active, false);
});
