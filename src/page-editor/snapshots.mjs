/**
 * 内容寻址快照、保留策略与回滚计划/执行。
 * 数据目录：<homeDir>/page-editor/sites/<siteId>/snapshots/{index.json, blobs/<sha256>}
 *  - 快照永不写入站点仓库；不触碰 .git；不存密钥/敏感文件；
 *  - 保留集合 = 最近 20 个 ∪ 近 30 天内创建的全部快照，且永不删除最近 1 个；
 *  - 回滚：plan（10 分钟有效）→ 校验当前哈希/expected → 先为当前状态建 pre-rollback 快照
 *    → 走统一 journal 事务（恢复/创建/删除）→ 自动清理旧快照。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, isoNow, sha256, atomicWriteFile } from '../util.mjs';
import {
  assertSiteId, siteDataDir, ensureDataDir, resolveSafePath, computeFileState,
  executeJournaledWrite, beginWrite, defaultIdempotency, normalizeRel,
  isSafeRelativeRel, ensureSafeParent, fireFailpoint, TMP_PREFIX,
} from './tx.mjs';

export const SNAPSHOT_KINDS = ['save', 'template-apply', 'rollback-pre', 'pre-rollback'];
export const DEFAULT_RETENTION = { keepRecent: 20, keepDays: 30, minKeep: 1 };
export const PLAN_TTL_MS = 10 * 60 * 1000;

const indexLocks = new Map();

async function withIndexLock(key, fn) {
  const prev = indexLocks.get(key) || Promise.resolve();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const queued = prev.catch(() => {}).then(() => gate);
  indexLocks.set(key, queued);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    releaseGate();
    if (indexLocks.get(key) === queued) indexLocks.delete(key);
  }
}

export function snapshotPaths(siteId, options = {}) {
  const dir = siteDataDir(siteId, options);
  const snapshotsDir = path.join(dir, 'snapshots');
  return {
    siteDir: dir,
    snapshotsDir,
    blobsDir: path.join(snapshotsDir, 'blobs'),
    indexFile: path.join(snapshotsDir, 'index.json'),
  };
}

function nowMsOf(value) {
  if (typeof value === 'function') return Number(value());
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  return Date.now();
}

function sortSnapshots(list) {
  return [...list].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    const va = Number.isFinite(ta) ? ta : 0;
    const vb = Number.isFinite(tb) ? tb : 0;
    if (vb !== va) return vb - va;
    return String(b.id).localeCompare(String(a.id));
  });
}

async function readIndex(siteId, options = {}) {
  const { indexFile } = snapshotPaths(siteId, options);
  let raw;
  try { raw = await fsp.readFile(indexFile, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return { version: 1, snapshots: [] };
    throw e;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return { version: 1, snapshots: parsed };
    if (parsed && Array.isArray(parsed.snapshots)) return { version: parsed.version || 1, snapshots: parsed.snapshots };
    throw new Error('invalid index');
  } catch {
    throw new HttpError(409, '快照索引损坏，无法读取版本历史', 'SNAPSHOT_CORRUPT');
  }
}

async function writeIndex(siteId, index, options = {}) {
  const { snapshotsDir, indexFile } = snapshotPaths(siteId, options);
  await ensureDataDir(snapshotsDir);
  await atomicWriteFile(indexFile, `${JSON.stringify(index, null, 2)}\n`, 0o600, { tmpPrefix: TMP_PREFIX });
}

async function writeBlob(blobsDir, buffer, hash) {
  const blobPath = path.join(blobsDir, hash);
  let exists = false;
  try {
    const st = await fsp.stat(blobPath);
    if (st.isFile() && st.size === buffer.length) {
      const existing = await fsp.readFile(blobPath);
      if (sha256(existing) === hash) exists = true;
    }
  } catch { /* missing */ }
  if (exists) return { blobPath, deduped: true };
  await ensureDataDir(blobsDir);
  await atomicWriteFile(blobPath, buffer, 0o600, { tmpPrefix: TMP_PREFIX });
  const back = await fsp.readFile(blobPath);
  if (sha256(back) !== hash) {
    const err = new Error('快照 blob 写入后哈希不一致');
    err.code = 'SNAPSHOT_BLOB_CORRUPT';
    throw err;
  }
  return { blobPath, deduped: false };
}

