/**
 * 页面编辑器 · 源码模型（纯逻辑，无 DOM / Node 依赖，可在浏览器与 Node 单测中直接导入）。
 *
 * 职责：
 *  - 定位 .astro frontmatter、文件标记、HTML/Astro 标签（含表达式 `{…}` 内的标签、`<script>/<style>` 原始文本）
 *  - 解析元素树与属性区间（AST 仅用于定位，不参与序列化）
 *  - 提供字节保真补丁：字段文本替换（HTML 转义）、属性/布尔属性（hidden）增删改、图片属性替换、
 *    区块复制/删除/调序/替换/插入；所有补丁 = 原文字符串切片 + 替换片段，未改动区间逐字节保留
 *  - EOL/BOM 检测与片段规整（写入风格跟随文件主流换行）
 *
 * 写入磁盘永远基于「原文字符串切片」，不提供「解析 → 重新序列化整文件」的路径。
 */
import { sha256Hex } from './hash.js';

export const RAW_TEXT_TAGS = new Set(['script', 'style']);
export const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

/** 纯逻辑层错误（带机器可读 code，调用方据此降级/提示） */
export class SourceModelError extends Error {
  constructor(message, code = 'SOURCE_MODEL_ERROR', details = undefined) {
    super(message);
    this.name = 'SourceModelError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/* ------------------------------------------------------------------ */
/* 浏览器可用的 POSIX 路径辅助（不依赖 node:path）                      */
/* ------------------------------------------------------------------ */

export function posixDirname(rel) {
  const text = String(rel ?? '').replaceAll('\\', '/');
  const index = text.lastIndexOf('/');
  if (index < 0) return '.';
  if (index === 0) return '/';
  return text.slice(0, index);
}

export function posixBasename(rel, ext = '') {
  const text = String(rel ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  let base = text.slice(text.lastIndexOf('/') + 1);
  const suffix = String(ext || '');
  if (suffix && base.toLowerCase().endsWith(suffix.toLowerCase())) base = base.slice(0, base.length - suffix.length);
  return base;
}

export function posixExtname(rel) {
  const base = posixBasename(rel);
  const index = base.lastIndexOf('.');
  if (index <= 0) return '';
  return base.slice(index);
}

export function posixJoin(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (!left || left === '.') return right;
  if (!right) return left;
  return left.endsWith('/') ? left + right : `${left}/${right}`;
}

export function posixNormalize(input) {
  const text = String(input ?? '');
  const absolute = text.startsWith('/');
  const parts = [];
  for (const seg of text.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (!absolute) parts.push('..');
      continue;
    }
    parts.push(seg);
  }
  const joined = parts.join('/');
  if (absolute) return `/${joined}`;
  return joined || '.';
}

/* ------------------------------------------------------------------ */
/* 文本工具：frontmatter / EOL / BOM / 转义                             */
/* ------------------------------------------------------------------ */

/** 定位文件开头 YAML frontmatter（--- … ---）；偏移针对完整字符串（含 BOM）。与后端 contract 一致。 */
export function findFrontmatterSpan(text) {
  const src = String(text ?? '');
  const bom = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const rest = src.slice(bom);
  const open = rest.match(/^---[ \t]*\r?\n/);
  if (!open) return null;
  let i = bom + open[0].length;
  while (i <= src.length) {
    const lineEnd = src.indexOf('\n', i);
    const endIdx = lineEnd < 0 ? src.length : lineEnd;
    let line = src.slice(i, endIdx);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (/^---[ \t]*$/.test(line)) {
      const end = lineEnd < 0 ? src.length : lineEnd + 1;
      const raw = src.slice(0, end);
      return { start: 0, end, raw, sha256: sha256Hex(raw) };
    }
    if (lineEnd < 0) break;
    i = lineEnd + 1;
  }
  const raw = src;
  return { start: 0, end: src.length, raw, sha256: sha256Hex(raw), unterminated: true };
}

export function hasBom(text) {
  return String(text ?? '').charCodeAt(0) === 0xfeff;
}

/** 统计 CRLF / 独立 LF / 独立 CR；混合时取出现次数多者，相等时取 LF */
export function detectEolInfo(text) {
  const src = String(text ?? '');
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < src.length; i += 1) {
    const code = src.charCodeAt(i);
    if (code === 13) {
      if (src.charCodeAt(i + 1) === 10) { crlf += 1; i += 1; } else cr += 1;
    } else if (code === 10) {
      lf += 1;
    }
  }
  const eol = crlf > lf ? '\r\n' : '\n';
  const kinds = [crlf, lf, cr].filter((n) => n > 0).length;
  return { eol, crlf, lf, cr, mixed: kinds > 1 };
}

export function detectEol(text) {
  return detectEolInfo(text).eol;
}

export function normalizeEol(text, eol = '\n') {
  return String(text ?? '').replace(/\r\n|\r|\n/g, eol);
}

export function escapeHtmlText(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function escapeAttrValue(value, quote = '"') {
  let out = String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  if (quote === "'") out = out.replaceAll("'", '&#39;');
  else out = out.replaceAll('"', '&quot;');
  return out;
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** 仅用于展示/回填的基础实体解码（不追求完整 HTML5 实体表） */
export function unescapeHtmlText(value) {
  return String(value ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const mapped = NAMED_ENTITIES[body.toLowerCase()];
    return mapped !== undefined ? mapped : whole;
  });
}

/* ------------------------------------------------------------------ */
/* 标签扫描器（与后端 sf-contract 解析同一套规则）                       */
/* ------------------------------------------------------------------ */

function skipQuoted(src, pos, quote) {
  let j = pos + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') { j += 2; continue; }
    if (ch === quote) return j + 1;
    j += 1;
  }
  return src.length;
}

function skipTemplate(src, pos) {
  let j = pos + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') { j += 2; continue; }
    if (ch === '`') return j + 1;
    if (ch === '$' && src[j + 1] === '{') {
      const end = skipBalancedBrace(src, j + 1);
      if (end < 0) return src.length;
      j = end;
      continue;
    }
    j += 1;
  }
  return src.length;
}

