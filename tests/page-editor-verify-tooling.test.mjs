import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as perf from '../scripts/perf-page-editor.mjs';
import * as verify from '../scripts/verify-page-editor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KB = 1024;

function rmDir(dir) {
  for (let i = 0; i < 6; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* Windows 句柄重试 */ }
  }
}

function mkTmp(t, prefix = 'sf-verify-tool-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmDir(dir));
  return dir;
}

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function gzipSize(text) {
  return zlib.gzipSync(Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8')).length;
}

function runNode(scriptRel, args = [], options = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, scriptRel), ...args], {
    cwd: options.cwd || ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: options.env || process.env,
    windowsHide: true,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
  };
}

function makeEditorFixture(root, { extraInitial = false, extraFiles = {} } = {}) {
  const files = {
    'public/js/views/page-editor.js': 'export function mount(){ return import(\'../page-editor/editor.js\'); }\n',
    'public/js/page-editor/editor.js': `import { api } from './api.js';\n${extraInitial ? "import './future-core.js';\n" : ''}export function mount(){ return api; }\n`,
    'public/js/page-editor/api.js': 'export const api = 1;\n',
    'public/js/page-editor/editor.css': '.pe-root{color:#222;}\n',
    ...(extraInitial ? { 'public/js/page-editor/future-core.js': 'export const futureCore = 2;\n' } : {}),
    ...extraFiles,
  };
  writeFiles(root, files);
  return files;
}

/* ================================================================== */
/* 1. 包体预算逻辑                                                     */
/* ================================================================== */

test('perf 预算：T10 初始 120 KB 目标 / 总量 300 KB 硬上限 / 超 20% 告警（144 KB / 360 KB）', () => {
  let b = perf.evaluateEditorBudget({ initialBytes: 120 * KB, totalBytes: 300 * KB });
  assert.equal(b.ok, true);
  assert.equal(b.failures.length, 0);
  assert.equal(b.warnings.length, 0);
  assert.equal(b.initial.withinTarget, true);
  assert.equal(b.initial.overTarget, false);
  assert.equal(b.all.withinHardLimit, true);
  assert.equal(b.all.overHardLimit, false);
  assert.equal(b.initial.status, 'within-target');
  assert.equal(b.all.status, 'within-budget');

  // 初始超 120 KB 目标但未超 20%：仅告警，仍不失败
  b = perf.evaluateEditorBudget({ initialBytes: 120 * KB + 1, totalBytes: 300 * KB });
  assert.equal(b.ok, true);
  assert.equal(b.initial.overTarget, true);
  assert.equal(b.initial.overTarget20, false);
  assert.equal(b.initial.status, 'over-target');
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /120/);

  // 初始恰为 144 KB：未超过 20%（>144 才算），但已超目标
  b = perf.evaluateEditorBudget({ initialBytes: 144 * KB, totalBytes: 10 * KB });
  assert.equal(b.ok, true);
  assert.equal(b.initial.overTarget, true);
  assert.equal(b.initial.overTarget20, false);
  assert.equal(b.warnings.length, 1);
  // 初始 >144 KB：触发超目标 20% 告警
  b = perf.evaluateEditorBudget({ initialBytes: 144 * KB + 1, totalBytes: 10 * KB });
  assert.equal(b.ok, true);
  assert.equal(b.initial.overTarget20, true);
  assert.equal(b.initial.status, 'over-target-20');
  assert.equal(b.warnings.length, 2);
  assert.ok(b.warnings.some((w) => /20%/.test(w)));

  // 总量 >300 KB 硬上限：失败（即便未到 360 KB）
  b = perf.evaluateEditorBudget({ initialBytes: 10 * KB, totalBytes: 300 * KB + 1 });
  assert.equal(b.ok, false);
  assert.equal(b.all.overHardLimit, true);
  assert.equal(b.all.overWarn20, false);
  assert.equal(b.all.status, 'over-hard-limit');
  assert.equal(b.failures.length, 1);
  assert.match(b.failures[0], /300/);
  // 总量恰为 360 KB：已超 300 硬上限失败，但尚未超过 20%（>360 才算）
  b = perf.evaluateEditorBudget({ initialBytes: 10 * KB, totalBytes: 360 * KB });
  assert.equal(b.ok, false);
  assert.equal(b.all.overHardLimit, true);
  assert.equal(b.all.overWarn20, false);
  // 总量 >360 KB：既失败又有超 20% 告警
  b = perf.evaluateEditorBudget({ initialBytes: 10 * KB, totalBytes: 360 * KB + 1 });
  assert.equal(b.ok, false);
  assert.equal(b.all.overWarn20, true);
  assert.equal(b.warnings.length, 1);
  assert.ok(b.warnings[0].includes('20%'));

  // 非法输入
  b = perf.evaluateEditorBudget({ initialBytes: -1, totalBytes: NaN });
  assert.equal(b.ok, false);
  assert.ok(b.failures.length >= 1);
});

