/**
 * 页面编辑器 · 样式纯逻辑（主题令牌 / sf-custom.css 托管段 / 区块样式）。
 * 纯逻辑：不访问 DOM / Node 内置模块，可在浏览器与 Node 单测中直接导入。
 *
 * 规则与后端 src/page-editor/managed-css.mjs 对齐：
 *  - 令牌白名单与值校验（颜色/阴影/字体栈；禁止 url()/expression()/!important/分号等）
 *  - sf:blocks 仅允许 `[data-sf-block="<全局唯一 ID>"] { prop: value; ... }`，属性白名单 + 安全值校验，
 *    按区块 ID 稳定排序、同名属性后者覆盖；只替换 sf:blocks 段内容，其它字节保留
 *  - 主题令牌仅整站（X1）：只改 global.css 中 :root / html[data-theme='dark'] 的值区间
 */

export const TOKEN_NAMES = [
  '--bg', '--paper', '--ink', '--muted', '--faint', '--line', '--line-strong',
  '--accent', '--accent-soft', '--shadow', '--serif', '--sans', '--mono',
];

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

/** 属性面板暴露的常用区块样式字段（都来自 ALLOWED_BLOCK_PROPS） */
export const BLOCK_STYLE_FIELDS = [
  { prop: 'padding-block', label: '内边距（padding-block）', placeholder: '例如 24px 或 16px 32px' },
  { prop: 'padding-inline', label: '左右内边距（padding-inline）', placeholder: '例如 20px' },
  { prop: 'margin-block', label: '外边距（margin-block）', placeholder: '例如 0 0 24px' },
  { prop: 'background-color', label: '背景色', placeholder: '例如 #fffdf8 或 var(--paper)' },
  { prop: 'color', label: '文字颜色', placeholder: '例如 #221f1a 或 var(--ink)' },
  { prop: 'border', label: '边框', placeholder: '例如 1px solid #e4dacb' },
  { prop: 'border-radius', label: '圆角', placeholder: '例如 14px' },
  { prop: 'font-size', label: '字号', placeholder: '例如 1.05rem' },
  { prop: 'font-weight', label: '字重', placeholder: '例如 600' },
  { prop: 'line-height', label: '行高', placeholder: '例如 1.7' },
  { prop: 'letter-spacing', label: '字间距', placeholder: '例如 0.02em' },
  { prop: 'text-align', label: '对齐', placeholder: 'left / center / right' },
  { prop: 'max-width', label: '最大宽度', placeholder: '例如 760px' },
  { prop: 'gap', label: '间距（gap）', placeholder: '例如 16px' },
];

export const SF_BASE_START = '/* sf:base:start（锁定：页面编辑器强制规则，保存时由服务端校验/补齐，请勿删除或修改） */';
export const SF_BASE_END = '/* sf:base:end */';
export const SF_BLOCKS_START = '/* sf:blocks:start（由页面编辑器维护：区块属性 → 规则；按区块全局唯一 ID 归并、稳定排序；可手动编辑但保存时会被规范化） */';
export const SF_BLOCKS_END = '/* sf:blocks:end */';
export const SF_THEME_START = '/* sf:theme:start（由模板应用写入，整段替换；scope=site 的 theme.css；仅整站） */';
export const SF_THEME_END = '/* sf:theme:end */';
export const SF_BASE_RULE = '[data-sf-block][hidden] { display: none !important; }';

const BLOCK_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;

/* ------------------------------------------------------------------ */
/* 基础 CSS 扫描辅助                                                   */
/* ------------------------------------------------------------------ */

function skipString(css, i) {
  const quote = css[i];
  let j = i + 1;
  while (j < css.length) {
    if (css[j] === '\\') { j += 2; continue; }
    if (css[j] === quote) return j + 1;
    j += 1;
  }
  return css.length;
}

