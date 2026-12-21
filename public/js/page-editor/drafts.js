/**
 * 页面编辑器 · 草稿 / 会话缓存（纯逻辑 + 可注入存储适配器；import 时不访问 DOM / IndexedDB）。
 *
 * 设计：
 *  - 草稿按 `siteId + pageId` 隔离，key 为 `sf-pe:draft:<siteId>:<pageId>`；单条草稿保存页面所有受影响文件的内容快照
 *    （不是基于旧映射的补丁，解析失败也能原样恢复）与每个文件的基线指纹（sha256）。
 *  - 适配器接口：{ get(key), set(key, value), delete(key), keys(prefix?), clear() }，方法可返回 Promise。
 *    默认提供 createMemoryAdapter()（单测/无 IDB 环境）与 createIndexedDbAdapter()（浏览器；仅调用时访问 indexedDB）。
 *  - 共享文件（如 Base.astro）可能同时出现在多个页面的草稿中：mergeSharedDraftFiles / collectOverlay 按
 *    「优先当前页面，否则最新 updatedAt/rev」选择，并报告不同内容的冲突。
 *  - 基线比较：compareBaseline(baseline, current) → 'unchanged' | 'changed' | 'deleted' | 'unknown'。
 *  - 保留策略：草稿 TTL（默认 14 天）、每站点最多 30 条、总配额 5 MB；超配额先清理过期草稿再拒绝（DRAFT_QUOTA_EXCEEDED）。
 */
import { sha256Hex } from './hash.js';

export const DRAFT_SCHEMA_VERSION = 1;
export const DRAFT_KEY_PREFIX = 'sf-pe:draft:';
export const SESSION_KEY_PREFIX = 'sf-pe:session:';
export const PAGE_INDEX_KEY_PREFIX = 'sf-pe:page:';
export const EDITOR_DB_NAME = 'siteforge-page-editor';
export const EDITOR_DB_VERSION = 2;
export const EDITOR_DB_STORES = ['drafts', 'sessions', 'pagesIndex'];
export const DEFAULT_DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_DRAFTS_PER_SITE = 30;

