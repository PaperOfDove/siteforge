/**
 * 站点项目：识别项目类型、管理文章与素材、读写站点信息、适配部署配置。
 * 所有文件操作都被限制在站点目录内。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError, safeJoin, toPosix, slugify, isValidSlug, pathExists, walkFiles,
  sanitizeFileName, formatBytes, isoNow, randomId, whichSync,
} from './util.mjs';
import {
  parseFrontmatter, normalizePostMeta, composeMarkdown, pickDateField, pickUpdatedField,
  extractSchemaKeys, ALL_KNOWN_KEYS,
} from './frontmatter.mjs';
import { stripMarkdown } from './markdown.mjs';
import { templateById } from './templates.mjs';

const MARKDOWN_EXT = new Set(['.md', '.mdx']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.astro', 'dist', '.vercel', '.netlify', '.siteforge', 'logs', '.cache']);

/**
 * 不应该出现在构建产物/预览/源码同步里的敏感文件。
 * 原则：宁可多拦，不可漏拦——某个文件没被同步只是「少推一个」，
 * 把凭据推到公开仓库则是不可逆事故。
 */
// 常见凭据文件名（可带配置类扩展名；.md/.html 等正文文件不在此列）
const SENSITIVE_BASE = /^(?:\.npmrc|\.netrc|\.git-credentials|\.htpasswd|\.pgpass|\.s3cfg|\.dockercfg|credentials?|secrets?|tokens?|authinfo)(?:\.(?:json|ya?ml|txt|ini|cfg|conf|env|toml|xml|properties|local|prod|production|dev|development|test))?$/i;
// 基名里出现凭据关键词 + 配置类扩展名（aws_credentials.json / secrets-prod.yml / my-secrets.yaml …）
const SENSITIVE_KEYWORD = /(?:^|[._-])(?:credentials?|secrets?|tokens?|authinfo)(?:[._-]|$)/i;
const CONFIG_EXT = /\.(?:json|ya?ml|txt|ini|cfg|conf|env|toml|xml|properties|local|prod|production|dev|development|test)$/i;
// 备份 / 编辑器临时后缀：先剥掉再套用其余规则，避免 .npmrc.bak、server.key.bak 这类变体逃逸
const BACKUP_SUFFIX = /(?:\.(?:bak|old|orig|save|swp|tmp|copy)|~)+$/i;
// 数字 / 日期轮转后缀（secrets.json.1、credentials.json.20240101、.npmrc.1）
const ROTATE_SUFFIX = /(?:\.\d{1,14})+$/;
// 源码里的凭据文件：基名整体就是关键词（secrets.js / credentials.ts / token.mjs）
const SENSITIVE_CODE = /^(?:credentials?|secrets?|tokens?|authinfo)\.(?:js|mjs|cjs|jsx|ts|tsx)$/i;
// 环境文件（无点前缀）：env.local / env.production 拦，env.d.ts / env.js / env.mjs / env.ts 这类源码放过
const ENV_FILE_NO_DOT = /^env\.(?!(?:d\.ts|ts|mjs|cjs|jsx|tsx|js)$)/i;
// 私钥 / 证书 / 密钥库类扩展名
const SENSITIVE_EXT = /\.(?:pem|key|p12|pfx|jks|keystore|ppk|p8|der|kdbx|ovpn|netrc)$/i;
// 名字里带 id_rsa / deploy_key / private-key 等（含 my_id_rsa、id_rsa.old、id_rsa2 这类变体）
const SENSITIVE_KEYLIKE = /(?:^|[._-])(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|deploy_key|private[_-]?key)(?:[._-]|\d|$)/i;
// 凭据目录（.ssh/ .aws/ .gnupg/ …）
const SENSITIVE_DIR = /(?:^|\/)\.(?:ssh|aws|gnupg|kube|docker)\//i;
// 凭据目录（secrets/、private/）
const SENSITIVE_DIR_NAME = /(?:^|\/)(?:secrets?|private)\//i;
// 其它常见凭据文件
const SENSITIVE_MISC = /^\.?(?:pypirc|auth\.json)$/i;

export function isSensitiveFile(relPath) {
  const rel = String(relPath || '').replaceAll('\\', '/');
  const rawName = path.basename(rel);
  // 先剥掉备份后缀，再套用其余规则（.npmrc.bak / server.key.bak / secrets.yml~ 不再逃逸）
  const name = rawName.replace(BACKUP_SUFFIX, '').replace(ROTATE_SUFFIX, '') || rawName;
  if (/^\.env/i.test(name)) return true;              // .env / .env.local / .envrc
  if (ENV_FILE_NO_DOT.test(name)) return true;        // env.local / env.production（放过 env.d.ts 等源码）
  if (SENSITIVE_BASE.test(name)) return true;         // .npmrc / .netrc / credentials.json / tokens.json …
  if (SENSITIVE_EXT.test(name)) return true;          // *.ppk / *.p8 / *.kdbx …
  if (SENSITIVE_KEYLIKE.test(name)) return true;      // my_id_rsa / id_rsa.old / id_rsa2 …
  if (CONFIG_EXT.test(name) && SENSITIVE_KEYWORD.test(name)) return true; // aws_credentials.json / secrets-prod.yml …
  if (SENSITIVE_DIR.test(rel)) return true;           // .ssh/ .aws/ .gnupg/ …
  if (SENSITIVE_DIR_NAME.test(rel)) return true;      // secrets/ private/ …
  if (SENSITIVE_CODE.test(name)) return true;         // secrets.js / credentials.ts …
  if (SENSITIVE_MISC.test(name)) return true;         // .pypirc / auth.json / .auth.json
  if (name === '.DS_Store' || name === 'Thumbs.db') return true;
  return false;
}

