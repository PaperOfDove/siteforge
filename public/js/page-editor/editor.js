/**
 * 页面编辑器 · Phase 2A 最小只读外壳。
 *
 * 仅做只读展示：调用 Phase 1 的 overview / pages 接口，展示当前站点、支持层级、能力提示与页面 / 布局清单。
 * 不实现可视化编辑、属性面板、骨架画布、草稿与保存（Phase 2B 及以后）。
 * 模块导入时不访问 DOM / window / document；仅在 mount() 调用后操作传入的 root 与注入依赖。
 */
import { icon } from '../icons.js';
import { pageEditorApi } from './api.js';
import { createPwaClient, PWA_UPDATE_NOTICE, PWA_REGISTER_FAILED_NOTICE } from './pwa-client.js';

export const EDITOR_STYLE_HREF = '/js/page-editor/editor.css';
export const EDITOR_STYLE_ATTR = 'data-page-editor-style';
export const EDITOR_CONCEPT = '页面编辑器';

export const CAPABILITY_DEFS = [
  { key: 'blockEditing', label: '区块可视化' },
  { key: 'source', label: '源码编辑' },
  { key: 'css', label: 'CSS 编辑' },
  { key: 'tokens', label: '主题令牌' },
  { key: 'preview', label: '真实预览' },
  { key: 'templates', label: '模板应用' },
  { key: 'siteInfo', label: '站点信息' },
];

export const KIND_LABELS = {
  page: '页面',
  layout: '共享布局',
  'page-type': '页面类型',
  component: '组件',
  other: '其他',
};
export const KIND_ORDER = ['page', 'layout', 'page-type', 'component'];

export const OP_LABELS = {
  select: '选中',
  style: '样式',
  hide: '显隐',
  duplicate: '复制',
  delete: '删除',
  reorder: '调序',
  replace: '替换',
};

/* ------------------------------------------------------------------ */
/* 纯视图模型辅助（可在 Node 单测中直接测试）                            */
/* ------------------------------------------------------------------ */

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function capabilityStates(capabilities) {
  const caps = capabilities && typeof capabilities === 'object' ? capabilities : {};
  return CAPABILITY_DEFS.map((def) => ({ key: def.key, label: def.label, enabled: Boolean(caps[def.key]) }));
}

export function normalizeBlockEntry(block) {
  const source = block && typeof block === 'object' ? block : {};
  return {
    blockId: String(source.blockId ?? ''),
    type: String(source.type ?? ''),
    required: Boolean(source.required),
    replaceable: Boolean(source.replaceable),
    protected: source.protected === undefined ? Boolean(source.required) : Boolean(source.protected),
    protectedReasons: Array.isArray(source.protectedReasons) ? source.protectedReasons.map(String) : [],
    inExpression: Boolean(source.inExpression),
    nested: Boolean(source.nested),
    hideable: source.hideable === undefined ? true : Boolean(source.hideable),
    duplicate: Boolean(source.duplicate),
    group: source.group ?? null,
    parentId: source.parentId ?? null,
    allowedOps: Array.isArray(source.allowedOps) ? source.allowedOps.map(String) : [],
    fields: Array.isArray(source.fields) ? source.fields : [],
    binds: Array.isArray(source.binds) ? source.binds : [],
    images: Array.isArray(source.images) ? source.images : [],
  };
}

export function normalizePageEntry(page) {
  const source = page && typeof page === 'object' ? page : {};
  return {
    id: String(source.id ?? ''),
    pageKey: String(source.pageKey ?? ''),
    title: String(source.title ?? source.rel ?? '未命名页面'),
    kind: String(source.kind ?? 'page'),
    rel: String(source.rel ?? ''),
    files: Array.isArray(source.files) ? source.files.map(String) : [],
    shared: Boolean(source.shared),
    impact: String(source.impact ?? (source.shared ? 'site' : 'page')),
    blockEditing: Boolean(source.blockEditing),
    contract: source.contract ?? null,
    hasMarker: source.hasMarker === undefined ? Boolean(source.contract) : Boolean(source.hasMarker),
    siteImport: Boolean(source.siteImport),
    blocks: Array.isArray(source.blocks) ? source.blocks.map(normalizeBlockEntry) : [],
    warnings: Array.isArray(source.warnings) ? source.warnings : [],
  };
}