export class DraftError extends Error {
  constructor(message, code = 'DRAFT_ERROR', details = undefined) {
    super(message);
    this.name = 'DraftError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/* ------------------------------------------------------------------ */
/* 键与体积                                                            */
/* ------------------------------------------------------------------ */

export function draftStorageKey(siteId, pageId) {
  return `${DRAFT_KEY_PREFIX}${encodeURIComponent(String(siteId))}:${encodeURIComponent(String(pageId))}`;
}

export function sessionStorageKey(siteId) {
  return `${SESSION_KEY_PREFIX}${encodeURIComponent(String(siteId))}`;
}

export function parseDraftKey(key) {
  const text = String(key ?? '');
  if (!text.startsWith(DRAFT_KEY_PREFIX)) return null;
  const rest = text.slice(DRAFT_KEY_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  try {
    return {
      siteId: decodeURIComponent(rest.slice(0, sep)),
      pageId: decodeURIComponent(rest.slice(sep + 1)),
    };
  } catch {
    return null;
  }
}

export function utf8ByteLength(value) {
  const text = String(value ?? '');
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1; }
    else bytes += 3;
  }
  return bytes;
}

export function estimateDraftBytes(record) {
  return utf8ByteLength(JSON.stringify(record ?? null));
}

export function fileFingerprint(content) {
  const text = String(content ?? '');
  return { sha256: sha256Hex(text), size: utf8ByteLength(text) };
}

/* ------------------------------------------------------------------ */
/* 存储适配器                                                          */
/* ------------------------------------------------------------------ */

/** 内存适配器（单测 / 无 IndexedDB 回退）；返回深拷贝，避免外部修改污染存储 */
export function createMemoryAdapter(initial = {}) {
  const map = new Map();
  for (const [key, value] of Object.entries(initial || {})) map.set(key, clone(value));
  return {
    async get(key) { return map.has(key) ? clone(map.get(key)) : null; },
    async set(key, value) { map.set(key, clone(value)); },
    async delete(key) { map.delete(key); },
    async keys(prefix = '') { return [...map.keys()].filter((key) => key.startsWith(prefix)); },
    async clear() { map.clear(); },
  };
}

/** IndexedDB 适配器：首次调用才打开数据库；导入本模块不访问 indexedDB / DOM */
export function createIndexedDbAdapter(options = {}) {
  const dbName = options.dbName || EDITOR_DB_NAME;
  const storeName = options.storeName || 'drafts';
  // 统一数据库版本升级：v2 在同一 siteforge-page-editor 数据库中新增 sessions / pagesIndex，
  // onupgradeneeded 只补齐缺失 object store，不删除/重建既有 drafts（升级不丢旧草稿）。
  const version = Number.isFinite(Number(options.version)) ? Number(options.version) : EDITOR_DB_VERSION;
  const plannedStores = Array.isArray(options.stores) && options.stores.length
    ? options.stores.map(String)
    : EDITOR_DB_STORES;
  const upgradeStores = [...new Set([storeName, ...plannedStores].filter(Boolean))];
  const factory = options.indexedDB !== undefined
    ? options.indexedDB
    : (options.factory !== undefined
      ? options.factory
      : (typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined));
  let dbPromise = null;

  function openDb() {
    if (!factory) return Promise.reject(new DraftError('当前环境不支持 IndexedDB', 'INDEXEDDB_UNAVAILABLE'));
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let request;
        try {
          request = factory.open(dbName, version);
        } catch (e) {
          reject(new DraftError(`无法打开 IndexedDB：${e?.message || e}`, 'INDEXEDDB_UNAVAILABLE'));
          return;
        }
        request.onupgradeneeded = () => {
          try {
            const db = request.result;
            if (!db || !db.objectStoreNames || typeof db.objectStoreNames.contains !== 'function') return;
            for (const name of upgradeStores) {
              if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
            }
          } catch { /* 升级失败由 onerror 处理 */ }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new DraftError(`无法打开 IndexedDB：${request.error?.message || '未知错误'}`, 'INDEXEDDB_UNAVAILABLE'));
        request.onblocked = () => reject(new DraftError('IndexedDB 被其它标签页阻塞', 'INDEXEDDB_BLOCKED'));
      });
    }
    return dbPromise;
  }

  function wrapError(error) {
    if (error instanceof DraftError) return error;
    return new DraftError(`IndexedDB 操作失败：${error?.message || error || '未知错误'}`, 'INDEXEDDB_ERROR');
  }

  async function get(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(storeName, 'readonly'); } catch (e) { reject(wrapError(e)); return; }
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result === undefined ? null : request.result);
      request.onerror = () => reject(wrapError(request.error));
      tx.onerror = () => reject(wrapError(tx.error));
    });
  }

  async function set(key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(storeName, 'readwrite'); } catch (e) { reject(wrapError(e)); return; }
      try { tx.objectStore(storeName).put(value, key); } catch (e) { reject(wrapError(e)); return; }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(wrapError(tx.error));
      tx.onabort = () => reject(wrapError(tx.error || new DraftError('IndexedDB 事务被中止', 'INDEXEDDB_ABORTED')));
    });
  }

  async function del(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(storeName, 'readwrite'); } catch (e) { reject(wrapError(e)); return; }
      try { tx.objectStore(storeName).delete(key); } catch (e) { reject(wrapError(e)); return; }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(wrapError(tx.error));
      tx.onabort = () => reject(wrapError(tx.error || new DraftError('IndexedDB 事务被中止', 'INDEXEDDB_ABORTED')));
    });
  }

  async function keys(prefix = '') {
    const db = await openDb();
    const all = await new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(storeName, 'readonly'); } catch (e) { reject(wrapError(e)); return; }
      const store = tx.objectStore(storeName);
      if (typeof store.getAllKeys === 'function') {
        const request = store.getAllKeys();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(wrapError(request.error));
        return;
      }
      const collected = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(collected); return; }
        collected.push(cursor.key);
        cursor.continue();
      };
      request.onerror = () => reject(wrapError(request.error));
    });
    return all.map(String).filter((key) => key.startsWith(prefix));
  }

  async function clear() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(storeName, 'readwrite'); } catch (e) { reject(wrapError(e)); return; }
      try { tx.objectStore(storeName).clear(); } catch (e) { reject(wrapError(e)); return; }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(wrapError(tx.error));
    });
  }

  return { get, set, delete: del, keys, clear };
}