/**
 * 创建快照（内容寻址）。
 * entries: [{ rel, content?: string|Buffer, existed?: boolean }]；existed:false 记录“当时不存在”。
 */
export async function createSnapshot(input = {}) {
  const options = { homeDir: input.homeDir };
  const siteId = assertSiteId(input.siteId);
  const { snapshotsDir, blobsDir } = snapshotPaths(siteId, options);
  await ensureDataDir(snapshotsDir);
  const now = nowMsOf(input.now);
  const createdAt = new Date(now).toISOString();
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const files = [];
  let totalBytes = 0;
  for (const entry of entries) {
    const rel = String(entry?.rel ?? '');
    if (!isSafeRelativeRel(rel)) {
      throw new HttpError(400, `快照包含不安全的路径：${rel}`, 'SNAPSHOT_PATH_INVALID');
    }
    const normalized = normalizeRel(rel);
    if (entry.existed === false) {
      files.push({ rel: normalized, existed: false, sha256: '', size: 0 });
      continue;
    }
    let buffer;
    if (Buffer.isBuffer(entry.content)) buffer = entry.content;
    else if (typeof entry.content === 'string') buffer = Buffer.from(entry.content, 'utf8');
    else if (entry.existed === true) buffer = Buffer.alloc(0);
    else { files.push({ rel: normalized, existed: false, sha256: '', size: 0 }); continue; }
    const hash = sha256(buffer);
    await writeBlob(blobsDir, buffer, hash);
    files.push({ rel: normalized, existed: true, sha256: hash, size: buffer.length });
    totalBytes += buffer.length;
  }
  const meta = {
    id: `snap_${crypto.randomBytes(8).toString('hex')}`,
    siteId,
    createdAt,
    kind: SNAPSHOT_KINDS.includes(input.kind) ? input.kind : 'save',
    label: String(input.label || '').slice(0, 200),
    pageId: String(input.pageId || '').slice(0, 300),
    template: input.template && typeof input.template === 'object'
      ? { id: String(input.template.id || ''), version: String(input.template.version || '') }
      : null,
    files,
    totalBytes,
    note: String(input.note || '').slice(0, 500),
  };
  await withIndexLock(`${siteId}:${options.homeDir || ''}`, async () => {
    const index = await readIndex(siteId, options);
    while (index.snapshots.some((item) => item.id === meta.id)) {
      meta.id = `snap_${crypto.randomBytes(8).toString('hex')}`;
    }
    index.snapshots.unshift(meta);
    index.version = 1;
    await writeIndex(siteId, index, options);
  });
  return meta;
}

export async function listSnapshots(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const index = await readIndex(siteId, { homeDir: options.homeDir });
  const sorted = sortSnapshots(index.snapshots);
  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 50;
  let start = 0;
  const before = options.before == null ? '' : String(options.before);
  if (before) {
    const idx = sorted.findIndex((item) => item.id === before);
    if (idx >= 0) start = idx + 1;
    else {
      const ts = Date.parse(before);
      if (Number.isFinite(ts)) {
        start = sorted.findIndex((item) => Date.parse(item.createdAt) < ts);
        if (start < 0) start = sorted.length;
      }
    }
  }
  const page = sorted.slice(start, start + limit);
  return {
    snapshots: page,
    total: sorted.length,
    hasMore: start + page.length < sorted.length,
    nextBefore: page.length ? page[page.length - 1].id : null,
  };
}

export async function getSnapshot(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const snapshotId = String(options.snapshotId || '');
  const index = await readIndex(siteId, { homeDir: options.homeDir });
  const found = index.snapshots.find((item) => item.id === snapshotId);
  if (!found) throw new HttpError(404, '快照不存在', 'SNAPSHOT_NOT_FOUND');
  return found;
}

