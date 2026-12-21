import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as offlineCache from '../public/js/page-editor/offline-cache.js';
import * as drafts from '../public/js/page-editor/drafts.js';
import * as pwa from '../public/js/page-editor/pwa-client.js';
import * as offlineStatus from '../public/page-editor/offline-status.js';
import * as offlineShell from '../public/page-editor/offline.js';
import * as previewUi from '../public/js/page-editor/preview-ui.js';
import * as templatesUi from '../public/js/page-editor/templates-ui.js';
import { sha256Hex } from '../public/js/page-editor/hash.js';

const SITE = 'site_t';
const PAGE = 'page:src/pages/index.astro';

function makeFile(rel, content, extra = {}) {
  const baseline = extra.baseline !== undefined ? extra.baseline : { sha256: sha256Hex(content), size: Buffer.byteLength(content, 'utf8') };
  return { rel, kind: rel.endsWith('.css') ? 'css' : rel.endsWith('.json') ? 'brand' : 'astro', content, baseline, readOnly: false, sha256: sha256Hex(content), size: Buffer.byteLength(content, 'utf8'), ...extra };
}

function fakeFiles() {
  return {
    'src/pages/index.astro': makeFile('src/pages/index.astro', '<h1>首页标题</h1>\n<p>全部文章 →</p>\n'),
    'src/styles/global.css': makeFile('src/styles/global.css', ':root { --accent: #a34514; }\n'),
    'src/data/site.json': makeFile('src/data/site.json', '{"title":"我的站点"}\n'),
    'src/pages/readonly.astro': makeFile('src/pages/readonly.astro', '<h1>只读</h1>', { readOnly: true }),
    '.env': makeFile('.env', 'SECRET=1'),
    'node_modules/pkg/index.js': makeFile('node_modules/pkg/index.js', 'module.exports=1'),
    'dist/index.html': makeFile('dist/index.html', '<h1>built</h1>'),
    'secrets.json': makeFile('secrets.json', '{"token":"x"}'),
    'assets/photo.png': makeFile('assets/photo.png', 'binary'),
    'src/pages/big.astro': makeFile('src/pages/big.astro', 'x'.repeat(1024 * 1024 + 10)),
  };
}

/* ================================================================== */
/* 1. 离线缓存纯逻辑：白名单 / 记录字段 / 限制                          */
/* ================================================================== */

test('offline-cache：可缓存文件白名单（排除只读/敏感/构建产物/隐藏/非源文件），记录仅含白名单字段与基线', () => {
  assert.equal(offlineCache.isCacheableRel('src/pages/index.astro'), true);
  assert.equal(offlineCache.isCacheableRel('src/styles/global.css'), true);
  assert.equal(offlineCache.isCacheableRel('src/data/site.json'), true);
  for (const rel of ['', '.env', '.git/config', 'node_modules/pkg/index.js', 'dist/index.html', 'build/a.html', '_site/index.html', 'out/a.html', 'public/img/a.png', 'secrets.json', 'src/credentials.json', 'src/pages/token.txt', 'id_rsa', 'src/key.pem', 'src/pages/secret.md', 'src/pages/.hidden.astro', 'src/pages/../escape.astro', '/abs.astro', 'C:/x.astro', 'src/pages/a.png', 'src/pages/a.astro~']) {
    assert.equal(offlineCache.isCacheableRel(rel), false, `不应缓存：${rel}`);
  }
  const before = Date.now();
  const built = offlineCache.buildPageCacheRecord({
    siteId: SITE, siteName: '我的站点', pageId: PAGE, pageTitle: '首页', pageRel: 'src/pages/index.astro', pageKind: 'page', level: 'L1',
    files: fakeFiles(), dirtyRels: ['src/pages/index.astro'], now: 1700000000000,
    limits: { maxFilesPerPage: 10, maxFileBytes: 512 * 1024, maxPageBytes: 2 * 1024 * 1024 },
  });
  assert.equal(built.ok, true);
  const rec = built.record;
  assert.equal(rec.schema, 1);
  assert.equal(rec.siteId, SITE);
  assert.equal(rec.pageId, PAGE);
  assert.equal(rec.siteName, '我的站点');
  assert.equal(rec.pageTitle, '首页');
  assert.equal(rec.level, 'L1');
  assert.equal(rec.updatedAt, 1700000000000);
  assert.deepEqual(Object.keys(rec.files).sort(), ['src/data/site.json', 'src/pages/index.astro', 'src/styles/global.css'], '仅白名单可编辑文件进入缓存');
  assert.deepEqual(rec.dirtyRels, ['src/pages/index.astro']);
  const file = rec.files['src/pages/index.astro'];
  assert.deepEqual(Object.keys(file).sort(), ['baseline', 'content', 'dirty', 'kind', 'rel', 'sha256', 'size', 'updatedAt']);
  assert.equal(file.content, '<h1>首页标题</h1>\n<p>全部文章 →</p>\n');
  assert.equal(file.kind, 'astro');
  assert.equal(file.sha256, sha256Hex(file.content));
  assert.deepEqual(file.baseline, { sha256: sha256Hex(file.content), size: Buffer.byteLength(file.content, 'utf8') });
  assert.equal(file.dirty, true);
  assert.equal(file.updatedAt, 1700000000000);
  // 记录/文件不得包含令牌/未知字段
  const json = JSON.stringify(rec);
  assert.equal(/siteforge-token|__SITEFORGE_TOKEN__|secret|password|authorization/i.test(json), false);
  assert.equal(json.includes('.env'), false);
  assert.equal(json.includes('node_modules'), false);
  assert.equal(json.includes('dist/'), false);
  // skipped 条目（只读不记、敏感/产物/非源/超限被跳过）
  const skippedRels = built.skipped.map((s) => s.rel);
  assert.ok(skippedRels.includes('.env'));
  assert.ok(skippedRels.includes('src/pages/big.astro') || built.skipped.some((s) => s.reason === 'max-page-bytes'));
  assert.equal(offlineCache.buildPageCacheRecord({ siteId: '', pageId: PAGE, files: {} }).ok, false);
  assert.equal(offlineCache.buildPageCacheRecord({ siteId: SITE, pageId: '', files: {} }).error.code, 'INVALID_CACHE_KEY');
  // 数量限制
  const many = {};
  for (let i = 0; i < 6; i += 1) many[`src/pages/p${i}.astro`] = makeFile(`src/pages/p${i}.astro`, `p${i}`);
  const limited = offlineCache.buildPageCacheRecord({ siteId: SITE, pageId: PAGE, files: many, limits: { maxFilesPerPage: 2 }, now: 1 });
  assert.equal(limited.record.fileCount, 2);
  assert.equal(limited.skipped.filter((s) => s.reason === 'max-files').length, 4);
  // 页面/总量文本与摘要
  const summary = offlineCache.summarizePageRecord(rec);
  assert.equal(summary.siteId, SITE);
  assert.equal(summary.pageId, PAGE);
  assert.equal(summary.hasFiles, true);
  assert.equal(summary.filesCount, 3);
  assert.equal(summary.dirtyRels[0], 'src/pages/index.astro');
  assert.equal(offlineCache.pageStorageKey(SITE, PAGE), 'sf-pe:page:site_t:page%3Asrc%2Fpages%2Findex.astro');
  assert.deepEqual(offlineCache.parsePageStorageKey(offlineCache.pageStorageKey(SITE, PAGE)), { siteId: SITE, pageId: PAGE });
  assert.equal(offlineCache.parsePageStorageKey('other'), null);
  assert.ok(before <= Date.now());
});

/* ================================================================== */
/* 2. 离线缓存 store：pagesIndex/sessions 隔离、清理、配额降级、基线更新 */
/* ================================================================== */

function makeClock(start = 1000) {
  let value = start;
  return { now: () => value, set(v) { value = v; }, advance(ms) { value += ms; } };
}

