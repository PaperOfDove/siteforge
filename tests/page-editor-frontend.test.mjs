import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as hash from '../public/js/page-editor/hash.js';
import * as sm from '../public/js/page-editor/source-model.js';
import * as feContract from '../public/js/page-editor/contract.js';
import * as beContract from '../src/page-editor/contract.mjs';
import * as historyMod from '../public/js/page-editor/history.js';
import * as diffMod from '../public/js/page-editor/diff.js';
import * as draftsMod from '../public/js/page-editor/drafts.js';
import * as apiMod from '../public/js/page-editor/api.js';
import * as editorMod from '../public/js/page-editor/editor.js';
import * as bridgeMod from '../public/js/views/page-editor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readPublic(rel) {
  return fs.readFileSync(path.join(ROOT, 'public', rel), 'utf8');
}

function sha256Node(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/* ================================================================== */
/* A. 模块边界、入口懒加载与静态约束                                    */
/* ================================================================== */

test('纯逻辑模块可在无 DOM 的 Node 环境直接导入（import 阶段不访问 DOM）', () => {
  assert.equal(typeof globalThis.document, 'undefined', 'Node 环境不应有 document');
  assert.equal(typeof globalThis.window, 'undefined', 'Node 环境不应有 window');
  for (const [name, mod] of Object.entries({ hash, sm, feContract, historyMod, diffMod, draftsMod, apiMod, editorMod, bridgeMod })) {
    assert.ok(mod && typeof mod === 'object', `${name} 导入失败`);
  }
  assert.equal(typeof sm.parseSource, 'function');
  assert.equal(typeof feContract.parseContractSource, 'function');
  assert.equal(typeof historyMod.createHistory, 'function');
  assert.equal(typeof diffMod.diffLines, 'function');
  assert.equal(typeof draftsMod.createDraftStore, 'function');
  assert.equal(typeof apiMod.createPageEditorApi, 'function');
  assert.equal(typeof editorMod.mount, 'function');
  assert.equal(typeof bridgeMod.mount, 'function');
  // 纯逻辑文件内不出现 document / window 全局引用
  for (const file of ['hash.js', 'source-model.js', 'contract.js', 'history.js', 'diff.js', 'drafts.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'public/js/page-editor', file), 'utf8');
    assert.equal(/\bdocument\b|\bwindow\b/.test(src), false, `${file} 不应引用 document/window`);
  }
  // 桥与编辑器模块同样不静态访问 index.html / manifest / SW
  const bridgeSrc = readPublic('js/views/page-editor.js');
  assert.equal(/\bdocument\b|\bwindow\b/.test(bridgeSrc), false, 'views/page-editor.js 不应直接使用 document/window 全局');
});

test('app.js：侧栏新增「页面编辑器」入口、meta 与懒加载视图（不静态导入编辑器资源）', () => {
  const src = readPublic('js/app.js');
  assert.match(src, /\{ id: 'page-editor', icon: 'layout', label: '页面编辑器' \}/);
  assert.match(src, /'page-editor': \{ kicker: 'PAGE EDITOR', title: '页面编辑器' \}/);
  assert.match(src, /'page-editor': pageEditorView/);
  // 进入路由后才动态导入视图桥，并用 route ticket 检查当前路由
  assert.match(src, /import\('\.\/views\/page-editor\.js'\)/);
  assert.match(src, /if \(getRoute\(\)\.name !== 'page-editor'\) return;/);
  assert.match(src, /pe-view-retry/);
  assert.match(src, /destroy\(\) \{\s*this\.loadTicket \+= 1;/);
  // 不静态导入页面编辑器模块（静态导入图不含 page-editor/*）
  assert.equal(/from '\.\/views\/page-editor\.js'/.test(src), false);
  assert.equal(/from '\.\/page-editor\//.test(src), false);
  assert.equal(/\bimport\s+['"]\.\/views\/page-editor\.js['"]/.test(src), false);
  // 不注册 SW、不注入 manifest、不打开 IndexedDB（未进入编辑器零开销）
  assert.equal(/serviceWorker|manifest\.webmanifest|rel=['"]manifest|indexedDB/.test(src), false);
  // 现有导航项保持
  for (const label of ['工作台', '内容', '素材', '部署', '服务器', '连接与设置']) {
    assert.ok(src.includes(`label: '${label}'`), `缺少既有导航项 ${label}`);
  }
});

test('public/index.html 未改：无静态 manifest / 编辑器资源引用', () => {
  const html = readPublic('index.html');
  assert.equal(/manifest/.test(html), false, 'index.html 不应含 manifest');
  assert.equal(/page-editor/.test(html), false, 'index.html 不应含页面编辑器资源');
  assert.equal(/\bserviceWorker\b/.test(html), false);
  assert.ok(html.includes('<script type="module" src="/js/app.js"></script>'));
  assert.ok(html.includes('<link rel="stylesheet" href="/css/app.css" />'));
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(scripts.length, 2);
  assert.ok(scripts.some((tag) => tag.includes('/js/theme-init.js')));
  assert.ok(scripts.some((tag) => tag.includes('/js/app.js')));
});

test('icons.js 新增 layout 图标且所有导航图标可用', async () => {
  const src = readPublic('js/icons.js');
  assert.match(src, /\n\s*layout: '<rect /);
  const { icon } = await import('../public/js/icons.js');
  for (const name of ['dashboard', 'pen', 'layout', 'image', 'rocket', 'server', 'settings']) {
    const svg = icon(name, 18);
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `${name} 图标不是合法 SVG`);
    assert.ok(svg.includes('width="18"') && svg.includes('aria-hidden="true"'));
    // 每个图标都有实际路径，不是回退的 file 图标
    assert.ok(svg.length > 80, `${name} 图标内容过短`);
  }
  const layout = icon('layout', 18);
  const fallback = icon('__missing_icon__', 18);
  assert.notEqual(layout, fallback);
  assert.ok(layout.includes('<rect') && layout.includes('<path'));
});

test('views/page-editor.js：懒加载桥动态 import editor.js，加载/失败 UI 转义正确，卸载安全', async () => {
  const src = readPublic('js/views/page-editor.js');
  assert.match(src, /import\('\.\.\/page-editor\/editor\.js'\)/);
  assert.equal(/^\s*import\s+.*page-editor\/editor/m.test(src), false, '不应静态 import editor.js');
  assert.match(bridgeMod.renderLoadingShell(), /正在加载页面编辑器/);
  assert.ok(bridgeMod.renderLoadingShell().includes('role="status"'));
  const failed = bridgeMod.renderLoadFailure({ message: '网络 <错误> & "boom"' });
  assert.ok(failed.includes('role="alert"'));
  assert.ok(failed.includes('&lt;错误&gt; &amp; &quot;boom&quot;'));
  assert.ok(failed.includes('data-pe-bridge-retry'));
  assert.equal(failed.includes('<错误>'), false);

  // 无 document 环境：mount 先渲染 loading 壳；动态 import 完成后 editor.mount 安全返回 no-op
  const fakeRoot = {
    innerHTML: '', querySelector: () => null, addEventListener() {}, removeEventListener() {}, contains: () => false,
  };
  const token = bridgeMod.mount(fakeRoot, { site: null }, { name: 'page-editor', params: {} });
  assert.equal(typeof token, 'number');
  assert.match(fakeRoot.innerHTML, /正在加载页面编辑器/);
  await new Promise((resolve) => setTimeout(resolve, 40));
  bridgeMod.unmount();
  bridgeMod.unmount();
});

/* ================================================================== */
/* B. hash.js                                                          */
/* ================================================================== */

test('hash.js：纯 JS SHA-256 与 Node crypto 一致（空串/ASCII/中文/emoji/超长/BOM/字节输入）', () => {
  const samples = [
    '', 'abc', 'hello world', '中文内容：你好，世界', 'emoji 🎉🚀 mixed ascii', 'x'.repeat(55), 'x'.repeat(56),
    'x'.repeat(63), 'x'.repeat(64), 'x'.repeat(65), 'x'.repeat(1000),
    '\ufeff---\r\ntitle: 中文 🎉\r\n---\r\n<div>正文</div>\r\n',
    'The quick brown fox jumps over the lazy dog',
  ];
  for (const sample of samples) {
    assert.equal(hash.sha256Hex(sample), sha256Node(sample), `SHA-256 不一致：${sample.slice(0, 20)}`);
  }
  assert.equal(hash.sha256Hex(Buffer.from('abc', 'utf8')), sha256Node('abc'));
  assert.equal(hash.sha256Hex(new Uint8Array([0x61, 0x62, 0x63])), sha256Node('abc'));
  assert.equal(hash.toUtf8Bytes('中文').length, 6);
  assert.equal(hash.toUtf8Bytes('🎉').length, 4);
  assert.equal(hash.sha256OfBytes('abc'), sha256Node('abc'));
});

/* ================================================================== */
/* C. source-model.js                                                  */
/* ================================================================== */

test('source-model：findFrontmatterSpan 与后端逐字段一致（无/有/BOM/CRLF/未闭合/空白结尾）', () => {
  const samples = [
    '',
    'no frontmatter\n<div></div>',
    '---\ntitle: A\n---\n<div></div>',
    '\ufeff---\r\ntitle: 中文 🎉\r\n---\r\n<div></div>',
    '---\r\n---\r\nbody',
    '---\ntitle: unterminated\n<div>',
    '---   \ntitle: A\n---   \nbody',
    '---\n---\n',
    ' -- not fm\n---\na\n---\n',
    '---\ntitle: "---"\n---\nbody',
  ];
  for (const sample of samples) {
    assert.deepEqual(
      JSON.parse(JSON.stringify(sm.findFrontmatterSpan(sample))),
      JSON.parse(JSON.stringify(beContract.findFrontmatterSpan(sample))),
      `frontmatter 不一致：${JSON.stringify(sample.slice(0, 24))}`,
    );
  }
});

test('source-model：嵌套同标签、属性含 >、表达式含 < > 引号与嵌套大括号、script/style 原始文本', () => {
  const nested = '<div data-sf-block="a"><div>inner</div></div>\n<div data-sf-block="b">b</div>';
  const parsed = sm.parseSource(nested);
  assert.equal(parsed.elements.length, 3);
  const [a, inner, b] = parsed.elements;
  assert.equal(sm.getAttrValue(a, 'data-sf-block'), 'a');
  assert.equal(inner.parent, a);
  assert.equal(a.children.length, 1);
  assert.equal(b.parent, parsed.root);
  assert.equal(nested.slice(a.start, a.end), '<div data-sf-block="a"><div>inner</div></div>');
  assert.equal(nested.slice(inner.start, inner.end), '<div>inner</div>');

  const attrGt = '<div title="a > b" data-note=\'1 > 0\' data-sf-block="x">text</div>';
  const p2 = sm.parseSource(attrGt);
  assert.equal(p2.elements.length, 1);
  assert.equal(sm.getAttrValue(p2.elements[0], 'title'), 'a > b');
  assert.equal(sm.getAttrValue(p2.elements[0], 'data-note'), '1 > 0');
  assert.equal(sm.getAttrValue(p2.elements[0], 'data-sf-block'), 'x');

  const expr = `<Base>
  {items.filter((x) => x.a > 1 && x.b < 2).map((x) => (
    <a title={\`t\${x.id}\`} href={"/p/" + x.id} data-k={x.a > 0 ? '>' : '<'}>{x.name} <span>{"<b>"}</span></a>
  ))}
  <div data-sf-block="after" data-sf-block-type="hero">ok</div>
</Base>`;
  const p3 = sm.parseSource(expr);
  const block = p3.elements.find((el) => sm.getAttrValue(el, 'data-sf-block') === 'after');
  assert.ok(block, '表达式之后的区块应被解析');
  assert.equal(block.inExpression, false);
  assert.equal(block.parent.tag, 'Base');
  assert.equal(p3.root.children.length, 1);
  assert.equal(p3.root.children[0].tag, 'Base');
  const anchor = p3.elements.find((el) => el.tag === 'a');
  assert.ok(anchor);
  assert.equal(anchor.inExpression, true);
  // 表达式属性值保留外层花括号（与后端解析一致）
  assert.equal(sm.getAttrValue(anchor, 'href'), '{"/p/" + x.id}');
  const span = p3.elements.find((el) => el.tag === 'span');
  assert.ok(span);
  assert.equal(span.inExpression, true);

  const raw = `<div data-sf-block="x">
  <script>const s = "<div data-sf-block='fake'>"; if (a < b && b > c) {}</script>
  <style>.a > .b { content: "<div data-sf-block='fake2'>"; }</style>
  <span>after</span>
</div>`;
  const p4 = sm.parseSource(raw);
  const blocks = p4.elements.filter((el) => sm.getAttr(el, 'data-sf-block'));
  assert.equal(blocks.length, 1);
  assert.equal(sm.getAttrValue(blocks[0], 'data-sf-block'), 'x');
  assert.equal(p4.elements.some((el) => ['fake', 'fake2'].includes(sm.getAttrValue(el, 'data-sf-block'))), false);
  const script = p4.elements.find((el) => el.tag === 'script');
  assert.ok(script && script.children.length === 0);
  assert.equal(raw.slice(script.openEnd, script.closeStart), 'const s = "<div data-sf-block=\'fake\'>"; if (a < b && b > c) {}');
  const style = p4.elements.find((el) => el.tag === 'style');
  assert.ok(style && style.children.length === 0);
  assert.ok(p4.elements.some((el) => el.tag === 'span' && el.parent === blocks[0]));
});

test('source-model：frontmatter 与注释内的伪标记不参与解析；中文/emoji 偏移正确', () => {
  const withFm = `---
const fake = "<div data-sf-block='fake'>";
---
<!-- <div data-sf-block="fake2"> -->
<div data-sf-block="real">你好 🎉</div>`;
  const p = sm.parseSource(withFm);
  const blocks = p.elements.filter((el) => sm.getAttr(el, 'data-sf-block'));
  assert.equal(blocks.length, 1);
  assert.equal(sm.getAttrValue(blocks[0], 'data-sf-block'), 'real');
  assert.ok(blocks[0].start > p.frontmatter.end);
  assert.equal(withFm.slice(blocks[0].openEnd, blocks[0].closeStart), '你好 🎉');
  assert.equal(withFm.slice(blocks[0].start, blocks[0].end), '<div data-sf-block="real">你好 🎉</div>');

  // BOM + frontmatter + 补丁保持前缀字节
  const bomText = '\ufeff---\ntitle: 中文\n---\n<div data-sf-block="x">你好 🎉</div>';
  const pb = sm.parseSource(bomText);
  assert.equal(pb.bom, true);
  assert.equal(sm.hasBom(bomText), true);
  const el = pb.elements[0];
  const hidden = sm.setHidden(bomText, { start: el.start }, true);
  assert.ok(hidden.startsWith('\ufeff---\ntitle: 中文\n---\n'));
  assert.ok(hidden.includes('<div data-sf-block="x" hidden>你好 🎉</div>'));
  assert.ok(hidden.endsWith('你好 🎉</div>'));
});

test('source-model：EOL 检测（主流换行/混合/平票取 LF）与 normalizeEol', () => {
  assert.equal(sm.detectEol('a\r\nb\r\n'), '\r\n');
  assert.equal(sm.detectEol('a\nb\n'), '\n');
  assert.equal(sm.detectEol('a\r\nb\nc\n'), '\n');
  assert.equal(sm.detectEol('a\r\nb\r\nc\n'), '\r\n');
  assert.equal(sm.detectEol('a\r\nb\n'), '\n', '平票时取 LF');
  assert.equal(sm.detectEol('no newline'), '\n');
  assert.equal(sm.detectEol('a\rb\rc'), '\n');
  assert.deepEqual(sm.detectEolInfo('a\r\nb'), { eol: '\r\n', crlf: 1, lf: 0, cr: 0, mixed: false });
  const mixed = sm.detectEolInfo('a\r\nb\nc\r');
  assert.equal(mixed.mixed, true);
  assert.equal(mixed.crlf, 1);
  assert.equal(mixed.lf, 1);
  assert.equal(mixed.cr, 1);
  assert.equal(sm.normalizeEol('a\r\nb\nc\rd', '\r\n'), 'a\r\nb\r\nc\r\nd');
  assert.equal(sm.normalizeEol('a\r\nb', '\n'), 'a\nb');
});

test('source-model：容错降级（未闭合 frontmatter/标签不抛异常；未闭合元素标记 unclosed）', () => {
  const m1 = sm.parseSource('---\ntitle: x\n<div>no close');
  assert.equal(m1.frontmatter.unterminated, true);
  assert.deepEqual(m1.errors.map((e) => e.code), ['UNTERMINATED_FRONTMATTER']);
  assert.equal(m1.elements.length, 0);

  const m2 = sm.parseSource('<div class="x"');
  assert.equal(m2.elements.length, 0);
  assert.equal(sm.parseTagAt('<div class="x"', 0, false), null);

  const m3 = sm.parseSource('<div data-sf-block="x"><span>unclosed');
  assert.equal(m3.elements.length, 2);
  assert.equal(m3.elements[0].unclosed, true);
  assert.equal(m3.elements[1].unclosed, true);
  assert.equal(m3.elements[1].closeEnd, m3.text.length);
  assert.equal(m3.elements[1].closeStart, m3.text.length);
  assert.equal(m3.errors.length, 0);

  // 空输入/非字符串不抛异常
  assert.equal(sm.parseSource('').elements.length, 0);
  assert.equal(sm.parseSource(null).elements.length, 0);
  assert.equal(sm.parseSource(undefined).elements.length, 0);
});

test('source-model：applyEdits / replaceRange 校验越界、重叠与同位置重复插入（零写入）', () => {
  assert.equal(sm.applyEdits('abcdef', [{ start: 1, end: 3, text: 'X' }, { start: 4, end: 4, text: 'Y' }]), 'aXdYef');
  assert.equal(sm.applyEdits('abcdef', []), 'abcdef');
  assert.equal(sm.replaceRange('abcdef', 2, 4, 'ZZ'), 'abZZef');
  assert.throws(() => sm.applyEdits('abc', [{ start: -1, end: 1, text: 'x' }]), (e) => e.code === 'INVALID_RANGE');
  assert.throws(() => sm.applyEdits('abc', [{ start: 2, end: 9, text: 'x' }]), (e) => e.code === 'INVALID_RANGE');
  assert.throws(() => sm.applyEdits('abc', [{ start: 3, end: 2, text: 'x' }]), (e) => e.code === 'INVALID_RANGE');
  assert.throws(() => sm.applyEdits('abc', [{ start: 0, end: 2, text: 'x' }, { start: 1, end: 3, text: 'y' }]), (e) => e.code === 'EDIT_OVERLAP');
  assert.throws(() => sm.applyEdits('abc', [{ start: 1, end: 1, text: 'x' }, { start: 1, end: 1, text: 'y' }]), (e) => e.code === 'EDIT_OVERLAP');
  assert.throws(() => sm.replaceRange('abc', 0, 4, 'x'), (e) => e.code === 'INVALID_RANGE');
  assert.throws(() => sm.deleteBlock('abc', { start: 0, end: 9 }), (e) => e.code === 'INVALID_RANGE');
  assert.throws(() => sm.deleteBlock('abc', { start: 1, end: 1 }), (e) => e.code === 'EMPTY_BLOCK_RANGE');
});

test('source-model：replaceFieldText 转义 & < >，保留标签/属性/其余字节', () => {
  const fixture = [
    '---',
    'import site from "../data/site.json";',
    '---',
    '<Base>',
    '  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>',
    '    <h1 data-sf-bind="title">{site.title}</h1>',
    '    <p data-sf-field="hero-note">旧文本 &amp; 内容</p>',
    '  </section>',
    '</Base>',
  ].join('\n');
  const parsed = feContract.parseContractSource('src/pages/index.astro', fixture);
  const field = parsed.fields.find((f) => f.key === 'hero-note');
  assert.ok(field && field.editable === true);
  const next = sm.replaceFieldText(fixture, field, 'Tom & Jerry <3 > 2 "quote"');
  const suffix = fixture.slice(field.end);
  assert.ok(next.startsWith(fixture.slice(0, field.start)));
  assert.ok(next.endsWith(suffix));
  assert.equal(next.slice(field.start, next.length - suffix.length), 'Tom &amp; Jerry &lt;3 &gt; 2 "quote"');
  const reparsed = feContract.parseContractSource('src/pages/index.astro', next);
  assert.equal(reparsed.fields.find((f) => f.key === 'hero-note').text, 'Tom &amp; Jerry &lt;3 &gt; 2 "quote"');

  // 中文/emoji 与 CRLF 文件不引入额外改动
  const crlf = fixture.replaceAll('\n', '\r\n');
  const parsedCrlf = feContract.parseContractSource('src/pages/index.astro', crlf);
  const fieldCrlf = parsedCrlf.fields.find((f) => f.key === 'hero-note');
  const nextCrlf = sm.replaceFieldText(crlf, fieldCrlf, '新文案 🎉');
  assert.ok(nextCrlf.includes('<p data-sf-field="hero-note">新文案 🎉</p>\r\n'));
  assert.equal(nextCrlf.slice(0, fieldCrlf.start), crlf.slice(0, fieldCrlf.start));
  assert.equal(nextCrlf.slice(fieldCrlf.start + '新文案 🎉'.length), crlf.slice(fieldCrlf.end));
  assert.equal(sm.unescapeHtmlText('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &#x4e2d;'), 'a & b <c> "d" \'e\' 中');
});

test('source-model：setAttribute/removeAttribute/setBooleanAttribute 的属性区间保真与转义', () => {
  const src = '<section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>\n  <h2>Hi</h2>\n</section>';
  const target = { start: 0 };
  const renamed = sm.setAttribute(src, target, 'data-sf-block', 'home-hero-2');
  assert.equal(renamed, src.replace('data-sf-block="home-hero"', 'data-sf-block="home-hero-2"'));
  const withNote = sm.setAttribute(src, target, 'data-note', 'a "b" & <c>');
  assert.ok(withNote.includes('data-sf-replaceable data-note="a &quot;b&quot; &amp; &lt;c&gt;">'));
  assert.equal(withNote.replace(' data-note="a &quot;b&quot; &amp; &lt;c&gt;"', ''), src);

  // 单引号保留、无引号改写为双引号、布尔属性补值
  const single = "<a data-sf-field='x' href='/'>";
  assert.equal(sm.setAttribute(single, { start: 0 }, 'href', "/new'path"), "<a data-sf-field='x' href='/new&#39;path'>");
  const unquoted = '<img src=/a.png alt=old>';
  assert.equal(sm.setAttribute(unquoted, { start: 0 }, 'src', '/b.png'), '<img src="/b.png" alt=old>');
  const boolAttr = '<div hidden>';
  assert.equal(sm.setAttribute(boolAttr, { start: 0 }, 'hidden', 'yes'), '<div hidden="yes">');

  // 自闭合标签插入属性
  const selfClosing = '<img data-sf-image src="/a.png" />';
  const withAlt = sm.setAttribute(selfClosing, { start: 0 }, 'alt', '图');
  assert.equal(withAlt, '<img data-sf-image src="/a.png" alt="图" />');

  // 删除属性只吞并它前面的空白；不存在时原样返回
  const withAttrs = '<div class="a" data-x="1" id="b">';
  assert.equal(sm.removeAttribute(withAttrs, { start: 0 }, 'data-x'), '<div class="a" id="b">');
  assert.equal(sm.removeAttribute(withAttrs, { start: 0 }, 'data-missing'), withAttrs);
  assert.equal(sm.removeAttribute(withAttrs, { start: 0 }, 'DATA-X'), '<div class="a" id="b">');

  // hidden 布尔属性的增删与字节级往返
  const withHidden = sm.setBooleanAttribute(src, target, 'hidden', true);
  assert.equal(withHidden, src.replace('data-sf-replaceable>', 'data-sf-replaceable hidden>'));
  assert.equal(sm.setBooleanAttribute(withHidden, { start: 0 }, 'hidden', false), src);
  assert.equal(sm.setBooleanAttribute(withHidden, { start: 0 }, 'hidden', true), withHidden);
  const middleHidden = '<div data-sf-block="x" hidden class="a">x</div>';
  assert.equal(sm.setBooleanAttribute(middleHidden, { start: 0 }, 'hidden', false), '<div data-sf-block="x" class="a">x</div>');
  const collapse = '<div hidden="hidden">x</div>';
  assert.equal(sm.setBooleanAttribute(collapse, { start: 0 }, 'hidden', true), '<div hidden>x</div>');
  // 带尾随空格的关标签不产生双空格
  const spaced = '<div data-sf-block="x" >x</div>';
  assert.equal(sm.setHidden(spaced, { start: 0 }, true), '<div data-sf-block="x" hidden>x</div>');
});

test('source-model：setImageAttributes 同时替换 src/alt 并转义；缺失 alt 自动插入', () => {
  const img = '<img class="about-portrait" data-sf-image src="/author.svg" alt="作者头像" width="72" />';
  const changed = sm.setImageAttributes(img, { start: 0 }, { src: '/img/new.png', alt: '新 "头像" & <图>' });
  assert.equal(changed, '<img class="about-portrait" data-sf-image src="/img/new.png" alt="新 &quot;头像&quot; &amp; &lt;图&gt;" width="72" />');
  const onlyAlt = sm.setImageAttributes(img, { start: 0 }, { alt: '只改 alt' });
  assert.ok(onlyAlt.includes('src="/author.svg" alt="只改 alt" width="72" />'));
  const noAlt = '<img data-sf-image src="/a.png">';
  assert.equal(sm.setImageAttributes(noAlt, { start: 0 }, { src: '/b.png', alt: 'B' }), '<img data-sf-image src="/b.png" alt="B">');
});

test('source-model：deleteBlock 仅删除块自身区间（不吞并空行）；删除后可重新解析其余区块', () => {
  const files = readTemplateIndex();
  const parsed = feContract.parseContractSource('src/pages/index.astro', files);
  const hero = parsed.blocks.find((b) => b.blockId === 'home-hero');
  const out = sm.deleteBlock(files, hero);
  assert.equal(out.slice(0, hero.start), files.slice(0, hero.start));
  assert.equal(out.slice(hero.start), files.slice(hero.end));
  const reparsed = feContract.parseContractSource('src/pages/index.astro', out);
  assert.deepEqual(reparsed.blocks.map((b) => b.blockId), parsed.blocks.filter((b) => b.blockId !== 'home-hero').map((b) => b.blockId));
  assert.deepEqual(reparsed.errors, []);
  // 删除仅移除块自身区间：块后的空行与其余内容保留
  assert.ok(out.includes('  \n\n  {tags.length > 0 && ('));
});

function readTemplateIndex() {
  // 独立构造一份与内置模板一致的首页片段（不依赖模板文件的内部实现细节）
  return `---
import { getCollection } from 'astro:content';
import Base from '../layouts/Base.astro';
import site from '../data/site.json';
import { withBase, formatDate } from '../lib/url';

const posts = [];
const latest = [];
const tags = [];
---

<!-- sf-contract:1 -->
<Base>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <span class="hero-eyebrow"><span data-sf-bind="author">{site.author}</span> · 个人站点</span>
    <h1 data-sf-bind="title">{site.title}</h1>
    <p data-sf-bind="description">{site.description}</p>
  </section>

  {tags.length > 0 && (
    <div class="tag-cloud" data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>
      {tags.map(([tag, count]) => (
        <a class="tag" href="/tags/">{tag}</a>
      ))}
    </div>
  )}

  <div class="section-head" data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable>
    <h2>{pinned.length ? '置顶与最新' : '最新文章'}</h2>
    <a data-sf-field="section-head-more" href={withBase('/posts/')}>全部文章 →</a>
  </div>
</Base>
`;
}

test('source-model：duplicateBlock 复制整段原文、分配新 ID、沿用行分隔风格（LF/CRLF）', () => {
  const src = `<Base>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <h1>Hi</h1>
  </section>
  <div class="section-head" data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable>
    <h2>Latest</h2>
  </div>
</Base>
`;
  const parsed = feContract.parseContractSource('src/pages/index.astro', src);
  const hero = parsed.blocks.find((b) => b.blockId === 'home-hero');
  const rawHero = src.slice(hero.start, hero.end);
  const dup = sm.duplicateBlock(src, hero, { newBlockId: 'home-hero-2' });
  assert.ok(dup.startsWith(src.slice(0, hero.end)), '源块及之前字节应完全不变');
  assert.ok(dup.endsWith(src.slice(hero.end)), '源块之后的字节应完全不变');
  const inserted = dup.slice(hero.end, dup.length - src.slice(hero.end).length);
  assert.equal(inserted, `\n  ${rawHero.replace('data-sf-block="home-hero"', 'data-sf-block="home-hero-2"')}`);
  const reparsed = feContract.parseContractSource('src/pages/index.astro', dup);
  assert.deepEqual(reparsed.blocks.map((b) => b.blockId), ['home-hero', 'home-hero-2', 'home-section-head']);
  assert.deepEqual(reparsed.duplicateIds, []);
  const copy = reparsed.blocks[1];
  assert.equal(dup.slice(copy.start, copy.end), rawHero.replace('data-sf-block="home-hero"', 'data-sf-block="home-hero-2"'));
  // 字段内容随复制保留
  assert.equal(copy.fields.length, 0);

  // 不带新 ID：逐字节复制（产生同 ID 重复，由调用方负责重命名）
  const dupSame = sm.duplicateBlock(src, hero);
  assert.ok(dupSame.includes(rawHero + '\n  ' + rawHero));
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', dupSame).duplicateIds, ['home-hero']);

  // CRLF 文件：分隔符使用 CRLF
  const crlf = src.replaceAll('\n', '\r\n');
  const parsedCrlf = feContract.parseContractSource('src/pages/index.astro', crlf);
  const heroCrlf = parsedCrlf.blocks.find((b) => b.blockId === 'home-hero');
  const dupCrlf = sm.duplicateBlock(crlf, heroCrlf, { newBlockId: 'home-hero-2' });
  assert.ok(dupCrlf.includes('</section>\r\n  <section class="hero" data-sf-block="home-hero-2"'));
  assert.equal(dupCrlf.replaceAll('\r\n', '').includes('\r'), false);
  const reparsedCrlf = feContract.parseContractSource('src/pages/index.astro', dupCrlf);
  assert.deepEqual(reparsedCrlf.blocks.map((b) => b.blockId), ['home-hero', 'home-hero-2', 'home-section-head']);
});

test('source-model：insertBlockAfter 按文件 EOL 规整片段与缩进；replaceBlock 仅替换块区间', () => {
  const src = '<Base>\r\n  <section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>\r\n    <h1>Hi</h1>\r\n  </section>\r\n</Base>\r\n';
  const parsed = feContract.parseContractSource('src/pages/index.astro', src);
  const hero = parsed.blocks[0];
  const fragment = '<section data-sf-block="home-cta" data-sf-block-type="hero" data-sf-replaceable>\n  <p>CTA</p>\n</section>';
  const inserted = sm.insertBlockAfter(src, hero, fragment);
  assert.ok(inserted.startsWith(src.slice(0, hero.end)));
  assert.ok(inserted.endsWith(src.slice(hero.end)));
  assert.ok(inserted.includes('</section>\r\n  <section data-sf-block="home-cta"'));
  assert.equal(inserted.replaceAll('\r\n', '').includes('\n'), false, '插入片段应统一为 CRLF');
  const reparsed = feContract.parseContractSource('src/pages/index.astro', inserted);
  assert.deepEqual(reparsed.blocks.map((b) => b.blockId), ['home-hero', 'home-cta']);
  assert.equal(reparsed.blocks[1].replaceable, true);
  assert.throws(() => sm.insertBlockAfter(src, hero, '   '), (e) => e.code === 'EMPTY_FRAGMENT');

  const replacement = '<section data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>\n  <h1>New</h1>\n</section>';
  const replaced = sm.replaceBlock(src, hero, replacement);
  assert.equal(replaced.slice(0, hero.start), src.slice(0, hero.start));
  assert.equal(replaced.slice(hero.start + 'x'.length - 1).endsWith(src.slice(hero.end)), true);
  assert.ok(replaced.includes('<h1>New</h1>'));
  assert.equal(replaced.replaceAll('\r\n', '').includes('\n'), false);
  const reReparsed = feContract.parseContractSource('src/pages/index.astro', replaced);
  assert.equal(reReparsed.blocks.length, 1);
  assert.equal(reReparsed.blocks[0].blockId, 'home-hero');
});

test('source-model：reorderBlocks 仅置换同组区块原文、间隙与组外字节保持不变', () => {
  const src = `<Base>
  <div data-sf-block="block-a" data-sf-block-type="hero" data-sf-replaceable>A</div>
  <div data-sf-block="block-b" data-sf-block-type="hero" data-sf-replaceable>B-long-text</div>

  <div data-sf-block="block-c" data-sf-block-type="hero" data-sf-replaceable>C</div>
</Base>
`;
  const parsed = feContract.parseContractSource('src/pages/index.astro', src);
  const blocks = parsed.blocks;
  assert.deepEqual(blocks.map((b) => b.blockId), ['block-a', 'block-b', 'block-c']);
  assert.equal(blocks[0].group, blocks[1].group);
  assert.equal(blocks[1].group, blocks[2].group);
  assert.equal(blocks[0].allowedOps.includes('reorder'), true);

  const raw = blocks.map((b) => src.slice(b.start, b.end));
  const out = sm.reorderBlocks(src, blocks, [2, 0, 1]);
  const expected = src.slice(0, blocks[0].start)
    + raw[2] + src.slice(blocks[0].end, blocks[1].start)
    + raw[0] + src.slice(blocks[1].end, blocks[2].start)
    + raw[1] + src.slice(blocks[2].end);
  assert.equal(out, expected);
  assert.equal(out.slice(0, blocks[0].start), src.slice(0, blocks[0].start));
  assert.equal(out.slice(out.length - (src.length - blocks[2].end)), src.slice(blocks[2].end));
  const reparsed = feContract.parseContractSource('src/pages/index.astro', out);
  assert.deepEqual(reparsed.blocks.map((b) => b.blockId), ['block-c', 'block-a', 'block-b']);
  assert.deepEqual(reparsed.errors, []);
  // 恒等排列逐字节还原
  assert.equal(sm.reorderBlocks(src, blocks, [0, 1, 2]), src);
  // 逆向排列
  assert.deepEqual(feContract.parseContractSource('src/pages/index.astro', sm.reorderBlocks(src, blocks, [1, 2, 0])).blocks.map((b) => b.blockId), ['block-b', 'block-c', 'block-a']);

  // 非法参数
  assert.throws(() => sm.reorderBlocks(src, blocks, [0, 0, 1]), (e) => e.code === 'INVALID_REORDER');
  assert.throws(() => sm.reorderBlocks(src, blocks, [0, 1]), (e) => e.code === 'INVALID_REORDER');
  assert.throws(() => sm.reorderBlocks(src, blocks, [0, 1, 2, 3]), (e) => e.code === 'INVALID_REORDER');
  assert.throws(() => sm.reorderBlocks(src, [blocks[0]], [0]), (e) => e.code === 'REORDER_NEEDS_GROUP');
  assert.throws(() => sm.reorderBlocks(src, [blocks[0], { start: blocks[0].start + 1, end: blocks[1].end }], [0, 1]), (e) => e.code === 'EDIT_OVERLAP');
});

/* ================================================================== */
/* D. contract.js                                                      */
/* ================================================================== */

const PARITY_FIXTURE = `---
import site from '../data/site.json';
---

<!-- sf-contract:1 -->
<Base title={pageTitle}>
  <header class="site-header" data-sf-block="layout-site-header" data-sf-block-type="site-header" data-sf-required>
    <nav class="site-nav" data-sf-block="layout-site-nav" data-sf-block-type="site-nav" data-sf-required>
      {nav.map((item) => <a href={item.href}>{item.label}</a>)}
    </nav>
  </header>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <p class="eyebrow"><span data-sf-bind="author">{site.author}</span> · 站点</p>
    <h1 data-sf-bind="title">{site.title}</h1>
    <p data-sf-bind="description">{site.description} extra</p>
    <p data-sf-bind="brand">{site.brand}</p>
    <p data-sf-bind="footer">{site.footer}</p>
    <p data-sf-bind="email">{site.email}</p>
    <p data-sf-bind="github">{site.github}</p>
    <p data-sf-bind="url">{site.url}</p>
    <p data-sf-bind="title">{site.brand}</p>
    <p data-sf-field="note">Plain &amp; simple</p>
    <p data-sf-field="bad-empty"></p>
    <div data-sf-field="bad-child"><span>x</span></div>
    <p data-sf-field="bad-expr">{site.title}</p>
    <p data-sf-field="bad-comment"><!-- c -->x</p>
    <p data-sf-field="bad key!">x</p>
    <p data-sf-field="dup">one</p>
    <p data-sf-field="dup">two</p>
    <img data-sf-image src="/img/a.png" alt="A">
    <img data-sf-image src={withBase('/img/b.png')} alt="B">
    <img data-sf-image src="https://x.test/c.png" alt="C">
    <img data-sf-image src="//cdn.test/d.png" alt="D">
    <img data-sf-image src="/img\\e.png" alt="E">
    <img data-sf-image alt="F">
    <img data-sf-image src="/img/g.png" alt={site.title}>
    <div data-sf-image src="/img/h.png" alt="H"></div>
    <a data-sf-field="link-text" href="/x">Go</a>
  </section>
  <div data-sf-block="home-plain" data-sf-block-type="section-head" data-sf-replaceable>Plain</div>
  {tags.length > 0 && (
    <div class="tag-cloud" data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>
      {tags.map((t) => <a href="/tags/x">{t}</a>)}
    </div>
  )}
  <div data-sf-block="home-post-list" data-sf-block-type="post-list" data-sf-required>
    <article>
      <header data-sf-block="article-head" data-sf-block-type="article-head" data-sf-required>
        <h1 data-sf-field="article-title">T</h1>
      </header>
      <div data-sf-block="article-prose" data-sf-block-type="prose" data-sf-required>
        <Content />
      </div>
      <footer data-sf-block="article-foot" data-sf-block-type="article-foot">
        <a href="/">back</a>
      </footer>
    </article>
  </div>
  <div data-sf-block="Bad_ID" data-sf-block-type="hero">x</div>
  <div data-sf-block="notype">x</div>
  <div data-sf-block="badtype" data-sf-block-type="Bad Type">x</div>
  <div data-sf-block="dup-id" data-sf-block-type="hero">1</div>
  <div data-sf-block="dup-id" data-sf-block-type="hero">2</div>
  <div data-sf-block-type="hero">misplaced</div>
  <div data-sf-required>misplaced req</div>
  <div data-sf-replaceable>misplaced repl</div>
  <div data-sf-block="slot-host" data-sf-block-type="about-card">
    <div data-sf-slot="main">slot</div>
  </div>
  <div data-sf-block="main" data-sf-block-type="main" data-sf-required><slot /></div>
  <div data-sf-block="expr-repl" data-sf-block-type="hero" data-sf-replaceable>{x && (<div data-sf-block="inside-expr" data-sf-block-type="hero" data-sf-replaceable>e</div>)}</div>
  <div data-sf-block="nested-parent" data-sf-block-type="hero" data-sf-replaceable>
    <div data-sf-block="nested-child" data-sf-block-type="hero" data-sf-replaceable>n</div>
  </div>
  <div data-sf-block="adj-1" data-sf-block-type="hero" data-sf-replaceable>1</div>
  <div data-sf-block="adj-2" data-sf-block-type="hero" data-sf-replaceable>2</div>
  text gap breaks adjacency
  <div data-sf-block="adj-3" data-sf-block-type="hero" data-sf-replaceable>3</div>
  <div data-sf-block="adj-4" data-sf-block-type="hero" data-sf-replaceable>4</div>
  <div data-sf-block="adj-5" data-sf-block-type="hero" data-sf-replaceable>5</div>
</Base>
`;

test('contract.js：复杂夹具与后端 parseContractSource 输出逐字段一致（区块矩阵/字段/绑定/图片/错误/警告）', () => {
  const backend = beContract.parseContractSource('src/pages/index.astro', PARITY_FIXTURE);
  const frontend = feContract.parseContractSource('src/pages/index.astro', PARITY_FIXTURE);
  assert.deepEqual(JSON.parse(JSON.stringify(frontend)), JSON.parse(JSON.stringify(backend)));
  assert.equal(frontend.hasMarker, true);
  assert.equal(frontend.contract, 'sf-contract@1');
  assert.equal(frontend.siteImport, true);
  // 抽样确认夹具确实覆盖了各规则分支（避免两边同时漏算）
  const byId = new Map(frontend.blocks.map((b) => [b.blockId, b]));
  assert.equal(byId.get('layout-site-nav').nested, true);
  assert.deepEqual(byId.get('home-post-list').allowedOps, ['select', 'style', 'hide']);
  assert.equal(byId.get('article-head').nested, true);
  assert.equal(byId.get('article-prose').protectedReasons.includes('contains-Content'), true);
  assert.equal(byId.get('main').hideable, false);
  assert.equal(byId.get('expr-repl').nested, true);
  assert.equal(byId.get('expr-repl').replaceable, false, '含嵌套区块的块不可替换');
  assert.equal(byId.get('inside-expr').inExpression, true);
  assert.equal(byId.get('inside-expr').replaceable, false);
  assert.equal(byId.get('nested-child').replaceable, false);
  assert.equal(byId.get('slot-host').replaceable, false);
  assert.equal(byId.get('dup-id').duplicate, true);
  assert.deepEqual(byId.get('dup-id').allowedOps, []);
  assert.deepEqual(frontend.duplicateIds, ['dup-id']);
  assert.equal(byId.get('adj-1').group, byId.get('adj-2').group);
  assert.notEqual(byId.get('adj-2').group, byId.get('adj-3').group);
  assert.equal(byId.get('adj-3').group, byId.get('adj-4').group);
  assert.equal(byId.get('adj-4').group, byId.get('adj-5').group);
  assert.equal(byId.get('adj-1').allowedOps.includes('reorder'), true);
  assert.equal(byId.get('adj-3').allowedOps.includes('reorder'), true);
  assert.equal(byId.get('home-plain').group, byId.get('home-hero').group, '空白间隔的静态可移动块属于同一可调序组');
  assert.ok(frontend.errors.some((e) => e.code === 'BLOCK_ID_INVALID'));
  assert.ok(frontend.errors.some((e) => e.code === 'BLOCK_TYPE_MISSING'));
  assert.ok(frontend.errors.some((e) => e.code === 'BLOCK_TYPE_INVALID'));
  assert.ok(frontend.errors.some((e) => e.code === 'BLOCK_ATTRIBUTE_INVALID'));
  assert.ok(frontend.warnings.some((w) => w.code === 'FIELD_KEY_DUPLICATE'));
});

test('contract.js：字段/绑定/图片边界（与后端一致的可编辑性与原因）', () => {
  const parsed = feContract.parseContractSource('src/pages/index.astro', PARITY_FIXTURE);
  const fields = new Map(parsed.fields.map((f) => [`${f.key}@${f.start}`, f]));
  const byKey = (key) => parsed.fields.filter((f) => f.key === key);
  assert.equal(byKey('note')[0].editable, true);
  assert.equal(byKey('note')[0].reason, '');
  assert.equal(byKey('bad-empty')[0].editable, true, '空字面文本是可编辑字段（可写入新文案）');
  assert.equal(byKey('bad-child')[0].editable, false);
  assert.equal(byKey('bad-child')[0].reason, 'contains-element');
  assert.equal(byKey('bad-expr')[0].editable, false);
  assert.equal(byKey('bad-expr')[0].reason, 'contains-expression');
  assert.equal(byKey('bad-comment')[0].editable, false);
  assert.equal(byKey('bad-comment')[0].reason, 'contains-comment');
  assert.equal(byKey('bad key!')[0].editable, false);
  assert.equal(byKey('bad key!')[0].reason, 'invalid-key');
  for (const dup of byKey('dup')) {
    assert.equal(dup.editable, false);
    assert.equal(dup.reason, 'duplicate-field-key');
  }
  assert.ok(fields.size > 0);

  const binds = parsed.binds;
  const bind = (key) => binds.find((b) => b.key === key && b.exprKey === key) || binds.find((b) => b.key === key);
  assert.equal(bind('author').valid, true);
  assert.equal(bind('title').valid, true);
  assert.equal(bind('brand').valid, true);
  assert.equal(bind('url').valid, false);
  assert.equal(bind('url').reason, 'key-not-allowed');
  const mismatch = binds.find((b) => b.key === 'title' && b.reason === 'key-mismatch');
  assert.ok(mismatch, 'key 与表达式不一致应报 key-mismatch');
  const notExpr = binds.find((b) => b.reason === 'content-not-expression');
  assert.ok(notExpr);
  assert.equal(notExpr.key, 'description');

  const images = parsed.images;
  assert.equal(images.length, 8);
  const imgBySrc = (src) => images.find((i) => i.src === src);
  assert.deepEqual({ ...imgBySrc('/img/a.png'), rel: undefined }, { blockId: 'home-hero', rel: undefined, tag: 'img', src: '/img/a.png', alt: 'A', editable: true, reason: '' });
  assert.equal(imgBySrc("{withBase('/img/b.png')}").editable, false);
  assert.equal(imgBySrc("{withBase('/img/b.png')}").reason, 'src-expression');
  assert.equal(imgBySrc('https://x.test/c.png').reason, 'src-not-local');
  assert.equal(imgBySrc('//cdn.test/d.png').reason, 'src-not-local');
  assert.equal(imgBySrc('/img\\e.png').reason, 'src-not-local');
  assert.equal(images.find((i) => i.reason === 'missing-src').editable, false);
  assert.equal(imgBySrc('/img/g.png').reason, 'alt-expression');
  assert.equal(images.find((i) => i.tag === 'div').reason, 'not-img');
});

test('contract.js：siteImport 检测（正常/别名/其他来源/缺失/非 astro/自定义 brandFile/子目录）与后端一致', () => {
  const cases = [
    ['src/layouts/Base.astro', "---\nimport site from '../data/site.json';\n---\n<div></div>", 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport site from '../data/site.json';\nimport Base from '../layouts/Base.astro';\n---\n", 'src/data/site.json'],
    ['src/pages/posts/index.astro', "---\nimport site from '../../data/site.json';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport site from '../data/site.json';\n---\n", 'src/data/brand.json'],
    ['src/pages/index.astro', "---\nimport site from '../data/brand.json';\n---\n", 'src/data/brand.json'],
    ['src/pages/index.astro', "---\nimport s from '../data/site.json';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport site from '../data/other.json';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport site from 'some-pkg';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport '../data/site.json';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', '<div></div>', 'src/data/site.json'],
    ['src/pages/index.astro', "---\nimport site from '../data/site.json';\n<div>unterminated", 'src/data/site.json'],
    ['index.html', "---\nimport site from './data/site.json';\n---\n", 'src/data/site.json'],
    ['src/pages/index.astro', "---\n  import site from \"../data/site.json\";\n---\n", 'src/data/site.json'],
  ];
  for (const [rel, content, brandFile] of cases) {
    const backend = beContract.analyzeSiteImport(rel, content, brandFile);
    const frontend = feContract.analyzeSiteImport(rel, content, brandFile);
    assert.deepEqual(frontend, backend, `siteImport 不一致：${rel} / ${content.slice(0, 36)}`);
    assert.equal(feContract.detectSiteImport(rel, content, brandFile), backend.siteImport);
  }
  // 关键语义断言
  assert.equal(feContract.analyzeSiteImport(cases[0][0], cases[0][1], 'src/data/site.json').siteImport, true);
  assert.equal(feContract.analyzeSiteImport('src/pages/posts/index.astro', cases[2][1], 'src/data/site.json').siteImport, true);
  assert.equal(feContract.analyzeSiteImport('src/pages/index.astro', cases[5][1], 'src/data/site.json').reason, 'alias');
  assert.equal(feContract.analyzeSiteImport('src/pages/index.astro', cases[6][1], 'src/data/site.json').reason, 'other-source');
  assert.equal(feContract.analyzeSiteImport('src/pages/index.astro', cases[9][1], 'src/data/site.json').reason, 'no-frontmatter');
  assert.equal(feContract.analyzeSiteImport('index.html', cases[11][1], 'src/data/site.json').reason, 'not-astro');
});

test('contract.js：文件标记识别与纯规则函数（受保护/可替换/隐藏/操作矩阵/校验）', () => {
  assert.equal(feContract.hasContractMarker('<!-- sf-contract:1 -->'), true);
  assert.equal(feContract.hasContractMarker('<!--sf-contract:1-->'), true);
  assert.equal(feContract.hasContractMarker('<!--   sf-contract:1   -->'), true);
  assert.equal(feContract.hasContractMarker('<!-- sf-contract:2 -->'), false);
  assert.equal(feContract.hasContractMarker('sf-contract@1'), false);
  assert.equal(feContract.hasContractMarker(''), false);
  assert.equal(feContract.contractOfContent('<!-- sf-contract:1 -->'), 'sf-contract@1');
  assert.equal(feContract.contractOfContent('none'), null);
  assert.equal(feContract.CONTRACT_ID, 'sf-contract@1');
  assert.equal(feContract.FILE_MARKER, '<!-- sf-contract:1 -->');

  assert.deepEqual(feContract.computeProtectedReasons({ requiredDeclared: true }), ['data-sf-required']);
  assert.deepEqual(feContract.computeProtectedReasons({ type: 'prose' }), ['protected-type:prose']);
  assert.deepEqual(feContract.computeProtectedReasons({ type: 'hero', containsContent: true, containsSlot: true }), ['contains-Content', 'contains-slot']);
  assert.deepEqual(feContract.computeProtectedReasons({ type: 'hero' }), []);
  for (const type of ['prose', 'article-head', 'post-list', 'tag-cloud', 'main', 'site-header', 'site-nav', 'site-footer']) {
    assert.equal(feContract.PROTECTED_TYPES.has(type), true);
  }
  for (const type of ['main', 'prose', 'site-header', 'site-footer']) {
    assert.equal(feContract.isBlockHideable(type), false);
    assert.equal(feContract.NON_HIDEABLE_TYPES.has(type), true);
  }
  for (const type of ['hero', 'page-head', 'section-head', 'tag-cloud', 'post-list', 'article-head', 'article-foot', 'about-card']) {
    assert.equal(feContract.isBlockHideable(type), true);
  }
  assert.equal(feContract.isBlockReplaceable({ replaceableDeclared: true }), true);
  assert.equal(feContract.isBlockReplaceable({ replaceableDeclared: true, protected: true }), false);
  assert.equal(feContract.isBlockReplaceable({ replaceableDeclared: true, inExpression: true }), false);
  assert.equal(feContract.isBlockReplaceable({ replaceableDeclared: true, nested: true }), false);
  assert.equal(feContract.isBlockReplaceable({ replaceableDeclared: false }), false);

  assert.deepEqual(feContract.computeAllowedOps({ duplicate: true }), []);
  assert.deepEqual(feContract.computeAllowedOps({ hideable: true }), ['select', 'style', 'hide']);
  assert.deepEqual(feContract.computeAllowedOps({ hideable: false }), ['select', 'style']);
  assert.deepEqual(feContract.computeAllowedOps({ hideable: true, canDeleteBase: true }), ['select', 'style', 'hide', 'duplicate', 'delete']);
  assert.deepEqual(feContract.computeAllowedOps({ hideable: true, canDeleteBase: true, reorderable: true, replaceAllowed: true }), ['select', 'style', 'hide', 'duplicate', 'delete', 'reorder', 'replace']);

  assert.equal(feContract.isBlockIdValid('home-hero'), true);
  assert.equal(feContract.isBlockIdValid('a'), false);
  assert.equal(feContract.isBlockIdValid('Bad_ID'), false);
  assert.equal(feContract.isBlockIdValid('-abc'), false);
  assert.equal(feContract.isBlockIdValid('a'.repeat(49)), false);
  assert.equal(feContract.isBlockTypeValid('hero'), true);
  assert.equal(feContract.isBlockTypeValid('site-header'), true);
  assert.equal(feContract.isBlockTypeValid(''), false);
  assert.equal(feContract.isBlockTypeValid('Bad Type'), false);
});

test('contract.js：区块 ID 分配（前缀合并/占用追加/上限/长度边界）与页面键推断', () => {
  assert.equal(feContract.blockIdBase({ pageKey: 'about', type: 'about-card' }), 'about-card');
  assert.equal(feContract.blockIdBase({ pageKey: 'article', type: 'article-head' }), 'article-head');
  assert.equal(feContract.blockIdBase({ pageKey: 'article', type: 'article-foot' }), 'article-foot');
  assert.equal(feContract.blockIdBase({ pageKey: 'posts', type: 'post-list' }), 'posts-post-list');
  assert.equal(feContract.blockIdBase({ pageKey: 'layout', type: 'site-header' }), 'layout-site-header');
  assert.equal(feContract.blockIdBase({ pageKey: 'tags', type: 'post-list' }), 'tags-post-list');
  assert.equal(feContract.blockIdBase({ pageKey: 'home', type: 'Bad Type' }), null);
  assert.equal(feContract.blockIdBase({ pageKey: '', type: 'hero' }), null);
  assert.equal(feContract.blockIdBase({ pageKey: 'Bad_Key', type: 'hero' }), null);
  assert.equal(feContract.blockIdBase({ pageKey: 'home', type: 't'.repeat(49) }), null);

  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'hero', usedIds: [] }), 'home-hero');
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'hero', usedIds: new Set(['home-hero']) }), 'home-hero-2');
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'hero', usedIds: ['home-hero', 'home-hero-2'] }), 'home-hero-3');
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'hero', usedIds: ['home-hero', 'home-hero-3'] }), 'home-hero-2');
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'hero', usedIds: ['home-hero', 'home-hero-2'], maxSuffix: 2 }), null);
  assert.equal(feContract.allocateBlockId({ pageKey: 'about', type: 'about-card', usedIds: ['about-card'] }), 'about-card-2');
  assert.equal(feContract.allocateCopyBlockId({ pageKey: 'about', type: 'about-card', usedIds: ['about-card'] }), 'about-card-2');
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: 'Bad Type', usedIds: [] }), null);
  // 长度边界：occupied 追加 -10 会超过 48 字符上限 → 返回 null（不产生非法 ID）
  const longType = `t${'x'.repeat(40)}`;
  const base = feContract.blockIdBase({ pageKey: 'home', type: longType });
  assert.equal(base.length, 46);
  const usedLong = new Set([base]);
  for (let n = 2; n <= 9; n += 1) usedLong.add(`${base}-${n}`);
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: longType, usedIds: usedLong }), null);
  assert.equal(feContract.allocateBlockId({ pageKey: 'home', type: longType, usedIds: [base] }), `${base}-2`);
  for (const candidate of [feContract.allocateBlockId({ pageKey: 'home', type: longType, usedIds: usedLong }), `${base}-2`]) {
    if (candidate) assert.equal(candidate.length <= 48, true);
  }

  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/index.astro'), { pageKey: 'home', title: '首页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/posts/index.astro'), { pageKey: 'posts', title: '文章列表页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/posts/[...slug].astro'), { pageKey: 'article', title: '文章详情页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/tags/[...tag].astro'), { pageKey: 'tags', title: '标签页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/about.astro'), { pageKey: 'about', title: '关于页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/404.astro'), { pageKey: 'notfound', title: '404 页' });
  assert.deepEqual(feContract.pageKeyForAstroRel('src/pages/foo/bar.astro'), { pageKey: 'foo-bar', title: 'foo/bar' });
  assert.deepEqual(feContract.pageKeyForHtmlRel('index.html'), { pageKey: 'home', title: '首页' });
  assert.deepEqual(feContract.pageKeyForHtmlRel('about.html'), { pageKey: 'about', title: '关于页' });
  assert.deepEqual(feContract.pageKeyForHtmlRel('404.html'), { pageKey: 'notfound', title: '404 页' });
  assert.deepEqual(feContract.pageKeyForHtmlRel('docs/index.html'), { pageKey: 'docs-index', title: 'docs/index.html' });
});

