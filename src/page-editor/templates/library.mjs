/**
 * 本地模板库（数据目录，可删除；内置模板只读）：
 *   <home>/page-editor/library/
 *     ├─ index.json                         # 可重建的库索引（仅展示）
 *     └─ templates/<id>/<version>/
 *          ├─ manifest.json + 包内原始文件
 *          └─ record.json                  # 导入时间/包哈希/来源/警告
 * 导入校验全部在内存完成，成功后才写临时目录并原子 rename 入库；失败不落库、不留临时残留。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, sha256, isoNow } from '../../util.mjs';
import { HOME_DIR } from '../../paths.mjs';
import { validateTemplatePackage, templateMatchesSite, TEMPLATE_LEVEL_UNSUPPORTED_REASON } from './manifest.mjs';
import { getBuiltinTemplates, getBuiltinTemplate } from './builtin.mjs';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION_SAFE_RE = /^[0-9A-Za-z.+-]{1,64}$/;
const THUMBNAIL_REL_RE = /^assets\/thumbnail\.(png|jpe?g|webp|avif)$/i;

export function libraryPaths({ homeDir } = {}) {
  const root = path.join(homeDir || HOME_DIR, 'page-editor', 'library');
  return {
    libraryDir: root,
    templatesDir: path.join(root, 'templates'),
    indexPath: path.join(root, 'index.json'),
  };
}

function assertTemplateKey(id, version) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, '模板 ID 不合法', 'TEMPLATE_ID_INVALID');
  if (typeof version !== 'string' || !VERSION_SAFE_RE.test(version) || version.includes('..')) {
    throw new HttpError(400, '模板版本不合法', 'TEMPLATE_VERSION_INVALID');
  }
}

function templateDir(homeDir, id, version) {
  assertTemplateKey(id, version);
  const { templatesDir } = libraryPaths({ homeDir });
  return path.join(templatesDir, id, version);
}

function packageHashOf(entries) {
  const lines = entries
    .map((e) => `${e.path}:${sha256(e.data)}\n`)
    .sort()
    .join('');
  return sha256(Buffer.from(lines, 'utf8'));
}

async function readDirEntries(dir) {
  const entries = [];
  const walk = async (absDir, relDir) => {
    const list = await fsp.readdir(absDir, { withFileTypes: true });
    for (const item of list) {
      const rel = relDir ? `${relDir}/${item.name}` : item.name;
      if (rel === 'record.json') continue;
      const abs = path.join(absDir, item.name);
      if (item.isSymbolicLink()) throw new HttpError(409, `模板库条目包含符号链接：${rel}`, 'TEMPLATE_CORRUPT');
      if (item.isDirectory()) {
        await walk(abs, rel);
      } else if (item.isFile()) {
        entries.push({ path: rel, data: await fsp.readFile(abs) });
      }
    }
  };
  await walk(dir, '');
  return entries;
}

async function loadStoredTemplate({ homeDir, id, version, recordOnly = false } = {}) {
  const dir = templateDir(homeDir, id, version);
  let stat;
  try { stat = await fsp.stat(dir); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) return null;
  let record = null;
  try {
    record = JSON.parse(await fsp.readFile(path.join(dir, 'record.json'), 'utf8'));
  } catch { record = null; }
  if (recordOnly) return { record, dir };
  const entries = await readDirEntries(dir);
  const result = validateTemplatePackage(entries);
  if (!result.ok) {
    throw new HttpError(409, '模板库条目校验失败（文件可能被破坏）', 'TEMPLATE_CORRUPT', { errors: result.errors });
  }
  const template = { ...result.template, builtin: false, warnings: record?.warnings || result.warnings || [] };
  return { template, record: record || {}, dir };
}

function compatibilityOf(template, site, analysis) {
  if (!analysis) return {};
  // 层级能力优先：capabilities.templates=false 的站点（L1-old / L2a 无契约 / L2b / L3 / L4）
  // 即使模板 targets 很宽泛也不得标记为兼容，避免列表与后端实际允许范围不一致。
  if (analysis.capabilities && analysis.capabilities.templates !== true) {
    return { compatible: false, incompatibleReason: TEMPLATE_LEVEL_UNSUPPORTED_REASON };
  }
  const match = templateMatchesSite(template, site, analysis);
  return { compatible: match.ok, incompatibleReason: match.ok ? '' : match.reason };
}

/** 模板列表公开摘要（用于 GET /templates 与库索引） */
export function templateSummary(template, { builtin = false, record = {}, site = null, analysis = null } = {}) {
  return {
    id: template.id,
    version: template.version,
    name: template.name,
    license: template.license,
    author: template.author || '',
    source: template.source || '',
    description: template.description || '',
    scope: [...template.scope],
    targets: template.targets.map((t) => ({ ...t })),
    builtin: Boolean(builtin),
    thumbnail: template.thumbnail || null,
    thumbnailUrl: template.thumbnail
      ? `/api/page-editor/templates/${encodeURIComponent(template.id)}/${encodeURIComponent(template.version)}/asset?path=${encodeURIComponent(template.thumbnail)}`
      : null,
    blocks: template.blocks.map((b) => b.blockType),
    hasTokens: Boolean(template.tokens),
    hasThemeCss: Boolean(template.themeCss),
    files: template.files.length,
    warnings: template.warnings || [],
    ...(record?.importedAt ? { importedAt: record.importedAt } : {}),
    ...(record?.packageHash ? { packageHash: record.packageHash } : {}),
    ...compatibilityOf(template, site, analysis),
  };
}

