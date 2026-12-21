/**
 * Frontmatter 读写：解析常见 YAML 子集，并原样保留编辑器不认识的字段。
 * 目标不是实现完整 YAML，而是让不同博客系统的 Markdown 都能安全往返。
 */

const MANAGED_BASE = ['title', 'description', 'tags', 'categories', 'pinned', 'draft', 'cover'];
const DATE_CANDIDATES = ['pubDate', 'date', 'published', 'publishDate', 'created'];
const UPDATED_CANDIDATES = ['updated', 'modified', 'lastmod', 'update'];

export const ALL_KNOWN_KEYS = new Set([
  ...MANAGED_BASE,
  ...DATE_CANDIDATES,
  ...UPDATED_CANDIDATES,
  'authors',
  'author',
  'slug',
  'layout',
  'image',
  'summary',
  'excerpt',
]);

export function normalizeDate(value) {
  if (!value && value !== 0) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (!s) return '';
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10);
}

function stripInlineComment(value) {
  const s = String(value ?? '');
  let quote = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && quote === '"') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

function splitFlow(inner) {
  const parts = [];
  let buf = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && quote === '"') { buf += inner[i + 1] ?? ''; i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '[' || ch === '{') { depth += 1; buf += ch; continue; }
    if (ch === ']' || ch === '}') { depth -= 1; buf += ch; continue; }
    if (ch === ',' && depth === 0) { parts.push(buf); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseScalar(raw) {
  let value = stripInlineComment(String(raw ?? '').trim());
  if (!value) return '';
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    return inner ? splitFlow(inner).map(parseScalar) : [];
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+$/.test(value) && !/^\d{4}$/.test(value)) return Number(value);
  if (/^-?\d+\.\d+$/.test(value)) return Number(value);
  return value;
}

function parseBlockValue(valueText, blockLines) {
  const first = stripInlineComment(valueText).trim();
  if (first.startsWith('|') || first.startsWith('>')) {
    const joined = blockLines.map((l) => l.replace(/^\s{0,4}/, '')).join('\n').replace(/\s+$/, '');
    return joined;
  }
  if (!first) {
    const items = [];
    for (const line of blockLines) {
      const m = line.match(/^\s*-\s+(.*)$/) || line.match(/^-\s+(.*)$/);
      if (m) items.push(m[1].trim());
      else if (line.trim() && !/^\s/.test(line)) items.push('');
    }
    if (items.length) return items.map(parseScalar);
    return '';
  }
  return parseScalar(first);
}

/**
 * 解析 frontmatter。
 * @returns {{has:boolean,data:Object,body:string,entries:Array,error:string}}
 */
export function parseFrontmatter(rawInput) {
  const raw = String(rawInput ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\+\+\+[ \t]*\n/.test(raw)) {
    return { has: false, data: {}, body: raw, entries: [], error: '该文件使用 TOML frontmatter（+++），编辑器暂不支持安全改写' };
  }
  const match = raw.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!match) {
    if (/^---[ \t]*\n/.test(raw)) {
      return { has: false, data: {}, body: raw, entries: [], error: 'frontmatter 缺少结束的 ---，无法安全解析' };
    }
    return { has: false, data: {}, body: raw, entries: [], error: '' };
  }
  const yaml = match[1];
  const body = raw.slice(match[0].length);
  const lines = yaml.split('\n');
  const entries = [];
  let i = 0;

  while (i < lines.length) {
    if (!lines[i].trim()) { i += 1; continue; }
    const m = lines[i].match(/^([^\s#][^:]*?)\s*:\s*(.*)$/);
    if (!m) {
      // 不是合法键行：作为孤立块挂到上一条目的 raw 中，保持原样
      if (entries.length) entries[entries.length - 1].raw.push(lines[i]);
      i += 1;
      continue;
    }
    const key = m[1].trim();
    const start = i;
    const block = [];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) { block.push(next); i += 1; continue; }
      if (/^\s/.test(next) || /^-\s+/.test(next)) { block.push(next); i += 1; continue; }
      break;
    }
    while (block.length && !block[block.length - 1].trim()) block.pop();
    const rawLines = lines.slice(start, start + 1 + block.length);
    entries.push({ key, valueText: m[2], raw: rawLines, value: parseBlockValue(m[2], block) });
  }

  const data = {};
  for (const entry of entries) {
    if (data[entry.key] === undefined) data[entry.key] = entry.value;
    else data[entry.key] = entry.value; // 重复键以最后一次为准
  }

  return { has: true, data, body, entries, error: '' };
}

export function pickDateField(keys, schemaText = '') {
  const set = new Set(keys);
  for (const key of DATE_CANDIDATES) if (set.has(key)) return key;
  for (const key of DATE_CANDIDATES) {
    if (schemaText && new RegExp(`\\b${key}\\s*:`, 'i').test(schemaText)) return key;
  }
  return 'pubDate';
}

export function pickUpdatedField(keys, schemaText = '') {
  const set = new Set(keys);
  for (const key of UPDATED_CANDIDATES) if (set.has(key)) return key;
  for (const key of UPDATED_CANDIDATES) {
    if (schemaText && new RegExp(`\\b${key}\\s*:`, 'i').test(schemaText)) return key;
  }
  return '';
}

