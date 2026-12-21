import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { templateById, publicTemplates } from '../src/templates.mjs';
import { createSiteFromTemplate } from '../src/projects.mjs';
import * as backendContract from '../src/page-editor/contract.mjs';
import * as managed from '../src/page-editor/managed-css.mjs';
import * as policy from '../src/page-editor/policy.mjs';
import * as feContract from '../public/js/page-editor/contract.js';
import { sha256Hex } from '../public/js/page-editor/hash.js';

/* ------------------------------------------------------------------ */
/* 测试辅助                                                            */
/* ------------------------------------------------------------------ */

const TARGET_FILES = [
  'src/layouts/Base.astro',
  'src/pages/index.astro',
  'src/pages/posts/index.astro',
  'src/pages/posts/[...slug].astro',
  'src/pages/tags/[...tag].astro',
  'src/pages/about.astro',
  'src/pages/404.astro',
];

const BASE_ACTIONS = ['select', 'style'];

/** 技术方案 §3.2.4 操作矩阵（模板 v2 实际标注的定稿口径） */
const EXPECTED_BLOCKS = {
  'src/layouts/Base.astro': [
    { blockId: 'layout-site-header', type: 'site-header', required: true, replaceable: false, inExpression: false, nested: true, hideable: false, ops: BASE_ACTIONS, parentId: null },
    { blockId: 'layout-site-nav', type: 'site-nav', required: true, replaceable: false, inExpression: false, nested: true, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: 'layout-site-header' },
    { blockId: 'layout-main', type: 'main', required: true, replaceable: false, inExpression: false, nested: false, hideable: false, ops: BASE_ACTIONS, parentId: null },
    { blockId: 'layout-site-footer', type: 'site-footer', required: true, replaceable: false, inExpression: false, nested: false, hideable: false, ops: BASE_ACTIONS, parentId: null },
  ],
  'src/pages/index.astro': [
    { blockId: 'home-hero', type: 'hero', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
    { blockId: 'home-tag-cloud', type: 'tag-cloud', required: true, replaceable: false, inExpression: true, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: null },
    { blockId: 'home-section-head', type: 'section-head', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
    { blockId: 'home-post-list', type: 'post-list', required: true, replaceable: false, inExpression: true, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: null },
  ],
  'src/pages/posts/index.astro': [
    { blockId: 'posts-page-head', type: 'page-head', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
    { blockId: 'posts-post-list', type: 'post-list', required: true, replaceable: false, inExpression: true, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: null },
  ],
  'src/pages/posts/[...slug].astro': [
    { blockId: 'article-head', type: 'article-head', required: true, replaceable: false, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: null },
    { blockId: 'article-prose', type: 'prose', required: true, replaceable: false, inExpression: false, nested: false, hideable: false, ops: BASE_ACTIONS, parentId: null },
    { blockId: 'article-foot', type: 'article-foot', required: false, replaceable: false, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete'], parentId: null },
  ],
  'src/pages/tags/[...tag].astro': [
    { blockId: 'tags-page-head', type: 'page-head', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
    { blockId: 'tags-post-list', type: 'post-list', required: true, replaceable: false, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide'], parentId: null },
  ],
  'src/pages/about.astro': [
    { blockId: 'about-card', type: 'about-card', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
  ],
  'src/pages/404.astro': [
    { blockId: 'notfound-hero', type: 'hero', required: false, replaceable: true, inExpression: false, nested: false, hideable: true, ops: [...BASE_ACTIONS, 'hide', 'duplicate', 'delete', 'replace'], parentId: null },
  ],
};

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tpl-v2-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function templateFiles() {
  return templateById('astro-journal').files({
    title: '模板测试', author: '作者', siteUrl: 'https://example.test', slug: 'tpl-test', description: '摘要',
  });
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function makeSiteRecord(root, overrides = {}) {
  return {
    id: 'site_test_v2',
    name: '模板测试',
    path: root,
    templateId: 'astro-journal',
    brandFile: 'src/data/site.json',
    outDir: 'dist',
    contentDir: 'src/content/posts',
    ...overrides,
  };
}

function snapshotHashes(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(root, full).replaceAll('\\', '/')] = sha256Hex(fs.readFileSync(full));
    }
  };
  walk(root);
  return out;
}

function blockSummary(block) {
  return {
    blockId: block.blockId,
    type: block.type,
    required: block.required,
    replaceable: block.replaceable,
    inExpression: block.inExpression,
    nested: block.nested,
    hideable: block.hideable,
    allowedOps: block.allowedOps,
    parentId: block.parentId,
    duplicate: block.duplicate,
  };
}

/* ------------------------------------------------------------------ */
/* 1. 模板元数据与创建接口                                              */
/* ------------------------------------------------------------------ */

test('模板元数据：templateVersion=2，publicTemplates 暴露版本且不泄露 files 函数', () => {
  const tpl = templateById('astro-journal');
  assert.equal(tpl.templateVersion, 2);
  const pub = publicTemplates();
  const entry = pub.find((item) => item.id === 'astro-journal');
  assert.equal(entry.templateVersion, 2);
  assert.equal(entry.files, undefined);
  assert.equal(typeof tpl.files, 'function');
});

test('createSiteFromTemplate：接口不变，写入 v2 模板文件（含 sf-custom.css；不新增图片资产）', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'my-blog');
    const site = await createSiteFromTemplate({
      templateId: 'astro-journal', dir, name: '测试博客', title: '测试标题', description: '测试摘要', author: '测试作者',
    });
    // 返回记录的关键接口字段保持
    assert.equal(site.name, '测试博客');
    assert.equal(site.templateId, 'astro-journal');
    assert.equal(site.brandFile, 'src/data/site.json');
    assert.equal(site.contentDir, 'src/content/posts');
    assert.equal(site.outDir, 'dist');
    assert.equal(path.resolve(site.path), path.resolve(dir));

    for (const rel of [
      'package.json', 'astro.config.mjs', 'src/data/site.json', 'src/content.config.ts',
      'src/pages/index.astro', 'src/pages/posts/[...slug].astro', 'src/pages/posts/index.astro',
      'src/pages/tags/[...tag].astro', 'src/pages/about.astro', 'src/pages/404.astro',
      'src/layouts/Base.astro', 'src/styles/global.css', 'src/styles/sf-custom.css',
      'src/content/posts/welcome.md', 'public/favicon.svg', '.gitignore',
    ]) {
      assert.ok(fs.existsSync(path.join(dir, rel)), `缺少模板文件 ${rel}`);
    }
    // 模板 v2 遵守“仅标记”口径：不新增图片元素/资产（data-sf-image 可编辑样例由 L2a 与前端契约测试覆盖）
    assert.equal(fs.existsSync(path.join(dir, 'public/author.svg')), false);
    assert.equal(fs.existsSync(path.join(dir, 'public/img')), false);

    const siteJson = JSON.parse(fs.readFileSync(path.join(dir, 'src/data/site.json'), 'utf8'));
    assert.equal(siteJson.title, '测试标题');
    assert.equal(siteJson.description, '测试摘要');
    assert.equal(siteJson.author, '测试作者');
    // createSiteFromTemplate 以 title 作为品牌名（旧行为保持）
    assert.equal(siteJson.brand, '测试标题');
    assert.ok(Array.isArray(siteJson.nav) && siteJson.nav.length >= 3);
    assert.equal(siteJson.url, 'https://example.com');

    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.match(pkg.dependencies.astro, /^\^5/);
    assert.equal(pkg.type, 'module');
  });
});

test('createSiteFromTemplate：已存在的非空目录仍被拒绝（旧行为不变）', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'occupied');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'old site file');
    await assert.rejects(
      () => createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S' }),
      (error) => error.status === 409,
    );
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'old site file');
    assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 文件标记与 frontmatter                                            */