/** 内容级粗筛：查找最常见的几类硬编码凭据（仅用于推送前提示/拦截，不追求穷尽） */
const SECRET_CONTENT_PATTERNS = [
  { label: 'GitHub Token', pattern: /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { label: '私钥', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'AWS Access Key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
];

export function detectSensitiveContent(input) {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input ?? '');
  if (!text) return '';
  for (const item of SECRET_CONTENT_PATTERNS) {
    if (item.pattern.test(text)) return item.label;
  }
  return '';
}

/**
 * 扫描待推送文件的内容（上限 2MB、跳过二进制），返回命中列表。
 * @param {Array<{path:string, buffer:Buffer}>} files
 * @returns {Array<{path:string, kind:string}>}
 */
export function scanFilesForSecrets(files, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const hits = [];
  for (const file of files) {
    const buffer = file?.buffer;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > maxBytes) continue;
    if (buffer.includes(0)) continue;
    const kind = detectSensitiveContent(buffer);
    if (kind) hits.push({ path: String(file.path || ''), kind });
  }
  return hits;
}

export function projectTypeLabel(type) {
  return {
    astro: 'Astro',
    hexo: 'Hexo',
    hugo: 'Hugo',
    vitepress: 'VitePress',
    docusaurus: 'Docusaurus',
    gatsby: 'Gatsby',
    vite: 'Vite',
    static: '静态 HTML',
    unknown: '未知项目',
  }[type] || '未知项目';
}

function relOrEmpty(root, p) {
  if (!p) return '';
  return toPosix(path.relative(root, p)) || '.';
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function listDirNames(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return []; }
}

function hasMarkdownDeep(dir, maxDepth = 2) {
  if (!fs.existsSync(dir)) return false;
  let found = false;
  const walk = (d, depth) => {
    if (found || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found) return;
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(path.join(d, entry.name), depth + 1);
      else if (entry.isFile() && MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase())) found = true;
    }
  };
  walk(dir, 0);
  return found;
}

/* ------------------------------------------------------------------ */
/* 项目识别                                                            */
/* ------------------------------------------------------------------ */

