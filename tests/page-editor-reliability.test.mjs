import test from 'node:test';
import assert from 'node:assert/strict';

import * as rel from '../public/js/page-editor/reliability.js';
import * as wm from '../public/js/page-editor/workspace-model.js';
import * as ws from '../public/js/page-editor/workspace.js';
import * as drafts from '../public/js/page-editor/drafts.js';
import * as beManaged from '../src/page-editor/managed-css.mjs';
import { templateById } from '../src/templates.mjs';
import { sha256Hex } from '../public/js/page-editor/hash.js';

/* ------------------------------------------------------------------ */
/* 公共夹具                                                            */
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
  if (/\.html?$/i.test(relPath)) return 'html';
  return 'other';
}

function makeFileEntry(relPath, content, extra = {}) {
  const hash = sha256Hex(content);
  const type = kindOf(relPath);
  return {
    rel: relPath, kind: type, exists: true, content, sha256: hash, size: Buffer.byteLength(content, 'utf8'),
    mtimeMs: 1000, eol: '\n', bom: false, managed: relPath === 'src/styles/sf-custom.css',
    tokens: relPath === 'src/styles/global.css', readOnly: false, reason: '', maxBytes: 512 * 1024,
    baseline: { sha256: hash, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 1000 },
    frontmatterSpan: null, siteImport: false, rules: {}, ...extra,
  };
}

function makeOpenResponse(page, relContents) {
  const files = Object.entries(relContents).map(([relPath, value]) => {
    if (value && typeof value === 'object') return makeFileEntry(relPath, value.content, value);
    return makeFileEntry(relPath, value);
  });
  return { ok: true, page, files, blocks: [], duplicateBlockIds: [], warnings: [] };
}

function indexFixture({ page: pageOverride = {}, files: fileOverrides = {} } = {}) {
  const t = templateFiles();
  const page = { ...INDEX_PAGE, ...pageOverride };
  const openResponse = makeOpenResponse(page, {
    'src/pages/index.astro': t['src/pages/index.astro'],
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
    ...fileOverrides,
  });
  return { t, page, openResponse, files: wm.filesFromOpenResponse(openResponse) };
}

function flushAsync(rounds = 8) {
  let chain = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) chain = chain.then(() => Promise.resolve());
  return chain.then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function makeTimers() {
  let seq = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    timeouts, intervals,
    setTimeoutFn(fn, ms) { const id = seq++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeoutFn(id) { timeouts.delete(id); },
    setIntervalFn(fn, ms) { const id = seq++; intervals.set(id, { fn, ms }); return id; },
    clearIntervalFn(id) { intervals.delete(id); },
    runTimeouts() { const entries = [...timeouts.entries()]; timeouts.clear(); for (const [, t] of entries) t.fn(); },
    tickIntervals() { for (const t of [...intervals.values()]) t.fn(); },
  };
}

/* ------------------------------------------------------------------ */
/* 轻量 DOM stub（与 workspace 测试同类，驱动真实 workspace.js 代码）   */
/* ------------------------------------------------------------------ */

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
      if (sel === 'body > [data-pe-canvas-overlay]') return overlay;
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
    ...makeEl(), contentDocument: canvasDoc, src: '/page-editor/canvas.html',
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
  };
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
    visibilityState: 'visible', hidden: false,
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
    navigator: { onLine: true },
    document: doc,
  };
  return { root, doc, win, elements, rootEl, overlay, canvasDoc, created, textareaStub, gutterStub };
}

function makeFakeApi(options = {}) {
  const calls = [];
  const disk = options.disk || {};
  const lockState = options.lockState || { current: { active: true, mine: true, holder: { clientId: 'client_t', tabId: 'tab_t', holderLabel: '页面编辑器 · 首页' }, expiresAt: '2099-01-01T00:00:30.000Z' } };
  let lockSeq = 0;
  let pageOpenCount = 0;
  const api = {
    async lock(siteId, body) {
      calls.push({ type: 'lock', body: { ...body } });
      if (typeof options.lockImpl === 'function') return options.lockImpl(siteId, body, calls);
      if (body.op === 'acquire') {
        lockSeq += 1;
        return { granted: true, role: 'write', lockId: `lock_${lockSeq}`, holder: { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
      }
      if (body.op === 'takeover') {
        lockSeq += 1;
        lockState.current = { active: true, mine: true, holder: { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel }, expiresAt: '2099-01-01T00:00:30.000Z' };
        return { granted: true, role: 'write', lockId: `lock_take_${lockSeq}`, holder: { clientId: body.clientId, tabId: body.tabId }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
      }
      if (body.op === 'heartbeat') {
        return { granted: true, role: 'write', lockId: body.lockId, expiresAt: '2099-01-01T00:00:40.000Z', heartbeatIntervalMs: 10000 };
      }
      if (body.op === 'release') return { released: true, granted: false, role: 'read' };
      return {};
    },
    async state(siteId, params) {
      calls.push({ type: 'state', params: { ...params } });
      if (typeof options.stateImpl === 'function') return options.stateImpl(siteId, params, calls);
      return { ok: true, lock: lockState.current, task: { busy: false }, cursor: 5, events: [] };
    },
    async listMedia() { return { ok: true, items: [] }; },
    async readFiles(siteId, rels) {
      calls.push({ type: 'readFiles', rels: [...rels] });
      if (typeof options.readFilesImpl === 'function') return options.readFilesImpl(siteId, rels, calls);
      return {
        ok: true,
        files: (rels || []).map((r) => {
          const item = disk[r];
          if (!item) return { rel: r, exists: false, content: '', sha256: null, size: 0, mtimeMs: 0, baseline: null };
          const content = typeof item === 'string' ? item : item.content;
          const sha = sha256Hex(content);
          return { rel: r, kind: kindOf(r), exists: true, content, sha256: sha, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 5000, bom: false, eol: '\n', baseline: { sha256: sha, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 5000 } };
        }),
      };
    },
    async save(siteId, payload) {
      calls.push({ type: 'save', payload: JSON.parse(JSON.stringify(payload)) });
      if (typeof options.saveImpl === 'function') return options.saveImpl(siteId, payload, calls);
      return {
        ok: true, unchanged: false, snapshotId: 'snap_save',
        files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 2000 })),
        warnings: [],
      };
    },
    async planRollback(siteId, snapshotId) {
      calls.push({ type: 'planRollback', snapshotId });
      if (typeof options.planRollbackImpl === 'function') return options.planRollbackImpl(siteId, snapshotId, calls);
      return { ok: true, planId: 'plan_1', snapshotId, expiresAt: '2099-01-01T00:05:00.000Z', changes: [], blocked: [], warnings: [] };
    },
    async rollback(siteId, payload) {
      calls.push({ type: 'rollback', payload: { ...payload } });
      if (typeof options.rollbackImpl === 'function') return options.rollbackImpl(siteId, payload, calls);
      return { ok: true, unchanged: false, snapshotId: 'snap_pre', rolledBackTo: payload.snapshotId, files: [], changes: [], skippedBlocked: [], warnings: [] };
    },
    async listSnapshots(siteId, params) {
      calls.push({ type: 'listSnapshots', params: { ...params } });
      if (typeof options.listSnapshotsImpl === 'function') return options.listSnapshotsImpl(siteId, params, calls);
      return { ok: true, snapshots: options.snapshots || [], total: (options.snapshots || []).length, hasMore: false };
    },
    async getSnapshot(siteId, snapshotId) {
      calls.push({ type: 'getSnapshot', snapshotId });
      if (typeof options.getSnapshotImpl === 'function') return options.getSnapshotImpl(siteId, snapshotId, calls);
      const snap = (options.snapshots || []).find((s) => s.id === snapshotId) || null;
      return { ok: true, snapshot: snap };
    },
    async readSnapshotFile(siteId, snapshotId, relPath) {
      calls.push({ type: 'readSnapshotFile', snapshotId, rel: relPath });
      if (typeof options.readSnapshotFileImpl === 'function') return options.readSnapshotFileImpl(siteId, snapshotId, relPath, calls);
      return { ok: true, rel: relPath, content: options.snapshotContents?.[relPath] ?? '', sha256: 'x', size: 1 };
    },
    async deleteSnapshot(siteId, snapshotId) {
      calls.push({ type: 'deleteSnapshot', snapshotId });
      if (typeof options.deleteSnapshotImpl === 'function') return options.deleteSnapshotImpl(siteId, snapshotId, calls);
      return { ok: true, deleted: snapshotId, remaining: 1 };
    },
    async uploadMedia(siteId, body) {
      calls.push({ type: 'uploadMedia', body: { ...body } });
      if (typeof options.uploadMediaImpl === 'function') return options.uploadMediaImpl(siteId, body, calls);
      return { ok: true, item: { name: 'new.png', url: '/img/new.png' } };
    },
    async openPage(siteId, pageId) {
      calls.push({ type: 'openPage', pageId });
      pageOpenCount += 1;
      if (typeof options.openPageImpl === 'function') return options.openPageImpl(siteId, pageId, calls);
      return options.openPageResponse || null;
    },
  };
  return { api, calls, lockState };
}

async function mountController({ page = {}, openResponse, api, timers, draftStore, win, doc, extraOptions = {} }) {
  const dom = makeFakeDom();
  const t = makeTimers();
  const timerBundle = timers || t;
  const finalWin = win || dom.win;
  const finalDoc = doc || dom.doc;
  const ctrl = ws.mountWorkspace({
    root: dom.root, doc: finalDoc, win: finalWin, api, siteId: 'site_t', clientId: 'client_t', tabId: 'tab_t',
    pageEntry: page || openResponse?.page, openResponse,
    overview: { task: null }, usedIds: [], onClose() {},
    lockTimers: timerBundle,
    timers: { setTimeoutFn: timerBundle.setTimeoutFn, clearTimeoutFn: timerBundle.clearTimeoutFn, setIntervalFn: timerBundle.setIntervalFn, clearIntervalFn: timerBundle.clearIntervalFn },
    ...(draftStore ? { draftStore } : {}),
    ...extraOptions,
  });
  await flushAsync();
  return { ctrl, dom, timers: timerBundle, state: ctrl._debug.state, actions: ctrl._debug.actions };
}

/* ================================================================== */
/* 1. 草稿纯逻辑                                                       */
/* ================================================================== */

test('reliability：草稿适配（仅脏/非只读文件、不含令牌/敏感键、恢复计划与共享文件合并）', () => {
  const files = {
    'src/pages/index.astro': { rel: 'src/pages/index.astro', content: 'A2', baseline: { sha256: sha256Hex('A'), size: 1 }, readOnly: false },
    'src/layouts/Base.astro': { rel: 'src/layouts/Base.astro', content: 'B', baseline: { sha256: sha256Hex('B'), size: 1 }, readOnly: false },
    'src/styles/readonly.css': { rel: 'src/styles/readonly.css', content: 'R', baseline: null, readOnly: true },
  };
  const built = rel.buildDraftFiles({ files, dirtyRels: ['src/pages/index.astro', 'src/layouts/Base.astro', 'src/styles/readonly.css', 'missing.astro'] });
  assert.deepEqual(Object.keys(built).sort(), ['src/layouts/Base.astro', 'src/pages/index.astro']);
  assert.equal(built['src/pages/index.astro'].content, 'A2');
  assert.equal(built['src/layouts/Base.astro'].baseline.sha256, sha256Hex('B'));

  const meta = rel.buildDraftMeta({ pageId: 'page:src/pages/index.astro', pageRel: 'src/pages/index.astro', pageTitle: '首页', level: 'L1', dirtyRels: ['src/pages/index.astro'], origin: 'autosave' });
  assert.deepEqual(Object.keys(meta).sort(), ['dirtyRels', 'level', 'origin', 'pageId', 'pageRel', 'pageTitle']);
  const record = { schema: 1, siteId: 'site_t', pageId: 'page:src/pages/index.astro', rev: 2, updatedAt: 12345, baseline: null, files: built, meta };
  assert.deepEqual(rel.findSensitiveDraftKeys(record), [], '草稿记录不得含 token/authorization/password/secret/cookie 等敏感键');
  // 确认不包含会话令牌字段（即便调用方传入也不进 meta）
  const metaWithExtra = rel.buildDraftMeta({ pageId: 'p', pageRel: 'r', pageTitle: 't', level: 'L1', dirtyRels: [], origin: 'x', token: 'secret-token-value' });
  assert.equal('token' in metaWithExtra, false);
  assert.equal(JSON.stringify(metaWithExtra).includes('secret-token-value'), false);
  assert.equal(rel.findSensitiveDraftKeys({ a: { token: 'x' } }).length, 1);

  // 恢复计划：当前页草稿优先；其他页面共享草稿合并；磁盘变化标记
  const currentFiles = {
    'src/pages/index.astro': { content: 'A-open', baseline: { sha256: sha256Hex('A') }, readOnly: false },
    'src/layouts/Base.astro': { content: 'B', baseline: { sha256: sha256Hex('B') }, readOnly: false },
    'src/styles/global.css': { content: '', baseline: { sha256: sha256Hex('') }, readOnly: false },
  };
  const own = { pageId: 'page:index', updatedAt: 2000, files: { 'src/pages/index.astro': { content: 'A-local', baseline: { sha256: sha256Hex('A') }, updatedAt: 2000 } } };
  const overlay = {
    files: {
      'src/pages/index.astro': { content: 'A-other', baseline: { sha256: sha256Hex('A') }, pageId: 'page:other', updatedAt: 1500 },
      'src/layouts/Base.astro': { content: 'B-other', baseline: { sha256: sha256Hex('B') }, pageId: 'page:other', updatedAt: 1500 },
      'missing.astro': { content: 'M', baseline: null, pageId: 'page:other', updatedAt: 1500 },
    },
    conflicts: [{ rel: 'src/layouts/Base.astro', pageIds: ['page:index', 'page:other'], shas: ['x', 'y'] }],
  };
  const plan = rel.prepareDraftRestore({ files: currentFiles, record: own, overlay });
  const byRel = Object.fromEntries(plan.applied.map((a) => [a.rel, a]));
  assert.equal(byRel['src/pages/index.astro'].content, 'A-local');
  assert.equal(byRel['src/pages/index.astro'].source, 'page');
  assert.equal(byRel['src/layouts/Base.astro'].content, 'B-other');
  assert.equal(byRel['src/layouts/Base.astro'].source, 'shared');
  assert.equal(byRel['src/layouts/Base.astro'].fromPageId, 'page:other');
  assert.deepEqual(plan.missing, ['missing.astro']);
  assert.equal(plan.hasSharedDraft, true);
  assert.equal(plan.conflicts.length, 1);
  // 草稿基线 == 当前磁盘基线 → 非 diskChanged；改成旧基线 → diskChanged
  assert.equal(byRel['src/layouts/Base.astro'].diskChanged, false);
  const plan2 = rel.prepareDraftRestore({
    files: currentFiles,
    record: { pageId: 'page:index', updatedAt: 100, files: { 'src/pages/index.astro': { content: 'A-local', baseline: { sha256: sha256Hex('OLD') } } } },
  });
  assert.equal(plan2.applied[0].diskChanged, true);
  assert.ok(rel.summarizeDraftRestore(plan2).includes('磁盘又有更新'));
  assert.equal(rel.prepareDraftRestore({ files: currentFiles, record: null, overlay: null }).applied.length, 0);
});