/* ------------------------------------------------------------------ */

test('文件标记：7 个目标页面/布局都在 frontmatter 之后正文顶部且仅一次含 <!-- sf-contract:1 -->', () => {
  const files = templateFiles();
  for (const rel of TARGET_FILES) {
    const content = files[rel];
    assert.ok(content, `缺少 ${rel}`);
    const occurrences = content.match(/<!--\s*sf-contract:1\s*-->/g) || [];
    assert.equal(occurrences.length, 1, `${rel} 应恰好有一个文件标记`);
    const fm = backendContract.findFrontmatterSpan(content);
    assert.ok(fm && !fm.unterminated, `${rel} 应有完整 frontmatter`);
    const markerIndex = content.indexOf('<!-- sf-contract:1 -->');
    assert.ok(markerIndex >= fm.end, `${rel} 文件标记应在 frontmatter 之后`);
    const between = content.slice(fm.end, markerIndex);
    assert.match(between, /^\s*$/, `${rel} 文件标记应位于正文最前（frontmatter 与标记之间只允许空白）`);
    // 标记之后紧跟页面/布局主体（<Base 或 <!doctype）
    const after = content.slice(markerIndex + '<!-- sf-contract:1 -->'.length).trimStart();
    assert.ok(/^(<Base\b|<!doctype\s+html>)/i.test(after), `${rel} 标记后应为页面/布局主体`);
    // 标记作为 HTML 注释不会被当作元素
    const parsed = backendContract.parseContractSource(rel, content);
    assert.equal(parsed.hasMarker, true);
    assert.equal(parsed.contract, 'sf-contract@1');
    assert.deepEqual(parsed.errors, []);
  }
});