test('contract.js：validateContract 全站唯一性与错误透传，与后端结果一致', () => {
  const home = `<!-- sf-contract:1 -->\n<div data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>x</div>`;
  const other = `<!-- sf-contract:1 -->\n<div data-sf-block="home-hero" data-sf-block-type="hero">y</div>`;
  const third = `<!-- sf-contract:1 -->\n<div data-sf-block="about-card" data-sf-block-type="about-card" data-sf-replaceable>z</div>`;
  const inputs = [
    { files: [{ rel: 'src/pages/a.astro', content: home }], existing: [{ rel: 'src/pages/b.astro', content: third }] },
    { files: [{ rel: 'src/pages/a.astro', content: home }], existing: [{ rel: 'src/pages/b.astro', content: other }] },
    { files: [{ rel: 'src/pages/a.astro', content: home }, { rel: 'src/pages/c.astro', content: other }], existing: [] },
    { files: [{ rel: 'src/pages/a.astro', content: third }], existing: [{ rel: 'src/pages/b.astro', content: other }, { rel: 'src/pages/d.astro', content: other }] },
    { files: [{ rel: 'src/pages/a.astro', content: '<div data-sf-block="x">no type</div>' }], existing: [] },
    { files: [{ rel: 'src/pages/a.astro', content: '<div data-sf-block="BAD" data-sf-block-type="hero">x</div>' }], existing: [] },
    { files: [{ rel: 'src/pages/a.astro', content: home }], existing: [{ rel: 'src/pages/b.astro', content: '---\nunterminated frontmatter' }] },
  ];
  for (const input of inputs) {
    const backend = beContract.validateContract(input);
    const frontend = feContract.validateContract(input);
    assert.deepEqual(frontend, backend);
  }
  const conflict = feContract.validateContract(inputs[1]);
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.duplicateIds, ['home-hero']);
  assert.equal(conflict.errors[0].code, 'BLOCK_ID_DUPLICATE');
  assert.deepEqual(conflict.errors[0].files.sort(), ['src/pages/a.astro', 'src/pages/b.astro']);
  // 仅 existing 之间重复但 proposed 未涉及 → 不拒绝
  const existingOnly = feContract.validateContract(inputs[3]);
  assert.equal(existingOnly.ok, true);
  assert.deepEqual(existingOnly.duplicateIds, []);

  // findDuplicateBlockIds：跨文件重复汇总
  const dupes = feContract.findDuplicateBlockIds([
    { rel: 'src/pages/a.astro', content: home },
    { rel: 'src/pages/b.astro', content: other },
    { rel: 'src/pages/c.astro', content: third },
  ]);
  assert.deepEqual(dupes, [{ blockId: 'home-hero', files: ['src/pages/a.astro', 'src/pages/b.astro'] }]);
  assert.deepEqual(feContract.findDuplicateBlockIds([{ rel: 'src/pages/a.astro', content: home }]), []);
});

