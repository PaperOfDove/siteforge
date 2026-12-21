import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as wm from '../public/js/page-editor/workspace-model.js';
import * as sm from '../public/js/page-editor/style-model.js';
import * as sk from '../public/js/page-editor/canvas-skeleton.js';
import * as feContract from '../public/js/page-editor/contract.js';
import * as apiMod from '../public/js/page-editor/api.js';
import * as wsMod from '../public/js/page-editor/workspace.js';
import { unescapeHtmlText, findFrontmatterSpan } from '../public/js/page-editor/source-model.js';
import * as beManaged from '../src/page-editor/managed-css.mjs';
import * as previewPolicy from '../src/page-editor/preview-policy.mjs';
import { templateById } from '../src/templates.mjs';
import { sha256Hex } from '../public/js/page-editor/hash.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readPublic = (rel) => fs.readFileSync(path.join(ROOT, 'public', rel), 'utf8');

/* ------------------------------------------------------------------ */
/* 测试辅助                                                            */
/* ------------------------------------------------------------------ */

function templateFiles() {
  return templateById('astro-journal').files({
    title: '我的站点', author: '作者', description: '简介内容', siteUrl: 'https://example.test', slug: 'tpl-test',
  });
}

function kindOf(rel) {
  if (/\.astro$/i.test(rel)) return 'astro';
  if (/\.css$/i.test(rel)) return 'css';
  if (/\.json$/i.test(rel)) return 'brand';
  if (/\.html?$/i.test(rel)) return 'html';
  return 'other';
}

function makeFileEntry(rel, content, extra = {}) {
  const kind = kindOf(rel);
  const hash = sha256Hex(content);
  return {
    rel,
    kind,
    exists: true,
    content,
    sha256: hash,
    size: Buffer.byteLength(content, 'utf8'),
    mtimeMs: 1000,
    eol: '\n',
    bom: false,
    managed: rel === 'src/styles/sf-custom.css',
    tokens: rel === 'src/styles/global.css',
    readOnly: false,
    reason: '',
    maxBytes: 512 * 1024,
    baseline: { sha256: hash, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 1000 },
    frontmatterSpan: null,
    siteImport: false,
    rules: { kind, editable: true },
    ...extra,
  };
}

function makeOpenResponse(page, relContents, extra = {}) {
  const files = Object.entries(relContents).map(([rel, value]) => {
    if (value && typeof value === 'object') return makeFileEntry(rel, value.content, value);
    return makeFileEntry(rel, value);
  });
  return { ok: true, page, files, blocks: [], duplicateBlockIds: [], warnings: [], ...extra };
}

const INDEX_PAGE = {
  id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro',
  shared: false, impact: 'page', blockEditing: true, contract: 'sf-contract@1', siteImport: true,
};
const ARTICLE_PAGE = {
  id: 'page:src/pages/posts/[...slug].astro', pageKey: 'article', title: '文章详情页', kind: 'page',
  rel: 'src/pages/posts/[...slug].astro', shared: false, impact: 'page', blockEditing: true, contract: 'sf-contract@1', siteImport: false,
};
const LAYOUT_PAGE = {
  id: 'layout:src/layouts/Base.astro', pageKey: 'layout', title: '共享布局（全站）', kind: 'layout',
  rel: 'src/layouts/Base.astro', shared: true, impact: 'site', blockEditing: true, contract: 'sf-contract@1', siteImport: true,
};

function indexFixture(extraFiles = {}) {
  const t = templateFiles();
  const page = INDEX_PAGE;
  const openResponse = makeOpenResponse(page, {
    'src/pages/index.astro': t['src/pages/index.astro'],
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
    ...extraFiles,
  });
  const files = wm.filesFromOpenResponse(openResponse);
  const collected = wm.collectWorkspaceBlocks({ page, files });
  return { t, page, openResponse, files, blocks: collected.blocks, rels: collected.rels };
}

function articleFixture() {
  const t = templateFiles();
  const page = ARTICLE_PAGE;
  const openResponse = makeOpenResponse(page, {
    'src/pages/posts/[...slug].astro': t['src/pages/posts/[...slug].astro'],
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
  });
  const files = wm.filesFromOpenResponse(openResponse);
  const collected = wm.collectWorkspaceBlocks({ page, files });
  return { t, page, openResponse, files, blocks: collected.blocks, rels: collected.rels };
}

/* ================================================================== */
/* A. canvas.html 与沙箱约束                                           */
/* ================================================================== */

test('canvas.html：与后端 CANVAS_SHELL_CSP 完全一致的严格 CSP、无脚本、含 #sf-canvas-root', () => {
  const html = readPublic('page-editor/canvas.html');
  const metaMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(metaMatch, 'canvas.html 缺少 CSP meta');
  assert.equal(metaMatch[1], previewPolicy.CANVAS_SHELL_CSP, 'meta CSP 必须与后端 CANVAS_SHELL_CSP 一致');
  assert.equal(sk.CANVAS_SHELL_CSP, previewPolicy.CANVAS_SHELL_CSP, '前端 CSP 常量与后端一致');
  assert.equal(/<script\b/i.test(html), false, 'canvas.html 不得包含脚本');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'canvas.html 不得包含内联事件');
  assert.equal(/javascript:/i.test(html), false);
  assert.equal(/<link\b/i.test(html), false, 'canvas.html 不加载外部样式');
  assert.ok(html.includes('<div id="sf-canvas-root"></div>'));
  assert.ok(metaMatch[1].includes("default-src 'none'"));
  assert.ok(metaMatch[1].includes("style-src 'self' 'unsafe-inline'"));
  assert.ok(metaMatch[1].includes("connect-src 'none'"));
  assert.ok(metaMatch[1].includes("frame-src 'none'"));
  assert.ok(metaMatch[1].includes("form-action 'none'"));
  assert.ok(metaMatch[1].includes("base-uri 'none'"));
  assert.ok(metaMatch[1].includes("object-src 'none'"));
  assert.ok(metaMatch[1].includes("img-src 'self' data: blob:"));
  // 现有 /preview 的 sandbox CSP 未被放宽（由后端策略文件保证）
  assert.equal(previewPolicy.PREVIEW_SANDBOX_CSP, 'sandbox allow-scripts allow-forms allow-popups allow-modals');
  assert.equal(previewPolicy.ASSET_SANDBOX_CSP, 'sandbox');
});

test('workspace.js：iframe sandbox 仅 allow-same-origin（无 allow-scripts）、不使用 document.write、不调用未授权 Phase 4/5/PWA 接口', () => {
  const src = readPublic('js/page-editor/workspace.js');
  const editorSrc = readPublic('js/page-editor/editor.js');
  const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/\s.*$/gm, '');
  const code = strip(src);
  assert.match(code, /sandbox="allow-same-origin"/);
  assert.equal(/sandbox="[^"]*allow-scripts/.test(code), false, '画布 iframe 不得允许脚本');
  assert.ok(code.includes('sandbox="allow-same-origin"'));
  assert.equal(/document\.write|document\.open\s*\(/.test(code), false, '不得使用 document.write/document.open 替换文档');
  // 仅模板沙箱预览允许使用 opaque sandbox + srcdoc（无 allow-scripts、无 allow-same-origin）；画布 iframe 仍不使用 srcdoc
  const srcdocTags = code.match(/<iframe\b[^>]*\bsrcdoc\b[^>]*>/g) || [];
  assert.equal(srcdocTags.length, 1, '仅模板沙箱预览允许 srcdoc');
  assert.ok(srcdocTags[0].includes('data-ws-template-preview'));
  assert.ok(srcdocTags[0].includes('sandbox=""'), '模板预览 iframe 必须为 opaque sandbox（空 sandbox）');
  assert.equal(/allow-scripts|allow-same-origin/.test(srcdocTags[0]), false, '模板预览 iframe 不得允许脚本或同源');
  assert.match(code, /getElementById\('sf-canvas-root'\)/);
  // 覆盖层标记已改为 data-pe-* 命名空间（不与站点 data-sf-* 冲突）
  assert.match(code, /querySelector\('body > \[data-pe-canvas-overlay\]'\)/);
  assert.match(code, /setAttribute\('data-pe-canvas-overlay', '1'\)/);
  assert.equal(/data-sf-canvas-overlay/.test(code), false);
  assert.match(code, /addEventListener\('click', onCanvasClick, true\)/);
  assert.match(code, /event\.preventDefault/);
  for (const [name, raw] of [['workspace.js', src], ['editor.js', editorSrc]]) {
    const text = strip(raw);
    assert.equal(/\/preview-build|\/templates(?!-ui)|\/previews|\/drafts(?!\.js)|manifest\.webmanifest|serviceWorker/.test(text), false, `${name} 不应直接涉及未授权 Phase 4/5 或 PWA 接口（模板功能经编辑器 api 封装与 templates-ui 模块）`);
  }
  // api.js 允许 Phase 3B 预览与 Phase 4A/4B 模板端点，但仍不得涉及草稿/PWA 接口
  const apiCode = strip(readPublic('js/page-editor/api.js'));
  assert.equal(/\/drafts(?!\.js)|manifest\.webmanifest|serviceWorker|\/offline|\/api\/build|\/api\/deploy/.test(apiCode), false);
  assert.match(apiCode, /\/preview-build/);
  assert.match(apiCode, /\/previews/);
  assert.match(apiCode, /\/templates/);
  assert.match(apiCode, /\/templates\/plan/);
  assert.match(apiCode, /\/templates\/apply/);
  // 默认仅加载一次 canvas 壳；重置时仍回到 canvas.html
  assert.match(src, /CANVAS_SHELL_PATH/);
  assert.equal(/http:\/\/|https:\/\//.test(readPublic('js/page-editor/canvas-skeleton.js').replace(/https\?:/g, '')), false, '画布模块不应硬编码远程地址');
});

/* ================================================================== */
/* B. canvas-skeleton.js                                               */
/* ================================================================== */

