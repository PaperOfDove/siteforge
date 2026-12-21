import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as tpl from '../public/js/page-editor/templates-ui.js';
import * as ws from '../public/js/page-editor/workspace.js';
import * as apiMod from '../public/js/page-editor/api.js';
import * as drafts from '../public/js/page-editor/drafts.js';
import { templateById } from '../src/templates.mjs';
import { sha256Hex } from '../public/js/page-editor/hash.js';

/* ------------------------------------------------------------------ */
/* 夹具                                                                */
/* ------------------------------------------------------------------ */

const INDEX_PAGE = {
  id: 'page:src/pages/index.astro', pageKey: 'home', title: '首页', kind: 'page', rel: 'src/pages/index.astro',
  shared: false, impact: 'page', blockEditing: true, contract: 'sf-contract@1', siteImport: true,
};

function templateFiles() {
  return templateById('astro-journal').files({
    title: '我的站点', author: '作者', description: '简介内容', siteUrl: 'https://example.test', slug: 'tpl-test',
  });
}

function kindOf(relPath) {
  if (/\.astro$/i.test(relPath)) return 'astro';
  if (/\.css$/i.test(relPath)) return 'css';
  if (/\.json$/i.test(relPath)) return 'brand';
  return 'other';
}

function makeFileEntry(relPath, content, extra = {}) {
  const hash = sha256Hex(content);
  return {
    rel: relPath, kind: kindOf(relPath), exists: true, content, sha256: hash, size: Buffer.byteLength(content, 'utf8'),
    mtimeMs: 1000, eol: '\n', bom: false, managed: relPath === 'src/styles/sf-custom.css',
    tokens: relPath === 'src/styles/global.css', readOnly: false, reason: '', maxBytes: 512 * 1024,
    baseline: { sha256: hash, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 1000 },
    frontmatterSpan: null, siteImport: false, rules: {}, ...extra,
  };
}

function makeOpenResponse(page, relContents) {
  const files = Object.entries(relContents).map(([relPath, value]) => (
    value && typeof value === 'object' ? makeFileEntry(relPath, value.content ?? '', value) : makeFileEntry(relPath, value)
  ));
  return { ok: true, page, files, blocks: [], duplicateBlockIds: [], warnings: [] };
}

function indexFixture(extraFiles = {}) {
  const t = templateFiles();
  const page = { ...INDEX_PAGE };
  const openResponse = makeOpenResponse(page, {
    'src/pages/index.astro': t['src/pages/index.astro'],
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
    ...extraFiles,
  });
  return { t, page, openResponse };
}

function flushAsync(rounds = 8) {
  let chain = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) chain = chain.then(() => Promise.resolve());
  return chain.then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function makeTimers() {
  let seq = 1;
  const timeouts = new Map();
  return {
    timeouts,
    setTimeoutFn(fn, ms) { const id = seq++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeoutFn(id) { timeouts.delete(id); },
    setIntervalFn(fn, ms) { const id = seq++; timeouts.set(id, { fn, ms, interval: true }); return id; },
    clearIntervalFn(id) { timeouts.delete(id); },
    run(predicate = null) {
      const entries = [...timeouts.entries()];
      for (const [id, timer] of entries) {
        if (timer.interval) continue;
        if (predicate && !predicate(timer)) continue;
        timeouts.delete(id);
        timer.fn();
      }
    },
  };
}

function builtinSummary(overrides = {}) {
  return {
    id: 'warm-paper', version: '1.0.0', name: '暖纸风格', license: 'MIT', author: 'SiteForge 内置', source: '内置模板库',
    description: '暖色纸张风格', scope: ['site', 'page'],
    targets: [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }],
    builtin: true, thumbnail: null, thumbnailUrl: null, blocks: ['hero', 'section-head'], hasTokens: true, hasThemeCss: true,
    files: 5, warnings: [], compatible: true, ...overrides,
  };
}

function importedSummary(overrides = {}) {
  return {
    id: 'demo-theme', version: '1.0.0', name: '演示主题', license: 'MIT', author: '测试作者', source: 'local-package',
    description: '本地导入演示模板', scope: ['page'],
    targets: [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }],
    builtin: false, thumbnail: 'assets/thumbnail.png', thumbnailUrl: '/api/page-editor/templates/demo-theme/1.0.0/asset?path=assets%2Fthumbnail.png',
    blocks: ['hero'], hasTokens: false, hasThemeCss: false, files: 3, warnings: [], compatible: false,
    incompatibleReason: '模板目标不兼容当前站点（测试）', importedAt: '2026-12-16T03:00:00.000Z', ...overrides,
  };
}

function templateDetail(overrides = {}) {
  return {
    ...builtinSummary({ blocks: undefined }),
    notes: '仅替换可替换区块，受保护正文保持不变。',
    blocks: [
      { blockType: 'hero', path: 'blocks/hero.html', html: '<section class="hero sf-hero" data-sf-block-type="hero"><h1 class="sf-hero-title">{{site.title}}</h1><script>window.__evil=1</script><a href="https://evil.test/x" onclick="alert(1)">link</a></section>' },
      { blockType: 'section-head', path: 'blocks/section-head.html', html: '<div class="section-head sf-section-head" data-sf-block-type="section-head"><h2 class="sf-section-title">{{site.brand}} · 最新文章</h2><a class="sf-section-more" href="/posts/">全部文章 →</a></div>' },
    ],
    tokens: { light: { '--accent': '#123456', '--bg': '#fafafa' }, dark: { '--accent': '#abcdef' } },
    themeCss: '[data-sf-block-type="hero"] .sf-hero-title { color: var(--accent); background: url(https://evil.test/bg.png); }\n@import url("https://evil.test/a.css");',
    files: [
      { path: 'blocks/hero.html', role: 'block', blockType: 'hero' },
      { path: 'theme/tokens.json', role: 'tokens' },
      { path: 'theme/theme.css', role: 'theme-css' },
    ],
    ...overrides,
  };
}

function planFixture(body = {}, overrides = {}) {
  const scope = body.scope === 'page' ? 'page' : 'site';
  const changes = scope === 'page'
    ? [{ rel: 'src/pages/index.astro', action: 'replace-block', blockId: 'block-2', blockType: 'section-head', diffSummary: '替换可替换区块 block-2（类型：section-head），保留目标块 ID', before: 'old', after: 'new' }]
    : [
      { rel: 'src/pages/index.astro', action: 'replace-block', blockId: 'block-2', blockType: 'section-head', diffSummary: '替换可替换区块 block-2（类型：section-head），保留目标块 ID' },
      { rel: 'src/styles/global.css', action: 'update-token', token: '--accent', mode: 'light', diffSummary: '更新令牌 --accent（light）：#b45309 → #123456' },
      { rel: 'src/styles/sf-custom.css', action: 'replace-theme-css', diffSummary: '整段替换 sf:theme 主题样式' },
    ];
  return {
    ok: true,
    planId: overrides.planId || 'plan_tpl_1',
    siteId: 'site_t',
    template: { id: body.templateId || 'warm-paper', version: body.version || '1.0.0', name: '暖纸风格', builtin: true },
    scope,
    pageId: scope === 'page' ? (body.pageId || 'page:src/pages/index.astro') : '',
    expiresAt: '2099-01-01T00:00:00.000Z',
    changes,
    impacts: [{ pageId: 'page:src/pages/index.astro', title: '首页' }],
    warnings: [
      { code: 'SKIPPED_PROTECTED', rel: 'src/pages/index.astro', pageId: 'page:src/pages/index.astro', blockId: 'block-1', blockType: 'article-body', message: '跳过受保护区块 block-1（article-body）：模板不会替换受保护/正文承载区块' },
      { code: 'SITE_PLACEHOLDER_INLINED', rel: 'src/pages/index.astro', key: 'author', message: '目标 src/pages/index.astro 未导入 site，占位符 {{site.author}} 已按当前站点信息内联并转义' },
    ],
    requiresConfirm: true,
    files: scope === 'page' ? ['src/pages/index.astro'] : ['src/pages/index.astro', 'src/styles/global.css', 'src/styles/sf-custom.css'],
    ...overrides,
  };
}

/* ================================================================== */
/* 1. 纯逻辑：列表/详情/scope/禁用条件                                 */
/* ================================================================== */

test('templates-ui：列表/详情映射（内置只读、导入可删、兼容性、缩略图、scope/targets/blocks/warnings、版权提示）', () => {
  const model = tpl.normalizeTemplateList({ ok: true, builtinCount: 1, templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })] });
  assert.equal(model.total, 2);
  assert.equal(model.builtinCount, 1);
  assert.equal(model.importedCount, 1);
  const [builtin, imported] = model.items;
  assert.equal(builtin.key, 'warm-paper@1.0.0');
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.readOnly, true);
  assert.equal(builtin.canDelete, false);
  assert.ok(builtin.deleteReason.includes('内置模板只读'));
  assert.equal(builtin.compatible, true);
  assert.equal(builtin.hasThumbnail, false);
  assert.deepEqual(builtin.blocks, ['hero', 'section-head']);
  assert.equal(builtin.scopeText, '整站 / 仅当前页面');
  assert.ok(builtin.targetText.includes('astro') && builtin.targetText.includes('sf-contract@1'));
  assert.equal(imported.builtin, false);
  assert.equal(imported.canDelete, true);
  assert.equal(imported.hasThumbnail, true);
  assert.equal(imported.thumbnailPath, 'assets/thumbnail.png');
  assert.equal(imported.scopeText, '仅当前页面');
  assert.ok(imported.importedAtText.includes('2026-12-16'));
  // 兼容性：不兼容时带原因且不可应用
  const incompatible = tpl.normalizeTemplateSummary(importedSummary());
  assert.equal(incompatible.compatible, false);
  assert.equal(incompatible.canApply, false);
  assert.ok(incompatible.applyDisabledReason.includes('不兼容'));
  // 列表空/异常响应
  assert.equal(tpl.normalizeTemplateList({}).total, 0);
  assert.equal(tpl.normalizeTemplateList({ templates: [{ id: '', version: '' }, null] }).total, 0);

  // 详情：经校验片段/tokens/themeCss/files/notes；摘要 blocks 转为 blockType 列表
  const detail = tpl.normalizeTemplateDetail({ ok: true, ...templateDetail(), template: templateDetail() });
  assert.equal(detail.id, 'warm-paper');
  assert.equal(detail.blocksDetailed.length, 2);
  assert.equal(detail.blocksDetailed[0].blockType, 'hero');
  assert.ok(detail.blocksDetailed[0].html.includes('sf-hero-title'));
  assert.equal(detail.tokens.light['--accent'], '#123456');
  assert.ok(detail.themeCss.includes('@import'));
  assert.equal(detail.filesDetailed.length, 3);
  assert.equal(detail.fileCount, 3);
  assert.ok(detail.notes.includes('受保护正文'));
  assert.match(detail.notes, /受保护/);
  const detailModel = tpl.buildTemplateDetailModel(detail);
  assert.equal(detailModel.author, 'SiteForge 内置');
  assert.equal(detailModel.license, 'MIT');
  assert.equal(detailModel.builtinText, '内置模板（只读）');
  assert.equal(detailModel.targetText.includes('astro-journal'), true);
  assert.deepEqual(detailModel.blocks, ['hero', 'section-head']);
  assert.equal(detailModel.hasTokens, true);
  assert.equal(detailModel.hasThemeCss, true);
  // 版权/许可/来源/限制文案
  assert.ok(tpl.TEMPLATE_COPYRIGHT_NOTICE.includes('使用与分发权利'));
  assert.ok(tpl.TEMPLATE_COPYRIGHT_NOTICE.includes('不主张模板版权'));
  assert.ok(tpl.TEMPLATE_COPYRIGHT_NOTICE.includes('不进行实质性版权审查'));
  assert.ok(tpl.TEMPLATE_COPYRIGHT_NOTICE.includes('不提供 URL'));
  assert.ok(tpl.TEMPLATE_COPYRIGHT_NOTICE.includes('Git'));
  assert.ok(tpl.TEMPLATE_SCOPE_LABELS.site.includes('主题令牌') && tpl.TEMPLATE_SCOPE_LABELS.site.includes('模板样式'));
  assert.ok(tpl.TEMPLATE_SCOPE_LABELS.page.includes('仅当前页') && tpl.TEMPLATE_SCOPE_LABELS.page.includes('不含'));
  assert.ok(tpl.TEMPLATE_WARNING_LABELS.SKIPPED_PROTECTED.includes('受保护'));
  assert.ok(tpl.TEMPLATE_WARNING_LABELS.SITE_PLACEHOLDER_INLINED.includes('占位符'));
  assert.ok(tpl.TEMPLATE_ACTION_LABELS['replace-block'].includes('替换'));
  assert.ok(tpl.TEMPLATE_ACTION_LABELS['update-token'].includes('令牌'));
});

test('templates-ui：scope 选项/禁用条件与 plan payload（site 不含 pageId，page 必含 pageId；仅兼容且持锁且空闲可用）', () => {
  const tplBoth = tpl.normalizeTemplateSummary(builtinSummary());
  assert.deepEqual(tpl.templateScopeOptions(tplBoth).map((o) => o.scope), ['site', 'page']);
  assert.equal(tpl.defaultTemplateScope(tplBoth), 'site');
  const tplPageOnly = tpl.normalizeTemplateSummary(importedSummary({ compatible: true, incompatibleReason: '' }));
  assert.deepEqual(tpl.templateScopeOptions(tplPageOnly).map((o) => o.scope), ['page']);
  assert.equal(tpl.defaultTemplateScope(tplPageOnly), 'page');
  const held = { status: 'held', lockId: 'lock_1' };
  const base = { template: tplBoth, scope: 'site', lock: held, taskBusy: false, pageId: 'page:src/pages/index.astro', siteId: 'site_t' };
  assert.equal(tpl.templateApplyDisabledReason(base), '');
  assert.equal(tpl.templateApplyDisabledReason({ ...base, scope: 'page' }), '');
  // 不兼容 → 禁用带原因
  const bad = { ...base, template: tpl.normalizeTemplateSummary(importedSummary()) };
  assert.ok(tpl.templateApplyDisabledReason(bad).includes('不兼容'));
  // 模板不支持该 scope
  const onlySite = tpl.normalizeTemplateSummary(builtinSummary({ scope: ['site'] }));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, template: onlySite, scope: 'page' }).includes('仅支持'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, scope: 'bogus' }).includes('仅支持'));
  // 无锁/只读/丢失/出错/获取中
  assert.ok(tpl.templateApplyDisabledReason({ ...base, lock: { status: 'idle' } }).includes('未持有写锁'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, lock: { status: 'readonly' } }).includes('只读'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, lock: { status: 'lost' } }).includes('写锁已丢失'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, lock: { status: 'error' } }).includes('写锁获取失败'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, lock: { status: 'acquiring' } }).includes('正在获取写锁'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, taskBusy: true }).includes('站点有任务正在进行'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, scope: 'page', pageId: '' }).includes('具体页面'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, planning: true }).includes('计划生成中'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, applying: true }).includes('应用处理中'));
  assert.ok(tpl.templateApplyDisabledReason({ ...base, template: null }).includes('请先选择模板'));

  // plan payload：字段严格按后端白名单
  const sitePayload = tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: tplBoth, scope: 'site', pageId: 'page:src/pages/index.astro', lockId: 'lock_1' });
  assert.deepEqual(Object.keys(sitePayload).sort(), ['lockId', 'scope', 'siteId', 'templateId', 'version']);
  assert.deepEqual(sitePayload, { siteId: 'site_t', templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_1' });
  const pagePayload = tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: tplBoth, scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_1' });
  assert.deepEqual(Object.keys(pagePayload).sort(), ['lockId', 'pageId', 'scope', 'siteId', 'templateId', 'version']);
  assert.equal(pagePayload.pageId, 'page:src/pages/index.astro');
  assert.equal(pagePayload.scope, 'page');
  assert.throws(() => tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: tplBoth, scope: 'page', pageId: '', lockId: 'lock_1' }), (e) => e.code === 'INVALID_PAGE_ID');
  assert.throws(() => tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: tplBoth, scope: 'site', lockId: '' }), (e) => e.code === 'LOCK_LOST');
  assert.throws(() => tpl.buildTemplatePlanPayload({ siteId: '', template: tplBoth, scope: 'site', lockId: 'lock_1' }), (e) => e.code === 'SITE_ID_REQUIRED');
  assert.throws(() => tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: tplBoth, scope: 'bad', lockId: 'lock_1' }), (e) => e.code === 'INVALID_SCOPE');
  assert.throws(() => tpl.buildTemplatePlanPayload({ siteId: 'site_t', template: { id: '', version: '' }, scope: 'site', lockId: 'lock_1' }), (e) => e.code === 'INVALID_TEMPLATE_ID');
});

