/**
 * T5-B 工作区独立依赖准备：
 *  - depsKey = sha256(工作区 package.json + 锁文件内容 + 包管理器 + platform + lockfileVersion)
 *  - 构建前显式依赖预检（node_modules 必须是真实目录、非符号链接/目录联接、非悬挂、
 *    .bin 与构建所需核心包/关键 bin 可读）；不通过直接 DEPS_UNAVAILABLE，不靠构建失败发现
 *  - 安装只在 workspace 内（cwd=workspaceRoot）执行；绝不在站点目录安装、绝不 junction 站点依赖
 *  - 安装失败保留工作区以便重试，并在 deps.json 记录失败状态
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { HttpError, isoNow, sha256, atomicWriteFile, isPathInsideReal } from '../../util.mjs';
import { jobStep, jobInfo, jobOk, jobError } from '../../jobs.mjs';
import { packageManagerBinary, installCommand, execLogged } from '../../build.mjs';
import { previewPaths } from './workspace.mjs';
import { ensureDataDir } from '../tx.mjs';

export const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
export const DEPS_HINT = '请重试准备预览依赖，或回到 SiteForge 构建/部署；页面编辑器不会写入站点的 node_modules / package.json / 锁文件';

const LOCKFILE_NAMES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const CORE_BIN_BY_PACKAGE = {
  astro: 'astro',
  vite: 'vite',
  vitepress: 'vitepress',
  hexo: 'hexo',
  gatsby: 'gatsby',
  '@docusaurus/core': 'docusaurus',
  vuepress: 'vuepress',
  next: 'next',
  nuxt: 'nuxt',
  '@sveltejs/kit': 'svelte-kit',
};

function readMaybe(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/**
 * depsKey = sha256(工作区 package.json 内容 + 锁文件内容 + 包管理器 + platform + lockfileVersion)。
 * 注意：T5-B 安装可能在工作区生成/更新锁文件；成功安装后会用同一函数重算并记录 depsKey，
 * 从而后续预览稳定复用（不因工作区安装产物变化反复重装）。
 */
export function computeDepsKey({ workspaceRoot, packageManager = 'npm', platform = process.platform } = {}) {
  if (!workspaceRoot) throw new Error('computeDepsKey 需要 workspaceRoot');
  const root = path.resolve(String(workspaceRoot));
  const packageJson = readMaybe(path.join(root, 'package.json'));
  let lockName = '';
  let lockContent = '';
  for (const name of LOCKFILE_NAMES) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) {
      lockName = name;
      lockContent = readMaybe(file);
      break;
    }
  }
  let lockfileVersion = null;
  if (lockName === 'package-lock.json' && lockContent) {
    try {
      const parsed = JSON.parse(lockContent);
      if (parsed && parsed.lockfileVersion !== undefined && parsed.lockfileVersion !== null) {
        lockfileVersion = parsed.lockfileVersion;
      }
    } catch { /* 非 JSON 锁文件不影响 key 计算 */ }
  }
  const material = JSON.stringify({
    version: 1,
    packageManager: String(packageManager || 'npm'),
    platform: String(platform || process.platform),
    packageJsonSha256: sha256(packageJson),
    lockfile: lockName,
    lockfileSha256: sha256(lockContent),
    lockfileVersion,
  });
  return sha256(material);
}

/* ------------------------------------------------------------------ */
/* deps.json 记录                                                      */
/* ------------------------------------------------------------------ */