/* ================================================================== */
/* E. history.js                                                       */
/* ================================================================== */

function createTextHistory(options = {}) {
  let value = '';
  const history = historyMod.createHistory(options);
  const type = (next, extra = {}) => {
    const previous = value;
    value = next;
    const result = history.push({
      label: `输入 ${next}`,
      before: previous,
      after: next,
      undo: () => { value = previous; },
      redo: () => { value = next; },
      ...extra,
    });
    return result;
  };
  return { history, type, get value() { return value; } };
}

test('history.js：push/undo/redo 顺序、标签、重做清空与空栈边界', () => {
  const ctx = createTextHistory();
  const { history, type } = ctx;
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.size(), 0);
  assert.equal(history.position(), 0);
  assert.equal(history.undo(), null);
  assert.equal(history.redo(), null);
  assert.equal(history.snapshot().dirty, false);

  type('a');
  type('ab');
  type('abc');
  assert.equal(history.size(), 3);
  assert.equal(history.position(), 3);
  assert.equal(history.canUndo(), true);
  assert.equal(history.canRedo(), false);
  assert.equal(history.snapshot().undoLabel, '输入 abc');
  assert.equal(history.peekUndo().label, '输入 abc');
  assert.equal(history.peekRedo(), null);

  const undone = history.undo();
  assert.equal(undone.label, '输入 abc');
  assert.equal(ctx.value, 'ab');
  assert.equal(history.position(), 2);
  assert.equal(history.canRedo(), true);
  assert.equal(history.snapshot().redoLabel, '输入 abc');
  assert.equal(history.peekRedo().label, '输入 abc');
  assert.equal(history.undo().label, '输入 ab');
  assert.equal(ctx.value, 'a');
  assert.equal(history.undo().label, '输入 a');
  assert.equal(ctx.value, '');
  assert.equal(history.position(), 0);
  assert.equal(history.canUndo(), false);
  assert.equal(history.undo(), null);
  assert.equal(ctx.value, '');

  assert.equal(history.redo().label, '输入 a');
  assert.equal(ctx.value, 'a');
  assert.equal(history.redo().label, '输入 ab');
  assert.equal(history.redo().label, '输入 abc');
  assert.equal(ctx.value, 'abc');
  assert.equal(history.position(), 3);
  assert.equal(history.redo(), null);
  assert.equal(ctx.value, 'abc');

  // 撤销后 push 清空重做栈
  history.undo();
  history.undo();
  assert.equal(ctx.value, 'a');
  assert.equal(history.canRedo(), true);
  type('ax');
  assert.equal(ctx.value, 'ax');
  assert.equal(history.size(), 2);
  assert.equal(history.canRedo(), false);
  assert.equal(history.position(), 2);
  assert.equal(history.redo(), null);
  assert.equal(ctx.value, 'ax');
  history.undo();
  assert.equal(ctx.value, 'a');
  history.undo();
  assert.equal(ctx.value, '');
  assert.equal(history.canUndo(), false);
});

