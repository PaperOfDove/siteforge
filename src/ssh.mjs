/**
 * SSH 部署：通过系统 OpenSSH 客户端上传构建产物。
 * 不依赖 ssh2 / rsync 本地库；远端只要求 tar，有 rsync 时使用增量同步。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { KEYS_DIR } from './paths.mjs';
import {
  whichSync, shQuote, sleep, formatDuration, formatBytes, randomId, execFileAsync, backupDirName,
} from './util.mjs';
import { createTarGz } from './archive.mjs';
import { jobInfo, jobOk, jobWarn, jobStep, jobError } from './jobs.mjs';

const SSH_BIN = () => whichSync('ssh');
const SSH_TIMEOUT = 45 * 1000;
const UPLOAD_TIMEOUT = 15 * 60 * 1000;

export function sshAvailable() {
  return Boolean(SSH_BIN());
}

export function backoffName(site) {
  return backupDirName(site);
}

/** 部署目标路径规范化：/./、/..、/www/.. 都会归一到真实路径 */
export function normalizeRemotePath(raw) {
  const p = path.posix.normalize(String(raw || '').replaceAll('\\', '/'));
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

const SYSTEM_DIRS = new Set([
  '/', '/etc', '/usr', '/var', '/boot', '/root', '/bin', '/sbin', '/lib', '/lib64',
  '/proc', '/sys', '/dev', '/run', '/home', '/opt', '/tmp',
]);

/** 返回错误文案；空串表示路径可用。rsync --delete 会先删后拷，必须拦在前面。 */
export function checkRemotePath(raw) {
  const p = normalizeRemotePath(raw);
  if (!p.startsWith('/')) return '站点根目录必须是绝对路径，例如 /www/wwwroot/example.com';
  if (SYSTEM_DIRS.has(p)) return `为了安全，站点根目录不能是系统目录 ${p}`;
  return '';
}

/** 远端脚本里的同一道守卫（POSIX sh，realpath 不可用时退回字面量比较） */
const REMOTE_PATH_GUARD = [
  'case "$TARGET" in */./*|*/../*|*/.|*/..) echo "SITEFORGE_ERROR: 站点根目录不能包含 . 或 .. 路径段" >&2; exit 13;; esac',
  'TARGET_REAL=$(realpath -m -- "$TARGET" 2>/dev/null || printf %s "$TARGET")',
  'case "$TARGET_REAL" in',
  '  /|/etc|/usr|/var|/boot|/root|/bin|/sbin|/lib|/lib64|/proc|/sys|/dev|/run|/home|/opt|/tmp)',
  '    echo "SITEFORGE_ERROR: 拒绝把站点根目录设为系统目录" >&2; exit 13;;',
  'esac',
].join('\n');

export function remotePathGuardLines() {
  return REMOTE_PATH_GUARD.split('\n');
}

let keysDirHardened = false;
let cachedUserSid = '';

/**
 * 取当前用户的 SID（域账户 / 精简用户名都能解析），失败返回空串。
 * 用 SID 而不是 USERNAME 授权，避免 icacls 因找不到账户名而中途失败。
 */
async function currentUserSid() {
  if (cachedUserSid) return cachedUserSid;
  if (process.platform !== 'win32') return '';
  const res = await execFileAsync('whoami', ['/user', '/fo', 'csv', '/nh'], { timeoutMs: 8000 });
  const m = String(res.ok ? res.stdout : '').match(/(S-1-\d+-\d+(?:-\d+)+)/);
  cachedUserSid = m ? m[1] : '';
  return cachedUserSid;
}

/**
 * Windows 上把 keys 目录的继承 ACL 收紧一次：之后新建的临时私钥会自动继承
 * 「仅当前用户 + SYSTEM 可读写」，崩溃残留时也不会被同机其它账户读到。
 * 拿不到 SID 或 icacls 失败时直接放弃（不置 keysDirHardened），下次部署会重试——
 * 宁可 ACL 没收紧，也不能出现「继承已移除、授权又失败」把目录锁死的情况。
 */
async function hardenKeysDir() {
  if (keysDirHardened || process.platform !== 'win32') return;
  const sid = await currentUserSid();
  if (!sid) return;
  const res = await execFileAsync('icacls', [
    KEYS_DIR, '/inheritance:r',
    '/grant:r', `*${sid}:(OI)(CI)F`,
    '/grant:r', '*S-1-5-18:(OI)(CI)F',
  ], { timeoutMs: 8000 });
  if (res.ok) keysDirHardened = true;
}

function baseArgs(server, keyFile) {
  // 默认严格校验主机密钥（防中间人）；确需 TOFU 时用 SITEFORGE_SSH_STRICT=no 临时回退
  const strict = String(process.env.SITEFORGE_SSH_STRICT || 'yes').toLowerCase() !== 'no';
  const args = [
    '-o', 'BatchMode=yes',
    '-o', `StrictHostKeyChecking=${strict ? 'yes' : 'accept-new'}`,
    '-o', 'UpdateHostKeys=yes',
    '-o', 'ConnectTimeout=12',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
    '-p', String(server.port || 22),
  ];
  if (keyFile) args.push('-i', keyFile, '-o', 'IdentitiesOnly=yes');
  args.push(`${server.user}@${server.host}`);
  return args;
}

async function keyMaterial(server) {
  if (server.authType === 'agent') return { file: null, cleanup: null };
  if (server.authType === 'keyFile') {
    if (!server.keyPath) throw new Error('尚未填写私钥文件路径');
    if (!fs.existsSync(server.keyPath)) throw new Error(`私钥文件不存在：${server.keyPath}`);
    return { file: server.keyPath, cleanup: null };
  }
  const keyText = server.__keyText || '';
  if (!keyText.trim()) throw new Error('尚未保存私钥内容');
  await fsp.mkdir(KEYS_DIR, { recursive: true });
  await hardenKeysDir();
  const file = path.join(KEYS_DIR, `deploy-${server.id}-${randomId()}.key`);
  await fsp.writeFile(file, keyText.replace(/\r\n/g, '\n'), { mode: 0o600 });
  try { await fsp.chmod(file, 0o600); } catch { /* Windows */ }
  if (process.platform === 'win32') {
    // Windows 忽略 mode：用 icacls 去掉继承，只保留当前用户与 SYSTEM（用 SID 授权，不依赖账户名解析）
    const sid = await currentUserSid();
    if (sid) {
      await execFileAsync('icacls', [file, '/inheritance:r', '/grant:r', `*${sid}:(F)`, '/grant:r', '*S-1-5-18:(F)'], { timeoutMs: 8000 });
    }
  }
  return {
    file,
    cleanup: async () => { try { await fsp.rm(file, { force: true }); } catch { /* ignore */ } },
  };
}

/**
 * 执行一次 SSH 命令。
 * @returns {Promise<{code:number,stdout:string,stderr:string,timedOut:boolean,duration:number}>}
 */
export function sshExec(server, remoteCommand, options = {}) {
  const {
    stdin = null,
    timeoutMs = SSH_TIMEOUT,
    onStdout = null,
    onStderr = null,
  } = options;
  return new Promise(async (resolve) => {
    const started = Date.now();
    const bin = SSH_BIN();
    if (!bin) {
      resolve({ code: -1, stdout: '', stderr: '未找到 ssh 命令，请安装 OpenSSH 客户端', timedOut: false, duration: 0 });
      return;
    }
    let material;
    try {
      material = await keyMaterial(server);
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: e.message, timedOut: false, duration: 0 });
      return;
    }

    const args = baseArgs(server, material.file);
    args.push(remoteCommand);

    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      await material.cleanup?.();
      resolve({ code: -1, stdout: '', stderr: String(e.message), timedOut: false, duration: 0 });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = async (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      await material.cleanup?.();
      resolve({ code, stdout, stderr, timedOut, duration: Date.now() - started });
    };

    const pump = (stream, sink, cb) => {
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        if (sink === 'out') stdout += chunk; else stderr += chunk;
        if (sink === 'out' && onStdout) onStdout(chunk);
        if (sink === 'err' && onStderr) onStderr(chunk);
        if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
        if (stderr.length > 4 * 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
      });
    };
    pump(child.stdout, 'out');
    pump(child.stderr, 'err');

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref();
        } else {
          child.kill('SIGTERM');
          setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.();
        }
      } catch { /* ignore */ }
    }, timeoutMs);

    child.on('error', (e) => {
      stderr += String(e.message);
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));

    if (stdin) {
      // 远端提前退出时避免 EPIPE 变成未处理的 stream error
      child.stdin.on('error', () => { /* ignore */ });
      child.stdin.end(stdin);
    } else {
      child.stdin.on('error', () => { /* ignore */ });
      child.stdin.end();
    }
  });
}