test('frontmatter 保持：Base 仍从 brandFile 导入 site、引入 global.css 与 sf-custom.css', () => {
  const files = templateFiles();
  const base = files['src/layouts/Base.astro'];
  assert.match(base, /import site from '\.\.\/data\/site\.json';/);
  assert.match(base, /import '\.\.\/styles\/global\.css';/);
  assert.match(base, /import '\.\.\/styles\/sf-custom\.css';/);
  assert.ok(base.indexOf("import '../styles/global.css';") < base.indexOf("import '../styles/sf-custom.css';"));
  assert.equal(backendContract.detectSiteImport('src/layouts/Base.astro', base, 'src/data/site.json'), true);
  // 首页与关于页也导入 site；列表/标签/文章/404 不导入（B-04 目标场景，不强行补 import）
  assert.equal(backendContract.detectSiteImport('src/pages/index.astro', files['src/pages/index.astro']), true);
  assert.equal(backendContract.detectSiteImport('src/pages/about.astro', files['src/pages/about.astro']), true);
  for (const rel of ['src/pages/posts/index.astro', 'src/pages/posts/[...slug].astro', 'src/pages/tags/[...tag].astro', 'src/pages/404.astro']) {
    assert.equal(backendContract.detectSiteImport(rel, files[rel]), false, `${rel} 不应误报 siteImport`);
  }
});

/* ------------------------------------------------------------------ */
/* 3. 托管 CSS 与强制隐藏规则                                          */
/* ------------------------------------------------------------------ */

test('托管 CSS：sf-custom.css 与后端 defaultManagedCss() 逐字节一致且三段完整', () => {
  const files = templateFiles();
  const css = files['src/styles/sf-custom.css'];
  assert.equal(css, managed.defaultManagedCss());
  assert.ok(css.includes(managed.SF_BASE_START));
  assert.ok(css.includes(managed.SF_BASE_END));
  assert.ok(css.includes(managed.SF_BLOCKS_START));
  assert.ok(css.includes(managed.SF_BLOCKS_END));
  assert.ok(css.includes(managed.SF_THEME_START));
  assert.ok(css.includes(managed.SF_THEME_END));
  assert.ok(css.includes(managed.SF_BASE_RULE));
  assert.ok(css.includes('[data-sf-block][hidden] { display: none !important; }'));
  const parsed = managed.parseManagedCss(css);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.broken, false);
  for (const name of ['base', 'blocks', 'theme']) assert.ok(parsed.sections[name], `缺少托管段 sf:${name}`);
  assert.ok(parsed.sections.base.content.includes(managed.SF_BASE_RULE));
  // 规范化应幂等（新建站点直接通过服务端 ensureManagedCss 校验，不产生额外改动）
  assert.equal(managed.ensureManagedCss(css), css);
  // 模板自身不携带区块样式或主题规则（空托管段）
  assert.equal(managed.extractBlockStyles(parsed.sections.blocks.content).length ?? 0, 0);
  assert.equal(parsed.sections.theme.content.trim(), '');
});

test('显隐强制规则：global.css 同样包含 [data-sf-block][hidden] 强制隐藏规则，主题令牌不变', () => {
  const files = templateFiles();
  const globalCss = files['src/styles/global.css'];
  assert.ok(globalCss.includes('[data-sf-block][hidden] { display: none !important; }'));
  assert.ok(globalCss.includes(':root {'));
  assert.ok(globalCss.includes("html[data-theme='dark'] {"));
  for (const token of ['--bg', '--paper', '--ink', '--muted', '--faint', '--line', '--line-strong', '--accent', '--accent-soft', '--shadow', '--serif', '--sans', '--mono']) {
    assert.ok(globalCss.includes(`${token}:`), `global.css 缺少令牌 ${token}`);
  }
  const tokens = managed.parseTokens(globalCss);
  assert.deepEqual(tokens.errors, []);
  assert.ok(Object.keys(tokens.light).length >= 10);
  assert.ok(Object.keys(tokens.dark).length >= 10);
  assert.ok(tokens.light['--accent']);
  assert.ok(tokens.dark['--accent']);
});

/* ------------------------------------------------------------------ */
/* 4. 区块 ID、命名规则与全站唯一性                                     */
/* ------------------------------------------------------------------ */