/** 把 overview / pages 响应规整为视图模型（纯函数） */
export function normalizeOverviewModel(overview, pagesResponse) {
  const info = overview && typeof overview === 'object' ? overview : {};
  const rawPages = Array.isArray(pagesResponse?.pages)
    ? pagesResponse.pages
    : (Array.isArray(info.pages) ? info.pages : []);
  const pages = rawPages.map(normalizePageEntry);
  return {
    site: info.site && typeof info.site === 'object' ? { id: String(info.site.id ?? ''), name: String(info.site.name ?? '') } : null,
    level: String(info.level || info.supportLevel || ''),
    supportLevel: String(info.supportLevel || info.level || ''),
    label: String(info.label || ''),
    reason: String(info.reason || ''),
    readOnly: Boolean(info.readOnly),
    projectType: String(info.projectType || ''),
    projectTypeLabel: String(info.projectTypeLabel || info.projectType || ''),
    contract: info.contract || null,
    templateVersion: Number.isFinite(Number(info.templateVersion)) ? Number(info.templateVersion) : 0,
    contractEligible: Boolean(info.contractEligible),
    contractReasons: Array.isArray(info.contractReasons) ? info.contractReasons.map(String) : [],
    capabilities: info.capabilities && typeof info.capabilities === 'object' ? info.capabilities : {},
    warnings: Array.isArray(info.warnings) ? info.warnings : [],
    duplicateBlockIds: Array.isArray(info.duplicateBlockIds) ? info.duplicateBlockIds.map(String) : [],
    pages,
    pageCount: pages.length,
  };
}

export function summarizeGroups(pages) {
  const list = Array.isArray(pages) ? pages : [];
  const groups = KIND_ORDER
    .map((kind) => ({ kind, label: KIND_LABELS[kind], items: list.filter((page) => page.kind === kind) }))
    .filter((group) => group.items.length > 0);
  const other = list.filter((page) => !KIND_ORDER.includes(page.kind));
  if (other.length) groups.push({ kind: 'other', label: KIND_LABELS.other, items: other });
  return groups;
}

/* ------------------------------------------------------------------ */
/* 只读界面渲染                                                        */
/* ------------------------------------------------------------------ */

export const EDITABLE_LEVELS = ['L1', 'L1-old', 'L2a', 'L2b'];

/** 层级能力说明（Phase 2B-2）：L1 / L1-old / L2a / L2b 可进入编辑工作区；L3 只读说明；L4 不支持 */
export function editorLevelInfo(overview) {
  const level = String(overview?.level || overview?.supportLevel || '');
  const editable = EDITABLE_LEVELS.includes(level) && overview?.readOnly !== true;
  if (editable) {
    if (level === 'L1') return { level, editable: true, chipLabel: '可编辑 · L1', modeNote: '区块可视化 + 源码/CSS 编辑' };
    if (level === 'L1-old') return { level, editable: true, chipLabel: '可编辑 · L1-old（源码 / CSS）', modeNote: '旧版内置模板：仅源码与 CSS/令牌编辑（不提供区块可视化）' };
    if (level === 'L2a') return { level, editable: true, chipLabel: '可编辑 · L2a（源码 / CSS）', modeNote: '其他 Astro 项目：源码/CSS 编辑；仅带 sf-contract 且满足契约条件的文件可区块可视化编辑' };
    return { level, editable: true, chipLabel: '可编辑 · L2b（源码 / CSS）', modeNote: '静态 HTML 项目：仅源码与 CSS/令牌编辑（不提供区块可视化）' };
  }
  if (level === 'L3') return { level, editable: false, chipLabel: '只读模式', modeNote: 'L3 项目仅提供只读说明与页面清单，不开放文件写入' };
  if (level === 'L4') return { level, editable: false, chipLabel: '只读模式（不支持）', modeNote: 'L4 项目不受支持，仅展示只读信息' };
  return { level, editable: false, chipLabel: '只读模式', modeNote: '当前层级仅提供只读清单与能力限制' };
}

/** 可进入编辑工作区的层级：L1 / L1-old / L2a / L2b（非只读）；L3/L4 保持只读 */
export function isEditableLevel(overview) {
  return Boolean(overview) && editorLevelInfo(overview).editable;
}

