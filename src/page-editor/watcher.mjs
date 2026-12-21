/**
 * 站点文件监听：首个子订阅者才启动 fs.watch(siteRoot, {recursive:true})；
 * 平台/同步盘不支持时自动降级为轮询（1.8s 比较 mtimeMs/size，变化再哈希）；
 * 事件去抖 150ms；自身写入回声抑制（匹配 rel+sha256 → 转 self-saved 而非 file-changed）；
 * 订阅计数归零后 60s 停止 watcher（服务端不常驻空 watcher）。
 *
 * 事件只包含元信息 {type:'file-changed'|'tree-changed'|'self-saved', rel, mtimeMs, size}，不带内容。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../util.mjs';
import { BLOCKED_DIR_PARTS } from './policy.mjs';

const HASH_TTL_MS = 30 * 1000;

function normalizeWatchFilename(filename) {
  if (filename == null) return null;
  const raw = Buffer.isBuffer(filename) ? filename.toString('utf8') : String(filename);
  return raw.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isIgnoredPath(rel, policy) {
  if (!rel) return false;
  const blockedPrefixes = policy?.blockedOutPrefixes || ['dist', 'build', '_site', 'out', 'public', '.vitepress'];
  const lower = rel.toLowerCase();
  for (const prefix of blockedPrefixes) {
    const lp = String(prefix).toLowerCase();
    if (lower === lp || lower.startsWith(`${lp}/`)) return true;
  }
  for (const seg of lower.split('/')) {
    if (!seg) continue;
    if (seg.startsWith('.')) return true;
    if (BLOCKED_DIR_PARTS.has(seg)) return true;
  }
  return false;
}

/** 同步扫描当前站点可管理的文件（按 policy.classify 白名单 + 忽略禁止目录/隐藏文件/符号链接） */
export function scanManagedFiles(root, policy, options = {}) {
  const maxFiles = options.maxFiles || 800;
  const out = [];
  const blockedPrefixes = policy?.blockedOutPrefixes || ['dist', 'build', '_site', 'out', 'public', '.vitepress'];
  const walk = (absDir, relPrefix, depth) => {
    if (out.length >= maxFiles || depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const lowerName = entry.name.toLowerCase();
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (BLOCKED_DIR_PARTS.has(lowerName)) continue;
        const lowerRel = rel.toLowerCase();
        if (blockedPrefixes.some((p) => lowerRel === String(p).toLowerCase() || lowerRel.startsWith(`${String(p).toLowerCase()}/`))) continue;
        walk(path.join(absDir, entry.name), rel, depth + 1);
      } else if (entry.isFile()) {
        let check;
        try { check = policy.classify(rel); } catch { continue; }
        if (!check || !check.allowed) continue;
        let stat;
        try { stat = fs.statSync(path.join(absDir, entry.name)); } catch { continue; }
        out.push({ rel, abs: path.join(absDir, entry.name), mtimeMs: stat.mtimeMs, size: stat.size });
      }
    }
  };
  if (root) walk(root, '', 0);
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

/**
 * 创建 watcher hub。
 * options: { debounceMs=150, pollIntervalMs=1800, stopDelayMs=60000, hashTtlMs=30000,
 *            now=Date.now, watchFactory, forcePolling=false }
 */
