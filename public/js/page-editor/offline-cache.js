/**
 * 页面编辑器 · Phase 5B 离线数据缓存（sessions / pagesIndex）纯逻辑 + 可注入存储。
 *
 * 设计：
 *  - 与 drafts 共用同一个 IndexedDB 数据库 `siteforge-page-editor`（v2：drafts/sessions/pagesIndex）；
 *    升级只补齐缺失 object store，不删除既有 drafts 数据。
 *  - pagesIndex：按 `siteId + pageId` 隔离缓存最近打开的页面（键 `sf-pe:page:<siteId>:<pageId>`），
 *    仅保存可编辑文件白名单（rel/kind/content/sha256/baseline/updatedAt）与页面/站点元信息；
 *    不保存令牌、敏感文件、构建产物或远端内容；按最近 N 页 / 总量上限清理，配额失败降级返回错误。
 *  - sessions：按站点记录最近站点/页面元信息（键 `sf-pe:session:<siteId>`），不含令牌。
 *  - 草稿仍由 drafts store 负责（本模块不改写 drafts 记录，离线壳直接复用 createDraftStore）。
 */
import {
  createIndexedDbAdapter, createMemoryAdapter, normalizeBaseline, sessionStorageKey,
  EDITOR_DB_NAME, EDITOR_DB_VERSION, EDITOR_DB_STORES, utf8ByteLength, PAGE_INDEX_KEY_PREFIX,
} from './drafts.js';
import { sha256Hex } from './hash.js';

export const OFFLINE_CACHE_SCHEMA = 1;
export const OFFLINE_CACHE_LIMITS = Object.freeze({
  maxPages: 20,
  maxFilesPerPage: 40,
  maxFileBytes: 512 * 1024,
  maxPageBytes: 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  ttlMs: 30 * 24 * 60 * 60 * 1000,
});

const CACHE_REL_RE = /\.(astro|html?|css|json|md|mdx|txt|js|mjs|cjs|ya?ml|toml|svg)$/i;
const BLOCKED_REL_PREFIXES = [
  'node_modules/', '.git/', '.siteforge/', '.astro/', '.cache/', '.vercel/', '.netlify/',
  'dist/', 'build/', 'out/', '_site/', 'coverage/', 'previews/', 'public/', 'scripts/', 'logs/',
];
const BLOCKED_SEGMENTS = new Set([
  'node_modules', '.git', '.siteforge', '.astro', '.cache', '.vercel', '.netlify', 'dist', 'build',
  'out', '_site', 'coverage', 'previews', 'public', 'scripts', 'logs',
]);
const SENSITIVE_REL_RE = /(^|\/)(?:\.env[^/]*|[^/]*\.(?:pem|key|p12|pfx|crt|jks|keystore)|id_rsa|id_ed25519|credentials?[^/]*|secrets?[^/]*|[^/]*token[^/]*|[^/]*password[^/]*|[^/]*secret[^/]*)($|\/)/i;

function safeText(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/** 是否允许进入离线缓存的可编辑源文件白名单（排除敏感文件/构建产物/隐藏路径） */
export function isCacheableRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 260) return false;
  if (rel.includes('\\') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.includes('\0')) return false;
  if (rel.includes('//')) return false;
  const segs = rel.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) return false;
    if (/[\u0000-\u001f\u007f]/.test(seg) || seg.endsWith('.') || seg.endsWith(' ')) return false;
  }
  const lower = rel.toLowerCase();
  if (BLOCKED_SEGMENTS.has(segs[segs.length - 1].toLowerCase())) return false;
  if (segs.some((seg) => BLOCKED_SEGMENTS.has(seg.toLowerCase()))) return false;
  if (BLOCKED_REL_PREFIXES.some((prefix) => lower === prefix.replace(/\/$/, '') || lower.startsWith(prefix))) return false;
  if (SENSITIVE_REL_RE.test(rel)) return false;
  return CACHE_REL_RE.test(lower);
}

export function pageStorageKey(siteId, pageId) {
  return `${PAGE_INDEX_KEY_PREFIX}${encodeURIComponent(String(siteId ?? ''))}:${encodeURIComponent(String(pageId ?? ''))}`;
}

