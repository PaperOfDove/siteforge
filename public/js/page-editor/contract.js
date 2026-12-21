/**
 * 页面编辑器 · sf-contract@1 契约纯逻辑（与后端 src/page-editor/contract.mjs 规则一致）。
 *
 * 负责：
 *  - 契约标识 `sf-contract@1` / 文件标记 `<!-- sf-contract:1 -->`
 *  - 区块操作矩阵（表达式内/受保护/嵌套/可调序组/可替换）
 *  - 受保护原因（data-sf-required、受保护类型、包含 <Content 或 <slot）
 *  - 字段（data-sf-field）、绑定（data-sf-bind）、图片（data-sf-image）、槽位（data-sf-slot）边界
 *  - siteImport 检测（frontmatter 的 `import site from '<brandFile 相对路径>'`）
 *  - 区块 ID 全局唯一校验与按命名规则分配新 ID（含复制重命名）
 *
 * 纯逻辑：不访问 DOM / 文件系统；可在浏览器与 Node 单测中直接导入。
 */
import {
  findFrontmatterSpan,
  parseSource,
  getAttr,
  attrValue,
  posixBasename,
  posixDirname,
  posixExtname,
  posixJoin,
  posixNormalize,
} from './source-model.js';

export const CONTRACT_ID = 'sf-contract@1';
export const FILE_MARKER = '<!-- sf-contract:1 -->';
export const CONTRACT_VERSION = 1;
export const FILE_MARKER_RE = /<!--\s*sf-contract:1\s*-->/;

export const BLOCK_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
export const BLOCK_TYPE_RE = /^[a-z][a-z0-9-]{0,47}$/;
export const BLOCK_ID_MAX_LENGTH = 48;
export const BLOCK_TYPES = [
  'site-header', 'site-nav', 'site-footer', 'main', 'hero', 'section-head', 'tag-cloud',
  'post-list', 'page-head', 'article-head', 'article-foot', 'prose', 'about-card',
];
/** 数据/正文承载类型 + 共享布局结构类型：命中即受保护 */
export const PROTECTED_TYPES = new Set([
  'prose', 'article-head', 'post-list', 'tag-cloud',
  'main', 'site-header', 'site-nav', 'site-footer',
]);
/** 命中即禁止隐藏（main/prose/site-header/site-footer） */
export const NON_HIDEABLE_TYPES = new Set(['main', 'prose', 'site-header', 'site-footer']);
/** data-sf-bind 白名单键 */
export const SITE_BIND_KEYS = new Set(['title', 'description', 'author', 'brand', 'footer', 'email', 'github']);
/** 区块允许操作 */
export const ALLOWED_OPS = ['select', 'style', 'hide', 'duplicate', 'delete', 'reorder', 'replace'];

export const DEFAULT_BRAND_FILE = 'src/data/site.json';

const ASTRO_KNOWN_PAGE_KEYS = {
  index: { pageKey: 'home', title: '首页' },
  'posts/index': { pageKey: 'posts', title: '文章列表页' },
  'posts/[...slug]': { pageKey: 'article', title: '文章详情页' },
  'posts/[slug]': { pageKey: 'article', title: '文章详情页' },
  'tags/[...tag]': { pageKey: 'tags', title: '标签页' },
  'tags/[tag]': { pageKey: 'tags', title: '标签页' },
  about: { pageKey: 'about', title: '关于页' },
  404: { pageKey: 'notfound', title: '404 页' },
};

/* ------------------------------------------------------------------ */
/* 文件标记 / 契约标识                                                 */
/* ------------------------------------------------------------------ */

export function hasContractMarker(content) {
  return FILE_MARKER_RE.test(String(content ?? ''));
}

/** 返回文件声明的契约标识（sf-contract@1）或 null */
export function contractOfContent(content) {
  return hasContractMarker(content) ? CONTRACT_ID : null;
}

/* ------------------------------------------------------------------ */
/* siteImport 检测                                                     */
/* ------------------------------------------------------------------ */

/**
 * 分析 .astro frontmatter 是否以 `import site from '<brandFile 相对路径>'` 引入站点信息。
 * 仅当本地名为 site 且解析后的目标等于 brandFile 时才算 siteImport；别名/其他来源/缺失均为 false。
 */
