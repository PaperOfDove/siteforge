/**
 * 页面编辑器写事务公共底座：
 *  - 相对路径规范化与真实路径/符号链接安全解析
 *  - 原子写 + 回读校验
 *  - journal 写前日志、补偿恢复、启动恢复
 *  - requestId 幂等缓存
 *  - 写锁 + 站点租约入口
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile, sha256, randomId, HttpError, isPathInsideReal } from '../util.mjs';
import { isSensitiveFile } from '../projects.mjs';
import { HOME_DIR } from '../paths.mjs';
import { BLOCKED_PATH_PARTS } from './preview-policy.mjs';
import { acquireSiteLease, releaseSiteLease } from '../jobs.mjs';
import { beginWriteSession } from './locks.mjs';

export const SITE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const TMP_PREFIX = '.sf-tmp-';
export const MAX_REL_LENGTH = 260;

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const INVALID_REL_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;

export function assertSiteId(siteId) {
  const id = String(siteId ?? '');
  if (!SITE_ID_RE.test(id)) throw new HttpError(400, '站点标识不合法', 'SITE_ID_INVALID');
  return id;
}

/**
 * 规范化并校验相对路径形态（纯字符串校验，不访问文件系统）。
 * 拒绝：绝对路径/盘符/UNC/反斜杠/空段/./..、%2e/%2f/%5c 编码穿越、控制字符/NUL、
 * 首尾空白、段尾点/空格、Windows 保留设备名、ADS（冒号）、非法字符、超长。
 */
export function normalizeRel(rel) {
  if (typeof rel !== 'string') throw new HttpError(400, '路径必须为字符串', 'PATH_INVALID');
  const raw = rel;
  if (!raw) throw new HttpError(400, '路径不能为空', 'PATH_INVALID');
  if (raw !== raw.trim()) throw new HttpError(400, '路径首尾不能有空白', 'PATH_INVALID');
  if (raw.length > MAX_REL_LENGTH) throw new HttpError(400, '路径过长', 'PATH_INVALID');
  if (raw.includes('\\')) throw new HttpError(400, '路径不能包含反斜杠', 'PATH_INVALID');
  if (raw.includes('\0')) throw new HttpError(400, '路径包含非法字符', 'PATH_INVALID');
  if (/%(?:2e|2f|5c|00)/i.test(raw)) throw new HttpError(400, '路径不能包含编码后的穿越字符', 'PATH_INVALID');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new HttpError(400, '只接受相对路径', 'PATH_INVALID');
  if (raw.startsWith('//') || raw.includes('//')) throw new HttpError(400, '路径包含空段', 'PATH_INVALID');
  if (raw.endsWith('/')) throw new HttpError(400, '路径不能以斜杠结尾', 'PATH_INVALID');
  if (INVALID_REL_CHARS.test(raw)) throw new HttpError(400, '路径包含非法字符', 'PATH_INVALID');
  if (raw.includes(':')) throw new HttpError(400, '路径不能包含冒号（ADS/盘符）', 'PATH_INVALID');
  const segments = raw.split('/');
  for (const seg of segments) {
    if (!seg) throw new HttpError(400, '路径包含空段', 'PATH_INVALID');
    if (seg === '.' || seg === '..') throw new HttpError(400, '路径不允许 . 或 .. 段', 'PATH_INVALID');
    if (seg !== seg.trim() || seg.endsWith('.') || seg.endsWith(' ')) {
      throw new HttpError(400, '路径段不能以空白或点结尾', 'PATH_INVALID');
    }
    const base = seg.split('.')[0];
    if (WINDOWS_RESERVED.test(base)) throw new HttpError(400, '路径包含 Windows 保留设备名', 'PATH_INVALID');
  }
  return raw;
}

/** 快照/回滚场景下的相对路径安全校验（不含策略白名单，由调用方另查 policy） */
export function isSafeRelativeRel(rel) {
  try {
    const normalized = normalizeRel(rel);
    if (isSensitiveFile(normalized)) return false;
    if (normalized.split('/').some((part) => BLOCKED_PATH_PARTS.has(part))) return false;
    return true;
  } catch {
    return false;
  }
}

export async function resolveSiteRoot(sitePath) {
  const raw = String(sitePath || '');
  if (!raw) throw new HttpError(404, '站点目录不存在', 'SITE_PATH_MISSING');
  let real;
  try { real = fs.realpathSync.native(path.resolve(raw)); } catch { throw new HttpError(404, '站点目录不存在', 'SITE_PATH_MISSING'); }
  let stat;
  try { stat = await fsp.stat(real); } catch { throw new HttpError(404, '站点目录不存在', 'SITE_PATH_MISSING'); }
  if (!stat.isDirectory()) throw new HttpError(400, '站点路径不是目录', 'SITE_PATH_INVALID');
  return real;
}

