import test from 'node:test';
import assert from 'node:assert/strict';

import * as pv from '../public/js/page-editor/preview-ui.js';
import * as ws from '../public/js/page-editor/workspace.js';
import * as apiMod from '../public/js/page-editor/api.js';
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
    if (value && typeof value === 'object') return makeFileEntry(relPath, value.content ?? '', value);
    return makeFileEntry(relPath, value);
  });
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
    countInterval() { return [...timeouts.values()].filter((t) => t.interval).length; },
  };
}

/* ================================================================== */
/* 1. 预览请求 payload / 幂等键 / 禁用原因                              */
/* ================================================================== */

test('preview-ui：buildPreviewPayload 仅提交脏文件（含新增文件，元素只含 rel/content）；无脏提交空数组；校验 pageId/requestId/lockId', () => {
  const files = {
    'src/pages/index.astro': { content: 'INDEX', readOnly: false },
    'src/styles/global.css': { content: 'CSS', readOnly: false },
    'src/pages/new.astro': { content: 'NEW-FILE-CONTENT', readOnly: false, baseline: null, exists: false },
    'src/pages/plain.astro': { content: 'PLAIN', readOnly: false },
    'src/pages/readonly.astro': { content: 'RO', readOnly: true },
    'src/styles/a.css': { content: 'A', readOnly: false },
  };
  const dirtyRels = ['src/pages/index.astro', 'src/styles/global.css', 'src/pages/new.astro', 'src/styles/a.css', 'src/pages/readonly.astro', 'missing.astro', 'src/pages/index.astro'];
  const payload = pv.buildPreviewPayload({ pageId: 'page:src/pages/index.astro', lockId: 'lock_1', files, dirtyRels, requestId: 'pe-preview-1' });
  assert.deepEqual(Object.keys(payload).sort(), ['files', 'lockId', 'pageId', 'requestId']);
  assert.equal(payload.requestId, 'pe-preview-1');
  assert.equal(payload.pageId, 'page:src/pages/index.astro');
  assert.equal(payload.lockId, 'lock_1');
  assert.deepEqual(payload.files.map((f) => f.rel), ['src/pages/index.astro', 'src/pages/new.astro', 'src/styles/a.css', 'src/styles/global.css'], '仅脏且非只读/存在，去重并按 rel 稳定排序');
  for (const file of payload.files) assert.deepEqual(Object.keys(file).sort(), ['content', 'rel'], 'files 元素只允许 rel/content（与后端契约一致）');
  assert.equal(payload.files.find((f) => f.rel === 'src/pages/new.astro').content, 'NEW-FILE-CONTENT');
  assert.equal(payload.files.some((f) => f.rel === 'src/pages/plain.astro'), false, '非脏文件不提交');
  assert.equal(payload.files.some((f) => f.rel === 'src/pages/readonly.astro'), false, '只读文件不提交');
  assert.equal(/baseline|sha256|bom/.test(JSON.stringify(payload)), false);

  // 无脏文件：提交空文件集（预览已保存状态）
  const empty = pv.buildPreviewPayload({ pageId: 'page:src/pages/index.astro', lockId: 'lock_1', files, dirtyRels: [], requestId: 'pe-preview-2' });
  assert.deepEqual(empty.files, []);
  assert.equal(empty.pageId, 'page:src/pages/index.astro');

  // 参数校验
  assert.throws(() => pv.buildPreviewPayload({ pageId: '', lockId: 'l', files, dirtyRels: [], requestId: 'r' }), (e) => e.code === 'INVALID_PAGE_ID');
  assert.throws(() => pv.buildPreviewPayload({ pageId: 'p', lockId: 'l', files, dirtyRels: [], requestId: 'bad id with space' }), (e) => e.code === 'INVALID_REQUEST_ID');
  assert.throws(() => pv.buildPreviewPayload({ pageId: 'p', lockId: '', files, dirtyRels: [], requestId: 'r' }), (e) => e.code === 'LOCK_LOST');

  // 幂等键：内容/锁变化才变；pickPreviewRequestId 仅 reusable 时复用
  const base = { pageId: 'page:x', lockId: 'lock_1', files: [{ rel: 'a.astro', content: 'A' }] };
  const key = pv.previewAttemptKey(base);
  assert.equal(pv.previewAttemptKey({ ...base, files: [{ rel: 'a.astro', content: 'A' }] }), key);
  assert.notEqual(pv.previewAttemptKey({ ...base, files: [{ rel: 'a.astro', content: 'A2' }] }), key);
  assert.notEqual(pv.previewAttemptKey({ ...base, lockId: 'lock_2' }), key);
  assert.notEqual(pv.previewAttemptKey({ ...base, pageId: 'page:y' }), key);
  let generated = 0;
  const generate = () => `pe-req-${++generated}`;
  const first = pv.pickPreviewRequestId({ previous: null, payload: base, generate });
  assert.equal(first.reused, false);
  assert.equal(first.requestId, 'pe-req-1');
  // 响应丢失后（reusable=true）同内容重试复用
  const reused = pv.pickPreviewRequestId({ previous: { key, requestId: first.requestId, reusable: true }, payload: base, generate });
  assert.equal(reused.reused, true);
  assert.equal(reused.requestId, 'pe-req-1');
  assert.equal(generated, 1);
  // reusable=false（已提交任务/失败/取消/成功）→ 新 requestId
  const fresh = pv.pickPreviewRequestId({ previous: { key, requestId: first.requestId, reusable: false }, payload: base, generate });
  assert.equal(fresh.reused, false);
  assert.equal(fresh.requestId, 'pe-req-2');
  // 内容变化 → 新 requestId
  const changed = pv.pickPreviewRequestId({ previous: { key: first.key, requestId: first.requestId, reusable: true }, payload: { ...base, files: [{ rel: 'a.astro', content: 'changed' }] }, generate });
  assert.equal(changed.reused, false);
  assert.equal(changed.requestId, 'pe-req-3');
});

test('preview-ui：previewBlockReason 仅在持有写锁且站点空闲且无进行中预览时可用（禁用原因可读）', () => {
  assert.equal(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'idle' }), '');
  assert.equal(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'success' }), '', '成功后仍可重新构建');
  assert.equal(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'error' }), '', '失败/取消后可重试');
  assert.equal(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'canceled' }), '');
  const running = pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'running' });
  assert.ok(running.includes('预览构建进行中'), '进行中单飞');
  assert.ok(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: false, status: 'submitting' }).includes('预览构建进行中'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'held', lockId: 'lock_1' }, taskBusy: true, status: 'idle' }).includes('站点有任务正在进行'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'readonly' }, taskBusy: false, status: 'idle' }).includes('只读'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'lost' }, taskBusy: false, status: 'idle' }).includes('写锁已丢失'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'error' }, taskBusy: false, status: 'idle' }).includes('写锁获取失败'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'acquiring' }, taskBusy: false, status: 'idle' }).includes('正在获取写锁'));
  assert.ok(pv.previewBlockReason({ lock: { status: 'idle' }, taskBusy: false, status: 'idle' }).includes('未持有写锁'));
});

/* ================================================================== */
/* 2. 错误提示                                                         */
/* ================================================================== */

test('preview-ui：describePreviewError 覆盖 SITE_BUSY/LOCK_LOST/DEPS_UNAVAILABLE/BUILD_FAILED/LEVEL_READ_ONLY 等错误，中文可读且保留本地编辑', () => {
  const cases = [
    ['SITE_BUSY', 409], ['LOCK_LOST', 409], ['DEPS_UNAVAILABLE', 409], ['BUILD_FAILED', 0], ['LEVEL_READ_ONLY', 403],
    ['ARTIFACT_INVALID', 422], ['ARTIFACT_OUTSIDE_WORKSPACE', 403], ['PREVIEW_TOO_LARGE', 413], ['WORKSPACE_LIMIT', 413],
    ['PATH_FORBIDDEN', 403], ['DRAFT_TOO_LARGE', 413], ['DRAFT_TOTAL_TOO_LARGE', 413], ['TOO_MANY_DRAFTS', 400],
    ['CANCELED', 0], ['POLL_FAILED', 0], ['NETWORK', 0], ['PREVIEW_JOB_NOT_FOUND', 404], ['SESSION_INVALID', 401],
    ['INVALID_REQUEST_ID', 400], ['PREVIEW_FAILED', 0], ['INSTALL_FAILED', 500],
  ];
  for (const [code, status] of cases) {
    const info = pv.describePreviewError({ code, status, message: '服务端原始说明' });
    assert.equal(info.code, code);
    assert.ok(info.title && info.title.length > 2, `${code} 需要标题`);
    assert.ok(info.message && info.message.length > 4, `${code} 需要中文说明`);
    assert.ok(info.hint && info.hint.length > 2, `${code} 需要提示`);
    assert.equal(info.keepLocal, true, `${code} 必须保留本地编辑/草稿`);
    assert.equal(typeof info.retryable, 'boolean');
    assert.ok(info.message.includes('服务端原始说明'), `${code} 应保留服务端说明`);
  }
  const busy = pv.describePreviewError({ code: 'SITE_BUSY', status: 409, message: '该站点已有构建正在运行' });
  assert.ok(busy.title.includes('SITE_BUSY'));
  assert.ok(busy.message.includes('该站点已有构建正在运行'));
  assert.equal(busy.retryable, true);
  const lockLost = pv.describePreviewError({ code: 'LOCK_LOST', status: 409, message: '编辑锁已被接管或失效' });
  assert.ok(lockLost.title.includes('LOCK_LOST'));
  assert.ok(lockLost.hint.includes('重新获取或接管写锁'));
  assert.equal(lockLost.retryable, false);
  const deps = pv.describePreviewError({ code: 'DEPS_UNAVAILABLE', message: '缺少依赖' });
  assert.ok(deps.title.includes('DEPS_UNAVAILABLE'));
  assert.ok(deps.message.includes('缺少依赖'));
  assert.equal(deps.retryable, true);
  const buildFailed = pv.describePreviewError({ code: 'BUILD_FAILED', message: 'exit code 1' });
  assert.ok(buildFailed.title.includes('BUILD_FAILED'));
  assert.ok(buildFailed.hint.includes('日志'));
  const ro = pv.describePreviewError({ code: 'LEVEL_READ_ONLY' });
  assert.ok(ro.title.includes('LEVEL_READ_ONLY'));
  assert.equal(ro.retryable, false);
  // 状态回退（无 code）
  assert.ok(pv.describePreviewError({ status: 401 }).title.includes('401'));
  assert.ok(pv.describePreviewError({ status: 403 }).title.includes('403'));
  assert.ok(pv.describePreviewError({ status: 404 }).title.includes('404'));
  assert.ok(pv.describePreviewError({ status: 409 }).title.includes('409'));
  assert.ok(pv.describePreviewError({ status: 413 }).title.includes('413'));
  assert.ok(pv.describePreviewError({ status: 400 }).title.includes('400'));
  const unknown = pv.describePreviewError({ message: 'boom' });
  assert.equal(unknown.code, 'PREVIEW_FAILED');
  assert.ok(unknown.message.includes('boom'));
  assert.equal(pv.describePreviewError(null).keepLocal, true);
});

