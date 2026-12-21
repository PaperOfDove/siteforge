/**
 * 配置存储：config.json 保存站点/服务器/偏好；secrets.json 单独保存
 * GitHub Token 与 SSH 私钥（绝不下发到浏览器）。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_FILE, SECRETS_FILE, HOME_DIR, ensureRuntimeDirs } from './paths.mjs';
import { randomId, isoNow, HttpError, atomicWriteFile } from './util.mjs';

const CONFIG_VERSION = 1;

function defaults() {
  return {
    version: CONFIG_VERSION,
    createdAt: isoNow(),
    activeSiteId: null,
    sites: [],
    servers: [],
    github: {
      login: '',
      name: '',
      avatar: '',
      clientId: '',
      scopes: '',
      connectedAt: '',
    },
    settings: {
      theme: 'auto',
      githubApiBase: 'https://api.github.com',
      githubIp: '',
      githubWebIp: '',
      defaultDeployMode: 'local',
    },
    history: [],
  };
}

function mergeDefaults(target, base) {
  if (Array.isArray(base)) return Array.isArray(target) ? target : base;
  if (base && typeof base === 'object') {
    const out = (target && typeof target === 'object' && !Array.isArray(target)) ? { ...target } : {};
    for (const [key, value] of Object.entries(base)) {
      if (!(key in out)) out[key] = value;
      else if (value && typeof value === 'object' && !Array.isArray(value)) out[key] = mergeDefaults(out[key], value);
    }
    return out;
  }
  return target === undefined ? base : target;
}

let config = defaults();
let secrets = { githubToken: '', serverKeys: {} };
let loaded = false;
let writeChain = Promise.resolve();

export async function initStore() {
  ensureRuntimeDirs();
  await loadConfig();
  await loadSecrets();
  loaded = true;
  return config;
}

async function loadConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    config = mergeDefaults(parsed, defaults());
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 配置损坏时备份并用默认值继续，避免工具完全打不开
      try {
        await fsp.rename(CONFIG_FILE, `${CONFIG_FILE}.broken-${Date.now()}`);
      } catch { /* ignore */ }
      try { console.warn('[config] 配置损坏，已重置：' + e.message); } catch { /* ignore */ }
    }
    config = defaults();
  }
  normalizeConfig();
}

async function loadSecrets() {
  const empty = () => ({ githubToken: '', serverKeys: {} });
  let raw;
  try {
    raw = await fsp.readFile(SECRETS_FILE, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') {
      // 只有「文件不存在」才初始化为空；其它错误（占用、权限等）绝不能静默覆盖原文件
      const backup = `${SECRETS_FILE}.broken-${Date.now()}`;
      try {
        await fsp.rename(SECRETS_FILE, backup);
        console.warn(`[secrets] 读取失败，已备份为 ${path.basename(backup)} 并重置：${e.message}`);
      } catch (e2) {
        // 连备份都做不到时宁可启动失败，也不要在内存里放空密钥后再把原文件覆盖掉
        throw new Error(`读取 secrets.json 失败（${e.message}），为避免覆盖原有密钥已停止启动。请检查文件权限或占用后重试`);
      }
      secrets = empty();
      return;
    }
    secrets = empty();
    return;
  }
  try {
    secrets = JSON.parse(raw);
  } catch (e) {
    // 文件损坏：先备份原文件再重置，绝不直接覆盖
    const backup = `${SECRETS_FILE}.broken-${Date.now()}`;
    try {
      await fsp.rename(SECRETS_FILE, backup);
      console.warn(`[secrets] 内容损坏，已备份为 ${path.basename(backup)} 并重置：${e.message}`);
    } catch (e2) {
      throw new Error(`secrets.json 内容损坏（${e.message}），备份失败（${e2.message}），为避免覆盖原有密钥已停止启动`);
    }
    secrets = empty();
    return;
  }
  if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
    // 合法 JSON 但不是对象（null / 数组 / 字符串）：按损坏处理，先备份再重置
    const backup = `${SECRETS_FILE}.broken-${Date.now()}`;
    try {
      await fsp.rename(SECRETS_FILE, backup);
      console.warn(`[secrets] 内容结构异常，已备份为 ${path.basename(backup)} 并重置`);
    } catch (e2) {
      throw new Error(`secrets.json 结构异常，备份失败（${e2.message}），为避免覆盖原有密钥已停止启动`);
    }
    secrets = empty();
    return;
  }
  if (!secrets.serverKeys || typeof secrets.serverKeys !== 'object') secrets.serverKeys = {};
  if (typeof secrets.githubToken !== 'string') secrets.githubToken = '';
}

function normalizeConfig(target = config) {
  if (!Array.isArray(target.sites)) target.sites = [];
  if (!Array.isArray(target.servers)) target.servers = [];
  if (!Array.isArray(target.history)) target.history = [];
  for (const site of target.sites) {
    site.id ||= randomId('site_');
    site.repo ||= { owner: '', name: '', branch: 'main', pagesBranch: 'gh-pages', customDomain: '' };
  }
  for (const server of target.servers) {
    server.id ||= randomId('srv_');
    server.port = Number(server.port) || 22;
    server.authType ||= 'keyFile';
    server.deployMode ||= 'rsync';
  }
  target.settings ||= {};
  target.settings.githubApiBase ||= 'https://api.github.com';
}

