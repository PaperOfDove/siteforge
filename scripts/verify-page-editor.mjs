#!/usr/bin/env node
/**
 * SiteForge 页面编辑器 · 本地一键校验（Phase 6A，零第三方依赖）。
 *
 * 按 NFR-QA-03（本地托管场景的 `npm run verify` 等价）依次执行：
 *  1) Node 测试套件：`process.execPath --test`（与 `npm test` 等价；子进程带 SITEFORGE_VERIFY_INNER=1，
 *     测试可据此跳过会再次启动 verify 的自调用集成测试，避免递归）；
 *  2) Service Worker 预缓存清单校验：子进程运行 scripts/check-sw-manifest.mjs；
 *  3) 前端包体测量：复用 scripts/perf-page-editor.mjs 的导出函数（zlib.gzipSync，T10 预算）；
 *  4) 可选浏览器 E2E 钩子：仅当本地已有 Playwright 且 tests/e2e 存在时运行（不联网、不安装）；
 *     缺失时明确标记 skipped（本地未安装 Playwright），Phase 6 最终接入，不视为失败。
 *
 * 任一必需项失败 → 退出码 1；支持 --skip-tests / --skip-e2e / --json / --root。
 * 不修改任何项目文件，不监听端口（除子测试自带的临时本地服务外）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { measureEditorAssets, PERF_BUDGETS } from './perf-page-editor.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const VERIFY_DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');
export const VERIFY_INNER_ENV = 'SITEFORGE_VERIFY_INNER';
export const VERIFY_STEP_IDS = Object.freeze(['tests', 'sw-manifest', 'perf', 'e2e']);

const roundMs = (ms) => Math.round(Number(ms) * 10) / 10;

export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '0 ms';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

export function parseVerifyArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const options = {
    root: VERIFY_DEFAULT_ROOT,
    skipTests: false,
    skipE2e: false,
    skipSwManifest: false,
    skipPerf: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--skip-tests') options.skipTests = true;
    else if (arg === '--skip-e2e') options.skipE2e = true;
    else if (arg === '--skip-sw-manifest' || arg === '--skip-sw') options.skipSwManifest = true;
    else if (arg === '--skip-perf') options.skipPerf = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--root' || arg === '-r') {
      if (!args[i + 1]) return { ...options, error: '--root 需要一个目录参数' };
      options.root = path.resolve(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      options.root = path.resolve(arg.slice('--root='.length));
    }
  }
  return options;
}

/** 测试子进程环境：显式标记 verify 内部运行，供测试跳过自调用集成测试以避免递归 */
export function buildVerifyTestEnv(baseEnv = process.env) {
  return { ...baseEnv, [VERIFY_INNER_ENV]: '1' };
}

function tailText(text, maxLines = 35, maxChars = 6000) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trimEnd();
  if (!raw) return '';
  const lines = raw.split('\n');
  let tail = lines.slice(Math.max(0, lines.length - maxLines)).join('\n');
  if (tail.length > maxChars) tail = tail.slice(tail.length - maxChars);
  return tail;
}

function spawnNodeStep({ args, cwd, env = process.env }) {
  const started = performance.now();
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const durationMs = roundMs(performance.now() - started);
  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  const exitCode = typeof result.status === 'number' ? result.status : 1;
  const error = result.error ? String(result.error.message || result.error) : '';
  return {
    exitCode,
    ok: !result.error && result.status === 0,
    signal: result.signal || null,
    stdout,
    stderr,
    error,
    durationMs,
  };
}