export async function readDepsRecord(siteId, { homeDir } = {}) {
  const { depsFile } = previewPaths(siteId, { homeDir });
  let raw;
  try { raw = await fsp.readFile(depsFile, 'utf8'); } catch { return null; }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function writeDepsRecord(siteId, record, { homeDir } = {}) {
  const paths = previewPaths(siteId, { homeDir });
  await ensureDataDir(paths.previewDir);
  await atomicWriteFile(paths.depsFile, `${JSON.stringify(record, null, 2)}\n`, 0o600, { tmpPrefix: '.sf-tmp-' });
  return record;
}

/* ------------------------------------------------------------------ */
/* 依赖预检                                                            */
/* ------------------------------------------------------------------ */

function failPreflight(reason, message, extra = {}) {
  return {
    ok: false,
    code: 'DEPS_UNAVAILABLE',
    reason,
    message,
    fatal: Boolean(extra.fatal),
    ...extra,
  };
}

/** realpath 必须严格位于工作区 realpath 内（不允许等于工作区根，也不允许指向工作区外/站点/外部目录） */
function isWithinWorkspace(realPath, rootReal) {
  if (!realPath || !rootReal) return false;
  if (!isPathInsideReal(realPath, rootReal)) return false;
  const norm = (p) => {
    let out = path.resolve(String(p));
    if (process.platform === 'win32') out = out.toLowerCase();
    return out;
  };
  return norm(realPath) !== norm(rootReal);
}

/**
 * 工作区根入口防护：lstat 工作区根及其父链（标准布局含 previewDir/siteDataDir）：
 *  - 根/父级是符号链接或 junction → 不跟随，返回 symlinkPath 供调用方只 unlink 链接自身；
 *  - 根必须为真实目录，且 realpath 严格位于预期 preview 父目录 realpath 内。
 */
function inspectWorkspaceRootChain(workspaceRoot) {
  const root = path.resolve(String(workspaceRoot));
  const inspectPath = (target, isRoot) => {
    let st;
    try {
      st = fs.lstatSync(target);
    } catch (e) {
      if (e?.code === 'ENOENT') return { ok: true, missing: true };
      return { ok: false, reason: 'WORKSPACE_UNREADABLE', message: `预览工作区${isRoot ? '根目录' : '父目录'}无法检查：${target}` };
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        reason: isRoot ? 'WORKSPACE_ROOT_SYMLINK' : 'WORKSPACE_PARENT_SYMLINK',
        symlinkPath: target,
        rootLink: isRoot,
        message: `预览工作区${isRoot ? '根目录' : '父目录'}是符号链接或目录联接（拒绝，不跟随）：${target}`,
      };
    }
    if (!st.isDirectory()) {
      return {
        ok: false,
        reason: isRoot ? 'WORKSPACE_ROOT_NOT_DIRECTORY' : 'WORKSPACE_PARENT_NOT_DIRECTORY',
        message: `预览工作区${isRoot ? '根目录' : '父路径'}不是目录：${target}`,
      };
    }
    return { ok: true };
  };
  const rootInfo = inspectPath(root, true);
  if (!rootInfo.ok) return rootInfo;
  if (rootInfo.missing) return { ok: true, missing: true, root };
  const parent = path.dirname(root);
  const parentInfo = inspectPath(parent, false);
  if (!parentInfo.ok) return parentInfo;
  if (parentInfo.missing) return { ok: false, reason: 'WORKSPACE_PARENT_MISSING', message: '预览工作区父目录不存在' };
  // 标准布局：<siteDataDir>/preview/workspace → 继续检查 previewDir 与 siteDataDir
  let previewDir = parent;
  if (path.basename(parent).toLowerCase() === 'preview') {
    const siteDir = path.dirname(parent);
    const siteInfo = inspectPath(siteDir, false);
    if (!siteInfo.ok) return siteInfo;
    if (!siteInfo.missing) {
      let previewReal;
      let siteReal;
      try {
        previewReal = fs.realpathSync.native(parent);
        siteReal = fs.realpathSync.native(siteDir);
      } catch {
        return { ok: false, reason: 'WORKSPACE_UNRESOLVABLE', message: '预览目录路径无法解析' };
      }
      if (!isWithinWorkspace(previewReal, siteReal)) {
        return { ok: false, reason: 'WORKSPACE_OUTSIDE_PREVIEW_DIR', message: '预览目录 realpath 不在站点数据目录内（拒绝）' };
      }
    }
  }
  let rootReal;
  let parentReal;
  try {
    rootReal = fs.realpathSync.native(root);
    parentReal = fs.realpathSync.native(previewDir);
  } catch {
    return { ok: false, reason: 'WORKSPACE_UNRESOLVABLE', message: '预览工作区路径无法解析' };
  }
  // 严格位于预期 preview 父目录 realpath 内（不等于父目录，不落到外部）
  if (!isWithinWorkspace(rootReal, parentReal)) {
    return { ok: false, reason: 'WORKSPACE_OUTSIDE_PREVIEW_DIR', message: '预览工作区 realpath 不在预期 preview 目录内（拒绝）' };
  }
  return { ok: true, root, rootReal, parentReal };
}

