/**
 * SiteForge v1 受限模板包内容消毒/校验：
 *  - blocks/*.html：单根元素、data-sf-block-type（禁止 protected/保留类型、禁止 data-sf-block/
 *    required/replaceable/bind/slot）、语义标签/属性白名单、禁止脚本/事件/外链/表达式/表单/
 *    iframe/svg 等；占位符仅允许白名单键且只能出现在文本或值恰为单个占位符的 alt/title/aria-label；
 *    可见敏感内容扫描。
 *  - theme/theme.css：复用 managed-css 受限模板 CSS 校验（允许 §4.6 合规后代选择器）+ 外部链接/
 *    敏感内容扫描。
 *  - theme/tokens.json：白名单令牌与值类型校验。
 */
import { detectSensitiveContent } from '../../projects.mjs';
import {
  ALLOWED_BLOCK_PROPS, isSafeCssValue, validateTemplateCss, validateTokensObject, TOKEN_NAME_SET,
  decodeCssEscapes, stripValidDataImageUrls,
} from '../managed-css.mjs';

export const PLACEHOLDER_KEYS = ['title', 'description', 'author', 'brand', 'footer', 'email', 'github'];
export const PLACEHOLDER_KEY_SET = new Set(PLACEHOLDER_KEYS);

/** 模板 v1 不允许作为片段根区块类型的受保护/保留类型 */
export const PROTECTED_FRAGMENT_TYPES = new Set([
  'prose', 'article-head', 'article-foot', 'post-list', 'tag-cloud',
  'main', 'site-header', 'site-nav', 'site-footer',
]);

export const ALLOWED_HTML_TAGS = new Set([
  'section', 'div', 'header', 'footer', 'article', 'aside',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a',
  'ul', 'ol', 'li', 'figure', 'figcaption', 'img',
  'strong', 'em', 'small', 'br', 'hr',
  'blockquote', 'cite', 'time', 'code', 'pre',
]);

const VOID_TAGS = new Set(['img', 'br', 'hr']);
const FORBIDDEN_TAGS = new Map([
  ['script', '不允许 <script> 标签（SiteForge v1 模板包不支持脚本）'],
  ['style', '不允许 <style> 标签（请将样式写入 theme/theme.css 或受限 style 属性）'],
  ['iframe', '不允许 <iframe> 标签'],
  ['object', '不允许 <object> 标签'],
  ['embed', '不允许 <embed> 标签'],
  ['form', '不允许 <form> 标签'],
  ['input', '不允许 <input> 标签'],
  ['button', '不允许 <button> 标签'],
  ['select', '不允许 <select> 标签'],
  ['textarea', '不允许 <textarea> 标签'],
  ['link', '不允许 <link> 标签'],
  ['meta', '不允许 <meta> 标签'],
  ['base', '不允许 <base> 标签'],
  ['svg', '不允许 <svg> 标签（外链/脚本风险）'],
  ['math', '不允许 <math> 标签'],
  ['video', '不允许 <video> 标签'],
  ['audio', '不允许 <audio> 标签'],
  ['source', '不允许 <source> 标签'],
  ['canvas', '不允许 <canvas> 标签'],
  ['noscript', '不允许 <noscript> 标签'],
  ['template', '不允许 <template> 标签'],
  ['frame', '不允许 <frame> 标签'],
  ['frameset', '不允许 <frameset> 标签'],
  ['applet', '不允许 <applet> 标签'],
]);

const FORBIDDEN_FRAGMENT_ATTRS = new Set([
  'data-sf-block', 'data-sf-required', 'data-sf-replaceable', 'data-sf-bind', 'data-sf-slot',
]);

const BLOCK_TYPE_RE = /^[a-z][a-z0-9-]{0,47}$/;
const FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CLASS_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const ROLE_RE = /^[a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*)*$/;
const EXTERNAL_URL_RE = /(?:https?|ftp):\/\//i;
const PLACEHOLDER_TOKEN_RE = /\{\{site\.([a-z][a-z0-9_]*)\}\}/g;
const PLACEHOLDER_EXACT_RE = /^\{\{site\.([a-z][a-z0-9_]*)\}\}$/;

