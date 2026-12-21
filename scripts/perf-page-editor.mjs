#!/usr/bin/env node
/**
 * SiteForge 页面编辑器 · 前端包体测量（Phase 6A，零第三方依赖）。
 *
 * 口径（T10 / 技术方案 §8.7）：
 *  - 使用 node:zlib 的 gzipSync 直接压缩源码字节（默认压缩级别；1 KB = 1024 B）；
 *  - 初始加载集：编辑器视图懒加载桥 `public/js/views/page-editor.js`、`editor.js`、`api.js`、`editor.css`
 *    + `editor.js` 的静态 import 闭包中位于 `public/js/page-editor/` 下的 .js/.css（动态 import 不计入初始，
 *    例如懒加载的 `workspace.js`；后续新增核心模块只要被 editor.js 静态 import 就会自动纳入初始集）；
 *  - 全部编辑器 JS+CSS：视图桥 `public/js/views/page-editor.js` + 递归扫描 `public/js/page-editor/` 下全部
 *    .js/.css（自动纳入 Phase 4B/5B 新增资源；不包含图片/字体、共享的 SiteForge app/icons、HTML 与 Service Worker）；
 *  - 预算：初始 ≤ 120 KB gzip（目标，软预算）；总量 ≤ 300 KB gzip（硬上限）；
 *    超目标 20%（初始 144 KB / 总量 360 KB）告警并记录；总量超 300 KB 硬上限为失败（退出码 1）；
 *    初始超 120 KB 仅告警/记录，不阻塞（T10：超预算 20% 告警并记录，默认不阻塞）。
 *
 * 用法：node scripts/perf-page-editor.mjs [--json] [--root <repoRoot>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PERF_DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');
export const EDITOR_JS_DIR = 'public/js/page-editor';
export const VIEW_BRIDGE = 'public/js/views/page-editor.js';
export const INITIAL_BASE_FILES = Object.freeze([
  VIEW_BRIDGE,
  'public/js/page-editor/editor.js',
  'public/js/page-editor/api.js',
  'public/js/page-editor/editor.css',
]);

export const PERF_BUDGETS = Object.freeze({
  initialTargetKb: 120,
  initialWarnKb: 144, // 120 * 1.2：超目标 20% 告警阈值
  totalHardKb: 300,
  totalWarnKb: 360, // 300 * 1.2：超硬上限 20% 告警阈值（同时仍超硬上限失败）
  warnRatio: 0.2,
});

export const PERF_RULES = Object.freeze({
  unit: '1 KB = 1024 bytes；gzip = zlib.gzipSync(Buffer) 默认压缩级别',
  initial: '视图桥 + editor.js + api.js + editor.css + editor.js 在 public/js/page-editor/ 内的静态 import 闭包（动态 import 不计入）',
  all: 'public/js/views/page-editor.js + public/js/page-editor/**/*.{js,css}（自动纳入后续新增资源；不含图片/字体/HTML/SW）',
  budgets: '初始 ≤120 KB 目标；总量 ≤300 KB 硬上限；初始 >144 KB 或总量 >360 KB 触发超 20% 告警；总量超 300 KB 失败',
});

const round2 = (value) => Math.round(value * 100) / 100;
const bytesToKb = (bytes) => round2(Number(bytes) / 1024);

function isJsOrCss(rel) {
  return /\.(?:m?js|css)$/i.test(rel);
}