export function getConfig() {
  return config;
}

export function getSettings() {
  return config.settings;
}

export async function updateConfig(mutator) {
  if (!loaded) throw new Error('store 尚未初始化');
  const task = writeChain.then(async () => {
    // 先在副本上改，写盘成功后再替换内存引用：写失败时界面不会出现「已保存」的假象
    const draft = structuredClone(config);
    const result = await mutator(draft);
    const next = (result && typeof result === 'object') ? result : draft;
    normalizeConfig(next);
    await atomicWriteFile(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', 0o600);
    config = next;
  });
  writeChain = task.catch(() => {});
  await task;
  return config;
}

export function getSecrets() {
  return secrets;
}

export async function updateSecrets(mutator) {
  const task = writeChain.then(async () => {
    const draft = structuredClone(secrets);
    await mutator(draft);
    if (!draft.serverKeys || typeof draft.serverKeys !== 'object') draft.serverKeys = {};
    if (typeof draft.githubToken !== 'string') draft.githubToken = '';
    await atomicWriteFile(SECRETS_FILE, JSON.stringify(draft, null, 2) + '\n', 0o600);
    secrets = draft;
  });
  writeChain = task.catch(() => {});
  await task;
  return secrets;
}

export function githubConnected() {
  return Boolean(secrets.githubToken);
}

export function publicGithub() {
  const g = config.github || {};
  return {
    connected: githubConnected(),
    login: g.login || '',
    name: g.name || '',
    avatar: g.avatar || '',
    clientId: g.clientId || '',
    scopes: g.scopes || '',
    connectedAt: g.connectedAt || '',
    canCreateRepos: true,
  };
}

export async function saveGithubProfile(profile) {
  await updateConfig((cfg) => {
    cfg.github = {
      ...cfg.github,
      login: profile.login || '',
      name: profile.name || '',
      avatar: profile.avatar || '',
      scopes: profile.scopes || '',
      connectedAt: profile.connectedAt || cfg.github.connectedAt || '',
    };
  });
}

export async function clearGithub() {
  await updateSecrets((s) => { s.githubToken = ''; });
  await updateConfig((cfg) => {
    cfg.github = { clientId: cfg.github.clientId || '', login: '', name: '', avatar: '', scopes: '', connectedAt: '' };
  });
}

export function findSite(id) {
  return config.sites.find((s) => s.id === id) || null;
}

export function activeSite() {
  return findSite(config.activeSiteId) || null;
}

export function requireSite(id) {
  const site = findSite(id || config.activeSiteId);
  if (!site) throw new HttpError(404, '尚未选择站点', 'SITE_REQUIRED');
  return site;
}

export function findServer(id) {
  return config.servers.find((s) => s.id === id) || null;
}

export function requireServer(id) {
  const server = findServer(id);
  if (!server) throw new HttpError(404, '服务器不存在', 'SERVER_NOT_FOUND');
  return server;
}

/** 公开展示用的服务器对象：剔除私钥内容，只保留是否已配置 */
export function publicServer(server) {
  if (!server) return null;
  const keyText = secrets.serverKeys?.[server.id] || '';
  const hasFileKey = Boolean(server.keyPath) && fs.existsSync(server.keyPath);
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: Number(server.port) || 22,
    user: server.user,
    authType: server.authType || 'keyFile',
    keyPath: server.keyPath || '',
    keyConfigured: server.authType === 'keyText' ? Boolean(keyText) : (server.authType === 'agent' ? true : hasFileKey),
    keyPreview: keyText ? '已保存私钥（••••）' : (hasFileKey ? '使用本地密钥文件' : ''),
    remotePath: server.remotePath || '',
    hostFingerprint: server.hostFingerprint || '',
    url: server.url || '',
    deployMode: server.deployMode || 'rsync',
    postCommand: server.postCommand || '',
    enabled: server.enabled !== false,
    note: server.note || '',
    lastDeployAt: server.lastDeployAt || '',
    lastDeployStatus: server.lastDeployStatus || '',
    backupKeep: Number(server.backupKeep) || 5,
    createdAt: server.createdAt || '',
  };
}

export function serverPrivateKey(server) {
  if (!server) return '';
  if (server.authType === 'keyText') return secrets.serverKeys?.[server.id] || '';
  if (server.authType === 'keyFile' && server.keyPath) {
    try { return fs.readFileSync(server.keyPath, 'utf8'); } catch { return ''; }
  }
  return '';
}

export async function setServerKey(serverId, keyText) {
  await updateSecrets((s) => {
    s.serverKeys ||= {};
    if (keyText) s.serverKeys[serverId] = String(keyText).replace(/\r\n/g, '\n');
    else delete s.serverKeys[serverId];
  });
}

export async function removeServerKey(serverId) {
  await updateSecrets((s) => {
    if (s.serverKeys) delete s.serverKeys[serverId];
  });
}

export async function addHistory(entry) {
  await updateConfig((cfg) => {
    cfg.history.unshift({ id: randomId('dep_'), at: isoNow(), ...entry });
    cfg.history = cfg.history.slice(0, 40);
  });
}

export function homeDir() {
  return HOME_DIR;
}