/* ================================================================== */
/* 2. 资产集合 / 静态 import 自动纳入 / 缺失失败                        */
/* ================================================================== */

test('perf 资产发现：自动纳入后续新增资源；editor.js 静态 import（非动态）自动进入初始集；共享外部文件不计入', (t) => {
  const root = mkTmp(t);
  makeEditorFixture(root, {
    extraInitial: true,
    extraFiles: {
      'public/js/page-editor/future-lazy.js': 'export const lazy = 3;\n',
      'public/js/page-editor/future-style.css': '.future{color:#333;}\n',
      'public/js/page-editor/nested/deep.js': 'export const deep = 4;\n',
      'public/js/views/other-view.js': 'export const other = 5;\n',
      'public/js/icons.js': 'export const icon = "shared";\n',
    },
  });
  // editor.js 里的静态 import 也包含共享文件 ../icons.js：不应计入编辑器资产
  writeFiles(root, {
    'public/js/page-editor/editor.js': "import { api } from './api.js';\nimport { icon } from '../icons.js';\nimport './future-core.js';\nexport function mount(){ return [api, icon]; }\n",
  });
  const discovery = perf.discoverEditorAssets({ root });
  assert.deepEqual(discovery.missing, []);
  assert.deepEqual(discovery.initialFiles, [
    'public/js/page-editor/api.js',
    'public/js/page-editor/editor.css',
    'public/js/page-editor/editor.js',
    'public/js/page-editor/future-core.js',
    'public/js/views/page-editor.js',
  ]);
  assert.deepEqual(discovery.allFiles, [
    'public/js/page-editor/api.js',
    'public/js/page-editor/editor.css',
    'public/js/page-editor/editor.js',
    'public/js/page-editor/future-core.js',
    'public/js/page-editor/future-lazy.js',
    'public/js/page-editor/future-style.css',
    'public/js/page-editor/nested/deep.js',
    'public/js/views/page-editor.js',
  ]);
  assert.equal(discovery.allFiles.includes('public/js/icons.js'), false);
  assert.equal(discovery.allFiles.includes('public/js/views/other-view.js'), false);

  // 缺少必需文件：明确报告 missing / failures，ok=false
  const broken = mkTmp(t);
  makeEditorFixture(broken, { extraInitial: false });
  fs.rmSync(path.join(broken, 'public/js/page-editor/api.js'));
  const report = perf.measureEditorAssets({ root: broken });
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes('public/js/page-editor/api.js'));
  assert.ok(report.failures.some((f) => f.includes('public/js/page-editor/api.js')));

  // 静态 import 了一个不存在的编辑器模块：明确失败
  const brokenImport = mkTmp(t);
  makeEditorFixture(brokenImport, { extraInitial: false });
  writeFiles(brokenImport, {
    'public/js/page-editor/editor.js': "import './missing-core.js';\nexport function mount(){}\n",
  });
  const missingImport = perf.measureEditorAssets({ root: brokenImport });
  assert.equal(missingImport.ok, false);
  assert.ok(missingImport.missing.includes('public/js/page-editor/missing-core.js'));
});