test('区块 ID：每个目标文件的区块集合、类型、保护/可替换/表达式/嵌套/隐藏与操作矩阵符合 §3.2.4', () => {
  const files = templateFiles();
  for (const rel of TARGET_FILES) {
    const parsed = backendContract.parseContractSource(rel, files[rel]);
    const expected = EXPECTED_BLOCKS[rel];
    assert.equal(parsed.blocks.length, expected.length, `${rel} 区块数量不一致`);
    expected.forEach((exp, index) => {
      const actual = parsed.blocks[index];
      assert.deepEqual(blockSummary(actual), {
        blockId: exp.blockId, type: exp.type, required: exp.required, replaceable: exp.replaceable,
        inExpression: exp.inExpression, nested: exp.nested, hideable: exp.hideable,
        allowedOps: exp.ops, parentId: exp.parentId, duplicate: false,
      }, `${rel} 区块 ${exp.blockId} 矩阵不一致`);
      assert.ok(actual.start < actual.end);
      assert.ok(actual.openTag.startsWith(`<${actual.openTag.slice(1).split(/[\s>]/)[0]}`));
    });
    assert.deepEqual(parsed.duplicateIds, []);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.warnings, []);
  }
});

test('区块 ID 命名规则：<pageKey>-<type>，type 以 pageKey- 开头时前缀合并；全站唯一', () => {
  const files = templateFiles();
  const idToFile = new Map();
  for (const rel of TARGET_FILES) {
    const parsed = backendContract.parseContractSource(rel, files[rel]);
    for (const block of parsed.blocks) {
      assert.equal(backendContract.BLOCK_ID_RE.test(block.blockId), true, `非法 ID ${block.blockId}`);
      assert.equal(idToFile.has(block.blockId), false, `区块 ID 跨文件重复：${block.blockId}`);
      idToFile.set(block.blockId, rel);
    }
  }
  assert.equal(idToFile.get('about-card'), 'src/pages/about.astro');
  assert.equal(idToFile.get('article-head'), 'src/pages/posts/[...slug].astro');
  assert.equal(idToFile.get('article-prose'), 'src/pages/posts/[...slug].astro');
  assert.equal(idToFile.get('article-foot'), 'src/pages/posts/[...slug].astro');
  assert.equal(idToFile.get('posts-post-list'), 'src/pages/posts/index.astro');
  assert.equal(idToFile.get('tags-post-list'), 'src/pages/tags/[...tag].astro');
  assert.equal(idToFile.get('home-hero'), 'src/pages/index.astro');
  assert.equal(idToFile.get('notfound-hero'), 'src/pages/404.astro');
  assert.equal(idToFile.has('home-hero-2'), false);
  // 后端全站校验通过
  const check = backendContract.validateContract({
    files: TARGET_FILES.map((rel) => ({ rel, content: files[rel] })),
    brandFile: 'src/data/site.json',
  });
  assert.deepEqual(check, { ok: true, errors: [], duplicateIds: [] });
  // 前端分配规则单测
  assert.equal(feContract.blockIdBase({ pageKey: 'about', type: 'about-card' }), 'about-card');
  assert.equal(feContract.blockIdBase({ pageKey: 'article', type: 'article-head' }), 'article-head');
  assert.equal(feContract.blockIdBase({ pageKey: 'posts', type: 'post-list' }), 'posts-post-list');
  assert.equal(feContract.blockIdBase({ pageKey: 'home', type: 'hero' }), 'home-hero');
  assert.equal(feContract.blockIdBase({ pageKey: 'layout', type: 'site-header' }), 'layout-site-header');
  const used = new Set(['about-card']);
  assert.equal(feContract.allocateBlockId({ pageKey: 'about', type: 'about-card', usedIds: used }), 'about-card-2');
  used.add('about-card-2');
  assert.equal(feContract.allocateBlockId({ pageKey: 'about', type: 'about-card', usedIds: used }), 'about-card-3');
});