export function detectProject(dir) {
  const pkg = readJsonSafe(path.join(dir, 'package.json')) || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const scripts = pkg.scripts || {};

  let type = 'unknown';
  let outDir = '';
  if (deps.astro || ['astro.config.mjs', 'astro.config.js', 'astro.config.ts'].some((file) => fs.existsSync(path.join(dir, file)))) {
    type = 'astro';
    outDir = 'dist';
  }
  else if (deps.hexo || fs.existsSync(path.join(dir, '_config.yml'))) { type = 'hexo'; outDir = 'public'; }
  else if (fs.existsSync(path.join(dir, 'hugo.toml')) || fs.existsSync(path.join(dir, 'hugo.yaml')) || fs.existsSync(path.join(dir, 'config.toml')) && fs.existsSync(path.join(dir, 'content'))) { type = 'hugo'; outDir = 'public'; }
  else if (deps.vitepress) { type = 'vitepress'; outDir = '.vitepress/dist'; }
  else if (deps['@docusaurus/core']) { type = 'docusaurus'; outDir = 'build'; }
  else if (deps.gatsby) { type = 'gatsby'; outDir = 'public'; }
  else if (deps.vite) { type = 'vite'; outDir = 'dist'; }
  else if (fs.existsSync(path.join(dir, 'index.html'))) { type = 'static'; outDir = '.'; }

  // Astro / Vite 自定义 outDir 时尽量跟随项目配置
  const configFile = ['astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'vite.config.js', 'vite.config.ts', 'vite.config.mjs']
    .map((name) => path.join(dir, name)).find((file) => fs.existsSync(file));
  if (configFile && (type === 'astro' || type === 'vite')) {
    try {
      const text = fs.readFileSync(configFile, 'utf8');
      const match = text.match(/outDir\s*:\s*['"]([^'"]+)['"]/);
      if (match) outDir = match[1].replace(/^\.\//, '');
    } catch { /* ignore */ }
  }

  let packageManager = 'npm';
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
  else if (fs.existsSync(path.join(dir, 'yarn.lock'))) packageManager = 'yarn';
  else if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) packageManager = 'bun';

  let buildCmd = scripts.build ? `${packageManager} run build` : '';
  if (!buildCmd && type === 'hugo' && whichSync('hugo')) buildCmd = 'hugo';

  const contentCandidates = (() => {
    if (type === 'hexo') return ['source/_posts', 'source/posts'];
    if (type === 'hugo') return ['content/posts', 'content'];
    if (type === 'astro') return ['src/content/posts', 'src/content/blog', 'src/content', 'src/posts'];
    if (type === 'vitepress') return ['docs', 'src', 'content'];
    return ['content/posts', 'content/blog', 'posts', 'src/content/posts', 'src/posts', 'blog', 'content'];
  })();

  const contentDir = contentCandidates.find((rel) => hasMarkdownDeep(path.join(dir, rel)))
    || (type === 'astro' ? 'src/content/posts' : type === 'hexo' ? 'source/_posts' : type === 'hugo' ? 'content/posts' : type === 'vitepress' ? 'docs' : 'content/posts');

  const mediaCandidates = ['public/img', 'public/images', 'public/uploads', 'public/assets', 'static/img', 'static/images', 'assets', 'images', 'img'];
  const mediaDir = mediaCandidates.find((rel) => fs.existsSync(path.join(dir, rel))) || (type === 'hugo' || type === 'hexo' ? 'static/img' : 'public/img');

  const brandCandidates = ['src/data/site.json', '.siteforge/site.json', 'site.json', 'data/site.json'];
  const brandFile = brandCandidates.find((rel) => fs.existsSync(path.join(dir, rel))) || '';

  const gitConfig = (() => {
    try {
      const cfg = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8');
      const m = cfg.match(/\[remote "origin"\][\s\S]*?url\s*=\s*(.+)/);
      return m ? m[1].trim() : '';
    } catch { return ''; }
  })();

  const outCandidates = [outDir, 'dist', 'public', 'build', '_site', 'out', '.vitepress/dist', '.vuepress/dist', 'docs/.vitepress/dist', '.'].filter(Boolean);
  const detectedOut = outCandidates.find((rel) => rel !== '.' && fs.existsSync(path.join(dir, rel, 'index.html'))) || outDir || 'dist';

  return {
    type,
    typeLabel: projectTypeLabel(type),
    packageName: pkg.name || '',
    packageManager,
    buildCmd,
    outDir: detectedOut,
    contentDir,
    mediaDir,
    brandFile,
    hasPackageJson: Boolean(pkg.name || Object.keys(deps).length),
    hasNodeModules: fs.existsSync(path.join(dir, 'node_modules')),
    hasGit: fs.existsSync(path.join(dir, '.git')),
    gitRemote: gitConfig,
    hasMarkdown: hasMarkdownDeep(path.join(dir, contentDir)),
    dirs: listDirNames(dir).slice(0, 30),
  };
}

function readSchemaText(site) {
  const candidates = [
    'src/content.config.ts', 'src/content.config.js',
    'src/content/config.ts', 'src/content/config.js',
    'content.config.ts',
  ];
  for (const rel of candidates) {
    const file = path.join(site.path, rel);
    try { return fs.readFileSync(file, 'utf8'); } catch { /* next */ }
  }
  return '';
}

export function resolveContentDir(site) {
  return safeJoin(site.path, site.contentDir || 'content/posts');
}

export function resolveMediaDir(site) {
  return safeJoin(site.path, site.mediaDir || 'public/img');
}

export function resolveOutDir(site) {
  return safeJoin(site.path, site.outDir || 'dist');
}

export function publicRootOf(site) {
  const candidates = ['public', 'static'];
  for (const rel of candidates) {
    if (fs.existsSync(path.join(site.path, rel))) return path.join(site.path, rel);
  }
  return site.path;
}

export function mediaUrlFor(site, absFile) {
  const mediaDir = String(site.mediaDir || '').replaceAll('\\', '/');
  const top = mediaDir.split('/')[0];
  const root = (top === 'public' || top === 'static') ? path.join(site.path, top) : site.path;
  const rel = toPosix(path.relative(root, absFile));
  return `/${rel.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`.replace(/\/+/g, '/');
}

/* ------------------------------------------------------------------ */
/* 站点记录与视图                                                      */
/* ------------------------------------------------------------------ */

export function createSiteRecord({ name, dir, templateId = '', detection = null }) {
  const info = detection || detectProject(dir);
  return {
    id: randomId('site_'),
    name: name || path.basename(dir),
    path: dir,
    templateId,
    createdAt: isoNow(),
    contentDir: relOrEmpty(dir, path.join(dir, info.contentDir)),
    mediaDir: relOrEmpty(dir, path.join(dir, info.mediaDir)),
    outDir: relOrEmpty(dir, path.join(dir, info.outDir)),
    buildCmd: info.buildCmd,
    packageManager: info.packageManager,
    repo: { owner: '', name: '', branch: 'main', pagesBranch: 'gh-pages', customDomain: '' },
    lastBuildAt: '',
    lastDeployAt: '',
    lastDeployStatus: '',
  };
}

export async function createSiteFromTemplate({ templateId, dir, name, title, description, author }) {
  const template = templateById(templateId);
  if (!template) throw new HttpError(400, '未知模板：' + templateId);
  const target = path.resolve(String(dir || ''));
  if (!target) throw new HttpError(400, '请填写站点目录');
  if (fs.existsSync(target)) {
    const entries = fs.readdirSync(target).filter((n) => n !== '.DS_Store');
    if (entries.length) throw new HttpError(409, '目标目录已存在且不为空，请换一个位置');
  }
  await fsp.mkdir(target, { recursive: true });
  const files = template.files({
    title: title || name || '我的博客',
    description: description || '记录想法、作品与日常。',
    author: author || '站长',
    siteUrl: 'https://example.com',
    slug: path.basename(target).replace(/[^a-zA-Z0-9-_]/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'my-site',
    brand: title || '纸间',
  });
  for (const [rel, content] of Object.entries(files)) {
    const file = safeJoin(target, rel);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, content, 'utf8');
  }
  const record = createSiteRecord({ name: name || title || path.basename(target), dir: target, templateId, detection: detectProject(target) });
  record.brandFile = 'src/data/site.json';
  return record;
}

export async function inspectSite(site) {
  const detection = detectProject(site.path);
  // 只在字段缺失时自动补全；用户显式清空构建命令（静态站点）时必须保留空值
  if (site.contentDir === undefined) site.contentDir = relOrEmpty(site.path, path.join(site.path, detection.contentDir));
  if (site.mediaDir === undefined) site.mediaDir = relOrEmpty(site.path, path.join(site.path, detection.mediaDir));
  if (site.outDir === undefined) site.outDir = relOrEmpty(site.path, path.join(site.path, detection.outDir));
  if (site.buildCmd === undefined && detection.buildCmd) site.buildCmd = detection.buildCmd;
  if (site.packageManager === undefined) site.packageManager = detection.packageManager;

  const contentAbs = resolveContentDir(site);
  const mediaAbs = resolveMediaDir(site);
  const outAbs = resolveOutDir(site);

  let posts = 0;
  try {
    posts = (await walkFiles(contentAbs, { maxFiles: 5000, skipDirs: SKIP_DIRS }))
      .filter((f) => MARKDOWN_EXT.has(path.extname(f.rel).toLowerCase())).length;
  } catch { /* ignore */ }

  let media = 0;
  try {
    media = (await walkFiles(mediaAbs, { maxFiles: 3000, skipDirs: SKIP_DIRS })).length;
  } catch { /* ignore */ }

  let outFiles = 0;
  let outSize = 0;
  try {
    const files = await walkFiles(outAbs, { maxFiles: 20000, skipDirs: SKIP_DIRS });
    outFiles = files.length;
    outSize = files.reduce((n, f) => n + f.size, 0);
  } catch { /* ignore */ }

  const brand = readBrand(site);
  const repo = site.repo || {};
  const pagesUrl = repo.customDomain
    ? `https://${repo.customDomain}/`
    : (repo.owner && repo.name
      ? (repo.name.toLowerCase() === `${repo.owner.toLowerCase()}.github.io`
        ? `https://${repo.owner}.github.io/`
        : `https://${repo.owner}.github.io/${repo.name}/`)
      : '');

  return {
    id: site.id,
    name: site.name,
    path: site.path,
    templateId: site.templateId || '',
    createdAt: site.createdAt,
    contentDir: site.contentDir,
    mediaDir: site.mediaDir,
    outDir: site.outDir,
    buildCmd: site.buildCmd,
    packageManager: site.packageManager,
    repo,
    brand: brand ? brand.data : null,
    brandFile: brand ? brand.relPath : '',
    project: {
      type: detection.type,
      typeLabel: detection.typeLabel,
      packageName: detection.packageName,
      hasPackageJson: detection.hasPackageJson,
      hasNodeModules: detection.hasNodeModules,
      hasGit: detection.hasGit,
      gitRemote: detection.gitRemote,
      hasMarkdown: detection.hasMarkdown,
    },
    stats: {
      posts,
      media,
      outFiles,
      outSize,
      outSizeLabel: formatBytes(outSize),
      outExists: fs.existsSync(path.join(outAbs, 'index.html')),
      lastBuildAt: site.lastBuildAt || '',
    },
    pages: { url: pagesUrl },
    lastDeployAt: site.lastDeployAt || '',
    lastDeployStatus: site.lastDeployStatus || '',
  };
}

/* ------------------------------------------------------------------ */
/* 文章                                                                */
/* ------------------------------------------------------------------ */

function validateRelSlug(slug) {
  const s = String(slug || '').replaceAll('\\', '/');
  if (!s || s.startsWith('/') || s.split('/').some((part) => !part || part === '.' || part === '..' || !isValidSlug(part))) {
    throw new HttpError(400, '文章标识不合法');
  }
  return s;
}

function postFile(site, slug) {
  const rel = validateRelSlug(slug);
  const dir = resolveContentDir(site);
  const md = safeJoin(dir, `${rel}.md`);
  const mdx = safeJoin(dir, `${rel}.mdx`);
  const file = fs.existsSync(md) ? md : (fs.existsSync(mdx) ? mdx : md);
  return { file, slug: rel, ext: path.extname(file) || '.md' };
}

async function existingMarkdownFiles(site) {
  const dir = resolveContentDir(site);
  if (!fs.existsSync(dir)) return [];
  return (await walkFiles(dir, { maxFiles: 5000, skipDirs: SKIP_DIRS }))
    .filter((f) => MARKDOWN_EXT.has(path.extname(f.rel).toLowerCase()));
}

async function siteFieldInfo(site, previews = []) {
  const schemaText = readSchemaText(site);
  const schemaKeys = extractSchemaKeys(schemaText);
  const keys = new Set(schemaKeys);
  for (const preview of previews) for (const key of Object.keys(preview.data || {})) keys.add(key);
  const dateField = pickDateField(keys, schemaText);
  const updatedField = pickUpdatedField(keys, schemaText);
  return {
    schemaKeys: [...schemaKeys],
    dateField,
    updatedField,
    hasSchema: schemaKeys.size > 0,
    supported: {
      description: true,
      tags: true,
      categories: true,
      pinned: true,
      draft: true,
      cover: true,
    },
  };
}

export async function listPosts(site) {
  const files = await existingMarkdownFiles(site);
  const parsedFiles = [];
  for (const file of files) {
    try {
      const raw = await fsp.readFile(file.abs, 'utf8');
      const parsed = parseFrontmatter(raw);
      parsedFiles.push({ file, parsed, stat: await fsp.stat(file.abs) });
    } catch { /* skip */ }
  }
  const fields = await siteFieldInfo(site, parsedFiles.slice(0, 30).map((f) => f.parsed));
  const posts = parsedFiles.map(({ file, parsed, stat }) => {
    const meta = normalizePostMeta(parsed.data, fields);
    const slug = file.rel.replace(/\.mdx?$/i, '');
    return {
      slug,
      title: meta.title || slug,
      description: meta.description || stripMarkdown(parsed.body, 90),
      date: meta.date,
      updated: meta.updated,
      categories: meta.categories,
      tags: meta.tags,
      pinned: meta.pinned,
      draft: meta.draft,
      cover: meta.cover,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      hasFrontmatter: parsed.has,
      unsupported: parsed.error || '',
      excerpt: stripMarkdown(parsed.body, 120),
    };
  }).sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(b.date).localeCompare(String(a.date)) || a.title.localeCompare(b.title, 'zh');
  });

  const tagCount = new Map();
  const categoryCount = new Map();
  for (const post of posts) {
    for (const tag of post.tags) tagCount.set(tag, (tagCount.get(tag) || 0) + 1);
    for (const cat of post.categories) categoryCount.set(cat, (categoryCount.get(cat) || 0) + 1);
  }

  return {
    posts,
    tags: [...tagCount.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    categories: [...categoryCount.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    fields,
  };
}

export async function readPost(site, slug) {
  const { file } = postFile(site, slug);
  if (!fs.existsSync(file)) throw new HttpError(404, '文章不存在');
  const raw = await fsp.readFile(file, 'utf8');
  const parsed = parseFrontmatter(raw);
  if (parsed.error) throw new HttpError(400, parsed.error);
  const fields = await siteFieldInfo(site, [parsed]);
  return {
    slug: validateRelSlug(slug),
    meta: normalizePostMeta(parsed.data, fields),
    body: parsed.body,
    hasFrontmatter: parsed.has,
    fields,
    extraKeys: (parsed.entries || []).map((e) => e.key).filter((key) => !ALL_KNOWN_KEYS.has(key)),
    file: toPosix(path.relative(site.path, file)),
  };
}

export async function savePost(site, payload) {
  const title = String(payload.title || '').trim();
  if (!title) throw new HttpError(400, '标题不能为空');

  const contentDir = resolveContentDir(site);
  await fsp.mkdir(contentDir, { recursive: true });

  const original = payload.originalSlug ? validateRelSlug(payload.originalSlug) : '';
  let finalSlug = payload.slug ? validateRelSlug(String(payload.slug).trim()) : '';
  if (!finalSlug && original) finalSlug = original;

  if (!finalSlug) {
    const base = slugify(title, 'post');
    finalSlug = base;
    let n = 2;
    while (fs.existsSync(safeJoin(contentDir, `${finalSlug}.md`)) && finalSlug !== original) {
      finalSlug = `${base}-${n}`;
      n += 1;
    }
  }

  const originalInfo = original ? postFile(site, original) : null;
  const originalFile = originalInfo?.file || '';
  const existed = Boolean(originalFile) && fs.existsSync(originalFile);
  const ext = existed ? originalInfo.ext : '.md';
  const target = safeJoin(contentDir, `${finalSlug}${ext}`);
  const alternate = safeJoin(contentDir, `${finalSlug}${ext === '.md' ? '.mdx' : '.md'}`);
  if (!target.startsWith(contentDir + path.sep)) throw new HttpError(400, '文章路径不合法');

  if ((fs.existsSync(target) && target !== originalFile) || (fs.existsSync(alternate) && alternate !== originalFile)) {
    throw new HttpError(409, '已存在同名文章：' + finalSlug);
  }

  // 保留旧文件中编辑器不认识的字段
  let extraEntries = [];
  let oldParsed = null;
  if (existed) {
    const oldRaw = await fsp.readFile(originalFile, 'utf8');
    oldParsed = parseFrontmatter(oldRaw);
    if (oldParsed.error) throw new HttpError(400, oldParsed.error);
    extraEntries = oldParsed.entries || [];
  }

  // 新建文章也要按站点现有文章推断日期字段，否则 Hexo/Hugo 会写成 pubDate 而列表页显示 date
  const fieldPreviews = [];
  if (existed) {
    fieldPreviews.push(oldParsed);
  } else {
    for (const file of (await existingMarkdownFiles(site)).slice(0, 30)) {
      try { fieldPreviews.push(parseFrontmatter(await fsp.readFile(file.abs, 'utf8'))); } catch { /* skip */ }
    }
  }
  const fields = await siteFieldInfo(site, fieldPreviews);
  const managedKeys = new Set([
    'title', 'description', fields.dateField, fields.updatedField,
    'categories', 'tags', 'pinned', 'draft', 'cover',
  ].filter(Boolean));

  const meta = {
    title,
    description: String(payload.description || '').trim(),
    date: payload.date || new Date().toISOString().slice(0, 10),
    updated: payload.updated || '',
    categories: Array.isArray(payload.categories) ? payload.categories.map((s) => String(s).trim()).filter(Boolean) : [],
    tags: Array.isArray(payload.tags) ? payload.tags.map((s) => String(s).trim()).filter(Boolean) : [],
    pinned: payload.pinned === true || payload.pinned === 'true',
    draft: payload.draft === true || payload.draft === 'true',
    cover: String(payload.cover || '').trim(),
  };

  const content = composeMarkdown({
    data: meta,
    body: payload.body,
    extraEntries,
    managedKeys,
    fields,
    // 日期未被修改时原样回写原标量，保留原始时分秒与时区
    rawDate: existed ? (oldParsed.entries || []).find((e) => e.key === fields.dateField)?.valueText ?? null : null,
  });

  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, content, 'utf8');
  if (existed && originalFile !== target) {
    await fsp.rm(originalFile, { force: true });
    // 清理改名后留下的空目录
    try {
      const parent = path.dirname(originalFile);
      if (parent !== contentDir && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    } catch { /* ignore */ }
  }

  return { slug: finalSlug, created: !existed, updated: existed };
}

export async function deletePost(site, slug) {
  const { file } = postFile(site, slug);
  if (!fs.existsSync(file)) throw new HttpError(404, '文章不存在');
  await fsp.rm(file, { force: true });
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 素材                                                                */
/* ------------------------------------------------------------------ */

export async function listMedia(site) {
  const dir = resolveMediaDir(site);
  if (!fs.existsSync(dir)) return { dir: site.mediaDir, items: [] };
  const files = await walkFiles(dir, { maxFiles: 600, skipDirs: new Set(['.git', 'node_modules']) });
  const items = await Promise.all(files.map(async (file) => {
    let stat;
    try { stat = await fsp.stat(file.abs); } catch { return null; }
    const ext = path.extname(file.rel).toLowerCase();
    return {
      name: path.basename(file.rel),
      rel: file.rel,
      url: mediaUrlFor(site, file.abs),
      size: file.size,
      sizeLabel: formatBytes(file.size),
      isImage: IMAGE_EXT.has(ext),
      mtime: stat.mtime.toISOString(),
    };
  }));
  return {
    dir: site.mediaDir,
    items: items.filter(Boolean).sort((a, b) => String(b.mtime).localeCompare(String(a.mtime))),
    truncated: Boolean(files.truncated),
  };
}

export async function saveMedia(site, { name, dataUrl }) {
  if (!name || !dataUrl) throw new HttpError(400, '缺少图片数据');
  const m = String(dataUrl).match(/^data:([\w/+.-]+);base64,([\s\S]+)$/);
  if (!m) throw new HttpError(400, '图片格式不受支持');
  const extFromMime = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
    'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/avif': '.avif',
    'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico',
  }[m[1].toLowerCase()];
  const originalExt = path.extname(String(name)).toLowerCase();
  const ext = extFromMime || (IMAGE_EXT.has(originalExt) ? originalExt : '');
  if (!ext) throw new HttpError(400, '仅支持 png / jpg / gif / webp / svg / avif 图片');
  const buffer = Buffer.from(m[2], 'base64');
  if (buffer.length > 15 * 1024 * 1024) throw new HttpError(413, '图片不能超过 15MB');

  const dir = resolveMediaDir(site);
  await fsp.mkdir(dir, { recursive: true });
  const base = sanitizeFileName(path.basename(String(name), originalExt), 'image')
    .replace(new RegExp(`${ext.replace('.', '\\.')}$`, 'i'), '');
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 6);
  const filename = `${base}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${suffix}${ext}`;
  const target = safeJoin(dir, filename);
  await fsp.writeFile(target, buffer);
  return {
    name: filename,
    rel: toPosix(path.relative(dir, target)),
    url: mediaUrlFor(site, target),
    size: buffer.length,
    sizeLabel: formatBytes(buffer.length),
  };
}

