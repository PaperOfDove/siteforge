/**
 * sf-contract@1 标记契约解析/校验（服务端纯逻辑，不访问文件系统）。
 *
 * 负责：
 *  - 文件标记 `<!-- sf-contract:1 -->` / 契约标识 `sf-contract@1`
 *  - frontmatter 区间定位（供保存时逐字节只读校验）
 *  - .astro/.html 模板标记解析：区块、受保护/可替换、操作矩阵、表达式内判定、
 *    嵌套、可调序组、字段（data-sf-field）、绑定（data-sf-bind）、图片（data-sf-image）、槽位
 *  - siteImport 检测（frontmatter 的 `import site from '<brandFile>'`）
 *  - 区块 ID 全站唯一校验（validateContract）
 */
import path from 'node:path';
import { sha256 } from '../util.mjs';

export const CONTRACT_ID = 'sf-contract@1';
export const FILE_MARKER = '<!-- sf-contract:1 -->';
export const CONTRACT_VERSION = 1;
export const FILE_MARKER_RE = /<!--\s*sf-contract:1\s*-->/;

export const BLOCK_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
export const BLOCK_TYPE_RE = /^[a-z][a-z0-9-]{0,47}$/;
export const BLOCK_TYPES = [
  'site-header', 'site-nav', 'site-footer', 'main', 'hero', 'section-head', 'tag-cloud',
  'post-list', 'page-head', 'article-head', 'article-foot', 'prose', 'about-card',
];
/** 数据/正文承载类型 + 共享布局结构类型：命中即受保护 */
export const PROTECTED_TYPES = new Set([
  'prose', 'article-head', 'post-list', 'tag-cloud',
  'main', 'site-header', 'site-nav', 'site-footer',
]);
/** 命中即禁止隐藏（main/prose/site-header/site-footer） */
export const NON_HIDEABLE_TYPES = new Set(['main', 'prose', 'site-header', 'site-footer']);
/** data-sf-bind 白名单键 */
export const SITE_BIND_KEYS = new Set(['title', 'description', 'author', 'brand', 'footer', 'email', 'github']);
/** 区块允许操作 */
export const ALLOWED_OPS = ['select', 'style', 'hide', 'duplicate', 'delete', 'reorder', 'replace'];

export const DEFAULT_BRAND_FILE = 'src/data/site.json';

const RAW_TEXT_TAGS = new Set(['script', 'style']);
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

/* ------------------------------------------------------------------ */
/* frontmatter / 文件标记                                              */
/* ------------------------------------------------------------------ */

/**
 * 定位文件开头 YAML frontmatter（--- … ---）。返回 {start:0, end, raw, sha256}；
 * 没有 frontmatter 返回 null；有开始标记但无结束标记时返回 end=全文且 unterminated:true。
 * 偏移量针对传入的完整字符串（包含可能的 BOM）。
 */
export function findFrontmatterSpan(text) {
  const src = String(text ?? '');
  const bom = src.charCodeAt(0) === 0xFEFF ? 1 : 0;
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
      return { start: 0, end, raw, sha256: sha256(raw) };
    }
    if (lineEnd < 0) break;
    i = lineEnd + 1;
  }
  const raw = src;
  return { start: 0, end: src.length, raw, sha256: sha256(raw), unterminated: true };
}

export function hasContractMarker(content) {
  return FILE_MARKER_RE.test(String(content ?? ''));
}

/** 返回文件声明的契约标识（sf-contract@1）或 null */
export function contractOfContent(content) {
  return hasContractMarker(content) ? CONTRACT_ID : null;
}

/* ------------------------------------------------------------------ */
/* siteImport 检测                                                     */
/* ------------------------------------------------------------------ */

/**
 * 分析 .astro frontmatter 是否以 `import site from '<brandFile 相对路径>'` 引入站点信息。
 * 仅当本地名为 site 且解析后的目标等于 brandFile 时才算 siteImport；别名/其他来源/缺失均为 false。
 */