export async function readSnapshotBlob(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const hash = String(options.sha256 || '');
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new HttpError(400, '快照哈希不合法', 'SNAPSHOT_CORRUPT');
  const { blobsDir } = snapshotPaths(siteId, { homeDir: options.homeDir });
  const blobPath = path.join(blobsDir, hash);
  let buffer;
  try { buffer = await fsp.readFile(blobPath); } catch {
    throw new HttpError(409, '快照内容缺失或损坏', 'SNAPSHOT_CORRUPT');
  }
  if (sha256(buffer) !== hash) {
    throw new HttpError(409, '快照内容哈希校验失败，快照已损坏', 'SNAPSHOT_CORRUPT');
  }
  return buffer;
}

export async function readSnapshotFile(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const snapshot = await getSnapshot({ siteId, homeDir: options.homeDir, snapshotId: options.snapshotId });
  const relRaw = String(options.rel ?? '');
  if (!isSafeRelativeRel(relRaw)) throw new HttpError(400, '路径不合法', 'PATH_INVALID');
  const rel = normalizeRel(relRaw);
  const file = (snapshot.files || []).find((item) => item.rel === rel);
  if (!file) throw new HttpError(404, '快照中不存在该文件', 'SNAPSHOT_FILE_NOT_FOUND');
  if (!file.existed) throw new HttpError(404, '该文件在快照时不存在', 'SNAPSHOT_FILE_MISSING');
  const buffer = await readSnapshotBlob({ siteId, homeDir: options.homeDir, sha256: file.sha256 });
  if (buffer.includes(0)) throw new HttpError(409, '快照文件不是文本', 'SNAPSHOT_FILE_BINARY');
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new HttpError(409, '快照文件不是合法 UTF-8 文本', 'SNAPSHOT_FILE_BINARY');
  }
  return { rel, content, sha256: file.sha256, size: file.size, snapshotId: snapshot.id };
}

async function gcBlobs(siteId, snapshots, options = {}) {
  const { blobsDir } = snapshotPaths(siteId, options);
  const referenced = new Set();
  for (const snap of snapshots) {
    for (const file of snap.files || []) {
      if (file.existed && file.sha256) referenced.add(file.sha256);
    }
  }
  let freedBytes = 0;
  let removedBlobs = 0;
  let names = [];
  try { names = await fsp.readdir(blobsDir); } catch { return { freedBytes, removedBlobs }; }
  for (const name of names) {
    if (referenced.has(name)) continue;
    try {
      const st = await fsp.stat(path.join(blobsDir, name));
      await fsp.rm(path.join(blobsDir, name), { force: true });
      freedBytes += st.size || 0;
      removedBlobs += 1;
    } catch { /* ignore */ }
  }
  return { freedBytes, removedBlobs };
}

/**
 * 保留策略清理：保留集合 = 最近 keepRecent 个 ∪ 近 keepDays 天内创建的全部快照，
 * 且永不删除最近 minKeep(默认 1) 个快照；随后回收未被引用的 blob。
 */
export async function cleanupSnapshots(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const keepRecent = Number.isFinite(Number(options.keepRecent)) ? Math.max(0, Number(options.keepRecent)) : DEFAULT_RETENTION.keepRecent;
  const keepDays = Number.isFinite(Number(options.keepDays)) ? Math.max(0, Number(options.keepDays)) : DEFAULT_RETENTION.keepDays;
  const minKeep = Number.isFinite(Number(options.minKeep)) ? Math.max(1, Number(options.minKeep)) : DEFAULT_RETENTION.minKeep;
  const now = nowMsOf(options.now);
  const dataOpts = { homeDir: options.homeDir };
  const key = `${siteId}:${options.homeDir || ''}`;
  return withIndexLock(key, async () => {
    const index = await readIndex(siteId, dataOpts);
    const sorted = sortSnapshots(index.snapshots);
    const kept = [];
    const removedIds = [];
    const windowMs = keepDays * 24 * 60 * 60 * 1000;
    sorted.forEach((snap, idx) => {
      const created = Date.parse(snap.createdAt);
      const age = Number.isFinite(created) ? (now - created) : Infinity;
      const inRecent = idx < keepRecent;
      const inWindow = age >= 0 ? age <= windowMs : false;
      const protectedLatest = idx < minKeep;
      if (inRecent || inWindow || protectedLatest) kept.push(snap);
      else removedIds.push(snap.id);
    });
    if (removedIds.length) {
      index.snapshots = kept;
      await writeIndex(siteId, index, dataOpts);
    }
    const gc = await gcBlobs(siteId, kept, dataOpts);
    return {
      removedIds,
      removed: removedIds.length,
      kept: kept.length,
      freedBytes: gc.freedBytes,
      removedBlobs: gc.removedBlobs,
    };
  });
}