test('offline-cache：pagesIndex/sessions 写入/读取/按站点页面隔离/按最近页数与总量清理/过期清理/clearSite', async () => {
  const clock = makeClock(1000);
  const adapters = { pagesIndex: drafts.createMemoryAdapter(), sessions: drafts.createMemoryAdapter() };
  const store = offlineCache.createOfflineCacheStore({ adapters, now: clock.now, limits: { maxPages: 3, maxTotalBytes: 1024 * 1024, ttlMs: 10000 } });
  assert.equal((await store.getStats()).backing, 'memory');
  // 写页面 A/B 与不同站点 C
  const save = (siteId, pageId, content, at) => store.savePage({ siteId, siteName: siteId === SITE ? '站点T' : '站点U', pageId, pageTitle: `标题 ${pageId}`, pageRel: 'src/pages/index.astro', level: 'L1', files: { 'src/pages/index.astro': makeFile('src/pages/index.astro', content) }, now: at });
  const a = await save(SITE, 'page:a', 'A1', 1000);
  assert.equal(a.ok, true);
  assert.equal(a.record.fileCount, 1);
  const b = await save(SITE, 'page:b', 'B1', 2000);
  assert.equal(b.ok, true);
  await save('site_u', 'page:c', 'C1', 2500);
  // 读取与隔离
  assert.equal((await store.loadPage(SITE, 'page:a')).files['src/pages/index.astro'].content, 'A1');
  assert.equal((await store.loadPage(SITE, 'page:c')), null, '不同站点不串库');
  assert.equal((await store.loadPage('site_u', 'page:c')).files['src/pages/index.astro'].content, 'C1');
  assert.deepEqual((await store.listPages({ siteId: SITE })).map((p) => p.pageId), ['page:b', 'page:a']);
  assert.equal((await store.listPages({ full: true, siteId: SITE })).every((p) => p.files && typeof p.files === 'object'), true);
  // sessions
  const sess = await store.loadSession(SITE);
  assert.equal(sess.siteName, '站点T');
  assert.equal(sess.activePageId, 'page:b');
  assert.deepEqual((await store.listSessions()).map((s) => s.siteId).sort(), ['site_t', 'site_u']);
  // 数量上限：再写两页 → 最旧（page:a）被清理，保留最近 3 页
  await save(SITE, 'page:d', 'D1', 3000);
  await save(SITE, 'page:e', 'E1', 4000);
  const pages = await store.listPages({ siteId: SITE });
  assert.deepEqual(pages.map((p) => p.pageId), ['page:e', 'page:d'], '按最近 3 页（跨站点）淘汰最旧 page:b，保留最近 D/C/E');
  assert.equal((await store.loadPage(SITE, 'page:b')), null);
  assert.equal((await store.listPages({ includeExpired: true })).length, 3);
  assert.equal(await store.loadPage(SITE, 'page:a'), null, '超出最近页数的最旧页面被清理');
  // 更新基线（保存后更新）
  const updated = await store.updatePageBaseline({
    siteId: SITE, pageId: 'page:e', now: 5000,
    files: { 'src/pages/index.astro': makeFile('src/pages/index.astro', 'E2-saved', { baseline: { sha256: 'b'.repeat(64), size: 9 } }) },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.record.files['src/pages/index.astro'].content, 'E2-saved');
  assert.equal(updated.record.files['src/pages/index.astro'].baseline.sha256, 'b'.repeat(64));
  assert.equal(updated.record.updatedAt, 5000);
  assert.equal((await store.updatePageBaseline({ siteId: SITE, pageId: 'page:missing', files: {} })).reason, 'NOT_CACHED');
  // TTL 过期清理
  clock.set(5000 + 20000);
  assert.equal(await store.loadPage(SITE, 'page:e'), null, '过期页面不可读');
  const pruned = await store.prune();
  assert.ok(pruned.evicted.length >= 1);
  // clearSite 仅清理该站点 pages/sessions
  clock.set(5000);
  await save(SITE, 'page:f', 'F1', 6000);
  await save('site_u', 'page:g', 'G1', 6100);
  const removed = await store.clearSite(SITE);
  assert.ok(removed >= 1);
  assert.equal((await store.listPages({ siteId: SITE, includeExpired: true })).length, 0);
  assert.equal(await store.loadSession(SITE), null);
  assert.equal((await store.listPages({ siteId: 'site_u', includeExpired: true })).length >= 1, true, '其它站点数据不受 clearSite 影响');
  assert.equal(await store.removeSession('site_u'), true);
  assert.equal(await store.loadSession('site_u'), null);
});

test('offline-cache：配额/写入失败降级（先清理最旧再重试；仍失败返回中文错误而不抛异常）', async () => {
  // 1) 总容量限制：写入新页时淘汰最旧页面
  const adapters = { pagesIndex: drafts.createMemoryAdapter(), sessions: drafts.createMemoryAdapter() };
  const smallFiles = (n) => ({ 'src/pages/index.astro': makeFile('src/pages/index.astro', 'x'.repeat(n)) });
  const store = offlineCache.createOfflineCacheStore({ adapters, limits: { maxPages: 10, maxTotalBytes: 2500, maxPageBytes: 5000, maxFileBytes: 5000, ttlMs: 0 } });
  const first = await store.savePage({ siteId: SITE, pageId: 'page:old', files: smallFiles(1200), now: 1000 });
  assert.equal(first.ok, true);
  const second = await store.savePage({ siteId: SITE, pageId: 'page:new', files: smallFiles(1200), now: 2000 });
  assert.equal(second.ok, true);
  const list = await store.listPages({ siteId: SITE });
  assert.deepEqual(list.map((p) => p.pageId), ['page:new'], '超出总量时清理最旧页面');
  assert.ok(second.evicted.length >= 1);
  // 2) 单条记录超过总容量 → OFFLINE_CACHE_QUOTA（不抛异常）
  const huge = await store.savePage({ siteId: SITE, pageId: 'page:huge', files: smallFiles(2400), now: 3000 });
  assert.equal(huge.ok, false);
  assert.equal(huge.error.code, 'OFFLINE_CACHE_QUOTA');
  assert.ok(huge.error.message.includes('超过离线缓存总容量上限'));
  // 3) 写入持续失败（模拟配额错误）→ 清理后重试仍失败 → 返回 OFFLINE_CACHE_WRITE_FAILED
  const failAdapter = {
    async get() { return null; }, async delete() {}, async keys() { return []; },
    async set() { const e = new Error('QuotaExceededError'); throw e; },
  };
  const failStore = offlineCache.createOfflineCacheStore({ adapters: { pagesIndex: failAdapter, sessions: drafts.createMemoryAdapter() } });
  const degraded = await failStore.savePage({ siteId: SITE, pageId: 'page:x', files: smallFiles(10), now: 4000 });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.error.code, 'OFFLINE_CACHE_WRITE_FAILED');
  assert.equal(degraded.error.message.includes('离线缓存写入失败'), true);
  assert.equal(degraded.error.message.includes('在线编辑与草稿不受影响'), true);
  // 4) 内存回退（无 IndexedDB）可用
  const mem = offlineCache.createOfflineCacheStore({ indexedDB: null });
  assert.equal((await mem.savePage({ siteId: SITE, pageId: PAGE, files: { 'src/pages/index.astro': makeFile('src/pages/index.astro', 'mem') } })).ok, true);
  assert.equal((await mem.loadPage(SITE, PAGE)).files['src/pages/index.astro'].content, 'mem');
});

/* ================================================================== */
/* 3. IndexedDB v2 迁移安全（sessions/pagesIndex 扩展不丢旧 drafts）    */
/* ================================================================== */