test('canvas-skeleton：模板首页骨架组合（布局 + 页面、slot 注入、站点绑定替换、区块 ID 完整、无脚本/链接/远程）', () => {
  const { files, page } = indexFixture();
  const siteData = JSON.parse(files['src/data/site.json'].content);
  const skeleton = sk.buildCanvasSkeleton({ files, page, siteId: 'site_1', siteData });
  const html = skeleton.html;
  const ids = sk.readSkeletonBlockIds(html);
  assert.deepEqual(ids, [
    'layout-site-header', 'layout-site-nav', 'layout-main', 'home-hero', 'home-tag-cloud',
    'home-section-head', 'home-post-list', 'layout-site-footer',
  ]);
  // 布局与页面组合：slot 被页面内容替换
  assert.ok(skeleton.injected.slotReplaced);
  assert.ok(html.includes('class="site-header"'));
  assert.ok(html.includes('class="site-footer"'));
  assert.ok(html.includes('class="hero"'));
  assert.ok(html.includes('全部文章 →'));
  assert.ok(html.includes('还没有文章'), '表达式内的静态元素文字应保留（如空状态提示）');
  // 站点绑定替换为当前 site.json 值
  assert.ok(html.includes('我的站点'));
  assert.ok(html.includes('作者'));
  assert.ok(html.includes('简介内容'));
  assert.ok(html.includes(siteData.footer));
  // 动态内容占位
  assert.ok(html.includes('sf-skel-expr') || html.includes('sf-skel-content'));
  assert.ok(html.includes('动态内容'));
  // 安全：无脚本、无事件属性、无 href、无 meta/base/link/iframe/object/embed/form、无远程地址
  for (const forbidden of ['<script', '<style', '<meta', '<base', '<link', '<iframe', '<object', '<embed', '<form', ' onerror=', ' onclick=', ' onload=', 'href=', 'target=', 'javascript:', 'http://', 'https://']) {
    assert.equal(html.includes(forbidden), false, `骨架 HTML 不应包含 ${forbidden}`);
  }
  // 页面自带的 theme 切换内联脚本被丢弃
  assert.equal(html.includes('localStorage'), false);
  // CSS：包含强制 hidden 规则、模板令牌与占位样式；无远程/无 @import
  assert.ok(skeleton.css.includes('[data-sf-block][hidden] { display: none !important; }'));
  assert.ok(skeleton.css.includes('--bg: #f6f1e7;'));
  assert.ok(skeleton.css.includes('sf-skel-expr'));
  assert.ok(skeleton.css.includes('data:image/svg+xml'), 'data: 图片（纸纹）允许保留');
  assert.equal(/@import/i.test(skeleton.css), false);
  assert.equal(/url\(\s*["']?https?:/i.test(skeleton.css), false);
  assert.equal(/https?:\/\//.test(html), false);
});

test('canvas-skeleton：恶意 HTML/属性/远程资源被清洗（脚本/事件/导航/iframe/form/meta/base/link/svg/远程图片与样式）', () => {
  const page = {
    id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro', blockEditing: true,
  };
  const pageSrc = `---
const x = 1;
---
<Base>
  <script>window.__pwned = 1;</script>
  <style>body { background: url(https://evil.test/bg.png); }</style>
  <section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable class="hero">
    <img src=x onerror="window.__pwned=2" alt="x">
    <a href="/evil-target.html" target="_top" onclick="window.__pwned=3">go</a>
    <a href="javascript:alert(1)">js</a>
    <svg onload="window.__pwned=4"><circle r="4"/></svg>
    <iframe src="https://evil.test/frame"></iframe>
    <object data="https://evil.test/o"></object>
    <embed src="https://evil.test/e">
    <form action="https://evil.test/post"><input name="q"><button>go</button></form>
    <link rel="stylesheet" href="https://evil.test/x.css">
    <meta http-equiv="refresh" content="0;url=/evil-target.html">
    <base href="https://evil.test/">
    <div style="background: url(https://evil.test/x.png)" class="bad-style">x</div>
    <div style="color: red" class="safe-style">y</div>
    <img src="https://evil.test/remote.png" alt="remote">
    <img src="/img/local.png" alt="local">
    <img src="data:image/png;base64,AAAA" alt="data-img">
    <p data-sf-field="note">Tom &amp; Jerry &lt;script&gt;</p>
  </section>
  <div data-sf-block="home-plain" data-sf-block-type="section-head" data-sf-replaceable hidden>plain</div>
</Base>`;
  const files = {
    'src/pages/index.astro': { kind: 'astro', content: pageSrc },
  };
  const skeleton = sk.buildCanvasSkeleton({ files, page, siteId: 'site_9', siteData: {} });
  const html = skeleton.html;
  for (const forbidden of ['<script', '<style', '<svg', '<iframe', '<object', '<embed', '<form', '<input', '<button', '<link', '<meta', '<base', 'onerror', 'onclick', 'onload', 'href=', 'javascript:', 'evil.test', 'data-sf-block="fake"']) {
    assert.equal(html.includes(forbidden), false, `恶意输入未被清洗：${forbidden}`);
  }
  assert.ok(html.includes('data-sf-block="home-hero"'));
  assert.ok(html.includes('data-sf-block="home-plain"'));
  assert.ok(html.includes('data-sf-field="note"'));
  assert.ok(html.includes('Tom &amp; Jerry &lt;script&gt;'));
  // 本地图片改写为站点素材路径；远程图片丢弃；data: 图片保留
  assert.ok(html.includes('src="/site-assets/site_9/img/local.png"'));
  assert.equal(html.includes('remote.png'), false);
  assert.ok(html.includes('src="data:image/png;base64,AAAA"'));
  // style 属性：含 url 的丢弃，安全的保留
  assert.ok(html.includes('class="safe-style"'));
  assert.ok(html.includes('style="color: red"'));
  assert.equal(html.includes('class="bad-style" style'), false);
  // 链接保留标签与文本但移除 href/target，不产生导航
  assert.ok(html.includes('>go</a>'));
  assert.ok(html.includes('>js</a>'));
  assert.equal(/<a[^>]*href/.test(html), false);
  // hidden 保留（用于画布显隐展示）
  assert.match(html, /data-sf-block="home-plain"[^>]*hidden/);
  // CSS 清洗：恶意 style 元素被整棵丢弃，@import/远程 url 不进入画布 CSS
  assert.equal(skeleton.css.includes('evil.test'), false);
  assert.equal(/@import/i.test(skeleton.css), false);
});

test('canvas-skeleton：仅布局（<slot /> 占位）与文章页（<Content /> 占位 + 共享布局区块）', () => {
  const t = templateFiles();
  const layoutFiles = {
    'src/layouts/Base.astro': { kind: 'astro', content: t['src/layouts/Base.astro'] },
    'src/styles/global.css': { kind: 'css', content: t['src/styles/global.css'] },
  };
  const layoutSkeleton = sk.buildCanvasSkeleton({
    files: layoutFiles, page: LAYOUT_PAGE, siteId: 'site_l', siteData: { title: 'T', footer: 'F', author: 'A' },
  });
  assert.ok(layoutSkeleton.html.includes('sf-skel-slot'), '仅布局时 slot 渲染为占位符');
  assert.ok(layoutSkeleton.html.includes('页面内容插槽'));
  assert.equal(layoutSkeleton.injected.slotReplaced, true);
  assert.deepEqual(sk.readSkeletonBlockIds(layoutSkeleton.html), ['layout-site-header', 'layout-site-nav', 'layout-main', 'layout-site-footer']);

  const article = articleFixture();
  const siteData = JSON.parse(article.files['src/data/site.json'].content);
  const artSkeleton = sk.buildCanvasSkeleton({ files: article.files, page: article.page, siteId: 'site_a', siteData });
  assert.ok(artSkeleton.html.includes('sf-skel-content'));
  assert.ok(artSkeleton.html.includes('文章正文（动态内容占位）'));
  const ids = sk.readSkeletonBlockIds(artSkeleton.html);
  assert.ok(ids.includes('article-head') && ids.includes('article-prose') && ids.includes('article-foot'));
  assert.ok(ids.includes('layout-site-header') && ids.includes('layout-site-footer'));
  assert.equal(ids.indexOf('layout-main') < ids.indexOf('article-head'), true, '布局 main 内的 slot 应插入页面内容');
  assert.equal(/<Content/i.test(artSkeleton.html), false);
  assert.equal(/<script/i.test(artSkeleton.html), false);
});

test('canvas-skeleton：表达式边界（站点绑定/字符串/数字/嵌套/元素内文本）与无布局页面', () => {
  const page = { id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro', blockEditing: true };
  const src = `<Base>
  <section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <h1>{site.title}</h1>
    <p>{site.missing}</p>
    <p>{"字面量"}</p>
    <p>{42}</p>
    <p>{a + b}</p>
    <p>{cond ? (<span class="yes">YES</span>) : (<span class="no">NO</span>)}</p>
    <ul>{items.map((item) => (<li data-sf-field="x">名字：{item.name}</li>))}</ul>
    <p>前缀 {expr} 后缀</p>
  </section>
</Base>`;
  const skeleton = sk.buildCanvasSkeleton({
    files: { 'src/pages/index.astro': { kind: 'astro', content: src } },
    page, siteId: 's1', siteData: { title: '站点标题' },
  });
  const html = skeleton.html;
  assert.ok(html.includes('<h1>站点标题</h1>'));
  assert.ok(html.includes('字面量'));
  assert.ok(html.includes('<p>42</p>'));
  assert.ok(html.includes('YES') && html.includes('NO'), '条件表达式内的静态分支元素均以骨架呈现');
  assert.ok(html.includes('名字：') && html.includes('sf-skel-expr'));
  assert.ok(html.includes('前缀 ') && html.includes(' 后缀'));
  assert.equal(html.includes('site.title'), false);
  assert.equal(html.includes('site.missing'), false);
  assert.equal(html.includes('cond ?'), false);
  assert.equal(html.includes('items.map'), false);
  assert.ok(html.includes('data-sf-block="home-hero"'));
  // 未传 siteData 时不残留表达式源码
  const noData = sk.buildCanvasSkeleton({ files: { 'src/pages/index.astro': { kind: 'astro', content: src } }, page, siteId: 's1' });
  assert.equal(noData.html.includes('site.title'), false);
});

test('canvas-skeleton：sanitizeCanvasCss（@import/远程 url/expression/javascript/相对路径/站内根路径/data:）', () => {
  const css = [
    '@import url("https://evil.test/a.css");',
    '@import "https://evil.test/b.css";',
    '.a { background: url(https://evil.test/x.png); }',
    '.b { background: url("//cdn.test/y.png"); }',
    '.c { background: url(/img/local.png); }',
    '.d { background: url(data:image/svg+xml,%3Csvg%3E%3C/svg%3E); }',
    '.e { background: url("relative/path.png"); }',
    '.f { width: expression(alert(1)); }',
    '.g { behavior: url(x.htc); -moz-binding: url(x.xml); color: red; }',
    '.h { background: url(/img/with"quote.png); }',
  ].join('\n');
  const out = sk.sanitizeCanvasCss(css, { siteId: 'site_1' });
  assert.equal(/@import/i.test(out), false);
  assert.equal(/evil\.test/.test(out), false);
  assert.equal(/cdn\.test/.test(out), false);
  assert.equal(/expression\s*\(/i.test(out), false);
  assert.equal(/javascript:/i.test(out), false);
  assert.equal(/behavior\s*:/i.test(out), false);
  assert.equal(/-moz-binding\s*:/i.test(out), false);
  assert.ok(out.includes('url("/site-assets/site_1/img/local.png")'));
  assert.ok(out.includes('url(data:image/svg+xml,%3Csvg%3E%3C/svg%3E)'));
  assert.ok(out.includes('url("data:,")'), '远程/协议相对/相对 url 全部替换为 data: 空占位');
  assert.ok(out.includes('color: red'));
  assert.ok(out.includes('%22quote'));
  assert.equal(out.includes('relative/path.png'), false);
  assert.equal(sk.sanitizeImageSrc('https://x.test/a.png', 's'), null);
  assert.equal(sk.sanitizeImageSrc('//cdn.test/a.png', 's'), null);
  assert.equal(sk.sanitizeImageSrc('/img/a.png', 'site 1'), '/site-assets/site%201/img/a.png');
  assert.equal(sk.sanitizeImageSrc('data:image/png;base64,AAAA', 's'), 'data:image/png;base64,AAAA');
  assert.equal(sk.isSafeInlineStyle('color: red'), true);
  assert.equal(sk.isSafeInlineStyle('background:url(/x)'), false);
  assert.equal(sk.isSafeInlineStyle('width:expression(1)'), false);
});

/* ================================================================== */
/* C. style-model.js                                                   */
/* ================================================================== */

test('style-model：令牌解析（light/dark 13 项 + 值区间）与后端 global.css 兼容', () => {
  const css = templateFiles()['src/styles/global.css'];
  const parsed = sm.parseTokenDeclarations(css);
  assert.deepEqual(parsed.errors, []);
  assert.equal(sm.TOKEN_NAMES.length, 13);
  for (const name of sm.TOKEN_NAMES) {
    assert.ok(parsed.light[name], `缺少浅色令牌 ${name}`);
    assert.equal(css.slice(parsed.light[name].valueStart, parsed.light[name].valueEnd), parsed.light[name].value);
  }
  for (const name of sm.TOKEN_NAMES) {
    if (!parsed.dark[name]) continue;
    assert.equal(css.slice(parsed.dark[name].valueStart, parsed.dark[name].valueEnd), parsed.dark[name].value);
  }
  assert.ok(parsed.dark['--bg'] && parsed.dark['--ink'] && parsed.dark['--accent']);
  assert.equal(parsed.values.light['--bg'], '#f6f1e7');
  assert.equal(parsed.values.dark['--ink'], '#ece4d7');
  assert.equal(parsed.values.light['--accent'], '#a34514');
  // 与后端 parseTokens 抽取值一致
  const backend = beManaged.parseTokens(css);
  assert.deepEqual(Object.keys(parsed.dark).sort(), Object.keys(backend.dark).sort());
  for (const name of sm.TOKEN_NAMES) {
    assert.equal(parsed.values.light[name], backend.light[name].value, `浅色 ${name} 与后端不一致`);
    if (backend.dark[name]) assert.equal(parsed.values.dark[name], backend.dark[name].value, `深色 ${name} 与后端不一致`);
  }
});

test('全局主工作区布局：主壳/视图铺满并内部滚动；页面编辑器工作区全高、三栏独立滚动，画布自适应', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public/js/page-editor/editor.css'), 'utf8');
  const appCss = fs.readFileSync(path.join(ROOT, 'public/css/app.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  // 全局主工作区（所有视图）：app-shell 固定视口高度；main-shell 占满；view 铺满剩余空间并自身滚动
  assert.match(appCss, /\.app-shell\s*\{[^}]*grid-template-rows:\s*minmax\(0, 1fr\);[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden;/);
  assert.match(appCss, /\.main-shell\s*\{[^}]*min-height:\s*0;[^}]*height:\s*100%;[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/);
  assert.match(appCss, /\.view\s*\{[^}]*flex:\s*1 1 0;[^}]*width:\s*100%;[^}]*max-width:\s*none;[^}]*margin:\s*0;[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;/);
  assert.doesNotMatch(appCss, /max-width:\s*1380px/, '全局 view 不应再限制 1380px 最大宽度');
  assert.match(appCss, /@media \(max-width: 760px\)\s*\{[\s\S]*?\.app-shell\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\);/);
  assert.match(appJs, /viewEl\.scrollTo\(\{\s*top:\s*0/, '路由切换应重置 #view 自身滚动位置');
  // 页面编辑器工作区：仅去掉全局 view 内边距并改为全高弹性容器；列表/概览（.pe-shell）继续沿用全局 view 的滚动与内边距
  assert.match(css, /\.view:has\(> \.pe-ws\)\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*padding:\s*0;[^}]*overflow:\s*hidden;[^}]*animation:\s*none;/);
  assert.doesNotMatch(css, /\.(?:app-shell|main-shell):has\(/);
  assert.match(css, /\.pe-shell\s*\{[^}]*\}/, '页面列表壳样式仍应存在（不参与全高工作区铺满）');
  // 工作区外框铺满、顶部工具栏 100%
  assert.match(css, /\.pe-ws\s*\{[^}]*flex:\s*1 1 0;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/);
  assert.match(css, /\.pe-ws > \[data-ws-toolbar\]\s*\{[^}]*width:\s*100%;/);
  assert.match(css, /\.pe-ws-toolbar\s*\{[^}]*width:\s*100%;/);
  // 三栏铺满剩余高度；左右面板固定宽度、各自内部滚动，无旧的视口高度 calc 限制
  assert.match(css, /\.pe-ws-grid\s*\{[^}]*grid-template-columns:\s*272px minmax\(0, 1fr\) 352px;[^}]*align-items:\s*stretch;[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/);
  assert.match(css, /\.pe-ws-outline, \.pe-ws-side\s*\{[^}]*height:\s*100%;[^}]*max-height:\s*none;[^}]*overflow-y:\s*auto;/);
  assert.doesNotMatch(css, /max-height:\s*calc\(100vh - 148px\)/);
  // 中间画布铺满可用区域，iframe 自适应高度，不再使用固定 680px / min-height 420px
  assert.match(css, /\.pe-ws-canvas\s*\{[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*height:\s*100%;[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow-y:\s*auto;/);
  assert.match(css, /\.pe-ws-stage\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*overflow:\s*auto;[^}]*display:\s*flex;/);
  assert.match(css, /\.pe-ws-viewport\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/);
  assert.match(css, /\.pe-ws-iframe\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;/);
  assert.doesNotMatch(css, /\.pe-ws-iframe\s*\{[^}]*height:\s*680px/);
  assert.doesNotMatch(css, /\.pe-ws-stage\s*\{[^}]*min-height:\s*420px/);
  // 中等视口（≤1280）仍保持紧凑三栏，不把右侧面板折到下一行；仅 ≤860 才纵向堆叠
  assert.match(css, /@media \(max-width: 1280px\)\s*\{[\s\S]*?\.pe-ws-grid\s*\{[^}]*grid-template-columns:\s*220px minmax\(0, 1fr\) 290px;[^}]*gap:\s*12px;/);
  assert.match(css, /@media \(max-width: 1280px\)\s*\{[\s\S]*?\.pe-ws-side\s*\{[^}]*grid-column:\s*auto;/);
  assert.doesNotMatch(css, /\.pe-ws-grid\s*\{\s*grid-template-columns:\s*236px/);
  // 窄屏改为单列时由工作区网格自身滚动，并给画布保留可用高度（不把三行等分压扁）
  assert.match(css, /@media \(max-width: 860px\)\s*\{[\s\S]*?\.pe-ws-grid\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*align-content:\s*start;[^}]*overflow-y:\s*auto;/);
  assert.match(css, /@media \(max-width: 860px\)\s*\{[\s\S]*?\.pe-ws-canvas\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*440px;/);
});

test('style-model：setTokenValue 仅替换值区间（字节保真）、校验非法值、与后端 validateTokenValue 一致', () => {
  const css = templateFiles()['src/styles/global.css'];
  const before = sm.parseTokenDeclarations(css);
  const light = sm.setTokenValue(css, 'light', '--accent', '#123456');
  assert.equal(light.ok, true);
  const target = before.light['--accent'];
  assert.equal(light.css.slice(0, target.valueStart), css.slice(0, target.valueStart));
  assert.ok(light.css.slice(target.valueStart).startsWith('#123456'));
  assert.equal(light.css.slice(target.valueStart + '#123456'.length), css.slice(target.valueEnd));
  assert.equal(sm.parseTokenDeclarations(light.css).values.light['--accent'], '#123456');
  assert.equal(sm.parseTokenDeclarations(light.css).values.light['--bg'], '#f6f1e7', '其它令牌不变');
  // 深色令牌
  const dark = sm.setTokenValue(css, 'dark', '--ink', '#ffffff');
  assert.equal(dark.ok, true);
  assert.equal(sm.parseTokenDeclarations(dark.css).values.dark['--ink'], '#ffffff');
  // 字体栈/阴影合法值
  assert.equal(sm.setTokenValue(css, 'light', '--serif', '"Noto Serif SC", Georgia, serif').ok, true);
  assert.equal(sm.setTokenValue(css, 'light', '--shadow', '0 10px 20px rgba(0, 0, 0, 0.2)').ok, true);
  // 非法值
  for (const [name, value] of [
    ['--accent', 'not-a-color'], ['--accent', 'url(https://evil.test/x)'], ['--accent', '#12'],
    ['--accent', ''], ['--accent', '#fff; color: red'], ['--accent', 'expression(alert(1))'],
    ['--accent', 'red !important'], ['--serif', 'font; background: red'], ['--shadow', 'nonsense'],
    ['--unknown', 'red'],
  ]) {
    const res = sm.setTokenValue(css, 'light', name, value);
    assert.equal(res.ok, false, `非法令牌值应被拒绝：${name}=${value}`);
  }
  // 与后端 validateTokenValue 一致性
  const samples = [
    ['--bg', '#f6f1e7'], ['--bg', 'rgb(255, 255, 255)'], ['--bg', 'transparent'], ['--bg', 'bad'],
    ['--shadow', '0 18px 40px -28px rgba(49, 34, 16, 0.45)'], ['--shadow', '1px'], ['--shadow', '0 1px red'],
    ['--serif', '"Songti SC", Georgia, serif'], ['--sans', 'system-ui, sans-serif'], ['--serif', 'bad;font'],
    ['--accent', 'url(/x)'], ['--accent', 'red !important'], ['--unknown', 'red'],
  ];
  for (const [name, value] of samples) {
    assert.equal(sm.validateTokenValue(name, value).ok, beManaged.validateTokenValue(name, value).ok, `与后端令牌校验不一致：${name}=${value}`);
  }
  // 模式/文件边界
  assert.equal(sm.setTokenValue(css, 'sepia', '--accent', '#fff').ok, false);
  assert.equal(sm.setTokenValue('body { color: red; }', 'light', '--accent', '#fff').code, 'TOKEN_NOT_FOUND');
  assert.equal(sm.setTokenValue('body { color: red;', 'light', '--accent', '#fff').code, 'CSS_UNBALANCED');
});

test('style-model：sf:blocks 解析/写入/归并/删除/校验，与后端 ensureManagedCss 规范化结果一致', () => {
  const t = templateFiles();
  const base = t['src/styles/sf-custom.css'];
  const parsed = sm.parseManagedSections(base);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.sections.base && parsed.sections.blocks && parsed.sections.theme);
  assert.equal(sm.readBlockStyles(base).ok, true);
  assert.deepEqual(sm.readBlockStyles(base).rules, {});

  // 写入规则
  let res = sm.setBlockStyles(base, 'home-hero', { 'padding-block': '24px', color: '#111111' });
  assert.equal(res.ok, true);
  assert.equal(res.css, beManaged.ensureManagedCss(res.css), '前端写入后应已是后端规范化形态（逐字节一致）');
  assert.ok(res.css.includes('[data-sf-block="home-hero"] { padding-block: 24px; color: #111111; }'));
  // 其它字节（托管段之外）不变
  const prefix = base.slice(0, parsed.sections.blocks.contentStart);
  const suffix = base.slice(parsed.sections.blocks.contentEnd);
  assert.ok(res.css.startsWith(prefix));
  assert.ok(res.css.endsWith(suffix));
  assert.equal(res.css.includes('sf:base:start'), true);
  assert.equal(res.css.includes('[data-sf-block][hidden] { display: none !important; }'), true);

  // 第二个区块：ID 稳定排序（about-card 在 home-hero 前）
  res = sm.setBlockStyles(res.css, 'notfound-hero', { 'padding-block': '12px' });
  res = sm.setBlockStyles(res.css, 'about-card', { 'border-radius': '12px' });
  assert.equal(res.ok, true);
  const lines = res.css.match(/\[data-sf-block="[^"]+"\] \{[^}]*\}/g);
  assert.deepEqual(lines, [
    '[data-sf-block="about-card"] { border-radius: 12px; }',
    '[data-sf-block="home-hero"] { padding-block: 24px; color: #111111; }',
    '[data-sf-block="notfound-hero"] { padding-block: 12px; }',
  ]);
  assert.equal(res.css, beManaged.ensureManagedCss(res.css));

  // 覆盖与删除
  res = sm.setBlockStyles(res.css, 'home-hero', { color: 'red' });
  assert.ok(res.css.includes('[data-sf-block="home-hero"] { padding-block: 24px; color: red; }'));
  res = sm.setBlockStyles(res.css, 'home-hero', { color: '', 'padding-block': '' });
  assert.equal(/\[data-sf-block="home-hero"\]/.test(res.css), false, '清空全部属性后移除该区块规则');
  assert.equal(res.css, beManaged.ensureManagedCss(res.css));
  const read = sm.readBlockStyles(res.css);
  assert.equal(read.ok, true);
  assert.deepEqual(read.rules['about-card'], { 'border-radius': '12px' });

  // 非法属性/值/ID/选择器
  const badProp = sm.setBlockStyles(base, 'home-hero', { position: 'fixed' });
  assert.equal(badProp.ok, false);
  assert.equal(badProp.code, 'MANAGED_CSS_PROP_INVALID');
  for (const value of ['24px !important', 'url(https://evil.test/x.png)', 'url(//cdn/x)', 'expression(alert(1))', '1px; color: red', 'red}body{']) {
    const badValue = sm.setBlockStyles(base, 'home-hero', { 'padding-block': value });
    assert.equal(badValue.ok, false, `非法样式值应被拒绝：${value}`);
  }
  assert.equal(sm.setBlockStyles(base, 'Bad_ID', { color: 'red' }).ok, false);
  assert.equal(sm.setBlockStyles(base, 'home-hero', { 'background-image': 'url(/img/a.png)' }).ok, true, '站内本地 url 允许');
  const invalidRuleCss = base.replace('/* sf:blocks:start（由页面编辑器维护：区块属性 → 规则；按区块全局唯一 ID 归并、稳定排序；可手动编辑但保存时会被规范化） */', '/* sf:blocks:start（x） */\nbody { color: red; }\n/* sf:blocks:start（y） */');
  // 简单构造：blocks 段中存在非法选择器
  const badBlocks = base.replace(/\n\/\* sf:blocks:end \*\//, '\nbody { color: red; }\n/* sf:blocks:end */');
  const badSelector = sm.setBlockStyles(badBlocks, 'home-hero', { color: 'red' });
  assert.equal(badSelector.ok, false);
  assert.equal(badSelector.code, 'MANAGED_CSS_INVALID');
  void invalidRuleCss;
  // 托管段损坏 / 缺失
  const broken = base.replace('/* sf:blocks:end */', '');
  const brokenRes = sm.setBlockStyles(broken, 'home-hero', { color: 'red' });
  assert.equal(brokenRes.ok, false);
  assert.equal(brokenRes.code, 'MANAGED_CSS_BROKEN');
  const noSections = '.custom { color: blue; }';
  assert.equal(sm.setBlockStyles(noSections, 'home-hero', { color: 'red' }).code, 'MANAGED_CSS_MISSING');
  // 手工 CSS（托管段之外）保留
  const withManual = `.manual { color: red; }\n${base}\n.tail { color: blue; }\n`;
  const edited = sm.setBlockStyles(withManual, 'home-hero', { color: '#222222' });
  assert.equal(edited.ok, true);
  assert.ok(edited.css.startsWith('.manual { color: red; }\n'));
  assert.ok(edited.css.endsWith('\n.tail { color: blue; }\n'));
  // 与后端 normalizeBlocksSection 一致
  const backendNorm = beManaged.normalizeBlocksSection('[data-sf-block="home-hero"] { color: #222222; }\n');
  assert.ok(edited.css.includes(backendNorm.normalized));
});

test('style-model：checkCssBalance 检测括号/字符串/注释不配对', () => {
  assert.equal(sm.checkCssBalance('a { color: red; }').ok, true);
  assert.equal(sm.checkCssBalance('@media (max-width: 10px) { a { color: red; } }').ok, true);
  assert.equal(sm.checkCssBalance('a { content: "}"; }').ok, true);
  assert.equal(sm.checkCssBalance('a { color: red;').ok, false);
  assert.equal(sm.checkCssBalance('a { color: red; } }').ok, false);
  assert.equal(sm.checkCssBalance('a { content: "unterminated; }').ok, false);
  assert.equal(sm.checkCssBalance('a { color: red; } /* unclosed').ok, false);
});

/* ================================================================== */
/* D. workspace-model.js：文件/脏状态/区块收集/操作矩阵                */
/* ================================================================== */

test('workspace-model：filesFromOpenResponse / computeDirtyRels（初始不脏、编辑变脏、还原不脏、BOM 处理）', () => {
  const { files } = indexFixture();
  assert.deepEqual(wm.computeDirtyRels(files), []);
  files['src/pages/index.astro'].content = files['src/pages/index.astro'].content.replace('全部文章 →', '全部文章 & 更多 →');
  assert.deepEqual(wm.computeDirtyRels(files), ['src/pages/index.astro']);
  files['src/pages/index.astro'].content = templateFiles()['src/pages/index.astro'];
  assert.deepEqual(wm.computeDirtyRels(files), []);

  // BOM 文件：content 无 BOM，baseline 为含 BOM 的磁盘字节哈希
  const text = '---\ntitle: bom\n---\n<div data-sf-block="home-hero" data-sf-block-type="hero">x</div>';
  const withBom = `\uFEFF${text}`;
  const entry = makeFileEntry('src/pages/index.astro', text, {
    bom: true, baseline: { sha256: sha256Hex(withBom), size: Buffer.byteLength(withBom, 'utf8') }, sha256: sha256Hex(withBom),
  });
  const files2 = wm.filesFromOpenResponse({ files: [entry] });
  assert.equal(wm.submittedFileHash(files2['src/pages/index.astro']), sha256Hex(withBom));
  assert.deepEqual(wm.computeDirtyRels(files2), []);
  files2['src/pages/index.astro'].content = `${text}!`;
  assert.deepEqual(wm.computeDirtyRels(files2), ['src/pages/index.astro']);

  // 新建文件（baseline:null）
  const newFiles = wm.filesFromOpenResponse({ files: [makeFileEntry('src/pages/new.astro', '', { baseline: null, exists: false })] });
  assert.deepEqual(wm.computeDirtyRels(newFiles), []);
  newFiles['src/pages/new.astro'].content = '<div></div>';
  assert.deepEqual(wm.computeDirtyRels(newFiles), ['src/pages/new.astro']);

  // 快照/还原
  const snap = wm.snapshotContents(files);
  const before = files['src/pages/index.astro'].content;
  files['src/pages/index.astro'].content = 'changed';
  wm.restoreContents(files, snap);
  assert.equal(files['src/pages/index.astro'].content, before);
});

test('workspace-model：collectWorkspaceBlocks 布局在前/页面在后、共享标记、重复 ID 禁用操作、page-type 文件顺序', () => {
  const { blocks, rels, page } = indexFixture();
  assert.deepEqual(rels, ['src/layouts/Base.astro', 'src/pages/index.astro']);
  assert.deepEqual(blocks.map((b) => b.blockId), [
    'layout-site-header', 'layout-site-nav', 'layout-main', 'layout-site-footer',
    'home-hero', 'home-tag-cloud', 'home-section-head', 'home-post-list',
  ]);
  const layoutBlock = blocks.find((b) => b.blockId === 'layout-main');
  assert.equal(layoutBlock.shared, true);
  assert.equal(layoutBlock.impact, 'site');
  assert.equal(layoutBlock.rel, 'src/layouts/Base.astro');
  const pageBlock = blocks.find((b) => b.blockId === 'home-hero');
  assert.equal(pageBlock.shared, false);
  assert.equal(pageBlock.impact, 'page');
  assert.equal(blocks.find((b) => b.blockId === 'home-section-head').fields[0].key, 'section-head-more');
  assert.deepEqual(wm.collectWorkspaceBlocks({ page, files: indexFixture().files }).duplicates, []);

  // page-type：files [Base, article] —— 布局在前
  const t = templateFiles();
  const pageType = {
    id: 'page-type:article', pageKey: 'article', title: '文章详情页（页面类型）', kind: 'page-type',
    rel: 'src/pages/posts/[...slug].astro', files: ['src/layouts/Base.astro', 'src/pages/posts/[...slug].astro'],
    shared: true, impact: 'site', blockEditing: true,
  };
  const files = wm.filesFromOpenResponse(makeOpenResponse(pageType, {
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/pages/posts/[...slug].astro': t['src/pages/posts/[...slug].astro'],
    'src/styles/global.css': t['src/styles/global.css'],
  }));
  const collected = wm.collectWorkspaceBlocks({ page: pageType, files });
  assert.deepEqual(collected.rels, ['src/layouts/Base.astro', 'src/pages/posts/[...slug].astro']);
  assert.deepEqual(collected.blocks.map((b) => b.blockId), [
    'layout-site-header', 'layout-site-nav', 'layout-main', 'layout-site-footer',
    'article-head', 'article-prose', 'article-foot',
  ]);

  // 重复 ID：同文件重复 → duplicate 且 allowedOps 为空
  const dupSrc = `<Base>\n  <div data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>1</div>\n  <div data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>2</div>\n  <div data-sf-block="home-plain" data-sf-block-type="hero" data-sf-replaceable>3</div>\n</Base>`;
  const dupFiles = wm.filesFromOpenResponse(makeOpenResponse(INDEX_PAGE, { 'src/pages/index.astro': dupSrc }));
  const dupCollected = wm.collectWorkspaceBlocks({ page: INDEX_PAGE, files: dupFiles });
  assert.deepEqual(dupCollected.duplicates, ['home-hero']);
  const dupBlocks = dupCollected.blocks.filter((b) => b.blockId === 'home-hero');
  assert.equal(dupBlocks.length, 2);
  assert.equal(dupBlocks.every((b) => b.duplicate === true && b.allowedOps.length === 0), true);
  assert.equal(dupCollected.blocks.find((b) => b.blockId === 'home-plain').duplicate, false);
  // 服务端 duplicateBlockIds 标记同样生效
  const serverDup = wm.collectWorkspaceBlocks({ page: INDEX_PAGE, files: indexFixture().files, duplicateBlockIds: ['home-hero'] });
  const hero = serverDup.blocks.find((b) => b.blockId === 'home-hero');
  assert.equal(hero.duplicate, true);
  assert.deepEqual(hero.allowedOps, []);
});

test('workspace-model：explainBlockOps / hiddenStateOf 按操作矩阵给出允许与禁用原因', () => {
  const { blocks, files, page } = indexFixture();
  const block = (id) => blocks.find((b) => b.blockId === id);
  const opsOf = (id) => wm.explainBlockOps({ block: block(id), blocks, page, files });
  const heroOps = opsOf('home-hero');
  assert.equal(heroOps.style.allowed, true);
  assert.equal(heroOps.hide.allowed, true);
  assert.equal(heroOps.duplicate.allowed, true);
  assert.equal(heroOps.delete.allowed, true);
  assert.equal(heroOps['move-up'].allowed, false);
  assert.match(heroOps['move-up'].reason, /相邻静态伙伴/);
  assert.equal(heroOps['insert-after'].allowed, true);
  assert.equal(heroOps['reorder-to'].allowed, false);

  const tagOps = opsOf('home-tag-cloud');
  assert.equal(tagOps.hide.allowed, true, '表达式内区块允许显隐');
  assert.equal(tagOps.duplicate.allowed, false);
  assert.match(tagOps.duplicate.reason, /受保护|表达式/);
  assert.equal(tagOps.delete.allowed, false);
  assert.equal(tagOps['insert-after'].allowed, false);

  const headerOps = opsOf('layout-site-header');
  assert.equal(headerOps.style.allowed, true);
  assert.equal(headerOps.hide.allowed, false);
  assert.match(headerOps.hide.reason, /禁止隐藏/);
  assert.equal(headerOps.delete.allowed, false);
  assert.match(headerOps.delete.reason, /受保护/);
  assert.equal(headerOps['insert-after'].allowed, false, '共享布局区块不属于当前页面文件');
  const navOps = opsOf('layout-site-nav');
  assert.equal(navOps.hide.allowed, true, 'site-nav 允许显隐');

  // 文章页：prose 禁止隐藏，article-head 允许隐藏，article-foot 允许复制/删除（无 replace）
  const art = articleFixture();
  const artOps = (id) => wm.explainBlockOps({ block: art.blocks.find((b) => b.blockId === id), blocks: art.blocks, page: art.page, files: art.files });
  assert.equal(artOps('article-prose').hide.allowed, false);
  assert.equal(artOps('article-prose').style.allowed, true);
  assert.equal(artOps('article-head').hide.allowed, true);
  assert.equal(artOps('article-head').delete.allowed, false);
  assert.equal(artOps('article-foot').delete.allowed, true);
  assert.equal(artOps('article-foot').duplicate.allowed, true);
  assert.equal(artOps('article-foot')['insert-after'].allowed, true);

  // hidden 状态读取
  const content = files['src/pages/index.astro'].content;
  const indexBlock = blocks.find((b) => b.blockId === 'home-hero');
  assert.equal(wm.hiddenStateOf(content, indexBlock), false);
  const hiddenContent = content.replace('data-sf-replaceable>', 'data-sf-replaceable hidden>');
  const reparsed = wm.collectWorkspaceBlocks({ page, files: { ...files, 'src/pages/index.astro': { ...files['src/pages/index.astro'], content: hiddenContent } } });
  assert.equal(wm.hiddenStateOf(hiddenContent, reparsed.blocks.find((b) => b.blockId === 'home-hero')), true);
});

test('workspace-model：planBlockOp duplicate/delete/toggle-hidden（保留原 ID、字节保真、受保护拒绝）', () => {
  const { files, blocks, page } = indexFixture();
  const original = files['src/pages/index.astro'].content;
  const hero = blocks.find((b) => b.blockId === 'home-hero');

  const dup = wm.planBlockOp({ op: 'duplicate', blockId: 'home-hero', blocks, files, page });
  assert.equal(dup.ok, true);
  assert.equal(dup.newBlockId, 'home-hero-2');
  assert.equal(dup.rel, 'src/pages/index.astro');
  assert.ok(dup.content.startsWith(original.slice(0, hero.end)), '复制前的字节不变');
  assert.ok(dup.content.endsWith(original.slice(hero.end)), '复制后的字节不变');
  const dupBlocks = feContract.parseContractSource('src/pages/index.astro', dup.content).blocks;
  assert.deepEqual(dupBlocks.map((b) => b.blockId), ['home-hero', 'home-hero-2', 'home-tag-cloud', 'home-section-head', 'home-post-list']);
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', dup.content).duplicateIds, []);
  // 新 ID 已占用时继续递增
  const used = new Set(blocks.map((b) => b.blockId));
  const dup2 = wm.planBlockOp({ op: 'duplicate', blockId: 'home-hero', blocks: feContract.parseContractSource('src/pages/index.astro', dup.content).blocks, files: { ...files, 'src/pages/index.astro': { ...files['src/pages/index.astro'], content: dup.content } }, page, usedIds: new Set([...used, 'home-hero-2']) });
  assert.equal(dup2.ok, true);
  assert.equal(dup2.newBlockId, 'home-hero-3');

  // 删除可删除区块
  const del = wm.planBlockOp({ op: 'delete', blockId: 'home-section-head', blocks, files, page });
  assert.equal(del.ok, true);
  assert.equal(del.content.slice(0, original.indexOf('<div class="section-head"')), original.slice(0, original.indexOf('<div class="section-head"')));
  const delBlocks = feContract.parseContractSource('src/pages/index.astro', del.content).blocks.map((b) => b.blockId);
  assert.deepEqual(delBlocks, ['home-hero', 'home-tag-cloud', 'home-post-list']);
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', del.content).errors, []);

  // 受保护/表达式内区块拒绝删除/复制
  const delProtected = wm.planBlockOp({ op: 'delete', blockId: 'home-post-list', blocks, files, page });
  assert.equal(delProtected.ok, false);
  assert.match(delProtected.reason, /表达式|受保护/);
  const delLayout = wm.planBlockOp({ op: 'delete', blockId: 'layout-main', blocks, files, page });
  assert.equal(delLayout.ok, false);
  assert.match(delLayout.reason, /受保护/);
  const dupProtected = wm.planBlockOp({ op: 'duplicate', blockId: 'home-tag-cloud', blocks, files, page });
  assert.equal(dupProtected.ok, false);
  // 重复 ID 的区块拒绝全部操作
  const dupIdBlocks = blocks.map((b) => (b.blockId === 'home-hero' ? { ...b, duplicate: true, allowedOps: [] } : b));
  assert.equal(wm.planBlockOp({ op: 'delete', blockId: 'home-hero', blocks: dupIdBlocks, files, page }).ok, false);

  // 显隐：表达式内区块允许 hidden，再次切换逐字节还原
  const hide = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'home-tag-cloud', blocks, files, page });
  assert.equal(hide.ok, true);
  assert.equal(hide.hidden, true);
  assert.ok(hide.content.includes('data-sf-block-type="tag-cloud" data-sf-required hidden>'));
  const hiddenBlocks = feContract.parseContractSource('src/pages/index.astro', hide.content).blocks;
  const nextFiles = { ...files, 'src/pages/index.astro': { ...files['src/pages/index.astro'], content: hide.content } };
  const show = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'home-tag-cloud', blocks: hiddenBlocks, files: nextFiles, page });
  assert.equal(show.ok, true);
  assert.equal(show.hidden, false);
  assert.equal(show.content, original, '显隐切换往返应逐字节还原');

  // prose/main 等禁止隐藏
  const art = articleFixture();
  const hideProse = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'article-prose', blocks: art.blocks, files: art.files, page: art.page });
  assert.equal(hideProse.ok, false);
  assert.match(hideProse.reason, /禁止隐藏/);
  const hideNav = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'layout-site-nav', blocks: art.blocks, files: art.files, page: art.page });
  assert.equal(hideNav.ok, true);
  assert.ok(hideNav.content.includes('data-sf-block="layout-site-nav" data-sf-block-type="site-nav" data-sf-required hidden>'));
  const hideHeader = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'layout-site-header', blocks: art.blocks, files: art.files, page: art.page });
  assert.equal(hideHeader.ok, false);
  // 未知操作/区块
  assert.equal(wm.planBlockOp({ op: 'nope', blockId: 'home-hero', blocks, files, page }).ok, false);
  assert.equal(wm.planBlockOp({ op: 'delete', blockId: 'missing', blocks, files, page }).ok, false);
});