/** 基础括号/字符串/注释配对检查 */
export function checkCssBalance(css) {
  const src = String(css ?? '');
  const errors = [];
  const stack = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 注释未闭合' }); return { ok: false, errors }; }
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipString(src, i);
      if (end > src.length || src[end - 1] !== ch) { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 字符串未闭合' }); return { ok: false, errors }; }
      i = end;
      continue;
    }
    if (ch === '{') { stack.push(i); i += 1; continue; }
    if (ch === '}') {
      if (!stack.length) { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 出现多余的 }' }); return { ok: false, errors }; }
      stack.pop();
      i += 1;
      continue;
    }
    i += 1;
  }
  if (stack.length) errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 花括号未闭合' });
  return { ok: errors.length === 0, errors };
}

/** 扫描顶层规则块（跳过注释/字符串；嵌套块整体跳过，如 @media） */
function scanRules(css) {
  const src = String(css ?? '');
  const rules = [];
  const errors = [];
  let i = 0;
  let selectorStart = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 注释未闭合' }); break; }
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") { i = skipString(src, i); continue; }
    if (ch === ';') { selectorStart = i + 1; i += 1; continue; }
    if (ch === '}') { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 出现多余的 }' }); break; }
    if (ch === '{') {
      const selector = src.slice(selectorStart, i).trim();
      let depth = 1;
      let j = i + 1;
      let bodyEnd = -1;
      while (j < src.length) {
        const c = src[j];
        if (c === '/' && src[j + 1] === '*') {
          const end = src.indexOf('*/', j + 2);
          if (end < 0) break;
          j = end + 2;
          continue;
        }
        if (c === '"' || c === "'") { j = skipString(src, j); continue; }
        if (c === '{') depth += 1;
        else if (c === '}') {
          depth -= 1;
          if (depth === 0) { bodyEnd = j; break; }
        }
        j += 1;
      }
      if (bodyEnd < 0) { errors.push({ code: 'CSS_UNBALANCED', message: 'CSS 花括号未闭合' }); break; }
      rules.push({ selector, bodyStart: i + 1, bodyEnd });
      i = bodyEnd + 1;
      selectorStart = i;
      continue;
    }
    i += 1;
  }
  return { rules, errors };
}

/** 解析规则体中的声明（顶层分号分隔，处理字符串/注释/括号） */
function parseDeclarations(css, bodyStart, bodyEnd) {
  const decls = [];
  const src = String(css);
  let segStart = bodyStart;
  let i = bodyStart;
  let paren = 0;
  const push = (end) => {
    const raw = src.slice(segStart, end);
    const m = /^(\s*)(--[A-Za-z0-9-]+|[A-Za-z-]+)\s*:\s*/.exec(raw);
    if (m) {
      const name = m[2];
      const valueStart = segStart + m[0].length;
      let valueEnd = end;
      while (valueEnd > valueStart && /\s/.test(src[valueEnd - 1])) valueEnd -= 1;
      decls.push({
        name,
        value: src.slice(valueStart, valueEnd),
        valueStart,
        valueEnd,
        raw,
        important: /!\s*important\s*$/i.test(raw),
      });
    }
    segStart = end + 1;
  };
  while (i < bodyEnd) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? bodyEnd : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") { i = skipString(src, i); continue; }
    if (ch === '(') { paren += 1; i += 1; continue; }
    if (ch === ')') { if (paren > 0) paren -= 1; i += 1; continue; }
    if (ch === ';' && paren === 0) { push(i); i += 1; continue; }
    i += 1;
  }
  if (segStart < bodyEnd) push(bodyEnd);
  return decls;
}

/* ------------------------------------------------------------------ */
/* 主题令牌（仅整站，X1）                                              */
/* ------------------------------------------------------------------ */

function normalizeThemeSelector(selector) {
  const compact = String(selector || '').replace(/\s+/g, '').toLowerCase();
  if (compact === ':root') return 'light';
  if (compact === "html[data-theme='dark']" || compact === 'html[data-theme="dark"]') return 'dark';
  return null;
}