function toPosixRel(root, abs) {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** 纯预算评估：供 CLI 与单元测试复用（不依赖文件系统） */
export function evaluateEditorBudget({ initialBytes = 0, totalBytes = 0 } = {}) {
  const initial = Number(initialBytes);
  const total = Number(totalBytes);
  if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(total) || total < 0) {
    return {
      ok: false,
      initial: { bytes: initial, kb: bytesToKb(Number.isFinite(initial) ? initial : 0), status: 'invalid' },
      all: { bytes: total, kb: bytesToKb(Number.isFinite(total) ? total : 0), status: 'invalid' },
      warnings: [],
      failures: ['包体字节数必须是非负有限数值'],
    };
  }
  const initialTargetBytes = PERF_BUDGETS.initialTargetKb * 1024;
  const initialWarnBytes = PERF_BUDGETS.initialWarnKb * 1024;
  const totalHardBytes = PERF_BUDGETS.totalHardKb * 1024;
  const totalWarnBytes = PERF_BUDGETS.totalWarnKb * 1024;

  const initialOverTarget = initial > initialTargetBytes;
  const initialOverTarget20 = initial > initialWarnBytes;
  const totalOverHard = total > totalHardBytes;
  const totalOverWarn20 = total > totalWarnBytes;

  const warnings = [];
  const failures = [];
  if (initialOverTarget) {
    warnings.push(`初始加载集 ${bytesToKb(initial)} KB 超过 T10 目标 ${PERF_BUDGETS.initialTargetKb} KB（告警并记录，默认不阻塞）`);
  }
  if (initialOverTarget20) {
    warnings.push(`初始加载集 ${bytesToKb(initial)} KB 超过目标 20%（告警阈值 ${PERF_BUDGETS.initialWarnKb} KB）`);
  }
  if (totalOverHard) {
    failures.push(`全部编辑器 JS+CSS 总量 ${bytesToKb(total)} KB 超过 T10 硬上限 ${PERF_BUDGETS.totalHardKb} KB`);
  }
  if (totalOverWarn20) {
    warnings.push(`全部编辑器 JS+CSS 总量 ${bytesToKb(total)} KB 超过硬上限 20%（告警阈值 ${PERF_BUDGETS.totalWarnKb} KB）`);
  }

  const initialStatus = initialOverTarget20 ? 'over-target-20' : (initialOverTarget ? 'over-target' : 'within-target');
  const allStatus = totalOverHard ? 'over-hard-limit' : (totalOverWarn20 ? 'over-warn' : 'within-budget');

  return {
    ok: failures.length === 0,
    initial: {
      bytes: initial,
      kb: bytesToKb(initial),
      targetKb: PERF_BUDGETS.initialTargetKb,
      warnKb: PERF_BUDGETS.initialWarnKb,
      withinTarget: !initialOverTarget,
      overTarget: initialOverTarget,
      overTarget20: initialOverTarget20,
      status: initialStatus,
    },
    all: {
      bytes: total,
      kb: bytesToKb(total),
      hardLimitKb: PERF_BUDGETS.totalHardKb,
      warnKb: PERF_BUDGETS.totalWarnKb,
      withinHardLimit: !totalOverHard,
      overHardLimit: totalOverHard,
      overWarn20: totalOverWarn20,
      status: allStatus,
    },
    warnings,
    failures,
  };
}

function stripJsComments(text) {
  return String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** 提取 JS 文件中的静态 import/export-from specifier（动态 import() 不计入初始闭包） */
export function extractStaticImportSpecifiers(jsText) {
  const clean = stripJsComments(jsText);
  const specs = [];
  const re = /(?:^|[;\n])\s*(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(clean))) {
    if (!specs.includes(m[1])) specs.push(m[1]);
  }
  return specs;
}

function resolveEditorRelativeImport(fromRel, spec) {
  if (typeof spec !== 'string' || !spec) return null;
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  if (!resolved.startsWith(`${EDITOR_JS_DIR}/`)) return null; // 共享文件（如 ../icons.js）不计入编辑器资产
  if (!isJsOrCss(resolved)) return null;
  return resolved;
}

function listEditorDirFiles(absDir) {
  const out = [];
  const walk = (dir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), rel);
        continue;
      }
      if (entry.isFile() && isJsOrCss(entry.name)) out.push(rel);
    }
  };
  walk(absDir, '');
  return out;
}