/* ------------------------------------------------------------------ */
/* 基线与共享文件纯函数                                                */
/* ------------------------------------------------------------------ */

export function normalizeBaseline(baseline) {
  if (!baseline || typeof baseline !== 'object') return null;
  const out = {};
  if (baseline.sha256) out.sha256 = String(baseline.sha256);
  if (Number.isFinite(baseline.size)) out.size = baseline.size;
  if (Number.isFinite(baseline.mtimeMs)) out.mtimeMs = baseline.mtimeMs;
  return out.sha256 ? out : null;
}

function normalizeFiles(files, pageBaseline, at) {
  const out = {};
  const pageFiles = pageBaseline && typeof pageBaseline === 'object'
    && pageBaseline.files && typeof pageBaseline.files === 'object' ? pageBaseline.files : null;
  const put = (rel, entry) => {
    const key = String(rel || '');
    if (!key) return;
    const source = typeof entry === 'string' ? { content: entry } : (entry || {});
    const content = String(source.content ?? '');
    const baseline = normalizeBaseline(source.baseline) || normalizeBaseline(pageFiles ? pageFiles[key] : null);
    out[key] = {
      content,
      sha256: source.sha256 ? String(source.sha256) : sha256Hex(content),
      baseline,
      updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : at,
    };
  };
  if (Array.isArray(files)) {
    for (const item of files) if (item && item.rel) put(item.rel, item);
  } else if (files && typeof files === 'object') {
    for (const [rel, entry] of Object.entries(files)) put(rel, entry);
  }
  return out;
}

/**
 * 基线比较：baseline = { sha256, size?, mtimeMs? }；current 可为字符串内容、
 * { sha256? , content? } 或 null / { exists:false }（文件已删除）。
 * 返回 'unchanged' | 'changed' | 'deleted' | 'unknown'。
 */
export function compareBaseline(baseline, current) {
  const base = normalizeBaseline(baseline);
  if (!base) return 'unknown';
  if (current === null || current === undefined || current === false) return 'deleted';
  if (typeof current === 'object' && current.exists === false) return 'deleted';
  let sha = null;
  if (typeof current === 'string') sha = sha256Hex(current);
  else if (typeof current === 'object') {
    if (current.sha256) sha = String(current.sha256);
    else if (typeof current.content === 'string') sha = sha256Hex(current.content);
  }
  if (!sha) return 'unknown';
  return sha === base.sha256 ? 'unchanged' : 'changed';
}

/** 对草稿记录中每个文件与当前磁盘内容（{ rel: content|null }）比较基线；未提供的 rel 记为 unknown */
export function compareDraftToDisk(record, currentFiles = {}) {
  const out = {};
  for (const [rel, file] of Object.entries(record?.files || {})) {
    if (!Object.prototype.hasOwnProperty.call(currentFiles, rel)) {
      out[rel] = 'unknown';
      continue;
    }
    out[rel] = compareBaseline(file.baseline, currentFiles[rel]);
  }
  return out;
}

/**
 * 合并多个页面的草稿（共享文件场景）：
 *  - 同一 rel 被多个页面修改且内容哈希不同 → 记入 conflicts（按 pageIds 列出）；
 *  - 选择规则：若提供 preferPageId 且该页面有该文件草稿则优先；否则 updatedAt 更新者优先，再比 rev。
 * 返回 { files: { [rel]: { rel, content, sha256, pageId, rev, updatedAt } }, conflicts: [{ rel, pageIds, shas }] }。
 */