/** 从 src[pos] === '{' 开始跳过配对花括号（忽略字符串/模板字面量/注释中的括号）；返回 } 之后的位置或 -1 */
function skipBalancedBrace(src, pos) {
  if (src[pos] !== '{') return -1;
  let depth = 0;
  let j = pos;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "'" || ch === '"') { j = skipQuoted(src, j, ch); continue; }
    if (ch === '`') { j = skipTemplate(src, j); continue; }
    if (ch === '/' && src[j + 1] === '/') {
      const nl = src.indexOf('\n', j + 2);
      j = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (ch === '/' && src[j + 1] === '*') {
      const end = src.indexOf('*/', j + 2);
      j = end < 0 ? src.length : end + 2;
      continue;
    }
    if (ch === '{') { depth += 1; j += 1; continue; }
    if (ch === '}') { depth -= 1; j += 1; if (depth === 0) return j; continue; }
    j += 1;
  }
  return -1;
}

function isNameStart(ch) {
  return Boolean(ch) && /[A-Za-z]/.test(ch);
}

/**
 * 解析 src[pos] 处的标签。返回 token 或 null（不是合法标签时按普通文本处理）。
 * attrs 中记录原始属性名、小写名、是否有值、值文本、引号类型与源码区间（区间均相对整份 src）。
 */