function createFakeIdb(initialStores = {}) {
  const stores = new Map();
  for (const [name, entries] of Object.entries(initialStores)) {
    stores.set(name, new Map(Object.entries(entries || {})));
  }
  const db = {
    version: 1,
    stores,
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name) { stores.set(name, new Map()); return {}; },
    transaction(storeName) {
      if (!stores.has(storeName)) throw new Error(`NotFoundError: ${storeName}`);
      const map = stores.get(storeName);
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
      const store = {
        get(key) { const req = { result: null, error: null, onsuccess: null, onerror: null }; setTimeout(() => { req.result = map.get(key); req.onsuccess?.(); }, 0); return req; },
        put(value, key) { const req = { error: null, onsuccess: null, onerror: null }; setTimeout(() => { map.set(key, value); req.onsuccess?.(); }, 0); return req; },
        delete(key) { const req = { onsuccess: null, onerror: null }; setTimeout(() => { map.delete(key); req.onsuccess?.(); }, 0); return req; },
        getAllKeys() { const req = { result: null, error: null, onsuccess: null, onerror: null }; setTimeout(() => { req.result = [...map.keys()]; req.onsuccess?.(); }, 0); return req; },
        clear() { const req = { onsuccess: null, onerror: null }; setTimeout(() => { map.clear(); req.onsuccess?.(); }, 0); return req; },
        openCursor() { const req = { result: null, onsuccess: null, onerror: null }; setTimeout(() => { req.result = null; req.onsuccess?.(); }, 0); return req; },
      };
      tx.objectStore = () => store;
      setTimeout(() => tx.oncomplete?.(), 5);
      return tx;
    },
  };
  const opened = [];
  const factory = {
    open(name, version) {
      opened.push({ name, version });
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => {
        if (version && version > db.version) {
          db.version = version;
          req.result = db;
          req.onupgradeneeded?.();
        }
        req.result = db;
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  return { factory, db, stores, opened };
}

test('drafts/offline-cache：IndexedDB v2 升级（同库新增 sessions/pagesIndex）保留既有 drafts 数据与 key 结构', async () => {
  const oldDraft = {
    schema: 1, siteId: SITE, pageId: PAGE, rev: 3, updatedAt: 1234,
    files: { 'src/pages/index.astro': { content: '旧草稿内容 →', sha256: sha256Hex('旧草稿内容 →'), baseline: { sha256: 'a'.repeat(64), size: 10 }, updatedAt: 1234 } },
    meta: { pageId: PAGE, dirtyRels: ['src/pages/index.astro'] },
  };
  // 模拟既有 v1 DB：只有 drafts store 且其中已有草稿
  const fake = createFakeIdb({ drafts: { [drafts.draftStorageKey(SITE, PAGE)]: oldDraft } });
  fake.db.version = 1;
  // 用 v2 适配器打开同一 DB（drafts store）
  const draftAdapter = drafts.createIndexedDbAdapter({ indexedDB: fake.factory, dbName: drafts.EDITOR_DB_NAME, storeName: 'drafts' });
  const store = drafts.createDraftStore({ adapter: draftAdapter, now: () => 5000 });
  const loaded = await store.load({ siteId: SITE, pageId: PAGE });
  assert.equal(loaded.rev, 3);
  assert.equal(loaded.files['src/pages/index.astro'].content, '旧草稿内容 →', '升级不丢旧草稿内容');
  assert.equal(fake.stores.has('sessions'), true, '升级后新增 sessions object store');
  assert.equal(fake.stores.has('pagesIndex'), true, '升级后新增 pagesIndex object store');
  assert.equal(fake.stores.get('drafts').get(drafts.draftStorageKey(SITE, PAGE)).files['src/pages/index.astro'].content, '旧草稿内容 →');
  // 记录 key/结构/revision 保持不变（与离线壳使用同一 draftStore 保存）
  const saved = await store.save({
    siteId: SITE, pageId: PAGE,
    files: { 'src/pages/index.astro': { content: '离线壳保存草稿 →', baseline: { sha256: 'a'.repeat(64), size: 10 } } },
    meta: { pageId: PAGE, origin: 'offline-shell', dirtyRels: ['src/pages/index.astro'] },
    baseline: { pageId: PAGE, files: { 'src/pages/index.astro': { sha256: 'a'.repeat(64), size: 10 } } },
  });
  assert.equal(saved.rev, 4, '同 key 续写递增 revision');
  assert.equal(saved.schema, 1);
  assert.equal(drafts.draftStorageKey(SITE, PAGE), 'sf-pe:draft:site_t:page%3Asrc%2Fpages%2Findex.astro');
  assert.equal(fake.stores.get('drafts').has('sf-pe:draft:site_t:page%3Asrc%2Fpages%2Findex.astro'), true);
  // 同一 DB v2 的 offline-cache 可写入 sessions/pagesIndex
  const cacheStore = offlineCache.createOfflineCacheStore({ indexedDB: fake.factory, now: () => 6000 });
  const result = await cacheStore.savePage({ siteId: SITE, pageId: PAGE, siteName: '站点T', pageTitle: '首页', pageRel: 'src/pages/index.astro', level: 'L1', files: { 'src/pages/index.astro': makeFile('src/pages/index.astro', '缓存内容') }, now: 6000 });
  assert.equal(result.ok, true);
  assert.equal((await cacheStore.loadPage(SITE, PAGE)).files['src/pages/index.astro'].content, '缓存内容');
  assert.equal((await cacheStore.loadSession(SITE)).siteName, '站点T');
  assert.equal(fake.stores.has('sessions'), true);
  assert.equal(fake.stores.has('pagesIndex'), true);
  // 旧草稿仍保留（离线缓存使用独立 object store）
  assert.equal((await store.load({ siteId: SITE, pageId: PAGE })).files['src/pages/index.astro'].content, '离线壳保存草稿 →');
  assert.equal(fake.opened.every((o) => o.version === 2 || o.version === drafts.EDITOR_DB_VERSION), true);
});

/* ================================================================== */
/* 4. 离线状态机 / 重连提示 / 离线禁用原因                              */
/* ================================================================== */

test('offline：网络状态/重连文案、离线时预览与模板应用禁用原因、模板/预览 OFFLINE 错误映射', () => {
  const offlineDesc = offlineStatus.describeNetworkState({ online: false });
  assert.equal(offlineDesc.code, 'offline');
  assert.equal(offlineDesc.title, '离线（仅草稿）；保存/真实预览/模板导入不可用');
  assert.ok(offlineDesc.detail.includes('IndexedDB'));
  const onlineDesc = offlineStatus.describeNetworkState({ online: true, serviceOnline: true });
  assert.equal(onlineDesc.code, 'service-online');
  assert.ok(onlineDesc.title.includes('重新载入'));
  assert.ok(onlineDesc.detail.includes('不会自动保存'));
  assert.equal(offlineStatus.describeNetworkState({ online: true, serviceOnline: null }).code, 'unknown');
  assert.equal(offlineStatus.describeNetworkState({ online: true, serviceOnline: false }).code, 'offline');
  assert.equal(offlineStatus.healthCheckMessage(true).includes('在线'), true);
  assert.equal(offlineStatus.healthCheckMessage(false).includes('不可用'), true);
  assert.equal(offlineStatus.normalizeHealthResult(1).ok, true);
  assert.equal(offlineStatus.normalizeHealthResult(0).ok, false);
  assert.equal(offlineStatus.buildOfflineReconnectView({ online: false }).includes('重新载入工作台'), false);
  const reconnect = offlineStatus.buildOfflineReconnectView({ online: true, serviceOnline: true });
  assert.ok(reconnect.includes('data-offline-reconnect'));
  assert.ok(reconnect.includes('重新载入工作台（/）'));
  assert.ok(reconnect.includes('data-offline-action="reload-app"'));
  assert.ok(reconnect.includes('不会自动保存'));
  // 离线禁用原因（预览/模板）
  const held = { status: 'held', lockId: 'lock_1' };
  assert.ok(previewUi.previewBlockReason({ lock: held, taskBusy: false, status: 'idle', offline: true }).includes('离线'));
  assert.ok(templatesUi.templateApplyDisabledReason({ template: { id: 'warm-paper', version: '1.0.0', compatible: true, scope: ['site', 'page'] }, scope: 'site', lock: held, offline: true }).includes('离线'));
  assert.equal(previewUi.previewBlockReason({ lock: held, taskBusy: false, status: 'idle', offline: false }), '');
  assert.equal(templatesUi.templateApplyDisabledReason({ template: { id: 'warm-paper', version: '1.0.0', compatible: true, scope: ['site'] }, scope: 'site', lock: held, offline: false }), '');
  const previewOffline = previewUi.describePreviewError({ code: 'OFFLINE' });
  assert.equal(previewOffline.code, 'OFFLINE');
  assert.ok(previewOffline.title.includes('OFFLINE'));
  assert.ok(previewOffline.hint.includes('本地编辑与草稿'));
  const templateOffline = templatesUi.describeTemplateError({ code: 'OFFLINE' });
  assert.equal(templateOffline.code, 'OFFLINE');
  assert.ok(templateOffline.title.includes('OFFLINE'));
  assert.equal(templateOffline.keepLocal, true);
});

/* ================================================================== */
/* 5. 离线壳视图构建：严格转义（防缓存内容 XSS）与模型                      */
/* ================================================================== */

test('offline-status：页面列表/编辑视图构建严格转义用户内容（防 XSS），草稿覆盖缓存、选中文件与 dirty 状态正确', () => {
  assert.equal(offlineStatus.escapeHtml('<script>alert("x")</script>&\''), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');
  const pages = [
    {
      siteId: SITE, pageId: PAGE, siteName: '站点<script>alert(1)</script>', pageTitle: '首页 <img src=x onerror=alert(1)>', pageRel: 'src/pages/index.astro',
      level: 'L1', updatedAt: 1700000000000, dirtyRels: [],
      files: {
        'src/pages/index.astro': { rel: 'src/pages/index.astro', kind: 'astro', content: '<h1>缓存标题</h1></script><script>evil()</script>', baseline: { sha256: 'a'.repeat(64), size: 10 } },
        'src/styles/global.css': { rel: 'src/styles/global.css', kind: 'css', content: 'body{color:red}', baseline: null },
      },
    },
    { siteId: 'site_u', pageId: 'page:other', siteName: '另一个站点', pageTitle: '关于页', pageRel: 'src/pages/about.astro', level: 'L1', updatedAt: 1699999999000, files: {} },
  ];
  const sessions = [{ siteId: SITE, siteName: '站点名称', level: 'L1', updatedAt: 1700000000000 }];
  const drafts = [{ siteId: SITE, pageId: PAGE, updatedAt: 1700000005000, files: { 'src/pages/index.astro': { content: '草稿' } } }];
  const model = offlineStatus.buildOfflinePageListModel({ pages, sessions, drafts });
  assert.equal(model.count, 2);
  assert.equal(model.items[0].pageId, PAGE, '按最近活动（含草稿更新时间）排序');
  assert.equal(model.items[0].hasDraft, true);
  assert.equal(model.items[0].siteName, '站点<script>alert(1)</script>');
  assert.equal(model.items[0].fileCount, 2);
  assert.equal(model.items[0].draftFileCount, 1);
  const listHtml = offlineStatus.buildOfflineDraftListView({ pages, sessions, drafts });
  assert.ok(listHtml.includes('data-offline-list'));
  assert.ok(listHtml.includes('打开编辑源码'));
  assert.ok(listHtml.includes('丢弃草稿'));
  assert.ok(listHtml.includes('data-offline-draft-chip'));
  assert.ok(listHtml.includes('&lt;img src=x onerror=alert(1)&gt;'), '标题必须转义');
  assert.ok(listHtml.includes('站点&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(/<(?:script|img|svg|iframe)\b/i.test(listHtml), false, '列表 HTML 不得含未转义的危险标签');
  assert.ok(listHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  const emptyHtml = offlineStatus.buildOfflineDraftListView({ pages: [], sessions: [], drafts: [] });
  assert.ok(emptyHtml.includes('data-offline-empty'));
  assert.ok(emptyHtml.includes('尚无离线缓存页面'));
  // 编辑模型/视图：草稿覆盖缓存、edits 覆盖草稿、转义 textarea 内容
  const editor = offlineStatus.buildOfflineEditorView({ page: pages[0], draft: drafts[0], selectedRel: 'src/pages/index.astro', edits: { 'src/pages/index.astro': '编辑中的 </textarea><script>alert(1)</script>' } });
  assert.ok(editor.includes('data-offline-editor'));
  assert.ok(editor.includes('data-offline-file-select'));
  assert.ok(editor.includes('save-draft'));
  assert.ok(editor.includes('discard-draft'));
  assert.ok(editor.includes('data-offline-restriction'));
  assert.ok(editor.includes('离线（仅草稿）；保存/真实预览/模板导入不可用'));
  assert.ok(editor.includes('&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;'), '源码内容必须 HTML 转义');
  assert.equal(/<(?:script|img|svg|iframe)\b/i.test(editor), false);
  assert.ok(editor.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal((editor.match(/<\/textarea>/g) || []).length, 1, '仅允许一个真实 textarea 结束标签');
  const model2 = offlineStatus.buildOfflineEditorModel({ page: pages[0], draft: drafts[0], selectedRel: 'src/styles/global.css' });
  assert.equal(model2.activeRel, 'src/styles/global.css');
  assert.equal(model2.files.find((f) => f.rel === 'src/pages/index.astro').content, '草稿');
  assert.equal(model2.files.find((f) => f.rel === 'src/pages/index.astro').hasDraft, true);
  assert.equal(model2.files.find((f) => f.rel === 'src/styles/global.css').content, 'body{color:red}');
  assert.equal(model2.dirtyRels.includes('src/pages/index.astro'), true);
  const emptyEditor = offlineStatus.buildOfflineEditorView({ page: { siteId: SITE, pageId: 'page:empty', files: {} } });
  assert.ok(emptyEditor.includes('data-offline-empty-files'));
  const reconnect = offlineStatus.buildOfflineReconnectView({ online: true, serviceOnline: true });
  assert.equal(/https?:\/\//i.test(listHtml + editor + reconnect), false, '离线视图不得含外部 URL');
  assert.equal(offlineStatus.formatOfflineTime(0), '时间未知');
  assert.match(offlineStatus.formatOfflineTime(1700000000000), /^\d\d-\d\d \d\d:\d\d$/);
});

/* ================================================================== */
/* 6. 离线壳控制器（DOM stub + 内存 IndexedDB 适配器 + 健康检查注入）    */
/* ================================================================== */

function makeOfflineDom() {
  const makeEl = (id = '') => ({
    id, innerHTML: '', textContent: '', hidden: false, disabled: false, value: '',
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); },
    appendChild(child) { this.children = this.children || []; this.children.push(child); return child; },
  });
  const ids = {};
  for (const id of ['offline-status', 'offline-detail', 'offline-reload', 'offline-health', 'offline-phase-note', 'offline-limits-note', 'offline-reconnect', 'offline-drafts-root']) ids[id] = makeEl(id);
  const root = ids['offline-drafts-root'];
  let editorStub = null;
  root.querySelector = (sel) => {
    if (sel === '[data-offline-editor]') return editorStub;
    if (sel === '[data-offline-editor-status]') return null;
    return null;
  };
  const docListeners = {};
  docListeners.add = (type, fn) => { (docListeners[type] ||= []).push(fn); };
  const doc = {
    listeners: docListeners,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); },
    getElementById(id) { return ids[id] || null; },
  };
  return { doc, ids, root, setEditorStub(stub) { editorStub = stub; } };
}

test('离线壳控制器：读取 pagesIndex/drafts 列最近页面 → 编辑源码 → 保存草稿（同 drafts 结构/rev）→ 再次加载恢复 → 丢弃；健康检查/重连提示不自动保存', async () => {
  const clock = makeClock(10000);
  const pagesAdapter = drafts.createMemoryAdapter();
  const sessionsAdapter = drafts.createMemoryAdapter();
  const draftsAdapter = drafts.createMemoryAdapter();
  const cacheStore = offlineCache.createOfflineCacheStore({ adapters: { pagesIndex: pagesAdapter, sessions: sessionsAdapter }, now: clock.now });
  const draftStore = drafts.createDraftStore({ adapter: draftsAdapter, now: clock.now });
  const pageFiles = {
    'src/pages/index.astro': makeFile('src/pages/index.astro', '<h1>首页</h1>\n'),
    'src/styles/global.css': makeFile('src/styles/global.css', 'body{}\n'),
  };
  await cacheStore.savePage({ siteId: SITE, siteName: '站点T', pageId: PAGE, pageTitle: '首页', pageRel: 'src/pages/index.astro', level: 'L1', files: pageFiles, now: 10000 });

  const dom = makeOfflineDom();
  const winListeners = {};
  const intervals = [];
  let cleared = [];
  const fetchCalls = [];
  let healthOk = false;
  const win = {
    navigator: { onLine: true },
    confirm: () => true,
    location: { assign(url) { win.assigned = url; }, reload() { win.reloaded = true; } },
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn); },
  };
  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: healthOk, status: healthOk ? 200 : 503 };
  };
  const handle = offlineShell.initOfflineShell(dom.doc, {
    window: win, cacheStore, draftStore, fetchImpl,
    setIntervalFn(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearIntervalFn(id) { cleared.push(id); },
  });
  await handle.ready;
  await new Promise((resolve) => setTimeout(resolve, 20));
  // 初次列表：显示最近页面
  assert.equal(handle.getState().view, 'list');
  assert.equal(handle.getState().pageCount, 1);
  assert.ok(dom.root.innerHTML.includes('data-offline-list'));
  assert.ok(dom.root.innerHTML.includes('首页'));
  assert.ok(dom.root.innerHTML.includes('打开编辑源码'));
  assert.equal(dom.root.innerHTML.includes('丢弃草稿'), false);
  assert.equal(intervals.length, 1, '应设置 15s 健康检测定时器');
  assert.equal(intervals[0].ms, 15000);
  assert.equal(fetchCalls.length >= 1, true, '初始健康检查应请求 /api/health');
  assert.equal(fetchCalls[0].url, '/api/health');
  assert.equal(fetchCalls[0].init.cache, 'no-store');
  assert.equal(fetchCalls[0].init.headers['x-siteforge-token'], undefined);
  assert.equal(fetchCalls[0].init.headers.Authorization, undefined);
  // 打开页面编辑源码
  const pageKey = offlineStatus.offlinePageKey(SITE, PAGE);
  assert.equal(await handle.openPage(pageKey), true);
  assert.equal(handle.getState().view, 'editor');
  assert.equal(handle.getState().selectedRel, 'src/pages/index.astro');
  assert.ok(dom.root.innerHTML.includes('data-offline-editor'));
  assert.ok(dom.root.innerHTML.includes('离线（仅草稿）；保存/真实预览/模板导入不可用'));
  assert.ok(dom.root.innerHTML.includes('&lt;h1&gt;首页&lt;/h1&gt;'));
  // 输入编辑（通过 input 事件；无真实 textarea，使用 state.edits 路径）
  const inputListeners = dom.root.listeners.input || [];
  assert.equal(inputListeners.length, 1);
  inputListeners[0]({ target: { value: '<h1>离线编辑标题</h1>\n', getAttribute: (n) => (n === 'data-offline-rel' ? 'src/pages/index.astro' : (n === 'data-offline-editor' ? '' : null)), matches: (s) => s === '[data-offline-editor]' } });
  assert.equal(handle.getState().edits['src/pages/index.astro'], '<h1>离线编辑标题</h1>\n');
  // 保存草稿：写入既有 drafts store（同 key/结构/rev），不写站点磁盘
  const saved = await handle.saveDraft();
  assert.equal(saved, true);
  const record = await draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.ok(record, '草稿应写入 IndexedDB drafts store');
  assert.equal(record.siteId, SITE);
  assert.equal(record.pageId, PAGE);
  assert.equal(record.rev, 1);
  assert.equal(record.schema, 1);
  assert.equal(record.files['src/pages/index.astro'].content, '<h1>离线编辑标题</h1>\n');
  assert.deepEqual(record.files['src/pages/index.astro'].baseline, { sha256: sha256Hex('<h1>首页</h1>\n'), size: Buffer.byteLength('<h1>首页</h1>\n', 'utf8') });
  assert.equal(record.meta.origin, 'offline-shell');
  assert.deepEqual(record.meta.dirtyRels, ['src/pages/index.astro']);
  assert.equal(drafts.draftStorageKey(SITE, PAGE), 'sf-pe:draft:site_t:page%3Asrc%2Fpages%2Findex.astro');
  assert.equal(JSON.stringify(record).includes('siteforge-token'), false);
  assert.ok(handle.getState().message.includes('草稿已保存到本机 IndexedDB'));
  assert.ok(dom.root.innerHTML.includes('草稿已保存到本机 IndexedDB'));
  assert.ok(dom.root.innerHTML.includes('离线编辑标题'), '保存后编辑视图显示草稿内容');
  // 再次加载（模拟重新打开离线壳）：仍能从 IndexedDB 恢复草稿并显示「有草稿」
  const dom2 = makeOfflineDom();
  const handle2 = offlineShell.initOfflineShell(dom2.doc, {
    window: win, cacheStore, draftStore, fetchImpl,
    setIntervalFn() { return 99; }, clearIntervalFn() {},
  });
  await handle2.ready;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(dom2.root.innerHTML.includes('有草稿'));
  assert.ok(dom2.root.innerHTML.includes('丢弃草稿'));
  await handle2.openPage(pageKey);
  assert.ok(dom2.root.innerHTML.includes('离线编辑标题'), '重新加载后草稿内容可恢复');
  assert.equal(handle2.getState().selectedRel, 'src/pages/index.astro');
  // 再次编辑保存 → revision 递增（同 key 续写）
  dom2.root.listeners.input[0]({ target: { value: '<h1>第二次离线编辑</h1>\n', getAttribute: (n) => (n === 'data-offline-rel' ? 'src/pages/index.astro' : (n === 'data-offline-editor' ? '' : null)), matches: (s) => s === '[data-offline-editor]' } });
  assert.equal(await handle2.saveDraft(), true);
  const record2 = await draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(record2.rev, 2);
  assert.equal(record2.files['src/pages/index.astro'].content, '<h1>第二次离线编辑</h1>\n');
  // 无修改保存 → 不新增 revision
  assert.equal(await handle2.saveDraft(), false);
  assert.equal((await draftStore.load({ siteId: SITE, pageId: PAGE })).rev, 2);
  // 健康检查恢复 → 显示重连提示（重新载入工作台 /），不自动保存、不自动跳转
  healthOk = true;
  assert.equal(await handle2.checkServiceHealth(), true);
  assert.equal(dom2.ids['offline-reconnect'].hidden, false);
  assert.ok(dom2.ids['offline-reconnect'].innerHTML.includes('重新载入工作台（/）'));
  assert.ok(dom2.ids['offline-reconnect'].innerHTML.includes('不会自动保存'));
  assert.equal(win.assigned, undefined, '不得自动跳转/保存');
  assert.equal((await draftStore.load({ siteId: SITE, pageId: PAGE })).rev, 2, '重连检测不自动保存草稿');
  assert.ok(dom2.ids['offline-status'].textContent.includes('重新载入'));
  // 点击重连按钮 → 导航到 / 获取新令牌
  const docClick = dom2.doc.listeners.click[0];
  docClick({ target: { closest: () => ({ getAttribute: (n) => (n === 'data-offline-action' ? 'reload-app' : (n === 'data-offline-key' ? '' : null)) }) }, preventDefault() {} });
  assert.equal(win.assigned, '/');
  // 丢弃草稿
  const discarded = await handle2.discardDraft(pageKey);
  assert.equal(discarded, true);
  assert.equal(await draftStore.load({ siteId: SITE, pageId: PAGE }), null);
  assert.equal(handle2.getState().draftCount, 0);
  // destroy 清理定时器/监听
  handle.destroy();
  handle2.destroy();
  assert.equal(cleared.length >= 1, true);
  assert.equal((dom.doc.listeners.click || []).length, 0);
  const afterDestroy = handle.getState();
  assert.equal(afterDestroy.pageCount, 1);
});

/* ================================================================== */
/* 6b. 离线壳修复回归：多文件草稿合并保存 / 未保存编辑离开保护            */
/* ================================================================== */

function offlineFlush(rounds = 8) {
  let chain = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) chain = chain.then(() => Promise.resolve());
  return chain.then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function createOfflineHarness({ files, healthOk = false, autoSaveDelayMs = 1200, useFakeTimers = false } = {}) {
  const clock = makeClock(20000);
  const pagesAdapter = drafts.createMemoryAdapter();
  const sessionsAdapter = drafts.createMemoryAdapter();
  const draftsAdapter = drafts.createMemoryAdapter();
  const cacheStore = offlineCache.createOfflineCacheStore({ adapters: { pagesIndex: pagesAdapter, sessions: sessionsAdapter }, now: clock.now });
  const draftStore = drafts.createDraftStore({ adapter: draftsAdapter, now: clock.now });
  const dom = makeOfflineDom();
  const listeners = {};
  const intervals = [];
  const timers = { map: new Map(), seq: 1 };
  const fakeTimers = {
    setTimeoutFn(fn, ms) { const id = timers.seq++; timers.map.set(id, { fn, ms }); return id; },
    clearTimeoutFn(id) { timers.map.delete(id); },
    runAll() { for (const [id, t] of [...timers.map.entries()]) { timers.map.delete(id); t.fn(); } },
    pending() { return [...timers.map.values()].map((t) => t.ms); },
  };
  const confirmMessages = [];
  let confirmResult = true;
  const win = {
    navigator: { onLine: true },
    confirm(message) { confirmMessages.push(String(message)); return typeof confirmResult === 'function' ? confirmResult() : Boolean(confirmResult); },
    location: {
      assigned: null, reloaded: 0,
      assign(url) { this.assigned = url; },
      reload() { this.reloaded += 1; },
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
  };
  const fetchCalls = [];
  const fetchImpl = async (url, init) => { fetchCalls.push({ url, init }); return { ok: healthOk, status: healthOk ? 200 : 503 }; };
  const deps = {
    window: win, cacheStore, draftStore, fetchImpl,
    autoSaveDelayMs,
    setIntervalFn(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearIntervalFn() {},
    ...(useFakeTimers ? { setTimeoutFn: fakeTimers.setTimeoutFn, clearTimeoutFn: fakeTimers.clearTimeoutFn } : {}),
  };
  return {
    dom, win, listeners, intervals, timers, fakeTimers, confirmMessages, fetchCalls, deps, cacheStore, draftStore,
    setConfirm(v) { confirmResult = v; },
    mount() { const handle = offlineShell.initOfflineShell(dom.doc, deps); return handle; },
  };
}

function emitOfflineInput(dom, rel, value) {
  const handler = (dom.root.listeners.input || [])[0];
  assert.equal(typeof handler, 'function', 'input listener 应已注册');
  handler({ target: { value, getAttribute: (n) => (n === 'data-offline-rel' ? rel : (n === 'data-offline-editor' ? '' : null)), matches: (s) => s === '[data-offline-editor]' } });
}

function emitOfflineFileSelect(dom, rel) {
  const handler = (dom.root.listeners.change || [])[0];
  assert.equal(typeof handler, 'function', 'change listener 应已注册');
  return handler({ target: { value: rel, getAttribute: (n) => (n === 'data-offline-file-select' ? '' : null), matches: (s) => s === '[data-offline-file-select]' } });
}

test('离线壳修复：多文件草稿以“相对缓存 dirty 集合”重建并合并保存（只改 A 保留 B 草稿；改回缓存清理草稿；无变化不增 rev）', async () => {
  const A = 'src/pages/index.astro';
  const B = 'src/styles/global.css';
  const cachedA = '<h1>首页</h1>\n';
  const cachedB = 'body{}\n';
  const pageFiles = { [A]: makeFile(A, cachedA), [B]: makeFile(B, cachedB) };
  const harness = createOfflineHarness({ files: pageFiles, autoSaveDelayMs: 60000 });
  await harness.cacheStore.savePage({ siteId: SITE, siteName: '站点T', pageId: PAGE, pageTitle: '首页', pageRel: 'src/pages/index.astro', level: 'L1', files: pageFiles, now: 20000 });
  const handle = harness.mount();
  await handle.ready;
  await new Promise((r) => setTimeout(r, 15));
  const pageKey = offlineStatus.offlinePageKey(SITE, PAGE);
  await handle.openPage(pageKey);
  // 1) 仅编辑 A 后切换文件：切换前自动落草稿（只写 IndexedDB），不丢 A 编辑
  emitOfflineInput(harness.dom, A, 'A1-内容\n');
  await emitOfflineFileSelect(harness.dom, B);
  await offlineFlush(10);
  assert.equal(handle.getState().selectedRel, B);
  let rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.ok(rec, '切换文件前未保存的 A 编辑应已自动写入 IndexedDB 草稿');
  assert.deepEqual(Object.keys(rec.files), [A]);
  assert.equal(rec.files[A].content, 'A1-内容\n');
  assert.equal(rec.meta.origin, 'offline-shell');
  // 2) 编辑 B 并保存：草稿同时包含 A(草稿/编辑) 与 B
  emitOfflineInput(harness.dom, B, 'B1-内容\n');
  assert.equal(await handle.saveDraft(), true);
  await offlineFlush(10);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.deepEqual(Object.keys(rec.files).sort(), [A, B].sort());
  assert.equal(rec.files[A].content, 'A1-内容\n');
  assert.equal(rec.files[B].content, 'B1-内容\n');
  assert.equal(rec.rev, 2);
  // 3) 两文件草稿已存在：仅编辑 A 再保存 → 草稿仍含 A(新) + B(旧草稿内容)，不得丢失 B
  await handle.openPage(pageKey); // 重新打开页面，编辑区以已保存草稿为基线
  await emitOfflineFileSelect(harness.dom, A);
  emitOfflineInput(harness.dom, A, 'A2-内容\n');
  assert.equal(await handle.saveDraft(), true);
  await offlineFlush(10);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.deepEqual(Object.keys(rec.files).sort(), [A, B].sort(), '仅改 A 保存后不得丢失 B 的已保存草稿');
  assert.equal(rec.files[A].content, 'A2-内容\n');
  assert.equal(rec.files[B].content, 'B1-内容\n', 'B 旧草稿内容必须保留');
  assert.equal(rec.rev, 3);
  // 4) 仅编辑 B 再保存 → A 草稿保留
  await emitOfflineFileSelect(harness.dom, B);
  emitOfflineInput(harness.dom, B, 'B2-内容\n');
  assert.equal(await handle.saveDraft(), true);
  await offlineFlush(10);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[A].content, 'A2-内容\n', '仅改 B 保存后 A 草稿必须保留');
  assert.equal(rec.files[B].content, 'B2-内容\n');
  const revAfterBoth = rec.rev;
  // 5) 无变化再次保存 → 跳过保存、不新增 revision
  assert.equal(await handle.saveDraft(), false);
  assert.equal((await harness.draftStore.load({ siteId: SITE, pageId: PAGE })).rev, revAfterBoth, '无变化保存不得递增 revision');
  assert.ok(handle.getState().message.includes('无需重复保存'));
  // 6) 把 B 改回离线缓存内容（A 仍为草稿）→ 保存后草稿只保留 A，不残留旧 B
  await handle.openPage(pageKey);
  await emitOfflineFileSelect(harness.dom, B);
  emitOfflineInput(harness.dom, B, cachedB);
  assert.equal(await handle.saveDraft(), true);
  await offlineFlush(10);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.deepEqual(Object.keys(rec.files), [A], '改回缓存的文件不应残留在草稿中');
  assert.equal(rec.files[A].content, 'A2-内容\n');
  // 7) 把 A 也改回离线缓存内容 → 保存时清除整份草稿，避免在线恢复陈旧内容
  await handle.openPage(pageKey);
  await emitOfflineFileSelect(harness.dom, A);
  emitOfflineInput(harness.dom, A, cachedA);
  assert.equal(await handle.saveDraft(), false);
  await offlineFlush(10);
  assert.equal(await harness.draftStore.load({ siteId: SITE, pageId: PAGE }), null, '全部改回缓存内容后应删除该页面草稿');
  assert.equal(handle.getState().draftCount, 0);
  assert.ok(handle.getState().message.includes('已清除本机离线草稿') || handle.getState().message.includes('清除'));
  // 8) 清理后（无草稿、内容等于缓存）再保存：无变化、无草稿产生
  assert.equal(await handle.saveDraft(), false);
  assert.equal(await harness.draftStore.load({ siteId: SITE, pageId: PAGE }), null);
  handle.destroy();
});

test('离线壳修复：未保存源码编辑离开保护（返回确认/取消保留；保存后不提示；beforeunload 条件；自动保存/切文件/刷新/重载/pagehide 不丢）', async () => {
  const A = 'src/pages/index.astro';
  const B = 'src/styles/global.css';
  const cachedA = '<h1>首页</h1>\n';
  const cachedB = 'body{}\n';
  const pageFiles = { [A]: makeFile(A, cachedA), [B]: makeFile(B, cachedB) };
  const harness = createOfflineHarness({ files: pageFiles, useFakeTimers: true });
  await harness.cacheStore.savePage({ siteId: SITE, siteName: '站点T', pageId: PAGE, pageTitle: '首页', pageRel: 'src/pages/index.astro', level: 'L1', files: pageFiles, now: 20000 });
  const handle = harness.mount();
  await handle.ready;
  await new Promise((r) => setTimeout(r, 15));
  const pageKey = offlineStatus.offlinePageKey(SITE, PAGE);
  await handle.openPage(pageKey);
  // 1) 输入未保存编辑 → 返回列表：confirm 取消 → 保留编辑与视图；无草稿写入
  emitOfflineInput(harness.dom, A, '未保存编辑1 →\n');
  assert.deepEqual(handle.getState().unsavedRels, [A]);
  assert.equal(handle.getState().hasUnsaved, true);
  assert.equal(handle.getState().autoSaveScheduled, true);
  harness.setConfirm(false);
  const firstBack = await handle.backToList();
  assert.equal(firstBack, false, '存在未保存编辑且 confirm 取消时不得返回列表');
  assert.equal(handle.getState().view, 'editor');
  assert.equal(handle.getState().edits[A], '未保存编辑1 →\n');
  assert.ok(harness.confirmMessages[harness.confirmMessages.length - 1].includes('未保存'));
  assert.ok(harness.dom.root.innerHTML.includes('data-offline-editor'));
  assert.ok(harness.dom.root.innerHTML.includes('未保存编辑1'));
  assert.equal(await harness.draftStore.load({ siteId: SITE, pageId: PAGE }), null, '取消返回不得写入/丢弃内容');
  // 2) beforeunload：有未保存编辑时 preventDefault + returnValue；无未保存时不拦截
  const beforeUnload = (harness.listeners.beforeunload || [])[0];
  assert.equal(typeof beforeUnload, 'function');
  const ev1 = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
  const ret1 = beforeUnload(ev1);
  assert.equal(ev1.defaultPrevented, true);
  assert.ok(typeof ev1.returnValue === 'string' && ev1.returnValue.includes('未保存'));
  assert.ok(String(ret1).includes('未保存'));
  // 3) 编辑停顿自动保存（fake timer 触发）：草稿写入 IndexedDB，unsaved 清空；beforeunload 不再拦截
  assert.equal(harness.fakeTimers.pending().includes(1200), true, '输入后应调度自动保存定时器');
  harness.fakeTimers.runAll();
  await offlineFlush(12);
  let rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.ok(rec, '编辑停顿后应自动写入草稿');
  assert.equal(rec.files[A].content, '未保存编辑1 →\n');
  assert.equal(rec.meta.origin, 'offline-shell');
  assert.deepEqual(handle.getState().unsavedRels, []);
  assert.equal(handle.getState().autoSaveScheduled, false);
  assert.ok(handle.getState().message.includes('已自动保存草稿'));
  assert.ok(handle.getState().autoSavedAt > 0);
  const ev2 = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
  beforeUnload(ev2);
  assert.equal(ev2.defaultPrevented, false, '无未保存编辑时 beforeunload 不应拦截');
  assert.equal(ev2.returnValue, undefined);
  // 4) 保存后返回不提示
  const confirmCountBefore = harness.confirmMessages.length;
  harness.setConfirm(() => { throw new Error('无未保存编辑时不应弹 confirm'); });
  assert.equal(await handle.backToList(), true);
  await offlineFlush(6);
  assert.equal(handle.getState().view, 'list');
  assert.equal(harness.confirmMessages.length, confirmCountBefore, '保存后返回列表不应弹确认');
  // 5) 确认丢弃：重新打开页面并输入未保存编辑 → confirm 确认 → 返回列表、编辑丢弃、草稿仍为上次保存内容
  harness.setConfirm(true);
  await handle.openPage(pageKey);
  emitOfflineInput(harness.dom, A, '确认丢弃的未保存编辑 →\n');
  assert.deepEqual(handle.getState().unsavedRels, [A]);
  const okBack = await handle.backToList();
  await offlineFlush(6);
  assert.equal(okBack, true);
  assert.equal(handle.getState().view, 'list');
  assert.deepEqual(handle.getState().edits, {});
  assert.ok(harness.confirmMessages[harness.confirmMessages.length - 1].includes('未保存'));
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[A].content, '未保存编辑1 →\n', '确认丢弃未保存编辑不应改写已保存草稿');
  // 6) 切换文件：未保存编辑自动落草稿，不丢失；切换后选中目标文件
  await handle.openPage(pageKey);
  emitOfflineInput(harness.dom, A, '切换前编辑 →\n');
  await emitOfflineFileSelect(harness.dom, B);
  await offlineFlush(12);
  assert.equal(handle.getState().selectedRel, B);
  assert.deepEqual(handle.getState().unsavedRels, []);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[A].content, '切换前编辑 →\n');
  // 7) 刷新：未保存编辑先自动落草稿，刷新后仍保留在编辑视图
  emitOfflineInput(harness.dom, B, '刷新前编辑 →\n');
  const refreshed = await handle.refresh();
  await offlineFlush(12);
  assert.equal(refreshed, true);
  assert.equal(handle.getState().view, 'editor');
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[B].content, '刷新前编辑 →\n', '刷新前未保存编辑应自动落入草稿');
  assert.equal(rec.files[A].content, '切换前编辑 →\n');
  assert.ok(harness.dom.root.innerHTML.includes('刷新前编辑'));
  // 8) 点击重新载入：未保存编辑自动落草稿后再跳转 /；不丢编辑
  emitOfflineInput(harness.dom, B, '重载前编辑 →\n');
  const docClick = harness.dom.doc.listeners.click[0];
  docClick({ target: { closest: () => ({ getAttribute: (n) => (n === 'data-offline-action' ? 'reload-app' : null) }) }, preventDefault() {} });
  await offlineFlush(14);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[B].content, '重载前编辑 →\n', '重新载入前未保存编辑应自动落为草稿');
  assert.equal(harness.win.location.assigned, '/');
  // 9) pagehide：未保存编辑尽力写出草稿；不立即销毁且不丢编辑
  emitOfflineInput(harness.dom, B, '关闭前编辑 →\n');
  const pagehide = (harness.listeners.pagehide || [])[0];
  assert.equal(typeof pagehide, 'function');
  pagehide({ persisted: false });
  await offlineFlush(14);
  rec = await harness.draftStore.load({ siteId: SITE, pageId: PAGE });
  assert.equal(rec.files[B].content, '关闭前编辑 →\n', 'pagehide 时应尽力把未保存编辑写入 IndexedDB 草稿');
  assert.equal(handle.getState().view, 'editor');
  assert.deepEqual(handle.getState().unsavedRels, []);
  // 10) 丢弃草稿确认文案包含未保存编辑提示；取消则保留
  emitOfflineInput(harness.dom, B, '丢弃前编辑 →\n');
  harness.setConfirm(false);
  const discardedNo = await handle.discardDraft(pageKey);
  await offlineFlush(8);
  assert.equal(discardedNo, false);
  assert.ok(harness.confirmMessages[harness.confirmMessages.length - 1].includes('尚未保存的源码编辑'));
  assert.ok((await harness.draftStore.load({ siteId: SITE, pageId: PAGE })) !== null);
  assert.deepEqual(handle.getState().unsavedRels, [B]);
  // destroy 清理监听与定时器
  handle.destroy();
  assert.equal((harness.listeners.beforeunload || []).length, 0);
  assert.equal((harness.listeners.pagehide || []).length, 0);
  assert.equal((harness.dom.root.listeners.input || []).length, 0);
});

