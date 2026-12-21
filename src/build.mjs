/**
 * 构建引擎：自动安装依赖 → 执行构建 → 校验产物 → 打包。
 * 兼容 npm / pnpm / yarn / bun，以及不需要构建的纯静态项目。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { jobInfo, jobOk, jobStep, jobWarn, jobError } from './jobs.mjs';
import { outDirFiles, findOutDir, detectProject } from './projects.mjs';
import { whichSync, formatBytes, formatDuration, sleep, killProcessTree } from './util.mjs';
import { createZip } from './archive.mjs';

const INSTALL_TIMEOUT = 10 * 60 * 1000;
const BUILD_TIMEOUT = 20 * 60 * 1000;

export function packageManagerBinary(pm) {
  const name = pm || 'npm';
  const candidates = process.platform === 'win32'
    ? [name, `${name}.cmd`, `${name}.exe`]
    : [name];
  for (const candidate of candidates) {
    const found = whichSync(candidate);
    if (found) return found;
  }
  return null;
}

/** 与 Actions 工作流保持同一安装策略：有 lockfile 时冻结依赖，避免同一 commit 构建出不同产物 */
export function installCommand(pm, sitePath = '.') {
  const has = (name) => fs.existsSync(path.join(sitePath, name));
  if (pm === 'pnpm') return has('pnpm-lock.yaml') ? 'pnpm install --frozen-lockfile --prefer-offline' : 'pnpm install --prefer-offline';
  if (pm === 'yarn') return has('yarn.lock') ? 'yarn install --frozen-lockfile' : 'yarn install';
  if (pm === 'bun') return (has('bun.lock') || has('bun.lockb')) ? 'bun install --frozen-lockfile' : 'bun install';
  return has('package-lock.json') ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
}

function pipeLines(job, text, level = 'info') {
  if (level === 'err') jobWarn(job, text);
  else jobInfo(job, text);
}

function canceledError() {
  const err = new Error('构建已取消');
  err.code = 'CANCELED';
  return err;
}

/** 执行命令并把输出写入任务日志；返回退出码 */
export async function execLogged(job, command, { cwd, timeoutMs, label, extraEnv = {}, signal = null }) {
  jobStep(job, `${label || '执行'}：${command}`);
  return new Promise((resolve) => {
    const state = { settled: false, timedOut: false, canceled: false };
    const finish = (result) => {
      if (state.settled) return;
      state.settled = true;
      resolve(result);
    };
    if (signal?.aborted) {
      jobWarn(job, '任务已取消');
      finish({ code: -1, timedOut: false, canceled: true });
      return;
    }
    let child;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        // POSIX 上独立进程组，超时时连同 npm 派生的子进程一起终止
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          CI: '1',
          npm_config_audit: 'false',
          npm_config_fund: 'false',
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      jobError(job, String(e.message));
      finish({ code: -1, timedOut: false, canceled: false });
      return;
    }

    let abortTimer = null;
    const onAbort = () => {
      if (state.settled || state.canceled) return;
      state.canceled = true;
      jobWarn(job, '任务已取消，正在终止构建进程');
      try {
        killProcessTree(child.pid);
      } catch { /* ignore */ }
      // 极端情况下子进程未及时退出：兜底结束等待，避免任务悬挂
      abortTimer = setTimeout(() => {
        finish({ code: -1, timedOut: state.timedOut, canceled: true });
      }, 3000);
      abortTimer.unref?.();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      state.timedOut = true;
      jobError(job, `命令超时（${Math.round(timeoutMs / 1000)} 秒），已终止`);
      try {
        killProcessTree(child.pid);
      } catch { /* ignore */ }
    }, timeoutMs);

    const pump = (stream, level) => {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        pending += chunk;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          // 构建工具输出可能带 ANSI 颜色
          const clean = line.replace(/\u001b\[[0-9;]*m/g, '');
          pipeLines(job, clean, level);
        }
      });
      stream.on('end', () => {
        if (pending.trim()) pipeLines(job, pending.trim(), level);
      });
    };
    pump(child.stdout, 'info');
    pump(child.stderr, 'err');

    const done = (code) => {
      if (state.settled) return;
      if (state.canceled) state.canceled = true;
      state.settled = true;
      clearTimeout(timer);
      if (abortTimer) clearTimeout(abortTimer);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      resolve({ code: code ?? -1, timedOut: state.timedOut, canceled: state.canceled });
    };
    child.on('error', (e) => {
      jobError(job, String(e.message));
      done(-1);
    });
    child.on('close', (code) => done(code));
  });
}

/**
 * 在指定根目录执行构建（供正式构建与隔离工作区预览构建复用）。
 * - root: 构建根目录（站点目录或隔离工作区）
 * - site: 站点记录（只读取 buildCmd/packageManager 等；仅在 updateSite 时回写 lastBuildAt/lastBuildOutDir）
 * - options: { install=true, signal=null, updateSite=true }
 *   install= false 时不会安装依赖（预览工作区由调用方准备依赖）；
 *   updateSite=false 时不修改 site.lastBuildAt/lastBuildOutDir。
 * @returns {{outDir:string, rel:string, files:number, size:number, duration:number, skipped:boolean}}
 */