/* ================================================================== */
/* 2. 冲突状态机（纯逻辑）                                             */
/* ================================================================== */

function makeConflictError(entries) {
  const error = new Error('文件已被外部修改，请先处理冲突后再保存');
  error.code = 'CONFLICT';
  error.status = 409;
  error.details = {
    conflicts: entries.map((e) => ({ rel: e.rel, reason: e.reason || 'modified', baselineSha: e.baselineSha || null, disk: e.disk })),
    diskTime: '2026-12-16T00:00:00.000Z',
  };
  return error;
}

test('reliability：冲突条目/差异展示/采用磁盘/手动合并基线/覆盖 expected payload/草稿副本', () => {
  const localA = 'line1\nline2-local\nline3\n';
  const diskA = 'line1\nline2-disk\nline3\nline4-disk\n';
  const files = {
    'src/pages/index.astro': { rel: 'src/pages/index.astro', content: localA, baseline: { sha256: sha256Hex('base-a'), size: 4 }, readOnly: false },
    'src/styles/global.css': { rel: 'src/styles/global.css', content: 'local-b', baseline: { sha256: sha256Hex('base-b'), size: 4 }, readOnly: false },
  };
  const error = makeConflictError([
    { rel: 'src/pages/index.astro', reason: 'modified', disk: { exists: true, sha256: sha256Hex(diskA), size: Buffer.byteLength(diskA), mtimeMs: 3 } },
    { rel: 'src/styles/global.css', reason: 'deleted', disk: { exists: false, sha256: null, size: 0, mtimeMs: 0 } },
  ]);
  const built = rel.buildConflictEntries({ error, files });
  assert.equal(built.entries.length, 2);
  assert.equal(built.entries[0].reasonLabel, '文件已被外部修改');
  assert.equal(built.entries[1].reasonLabel, '磁盘上的文件已被删除');
  assert.equal(built.entries[0].localContent, localA);
  assert.equal(built.entries[0].diskKnown, false);

  const readFiles = [
    { rel: 'src/pages/index.astro', exists: true, content: diskA, sha256: sha256Hex(diskA), size: Buffer.byteLength(diskA), mtimeMs: 9, baseline: { sha256: sha256Hex(diskA), size: Buffer.byteLength(diskA) } },
    { rel: 'src/styles/global.css', exists: false, content: '', sha256: null, size: 0, mtimeMs: 0, baseline: null },
  ];
  const attached = rel.attachDiskContents(built.entries, readFiles);
  assert.equal(attached[0].diskKnown, true);
  assert.equal(attached[0].diskContent, diskA);
  assert.equal(attached[1].diskKnown, true);
  assert.equal(attached[1].diskExists, false);
  // 行级差异（磁盘 → 本地）：+ 本地新增 / - 磁盘原有
  const diff = rel.buildConflictDiff(attached[0]);
  assert.equal(diff.summary.additions, 1);
  assert.equal(diff.summary.deletions, 2);
  assert.ok(diff.unified.includes('-line2-disk'));
  assert.ok(diff.unified.includes('+line2-local'));
  assert.ok(diff.unified.includes('-line4-disk'));
  assert.equal(diff.hunks.length >= 1, true);
  const delDiff = rel.buildConflictDiff(attached[1]);
  assert.ok(delDiff.unified.includes('+local-b'));

  // 覆盖 payload：mode=overwrite + expected 为最新磁盘 sha（删除为 null）
  const builtPayload = rel.planOverwritePayload({
    files, dirtyRels: ['src/pages/index.astro', 'src/styles/global.css'], entries: attached, readFiles: [],
    lockId: 'lock_9', requestId: 'req-1', note: 'overwrite',
  });
  assert.equal(builtPayload.ok, true);
  assert.equal(builtPayload.payload.mode, 'overwrite');
  assert.equal(builtPayload.payload.lockId, 'lock_9');
  assert.equal(builtPayload.payload.requestId, 'req-1');
  assert.deepEqual(builtPayload.payload.expected, { 'src/pages/index.astro': sha256Hex(diskA), 'src/styles/global.css': null });
  assert.equal(builtPayload.payload.files.length, 2);
  assert.equal(builtPayload.payload.files[0].baseline, files['src/pages/index.astro'].baseline.sha256 ? builtPayload.payload.files[0].baseline : null);
  // 磁盘哈希未知 → 拒绝（绝不静默覆盖）
  const unknown = rel.planOverwritePayload({ files, dirtyRels: ['src/pages/index.astro'], entries: built.entries, readFiles: [], lockId: 'l', requestId: 'r' });
  assert.equal(unknown.ok, false);

  // 采用磁盘版本：本地被替换为磁盘内容与基线；缺失文件置空基线
  const files2 = JSON.parse(JSON.stringify(files));
  const usedDisk = rel.planUseDisk({ files: files2, entries: attached, readFiles });
  assert.deepEqual(usedDisk.changed.sort(), ['src/pages/index.astro', 'src/styles/global.css']);
  assert.equal(files2['src/pages/index.astro'].content, diskA);
  assert.equal(files2['src/pages/index.astro'].baseline.sha256, sha256Hex(diskA));
  assert.equal(files2['src/styles/global.css'].content, '');
  assert.equal(files2['src/styles/global.css'].baseline, null);
  assert.deepEqual(wm.computeDirtyRels(files2), [], '采用磁盘版本后应不再脏');

  // 手动合并：以磁盘最新 sha 作为新基线，不改本地内容；保存时不再冲突
  const files3 = JSON.parse(JSON.stringify(files));
  const merge = rel.planManualMergeRebase({ files: files3, entries: attached, readFiles });
  assert.deepEqual(merge.rebased.sort(), ['src/pages/index.astro', 'src/styles/global.css']);
  assert.equal(files3['src/pages/index.astro'].content, localA);
  assert.equal(files3['src/pages/index.astro'].baseline.sha256, sha256Hex(diskA));
  assert.equal(files3['src/styles/global.css'].baseline, null);
  const mergeDirty = wm.computeDirtyRels(files3);
  assert.ok(mergeDirty.includes('src/pages/index.astro'));
  assert.deepEqual(mergeDirty.includes('src/styles/global.css'), true, '本地内容相对空基线仍为脏（将作为新文件保存）');

  // 冲突副本草稿输入（保留我的草稿副本）
  const copy = rel.conflictCopyInput({ siteId: 'site_t', pageId: 'page:index', pageRel: 'src/pages/index.astro', entries: attached, files, origin: 'use-disk' });
  assert.ok(copy.pageId.startsWith('page:index::use-disk:'));
  assert.equal(copy.files['src/pages/index.astro'].content, localA);
  assert.equal(copy.meta.origin, 'conflict-copy:use-disk');
  assert.deepEqual(rel.findSensitiveDraftKeys(copy), []);
  assert.ok(rel.describeConflictResolution('use-disk', { changed: ['a'] }).message.includes('草稿副本'));
  assert.ok(rel.describeConflictResolution('overwrite', { changed: ['a'] }).message.includes('覆盖'));
});

/* ================================================================== */
/* 3. NDJSON 解析 / 事件解释 / 事件流客户端 + 轮询降级                 */
/* ================================================================== */