test('history.js：栈上限 200 默认值与自定义 limit（丢弃最旧命令）、保存点索引随丢弃调整', () => {
  const dflt = historyMod.createHistory();
  assert.equal(dflt.limit, 200);
  for (let i = 0; i < 205; i += 1) dflt.push({ label: `c${i}` });
  assert.equal(dflt.size(), 200);
  assert.equal(dflt.position(), 200);
  assert.equal(dflt.peekUndo().label, 'c204');
  let undoneCount = 0;
  while (dflt.undo()) undoneCount += 1;
  assert.equal(undoneCount, 200);
  assert.equal(dflt.canUndo(), false);

  const ctx = createTextHistory({ limit: 3 });
  const { history, type } = ctx;
  assert.equal(type('a').dropped, 0);
  assert.equal(type('ab').dropped, 0);
  assert.equal(type('abc').dropped, 0);
  assert.equal(type('abcd').dropped, 1);
  assert.equal(type('abcde').dropped, 1);
  assert.equal(history.size(), 3);
  assert.equal(history.position(), 3);
  assert.equal(history.undo().label, '输入 abcde');
  assert.equal(history.undo().label, '输入 abcd');
  assert.equal(history.undo().label, '输入 abc');
  assert.equal(history.undo(), null);
  assert.equal(ctx.value, 'ab');
  assert.equal(history.canUndo(), false);

  // 保存点位于被丢弃区间时归零并保持 dirty
  const saved = createTextHistory({ limit: 2 });
  saved.type('a');
  saved.history.markSaved();
  saved.type('ab');
  saved.type('abc');
  assert.equal(saved.history.size(), 2);
  assert.equal(saved.history.snapshot().savedIndex, 0);
  assert.equal(saved.history.isDirty(), true);
});

test('history.js：合并防抖（coalesceKey + 时间窗 + 自定义 merge + 保存点不合并）', () => {
  let clock = 1000;
  const ctx = createTextHistory({ mergeWindowMs: 500, now: () => clock });
  const { history, type } = ctx;
  let r = type('a', { coalesceKey: 'field:note' });
  assert.equal(r.merged, false);
  clock += 100;
  r = type('ab', { coalesceKey: 'field:note' });
  assert.equal(r.merged, true);
  assert.equal(history.size(), 1);
  clock += 100;
  r = type('abc', { coalesceKey: 'field:note' });
  assert.equal(r.merged, true);
  assert.equal(history.size(), 1);
  assert.equal(history.peekUndo().mergedCount, 3);
  // 合并后的 undo 恢复最初值，redo 应用最终值
  history.undo();
  assert.equal(ctx.value, '');
  history.redo();
  assert.equal(ctx.value, 'abc');

  // 不同 key 不合并
  clock += 100;
  r = type('abcd', { coalesceKey: 'field:other' });
  assert.equal(r.merged, false);
  assert.equal(history.size(), 2);
  // 超出时间窗不合并
  clock += 100;
  r = type('abcde', { coalesceKey: 'field:other' });
  assert.equal(r.merged, true);
  clock += 501;
  r = type('abcdef', { coalesceKey: 'field:other' });
  assert.equal(r.merged, false);
  assert.equal(history.size(), 3);
  // 无 coalesceKey 不合并
  clock += 10;
  assert.equal(type('x1').merged, false);
  clock += 10;
  assert.equal(type('x2').merged, false);
  assert.equal(history.size(), 5);
  // 时钟回退不合并
  clock -= 10000;
  assert.equal(type('x3', { coalesceKey: 'k' }).merged, false);
  clock += 10;
  // x3 的时间戳早于上一条；x4 与 x3 相隔 10ms → 合并进 x3
  assert.equal(type('x4', { coalesceKey: 'k' }).merged, true);
  assert.equal(history.size(), 6);

  // 自定义 merge
  let t = 5000;
  const custom = historyMod.createHistory({ mergeWindowMs: 1000, now: () => t });
  custom.push({ label: 'A', coalesceKey: 'k', after: 1 });
  t += 50;
  custom.push({
    label: 'B', coalesceKey: 'k', after: 2,
    merge: (prev, next) => ({ ...prev, label: `${prev.label}+${next.label}`, after: next.after, timestamp: next.timestamp }),
  });
  assert.equal(custom.size(), 1);
  assert.equal(custom.peekUndo().label, 'A+B');
  assert.equal(custom.peekUndo().after, 2);

  // 保存点处不合并：保存后同一 key 的新改动成为独立命令
  let t2 = 0;
  const savedHistory = historyMod.createHistory({ mergeWindowMs: 1000, now: () => t2 });
  let v = '';
  const push = (next, key) => { const prev = v; v = next; return savedHistory.push({ coalesceKey: key, undo: () => { v = prev; }, redo: () => { v = next; } }); };
  push('a', 'k');
  savedHistory.markSaved();
  t2 += 100;
  assert.equal(push('ab', 'k').merged, false);
  assert.equal(savedHistory.size(), 2);
  assert.equal(savedHistory.isDirty(), true);
  t2 += 100;
  // 保存点之后的两条改动仍可彼此合并
  assert.equal(push('abc', 'k').merged, true);
  assert.equal(savedHistory.size(), 2);
  savedHistory.undo();
  assert.equal(v, 'a');
  assert.equal(savedHistory.isDirty(), false);
  savedHistory.undo();
  assert.equal(v, '');
  assert.equal(savedHistory.isDirty(), true);
  savedHistory.redo();
  assert.equal(v, 'a');
  assert.equal(savedHistory.isDirty(), false);
  const secondRedo = savedHistory.redo();
  assert.ok(secondRedo);
  assert.equal(v, 'abc');
  assert.equal(savedHistory.isDirty(), true);
  assert.equal(savedHistory.redo(), null);
});