function normalizeStepResult(id, name, raw, elapsedMs, fallbackRequired = true) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const status = ['passed', 'failed', 'skipped'].includes(source.status)
    ? source.status
    : (source.exitCode === 0 || source.ok === true ? 'passed' : 'failed');
  const required = source.required !== undefined
    ? Boolean(source.required)
    : (status === 'skipped' ? false : fallbackRequired);
  const exitCode = typeof source.exitCode === 'number'
    ? source.exitCode
    : (status === 'failed' ? 1 : 0);
  return {
    id,
    name,
    status,
    required,
    exitCode,
    durationMs: Number.isFinite(source.durationMs) ? roundMs(source.durationMs) : roundMs(elapsedMs),
    summary: String(source.summary || ''),
    message: String(source.message || source.error || ''),
    warnings: Array.isArray(source.warnings) ? source.warnings.map(String) : [],
    outputTail: String(source.outputTail || ''),
    ...(source.perf ? { perf: source.perf } : {}),
  };
}

/** 汇总步骤结果：仅必需项失败导致非零退出；skipped 不视为失败 */
export function summarizeVerifyResults(results = []) {
  const list = Array.isArray(results) ? results : [];
  const passed = list.filter((r) => r && r.status === 'passed');
  const failed = list.filter((r) => r && r.status === 'failed');
  const failedRequired = failed.filter((r) => r.required !== false);
  const skipped = list.filter((r) => r && r.status === 'skipped');
  const invalid = list.filter((r) => !r || !['passed', 'failed', 'skipped'].includes(r.status));
  const ok = failedRequired.length === 0 && invalid.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    total: list.length,
    passed: passed.length,
    failed: failed.length,
    failedRequired: failedRequired.length,
    skipped: skipped.length,
    invalid: invalid.length,
  };
}

/* ------------------------------------------------------------------ */
/* 默认步骤实现                                                        */
/* ------------------------------------------------------------------ */