function friendlySshError(stderr, code) {
  const text = String(stderr || '');
  if (/Host key verification failed/i.test(text)) {
    return '服务器主机密钥未在本机 known_hosts 中，已阻止连接以防中间人。请先在终端手动执行一次 ssh 并核对指纹';
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)) {
    return '服务器主机密钥发生变化。确认服务器重装过之后，删除本机 known_hosts 中对应条目再试';
  }
  if (/Permission denied \(publickey/i.test(text)) {
    return 'SSH 公钥认证失败：确认私钥与服务器 ~/.ssh/authorized_keys 中的公钥匹配，且私钥内容完整';
  }
  if (/Permission denied|Operation not permitted/i.test(text)) {
    return '服务器权限不足：确认部署用户对站点根目录有写权限（可在服务器执行 sudo chown -R 用户:用户 站点根目录）';
  }
  if (/Connection timed out|timed out|Operation timed out/i.test(text)) {
    return '连接服务器超时：检查安全组是否放行 SSH 端口、IP 与端口是否正确';
  }
  if (/Connection refused/i.test(text)) {
    return '服务器拒绝连接：确认 SSH 端口正确、sshd 正在运行';
  }
  if (/Could not resolve hostname/i.test(text)) {
    return '无法解析服务器地址，请检查主机名或 IP';
  }
  if (/no matching host key type/i.test(text)) {
    return 'SSH 客户端与服务器算法不兼容，请升级系统 OpenSSH';
  }
  return `SSH 命令失败（退出码 ${code}）：${text.trim().split('\n').slice(-3).join(' ')}`;
}