/** 手动删除单个快照（不删最近 1 个；保留策略内置仍生效） */
export async function deleteSnapshot(options = {}) {
  const siteId = assertSiteId(options.siteId);
  const snapshotId = String(options.snapshotId || '');
  const dataOpts = { homeDir: options.homeDir };
  const key = `${siteId}:${options.homeDir || ''}`;
  return withIndexLock(key, async () => {
    const index = await readIndex(siteId, dataOpts);
    const sorted = sortSnapshots(index.snapshots);
    const target = sorted.find((item) => item.id === snapshotId);
    if (!target) throw new HttpError(404, '快照不存在', 'SNAPSHOT_NOT_FOUND');
    if (sorted.length > 1 && sorted[0].id === snapshotId) {
      throw new HttpError(409, '最近 1 个快照不可删除（保留用于回滚）', 'SNAPSHOT_PROTECTED');
    }
    if (sorted.length === 1) {
      throw new HttpError(409, '至少保留最近 1 个快照，不可删除', 'SNAPSHOT_PROTECTED');
    }
    index.snapshots = index.snapshots.filter((item) => item.id !== snapshotId);
    await writeIndex(siteId, index, dataOpts);
    const gc = await gcBlobs(siteId, index.snapshots, dataOpts);
    return { deleted: snapshotId, remaining: index.snapshots.length, freedBytes: gc.freedBytes, removedBlobs: gc.removedBlobs };
  });
}

/* ------------------------------------------------------------------ */
/* 回滚计划 / 执行                                                     */
/* ------------------------------------------------------------------ */

const plans = new Map();

function prunePlans(now) {
  for (const [id, plan] of plans) {
    if (plan.expiresAtMs <= now) plans.delete(id);
  }
}

function normalizePolicyClassify(policy, rel) {
  if (policy && typeof policy.classify === 'function') return policy.classify(rel);
  return { allowed: false, reason: 'NO_POLICY', code: 'NO_POLICY' };
}

async function currentDiskState(sitePath, rel) {
  try {
    const resolved = await resolveSafePath(sitePath, rel);
    if (!resolved.exists) return { exists: false, buffer: null, sha256: null, size: 0, mtimeMs: 0, existsSafe: true, abs: resolved.abs };
    const state = await computeFileState(resolved.abs);
    const st = await fsp.stat(resolved.abs);
    return { ...state, mtimeMs: st.mtimeMs, existsSafe: true, abs: resolved.abs };
  } catch (e) {
    if (e?.status === 404) {
      const fallbackAbs = path.join(sitePath, rel);
      return { exists: false, buffer: null, sha256: null, size: 0, mtimeMs: 0, existsSafe: true, abs: fallbackAbs };
    }
    return { exists: false, buffer: null, sha256: null, size: 0, mtimeMs: 0, existsSafe: false, error: e, abs: null };
  }
}

/**
 * 生成回滚计划（只读）：校验快照存在与当前白名单/路径安全，对比当前磁盘。
 * 返回 { planId, snapshotId, expiresAt, changes, warnings, blocked }。
 */