export function parseTagAt(src, pos, inExpression = false) {
  if (src[pos] !== '<') return null;
  const next = src[pos + 1];
  if (src.startsWith('<!--', pos)) return null;
  if (next === '/') {
    let j = pos + 2;
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (!isNameStart(src[j])) return null;
    const nameStart = j;
    while (j < src.length && /[A-Za-z0-9:_.-]/.test(src[j])) j += 1;
    const name = src.slice(nameStart, j);
    const gt = src.indexOf('>', j);
    if (gt < 0) return null;
    return {
      type: 'close', name, lower: name.toLowerCase(), start: pos, end: gt + 1,
      attrs: [], selfClosing: false, inExpression,
    };
  }
  if (!isNameStart(next)) return null;
  let j = pos + 1;
  const nameStart = j;
  while (j < src.length && /[A-Za-z0-9:_.-]/.test(src[j])) j += 1;
  const name = src.slice(nameStart, j);
  const attrs = [];
  let selfClosing = false;
  let closed = false;
  while (j < src.length) {
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (j >= src.length) break;
    const ch = src[j];
    if (ch === '>') { closed = true; j += 1; break; }
    if (ch === '/' && src[j + 1] === '>') { selfClosing = true; closed = true; j += 2; break; }
    if (ch === '/') { j += 1; continue; }
    if (ch === '{') {
      const end = skipBalancedBrace(src, j);
      if (end < 0) return null;
      j = end;
      continue;
    }
    const attrStart = j;
    while (j < src.length && !/[\s=/>]/.test(src[j])) j += 1;
    if (j === attrStart) { j += 1; continue; }
    const attrName = src.slice(attrStart, j);
    let k = j;
    while (k < src.length && /\s/.test(src[k])) k += 1;
    let hasValue = false;
    let value = null;
    let valueStart = -1;
    let valueEnd = -1;
    let quote = '';
    if (src[k] === '=') {
      hasValue = true;
      k += 1;
      while (k < src.length && /\s/.test(src[k])) k += 1;
      if (src[k] === '"' || src[k] === "'") {
        quote = src[k];
        k += 1;
        valueStart = k;
        while (k < src.length && src[k] !== quote) k += 1;
        valueEnd = k;
        value = src.slice(valueStart, valueEnd);
        if (src[k] === quote) k += 1;
      } else if (src[k] === '{') {
        const end = skipBalancedBrace(src, k);
        if (end < 0) { valueStart = k; valueEnd = src.length; value = src.slice(k); k = src.length; }
        else { valueStart = k; valueEnd = end; value = src.slice(valueStart, valueEnd); k = end; }
      } else {
        valueStart = k;
        while (k < src.length && !/[\s>]/.test(src[k])) k += 1;
        valueEnd = k;
        value = src.slice(valueStart, valueEnd);
      }
      j = k;
    }
    attrs.push({
      name: attrName,
      lower: attrName.toLowerCase(),
      hasValue,
      value,
      quote,
      valueStart,
      valueEnd,
      start: attrStart,
      end: j,
    });
  }
  if (!closed) return null;
  return {
    type: 'open', name, lower: name.toLowerCase(), start: pos, end: j,
    attrs, selfClosing, inExpression,
  };
}

function findRawClose(src, from, lowerName) {
  const lower = src.toLowerCase();
  const needle = `</${lowerName}`;
  let idx = lower.indexOf(needle, from);
  while (idx >= 0) {
    const after = src[idx + needle.length] || '';
    if (after === '' || /[\s>]/.test(after)) return idx;
    idx = lower.indexOf(needle, idx + 1);
  }
  return -1;
}