export async function runBuildAt(root, site, job, options = {}) {
  const { install = true, signal = null, updateSite = true } = options || {};
  const started = Date.now();
  const rootPath = path.resolve(String(root || site?.path || ''));
  const workSite = { ...site, path: rootPath };
  const checkCanceled = () => {
    if (signal?.aborted) throw canceledError();
  };
  checkCanceled();
  const pkgFile = path.join(rootPath, 'package.json');
  const hasPackage = fs.existsSync(pkgFile);
  const out = await findOutDir(workSite);

  let projectLabel = '静态站点';
  try { projectLabel = detectProject(rootPath).typeLabel || projectLabel; } catch { /* ignore */ }
  jobInfo(job, `项目类型：${projectLabel}`);
  jobInfo(job, `项目目录：${rootPath}`);

  if (!site.buildCmd) {
    if (fs.existsSync(path.join(out.abs, 'index.html'))) {
      jobWarn(job, '该项目没有构建命令，直接使用现有产物目录');
      const collected = await outDirFiles(workSite);
      if (collected.truncated) jobWarn(job, '产物文件数超过 30000，结果已被截断，可能漏打包文件');
      return {
        outDir: collected.abs,
        rel: collected.rel,
        files: collected.files.length,
        size: collected.size,
        duration: Date.now() - started,
        skipped: true,
      };
    }
    throw new Error('未设置构建命令，且产物目录不存在');
  }

  const pm = site.packageManager || 'npm';
  if (hasPackage) {
    const pmBin = packageManagerBinary(pm);
    if (!pmBin) {
      throw new Error(`未找到包管理器 ${pm}，请先安装 Node.js 与 ${pm}`);
    }
    jobInfo(job, `包管理器：${pm}（${pmBin}）`);

    const nodeModules = path.join(rootPath, 'node_modules');
    if (install && !fs.existsSync(nodeModules)) {
      jobStep(job, '未安装依赖，开始安装（首次可能需要几分钟）');
      const result = await execLogged(job, installCommand(pm, rootPath), {
        cwd: rootPath,
        timeoutMs: INSTALL_TIMEOUT,
        label: '安装依赖',
        extraEnv: { npm_config_yes: 'true' },
        signal,
      });
      if (result.canceled || signal?.aborted) throw canceledError();
      if (result.code !== 0) throw new Error('依赖安装失败，请检查网络或包管理器配置');
      if (!fs.existsSync(nodeModules)) throw new Error('依赖安装完成但未找到 node_modules');
      jobOk(job, '依赖安装完成');
    } else if (install) {
      jobInfo(job, 'node_modules 已存在，跳过安装');
    }
  } else {
    jobInfo(job, '未找到 package.json，直接执行自定义构建命令');
  }

  const buildCmd = site.buildCmd;
  const buildStart = Date.now();
  const result = await execLogged(job, buildCmd, {
    cwd: rootPath,
    timeoutMs: BUILD_TIMEOUT,
    label: '生产构建',
    signal,
  });
  const seconds = ((Date.now() - buildStart) / 1000).toFixed(1);
  if (result.canceled || signal?.aborted) throw canceledError();
  if (result.code !== 0) {
    throw new Error(`构建失败（退出码 ${result.code}），请查看上方日志`);
  }
  jobOk(job, `构建完成，用时 ${seconds} 秒`);

  // 构建后重新定位产物目录（Astro 等可能在构建时才创建 dist）
  const fresh = await findOutDir(workSite);
  const collected = await outDirFiles(workSite);
  if (collected.truncated) jobWarn(job, '产物文件数超过 30000，结果已被截断，部署可能不完整');
  const indexPath = path.join(collected.abs, 'index.html');
  if (!fs.existsSync(indexPath)) {
    const candidates = ['dist', 'build', 'public', 'out', '_site', '.vitepress/dist'];
    const hint = candidates.filter((rel) => fs.existsSync(path.join(rootPath, rel))).join('、') || '无';
    throw new Error(`构建成功但 ${collected.rel} 中没有 index.html（现有候选目录：${hint}）。请在站点设置中检查输出目录`);
  }

  jobInfo(job, `产物目录：${collected.rel || '.'}（${collected.files.length} 个文件，${formatBytes(collected.size)}）`);
  if (updateSite) {
    site.lastBuildAt = new Date().toISOString();
    site.lastBuildOutDir = fresh.rel;
  }

  return {
    outDir: collected.abs,
    rel: collected.rel,
    files: collected.files.length,
    size: collected.size,
    duration: Date.now() - started,
    skipped: false,
  };
}

/**
 * 构建站点（兼容原有调用）。默认会就地更新 site.lastBuildAt 等字段。
 * @returns {{outDir:string, rel:string, files:number, size:number, duration:number, skipped:boolean}}
 */
export async function runBuild(site, job, options = {}) {
  const { install = true, signal = null, updateSite = true } = options || {};
  return runBuildAt(site.path, site, job, { install, signal, updateSite });
}

/** 把当前构建产物打包成 zip（用于手动上传或下载备份） */
export async function buildZipBuffer(site) {
  const collected = await outDirFiles(site);
  if (!collected.files.length) throw new Error('产物目录为空，请先构建');
  if (collected.truncated) throw new Error('产物文件数超过 30000，打包会不完整；请检查输出目录是否混入了依赖或缓存目录');
  const zip = createZip(collected.files);
  const base = String(site.name || 'site').replace(/[^\w\u4e00-\u9fa5-]+/g, '-');
  return {
    buffer: zip,
    filename: `${base}-${new Date().toISOString().slice(0, 10)}.zip`,
    files: collected.files.length,
    size: zip.length,
    outDir: collected.abs,
  };
}

/** 等待端口/文件就绪的小工具（保留给后续扩展） */
export async function waitFor(check, { timeoutMs = 10000, intervalMs = 250 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(intervalMs);
  }
  return false;
}