/** 返回编辑器资产路径集合（相对 root 的 POSIX 路径）；missing 记录缺失的必需文件/目录 */
export function discoverEditorAssets({ root = PERF_DEFAULT_ROOT } = {}) {
  const resolvedRoot = path.resolve(String(root));
  const missing = [];
  const addMissing = (rel) => { if (!missing.includes(rel)) missing.push(rel); };
  const fileExists = (rel) => {
    try { return fs.statSync(path.join(resolvedRoot, rel)).isFile(); } catch { return false; }
  };

  // 全部编辑器 JS+CSS：视图桥 + public/js/page-editor/**/*.{js,css}
  const allSet = new Set();
  if (fileExists(VIEW_BRIDGE)) allSet.add(VIEW_BRIDGE);
  else addMissing(VIEW_BRIDGE);
  const editorDirAbs = path.join(resolvedRoot, ...EDITOR_JS_DIR.split('/'));
  let editorDirOk = false;
  try { editorDirOk = fs.statSync(editorDirAbs).isDirectory(); } catch { editorDirOk = false; }
  if (!editorDirOk) {
    addMissing(EDITOR_JS_DIR);
  } else {
    const files = listEditorDirFiles(editorDirAbs);
    for (const rel of files) allSet.add(`${EDITOR_JS_DIR}/${rel}`);
    if (files.length === 0) addMissing(`${EDITOR_JS_DIR}/*.{js,css}`);
  }

  // 初始加载集：显式基础集 + editor.js 静态 import 闭包（仅限 public/js/page-editor/）
  const initialSet = new Set();
  const queue = [];
  for (const rel of INITIAL_BASE_FILES) {
    if (!fileExists(rel)) {
      addMissing(rel);
      continue;
    }
    initialSet.add(rel);
    if (rel.endsWith('.js')) queue.push(rel);
  }
  const visited = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    let source;
    try {
      source = fs.readFileSync(path.join(resolvedRoot, ...current.split('/')), 'utf8');
    } catch {
      addMissing(current);
      continue;
    }
    for (const spec of extractStaticImportSpecifiers(source)) {
      const resolved = resolveEditorRelativeImport(current, spec);
      if (!resolved) continue;
      if (!fileExists(resolved)) {
        addMissing(resolved);
        continue;
      }
      initialSet.add(resolved);
      allSet.add(resolved);
      if (resolved.endsWith('.js') && !visited.has(resolved)) queue.push(resolved);
    }
  }

  // 初始集文件始终属于全部集合
  for (const rel of initialSet) allSet.add(rel);
  const initialFiles = [...initialSet].filter((rel) => fileExists(rel)).sort();
  const allFiles = [...allSet].filter((rel) => fileExists(rel)).sort();
  return { root: resolvedRoot, initialFiles, allFiles, missing: missing.sort() };
}