/**
 * 安全解析站点内相对路径：
 *  - realpath 校验根目录；逐级 lstat，任一级为符号链接/junction 立即拒绝；
 *  - 最终真实路径必须落在站点真实根内；
 *  - 不跟随重解析点；不存在的尾段返回 exists:false（不创建任何目录）。
 */
export async function resolveSafePath(sitePath, rel, options = {}) {
  const { mustExist = false, allowDirectory = false } = options;
  const normalized = normalizeRel(rel);
  const rootReal = await resolveSiteRoot(sitePath);
  const segments = normalized.split('/');
  let cur = rootReal;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const next = path.join(cur, seg);
    let st = null;
    try { st = await fsp.lstat(next); } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
    }
    const isLast = i === segments.length - 1;
    if (!st) {
      if (mustExist) throw new HttpError(404, '文件不存在', 'FILE_NOT_FOUND');
      const abs = path.join(next, ...segments.slice(i + 1));
      return {
        rel: normalized, abs, rootReal, exists: false, real: null,
        isDirectory: false, missingParent: !isLast,
      };
    }
    if (st.isSymbolicLink()) {
      throw new HttpError(403, '不接受符号链接或目录联接', 'PATH_SYMLINK');
    }
    if (!isLast) {
      if (!st.isDirectory()) throw new HttpError(400, '父路径不是目录', 'PATH_INVALID');
      cur = next;
      continue;
    }
    if (st.isDirectory() && !allowDirectory) {
      throw new HttpError(400, '目标是目录而不是文件', 'PATH_IS_DIRECTORY');
    }
    if (!st.isDirectory() && !st.isFile()) {
      throw new HttpError(403, '目标不是普通文件', 'PATH_FORBIDDEN');
    }
    let real;
    try { real = fs.realpathSync.native(next); } catch { throw new HttpError(404, '文件不存在', 'FILE_NOT_FOUND'); }
    if (!isPathInsideReal(real, rootReal)) throw new HttpError(403, '路径越界', 'PATH_FORBIDDEN');
    return { rel: normalized, abs: next, rootReal, exists: true, real, isDirectory: st.isDirectory() };
  }
  throw new HttpError(400, '路径不合法', 'PATH_INVALID');
}

/** 校验新建文件的父目录存在、为真实目录且在站点内（不创建缺失父目录） */
export async function ensureSafeParent(sitePath, rel) {
  const normalized = normalizeRel(rel);
  const dirRel = path.posix.dirname(normalized);
  if (!dirRel || dirRel === '.') return resolveSiteRoot(sitePath);
  let parent;
  try {
    parent = await resolveSafePath(sitePath, dirRel, { mustExist: true, allowDirectory: true });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) {
      throw new HttpError(404, '父目录不存在', 'PARENT_NOT_FOUND');
    }
    throw e;
  }
  if (!parent.exists || !parent.isDirectory) throw new HttpError(404, '父目录不存在', 'PARENT_NOT_FOUND');
  return parent.real;
}

export async function computeFileState(abs) {
  try {
    const buffer = await fsp.readFile(abs);
    return { exists: true, buffer, sha256: sha256(buffer), size: buffer.length };
  } catch (e) {
    if (e?.code === 'ENOENT') return { exists: false, buffer: null, sha256: null, size: 0 };
    throw e;
  }
}

export async function fireFailpoint(failpoint, event, info = {}) {
  if (!failpoint) return;
  if (typeof failpoint === 'function') { await failpoint(event, info); return; }
  if (typeof failpoint === 'object' && typeof failpoint[event] === 'function') {
    await failpoint[event](info);
  }
}

/* ------------------------------------------------------------------ */
/* 数据目录 / journal                                                  */
/* ------------------------------------------------------------------ */

export function pageEditorHome(homeDir) {
  return path.join(homeDir || HOME_DIR, 'page-editor');
}

export function siteDataDir(siteId, options = {}) {
  const id = assertSiteId(siteId);
  const home = options.homeDir || HOME_DIR;
  return path.join(pageEditorHome(home), 'sites', id);
}

export function journalFile(siteId, options = {}) {
  return path.join(siteDataDir(siteId, options), 'journal.json');
}

export async function ensureDataDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { await fsp.chmod(dir, 0o700); } catch { /* ignore */ }
  }
}

