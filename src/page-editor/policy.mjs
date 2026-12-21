/**
 * 项目支持层级识别、能力矩阵、可写白名单/路径/大小/扩展名规则、页面发现与共享影响提示。
 * 白名单是服务端唯一裁决：所有规则按项目类型 + 解析后的 outDir 实时计算，不信任客户端清单。
 */
import fs from 'node:fs';
import path from 'node:path';
import { detectProject, isSensitiveFile, projectTypeLabel } from '../projects.mjs';
import { parseContractSource, CONTRACT_ID } from './contract.mjs';
import { parseManagedCss, parseTokens } from './managed-css.mjs';

export const SUPPORT_LEVELS = ['L1', 'L1-old', 'L2a', 'L2b', 'L3', 'L4'];

export const MAX_BYTES = {
  astro: 256 * 1024,
  html: 512 * 1024,
  css: 512 * 1024,
  brand: 128 * 1024,
  request: 2 * 1024 * 1024,
  readTotal: 4 * 1024 * 1024,
};

export const BRAND_WRITABLE_KEYS = ['title', 'description', 'author', 'brand', 'nav', 'footer', 'github', 'email', 'about'];
export const BRAND_LOCKED_KEYS = ['url'];

export const MANAGED_CSS_REL = 'src/styles/sf-custom.css';
export const GLOBAL_CSS_REL = 'src/styles/global.css';

const LEVEL_LABELS = {
  L1: '完整（内置 Astro 模板 v2）',
  'L1-old': '降级（旧版内置模板：源码/CSS 编辑）',
  L2a: '标准（其他 Astro 项目：源码/CSS，自带契约才可区块）',
  L2b: '收窄（静态 HTML/CSS：仅源码 + CSS/token）',
  L3: '有限（仅识别，只读）',
  L4: '不支持（只读）',
};

const LEVEL_REASONS = {
  L1: '',
  'L1-old': '旧版内置模板未包含 sf-contract@1 文件标记，降级为源码 + CSS 编辑',
  L2a: '其他 Astro 项目',
  L2b: '静态 HTML/CSS 项目仅开放源码与 CSS/token 编辑',
  L3: '该框架类型在 MVP 仅识别与只读说明，不读写站点文件',
  L4: '无法定位可编辑页面/样式（SPA 组件驱动或未知项目类型），仅只读',
};

/** 永不可写目录段 */
export const BLOCKED_DIR_PARTS = new Set([
  'node_modules', '.git', '.siteforge', '.ssh', '.aws', '.gnupg', '.kube', '.docker',
  '.astro', '.vercel', '.netlify', '.github', 'scripts', 'logs', '.cache', 'secrets',
  'private', '.svn', '.hg', '.idea', '.vscode', 'coverage', '.turbo', '.next', '.nuxt',
  '.svelte-kit', '.output', '.parcel-cache', '.eslintcache',
]);

/** 永不可写文件名（小写） */
export const BLOCKED_FILE_NAMES = new Set([
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock',
  'bun.lockb', 'npm-shrinkwrap.json', 'tsconfig.json', 'jsconfig.json',
  'astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'astro.config.cjs', 'astro.config.mts',
  'vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.cjs',
  'vitest.config.ts', 'vitest.config.js', 'vercel.json', 'netlify.toml', 'wrangler.toml',
  'dockerfile', 'docker-compose.yml', 'src/site.config.mjs', 'src/site.config.js',
  'src/content.config.ts', 'src/content.config.js', 'content.config.ts', 'content.config.js',
]);

/** 构建产物候选目录（一律不可写；public 仅通过素材 API 写图片） */
const BASE_OUT_PREFIXES = ['dist', 'build', '_site', 'out', 'public', '.vitepress', '.vuepress'];

const ASTRO_KNOWN_PAGE_KEYS = {
  'index': { pageKey: 'home', title: '首页' },
  'posts/index': { pageKey: 'posts', title: '文章列表页' },
  'posts/[...slug]': { pageKey: 'article', title: '文章详情页' },
  'posts/[slug]': { pageKey: 'article', title: '文章详情页' },
  'tags/[...tag]': { pageKey: 'tags', title: '标签页' },
  'tags/[tag]': { pageKey: 'tags', title: '标签页' },
  'about': { pageKey: 'about', title: '关于页' },
  '404': { pageKey: 'notfound', title: '404 页' },
};

/* ------------------------------------------------------------------ */
/* 路径与白名单                                                        */
/* ------------------------------------------------------------------ */

function lowerRel(rel) {
  return String(rel ?? '').toLowerCase();
}