/* ================================================================== */
/* 3. 阶段 / 进度 / 日志 / 结果 / 列表 / 打开方式                       */
/* ================================================================== */

test('preview-ui：derivePreviewProgress / summarizePreviewLogs / 结果模型（阶段、进度、状态、耗时、基于提交时草稿）', () => {
  const stepLogs = [
    { seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' },
    { seq: 2, level: 'info', text: '[预览] 工作区同步完成：源文件 10 个，叠加草稿 2 个' },
    { seq: 3, level: 'step', text: '[预览] 2/5 准备依赖' },
  ];
  const running = pv.derivePreviewProgress({ job: { status: 'running', startedAt: '2026-12-17T01:00:00.000Z' }, logs: stepLogs, now: Date.parse('2026-12-17T01:00:02.500Z') });
  assert.equal(running.statusKey, 'running');
  assert.equal(running.statusLabel, '构建中…');
  assert.equal(running.currentStage, 2);
  assert.equal(running.progress, 40);
  assert.deepEqual(running.stages.map((s) => s.status), ['done', 'active', 'pending', 'pending', 'pending']);
  assert.equal(running.stages.length, 5);
  assert.equal(running.durationMs, 2500);
  assert.equal(running.durationText, '2.5 秒');
  assert.equal(running.counts.total, 3);
  assert.equal(running.logSummary.lastLines[2].text, '[预览] 2/5 准备依赖');
  assert.equal(running.terminal, false);

  const successJob = {
    id: 'job_a', type: 'preview-build', status: 'success', startedAt: '2026-12-17T01:00:00.000Z', finishedAt: '2026-12-17T01:00:01.234Z',
    logs: [...stepLogs, { seq: 4, level: 'step', text: '[预览] 3/5 生成构建' }, { seq: 5, level: 'step', text: '[预览] 4/5 校验产物' }, { seq: 6, level: 'step', text: '[预览] 5/5 发布预览' }, { seq: 7, level: 'ok', text: '[预览] 发布完成：previewId=abc' }],
    result: { previewId: '0123456789abcdef', previewUrl: '/page-editor-preview/site_t/0123456789abcdef/index.html', pagePath: 'index.html', pageId: 'page:src/pages/index.astro', files: 3, size: 2048, duration: 1234, builtAt: '2026-12-17T01:00:01.234Z', createdAt: '2026-12-17T01:00:01.000Z' },
  };
  const done = pv.derivePreviewProgress({ job: successJob, logs: successJob.logs });
  assert.equal(done.statusKey, 'succeeded');
  assert.equal(done.statusLabel, '构建成功');
  assert.equal(done.currentStage, 5);
  assert.equal(done.progress, 100);
  assert.equal(done.terminal, true);
  assert.deepEqual(done.stages.map((s) => s.status), ['done', 'done', 'done', 'done', 'done']);
  assert.equal(done.durationMs, 1234);
  assert.equal(done.durationText, '1.2 秒');

  const failed = pv.derivePreviewProgress({
    job: { status: 'error', errorCode: 'BUILD_FAILED', error: '命令退出码 1', startedAt: '2026-12-17T01:00:00.000Z', finishedAt: '2026-12-17T01:00:00.500Z' },
    logs: [...stepLogs, { seq: 4, level: 'error', text: '[预览] 失败（BUILD_FAILED）：命令退出码 1' }],
  });
  assert.equal(failed.statusKey, 'failed');
  assert.equal(failed.statusLabel, '构建失败');
  assert.equal(failed.currentStage, 2);
  assert.equal(failed.stages[1].status, 'failed');
  assert.equal(failed.stages[0].status, 'done');
  assert.equal(failed.errorCode, 'BUILD_FAILED');
  assert.equal(failed.errorMessage, '命令退出码 1');
  assert.equal(failed.logSummary.errorLine, '[预览] 失败（BUILD_FAILED）：命令退出码 1');
  assert.equal(failed.terminal, true);
  assert.equal(failed.progress, 40);

  const canceled = pv.derivePreviewProgress({ job: { status: 'canceled', startedAt: '2026-12-17T01:00:00.000Z', finishedAt: '2026-12-17T01:00:00.300Z' }, logs: [stepLogs[0], stepLogs[2], { seq: 4, level: 'warn', text: '[预览] 已取消（CANCELED）' }] });
  assert.equal(canceled.statusKey, 'canceled');
  assert.equal(canceled.statusLabel, '已取消');
  assert.equal(canceled.stages[1].status, 'canceled');
  assert.equal(canceled.terminal, true);
  assert.equal(pv.normalizeJobStatus('running'), 'running');
  assert.equal(pv.normalizeJobStatus('success'), 'success');
  assert.equal(pv.normalizeJobStatus('error'), 'error');
  assert.equal(pv.normalizeJobStatus('canceled'), 'canceled');
  assert.equal(pv.normalizeJobStatus(''), 'idle');
  assert.equal(pv.formatDurationMs(500), '500 毫秒');
  assert.equal(pv.formatDurationMs(1500), '1.5 秒');
  assert.equal(pv.formatDurationMs(-1), '—');
  assert.equal(pv.formatPreviewBytes(2048), '2.0 KB');
  assert.equal(pv.formatPreviewBytes(300), '300 B');

  // 结果模型：基于提交预览时的草稿（脏文件列表/时间），previewUrl 必须受控
  const result = pv.buildPreviewResultModel({
    job: successJob, logs: successJob.logs, siteId: 'site_t',
    submittedAt: Date.parse('2026-12-17T01:00:00.000Z'), submittedDirty: ['src/pages/index.astro', 'src/styles/global.css'],
  });
  assert.equal(result.ok, true);
  assert.equal(result.previewId, '0123456789abcdef');
  assert.equal(result.previewUrl, '/page-editor-preview/site_t/0123456789abcdef/index.html');
  assert.equal(result.pagePath, 'index.html');
  assert.equal(result.basedOnDraft, true);
  assert.equal(result.note, '基于提交预览时的草稿');
  assert.deepEqual(result.submittedDirty, ['src/pages/index.astro', 'src/styles/global.css']);
  assert.equal(result.submittedFileCount, 2);
  assert.ok(result.submittedAtText.includes('2026-12-17'));
  assert.equal(result.sizeText, '2.0 KB');
  assert.equal(result.filesText, '3 个产物文件');
  // 缺失 previewUrl 时用 siteId/previewId/pagePath 构造
  const fallback = pv.buildPreviewResultModel({ job: { ...successJob, result: { previewId: '0123456789abcdef', pagePath: 'about/' } }, siteId: 'site_t' });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.previewUrl, '/page-editor-preview/site_t/0123456789abcdef/about/');
  // 非法 previewUrl → ok=false，不提供可打开地址
  const bad = pv.buildPreviewResultModel({ job: { ...successJob, result: { previewId: '0123456789abcdef', previewUrl: 'https://evil.test/x' } }, siteId: 'site_t' });
  assert.equal(bad.ok, false);
  assert.equal(bad.previewUrl, '');
  assert.ok(bad.error.includes('previewUrl'));

  // 预览列表模型
  const list = pv.buildPreviewListModel({
    previews: [
      { previewId: '0123456789abcdef', previewUrl: '/page-editor-preview/site_t/0123456789abcdef/index.html', pagePath: '', createdAt: '2026-12-17T01:00:00.000Z', builtAt: '2026-12-17T01:00:01.000Z', files: 2, size: 1024 },
      { previewId: 'aaaaaaaaaaaaaaaa', previewUrl: 'https://evil.test/preview', pagePath: 'x', createdAt: '2026-12-16T01:00:00.000Z', files: 1, size: 0 },
    ],
    retention: { maxPreviews: 2 },
  }, '0123456789abcdef');
  assert.equal(list.total, 2);
  assert.deepEqual(list.retention, { maxPreviews: 2 });
  assert.equal(list.items[0].isCurrent, true);
  assert.equal(list.items[0].canOpen, true);
  assert.ok(list.items[0].timeText.includes('2026-12-17'));
  assert.equal(list.items[1].canOpen, false);
  assert.equal(list.items[1].previewUrl, '');
  assert.equal(pv.buildPreviewListModel({}).total, 0);
});