export async function writeJournal(siteId, journal, options = {}) {
  const file = journalFile(siteId, options);
  await ensureDataDir(path.dirname(file));
  await atomicWriteFile(file, `${JSON.stringify(journal, null, 2)}\n`, 0o600, { tmpPrefix: TMP_PREFIX });
}

export async function readJournal(siteId, options = {}) {
  const file = journalFile(siteId, options);
  let raw;
  try { raw = await fsp.readFile(file, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
    return parsed;
  } catch {
    throw new HttpError(409, '写前日志 journal.json 损坏，请人工检查数据目录', 'JOURNAL_CORRUPT');
  }
}

export async function removeJournal(siteId, options = {}) {
  try { await fsp.rm(journalFile(siteId, options), { force: true }); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* 幂等缓存                                                            */
/* ------------------------------------------------------------------ */

export function createIdempotencyCache(options = {}) {
  const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : 10 * 60 * 1000;
  const max = Number(options.max) > 0 ? Number(options.max) : 100;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const done = new Map();
  const inFlight = new Set();

  const prune = () => {
    const ts = now();
    for (const [key, entry] of done) {
      if (entry.expiresAt <= ts) done.delete(key);
    }
    while (done.size > max) {
      const oldestKey = done.keys().next().value;
      if (oldestKey === undefined) break;
      done.delete(oldestKey);
    }
  };

  return {
    begin(key) {
      prune();
      if (inFlight.has(key)) {
        throw new HttpError(409, '相同 requestId 的请求正在处理中，请稍后重试', 'IN_PROGRESS');
      }
      const cached = done.get(key);
      if (cached && cached.expiresAt > now()) return { hit: true, result: cached.result };
      if (cached) done.delete(key);
      inFlight.add(key);
      return {
        hit: false,
        finish(result) {
          inFlight.delete(key);
          done.delete(key);
          done.set(key, { result, expiresAt: now() + ttlMs });
          prune();
          return result;
        },
        abort() { inFlight.delete(key); },
      };
    },
    _done: done,
    _inFlight: inFlight,
  };
}

export const defaultIdempotency = createIdempotencyCache();

/* ------------------------------------------------------------------ */
/* 写锁 + 租约入口                                                     */
/* ------------------------------------------------------------------ */

/**
 * 保存/回滚/模板应用共用的写入口：先校验 lockId 为当前有效写锁（否则 409 LOCK_LOST），
 * 再同步获取站点租约（否则 409 SITE_BUSY）。返回 { token, release() }。
 */
export function beginWrite(options = {}) {
  const { siteId, lockId, label = '保存', lockCheck = null, lease = null } = options;
  if (lockCheck) {
    lockCheck(siteId, lockId);
    const leaseApi = lease || { acquire: acquireSiteLease, release: releaseSiteLease };
    const token = leaseApi.acquire(siteId, label);
    let released = false;
    return {
      token,
      release() {
        if (released) return;
        released = true;
        try { leaseApi.release(siteId, token); } catch { /* ignore */ }
      },
    };
  }
  return beginWriteSession(siteId, lockId, label, { lease: lease || undefined });
}

/* ------------------------------------------------------------------ */
/* 带 journal/补偿的原子写事务                                          */
/* ------------------------------------------------------------------ */

function conflictError(rel, baseline, current) {
  const reason = current.exists
    ? (baseline.exists ? 'modified' : 'created')
    : (baseline.exists ? 'deleted' : 'missing');
  return new HttpError(409, '文件在写入前被外部修改，已中止并回滚', 'CONFLICT', {
    conflicts: [{
      rel,
      reason,
      baselineSha: baseline.exists ? baseline.sha256 : null,
      disk: {
        exists: current.exists,
        sha256: current.exists ? current.sha256 : null,
        size: current.exists ? current.size : 0,
        mtimeMs: current.mtimeMs ?? null,
      },
    }],
    diskTime: new Date().toISOString(),
  });
}

/**
 * 执行一组文件写入/删除：
 *  - items: [{ rel, abs, action:'write'|'delete', oldExists, oldContent, oldSha256, oldSize, newContent, newSha256 }]
 *  - 写 journal(phase=writing) → 逐项“写前哈希复核 + 原子写 + 回读校验” → journal committed 并移除
 *  - 任一步失败：按 journal/内存记录补偿已写项（恢复旧内容/删除新建文件），标记 aborted 后移除；
 *    补偿失败则保留 journal(recovery-required) 供启动恢复。
 *  - failpoint(event, info) 可注入故障（测试用）：journal:beforeWrite / journal:afterWrite /
 *    write:before / write:beforeWrite / write:afterWrite / write:afterVerify / commit:after /
 *    compensate:before / compensate:after
 */
export async function executeJournaledWrite({
  siteId, homeDir, journal, items, failpoint = null, verifyParent = null,
}) {
  const dataOpts = { homeDir };
  const nowIso = () => new Date().toISOString();
  const record = {
    version: 1,
    opId: randomId('op_'),
    siteId,
    kind: journal?.kind || 'save',
    requestId: journal?.requestId || '',
    snapshotId: journal?.snapshotId || null,
    phase: 'writing',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    note: journal?.note || '',
    files: items.map((item) => ({
      rel: item.rel,
      action: item.action,
      existed: Boolean(item.oldExists),
      oldSha256: item.oldSha256 ?? null,
      oldSize: item.oldSize ?? 0,
      newSha256: item.newSha256 ?? null,
      newSize: item.newContent ? item.newContent.length : 0,
    })),
  };
  const writeOptions = { retries: 3, preserveMode: true, tmpPrefix: TMP_PREFIX };

  const applied = [];

  const compensate = async (originalError) => {
    const compensationErrors = [];
    try { await fireFailpoint(failpoint, 'compensate:before', { applied: applied.map((i) => i.rel), error: originalError?.message }); } catch { /* 不允许故障注入跳过补偿 */ }
    for (const item of [...applied].reverse()) {
      try {
        if (item.action === 'delete') {
          if (item.oldExists) await atomicWriteFile(item.abs, item.oldContent, 0o644, writeOptions);
        } else if (item.oldExists) {
          await atomicWriteFile(item.abs, item.oldContent, 0o644, writeOptions);
        } else {
          await fsp.rm(item.abs, { force: true });
        }
      } catch (e) {
        compensationErrors.push({ rel: item.rel, message: e?.message || String(e) });
      }
    }
    try {
      record.phase = compensationErrors.length ? 'recovery-required' : 'aborted';
      record.updatedAt = nowIso();
      if (compensationErrors.length) record.compensationErrors = compensationErrors;
      await writeJournal(siteId, record, dataOpts);
      if (!compensationErrors.length) await removeJournal(siteId, dataOpts);
    } catch { /* 保留 journal 供恢复 */ }
    try { await fireFailpoint(failpoint, 'compensate:after', { compensationErrors }); } catch { /* ignore */ }
  };

  try {
    await fireFailpoint(failpoint, 'journal:beforeWrite', { phase: 'writing' });
    await writeJournal(siteId, record, dataOpts);
    await fireFailpoint(failpoint, 'journal:afterWrite', { phase: 'writing' });

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      await fireFailpoint(failpoint, 'write:before', { rel: item.rel, action: item.action, index });
      // 写前再次复核磁盘状态（缩小“哈希检查 → rename”窗口）
      let current;
      try {
        current = await computeFileState(item.abs);
      } catch {
        current = { exists: false, sha256: null, size: 0 };
      }
      if (Boolean(current.exists) !== Boolean(item.oldExists)
        || (item.oldExists && current.sha256 !== item.oldSha256)) {
        throw conflictError(item.rel, { exists: Boolean(item.oldExists), sha256: item.oldSha256 ?? null }, current);
      }
      await fireFailpoint(failpoint, 'write:beforeWrite', { rel: item.rel, action: item.action, index });
      if (item.action === 'write') {
        if (verifyParent) await verifyParent(item.rel);
        await atomicWriteFile(item.abs, item.newContent, 0o644, writeOptions);
      } else if (item.action === 'delete') {
        await fsp.rm(item.abs, { force: true });
      } else {
        throw new Error(`未知的写操作：${item.action}`);
      }
      // 写入/删除动作一旦发生就登记，确保后续任何故障（回读、failpoint）都能补偿当前项
      applied.push(item);
      await fireFailpoint(failpoint, 'write:afterWrite', { rel: item.rel, action: item.action, index });
      if (item.action === 'write') {
        let back;
        try { back = await fsp.readFile(item.abs); } catch { back = null; }
        if (!back || sha256(back) !== item.newSha256) {
          const err = new Error('写入后回读校验失败');
          err.code = 'READBACK_MISMATCH';
          throw err;
        }
      } else if (fs.existsSync(item.abs)) {
        const err = new Error('删除后文件仍存在');
        err.code = 'DELETE_VERIFY_FAILED';
        throw err;
      }
      await fireFailpoint(failpoint, 'write:afterVerify', { rel: item.rel, action: item.action, index });
    }
  } catch (error) {
    await compensate(error);
    throw error;
  }

  // 全部写入并回读通过：标记 committed 后移除 journal
  record.phase = 'committed';
  record.updatedAt = nowIso();
  await writeJournal(siteId, record, dataOpts);
  await fireFailpoint(failpoint, 'commit:after', { phase: 'committed' });
  await removeJournal(siteId, dataOpts);
  return { opId: record.opId, files: record.files };
}

/* ------------------------------------------------------------------ */
/* 启动恢复                                                            */
/* ------------------------------------------------------------------ */

async function cleanupTmpFiles(dir) {
  let removed = 0;
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.startsWith(TMP_PREFIX)) continue;
      try { await fsp.rm(path.join(dir, entry.name), { force: true }); removed += 1; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return removed;
}

/**
 * 崩溃恢复单个站点的 journal.json：
 *  - phase='writing' 时逐文件比较当前磁盘与 journal 中的新/旧哈希；
 *    全部新内容 → 视为已提交（移除 journal）；全部旧内容/不存在 → 视为未发生（移除 journal）；
 *    混合/陌生内容 → 不自动覆盖，保留 journal 与快照并返回警告。
 */
export async function recoverSiteJournal(siteId, sitePath, options = {}) {
  const dataOpts = { homeDir: options.homeDir };
  let journal;
  try {
    journal = await readJournal(siteId, dataOpts);
  } catch (e) {
    return { status: 'corrupt', warnings: [{ code: 'JOURNAL_CORRUPT', message: e?.message || 'journal 损坏' }], journal: null };
  }
  if (!journal) return { status: 'none', journal: null, warnings: [] };
  if (journal.phase === 'committed') {
    await removeJournal(siteId, dataOpts);
    return { status: 'committed', journal, warnings: [] };
  }
  if (journal.phase === 'aborted') {
    await removeJournal(siteId, dataOpts);
    return { status: 'rolled-back', journal, warnings: [] };
  }
  const files = Array.isArray(journal.files) ? journal.files : [];
  let allNew = files.length > 0;
  let allOld = files.length > 0;
  const mixed = [];
  const tmpDirs = new Set();
  if (sitePath) tmpDirs.add(sitePath);
  for (const file of files) {
    const rel = file.rel;
    let exists = false;
    let hash = null;
    if (sitePath && isSafeRelativeRel(rel)) {
      try {
        const resolved = await resolveSafePath(sitePath, rel);
        if (resolved.exists) {
          const st = await computeFileState(resolved.abs);
          exists = st.exists;
          hash = st.sha256;
          tmpDirs.add(path.dirname(resolved.abs));
        } else {
          tmpDirs.add(path.dirname(resolved.abs));
        }
      } catch { exists = false; hash = null; }
    }
    const isNew = file.action === 'delete'
      ? !exists
      : (exists && hash === file.newSha256);
    const isOld = file.existed
      ? (exists && hash === file.oldSha256)
      : !exists;
    if (!isNew) allNew = false;
    if (!isOld) allOld = false;
    if (!isNew && !isOld) mixed.push(rel);
  }
  let tmpRemoved = 0;
  for (const dir of tmpDirs) tmpRemoved += await cleanupTmpFiles(dir);

  if (allNew) {
    await removeJournal(siteId, dataOpts);
    return { status: 'committed', journal, warnings: [], tmpRemoved };
  }
  if (allOld) {
    await removeJournal(siteId, dataOpts);
    return { status: 'rolled-back', journal, warnings: [], tmpRemoved };
  }
  return {
    status: 'recovery-required',
    journal,
    mixed,
    tmpRemoved,
    warnings: [{
      code: 'JOURNAL_RECOVERY_REQUIRED',
      siteId,
      snapshotId: journal.snapshotId || null,
      mixed,
      message: `检测到上次写入未完成且磁盘内容混杂（${mixed.join('、') || '未知'}）；未自动覆盖，请选择恢复到快照或忽略`,
    }],
  };
}

/** 启动时扫描所有已知站点的 journal.json（无 journal 时无任何写入/定时器） */
export async function recoverJournals(sites, options = {}) {
  const reports = [];
  for (const site of sites || []) {
    if (!site?.id) continue;
    try {
      const report = await recoverSiteJournal(site.id, site.path, options);
      if (report.status !== 'none') reports.push({ siteId: site.id, ...report });
    } catch (e) {
      reports.push({ siteId: site.id, status: 'error', error: e?.message || String(e), warnings: [] });
    }
  }
  return reports;
}

/** 测试/诊断辅助：清理指定目录下遗留的 .sf-tmp-* 临时文件 */
export async function cleanupTmpFilesForTest(dir) {
  return cleanupTmpFiles(dir);
}
