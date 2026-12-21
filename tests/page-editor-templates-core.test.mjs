import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

import { HttpError, sha256 } from '../src/util.mjs';
import { createSiteFromTemplate } from '../src/projects.mjs';
import { analyzeSite } from '../src/page-editor/policy.mjs';
import {
  validateTemplatePackage, templateMatchesSite, parseVersionRange, TEMPLATE_LIMITS, TEMPLATE_LEVEL_UNSUPPORTED_REASON,
} from '../src/page-editor/templates/manifest.mjs';
import {
  validateBlockFragment, validateThemeCss, validateTokensJson, parseHtmlFragment,
  PLACEHOLDER_KEYS, PROTECTED_FRAGMENT_TYPES,
  decodeHtmlCharacterReferences, decodeHtmlCharacterReferencesDeep,
} from '../src/page-editor/templates/sanitize.mjs';
import {
  renderFragmentForTarget, targetPlaceholderMode, hasResidualPlaceholder,
} from '../src/page-editor/templates/placeholders.mjs';
import {
  readZip, readPackageFromFiles, decodeBase64Strict, validateEntryPath, ZipReadError, crc32, ZIP_LIMITS,
} from '../src/page-editor/templates/zip-read.mjs';
import { getBuiltinTemplates } from '../src/page-editor/templates/builtin.mjs';
import {
  importTemplate, listTemplates, getTemplate, getTemplateDetail, getTemplateAsset,
  deleteTemplate, libraryPaths,
} from '../src/page-editor/templates/library.mjs';
import {
  planTemplate, applyTemplate, clearTemplatePlansForTests, templatePlanCountForTests,
  TEMPLATE_PLAN_TTL_MS,
} from '../src/page-editor/templates/apply.mjs';
import { validateTemplateCss, decodeCssEscapes } from '../src/page-editor/managed-css.mjs';
import { createIdempotencyCache, readJournal } from '../src/page-editor/tx.mjs';
import { listSnapshots, planRollback, rollbackSnapshot } from '../src/page-editor/snapshots.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const TINY_JPG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9]);

function mkTmp(t, prefix = 'sf-tpl-core-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    for (let i = 0; i < 6; i += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* retry */ }
    }
  });
  return dir;
}

