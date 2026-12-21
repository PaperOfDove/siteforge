/**
 * 编辑锁（同站点单可写会话）与站点租约衔接。
 * 锁本体在进程内存（与 jobs.runningBySite 同生命周期；服务重启清空）。
 *
 *  - TTL 30 s；客户端每 10 s 心跳（页面隐藏时保持 10 s）
 *  - acquire：无持有者/已过期 → 授予；同 clientId+tabId 恢复 → 静默续期/重取（新 lockId）
 *  - heartbeat：过期且无持有者 → reason='expired'；被其他会话持有/接管 → reason='taken_over'
 *  - takeover：强制替换锁（新 lockId），原会话下次心跳/写入得知被接管
 *  - checkWriteLock：保存/模板应用/回滚/预览构建必须携带当前有效 lockId，否则 409 LOCK_LOST
 */
import { randomId, HttpError } from '../util.mjs';
import {
  acquireSiteLease as acquireLeaseDefault,
  releaseSiteLease as releaseLeaseDefault,
} from '../jobs.mjs';

export const LOCK_TTL_MS = 30 * 1000;
export const LOCK_HEARTBEAT_MS = 10 * 1000;

function requireClientId(clientId) {
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  if (!id || id.length > 100) throw new HttpError(400, '缺少或非法的 clientId', 'INVALID_LOCK_REQUEST');
  return id;
}

function normalizeTabId(tabId) {
  if (tabId == null) return '';
  const value = String(tabId);
  if (value.length > 100) throw new HttpError(400, 'tabId 过长', 'INVALID_LOCK_REQUEST');
  return value;
}

function normalizeHolderLabel(label) {
  if (label == null) return '';
  return String(label).slice(0, 80);
}