export function parsePageStorageKey(key) {
  const text = String(key ?? '');
  if (!text.startsWith(PAGE_INDEX_KEY_PREFIX)) return null;
  const rest = text.slice(PAGE_INDEX_KEY_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  try {
    return { siteId: decodeURIComponent(rest.slice(0, sep)), pageId: decodeURIComponent(rest.slice(sep + 1)) };
  } catch {
    return null;
  }
}

export function summarizePageRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const files = record.files && typeof record.files === 'object' ? Object.keys(record.files) : [];
  return {
    siteId: String(record.siteId || ''),
    pageId: String(record.pageId || ''),
    siteName: String(record.siteName || ''),
    pageTitle: String(record.pageTitle || ''),
    pageRel: String(record.pageRel || ''),
    pageKind: String(record.pageKind || ''),
    level: String(record.level || ''),
    updatedAt: Number(record.updatedAt) || 0,
    cachedAt: Number(record.cachedAt) || 0,
    fileCount: Number.isFinite(Number(record.fileCount)) ? Number(record.fileCount) : files.length,
    filesCount: files.length,
    totalBytes: Number.isFinite(Number(record.totalBytes)) ? Number(record.totalBytes) : 0,
    dirtyRels: Array.isArray(record.dirtyRels) ? [...record.dirtyRels] : [],
    hasFiles: files.length > 0,
    truncated: Boolean(record.truncated),
  };
}