test('workspace-model：planBlockOp 上移/下移/拖拽调序（同组相邻静态块，字节保真与边界拒绝）', () => {
  const page = { id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro', blockEditing: true };
  const src = `<Base>
  <section data-sf-block="home-a" data-sf-block-type="hero" data-sf-replaceable>A</section>
  <section data-sf-block="home-b" data-sf-block-type="hero" data-sf-replaceable>B-long</section>

  <section data-sf-block="home-c" data-sf-block-type="hero" data-sf-replaceable>C</section>
  {tags.length > 0 && (
    <div data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>T</div>
  )}
  <section data-sf-block="home-d" data-sf-block-type="hero" data-sf-replaceable>D</section>
</Base>
`;
  const files = wm.filesFromOpenResponse(makeOpenResponse(page, { 'src/pages/index.astro': src }));
  const collected = wm.collectWorkspaceBlocks({ page, files });
  const blocks = collected.blocks;
  const ids = blocks.map((b) => b.blockId);
  assert.deepEqual(ids, ['home-a', 'home-b', 'home-c', 'home-tag-cloud', 'home-d']);
  const opsA = wm.explainBlockOps({ block: blocks[0], blocks, page, files });
  assert.equal(opsA['move-up'].allowed, false);
  assert.match(opsA['move-up'].reason, /顶部/);
  assert.equal(opsA['move-down'].allowed, true);
  assert.equal(opsA['reorder-to'].allowed, true);
  const opsC = wm.explainBlockOps({ block: blocks[2], blocks, page, files });
  assert.equal(opsC['move-down'].allowed, false);
  assert.match(opsC['move-down'].reason, /底部/);
  const opsD = wm.explainBlockOps({ block: blocks[4], blocks, page, files });
  assert.equal(opsD['move-up'].allowed, false, 'home-d 被表达式隔开，自成一组不可调序');

  const raw = new Map(blocks.map((b) => [b.blockId, src.slice(b.start, b.end)]));
  // 下移 A（与 B 交换）
  const down = wm.planBlockOp({ op: 'move-down', blockId: 'home-a', blocks, files, page });
  assert.equal(down.ok, true);
  assert.equal(down.selectedBlockId, 'home-a');
  const downBlocks = feContract.parseContractSource('src/pages/index.astro', down.content).blocks;
  assert.deepEqual(downBlocks.map((b) => b.blockId), ['home-b', 'home-a', 'home-c', 'home-tag-cloud', 'home-d']);
  // 组内原文逐字节搬移、间隙与组外不变
  const gap1 = src.slice(blocks[0].end, blocks[1].start);
  const gap2 = src.slice(blocks[1].end, blocks[2].start);
  assert.equal(down.content, `${src.slice(0, blocks[0].start)}${raw.get('home-b')}${gap1}${raw.get('home-a')}${gap2}${raw.get('home-c')}${src.slice(blocks[2].end)}`);
  assert.ok(down.content.includes('{tags.length > 0 && ('));
  // 上移 C → 与 B 交换
  const up = wm.planBlockOp({ op: 'move-up', blockId: 'home-c', blocks, files, page });
  assert.equal(up.ok, true);
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', up.content).blocks.map((b) => b.blockId), ['home-a', 'home-c', 'home-b', 'home-tag-cloud', 'home-d']);
  // 拖拽调序：A 拖到 C 位置 → [B, C, A]
  const dragged = wm.planBlockOp({ op: 'reorder-to', blockId: 'home-a', targetBlockId: 'home-c', blocks, files, page });
  assert.equal(dragged.ok, true);
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', dragged.content).blocks.map((b) => b.blockId), ['home-b', 'home-c', 'home-a', 'home-tag-cloud', 'home-d']);
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', dragged.content).errors, []);
  // 跨组/边界拒绝
  const crossGroup = wm.planBlockOp({ op: 'reorder-to', blockId: 'home-a', targetBlockId: 'home-d', blocks, files, page });
  assert.equal(crossGroup.ok, false);
  const top = wm.planBlockOp({ op: 'move-up', blockId: 'home-a', blocks, files, page });
  assert.equal(top.ok, false);
  const bottom = wm.planBlockOp({ op: 'move-down', blockId: 'home-c', blocks, files, page });
  assert.equal(bottom.ok, false);
  // 受保护区块不可调序
  const protectedMove = wm.planBlockOp({ op: 'move-up', blockId: 'home-tag-cloud', blocks, files, page });
  assert.equal(protectedMove.ok, false);
});

test('workspace-model：planBlockOp insert 预设（仅内置静态预设、分配唯一 ID、插入位置、字段可编辑）', () => {
  const { files, blocks, page } = indexFixture();
  const used = new Set(blocks.map((b) => b.blockId));
  const ins = wm.planBlockOp({ op: 'insert', presetId: 'text-section', blocks, files, page, usedIds: used });
  assert.equal(ins.ok, true);
  assert.equal(ins.rel, 'src/pages/index.astro');
  assert.equal(ins.newBlockId, 'home-text-section');
  const parsed = feContract.parseContractSource('src/pages/index.astro', ins.content);
  assert.deepEqual(parsed.errors, []);
  const newBlock = parsed.blocks.find((b) => b.blockId === 'home-text-section');
  assert.ok(newBlock);
  assert.equal(newBlock.type, 'text-section');
  assert.equal(newBlock.replaceable, true);
  assert.equal(newBlock.protected, false);
  assert.deepEqual(newBlock.fields.map((f) => [f.key, f.editable]), [['title', true], ['body', true]]);
  // 插入到所选静态区块之后（targetBlockId）
  const hero = blocks.find((b) => b.blockId === 'home-hero');
  const insAfter = wm.planBlockOp({ op: 'insert', presetId: 'cta', blockId: undefined, blocks, files, page, usedIds: used, targetBlockId: 'home-hero' });
  assert.equal(insAfter.ok, true);
  const insAfterIds = feContract.parseContractSource('src/pages/index.astro', insAfter.content).blocks.map((b) => b.blockId);
  assert.equal(insAfterIds.indexOf('home-cta'), insAfterIds.indexOf('home-hero') + 1, '新块应紧跟目标区块');
  assert.ok(insAfter.content.indexOf('home-cta') < insAfter.content.indexOf('home-tag-cloud'));
  assert.ok(hero);
  // 占用时追加 -2
  const ins2 = wm.planBlockOp({ op: 'insert', presetId: 'text-section', blocks, files, page, usedIds: new Set([...used, 'home-text-section']) });
  assert.equal(ins2.newBlockId, 'home-text-section-2');
  // 未知预设拒绝
  assert.equal(wm.planBlockOp({ op: 'insert', presetId: 'evil-script', blocks, files, page }).ok, false);
  // 布局页插入（page.rel = Base.astro）
  const layoutFiles = wm.filesFromOpenResponse(makeOpenResponse(LAYOUT_PAGE, {
    'src/layouts/Base.astro': templateFiles()['src/layouts/Base.astro'],
  }));
  const layoutBlocks = wm.collectWorkspaceBlocks({ page: LAYOUT_PAGE, files: layoutFiles }).blocks;
  const layoutIns = wm.planBlockOp({ op: 'insert', presetId: 'cta', blocks: layoutBlocks, files: layoutFiles, page: LAYOUT_PAGE, usedIds: new Set(layoutBlocks.map((b) => b.blockId)) });
  assert.equal(layoutIns.ok, true);
  assert.equal(layoutIns.rel, 'src/layouts/Base.astro');
  assert.equal(layoutIns.newBlockId, 'layout-cta');
  const parsedLayout = feContract.parseContractSource('src/layouts/Base.astro', layoutIns.content);
  assert.deepEqual(parsedLayout.errors, []);
  assert.ok(parsedLayout.blocks.some((b) => b.blockId === 'layout-cta'));
});

/* ================================================================== */
/* E. workspace-model.js：字段/绑定/图片/令牌/样式/校验/保存/错误      */
/* ================================================================== */

test('workspace-model：planFieldEdit 替换字段纯文本并转义；非可编辑字段给出原因', () => {
  const { files, blocks } = indexFixture();
  const sectionHead = blocks.find((b) => b.blockId === 'home-section-head');
  const original = files['src/pages/index.astro'].content;
  const plan = wm.planFieldEdit({ block: sectionHead, fieldKey: 'section-head-more', value: '查看全部 & 更多 <内容>', files });
  assert.equal(plan.ok, true);
  assert.equal(plan.rel, 'src/pages/index.astro');
  assert.ok(plan.content.includes('<a data-sf-field="section-head-more" href={withBase(\'/posts/\')}>查看全部 &amp; 更多 &lt;内容&gt;</a>'));
  assert.equal(plan.content.slice(0, sectionHead.fields[0].start), original.slice(0, sectionHead.fields[0].start));
  const reparsed = feContract.parseContractSource('src/pages/index.astro', plan.content);
  const field = reparsed.fields.find((f) => f.key === 'section-head-more');
  assert.equal(field.editable, true);
  assert.equal(field.text, '查看全部 &amp; 更多 &lt;内容&gt;');
  // 中文/emoji
  const plan2 = wm.planFieldEdit({ block: sectionHead, fieldKey: 'section-head-more', value: '全部文章 🎉', files });
  assert.ok(plan2.content.includes('全部文章 🎉</a>'));
  // 未知字段
  assert.equal(wm.planFieldEdit({ block: sectionHead, fieldKey: 'missing', value: 'x', files }).ok, false);
  // 非可编辑字段（表达式）给出原因
  const customPage = { id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro', blockEditing: true };
  const src = `<Base>\n  <section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>\n    <p data-sf-field="bad-expr">{site.title}</p>\n    <p data-sf-field="bad-child"><span>x</span></p>\n    <p data-sf-field="ok">text</p>\n  </section>\n</Base>`;
  const files2 = wm.filesFromOpenResponse(makeOpenResponse(customPage, { 'src/pages/index.astro': src }));
  const block = wm.collectWorkspaceBlocks({ page: customPage, files: files2 }).blocks[0];
  const badExpr = wm.planFieldEdit({ block, fieldKey: 'bad-expr', value: 'x', files: files2 });
  assert.equal(badExpr.ok, false);
  assert.match(badExpr.reason, /表达式/);
  const badChild = wm.planFieldEdit({ block, fieldKey: 'bad-child', value: 'x', files: files2 });
  assert.equal(badChild.ok, false);
  assert.match(badChild.reason, /子元素/);
  assert.equal(wm.describeFieldReason('duplicate-field-key').includes('重复'), true);
  assert.equal(wm.planFieldEdit({ block: null, fieldKey: 'x', value: 'y', files }).ok, false);
});

test('workspace-model：planBindEdit 更新 site.json 白名单字段并保留未知键；非法 key 拒绝', () => {
  const { files } = indexFixture();
  const before = JSON.parse(files['src/data/site.json'].content);
  const plan = wm.planBindEdit({ key: 'title', value: '新的站点标题', files });
  assert.equal(plan.ok, true);
  assert.equal(plan.rel, 'src/data/site.json');
  const data = JSON.parse(plan.content);
  assert.equal(data.title, '新的站点标题');
  assert.equal(data.author, before.author);
  assert.deepEqual(data.nav, before.nav);
  assert.deepEqual(data.about, before.about);
  assert.equal(data.url, before.url, '部署相关字段不变');
  assert.equal(plan.siteData.title, '新的站点标题');
  // footer / author 等白名单字段
  assert.equal(wm.planBindEdit({ key: 'footer', value: '新页脚', files }).ok, true);
  assert.equal(wm.planBindEdit({ key: 'github', value: 'https://github.com/example', files }).ok, true);
  // 非白名单字段（url / 未知）拒绝
  for (const key of ['url', 'about', 'nav', 'unknown', '']) {
    const bad = wm.planBindEdit({ key, value: 'x', files });
    assert.equal(bad.ok, false, `非白名单 key 应拒绝：${key}`);
  }
  // site.json 非法 JSON / 缺失
  const badFiles = { ...files, 'src/data/site.json': { ...files['src/data/site.json'], content: '{bad json' } };
  assert.equal(wm.planBindEdit({ key: 'title', value: 'x', files: badFiles }).ok, false);
  const noBrand = { 'src/pages/index.astro': files['src/pages/index.astro'] };
  assert.equal(wm.planBindEdit({ key: 'title', value: 'x', files: noBrand }).ok, false);
});

test('workspace-model：planImageEdit（src/alt 替换、站点内路径校验、多图定位、表达式图片拒绝）', () => {
  const page = { id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro', blockEditing: true };
  const src = `<Base>
  <section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <img class="cover" data-sf-image src="/img/a.png" alt="图 A" width="80">
    <img data-sf-image src="/img/b.png" alt="图 B">
    <img data-sf-image src={withBase('/img/c.png')} alt="图 C">
  </section>
</Base>`;
  const files = wm.filesFromOpenResponse(makeOpenResponse(page, { 'src/pages/index.astro': src }));
  const collect = () => wm.collectWorkspaceBlocks({ page, files }).blocks[0];
  let block = collect();
  assert.equal(block.images.length, 3);
  assert.equal(block.images[0].editable, true);
  assert.equal(block.images[2].editable, false);
  assert.equal(block.images[2].reason, 'src-expression');
  const elements = wm.findBlockImageElements(files['src/pages/index.astro'].content, 'home-hero');
  assert.equal(elements.length, 3);
  assert.equal(elements[0].start, src.indexOf('<img class="cover"'));

  const plan = wm.planImageEdit({ block, index: 0, src: '/img/new.png', alt: '新 "图" & 说明', files });
  assert.equal(plan.ok, true);
  assert.ok(plan.content.includes('<img class="cover" data-sf-image src="/img/new.png" alt="新 &quot;图&quot; &amp; 说明" width="80">'));
  files['src/pages/index.astro'].content = plan.content;
  block = collect();
  assert.equal(block.images[0].src, '/img/new.png');
  // contract 解析返回属性的源码原文（HTML 转义形式）
  assert.equal(block.images[0].alt, '新 &quot;图&quot; &amp; 说明');
  assert.equal(block.images[1].src, '/img/b.png', '第二张图片不受影响');
  // 只改 alt / 第二张图
  const plan2 = wm.planImageEdit({ block, index: 1, alt: '只改 alt', files });
  assert.equal(plan2.ok, true);
  assert.ok(plan2.content.includes('src="/img/b.png" alt="只改 alt">'));
  // 非法 src
  for (const bad of ['https://evil.test/a.png', '//cdn.test/a.png', '/img\\a.png', 'img/a.png', '', '/img/{x}.png', 'javascript:alert(1)']) {
    const res = wm.planImageEdit({ block, index: 0, src: bad, files });
    assert.equal(res.ok, false, `非法图片地址应拒绝：${bad}`);
  }
  // 表达式图片不可编辑
  const exprRes = wm.planImageEdit({ block, index: 2, src: '/img/x.png', files });
  assert.equal(exprRes.ok, false);
  assert.match(exprRes.reason, /表达式/);
  // 越界索引 / 无图片
  assert.equal(wm.planImageEdit({ block, index: 9, src: '/img/x.png', files }).ok, false);
  assert.equal(wm.planImageEdit({ block: null, index: 0, src: '/img/x.png', files }).ok, false);
});

test('workspace-model：planTokenEdit / planBlockStyleEdit 通过文件表写入并拒绝非法值', () => {
  const { files } = indexFixture();
  const tokenPlan = wm.planTokenEdit({ mode: 'light', name: '--accent', value: '#13579b', files });
  assert.equal(tokenPlan.ok, true);
  assert.equal(tokenPlan.rel, 'src/styles/global.css');
  assert.ok(tokenPlan.content.includes('--accent: #13579b;'));
  const tokenBad = wm.planTokenEdit({ mode: 'dark', name: '--ink', value: 'url(https://evil.test/x)', files });
  assert.equal(tokenBad.ok, false);
  const stylePlan = wm.planBlockStyleEdit({ blockId: 'home-hero', updates: { 'padding-block': '28px' }, files });
  assert.equal(stylePlan.ok, true);
  assert.equal(stylePlan.rel, 'src/styles/sf-custom.css');
  assert.ok(stylePlan.content.includes('[data-sf-block="home-hero"] { padding-block: 28px; }'));
  const styleBad = wm.planBlockStyleEdit({ blockId: 'home-hero', updates: { 'padding-block': '28px !important' }, files });
  assert.equal(styleBad.ok, false);
  // 缺少对应文件
  assert.equal(wm.planTokenEdit({ mode: 'light', name: '--bg', value: '#fff', files: {} }).ok, false);
  assert.equal(wm.planBlockStyleEdit({ blockId: 'home-hero', updates: { color: 'red' }, files: {} }).ok, false);
});

test('workspace-model：validateWorkspace 覆盖契约/重复 ID/frontmatter/CSS/托管段/品牌 JSON 等保存前校验', () => {
  const base = indexFixture();
  assert.deepEqual(wm.validateWorkspace({ files: base.files, page: base.page }), { ok: true, errors: [], warnings: [], dirtyRels: [] });

  const edit = (mutator) => {
    const copy = {};
    for (const [rel, file] of Object.entries(base.files)) copy[rel] = { ...file };
    mutator(copy);
    return wm.validateWorkspace({ files: copy, page: base.page });
  };
  // 非法区块 ID
  const badId = edit((f) => { f['src/pages/index.astro'].content = f['src/pages/index.astro'].content.replace('data-sf-block="home-hero"', 'data-sf-block="Bad_ID"'); });
  assert.equal(badId.ok, false);
  assert.ok(badId.errors.some((e) => e.code === 'BLOCK_ID_INVALID' && e.rel === 'src/pages/index.astro'));
  assert.deepEqual(badId.dirtyRels, ['src/pages/index.astro']);
  // 跨文件重复 ID
  const dupId = edit((f) => { f['src/pages/index.astro'].content = f['src/pages/index.astro'].content.replace('data-sf-block="home-hero"', 'data-sf-block="layout-main"'); });
  assert.equal(dupId.ok, false);
  assert.ok(dupId.errors.some((e) => e.code === 'BLOCK_ID_DUPLICATE' && e.blockId === 'layout-main'));
  // frontmatter 被修改
  const fm = edit((f) => { f['src/pages/index.astro'].content = f['src/pages/index.astro'].content.replace("import site from '../data/site.json';", "import site from '../data/other.json';"); });
  assert.equal(fm.ok, false);
  assert.ok(fm.errors.some((e) => e.code === 'FRONTMATTER_LOCKED' && e.rel === 'src/pages/index.astro'));
  // frontmatter 缺失结束标记（解析失败）
  const fmBroken = edit((f) => { f['src/layouts/Base.astro'].content = f['src/layouts/Base.astro'].content.replace(/\n---\n\n<!-- sf-contract:1 -->/, '\n\n<!-- sf-contract:1 -->'); });
  assert.equal(fmBroken.ok, false);
  assert.ok(fmBroken.errors.some((e) => e.rel === 'src/layouts/Base.astro'));
  // CSS 括号不配对
  const cssBad = edit((f) => { f['src/styles/global.css'].content += '\n.broken { color: red;\n'; });
  assert.equal(cssBad.ok, false);
  assert.ok(cssBad.errors.some((e) => e.code === 'CSS_INVALID' && e.rel === 'src/styles/global.css'));
  // 托管段损坏
  const managedBroken = edit((f) => { f['src/styles/sf-custom.css'].content = f['src/styles/sf-custom.css'].content.replace('/* sf:blocks:end */', ''); });
  assert.equal(managedBroken.ok, false);
  assert.ok(managedBroken.errors.some((e) => e.code === 'MANAGED_CSS_BROKEN'));
  // sf:blocks 内容非法
  const blocksBad = edit((f) => { f['src/styles/sf-custom.css'].content = f['src/styles/sf-custom.css'].content.replace(/\n\/\* sf:blocks:end \*\//, '\nbody { color: red; }\n/* sf:blocks:end */'); });
  assert.equal(blocksBad.ok, false);
  assert.ok(blocksBad.errors.some((e) => e.code === 'MANAGED_CSS_INVALID'));
  // 品牌 JSON 非法 / 新增未知键 / 删除键 / 非数组 nav
  for (const [label, content] of [
    ['bad json', '{not json'],
    ['array', '[]'],
    ['unknown key', JSON.stringify({ ...JSON.parse(base.files['src/data/site.json'].content), extra: 1 })],
    ['bad nav', JSON.stringify({ ...JSON.parse(base.files['src/data/site.json'].content), nav: 'oops' })],
  ]) {
    const res = edit((f) => { f['src/data/site.json'].content = content; });
    assert.equal(res.ok, false, `品牌文件校验应失败：${label}`);
    assert.ok(res.errors.some((e) => e.code === 'INVALID_BRAND'));
  }
  // 只读文件不参与校验（跳过 brand readOnly）
  const readOnlyBrand = edit((f) => { f['src/data/site.json'].readOnly = true; f['src/data/site.json'].content = '{broken'; });
  assert.equal(readOnlyBrand.ok, true);
});

test('workspace-model：buildSavePayload / mergeSaveResult（只发变更文件、baseline、幂等 requestId/lockId、更新基线与脏状态）', () => {
  const { files, page } = indexFixture();
  const orig = files['src/pages/index.astro'].content;
  files['src/pages/index.astro'].content = orig.replace('全部文章 →', '全部文章 & 更多 →');
  const dirty = wm.computeDirtyRels(files);
  assert.deepEqual(dirty, ['src/pages/index.astro']);
  const payload = wm.buildSavePayload({ files, dirtyRels: dirty, lockId: 'lock_abc', requestId: 'pe-req-1' });
  assert.equal(payload.lockId, 'lock_abc');
  assert.equal(payload.requestId, 'pe-req-1');
  assert.equal(payload.files.length, 1);
  assert.deepEqual(Object.keys(payload.files[0]).sort(), ['baseline', 'content', 'rel']);
  assert.equal(payload.files[0].rel, 'src/pages/index.astro');
  assert.equal(payload.files[0].content, files['src/pages/index.astro'].content);
  assert.deepEqual(payload.files[0].baseline, files['src/pages/index.astro'].baseline);
  assert.equal(/^[A-Za-z0-9._:-]+$/.test(payload.requestId), true);
  assert.equal(/^[A-Za-z0-9._:-]+$/.test(wm.generateRequestId()), true);
  assert.notEqual(wm.generateRequestId(), wm.generateRequestId());
  // 无修改 → null
  assert.equal(wm.buildSavePayload({ files, dirtyRels: [], lockId: 'l', requestId: 'r' }), null);
  // 新建文件 baseline:null；mode/note
  const newFiles = wm.filesFromOpenResponse({ files: [makeFileEntry('src/pages/new.astro', '<Base></Base>', { baseline: null, exists: false })] });
  const pNew = wm.buildSavePayload({ files: newFiles, dirtyRels: ['src/pages/new.astro'], lockId: 'l', requestId: 'r', mode: 'overwrite', note: 'n'.repeat(600) });
  assert.equal(pNew.files[0].baseline, null);
  assert.equal(pNew.mode, 'overwrite');
  assert.equal(pNew.note.length, 500);
  assert.equal(wm.buildSavePayload({ files, dirtyRels: dirty, lockId: 'l', requestId: 'r' }).mode, undefined);

  // 保存成功返回（含新基线）→ 更新文件表 → 脏状态清除
  const newHash = sha256Hex(files['src/pages/index.astro'].content);
  const newSize = Buffer.byteLength(files['src/pages/index.astro'].content, 'utf8');
  const result = {
    ok: true, unchanged: false, snapshotId: 'snap_1',
    files: [{ rel: 'src/pages/index.astro', exists: true, sha256: newHash, size: newSize, mtimeMs: 2000 }],
    warnings: [],
  };
  const merged = wm.mergeSaveResult(files, result);
  assert.equal(merged['src/pages/index.astro'].baseline.sha256, newHash);
  assert.equal(merged['src/pages/index.astro'].baseline.size, newSize);
  assert.equal(merged['src/pages/index.astro'].mtimeMs, 2000);
  assert.deepEqual(wm.computeDirtyRels(merged), []);
  assert.equal(merged['src/pages/index.astro'].content, files['src/pages/index.astro'].content, '本地内容不被覆盖');
  // unchanged 结果同样更新基线（不产生新快照）
  const unchanged = wm.mergeSaveResult(files, {
    ok: true, unchanged: true, snapshotId: null, warnings: [],
    files: [{ rel: 'src/pages/index.astro', exists: true, sha256: newHash, size: newSize, mtimeMs: 0 }],
  });
  assert.deepEqual(wm.computeDirtyRels(unchanged), []);
  // 删除类基线
  const deleted = wm.mergeSaveResult(files, { ok: true, files: [{ rel: 'src/pages/index.astro', exists: false, sha256: null, size: 0, mtimeMs: 0 }] });
  assert.equal(deleted['src/pages/index.astro'].baseline, null);
  assert.equal(deleted['src/pages/index.astro'].exists, false);
});

test('workspace-model：describeSaveError 错误分支（CONFLICT/SITE_BUSY/LOCK_LOST/FRONTMATTER_LOCKED/BLOCK_ID_DUPLICATE/MANAGED_CSS_BROKEN/403/400/NETWORK）', () => {
  const cases = [
    [{ code: 'CONFLICT', status: 409, message: '文件已被外部修改，请先处理冲突后再保存', details: { conflicts: [{ rel: 'src/pages/index.astro', reason: 'modified' }, { rel: 'src/styles/global.css', reason: 'deleted' }, { rel: 'src/pages/new.astro', reason: 'created' }] } }, true],
    [{ code: 'SITE_BUSY', status: 409, message: '站点正在执行任务' }, false],
    [{ code: 'LOCK_LOST', status: 409, message: '编辑锁已被接管' }, false],
    [{ code: 'FRONTMATTER_LOCKED', status: 409, message: 'frontmatter 不可修改' }, false],
    [{ code: 'BLOCK_ID_DUPLICATE', status: 409, message: '重复 ID' }, false],
    [{ code: 'MANAGED_CSS_BROKEN', status: 409, message: '托管段损坏' }, false],
    [{ code: 'PATH_DENIED', status: 403, message: '路径不允许' }, false],
    [{ code: 'INVALID_FILES', status: 400, message: '文件列表不合法' }, false],
    [{ code: 'NETWORK', status: 0, message: '无法连接' }, false],
    [{ status: 500, message: '内部错误' }, false],
  ];
  for (const [error, expectConflict] of cases) {
    const info = wm.describeSaveError(error);
    assert.equal(info.keepLocal, true, `${error.code || error.status} 必须保留本地修改`);
    assert.equal(info.conflict, expectConflict, `${error.code} conflict 标记`);
    assert.ok(info.title && info.title.length > 2, '需要可读标题');
    assert.ok(info.message && info.message.length > 4, '需要可读说明');
    assert.ok(info.hint && info.hint.length > 2, '需要处理提示');
    assert.equal(typeof info.retryable, 'boolean');
  }
  const conflict = wm.describeSaveError(cases[0][0]);
  assert.equal(conflict.code, 'CONFLICT');
  assert.equal(conflict.status, 409);
  assert.equal(conflict.conflicts.length, 3);
  assert.deepEqual(conflict.conflicts.map((c) => c.reasonLabel), ['文件已被外部修改', '磁盘上的文件已被删除', '磁盘上已存在同名文件']);
  assert.match(conflict.message, /未写入任何文件/);
  assert.match(conflict.message, /本地修改已保留/);
  assert.match(conflict.hint, /刷新|重新加载/);
  assert.match(wm.describeSaveError(cases[1][0]).title, /SITE_BUSY/);
  assert.match(wm.describeSaveError(cases[2][0]).title, /LOCK_LOST/);
  assert.match(wm.describeSaveError(cases[3][0]).title, /FRONTMATTER_LOCKED/);
  assert.match(wm.describeSaveError(cases[4][0]).title, /BLOCK_ID_DUPLICATE/);
  assert.match(wm.describeSaveError(cases[5][0]).title, /MANAGED_CSS_BROKEN/);
  assert.match(wm.describeSaveError(cases[6][0]).title, /403/);
  assert.match(wm.describeSaveError(cases[7][0]).title, /400/);
  assert.match(wm.describeSaveError(cases[8][0]).title, /无法连接/);
  assert.equal(wm.describeSaveError(null).keepLocal, true);
  assert.equal(wm.describeSaveError({ code: 'CONFLICT', details: null }).conflict, true);
  assert.deepEqual(wm.describeSaveError({ code: 'CONFLICT' }).conflicts, []);
});

/* ================================================================== */
/* F. 写锁客户端状态机                                                 */
/* ================================================================== */

function makeFakeLockApi(handler) {
  const calls = [];
  return {
    calls,
    api: {
      lock: async (siteId, body) => {
        calls.push({ siteId, body: { ...body } });
        return handler(body, calls.length);
      },
    },
  };
}

function makeFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    setIntervalFn(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearIntervalFn(id) {
      timers.delete(id);
    },
    tickAll() {
      for (const timer of [...timers.values()]) timer.fn();
    },
  };
}

test('workspace-model：createLockClient 获取写锁 + 10s 心跳 + 心跳失效/被接管 + 释放', async () => {
  const states = [];
  const timers = makeFakeTimers();
  let heartbeatResponse = { granted: true, lockId: 'lock_1', expiresAt: '2026-12-16T00:00:40.000Z', heartbeatIntervalMs: 10000 };
  const { api, calls } = makeFakeLockApi((body) => {
    if (body.op === 'acquire') return { granted: true, role: 'write', lockId: 'lock_1', holder: { clientId: 'c1' }, expiresAt: '2026-12-16T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
    if (body.op === 'heartbeat') return heartbeatResponse;
    if (body.op === 'release') return { released: true, role: 'read' };
    return {};
  });
  const client = wm.createLockClient({
    api, siteId: 'site_1', clientId: 'c1', tabId: 't1', holderLabel: '页面编辑器 · 首页',
    setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn,
    onState: (s) => states.push({ ...s }),
  });
  assert.equal(client.getState().status, 'idle');
  const acquired = await client.acquire();
  assert.equal(acquired.status, 'held');
  assert.equal(acquired.lockId, 'lock_1');
  assert.equal(acquired.role, 'write');
  assert.equal(acquired.expiresAt, '2026-12-16T00:00:30.000Z');
  assert.equal(client.isHeld(), true);
  assert.equal(calls[0].siteId, 'site_1');
  assert.deepEqual(calls[0].body, { op: 'acquire', clientId: 'c1', tabId: 't1', holderLabel: '页面编辑器 · 首页' });
  assert.ok(states.some((s) => s.status === 'acquiring'));
  assert.equal(states[states.length - 1].status, 'held');
  // 定时器：默认按服务端 heartbeatIntervalMs（10s）创建
  assert.equal(timers.timers.size, 1);
  assert.equal([...timers.timers.values()][0].ms, 10000);
  // 触发一次心跳 → granted true 更新 expiresAt
  timers.tickAll();
  await new Promise((r) => setTimeout(r, 0));
  const hb = calls.filter((c) => c.body.op === 'heartbeat');
  assert.equal(hb.length, 1);
  assert.deepEqual(hb[0].body, { op: 'heartbeat', clientId: 'c1', tabId: 't1', lockId: 'lock_1' });
  assert.equal(client.getState().expiresAt, '2026-12-16T00:00:40.000Z');
  assert.equal(client.getState().status, 'held');
  // 下一次心跳：被接管 → 转 lost、清 lockId、停止定时器
  heartbeatResponse = { granted: false, role: 'read', reason: 'taken_over', holder: { clientId: 'c2', tabId: 't2' }, code: 'LOCK_LOST', expiresAt: '2026-12-16T00:00:50.000Z' };
  timers.tickAll();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(client.getState().status, 'lost');
  assert.equal(client.getState().lockId, '');
  assert.equal(client.getState().reason, 'taken_over');
  assert.equal(states[states.length - 1].status, 'lost');
  assert.equal(timers.timers.size, 0, '丢失后停止心跳定时器');
  timers.tickAll();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.filter((c) => c.body.op === 'heartbeat').length, 2, '丢失后不再发送心跳');
  client.destroy();
});

test('workspace-model：createLockClient 只读/错误/心跳网络失败阈值/释放/失效/自定义心跳间隔', async () => {
  const timers = makeFakeTimers();
  // 1) 锁被占用 → readonly（带 holder / reason），无定时器
  const denied = makeFakeLockApi(() => ({ granted: false, role: 'read', holder: { clientId: 'c2', tabId: 't2', holderLabel: '其他窗口' }, expiresAt: '2026-12-16T00:01:00.000Z', reason: 'LOCK_HELD' }));
  const c1 = wm.createLockClient({ api: denied.api, siteId: 's1', clientId: 'c1', tabId: 't1', setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn });
  const st1 = await c1.acquire();
  assert.equal(st1.status, 'readonly');
  assert.equal(st1.lockId, '');
  assert.equal(st1.reason, 'LOCK_HELD');
  assert.equal(st1.holder.holderLabel, '其他窗口');
  assert.equal(timers.timers.size, 0);
  assert.equal(c1.isHeld(), false);
  // 只读时心跳不发请求
  await c1.heartbeat();
  assert.equal(denied.calls.filter((c) => c.body.op === 'heartbeat').length, 0);
  c1.destroy();

  // 2) acquire 失败（网络/会话）→ error
  const throwing = makeFakeLockApi(() => { const e = new Error('无法连接'); e.code = 'NETWORK'; throw e; });
  const c2 = wm.createLockClient({ api: throwing.api, siteId: 's1', clientId: 'c1', tabId: 't1', setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn });
  const st2 = await c2.acquire();
  assert.equal(st2.status, 'error');
  assert.equal(st2.reason, 'NETWORK');
  assert.equal(st2.error, '无法连接');
  assert.equal(c2.isHeld(), false);
  c2.destroy();

  // 3) 心跳网络失败：前两次保留 held 并计数，第 3 次转 lost；释放清理
  const timers3 = makeFakeTimers();
  let mode = 'ok';
  const api3 = makeFakeLockApi((body) => {
    if (body.op === 'acquire') return { granted: true, lockId: 'lock_3', expiresAt: 'e1', heartbeatIntervalMs: 5000 };
    if (body.op === 'heartbeat') {
      if (mode === 'fail') { const e = new Error('网络断开'); e.code = 'NETWORK'; throw e; }
      if (mode === 'locklost') { const e = new Error('锁丢失'); e.code = 'LOCK_LOST'; throw e; }
      return { granted: true, lockId: 'lock_3', expiresAt: 'e2' };
    }
    if (body.op === 'release') return { released: true };
    return {};
  });
  const states3 = [];
  const c3 = wm.createLockClient({ api: api3.api, siteId: 's1', clientId: 'c1', tabId: 't1', setIntervalFn: timers3.setIntervalFn, clearIntervalFn: timers3.clearIntervalFn, onState: (s) => states3.push({ ...s }) });
  await c3.acquire();
  assert.equal([...timers3.timers.values()][0].ms, 5000, '使用服务端返回的 heartbeatIntervalMs');
  mode = 'fail';
  await c3.heartbeat();
  assert.equal(c3.getState().status, 'held');
  assert.equal(c3.getState().heartbeatFailures, 1);
  assert.equal(c3.getState().error, '网络断开');
  await c3.heartbeat();
  assert.equal(c3.getState().status, 'held');
  assert.equal(c3.getState().heartbeatFailures, 2);
  await c3.heartbeat();
  assert.equal(c3.getState().status, 'lost');
  assert.equal(c3.getState().reason, 'HEARTBEAT_FAILED');
  assert.equal(timers3.timers.size, 0);
  // 重新 acquire 后 LOCK_LOST 错误立即失效
  mode = 'ok';
  const re = await c3.acquire();
  assert.equal(re.status, 'held');
  mode = 'locklost';
  await c3.heartbeat();
  assert.equal(c3.getState().status, 'lost');
  assert.equal(c3.getState().reason, 'LOCK_LOST');
  // 释放：调用 release 并清空 lockId/停止定时器
  mode = 'ok';
  await c3.acquire();
  assert.equal(c3.isHeld(), true);
  const released = await c3.release();
  assert.equal(released.status, 'released');
  assert.equal(released.lockId, '');
  assert.equal(timers3.timers.size, 0);
  const releaseCall = api3.calls.find((c) => c.body.op === 'release');
  assert.ok(releaseCall);
  assert.equal(releaseCall.body.lockId, 'lock_3');
  assert.equal(releaseCall.body.clientId, 'c1');
  // 无锁时释放不发请求
  const before = api3.calls.length;
  await c3.release();
  assert.equal(api3.calls.length, before);
  // invalidate：保存返回 LOCK_LOST 时立即停止心跳并标记 lost
  await c3.acquire();
  const invalid = c3.invalidate('LOCK_LOST', '保存被拒');
  assert.equal(invalid.status, 'lost');
  assert.equal(invalid.lockId, '');
  assert.equal(timers3.timers.size, 0);
  // destroy 停止定时器；销毁后 acquire 直接返回
  await c3.acquire();
  c3.destroy();
  assert.equal(timers3.timers.size, 0);
  assert.equal(c3.isDisposed(), true);
  const afterDestroy = await c3.acquire();
  assert.equal(afterDestroy.status, 'held');
});

/* ================================================================== */
/* G. api.js：错误 details、素材接口与 Phase 边界                       */
/* ================================================================== */

function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : '') },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('page-editor/api.js：PageEditorApiError 保留服务端 details（CONFLICT 冲突清单）与素材接口封装', async () => {
  const calls = [];
  const api = apiMod.createPageEditorApi({
    token: 'tok',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/save')) {
        return jsonResponse({
          error: '文件已被外部修改，请先处理冲突后再保存',
          code: 'CONFLICT',
          conflicts: [{ rel: 'src/pages/index.astro', reason: 'modified', baselineSha: 'a'.repeat(64), disk: { exists: true, sha256: 'b'.repeat(64), size: 10, mtimeMs: 5 } }],
          diskTime: '2026-12-16T00:00:00.000Z',
        }, { status: 409 });
      }
      if (url === '/api/media') return jsonResponse({ ok: true, dir: 'public/img', items: [{ name: 'a.png', url: '/img/a.png', isImage: true }] });
      return jsonResponse({ ok: true, item: { name: 'b.png', url: '/img/b.png' } });
    },
  });
  await assert.rejects(
    () => api.save('site_1', { requestId: 'r', lockId: 'l', files: [] }),
    (error) => {
      assert.equal(error instanceof apiMod.PageEditorApiError, true);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'CONFLICT');
      assert.ok(error.details && Array.isArray(error.details.conflicts));
      assert.equal(error.details.conflicts[0].rel, 'src/pages/index.astro');
      assert.equal(error.details.conflicts[0].reason, 'modified');
      assert.equal(error.details.diskTime, '2026-12-16T00:00:00.000Z');
      const mapped = wm.describeSaveError(error);
      assert.equal(mapped.conflict, true);
      assert.equal(mapped.conflicts[0].reasonLabel, '文件已被外部修改');
      return true;
    },
  );
  // 素材列表 / 上传（沿用既有接口与素材目录）
  const media = await api.listMedia();
  assert.equal(media.items[0].url, '/img/a.png');
  assert.equal(calls[1].url, '/api/media');
  assert.equal(calls[1].init.method, 'GET');
  assert.equal(calls[1].init.headers['Content-Type'], undefined);
  const uploaded = await api.uploadMedia('site_1', { name: 'b.png', dataUrl: 'data:image/png;base64,AAAA' });
  assert.equal(uploaded.item.url, '/img/b.png');
  assert.equal(calls[2].url, '/api/media/upload');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[2].init.headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(calls[2].init.body).siteId, 'site_1');
  // 所有请求不触碰 Phase 3/4/5
  for (const call of calls) {
    assert.equal(/\/preview-build|\/templates|\/drafts|\/previews/.test(call.url), false);
  }
});

