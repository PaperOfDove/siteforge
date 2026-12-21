/**
 * 页面编辑器 · 行级差异（纯逻辑，无 DOM 依赖）。
 *
 * 语义：
 *  - 按逻辑行比较（CRLF / LF / CR 统一视为换行符，行内容不含换行）；行尾换行与 EOL 风格变化单独标记。
 *  - 空文件 0 行；末尾换行不产生额外空行；`"a\n"` 与 `"a"` 的唯一差异是 trailingNewlineChanged。
 *  - Myers O((N+M)D) 最短编辑脚本；超大输入（n*m > 4e6）降级为整块删除+插入，避免内存爆炸。
 */
import { detectEolInfo } from './source-model.js';

/** 拆分为逻辑行；返回 { lines, trailingNewline, eol, mixed } */
export function splitLines(text) {
  const src = String(text ?? '');
  if (src === '') return { lines: [], trailingNewline: false, eol: 'none', mixed: false };
  const info = detectEolInfo(src);
  const lines = src.split(/\r\n|\n|\r/);
  let trailingNewline = false;
  if (lines.length && lines[lines.length - 1] === '') {
    trailingNewline = true;
    lines.pop();
  }
  const eol = info.mixed ? 'mixed' : (info.eol === '\r\n' ? 'crlf' : 'lf');
  return { lines, trailingNewline, eol, mixed: info.mixed };
}

const MAX_DP_CELLS = 4_000_000;

function myersDiff(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ type: 'insert', line }));
  if (m === 0) return a.map((line) => ({ type: 'delete', line }));
  if (n * m > MAX_DP_CELLS) {
    return [
      ...a.map((line) => ({ type: 'delete', line })),
      ...b.map((line) => ({ type: 'insert', line })),
    ];
  }
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace = [];
  let finalD = 0;
  outer: for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) { finalD = d; break outer; }
    }
  }
  const ops = [];
  let x = n;
  let y = m;
  for (let d = finalD; d > 0; d -= 1) {
    const vPrev = trace[d];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && vPrev[offset + k - 1] < vPrev[offset + k + 1])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vPrev[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ type: 'equal', line: a[x] });
    }
    if (x === prevX) {
      y -= 1;
      ops.push({ type: 'insert', line: b[y] });
    } else {
      x -= 1;
      ops.push({ type: 'delete', line: a[x] });
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    ops.push({ type: 'equal', line: a[x] });
  }
  ops.reverse();
  return ops;
}

/** 对两个行数组做 diff（公共前后缀先剥离，减少 Myers 输入规模） */
export function diffLineArrays(aLines, bLines) {
  const a = Array.isArray(aLines) ? aLines.map(String) : [];
  const b = Array.isArray(bLines) ? bLines.map(String) : [];
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > prefix && endB > prefix && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const midOps = myersDiff(a.slice(prefix, endA), b.slice(prefix, endB));
  const ops = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'equal', line: a[i] });
  for (const op of midOps) ops.push(op);
  for (let i = endA; i < a.length; i += 1) ops.push({ type: 'equal', line: a[i] });
  return ops;
}

/** 把逐行 op 合并为连续同类型区块 */
export function groupOps(ops) {
  const groups = [];
  let oldLine = 1;
  let newLine = 1;
  for (const op of ops || []) {
    const last = groups[groups.length - 1];
    if (last && last.type === op.type) {
      last.lines.push(op.line);
    } else {
      groups.push({ type: op.type, lines: [op.line], oldStart: oldLine, newStart: newLine });
    }
    if (op.type !== 'insert') oldLine += 1;
    if (op.type !== 'delete') newLine += 1;
  }
  return groups;
}

/**
 * 行级 diff。
 * @returns {{ops:Array, blocks:Array, stats:object, old:object, new:object,
 *   eolChanged:boolean, trailingNewlineChanged:boolean, changed:boolean}}
 */
export function diffLines(oldText, newText) {
  const oldSide = splitLines(oldText);
  const newSide = splitLines(newText);
  const ops = diffLineArrays(oldSide.lines, newSide.lines);
  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  for (const op of ops) {
    if (op.type === 'insert') additions += 1;
    else if (op.type === 'delete') deletions += 1;
    else unchanged += 1;
  }
  const blocks = groupOps(ops);
  const eolChanged = oldSide.eol !== newSide.eol;
  const trailingNewlineChanged = oldSide.trailingNewline !== newSide.trailingNewline;
  return {
    ops,
    blocks,
    stats: { additions, deletions, unchanged, changed: additions + deletions },
    old: oldSide,
    new: newSide,
    eolChanged,
    trailingNewlineChanged,
    changed: additions + deletions > 0 || eolChanged || trailingNewlineChanged,
  };
}

/** 紧凑摘要：{ additions, deletions, changed, eolChanged, trailingNewlineChanged } */
export function diffSummary(oldText, newText) {
  const d = diffLines(oldText, newText);
  return {
    additions: d.stats.additions,
    deletions: d.stats.deletions,
    changed: d.changed,
    eolChanged: d.eolChanged,
    trailingNewlineChanged: d.trailingNewlineChanged,
  };
}

/** 生成带上下文的 hunk 列表（供差异面板渲染） */
export function diffHunks(oldText, newText, options = {}) {
  const context = Number.isInteger(options.context) && options.context >= 0 ? options.context : 3;
  const ops = diffLineArrays(splitLines(oldText).lines, splitLines(newText).lines);
  return buildHunks(ops, context);
}

function buildHunks(ops, context) {
  const positioned = [];
  let oldPos = 0;
  let newPos = 0;
  for (const op of ops) {
    positioned.push({
      type: op.type,
      line: op.line,
      oldPos,
      newPos,
    });
    if (op.type !== 'insert') oldPos += 1;
    if (op.type !== 'delete') newPos += 1;
  }
  const changeIndexes = [];
  positioned.forEach((op, index) => { if (op.type !== 'equal') changeIndexes.push(index); });
  if (!changeIndexes.length) return [];
  const ranges = [];
  for (const index of changeIndexes) {
    const start = Math.max(0, index - context);
    const end = Math.min(positioned.length - 1, index + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  return ranges.map(({ start, end }) => {
    const slice = positioned.slice(start, end + 1);
    const lines = slice.map((op) => ({
      type: op.type,
      text: op.line,
      oldNumber: op.type === 'insert' ? null : op.oldPos + 1,
      newNumber: op.type === 'delete' ? null : op.newPos + 1,
    }));
    return {
      oldStart: slice[0].oldPos + 1,
      newStart: slice[0].newPos + 1,
      oldLines: slice.filter((op) => op.type !== 'insert').length,
      newLines: slice.filter((op) => op.type !== 'delete').length,
      lines,
    };
  });
}

/** 生成统一差异文本（unified diff；无差异返回空字符串） */
export function unifiedDiff(oldText, newText, options = {}) {
  const oldName = options.oldName || 'a';
  const newName = options.newName || 'b';
  const context = Number.isInteger(options.context) && options.context >= 0 ? options.context : 3;
  const ops = diffLineArrays(splitLines(oldText).lines, splitLines(newText).lines);
  const hunks = buildHunks(ops, context);
  if (!hunks.length) return '';
  const out = [`--- ${oldName}`, `+++ ${newName}`];
  for (const hunk of hunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefix = line.type === 'insert' ? '+' : line.type === 'delete' ? '-' : ' ';
      out.push(prefix + line.text);
    }
  }
  return out.join('\n');
}

export default { splitLines, diffLineArrays, groupOps, diffLines, diffSummary, diffHunks, unifiedDiff };