export function mergeSharedDraftFiles(records = [], options = {}) {
  const preferPageId = options.preferPageId || null;
  const byRel = new Map();
  const relOrder = [];
  for (const record of records || []) {
    if (!record || !record.files || typeof record.files !== 'object') continue;
    for (const [rel, file] of Object.entries(record.files)) {
      if (!file) continue;
      if (!byRel.has(rel)) {
        byRel.set(rel, new Map());
        relOrder.push(rel);
      }
      const content = String(file.content ?? '');
      const candidate = {
        rel,
        content,
        sha256: file.sha256 || sha256Hex(content),
        pageId: record.pageId || '',
        rev: Number.isFinite(record.rev) ? record.rev : 0,
        updatedAt: Number.isFinite(file.updatedAt) ? file.updatedAt : (Number.isFinite(record.updatedAt) ? record.updatedAt : 0),
      };
      const map = byRel.get(rel);
      const pageKey = record.pageId || `#anon-${map.size}`;
      const prev = map.get(pageKey);
      if (!prev || candidate.updatedAt >= prev.updatedAt) map.set(pageKey, candidate);
    }
  }
  const files = {};
  const conflicts = [];
  for (const rel of relOrder) {
    const candidates = [...byRel.get(rel).values()];
    const shas = [...new Set(candidates.map((candidate) => candidate.sha256))];
    if (shas.length > 1) {
      conflicts.push({
        rel,
        pageIds: candidates.map((candidate) => candidate.pageId).filter(Boolean).sort(),
        shas,
      });
    }
    let chosen = null;
    if (preferPageId) chosen = candidates.find((candidate) => candidate.pageId === preferPageId) || null;
    if (!chosen) {
      chosen = candidates[0];
      for (const candidate of candidates.slice(1)) {
        if (candidate.updatedAt > chosen.updatedAt
          || (candidate.updatedAt === chosen.updatedAt && candidate.rev > chosen.rev)) {
          chosen = candidate;
        }
      }
    }
    files[rel] = clone(chosen);
  }
  return { files, conflicts };
}

/* ------------------------------------------------------------------ */
/* 草稿存储                                                            */
/* ------------------------------------------------------------------ */