export function analyzeSiteImport(rel, content, brandFile = DEFAULT_BRAND_FILE) {
  const src = String(content ?? '');
  const relPosix = String(rel || '').replaceAll('\\', '/');
  const ext = posixExtname(relPosix).toLowerCase();
  if (ext !== '.astro') return { siteImport: false, reason: 'not-astro', localName: '', source: '' };
  const fm = findFrontmatterSpan(src);
  if (!fm || fm.unterminated) return { siteImport: false, reason: 'no-frontmatter', localName: '', source: '' };
  const fmText = src.slice(0, fm.end);
  const target = posixNormalize(String(brandFile || DEFAULT_BRAND_FILE).replaceAll('\\', '/').replace(/^\.\//, ''));
  let alias = null;
  let otherSource = null;
  const importRe = /^[ \t]*import[ \t]+([A-Za-z_$][\w$]*)[ \t]+from[ \t]+['"]([^'"]+)['"][ \t]*;?/gm;
  let m;
  while ((m = importRe.exec(fmText))) {
    const localName = m[1];
    const source = m[2];
    if (!source.startsWith('.')) continue;
    const resolved = posixNormalize(posixJoin(posixDirname(relPosix), source));
    if (resolved !== target) {
      if (localName === 'site') otherSource = { localName, source };
      continue;
    }
    if (localName === 'site') return { siteImport: true, reason: 'ok', localName, source };
    alias = { localName, source };
  }
  if (alias) return { siteImport: false, reason: 'alias', localName: alias.localName, source: alias.source };
  if (otherSource) return { siteImport: false, reason: 'other-source', localName: otherSource.localName, source: otherSource.source };
  return { siteImport: false, reason: 'missing', localName: '', source: '' };
}

export function detectSiteImport(rel, content, brandFile = DEFAULT_BRAND_FILE) {
  return analyzeSiteImport(rel, content, brandFile).siteImport;
}

/* ------------------------------------------------------------------ */
/* 受保护 / 可替换 / 操作矩阵（纯规则函数）                             */
/* ------------------------------------------------------------------ */

/** 受保护原因计算：data-sf-required、受保护类型、区间含 <Content、含 <slot */
export function computeProtectedReasons({ requiredDeclared = false, type = '', containsContent = false, containsSlot = false } = {}) {
  const reasons = [];
  if (requiredDeclared) reasons.push('data-sf-required');
  if (PROTECTED_TYPES.has(type)) reasons.push(`protected-type:${type}`);
  if (containsContent) reasons.push('contains-Content');
  if (containsSlot) reasons.push('contains-slot');
  return reasons;
}

export function isBlockHideable(type) {
  return !NON_HIDEABLE_TYPES.has(type);
}

/** 可替换判定：显式 data-sf-replaceable 且非受保护/非表达式内/非嵌套 */
export function isBlockReplaceable({ replaceableDeclared = false, protected: isProtected = false, inExpression = false, nested = false } = {}) {
  return Boolean(replaceableDeclared) && !isProtected && !inExpression && !nested;
}

/** 操作矩阵：允许的操作列表（与模板 v2 契约矩阵一致） */
export function computeAllowedOps({ duplicate = false, hideable = true, canDeleteBase = false, reorderable = false, replaceAllowed = false } = {}) {
  if (duplicate) return [];
  const ops = ['select', 'style'];
  if (hideable) ops.push('hide');
  if (canDeleteBase) {
    ops.push('duplicate', 'delete');
    if (reorderable) ops.push('reorder');
  }
  if (replaceAllowed) ops.push('replace');
  return ops;
}

export function isBlockIdValid(blockId) {
  return BLOCK_ID_RE.test(String(blockId ?? ''));
}

export function isBlockTypeValid(type) {
  return BLOCK_TYPE_RE.test(String(type ?? ''));
}

/* ------------------------------------------------------------------ */
/* 源码契约解析（与后端 parseContractSource 输出结构一致）              */
/* ------------------------------------------------------------------ */

/**
 * 解析单个 .astro/.html 文件的标记契约。
 * @returns 与后端 contract.parseContractSource 相同字段：
 *   { rel, contract, hasMarker, frontmatter, siteImport, siteImportInfo, blocks, blockTree,
 *     fields, binds, images, slots, duplicateIds, errors, warnings }
 */
export function parseContractSource(rel, content, options = {}) {
  const src = String(content ?? '');
  const relPosix = String(rel || '').replaceAll('\\', '/');
  const brandFile = options.brandFile || DEFAULT_BRAND_FILE;
  const fm = findFrontmatterSpan(src);
  const hasMarker = hasContractMarker(src);
  const siteImportInfo = analyzeSiteImport(relPosix, src, brandFile);
  const errors = [];
  const warnings = [];
  const parsed = parseSource(src);
  const { elements, root } = parsed;

  /* —— 区块草稿 —— */
  const draftsByEl = new Map();
  const drafts = [];
  for (const el of elements) {
    const blockAttr = el.attrs['data-sf-block'];
    if (!blockAttr) continue;
    const blockId = attrValue(blockAttr);
    const typeAttr = el.attrs['data-sf-block-type'];
    const type = typeAttr ? attrValue(typeAttr) : '';
    const requiredDeclared = Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-required');
    const replaceableDeclared = Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-replaceable');
    const inner = src.slice(el.openEnd, el.closeStart);
    const containsContent = /<\s*Content(?=[\s/>]|$)/.test(inner);
    const containsSlot = /<\s*slot(?=[\s/>]|$)/i.test(inner);
    const protectedReasons = computeProtectedReasons({ requiredDeclared, type, containsContent, containsSlot });
    const protectedBlock = protectedReasons.length > 0;
    const hideable = isBlockHideable(type);
    if (!BLOCK_ID_RE.test(blockId)) {
      errors.push({
        code: 'BLOCK_ID_INVALID', rel: relPosix, blockId,
        message: `区块 ID 不合法（需匹配 [a-z][a-z0-9-]{1,47}）：${JSON.stringify(blockId)}`,
      });
    }
    if (!type) {
      errors.push({
        code: 'BLOCK_TYPE_MISSING', rel: relPosix, blockId,
        message: `区块 ${blockId || '(无 ID)'} 缺少 data-sf-block-type`,
      });
    } else if (!BLOCK_TYPE_RE.test(type)) {
      errors.push({
        code: 'BLOCK_TYPE_INVALID', rel: relPosix, blockId,
        message: `区块 ${blockId || '(无 ID)'} 的 data-sf-block-type 不合法：${JSON.stringify(type)}`,
      });
    }
    const draft = {
      el,
      blockId,
      type,
      requiredDeclared,
      replaceableDeclared,
      protectedReasons,
      protected: protectedBlock,
      inExpression: el.inExpression,
      hideable,
      containsContent,
      containsSlot,
      start: el.start,
      end: el.closeEnd,
      openTag: src.slice(el.start, el.openEnd),
      parentDraft: null,
      hasDescendant: false,
      nested: false,
      duplicate: false,
      group: null,
      reorderable: false,
      replaceAllowed: false,
      canDeleteBase: false,
      allowedOps: [],
      fields: [],
      binds: [],
      images: [],
    };
    draftsByEl.set(el, draft);
    drafts.push(draft);
  }

  // 非区块元素的区块属性约束（data-sf-block-type/required/replaceable 只能出现在带 data-sf-block 的元素上）
  for (const el of elements) {
    if (draftsByEl.has(el)) continue;
    for (const attrName of ['data-sf-block-type', 'data-sf-required', 'data-sf-replaceable']) {
      if (Object.prototype.hasOwnProperty.call(el.attrs, attrName)) {
        errors.push({
          code: 'BLOCK_ATTRIBUTE_INVALID', rel: relPosix,
          message: `${attrName} 只能用于带 data-sf-block 的区块根元素`,
        });
      }
    }
  }

  // 父子/嵌套关系
  for (const draft of drafts) {
    let p = draft.el.parent;
    while (p && !p.isRoot) {
      if (draftsByEl.has(p)) { draft.parentDraft = draftsByEl.get(p); break; }
      p = p.parent;
    }
    if (draft.parentDraft) draft.parentDraft.hasDescendant = true;
  }
  for (const draft of drafts) {
    draft.nested = Boolean(draft.parentDraft) || draft.hasDescendant;
    draft.replaceAllowed = isBlockReplaceable({
      replaceableDeclared: draft.replaceableDeclared,
      protected: draft.protected,
      inExpression: draft.inExpression,
      nested: draft.nested,
    });
    draft.canDeleteBase = !draft.protected && !draft.inExpression && !draft.nested;
  }

  // 文件内重复区块 ID
  const idCounts = new Map();
  for (const draft of drafts) {
    if (!draft.blockId) continue;
    idCounts.set(draft.blockId, (idCounts.get(draft.blockId) || 0) + 1);
  }
  const duplicateIds = [];
  for (const [id, count] of idCounts) {
    if (count > 1) {
      duplicateIds.push(id);
      for (const draft of drafts) if (draft.blockId === id) draft.duplicate = true;
    }
  }

  // 可调序组：同一父元素下相邻的静态可移动区块（空白文本不打断，表达式/其它元素/非可移动块打断）
  const byParent = new Map();
  for (const draft of drafts) {
    const parent = draft.el.parent || root;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(draft);
  }
  const fileBase = posixBasename(relPosix, posixExtname(relPosix))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'file';
  const groupSeqByTag = new Map();
  for (const [parent, list] of byParent) {
    list.sort((a, b) => a.start - b.start);
    const parentTag = parent === root ? 'root' : (parent.lower || 'el');
    let prevStatic = null;
    let currentRun = [];
    const flushRun = () => {
      if (!currentRun.length) return;
      const seq = (groupSeqByTag.get(parentTag) || 0) + 1;
      groupSeqByTag.set(parentTag, seq);
      const groupId = `${fileBase}-${parentTag}-static-${seq}`;
      for (const d of currentRun) {
        d.group = groupId;
        d.reorderable = currentRun.length >= 2;
      }
      currentRun = [];
    };
    for (const draft of list) {
      const staticMovable = !draft.protected && !draft.inExpression && !draft.nested;
      if (!staticMovable) {
        flushRun();
        prevStatic = null;
        continue;
      }
      if (prevStatic) {
        const gap = src.slice(prevStatic.el.closeEnd, draft.el.start);
        if (!/^\s*$/.test(gap)) flushRun();
      }
      currentRun.push(draft);
      prevStatic = draft;
    }
    flushRun();
  }

  /* —— 字段 / 绑定 / 图片 / 槽位 —— */
  const nearestBlockDraft = (el) => {
    let p = el;
    while (p && !p.isRoot) {
      if (draftsByEl.has(p)) return draftsByEl.get(p);
      p = p.parent;
    }
    return null;
  };
  const fields = [];
  const binds = [];
  const images = [];
  const slots = [];
  for (const el of elements) {
    const owner = nearestBlockDraft(el);
    const blockId = owner ? owner.blockId : null;
    const fieldAttr = el.attrs['data-sf-field'];
    if (fieldAttr) {
      const key = attrValue(fieldAttr);
      const inner = src.slice(el.openEnd, el.closeStart);
      const field = {
        key, blockId, rel: relPosix, editable: true, reason: '',
        start: el.openEnd, end: el.closeStart, text: inner,
      };
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) { field.editable = false; field.reason = 'invalid-key'; }
      else if (inner.includes('<!--')) { field.editable = false; field.reason = 'contains-comment'; }
      else if (el.children.length > 0 || inner.includes('<')) { field.editable = false; field.reason = 'contains-element'; }
      else if (inner.includes('{') || inner.includes('}')) { field.editable = false; field.reason = 'contains-expression'; }
      if (owner) owner.fields.push(field);
      fields.push(field);
    }
    const bindAttr = el.attrs['data-sf-bind'];
    if (bindAttr) {
      const key = attrValue(bindAttr);
      const inner = src.slice(el.openEnd, el.closeStart).trim();
      const m = inner.match(/^\{\s*site\.([A-Za-z][A-Za-z0-9_]*)\s*\}$/);
      const exprKey = m ? m[1] : '';
      const bind = { key, blockId, rel: relPosix, valid: false, exprKey, reason: '', start: el.openEnd, end: el.closeStart };
      if (!m) bind.reason = 'content-not-expression';
      else if (exprKey !== key) bind.reason = 'key-mismatch';
      else if (!SITE_BIND_KEYS.has(key)) bind.reason = 'key-not-allowed';
      else { bind.valid = true; bind.reason = 'ok'; }
      if (owner) owner.binds.push(bind);
      binds.push(bind);
    }
    if (Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-image')) {
      const srcAttr = el.attrs.src || null;
      const altAttr = el.attrs.alt || null;
      const rawSrc = srcAttr && srcAttr.hasValue ? String(srcAttr.value ?? '') : null;
      const rawAlt = altAttr && altAttr.hasValue ? String(altAttr.value ?? '') : '';
      const img = { blockId, rel: relPosix, tag: el.lower, src: rawSrc, alt: rawAlt, editable: true, reason: '' };
      const srcIsExpr = rawSrc == null ? false : /^\s*\{/.test(rawSrc);
      const altIsExpr = altAttr && altAttr.hasValue ? /^\s*\{/.test(String(altAttr.value ?? '')) : false;
      if (el.lower !== 'img') { img.editable = false; img.reason = 'not-img'; }
      else if (rawSrc == null) { img.editable = false; img.reason = 'missing-src'; }
      else if (srcIsExpr) { img.editable = false; img.reason = 'src-expression'; }
      else if (!rawSrc.startsWith('/') || rawSrc.startsWith('//') || rawSrc.includes('\\')) { img.editable = false; img.reason = 'src-not-local'; }
      else if (altIsExpr) { img.editable = false; img.reason = 'alt-expression'; }
      owner?.images.push(img);
      images.push(img);
    }
    const slotAttr = el.attrs['data-sf-slot'];
    if (slotAttr) {
      slots.push({ name: attrValue(slotAttr), blockId, rel: relPosix, start: el.start, end: el.closeEnd });
    }
  }

  // 同一区块内字段 key 重复 → 全部标为不可编辑并给 warning
  const fieldsByBlock = new Map();
  for (const field of fields) {
    if (!field.blockId) continue;
    if (!fieldsByBlock.has(field.blockId)) fieldsByBlock.set(field.blockId, []);
    fieldsByBlock.get(field.blockId).push(field);
  }
  for (const [bid, list] of fieldsByBlock) {
    const counts = new Map();
    for (const f of list) counts.set(f.key, (counts.get(f.key) || 0) + 1);
    for (const f of list) {
      if ((counts.get(f.key) || 0) > 1) {
        f.editable = false;
        f.reason = 'duplicate-field-key';
        warnings.push({ code: 'FIELD_KEY_DUPLICATE', rel: relPosix, blockId: bid, message: `区块 ${bid} 内字段 key 重复：${f.key}` });
      }
    }
  }

  /* —— 汇总区块对象 —— */
  drafts.sort((a, b) => a.start - b.start);
  const blocks = drafts.map((d) => {
    const allowedOps = computeAllowedOps({
      duplicate: d.duplicate,
      hideable: d.hideable,
      canDeleteBase: d.canDeleteBase,
      reorderable: d.reorderable,
      replaceAllowed: d.replaceAllowed,
    });
    return {
      rel: relPosix,
      blockId: d.blockId,
      type: d.type,
      required: d.protected,
      declaredRequired: d.requiredDeclared,
      replaceable: d.replaceAllowed,
      replaceableDeclared: d.replaceableDeclared,
      protected: d.protected,
      protectedReasons: [...d.protectedReasons],
      inExpression: d.inExpression,
      nested: d.nested,
      hideable: d.hideable,
      duplicate: d.duplicate,
      group: d.group,
      parentId: d.parentDraft ? d.parentDraft.blockId : null,
      allowedOps,
      start: d.start,
      end: d.end,
      openTag: d.openTag,
      openTagEnd: d.el.openEnd,
      innerStart: d.el.openEnd,
      innerEnd: d.el.closeStart,
      fields: d.fields,
      binds: d.binds,
      images: d.images,
    };
  });

  return {
    rel: relPosix,
    contract: hasMarker ? CONTRACT_ID : null,
    hasMarker,
    frontmatter: fm,
    siteImport: siteImportInfo.siteImport,
    siteImportInfo,
    blocks,
    blockTree: buildBlockTree(blocks),
    fields,
    binds,
    images,
    slots,
    duplicateIds,
    errors,
    warnings,
  };
}

/** 别名：与旧命名保持可读性 */
export const parseContract = parseContractSource;

/** 由扁平区块列表构建嵌套树（children） */
export function buildBlockTree(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  const nodes = new Map();
  for (const block of list) nodes.set(block.blockId, { ...block, children: [] });
  const roots = [];
  for (const block of list) {
    const node = nodes.get(block.blockId);
    if (block.parentId && nodes.has(block.parentId)) nodes.get(block.parentId).children.push(node);
    else roots.push(node);
  }
  return roots;
}

/* ------------------------------------------------------------------ */
/* 全站契约校验                                                        */
/* ------------------------------------------------------------------ */

function collectIds(parsed) {
  return (parsed.blocks || []).filter((b) => b.blockId).map((b) => b.blockId);
}

/**
 * 校验拟保存文件与站点其它页面的契约约束：
 *  - 拟保存文件中区块 ID 合法（parse 阶段 errors 透传）
 *  - 所有区块 ID 在「拟保存文件 + 其它现有文件」范围内全站唯一；重复涉及拟保存文件时拒绝
 */
export function validateContract(input = {}) {
  const files = Array.isArray(input.files) ? input.files : [];
  const existing = Array.isArray(input.existing) ? input.existing : [];
  const brandFile = input.brandFile || DEFAULT_BRAND_FILE;
  const errors = [];
  const occurrences = new Map();

  for (const file of files) {
    const rel = String(file.rel || '').replaceAll('\\', '/');
    const parsed = parseContractSource(rel, file.content, { brandFile });
    for (const err of parsed.errors) errors.push({ ...err, rel });
    for (const id of collectIds(parsed)) {
      if (!occurrences.has(id)) occurrences.set(id, []);
      occurrences.get(id).push({ rel, source: 'proposed' });
    }
  }
  for (const file of existing) {
    const rel = String(file.rel || '').replaceAll('\\', '/');
    let parsed;
    try { parsed = parseContractSource(rel, file.content, { brandFile }); } catch { continue; }
    for (const id of collectIds(parsed)) {
      if (!occurrences.has(id)) occurrences.set(id, []);
      occurrences.get(id).push({ rel, source: 'existing' });
    }
  }
  const seenDup = new Set();
  for (const [id, list] of occurrences) {
    if (list.length < 2) continue;
    const proposed = list.filter((item) => item.source === 'proposed');
    if (!proposed.length) continue;
    if (seenDup.has(id)) continue;
    seenDup.add(id);
    const filesInvolved = [...new Set(list.map((item) => item.rel))];
    errors.push({
      code: 'BLOCK_ID_DUPLICATE',
      rel: proposed[0].rel,
      blockId: id,
      files: filesInvolved,
      message: `区块 ID 全站唯一性冲突：${id}（出现在 ${filesInvolved.join('、')}）`,
    });
  }
  return { ok: errors.length === 0, errors, duplicateIds: [...seenDup] };
}

/**
 * 找出文件集合中重复的区块 ID（跨文件）：返回 [{ blockId, files }]。
 * 用于页面清单 warning / 编辑前校验。
 */
export function findDuplicateBlockIds(files = [], options = {}) {
  const brandFile = options.brandFile || DEFAULT_BRAND_FILE;
  const occurrences = new Map();
  for (const file of files) {
    const rel = String(file.rel || '').replaceAll('\\', '/');
    let parsed;
    try { parsed = parseContractSource(rel, file.content, { brandFile }); } catch { continue; }
    for (const id of collectIds(parsed)) {
      if (!occurrences.has(id)) occurrences.set(id, new Set());
      occurrences.get(id).add(rel);
    }
  }
  const out = [];
  for (const [blockId, rels] of occurrences) {
    if (rels.size > 1) out.push({ blockId, files: [...rels] });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 区块 ID 命名与分配（§3.2.1 定稿规则）                                */
/* ------------------------------------------------------------------ */

/**
 * 区块 ID 前缀规则：`<pageKey>-<type>`；若 `<type>` 本身以 `<pageKey>-` 开头则直接使用 `<type>`。
 * 例：about+about-card → about-card；article+article-head → article-head；posts+post-list → posts-post-list。
 * 不合法（ID 超长/字符集不符）返回 null。
 */
export function blockIdBase({ pageKey, type } = {}) {
  const pk = String(pageKey || '').toLowerCase();
  const t = String(type || '').toLowerCase();
  if (!BLOCK_TYPE_RE.test(t)) return null;
  if (!/^[a-z][a-z0-9-]*$/.test(pk)) return null;
  const base = t.startsWith(`${pk}-`) ? t : `${pk}-${t}`;
  return BLOCK_ID_RE.test(base) ? base : null;
}

/**
 * 为新建/复制/插入区块分配全站唯一 ID：base 未占用则用 base，否则依次追加 -2…-99；
 * 无可用 ID 或超长时返回 null。
 */
export function allocateBlockId({ pageKey, type, usedIds, maxSuffix = 99 } = {}) {
  const used = usedIds instanceof Set ? usedIds : new Set(Array.isArray(usedIds) ? usedIds : []);
  const base = blockIdBase({ pageKey, type });
  if (!base) return null;
  if (!used.has(base)) return base;
  for (let n = 2; n <= maxSuffix; n += 1) {
    const candidate = `${base}-${n}`;
    if (candidate.length > BLOCK_ID_MAX_LENGTH) break;
    if (!used.has(candidate)) return candidate;
  }
  return null;
}

/** 复制区块时为新块分配新 ID（与新建同一规则；源块 ID 已占用 → 追加 -2…） */
export function allocateCopyBlockId({ pageKey, type, usedIds, maxSuffix = 99 } = {}) {
  return allocateBlockId({ pageKey, type, usedIds, maxSuffix });
}

/** 根据 .astro 相对路径推断页面键（与后端 policy 的页面键命名一致） */
export function pageKeyForAstroRel(rel) {
  const inner = String(rel || '').replaceAll('\\', '/').replace(/^src\/pages\//, '').replace(/\.astro$/i, '');
  const known = ASTRO_KNOWN_PAGE_KEYS[inner];
  if (known) return known;
  const key = inner.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
  return { pageKey: key.slice(0, 40), title: inner || String(rel || '') };
}

/** 根据 .html 相对路径推断页面键（L2b 用；与后端 policy 一致） */
export function pageKeyForHtmlRel(rel) {
  const base = String(rel || '').replaceAll('\\', '/').replace(/\.html?$/i, '').toLowerCase();
  if (base === 'index') return { pageKey: 'home', title: '首页' };
  if (base === 'about' || base === 'about/index') return { pageKey: 'about', title: '关于页' };
  if (base === '404') return { pageKey: 'notfound', title: '404 页' };
  const key = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
  return { pageKey: key.slice(0, 40), title: String(rel || '') };
}

export { getAttr, attrValue };

export default {
  CONTRACT_ID,
  FILE_MARKER,
  CONTRACT_VERSION,
  FILE_MARKER_RE,
  BLOCK_ID_RE,
  BLOCK_TYPE_RE,
  BLOCK_TYPES,
  PROTECTED_TYPES,
  NON_HIDEABLE_TYPES,
  SITE_BIND_KEYS,
  ALLOWED_OPS,
  DEFAULT_BRAND_FILE,
  hasContractMarker,
  contractOfContent,
  analyzeSiteImport,
  detectSiteImport,
  computeProtectedReasons,
  isBlockHideable,
  isBlockReplaceable,
  computeAllowedOps,
  isBlockIdValid,
  isBlockTypeValid,
  parseContractSource,
  parseContract,
  buildBlockTree,
  validateContract,
  findDuplicateBlockIds,
  blockIdBase,
  allocateBlockId,
  allocateCopyBlockId,
  pageKeyForAstroRel,
  pageKeyForHtmlRel,
};
