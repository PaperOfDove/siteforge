/**
 * 页面编辑器 · 工作区纯逻辑（Phase 2B-1）。
 *
 * 覆盖：文件记录/脏状态/基线、区块收集与契约矩阵、区块操作（上移/下移/拖拽调序/复制/删除/显隐/插入预设）、
 * 字段/绑定/图片/令牌/区块样式编辑计划、保存前校验、保存 payload 与结果合并、错误文案映射、写锁心跳状态机。
 * 纯逻辑：不访问 DOM / window / IndexedDB；可在 Node 单测中直接导入。
 */
import {
  parseSource,
  parseTagAt,
  findFrontmatterSpan,
  getAttrValue,
  replaceFieldText,
  deleteBlock,
  duplicateBlock,
  insertBlockAfter,
  reorderBlocks,
  setHidden,
  setImageAttributes,
  detectEol,
  normalizeEol,
} from './source-model.js';
import {
  parseContractSource,
  allocateBlockId,
  findDuplicateBlockIds,
  SITE_BIND_KEYS,
  DEFAULT_BRAND_FILE,
} from './contract.js';
import { sha256Hex } from './hash.js';
import {
  setTokenValue,
  setBlockStyles,
  parseManagedSections,
  extractBlockRules,
  checkCssBalance,
} from './style-model.js';

/* ------------------------------------------------------------------ */
/* 内置静态区块预设（仅静态 HTML + data-sf-field；不引入表达式/脚本）     */
/* ------------------------------------------------------------------ */

export const BLOCK_PRESETS = [
  {
    id: 'text-section',
    label: '文本区块',
    type: 'text-section',
    build: ({ blockId }) => `<section class="sf-inserted-block" data-sf-block="${blockId}" data-sf-block-type="text-section" data-sf-replaceable>
  <h2 data-sf-field="title">新的文本区块</h2>
  <p data-sf-field="body">在这里补充内容，或在右侧属性面板编辑这段文字。</p>
</section>`,
  },
  {
    id: 'cta',
    label: '行动号召（CTA）',
    type: 'cta',
    build: ({ blockId }) => `<section class="sf-inserted-cta" data-sf-block="${blockId}" data-sf-block-type="cta" data-sf-replaceable>
  <h2 data-sf-field="title">保持联系</h2>
  <p data-sf-field="body">写下一句邀请读者行动的话。</p>
</section>`,
  },
];

/* ------------------------------------------------------------------ */
/* 文件记录、哈希、脏状态                                              */
/* ------------------------------------------------------------------ */

/** 服务端 readEditableFile 返回的文件记录 → 前端文件表 { rel: record } */
export function filesFromOpenResponse(openResponse) {
  const files = {};
  const list = Array.isArray(openResponse?.files) ? openResponse.files : [];
  for (const raw of list) {
    if (!raw || typeof raw.rel !== 'string') continue;
    const content = typeof raw.content === 'string' ? raw.content : '';
    const baseline = raw.baseline && typeof raw.baseline.sha256 === 'string'
      ? { sha256: raw.baseline.sha256, size: Number.isFinite(raw.baseline.size) ? raw.baseline.size : 0 }
      : null;
    const record = {
      rel: raw.rel,
      kind: raw.kind || '',
      exists: raw.exists !== false,
      content,
      readOnly: Boolean(raw.readOnly),
      managed: Boolean(raw.managed),
      tokens: Boolean(raw.tokens),
      bom: Boolean(raw.bom),
      eol: raw.eol || '\n',
      baseline,
      sha256: raw.sha256 || null,
      size: Number.isFinite(raw.size) ? raw.size : 0,
      mtimeMs: Number.isFinite(raw.mtimeMs) ? raw.mtimeMs : 0,
      frontmatterSpan: raw.frontmatterSpan || null,
      siteImport: Boolean(raw.siteImport),
      rules: raw.rules || {},
      reason: raw.reason || '',
      maxBytes: Number.isFinite(raw.maxBytes) ? raw.maxBytes : 0,
      originalFrontmatterRaw: undefined,
      originalBrandKeys: undefined,
    };
    if (record.kind === 'astro' || /\.astro$/i.test(raw.rel)) {
      const fm = findFrontmatterSpan(content);
      record.originalFrontmatterRaw = fm ? fm.raw : '';
    }
    if (record.kind === 'brand' || /(^|\/)site\.json$/i.test(raw.rel)) {
      try {
        const data = JSON.parse(content);
        if (data && typeof data === 'object' && !Array.isArray(data)) record.originalBrandKeys = Object.keys(data);
      } catch { /* 校验阶段报告 */ }
    }
    files[raw.rel] = record;
  }
  return files;
}

/** 文件提交内容对应的磁盘字节哈希（服务端保存时会在无 BOM 内容前补回原 BOM） */
export function submittedFileHash(file, content = file?.content) {
  const text = String(content ?? '');
  return sha256Hex((file?.bom ? '\uFEFF' : '') + text);
}

/** 相对打开时基线的脏文件列表 */
export function computeDirtyRels(files) {
  const rels = [];
  for (const rel of Object.keys(files || {})) {
    const file = files[rel];
    if (!file) continue;
    if (!file.baseline || !file.baseline.sha256) {
      if (String(file.content ?? '').length > 0) rels.push(rel);
      continue;
    }
    if (submittedFileHash(file, file.content) !== file.baseline.sha256) rels.push(rel);
  }
  return rels;
}

export function snapshotContents(files) {
  const snap = {};
  for (const rel of Object.keys(files || {})) snap[rel] = files[rel].content;
  return snap;
}

/** 把快照写回文件表（原地修改 content，保留基线等其它字段） */
export function restoreContents(files, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return files;
  for (const rel of Object.keys(snapshot)) {
    if (files[rel]) files[rel].content = String(snapshot[rel] ?? '');
  }
  return files;
}

/* ------------------------------------------------------------------ */
/* 品牌文件 / 站点数据                                                 */
/* ------------------------------------------------------------------ */

export function findBrandRel(files, brandFile = DEFAULT_BRAND_FILE) {
  const rels = Object.keys(files || {});
  return rels.find((rel) => files[rel]?.kind === 'brand')
    || rels.find((rel) => rel === brandFile)
    || rels.find((rel) => /(^|\/)site\.json$/i.test(rel))
    || brandFile;
}

export function findTokenFileRel(files) {
  const rels = Object.keys(files || {});
  return rels.find((rel) => rel === 'src/styles/global.css')
    || rels.find((rel) => files[rel]?.kind === 'css' && files[rel]?.tokens)
    || 'src/styles/global.css';
}