test('perf 测量：zlib.gzipSync 精确字节/汇总、README 集合字段、临时 fixture 与 CLI --json/缺失失败', (t) => {
  const root = mkTmp(t);
  const files = makeEditorFixture(root, {
    extraInitial: true,
    extraFiles: {
      'public/js/page-editor/future-lazy.js': 'export const lazy = "x".repeat(100);\n',
      'public/js/page-editor/future-style.css': '.x{background:url("data:image/svg+xml,%3Csvg/%3E");}\n',
    },
  });
  const report = perf.measureEditorAssets({ root });
  assert.equal(report.ok, true);
  assert.equal(report.root, path.resolve(root));
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.failures, []);
  const expectedInitialRaw = report.initial.files.reduce((sum, rel) => sum + fs.statSync(path.join(root, ...rel.split('/'))).size, 0);
  const expectedInitialGzip = report.initial.files.reduce((sum, rel) => sum + gzipSize(fs.readFileSync(path.join(root, ...rel.split('/')))), 0);
  const expectedAllGzip = report.all.files.reduce((sum, rel) => sum + gzipSize(fs.readFileSync(path.join(root, ...rel.split('/')))), 0);
  assert.equal(report.initial.rawBytes, expectedInitialRaw);
  assert.equal(report.initial.gzipBytes, expectedInitialGzip);
  assert.equal(report.all.gzipBytes, expectedAllGzip);
  assert.equal(report.initial.kb, Math.round((expectedInitialGzip / KB) * 100) / 100);
  assert.equal(report.all.kb, Math.round((expectedAllGzip / KB) * 100) / 100);
  assert.equal(report.initial.fileCount, report.initial.rows.length);
  assert.equal(report.all.fileCount, report.all.rows.length);
  for (const row of report.all.rows) {
    assert.equal(row.gzipBytes, gzipSize(fs.readFileSync(path.join(root, ...row.file.split('/')))));
    assert.equal(row.kb, Math.round((row.gzipBytes / KB) * 100) / 100);
  }
  assert.ok(report.all.files.includes('public/js/page-editor/future-lazy.js'));
  // JSON 可序列化
  const roundTrip = JSON.parse(JSON.stringify(report));
  assert.equal(roundTrip.initial.gzipBytes, expectedInitialGzip);
  // 文本表格包含预算/状态/文件信息
  const text = perf.formatPerfText(report);
  assert.match(text, /初始加载集/);
  assert.match(text, /全部编辑器 JS\+CSS/);
  assert.match(text, /120/);
  assert.match(text, /300/);
  assert.match(text, /future-lazy\.js/);
  assert.match(text, /通过/);

  // CLI 文本与 --json 对临时 fixture 均成功
  const cliText = runNode('scripts/perf-page-editor.mjs', ['--root', root]);
  assert.equal(cliText.status, 0, cliText.output);
  assert.match(cliText.stdout, /future-lazy\.js/);
  assert.match(cliText.stdout, /初始加载集/);
  const cliJson = runNode('scripts/perf-page-editor.mjs', ['--json', '--root', root]);
  assert.equal(cliJson.status, 0, cliJson.output);
  const parsed = JSON.parse(cliJson.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.initial.gzipBytes, expectedInitialGzip);
  assert.equal(parsed.all.gzipBytes, expectedAllGzip);

  // 缺失文件：文本/JSON 均明确失败且非零退出
  const broken = mkTmp(t);
  writeFiles(broken, { 'public/js/views/page-editor.js': 'export function mount(){}\n' });
  const missingText = runNode('scripts/perf-page-editor.mjs', ['--root', broken]);
  assert.notEqual(missingText.status, 0);
  assert.match(missingText.output, /public\/js\/page-editor\/editor\.js|缺失/);
  const missingJson = runNode('scripts/perf-page-editor.mjs', ['--json', '--root', broken]);
  assert.notEqual(missingJson.status, 0);
  const brokenReport = JSON.parse(missingJson.stdout);
  assert.equal(brokenReport.ok, false);
  assert.ok(brokenReport.missing.includes('public/js/page-editor/editor.js'));
  assert.ok(brokenReport.failures.length > 0);
});