export function formatPerfText(report) {
  const lines = [];
  lines.push('SiteForge 页面编辑器 · 前端包体测量（gzip，1 KB = 1024 B）');
  lines.push('='.repeat(88));
  lines.push(`资产规则：初始=${PERF_RULES.initial}`);
  lines.push(`          全部=${PERF_RULES.all}`);
  lines.push(`          预算=${PERF_RULES.budgets}`);
  lines.push('');
  if (report.missing && report.missing.length) {
    lines.push(`缺失文件/目录（${report.missing.length} 项）：`);
    for (const rel of report.missing) lines.push(`  - ${rel}`);
    lines.push('');
  }
  const initialStatusText = !report.initial || report.initial.fileCount === 0
    ? '失败（无资产）'
    : report.initial.overTarget20
      ? `告警：超目标 20%（>${PERF_BUDGETS.initialWarnKb} KB）`
      : report.initial.overTarget
        ? `告警：超目标（>${PERF_BUDGETS.initialTargetKb} KB）`
        : `通过：≤${PERF_BUDGETS.initialTargetKb} KB 目标`;
  const allStatusText = !report.all || report.all.fileCount === 0
    ? '失败（无资产）'
    : report.all.overHardLimit
      ? `失败：超硬上限 ${PERF_BUDGETS.totalHardKb} KB`
      : report.all.overWarn20
        ? `告警：超硬上限 20%（>${PERF_BUDGETS.totalWarnKb} KB）`
        : `通过：≤${PERF_BUDGETS.totalHardKb} KB 硬上限`;
  const missingPrefix = report.missing && report.missing.length ? '失败（存在缺失资产）；' : '';
  lines.push('预算汇总：');
  lines.push('集合                  文件数  原始字节   gzip 字节   gzip KB    预算/状态');
  lines.push(`初始加载集            ${String(report.initial?.fileCount ?? 0).padEnd(7)} ${String(report.initial?.rawBytes ?? 0).padEnd(10)} ${String(report.initial?.gzipBytes ?? 0).padEnd(11)} ${String(report.initial?.kb ?? 0).padEnd(9)} KB  ${missingPrefix}${initialStatusText}`);
  lines.push(`全部编辑器 JS+CSS     ${String(report.all?.fileCount ?? 0).padEnd(7)} ${String(report.all?.rawBytes ?? 0).padEnd(10)} ${String(report.all?.gzipBytes ?? 0).padEnd(11)} ${String(report.all?.kb ?? 0).padEnd(9)} KB  ${missingPrefix}${allStatusText}`);
  lines.push('');
  lines.push('文件明细（是否计入初始加载集）：');
  lines.push('文件                                              集合        原始字节   gzip 字节   gzip KB');
  const rows = (report.all?.rows || []).map((row) => ({ ...row }));
  const allFilesSet = new Set(report.all?.files || []);
  for (const row of rows) {
    const inInitial = report.initial?.files?.includes(row.file);
    lines.push(`${('  ' + row.file).padEnd(50)} ${(inInitial ? '初始+总量' : '仅总量').padEnd(11)} ${String(row.rawBytes).padEnd(10)} ${String(row.gzipBytes).padEnd(11)} ${row.kb} KB`);
  }
  // 理论上不应出现：初始文件未出现在 all 明细中
  for (const file of report.initial?.files || []) {
    if (!allFilesSet.has(file)) {
      lines.push(`  (仅初始) ${file}`);
    }
  }
  if (report.warnings && report.warnings.length) {
    lines.push('');
    lines.push('告警：');
    for (const w of report.warnings) lines.push(`  - ${w}`);
  }
  if (report.failures && report.failures.length) {
    lines.push('');
    lines.push('失败：');
    for (const f of report.failures) lines.push(`  - ${f}`);
  }
  lines.push('');
  lines.push(`结果：${report.ok ? '通过' : '失败'}（初始 ${report.initial?.kb ?? 0} KB / 总量 ${report.all?.kb ?? 0} KB；目标 ${PERF_BUDGETS.initialTargetKb} KB，硬上限 ${PERF_BUDGETS.totalHardKb} KB）`);
  return lines.join('\n');
}