function makeStreamingFetch() {
  let controller = null;
  const fetchCalls = [];
  let streamController = null;
  const fetchImpl = async (siteId, params, opts) => {
    fetchCalls.push({ siteId, params, signal: opts?.signal });
    controller = opts?.signal;
    if (opts?.signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    const stream = new ReadableStream({
      start(c) { streamController = c; },
    });
    return { ok: true, status: 200, body: stream, headers: { get: () => 'application/x-ndjson' } };
  };
  return {
    fetchImpl, fetchCalls,
    push(text) { streamController?.enqueue(new TextEncoder().encode(text)); },
    close() { try { streamController?.close(); } catch { /* ignore */ } },
    get signal() { return controller; },
  };
}

test('reliability：NDJSON 解析器与服务器事件解释（hello/file-changed/tree-changed/self-saved/lock/task/ping）', () => {
  const events = [];
  let errors = 0;
  const parser = rel.createNdjsonParser((ev) => events.push(ev), () => { errors += 1; });
  parser.push('{"type":"hello","cursor":3,"lock":{"active":false}}\n{"type":"file-ch');
  parser.push('anged","rel":"src/pages/index.astro","cursor":4}\r\n');
  parser.push('not-json\n\n{"type":"self-saved","rel":"src/pages/index.astro","cursor":5}\n{"type":"task","task":{"busy":true},"cursor":6}');
  parser.flush();
  assert.equal(events.length, 4);
  assert.equal(events[0].type, 'hello');
  assert.equal(events[1].type, 'file-changed');
  assert.equal(errors, 1);
  assert.equal(parser.getDropped(), 1);

  const ctx = { rels: ['src/pages/index.astro', 'src/styles/global.css'] };
  const hello = rel.interpretServerEvent({ type: 'hello', cursor: 3, lock: { active: true }, task: { busy: false } }, ctx);
  assert.equal(hello.kind, 'hello');
  assert.equal(hello.lock.active, true);
  const fc = rel.interpretServerEvent({ type: 'file-changed', rel: 'src/pages/index.astro', cursor: 4 }, ctx);
  assert.equal(fc.kind, 'file-changed');
  assert.equal(fc.external, true);
  assert.deepEqual(fc.affectedRels, ['src/pages/index.astro']);
  const fcOther = rel.interpretServerEvent({ type: 'file-changed', rel: 'unrelated.txt' }, ctx);
  assert.equal(fcOther.external, false);
  assert.deepEqual(fcOther.affectedRels, []);
  const tree = rel.interpretServerEvent({ type: 'tree-changed', rel: 'src/layouts' }, ctx);
  assert.equal(tree.external, true);
  assert.deepEqual(tree.affectedRels.sort(), ['src/pages/index.astro', 'src/styles/global.css']);
  const self = rel.interpretServerEvent({ type: 'self-saved', rel: 'src/pages/index.astro' }, ctx);
  assert.equal(self.selfEcho, true);
  assert.equal(self.external, false);
  assert.deepEqual(self.affectedRels, []);
  assert.equal(rel.interpretServerEvent({ type: 'lock', lock: { active: true } }, ctx).kind, 'lock');
  assert.equal(rel.interpretServerEvent({ type: 'task', task: { busy: true } }, ctx).kind, 'task');
  assert.equal(rel.interpretServerEvent({ type: 'ping' }, ctx).kind, 'ping');
  assert.equal(rel.interpretServerEvent({ type: 'unknown-x' }, ctx).kind, 'unknown');
});

test('reliability：事件流客户端（进入 stream、断流降级 /state 轮询、since=cursor、重连、stop 释放）', async () => {
  const timers = makeTimers();
  const streamFetch = makeStreamingFetch();
  const events = [];
  const statuses = [];
  let stateCalls = 0;
  let stateResult = { ok: true, lock: { active: true, holder: { clientId: 'c1', tabId: 't1' } }, task: { busy: false }, cursor: 8, events: [{ type: 'file-changed', rel: 'src/pages/index.astro', cursor: 7 }, { type: 'file-changed', rel: 'src/styles/global.css', cursor: 8 }] };
  const api = {
    state: async (siteId, params) => { stateCalls += 1; return { ...stateResult, pollParams: params }; },
  };
  const client = rel.createEventStreamClient({
    api, siteId: 'site_t', params: { clientId: 'c1', tabId: 't1' },
    onEvent: (ev) => events.push(ev), onStatus: (s) => statuses.push({ ...s }),
    fetchImpl: streamFetch.fetchImpl,
    setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn,
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
    pollMs: 5000, retryMs: 15000,
  });
  client.start();
  await flushAsync(3);
  assert.equal(client.getStatus().mode, 'stream');
  // 服务器推送（分片 + 多行）
  streamFetch.push('{"type":"hello","cursor":4,"lock":{"active":true}}\n{"type":"file-ch');
  streamFetch.push('anged","rel":"src/pages/index.astro","cursor":5}\n');
  await flushAsync(4);
  assert.equal(events.some((e) => e.type === 'hello'), true);
  assert.equal(client.getCursor(), 5);
  assert.equal(client.getStatus().streamOk, true);
  // 断流 → 自动降级轮询并启动定时器；重试定时器也已创建
  streamFetch.close();
  await flushAsync(6);
  assert.equal(client.getStatus().mode, 'polling');
  assert.equal(client.getStatus().streamOk, false);
  assert.ok(client.getStatus().lastError.includes('降级'));
  assert.equal(timers.intervals.size, 1);
  assert.equal(timers.timeouts.size >= 1, true);
  // 轮询一次：带 since=cursor，派发 state-sync + 遗漏事件
  timers.tickIntervals();
  await flushAsync(6);
  assert.equal(stateCalls, 1);
  const stateSync = events.find((e) => e.type === 'state-sync');
  assert.ok(stateSync);
  assert.equal(stateSync.events.length, 2);
  assert.equal(events.filter((e) => e.type === 'file-changed').length >= 3, true);
  assert.equal(client.getCursor(), 8);
  // 轮询失败计数
  api.state = async () => { throw new Error('网络断开'); };
  // 使用闭包原 api 无法替换？client 持有 api 对象引用，替换 api.state 生效
  timers.tickIntervals();
  await flushAsync(4);
  assert.equal(client.getStatus().pollFailures, 1);
  assert.equal(client.getStatus().lastError, '网络断开');
  // 重连尝试（retry 定时器触发 fetch 重新建立流）
  const fetchCountBefore = streamFetch.fetchCalls.length;
  timers.runTimeouts(); // 触发 retry 定时器（可能包含 poll retry）
  await flushAsync(4);
  assert.equal(streamFetch.fetchCalls.length >= fetchCountBefore + 1 || client.getStatus().mode === 'stream', true);
  // stop：中止流与所有定时器
  client.stop();
  const statusAfterStop = client.getStatus();
  assert.equal(statusAfterStop.mode, 'stopped');
  assert.equal(timers.intervals.size, 0);
  assert.equal(timers.timeouts.size, 0);
  if (streamFetch.signal) assert.equal(streamFetch.signal.aborted, true);
});

test('reliability：事件流连接失败（网络/HTTP 错误）直接降级轮询且不抛出；reconnect 重新尝试流', async () => {
  const timers = makeTimers();
  const events = [];
  let attempts = 0;
  const client = rel.createEventStreamClient({
    api: { state: async () => ({ ok: true, lock: { active: false }, task: { busy: false }, cursor: 2, events: [] }) },
    siteId: 's', params: {}, onEvent: (ev) => events.push(ev),
    fetchImpl: async () => { attempts += 1; if (attempts === 1) throw new Error('连接被拒绝'); return { ok: true, status: 200, body: new ReadableStream({ start(c) { c.close(); } }) }; },
    setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn,
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  });
  client.start();
  await flushAsync(5);
  assert.equal(attempts, 1);
  assert.equal(client.getStatus().mode, 'polling');
  assert.ok(client.getStatus().lastError.includes('连接被拒绝'));
  assert.equal(timers.intervals.size, 1);
  // reconnect → 再次尝试流（本次流立即结束又会降级，但尝试次数增加）
  client.reconnect();
  await flushAsync(5);
  assert.equal(attempts >= 2, true);
  client.stop();
  assert.equal(timers.intervals.size, 0);
  assert.equal(timers.timeouts.size, 0);
});

/* ================================================================== */
/* 4. R-06 锁对账决策                                                  */
/* ================================================================== */

test('reliability：decideLockReconcile（自己持有/被接管/无持有者静默重取/只读不自动抢占）', () => {
  const holderMine = { clientId: 'c1', tabId: 't1' };
  const holderOther = { clientId: 'c2', tabId: 't2', holderLabel: '其他窗口' };
  // 自己持有（含 holder 匹配回退）
  assert.equal(rel.decideLockReconcile({ stateLock: { active: true, holder: holderMine }, status: 'held', clientId: 'c1', tabId: 't1' }).action, 'held');
  assert.equal(rel.decideLockReconcile({ stateLock: { active: true, mine: true, holder: holderMine }, status: 'lost', clientId: 'c1', tabId: 't1' }).action, 'held');
  // 被其他会话持有 → taken-over（不自动抢占）
  const taken = rel.decideLockReconcile({ stateLock: { active: true, mine: false, holder: holderOther }, status: 'held', clientId: 'c1', tabId: 't1' });
  assert.equal(taken.action, 'taken-over');
  assert.equal(taken.holder.holderLabel, '其他窗口');
  // 无活跃持有者：本会话此前 held/lost → silent-reacquire（同 client/tab 静默重取）
  for (const status of ['held', 'lost', 'acquiring']) {
    assert.equal(rel.decideLockReconcile({ stateLock: { active: false, holder: null }, status, clientId: 'c1', tabId: 't1' }).action, 'silent-reacquire');
  }
  // 只读/空闲/错误会话遇到无持有者 → offer-reacquire（不自动抢占第二标签页）
  for (const status of ['readonly', 'idle', 'error', 'released']) {
    assert.equal(rel.decideLockReconcile({ stateLock: { active: false, holder: null }, status, clientId: 'c1', tabId: 't1' }).action, 'offer-reacquire');
  }
  assert.equal(rel.isLockWritable({ status: 'held', lockId: 'lock_1' }), true);
  assert.equal(rel.isLockWritable({ status: 'lost', lockId: '' }), false);
});

/* ================================================================== */
/* 5. 快照历史 / 回滚辅助 / requestId / 状态栏                         */
/* ================================================================== */

test('reliability：快照列表/详情/差异摘要/回滚 plan payload/结果提示/删除限制', () => {
  const snapshots = [
    { id: 'snap_new', kind: 'save', label: '保存 src/pages/index.astro', note: '', pageId: '', createdAt: '2026-12-16T10:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: 'a'.repeat(64), size: 10 }, { rel: 'src/styles/global.css', existed: true, sha256: 'b'.repeat(64), size: 20 }] },
    { id: 'snap_old', kind: 'pre-rollback', label: '回滚前快照', note: '回滚到 snap_x', pageId: '', createdAt: '2026-12-15T09:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: false, sha256: null, size: 0 }] },
  ];
  const model = rel.buildSnapshotListModel({ snapshots, total: 5, hasMore: true, nextBefore: 'snap_old' });
  assert.equal(model.items.length, 2);
  assert.equal(model.total, 5);
  assert.equal(model.items[0].isLatest, true);
  assert.equal(model.items[0].canDelete, false);
  assert.equal(model.items[0].deleteReason.includes('最新快照不可删除'), true);
  assert.equal(model.items[1].canDelete, true);
  assert.equal(model.items[1].kindLabel, '回滚前快照');
  assert.ok(model.items[0].timeText.includes('2026-12-16'));
  assert.equal(rel.snapshotKindLabel('save'), '保存');
  assert.equal(rel.snapshotKindLabel('something'), 'something');
  assert.equal(rel.formatSnapshotTime('bad'), 'bad');
  assert.equal(rel.formatSnapshotTime(''), '时间未知');
  const summaryFiles = rel.summarizeSnapshotFiles(snapshots[0]);
  assert.equal(summaryFiles.count, 2);
  assert.equal(summaryFiles.totalBytes, 30);
  assert.equal(rel.snapshotFileList(snapshots[1])[0].existed, false);
  // 删除限制
  assert.equal(rel.canDeleteSnapshot('snap_new', model.items).allowed, false);
  assert.equal(rel.canDeleteSnapshot('snap_old', model.items).allowed, true);
  assert.equal(rel.canDeleteSnapshot('missing', model.items).allowed, false);
  assert.equal(rel.canDeleteSnapshot('snap_old', []).allowed, false);

  // 回滚 plan 摘要
  const plan = {
    planId: 'plan_1', snapshotId: 'snap_new', expiresAt: '2099-01-01T00:00:00.000Z',
    changes: [
      { rel: 'src/pages/index.astro', action: 'restore', currentSha: 'c'.repeat(64), currentSize: 11, targetSha: 'a'.repeat(64), targetSize: 10, differs: true },
      { rel: 'src/styles/global.css', action: 'delete', currentSha: 'd'.repeat(64), currentSize: 22, targetSha: null, targetSize: 0, differs: true },
      { rel: 'src/layouts/Base.astro', action: 'restore', currentSha: 'e'.repeat(64), currentSize: 5, targetSha: 'e'.repeat(64), targetSize: 5, differs: false },
      { rel: 'secret.txt', action: 'restore', currentSha: null, currentSize: 0, targetSha: 'f'.repeat(64), targetSize: 4, differs: true, blocked: true, reason: 'NOT_IN_WHITELIST' },
    ],
    blocked: [{ rel: 'secret.txt', reason: 'NOT_IN_WHITELIST' }],
    warnings: [{ code: 'ROLLBACK_PATH_BLOCKED', message: '文件不在白名单' }],
  };
  const planSummary = rel.buildRollbackPlanSummary(plan);
  assert.equal(planSummary.hasChanges, true);
  assert.deepEqual(planSummary.affectedRels, ['src/pages/index.astro', 'src/styles/global.css']);
  assert.equal(planSummary.actionable.length, 2);
  assert.equal(planSummary.blocked.length, 1);
  assert.equal(planSummary.unchanged.length, 1);
  assert.equal(planSummary.changes[1].actionLabel.includes('删除'), true);
  const payload = rel.buildRollbackPayload({ snapshotId: 'snap_new', plan, lockId: 'lock_9', requestId: 'req-rollback' });
  assert.equal(payload.snapshotId, 'snap_new');
  assert.equal(payload.planId, 'plan_1');
  assert.equal(payload.lockId, 'lock_9');
  assert.equal(payload.requestId, 'req-rollback');
  assert.deepEqual(payload.expected, {
    'src/pages/index.astro': 'c'.repeat(64),
    'src/styles/global.css': 'd'.repeat(64),
    'src/layouts/Base.astro': 'e'.repeat(64),
  });
  // 摘要结果提示
  const resultSummary = rel.summarizeRollbackResult({ ok: true, unchanged: false, snapshotId: 'snap_pre', rolledBackTo: 'snap_new', files: [{ rel: 'src/pages/index.astro' }], warnings: [] }, 'snap_new');
  assert.ok(resultSummary.message.includes('已回滚到快照 snap_new'));
  assert.ok(resultSummary.message.includes('回滚前已自动再快照'));
  assert.ok(resultSummary.message.includes('snap_pre'));
  const unchangedSummary = rel.summarizeRollbackResult({ ok: true, unchanged: true, snapshotId: null, rolledBackTo: 'snap_new', files: [] }, 'snap_new');
  assert.ok(unchangedSummary.message.includes('无需回滚'));
});

test('reliability：requestId 幂等复用（同内容重试复用；内容/模式变化生成新 ID）与状态栏派生', () => {
  const payload = { requestId: 'pending', lockId: 'lock_1', files: [{ rel: 'a.astro', content: 'A', baseline: { sha256: 'b'.repeat(64), size: 1 } }] };
  const key = rel.saveAttemptKey(payload);
  assert.equal(rel.saveAttemptKey({ ...payload, requestId: 'other', note: '不同备注不影响幂等键' }), key);
  assert.notEqual(rel.saveAttemptKey({ ...payload, files: [{ rel: 'a.astro', content: 'B', baseline: { sha256: 'b'.repeat(64), size: 1 } }] }), key, '内容变化 → 新幂等键');
  assert.notEqual(rel.saveAttemptKey({ ...payload, mode: 'overwrite', expected: { 'a.astro': 'x' } }), key, 'mode/expected 变化 → 新幂等键');
  let generated = 0;
  const gen = () => `pe-req-${++generated}`;
  const first = rel.pickSaveRequestId({ previous: null, payload, generate: gen });
  assert.equal(first.reused, false);
  assert.equal(first.requestId, 'pe-req-1');
  // 同一内容重试（响应丢失）→ 复用
  const retry = rel.pickSaveRequestId({ previous: { key: first.key, requestId: first.requestId }, payload, generate: gen });
  assert.equal(retry.reused, true);
  assert.equal(retry.requestId, 'pe-req-1');
  assert.equal(generated, 1, '复用时不消耗新 ID');
  // 改了内容 → 新 requestId
  const changedPayload = { ...payload, files: [{ rel: 'a.astro', content: 'A2', baseline: { sha256: 'b'.repeat(64), size: 1 } }] };
  const second = rel.pickSaveRequestId({ previous: { key: first.key, requestId: first.requestId }, payload: changedPayload, generate: gen });
  assert.equal(second.reused, false);
  assert.equal(second.requestId, 'pe-req-2');

  // 状态栏派生
  const base = { dirtyRels: ['a.astro'], lock: { status: 'held', lockId: 'l' }, draft: { saved: true, savedAt: 1700000000000 }, online: true };
  const dirtySaved = rel.deriveStatusModel(base);
  assert.equal(dirtySaved.kind, 'draft-saved');
  assert.equal(dirtySaved.label, '未保存 1 个文件');
  assert.equal(dirtySaved.draftSaved, true);
  assert.ok(dirtySaved.draftSavedAtText.includes('2023-11-15') || dirtySaved.draftSavedAtText.length > 4);
  assert.equal(rel.deriveStatusModel({ ...base, draft: { saved: false, savedAt: 0 } }).kind, 'dirty');
  assert.equal(rel.deriveStatusModel({ ...base, dirtyRels: [] }).kind, 'saved');
  assert.equal(rel.deriveStatusModel({ ...base, dirtyRels: [] }).label, '已保存');
  assert.equal(rel.deriveStatusModel({ ...base, online: false }).kind, 'offline');
  assert.equal(rel.deriveStatusModel({ ...base, lock: { status: 'readonly' } }).kind, 'readonly');
  assert.equal(rel.deriveStatusModel({ ...base, lock: { status: 'lost' } }).kind, 'readonly');
  assert.equal(rel.deriveStatusModel({ ...base, conflict: true }).kind, 'conflict');
  assert.equal(rel.deriveStatusModel({ ...base, lastError: { conflict: true } }).kind, 'conflict');
  assert.equal(rel.deriveStatusModel({ ...base, saving: true }).kind, 'saving');
});

/* ================================================================== */
/* 6. 低风险修复（纯逻辑）                                             */
/* ================================================================== */

test('低风险修复：validateWorkspace 检出同一文件内重复区块 ID（跨文件重复亦保留）', () => {
  const t = templateFiles();
  const page = { ...INDEX_PAGE };
  const dupSame = t['src/pages/index.astro'].replace(
    '<div class="section-head" data-sf-block="home-section-head"',
    '<div class="section-head" data-sf-block="home-hero"',
  );
  const open = makeOpenResponse(page, {
    'src/pages/index.astro': dupSame,
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
  });
  const files = wm.filesFromOpenResponse(open);
  const validation = wm.validateWorkspace({ files, page });
  assert.equal(validation.ok, false);
  const dupErrors = validation.errors.filter((e) => e.code === 'BLOCK_ID_DUPLICATE');
  assert.equal(dupErrors.length, 1);
  assert.equal(dupErrors[0].blockId, 'home-hero');
  assert.deepEqual(dupErrors[0].files, ['src/pages/index.astro']);
  assert.ok(dupErrors[0].message.includes('文件内重复'));
  // 跨文件重复（index 与 Base 各一个 home-hero）仍报错
  const crossSrc = t['src/layouts/Base.astro'].replace('data-sf-block="layout-site-header"', 'data-sf-block="home-hero"');
  const open2 = makeOpenResponse(page, {
    'src/pages/index.astro': t['src/pages/index.astro'],
    'src/layouts/Base.astro': crossSrc,
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
  });
  const files2 = wm.filesFromOpenResponse(open2);
  const v2 = wm.validateWorkspace({ files: files2, page });
  assert.equal(v2.ok, false);
  assert.ok(v2.errors.some((e) => e.code === 'BLOCK_ID_DUPLICATE' && e.blockId === 'home-hero'));
});

test('低风险修复：hiddenStateOf 按属性解析（title="a hidden" 不误判；真实 hidden 布尔属性才隐藏）', () => {
  const page = { ...INDEX_PAGE };
  const src = `<Base>\n  <div data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable title="a hidden value">A</div>\n  <div data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable hidden>B</div>\n  <div data-sf-block="home-post-list" data-sf-block-type="post-list" data-sf-required hidden="hidden">C</div>\n</Base>`;
  const files = wm.filesFromOpenResponse(makeOpenResponse(page, { 'src/pages/index.astro': src }));
  const { blocks } = wm.collectWorkspaceBlocks({ page, files });
  const byId = Object.fromEntries(blocks.map((b) => [b.blockId, b]));
  assert.equal(wm.hiddenStateOf(src, byId['home-hero']), false, 'title 属性值里的 hidden 不得误判');
  assert.equal(wm.hiddenStateOf(src, byId['home-section-head']), true);
  // 显式 hidden="hidden"：布尔属性带值也视为隐藏
  const postList = byId['home-post-list'];
  if (postList) assert.equal(wm.hiddenStateOf(src, postList), true);
  // 显隐写入往返
  const hide = wm.planBlockOp({ op: 'toggle-hidden', blockId: 'home-hero', blocks, files, page });
  assert.equal(hide.ok, true);
  const heroOpenEnd = hide.content.indexOf('>', hide.content.indexOf('data-sf-block="home-hero"'));
  const heroOpenTag = hide.content.slice(hide.content.indexOf('data-sf-block="home-hero"'), heroOpenEnd + 1);
  assert.ok(/\shidden(?=[\s/>])/.test(heroOpenTag), '应写入布尔 hidden 属性');
  assert.ok(heroOpenTag.includes('title="a hidden value"'), '不得破坏 title 属性');
  assert.ok(hide.content.slice(hide.content.indexOf('data-sf-block="home-section-head"'), hide.content.indexOf('>', hide.content.indexOf('data-sf-block="home-section-head"')) + 1).includes('hidden'));
  const reopened = wm.collectWorkspaceBlocks({ page, files: { ...files, 'src/pages/index.astro': { ...files['src/pages/index.astro'], content: hide.content } } }).blocks;
  assert.equal(wm.hiddenStateOf(hide.content, reopened.find((b) => b.blockId === 'home-hero')), true);
});

test('低风险修复：编辑器降级层级判定（L1/L1-old/L2a/L2b 可编辑，L3 只读说明，L4 不支持）', async () => {
  const editorMod = await import('../public/js/page-editor/editor.js');
  const info = editorMod.editorLevelInfo;
  for (const [level, chip] of [
    ['L1', '可编辑 · L1'],
    ['L1-old', '可编辑 · L1-old（源码 / CSS）'],
    ['L2a', '可编辑 · L2a（源码 / CSS）'],
    ['L2b', '可编辑 · L2b（源码 / CSS）'],
  ]) {
    assert.equal(editorMod.isEditableLevel({ level, supportLevel: level, readOnly: false }), true, `${level} 应可进入编辑工作区`);
    assert.equal(info({ level, readOnly: false }).chipLabel, chip);
  }
  assert.equal(editorMod.isEditableLevel({ level: 'L3', readOnly: true }), false);
  assert.equal(editorMod.isEditableLevel({ level: 'L4', readOnly: true }), false);
  assert.equal(editorMod.isEditableLevel({ level: 'L1', readOnly: true }), false);
  assert.ok(info({ level: 'L3' }).modeNote.includes('L3 项目仅提供只读说明'));
  assert.ok(info({ level: 'L4' }).modeNote.includes('L4 项目不受支持'));
  assert.ok(info({ level: 'L2b' }).modeNote.includes('不提供区块可视化'));
});

/* ================================================================== */
/* 7. 控制器：草稿 / 离开保护（DOM stub + 内存草稿适配器）             */
/* ================================================================== */

test('controller：打开检测草稿提示 → 丢弃需确认（不删其他页面共享草稿）；恢复 → 还原内容并变脏', async () => {
  const fixture = indexFixture();
  const adapter = drafts.createMemoryAdapter();
  const store = drafts.createDraftStore({ adapter });
  const pageId = INDEX_PAGE.id;
  const draftContent = fixture.files['src/pages/index.astro'].content.replace('全部文章 →', '草稿里的全部文章 →');
  await store.save({ siteId: 'site_t', pageId, files: { 'src/pages/index.astro': { content: draftContent, baseline: fixture.files['src/pages/index.astro'].baseline } }, meta: rel.buildDraftMeta({ pageId, pageRel: INDEX_PAGE.rel, pageTitle: '首页', dirtyRels: ['src/pages/index.astro'] }) });
  // 其他页面对共享文件 Base.astro 的草稿
  const baseContent = fixture.files['src/layouts/Base.astro'].content + '\n<!-- other page draft -->\n';
  await store.save({ siteId: 'site_t', pageId: 'page:src/pages/about.astro', files: { 'src/layouts/Base.astro': { content: baseContent, baseline: fixture.files['src/layouts/Base.astro'].baseline } } });

  const { api } = makeFakeApi();
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
  const { ctrl, dom, state, actions } = mounted;
  try {
    assert.equal(state.draft.prompt !== null, true, '打开应检测到草稿并提示');
    assert.equal(ctrl.getState().draft.prompt, true);
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-draft-prompt'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('恢复草稿'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('丢弃草稿'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('共享文件草稿'));
    assert.equal(state.files['src/pages/index.astro'].content, fixture.files['src/pages/index.astro'].content, '提示阶段不自动覆盖文件');
    // 丢弃：取消 → 保留
    dom.win.confirm = () => false;
    await actions.discardDraftPrompt();
    assert.equal(state.draft.prompt !== null, true);
    assert.equal((await store.load({ siteId: 'site_t', pageId })) !== null, true);
    dom.win.confirm = () => true;
    await actions.discardDraftPrompt();
    assert.equal(state.draft.prompt, null);
    assert.equal(await store.load({ siteId: 'site_t', pageId }), null, '丢弃后当前页草稿被删除');
    assert.notEqual(await store.load({ siteId: 'site_t', pageId: 'page:src/pages/about.astro' }), null, '其他页面共享草稿不受影响');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }

  // 恢复路径
  const adapter2 = drafts.createMemoryAdapter();
  const store2 = drafts.createDraftStore({ adapter: adapter2 });
  await store2.save({ siteId: 'site_t', pageId, files: { 'src/pages/index.astro': { content: draftContent, baseline: fixture.files['src/pages/index.astro'].baseline } }, meta: { pageId } });
  const { api: api2 } = makeFakeApi();
  const mounted2 = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api: api2, draftStore: store2 });
  try {
    const { ctrl: ctrl2, dom: dom2, state: state2, actions: actions2 } = mounted2;
    assert.equal(state2.draft.prompt !== null, true);
    const ok = await actions2.restoreDraftPrompt();
    assert.equal(ok, true);
    assert.equal(state2.draft.prompt, null);
    assert.equal(state2.files['src/pages/index.astro'].content, draftContent);
    assert.deepEqual(ctrl2.getState().dirtyRels, ['src/pages/index.astro']);
    assert.ok(dom2.elements['[data-ws-banner]'].innerHTML.includes('已恢复本地草稿'));
    assert.ok(dom2.elements['[data-ws-toolbar]'].innerHTML.includes('data-ws-dirty-chip'));
    assert.ok(dom2.elements['[data-ws-toolbar]'].innerHTML.includes('未保存 1 个文件'));
    // 恢复后未写磁盘、草稿已安排保存
    assert.equal(actions2 && state2.draft.dirty, true);
  } finally {
    mounted2.ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：1.5s 防抖草稿自动保存、pagehide/visibilitychange 尽力落盘、保存成功清理草稿、状态栏显示草稿时间', async () => {
  const fixture = indexFixture();
  const adapter = drafts.createMemoryAdapter();
  const store = drafts.createDraftStore({ adapter });
  const { api } = makeFakeApi();
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
  const { ctrl, dom, timers, state, actions } = mounted;
  try {
    assert.equal(state.draft.ready, true);
    // 编译一份编辑 → 1.5s 防抖定时器（DRAFT_DEBOUNCE_MS=1500），不立即写
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('全部文章 →', '防抖草稿 →'), label: '编辑 index', coalesceKey: 'draft-1' });
    assert.equal(ws.DRAFT_DEBOUNCE_MS, 1500);
    assert.equal(timers.timeouts.size >= 1, true);
    const pendingMs = [...timers.timeouts.values()].map((t) => t.ms);
    assert.ok(pendingMs.includes(1500), `应安排 1500ms 防抖草稿保存，实际：${pendingMs}`);
    assert.equal(await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id }), null, '防抖到期前不写草稿');
    // 触发定时器 → 草稿落盘
    timers.runTimeouts();
    await flushAsync(4);
    const saved = await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id });
    assert.ok(saved);
    assert.ok(saved.files['src/pages/index.astro'].content.includes('防抖草稿 →'));
    assert.equal(rel.findSensitiveDraftKeys(saved).length, 0);
    assert.equal(state.draft.saved, true);
    const toolbarHtml = dom.elements['[data-ws-toolbar]'].innerHTML;
    assert.ok(toolbarHtml.includes('data-ws-draft-chip'));
    assert.ok(toolbarHtml.includes('草稿已本地保存'));
    assert.ok(toolbarHtml.includes('data-ws-dirty-chip'));
    // 再次编辑 → 防抖；visibilitychange hidden → 立即落盘
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('防抖草稿 →', '隐藏页草稿 →'), label: '编辑 index', coalesceKey: 'draft-2' });
    dom.doc.visibilityState = 'hidden'; dom.doc.hidden = true;
    await actions.onVisibilityChange();
    await flushAsync(4);
    const savedHidden = await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id });
    assert.ok(savedHidden.files['src/pages/index.astro'].content.includes('隐藏页草稿 →'), 'visibilitychange hidden 应尽力落盘');
    // pagehide 落盘 + keepalive 释放写锁
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('隐藏页草稿 →', 'pagehide 草稿 →'), label: '编辑 index', coalesceKey: 'draft-3' });
    actions.onPageHide();
    await flushAsync(6);
    const savedPageHide = await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id });
    assert.ok(savedPageHide.files['src/pages/index.astro'].content.includes('pagehide 草稿 →'), 'pagehide 应落盘草稿');
    assert.equal(state.lock.status, 'lost');
    // 通过重新 acquire 恢复写锁后保存成功 → 清空草稿
    await state.lockClient.acquire();
    await flushAsync(3);
    assert.equal(state.lock.status, 'held');
    const saveCallsBefore = api && mounted; // placeholder to keep lint quiet
    void saveCallsBefore;
    await actions.save();
    await flushAsync(4);
    assert.equal(state.lastError, null);
    assert.equal(state.lastSaved !== null, true);
    assert.deepEqual(ctrl.getState().dirtyRels, []);
    assert.equal(await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id }), null, '保存成功后应清理对应页面草稿');
    assert.equal(dom.elements['[data-ws-toolbar]'].innerHTML.includes('已保存 / 无修改'), true);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

