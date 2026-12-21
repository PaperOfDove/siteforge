/**
 * 页面编辑器 · 同源沙箱画布的骨架生成与清洗（纯逻辑，无 DOM 依赖）。
 *
 * 输入当前编辑的文件集合 + 页面条目，输出：
 *   - html：按白名单清洗后的骨架 HTML（保留 data-sf-* 标记、class、hidden 等；移除脚本/事件属性/
 *     meta/base/link/style/iframe/object/embed/form/远程资源；<a> 去除 href/target；表达式转为占位符
 *     或替换为 site.json 的简单绑定值；<Content /> 与 <slot /> 转为占位符；布局与页面按 <slot /> 组合）
 *   - css：经安全清洗的样式（去 @import/expression/远程 url()，站内根路径改写为 /site-assets/<siteId>/...），
 *     前置画布强制隐藏规则 [data-sf-block][hidden] { display: none !important; }
 *
 * 实际写入画布由父页面通过 iframe.contentDocument 写入 #sf-canvas-root 与 <style>（不使用 document.write），
 * iframe 以 sandbox="allow-same-origin"（无 allow-scripts）+ canvas.html 严格 CSP 运行。
 */
import {
  parseSource,
  getAttrValue,
  escapeHtmlText,
  escapeAttrValue,
  unescapeHtmlText,
  VOID_TAGS,
} from './source-model.js';

export const CANVAS_SHELL_PATH = '/page-editor/canvas.html';

/** 与后端 src/page-editor/preview-policy.mjs CANVAS_SHELL_CSP 一致（canvas.html 的 meta CSP 使用同一串） */
export const CANVAS_SHELL_CSP = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

export const SANITIZE_ALLOWED_TAGS = new Set([
  'html', 'body', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'div',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'figure', 'figcaption', 'img', 'strong', 'em', 'small', 'b', 'i', 'u', 's', 'mark', 'br', 'hr',
  'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'time', 'del', 'ins', 'sub', 'sup', 'details', 'summary', 'abbr', 'cite', 'q', 'kbd', 'samp', 'var',
]);

/** 危险标签整棵丢弃（不展开子节点） */
export const SANITIZE_DROP_TAGS = new Set([
  'script', 'style', 'meta', 'link', 'base', 'title', 'head', 'iframe', 'frame', 'frameset',
  'object', 'embed', 'applet', 'param', 'form', 'input', 'button', 'select', 'option', 'optgroup',
  'textarea', 'svg', 'math', 'template', 'noscript', 'canvas', 'video', 'audio', 'source', 'track',
  'portal', 'dialog', 'slot',
]);

const ALLOWED_PLAIN_ATTRS = new Set([
  'class', 'id', 'title', 'lang', 'dir', 'role', 'alt', 'width', 'height', 'loading', 'decoding',
  'datetime', 'colspan', 'rowspan', 'open', 'start', 'reversed',
]);

const DROPPED_ATTRS = new Set([
  'href', 'xlink:href', 'src', 'srcset', 'poster', 'target', 'download', 'ping', 'action',
  'formaction', 'background', 'cite', 'longdesc', 'usemap', 'data', 'rel', 'integrity', 'nonce',
  'http-equiv', 'content', 'charset', 'name', 'value', 'ismap', 'autofocus', 'autoplay', 'controls',
]);

export const CANVAS_SHELL_CSS = `html, body { margin: 0; padding: 0; }
body { min-height: 100vh; }
[data-sf-block][hidden] { display: none !important; }
.sf-skel-expr {
  display: inline-block; padding: 0 5px; border-radius: 4px; font-size: 0.85em;
  font-style: italic; color: #8a6a4a; background: rgba(176, 74, 23, 0.10);
  border: 1px dashed rgba(176, 74, 23, 0.35); vertical-align: baseline;
}
.sf-skel-content, .sf-skel-slot {
  display: block; padding: 18px 16px; margin: 10px 0; text-align: center;
  color: #8a6a4a; background: rgba(176, 74, 23, 0.06);
  border: 1px dashed rgba(176, 74, 23, 0.35); border-radius: 10px; font-size: 0.9rem;
}
`;

export function sanitizeImageSrc(raw, siteId) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (/^data:image\//i.test(text)) return text;
  if (/^https?:/i.test(text) || text.startsWith('//') || /^javascript:/i.test(text)) return null;
  if (text.startsWith('/')) {
    return `/site-assets/${encodeURIComponent(String(siteId || 'site'))}${text}`;
  }
  return null;
}