export function createLockManager(options = {}) {
  const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : LOCK_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  /** siteId -> lock record */
  const locks = new Map();
  const listeners = new Set();

  const holderView = (lock) => (lock ? {
    clientId: lock.clientId,
    tabId: lock.tabId || '',
    holderLabel: lock.holderLabel || '',
  } : null);

  const lockView = (lock) => (lock ? {
    lockId: lock.lockId,
    siteId: lock.siteId,
    clientId: lock.clientId,
    tabId: lock.tabId || '',
    holderLabel: lock.holderLabel || '',
    acquiredAt: new Date(lock.acquiredAtMs).toISOString(),
    heartbeatAt: new Date(lock.heartbeatAtMs).toISOString(),
    expiresAt: new Date(lock.expiresAtMs).toISOString(),
  } : null);

  const summary = (siteId, ts, query = {}) => {
    const lock = locks.get(siteId) || null;
    const mine = Boolean(lock && (
      (query.lockId && lock.lockId === query.lockId)
      || (query.clientId && lock.clientId === query.clientId
        && (query.tabId === undefined || (lock.tabId || '') === normalizeTabId(query.tabId)))
    ));
    return {
      active: Boolean(lock),
      held: Boolean(lock),
      mine,
      role: mine ? 'write' : 'read',
      holder: holderView(lock),
      acquiredAt: lock ? new Date(lock.acquiredAtMs).toISOString() : null,
      heartbeatAt: lock ? new Date(lock.heartbeatAtMs).toISOString() : null,
      expiresAt: lock ? new Date(lock.expiresAtMs).toISOString() : null,
      ttlMs,
    };
  };

  const emit = (siteId) => {
    if (!listeners.size) return;
    const ts = now();
    const state = summary(siteId, ts);
    for (const listener of [...listeners]) {
      try { listener(siteId, state); } catch { /* 监听失败不影响锁 */ }
    }
  };

  const prune = (siteId, ts) => {
    const current = locks.get(siteId);
    if (current && current.expiresAtMs <= ts) {
      locks.delete(siteId);
      return true;
    }
    return false;
  };

  const grant = (siteId, { clientId, tabId, holderLabel }) => {
    const ts = now();
    const lock = {
      lockId: randomId('lock_'),
      siteId,
      clientId,
      tabId: tabId || '',
      holderLabel: holderLabel || '',
      acquiredAtMs: ts,
      heartbeatAtMs: ts,
      expiresAtMs: ts + ttlMs,
    };
    locks.set(siteId, lock);
    emit(siteId);
    return lock;
  };

  const acquire = (siteId, input = {}) => {
    if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
    const clientId = requireClientId(input.clientId);
    const tabId = normalizeTabId(input.tabId);
    const holderLabel = normalizeHolderLabel(input.holderLabel);
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    const active = locks.get(siteId) || null;
    if (!active) {
      const lock = grant(siteId, { clientId, tabId, holderLabel });
      return {
        granted: true, role: 'write', lockId: lock.lockId,
        holder: holderView(lock), expiresAt: new Date(lock.expiresAtMs).toISOString(),
        ttlMs, heartbeatIntervalMs: LOCK_HEARTBEAT_MS,
      };
    }
    if (active.clientId === clientId && (active.tabId || '') === tabId) {
      // 同一会话：静默续期/恢复（隐藏标签页恢复或重复 acquire），保持当前 lockId
      active.heartbeatAtMs = ts;
      active.expiresAtMs = ts + ttlMs;
      if (holderLabel) active.holderLabel = holderLabel;
      emit(siteId);
      return {
        granted: true, role: 'write', lockId: active.lockId,
        holder: holderView(active), expiresAt: new Date(active.expiresAtMs).toISOString(),
        ttlMs, heartbeatIntervalMs: LOCK_HEARTBEAT_MS,
      };
    }
    return {
      granted: false, role: 'read',
      holder: holderView(active),
      expiresAt: new Date(active.expiresAtMs).toISOString(),
      reason: 'LOCK_HELD',
    };
  };

  const heartbeat = (siteId, input = {}) => {
    if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
    const clientId = requireClientId(input.clientId);
    const tabId = input.tabId === undefined ? undefined : normalizeTabId(input.tabId);
    const lockId = input.lockId == null ? '' : String(input.lockId);
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    const active = locks.get(siteId) || null;
    if (!active) {
      return {
        granted: false, role: 'read', reason: 'expired', code: 'LOCK_LOST',
        holder: null, expiresAt: null,
      };
    }
    const sessionMatches = clientId
      ? (active.clientId === clientId && (tabId === undefined || (active.tabId || '') === tabId))
      : false;
    const lockMatches = Boolean(lockId && active.lockId === lockId && (!clientId || active.clientId === clientId)
      && (tabId === undefined || (active.tabId || '') === tabId));
    if (lockMatches || (!lockId && sessionMatches)) {
      active.heartbeatAtMs = ts;
      active.expiresAtMs = ts + ttlMs;
      emit(siteId);
      return {
        granted: true, role: 'write', lockId: active.lockId,
        holder: holderView(active), expiresAt: new Date(active.expiresAtMs).toISOString(),
        ttlMs, heartbeatIntervalMs: LOCK_HEARTBEAT_MS,
      };
    }
    return {
      granted: false, role: 'read', reason: 'taken_over', code: 'LOCK_LOST',
      holder: holderView(active),
      expiresAt: new Date(active.expiresAtMs).toISOString(),
    };
  };

  const release = (siteId, input = {}) => {
    if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
    const clientId = requireClientId(input.clientId);
    const tabId = input.tabId === undefined ? undefined : normalizeTabId(input.tabId);
    const lockId = input.lockId == null ? '' : String(input.lockId);
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    const active = locks.get(siteId) || null;
    if (!active) {
      return { released: false, granted: false, role: 'read', reason: 'expired', holder: null };
    }
    const idMatches = lockId ? active.lockId === lockId : true;
    const sessionMatches = !clientId
      || (active.clientId === clientId && (tabId === undefined || (active.tabId || '') === tabId));
    if (idMatches && sessionMatches) {
      locks.delete(siteId);
      emit(siteId);
      return { released: true, granted: false, role: 'read', releasedLockId: active.lockId, holder: null, expiresAt: null };
    }
    return {
      released: false, granted: false, role: 'read', reason: 'LOCK_HELD',
      holder: holderView(active), expiresAt: new Date(active.expiresAtMs).toISOString(),
    };
  };

  const takeover = (siteId, input = {}) => {
    if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
    const clientId = requireClientId(input.clientId);
    const tabId = normalizeTabId(input.tabId);
    const holderLabel = normalizeHolderLabel(input.holderLabel);
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    const previous = locks.get(siteId) || null;
    const lock = grant(siteId, { clientId, tabId, holderLabel });
    return {
      granted: true, role: 'write', lockId: lock.lockId,
      holder: holderView(lock), expiresAt: new Date(lock.expiresAtMs).toISOString(),
      ttlMs, heartbeatIntervalMs: LOCK_HEARTBEAT_MS,
      tookOver: Boolean(previous),
      previousHolder: holderView(previous),
    };
  };

  const state = (siteId, query = {}) => {
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    return summary(siteId, ts, query || {});
  };

  const checkWriteLock = (siteId, lockId) => {
    if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
    const ts = now();
    if (prune(siteId, ts)) emit(siteId);
    const active = locks.get(siteId) || null;
    if (!active || !lockId || active.lockId !== String(lockId)) {
      throw new HttpError(
        409,
        active ? '编辑锁已被接管或失效，请重新获取写锁' : '编辑锁已过期或未获取，请先获取写锁',
        'LOCK_LOST',
      );
    }
    return lockView(active);
  };

  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  return {
    ttlMs,
    acquire,
    heartbeat,
    release,
    takeover,
    state,
    checkWriteLock,
    subscribe,
    _locks: locks,
  };
}

/* ------------------------------------------------------------------ */
/* 默认单例 + 对外便捷函数                                              */
/* ------------------------------------------------------------------ */

const defaultManager = createLockManager();

export function getLockManager() {
  return defaultManager;
}

export function checkWriteLock(siteId, lockId) {
  return defaultManager.checkWriteLock(siteId, lockId);
}

export function lockState(siteId, query = {}) {
  return defaultManager.state(siteId, query);
}

export function subscribeLocks(listener) {
  return defaultManager.subscribe(listener);
}

/**
 * 写操作入口：校验当前写锁（lockId 必须为当前有效锁）→ 获取站点租约；
 * 返回的 release() 必须放在 finally 中调用（释放租约）。
 */
export function beginWriteSession(siteId, lockId, label = '保存', options = {}) {
  const manager = options.manager || defaultManager;
  manager.checkWriteLock(siteId, lockId);
  const lease = options.lease || { acquire: acquireLeaseDefault, release: releaseLeaseDefault };
  const token = lease.acquire(siteId, label);
  let released = false;
  return {
    token,
    lock: manager.state(siteId, { lockId }),
    release() {
      if (released) return;
      released = true;
      try { lease.release(siteId, token); } catch { /* ignore */ }
    },
  };
}

/** 站点租约 API 再导出（便于与编辑锁一起使用；实际实现位于 jobs.mjs） */
export { acquireLeaseDefault as acquireLease, releaseLeaseDefault as releaseLease };
