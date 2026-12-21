/**
 * sf-custom.css 托管段（sf:base / sf:blocks / sf:theme）解析、规范化、校验，
 * 以及受限模板 CSS（theme.css）消毒、主题令牌（tokens）解析/替换。
 *
 * 原则：
 *  - 托管段之外的任何手工 CSS 字节级保留；
 *  - 托管段标记缺失/损坏 → 409 MANAGED_CSS_BROKEN（不猜测修复用户内容）；
 *  - sf:base 由服务端强制补齐/规范化；sf:blocks 按全局唯一 ID 归并、稳定排序；
 *  - sf:theme 只接受受限模板 CSS（拒绝 !important、[hidden] 选择器、@import、远程 url、任意选择器）。
 */
import { HttpError } from '../util.mjs';

export const SF_BASE_START = '/* sf:base:start（锁定：页面编辑器强制规则，保存时由服务端校验/补齐，请勿删除或修改） */';
export const SF_BASE_END = '/* sf:base:end */';
export const SF_BLOCKS_START = '/* sf:blocks:start（由页面编辑器维护：区块属性 → 规则；按区块全局唯一 ID 归并、稳定排序；可手动编辑但保存时会被规范化） */';
export const SF_BLOCKS_END = '/* sf:blocks:end */';
export const SF_THEME_START = '/* sf:theme:start（由模板应用写入，整段替换；scope=site 的 theme.css；仅整站） */';
export const SF_THEME_END = '/* sf:theme:end */';
export const SF_BASE_RULE = '[data-sf-block][hidden] { display: none !important; }';
export const HIDDEN_RULE_SELECTOR = '[data-sf-block][hidden]';

const SECTION_NAMES = ['base', 'blocks', 'theme'];
const SECTION_MARKERS = {
  base: [SF_BASE_START, SF_BASE_END],
  blocks: [SF_BLOCKS_START, SF_BLOCKS_END],
  theme: [SF_THEME_START, SF_THEME_END],
};

/** sf:blocks 内允许声明的属性白名单 */
export const ALLOWED_BLOCK_PROPS = new Set([
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-block', 'padding-block-start', 'padding-block-end',
  'padding-inline', 'padding-inline-start', 'padding-inline-end',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'margin-block', 'margin-block-start', 'margin-block-end',
  'margin-inline', 'margin-inline-start', 'margin-inline-end',
  'background', 'background-color', 'background-image', 'background-size',
  'background-position', 'background-repeat', 'background-clip', 'background-origin',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-color', 'border-width', 'border-style', 'border-radius',
  'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-left-radius', 'border-bottom-right-radius',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'outline', 'outline-color', 'outline-width', 'outline-style', 'outline-offset',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-transform',
  'max-width', 'min-width', 'width', 'max-height', 'min-height', 'height',
  'gap', 'row-gap', 'column-gap', 'display', 'flex', 'flex-direction', 'flex-wrap',
  'flex-grow', 'flex-shrink', 'flex-basis', 'justify-content', 'align-items',
  'align-content', 'align-self', 'grid-template-columns', 'grid-template-rows',
  'grid-column', 'grid-row', 'opacity', 'box-shadow', 'white-space', 'text-wrap',
  'overflow', 'overflow-x', 'overflow-y', 'border-collapse', 'vertical-align',
]);

/** 契约白名单主题令牌（仅整站生效） */
export const TOKEN_NAMES = [
  '--bg', '--paper', '--ink', '--muted', '--faint', '--line', '--line-strong',
  '--accent', '--accent-soft', '--shadow', '--serif', '--sans', '--mono',
];
export const TOKEN_NAME_SET = new Set(TOKEN_NAMES);
export const TOKEN_KINDS = {
  '--bg': 'color', '--paper': 'color', '--ink': 'color', '--muted': 'color',
  '--faint': 'color', '--line': 'color', '--line-strong': 'color',
  '--accent': 'color', '--accent-soft': 'color',
  '--shadow': 'shadow',
  '--serif': 'font', '--sans': 'font', '--mono': 'font',
};

const NAMED_COLORS = new Set([
  'transparent', 'currentcolor', 'black', 'white', 'red', 'green', 'blue', 'yellow',
  'orange', 'purple', 'pink', 'brown', 'gray', 'grey', 'teal', 'navy', 'olive',
  'maroon', 'lime', 'aqua', 'cyan', 'magenta', 'fuchsia', 'silver', 'gold',
  'beige', 'ivory', 'coral', 'crimson', 'indigo', 'violet', 'tan', 'salmon',
  'khaki', 'plum', 'orchid', 'turquoise', 'wheat', 'linen', 'snow', 'azure',
  'lavender', 'lightgray', 'lightgrey', 'darkgray', 'darkgrey', 'whitesmoke',
  'slategray', 'slategrey', 'steelblue', 'tomato', 'chocolate', 'firebrick',
]);

/* ------------------------------------------------------------------ */
/* 基础 CSS 校验 / 解析                                                */
/* ------------------------------------------------------------------ */

/** CSS 基础括号/字符串/注释配对检查（用于 global.css 等任意用户 CSS） */
export function checkCssBalance(css) {
  const src = String(css ?? '');
  const errors = [];
  const n = src.length;
  let i = 0;
  let braces = 0;
  let parens = 0;
  while (i < n) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) { errors.push({ code: 'CSS_UNCLOSED_COMMENT', message: 'CSS 注释未闭合' }); break; }
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const c = src[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '\n' || c === '\r') break;
        if (c === quote) { closed = true; j += 1; break; }
        j += 1;
      }
      if (!closed) { errors.push({ code: 'CSS_UNCLOSED_STRING', message: 'CSS 字符串未闭合' }); break; }
      i = j;
      continue;
    }
    if (ch === '{') { braces += 1; i += 1; continue; }
    if (ch === '}') {
      braces -= 1;
      if (braces < 0) { errors.push({ code: 'CSS_UNEXPECTED_BRACE', message: '多余的 }' }); braces = 0; }
      i += 1;
      continue;
    }
    if (ch === '(') { parens += 1; i += 1; continue; }
    if (ch === ')') {
      parens -= 1;
      if (parens < 0) { errors.push({ code: 'CSS_UNEXPECTED_PAREN', message: '多余的 )' }); parens = 0; }
      i += 1;
      continue;
    }
    i += 1;
  }
  if (braces > 0) errors.push({ code: 'CSS_UNBALANCED_BRACE', message: 'CSS 花括号未闭合' });
  if (parens > 0) errors.push({ code: 'CSS_UNBALANCED_PAREN', message: 'CSS 圆括号未闭合' });
  return { ok: errors.length === 0, errors };
}

