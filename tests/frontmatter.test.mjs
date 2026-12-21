import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFrontmatter, composeMarkdown, normalizePostMeta, pickDateField, pickUpdatedField,
  extractSchemaKeys, formatScalar,
} from '../src/frontmatter.mjs';

test('解析常见 frontmatter 类型', () => {
  const raw = `---
title: '你好: 世界'
description: "一段摘要"
pubDate: 2026-01-02
tags: [Astro, 部署]
categories:
  - 随笔
  - 教程
pinned: true
draft: false
unknownField:
  nested: value
---

正文第一段。`;
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.has, true);
  assert.equal(parsed.data.title, '你好: 世界');
  assert.equal(parsed.data.description, '一段摘要');
  assert.equal(parsed.data.pubDate, '2026-01-02');
  assert.deepEqual(parsed.data.tags, ['Astro', '部署']);
  assert.deepEqual(parsed.data.categories, ['随笔', '教程']);
  assert.equal(parsed.data.pinned, true);
  assert.equal(parsed.data.draft, false);
  assert.equal(parsed.body.trim(), '正文第一段。');
  assert.equal(parsed.entries.length, 8);
});

test('未知字段原样保留，业务字段被更新', () => {
  const oldRaw = `---
title: 旧标题
description: 旧摘要
date: 2025-12-01
tags: [a]
cover: /img/a.png
custom:
  foo: bar
series: 系列
---

旧正文`;

  const parsed = parseFrontmatter(oldRaw);
  const fields = {
    dateField: 'date',
    updatedField: '',
    supported: { description: true, tags: true, categories: true, pinned: true, draft: true, cover: true },
  };
  const managed = new Set(['title', 'description', 'date', 'categories', 'tags', 'pinned', 'draft', 'cover']);
  const text = composeMarkdown({
    data: { title: '新标题', description: '新摘要', date: '2026-02-03', tags: ['x', 'y'], categories: [], pinned: false, draft: false, cover: '/img/b.png' },
    body: '新正文',
    extraEntries: parsed.entries,
    managedKeys: managed,
    fields,
  });
  const next = parseFrontmatter(text);
  assert.equal(next.data.title, '新标题');
  assert.equal(next.data.description, '新摘要');
  assert.equal(next.data.date, '2026-02-03');
  assert.deepEqual(next.data.tags, ['x', 'y']);
  assert.equal(next.data.cover, '/img/b.png');
  // 嵌套对象不参与编辑，但原始文本必须逐字保留
  assert.ok(text.includes('custom:\n  foo: bar'));
  assert.ok(text.includes('series: 系列'));
  assert.ok(!text.includes('pinned:'));
});

test('字段探测与 schema 解析', () => {
  const schema = `
    schema: z.object({
      title: z.string(),
      pubDate: z.coerce.date(),
      modified: z.coerce.date().optional(),
      tags: z.array(z.string()),
    }),
  `;
  const keys = extractSchemaKeys(schema);
  assert.ok(keys.has('pubDate'));
  assert.ok(keys.has('tags'));
  assert.equal(pickDateField(keys, schema), 'pubDate');
  assert.equal(pickUpdatedField(keys, schema), 'modified');
  assert.equal(pickDateField(new Set(['date']), ''), 'date');
});

test('标题中的特殊字符会被安全引用', () => {
  const text = composeMarkdown({
    data: { title: 'a: b # c', description: '', date: '2026-01-01', tags: ['x:y'], categories: [] },
    body: '',
    extraEntries: [],
    managedKeys: new Set(['title', 'description', 'pubDate', 'categories', 'tags']),
    fields: { dateField: 'pubDate', supported: {} },
  });
  const parsed = parseFrontmatter(text);
  assert.equal(parsed.data.title, 'a: b # c');
  assert.deepEqual(parsed.data.tags, ['x:y']);
});

test('normalizePostMeta 兼容 date / summary 等别名', () => {
  const meta = normalizePostMeta(
    { title: 'T', summary: 'S', date: '2026/3/4', tags: 'a, b' },
    { dateField: 'date', updatedField: '' },
  );
  assert.equal(meta.description, 'S');
  assert.equal(meta.date, '2026-03-04');
  assert.deepEqual(meta.tags, ['a', 'b']);
});

test('标量格式化对数字/日期/布尔加引号', () => {
  assert.equal(formatScalar('2026-01-01'), "'2026-01-01'");
  assert.equal(formatScalar('123'), "'123'");
  assert.equal(formatScalar('true'), "'true'");
  assert.equal(formatScalar('普通文本'), '普通文本');
  assert.equal(formatScalar("it's"), "it's");
});