/** 扫描正文（frontmatter 之后）的标签与表达式 token；表达式内的标签带 inExpression=true */
export function scanTokens(src, startOffset = 0) {
  const tokens = [];
  const n = src.length;

  const emitTag = (pos, inExpression) => {
    const tok = parseTagAt(src, pos, inExpression);
    if (!tok) return -1;
    tokens.push(tok);
    if (tok.type === 'open' && !tok.selfClosing
      && tok.name === tok.name.toLowerCase() && RAW_TEXT_TAGS.has(tok.lower)) {
      const closePos = findRawClose(src, tok.end, tok.lower);
      if (closePos >= 0) {
        const closeTok = parseTagAt(src, closePos, inExpression);
        if (closeTok && closeTok.type === 'close') {
          tokens.push(closeTok);
          return closeTok.end;
        }
        const gt = src.indexOf('>', closePos);
        const end = gt >= 0 ? gt + 1 : n;
        tokens.push({ type: 'close', name: tok.name, lower: tok.lower, start: closePos, end, inExpression });
        return end;
      }
    }
    return tok.end;
  };

  const scanExpression = (exprStart) => {
    let j = exprStart + 1;
    let depth = 1;
    while (j < n) {
      const ch = src[j];
      if (ch === "'" || ch === '"') { j = skipQuoted(src, j, ch); continue; }
      if (ch === '`') { j = skipTemplate(src, j); continue; }
      if (ch === '/' && src[j + 1] === '/') {
        const nl = src.indexOf('\n', j + 2);
        j = nl < 0 ? n : nl + 1;
        continue;
      }
      if (ch === '/' && src[j + 1] === '*') {
        const end = src.indexOf('*/', j + 2);
        j = end < 0 ? n : end + 2;
        continue;
      }
      if (ch === '{') { depth += 1; j += 1; continue; }
      if (ch === '}') {
        depth -= 1;
        j += 1;
        if (depth === 0) return j;
        continue;
      }
      if (ch === '<' && src[j + 1] !== '!' && src[j + 1] !== '?') {
        const nextCh = src[j + 1] || '';
        if (nextCh === '/' || isNameStart(nextCh)) {
          const processed = emitTag(j, true);
          if (processed > j) { j = processed; continue; }
        }
      }
      j += 1;
    }
    return n;
  };

  let i = startOffset;
  while (i < n) {
    const ch = src[i];
    if (ch === '<') {
      if (src.startsWith('<!--', i)) {
        const end = src.indexOf('-->', i + 4);
        i = end < 0 ? n : end + 3;
        continue;
      }
      if (src.startsWith('<![CDATA[', i)) {
        const end = src.indexOf(']]>', i + 9);
        i = end < 0 ? n : end + 3;
        continue;
      }
      if (src.startsWith('<!', i) || src.startsWith('<?', i)) {
        const end = src.indexOf('>', i + 2);
        i = end < 0 ? n : end + 1;
        continue;
      }
      const nextCh = src[i + 1] || '';
      if (nextCh === '/' || isNameStart(nextCh)) {
        const processed = emitTag(i, false);
        if (processed > i) { i = processed; continue; }
      }
      i += 1;
      continue;
    }
    if (ch === '{') {
      const end = scanExpression(i);
      i = end > i ? end : i + 1;
      continue;
    }
    i += 1;
  }
  return tokens;
}

function attributesOf(token) {
  const map = {};
  for (const attr of token.attrs) {
    if (!(attr.lower in map)) map[attr.lower] = attr;
  }
  return map;
}

/**
 * 解析模板源码为元素树（容错：异常语法降级为普通文本，不抛异常）。
 * 返回 { text, frontmatter, bodyStart, tokens, elements, root, errors, eol, bom }。
 * elements 按源码顺序排列；parent/children 为对象引用（仅内存态，不序列化）。
 */