function renderHero(iconFn, { loading = false, allowRefresh = true, editable = false, level = 'L1' } = {}) {
  const info = editorLevelInfo({ level, readOnly: false });
  const refresh = allowRefresh
    ? `<button type="button" class="btn btn-sm" data-pe-action="refresh" ${loading ? 'disabled' : ''} title="重新读取站点概览与页面清单">${iconFn('refresh', 14)} ${loading ? '刷新中…' : '刷新'}</button>`
    : '';
  const modeChip = editable
    ? `<span class="chip ok" title="${esc(info.modeNote)}">${iconFn('edit', 12)} ${esc(info.chipLabel)}</span>`
    : `<span class="chip accent" title="${esc(info.modeNote)}">${iconFn('lock', 12)} ${esc(info.chipLabel)}</span>`;
  const eyebrow = editable ? 'PAGE EDITOR · 编辑工作区' : 'PAGE EDITOR · 只读概览';
  const subtitle = editable
    ? `选择页面后点击「打开编辑」：持写锁编辑、显式保存（本地草稿自动保存，可恢复）；支持源码/CSS 编辑、冲突处理、版本历史与回滚。${esc(info.modeNote)}。不会自动构建或部署；真实预览与模板应用在后续阶段开放。`
    : `查看当前站点、支持层级、能力范围与页面 / 布局清单。${esc(info.modeNote)}；完整降级编辑仅覆盖 L1-old / L2a / L2b 的源码/CSS 流程。`;
  return `<header class="card pe-hero">
    <div class="pe-hero-main">
      <div class="pe-eyebrow">${iconFn('layout', 14)} ${eyebrow}</div>
      <h2 class="pe-title">${EDITOR_CONCEPT}</h2>
      <p class="pe-sub">${subtitle}</p>
    </div>
    <div class="pe-hero-actions">
      ${modeChip}
      ${refresh}
    </div>
  </header>`;
}

function renderEmptyState(iconFn) {
  return `<div class="empty pe-state">
    <div class="pe-empty-mark" aria-hidden="true">${iconFn('layout', 26)}</div>
    <h3>尚未选择站点</h3>
    <p>页面编辑器需要一个 SiteForge 站点。请先选择或创建一个站点，再回到这里查看页面与布局清单。</p>
    <div class="empty-actions">
      <button type="button" class="btn btn-primary" data-pe-action="switch-site">${iconFn('folderOpen', 15)} 选择 / 切换站点</button>
      <a class="btn" href="#/dashboard">前往工作台</a>
    </div>
  </div>`;
}

function renderErrorState(error, iconFn) {
  const message = error?.message || '加载失败，请稍后重试';
  const code = error?.code ? String(error.code) : '';
  return `<div class="card pe-error" role="alert">
    <div class="pe-error-head">${iconFn('alert', 18)}<h3>页面编辑器加载失败</h3></div>
    <p>${esc(message)}</p>
    ${code ? `<p class="mono faint small">错误码：${esc(code)}</p>` : ''}
    <div class="pe-error-actions">
      <button type="button" class="btn btn-primary" data-pe-action="retry">${iconFn('refresh', 14)} 重试</button>
      <button type="button" class="btn" data-pe-action="switch-site">切换站点</button>
      <a class="btn btn-ghost" href="#/dashboard">前往工作台</a>
    </div>
  </div>`;
}

function renderLoadingState() {
  return `<div class="empty pe-state" role="status" aria-live="polite">
    <span class="spinner" aria-hidden="true"></span>
    <p>正在读取站点概览与页面清单…</p>
  </div>`;
}

function renderOverview(overview, iconFn, editable = false) {
  const level = overview.level || overview.supportLevel || '';
  const label = overview.label || '';
  const caps = capabilityStates(overview.capabilities);
  const warnings = Array.isArray(overview.warnings) ? overview.warnings : [];
  const contractReasons = Array.isArray(overview.contractReasons) ? overview.contractReasons : [];
  const dupIds = Array.isArray(overview.duplicateBlockIds) ? overview.duplicateBlockIds : [];
  const levelClass = level === 'L1' ? 'ok' : level === 'L4' ? 'danger' : (level === 'L3' || level === 'L1-old') ? 'warn' : '';
  const siteName = overview.site?.name || '（未命名站点）';
  const siteId = overview.site?.id || '';
  return `<section class="card pe-overview" aria-labelledby="pe-overview-title">
    <div class="pe-section-head">
      <h3 id="pe-overview-title" class="pe-section-title">${iconFn('shield', 16)} 站点与支持层级</h3>
      <span class="chip ${levelClass}">${esc(level || '未知层级')}${label ? ` · ${esc(label)}` : ''}</span>
    </div>
    <dl class="pe-meta-grid">
      <div><dt>站点</dt><dd><strong>${esc(siteName)}</strong> <span class="mono faint small">${esc(siteId)}</span></dd></div>
      <div><dt>项目类型</dt><dd><span class="chip">${esc(overview.projectType || 'unknown')}</span><span>${esc(overview.projectTypeLabel || '')}</span></dd></div>
      <div><dt>标记契约</dt><dd>${overview.contract
        ? `<span class="chip ok">${esc(overview.contract)}</span>`
        : '<span class="chip warn">未检测到 sf-contract@1</span>'}${overview.templateVersion
        ? `<span class="chip">模板 v${esc(overview.templateVersion)}</span>`
        : ''}</dd></div>
      <div><dt>写入范围</dt><dd>${overview.readOnly
        ? '<span class="chip warn">只读</span><span>不读写站点文件</span>'
        : editable
          ? '<span class="chip ok">可编辑</span><span>L1 模板 v2：打开页面后持写锁编辑并显式保存</span>'
          : '<span class="chip">仅查看</span><span>当前层级暂不开放编辑工作区</span>'}</dd></div>
    </dl>
    ${overview.reason ? `<p class="pe-reason">${iconFn('info', 14)}<span>${esc(overview.reason)}</span></p>` : ''}
    ${contractReasons.length ? `<p class="pe-reason">${iconFn('info', 14)}<span>未满足契约条件：<span class="mono">${esc(contractReasons.join('、'))}</span></span></p>` : ''}
    <div class="pe-caps" role="list" aria-label="能力提示">
      ${caps.map((item) => `<span class="chip ${item.enabled ? 'ok' : 'pe-chip-off'}" role="listitem" title="${item.enabled ? '当前站点可用' : '当前站点 / 层级暂不可用'}">${iconFn(item.enabled ? 'check' : 'x', 12)} ${esc(item.label)}${item.enabled ? '' : '（未开放）'}</span>`).join('')}
    </div>
    ${dupIds.length ? `<ul class="pe-warning-list" aria-label="区块 ID 冲突">${dupIds.map((id) => `<li>${iconFn('alert', 14)}<span>区块 ID 在全站重复：<span class="mono">${esc(id)}</span>；重复 ID 禁止样式写入 / 模板替换</span></li>`).join('')}</ul>` : ''}
    ${warnings.length ? `<ul class="pe-warning-list" aria-label="站点提醒">${warnings.map((warning) => `<li>${iconFn('alert', 14)}<span>${esc(warning?.message || warning?.code || '提醒')}${warning?.code ? ` <span class="mono faint">(${esc(warning.code)})</span>` : ''}</span></li>`).join('')}</ul>` : ''}
  </section>`;
}

