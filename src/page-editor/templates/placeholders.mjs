/**
 * 模板占位符转换（B-04）：
 *  - 目标 .astro 且 frontmatter 已 `import site from '<brandFile>'`（siteImport）：
 *      文本中 {{site.key}} → {site.key}；若某元素内容去空白后恰为单个占位符，同时在该元素加
 *      data-sf-bind="key"；整值占位符属性（alt/title/aria-label）→ name={site.key}；不补 import。
 *  - 目标 .astro 无 siteImport 或静态 .html：
 *      按 brandFile 当前值做 HTML 转义内联（花括号也转义为实体，避免在 .astro 中形成未定义表达式），
 *      并产生 SITE_PLACEHOLDER_INLINED warning；值为空/缺失时内联空串并记 PLACEHOLDER_EMPTY warning。
 *  - 不修改 frontmatter；渲染后检查不残留 {{site.
 */
import { analyzeSiteImport } from '../contract.mjs';
import { validateBlockFragment, PLACEHOLDER_KEY_SET } from './sanitize.mjs';

const EXACT_PLACEHOLDER_RE = /^\{\{site\.([a-z][a-z0-9_]*)\}\}$/;

function escapeInlineValue(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('{', '&#123;')
    .replaceAll('}', '&#125;');
}

/** 判定目标文件模式：astro-site（有 siteImport）/ astro-inline（无 siteImport）/ html-inline */
export function targetPlaceholderMode(rel, content, brandFile = 'src/data/site.json') {
  const relPosix = String(rel || '').replaceAll('\\', '/');
  if (/\.html?$/i.test(relPosix)) {
    return { mode: 'html-inline', siteImport: false };
  }
  if (/\.astro$/i.test(relPosix)) {
    const info = analyzeSiteImport(relPosix, content, brandFile);
    return info.siteImport
      ? { mode: 'astro-site', siteImport: true }
      : { mode: 'astro-inline', siteImport: false };
  }
  return { mode: 'html-inline', siteImport: false };
}

function tagEndInsertPos(src, el) {
  const openEnd = el.openEnd;
  if (openEnd >= 2 && src[openEnd - 2] === '/') return openEnd - 2;
  return openEnd - 1;
}

/**
 * 渲染一个模板片段到目标上下文。
 * options: { html, mode:'astro-site'|'astro-inline'|'html-inline', brandValues:{key:string},
 *            targetBlockId?: string }
 * 返回 { ok, errors, content, warnings, mode }；warnings 条目不包含 rel/pageId（由 apply 补充）。
 */
export function renderFragmentForTarget(options = {}) {
  const html = String(options.html ?? '');
  const mode = options.mode || 'html-inline';
  const brandValues = options.brandValues && typeof options.brandValues === 'object' ? options.brandValues : {};
  const targetBlockId = options.targetBlockId ? String(options.targetBlockId) : '';
  const validation = validateBlockFragment(html);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, content: null, warnings: [], mode };
  }
  const { parsed, placeholders } = validation;
  const src = html;
  const edits = [];
  const warnings = [];
  const warningKeys = new Set();
  const addWarning = (code, key, extra = {}) => {
    const dedupe = `${code}|${key}`;
    if (warningKeys.has(dedupe)) return;
    warningKeys.add(dedupe);
    warnings.push({ code, key, ...extra });
  };
  const inlineValueFor = (key) => {
    const raw = brandValues[key];
    const value = raw == null ? '' : String(raw);
    addWarning('SITE_PLACEHOLDER_INLINED', key);
    if (!value.trim()) addWarning('PLACEHOLDER_EMPTY', key);
    return escapeInlineValue(value);
  };

  for (const ph of placeholders) {
    if (!PLACEHOLDER_KEY_SET.has(ph.key)) continue;
    if (ph.kind === 'attr') {
      if (mode === 'astro-site') {
        const attr = ph.attrObj;
        edits.push({ start: attr.start, end: attr.end, text: `${attr.name}={site.${ph.key}}` });
      } else {
        const attr = ph.attrObj;
        const escaped = inlineValueFor(ph.key);
        if (attr.quote) {
          edits.push({ start: attr.valueStart, end: attr.valueEnd, text: escaped });
        } else {
          edits.push({ start: attr.start, end: attr.end, text: `${attr.name}="${escaped}"` });
        }
      }
    } else {
      if (mode === 'astro-site') {
        edits.push({ start: ph.start, end: ph.end, text: `{site.${ph.key}}` });
      } else {
        edits.push({ start: ph.start, end: ph.end, text: inlineValueFor(ph.key) });
      }
    }
  }

  if (mode === 'astro-site') {
    // 整元素内容恰为单个占位符 → 给该元素加 data-sf-bind（根元素也可）
    for (const el of parsed.elements) {
      const inner = src.slice(el.openEnd, el.closeStart).trim();
      const m = inner.match(EXACT_PLACEHOLDER_RE);
      if (!m || !PLACEHOLDER_KEY_SET.has(m[1])) continue;
      if (el.attrs.some((a) => a.lower === 'data-sf-bind')) continue;
      const pos = tagEndInsertPos(src, el);
      edits.push({ start: pos, end: pos, text: ` data-sf-bind="${m[1]}"` });
    }
  }

  if (targetBlockId) {
    const root = parsed.root;
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(targetBlockId)) {
      return { ok: false, errors: [`目标区块 ID 不合法：${targetBlockId}`], content: null, warnings: [], mode };
    }
    const rootType = (root.attrs.find((a) => a.lower === 'data-sf-block-type') || {}).value || '';
    const blockType = validation.blockType || rootType;
    const pos = tagEndInsertPos(src, root);
    // 根元素保留片段自身的 data-sf-block-type，写入目标块 ID 与 data-sf-replaceable
    edits.push({
      start: pos, end: pos,
      text: ` data-sf-block="${targetBlockId}" data-sf-replaceable`,
    });
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  let lastStart = Infinity;
  for (const edit of edits) {
    if (edit.end > lastStart) {
      // 极少数重叠（例如同一位置多个插入）继续按顺序处理；替换区间不应重叠
      if (edit.start === edit.end && edit.start === lastStart) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
        continue;
      }
      return { ok: false, errors: ['片段占位符改写区间重叠（内部错误）'], content: null, warnings: [], mode };
    }
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    lastStart = edit.start;
  }
  if (out.includes('{{site.')) {
    return { ok: false, errors: ['渲染后的片段仍残留 {{site. 占位符'], content: null, warnings: [], mode };
  }
  if (mode !== 'astro-site' && out.includes('{site.')) {
    return { ok: false, errors: ['内联渲染产生了未定义的 {site.*} 表达式'], content: null, warnings: [], mode };
  }
  return { ok: true, errors: [], content: out.trim(), warnings, mode };
}

/** 检查最终写回文件内容是否残留 {{site. 占位符 */
export function hasResidualPlaceholder(content) {
  return String(content ?? '').includes('{{site.');
}
