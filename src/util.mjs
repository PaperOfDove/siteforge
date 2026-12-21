/**
 * 通用工具：HTTP 响应、路径安全、文件遍历、命令执行、格式化。
 * 全项目零第三方依赖，只使用 Node.js 内置模块。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';

/* ------------------------------------------------------------------ */
/* 错误与基础                                                          */
/* ------------------------------------------------------------------ */

export class HttpError extends Error {
  constructor(status, message, code = '', details = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details && typeof details === 'object') this.details = details;
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function randomId(prefix = '') {
  return `${prefix}${crypto.randomBytes(8).toString('hex')}`;
}

export function isoNow() {
  return new Date().toISOString();
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  return `${m} 分 ${s % 60} 秒`;
}

export function truncate(text, max = 160) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 备份目录名：本地 SSH 与 Actions 工作流共用同一算法，避免两边目录不一致 */
export function backupDirName(site, maxLen = 50) {
  const raw = String(site?.repo?.name || site?.name || 'site');
  return raw.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLen) || 'site';
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/* ------------------------------------------------------------------ */
/* 路径与命名                                                          */
/* ------------------------------------------------------------------ */

/** 把相对路径挂到 root 下，并确保结果没有越界 */
export function safeJoin(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, String(rel ?? ''));
  if (full !== base && !full.startsWith(base + path.sep)) {
    throw new HttpError(400, '路径越界：' + rel);
  }
  return full;
}