test('history.js：保存点 dirty 语义、markSaved 清空策略、clear 与订阅通知', () => {
  const snapshots = [];
  const { history, type } = createTextHistory();
  const unsubscribe = history.subscribe((snap) => snapshots.push(snap));
  assert.equal(snapshots.length, 0);
  type('a');
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].dirty, true);
  assert.equal(history.isDirty(), true);
  history.markSaved();
  assert.equal(history.isDirty(), false);
  assert.equal(history.snapshot().dirty, false);
  assert.equal(history.size(), 1, '默认保存后保留撤销历史');
  assert.equal(history.canUndo(), true);
  history.undo();
  assert.equal(history.isDirty(), true);
  history.redo();
  assert.equal(history.isDirty(), false);

  // markSaved({clear:true}) 清空命令栈
  history.markSaved({ clear: true });
  assert.equal(history.size(), 0);
  assert.equal(history.position(), 0);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.isDirty(), false);

  // clearOnSave 策略
  const auto = historyMod.createHistory({ clearOnSave: true });
  auto.push({ label: 'a' });
  assert.equal(auto.size(), 1);
  auto.markSaved();
  assert.equal(auto.size(), 0);
  assert.equal(auto.canUndo(), false);

  // clear()
  type('x');
  type('xy');
  assert.equal(history.canUndo(), true);
  history.clear();
  assert.equal(history.size(), 0);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.isDirty(), false);

  // 订阅取消与异常隔离
  const seen = [];
  const off = history.subscribe((snap) => seen.push(snap.length));
  const throwing = history.subscribe(() => { throw new Error('listener boom'); });
  type('z');
  assert.deepEqual(seen, [1]);
  throwing();
  type('zz');
  assert.deepEqual(seen, [1, 2]);
  off();
  type('zzz');
  assert.deepEqual(seen, [1, 2]);
  unsubscribe();

  // 数据型命令（无 undo/redo 闭包）也能正确移动栈位置
  const dataOnly = historyMod.createHistory();
  dataOnly.push({ label: 'edit', before: 'a', after: 'b' });
  const entry = dataOnly.undo();
  assert.equal(entry.before, 'a');
  assert.equal(entry.after, 'b');
  assert.equal(dataOnly.position(), 0);
  assert.equal(dataOnly.redo().after, 'b');
  assert.throws(() => dataOnly.push(null), TypeError);
  assert.equal(typeof dataOnly.subscribe('not-a-function'), 'function');
});

/* ================================================================== */
/* F. diff.js                                                          */
/* ================================================================== */

function assertDiffReplay(oldText, newText, result) {
  const oldLines = diffMod.splitLines(oldText).lines;
  const newLines = diffMod.splitLines(newText).lines;
  const fromOld = [];
  const fromNew = [];
  for (const op of result.ops) {
    if (op.type === 'equal') { fromOld.push(op.line); fromNew.push(op.line); }
    else if (op.type === 'delete') fromOld.push(op.line);
    else if (op.type === 'insert') fromNew.push(op.line);
    else assert.fail(`未知 op 类型：${op.type}`);
  }
  assert.deepEqual(fromOld, oldLines, '旧行还原失败');
  assert.deepEqual(fromNew, newLines, '新行还原失败');
}

test('diff.js：splitLines 空文件/末尾换行/CRLF/LF/混合', () => {
  assert.deepEqual(diffMod.splitLines(''), { lines: [], trailingNewline: false, eol: 'none', mixed: false });
  assert.deepEqual(diffMod.splitLines('a'), { lines: ['a'], trailingNewline: false, eol: 'lf', mixed: false });
  assert.deepEqual(diffMod.splitLines('a\n'), { lines: ['a'], trailingNewline: true, eol: 'lf', mixed: false });
  assert.deepEqual(diffMod.splitLines('a\r\nb\r\n'), { lines: ['a', 'b'], trailingNewline: true, eol: 'crlf', mixed: false });
  assert.deepEqual(diffMod.splitLines('a\nb'), { lines: ['a', 'b'], trailingNewline: false, eol: 'lf', mixed: false });
  assert.deepEqual(diffMod.splitLines('\n'), { lines: [''], trailingNewline: true, eol: 'lf', mixed: false });
  assert.deepEqual(diffMod.splitLines('a\n\nb'), { lines: ['a', '', 'b'], trailingNewline: false, eol: 'lf', mixed: false });
  assert.deepEqual(diffMod.splitLines('a\r\nb\n'), { lines: ['a', 'b'], trailingNewline: true, eol: 'mixed', mixed: true });
});

test('diff.js：diffLines 正确性（相同/替换/插入/删除/空文件/末尾换行/CRLF/中文 emoji）', () => {
  const same = diffMod.diffLines('a\nb\nc\n', 'a\nb\nc\n');
  assert.equal(same.changed, false);
  assert.deepEqual(same.stats, { additions: 0, deletions: 0, unchanged: 3, changed: 0 });
  assert.equal(same.eolChanged, false);
  assert.equal(same.trailingNewlineChanged, false);
  assert.ok(same.ops.every((op) => op.type === 'equal'));

  const cases = [
    ['a\nb\nc', 'a\nx\nc'],
    ['', 'a\nb\n'],
    ['a\nb\n', ''],
    ['a', 'a\nb'],
    ['a\nb\nc\n', 'x\na\nb\nc\ny\n'],
    ['a\nb\nc\nd\n', 'a\nc\n'],
    ['a\n\nb', 'a\nb'],
    ['中文行一\n中文行二\n', '中文行一\n中文行二改了\n'],
    ['emoji 🎉 line\nsecond 🚀\n', 'emoji 🎉 line\nsecond 🚀 changed\n'],
    ['line1\nline2\nline3\nline4\nline5\n', 'line1\nline2\nX\nline4\nline5\n'],
  ];
  for (const [oldText, newText] of cases) {
    const result = diffMod.diffLines(oldText, newText);
    assertDiffReplay(oldText, newText, result);
    assert.equal(result.changed, true, `应检测到变化：${JSON.stringify(oldText)} → ${JSON.stringify(newText)}`);
    // 块分组行数 = 总 op 数
    const blockLines = result.blocks.reduce((sum, block) => sum + block.lines.length, 0);
    assert.equal(blockLines, result.ops.length);
    assert.equal(result.stats.additions + result.stats.deletions, result.stats.changed);
  }
  const replace = diffMod.diffLines('a\nb\nc', 'a\nx\nc');
  assert.equal(replace.stats.additions, 1);
  assert.equal(replace.stats.deletions, 1);
  assert.equal(replace.stats.unchanged, 2);
  assert.deepEqual(replace.blocks.map((b) => b.type), ['equal', 'delete', 'insert', 'equal']);
  assert.deepEqual(replace.blocks[1].lines, ['b']);
  assert.deepEqual(replace.blocks[2].lines, ['x']);

  const insertOnly = diffMod.diffLines('a\nb', 'a\nb\nc');
  assert.equal(insertOnly.stats.additions, 1);
  assert.equal(insertOnly.stats.deletions, 0);
  const deleteOnly = diffMod.diffLines('a\nb\nc', 'a\nc');
  assert.equal(deleteOnly.stats.deletions, 1);
  assert.equal(deleteOnly.stats.additions, 0);

  // 末尾换行与 EOL 变化：行内容相同但字节不同 → changed 标记且不产生行级增删
  const trailing = diffMod.diffLines('a\nb', 'a\nb\n');
  assert.equal(trailing.stats.additions, 0);
  assert.equal(trailing.stats.deletions, 0);
  assert.equal(trailing.trailingNewlineChanged, true);
  assert.equal(trailing.changed, true);
  assert.equal(trailing.eolChanged, false);
  const eolChange = diffMod.diffLines('a\nb\n', 'a\r\nb\r\n');
  assert.equal(eolChange.stats.additions, 0);
  assert.equal(eolChange.stats.deletions, 0);
  assert.equal(eolChange.eolChanged, true);
  assert.equal(eolChange.changed, true);
  assert.equal(eolChange.old.eol, 'lf');
  assert.equal(eolChange.new.eol, 'crlf');
});

test('diff.js：大输入降级仍保持行级重放正确；diffSummary 摘要字段', () => {
  const oldLines = Array.from({ length: 2001 }, (_, i) => `old-${i}`);
  const newLines = Array.from({ length: 2001 }, (_, i) => `new-${i}`);
  const oldText = oldLines.join('\n');
  const newText = newLines.join('\n');
  const result = diffMod.diffLines(oldText, newText);
  assertDiffReplay(oldText, newText, result);
  assert.equal(result.stats.deletions, 2001);
  assert.equal(result.stats.additions, 2001);
  assert.equal(result.stats.unchanged, 0);

  assert.deepEqual(diffMod.diffSummary('a\nb', 'a\nb'), {
    additions: 0, deletions: 0, changed: false, eolChanged: false, trailingNewlineChanged: false,
  });
  assert.deepEqual(diffMod.diffSummary('a\nb', 'a\nc\n'), {
    additions: 1, deletions: 1, changed: true, eolChanged: false, trailingNewlineChanged: true,
  });
  // 自定义 diffLineArrays 返回行级 op
  const ops = diffMod.diffLineArrays(['a', 'b'], ['a', 'c']);
  assert.equal(ops.filter((op) => op.type === 'equal').length, 1);
  assert.equal(ops.filter((op) => op.type === 'delete').length, 1);
  assert.equal(ops.filter((op) => op.type === 'insert').length, 1);
});

test('diff.js：diffHunks 上下文合并与行号、unifiedDiff 格式', () => {
  assert.deepEqual(diffMod.diffHunks('a\nb\n', 'a\nb\n'), []);
  assert.equal(diffMod.unifiedDiff('a\nb\n', 'a\nb\n'), '');

  const oldText = 'a\nb\nc\nd\ne\nf\n';
  const newText = 'a\nb\nX\nd\ne\nf\n';
  const hunks = diffMod.diffHunks(oldText, newText, { context: 1 });
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].oldStart, 2);
  assert.equal(hunks[0].newStart, 2);
  assert.equal(hunks[0].oldLines, 3);
  assert.equal(hunks[0].newLines, 3);
  assert.deepEqual(hunks[0].lines.map((l) => [l.type, l.text, l.oldNumber, l.newNumber]), [
    ['equal', 'b', 2, 2],
    ['delete', 'c', 3, null],
    ['insert', 'X', null, 3],
    ['equal', 'd', 4, 4],
  ]);
  const unified = diffMod.unifiedDiff(oldText, newText, { oldName: 'old.txt', newName: 'new.txt', context: 1 });
  assert.ok(unified.startsWith('--- old.txt\n+++ new.txt\n@@ -2,3 +2,3 @@\n'));
  assert.ok(unified.includes('\n b\n-c\n+X\n d'));
  assert.ok(unified.endsWith(' d'));

  // 远距离修改拆成多个 hunk；相邻/重叠上下文合并
  const longOld = Array.from({ length: 20 }, (_, i) => `L${i + 1}`).join('\n');
  const longNew = longOld.split('\n');
  longNew[1] = 'CHANGED-2';
  longNew[12] = 'CHANGED-13';
  const longText = longNew.join('\n');
  const split = diffMod.diffHunks(longOld, longText, { context: 2 });
  assert.equal(split.length, 2);
  assert.equal(split[0].oldStart, 1);
  assert.equal(split[1].oldStart, 11);
  const merged = diffMod.diffHunks(longOld, longText, { context: 10 });
  assert.equal(merged.length, 1);
  // 首行插入（无旧行计数）
  const insertion = diffMod.diffHunks('a\nb', 'x\na\nb', { context: 0 });
  assert.equal(insertion[0].oldLines, 0);
  assert.equal(insertion[0].newLines, 1);
  assert.equal(insertion[0].lines[0].type, 'insert');
  assert.equal(insertion[0].lines[0].oldNumber, null);
  // 上下文不足时使用全部行
  const all = diffMod.diffHunks('a\nb\nc', 'a\nB\nc', { context: 99 });
  assert.equal(all[0].oldStart, 1);
  assert.equal(all[0].oldLines, 3);
  assert.equal(all[0].newLines, 3);
});

/* ================================================================== */
/* G. drafts.js                                                        */
/* ================================================================== */

function createFakeIndexedDB(options = {}) {
  const stores = new Map();
  let db = null;
  function makeRequest(tx, executor, map) {
    const req = {};
    queueMicrotask(() => {
      try {
        req.result = executor(map);
        req.onsuccess?.({ target: req });
      } catch (error) {
        req.error = error;
        req.onerror?.({ target: req });
        tx.onerror?.({ target: tx });
        tx.onabort?.({ target: tx });
      }
    });
    return req;
  }
  const factory = {
    open() {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => {
        if (options.failOpen) {
          req.error = new Error('open failed');
          req.onerror?.({ target: req });
          return;
        }
        if (!db) {
          db = {
            objectStoreNames: { contains: (name) => stores.has(name) },
            createObjectStore(name) { stores.set(name, new Map()); return {}; },
            transaction(storeName) {
              if (!stores.has(storeName)) throw new Error('NotFoundError');
              const map = stores.get(storeName);
              const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
              const store = {
                get(key) { return makeRequest(tx, () => map.get(key)); },
                put(value, key) { return makeRequest(tx, () => { if (options.failPut) throw new Error('put failed'); map.set(key, value); return key; }); },
                delete(key) { return makeRequest(tx, () => { map.delete(key); }); },
                getAllKeys() { return makeRequest(tx, () => [...map.keys()]); },
                clear() { return makeRequest(tx, () => { map.clear(); }); },
              };
              tx.objectStore = () => store;
              setTimeout(() => tx.oncomplete?.({ target: tx }), 0);
              return tx;
            },
          };
        }
        req.result = db;
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      }, 0);
      return req;
    },
  };
  return { factory, stores };
}

test('drafts.js：内存适配器深拷贝隔离、前缀查询、删除与清空', async () => {
  const mem = draftsMod.createMemoryAdapter({ init: { x: 1 } });
  assert.deepEqual(await mem.get('init'), { x: 1 });
  await mem.set('a', { x: 1, nested: { y: 2 } });
  const got = await mem.get('a');
  got.x = 99;
  got.nested.y = 99;
  assert.deepEqual(await mem.get('a'), { x: 1, nested: { y: 2 } }, 'get 应返回深拷贝');
  await mem.set('b', 1);
  await mem.set('ba', 2);
  assert.deepEqual((await mem.keys('b')).sort(), ['b', 'ba']);
  assert.deepEqual((await mem.keys()).length, 4);
  assert.equal(await mem.get('missing'), null);
  await mem.delete('b');
  assert.equal(await mem.get('b'), null);
  await mem.clear();
  assert.deepEqual(await mem.keys(), []);
  // 键工具
  const key = draftsMod.draftStorageKey('site 1', 'page:src/pages/index.astro');
  assert.equal(key, 'sf-pe:draft:site%201:page%3Asrc%2Fpages%2Findex.astro');
  assert.deepEqual(draftsMod.parseDraftKey(key), { siteId: 'site 1', pageId: 'page:src/pages/index.astro' });
  assert.equal(draftsMod.parseDraftKey('other'), null);
  assert.equal(draftsMod.parseDraftKey('sf-pe:draft:noseparator'), null);
  assert.equal(draftsMod.sessionStorageKey('s1'), 'sf-pe:session:s1');
});