test('受保护区块原因与可替换边界：required/类型/Content/slot；replaceable 仅静态显式标注', () => {
  const files = templateFiles();
  const base = backendContract.parseContractSource('src/layouts/Base.astro', files['src/layouts/Base.astro']);
  const byId = new Map(base.blocks.map((block) => [block.blockId, block]));
  assert.deepEqual(byId.get('layout-site-header').protectedReasons, ['data-sf-required', 'protected-type:site-header']);
  assert.deepEqual(byId.get('layout-site-nav').protectedReasons, ['data-sf-required', 'protected-type:site-nav']);
  assert.ok(byId.get('layout-main').protectedReasons.includes('contains-slot'));
  assert.ok(byId.get('layout-main').protectedReasons.includes('protected-type:main'));

  const article = backendContract.parseContractSource('src/pages/posts/[...slug].astro', files['src/pages/posts/[...slug].astro']);
  const articleById = new Map(article.blocks.map((block) => [block.blockId, block]));
  assert.ok(articleById.get('article-prose').protectedReasons.includes('contains-Content'));
  assert.deepEqual(articleById.get('article-prose').allowedOps, ['select', 'style']);
  assert.equal(articleById.get('article-prose').hideable, false);
  assert.equal(articleById.get('article-head').hideable, true);
  assert.equal(articleById.get('article-foot').replaceable, false);
  assert.equal(articleById.get('article-foot').replaceableDeclared, false);

  for (const rel of TARGET_FILES) {
    const parsed = backendContract.parseContractSource(rel, files[rel]);
    for (const block of parsed.blocks) {
      if (block.replaceable) {
        assert.equal(block.replaceableDeclared, true);
        assert.equal(block.protected, false);
        assert.equal(block.inExpression, false);
        assert.equal(block.nested, false);
      }
      if (block.protected) {
        assert.ok(block.protectedReasons.length > 0);
        assert.equal(block.allowedOps.includes('delete'), false);
        assert.equal(block.allowedOps.includes('duplicate'), false);
        assert.equal(block.allowedOps.includes('replace'), false);
      }
      if (block.declaredRequired) assert.equal(block.required, true);
    }
  }
  // 可替换清单与技术方案 §3.2.3 一致
  const replaceable = TARGET_FILES.flatMap((rel) => backendContract.parseContractSource(rel, files[rel]).blocks
    .filter((block) => block.replaceable).map((block) => block.blockId)).sort();
  assert.deepEqual(replaceable, ['about-card', 'home-hero', 'home-section-head', 'notfound-hero', 'posts-page-head', 'tags-page-head']);
});

/* ------------------------------------------------------------------ */
/* 5. 字段 / 绑定 / 图片标记                                            */
/* ------------------------------------------------------------------ */

test('字段、绑定与图片：首批标注、可编辑性与文本区间正确（模板仅标记、不新增 <img>）', () => {
  const files = templateFiles();
  const index = backendContract.parseContractSource('src/pages/index.astro', files['src/pages/index.astro']);
  assert.deepEqual(index.fields.map((field) => ({ key: field.key, editable: field.editable, reason: field.reason, blockId: field.blockId, text: field.text })),
    [{ key: 'section-head-more', editable: true, reason: '', blockId: 'home-section-head', text: '全部文章 →' }]);
  assert.deepEqual(index.binds.map((bind) => ({ key: bind.key, valid: bind.valid, reason: bind.reason, blockId: bind.blockId })),
    [
      { key: 'author', valid: true, reason: 'ok', blockId: 'home-hero' },
      { key: 'title', valid: true, reason: 'ok', blockId: 'home-hero' },
      { key: 'description', valid: true, reason: 'ok', blockId: 'home-hero' },
    ]);
  // hero-eyebrow 内唯一的额外元素是 <span data-sf-bind="author">
  assert.match(files['src/pages/index.astro'], /<span class="hero-eyebrow"><span data-sf-bind="author">\{site\.author\}<\/span> · 个人站点<\/span>/);

  const posts = backendContract.parseContractSource('src/pages/posts/index.astro', files['src/pages/posts/index.astro']);
  assert.deepEqual(posts.fields.map((field) => [field.key, field.editable, field.text, field.blockId]), [['posts-title', true, '文章', 'posts-page-head']]);

  const about = backendContract.parseContractSource('src/pages/about.astro', files['src/pages/about.astro']);
  assert.deepEqual(about.fields.map((field) => [field.key, field.editable, field.text, field.blockId]), [['about-title', true, '关于', 'about-card']]);
  assert.deepEqual(about.binds.map((bind) => [bind.key, bind.valid, bind.blockId]), [['description', true, 'about-card']]);
  // 内置模板 v2 不新增图片元素：about.astro 保持原有结构（无 <img>/data-sf-image）
  assert.deepEqual(about.images, []);
  assert.equal(/<img\b/.test(files['src/pages/about.astro']), false);
  assert.equal(/data-sf-image/.test(files['src/pages/about.astro']), false);

  const notFound = backendContract.parseContractSource('src/pages/404.astro', files['src/pages/404.astro']);
  assert.deepEqual(notFound.fields.map((field) => [field.key, field.editable, field.text, field.blockId]), [
    ['notfound-eyebrow', true, '404', 'notfound-hero'],
    ['notfound-title', true, '这一页走丢了', 'notfound-hero'],
  ]);

  const base = backendContract.parseContractSource('src/layouts/Base.astro', files['src/layouts/Base.astro']);
  assert.deepEqual(base.binds.map((bind) => [bind.key, bind.valid, bind.blockId]), [
    ['title', true, 'layout-site-header'],
    ['footer', true, 'layout-site-footer'],
  ]);

  // 所有模板中的标记字段/绑定/图片均合法可编辑
  for (const rel of TARGET_FILES) {
    const parsed = backendContract.parseContractSource(rel, files[rel]);
    for (const field of parsed.fields) assert.equal(field.editable, true, `${rel} 字段 ${field.key} 应可编辑`);
    for (const bind of parsed.binds) assert.equal(bind.valid, true, `${rel} 绑定 ${bind.key} 应有效`);
    for (const image of parsed.images) assert.equal(image.editable, true, `${rel} 图片应可编辑`);
  }
});