test('preview-ui：预览 URL 白名单与打开方式（window.open(url,"_blank","noopener")、不泄漏 opener）、复制链接', async () => {
  const valid = '/page-editor-preview/site_t/0123456789abcdef/index.html';
  assert.equal(pv.isSafePreviewUrl(valid), true);
  assert.equal(pv.isSafePreviewUrl(valid, { siteId: 'site_t' }), true);
  assert.equal(pv.isSafePreviewUrl(valid, { siteId: 'other' }), false);
  assert.equal(pv.isSafePreviewUrl('/page-editor-preview/site_t/0123456789abcdef/'), true);
  for (const bad of [
    '', 'https://evil.test/page-editor-preview/site_t/x/index.html', '//evil.test/x', 'javascript:alert(1)',
    'data:text/html,<h1>x</h1>', '/other/site_t/x/index.html', '/page-editor-preview/../x', '/page-editor-preview/site_t/../../etc/passwd',
    '/page-editor-preview/site_t/x\\y', '/page-editor-preview/site_t/x/index.html?x=1', '/page-editor-preview/site_t/x/index.html#hash',
    '/page-editor-preview/site_t/x', '/page-editor-preview/site_t/%2e%2e/index.html', '/page-editor-preview/site_t/%ZZ/index.html',
  ]) {
    assert.equal(pv.isSafePreviewUrl(bad), false, `非法预览地址必须拒绝：${bad}`);
  }
  const call = pv.buildPreviewOpenCall(valid, { siteId: 'site_t' });
  assert.deepEqual(call, { ok: true, url: valid, target: '_blank', features: 'noopener' });
  assert.equal(pv.PREVIEW_OPEN_FEATURES, 'noopener');
  assert.equal(pv.buildPreviewOpenCall('https://evil.test/x').ok, false);

  // fake window.open 捕获参数
  const openCalls = [];
  let fakeOpened = { opener: {} };
  const fakeWin = { open(...args) { openCalls.push(args); return fakeOpened; } };
  const opened = pv.openPreviewWindow({ url: valid, siteId: 'site_t', win: fakeWin });
  assert.equal(opened.ok, true);
  assert.equal(openCalls.length, 1);
  assert.deepEqual(openCalls[0], [valid, '_blank', 'noopener']);
  assert.equal(fakeOpened.opener, null, '新窗口 opener 必须置空');
  // 弹窗被阻止（window.open 返回 null）不抛错
  fakeWin.open = (...args) => { openCalls.push(args); return null; };
  const blocked = pv.openPreviewWindow({ url: valid, siteId: 'site_t', win: fakeWin });
  assert.equal(blocked.ok, true);
  // 抛错
  const throwingWin = { open() { throw new Error('popup blocked'); } };
  const thrown = pv.openPreviewWindow({ url: valid, win: throwingWin });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.opened, false);
  // 非法 URL 绝不调用 window.open
  let called = 0;
  const spyWin = { open() { called += 1; return {}; } };
  const rejected = pv.openPreviewWindow({ url: 'https://evil.test/x', win: spyWin });
  assert.equal(rejected.ok, false);
  assert.equal(called, 0);
  // 无 window.open 环境
  assert.equal(pv.openPreviewWindow({ url: valid, win: {} }).ok, false);
  // 复制链接：Clipboard API 成功 / 失败回退 / 都不可用
  const copied = [];
  const okClip = await pv.copyPreviewText({ text: valid, navigator: { clipboard: { writeText: async (t) => { copied.push(t); } } } });
  assert.equal(okClip, true);
  assert.deepEqual(copied, [valid]);
  const badNav = { clipboard: { writeText: async () => { throw new Error('denied'); } } };
  assert.equal(await pv.copyPreviewText({ text: valid, navigator: badNav }), false);
  // fallback execCommand
  let execCommandValue = '';
  const fakeDoc = {
    body: { appendChild() {}, removeChild() {} },
    createElement() { return { value: '', style: {}, setAttribute() {}, select() { execCommandValue = this.value; } }; },
    execCommand(cmd) { return cmd === 'copy' && execCommandValue === valid; },
  };
  assert.equal(await pv.copyPreviewText({ text: valid, navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } }, doc: fakeDoc }), true);
  assert.equal(await pv.copyPreviewText({ text: '' }), false);
  assert.equal(await pv.copyPreviewText({ text: valid, navigator: {}, doc: null }), false);
});

/* ================================================================== */
/* 4. 任务轮询器（自封装 /api/jobs/:id?since=seq，不使用全局 watchJob） */
/* ================================================================== */

test('preview-ui：createPreviewJobPoller 增量轮询/阶段日志/终态停止/瞬时失败重试/超限 onError/stop 清理', async () => {
  const timers = makeTimers();
  const calls = [];
  const updates = [];
  const dones = [];
  const errors = [];
  const responses = [
    { status: 'running', seq: 2, total: 2, logs: [{ seq: 1, t: 't1', level: 'step', text: '[预览] 1/5 同步工作区' }, { seq: 2, t: 't2', level: 'step', text: '[预览] 2/5 准备依赖' }] },
    { status: 'running', seq: 4, total: 4, logs: [{ seq: 3, t: 't3', level: 'step', text: '[预览] 3/5 生成构建' }, { seq: 4, t: 't4', level: 'info', text: 'build out' }] },
    { status: 'success', seq: 5, total: 5, logs: [{ seq: 5, t: 't5', level: 'ok', text: '[预览] 发布完成' }], result: { previewId: '0123456789abcdef', previewUrl: '/page-editor-preview/site_t/0123456789abcdef/index.html', pagePath: '' } },
  ];
  let index = 0;
  const api = {
    async getJob(jobId, since) {
      calls.push({ jobId, since });
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return { ok: true, job: { id: jobId, type: 'preview-build', origin: 'page-editor', ...next } };
    },
  };
  const poller = pv.createPreviewJobPoller({
    api, jobId: 'job_1', intervalMs: 750, maxFailures: 2,
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
    onUpdate: (snap) => updates.push({ status: snap.job?.status, logs: snap.logs.length, seq: snap.seq, total: snap.total }),
    onDone: (snap) => dones.push({ status: snap.job?.status, logs: snap.logs.length, seq: snap.seq }),
    onError: (error, snap) => errors.push({ message: error?.message, failures: snap.pollFailures }),
  });
  poller.start();
  await flushAsync(6);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { jobId: 'job_1', since: 0 });
  assert.equal(updates[0].logs, 2);
  assert.equal(updates[0].seq, 2);
  assert.equal(poller.isPolling(), true);
  // 750ms 后第二次轮询：since=2，只拿新增日志并累加
  timers.run((t) => t.ms === 750);
  await flushAsync(6);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].since, 2);
  assert.equal(updates[1].logs, 4, '日志应增量累积而非重复');
  // 再次 750ms → success 终态：onDone 一次并停止后续轮询
  timers.run((t) => t.ms === 750);
  await flushAsync(6);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].since, 4);
  assert.equal(dones.length, 1);
  assert.equal(dones[0].status, 'success');
  assert.equal(dones[0].logs, 5);
  assert.equal(poller.isPolling(), false);
  assert.equal(timers.timeouts.size, 0, '终态后不应留下定时器');
  timers.run(() => true);
  await flushAsync(4);
  assert.equal(calls.length, 3, '终态后不再轮询');

  // 瞬时失败重试 → 超过 maxFailures 触发 onError 并停止
  let failCount = 0;
  const failTimers = makeTimers();
  const poleErr = pv.createPreviewJobPoller({
    api: { async getJob() { failCount += 1; throw new Error('暂时网络失败'); } },
    jobId: 'job_fail', maxFailures: 2,
    setTimeoutFn: failTimers.setTimeoutFn, clearTimeoutFn: failTimers.clearTimeoutFn,
    onError: (error, snap) => errors.push({ message: error?.message, failures: snap.pollFailures, seq: snap.seq }),
  });
  poleErr.start();
  await flushAsync(4);
  assert.equal(failCount, 1);
  // 第一次失败后保留轮询并安排重试（1500ms）
  assert.equal(poleErr.isPolling(), true);
  assert.equal(failTimers.timeouts.size, 1);
  failTimers.run(() => true);
  await flushAsync(4);
  assert.equal(failCount, 2);
  failTimers.run(() => true);
  await flushAsync(4);
  assert.equal(failCount, 3);
  assert.equal(poleErr.isPolling(), false);
  assert.equal(errors.length >= 1, true);
  assert.equal(errors[errors.length - 1].message, '暂时网络失败');
  assert.equal(errors[errors.length - 1].failures, 3);

  // stop()：清理定时器且不再轮询
  const stopTimers = makeTimers();
  let stopCalls = 0;
  const poleStop = pv.createPreviewJobPoller({
    api: { async getJob() { stopCalls += 1; return { ok: true, job: { id: 'j', status: 'running', logs: [], seq: 0 } }; } },
    jobId: 'job_stop', setTimeoutFn: stopTimers.setTimeoutFn, clearTimeoutFn: stopTimers.clearTimeoutFn,
  });
  poleStop.start();
  await flushAsync(4);
  assert.equal(stopCalls, 1);
  assert.equal(stopTimers.timeouts.size, 1);
  poleStop.stop();
  assert.equal(stopTimers.timeouts.size, 0);
  assert.equal(poleStop.isPolling(), false);
  stopTimers.run(() => true);
  await flushAsync(4);
  assert.equal(stopCalls, 1);
  // 轮询返回 canceled 也进入终态
  const cancelTimers = makeTimers();
  let cancelledDone = null;
  const poleCancel = pv.createPreviewJobPoller({
    api: { async getJob() { return { ok: true, job: { id: 'j2', status: 'canceled', logs: [{ seq: 1, level: 'warn', text: '[预览] 已取消' }], seq: 1 } }; } },
    jobId: 'job_cancel', setTimeoutFn: cancelTimers.setTimeoutFn, clearTimeoutFn: cancelTimers.clearTimeoutFn,
    onDone: (snap) => { cancelledDone = snap; },
  });
  poleCancel.start();
  await flushAsync(4);
  assert.equal(cancelledDone?.job?.status, 'canceled');
  assert.equal(poleCancel.isPolling(), false);
  assert.equal(cancelTimers.timeouts.size, 0);
});

