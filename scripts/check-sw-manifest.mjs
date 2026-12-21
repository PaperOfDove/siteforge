#!/usr/bin/env node
/**
 * 零依赖预缓存清单校验脚本（Phase 5A/5B）。
 *
 * 校验内容（供本地 verify / CI 使用）：
 *  - 解析 public/sw.js 的显式 CACHE_VERSION 与 PRECACHE_URLS 字符串数组；
 *  - 拒绝 /、/index.html、/api/*、/preview/*、/site-assets/*、/page-editor-preview/*、构建产物等禁止进入 precache 的条目；
 *  - 校验 precache 条目全部为安全站内路径且对应 public/ 文件真实存在；
 *  - 解析 offline.html 的静态引用（stylesheet / script / icon 等）、offline.js 及其静态 import 图
 *    （Phase 5B 含 drafts.js/hash.js/offline-cache.js 等离线草稿编辑依赖闭包）、
 *    manifest 与其声明的图标，要求离线壳依赖闭包完整进入 precache；
 *  - 拒绝离线壳闭包引入在线编辑器/API/核心模块（api.js/editor.js/workspace.js/core.js 等），
 *    防止离线壳把带令牌/在线依赖带入 precache；
 *  - 拒绝缺失条目、无对应文件、重复条目、未被离线壳依赖的多余条目（含 manifest/图标/静态资源）。
 *
 * 用法：node scripts/check-sw-manifest.mjs [--root <repoRoot>]
 * 退出码：0 全部通过；1 存在问题（输出清晰清单）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');

const FORBIDDEN_EXACT = new Set(['/', '/index.html', '/index.htm', '/api', '/preview', '/site-assets', '/page-editor-preview']);
const FORBIDDEN_PREFIXES = [
  '/api/', '/preview/', '/site-assets/', '/page-editor-preview/',
  '/dist/', '/build/', '/node_modules/', '/.git/', '/.siteforge/', '/_astro/',
];
const OFFLINE_HTML = '/page-editor/offline.html';
const OFFLINE_JS = '/page-editor/offline.js';
const OFFLINE_CSS = '/page-editor/offline.css';
const MANIFEST_URL = '/page-editor/manifest.webmanifest';
// Phase 5B：离线壳允许依赖的同源编辑器纯模块白名单（仅离线缓存/草稿结构所需；不含 api/editor/workspace/core）
const ALLOWED_OFFLINE_EDITOR_MODULES = new Set([
  '/js/page-editor/drafts.js',
  '/js/page-editor/hash.js',
  '/js/page-editor/offline-cache.js',
]);

function stripJsComments(text) {
  return String(text ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function isForbiddenPrecacheUrl(url) {
  if (FORBIDDEN_EXACT.has(url)) return '禁止缓存的入口/路径';
  if (FORBIDDEN_PREFIXES.some((prefix) => url.startsWith(prefix))) return '禁止缓存的路径前缀';
  if (url.includes('token') || url.includes('secret') || url.includes('.env')) return '疑似令牌/敏感文件';
  return '';
}

/** 校验并规范化站内静态 URL；返回 {ok, pathname} 或 {ok:false, error} */
function normalizeStaticUrl(raw) {
  if (typeof raw !== 'string' || !raw) return { ok: false, error: 'URL 为空' };
  if (/\s/.test(raw)) return { ok: false, error: 'URL 不能包含空白' };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('//')) return { ok: false, error: '必须为站内根相对路径' };
  if (raw.includes('\\') || raw.includes('?') || raw.includes('#')) return { ok: false, error: '预缓存 URL 不允许反斜杠/查询串/片段' };
  if (!raw.startsWith('/')) return { ok: false, error: '必须以 / 开头' };
  if (raw.split('/').some((seg) => seg === '..' || seg === '.')) return { ok: false, error: '不允许 . 或 .. 路径段' };
  return { ok: true, pathname: raw };
}