test('drafts.js：草稿按站点+页面隔离、rev 递增/冲突、文件规范化与基线、会话缓存', async () => {
  let clock = 1000;
  const store = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock, quotaBytes: 100000 });
  const rec1 = await store.save({
    siteId: 's1', pageId: 'page:a',
    files: { 'src/pages/index.astro': { content: 'v1' } },
  });
  assert.equal(rec1.schema, 1);
  assert.equal(rec1.siteId, 's1');
  assert.equal(rec1.pageId, 'page:a');
  assert.equal(rec1.rev, 1);
  assert.equal(rec1.updatedAt, 1000);
  assert.equal(rec1.files['src/pages/index.astro'].sha256, hash.sha256Hex('v1'));
  assert.equal(rec1.files['src/pages/index.astro'].baseline, null);

  clock = 2000;
  const recA2 = await store.save({ siteId: 's1', pageId: 'page:a', files: { 'src/pages/index.astro': 'v2' } });
  assert.equal(recA2.rev, 2);
  assert.equal(recA2.updatedAt, 2000);
  clock = 2500;
  const recB = await store.save({ siteId: 's1', pageId: 'page:b', files: { 'src/pages/about.astro': 'b-content' } });
  assert.equal(recB.rev, 1);
  clock = 2700;
  const recS2 = await store.save({ siteId: 's2', pageId: 'page:a', files: { 'src/pages/index.astro': 's2-content' } });
  assert.equal(recS2.rev, 1, '不同站点的同名页面互不影响');

  clock = 3000;
  assert.equal((await store.load({ siteId: 's1', pageId: 'page:a' })).files['src/pages/index.astro'].content, 'v2');
  assert.equal((await store.load({ siteId: 's2', pageId: 'page:a' })).files['src/pages/index.astro'].content, 's2-content');
  assert.equal(await store.load({ siteId: 's2', pageId: 'page:b' }), null);
  assert.deepEqual((await store.list('s1')).map((r) => r.pageId), ['page:b', 'page:a']);
  assert.deepEqual((await store.list('s2')).map((r) => r.pageId), ['page:a']);

  // 乐观并发：expectedRev 不匹配 → 冲突且不写入
  await assert.rejects(
    () => store.save({ siteId: 's1', pageId: 'page:a', expectedRev: 1, files: { 'src/pages/index.astro': 'stale' } }),
    (e) => e.code === 'DRAFT_REV_CONFLICT' && e.details.currentRev === 2 && e.details.expectedRev === 1,
  );
  assert.equal((await store.load({ siteId: 's1', pageId: 'page:a' })).files['src/pages/index.astro'].content, 'v2');
  const recA3 = await store.save({ siteId: 's1', pageId: 'page:a', expectedRev: 2, files: {} });
  assert.equal(recA3.rev, 3);
  const recNew = await store.save({ siteId: 's1', pageId: 'page:new', expectedRev: 0, files: { 'src/pages/new.astro': 'x' } });
  assert.equal(recNew.rev, 1);

  // 删除/清空
  assert.equal(await store.remove({ siteId: 's2', pageId: 'page:a' }), true);
  assert.equal(await store.remove({ siteId: 's2', pageId: 'page:a' }), false);
  assert.equal(await store.load({ siteId: 's2', pageId: 'page:a' }), null);

  // 会话缓存
  clock = 4000;
  const session = await store.saveSession('s1', { pageId: 'page:a', recent: ['page:a', 'page:b'] });
  assert.equal(session.schema, 1);
  assert.equal(session.updatedAt, 4000);
  assert.deepEqual(session.data, { pageId: 'page:a', recent: ['page:a', 'page:b'] });
  assert.deepEqual((await store.loadSession('s1')).data, { pageId: 'page:a', recent: ['page:a', 'page:b'] });
  assert.equal(await store.loadSession('other'), null);
  clock = 4100;
  await store.saveSession('s2', { pageId: 'page:x' });
  // clearSite 仅清当前站点草稿 + 会话
  assert.equal(await store.clearSite('s1'), 4, 's1 有 page:a、page:b、page:new 三条草稿 + 会话');
  assert.equal(await store.loadSession('s1'), null);
  assert.equal((await store.list('s1')).length, 0);
  assert.ok(await store.loadSession('s2'));
  // clearAll 清掉剩余 s2 会话
  assert.equal(await store.clearAll(), 1);
  assert.equal(await store.loadSession('s2'), null);

  // 非法键
  await assert.rejects(() => store.save({ siteId: '', pageId: 'p', files: {} }), (e) => e.code === 'DRAFT_KEY_REQUIRED');
  await assert.rejects(() => store.save({ siteId: 's', pageId: '', files: {} }), (e) => e.code === 'DRAFT_KEY_REQUIRED');
  await assert.rejects(() => store.load({ siteId: 's' }), (e) => e.code === 'DRAFT_KEY_REQUIRED');
});

test('drafts.js：文件基线归一化、cursor/meta 往返、指纹与字节体积', async () => {
  const baseline = {
    files: {
      'src/pages/index.astro': { sha256: hash.sha256Hex('old'), size: 3, mtimeMs: 123 },
      'src/pages/about.astro': { sha256: hash.sha256Hex('about-old') },
    },
  };
  const store = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => 500 });
  const rec = await store.save({
    siteId: 's1', pageId: 'page:a', baseline,
    files: [
      { rel: 'src/pages/index.astro', content: 'new' },
      { rel: 'src/pages/about.astro', content: { content: 'about-new' } },
      { rel: 'src/pages/extra.astro', content: 'extra', baseline: { sha256: 'abc', extra: 'drop' } },
    ],
    cursor: { blockId: 'home-hero' },
    meta: { note: 'x' },
  });
  assert.deepEqual(rec.baseline, baseline);
  assert.deepEqual(rec.files['src/pages/index.astro'].baseline, { sha256: hash.sha256Hex('old'), size: 3, mtimeMs: 123 });
  assert.deepEqual(rec.files['src/pages/about.astro'].baseline, { sha256: hash.sha256Hex('about-old') });
  assert.deepEqual(rec.files['src/pages/extra.astro'].baseline, { sha256: 'abc' });
  assert.equal(rec.files['src/pages/index.astro'].sha256, hash.sha256Hex('new'));
  assert.deepEqual(rec.cursor, { blockId: 'home-hero' });
  assert.deepEqual(rec.meta, { note: 'x' });

  assert.equal(draftsMod.normalizeBaseline(null), null);
  assert.equal(draftsMod.normalizeBaseline({ mtimeMs: 1 }), null);
  assert.equal(draftsMod.normalizeBaseline('sha'), null);
  assert.deepEqual(draftsMod.normalizeBaseline({ sha256: 'abc', size: 2, mtimeMs: 9, extra: 1 }), { sha256: 'abc', size: 2, mtimeMs: 9 });

  const fp = draftsMod.fileFingerprint('中文 🎉');
  assert.equal(fp.sha256, sha256Node('中文 🎉'));
  assert.equal(fp.size, Buffer.byteLength('中文 🎉', 'utf8'));
  for (const sample of ['', 'abc', '中文', '🎉', 'a'.repeat(100), '\ufeff', '混合 mixed 文本\n']) {
    assert.equal(draftsMod.utf8ByteLength(sample), Buffer.byteLength(sample, 'utf8'));
  }
  assert.equal(draftsMod.estimateDraftBytes(rec), draftsMod.utf8ByteLength(JSON.stringify(rec)));
  assert.equal(draftsMod.estimateDraftBytes(null), 4);
});

test('drafts.js：基线比较（unchanged/changed/deleted/unknown）与草稿对磁盘比较', () => {
  const disk = { sha256: hash.sha256Hex('disk-content'), size: 12 };
  assert.equal(draftsMod.compareBaseline(disk, 'disk-content'), 'unchanged');
  assert.equal(draftsMod.compareBaseline(disk, { content: 'disk-content' }), 'unchanged');
  assert.equal(draftsMod.compareBaseline(disk, { sha256: hash.sha256Hex('disk-content') }), 'unchanged');
  assert.equal(draftsMod.compareBaseline(disk, 'changed-content'), 'changed');
  assert.equal(draftsMod.compareBaseline(disk, { content: 'changed-content' }), 'changed');
  assert.equal(draftsMod.compareBaseline(disk, { sha256: hash.sha256Hex('changed') }), 'changed');
  assert.equal(draftsMod.compareBaseline(disk, null), 'deleted');
  assert.equal(draftsMod.compareBaseline(disk, undefined), 'deleted');
  assert.equal(draftsMod.compareBaseline(disk, false), 'deleted');
  assert.equal(draftsMod.compareBaseline(disk, { exists: false }), 'deleted');
  assert.equal(draftsMod.compareBaseline(null, 'disk-content'), 'unknown');
  assert.equal(draftsMod.compareBaseline({}, 'disk-content'), 'unknown');
  assert.equal(draftsMod.compareBaseline(disk, {}), 'unknown');
  assert.equal(draftsMod.compareBaseline(disk, 42), 'unknown');

  const base = { sha256: hash.sha256Hex('disk-content') };
  const record = {
    files: {
      'a.astro': { baseline: base },
      'b.astro': { baseline: null },
      'c.astro': { baseline: base },
      'd.astro': { baseline: base },
    },
  };
  assert.deepEqual(
    draftsMod.compareDraftToDisk(record, { 'a.astro': 'disk-content', 'b.astro': 'disk-content', 'c.astro': 'other', 'd.astro': null }),
    { 'a.astro': 'unchanged', 'b.astro': 'unknown', 'c.astro': 'changed', 'd.astro': 'deleted' },
  );
  assert.deepEqual(draftsMod.compareDraftToDisk(record, { 'a.astro': { content: 'disk-content' } }), {
    'a.astro': 'unchanged', 'b.astro': 'unknown', 'c.astro': 'unknown', 'd.astro': 'unknown',
  });
  assert.deepEqual(draftsMod.compareDraftToDisk(null, {}), {});
});

test('drafts.js：共享文件合并（冲突检测、优先当前页面/最新更新时间）与 collectOverlay', async () => {
  const hashOf = (text) => hash.sha256Hex(text);
  const recA = {
    siteId: 's1', pageId: 'page:a', rev: 3, updatedAt: 300,
    files: {
      'src/layouts/Base.astro': { content: 'A-base', sha256: hashOf('A-base'), updatedAt: 300 },
      'src/pages/a.astro': { content: 'A', sha256: hashOf('A'), updatedAt: 300 },
    },
  };
  const recB = {
    siteId: 's1', pageId: 'page:b', rev: 2, updatedAt: 200,
    files: {
      'src/layouts/Base.astro': { content: 'B-base', sha256: hashOf('B-base'), updatedAt: 200 },
      'src/pages/b.astro': { content: 'B', sha256: hashOf('B'), updatedAt: 200 },
    },
  };
  const recC = {
    siteId: 's1', pageId: 'page:c', rev: 1, updatedAt: 400,
    files: { 'src/layouts/Base.astro': { content: 'B-base', sha256: hashOf('B-base'), updatedAt: 400 } },
  };
  const preferA = draftsMod.mergeSharedDraftFiles([recB, recA]);
  assert.equal(preferA.files['src/layouts/Base.astro'].pageId, 'page:a');
  assert.equal(preferA.files['src/pages/a.astro'].content, 'A');
  assert.equal(preferA.files['src/pages/b.astro'].content, 'B');
  assert.equal(preferA.conflicts.length, 1);
  assert.equal(preferA.conflicts[0].rel, 'src/layouts/Base.astro');
  assert.deepEqual(preferA.conflicts[0].pageIds, ['page:a', 'page:b']);
  assert.equal(preferA.conflicts[0].shas.length, 2);

  const preferB = draftsMod.mergeSharedDraftFiles([recA, recB], { preferPageId: 'page:b' });
  assert.equal(preferB.files['src/layouts/Base.astro'].pageId, 'page:b');
  assert.equal(preferB.files['src/layouts/Base.astro'].content, 'B-base');
  assert.equal(preferB.conflicts.length, 1);

  const sameContent = draftsMod.mergeSharedDraftFiles([recB, recC]);
  assert.equal(sameContent.conflicts.length, 0, '不同页面相同内容不算冲突');
  assert.equal(sameContent.files['src/layouts/Base.astro'].pageId, 'page:c', '无偏好时选最新 updatedAt');
  assert.equal(sameContent.files['src/layouts/Base.astro'].content, 'B-base');
  assert.deepEqual(draftsMod.mergeSharedDraftFiles([]), { files: {}, conflicts: [] });
  assert.deepEqual(draftsMod.mergeSharedDraftFiles(null), { files: {}, conflicts: [] });

  // collectOverlay：合并站点全部页面草稿，可过滤 rels
  let clock = 100;
  const store = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock });
  await store.save({ siteId: 's1', pageId: 'page:a', files: { 'src/layouts/Base.astro': 'A', 'src/pages/a.astro': 'a' } });
  clock = 200;
  await store.save({ siteId: 's1', pageId: 'page:b', files: { 'src/layouts/Base.astro': 'B', 'src/pages/b.astro': 'b' } });
  await store.save({ siteId: 's2', pageId: 'page:x', files: { 'src/pages/x.astro': 'x' } });
  const overlay = await store.collectOverlay({ siteId: 's1', pageId: 'page:a' });
  assert.equal(overlay.files['src/layouts/Base.astro'].content, 'A', '优先当前页面草稿');
  assert.equal(overlay.files['src/pages/b.astro'].content, 'b');
  assert.equal(Object.keys(overlay.files).length, 3);
  assert.deepEqual(overlay.pages.sort(), ['page:a', 'page:b']);
  assert.equal(overlay.conflicts.some((c) => c.rel === 'src/layouts/Base.astro'), true);
  const newest = await store.collectOverlay({ siteId: 's1' });
  assert.equal(newest.files['src/layouts/Base.astro'].content, 'B', '无偏好时选最新草稿');
  const filtered = await store.collectOverlay({ siteId: 's1', rels: ['src/pages/b.astro'] });
  assert.deepEqual(Object.keys(filtered.files), ['src/pages/b.astro']);
  assert.equal(filtered.conflicts.length, 0);
});

test('drafts.js：TTL 过期、会话过期、每站点保留上限与 prune 原因', async () => {
  let clock = 0;
  const mem = draftsMod.createMemoryAdapter();
  const store = draftsMod.createDraftStore({ adapter: mem, now: () => clock, ttlMs: 1000, sessionTtlMs: 500, maxPerSite: 2, quotaBytes: 100000 });
  await store.save({ siteId: 's1', pageId: 'old', files: { 'a.astro': '1' } });
  clock = 900;
  assert.ok(await store.load({ siteId: 's1', pageId: 'old' }), 'TTL 内可读取');
  clock = 1001;
  assert.equal(await store.load({ siteId: 's1', pageId: 'old' }), null, '过期后默认不可读取');
  const expiredRecord = await store.load({ siteId: 's1', pageId: 'old', includeExpired: true });
  assert.ok(expiredRecord && expiredRecord.pageId === 'old');
  assert.equal((await store.list('s1')).length, 0, 'list 默认过滤过期草稿');
  assert.equal((await store.list('s1', { includeExpired: true })).length, 1);
  const pruned = await store.prune();
  assert.deepEqual(pruned.removed, [{ kind: 'draft', siteId: 's1', pageId: 'old', reason: 'expired' }]);
  assert.equal(await store.load({ siteId: 's1', pageId: 'old', includeExpired: true }), null);

  // 每站点上限：仅保留最新 maxPerSite 条
  clock = 0;
  const store2 = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock, ttlMs: 100000, maxPerSite: 2 });
  clock = 10; await store2.save({ siteId: 's1', pageId: 'p1', files: { 'a': '1' } });
  clock = 20; await store2.save({ siteId: 's1', pageId: 'p2', files: { 'a': '1' } });
  clock = 30; await store2.save({ siteId: 's1', pageId: 'p3', files: { 'a': '1' } });
  clock = 40; await store2.save({ siteId: 's2', pageId: 'q1', files: { 'a': '1' } });
  const limitPrune = await store2.prune();
  assert.deepEqual(limitPrune.removed, [{ kind: 'draft', siteId: 's1', pageId: 'p1', reason: 'limit' }]);
  assert.deepEqual((await store2.list('s1')).map((r) => r.pageId), ['p3', 'p2']);
  assert.deepEqual((await store2.list('s2')).map((r) => r.pageId), ['q1']);

  // 会话 TTL
  clock = 0;
  const store3 = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock, sessionTtlMs: 500, ttlMs: 10000 });
  await store3.saveSession('s1', { pageId: 'p' });
  clock = 500;
  assert.ok(await store3.loadSession('s1'));
  clock = 501;
  assert.equal(await store3.loadSession('s1'), null);
  const sessionPrune = await store3.prune();
  assert.equal(sessionPrune.removed.length, 1);
  assert.equal(sessionPrune.removed[0].kind, 'session');
  assert.equal(sessionPrune.removed[0].reason, 'expired');
  assert.equal(await store3.removeSession('s1'), false);
});