function computeBlockedOutPrefixes(site, detection) {
  const set = new Set(BASE_OUT_PREFIXES);
  const add = (value) => {
    const raw = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    if (!raw || raw === '.') return;
    const first = raw.split('/')[0];
    if (first) set.add(first.toLowerCase());
  };
  add(detection?.outDir);
  add(site?.outDir);
  return [...set];
}

/** 公共禁止规则（所有层级一致）：路径形态、隐藏、禁止目录/文件、敏感文件、产物目录 */
export function commonPathBlock(rel, blockedOutPrefixes = BASE_OUT_PREFIXES) {
  if (typeof rel !== 'string' || !rel) return 'INVALID_PATH';
  if (rel.length > 260) return 'INVALID_PATH';
  if (rel.includes('\\') || rel.includes('\0') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return 'INVALID_PATH';
  if (rel.includes('//') || rel.endsWith('/')) return 'INVALID_PATH';
  const segs = rel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) return 'INVALID_PATH';
  if (segs.some((s) => /[\u0000-\u001f\u007f]/.test(s))) return 'INVALID_PATH';
  if (segs.some((s) => s.endsWith('.') || s.endsWith(' '))) return 'INVALID_PATH';
  if (isSensitiveFile(rel)) return 'SENSITIVE_FILE';
  if (segs.some((s) => s.startsWith('.'))) return 'HIDDEN_PATH';
  const lowerSegs = segs.map((s) => s.toLowerCase());
  if (lowerSegs.some((s) => BLOCKED_DIR_PARTS.has(s))) return 'BLOCKED_DIR';
  const lr = rel.toLowerCase();
  if (BLOCKED_FILE_NAMES.has(lr)) return 'BLOCKED_FILE';
  // Windows 保留设备名（含带扩展名形式）
  const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  if (lowerSegs.some((s) => reserved.test(s.split('.')[0]))) return 'INVALID_PATH';
  for (const prefix of blockedOutPrefixes || []) {
    const lp = String(prefix).toLowerCase();
    if (!lp) continue;
    if (lr === lp || lr.startsWith(lp + '/')) return 'OUT_DIR';
  }
  return '';
}

/**
 * 服务端实时计算的可写白名单与文件规则。
 * classify(rel) 返回 { rel, allowed, kind, maxBytes, managed, tokens, reason, code }。
 */