export function assertCssBalanced(css) {
  const result = checkCssBalance(css);
  if (!result.ok) {
    throw new HttpError(400, `CSS 校验失败：${result.errors[0].message}`, 'CSS_INVALID', { errors: result.errors });
  }
  return true;
}

function splitTopLevel(text, delimiter) {
  const parts = [];
  let buf = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && quote === '"' && i + 1 < text.length) { buf += text[i + 1]; i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === delimiter && depth === 0) { parts.push(buf); buf = ''; continue; }
    buf += ch;
  }
  parts.push(buf);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function splitSelectors(text) {
  return splitTopLevel(String(text ?? ''), ',');
}

/**
 * 小型 CSS 解析器：支持普通规则与 @media 嵌套（可配置），记录声明值在原文中的偏移，
 * 供令牌替换与托管 CSS 校验复用。解析失败时把错误收集进 errors（不抛异常）。
 */
export function parseCss(css, options = {}) {
  const allowMedia = options.allowMedia !== false;
  const src = String(css ?? '');
  const errors = [];
  const rules = [];
  const n = src.length;
  let i = 0;

  const skipTrivia = () => {
    while (i < n) {
      if (/\s/.test(src[i])) { i += 1; continue; }
      if (src[i] === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end < 0) { errors.push({ code: 'CSS_UNCLOSED_COMMENT', message: 'CSS 注释未闭合' }); i = n; }
        else i = end + 2;
        continue;
      }
      break;
    }
  };

  const readString = () => {
    const quote = src[i];
    let raw = src[i];
    i += 1;
    while (i < n) {
      const ch = src[i];
      raw += ch;
      if (ch === '\\') { i += 1; if (i < n) { raw += src[i]; i += 1; } continue; }
      i += 1;
      if (ch === quote) return { raw, closed: true };
      if (ch === '\n') break;
    }
    errors.push({ code: 'CSS_UNCLOSED_STRING', message: 'CSS 字符串未闭合' });
    return { raw, closed: false };
  };

  const parseDeclList = () => {
    const decls = [];
    let buf = '';
    let segStart = -1;
    const flush = (segEnd) => {
      const text = buf.trim();
      const startAbs = segStart;
      const rawSeg = startAbs >= 0 ? src.slice(startAbs, segEnd) : '';
      buf = '';
      segStart = -1;
      if (!text) return;
      const colon = text.indexOf(':');
      if (colon <= 0) {
        errors.push({ code: 'CSS_INVALID_DECL', message: `无效的 CSS 声明：${text.slice(0, 80)}` });
        return;
      }
      const prop = text.slice(0, colon).trim();
      const value = text.slice(colon + 1).trim();
      if (!value) errors.push({ code: 'CSS_INVALID_DECL', message: `CSS 声明缺少值：${prop}` });
      if (!/^(?:--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9-]*)$/.test(prop)) {
        errors.push({ code: 'CSS_INVALID_DECL', message: `非法的 CSS 属性名：${prop}` });
      }
      let important = false;
      let cleanValue = value;
      if (/!\s*important\s*$/i.test(value)) {
        important = true;
        cleanValue = value.replace(/!\s*important\s*$/i, '').trim();
      }
      let valueStart = -1;
      let valueEnd = -1;
      const colonIdx = rawSeg.indexOf(':');
      if (colonIdx >= 0 && startAbs >= 0) {
        const after = rawSeg.slice(colonIdx + 1);
        const lead = after.length - after.trimStart().length;
        valueStart = startAbs + colonIdx + 1 + lead;
        // 使用不含 !important 的 raw 片段长度定位末尾
        const afterTrim = after.trim();
        const rawValueWithoutImportant = important ? afterTrim.replace(/!\s*important\s*$/i, '').trimEnd() : afterTrim;
        valueEnd = valueStart + rawValueWithoutImportant.length;
      }
      decls.push({ prop, value: cleanValue, rawValue: rawSeg, important, valueStart, valueEnd, start: startAbs, end: segEnd });
    };
    while (i < n) {
      const ch = src[i];
      if (ch === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end < 0) { errors.push({ code: 'CSS_UNCLOSED_COMMENT', message: 'CSS 注释未闭合' }); i = n; break; }
        i = end + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (segStart < 0) segStart = i;
        const s = readString();
        buf += s.raw;
        continue;
      }
      if (/\s/.test(ch) && segStart < 0) { i += 1; continue; }
      if (ch === '(') {
        if (segStart < 0) segStart = i;
        buf += ch; i += 1;
        let depth = 1;
        while (i < n && depth > 0) {
          const c2 = src[i];
          if (c2 === '/' && src[i + 1] === '*') {
            const e = src.indexOf('*/', i + 2);
            if (e < 0) { errors.push({ code: 'CSS_UNCLOSED_COMMENT', message: 'CSS 注释未闭合' }); i = n; break; }
            i = e + 2;
            continue;
          }
          if (c2 === '"' || c2 === "'") { const s = readString(); buf += s.raw; continue; }
          if (c2 === '(') depth += 1;
          else if (c2 === ')') depth -= 1;
          buf += c2; i += 1;
        }
        if (depth > 0) errors.push({ code: 'CSS_UNCLOSED_PAREN', message: 'CSS 括号未闭合' });
        continue;
      }
      if (ch === '{') { errors.push({ code: 'CSS_NESTED_BLOCK', message: '声明区内不允许嵌套块' }); i += 1; continue; }
      if (ch === ';') {
        const segEnd = i;
        i += 1;
        flush(segEnd);
        continue;
      }
      if (ch === '}') {
        const segEnd = i;
        i += 1;
        flush(segEnd);
        return decls;
      }
      if (segStart < 0) segStart = i;
      buf += ch;
      i += 1;
    }
    flush(n);
    errors.push({ code: 'CSS_UNCLOSED_BLOCK', message: 'CSS 规则块缺少 }' });
    return decls;
  };

  const parseRules = (depth) => {
    const list = [];
    while (true) {
      skipTrivia();
      if (i >= n) {
        if (depth > 0) errors.push({ code: 'CSS_UNCLOSED_BLOCK', message: 'CSS 规则块缺少 }' });
        return list;
      }
      if (src[i] === '}') {
        if (depth > 0) { i += 1; return list; }
        errors.push({ code: 'CSS_UNEXPECTED_BRACE', message: '多余的 }' });
        i += 1;
        continue;
      }
      let prelude = '';
      let opened = false;
      while (i < n) {
        const ch = src[i];
        if (ch === '/' && src[i + 1] === '*') {
          const end = src.indexOf('*/', i + 2);
          if (end < 0) { errors.push({ code: 'CSS_UNCLOSED_COMMENT', message: 'CSS 注释未闭合' }); i = n; break; }
          i = end + 2;
          continue;
        }
        if (ch === '"' || ch === "'") { const s = readString(); prelude += s.raw; continue; }
        if (ch === '{') { i += 1; opened = true; break; }
        if (ch === ';') { i += 1; break; }
        if (ch === '}') break;
        prelude += ch;
        i += 1;
      }
      const text = prelude.trim();
      if (!opened) {
        if (!text) {
          if (i < n && src[i] === '}') {
            if (depth > 0) { i += 1; return list; }
            errors.push({ code: 'CSS_UNEXPECTED_BRACE', message: '多余的 }' });
            i += 1;
          }
          continue;
        }
        const atMatch = text.match(/^@([A-Za-z-]+)/);
        if (atMatch) {
          const name = atMatch[1].toLowerCase();
          list.push({ type: 'at', name, prelude: text, rules: [], decls: [] });
          if (name !== 'media') {
            errors.push({ code: 'CSS_AT_RULE_FORBIDDEN', message: `不允许的 @ 规则：@${name}` });
          } else if (!allowMedia) {
            errors.push({ code: 'CSS_AT_RULE_FORBIDDEN', message: '不允许 @media' });
          }
          if (i < n && src[i] === '}') { if (depth > 0) { i += 1; return list; } i += 1; }
          continue;
        }
        errors.push({ code: 'CSS_INVALID_RULE', message: `无效的 CSS 规则：${text.slice(0, 80)}` });
        if (i < n && src[i] === '}') { if (depth > 0) { i += 1; return list; } i += 1; }
        continue;
      }
      if (text.startsWith('@')) {
        const name = (text.match(/^@([A-Za-z-]+)/) || [])[1]?.toLowerCase() || '';
        if (name === 'media') {
          if (!allowMedia) errors.push({ code: 'CSS_AT_RULE_FORBIDDEN', message: '不允许 @media' });
          const inner = parseRules(depth + 1);
          list.push({ type: 'media', name, prelude: text, rules: inner, decls: [] });
        } else {
          parseRules(depth + 1);
          errors.push({ code: 'CSS_AT_RULE_FORBIDDEN', message: `不允许的 @ 规则：@${name || '?'}` });
          list.push({ type: 'at', name, prelude: text, rules: [], decls: [] });
        }
        continue;
      }
      const decls = parseDeclList();
      list.push({ type: 'rule', selectorText: text, selectors: splitSelectors(text), decls, prelude: text });
    }
  };

  const list = parseRules(0);
  return { rules: list, errors };
}