export function extractSchemaKeys(schemaText) {
  const text = String(schemaText ?? '');
  if (!text) return new Set();
  const keys = new Set();
  const objectMatch = text.match(/z\s*\.\s*object\s*\(\s*\{([\s\S]*?)\}\s*\)/);
  const scope = objectMatch ? objectMatch[1] : text;
  for (const m of scope.matchAll(/(?:^|[,{\s])([A-Za-z_][\w]*)\s*:/g)) keys.add(m[1]);
  return keys;
}

function needsQuote(value) {
  const s = String(value);
  if (!s) return true;
  if (/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(s)) return true;
  if (/:\s|\s#/.test(s)) return true;
  if (/\s$/.test(s) || /^\s/.test(s)) return true;
  if (/^(true|false|null|~|yes|no|on|off)$/i.test(s)) return true;
  if (/^-?\d+(\.\d+)?$/.test(s)) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return true;
  return false;
}

export function formatScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  let text = String(value).replace(/[\r\n]+/g, ' ').trim();
  if (text === '') return "''";
  if (needsQuote(text)) return `'${text.replaceAll("'", "''")}'`;
  return text;
}

/** 日期字段专用：日期形状的值不加引号，让 YAML 解析成 date 而不是字符串 */
function formatDateScalar(value) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!text) return "''";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return formatScalar(text);
}

export function formatArray(values) {
  const list = (values || []).map((v) => formatScalar(v)).filter((v) => v !== "''");
  return `[${list.join(', ')}]`;
}

/**
 * 组装 Markdown 文件。
 * @param {object} options
 * @param {object} options.data 归一化字段
 * @param {string} options.body 正文
 * @param {Array} options.extraEntries 需要原样保留的 frontmatter 条目
 * @param {Set<string>} options.managedKeys 由编辑器接管的键
 * @param {object} options.fields {dateField, updatedField, supported}
 * @param {string} [options.rawDate] 原文件里的日期标量原文（未改日期时原样保留）
 */
export function composeMarkdown({ data, body, extraEntries = [], managedKeys, fields, rawDate = null }) {
  const lines = ['---'];
  const support = fields?.supported || {};
  lines.push(`title: ${formatScalar(data.title || '未命名文章')}`);

  if (support.description !== false) {
    lines.push(`description: ${formatScalar(data.description || '')}`);
  }

  const dateField = fields?.dateField || 'pubDate';
  const date = normalizeDate(data.date) || new Date().toISOString().slice(0, 10);
  // 日期未被修改时原样回写原始标量，避免丢掉时分秒与时区
  const raw = rawDate == null ? '' : String(rawDate).trim();
  const safeRaw = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(raw);
  const dateText = (safeRaw && normalizeDate(raw) === date) ? raw : formatDateScalar(date);
  lines.push(`${dateField}: ${dateText}`);

  const updatedField = fields?.updatedField;
  if (updatedField && data.updated) {
    lines.push(`${updatedField}: ${formatScalar(normalizeDate(data.updated))}`);
  }

  if (support.categories !== false) {
    lines.push(`categories: ${formatArray(data.categories || [])}`);
  }
  if (support.tags !== false) {
    lines.push(`tags: ${formatArray(data.tags || [])}`);
  }
  if (support.pinned !== false && data.pinned) {
    lines.push('pinned: true');
  }
  if (support.draft !== false && data.draft) {
    lines.push('draft: true');
  }
  if (support.cover !== false && data.cover) {
    lines.push(`cover: ${formatScalar(data.cover)}`);
  }

  const managed = managedKeys || new Set([...MANAGED_BASE, dateField, updatedField].filter(Boolean));
  for (const entry of extraEntries) {
    if (managed.has(entry.key)) continue;
    lines.push(...entry.raw);
  }

  lines.push('---');
  return `${lines.join('\n')}\n\n${String(body ?? '').replace(/^[\r\n]+/, '')}`;
}

/** 归一化前台使用的字段对象 */
export function normalizePostMeta(data, fields = {}) {
  const dateField = fields.dateField || 'pubDate';
  const updatedField = fields.updatedField || '';
  const tags = Array.isArray(data.tags) ? data.tags.map(String) : (data.tags ? String(data.tags).split(/[,，]/).map((s) => s.trim()).filter(Boolean) : []);
  const categories = Array.isArray(data.categories)
    ? data.categories.map(String)
    : (data.categories ? String(data.categories).split(/[,，/]/).map((s) => s.trim()).filter(Boolean) : []);
  return {
    title: data.title != null ? String(data.title) : '',
    description: data.description != null ? String(data.description) : (data.summary != null ? String(data.summary) : ''),
    date: normalizeDate(data[dateField] ?? data.date ?? ''),
    updated: updatedField ? normalizeDate(data[updatedField] ?? '') : '',
    tags,
    categories,
    pinned: data.pinned === true || data.pinned === 'true',
    draft: data.draft === true || data.draft === 'true',
    cover: data.cover != null ? String(data.cover) : (data.image != null ? String(data.image) : ''),
    authors: Array.isArray(data.authors) ? data.authors.map(String) : [],
  };
}