export function buildEditPolicy(site, detection, levelInfo, options = {}) {
  const level = levelInfo.level;
  const type = detection?.type || 'unknown';
  const blockedOutPrefixes = computeBlockedOutPrefixes(site, detection);
  const sitePath = String(site?.path || '');
  const brandFile = options.brandFile || '';
  const tokensAvailable = Boolean(options.tokensAvailable);
  const contractEligible = Boolean(levelInfo.contractEligible);
  const readOnly = level === 'L3' || level === 'L4';

  const fileExists = (rel) => {
    if (!sitePath) return false;
    try { return fs.existsSync(path.join(sitePath, rel)); } catch { return false; }
  };

  const classify = (rawRel) => {
    const rel = String(rawRel ?? '');
    const base = {
      rel, allowed: false, kind: '', maxBytes: 0, managed: false, tokens: false, reason: '', code: '',
    };
    if (rawRel == null || typeof rawRel !== 'string') return { ...base, reason: 'INVALID_PATH', code: 'INVALID_PATH' };
    const blocked = commonPathBlock(rel, blockedOutPrefixes);
    if (blocked) return { ...base, reason: blocked, code: blocked };
    if (readOnly) return { ...base, reason: 'LEVEL_READ_ONLY', code: 'LEVEL_READ_ONLY' };

    const ext = path.posix.extname(lowerRel(rel));
    const deny = (reason) => ({ ...base, reason, code: reason });
    const allow = (kind, extra = {}) => ({
      ...base, allowed: true, kind, maxBytes: MAX_BYTES[kind] || 0, reason: '', code: '', ...extra,
    });

    if (level === 'L1') {
      if (ext === '.astro') {
        if (/^src\/(?:pages|layouts)\/.+\.astro$/i.test(rel)) return allow('astro');
        return deny('EXTENSION_NOT_ALLOWED');
      }
      if (ext === '.css') {
        if (rel === GLOBAL_CSS_REL) return allow('css', { tokens: true });
        if (rel === MANAGED_CSS_REL) return allow('css', { managed: true });
        return deny('NOT_IN_WHITELIST');
      }
      if (brandFile && rel === brandFile && ext === '.json') return allow('brand');
      return deny('NOT_IN_WHITELIST');
    }

    if (level === 'L1-old') {
      if (ext === '.astro') {
        if (/^src\/(?:pages|layouts)\/.+\.astro$/i.test(rel)) return allow('astro');
        return deny('EXTENSION_NOT_ALLOWED');
      }
      if (ext === '.css') {
        if (!/^src\/styles\/[^/]+\.css$/i.test(rel)) return deny('NOT_IN_WHITELIST');
        if (rel === MANAGED_CSS_REL && !fileExists(rel)) return deny('SF_CUSTOM_NOT_ALLOWED');
        if (!fileExists(rel)) return deny('NOT_FOUND_NOT_CREATABLE');
        return allow('css', { tokens: rel === GLOBAL_CSS_REL || tokensAvailable });
      }
      if (brandFile && rel === brandFile && ext === '.json') return allow('brand');
      return deny('NOT_IN_WHITELIST');
    }

    if (level === 'L2a') {
      if (ext === '.astro') {
        if (/^src\/(?:pages|layouts|components)\/.+\.astro$/i.test(rel)) return allow('astro');
        return deny('EXTENSION_NOT_ALLOWED');
      }
      if (ext === '.css') {
        if (rel === MANAGED_CSS_REL) {
          if (!contractEligible) return deny('SF_CUSTOM_NOT_ALLOWED');
          return allow('css', { managed: true });
        }
        if (/^src\/(?:styles|components)\/.+\.css$/i.test(rel)) {
          return allow('css', { tokens: rel === GLOBAL_CSS_REL || tokensAvailable });
        }
        return deny('NOT_IN_WHITELIST');
      }
      if (brandFile && rel === brandFile && ext === '.json') return allow('brand');
      return deny('NOT_IN_WHITELIST');
    }

    if (level === 'L2b') {
      if (ext === '.html') return allow('html');
      if (ext === '.css') return allow('css', { tokens: tokensAvailable });
      return deny('NOT_IN_WHITELIST');
    }
    return deny('LEVEL_READ_ONLY');
  };

  const capabilities = {
    blocks: false,
    blockEditing: false,
    source: false,
    css: false,
    tokens: false,
    preview: false,
    templates: false,
    siteInfo: false,
  };
  if (level === 'L1') {
    Object.assign(capabilities, { blocks: true, blockEditing: true, source: true, css: true, tokens: true, preview: true, templates: true, siteInfo: Boolean(brandFile) });
  } else if (level === 'L1-old') {
    Object.assign(capabilities, { source: true, css: true, tokens: tokensAvailable, preview: true, siteInfo: Boolean(brandFile) });
  } else if (level === 'L2a') {
    Object.assign(capabilities, {
      blocks: contractEligible, blockEditing: contractEligible, source: true, css: true,
      tokens: tokensAvailable, preview: true, templates: contractEligible, siteInfo: Boolean(brandFile),
    });
  } else if (level === 'L2b') {
    Object.assign(capabilities, { source: true, css: true, tokens: tokensAvailable, preview: true });
  }

  const policy = {
    siteId: site?.id || '',
    level,
    supportLevel: level,
    label: LEVEL_LABELS[level] || level,
    reason: LEVEL_REASONS[level] || '',
    readOnly,
    projectType: type,
    projectTypeLabel: projectTypeLabel(type),
    contract: levelInfo.contract || null,
    templateVersion: levelInfo.templateVersion ?? 0,
    contractEligible,
    contractReasons: levelInfo.reasons || [],
    brandFile: brandFile || '',
    brandKeys: [...BRAND_WRITABLE_KEYS],
    lockedBrandKeys: [...BRAND_LOCKED_KEYS],
    capabilities,
    tokensAvailable,
    managedCssRel: MANAGED_CSS_REL,
    tokensFile: GLOBAL_CSS_REL,
    blockedOutPrefixes,
    rules: {
      astroMaxBytes: MAX_BYTES.astro,
      htmlMaxBytes: MAX_BYTES.html,
      cssMaxBytes: MAX_BYTES.css,
      brandMaxBytes: MAX_BYTES.brand,
      requestMaxBytes: MAX_BYTES.request,
      readTotalMaxBytes: MAX_BYTES.readTotal,
      maxReadFiles: 16,
      maxSaveFiles: 16,
      writableExtensions: level === 'L2b' ? ['.html', '.css'] : (level === 'L1' || level === 'L1-old' || level === 'L2a' ? ['.astro', '.css', ...(brandFile ? ['.json'] : [])] : []),
      protectedPaths: [
        'node_modules/', '.git/', '.siteforge/', '.astro/', '.vercel/', '.netlify/',
        'dist/', 'build/', 'public/', '_site/', 'out/', 'scripts/', '.github/',
        'package.json', 'lockfiles', 'astro.config.*', 'vite.config.*', 'src/site.config.mjs',
        'src/content.config.ts', '.env*', '*.pem', '*.key', '*.ppk', 'secrets.json', 'id_rsa*',
        'secrets/', 'private/', 'isSensitiveFile() 命中路径', ...blockedOutPrefixes.filter((p) => !BASE_OUT_PREFIXES.includes(p)).map((p) => `${p}/`),
      ],
    },
    classify,
    isAllowed(rel) { return classify(rel).allowed; },
  };
  return policy;
}