export function sanitizeFileName(name, fallback = 'file') {
  const base = path.basename(String(name ?? '').replaceAll('\\', '/'));
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

/** 生成 URL 安全的 slug；中文标题退化为日期编号，用户可手动改 */
export function slugify(text, fallbackPrefix = 'post') {
  const ascii = String(text ?? '')
    .toLowerCase()
    .replace(/['’"]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .slice(0, 70)
    .replace(/^-+|-+$/g, '');
  if (ascii && /[a-z0-9\u4e00-\u9fa5]/.test(ascii)) return ascii;
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${fallbackPrefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

export function isValidSlug(slug) {
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,159}$/u.test(String(slug ?? ''));
}

export function isGithubRepoName(name) {
  return /^[A-Za-z0-9._-]{1,100}$/.test(String(name ?? ''));
}

export function parseRepoRef(input) {
  const raw = String(input ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
  const m = raw.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

export function maskSecret(value) {
  const s = String(value ?? '');
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

/* ------------------------------------------------------------------ */
/* 文件系统                                                            */
/* ------------------------------------------------------------------ */

export async function pathExists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

export function pathExistsSync(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

/**
 * 原子写文件：同目录临时文件 → fsync → close → rename。
 * options:
 *  - retries: rename 遇到 Windows 占用类错误（EPERM/EACCES/EBUSY）时的额外重试次数（0/50/150/300ms 退避）
 *  - preserveMode: 目标已存在时保留其权限位（类 Unix）
 *  - tmpPrefix: 自定义临时文件前缀（页面编辑器用 `.sf-tmp-`；不传时保持原有命名）
 *  - renameImpl: 测试注入的 rename 实现（默认 fsp.rename）
 * 默认调用行为与原实现完全一致：mode=0o600、不重试、不保留 mode。
 */
export async function atomicWriteFile(file, data, mode = 0o600, options = {}) {
  const {
    retries = 0,
    preserveMode = false,
    tmpPrefix = '',
    renameImpl = fsp.rename,
  } = options || {};
  await fsp.mkdir(path.dirname(file), { recursive: true });
  let effectiveMode = mode;
  if (preserveMode) {
    try {
      const st = await fsp.stat(file);
      const bits = st.mode & 0o777;
      if (bits) effectiveMode = bits;
    } catch { /* 新文件用默认 mode */ }
  }
  const tmp = tmpPrefix
    ? path.join(path.dirname(file), `${tmpPrefix}${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`)
    : `${file}.${process.pid}.${Date.now()}.tmp`;
  let handle;
  try {
    handle = await fsp.open(tmp, 'w', effectiveMode);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    const maxRetries = Math.max(0, Math.min(10, Number(retries) || 0));
    for (let attempt = 0; ; attempt += 1) {
      try {
        await renameImpl(tmp, file);
        break;
      } catch (e) {
        const retryable = ['EPERM', 'EACCES', 'EBUSY'].includes(e?.code);
        if (!retryable || attempt >= maxRetries) throw e;
        const delay = [50, 150, 300][Math.min(attempt, 2)];
        await sleep(delay);
      }
    }
  } catch (e) {
    // 失败时立刻删掉临时文件：里面可能是明文 Token / 私钥
    try { await handle?.close(); } catch { /* ignore */ }
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
  if (process.platform !== 'win32') {
    try { await fsp.chmod(file, effectiveMode); } catch { /* ignore */ }
  }
}

/** 计算文件的 sha256（hex） */
export async function sha256OfFile(file) {
  const data = await fsp.readFile(file);
  return sha256(data);
}

/**
 * 判断 child 是否落在 parentReal 之内（两者都应是 resolve/realpath 后的绝对路径）。
 * Windows 下大小写不敏感；相等也视为在内。纯字符串比较，不访问文件系统。
 */
export function isPathInsideReal(child, parentReal, platform = process.platform) {
  if (!child || !parentReal) return false;
  const norm = (p) => {
    let out = path.resolve(String(p));
    if (platform === 'win32') out = out.toLowerCase();
    return out;
  };
  const c = norm(child);
  const p = norm(parentReal);
  if (c === p) return true;
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/**
 * 递归列出文件（不跟随符号链接，跳过指定目录）。
 * 返回 [{ abs, rel, size, mtimeMs }]，rel 统一使用正斜杠。
 */
export async function walkFiles(root, options = {}) {
  const {
    skipDirs = new Set(),
    maxFiles = 20000,
    maxDepth = 30,
    includeHidden = true,
  } = options;
  const out = [];
  const visited = new Set();
  let truncated = false;

  async function walk(dir, depth) {
    if (depth > maxDepth) { truncated = true; return; }
    if (out.length >= maxFiles) { truncated = true; return; }
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!includeHidden && entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        const real = (() => { try { return fs.realpathSync.native(abs); } catch { return abs; } })();
        if (visited.has(real)) continue;
        visited.add(real);
        await walk(abs, depth + 1);
      } else if (entry.isFile()) {
        if (out.length >= maxFiles) { truncated = true; return; }
        let stat;
        try { stat = await fsp.stat(abs); } catch { continue; }
        out.push({
          abs,
          rel: toPosix(path.relative(root, abs)),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  await walk(root, 0);
  out.sort((a, b) => a.rel.localeCompare(b.rel, 'en'));
  // 结果被 maxFiles / maxDepth 截断时告知调用方，避免静默漏掉文件
  out.truncated = truncated;
  return out;
}

export function gitBlobSha(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/* ------------------------------------------------------------------ */
/* HTTP 读写                                                           */
/* ------------------------------------------------------------------ */

export async function readJsonBody(req, maxBytes = 32 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, '请求体过大');
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

export function sendJson(res, status, payload) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function sendText(res, status, text, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(text);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
};

export function mimeFor(file) {
  return MIME[path.extname(String(file)).toLowerCase()] || 'application/octet-stream';
}

export function parseDataUrl(dataUrl) {
  const m = String(dataUrl ?? '').match(/^data:([\w/+.-]+);base64,([\s\S]+)$/);
  if (!m) return null;
  return { mime: m[1].toLowerCase(), buffer: Buffer.from(m[2], 'base64') };
}

/* ------------------------------------------------------------------ */
/* 命令执行                                                            */
/* ------------------------------------------------------------------ */

export function whichSync(cmd) {
  const isWin = process.platform === 'win32';
  const ext = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  const paths = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [cmd];
  if (isWin && !path.extname(cmd)) {
    for (const e of ext) candidates.push(cmd + e.toLowerCase(), cmd + e.toUpperCase());
  }
  for (const dir of paths) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
      } catch { /* next */ }
    }
  }
  if (isWin && cmd === 'ssh') {
    const fallback = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
    if (fs.existsSync(fallback)) return fallback;
  }
  return null;
}

export function execFileAsync(file, args = [], options = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env || process.env,
        timeout: options.timeoutMs || 30000,
        maxBuffer: options.maxBuffer || 8 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        const timedOut = !!(err && (err.killed || err.signal));
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          timedOut,
          error: err || null,
        });
      },
    );
  });
}

/**
 * 流式执行命令（构建、SSH 等）。按行回调，返回完整输出与退出码。
 * @param {string} command 完整命令行（使用 shell 解析，便于支持 npm/pnpm 及管道）
 */
export function runStreaming(command, options = {}) {
  const {
    cwd,
    env = process.env,
    timeoutMs = 15 * 60 * 1000,
    onLine = () => {},
    shell = true,
  } = options;

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, {
        cwd,
        env,
        shell,
        windowsHide: true,
        // POSIX 上把 shell 放进独立进程组，超时才能连同孙进程一起杀掉
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: -1, timedOut: false, stdout: '', stderr: String(e.message), spawnError: e });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timers = [];

    const pump = (stream, sink, level) => {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        if (sink === 'stdout') stdout += chunk; else stderr += chunk;
        pending += chunk;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (line.length) onLine(line, level);
        }
        if (stdout.length + stderr.length > 8 * 1024 * 1024) {
          // 防止异常构建刷爆内存
          stdout = stdout.slice(-4 * 1024 * 1024);
          stderr = stderr.slice(-4 * 1024 * 1024);
        }
      });
      stream.on('end', () => {
        if (pending) onLine(pending, level);
      });
    };

    pump(child.stdout, 'stdout', 'out');
    pump(child.stderr, 'stderr', 'err');

    const finish = (code) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      resolve({ code, timedOut, stdout, stderr });
    };

    child.on('error', (e) => {
      stderr += String(e.message);
      finish(-1);
    });
    child.on('close', (code, signal) => {
      finish(code == null ? (signal ? 1 : 0) : code);
    });

    if (timeoutMs > 0) {
      timers.push(setTimeout(() => {
        timedOut = true;
        onLine(`命令超时（${Math.round(timeoutMs / 1000)} 秒），已终止`, 'err');
        killProcessTree(child.pid);
      }, timeoutMs));
    }

    resolve.child = child;
  });
}