/** 同步测量并返回结构化报告（供 CLI 与 verify 脚本复用） */
export function measureEditorAssets({ root = PERF_DEFAULT_ROOT } = {}) {
  const resolvedRoot = path.resolve(String(root));
  const discovery = discoverEditorAssets({ root: resolvedRoot });
  const missing = [...discovery.missing];
  const assetFailures = [];
  const measureFile = (rel) => {
    const abs = path.join(resolvedRoot, ...rel.split('/'));
    try {
      const buffer = fs.readFileSync(abs);
      const gzipBytes = zlib.gzipSync(buffer).length;
      return { file: rel, rawBytes: buffer.length, gzipBytes, kb: bytesToKb(gzipBytes) };
    } catch (e) {
      if (!missing.includes(rel)) missing.push(rel);
      assetFailures.push(`无法读取文件 ${rel}：${e?.message || e}`);
      return null;
    }
  };
  const initialRows = [];
  for (const rel of discovery.initialFiles) {
    const row = measureFile(rel);
    if (row) initialRows.push(row);
  }
  const allRows = [];
  for (const rel of discovery.allFiles) {
    const row = measureFile(rel);
    if (row) allRows.push(row);
  }
  const sum = (rows, key) => rows.reduce((acc, row) => acc + row[key], 0);
  const initial = {
    files: initialRows.map((row) => row.file),
    rows: initialRows,
    fileCount: initialRows.length,
    rawBytes: sum(initialRows, 'rawBytes'),
    gzipBytes: sum(initialRows, 'gzipBytes'),
    kb: 0,
    targetKb: PERF_BUDGETS.initialTargetKb,
    warnKb: PERF_BUDGETS.initialWarnKb,
  };
  const all = {
    files: allRows.map((row) => row.file),
    rows: allRows,
    fileCount: allRows.length,
    rawBytes: sum(allRows, 'rawBytes'),
    gzipBytes: sum(allRows, 'gzipBytes'),
    kb: 0,
    hardLimitKb: PERF_BUDGETS.totalHardKb,
    warnKb: PERF_BUDGETS.totalWarnKb,
  };
  const budget = evaluateEditorBudget({ initialBytes: initial.gzipBytes, totalBytes: all.gzipBytes });
  initial.kb = bytesToKb(initial.gzipBytes);
  initial.rawKb = bytesToKb(initial.rawBytes);
  initial.withinTarget = budget.initial.withinTarget;
  initial.overTarget = budget.initial.overTarget;
  initial.overTarget20 = budget.initial.overTarget20;
  initial.status = budget.initial.status;
  all.kb = bytesToKb(all.gzipBytes);
  all.rawKb = bytesToKb(all.rawBytes);
  all.withinHardLimit = budget.all.withinHardLimit;
  all.overHardLimit = budget.all.overHardLimit;
  all.overWarn20 = budget.all.overWarn20;
  all.status = budget.all.status;
  for (const rel of missing) {
    const msg = `缺少必要资产：${rel}`;
    if (!assetFailures.includes(msg)) assetFailures.push(msg);
  }
  if (initialRows.length === 0 && !missing.includes('初始加载集为空')) {
    // 专项提示，便于定位空资产/缺失
    assetFailures.push('初始加载集为空：未找到任何可测量的编辑器资产');
  }
  if (allRows.length === 0) {
    assetFailures.push('全部编辑器 JS+CSS 为空：未找到任何可测量的编辑器资产');
  }
  const failures = [...assetFailures, ...budget.failures];
  const warnings = [...budget.warnings];
  const ok = failures.length === 0;
  return {
    ok,
    root: resolvedRoot,
    rules: PERF_RULES,
    budgets: PERF_BUDGETS,
    budget: PERF_BUDGETS,
    missing: [...missing].sort(),
    initial,
    all,
    // 常用别名（全部编辑器 JS+CSS 总量 / 顶层 KB），便于消费 JSON 的工具直接读取
    total: all,
    initialKb: initial.kb,
    totalKb: all.kb,
    warnings,
    failures,
    initialRows,
    allRows,
  };
}

export function parsePerfArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const options = { json: false, help: false, root: PERF_DEFAULT_ROOT };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') options.json = true;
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

export function runPerfCli(argv = [], { stdout = process.stdout, stderr = process.stderr } = {}) {
  const options = parsePerfArgs(argv);
  if (options.error) {
    stderr.write(`[perf-page-editor] ${options.error}\n`);
    return 2;
  }
  if (options.help) {
    stdout.write('用法：node scripts/perf-page-editor.mjs [--json] [--root <repoRoot>]\n');
    return 0;
  }
  const report = measureEditorAssets({ root: options.root });
  if (options.json) {
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    stdout.write(`${formatPerfText(report)}\n`);
    if (!report.ok) stderr.write('[perf-page-editor] 包体测量失败：存在缺失文件或超出 T10 硬上限\n');
  }
  return report.ok ? 0 : 1;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const scriptPath = path.resolve(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath.toLowerCase() === scriptPath.toLowerCase()) {
  process.exitCode = runPerfCli(process.argv.slice(2));
}