test('templates-ui：站点层级/能力不支持模板应用（capabilities.templates=false / list compatible=false / TEMPLATE_LEVEL_UNSUPPORTED 映射与禁用原因优先级）', () => {
  // 统一原因与错误码
  assert.equal(tpl.TEMPLATE_LEVEL_UNSUPPORTED_CODE, 'TEMPLATE_LEVEL_UNSUPPORTED');
  assert.ok(tpl.templateLevelUnsupportedReason('L1-old').includes('当前站点层级不支持模板应用'));
  assert.ok(tpl.templateLevelUnsupportedReason('L1-old').includes('L1-old'));
  assert.ok(tpl.templateLevelUnsupportedReason('').includes('当前站点层级不支持模板应用'));

  // 1) 本地能力 capabilities.templates=false（overview/page-open 来源）：即使模板自身 compatible:true 也全部不可应用
  const localBlocked = tpl.normalizeTemplateList({
    ok: true, builtinCount: 1,
    templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })],
  }, { templatesSupported: false, level: 'L1-old' });
  assert.equal(localBlocked.templatesSupported, false);
  assert.equal(localBlocked.siteCompatible, false);
  assert.ok(localBlocked.siteIncompatibleReason.includes('当前站点层级不支持模板应用'));
  assert.ok(localBlocked.siteIncompatibleReason.includes('L1-old'));
  assert.equal(localBlocked.items.length, 2);
  for (const item of localBlocked.items) {
    assert.equal(item.compatible, false);
    assert.equal(item.canApply, false);
    assert.ok(item.incompatibleReason.includes('当前站点层级不支持模板应用'));
    assert.ok(item.incompatibleReason.includes('L1-old'));
    assert.equal(item.applyDisabledReason, item.incompatibleReason);
  }

  // 2) 后端 list 顶层 compatible:false / incompatibleReason（本地能力判断缺失或为 true 也禁用，后端原因优先原样）
  const topBlocked = tpl.normalizeTemplateList({
    ok: true, compatible: false, incompatibleReason: '当前站点层级不支持模板应用（后端列表：L2b）',
    builtinCount: 1,
    templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })],
  }, { templatesSupported: true, level: 'L2b' });
  assert.equal(topBlocked.templatesSupported, false);
  assert.equal(topBlocked.siteCompatible, false);
  assert.equal(topBlocked.siteIncompatibleReason, '当前站点层级不支持模板应用（后端列表：L2b）');
  for (const item of topBlocked.items) {
    assert.equal(item.compatible, false);
    assert.equal(item.canApply, false);
    assert.ok(item.incompatibleReason.includes('后端列表：L2b'));
  }
  // 后端顶层能力字段 capabilities.templates=false 同样生效
  const capBlocked = tpl.normalizeTemplateList({
    ok: true, capabilities: { templates: false },
    templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })],
  }, { level: 'L2b' });
  assert.equal(capBlocked.templatesSupported, false);
  assert.ok(capBlocked.items.every((i) => i.compatible === false && i.incompatibleReason.includes('当前站点层级不支持模板应用')));
  // 层级原因与模板自身不兼容原因并存时，层级/能力原因优先且两者都保留
  const both = tpl.normalizeTemplateList({
    ok: true, compatible: false, incompatibleReason: '当前站点层级不支持模板应用（后端：L1-old）',
    templates: [importedSummary()],
  });
  assert.ok(both.items[0].incompatibleReason.startsWith('当前站点层级不支持模板应用'));
  assert.ok(both.items[0].incompatibleReason.includes('模板目标不兼容当前站点（测试）'));
  // 无站点级阻止时保持原有行为（兼容/不兼容由模板自身决定）
  const normal = tpl.normalizeTemplateList({ ok: true, templates: [builtinSummary(), importedSummary()] });
  assert.equal(normal.items[0].compatible, true);
  assert.equal(normal.items[1].compatible, false);
  assert.equal(normal.siteCompatible, null);
  assert.equal(normal.templatesSupported, true);

  // 3) templateApplyDisabledReason：层级/能力原因优先于 scope/模板不兼容/锁/离线等
  const compatibleTpl = tpl.normalizeTemplateSummary(importedSummary({ compatible: true, incompatibleReason: '' }));
  const base = { template: compatibleTpl, scope: 'page', lock: { status: 'idle' }, taskBusy: false, pageId: '', siteId: 'site_t' };
  const levelReason = tpl.templateApplyDisabledReason({ ...base, templatesSupported: false, level: 'L1-old' });
  assert.ok(levelReason.includes('当前站点层级不支持模板应用'));
  assert.ok(levelReason.includes('L1-old'));
  assert.ok(!levelReason.includes('未持有写锁'));
  assert.equal(tpl.templateApplyDisabledReason({ ...base, templatesSupported: false, level: 'L1-old', siteIncompatibleReason: '当前站点层级不支持模板应用（后端原因）' }), '当前站点层级不支持模板应用（后端原因）');
  assert.equal(tpl.templateApplyDisabledReason({ ...base, templatesSupported: true, siteIncompatibleReason: '当前站点层级不支持模板应用（列表原因）' }), '当前站点层级不支持模板应用（列表原因）');
  // capability=true 且模板兼容、持锁、范围正确时正常路径不回归
  const held = { status: 'held', lockId: 'lock_1' };
  assert.equal(tpl.templateApplyDisabledReason({ template: compatibleTpl, scope: 'page', lock: held, taskBusy: false, pageId: 'page:src/pages/index.astro', siteId: 'site_t', templatesSupported: true, level: 'L2a' }), '');
  // 模板自身不兼容仍按原原因禁用
  const incompatibleTpl = tpl.normalizeTemplateSummary(importedSummary());
  assert.ok(tpl.templateApplyDisabledReason({ ...base, template: incompatibleTpl, scope: 'site', templatesSupported: true }).includes('不兼容'));
  // 层级/能力原因优先于模板自身不兼容、错误 scope 与无锁等原因
  const levelFirst = tpl.templateApplyDisabledReason({ template: incompatibleTpl, scope: 'bogus', lock: { status: 'idle' }, taskBusy: true, pageId: '', siteId: 'site_t', offline: true, templatesSupported: false, level: 'L2b' });
  assert.ok(levelFirst.includes('当前站点层级不支持模板应用'));
  assert.ok(levelFirst.includes('L2b'));
  assert.ok(!levelFirst.includes('未持有写锁'));

  // 4) TEMPLATE_LEVEL_UNSUPPORTED 中文错误映射：keepLocal、不可重试、非网络/通用错误、含层级原因与后端详情
  const mapped = tpl.describeTemplateError({ code: 'TEMPLATE_LEVEL_UNSUPPORTED', status: 422, message: '当前站点层级不支持模板应用：L1-old（后端）' });
  assert.equal(mapped.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
  assert.ok(mapped.title.includes('当前站点层级不支持模板应用'));
  assert.ok(mapped.title.includes('TEMPLATE_LEVEL_UNSUPPORTED'));
  assert.ok(mapped.message.includes('当前站点层级'));
  assert.ok(mapped.message.includes('当前站点层级不支持模板应用：L1-old（后端）'));
  assert.equal(mapped.keepLocal, true);
  assert.equal(mapped.retryable, false);
  assert.equal(mapped.status, 422);
  assert.ok(mapped.hint.includes('模板库仍可查看'));
  assert.ok(mapped.hint.includes('本地编辑与草稿'));
  assert.equal(/NETWORK|无法连接本地服务/.test(mapped.title + mapped.message), false);
  assert.equal(mapped.title.includes('模板操作失败（TEMPLATE_LEVEL_UNSUPPORTED）'), false, '不得落入通用错误文案');
  const mappedNoStatus = tpl.describeTemplateError({ code: 'TEMPLATE_LEVEL_UNSUPPORTED' });
  assert.equal(mappedNoStatus.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
  assert.ok(mappedNoStatus.title.includes('当前站点层级不支持模板应用'));
  assert.equal(mappedNoStatus.retryable, false);
});

test('templates-ui：plan/apply 结果模型、expected 基线、apply payload 与 requestId 幂等', () => {
  const plan = tpl.normalizeTemplatePlan(planFixture({ templateId: 'warm-paper', version: '1.0.0', scope: 'site' }));
  assert.equal(plan.ok, true);
  assert.equal(plan.planId, 'plan_tpl_1');
  assert.equal(plan.scope, 'site');
  assert.equal(plan.scopeLabel, tpl.TEMPLATE_SCOPE_LABELS.site);
  assert.equal(plan.requiresConfirm, true);
  assert.equal(plan.changes.length, 3);
  assert.equal(plan.changes[0].actionLabel, '替换可替换区块');
  assert.ok(plan.changes[0].diffSummary.includes('保留目标块 ID'));
  assert.equal(plan.changes[1].actionLabel, '更新主题令牌');
  assert.equal(plan.changes[1].token, '--accent');
  assert.equal(plan.impacts.length, 1);
  assert.equal(plan.warnings.length, 2);
  assert.equal(plan.warnings[0].code, 'SKIPPED_PROTECTED');
  assert.ok(plan.warnings[0].label.includes('受保护'));
  assert.equal(plan.warnings[1].code, 'SITE_PLACEHOLDER_INLINED');
  assert.ok(plan.warnings[1].label.includes('占位符'));
  assert.deepEqual(plan.files, ['src/pages/index.astro', 'src/styles/global.css', 'src/styles/sf-custom.css']);
  assert.ok(plan.expiresAtText.includes('2099'));
  const pagePlan = tpl.normalizeTemplatePlan(planFixture({ scope: 'page', pageId: 'page:src/pages/index.astro' }));
  assert.equal(pagePlan.scope, 'page');
  assert.equal(pagePlan.pageId, 'page:src/pages/index.astro');
  assert.equal(pagePlan.changes.length, 1);
  assert.equal(pagePlan.changes[0].rel, 'src/pages/index.astro');
  assert.deepEqual(pagePlan.files, ['src/pages/index.astro']);

  // expected：来自当前基线（plan 涉及文件），新建文件为 null，未知文件不写入
  const files = {
    'src/pages/index.astro': { baseline: { sha256: 'a'.repeat(64) }, exists: true },
    'src/styles/global.css': { baseline: { sha256: 'b'.repeat(64) }, exists: true },
    'src/styles/sf-custom.css': { baseline: null, exists: false },
  };
  const expected = tpl.buildTemplateApplyExpected({ plan, files });
  assert.deepEqual(expected, { 'src/pages/index.astro': 'a'.repeat(64), 'src/styles/global.css': 'b'.repeat(64), 'src/styles/sf-custom.css': null });
  const pageExpected = tpl.buildTemplateApplyExpected({ plan: pagePlan, files });
  assert.deepEqual(pageExpected, { 'src/pages/index.astro': 'a'.repeat(64) });
  assert.deepEqual(tpl.buildTemplateApplyExpected({ plan: { files: ['src/other.astro'], changes: [] }, files }), {}, '未知 rel 不写入 expected（由后端按计划 beforeSha 校验）');

  // apply payload 字段严格
  const body = tpl.buildTemplateApplyPayload({ siteId: 'site_t', plan, lockId: 'lock_1', requestId: 'pe-req-1', expected });
  assert.deepEqual(Object.keys(body).sort(), ['expected', 'lockId', 'planId', 'requestId', 'siteId']);
  assert.deepEqual(body, { siteId: 'site_t', planId: 'plan_tpl_1', requestId: 'pe-req-1', lockId: 'lock_1', expected });
  assert.throws(() => tpl.buildTemplateApplyPayload({ siteId: 'site_t', plan, lockId: 'lock_1', requestId: 'bad id' }), (e) => e.code === 'INVALID_REQUEST_ID');
  assert.throws(() => tpl.buildTemplateApplyPayload({ siteId: 'site_t', plan, lockId: '', requestId: 'r' }), (e) => e.code === 'LOCK_LOST');
  assert.throws(() => tpl.buildTemplateApplyPayload({ siteId: 'site_t', plan: null, lockId: 'l', requestId: 'r' }), (e) => e.code === 'INVALID_PLAN_ID');

  // requestId 幂等：同 plan+lock+expected 且 reusable 才复用；否则新 ID
  const attemptPayload = { planId: 'plan_tpl_1', lockId: 'lock_1', expected };
  const key = tpl.templateApplyAttemptKey(attemptPayload);
  assert.equal(tpl.templateApplyAttemptKey({ planId: 'plan_tpl_1', lockId: 'lock_1', expected: { ...expected } }), key);
  assert.notEqual(tpl.templateApplyAttemptKey({ ...attemptPayload, planId: 'plan_tpl_2' }), key);
  assert.notEqual(tpl.templateApplyAttemptKey({ ...attemptPayload, lockId: 'lock_2' }), key);
  assert.notEqual(tpl.templateApplyAttemptKey({ ...attemptPayload, expected: { 'src/pages/index.astro': 'z'.repeat(64) } }), key);
  let generated = 0;
  const generate = () => `pe-apply-${++generated}`;
  const first = tpl.pickTemplateApplyRequestId({ previous: null, payload: attemptPayload, generate });
  assert.equal(first.requestId, 'pe-apply-1');
  assert.equal(first.reused, false);
  const retry = tpl.pickTemplateApplyRequestId({ previous: { key, requestId: first.requestId, reusable: true }, payload: attemptPayload, generate });
  assert.equal(retry.reused, true);
  assert.equal(retry.requestId, 'pe-apply-1');
  assert.equal(generated, 1);
  const fresh = tpl.pickTemplateApplyRequestId({ previous: { key, requestId: first.requestId, reusable: false }, payload: attemptPayload, generate });
  assert.equal(fresh.reused, false);
  assert.equal(fresh.requestId, 'pe-apply-2');

  // apply 结果模型
  const result = tpl.normalizeTemplateApplyResult({
    ok: true, snapshotId: 'snap_tpl_1',
    files: [{ rel: 'src/pages/index.astro', exists: true, sha256: 'c'.repeat(64), size: 100 }, { rel: 'src/styles/sf-custom.css', exists: true, sha256: 'd'.repeat(64), size: 50 }],
    appliedTemplate: { id: 'warm-paper', version: '1.0.0' },
    warnings: [{ code: 'SKIPPED_PROTECTED', message: '跳过受保护区块' }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.snapshotId, 'snap_tpl_1');
  assert.deepEqual(result.appliedTemplate, { id: 'warm-paper', version: '1.0.0' });
  assert.equal(result.filesCount, 2);
  assert.equal(result.warnings[0].code, 'SKIPPED_PROTECTED');
  assert.ok(result.rollbackHint.includes('snap_tpl_1'));
  assert.ok(result.rollbackHint.includes('回滚'));
  const bad = tpl.normalizeTemplateApplyResult({ ok: true, appliedTemplate: { id: 'x', version: '1' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.rollbackHint.includes('未返回'));
});

/* ================================================================== */
/* 2. 本地导入前置校验 / base64 / 请求构造 / 预检结果                  */
/* ================================================================== */

test('templates-ui：本地导入大小/路径前置校验（≤10MB 原始与解压、单文件 ≤2MB、≤256 文件、非法路径逐条错误）', () => {
  const zipOk = tpl.validateLocalTemplateSelection({ kind: 'zip', files: [{ name: 'demo.zip', size: 1024 }] });
  assert.equal(zipOk.ok, true);
  assert.equal(zipOk.errors.length, 0);
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'zip', files: [] }).errors[0].includes('请选择'));
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'zip', files: [{ name: 'a.zip', size: 1 }, { name: 'b.zip', size: 1 }] }).errors[0].includes('一次只能'));
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'zip', files: [{ name: 'demo.tar', size: 1 }] }).errors[0].includes('.zip'));
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'zip', files: [{ name: 'demo.zip', size: 0 }] }).errors[0].includes('为空'));
  const bigZip = tpl.validateLocalTemplateSelection({ kind: 'zip', files: [{ name: 'big.zip', size: 10 * 1024 * 1024 + 1 }] });
  assert.equal(bigZip.ok, false);
  assert.ok(bigZip.errors[0].includes('10MB'));

  const folderOk = tpl.validateLocalTemplateSelection({ kind: 'files', files: [{ name: 'manifest.json', path: 'demo/manifest.json', size: 100 }, { name: 'hero.html', path: 'demo/blocks/hero.html', size: 200 }] });
  assert.equal(folderOk.ok, true);
  assert.equal(folderOk.fileCount, 2);
  assert.equal(folderOk.totalBytes, 300);
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'files', files: [] }).errors[0].includes('文件夹'));
  const tooMany = tpl.validateLocalTemplateSelection({ kind: 'files', files: Array.from({ length: 257 }, (_, i) => ({ name: `f${i}.txt`, path: `demo/f${i}.txt`, size: 1 })) });
  assert.ok(tooMany.errors.some((e) => e.includes('最多 256')));
  const totalBig = tpl.validateLocalTemplateSelection({ kind: 'files', files: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, path: `demo/f${i}.txt`, size: 2 * 1024 * 1024 })) });
  assert.ok(totalBig.errors.some((e) => e.includes('总大小超过 10MB')));
  const singleBig = tpl.validateLocalTemplateSelection({ kind: 'files', files: [{ name: 'big.bin', path: 'demo/big.bin', size: 2 * 1024 * 1024 + 1 }] });
  assert.ok(singleBig.errors.some((e) => e.includes('单个文件超过 2MB')));
  // 非法路径逐条错误
  const badPaths = ['/abs/manifest.json', 'C:/x/manifest.json', 'demo/../escape.txt', 'demo/.hidden', 'demo/a\\b.txt', 'demo/bad:name.txt', 'demo/CON.txt', 'demo/trailing./x.txt', 'demo/a.txt'];
  const pathCheck = tpl.validateLocalTemplateSelection({ kind: 'files', files: badPaths.map((p) => ({ name: p.split('/').pop(), path: p, size: 1 })) });
  assert.equal(pathCheck.ok, false);
  for (const expectedFrag of ['绝对路径', '..', '隐藏', '反斜杠', '非法字符', '保留设备名', '点或空格结尾']) {
    assert.ok(pathCheck.errors.some((e) => e.includes(expectedFrag)), `应报告非法路径原因：${expectedFrag}`);
  }
  assert.equal(pathCheck.errors.length, 8, '8 个非法路径逐条报错，合法路径不报错');
  assert.equal(tpl.validateTemplateEntryPath('demo/blocks/hero.html'), '');
  assert.equal(tpl.validateTemplateEntryPath('demo/blocks/hero.html'), '');
  assert.ok(tpl.validateTemplateEntryPath('a'.repeat(261)).includes('260'));
  assert.ok(tpl.validateLocalTemplateSelection({ kind: 'weird', files: [] }).errors[0].includes('仅支持本地'));
});