export function createWatcherHub(options = {}) {
  const debounceMs = Number.isFinite(Number(options.debounceMs)) ? Math.max(0, Number(options.debounceMs)) : 150;
  const pollIntervalMs = Number.isFinite(Number(options.pollIntervalMs)) ? Math.max(5, Number(options.pollIntervalMs)) : 1800;
  const stopDelayMs = Number.isFinite(Number(options.stopDelayMs)) ? Math.max(0, Number(options.stopDelayMs)) : 60000;
  const hashTtlMs = Number.isFinite(Number(options.hashTtlMs)) ? Math.max(0, Number(options.hashTtlMs)) : HASH_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const watchFactory = typeof options.watchFactory === 'function'
    ? options.watchFactory
    : (root, watchOptions, listener) => fs.watch(root, watchOptions, listener);
  /** siteId -> entry */
  const entries = new Map();
  /** siteId -> Map(rel -> {sha256, at}) */
  const selfWrites = new Map();
  const stopTimers = new Set();

  const getSelfMap = (siteId) => {
    if (!selfWrites.has(siteId)) selfWrites.set(siteId, new Map());
    return selfWrites.get(siteId);
  };

  const takeSelfWrite = (siteId, rel, hash) => {
    const map = selfWrites.get(siteId);
    if (!map) return false;
    const record = map.get(rel);
    if (!record) return false;
    map.delete(rel);
    if (now() - record.at > hashTtlMs) return false;
    if (!hash || record.sha256 !== hash) return false;
    return true;
  };

  const clearSelfWrite = (siteId, rel) => {
    const map = selfWrites.get(siteId);
    if (map) map.delete(rel);
  };

  const cleanExpiredSelfWrites = (siteId) => {
    const map = selfWrites.get(siteId);
    if (!map) return;
    const ts = now();
    for (const [rel, record] of map) {
      if (ts - record.at > hashTtlMs) map.delete(rel);
    }
  };

  const emit = (entry, event) => {
    for (const sub of [...entry.subscribers]) {
      try { sub.onEvent(event); } catch { /* 订阅者异常不影响其它订阅者 */ }
    }
  };

  const reconcile = (entry) => {
    if (!entry.active) return;
    let files;
    try { files = scanManagedFiles(entry.root, entry.policy); } catch { return; }
    const current = new Map(files.map((file) => [file.rel, file]));
    const prev = entry.snapshot;
    const events = [];
    const hashOf = (abs) => {
      try { return sha256(fs.readFileSync(abs)); } catch { return null; }
    };
    for (const [rel, file] of current) {
      const old = prev.get(rel);
      if (!old) {
        const hash = hashOf(file.abs);
        if (takeSelfWrite(entry.siteId, rel, hash)) {
          events.push({ type: 'self-saved', rel, mtimeMs: file.mtimeMs, size: file.size });
        } else {
          clearSelfWrite(entry.siteId, rel);
          events.push({ type: 'tree-changed', rel, mtimeMs: file.mtimeMs, size: file.size });
        }
        prev.set(rel, { rel, mtimeMs: file.mtimeMs, size: file.size, sha256: hash });
        continue;
      }
      if (old.mtimeMs !== file.mtimeMs || old.size !== file.size) {
        const hash = hashOf(file.abs);
        if (hash != null && old.sha256 != null && hash === old.sha256) {
          old.mtimeMs = file.mtimeMs;
          old.size = file.size;
          continue;
        }
        if (takeSelfWrite(entry.siteId, rel, hash)) {
          events.push({ type: 'self-saved', rel, mtimeMs: file.mtimeMs, size: file.size });
        } else {
          clearSelfWrite(entry.siteId, rel);
          events.push({ type: 'file-changed', rel, mtimeMs: file.mtimeMs, size: file.size });
        }
        prev.set(rel, { rel, mtimeMs: file.mtimeMs, size: file.size, sha256: hash });
      }
    }
    for (const [rel] of [...prev]) {
      if (current.has(rel)) continue;
      prev.delete(rel);
      clearSelfWrite(entry.siteId, rel);
      events.push({ type: 'tree-changed', rel, mtimeMs: 0, size: 0 });
    }
    cleanExpiredSelfWrites(entry.siteId);
    for (const event of events) emit(entry, event);
  };

  const scheduleReconcile = (entry) => {
    if (!entry.active || entry.reconcileTimer) return;
    entry.reconcileTimer = setTimeout(() => {
      entry.reconcileTimer = null;
      reconcile(entry);
    }, debounceMs);
    entry.reconcileTimer.unref?.();
  };

  const startPolling = (entry) => {
    if (!entry.active) return;
    entry.mode = 'poll';
    try { entry.watcher?.close(); } catch { /* ignore */ }
    entry.watcher = null;
    if (!entry.pollTimer) {
      entry.pollTimer = setInterval(() => scheduleReconcile(entry), pollIntervalMs);
      entry.pollTimer.unref?.();
    }
  };

  const startWatching = (entry) => {
    if (options.forcePolling) { startPolling(entry); return; }
    try {
      const watcher = watchFactory(entry.root, { recursive: true, persistent: false }, (_eventType, filename) => {
        const rel = normalizeWatchFilename(filename);
        if (rel && isIgnoredPath(rel, entry.policy)) return;
        scheduleReconcile(entry);
      });
      if (!watcher || typeof watcher.on !== 'function') {
        try { watcher?.close?.(); } catch { /* ignore */ }
        startPolling(entry);
        return;
      }
      entry.watcher = watcher;
      entry.mode = 'watch';
      watcher.on('error', () => {
        if (entry.active && entry.watcher === watcher) startPolling(entry);
      });
    } catch {
      startPolling(entry);
    }
  };

  const stopEntry = (entry) => {
    if (!entry.active) return;
    entry.active = false;
    try { entry.watcher?.close(); } catch { /* ignore */ }
    entry.watcher = null;
    if (entry.pollTimer) { clearInterval(entry.pollTimer); entry.pollTimer = null; }
    if (entry.reconcileTimer) { clearTimeout(entry.reconcileTimer); entry.reconcileTimer = null; }
    if (entry.stopTimer) { clearTimeout(entry.stopTimer); entry.stopTimer = null; stopTimers.delete(entry.stopTimer); }
    entries.delete(entry.siteId);
  };

  const subscribe = (siteId, input = {}) => {
    const root = path.resolve(String(input.siteRoot || ''));
    const policy = input.policy || null;
    const onEvent = typeof input.onEvent === 'function' ? input.onEvent : () => {};
    let entry = entries.get(siteId) || null;
    if (entry && entry.root !== root) {
      stopEntry(entry);
      entry = null;
    }
    if (!entry) {
      entry = {
        siteId,
        root,
        policy,
        active: true,
        mode: 'stopped',
        watcher: null,
        pollTimer: null,
        reconcileTimer: null,
        stopTimer: null,
        subscribers: new Set(),
        snapshot: new Map(),
      };
      try {
        for (const file of scanManagedFiles(root, policy)) {
          entry.snapshot.set(file.rel, { rel: file.rel, mtimeMs: file.mtimeMs, size: file.size, sha256: null });
        }
      } catch { /* ignore */ }
      entries.set(siteId, entry);
      startWatching(entry);
    } else {
      entry.policy = policy || entry.policy;
      if (entry.stopTimer) {
        clearTimeout(entry.stopTimer);
        stopTimers.delete(entry.stopTimer);
        entry.stopTimer = null;
      }
    }
    const subscriber = { onEvent };
    entry.subscribers.add(subscriber);
    return () => {
      const current = entries.get(siteId);
      if (!current) return;
      current.subscribers.delete(subscriber);
      if (current.subscribers.size === 0 && current.active) {
        current.stopTimer = setTimeout(() => {
          stopTimers.delete(current.stopTimer);
          current.stopTimer = null;
          if (current.subscribers.size === 0) stopEntry(current);
        }, stopDelayMs);
        current.stopTimer.unref?.();
        stopTimers.add(current.stopTimer);
      }
    };
  };

  /** 发布非文件事件（lock/task/preview 等）给当前订阅者 */
  const publish = (siteId, event) => {
    const entry = entries.get(siteId);
    if (!entry) return;
    emit(entry, event);
  };

  /** 记录自身写入（保存/回滚/模板应用成功后调用），用于抑制 watcher 回声 */
  const notifySelfWrite = (siteId, relOrObj, hashMaybe) => {
    let rel;
    let hash;
    if (relOrObj && typeof relOrObj === 'object') {
      rel = relOrObj.rel;
      hash = relOrObj.sha256;
    } else {
      rel = relOrObj;
      hash = hashMaybe;
    }
    if (!siteId || !rel || !hash) return;
    const normalized = String(rel).replaceAll('\\', '/');
    const map = getSelfMap(siteId);
    map.set(normalized, { sha256: String(hash), at: now() });
    if (map.size > 200) cleanExpiredSelfWrites(siteId);
  };

  const subscriberCount = (siteId) => entries.get(siteId)?.subscribers.size || 0;

  const getState = (siteId) => {
    const entry = entries.get(siteId);
    if (!entry) return { active: false, mode: 'stopped', subscribers: 0, root: '' };
    return {
      active: entry.active,
      mode: entry.mode,
      subscribers: entry.subscribers.size,
      root: entry.root,
      pendingReconcile: Boolean(entry.reconcileTimer),
      stopping: Boolean(entry.stopTimer),
    };
  };

  const stopAll = () => {
    for (const timer of stopTimers) clearTimeout(timer);
    stopTimers.clear();
    for (const entry of [...entries.values()]) stopEntry(entry);
    selfWrites.clear();
  };

  return {
    debounceMs,
    pollIntervalMs,
    stopDelayMs,
    subscribe,
    publish,
    notifySelfWrite,
    subscriberCount,
    getState,
    stopAll,
    _entries: entries,
    _selfWrites: selfWrites,
  };
}

let defaultHub = null;

/** 默认 watcher hub：惰性创建；模块导入时不创建 watcher/定时器 */
export function getDefaultWatcherHub() {
  if (!defaultHub) defaultHub = createWatcherHub();
  return defaultHub;
}

export function resetDefaultWatcherHubForTests() {
  if (defaultHub) defaultHub.stopAll();
  defaultHub = null;
}
