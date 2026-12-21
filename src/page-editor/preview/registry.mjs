/**
 * 预览产物注册表、发布（staging + 原子 rename）、保留最近 2 个、启动清理，
 * 以及 `/page-editor-preview/<siteId>/<previewId>/*` 只读静态服务（与现有 /preview 同等
 * sandbox CSP 与路径/敏感文件拦截；无令牌只读，但受 server.mjs 的全局 Host 校验保护）。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, mimeFor, isPathInsideReal } from '../../util.mjs';
import { isSensitiveFile } from '../../projects.mjs';
import {
  PREVIEW_SANDBOX_CSP, needsSandbox, isBlockedRelPath,
  rewritePreviewHtml, rewritePreviewCss,
} from '../preview-policy.mjs';
import { assertSiteId, resolveSafePath, ensureDataDir } from '../tx.mjs';
import { previewPaths, cleanupWorkspaceTempFiles } from './workspace.mjs';

export const PREVIEW_RETENTION = { maxPreviews: 2 };
export const MAX_ARTIFACT_FILES = 50000;
export const MAX_ARTIFACT_BYTES = 500 * 1024 * 1024;

const PREVIEW_ID_RE = /^[0-9a-f]{16}$/;
const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']);
const STATIC_ROOT_EXCLUDED_DIRS = new Set([
  'node_modules', '.git', '.siteforge', '.astro', '.vercel', '.netlify', '.cache',
  'logs', 'coverage', '.github', '.idea', '.vscode', '.turbo', '.next', '.nuxt',
  '.svelte-kit', 'dist', 'build', '_site', 'out', '.vitepress', '.vuepress',
]);
const STATIC_ROOT_EXCLUDED_FILES = new Set([
  'package.json', 'npm-shrinkwrap.json', 'tsconfig.json', 'jsconfig.json',
  'astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'astro.config.cjs', 'astro.config.mts',
  'vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.cjs',
]);

function encodePagePath(pagePath) {
  const raw = String(pagePath || '');
  const segs = raw.split('/').filter(Boolean);
  if (segs.some((seg) => seg === '.' || seg === '..' || seg.includes('\\') || seg.includes('\0'))) return '';
  return segs.map((seg) => encodeURIComponent(seg)).join('/');
}

/** 构造预览 URL：/page-editor-preview/<siteId>/<previewId>/<pagePath> */
export function previewUrlFor({ siteId, previewId, pagePath = '' } = {}) {
  const base = `/page-editor-preview/${encodeURIComponent(String(siteId || ''))}/${encodeURIComponent(String(previewId || ''))}/`;
  const encoded = encodePagePath(pagePath);
  if (!encoded) return base;
  return `${base}${encoded}${String(pagePath).endsWith('/') ? '/' : ''}`;
}

/* ------------------------------------------------------------------ */
/* 内存注册表                                                          */
/* ------------------------------------------------------------------ */