export function parseSource(text) {
  const src = String(text ?? '');
  const fm = findFrontmatterSpan(src);
  const errors = [];
  if (fm && fm.unterminated) {
    errors.push({ code: 'UNTERMINATED_FRONTMATTER', message: 'frontmatter 缺少结束标记 ---' });
  }
  const startOffset = fm ? fm.end : 0;
  const tokens = scanTokens(src, startOffset);

  const root = {
    lower: 'root', tag: '#root', parent: null, children: [], start: 0, openEnd: startOffset,
    closeStart: src.length, closeEnd: src.length, attrs: {}, attrList: [], isRoot: true,
    inExpression: false, selfClosing: false,
  };
  const stack = [];
  const elements = [];

  for (const tok of tokens) {
    if (tok.type === 'open') {
      const el = {
        tag: tok.name,
        lower: tok.lower,
        attrs: attributesOf(tok),
        attrList: tok.attrs,
        start: tok.start,
        openEnd: tok.end,
        closeStart: tok.end,
        closeEnd: tok.end,
        end: tok.end,
        inExpression: Boolean(tok.inExpression),
        parent: null,
        children: [],
        unclosed: false,
        implicitlyClosed: false,
        // 仅小写 HTML 标签按 void 处理；<Base> / <Content> 等 Astro 组件不是 void 元素
        selfClosing: tok.selfClosing || (tok.name === tok.name.toLowerCase() && VOID_TAGS.has(tok.lower)),
      };
      const parent = stack.length ? stack[stack.length - 1] : root;
      el.parent = parent;
      parent.children.push(el);
      elements.push(el);
      if (!el.selfClosing) stack.push(el);
    } else if (tok.type === 'close') {
      let idx = -1;
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (stack[k].lower === tok.lower) { idx = k; break; }
      }
      if (idx < 0) continue;
      while (stack.length > idx) {
        const el = stack.pop();
        el.closeStart = tok.start;
        el.closeEnd = tok.end;
        el.end = tok.end;
        if (stack.length !== idx) el.implicitlyClosed = true;
      }
    }
  }
  for (const el of stack) {
    el.closeStart = src.length;
    el.closeEnd = src.length;
    el.end = src.length;
    el.unclosed = true;
  }

  return {
    text: src,
    frontmatter: fm,
    bodyStart: startOffset,
    tokens,
    elements,
    root,
    errors,
    eol: detectEol(src),
    bom: hasBom(src),
  };
}

/* ------------------------------------------------------------------ */
/* 属性读取                                                            */
/* ------------------------------------------------------------------ */

export function getAttr(el, name) {
  if (!el || !el.attrs) return null;
  return el.attrs[String(name).toLowerCase()] || null;
}

export function hasAttr(el, name) {
  return Boolean(getAttr(el, name));
}

export function attrValue(attr) {
  if (!attr || !attr.hasValue) return '';
  return attr.value == null ? '' : String(attr.value);
}

export function getAttrValue(el, name, fallback = null) {
  const attr = getAttr(el, name);
  return attr ? attrValue(attr) : fallback;
}

export function findElementsWithAttr(parsed, attrName) {
  const lower = String(attrName).toLowerCase();
  return (parsed?.elements || []).filter((el) => Boolean(getAttr(el, lower)));
}

/* ------------------------------------------------------------------ */
/* 字节保真补丁                                                        */
/* ------------------------------------------------------------------ */

function assertRange(src, start, end, code = 'INVALID_RANGE') {
  const length = src.length;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > length) {
    throw new SourceModelError(
      `源码区间不合法：[${start}, ${end})（长度 ${length}）`,
      code,
      { start, end, length },
    );
  }
}

/** 原文切片 + 单区间替换 */
export function replaceRange(text, start, end, replacement) {
  const src = String(text ?? '');
  assertRange(src, start, end);
  return src.slice(0, start) + String(replacement ?? '') + src.slice(end);
}

/**
 * 应用一组不相交的区间补丁 [{ start, end, text }]。未覆盖的区间逐字节保留。
 * 区间重叠 / 越界 / 同位置重复插入 → 抛 SourceModelError（不产生部分写入）。
 */