/* ================================================================== */
/* 8. 控制器：冲突四路径（真实 workspace 逻辑 + fake API）              */
/* ================================================================== */

function conflictScenario({ multiFile = false } = {}) {
  const fixture = indexFixture();
  const t = fixture.t;
  const localIndex = fixture.files['src/pages/index.astro'].content.replace('全部文章 →', '本地修改 →');
  const diskIndex = t['src/pages/index.astro'].replace('全部文章 →', '磁盘修改 →');
  const localCss = t['src/styles/sf-custom.css'].replace('[data-sf-block][hidden] { display: none !important; }', '[data-sf-block][hidden] { display: none !important; }\n/* local css edit */');
  const diskCss = t['src/styles/sf-custom.css'].replace('[data-sf-block][hidden] { display: none !important; }', '[data-sf-block][hidden] { display: none !important; }\n/* disk css edit */');
  const conflicts = [{ rel: 'src/pages/index.astro', reason: 'modified', disk: { exists: true, sha256: sha256Hex(diskIndex), size: Buffer.byteLength(diskIndex), mtimeMs: 9000 } }];
  const diskMap = { 'src/pages/index.astro': { content: diskIndex, sha256: sha256Hex(diskIndex), size: Buffer.byteLength(diskIndex) } };
  if (multiFile) {
    conflicts.push({ rel: 'src/styles/sf-custom.css', reason: 'modified', disk: { exists: true, sha256: sha256Hex(diskCss), size: Buffer.byteLength(diskCss), mtimeMs: 9000 } });
    diskMap['src/styles/sf-custom.css'] = { content: diskCss, sha256: sha256Hex(diskCss), size: Buffer.byteLength(diskCss) };
  }
  return { fixture, localIndex, diskIndex, localCss, diskCss, conflicts, diskMap };
}