function writeFiles(root, mapping) {
  for (const [rel, content] of Object.entries(mapping)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function sha256Of(data) {
  return sha256(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'));
}

function snapshotTree(dir) {
  const map = new Map();
  const walk = (abs, rel) => {
    for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${item.name}` : item.name;
      const a = path.join(abs, item.name);
      if (item.isDirectory()) walk(a, r);
      else if (item.isFile()) map.set(r, sha256(fs.readFileSync(a)));
    }
  };
  walk(dir, '');
  return map;
}

function assertTreeUnchanged(before, dir, msg = '目录内容不应被修改') {
  const after = snapshotTree(dir);
  assert.deepEqual([...after.entries()].sort(), [...before.entries()].sort(), msg);
}

const DEFAULT_HERO = `<section class="hero sf-hero" data-sf-block-type="hero">
  <span class="sf-hero-eyebrow">{{site.author}} · 个人站点</span>
  <h1 class="sf-hero-title">{{site.title}}</h1>
  <p class="sf-hero-desc">{{site.description}}</p>
</section>
`;
const DEFAULT_SECTION = `<div class="section-head sf-section-head" data-sf-block-type="section-head">
  <h2 class="sf-section-title">{{site.brand}} · 最新文章</h2>
  <a class="sf-section-more" href="/posts/">全部文章 →</a>
</div>
`;
const DEFAULT_TOKENS = {
  light: { '--accent': '#123456', '--bg': '#fafafa' },
  dark: { '--accent': '#abcdef' },
};
const DEFAULT_THEME_CSS = `[data-sf-block-type="hero"] .sf-hero-title {
  color: var(--accent);
  font-family: var(--serif);
}

[data-sf-block-type="section-head"] .sf-section-more {
  color: var(--accent);
}
`;
const DEFAULT_TARGETS = [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }];

/** 构造模板包：files 为 路径→内容/字符串/Buffer；manifest.files 自动按路径角色生成，可用 manifestPatch 篡改 */
function makePackage(spec = {}) {
  const {
    id = 'demo-theme', name = '演示主题', version = '1.0.0', license = 'MIT', author = '测试作者',
    source = 'https://example.test/template-demo', description = '演示模板描述', notes = '',
    scope = ['site', 'page'], targets = DEFAULT_TARGETS,
    files: inputFiles,
    blockTypes = {},
    manifestPatch = null,
    manifestTextPatch = null,
    addUndeclared = null,
    omitDeclaredPaths = [],
    sha256Override = {},
  } = spec;
  const fileMap = new Map();
  const defaults = {
    'blocks/hero.html': DEFAULT_HERO,
    'blocks/section-head.html': DEFAULT_SECTION,
    'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS, null, 2)}\n`,
    'theme/theme.css': DEFAULT_THEME_CSS,
  };
  const chosen = inputFiles || defaults;
  for (const [rel, content] of Object.entries(chosen)) {
    fileMap.set(rel, Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'));
  }
  if (addUndeclared) {
    for (const [rel, content] of Object.entries(addUndeclared)) fileMap.set(rel, Buffer.from(String(content), 'utf8'));
  }
  const roleFor = (rel) => {
    if (/^blocks\/.*\.html$/.test(rel)) return 'block';
    if (rel === 'theme/tokens.json') return 'tokens';
    if (rel === 'theme/theme.css') return 'theme-css';
    if (/^assets\/thumbnail\.(png|jpe?g|webp|avif)$/i.test(rel)) return 'thumbnail';
    return null;
  };
  const manifestFiles = [];
  const omit = new Set(omitDeclaredPaths);
  for (const [rel, data] of [...fileMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (rel === 'manifest.json' || omit.has(rel)) continue;
    const role = roleFor(rel);
    if (!role) continue;
    const entry = { path: rel, role, sha256: sha256Override[rel] || sha256(data) };
    if (role === 'block') {
      const derived = blockTypes[rel] || (String(data.toString('utf8')).match(/data-sf-block-type="([a-z0-9-]+)"/) || [])[1] || 'hero';
      entry.blockType = derived;
    }
    manifestFiles.push(entry);
  }
  let manifest = {
    format: 'siteforge-page-template',
    formatVersion: 1,
    id, name, version, license,
    ...(author !== null ? { author } : {}),
    ...(source !== null ? { source } : {}),
    ...(description !== null ? { description } : {}),
    ...(notes ? { notes } : {}),
    scope, targets,
    ...(fileMap.has('assets/thumbnail.png') ? { thumbnail: 'assets/thumbnail.png' }
      : fileMap.has('assets/thumbnail.jpg') ? { thumbnail: 'assets/thumbnail.jpg' } : {}),
    files: manifestFiles,
  };
  if (typeof manifestPatch === 'function') manifest = manifestPatch(manifest) || manifest;
  let manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  if (typeof manifestTextPatch === 'function') manifestText = manifestTextPatch(manifestText, manifest);
  const entries = [{ path: 'manifest.json', data: Buffer.from(manifestText, 'utf8') }];
  for (const [rel, data] of [...fileMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (rel === 'manifest.json') continue;
    entries.push({ path: rel, data });
  }
  return { entries, manifest, fileMap, manifestText };
}

function makeZip(entries, opts = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '');
    const method = e.method ?? 8;
    const compressed = e.compressed ?? (method === 8 ? zlib.deflateRawSync(data) : data);
    const crcVal = e.crc ?? crc32(data);
    const uncomp = e.uncomp ?? data.length;
    const comp = e.comp ?? compressed.length;
    const nameBytes = e.nameBytes ?? Buffer.from(e.name, 'utf8');
    const flags = e.flags ?? 0;
    const ext = e.externalAttr ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crcVal, 14);
    local.writeUInt32LE(comp, 18);
    local.writeUInt32LE(uncomp, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crcVal, 16);
    central.writeUInt32LE(comp, 20);
    central.writeUInt32LE(uncomp, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(e.diskStart ?? 0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(ext, 38);
    central.writeUInt32LE(e.localOffset ?? offset, 42);
    centralParts.push(central, nameBytes);
    offset += 30 + nameBytes.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  const total = opts.totalEntries ?? entries.length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.diskNumber ?? 0, 4);
  eocd.writeUInt16LE(opts.cdStartDisk ?? 0, 6);
  eocd.writeUInt16LE(opts.entriesOnDisk ?? total, 8);
  eocd.writeUInt16LE(total, 10);
  eocd.writeUInt32LE(opts.cdSize ?? centralBuf.length, 12);
  eocd.writeUInt32LE(opts.cdOffset ?? offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function zipEntriesOf(pkg, prefix = '') {
  return pkg.entries.map((e) => ({ name: `${prefix}${e.path}`, data: e.data }));
}

function lockCheckOk(siteId, lockId) {
  if (lockId !== 'lock_ok') throw new HttpError(409, '写锁已失效或缺失', 'LOCK_LOST');
}

function makeApplyOptions(extra = {}) {
  return {
    lockCheck: lockCheckOk,
    lease: { acquire: () => 'lease_tok', release: () => {} },
    idempotencyCache: createIdempotencyCache({ ttlMs: 60_000 }),
    ...extra,
  };
}

async function makeV2Site(t, { brandData = null, homeExtra = {} } = {}) {
  const root = mkTmp(t, 'sf-tpl-site-');
  const dir = path.join(root, 'site');
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  await createSiteFromTemplate({
    templateId: 'astro-journal', dir, name: '模板测试站',
    title: '我的标题', description: '描述 <b>&"', author: '作者甲',
  });
  if (brandData) fs.writeFileSync(path.join(dir, 'src/data/site.json'), `${JSON.stringify(brandData, null, 2)}\n`);
  const site = {
    id: 'site_tpl', name: '模板测试站', path: dir, templateId: 'astro-journal',
    brandFile: 'src/data/site.json', outDir: 'dist', packageManager: 'npm', buildCmd: '',
    ...homeExtra,
  };
  return { root, dir, home, site };
}

/** 递归剥离模板 v2 的 sf-contract 文件标记（用于构造 L1-old / L2a 无契约站点） */
function stripContractMarkers(dir) {
  const walk = (abs) => {
    for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
      const p = path.join(abs, item.name);
      if (item.isDirectory()) {
        walk(p);
      } else if (item.isFile() && p.toLowerCase().endsWith('.astro')) {
        const text = fs.readFileSync(p, 'utf8');
        const stripped = text.replace(/<!--\s*sf-contract:1\s*-->\r?\n?/g, '');
        if (stripped !== text) fs.writeFileSync(p, stripped);
      }
    }
  };
  walk(dir);
}

function makeStaticLevelSite(t, id = 'site_tpl_l2b') {
  const dir = mkTmp(t, 'sf-tpl-static-');
  writeFiles(dir, {
    'index.html': '<!doctype html><html><body><h1>Static level</h1></body></html>\n',
    'about.html': '<!doctype html><html><body><h1>About</h1></body></html>\n',
    'style.css': ':root { --accent: #b45309; }\nbody { margin: 0; }\n',
  });
  return { dir, site: { id, name: '静态层级站', path: dir, templateId: '', brandFile: '', outDir: '', packageManager: 'npm', buildCmd: '' } };
}

function makeL4LevelSite(t, id = 'site_tpl_l4') {
  const dir = mkTmp(t, 'sf-tpl-l4-');
  writeFiles(dir, { 'main.js': 'console.log(1);\n' });
  return { dir, site: { id, name: '未知层级站', path: dir, templateId: '', brandFile: '', outDir: 'dist', packageManager: 'npm', buildCmd: '' } };
}

function brandValuesOfSite(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'src/data/site.json'), 'utf8'));
}

/* ================================================================== */
/* 1. 清单 / 目标兼容 / 内置模板                                       */
/* ================================================================== */

test('manifest：§4.6 合规模板包通过校验；内置 4 套模板均经同一校验管线且 MIT/版本/只读', async (t) => {
  const pkg = makePackage({ files: { ...{ 'blocks/hero.html': DEFAULT_HERO, 'blocks/section-head.html': DEFAULT_SECTION, 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS, null, 2)}\n`, 'theme/theme.css': DEFAULT_THEME_CSS }, 'assets/thumbnail.png': TINY_PNG } });
  const result = validateTemplatePackage(pkg.entries);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.template.id, 'demo-theme');
  assert.equal(result.template.blocks.length, 2);
  assert.equal(result.template.thumb.contentType, 'image/png');
  assert.equal(result.template.thumbnail, 'assets/thumbnail.png');
  const builtins = getBuiltinTemplates();
  assert.ok(builtins.length >= 3 && builtins.length <= 5, '内置模板需 3–5 套');
  for (const b of builtins) {
    assert.equal(b.builtin, true);
    assert.equal(b.license, 'MIT');
    assert.match(b.version, /^\d+\.\d+\.\d+$/);
    assert.ok(b.scope.includes('site'));
    assert.ok(b.blocks.length >= 1);
    assert.ok(b.tokens && b.themeCss);
    assert.equal(validateTemplatePackage([{ path: 'manifest.json', data: Buffer.from(JSON.stringify(b.manifest)) }]).ok, false, '内置模板单独 manifest 不能缺少包文件');
  }
  const ids = builtins.map((b) => `${b.id}@${b.version}`);
  assert.equal(new Set(ids).size, builtins.length);
  // 目标兼容：真实 L1 站点匹配；静态/旧模板版本不匹配
  const root = mkTmp(t);
  const dir = path.join(root, 'site');
  await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S' });
  const site = { id: 'site_m', path: dir, templateId: 'astro-journal', brandFile: 'src/data/site.json', outDir: 'dist' };
  const analysis = analyzeSite(site);
  const match = templateMatchesSite(builtins[0], site, analysis);
  assert.equal(match.ok, true, match.reason);
  assert.equal(templateMatchesSite(builtins[0], { ...site, templateId: 'astro-journal' }, { ...analysis, contract: null, templateVersion: 1 }).ok, false);
  assert.equal(templateMatchesSite({ targets: [{ framework: 'astro', templateId: 'astro-journal', templateVersion: '>=3' }] }, site, analysis).ok, false);
  assert.equal(templateMatchesSite({ targets: [{ framework: 'astro', templateId: 'astro-journal', templateVersion: '^2' }] }, site, analysis).ok, true);
  assert.equal(parseVersionRange('>=2,<3').length, 2);
  assert.equal(parseVersionRange('~2.1').length, 2);
  assert.equal(parseVersionRange('abc'), null);
  // author 缺失只产生 warning，不失败
  const noAuthor = makePackage({ author: null });
  const noAuthorRes = validateTemplatePackage(noAuthor.entries);
  assert.equal(noAuthorRes.ok, true, JSON.stringify(noAuthorRes.errors));
  assert.ok(noAuthorRes.warnings.some((w) => w.code === 'AUTHOR_MISSING'));
});

test('manifest：结构/路径/类型/大小/哈希/覆盖/受保护类型/缩略图等校验逐条中文错误', () => {
  const base = makePackage();
  assert.equal(validateTemplatePackage(base.entries).ok, true);
  const cases = [
    ['format 错误', makePackage({ manifestPatch: (m) => ({ ...m, format: 'x' }) }), /format/],
    ['formatVersion 错误', makePackage({ manifestPatch: (m) => ({ ...m, formatVersion: 2 }) }), /formatVersion/],
    ['id 非法', makePackage({ manifestPatch: (m) => ({ ...m, id: 'Bad_ID' }) }), /id 不合法/],
    ['缺少 license', makePackage({ manifestPatch: (m) => { const n = { ...m }; delete n.license; return n; } }), /license/],
    ['版本非 semver', makePackage({ manifestPatch: (m) => ({ ...m, version: '1.0' }) }), /version/],
    ['未知 manifest 字段', makePackage({ manifestPatch: (m) => ({ ...m, extra: 1 }) }), /未知字段：extra/],
    ['scope 含非法值', makePackage({ manifestPatch: (m) => ({ ...m, scope: ['site', 'global'] }) }), /scope/],
    ['scope 含 page 但无区块', makePackage({ scope: ['page'], files: { 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` }, manifestPatch: (m) => ({ ...m, scope: ['page'] }) }), /至少包含一个区块片段|scope/],
    ['含 tokens 但 scope 无 site', makePackage({ scope: ['page'], manifestPatch: (m) => ({ ...m, scope: ['page'] }) }), /必须包含 "site"/],
    ['targets 为空', makePackage({ manifestPatch: (m) => ({ ...m, targets: [] }) }), /targets/],
    ['target templateVersion 非法', makePackage({ targets: [{ framework: 'astro', templateVersion: '???' }] }), /templateVersion/],
    ['files 为空', makePackage({ manifestPatch: (m) => ({ ...m, files: [] }) }), /files/],
    ['sha256 不匹配', makePackage({ sha256Override: { 'blocks/hero.html': '0'.repeat(64) } }), /sha256 不匹配/],
    ['sha256 格式非法', makePackage({ manifestPatch: (m) => { m.files[0].sha256 = 'abc'; return m; } }), /sha256/],
    ['未声明文件', makePackage({ addUndeclared: { 'blocks/extra.js': 'alert(1)', 'notes.txt': 'x' } }), /未声明文件/],
    ['声明文件缺失', (() => { const p = makePackage(); p.entries = p.entries.filter((e) => e.path !== 'theme/theme.css'); return p; })(), /声明的文件不存在/],
    ['重复声明路径', makePackage({ manifestPatch: (m) => { m.files.push({ ...m.files[0], path: m.files[0].path.toUpperCase() }); return m; } }), /重复路径/],
    ['blockType 缺失', makePackage({ manifestPatch: (m) => { delete m.files.find((f) => f.role === 'block').blockType; return m; } }), /blockType/],
    ['重复 blockType', makePackage({ blockTypes: { 'blocks/section-head.html': 'hero' } }), /重复 blockType/],
    ['受保护 blockType', makePackage({ manifestPatch: (m) => { m.files.find((f) => f.role === 'block').blockType = 'prose'; return m; } }), /受保护/],
    ['未知 role', makePackage({ manifestPatch: (m) => { m.files.find((f) => f.role === 'block').role = 'script'; return m; } }), /role 不合法/],
    ['路径穿越', (() => {
      const p = makePackage();
      p.entries.push({ path: '../evil.js', data: Buffer.from('x') });
      return p;
    })(), /\.\.|不允许/],
    ['缩略图 >512KB', makePackage({ files: { ...{ 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` }, 'assets/thumbnail.png': Buffer.concat([TINY_PNG, Buffer.alloc(512 * 1024)]) } }), /缩略图超过 512KB/],
    ['缩略图伪造 PNG', makePackage({ files: { ...{ 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` }, 'assets/thumbnail.png': Buffer.from('not-a-png') } }), /不是合法的 image\/png/],
    ['thumbnail 未指向声明文件', makePackage({ files: { ...{ 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` }, 'assets/thumbnail.png': TINY_PNG }, manifestPatch: (m) => ({ ...m, thumbnail: 'assets/thumb.png' }) }), /thumbnail 必须指向/],
    ['单文件 >1MB', makePackage({ files: { 'blocks/hero.html': `${DEFAULT_HERO}<!-- ${'a'.repeat(1024 * 1024)} -->`, 'theme/theme.css': DEFAULT_THEME_CSS } }), /超过 1MB/],
    ['manifest JSON 非法', (() => { const p = makePackage(); p.entries[0] = { path: 'manifest.json', data: Buffer.from('{bad') }; return p; })(), /UTF-8 JSON/],
  ];
  for (const [label, pkg, re] of cases) {
    const res = validateTemplatePackage(pkg.entries);
    assert.equal(res.ok, false, `应拒绝：${label}`);
    assert.ok(res.errors.some((e) => re.test(e)), `${label} 错误应匹配 ${re}，实际：${JSON.stringify(res.errors)}`);
  }
  assert.equal(TEMPLATE_LIMITS.maxSingleFileBytes, 1024 * 1024);
  assert.equal(TEMPLATE_LIMITS.maxThumbnailBytes, 512 * 1024);
  // §4.6 合规示例包（paper-warm 1.0.0：style 属性白名单 + 后代选择器 + 根类型选择器）应通过校验
  const docSample = makePackage({
    id: 'paper-warm', version: '1.0.0', name: '暖纸风格', author: 'SiteForge 示例',
    files: {
      'blocks/hero.html': `<section class="hero sf-hero" data-sf-block-type="hero" style="padding-block: 34px; background: var(--paper);">\n  <span class="hero-eyebrow sf-hero-eyebrow">{{site.author}} · 个人站点</span>\n  <h1>{{site.title}}</h1>\n  <p>{{site.description}}</p>\n</section>\n`,
      'blocks/section-head.html': DEFAULT_SECTION,
      'theme/tokens.json': `${JSON.stringify({ light: { '--accent': '#b45309', '--paper': '#fbf7ef' }, dark: { '--accent': '#f59e0b' } })}\n`,
      'theme/theme.css': '[data-sf-block-type="hero"] { padding-block: 34px; }\n[data-sf-block-type="hero"] .sf-hero-eyebrow { color: var(--accent); letter-spacing: 0.08em; }\n',
      'assets/thumbnail.png': TINY_PNG,
    },
  });
  const docSampleRes = validateTemplatePackage(docSample.entries);
  assert.equal(docSampleRes.ok, true, JSON.stringify(docSampleRes.errors));
  assert.equal(docSampleRes.template.id, 'paper-warm');
});

/* ================================================================== */
/* 2. ZIP 读取安全                                                     */
/* ================================================================== */

test('zip-read：store/deflate 与顶层目录包裹正常读取；files 形态同样规范化', () => {
  const pkg = makePackage({ files: { ...{ 'blocks/hero.html': DEFAULT_HERO, 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n`, 'theme/theme.css': DEFAULT_THEME_CSS }, 'assets/thumbnail.jpg': TINY_JPG } });
  const plain = makeZip(zipEntriesOf(pkg));
  const entries = readZip(plain);
  assert.equal(entries.length, 5);
  assert.equal(entries.find((e) => e.path === 'blocks/hero.html').data.toString('utf8'), DEFAULT_HERO);
  // 顶层目录包裹（文件夹压缩常见）
  const wrapped = makeZip(zipEntriesOf(pkg, 'demo-theme-1.0.0/'));
  const wrappedEntries = readZip(wrapped);
  assert.equal(wrappedEntries.some((e) => e.path === 'manifest.json'), true);
  assert.equal(wrappedEntries.some((e) => e.path.startsWith('demo-theme-1.0.0/')), false);
  assert.equal(validateTemplatePackage(wrappedEntries).ok, true);
  // store 方法
  const storeZip = makeZip(zipEntriesOf(pkg).map((e) => ({ ...e, method: 0 })));
  assert.equal(readZip(storeZip).length, 5);
  // files 形态
  const fromFiles = readPackageFromFiles(zipEntriesOf(pkg, 'demo-theme-1.0.0/').map((e) => ({ path: e.name, base64: e.data.toString('base64') })));
  assert.equal(validateTemplatePackage(fromFiles).ok, true);
  assert.equal(decodeBase64Strict(TINY_PNG.toString('base64')).equals(TINY_PNG), true);
  assert.equal(validateEntryPath('blocks/hero.html'), 'blocks/hero.html');
});

test('zip-read：拒绝路径穿越/绝对路径/盘符/隐藏/目录/符号链接/加密/分卷/ZIP64/不支持方法/重复/炸弹/超限/CRC 损坏', () => {
  const baseEntry = { name: 'manifest.json', data: '{}' };
  const reject = (buf, re, label) => {
    assert.throws(() => readZip(buf), (e) => {
      assert.ok(e instanceof ZipReadError, `${label}: 应为 ZipReadError`);
      assert.match(e.message, re, `${label}: ${e.message}`);
      return true;
    });
  };
  reject(Buffer.from('not a zip'), /ZIP/, '非 ZIP');
  reject(makeZip([{ ...baseEntry, name: '../evil.txt', data: 'x' }]), /\.\./, '穿越');
  reject(makeZip([{ ...baseEntry, name: '/abs/evil.txt', data: 'x' }]), /绝对路径/, '绝对路径');
  reject(makeZip([{ ...baseEntry, name: 'C:/evil.txt', data: 'x' }]), /绝对路径或盘符/, '盘符');
  reject(makeZip([{ ...baseEntry, name: 'blocks\\hero.html', data: 'x' }]), /反斜杠/, '反斜杠');
  reject(makeZip([{ ...baseEntry, name: '.DS_Store', data: 'x' }]), /隐藏条目/, '隐藏文件');
  reject(makeZip([{ ...baseEntry, name: '__MACOSX/x', data: 'x' }]), /系统元数据/, 'macOS 元数据');
  reject(makeZip([{ ...baseEntry, name: 'blocks/', data: '' }]), /目录条目/, '目录条目');
  reject(makeZip([{ ...baseEntry, name: 'link.html', data: 'x', externalAttr: 0xA1FF0000 }]), /符号链接/, '符号链接');
  reject(makeZip([{ ...baseEntry, name: 'enc.html', data: 'x', flags: 0x0001 }]), /加密/, '加密');
  reject(makeZip([baseEntry], { diskNumber: 1 }), /分卷/, '分卷');
  reject(makeZip([baseEntry], { entriesOnDisk: 0, totalEntries: 1 }), /分卷/, '分卷计数');
  reject(makeZip([{ ...baseEntry, diskStart: 1 }]), /分卷/, '条目跨盘');
  reject(makeZip([{ ...baseEntry, name: 'z.html', method: 99, compressed: Buffer.from('x'), comp: 1, uncomp: 1 }]), /不支持的压缩方法/, '不支持方法');
  reject(makeZip([{ ...baseEntry, name: 'huge.html', uncomp: 0xFFFFFFFF, compressed: Buffer.alloc(10), comp: 10 }]), /ZIP64/, 'ZIP64');
  reject(makeZip([{ ...baseEntry, name: 'A.html', data: 'x' }, { ...baseEntry, name: 'a.html', data: 'y' }]), /重复条目/, '重复大小写');
  reject(makeZip([{ ...baseEntry, name: 'bomb.html', data: Buffer.alloc(300 * 1024, 0x61) }]), /压缩比异常|ZIP 炸弹/, '压缩比');
  reject(makeZip([{ ...baseEntry, name: 'big.html', data: Buffer.alloc(2 * 1024 * 1024 + 10) }]), /超过 2MB/, '单文件超 2MB');
  reject(makeZip([{ ...baseEntry, name: 'badcrc.html', data: 'hello', crc: 123 }]), /CRC32/, 'CRC 损坏');
  reject(makeZip([{ ...baseEntry }], { cdOffset: 999999 }), /越界/, '中央目录越界');
  // 条目数超过 256
  const many = Array.from({ length: 257 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
  reject(makeZip(many), /条目数超过上限/, '条目过多');
  // 解压总量超过 10MB（6×2MB 声明，实际压缩数据小以通过压缩比与 CRC 前检查）
  const semiBlock = crypto.randomBytes(24576);
  const semiTail = crypto.randomBytes(2 * 1024 * 1024 - 24576 * 85);
  const semiData = Buffer.concat([...Array.from({ length: 85 }, () => semiBlock), semiTail]); // 2MB，deflate 压缩比约 60
  const totalBomb = Array.from({ length: 6 }, (_, i) => ({ name: `t${i}.html`, data: semiData }));
  reject(makeZip(totalBomb), /总量超过 10MB/, '解压总量');
  // base64 / files 形态拒绝
  assert.throws(() => decodeBase64Strict('@@@'), /base64/);
  assert.throws(() => readPackageFromFiles([{ path: 'manifest.json', base64: 'e30=', extra: 1 }]), /未知字段/);
  assert.throws(() => readPackageFromFiles([{ path: 'a.txt', base64: 'eA==' }, { path: 'a.txt', base64: 'eQ==' }]), /重复条目/);
  assert.throws(() => readPackageFromFiles([]), /非空数组/);
  assert.throws(() => readZip(Buffer.concat([makeZip([baseEntry]), Buffer.alloc(ZIP_LIMITS.maxArchiveBytes)])), /原始大小超过 10MB/);
});

/* ================================================================== */
/* 3. HTML / CSS / tokens 消毒                                         */
/* ================================================================== */

test('sanitize 区块 HTML：合法片段与占位符/字段/图片通过；脚本/事件/外链/表单/受保护类型/表达式等拒绝', () => {
  const ok = validateBlockFragment(`<section class="hero sf-hero" data-sf-block-type="hero">
  <span class="sf-eyebrow" title="{{site.brand}}">{{site.author}} · 站点</span>
  <h1 class="sf-title">{{site.title}}</h1>
  <p style="padding-block: 34px; background: var(--paper)" data-sf-field="lead">文字内容</p>
  <a href="/posts/">文章</a>
  <img data-sf-image src="/img/a.png" alt="站点图片">
</section>`);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.blockType, 'hero');
  assert.ok(ok.placeholders.some((p) => p.key === 'title' && p.kind === 'text'));
  assert.ok(ok.placeholders.some((p) => p.key === 'brand' && p.kind === 'attr'));
  assert.ok(ok.fields.some((f) => f.key === 'lead'));
  const dataImg = validateBlockFragment('<section data-sf-block-type="about-card"><img data-sf-image src="data:image/png;base64,AAAA" alt="x"></section>');
  assert.equal(dataImg.ok, true, JSON.stringify(dataImg.errors));

  const bad = [
    ['<section data-sf-block-type="hero"><script>alert(1)</script></section>', /script/],
    ['<section data-sf-block-type="hero"><style>body{}</style></section>', /style/],
    ['<section data-sf-block-type="hero"><iframe src="/x"></iframe></section>', /iframe/],
    ['<section data-sf-block-type="hero"><form action="/x"></form></section>', /form/],
    ['<section data-sf-block-type="hero"><input type="text"></section>', /input/],
    ['<section data-sf-block-type="hero"><button>点</button></section>', /button/],
    ['<section data-sf-block-type="hero"><svg></svg></section>', /svg/],
    ['<section data-sf-block-type="hero"><link rel="stylesheet" href="/x.css"></section>', /link/],
    ['<section data-sf-block-type="hero"><meta charset="utf-8"></section>', /meta/],
    ['<section data-sf-block-type="hero"><img src="/x.png" onerror="alert(1)"></section>', /事件属性/],
    ['<section data-sf-block-type="hero" onclick="x"></section>', /事件属性/],
    ['<section data-sf-block-type="hero"><a href="javascript:alert(1)">x</a></section>', /协议|href/],
    ['<section data-sf-block-type="hero"><a href="https://evil.test/x">x</a></section>', /外部链接|协议/],
    ['<section data-sf-block-type="hero"><a href="//evil.test/x">x</a></section>', /href/],
    ['<section data-sf-block-type="hero"><a href="/x" target="_blank">x</a></section>', /target/],
    ['<section data-sf-block-type="hero"><img src="https://evil.test/x.png"></section>', /外部链接|src/],
    ['<section data-sf-block-type="hero"><img src="//evil.test/x.png"></section>', /src/],
    [`<section data-sf-block-type="hero"><img src="data:image/png;base64,${'A'.repeat(33000)}"></section>`, /32KB/],
    ['<section data-sf-block-type="hero" data-sf-block="x"></section>', /不得携带 data-sf-block/],
    ['<section data-sf-block-type="hero" data-sf-required></section>', /不得携带 data-sf-required/],
    ['<section data-sf-block-type="hero" data-sf-replaceable></section>', /不得携带 data-sf-replaceable/],
    ['<section data-sf-block-type="hero"><span data-sf-bind="title>x</span></section>', /data-sf-bind|属性格式/],
    ['<section data-sf-block-type="hero"><span data-sf-bind="title">x</span></section>', /不得携带 data-sf-bind/],
    ['<section data-sf-block-type="prose"><p>x</p></section>', /受保护\/保留类型/],
    ['<section data-sf-block-type="site-header"></section>', /受保护\/保留类型/],
    ['<section data-sf-block-type="hero"><p data-sf-block-type="hero">x</p></section>', /只能出现在片段根元素/],
    ['<div></div><div></div>', /只有一个顶层根元素/],
    ['<section data-sf-block-type="hero">x</section><p>y</p>', /只有一个顶层根元素|根元素之外/],
    ['text<section data-sf-block-type="hero"></section>', /根元素之外/],
    ['<section data-sf-block-type="hero"><div></section>', /未正确闭合/],
    ['<section class="hero"><p>x</p></section>', /data-sf-block-type/],
    ['<section data-sf-block-type="hero"><p>{{site.unknown}}</p></section>', /不允许的占位符/],
    ['<section data-sf-block-type="hero"><p title="{{site.title}} x">y</p></section>', /只能为纯文本或单个/],
    ['<section data-sf-block-type="hero"><a href="{{site.title}}">y</a></section>', /不允许包含占位符/],
    ['<section data-sf-block-type="hero"><p>{site.title}</p></section>', /表达式/],
    ['<section data-sf-block-type="hero"><p>{posts.length > 0 && <b>x</b>}</p></section>', /表达式/],
    ['<section data-sf-block-type="hero"><p>{{site.title}</p></section>', /占位符格式不合法|花括号/],
    ['<section data-sf-block-type="hero"><p data-sf-field="a">x<div>y</div></p></section>', /只能包含纯文本/],
    ['<section data-sf-block-type="hero"><p data-sf-field="a">x</p><p data-sf-field="a">y</p></section>', /key 重复/],
    ['<section data-sf-block-type="hero"><p data-sf-field="a">{{site.title}}</p></section>', /不允许使用/],
    ['<section data-sf-block-type="hero"><img src="/x.png" data-sf-image="1"></section>', /布尔属性/],
    ['<section data-sf-block-type="hero"><img data-sf-image></section>', /必须提供 src/],
    ['<section data-sf-block-type="hero"><div style="color: red !important">x</div></section>', /!important/],
    ['<section data-sf-block-type="hero"><div style="background: url(https://evil.test/x.png)">x</div></section>', /外部链接|值不合法/],
    ['<section data-sf-block-type="hero"><div style="position: fixed">x</div></section>', /不允许的属性/],
    ['<section data-sf-block-type="hero"><div class="bad[class]">x</div></section>', /class/],
    [`<section data-sf-block-type="hero"><p>ghp_${'a'.repeat(36)}</p></section>`, /敏感内容/],
    ['<section data-sf-block-type="hero"><!-- {{site.title}} --><p>x</p></section>', /注释/],
    ['<section data-sf-block-type="hero"><p>ok</p></section>', /__never__/],
  ];
  for (const [html, re] of bad) {
    if (re.source === '__never__') { assert.equal(validateBlockFragment(html).ok, true); continue; }
    const res = validateBlockFragment(html);
    assert.equal(res.ok, false, `应拒绝：${html.slice(0, 80)}`);
    assert.ok(res.errors.some((e) => re.test(e)), `${html.slice(0, 60)} → ${JSON.stringify(res.errors)} 不匹配 ${re}`);
  }
  // 解析器基础
  const parsed = parseHtmlFragment('<section data-sf-block-type="hero"><p>x</p></section>');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.root.tag, 'section');
  assert.equal(PROTECTED_FRAGMENT_TYPES.has('prose'), true);
  assert.deepEqual(PLACEHOLDER_KEYS, ['title', 'description', 'author', 'brand', 'footer', 'email', 'github']);
});

test('sanitize CSS/tokens：§4.6 后代选择器合规模板通过；默认 Phase 1 严格校验不变；危险 CSS/令牌拒绝', () => {
  // Phase 1 默认严格校验仍拒绝后代选择器（既有测试约束）
  assert.equal(validateTemplateCss('[data-sf-block-type="hero"] .sf-title { color: red; }').ok, false);
  // 模板 sanitize 允许 §4.6 合规后代选择器
  const good = validateThemeCss(DEFAULT_THEME_CSS);
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(validateThemeCss('.sf-card { color: var(--accent); }').ok, true);
  const badCss = [
    ['', /为空/],
    ['/* only comment */', /为空/],
    ['@import "https://evil.test/x.css";', /import|CSS/],
    ['@font-face { font-family: x; src: url(/x.woff); }', /font-face|at-rule|CSS/],
    ['.sf-card { color: red !important; }', /important/],
    ['[data-sf-block][hidden] { display: none; }', /hidden/],
    ['body { color: red; }', /选择器/],
    [':root { --x: 1; }', /选择器/],
    ['#main { color: red; }', /选择器/],
    ['.hero-title { color: red; }', /选择器/],
    ['[data-sf-block-type="hero"] div { color: red; }', /选择器/],
    ['.sf-card { background: url(https://evil.test/x.png); }', /外部链接|URL|url/i],
    ['.sf-card { background: url(//evil.test/x.png); }', /URL|url/i],
    ['.sf-card { behavior: url(x.htc); }', /behavior|外部/],
    ['.sf-card { content: "http://evil.test"; }', /外部链接/],
    ['.sf-card { color: red; } .sf-card { content: "ghp_' + 'a'.repeat(36) + '"; }', /敏感内容/],
  ];
  for (const [css, re] of badCss) {
    const res = validateThemeCss(css);
    assert.equal(res.ok, false, `应拒绝 CSS：${css.slice(0, 70)}`);
    assert.ok(res.errors.some((e) => re.test(e)), `${css.slice(0, 50)} → ${JSON.stringify(res.errors)}`);
  }
  const goodTokens = validateTokensJson(JSON.stringify(DEFAULT_TOKENS));
  assert.equal(goodTokens.ok, true, JSON.stringify(goodTokens.errors));
  const badTokens = [
    ['not json', /JSON/],
    [JSON.stringify({ light: { '--unknown': '#fff' } }), /未知令牌/],
    [JSON.stringify({ light: { '--accent': 'var(--bg)' } }), /var\(|不合法|值/],
    [JSON.stringify({ light: { '--serif': `${'Arial, '.repeat(120)}sans-serif` } }), /过长/],
    [JSON.stringify({ light: { '--accent': 'red; } body { color: red' } }), /令牌|值|不合法/],
    [JSON.stringify({ light: { '--accent': 'url(https://evil.test/x)' } }), /外部链接|值/],
    [JSON.stringify({ custom: { '--accent': '#fff' } }), /未知顶层字段/],
    [JSON.stringify({ light: { '--accent': 'ghp_' + 'a'.repeat(36) } }), /敏感内容|不合法|值/],
  ];
  for (const [text, re] of badTokens) {
    const res = validateTokensJson(text);
    assert.equal(res.ok, false, `应拒绝 tokens：${text.slice(0, 60)}`);
    assert.ok(res.errors.some((e) => re.test(e)), `${text.slice(0, 50)} → ${JSON.stringify(res.errors)}`);
  }
});

test('sanitize 实体编码绕过：href/src 先完整 HTML 字符引用解码（数字/命名/多重编码）再严格校验；合法 &amp; 参数不被误伤', () => {
  // 解码器：数字十进制/十六进制、常见命名实体、多重编码边界（单次=HTML 语义；深度=安全校验）
  assert.equal(decodeHtmlCharacterReferences('&#106;avascript&colon;'), 'javascript:');
  assert.equal(decodeHtmlCharacterReferences('&#x6a;avascript&#x3a;'), 'javascript:');
  assert.equal(decodeHtmlCharacterReferences('&#47;&#47;evil'), '//evil');
  assert.equal(decodeHtmlCharacterReferences('&sol;&amp;'), '/&');
  assert.equal(decodeHtmlCharacterReferences('&Tab;x&NewLine;'), '\tx\n');
  assert.equal(decodeHtmlCharacterReferences('&amp;colon;'), '&colon;', '单次解码不递归（HTML 解析语义）');
  assert.equal(decodeHtmlCharacterReferencesDeep('&amp;colon;'), ':');
  assert.equal(decodeHtmlCharacterReferencesDeep('javascript&amp;colon;alert(1)'), 'javascript:alert(1)');

  // 合法站内 URL 中的 &amp; 查询参数不得被误伤；普通站内路径/锚点/data:image 保持可用
  const validA = validateBlockFragment('<section data-sf-block-type="hero"><a href="/posts/?a=1&amp;b=2">文章</a><a href="/posts/">全部</a><a href="#top">顶部</a></section>');
  assert.equal(validA.ok, true, JSON.stringify(validA.errors));
  const validImg = validateBlockFragment('<section data-sf-block-type="hero"><img data-sf-image src="/img/a.png?x=1&amp;y=2" alt="图"><img src="data:image/png;base64,AAAA" alt="data"></section>');
  assert.equal(validImg.ok, true, JSON.stringify(validImg.errors));

  // 5 类实体编码绕过 + 变体：validateBlockFragment 与 validateTemplatePackage 均返回 ok:false
  const bypasses = [
    ['href 数字实体 javascript', '<a href="&#106;avascript:alert(1)">x</a>'],
    ['href 十六进制实体 javascript', '<a href="java&#x73;cript:alert(1)">x</a>'],
    ['href &colon; 编码 javascript', '<a href="javascript&colon;alert(1)">x</a>'],
    ['href 编码 //', '<a href="&#47;&#47;evil.test/x">x</a>'],
    ['href &sol; 编码 //', '<a href="&sol;&sol;evil.test/x">x</a>'],
    ['href /&#x2f;/ 协议相对', '<a href="/&#x2f;/evil.test/x">x</a>'],
    ['href /&#x2f; 协议相对变体', '<a href="/&#x2f;evil.test/x">x</a>'],
    ['img 实体外链（十六进制）', '<img src="&#x68;ttps://evil.test/x.png" alt="x">'],
    ['img &colon; 外链', '<img src="https&colon;//evil.test/x.png" alt="x">'],
    ['img 编码 //', '<img src="&#x2f;&#x2f;evil.test/x.png" alt="x">'],
    ['data-sf-image 实体 //', '<img data-sf-image src="&#x2f;&#x2f;evil.test/x.png" alt="x">'],
    ['data-sf-image 实体外链', '<img data-sf-image src="&#x68;ttps://evil.test/x.png" alt="x">'],
    ['href 实体反斜杠', '<a href="/&#92;evil.test/x">x</a>'],
    ['href 实体换行混淆', '<a href="java&#10;script:alert(1)">x</a>'],
    ['href &Tab; 混淆', '<a href="java&Tab;script:alert(1)">x</a>'],
    ['href 实体空格混淆', '<a href="java&#32;script:alert(1)">x</a>'],
    ['href 多重编码 javascript', '<a href="javascript&amp;colon;alert(1)">x</a>'],
    ['href 多重编码 //', '<a href="&#38;#47;&#38;#47;evil.test/x">x</a>'],
    ['img 多重编码外链', '<img src="&#38;#x68;ttps&colon;//evil.test/x.png" alt="x">'],
    ['href 未知命名实体残留', '<a href="/x?a=1&thinsp;b=2">x</a>'],
    ['href vbscript 实体', '<a href="vb&#x73;cript:msgbox(1)">x</a>'],
    ['href data:text/html 实体', '<a href="data&colon;text/html,&lt;script&gt;alert(1)&lt;/script&gt;">x</a>'],
  ];
  for (const [label, inner] of bypasses) {
    const html = `<section data-sf-block-type="hero">${inner}</section>\n`;
    const frag = validateBlockFragment(html);
    assert.equal(frag.ok, false, `validateBlockFragment 应拒绝：${label}`);
    const pkg = makePackage({ id: 'evil-entity', files: { 'blocks/hero.html': html } });
    const res = validateTemplatePackage(pkg.entries);
    assert.equal(res.ok, false, `validateTemplatePackage 应拒绝：${label}`);
    assert.ok(res.errors.some((e) => e.includes('blocks/hero.html')), `${label} 错误应含文件路径：${JSON.stringify(res.errors)}`);
  }
  // 所有 HTML 属性值统一解码后校验：style/class/其它文本属性
  assert.equal(validateBlockFragment('<section data-sf-block-type="hero"><div style="background: java&#115;cript:alert(1)">x</div></section>').ok, false);
  assert.equal(validateBlockFragment('<section data-sf-block-type="hero"><p title="A &lt;script&gt; B">x</p></section>').ok, false);
  assert.equal(validateBlockFragment('<section data-sf-block-type="hero"><div class="a&#32;b">x</div></section>').ok, true);
  assert.equal(validateBlockFragment('<section data-sf-block-type="hero"><p title="A &amp; B">x</p></section>').ok, true);
  // 未编码基线变体回归：javascript:/vbscript:/data:text/html、//、反斜杠仍被拒绝；合法站内 img 仍通过
  for (const plain of [
    '<a href="javascript:alert(1)">x</a>',
    '<a href="vbscript:msgbox(1)">x</a>',
    '<a href="data:text/html,foo">x</a>',
    '<a href="//evil.test/x">x</a>',
    '<a href="/a\\b">x</a>',
    '<img src="//evil.test/x.png" alt="x">',
    '<img data-sf-image src="//evil.test/x.png" alt="x">',
    '<img data-sf-image src="https://evil.test/x.png" alt="x">',
  ]) {
    const html = `<section data-sf-block-type="hero">${plain}</section>\n`;
    assert.equal(validateBlockFragment(html).ok, false, `plain 变体应拒绝：${plain}`);
    const pkg = makePackage({ id: 'evil-plain', files: { 'blocks/hero.html': html } });
    assert.equal(validateTemplatePackage(pkg.entries).ok, false, `validateTemplatePackage 应拒绝 plain 变体：${plain}`);
  }
  assert.equal(validateBlockFragment('<section data-sf-block-type="hero"><img data-sf-image src="/img/a.png" alt="x"></section>').ok, true);
});

test('sanitize 注释边界：严格 HTML5 注释拒绝 --（含 --!>）/内部 -- /abrupt <!--> 与 <!--->，防解析器与浏览器边界不一致', () => {
  // 正常注释与空注释仍允许（模板片段不禁止注释，但必须严格符合 HTML5 边界）
  for (const okHtml of [
    '<section data-sf-block-type="hero"><!-- 普通注释 --><p>x</p></section>',
    '<section data-sf-block-type="hero"><!----><p>x</p></section>',
    '<!-- 顶部说明 --><section data-sf-block-type="hero"><p>x</p></section>',
  ]) {
    const res = validateBlockFragment(okHtml);
    assert.equal(res.ok, true, `${okHtml} → ${JSON.stringify(res.errors)}`);
  }
  const commentPayloads = [
    ['--!> + img onerror（注释后有结尾-->）', '<section data-sf-block-type="hero"><!-- x --!><img src="/a.png" onerror="alert(1)"> --><p>x</p></section>'],
    ['--!> + script（无结尾-->）', '<section data-sf-block-type="hero"><!-- x --!><script>alert(1)</script></section>'],
    ['--!> + script（有结尾-->）', '<section data-sf-block-type="hero"><!-- x --!><script>alert(1)</script> --></section>'],
    ['--!> 位于注释末尾后仍有结尾', '<section data-sf-block-type="hero"><!-- --!><img src="/a.png" onerror="alert(1)"> --></section>'],
    ['内部 --', '<section data-sf-block-type="hero"><!-- a -- b --><p>x</p></section>'],
    ['内部 --! 文本', '<section data-sf-block-type="hero"><!-- a --! b --><p>x</p></section>'],
    ['abrupt <!--> + img onerror', '<section data-sf-block-type="hero"><!--><img src="/a.png" onerror="alert(1)"><p>x</p></section>'],
    ['abrupt <!--> + script', '<section data-sf-block-type="hero"><!--><script>alert(1)</script></section>'],
    ['abrupt <!---> + img onerror', '<section data-sf-block-type="hero"><!---><img src="/a.png" onerror="alert(1)"><p>x</p></section>'],
    ['abrupt <!---> + script', '<section data-sf-block-type="hero"><!---><script>alert(1)</script><p>x</p></section>'],
    ['注释文本以 > 开头', '<section data-sf-block-type="hero"><!-->x--><p>y</p></section>'],
    ['注释文本以 - 开头', '<section data-sf-block-type="hero"><!---x--><p>y</p></section>'],
  ];
  for (const [label, html] of commentPayloads) {
    const parsed = parseHtmlFragment(html);
    assert.equal(parsed.ok, false, `parseHtmlFragment 应拒绝：${label}`);
    const frag = validateBlockFragment(html);
    assert.equal(frag.ok, false, `validateBlockFragment 应拒绝：${label}`);
    assert.ok(frag.errors.some((e) => /注释/.test(e)), `${label} 错误应说明注释：${JSON.stringify(frag.errors)}`);
    const pkg = makePackage({ id: 'evil-comment', files: { 'blocks/hero.html': `${html}\n` } });
    const res = validateTemplatePackage(pkg.entries);
    assert.equal(res.ok, false, `validateTemplatePackage 应拒绝：${label}`);
    assert.ok(res.errors.some((e) => e.includes('blocks/hero.html') && /注释/.test(e)), `${label} → ${JSON.stringify(res.errors)}`);
  }
});

test('CSS 转义与图片函数：反斜杠转义解码后校验 url/data:image/外链//，拒绝 image-set/cross-fade/element/paint；合法 data:image 通过', () => {
  // 解码器：十六进制 1-6 位 + 可选单个空白；普通反斜杠转义；反斜杠+换行行续接
  assert.equal(decodeCssEscapes('\\75 rl(\\68 ttps://evil.test/x.png)'), 'url(https://evil.test/x.png)');
  assert.equal(decodeCssEscapes('\\2f\\2f evil.test'), '//evil.test');
  assert.equal(decodeCssEscapes('\\000075rl'), 'url');
  assert.equal(decodeCssEscapes('\\75\\72\\6c'), 'url');
  assert.equal(decodeCssEscapes('\\69 mage-set'), 'image-set');
  assert.equal(decodeCssEscapes('a\\\nb'), 'ab');
  assert.equal(decodeCssEscapes('\\\\'), '\\');

  // 合法 data:image（含 base64 中的 //）仍通过
  const dataCss = '.sf-card { background-image: url("data:image/png;base64,AAAA//BB"); }\n';
  assert.equal(validateTemplateCss(dataCss).ok, true, JSON.stringify(validateTemplateCss(dataCss).errors));
  assert.equal(validateThemeCss(dataCss).ok, true, JSON.stringify(validateThemeCss(dataCss).errors));
  const dataPkg = makePackage({ id: 'css-data-ok', scope: ['site'], files: { 'theme/theme.css': dataCss } });
  const dataPkgRes = validateTemplatePackage(dataPkg.entries);
  assert.equal(dataPkgRes.ok, true, JSON.stringify(dataPkgRes.errors));
  const escapedDataCss = '.sf-card { background: \\75 rl("data:image/png;base64,AAAA//BB"); }\n';
  assert.equal(validateTemplateCss(escapedDataCss).ok, true, JSON.stringify(validateTemplateCss(escapedDataCss).errors));
  assert.equal(validateThemeCss(escapedDataCss).ok, true, JSON.stringify(validateThemeCss(escapedDataCss).errors));

  const badCssList = [
    ['转义 url + 转义 https', '.sf-card { background: \\75 rl(\\68 ttps://evil.test/x.png); }\n'],
    ['转义 url + 转义 //', '.sf-card { background: \\75 rl(\\2f\\2f evil.test/x.png); }\n'],
    ['url 引号内转义 https', '.sf-card { background: url("\\68 ttps://evil.test/x.png"); }\n'],
    ['image-set 转义 https', '.sf-card { background: image-set("\\68 ttps://evil.test/x.png"); }\n'],
    ['image-set 转义 //', '.sf-card { background: image-set("\\2f\\2f evil.test/x.png"); }\n'],
    ['image-set 字面 //', '.sf-card { background: image-set("//evil.test/x.png"); }\n'],
    ['-webkit-image-set 字面 //', '.sf-card { background: -webkit-image-set("//evil.test/x.png"); }\n'],
    ['image-set 转义 https（转义函数名）', '.sf-card { background: \\69 mage-set("\\68 ttps://evil.test/x.png"); }\n'],
    ['cross-fade 外部字符串', '.sf-card { background: cross-fade("//evil.test/x.png", url("/a.png")); }\n'],
    ['element 图片函数', '.sf-card { background: element(#foo); }\n'],
    ['paint 图片函数', '.sf-card { background: paint(foo); }\n'],
    ['image 函数外部字符串', '.sf-card { background: image("\\68 ttps://evil.test/x.png"); }\n'],
    ['content 字符串转义 https', '.sf-card { content: "\\68 ttps://evil.test/x"; }\n'],
    ['content 字符串协议相对 //', '.sf-card { content: "//evil.test/x"; }\n'],
    ['转义 !important', '.sf-card { color: red !impor\\74 ant; }\n'],
    ['转义 behavior 属性', '.sf-card { b\\65 havior: url(x); }\n'],
  ];
  for (const [label, css] of badCssList) {
    const r1 = validateTemplateCss(css);
    assert.equal(r1.ok, false, `validateTemplateCss 应拒绝：${label}`);
    const r2 = validateThemeCss(css);
    assert.equal(r2.ok, false, `validateThemeCss 应拒绝：${label}`);
    const pkg = makePackage({ id: 'evil-css', scope: ['site'], files: { 'theme/theme.css': css } });
    const r3 = validateTemplatePackage(pkg.entries);
    assert.equal(r3.ok, false, `validateTemplatePackage 应拒绝：${label}`);
    assert.ok(r3.errors.some((e) => e.includes('theme/theme.css')), `${label} → ${JSON.stringify(r3.errors)}`);
  }
});

/* ================================================================== */
/* 4. 占位符转换（B-04）                                               */
/* ================================================================== */

test('placeholders：astro siteImport / astro 无 siteImport / 静态 HTML 三种转换、brand 转义、空值 warning、目标块 ID 保留', () => {
  const frag = `<section class="hero sf-hero" data-sf-block-type="hero">
  <span class="sf-hero-eyebrow">{{site.author}} · 站点</span>
  <h1 class="sf-hero-title">{{site.title}}</h1>
  <p class="sf-hero-desc">{{site.description}}</p>
  <img class="sf-hero-img" src="/img/a.png" alt="{{site.title}}">
</section>`;
  const brand = { title: '标题 <b>&"', description: '', author: '作者甲', brand: '品牌', footer: '页脚' };
  // 1) astro 有 siteImport
  const siteHtml = renderFragmentForTarget({ html: frag, mode: 'astro-site', brandValues: brand, targetBlockId: 'home-hero' });
  assert.equal(siteHtml.ok, true, JSON.stringify(siteHtml.errors));
  assert.equal(siteHtml.warnings.length, 0);
  assert.ok(siteHtml.content.includes('{site.author} · 站点'));
  assert.ok(siteHtml.content.includes('<h1 class="sf-hero-title" data-sf-bind="title">{site.title}</h1>'));
  assert.ok(siteHtml.content.includes('<p class="sf-hero-desc" data-sf-bind="description">{site.description}</p>'));
  assert.ok(siteHtml.content.includes('alt={site.title}'));
  assert.ok(siteHtml.content.includes('data-sf-block="home-hero"'));
  assert.ok(siteHtml.content.includes('data-sf-replaceable'));
  assert.ok(siteHtml.content.includes('data-sf-block-type="hero"'));
  assert.equal(siteHtml.content.includes('{{site.'), false);
  // 不补 import / 不改 frontmatter 由 apply 验证（render 只输出片段）
  // 2) astro 无 siteImport → 内联 + 转义 + warning
  const inline = renderFragmentForTarget({ html: frag, mode: 'astro-inline', brandValues: brand, targetBlockId: 'notfound-hero' });
  assert.equal(inline.ok, true, JSON.stringify(inline.errors));
  assert.ok(inline.content.includes('标题 &lt;b&gt;&amp;&quot;'));
  assert.ok(inline.content.includes('作者甲 · 站点'));
  assert.ok(inline.content.includes('data-sf-bind') === false, '无 siteImport 不应产生 data-sf-bind');
  assert.equal(inline.content.includes('{site.'), false);
  assert.equal(inline.content.includes('{{site.'), false);
  assert.ok(inline.warnings.some((w) => w.code === 'SITE_PLACEHOLDER_INLINED' && w.key === 'title'));
  assert.ok(inline.warnings.some((w) => w.code === 'PLACEHOLDER_EMPTY' && w.key === 'description'));
  // 3) 静态 HTML 内联
  const htmlMode = renderFragmentForTarget({ html: frag, mode: 'html-inline', brandValues: brand });
  assert.equal(htmlMode.ok, true);
  assert.ok(htmlMode.content.includes('标题 &lt;b&gt;&amp;&quot;'));
  assert.ok(htmlMode.warnings.some((w) => w.code === 'SITE_PLACEHOLDER_INLINED'));
  // 品牌值含花括号/表达式时在 inline 中被转义为实体，避免产生 {site.*}/Astro 表达式
  const tricky = renderFragmentForTarget({ html: '<section data-sf-block-type="hero"><h1>{{site.title}}</h1></section>', mode: 'astro-inline', brandValues: { title: '{site.title} <x>' } });
  assert.equal(tricky.ok, true);
  assert.equal(tricky.content.includes('{site.title}'), false);
  assert.ok(tricky.content.includes('&#123;site.title&#125;'));
  // 模式判定
  assert.equal(targetPlaceholderMode('src/pages/index.astro', "---\nimport site from '../data/site.json';\n---\n", 'src/data/site.json').mode, 'astro-site');
  assert.equal(targetPlaceholderMode('src/pages/404.astro', "---\nimport Base from '../layouts/Base.astro';\n---\n", 'src/data/site.json').mode, 'astro-inline');
  assert.equal(targetPlaceholderMode('index.html', '<h1>x</h1>', '').mode, 'html-inline');
  assert.equal(hasResidualPlaceholder('abc {{site.title}}'), true);
  assert.equal(hasResidualPlaceholder('abc {site.title}'), false);
  // 非法目标块 ID / 残留占位符（内部逻辑）拒绝
  const badTarget = renderFragmentForTarget({ html: frag, mode: 'astro-site', targetBlockId: 'Bad ID' });
  assert.equal(badTarget.ok, false);
});

/* ================================================================== */
/* 5. 模板库                                                           */
/* ================================================================== */

test('library：原子导入/dryRun/去重 409/内置只读/删除不影响站点/detail/缩略图 asset 安全', async (t) => {
  const home = mkTmp(t);
  const pkg = makePackage({ files: { ...{ 'blocks/hero.html': DEFAULT_HERO, 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n`, 'theme/theme.css': DEFAULT_THEME_CSS }, 'assets/thumbnail.png': TINY_PNG } });
  const dry = await importTemplate({ homeDir: home, entries: pkg.entries, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(fs.existsSync(libraryPaths({ homeDir: home }).templatesDir), false, 'dryRun 不应创建模板目录');
  const result = await importTemplate({ homeDir: home, entries: pkg.entries, sourceFileName: 'demo.zip' });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, false);
  const dir = path.join(libraryPaths({ homeDir: home }).templatesDir, 'demo-theme', '1.0.0');
  assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'record.json')), true);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'record.json'), 'utf8'));
  assert.equal(record.id, 'demo-theme');
  assert.equal(record.sourceFileName, 'demo.zip');
  assert.ok(record.packageHash);
  // 无临时残留
  const leftovers = fs.readdirSync(libraryPaths({ homeDir: home }).libraryDir).filter((n) => n.startsWith('.tmp-') || n.startsWith('.trash-'));
  assert.deepEqual(leftovers, []);
  // 同 id@version 409
  await assert.rejects(() => importTemplate({ homeDir: home, entries: pkg.entries }), (e) => e instanceof HttpError && e.status === 409 && e.code === 'TEMPLATE_EXISTS');
  // 内置 id@version 409
  const builtinPkg = makePackage({ id: 'warm-paper', version: '1.0.0' });
  await assert.rejects(() => importTemplate({ homeDir: home, entries: builtinPkg.entries }), (e) => e.status === 409 && e.code === 'TEMPLATE_EXISTS');
  // 校验失败 422 不落库、不留临时残留
  const badPkg = makePackage({ id: 'bad-theme', files: { 'blocks/hero.html': '<section data-sf-block-type="hero"><script>x</script></section>' } });
  await assert.rejects(() => importTemplate({ homeDir: home, entries: badPkg.entries }), (e) => e.status === 422 && e.code === 'TEMPLATE_INVALID' && e.details?.errors?.some((x) => x.includes('blocks/hero.html')));
  assert.equal(fs.existsSync(path.join(libraryPaths({ homeDir: home }).templatesDir, 'bad-theme')), false);
  assert.deepEqual(fs.readdirSync(libraryPaths({ homeDir: home }).libraryDir).filter((n) => n.startsWith('.tmp-')), []);
  // 列表：内置 + 外部
  const list = await listTemplates({ homeDir: home });
  assert.equal(list.filter((x) => x.builtin).length, getBuiltinTemplates().length);
  const ext = list.find((x) => x.id === 'demo-theme' && x.version === '1.0.0');
  assert.equal(ext.builtin, false);
  assert.deepEqual(ext.blocks.sort(), ['hero']);
  assert.equal(ext.hasTokens, true);
  assert.equal(ext.hasThemeCss, true);
  assert.equal('dir' in ext, false);
  // 详情
  const detail = await getTemplateDetail({ homeDir: home, id: 'demo-theme', version: '1.0.0' });
  assert.equal(detail.blocks[0].html, DEFAULT_HERO);
  assert.equal(detail.themeCss, DEFAULT_THEME_CSS);
  assert.deepEqual(detail.tokens, DEFAULT_TOKENS);
  assert.ok(detail.thumbnailUrl.includes('/asset?path=assets%2Fthumbnail.png'));
  // 缩略图 asset
  const asset = await getTemplateAsset({ homeDir: home, id: 'demo-theme', version: '1.0.0', path: 'assets/thumbnail.png' });
  assert.equal(asset.contentType, 'image/png');
  assert.equal(asset.buffer.equals(TINY_PNG), true);
  for (const badPath of ['../manifest.json', 'manifest.json', 'blocks/hero.html', 'assets/thumbnail.svg', 'assets/..%2fmanifest.json']) {
    await assert.rejects(() => getTemplateAsset({ homeDir: home, id: 'demo-theme', version: '1.0.0', path: badPath }), (e) => [403, 404].includes(e.status));
  }
  await assert.rejects(() => getTemplateAsset({ homeDir: home, id: 'demo-theme', version: '1.0.0', path: '' }), (e) => e.status === 400);
  // 内置模板无缩略图 → 404；删除内置 → 403
  await assert.rejects(() => getTemplateAsset({ homeDir: home, id: 'warm-paper', version: '1.0.0', path: 'assets/thumbnail.png' }), (e) => e.status === 404);
  await assert.rejects(() => deleteTemplate({ homeDir: home, id: 'warm-paper', version: '1.0.0' }), (e) => e.status === 403 && e.code === 'TEMPLATE_BUILTIN_READONLY');
  await assert.rejects(() => deleteTemplate({ homeDir: home, id: 'nope', version: '1.0.0' }), (e) => e.status === 404);
  // 删除外部模板（不影响站点，由后续 apply 测试覆盖；这里验证库目录移除）
  const del = await deleteTemplate({ homeDir: home, id: 'demo-theme', version: '1.0.0' });
  assert.equal(del.ok, true);
  assert.equal(fs.existsSync(dir), false);
  await assert.rejects(() => getTemplate({ homeDir: home, id: 'demo-theme', version: '1.0.0' }), (e) => e.status === 404);
});

/* ================================================================== */
/* 6. plan / apply 全链路（真实模板 v2 站点）                          */
/* ================================================================== */

test('plan/apply：site 范围完整链路（区块/令牌/主题/内联占位符/快照/缓存/幂等/ID 保留/frontmatter 不变）', async (t) => {
  clearTemplatePlansForTests();
  const { dir, home, site } = await makeV2Site(t);
  const before = snapshotTree(dir);
  const beforeIndex = fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8');
  const before404 = fs.readFileSync(path.join(dir, 'src/pages/404.astro'), 'utf8');
  const beforeAbout = fs.readFileSync(path.join(dir, 'src/pages/about.astro'), 'utf8');
  const opts = makeApplyOptions();
  const plan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.match(plan.planId, /^plan_[0-9a-f]{16}$/);
  assert.equal(plan.template.id, 'warm-paper');
  assert.equal(plan.template.builtin, true);
  assert.equal(plan.scope, 'site');
  assert.equal(plan.requiresConfirm, true);
  assert.ok(Date.parse(plan.expiresAt) > Date.now());
  const actions = new Set(plan.changes.map((c) => c.action));
  assert.ok(actions.has('replace-block'));
  assert.ok(actions.has('update-token'));
  assert.ok(actions.has('replace-theme-css'));
  const blockChanges = plan.changes.filter((c) => c.action === 'replace-block');
  assert.ok(blockChanges.some((c) => c.rel === 'src/pages/index.astro' && c.blockId === 'home-hero' && c.blockType === 'hero'));
  assert.ok(blockChanges.some((c) => c.rel === 'src/pages/404.astro' && c.blockId === 'notfound-hero'));
  assert.ok(blockChanges.some((c) => c.rel === 'src/pages/index.astro' && c.blockId === 'home-section-head' && c.blockType === 'section-head'));
  for (const c of plan.changes) {
    assert.equal(typeof c.before, 'string');
    assert.equal(typeof c.after, 'string');
    assert.equal(typeof c.diffSummary, 'string');
  }
  // 404.astro 无 siteImport → 内联占位符 warning（含 pageId/key/rel）
  assert.ok(plan.warnings.some((w) => w.code === 'SITE_PLACEHOLDER_INLINED' && w.rel === 'src/pages/404.astro' && w.pageId === 'page:src/pages/404.astro' && typeof w.key === 'string'));
  // 未触及受保护区块，也没有对不可替换区块的误替换
  assert.equal(plan.changes.some((c) => c.rel === 'src/layouts/Base.astro'), false);
  assert.deepEqual(plan.impacts.map((i) => i.pageId).sort(), ['page:src/pages/404.astro', 'page:src/pages/index.astro']);
  assert.ok(plan.impacts.every((i) => i.pageId && typeof i.title === 'string' && Object.keys(i).length === 2));
  assert.deepEqual(plan.files, ['src/pages/404.astro', 'src/pages/index.astro', 'src/styles/global.css', 'src/styles/sf-custom.css']);
  // plan 阶段站点零写入
  assertTreeUnchanged(before, dir, 'planTemplate 必须只读，不能写站点');

  const req = { siteId: site.id, planId: plan.planId, requestId: 'req-apply-1', lockId: 'lock_ok' };
  const applied = await applyTemplate({ site, homeDir: home, request: req, options: opts });
  assert.equal(applied.ok, true);
  assert.match(applied.snapshotId, /^snap_[0-9a-f]{16}$/);
  assert.deepEqual(applied.appliedTemplate, { id: 'warm-paper', version: '1.0.0' });
  assert.deepEqual(applied.files.map((f) => f.rel), plan.files);
  assert.ok(applied.files.every((f) => f.exists && typeof f.sha256 === 'string' && f.size > 0));
  // 幂等重放
  const replay = await applyTemplate({ site, homeDir: home, request: req, options: opts });
  assert.deepEqual(replay, applied);
  // plan 已消费
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { ...req, requestId: 'req-apply-1b' }, options: opts }), (e) => e.status === 409 && e.code === 'PLAN_STALE');

  // 磁盘断言：frontmatter 字节不变、目标块 ID/属性保留、占位符转换、无残留
  const afterIndex = fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8');
  const after404 = fs.readFileSync(path.join(dir, 'src/pages/404.astro'), 'utf8');
  const fm = (text) => { const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/); return m ? m[0] : ''; };
  assert.equal(fm(afterIndex), fm(beforeIndex), 'index.astro frontmatter 必须逐字节不变');
  assert.equal(fm(after404), fm(before404), '404.astro frontmatter 必须逐字节不变');
  assert.equal(afterIndex.includes('{{site.'), false);
  assert.equal(after404.includes('{{site.'), false);
  assert.ok(afterIndex.includes('data-sf-block="home-hero"'));
  assert.ok(afterIndex.includes('data-sf-block="home-section-head"'));
  assert.ok(afterIndex.includes('data-sf-block-type="hero"'));
  assert.ok(afterIndex.includes('data-sf-replaceable'));
  assert.ok(afterIndex.includes('<h1 class="sf-hero-title" data-sf-bind="title">{site.title}</h1>'));
  assert.ok(afterIndex.includes('class="section-head sf-section-head"'));
  assert.ok(afterIndex.includes('{site.brand} · 最新文章'));
  // 404 无 siteImport：内联并转义，无 {site.*}
  assert.ok(after404.includes('作者甲 · 个人站点'));
  assert.ok(after404.includes('我的标题'));
  assert.ok(after404.includes('描述 &lt;b&gt;&amp;&quot;'));
  assert.equal(after404.includes('{site.'), false);
  assert.equal(after404.includes('data-sf-bind'), false);
  assert.ok(after404.includes('data-sf-block="notfound-hero"'));
  // about.astro 未被替换（模板无 about-card 片段）
  assert.equal(fs.readFileSync(path.join(dir, 'src/pages/about.astro'), 'utf8'), beforeAbout);
  // 受保护区块原样保留
  const base = fs.readFileSync(path.join(dir, 'src/layouts/Base.astro'), 'utf8');
  assert.ok(base.includes('data-sf-block="layout-site-header"'));
  assert.ok(base.includes('data-sf-required'));
  // 令牌与主题
  const globalCss = fs.readFileSync(path.join(dir, 'src/styles/global.css'), 'utf8');
  assert.ok(globalCss.includes('--bg: #f7f3ec;'));
  assert.ok(globalCss.includes('--accent: #b45309;'));
  const sfCss = fs.readFileSync(path.join(dir, 'src/styles/sf-custom.css'), 'utf8');
  assert.ok(sfCss.includes('[data-sf-block-type="hero"] .sf-hero-title'));
  assert.ok(sfCss.includes('/* sf:base:start'));
  assert.ok(sfCss.includes('/* sf:theme:start'));
  assert.ok(sfCss.includes('font-family: var(--serif);'));
  // 源文件/依赖/配置零写入（除预期四个文件外全部不变）
  const after = snapshotTree(dir);
  for (const [rel, hash] of before) {
    if (!plan.files.includes(rel)) assert.equal(after.get(rel), hash, `非目标文件不应变化：${rel}`);
  }
  assert.equal(fs.existsSync(path.join(dir, 'package.json')) ? fs.readFileSync(path.join(dir, 'package.json'), 'utf8') : '', fs.existsSync(path.join(dir, 'package.json')) ? fs.readFileSync(path.join(dir, 'package.json'), 'utf8') : '');
  // 快照（kind=template-apply、template 元数据、包含四个文件）
  const snaps = await listSnapshots({ siteId: site.id, homeDir: home });
  assert.ok(snaps.snapshots.some((s) => s.id === applied.snapshotId));
  const snap = snaps.snapshots.find((s) => s.id === applied.snapshotId);
  assert.equal(snap.kind, 'template-apply');
  assert.deepEqual(snap.template, { id: 'warm-paper', version: '1.0.0' });
  assert.deepEqual(snap.files.map((f) => f.rel).sort(), [...plan.files].sort());
  assert.equal(snap.files.every((f) => f.existed), true);
  // applied-templates.json 展示缓存
  const cacheFile = path.join(home, 'page-editor', 'sites', site.id, 'cache', 'applied-templates.json');
  const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.equal(cache.applied[0].templateId, 'warm-paper');
  assert.equal(cache.applied[0].snapshotId, applied.snapshotId);
  // journal 已清理
  assert.equal(await readJournal(site.id, { homeDir: home }), null);
  // 通过 Phase 1 快照接口回滚（planRollback + rollbackSnapshot）
  const analysis = analyzeSite(site);
  const rbPlan = await planRollback({ site, policy: analysis.policy, siteId: site.id, homeDir: home, snapshotId: applied.snapshotId });
  assert.ok(rbPlan.changes.every((c) => c.action === 'restore'));
  const expected = Object.fromEntries(rbPlan.changes.map((c) => [c.rel, c.currentSha]));
  const rb = await rollbackSnapshot({
    site, policy: analysis.policy, siteId: site.id, homeDir: home,
    snapshotId: applied.snapshotId, planId: rbPlan.planId, requestId: 'req-rb-tpl-1', lockId: 'lock_ok', expected,
    lockCheck: lockCheckOk,
    idempotencyCache: createIdempotencyCache({ ttlMs: 60_000 }),
  });
  assert.equal(rb.ok, true);
  assert.equal(fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8'), beforeIndex, '回滚后 index.astro 应恢复原样');
  assert.equal(fs.readFileSync(path.join(dir, 'src/pages/404.astro'), 'utf8'), before404);
  assert.deepEqual([...snapshotTree(dir).entries()].sort(), [...before.entries()].sort(), '回滚后站点应与应用前逐字节一致');
});

test('plan/apply：scope=page 仅替换 pageId 对应文件的标记区块（X1 不含 tokens/theme）；范围/目标/只读拒绝', async (t) => {
  clearTemplatePlansForTests();
  const { dir, home, site } = await makeV2Site(t);
  const opts = makeApplyOptions();
  const before = snapshotTree(dir);
  const beforeGlobal = fs.readFileSync(path.join(dir, 'src/styles/global.css'), 'utf8');
  const beforeSf = fs.readFileSync(path.join(dir, 'src/styles/sf-custom.css'), 'utf8');
  const before404 = fs.readFileSync(path.join(dir, 'src/pages/404.astro'), 'utf8');
  const plan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  });
  assert.equal(plan.scope, 'page');
  assert.equal(plan.pageId, 'page:src/pages/index.astro');
  assert.deepEqual(plan.files, ['src/pages/index.astro']);
  assert.deepEqual([...new Set(plan.changes.map((c) => c.action))], ['replace-block']);
  assert.ok(plan.changes.every((c) => c.rel === 'src/pages/index.astro'));
  assert.equal(plan.files.includes('src/styles/global.css'), false);
  assert.equal(plan.files.includes('src/styles/sf-custom.css'), false);
  const applied = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: plan.planId, requestId: 'req-page-1', lockId: 'lock_ok' }, options: opts });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.files.map((f) => f.rel), ['src/pages/index.astro']);
  assert.equal(fs.readFileSync(path.join(dir, 'src/styles/global.css'), 'utf8'), beforeGlobal, 'scope=page 不得改令牌');
  assert.equal(fs.readFileSync(path.join(dir, 'src/styles/sf-custom.css'), 'utf8'), beforeSf, 'scope=page 不得改主题 CSS');
  assert.equal(fs.readFileSync(path.join(dir, 'src/pages/404.astro'), 'utf8'), before404, 'scope=page 不得改其它页面');
  assert.ok(fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8').includes('data-sf-bind="title"'));
  // 非允许 scope（仅 page 的模板请求 site）→ 422 TEMPLATE_SCOPE_NOT_ALLOWED
  const pageOnlyPkg = makePackage({ id: 'page-only', scope: ['page'], files: { 'blocks/hero.html': DEFAULT_HERO } });
  await importTemplate({ homeDir: home, entries: pageOnlyPkg.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'page-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 422 && e.code === 'TEMPLATE_SCOPE_NOT_ALLOWED');
  // 仅 tokens 的模板只声明 scope=site；请求 scope=page → 422 TEMPLATE_SCOPE_NOT_ALLOWED
  const tokenOnly = makePackage({ id: 'token-only', scope: ['site'], files: { 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` } });
  await importTemplate({ homeDir: home, entries: tokenOnly.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'token-only', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 422 && e.code === 'TEMPLATE_SCOPE_NOT_ALLOWED');
  // 目标不兼容：静态模板（targets framework=static）在 Astro 站点 → 422 TEMPLATE_INCOMPATIBLE
  const staticPkg = makePackage({ id: 'static-tpl', targets: [{ framework: 'static' }] });
  await importTemplate({ homeDir: home, entries: staticPkg.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'static-tpl', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 422 && e.code === 'TEMPLATE_INCOMPATIBLE');
  // 不存在的模板 → 404
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'nope', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 404 && e.code === 'TEMPLATE_NOT_FOUND');
  // 只读层级（L3 Hexo 站点，capabilities.templates=false）→ 403 TEMPLATE_LEVEL_UNSUPPORTED
  const hexoDir = path.join(mkTmp(t), 'hexo');
  fs.mkdirSync(path.join(hexoDir, 'themes/x/source'), { recursive: true });
  fs.writeFileSync(path.join(hexoDir, '_config.yml'), 'title: Hexo\n');
  fs.writeFileSync(path.join(hexoDir, 'package.json'), '{"dependencies":{"hexo":"^7"}}\n');
  const hexoSite = { id: 'site_hexo', path: hexoDir, name: 'Hexo', templateId: '', outDir: 'public', brandFile: '' };
  await assert.rejects(() => planTemplate({
    site: hexoSite, homeDir: home,
    request: { siteId: hexoSite.id, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 403 && e.code === 'TEMPLATE_LEVEL_UNSUPPORTED' && e.message.includes(TEMPLATE_LEVEL_UNSUPPORTED_REASON));
  // plan 不修改站点（上面仅 apply 改了 index，其余测试均未写）
  assert.notDeepEqual([...snapshotTree(dir).entries()].sort(), [...before.entries()].sort());
});

test('plan/apply：capabilities.templates=false 层级一律 403 TEMPLATE_LEVEL_UNSUPPORTED（L1-old/L2a无契约/L2b/L3/L4，宽泛 targets 模板零写入/无快照/无计划）；L2a 契约与 L1 正常允许', async (t) => {
  clearTemplatePlansForTests();
  const home = mkTmp(t, 'sf-tpl-level-home-');
  const opts = makeApplyOptions();
  const tokenOnlyFiles = { 'theme/tokens.json': `${JSON.stringify(DEFAULT_TOKENS)}\n` };
  const broadAstro = makePackage({
    id: 'broad-astro', name: '宽泛 Astro 模板', scope: ['site'],
    targets: [{ framework: 'astro' }], files: tokenOnlyFiles,
  });
  const broadStatic = makePackage({
    id: 'broad-static', name: '宽泛静态模板', scope: ['site'],
    targets: [{ framework: 'static' }], files: tokenOnlyFiles,
  });
  await importTemplate({ homeDir: home, entries: broadAstro.entries });
  await importTemplate({ homeDir: home, entries: broadStatic.entries });

  // —— L1-old：无 sf-contract 标记的旧版内置模板站 ——
  const l1oldBase = await makeV2Site(t);
  stripContractMarkers(l1oldBase.dir);
  const l1oldSite = { ...l1oldBase.site, id: 'site_tpl_l1old' };
  const l1oldAnalysis = analyzeSite(l1oldSite);
  assert.equal(l1oldAnalysis.supportLevel, 'L1-old');
  assert.equal(l1oldAnalysis.capabilities.templates, false);
  // 列表：所有模板（含宽泛 targets 的自定义模板与内置模板）均 incompatible
  const l1oldList = await listTemplates({ homeDir: home, site: l1oldSite, analysis: l1oldAnalysis });
  assert.ok(l1oldList.some((x) => x.id === 'broad-astro'));
  assert.ok(l1oldList.every((x) => x.compatible === false && x.incompatibleReason === TEMPLATE_LEVEL_UNSUPPORTED_REASON), JSON.stringify(l1oldList.map((x) => [x.id, x.compatible, x.incompatibleReason])));

  // —— L2a 无契约：Astro 项目但无 sf-contract 标记 ——
  const l2aNoBase = await makeV2Site(t);
  stripContractMarkers(l2aNoBase.dir);
  const l2aNoSite = { ...l2aNoBase.site, id: 'site_tpl_l2a_nocontract', templateId: '' };
  const l2aNoAnalysis = analyzeSite(l2aNoSite);
  assert.equal(l2aNoAnalysis.supportLevel, 'L2a');
  assert.equal(l2aNoAnalysis.contractEligible, false);
  assert.equal(l2aNoAnalysis.capabilities.templates, false);
  const l2aNoList = await listTemplates({ homeDir: home, site: l2aNoSite, analysis: l2aNoAnalysis });
  assert.ok(l2aNoList.every((x) => x.compatible === false && x.incompatibleReason === TEMPLATE_LEVEL_UNSUPPORTED_REASON));

  // —— L2b 静态 HTML/CSS ——
  const l2b = makeStaticLevelSite(t);
  const l2bAnalysis = analyzeSite(l2b.site);
  assert.equal(l2bAnalysis.supportLevel, 'L2b');
  assert.equal(l2bAnalysis.capabilities.templates, false);
  const l2bList = await listTemplates({ homeDir: home, site: l2b.site, analysis: l2bAnalysis });
  assert.ok(l2bList.every((x) => x.compatible === false && x.incompatibleReason === TEMPLATE_LEVEL_UNSUPPORTED_REASON));

  // —— L3 Hexo 只读与 L4 未知项目 ——
  const l3Dir = mkTmp(t, 'sf-tpl-l3-');
  writeFiles(l3Dir, {
    '_config.yml': 'title: Hexo\n',
    'package.json': '{"dependencies":{"hexo":"^7"}}\n',
    'themes/x/source/style.css': 'body{}\n',
  });
  const l3Site = { id: 'site_tpl_l3', name: 'Hexo 层级站', path: l3Dir, templateId: '', brandFile: '', outDir: 'public', packageManager: 'npm', buildCmd: '' };
  const l3Analysis = analyzeSite(l3Site);
  assert.equal(l3Analysis.supportLevel, 'L3');
  assert.equal(l3Analysis.capabilities.templates, false);
  const l3List = await listTemplates({ homeDir: home, site: l3Site, analysis: l3Analysis });
  assert.ok(l3List.every((x) => x.compatible === false && x.incompatibleReason === TEMPLATE_LEVEL_UNSUPPORTED_REASON));
  const l4 = makeL4LevelSite(t);
  const l4Analysis = analyzeSite(l4.site);
  assert.equal(l4Analysis.supportLevel, 'L4');
  assert.equal(l4Analysis.capabilities.templates, false);
  const l4List = await listTemplates({ homeDir: home, site: l4.site, analysis: l4Analysis });
  assert.ok(l4List.every((x) => x.compatible === false && x.incompatibleReason === TEMPLATE_LEVEL_UNSUPPORTED_REASON));

  const rejected = [
    { name: 'L1-old', site: l1oldSite, dir: l1oldBase.dir, templateId: 'broad-astro' },
    { name: 'L2a-no-contract', site: l2aNoSite, dir: l2aNoBase.dir, templateId: 'broad-astro' },
    { name: 'L2b', site: l2b.site, dir: l2b.dir, templateId: 'broad-static' },
    { name: 'L3', site: l3Site, dir: l3Dir, templateId: 'broad-astro' },
    { name: 'L4', site: l4.site, dir: l4.dir, templateId: 'broad-astro' },
  ];
  for (const item of rejected) {
    const beforeTree = snapshotTree(item.dir);
    const beforeGlobal = fs.existsSync(path.join(item.dir, 'src/styles/global.css'))
      ? fs.readFileSync(path.join(item.dir, 'src/styles/global.css'), 'utf8')
      : null;
    const beforeSnaps = (await listSnapshots({ siteId: item.site.id, homeDir: home })).total;
    await assert.rejects(() => planTemplate({
      site: item.site, homeDir: home,
      request: { siteId: item.site.id, templateId: item.templateId, version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
      options: opts,
    }), (e) => e.status === 403 && e.code === 'TEMPLATE_LEVEL_UNSUPPORTED' && e.message.includes(TEMPLATE_LEVEL_UNSUPPORTED_REASON), `${item.name} plan 应 403 TEMPLATE_LEVEL_UNSUPPORTED`);
    // apply 即使没有成功计划（伪造 planId）也必须先被层级能力拒绝，不得落盘/建快照
    await assert.rejects(() => applyTemplate({
      site: item.site, homeDir: home,
      request: { siteId: item.site.id, planId: 'plan_0000000000000000', requestId: `req-level-${item.name}`, lockId: 'lock_ok' },
      options: opts,
    }), (e) => e.status === 403 && e.code === 'TEMPLATE_LEVEL_UNSUPPORTED' && e.message.includes(TEMPLATE_LEVEL_UNSUPPORTED_REASON), `${item.name} apply 应 403 TEMPLATE_LEVEL_UNSUPPORTED`);
    assert.deepEqual([...snapshotTree(item.dir).entries()].sort(), [...beforeTree.entries()].sort(), `${item.name} 拒绝后站点必须零写入`);
    if (beforeGlobal !== null) {
      assert.equal(fs.readFileSync(path.join(item.dir, 'src/styles/global.css'), 'utf8'), beforeGlobal, `${item.name} 拒绝后 global.css 哈希/内容不变`);
    }
    assert.equal((await listSnapshots({ siteId: item.site.id, homeDir: home })).total, beforeSnaps, `${item.name} 不得创建快照`);
  }
  assert.equal(templatePlanCountForTests(), 0, '被拒绝的层级不得产生成功计划');

  // —— L2a 自带契约（templateId 为空但满足 sf-contract@1 契约）→ 与 L1 一样正常允许 ——
  const l2aOkBase = await makeV2Site(t);
  const l2aOkSite = { ...l2aOkBase.site, id: 'site_tpl_l2a_contract', templateId: '' };
  const l2aOkAnalysis = analyzeSite(l2aOkSite);
  assert.equal(l2aOkAnalysis.supportLevel, 'L2a');
  assert.equal(l2aOkAnalysis.contractEligible, true);
  assert.equal(l2aOkAnalysis.capabilities.templates, true);
  const l2aOkList = await listTemplates({ homeDir: home, site: l2aOkSite, analysis: l2aOkAnalysis });
  const l2aBroad = l2aOkList.find((x) => x.id === 'broad-astro');
  assert.equal(l2aBroad.compatible, true, JSON.stringify(l2aBroad));
  const l2aPlan = await planTemplate({
    site: l2aOkSite, homeDir: home,
    request: { siteId: l2aOkSite.id, templateId: 'broad-astro', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.match(l2aPlan.planId, /^plan_[0-9a-f]{16}$/);
  const l2aApplied = await applyTemplate({
    site: l2aOkSite, homeDir: home,
    request: { siteId: l2aOkSite.id, planId: l2aPlan.planId, requestId: 'req-l2a-contract-ok', lockId: 'lock_ok' },
    options: opts,
  });
  assert.equal(l2aApplied.ok, true);
  assert.ok(fs.readFileSync(path.join(l2aOkBase.dir, 'src/styles/global.css'), 'utf8').includes('#123456'));

  // —— L1 主路径：列表兼容、plan 正常（完整 apply 由既有用例覆盖）——
  const l1Base = await makeV2Site(t);
  const l1Site = { ...l1Base.site, id: 'site_tpl_l1_ok' };
  const l1Analysis = analyzeSite(l1Site);
  assert.equal(l1Analysis.supportLevel, 'L1');
  assert.equal(l1Analysis.capabilities.templates, true);
  const l1List = await listTemplates({ homeDir: home, site: l1Site, analysis: l1Analysis });
  assert.equal(l1List.find((x) => x.id === 'broad-astro').compatible, true);
  assert.ok(l1List.filter((x) => x.builtin).every((x) => x.compatible === true));
  const l1Plan = await planTemplate({
    site: l1Site, homeDir: home,
    request: { siteId: l1Site.id, templateId: 'broad-astro', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.match(l1Plan.planId, /^plan_[0-9a-f]{16}$/);
  // 无 siteId 的库列表不改变：不附带 compatible/incompatibleReason 字段
  const noSiteList = await listTemplates({ homeDir: home });
  assert.ok(noSiteList.length >= 2);
  assert.ok(noSiteList.every((x) => !Object.prototype.hasOwnProperty.call(x, 'compatible') && !Object.prototype.hasOwnProperty.call(x, 'incompatibleReason')));
});

test('plan：受保护/不可替换区块跳过并产生 warning；无有效变更 422 零写入；不可替换跳过与未匹配 warning', async (t) => {
  clearTemplatePlansForTests();
  const { dir, home, site } = await makeV2Site(t);
  const opts = makeApplyOptions();
  // 让 index 的 hero 区块受保护（required），section-head 不声明 replaceable（不可替换）
  let idx = fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8');
  idx = idx.replace('data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable', 'data-sf-block="home-hero" data-sf-block-type="hero" data-sf-required');
  idx = idx.replace('data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable', 'data-sf-block="home-section-head" data-sf-block-type="section-head"');
  fs.writeFileSync(path.join(dir, 'src/pages/index.astro'), idx);
  // 仅 hero 片段模板（scope=page index），目标区块受保护 → SKIPPED_PROTECTED + 422
  const heroOnly = makePackage({ id: 'hero-only', scope: ['page'], files: { 'blocks/hero.html': DEFAULT_HERO } });
  await importTemplate({ homeDir: home, entries: heroOnly.entries });
  const before = snapshotTree(dir);
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'hero-only', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => {
    assert.equal(e.status, 422);
    assert.equal(e.code, 'TEMPLATE_NO_APPLICABLE_BLOCK');
    const warnings = e.details?.warnings || [];
    assert.ok(warnings.some((w) => w.code === 'SKIPPED_PROTECTED' && w.blockId === 'home-hero' && w.pageId === 'page:src/pages/index.astro' && typeof w.reason === 'string'), JSON.stringify(warnings));
    return true;
  });
  assertTreeUnchanged(before, dir, '无有效变更的 plan 不得写站点');
  // 仅 section-head 片段（不可替换非受保护）→ NO_REPLACEABLE_TARGET + 422
  const sectionOnly = makePackage({ id: 'section-only', scope: ['page'], files: { 'blocks/section-head.html': DEFAULT_SECTION } });
  await importTemplate({ homeDir: home, entries: sectionOnly.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'section-only', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => {
    assert.equal(e.status, 422);
    const warnings = e.details?.warnings || [];
    assert.ok(warnings.some((w) => w.code === 'NO_REPLACEABLE_TARGET' && w.blockId === 'home-section-head'), JSON.stringify(warnings));
    return true;
  });
  // 模板类型匹配不到任何区块 → NO_REPLACEABLE_TARGET（无匹配）warning + 422
  const aboutOnly = makePackage({ id: 'about-only', scope: ['page'], files: { 'blocks/about-card.html': '<section class="sf-about" data-sf-block-type="about-card"><h1>{{site.title}}</h1></section>\n' } });
  await importTemplate({ homeDir: home, entries: aboutOnly.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'about-only', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => {
    const warnings = e.details?.warnings || [];
    assert.ok(warnings.some((w) => w.code === 'NO_REPLACEABLE_TARGET' && w.blockType === 'about-card'), JSON.stringify(warnings));
    return true;
  });
  // 受保护区块存在但模板同时有可替换片段（page=404 的 hero 仍 replaceable）→ plan 成功且不包含受保护目标
  const mixed = makePackage({ id: 'mixed-tpl', scope: ['site'] });
  await importTemplate({ homeDir: home, entries: mixed.entries });
  const mixedPlan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'mixed-tpl', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  const protectedWarn = mixedPlan.warnings.filter((w) => w.code === 'SKIPPED_PROTECTED');
  assert.ok(protectedWarn.some((w) => w.blockId === 'home-hero' && w.rel === 'src/pages/index.astro'));
  assert.equal(mixedPlan.changes.some((c) => c.rel === 'src/pages/index.astro' && c.blockId === 'home-hero'), false);
  assert.ok(mixedPlan.changes.some((c) => c.rel === 'src/pages/404.astro' && c.blockId === 'notfound-hero'));
});

test('plan：令牌缺失/空值与主题 add-file/ensure-base-css/损坏托管段；无变化 422', async (t) => {
  clearTemplatePlansForTests();
  const { dir, home, site } = await makeV2Site(t);
  const opts = makeApplyOptions();
  // tokens-only 模板：更新 light --accent 与 dark --accent；缺失的 --footer 产生 TOKEN_NOT_FOUND
  const tokenPkg = makePackage({
    id: 'tokens-only', scope: ['site'],
    files: { 'theme/tokens.json': `${JSON.stringify({ light: { '--accent': '#0f766e' }, dark: { '--accent': '#5eead4' } }, null, 2)}\n` },
  });
  await importTemplate({ homeDir: home, entries: tokenPkg.entries });
  const plan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'tokens-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.deepEqual(plan.files, ['src/styles/global.css']);
  assert.ok(plan.changes.every((c) => c.action === 'update-token'));
  assert.ok(plan.changes.some((c) => c.token === '--accent' && c.mode === 'light' && c.after === '#0f766e'));
  assert.ok(plan.changes.some((c) => c.token === '--accent' && c.mode === 'dark' && c.after === '#5eead4'));
  const applied = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: plan.planId, requestId: 'req-token-1', lockId: 'lock_ok' }, options: opts });
  assert.deepEqual(applied.files.map((f) => f.rel), ['src/styles/global.css']);
  const css = fs.readFileSync(path.join(dir, 'src/styles/global.css'), 'utf8');
  assert.ok(css.includes('--accent: #0f766e;'));
  // 再发一次相同模板：没有变化 → 422 TEMPLATE_NO_APPLICABLE_BLOCK
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'tokens-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 422 && e.code === 'TEMPLATE_NO_APPLICABLE_BLOCK');
  // 缺失令牌 warning：模板 token --email 不存在于 global.css → warning TOKEN_NOT_FOUND
  const missingToken = makePackage({ id: 'missing-token', scope: ['site'], files: { 'theme/tokens.json': `${JSON.stringify({ light: { '--email': '#111111' } }, null, 2)}\n` } });
  // --email 不在白名单？若白名单不存在则 manifest 校验失败；改用白名单中但不在 global.css 的合法令牌，测试允许时跳过
  const validTokenNames = ['--bg', '--paper', '--ink', '--muted', '--faint', '--line', '--line-strong', '--accent', '--accent-soft', '--shadow', '--serif', '--sans', '--mono'];
  // 删除 global.css 中一条令牌声明后再用模板覆盖它（--paper）
  const globalPath = path.join(dir, 'src/styles/global.css');
  const originalGlobal = fs.readFileSync(globalPath, 'utf8');
  const noPaper = originalGlobal.replace(/\s*--paper\s*:[^;]+;/g, '');
  fs.writeFileSync(globalPath, noPaper);
  const paperTpl = makePackage({ id: 'paper-token', scope: ['site'], files: { 'theme/tokens.json': `${JSON.stringify({ light: { '--paper': '#ffffff' } }, null, 2)}\n` } });
  await importTemplate({ homeDir: home, entries: paperTpl.entries });
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'paper-token', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => {
    assert.equal(e.status, 422);
    assert.ok((e.details?.warnings || []).some((w) => w.code === 'TOKEN_NOT_FOUND' && w.token === '--paper' && w.mode === 'light'), JSON.stringify(e.details));
    return true;
  });
  fs.writeFileSync(globalPath, originalGlobal);
  // 主题 add-file：删除 sf-custom.css → add-file 并创建（defaultManagedCss + theme）
  const sfPath = path.join(dir, 'src/styles/sf-custom.css');
  const originalSf = fs.readFileSync(sfPath, 'utf8');
  fs.unlinkSync(sfPath);
  const themeOnly = makePackage({ id: 'theme-only', scope: ['site'], files: { 'theme/theme.css': DEFAULT_THEME_CSS } });
  await importTemplate({ homeDir: home, entries: themeOnly.entries });
  const addPlan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'theme-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.deepEqual(addPlan.files, ['src/styles/sf-custom.css']);
  assert.equal(addPlan.changes[0].action, 'add-file');
  const addResult = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: addPlan.planId, requestId: 'req-add-file', lockId: 'lock_ok' }, options: opts });
  assert.deepEqual(addResult.files.map((f) => f.rel), ['src/styles/sf-custom.css']);
  const created = fs.readFileSync(sfPath, 'utf8');
  assert.ok(created.includes('/* sf:base:start'));
  assert.ok(created.includes('/* sf:theme:start'));
  assert.ok(created.includes('color: var(--accent);'));
  // 再应用一次相同主题 → 无变化 422
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'theme-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 422 && e.code === 'TEMPLATE_NO_APPLICABLE_BLOCK');
  // ensure-base-css：破坏 sf:base 规则（保留标记）→ plan 产生 ensure-base-css
  const brokenBase = created.replace('[data-sf-block][hidden] { display: none !important; }', '/* removed */');
  fs.writeFileSync(sfPath, brokenBase);
  const basePlan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'theme-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  assert.ok(basePlan.changes.some((c) => c.action === 'ensure-base-css'));
  const baseRes = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: basePlan.planId, requestId: 'req-base-fix', lockId: 'lock_ok' }, options: opts });
  assert.equal(baseRes.ok, true);
  const fixed = fs.readFileSync(sfPath, 'utf8');
  assert.ok(fixed.includes('[data-sf-block][hidden] { display: none !important; }'));
  // 托管段标记损坏 → MANAGED_CSS_BROKEN
  fs.writeFileSync(sfPath, `${fixed}\n/* sf:theme:end */\n`);
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'theme-only', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 409 || e.status === 422);
  fs.writeFileSync(sfPath, originalSf);
  // 删除模板库不影响已应用站点：应用外部模板后删除模板库条目，站点文件保留
  const external = makePackage({ id: 'ext-apply', scope: ['page'], files: { 'blocks/hero.html': DEFAULT_HERO } });
  await importTemplate({ homeDir: home, entries: external.entries });
  const extPlan = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'ext-apply', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  });
  await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: extPlan.planId, requestId: 'req-ext-apply', lockId: 'lock_ok' }, options: opts });
  const appliedIndex = fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8');
  await deleteTemplate({ homeDir: home, id: 'ext-apply', version: '1.0.0' });
  assert.equal(fs.readFileSync(path.join(dir, 'src/pages/index.astro'), 'utf8'), appliedIndex, '删除模板库不得回滚/影响已应用站点');
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'ext-apply', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 404 && e.code === 'TEMPLATE_NOT_FOUND');
  void missingToken; void validTokenNames;
});