export function createPreviewRegistry(options = {}) {
  const maxPreviews = Number.isFinite(Number(options.maxPreviews)) && Number(options.maxPreviews) >= 1
    ? Math.floor(Number(options.maxPreviews)) : PREVIEW_RETENTION.maxPreviews;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  /** previewId -> entry { previewId, siteId, outDir, pagePath, createdAt, files, size, builtAt } */
  const entries = new Map();
  /** siteId -> [previewId...] newest first */
  const orders = new Map();

  const publicView = (entry) => ({
    previewId: entry.previewId,
    siteId: entry.siteId,
    pagePath: entry.pagePath || '',
    previewUrl: previewUrlFor({ siteId: entry.siteId, previewId: entry.previewId, pagePath: entry.pagePath || '' }),
    createdAt: entry.createdAt,
    builtAt: entry.builtAt || entry.createdAt,
    files: entry.files,
    size: entry.size,
  });

  const remove = (previewId) => {
    const entry = entries.get(previewId);
    if (!entry) return null;
    entries.delete(previewId);
    const order = orders.get(entry.siteId);
    if (order) {
      const next = order.filter((id) => id !== previewId);
      if (next.length) orders.set(entry.siteId, next);
      else orders.delete(entry.siteId);
    }
    return entry;
  };

  const register = (entry) => {
    if (!entry || !PREVIEW_ID_RE.test(String(entry.previewId || ''))) {
      throw new HttpError(400, 'previewId 不合法', 'PREVIEW_ID_INVALID');
    }
    const siteId = assertSiteId(entry.siteId);
    if (!entry.outDir || typeof entry.outDir !== 'string') {
      throw new HttpError(400, '预览产物目录不合法', 'PREVIEW_ENTRY_INVALID');
    }
    if (entries.has(entry.previewId)) {
      throw new HttpError(409, 'previewId 冲突', 'PREVIEW_ID_CONFLICT');
    }
    const normalized = {
      previewId: entry.previewId,
      siteId,
      outDir: path.resolve(entry.outDir),
      pagePath: String(entry.pagePath || ''),
      createdAt: entry.createdAt || new Date(now()).toISOString(),
      builtAt: entry.builtAt || entry.createdAt || new Date(now()).toISOString(),
      files: Number(entry.files) || 0,
      size: Number(entry.size) || 0,
    };
    entries.set(normalized.previewId, normalized);
    const order = orders.get(siteId) || [];
    order.unshift(normalized.previewId);
    const removed = [];
    while (order.length > maxPreviews) {
      const oldId = order.pop();
      const oldEntry = entries.get(oldId);
      if (oldEntry) {
        entries.delete(oldId);
        removed.push(oldEntry);
      }
    }
    orders.set(siteId, order);
    return { entry: normalized, removed };
  };

  const get = (previewId) => entries.get(String(previewId || '')) || null;
  const getForSite = (siteId, previewId) => {
    const entry = entries.get(String(previewId || ''));
    return entry && entry.siteId === siteId ? entry : null;
  };
  const list = (siteId) => (orders.get(siteId) || [])
    .map((id) => entries.get(id))
    .filter(Boolean)
    .map(publicView);
  const clearSite = (siteId) => {
    const order = orders.get(siteId) || [];
    const removed = [];
    for (const id of order) {
      const entry = entries.get(id);
      if (entry) { entries.delete(id); removed.push(entry); }
    }
    orders.delete(siteId);
    return removed;
  };
  const clear = () => { entries.clear(); orders.clear(); };
  const size = () => entries.size;

  return { maxPreviews, register, remove, get, getForSite, list, clearSite, clear, size, publicView };
}

let defaultRegistry = null;

export function getDefaultPreviewRegistry() {
  if (!defaultRegistry) defaultRegistry = createPreviewRegistry();
  return defaultRegistry;
}

export function resetDefaultPreviewRegistryForTests() {
  if (defaultRegistry) defaultRegistry.clear();
  defaultRegistry = null;
}

/* ------------------------------------------------------------------ */
/* 产物发布（staging + 原子 rename；保留最近 2 个）                    */
/* ------------------------------------------------------------------ */

async function copyArtifactTree({ sourceDir, stagingDir, workspaceRoot, filterWorkspaceRoot, signal, onFile }) {
  const sourceReal = await fsp.realpath(path.resolve(sourceDir));
  const rootReal = await fsp.realpath(path.resolve(workspaceRoot));
  if (!isPathInsideReal(sourceReal, rootReal)) {
    throw new HttpError(400, '产物目录不在预览工作区内', 'ARTIFACT_OUTSIDE_WORKSPACE');
  }
  const stagingRels = new Set();
  const walk = async (absDir, relDir) => {
    if (signal?.aborted) { const err = new Error('预览构建已取消'); err.code = 'CANCELED'; throw err; }
    let entries;
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) continue; // 不跟随/不发布符号链接
      if (filterWorkspaceRoot) {
        const lowerName = entry.name.toLowerCase();
        if (entry.isDirectory()) {
          if (!relDir && STATIC_ROOT_EXCLUDED_DIRS.has(lowerName)) continue;
          if (entry.name.startsWith('.')) continue;
          if (isBlockedRelPath(rel)) continue;
        } else if (entry.isFile()) {
          if (entry.name.startsWith('.')) continue;
          if (STATIC_ROOT_EXCLUDED_FILES.has(lowerName)) continue;
          if (LOCKFILE_NAMES.has(lowerName)) continue;
          if (/\.(?:md|markdown)$/i.test(entry.name)) continue;
          if (/^\.sf-/i.test(entry.name) || /\.tmp$/i.test(entry.name) || entry.name.endsWith('~') || /\.swp$/i.test(entry.name)) continue;
          if (isSensitiveFile(rel) || isBlockedRelPath(rel)) continue;
        }
      } else if (isBlockedRelPath(rel)) {
        continue; // 构建产物中的敏感/危险路径不发布
      }
      if (entry.isDirectory()) {
        await walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try { stat = await fsp.lstat(abs); } catch { continue; }
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      await onFile({ rel, abs, size: stat.size, stagingDir, stagingRels });
    }
  };
  await walk(sourceReal, '');
}