function renderBlockRow(block, iconFn) {
  const entry = normalizeBlockEntry(block);
  const flags = [];
  if (entry.protected) {
    const reasons = entry.protectedReasons.length ? entry.protectedReasons.join('、') : '受保护';
    flags.push(`<span class="chip warn" title="受保护原因：${esc(reasons)}">受保护</span>`);
  }
  if (entry.replaceable) flags.push('<span class="chip ok">可替换</span>');
  if (entry.inExpression) flags.push('<span class="chip">表达式内</span>');
  if (entry.nested) flags.push('<span class="chip">嵌套</span>');
  if (entry.hideable === false) flags.push('<span class="chip">禁止隐藏</span>');
  if (entry.duplicate) flags.push('<span class="chip danger">重复 ID</span>');
  const counts = [];
  if (entry.fields.length) counts.push(`字段 ${entry.fields.length}`);
  if (entry.binds.length) counts.push(`绑定 ${entry.binds.length}`);
  if (entry.images.length) counts.push(`图片 ${entry.images.length}`);
  const ops = entry.allowedOps.length ? entry.allowedOps.map((op) => OP_LABELS[op] || op).join(' · ') : '无';
  return `<li class="pe-block-row">
    <span class="pe-block-id">${esc(entry.blockId)}</span>
    <span class="chip">${esc(entry.type || '未声明类型')}</span>
    ${flags.join('')}
    ${counts.length ? `<span class="chip">${esc(counts.join(' · '))}</span>` : ''}
    <span class="pe-block-ops" title="契约允许的操作">${esc(ops)}</span>
  </li>`;
}

function renderWarnings(warnings, iconFn, label) {
  if (!warnings || !warnings.length) return '';
  return `<ul class="pe-warning-list pe-page-warnings" aria-label="${esc(label)}">${warnings.map((warning) => `<li>${iconFn('alert', 14)}<span>${esc(warning?.message || warning?.code || '提醒')}</span></li>`).join('')}</ul>`;
}