test('drafts.js：配额限制（DRAFT_QUOTA_EXCEEDED）先清理过期草稿、更新已有草稿不重复计费', async () => {
  let clock = 0;
  const probeStore = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock });
  const probe = await probeStore.save({ siteId: 's1', pageId: 'p1', files: { 'a.txt': 'hello' } });
  const recordSize = draftsMod.estimateDraftBytes(probe);

  const mem = draftsMod.createMemoryAdapter();
  const store = draftsMod.createDraftStore({ adapter: mem, now: () => clock, quotaBytes: recordSize + 30 });
  await store.save({ siteId: 's1', pageId: 'p1', files: { 'a.txt': 'hello' } });
  await assert.rejects(
    () => store.save({ siteId: 's1', pageId: 'p2', files: { 'a.txt': 'hello' } }),
    (e) => e.code === 'DRAFT_QUOTA_EXCEEDED' && e.details.quotaBytes === recordSize + 30 && e.details.projectedBytes > e.details.quotaBytes,
  );
  assert.equal(await store.load({ siteId: 's1', pageId: 'p2' }), null, '超配额不写入');
  // 更新已有草稿：减去旧记录体积后仍可写入
  const updated = await store.save({ siteId: 's1', pageId: 'p1', files: { 'a.txt': 'hello!' } });
  assert.equal(updated.rev, 2);
  assert.equal(updated.files['a.txt'].content, 'hello!');

  // 先清理过期草稿腾出空间
  clock = 0;
  const store2 = draftsMod.createDraftStore({ adapter: draftsMod.createMemoryAdapter(), now: () => clock, quotaBytes: recordSize + 30, ttlMs: 100 });
  await store2.save({ siteId: 's1', pageId: 'old', files: { 'a.txt': 'hello' } });
  clock = 200;
  const fresh = await store2.save({ siteId: 's1', pageId: 'fresh', files: { 'a.txt': 'hello' } });
  assert.equal(fresh.rev, 1);
  assert.equal(await store2.load({ siteId: 's1', pageId: 'old', includeExpired: true }), null, '过期草稿在配额检查时被清理');
  assert.ok(await store2.load({ siteId: 's1', pageId: 'fresh' }));
});

test('drafts.js：IndexedDB 适配器（注入假 indexedDB）端到端与失败降级', async () => {
  const { factory, stores } = createFakeIndexedDB();
  const adapter = draftsMod.createIndexedDbAdapter({ indexedDB: factory, dbName: 'test-db', storeName: 'drafts' });
  assert.equal(await adapter.get('k1'), null);
  await adapter.set('k1', { a: 1 });
  assert.deepEqual(await adapter.get('k1'), { a: 1 });
  await adapter.set('sf-pe:draft:s1:p1', { x: 1 });
  await adapter.set('sf-pe:draft:s1:p2', { x: 2 });
  await adapter.set('other', { x: 3 });
  assert.deepEqual((await adapter.keys('sf-pe:draft:')).sort(), ['sf-pe:draft:s1:p1', 'sf-pe:draft:s1:p2']);
  assert.deepEqual((await adapter.keys()).sort(), ['k1', 'other', 'sf-pe:draft:s1:p1', 'sf-pe:draft:s1:p2']);
  await adapter.delete('k1');
  assert.equal(await adapter.get('k1'), null);
  await adapter.clear();
  assert.deepEqual(await adapter.keys(), []);
  assert.ok(stores.has('drafts'), '应创建 object store');

  // 用该适配器驱动草稿存储
  let clock = 777;
  const store = draftsMod.createDraftStore({ adapter, now: () => clock });
  await store.save({ siteId: 's1', pageId: 'p1', files: { 'src/pages/index.astro': 'hello' } });
  clock = 888;
  const loaded = await store.load({ siteId: 's1', pageId: 'p1' });
  assert.equal(loaded.files['src/pages/index.astro'].content, 'hello');
  assert.equal(loaded.updatedAt, 777);
  assert.deepEqual((await store.list('s1')).map((r) => r.pageId), ['p1']);

  // 环境不支持 IndexedDB
  const unsupported = draftsMod.createIndexedDbAdapter({ indexedDB: null });
  await assert.rejects(() => unsupported.get('k'), (e) => e.code === 'INDEXEDDB_UNAVAILABLE');
  // 打开失败
  const failedOpen = createFakeIndexedDB({ failOpen: true });
  const bad = draftsMod.createIndexedDbAdapter({ indexedDB: failedOpen.factory });
  await assert.rejects(() => bad.get('k'), (e) => e.code === 'INDEXEDDB_UNAVAILABLE');
  // 写入失败 → DRAFT_ERROR 包装
  const failPut = createFakeIndexedDB({ failPut: true });
  const putBad = draftsMod.createIndexedDbAdapter({ indexedDB: failPut.factory });
  await assert.rejects(async () => { await putBad.set('k', { a: 1 }); }, (e) => typeof e.code === 'string' && e.code.startsWith('INDEXEDDB'));
});

/* ================================================================== */
/* H. page-editor/api.js                                               */
/* ================================================================== */

function jsonResponse(body, { status = 200, headers = { 'content-type': 'application/json' } } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || '' },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

test('page-editor/api.js：封装 Phase 1 接口（路径/编码/头/方法/请求体）且不调用 Phase 3/4/5 接口', async () => {
  const calls = [];
  const api = apiMod.createPageEditorApi({
    token: 'tok-123',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ ok: true, siteId: 's', pages: [] });
    },
  });
  assert.equal(apiMod.PAGE_EDITOR_API_PREFIX, '/api/page-editor');

  await api.overview('site a/b');
  assert.equal(calls[0].url, '/api/page-editor/sites/site%20a%2Fb/overview');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['x-siteforge-token'], 'tok-123');
  assert.equal(calls[0].init.headers['Content-Type'], undefined);
  assert.equal(calls[0].init.body, undefined);

  await api.pages('s1');
  assert.equal(calls[1].url, '/api/page-editor/sites/s1/pages');
  await api.pages('s1', { rescan: true });
  assert.equal(calls[2].url, '/api/page-editor/sites/s1/pages?rescan=1');

  await api.state('s1', { clientId: 'c1', tabId: 't1', lockId: 'l1', since: 5, empty: '' });
  assert.equal(calls[3].url, '/api/page-editor/sites/s1/state?clientId=c1&tabId=t1&lockId=l1&since=5');

  await api.openPage('s1', 'page:src/pages/index.astro');
  assert.equal(calls[4].url, '/api/page-editor/sites/s1/page/open');
  assert.equal(calls[4].init.method, 'POST');
  assert.equal(calls[4].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[4].init.body, JSON.stringify({ pageId: 'page:src/pages/index.astro' }));

  await api.readFiles('s1', ['src/pages/index.astro']);
  assert.equal(calls[5].init.body, JSON.stringify({ paths: ['src/pages/index.astro'] }));
  await api.save('s1', { requestId: 'r1', files: [] });
  assert.equal(calls[6].url, '/api/page-editor/sites/s1/save');
  assert.equal(calls[6].init.body, JSON.stringify({ requestId: 'r1', files: [] }));

  await api.listSnapshots('s1', { limit: 5, before: 'snap_x' });
  assert.equal(calls[7].url, '/api/page-editor/sites/s1/snapshots?limit=5&before=snap_x');
  await api.getSnapshot('s1', 'snap 1');
  assert.equal(calls[8].url, '/api/page-editor/sites/s1/snapshots/snap%201');
  await api.readSnapshotFile('s1', 'snap 1', 'src/pages/index.astro');
  assert.equal(calls[9].url, '/api/page-editor/sites/s1/snapshots/snap%201/file?rel=src%2Fpages%2Findex.astro');
  await api.planRollback('s1', 'snap 1');
  assert.equal(calls[10].url, '/api/page-editor/sites/s1/snapshots/plan');
  assert.equal(calls[10].init.body, JSON.stringify({ snapshotId: 'snap 1' }));
  await api.rollback('s1', { snapshotId: 'snap 1', planId: 'p1' });
  assert.equal(calls[11].url, '/api/page-editor/sites/s1/snapshots/rollback');
  await api.deleteSnapshot('s1', 'snap 1');
  assert.equal(calls[12].init.method, 'DELETE');
  assert.equal(calls[12].url, '/api/page-editor/sites/s1/snapshots/snap%201');
  // DELETE 无请求体，但服务端对所有写方法强制 application/json 请求头（缺头会 415）
  assert.equal(calls[12].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[12].init.body, undefined);

  await api.lock('s1', { op: 'acquire', clientId: 'c1' });
  assert.equal(calls[13].url, '/api/page-editor/sites/s1/lock');
  assert.equal(calls[13].init.body, JSON.stringify({ op: 'acquire', clientId: 'c1' }));
  assert.equal(calls[13].init.headers['Content-Type'], 'application/json');

  // 所有写方法（POST/DELETE）均带 JSON Content-Type；所有 GET 均不带
  for (const index of [4, 5, 6, 10, 11, 12, 13]) {
    assert.equal(calls[index].init.headers['Content-Type'], 'application/json', `写方法 call#${index} 必须带 JSON Content-Type`);
  }
  for (const index of [0, 1, 2, 3, 7, 8, 9]) {
    assert.equal(calls[index].init.headers['Content-Type'], undefined, `GET call#${index} 不应带 Content-Type`);
  }

  assert.equal(api.eventsPath('s1', { poll: true, since: 3, lockId: 'l1' }), '/api/page-editor/sites/s1/events?poll=1&since=3&lockId=l1');
  const evResponse = await api.eventsFetch('s1', { poll: true });
  assert.ok(evResponse);
  assert.equal(calls[calls.length - 1].url, '/api/page-editor/sites/s1/events?poll=1');
  assert.equal(calls[calls.length - 1].init.headers['x-siteforge-token'], 'tok-123');
  assert.equal(calls[calls.length - 1].init.method, 'GET');

  await api.bootstrap();
  assert.equal(calls[calls.length - 1].url, '/api/bootstrap');
  await api.activateSite('s1');
  assert.equal(calls[calls.length - 1].url, '/api/sites/activate');
  assert.equal(calls[calls.length - 1].init.body, JSON.stringify({ id: 's1' }));
  assert.equal(calls[calls.length - 1].init.headers['Content-Type'], 'application/json');

  // 所有请求路径均属 Phase 1 / 既有最小接口，不触碰 Phase 3/4/5；写方法一律 JSON Content-Type
  for (const call of calls) {
    assert.equal(/\/templates|\/preview-build|\/previews|\/drafts|manifest|sw\.js/.test(call.url), false, `不应调用未来阶段接口：${call.url}`);
    assert.ok(call.url.startsWith('/api/page-editor/sites/') || call.url === '/api/bootstrap' || call.url === '/api/sites/activate');
    if (call.init.method === 'GET') {
      assert.equal(call.init.headers['Content-Type'], undefined, `GET ${call.url} 不应带 Content-Type`);
    } else {
      assert.equal(call.init.headers['Content-Type'], 'application/json', `${call.init.method} ${call.url} 必须带 JSON Content-Type`);
    }
  }
  const methodNames = Object.keys(api).sort();
  // Phase 3B/4B：允许真实构建预览与本地模板库方法；仍不得包含草稿接口
  for (const forbidden of ['templates', 'drafts']) {
    assert.equal(methodNames.includes(forbidden), false);
  }
  for (const allowed of ['previewBuild', 'cancelPreviewBuild', 'listPreviews', 'getJob']) {
    assert.equal(methodNames.includes(allowed), true, `api 应提供 ${allowed}`);
  }
  for (const allowed of ['listTemplates', 'getTemplateDetail', 'fetchTemplateAsset', 'importTemplate', 'deleteTemplate', 'planTemplate', 'applyTemplate']) {
    assert.equal(methodNames.includes(allowed), true, `api 应提供 ${allowed}`);
  }

  // 空 siteId 同步报错
  assert.throws(() => api.overview(''), (e) => e.code === 'SITE_ID_REQUIRED');
  // 可注入令牌函数与 baseUrl
  const fnCalls = [];
  const api2 = apiMod.createPageEditorApi({
    baseUrl: 'http://127.0.0.1:1', token: () => 'dynamic-token',
    fetchImpl: async (url, init) => { fnCalls.push({ url, init }); return jsonResponse({ ok: true }); },
  });
  await api2.overview('s1');
  assert.equal(fnCalls[0].url, 'http://127.0.0.1:1/api/page-editor/sites/s1/overview');
  assert.equal(fnCalls[0].init.headers['x-siteforge-token'], 'dynamic-token');

  // 低层 request：DELETE 无 body 也带 JSON Content-Type；HEAD/GET 不带
  const rawCalls = [];
  const rawApi = apiMod.createPageEditorApi({
    token: 't',
    fetchImpl: async (url, init) => { rawCalls.push({ url, init }); return jsonResponse({ ok: true }); },
  });
  await rawApi.request('DELETE', '/api/page-editor/sites/s1/snapshots/x');
  await rawApi.request('HEAD', '/api/page-editor/sites/s1/overview');
  await rawApi.request('GET', '/api/page-editor/sites/s1/overview');
  assert.equal(rawCalls[0].init.method, 'DELETE');
  assert.equal(rawCalls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(rawCalls[0].init.body, undefined);
  assert.equal(rawCalls[1].init.headers['Content-Type'], undefined);
  assert.equal(rawCalls[2].init.headers['Content-Type'], undefined);
});

test('page-editor/api.js：错误映射（网络/401 SESSION_INVALID/业务码/非 JSON/中止透传）', async () => {
  let sessionInvalid = 0;
  const makeApi = (fetchImpl) => apiMod.createPageEditorApi({ token: 't', fetchImpl, onSessionInvalid: () => { sessionInvalid += 1; } });

  const net = makeApi(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(() => net.overview('s1'), (e) => e instanceof apiMod.PageEditorApiError && e.status === 0 && e.code === 'NETWORK');

  const unauthorized = makeApi(async () => jsonResponse({ error: '会话无效', code: 'SESSION_INVALID' }, { status: 401 }));
  await assert.rejects(() => unauthorized.overview('s1'), (e) => e.status === 401 && e.code === 'SESSION_INVALID' && e.message === '会话无效');
  assert.equal(sessionInvalid, 1);

  const forbidden = makeApi(async () => jsonResponse({ error: '禁止', code: 'LEVEL_READ_ONLY' }, { status: 403 }));
  await assert.rejects(() => forbidden.save('s1', {}), (e) => e.status === 403 && e.code === 'LEVEL_READ_ONLY' && e.message === '禁止');
  assert.equal(sessionInvalid, 1, '非 SESSION_INVALID 不触发回调');

  const conflict = makeApi(async () => jsonResponse({ error: '冲突', code: 'CONFLICT' }, { status: 409 }));
  await assert.rejects(() => conflict.save('s1', {}), (e) => e.status === 409 && e.code === 'CONFLICT');

  const textError = makeApi(async () => jsonResponse('Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain' } }));
  await assert.rejects(() => textError.overview('s1'), (e) => e.status === 502 && e.message === 'Bad Gateway' && e.code === '');

  const abortError = new Error('aborted');
  abortError.name = 'AbortError';
  const aborted = makeApi(async () => { throw abortError; });
  await assert.rejects(() => aborted.overview('s1', { signal: new AbortController().signal }), (e) => e === abortError && e.name === 'AbortError');

  // 未注入 fetch 且环境无 fetch（临时移除）→ FETCH_UNAVAILABLE
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const apiNoFetch = apiMod.createPageEditorApi({ token: 't' });
    await assert.rejects(() => apiNoFetch.overview('s1'), (e) => e.code === 'FETCH_UNAVAILABLE');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(typeof apiMod.pageEditorApi.overview, 'function');
});

/* ================================================================== */
/* I. editor.js 纯渲染与视图模型                                        */
/* ================================================================== */