export function applyEdits(text, edits) {
  const src = String(text ?? '');
  const list = (edits || []).map((edit, index) => ({
    start: edit.start,
    end: edit.end === undefined ? edit.start : edit.end,
    text: edit.text === undefined ? (edit.insert === undefined ? '' : String(edit.insert)) : String(edit.text),
    index,
  }));
  for (const edit of list) assertRange(src, edit.start, edit.end);
  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const overlaps = cur.start < prev.end || (cur.start === prev.start && cur.end === prev.end && cur.start === cur.end);
    if (overlaps) {
      throw new SourceModelError('源码补丁区间重叠', 'EDIT_OVERLAP', { previous: prev, current: cur });
    }
  }
  let out = src;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const edit = sorted[i];
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function openTagOf(text, target) {
  const start = target?.start ?? target?.openTagStart ?? target?.openTagEnd;
  if (!Number.isInteger(start)) {
    throw new SourceModelError('缺少元素开标签起始位置', 'OPEN_TAG_NOT_FOUND');
  }
  const tok = parseTagAt(text, start, Boolean(target?.inExpression));
  if (!tok || tok.type !== 'open') {
    throw new SourceModelError('无法定位元素开标签', 'OPEN_TAG_NOT_FOUND', { start });
  }
  // parseTagAt 在开标签内的属性 start/end 是相对整份 text 的绝对偏移
  return tok;
}

function findAttrInToken(tok, name) {
  const lower = String(name).toLowerCase();
  for (const attr of tok.attrs) if (attr.lower === lower) return attr;
  return null;
}

function attrInsertPosition(src, tok) {
  return tok.selfClosing ? tok.end - 2 : tok.end - 1;
}

function attributeInsertion(src, tok, rendered) {
  const pos = attrInsertPosition(src, tok);
  const beforeWhitespace = pos > tok.start && /\s/.test(src[pos - 1]);
  const leading = beforeWhitespace ? '' : ' ';
  // 自闭合标签保留原有的「 />」风格：在 / 前插入并补一个尾随空格
  const trailing = tok.selfClosing && beforeWhitespace ? ' ' : '';
  return { pos, text: `${leading}${rendered}${trailing}` };
}

/**
 * 设置属性为字面字符串值（保留原引号风格；布尔属性转为 name="value"；不存在则插入开标签末尾）。
 * 仅修改开标签内的属性字节，其余原文不变。
 */
export function setAttribute(text, target, name, value) {
  const src = String(text ?? '');
  const tok = openTagOf(src, target);
  const attr = findAttrInToken(tok, name);
  if (attr) {
    if (!attr.hasValue) {
      return replaceRange(src, attr.start, attr.end, `${attr.name}="${escapeAttrValue(value, '"')}"`);
    }
    if (attr.quote === '"' || attr.quote === "'") {
      return replaceRange(src, attr.valueStart, attr.valueEnd, escapeAttrValue(value, attr.quote));
    }
    // 无引号或表达式值：改写为带双引号的字面字符串
    return replaceRange(src, attr.valueStart, attr.valueEnd, `"${escapeAttrValue(value, '"')}"`);
  }
  const insertion = attributeInsertion(src, tok, `${name}="${escapeAttrValue(value, '"')}"`);
  return replaceRange(src, insertion.pos, insertion.pos, insertion.text);
}

/** 删除属性（连同它前面的空白），不存在时原样返回（逐字节不变） */
export function removeAttribute(text, target, name) {
  const src = String(text ?? '');
  const tok = openTagOf(src, target);
  const attr = findAttrInToken(tok, name);
  if (!attr) return src;
  let start = attr.start;
  while (start > tok.start && /\s/.test(src[start - 1])) start -= 1;
  return replaceRange(src, start, attr.end, '');
}

/**
 * 增删布尔属性（如 hidden）：开启时保证属性存在且为无值布尔形式；关闭时删除属性及其前导空白。
 * 使用「设置 hidden」时必须配合托管 CSS 强制规则，否则类选择器的 display 会覆盖 UA 样式。
 */
export function setBooleanAttribute(text, target, name, on) {
  const src = String(text ?? '');
  const tok = openTagOf(src, target);
  const attr = findAttrInToken(tok, name);
  if (on) {
    if (attr) {
      if (!attr.hasValue) return src;
      return replaceRange(src, attr.start, attr.end, attr.name);
    }
    const insertion = attributeInsertion(src, tok, name);
    return replaceRange(src, insertion.pos, insertion.pos, insertion.text);
  }
  if (!attr) return src;
  let start = attr.start;
  while (start > tok.start && /\s/.test(src[start - 1])) start -= 1;
  return replaceRange(src, start, attr.end, '');
}