/** 解析 global.css 中 :root / html[data-theme='dark'] 的白名单令牌（含值区间） */
export function parseTokenDeclarations(css) {
  const src = String(css ?? '');
  const { rules, errors } = scanRules(src);
  const light = {};
  const dark = {};
  for (const rule of rules) {
    const mode = normalizeThemeSelector(rule.selector);
    if (!mode) continue;
    const target = mode === 'light' ? light : dark;
    for (const decl of parseDeclarations(src, rule.bodyStart, rule.bodyEnd)) {
      if (!TOKEN_NAMES.includes(decl.name)) continue;
      target[decl.name] = {
        name: decl.name,
        value: decl.value,
        valueStart: decl.valueStart,
        valueEnd: decl.valueEnd,
      };
    }
  }
  const flat = {
    light: Object.fromEntries(Object.entries(light).map(([name, item]) => [name, item.value])),
    dark: Object.fromEntries(Object.entries(dark).map(([name, item]) => [name, item.value])),
  };
  return { light, dark, values: flat, errors };
}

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

function splitTopLevel(text, sep) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') { i += 1; if (i < text.length) cur += text[i]; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') { depth += 1; cur += ch; continue; }
    if (ch === ')') { if (depth > 0) depth -= 1; cur += ch; continue; }
    if (ch === sep && depth === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = '';
      continue;
    }
    cur += ch;
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * 只替换指定令牌声明值区间；其余字节保持不变。
 * 返回 { ok, css, error? }。
 */
export function setTokenValue(css, mode, name, value) {
  const src = String(css ?? '');
  if (mode !== 'light' && mode !== 'dark') {
    return { ok: false, code: 'TOKEN_MODE_INVALID', message: '令牌模式必须为 light 或 dark' };
  }
  if (!TOKEN_NAMES.includes(name)) {
    return { ok: false, code: 'TOKEN_UNKNOWN', message: `未知令牌：${name}` };
  }
  const checked = validateTokenValue(name, value);
  if (!checked.ok) return { ok: false, code: checked.code, message: checked.message };
  const parsed = parseTokenDeclarations(src);
  if (parsed.errors.length) {
    return { ok: false, code: 'CSS_UNBALANCED', message: parsed.errors[0].message || 'CSS 结构不完整' };
  }
  const target = parsed[mode][name];
  if (!target) {
    const selectorLabel = mode === 'light' ? ':root' : 'html[data-theme="dark"]';
    return { ok: false, code: 'TOKEN_NOT_FOUND', message: `未在 ${selectorLabel} 中找到令牌 ${name}` };
  }
  const nextValue = String(value).trim();
  const out = src.slice(0, target.valueStart) + nextValue + src.slice(target.valueEnd);
  return { ok: true, css: out, value: nextValue };
}

/* ------------------------------------------------------------------ */
/* sf-custom.css 托管段与区块样式                                      */
/* ------------------------------------------------------------------ */

export function parseManagedSections(css) {
  const src = String(css ?? '');
  const errors = [];
  const markers = [];
  const re = /\/\*\s*sf:(base|blocks|theme):(start|end)\b[\s\S]*?\*\//g;
  let m;
  while ((m = re.exec(src))) {
    markers.push({ name: m[1], kind: m[2], start: m.index, end: m.index + m[0].length });
  }
  const byName = { base: { starts: [], ends: [] }, blocks: { starts: [], ends: [] }, theme: { starts: [], ends: [] } };
  for (const marker of markers) byName[marker.name][marker.kind === 'start' ? 'starts' : 'ends'].push(marker);
  const sections = { base: null, blocks: null, theme: null };
  for (const name of ['base', 'blocks', 'theme']) {
    const { starts, ends } = byName[name];
    if (!starts.length && !ends.length) continue;
    if (starts.length !== 1 || ends.length !== 1) {
      errors.push({ code: 'MANAGED_CSS_BROKEN', section: name, message: `托管段 sf:${name} 的开始/结束标记缺失或重复` });
      continue;
    }
    const s = starts[0];
    const e = ends[0];
    if (s.start >= e.start) {
      errors.push({ code: 'MANAGED_CSS_BROKEN', section: name, message: `托管段 sf:${name} 的标记顺序错误` });
      continue;
    }
    sections[name] = { name, contentStart: s.end, contentEnd: e.start, content: src.slice(s.end, e.start) };
  }
  return { ok: errors.length === 0, errors, sections };
}

