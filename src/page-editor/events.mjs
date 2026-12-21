/**
 * 事件流与状态快照：
 *  - 事件流采用换行分隔 JSON（NDJSON，`fetch()` 携带 x-siteforge-token 头读取，不用 EventSource）
 *  - 首个流订阅触发 watcher（惰性）；无订阅后 watcher 按 watcher.mjs 规则停止
 *  - 全局锁/任务变化转换为 lock/task 事件；客户端断开即释放订阅计数
 *  - /state 兜底返回 {lock, task, cursor, contract}（支持 since=cursor 拉取缺失事件）
 *  - 导入时不创建任何 watcher/定时器；心跳定时器仅在流存在时创建
 */
import { isoNow } from '../util.mjs';
import { lockState, subscribeLocks } from './locks.mjs';
import { siteJobInfo, subscribeJobs } from '../jobs.mjs';
import { getDefaultWatcherHub } from './watcher.mjs';

export const EVENT_HEARTBEAT_MS = 15 * 1000;
export const MAX_RING_EVENTS = 100;

export function encodeEvent(event) {
  return `${JSON.stringify(event)}\n`;
}

function safeLockState(siteId, query) {
  try { return lockState(siteId, query || {}); } catch {
    return { active: false, held: false, mine: false, role: 'read', holder: null, acquiredAt: null, heartbeatAt: null, expiresAt: null };
  }
}

export function createEventHub(options = {}) {
  const watcherHub = options.watcherHub || getDefaultWatcherHub();
  const heartbeatMs = Number.isFinite(Number(options.heartbeatMs)) && Number(options.heartbeatMs) > 0
    ? Number(options.heartbeatMs) : EVENT_HEARTBEAT_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const seqBySite = new Map();
  const rings = new Map();
  const streams = new Map(); // siteId -> Set<{write}>
  const bridges = new Map(); // siteId -> {count, unsub, siteRoot, policy}
  let unsubLocks = null;
  let unsubJobs = null;
  let disposed = false;

  const ensureGlobalListeners = () => {
    if (disposed || unsubLocks || unsubJobs) return;
    unsubLocks = subscribeLocks((siteId, state) => {
      if (!siteId) return;
      publish(siteId, { type: 'lock', lock: state });
    });
    unsubJobs = subscribeJobs((event, info) => {
      if (!info?.siteId) return;
      if (event === 'created') return; // startJob 在占位后发 started
      publish(info.siteId, {
        type: 'task',
        event,
        task: siteJobInfo(info.siteId),
      });
    });
  };

  const publish = (siteId, event) => {
    if (!siteId || disposed) return 0;
    const seq = (seqBySite.get(siteId) || 0) + 1;
    seqBySite.set(siteId, seq);
    const full = { ...event, siteId, cursor: seq, t: new Date(now()).toISOString() };
    let ring = rings.get(siteId);
    if (!ring) { ring = []; rings.set(siteId, ring); }
    ring.push(full);
    if (ring.length > MAX_RING_EVENTS) ring.shift();
    const set = streams.get(siteId);
    if (set) {
      for (const stream of [...set]) {
        try { stream.write(full); } catch { /* 单个流失败不影响其它流 */ }
      }
    }
    return seq;
  };

  const streamCount = (siteId) => streams.get(siteId)?.size || 0;
  const cursorOf = (siteId) => seqBySite.get(siteId) || 0;

  /**
   * 订阅某站点事件流：写入 hello（含 lock/task/cursor/contract），随后持续接收事件；
   * 返回 unsubscribe()（断开时调用，释放 watcher 订阅计数并清掉心跳定时器）。
   */
  const subscribeStream = (input = {}) => {
    const siteId = String(input.siteId || '');
    const write = typeof input.write === 'function' ? input.write : () => {};
    if (!siteId) throw new Error('subscribeStream 需要 siteId');
    ensureGlobalListeners();
    let set = streams.get(siteId);
    if (!set) { set = new Set(); streams.set(siteId, set); }
    const stream = { write };
    set.add(stream);

    let bridge = bridges.get(siteId);
    if (!bridge) {
      bridge = { count: 0, unsub: null, siteRoot: input.siteRoot || '', policy: input.policy || null };
      bridges.set(siteId, bridge);
      try {
        bridge.unsub = watcherHub.subscribe(siteId, {
          siteRoot: input.siteRoot,
          policy: input.policy,
          onEvent: (event) => publish(siteId, event),
        });
      } catch { bridge.unsub = null; }
    } else if (input.policy) {
      bridge.policy = input.policy;
      if (input.siteRoot) bridge.siteRoot = input.siteRoot;
    }
    bridge.count += 1;

    const contract = typeof input.contract === 'function' ? input.contract() : (input.contract ?? null);
    const hello = {
      type: 'hello',
      siteId,
      cursor: cursorOf(siteId),
      lock: safeLockState(siteId, input.lockQuery),
      task: siteJobInfo(siteId),
      contract,
      t: new Date(now()).toISOString(),
    };
    try { write(hello); } catch { /* ignore */ }

    let timer = null;
    if (heartbeatMs > 0) {
      timer = setInterval(() => {
        try { write({ type: 'ping', siteId, t: new Date(now()).toISOString() }); } catch { /* ignore */ }
      }, heartbeatMs);
      timer.unref?.();
    }
    let closed = false;
    const unsubscribe = () => {
      if (closed) return;
      closed = true;
      if (timer) { clearInterval(timer); timer = null; }
      const currentSet = streams.get(siteId);
      if (currentSet) {
        currentSet.delete(stream);
        if (!currentSet.size) streams.delete(siteId);
      }
      const currentBridge = bridges.get(siteId);
      if (currentBridge) {
        currentBridge.count -= 1;
        if (currentBridge.count <= 0) {
          try { currentBridge.unsub?.(); } catch { /* ignore */ }
          bridges.delete(siteId);
        }
      }
    };
    return unsubscribe;
  };

  /** 轻量状态快照（/state 与 events?poll=1 兜底）；since 时附带遗漏事件 */
  const state = (siteId, opts = {}) => {
    const cursor = cursorOf(siteId);
    const out = {
      lock: safeLockState(siteId, opts.query),
      task: siteJobInfo(siteId),
      cursor,
      contract: typeof opts.contract === 'function' ? opts.contract() : (opts.contract ?? null),
      time: isoNow(),
    };
    if (opts.since !== undefined && opts.since !== null && opts.since !== '') {
      const since = Math.max(0, Number(opts.since) || 0);
      const ring = rings.get(siteId) || [];
      out.events = ring.filter((event) => event.cursor > since);
    }
    return out;
  };

  const dispose = () => {
    disposed = true;
    try { unsubLocks?.(); } catch { /* ignore */ }
    try { unsubJobs?.(); } catch { /* ignore */ }
    unsubLocks = null;
    unsubJobs = null;
    for (const bridge of bridges.values()) {
      try { bridge.unsub?.(); } catch { /* ignore */ }
    }
    bridges.clear();
    streams.clear();
  };

  return {
    heartbeatMs,
    publish,
    subscribeStream,
    state,
    cursor: cursorOf,
    streamCount,
    ring: (siteId) => [...(rings.get(siteId) || [])],
    dispose,
  };
}

let defaultEventHub = null;

/** 默认事件 hub：惰性创建（首次 /events 或 /state 请求时）；不产生 watcher/定时器 */
export function getDefaultEventHub() {
  if (!defaultEventHub) defaultEventHub = createEventHub();
  return defaultEventHub;
}

export function resetDefaultEventHubForTests() {
  if (defaultEventHub) defaultEventHub.dispose();
  defaultEventHub = null;
}