function sampleOverview(overrides = {}) {
  return {
    ok: true,
    apiVersion: 1,
    site: { id: 'site_1', name: '示例站点' },
    projectType: 'astro',
    projectTypeLabel: 'Astro',
    supportLevel: 'L1',
    level: 'L1',
    label: '完整（内置 Astro 模板 v2）',
    reason: '',
    readOnly: false,
    contract: 'sf-contract@1',
    templateVersion: 2,
    contractEligible: true,
    contractReasons: [],
    capabilities: { blocks: true, blockEditing: true, source: true, css: true, tokens: true, preview: true, templates: true, siteInfo: true },
    warnings: [],
    duplicateBlockIds: [],
    pages: [],
    ...overrides,
  };
}

function samplePage(overrides = {}) {
  return {
    id: 'page:src/pages/index.astro',
    pageKey: 'home',
    title: '首页',
    kind: 'page',
    rel: 'src/pages/index.astro',
    shared: false,
    impact: 'page',
    blockEditing: true,
    contract: 'sf-contract@1',
    siteImport: true,
    blocks: [
      {
        blockId: 'home-hero', type: 'hero', required: false, replaceable: true, inExpression: false, nested: false,
        hideable: true, duplicate: false, group: 'index-base-static-1', parentId: null,
        protectedReasons: [], allowedOps: ['select', 'style', 'hide', 'duplicate', 'delete', 'replace'],
        fields: [{ key: 'note', editable: true }, { key: 'x', editable: false }], binds: [{ key: 'title', valid: true }], images: [],
      },
      {
        blockId: 'home-tag-cloud', type: 'tag-cloud', required: true, replaceable: false, inExpression: true, nested: false,
        hideable: true, duplicate: false, group: null, parentId: null,
        protectedReasons: ['data-sf-required', 'protected-type:tag-cloud'], allowedOps: ['select', 'style', 'hide'],
        fields: [], binds: [], images: [],
      },
      {
        blockId: 'home-prose', type: 'prose', required: true, replaceable: false, inExpression: false, nested: false,
        hideable: false, duplicate: false, group: null, parentId: null,
        protectedReasons: ['protected-type:prose'], allowedOps: ['select', 'style'], fields: [], binds: [], images: [],
      },
    ],
    warnings: [],
    ...overrides,
  };
}

test('editor.js：视图模型归一化、能力状态与页面分组（纯函数）', () => {
  const page = samplePage();
  const model = editorMod.normalizeOverviewModel(sampleOverview(), { ok: true, pages: [page, { id: 'layout:src/layouts/Base.astro', title: '共享布局（全站）', kind: 'layout', rel: 'src/layouts/Base.astro', shared: true, impact: 'site', blockEditing: true, contract: 'sf-contract@1', blocks: [], warnings: [] }] });
  assert.equal(model.site.id, 'site_1');
  assert.equal(model.level, 'L1');
  assert.equal(model.label, '完整（内置 Astro 模板 v2）');
  assert.equal(model.templateVersion, 2);
  assert.equal(model.pageCount, 2);
  assert.equal(model.pages[0].title, '首页');
  assert.equal(model.pages[0].blocks[0].protected, false);
  assert.equal(model.pages[0].blocks[1].protected, true, '缺少 protected 字段时回退为 required');
  assert.equal(model.pages[1].shared, true);
  assert.equal(model.pages[1].impact, 'site');

  // pages 响应缺失时回退 overview.pages
  const fallback = editorMod.normalizeOverviewModel(sampleOverview({ pages: [{ id: 'p1', title: 'T', kind: 'page' }] }), {});
  assert.equal(fallback.pages.length, 1);
  const broken = editorMod.normalizeOverviewModel(null, null);
  assert.equal(broken.pages.length, 0);
  assert.equal(broken.level, '');
  assert.equal(broken.templateVersion, 0);
  assert.equal(broken.contract, null);
  const weird = editorMod.normalizeOverviewModel({ level: 'L1', templateVersion: '2', contractReasons: 'oops', duplicateBlockIds: null, warnings: [] }, { pages: [{ id: 'p', title: 'T', kind: 'page', blocks: [{ blockId: 'b', type: 'hero', required: true }] }] });
  assert.equal(weird.templateVersion, 2);
  assert.deepEqual(weird.contractReasons, []);
  assert.deepEqual(weird.duplicateBlockIds, []);
  assert.equal(weird.pages[0].blocks[0].protected, true);

  const caps = editorMod.capabilityStates({ blockEditing: true, source: true, css: true });
  assert.equal(caps.length, 7);
  assert.equal(caps.find((c) => c.key === 'blockEditing').enabled, true);
  assert.equal(caps.find((c) => c.key === 'blockEditing').label, '区块可视化');
  assert.equal(caps.find((c) => c.key === 'templates').enabled, false);
  assert.equal(editorMod.capabilityStates(null).every((c) => c.enabled === false), true);

  const groups = editorMod.summarizeGroups([
    { kind: 'page-type', id: 'a' },
    { kind: 'layout', id: 'b' },
    { kind: 'page', id: 'c' },
    { kind: 'component', id: 'd' },
    { kind: 'custom', id: 'e' },
  ]);
  assert.deepEqual(groups.map((g) => g.kind), ['page', 'layout', 'page-type', 'component', 'other']);
  assert.equal(groups[0].label, '页面');
  assert.equal(groups[4].label, '其他');
  assert.deepEqual(editorMod.summarizeGroups([]), []);
  assert.equal(editorMod.EDITOR_CONCEPT, '页面编辑器');
});

test('editor.js：只读外壳渲染（就绪态）展示站点/层级/能力/页面/区块标记并正确转义', () => {
  const overview = sampleOverview({
    site: { id: 'site_1', name: '站点 <script>alert(1)</script>' },
    warnings: [{ code: 'SHARED_LAYOUT_IMPACT', message: '共享布局区块修改将影响全站所有页面' }],
    duplicateBlockIds: ['home-hero'],
  });
  const pages = [
    samplePage({
      title: '首页 <img src=x onerror=alert(1)>',
      warnings: [{ code: 'NO_CONTRACT_MARKER', message: '文件未包含 sf-contract@1 文件标记' }],
      blocks: [
        ...samplePage().blocks,
        {
          blockId: 'dup-block', type: 'hero', required: false, replaceable: false, inExpression: true, nested: true,
          hideable: false, duplicate: true, group: null, parentId: 'home-hero', protectedReasons: [], allowedOps: [],
          fields: [], binds: [], images: [{ src: '/a.png', alt: 'A', editable: true }],
        },
      ],
    }),
    { id: 'layout:src/layouts/Base.astro', title: '共享布局（全站）', kind: 'layout', rel: 'src/layouts/Base.astro', shared: true, impact: 'site', blockEditing: false, contract: null, blocks: [], warnings: [] },
  ];
  const html = editorMod.renderEditorMarkup({ status: 'ready', loading: false, overview, pages });

  // 概念与编辑工作区入口（L1 模板 v2 可编辑；工作区本身由 workspace.js 在打开页面后渲染）
  assert.ok(html.includes('页面编辑器'));
  assert.ok(html.includes('可编辑 · L1'));
  assert.ok(html.includes('编辑工作区'));
  assert.ok(html.includes('PAGE EDITOR'));
  assert.ok(html.includes('打开编辑'));
  assert.ok(html.includes('data-pe-open-page="page:src/pages/index.astro"'));
  assert.equal(html.includes('只读模式'), false, 'L1 模板 v2 不应再显示只读模式');
  assert.ok(html.includes('aria-busy="false"'));
  assert.ok(html.includes('role="status" aria-live="polite">已加载 2 个页面与布局'));
  // 站点/层级/能力
  assert.ok(html.includes('site_1'));
  assert.ok(html.includes('L1 · 完整（内置 Astro 模板 v2）'));
  assert.ok(html.includes('sf-contract@1'));
  assert.ok(html.includes('模板 v2'));
  assert.ok(html.includes('Astro'));
  assert.ok(html.includes('SHARED_LAYOUT_IMPACT'));
  assert.ok(html.includes('共享布局区块修改将影响全站所有页面'));
  assert.ok(html.includes('区块 ID 在全站重复'));
  // 能力双通道（可用 + 未开放）
  assert.ok(html.includes('区块可视化'));
  assert.ok(html.includes('主题令牌'));
  assert.ok(html.includes('（未开放）') === false, '全能力可用时不应出现未开放标记');
  // 页面列表/契约标记
  assert.ok(html.includes('共享布局'));
  assert.ok(html.includes('影响全站'));
  assert.ok(html.includes('仅当前页'));
  assert.ok(html.includes('可区块编辑'));
  assert.ok(html.includes('仅源码 / CSS'));
  assert.ok(html.includes('siteImport'));
  assert.ok(html.includes('文件未包含 sf-contract@1 文件标记'));
  assert.ok(html.includes('src/layouts/Base.astro'));
  // 区块只读细节
  assert.ok(html.includes('查看区块与契约标记（4）'));
  assert.ok(html.includes('home-hero'));
  assert.ok(html.includes('home-tag-cloud'));
  assert.ok(html.includes('受保护'));
  assert.ok(html.includes('可替换'));
  assert.ok(html.includes('表达式内'));
  assert.ok(html.includes('嵌套'));
  assert.ok(html.includes('禁止隐藏'));
  assert.ok(html.includes('重复 ID'));
  assert.ok(html.includes('字段 2'));
  assert.ok(html.includes('绑定 1'));
  assert.ok(html.includes('图片 1'));
  assert.ok(html.includes('选中 · 样式 · 显隐 · 复制 · 删除 · 替换'));
  assert.ok(html.includes('受保护原因：data-sf-required、protected-type:tag-cloud'));
  assert.equal(html.includes('aria-busy="true"'), false);

  // HTML 转义：注入的标题/站点名/警告不得作为标签出现
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
  assert.ok(html.includes('站点 &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('首页 &lt;img src=x onerror=alert(1)&gt;'));

  // 列表页不内嵌编辑控件/画布/保存/属性面板/源码编辑器（打开页面后由工作区动态挂载）
  for (const forbidden of ['<input', '<textarea', '<canvas', 'contenteditable', 'data-pe-action="save"', 'data-pe-action="edit"', 'data-pe-action="delete"', 'data-pe-action="apply"']) {
    assert.equal(html.includes(forbidden), false, `页面清单视图不应出现 ${forbidden}`);
  }
  const actions = [...html.matchAll(/data-pe-action="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(actions)].sort(), ['refresh']);

  // 局部能力：未开放能力有文字提示
  const limited = editorMod.renderEditorMarkup({
    status: 'ready', loading: false,
    overview: sampleOverview({ level: 'L1-old', supportLevel: 'L1-old', label: '降级（旧版内置模板：源码/CSS 编辑）', contract: null, templateVersion: 1, capabilities: { source: true, css: true }, readOnly: false, readOnlyNote: '' }),
    pages: [samplePage({ blockEditing: false, contract: null, blocks: [], warnings: [{ code: 'NO_CONTRACT_MARKER', message: '文件未包含 sf-contract@1 文件标记，不可区块编辑' }] })],
  });
  assert.ok(limited.includes('未检测到 sf-contract@1'));
  assert.ok(limited.includes('（未开放）'));
  assert.ok(limited.includes('L1-old · 降级（旧版内置模板：源码/CSS 编辑）'));
  assert.ok(limited.includes('仅源码 / CSS'));
  // Phase 2B-2：L1-old/L2a/L2b 提供源码/CSS 降级编辑入口（不显示只读清单提示）
  assert.ok(limited.includes('可编辑 · L1-old（源码 / CSS）'));
  assert.ok(limited.includes('data-pe-open-page='));
  assert.ok(limited.includes('旧版内置模板：仅源码与 CSS/令牌编辑'));
  assert.equal(limited.includes('只读模式'), false);
  assert.equal(limited.includes('当前层级不开放编辑工作区'), false);
  // L3 仅只读说明、L4 不支持，不出现打开编辑入口
  for (const [level, expected] of [['L3', 'L3 项目仅提供只读说明与页面清单'], ['L4', 'L4 项目不受支持']]) {
    const ro = editorMod.renderEditorMarkup({
      status: 'ready', loading: false,
      overview: sampleOverview({ level, supportLevel: level, label: level === 'L3' ? '只读（信息性）' : '不支持', contract: null, templateVersion: 0, capabilities: {}, readOnly: true, readOnlyNote: '' }),
      pages: [samplePage({ blockEditing: false, contract: null, blocks: [], warnings: [] })],
    });
    assert.ok(ro.includes('只读模式'));
    assert.ok(ro.includes(expected));
    assert.equal(ro.includes('data-pe-open-page='), false);
  }
});

test('editor.js：加载/空/错误/无页面状态与刷新中状态', () => {
  const loading = editorMod.renderEditorMarkup({ status: 'loading' });
  assert.ok(loading.includes('正在读取站点概览与页面清单'));
  assert.ok(loading.includes('role="status"'));
  assert.ok(loading.includes('class="spinner"'));
  assert.ok(loading.includes('aria-live="polite"'));
  assert.equal(loading.includes('pe-overview'), false);

  const empty = editorMod.renderEditorMarkup({ status: 'empty' });
  assert.ok(empty.includes('尚未选择站点'));
  assert.ok(empty.includes('页面编辑器'));
  assert.ok(empty.includes('data-pe-action="switch-site"'));
  assert.ok(empty.includes('href="#/dashboard"'));
  assert.equal(empty.includes('data-pe-action="refresh"'), false);

  const failed = editorMod.renderEditorMarkup({ status: 'error', error: { message: '无法连接 <本地服务> & "重试"', code: 'NETWORK' } });
  assert.ok(failed.includes('role="alert"'));
  assert.ok(failed.includes('页面编辑器加载失败'));
  assert.ok(failed.includes('&lt;本地服务&gt; &amp; &quot;重试&quot;'));
  assert.ok(failed.includes('NETWORK'));
  assert.ok(failed.includes('data-pe-action="retry"'));
  assert.ok(failed.includes('data-pe-action="switch-site"'));
  assert.equal(failed.includes('<本地服务>'), false);
  const failedNoCode = editorMod.renderEditorMarkup({ status: 'error', error: null });
  assert.ok(failedNoCode.includes('加载失败，请稍后重试'));
  assert.equal(failedNoCode.includes('错误码：'), false);

  const noPages = editorMod.renderEditorMarkup({ status: 'ready', loading: false, overview: sampleOverview(), pages: [] });
  assert.ok(noPages.includes('没有发现页面'));
  assert.ok(noPages.includes('已加载 0 个页面与布局'));

  const refreshing = editorMod.renderEditorMarkup({ status: 'ready', loading: true, overview: sampleOverview(), pages: [samplePage()] });
  assert.ok(refreshing.includes('aria-busy="true"'));
  assert.ok(refreshing.includes('刷新中…'));
  assert.ok(refreshing.includes('data-pe-action="refresh" disabled'));

  // 只读模式（L4 只读）文案
  const readOnly = editorMod.renderEditorMarkup({ status: 'ready', loading: false, overview: sampleOverview({ level: 'L4', supportLevel: 'L4', label: '不支持（只读）', readOnly: true, contract: null, templateVersion: 0, capabilities: {}, contractReasons: ['NO_CONTRACT_MARKER'], reason: '无法定位可编辑页面/样式' }), pages: [] });
  assert.ok(readOnly.includes('只读'));
  assert.ok(readOnly.includes('不读写站点文件'));
  assert.ok(readOnly.includes('NO_CONTRACT_MARKER'));
  assert.ok(readOnly.includes('无法定位可编辑页面/样式'));
});

test('editor.js：样式仅在挂载时注入；无 document 环境 mount 安全降级（不抛异常）', () => {
  const appended = [];
  const fakeDoc = {
    head: { appendChild: (el) => { appended.push(el); return el; } },
    querySelector: () => null,
    createElement: (tag) => ({
      tag, rel: '', href: '', attrs: {},
      setAttribute(name, value) { this.attrs[name] = value; },
    }),
  };
  const link = editorMod.ensureEditorStyles(fakeDoc);
  assert.equal(appended.length, 1);
  assert.equal(link.tag, 'link');
  assert.equal(link.rel, 'stylesheet');
  assert.equal(link.href, '/js/page-editor/editor.css');
  assert.equal(link.attrs['data-page-editor-style'], '1');
  // 已存在时不重复注入
  const existingDoc = { ...fakeDoc, querySelector: (sel) => (sel === 'link[data-page-editor-style]' ? {} : null) };
  assert.equal(editorMod.ensureEditorStyles(existingDoc), null);
  assert.equal(editorMod.ensureEditorStyles(null), null);

  const noop = editorMod.mount(null, {}, {});
  assert.equal(typeof noop.destroy, 'function');
  const noDom = editorMod.mount({ innerHTML: '' }, { site: null }, { name: 'page-editor' });
  assert.equal(typeof noDom.destroy, 'function');
  noDom.destroy();
});