/** 区块属性值安全校验（对齐后端 isSafeCssValue，允许站内本地 url(/...)） */
export function isSafeBlockValue(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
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
    for (const u of urls) {
      const target = String(u[1] ?? u[2] ?? u[3] ?? '').trim();
      if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) return false;
    }
  }
  if (/url\s*\(/i.test(text) && !urls.length) return false;
  return true;
}

function parseBlockSelector(selector) {
  const text = String(selector || '').trim();
  const m = text.match(/^\[data-sf-block=(?:"([^"]*)"|'([^']*)'|([^\]]*))\]$/);
  if (!m) return null;
  const id = String(m[1] ?? m[2] ?? m[3] ?? '').trim();
  return BLOCK_ID_RE.test(id) ? id : null;
}

/** 解析 sf:blocks 段内容为 { rules: { id: { prop: value } }, errors } */
export function extractBlockRules(blocksContent) {
  const src = String(blocksContent ?? '');
  const { rules: cssRules, errors } = scanRules(src);
  const ruleMap = {};
  if (errors.length) return { ok: false, errors, rules: {} };
  for (const rule of cssRules) {
    const id = parseBlockSelector(rule.selector);
    if (!id) {
      errors.push({ code: 'MANAGED_CSS_SELECTOR_INVALID', message: `sf:blocks 仅允许 [data-sf-block="<id>"] 选择器：${rule.selector}` });
      continue;
    }
    const decls = parseDeclarations(src, rule.bodyStart, rule.bodyEnd);
    if (!ruleMap[id]) ruleMap[id] = {};
    for (const decl of decls) {
      const prop = String(decl.name || '').toLowerCase();
      if (decl.important) {
        errors.push({ code: 'MANAGED_CSS_VALUE_INVALID', message: `sf:blocks 不允许 !important：${prop}` });
        continue;
      }
      if (!ALLOWED_BLOCK_PROPS.has(prop)) {
        errors.push({ code: 'MANAGED_CSS_PROP_INVALID', message: `sf:blocks 不允许属性 ${decl.name}` });
        continue;
      }
      const value = String(decl.value || '').trim();
      if (!isSafeBlockValue(value)) {
        errors.push({ code: 'MANAGED_CSS_VALUE_INVALID', message: `sf:blocks 属性 ${prop} 的值不合法` });
        continue;
      }
      ruleMap[id][prop] = value;
    }
  }
  return { ok: errors.length === 0, errors, rules: ruleMap };
}

function serializeBlockRules(rules) {
  const ids = Object.keys(rules).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = [];
  for (const id of ids) {
    const entries = Object.entries(rules[id] || {});
    if (!entries.length) continue;
    const decls = entries.map(([prop, value]) => `${prop}: ${value};`).join(' ');
    lines.push(`[data-sf-block="${id}"] { ${decls} }`);
  }
  return lines.length ? `\n${lines.join('\n')}\n` : '\n';
}

/**
 * 从 sf-custom.css 读取全部区块样式规则（含托管段解析）。
 * 返回 { ok, rules, css? , error? }。
 */
export function readBlockStyles(css) {
  const src = String(css ?? '');
  const parsed = parseManagedSections(src);
  if (!parsed.ok) return { ok: false, errors: parsed.errors, rules: {}, code: 'MANAGED_CSS_BROKEN' };
  if (!parsed.sections.blocks) return { ok: false, errors: [{ code: 'MANAGED_CSS_MISSING', message: '未找到 sf:blocks 托管段' }], rules: {}, code: 'MANAGED_CSS_MISSING' };
  const extracted = extractBlockRules(parsed.sections.blocks.content);
  return extracted.ok ? { ok: true, rules: extracted.rules, errors: [] } : { ok: false, errors: extracted.errors, rules: {}, code: 'MANAGED_CSS_INVALID' };
}

/**
 * 设置某区块的样式声明（updates: { prop: value }；value 传空字符串表示删除该属性）。
 * 只重写 sf:blocks 段内容，其余字节（含 sf:base/sf:theme 与手工 CSS）保持不变；
 * 规则按区块 ID 稳定排序、同名属性覆盖。
 */
export function setBlockStyles(css, blockId, updates = {}) {
  const src = String(css ?? '');
  if (!BLOCK_ID_RE.test(String(blockId || ''))) {
    return { ok: false, code: 'BLOCK_ID_INVALID', message: `区块 ID 不合法：${blockId}` };
  }
  const parsed = parseManagedSections(src);
  if (!parsed.ok) return { ok: false, code: 'MANAGED_CSS_BROKEN', errors: parsed.errors, message: parsed.errors[0]?.message || '托管 CSS 段损坏' };
  if (!parsed.sections.blocks) {
    return { ok: false, code: 'MANAGED_CSS_MISSING', message: '未找到 sf:blocks 托管段，无法写入区块样式' };
  }
  const extracted = extractBlockRules(parsed.sections.blocks.content);
  if (!extracted.ok) {
    return { ok: false, code: 'MANAGED_CSS_INVALID', errors: extracted.errors, message: extracted.errors[0]?.message || 'sf:blocks 段内容不合法' };
  }
  const rules = {};
  for (const [id, decls] of Object.entries(extracted.rules)) rules[id] = { ...decls };
  const current = rules[blockId] ? { ...rules[blockId] } : {};
  for (const [rawProp, rawValue] of Object.entries(updates || {})) {
    const prop = String(rawProp || '').trim().toLowerCase();
    if (!ALLOWED_BLOCK_PROPS.has(prop)) {
      return { ok: false, code: 'MANAGED_CSS_PROP_INVALID', message: `不允许的区块样式属性：${prop}` };
    }
    const value = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
    if (!value) { delete current[prop]; continue; }
    if (!isSafeBlockValue(value)) {
      return { ok: false, code: 'MANAGED_CSS_VALUE_INVALID', message: `样式 ${prop} 的值不合法（禁止 !important/url(http…)/expression/分号等）` };
    }
    current[prop] = value;
  }
  if (Object.keys(current).length) rules[blockId] = current;
  else delete rules[blockId];
  const content = serializeBlockRules(rules);
  const out = src.slice(0, parsed.sections.blocks.contentStart) + content + src.slice(parsed.sections.blocks.contentEnd);
  return { ok: true, css: out, rules };
}

export function blockStyleSelector(blockId) {
  return `[data-sf-block="${blockId}"]`;
}

export default {
  TOKEN_NAMES,
  TOKEN_KINDS,
  ALLOWED_BLOCK_PROPS,
  BLOCK_STYLE_FIELDS,
  SF_BASE_START,
  SF_BASE_END,
  SF_BLOCKS_START,
  SF_BLOCKS_END,
  SF_THEME_START,
  SF_THEME_END,
  SF_BASE_RULE,
  checkCssBalance,
  parseTokenDeclarations,
  validateTokenValue,
  setTokenValue,
  parseManagedSections,
  isSafeBlockValue,
  extractBlockRules,
  readBlockStyles,
  setBlockStyles,
  blockStyleSelector,
};