/** 对外公开的策略描述（不含绝对路径等内部信息；供 overview/pages 响应） */
export function publicPolicy(policy) {
  if (!policy) return null;
  return {
    supportLevel: policy.supportLevel,
    label: policy.label,
    reason: policy.reason,
    readOnly: policy.readOnly,
    projectType: policy.projectType,
    projectTypeLabel: policy.projectTypeLabel,
    contract: policy.contract,
    templateVersion: policy.templateVersion,
    capabilities: { ...policy.capabilities },
    brandFile: policy.brandFile,
    brandKeys: [...policy.brandKeys],
    lockedBrandKeys: [...policy.lockedBrandKeys],
    tokensAvailable: policy.tokensAvailable,
    managedCssRel: policy.managedCssRel,
    tokensFile: policy.tokensFile,
    rules: { ...policy.rules },
  };
}

/* ------------------------------------------------------------------ */
/* 文件扫描                                                            */
/* ------------------------------------------------------------------ */

function scanDirFiles(root, relDir, extensions, options = {}) {
  const {
    maxFiles = 500,
    maxDepth = 8,
    blockedOutPrefixes = [],
    skipDirs = new Set(),
  } = options;
  const out = [];
  const baseAbs = path.join(root, relDir);
  let baseExists = false;
  try { baseExists = fs.statSync(baseAbs).isDirectory(); } catch { baseExists = false; }
  if (!baseExists) return out;
  const walk = (absDir, relPrefix, depth) => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase();
        if (skipDirs.has(lower) || BLOCKED_DIR_PARTS.has(lower)) continue;
        const blocked = blockedOutPrefixes.some((p) => rel.toLowerCase() === p || rel.toLowerCase().startsWith(p + '/'));
        if (blocked) continue;
        walk(path.join(absDir, entry.name), rel, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.posix.extname(entry.name).toLowerCase();
        if (extensions && !extensions.includes(ext)) continue;
        if (commonPathBlock(rel, blockedOutPrefixes)) continue;
        let stat;
        try { stat = fs.statSync(path.join(absDir, entry.name)); } catch { continue; }
        if (stat.size > 1024 * 1024) continue;
        out.push({ rel, abs: path.join(absDir, entry.name), size: stat.size });
      }
    }
  };
  walk(baseAbs, relDir || '', 0);
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