/**
 * 将工作区产物原子发布到 previews/<previewId>/ 并注册；保留最近 maxPreviews 个（默认 2）。
 * 失败/取消不注册、不删除旧预览；staging 目录清理。
 */
export async function publishPreviewArtifacts(options = {}) {
  const { siteId, homeDir, workspaceRoot, sourceOutDir, filterWorkspaceRoot = false, pagePath = '', signal = null } = options;
  const id = assertSiteId(siteId);
  const registry = options.registry || getDefaultPreviewRegistry();
  const now = typeof options.now === 'function' ? options.now : () => (typeof options.now === 'number' ? options.now : Date.now());
  const paths = previewPaths(id, { homeDir });
  const checkCanceled = () => {
    if (signal?.aborted) { const err = new Error('预览构建已取消'); err.code = 'CANCELED'; throw err; }
    if (typeof options.checkCanceled === 'function') options.checkCanceled();
  };
  checkCanceled();
  if (!workspaceRoot || !sourceOutDir) throw new HttpError(400, '缺少产物目录', 'ARTIFACT_INVALID');
  const workspaceReal = await fsp.realpath(path.resolve(workspaceRoot));
  let sourceStat;
  try { sourceStat = await fsp.lstat(path.resolve(sourceOutDir)); } catch {
    throw new HttpError(422, '构建产物目录不存在', 'ARTIFACT_INVALID');
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new HttpError(422, '构建产物目录异常', 'ARTIFACT_INVALID');
  }
  const sourceReal = await fsp.realpath(path.resolve(sourceOutDir));
  if (!isPathInsideReal(sourceReal, workspaceReal)) {
    throw new HttpError(403, '构建产物目录不在预览工作区内', 'ARTIFACT_OUTSIDE_WORKSPACE');
  }

  let previewId = '';
  do { previewId = crypto.randomBytes(8).toString('hex'); } while (registry.get(previewId));
  const targetDir = path.join(paths.previewsDir, previewId);
  const stagingDir = path.join(paths.previewsDir, `.sf-publish-${crypto.randomBytes(6).toString('hex')}`);
  await ensureDataDir(paths.previewsDir);
  await ensureDataDir(stagingDir);

  let fileCount = 0;
  let totalSize = 0;
  const copiedRels = new Set();
  let renamed = false;
  try {
    await copyArtifactTree({
      sourceDir: sourceReal,
      stagingDir,
      workspaceRoot: workspaceReal,
      filterWorkspaceRoot,
      signal,
      onFile: async ({ rel, abs, size }) => {
        checkCanceled();
        if (fileCount + 1 > MAX_ARTIFACT_FILES || totalSize + size > MAX_ARTIFACT_BYTES) {
          throw new HttpError(413, '预览产物超过文件数/大小上限', 'PREVIEW_TOO_LARGE');
        }
        const dest = path.join(stagingDir, rel);
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(abs, dest);
        copiedRels.add(rel);
        fileCount += 1;
        totalSize += size;
      },
    });
    checkCanceled();
    // 产物校验：必须有 index.html（且不能是符号链接/目录）
    const indexAbs = path.join(stagingDir, 'index.html');
    let indexStat;
    try { indexStat = await fsp.lstat(indexAbs); } catch {
      throw new HttpError(422, '预览产物缺少 index.html', 'ARTIFACT_INVALID');
    }
    if (indexStat.isSymbolicLink() || !indexStat.isFile()) {
      throw new HttpError(422, '预览产物 index.html 不是普通文件', 'ARTIFACT_INVALID');
    }
    checkCanceled();
    await fsp.rename(stagingDir, targetDir);
    renamed = true;
    // 发布前最后一道取消检查：取消/中止不得注册预览
    checkCanceled();
  } catch (e) {
    try {
      await fsp.rm(renamed ? targetDir : stagingDir, { recursive: true, force: true });
    } catch { /* ignore */ }
    throw e;
  }

  let registered;
  try {
    registered = registry.register({
      previewId, siteId: id, outDir: targetDir, pagePath,
      createdAt: new Date(now()).toISOString(),
      builtAt: new Date(now()).toISOString(),
      files: fileCount, size: totalSize,
    });
  } catch (e) {
    try { await fsp.rm(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
  // 清理超出保留数的旧预览目录（仅在本次发布成功后）
  const previewsRootReal = await fsp.realpath(paths.previewsDir).catch(() => path.resolve(paths.previewsDir));
  const removedPreviews = [];
  for (const old of registered.removed) {
    try {
      const oldAbs = path.resolve(old.outDir);
      if (oldAbs !== path.resolve(targetDir) && isPathInsideReal(oldAbs, previewsRootReal)) {
        await fsp.rm(oldAbs, { recursive: true, force: true });
      }
    } catch { /* 清理旧预览失败不影响新预览 */ }
    removedPreviews.push(old.previewId);
  }
  return {
    ...registry.publicView(registered.entry),
    removedPreviews,
  };
}

/* ------------------------------------------------------------------ */
/* 只读预览路由（/page-editor-preview/<siteId>/<previewId>/*）         */
/* ------------------------------------------------------------------ */

/**
 * 处理 `/page-editor-preview/...` GET 请求；返回 true 表示已处理（含 404）。
 * 调用方（server.mjs）已做全局 Host 校验；此路由无需令牌、只读。
 */
export async function handlePreviewRequest(req, res, url, options = {}) {
  const { registry = getDefaultPreviewRegistry(), findSite = null, sendText, baseHeaders } = options;
  const pathname = url.pathname;
  if (!pathname.startsWith('/page-editor-preview/')) return false;
  const match = pathname.match(/^\/page-editor-preview\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
  if (!match) { sendText(res, 404, 'Preview not found'); return true; }
  let siteId;
  let previewId;
  try {
    siteId = decodeURIComponent(match[1]);
    previewId = decodeURIComponent(match[2]);
  } catch {
    sendText(res, 400, 'Bad Request');
    return true;
  }
  if (typeof findSite === 'function' && !findSite(siteId)) {
    sendText(res, 404, 'Preview not found');
    return true;
  }
  if (!PREVIEW_ID_RE.test(previewId)) {
    sendText(res, 404, 'Preview not found');
    return true;
  }
  const entry = registry.getForSite(siteId, previewId);
  if (!entry || !entry.outDir) {
    sendText(res, 404, 'Preview not found');
    return true;
  }
  let relRaw;
  try { relRaw = decodeURIComponent(match[3] || ''); } catch {
    sendText(res, 400, 'Bad Request');
    return true;
  }
  // 与现有 /preview 一致的敏感文件/危险目录拦截（含 .git/.env/secrets/node_modules 等）
  const relForBlock = relRaw.replaceAll('\\', '/');
  if (isBlockedRelPath(relForBlock)) {
    sendText(res, 404, 'Not Found');
    return true;
  }
  const prefix = `/page-editor-preview/${siteId}/${previewId}/`;

  const sendNotFound = async () => {
    try {
      const fb = await resolveSafePath(entry.outDir, '404.html', { mustExist: false });
      if (fb.exists && !fb.isDirectory) {
        const body = await fsp.readFile(fb.abs);
        res.writeHead(404, baseHeaders({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': PREVIEW_SANDBOX_CSP,
        }));
        res.end(body);
        return;
      }
    } catch { /* ignore */ }
    sendText(res, 404, 'Not Found');
  };

  const strippedRaw = relForBlock.replace(/^\/+/, '');
  const stripped = strippedRaw.length > 1 ? strippedRaw.replace(/\/+$/, '') : strippedRaw;
  let targetRel = (stripped === '' || stripped === '.') ? 'index.html' : stripped;
  let resolved;
  try {
    resolved = await resolveSafePath(entry.outDir, targetRel, { mustExist: false, allowDirectory: true });
    if (resolved.exists && resolved.isDirectory) {
      targetRel = targetRel.replace(/\/+$/, '') + '/index.html';
      resolved = await resolveSafePath(entry.outDir, targetRel, { mustExist: false, allowDirectory: false });
    }
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) {
      await sendNotFound();
      return true;
    }
    // 路径穿越（../、%2e%2e）、反斜杠、符号链接、ADS、保留名等一律拒绝
    sendText(res, 403, 'Forbidden');
    return true;
  }
  if (!resolved.exists || resolved.isDirectory) {
    await sendNotFound();
    return true;
  }

  const full = resolved.abs;
  let type;
  try { type = mimeFor(full); } catch { type = 'application/octet-stream'; }
  try {
    if (type.startsWith('text/html')) {
      const html = await fsp.readFile(full, 'utf8');
      const rewritten = rewritePreviewHtml(html, prefix);
      res.writeHead(200, baseHeaders({
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': PREVIEW_SANDBOX_CSP,
      }));
      res.end(rewritten);
      return true;
    }
    if (type.startsWith('text/css')) {
      const css = await fsp.readFile(full, 'utf8');
      const rewritten = rewritePreviewCss(css, prefix);
      res.writeHead(200, baseHeaders({
        'Content-Type': type,
        'Cache-Control': 'no-store',
      }));
      res.end(rewritten);
      return true;
    }
    const headers = baseHeaders({ 'Content-Type': type, 'Cache-Control': 'no-store' });
    if (needsSandbox(type)) headers['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
    res.writeHead(200, headers);
    fs.createReadStream(full).pipe(res);
    return true;
  } catch {
    if (!res.headersSent) sendText(res, 404, 'Not Found');
    else { try { res.end(); } catch { /* ignore */ } }
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* 启动清理                                                            */
/* ------------------------------------------------------------------ */

/**
 * 启动清理：内存注册表随重启清空；清理所有站点 previews/ 下残留的预览产物与
 * 未完成发布 staging 目录，以及工作区 `.sf-tmp-*` 临时文件；
 * 保留 workspace/ 与 deps.json/workspace-state.json（依赖可跨重启复用）。
 */
export async function cleanupPreviewDataOnStartup({ homeDir } = {}) {
  const sitesRoot = path.join(homeDir || '', 'page-editor', 'sites');
  const report = { cleanedSites: 0, removedEntries: 0, removedTempFiles: 0, errors: [] };
  let siteDirs = [];
  try {
    siteDirs = await fsp.readdir(sitesRoot, { withFileTypes: true });
  } catch {
    return report;
  }
  for (const dirent of siteDirs) {
    if (!dirent.isDirectory()) continue;
    const siteId = dirent.name;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) continue;
    const paths = previewPaths(siteId, { homeDir });
    let changed = false;
    let entries = [];
    try { entries = await fsp.readdir(paths.previewsDir); } catch { entries = []; }
    for (const name of entries) {
      try {
        await fsp.rm(path.join(paths.previewsDir, name), { recursive: true, force: true });
        report.removedEntries += 1;
        changed = true;
      } catch (e) {
        report.errors.push({ siteId, entry: name, message: e?.message || String(e) });
      }
    }
    try {
      const removedTemp = await cleanupWorkspaceTempFiles(paths.workspaceDir);
      if (removedTemp) { report.removedTempFiles += removedTemp; changed = true; }
    } catch { /* ignore */ }
    // 清理预览根目录下残留的 .sf-* 临时项（保留 workspace/deps.json/workspace-state.json/previews）
    try {
      const rootEntries = await fsp.readdir(paths.previewDir, { withFileTypes: true });
      for (const item of rootEntries) {
        if (!item.name.startsWith('.sf-')) continue;
        try {
          await fsp.rm(path.join(paths.previewDir, item.name), { recursive: true, force: true });
          report.removedTempFiles += 1;
          changed = true;
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    if (changed) report.cleanedSites += 1;
  }
  return report;
}
