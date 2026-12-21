/**
 * 页面编辑器 · 撤销/重做命令栈（纯逻辑，无 DOM 依赖）。
 *
 * 设计：
 *  - 命令栈只记录内存编辑态命令（文件级 before/after 快照或区间补丁 + undo/redo 闭包），不跨会话。
 *  - 栈上限默认 200（超出丢弃最旧命令，不影响当前状态）；撤销后 push 新命令会清空重做栈。
 *  - 合并防抖：相同 coalesceKey 的命令在 mergeWindowMs 内合并为一条（保留首条 undo 与末条 redo，
 *    可通过 command.merge(prev, next) 自定义合并后的命令体）。
 *  - 保存点：markSaved() 记录保存位置（dirty 由 revision/index 与保存点比较得出）；
 *    clearOnSave 模式下 markSaved() 直接清空命令栈。保存后是否清空由调用方策略决定（默认保留）。
 *  - 所有变更通知订阅者（用于刷新撤销/重做按钮状态）。
 */

export const DEFAULT_HISTORY_LIMIT = 200;

export function createHistory(options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.floor(options.limit) : DEFAULT_HISTORY_LIMIT;
  const mergeWindowMs = Number.isFinite(options.mergeWindowMs) && options.mergeWindowMs >= 0 ? options.mergeWindowMs : 0;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const clearOnSave = Boolean(options.clearOnSave);
  const listeners = new Set();

  /** @type {Array<object>} 已应用的命令（按应用顺序） */
  const entries = [];
  /** 下一个可重做命令在 entries 中的下标（= 已应用命令数） */
  let index = 0;
  let savedIndex = 0;
  let savedRevision = 0;
  let revision = 0;
  let sequence = 0;

  function snapshot() {
    const canUndo = index > 0;
    const canRedo = index < entries.length;
    return {
      canUndo,
      canRedo,
      undoLabel: canUndo ? entries[index - 1].label || '' : '',
      redoLabel: canRedo ? entries[index].label || '' : '',
      index,
      length: entries.length,
      dirty: index !== savedIndex,
      savedIndex,
      revision,
      limit,
    };
  }

  function emit() {
    const snap = snapshot();
    for (const listener of [...listeners]) {
      try { listener(snap); } catch { /* 订阅者异常不影响命令栈 */ }
    }
  }

  function truncateForPush() {
    if (index < entries.length) entries.length = index;
  }

  function mergeEntry(previous, next) {
    if (typeof next.merge === 'function') return next.merge(previous, next);
    return {
      ...previous,
      after: next.after,
      redo: next.redo,
      timestamp: next.timestamp,
      meta: next.meta !== undefined ? next.meta : previous.meta,
      mergedCount: (previous.mergedCount || 1) + 1,
    };
  }

  /**
   * 压入一条已执行的命令：
   *   { label?, coalesceKey?, before?, after?, undo?, redo?, merge?, meta? }
   * undo/redo 为函数时在撤销/重做时调用；也可只保存 before/after 供上层自行回放。
   * 返回 { merged:boolean, dropped:number }。
   */
  function push(command) {
    if (!command || typeof command !== 'object') {
      throw new TypeError('history.push 需要命令对象');
    }
    const timestamp = now();
    const entry = {
      id: ++sequence,
      label: String(command.label ?? ''),
      coalesceKey: command.coalesceKey == null ? '' : String(command.coalesceKey),
      before: command.before,
      after: command.after,
      undo: typeof command.undo === 'function' ? command.undo : null,
      redo: typeof command.redo === 'function' ? command.redo : null,
      merge: typeof command.merge === 'function' ? command.merge : null,
      meta: command.meta,
      timestamp,
    };

    let dropped = 0;
    const top = index > 0 && index === entries.length ? entries[index - 1] : null;
    // 当前状态恰好处于保存点时不做合并：避免把新改动并入已保存的命令而不改变栈位置
    const atSavedPoint = index === savedIndex && revision === savedRevision;
    if (top && !atSavedPoint && mergeWindowMs > 0 && entry.coalesceKey && top.coalesceKey === entry.coalesceKey
      && timestamp - top.timestamp >= 0 && timestamp - top.timestamp <= mergeWindowMs) {
      entries[index - 1] = mergeEntry(top, entry);
      revision += 1;
      emit();
      return { merged: true, dropped: 0 };
    }

    truncateForPush();
    entries.push(entry);
    index = entries.length;
    while (entries.length > limit) {
      entries.shift();
      index -= 1;
      if (savedIndex > 0) savedIndex -= 1;
      else savedIndex = 0;
      dropped += 1;
    }
    revision += 1;
    emit();
    return { merged: false, dropped };
  }

  /** 撤销最近一条已应用命令；无可撤销返回 null */
  function undo() {
    if (index <= 0) return null;
    const entry = entries[index - 1];
    if (typeof entry.undo === 'function') entry.undo(entry);
    index -= 1;
    revision += 1;
    emit();
    return entry;
  }

  /** 重做下一条被撤销的命令；无可重做返回 null */
  function redo() {
    if (index >= entries.length) return null;
    const entry = entries[index];
    if (typeof entry.redo === 'function') entry.redo(entry);
    index += 1;
    revision += 1;
    emit();
    return entry;
  }

  function canUndo() { return index > 0; }
  function canRedo() { return index < entries.length; }
  function size() { return entries.length; }
  function position() { return index; }
  function peekUndo() { return index > 0 ? entries[index - 1] : null; }
  function peekRedo() { return index < entries.length ? entries[index] : null; }

  function clear() {
    entries.length = 0;
    index = 0;
    savedIndex = 0;
    revision += 1;
    savedRevision = revision;
    emit();
  }

  /**
   * 标记当前状态已保存（记录保存点，默认保留撤销历史；clearOnSave 时清空命令栈）。
   * 离开页面 / 保存后清空策略由调用方决定。
   */
  function markSaved(opts = {}) {
    const shouldClear = opts.clear !== undefined ? Boolean(opts.clear) : clearOnSave;
    if (shouldClear) {
      entries.length = 0;
      index = 0;
      savedIndex = 0;
      savedRevision = revision + 1;
      revision += 1;
      emit();
      return snapshot();
    }
    savedIndex = index;
    savedRevision = revision;
    emit();
    return snapshot();
  }

  function isDirty() {
    return index !== savedIndex;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    push,
    undo,
    redo,
    canUndo,
    canRedo,
    size,
    position,
    peekUndo,
    peekRedo,
    clear,
    markSaved,
    isDirty,
    snapshot,
    subscribe,
    get limit() { return limit; },
    get mergeWindowMs() { return mergeWindowMs; },
  };
}

export default { DEFAULT_HISTORY_LIMIT, createHistory };