test('perf：仓库当前编辑器资产（初始约 18 KB、总量在 T10 硬上限内、全部文件精确求和、--json 可解析）', () => {
  const report = perf.measureEditorAssets({ root: ROOT });
  assert.equal(report.ok, true, report.failures.join('；'));
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.failures, []);
  for (const required of [
    'public/js/views/page-editor.js',
    'public/js/page-editor/editor.js',
    'public/js/page-editor/api.js',
    'public/js/page-editor/editor.css',
  ]) {
    assert.ok(report.initial.files.includes(required), `初始集应包含 ${required}`);
    assert.ok(report.all.files.includes(required), `全部集应包含 ${required}`);
  }
  // 精确 gzip 求和，不硬编码通过
  let expectedInitialGzip = 0;
  for (const row of report.initial.rows) {
    assert.equal(row.gzipBytes, gzipSize(fs.readFileSync(path.join(ROOT, ...row.file.split('/')))));
    expectedInitialGzip += row.gzipBytes;
  }
  assert.equal(report.initial.gzipBytes, expectedInitialGzip);
  let expectedAllGzip = 0;
  for (const row of report.all.rows) {
    expectedAllGzip += row.gzipBytes;
  }
  assert.equal(report.all.gzipBytes, expectedAllGzip);
  // 量级：初始 ~18 KB（动态 import 的 workspace.js 等不计入）；总量在当前 T10 300 KB 硬上限内
  assert.ok(report.initial.kb > 10 && report.initial.kb < 40, `初始包体应在 18 KB 量级，实际 ${report.initial.kb} KB`);
  assert.ok(report.initial.gzipBytes <= 120 * KB, '当前初始集应在 120 KB 目标内');
  assert.ok(report.all.kb < 300, `当前总量应在 300 KB 硬上限内，实际 ${report.all.kb} KB`);
  assert.ok(report.all.gzipBytes > report.initial.gzipBytes);
  assert.ok(report.all.files.includes('public/js/page-editor/workspace.js'));

  const jsonRun = runNode('scripts/perf-page-editor.mjs', ['--json']);
  assert.equal(jsonRun.status, 0, jsonRun.output);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.initial.gzipBytes, report.initial.gzipBytes);
  assert.equal(parsed.all.gzipBytes, report.all.gzipBytes);
  const textRun = runNode('scripts/perf-page-editor.mjs');
  assert.equal(textRun.status, 0, textRun.output);
  assert.match(textRun.stdout, /初始加载集/);
  assert.match(textRun.stdout, /≤120 KB 目标|120/);
  assert.match(textRun.stdout, /300/);
  assert.match(textRun.stdout, /workspace\.js/);
});

/* ================================================================== */
/* 3. verify 参数/汇总/编排与 E2E 钩子                                 */
/* ================================================================== */