/* ================================================================== */
/* 5. api.js 预览封装                                                  */
/* ================================================================== */

function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : '') },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('page-editor/api.js：previewBuild/cancelPreviewBuild/listPreviews/getJob 路径、请求头与 JSON、不触碰 build/deploy/templates/drafts', async () => {
  const calls = [];
  const api = apiMod.createPageEditorApi({
    token: 'tok-preview',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/preview-build') && url.endsWith('/cancel')) return jsonResponse({ ok: true, jobId: 'job_1', status: 'canceled', canceled: true });
      if (url.includes('/preview-build')) return jsonResponse({ ok: true, jobId: 'job_1', status: 'running', pagePath: 'index.html', reused: false });
      if (url.includes('/previews')) return jsonResponse({ ok: true, previews: [], retention: { maxPreviews: 2 } });
      if (url.startsWith('/api/jobs/')) return jsonResponse({ ok: true, job: { id: 'job_1', status: 'running', logs: [], seq: 2 } });
      return jsonResponse({ ok: true });
    },
  });
  const payload = { requestId: 'pe-prev-1', pageId: 'page:src/pages/index.astro', files: [{ rel: 'src/pages/index.astro', content: 'x' }], lockId: 'lock_1' };
  const submit = await api.previewBuild('site_1', payload);
  assert.equal(submit.jobId, 'job_1');
  assert.equal(calls[0].url, '/api/page-editor/sites/site_1/preview-build');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['x-siteforge-token'], 'tok-preview');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), payload);
  // 取消：带 lockId + JSON 头
  const canceled = await api.cancelPreviewBuild('site_1', 'job_1', { lockId: 'lock_1' });
  assert.equal(canceled.canceled, true);
  assert.equal(calls[1].url, '/api/page-editor/sites/site_1/preview-build/job_1/cancel');
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[1].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[1].init.body), { lockId: 'lock_1' });
  // 预览列表：GET 无 Content-Type
  await api.listPreviews('site_1');
  assert.equal(calls[2].url, '/api/page-editor/sites/site_1/previews');
  assert.equal(calls[2].init.method, 'GET');
  assert.equal(calls[2].init.headers['Content-Type'], undefined);
  // 轮询任务：/api/jobs/:id?since=seq，带令牌头、GET 无 Content-Type
  await api.getJob('job_1', 5);
  assert.equal(calls[3].url, '/api/jobs/job_1?since=5');
  assert.equal(calls[3].init.method, 'GET');
  assert.equal(calls[3].init.headers['x-siteforge-token'], 'tok-preview');
  assert.equal(calls[3].init.headers['Content-Type'], undefined);
  await api.getJob('job 2', 0);
  assert.equal(calls[4].url, '/api/jobs/job%202?since=0');
  for (const call of calls) {
    assert.equal(/\/api\/build|\/api\/deploy|\/templates|\/drafts(?!\.js)|\/api\/jobs\/[^?]+\/cancel/.test(call.url), false, `不应调用未授权/构建部署接口：${call.url}`);
    assert.equal(/^https?:/.test(call.url), false, '只允许相对路径');
  }
  const names = Object.keys(api);
  for (const forbidden of ['templates', 'drafts']) assert.equal(names.includes(forbidden), false);
  for (const allowed of ['previewBuild', 'cancelPreviewBuild', 'listPreviews', 'getJob']) assert.equal(names.includes(allowed), true);
});

/* ================================================================== */
/* 6. core.js 预览任务过滤                                             */
/* ================================================================== */

test('core.js：filterWorkbenchJobs / pickWorkbenchRunningJob / watchJob 过滤 preview-build 与 origin=page-editor 预览任务，正式任务恢复不回归', async () => {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const prevDocument = globalThis.document;
  let core = null;
  try {
    if (!hadDocument) {
      globalThis.document = { querySelector: () => null };
      core = await import('../public/js/core.js');
    } else {
      core = await import('../public/js/core.js');
    }
    assert.equal(typeof core.isPreviewJob, 'function');
    assert.equal(core.isPreviewJob({ type: 'preview-build', origin: 'page-editor' }), true);
    assert.equal(core.isPreviewJob({ type: 'build', origin: 'page-editor' }), true);
    assert.equal(core.isPreviewJob({ type: 'preview-build' }), true);
    assert.equal(core.isPreviewJob({ type: 'deploy', meta: { origin: 'page-editor' } }), true);
    assert.equal(core.isPreviewJob({ type: 'build', origin: 'workbench', meta: { siteId: 'site_a' } }), false);
    assert.equal(core.isPreviewJob({ type: 'deploy-actions', origin: '' }), false);
    assert.equal(core.isPreviewJob(null), false);

    const jobs = [
      { id: 'job_preview', type: 'preview-build', status: 'running', origin: 'page-editor', siteId: 'site_a', title: '预览构建 · 站点' },
      { id: 'job_build', type: 'build', status: 'running', origin: '', siteId: 'site_a', title: '正式构建' },
      { id: 'job_deploy', type: 'deploy-ssh', status: 'running', origin: '', siteId: 'site_b', title: '部署' },
      { id: 'job_done', type: 'build', status: 'success', siteId: 'site_a' },
    ];
    const filtered = core.filterWorkbenchJobs(jobs);
    assert.deepEqual(filtered.map((j) => j.id), ['job_build', 'job_deploy', 'job_done']);
    // 预览任务即使最新且同站点，也不会被工作台选为待恢复运行中任务
    assert.equal(core.pickWorkbenchRunningJob(jobs, 'site_a').id, 'job_build');
    assert.equal(core.pickWorkbenchRunningJob(jobs, 'site_c').id, 'job_build', '当前站点无正式任务时取最新正式运行任务（跳过预览）');
    assert.equal(core.pickWorkbenchRunningJob([jobs[0]], 'site_a'), null, '只有预览任务时不得恢复跟踪');
    assert.equal(core.pickWorkbenchRunningJob([jobs[0], jobs[2]], 'site_a').id, 'job_deploy');
    assert.equal(core.pickWorkbenchRunningJob([], 'site_a'), null);
    assert.deepEqual(core.filterWorkbenchJobs(null), []);

    // watchJob 传入预览任务：直接忽略，不设置 activeJob、不启动轮询
    core.stopJobWatch();
    core.state.activeJob = null;
    const watched = core.watchJob('job_preview', { label: '预览构建', job: jobs[0] });
    assert.equal(watched, null);
    assert.equal(core.state.activeJob, null, '预览任务不得占用工作台任务跟踪');
    assert.equal(core.state.jobLogs.length, 0);

    // 静态核对：recoverRunningJob 使用过滤后的选择器；watchJob 响应中也有 isPreviewJob 防御
    const fsMod = await import('node:fs');
    const src = fsMod.readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
    assert.ok(src.includes('pickWorkbenchRunningJob(state.jobs, state.site?.id)'), 'recoverRunningJob 必须经预览任务过滤');
    assert.ok(src.includes('filterWorkbenchJobs(data.jobs || [])'), 'loadBootstrap 应过滤预览任务');
    assert.ok(src.includes('if (isPreviewJob(initialJob)) return null;'));
    assert.ok(src.includes('if (isPreviewJob(job)) {'), '轮询响应也应防御预览任务');
  } finally {
    if (core && typeof core.stopJobWatch === 'function') core.stopJobWatch();
    if (hadDocument) globalThis.document = prevDocument;
    else delete globalThis.document;
  }
});

/* ================================================================== */
/* 7. 工作区控制器：预览入口 / 轮询 / 结果 / 取消 / 错误 / 单飞        */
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
  const clipboard = [];
  const win = {
    addEventListener() {}, removeEventListener() {},
    confirm() { return true; },
    location: { hash: '' },
    crypto: undefined, ResizeObserver: undefined,
    navigator: {
      onLine: true,
      clipboard: { writeText: async (text) => { clipboard.push(text); } },
    },
    open(...args) { openedWindows.push(args); return { opener: {} }; },
    document: doc,
  };
  return { root, doc, win, elements, rootEl, overlay, canvasDoc, created, textareaStub, gutterStub, openedWindows, clipboard };
}