export async function planRollback(input = {}) {
  const siteId = assertSiteId(input.siteId || input.site?.id);
  const homeDir = input.homeDir;
  const now = nowMsOf(input.now);
  const ttlMs = Number(input.planTtlMs) > 0 ? Number(input.planTtlMs) : PLAN_TTL_MS;
  prunePlans(now);
  const snapshot = await getSnapshot({ siteId, homeDir, snapshotId: input.snapshotId });
  const sitePath = input.site?.path || input.sitePath || '';
  const policy = input.policy || null;
  const changes = [];
  const warnings = [];
  const blocked = [];
  for (const file of snapshot.files || []) {
    const rel = file.rel;
    const check = normalizePolicyClassify(policy, rel);
    let pathOk = isSafeRelativeRel(rel);
    let blockedReason = '';
    if (!pathOk) blockedReason = 'INVALID_PATH';
    else if (!check.allowed) blockedReason = check.reason || 'NOT_IN_WHITELIST';
    let state = null;
    if (!blockedReason && sitePath) {
      state = await currentDiskState(sitePath, rel);
      if (!state.existsSafe) blockedReason = state.error?.code || 'PATH_UNSAFE';
    }
    const currentSha = state && state.exists ? state.sha256 : null;
    const targetExists = Boolean(file.existed);
    const targetSha = targetExists ? file.sha256 : null;
    let action;
    if (targetExists) action = state && state.exists ? 'restore' : 'create';
    else action = 'delete';
    const differs = targetExists
      ? (currentSha !== targetSha)
      : Boolean(state && state.exists);
    const change = {
      rel,
      action,
      currentSha,
      currentSize: state && state.exists ? state.size : 0,
      targetSha,
      targetSize: targetExists ? (file.size || 0) : 0,
      differs,
    };
    if (blockedReason) {
      change.blocked = true;
      change.reason = blockedReason;
      blocked.push({ rel, reason: blockedReason });
      warnings.push({
        code: 'ROLLBACK_PATH_BLOCKED',
        rel,
        reason: blockedReason,
        message: `快照文件 ${rel} 已不在当前可写白名单/安全路径内，回滚时将跳过`,
      });
    }
    changes.push(change);
  }
  if (snapshot.files?.some((file) => !isSafeRelativeRel(file.rel))) {
    warnings.push({ code: 'ROLLBACK_SNAPSHOT_HAS_UNSAFE_PATH', message: '快照包含不安全路径，已阻止恢复对应文件' });
  }
  const planId = `plan_${crypto.randomBytes(8).toString('hex')}`;
  const expiresAtMs = now + ttlMs;
  plans.set(planId, {
    planId, siteId, snapshotId: snapshot.id, createdAt: now, expiresAtMs,
    changes, blocked,
  });
  return {
    planId,
    snapshotId: snapshot.id,
    expiresAt: new Date(expiresAtMs).toISOString(),
    changes,
    blocked,
    warnings,
  };
}

function assertRequestId(requestId) {
  const value = typeof requestId === 'string' ? requestId.trim() : '';
  if (!value || value.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new HttpError(400, '缺少或非法的 requestId（1-128 位字母数字/._:-）', 'INVALID_REQUEST_ID');
  }
  return value;
}

/**
 * 执行回滚：校验 plan/snapshot/expected → 获取写锁+租约 → 先快照当前状态 →
 * journal 事务写回/创建/删除 → 自动清理旧快照。
 * 需要：lockId（有效写锁）、requestId（幂等）、planId、expected（可选，rel→currentSha）。
 */
export async function rollbackSnapshot(input = {}, options = {}) {
  const merged = { ...(options || {}), ...(input || {}) };
  const siteId = assertSiteId(merged.siteId || merged.site?.id);
  const site = merged.site || { id: siteId, path: merged.sitePath || '' };
  const homeDir = merged.homeDir;
  const nowFn = typeof merged.now === 'function' ? merged.now : () => nowMsOf(merged.now);
  const requestId = assertRequestId(merged.requestId);
  const cache = merged.idempotencyCache || defaultIdempotency;
  const ticket = cache.begin(`rollback:${siteId}:${requestId}`);
  if (ticket.hit) return ticket.result;
  try {
    const result = await runRollback({ ...merged, siteId, site, homeDir, nowFn, requestId });
    ticket.finish(result);
    return result;
  } catch (e) {
    ticket.abort();
    throw e;
  }
}