export function isSafeInlineStyle(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 600) return false;
  if (/[{}<>]/.test(text) || /[\u0000-\u001f]/.test(text)) return false;
  if (/!\s*important/i.test(text)) return false;
  if (/expression\s*\(/i.test(text) || /javascript\s*:/i.test(text)) return false;
  if (/behavior\s*:/i.test(text) || /-moz-binding/i.test(text) || /@import/i.test(text)) return false;
  if (/url\s*\(/i.test(text)) return false;
  return true;
}

function sanitizeAttributes(el, lower, ctx) {
  let out = '';
  const seen = new Set();
  for (const attr of el.attrList || []) {
    const name = String(attr.lower || '');
    if (!name || seen.has(name)) continue;
    const rawValue = attr.hasValue ? String(attr.value ?? '') : null;
    if (rawValue !== null && (rawValue.includes('{') || rawValue.includes('}'))) continue;
    if (name.startsWith('on')) continue;
    if (name === 'hidden') {
      seen.add(name);
      out += ' hidden';
      continue;
    }
    if (name === 'src') {
      if (lower !== 'img') continue;
      const cleaned = sanitizeImageSrc(rawValue, ctx.siteId);
      if (cleaned === null) continue;
      seen.add(name);
      out += ` src="${escapeAttrValue(cleaned, '"')}"`;
      continue;
    }
    if (DROPPED_ATTRS.has(name)) continue;
    if (name === 'style') {
      if (rawValue === null || !isSafeInlineStyle(rawValue)) continue;
      seen.add(name);
      out += ` style="${escapeAttrValue(rawValue.trim(), '"')}"`;
      continue;
    }
    if (name.startsWith('data-sf-') || name.startsWith('aria-') || ALLOWED_PLAIN_ATTRS.has(name)) {
      if (rawValue === null) {
        if (name.startsWith('data-sf-') || name === 'open' || name === 'reversed') {
          seen.add(name);
          out += ` ${name}`;
        }
        continue;
      }
      seen.add(name);
      out += ` ${name}="${escapeAttrValue(rawValue, '"')}"`;
      continue;
    }
    // 其余属性一律丢弃
  }
  return out;
}

function processText(text, ctx, out) {
  let literal = '';
  const flush = () => {
    // 源码文本可能已含 HTML 实体：先解码再统一转义，既保持显示语义又避免双重转义
    if (literal) { out.push(escapeHtmlText(unescapeHtmlText(literal))); literal = ''; }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (!ctx.exprStack.length) {
      if (ch === '{') {
        flush();
        ctx.exprStack.push({ hasElement: false, raw: '' });
        i += 1;
        continue;
      }
      literal += ch;
      i += 1;
      continue;
    }
    const frame = ctx.exprStack[ctx.exprStack.length - 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === ch) { j += 1; break; }
        j += 1;
      }
      frame.raw += text.slice(i, Math.min(j, text.length));
      i = j;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      const end = nl < 0 ? text.length : nl;
      frame.raw += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      frame.raw += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '{') {
      frame.raw += ch;
      ctx.exprStack.push({ hasElement: false, raw: '' });
      i += 1;
      continue;
    }
    if (ch === '}') {
      ctx.exprStack.pop();
      i += 1;
      if (ctx.exprStack.length) {
        ctx.exprStack[ctx.exprStack.length - 1].raw += `{${frame.raw}}`;
        continue;
      }
      if (frame.hasElement) continue;
      const raw = frame.raw.trim();
      const bindMatch = raw.match(/^site\.([A-Za-z][A-Za-z0-9_]*)$/);
      if (bindMatch) {
        const value = ctx.siteData[bindMatch[1]];
        if (typeof value === 'string' || typeof value === 'number') {
          out.push(escapeHtmlText(String(value)));
          continue;
        }
      }
      if (/^"[^"]*"$/.test(raw) || /^'[^']*'$/.test(raw)) {
        out.push(escapeHtmlText(raw.slice(1, -1)));
        continue;
      }
      if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
        out.push(escapeHtmlText(raw));
        continue;
      }
      out.push('<span class="sf-skel-expr" title="Astro 表达式动态内容占位">动态内容</span>');
      continue;
    }
    frame.raw += ch;
    i += 1;
  }
  flush();
}