function renderPageCard(page, iconFn, options = {}) {
  const kindLabel = KIND_LABELS[page.kind] || page.kind || '页面';
  const relText = page.rel || page.files.join(' → ') || '（未知路径）';
  const chips = [`<span class="chip">${esc(kindLabel)}</span>`];
  if (page.shared || page.impact === 'site') {
    chips.push(`<span class="chip warn" title="共享布局或页面类型：修改将影响全站">${iconFn('globe', 12)} 影响全站</span>`);
  } else {
    chips.push('<span class="chip">仅当前页</span>');
  }
  chips.push(page.blockEditing
    ? '<span class="chip ok">可区块编辑</span>'
    : '<span class="chip">仅源码 / CSS</span>');
  if (page.siteImport) chips.push('<span class="chip teal" title="frontmatter 从品牌文件导入 site">siteImport</span>');
  if (page.contract) chips.push(`<span class="chip">${esc(page.contract)}</span>`);
  const blocksHtml = page.blocks.length
    ? `<details class="pe-blocks">
        <summary>查看区块与契约标记（${page.blocks.length}）</summary>
        <ul class="pe-block-list">${page.blocks.map((block) => renderBlockRow(block, iconFn)).join('')}</ul>
      </details>`
    : '';
  const filesHtml = page.kind === 'page-type' && page.files.length
    ? `<p class="pe-files">涉及文件：${page.files.map((rel) => `<span class="mono">${esc(rel)}</span>`).join('、')}</p>`
    : '';
  const canOpen = Boolean(options.editable);
  const openHtml = canOpen
    ? `<div class="pe-page-actions"><button type="button" class="btn btn-sm btn-primary" data-pe-open-page="${esc(page.id)}" title="${page.blockEditing ? '打开页面进入编辑工作区（申请写锁；含区块可视化）' : '打开页面进入源码/CSS 编辑工作区（申请写锁）'}">${iconFn('edit', 14)} 打开编辑</button></div>`
    : '';
  return `<article class="card pe-page" data-page-id="${esc(page.id)}">
    <div class="pe-page-head">
      <div class="pe-page-title-wrap">
        <h4 class="pe-page-title">${esc(page.title)}</h4>
        <code class="pe-rel">${esc(relText)}</code>
      </div>
      <div class="pe-page-side">
        <div class="pe-page-chips">${chips.join('')}</div>
        ${openHtml}
      </div>
    </div>
    ${filesHtml}
    <div class="pe-page-stats">
      <span>区块 <strong>${page.blocks.length}</strong></span>
      ${page.warnings.length ? `<span class="pe-warn-count">提醒 <strong>${page.warnings.length}</strong></span>` : ''}
    </div>
    ${blocksHtml}
    ${renderWarnings(page.warnings, iconFn, `${page.title} 的提醒`)}
  </article>`;
}

function renderPagesSection(pages, iconFn, options = {}) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) {
    return `<section class="pe-pages" aria-labelledby="pe-pages-title">
      <div class="pe-section-head">
        <h3 id="pe-pages-title" class="pe-section-title">${iconFn('list', 16)} 页面与布局 <span class="chip">0</span></h3>
      </div>
      <div class="empty pe-state">
        <div class="pe-empty-mark" aria-hidden="true">${iconFn('file', 24)}</div>
        <h3>没有发现页面</h3>
        <p>该站点未扫描到可展示的页面或布局文件。</p>
      </div>
    </section>`;
  }
  const groups = summarizeGroups(list);
  return `<section class="pe-pages" aria-labelledby="pe-pages-title">
    <div class="pe-section-head">
      <h3 id="pe-pages-title" class="pe-section-title">${iconFn('list', 16)} 页面与布局 <span class="chip">${list.length}</span></h3>
      <span class="small muted">${options.editable ? '点击页面「打开编辑」进入工作区（申请写锁；显式保存；区块可视化仅对带契约的页面可用）' : '只读清单 · 当前层级不开放编辑工作区'}</span>
    </div>
    ${groups.map((group) => `<div class="pe-group">
      <h4 class="pe-group-title">${esc(group.label)} <span class="chip">${group.items.length}</span></h4>
      ${group.items.map((page) => renderPageCard(page, iconFn, options)).join('')}
    </div>`).join('')}
  </section>`;
}

function renderFooterNote(iconFn, editable = false) {
  const text = editable
    ? 'Phase 2B-2：L1 / L1-old / L2a / L2b 支持打开页面编辑：IndexedDB 草稿与离开保护、事件流监听、写锁恢复与接管、完整冲突处理、快照历史/回滚与源码/CSS 降级编辑；显式保存不自动构建或部署。真实预览/模板应用在后续阶段，PWA 离线在 Phase 5 提供。'
    : 'L3 仅提供只读说明；L4 项目不受支持。L1-old / L2a / L2b 可打开页面进行源码/CSS（及契约允许的 L2a 区块）编辑。';
  return `<div class="pe-footer-note">${iconFn('info', 14)}<span>${text}</span></div>`;
}

/**
 * model: { status: 'loading'|'ready'|'empty'|'error', loading, overview, pages, error }
 * 返回完整只读外壳 HTML（纯函数，可在 Node 中测试）。
 */