export function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref();
    } else {
      const killTree = (signal) => {
        try { process.kill(-pid, signal); return; } catch { /* 不是进程组长 */ }
        try { process.kill(pid, signal); } catch { /* ignore */ }
      };
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), 2000).unref?.();
    }
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* 系统集成                                                            */
/* ------------------------------------------------------------------ */

/**
 * 打开外部链接时使用的命令（参数逐个传递，不经过 shell）。
 * Windows 上不经 cmd.exe：cmd 会把 & | ^ < > " 当元字符解析（http://a&calc 会执行 calc）。
 */
export function externalOpenCommand(url, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'rundll32', args: ['url.dll,FileProtocolHandler', String(url)] };
  if (platform === 'darwin') return { cmd: 'open', args: [String(url)] };
  return { cmd: 'xdg-open', args: [String(url)] };
}

export function openExternal(target) {
  const raw = String(target ?? '').trim();
  let url;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol');
    url = parsed.href;
  } catch {
    throw new HttpError(400, '只允许打开合法的 http(s) 链接');
  }
  const { cmd, args } = externalOpenCommand(url);
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: process.platform === 'win32' });
  // 缺少对应启动器时不能以未处理的 error 事件拖垮服务进程
  child.on('error', () => { /* ignore */ });
  child.unref();
}

export function openPath(target) {
  const platform = process.platform;
  const child = platform === 'win32'
    ? spawn('explorer', [String(target)], { detached: true, stdio: 'ignore', windowsHide: false })
    : platform === 'darwin'
      ? spawn('open', [String(target)], { detached: true, stdio: 'ignore' })
      : spawn('xdg-open', [String(target)], { detached: true, stdio: 'ignore' });
  child.on('error', () => { /* ignore */ });
  child.unref();
}

/** POSIX shell 单引号转义 */
export function shQuote(value) {
  return `'${String(value ?? '').replaceAll("'", `'\\''`)}'`;
}

/** 把任意文本安全地放进单行 shell 参数（Windows 参数拼接用） */
export function cmdQuote(value) {
  return `"${String(value ?? '').replaceAll('"', '\\"')}"`;
}