test('workspace 纯模块可被 Node 直接导入（顶层不访问 DOM/window）', async () => {
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(typeof globalThis.window, 'undefined');
  for (const file of ['style-model.js', 'canvas-skeleton.js', 'workspace-model.js']) {
    const mod = await import(`../public/js/page-editor/${file}`);
    assert.ok(mod && typeof mod === 'object');
    const raw = fs.readFileSync(path.join(ROOT, 'public/js/page-editor', file), 'utf8');
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/\s.*$/gm, '');
    assert.equal(/\bdocument\b|\bwindow\b/.test(src), false, `${file} 不应引用 document/window`);
  }
  // workspace.js 顶层无 DOM 访问（挂载时才访问；Node 导入安全）
  const wsSrc = fs.readFileSync(path.join(ROOT, 'public/js/page-editor/workspace.js'), 'utf8');
  const beforeMount = wsSrc.slice(0, wsSrc.indexOf('export function mountWorkspace'));
  assert.equal(/\bdocument\b|\bwindow\b/.test(beforeMount.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'workspace.js 顶层不应访问 DOM');
  const ws = await import('../public/js/page-editor/workspace.js');
  assert.equal(typeof ws.mountWorkspace, 'function');
  assert.equal(Array.isArray(ws.VIEWPORTS), true);
  assert.deepEqual(ws.VIEWPORTS.map((v) => v.id), ['desktop', 'tablet', 'phone']);
  // 未进入编辑器前不加载新资源：index.html/app.js 未引用新模块
  const appSrc = readPublic('js/app.js');
  assert.equal(/workspace\.js|canvas-skeleton|style-model|workspace-model/.test(appSrc), false, 'app.js 不应静态/直接引用工作区模块');
  assert.equal(/workspace\.js|canvas-skeleton|style-model|workspace-model/.test(readPublic('index.html')), false);
  // editor.js 仅在打开页面时动态 import workspace.js
  const editorSrc = readPublic('js/page-editor/editor.js');
  assert.match(editorSrc, /import\('\.\/workspace\.js'\)/);
  assert.equal(/^import .*workspace\.js/m.test(editorSrc), false, 'editor.js 不应静态导入 workspace.js');
});