export function defaultRunTests({ root = VERIFY_DEFAULT_ROOT } = {}) {
  const child = spawnNodeStep({
    args: ['--test'],
    cwd: path.resolve(String(root)),
    env: buildVerifyTestEnv(process.env),
  });
  const tests = Number((child.stdout.match(/^# tests (\d+)/m) || [])[1]);
  const pass = Number((child.stdout.match(/^# pass (\d+)/m) || [])[1]);
  const fail = Number((child.stdout.match(/^# fail (\d+)/m) || [])[1]);
  const skipped = Number((child.stdout.match(/^# skipped (\d+)/m) || [])[1]);
  const hasCounts = Number.isFinite(tests) && Number.isFinite(pass) && Number.isFinite(fail);
  const summary = hasCounts
    ? `${tests} 项测试（通过 ${pass}，失败 ${fail}${Number.isFinite(skipped) && skipped > 0 ? `，跳过 ${skipped}` : ''}）`
    : (child.ok ? 'Node 测试套件通过' : 'Node 测试套件失败');
  const warnings = [];
  if (Number.isFinite(skipped) && skipped > 0) {
    warnings.push(`verify 内部运行：${skipped} 项测试被跳过（SITEFORGE_VERIFY_INNER=1，用于避免自调用递归）`);
  }
  return {
    status: child.ok ? 'passed' : 'failed',
    required: true,
    exitCode: child.exitCode,
    durationMs: child.durationMs,
    summary,
    message: child.ok ? '' : (child.error || `Node 测试失败（退出码 ${child.exitCode}）`),
    warnings,
    outputTail: child.ok ? '' : tailText(`${child.stdout}\n${child.stderr}`),
  };
}

export function defaultRunSwManifest({ root = VERIFY_DEFAULT_ROOT } = {}) {
  const scriptPath = path.join(SCRIPT_DIR, 'check-sw-manifest.mjs');
  const child = spawnNodeStep({
    args: [scriptPath, '--root', path.resolve(String(root))],
    cwd: path.resolve(String(root)),
    env: process.env,
  });
  const firstLine = (child.stdout.split(/\r?\n/).find((line) => line.trim()) || '').trim();
  const ok = child.ok;
  let summary = firstLine.replace(/^\[check-sw-manifest\]\s*/, '');
  if (!summary) summary = ok ? '预缓存清单校验通过' : '预缓存清单校验失败';
  return {
    status: ok ? 'passed' : 'failed',
    required: true,
    exitCode: child.exitCode,
    durationMs: child.durationMs,
    summary,
    message: ok ? '' : (child.error || `check-sw-manifest 失败（退出码 ${child.exitCode}）`),
    warnings: [],
    outputTail: ok ? '' : tailText(`${child.stdout}\n${child.stderr}`),
  };
}

export function defaultRunPerf({ root = VERIFY_DEFAULT_ROOT } = {}) {
  const started = performance.now();
  let report;
  try {
    report = measureEditorAssets({ root });
  } catch (e) {
    return {
      status: 'failed',
      required: true,
      exitCode: 1,
      durationMs: roundMs(performance.now() - started),
      summary: '前端包体测量异常',
      message: String(e?.message || e),
      warnings: [],
      outputTail: tailText(e?.stack || String(e)),
    };
  }
  const durationMs = roundMs(performance.now() - started);
  const warnings = [...(report.warnings || [])];
  if (report.missing && report.missing.length) {
    warnings.unshift(...report.missing.map((rel) => `缺失资产：${rel}`));
  }
  const summary = report.ok
    ? `初始 ${report.initial.kb} KB / 全部编辑器 JS+CSS ${report.all.kb} KB（目标 ${PERF_BUDGETS.initialTargetKb} KB，硬上限 ${PERF_BUDGETS.totalHardKb} KB）${warnings.length ? `；告警 ${warnings.length} 条` : ''}`
    : `初始 ${report.initial.kb} KB / 总量 ${report.all.kb} KB；${(report.failures || []).join('；') || '包体测量失败'}`;
  return {
    status: report.ok ? 'passed' : 'failed',
    required: true,
    exitCode: report.ok ? 0 : 1,
    durationMs,
    summary,
    message: report.ok ? '' : `前端包体测量失败：${(report.failures || []).join('；') || '未通过 T10 预算'}`,
    warnings,
    outputTail: report.ok ? '' : tailText([...(report.failures || []), ...(report.missing || []).map((x) => `缺失：${x}`)].join('\n')),
    perf: report,
  };
}

/* ------------------------------------------------------------------ */
/* 可选 E2E / Playwright 钩子                                          */
/* ------------------------------------------------------------------ */

function directoryExists(abs) {
  try { return fs.statSync(abs).isDirectory(); } catch { return false; }
}

function fileExists(abs) {
  try { return fs.statSync(abs).isFile(); } catch { return false; }
}

export function findLocalPlaywright(root = VERIFY_DEFAULT_ROOT) {
  const base = path.resolve(String(root));
  const candidates = [
    { packageName: '@playwright/test', cliRel: 'node_modules/@playwright/test/cli.js', pkgRel: 'node_modules/@playwright/test/package.json' },
    { packageName: 'playwright', cliRel: 'node_modules/playwright/cli.js', pkgRel: 'node_modules/playwright/package.json' },
  ];
  for (const candidate of candidates) {
    const pkgPath = path.join(base, ...candidate.pkgRel.split('/'));
    const cliPath = path.join(base, ...candidate.cliRel.split('/'));
    if (fileExists(pkgPath) && fileExists(cliPath)) {
      return { available: true, packageName: candidate.packageName, cliPath };
    }
  }
  return { available: false, packageName: '', cliPath: '' };
}

const E2E_MISSING_MESSAGE = 'skipped（本地未安装 Playwright），Phase 6 最终接入';
const E2E_SKIP_FLAG_MESSAGE = 'skipped（--skip-e2e 指定），Phase 6 最终接入';

/** 检测 E2E 钩子可用性（只读，不联网、不安装） */
export function detectE2EHook({ root = VERIFY_DEFAULT_ROOT, skipE2e = false } = {}) {
  const base = path.resolve(String(root));
  if (skipE2e) {
    return { available: false, skipped: true, reason: 'SKIPPED_BY_FLAG', message: E2E_SKIP_FLAG_MESSAGE };
  }
  const hasE2eDir = directoryExists(path.join(base, 'tests', 'e2e'));
  const playwright = findLocalPlaywright(base);
  if (!hasE2eDir && !playwright.available) {
    return {
      available: false,
      skipped: true,
      reason: 'NO_E2E_TESTS_AND_NO_PLAYWRIGHT',
      message: E2E_MISSING_MESSAGE,
      hasE2eDir: false,
      playwright: false,
    };
  }
  if (!hasE2eDir) {
    return {
      available: false,
      skipped: true,
      reason: 'NO_E2E_TESTS',
      message: 'skipped（缺少 tests/e2e），Phase 6 最终接入',
      hasE2eDir: false,
      playwright: true,
    };
  }
  if (!playwright.available) {
    return {
      available: false,
      skipped: true,
      reason: 'NO_PLAYWRIGHT',
      message: E2E_MISSING_MESSAGE,
      hasE2eDir: true,
      playwright: false,
    };
  }
  return {
    available: true,
    skipped: false,
    reason: '',
    message: `检测到本地 Playwright（${playwright.packageName}）与 tests/e2e`,
    hasE2eDir: true,
    playwright: true,
    packageName: playwright.packageName,
    cliPath: playwright.cliPath,
  };
}

export function defaultRunE2E({ root = VERIFY_DEFAULT_ROOT, skipE2e = false } = {}) {
  const hook = detectE2EHook({ root, skipE2e });
  if (!hook.available) {
    return {
      status: 'skipped',
      required: false,
      exitCode: 0,
      durationMs: 0,
      summary: hook.message,
      message: hook.message,
      warnings: [],
      outputTail: '',
    };
  }
  const base = path.resolve(String(root));
  const started = performance.now();
  const child = spawnNodeStep({
    args: [hook.cliPath, 'test'],
    cwd: base,
    env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', CI: '1' },
  });
  const durationMs = roundMs(performance.now() - started);
  return {
    status: child.ok ? 'passed' : 'failed',
    required: true,
    exitCode: child.exitCode,
    durationMs,
    summary: child.ok ? `Playwright E2E 通过（${hook.packageName}）` : `Playwright E2E 失败（退出码 ${child.exitCode}）`,
    message: child.ok ? '' : (child.error || '浏览器 E2E 失败'),
    warnings: [],
    outputTail: child.ok ? '' : tailText(`${child.stdout}\n${child.stderr}`),
  };
}

/* ------------------------------------------------------------------ */
/* 编排与输出                                                          */
/* ------------------------------------------------------------------ */

export async function runVerify(options = {}, hooks = {}) {
  const started = performance.now();
  const root = path.resolve(String(options.root || VERIFY_DEFAULT_ROOT));
  const normalized = {
    root,
    skipTests: Boolean(options.skipTests),
    skipE2e: Boolean(options.skipE2e),
    skipSwManifest: Boolean(options.skipSwManifest),
    skipPerf: Boolean(options.skipPerf),
  };
  const definitions = [
    {
      id: 'tests',
      name: 'Node 测试套件',
      skipped: normalized.skipTests,
      skipMessage: 'skipped（--skip-tests 指定）',
      run: typeof hooks.runTests === 'function' ? hooks.runTests : defaultRunTests,
      fallbackRequired: true,
    },
    {
      id: 'sw-manifest',
      name: 'Service Worker 预缓存清单',
      skipped: normalized.skipSwManifest,
      skipMessage: 'skipped（--skip-sw-manifest 指定）',
      run: typeof hooks.runSwManifest === 'function' ? hooks.runSwManifest : defaultRunSwManifest,
      fallbackRequired: true,
    },
    {
      id: 'perf',
      name: '前端包体预算（gzip）',
      skipped: normalized.skipPerf,
      skipMessage: 'skipped（--skip-perf 指定）',
      run: typeof hooks.runPerf === 'function' ? hooks.runPerf : defaultRunPerf,
      fallbackRequired: true,
    },
    {
      id: 'e2e',
      name: '浏览器 E2E（可选钩子）',
      skipped: normalized.skipE2e,
      skipMessage: E2E_SKIP_FLAG_MESSAGE,
      run: typeof hooks.runE2E === 'function' ? hooks.runE2E : defaultRunE2E,
      fallbackRequired: true,
    },
  ];
  const results = [];
  for (const def of definitions) {
    if (def.skipped) {
      results.push(normalizeStepResult(def.id, def.name, {
        status: 'skipped',
        required: false,
        exitCode: 0,
        durationMs: 0,
        summary: def.skipMessage,
        message: def.skipMessage,
      }, 0, false));
      continue;
    }
    const stepStarted = performance.now();
    let raw;
    try {
      raw = await def.run({ root, options: normalized });
    } catch (e) {
      raw = {
        status: 'failed',
        required: def.fallbackRequired,
        exitCode: 1,
        summary: `${def.name}执行异常`,
        message: String(e?.message || e),
        outputTail: tailText(e?.stack || String(e)),
      };
    }
    const elapsed = performance.now() - stepStarted;
    results.push(normalizeStepResult(def.id, def.name, raw, elapsed, def.fallbackRequired));
  }
  const summary = summarizeVerifyResults(results);
  const warnings = results.flatMap((r) => r.warnings || []);
  const durationMs = roundMs(performance.now() - started);
  return {
    ok: summary.ok,
    exitCode: summary.exitCode,
    durationMs,
    root,
    options: normalized,
    total: summary.total,
    passed: summary.passed,
    failed: summary.failed,
    failedRequired: summary.failedRequired,
    skipped: summary.skipped,
    warnings,
    results,
  };
}

export function formatVerifyText(report) {
  const lines = [];
  lines.push('SiteForge 页面编辑器 · 本地一键校验（npm run verify 等价）');
  lines.push('='.repeat(72));
  const results = report.results || [];
  for (let i = 0; i < results.length; i += 1) {
    const step = results[i];
    const label = step.status === 'passed' ? '通过' : (step.status === 'failed' ? '失败' : '跳过');
    const extra = [];
    if (step.status === 'skipped') extra.push('skipped');
    if (step.summary) extra.push(step.summary);
    if (step.message && step.message !== step.summary) extra.push(step.message);
    const exitText = `退出码=${step.exitCode}${step.status === 'skipped' ? '（skipped）' : ''}`;
    lines.push(`[${i + 1}/${results.length}] ${step.name} ... ${label}（耗时 ${formatDuration(step.durationMs)}，${exitText}）`);
    if (extra.length) lines.push(`      ${extra.join(' · ')}`);
    if (step.status === 'failed' && step.outputTail) {
      lines.push('      --- 输出尾部 ---');
      for (const line of String(step.outputTail).split('\n')) lines.push(`      ${line}`);
    }
  }
  lines.push('-'.repeat(72));
  lines.push(`结果：${report.ok ? '通过' : '失败'} · 通过 ${report.passed} / 失败 ${report.failed} / 跳过 ${report.skipped} · 总耗时 ${formatDuration(report.durationMs)} · 退出码 ${report.exitCode}`);
  if (report.warnings && report.warnings.length) {
    lines.push('告警：');
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join('\n');
}

export async function runVerifyCli(argv = [], { stdout = process.stdout, stderr = process.stderr, hooks = {} } = {}) {
  const options = parseVerifyArgs(argv);
  if (options.error) {
    stderr.write(`[verify-page-editor] ${options.error}\n`);
    return 2;
  }
  if (options.help) {
    stdout.write('用法：node scripts/verify-page-editor.mjs [--skip-tests] [--skip-e2e] [--skip-sw-manifest] [--skip-perf] [--json] [--root <repoRoot>]\n');
    return 0;
  }
  const report = await runVerify(options, hooks);
  if (options.json) {
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    stdout.write(`${formatVerifyText(report)}\n`);
  }
  return report.exitCode;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const scriptPath = path.resolve(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath.toLowerCase() === scriptPath.toLowerCase()) {
  const code = await runVerifyCli(process.argv.slice(2));
  process.exitCode = code;
}