export function findManagedCssRel(files) {
  const rels = Object.keys(files || {});
  return rels.find((rel) => files[rel]?.managed)
    || rels.find((rel) => rel === 'src/styles/sf-custom.css')
    || 'src/styles/sf-custom.css';
}

export function parseSiteData(files) {
  const rel = findBrandRel(files);
  const file = files?.[rel];
  if (!file) return { ok: false, rel, data: {}, error: '未找到站点信息文件' };
  try {
    const data = JSON.parse(file.content);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, rel, data: {}, error: '站点信息必须是 JSON 对象' };
    }
    return { ok: true, rel, data };
  } catch {
    return { ok: false, rel, data: {}, error: '站点信息不是合法 JSON' };
  }
}

/* ------------------------------------------------------------------ */
/* 区块收集与操作矩阵                                                  */
/* ------------------------------------------------------------------ */

function layoutRelFor(page, files) {
  if (!page) return '';
  if (page.kind === 'layout') return page.rel || '';
  const astroRels = Object.keys(files || {}).filter((rel) => files[rel]?.kind === 'astro' || /\.astro$/i.test(rel));
  const candidates = [];
  if (Array.isArray(page.files)) {
    for (const rel of page.files) if (/^src\/layouts\//i.test(rel)) candidates.push(rel);
  }
  if (/^src\/layouts\//i.test(page.rel || '')) candidates.push(page.rel);
  for (const rel of astroRels) if (/^src\/layouts\//i.test(rel)) candidates.push(rel);
  return candidates.find((rel) => /\/Base\.astro$/i.test(rel)) || candidates[0] || '';
}

export function orderedBlockRels(page, files) {
  if (!page) return [];
  const safeFiles = files || {};
  if (page.kind === 'layout') return page.rel && safeFiles[page.rel] ? [page.rel] : [];
  const out = [];
  const layoutRel = layoutRelFor(page, safeFiles);
  if (layoutRel && safeFiles[layoutRel]) out.push(layoutRel);
  if (page.rel && safeFiles[page.rel] && !out.includes(page.rel)) out.push(page.rel);
  if (!out.length && Array.isArray(page.files)) {
    for (const rel of page.files) if (safeFiles[rel] && !out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * 从当前源码重新解析页面/布局区块（源码为唯一事实源）。
 * 返回 { blocks, rels, duplicates, layoutRel }；blocks 顺序为布局区块在前、页面区块在后（与画布 DOM 顺序一致）。
 */
export function collectWorkspaceBlocks({ page, files, duplicateBlockIds = [] } = {}) {
  const safeFiles = files || {};
  const brandRel = findBrandRel(safeFiles);
  const rels = orderedBlockRels(page, safeFiles);
  const serverDup = new Set(Array.isArray(duplicateBlockIds) ? duplicateBlockIds : []);
  const perRel = rels.map((rel) => {
    const content = typeof safeFiles[rel]?.content === 'string' ? safeFiles[rel].content : '';
    let parsed;
    try {
      parsed = parseContractSource(rel, content, { brandFile: brandRel });
    } catch {
      parsed = { blocks: [] };
    }
    return { rel, blocks: parsed.blocks || [] };
  });
  const counts = new Map();
  for (const entry of perRel) {
    for (const block of entry.blocks) {
      if (!block.blockId) continue;
      counts.set(block.blockId, (counts.get(block.blockId) || 0) + 1);
    }
  }
  const blocks = [];
  for (const entry of perRel) {
    const shared = /^src\/(layouts|components)\//i.test(entry.rel);
    for (const block of entry.blocks) {
      const duplicate = Boolean(block.duplicate || serverDup.has(block.blockId) || (counts.get(block.blockId) || 0) > 1);
      blocks.push({
        ...block,
        rel: entry.rel,
        shared,
        impact: shared ? 'site' : 'page',
        duplicate,
        allowedOps: duplicate ? [] : [...(block.allowedOps || [])],
      });
    }
  }
  const duplicates = [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  return { blocks, rels, duplicates, layoutRel: layoutRelFor(page, safeFiles) };
}

export function hiddenStateOf(content, block) {
  // 按属性解析（而非开标签子串正则）：title="a hidden" 之类的属性值不得误判
  if (!block || !Number.isFinite(block.start)) return false;
  const src = String(content ?? '');
  const isHiddenAttr = (attr) => {
    if (!attr) return false;
    // 动态表达式（hidden={...}）不作为静态隐藏状态；其余 hidden / hidden="" / hidden="hidden" 均视为隐藏
    if (attr.hasValue && /^\s*\{/.test(String(attr.value ?? ''))) return false;
    return true;
  };
  try {
    const parsed = parseSource(src);
    const el = (parsed.elements || []).find((item) => item.start === block.start
      && item.attrs && item.attrs['data-sf-block']
      && getAttrValue(item, 'data-sf-block') === block.blockId);
    if (el) {
      return isHiddenAttr(el.attrs.hidden);
    }
    const tok = parseTagAt(src, block.start);
    if (tok && Array.isArray(tok.attrs)) {
      const attr = tok.attrs.find((a) => a.lower === 'hidden');
      return isHiddenAttr(attr);
    }
  } catch { /* 解析失败按未隐藏处理 */ }
  return false;
}

/** 计算区块各操作的允许状态与禁用原因（供 UI 禁用按钮 + 说明） */
export function explainBlockOps({ block, blocks = [], page, files = {} } = {}) {
  const ops = {};
  const set = (op, allowed, reason = '') => { ops[op] = { allowed: Boolean(allowed), reason: allowed ? '' : reason }; };
  if (!block) return ops;
  if (block.duplicate) {
    const reason = '区块 ID 重复：禁止样式写入、复制、删除、调序、显隐与模板替换';
    for (const op of ['style', 'hide', 'move-up', 'move-down', 'reorder-to', 'duplicate', 'delete', 'insert-after']) set(op, false, reason);
    return ops;
  }
  set('style', (block.allowedOps || []).includes('style'), '当前区块不支持样式写入');
  if (!block.hideable) set('hide', false, '受保护/结构区块禁止隐藏（main / prose / site-header / site-footer）');
  else if (!(block.allowedOps || []).includes('hide')) set('hide', false, '当前区块不支持显隐');
  else set('hide', true);

  const groupBlocks = block.group
    ? blocks.filter((b) => b.rel === block.rel && b.group === block.group).sort((a, b) => a.start - b.start)
    : [];
  const index = groupBlocks.findIndex((b) => b.blockId === block.blockId && b.start === block.start);
  let moveReason = '';
  if (block.protected) moveReason = '受保护区块禁止调序';
  else if (block.inExpression) moveReason = '表达式 / 条件内的区块禁止调序';
  else if (block.nested) moveReason = '嵌套区块禁止调序';
  else if (!(block.allowedOps || []).includes('reorder') || groupBlocks.length < 2) {
    moveReason = '没有可调序的相邻静态伙伴（需同一父元素下相邻且均非受保护的静态区块）';
  }
  if (moveReason) {
    set('move-up', false, moveReason);
    set('move-down', false, moveReason);
    set('reorder-to', false, moveReason);
  } else {
    set('move-up', index > 0, index <= 0 ? '已在可调序组顶部' : '');
    set('move-down', index >= 0 && index < groupBlocks.length - 1, index >= groupBlocks.length - 1 ? '已在可调序组底部' : '');
    set('reorder-to', groupBlocks.length >= 2, '没有可调序的相邻静态伙伴');
  }

  let structureReason = '';
  if (block.protected) structureReason = '受保护区块禁止复制 / 删除';
  else if (block.inExpression) structureReason = '表达式 / 条件内的区块禁止复制 / 删除';
  else if (block.nested) structureReason = '嵌套区块禁止复制 / 删除';
  if (structureReason) {
    set('duplicate', false, structureReason);
    set('delete', false, structureReason);
  } else {
    set('duplicate', (block.allowedOps || []).includes('duplicate'), '当前区块不允许复制');
    set('delete', (block.allowedOps || []).includes('delete'), '当前区块不允许删除');
  }

  const pageRel = page?.rel || '';
  const insertable = block.rel === pageRel && !block.inExpression && !block.nested;
  set('insert-after', insertable, insertable ? '' : '仅可在当前页面文件的静态区块后插入新块');
  return ops;
}

const FIELD_REASON_TEXT = {
  'contains-element': '字段内含子元素，需通过源码修改',
  'contains-expression': '字段内含 Astro 表达式，需通过源码修改',
  'contains-comment': '字段内含 HTML 注释，需通过源码修改',
  'invalid-key': '字段 key 不合法（需为字母/数字/_/-）',
  'duplicate-field-key': '同一区块内字段 key 重复，需源码修改',
  'not-editable': '该字段不可直接编辑',
};

const IMAGE_REASON_TEXT = {
  'not-img': '仅 <img> 元素可替换图片',
  'missing-src': '图片缺少字面 src 属性',
  'src-expression': 'src 为表达式（如 withBase(...)），不可直接编辑',
  'src-not-local': 'src 必须是站点内路径（以 / 开头，例如 /img/photo.png）',
  'alt-expression': 'alt 为表达式，不可直接编辑',
};

export function describeFieldReason(reason) {
  return FIELD_REASON_TEXT[reason] || '该字段不可直接编辑';
}

export function describeImageReason(reason) {
  return IMAGE_REASON_TEXT[reason] || '该图片不可直接编辑';
}

function usedIdSet(blocks, usedIds) {
  const used = new Set();
  for (const b of blocks || []) if (b && b.blockId) used.add(b.blockId);
  if (usedIds) {
    if (usedIds instanceof Set) for (const id of usedIds) used.add(id);
    else if (Array.isArray(usedIds)) for (const id of usedIds) used.add(id);
  }
  return used;
}

/**
 * 计算并应用一次区块操作，返回新文件内容（不写磁盘；由调用方转成历史命令）。
 * op: 'move-up' | 'move-down' | 'reorder-to' | 'duplicate' | 'delete' | 'toggle-hidden' | 'insert'
 */
export function planBlockOp(input = {}) {
  const { op, blockId, blocks = [], files = {}, page = {}, usedIds, presetId, hidden, targetBlockId } = input;
  if (op === 'insert') return planInsertBlock({ presetId, blocks, files, page, usedIds, targetBlockId });
  const block = blocks.find((b) => b.blockId === blockId) || null;
  if (!block) return { ok: false, reason: `未找到区块：${blockId}` };
  const file = files[block.rel];
  if (!file || typeof file.content !== 'string') return { ok: false, reason: `未找到文件：${block.rel}` };
  const states = explainBlockOps({ block, blocks, page, files });
  const content = file.content;

  if (op === 'move-up' || op === 'move-down' || op === 'reorder-to') {
    const state = states[op];
    if (!state || !state.allowed) return { ok: false, reason: state?.reason || '当前区块不可调序' };
    const groupBlocks = blocks
      .filter((b) => b.rel === block.rel && b.group && b.group === block.group)
      .sort((a, b) => a.start - b.start);
    const from = groupBlocks.findIndex((b) => b.blockId === block.blockId && b.start === block.start);
    let to;
    if (op === 'move-up') to = from - 1;
    else if (op === 'move-down') to = from + 1;
    else {
      to = groupBlocks.findIndex((b) => b.blockId === targetBlockId);
      if (to < 0) return { ok: false, reason: '目标区块不在同一可调序组' };
      if (to === from) return { ok: false, reason: '目标位置未变化' };
    }
    if (from < 0 || to < 0 || to >= groupBlocks.length) return { ok: false, reason: '位置超出可调序组范围' };
    const order = groupBlocks.map((_, i) => i);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    let next;
    try {
      next = reorderBlocks(content, groupBlocks, order);
    } catch (e) {
      return { ok: false, reason: e?.message || '调序失败' };
    }
    const label = op === 'move-up' ? '上移区块' : op === 'move-down' ? '下移区块' : '拖拽调序';
    return { ok: true, rel: block.rel, content: next, label: `${label} ${block.blockId}`, selectedBlockId: block.blockId };
  }

  if (op === 'duplicate') {
    const state = states.duplicate;
    if (!state || !state.allowed) return { ok: false, reason: state?.reason || '当前区块不可复制' };
    const used = usedIdSet(blocks, usedIds);
    const newId = allocateBlockId({ pageKey: page.pageKey || 'page', type: block.type, usedIds: used });
    if (!newId) return { ok: false, reason: '无法分配新的全局唯一区块 ID（同名 ID 已用尽或超长）' };
    let next;
    try {
      next = duplicateBlock(content, block, { newBlockId: newId });
    } catch (e) {
      return { ok: false, reason: e?.message || '复制区块失败' };
    }
    return { ok: true, rel: block.rel, content: next, label: `复制区块 ${block.blockId} → ${newId}`, selectedBlockId: newId, newBlockId: newId };
  }

  if (op === 'delete') {
    const state = states.delete;
    if (!state || !state.allowed) return { ok: false, reason: state?.reason || '当前区块不可删除' };
    let next;
    try {
      next = deleteBlock(content, block);
    } catch (e) {
      return { ok: false, reason: e?.message || '删除区块失败' };
    }
    const parent = block.parentId ? blocks.find((b) => b.blockId === block.parentId && b.rel === block.rel) : null;
    return { ok: true, rel: block.rel, content: next, label: `删除区块 ${block.blockId}`, selectedBlockId: parent ? parent.blockId : null };
  }

  if (op === 'toggle-hidden') {
    const state = states.hide;
    if (!state || !state.allowed) return { ok: false, reason: state?.reason || '当前区块不可切换显隐' };
    const currentlyHidden = hiddenStateOf(content, block);
    const nextHidden = hidden === undefined ? !currentlyHidden : Boolean(hidden);
    let next;
    try {
      next = setHidden(content, block, nextHidden);
    } catch (e) {
      return { ok: false, reason: e?.message || '修改显隐失败' };
    }
    return {
      ok: true, rel: block.rel, content: next,
      label: nextHidden ? `隐藏区块 ${block.blockId}` : `显示区块 ${block.blockId}`,
      selectedBlockId: block.blockId, hidden: nextHidden,
    };
  }

  return { ok: false, reason: `不支持的区块操作：${op}` };
}

function planInsertBlock({ presetId, blocks = [], files = {}, page = {}, usedIds, targetBlockId }) {
  const preset = BLOCK_PRESETS.find((item) => item.id === presetId) || null;
  if (!preset) return { ok: false, reason: '未知的区块预设（仅支持内置静态预设）' };
  const pageRel = page?.rel || '';
  const pageFile = files[pageRel];
  if (!pageFile || typeof pageFile.content !== 'string') {
    return { ok: false, reason: '未找到当前页面文件，无法插入区块' };
  }
  const used = usedIdSet(blocks, usedIds);
  const newId = allocateBlockId({ pageKey: page.pageKey || 'page', type: preset.type, usedIds: used });
  if (!newId) return { ok: false, reason: '无法分配新的全局唯一区块 ID（同名 ID 已用尽或超长）' };
  const fragment = preset.build({ blockId: newId });
  let anchor = null;
  if (targetBlockId) {
    const cand = blocks.find((b) => b.blockId === targetBlockId && b.rel === pageRel);
    if (cand && !cand.inExpression && !cand.nested) anchor = cand;
  }
  if (!anchor) {
    const pageBlocks = blocks
      .filter((b) => b.rel === pageRel && !b.inExpression && !b.nested)
      .sort((a, b) => a.start - b.start);
    anchor = pageBlocks[pageBlocks.length - 1] || null;
  }
  const content = pageFile.content;
  const eol = detectEol(content);
  let next;
  if (anchor) {
    next = insertBlockAfter(content, anchor, fragment, { eol });
  } else {
    const parsed = parseSource(content);
    const baseEl = (parsed.root.children || []).find((el) => el.lower === 'base') || null;
    const closePos = baseEl ? baseEl.closeStart : content.length;
    const normalized = normalizeEol(fragment.trim(), eol);
    next = `${content.slice(0, closePos)}  ${normalized}${eol}${content.slice(closePos)}`;
  }
  return {
    ok: true, rel: pageRel, content: next,
    label: `插入区块 ${preset.label}（${newId}）`,
    selectedBlockId: newId, newBlockId: newId,
  };
}

/* ------------------------------------------------------------------ */
/* 字段 / 绑定 / 图片 / 令牌 / 区块样式 编辑计划                        */
/* ------------------------------------------------------------------ */

export function planFieldEdit({ block, fieldKey, value, files = {} } = {}) {
  if (!block) return { ok: false, reason: '未选择区块' };
  const file = files[block.rel];
  if (!file || typeof file.content !== 'string') return { ok: false, reason: `未找到文件：${block.rel}` };
  const field = (block.fields || []).find((item) => item.key === fieldKey) || null;
  if (!field) return { ok: false, reason: `未找到字段：${fieldKey}` };
  if (!field.editable) return { ok: false, reason: describeFieldReason(field.reason) };
  let next;
  try {
    next = replaceFieldText(file.content, field, String(value ?? ''));
  } catch (e) {
    return { ok: false, reason: e?.message || '字段写入失败' };
  }
  return { ok: true, rel: block.rel, content: next, label: `编辑字段 ${fieldKey}` };
}

export function planBindEdit({ key, value, files = {} } = {}) {
  const bindKey = String(key || '');
  if (!SITE_BIND_KEYS.has(bindKey)) {
    return { ok: false, reason: `站点信息字段 ${bindKey} 不在白名单内（仅允许 title/description/author/brand/footer/email/github）` };
  }
  const parsed = parseSiteData(files);
  if (!parsed.ok) return { ok: false, reason: parsed.error };
  const data = { ...parsed.data, [bindKey]: String(value ?? '') };
  const content = `${JSON.stringify(data, null, 2)}\n`;
  return {
    ok: true,
    rel: parsed.rel,
    content,
    label: `修改站点信息 ${bindKey}`,
    siteData: data,
  };
}

function ownerBlockIdOfElement(el) {
  let p = el?.parent;
  while (p && !p.isRoot) {
    if (p.attrs && Object.prototype.hasOwnProperty.call(p.attrs, 'data-sf-block')) {
      return getAttrValue(p, 'data-sf-block');
    }
    p = p.parent;
  }
  return null;
}

/** 在源码中定位某区块下的 data-sf-image 元素（按文档顺序，与 contract 解析出的 images 顺序一致） */
export function findBlockImageElements(content, blockId) {
  if (!blockId) return [];
  const parsed = parseSource(String(content ?? ''));
  const out = [];
  for (const el of parsed.elements) {
    if (!el.attrs || !Object.prototype.hasOwnProperty.call(el.attrs, 'data-sf-image')) continue;
    if (ownerBlockIdOfElement(el) === blockId) out.push(el);
  }
  return out;
}

export function planImageEdit({ block, index = 0, src, alt, files = {} } = {}) {
  if (!block) return { ok: false, reason: '未选择区块' };
  const file = files[block.rel];
  if (!file || typeof file.content !== 'string') return { ok: false, reason: `未找到文件：${block.rel}` };
  const image = (block.images || [])[index];
  if (!image) return { ok: false, reason: '未找到图片字段' };
  if (!image.editable) return { ok: false, reason: describeImageReason(image.reason) };
  const patch = {};
  if (src !== undefined) {
    const nextSrc = String(src ?? '').trim();
    if (!nextSrc || !nextSrc.startsWith('/') || nextSrc.startsWith('//') || nextSrc.includes('\\')
      || /[\u0000-\u001f\u007f]/.test(nextSrc) || /[{}]/.test(nextSrc)) {
      return { ok: false, reason: '图片地址必须是站点内绝对路径（以 / 开头，例如 /img/photo.png）' };
    }
    patch.src = nextSrc;
  }
  if (alt !== undefined) {
    const nextAlt = String(alt ?? '');
    if (/[\u0000-\u001f\u007f]/.test(nextAlt) || /[{}]/.test(nextAlt)) {
      return { ok: false, reason: 'alt 文本包含非法字符' };
    }
    patch.alt = nextAlt;
  }
  if (!Object.keys(patch).length) return { ok: false, reason: '没有可应用的图片修改' };
  const elements = findBlockImageElements(file.content, block.blockId);
  const target = elements[index];
  if (!target) return { ok: false, reason: '未在源码中定位到对应图片元素' };
  let next;
  try {
    next = setImageAttributes(file.content, { start: target.start }, patch);
  } catch (e) {
    return { ok: false, reason: e?.message || '图片修改失败' };
  }
  return { ok: true, rel: block.rel, content: next, label: `编辑图片（${patch.src ?? image.src ?? ''}）` };
}

export function planTokenEdit({ mode, name, value, files = {} } = {}) {
  const rel = findTokenFileRel(files);
  const file = files[rel];
  if (!file || typeof file.content !== 'string') return { ok: false, reason: `未找到主题令牌文件：${rel}` };
  const result = setTokenValue(file.content, mode, name, value);
  if (!result.ok) return { ok: false, reason: result.message || '令牌值不合法', code: result.code };
  return {
    ok: true, rel, content: result.css,
    label: `修改主题令牌 ${name}（${mode === 'dark' ? '深色' : '浅色'}）`,
  };
}

export function planBlockStyleEdit({ blockId, updates = {}, files = {} } = {}) {
  const rel = findManagedCssRel(files);
  const file = files[rel];
  if (!file || typeof file.content !== 'string') return { ok: false, reason: `未找到托管样式文件：${rel}` };
  const result = setBlockStyles(file.content, blockId, updates);
  if (!result.ok) return { ok: false, reason: result.message || '区块样式写入失败', code: result.code };
  const changedProp = Object.keys(updates)[0] || '';
  return {
    ok: true, rel, content: result.css, rules: result.rules,
    label: `修改区块样式 ${blockId}${changedProp ? `（${changedProp}）` : ''}`,
  };
}

/* ------------------------------------------------------------------ */
/* 保存前校验 / 保存 payload / 结果合并                                */
/* ------------------------------------------------------------------ */

/** 保存前校验当前工作区内容；返回 { ok, errors, dirtyRels } */
export function validateWorkspace({ files = {}, page, brandFile } = {}) {
  void page;
  const errors = [];
  const warnings = [];
  const brandRel = brandFile || findBrandRel(files);
  const astroFiles = [];
  for (const rel of Object.keys(files)) {
    const file = files[rel];
    if (!file || typeof file.content !== 'string') continue;
    const isAstro = file.kind === 'astro' || /\.astro$/i.test(rel);
    const isCss = file.kind === 'css' || /\.css$/i.test(rel);
    const isBrand = file.kind === 'brand' || /(^|\/)site\.json$/i.test(rel);
    if (isAstro) {
      const parsed = parseSource(file.content);
      for (const err of parsed.errors || []) {
        errors.push({ rel, code: err.code || 'PARSE_ERROR', message: `${rel}：${err.message || '源码解析失败'}` });
      }
      if (file.originalFrontmatterRaw !== undefined) {
        const fm = parsed.frontmatter;
        const rawNow = fm ? fm.raw : '';
        if (rawNow !== file.originalFrontmatterRaw) {
          errors.push({ rel, code: 'FRONTMATTER_LOCKED', message: `${rel}：frontmatter 区只读，必须与打开时逐字节一致（请恢复原 frontmatter）` });
        }
      }
      let contractParsed;
      try {
        contractParsed = parseContractSource(rel, file.content, { brandFile: brandRel });
      } catch (e) {
        errors.push({ rel, code: 'PARSE_ERROR', message: `${rel}：契约解析失败（${e?.message || '未知错误'}）` });
        contractParsed = null;
      }
      if (contractParsed) {
        for (const err of contractParsed.errors || []) {
          errors.push({ rel, code: err.code || 'CONTRACT_INVALID', message: `${rel}：${err.message || '契约校验失败'}` });
        }
        // 同一文件内重复区块 ID 也必须在客户端保存前校验中检出（不仅跨文件）
        for (const dupId of contractParsed.duplicateIds || []) {
          errors.push({
            rel, code: 'BLOCK_ID_DUPLICATE', blockId: dupId, files: [rel],
            message: `${rel}：区块 ID 在文件内重复：${dupId}（同一文件内每个区块 ID 只能出现一次）`,
          });
        }
      }
      astroFiles.push({ rel, content: file.content });
    } else if (isCss) {
      const balance = checkCssBalance(file.content);
      if (!balance.ok) {
        errors.push({ rel, code: 'CSS_INVALID', message: `${rel}：${balance.errors[0]?.message || 'CSS 结构不完整'}` });
      }
      if (file.managed || /sf-custom\.css$/i.test(rel)) {
        const sections = parseManagedSections(file.content);
        if (!sections.ok) {
          errors.push({ rel, code: 'MANAGED_CSS_BROKEN', message: `${rel}：${sections.errors[0]?.message || 'sf-custom.css 托管段损坏'}` });
        } else if (sections.sections.blocks) {
          const extracted = extractBlockRules(sections.sections.blocks.content);
          if (!extracted.ok) {
            errors.push({ rel, code: 'MANAGED_CSS_INVALID', message: `${rel}：${extracted.errors[0]?.message || 'sf:blocks 段不合法'}` });
          }
        }
      }
    } else if (isBrand) {
      if (file.readOnly) continue;
      let data;
      try {
        data = JSON.parse(file.content);
      } catch {
        errors.push({ rel, code: 'INVALID_BRAND', message: `${rel}：站点信息不是合法 JSON` });
        data = undefined;
      }
      if (data !== undefined) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          errors.push({ rel, code: 'INVALID_BRAND', message: `${rel}：站点信息必须是 JSON 对象` });
        } else if (Array.isArray(file.originalBrandKeys)) {
          for (const key of Object.keys(data)) {
            if (!file.originalBrandKeys.includes(key)) {
              errors.push({ rel, code: 'INVALID_BRAND', message: `${rel}：站点信息不允许新增字段 ${key}` });
            }
          }
          for (const key of file.originalBrandKeys) {
            if (!(key in data)) {
              errors.push({ rel, code: 'INVALID_BRAND', message: `${rel}：站点信息不允许删除字段 ${key}` });
            }
          }
          for (const key of ['nav', 'about']) {
            if (key in data) {
              // 结构化字段不应被改成非数组（writeBrand 语义）
              if (!Array.isArray(data[key])) {
                errors.push({ rel, code: 'INVALID_BRAND', message: `${rel}：${key} 必须为数组` });
              }
            }
          }
        }
      }
    }
  }
  if (astroFiles.length) {
    let duplicates = [];
    try {
      duplicates = findDuplicateBlockIds(astroFiles, { brandFile: brandRel });
    } catch { duplicates = []; }
    for (const dup of duplicates) {
      errors.push({
        code: 'BLOCK_ID_DUPLICATE', blockId: dup.blockId, files: dup.files,
        message: `区块 ID 在工作区重复：${dup.blockId}（${dup.files.join('、')}）`,
      });
    }
  }
  return { ok: errors.length === 0, errors, warnings, dirtyRels: computeDirtyRels(files) };
}

/** 组装保存请求（仅变更文件；baseline 取打开时/上次保存后的 {sha256,size}；新建文件 baseline:null） */
export function buildSavePayload({ files = {}, dirtyRels = [], lockId, requestId, mode = 'normal', note } = {}) {
  const rels = (Array.isArray(dirtyRels) ? dirtyRels : []).filter((rel) => files[rel]);
  if (!rels.length) return null;
  const items = rels.map((rel) => {
    const file = files[rel];
    const baseline = file.baseline && typeof file.baseline.sha256 === 'string'
      ? { sha256: file.baseline.sha256, size: Number.isFinite(file.baseline.size) ? file.baseline.size : 0 }
      : null;
    return { rel, content: file.content, baseline };
  });
  const payload = { requestId: String(requestId || ''), lockId: String(lockId || ''), files: items };
  if (mode && mode !== 'normal') payload.mode = mode;
  if (note) payload.note = String(note).slice(0, 500);
  return payload;
}

/** 保存成功后用服务端返回的基线更新文件表 */
export function mergeSaveResult(files, result) {
  const next = { ...files };
  const list = Array.isArray(result?.files) ? result.files : [];
  for (const item of list) {
    if (!item || !item.rel || !files[item.rel]) continue;
    const old = files[item.rel];
    if (item.exists) {
      next[item.rel] = {
        ...old,
        exists: true,
        baseline: { sha256: item.sha256, size: Number.isFinite(item.size) ? item.size : 0 },
        sha256: item.sha256,
        size: Number.isFinite(item.size) ? item.size : 0,
        mtimeMs: Number.isFinite(item.mtimeMs) ? item.mtimeMs : old.mtimeMs,
        bom: old.bom,
      };
    } else {
      next[item.rel] = { ...old, exists: false, baseline: null, sha256: null, size: 0 };
    }
  }
  return next;
}

const CONFLICT_REASON_LABELS = {
  modified: '文件已被外部修改',
  deleted: '磁盘上的文件已被删除',
  created: '磁盘上已存在同名文件',
};

const SAVE_ERROR_TABLE = {
  CONFLICT: {
    title: '保存被拒绝：文件冲突（409 CONFLICT）',
    message: '磁盘上的文件在你编辑期间发生了变化，本次保存未写入任何文件，你的本地修改已保留。',
    hint: '请保留本地修改，稍后刷新页面重新加载最新内容后再决定如何处理（完整的冲突处理选项将在下一阶段提供）。',
    keepLocal: true, retryable: true,
  },
  SITE_BUSY: {
    title: '站点正在执行任务（409 SITE_BUSY）',
    message: '站点有构建 / 预览等任务正在占用，暂时无法保存。',
    hint: '本地修改已保留；请等待任务结束后再保存。',
    keepLocal: true, retryable: true,
  },
  LOCK_LOST: {
    title: '编辑锁已失效（409 LOCK_LOST）',
    message: '写锁已过期或被其它会话接管，本次保存被拒绝。',
    hint: '本地修改已保留；请重新获取写锁后再保存。',
    keepLocal: true, retryable: true,
  },
  FRONTMATTER_LOCKED: {
    title: 'frontmatter 不可修改（409 FRONTMATTER_LOCKED）',
    message: '文件的 frontmatter 区必须保持逐字节不变，本次保存被拒绝。',
    hint: '请恢复 frontmatter 的原始内容后重试。',
    keepLocal: true, retryable: true,
  },
  BLOCK_ID_DUPLICATE: {
    title: '区块 ID 重复（409 BLOCK_ID_DUPLICATE）',
    message: '保存后站点中将出现重复的 data-sf-block ID，本次保存被拒绝。',
    hint: '请修改重复的区块 ID（保证全站唯一）后重试。',
    keepLocal: true, retryable: true,
  },
  MANAGED_CSS_BROKEN: {
    title: '托管 CSS 损坏（409 MANAGED_CSS_BROKEN）',
    message: 'sf-custom.css 的 sf:base / sf:blocks / sf:theme 托管段标记被破坏，无法保存。',
    hint: '请恢复托管段标记（可在源码面板修复）后重试。',
    keepLocal: true, retryable: true,
  },
  MANAGED_CSS_INVALID: {
    title: 'sf:blocks 段不合法（409 MANAGED_CSS_INVALID）',
    message: 'sf-custom.css 的 sf:blocks 段包含不允许的选择器、属性或值。',
    hint: '仅允许 `[data-sf-block="<id>"] { … }` 与白名单属性/安全值；请修正后重试。',
    keepLocal: true, retryable: true,
  },
  CSS_INVALID: {
    title: 'CSS 校验失败（400 CSS_INVALID）',
    message: 'CSS 文件括号/字符串不配对或内容不合法，本次保存被拒绝。',
    hint: '请修复 CSS 语法后重试。',
    keepLocal: true, retryable: true,
  },
  INVALID_BRAND: {
    title: '站点信息不合法（400 INVALID_BRAND）',
    message: 'site.json 不是合法 JSON，或包含不允许的字段变化。',
    hint: '请修正站点信息后重试。',
    keepLocal: true, retryable: true,
  },
  BRAND_CORRUPT: {
    title: '站点信息文件损坏（409 BRAND_CORRUPT）',
    message: '磁盘上的站点信息文件无法解析，已拒绝保存。',
    hint: '请检查 src/data/site.json 后重试。',
    keepLocal: true, retryable: true,
  },
  INVALID_BASELINE: {
    title: '基线信息不合法（400 INVALID_BASELINE）',
    message: '保存请求缺少合法的 baseline（sha256/size）或新建文件未标记 baseline: null。',
    hint: '请重新打开页面后再保存。',
    keepLocal: true, retryable: false,
  },
  INVALID_FILES: {
    title: '保存请求不合法（400 INVALID_FILES）',
    message: '没有可保存的文件列表，或文件条目格式不正确。',
    hint: '请检查修改内容后重试。',
    keepLocal: true, retryable: false,
  },
  INVALID_REQUEST_ID: {
    title: '请求标识不合法（400 INVALID_REQUEST_ID）',
    message: '保存请求的 requestId 不合法。',
    hint: '请重试保存。',
    keepLocal: true, retryable: true,
  },
  FILE_TOO_LARGE: {
    title: '文件超过大小上限（413 FILE_TOO_LARGE）',
    message: '修改后的文件超过该类型的大小上限，无法保存。',
    hint: '请缩减内容后重试。',
    keepLocal: true, retryable: true,
  },
  PAYLOAD_TOO_LARGE: {
    title: '保存内容过大（413 PAYLOAD_TOO_LARGE）',
    message: '单次保存请求体超过 2MB 上限。',
    hint: '请分批减少修改后重试。',
    keepLocal: true, retryable: true,
  },
  SESSION_INVALID: {
    title: '编辑会话已失效（401 SESSION_INVALID）',
    message: '本地服务的会话令牌无效或已过期。',
    hint: '请刷新页面后重试；未保存的本地修改会丢失，建议先复制重要内容。',
    keepLocal: true, retryable: false,
  },
  NETWORK: {
    title: '无法连接本地服务',
    message: '保存请求没有到达 SiteForge 服务（网络/进程不可用）。',
    hint: '本地修改已保留；请确认 SiteForge 窗口仍在运行后重试。',
    keepLocal: true, retryable: true,
  },
  FORBIDDEN: {
    title: '没有写入权限（403）',
    message: '服务端拒绝了本次保存（路径不在白名单、只读层级或权限不足）。',
    hint: '请检查当前站点支持层级与可编辑文件范围。',
    keepLocal: true, retryable: false,
  },
  BAD_REQUEST: {
    title: '保存请求被拒绝（400）',
    message: '服务端认为保存请求的参数或内容不合法。',
    hint: '请检查修改内容后重试。',
    keepLocal: true, retryable: true,
  },
};

/** 将保存/锁/校验错误映射为用户可读信息（保留本地修改语义） */
export function describeSaveError(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status || 0);
  const details = error?.details && typeof error.details === 'object' ? error.details : null;
  let info = SAVE_ERROR_TABLE[code] || null;
  if (!info) {
    if (status === 401) info = SAVE_ERROR_TABLE.SESSION_INVALID;
    else if (status === 403) info = SAVE_ERROR_TABLE.FORBIDDEN;
    else if (status === 413) info = SAVE_ERROR_TABLE.FILE_TOO_LARGE;
    else if (status === 409) info = SAVE_ERROR_TABLE.CONFLICT;
    else if (status === 400) info = SAVE_ERROR_TABLE.BAD_REQUEST;
    else if (status === 0) info = SAVE_ERROR_TABLE.NETWORK;
    else info = {
      title: status ? `保存失败（HTTP ${status}）` : '保存失败',
      message: error?.message ? `服务端返回错误：${error.message}` : '保存请求失败。',
      hint: '本地修改已保留，请稍后重试。',
      keepLocal: true, retryable: true,
    };
  }
  const conflicts = code === 'CONFLICT' || info === SAVE_ERROR_TABLE.CONFLICT
    ? (Array.isArray(details?.conflicts) ? details.conflicts : []).map((c) => ({
      rel: String(c?.rel || ''),
      reason: String(c?.reason || ''),
      reasonLabel: CONFLICT_REASON_LABELS[c?.reason] || String(c?.reason || '已变化'),
    }))
    : [];
  return {
    code: code || (status ? `HTTP_${status}` : 'UNKNOWN'),
    status,
    title: info.title,
    message: info.message,
    hint: info.hint,
    detail: error?.message || '',
    keepLocal: info.keepLocal !== false,
    retryable: info.retryable !== false,
    conflict: conflicts.length > 0 || info === SAVE_ERROR_TABLE.CONFLICT,
    conflicts,
    details,
  };
}

export function generateRequestId(random = Math.random, now = Date.now) {
  const a = Math.floor(random() * 0xffffffff).toString(36);
  const b = Math.floor(random() * 0xffffffff).toString(36);
  return `pe-${Number(now()).toString(36)}-${a}${b}`.slice(0, 120);
}

/* ------------------------------------------------------------------ */
/* 写锁客户端（10s 心跳 / 只读 / 丢失状态机）                            */
/* ------------------------------------------------------------------ */

export const DEFAULT_HEARTBEAT_MS = 10 * 1000;

/**
 * 创建写锁客户端（纯状态机，可注入 api / 定时器 / 时钟；不访问 DOM）。
 * state.status: 'idle' | 'acquiring' | 'held' | 'readonly' | 'lost' | 'released' | 'error'
 */
export function createLockClient(options = {}) {
  const {
    api, siteId, clientId, tabId = '', holderLabel = '',
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    setIntervalFn = (fn, ms) => setInterval(fn, ms),
    clearIntervalFn = (id) => clearInterval(id),
    onState = null,
    isPaused = null,
  } = options;
  let state = {
    status: 'idle', role: 'read', lockId: '', holder: null, expiresAt: null,
    reason: '', error: '', heartbeatIntervalMs: heartbeatMs, heartbeatFailures: 0,
  };
  let timer = null;
  let disposed = false;
  let heartbeatInFlight = false;

  function emit() {
    if (typeof onState !== 'function') return;
    try { onState({ ...state }); } catch { /* 通知失败不影响状态机 */ }
  }
  function patch(next) {
    state = { ...state, ...next };
    emit();
    return { ...state };
  }
  function stopTimer() {
    if (timer !== null && timer !== undefined) {
      try { clearIntervalFn(timer); } catch { /* ignore */ }
      timer = null;
    }
  }
  function startTimer() {
    stopTimer();
    if (disposed) return;
    const ms = Number(state.heartbeatIntervalMs) > 0 ? Number(state.heartbeatIntervalMs) : heartbeatMs;
    timer = setIntervalFn(() => { heartbeat(); }, ms);
  }

  async function acquire() {
    if (disposed) return { ...state };
    patch({ status: 'acquiring', reason: '', error: '' });
    try {
      const res = await api.lock(siteId, { op: 'acquire', clientId, tabId, holderLabel });
      if (disposed) return { ...state };
      if (res && res.granted && res.lockId) {
        const interval = Number(res.heartbeatIntervalMs) > 0 ? Number(res.heartbeatIntervalMs) : heartbeatMs;
        const next = patch({
          status: 'held', role: 'write', lockId: String(res.lockId),
          holder: res.holder || null, expiresAt: res.expiresAt || null,
          reason: '', error: '', heartbeatIntervalMs: interval, heartbeatFailures: 0,
        });
        startTimer();
        return next;
      }
      stopTimer();
      return patch({
        status: 'readonly', role: 'read', lockId: '',
        holder: res?.holder || null, expiresAt: res?.expiresAt || null,
        reason: res?.reason || 'LOCK_HELD', error: '',
      });
    } catch (e) {
      if (disposed) return { ...state };
      stopTimer();
      return patch({
        status: 'error', role: 'read', lockId: '', holder: null, expiresAt: null,
        reason: e?.code || 'LOCK_ERROR', error: e?.message || '获取写锁失败',
      });
    }
  }

  async function heartbeat() {
    if (disposed || state.status !== 'held' || !state.lockId) return { ...state };
    // 离线（仅草稿）期间暂停心跳网络请求：不增加失败计数、不误判丢失；恢复在线后由调用方补发心跳。
    if (typeof isPaused === 'function') {
      try { if (isPaused()) return { ...state }; } catch { /* ignore */ }
    }
    if (heartbeatInFlight) return { ...state };
    heartbeatInFlight = true;
    const lockId = state.lockId;
    try {
      const res = await api.lock(siteId, { op: 'heartbeat', clientId, tabId, lockId });
      if (disposed) return { ...state };
      if (res && res.granted) {
        return patch({
          status: 'held', role: 'write', lockId: String(res.lockId || lockId),
          holder: res.holder || state.holder, expiresAt: res.expiresAt || state.expiresAt,
          reason: '', error: '', heartbeatFailures: 0,
        });
      }
      stopTimer();
      return patch({
        status: 'lost', role: 'read', lockId: '',
        holder: res?.holder || null, expiresAt: res?.expiresAt || null,
        reason: res?.reason || 'taken_over', error: '',
      });
    } catch (e) {
      if (disposed) return { ...state };
      const failures = state.heartbeatFailures + 1;
      if (e?.code === 'LOCK_LOST') {
        stopTimer();
        return patch({
          status: 'lost', role: 'read', lockId: '', reason: 'LOCK_LOST',
          error: e?.message || '', heartbeatFailures: failures,
        });
      }
      if (failures >= 3) {
        stopTimer();
        return patch({
          status: 'lost', role: 'read', lockId: '', reason: 'HEARTBEAT_FAILED',
          error: e?.message || '心跳连续失败', heartbeatFailures: failures,
        });
      }
      return patch({ heartbeatFailures: failures, error: e?.message || '心跳失败，正在重试' });
    } finally {
      heartbeatInFlight = false;
    }
  }

  /** 被其他会话接管/只读：记录失去写锁与当前持有者（不自动抢占） */
  function applyLost({ reason = 'taken_over', holder = null, expiresAt = null, error = '' } = {}) {
    stopTimer();
    return patch({
      status: 'lost', role: 'read', lockId: '',
      holder: holder || state.holder || null,
      expiresAt: expiresAt || null,
      reason, error,
    });
  }

  /** 显式接管写锁（用户确认后调用）：takeover 成功 → held（新 lockId + 心跳）；被拒 → readonly */
  async function takeover() {
    if (disposed) return { ...state };
    patch({ status: 'acquiring', reason: '', error: '' });
    try {
      const res = await api.lock(siteId, { op: 'takeover', clientId, tabId, holderLabel });
      if (disposed) return { ...state };
      if (res && res.granted && res.lockId) {
        const interval = Number(res.heartbeatIntervalMs) > 0 ? Number(res.heartbeatIntervalMs) : heartbeatMs;
        const next = patch({
          status: 'held', role: 'write', lockId: String(res.lockId),
          holder: res.holder || { clientId, tabId, holderLabel },
          expiresAt: res.expiresAt || null,
          reason: '', error: '', heartbeatIntervalMs: interval, heartbeatFailures: 0,
        });
        startTimer();
        return next;
      }
      stopTimer();
      return patch({
        status: 'readonly', role: 'read', lockId: '',
        holder: res?.holder || state.holder || null, expiresAt: res?.expiresAt || null,
        reason: res?.reason || 'LOCK_HELD', error: '',
      });
    } catch (e) {
      if (disposed) return { ...state };
      stopTimer();
      return patch({
        status: 'error', role: 'read', lockId: '', holder: null, expiresAt: null,
        reason: e?.code || 'LOCK_ERROR', error: e?.message || '接管写锁失败',
      });
    }
  }

  async function release() {
    stopTimer();
    const lockId = state.lockId;
    if (lockId) {
      try {
        await api.lock(siteId, { op: 'release', clientId, tabId, lockId });
      } catch { /* 释放失败由 TTL 兜底 */ }
    }
    if (disposed) return { ...state };
    return patch({ status: 'released', role: 'read', lockId: '', holder: null, expiresAt: null, reason: '', error: '' });
  }

  /** 保存返回 LOCK_LOST 等场景：立即停止心跳并标记丢失（保留本地修改由调用方处理） */
  function invalidate(reason = 'LOCK_LOST', error = '') {
    stopTimer();
    return patch({ status: 'lost', role: 'read', lockId: '', reason, error });
  }

  function destroy() {
    disposed = true;
    stopTimer();
    heartbeatInFlight = false;
  }

  return {
    acquire,
    heartbeat,
    takeover,
    applyLost,
    release,
    invalidate,
    destroy,
    getState: () => ({ ...state }),
    isHeld: () => state.status === 'held' && Boolean(state.lockId),
    isDisposed: () => disposed,
  };
}

export default {
  BLOCK_PRESETS,
  filesFromOpenResponse,
  submittedFileHash,
  computeDirtyRels,
  snapshotContents,
  restoreContents,
  findBrandRel,
  findTokenFileRel,
  findManagedCssRel,
  parseSiteData,
  orderedBlockRels,
  collectWorkspaceBlocks,
  hiddenStateOf,
  explainBlockOps,
  describeFieldReason,
  describeImageReason,
  planBlockOp,
  planFieldEdit,
  planBindEdit,
  findBlockImageElements,
  planImageEdit,
  planTokenEdit,
  planBlockStyleEdit,
  validateWorkspace,
  buildSavePayload,
  mergeSaveResult,
  describeSaveError,
  generateRequestId,
  DEFAULT_HEARTBEAT_MS,
  createLockClient,
};