async function runRollback(ctx) {
  const { siteId, site, homeDir, requestId, snapshotId, planId, lockId, policy, nowFn } = ctx;
  const now = nowFn();
  prunePlans(now);
  const snapshot = await getSnapshot({ siteId, homeDir, snapshotId });
  const plan = plans.get(String(planId || ''));
  if (!plan || plan.siteId !== siteId || plan.snapshotId !== snapshot.id || plan.expiresAtMs <= now) {
    if (plan) plans.delete(plan.planId);
    throw new HttpError(409, '回滚计划不存在、已过期或与快照不匹配，请重新规划', 'PLAN_STALE');
  }
  const expected = ctx.expected && typeof ctx.expected === 'object' && !Array.isArray(ctx.expected) ? ctx.expected : {};
  const session = beginWrite({ siteId, lockId, label: '回滚', lockCheck: ctx.lockCheck, lease: ctx.lease });
  try {
    // 在租约内重新读取磁盘并校验计划/expected
    const snapshotFileMap = new Map((snapshot.files || []).map((f) => [f.rel, f]));
    const planned = new Map(plan.changes.map((c) => [c.rel, c]));
    const actionable = [];
    const changeResults = [];
    const skippedBlocked = [];

    for (const change of plan.changes) {
      if (change.blocked) {
        skippedBlocked.push({ rel: change.rel, reason: change.reason || 'BLOCKED' });
        changeResults.push({ rel: change.rel, blocked: true, skipped: true, reason: change.reason || 'BLOCKED' });
        continue;
      }
      const file = snapshotFileMap.get(change.rel);
      if (!file) {
        skippedBlocked.push({ rel: change.rel, reason: 'SNAPSHOT_FILE_MISSING' });
        continue;
      }
      const check = normalizePolicyClassify(policy, change.rel);
      if (!check.allowed || !isSafeRelativeRel(change.rel)) {
        skippedBlocked.push({ rel: change.rel, reason: check.reason || 'NOT_IN_WHITELIST' });
        changeResults.push({ rel: change.rel, blocked: true, skipped: true, reason: check.reason || 'NOT_IN_WHITELIST' });
        continue;
      }
      const state = await currentDiskState(site.path, change.rel);
      if (!state.existsSafe) {
        throw new HttpError(409, '回滚计划已失效，请重新规划', 'PLAN_STALE');
      }
      const currentSha = state.exists ? state.sha256 : null;
      if (currentSha !== change.currentSha) {
        throw new HttpError(409, '磁盘内容在规划后已变化，请重新规划回滚', 'PLAN_STALE', {
          conflicts: [{ rel: change.rel, reason: state.exists ? 'modified' : 'deleted', expectedSha: change.currentSha, diskSha: currentSha }],
        });
      }
      if (Object.prototype.hasOwnProperty.call(expected, change.rel)) {
        const exp = expected[change.rel];
        if (exp !== currentSha && !(exp == null && currentSha === null)) {
          throw new HttpError(409, '回滚期望哈希与当前磁盘不一致，请重新规划回滚', 'PLAN_STALE');
        }
      }
      const targetExists = Boolean(file.existed);
      const targetSha = targetExists ? file.sha256 : null;
      const differsNow = targetExists ? (currentSha !== targetSha) : state.exists;
      const targetRel = change.rel;
      if (!differsNow) {
        changeResults.push({ rel: targetRel, unchanged: true, baseline: state.exists ? { rel: targetRel, exists: true, sha256: state.sha256, size: state.size, mtimeMs: state.mtimeMs } : { rel: targetRel, exists: false, sha256: null, size: 0, mtimeMs: 0 } });
        continue;
      }
      actionable.push({
        rel: change.rel,
        file,
        current: state,
        targetExists,
        targetSha,
      });
    }

    if (!actionable.length) {
      return {
        ok: true,
        unchanged: true,
        snapshotId: null,
        rolledBackTo: snapshot.id,
        files: changeResults.map((r) => r.baseline).filter(Boolean),
        changes: changeResults,
        skippedBlocked,
        warnings: [],
      };
    }

    // 先为当前状态再建快照（pre-rollback）
    await fireFailpoint(ctx.failpoint, 'snapshot:before', { phase: 'pre-rollback' });
    const currentEntries = [];
    for (const item of actionable) {
      if (item.current.exists) currentEntries.push({ rel: item.rel, content: item.current.buffer });
      else currentEntries.push({ rel: item.rel, existed: false });
    }
    const preSnapshot = await createSnapshot({
      siteId,
      homeDir,
      kind: 'pre-rollback',
      label: '回滚前快照',
      pageId: '',
      template: null,
      note: `回滚到 ${snapshot.id}`,
      entries: currentEntries,
      now: nowFn(),
    });
    await fireFailpoint(ctx.failpoint, 'snapshot:after', { snapshotId: preSnapshot.id });

    // 读取目标 blob（校验哈希）并构造事务 items
    const items = [];
    for (const item of actionable) {
      let newContent = null;
      let newSha256 = null;
      let action;
      if (item.targetExists) {
        newContent = await readSnapshotBlob({ siteId, homeDir, sha256: item.file.sha256 });
        newSha256 = sha256(newContent);
        action = 'write';
      } else {
        action = 'delete';
      }
      const resolved = await resolveSafePath(site.path, item.rel);
      const abs = item.current.abs || resolved.abs;
      items.push({
        rel: item.rel,
        abs,
        action,
        oldExists: item.current.exists,
        oldContent: item.current.exists ? item.current.buffer : null,
        oldSha256: item.current.exists ? item.current.sha256 : null,
        oldSize: item.current.exists ? item.current.size : 0,
        newContent,
        newSha256,
      });
    }

    await executeJournaledWrite({
      siteId,
      homeDir,
      journal: { kind: 'rollback', requestId, snapshotId: preSnapshot.id, note: `rollback to ${snapshot.id}` },
      items,
      failpoint: ctx.failpoint,
      verifyParent: async (rel) => { await ensureSafeParent(site.path, rel); },
    });

    plans.delete(plan.planId);
    // 写后重新计算基线
    const baselines = [];
    for (const item of actionable) {
      const state = await currentDiskState(site.path, item.rel);
      baselines.push(state.exists
        ? { rel: item.rel, exists: true, sha256: state.sha256, size: state.size, mtimeMs: state.mtimeMs }
        : { rel: item.rel, exists: false, sha256: null, size: 0, mtimeMs: 0 });
    }
    for (const r of changeResults) if (r.baseline) baselines.push(r.baseline);
    try {
      await cleanupSnapshots({
        siteId,
        homeDir,
        keepRecent: ctx.keepRecent,
        keepDays: ctx.keepDays,
        minKeep: ctx.minKeep,
        now: nowFn(),
      });
    } catch { /* 清理失败不影响回滚结果 */ }
    return {
      ok: true,
      unchanged: false,
      snapshotId: preSnapshot.id,
      rolledBackTo: snapshot.id,
      files: baselines,
      changes: changeResults,
      skippedBlocked,
      warnings: skippedBlocked.length
        ? [{ code: 'ROLLBACK_SKIPPED_BLOCKED', message: '部分快照文件已不在白名单内，已跳过', files: skippedBlocked.map((s) => s.rel) }]
        : [],
    };
  } finally {
    session.release();
  }
}

/** 测试辅助：清空内存回滚计划 */
export function clearPlansForTests() {
  plans.clear();
}

/** 测试辅助：查看当前内存计划数 */
export function planCountForTests() {
  return plans.size;
}