function makePreviewApi(options = {}) {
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
      calls.push({ type: 'save', payload });
      return { ok: true, unchanged: false, snapshotId: 'snap_x', files: payload.files.map((f) => ({ rel: f.rel, exists: true, sha256: sha256Hex(f.content), size: Buffer.byteLength(f.content, 'utf8'), mtimeMs: 2000 })), warnings: [] };
    },
    async previewBuild(siteId, payload) {
      calls.push({ type: 'previewBuild', siteId, payload: JSON.parse(JSON.stringify(payload)) });
      if (typeof options.previewBuildImpl === 'function') return options.previewBuildImpl(siteId, payload, calls);
      return { ok: true, jobId: 'job_prev_1', status: 'running', previewId: null, previewUrl: null, pagePath: 'index.html', reused: false };
    },
    async cancelPreviewBuild(siteId, jobId, body) {
      calls.push({ type: 'cancelPreviewBuild', siteId, jobId, body: { ...body } });
      if (typeof options.cancelImpl === 'function') return options.cancelImpl(siteId, jobId, body, calls);
      return { ok: true, jobId, status: 'canceled', canceled: true, wasRunning: true };
    },
    async listPreviews(siteId) {
      calls.push({ type: 'listPreviews', siteId });
      if (typeof options.listPreviewsImpl === 'function') return options.listPreviewsImpl(siteId, calls);
      return { ok: true, previews: options.previews || [], retention: { maxPreviews: 2 } };
    },
    async getJob(jobId, since) {
      calls.push({ type: 'getJob', jobId, since });
      if (typeof options.getJobImpl === 'function') return options.getJobImpl(jobId, since, calls);
      return { ok: true, job: { id: jobId, type: 'preview-build', origin: 'page-editor', status: 'running', logs: [], seq: since, total: since } };
    },
  };
  return { api, calls };
}

async function mountPreview({ fixture, api, timers = makeTimers(), overview = { task: null } }) {
  const dom = makeFakeDom();
  const ctrl = ws.mountWorkspace({
    root: dom.root, doc: dom.doc, win: dom.win, api, siteId: 'site_t', clientId: 'client_t', tabId: 'tab_t',
    pageEntry: fixture.page, openResponse: fixture.openResponse, overview, usedIds: [], onClose() {},
    lockTimers: timers,
    timers: { setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn, setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn },
  });
  await flushAsync();
  return { ctrl, dom, timers, state: ctrl._debug.state, actions: ctrl._debug.actions };
}

function previewJob(overrides = {}) {
  return {
    id: 'job_prev_1', type: 'preview-build', origin: 'page-editor', title: '预览构建 · 站点',
    status: 'running', startedAt: '2026-12-17T01:00:00.000Z', finishedAt: '', error: '', errorCode: '',
    logs: [], seq: 0, total: 0, result: null, ...overrides,
  };
}

function successResult(overrides = {}) {
  return {
    previewId: '0123456789abcdef', previewUrl: '/page-editor-preview/site_t/0123456789abcdef/index.html', pagePath: 'index.html',
    pageId: 'page:src/pages/index.astro', files: 3, size: 2048, duration: 1234,
    builtAt: '2026-12-17T01:00:02.000Z', createdAt: '2026-12-17T01:00:01.000Z', ...overrides,
  };
}