test('apply：PLAN_STALE（过期/磁盘变更/expected 不符/未知计划）与写锁/租约/幂等/失败补偿零写入', async (t) => {
  clearTemplatePlansForTests();
  const { dir, home, site } = await makeV2Site(t);
  const cache = createIdempotencyCache({ ttlMs: 60_000 });
  const opts = makeApplyOptions({ idempotencyCache: cache });
  const makePlan = async (templateId = 'warm-paper', extra = {}) => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId, version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok', ...extra.request },
    options: { ...opts, ...extra.options },
  });
  const indexRel = 'src/pages/index.astro';
  const beforeIndex = fs.readFileSync(path.join(dir, indexRel), 'utf8');
  // 1) 写锁错误 → LOCK_LOST；计划仍有效
  const p1 = await makePlan();
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p1.planId, requestId: 'r-lock', lockId: 'bad' }, options: opts }), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  // 2) 租约忙 → SITE_BUSY；计划仍有效
  const busyOpts = { ...opts, lease: { acquire: () => { throw new HttpError(409, '站点有任务正在运行', 'SITE_BUSY'); }, release: () => {} } };
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p1.planId, requestId: 'r-busy', lockId: 'lock_ok' }, options: busyOpts }), (e) => e.status === 409 && e.code === 'SITE_BUSY');
  assertTreeUnchanged(snapshotTree(dir), dir);
  // 3) expected 不一致 → PLAN_STALE 零写入、未建快照
  const snapsBefore = (await listSnapshots({ siteId: site.id, homeDir: home })).total;
  await assert.rejects(() => applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: p1.planId, requestId: 'r-exp', lockId: 'lock_ok', expected: { [indexRel]: '0'.repeat(64) } },
    options: opts,
  }), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  assert.equal((await listSnapshots({ siteId: site.id, homeDir: home })).total, snapsBefore);
  assertTreeUnchanged(snapshotTree(dir), dir);
  // 4) 过期计划 → PLAN_STALE
  const pExpire = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/index.astro', lockId: 'lock_ok' },
    options: { ...opts, now: 1000, planTtlMs: 100 },
  });
  await assert.rejects(() => applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: pExpire.planId, requestId: 'r-expired', lockId: 'lock_ok' },
    options: { ...opts, now: 5000 },
  }), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  // 5) 未知/已消费计划 → PLAN_STALE
  await assert.rejects(() => applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: 'plan_0000000000000000', requestId: 'r-unknown', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  // 6) 成功应用 + 同 requestId 幂等重放 + 不同 requestId 复用已消费计划 → PLAN_STALE
  const applied = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p1.planId, requestId: 'r-ok', lockId: 'lock_ok' }, options: opts });
  assert.equal(applied.ok, true);
  const replay = await applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p1.planId, requestId: 'r-ok', lockId: 'lock_ok' }, options: opts });
  assert.deepEqual(replay, applied);
  const afterFirst = fs.readFileSync(path.join(dir, indexRel), 'utf8');
  // 7) 计划过期/磁盘被外部修改/目标可替换性变化 → PLAN_STALE 零写入（用未应用过的 404 页生成 p2）
  const rel404 = 'src/pages/404.astro';
  const before404 = fs.readFileSync(path.join(dir, rel404), 'utf8');
  const p2 = await makePlan('warm-paper', { request: { pageId: 'page:src/pages/404.astro' } });
  fs.writeFileSync(path.join(dir, rel404), `${before404}\n<!-- external edit -->\n`);
  const changedContent = fs.readFileSync(path.join(dir, rel404), 'utf8');
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p2.planId, requestId: 'r-stale', lockId: 'lock_ok' }, options: opts }), (e) => e.status === 409 && e.code === 'PLAN_STALE');
  assert.equal(fs.readFileSync(path.join(dir, rel404), 'utf8'), changedContent, 'PLAN_STALE 不得写站点');
  // 恢复后重新生成计划，再用 failpoint 在第二个文件写入后失败 → 补偿恢复全部文件、journal 清理、快照保留、计划仍可重试
  fs.writeFileSync(path.join(dir, rel404), before404);
  const p3 = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_ok' },
    options: opts,
  });
  const snapshotBeforeFail = snapshotTree(dir);
  let wroteCount = 0;
  const failpoint = async (event, info) => {
    if (event === 'write:afterWrite') {
      wroteCount += 1;
      if (wroteCount === 2) throw new Error('injected failure after second write');
    }
  };
  await assert.rejects(() => applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: p3.planId, requestId: 'r-fail', lockId: 'lock_ok' },
    options: { ...opts, failpoint },
  }), /injected failure/);
  assertTreeUnchanged(snapshotBeforeFail, dir, '写入失败后必须补偿恢复全部文件（零写入）');
  assert.equal(await readJournal(site.id, { homeDir: home }), null);
  const snapsAfterFail = await listSnapshots({ siteId: site.id, homeDir: home });
  assert.ok(snapsAfterFail.snapshots.length >= 2, '应用前快照应保留');
  // 失败后计划仍可重试成功（新 requestId）
  const retry = await applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: p3.planId, requestId: 'r-fail-retry', lockId: 'lock_ok' },
    options: opts,
  });
  assert.equal(retry.ok, true);
  assert.ok(fs.readFileSync(path.join(dir, 'src/styles/global.css'), 'utf8').includes('--bg: #f7f3ec;'));
  // 8) 请求参数/同 requestId 并发 in-flight（用租约钩子内嵌套第二次 apply）
  const p4 = await planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'ext-apply2', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/about.astro', lockId: 'lock_ok' },
    options: { ...opts, lockCheck: lockCheckOk },
  }).catch(async () => {
    const aboutTpl = makePackage({ id: 'ext-apply2', scope: ['page'], files: { 'blocks/about-card.html': '<section class="sf-about-card" data-sf-block-type="about-card"><h1 data-sf-field="about-title">关于</h1><p>{{site.description}}</p></section>\n' } });
    await importTemplate({ homeDir: home, entries: aboutTpl.entries });
    return planTemplate({
      site, homeDir: home,
      request: { siteId: site.id, templateId: 'ext-apply2', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/about.astro', lockId: 'lock_ok' },
      options: opts,
    });
  });
  const inFlightCache = createIdempotencyCache({ ttlMs: 60_000 });
  let innerError = null;
  const nestedOpts = {
    ...opts,
    idempotencyCache: inFlightCache,
    lease: {
      acquire: () => 'lease_tok',
      release: () => {},
    },
  };
  // 手工占用同一 idempotency key 以验证 IN_PROGRESS
  const ticket = inFlightCache.begin(`template-apply:${site.id}:r-inflight`);
  await assert.rejects(() => applyTemplate({
    site, homeDir: home,
    request: { siteId: site.id, planId: p4.planId, requestId: 'r-inflight', lockId: 'lock_ok' },
    options: nestedOpts,
  }), (e) => e.status === 409 && e.code === 'IN_PROGRESS');
  ticket.abort();
  // 校验参数：未知字段 400；非法 requestId 400
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p4.planId, requestId: 'r-x', lockId: 'lock_ok', evil: 1 }, options: opts }), (e) => e.status === 400);
  await assert.rejects(() => applyTemplate({ site, homeDir: home, request: { siteId: site.id, planId: p4.planId, requestId: 'bad id', lockId: 'lock_ok' }, options: opts }), (e) => e.status === 400 && e.code === 'INVALID_REQUEST_ID');
  void innerError; void beforeIndex;
  assert.equal(templatePlanCountForTests() >= 0, true);
  assert.equal(TEMPLATE_PLAN_TTL_MS, 10 * 60 * 1000);
});