function requiredBinEntries({ site, pkg }) {
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const buildCmd = String(site?.buildCmd || '');
  const map = new Map(); // bin -> { bin, pkg }
  for (const [pkgName, bin] of Object.entries(CORE_BIN_BY_PACKAGE)) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9_-])${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_-]|$)`);
    if (pattern.test(buildCmd) || Object.prototype.hasOwnProperty.call(deps, pkgName)) {
      map.set(bin, { bin, pkg: Object.prototype.hasOwnProperty.call(deps, pkgName) ? pkgName : null });
    }
  }
  return [...map.values()];
}

function requiredCorePackages(pkg) {
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  return Object.keys(CORE_BIN_BY_PACKAGE).filter((name) => Object.prototype.hasOwnProperty.call(deps, name));
}

function hasReadableBin(binDir, name, rootReal) {
  const candidates = [name, `${name}.cmd`, `${name}.ps1`, `${name}.exe`];
  for (const candidate of candidates) {
    const abs = path.join(binDir, candidate);
    let lst;
    try {
      lst = fs.lstatSync(abs);
      if (lst.isDirectory() && !lst.isSymbolicLink()) continue;
    } catch { continue; }
    let real;
    try {
      real = fs.realpathSync.native(abs);
    } catch { continue; /* 悬挂链接/损坏视为不可读，尝试下一个候选 */ }
    // .bin 候选的 realpath 必须位于工作区 realpath 内（拒绝指向站点/外部的链接或 junction）
    if (!isWithinWorkspace(real, rootReal)) {
      return { ok: false, outside: true, candidate, target: real };
    }
    try {
      const st = fs.statSync(real);
      if (!st.isFile()) continue;
      fs.accessSync(real, fs.constants.R_OK);
      return { ok: true, candidate };
    } catch { /* 尝试下一个候选（悬挂链接/缺失都算不可读） */ }
  }
  return { ok: false, outside: false };
}

/**
 * 依赖预检（只读）。返回：
 *  - { ok:true, skipped:true, reason:'NO_PACKAGE_JSON'|'NO_DEPENDENCIES' }
 *  - { ok:true, bins, packages }
 *  - { ok:false, code:'DEPS_UNAVAILABLE', reason, message, fatal? }
 * fatal=true 表示工作区 node_modules 结构异常（链接/悬挂/非目录/越界），不得尝试安装。
 */
export function preflightDependencies({ workspaceRoot, site = null } = {}) {
  if (!workspaceRoot) return failPreflight('INVALID_ARGUMENT', '缺少工作区目录', { fatal: true });
  const rootChain = inspectWorkspaceRootChain(workspaceRoot);
  if (!rootChain.ok) {
    return {
      ok: false,
      code: 'WORKSPACE_UNSAFE',
      reason: rootChain.reason,
      message: rootChain.message,
      fatal: true,
    };
  }
  if (rootChain.missing) return { ok: true, skipped: true, reason: 'NO_PACKAGE_JSON' };
  const root = path.resolve(String(workspaceRoot));
  const pkgFile = path.join(root, 'package.json');
  if (!fs.existsSync(pkgFile)) {
    return { ok: true, skipped: true, reason: 'NO_PACKAGE_JSON' };
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  } catch {
    return failPreflight('PACKAGE_JSON_INVALID', '工作区 package.json 不是合法 JSON，无法准备预览依赖', { fatal: true });
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return failPreflight('PACKAGE_JSON_INVALID', '工作区 package.json 不是对象，无法准备预览依赖', { fatal: true });
  }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const binEntries = requiredBinEntries({ site, pkg });
  if (Object.keys(deps).length === 0 && binEntries.length === 0) {
    return { ok: true, skipped: true, reason: 'NO_DEPENDENCIES' };
  }
  const nodeModules = path.join(root, 'node_modules');
  let nmStat = null;
  try { nmStat = fs.lstatSync(nodeModules); } catch { /* missing */ }
  if (!nmStat) {
    return failPreflight('NODE_MODULES_MISSING', '工作区缺少 node_modules（预览依赖尚未准备）');
  }
  if (nmStat.isSymbolicLink()) {
    return failPreflight('NODE_MODULES_SYMLINK', '工作区 node_modules 是符号链接或目录联接（拒绝，不跟随到站点依赖）', { fatal: true });
  }
  if (!nmStat.isDirectory()) {
    return failPreflight('NODE_MODULES_NOT_DIRECTORY', '工作区 node_modules 不是目录', { fatal: true });
  }
  let nmReal;
  try { nmReal = fs.realpathSync.native(nodeModules); } catch {
    return failPreflight('NODE_MODULES_DANGLING', '工作区 node_modules 无法解析（悬挂链接或路径损坏）', { fatal: true });
  }
  let rootReal;
  try { rootReal = fs.realpathSync.native(root); } catch {
    return failPreflight('WORKSPACE_UNRESOLVABLE', '工作区目录无法解析', { fatal: true });
  }
  if (!isWithinWorkspace(nmReal, rootReal)) {
    return failPreflight('NODE_MODULES_OUTSIDE_WORKSPACE', '工作区 node_modules 指向工作区之外（拒绝）', { fatal: true });
  }
  try { fs.accessSync(nodeModules, fs.constants.R_OK | fs.constants.X_OK); } catch {
    return failPreflight('NODE_MODULES_UNREADABLE', '工作区 node_modules 不可读');
  }
  const binDir = path.join(nodeModules, '.bin');
  let binStat = null;
  try { binStat = fs.lstatSync(binDir); } catch { /* missing */ }
  if (!binStat) return failPreflight('BIN_DIR_MISSING', '工作区缺少 node_modules/.bin（依赖未完整安装）');
  if (binStat.isSymbolicLink()) {
    return failPreflight('BIN_DIR_SYMLINK', '工作区 node_modules/.bin 是符号链接或目录联接（拒绝）', { fatal: true });
  }
  if (!binStat.isDirectory()) {
    return failPreflight('BIN_DIR_MISSING', '工作区 node_modules/.bin 不是目录');
  }
  try { fs.accessSync(binDir, fs.constants.R_OK | fs.constants.X_OK); } catch {
    return failPreflight('BIN_DIR_UNREADABLE', '工作区 node_modules/.bin 不可读');
  }
  let binReal;
  try { binReal = fs.realpathSync.native(binDir); } catch {
    return failPreflight('BIN_DIR_UNREADABLE', '工作区 node_modules/.bin 无法解析（悬挂链接或路径损坏）', { fatal: true });
  }
  if (!isWithinWorkspace(binReal, rootReal)) {
    return failPreflight('DEPS_LINK_OUTSIDE_WORKSPACE', '工作区 node_modules/.bin 指向工作区之外（拒绝，不安装）', {
      fatal: true, reason: 'DEPS_LINK_OUTSIDE_WORKSPACE',
    });
  }
  const corePackages = requiredCorePackages(pkg);
  for (const dep of corePackages) {
    const pkgDir = path.join(nodeModules, ...dep.split('/'));
    let dirStat = null;
    try { dirStat = fs.lstatSync(pkgDir); } catch (e) {
      if (e?.code !== 'ENOENT') {
        return failPreflight('PACKAGE_UNREADABLE', `核心依赖包 ${dep} 的目录无法读取（${e?.code || 'ERROR'}）`, { fatal: true, pkg: dep });
      }
    }
    if (dirStat) {
      let dirReal;
      try { dirReal = fs.realpathSync.native(pkgDir); } catch {
        return failPreflight('DEPS_LINK_OUTSIDE_WORKSPACE', `核心依赖包 ${dep} 的目录无法解析（悬挂链接或路径损坏），拒绝安装`, {
          fatal: true, pkg: dep, reason: 'DEPS_LINK_OUTSIDE_WORKSPACE',
        });
      }
      if (!isWithinWorkspace(dirReal, rootReal)) {
        return failPreflight('DEPS_LINK_OUTSIDE_WORKSPACE', `核心依赖包 ${dep} 的目录指向工作区之外（拒绝，不安装）`, {
          fatal: true, pkg: dep, reason: 'DEPS_LINK_OUTSIDE_WORKSPACE',
        });
      }
    }
    const pkgJson = path.join(pkgDir, 'package.json');
    let pkgReal = null;
    try {
      const st = fs.statSync(pkgJson);
      if (!st.isFile()) throw new Error('not file');
      fs.accessSync(pkgJson, fs.constants.R_OK);
      pkgReal = fs.realpathSync.native(pkgJson);
    } catch {
      return failPreflight('PACKAGE_MISSING', `工作区缺少核心依赖包 ${dep}（node_modules/${dep}/package.json 不可读）`, { pkg: dep });
    }
    if (!isWithinWorkspace(pkgReal, rootReal)) {
      return failPreflight('DEPS_LINK_OUTSIDE_WORKSPACE', `核心依赖包 ${dep} 的 package.json 指向工作区之外（拒绝，不安装）`, {
        fatal: true, pkg: dep, reason: 'DEPS_LINK_OUTSIDE_WORKSPACE',
      });
    }
  }
  for (const entry of binEntries) {
    const checked = hasReadableBin(binDir, entry.bin, rootReal);
    if (checked.outside) {
      return failPreflight('DEPS_LINK_OUTSIDE_WORKSPACE', `工作区可执行文件 node_modules/.bin/${entry.bin} 指向工作区之外（拒绝，不安装）`, {
        fatal: true, bin: entry.bin, pkg: entry.pkg, reason: 'DEPS_LINK_OUTSIDE_WORKSPACE',
      });
    }
    if (!checked.ok) {
      return failPreflight('BIN_NOT_READABLE', `工作区缺少可读的可执行文件 node_modules/.bin/${entry.bin}`, { bin: entry.bin, pkg: entry.pkg });
    }
  }
  return { ok: true, bins: binEntries.map((e) => e.bin), packages: corePackages };
}

/* ------------------------------------------------------------------ */
/* 依赖准备（T5-B）                                                    */
/* ------------------------------------------------------------------ */

function depsErrorFromPreflight(pre, manager = 'npm') {
  const reasonText = pre.reason ? `[${pre.reason}] ` : '';
  return new HttpError(409, `预览工作区的依赖未准备成功（DEPS_UNAVAILABLE）：${reasonText}${pre.message || '依赖不可用'}。包管理器：${manager}；${DEPS_HINT}`, 'DEPS_UNAVAILABLE', {
    reason: pre.reason || 'DEPS_UNAVAILABLE',
    manager,
    detail: pre.message || '',
  });
}

function depsError(message, { reason = 'INSTALL_FAILED', manager = 'npm' } = {}) {
  return new HttpError(409, `预览工作区的依赖未准备成功（DEPS_UNAVAILABLE）：${message}。包管理器：${manager}；${DEPS_HINT}`, 'DEPS_UNAVAILABLE', {
    reason,
    manager,
  });
}

function canceledError() {
  const err = new Error('预览构建已取消');
  err.code = 'CANCELED';
  return err;
}

async function defaultRunInstall({ manager, workspaceRoot, job, signal }) {
  const pmBin = packageManagerBinary(manager);
  if (!pmBin) {
    throw depsError(`未找到包管理器 ${manager}，请先安装 Node.js 与 ${manager}`, { reason: 'PACKAGE_MANAGER_NOT_FOUND', manager });
  }
  const command = installCommand(manager, workspaceRoot);
  const result = await execLogged(job, command, {
    cwd: workspaceRoot,
    timeoutMs: INSTALL_TIMEOUT_MS,
    label: '[预览] 安装工作区依赖',
    extraEnv: { npm_config_yes: 'true' },
    signal,
  });
  if (result.canceled || signal?.aborted) throw canceledError();
  if (result.code !== 0) {
    throw depsError(`依赖安装失败（退出码 ${result.code}），请检查网络或包管理器配置`, { reason: 'INSTALL_FAILED', manager });
  }
  return result;
}

/**
 * 准备预览工作区依赖（T5-B）：
 *  - 无 package.json 或 package.json 无依赖且无需关键 bin → 跳过；
 *  - node_modules 链接/悬挂/非目录/越界 → 直接 DEPS_UNAVAILABLE（不跟随、不安装）；
 *  - deps.json.ok && depsKey 相同 && 预检通过 → 复用，不安装；
 *  - 否则仅在 workspace 内安装；失败记录 deps.json(ok:false) 并保留工作区；成功后预检并记录。
 * options.runInstall 可注入（测试用），默认使用工作区 cwd 执行包管理器安装命令。
 */
export async function prepareDependencies(options = {}) {
  const { site, homeDir, job = null, signal = null, runInstall = null } = options;
  const siteId = site?.id;
  const manager = String(site?.packageManager || 'npm');
  if (!siteId) throw new HttpError(400, '缺少站点标识', 'SITE_REQUIRED');
  const workspaceRoot = options.workspaceRoot || previewPaths(siteId, { homeDir }).workspaceDir;
  const dataOpts = { homeDir };

  // 入口先校验工作区根/父链：根或父级为 symlink/junction 时只 unlink 链接自身，绝不跟随/安装
  const rootChain = inspectWorkspaceRootChain(workspaceRoot);
  if (!rootChain.ok) {
    if (rootChain.symlinkPath) {
      try { await fsp.unlink(rootChain.symlinkPath); } catch { /* ignore */ }
    }
    throw new HttpError(403, `预览工作区目录异常（WORKSPACE_UNSAFE：${rootChain.reason}）：${rootChain.message}。拒绝准备依赖/安装`, 'WORKSPACE_UNSAFE', {
      reason: rootChain.reason,
    });
  }

  const pre = preflightDependencies({ workspaceRoot, site });
  if (pre.ok && pre.skipped) {
    if (job) jobInfo(job, `[预览] 无需依赖准备（${pre.reason === 'NO_PACKAGE_JSON' ? '未找到 package.json' : 'package.json 未声明依赖'}）`);
    return { ok: true, skipped: true, reason: pre.reason, manager };
  }
  if (!pre.ok && pre.code === 'WORKSPACE_UNSAFE') {
    throw new HttpError(403, `预览工作区目录异常（WORKSPACE_UNSAFE：${pre.reason}）：${pre.message || '链接/越界'}。拒绝准备依赖/安装`, 'WORKSPACE_UNSAFE', {
      reason: pre.reason,
    });
  }
  const keyBefore = computeDepsKey({ workspaceRoot, packageManager: manager });
  if (!pre.ok && pre.fatal) {
    await writeDepsRecord(siteId, {
      manager, depsKey: keyBefore, installedAt: '', ok: false,
      reason: pre.reason, error: pre.message || '依赖预检失败',
    }, dataOpts);
    throw depsErrorFromPreflight(pre, manager);
  }
  const record = await readDepsRecord(siteId, dataOpts);
  if (pre.ok && record && record.ok === true && record.depsKey === keyBefore) {
    if (job) jobInfo(job, '[预览] 依赖预检通过，复用工作区已准备的依赖');
    return { ok: true, reused: true, depsKey: keyBefore, manager };
  }

  if (job) {
    jobStep(job, '[预览] 准备依赖：在工作区内安装依赖（首次可能需要几分钟，可取消）');
    if (!pre.ok) jobWarnOrInfo(job, `[预览] 依赖预检未通过（${pre.reason || 'UNKNOWN'}）：${pre.message || ''}，尝试在工作区内安装依赖`);
  }
  const runner = typeof runInstall === 'function' ? runInstall : defaultRunInstall;
  const recordFailure = async (errOrMessage, reason = 'INSTALL_FAILED') => {
    const message = typeof errOrMessage === 'string' ? errOrMessage : (errOrMessage?.message || String(errOrMessage));
    try {
      await writeDepsRecord(siteId, {
        manager, depsKey: keyBefore, installedAt: '', ok: false, reason, error: message,
      }, dataOpts);
    } catch { /* 记录失败不覆盖原始错误 */ }
  };

  let runResult;
  try {
    runResult = await runner({
      site, workspaceRoot, manager, job, signal, depsKey: keyBefore,
      command: installCommand(manager, workspaceRoot),
    });
  } catch (err) {
    const canceled = err?.code === 'CANCELED' || signal?.aborted || job?.status === 'canceled';
    if (canceled) {
      await recordFailure('预览构建已取消', 'CANCELED');
      if (err && typeof err === 'object') err.code = err.code || 'CANCELED';
      throw err instanceof Error ? err : canceledError();
    }
    const code = err?.code === 'DEPS_UNAVAILABLE' ? (err.details?.reason || 'INSTALL_FAILED') : 'INSTALL_FAILED';
    await recordFailure(err, code);
    if (err instanceof HttpError && err.code === 'DEPS_UNAVAILABLE') throw err;
    if (job) { try { jobError(job, `[预览] 依赖安装失败：${err?.message || err}`); } catch { /* ignore */ } }
    throw depsError(`依赖安装失败：${err?.message || err}`, { reason: code, manager });
  }
  if (runResult && typeof runResult === 'object') {
    if (runResult.canceled || signal?.aborted || job?.status === 'canceled') {
      await recordFailure('预览构建已取消', 'CANCELED');
      throw canceledError();
    }
    if (typeof runResult.code === 'number' && runResult.code !== 0) {
      await recordFailure(`依赖安装失败（退出码 ${runResult.code}）`, 'INSTALL_FAILED');
      throw depsError(`依赖安装失败（退出码 ${runResult.code}），请检查网络或包管理器配置`, { reason: 'INSTALL_FAILED', manager });
    }
  }
  if (signal?.aborted || job?.status === 'canceled') {
    await recordFailure('预览构建已取消', 'CANCELED');
    throw canceledError();
  }

  // 安装后显式预检（不依赖构建报错）
  const post = preflightDependencies({ workspaceRoot, site });
  if (!post.ok) {
    await recordFailure(post.message || '安装后依赖预检失败', post.reason || 'PREFLIGHT_FAILED');
    throw depsErrorFromPreflight(post, manager);
  }
  // 成功：用安装后的工作区 package.json+锁文件重算 depsKey 并记录，保证后续稳定复用
  const keyAfter = computeDepsKey({ workspaceRoot, packageManager: manager });
  await writeDepsRecord(siteId, {
    manager, depsKey: keyAfter, installedAt: isoNow(), ok: true,
  }, dataOpts);
  if (job) jobOk(job, `[预览] 工作区依赖准备完成（包管理器：${manager}）`);
  return { ok: true, reused: false, depsKey: keyAfter, manager };
}

function jobWarnOrInfo(job, text) {
  try { jobInfo(job, text); } catch { /* ignore */ }
}