/* ================================================================== */
/* 7. PWA 客户端纯逻辑（manifest 注入 / SW 注册 / 更新就绪提示 / 清理）  */
/* ================================================================== */

function makeFakePwaEnv({ swSupported = true, online = true } = {}) {
  const head = {
    children: [],
    appendChild(el) { this.children.push(el); el.parentNode = this; return el; },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); el.parentNode = null; return el; },
  };
  const body = {
    children: [],
    appendChild(el) { this.children.push(el); el.parentNode = this; return el; },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); el.parentNode = null; return el; },
  };
  const makeNode = (tag) => ({
    tagName: String(tag || '').toUpperCase(), attrs: {}, children: [], parentNode: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    appendChild(el) { this.children.push(el); el.parentNode = this; return el; },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); el.parentNode = null; return el; },
    addEventListener(type, fn) { (this.listeners ||= {})[type] = (this.listeners[type] || []).concat(fn); },
    removeEventListener(type, fn) { if (this.listeners?.[type]) this.listeners[type] = this.listeners[type].filter((f) => f !== fn); },
    dispatch(type) { for (const fn of this.listeners?.[type] || []) fn({ type }); },
  });
  const doc = {
    head, body, visibilityState: 'visible',
    createElement: (tag) => makeNode(tag),
    querySelector(sel) {
      if (sel === 'link[rel="manifest"]') return head.children.find((c) => c.getAttribute('rel') === 'manifest') || null;
      return null;
    },
  };
  const listeners = {};
  const win = {
    document: doc,
    navigator: { onLine: online },
    location: { reloaded: 0, reload() { this.reloaded += 1; } },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
  };
  const regListeners = {};
  const registration = {
    scope: '/', controller: null, installing: null, waiting: null, updateCalls: 0,
    addEventListener(type, fn) { (regListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { regListeners[type] = (regListeners[type] || []).filter((f) => f !== fn); },
    async update() { this.updateCalls += 1; },
    emit(type) { for (const fn of regListeners[type] || []) fn({ type }); },
  };
  const registerCalls = [];
  if (swSupported) {
    win.navigator.serviceWorker = {
      controller: null,
      async register(url, options) { registerCalls.push({ url, options }); return registration; },
    };
  }
  return { doc, win, head, body, registration, registerCalls, listeners };
}

test('pwa-client：进入后注入 manifest link（不重复）、在线注册 /sw.js scope /；不支持/失败安全降级；更新仅提示不自动刷新；destroy 清理', async () => {
  // 1) 正常注册 + 更新提示
  {
    const env = makeFakePwaEnv();
    const notices = [];
    const states = [];
    const client = pwa.createPwaClient({ doc: env.doc, win: env.win, onNotice: (n) => notices.push(n), onStateChange: (s) => states.push(s) });
    client.start();
    await new Promise((r) => setTimeout(r, 5));
    const links = env.head.children.filter((c) => c.getAttribute('rel') === 'manifest');
    assert.equal(links.length, 1, '动态注入一个 manifest link');
    assert.equal(links[0].getAttribute('href'), '/page-editor/manifest.webmanifest');
    assert.equal(links[0].getAttribute('data-page-editor-manifest'), '1');
    assert.equal(env.registerCalls.length, 1);
    assert.equal(env.registerCalls[0].url, '/sw.js');
    assert.deepEqual(env.registerCalls[0].options, { scope: '/' });
    assert.equal(client.getState().status, 'registered');
    assert.equal(client.getState().manifestInjected, true);
    // 重复 start 不重复注册/注入
    client.start();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 1);
    assert.equal(env.registerCalls.length, 1);
    // 更新：已有 controller，updatefound → installing statechange installed → 仅提示重新载入，不自动刷新
    env.win.navigator.serviceWorker.controller = {};
    env.registration.waiting = {};
    env.registration.installing = { state: 'installing', addEventListener(type, fn) { (this.l ||= {})[type] = (this.l[type] || []).concat(fn); }, removeEventListener() {} };
    assert.equal(client.getState().updateReady, false);
    env.registration.emit('updatefound');
    env.registration.installing.state = 'installed';
    for (const fn of env.registration.installing.l?.statechange || []) fn({ type: 'statechange' });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(client.getState().updateReady, true);
    assert.equal(notices.filter((n) => n.type === 'update').length, 1);
    assert.ok(notices.find((n) => n.type === 'update').message.includes('重新载入'));
    assert.equal(env.win.location.reloaded, 0, '不得自动刷新');
    client.reloadPage();
    assert.equal(env.win.location.reloaded, 1, '用户点击后才刷新');
    // 更新检测（focus/visibility/online）
    const beforeUpdates = env.registration.updateCalls;
    env.win.navigator.onLine = true;
    client.checkForUpdate();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(env.registration.updateCalls, beforeUpdates + 1);
    // destroy：移除注入的 manifest link 与监听（不注销 SW）
    client.destroy();
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 0, 'destroy 移除注入的 manifest link');
    assert.equal(env.listeners.online.length, 0);
    assert.equal(env.listeners.offline.length, 0);
    assert.equal(env.listeners.focus.length, 0);
    assert.equal(client.getState().status, 'destroyed');
    client.destroy();
    assert.equal(client.getState().status, 'destroyed');
  }
  // 2) 不支持 SW：仍注入 manifest，不报错
  {
    const env = makeFakePwaEnv({ swSupported: false });
    const notices = [];
    const client = pwa.createPwaClient({ doc: env.doc, win: env.win, onNotice: (n) => notices.push(n) });
    client.start();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 1);
    assert.equal(client.getState().status, 'unsupported');
    assert.equal(notices.length, 0);
    client.destroy();
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 0);
  }
  // 3) 首次离线进入：只注入 manifest，不注册；online 事件后注册
  {
    const env = makeFakePwaEnv({ online: false });
    const client = pwa.createPwaClient({ doc: env.doc, win: env.win });
    client.start();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 1);
    assert.equal(env.registerCalls.length, 0, '离线时不注册 SW');
    assert.equal(client.getState().status, 'deferred-offline');
    env.win.navigator.onLine = true;
    for (const fn of env.listeners.online || []) fn({ type: 'online' });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(env.registerCalls.length, 1);
    assert.equal(client.getState().status, 'registered');
    client.destroy();
  }
  // 4) 注册失败：安全提示，不影响 manifest 与后续重试
  {
    const env = makeFakePwaEnv();
    env.win.navigator.serviceWorker.register = async () => { throw new Error('SW 注册被拒绝'); };
    const notices = [];
    const client = pwa.createPwaClient({ doc: env.doc, win: env.win, onNotice: (n) => notices.push(n) });
    client.start();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(client.getState().status, 'error');
    assert.ok(client.getState().error.includes('SW 注册被拒绝'));
    assert.equal(notices.filter((n) => n.type === 'error').length, 1);
    assert.ok(notices[0].message.includes('不影响在线编辑'));
    assert.equal(env.head.children.filter((c) => c.getAttribute('rel') === 'manifest').length, 1);
    client.destroy();
  }
});