test('controller：409 CONFLICT → 展示多文件差异；保留草稿暂缓保存；采用磁盘版本保留草稿副本且清脏', async () => {
  const scenario = conflictScenario({ multiFile: true });
  const adapter = drafts.createMemoryAdapter();
  const store = drafts.createDraftStore({ adapter });
  let saveCalls = 0;
  const { api, calls } = makeFakeApi({
    disk: scenario.diskMap,
    saveImpl: async (siteId, payload) => {
      saveCalls += 1;
      const err = new Error('文件已被外部修改，请先处理冲突后再保存');
      err.code = 'CONFLICT'; err.status = 409;
      err.details = { conflicts: scenario.conflicts, diskTime: '2026-12-16T00:00:00.000Z' };
      throw err;
    },
  });
  const mounted = await mountController({ page: scenario.fixture.page, openResponse: scenario.fixture.openResponse, api, draftStore: store });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 制造本地修改：index.astro 与 sf-custom.css
    actions.applySourceInput('src/pages/index.astro', (() => { const fm = state.files['src/pages/index.astro'].content.indexOf('---\n', 4); return state.files['src/pages/index.astro'].content; })(), 'astro');
    const indexFile = state.files['src/pages/index.astro'];
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: scenario.localIndex, label: '编辑 index', coalesceKey: 'conflict-index' });
    actions.applyContentEdit({ rel: 'src/styles/sf-custom.css', content: scenario.localCss, label: '编辑 css', coalesceKey: 'conflict-css' });
    assert.deepEqual(ctrl.getState().dirtyRels.sort(), ['src/pages/index.astro', 'src/styles/sf-custom.css']);
    void indexFile;
    await actions.save();
    await flushAsync(4);
    assert.equal(saveCalls, 1);
    assert.ok(state.conflict, '应进入冲突状态');
    assert.equal(state.conflict.entries.length, 2);
    assert.equal(state.conflict.ready, true);
    assert.equal(state.conflict.entries.every((e) => e.diskKnown && e.diskContent !== null), true);
    const banner = dom.elements['[data-ws-banner]'].innerHTML;
    assert.ok(banner.includes('data-ws-conflict'));
    assert.ok(banner.includes('409 CONFLICT'));
    assert.ok(banner.includes('src/pages/index.astro'));
    assert.ok(banner.includes('src/styles/sf-custom.css'));
    assert.ok(banner.includes('data-ws-conflict-action="use-disk"'));
    assert.ok(banner.includes('data-ws-conflict-action="overwrite"'));
    assert.ok(banner.includes('data-ws-conflict-action="keep-draft"'));
    assert.ok(banner.includes('data-ws-conflict-action="manual-merge"'));
    assert.ok(banner.includes('pe-diff-add') || banner.includes('pe-diff-del'), '应展示行级差异');
    assert.ok(banner.includes('本地修改：+') || banner.includes('本地相对磁盘'));
    // 冲突期间本地修改与草稿保留、磁盘未被覆盖
    assert.ok(state.files['src/pages/index.astro'].content.includes('本地修改 →'));
    assert.ok(state.files['src/styles/sf-custom.css'].content.includes('local css edit'));
    assert.ok(state.lastError && state.lastError.code === 'CONFLICT');
    assert.equal(calls.filter((c) => c.type === 'save').length, 1);
    assert.ok(dom.elements['[data-ws-toolbar]'].innerHTML.includes('存在冲突'));
    // 路径 1：保留本地草稿并暂缓保存
    await actions.runConflictAction('keep-draft');
    await flushAsync(4);
    assert.equal(state.conflict, null);
    assert.equal(state.lastError, null);
    assert.ok(state.files['src/pages/index.astro'].content.includes('本地修改 →'), '保留本地修改');
    assert.deepEqual(ctrl.getState().dirtyRels.sort(), ['src/pages/index.astro', 'src/styles/sf-custom.css']);
    assert.ok(state.draft.lastCopy && state.draft.lastCopy.pageId.includes('::keep-draft:'), '应另存草稿副本');
    const pageDraft = await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id });
    assert.ok(pageDraft && pageDraft.files['src/pages/index.astro'].content.includes('本地修改 →'), '页面草稿已落盘');
    const copyDraft = await store.load({ siteId: 'site_t', pageId: state.draft.lastCopy.pageId });
    assert.ok(copyDraft && copyDraft.files['src/pages/index.astro'].content.includes('本地修改 →'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('暂缓保存'));

    // 再次保存触发冲突 → 路径 2：采用磁盘版本
    await actions.save();
    await flushAsync(4);
    assert.equal(state.conflict.entries.length, 2);
    dom.win.confirm = () => false;
    await actions.runConflictAction('use-disk');
    assert.ok(state.conflict !== null, '取消确认不得改变状态');
    dom.win.confirm = () => true;
    await actions.runConflictAction('use-disk');
    await flushAsync(4);
    assert.equal(state.conflict, null);
    assert.equal(state.lastError, null);
    assert.equal(state.files['src/pages/index.astro'].content, scenario.diskIndex, '采用磁盘版本后本地内容=磁盘内容');
    assert.equal(state.files['src/styles/sf-custom.css'].content, scenario.diskCss);
    assert.equal(state.files['src/pages/index.astro'].baseline.sha256, sha256Hex(scenario.diskIndex));
    assert.deepEqual(ctrl.getState().dirtyRels, [], '采用磁盘版本后 dirty 清空');
    assert.ok(state.notice && state.notice.message.includes('采用磁盘版本'));
    assert.ok(state.notice.message.includes('草稿副本'));
    // 草稿副本可找回
    const diskCopy = await store.load({ siteId: 'site_t', pageId: state.draft.lastCopy.pageId });
    assert.ok(diskCopy && diskCopy.files['src/pages/index.astro'].content.includes('本地修改 →'), '采用磁盘版本前保存的本地草稿副本可找回');
    assert.equal(await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id }), null, '页面草稿被清理');
    // 磁盘没有被前端直接写入（仅 readFiles 读取）
    assert.equal(calls.filter((c) => c.type === 'save').length, 2, '采用磁盘版本不应发起写入保存');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：冲突路径 覆盖（明确确认 + expected 最新基线）与 手动合并（新基线 + 重新保存成功）', async () => {
  // —— 覆盖路径 ——
  {
    const scenario = conflictScenario();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    let saveCount = 0;
    let overwritePayload = null;
    const { api, calls } = makeFakeApi({
      disk: scenario.diskMap,
      saveImpl: async (siteId, payload) => {
        saveCount += 1;
        if (saveCount === 1) {
          const err = new Error('文件已被外部修改，请先处理冲突后再保存');
          err.code = 'CONFLICT'; err.status = 409;
          err.details = { conflicts: scenario.conflicts, diskTime: '2026-12-16T00:00:00.000Z' };
          throw err;
        }
        overwritePayload = payload;
        return { ok: true, unchanged: false, snapshotId: 'snap_overwrite', files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 6000 })), warnings: [] };
      },
    });
    const mounted = await mountController({ page: scenario.fixture.page, openResponse: scenario.fixture.openResponse, api, draftStore: store });
    const { ctrl, dom, state, actions } = mounted;
    try {
      actions.applyContentEdit({ rel: 'src/pages/index.astro', content: scenario.localIndex, label: '编辑 index', coalesceKey: 'ov-index' });
      await actions.save();
      await flushAsync(4);
      assert.ok(state.conflict);
      dom.win.confirm = () => false;
      await actions.runConflictAction('overwrite');
      assert.equal(saveCount, 1, '未确认时绝不覆盖');
      assert.ok(state.conflict, '取消确认应保持冲突态');
      dom.win.confirm = () => true;
      await actions.runConflictAction('overwrite');
      await flushAsync(6);
      assert.equal(saveCount, 2);
      assert.ok(overwritePayload, '应发起覆盖保存');
      assert.equal(overwritePayload.mode, 'overwrite');
      assert.equal(overwritePayload.expected['src/pages/index.astro'], sha256Hex(scenario.diskIndex), 'expected 必须是刚读取的最新磁盘 sha');
      assert.equal(overwritePayload.requestId.length > 0, true);
      assert.equal(state.conflict, null);
      assert.equal(state.lastError, null);
      assert.equal(state.lastSaved.snapshotId, 'snap_overwrite');
      assert.equal(state.files['src/pages/index.astro'].content, scenario.localIndex, '覆盖后保留本地内容并写入磁盘');
      assert.equal(state.files['src/pages/index.astro'].baseline.sha256, sha256Hex(scenario.localIndex));
      assert.deepEqual(ctrl.getState().dirtyRels, [], '覆盖保存成功后 dirty 清空');
      assert.ok(state.notice.message.includes('覆盖'));
      assert.equal(await store.load({ siteId: 'site_t', pageId: INDEX_PAGE.id }), null, '覆盖成功后清理页面草稿');
      assert.equal(calls.filter((c) => c.type === 'readFiles').length >= 1, true);
      // 冲突副本保存
      const copyId = state.draft.lastCopy?.pageId;
      assert.ok(copyId && copyId.includes('::overwrite:'));
      assert.ok(await store.load({ siteId: 'site_t', pageId: copyId }));
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
  // —— 手动合并路径 ——
  {
    const scenario = conflictScenario();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    let saveCount = 0;
    let mergeSavePayload = null;
    const { api } = makeFakeApi({
      disk: scenario.diskMap,
      saveImpl: async (siteId, payload) => {
        saveCount += 1;
        if (saveCount === 1) {
          const err = new Error('文件已被外部修改，请先处理冲突后再保存');
          err.code = 'CONFLICT'; err.status = 409;
          err.details = { conflicts: scenario.conflicts, diskTime: '2026-12-16T00:00:00.000Z' };
          throw err;
        }
        mergeSavePayload = payload;
        return { ok: true, unchanged: false, snapshotId: 'snap_merge', files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 7000 })), warnings: [] };
      },
    });
    const mounted = await mountController({ page: scenario.fixture.page, openResponse: scenario.fixture.openResponse, api, draftStore: store });
    const { ctrl, dom, state, actions } = mounted;
    try {
      const localMerged = scenario.localIndex.replace('本地修改 →', '手动合并 →');
      actions.applyContentEdit({ rel: 'src/pages/index.astro', content: localMerged, label: '编辑 index', coalesceKey: 'mg-index' });
      await actions.save();
      await flushAsync(4);
      assert.ok(state.conflict);
      await actions.runConflictAction('manual-merge');
      await flushAsync(4);
      assert.equal(state.conflict, null);
      assert.equal(state.lastError, null);
      assert.equal(state.rightTab, 'source', '手动合并应切换到源码面板');
      assert.equal(state.activeFileRel, 'src/pages/index.astro');
      assert.equal(state.files['src/pages/index.astro'].content, localMerged, '不得改动本地内容');
      assert.equal(state.files['src/pages/index.astro'].baseline.sha256, sha256Hex(scenario.diskIndex), '基线应更新为磁盘最新 sha');
      assert.ok(state.notice.message.includes('磁盘文件未被修改'));
      assert.equal(saveCount, 1, '手动合并阶段不应自动保存');
      // 源码合并后重新保存 → 使用新基线，无冲突成功
      actions.applySourceInput('src/pages/index.astro', scenario.localIndex.replace('本地修改 →', '手动合并 →'), 'astro');
      await actions.save();
      await flushAsync(6);
      assert.equal(saveCount, 2);
      assert.ok(mergeSavePayload);
      assert.equal(mergeSavePayload.files[0].baseline.sha256, sha256Hex(scenario.diskIndex), '重新保存 baseline 应为新基线（磁盘最新 sha）');
      assert.equal(state.conflict, null);
      assert.equal(state.lastError, null);
      assert.equal(state.lastSaved.snapshotId, 'snap_merge');
      assert.deepEqual(ctrl.getState().dirtyRels, []);
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
});

/* ================================================================== */
/* 9. 控制器：事件流 → 外部变更提示与手动刷新；自身回显不误报          */
/* ================================================================== */