test('模板仍保持原有功能结构：动态表达式、Content、about 列表、主题切换脚本与文章示例', () => {
  const files = templateFiles();
  assert.match(files['src/pages/index.astro'], /\{tags\.length > 0 && \(/);
  assert.match(files['src/pages/index.astro'], /\{latest\.length === 0 \? \(/);
  assert.match(files['src/pages/index.astro'], /\{pinned\.length \? '置顶与最新' : '最新文章'\}/);
  assert.match(files['src/pages/posts/index.astro'], /\{posts\.length === 0 \? \(/);
  assert.match(files['src/pages/posts/[...slug].astro'], /<Content \/>/);
  assert.match(files['src/pages/posts/[...slug].astro'], /\{prev && <a href=\{withBase\('\/posts\/' \+ prev\.id \+ '\/'\)\}>上一篇：\{prev\.data\.title\}<\/a>\}/);
  assert.match(files['src/pages/tags/[...tag].astro'], /posts\.map\(\(post\) => \(/);
  assert.match(files['src/pages/about.astro'], /\{\(site\.about \|\| \[\]\)\.map\(\(paragraph\) => <p>\{paragraph\}<\/p>\)\}/);
  assert.match(files['src/pages/404.astro'], /回到 <a href=\{withBase\('\/'\)\}>首页<\/a> 继续阅读吧。/);
  const base = files['src/layouts/Base.astro'];
  assert.match(base, /<title>\{pageTitle\}<\/title>/);
  assert.match(base, /<main class="site-main" data-sf-block="layout-main" data-sf-block-type="main" data-sf-required>\s*<slot \/>\s*<\/main>/);
  assert.match(base, /localStorage\.getItem\('theme'\)/);
  assert.match(base, /document\.querySelector\('\.theme-toggle'\)/);
  assert.ok(files['src/content/posts/welcome.md'].startsWith('---\n'));
  assert.match(files['src/data/site.json'], /"about": \[/);
  // 模板 v2 仅追加标记属性（+ hero-eyebrow 内 span 与隐藏规则/README），不新增图片元素或资产
  assert.equal(files['public/author.svg'], undefined);
  assert.equal(/author\.svg|about-portrait/.test(files['src/pages/about.astro'] + files['src/styles/global.css']), false);
});

/* ------------------------------------------------------------------ */
/* 6. 与后端 contract / policy 一致性                                   */
/* ------------------------------------------------------------------ */

test('前后端契约解析一致：模板 v2 的 7 个文件 parseContractSource 输出逐字段相同', () => {
  const files = templateFiles();
  for (const rel of TARGET_FILES) {
    const backend = backendContract.parseContractSource(rel, files[rel]);
    const frontend = feContract.parseContractSource(rel, files[rel]);
    assert.deepEqual(
      JSON.parse(JSON.stringify(frontend)),
      JSON.parse(JSON.stringify(backend)),
      `${rel} 前后端解析结果不一致`,
    );
  }
  // 全站校验结果一致
  const input = {
    files: TARGET_FILES.map((rel) => ({ rel, content: files[rel] })),
    existing: [],
    brandFile: 'src/data/site.json',
  };
  assert.deepEqual(feContract.validateContract(input), backendContract.validateContract(input));
  // 加入重复 ID 时前后端一致拒绝
  const dupInput = {
    files: [
      { rel: 'src/pages/index.astro', content: files['src/pages/index.astro'] },
      { rel: 'src/pages/404.astro', content: files['src/pages/404.astro'].replace('data-sf-block="notfound-hero"', 'data-sf-block="home-hero"') },
    ],
    existing: [],
  };
  const beDup = backendContract.validateContract(dupInput);
  const feDup = feContract.validateContract(dupInput);
  assert.equal(beDup.ok, false);
  assert.deepEqual(feDup, beDup);
  assert.ok(feDup.duplicateIds.includes('home-hero'));
});

test('policy.analyzeSite：新建站点识别为 L1 / 模板 v2 / sf-contract@1，能力全开且无重复 ID', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: '策略测试', title: '策略测试', author: '作者' });
    const before = snapshotHashes(dir);
    const site = makeSiteRecord(dir);
    const analysis = policy.analyzeSite(site);
    assert.equal(analysis.projectType, 'astro');
    assert.equal(analysis.level, 'L1');
    assert.equal(analysis.supportLevel, 'L1');
    assert.equal(analysis.templateVersion, 2);
    assert.equal(analysis.contract, 'sf-contract@1');
    assert.equal(analysis.contractEligible, true);
    assert.equal(analysis.readOnly, false);
    assert.deepEqual(analysis.contractReasons, []);
    assert.deepEqual(analysis.duplicateBlockIds, []);
    assert.deepEqual(analysis.capabilities, {
      blocks: true, blockEditing: true, source: true, css: true, tokens: true, preview: true, templates: true, siteInfo: true,
    });
    // 仅共享布局影响提醒，无其它 warning
    assert.deepEqual(analysis.warnings.map((warning) => warning.code), ['SHARED_LAYOUT_IMPACT']);

    const pageEntries = analysis.pages;
    const byId = new Map(pageEntries.map((page) => [page.id, page]));
    for (const rel of TARGET_FILES) {
      const isLayout = rel.startsWith('src/layouts/');
      const id = `${isLayout ? 'layout' : 'page'}:${rel}`;
      const entry = byId.get(id);
      assert.ok(entry, `页面清单缺少 ${id}`);
      assert.equal(entry.blockEditing, true, `${id} 应可区块编辑`);
      assert.equal(entry.contract, 'sf-contract@1');
      assert.deepEqual(entry.blocks.map((block) => block.blockId), EXPECTED_BLOCKS[rel].map((block) => block.blockId));
    }
    const layoutEntry = byId.get('layout:src/layouts/Base.astro');
    assert.equal(layoutEntry.shared, true);
    assert.equal(layoutEntry.impact, 'site');
    assert.equal(layoutEntry.kind, 'layout');
    for (const pageKey of ['article', 'tags', 'posts']) {
      const pageType = byId.get(`page-type:${pageKey}`);
      assert.ok(pageType, `缺少页面类型 page-type:${pageKey}`);
      assert.equal(pageType.shared, true);
      assert.equal(pageType.impact, 'site');
      assert.equal(pageType.blockEditing, true);
      assert.ok(pageType.files.includes('src/layouts/Base.astro'));
    }
    assert.equal(byId.get('page-type:article').files.includes('src/pages/posts/[...slug].astro'), true);
    assert.equal(byId.get('page-type:posts').files.includes('src/pages/posts/index.astro'), true);
    assert.equal(byId.get('page-type:tags').files.includes('src/pages/tags/[...tag].astro'), true);

    // 可编辑文件：global.css（令牌）、sf-custom.css（托管，存在）、site.json（品牌）
    const editable = new Map(analysis.editableFiles.map((file) => [file.rel, file]));
    assert.equal(editable.get('src/styles/global.css').tokens, true);
    assert.equal(editable.get('src/styles/sf-custom.css').managed, true);
    assert.equal(editable.get('src/styles/sf-custom.css').exists, true);
    assert.equal(editable.get('src/data/site.json').kind, 'brand');

    // 白名单：L1 允许页面/布局 .astro、global.css、sf-custom.css、site.json；禁止配置/依赖文件
    const p = analysis.policy;
    assert.equal(p.classify('src/pages/index.astro').allowed, true);
    assert.equal(p.classify('src/layouts/Base.astro').allowed, true);
    assert.equal(p.classify('src/styles/sf-custom.css').managed, true);
    assert.equal(p.classify('src/styles/global.css').tokens, true);
    assert.equal(p.classify('src/data/site.json').kind, 'brand');
    assert.equal(p.classify('package.json').allowed, false);
    assert.equal(p.classify('astro.config.mjs').allowed, false);
    assert.equal(p.classify('src/content/posts/welcome.md').allowed, false);
    assert.equal(p.classify('public/author.svg').allowed, false);

    // analyzeSite 为只读：站点全部文件哈希不变
    assert.deepEqual(snapshotHashes(dir), before);
  });
});

/* ------------------------------------------------------------------ */
/* 7. 旧站点（L1-old）不受影响                                          */
/* ------------------------------------------------------------------ */

function toLegacyV1Content(rel, content) {
  let out = content
    .replace(/^<!-- sf-contract:1 -->\r?\n/m, '')
    .replace(/\sdata-sf-[a-z-]+(?:="[^"]*")?/g, '')
    .replace(/\sdata-sf-required(?=[\s>])/g, '')
    .replace(/\sdata-sf-replaceable(?=[\s>])/g, '');
  if (rel === 'src/layouts/Base.astro') out = out.replace("import '../styles/sf-custom.css';\n", '');
  if (rel === 'src/styles/global.css') out = out.replace('/* 页面编辑器：区块显隐强制规则（与 sf-custom.css 的 sf:base 一致，模板自身也生效） */\n[data-sf-block][hidden] { display: none !important; }\n\n', '');
  return out;
}

test('旧站点（无 sf-contract 文件标记）仍识别为 L1-old 只读降级，且文件不被改写', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'legacy-site');
    const v2 = templateFiles();
    const legacy = {};
    for (const [rel, content] of Object.entries(v2)) {
      if (rel === 'src/styles/sf-custom.css') continue;
      legacy[rel] = TARGET_FILES.includes(rel) || rel === 'src/styles/global.css' ? toLegacyV1Content(rel, content) : content;
    }
    // 旧站点上不应残留任何 v2 标记或 sf-custom 引用
    for (const rel of TARGET_FILES) {
      assert.equal(/<!--\s*sf-contract:1\s*-->/.test(legacy[rel]), false, `${rel} 仍残留文件标记`);
      assert.equal(/data-sf-/.test(legacy[rel]), false, `${rel} 仍残留 data-sf-* 属性`);
    }
    assert.equal(legacy['src/layouts/Base.astro'].includes('sf-custom.css'), false);
    writeFiles(dir, legacy);
    const before = snapshotHashes(dir);
    const site = makeSiteRecord(dir, { id: 'site_legacy', name: '旧站点' });
    const analysis = policy.analyzeSite(site);
    assert.equal(analysis.projectType, 'astro');
    assert.equal(analysis.level, 'L1-old');
    assert.equal(analysis.templateVersion, 1);
    assert.equal(analysis.contract, null);
    assert.equal(analysis.contractEligible, false);
    assert.equal(analysis.readOnly, false);
    assert.equal(analysis.capabilities.blockEditing, false);
    assert.equal(analysis.capabilities.blocks, false);
    assert.equal(analysis.capabilities.templates, false);
    assert.equal(analysis.capabilities.source, true);
    assert.equal(analysis.capabilities.css, true);
    for (const page of analysis.pages) {
      assert.equal(page.blockEditing, false, `${page.id} 不应开放区块编辑`);
      assert.ok(page.warnings.some((warning) => warning.code === 'NO_CONTRACT_MARKER'));
    }
    const sfCustom = analysis.policy.classify('src/styles/sf-custom.css');
    assert.equal(sfCustom.allowed, false);
    assert.equal(sfCustom.code, 'SF_CUSTOM_NOT_ALLOWED');
    // 旧站点任何文件都不被改写
    assert.deepEqual(snapshotHashes(dir), before);
    // 旧站点文本仍可被解析（不含标记 → blockEditing false，不猜测写入）
    const parsed = backendContract.parseContractSource('src/pages/index.astro', legacy['src/pages/index.astro']);
    assert.equal(parsed.hasMarker, false);
    assert.equal(parsed.blocks.length, 0);
  });
});

test('旧模板站点与新模板站点并存：新建 v2 站点不影响已有旧站点', async () => {
  await withTempDir(async (base) => {
    const legacyDir = path.join(base, 'legacy');
    const v2 = templateFiles();
    const legacy = {};
    for (const [rel, content] of Object.entries(v2)) {
      if (rel === 'src/styles/sf-custom.css') continue;
      legacy[rel] = TARGET_FILES.includes(rel) || rel === 'src/styles/global.css' ? toLegacyV1Content(rel, content) : content;
    }
    writeFiles(legacyDir, legacy);
    const before = snapshotHashes(legacyDir);

    const newDir = path.join(base, 'new-site');
    await createSiteFromTemplate({ templateId: 'astro-journal', dir: newDir, name: '新站点' });
    assert.deepEqual(snapshotHashes(legacyDir), before);

    const oldAnalysis = policy.analyzeSite(makeSiteRecord(legacyDir, { id: 'old' }));
    const newAnalysis = policy.analyzeSite(makeSiteRecord(newDir, { id: 'new' }));
    assert.equal(oldAnalysis.level, 'L1-old');
    assert.equal(newAnalysis.level, 'L1');
    assert.equal(newAnalysis.templateVersion, 2);
  });
});

/* ------------------------------------------------------------------ */
/* 8. 模板测试互补：前端哈希与后端哈希一致                              */
/* ------------------------------------------------------------------ */

test('哈希一致：模板文件前后端哈希与 Node crypto 一致（用于草稿基线与文件指纹）', async () => {
  const files = templateFiles();
  const crypto = await import('node:crypto');
  for (const rel of ['src/pages/index.astro', 'src/styles/global.css', 'src/data/site.json']) {
    const content = files[rel];
    const nodeHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    assert.equal(sha256Hex(content), nodeHash, `${rel} 前端哈希不一致`);
  }
  const fm = backendContract.findFrontmatterSpan(files['src/pages/index.astro']);
  assert.equal(fm.sha256, sha256Hex(fm.raw));
});