test('workspace.js 静态检查：离开保护/保存载荷/快捷键/撤销重做接线存在', () => {
  const src = readPublic('js/page-editor/workspace.js');
  // 保存：显式按钮 + 载荷字段 + 幂等 requestId + lockId + baseline
  assert.match(src, /buildSavePayload\(/);
  assert.match(src, /api\.save\(siteId, payload\)/);
  assert.match(src, /lockClient\.release\(\)/);
  assert.match(src, /lockClient\?\.acquire\(\)/);
  assert.match(src, /createLockClient\(/);
  assert.match(src, /heartbeatMs: 10000/);
  assert.match(src, /createHistory\(/);
  assert.match(src, /setLeaveGuard\(/);
  assert.match(src, /clearLeaveGuard\(/);
  assert.match(src, /beforeunload/);
  assert.match(src, /key === 's'/);
  assert.match(src, /key === 'z'/);
  assert.match(src, /history\.undo\(\)/);
  assert.match(src, /history\.redo\(\)/);
  assert.match(src, /history\.markSaved\(\)/);
  // 不调用草稿/PWA 接口，不注册 SW/manifest；预览与模板只经编辑器自封装 api 方法（不调用全局 watchJob / SiteForge 构建部署接口）
  assert.equal(/serviceWorker|manifest\.webmanifest|\/api\/build|\/api\/deploy|watchJob|['"`]\/templates/.test(src), false);
  assert.match(src, /startPreviewBuild/);
  assert.match(src, /api\.previewBuild\(/);
  assert.match(src, /api\.listTemplates\(siteId\)/);
  assert.match(src, /api\.planTemplate\(/);
  assert.match(src, /api\.applyTemplate\(/);
  assert.match(src, /api\.importTemplate\(/);
});

/* ================================================================== */
/* H. 保存后回读同步（服务端规范化）纯逻辑                             */
/* ================================================================== */

test('workspace：findRelsNeedingReadback / applyReadbackSync（规范化回读、BOM 哈希、保存期间新编辑不覆盖）', () => {
  const rel = 'src/styles/sf-custom.css';
  const manual = `/* manual */\n${beManaged.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 24px; }\n${beManaged.SF_BLOCKS_END}\n${beManaged.SF_THEME_START}\n${beManaged.SF_THEME_END}\n`;
  const normalized = beManaged.ensureManagedCss(manual);
  assert.notEqual(normalized, manual);
  const manualSha = sha256Hex(manual);
  const normSha = sha256Hex(normalized);
  const files = {
    [rel]: { rel, kind: 'css', bom: false, content: manual, baseline: { sha256: manualSha, size: Buffer.byteLength(manual) } },
  };
  const payload = { requestId: 'r1', lockId: 'l1', files: [{ rel, content: manual, baseline: { sha256: manualSha, size: Buffer.byteLength(manual) } }] };
  const result = { ok: true, unchanged: false, snapshotId: 'snap_n', files: [{ rel, exists: true, sha256: normSha, size: Buffer.byteLength(normalized), mtimeMs: 3000 }], warnings: [] };
  assert.deepEqual(wsMod.findRelsNeedingReadback({ files, payload, result }), [rel], '提交哈希≠返回 sha256 时需要回读');

  // 模拟 mergeSaveResult 更新基线（内容仍为本地未规范化文本）后回读
  files[rel] = { ...files[rel], baseline: { sha256: normSha, size: Buffer.byteLength(normalized) }, sha256: normSha, size: Buffer.byteLength(normalized) };
  assert.deepEqual(wm.computeDirtyRels(files), [rel], '仅更新基线未回读时仍被判脏（修复前问题）');
  const readFiles = [{
    rel, kind: 'css', exists: true, content: normalized, sha256: normSha, size: Buffer.byteLength(normalized), mtimeMs: 3000,
    bom: false, eol: '\n', frontmatterSpan: null, baseline: { sha256: normSha, size: Buffer.byteLength(normalized), mtimeMs: 3000 },
  }];
  const sync = wsMod.applyReadbackSync({ files, submittedByRel: new Map([[rel, manual]]), readFiles });
  assert.deepEqual(sync, { synced: [rel], skipped: [] });
  assert.equal(files[rel].content, normalized);
  assert.equal(files[rel].baseline.sha256, normSha);
  assert.deepEqual(wm.computeDirtyRels(files), [], '回读后 dirty 应清空');

  // 提交哈希==返回 sha256（含 BOM 规则）→ 无需回读
  const text = 'body { color: red; }\n';
  const withBom = `\uFEFF${text}`;
  const bomFile = { rel: 'a.css', kind: 'css', bom: true, content: text, baseline: { sha256: sha256Hex(withBom), size: Buffer.byteLength(withBom) } };
  const bomPayload = { files: [{ rel: 'a.css', content: text, baseline: bomFile.baseline }] };
  const bomResult = { files: [{ rel: 'a.css', exists: true, sha256: sha256Hex(withBom), size: Buffer.byteLength(withBom), mtimeMs: 1 }] };
  assert.deepEqual(wsMod.findRelsNeedingReadback({ files: { 'a.css': bomFile }, payload: bomPayload, result: bomResult }), []);
  // 返回 sha256 与含 BOM 提交哈希不一致 → 需要回读
  const bomMismatch = { files: [{ rel: 'a.css', exists: true, sha256: sha256Hex(text), size: Buffer.byteLength(text), mtimeMs: 1 }] };
  assert.deepEqual(wsMod.findRelsNeedingReadback({ files: { 'a.css': bomFile }, payload: bomPayload, result: bomMismatch }), ['a.css']);
  // 结果缺少该文件 / exists:false → 不回读
  assert.deepEqual(wsMod.findRelsNeedingReadback({ files, payload, result: { files: [] } }), []);
  assert.deepEqual(wsMod.findRelsNeedingReadback({ files, payload, result: { files: [{ rel, exists: false, sha256: null }] } }), []);
  assert.deepEqual(wsMod.findRelsNeedingReadback({}), []);

  // 保存期间本地又改过：回读跳过，不覆盖本地新内容，仍保持脏
  files[rel].content = `${normalized}/* local edit during save */\n`;
  const syncSkipped = wsMod.applyReadbackSync({ files, submittedByRel: new Map([[rel, manual]]), readFiles });
  assert.deepEqual(syncSkipped, { synced: [], skipped: [rel] });
  assert.equal(files[rel].content, `${normalized}/* local edit during save */\n`);
  assert.deepEqual(wm.computeDirtyRels(files), [rel]);
  // 非本次提交的文件也跳过
  const other = { rel: 'src/styles/global.css', kind: 'css', bom: false, content: 'x', baseline: { sha256: sha256Hex('y'), size: 1 } };
  const syncOther = wsMod.applyReadbackSync({
    files: { [other.rel]: other }, submittedByRel: new Map([[rel, manual]]),
    readFiles: [{ rel: other.rel, exists: true, content: 'server', sha256: sha256Hex('server'), size: 6, baseline: { sha256: sha256Hex('server'), size: 6 } }],
  });
  assert.deepEqual(syncOther, { synced: [], skipped: [other.rel] });
  assert.equal(other.content, 'x');
});

/* ================================================================== */
/* I. 工作区 DOM 控制器（轻量 DOM stub 驱动与真实 UI 相同的代码路径）  */
/* ================================================================== */

function flushAsync(rounds = 6) {
  let chain = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) chain = chain.then(() => Promise.resolve());
  return chain.then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function makeFakeWorkspaceDom() {
  const makeEl = () => ({
    innerHTML: '', textContent: '', style: {}, attrs: {}, listeners: {}, children: [],
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains() { return true; },
    closest() { return null; },
  });
  const elements = {};
  for (const sel of ['[data-ws-toolbar]', '[data-ws-banner]', '[data-ws-outline]', '[data-ws-canvasbar]', '[data-ws-side]', '[data-ws-viewport]']) {
    elements[sel] = makeEl();
  }
  const rootEl = makeEl();
  const label = makeEl();
  const created = { style: null };
  const overlay = makeEl();
  overlay.querySelector = (sel) => (sel === '.sf-canvas-overlay-label' ? label : null);
  const canvasDoc = {
    readyState: 'complete',
    defaultView: { scrollX: 0, scrollY: 0, addEventListener() {}, removeEventListener() {}, getComputedStyle() { return { display: 'block' }; } },
    addEventListener() {}, removeEventListener() {},
    getElementById(id) { return id === 'sf-canvas-root' ? rootEl : null; },
    querySelector(sel) {
      if (sel === 'style[data-sf-canvas-style]') return created.style;
      if (sel === '[data-sf-canvas-overlay]') return overlay;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      if (tag === 'style') {
        created.style = { tagName: 'STYLE', attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } };
        return created.style;
      }
      return makeEl();
    },
    head: { appendChild(el) { return el; } },
    body: { appendChild(el) { return el; } },
  };
  const iframe = {
    ...makeEl(),
    contentDocument: canvasDoc,
    src: '/page-editor/canvas.html',
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
  };
  elements['[data-ws-iframe]'] = iframe;
  const textareaStub = { value: '', getAttribute() { return null; }, hasAttribute() { return false; } };
  const gutterStub = { textContent: '' };
  const dynamic = new Map();
  const root = {
    innerHTML: '',
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    querySelector(sel) {
      if (elements[sel]) return elements[sel];
      if (sel === '[data-ws-source]') return textareaStub;
      if (sel === '[data-ws-gutter]') return gutterStub;
      if (!dynamic.has(sel)) dynamic.set(sel, makeEl());
      return dynamic.get(sel);
    },
    querySelectorAll() { return []; },
    contains() { return true; },
  };
  const doc = {
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return makeEl(); },
  };
  const win = {
    addEventListener() {}, removeEventListener() {},
    confirm() { return true; },
    location: { hash: '' },
    crypto: undefined,
    ResizeObserver: undefined,
    document: doc,
  };
  return { root, doc, win, elements, rootEl, overlay, canvasDoc, created, textareaStub, gutterStub };
}

function createControllerApi(options = {}) {
  const calls = [];
  const api = {
    async lock(siteId, body) {
      calls.push({ type: 'lock', siteId, body: { ...body } });
      if (body.op === 'acquire') {
        return {
          granted: true, role: 'write', lockId: 'lock_test',
          expiresAt: '2099-01-01T00:00:00.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000,
          holder: { clientId: body.clientId, tabId: body.tabId },
        };
      }
      if (body.op === 'heartbeat') {
        return { granted: true, role: 'write', lockId: body.lockId, expiresAt: '2099-01-01T00:00:10.000Z', heartbeatIntervalMs: 10000 };
      }
      if (body.op === 'release') return { released: true, granted: false, role: 'read' };
      return {};
    },
    async listMedia() { return { ok: true, dir: 'public/img', items: [] }; },
    async save(siteId, payload) {
      calls.push({ type: 'save', siteId, payload });
      if (typeof options.saveImpl === 'function') return options.saveImpl(siteId, payload, calls);
      return {
        ok: true, unchanged: false, snapshotId: 'snap_ctrl',
        files: payload.files.map((f) => ({
          rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 2000,
        })),
        warnings: [],
      };
    },
    async readFiles(siteId, rels) {
      calls.push({ type: 'readFiles', siteId, rels: [...(rels || [])] });
      if (typeof options.readFilesImpl === 'function') return options.readFilesImpl(siteId, rels, calls);
      return { ok: true, files: (rels || []).map((rel) => ({ rel, exists: false, content: null, sha256: null, size: 0 })) };
    },
  };
  return { api, calls };
}

function createControllerFixture({ sfCustomContent } = {}) {
  const t = templateFiles();
  const page = { ...INDEX_PAGE };
  const openResponse = makeOpenResponse(page, {
    'src/pages/index.astro': t['src/pages/index.astro'],
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': sfCustomContent ?? t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
  });
  const dom = makeFakeWorkspaceDom();
  const timers = makeFakeTimers();
  return { page, openResponse, dom, timers };
}

async function mountControllerForTest(fixture, api) {
  const { page, openResponse, dom, timers } = fixture;
  const ctrl = wsMod.mountWorkspace({
    root: dom.root, doc: dom.doc, win: dom.win, api, siteId: 'site_t', clientId: 'client_t', tabId: 'tab_t',
    pageEntry: page, openResponse, overview: { task: null }, usedIds: [], onClose() {}, lockTimers: timers,
  });
  await flushAsync();
  return ctrl;
}

function readSourceTextarea(html, rel) {
  const marker = `data-ws-source="${rel}"`;
  const start = String(html).indexOf(marker);
  if (start < 0) return null;
  const openEnd = html.indexOf('>', start);
  const close = html.indexOf('</textarea>', openEnd);
  if (openEnd < 0 || close < 0) return null;
  return unescapeHtmlText(html.slice(openEnd + 1, close));
}

function expectedAstroBody(content) {
  const fm = findFrontmatterSpan(content);
  return fm && fm.raw ? content.slice(fm.raw.length) : content;
}

test('workspace 控制器：源码标签打开时大纲/画布区块操作同步 textarea，随后输入一个字符不回退区块操作', async () => {
  const fixture = createControllerFixture();
  const { api } = createControllerApi();
  const ctrl = await mountControllerForTest(fixture, api);
  try {
    const { state, actions } = ctrl._debug;
    const sideHtml = () => fixture.dom.elements['[data-ws-side]'].innerHTML;
    const rel = 'src/pages/index.astro';
    assert.equal(state.lock.status, 'held');
    assert.equal(state.rightTab, 'props');

    // 切到源码标签并选中页面文件
    actions.setRightTab('source');
    assert.equal(state.rightTab, 'source');
    assert.equal(state.activeFileRel, rel);
    assert.equal(readSourceTextarea(sideHtml(), rel), expectedAstroBody(state.files[rel].content), '初始 textarea 应与文件主体一致');

    // 复制 home-hero → 源码 textarea 立即同步新块（修复前 rightTab==='source' 时不会 renderSide）
    actions.runBlockOp('duplicate', 'home-hero');
    assert.ok(state.files[rel].content.includes('data-sf-block="home-hero-2"'));
    let ta = readSourceTextarea(sideHtml(), rel);
    assert.ok(ta.includes('data-sf-block="home-hero-2"'), '复制后源码面板应包含新块');
    assert.equal(ta, expectedAstroBody(state.files[rel].content));
    assert.equal(state.selectedBlockId, 'home-hero-2');

    // 删除 home-section-head → textarea 同步移除
    actions.runBlockOp('delete', 'home-section-head');
    ta = readSourceTextarea(sideHtml(), rel);
    assert.equal(ta, expectedAstroBody(state.files[rel].content));
    assert.equal(ta.includes('data-sf-field="section-head-more"'), false, '删除后源码面板不应再有被删区块');
    assert.ok(state.files[rel].content.includes('home-hero-2'));

    // 隐藏 home-tag-cloud → textarea 同步 hidden
    actions.runBlockOp('hide', 'home-tag-cloud');
    ta = readSourceTextarea(sideHtml(), rel);
    assert.equal(ta, expectedAstroBody(state.files[rel].content));
    assert.ok(ta.includes('data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required hidden>'));

    // 插入内置静态预设 → textarea 同步 home-text-section
    actions.runInsert('text-section');
    ta = readSourceTextarea(sideHtml(), rel);
    assert.equal(ta, expectedAstroBody(state.files[rel].content));
    assert.ok(ta.includes('data-sf-block="home-text-section"'));

    // 模拟在 textarea 末尾继续输入一个字符：不得用陈旧内容回退前面的区块操作
    const beforeTyping = state.files[rel].content;
    assert.equal(beforeTyping, state.sourcePrefix[rel] + ta);
    fixture.dom.textareaStub.value = `${ta}\n<!-- typed -->`;
    const changed = actions.applySourceInput(rel, fixture.dom.textareaStub.value, 'astro');
    assert.equal(changed, true);
    assert.equal(state.files[rel].content, `${beforeTyping}\n<!-- typed -->`);
    assert.ok(state.files[rel].content.includes('home-hero-2'), '输入后复制块仍在');
    assert.ok(state.files[rel].content.includes('data-sf-block="home-text-section"'), '输入后插入块仍在');
    assert.ok(state.files[rel].content.includes('data-sf-block-type="tag-cloud" data-sf-required hidden>'), '输入后 hidden 仍保留');
    assert.equal(state.files[rel].content.includes('data-sf-field="section-head-more"'), false, '输入后被删区块不得复现');
    assert.deepEqual(ctrl.getState().dirtyRels, [rel]);
    // 源码输入路径不重建 textarea（保持焦点）；随后非源码编辑才重建
    assert.equal(readSourceTextarea(sideHtml(), rel), ta, 'sourceMode 输入不重建 textarea');
    actions.selectBlock('home-hero');
    assert.equal(state.selectedBlockId, 'home-hero');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('workspace 控制器：非规范 sf:blocks 与缺失 sf:base 的 sf-custom.css 保存成功后回读并清空 dirty，源码面板与服务端一致', async () => {
  const manualFull = `/* manual custom */\n${beManaged.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 24px; color: #111111; }\n[data-sf-block="about-card"] { border-radius: 12px; }\n[data-sf-block="home-hero"] { color: #222222; }\n${beManaged.SF_BLOCKS_END}\n${beManaged.SF_THEME_START}\n${beManaged.SF_THEME_END}\n`;
  const manualNoBase = `${beManaged.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 24px; }\n[data-sf-block="about-card"] { border-radius: 12px; }\n${beManaged.SF_BLOCKS_END}\n${beManaged.SF_THEME_START}\n${beManaged.SF_THEME_END}\n`;
  const cases = [
    { name: '非规范多行/未排序/重复 ID 的 sf:blocks', manual: manualFull, submitted: manualFull.replace('[data-sf-block="home-hero"] { color: #222222; }', '[data-sf-block="home-hero"] { color: #333333; }') },
    { name: '缺失 sf:base 托管段', manual: manualNoBase, submitted: manualNoBase.replace('padding-block: 24px;', 'padding-block: 28px;') },
  ];
  for (const item of cases) {
    const rel = 'src/styles/sf-custom.css';
    const fixture = createControllerFixture({ sfCustomContent: item.manual });
    const normalized = beManaged.ensureManagedCss(item.submitted);
    assert.notEqual(normalized, item.submitted, `${item.name}：服务端规范化应改变内容`);
    assert.equal(normalized.includes(beManaged.SF_BASE_RULE), true, '规范化结果应包含 sf:base 强制隐藏规则');
    const normSha = sha256Hex(normalized);
    const normSize = Buffer.byteLength(normalized, 'utf8');
    let savedPayload = null;
    const { api, calls } = createControllerApi({
      saveImpl: async (siteId, payload) => {
        savedPayload = payload;
        return {
          ok: true, unchanged: false, snapshotId: 'snap_norm',
          files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: normSha, size: normSize, mtimeMs: 3000 })),
          warnings: [],
        };
      },
      readFilesImpl: async (siteId, rels) => ({
        ok: true,
        files: rels.map((r) => ({
          rel: r, kind: 'css', exists: true, content: normalized, sha256: normSha, size: normSize, mtimeMs: 3000,
          bom: false, eol: '\n', frontmatterSpan: null, baseline: { sha256: normSha, size: normSize, mtimeMs: 3000 },
        })),
      }),
    });
    const ctrl = await mountControllerForTest(fixture, api);
    try {
      const { state, actions } = ctrl._debug;
      const sideHtml = () => fixture.dom.elements['[data-ws-side]'].innerHTML;
      assert.equal(state.lock.status, 'held');
      actions.setRightTab('source');
      actions.setSourceFile(rel);
      assert.equal(state.activeFileRel, rel);
      const html = sideHtml();
      assert.ok(html.includes('data-ws-normalize-note'), '源码面板应有规范化说明');
      assert.ok(html.includes('sf:blocks 段在保存时会由服务端规范化'), '源码面板应说明 sf:blocks 保存时被服务端规范化');
      // 修改为待提交内容（触发 dirty）
      actions.applySourceInput(rel, item.submitted, 'css');
      assert.deepEqual(ctrl.getState().dirtyRels, [rel]);
      assert.equal(state.validation.ok, true, `${item.name} 应通过前端保存前校验`);
      await actions.save();
      // 保存请求与回读
      assert.equal(savedPayload.files.length, 1);
      assert.equal(savedPayload.files[0].rel, rel);
      assert.equal(savedPayload.files[0].content, item.submitted);
      assert.equal(savedPayload.files[0].baseline.sha256, sha256Hex(item.manual), 'baseline 应为打开时（修改前）的 sha256');
      const readCall = calls.find((c) => c.type === 'readFiles');
      assert.ok(readCall, '提交哈希≠返回 sha256 时应调用 readFiles 回读');
      assert.deepEqual(readCall.rels, [rel]);
      // 回读后用服务端规范化内容与基线更新本地，dirty 清空
      assert.equal(state.files[rel].content, normalized, `${item.name}：本地内容应与服务端规范化一致`);
      assert.equal(state.files[rel].baseline.sha256, normSha);
      assert.equal(state.validation.ok, true);
      assert.deepEqual(ctrl.getState().dirtyRels, [], `${item.name}：保存成功后 dirty 应清空`);
      assert.equal(state.lastSaved.snapshotId, 'snap_norm');
      assert.deepEqual(state.lastSaved.normalizedRels, [rel]);
      assert.deepEqual(state.lastSaved.skippedReadbackRels, []);
      assert.equal(state.lastError, null);
      // 源码面板 textarea 与服务端内容一致
      const ta = readSourceTextarea(sideHtml(), rel);
      assert.equal(ta, normalized, '源码面板 textarea 应显示规范化后的磁盘内容');
      // 再次保存：无脏文件提示，不再调用 save
      const saveCallsBefore = calls.filter((c) => c.type === 'save').length;
      await actions.save();
      assert.equal(calls.filter((c) => c.type === 'save').length, saveCallsBefore, 'dirty 清空后不应再次保存');
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('workspace 控制器：保存期间本地又改过 → 回读不覆盖新内容，保留为脏；保存成功但回读失败给出 warning', async () => {
  const rel = 'src/styles/sf-custom.css';
  const manual = `/* manual */\n${beManaged.SF_BLOCKS_START}\n[data-sf-block="home-hero"] { padding-block: 24px; }\n[data-sf-block="about-card"] { border-radius: 12px; }\n${beManaged.SF_BLOCKS_END}\n${beManaged.SF_THEME_START}\n${beManaged.SF_THEME_END}\n`;
  const fixture = createControllerFixture({ sfCustomContent: manual });
  const submitted = manual.replace('padding-block: 24px;', 'padding-block: 26px;');
  const serverNormalized = beManaged.ensureManagedCss(submitted);
  const normSha = sha256Hex(serverNormalized);
  const normSize = Buffer.byteLength(serverNormalized, 'utf8');
  let releaseSave = null;
  const saveGate = new Promise((resolve) => { releaseSave = resolve; });
  const { api } = createControllerApi({
    saveImpl: async (siteId, payload) => {
      await saveGate;
      return {
        ok: true, unchanged: false, snapshotId: 'snap_race',
        files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: normSha, size: normSize, mtimeMs: 4000 })),
        warnings: [],
      };
    },
    readFilesImpl: async (siteId, rels) => ({
      ok: true,
      files: rels.map((r) => ({
        rel: r, kind: 'css', exists: true, content: serverNormalized, sha256: normSha, size: normSize, mtimeMs: 4000,
        bom: false, eol: '\n', frontmatterSpan: null, baseline: { sha256: normSha, size: normSize, mtimeMs: 4000 },
      })),
    }),
  });
  const ctrl = await mountControllerForTest(fixture, api);
  try {
    const { state, actions } = ctrl._debug;
    actions.setRightTab('source');
    actions.setSourceFile(rel);
    actions.applySourceInput(rel, submitted, 'css');
    assert.deepEqual(ctrl.getState().dirtyRels, [rel]);
    // 开始保存（停在 api.save 的 gate 上）
    const savePromise = actions.save();
    await flushAsync(2);
    assert.equal(state.saving, true);
    // 保存进行中继续本地编辑
    const duringSave = `${submitted}\n/* edited during save */\n`;
    actions.applySourceInput(rel, duringSave, 'css');
    assert.equal(state.files[rel].content, duringSave);
    releaseSave();
    await savePromise;
    // 回读已发生但因本地内容 ≠ 提交内容而跳过覆盖
    assert.equal(state.files[rel].content, duringSave, '保存期间的新编辑不得被回读覆盖');
    assert.deepEqual(state.lastSaved.skippedReadbackRels, [rel]);
    assert.deepEqual(state.lastSaved.normalizedRels, []);
    assert.deepEqual(ctrl.getState().dirtyRels, [rel], '保存期间的新编辑应保持为脏');
    assert.equal(state.saving, false);
    assert.equal(state.lastError, null);
    // 回读失败场景：保留本地内容、save 仍成功但给出 warning
    const fixture2 = createControllerFixture({ sfCustomContent: manual });
    const normalized2 = beManaged.ensureManagedCss(submitted);
    const api2 = createControllerApi({
      saveImpl: async (siteId, payload) => ({
        ok: true, unchanged: false, snapshotId: 'snap_rb_fail',
        files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(normalized2), size: Buffer.byteLength(normalized2, 'utf8'), mtimeMs: 5000 })),
        warnings: [],
      }),
      readFilesImpl: async () => { throw new Error('读取失败（模拟）'); },
    });
    const ctrl2 = await mountControllerForTest(fixture2, api2.api);
    try {
      const actions2 = ctrl2._debug.actions;
      actions2.setRightTab('source');
      actions2.setSourceFile(rel);
      actions2.applySourceInput(rel, submitted, 'css');
      await actions2.save();
      const st2 = ctrl2._debug.state;
      assert.equal(st2.lastError, null);
      assert.equal(st2.lastSaved.snapshotId, 'snap_rb_fail');
      assert.equal(st2.lastSaved.warnings.some((w) => w.code === 'READBACK_FAILED'), true, '回读失败应给出 SAVE warning');
      assert.equal(st2.files[rel].content, submitted, '回读失败不得清空/破坏本地内容');
    } finally {
      ctrl2.destroy();
      await flushAsync(2);
    }
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});