test('verify 参数与汇总：--skip-tests/--skip-e2e/--json/--root、必需失败非零、可选跳过不失败、环境标记', () => {
  const defaults = verify.parseVerifyArgs([]);
  assert.equal(defaults.skipTests, false);
  assert.equal(defaults.skipE2e, false);
  assert.equal(defaults.json, false);
  assert.equal(defaults.root, verify.VERIFY_DEFAULT_ROOT);
  const parsed = verify.parseVerifyArgs(['--skip-tests', '--skip-e2e', '--json', '--root', 'some-dir']);
  assert.equal(parsed.skipTests, true);
  assert.equal(parsed.skipE2e, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.root, path.resolve('some-dir'));
  assert.equal(verify.parseVerifyArgs(['--root=abc']).root, path.resolve('abc'));
  assert.match(verify.parseVerifyArgs(['--root']).error, /--root/);

  const passed = { id: 'tests', status: 'passed', required: true };
  const failedRequired = { id: 'perf', status: 'failed', required: true };
  const failedOptional = { id: 'e2e', status: 'failed', required: false };
  const skipped = { id: 'e2e', status: 'skipped', required: false };
  let s = verify.summarizeVerifyResults([passed, { id: 'sw', status: 'passed', required: true }]);
  assert.deepEqual({ ok: s.ok, exitCode: s.exitCode, passed: s.passed, failed: s.failed, skipped: s.skipped }, { ok: true, exitCode: 0, passed: 2, failed: 0, skipped: 0 });
  s = verify.summarizeVerifyResults([passed, failedRequired]);
  assert.equal(s.ok, false);
  assert.equal(s.exitCode, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.failedRequired, 1);
  s = verify.summarizeVerifyResults([passed, failedOptional, skipped]);
  assert.equal(s.ok, true, '非必需/可选失败不应导致非零退出');
  assert.equal(s.failed, 1);
  assert.equal(s.failedRequired, 0);
  assert.equal(s.skipped, 1);
  s = verify.summarizeVerifyResults([{ id: 'x', status: 'weird' }]);
  assert.equal(s.ok, false);
  assert.equal(s.invalid, 1);

  const env = verify.buildVerifyTestEnv({ PATH: 'x', SITEFORGE_VERIFY_INNER: '' });
  assert.equal(env.SITEFORGE_VERIFY_INNER, '1');
  assert.equal(env.PATH, 'x');
  assert.equal(verify.formatDuration(0), '0 ms');
  assert.match(verify.formatDuration(1250), /1\.3 s/);
});