test('templates-ui：base64 编码（分块）、请求构造（zip/files 仅白名单字段、不 multipart）、JSON ≤14MB 与预检/成功模型', async () => {
  // bytesToBase64：小数据与跨 32KB 分块的长数据
  const small = new TextEncoder().encode('hello 模板');
  assert.equal(tpl.bytesToBase64(small), Buffer.from(small).toString('base64'));
  const large = new Uint8Array(40000);
  for (let i = 0; i < large.length; i += 1) large[i] = i % 251;
  assert.equal(tpl.bytesToBase64(large), Buffer.from(large).toString('base64'));
  assert.equal(tpl.base64DecodedSize(Buffer.from(small).toString('base64')), small.length);
  assert.equal(tpl.base64DecodedSize(''), 0);
  assert.equal(tpl.formatTemplateBytes(2048), '2.0 KB');
  assert.equal(tpl.formatTemplateBytes(1024 * 1024), '1.00 MB');
  assert.equal(tpl.formatTemplateBytes(300), '300 B');

  // zip 请求
  const zipReq = tpl.buildTemplateImportRequest({ kind: 'zip', fileName: 'demo.zip', base64: 'UEsDBA==', dryRun: true });
  assert.deepEqual(Object.keys(zipReq).sort(), ['base64', 'dryRun', 'fileName', 'kind']);
  assert.equal(zipReq.kind, 'zip');
  assert.equal(zipReq.dryRun, true);
  assert.equal(zipReq.base64, 'UEsDBA==');
  const zipDirect = tpl.buildTemplateImportRequest({ kind: 'zip', fileName: '', base64: 'UEsDBA==', dryRun: false });
  assert.deepEqual(Object.keys(zipDirect).sort(), ['base64', 'dryRun', 'kind']);
  assert.equal(zipDirect.dryRun, false);
  assert.throws(() => tpl.buildTemplateImportRequest({ kind: 'zip', base64: '' }), (e) => e.code === 'MISSING_BASE64');

  // files 请求：元素仅 path/base64；不包含 content/其它字段
  const filesReq = tpl.buildTemplateImportRequest({ kind: 'files', fileName: 'demo', files: [{ path: 'demo/manifest.json', base64: 'e30=', extra: 'x' }, { path: 'demo/blocks/hero.html', base64: 'PGgxPg==' }], dryRun: true });
  assert.deepEqual(Object.keys(filesReq).sort(), ['dryRun', 'fileName', 'files', 'kind']);
  assert.equal(filesReq.kind, 'files');
  assert.deepEqual(filesReq.files, [{ path: 'demo/manifest.json', base64: 'e30=' }, { path: 'demo/blocks/hero.html', base64: 'PGgxPg==' }]);
  for (const f of filesReq.files) assert.deepEqual(Object.keys(f).sort(), ['base64', 'path']);
  assert.throws(() => tpl.buildTemplateImportRequest({ kind: 'files', files: [] }), (e) => e.code === 'INVALID_IMPORT_BODY');
  assert.throws(() => tpl.buildTemplateImportRequest({ kind: 'files', files: [{ path: '', base64: 'x' }] }), (e) => e.code === 'INVALID_IMPORT_BODY');
  assert.throws(() => tpl.buildTemplateImportRequest({ kind: 'multipart', base64: 'x' }), (e) => e.code === 'INVALID_KIND');
  // 不产生 multipart/FormData 字段
  assert.equal(/multipart|form-data|FormData/.test(JSON.stringify({ zipReq, filesReq })), false);

  // JSON 大小上限：≤14MB 通过；超过 14MB 给出中文错误
  const okSize = tpl.checkTemplateImportJsonSize({ kind: 'zip', base64: 'A'.repeat(1024) });
  assert.equal(okSize.ok, true);
  assert.ok(okSize.bytes > 1024);
  const tooBig = tpl.checkTemplateImportJsonSize({ kind: 'zip', base64: 'A'.repeat(14 * 1024 * 1024 + 10) });
  assert.equal(tooBig.ok, false);
  assert.ok(tooBig.error.includes('14MB'));
  assert.ok(tooBig.bytes > 14 * 1024 * 1024);
  // utf8ByteLength 与字符集
  assert.equal(tpl.utf8ByteLength('abc'), 3);
  assert.equal(tpl.utf8ByteLength('中文'), 6);
  assert.equal(tpl.utf8ByteLength(JSON.stringify({ a: '你' })), Buffer.byteLength(JSON.stringify({ a: '你' }), 'utf8'));

  // 预检结果模型（dryRun）
  const preflight = tpl.buildTemplateImportPreflight({ ok: true, dryRun: true, template: { id: 'demo-theme', version: '1.0.0', name: '演示主题', author: '测试作者', license: 'MIT', scope: ['site', 'page'], blocks: ['hero'], files: 3 }, warnings: [{ code: 'SITE_PLACEHOLDER_INLINED', message: '占位符已内联' }] }, { fileName: 'demo-theme-1.0.0.zip', kind: 'zip' });
  assert.equal(preflight.ok, true);
  assert.equal(preflight.dryRun, true);
  assert.equal(preflight.template.key, 'demo-theme@1.0.0');
  assert.equal(preflight.template.name, '演示主题');
  assert.equal(preflight.template.author, '测试作者');
  assert.equal(preflight.template.license, 'MIT');
  assert.equal(preflight.warnings[0].code, 'SITE_PLACEHOLDER_INLINED');
  assert.ok(preflight.message.includes('预检通过'));
  assert.ok(preflight.message.includes('不会修改站点或联网'));
  assert.ok(preflight.message.includes('demo-theme@1.0.0'));
  // 成功导入模型
  const done = tpl.buildTemplateImportResult({ ok: true, template: { id: 'demo-theme', version: '1.0.0', name: '演示主题', scope: ['page'], blocks: [] }, warnings: [] }, { fileName: 'demo.theme.zip' });
  assert.equal(done.ok, true);
  assert.ok(done.message.includes('已导入模板'));
  assert.ok(done.message.includes('模板库已刷新'));
  assert.ok(done.message.includes('不会改动已应用模板的站点文件'));
});

/* ================================================================== */
/* 3. 沙箱预览文档（无脚本 / 无外部资源 / 转义）                        */
/* ================================================================== */

test('templates-ui：沙箱预览文档过滤脚本/事件/外部 URL（CSS 与 HTML 二次过滤、tokens 变量、CSP）', () => {
  const detail = tpl.normalizeTemplateDetail({ ...templateDetail(), template: templateDetail() });
  const doc = tpl.buildTemplatePreviewDoc({ detail });
  // CSP：默认拒绝一切，仅允许内联样式与 data: 图片/字体；无脚本
  assert.ok(doc.includes("Content-Security-Policy"));
  assert.ok(doc.includes("default-src 'none'"));
  assert.ok(doc.includes("script-src") === false);
  assert.ok(doc.includes("style-src 'unsafe-inline'"));
  assert.ok(doc.includes('base-uri \'none\''));
  assert.equal(/<script/i.test(doc), false, '不得包含 script 标签');
  assert.equal(/javascript:/i.test(doc), false);
  assert.equal(/onclick|onerror|onload|onmouseover/i.test(doc), false, '不得包含事件属性');
  assert.equal(/https?:\/\//i.test(doc), false, '不得包含外部 URL');
  assert.equal(/@import/i.test(doc), false, 'CSS @import 必须过滤');
  assert.equal(/url\(/i.test(doc) && /url\(["']?https?:/i.test(doc), false);
  assert.equal(/<iframe|<object|<embed|<svg|<form|<input/i.test(doc), false);
  assert.equal(/href="https?:|href="\//i.test(doc), false);
  // 安全内容保留：区块结构与文本、tokens 变量、主题 CSS 安全规则、沙箱说明
  assert.ok(doc.includes('data-template-block-type="hero"'));
  assert.ok(doc.includes('sf-hero-title'));
  assert.ok(doc.includes('sf-section-title'));
  assert.ok(doc.includes('--accent: #123456;'));
  assert.ok(doc.includes('@media (prefers-color-scheme: dark)'));
  assert.ok(doc.includes('--accent: #abcdef;'));
  assert.ok(doc.includes('.sf-hero-title { color: var(--accent);'));
  assert.ok(doc.includes('模板沙箱预览'));
  assert.ok(doc.includes('<!doctype html>'));
  // HTML 过滤细节：危险标签内容移除、安全属性保留、href/style 丢弃
  const cleaned = tpl.sanitizeTemplateHtml('<div class="ok" data-sf-block-id="b1" data-sf-replaceable style="color:red" onclick="x()"><h2 title="标题">Hi <span>there</span></h2><script>evil()</script><img src="https://evil.test/a.png" onerror="x()"><a href="javascript:alert(1)" target="_blank">go</a><iframe src="//evil"></iframe><svg><circle/></svg><p>1 &lt; 2 &amp; 3</p></div>');
  assert.ok(cleaned.includes('class="ok"'));
  assert.ok(cleaned.includes('data-sf-block-id="b1"'));
  assert.ok(cleaned.includes('data-sf-replaceable'));
  assert.ok(cleaned.includes('title="标题"'));
  assert.equal(/<script|evil\(\)<\/script>|<img|<a |href=|onclick|onerror|style=|<iframe|<svg/i.test(cleaned), false);
  assert.ok(cleaned.includes('1 &lt; 2 &amp; 3'));
  assert.equal(tpl.sanitizeTemplateCss('a{color:red;background:url(https://evil.test/x.png)} @import "https://evil.test/a.css"; b{width:expression(alert(1))} c{behavior:url(x.htc)} @font-face{src:url(https://evil.test/f.woff)}').includes('https://'), false);
  assert.ok(tpl.sanitizeTemplateCss('a{background:url(data:image/png;base64,AAAA)}').includes('data:image/png'));
  const tokensCss = tpl.buildTemplateTokensCss({ light: { '--ok': '#123', 'bad name': 'x', '--evil': 'red;}</style><script>' }, dark: { '--d': 'blue' } });
  assert.ok(tokensCss.includes('--ok: #123;'));
  assert.equal(tokensCss.includes('bad name'), false);
  assert.equal(tokensCss.includes('</style>'), false, 'tokens 值不得闭合 style 标签');
  assert.equal(tokensCss.includes('<script>'), false, 'tokens 值不得注入 script 标签');
  assert.equal(/--evil: red\/[a-z/]+;/.test(tokensCss), true, 'tokens 值中的危险字符被清理');
  assert.equal(/[<>]/.test(tokensCss), false, 'tokens CSS 不得含标签字符');
  assert.equal((tokensCss.match(/\{/g) || []).length, 3, '仅保留 :root、dark 媒体查询与其中 :root 三个块');
  assert.equal((tokensCss.match(/\}/g) || []).length, 3);
  // 无区块 → 占位说明
  const emptyDoc = tpl.buildTemplatePreviewDoc({ detail: { ...detail, blocksDetailed: [] } });
  assert.ok(emptyDoc.includes('未提供可预览的区块片段'));
  // 没有任何外部资源引用
  assert.equal(/https?:\/\/|src="|href="/i.test(doc), false);
});

/* ================================================================== */
/* 4. 错误映射                                                         */
/* ================================================================== */

test('templates-ui：describeTemplateError 覆盖模板导入/计划/应用/回滚错误码与回退，中文可读并保留本地编辑', () => {
  const cases = [
    ['TEMPLATE_INVALID', 422], ['TEMPLATE_EXISTS', 409], ['TEMPLATE_BUILTIN_READONLY', 403], ['TEMPLATE_NOT_FOUND', 404],
    ['TEMPLATE_ASSET_NOT_FOUND', 404], ['TEMPLATE_CORRUPT', 409], ['TEMPLATE_SCOPE_NOT_ALLOWED', 422],
    ['TEMPLATE_NOT_APPLICABLE_TO_PAGE', 422], ['TEMPLATE_INCOMPATIBLE', 422], ['TEMPLATE_NO_APPLICABLE_BLOCK', 422],
    ['PLAN_STALE', 409], ['PLAN_EXPIRED', 409], ['TEMPLATE_PLAN_NOT_FOUND', 404], ['TEMPLATE_PLAN_CONFLICT', 409],
    ['CONFLICT', 409], ['TEMPLATE_FRONTMATTER_CHANGED', 409], ['TEMPLATE_PLACEHOLDER_INVALID', 422],
    ['TEMPLATE_CONTRACT_INVALID', 409], ['TEMPLATE_BLOCK_ID_DUPLICATE', 409], ['TEMPLATE_TARGET_UNREADABLE', 409],
    ['LOCK_LOST', 409], ['SITE_BUSY', 409], ['LEVEL_READ_ONLY', 403], ['MISSING_BASE64', 400], ['INVALID_KIND', 400],
    ['INVALID_DRYRUN', 400], ['INVALID_FILE_NAME', 400], ['INVALID_IMPORT_BODY', 400], ['UNKNOWN_FIELD', 400],
    ['INVALID_SCOPE', 400], ['INVALID_TEMPLATE_ID', 400], ['INVALID_TEMPLATE_VERSION', 400], ['INVALID_PAGE_ID', 400],
    ['INVALID_REQUEST_ID', 400], ['SITE_ID_REQUIRED', 400], ['NETWORK', 0], ['SESSION_INVALID', 401], ['PREVIEW_FAILED', 500],
  ];
  for (const [code, status] of cases) {
    const info = tpl.describeTemplateError({ code, status, message: '服务端原始说明' });
    assert.equal(info.code, code);
    assert.ok(info.title && info.title.length > 2, `${code} 需要标题`);
    assert.ok(info.message && info.message.length > 4, `${code} 需要中文说明`);
    assert.ok(info.hint && info.hint.length > 2, `${code} 需要提示`);
    assert.equal(info.keepLocal, true, `${code} 必须保留本地编辑/草稿`);
    assert.equal(typeof info.retryable, 'boolean');
    assert.ok(info.message.includes('服务端原始说明'), `${code} 保留服务端说明`);
  }
  const invalid = tpl.describeTemplateError({ code: 'TEMPLATE_INVALID', status: 422, message: '模板包校验失败', details: { errors: ['manifest.json 缺少 id', 'blocks/hero.html 包含脚本'], warnings: ['w1'] } });
  assert.ok(invalid.title.includes('TEMPLATE_INVALID'));
  assert.deepEqual(invalid.errors, ['manifest.json 缺少 id', 'blocks/hero.html 包含脚本']);
  assert.equal(invalid.warnings.length, 1);
  assert.ok(invalid.hint.includes('逐条错误'));
  assert.ok(invalid.hint.includes('脚本'));
  assert.equal(invalid.retryable, true);
  const exists = tpl.describeTemplateError({ code: 'TEMPLATE_EXISTS', status: 409, message: '模板 id@version 已存在' });
  assert.ok(exists.title.includes('TEMPLATE_EXISTS'));
  assert.ok(exists.hint.includes('删除'));
  assert.equal(exists.retryable, false);
  const builtinRo = tpl.describeTemplateError({ code: 'TEMPLATE_BUILTIN_READONLY', status: 403 });
  assert.ok(builtinRo.title.includes('内置模板只读'));
  assert.equal(builtinRo.retryable, false);
  const noBlock = tpl.describeTemplateError({ code: 'TEMPLATE_NO_APPLICABLE_BLOCK', status: 422, message: '没有可替换的目标区块' });
  assert.ok(noBlock.title.includes('TEMPLATE_NO_APPLICABLE_BLOCK'));
  assert.ok(noBlock.hint.includes('本地修改与草稿未受影响'));
  const stale = tpl.describeTemplateError({ code: 'PLAN_STALE', status: 409, message: '目标区块已不存在' });
  assert.ok(stale.title.includes('PLAN_STALE'));
  assert.ok(stale.hint.includes('重新生成'));
  assert.equal(stale.retryable, true);
  const conflict = tpl.describeTemplateError({ code: 'CONFLICT', status: 409 });
  assert.ok(conflict.title.includes('CONFLICT'));
  assert.ok(conflict.hint.includes('重新生成'));
  const lockLost = tpl.describeTemplateError({ code: 'LOCK_LOST', status: 409 });
  assert.ok(lockLost.title.includes('LOCK_LOST'));
  assert.equal(lockLost.retryable, false);
  const busy = tpl.describeTemplateError({ code: 'SITE_BUSY', status: 409 });
  assert.ok(busy.title.includes('SITE_BUSY'));
  assert.equal(busy.retryable, true);
  const ro = tpl.describeTemplateError({ code: 'LEVEL_READ_ONLY', status: 403 });
  assert.ok(ro.title.includes('LEVEL_READ_ONLY'));
  assert.ok(ro.hint.includes('浏览模板库'));
  const expired = tpl.describeTemplateError({ code: 'PLAN_EXPIRED', status: 409 });
  assert.ok(expired.title.includes('PLAN_STALE'));
  // 无 code 的状态回退
  assert.ok(tpl.describeTemplateError({ status: 413 }).title.includes('413'));
  assert.ok(tpl.describeTemplateError({ status: 422 }).title.includes('422'));
  assert.ok(tpl.describeTemplateError({ status: 409 }).title.includes('409'));
  assert.ok(tpl.describeTemplateError({ status: 404 }).title.includes('404'));
  assert.ok(tpl.describeTemplateError({ status: 403 }).title.includes('403'));
  assert.ok(tpl.describeTemplateError({ status: 400 }).title.includes('400'));
  const unknown = tpl.describeTemplateError({ message: 'boom' });
  assert.equal(unknown.code, 'TEMPLATE_FAILED');
  assert.ok(unknown.message.includes('boom'));
  assert.equal(tpl.describeTemplateError(null).keepLocal, true);
  assert.deepEqual(tpl.extractTemplateErrorItems({ details: { errors: ['a', { message: 'b' }, ''] } }), ['a', 'b']);
});

/* ================================================================== */
/* 5. api.js 模板封装                                                  */
/* ================================================================== */

function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : '') },
    json: async () => body,
    text: async () => JSON.stringify(body),
    blob: async () => ({ size: 1, type: 'image/png' }),
  };
}

test('page-editor/api.js：模板列表/详情/缩略图/导入/删除/plan/apply 路径与请求头，不触碰 build/deploy/drafts', async () => {
  const calls = [];
  const api = apiMod.createPageEditorApi({
    token: 'tok-tpl',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/detail')) return jsonResponse({ ok: true, template: { id: 'warm-paper', version: '1.0.0', blocks: [], files: [] } });
      if (url.includes('/asset')) return { ok: true, status: 200, headers: { get: () => 'image/png' }, blob: async () => ({ size: 3 }) };
      if (url.includes('/templates/plan')) return jsonResponse({ ok: true, planId: 'plan_1', changes: [], impacts: [], warnings: [], files: [], requiresConfirm: true });
      if (url.includes('/templates/apply')) return jsonResponse({ ok: true, snapshotId: 'snap_1', files: [], appliedTemplate: { id: 'warm-paper', version: '1.0.0' }, warnings: [] });
      if (url.includes('/templates/import')) return jsonResponse({ ok: true, dryRun: true, template: { id: 'd', version: '1', blocks: [] }, warnings: [] });
      if (url.includes('/templates?') || url.endsWith('/templates')) return jsonResponse({ ok: true, templates: [], builtinCount: 0 });
      if (url.includes('/templates/')) return jsonResponse({ ok: true, deleted: { id: 'd', version: '1' } });
      return jsonResponse({ ok: true });
    },
  });
  await api.listTemplates('site_1');
  assert.equal(calls[0].url, '/api/page-editor/templates?siteId=site_1');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['x-siteforge-token'], 'tok-tpl');
  assert.equal(calls[0].init.headers['Content-Type'], undefined);
  await api.getTemplateDetail('warm-paper', '1.0.0', 'site_1');
  assert.equal(calls[1].url, '/api/page-editor/templates/warm-paper/1.0.0/detail?siteId=site_1');
  assert.equal(calls[1].init.method, 'GET');
  assert.equal(calls[1].init.headers['Content-Type'], undefined);
  // 缩略图：编码路径 + 令牌头 + 原始响应
  const assetPath = api.templateAssetPath('demo-theme', '1.0.0', 'assets/thumbnail.png');
  assert.equal(assetPath, '/api/page-editor/templates/demo-theme/1.0.0/asset?path=assets%2Fthumbnail.png');
  const assetRes = await api.fetchTemplateAsset('demo-theme', '1.0.0', 'assets/thumbnail.png');
  assert.equal(assetRes.ok, true);
  assert.equal(calls[2].url, assetPath);
  assert.equal(calls[2].init.method, 'GET');
  assert.equal(calls[2].init.headers['x-siteforge-token'], 'tok-tpl');
  // 缩略图 404 → PageEditorApiError（含 code）
  const failApi = apiMod.createPageEditorApi({ token: 'tok', fetchImpl: async () => jsonResponse({ error: '模板不存在', code: 'TEMPLATE_NOT_FOUND' }, { status: 404 }) });
  await assert.rejects(() => failApi.fetchTemplateAsset('x', '1', 'a.png'), (e) => e.code === 'TEMPLATE_NOT_FOUND' && e.status === 404);
  // import：POST JSON（无 multipart），字段保持
  const importBody = { kind: 'zip', fileName: 'demo.zip', base64: 'UEsDBA==', dryRun: true };
  await api.importTemplate(importBody);
  assert.equal(calls[3].url, '/api/page-editor/templates/import');
  assert.equal(calls[3].init.method, 'POST');
  assert.equal(calls[3].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[3].init.headers['x-siteforge-token'], 'tok-tpl');
  assert.deepEqual(JSON.parse(calls[3].init.body), importBody);
  // plan / apply：POST JSON
  const planBody = { siteId: 'site_1', templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_1' };
  await api.planTemplate(planBody);
  assert.equal(calls[4].url, '/api/page-editor/templates/plan');
  assert.equal(calls[4].init.method, 'POST');
  assert.equal(calls[4].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[4].init.body), planBody);
  const applyBody = { siteId: 'site_1', planId: 'plan_1', requestId: 'pe-apply-1', lockId: 'lock_1', expected: { 'src/pages/index.astro': 'a'.repeat(64) } };
  await api.applyTemplate(applyBody);
  assert.equal(calls[5].url, '/api/page-editor/templates/apply');
  assert.equal(calls[5].init.method, 'POST');
  assert.equal(calls[5].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[5].init.body), applyBody);
  // delete：DELETE 必须带 JSON Content-Type（服务端 415 防护）
  await api.deleteTemplate('demo-theme', '1.0.0');
  assert.equal(calls[6].url, '/api/page-editor/templates/demo-theme/1.0.0');
  assert.equal(calls[6].init.method, 'DELETE');
  assert.equal(calls[6].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[6].init.headers['x-siteforge-token'], 'tok-tpl');
  for (const call of calls) {
    assert.equal(/^https?:/.test(call.url), false, '仅相对路径');
    assert.equal(/\/api\/build|\/api\/deploy|\/drafts(?!\.js)|offline|manifest\.webmanifest/.test(call.url), false, `不应调用未授权/构建部署/草稿接口：${call.url}`);
  }
  const names = Object.keys(api);
  for (const allowed of ['listTemplates', 'getTemplateDetail', 'templateAssetPath', 'fetchTemplateAsset', 'importTemplate', 'deleteTemplate', 'planTemplate', 'applyTemplate']) {
    assert.equal(names.includes(allowed), true, `api 应提供 ${allowed}`);
  }
});