/* ------------------------------------------------------------------ */
/* 连接测试                                                            */
/* ------------------------------------------------------------------ */

export async function testServer(server) {
  const target = String(server.remotePath || '').trim();
  if (!target) return { ok: false, error: '尚未填写站点根目录' };
  const targetError = checkRemotePath(target);
  if (targetError) return { ok: false, error: targetError };
  const parent = path.posix.dirname(target);
  const script = [
    'echo SITEFORGE_OK',
    'printf "OS: "; uname -srm 2>/dev/null || echo unknown',
    'printf "USER: "; id -un 2>/dev/null || whoami',
    'printf "RSYNC: "; command -v rsync >/dev/null 2>&1 && echo yes || echo no',
    'printf "TAR: "; command -v tar >/dev/null 2>&1 && echo yes || echo no',
    `if [ -d ${shQuote(target)} ]; then echo TARGET: dir; elif [ -e ${shQuote(target)} ]; then echo TARGET: file; else echo TARGET: missing; fi`,
    `if [ -w ${shQuote(target)} ] 2>/dev/null || [ -w ${shQuote(parent)} ]; then echo WRITABLE: yes; else echo WRITABLE: no; fi`,
    `printf "DISK: "; df -Pk ${shQuote(parent)} 2>/dev/null | tail -1 || true`,
    'printf "SUDO: "; sudo -n true >/dev/null 2>&1 && echo yes || echo no',
  ].join('\n');

  const result = await sshExec(server, script, { timeoutMs: 30000 });
  if (result.code !== 0 || !/SITEFORGE_OK/.test(result.stdout)) {
    return { ok: false, error: friendlySshError(result.stderr, result.code), raw: result.stderr.slice(-800) };
  }
  const pick = (label) => (result.stdout.match(new RegExp(`${label}:\\s*([^\\n]*)`)) || [])[1]?.trim() || '';
  const diskLine = pick('DISK');
  const diskMatch = diskLine.match(/\s(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%/);
  return {
    ok: true,
    latency: result.duration,
    os: pick('OS'),
    user: pick('USER'),
    rsync: pick('RSYNC') === 'yes',
    tar: pick('TAR') === 'yes',
    targetState: pick('TARGET'),
    writable: pick('WRITABLE') === 'yes',
    canSudo: pick('SUDO') === 'yes',
    disk: diskMatch ? {
      totalKb: Number(diskMatch[1]),
      usedKb: Number(diskMatch[2]),
      freeKb: Number(diskMatch[3]),
      freeLabel: formatBytes(Number(diskMatch[3]) * 1024),
      usePercent: Number(diskMatch[4]),
    } : null,
    raw: result.stdout.slice(-1200),
  };
}

/* ------------------------------------------------------------------ */
/* 部署与回滚                                                          */
/* ------------------------------------------------------------------ */

function verifyHttp(url, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(url); } catch { resolve({ ok: false, error: 'URL 不合法' }); return; }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request({
      method: 'GET',
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname || '/',
      timeout: timeoutMs,
      // 默认校验证书（否则「部署成功」可能是中间人伪造的）；确需忽略时设 SITEFORGE_INSECURE_TLS=1
      rejectUnauthorized: process.env.SITEFORGE_INSECURE_TLS !== '1',
      headers: { 'User-Agent': 'SiteForge/1.0 (+deploy-check)', 'Cache-Control': 'no-cache' },
    }, (res) => {
      res.resume();
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, url });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: '访问超时', url }); });
    req.on('error', (e) => resolve({ ok: false, error: e.message, url }));
    req.end();
  });
}