test('verify 编排：顺序 tests→sw-manifest→perf→e2e、注入 hooks 汇总耗时/失败退出、--skip-* 不调用对应 hook', async (t) => {
  const root = mkTmp(t);
  const calls = [];
  const hooks = {
    async runTests() { calls.push('tests'); return { status: 'passed', required: true, exitCode: 0, summary: '386 项测试（通过 386，失败 0）', durationMs: 5 }; },
    async runSwManifest() { calls.push('sw'); return { status: 'passed', required: true, exitCode: 0, summary: 'CACHE_VERSION=v1 · precache 9 项', durationMs: 3 }; },
    async runPerf() { calls.push('perf'); return { status: 'passed', required: true, exitCode: 0, summary: '初始 18.5 KB / 总量 150 KB', durationMs: 2 }; },
    async runE2E() { calls.push('e2e'); return { status: 'skipped', required: false, exitCode: 0, summary: 'skipped（本地未安装 Playwright），Phase 6 最终接入', message: 'skipped（本地未安装 Playwright），Phase 6 最终接入', durationMs: 0 }; },
  };
  const report = await verify.runVerify({ root, skipTests: false, skipE2e: false }, hooks);
  assert.deepEqual(calls, ['tests', 'sw', 'perf', 'e2e']);
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.results.map((r) => r.id), ['tests', 'sw-manifest', 'perf', 'e2e']);
  assert.equal(report.passed, 3);
  assert.equal(report.skipped, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.total, 4);
  assert.equal(typeof report.durationMs, 'number');
  assert.ok(report.durationMs >= 0);
  for (const step of report.results) {
    assert.equal(typeof step.durationMs, 'number');
    assert.ok(step.durationMs >= 0);
    assert.equal(typeof step.exitCode, 'number');
  }
  const text = verify.formatVerifyText(report);
  assert.match(text, /Node 测试套件/);
  assert.match(text, /Service Worker 预缓存清单/);
  assert.match(text, /前端包体预算/);
  assert.match(text, /浏览器 E2E/);
  assert.match(text, /skipped（本地未安装 Playwright），Phase 6 最终接入/);
  assert.match(text, /退出码 0/);

  // 必需项失败 → 非零退出；文本含失败/退出码与输出尾部
  const failReport = await verify.runVerify({ root }, {
    runTests: async () => ({ status: 'failed', required: true, exitCode: 1, summary: '测试失败', message: '测试失败', outputTail: 'not ok 1 - boom' }),
    runSwManifest: async () => ({ status: 'passed', required: true, exitCode: 0, summary: 'ok' }),
    runPerf: async () => ({ status: 'passed', required: true, exitCode: 0, summary: 'perf ok' }),
    runE2E: async () => ({ status: 'skipped', required: false, exitCode: 0, summary: 'skipped（本地未安装 Playwright），Phase 6 最终接入', message: 'skipped（本地未安装 Playwright），Phase 6 最终接入' }),
  });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.exitCode, 1);
  assert.equal(failReport.failed, 1);
  assert.equal(failReport.failedRequired, 1);
  const failText = verify.formatVerifyText(failReport);
  assert.match(failText, /失败/);
  assert.match(failText, /退出码 1/);
  assert.match(failText, /not ok 1 - boom/);

  // --skip-tests / --skip-e2e：不调用对应 hook，步骤标记 skipped
  const skipCalls = [];
  const skipReport = await verify.runVerify({ root, skipTests: true, skipE2e: true }, {
    runTests: async () => { skipCalls.push('tests'); return { status: 'passed', required: true }; },
    runSwManifest: async () => { skipCalls.push('sw'); return { status: 'passed', required: true, summary: 'ok' }; },
    runPerf: async () => { skipCalls.push('perf'); return { status: 'passed', required: true, summary: 'perf ok' }; },
    runE2E: async () => { skipCalls.push('e2e'); return { status: 'passed', required: true }; },
  });
  assert.deepEqual(skipCalls, ['sw', 'perf']);
  assert.equal(skipReport.ok, true);
  assert.equal(skipReport.results.find((r) => r.id === 'tests').status, 'skipped');
  assert.equal(skipReport.results.find((r) => r.id === 'e2e').status, 'skipped');
  assert.ok(skipReport.results.find((r) => r.id === 'tests').summary.includes('--skip-tests'));
  assert.ok(skipReport.results.find((r) => r.id === 'e2e').summary.includes('--skip-e2e'));
  assert.equal(skipReport.skipped, 2);

  // runVerifyCli 注入 hooks + --json：纯输出 JSON、退出码正确（不启动真实子进程）
  const outChunks = [];
  const code = await verify.runVerifyCli(['--skip-tests', '--skip-e2e', '--json'], {
    stdout: { write(chunk) { outChunks.push(String(chunk)); } },
    stderr: { write(chunk) { outChunks.push(String(chunk)); } },
    hooks: {
      runTests: async () => { throw new Error('tests hook 不应被调用'); },
      runSwManifest: async () => ({ status: 'passed', required: true, exitCode: 0, summary: 'sw ok' }),
      runPerf: async () => ({ status: 'passed', required: true, exitCode: 0, summary: 'perf ok' }),
      runE2E: async () => { throw new Error('e2e hook 不应被调用'); },
    },
  });
  assert.equal(code, 0);
  const cliReport = JSON.parse(outChunks.join(''));
  assert.equal(cliReport.ok, true);
  assert.equal(cliReport.exitCode, 0);
  assert.equal(cliReport.results.find((r) => r.id === 'tests').status, 'skipped');
  assert.equal(cliReport.results.find((r) => r.id === 'e2e').status, 'skipped');
  assert.equal(cliReport.results.find((r) => r.id === 'sw-manifest').status, 'passed');
});