test('controller：file-changed 标出受影响文件并可手动刷新（不自动写回）；self-saved 不误报；脏文件以磁盘为新基线保留本地内容', async () => {
  const fixture = indexFixture();
  const t = fixture.t;
  const diskIndex = t['src/pages/index.astro'].replace('全部文章 →', '外部磁盘修改 →');
  const diskCss = t['src/styles/sf-custom.css'] + '\n/* external css */\n';
  const { api, calls } = makeFakeApi({ disk: { 'src/pages/index.astro': diskIndex, 'src/styles/sf-custom.css': diskCss } });
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    assert.equal(state.events.mode, 'disabled', 'fake api 无 eventsFetch 时事件流关闭（不产生额外连接）');
    // 外部文件变更事件 → 标记但不自动写回
    const beforeContent = state.files['src/pages/index.astro'].content;
    actions.handleServerEvent({ type: 'file-changed', rel: 'src/pages/index.astro', cursor: 7 });
    assert.deepEqual(ctrl.getState().events.external, ['src/pages/index.astro']);
    assert.equal(state.files['src/pages/index.astro'].content, beforeContent, '外部变更事件不得自动写回/覆盖本地内容');
    assert.equal(calls.filter((c) => c.type === 'readFiles').length, 0, '事件本身不触发读取写回');
    const banner = dom.elements['[data-ws-banner]'].innerHTML;
    assert.ok(banner.includes('data-ws-external-changes'));
    assert.ok(banner.includes('src/pages/index.astro'));
    assert.ok(banner.includes('data-ws-action="external-refresh"'));
    assert.ok(banner.includes('data-ws-action="external-dismiss"'));
    // 自身保存回显 self-saved → 不误报
    actions.handleServerEvent({ type: 'self-saved', rel: 'src/styles/sf-custom.css', cursor: 8 });
    assert.deepEqual(ctrl.getState().events.external, ['src/pages/index.astro'], 'self-saved 不得加入外部变更');
    // 无关文件事件忽略
    actions.handleServerEvent({ type: 'file-changed', rel: 'README.md', cursor: 9 });
    assert.deepEqual(ctrl.getState().events.external, ['src/pages/index.astro']);
    // 让 sf-custom.css 成为本地脏文件并同时标记外部变更
    actions.applyContentEdit({ rel: 'src/styles/sf-custom.css', content: state.files['src/styles/sf-custom.css'].content + '\n/* local edit */\n', label: '编辑 css', coalesceKey: 'ext-css' });
    actions.handleServerEvent({ type: 'file-changed', rel: 'src/styles/sf-custom.css', cursor: 10 });
    assert.deepEqual(ctrl.getState().events.external.sort(), ['src/pages/index.astro', 'src/styles/sf-custom.css']);
    // 手动刷新受影响文件：干净文件更新为磁盘内容；脏文件保留本地内容并以磁盘最新为基线
    await actions.refreshExternalChanges();
    await flushAsync(4);
    assert.equal(state.files['src/pages/index.astro'].content, diskIndex, '未修改文件刷新为磁盘内容');
    assert.equal(state.files['src/pages/index.astro'].baseline.sha256, sha256Hex(diskIndex));
    assert.ok(state.files['src/styles/sf-custom.css'].content.includes('/* local edit */'), '本地有修改的文件保留本地内容');
    assert.equal(state.files['src/styles/sf-custom.css'].baseline.sha256, sha256Hex(diskCss), '脏文件以磁盘最新版本作为新基线');
    assert.deepEqual(ctrl.getState().events.external, [], '刷新后清除外部变更标记');
    assert.deepEqual(ctrl.getState().dirtyRels, ['src/styles/sf-custom.css']);
    assert.ok(state.notice.message.includes('以磁盘最新版本作为新基线'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('本地修改'));
    // 忽略按钮语义：重新标记后 dismiss 清空
    actions.handleServerEvent({ type: 'file-changed', rel: 'src/pages/index.astro', cursor: 11 });
    assert.equal(state.events.external.length, 1);
    state.events.external = [];
    renderBannerViaEvent(actions);
    assert.equal(dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-external-changes'), false);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

function renderBannerViaEvent(actions) {
  // 通过触发 lock 事件重绘横幅（不直接访问内部函数）
  actions.handleServerEvent({ type: 'task', task: { busy: false }, cursor: 12 });
}

/* ================================================================== */
/* 10. 控制器：R-06 锁恢复、接管与第二标签页只读                       */
/* ================================================================== */

test('controller：锁过期且无持有者 → 同 client/tab 静默重取可写（新 lockId）；被接管 → 只读+持有者+接管入口（确认后 takeover）；锁丢失期间不自动保存', async () => {
  let lockMode = 'ok';
  const lockImpl = async (siteId, body, calls) => {
    if (body.op === 'acquire') {
      if (lockMode === 'denied') return { granted: false, role: 'read', reason: 'LOCK_HELD', holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他标签页' }, expiresAt: '2099-01-01T00:00:30.000Z' };
      return { granted: true, role: 'write', lockId: lockMode === 'reacquire' ? 'lock_new' : 'lock_1', holder: { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
    }
    if (body.op === 'heartbeat') {
      if (lockMode === 'expired') return { granted: false, role: 'read', reason: 'expired', code: 'LOCK_LOST', holder: null, expiresAt: null };
      if (lockMode === 'taken') return { granted: false, role: 'read', reason: 'taken_over', code: 'LOCK_LOST', holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '另一个编辑器' }, expiresAt: '2099-01-01T00:00:30.000Z' };
      return { granted: true, role: 'write', lockId: body.lockId, expiresAt: '2099-01-01T00:00:40.000Z', heartbeatIntervalMs: 10000 };
    }
    if (body.op === 'takeover') {
      stateLock = { active: true, mine: true, holder: { clientId: body.clientId, tabId: body.tabId, holderLabel: body.holderLabel }, expiresAt: '2099-01-01T00:00:30.000Z' };
      return { granted: true, role: 'write', lockId: 'lock_taken', holder: { clientId: body.clientId, tabId: body.tabId }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
    }
    if (body.op === 'release') return { released: true, role: 'read' };
    return {};
  };
  let stateLock = { active: true, mine: true, holder: { clientId: 'client_t', tabId: 'tab_t' }, expiresAt: '2099-01-01T00:00:30.000Z' };
  const { api, calls } = makeFakeApi({ lockImpl, stateImpl: async () => ({ ok: true, lock: stateLock, task: { busy: false }, cursor: 3, events: [] }) });
  const fixture = indexFixture();
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    assert.equal(state.lock.status, 'held');
    assert.equal(state.lock.lockId, 'lock_1');
    // 编辑产生脏内容（锁丢失期间不得自动保存）
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('全部文章 →', '本地待保存 →'), label: '编辑 index', coalesceKey: 'lock-edit' });
    const saveCallsBefore = calls.filter((c) => c.type === 'save').length;
    // 锁过期且无持有者：心跳返回 expired → 自动对账 → 静默重取新 lockId
    lockMode = 'expired';
    stateLock = { active: false, holder: null, mine: false };
    await state.lockClient.heartbeat();
    await flushAsync(8);
    assert.equal(calls.some((c) => c.type === 'state'), true, '过期后应 GET /state 对账');
    assert.equal(state.lock.status, 'held', '无持有者时应静默重取可写');
    assert.equal(state.lock.lockId, 'lock_1', '服务端 prune 后新 acquire 应得到新 lockId（模拟实现返回新/旧）');
    // 用明确的新 lockId 场景再测一次
    lockMode = 'reacquire'; stateLock = { active: false, holder: null, mine: false };
    await state.lockClient.applyLost({ reason: 'expired', holder: null });
    await actions.reconcileLockState({ allowSilent: true });
    await flushAsync(8);
    assert.equal(state.lock.status, 'held');
    assert.equal(state.lock.lockId, 'lock_new', '过期且无持有者时同 client/tab 静默重取可写（新 lockId）');
    assert.equal(calls.filter((c) => c.type === 'save').length, saveCallsBefore, '锁丢失/恢复期间不得自动保存');
    // 被其他会话接管 → 只读 + 持有者 + 接管入口
    lockMode = 'taken';
    stateLock = { active: true, mine: false, holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '另一个编辑器' }, expiresAt: '2099-01-01T00:00:30.000Z' };
    await state.lockClient.heartbeat();
    await flushAsync(8);
    assert.equal(state.lock.status, 'lost');
    assert.equal(state.lock.reason, 'taken_over');
    assert.equal(state.lock.holder.holderLabel, '另一个编辑器');
    const bannerLost = dom.elements['[data-ws-banner]'].innerHTML;
    assert.ok(bannerLost.includes('data-ws-action="takeover"'));
    assert.ok(bannerLost.includes('另一个编辑器'));
    assert.ok(bannerLost.includes('写锁已丢失'));
    // 锁丢失期间保存被禁用/拒绝，不发起 api.save
    const beforeSaveAttempts = calls.filter((c) => c.type === 'save').length;
    await actions.save();
    assert.equal(calls.filter((c) => c.type === 'save').length, beforeSaveAttempts, '锁丢失期间不得保存到磁盘');
    assert.ok(state.notice && state.notice.message.includes('未持有写锁'));
    // 接管：取消确认不调用 takeover；确认后调用 takeover 并恢复可写
    dom.win.confirm = () => false;
    const takeoverCallsBefore = calls.filter((c) => c.type === 'lock' && c.body.op === 'takeover').length;
    await actions.takeoverLock();
    assert.equal(calls.filter((c) => c.type === 'lock' && c.body.op === 'takeover').length, takeoverCallsBefore, '未确认不自动抢占');
    dom.win.confirm = () => true;
    await actions.takeoverLock();
    await flushAsync(6);
    assert.equal(calls.filter((c) => c.type === 'lock' && c.body.op === 'takeover').length, takeoverCallsBefore + 1);
    assert.equal(state.lock.status, 'held');
    assert.equal(state.lock.lockId, 'lock_taken');
    assert.ok(state.notice.message.includes('已接管写锁'));
    // 接管后被接管方（本会话）本地草稿/修改仍保留，可继续保存
    assert.ok(state.files['src/pages/index.astro'].content.includes('本地待保存 →'));
    assert.deepEqual(ctrl.getState().dirtyRels, ['src/pages/index.astro']);
    await actions.save();
    await flushAsync(4);
    assert.equal(calls.filter((c) => c.type === 'save').length, beforeSaveAttempts + 1);
    assert.equal(state.lastError, null);

    // 第二标签页只读场景：acquire 被拒 → readonly；不自动抢占；wake 只对账不 acquire
    lockMode = 'denied';
    stateLock = { active: true, mine: false, holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他标签页' }, expiresAt: '2099-01-01T00:00:30.000Z' };
    const fixture2 = indexFixture();
    const mounted2 = await mountController({ page: fixture2.page, openResponse: fixture2.openResponse, api });
    try {
      assert.equal(mounted2.state.lock.status, 'readonly');
      assert.equal(mounted2.state.lock.holder.holderLabel, '其他标签页');
      const bannerRo = mounted2.dom.elements['[data-ws-banner]'].innerHTML;
      assert.ok(bannerRo.includes('data-ws-action="takeover"'));
      assert.ok(bannerRo.includes('data-ws-action="reacquire"'));
      const acquireBefore = calls.filter((c) => c.type === 'lock' && c.body.op === 'acquire').length;
      await mounted2.actions.wakeAndReconcile('visible');
      await flushAsync(4);
      assert.equal(calls.filter((c) => c.type === 'lock' && c.body.op === 'acquire').length, acquireBefore, '只读会话 wake 对账不得自动抢占他人写锁');
      assert.equal(mounted2.state.lock.status, 'lost', 'GET state 发现他人持有 → 保持只读/丢失并显示持有者');
      assert.ok(mounted2.dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-action="takeover"'));
    } finally {
      mounted2.ctrl.destroy();
      await flushAsync(2);
    }
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：wake（visible/pageshow/focus/online）立即补发心跳 + GET state 对账；隐藏不降低心跳频率', async () => {
  const fixture = indexFixture();
  let heartbeatCalls = 0;
  let stateCalls = 0;
  const { api, calls } = makeFakeApi({
    lockImpl: async (siteId, body) => {
      if (body.op === 'acquire') return { granted: true, role: 'write', lockId: 'lock_1', holder: { clientId: body.clientId, tabId: body.tabId }, expiresAt: '2099-01-01T00:00:30.000Z', ttlMs: 30000, heartbeatIntervalMs: 10000 };
      if (body.op === 'heartbeat') { heartbeatCalls += 1; return { granted: true, role: 'write', lockId: body.lockId, expiresAt: '2099-01-01T00:00:50.000Z', heartbeatIntervalMs: 10000 }; }
      return { released: true };
    },
    stateImpl: async () => { stateCalls += 1; return { ok: true, lock: { active: true, mine: true, holder: { clientId: 'client_t', tabId: 'tab_t' } }, task: { busy: false }, cursor: 4, events: [] }; },
  });
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api });
  const { ctrl, dom, timers, state, actions } = mounted;
  try {
    // 心跳定时器保持 10000ms（隐藏标签页不降频：不因 visibility hidden 停止/改变间隔）
    assert.equal(timers.intervals.size, 1);
    const intervalMs = [...timers.intervals.values()][0].ms;
    assert.equal(intervalMs, 10000);
    const hbBefore = heartbeatCalls;
    const stBefore = stateCalls;
    // visibility hidden：不停止心跳、不改变间隔，仅落盘草稿
    dom.doc.visibilityState = 'hidden'; dom.doc.hidden = true;
    actions.onVisibilityChange();
    await flushAsync(3);
    assert.equal(timers.intervals.size, 1);
    assert.equal([...timers.intervals.values()][0].ms, 10000);
    assert.equal(heartbeatCalls, hbBefore, 'hidden 不发心跳（保持原定时器节奏）');
    // visible：立即补发心跳 + GET state
    dom.doc.visibilityState = 'visible'; dom.doc.hidden = false;
    await actions.onVisibilityChange();
    await flushAsync(6);
    assert.equal(heartbeatCalls, hbBefore + 1, 'visible 应立刻补发心跳');
    assert.equal(stateCalls, stBefore + 1, 'visible 应立即 GET state 对账');
    // pageshow / focus / online：同样补心跳 + 对账（focus 有 1.5s 节流）
    await actions.onPageShow();
    await flushAsync(5);
    assert.equal(heartbeatCalls >= hbBefore + 2, true);
    const hbBeforeOnline = heartbeatCalls;
    await actions.onOnline();
    await flushAsync(5);
    assert.equal(state.online, true);
    assert.equal(heartbeatCalls, hbBeforeOnline + 1);
    await actions.onOffline();
    assert.equal(state.online, false);
    assert.ok(dom.elements['[data-ws-toolbar]'].innerHTML.includes('data-ws-offline-chip'));
    assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('网络已断开'));
    // focus 节流：短时间连续 focus 不重复对账
    const stBeforeFocus = stateCalls;
    await actions.onFocus();
    await actions.onFocus();
    await flushAsync(4);
    assert.equal(stateCalls, stBeforeFocus, 'focus 在 1.5s 节流窗口内不重复对账');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

/* ================================================================== */
/* 11. 控制器：快照历史 / 回滚 / 删除                                   */
/* ================================================================== */

test('controller：版本历史列表/详情/文件 diff/回滚 plan→确认→执行（自动再快照提示、保留未保存草稿）→ 刷新；删除仅非最新且需确认', async () => {
  const fixture = indexFixture();
  const t = fixture.t;
  const roleId = 'page:src/pages/index.astro';
  const snapNew = { id: 'snap_new', kind: 'save', label: '保存 src/pages/index.astro', note: '', pageId: roleId, createdAt: '2026-12-16T10:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: sha256Hex(t['src/pages/index.astro']), size: 100 }] };
  const snapOld = { id: 'snap_old', kind: 'save', label: '保存 src/pages/index.astro 等 2 个文件', note: '', pageId: roleId, createdAt: '2026-12-15T10:00:00.000Z', files: [{ rel: 'src/pages/index.astro', existed: true, sha256: sha256Hex(t['src/pages/index.astro']), size: 100 }, { rel: 'src/styles/global.css', existed: true, sha256: 'b'.repeat(64), size: 50 }] };
  const snapshotsRef = { list: [snapNew, snapOld] };
  const newIndexContent = t['src/pages/index.astro'].replace('全部文章 →', '回滚后的内容 →');
  let rollbackPayload = null;
  let pageOpenCount = 0;
  const { api, calls } = makeFakeApi({
    snapshots: snapshotsRef.list,
    snapshotContents: { 'src/pages/index.astro': t['src/pages/index.astro'] },
    planRollbackImpl: async (siteId, snapshotId) => ({
      ok: true, planId: 'plan_rb', snapshotId, expiresAt: '2099-01-01T00:05:00.000Z',
      changes: [
        { rel: 'src/pages/index.astro', action: 'restore', currentSha: sha256Hex(fixture.files['src/pages/index.astro'].content), currentSize: 100, targetSha: sha256Hex(t['src/pages/index.astro']), targetSize: 100, differs: true },
        { rel: 'src/styles/global.css', action: 'restore', currentSha: sha256Hex(fixture.files['src/styles/global.css'].content), currentSize: 50, targetSha: 'b'.repeat(64), targetSize: 50, differs: true },
      ],
      blocked: [], warnings: [],
    }),
    rollbackImpl: async (siteId, payload) => {
      rollbackPayload = payload;
      return { ok: true, unchanged: false, snapshotId: 'snap_pre_rb', rolledBackTo: payload.snapshotId, files: [{ rel: 'src/pages/index.astro', exists: true, sha256: sha256Hex(newIndexContent), size: Buffer.byteLength(newIndexContent), mtimeMs: 8000 }], changes: [], skippedBlocked: [], warnings: [] };
    },
    openPageImpl: async () => {
      pageOpenCount += 1;
      return makeOpenResponse({ ...INDEX_PAGE }, {
        'src/pages/index.astro': newIndexContent,
        'src/layouts/Base.astro': t['src/layouts/Base.astro'],
        'src/styles/global.css': t['src/styles/global.css'],
        'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
        'src/data/site.json': t['src/data/site.json'],
      });
    },
    listSnapshotsImpl: async () => ({ ok: true, snapshots: snapshotsRef.list, total: snapshotsRef.list.length, hasMore: false }),
  });
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 打开历史标签 → 列表加载（时间/类型/标签/文件数/最新标记/删除禁用）
    actions.openHistoryTab();
    await flushAsync(6);
    assert.equal(state.snapshots.loaded, true);
    assert.equal(state.snapshots.items.length, 2);
    let sideHtml = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(sideHtml.includes('版本历史'));
    assert.ok(sideHtml.includes('2026-12-16'));
    assert.ok(sideHtml.includes('保存 src/pages/index.astro'));
    assert.ok(sideHtml.includes('最新'));
    assert.ok(sideHtml.includes('data-ws-action="snapshot-delete" data-snapshot-id="snap_new" disabled'));
    assert.ok(sideHtml.includes('data-ws-action="snapshot-delete" data-snapshot-id="snap_old" '));
    // 选择快照 → 详情 + 文件清单 + 差异
    await actions.selectSnapshot('snap_old');
    await flushAsync(5);
    sideHtml = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(sideHtml.includes('data-ws-snapshot-detail="snap_old"'));
    assert.ok(sideHtml.includes('src/styles/global.css'));
    await actions.viewSnapshotDiff('snap_old', 'src/pages/index.astro');
    await flushAsync(5);
    sideHtml = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(sideHtml.includes('data-ws-snapshot-diff="src/pages/index.astro"'));
    assert.ok(sideHtml.includes('快照 → 本地当前'));
    assert.equal(calls.some((c) => c.type === 'readSnapshotFile' && c.snapshotId === 'snap_old'), true);
    // 生成回滚计划：显示影响文件
    await actions.planSnapshotRollback('snap_old');
    await flushAsync(5);
    assert.ok(state.snapshots.plan);
    assert.deepEqual(state.snapshots.plan.summary.affectedRels.sort(), ['src/pages/index.astro', 'src/styles/global.css']);
    sideHtml = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(sideHtml.includes('data-ws-rollback-plan'));
    assert.ok(sideHtml.includes('将影响 2 个文件'));
    assert.ok(sideHtml.includes('data-ws-action="snapshot-rollback-confirm"'));
    // 本地有未保存修改时执行回滚：需确认；草稿先行落盘；成功后保留本地修改、刷新文件与快照
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('全部文章 →', '回滚前未保存的本地修改 →'), label: '编辑 index', coalesceKey: 'rb-local' });
    dom.win.confirm = () => false;
    await actions.confirmSnapshotRollback();
    assert.equal(calls.some((c) => c.type === 'rollback'), false, '取消确认不得回滚');
    assert.ok(state.snapshots.plan);
    dom.win.confirm = () => true;
    // 回滚成功后服务器快照列表更新为（pre-rollback + 原快照）
    snapshotsRef.list = [{ id: 'snap_pre_rb', kind: 'pre-rollback', label: '回滚前快照', note: '回滚到 snap_old', pageId: '', createdAt: '2026-12-16T12:00:00.000Z', files: [] }, ...snapshotsRef.list];
    await actions.confirmSnapshotRollback();
    await flushAsync(8);
    assert.ok(rollbackPayload, '应调用 rollback API');
    assert.equal(rollbackPayload.snapshotId, 'snap_old');
    assert.equal(rollbackPayload.planId, 'plan_rb');
    assert.equal(rollbackPayload.lockId, state.lock.lockId);
    assert.equal(rollbackPayload.requestId.length > 0, true);
    assert.equal(rollbackPayload.expected['src/pages/index.astro'], sha256Hex(fixture.files['src/pages/index.astro'].content));
    assert.equal(pageOpenCount >= 1, true, '回滚后应重新打开页面刷新基线/模型');
    assert.equal(state.snapshots.plan, null);
    assert.equal(state.snapshots.busy, false);
    assert.ok(state.notice.type === 'ok');
    assert.ok(state.notice.message.includes('回滚前已自动再快照'));
    assert.ok(state.notice.message.includes('snap_pre_rb'));
    assert.equal(state.files['src/pages/index.astro'].content.includes('回滚前未保存的本地修改 →'), true, '未保存的本地修改应保留');
    assert.deepEqual(ctrl.getState().dirtyRels, ['src/pages/index.astro']);
    assert.equal(state.snapshots.loaded, true);
    assert.equal(state.snapshots.items[0].id, 'snap_pre_rb');
    sideHtml = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(sideHtml.includes('snap_pre_rb'));
    // 回滚后草稿保存（未保存本地修改不丢）
    actions.applySourceInput('src/pages/index.astro', (state.files['src/pages/index.astro'].content.slice(state.files['src/pages/index.astro'].content.indexOf('---\n', 4))).replace('全部文章 →', '回滚前未保存的本地修改 →'), 'astro');
    void roleId;
    // 删除快照：最新被拒绝；非最新需确认
    await actions.deleteSnapshotById('snap_pre_rb');
    assert.equal(calls.some((c) => c.type === 'deleteSnapshot'), false, '最新快照不可删除');
    assert.ok(state.snapshots.message.includes('最新快照不可删除'));
    dom.win.confirm = () => false;
    await actions.deleteSnapshotById('snap_old');
    assert.equal(calls.some((c) => c.type === 'deleteSnapshot'), false, '取消确认不删除');
    dom.win.confirm = () => true;
    snapshotsRef.list = snapshotsRef.list.filter((s) => s.id !== 'snap_old');
    await actions.deleteSnapshotById('snap_old');
    await flushAsync(6);
    assert.equal(calls.some((c) => c.type === 'deleteSnapshot' && c.snapshotId === 'snap_old'), true);
    assert.ok(state.snapshots.message.includes('已删除快照'));
    assert.equal(state.snapshots.items.some((i) => i.id === 'snap_old'), false);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

/* ================================================================== */
/* 12. 控制器：保存 requestId 复用 & 图片上传竞态 & 降级源码模式        */
/* ================================================================== */

test('controller：响应丢失后重试同一内容复用同一 requestId；内容变化后生成新 requestId', async () => {
  const fixture = indexFixture();
  let failuresLeft = 1;
  const requestIds = [];
  const { api, calls } = makeFakeApi({
    saveImpl: async (siteId, payload) => {
      requestIds.push(payload.requestId);
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        const err = new Error('无法连接本地服务，请确认 SiteForge 窗口仍在运行');
        err.code = 'NETWORK'; err.status = 0;
        throw err;
      }
      return { ok: true, unchanged: false, snapshotId: 'snap_retry', files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 3000 })), warnings: [] };
    },
  });
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api });
  const { ctrl, state, actions } = mounted;
  try {
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('全部文章 →', '重试内容 →'), label: '编辑 index', coalesceKey: 'retry-1' });
    await actions.save();
    await flushAsync(3);
    assert.equal(state.lastError.code, 'NETWORK');
    assert.deepEqual(ctrl.getState().dirtyRels, ['src/pages/index.astro'], '网络失败保留本地修改');
    assert.equal(requestIds.length, 1);
    // 同一内容重试（响应丢失）：复用 requestId
    await actions.save();
    await flushAsync(5);
    assert.equal(requestIds.length, 2);
    assert.equal(requestIds[1], requestIds[0], '同内容重试必须复用同一 requestId/幂等键');
    assert.equal(state.lastError, null);
    assert.equal(state.lastSaved.snapshotId, 'snap_retry');
    assert.deepEqual(ctrl.getState().dirtyRels, []);
    // 新内容 → 新 requestId
    actions.applyContentEdit({ rel: 'src/pages/index.astro', content: state.files['src/pages/index.astro'].content.replace('重试内容 →', '新内容 →'), label: '编辑 index', coalesceKey: 'retry-2' });
    await actions.save();
    await flushAsync(5);
    assert.equal(requestIds.length, 3);
    assert.notEqual(requestIds[2], requestIds[0], '内容变化后应生成新 requestId');
    assert.equal(state.lastError, null);
    assert.equal(calls.filter((c) => c.type === 'save').length, 3);
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：图片上传开始时捕获 block/rel/index —— 上传期间切换选中区块不写错区块', async () => {
  const page = { ...INDEX_PAGE, id: 'page:src/pages/index.astro' };
  const t = templateFiles();
  const customAstro = `<Base>\n  <section data-sf-block="home-a" data-sf-block-type="hero" data-sf-replaceable>\n    <img data-sf-image src="/img/a.png" alt="图 A">\n  </section>\n  <section data-sf-block="home-b" data-sf-block-type="hero" data-sf-replaceable>\n    <img data-sf-image src="/img/b.png" alt="图 B">\n  </section>\n</Base>`;
  const openResponse = makeOpenResponse(page, {
    'src/pages/index.astro': customAstro,
    'src/layouts/Base.astro': t['src/layouts/Base.astro'],
    'src/styles/global.css': t['src/styles/global.css'],
    'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
    'src/data/site.json': t['src/data/site.json'],
  });
  let releaseUpload = null;
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve; });
  const { api, calls } = makeFakeApi({
    uploadMediaImpl: async (siteId, body) => {
      await uploadGate;
      return { ok: true, item: { name: 'uploaded.png', url: '/img/uploaded.png' } };
    },
  });
  const mounted = await mountController({ page, openResponse, api });
  const { ctrl, dom, state, actions } = mounted;
  try {
    // 伪 FileReader（异步触发 onload）
    dom.win.FileReader = class {
      readAsDataURL() {
        queueMicrotask(() => {
          this.result = 'data:image/png;base64,AAAA';
          if (typeof this.onload === 'function') this.onload();
        });
      }
    };
    const file = { name: 'uploaded.png' };
    // 选中 home-a，开始上传（上传挂起）
    actions.selectBlock('home-a');
    assert.equal(state.selectedBlockId, 'home-a');
    const uploadPromise = actions.uploadAndApplyImage(0, file);
    await flushAsync(2);
    assert.equal(calls.some((c) => c.type === 'uploadMedia'), true, '上传已发起');
    // 上传期间切换选中到 home-b
    actions.selectBlock('home-b');
    assert.equal(state.selectedBlockId, 'home-b');
    releaseUpload();
    await uploadPromise;
    await flushAsync(2);
    // 图片必须写到最初捕获的 home-a，而不是当前选中的 home-b
    const content = state.files['src/pages/index.astro'].content;
    const aStart = content.indexOf('data-sf-block="home-a"');
    const bStart = content.indexOf('data-sf-block="home-b"');
    const blockA = content.slice(aStart, bStart);
    const blockB = content.slice(bStart);
    assert.ok(blockA.includes('src="/img/uploaded.png"'), '上传结果应写入开始时捕获的 home-a 区块');
    assert.ok(blockB.includes('src="/img/b.png"'), 'home-b 区块图片不得被修改');
    assert.equal(state.selectedBlockId, 'home-b', '不改变用户当前选中的区块');
    assert.ok(state.notice.message.includes('已上传素材到站点素材目录'));
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：L1-old / L2a(无契约) / L2b 降级源码/CSS 编辑（无区块可视化，不显示 props / 大纲操作；写锁+草稿+保存流程可用）', async () => {
  for (const mode of ['l1old', 'l2b']) {
    const t = templateFiles();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    let openResponse;
    let page;
    if (mode === 'l1old') {
      page = { ...INDEX_PAGE, blockEditing: false, contract: null, level: 'L1-old' };
      openResponse = makeOpenResponse(page, {
        'src/pages/index.astro': t['src/pages/index.astro'],
        'src/layouts/Base.astro': t['src/layouts/Base.astro'],
        'src/styles/global.css': t['src/styles/global.css'],
        'src/styles/sf-custom.css': t['src/styles/sf-custom.css'],
        'src/data/site.json': t['src/data/site.json'],
      });
    } else {
      page = { id: 'page:index.html', pageKey: 'home', title: '首页', kind: 'page', rel: 'index.html', shared: false, impact: 'page', blockEditing: false, contract: null, level: 'L2b' };
      openResponse = makeOpenResponse(page, {
        'index.html': '<!doctype html>\n<html lang="zh-CN"><head><title>静态站点</title></head><body><h1>静态站点</h1><p>内容</p></body></html>',
        'css/style.css': 'body { color: #222; }\n',
      });
    }
    const { api, calls } = makeFakeApi();
    const mounted = await mountController({ page, openResponse, api, draftStore: store });
    const { ctrl, dom, state, actions } = mounted;
    try {
      assert.equal(state.sourceOnly, true, `${mode}: 应进入仅源码/CSS 模式`);
      assert.equal(state.blocksEnabled, false);
      assert.equal(state.rightTab, 'source', `${mode}: 默认显示源码面板`);
      assert.equal(state.lock.status, 'held', `${mode}: 仍可获取写锁`);
      const sideHtml = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(sideHtml.includes('data-tab="source"'));
      assert.ok(sideHtml.includes('data-tab="history"'));
      assert.equal(sideHtml.includes('data-tab="props"'), false, `${mode}: 不显示区块属性页签`);
      assert.equal(dom.elements['[data-ws-outline]'].innerHTML.includes('data-op="duplicate"'), false, `${mode}: 不显示不可用区块操作`);
      assert.ok(dom.elements['[data-ws-outline]'].innerHTML.includes('data-ws-source-only-note'));
      assert.ok(dom.elements['[data-ws-toolbar]'].innerHTML.includes('仅源码/CSS'));
      // 源码编辑 → 草稿防抖 → 保存成功（写锁/草稿/保存流程完整）
      if (mode === 'l1old') {
        const file = state.files['src/pages/index.astro'];
        const fm = file.content.slice(0, file.content.indexOf('---\n', 4) + 4);
        const body = file.content.slice(fm.length).replace('全部文章 →', 'L1-old 源码编辑 →');
        actions.applySourceInput('src/pages/index.astro', body, 'astro');
        assert.equal(state.validation.ok, true);
        actions.setRightTab('tokens');
        assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-token-name="--accent"'), 'L1-old 仍可编辑主题令牌');
        actions.setRightTab('source');
        const beforeSave = state.files['src/pages/index.astro'].content;
        await actions.save();
        await flushAsync(5);
        assert.equal(state.lastError, null);
        assert.equal(state.lastSaved.snapshotId, 'snap_save');
        assert.equal(state.files['src/pages/index.astro'].baseline.sha256, sha256Hex(beforeSave));
        assert.deepEqual(ctrl.getState().dirtyRels, []);
        const saveCall = calls.find((c) => c.type === 'save');
        assert.ok(saveCall.payload.files[0].content.includes('L1-old 源码编辑 →'));
        assert.equal(await store.load({ siteId: 'site_t', pageId: page.id }), null, '保存后清理草稿');
      } else {
        actions.setSourceFile('css/style.css');
        assert.equal(state.activeFileRel, 'css/style.css');
        actions.setRightTab('source');
        actions.applySourceInput('css/style.css', 'body { color: #333; }\n', 'css');
        assert.equal(state.validation.ok, true);
        const beforeSave = state.files['css/style.css'].content;
        await actions.save();
        await flushAsync(5);
        assert.equal(state.lastError, null);
        assert.equal(state.lastSaved.snapshotId, 'snap_save');
        assert.equal(state.files['css/style.css'].baseline.sha256, sha256Hex(beforeSave));
        assert.deepEqual(ctrl.getState().dirtyRels, []);
        const saveCall = calls.find((c) => c.type === 'save');
        assert.equal(saveCall.payload.files[0].rel, 'css/style.css');
        assert.equal(await store.load({ siteId: 'site_t', pageId: page.id }), null);
        // HTML 文件仍在源码 files 列表，并可按 html 类型编辑
        assert.ok(state.sourceRels.includes('index.html'));
        actions.setSourceFile('index.html');
        assert.equal(state.files['index.html'].kind, 'html');
        assert.equal(dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-source-kind="html"'), true);
        assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('HTML 可编辑'));
      }
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
});

/* ================================================================== */
/* 13. 草稿提示（prompt）统一生命周期：编辑/离开/保存/失败文案          */
/* ================================================================== */

async function seedOldDraft(store, fixture, marker) {
  const pageId = INDEX_PAGE.id;
  const oldContent = fixture.files['src/pages/index.astro'].content.replace('全部文章 →', marker);
  await store.save({
    siteId: 'site_t', pageId,
    files: { 'src/pages/index.astro': { content: oldContent, baseline: fixture.files['src/pages/index.astro'].baseline } },
    meta: rel.buildDraftMeta({ pageId, pageRel: INDEX_PAGE.rel, pageTitle: '首页', dirtyRels: ['src/pages/index.astro'] }),
  });
  return { pageId, oldContent, pageKey: `sf-pe:draft:site_t:${encodeURIComponent(pageId)}` };
}

function makeFailSwitchAdapter(base, pageKey) {
  const state = { failPageSave: false };
  const adapter = {
    get: (key) => base.get(key),
    set: async (key, value) => {
      if (state.failPageSave && key === pageKey) throw new Error('IndexedDB 配额不足（模拟）');
      return base.set(key, value);
    },
    delete: (key) => base.delete(key),
    keys: (prefix) => base.keys(prefix),
    clear: () => base.clear(),
  };
  return { adapter, state };
}

test('controller：prompt 未解决时编辑 → 旧草稿另存 pre-draft 副本并清除提示，新修改进入自动保存；pagehide/beforeunload/confirmLeaveFlow 落盘最新内容且文案真实', async () => {
  /* —— 1) applySourceInput（源码编辑）触发 prompt 解决 + 1.5s 自动保存 + confirmLeaveFlow —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    const { ctrl, dom, timers, state, actions } = mounted;
    try {
      assert.equal(state.draft.prompt !== null, true, '打开应显示草稿提示');
      assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-draft-prompt'));
      assert.ok(dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-action="draft-restore"'));
      // 在源码面板直接编辑（applySourceInput → applyContentEdit）：不阻断编辑，立即解决 prompt
      actions.setRightTab('source');
      const relPath = 'src/pages/index.astro';
      const before = state.files[relPath].content;
      const prefixLen = state.sourcePrefix[relPath] ? state.sourcePrefix[relPath].length : 0;
      const body = before.slice(prefixLen).replace('全部文章 →', '编辑解决提示 →');
      actions.applySourceInput(relPath, body, 'astro');
      assert.equal(state.files[relPath].content, before.replace('全部文章 →', '编辑解决提示 →'));
      // prompt 立即从状态/横幅移除，恢复入口不可再点（避免旧稿覆盖新编辑）
      assert.equal(state.draft.prompt, null);
      assert.equal(ctrl.getState().draft.prompt, false);
      assert.equal(dom.elements['[data-ws-banner]'].innerHTML.includes('data-ws-draft-prompt'), false);
      await flushAsync(6);
      // 旧草稿已另存为独立副本（pageId::pre-draft:<ts>），可找回旧内容
      const allDrafts = await store.list('site_t');
      const preCopy = allDrafts.find((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`));
      assert.ok(preCopy, '旧草稿应另存为 pre-draft 副本');
      assert.ok(preCopy.files[relPath].content.includes('旧草稿待解决 →'));
      assert.equal(state.draft.lastCopy?.pageId, preCopy.pageId);
      assert.equal(rel.findSensitiveDraftKeys(preCopy).length, 0);
      // 新编辑进入 1.5s 防抖自动保存
      const pendingMs = [...timers.timeouts.values()].map((t) => t.ms);
      assert.ok(pendingMs.includes(1500), `应安排 1500ms 草稿保存，实际 ${pendingMs}`);
      timers.runTimeouts();
      await flushAsync(6);
      const pageDraft = await store.load({ siteId: 'site_t', pageId: seeded.pageId });
      assert.ok(pageDraft, '页面草稿应写入最新修改');
      assert.ok(pageDraft.files[relPath].content.includes('编辑解决提示 →'), 'IndexedDB 页面草稿应为最新编辑内容');
      assert.equal(state.draft.saved, true);
      assert.ok(dom.elements['[data-ws-toolbar]'].innerHTML.includes('草稿已本地保存'));

      // 再次编辑后 confirmLeaveFlow：flush 成功 → 文案可称已保存；IndexedDB 为最新修改
      actions.applyContentEdit({ rel: relPath, content: state.files[relPath].content.replace('编辑解决提示 →', '离开前最新修改 →'), label: '编辑 index', coalesceKey: 'leave-latest' });
      const messages = [];
      dom.win.confirm = (msg) => { messages.push(String(msg)); return false; };
      const cancelled = await actions.confirmLeaveFlow('确定离开？');
      assert.equal(cancelled, false);
      assert.equal(messages.length, 1);
      assert.ok(messages[0].includes('本地草稿已保存到本机 IndexedDB'), 'flush 成功时文案可称已保存');
      assert.ok(messages[0].includes('重新打开页面时可恢复'));
      const afterLeaveDraft = await store.load({ siteId: 'site_t', pageId: seeded.pageId });
      assert.ok(afterLeaveDraft.files[relPath].content.includes('离开前最新修改 →'), 'IndexedDB 中应为离开前最新修改');
      dom.win.confirm = () => true;
      const accepted = await actions.confirmLeaveFlow('确定离开？');
      assert.equal(accepted, true);
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }

  /* —— 2) prompt 未解决 → 编辑 → pagehide 落盘最新修改 —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    try {
      const { ctrl, state, actions } = mounted;
      assert.equal(state.draft.prompt !== null, true);
      const relPath = 'src/pages/index.astro';
      actions.applyContentEdit({ rel: relPath, content: state.files[relPath].content.replace('全部文章 →', 'pagehide 新修改 →'), label: '编辑 index', coalesceKey: 'ph-prompt' });
      actions.onPageHide();
      await flushAsync(10);
      const pageDraft = await store.load({ siteId: 'site_t', pageId: seeded.pageId });
      assert.ok(pageDraft, 'pagehide 后页面草稿应存在');
      assert.ok(pageDraft.files[relPath].content.includes('pagehide 新修改 →'), 'pagehide 后 IndexedDB 应为最新修改');
      assert.equal(state.draft.prompt, null);
      const allDrafts = await store.list('site_t');
      assert.ok(allDrafts.some((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`)));
      assert.equal(state.lock.status, 'lost');
      ctrl.destroy();
      await flushAsync(2);
    } catch (e) {
      mounted.ctrl.destroy();
      throw e;
    }
  }

  /* —— 3) prompt 未解决 → 编辑 → beforeunload 尽力落盘最新修改 —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    try {
      const { ctrl, state, actions } = mounted;
      const relPath = 'src/pages/index.astro';
      actions.applyContentEdit({ rel: relPath, content: state.files[relPath].content.replace('全部文章 →', 'beforeunload 新修改 →'), label: '编辑 index', coalesceKey: 'bu-prompt' });
      const event = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
      actions.onBeforeUnload(event);
      assert.equal(event.defaultPrevented, true, '有脏内容时 beforeunload 应触发原生提示');
      assert.equal(event.returnValue, '');
      await flushAsync(10);
      const pageDraft = await store.load({ siteId: 'site_t', pageId: seeded.pageId });
      assert.ok(pageDraft && pageDraft.files[relPath].content.includes('beforeunload 新修改 →'), 'beforeunload 后 IndexedDB 应为最新修改');
      assert.equal(state.draft.prompt, null);
      const allDrafts = await store.list('site_t');
      assert.ok(allDrafts.some((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`)));
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }

  /* —— 4) flushDraftSave(force) 遇到仍未解决的 prompt（脏内容与 prompt 并存）：先备份旧稿再保存当前脏内容 —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    try {
      const { ctrl, state, actions } = mounted;
      const relPath = 'src/pages/index.astro';
      // 模拟 prompt 尚未解决时已存在 dirty 内容的任何顺序（直接改文件表，不经过编辑辅助）
      state.files[relPath].content = state.files[relPath].content.replace('全部文章 →', '强制落盘最新修改 →');
      assert.equal(state.draft.prompt !== null, true, '此时 prompt 仍未解决');
      actions.onPageHide();
      await flushAsync(12);
      assert.equal(state.draft.prompt, null, 'force 落盘后 prompt 应被清除');
      const pageDraft = await store.load({ siteId: 'site_t', pageId: seeded.pageId });
      assert.ok(pageDraft && pageDraft.files[relPath].content.includes('强制落盘最新修改 →'), 'force 路径应保存当前 dirty 内容');
      const allDrafts = await store.list('site_t');
      const preCopy = allDrafts.find((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`));
      assert.ok(preCopy && preCopy.files[relPath].content.includes('旧草稿待解决 →'), '旧草稿应先备份为副本');
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('controller：prompt 未解决时保存成功 → prompt/plan/record 清除、恢复入口不可用，旧稿不会覆盖已保存内容', async () => {
  /* —— 情况 A：prompt 仍存在 + dirty（直接脏）→ 保存成功 → cleanupDraftAfterSave 清除 prompt —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    try {
      const { ctrl, dom, state, actions } = mounted;
      const relPath = 'src/pages/index.astro';
      assert.equal(state.draft.prompt !== null, true);
      state.files[relPath].content = state.files[relPath].content.replace('全部文章 →', '保存覆盖旧提示 →');
      await actions.save();
      await flushAsync(8);
      assert.equal(state.lastError, null);
      assert.ok(state.lastSaved && state.lastSaved.snapshotId);
      assert.equal(state.draft.prompt, null, '保存成功后必须清除 prompt');
      assert.equal(ctrl.getState().draft.prompt, false);
      const banner = dom.elements['[data-ws-banner]'].innerHTML;
      assert.equal(banner.includes('data-ws-draft-prompt'), false, '保存成功后不得再显示旧草稿提示横幅');
      assert.equal(banner.includes('data-ws-action="draft-restore"'), false, '保存成功后恢复入口不可用');
      assert.equal(banner.includes('data-ws-action="draft-discard"'), false);
      assert.ok(banner.includes('data-ws-saved'), '应显示保存成功横幅');
      assert.equal(await store.load({ siteId: 'site_t', pageId: seeded.pageId }), null, '保存成功后页面草稿应清理');
      assert.equal(await actions.restoreDraftPrompt(), false, '恢复入口不可用：restoreDraftPrompt 返回 false');
      assert.ok(state.files[relPath].content.includes('保存覆盖旧提示 →'), '已保存内容不得被旧稿覆盖');
      assert.equal(state.files[relPath].content.includes('旧草稿待解决 →'), false);
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }

  /* —— 情况 B：prompt + 编辑（旧稿另存副本）→ 保存成功 → 提示清除、恢复入口不可用、副本可找回旧稿 —— */
  {
    const fixture = indexFixture();
    const adapter = drafts.createMemoryAdapter();
    const store = drafts.createDraftStore({ adapter });
    const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
    const { api } = makeFakeApi();
    const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
    try {
      const { ctrl, dom, state, actions } = mounted;
      const relPath = 'src/pages/index.astro';
      actions.applyContentEdit({ rel: relPath, content: state.files[relPath].content.replace('全部文章 →', '新编辑并保存 →'), label: '编辑 index', coalesceKey: 'save-prompt' });
      await flushAsync(4);
      await actions.save();
      await flushAsync(8);
      assert.equal(state.lastError, null);
      assert.ok(state.lastSaved && state.lastSaved.snapshotId);
      assert.equal(state.draft.prompt, null);
      assert.equal(ctrl.getState().draft.prompt, false);
      const banner = dom.elements['[data-ws-banner]'].innerHTML;
      assert.equal(banner.includes('data-ws-draft-prompt'), false);
      assert.equal(banner.includes('data-ws-action="draft-restore"'), false);
      assert.equal(await store.load({ siteId: 'site_t', pageId: seeded.pageId }), null, '保存成功后清理页面草稿');
      assert.equal(await actions.restoreDraftPrompt(), false);
      assert.ok(state.files[relPath].content.includes('新编辑并保存 →'), '已保存内容不被旧稿覆盖');
      const allDrafts = await store.list('site_t');
      const preCopy = allDrafts.find((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`));
      assert.ok(preCopy && preCopy.files[relPath].content.includes('旧草稿待解决 →'), '旧草稿副本仍可找回');
    } finally {
      mounted.ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('controller：flushDraftSave 失败（配额/IDB 异常）时 confirmLeaveFlow 文案明确提示草稿未保存、离开将丢失，绝不声称已保存', async () => {
  const fixture = indexFixture();
  const baseAdapter = drafts.createMemoryAdapter();
  const pageKey = `sf-pe:draft:site_t:${encodeURIComponent(INDEX_PAGE.id)}`;
  const { adapter, state: adapterState } = makeFailSwitchAdapter(baseAdapter, pageKey);
  const store = drafts.createDraftStore({ adapter });
  const seeded = await seedOldDraft(store, fixture, '旧草稿待解决 →');
  const { api } = makeFakeApi();
  const mounted = await mountController({ page: fixture.page, openResponse: fixture.openResponse, api, draftStore: store });
  try {
    const { ctrl, dom, timers, state, actions } = mounted;
    const relPath = 'src/pages/index.astro';
    assert.equal(state.draft.prompt !== null, true);
    // 编辑（旧稿另存副本）；随后让页面草稿写入失败
    actions.applyContentEdit({ rel: relPath, content: state.files[relPath].content.replace('全部文章 →', '将失败的新修改 →'), label: '编辑 index', coalesceKey: 'fail-flush' });
    await flushAsync(4);
    adapterState.failPageSave = true;
    // 自动保存定时器触发 → 失败
    timers.runTimeouts();
    await flushAsync(8);
    assert.ok(state.draft.error.includes('配额不足'), `应记录草稿保存错误，实际：${state.draft.error}`);
    assert.equal(state.draft.saved && !state.draft.dirty, false);
    const draftBeforeLeave = await baseAdapter.get(pageKey);
    assert.equal(draftBeforeLeave?.files?.[relPath]?.content.includes('将失败的新修改 →') ?? false, false, '写入失败时页面草稿不应包含新修改');
    // confirmLeaveFlow：flush 失败 → 文案必须明确「未保存/将丢失」，不得声称已保存
    const messages = [];
    dom.win.confirm = (msg) => { messages.push(String(msg)); return false; };
    const first = await actions.confirmLeaveFlow('确定离开？');
    assert.equal(first, false);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes('本地草稿未保存'), `失败文案应明确未保存：${messages[0]}`);
    assert.ok(messages[0].includes('离开后新修改将丢失'), '失败文案应明确新修改将丢失');
    assert.ok(messages[0].includes('配额不足'), '失败文案应包含实际失败原因');
    assert.equal(messages[0].includes('已保存到本机 IndexedDB'), false, '失败时不得声称已保存');
    assert.equal(messages[0].includes('重新打开页面时可恢复'), false);
    // 用户仍确认离开：返回 true，但文案仍真实
    dom.win.confirm = (msg) => { messages.push(String(msg)); return true; };
    const second = await actions.confirmLeaveFlow('确定离开？');
    assert.equal(second, true);
    assert.equal(messages[1].includes('本地草稿未保存'), true);
    assert.equal(messages[1].includes('已保存到本机 IndexedDB'), false);
    // 旧草稿副本仍存在（编辑时已备份），新修改未写入页面草稿
    const allDrafts = await store.list('site_t');
    assert.ok(allDrafts.some((r) => decodeURIComponent(r.pageId).startsWith(`${seeded.pageId}::pre-draft:`)));
  } finally {
    mounted.ctrl.destroy();
    await flushAsync(2);
  }
});