export function createDraftStore(options = {}) {
  const adapter = options.adapter || createMemoryAdapter();
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const quotaBytes = Number.isFinite(options.quotaBytes) ? options.quotaBytes : DEFAULT_QUOTA_BYTES;
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_DRAFT_TTL_MS;
  const sessionTtlMs = Number.isFinite(options.sessionTtlMs) ? options.sessionTtlMs : DEFAULT_SESSION_TTL_MS;
  const maxPerSite = Number.isFinite(options.maxPerSite) ? options.maxPerSite : DEFAULT_MAX_DRAFTS_PER_SITE;

  function requireIds(siteId, pageId) {
    const sid = String(siteId ?? '');
    if (!sid) throw new DraftError('缺少 siteId', 'DRAFT_KEY_REQUIRED');
    if (pageId !== undefined) {
      const pid = String(pageId ?? '');
      if (!pid) throw new DraftError('缺少 pageId', 'DRAFT_KEY_REQUIRED');
      return { sid, pid };
    }
    return { sid, pid: '' };
  }

  async function totalDraftBytes() {
    const keys = await adapter.keys(DRAFT_KEY_PREFIX);
    let total = 0;
    for (const key of keys) {
      const record = await adapter.get(key);
      if (record) total += estimateDraftBytes(record);
    }
    return total;
  }

  async function pruneInternal(at, opts = {}) {
    const ttl = opts.ttlMs !== undefined ? opts.ttlMs : ttlMs;
    const max = opts.maxPerSite !== undefined ? opts.maxPerSite : maxPerSite;
    const removed = [];
    const draftKeys = await adapter.keys(DRAFT_KEY_PREFIX);
    const bySite = new Map();
    for (const key of draftKeys) {
      const parsed = parseDraftKey(key);
      if (!parsed) continue;
      const record = await adapter.get(key);
      if (!record) { await adapter.delete(key); continue; }
      if (ttl > 0 && at - (record.updatedAt || 0) > ttl) {
        await adapter.delete(key);
        removed.push({ kind: 'draft', siteId: parsed.siteId, pageId: parsed.pageId, reason: 'expired' });
        continue;
      }
      if (!bySite.has(parsed.siteId)) bySite.set(parsed.siteId, []);
      bySite.get(parsed.siteId).push({ key, parsed, record });
    }
    for (const [siteId, list] of bySite) {
      if (list.length <= max) continue;
      list.sort((a, b) => (b.record.updatedAt || 0) - (a.record.updatedAt || 0));
      for (const item of list.slice(max)) {
        await adapter.delete(item.key);
        removed.push({ kind: 'draft', siteId, pageId: item.parsed.pageId, reason: 'limit' });
      }
    }
    const sessionKeys = await adapter.keys(SESSION_KEY_PREFIX);
    for (const key of sessionKeys) {
      const record = await adapter.get(key);
      if (!record) { await adapter.delete(key); continue; }
      if (sessionTtlMs > 0 && at - (record.updatedAt || 0) > sessionTtlMs) {
        await adapter.delete(key);
        removed.push({ kind: 'session', key, reason: 'expired' });
      }
    }
    return { removed };
  }

  async function save(input = {}) {
    const { sid: siteId, pid: pageId } = requireIds(input.siteId, input.pageId ?? '');
    const key = draftStorageKey(siteId, pageId);
    const existing = await adapter.get(key);
    if (input.expectedRev !== undefined && input.expectedRev !== null) {
      const currentRev = existing ? existing.rev : 0;
      if (currentRev !== input.expectedRev) {
        throw new DraftError('草稿版本已变化，请重新读取后再保存', 'DRAFT_REV_CONFLICT', {
          currentRev, expectedRev: input.expectedRev,
        });
      }
    }
    const at = now();
    const pageBaseline = input.baseline && typeof input.baseline === 'object' && !Array.isArray(input.baseline)
      ? clone(input.baseline) : null;
    const record = {
      schema: DRAFT_SCHEMA_VERSION,
      siteId,
      pageId,
      rev: existing ? existing.rev + 1 : 1,
      updatedAt: at,
      baseline: pageBaseline,
      files: normalizeFiles(input.files, pageBaseline, at),
      ...(input.cursor !== undefined ? { cursor: clone(input.cursor) } : {}),
      ...(input.meta !== undefined ? { meta: clone(input.meta) } : {}),
    };
    const newBytes = estimateDraftBytes(record);
    let total = await totalDraftBytes();
    let projected = total - (existing ? estimateDraftBytes(existing) : 0) + newBytes;
    if (projected > quotaBytes) {
      await pruneInternal(at);
      total = await totalDraftBytes();
      const existingAfter = await adapter.get(key);
      projected = total - (existingAfter ? estimateDraftBytes(existingAfter) : 0) + newBytes;
      if (projected > quotaBytes) {
        throw new DraftError('草稿超出本地存储配额', 'DRAFT_QUOTA_EXCEEDED', { projectedBytes: projected, quotaBytes });
      }
    }
    await adapter.set(key, record);
    return clone(record);
  }

  async function load(input = {}) {
    const { sid: siteId, pid: pageId } = requireIds(input.siteId, input.pageId ?? '');
    const record = await adapter.get(draftStorageKey(siteId, pageId));
    if (!record) return null;
    if (!input.includeExpired && ttlMs > 0 && now() - (record.updatedAt || 0) > ttlMs) return null;
    return clone(record);
  }

  async function remove(input = {}) {
    const { sid: siteId, pid: pageId } = requireIds(input.siteId, input.pageId ?? '');
    const key = draftStorageKey(siteId, pageId);
    const existed = await adapter.get(key);
    await adapter.delete(key);
    return Boolean(existed);
  }

  async function list(siteId, opts = {}) {
    const { sid } = requireIds(siteId);
    const keys = await adapter.keys(DRAFT_KEY_PREFIX);
    const out = [];
    const at = now();
    for (const key of keys) {
      const parsed = parseDraftKey(key);
      if (!parsed || parsed.siteId !== sid) continue;
      const record = await adapter.get(key);
      if (!record) continue;
      if (!opts.includeExpired && ttlMs > 0 && at - (record.updatedAt || 0) > ttlMs) continue;
      out.push(record);
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (b.rev || 0) - (a.rev || 0));
    return clone(out);
  }

  async function clearSite(siteId) {
    const { sid } = requireIds(siteId);
    const keys = await adapter.keys(DRAFT_KEY_PREFIX);
    let removed = 0;
    for (const key of keys) {
      const parsed = parseDraftKey(key);
      if (parsed && parsed.siteId === sid) { await adapter.delete(key); removed += 1; }
    }
    const sessionKey = sessionStorageKey(sid);
    if (await adapter.get(sessionKey)) { await adapter.delete(sessionKey); removed += 1; }
    return removed;
  }

  async function clearAll() {
    const keys = [
      ...(await adapter.keys(DRAFT_KEY_PREFIX)),
      ...(await adapter.keys(SESSION_KEY_PREFIX)),
    ];
    for (const key of keys) await adapter.delete(key);
    return keys.length;
  }

  async function prune(opts = {}) {
    return pruneInternal(opts.now !== undefined ? opts.now : now(), opts);
  }

  /** 合并该站点所有页面草稿（共享文件）；可传 rels 过滤仅需要的文件 */
  async function collectOverlay(input = {}) {
    const records = await list(input.siteId, { includeExpired: Boolean(input.includeExpired) });
    const merged = mergeSharedDraftFiles(records, { preferPageId: input.pageId || null });
    const rels = Array.isArray(input.rels) ? new Set(input.rels) : null;
    if (!rels) return { ...merged, pages: records.map((record) => record.pageId) };
    const files = {};
    for (const [rel, file] of Object.entries(merged.files)) if (rels.has(rel)) files[rel] = file;
    return {
      files,
      conflicts: merged.conflicts.filter((conflict) => rels.has(conflict.rel)),
      pages: records.map((record) => record.pageId),
    };
  }

  async function saveSession(siteId, data = {}) {
    const { sid } = requireIds(siteId);
    const record = {
      schema: DRAFT_SCHEMA_VERSION,
      siteId: sid,
      updatedAt: now(),
      data: clone(data && typeof data === 'object' ? data : {}),
    };
    await adapter.set(sessionStorageKey(sid), record);
    return clone(record);
  }

  async function loadSession(siteId) {
    const { sid } = requireIds(siteId);
    const record = await adapter.get(sessionStorageKey(sid));
    if (!record) return null;
    if (sessionTtlMs > 0 && now() - (record.updatedAt || 0) > sessionTtlMs) return null;
    return clone(record);
  }

  async function removeSession(siteId) {
    const { sid } = requireIds(siteId);
    const key = sessionStorageKey(sid);
    const existed = await adapter.get(key);
    await adapter.delete(key);
    return Boolean(existed);
  }

  return {
    adapter,
    quotaBytes,
    ttlMs,
    sessionTtlMs,
    maxPerSite,
    save,
    load,
    remove,
    list,
    clearSite,
    clearAll,
    prune,
    collectOverlay,
    saveSession,
    loadSession,
    removeSession,
  };
}

export default {
  DRAFT_SCHEMA_VERSION,
  DRAFT_KEY_PREFIX,
  SESSION_KEY_PREFIX,
  PAGE_INDEX_KEY_PREFIX,
  EDITOR_DB_NAME,
  EDITOR_DB_VERSION,
  EDITOR_DB_STORES,
  DEFAULT_DRAFT_TTL_MS,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_QUOTA_BYTES,
  DEFAULT_MAX_DRAFTS_PER_SITE,
  DraftError,
  draftStorageKey,
  sessionStorageKey,
  parseDraftKey,
  utf8ByteLength,
  estimateDraftBytes,
  fileFingerprint,
  createMemoryAdapter,
  createIndexedDbAdapter,
  normalizeBaseline,
  compareBaseline,
  compareDraftToDisk,
  mergeSharedDraftFiles,
  createDraftStore,
};