export function setHidden(text, block, hidden) {
  return setBooleanAttribute(text, block, 'hidden', hidden);
}

/** 替换字段文本节点（HTML 转义 `& < >`；保留标签与属性，区间之外逐字节不变） */
export function replaceFieldText(text, field, newValue) {
  const src = String(text ?? '');
  if (!field || !Number.isInteger(field.start) || !Number.isInteger(field.end)) {
    throw new SourceModelError('字段缺少文本区间', 'FIELD_RANGE_MISSING');
  }
  return replaceRange(src, field.start, field.end, escapeHtmlText(newValue));
}

/** 替换 <img data-sf-image> 的 src/alt（属性值转义；属性位置由开标签重新解析，支持同时修改） */
export function setImageAttributes(text, target, changes = {}) {
  let out = String(text ?? '');
  if (changes.src !== undefined) out = setAttribute(out, target, 'src', changes.src);
  if (changes.alt !== undefined) out = setAttribute(out, target, 'alt', changes.alt);
  return out;
}

/** 删除区块自身区间（保守：不吞并周围空白/空行）；区间之外逐字节不变 */
export function deleteBlock(text, block) {
  const src = String(text ?? '');
  if (!block || !Number.isInteger(block.start) || !Number.isInteger(block.end)) {
    throw new SourceModelError('区块缺少区间', 'BLOCK_RANGE_MISSING');
  }
  assertRange(src, block.start, block.end);
  if (block.end <= block.start) throw new SourceModelError('区块区间为空', 'EMPTY_BLOCK_RANGE');
  return src.slice(0, block.start) + src.slice(block.end);
}

/** 区块相对源码的分隔符：块起始位于行首缩进时用「主流 EOL + 缩进」，否则用单个空格 */
export function blockSeparator(text, start) {
  const src = String(text ?? '');
  const lineStart = src.lastIndexOf('\n', start - 1) + 1;
  const prefix = src.slice(lineStart, start);
  if (/^[ \t]*$/.test(prefix)) return detectEol(src) + prefix;
  return ' ';
}

/**
 * 复制区块并插入到源块之后；可同时为新块分配新的 data-sf-block ID。
 * 复制文本保持原样（仅根开标签的 data-sf-block 值变化），插入分隔符沿用源块所在行的分隔风格。
 */
export function duplicateBlock(text, block, options = {}) {
  const src = String(text ?? '');
  if (!block || !Number.isInteger(block.start) || !Number.isInteger(block.end)) {
    throw new SourceModelError('区块缺少区间', 'BLOCK_RANGE_MISSING');
  }
  assertRange(src, block.start, block.end);
  if (block.end <= block.start) throw new SourceModelError('区块区间为空', 'EMPTY_BLOCK_RANGE');
  const raw = src.slice(block.start, block.end);
  let copy = raw;
  if (options.newBlockId !== undefined && options.newBlockId !== null) {
    copy = setAttribute(raw, { start: 0, inExpression: false }, 'data-sf-block', String(options.newBlockId));
  }
  const sep = options.separator !== undefined ? String(options.separator) : blockSeparator(src, block.start);
  return src.slice(0, block.end) + sep + copy + src.slice(block.end);
}

/** 在区块之后插入一个静态片段（片段 EOL 规整为文件主流风格，首尾空白裁剪） */
export function insertBlockAfter(text, block, fragment, options = {}) {
  const src = String(text ?? '');
  if (!block || !Number.isInteger(block.start) || !Number.isInteger(block.end)) {
    throw new SourceModelError('区块缺少区间', 'BLOCK_RANGE_MISSING');
  }
  assertRange(src, block.start, block.end);
  const eol = options.eol || detectEol(src);
  const normalized = normalizeEol(String(fragment ?? '').trim(), eol);
  if (!normalized) throw new SourceModelError('插入片段为空', 'EMPTY_FRAGMENT');
  const sep = options.separator !== undefined ? String(options.separator) : blockSeparator(src, block.start);
  return src.slice(0, block.end) + sep + normalized + src.slice(block.end);
}