/** 模板详情（含通过校验的片段/令牌/CSS，供详情与沙箱预览） */
export function templateDetail(template, { builtin = false, record = {}, site = null, analysis = null } = {}) {
  return {
    ...templateSummary(template, { builtin, record, site, analysis }),
    notes: template.notes || '',
    targets: template.targets.map((t) => ({ ...t })),
    thumbnailUrl: template.thumbnail
      ? `/api/page-editor/templates/${encodeURIComponent(template.id)}/${encodeURIComponent(template.version)}/asset?path=${encodeURIComponent(template.thumbnail)}`
      : null,
    blocks: template.blocks.map((b) => ({ blockType: b.blockType, path: b.path, html: b.html })),
    tokens: template.tokens,
    themeCss: template.themeCss,
    files: template.files.map((f) => ({ ...f })),
  };
}

async function writeIndexBestEffort(homeDir) {
  try {
    const { libraryDir, indexPath } = libraryPaths({ homeDir });
    await fsp.mkdir(libraryDir, { recursive: true });
    const templates = await listTemplates({ homeDir });
    const body = `${JSON.stringify({ version: 1, updatedAt: isoNow(), templates }, null, 2)}\n`;
    const tmp = path.join(libraryDir, `.sf-tmp-index-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    await fsp.writeFile(tmp, body, 'utf8');
    await fsp.rename(tmp, indexPath);
  } catch { /* 索引可重建，失败不影响模板库 */ }
}

/** 列出内置 + 外部模板（含站点兼容性标记） */
export async function listTemplates({ homeDir, site = null, analysis = null } = {}) {
  const out = [];
  for (const builtin of getBuiltinTemplates()) {
    out.push(templateSummary(builtin, { builtin: true, site, analysis }));
  }
  const { templatesDir } = libraryPaths({ homeDir });
  let idDirs = [];
  try { idDirs = await fsp.readdir(templatesDir, { withFileTypes: true }); } catch { idDirs = []; }
  const external = [];
  for (const idDir of idDirs) {
    if (!idDir.isDirectory() || !ID_RE.test(idDir.name)) continue;
    let versionDirs = [];
    try { versionDirs = await fsp.readdir(path.join(templatesDir, idDir.name), { withFileTypes: true }); } catch { continue; }
    for (const verDir of versionDirs) {
      if (!verDir.isDirectory() || !VERSION_SAFE_RE.test(verDir.name)) continue;
      try {
        const loaded = await loadStoredTemplate({ homeDir, id: idDir.name, version: verDir.name });
        if (!loaded) continue;
        external.push(templateSummary(loaded.template, { builtin: false, record: loaded.record, site, analysis }));
      } catch { /* 跳过损坏条目（不影响其它模板列取） */ }
    }
  }
  external.sort((a, b) => (a.id === b.id ? (a.version < b.version ? -1 : 1) : (a.id < b.id ? -1 : 1)));
  return [...out, ...external];
}

/** 按 id/version 读取模板（内置只读或外部库）；不存在抛 404 */
export async function getTemplate({ homeDir, id, version, site = null, analysis = null } = {}) {
  assertTemplateKey(id, version);
  const builtin = getBuiltinTemplate(id, version);
  if (builtin) {
    return { template: builtin, builtin: true, record: {}, dir: null };
  }
  const loaded = await loadStoredTemplate({ homeDir, id, version });
  if (!loaded) throw new HttpError(404, `模板不存在：${id}@${version}`, 'TEMPLATE_NOT_FOUND');
  return { template: loaded.template, builtin: false, record: loaded.record || {}, dir: loaded.dir };
}

export async function getTemplateDetail({ homeDir, id, version, site = null, analysis = null } = {}) {
  const { template, builtin, record } = await getTemplate({ homeDir, id, version, site, analysis });
  return templateDetail(template, { builtin, record, site, analysis });
}

/** 模板库内缩略图资产（仅允许 assets/thumbnail.*，返回已校验 hash 的字节） */
export async function getTemplateAsset({ homeDir, id, version, path: relPath } = {}) {
  if (typeof relPath !== 'string' || !relPath) {
    throw new HttpError(400, '缺少资产 path 参数', 'INVALID_PATH');
  }
  if (!THUMBNAIL_REL_RE.test(relPath) || relPath.includes('..') || relPath.includes('\\')) {
    throw new HttpError(403, '仅允许访问模板库内的缩略图资产（assets/thumbnail.*）', 'TEMPLATE_ASSET_FORBIDDEN');
  }
  const { template, builtin } = await getTemplate({ homeDir, id, version });
  if (!template.thumbnail || template.thumbnail !== relPath) {
    throw new HttpError(404, '模板不存在该缩略图资产', 'TEMPLATE_ASSET_NOT_FOUND');
  }
  const file = template.files.find((f) => f.role === 'thumbnail' && f.path === relPath);
  if (!file) throw new HttpError(404, '模板不存在该缩略图资产', 'TEMPLATE_ASSET_NOT_FOUND');
  if (builtin) throw new HttpError(404, '内置模板未提供缩略图资产', 'TEMPLATE_ASSET_NOT_FOUND');
  const dir = templateDir(homeDir, id, version);
  const abs = path.join(dir, ...relPath.split('/'));
  let buffer;
  try { buffer = await fsp.readFile(abs); } catch {
    throw new HttpError(404, '模板不存在该缩略图资产', 'TEMPLATE_ASSET_NOT_FOUND');
  }
  if (buffer.length > 512 * 1024) throw new HttpError(409, '缩略图资产损坏', 'TEMPLATE_CORRUPT');
  if (sha256(buffer) !== file.sha256) throw new HttpError(409, '缩略图资产损坏（哈希不匹配）', 'TEMPLATE_CORRUPT');
  if (!template.thumb || template.thumb.contentType == null) throw new HttpError(409, '缩略图资产损坏', 'TEMPLATE_CORRUPT');
  return {
    buffer,
    contentType: template.thumb.contentType,
    size: buffer.length,
    sha256: file.sha256,
    path: relPath,
  };
}

/**
 * 导入模板（已规范化的 entries=[{path, data}]）。
 * options: {homeDir, dryRun, sourceFileName}
 * 校验失败 422 TEMPLATE_INVALID（errors 逐条中文含路径）；重复 409 TEMPLATE_EXISTS；失败不落盘。
 */
export async function importTemplate({ homeDir, entries, dryRun = false, sourceFileName = '' } = {}) {
  const validation = validateTemplatePackage(entries);
  if (!validation.ok) {
    throw new HttpError(422, '模板包校验失败', 'TEMPLATE_INVALID', { errors: validation.errors, warnings: validation.warnings });
  }
  const { template } = validation;
  const warnings = validation.warnings || [];
  const builtinExists = Boolean(getBuiltinTemplate(template.id, template.version));
  const dir = templateDir(homeDir, template.id, template.version);
  const diskExists = (() => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } })();
  if (builtinExists || diskExists) {
    const msg = builtinExists ? `模板 id@version 已存在（内置模板只读）：${template.id}@${template.version}` : `模板 id@version 已存在：${template.id}@${template.version}`;
    throw new HttpError(409, msg, 'TEMPLATE_EXISTS', { errors: [msg] });
  }
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      template: templateSummary(template, { builtin: false }),
      detail: templateDetail(template, { builtin: false }),
      warnings,
    };
  }
  const { libraryDir, templatesDir } = libraryPaths({ homeDir });
  await fsp.mkdir(libraryDir, { recursive: true });
  await fsp.mkdir(templatesDir, { recursive: true });
  const tmpDir = path.join(libraryDir, `.tmp-import-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  const record = {
    id: template.id,
    version: template.version,
    name: template.name,
    license: template.license,
    author: template.author || '',
    source: template.source || '',
    scope: template.scope,
    targets: template.targets,
    thumbnail: template.thumbnail || null,
    packageHash: packageHashOf(entries),
    sourceFileName: String(sourceFileName || '').slice(0, 200),
    importedAt: isoNow(),
    warnings,
  };
  try {
    await fsp.mkdir(tmpDir, { recursive: true });
    for (const entry of entries) {
      const dest = path.join(tmpDir, ...entry.path.split('/'));
      const relCheck = path.relative(tmpDir, dest);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) throw new Error('模板条目路径越界');
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, entry.data);
    }
    await fsp.writeFile(path.join(tmpDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    const idDir = path.join(templatesDir, template.id);
    await fsp.mkdir(idDir, { recursive: true });
    // 重新检查目标（并发导入防护）
    try {
      const st = await fsp.stat(dir);
      if (st.isDirectory()) throw new HttpError(409, `模板 id@version 已存在：${template.id}@${template.version}`, 'TEMPLATE_EXISTS');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e?.code !== 'ENOENT') throw e;
    }
    try {
      await fsp.rename(tmpDir, dir);
    } catch (e) {
      if (e?.code === 'EEXIST' || e?.code === 'ENOTEMPTY' || e?.code === 'EPERM') {
        throw new HttpError(409, `模板 id@version 已存在：${template.id}@${template.version}`, 'TEMPLATE_EXISTS');
      }
      throw e;
    }
  } catch (e) {
    try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
  await writeIndexBestEffort(homeDir);
  return {
    ok: true,
    dryRun: false,
    template: templateSummary(template, { builtin: false, record }),
    detail: templateDetail(template, { builtin: false, record }),
    warnings,
  };
}

/** 删除外部库模板（内置模板只读拒绝；不影响已应用站点文件/快照） */
export async function deleteTemplate({ homeDir, id, version } = {}) {
  assertTemplateKey(id, version);
  if (getBuiltinTemplate(id, version)) {
    throw new HttpError(403, '内置模板只读，不可删除', 'TEMPLATE_BUILTIN_READONLY');
  }
  const dir = templateDir(homeDir, id, version);
  let stat;
  try { stat = await fsp.stat(dir); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) throw new HttpError(404, `模板不存在：${id}@${version}`, 'TEMPLATE_NOT_FOUND');
  const { libraryDir, templatesDir } = libraryPaths({ homeDir });
  const trash = path.join(libraryDir, `.trash-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.rename(dir, trash);
  } catch {
    await fsp.rm(dir, { recursive: true, force: true });
  }
  try { await fsp.rm(trash, { recursive: true, force: true }); } catch { /* ignore */ }
  try {
    const idDir = path.join(templatesDir, id);
    const left = await fsp.readdir(idDir);
    if (!left.length) await fsp.rmdir(idDir);
  } catch { /* ignore */ }
  await writeIndexBestEffort(homeDir);
  return { ok: true, deleted: { id, version } };
}