/* ================================================================== */
/* 6. 工作区控制器（DOM stub）                                         */
/* ================================================================== */

function makeFakeDom() {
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
  for (const sel of ['[data-ws-toolbar]', '[data-ws-banner]', '[data-ws-outline]', '[data-ws-canvasbar]', '[data-ws-side]', '[data-ws-viewport]']) elements[sel] = makeEl();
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
      if (sel === 'body > [data-pe-canvas-overlay]') return overlay;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      if (tag === 'style') { created.style = { tagName: 'STYLE', attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } }; return created.style; }
      return makeEl();
    },
    head: { appendChild(el) { return el; } },
    body: { appendChild(el) { return el; } },
  };
  const iframe = { ...makeEl(), contentDocument: canvasDoc, src: '/page-editor/canvas.html', addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); } };
  elements['[data-ws-iframe]'] = iframe;
  const textareaStub = { value: '', getAttribute() { return null; }, hasAttribute() { return false; } };
  const gutterStub = { textContent: '' };
  const dynamic = new Map();
  const root = {
    innerHTML: '', listeners: {},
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
    visibilityState: 'visible', hidden: false, listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return makeEl(); },
  };
  const openedWindows = [];
  const blobUrls = [];
  const revokedUrls = [];
  const confirmMessages = [];
  let nextConfirm = true;
  const win = {
    addEventListener() {}, removeEventListener() {},
    confirm(message) { confirmMessages.push(String(message)); return nextConfirm; },
    location: { hash: '' },
    crypto: undefined, ResizeObserver: undefined,
    navigator: { onLine: true },
    URL: {
      createObjectURL(blob) { const url = `blob:sfx-thumb-${blobUrls.length + 1}`; blobUrls.push({ url, blob }); return url; },
      revokeObjectURL(url) { revokedUrls.push(url); },
    },
    open(...args) { openedWindows.push(args); return { opener: {} }; },
    document: doc,
  };
  return {
    root, doc, win, elements, rootEl, overlay, canvasDoc, created, textareaStub, gutterStub,
    openedWindows, blobUrls, revokedUrls, confirmMessages,
    setConfirm(v) { nextConfirm = v; },
  };
}