/** 整段替换区块原文（片段 EOL 规整为文件主流风格；仅替换块自身区间） */
export function replaceBlock(text, block, replacement, options = {}) {
  const src = String(text ?? '');
  if (!block || !Number.isInteger(block.start) || !Number.isInteger(block.end)) {
    throw new SourceModelError('区块缺少区间', 'BLOCK_RANGE_MISSING');
  }
  assertRange(src, block.start, block.end);
  const eol = options.eol || detectEol(src);
  const normalized = normalizeEol(String(replacement ?? '').trim(), eol);
  return replaceRange(src, block.start, block.end, normalized);
}

/**
 * 调序：同一父元素下相邻静态可移动区块组内，按「各静态区块源码区间在新顺序中的第 i 个位置
 * 接收新顺序第 i 个区块的原始文本」置换；区块之间的空白与组外所有字节保持不变。
 *
 * @param {string} text 源码
 * @param {Array<{start:number,end:number}>} blocks 同组区块（按解析顺序；内部按 start 排序定位槽位）
 * @param {number[]} newOrder 新顺序：数组元素为 blocks 参数中的下标（newOrder[i] 放到第 i 个槽位）
 */
export function reorderBlocks(text, blocks, newOrder) {
  const src = String(text ?? '');
  const list = Array.isArray(blocks) ? blocks : [];
  if (list.length < 2) {
    throw new SourceModelError('调序至少需要同一组内的两个区块', 'REORDER_NEEDS_GROUP');
  }
  const order = Array.isArray(newOrder) ? newOrder : [];
  if (order.length !== list.length) {
    throw new SourceModelError('调序结果长度必须与区块组一致', 'INVALID_REORDER');
  }
  const seen = new Set();
  for (const index of order) {
    if (!Number.isInteger(index) || index < 0 || index >= list.length || seen.has(index)) {
      throw new SourceModelError('调序结果必须为同一组区块的排列', 'INVALID_REORDER');
    }
    seen.add(index);
  }
  const entries = list.map((block, index) => ({ start: block.start, end: block.end, index }));
  for (const entry of entries) assertRange(src, entry.start, entry.end);
  const slots = [...entries].sort((a, b) => a.start - b.start);
  for (let i = 1; i < slots.length; i += 1) {
    if (slots[i].start < slots[i - 1].end) {
      throw new SourceModelError('调序区块区间重叠', 'EDIT_OVERLAP', { previous: slots[i - 1], current: slots[i] });
    }
  }
  const raws = entries.map((entry) => src.slice(entry.start, entry.end));
  const edits = slots.map((slot, position) => ({
    start: slot.start,
    end: slot.end,
    text: raws[order[position]],
  }));
  return applyEdits(src, edits);
}

export default {
  RAW_TEXT_TAGS,
  VOID_TAGS,
  SourceModelError,
  findFrontmatterSpan,
  hasBom,
  detectEol,
  detectEolInfo,
  normalizeEol,
  escapeHtmlText,
  escapeAttrValue,
  unescapeHtmlText,
  parseTagAt,
  scanTokens,
  parseSource,
  getAttr,
  hasAttr,
  attrValue,
  getAttrValue,
  findElementsWithAttr,
  replaceRange,
  applyEdits,
  setAttribute,
  removeAttribute,
  setBooleanAttribute,
  setHidden,
  replaceFieldText,
  setImageAttributes,
  deleteBlock,
  blockSeparator,
  duplicateBlock,
  insertBlockAfter,
  replaceBlock,
  reorderBlocks,
  posixDirname,
  posixBasename,
  posixExtname,
  posixJoin,
  posixNormalize,
};
