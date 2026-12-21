import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, stripMarkdown } from '../src/markdown.mjs';

test('渲染标题、段落、列表与代码块', () => {
  const html = renderMarkdown(`# 标题

第一段
第二行

- 项目一
- 项目二

\`\`\`js
const a = 1 < 2;
\`\`\``);
  assert.match(html, /<h1[^>]*>标题<\/h1>/);
  assert.match(html, /第一段<br>第二行/);
  assert.match(html, /<ul><li>项目一<\/li><li>项目二<\/li><\/ul>/);
  assert.match(html, /class="language-js"/);
  assert.match(html, /const a = 1 &lt; 2;/);
});

test('转义原始 HTML 与危险链接', () => {
  const html = renderMarkdown(`<script>alert(1)</script>

[点我](javascript:alert(1))

<img src=x onerror=alert(1)>`);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /href="#"/);
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /&lt;img src=x/);
});

test('图片路径重写（用于编辑器预览）', () => {
  const html = renderMarkdown('![图](/img/a.png)', { rewriteImage: (src) => `/site-assets/x${src}` });
  assert.match(html, /src="\/site-assets\/x\/img\/a.png"/);
  assert.match(html, /loading="lazy"/);
});

test('表格与引用', () => {
  const html = renderMarkdown(`> 引用内容

| A | B |
| --- | --- |
| 1 | 2 |`);
  assert.match(html, /<blockquote>.*引用内容/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>A<\/th>/);
  assert.match(html, /<td>2<\/td>/);
});

test('摘要有长度上限且去掉 Markdown 标记', () => {
  const text = stripMarkdown(`---\ntitle: x\n---\n\n# 标题\n\n**加粗**与[链接](https://x.test)内容，`.padEnd(400, '字'), 50);
  assert.ok(text.length <= 50);
  assert.ok(!text.includes('**'));
  assert.ok(!text.includes('https://'));
  assert.ok(!text.includes('title:'));
});