function makeTemplateApi(options = {}) {
  const calls = [];
  let lockSeq = 0;
  const api = {
    async lock(siteId, body) {
      calls.push({ type: 'lock', body: { ...body } });
      if (typeof options.lockImpl === 'function') return options.lockImpl(siteId, body, calls);
      if (body.op === 'acquire') {
        lockSeq += 1;
        return { granted: true, role: 'write', lockId: `lock_${lockSeq}`, holder: { clientId: body.clientId, tabId: body.tabId }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
      }
      if (body.op === 'heartbeat') return { granted: true, role: 'write', lockId: body.lockId, expiresAt: '2099-01-01T00:00:40.000Z', heartbeatIntervalMs: 10000 };
      if (body.op === 'release') return { released: true, granted: false, role: 'read' };
      return {};
    },
    async state() {
      calls.push({ type: 'state' });
      if (typeof options.stateImpl === 'function') return options.stateImpl(calls);
      return { ok: true, lock: { active: true, mine: true, holder: { clientId: 'client_t', tabId: 'tab_t' } }, task: { busy: false }, cursor: 1, events: [] };
    },
    async listMedia() { return { ok: true, items: [] }; },
    async save(siteId, payload) {
      calls.push({ type: 'save', siteId, payload: JSON.parse(JSON.stringify(payload)) });
      if (typeof options.saveImpl === 'function') return options.saveImpl(siteId, payload, calls);
      return {
        ok: true, unchanged: false, snapshotId: 'snap_save_1',
        files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 3000 })),
        warnings: [],
      };
    },
    async openPage(siteId, pageId) {
      calls.push({ type: 'openPage', siteId, pageId });
      if (typeof options.openPageImpl === 'function') return options.openPageImpl(siteId, pageId, calls);
      return options.openResponse || null;
    },
    async listTemplates(siteId) {
      calls.push({ type: 'listTemplates', siteId });
      if (typeof options.listTemplatesImpl === 'function') return options.listTemplatesImpl(siteId, calls);
      return { ok: true, builtinCount: 1, templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })] };
    },
    async getTemplateDetail(id, version, siteId) {
      calls.push({ type: 'getTemplateDetail', id, version, siteId });
      if (typeof options.detailImpl === 'function') return options.detailImpl(id, version, siteId, calls);
      return { ok: true, ...templateDetail(), template: templateDetail() };
    },
    async fetchTemplateAsset(id, version, path) {
      calls.push({ type: 'fetchTemplateAsset', id, version, path });
      if (typeof options.assetImpl === 'function') return options.assetImpl(id, version, path, calls);
      return { ok: true, blob: async () => ({ size: 3, type: 'image/png' }) };
    },
    async importTemplate(body) {
      calls.push({ type: 'importTemplate', body: JSON.parse(JSON.stringify(body)) });
      if (typeof options.importImpl === 'function') return options.importImpl(body, calls);
      const template = { id: 'demo-theme', version: '1.0.0', name: '演示主题', author: '测试作者', license: 'MIT', scope: ['site', 'page'], blocks: ['hero'], files: 3, compatible: true };
      return body.dryRun ? { ok: true, dryRun: true, template, warnings: [{ code: 'SITE_PLACEHOLDER_INLINED', message: '占位符已内联' }] } : { ok: true, template, warnings: [], importedAt: '2026-12-17T02:00:00.000Z' };
    },
    async deleteTemplate(id, version) {
      calls.push({ type: 'deleteTemplate', id, version });
      if (typeof options.deleteImpl === 'function') return options.deleteImpl(id, version, calls);
      return { ok: true, deleted: { id, version } };
    },
    async planTemplate(body) {
      calls.push({ type: 'planTemplate', body: JSON.parse(JSON.stringify(body)) });
      if (typeof options.planImpl === 'function') return options.planImpl(body, calls);
      return planFixture(body);
    },
    async applyTemplate(body) {
      calls.push({ type: 'applyTemplate', body: JSON.parse(JSON.stringify(body)) });
      if (typeof options.applyImpl === 'function') return options.applyImpl(body, calls);
      return {
        ok: true, snapshotId: 'snap_tpl_1',
        files: options.applyFiles || [{ rel: 'src/pages/index.astro', exists: true, sha256: 'c'.repeat(64), size: 120 }, { rel: 'src/styles/global.css', exists: true, sha256: 'd'.repeat(64), size: 60 }],
        appliedTemplate: { id: 'warm-paper', version: '1.0.0' },
        warnings: [{ code: 'SKIPPED_PROTECTED', message: '跳过受保护区块 block-1（article-body）' }],
      };
    },
    async listSnapshots(siteId, params) {
      calls.push({ type: 'listSnapshots', siteId, params });
      if (typeof options.listSnapshotsImpl === 'function') return options.listSnapshotsImpl(siteId, params, calls);
      return { ok: true, snapshots: [{ id: 'snap_tpl_1', kind: 'template-apply', label: '应用模板', note: '', createdAt: '2026-12-17T02:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: 'a'.repeat(64), size: 100 }] }, { id: 'snap_save_1', kind: 'save', label: '保存', note: '', createdAt: '2026-12-16T02:00:00.000Z', files: [] }], total: 2 };
    },
    async getSnapshot(siteId, snapshotId) {
      calls.push({ type: 'getSnapshot', siteId, snapshotId });
      if (typeof options.getSnapshotImpl === 'function') return options.getSnapshotImpl(siteId, snapshotId, calls);
      return { ok: true, snapshot: { id: snapshotId, kind: 'template-apply', label: '应用模板', note: '', createdAt: '2026-12-17T02:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: 'a'.repeat(64), size: 100 }] } };
    },
    async planRollback(siteId, snapshotId) {
      calls.push({ type: 'planRollback', siteId, snapshotId });
      if (typeof options.planRollbackImpl === 'function') return options.planRollbackImpl(siteId, snapshotId, calls);
      return { ok: true, planId: 'plan_rb_1', snapshotId, expiresAt: '2099-01-01T00:00:00.000Z', changes: [{ rel: 'src/pages/index.astro', action: 'restore', currentSha: 'c'.repeat(64), currentSize: 120, targetSha: 'a'.repeat(64), targetSize: 100, differs: true }], blocked: [], warnings: [] };
    },
    async rollback(siteId, payload) {
      calls.push({ type: 'rollback', siteId, payload: JSON.parse(JSON.stringify(payload)) });
      if (typeof options.rollbackImpl === 'function') return options.rollbackImpl(siteId, payload, calls);
      return { ok: true, unchanged: false, snapshotId: 'snap_pre_rb_1', rolledBackTo: payload.snapshotId, files: [{ rel: 'src/pages/index.astro', exists: true }], warnings: [] };
    },
    async readFiles() { return { ok: true, files: [] }; },
  };
  return { api, calls };
}

async function mountTemplates({ fixture, api, timers = makeTimers(), overview = { task: null }, draftStore = null }) {
  const dom = makeFakeDom();
  const ctrl = ws.mountWorkspace({
    root: dom.root, doc: dom.doc, win: dom.win, api, siteId: 'site_t', clientId: 'client_t', tabId: 'tab_t',
    pageEntry: fixture.page, openResponse: fixture.openResponse, overview, usedIds: [], onClose() {},
    lockTimers: timers,
    timers: { setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn, setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn },
    ...(draftStore ? { draftStore } : {}),
  });
  await flushAsync();
  return { ctrl, dom, timers, state: ctrl._debug.state, actions: ctrl._debug.actions };
}

function makeFakeFile(name, content, relPath = '') {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
  return {
    name,
    size: bytes.length,
    ...(relPath ? { webkitRelativePath: relPath } : {}),
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
  };
}

/* ================================================================== */
/* 7. 控制器：模板库/详情/沙箱预览/删除                               */
/* ================================================================== */

test('controller 模板库：打开入口/列表信息/兼容性/缩略图与占位/版权提示/内置只读/删除确认与刷新', async () => {
  const fixture = indexFixture();
  const { api, calls } = makeTemplateApi();
  const mounted = await mountTemplates({ fixture, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 工具栏入口 & 页签
    const toolbar0 = dom.elements['[data-ws-toolbar]'].innerHTML;
    assert.ok(toolbar0.includes('data-ws-action="templates-open"'));
    assert.ok(toolbar0.includes('模板库'));
    actions.openTemplatesTab();
    await flushAsync(8);
    assert.equal(state.rightTab, 'templates');
    assert.equal(state.templates.loaded, true);
    assert.equal(state.templates.items.length, 2);
    assert.equal(state.templates.builtinCount, 1);
    assert.equal(state.templates.importedCount, 1);
    const listCall = calls.find((c) => c.type === 'listTemplates');
    assert.equal(listCall.siteId, 'site_t');
    const side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-templates'));
    assert.ok(side.includes('data-ws-template-copyright'));
    assert.ok(side.includes('使用与分发权利'));
    assert.ok(side.includes('不主张模板版权'));
    assert.ok(side.includes('不进行实质性版权审查'));
    assert.ok(side.includes('暖纸风格'));
    assert.ok(side.includes('warm-paper@1.0.0'));
    assert.ok(side.includes('SiteForge 内置'));
    assert.ok(side.includes('MIT'));
    assert.ok(side.includes('整站 / 仅当前页面'));
    assert.ok(side.includes('兼容当前站点'));
    assert.ok(side.includes('演示主题'));
    assert.ok(side.includes('测试作者'));
    assert.ok(side.includes('仅当前页面'));
    assert.ok(side.includes('内置只读'));
    assert.ok(side.includes('已导入'));
    // 缩略图：导入模板有缩略图（fake asset → blob URL 映射为 img src）；内置无图占位
    const assetCall = calls.find((c) => c.type === 'fetchTemplateAsset');
    assert.ok(assetCall, '应带令牌加载缩略图资产');
    assert.equal(assetCall.id, 'demo-theme');
    assert.equal(assetCall.version, '1.0.0');
    assert.equal(assetCall.path, 'assets/thumbnail.png');
    assert.equal(state.templates.thumbnails['demo-theme@1.0.0'].url, 'blob:sfx-thumb-1');
    const side2 = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side2.includes('src="blob:sfx-thumb-1"'));
    assert.ok(side2.includes('data-ws-template-thumb'));
    assert.ok(side2.includes('data-ws-template-thumb-placeholder'));
    assert.ok(side2.includes('无缩略图'));
    // 内置模板删除按钮 disabled（只读）；直接调用删除也不会发请求
    assert.match(side2, /data-ws-action="template-delete" data-template-key="warm-paper@1\.0\.0"[^>]*disabled/);
    assert.ok(side2.includes('内置模板只读，不可删除'));
    const builtinDeleted = await actions.deleteTemplateItem('warm-paper@1.0.0');
    assert.equal(builtinDeleted, false);
    assert.equal(calls.filter((c) => c.type === 'deleteTemplate').length, 0);
    assert.ok(state.templates.deleteState.error.includes('内置模板只读'));
    // 导入模板删除：confirm 取消 → 不请求
    dom.setConfirm(false);
    const canceled = await actions.deleteTemplateItem('demo-theme@1.0.0');
    assert.equal(canceled, false);
    assert.equal(calls.filter((c) => c.type === 'deleteTemplate').length, 0);
    assert.ok(dom.confirmMessages[0].includes('demo-theme@1.0.0'));
    assert.ok(dom.confirmMessages[0].includes('不会修改已应用到站点的文件'));
    // 确认删除 → DELETE + 刷新列表 + 提示不影响已应用站点
    dom.setConfirm(true);
    const beforeList = calls.filter((c) => c.type === 'listTemplates').length;
    const deleted = await actions.deleteTemplateItem('demo-theme@1.0.0');
    await flushAsync(8);
    assert.equal(deleted, true);
    const delCall = calls.find((c) => c.type === 'deleteTemplate');
    assert.equal(delCall.id, 'demo-theme');
    assert.equal(delCall.version, '1.0.0');
    assert.ok(calls.filter((c) => c.type === 'listTemplates').length > beforeList, '删除后应刷新模板列表');
    assert.ok(state.notice.message.includes('已删除导入模板') && state.notice.message.includes('不影响已应用模板的站点文件'));
    assert.equal(calls.filter((c) => c.type === 'save').length, 0, '模板库操作不触发保存');
    // 刷新按钮与空态
    state.templates.items = [];
    state.templates.loaded = true;
    actions.openTemplatesTab();
    await flushAsync(6);
    assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-empty') || state.templates.items.length > 0);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
  // 列表错误态 + 缩略图失败占位
  {
    const fixture = indexFixture();
    const { api } = makeTemplateApi({
      listTemplatesImpl: async () => { const e = new Error('模板库读取失败'); e.code = 'TEMPLATE_CORRUPT'; e.status = 409; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(6);
      assert.ok(mounted.state.templates.error.includes('TEMPLATE_CORRUPT'));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-list-error'));
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  {
    const fixture = indexFixture();
    const { api } = makeTemplateApi({ assetImpl: async () => { const e = new Error('缩略图缺失'); e.code = 'TEMPLATE_ASSET_NOT_FOUND'; e.status = 404; throw e; } });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(10);
      assert.equal(mounted.state.templates.thumbnails['demo-theme@1.0.0'].url, '');
      assert.ok(mounted.state.templates.thumbnails['demo-theme@1.0.0'].error.includes('TEMPLATE_ASSET_NOT_FOUND'));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-thumb-placeholder'));
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
});

test('controller 详情与沙箱预览：detail 接口、sandbox="" + srcdoc + CSP 无脚本无外部资源、不注入主文档、元数据/许可/限制', async () => {
  const fixture = indexFixture();
  const { api, calls } = makeTemplateApi();
  const mounted = await mountTemplates({ fixture, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    actions.openTemplatesTab();
    await flushAsync(8);
    await actions.openTemplateDetail('warm-paper@1.0.0');
    await flushAsync(8);
    assert.equal(state.rightTab, 'templates');
    assert.equal(state.templates.selectedKey, 'warm-paper@1.0.0');
    const detailCall = calls.find((c) => c.type === 'getTemplateDetail');
    assert.equal(detailCall.id, 'warm-paper');
    assert.equal(detailCall.version, '1.0.0');
    assert.equal(detailCall.siteId, 'site_t');
    assert.equal(state.templates.detail.data.id, 'warm-paper');
    const side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-detail'));
    assert.ok(side.includes('data-ws-template-detail-meta'));
    assert.ok(side.includes('作者：SiteForge 内置'));
    assert.ok(side.includes('许可：'));
    assert.ok(side.includes('MIT'));
    assert.ok(side.includes('来源：内置模板库'));
    assert.ok(side.includes('限制与说明：仅替换可替换区块，受保护正文保持不变。'));
    assert.ok(side.includes('沙箱预览说明'));
    assert.ok(side.includes('sandbox=""'), '模板预览 iframe 必须为 opaque sandbox');
    assert.ok(side.includes('data-ws-template-preview'));
    const iframeMatch = side.match(/<iframe[^>]*data-ws-template-preview[^>]*>/);
    assert.ok(iframeMatch, '应渲染模板预览 iframe');
    assert.equal(/allow-scripts|allow-same-origin/.test(iframeMatch[0]), false, '不得允许脚本或同源');
    assert.ok(iframeMatch[0].includes('srcdoc="'), '使用 srcdoc 沙箱文档');
    const srcdocAttr = iframeMatch[0];
    assert.ok(srcdocAttr.includes('Content-Security-Policy'));
    assert.ok(srcdocAttr.includes('default-src'));
    assert.equal(/allow-scripts/.test(srcdocAttr), false);
    assert.equal(/<script/i.test(srcdocAttr), false, 'srcdoc 内不得含脚本标签');
    assert.equal(/onclick|onerror/i.test(srcdocAttr), false, 'srcdoc 内不得含事件属性');
    assert.equal(/https?:\/\//i.test(srcdocAttr), false, 'srcdoc 内不得含外部 URL');
    assert.ok(srcdocAttr.includes('sf-hero-title'));
    // 预览 HTML 仅存在于 iframe srcdoc 属性内，未直接插入编辑器主文档文本节点/其他容器
    assert.equal((side.match(/<iframe/g) || []).length, 1);
    assert.equal(/<section class="hero/.test(side.replace(/srcdoc="[^"]*"/g, '')), false, '模板片段不得直接注入主文档');
    // 关闭详情
    actions.closeTemplateDetail();
    assert.equal(state.templates.selectedKey, '');
    assert.equal(state.templates.detail.data, null);
    // 详情错误
    const bad = makeTemplateApi({ detailImpl: async () => { const e = new Error('模板不存在'); e.code = 'TEMPLATE_NOT_FOUND'; e.status = 404; throw e; } });
    const mounted2 = await mountTemplates({ fixture, api: bad.api });
    try {
      mounted2.actions.openTemplatesTab();
      await flushAsync(8);
      await mounted2.actions.openTemplateDetail('warm-paper@1.0.0');
      await flushAsync(8);
      assert.equal(mounted2.state.templates.detail.error.code, 'TEMPLATE_NOT_FOUND');
      assert.ok(mounted2.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-detail-error="TEMPLATE_NOT_FOUND"'));
    } finally { mounted2.ctrl.destroy(); await flushAsync(2); }
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

/* ================================================================== */
/* 8. 控制器：本地导入预检（zip / 文件夹 / 大小限制 / 逐条错误 / 零改动）*/
/* ================================================================== */

test('controller 本地导入：zip 通过 onChange 选择 → dryRun 预检 → 确认导入刷新；文件夹 files 形态；base64 不写草稿/状态/日志', async () => {
  const fixture = indexFixture();
  const { api, calls } = makeTemplateApi();
  const mounted = await mountTemplates({ fixture, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    actions.openTemplatesTab();
    await flushAsync(8);
    // 通过真实 change 事件（input[type=file]）选择 zip
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7]);
    const zipFile = makeFakeFile('demo-theme-1.0.0.zip', zipBytes);
    const input = { files: [zipFile], hasAttribute: (n) => n === 'data-ws-template-file', getAttribute: (n) => (n === 'data-ws-template-file' ? 'zip' : null), value: '' };
    dom.root.listeners.change[0]({ target: input });
    await flushAsync(12);
    assert.equal(state.templates.importState.phase, 'preflight-ok');
    assert.equal(state.templates.importState.fileName, 'demo-theme-1.0.0.zip');
    const imports = calls.filter((c) => c.type === 'importTemplate');
    assert.equal(imports.length, 1);
    const dryBody = imports[0].body;
    assert.deepEqual(Object.keys(dryBody).sort(), ['base64', 'dryRun', 'fileName', 'kind']);
    assert.equal(dryBody.kind, 'zip');
    assert.equal(dryBody.fileName, 'demo-theme-1.0.0.zip');
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.base64, Buffer.from(zipBytes).toString('base64'));
    // 页面展示预检结果、元数据、警告、确认/取消按钮
    let side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-import-preflight'));
    assert.ok(side.includes('导入预检通过'));
    assert.ok(side.includes('演示主题'));
    assert.ok(side.includes('demo-theme@1.0.0'));
    assert.ok(side.includes('测试作者'));
    assert.ok(side.includes('data-ws-template-import-warnings'));
    assert.ok(side.includes('占位符已内联'));
    assert.ok(side.includes('data-ws-action="template-import-confirm"'));
    assert.ok(side.includes('data-ws-action="template-import-cancel"'));
    // 预检阶段不写草稿/不保存站点/不写 state 明文字段（base64 不进入 state/getState）
    assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    assert.equal(state.draft.saved, false);
    assert.equal(state.draft.dirty, false);
    const exportState = JSON.stringify(ctrl.getState());
    assert.equal(exportState.includes(dryBody.base64), false, 'getState 不得暴露/写入 base64');
    assert.equal(JSON.stringify(state.templates.importState).includes(dryBody.base64), false, 'importState 不得保存 base64');
    assert.equal(JSON.stringify(state.templates).includes(dryBody.base64), false, 'templates state 不得保存 base64');
    // 确认导入：第二次 dryRun=false，同 payload，列表刷新，done 展示
    const listsBefore = calls.filter((c) => c.type === 'listTemplates').length;
    const ok = await actions.confirmTemplateImport();
    await flushAsync(10);
    assert.equal(ok, true);
    const imports2 = calls.filter((c) => c.type === 'importTemplate');
    assert.equal(imports2.length, 2);
    assert.equal(imports2[1].body.dryRun, false);
    assert.deepEqual(Object.keys(imports2[1].body).sort(), ['base64', 'dryRun', 'fileName', 'kind']);
    assert.equal(imports2[1].body.kind, 'zip');
    assert.equal(imports2[1].body.base64, dryBody.base64);
    assert.ok(calls.filter((c) => c.type === 'listTemplates').length > listsBefore, '导入成功后刷新模板列表');
    assert.equal(state.templates.importState.phase, 'done');
    assert.ok(state.notice.message.includes('已导入模板'));
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-import-done'));
    // 重复确认（pending 已清）不发请求
    const again = await actions.confirmTemplateImport();
    assert.equal(again, false);
    assert.equal(calls.filter((c) => c.type === 'importTemplate').length, 2);
    assert.equal(calls.filter((c) => c.type === 'save').length, 0, '导入全程不保存站点');

    // 文件夹导入：通过 change 事件 data-ws-template-dir，多文件 → files:[{path,base64}] dryRun
    const folderFiles = [
      makeFakeFile('manifest.json', '{"id":"folder-tpl"}', 'folder-tpl/manifest.json'),
      makeFakeFile('hero.html', '<section data-sf-block-type="hero"><h1>Hi</h1></section>', 'folder-tpl/blocks/hero.html'),
    ];
    const dirInput = { files: folderFiles, hasAttribute: (n) => n === 'data-ws-template-dir', getAttribute: () => null, value: '' };
    dom.root.listeners.change[0]({ target: dirInput });
    await flushAsync(12);
    const imports3 = calls.filter((c) => c.type === 'importTemplate');
    assert.equal(imports3.length, 3);
    const folderBody = imports3[2].body;
    assert.equal(folderBody.kind, 'files');
    assert.equal(folderBody.dryRun, true);
    assert.equal(folderBody.fileName, 'folder-tpl');
    assert.deepEqual(Object.keys(folderBody).sort(), ['dryRun', 'fileName', 'files', 'kind']);
    assert.deepEqual(folderBody.files.map((f) => f.path), ['folder-tpl/manifest.json', 'folder-tpl/blocks/hero.html']);
    assert.equal(folderBody.files[0].base64, Buffer.from('{"id":"folder-tpl"}').toString('base64'));
    for (const f of folderBody.files) assert.deepEqual(Object.keys(f).sort(), ['base64', 'path']);
    assert.equal(state.templates.importState.phase, 'preflight-ok');
    // 取消预检 → 清理 pending，后续确认不发请求
    actions.cancelTemplateImport();
    assert.equal(state.templates.importState.phase, 'idle');
    const afterCancel = await actions.confirmTemplateImport();
    assert.equal(afterCancel, false);
    assert.equal(calls.filter((c) => c.type === 'importTemplate').length, 3);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller 导入失败与客户端大小限制：逐条中文错误、不刷新库/不改站点/不丢编辑；TEMPLATE_EXISTS/TEMPLATE_INVALID 映射', async () => {
  const fixture = indexFixture();
  // 后端 TEMPLATE_INVALID（dryRun 逐条错误）
  {
    const { api, calls } = makeTemplateApi({
      importImpl: async () => { const e = new Error('模板包校验失败'); e.code = 'TEMPLATE_INVALID'; e.status = 422; e.details = { errors: ['manifest.json 缺少 id 字段', 'blocks/evil.html 包含被禁止的 script 标签', 'theme/theme.css 引用外部 URL'], warnings: ['忽略可选字段'] }; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api });
    const { ctrl, dom, state, actions } = mounted;
    try {
      actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('全部文章 →', '导入失败前本地编辑 →'), label: '编辑', coalesceKey: 'imp-1' });
      actions.openTemplatesTab();
      await flushAsync(8);
      const listsBefore = calls.filter((c) => c.type === 'listTemplates').length;
      const ok = await actions.handleTemplateImportFiles([makeFakeFile('bad.zip', 'not-a-zip')], 'zip');
      await flushAsync(10);
      assert.equal(ok, false);
      assert.equal(state.templates.importState.phase, 'error');
      const info = state.templates.importState.error;
      assert.equal(info.code, 'TEMPLATE_INVALID');
      assert.deepEqual(info.errors, ['manifest.json 缺少 id 字段', 'blocks/evil.html 包含被禁止的 script 标签', 'theme/theme.css 引用外部 URL']);
      assert.equal(info.keepLocal, true);
      const side = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-template-import-error="TEMPLATE_INVALID"'));
      assert.ok(side.includes('manifest.json 缺少 id 字段'));
      assert.ok(side.includes('blocks/evil.html 包含被禁止的 script 标签'));
      assert.ok(side.includes('theme/theme.css 引用外部 URL'));
      assert.ok(side.includes('未导入任何文件') || side.includes('模板库与站点保持不变'));
      // 失败零改动：不刷新列表（仅打开时一次）、不保存、本地编辑/dirty 保留
      assert.equal(calls.filter((c) => c.type === 'listTemplates').length, listsBefore, '导入失败不应刷新模板库列表');
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      assert.ok(state.files['src/pages/index.astro'].content.includes('导入失败前本地编辑 →'));
      assert.deepEqual(ctrl.getState().dirtyRels, ['src/pages/index.astro']);
    } finally { ctrl.destroy(); await flushAsync(2); }
  }
  // TEMPLATE_EXISTS
  {
    const { api } = makeTemplateApi({
      importImpl: async (body) => {
        if (body.dryRun) return { ok: true, dryRun: true, template: { id: 'demo-theme', version: '1.0.0', name: '演示主题', scope: ['site'], blocks: [] }, warnings: [] };
        const e = new Error('模板 id@version 已存在：demo-theme@1.0.0'); e.code = 'TEMPLATE_EXISTS'; e.status = 409; throw e;
      },
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      const pre = await mounted.actions.handleTemplateImportFiles([makeFakeFile('demo.zip', 'abc')], 'zip');
      await flushAsync(8);
      assert.equal(pre, true);
      assert.equal(mounted.state.templates.importState.phase, 'preflight-ok');
      const confirm = await mounted.actions.confirmTemplateImport();
      await flushAsync(8);
      assert.equal(confirm, false);
      assert.equal(mounted.state.templates.importState.phase, 'error');
      assert.equal(mounted.state.templates.importState.error.code, 'TEMPLATE_EXISTS');
      assert.ok(mounted.state.templates.importState.error.title.includes('TEMPLATE_EXISTS'));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-import-error="TEMPLATE_EXISTS"'));
      assert.ok(mounted.state.notice.message.includes('模板库与站点未改变'));
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 客户端大小/类型前置校验：不调用导入 API，不读取内容
  {
    const { api, calls } = makeTemplateApi();
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      const before = calls.filter((c) => c.type === 'importTemplate').length;
      // 非 zip
      const badExt = await mounted.actions.handleTemplateImportFiles([makeFakeFile('demo.tar', 'x')], 'zip');
      assert.equal(badExt, false);
      assert.ok(mounted.state.templates.importState.error.errors[0].includes('.zip'));
      // 超过 10MB 原始大小（不分配实际内存，仅 size 字段）
      const huge = { name: 'huge.zip', size: 10 * 1024 * 1024 + 1, async arrayBuffer() { throw new Error('不应读取超大文件'); } };
      const tooBig = await mounted.actions.handleTemplateImportFiles([huge], 'zip');
      assert.equal(tooBig, false);
      assert.ok(mounted.state.templates.importState.error.errors.some((e) => e.includes('10MB')));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-import-error="TEMPLATE_INVALID"'));
      // 文件夹：单文件 >2MB 与非法路径
      const folder = [
        { name: 'big.bin', size: 2 * 1024 * 1024 + 1, webkitRelativePath: 'tpl/big.bin', async arrayBuffer() { throw new Error('不应读取'); } },
        { name: 'x.txt', size: 1, webkitRelativePath: 'tpl/../x.txt', async arrayBuffer() { throw new Error('不应读取'); } },
      ];
      const folderBad = await mounted.actions.handleTemplateImportFiles(folder, 'files');
      assert.equal(folderBad, false);
      const errors = mounted.state.templates.importState.error.errors;
      assert.ok(errors.some((e) => e.includes('单个文件超过 2MB')));
      assert.ok(errors.some((e) => e.includes('..')));
      assert.equal(calls.filter((c) => c.type === 'importTemplate').length, before, '客户端前置校验失败不得调用导入接口');
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
});

/* ================================================================== */
/* 9. 控制器：scope 规则 / 未保存保护 / plan → 确认 apply / 刷新与回滚  */
/* ================================================================== */

test('controller 应用流程：未保存修改保护（保存后继续/取消）；scope=site 与 scope=page 的 plan 差异；确认 apply 提交 expected/requestId；刷新 page/open、基线、快照并引导回滚', async () => {
  const fixture = indexFixture();
  const t = fixture.t;
  let currentOpenResponse = fixture.openResponse;
  let planSeq = 0;
  let applySeq = 0;
  const { api, calls } = makeTemplateApi({
    openPageImpl: async () => currentOpenResponse,
    planImpl: async (body) => { planSeq += 1; return planFixture(body, { planId: `plan_tpl_${planSeq}` }); },
    applyImpl: async (body, callLog) => {
      applySeq += 1;
      const applied = {
        ok: true, snapshotId: `snap_tpl_${applySeq}`,
        files: [{ rel: 'src/pages/index.astro', exists: true, sha256: 'c'.repeat(64), size: 120 }, { rel: 'src/styles/global.css', exists: true, sha256: 'd'.repeat(64), size: 60 }, { rel: 'src/styles/sf-custom.css', exists: true, sha256: 'e'.repeat(64), size: 80 }],
        appliedTemplate: { id: body.planId.includes('plan_tpl') ? 'warm-paper' : 'x', version: '1.0.0' }, warnings: [{ code: 'SKIPPED_PROTECTED', message: '跳过受保护区块 block-1（article-body）' }],
      };
      // 模拟服务端应用后的磁盘结果：index 内容替换、global 令牌替换、sf-custom 主题更新
      currentOpenResponse = makeOpenResponse(fixture.page, {
        'src/pages/index.astro': t['src/pages/index.astro'].replace('全部文章 →', '最新文章（模板） →'),
        'src/layouts/Base.astro': t['src/layouts/Base.astro'],
        'src/styles/global.css': t['src/styles/global.css'].replace(/--accent\s*:\s*[^;]+;/, '--accent: #123456;'),
        'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
        'src/data/site.json': t['src/data/site.json'],
      });
      return applied;
    },
  });
  const mounted = await mountTemplates({ fixture, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    const relIndex = 'src/pages/index.astro';
    // 打开模板详情并进入应用表单
    actions.openTemplatesTab();
    await flushAsync(8);
    actions.openTemplateApply('warm-paper@1.0.0');
    await flushAsync(10);
    assert.equal(state.templates.apply.templateKey, 'warm-paper@1.0.0');
    let side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-apply'));
    assert.ok(side.includes('data-ws-template-scope="site"'));
    assert.ok(side.includes('data-ws-template-scope="page"'));
    assert.ok(side.includes('X1'), '仅当前页面范围提示不含 tokens/theme（X1）');
    assert.ok(side.includes('data-ws-action="template-plan"'));
    // 本地有未保存修改 → 点击生成计划先进入保存/取消保护，不调用 plan
    actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', '本地未保存修改 →'), label: '编辑', coalesceKey: 'tpl-edit-1' });
    assert.deepEqual(ctrl.getState().dirtyRels, [relIndex]);
    const blockedByDirty = await actions.requestTemplatePlan();
    await flushAsync(4);
    assert.equal(blockedByDirty, false);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0, '有未保存修改时不得直接生成计划');
    assert.ok(state.templates.apply.dirtyGuard);
    assert.deepEqual(state.templates.apply.dirtyGuard.dirtyRels, [relIndex]);
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-dirty-guard'));
    assert.ok(side.includes('data-ws-action="template-dirty-save"'));
    assert.ok(side.includes('data-ws-action="template-dirty-cancel"'));
    assert.ok(side.includes('不会静默丢弃/覆盖'));
    // 取消 → 保留本地修改/草稿，未调用 plan/save
    actions.cancelTemplateDirtyGuard();
    assert.equal(state.templates.apply.dirtyGuard, null);
    assert.ok(state.files[relIndex].content.includes('本地未保存修改 →'));
    assert.deepEqual(ctrl.getState().dirtyRels, [relIndex]);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    // 再次生成计划 → 保存当前修改并继续：先 save 再 plan（scope=site，不含 pageId）
    assert.equal(await actions.requestTemplatePlan(), false);
    const savedPlan = await actions.saveAndContinueTemplateGuard();
    await flushAsync(10);
    assert.equal(savedPlan, true);
    const saveCalls = calls.filter((c) => c.type === 'save');
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].payload.files.length, 1);
    assert.equal(saveCalls[0].payload.files[0].rel, relIndex);
    assert.ok(saveCalls[0].payload.files[0].content.includes('本地未保存修改 →'));
    assert.deepEqual(ctrl.getState().dirtyRels, [], '保存成功后无未保存修改');
    const planCalls = calls.filter((c) => c.type === 'planTemplate');
    assert.equal(planCalls.length, 1);
    assert.equal(planCalls[0].body.siteId, 'site_t');
    assert.equal(planCalls[0].body.templateId, 'warm-paper');
    assert.equal(planCalls[0].body.version, '1.0.0');
    assert.equal(planCalls[0].body.scope, 'site');
    assert.equal(planCalls[0].body.lockId, state.lock.lockId);
    assert.equal(Object.prototype.hasOwnProperty.call(planCalls[0].body, 'pageId'), false, 'scope=site 不提交 pageId');
    assert.deepEqual(Object.keys(planCalls[0].body).sort(), ['lockId', 'scope', 'siteId', 'templateId', 'version']);
    // 展示 changes/impacts/warnings/requiresConfirm
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-plan'));
    assert.ok(side.includes('data-ws-template-plan-changes'));
    assert.ok(side.includes('替换可替换区块 block-2'));
    assert.ok(side.includes('更新主题令牌'));
    assert.ok(side.includes('替换主题样式'));
    assert.ok(side.includes('data-ws-template-plan-impacts'));
    assert.ok(side.includes('page:src/pages/index.astro'));
    assert.ok(side.includes('data-ws-template-plan-warnings'));
    assert.ok(side.includes('SKIPPED_PROTECTED') || side.includes('跳过受保护区块'));
    assert.ok(side.includes('SITE_PLACEHOLDER_INLINED') || side.includes('站点占位符已按当前站点信息内联'));
    assert.ok(side.includes('需要确认'));
    assert.ok(side.includes('data-ws-action="template-apply-confirm"'));
    // 确认应用：expected 来自当前基线；requestId 幂等；应用前快照；刷新 page/open 与快照
    const baseBefore = {
      index: state.files[relIndex].baseline.sha256,
      global: state.files['src/styles/global.css'].baseline.sha256,
      sf: state.files['src/styles/sf-custom.css'].baseline.sha256,
    };
    const openBefore = calls.filter((c) => c.type === 'openPage').length;
    const snapBefore = calls.filter((c) => c.type === 'listSnapshots').length;
    const applied = await actions.confirmTemplateApply();
    await flushAsync(12);
    assert.equal(applied, true);
    const applyCall = calls.find((c) => c.type === 'applyTemplate');
    assert.ok(applyCall);
    const applyBody = applyCall.body;
    assert.deepEqual(Object.keys(applyBody).sort(), ['expected', 'lockId', 'planId', 'requestId', 'siteId']);
    assert.equal(applyBody.siteId, 'site_t');
    assert.equal(applyBody.planId, 'plan_tpl_1');
    assert.equal(applyBody.lockId, state.lock.lockId);
    assert.match(applyBody.requestId, /^[A-Za-z0-9._:-]+$/);
    assert.deepEqual(applyBody.expected, { [relIndex]: baseBefore.index, 'src/styles/global.css': baseBefore.global, 'src/styles/sf-custom.css': baseBefore.sf });
    // 刷新：重新 page/open、基线更新、dirty 清空、历史快照刷新、结果与回滚入口
    assert.ok(calls.filter((c) => c.type === 'openPage').length > openBefore, '应用成功后应重新 page/open');
    assert.ok(calls.filter((c) => c.type === 'listSnapshots').length > snapBefore, '应用成功后应刷新快照历史');
    assert.deepEqual(ctrl.getState().dirtyRels, [], '应用成功后无未保存修改');
    assert.ok(state.files[relIndex].content.includes('最新文章（模板） →'), '页面内容刷新为应用后磁盘内容');
    assert.notEqual(state.files[relIndex].baseline.sha256, baseBefore.index, '基线已刷新');
    assert.ok(state.files['src/styles/global.css'].content.includes('#123456'));
    assert.equal(state.templates.apply.applying, false);
    assert.equal(state.templates.apply.plan, null);
    assert.equal(state.templates.apply.error, null);
    assert.equal(state.templates.apply.result.snapshotId, 'snap_tpl_1');
    assert.equal(state.templates.apply.result.filesCount, 3);
    assert.equal(state.templates.apply.result.scope, 'site');
    assert.ok(state.templates.apply.result.rollbackHint.includes('snap_tpl_1'));
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-apply-result'));
    assert.ok(side.includes('data-ws-template-snapshot-id'));
    assert.ok(side.includes('snap_tpl_1'));
    assert.ok(side.includes('data-ws-template-rollback-hint'));
    assert.ok(side.includes('snap_tpl_1'));
    assert.ok(side.includes('data-ws-action="template-rollback"'));
    assert.ok(side.includes('data-snapshot-id="snap_tpl_1"'));
    assert.ok(side.includes('回滚到应用前快照'));
    assert.ok(side.includes('应用前快照'));
    assert.ok(side.includes('data-ws-template-result-warnings'));
    assert.ok(state.notice.message.includes('已应用模板并刷新编辑器'));
    assert.ok(state.notice.message.includes('snap_tpl_1'));
    assert.equal(calls.filter((c) => c.type === 'rollback').length, 0, '应用不自动回滚');
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);

    // scope=page：同一模板选择仅当前页面 → plan payload 含 pageId；仅页面变更文件
    actions.setTemplateScope('page');
    assert.equal(state.templates.apply.scope, 'page');
    state.templates.apply.result = null; // 便于观察新的 plan 面板
    // 重新打开应用表单（result 不阻塞）
    const applyPage = await actions.requestTemplatePlan();
    await flushAsync(10);
    assert.equal(applyPage, true);
    const planCalls2 = calls.filter((c) => c.type === 'planTemplate');
    assert.equal(planCalls2.length, 2);
    assert.equal(planCalls2[1].body.scope, 'page');
    assert.equal(planCalls2[1].body.pageId, 'page:src/pages/index.astro');
    assert.equal(planCalls2[1].body.lockId, state.lock.lockId);
    assert.equal(planCalls2[1].body.templateId, 'warm-paper');
    assert.deepEqual(Object.keys(planCalls2[1].body).sort(), ['lockId', 'pageId', 'scope', 'siteId', 'templateId', 'version']);
    assert.equal(state.templates.apply.plan.scope, 'page');
    assert.equal(state.templates.apply.plan.pageId, 'page:src/pages/index.astro');
    assert.deepEqual(state.templates.apply.plan.files, [relIndex], 'scope=page 计划只涉及当前页面（不含 tokens/theme 文件）');
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('仅当前页面'));
    assert.ok(side.includes('仅替换当前页标记区块'));
    assert.ok(side.includes('不含主题令牌/主题样式'));
    // scope=page 确认应用：expected 仅包含该页面基线
    const indexShaNow = state.files[relIndex].baseline.sha256;
    const applyPageOk = await actions.confirmTemplateApply();
    await flushAsync(12);
    assert.equal(applyPageOk, true);
    const applyCalls2 = calls.filter((c) => c.type === 'applyTemplate');
    assert.equal(applyCalls2.length, 2);
    assert.deepEqual(applyCalls2[1].body.expected, { [relIndex]: indexShaNow }, 'scope=page 仅提交当前页面 expected');
    assert.notEqual(applyCalls2[1].body.requestId, applyCalls2[0].body.requestId, '新的计划使用新 requestId');
    assert.equal(applyCalls2[1].body.planId, 'plan_tpl_2');
    assert.equal(state.templates.apply.result.scope, 'page');
    assert.ok(state.templates.apply.result.scopeLabel.includes('仅当前页面'));
    assert.equal(calls.filter((c) => c.type === 'rollback').length, 0);
    assert.equal(calls.filter((c) => c.type === 'save').length, 1, '仅保护流程中的保存调用一次，其余模板操作不触发保存');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller 应用禁用条件：无锁/只读/站点繁忙/scope 不兼容/无页面时按钮与动作均被阻止且不发 plan/apply 请求', async () => {
  // 站点繁忙
  {
    const fixture = indexFixture();
    const { api, calls } = makeTemplateApi();
    const mounted = await mountTemplates({ fixture, api, overview: { task: { busy: true } } });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-template-apply-blocked'));
      assert.ok(side.includes('站点有任务正在进行'));
      assert.match(side, /data-ws-action="template-plan"[^>]*disabled/);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
      assert.equal(mounted.state.templates.apply.planError.code, 'TEMPLATE_BLOCKED');
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 只读（写锁被占用）
  {
    const fixture = indexFixture();
    const { api, calls } = makeTemplateApi({
      lockImpl: async (siteId, body) => (body.op === 'acquire'
        ? { granted: false, role: 'read', reason: 'LOCK_HELD', holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他窗口' }, expiresAt: '2099-01-01T00:00:30.000Z' }
        : { released: true }),
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      assert.equal(mounted.state.lock.status, 'readonly');
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('当前只读'));
      assert.match(side, /data-ws-action="template-plan"[^>]*disabled/);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
      // 模板库仍可浏览/详情预览（只读浏览不阻止）
      assert.equal(mounted.state.templates.loaded, true);
      assert.equal(mounted.state.templates.detail.data.id, 'warm-paper');
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 写锁丢失 → 应用表单禁用，confirmation 不请求
  {
    const fixture = indexFixture();
    const { api, calls } = makeTemplateApi();
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      mounted.state.lockClient.applyLost({ reason: 'taken_over', holder: { clientId: 'other' } });
      mounted.actions.openTemplatesTab();
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('写锁已丢失'));
      assert.match(side, /data-ws-action="template-plan"[^>]*disabled/);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 不兼容模板：列表应用按钮 disabled，详情内应用按钮 disabled，直接调用不产生计划
  {
    const fixture = indexFixture();
    const { api, calls } = makeTemplateApi({
      listTemplatesImpl: async () => ({ ok: true, builtinCount: 0, templates: [importedSummary()] }),
      detailImpl: async () => ({ ok: true, ...templateDetail({ ...importedSummary(), compatible: false, incompatibleReason: '模板目标不兼容当前站点（测试）', blocks: [{ blockType: 'hero', path: 'blocks/hero.html', html: '<h1>Hi</h1>' }], files: [] }) }),
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      const side0 = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.match(side0, /data-ws-action="template-apply-open"[^>]*disabled/);
      assert.ok(side0.includes('不兼容当前站点'));
      assert.ok(side0.includes('data-ws-template-incompatible-reason'));
      mounted.actions.openTemplateApply('demo-theme@1.0.0');
      await flushAsync(10);
      const side1 = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.match(side1, /data-ws-action="template-plan"[^>]*disabled/);
      assert.ok(side1.includes('模板目标不兼容当前站点'));
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
});

/* ================================================================== */
/* 10. 控制器：应用错误 / 重试幂等 / 回滚入口                          */
/* ================================================================== */

test('controller 应用错误：TEMPLATE_NO_APPLICABLE_BLOCK / PLAN_STALE / CONFLICT / LOCK_LOST / SITE_BUSY 中文提示并保留编辑；网络重试复用 requestId', async () => {
  const fixture = indexFixture();
  const relIndex = 'src/pages/index.astro';
  // plan 阶段 TEMPLATE_NO_APPLICABLE_BLOCK
  {
    const { api, calls } = makeTemplateApi({
      planImpl: async () => { const e = new Error('模板没有可应用的目标区块'); e.code = 'TEMPLATE_NO_APPLICABLE_BLOCK'; e.status = 422; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      assert.equal(mounted.state.templates.apply.planError.code, 'TEMPLATE_NO_APPLICABLE_BLOCK');
      assert.ok(mounted.state.templates.apply.planError.title.includes('TEMPLATE_NO_APPLICABLE_BLOCK'));
      assert.ok(mounted.state.templates.apply.planError.hint.includes('本地修改与草稿未受影响'));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-template-plan-error="TEMPLATE_NO_APPLICABLE_BLOCK"'));
      assert.equal(mounted.state.templates.apply.plan, null);
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // apply 阶段 PLAN_STALE / CONFLICT / LOCK_LOST / SITE_BUSY；保留本地编辑/草稿；不调用 save；无回滚自动发生
  for (const scenario of [
    { code: 'PLAN_STALE', status: 409, message: '目标区块已不存在或不再可替换' },
    { code: 'CONFLICT', status: 409, message: '磁盘文件已变化' },
    { code: 'LOCK_LOST', status: 409, message: '编辑锁已被接管或失效' },
    { code: 'SITE_BUSY', status: 409, message: '该站点已有任务正在运行' },
  ]) {
    const { api, calls } = makeTemplateApi({
      stateImpl: scenario.code === 'LOCK_LOST'
        ? () => ({ ok: true, lock: { active: true, mine: false, holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他会话' } }, task: { busy: false }, cursor: 1, events: [] })
        : undefined,
      applyImpl: async () => { const e = new Error(scenario.message); e.code = scenario.code; e.status = scenario.status; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      assert.equal(await mounted.actions.requestTemplatePlan(), true);
      await flushAsync(8);
      const planBefore = mounted.state.templates.apply.plan;
      assert.ok(planBefore);
      const applied = await mounted.actions.confirmTemplateApply();
      await flushAsync(10);
      assert.equal(applied, false);
      const info = mounted.state.templates.apply.error;
      assert.equal(info.code, scenario.code);
      assert.ok(info.title.includes(scenario.code));
      assert.ok(info.message.length > 4);
      assert.ok(info.hint.length > 2);
      assert.equal(info.keepLocal, true);
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes(`data-ws-template-apply-error="${scenario.code}"`));
      assert.ok(side.includes(scenario.message));
      assert.equal(calls.filter((c) => c.type === 'save').length, 0, '应用失败不自动保存');
      assert.equal(calls.filter((c) => c.type === 'rollback').length, 0, '应用失败不自动回滚');
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
      assert.ok(mounted.state.notice.message.includes('本地编辑与草稿已保留'));
      if (scenario.code === 'PLAN_STALE' || scenario.code === 'CONFLICT') {
        assert.equal(mounted.state.templates.apply.plan, null, '过期/冲突后需重新生成计划');
      } else {
        assert.ok(mounted.state.templates.apply.plan, '未过期错误保留计划可重试');
      }
      if (scenario.code === 'LOCK_LOST') assert.equal(mounted.state.lock.status, 'lost');
      if (scenario.code === 'SITE_BUSY') assert.equal(mounted.state.taskBusy, true);
      // 本地 dirty 保留：在错误后仍可编辑并触发 dirty guard（不发请求）
      const rel = relIndex;
      mounted.actions.applyContentEdit({ rel, content: mounted.state.files[rel].content.replace('全部文章 →', `错误后编辑 ${scenario.code} →`), label: '编辑', coalesceKey: `err-${scenario.code}` });
      assert.deepEqual(ctrlDirty(mounted.ctrl), [rel]);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 网络错误（响应丢失）→ 同计划/锁/expected 重试复用 requestId；成功后新计划新 requestId
  {
    let failOnce = true;
    const { api, calls } = makeTemplateApi({
      applyImpl: async (body) => {
        if (failOnce) { failOnce = false; const e = new Error('无法连接本地服务'); e.code = 'NETWORK'; e.status = 0; throw e; }
        return { ok: true, snapshotId: 'snap_tpl_net', files: [{ rel: 'src/pages/index.astro', exists: true, sha256: 'c'.repeat(64), size: 100 }], appliedTemplate: { id: 'warm-paper', version: '1.0.0' }, warnings: [] };
      },
    });
    const mounted = await mountTemplates({ fixture, api });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      assert.equal(await mounted.actions.requestTemplatePlan(), true);
      await flushAsync(8);
      const first = await mounted.actions.confirmTemplateApply();
      await flushAsync(8);
      assert.equal(first, false);
      assert.equal(mounted.state.templates.apply.error.code, 'NETWORK');
      assert.equal(mounted.state.templates.apply.attempt.reusable, true);
      assert.ok(mounted.state.templates.apply.plan, '网络错误保留计划');
      const retry = await mounted.actions.confirmTemplateApply();
      await flushAsync(12);
      assert.equal(retry, true);
      const applies = calls.filter((c) => c.type === 'applyTemplate');
      assert.equal(applies.length, 2);
      assert.equal(applies[1].body.requestId, applies[0].body.requestId, '同计划+锁+expected 的网络重试复用 requestId（幂等）');
      assert.equal(applies[1].body.planId, applies[0].body.planId);
      assert.equal(mounted.state.templates.apply.result.snapshotId, 'snap_tpl_net');
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
});

function ctrlDirty(ctrl) { return ctrl._debug.state.dirtyRels ? ctrl._debug.state.dirtyRels() : ctrl.getState().dirtyRels; }

test('controller 应用后回滚入口：一键进入历史并生成回滚计划（复用快照 plan/rollback），确认回滚后刷新；无锁/快照缺失有中文提示', async () => {
  const fixture = indexFixture();
  const t = fixture.t;
  let currentOpenResponse = fixture.openResponse;
  const { api, calls } = makeTemplateApi({
    openPageImpl: async () => currentOpenResponse,
    getSnapshotImpl: async (siteId, snapshotId) => ({
      ok: true,
      snapshot: { id: snapshotId, kind: 'template-apply', label: '应用模板 warm-paper@1.0.0', note: '', createdAt: '2026-12-17T02:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: 'a'.repeat(64), size: 100 }] },
    }),
  });
  const mounted = await mountTemplates({ fixture, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 应用成功产生 snap_tpl_1
    actions.openTemplatesTab();
    await flushAsync(8);
    actions.openTemplateApply('warm-paper@1.0.0');
    await flushAsync(10);
    assert.equal(await actions.requestTemplatePlan(), true);
    await flushAsync(8);
    assert.equal(await actions.confirmTemplateApply(), true);
    await flushAsync(12);
    assert.equal(state.templates.apply.result.snapshotId, 'snap_tpl_1');
    // 回滚入口：切到历史、加载快照、详情、生成回滚计划
    const planned = await actions.templateStartRollback('snap_tpl_1');
    await flushAsync(12);
    assert.equal(planned, true);
    assert.equal(state.rightTab, 'history');
    assert.ok(calls.some((c) => c.type === 'listSnapshots'));
    assert.ok(calls.some((c) => c.type === 'getSnapshot' && c.snapshotId === 'snap_tpl_1'));
    assert.ok(calls.some((c) => c.type === 'planRollback' && c.snapshotId === 'snap_tpl_1'));
    assert.ok(state.snapshots.plan, '应生成回滚计划（复用既有快照 plan UI）');
    assert.equal(state.snapshots.plan.summary.snapshotId, 'snap_tpl_1');
    assert.ok(state.snapshots.plan.summary.hasChanges);
    let side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-action="snapshot-rollback-confirm"'));
    assert.ok(side.includes('确认回滚'));
    assert.ok(state.notice.message.includes('已打开版本历史并生成回滚计划'));
    assert.ok(state.notice.message.includes('snap_tpl_1'));
    assert.ok(state.notice.message.includes('不会自动构建或部署'));
    // 确认回滚（复用既有 confirmSnapshotRollback）→ rollback API、再次 page/open、刷新历史与提示（回滚前自动再快照由服务端保证）
    dom.setConfirm(true);
    currentOpenResponse = fixture.openResponse;
    const openBefore = calls.filter((c) => c.type === 'openPage').length;
    await actions.confirmSnapshotRollback();
    await flushAsync(12);
    const rbCall = calls.find((c) => c.type === 'rollback');
    assert.ok(rbCall, '应调用 rollback');
    assert.equal(rbCall.payload.snapshotId, 'snap_tpl_1');
    assert.equal(rbCall.payload.lockId, state.lock.lockId);
    assert.ok(calls.filter((c) => c.type === 'openPage').length > openBefore, '回滚成功后重新 page/open 刷新');
    assert.ok(state.snapshots.message.includes('已回滚到快照 snap_tpl_1'));
    assert.ok(state.snapshots.message.includes('回滚前已自动再快照'));
    assert.ok(state.snapshots.message.includes('snap_pre_rb_1'));
    // 历史页签仍展示刷新后的快照列表
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('snap_tpl_1'));
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
    // 无写锁时回滚入口：给出中文错误，不调用 planRollback
    state.lockClient.applyLost({ reason: 'taken_over', holder: { clientId: 'other' } });
    const plansBefore = calls.filter((c) => c.type === 'planRollback').length;
    const noLock = await actions.templateStartRollback('snap_tpl_1');
    await flushAsync(6);
    assert.equal(noLock, false);
    assert.ok(state.snapshots.error.includes('未持有写锁'));
    assert.equal(calls.filter((c) => c.type === 'planRollback').length, plansBefore);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
  // 快照缺失
  {
    const { api, calls } = makeTemplateApi({ listSnapshotsImpl: async () => ({ ok: true, snapshots: [], total: 0 }) });
    const mounted2 = await mountTemplates({ fixture, api });
    try {
      const ok = await mounted2.actions.templateStartRollback('snap_missing');
      await flushAsync(8);
      assert.equal(ok, false);
      assert.ok(mounted2.state.snapshots.error.includes('未找到应用前快照 snap_missing'));
      assert.equal(calls.filter((c) => c.type === 'planRollback').length, 0);
    } finally { mounted2.ctrl.destroy(); await flushAsync(2); }
  }
});

/* ================================================================== */
/* 11. 模板应用成功统一草稿收尾（旧草稿 prompt 归档 + 清除，不被覆盖）  */
/* ================================================================== */

function fixtureFilesMap(fixture) {
  const map = {};
  for (const f of fixture.openResponse.files) map[f.rel] = f;
  return map;
}

test('controller 模板应用成功统一草稿收尾：旧草稿 prompt 归档为 pre-draft 副本并清除，横幅/恢复入口失效，已应用内容不被旧稿覆盖', async () => {
  const fixture = indexFixture();
  const pageId = fixture.page.id;
  const rel = 'src/pages/index.astro';
  const baseFiles = fixtureFilesMap(fixture);
  const baseIndex = baseFiles[rel].content;
  // seed 旧草稿 prompt（dirty 为空，尚未解决）
  const adapter = drafts.createMemoryAdapter();
  const store = drafts.createDraftStore({ adapter });
  await store.save({
    siteId: 'site_t', pageId,
    files: { [rel]: { content: baseIndex.replace('全部文章 →', '旧草稿内容 →'), baseline: { ...baseFiles[rel].baseline } } },
    meta: { pageId },
  });
  let currentOpenResponse = fixture.openResponse;
  const { api, calls } = makeTemplateApi({
    openPageImpl: async () => currentOpenResponse,
    applyImpl: async () => {
      currentOpenResponse = makeOpenResponse(fixture.page, {
        'src/pages/index.astro': baseIndex.replace('全部文章 →', '模板应用后内容 →'),
        'src/layouts/Base.astro': baseFiles['src/layouts/Base.astro'].content,
        'src/styles/global.css': baseFiles['src/styles/global.css'].content,
        'src/styles/sf-custom.css': baseFiles['src/styles/sf-custom.css'].content,
        'src/data/site.json': baseFiles['src/data/site.json'].content,
      });
      return {
        ok: true, snapshotId: 'snap_tpl_prompt_1',
        files: [{ rel, exists: true, sha256: 'c'.repeat(64), size: 120 }],
        appliedTemplate: { id: 'warm-paper', version: '1.0.0' }, warnings: [],
      };
    },
  });
  const mounted = await mountTemplates({ fixture, api, draftStore: store });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 打开时检测到旧草稿提示；提示阶段不覆盖文件
    assert.notEqual(state.draft.prompt, null, '打开应检测到未解决旧草稿 prompt');
    assert.equal(ctrl.getState().draft.prompt, true);
    let banner = dom.elements['[data-ws-banner]'].innerHTML;
    assert.ok(banner.includes('data-ws-draft-prompt'));
    assert.ok(banner.includes('data-ws-action="draft-restore"'));
    assert.ok(banner.includes('data-ws-action="draft-discard"'));
    assert.ok(state.files[rel].content.includes('全部文章 →'));
    assert.equal(state.files[rel].content.includes('旧草稿内容 →'), false, '提示阶段不自动覆盖当前文件');
    assert.deepEqual(ctrl.getState().dirtyRels, []);

    // 模板库 plan → 确认 apply
    actions.openTemplatesTab();
    await flushAsync(8);
    actions.openTemplateApply('warm-paper@1.0.0');
    await flushAsync(10);
    assert.equal(state.templates.apply.dirtyGuard, null, '无未保存修改时无需 dirtyGuard');
    assert.equal(await actions.requestTemplatePlan(), true);
    await flushAsync(8);
    assert.ok(state.templates.apply.plan);
    assert.notEqual(state.draft.prompt, null, '生成计划阶段不应提前清除/归档旧草稿提示');
    const applied = await actions.confirmTemplateApply();
    await flushAsync(14);
    assert.equal(applied, true);

    // 统一草稿收尾：prompt/plan/record 清除，横幅无旧稿提示/恢复入口，restoreDraftPrompt 返回 false
    assert.equal(state.draft.prompt, null, '应用成功后 prompt 清除');
    assert.equal(state.draft.plan, null);
    assert.equal(state.draft.record, null);
    assert.equal(ctrl.getState().draft.prompt, false);
    banner = dom.elements['[data-ws-banner]'].innerHTML;
    assert.equal(banner.includes('data-ws-draft-prompt'), false, '横幅不再显示旧草稿提示');
    assert.equal(/data-ws-action="draft-(?:restore|discard)"/.test(banner), false, '恢复/丢弃入口不可用');
    assert.equal(await actions.restoreDraftPrompt(), false, 'restoreDraftPrompt 必须返回 false');
    // 旧稿归档为 `${pageId}::pre-draft:<ts>` 副本；own 草稿在无脏内容时删除
    const records = await store.list('site_t');
    const preCopies = records.filter((r) => String(r.pageId || '').startsWith(`${pageId}::pre-draft:`));
    assert.equal(preCopies.length, 1, '旧草稿应归档为一份 pre-draft 副本');
    assert.ok(preCopies[0].files[rel].content.includes('旧草稿内容 →'), 'pre-draft 副本保留旧草稿内容');
    assert.equal(preCopies[0].files[rel].content.includes('模板应用后内容 →'), false);
    assert.equal(await store.load({ siteId: 'site_t', pageId }), null, '无脏内容时 own 草稿已删除');
    assert.equal(state.draft.lastCopy?.pageId, preCopies[0].pageId);
    // 已应用内容不被旧稿覆盖
    assert.ok(state.files[rel].content.includes('模板应用后内容 →'));
    assert.equal(state.files[rel].content.includes('旧草稿内容 →'), false, '旧稿不能覆盖已应用内容');
    assert.deepEqual(ctrl.getState().dirtyRels, []);
    assert.equal(state.templates.apply.result.snapshotId, 'snap_tpl_prompt_1');
    assert.equal(state.templates.apply.result.preservedLocalCount, 0);
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
    assert.equal(calls.filter((c) => c.type === 'save').length, 0, '模板应用不自动保存站点文件');
    assert.ok(calls.filter((c) => c.type === 'openPage').length >= 1, '应用成功后重新 page/open 刷新');
    // 再次点击恢复入口动作也不会恢复旧稿（按钮已不在 DOM；动作返回 false）
    assert.equal(await actions.restoreDraftPrompt(), false);
    assert.equal(state.files[rel].content.includes('旧草稿内容 →'), false);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller 模板应用期间产生新本地编辑（dirty 分支）+ 旧草稿 prompt：旧稿仍归档，新编辑保留为未保存修改，不被旧稿覆盖', async () => {
  const fixture = indexFixture();
  const pageId = fixture.page.id;
  const rel = 'src/pages/index.astro';
  const baseFiles = fixtureFilesMap(fixture);
  const baseIndex = baseFiles[rel].content;
  const adapter = drafts.createMemoryAdapter();
  const store = drafts.createDraftStore({ adapter });
  await store.save({
    siteId: 'site_t', pageId,
    files: { [rel]: { content: baseIndex.replace('全部文章 →', '旧草稿内容 →'), baseline: { ...baseFiles[rel].baseline } } },
    meta: { pageId },
  });
  let releaseApply = null;
  let notifyApplyStarted = null;
  const applyStarted = new Promise((resolve) => { notifyApplyStarted = resolve; });
  let currentOpenResponse = fixture.openResponse;
  const { api, calls } = makeTemplateApi({
    openPageImpl: async () => currentOpenResponse,
    applyImpl: async () => {
      notifyApplyStarted();
      await new Promise((resolve) => { releaseApply = resolve; });
      currentOpenResponse = makeOpenResponse(fixture.page, {
        'src/pages/index.astro': baseIndex.replace('全部文章 →', '模板应用后内容 →'),
        'src/layouts/Base.astro': baseFiles['src/layouts/Base.astro'].content,
        'src/styles/global.css': baseFiles['src/styles/global.css'].content,
        'src/styles/sf-custom.css': baseFiles['src/styles/sf-custom.css'].content,
        'src/data/site.json': baseFiles['src/data/site.json'].content,
      });
      return {
        ok: true, snapshotId: 'snap_tpl_prompt_dirty',
        files: [{ rel, exists: true, sha256: 'd'.repeat(64), size: 120 }],
        appliedTemplate: { id: 'warm-paper', version: '1.0.0' }, warnings: [],
      };
    },
  });
  const timers = makeTimers();
  const mounted = await mountTemplates({ fixture, api, draftStore: store, timers });
  const { ctrl, dom, state, actions } = mounted;
  try {
    assert.notEqual(state.draft.prompt, null);
    actions.openTemplatesTab();
    await flushAsync(8);
    actions.openTemplateApply('warm-paper@1.0.0');
    await flushAsync(10);
    assert.equal(await actions.requestTemplatePlan(), true);
    await flushAsync(8);
    assert.ok(state.templates.apply.plan);
    // 发起 apply（applyTemplate 挂起），期间用户在编辑器继续本地编辑
    const applyPromise = actions.confirmTemplateApply();
    await applyStarted;
    actions.applyContentEdit({
      rel,
      content: state.files[rel].content.replace('全部文章 →', '应用期间本地新编辑 →'),
      label: '应用期间编辑', coalesceKey: 'tpl-during-apply',
    });
    assert.deepEqual(ctrl.getState().dirtyRels, [rel], '应用期间编辑产生未保存修改');
    assert.equal(state.draft.prompt, null, '编辑时旧 prompt 已按既有逻辑归档清除');
    releaseApply();
    const ok = await applyPromise;
    await flushAsync(14);
    assert.equal(ok, true);
    // 统一草稿收尾：旧 prompt 清除，恢复入口不可用
    assert.equal(state.draft.prompt, null);
    assert.equal(state.draft.plan, null);
    assert.equal(state.draft.record, null);
    assert.equal(ctrl.getState().draft.prompt, false);
    const banner = dom.elements['[data-ws-banner]'].innerHTML;
    assert.equal(banner.includes('data-ws-draft-prompt'), false);
    assert.equal(/data-ws-action="draft-(?:restore|discard)"/.test(banner), false);
    assert.equal(await actions.restoreDraftPrompt(), false, 'restoreDraftPrompt 返回 false');
    // 旧草稿归档为 pre-draft 副本（旧稿内容，不是应用期间的新编辑）
    const records = await store.list('site_t');
    const preCopies = records.filter((r) => String(r.pageId || '').startsWith(`${pageId}::pre-draft:`));
    assert.equal(preCopies.length, 1, '旧草稿归档为一份 pre-draft 副本');
    assert.ok(preCopies[0].files[rel].content.includes('旧草稿内容 →'));
    assert.equal(preCopies[0].files[rel].content.includes('应用期间本地新编辑 →'), false);
    assert.equal(preCopies[0].files[rel].content.includes('模板应用后内容 →'), false);
    // dirty 分支：应用期间的新编辑保留为未保存修改，不被旧稿/模板回读覆盖
    assert.ok(state.files[rel].content.includes('应用期间本地新编辑 →'), '应用期间本地新编辑保留');
    assert.equal(state.files[rel].content.includes('旧草稿内容 →'), false, '旧稿不能覆盖新编辑');
    assert.equal(state.files[rel].content.includes('模板应用后内容 →'), false, '本地新编辑基于应用前内容，保留为未保存修改');
    assert.deepEqual(ctrl.getState().dirtyRels, [rel]);
    assert.equal(state.draft.dirty, true);
    assert.equal(state.templates.apply.result.snapshotId, 'snap_tpl_prompt_dirty');
    assert.equal(state.templates.apply.result.preservedLocalCount, 1);
    assert.ok(state.notice.message.includes('1 个本地修改已保留为未保存修改'));
    assert.ok(state.files[rel].baseline && typeof state.files[rel].baseline.sha256 === 'string', '基线已刷新为应用后结果');
    // 防抖后 own 草稿保存应用期间的新编辑；pre-draft 副本仍保留旧稿
    timers.run((t) => t.ms === 1500);
    await flushAsync(12);
    const own = await store.load({ siteId: 'site_t', pageId });
    assert.ok(own, 'dirty 分支应保存 own 草稿');
    assert.ok(own.files[rel].content.includes('应用期间本地新编辑 →'));
    assert.equal(own.files[rel].content.includes('旧草稿内容 →'), false);
    const afterRecords = await store.list('site_t');
    const preAfter = afterRecords.filter((r) => String(r.pageId || '').startsWith(`${pageId}::pre-draft:`));
    assert.equal(preAfter.length, 1);
    assert.ok(preAfter[0].files[rel].content.includes('旧草稿内容 →'));
    assert.equal(calls.filter((c) => c.type === 'save').length, 0, '模板应用不自动保存站点文件');
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

/* ================================================================== */
/* 12. 静态边界：无网络抓取/无 base64 持久化/无脚本/只经 api 封装       */
/* ================================================================== */

test('controller 站点层级/能力不支持模板应用：capabilities.templates=false 展示原因并禁用 plan/apply（零请求），详情/导入/删除库级操作仍可用', async () => {
  const fixture = indexFixture();
  const { api, calls } = makeTemplateApi();
  const mounted = await mountTemplates({
    fixture, api,
    overview: { task: null, level: 'L1-old', capabilities: { templates: false } },
  });
  const { dom, state, actions } = mounted;
  try {
    actions.openTemplatesTab();
    await flushAsync(10);
    assert.equal(calls.filter((c) => c.type === 'listTemplates').length, 1, '模板库仍应拉取列表以支持查看/管理');
    assert.equal(state.templates.templatesSupported, false);
    assert.ok(state.templates.siteIncompatibleReason.includes('当前站点层级不支持模板应用'));
    assert.ok(state.templates.siteIncompatibleReason.includes('L1-old'));
    assert.ok(state.templates.items.length >= 2);
    assert.ok(state.templates.items.every((item) => item.compatible === false && item.incompatibleReason.includes('当前站点层级不支持模板应用')));
    let side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-site-blocked'));
    assert.ok(side.includes('当前站点层级不支持模板应用'));
    assert.ok((side.match(/data-ws-template-level-reason/g) || []).length >= 2, '每个模板都应显示层级/能力原因');
    assert.equal(side.includes('data-template-compatible="1"'), false);
    const applyOpenButtons = side.match(/<button[^>]*data-ws-action="template-apply-open"[^>]*>/g) || [];
    assert.equal(applyOpenButtons.length >= 2, true);
    assert.ok(applyOpenButtons.every((b) => b.includes('disabled')), '列表应用按钮全部禁用');
    assert.ok(applyOpenButtons.every((b) => b.includes('当前站点层级不支持模板应用')), '应用按钮 title 显示层级原因');
    // 直接调用 openTemplateApply：不请求详情（不进应用表单），提示层级原因
    const detailBefore = calls.filter((c) => c.type === 'getTemplateDetail').length;
    assert.equal(actions.openTemplateApply('warm-paper@1.0.0'), false);
    await flushAsync(4);
    assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, detailBefore, '层级不支持时不应发起应用详情请求');
    assert.ok(state.templates.notice.message.includes('当前站点层级不支持模板应用'));
    // 详情与沙箱预览仍可查看（库级只读）
    await actions.openTemplateDetail('warm-paper@1.0.0');
    await flushAsync(8);
    assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, detailBefore + 1);
    assert.ok(state.templates.detail.data);
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-detail-incompatible'));
    assert.ok(side.includes('data-ws-template-detail-level-reason'));
    assert.ok(side.includes('当前站点层级不支持模板应用'));
    // plan/apply 直接调用均被阻止且零 API 请求
    assert.equal(await actions.requestTemplatePlan(), false);
    await flushAsync(4);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
    assert.equal(state.templates.apply.planError.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
    assert.ok(state.templates.apply.planError.title.includes('当前站点层级不支持模板应用'));
    assert.equal(state.templates.apply.planError.keepLocal, true);
    assert.equal(state.templates.apply.planError.retryable, false);
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-site-blocked'));
    assert.ok(side.includes('当前站点层级不支持模板应用'));
    assert.equal(await actions.confirmTemplateApply(), false);
    await flushAsync(4);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
    assert.equal(state.templates.apply.error.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
    // 库级删除仍可用
    dom.setConfirm(true);
    assert.equal(await actions.deleteTemplateItem('demo-theme@1.0.0'), true);
    await flushAsync(8);
    assert.equal(calls.filter((c) => c.type === 'deleteTemplate').length, 1);
    // 库级导入（dryRun 预检 → 确认导入）仍可用，不触发 plan/apply/save
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const zipInput = {
      files: [makeFakeFile('demo-theme-1.0.0.zip', zipBytes)],
      hasAttribute: (n) => n === 'data-ws-template-file',
      getAttribute: (n) => (n === 'data-ws-template-file' ? 'zip' : null),
      value: '',
    };
    dom.root.listeners.change[0]({ target: zipInput });
    await flushAsync(12);
    assert.equal(state.templates.importState.phase, 'preflight-ok');
    assert.equal(calls.filter((c) => c.type === 'importTemplate').length, 1);
    assert.equal(calls.filter((c) => c.type === 'importTemplate')[0].body.dryRun, true);
    assert.equal(await actions.confirmTemplateImport(), true);
    await flushAsync(10);
    assert.equal(calls.filter((c) => c.type === 'importTemplate').length, 2);
    assert.equal(calls.filter((c) => c.type === 'importTemplate')[1].body.dryRun, false);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
    assert.equal(calls.filter((c) => c.type === 'save').length, 0, '模板库管理不保存站点');
  } finally {
    mounted.ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller 站点能力来源：overview 缺失时取 page/open 响应 capabilities.templates=false 仍禁用模板应用', async () => {
  const fixture = indexFixture();
  const fixtureWithCap = { ...fixture, openResponse: { ...fixture.openResponse, capabilities: { templates: false } } };
  const { api, calls } = makeTemplateApi();
  const mounted = await mountTemplates({ fixture: fixtureWithCap, api, overview: { task: null, level: 'L1-old' } });
  try {
    mounted.actions.openTemplatesTab();
    await flushAsync(10);
    assert.equal(mounted.state.templates.templatesSupported, false);
    assert.ok(mounted.state.templates.siteIncompatibleReason.includes('当前站点层级不支持模板应用'));
    assert.ok(mounted.state.templates.siteIncompatibleReason.includes('L1-old'));
    const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-template-site-blocked'));
    assert.ok((side.match(/data-ws-template-level-reason/g) || []).length >= 2);
    const applyOpenButtons = side.match(/<button[^>]*data-ws-action="template-apply-open"[^>]*>/g) || [];
    assert.ok(applyOpenButtons.length >= 2 && applyOpenButtons.every((b) => b.includes('disabled')));
    assert.equal(mounted.actions.openTemplateApply('warm-paper@1.0.0'), false);
    await flushAsync(4);
    assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, 0);
    await mounted.actions.openTemplateDetail('warm-paper@1.0.0');
    await flushAsync(8);
    assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, 1);
    assert.equal(await mounted.actions.requestTemplatePlan(), false);
    assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
    assert.equal(mounted.state.templates.apply.planError.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
  } finally {
    mounted.ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller 列表 incompatible 与 TEMPLATE_LEVEL_UNSUPPORTED 错误映射；capability=true（L1/L2a 自带契约）正常路径不回归', async () => {
  const fixture = indexFixture();
  // 1) 本地能力判断缺失/为 true，但后端 list 顶层 compatible:false + incompatibleReason → 同样禁用且原因原样展示
  {
    const { api, calls } = makeTemplateApi({
      listTemplatesImpl: async () => ({
        ok: true, compatible: false, incompatibleReason: '当前站点层级不支持模板应用（后端列表：L2b）', builtinCount: 1,
        templates: [builtinSummary(), importedSummary({ compatible: true, incompatibleReason: '' })],
      }),
    });
    const mounted = await mountTemplates({ fixture, api, overview: { task: null, level: 'L2b', capabilities: { templates: true } } });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(10);
      assert.equal(mounted.state.templates.templatesSupported, false);
      assert.equal(mounted.state.templates.siteCompatible, false);
      assert.equal(mounted.state.templates.siteIncompatibleReason, '当前站点层级不支持模板应用（后端列表：L2b）');
      assert.ok(mounted.state.templates.items.every((item) => item.compatible === false && item.incompatibleReason.includes('后端列表：L2b')));
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-template-site-blocked'));
      assert.ok(side.includes('后端列表：L2b'));
      const applyOpenButtons = side.match(/<button[^>]*data-ws-action="template-apply-open"[^>]*>/g) || [];
      assert.ok(applyOpenButtons.length >= 2 && applyOpenButtons.every((b) => b.includes('disabled')));
      const detailBefore = calls.filter((c) => c.type === 'getTemplateDetail').length;
      assert.equal(mounted.actions.openTemplateApply('warm-paper@1.0.0'), false);
      await flushAsync(4);
      assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, detailBefore);
      // 查看详情（库级只读）后直接调用 plan 仍被阻止
      await mounted.actions.openTemplateDetail('warm-paper@1.0.0');
      await flushAsync(8);
      assert.equal(calls.filter((c) => c.type === 'getTemplateDetail').length, detailBefore + 1);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      await flushAsync(4);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 0);
      assert.equal(mounted.state.templates.apply.planError.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
      assert.ok(mounted.state.templates.apply.planError.message.includes('后端列表：L2b'));
      assert.equal(await mounted.actions.confirmTemplateApply(), false);
      await flushAsync(4);
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
  // 2) 后端 plan 返回 TEMPLATE_LEVEL_UNSUPPORTED：中文映射、keepLocal/不可重试、非网络/通用错误、保留本地编辑
  {
    const { api, calls } = makeTemplateApi({
      planImpl: async () => { const e = new Error('当前站点层级不支持模板应用：L1-old（后端 plan）'); e.code = 'TEMPLATE_LEVEL_UNSUPPORTED'; e.status = 422; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api, overview: { task: null, level: 'L1', capabilities: { templates: true } } });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      assert.equal(await mounted.actions.requestTemplatePlan(), false);
      await flushAsync(6);
      const info = mounted.state.templates.apply.planError;
      assert.equal(info.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
      assert.ok(info.title.includes('当前站点层级不支持模板应用'));
      assert.ok(info.message.includes('当前站点层级不支持模板应用：L1-old（后端 plan）'));
      assert.equal(info.keepLocal, true);
      assert.equal(info.retryable, false);
      assert.equal(/NETWORK|无法连接本地服务/.test(info.title + info.message), false);
      assert.equal(info.title.includes('模板操作失败（TEMPLATE_LEVEL_UNSUPPORTED）'), false);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 1);
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 0);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      assert.equal(mounted.state.templates.siteCompatible, false);
      assert.ok(mounted.state.templates.siteIncompatibleReason.includes('当前站点层级不支持模板应用'));
      assert.ok(mounted.state.notice.message.includes('本地编辑与草稿已保留'));
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-template-plan-error="TEMPLATE_LEVEL_UNSUPPORTED"'));
      assert.ok(side.includes('data-ws-template-site-blocked'));
      assert.ok(side.includes('当前站点层级不支持模板应用'));
      const rel = 'src/pages/index.astro';
      mounted.actions.applyContentEdit({ rel, content: mounted.state.files[rel].content.replace('全部文章 →', '层级错误后编辑 →'), label: '编辑', coalesceKey: 'lvl-plan-err' });
      assert.deepEqual(ctrlDirty(mounted.ctrl), [rel]);
      assert.ok(mounted.state.files[rel].content.includes('层级错误后编辑 →'));
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
  // 3) 后端 apply 返回 TEMPLATE_LEVEL_UNSUPPORTED：映射、清除不可用计划、保留编辑、不自动保存/回滚
  {
    const { api, calls } = makeTemplateApi({
      applyImpl: async () => { const e = new Error('当前站点层级不支持模板应用：L1-old（后端 apply）'); e.code = 'TEMPLATE_LEVEL_UNSUPPORTED'; e.status = 422; throw e; },
    });
    const mounted = await mountTemplates({ fixture, api, overview: { task: null, level: 'L1', capabilities: { templates: true } } });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      assert.equal(await mounted.actions.requestTemplatePlan(), true);
      await flushAsync(8);
      assert.ok(mounted.state.templates.apply.plan);
      assert.equal(await mounted.actions.confirmTemplateApply(), false);
      await flushAsync(8);
      const info = mounted.state.templates.apply.error;
      assert.equal(info.code, 'TEMPLATE_LEVEL_UNSUPPORTED');
      assert.ok(info.title.includes('当前站点层级不支持模板应用'));
      assert.ok(info.message.includes('当前站点层级不支持模板应用：L1-old（后端 apply）'));
      assert.equal(info.keepLocal, true);
      assert.equal(info.retryable, false);
      assert.equal(/NETWORK|无法连接本地服务/.test(info.title + info.message), false);
      assert.equal(info.title.includes('模板操作失败（TEMPLATE_LEVEL_UNSUPPORTED）'), false);
      assert.equal(mounted.state.templates.apply.plan, null, 'TEMPLATE_LEVEL_UNSUPPORTED 后清除不可用计划');
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      assert.equal(calls.filter((c) => c.type === 'rollback').length, 0);
      assert.ok(mounted.state.notice.message.includes('本地编辑与草稿已保留'));
      const side = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-template-apply-error="TEMPLATE_LEVEL_UNSUPPORTED"'));
      assert.ok(side.includes('当前站点层级不支持模板应用'));
      const rel = 'src/pages/index.astro';
      mounted.actions.applyContentEdit({ rel, content: mounted.state.files[rel].content.replace('全部文章 →', '层级应用错误后编辑 →'), label: '编辑', coalesceKey: 'lvl-apply-err' });
      assert.deepEqual(ctrlDirty(mounted.ctrl), [rel]);
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
  // 4) capability=true 正常路径不回归（L1 与 L2a 自带契约）：列表兼容、按钮可用、plan+apply 成功
  for (const overview of [
    { task: null, level: 'L1', capabilities: { templates: true } },
    { task: null, level: 'L2a', capabilities: { templates: true } },
  ]) {
    const { api, calls } = makeTemplateApi();
    const mounted = await mountTemplates({ fixture, api, overview });
    try {
      mounted.actions.openTemplatesTab();
      await flushAsync(8);
      assert.equal(mounted.state.templates.templatesSupported, true);
      assert.equal(mounted.state.templates.siteIncompatibleReason, '');
      const side0 = mounted.dom.elements['[data-ws-side]'].innerHTML;
      assert.equal(side0.includes('data-ws-template-site-blocked'), false);
      assert.ok(side0.includes('兼容当前站点'));
      const enabledApply = side0.match(/<button[^>]*data-ws-action="template-apply-open"[^>]*>/g) || [];
      assert.ok(enabledApply.length >= 2 && enabledApply.every((b) => !b.includes('disabled')));
      mounted.actions.openTemplateApply('warm-paper@1.0.0');
      await flushAsync(10);
      const side1 = mounted.dom.elements['[data-ws-side]'].innerHTML;
      const planBtn = (side1.match(/<button[^>]*data-ws-action="template-plan"[^>]*>/g) || [])[0] || '';
      assert.ok(planBtn.length > 0);
      assert.equal(planBtn.includes('disabled'), false, '支持模板应用的站点 plan 按钮应可用');
      assert.equal(await mounted.actions.requestTemplatePlan(), true);
      await flushAsync(8);
      assert.equal(calls.filter((c) => c.type === 'planTemplate').length, 1);
      assert.equal(await mounted.actions.confirmTemplateApply(), true);
      await flushAsync(10);
      assert.equal(calls.filter((c) => c.type === 'applyTemplate').length, 1);
      assert.equal(mounted.state.templates.apply.error, null);
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('静态边界：templates-ui/workspace 不联网抓取、不写 base64 到存储/日志、模板仅经 api 封装；预览 iframe opaque sandbox + CSP', () => {
  const root = new URL('../public/js/page-editor/', import.meta.url);
  const read = (name) => fs.readFileSync(new URL(name, root), 'utf8');
  const tplSrc = read('templates-ui.js');
  const wsSrc = read('workspace.js');
  const apiSrc = read('api.js');
  const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s+$/, '');
  // templates-ui 纯逻辑：无 fetch/XHR/WebSocket、无 localStorage/sessionStorage/IndexedDB、无 console 日志
  for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'console.log', 'console.info', 'console.warn']) {
    assert.equal(tplSrc.includes(forbidden), false, `templates-ui.js 不得包含 ${forbidden}`);
  }
  assert.equal(/https?:\/\//.test(tplSrc), false, 'templates-ui 不得硬编码远程 URL');
  // workspace 模板功能仅通过 api 封装调用，不直接拼接模板端点；无 URL/Git/市场抓取；不调用全局 watchJob；不保存 base64 到草稿/state
  assert.equal(/\/api\/page-editor\/templates|\/templates\/(?:import|plan|apply|asset)/.test(strip(wsSrc)), false, 'workspace 不得直接拼接模板端点');
  assert.match(wsSrc, /api\.listTemplates\(siteId\)/);
  assert.match(wsSrc, /api\.getTemplateDetail\(item\.id, item\.version, siteId\)/);
  assert.match(wsSrc, /api\.fetchTemplateAsset\(item\.id, item\.version, item\.thumbnailPath\)/);
  assert.match(wsSrc, /api\.importTemplate\(payload\)/);
  assert.match(wsSrc, /api\.deleteTemplate\(item\.id, item\.version\)/);
  assert.match(wsSrc, /api\.planTemplate\(payload\)/);
  assert.match(wsSrc, /api\.applyTemplate\(body\)/);
  assert.match(wsSrc, /pendingTemplateImport = payload/);
  // Phase 5B：workspace 允许通过 offline-cache 使用 IndexedDB 写离线页面缓存（不写 localStorage/sessionStorage；模板 base64 仍仅存内存闭包）
  assert.equal(/localStorage|sessionStorage/.test(strip(wsSrc)), false, 'workspace 不写 localStorage/sessionStorage');
  assert.match(wsSrc, /createOfflineCacheStore/);
  assert.equal(/console\.(log|info|warn|debug)\(/.test(strip(wsSrc)), false, 'workspace 不打印 base64/模板内容日志');
  // 模板预览 iframe：opaque sandbox（空 sandbox），无 allow-scripts / allow-same-origin，srcdoc 来自受控构建函数
  assert.match(wsSrc, /<iframe class="pe-ws-tpl-preview"[^>]*data-ws-template-preview[^>]*sandbox=""[^>]*srcdoc="\$\{esc\(det\.previewDoc\)\}"/);
  assert.equal(/data-ws-template-preview[^>]*allow-(?:scripts|same-origin)/.test(wsSrc), false);
  assert.equal(/data-ws-template-preview[^>]*src=/.test(wsSrc), false, '模板预览不加载外部地址，仅用 srcdoc');
  assert.match(tplSrc, /export function buildTemplatePreviewDoc/);
  assert.match(tplSrc, /default-src 'none'/);
  assert.ok(tplSrc.includes('script') && tplSrc.includes('sanitizeTemplateHtml'));
  // api.js 模板端点均为相对路径 + 固定端点；不涉及 build/deploy/drafts/离线
  assert.match(apiSrc, /\/templates\/import/);
  assert.match(apiSrc, /\/templates\/plan/);
  assert.match(apiSrc, /\/templates\/apply/);
  assert.match(apiSrc, /\/asset\?path=/);
  assert.equal(/https?:\/\//.test(strip(apiSrc)), false);
  assert.equal(/\/api\/build|\/api\/deploy|\/drafts(?!\.js)|\/offline/.test(apiSrc), false);
  // 模板 API 均为 JSON 请求（无 multipart/FormData/新依赖）
  assert.equal(/FormData|multipart\/form-data/.test(strip(wsSrc) + strip(apiSrc) + tplSrc), false);
});