export async function deleteMedia(site, relPath) {
  const dir = resolveMediaDir(site);
  const target = safeJoin(dir, String(relPath || ''));
  if (!fs.existsSync(target)) throw new HttpError(404, '文件不存在');
  const stat = await fsp.stat(target);
  if (!stat.isFile()) throw new HttpError(400, '只能删除文件');
  await fsp.rm(target, { force: true });
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 站点信息（品牌）                                                    */
/* ------------------------------------------------------------------ */

export function readBrand(site) {
  const rel = site.brandFile || 'src/data/site.json';
  const file = safeJoin(site.path, rel);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return { relPath: rel, data };
  } catch {
    return null;
  }
}

export async function writeBrand(site, patch) {
  const current = readBrand(site);
  const rel = site.brandFile || 'src/data/site.json';
  const file = safeJoin(site.path, rel);
  if (!current) throw new HttpError(404, '该站点没有可编辑的站点信息文件');
  const allowed = ['title', 'description', 'author', 'url', 'nav', 'footer', 'github', 'email', 'about', 'brand'];
  const next = { ...current.data };
  for (const key of allowed) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  if (next.nav) {
    if (!Array.isArray(next.nav)) throw new HttpError(400, '导航格式不合法');
    next.nav = next.nav
      .filter((item) => item && item.label)
      .map((item) => ({ label: String(item.label).slice(0, 30), href: String(item.href || '/') }));
  }
  if (next.about && !Array.isArray(next.about)) {
    next.about = String(next.about).split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  }
  await fsp.writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');

  // 模板站点：站点地址同步到 src/site.config.mjs
  if (patch.url) {
    try { await patchSiteDeployConfig(site, { siteUrl: patch.url }); } catch { /* ignore */ }
  }
  return { ok: true, data: next };
}