export function analyzeSiteImport(rel, content, brandFile = DEFAULT_BRAND_FILE) {
  const src = String(content ?? '');
  const ext = path.posix.extname(String(rel || '').replaceAll('\\', '/')).toLowerCase();
  if (ext !== '.astro') return { siteImport: false, reason: 'not-astro', localName: '', source: '' };
  const fm = findFrontmatterSpan(src);
  if (!fm || fm.unterminated) return { siteImport: false, reason: 'no-frontmatter', localName: '', source: '' };
  const fmText = src.slice(0, fm.end);
  const target = path.posix.normalize(String(brandFile || DEFAULT_BRAND_FILE).replaceAll('\\', '/').replace(/^\.\//, ''));
  let alias = null;
  let otherSource = null;
  const importRe = /^[ \t]*import[ \t]+([A-Za-z_$][\w$]*)[ \t]+from[ \t]+['"]([^'"]+)['"][ \t]*;?/gm;
  let m;
  while ((m = importRe.exec(fmText))) {
    const localName = m[1];
    const source = m[2];
    if (!source.startsWith('.')) continue;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(String(rel).replaceAll('\\', '/')), source));
    if (resolved !== target) {
      if (localName === 'site') otherSource = { localName, source };
      continue;
    }
    if (localName === 'site') return { siteImport: true, reason: 'ok', localName, source };
    alias = { localName, source };
  }
  if (alias) return { siteImport: false, reason: 'alias', localName: alias.localName, source: alias.source };
  if (otherSource) return { siteImport: false, reason: 'other-source', localName: otherSource.localName, source: otherSource.source };
  return { siteImport: false, reason: 'missing', localName: '', source: '' };
}

export function detectSiteImport(rel, content, brandFile = DEFAULT_BRAND_FILE) {
  return analyzeSiteImport(rel, content, brandFile).siteImport;
}

/* ------------------------------------------------------------------ */
/* 模板扫描器                                                          */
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
 * attrs 中记录原始属性名、小写名、是否有值、值文本与源码区间。
 */