test('controller 预览入口：持锁且站点空闲可用；无锁/只读/站点繁忙给出禁用原因；不保存不部署', async () => {
  // 正常可用
  {
    const fixture = indexFixture();
    const { api, calls } = makePreviewApi();
    const mounted = await mountPreview({ fixture, api });
    try {
      const toolbar = mounted.dom.elements['[data-ws-toolbar]'].innerHTML;
      assert.ok(toolbar.includes('data-ws-action="preview-build"'));
      assert.ok(toolbar.includes('真实预览'));
      assert.equal(/data-ws-action="preview-build"[^>]*disabled/.test(toolbar), false, '持锁且空闲时预览按钮应可用');
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 站点繁忙
  {
    const fixture = indexFixture();
    const { api, calls } = makePreviewApi();
    const mounted = await mountPreview({ fixture, api, overview: { task: { busy: true, jobTitle: '正式构建' } } });
    try {
      const toolbar = mounted.dom.elements['[data-ws-toolbar]'].innerHTML;
      assert.match(toolbar, /data-ws-action="preview-build"[^>]*disabled/);
      assert.ok(toolbar.includes('站点有任务正在进行'), '按钮 title 应说明站点繁忙原因');
      const started = await mounted.actions.startPreviewBuild();
      assert.equal(started, false);
      assert.equal(calls.filter((c) => c.type === 'previewBuild').length, 0, '站点繁忙时不得提交预览');
      mounted.actions.setRightTab('preview');
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('data-ws-preview-blocked'));
      assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('站点有任务正在进行'));
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 只读（写锁被占用）
  {
    const fixture = indexFixture();
    const { api, calls } = makePreviewApi({ lockImpl: async (siteId, body) => {
      if (body.op === 'acquire') return { granted: false, role: 'read', reason: 'LOCK_HELD', holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他窗口' }, expiresAt: '2099-01-01T00:00:30.000Z' };
      return { released: true };
    } });
    const mounted = await mountPreview({ fixture, api });
    try {
      assert.equal(mounted.state.lock.status, 'readonly');
      const toolbar = mounted.dom.elements['[data-ws-toolbar]'].innerHTML;
      assert.match(toolbar, /data-ws-action="preview-build"[^>]*disabled/);
      assert.ok(toolbar.includes('只读'), '只读时按钮 title 应说明原因');
      const started = await mounted.actions.startPreviewBuild();
      assert.equal(started, false);
      assert.equal(calls.filter((c) => c.type === 'previewBuild').length, 0, '只读时不得提交预览');
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
  // 写锁丢失
  {
    const fixture = indexFixture();
    const { api, calls } = makePreviewApi();
    const mounted = await mountPreview({ fixture, api });
    try {
      mounted.state.lockClient.applyLost({ reason: 'taken_over', holder: { clientId: 'other' } });
      const toolbar = mounted.dom.elements['[data-ws-toolbar]'].innerHTML;
      assert.match(toolbar, /data-ws-action="preview-build"[^>]*disabled/);
      assert.ok(toolbar.includes('写锁已丢失'));
      const started = await mounted.actions.startPreviewBuild();
      assert.equal(started, false);
      assert.equal(calls.filter((c) => c.type === 'previewBuild').length, 0);
    } finally { mounted.ctrl.destroy(); await flushAsync(2); }
  }
});

test('controller 预览成功流程：脏文件 payload（含新增文件）/无脏空文件集、阶段日志轮询、结果面板/打开 noopener/复制/重建新 requestId，不自动保存或部署', async () => {
  const fixture = indexFixture({
    'src/styles/extra.css': { content: '', baseline: null, exists: false, readOnly: false, managed: false, tokens: false },
  });
  const calls = [];
  let jobTick = 0;
  let previewSeq = 0;
  const oldPreview = { previewId: 'fedcba9876543210', previewUrl: '/page-editor-preview/site_t/fedcba9876543210/index.html', pagePath: 'index.html', createdAt: '2026-12-16T01:00:00.000Z', builtAt: '2026-12-16T01:00:01.000Z', files: 2, size: 1000 };
  const { api, calls: apiCalls } = makePreviewApi({
    previews: [oldPreview, { previewId: '0123456789abcdef', previewUrl: '/page-editor-preview/site_t/0123456789abcdef/index.html', pagePath: 'index.html', createdAt: '2026-12-17T01:00:01.000Z', builtAt: '2026-12-17T01:00:02.000Z', files: 3, size: 2048 }],
    previewBuildImpl: async (siteId, payload) => {
      calls.push({ type: 'previewBuild', payload });
      previewSeq += 1;
      return { ok: true, jobId: 'job_prev_1', status: 'running', previewId: null, previewUrl: null, pagePath: 'index.html', reused: false };
    },
    getJobImpl: async (jobId, since) => {
      calls.push({ type: 'getJob', jobId, since });
      jobTick += 1;
      if (jobTick === 1) {
        return { ok: true, job: previewJob({ logs: [
          { seq: 1, t: 't1', level: 'step', text: '[预览] 1/5 同步工作区' },
          { seq: 2, t: 't2', level: 'step', text: '[预览] 2/5 准备依赖' },
        ], seq: 2, total: 2 }) };
      }
      return { ok: true, job: previewJob({
        status: 'success', finishedAt: '2026-12-17T01:00:02.000Z',
        logs: [
          { seq: 3, t: 't3', level: 'step', text: '[预览] 3/5 生成构建' },
          { seq: 4, t: 't4', level: 'step', text: '[预览] 4/5 校验产物' },
          { seq: 5, t: 't5', level: 'step', text: '[预览] 5/5 发布预览' },
          { seq: 6, t: 't6', level: 'ok', text: '[预览] 发布完成：previewId=0123456789abcdef' },
        ],
        seq: 6, total: 6, result: successResult(),
      }) };
    },
  });
  const timers = makeTimers();
  const mounted = await mountPreview({ fixture, api, timers });
  const { ctrl, dom, state, actions } = mounted;
  try {
    const relIndex = 'src/pages/index.astro';
    const relCss = 'src/styles/global.css';
    const relNew = 'src/styles/extra.css';
    // 编辑 3 个文件（其中 extra.css 为新增文件 baseline=null）
    actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', '预览草稿内容 →'), label: '编辑 index', coalesceKey: 'pv-1' });
    actions.applyContentEdit({ rel: relCss, content: `${state.files[relCss].content}\n/* preview css edit */\n`, label: '编辑 css', coalesceKey: 'pv-2' });
    actions.applyContentEdit({ rel: relNew, content: 'body { color: #123456; }\n', label: '新增 css', coalesceKey: 'pv-3' });
    assert.deepEqual(ctrl.getState().dirtyRels.sort(), [relIndex, relNew, relCss].sort());
    const editsAtSubmit = { index: state.files[relIndex].content, css: state.files[relCss].content, extra: state.files[relNew].content };

    const started = await actions.startPreviewBuild();
    await flushAsync(6);
    assert.equal(started, true);
    const submitCall = calls.find((c) => c.type === 'previewBuild');
    assert.ok(submitCall, '应调用 previewBuild');
    const payload = submitCall.payload;
    assert.deepEqual(Object.keys(payload).sort(), ['files', 'lockId', 'pageId', 'requestId']);
    assert.equal(payload.pageId, 'page:src/pages/index.astro');
    assert.equal(payload.lockId, state.lock.lockId);
    assert.match(payload.requestId, /^[A-Za-z0-9._:-]+$/);
    assert.deepEqual(payload.files.map((f) => f.rel), [relIndex, relNew, relCss].sort(), '仅提交脏文件（含新增文件）');
    for (const f of payload.files) assert.deepEqual(Object.keys(f).sort(), ['content', 'rel']);
    assert.equal(payload.files.find((f) => f.rel === relIndex).content, editsAtSubmit.index);
    assert.equal(payload.files.find((f) => f.rel === relCss).content, editsAtSubmit.css);
    assert.equal(payload.files.find((f) => f.rel === relNew).content, editsAtSubmit.extra);
    for (const f of payload.files) {
      assert.equal(Object.prototype.hasOwnProperty.call(f, 'baseline'), false, 'files 元素不得携带 baseline');
      assert.equal(Object.prototype.hasOwnProperty.call(f, 'sha256'), false, 'files 元素不得携带 sha256');
    }
    // 提交后：状态 running，右侧显示预览面板（阶段/取消/日志），工具栏显示构建中/可取消
    assert.equal(state.preview.status, 'running');
    assert.equal(state.preview.jobId, 'job_prev_1');
    assert.equal(state.rightTab, 'preview');
    let toolbar = dom.elements['[data-ws-toolbar]'].innerHTML;
    assert.ok(toolbar.includes('真实预览 · 构建中…'));
    assert.ok(toolbar.includes('data-ws-action="preview-cancel"'));
    assert.ok(toolbar.includes('data-ws-preview-chip'));
    let side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-preview-status="running"'));
    assert.ok(side.includes('data-ws-action="preview-cancel"'));
    assert.ok(side.includes('pe-pv-stage'));
    assert.ok(side.includes('[预览] 2/5 准备依赖'), '日志摘要应显示最新日志');
    assert.equal(calls.filter((c) => c.type === 'getJob')[0].since, 0);
    // 第一次轮询后：两阶段（done/active）
    const progressRunning = pv.derivePreviewProgress({ job: state.preview.job, logs: state.preview.logs });
    assert.equal(progressRunning.stages.find((s) => s.index === 1).status, 'done');
    assert.equal(progressRunning.stages.find((s) => s.index === 2).status, 'active');
    assert.equal(progressRunning.currentStage, 2);
    assert.equal(progressRunning.progress, 40);
    assert.equal(state.preview.logs.length, 2);
    // 单一任务进行中：再次点击被单飞阻止
    const second = await actions.startPreviewBuild();
    assert.equal(second, false);
    assert.equal(calls.filter((c) => c.type === 'previewBuild').length, 1, '进行中只允许一个预览任务');
    // 构建期间可继续编辑，且不影响本次提交结果
    actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('预览草稿内容 →', '构建期间继续编辑 →'), label: '继续编辑', coalesceKey: 'pv-4' });
    assert.ok(state.files[relIndex].content.includes('构建期间继续编辑 →'));
    // 展开日志
    state.preview.logExpanded = true;
    actions.setRightTab('preview');
    assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('pe-ws-preview-loglist'));
    // 完成轮询（第二次 getJob → success）
    timers.run((t) => t.ms === 750);
    await flushAsync(8);
    assert.equal(state.preview.status, 'success');
    assert.equal(state.preview.result.ok, true);
    assert.equal(state.preview.result.previewUrl, '/page-editor-preview/site_t/0123456789abcdef/index.html');
    assert.equal(state.preview.result.pagePath, 'index.html');
    assert.equal(state.preview.result.note, '基于提交预览时的草稿');
    assert.deepEqual(state.preview.result.submittedDirty.slice().sort(), [relIndex, relNew, relCss].sort());
    assert.equal(state.preview.result.submittedFileCount, 3);
    assert.equal(state.preview.poller, null, '终态后释放轮询器');
    assert.equal([...timers.timeouts.values()].filter((t) => !t.interval && t.ms === pv.PREVIEW_POLL_INTERVAL_MS).length, 0, '终态后无遗留轮询定时器');
    // 面板：成功信息、基于提交时草稿、打开/复制/重建按钮；未把预览 HTML 内嵌
    side = dom.elements['[data-ws-side]'].innerHTML;
    assert.ok(side.includes('data-ws-preview-success'));
    assert.ok(side.includes('/page-editor-preview/site_t/0123456789abcdef/index.html'));
    assert.ok(side.includes('基于提交预览时的草稿'));
    assert.ok(side.includes('data-ws-action="preview-open"'));
    assert.ok(side.includes('rel="noopener noreferrer"'));
    assert.ok(side.includes('data-ws-action="preview-copy"'));
    assert.ok(side.includes('data-ws-action="preview-rebuild"'));
    assert.ok(side.includes('data-ws-preview-draft-note'));
    assert.equal(side.includes('<iframe'), false, '不得把预览产物内嵌进编辑器 DOM');
    assert.equal(state.files[relIndex].content.includes('构建期间继续编辑 →'), true, '构建期间编辑保留');
    assert.equal(dom.canvasDoc && state.canvasDoc === dom.canvasDoc && dom.rootEl.innerHTML.includes('构建期间继续编辑 →'), true, '画布仍为编辑态骨架而非预览产物');
    // 不自动保存/不部署：没有调用 api.save，dirty 仍保留
    assert.equal(apiCalls.filter((c) => c.type === 'save').length, 0, '预览不得触发保存');
    assert.ok(ctrl.getState().dirtyRels.includes(relIndex));
    // 预览列表加载（成功后面板展示历史预览 + 当前项）
    assert.equal(state.preview.previews.loaded, true);
    assert.equal(state.preview.previews.items.length >= 2, true);
    assert.equal(state.preview.previews.items.find((i) => i.previewId === '0123456789abcdef').isCurrent, true);
    assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('fedcba9876543210'));
    toolbar = dom.elements['[data-ws-toolbar]'].innerHTML;
    assert.ok(toolbar.includes('预览成功'));
    assert.ok(toolbar.includes('真实预览'));
    // 打开独立预览：window.open(url, '_blank', 'noopener')，opener 置空
    const opened = actions.openPreviewResult();
    assert.equal(opened, true);
    assert.deepEqual(dom.openedWindows[dom.openedWindows.length - 1], ['/page-editor-preview/site_t/0123456789abcdef/index.html', '_blank', 'noopener']);
    // 复制预览链接
    const copied = await actions.copyPreviewLink();
    assert.equal(copied, true);
    assert.deepEqual(dom.clipboard, ['/page-editor-preview/site_t/0123456789abcdef/index.html']);
    assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('已复制预览链接'));
    // 非法预览地址拒绝打开（不调用 window.open）
    const openCount = dom.openedWindows.length;
    const badOpen = actions.openPreviewResult('https://evil.test/preview');
    assert.equal(badOpen, false);
    assert.equal(dom.openedWindows.length, openCount, '非法地址不得调用 window.open');
    assert.ok(state.notice.message.includes('预览地址不合法'));
    // 重新构建：失败/成功后新 requestId + 最新脏内容（含构建期间编辑）
    jobTick = 0;
    const rebuild = await actions.startPreviewBuild();
    await flushAsync(6);
    assert.equal(rebuild, true);
    const submits = calls.filter((c) => c.type === 'previewBuild');
    assert.equal(submits.length, 2);
    assert.notEqual(submits[1].payload.requestId, submits[0].payload.requestId, '重新构建应使用新 requestId');
    const latestIndex = submits[1].payload.files.find((f) => f.rel === relIndex);
    assert.ok(latestIndex.content.includes('构建期间继续编辑 →'), '重新构建应提交最新 dirty 内容');
    assert.equal(apiCalls.filter((c) => c.type === 'save').length, 0, '全程不自动保存');
  } finally {
    ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：无脏文件时提交空文件集（预览已保存状态），结果同样标注基于提交时草稿', async () => {
  const fixture = indexFixture();
  const { api, calls } = makePreviewApi({
    getJobImpl: async (jobId, since) => ({ ok: true, job: previewJob({ status: 'success', finishedAt: '2026-12-17T01:00:02.000Z', logs: [{ seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' }], seq: 1, total: 1, result: successResult({ files: 1, size: 512, duration: 800 }) }) }),
  });
  const mounted = await mountPreview({ fixture, api });
  try {
    const started = await mounted.actions.startPreviewBuild();
    await flushAsync(8);
    assert.equal(started, true);
    const submit = calls.find((c) => c.type === 'previewBuild');
    assert.deepEqual(submit.payload.files, [], '无脏文件按后端契约提交空文件集');
    assert.equal(submit.payload.pageId, 'page:src/pages/index.astro');
    assert.ok(submit.payload.lockId);
    assert.match(submit.payload.requestId, /^[A-Za-z0-9._:-]+$/);
    // 轮询首次即成功
    assert.equal(mounted.state.preview.status, 'success');
    assert.equal(mounted.state.preview.result.submittedFileCount, 0);
    assert.equal(mounted.state.preview.result.note, '基于提交预览时的草稿');
    assert.ok(mounted.dom.elements['[data-ws-side]'].innerHTML.includes('无未保存修改，使用已保存状态'));
  } finally {
    mounted.ctrl.destroy();
    await flushAsync(2);
  }
});

test('controller：预览取消（校验当前锁、保留旧预览与编辑草稿、可重新构建新 requestId/最新 dirty）与失败重试（DEPS_UNAVAILABLE/BUILD_FAILED）', async () => {
  // —— 取消流程 ——
  {
    const fixture = indexFixture();
    const oldPreview = { previewId: 'fedcba9876543210', previewUrl: '/page-editor-preview/site_t/fedcba9876543210/index.html', pagePath: 'index.html', createdAt: '2026-12-16T01:00:00.000Z', files: 2, size: 1000 };
    let phase = 'running';
    const { api, calls } = makePreviewApi({
      previews: [oldPreview],
      getJobImpl: async (jobId, since) => {
        if (phase === 'running') {
          return { ok: true, job: previewJob({ logs: [{ seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' }, { seq: 2, level: 'step', text: '[预览] 2/5 准备依赖' }], seq: 2, total: 2 }) };
        }
        return { ok: true, job: previewJob({ status: 'canceled', finishedAt: '2026-12-17T01:00:01.000Z', logs: [{ seq: 3, level: 'warn', text: '[预览] 已取消（CANCELED）' }], seq: 3, total: 3 }) };
      },
    });
    const mounted = await mountPreview({ fixture, api });
    const { ctrl, dom, state, actions } = mounted;
    try {
      const relIndex = 'src/pages/index.astro';
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', '取消前的本地修改 →'), label: '编辑', coalesceKey: 'cancel-1' });
      await actions.startPreviewBuild();
      await flushAsync(6);
      assert.equal(state.preview.status, 'running');
      assert.equal(calls.filter((c) => c.type === 'previewBuild').length, 1);
      assert.equal(calls.filter((c) => c.type === 'listPreviews').length, 0);
      // 取消：调用 cancelPreviewBuild(jobId, {lockId})
      const jobId = state.preview.jobId;
      phase = 'canceled';
      const cancelResult = await actions.cancelPreviewBuildRun();
      await flushAsync(8);
      assert.equal(cancelResult, true);
      const cancelCall = calls.find((c) => c.type === 'cancelPreviewBuild');
      assert.ok(cancelCall);
      assert.equal(cancelCall.siteId, 'site_t');
      assert.equal(cancelCall.jobId, jobId);
      assert.deepEqual(cancelCall.body, { lockId: state.lock.lockId });
      assert.equal(state.preview.status, 'canceled');
      assert.equal(state.preview.canceling, false);
      assert.equal(state.preview.poller, null);
      assert.ok(state.notice.message.includes('旧预览已保留'));
      assert.ok(state.notice.message.includes('草稿未丢失'));
      const side = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-preview-canceled'));
      assert.ok(side.includes('数据') || side.includes('旧预览已保留'));
      // 预览列表重新加载并保留旧预览
      assert.equal(state.preview.previews.loaded, true);
      assert.ok(state.preview.previews.items.some((i) => i.previewId === 'fedcba9876543210'));
      assert.ok(dom.elements['[data-ws-side]'].innerHTML.includes('fedcba9876543210'));
      // 编辑与草稿未丢失：本地修改仍在、dirty 保留、未触发保存、草稿（fake timers 防抖）仍在
      assert.ok(state.files[relIndex].content.includes('取消前的本地修改 →'));
      assert.deepEqual(ctrl.getState().dirtyRels, [relIndex]);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      // 取消后可重新构建：新 requestId + 最新 dirty
      phase = 'running';
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('取消前的本地修改 →', '取消后继续编辑 →'), label: '编辑', coalesceKey: 'cancel-2' });
      const rebuild = await actions.startPreviewBuild();
      await flushAsync(6);
      assert.equal(rebuild, true);
      const submits = calls.filter((c) => c.type === 'previewBuild');
      assert.equal(submits.length, 2);
      assert.notEqual(submits[1].payload.requestId, submits[0].payload.requestId, '取消后重试应使用新 requestId');
      assert.ok(submits[1].payload.files.find((f) => f.rel === relIndex).content.includes('取消后继续编辑 →'));
      // 取消时未持有写锁：给出可读错误，不发取消请求
      state.lockClient.applyLost({ reason: 'taken_over', holder: { clientId: 'other' } });
      const cancelBefore = calls.filter((c) => c.type === 'cancelPreviewBuild').length;
      const noLockCancel = await actions.cancelPreviewBuildRun();
      assert.equal(noLockCancel, false);
      assert.equal(calls.filter((c) => c.type === 'cancelPreviewBuild').length, cancelBefore);
      assert.ok(state.preview.cancelError.includes('未持有写锁'));
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }

  // —— 失败流程：DEPS_UNAVAILABLE → BUILD_FAILED → 重试成功（每次新 requestId，保留最新 dirty） ——
  {
    const fixture = indexFixture();
    let jobRound = 0;
    const { api, calls } = makePreviewApi({
      getJobImpl: async (jobId, since) => {
        jobRound += 1;
        if (jobRound === 1) {
          return { ok: true, job: previewJob({ status: 'error', errorCode: 'DEPS_UNAVAILABLE', error: '预览工作区依赖不可用（DEPS_UNAVAILABLE）：没有 node_modules', finishedAt: '2026-12-17T01:00:01.000Z', logs: [{ seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' }, { seq: 2, level: 'step', text: '[预览] 2/5 准备依赖' }, { seq: 3, level: 'error', text: '[预览] 失败（DEPS_UNAVAILABLE）：没有 node_modules' }], seq: 3, total: 3 }) };
        }
        if (jobRound === 2) {
          return { ok: true, job: previewJob({ status: 'error', errorCode: 'BUILD_FAILED', error: '命令退出码 1', finishedAt: '2026-12-17T01:00:01.000Z', logs: [{ seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' }, { seq: 2, level: 'step', text: '[预览] 2/5 准备依赖' }, { seq: 3, level: 'step', text: '[预览] 3/5 生成构建' }, { seq: 4, level: 'error', text: '[预览] 失败（BUILD_FAILED）：命令退出码 1' }], seq: 4, total: 4 }) };
        }
        return { ok: true, job: previewJob({ status: 'success', finishedAt: '2026-12-17T01:00:02.000Z', logs: [{ seq: 1, level: 'step', text: '[预览] 1/5 同步工作区' }, { seq: 2, level: 'ok', text: '[预览] 发布完成' }], seq: 2, total: 2, result: successResult() }) };
      },
    });
    const mounted = await mountPreview({ fixture, api });
    const { ctrl, dom, state, actions } = mounted;
    try {
      const relIndex = 'src/pages/index.astro';
      // 第一次：DEPS_UNAVAILABLE
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', '失败一 →'), label: '编辑', coalesceKey: 'fail-1' });
      await actions.startPreviewBuild();
      await flushAsync(8);
      assert.equal(state.preview.status, 'error');
      assert.equal(state.preview.error.code, 'DEPS_UNAVAILABLE');
      assert.ok(state.preview.error.title.includes('DEPS_UNAVAILABLE'));
      assert.ok(state.preview.error.message.includes('没有 node_modules'));
      assert.ok(state.preview.error.hint.includes('依赖'));
      assert.equal(state.preview.error.keepLocal, true);
      let side = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-preview-error="DEPS_UNAVAILABLE"'));
      assert.ok(side.includes('data-ws-action="preview-rebuild"'));
      assert.ok(side.includes('没有 node_modules'));
      // 失败不丢本地修改/草稿、不自动保存
      assert.ok(state.files[relIndex].content.includes('失败一 →'));
      assert.deepEqual(ctrl.getState().dirtyRels, [relIndex]);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      assert.ok(dom.elements['[data-ws-toolbar]'].innerHTML.includes('预览失败'));
      // 第二次：编辑后重试 → BUILD_FAILED（新 requestId、最新 dirty）
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('失败一 →', '失败二 →'), label: '编辑', coalesceKey: 'fail-2' });
      await actions.startPreviewBuild();
      await flushAsync(8);
      assert.equal(state.preview.status, 'error');
      assert.equal(state.preview.error.code, 'BUILD_FAILED');
      assert.ok(state.preview.error.title.includes('BUILD_FAILED'));
      assert.ok(state.preview.error.hint.includes('日志'));
      side = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes('data-ws-preview-error="BUILD_FAILED"'));
      assert.ok(side.includes('命令退出码 1'));
      let submits = calls.filter((c) => c.type === 'previewBuild');
      assert.equal(submits.length, 2);
      assert.notEqual(submits[1].payload.requestId, submits[0].payload.requestId);
      assert.ok(submits[1].payload.files.find((f) => f.rel === relIndex).content.includes('失败二 →'));
      // 第三次：再编辑重试 → 成功（新 requestId、最新 dirty）
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('失败二 →', '重试成功 →'), label: '编辑', coalesceKey: 'fail-3' });
      await actions.startPreviewBuild();
      await flushAsync(8);
      assert.equal(state.preview.status, 'success');
      assert.equal(state.preview.result.ok, true);
      submits = calls.filter((c) => c.type === 'previewBuild');
      assert.equal(submits.length, 3);
      assert.notEqual(submits[2].payload.requestId, submits[0].payload.requestId);
      assert.notEqual(submits[2].payload.requestId, submits[1].payload.requestId);
      assert.ok(submits[2].payload.files.find((f) => f.rel === relIndex).content.includes('重试成功 →'));
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('controller：提交错误（SITE_BUSY/LOCK_LOST/LEVEL_READ_ONLY/NETWORK 幂等）中文可读且不丢编辑/草稿；网络重试复用 requestId', async () => {
  const fixture = indexFixture();
  const relIndex = 'src/pages/index.astro';
  const scenarios = [
    { code: 'SITE_BUSY', status: 409, message: '该站点已有构建正在运行' },
    { code: 'LOCK_LOST', status: 409, message: '编辑锁已被接管或失效' },
    { code: 'LEVEL_READ_ONLY', status: 403, message: '当前站点层级仅只读' },
    { code: 'DEPS_UNAVAILABLE', status: 409, message: '缺少依赖' },
  ];
  for (const scenario of scenarios) {
    const { api, calls } = makePreviewApi({
      stateImpl: scenario.code === 'LOCK_LOST'
        ? () => ({ ok: true, lock: { active: true, mine: false, holder: { clientId: 'other', tabId: 'tab_other', holderLabel: '其他会话' } }, task: { busy: false }, cursor: 1, events: [] })
        : undefined,
      previewBuildImpl: async () => {
        const error = new Error(scenario.message);
        error.code = scenario.code;
        error.status = scenario.status;
        throw error;
      },
    });
    const mounted = await mountPreview({ fixture, api });
    const { ctrl, dom, state, actions } = mounted;
    try {
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', `提交失败 ${scenario.code} →`), label: '编辑', coalesceKey: `submit-${scenario.code}` });
      const started = await actions.startPreviewBuild();
      await flushAsync(4);
      assert.equal(started, false);
      assert.equal(state.preview.status, 'error');
      assert.equal(state.preview.error.code, scenario.code);
      assert.ok(state.preview.error.title.includes(scenario.code), `${scenario.code} 标题包含错误码`);
      assert.ok(state.preview.error.message.length > 4);
      assert.ok(state.preview.error.hint.length > 2);
      assert.equal(state.preview.error.keepLocal, true);
      const side = dom.elements['[data-ws-side]'].innerHTML;
      assert.ok(side.includes(`data-ws-preview-error="${scenario.code}"`));
      assert.ok(side.includes('重新构建预览'));
      // 本地修改与 dirty 保留、未自动保存、未触发构建/部署
      assert.ok(state.files[relIndex].content.includes(`提交失败 ${scenario.code} →`));
      assert.deepEqual(ctrl.getState().dirtyRels, [relIndex]);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
      assert.equal(calls.filter((c) => c.type === 'getJob').length, 0, '提交失败不应开始轮询');
      if (scenario.code === 'LOCK_LOST') {
        assert.equal(state.lock.status, 'lost', 'LOCK_LOST 应使本地写锁状态失效');
      }
      if (scenario.code === 'SITE_BUSY') {
        assert.equal(state.taskBusy, true);
      }
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
  // NETWORK：响应丢失后同内容重试复用 requestId；内容变化后新 requestId
  {
    let fails = 1;
    let polls = 0;
    const requestIds = [];
    const { api, calls } = makePreviewApi({
      previewBuildImpl: async (siteId, payload) => {
        requestIds.push(payload.requestId);
        if (fails > 0) {
          fails -= 1;
          const error = new Error('无法连接本地服务');
          error.code = 'NETWORK';
          error.status = 0;
          throw error;
        }
        return { ok: true, jobId: 'job_prev_1', status: 'running', pagePath: 'index.html', reused: false };
      },
      getJobImpl: async (jobId, since) => {
        polls += 1;
        if (polls === 1) return { ok: true, job: previewJob({ status: 'running', logs: [], seq: 0, total: 0 }) };
        return { ok: true, job: previewJob({ status: 'success', finishedAt: '2026-12-17T01:00:02.000Z', logs: [], seq: 0, total: 0, result: successResult() }) };
      },
    });
    const timers = makeTimers();
    const mounted = await mountPreview({ fixture, api, timers });
    const { ctrl, state, actions } = mounted;
    try {
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('全部文章 →', '网络重试内容 →'), label: '编辑', coalesceKey: 'net-1' });
      const first = await actions.startPreviewBuild();
      await flushAsync(4);
      assert.equal(first, false);
      assert.equal(state.preview.status, 'error');
      assert.equal(state.preview.error.code, 'NETWORK');
      assert.equal(state.preview.attempt.reusable, true, '网络错误应保留同 requestId 供重试');
      assert.ok(state.files[relIndex].content.includes('网络重试内容 →'), '网络错误不丢本地修改');
      const retry = await actions.startPreviewBuild();
      await flushAsync(6);
      assert.equal(retry, true);
      assert.equal(requestIds.length, 2);
      assert.equal(requestIds[1], requestIds[0], '同内容重试必须复用 requestId（幂等）');
      assert.equal(state.preview.status, 'running');
      // 让本次预览结束（success），随后新内容 → 新 requestId
      timers.run((t) => t.ms === 750);
      await flushAsync(6);
      assert.equal(state.preview.status, 'success');
      await flushAsync(4);
      actions.applyContentEdit({ rel: relIndex, content: state.files[relIndex].content.replace('网络重试内容 →', '新内容 →'), label: '编辑', coalesceKey: 'net-2' });
      await actions.startPreviewBuild();
      await flushAsync(6);
      assert.equal(requestIds.length, 3);
      assert.notEqual(requestIds[2], requestIds[0]);
      assert.equal(calls.filter((c) => c.type === 'save').length, 0);
    } finally {
      ctrl.destroy();
      await flushAsync(2);
    }
  }
});

test('workspace / preview-ui 静态边界：预览轮询不使用全局 watchJob、不调用 SiteForge 构建/部署或模板/草稿接口、不把预览 HTML 写入编辑器 DOM', async () => {
  const fsMod = await import('node:fs');
  const read = (relPath) => fsMod.readFileSync(new URL(`../public/js/${relPath}`, import.meta.url), 'utf8');
  const wsSrc = read('page-editor/workspace.js');
  const uiSrc = read('page-editor/preview-ui.js');
  const coreSrc = read('core.js');
  const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/\s.*$/gm, '');
  for (const [name, rawSrc] of [['workspace.js', wsSrc], ['preview-ui.js', uiSrc]]) {
    const src = strip(rawSrc);
    assert.equal(/\bwatchJob\b/.test(src), false, `${name} 不得使用 SiteForge 全局 watchJob`);
    assert.equal(/\/api\/build|\/api\/deploy|\/api\/preview-build|\/templates\/(?:import|plan|apply|asset)|\/api\/page-editor\/templates|\/drafts(?!\.js)/.test(src), false, `${name} 不得直接调用构建/部署/模板端点/草稿接口（模板经 templates-ui 与 api 封装）`);
  }
  // 预览只通过 api 封装方法调用
  assert.match(wsSrc, /api\.previewBuild\(siteId, payload\)/);
  assert.match(wsSrc, /api\.cancelPreviewBuild\(siteId, p\.jobId, \{ lockId: state\.lock\.lockId \}\)/);
  assert.match(wsSrc, /api\.listPreviews\(siteId\)/);
  assert.ok(uiSrc.includes('createPreviewJobPoller'));
  assert.ok(uiSrc.includes('noopener'));
  // 打开独立预览只走 window.open（preview-ui），不把预览 URL 赋给 iframe/写入预览 HTML
  assert.match(uiSrc, /targetWin\.open\(call\.url, call\.target, call\.features\)/);
  assert.equal(/iframe\.src\s*=.*preview|previewHtml|preview\.html/.test(wsSrc), false, '不得把真实预览产物 HTML 写入编辑器 DOM');
  // 仅模板沙箱预览 iframe 允许 sandbox="" + srcdoc（Phase 4B）；仍不得内嵌真实预览产物
  const srcdocTags = wsSrc.match(/<iframe\b[^>]*\bsrcdoc\b[^>]*>/g) || [];
  for (const tag of srcdocTags) {
    assert.ok(tag.includes('data-ws-template-preview') && tag.includes('sandbox=""'), 'srcdoc 仅用于无脚本 opaque sandbox 的模板预览');
    assert.equal(/allow-scripts|allow-same-origin/.test(tag), false);
  }
  assert.equal(/preview-build/.test(coreSrc) && /isPreviewJob/.test(coreSrc), true, 'core.js 应识别 preview-build 并过滤');
  assert.equal(/watchJob\(jobId/.test(coreSrc), true, 'core.js 仍保留工作台正式任务 watchJob');
});