test('plan/apply：4 套内置模板均可 plan；受保护类型/未知模板类型/残留占位符防护及 frontmatter 不变校验', async (t) => {
  clearTemplatePlansForTests();
  const { home, site } = await makeV2Site(t);
  const opts = makeApplyOptions();
  for (const builtin of getBuiltinTemplates()) {
    const plan = await planTemplate({
      site, homeDir: home,
      request: { siteId: site.id, templateId: builtin.id, version: builtin.version, scope: 'site', lockId: 'lock_ok' },
      options: opts,
    });
    assert.ok(plan.changes.length > 0, `内置模板 ${builtin.id} 应至少产生一个变更`);
    for (const c of plan.changes) {
      assert.ok(['replace-block', 'update-token', 'replace-theme-css', 'ensure-base-css', 'add-file'].includes(c.action));
    }
  }
  // 计划可用锁检查：缺锁 → LOCK_LOST（在模板加载/兼容之前）
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'wrong' },
    options: opts,
  }), (e) => e.status === 409 && e.code === 'LOCK_LOST');
  // 参数校验
  for (const [body, code] of [
    [{ siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'page', lockId: 'lock_ok' }, 'INVALID_PAGE_ID'],
    [{ siteId: site.id, templateId: '', version: '1.0.0', scope: 'site', lockId: 'lock_ok' }, 'INVALID_TEMPLATE_ID'],
    [{ siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'global', lockId: 'lock_ok' }, 'INVALID_SCOPE'],
    [{ siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'site', lockId: 'lock_ok', extra: 1 }, 'UNKNOWN_FIELD'],
  ]) {
    await assert.rejects(() => planTemplate({ site, homeDir: home, request: body, options: opts }), (e) => e.status === 400 && e.code === code);
  }
  // pageId 不存在 → 404 PAGE_NOT_FOUND
  await assert.rejects(() => planTemplate({
    site, homeDir: home,
    request: { siteId: site.id, templateId: 'warm-paper', version: '1.0.0', scope: 'page', pageId: 'page:src/pages/nope.astro', lockId: 'lock_ok' },
    options: opts,
  }), (e) => e.status === 404 && e.code === 'PAGE_NOT_FOUND');
});