function backupDirCommand(site) {
  return `$HOME/.siteforge/backups/${backoffName(site)}`;
}

/**
 * 部署到单台服务器。
 * @returns {Promise<{ok:boolean,error?:string,verify?:object,files?:number,duration?:number}>}
 */
export async function deployToServer(server, site, outFiles, job) {
  if (!server.enabled) return { ok: false, skipped: true, error: '服务器已停用' };
  const pathError = checkRemotePath(server.remotePath);
  if (pathError) return { ok: false, error: pathError };
  const started = Date.now();
  const target = normalizeRemotePath(server.remotePath);
  const tempDir = `/tmp/siteforge-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const uploadPath = `${tempDir}/dist.tgz`;
  const stagePath = `${tempDir}/stage`;
  const backupDir = backupDirCommand(site);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

  jobStep(job, `→ 服务器「${server.name}」${server.user}@${server.host}:${server.port}`);
  const ping = await sshExec(server, 'echo SITEFORGE_PING', { timeoutMs: 20000 });
  if (ping.code !== 0 || !/SITEFORGE_PING/.test(ping.stdout)) {
    return { ok: false, error: friendlySshError(ping.stderr, ping.code) };
  }
  jobOk(job, `连接成功（${ping.duration}ms）`);

  const tar = createTarGz(outFiles);
  jobInfo(job, `上传构建产物（${formatBytes(tar.length)}）…`);
  const upload = await sshExec(server, `umask 077; mkdir -p ${shQuote(tempDir)} && cat > ${shQuote(uploadPath)}`, {
    stdin: tar,
    timeoutMs: UPLOAD_TIMEOUT,
  });
  if (upload.code !== 0) {
    await sshExec(server, `rm -rf ${shQuote(tempDir)}`).catch(() => {});
    return { ok: false, error: '上传失败：' + friendlySshError(upload.stderr, upload.code) };
  }
  jobOk(job, '上传完成，开始在服务器上展开');

  const useRsync = server.deployMode !== 'copy';
  const postCommand = String(server.postCommand || '').trim();
  const installScript = [
    'set -eu',
    `TMP=${shQuote(tempDir)}`,
    `STAGE=${shQuote(stagePath)}`,
    `TARGET=${shQuote(target)}`,
    REMOTE_PATH_GUARD,
    `BACKUP_DIR=${backupDir}`,
    'mkdir -p "$STAGE" "$BACKUP_DIR"',
    'tar -xzf "$TMP/dist.tgz" -C "$STAGE"',
    'if [ ! -f "$STAGE/index.html" ]; then echo "SITEFORGE_ERROR: 构建产物缺少 index.html" >&2; exit 11; fi',
    'if [ -e "$TARGET" ] && [ ! -d "$TARGET" ]; then echo "SITEFORGE_ERROR: 站点根目录是文件而不是目录" >&2; exit 12; fi',
    'if [ -d "$TARGET" ]; then',
    `  tar -czf "$BACKUP_DIR/release-${stamp}.tgz" -C "$TARGET" . 2>/dev/null || echo "SITEFORGE_WARN: 备份失败（可能目录为空）"`,
    'else',
    '  mkdir -p "$TARGET"',
    'fi',
    useRsync
      ? 'if command -v rsync >/dev/null 2>&1; then rsync -a --delete "$STAGE"/ "$TARGET"/; else echo "SITEFORGE_WARN: 服务器未安装 rsync，改用 cp 覆盖"; find "$TARGET" -mindepth 1 -maxdepth 1 -exec rm -rf {} +; cp -a "$STAGE"/. "$TARGET"/; fi'
      : 'find "$TARGET" -mindepth 1 -maxdepth 1 -exec rm -rf {} +; cp -a "$STAGE"/. "$TARGET"/',
    ...(postCommand ? [`echo "SITEFORGE_POST: 执行自定义命令"; ( ${postCommand} ) || echo "SITEFORGE_WARN: 后置命令执行失败（文件已同步）"`] : []),
    'test -f "$TARGET/index.html"',
    `COUNT=$(find "$TARGET" -type f | wc -l | tr -d " ")`,
    'echo "SITEFORGE_DEPLOY_OK file_count=$COUNT"',
    `ls -1t "$BACKUP_DIR"/release-*.tgz 2>/dev/null | tail -n +${Math.min(20, Math.max(1, Number(server.backupKeep) || 5)) + 1} | xargs -r rm -f 2>/dev/null || true`,
    'rm -rf "$TMP"',
  ].join('\n');

  jobInfo(job, '同步到站点根目录…');
  const install = await sshExec(server, installScript, {
    timeoutMs: 5 * 60 * 1000,
    onStdout: (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim() && !line.includes('SITEFORGE_DEPLOY_OK')) jobInfo(job, '  ' + line.trim());
      }
    },
    onStderr: (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) jobWarn(job, '  ' + line.trim());
      }
    },
  });

  if (install.code !== 0 || !/SITEFORGE_DEPLOY_OK/.test(install.stdout)) {
    await sshExec(server, `rm -rf ${shQuote(tempDir)}`).catch(() => {});
    return { ok: false, error: friendlySshError(install.stderr || install.stdout, install.code) };
  }
  const count = Number((install.stdout.match(/file_count=(\d+)/) || [])[1]) || outFiles.length;
  jobOk(job, `服务器端完成替换（${count} 个文件）`);

  let verify = null;
  if (server.url) {
    jobInfo(job, `检查站点地址：${server.url}`);
    verify = await verifyHttp(server.url);
    if (verify.ok) jobOk(job, `站点响应正常（HTTP ${verify.status}）`);
    else jobWarn(job, `站点检查未通过：${verify.error || `HTTP ${verify.status}`}。文件已上传，可检查域名解析 / 备案 / Nginx 配置`);
  }

  const seconds = Date.now() - started;
  jobOk(job, `「${server.name}」部署完成，用时 ${formatDuration(seconds)}`);
  return {
    ok: true,
    files: count,
    duration: seconds,
    verify,
    target,
    uploaded: tar.length,
  };
}

export async function listBackups(server, site) {
  const dir = backupDirCommand(site);
  const result = await sshExec(server, `ls -1t ${dir}/release-*.tgz 2>/dev/null | head -20 || true`, { timeoutMs: 30000 });
  if (result.code !== 0) throw new Error(friendlySshError(result.stderr, result.code));
  return result.stdout.split(/\r?\n/).map((line) => path.posix.basename(line.trim())).filter(Boolean);
}

export async function rollbackServer(server, site, backupName, job) {
  const dir = backupDirCommand(site);
  const name = String(backupName || '').trim();
  if (name && !/^release-\d+\.tgz$/.test(name)) throw new Error('备份文件名不合法');
  const pathError = checkRemotePath(server.remotePath);
  if (pathError) throw new Error(pathError);
  const target = normalizeRemotePath(server.remotePath);
  const stage = `/tmp/siteforge-rollback-${Date.now().toString(36)}`;
  const script = [
    'set -eu',
    `BACKUP_DIR=${dir}`,
    `NAME=${shQuote(name)}`,
    `TARGET=${shQuote(target)}`,
    REMOTE_PATH_GUARD,
    `STAGE=${shQuote(stage)}`,
    'if [ -z "$NAME" ]; then NAME=$(ls -1t "$BACKUP_DIR"/release-*.tgz 2>/dev/null | head -1); fi',
    'if [ -z "$NAME" ] || [ ! -f "$BACKUP_DIR/$NAME" ]; then echo "SITEFORGE_ERROR: 没有可用备份" >&2; exit 21; fi',
    'mkdir -p "$STAGE"',
    'tar -xzf "$BACKUP_DIR/$NAME" -C "$STAGE"',
    'test -f "$STAGE/index.html"',
    'mkdir -p "$TARGET"',
    'if command -v rsync >/dev/null 2>&1; then rsync -a --delete "$STAGE"/ "$TARGET"/; else find "$TARGET" -mindepth 1 -maxdepth 1 -exec rm -rf {} +; cp -a "$STAGE"/. "$TARGET"/; fi',
    'rm -rf "$STAGE"',
    'echo "SITEFORGE_ROLLBACK_OK $NAME"',
  ].join('\n');
  jobStep(job, `回滚「${server.name}」到 ${name || '最近一次备份'}`);
  const result = await sshExec(server, script, {
    timeoutMs: 5 * 60 * 1000,
    onStdout: (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) jobInfo(job, line.trim()); },
    onStderr: (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) jobWarn(job, line.trim()); },
  });
  if (result.code !== 0 || !/SITEFORGE_ROLLBACK_OK/.test(result.stdout)) {
    throw new Error(friendlySshError(result.stderr, result.code));
  }
  const used = (result.stdout.match(/SITEFORGE_ROLLBACK_OK\s+(\S+)/) || [])[1] || name;
  jobOk(job, `回滚完成：${used}`);
  return { ok: true, backup: used };
}

export async function checkUrl(url) {
  return verifyHttp(url);
}

export { sleep };