function renderChildren(src, parentEl, ctx, out, options = {}) {
  const children = (parentEl.children || []).slice().sort((a, b) => a.start - b.start);
  const isRoot = Boolean(options.isRoot);
  let cursor = isRoot ? (options.bodyStart || 0) : parentEl.openEnd;
  const end = isRoot ? src.length : parentEl.closeStart;
  for (const child of children) {
    if (child.start < cursor) continue;
    if (child.start > end) break;
    if (child.start > cursor) processText(src.slice(cursor, child.start), ctx, out);
    renderElement(src, child, ctx, out);
    cursor = Math.max(cursor, child.closeEnd);
    if (cursor > end) break;
  }
  if (cursor < end) processText(src.slice(cursor, end), ctx, out);
}

function renderElement(src, el, ctx, out) {
  for (const frame of ctx.exprStack) frame.hasElement = true;
  const lower = el.lower;
  if (lower === 'slot') {
    ctx.slotUsed = true;
    out.push(ctx.slotHtml !== undefined
      ? ctx.slotHtml
      : '<div class="sf-skel-slot" data-sf-skel="slot">页面内容插槽（&lt;slot /&gt;）</div>');
    return;
  }
  if (lower === 'content') {
    out.push('<div class="sf-skel-content" data-sf-skel="content">文章正文（动态内容占位）</div>');
    return;
  }
  if (SANITIZE_DROP_TAGS.has(lower)) return;
  if (!SANITIZE_ALLOWED_TAGS.has(lower)) {
    // Astro 组件/未知标签：展开子节点（如 <Base>），自闭合组件直接忽略
    if (!el.selfClosing && lower !== 'html' && lower !== 'body') renderChildren(src, el, ctx, out);
    else if (lower === 'html' || lower === 'body') renderChildren(src, el, ctx, out);
    return;
  }
  const attrs = sanitizeAttributes(el, lower, ctx);
  if (el.selfClosing || VOID_TAGS.has(lower)) {
    out.push(`<${lower}${attrs}>`);
    return;
  }
  out.push(`<${lower}${attrs}>`);
  // 表达式内部渲染出的元素，其内部文本/子元素属于元素自身内容（不是外层表达式的 JS 代码），
  // 渲染子节点时临时清空表达式栈，结束后恢复外层表达式状态。
  const outerExprStack = ctx.exprStack;
  ctx.exprStack = [];
  renderChildren(src, el, ctx, out);
  ctx.exprStack = outerExprStack;
  out.push(`</${lower}>`);
}

function renderFragment(src, parsed, container, ctx, out) {
  if (container) {
    renderChildren(src, container, ctx, out);
    return;
  }
  const body = parsed.elements.find((el) => el.lower === 'body');
  if (body) {
    renderChildren(src, body, ctx, out);
    return;
  }
  renderChildren(src, parsed.root, ctx, out, { isRoot: true, bodyStart: parsed.frontmatter ? parsed.frontmatter.end : 0 });
}