test('pwa-client：无令牌健康探活（GET /api/health, cache no-store, 不带令牌/授权头；异常返回 ok:false）', async () => {
  const calls = [];
  const ok = await pwa.fetchServiceHealth({ fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; } });
  assert.equal(ok.ok, true);
  assert.equal(calls[0].url, '/api/health');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.headers['x-siteforge-token'], undefined);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  const fail = await pwa.fetchServiceHealth({ fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(fail.ok, false);
  assert.ok(fail.error.includes('connect ECONNREFUSED'));
  const notOk = await pwa.fetchServiceHealth({ fetchImpl: async () => ({ ok: false, status: 503 }) });
  assert.deepEqual(notOk, { ok: false, status: 503 });
  assert.equal((await pwa.fetchServiceHealth({ fetchImpl: null })).ok, false);
  assert.equal(pwa.isPwaSupported({ navigator: {} }), false);
  assert.equal(pwa.isPwaSupported({ navigator: { serviceWorker: { register() {} } } }), true);
  // 未进入编辑器：pwa-client 模块本身不自动注入/注册（仅 createPwaClient().start() 才执行）
  const src = fs.readFileSync(new URL('../public/js/page-editor/editor.js', import.meta.url), 'utf8');
  assert.ok(src.includes('createPwaClient(') && src.includes('pwaClient.start()'), '仅编辑器 mount 时启动 PWA 客户端');
  const bridge = fs.readFileSync(new URL('../public/js/views/page-editor.js', import.meta.url), 'utf8');
  assert.equal(/serviceWorker|manifest\.webmanifest|indexedDB/.test(bridge), false, '视图桥不提前注入 manifest/注册 SW');
  const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(/manifest|serviceWorker/.test(indexHtml), false, 'public/index.html 保持不变：无 manifest/SW');
});