/* ------------------------------------------------------------------ */
/* 部署配置适配                                                        */
/* ------------------------------------------------------------------ */

function normalizeBase(base) {
  const raw = String(base ?? '').trim();
  if (!raw || raw === '/') return '/';
  return `/${raw.replace(/^\/+|\/+$/g, '')}`;
}

function quoteJs(value) {
  return `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

export async function patchSiteDeployConfig(site, { siteUrl, base, customDomain } = {}) {
  const patched = [];
  const url = siteUrl ? String(siteUrl).replace(/\/+$/, '') : '';
  const basePath = base !== undefined ? normalizeBase(base) : '';

  const siteConfigFile = path.join(site.path, 'src', 'site.config.mjs');
  if (fs.existsSync(siteConfigFile)) {
    let text = await fsp.readFile(siteConfigFile, 'utf8');
    if (url) text = text.replace(/(export const SITE_URL\s*=\s*)['"][^'"]*['"];/, `$1${quoteJs(url)};`);
    if (basePath) text = text.replace(/(export const BASE_PATH\s*=\s*)['"][^'"]*['"];/, `$1${quoteJs(basePath)};`);
    await fsp.writeFile(siteConfigFile, text, 'utf8');
    patched.push('src/site.config.mjs');
  } else {
    const astroConfig = ['astro.config.mjs', 'astro.config.js', 'astro.config.ts']
      .map((name) => path.join(site.path, name)).find((file) => fs.existsSync(file));
    if (astroConfig) {
      let text = await fsp.readFile(astroConfig, 'utf8');
      const before = text;
      if (url) {
        if (/^\s*site\s*:/m.test(text)) text = text.replace(/^(\s*)site\s*:\s*['"][^'"]*['"],?/m, `$1site: ${quoteJs(url)},`);
        else text = text.replace(/defineConfig\s*\(\s*\{/, (m) => `${m}\n  site: ${quoteJs(url)},`);
      }
      if (basePath) {
        if (/^\s*base\s*:/m.test(text)) text = text.replace(/^(\s*)base\s*:\s*['"][^'"]*['"],?/m, `$1base: ${quoteJs(basePath)},`);
        else text = text.replace(/defineConfig\s*\(\s*\{/, (m) => `${m}\n  base: ${quoteJs(basePath)},`);
      }
      if (text !== before) {
        await fsp.writeFile(astroConfig, text, 'utf8');
        patched.push(path.basename(astroConfig));
      }
    }
  }

  if (customDomain !== undefined) {
    const publicDir = path.join(site.path, 'public');
    await fsp.mkdir(publicDir, { recursive: true });
    const cname = path.join(publicDir, 'CNAME');
    const domain = String(customDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (domain) {
      await fsp.writeFile(cname, `${domain}\n`, 'utf8');
      patched.push('public/CNAME');
    } else if (fs.existsSync(cname)) {
      await fsp.rm(cname, { force: true });
      patched.push('public/CNAME（已移除）');
    }
  }

  return { ok: true, patched };
}

const DEPLOY_CONFIG_FILES = ['src/site.config.mjs', 'astro.config.mjs', 'astro.config.js', 'astro.config.ts'];

/** 快照部署相关配置文件：Pages 适配 base 后构建，构建完恢复，避免影响服务器部署 */
export function snapshotDeployConfig(site) {
  const snapshot = [];
  for (const rel of DEPLOY_CONFIG_FILES) {
    const file = safeJoin(site.path, rel);
    if (!fs.existsSync(file)) continue;
    try {
      snapshot.push({ rel, file, content: fs.readFileSync(file, 'utf8') });
    } catch { /* ignore */ }
  }
  return snapshot;
}

/**
 * 恢复部署配置快照。
 * 返回 { ok, restored, failed }；任一文件写回失败都会显式列出，
 * 调用方不得把恢复失败静默当作成功（否则本地会残留 Pages 的 site / base 配置）。
 */
export async function restoreDeployConfig(snapshot) {
  if (!snapshot?.length) return { ok: true, restored: [], failed: [] };
  const restored = [];
  const failed = [];
  for (const item of snapshot) {
    try {
      await fsp.writeFile(item.file, item.content, 'utf8');
      restored.push(item.rel);
    } catch (e) {
      failed.push({ rel: item.rel, file: item.file, error: e?.message || String(e) });
    }
  }
  return { ok: failed.length === 0, restored, failed };
}

export async function findOutDir(site) {
  const configured = resolveOutDir(site);
  if (fs.existsSync(path.join(configured, 'index.html'))) return { abs: configured, rel: site.outDir || 'dist' };
  const candidates = ['dist', 'build', 'public', '_site', 'out', '.vitepress/dist', '.vuepress/dist', 'docs/.vitepress/dist'];
  for (const rel of candidates) {
    const abs = path.join(site.path, rel);
    if (fs.existsSync(path.join(abs, 'index.html'))) return { abs, rel };
  }
  if (fs.existsSync(configured)) return { abs: configured, rel: site.outDir || 'dist' };
  return { abs: configured, rel: site.outDir || 'dist' };
}

export async function outDirFiles(site) {
  const out = await findOutDir(site);
  if (!fs.existsSync(out.abs)) return { ...out, files: [], size: 0, truncated: false };
  const found = await walkFiles(out.abs, {
    maxFiles: 30000,
    skipDirs: new Set(['node_modules', '.git', '.astro', '.siteforge']),
  });
  const files = found.filter((file) => !isSensitiveFile(file.rel));
  return {
    ...out,
    files,
    size: files.reduce((n, f) => n + f.size, 0),
    truncated: Boolean(found.truncated),
  };
}

/**
 * 站点根目录下的文件扫描（用于源码同步），自动排除构建产物与依赖目录。
 * @returns {Promise<{files: Array, blocked: string[]}>} blocked 是被敏感规则拦下的相对路径
 */
export async function sourceFileScan(site) {
  const out = await findOutDir(site);
  const skip = new Set(['node_modules', '.git', '.astro', '.siteforge', 'logs', '.cache', '.vercel', '.netlify']);
  if (out.abs !== site.path) skip.add(out.rel.split('/')[0]);
  const walked = await walkFiles(site.path, { maxFiles: 8000, skipDirs: skip, includeHidden: true });
  const all = walked.filter((file) => !file.rel.startsWith('editor/logs/'));
  // 绝不把本机密钥/环境变量推到 GitHub
  const files = all.filter((file) => !isSensitiveFile(file.rel));
  const blocked = all.filter((file) => isSensitiveFile(file.rel)).map((file) => file.rel);
  return { files, blocked, truncated: Boolean(walked.truncated) };
}

/** 站点根目录下的文件（用于源码同步），已剔除敏感文件 */
export async function sourceFiles(site) {
  return (await sourceFileScan(site)).files;
}

/** 读取文章内容用于构建后索引（目前仅给前端统计用） */
export async function contentStats(site) {
  const result = await listPosts(site);
  return { posts: result.posts.length, tags: result.tags.length };
}