function formatBytesText(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 构建页面离线缓存记录（纯函数）：仅白名单可编辑文件、大小/数量限制；
 * 返回 { ok, record, skipped } 或 { ok:false, error }。记录字段全部白名单，不含令牌/敏感字段。
 */
export function buildPageCacheRecord({
  siteId, siteName = '', pageId, pageTitle = '', pageRel = '', pageKind = '', level = '',
  files = {}, dirtyRels = [], now = Date.now(), limits = {},
} = {}) {
  const sid = String(siteId ?? '');
  const pid = String(pageId ?? '');
  if (!sid || !pid) {
    return { ok: false, error: { code: 'INVALID_CACHE_KEY', message: '缺少站点或页面标识，无法写入离线缓存' }, record: null, skipped: [] };
  }
  const limit = { ...OFFLINE_CACHE_LIMITS, ...limits };
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const dirtySet = new Set((Array.isArray(dirtyRels) ? dirtyRels : []).map(String));
  const entries = Object.entries(files && typeof files === 'object' ? files : {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const outFiles = {};
  const skipped = [];
  let totalBytes = 0;
  let count = 0;
  for (const [rel, file] of entries) {
    if (!file || typeof file !== 'object' || typeof file.content !== 'string') continue;
    if (file.readOnly) continue;
    if (!isCacheableRel(rel)) { skipped.push({ rel, reason: 'blocked-rel' }); continue; }
    if (count >= limit.maxFilesPerPage) { skipped.push({ rel, reason: 'max-files' }); continue; }
    const bytes = utf8ByteLength(file.content);
    if (bytes > limit.maxFileBytes) { skipped.push({ rel, reason: 'max-file-bytes' }); continue; }
    if (totalBytes + bytes > limit.maxPageBytes) { skipped.push({ rel, reason: 'max-page-bytes' }); continue; }
    const baseline = normalizeBaseline(file.baseline);
    outFiles[rel] = {
      rel,
      kind: safeText(file.kind, 32),
      content: file.content,
      sha256: sha256Hex(file.content),
      size: bytes,
      baseline,
      updatedAt: at,
      dirty: dirtySet.has(rel),
    };
    totalBytes += bytes;
    count += 1;
  }
  const record = {
    schema: OFFLINE_CACHE_SCHEMA,
    siteId: sid,
    pageId: pid,
    siteName: safeText(siteName, 120),
    pageTitle: safeText(pageTitle, 200),
    pageRel: safeText(pageRel, 260),
    pageKind: safeText(pageKind, 32),
    level: safeText(level, 24),
    updatedAt: at,
    cachedAt: at,
    fileCount: count,
    totalBytes,
    dirtyRels: [...dirtySet].filter((rel) => Object.prototype.hasOwnProperty.call(outFiles, rel)),
    files: outFiles,
    truncated: skipped.length > 0,
    skippedCount: skipped.length,
  };
  return { ok: true, record, skipped };
}

/**
 * 离线缓存 store：pagesIndex + sessions 两个 object store（与 drafts 同 DB，升级不丢草稿）。
 * 可注入 adapters 或 indexedDB/factory（无 IndexedDB 时回退内存适配器，便于单测/降级）。
 */
export function createOfflineCacheStore(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const limits = { ...OFFLINE_CACHE_LIMITS, ...(options.limits || {}) };
  const factory = options.indexedDB !== undefined ? options.indexedDB : options.factory;
  const provided = options.adapters && typeof options.adapters === 'object' ? options.adapters : {};
  const makeAdapter = (storeName) => {
    if (provided[storeName]) return provided[storeName];
    if (factory) return createIndexedDbAdapter({ indexedDB: factory, factory, storeName, stores: EDITOR_DB_STORES, version: EDITOR_DB_VERSION });
    return createMemoryAdapter();
  };
  const pagesAdapter = makeAdapter('pagesIndex');
  const sessionsAdapter = makeAdapter('sessions');
  const memoryMode = !factory;

  async function readAllPageRecords() {
    let keys = [];
    try { keys = await pagesAdapter.keys(PAGE_INDEX_KEY_PREFIX); } catch { return []; }
    const out = [];
    for (const key of keys) {
      let record = null;
      try { record = await pagesAdapter.get(key); } catch { record = null; }
      if (record && typeof record === 'object') out.push({ key, record });
      else if (record === null) { try { await pagesAdapter.delete(key); } catch { /* ignore */ } }
    }
    out.sort((a, b) => (Number(b.record.updatedAt) || 0) - (Number(a.record.updatedAt) || 0));
    return out;
  }

  async function prunePages({ at = now(), includeExpired = true, maxPages = limits.maxPages, maxTotalBytes = limits.maxTotalBytes, keepKey = '', incomingBytes = 0 } = {}) {
    const all = await readAllPageRecords();
    const evicted = [];
    let total = 0;
    const alive = [];
    for (const item of all) {
      const expired = includeExpired && limits.ttlMs > 0 && at - (Number(item.record.updatedAt) || 0) > limits.ttlMs;
      if (expired && item.key !== keepKey) {
        try { await pagesAdapter.delete(item.key); } catch { /* ignore */ }
        evicted.push({ ...summarizePageRecord(item.record), reason: 'expired' });
        continue;
      }
      alive.push(item);
      total += utf8ByteLength(JSON.stringify(item.record));
    }
    // 从最旧开始清理，保留 keepKey 尽量不删；直到数量/总量满足限制
    const candidates = alive.filter((item) => item.key !== keepKey).sort((a, b) => (Number(a.record.updatedAt) || 0) - (Number(b.record.updatedAt) || 0));
    let count = alive.length + (incomingBytes > 0 && !alive.some((i) => i.key === keepKey) ? 1 : 0);
    let bytes = total + (incomingBytes > 0 && !alive.some((i) => i.key === keepKey) ? incomingBytes : 0);
    for (const item of candidates) {
      if (count <= maxPages && bytes <= maxTotalBytes) break;
      try { await pagesAdapter.delete(item.key); } catch { break; }
      evicted.push({ ...summarizePageRecord(item.record), reason: 'limit' });
      count -= 1;
      bytes -= utf8ByteLength(JSON.stringify(item.record));
    }
    return evicted;
  }

  async function saveSession({ siteId, siteName = '', level = '', activePageId = '', activePageTitle = '', now: at } = {}) {
    const sid = String(siteId ?? '');
    if (!sid) return null;
    const ts = Number.isFinite(Number(at)) ? Number(at) : now();
    const record = {
      schema: OFFLINE_CACHE_SCHEMA,
      siteId: sid,
      siteName: safeText(siteName, 120),
      level: safeText(level, 24),
      activePageId: safeText(activePageId, 300),
      activePageTitle: safeText(activePageTitle, 200),
      updatedAt: ts,
    };
    try { await sessionsAdapter.set(sessionStorageKey(sid), record); } catch { return null; }
    return record;
  }

  async function loadSession(siteId) {
    try {
      const record = await sessionsAdapter.get(sessionStorageKey(String(siteId ?? '')));
      if (!record || typeof record !== 'object') return null;
      if (limits.ttlMs > 0 && now() - (Number(record.updatedAt) || 0) > limits.ttlMs) return null;
      return record;
    } catch { return null; }
  }

  async function listSessions() {
    let keys = [];
    try { keys = await sessionsAdapter.keys('sf-pe:session:'); } catch { return []; }
    const out = [];
    for (const key of keys) {
      let record = null;
      try { record = await sessionsAdapter.get(key); } catch { record = null; }
      if (!record || typeof record !== 'object') continue;
      if (limits.ttlMs > 0 && now() - (Number(record.updatedAt) || 0) > limits.ttlMs) continue;
      out.push(record);
    }
    out.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    return out;
  }

  async function removeSession(siteId) {
    try {
      const key = sessionStorageKey(String(siteId ?? ''));
      const existed = await sessionsAdapter.get(key);
      await sessionsAdapter.delete(key);
      return Boolean(existed);
    } catch { return false; }
  }

  async function savePage(input = {}) {
    const at = Number.isFinite(Number(input.now)) ? Number(input.now) : now();
    const built = buildPageCacheRecord({ ...input, now: at, limits });
    if (!built.ok) return { ok: false, error: built.error, skipped: [], evicted: [] };
    const record = built.record;
    const key = pageStorageKey(record.siteId, record.pageId);
    const pageBytes = utf8ByteLength(JSON.stringify(record));
    if (pageBytes > limits.maxTotalBytes) {
      return {
        ok: false,
        error: { code: 'OFFLINE_CACHE_QUOTA', message: `当前页面离线缓存约 ${formatBytesText(pageBytes)}，超过离线缓存总容量上限 ${formatBytesText(limits.maxTotalBytes)}，未写入；在线编辑与草稿不受影响。` },
        skipped: built.skipped, evicted: [],
      };
    }
    let evicted = [];
    try { evicted = await prunePages({ at, keepKey: key, incomingBytes: pageBytes }); } catch { evicted = []; }
    try {
      await pagesAdapter.set(key, record);
    } catch (error) {
      // 配额/写入失败：清理最旧页面后重试一次；仍失败则降级返回错误（不抛异常、不影响在线编辑）
      try {
        const more = await prunePages({ at, keepKey: key, incomingBytes: pageBytes, maxPages: 1, maxTotalBytes: limits.maxTotalBytes });
        evicted = evicted.concat(more);
        await pagesAdapter.set(key, record);
      } catch (error2) {
        return {
          ok: false,
          error: {
            code: 'OFFLINE_CACHE_WRITE_FAILED',
            message: `离线缓存写入失败（${safeText(error2?.message || error?.message || 'IndexedDB 写入错误', 160)}），可能是本地存储配额不足；在线编辑与草稿不受影响，可稍后重试。`,
          },
          skipped: built.skipped, evicted,
        };
      }
    }
    await saveSession({
      siteId: record.siteId, siteName: record.siteName, level: record.level,
      activePageId: record.pageId, activePageTitle: record.pageTitle, now: at,
    });
    return { ok: true, record, summary: summarizePageRecord(record), skipped: built.skipped, evicted, blocked: built.skipped.length > 0 };
  }

  /** 保存成功后更新已缓存页面的文件内容与基线（页面记录不存在时返回 NOT_CACHED，不新建） */
  async function updatePageBaseline({ siteId, pageId, files = {}, now: at } = {}) {
    const key = pageStorageKey(String(siteId ?? ''), String(pageId ?? ''));
    let existing = null;
    try { existing = await pagesAdapter.get(key); } catch { existing = null; }
    if (!existing || typeof existing !== 'object') return { ok: false, reason: 'NOT_CACHED' };
    const ts = Number.isFinite(Number(at)) ? Number(at) : now();
    const nextFiles = { ...(existing.files || {}) };
    for (const [rel, cached] of Object.entries(nextFiles)) {
      const current = files && typeof files === 'object' ? files[rel] : null;
      if (!current || typeof current !== 'object' || typeof current.content !== 'string' || current.readOnly) continue;
      if (!isCacheableRel(rel)) continue;
      const bytes = utf8ByteLength(current.content);
      if (bytes > limits.maxFileBytes) continue;
      nextFiles[rel] = {
        ...cached,
        kind: safeText(current.kind || cached.kind, 32),
        content: current.content,
        sha256: sha256Hex(current.content),
        size: bytes,
        baseline: normalizeBaseline(current.baseline),
        updatedAt: ts,
      };
    }
    const record = {
      ...existing,
      files: nextFiles,
      fileCount: Object.keys(nextFiles).length,
      totalBytes: Object.values(nextFiles).reduce((sum, f) => sum + (Number(f.size) || 0), 0),
      updatedAt: ts,
      savedAt: ts,
    };
    try { await pagesAdapter.set(key, record); } catch (error) {
      return { ok: false, reason: 'WRITE_FAILED', error: { code: 'OFFLINE_CACHE_WRITE_FAILED', message: `离线缓存基线更新失败：${safeText(error?.message || error, 120)}` } };
    }
    return { ok: true, record, summary: summarizePageRecord(record) };
  }

  async function loadPage(siteId, pageId, opts = {}) {
    try {
      const record = await pagesAdapter.get(pageStorageKey(siteId, pageId));
      if (!record || typeof record !== 'object') return null;
      if (!opts.includeExpired && limits.ttlMs > 0 && now() - (Number(record.updatedAt) || 0) > limits.ttlMs) return null;
      return record;
    } catch { return null; }
  }

  async function listPages(opts = {}) {
    const all = await readAllPageRecords();
    const at = now();
    const sid = String(opts.siteId || '');
    const out = [];
    for (const item of all) {
      if (sid && item.record.siteId !== sid) continue;
      if (!opts.includeExpired && limits.ttlMs > 0 && at - (Number(item.record.updatedAt) || 0) > limits.ttlMs) continue;
      out.push(opts.full ? item.record : summarizePageRecord(item.record));
    }
    return out;
  }

  async function removePage(siteId, pageId) {
    try {
      const key = pageStorageKey(siteId, pageId);
      const existed = await pagesAdapter.get(key);
      await pagesAdapter.delete(key);
      return Boolean(existed);
    } catch { return false; }
  }

  async function clearSite(siteId) {
    let removed = 0;
    const all = await readAllPageRecords();
    for (const item of all) {
      if (item.record.siteId !== String(siteId ?? '')) continue;
      try { await pagesAdapter.delete(item.key); removed += 1; } catch { /* ignore */ }
    }
    if (await removeSession(siteId)) removed += 1;
    return removed;
  }

  async function prune(opts = {}) {
    const at = opts.now !== undefined ? opts.now : now();
    let evicted = [];
    try { evicted = await prunePages({ at, includeExpired: true }); } catch { evicted = []; }
    try {
      const sessions = await listSessions();
      const stale = [];
      for (const session of sessions) {
        if (limits.ttlMs > 0 && at - (Number(session.updatedAt) || 0) > limits.ttlMs) stale.push(session);
      }
      for (const session of stale) { await removeSession(session.siteId); evicted.push({ siteId: session.siteId, reason: 'session-expired' }); }
    } catch { /* ignore */ }
    return { evicted };
  }

  async function getStats() {
    const all = await readAllPageRecords();
    const at = now();
    const live = all.filter((item) => !(limits.ttlMs > 0 && at - (Number(item.record.updatedAt) || 0) > limits.ttlMs));
    return {
      pageCount: live.length,
      totalBytes: live.reduce((sum, item) => sum + utf8ByteLength(JSON.stringify(item.record)), 0),
      maxPages: limits.maxPages,
      maxTotalBytes: limits.maxTotalBytes,
      backing: memoryMode ? 'memory' : 'indexeddb',
      dbName: EDITOR_DB_NAME,
      dbVersion: EDITOR_DB_VERSION,
    };
  }

  return {
    limits,
    adapter: pagesAdapter,
    pagesAdapter,
    sessionsAdapter,
    savePage,
    updatePageBaseline,
    loadPage,
    listPages,
    removePage,
    clearSite,
    prune,
    saveSession,
    loadSession,
    listSessions,
    removeSession,
    getStats,
  };
}

export default {
  OFFLINE_CACHE_SCHEMA,
  OFFLINE_CACHE_LIMITS,
  isCacheableRel,
  pageStorageKey,
  parsePageStorageKey,
  summarizePageRecord,
  buildPageCacheRecord,
  createOfflineCacheStore,
};