function publicFileFor(root, urlPath) {
  const rel = urlPath.replace(/^\/+/, '');
  const publicDir = path.resolve(root, 'public');
  const abs = path.resolve(publicDir, ...rel.split('/'));
  const relative = path.relative(publicDir, abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return abs;
}

function fileExistsRegular(abs) {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function parsePrecache(swText) {
  const errors = [];
  const versionMatch = swText.match(/(?:const|let|var)\s+CACHE_VERSION\s*=\s*(['"`])([^'"`]+)\1\s*;/);
  const cacheVersion = versionMatch ? versionMatch[2] : '';
  if (!cacheVersion) errors.push('sw.js 缺少显式 CACHE_VERSION 常量声明');
  const arrMatch = swText.match(/(?:const|let|var)\s+PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]\s*;/);
  if (!arrMatch) {
    errors.push('sw.js 缺少显式 PRECACHE_URLS 数组声明');
    return { errors, cacheVersion, urls: [], duplicates: [] };
  }
  let body = arrMatch[1]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const urls = [];
  const stringRe = /(['"])((?:\\.|(?!\1)[^\\])*)\1/g;
  const withoutStrings = body.replace(stringRe, (match, quote, value) => {
    urls.push(value);
    return '';
  });
  const leftover = withoutStrings.replace(/,/g, '').trim();
  if (leftover) errors.push(`PRECACHE_URLS 只能包含显式字符串字面量（发现非字面量内容：${leftover.slice(0, 40)}）`);
  if (!urls.length) errors.push('PRECACHE_URLS 为空');
  const seen = new Set();
  const duplicates = [];
  for (const url of urls) {
    if (seen.has(url)) duplicates.push(url);
    seen.add(url);
  }
  if (duplicates.length) errors.push(`PRECACHE_URLS 存在重复条目：${duplicates.join('、')}`);
  return { errors, cacheVersion, urls, duplicates };
}

function pngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  for (let i = 0; i < sig.length; i += 1) if (buffer[i] !== sig[i]) return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function extractHtmlAssetRefs(htmlText) {
  const refs = [];
  const external = [];
  const tagRe = /<(script|link|img)\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(htmlText))) {
    const tag = m[0];
    const attrRe = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    let am;
    while ((am = attrRe.exec(tag))) {
      const ref = String(am[1] ?? am[2] ?? am[3] ?? '').trim();
      if (!ref) continue;
      if (/^(?:data:|blob:|#|mailto:|tel:)/i.test(ref)) continue;
      if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(ref)) {
        external.push(ref);
        continue;
      }
      let resolved;
      try {
        resolved = new URL(ref, 'http://local/page-editor/offline.html').pathname;
      } catch {
        external.push(ref);
        continue;
      }
      if (!refs.includes(resolved)) refs.push(resolved);
    }
  }
  return { refs, external };
}

function extractJsImports(jsText) {
  const clean = stripJsComments(jsText);
  const imports = [];
  const dynamic = /\bimport\s*\(/.test(clean);
  const patterns = [
    /(?:^|[;\n])\s*import\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /(?:^|[;\n])\s*export\s+[^'";]*?\s+from\s+['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(clean))) {
      if (!imports.includes(m[1])) imports.push(m[1]);
    }
  }
  return { imports, dynamic };
}

export function checkSwManifest({ root = DEFAULT_ROOT } = {}) {
  const resolvedRoot = path.resolve(root);
  const errors = [];
  const sections = {
    missingPrecache: [],
    extraPrecache: [],
    nonexistentPrecache: [],
    forbiddenPrecache: [],
    invalidUrls: [],
    missingFiles: [],
    manifest: [],
    imports: [],
    html: [],
  };
  const swPath = path.join(resolvedRoot, 'public', 'sw.js');
  let swText = '';
  try {
    swText = fs.readFileSync(swPath, 'utf8');
  } catch {
    sections.missingFiles.push('public/sw.js（不存在或不可读）');
    return { ok: false, errors: ['无法读取 public/sw.js'], sections, cacheVersion: '', urls: [], required: [] };
  }
  const parsed = parsePrecache(swText);
  errors.push(...parsed.errors);
  const precacheUrls = parsed.urls;
  const precacheSet = new Set(precacheUrls);

  // 禁止项 / URL 合法性 / 重复
  for (const url of precacheUrls) {
    const norm = normalizeStaticUrl(url);
    if (!norm.ok) {
      sections.invalidUrls.push(`${url}（${norm.error}）`);
      continue;
    }
    const forbidden = isForbiddenPrecacheUrl(url);
    if (forbidden) sections.forbiddenPrecache.push(`${url}（${forbidden}）`);
  }

  // 必需基线：离线壳 HTML/JS/CSS 与 manifest
  const baseline = [OFFLINE_HTML, OFFLINE_JS, OFFLINE_CSS, MANIFEST_URL];
  const required = new Set(baseline);
  const addRequired = (url, source) => {
    if (!url) return;
    if (!required.has(url)) required.add(url);
    void source;
  };

  // offline.html 与其静态引用
  const offlineHtmlPath = publicFileFor(resolvedRoot, OFFLINE_HTML);
  let offlineHtmlText = '';
  try {
    offlineHtmlText = fs.readFileSync(offlineHtmlPath, 'utf8');
  } catch {
    sections.missingFiles.push(`${OFFLINE_HTML}（public 下不存在或不可读）`);
  }
  if (offlineHtmlText) {
    const { refs, external } = extractHtmlAssetRefs(offlineHtmlText);
    for (const ref of refs) {
      const norm = normalizeStaticUrl(ref);
      if (!norm.ok) {
        sections.html.push(`${ref}（${norm.error}）`);
      } else {
        addRequired(norm.pathname, 'offline.html');
      }
    }
    for (const ext of external) {
      sections.html.push(`${ext}（离线壳不允许外部资源引用）`);
    }
  }

  // offline.js 及静态 import 图（递归）
  const visited = new Set();
  const queue = [OFFLINE_JS];
  while (queue.length) {
    const jsUrl = queue.shift();
    if (visited.has(jsUrl)) continue;
    visited.add(jsUrl);
    const norm = normalizeStaticUrl(jsUrl);
    if (!norm.ok) {
      sections.imports.push(`${jsUrl}（${norm.error}）`);
      continue;
    }
    const abs = publicFileFor(resolvedRoot, jsUrl);
    if (!abs || !fileExistsRegular(abs)) {
      if (jsUrl !== OFFLINE_JS) sections.imports.push(`${jsUrl}（import 文件不存在）`);
      continue;
    }
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8'); } catch { sections.imports.push(`${jsUrl}（不可读）`); continue; }
    const { imports, dynamic } = extractJsImports(text);
    if (dynamic) sections.imports.push(`${jsUrl}（不允许动态 import：precache 无法静态校验）`);
    for (const spec of imports) {
      if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(spec)) {
        sections.imports.push(`${jsUrl} → ${spec}（不允许外部 import）`);
        continue;
      }
      let resolved;
      try {
        resolved = new URL(spec, `http://local${jsUrl}`).pathname;
      } catch {
        sections.imports.push(`${jsUrl} → ${spec}（无法解析 import）`);
        continue;
      }
      const normResolved = normalizeStaticUrl(resolved);
      if (!normResolved.ok) {
        sections.imports.push(`${jsUrl} → ${spec}（${normResolved.error}）`);
        continue;
      }
      addRequired(normResolved.pathname, jsUrl);
      if (normResolved.pathname.startsWith('/js/page-editor/') && !ALLOWED_OFFLINE_EDITOR_MODULES.has(normResolved.pathname)) {
        sections.imports.push(`${jsUrl} → ${spec}（离线壳不得依赖在线编辑器/API 模块：${normResolved.pathname}）`);
      }
      if (/\.(?:m?js)$/i.test(normResolved.pathname)) queue.push(normResolved.pathname);
    }
  }

  // manifest 与图标
  const manifestPath = publicFileFor(resolvedRoot, MANIFEST_URL);
  let manifest = null;
  try {
    const text = fs.readFileSync(manifestPath, 'utf8');
    manifest = JSON.parse(text);
  } catch (e) {
    sections.manifest.push(`${MANIFEST_URL}（不存在或不是合法 JSON：${e?.message || e}）`);
  }
  if (manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      sections.manifest.push('manifest 根节点必须为对象');
    } else {
      const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
      if (!icons.length) sections.manifest.push('manifest.icons 为空');
      const sizes = new Set();
      for (const icon of icons) {
        const src = typeof icon?.src === 'string' ? icon.src : '';
        if (!src) { sections.manifest.push('manifest.icons 存在缺少 src 的条目'); continue; }
        const norm = normalizeStaticUrl(src);
        if (!norm.ok) { sections.manifest.push(`图标路径不合法：${src}（${norm.error}）`); continue; }
        addRequired(norm.pathname, 'manifest.icons');
        if (typeof icon.sizes === 'string') sizes.add(icon.sizes);
        const iconAbs = publicFileFor(resolvedRoot, norm.pathname);
        if (!iconAbs || !fileExistsRegular(iconAbs)) {
          sections.manifest.push(`图标文件不存在：${src}`);
          continue;
        }
        if (String(icon.type || '').toLowerCase() === 'image/png') {
          const dims = pngDimensions(fs.readFileSync(iconAbs));
          if (!dims) {
            sections.manifest.push(`图标不是有效 PNG：${src}`);
          } else {
            const declared = String(icon.sizes || '').split(/\s+/)[0];
            if (declared !== `${dims.width}x${dims.height}`) {
              sections.manifest.push(`图标声明尺寸 ${declared} 与实际 PNG 尺寸 ${dims.width}x${dims.height} 不一致：${src}`);
            }
          }
        }
      }
      if (!sizes.has('192x192') || !sizes.has('512x512')) {
        sections.manifest.push('manifest.icons 必须同时声明 192x192 与 512x512');
      }
    }
  }

  // 文件存在性（precache 条目）
  for (const url of precacheUrls) {
    const norm = normalizeStaticUrl(url);
    if (!norm.ok) continue;
    const abs = publicFileFor(resolvedRoot, url);
    if (!abs || !fileExistsRegular(abs)) sections.nonexistentPrecache.push(url);
  }
  // 文件存在性（必需依赖闭包）
  for (const url of required) {
    const norm = normalizeStaticUrl(url);
    if (!norm.ok) continue;
    const abs = publicFileFor(resolvedRoot, url);
    if (!abs || !fileExistsRegular(abs)) {
      if (!sections.missingFiles.includes(url)) sections.missingFiles.push(url);
    }
  }

  // precache 与依赖闭包比对
  for (const url of required) {
    if (!precacheSet.has(url)) sections.missingPrecache.push(url);
  }
  for (const url of precacheSet) {
    if (!required.has(url)) sections.extraPrecache.push(url);
  }
  sections.missingPrecache.sort();
  sections.extraPrecache.sort();
  sections.nonexistentPrecache.sort();
  sections.forbiddenPrecache.sort();
  sections.invalidUrls.sort();

  // 汇总判定
  const fatal = errors.length
    || sections.missingPrecache.length
    || sections.extraPrecache.length
    || sections.nonexistentPrecache.length
    || sections.forbiddenPrecache.length
    || sections.invalidUrls.length
    || sections.missingFiles.length
    || sections.manifest.length
    || sections.imports.length
    || sections.html.length;
  return {
    ok: !fatal,
    root: resolvedRoot,
    cacheVersion: parsed.cacheVersion,
    urls: precacheUrls,
    required: [...required].sort(),
    errors,
    sections,
  };
}

function printReport(report) {
  const lines = [];
  if (report.ok) {
    lines.push(`[check-sw-manifest] OK · CACHE_VERSION=${report.cacheVersion} · precache ${report.urls.length} 项 · 离线壳依赖闭包 ${report.required.length} 项全部覆盖且文件存在`);
    for (const url of report.urls) lines.push(`  - ${url}`);
    console.log(lines.join('\n'));
    return;
  }
  lines.push(`[check-sw-manifest] 失败 · 发现以下问题（CACHE_VERSION=${report.cacheVersion || '缺失'}）`);
  const pushList = (title, items) => {
    if (!items || !items.length) return;
    lines.push(`${title}：`);
    for (const item of items) lines.push(`  - ${item}`);
  };
  pushList('基础声明错误', report.errors);
  pushList('缺失的 precache 条目', report.sections.missingPrecache);
  pushList('precache 中多余/未被离线壳依赖的条目', report.sections.extraPrecache);
  pushList('precache 中不存在/不可读的文件', report.sections.nonexistentPrecache);
  pushList('禁止进入 precache 的条目', report.sections.forbiddenPrecache);
  pushList('非法 precache URL', report.sections.invalidUrls);
  pushList('缺失的必需文件', report.sections.missingFiles);
  pushList('离线壳 HTML 引用问题', report.sections.html);
  pushList('离线壳 JS import 图问题', report.sections.imports);
  pushList('manifest/图标问题', report.sections.manifest);
  console.error(lines.join('\n'));
}

function resolveRootFromArgs(argv) {
  const idx = argv.indexOf('--root');
  if (idx >= 0 && argv[idx + 1]) return path.resolve(argv[idx + 1]);
  const positional = argv.slice(2).find((arg) => !arg.startsWith('-'));
  if (positional) return path.resolve(positional);
  if (process.env.SITEFORGE_ROOT) return path.resolve(process.env.SITEFORGE_ROOT);
  // 若从包含 public/sw.js 的仓库根目录运行，优先使用当前工作目录（便于本地/CI 在副本上校验）
  try {
    if (fs.existsSync(path.join(process.cwd(), 'public', 'sw.js'))) return process.cwd();
  } catch { /* ignore */ }
  return DEFAULT_ROOT;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const scriptPath = path.resolve(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath.toLowerCase() === scriptPath.toLowerCase()) {
  const root = resolveRootFromArgs(process.argv);
  const report = checkSwManifest({ root });
  if (report.ok) printReport(report);
  else printReport(report);
  process.exitCode = report.ok ? 0 : 1;
}