export function renderEditorMarkup(model, helpers = {}) {
  const iconFn = typeof helpers.icon === 'function' ? helpers.icon : icon;
  const current = model && typeof model === 'object' ? model : { status: 'loading' };
  if (current.status === 'empty') {
    return `<div class="pe-shell" data-pe-root>${renderHero(iconFn, { loading: false, allowRefresh: false, editable: false })}${renderEmptyState(iconFn)}</div>`;
  }
  if (current.status === 'error') {
    return `<div class="pe-shell" data-pe-root>${renderHero(iconFn, { loading: false, editable: false })}${renderErrorState(current.error, iconFn)}</div>`;
  }
  if (current.status === 'loading' || !current.overview) {
    return `<div class="pe-shell" data-pe-root>${renderHero(iconFn, { loading: true, editable: false })}${renderLoadingState()}</div>`;
  }
  const pages = (Array.isArray(current.pages) ? current.pages : []).map(normalizePageEntry);
  const editable = isEditableLevel(current.overview);
  return `<div class="pe-shell" data-pe-root aria-busy="${current.loading ? 'true' : 'false'}">
    ${renderHero(iconFn, { loading: Boolean(current.loading), editable, level: String(current.overview?.level || current.overview?.supportLevel || '') })}
    <p class="pe-sr-only" role="status" aria-live="polite">已加载 ${pages.length} 个页面与布局</p>
    ${renderOverview(current.overview, iconFn, editable)}
    ${renderPagesSection(pages, iconFn, { editable })}
    ${renderFooterNote(iconFn, editable)}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 样式注入（仅 mount 时）                                             */
/* ------------------------------------------------------------------ */

export function ensureEditorStyles(doc) {
  if (!doc || !doc.head) return null;
  if (doc.querySelector(`link[${EDITOR_STYLE_ATTR}]`)) return null;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = EDITOR_STYLE_HREF;
  link.setAttribute(EDITOR_STYLE_ATTR, '1');
  doc.head.appendChild(link);
  return link;
}

/* ------------------------------------------------------------------ */
/* 挂载 / 卸载                                                         */
/* ------------------------------------------------------------------ */

export function mount(root, state, route, deps = {}) {
  const doc = deps.document || (typeof document !== 'undefined' ? document : null);
  const win = deps.window || (typeof window !== 'undefined' ? window : null);
  const api = deps.api || pageEditorApi;
  if (!root || !doc) return { destroy() {}, reload() {}, getModel: () => null };

  ensureEditorStyles(doc);

  let currentState = state || null;
  let disposed = false;
  let seq = 0;
  let requestController = null;
  let lastLoadedSiteId = '';
  let model = {
    status: 'loading', loading: true, siteId: currentState?.site?.id || '',
    overview: null, pages: [], error: null,
  };
  let workspace = null;
  let openSeq = 0;
  let openLoading = false;
  let pwaNoticeEl = null;
  let pwaReloadHandler = null;
  let pwaDismissHandler = null;
  const clientId = makeClientToken('peweb-');
  const tabId = makeClientToken('tab-');

  function removePwaNotice() {
    try {
      if (pwaNoticeEl) {
        if (pwaReloadHandler) pwaNoticeEl.querySelector?.('[data-pe-pwa-reload]')?.removeEventListener?.('click', pwaReloadHandler);
        if (pwaDismissHandler) pwaNoticeEl.querySelector?.('[data-pe-pwa-dismiss]')?.removeEventListener?.('click', pwaDismissHandler);
        if (pwaNoticeEl.parentNode && typeof pwaNoticeEl.parentNode.removeChild === 'function') pwaNoticeEl.parentNode.removeChild(pwaNoticeEl);
        else pwaNoticeEl.remove?.();
      }
    } catch { /* ignore */ }
    pwaNoticeEl = null;
    pwaReloadHandler = null;
    pwaDismissHandler = null;
  }

  function showPwaNotice(notice) {
    if (disposed || !doc || typeof doc.createElement !== 'function') return;
    const host = doc.body && typeof doc.body.appendChild === 'function' ? doc.body : null;
    if (!host) return;
    removePwaNotice();
    const el = doc.createElement('div');
    el.className = 'pe-pwa-notice';
    el.setAttribute('data-pe-pwa-notice', String(notice?.type || 'info'));
    el.setAttribute('role', notice?.type === 'error' ? 'alert' : 'status');
    const text = doc.createElement('span');
    text.textContent = String(notice?.message || PWA_UPDATE_NOTICE);
    el.appendChild(text);
    if (notice?.type === 'update') {
      const reloadBtn = doc.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.setAttribute('data-pe-pwa-reload', '1');
      reloadBtn.textContent = '重新载入';
      pwaReloadHandler = () => { try { pwaClient.reloadPage(); } catch { /* ignore */ } };
      reloadBtn.addEventListener?.('click', pwaReloadHandler);
      el.appendChild(reloadBtn);
    }
    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.setAttribute('data-pe-pwa-dismiss', '1');
    dismissBtn.textContent = '关闭';
    pwaDismissHandler = () => { removePwaNotice(); };
    dismissBtn.addEventListener?.('click', pwaDismissHandler);
    el.appendChild(dismissBtn);
    host.appendChild(el);
    pwaNoticeEl = el;
  }

  // Phase 5B：仅在进入页面编辑器后启动 PWA 客户端（动态注入 manifest link、在线时注册 /sw.js、安全更新提示；不修改 index.html）
  const pwaClient = createPwaClient({
    doc,
    win,
    onNotice: (notice) => {
      if (!notice) return;
      if (notice.type === 'error') showPwaNotice({ type: 'error', message: `${PWA_REGISTER_FAILED_NOTICE}${notice.message || ''}` });
      else showPwaNotice(notice);
    },
  });
  try { pwaClient.start(); } catch { /* PWA 不可用不影响编辑器 */ }

  function makeClientToken(prefix) {
    try {
      const cryptoObj = win && win.crypto;
      if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
        const arr = new Uint8Array(8);
        cryptoObj.getRandomValues(arr);
        return prefix + Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch { /* ignore */ }
    return prefix + Math.random().toString(36).slice(2, 12);
  }

  function collectUsedIds() {
    const used = new Set();
    for (const page of model.pages || []) {
      for (const block of page.blocks || []) if (block?.blockId) used.add(block.blockId);
    }
    return used;
  }

  function currentSiteId() {
    return String(currentState?.site?.id || '');
  }

  function render() {
    if (disposed || workspace || openLoading) return;
    root.innerHTML = renderEditorMarkup(model);
  }

  async function load({ rescan = false } = {}) {
    if (disposed) return;
    const siteId = currentSiteId();
    if (!siteId) {
      seq += 1;
      try { requestController?.abort(); } catch { /* ignore */ }
      model = { status: 'empty', loading: false, siteId: '', overview: null, pages: [], error: null };
      render();
      return;
    }
    const token = ++seq;
    try { requestController?.abort(); } catch { /* ignore */ }
    requestController = new AbortController();
    const signal = requestController.signal;
    model = { ...model, status: model.overview ? 'ready' : 'loading', loading: true, siteId, error: null };
    render();
    try {
      const [overview, pagesResponse] = await Promise.all([
        api.overview(siteId, { signal }),
        api.pages(siteId, { rescan, signal }),
      ]);
      if (disposed || token !== seq) return;
      if (!overview || overview.ok !== true) throw new Error('站点概览响应异常');
      if (!pagesResponse || pagesResponse.ok !== true) throw new Error('页面清单响应异常');
      const viewModel = normalizeOverviewModel(overview, pagesResponse);
      const mergedOverview = {
        ...overview,
        site: overview.site || viewModel.site,
        level: viewModel.level,
        supportLevel: viewModel.supportLevel,
        label: viewModel.label,
        contractReasons: viewModel.contractReasons,
        duplicateBlockIds: viewModel.duplicateBlockIds,
        warnings: viewModel.warnings,
      };
      lastLoadedSiteId = siteId;
      model = {
        status: 'ready',
        loading: false,
        siteId,
        overview: mergedOverview,
        pages: viewModel.pages,
        loadedAt: Date.now(),
        error: null,
      };
      render();
    } catch (error) {
      if (error?.name === 'AbortError' || disposed || token !== seq) return;
      model = {
        ...model,
        status: 'error',
        loading: false,
        error: { message: error?.message || '加载失败', code: error?.code || '' },
      };
      render();
    }
  }

  /* ------------------------- 打开页面 → 编辑工作区 ------------------------- */

  function renderOpeningShell(pageEntry) {
    root.innerHTML = `<div class="pe-shell" data-pe-root>
      ${renderHero(icon, { loading: false, allowRefresh: false, editable: isEditableLevel(model.overview), level: String(model.overview?.level || model.overview?.supportLevel || '') })}
      <div class="empty pe-state" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        <p>正在打开页面：${esc(pageEntry.title || pageEntry.id)}…</p>
      </div>
    </div>`;
  }

  function renderOpenError(pageEntry, error) {
    const code = error?.code ? String(error.code) : '';
    root.innerHTML = `<div class="pe-shell" data-pe-root>
      ${renderHero(icon, { loading: false, allowRefresh: false, editable: isEditableLevel(model.overview), level: String(model.overview?.level || model.overview?.supportLevel || '') })}
      <div class="card pe-error" role="alert">
        <div class="pe-error-head">${icon('alert', 18)}<h3>打开页面失败</h3></div>
        <p>${esc(error?.message || '无法打开页面')}</p>
        ${code ? `<p class="mono faint small">错误码：${esc(code)}</p>` : ''}
        <div class="pe-error-actions">
          <button type="button" class="btn btn-primary" data-pe-action="retry-open" data-page-id="${esc(pageEntry.id)}">重试</button>
          <button type="button" class="btn" data-pe-action="back-to-list">返回页面列表</button>
          <button type="button" class="btn btn-ghost" data-pe-action="switch-site">切换站点</button>
        </div>
      </div>
    </div>`;
  }

  async function openPage(pageEntry) {
    if (disposed || !pageEntry || workspace) return;
    const siteId = currentSiteId();
    if (!siteId) return;
    if (!isEditableLevel(model.overview)) return;
    const token = ++openSeq;
    openLoading = true;
    renderOpeningShell(pageEntry);
    try {
      const [openResponse, stateRes] = await Promise.all([
        api.openPage(siteId, pageEntry.id),
        typeof api.state === 'function' ? api.state(siteId, { clientId, tabId }).catch(() => null) : Promise.resolve(null),
      ]);
      if (disposed || token !== openSeq) return;
      if (!openResponse || openResponse.ok !== true) throw new Error('页面打开响应异常');
      const overview = {
        ...(model.overview || {}),
        task: stateRes?.task || model.overview?.task || null,
      };
      const mod = await import('./workspace.js');
      if (disposed || token !== openSeq) return;
      openLoading = false;
      workspace = mod.mountWorkspace({
        root, doc, win, api, siteId, clientId, tabId, pageEntry,
        openResponse, overview, usedIds: collectUsedIds(),
        onClose: () => {
          workspace = null;
          openSeq += 1;
          render();
        },
      });
    } catch (error) {
      if (disposed || token !== openSeq) return;
      openLoading = false;
      renderOpenError(pageEntry, error);
    }
  }

  function onClick(event) {
    if (workspace) return;
    const openButton = event?.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-pe-open-page]')
      : null;
    if (openButton && root.contains(openButton)) {
      event.preventDefault();
      const pageId = openButton.getAttribute('data-pe-open-page');
      const pageEntry = (model.pages || []).find((page) => page.id === pageId);
      if (pageEntry) openPage(pageEntry);
      return;
    }
    const target = event?.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-pe-action]')
      : null;
    if (!target || !root.contains(target)) return;
    const action = target.getAttribute('data-pe-action');
    if (action === 'retry') {
      event.preventDefault();
      load();
    } else if (action === 'refresh') {
      event.preventDefault();
      if (model.loading) return;
      load({ rescan: true });
    } else if (action === 'switch-site') {
      event.preventDefault();
      const slot = doc.getElementById('site-switcher-slot');
      if (slot && typeof slot.click === 'function') slot.click();
      else if (win && win.location) win.location.hash = '#/dashboard';
    } else if (action === 'retry-open') {
      event.preventDefault();
      const pageId = target.getAttribute('data-page-id');
      const pageEntry = (model.pages || []).find((page) => page.id === pageId);
      if (pageEntry) openPage(pageEntry);
    } else if (action === 'back-to-list') {
      event.preventDefault();
      openSeq += 1;
      render();
    }
  }

  function onBoot(event) {
    if (disposed) return;
    const detail = event?.detail;
    if (detail && typeof detail === 'object') currentState = { ...(currentState || {}), ...detail };
    if (workspace || openLoading) return;
    const siteId = currentSiteId();
    if (!siteId) {
      if (model.status !== 'empty') load();
      return;
    }
    if (siteId !== lastLoadedSiteId || model.status === 'empty' || model.status === 'error') load();
  }

  root.addEventListener('click', onClick);
  if (win && typeof win.addEventListener === 'function') win.addEventListener('sf:boot', onBoot);
  render();
  load();

  return {
    destroy() {
      if (disposed) return;
      disposed = true;
      seq += 1;
      openSeq += 1;
      openLoading = false;
      if (workspace) {
        try { workspace.destroy(); } catch { /* ignore */ }
        workspace = null;
      }
      try { pwaClient.destroy(); } catch { /* ignore */ }
      removePwaNotice();
      try { requestController?.abort(); } catch { /* ignore */ }
      root.removeEventListener('click', onClick);
      if (win && typeof win.removeEventListener === 'function') win.removeEventListener('sf:boot', onBoot);
      if (root.querySelector && root.querySelector('.pe-shell, .pe-ws')) root.innerHTML = '';
    },
    reload() { return load({ rescan: true }); },
    getModel() { return model; },
    getSiteId() { return currentSiteId(); },
  };
}

export default {
  EDITOR_STYLE_HREF,
  EDITOR_CONCEPT,
  CAPABILITY_DEFS,
  KIND_LABELS,
  KIND_ORDER,
  OP_LABELS,
  esc,
  capabilityStates,
  normalizeBlockEntry,
  normalizePageEntry,
  normalizeOverviewModel,
  summarizeGroups,
  renderEditorMarkup,
  ensureEditorStyles,
  isEditableLevel,
  mount,
};