function parseTagAt(src, pos, inExpression) {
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
    if (src[k] === '=') {
      hasValue = true;
      k += 1;
      while (k < src.length && /\s/.test(src[k])) k += 1;
      if (src[k] === '"' || src[k] === "'") {
        const quote = src[k];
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

function scanTokens(src, startOffset) {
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

/* ------------------------------------------------------------------ */
/* 源码解析                                                            */
/* ------------------------------------------------------------------ */

function attributesOf(token) {
  const map = {};
  for (const attr of token.attrs) {
    if (!(attr.lower in map)) map[attr.lower] = attr;
  }
  return map;
}

function attrValue(attr) {
  if (!attr || !attr.hasValue) return '';
  return attr.value == null ? '' : String(attr.value);
}

/**
 * 解析单个 .astro/.html 文件的标记契约。
 * @returns {{
 *   rel:string, contract:string|null, hasMarker:boolean, frontmatter:object|null,
 *   siteImport:boolean, siteImportInfo:object,
 *   blocks:Array, blockTree:Array, fields:Array, binds:Array, images:Array, slots:Array,
 *   duplicateIds:string[], errors:Array, warnings:Array
 * }}
 */
export function parseContractSource(rel, content, options = {}) {
  const src = String(content ?? '');
  const relPosix = String(rel || '').replaceAll('\\', '/');
  const brandFile = options.brandFile || DEFAULT_BRAND_FILE;
  const fm = findFrontmatterSpan(src);
  const hasMarker = hasContractMarker(src);
  const siteImportInfo = analyzeSiteImport(relPosix, src, brandFile);
  const errors = [];
  const warnings = [];
  const startOffset = fm ? fm.end : 0;
  const tokens = scanTokens(src, startOffset);

  const root = { lower: 'root', parent: null, children: [], start: 0, openEnd: startOffset, closeStart: src.length, closeEnd: src.length, attrs: {}, isRoot: true };
  const stack = [];
  const elements = [];

  for (const tok of tokens) {
    if (tok.type === 'open') {
      const el = {
        tag: tok.name,
        lower: tok.lower,
        attrs: attributesOf(tok),
        start: tok.start,
        openEnd: tok.end,
        closeStart: tok.end,
        closeEnd: tok.end,
        inExpression: Boolean(tok.inExpression),
        parent: null,
        children: [],
        // 仅小写 HTML 标签按 void 处理；<Base> / <Link> 等 Astro 组件不是 void 元素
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
      }
    }
  }
  for (const el of stack) {
    el.closeStart = src.length;
    el.closeEnd = src.length;
  }

  const fileBase = path.posix.basename(relPosix, path.posix.extname(relPosix))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'file';

  /* —— 区块草稿 —— */
  const draftsByEl = new Map();
  const drafts = [];
  for (const el of elements) {
    const blockAttr = el.attrs['data-sf-block'];
    if (!blockAttr) continue;
    const blockId = attrValue(blockAttr);
    const typeAttr = el.attrs['data-sf-block-type'];
    const type = typeAttr ? attrValue(typeAttr) : '';
    const requiredDeclared = Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-required');
    const replaceableDeclared = Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-replaceable');
    const inner = src.slice(el.openEnd, el.closeStart);
    const containsContent = /<\s*Content(?=[\s/>]|$)/.test(inner);
    const containsSlot = /<\s*slot(?=[\s/>]|$)/i.test(inner);
    const protectedReasons = [];
    if (requiredDeclared) protectedReasons.push('data-sf-required');
    if (PROTECTED_TYPES.has(type)) protectedReasons.push(`protected-type:${type}`);
    if (containsContent) protectedReasons.push('contains-Content');
    if (containsSlot) protectedReasons.push('contains-slot');
    const protectedBlock = protectedReasons.length > 0;
    const hideable = !NON_HIDEABLE_TYPES.has(type);
    if (!BLOCK_ID_RE.test(blockId)) {
      errors.push({
        code: 'BLOCK_ID_INVALID', rel: relPosix, blockId,
        message: `区块 ID 不合法（需匹配 [a-z][a-z0-9-]{1,47}）：${JSON.stringify(blockId)}`,
      });
    }
    if (!type) {
      errors.push({
        code: 'BLOCK_TYPE_MISSING', rel: relPosix, blockId,
        message: `区块 ${blockId || '(无 ID)'} 缺少 data-sf-block-type`,
      });
    } else if (!BLOCK_TYPE_RE.test(type)) {
      errors.push({
        code: 'BLOCK_TYPE_INVALID', rel: relPosix, blockId,
        message: `区块 ${blockId || '(无 ID)'} 的 data-sf-block-type 不合法：${JSON.stringify(type)}`,
      });
    }
    const draft = {
      el,
      blockId,
      type,
      requiredDeclared,
      replaceableDeclared,
      protectedReasons,
      protected: protectedBlock,
      inExpression: el.inExpression,
      hideable,
      containsContent,
      containsSlot,
      start: el.start,
      end: el.closeEnd,
      openTag: src.slice(el.start, el.openEnd),
      parentDraft: null,
      hasDescendant: false,
      nested: false,
      duplicate: false,
      group: null,
      reorderable: false,
      replaceAllowed: false,
      canDeleteBase: false,
      allowedOps: [],
      fields: [],
      binds: [],
      images: [],
    };
    draftsByEl.set(el, draft);
    drafts.push(draft);
  }

  // 非区块元素的区块属性约束（data-sf-block-type/required/replaceable 只能出现在带 data-sf-block 的元素上）
  for (const el of elements) {
    if (draftsByEl.has(el)) continue;
    for (const attrName of ['data-sf-block-type', 'data-sf-required', 'data-sf-replaceable']) {
      if (Object.prototype.hasOwnProperty.call(el.attrs, attrName)) {
        errors.push({
          code: 'BLOCK_ATTRIBUTE_INVALID', rel: relPosix,
          message: `${attrName} 只能用于带 data-sf-block 的区块根元素`,
        });
      }
    }
  }

  // 父子/嵌套关系
  for (const draft of drafts) {
    let p = draft.el.parent;
    while (p && !p.isRoot) {
      if (draftsByEl.has(p)) { draft.parentDraft = draftsByEl.get(p); break; }
      p = p.parent;
    }
    if (draft.parentDraft) draft.parentDraft.hasDescendant = true;
  }
  for (const draft of drafts) {
    draft.nested = Boolean(draft.parentDraft) || draft.hasDescendant;
    draft.replaceAllowed = draft.replaceableDeclared && !draft.protected && !draft.inExpression && !draft.nested;
    draft.canDeleteBase = !draft.protected && !draft.inExpression && !draft.nested;
  }

  // 文件内重复区块 ID
  const idCounts = new Map();
  for (const draft of drafts) {
    if (!draft.blockId) continue;
    idCounts.set(draft.blockId, (idCounts.get(draft.blockId) || 0) + 1);
  }
  const duplicateIds = [];
  for (const [id, count] of idCounts) {
    if (count > 1) {
      duplicateIds.push(id);
      for (const draft of drafts) if (draft.blockId === id) draft.duplicate = true;
    }
  }

  // 可调序组：同一父元素下相邻的静态可移动区块（空白文本不打断，表达式/其它元素/非可移动块打断）
  const byParent = new Map();
  for (const draft of drafts) {
    const parent = draft.el.parent || root;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(draft);
  }
  const groupSeqByTag = new Map();
  for (const [parent, list] of byParent) {
    list.sort((a, b) => a.start - b.start);
    const parentTag = parent === root ? 'root' : (parent.lower || 'el');
    let prevStatic = null;
    let currentRun = [];
    const flushRun = () => {
      if (!currentRun.length) return;
      const seq = (groupSeqByTag.get(parentTag) || 0) + 1;
      groupSeqByTag.set(parentTag, seq);
      const groupId = `${fileBase}-${parentTag}-static-${seq}`;
      for (const d of currentRun) {
        d.group = groupId;
        d.reorderable = currentRun.length >= 2;
      }
      currentRun = [];
    };
    for (const draft of list) {
      const staticMovable = !draft.protected && !draft.inExpression && !draft.nested;
      if (!staticMovable) {
        flushRun();
        prevStatic = null;
        continue;
      }
      if (prevStatic) {
        const gap = src.slice(prevStatic.el.closeEnd, draft.el.start);
        if (!/^\s*$/.test(gap)) flushRun();
      }
      currentRun.push(draft);
      prevStatic = draft;
    }
    flushRun();
  }

  /* —— 字段 / 绑定 / 图片 / 槽位 —— */
  const nearestBlockDraft = (el) => {
    let p = el;
    while (p && !p.isRoot) {
      if (draftsByEl.has(p)) return draftsByEl.get(p);
      p = p.parent;
    }
    return null;
  };
  const fields = [];
  const binds = [];
  const images = [];
  const slots = [];
  for (const el of elements) {
    const owner = nearestBlockDraft(el);
    const blockId = owner ? owner.blockId : null;
    const fieldAttr = el.attrs['data-sf-field'];
    if (fieldAttr) {
      const key = attrValue(fieldAttr);
      const inner = src.slice(el.openEnd, el.closeStart);
      const field = {
        key, blockId, rel: relPosix, editable: true, reason: '',
        start: el.openEnd, end: el.closeStart, text: inner,
      };
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) { field.editable = false; field.reason = 'invalid-key'; }
      else if (inner.includes('<!--')) { field.editable = false; field.reason = 'contains-comment'; }
      else if (el.children.length > 0 || inner.includes('<')) { field.editable = false; field.reason = 'contains-element'; }
      else if (inner.includes('{') || inner.includes('}')) { field.editable = false; field.reason = 'contains-expression'; }
      if (owner) owner.fields.push(field);
      fields.push(field);
    }
    const bindAttr = el.attrs['data-sf-bind'];
    if (bindAttr) {
      const key = attrValue(bindAttr);
      const inner = src.slice(el.openEnd, el.closeStart).trim();
      const m = inner.match(/^\{\s*site\.([A-Za-z][A-Za-z0-9_]*)\s*\}$/);
      const exprKey = m ? m[1] : '';
      const bind = { key, blockId, rel: relPosix, valid: false, exprKey, reason: '', start: el.openEnd, end: el.closeStart };
      if (!m) bind.reason = 'content-not-expression';
      else if (exprKey !== key) bind.reason = 'key-mismatch';
      else if (!SITE_BIND_KEYS.has(key)) bind.reason = 'key-not-allowed';
      else { bind.valid = true; bind.reason = 'ok'; }
      if (owner) owner.binds.push(bind);
      binds.push(bind);
    }
    if (Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-image')) {
      const srcAttr = el.attrs.src || null;
      const altAttr = el.attrs.alt || null;
      const rawSrc = srcAttr && srcAttr.hasValue ? String(srcAttr.value ?? '') : null;
      const rawAlt = altAttr && altAttr.hasValue ? String(altAttr.value ?? '') : '';
      const img = { blockId, rel: relPosix, tag: el.lower, src: rawSrc, alt: rawAlt, editable: true, reason: '' };
      const srcIsExpr = rawSrc == null ? false : /^\s*\{/.test(rawSrc);
      const altIsExpr = altAttr && altAttr.hasValue ? /^\s*\{/.test(String(altAttr.value ?? '')) : false;
      if (el.lower !== 'img') { img.editable = false; img.reason = 'not-img'; }
      else if (rawSrc == null) { img.editable = false; img.reason = 'missing-src'; }
      else if (srcIsExpr) { img.editable = false; img.reason = 'src-expression'; }
      else if (!rawSrc.startsWith('/') || rawSrc.startsWith('//') || rawSrc.includes('\\')) { img.editable = false; img.reason = 'src-not-local'; }
      else if (altIsExpr) { img.editable = false; img.reason = 'alt-expression'; }
      owner?.images.push(img);
      images.push(img);
    }
    const slotAttr = el.attrs['data-sf-slot'];
    if (slotAttr) {
      slots.push({ name: attrValue(slotAttr), blockId, rel: relPosix, start: el.start, end: el.closeEnd });
    }
  }

  // 同一区块内字段 key 重复 → 全部标为不可编辑并给 warning
  const fieldsByBlock = new Map();
  for (const field of fields) {
    if (!field.blockId) continue;
    if (!fieldsByBlock.has(field.blockId)) fieldsByBlock.set(field.blockId, []);
    fieldsByBlock.get(field.blockId).push(field);
  }
  for (const [bid, list] of fieldsByBlock) {
    const counts = new Map();
    for (const f of list) counts.set(f.key, (counts.get(f.key) || 0) + 1);
    for (const f of list) {
      if ((counts.get(f.key) || 0) > 1) {
        f.editable = false;
        f.reason = 'duplicate-field-key';
        warnings.push({ code: 'FIELD_KEY_DUPLICATE', rel: relPosix, blockId: bid, message: `区块 ${bid} 内字段 key 重复：${f.key}` });
      }
    }
  }

  /* —— 汇总区块对象 —— */
  drafts.sort((a, b) => a.start - b.start);
  const blocks = drafts.map((d) => {
    const allowedOps = [];
    if (!d.duplicate) {
      allowedOps.push('select', 'style');
      if (d.hideable) allowedOps.push('hide');
      if (d.canDeleteBase) {
        allowedOps.push('duplicate', 'delete');
        if (d.reorderable) allowedOps.push('reorder');
      }
      if (d.replaceAllowed) allowedOps.push('replace');
    }
    return {
      rel: relPosix,
      blockId: d.blockId,
      type: d.type,
      required: d.protected,
      declaredRequired: d.requiredDeclared,
      replaceable: d.replaceAllowed,
      replaceableDeclared: d.replaceableDeclared,
      protected: d.protected,
      protectedReasons: [...d.protectedReasons],
      inExpression: d.inExpression,
      nested: d.nested,
      hideable: d.hideable,
      duplicate: d.duplicate,
      group: d.group,
      parentId: d.parentDraft ? d.parentDraft.blockId : null,
      allowedOps,
      start: d.start,
      end: d.end,
      openTag: d.openTag,
      openTagEnd: d.el.openEnd,
      innerStart: d.el.openEnd,
      innerEnd: d.el.closeStart,
      fields: d.fields,
      binds: d.binds,
      images: d.images,
    };
  });

  return {
    rel: relPosix,
    contract: hasMarker ? CONTRACT_ID : null,
    hasMarker,
    frontmatter: fm,
    siteImport: siteImportInfo.siteImport,
    siteImportInfo,
    blocks,
    blockTree: buildBlockTree(blocks),
    fields,
    binds,
    images,
    slots,
    duplicateIds,
    errors,
    warnings,
  };
}

/** 由扁平区块列表构建嵌套树（children） */
export function buildBlockTree(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  const nodes = new Map();
  for (const block of list) nodes.set(block.blockId, { ...block, children: [] });
  const roots = [];
  for (const block of list) {
    const node = nodes.get(block.blockId);
    if (block.parentId && nodes.has(block.parentId)) nodes.get(block.parentId).children.push(node);
    else roots.push(node);
  }
  return roots;
}

/* ------------------------------------------------------------------ */
/* 全站契约校验                                                        */
/* ------------------------------------------------------------------ */

function collectIds(parsed) {
  return (parsed.blocks || []).filter((b) => b.blockId).map((b) => b.blockId);
}

/**
 * 校验拟保存文件与站点其它页面的契约约束：
 *  - 拟保存文件中区块 ID 合法（parse 阶段 errors 透传）
 *  - 所有区块 ID 在「拟保存文件 + 其它现有文件」范围内全站唯一；重复涉及拟保存文件时拒绝
 * @param {{files:Array<{rel:string,content:string}>, existing?:Array<{rel:string,content:string}>, brandFile?:string}} input
 */
export function validateContract(input = {}) {
  const files = Array.isArray(input.files) ? input.files : [];
  const existing = Array.isArray(input.existing) ? input.existing : [];
  const brandFile = input.brandFile || DEFAULT_BRAND_FILE;
  const errors = [];
  const occurrences = new Map();

  for (const file of files) {
    const rel = String(file.rel || '').replaceAll('\\', '/');
    const parsed = parseContractSource(rel, file.content, { brandFile });
    for (const err of parsed.errors) errors.push({ ...err, rel });
    for (const id of collectIds(parsed)) {
      if (!occurrences.has(id)) occurrences.set(id, []);
      occurrences.get(id).push({ rel, source: 'proposed' });
    }
  }
  for (const file of existing) {
    const rel = String(file.rel || '').replaceAll('\\', '/');
    let parsed;
    try { parsed = parseContractSource(rel, file.content, { brandFile }); } catch { continue; }
    for (const id of collectIds(parsed)) {
      if (!occurrences.has(id)) occurrences.set(id, []);
      occurrences.get(id).push({ rel, source: 'existing' });
    }
  }
  const seenDup = new Set();
  for (const [id, list] of occurrences) {
    if (list.length < 2) continue;
    const proposed = list.filter((item) => item.source === 'proposed');
    if (!proposed.length) continue;
    if (seenDup.has(id)) continue;
    seenDup.add(id);
    const filesInvolved = [...new Set(list.map((item) => item.rel))];
    errors.push({
      code: 'BLOCK_ID_DUPLICATE',
      rel: proposed[0].rel,
      blockId: id,
      files: filesInvolved,
      message: `区块 ID 全站唯一性冲突：${id}（出现在 ${filesInvolved.join('、')}）`,
    });
  }
  return { ok: errors.length === 0, errors, duplicateIds: [...seenDup] };
}