function readTextSafe(abs) {
  try {
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch { return null; }
}

function pageKeyForAstro(rel) {
  const inner = rel.replace(/^src\/pages\//, '').replace(/\.astro$/i, '');
  const known = ASTRO_KNOWN_PAGE_KEYS[inner];
  if (known) return known;
  const key = inner.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
  return { pageKey: key.slice(0, 40), title: inner || rel };
}

function pageKeyForHtml(rel) {
  const base = rel.replace(/\.html?$/i, '').toLowerCase();
  if (base === 'index') return { pageKey: 'home', title: '首页' };
  if (base === 'about' || base === 'about/index') return { pageKey: 'about', title: '关于页' };
  if (base === '404') return { pageKey: 'notfound', title: '404 页' };
  const key = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
  return { pageKey: key.slice(0, 40), title: rel };
}

/* ------------------------------------------------------------------ */
/* 层级识别与站点分析                                                  */
/* ------------------------------------------------------------------ */

function safeDetectProject(sitePath) {
  try {
    const stat = fs.statSync(sitePath);
    if (!stat.isDirectory()) return { detection: { type: 'unknown', typeLabel: projectTypeLabel('unknown'), outDir: '', brandFile: '', dirs: [] }, missing: true };
    const detection = detectProject(sitePath);
    return { detection, missing: false };
  } catch {
    return { detection: { type: 'unknown', typeLabel: projectTypeLabel('unknown'), outDir: '', brandFile: '', dirs: [] }, missing: true };
  }
}

function analyzeTokens(sitePath, policy, scannedCss) {
  const candidates = scannedCss && scannedCss.length ? scannedCss : [];
  for (const file of candidates) {
    if (!file.content) continue;
    try {
      const parsed = parseTokens(file.content);
      if (Object.keys(parsed.light).length || Object.keys(parsed.dark).length) return true;
    } catch { /* ignore */ }
  }
  // 若未被扫描列表覆盖，尝试直接读取 global.css
  try {
    const globalPath = path.join(sitePath, GLOBAL_CSS_REL);
    if (fs.existsSync(globalPath)) {
      const parsed = parseTokens(fs.readFileSync(globalPath, 'utf8'));
      if (Object.keys(parsed.light).length || Object.keys(parsed.dark).length) return true;
    }
  } catch { /* ignore */ }
  return false;
}

function sfCustomImportStatus(sitePath, astroFiles, brandFile) {
  let imported = false;
  for (const file of astroFiles) {
    if (file.rel.startsWith('src/layouts/') || file.rel.startsWith('src/pages/')) {
      if (/sf-custom\.css['"]/.test(file.content) && /(?:import|@import)\b[^\n]*sf-custom\.css/.test(file.content)) {
        imported = true;
        break;
      }
    }
  }
  let exists = false;
  let hasBase = false;
  let content = '';
  try {
    const abs = path.join(sitePath, MANAGED_CSS_REL);
    if (fs.existsSync(abs)) {
      exists = true;
      content = fs.readFileSync(abs, 'utf8');
      const parsed = parseManagedCss(content);
      if (parsed.sections.base) {
        hasBase = /\[data-sf-block\]\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!\s*important/i.test(parsed.sections.base.content);
      }
    }
  } catch { /* ignore */ }
  return { imported, exists, hasBase, content };
}

/**
 * 分析站点：层级、契约、能力、页面/文件清单、重复 ID 与警告。
 * 只读，不写入任何文件，不创建定时器/watcher。
 */
export function analyzeSite(site, options = {}) {
  const siteId = String(site?.id || '');
  const sitePath = String(site?.path || '');
  const brandFileOverride = options.brandFile;
  const { detection, missing } = safeDetectProject(sitePath);
  const type = detection.type || 'unknown';
  const warnings = [];
  const brandFile = (() => {
    if (brandFileOverride !== undefined) return brandFileOverride || '';
    if (type !== 'astro' && type !== 'static') return '';
    if (site?.brandFile) return String(site.brandFile).replaceAll('\\', '/');
    if (detection.brandFile) return String(detection.brandFile).replaceAll('\\', '/');
    if (type === 'astro') {
      try {
        if (fs.existsSync(path.join(sitePath, 'src/data/site.json'))) return 'src/data/site.json';
      } catch { /* ignore */ }
    }
    return '';
  })();

  if (missing) {
    warnings.push({ code: 'SITE_PATH_MISSING', message: '站点目录不存在或不可读，仅只读说明' });
  }

  let level = 'L4';
  let templateVersion = 0;
  let hasMarkerAny = false;
  let contractEligible = false;
  let contractReasons = [];
  let astroScanned = [];
  let parsedFiles = new Map(); // rel -> parsed
  let cssScanned = [];
  let sfStatus = { imported: false, exists: false, hasBase: false, content: '' };

  const blockedOutPrefixes = computeBlockedOutPrefixes(site, detection);

  if (!missing && type === 'astro') {
    // Astro：扫描页面/布局（以及 components，用于全站唯一性校验/源码编辑）
    const pageFiles = scanDirFiles(sitePath, 'src/pages', ['.astro'], { maxFiles: 300, blockedOutPrefixes });
    const layoutFiles = scanDirFiles(sitePath, 'src/layouts', ['.astro'], { maxFiles: 100, blockedOutPrefixes });
    const componentFiles = scanDirFiles(sitePath, 'src/components', ['.astro'], { maxFiles: 200, blockedOutPrefixes });
    astroScanned = [...pageFiles, ...layoutFiles, ...componentFiles].map((f) => {
      const content = readTextSafe(f.abs);
      return content == null ? null : { rel: f.rel, content };
    }).filter(Boolean);
    const cssFiles = [
      ...scanDirFiles(sitePath, 'src/styles', ['.css'], { maxFiles: 100, blockedOutPrefixes }),
      ...scanDirFiles(sitePath, 'src/components', ['.css'], { maxFiles: 100, blockedOutPrefixes }),
    ];
    cssScanned = cssFiles.map((f) => {
      const content = readTextSafe(f.abs);
      return content == null ? null : { rel: f.rel, content };
    }).filter(Boolean);

    for (const file of astroScanned) {
      parsedFiles.set(file.rel, parseContractSource(file.rel, file.content, { brandFile: brandFile || undefined }));
      if (parsedFiles.get(file.rel).hasMarker) hasMarkerAny = true;
    }
    sfStatus = sfCustomImportStatus(sitePath, astroScanned, brandFile);
    const builtIn = site?.templateId === 'astro-journal';
    if (builtIn) {
      level = hasMarkerAny ? 'L1' : 'L1-old';
      templateVersion = hasMarkerAny ? 2 : 1;
      contractEligible = hasMarkerAny;
    } else {
      level = 'L2a';
      templateVersion = hasMarkerAny ? 2 : 0;
      contractReasons = [];
      if (!hasMarkerAny) contractReasons.push('NO_CONTRACT_MARKER');
      if (!sfStatus.exists) contractReasons.push('SF_CUSTOM_MISSING');
      if (sfStatus.exists && !sfStatus.hasBase) contractReasons.push('SF_BASE_RULE_MISSING');
      if (sfStatus.exists && !sfStatus.imported) contractReasons.push('SF_CUSTOM_NOT_IMPORTED');
      contractEligible = hasMarkerAny && sfStatus.exists && sfStatus.hasBase && sfStatus.imported;
    }
  } else if (!missing && type === 'static') {
    level = 'L2b';
    templateVersion = 0;
    const htmlFiles = scanDirFiles(sitePath, '', ['.html'], { maxFiles: 500, blockedOutPrefixes, maxDepth: 8 });
    const cssFiles = scanDirFiles(sitePath, '', ['.css'], { maxFiles: 300, blockedOutPrefixes, maxDepth: 8 });
    for (const file of htmlFiles) {
      const content = readTextSafe(file.abs);
      if (content != null) parsedFiles.set(file.rel, parseContractSource(file.rel, content, { brandFile: '' }));
    }
    cssScanned = cssFiles.map((f) => {
      const content = readTextSafe(f.abs);
      return content == null ? null : { rel: f.rel, content };
    }).filter(Boolean);
  } else if (!missing && ['hexo', 'hugo', 'vitepress', 'docusaurus', 'gatsby'].includes(type)) {
    level = 'L3';
    templateVersion = 0;
    warnings.push({ code: 'READ_ONLY_LEVEL', message: `${projectTypeLabel(type)} 项目在 MVP 仅识别与只读说明，不读写站点文件` });
  } else {
    level = missing ? 'L4' : 'L4';
    templateVersion = 0;
    if (!missing) warnings.push({ code: 'UNSUPPORTED_PROJECT', message: 'SPA/组件驱动或未知项目类型，仅只读说明' });
  }

  // 全站重复区块 ID
  const idOccurrences = new Map();
  for (const [rel, parsed] of parsedFiles) {
    if (level === 'L2b') continue; // 静态 HTML 不开放区块；不强制契约
    for (const block of parsed.blocks) {
      if (!block.blockId) continue;
      if (!idOccurrences.has(block.blockId)) idOccurrences.set(block.blockId, []);
      idOccurrences.get(block.blockId).push(rel);
    }
  }
  const duplicateBlockIds = [];
  for (const [id, rels] of idOccurrences) {
    if (rels.length > 1) {
      duplicateBlockIds.push(id);
      warnings.push({
        code: 'BLOCK_ID_DUPLICATE',
        blockId: id,
        files: [...new Set(rels)],
        message: `区块 ID 在全站重复：${id}（${[...new Set(rels)].join('、')}）；重复 ID 禁止样式写入/模板替换`,
      });
    }
  }
  if (level === 'L2a' && duplicateBlockIds.length) {
    contractEligible = false;
    if (!contractReasons.includes('DUPLICATE_BLOCK_IDS')) contractReasons.push('DUPLICATE_BLOCK_IDS');
  }
  if (level === 'L2a' && contractReasons.length) {
    warnings.push({ code: 'BLOCK_EDITING_DISABLED', reasons: contractReasons, message: '未满足 L2a 区块契约条件，仅源码 + CSS/token 编辑' });
  }

  const tokensAvailable = analyzeTokens(sitePath, null, cssScanned);
  const levelInfo = {
    level,
    contract: hasMarkerAny ? CONTRACT_ID : null,
    templateVersion,
    contractEligible,
    reasons: contractReasons,
  };
  const policy = buildEditPolicy(site, detection, levelInfo, {
    brandFile: ['L1', 'L1-old', 'L2a'].includes(level) ? brandFile : '',
    tokensAvailable,
  });
  if (level === 'L2b') policy.brandFile = '';

  // 共享布局影响提示
  const sharedLayoutBlocks = [];
  for (const [rel, parsed] of parsedFiles) {
    if (rel.startsWith('src/layouts/') && parsed.blocks.length) {
      for (const block of parsed.blocks) sharedLayoutBlocks.push({ rel, blockId: block.blockId, type: block.type });
    }
  }
  if (sharedLayoutBlocks.length) {
    warnings.push({
      code: 'SHARED_LAYOUT_IMPACT',
      message: '共享布局区块修改将影响全站所有页面',
      blocks: sharedLayoutBlocks.map((b) => `${b.blockId}@${b.rel}`),
    });
  }

  /* —— 页面发现 —— */
  const pages = [];
  const duplicateSet = new Set(duplicateBlockIds);
  const decorateBlocks = (rel, parsed) => parsed.blocks.map((block) => {
    const isDup = duplicateSet.has(block.blockId) || block.duplicate;
    if (!isDup) return block;
    return { ...block, duplicate: true, allowedOps: [] };
  });
  const pageBlockEditing = (rel, parsed) => {
    if (level === 'L1') return parsed.hasMarker;
    if (level === 'L2a') return contractEligible && parsed.hasMarker;
    return false;
  };
  const pageEntryFromAstro = (rel, parsed, kind) => {
    const isLayout = kind === 'layout';
    const isComponent = kind === 'component';
    const info = isLayout || isComponent
      ? (rel.toLowerCase().endsWith('/base.astro') || isLayout && !isComponent
        ? { pageKey: 'layout', title: '共享布局（全站）' }
        : { pageKey: path.posix.basename(rel, '.astro').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'layout', title: rel })
      : pageKeyForAstro(rel);
    const blocks = decorateBlocks(rel, parsed);
    const warningsForPage = [];
    for (const w of parsed.warnings) warningsForPage.push(w);
    for (const e of parsed.errors) warningsForPage.push({ code: e.code, message: e.message });
    for (const block of blocks) {
      if (block.duplicate) {
        warningsForPage.push({
          code: 'BLOCK_ID_DUPLICATE', blockId: block.blockId,
          message: `区块 ID 重复：${block.blockId}，禁止样式写入/模板替换`,
        });
      }
    }
    const blockEditing = pageBlockEditing(rel, parsed);
    if (!blockEditing && level !== 'L2b') {
      if (!parsed.hasMarker) warningsForPage.push({ code: 'NO_CONTRACT_MARKER', message: '文件未包含 sf-contract@1 文件标记，不可区块编辑' });
      else if (level === 'L2a' && contractReasons.length) warningsForPage.push({ code: 'BLOCK_EDITING_DISABLED', reasons: contractReasons, message: '项目未满足 L2a 区块契约条件' });
    }
    const shared = isLayout || isComponent;
    return {
      id: `${isLayout ? 'layout' : isComponent ? 'component' : 'page'}:${rel}`,
      pageKey: info.pageKey,
      title: info.title,
      kind: isLayout ? 'layout' : isComponent ? 'component' : 'page',
      rel,
      shared,
      impact: shared ? 'site' : 'page',
      blockEditing,
      contract: parsed.contract,
      hasMarker: parsed.hasMarker,
      siteImport: parsed.siteImport,
      blocks,
      fields: parsed.fields,
      binds: parsed.binds,
      images: parsed.images,
      warnings: warningsForPage,
    };
  };

  if (level === 'L1' || level === 'L1-old' || level === 'L2a') {
    for (const [rel, parsed] of parsedFiles) {
      if (rel.startsWith('src/pages/')) pages.push(pageEntryFromAstro(rel, parsed, 'page'));
      else if (rel.startsWith('src/layouts/')) pages.push(pageEntryFromAstro(rel, parsed, 'layout'));
      else if (rel.startsWith('src/components/') && level === 'L2a') pages.push({ ...pageEntryFromAstro(rel, parsed, 'component') });
    }
    pages.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // 页面类型条目（共享布局 + 对应页面）
    const layoutRel = (() => {
      const base = pages.find((p) => p.kind === 'layout' && /\/Base\.astro$/i.test(p.rel));
      return base ? base.rel : (pages.find((p) => p.kind === 'layout')?.rel || '');
    })();
    const typeDefs = [
      { key: 'article', title: '文章详情页（页面类型）', pattern: /^src\/pages\/posts\/(?:\[\.\.\.slug\]|\[slug\])\.astro$/i },
      { key: 'tags', title: '标签页（页面类型）', pattern: /^src\/pages\/tags\/(?:\[\.\.\.tag\]|\[tag\])\.astro$/i },
      { key: 'posts', title: '文章列表页（页面类型）', pattern: /^src\/pages\/posts\/index\.astro$/i },
    ];
    for (const def of typeDefs) {
      const page = pages.find((p) => p.kind === 'page' && def.pattern.test(p.rel));
      if (!page) continue;
      const files = [layoutRel, page.rel].filter(Boolean);
      const relatedBlocks = [];
      for (const rel of files) {
        const parsed = parsedFiles.get(rel);
        if (!parsed) continue;
        relatedBlocks.push(...decorateBlocks(rel, parsed));
      }
      pages.push({
        id: `page-type:${def.key}`,
        pageKey: def.key,
        title: def.title,
        kind: 'page-type',
        files,
        rel: page.rel,
        shared: true,
        impact: 'site',
        blockEditing: Boolean(page.blockEditing && (!layoutRel || pages.find((p) => p.rel === layoutRel)?.blockEditing !== false)),
        contract: page.contract,
        siteImport: page.siteImport,
        blocks: relatedBlocks,
        warnings: page.warnings,
      });
    }
  } else if (level === 'L2b') {
    for (const [rel, parsed] of parsedFiles) {
      const info = pageKeyForHtml(rel);
      pages.push({
        id: `page:${rel}`,
        pageKey: info.pageKey,
        title: info.title,
        kind: 'page',
        rel,
        shared: false,
        impact: 'page',
        blockEditing: false,
        contract: null,
        hasMarker: parsed.hasMarker,
        siteImport: false,
        blocks: [],
        fields: [],
        binds: [],
        images: [],
        warnings: parsed.hasMarker
          ? [{ code: 'L2B_BLOCKS_DISABLED', message: '静态 HTML 项目 MVP 不开放区块编辑（启发式区块列 P1）' }]
          : [],
      });
    }
    pages.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /* —— 可编辑文件清单 —— */
  const editableFiles = [];
  const addEditable = (rel, kind, extra = {}) => {
    const check = policy.classify(rel);
    if (!check.allowed) return;
    let exists = false;
    try { exists = fs.existsSync(path.join(sitePath, rel)); } catch { exists = false; }
    editableFiles.push({ rel, kind, exists, ...extra });
  };
  if (level === 'L1') {
    const cssByRel = new Map(cssScanned.map((f) => [f.rel, f.content]));
    addEditable(GLOBAL_CSS_REL, 'css', { tokens: true, exists: cssByRel.has(GLOBAL_CSS_REL) || fs.existsSync(path.join(sitePath, GLOBAL_CSS_REL)) });
    addEditable(MANAGED_CSS_REL, 'css', { managed: true, exists: sfStatus.exists });
    if (brandFile) addEditable(brandFile, 'brand');
  } else if (level === 'L1-old' || level === 'L2a') {
    for (const file of cssScanned) {
      if (!policy.isAllowed(file.rel)) continue;
      if (file.rel === MANAGED_CSS_REL && !policy.isAllowed(file.rel)) continue;
      addEditable(file.rel, 'css', {
        managed: file.rel === MANAGED_CSS_REL,
        tokens: file.rel === GLOBAL_CSS_REL || tokensAvailable,
      });
    }
    if (brandFile) addEditable(brandFile, 'brand');
  } else if (level === 'L2b') {
    for (const file of cssScanned) addEditable(file.rel, 'css', { tokens: tokensAvailable });
  }
  editableFiles.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  return {
    siteId,
    analyzedAt: new Date().toISOString(),
    project: {
      type,
      typeLabel: projectTypeLabel(type),
      outDir: detection.outDir || '',
      brandFile,
      packageManager: detection.packageManager || '',
      hasGit: Boolean(detection.hasGit),
    },
    projectType: type,
    projectTypeLabel: projectTypeLabel(type),
    supportLevel: level,
    level,
    label: LEVEL_LABELS[level] || level,
    reason: LEVEL_REASONS[level] || '',
    readOnly: level === 'L3' || level === 'L4',
    contract: levelInfo.contract,
    templateVersion,
    contractEligible,
    contractReasons,
    capabilities: { ...policy.capabilities },
    policy,
    pages,
    editableFiles,
    duplicateBlockIds,
    warnings,
    tokensAvailable,
    parsedFiles,
  };
}

/** 列出页面清单条目（API 用；去掉不可序列化的内部字段） */
export function publicPages(analysis) {
  return analysis.pages.map((page) => {
    const out = {
      id: page.id,
      pageKey: page.pageKey,
      title: page.title,
      kind: page.kind,
      rel: page.rel,
      shared: page.shared,
      impact: page.impact,
      blockEditing: page.blockEditing,
      contract: page.contract ?? null,
      siteImport: Boolean(page.siteImport),
      blocks: (page.blocks || []).map((b) => ({
        blockId: b.blockId,
        type: b.type,
        required: b.required,
        replaceable: b.replaceable,
        inExpression: b.inExpression,
        hideable: b.hideable,
        nested: b.nested,
        duplicate: b.duplicate,
        group: b.group,
        parentId: b.parentId ?? null,
        protectedReasons: b.protectedReasons,
        allowedOps: b.allowedOps,
        rel: b.rel,
        fields: (b.fields || []).map((f) => ({ key: f.key, editable: f.editable, reason: f.reason, blockId: f.blockId })),
        binds: (b.binds || []).map((x) => ({ key: x.key, valid: x.valid, reason: x.reason })),
        images: (b.images || []).map((x) => ({ src: x.src, alt: x.alt, editable: x.editable, reason: x.reason })),
      })),
      warnings: page.warnings || [],
    };
    if (page.files) out.files = page.files;
    return out;
  });
}