test('verify E2E 钩子：缺失 Playwright/tests/e2e 清晰 skipped 不失败；本地伪 Playwright 可运行且失败会失败', (t) => {
  const empty = mkTmp(t);
  let hook = verify.detectE2EHook({ root: empty });
  assert.equal(hook.available, false);
  assert.equal(hook.skipped, true);
  assert.equal(hook.message, 'skipped（本地未安装 Playwright），Phase 6 最终接入');
  let step = verify.defaultRunE2E({ root: empty });
  assert.equal(step.status, 'skipped');
  assert.equal(step.required, false);
  assert.equal(step.exitCode, 0);
  assert.match(step.summary, /skipped（本地未安装 Playwright），Phase 6 最终接入/);
  hook = verify.detectE2EHook({ root: empty, skipE2e: true });
  assert.equal(hook.skipped, true);
  assert.match(hook.message, /--skip-e2e/);
  assert.match(hook.message, /Phase 6 最终接入/);
  // 只有 tests/e2e 但没有 Playwright → skipped（不联网安装）
  writeFiles(empty, { 'tests/e2e/smoke.spec.js': 'export default {};\n' });
  hook = verify.detectE2EHook({ root: empty });
  assert.equal(hook.skipped, true);
  assert.equal(hook.reason, 'NO_PLAYWRIGHT');
  assert.match(hook.message, /skipped（本地未安装 Playwright），Phase 6 最终接入/);
  // 有 Playwright 但缺 tests/e2e → skipped
  const noTests = mkTmp(t);
  writeFiles(noTests, {
    'node_modules/@playwright/test/package.json': '{"name":"@playwright/test","version":"0.0.0"}\n',
    'node_modules/@playwright/test/cli.js': 'process.exit(0);\n',
  });
  hook = verify.detectE2EHook({ root: noTests });
  assert.equal(hook.skipped, true);
  assert.equal(hook.reason, 'NO_E2E_TESTS');
  assert.match(hook.message, /缺少 tests\/e2e/);
  assert.match(hook.message, /Phase 6 最终接入/);

  // 本地存在伪 Playwright CLI + tests/e2e：钩子实际执行、通过；失败退出码会传递
  const fake = mkTmp(t);
  const specFiles = {
    'tests/e2e/smoke.spec.js': 'export default {};\n',
    'node_modules/@playwright/test/package.json': '{"name":"@playwright/test","version":"0.0.0"}\n',
    'node_modules/@playwright/test/cli.js': "const fs=require('fs');fs.writeFileSync('e2e-marker.txt', process.argv[2] || 'ran');process.exit(0);\n",
  };
  writeFiles(fake, specFiles);
  hook = verify.detectE2EHook({ root: fake });
  assert.equal(hook.available, true);
  assert.equal(hook.skipped, false);
  assert.equal(hook.packageName, '@playwright/test');
  assert.equal(hook.cliPath, path.join(fake, 'node_modules', '@playwright', 'test', 'cli.js'));
  step = verify.defaultRunE2E({ root: fake });
  assert.equal(step.status, 'passed');
  assert.equal(step.required, true);
  assert.equal(step.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(fake, 'e2e-marker.txt'), 'utf8'), 'test');
  fs.writeFileSync(path.join(fake, 'node_modules/@playwright/test/cli.js'), 'process.exit(3);\n');
  step = verify.defaultRunE2E({ root: fake });
  assert.equal(step.status, 'failed');
  assert.equal(step.required, true);
  assert.equal(step.exitCode, 3);
  assert.match(step.summary, /失败/);
});

/* ================================================================== */
/* 4. CLI 集成（verify 内部运行时跳过自调用测试，避免递归）              */
/* ================================================================== */

test('verify CLI：--skip-tests --skip-e2e --json 汇总可通过、JSON 可解析、不调用测试/不监听端口', () => {
  const res = runNode('scripts/verify-page-editor.mjs', ['--skip-tests', '--skip-e2e', '--json']);
  assert.equal(res.status, 0, res.output);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.results.map((r) => r.id), ['tests', 'sw-manifest', 'perf', 'e2e']);
  assert.equal(report.results[0].status, 'skipped');
  assert.equal(report.results[1].status, 'passed');
  assert.equal(report.results[2].status, 'passed');
  assert.equal(report.results[3].status, 'skipped');
  assert.equal(report.skipped, 2);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 0);
  assert.equal(typeof report.durationMs, 'number');
  assert.ok(report.results[1].summary.includes('CACHE_VERSION=v1'));
  assert.ok(report.results[2].perf);
  assert.equal(report.results[2].perf.ok, true);
});