function resolveRels(page, files) {
  const rels = Object.keys(files || {});
  let pageRel = typeof page?.rel === 'string' ? page.rel : '';
  let layoutRel = '';
  if (page?.kind === 'layout') {
    layoutRel = pageRel;
    pageRel = '';
  } else {
    const candidates = [];
    if (Array.isArray(page?.files)) {
      for (const rel of page.files) if (/^src\/layouts\//i.test(rel)) candidates.push(rel);
    }
    if (/^src\/layouts\//i.test(pageRel)) candidates.push(pageRel);
    for (const rel of rels) if (/^src\/layouts\//i.test(rel)) candidates.push(rel);
    layoutRel = candidates.find((rel) => /\/Base\.astro$/i.test(rel)) || candidates[0] || '';
  }
  return { pageRel, layoutRel };
}

function contentOf(files, rel) {
  const entry = files ? files[rel] : null;
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry.content === 'string') return entry.content;
  return null;
}

/** 清洗 CSS：移除 @import 与危险函数；远程 url() 替换为 data: 空占位；站内根路径改写为 /site-assets/<siteId>/... */
export function sanitizeCanvasCss(css, options = {}) {
  const siteId = encodeURIComponent(String(options.siteId || 'site'));
  let out = String(css ?? '');
  out = out.replace(/@import\b[^;]*;?/gi, '');
  out = out.replace(/expression\s*\(/gi, 'blocked(');
  out = out.replace(/javascript\s*:/gi, 'blocked:');
  out = out.replace(/behavior\s*:[^;}]*/gi, '');
  out = out.replace(/-moz-binding\s*:[^;}]*/gi, '');
  out = out.replace(/url\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi, (match, quote, target) => {
    const text = String(target).trim();
    if (/^data:/i.test(text)) return match;
    if (text.startsWith('#')) return match;
    if (/^https?:/i.test(text) || text.startsWith('//')) return 'url("data:,")';
    if (text.startsWith('/')) return `url("/site-assets/${siteId}${text.replaceAll('"', '%22')}")`;
    return 'url("data:,")';
  });
  return out;
}

/** 组合画布 CSS（壳规则 + 站点 CSS；global.css 在前、sf-custom.css 最后） */
export function buildCanvasCss({ files, siteId } = {}) {
  const rels = Object.keys(files || {})
    .filter((rel) => files[rel] && files[rel].kind === 'css' && typeof files[rel].content === 'string')
    .sort((a, b) => {
      const rank = (rel) => (rel === 'src/styles/global.css' ? 0 : rel === 'src/styles/sf-custom.css' ? 2 : 1);
      const diff = rank(a) - rank(b);
      return diff !== 0 ? diff : (a < b ? -1 : a > b ? 1 : 0);
    });
  let css = `${CANVAS_SHELL_CSS}\n`;
  for (const rel of rels) {
    css += `\n/* ${rel} */\n${sanitizeCanvasCss(files[rel].content, { siteId })}\n`;
  }
  return css;
}

/**
 * 生成画布骨架：{ html, css, rels: { pageRel, layoutRel }, injected: { slotReplaced } }。
 * 页面内容（<Base> 子元素）经 <slot /> 注入布局 <body>；仅布局时 <slot /> 渲染为占位符。
 */
export function buildCanvasSkeleton({ files, page, siteId, siteData } = {}) {
  const safeFiles = files || {};
  const safeSiteData = siteData && typeof siteData === 'object' ? siteData : {};
  const { pageRel, layoutRel } = resolveRels(page || {}, safeFiles);
  let pageHtml = '';
  let hasPageContent = false;
  if (pageRel) {
    const pageSrc = contentOf(safeFiles, pageRel);
    if (pageSrc != null) {
      const parsed = parseSource(pageSrc);
      const pageCtx = { src: pageSrc, siteId, siteData: safeSiteData, slotHtml: undefined, slotUsed: false, exprStack: [] };
      const pageOut = [];
      const baseEl = (parsed.root.children || []).find((el) => el.lower === 'base') || null;
      renderFragment(pageSrc, parsed, baseEl, pageCtx, pageOut);
      pageHtml = pageOut.join('');
      hasPageContent = true;
    }
  }
  let html = '';
  let slotReplaced = false;
  if (layoutRel) {
    const layoutSrc = contentOf(safeFiles, layoutRel);
    if (layoutSrc != null) {
      const parsed = parseSource(layoutSrc);
      const layoutCtx = {
        src: layoutSrc,
        siteId,
        siteData: safeSiteData,
        slotHtml: hasPageContent ? pageHtml : undefined,
        slotUsed: false,
        exprStack: [],
      };
      const layoutOut = [];
      const bodyEl = parsed.elements.find((el) => el.lower === 'body') || null;
      renderFragment(layoutSrc, parsed, bodyEl, layoutCtx, layoutOut);
      if (hasPageContent && !layoutCtx.slotUsed) layoutOut.push(pageHtml);
      slotReplaced = layoutCtx.slotUsed;
      html = layoutOut.join('');
    } else {
      html = pageHtml;
    }
  } else {
    html = pageHtml;
  }
  return {
    html,
    css: buildCanvasCss({ files: safeFiles, siteId }),
    rels: { pageRel, layoutRel },
    injected: { slotReplaced },
  };
}

export function escapeSkeletonAttr(value) {
  return escapeAttrValue(value, '"');
}

export function readSkeletonBlockIds(html) {
  const ids = [];
  const re = /data-sf-block="([^"]+)"/g;
  let m;
  while ((m = re.exec(String(html ?? '')))) ids.push(m[1]);
  return ids;
}

export default {
  CANVAS_SHELL_PATH,
  CANVAS_SHELL_CSP,
  CANVAS_SHELL_CSS,
  SANITIZE_ALLOWED_TAGS,
  SANITIZE_DROP_TAGS,
  sanitizeImageSrc,
  isSafeInlineStyle,
  sanitizeCanvasCss,
  buildCanvasCss,
  buildCanvasSkeleton,
  readSkeletonBlockIds,
};