/**
 * HTML 字符引用（numeric + 常见 named entities）解码，用于 href/src 安全校验。
 * 覆盖十进制/十六进制数字实体（`&#106;` / `&#x6a;`，含省略分号形态）与常见命名实体
 * （`&colon;`/`&sol;`/`&amp;`/`&Tab;`/`&NewLine;` 等）；单次解码（不递归）。
 */
const NAMED_HTML_ENTITIES = Object.freeze({
  amp: '&', AMP: '&',
  lt: '<', LT: '<',
  gt: '>', GT: '>',
  quot: '"', QUOT: '"',
  apos: "'",
  colon: ':', Colon: ':',
  sol: '/', bsol: '\\',
  Tab: '\t', tab: '\t',
  NewLine: '\n', newline: '\n',
  nbsp: '\u00a0', NBSP: '\u00a0',
  excl: '!', num: '#', dollar: '$', percnt: '%', ast: '*', plus: '+',
  comma: ',', period: '.', semi: ';', equals: '=', quest: '?', commat: '@',
  lsqb: '[', rsqb: ']', lowbar: '_', grave: '`', lcub: '{', rcub: '}',
  vert: '|', tilde: '~', hyphen: '-', dash: '-',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', times: '\u00d7', divide: '\u00f7',
  deg: '\u00b0', middot: '\u00b7', laquo: '\u00ab', raquo: '\u00bb',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026',
});
const NAMED_HTML_ENTITY_NAMES = Object.keys(NAMED_HTML_ENTITIES).sort((a, b) => b.length - a.length);

export function decodeHtmlCharacterReferences(input) {
  const src = String(input ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const amp = src.indexOf('&', i);
    if (amp < 0) { out += src.slice(i); break; }
    out += src.slice(i, amp);
    i = amp;
    let matched = false;
    const numeric = src.slice(i).match(/^&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/);
    if (numeric) {
      const cp = numeric[1] !== undefined ? parseInt(numeric[1], 16) : parseInt(numeric[2], 10);
      let ch = '\uFFFD';
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF)) {
        try { ch = String.fromCodePoint(cp); } catch { ch = '\uFFFD'; }
      }
      out += ch;
      i += numeric[0].length;
      matched = true;
    }
    if (!matched) {
      for (const name of NAMED_HTML_ENTITY_NAMES) {
        const withSemi = `&${name};`;
        if (src.startsWith(withSemi, i)) {
          out += NAMED_HTML_ENTITIES[name];
          i += withSemi.length;
          matched = true;
          break;
        }
        const bare = `&${name}`;
        if (src.startsWith(bare, i)) {
          const next = src[i + bare.length] || '';
          if (!/[A-Za-z0-9=]/.test(next)) {
            out += NAMED_HTML_ENTITIES[name];
            i += bare.length;
            matched = true;
            break;
          }
        }
      }
    }
    if (!matched) { out += '&'; i += 1; }
  }
  return out;
}

/** 多重实体编码边界：迭代解码直到稳定（上限 32 轮，规避自引用/超长输入）。 */
export function decodeHtmlCharacterReferencesDeep(input) {
  let value = String(input ?? '');
  for (let i = 0; i < 32; i += 1) {
    const next = decodeHtmlCharacterReferences(value);
    if (next === value) return value;
    value = next;
  }
  return value;
}