test('verify CLI：默认 E2E 钩子缺失时打印 skipped（本地未安装 Playwright），Phase 6 最终接入且仍成功', () => {
  const res = runNode('scripts/verify-page-editor.mjs', ['--skip-tests']);
  assert.equal(res.status, 0, res.output);
  assert.match(res.stdout, /本地一键校验/);
  assert.match(res.stdout, /skipped（本地未安装 Playwright），Phase 6 最终接入/);
  assert.match(res.stdout, /退出码 0/);
  assert.match(res.stdout, /Service Worker 预缓存清单/);
  assert.match(res.stdout, /前端包体预算/);
});

test('verify CLI：必需项失败（check-sw-manifest/perf 缺失）非零退出，JSON 报告 ok=false', (t) => {
  const emptyRoot = mkTmp(t);
  const res = runNode('scripts/verify-page-editor.mjs', ['--skip-tests', '--skip-e2e', '--json', '--root', emptyRoot]);
  assert.notEqual(res.status, 0);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.results.find((r) => r.id === 'sw-manifest').status, 'failed');
  assert.equal(report.results.find((r) => r.id === 'perf').status, 'failed');
  assert.equal(report.failedRequired, 2);
  assert.equal(report.results.find((r) => r.id === 'tests').status, 'skipped');
  assert.equal(report.results.find((r) => r.id === 'e2e').status, 'skipped');
  const textRes = runNode('scripts/verify-page-editor.mjs', ['--skip-tests', '--skip-e2e', '--root', emptyRoot]);
  assert.notEqual(textRes.status, 0);
  assert.match(textRes.stdout, /失败/);
  assert.match(textRes.stdout, /退出码 1/);
  assert.match(textRes.stdout, /缺失|失败/);
});

/* ================================================================== */
/* 5. package.json / 零第三方依赖约束                                  */
/* ================================================================== */

test('package.json 仅新增 verify/perf 脚本；test/start/engines/dependencies 不变、无 devDependencies/云 CI；脚本零第三方依赖', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.verify, 'node scripts/verify-page-editor.mjs');
  assert.equal(pkg.scripts.perf, 'node scripts/perf-page-editor.mjs');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.equal(pkg.scripts.start, 'node server.mjs');
  assert.equal(pkg.engines.node, '>=18.17.0');
  assert.equal(Object.prototype.hasOwnProperty.call(pkg, 'dependencies'), false, '保持无 dependencies');
  assert.equal(Object.prototype.hasOwnProperty.call(pkg, 'devDependencies'), false, '本阶段不新增 devDependencies');
  assert.equal(fs.existsSync(path.join(ROOT, '.github', 'workflows')), false, '本地托管：不新增云端 CI workflow');

  const perfSource = fs.readFileSync(path.join(ROOT, 'scripts/perf-page-editor.mjs'), 'utf8');
  const verifySource = fs.readFileSync(path.join(ROOT, 'scripts/verify-page-editor.mjs'), 'utf8');
  const importsOf = (src) => [...src.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)]
    .map((m) => m[1] || m[2])
    .filter(Boolean);
  const perfImports = importsOf(perfSource);
  const verifyImports = importsOf(verifySource);
  assert.ok(perfImports.length >= 4);
  assert.ok(perfImports.every((spec) => spec.startsWith('node:')), `perf 仅可使用 node: 内置模块：${perfImports.join(', ')}`);
  assert.ok(verifyImports.every((spec) => spec.startsWith('node:') || spec === './perf-page-editor.mjs'), `verify 仅可使用 node: 与本地 perf 导出：${verifyImports.join(', ')}`);
  assert.equal(/from\s+['"](?:playwright|@playwright\/test|axios|node-fetch)['"]/.test(perfSource + verifySource), false);
  assert.equal(/\bfetch\s*\(/.test(perfSource + verifySource), false, '测量/校验脚本不发起网络请求');
  assert.match(verifySource, /SITEFORGE_VERIFY_INNER/);
  assert.match(verifySource, /skipped（本地未安装 Playwright），Phase 6 最终接入|E2E_MISSING_MESSAGE/);
});
