/**
 * 轻量 Markdown 渲染器：用于编辑器实时预览。
 * 只覆盖博客写作常用语法，输出严格转义，避免在工具页面内执行用户脚本。
 */
import { escapeHtml } from './util.mjs';

const BLOCK_START = /^(#{1,6}\s|```|~~~|>\s?|[-*+]\s|\d+[.)]\s|\|.*\||-{3,}\s*$|\*{3,}\s*$)/;

function safeUrl(url, kind = 'link') {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  if (/^(javascript|vbscript|data):/i.test(raw)) {
    if (kind === 'image' && /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);base64,/i.test(raw)) return raw;
    return '#';
  }
  return raw.replaceAll('"', '%22').replaceAll('<', '%3C').replaceAll('>', '%3E');
}

function inline(text, context) {
  let out = escapeHtml(text);
  const codeSpans = [];
  // 行内代码先摘出来，避免被后续强调语法改写
  out = out.replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks, code) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(`<code>${code.trim()}</code>`);
    return token;
  });

  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^"]*)&quot;)?\)/g, (m, alt, src, title) => {
    const url = context.rewriteImage ? context.rewriteImage(src) : src;
    const t = title ? ` title="${title}"` : '';
    return `<img src="${safeUrl(url, 'image')}" alt="${alt}"${t} loading="lazy">`;
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^"]*)&quot;)?\)/g, (m, label, href, title) => {
    const url = /^https?:\/\//i.test(href) ? href : href;
    const t = title ? ` title="${title}"` : '';
    const external = /^https?:\/\//i.test(url);
    return `<a href="${safeUrl(url)}"${t}${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`;
  });

  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeSpans[Number(i)] || '');
  return out;
}

function isBlank(line) {
  return !String(line ?? '').trim();
}

function renderList(lines, start, ordered, context = {}) {
  const items = [];
  let i = start;
  let current = null;
  const marker = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;

  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(marker);
    if (m) {
      if (current) items.push(current);
      current = { text: m[1], continuation: [] };
      i += 1;
      continue;
    }
    // 列表项的续行（缩进或普通文本）归入当前项
    if (current && !isBlank(line) && !BLOCK_START.test(line.trim()) && /^\s{2,}/.test(line)) {
      current.continuation.push(line.trim());
      i += 1;
      continue;
    }
    break;
  }
  if (current) items.push(current);
  const tag = ordered ? 'ol' : 'ul';
  const body = items
    .map((item) => {
      const text = [item.text, ...item.continuation].join(' ');
      return `<li>${inline(text, context)}</li>`;
    })
    .join('');
  return { html: `<${tag}>${body}</${tag}>`, next: i };
}

function splitTableRow(line) {
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let buf = '';
  let escaped = false;
  for (const ch of s) {
    if (escaped) { buf += ch; escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '|') { cells.push(buf.trim()); buf = ''; continue; }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

/**
 * @param {string} markdown
 * @param {{ rewriteImage?: (src:string)=>string }} options
 */
export function renderMarkdown(markdown, options = {}) {
  const context = { rewriteImage: options.rewriteImage || null };
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  const lines = text.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (isBlank(line)) { i += 1; continue; }

    // 围栏代码块
    const fence = trimmed.match(/^(```+|~~~+)\s*([\w#+.-]*)\s*$/);
    if (fence) {
      const marker = fence[1][0];
      const lang = fence[2] || '';
      const buf = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${marker}{3,}\\s*$`).test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      const klass = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre class="md-code"><div class="md-code-bar"><span>${escapeHtml(lang || 'code')}</span><button type="button" class="md-copy" data-copy-code>复制</button></div><code${klass}>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 标题
    const heading = trimmed.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const label = heading[2];
      const id = label.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-').slice(0, 60);
      out.push(`<h${level} id="${escapeHtml(id)}">${inline(label, context)}</h${level}>`);
      i += 1;
      continue;
    }

    // 分割线
    if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
      out.push('<hr>');
      i += 1;
      continue;
    }

    // 表格
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${header.map((c) => `<th>${inline(c, context)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, context)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
      );
      continue;
    }

    // 引用
    if (/^>\s?/.test(trimmed)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'), options)}</blockquote>`);
      continue;
    }

    // 列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const r = renderList(lines, i, false, context);
      out.push(r.html);
      i = r.next;
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const r = renderList(lines, i, true, context);
      out.push(r.html);
      i = r.next;
      continue;
    }

    // 段落：保留单换行（中文写作习惯）
    const buf = [line];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !BLOCK_START.test(lines[i].trim()) && !/^\s{2,}/.test(lines[i])) {
      buf.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${inline(buf.join('\n'), context).replaceAll('\n', '<br>')}</p>`);
  }

  return out.join('\n');
}

/** 从 Markdown 提取纯文本摘要 */
export function stripMarkdown(markdown, max = 140) {
  let text = String(markdown ?? '')
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > max) text = `${text.slice(0, max - 1)}…`;
  return text;
}