/* ------------------------------------------------------------------ */
/* 托管段解析 / 规范化                                                 */
/* ------------------------------------------------------------------ */

export function parseManagedCss(text) {
  const src = String(text ?? '');
  const errors = [];
  const markers = [];
  const re = /\/\*\s*sf:(base|blocks|theme):(start|end)\b[\s\S]*?\*\//g;
  let m;
  while ((m = re.exec(src))) {
    markers.push({ name: m[1], kind: m[2], start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  const byName = { base: { starts: [], ends: [] }, blocks: { starts: [], ends: [] }, theme: { starts: [], ends: [] } };
  for (const marker of markers) {
    if (!byName[marker.name]) continue;
    byName[marker.name][marker.kind === 'start' ? 'starts' : 'ends'].push(marker);
  }
  const sections = { base: null, blocks: null, theme: null };
  const spans = [];
  for (const name of SECTION_NAMES) {
    const starts = byName[name].starts;
    const ends = byName[name].ends;
    if (!starts.length && !ends.length) { sections[name] = null; continue; }
    if (starts.length !== 1 || ends.length !== 1) {
      errors.push({
        code: 'MANAGED_CSS_BROKEN', section: name,
        message: `托管段 sf:${name} 的开始/结束标记缺失或重复`,
      });
      continue;
    }
    const s = starts[0];
    const e = ends[0];
    if (s.start >= e.start) {
      errors.push({ code: 'MANAGED_CSS_BROKEN', section: name, message: `托管段 sf:${name} 的标记顺序错误` });
      continue;
    }
    const section = {
      name,
      startMarkerStart: s.start,
      startMarkerEnd: s.end,
      contentStart: s.end,
      contentEnd: e.start,
      endMarkerStart: e.start,
      endMarkerEnd: e.end,
      content: src.slice(s.end, e.start),
    };
    sections[name] = section;
    spans.push({ start: s.start, end: e.end, name });
  }
  spans.sort((a, b) => a.start - b.start);
  for (let k = 1; k < spans.length; k += 1) {
    if (spans[k].start < spans[k - 1].end) {
      errors.push({
        code: 'MANAGED_CSS_BROKEN',
        message: `托管段 sf:${spans[k - 1].name} 与 sf:${spans[k].name} 的标记交错`,
      });
      sections[spans[k].name] = null;
      sections[spans[k - 1].name] = null;
    }
  }
  return { ok: errors.length === 0, broken: errors.length > 0, errors, sections, src };
}

function assertManagedCssParsed(parsed) {
  if (parsed.broken) {
    const first = parsed.errors[0] || { message: '托管 CSS 段标记损坏' };
    throw new HttpError(409, `托管 CSS 段损坏：${first.message}`, 'MANAGED_CSS_BROKEN', { errors: parsed.errors });
  }
}

/** 校验 CSS 值是否含危险内容（expression/url 远程/javascript/!important 等） */
export function isSafeCssValue(value, options = {}) {
  const { allowLocalUrl = true } = options;
  const text = String(value ?? '');
  if (!text.trim()) return false;
  if (/!\s*important/i.test(text)) return false;
  if (/expression\s*\(/i.test(text)) return false;
  if (/javascript\s*:/i.test(text)) return false;
  if (/behavior\s*:/i.test(text)) return false;
  if (/-moz-binding/i.test(text)) return false;
  if (/@import/i.test(text)) return false;
  if (/<\/?\s*style/i.test(text)) return false;
  if (/[{};]/.test(text)) return false;
  if (/[\u0000-\u001f\u007f]/.test(text)) return false;
  const urls = [...text.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)];
  if (urls.length) {
    for (const m of urls) {
      const target = String(m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (!allowLocalUrl) return false;
      if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) return false;
    }
  }
  if (/url\s*\(/i.test(text) && !urls.length) return false;
  return true;
}

function normalizeBlockRuleId(selector) {
  const text = String(selector || '').trim();
  const m = text.match(/^\[data-sf-block=(?:"([^"]*)"|'([^']*)'|([^\]]*))\]$/);
  if (!m) return null;
  const id = String(m[1] ?? m[2] ?? m[3] ?? '').trim();
  return /^[a-z][a-z0-9-]{1,47}$/.test(id) ? id : null;
}

/**
 * 解析并规范化 sf:blocks 段内容：
 *  - 仅允许 `[data-sf-block="<id>"] { … }` 根规则（单选择器）；
 *  - 声明属性必须在 ALLOWED_BLOCK_PROPS 内，值必须安全；
 *  - 同一 ID 的多条规则归并（同名属性后者覆盖），按区块 ID 稳定排序。
 */
export function normalizeBlocksSection(content) {
  const parsed = parseCss(content, { allowMedia: false });
  const errors = [...parsed.errors];
  const styles = new Map(); // id -> Map(prop -> value)
  const order = [];
  const visitRule = (rule) => {
    if (rule.type !== 'rule') return;
    if (rule.selectors.length !== 1) {
      errors.push({ code: 'MANAGED_CSS_SELECTOR_INVALID', message: `sf:blocks 规则必须为单选择器：${rule.selectorText}` });
      return;
    }
    const id = normalizeBlockRuleId(rule.selectors[0]);
    if (!id) {
      errors.push({ code: 'MANAGED_CSS_SELECTOR_INVALID', message: `sf:blocks 仅允许 [data-sf-block="<id>"] 选择器：${rule.selectorText}` });
      return;
    }
    if (!styles.has(id)) { styles.set(id, new Map()); order.push(id); }
    const map = styles.get(id);
    for (const decl of rule.decls) {
      if (decl.important) {
        errors.push({ code: 'MANAGED_CSS_VALUE_INVALID', message: `sf:blocks 不允许 !important：${decl.prop}` });
        continue;
      }
      const prop = String(decl.prop || '').toLowerCase();
      if (!ALLOWED_BLOCK_PROPS.has(prop)) {
        errors.push({ code: 'MANAGED_CSS_PROP_INVALID', message: `sf:blocks 不允许属性 ${decl.prop}` });
        continue;
      }
      if (!isSafeCssValue(decl.value, { allowLocalUrl: true })) {
        errors.push({ code: 'MANAGED_CSS_VALUE_INVALID', message: `sf:blocks 属性 ${decl.prop} 的值不合法` });
        continue;
      }
      map.set(prop, decl.value.trim());
    }
  };
  for (const rule of parsed.rules) visitRule(rule);
  const ids = [...styles.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = [];
  for (const id of ids) {
    const map = styles.get(id);
    if (!map.size) continue;
    const decls = [...map.entries()].map(([prop, value]) => `${prop}: ${value};`).join(' ');
    lines.push(`[data-sf-block="${id}"] { ${decls} }`);
  }
  const normalized = lines.length ? `${lines.join('\n')}\n` : '';
  return { ok: errors.length === 0, errors, normalized, styles };
}

/** 仅校验 sf:blocks 段（不抛异常） */
export function validateBlocksSection(content) {
  return normalizeBlocksSection(content);
}

/** 解析托管 CSS 并取出区块样式表 { id: { prop: value } } */
export function extractBlockStyles(cssText) {
  const src = String(cssText ?? '');
  const parsed = parseManagedCss(src);
  let content = src;
  if (parsed.sections.blocks) content = parsed.sections.blocks.content;
  else if (/sf:blocks:start/.test(src)) return {};
  const result = normalizeBlocksSection(content);
  const out = {};
  for (const [id, map] of result.styles) out[id] = Object.fromEntries(map.entries());
  return out;
}

/** 判断 CSS 文本是否含托管段标记 */
export function hasManagedMarkers(text) {
  return /\/\*\s*sf:(base|blocks|theme):(start|end)\b/.test(String(text ?? ''));
}

function renderSectionText(name, content) {
  const [startMarker, endMarker] = SECTION_MARKERS[name];
  const inner = content ? `\n${content}` : '\n';
  return `${startMarker}${inner}${endMarker}`;
}

/** 默认（新建）sf-custom.css 内容：base + blocks + theme 三个托管段 */
export function defaultManagedCss() {
  const base = renderSectionText('base', `${SF_BASE_RULE}\n`);
  const blocks = renderSectionText('blocks', '');
  const theme = renderSectionText('theme', '');
  return `${base}\n\n${blocks}\n\n${theme}\n`;
}

/**
 * 规范化托管 CSS 供保存/模板应用：
 *  - 标记损坏 → 409 MANAGED_CSS_BROKEN
 *  - 缺失托管段 → 在文末插入（base 带强制隐藏规则，blocks/theme 为空段）
 *  - sf:base → 强制规范化为锁定规则
 *  - sf:blocks → 校验 + 归并 + 稳定排序（非法属性/选择器/值 → 409 MANAGED_CSS_INVALID）
 *  - sf:theme → 按受限模板 CSS 校验（仅保存/应用时）
 *  - 托管段之外的手工 CSS 字节级保留
 */
export function ensureManagedCss(text, options = {}) {
  const { validateTheme = true } = options || {};
  const src = String(text ?? '');
  if (!src) return defaultManagedCss();
  const parsed = parseManagedCss(src);
  assertManagedCssParsed(parsed);

  const replacements = [];
  const missing = [];
  // base
  if (parsed.sections.base) {
    replacements.push({
      start: parsed.sections.base.contentStart,
      end: parsed.sections.base.contentEnd,
      text: `\n${SF_BASE_RULE}\n`,
    });
  } else {
    missing.push(renderSectionText('base', `${SF_BASE_RULE}\n`));
  }
  // blocks
  if (parsed.sections.blocks) {
    const norm = normalizeBlocksSection(parsed.sections.blocks.content);
    if (!norm.ok) {
      const first = norm.errors[0] || { message: 'sf:blocks 内容不合法' };
      throw new HttpError(409, `sf:blocks 段不合法：${first.message}`, 'MANAGED_CSS_INVALID', { errors: norm.errors });
    }
    replacements.push({
      start: parsed.sections.blocks.contentStart,
      end: parsed.sections.blocks.contentEnd,
      text: norm.normalized ? `\n${norm.normalized}` : '\n',
    });
  } else {
    missing.push(renderSectionText('blocks', ''));
  }
  // theme
  if (parsed.sections.theme) {
    if (validateTheme) {
      const checked = validateTemplateCss(parsed.sections.theme.content, { allowDescendantSelectors: true });
      if (!checked.ok) {
        const first = checked.errors[0] || { message: 'sf:theme 内容不合法' };
        throw new HttpError(409, `sf:theme 段不合法：${first.message}`, 'MANAGED_CSS_INVALID', { errors: checked.errors });
      }
    }
  } else {
    missing.push(renderSectionText('theme', ''));
  }

  let out = src;
  replacements.sort((a, b) => b.start - a.start);
  for (const rep of replacements) {
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  if (missing.length) {
    if (!out.length) {
      out = `${missing.join('\n\n')}\n`;
    } else {
      const sep = out.endsWith('\n') ? '\n' : '\n\n';
      out = `${out}${sep}${missing.join('\n\n')}\n`;
    }
  }
  return out;
}

/** 写入/合并区块样式：updates = { blockId: { prop: value|null } } */
export function setBlockStyles(cssText, updates = {}) {
  const baseText = cssText && String(cssText).length ? String(cssText) : defaultManagedCss();
  const parsed = parseManagedCss(baseText);
  assertManagedCssParsed(parsed);
  const current = parsed.sections.blocks
    ? normalizeBlocksSection(parsed.sections.blocks.content)
    : { styles: new Map(), errors: [], ok: true };
  if (!current.ok) {
    const first = current.errors[0] || { message: 'sf:blocks 内容不合法' };
    throw new HttpError(409, `sf:blocks 段不合法：${first.message}`, 'MANAGED_CSS_INVALID', { errors: current.errors });
  }
  const styles = new Map();
  for (const [id, map] of current.styles) styles.set(id, new Map(map));
  for (const [blockId, decls] of Object.entries(updates || {})) {
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(blockId)) {
      throw new HttpError(400, `区块 ID 不合法：${blockId}`, 'BLOCK_ID_INVALID');
    }
    if (!styles.has(blockId)) styles.set(blockId, new Map());
    const map = styles.get(blockId);
    for (const [rawProp, rawValue] of Object.entries(decls || {})) {
      const prop = String(rawProp).toLowerCase();
      if (!ALLOWED_BLOCK_PROPS.has(prop)) {
        throw new HttpError(400, `sf:blocks 不允许属性 ${rawProp}`, 'MANAGED_CSS_PROP_INVALID');
      }
      if (rawValue === null || rawValue === undefined || rawValue === '') { map.delete(prop); continue; }
      const value = String(rawValue).trim();
      if (/!\s*important/i.test(value) || !isSafeCssValue(value, { allowLocalUrl: true })) {
        throw new HttpError(400, `区块属性 ${rawProp} 的值不合法`, 'MANAGED_CSS_VALUE_INVALID');
      }
      map.set(prop, value);
    }
    if (!map.size) styles.delete(blockId);
  }
  const ids = [...styles.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = [];
  for (const id of ids) {
    const map = styles.get(id);
    if (!map.size) continue;
    const decls = [...map.entries()].map(([prop, value]) => `${prop}: ${value};`).join(' ');
    lines.push(`[data-sf-block="${id}"] { ${decls} }`);
  }
  const normalized = lines.length ? `${lines.join('\n')}\n` : '';
  // 先在文本中替换 blocks 段内容，再交给 ensureManagedCss 做 base 规范化
  const section = parsed.sections.blocks;
  let next = baseText;
  if (section) {
    next = next.slice(0, section.contentStart) + (normalized ? `\n${normalized}` : '\n') + next.slice(section.contentEnd);
  } else {
    const sep = next.endsWith('\n') ? '\n' : '\n\n';
    next = `${next}${sep}${renderSectionText('blocks', normalized)}\n`;
  }
  return ensureManagedCss(next);
}

/** 生成单个区块的选择器（跨页隔离依赖全局唯一 ID） */
export function blockSelector(blockId) {
  return `[data-sf-block="${blockId}"]`;
}

/* ------------------------------------------------------------------ */
/* 受限模板 CSS 消毒                                                   */
/* ------------------------------------------------------------------ */

function isAllowedSimpleTemplateSelector(sel, requireRoot) {
  if (!sel || /[\s+~>]/.test(sel)) return false;
  const rootRe = /^(?:\[data-sf-block-type=(?:"[a-z][a-z0-9-]*"|'[a-z][a-z0-9-]*')\]|\[data-sf-block=(?:"[a-z][a-z0-9-]{1,47}"|'[a-z][a-z0-9-]{1,47}')\]|\.sf-[a-z][a-z0-9-]*)/;
  const tailRe = /^(?:\.sf-[a-z][a-z0-9-]*|\[data-sf-[a-z][a-z0-9-]*(?:=(?:"[^"\]]*"|'[^'\]]*'))?\])+$/;
  if (requireRoot) {
    const m = sel.match(rootRe);
    if (!m) return false;
    const rest = sel.slice(m[0].length);
    return !rest || tailRe.test(rest);
  }
  return tailRe.test(sel);
}

/**
 * 受限模板 CSS 选择器校验：
 *  - 默认严格要求复合选择器（与 Phase 1 验收一致）：[data-sf-block-type="…"]/[data-sf-block="…"]/.sf-*
 *    起始，其后可跟 .sf-* 或 [data-sf-*] 复合；
 *  - 传 allowDescendantSelectors:true 时允许后代/子代组合，其中每个复合段都必须是允许的 .sf-* /
 *    [data-sf-*]（首段仍必须以上述受控根起始），用于合规模板（§4.6 样例 `[data-sf-block-type="hero"] .sf-hero-eyebrow`）。
 */
function isAllowedTemplateSelector(selector, options = {}) {
  const allowDescendant = Boolean(options.allowDescendantSelectors);
  const sel = String(selector || '').trim();
  if (!sel) return false;
  if (/[\s>+~]/.test(sel)) {
    if (!allowDescendant) return false;
    if (/[+~]/.test(sel)) return false;
    if (/^>|>$|>>/.test(sel)) return false;
    const parts = sel.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter((part) => part && part !== '>');
    if (!parts.length) return false;
    return parts.every((part, idx) => isAllowedSimpleTemplateSelector(part, idx === 0));
  }
  return isAllowedSimpleTemplateSelector(sel, true);
}

/**
 * CSS 反斜杠转义解码（等价浏览器 tokenizer 的 consume escaped code point）：
 * `\\(?:[0-9a-fA-F]{1,6}\\s?|.)` → 对应字符；十六进制后最多消费一个空白（CRLF 视为一个）；
 * 反斜杠+换行是行续接（移除）；无效码点/U+0000 映射 U+FFFD。最多迭代 4 轮直到稳定，覆盖嵌套转义边界。
 */
export function decodeCssEscapes(input) {
  const once = (source) => {
    const src = String(source ?? '');
    let out = '';
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch !== '\\') { out += ch; i += 1; continue; }
      if (i + 1 >= src.length) { out += '\\'; break; }
      const next = src[i + 1];
      if (next === '\n' || next === '\f') { i += 2; continue; }
      if (next === '\r') { i += src[i + 2] === '\n' ? 3 : 2; continue; }
      if (/[0-9A-Fa-f]/.test(next)) {
        let j = i + 1;
        let hex = '';
        while (j < src.length && hex.length < 6 && /[0-9A-Fa-f]/.test(src[j])) {
          hex += src[j];
          j += 1;
        }
        if (j < src.length && /\s/.test(src[j])) {
          if (src[j] === '\r' && src[j + 1] === '\n') j += 2;
          else j += 1;
        }
        let cp = parseInt(hex, 16);
        if (!Number.isFinite(cp) || cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) cp = 0xFFFD;
        out += String.fromCodePoint(cp);
        i = j;
        continue;
      }
      out += next;
      i += 2;
    }
    return out;
  };
  let value = String(input ?? '');
  for (let i = 0; i < 4; i += 1) {
    const next = once(value);
    if (next === value) return value;
    value = next;
  }
  return value;
}

/** 从（已解码）CSS 值中剥离合法的 data:image url(...)，避免其 base64 中的 `//`/协议字样误报 */
export function stripValidDataImageUrls(value) {
  return String(value ?? '').replace(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (match, a, b, c) => {
    const target = String(a ?? b ?? c ?? '').trim();
    return /^data:image\//i.test(target) ? 'url()' : match;
  });
}

function validateCssDeclarationValue(decl, errors, codePrefix = 'TEMPLATE_CSS') {
  const rawProp = String(decl.prop || '');
  const prop = decodeCssEscapes(rawProp).toLowerCase();
  const rawValue = String(decl.value || '');
  const value = decodeCssEscapes(rawValue);
  if (decl.important || /!\s*important/i.test(value)) {
    errors.push({ code: `${codePrefix}_IMPORTANT`, message: `不允许 !important：${rawProp || prop}` });
  }
  if (prop === 'behavior' || prop === '-moz-binding' || prop === 'expression') {
    errors.push({ code: `${codePrefix}_DANGEROUS_PROP`, message: `不允许的危险 CSS 属性：${rawProp}` });
  }
  if (/expression\s*\(/i.test(value)) {
    errors.push({ code: `${codePrefix}_EXPRESSION`, message: '不允许 expression()' });
  }
  if (/javascript\s*:/i.test(value)) {
    errors.push({ code: `${codePrefix}_JAVASCRIPT`, message: '不允许 javascript: URL' });
  }
  if (/@import/i.test(value)) {
    errors.push({ code: `${codePrefix}_IMPORT`, message: '不允许 @import' });
  }
  // 可携带字符串 URL 的图片函数一律拒绝（image-set / -webkit-image-set / cross-fade / element / paint / image 等）
  const imageFnMatch = value.match(/(?:^|[^-\w])(?:(?:-(?:webkit|moz|ms|o)-)?(?:image-set|cross-fade|element|paint)\s*\(|image\s*\()/i);
  if (imageFnMatch) {
    errors.push({
      code: `${codePrefix}_IMAGE_FUNCTION_FORBIDDEN`,
      message: `不允许的图片函数（可携带外部 URL 字符串）：${imageFnMatch[0].trim()}`,
    });
  }
  const urlRe = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
  let um;
  while ((um = urlRe.exec(value))) {
    const target = String(um[1] ?? um[2] ?? um[3] ?? '').trim();
    if (!/^data:image\//i.test(target)) {
      errors.push({ code: `${codePrefix}_REMOTE_URL`, message: '只允许 data:image 图片 URL' });
    } else if (target.length > 32768) {
      errors.push({ code: `${codePrefix}_DATA_URI_TOO_LARGE`, message: 'data: 图片超过 32 KB 限制' });
    }
  }
  if (/url\s*\(/i.test(value) && !/url\s*\(/i.test(value.replace(/url\s*\([^)]*\)/gi, ''))) {
    // 若存在未闭合/无法解析的 url( 会在 parseCss 报括号错误；此处不重复
  }
  // 解码后的值拒绝 http:/https:/ftp: 及协议相对 //（剥离合法 data:image url 后）
  const withoutDataUrls = stripValidDataImageUrls(value);
  if (/(?:https?|ftp):/i.test(withoutDataUrls) || withoutDataUrls.includes('//')) {
    errors.push({ code: `${codePrefix}_EXTERNAL_URL`, message: '不允许外部 URL 或协议相对地址（含 CSS 转义解码后）' });
  }
  if (/[<>]/.test(value)) {
    errors.push({ code: `${codePrefix}_VALUE_INVALID`, message: `CSS 值包含非法字符：${rawProp}` });
  }
}

/**
 * 校验/消毒受限模板 CSS（theme.css / sf:theme 段）。
 * 允许普通规则与 @media；拒绝 @import/@font-face 等其它 @ 规则、!important、
 * 任何含 [hidden] 的选择器、非 [data-sf-block-type="…"]/[data-sf-block="…"]/.sf-* 组合的选择器、
 * 远程 url、expression()、behavior、javascript: 等。
 */
export function validateTemplateCss(css, options = {}) {
  const errors = [];
  const balance = checkCssBalance(css);
  if (!balance.ok) errors.push(...balance.errors);
  const parsed = parseCss(css, { allowMedia: true });
  for (const err of parsed.errors) {
    if (err.code === 'CSS_AT_RULE_FORBIDDEN') errors.push({ ...err, code: 'TEMPLATE_CSS_AT_RULE_FORBIDDEN' });
    else errors.push({ ...err, code: `TEMPLATE_${err.code || 'CSS_INVALID'}` });
  }
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.type === 'media') {
        if (rule.name !== 'media') {
          errors.push({ code: 'TEMPLATE_CSS_AT_RULE_FORBIDDEN', message: `不允许的 @ 规则：@${rule.name}` });
        }
        visit(rule.rules || []);
        continue;
      }
      if (rule.type === 'at') {
        errors.push({ code: 'TEMPLATE_CSS_AT_RULE_FORBIDDEN', message: `不允许的 @ 规则：@${rule.name}` });
        continue;
      }
      if (rule.type !== 'rule') continue;
      for (const sel of rule.selectors) {
        if (/\[\s*hidden\b/i.test(sel)) {
          errors.push({ code: 'TEMPLATE_CSS_HIDDEN_SELECTOR', message: `不允许包含 [hidden] 的选择器：${sel}` });
          continue;
        }
        if (!isAllowedTemplateSelector(sel, options)) {
          errors.push({ code: 'TEMPLATE_CSS_SELECTOR_FORBIDDEN', message: `选择器不在受限白名单内：${sel}` });
        }
      }
      for (const decl of rule.decls || []) {
        validateCssDeclarationValue(decl, errors, 'TEMPLATE_CSS');
      }
    }
  };
  visit(parsed.rules);
  // 去重（同一问题不要重复报两次）
  const seen = new Set();
  const unique = [];
  for (const err of errors) {
    const key = `${err.code}|${err.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(err);
  }
  return { ok: unique.length === 0, errors: unique };
}

export function sanitizeTemplateCss(css, options = {}) {
  const result = validateTemplateCss(css, options);
  return {
    ok: result.ok,
    css: result.ok ? String(css ?? '') : null,
    errors: result.errors,
  };
}

/** 若模板 CSS 不合法则抛 409/400（模板应用/保存时使用） */
export function assertTemplateCss(css, options = {}) {
  const result = validateTemplateCss(css, options);
  if (!result.ok) {
    const first = result.errors[0] || { message: '模板 CSS 不合法' };
    throw new HttpError(400, `模板 CSS 校验失败：${first.message}`, 'TEMPLATE_CSS_INVALID', { errors: result.errors });
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* 主题令牌（tokens）                                                  */
/* ------------------------------------------------------------------ */

export function validateTokenValue(name, value) {
  const kind = TOKEN_KINDS[name];
  if (!kind) return { ok: false, code: 'TOKEN_UNKNOWN', message: `未知令牌：${name}` };
  const text = String(value ?? '').trim();
  if (!text) return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 缺少值` };
  if (/[;{}<>]/.test(text) || /[\u0000-\u001f]/.test(text)) {
    return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 的值包含非法字符` };
  }
  if (/url\s*\(/i.test(text) || /expression\s*\(/i.test(text) || /javascript\s*:/i.test(text) || /!\s*important/i.test(text) || /@import/i.test(text)) {
    return { ok: false, code: 'TOKEN_VALUE_UNSAFE', message: `令牌 ${name} 的值不安全` };
  }
  if (kind === 'color') {
    const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
    const fn = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%+\-\s,/]+\)$/i;
    const named = NAMED_COLORS.has(text.toLowerCase());
    if (!hex.test(text) && !fn.test(text) && !named) {
      return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 不是合法颜色：${text}` };
    }
    return { ok: true };
  }
  if (kind === 'shadow') {
    const parts = splitTopLevel(text, ',');
    if (!parts.length) return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 不是合法阴影` };
    for (const part of parts) {
      const tokens = part.match(/(?:rgba?|hsla?)\([^()]*\)|[^\s]+/g) || [];
      if (tokens.length < 2) return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 不是合法阴影：${part}` };
      for (const tok of tokens) {
        const lower = tok.toLowerCase();
        if (lower === 'inset' || lower === 'none') continue;
        if (/^-?(?:\d+|\d*\.\d+)(?:px|rem|em|%|vh|vw)?$/.test(tok)) continue;
        if (/^#[0-9a-f]{3,8}$/i.test(tok)) continue;
        if (/^(?:rgba?|hsla?)\([^()]*\)$/i.test(tok)) continue;
        if (NAMED_COLORS.has(lower)) continue;
        return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 的阴影包含非法片段：${tok}` };
      }
    }
    return { ok: true };
  }
  if (kind === 'font') {
    const parts = splitTopLevel(text, ',');
    if (!parts.length) return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 不是合法字体栈` };
    for (const part of parts) {
      if (!/^(?:"[^"]+"|'[^']+'|[\p{L}\p{N}-][\p{L}\p{N} _.-]*)$/u.test(part)) {
        return { ok: false, code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 的字体栈不合法：${part}` };
      }
    }
    return { ok: true };
  }
  return { ok: false, code: 'TOKEN_UNKNOWN', message: `未知令牌类型：${name}` };
}

function normalizeThemeSelector(sel) {
  const compact = String(sel || '').replace(/\s+/g, '').toLowerCase();
  if (compact === ':root') return 'light';
  if (compact === "html[data-theme='dark']" || compact === 'html[data-theme="dark"]') return 'dark';
  return null;
}

/**
 * 解析 global.css 中 :root（light）与 html[data-theme='dark']（dark）内的白名单令牌。
 * 返回 { light:{ '--accent': {value, valueStart, valueEnd} }, dark:{...}, errors }。
 */
export function parseTokens(css) {
  const parsed = parseCss(css, { allowMedia: true });
  const light = {};
  const dark = {};
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.type === 'media') { visit(rule.rules || []); continue; }
      if (rule.type !== 'rule') continue;
      if (rule.selectors.length !== 1) continue;
      const mode = normalizeThemeSelector(rule.selectors[0]);
      if (!mode) continue;
      const target = mode === 'light' ? light : dark;
      for (const decl of rule.decls || []) {
        if (!TOKEN_NAME_SET.has(decl.prop)) continue;
        target[decl.prop] = {
          name: decl.prop,
          value: decl.value,
          valueStart: decl.valueStart,
          valueEnd: decl.valueEnd,
        };
      }
    }
  };
  visit(parsed.rules);
  return { light, dark, errors: parsed.errors };
}

/**
 * 只替换令牌声明值区间（浅色/深色），其余字节保持不变。
 * changes: { light?: { '--accent': '#...' }, dark?: { ... } }
 */
export function replaceTokens(css, changes = {}, options = {}) {
  const src = String(css ?? '');
  const balance = checkCssBalance(src);
  if (!balance.ok) {
    throw new HttpError(400, `CSS 校验失败：${balance.errors[0].message}`, 'CSS_INVALID', { errors: balance.errors });
  }
  const parsed = parseTokens(src);
  const replacements = [];
  for (const mode of ['light', 'dark']) {
    const updates = changes?.[mode];
    if (!updates || typeof updates !== 'object') continue;
    for (const [name, rawValue] of Object.entries(updates)) {
      if (!TOKEN_NAME_SET.has(name)) {
        throw new HttpError(400, `未知令牌：${name}`, 'TOKEN_UNKNOWN');
      }
      const valid = validateTokenValue(name, rawValue);
      if (!valid.ok) throw new HttpError(400, valid.message, valid.code);
      const target = parsed[mode][name];
      if (!target) {
        if (options.allowMissing) continue;
        throw new HttpError(400, `未找到令牌声明（${mode}）：${name}`, 'TOKEN_NOT_FOUND');
      }
      replacements.push({ start: target.valueStart, end: target.valueEnd, text: String(rawValue).trim() });
    }
  }
  replacements.sort((a, b) => b.start - a.start);
  let out = src;
  for (const rep of replacements) {
    if (rep.start < 0 || rep.end < rep.start) continue;
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  return out;
}

/** 校验模板 tokens.json 结构：{ light: {token:value}, dark: {token:value} } */
export function validateTokensObject(tokens) {
  const errors = [];
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) {
    return { ok: false, errors: [{ code: 'TOKENS_INVALID', message: 'tokens 必须为对象' }] };
  }
  for (const key of Object.keys(tokens)) {
    if (!['light', 'dark'].includes(key)) {
      errors.push({ code: 'TOKENS_INVALID', message: `未知顶层字段：${key}` });
    }
  }
  for (const mode of ['light', 'dark']) {
    const group = tokens[mode];
    if (group === undefined) continue;
    if (!group || typeof group !== 'object' || Array.isArray(group)) {
      errors.push({ code: 'TOKENS_INVALID', message: `${mode} 必须为对象` });
      continue;
    }
    for (const [name, value] of Object.entries(group)) {
      if (!TOKEN_NAME_SET.has(name)) {
        errors.push({ code: 'TOKEN_UNKNOWN', message: `未知令牌：${name}` });
        continue;
      }
      if (typeof value !== 'string') {
        errors.push({ code: 'TOKEN_VALUE_INVALID', message: `令牌 ${name} 的值必须为字符串` });
        continue;
      }
      const valid = validateTokenValue(name, value);
      if (!valid.ok) errors.push({ code: valid.code, message: valid.message });
    }
  }
  return { ok: errors.length === 0, errors };
}