function escapeHtmlTextLocal(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * 轻量严格的 HTML 片段解析器（非完整 HTML 容错解析）：
 * 返回 { ok, errors, root, elements, textTokens, commentTokens }。
 * 元素记录属性/源码区间，供消毒校验与占位符改写复用。
 */
export function parseHtmlFragment(html) {
  const src = String(html ?? '');
  const n = src.length;
  const errors = [];
  const elements = [];
  const textTokens = [];
  const commentTokens = [];
  const topLevelNodes = [];
  const stack = [];
  let i = 0;
  const pushNode = (node) => {
    if (stack.length) {
      if (node.type === 'element') stack[stack.length - 1].children.push(node);
    } else {
      topLevelNodes.push(node);
    }
  };
  while (i < n && errors.length < 20) {
    const ch = src[i];
    if (ch !== '<') {
      const start = i;
      while (i < n && src[i] !== '<') i += 1;
      const text = src.slice(start, i);
      const tok = { type: 'text', start, end: i, text, parent: stack.length ? stack[stack.length - 1] : null };
      textTokens.push(tok);
      if (!stack.length) topLevelNodes.push(tok);
      continue;
    }
    if (src.startsWith('<!--', i)) {
      // HTML5 严格注释边界：拒绝 abrupt 注释 <!--> / <!--->，注释文本不允许包含 "--"（覆盖 --!> 与内部 "--"）
      if (src[i + 4] === '>' || src.startsWith('->', i + 4)) {
        errors.push('不允许 abrupt HTML 注释（<!--> / <!--->）');
        break;
      }
      const end = src.indexOf('-->', i + 4);
      if (end < 0) { errors.push('HTML 注释未闭合'); break; }
      const commentText = src.slice(i + 4, end);
      const rawComment = src.slice(i, end + 3);
      if (commentText.includes('--')) {
        errors.push('HTML 注释文本不允许包含 "--"（防 --!> / 内部 "--" 造成解析边界不一致）');
        break;
      }
      if (commentText.startsWith('-') || commentText.startsWith('>')) {
        errors.push('HTML 注释文本不能以 "-" 或 ">" 开头');
        break;
      }
      if (!/^<!--(?:(?!--)[\s\S])*-->$/.test(rawComment)) {
        errors.push('HTML 注释格式不符合严格 HTML5 规则');
        break;
      }
      const tok = { type: 'comment', start: i, end: end + 3, text: commentText, parent: stack.length ? stack[stack.length - 1] : null };
      commentTokens.push(tok);
      pushNode(tok);
      i = end + 3;
      continue;
    }
    if (src.startsWith('<!', i) || src.startsWith('<?', i)) {
      errors.push('片段不允许 DOCTYPE、CDATA 或处理指令');
      break;
    }
    if (src[i + 1] === '/') {
      const m = src.slice(i).match(/^<\/\s*([A-Za-z][A-Za-z0-9-]*)\s*>/);
      if (!m) { errors.push('非法的闭合标签'); break; }
      const name = m[1].toLowerCase();
      if (!stack.length) { errors.push(`多余的闭合标签 </${name}>`); i += m[0].length; continue; }
      const top = stack[stack.length - 1];
      if (top.lower !== name) {
        errors.push(`标签未正确闭合：</${name}> 与 <${top.lower}> 不匹配`);
        break;
      }
      stack.pop();
      top.closeStart = i;
      top.closeEnd = i + m[0].length;
      i += m[0].length;
      continue;
    }
    const openMatch = src.slice(i).match(/^<([A-Za-z][A-Za-z0-9-]*)/);
    if (!openMatch) { errors.push('片段包含非法字符 “<”'); break; }
    const tagName = openMatch[1];
    const lower = tagName.toLowerCase();
    let j = i + 1 + tagName.length;
    const attrs = [];
    const seenAttrs = new Set();
    let selfClosing = false;
    let closed = false;
    while (j < n) {
      while (j < n && /\s/.test(src[j])) j += 1;
      if (j >= n) break;
      const c = src[j];
      if (c === '>') { closed = true; j += 1; break; }
      if (c === '/' && src[j + 1] === '>') { selfClosing = true; closed = true; j += 2; break; }
      if (c === '{') { errors.push('片段不允许 {…} 表达式'); break; }
      const nameStart = j;
      while (j < n && !/[\s=/>]/.test(src[j])) j += 1;
      if (j === nameStart) { errors.push('标签属性格式不合法'); break; }
      const attrName = src.slice(nameStart, j);
      const attrLower = attrName.toLowerCase();
      let k = j;
      while (k < n && /\s/.test(src[k])) k += 1;
      let hasValue = false;
      let value = '';
      let quote = '';
      let valueStart = -1;
      let valueEnd = -1;
      if (src[k] === '=') {
        hasValue = true;
        k += 1;
        while (k < n && /\s/.test(src[k])) k += 1;
        if (src[k] === '"' || src[k] === "'") {
          quote = src[k];
          k += 1;
          valueStart = k;
          while (k < n && src[k] !== quote) {
            if (src[k] === '<') errors.push(`属性 ${attrName} 的值内不允许 “<”`);
            k += 1;
          }
          if (k >= n) { errors.push(`属性 ${attrName} 的引号未闭合`); break; }
          valueEnd = k;
          value = src.slice(valueStart, valueEnd);
          k += 1;
        } else {
          valueStart = k;
          while (k < n && !/[\s>]/.test(src[k])) k += 1;
          valueEnd = k;
          value = src.slice(valueStart, valueEnd);
          if (/["'=<>`]/.test(value)) errors.push(`属性 ${attrName} 未加引号的值包含非法字符`);
        }
        j = k;
      }
      if (seenAttrs.has(attrLower)) errors.push(`标签 <${tagName}> 存在重复属性 ${attrName}`);
      seenAttrs.add(attrLower);
      attrs.push({
        name: attrName, lower: attrLower, hasValue, value, quote,
        start: nameStart, end: j, valueStart, valueEnd, nameEnd: nameStart + attrName.length,
      });
    }
    if (!closed) { if (errors.length === 0 || errors[errors.length - 1] !== '片段不允许 {…} 表达式') errors.push(`标签 <${tagName}> 未闭合`); break; }
    const node = {
      type: 'element', tag: tagName, lower, attrs,
      start: i, openEnd: j, closeStart: j, closeEnd: j,
      selfClosing, void: VOID_TAGS.has(lower),
      parent: stack.length ? stack[stack.length - 1] : null,
      children: [],
    };
    pushNode(node);
    elements.push(node);
    if (node.void) {
      node.closeStart = j;
      node.closeEnd = j;
    } else if (selfClosing) {
      errors.push(`非空标签 <${tagName}> 必须成对闭合（不允许自闭合）`);
    } else {
      stack.push(node);
    }
    i = j;
  }
  if (!errors.length && stack.length) {
    errors.push(`标签 <${stack[stack.length - 1].tag}> 未闭合`);
  }
  const roots = topLevelNodes.filter((node) => node.type === 'element');
  if (!errors.length) {
    if (roots.length === 0) errors.push('片段缺少根元素');
    else if (roots.length > 1) errors.push(`片段必须只有一个顶层根元素（发现 ${roots.length} 个）`);
    for (const node of topLevelNodes) {
      if (node.type === 'text' && node.text.trim()) {
        errors.push('片段根元素之外不允许文本内容');
        break;
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    root: roots.length === 1 ? roots[0] : null,
    elements,
    textTokens,
    commentTokens,
    topLevelNodes,
  };
}

function splitStyleDeclarations(style) {
  const parts = [];
  let buf = '';
  let quote = '';
  let paren = 0;
  for (let i = 0; i < style.length; i += 1) {
    const ch = style[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && i + 1 < style.length) { buf += style[i + 1]; i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '(') { paren += 1; buf += ch; continue; }
    if (ch === ')') { paren = Math.max(0, paren - 1); buf += ch; continue; }
    if (ch === ';' && paren === 0) { parts.push(buf); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function validateStyleAttribute(value, tagName, errors) {
  const style = String(value ?? '');
  if (!style.trim()) { errors.push(`<${tagName}> 的 style 属性不能为空`); return; }
  if (style.length > 1000) { errors.push(`<${tagName}> 的 style 属性过长`); return; }
  if (/!\s*important/i.test(style)) { errors.push(`<${tagName}> 的 style 属性不允许 !important`); return; }
  const decls = splitStyleDeclarations(style);
  if (!decls.length) { errors.push(`<${tagName}> 的 style 属性格式不合法`); return; }
  for (const decl of decls) {
    const colon = decl.indexOf(':');
    if (colon <= 0) { errors.push(`<${tagName}> 的 style 属性声明格式不合法：${decl.slice(0, 40)}`); continue; }
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_BLOCK_PROPS.has(prop)) {
      errors.push(`<${tagName}> 的 style 属性使用了不允许的属性 ${prop}`);
      continue;
    }
    if (!val) { errors.push(`<${tagName}> 的 style 属性 ${prop} 缺少值`); continue; }
    if (!isSafeCssValue(val, { allowLocalUrl: true })) {
      errors.push(`<${tagName}> 的 style 属性 ${prop} 的值不合法（禁止远程 url/expression/!important 等）`);
    }
  }
}

const URL_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const URL_WHITESPACE_RE = /\s/;
// 深度解码后仍残留的实体语法（数字或命名）——防御未知命名实体/超深编码
const UNRESOLVED_ENTITY_RE = /&(?:#(?:[xX][0-9a-fA-F]+|[0-9]+);?|[A-Za-z][A-Za-z0-9]{1,31};)/;

/** URL 属性统一预检：完整实体先解码（含多重编码边界），再按解码后的字节严格判定控制字符/空白/残留实体/特殊字符 */
function decodeAndPrecheckUrl(value, errors, label) {
  const raw = String(value ?? '');
  const decoded = decodeHtmlCharacterReferencesDeep(raw);
  if (!decoded || !decoded.trim()) {
    errors.push(`${label} 不能为空`);
    return null;
  }
  let bad = false;
  if (URL_CONTROL_RE.test(decoded)) {
    errors.push(`${label} 不允许包含控制字符（含实体解码后）`);
    bad = true;
  }
  if (URL_WHITESPACE_RE.test(decoded)) {
    errors.push(`${label} 不允许包含空白字符（含实体解码后）`);
    bad = true;
  }
  if (/[<>]/.test(decoded)) {
    errors.push(`${label} 不允许包含 < 或 >（含实体解码后）`);
    bad = true;
  }
  if (UNRESOLVED_ENTITY_RE.test(decoded)) {
    errors.push(`${label} 不允许包含 HTML 字符引用（实体编码）`);
    bad = true;
  }
  if (decoded.length > 500) {
    errors.push(`${label} 过长`);
    bad = true;
  }
  return { decoded, bad };
}

function validateHref(value, errors) {
  const info = decodeAndPrecheckUrl(value, errors, '<a> 的 href');
  if (!info) return;
  const href = info.decoded;
  // scheme（含 javascript:/vbscript:/data:text/html 等任意协议）
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) {
    errors.push(`<a> 的 href 不允许使用协议/外链：${href.slice(0, 40)}`);
    return;
  }
  // 协议相对 //、反斜杠（实体解码后的字节）
  if (href.startsWith('//') || href.includes('\\')) {
    errors.push(`<a> 的 href 不合法：${href.slice(0, 40)}`);
  }
}

function validateImageSrc(value, errors) {
  const info = decodeAndPrecheckUrl(value, errors, '<img> 的 src');
  if (!info) return;
  const src = info.decoded;
  if (/^data:image\//i.test(src)) {
    if (!/^data:image\/[a-z0-9.+-]+(?:;[a-z0-9=+.-]+)*,/i.test(src)) {
      errors.push('<img> 的 data:image URI 格式不合法');
      return;
    }
    if (src.length > 32768) { errors.push('<img> 的 data:image 图片超过 32KB 上限'); return; }
    const sensitive = detectSensitiveContent(src);
    if (sensitive) errors.push(`<img> 的 data:image 疑似包含敏感内容（${sensitive}）`);
    return;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(src)) {
    errors.push(`<img> 的 src 不允许使用协议/外链：${src.slice(0, 60)}`);
    return;
  }
  if (src.startsWith('/') && !src.startsWith('//') && !src.includes('\\')) return;
  errors.push(`<img> 的 src 仅允许站点内根相对路径（/...）或 ≤32KB 的 data:image（禁止外链）：${src.slice(0, 60)}`);
}

function hasAncestorAttr(el, attrLower) {
  let p = el;
  while (p) {
    if (p.attrs && p.attrs.some((a) => a.lower === attrLower)) return true;
    p = p.parent;
  }
  return false;
}

/**
 * 校验 blocks/*.html 片段。
 * 返回 { ok, errors:[string], blockType, parsed, placeholders, fields }。
 */
export function validateBlockFragment(html) {
  const src = String(html ?? '');
  const parsed = parseHtmlFragment(src);
  const errors = [...parsed.errors];
  const placeholders = [];
  const fields = [];
  const fieldKeys = new Set();
  if (errors.length > 0 && !parsed.root) {
    return { ok: false, errors, blockType: null, parsed, placeholders, fields };
  }
  if (!src.trim()) {
    errors.push('片段为空');
    return { ok: false, errors, blockType: null, parsed, placeholders, fields };
  }
  if (EXTERNAL_URL_RE.test(src)) errors.push('模板片段不允许包含外部链接/资源（http(s)://、ftp://）');
  const sensitive = detectSensitiveContent(src);
  if (sensitive) errors.push(`模板片段疑似包含敏感内容（${sensitive}），已拒绝`);

  const root = parsed.root;
  let blockType = '';
  for (const el of parsed.elements) {
    const isRoot = el === root;
    if (FORBIDDEN_TAGS.has(el.lower)) {
      errors.push(FORBIDDEN_TAGS.get(el.lower));
      continue;
    }
    if (!ALLOWED_HTML_TAGS.has(el.lower)) {
      errors.push(`不支持的标签 <${el.tag}>（SiteForge v1 模板片段仅允许语义标签白名单）`);
      continue;
    }
    for (const attr of el.attrs) {
      const lower = attr.lower;
      if (lower.startsWith('on')) {
        errors.push(`不允许事件属性 ${attr.name}（标签 <${el.tag}>）`);
        continue;
      }
      if (FORBIDDEN_FRAGMENT_ATTRS.has(lower)) {
        errors.push(`模板片段不得携带 ${attr.name} 属性（应用时由服务端写入目标块 ID/属性）`);
        continue;
      }
      const rawValue = attr.hasValue ? attr.value : '';
      // 所有属性值统一先做完整 HTML 字符引用解码（含多重编码边界），再做语义校验
      const decodedValue = attr.hasValue ? decodeHtmlCharacterReferencesDeep(rawValue) : '';
      const isUrlAttr = lower === 'href' || lower === 'src';
      if (attr.hasValue && !isUrlAttr) {
        if (/[<>]/.test(decodedValue)) {
          errors.push(`属性 ${attr.name} 的值不允许包含 < 或 >（含实体解码后）`);
        }
        if (URL_CONTROL_RE.test(decodedValue)) {
          errors.push(`属性 ${attr.name} 的值不允许包含控制字符（含实体解码后）`);
        }
      }
      if (attr.hasValue) {
        if (['alt', 'title', 'aria-label'].includes(lower)) {
          const trimmed = rawValue.trim();
          const exact = trimmed.match(PLACEHOLDER_EXACT_RE);
          if (exact) {
            if (!PLACEHOLDER_KEY_SET.has(exact[1])) {
              errors.push(`属性 ${lower} 使用了不允许的占位符 {{site.${exact[1]}}}`);
            } else {
              placeholders.push({
                key: exact[1], token: trimmed, kind: 'attr', attr: lower,
                start: attr.valueStart, end: attr.valueEnd, element: el, attrObj: attr,
              });
            }
          } else if (decodedValue.includes('{') || decodedValue.includes('}')) {
            errors.push(`属性 ${lower} 的值只能为纯文本或单个 {{site.key}} 占位符`);
          } else if (decodedValue.length > 500) {
            errors.push(`属性 ${lower} 过长`);
          }
        } else if (decodedValue.includes('{') || decodedValue.includes('}')) {
          errors.push(`属性 ${attr.name} 不允许包含占位符或 {…} 表达式`);
        }
      }
      const value = decodedValue;
      switch (lower) {
        case 'class': {
          if (!attr.hasValue || !value.trim()) { errors.push(`<${el.tag}> 的 class 不能为空`); break; }
          if (value.length > 300) { errors.push(`<${el.tag}> 的 class 过长`); break; }
          const tokens = value.trim().split(/\s+/);
          if (tokens.length > 20) { errors.push(`<${el.tag}> 的 class 数量过多`); break; }
          for (const token of tokens) {
            if (!CLASS_TOKEN_RE.test(token)) {
              errors.push(`<${el.tag}> 的 class 包含不合法类名：${token.slice(0, 60)}`);
              break;
            }
          }
          break;
        }
        case 'style':
          if (attr.hasValue) validateStyleAttribute(value, el.tag, errors);
          else errors.push(`<${el.tag}> 的 style 属性缺少值`);
          break;
        case 'role':
          if (!attr.hasValue || !ROLE_RE.test(value.trim()) || value.length > 64) {
            errors.push(`<${el.tag}> 的 role 值不合法`);
          }
          break;
        case 'href':
          if (el.lower !== 'a') errors.push(`href 属性只允许用于 <a> 标签（发现于 <${el.tag}>）`);
          else if (!attr.hasValue) errors.push('<a> 的 href 缺少值');
          else validateHref(rawValue, errors);
          break;
        case 'src':
          if (el.lower !== 'img') errors.push(`src 属性只允许用于 <img> 标签（发现于 <${el.tag}>）`);
          else if (!attr.hasValue) errors.push('<img> 的 src 缺少值');
          else validateImageSrc(rawValue, errors);
          break;
        case 'data-sf-block-type': {
          if (!isRoot) { errors.push('data-sf-block-type 只能出现在片段根元素上'); break; }
          if (!attr.hasValue || !value) { errors.push('片段根元素的 data-sf-block-type 缺少值'); break; }
          if (!BLOCK_TYPE_RE.test(value)) { errors.push(`data-sf-block-type 不合法：${value}`); break; }
          if (PROTECTED_FRAGMENT_TYPES.has(value)) {
            errors.push(`不允许使用受保护/保留类型 ${value} 作为模板区块片段类型`);
            break;
          }
          blockType = value;
          break;
        }
        case 'data-sf-field': {
          if (!attr.hasValue || !FIELD_KEY_RE.test(value)) { errors.push(`data-sf-field 的 key 不合法：${value}`); break; }
          if (fieldKeys.has(value)) errors.push(`data-sf-field 的 key 重复：${value}`);
          fieldKeys.add(value);
          if (el.children.length > 0 || src.slice(el.openEnd, el.closeStart).includes('<')) {
            errors.push(`data-sf-field 元素只能包含纯文本（字段 ${value}）`);
          }
          fields.push({ key: value, element: el });
          break;
        }
        case 'data-sf-image':
          if (el.lower !== 'img') errors.push('data-sf-image 只能用于 <img> 元素');
          if (attr.hasValue && value !== '') errors.push('data-sf-image 为布尔属性，不应带值');
          break;
        default:
          if (!['alt', 'title', 'aria-label', 'class', 'style', 'role', 'href', 'src'].includes(lower)
            && lower !== 'data-sf-block-type' && lower !== 'data-sf-field' && lower !== 'data-sf-image') {
            errors.push(`不允许的属性 ${attr.name}（标签 <${el.tag}>）`);
          }
      }
    }
    // data-sf-image 需要 src 文件内站内地址
    if (el.attrs.some((a) => a.lower === 'data-sf-image') && !el.attrs.some((a) => a.lower === 'src')) {
      errors.push('<img data-sf-image> 必须提供 src 属性');
    }
  }
  if (root && !blockType) {
    errors.push('片段根元素必须声明 data-sf-block-type="<type>"（且不能为受保护/保留类型）');
  }
  // 注释中的占位符/表达式
  for (const comment of parsed.commentTokens) {
    if (comment.text.includes('{{') || comment.text.includes('}}')) {
      errors.push('占位符不能出现在 HTML 注释中');
    }
  }
  // 文本节点占位符与花括号检查
  for (const tok of parsed.textTokens) {
    const text = tok.text;
    const inField = tok.parent ? hasAncestorAttr(tok.parent, 'data-sf-field') : false;
    PLACEHOLDER_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = PLACEHOLDER_TOKEN_RE.exec(text))) {
      const key = m[1];
      if (!PLACEHOLDER_KEY_SET.has(key)) {
        errors.push(`不允许的占位符 {{site.${key}}}（仅支持 ${PLACEHOLDER_KEYS.join('/')}）`);
      } else {
        placeholders.push({
          key, token: m[0], kind: 'text',
          start: tok.start + m.index, end: tok.start + m.index + m[0].length,
          textToken: tok, element: tok.parent,
        });
      }
      if (inField) errors.push(`data-sf-field 字段文本中不允许使用 {{site.${key}}} 占位符`);
    }
    const remaining = text.replace(PLACEHOLDER_TOKEN_RE, '');
    if (remaining.includes('{') || remaining.includes('}')) {
      if (/\{\{\s*site\./.test(text)) {
        errors.push('占位符格式不合法（应为 {{site.<key>}} 且 key 在白名单内）');
      } else {
        errors.push('模板片段不允许包含 {…} 表达式或未闭合花括号');
      }
    }
  }
  return { ok: errors.length === 0, errors, blockType, parsed, placeholders, fields };
}

/** 校验 theme/theme.css（复用 managed-css 受限模板 CSS 校验 + 外链/敏感扫描） */
export function validateThemeCss(css) {
  const src = String(css ?? '');
  const errors = [];
  const meaningful = src.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!meaningful) {
    errors.push('theme.css 内容为空（仅空白或注释）');
    return { ok: false, errors, css: '' };
  }
  if (EXTERNAL_URL_RE.test(src)) errors.push('theme.css 不允许包含外部链接（http(s)://、ftp://）');
  // CSS 反斜杠转义解码后的整段扫描：剥离注释与合法 data:image url 后拒绝外部协议与协议相对 //
  const decodedCss = decodeCssEscapes(src);
  const decodedNoComments = decodedCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const decodedWithoutDataUrls = stripValidDataImageUrls(decodedNoComments);
  if (/(?:https?|ftp):/i.test(decodedWithoutDataUrls) || decodedWithoutDataUrls.includes('//')) {
    errors.push('theme.css 不允许包含外部链接或协议相对地址（含 CSS 转义解码后）');
  }
  if (/@import/i.test(decodedCss)) errors.push('theme.css 不允许 @import（含 CSS 转义解码后）');
  const sensitive = detectSensitiveContent(src);
  if (sensitive) errors.push(`theme.css 疑似包含敏感内容（${sensitive}），已拒绝`);
  if (/(?:^|[^\w-])behavior\s*:/i.test(decodedCss) || /-moz-binding/i.test(decodedCss)) {
    errors.push('theme.css 不允许 behavior/-moz-binding（含 CSS 转义解码后）');
  }
  const checked = validateTemplateCss(src, { allowDescendantSelectors: true });
  if (!checked.ok) {
    for (const err of checked.errors) errors.push(err.message || String(err));
  }
  if (checked.ok && errors.length === 0) {
    const hasRule = /[^{}]+\{[^{}]*[^{}]*\}/.test(meaningful);
    if (!hasRule) errors.push('theme.css 不包含任何有效 CSS 规则');
  }
  return { ok: errors.length === 0, errors, css: src };
}

/** 校验 theme/tokens.json（白名单 token + 值类型 + 外链/敏感扫描） */
export function validateTokensJson(input) {
  const errors = [];
  let text = '';
  let parsed;
  if (typeof input === 'string' || Buffer.isBuffer(input)) {
    text = Buffer.isBuffer(input) ? input.toString('utf8') : input;
    if (EXTERNAL_URL_RE.test(text)) errors.push('tokens.json 不允许包含外部链接（http(s)://、ftp://）');
    const sensitive = detectSensitiveContent(text);
    if (sensitive) errors.push(`tokens.json 疑似包含敏感内容（${sensitive}），已拒绝`);
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, errors: [...errors, 'tokens.json 不是合法 JSON'], tokens: null };
    }
  } else {
    parsed = input;
  }
  const result = validateTokensObject(parsed);
  if (!result.ok) {
    for (const err of result.errors) errors.push(err.message || String(err));
    return { ok: false, errors, tokens: null };
  }
  // 额外：tokens.json 只允许 light/dark 且键名必须命中白名单（validateTokensObject 已做）
  for (const mode of ['light', 'dark']) {
    const group = parsed?.[mode];
    if (!group) continue;
    for (const [name, value] of Object.entries(group)) {
      if (!TOKEN_NAME_SET.has(name)) errors.push(`未知令牌：${name}`);
      if (EXTERNAL_URL_RE.test(String(value))) errors.push(`令牌 ${name} 的值不允许包含外部链接`);
      if (/var\s*\(/i.test(String(value))) errors.push(`令牌 ${name} 的值不允许使用 var( 循环注入`);
      if (String(value).length > 500) errors.push(`令牌 ${name} 的值过长（最多 500 字符）`);
    }
  }
  return { ok: errors.length === 0, errors, tokens: errors.length === 0 ? parsed : null };
}

export { escapeHtmlTextLocal };
