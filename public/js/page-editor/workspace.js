/**
 * 页面编辑器 · Phase 2B-1 可编辑工作区（DOM 控制器）。
 *
 * 打开页面（page/open）→ 申请并心跳持有写锁 → 结构大纲/同源沙箱画布/属性与源码面板 →
 * 撤销重做（history.js）→ 显式保存（save，带 lockId/requestId/baseline）→ 更新基线与脏状态。
 * 无脚本沙箱画布：iframe sandbox="allow-same-origin" 加载 /page-editor/canvas.html，
 * 父页面通过 contentDocument 写入清洗后的骨架 HTML/CSS（不使用 document.write），
 * 点击映射、选中高亮覆盖层、视口切换与 hidden 规则均由父页面完成。
 * 本模块仅在浏览器中由 editor.js 动态导入；顶层不访问 DOM。
 */
import { icon } from '../icons.js';
import {
  BLOCK_STYLE_FIELDS, TOKEN_NAMES, parseTokenDeclarations, readBlockStyles,
} from './style-model.js';
import { buildCanvasSkeleton, CANVAS_SHELL_PATH } from './canvas-skeleton.js';
import {
  BLOCK_PRESETS, filesFromOpenResponse, computeDirtyRels, snapshotContents, restoreContents,
  parseSiteData, collectWorkspaceBlocks, explainBlockOps, describeFieldReason, describeImageReason,
  planBlockOp, planFieldEdit, planBindEdit, planImageEdit, planTokenEdit, planBlockStyleEdit,
  validateWorkspace, buildSavePayload, mergeSaveResult, describeSaveError, generateRequestId,
  submittedFileHash,
  createLockClient, hiddenStateOf,
} from './workspace-model.js';
import { createHistory } from './history.js';
import { findFrontmatterSpan, unescapeHtmlText } from './source-model.js';
import { createDraftStore, createIndexedDbAdapter, createMemoryAdapter } from './drafts.js';
import { unifiedDiff, diffSummary } from './diff.js';
import {
  buildDraftFiles, buildDraftMeta, prepareDraftRestore, summarizeDraftRestore,
  buildConflictEntries, attachDiskContents, buildConflictDiff, planUseDisk, planManualMergeRebase,
  planOverwritePayload, conflictCopyInput, describeConflictResolution,
  createEventStreamClient, interpretServerEvent,
  decideLockReconcile,
  buildSnapshotListModel, summarizeSnapshotFiles, buildRollbackPlanSummary, buildRollbackPayload,
  summarizeRollbackResult, canDeleteSnapshot, pickSaveRequestId, deriveStatusModel,
  formatSnapshotTime, snapshotFileList,
} from './reliability.js';
import {
  buildPreviewPayload, previewAttemptKey, pickPreviewRequestId, describePreviewError,
  previewBlockReason, derivePreviewProgress, buildPreviewResultModel, buildPreviewListModel,
  createPreviewJobPoller, openPreviewWindow, copyPreviewText,
  PREVIEW_POLL_INTERVAL_MS,
} from './preview-ui.js';
import {
  TEMPLATE_COPYRIGHT_NOTICE, TEMPLATE_SCOPE_LABELS, TEMPLATE_SCOPE_SHORT, TEMPLATE_IMPORT_LIMITS,
  normalizeTemplateList, normalizeTemplateDetail, normalizeTemplateWarnings,
  templateScopeOptions, defaultTemplateScope, templateApplyDisabledReason,
  buildTemplatePlanPayload, normalizeTemplatePlan, buildTemplateApplyExpected,
  pickTemplateApplyRequestId, buildTemplateApplyPayload, normalizeTemplateApplyResult,
  validateLocalTemplateSelection, buildTemplateImportRequest, checkTemplateImportJsonSize,
  buildTemplateImportPreflight, buildTemplateImportResult,
  buildTemplatePreviewDoc, buildTemplateDetailModel, describeTemplateError,
  bytesToBase64, formatTemplateBytes,
  TEMPLATE_LEVEL_UNSUPPORTED_CODE, templateLevelUnsupportedReason,
} from './templates-ui.js';
import { createOfflineCacheStore } from './offline-cache.js';

export const VIEWPORTS = [
  { id: 'desktop', label: '桌面', width: '100%' },
  { id: 'tablet', label: '平板', width: '768px' },
  { id: 'phone', label: '手机', width: '390px' },
];

export const DRAFT_DEBOUNCE_MS = 1500;
export const PANEL_TABS = ['props', 'source', 'tokens', 'preview', 'templates', 'history'];

const FIELD_LABELS = {
  'section-head-more': '区块链接文字（字段）',
  'posts-title': '列表页标题',
  'about-title': '关于页标题',
  'notfound-eyebrow': '404 眉题',
  'notfound-title': '404 标题',
};
const BIND_LABELS = {
  title: '站点标题（site.title）',
  description: '站点简介（site.description）',
  author: '作者（site.author）',
  brand: '品牌名（site.brand）',
  footer: '页脚（site.footer）',
  email: '邮箱（site.email）',
  github: 'GitHub（site.github）',
};
const BIND_REASON_TEXT = {
  'content-not-expression': '内容不是 {site.<key>} 单一表达式，不可绑定编辑',
  'key-mismatch': '绑定 key 与表达式中的 site 字段不一致',
  'key-not-allowed': 'key 不在站点信息白名单内',
};
const OP_LABELS = {
  style: '区块样式', hide: '显隐', 'move-up': '上移', 'move-down': '下移', 'reorder-to': '拖拽调序',
  duplicate: '复制', delete: '删除', 'insert-after': '在其后插入',
};
const QUICK_STYLE_FIELDS = BLOCK_STYLE_FIELDS;

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeSource(value) {
  return String(value ?? '').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

function lineNumbers(start, count) {
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(String(start + i));
  return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* 保存后回读同步（纯逻辑，可单测）                                     */
/* ------------------------------------------------------------------ */

/**
 * 找出「本次提交内容哈希（含 BOM 规则）≠ 服务端返回 sha256」的文件：
 * 服务端保存时会对 sf-custom.css 做 ensureManagedCss 规范化（补齐/归并/排序/去注释），
 * 这类文件的 sha256 与提交时不同，需要回读服务端规范化后的内容。
 */
export function findRelsNeedingReadback({ files = {}, payload, result } = {}) {
  const resultByRel = new Map();
  for (const item of Array.isArray(result?.files) ? result.files : []) {
    if (item && typeof item.rel === 'string') resultByRel.set(item.rel, item);
  }
  const rels = [];
  for (const sent of Array.isArray(payload?.files) ? payload.files : []) {
    if (!sent || typeof sent.rel !== 'string') continue;
    const item = resultByRel.get(sent.rel);
    if (!item || item.exists === false) continue;
    const file = files[sent.rel];
    const expected = submittedFileHash({ bom: Boolean(file?.bom) }, sent.content);
    if (typeof item.sha256 === 'string' && item.sha256 && item.sha256 !== expected) rels.push(sent.rel);
  }
  return rels;
}

/**
 * 用回读到的服务端文件内容更新本地文件表（仅当本地当前 content 仍等于本次提交内容时，
 * 避免覆盖保存期间用户继续输入的新编辑）；返回 { synced, skipped }。
 */
export function applyReadbackSync({ files = {}, submittedByRel, readFiles = [] } = {}) {
  const submittedMap = submittedByRel instanceof Map
    ? submittedByRel
    : new Map(Object.entries(submittedByRel || {}));
  const synced = [];
  const skipped = [];
  for (const item of Array.isArray(readFiles) ? readFiles : []) {
    if (!item || typeof item.rel !== 'string' || typeof item.content !== 'string') continue;
    const rel = item.rel;
    const file = files[rel];
    if (!file) continue;
    if (!submittedMap.has(rel) || file.content !== submittedMap.get(rel)) {
      // 保存期间本地又改过（或不是本次提交的文件）：保留本地新内容为脏，不回读覆盖
      skipped.push(rel);
      continue;
    }
    const readBaseline = item.baseline && typeof item.baseline.sha256 === 'string'
      ? {
        sha256: item.baseline.sha256,
        size: Number.isFinite(item.baseline.size) ? item.baseline.size : 0,
      }
      : (typeof item.sha256 === 'string' && item.sha256
        ? { sha256: item.sha256, size: Number.isFinite(item.size) ? item.size : 0 }
        : file.baseline);
    const updated = {
      ...file,
      exists: item.exists !== false,
      content: item.content,
      sha256: typeof item.sha256 === 'string' ? item.sha256 : file.sha256,
      size: Number.isFinite(item.size) ? item.size : file.size,
      mtimeMs: Number.isFinite(item.mtimeMs) ? item.mtimeMs : file.mtimeMs,
      bom: item.bom === undefined ? file.bom : Boolean(item.bom),
      eol: item.eol || file.eol,
      baseline: readBaseline,
      frontmatterSpan: item.frontmatterSpan || file.frontmatterSpan,
    };
    if (updated.kind === 'astro' || /\.astro$/i.test(rel)) {
      const fm = findFrontmatterSpan(updated.content);
      updated.originalFrontmatterRaw = fm ? fm.raw : '';
    }
    if (updated.kind === 'brand' || /(^|\/)site\.json$/i.test(rel)) {
      try {
        const data = JSON.parse(updated.content);
        if (data && typeof data === 'object' && !Array.isArray(data)) updated.originalBrandKeys = Object.keys(data);
      } catch { /* 校验阶段报告 */ }
    }
    files[rel] = updated;
    synced.push(rel);
  }
  return { synced, skipped };
}

/**
 * 挂载可编辑工作区。调用方（editor.js）已通过 page/open 取得 openResponse。
 */
export function mountWorkspace(options = {}) {
  const {
    root, doc = document, win = window, api, siteId,
    clientId, tabId = '', pageEntry, openResponse, overview,
    usedIds, onClose, lockTimers, draftStore: draftStoreOption, draftAdapter, timers = {},
    offlineCacheStore: offlineCacheOption,
  } = options;
  if (!root) return { destroy() {}, confirmLeave: () => true };

  const page = openResponse?.page || pageEntry || {};
  const blocksEnabled = page.blockEditing === true;
  const sourceOnly = !blocksEnabled;
  const setTimeoutFn = typeof timers.setTimeoutFn === 'function' ? timers.setTimeoutFn : (fn, ms) => setTimeout(fn, ms);
  const clearTimeoutFn = typeof timers.clearTimeoutFn === 'function' ? timers.clearTimeoutFn : (id) => clearTimeout(id);
  const setIntervalFn = typeof timers.setIntervalFn === 'function' ? timers.setIntervalFn : (fn, ms) => setInterval(fn, ms);
  const clearIntervalFn = typeof timers.clearIntervalFn === 'function' ? timers.clearIntervalFn : (id) => clearInterval(id);
  const draftStore = draftStoreOption || createDraftStore({
    adapter: draftAdapter || (win && win.indexedDB
      ? createIndexedDbAdapter({ factory: win.indexedDB })
      : createMemoryAdapter()),
  });
  // Phase 5B 离线数据缓存（与 drafts 共用 IndexedDB siteforge-page-editor，v2 新增 sessions/pagesIndex）；
  // 无 IndexedDB 环境（Node 单测/隐私模式）自动回退内存适配器，不影响在线编辑与草稿。
  const offlineCache = offlineCacheOption || createOfflineCacheStore({
    indexedDB: win && win.indexedDB ? win.indexedDB : undefined,
  });
  const offlineSiteName = String(overview?.site?.name || overview?.siteName || siteId || '');
  const offlineLevel = String(overview?.level || overview?.supportLevel || '');
  // 站点模板能力（以后端 capabilities.templates 为准；overview 与 page/open 响应均可提供，policy.capabilities 兜底）
  const siteCapabilities = {
    ...(overview?.policy?.capabilities && typeof overview.policy.capabilities === 'object' ? overview.policy.capabilities : {}),
    ...(overview?.capabilities && typeof overview.capabilities === 'object' ? overview.capabilities : {}),
    ...(openResponse?.capabilities && typeof openResponse.capabilities === 'object' ? openResponse.capabilities : {}),
  };
  const templatesCapabilitySupported = siteCapabilities.templates !== false;
  const siteLevel = String(overview?.level || overview?.supportLevel || openResponse?.level || openResponse?.supportLevel || '');

  const state = {
    disposed: false,
    shellMounted: false,
    page,
    pageEntry: pageEntry || {},
    blocksEnabled,
    sourceOnly,
    duplicateBlockIds: openResponse?.duplicateBlockIds || [],
    files: filesFromOpenResponse(openResponse),
    blocks: [],
    rels: [],
    duplicates: [],
    layoutRel: '',
    selectedBlockId: null,
    activeFileRel: '',
    rightTab: blocksEnabled ? 'props' : 'source',
    viewport: 'desktop',
    lock: {
      status: 'acquiring', role: 'read', lockId: '', holder: null, expiresAt: null,
      reason: '', error: '', heartbeatIntervalMs: 10000, heartbeatFailures: 0,
    },
    lockClient: null,
    history: createHistory({ mergeWindowMs: 700 }),
    validation: { ok: true, errors: [], dirtyRels: [] },
    saving: false,
    lastError: null,
    lastSaved: null,
    notice: null,
    task: overview?.task || null,
    taskBusy: Boolean(overview?.task?.busy),
    media: { loaded: false, items: [], error: '' },
    iframeReady: false,
    canvasDoc: null,
    canvasWin: null,
    overlayEl: null,
    canvasError: '',
    sourcePrefix: {},
    frameResetCount: 0,
    leaveApproved: false,
    extraUsedIds: usedIds || null,
    online: typeof win?.navigator?.onLine === 'boolean' ? win.navigator.onLine : true,
    serviceOnline: null,
    reconnectReady: false,
    offlineCache: { ok: null, error: '', savedAt: 0, fileCount: 0, skipped: 0, busy: false },
    draft: {
      ready: false, prompt: null, record: null, saved: false, savedAt: 0, dirty: false,
      saving: false, error: '', lastCopy: null,
    },
    draftTimer: null,
    saveAttempt: null,
    conflict: null,
    events: { client: null, mode: 'disabled', streamOk: false, lastError: '', cursor: 0, external: [], lastEventAt: 0 },
    snapshots: {
      loaded: false, loading: false, error: '', items: [], total: 0, selectedId: '',
      detail: null, detailLoading: false, plan: null, planLoading: false, busy: false,
      diff: null, diffLoading: false, message: '',
    },
    preview: {
      status: 'idle', // idle | submitting | running | success | error | canceled
      jobId: '', requestId: '', pageId: '', submittedAt: 0, submittedDirty: [], submittedFiles: [],
      logs: [], seq: 0, total: 0, job: null, poller: null, attempt: null,
      canceling: false, cancelError: '', openError: '', copyMessage: '',
      result: null, error: null, logExpanded: false,
      previews: { loaded: false, loading: false, error: '', items: [], retention: null },
    },
    templates: {
      loaded: false, loading: false, error: '', items: [], builtinCount: 0, importedCount: 0,
      siteCompatible: null, siteIncompatibleReason: '', templatesSupported: null,
      thumbnails: {}, selectedKey: '', notice: { type: '', message: '' },
      detail: { key: '', loading: false, error: null, data: null, previewDoc: '' },
      importState: { busy: false, phase: 'idle', fileName: '', kind: '', sizeText: '', preflight: null, warnings: [], errors: [], error: null, message: '' },
      deleteState: { busyKey: '', error: null },
      apply: {
        templateKey: '', scope: '', pageId: '', planning: false, plan: null, planError: null,
        applying: false, error: null, result: null, dirtyGuard: null, attempt: null, message: '',
      },
    },
    reconciling: false, lastWakeAt: 0, eventClient: null,
  };
  // 本地导入待确认 payload（含 base64）只保存在内存闭包，不写入 state/日志/草稿/本地存储
  let pendingTemplateImport = null;

  /* ----------------------------- 模型刷新 ----------------------------- */

  function refreshModel() {
    const result = collectWorkspaceBlocks({
      page: state.page,
      files: state.files,
      duplicateBlockIds: state.duplicateBlockIds || [],
    });
    state.blocks = result.blocks;
    state.rels = result.rels;
    state.layoutRel = result.layoutRel;
    state.duplicates = result.duplicates;
    const brand = parseSiteData(state.files);
    state.siteData = brand.ok ? brand.data : {};
    if (!state.selectedBlockId || !state.blocks.some((b) => b.blockId === state.selectedBlockId)) {
      const pageBlocks = state.blocks.filter((b) => b.rel === state.page.rel);
      state.selectedBlockId = (pageBlocks[0] || state.blocks[0] || {}).blockId || null;
    }
    const astroRels = state.rels.filter((rel) => state.files[rel] && (state.files[rel].kind === 'astro' || /\.astro$/i.test(rel)));
    const htmlRels = Object.keys(state.files).filter((rel) => state.files[rel]
      && (state.files[rel].kind === 'html' || /\.html?$/i.test(rel))
      && !astroRels.includes(rel));
    const cssRels = Object.keys(state.files).filter((rel) => state.files[rel] && (state.files[rel].kind === 'css' || /\.css$/i.test(rel)))
      .sort((a, b) => {
        const rank = (rel) => (rel === 'src/styles/global.css' ? 0 : rel === 'src/styles/sf-custom.css' ? 2 : 1);
        const diff = rank(a) - rank(b);
        return diff !== 0 ? diff : (a < b ? -1 : a > b ? 1 : 0);
      });
    state.sourceRels = [...astroRels, ...htmlRels, ...cssRels];
    if (!state.activeFileRel || !state.sourceRels.includes(state.activeFileRel)) {
      state.activeFileRel = state.page.rel && state.sourceRels.includes(state.page.rel)
        ? state.page.rel
        : (state.sourceRels[0] || '');
    }
    state.validation = validateWorkspace({ files: state.files, page: state.page });
    if (state.sourceOnly && state.rightTab === 'props') state.rightTab = 'source';
    if (state.rightTab === 'tokens' && !tokensAvailable()) state.rightTab = state.sourceOnly ? 'source' : 'props';
  }

  function tokensAvailable() {
    return Object.keys(state.files).some((rel) => state.files[rel] && state.files[rel].tokens);
  }

  function dirtyRels() {
    return computeDirtyRels(state.files);
  }

  /** Phase 5B：离线（仅草稿）状态 = 浏览器断网或本机服务不可达；离线时禁用所有需服务端的动作，但保留本地编辑/草稿/撤销 */
  function isOffline() {
    return state.online === false || state.serviceOnline === false;
  }

  function offlineReasonSuffix() {
    return '本地编辑、草稿与撤销仍可用；不会排队写入或覆盖磁盘。';
  }

  function noteNetworkFailure(error) {
    // 离线判定来自 navigator online/offline 事件与本地 /api/health 探活（进入离线后禁用服务端动作）；
    // 单次请求的 NETWORK 失败仍走各自错误提示与重试/幂等逻辑，不把编辑器永久锁死在离线态。
    void error;
    return false;
  }

  async function probeServiceOnline({ fromReconnect = false } = {}) {
    if (state.disposed) return false;
    const wasOffline = isOffline();
    const previous = state.serviceOnline;
    let ok = false;
    if (typeof api.health === 'function') {
      try {
        const res = await api.health();
        ok = Boolean(res && res.ok !== false);
      } catch (error) {
        // /api/health 不需要令牌；若仍返回 401 说明会话/入口已变化，提示重新载入校验
        ok = error?.code === 'SESSION_INVALID' || Number(error?.status) === 401;
      }
    } else {
      // 无健康接口的环境（如部分单测/旧 API stub）：以 navigator.onLine 为准
      ok = state.online !== false;
    }
    if (state.disposed) return false;
    state.serviceOnline = ok;
    if (ok) {
      if (fromReconnect || wasOffline || previous === false) {
        state.reconnectReady = true;
        state.notice = {
          type: 'ok',
          message: '已连接：请重新载入以校验会话并保存草稿（不会自动保存或覆盖磁盘；本地草稿仍可恢复，并经冲突检查/用户确认后再保存）。',
        };
      }
      if (fromReconnect) wakeAndReconcile('online').catch(() => {});
    } else {
      state.reconnectReady = false;
      state.notice = {
        type: 'warn',
        message: `本机 SiteForge 服务仍不可达：保持离线（仅草稿）模式；${offlineReasonSuffix()}`,
      };
    }
    renderToolbar();
    renderBanner();
    if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    return ok;
  }

  let healthWatchTimer = null;
  function startHealthWatch() {
    if (healthWatchTimer !== null) return;
    if (typeof api?.health !== 'function') return;
    if (!win || typeof win.setInterval !== 'function' || typeof win.clearInterval !== 'function') return;
    try {
      healthWatchTimer = win.setInterval(() => {
        if (state.disposed || state.online === false) return;
        probeServiceOnline({ reason: 'interval' }).catch(() => {});
      }, 15000);
    } catch { healthWatchTimer = null; }
  }
  function stopHealthWatch() {
    if (healthWatchTimer === null) return;
    try { if (win && typeof win.clearInterval === 'function') win.clearInterval(healthWatchTimer); } catch { /* ignore */ }
    healthWatchTimer = null;
  }

  /** 将当前页面/站点写入离线数据缓存（pagesIndex + sessions）；失败只降级提示，不影响在线编辑与草稿 */
  async function syncOfflineCacheNow(reason = 'open') {
    if (state.disposed) return false;
    const pageId = String(state.pageEntry?.id || state.page?.id || '');
    if (!pageId) return false;
    if (state.offlineCache.busy) return false;
    state.offlineCache = { ...state.offlineCache, busy: true };
    let ok = false;
    try {
      const result = await offlineCache.savePage({
        siteId, siteName: offlineSiteName, pageId,
        pageTitle: state.page.title || state.page.rel || '',
        pageRel: state.page.rel || '', pageKind: state.page.kind || '',
        level: offlineLevel, files: state.files, dirtyRels: dirtyRels(),
        now: Date.now(),
      });
      if (state.disposed) return false;
      if (result && result.ok) {
        ok = true;
        state.offlineCache = {
          ...state.offlineCache, busy: false, ok: true, error: '',
          savedAt: result.record?.updatedAt || Date.now(),
          fileCount: result.record?.fileCount || 0,
          skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
        };
      } else {
        state.offlineCache = {
          ...state.offlineCache, busy: false, ok: false,
          error: result?.error?.message || '离线缓存写入失败（可能超出配额或被浏览器禁用）；在线编辑与草稿不受影响。',
        };
      }
    } catch (error) {
      if (state.disposed) return false;
      state.offlineCache = {
        ...state.offlineCache, busy: false, ok: false,
        error: `离线缓存不可用（${error?.message || 'IndexedDB 错误'}）；在线编辑与草稿不受影响，可稍后重试。`,
      };
    }
    if (!state.disposed && state.shellMounted && state.offlineCache.error) renderBanner();
    void reason;
    return ok;
  }

  function isDirty() {
    if (state.lastError) return true;
    return dirtyRels().length > 0;
  }

  function selectedBlock() {
    return state.blocks.find((b) => b.blockId === state.selectedBlockId) || null;
  }

  function clearTransient() {
    state.notice = null;
    state.lastError = null;
    state.lastSaved = null;
  }

  function setNotice(type, message) {
    state.notice = { type, message: String(message || '') };
    state.lastError = null;
    renderBanner();
  }

  /* ----------------------------- 外壳渲染 ----------------------------- */

  root.innerHTML = `<div class="pe-ws ${sourceOnly ? 'pe-ws--source-only' : ''}" data-ws-root>
    <div data-ws-toolbar></div>
    <div data-ws-banner></div>
    <div class="pe-ws-grid">
      <aside class="card pe-ws-outline" aria-label="结构大纲">
        <div data-ws-outline></div>
      </aside>
      <section class="card pe-ws-canvas" aria-label="骨架画布">
        <div data-ws-canvasbar></div>
        <div class="pe-ws-stage" data-ws-stage>
          <div class="pe-ws-viewport" data-ws-viewport>
            <iframe class="pe-ws-iframe" data-ws-iframe sandbox="allow-same-origin" src="${CANVAS_SHELL_PATH}" title="页面骨架画布（同源沙箱，无脚本）" tabindex="-1"></iframe>
          </div>
        </div>
      </section>
      <aside class="card pe-ws-side" aria-label="属性与源码">
        <div data-ws-side></div>
      </aside>
    </div>
  </div>`;
  const elToolbar = root.querySelector('[data-ws-toolbar]');
  const elBanner = root.querySelector('[data-ws-banner]');
  const elOutline = root.querySelector('[data-ws-outline]');
  const elCanvasBar = root.querySelector('[data-ws-canvasbar]');
  const elSide = root.querySelector('[data-ws-side]');
  const elViewport = root.querySelector('[data-ws-viewport]');
  const iframe = root.querySelector('[data-ws-iframe]');
  state.shellMounted = true;

  refreshModel();
  state.lockClient = createLockClient({
    api, siteId, clientId, tabId,
    holderLabel: `页面编辑器 · ${String(state.page.title || '').slice(0, 60)}`,
    heartbeatMs: 10000,
    // 离线（仅草稿）期间暂停心跳网络请求，避免把锁误判为丢失；恢复在线后 wakeAndReconcile 会补心跳。
    isPaused: () => isOffline(),
    ...(lockTimers && typeof lockTimers.setIntervalFn === 'function'
      ? { setIntervalFn: lockTimers.setIntervalFn }
      : {}),
    ...(lockTimers && typeof lockTimers.clearIntervalFn === 'function'
      ? { clearIntervalFn: lockTimers.clearIntervalFn }
      : {}),
    onState: (next) => {
      state.lock = next;
      if (state.disposed || !state.shellMounted) return;
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
      if (next.status === 'lost' && ['expired', 'LOCK_LOST', 'HEARTBEAT_FAILED'].includes(next.reason)) {
        Promise.resolve().then(() => reconcileLockState({ allowSilent: next.reason !== 'LOCK_LOST' })).catch(() => {});
      }
    },
  });

  /* ----------------------------- 工具栏 ----------------------------- */

  function lockChipHtml() {
    const lock = state.lock;
    if (lock.status === 'held') return `<span class="chip ok" data-ws-lock-chip title="已持有写锁 ${esc(lock.lockId)}">${icon('lock', 12)} 可写 · 写锁有效</span>`;
    if (lock.status === 'acquiring') return '<span class="chip">正在获取写锁…</span>';
    if (lock.status === 'readonly') return `<span class="chip warn" data-ws-lock-chip>${icon('unlock', 12)} 只读 · 写锁被占用</span>`;
    if (lock.status === 'lost') return `<span class="chip danger" data-ws-lock-chip>${icon('unlock', 12)} 写锁已丢失</span>`;
    if (lock.status === 'error') return '<span class="chip danger">获取写锁失败</span>';
    if (lock.status === 'released') return '<span class="chip">写锁已释放</span>';
    return '<span class="chip">未获取写锁</span>';
  }

  function saveBlockReason(dirty) {
    if (state.saving) return '正在保存…';
    if (isOffline()) return '离线（仅草稿）状态下无法保存到站点；本地编辑与草稿仍保留，不会排队写入';
    if (!state.validation.ok) return '保存前校验未通过，请先修复错误';
    if (!dirty.length) return '没有需要保存的修改';
    if (state.lock.status !== 'held' || !state.lock.lockId) return '未持有写锁或写锁已失效，无法保存（本地修改仍保留）';
    if (state.taskBusy) return '站点有任务正在进行（构建 / 预览等），暂不可保存';
    return '';
  }

  function statusModel(dirty = dirtyRels()) {
    const draftInfo = { saved: state.draft.saved && !state.draft.dirty && !state.draft.saving, savedAt: state.draft.savedAt };
    return deriveStatusModel({
      dirtyRels: dirty, lock: state.lock, validation: state.validation, draft: draftInfo,
      online: state.online, saving: state.saving,
      lastError: state.conflict ? { conflict: true } : state.lastError,
      conflict: Boolean(state.conflict),
    });
  }

  function draftChipHtml() {
    const draft = state.draft;
    if (draft.error) return `<span class="chip danger" data-ws-draft-chip title="${esc(draft.error)}">草稿保存失败</span>`;
    if (draft.saving) return '<span class="chip" data-ws-draft-chip>正在保存草稿…</span>';
    if (draft.saved && !draft.dirty) return `<span class="chip ok" data-ws-draft-chip title="本地草稿已写入 IndexedDB（不含令牌/敏感内容）">草稿已本地保存 ${esc(formatSnapshotTime(draft.savedAt))}</span>`;
    if (draft.dirty) return '<span class="chip warn" data-ws-draft-chip>保存草稿中…</span>';
    return '';
  }

  function renderToolbar() {
    if (!state.shellMounted) return;
    const dirty = dirtyRels();
    const status = statusModel(dirty);
    const lockHeld = state.lock.status === 'held' && Boolean(state.lock.lockId);
    const saveReason = saveBlockReason(dirty);
    const previewReason = previewBlockReason({ lock: state.lock, taskBusy: state.taskBusy, status: state.preview.status, offline: isOffline() });
    const previewBusy = state.preview.status === 'submitting' || state.preview.status === 'running';
    const pageBlocks = state.blocks.filter((b) => b.rel === state.page.rel);
    const shared = pageBlocks.some((b) => b.shared);
    const historySnap = state.history.snapshot();
    elToolbar.innerHTML = `<div class="pe-ws-toolbar card">
      <div class="pe-ws-toolbar-main">
        <button type="button" class="btn btn-sm" data-ws-action="back" title="返回页面列表并释放写锁">← 页面列表</button>
        <div class="pe-ws-page-title">
          <div class="pe-eyebrow">PAGE EDITOR · 编辑工作区</div>
          <div class="pe-ws-title-row">
            <strong>${esc(state.page.title || '页面')}</strong>
            <code class="pe-rel">${esc(state.page.rel || (state.page.files || []).join(' → '))}</code>
            <span class="chip">${esc(state.page.kind === 'layout' ? '共享布局' : state.page.kind === 'page-type' ? '页面类型' : state.page.kind === 'component' ? '组件' : '页面')}${state.sourceOnly ? ' · 仅源码/CSS' : ''}</span>
            ${shared || state.page.shared ? '<span class="chip warn" title="共享布局/页面类型：修改将影响全站">影响全站</span>' : ''}
          </div>
        </div>
      </div>
      <div class="pe-ws-toolbar-actions">
        ${lockChipHtml()}
        <span class="chip ${dirty.length ? 'warn' : 'ok'}" data-ws-dirty-chip title="${esc(status.label)}">${state.conflict ? `存在冲突 · 未保存 ${dirty.length} 个文件` : dirty.length ? `未保存 ${dirty.length} 个文件` : '已保存 / 无修改'}</span>
        ${draftChipHtml()}
        ${state.conflict ? '<span class="chip danger" data-ws-conflict-chip>存在冲突</span>' : ''}
        ${isOffline() ? `<span class="chip warn" data-ws-offline-chip title="离线时仅可本地编辑/草稿/撤销，需服务端的动作已禁用">${state.online === false ? '离线 · 仅草稿' : '离线 · 服务不可达'}</span>` : ''}
        ${previewChipHtml()}
        <button type="button" class="btn btn-sm" data-ws-action="undo" ${historySnap.canUndo ? '' : 'disabled'} title="${historySnap.canUndo ? `撤销：${esc(historySnap.undoLabel)}（Ctrl+Z）` : '没有可撤销的操作'}">↶ 撤销</button>
        <button type="button" class="btn btn-sm" data-ws-action="redo" ${historySnap.canRedo ? '' : 'disabled'} title="${historySnap.canRedo ? `重做：${esc(historySnap.redoLabel)}（Ctrl+Shift+Z）` : '没有可重做的操作'}">↷ 重做</button>
        <button type="button" class="btn btn-sm btn-primary" data-ws-action="save" ${saveReason ? 'disabled' : ''} title="${esc(saveReason || '保存到站点并创建快照（Ctrl+S）')}">${icon('save', 14)} ${state.saving ? '保存中…' : '保存'}</button>
        <button type="button" class="btn btn-sm" data-ws-action="preview-build" ${previewReason ? 'disabled' : ''} title="${esc(previewReason || '基于当前未保存草稿在隔离工作区构建真实预览（不保存、不部署）')}">${icon('layout', 14)} ${previewBusy ? '真实预览 · 构建中…' : '真实预览'}</button>
        ${previewBusy ? `<button type="button" class="btn btn-sm" data-ws-action="preview-cancel" ${state.preview.canceling ? 'disabled' : ''} title="取消当前预览构建（需持有写锁）">${state.preview.canceling ? '取消中…' : '取消预览'}</button>` : ''}
        <button type="button" class="btn btn-sm" data-ws-action="reacquire" title="${lockHeld ? '刷新锁与站点任务状态' : '重新获取写锁'}">${lockHeld ? '刷新状态' : '获取写锁'}</button>
        <button type="button" class="btn btn-sm" data-ws-action="templates-open" title="模板库：浏览/导入模板、沙箱预览、生成计划并应用（不联网抓取）">${icon('book', 14)} 模板库</button>
        <button type="button" class="btn btn-sm" data-ws-action="history-open" title="版本历史与回滚">历史</button>
        <button type="button" class="btn btn-sm" data-ws-action="switch-site" title="切换站点（先经过离开确认）">切换站点</button>
      </div>
    </div>`;
  }

  /* ----------------------------- 提示 / 错误横幅 ----------------------------- */

  function renderBanner() {
    if (!state.shellMounted) return;
    const parts = [];
    if (isOffline()) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="alert" data-ws-offline-banner>
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>${state.online === false ? '网络已断开：离线（仅草稿）模式' : '本机 SiteForge 服务不可达：离线（仅草稿）模式'}</strong></div>
        <p>保存、真实预览、模板计划/应用/导入、版本回滚与写锁/站点切换等需服务端的操作已禁用；本地编辑、草稿与撤销仍可用。不会向服务端排队写入，也不会覆盖磁盘文件。</p>
        <p class="small muted">恢复网络/本机服务后请重新载入以校验会话；草稿仍可恢复，并需经冲突检查与用户确认后再保存。</p>
      </div>`);
    } else if (state.reconnectReady) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-ok" role="status" data-ws-reconnect-banner>
        <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>已连接：请重新载入以校验会话并保存草稿</strong></div>
        <p>已检测到连接恢复。请重新载入页面获取有效会话并校验写锁；不会自动保存或覆盖磁盘，本地草稿仍可恢复并经冲突检查/确认后保存。</p>
        <div class="pe-ws-banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-ws-action="reload-reconnect">重新载入以校验会话</button>
          <button type="button" class="btn btn-sm" data-ws-action="recheck-connection">重新校验</button>
        </div>
      </div>`);
    }
    if (state.offlineCache.error) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-offline-cache-warning>
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>离线缓存降级</strong><button type="button" class="btn btn-sm" data-ws-action="offline-cache-retry">重试缓存当前页</button></div>
        <p class="small">${esc(state.offlineCache.error)}</p>
      </div>`);
    }
    if (state.draft.prompt) parts.push(renderDraftPromptBanner());
    if (state.conflict) parts.push(renderConflictBanner());
    if (state.events.external && state.events.external.length) parts.push(renderExternalChangesBanner());
    if (state.events.mode === 'polling' && state.events.lastError) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-info" role="status" data-ws-events-status>
        <div class="pe-ws-banner-head">${icon('info', 16)}<span>实时事件流不可用（${esc(state.events.lastError)}），已降级为状态轮询（每 5 秒）。</span></div>
      </div>`);
    }
    if (state.lastError && !state.conflict) {
      const info = state.lastError;
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-error="${esc(info.code)}">
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>${esc(info.title)}</strong>
          <button type="button" class="btn btn-sm btn-ghost pe-ws-banner-close" data-ws-action="dismiss-error" aria-label="关闭提示">${icon('x', 13)}</button>
        </div>
        <p>${esc(info.message)}</p>
        ${info.detail && info.detail !== info.message ? `<p class="mono faint small">服务端信息：${esc(info.detail)}</p>` : ''}
        ${info.conflict && info.conflicts.length ? `<ul class="pe-ws-conflict-list">${info.conflicts.map((c) => `<li><code>${esc(c.rel)}</code><span class="chip warn">${esc(c.reasonLabel)}</span></li>`).join('')}</ul>` : ''}
        ${info.hint ? `<p class="small muted">${esc(info.hint)}</p>` : ''}
      </div>`);
    } else if (state.notice) {
      const cls = state.notice.type === 'error' ? 'pe-ws-banner-error' : state.notice.type === 'ok' ? 'pe-ws-banner-ok' : 'pe-ws-banner-info';
      const role = state.notice.type === 'error' ? 'alert' : 'status';
      parts.push(`<div class="pe-ws-banner ${cls}" role="${role}" data-ws-notice>
        <div class="pe-ws-banner-head">${icon(state.notice.type === 'error' ? 'alert' : 'info', 16)}<span>${esc(state.notice.message)}</span>
          <button type="button" class="btn btn-sm btn-ghost pe-ws-banner-close" data-ws-action="dismiss-error" aria-label="关闭提示">${icon('x', 13)}</button>
        </div>
      </div>`);
    }
    if (state.lastSaved) {
      const saved = state.lastSaved;
      parts.push(`<div class="pe-ws-banner pe-ws-banner-ok" role="status" data-ws-saved>
        <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>${saved.unchanged ? '保存完成（内容无变化，未创建新快照）' : `已保存 ${saved.count} 个文件`}</strong>
          ${saved.snapshotId ? `<span class="chip">快照 ${esc(saved.snapshotId)}</span>` : ''}
        </div>
        ${saved.files?.length ? `<p class="small muted">已写入：${saved.files.map((rel) => `<code>${esc(rel)}</code>`).join('、')}</p>` : ''}
        ${saved.warnings?.length ? `<ul class="pe-warning-list">${saved.warnings.map((w) => `<li>${icon('alert', 13)}<span>${esc(w?.message || w?.code || '保存提醒')}</span></li>`).join('')}</ul>` : ''}
        <p class="small muted">未触发构建或部署；需要发布请前往「部署」页。</p>
      </div>`);
    }
    if (!state.validation.ok) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-validation>
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>保存前校验未通过（${state.validation.errors.length} 项）</strong></div>
        <ul class="pe-ws-error-list">${state.validation.errors.map((err) => `<li><span class="mono small">${esc(err.code || 'ERROR')}</span> ${esc(err.message || '')}</li>`).join('')}</ul>
        <p class="small muted">请先修复上述问题；当前不会写入任何磁盘内容，本地修改仍保留在编辑器中。</p>
      </div>`);
    }
    const lock = state.lock;
    const holderText = lock.holder
      ? `${lock.holder.holderLabel || lock.holder.clientId || '其他会话'}${lock.holder.tabId ? `（标签页 ${lock.holder.tabId}）` : ''}`
      : '';
    if (lock.status === 'readonly') {
      const holder = holderText || '其他会话';
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-lock-banner>
        <div class="pe-ws-banner-head">${icon('unlock', 16)}<strong>写锁被占用：当前只读</strong></div>
        <p>持有者：${esc(holder)}${lock.expiresAt ? `（到期时间 ${esc(lock.expiresAt)}）` : ''}。可以浏览页面与在本地编辑草稿，但保存已禁用；整站同一时间仅允许一个写会话。</p>
        <div class="pe-ws-banner-actions">
          <button type="button" class="btn btn-sm" data-ws-action="reacquire">重新尝试获取写锁</button>
          ${lock.holder ? '<button type="button" class="btn btn-sm" data-ws-action="takeover" title="确认后接管写锁；对方将转为只读并保留本地草稿">接管写锁…</button>' : ''}
        </div>
      </div>`);
    } else if (lock.status === 'lost') {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-lock-banner>
        <div class="pe-ws-banner-head">${icon('unlock', 16)}<strong>写锁已丢失（${esc(lock.reason || 'LOCK_LOST')}）</strong></div>
        <p>${holderText ? `当前持有者：${esc(holderText)}。` : ''}写锁已过期或被其它会话接管；本地修改与草稿已保留，保存已禁用。请重新获取或接管写锁后再保存。</p>
        <div class="pe-ws-banner-actions">
          <button type="button" class="btn btn-sm" data-ws-action="reacquire">重新获取写锁</button>
          ${lock.holder ? '<button type="button" class="btn btn-sm" data-ws-action="takeover" title="确认后接管写锁；对方将转为只读并保留本地草稿">接管写锁…</button>' : ''}
        </div>
      </div>`);
    } else if (lock.status === 'error') {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-lock-banner>
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>获取写锁失败</strong></div>
        <p>${esc(lock.error || lock.reason || '无法获取写锁')}；本地修改已保留，保存已禁用。</p>
        <button type="button" class="btn btn-sm" data-ws-action="reacquire">重试获取写锁</button>
      </div>`);
    } else if (lock.status === 'acquiring') {
      parts.push('<div class="pe-ws-banner pe-ws-banner-info" role="status"><div class="pe-ws-banner-head"><span class="spinner" aria-hidden="true"></span><span>正在获取写锁…</span></div></div>');
    } else if (lock.status === 'held' && lock.error) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status"><div class="pe-ws-banner-head">${icon('alert', 16)}<span>写锁心跳失败（${esc(lock.error)}），正在重试…</span></div></div>`);
    }
    if (state.taskBusy) {
      const title = state.task?.jobTitle || state.task?.leaseLabel || '';
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-task-banner>
        <div class="pe-ws-banner-head">${icon('clock', 16)}<strong>站点有任务正在进行${title ? `：${esc(title)}` : ''}</strong></div>
        <p>站点繁忙时暂不可保存；可点击工具栏「刷新状态」重新检查。</p>
      </div>`);
    }
    if (state.media.error) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status"><div class="pe-ws-banner-head">${icon('alert', 16)}<span>素材列表加载失败：${esc(state.media.error)}（仍可手动填写图片路径）</span></div></div>`);
    }
    elBanner.innerHTML = parts.join('');
  }

  /* ----------------------------- 结构大纲 ----------------------------- */

  function renderOutline() {
    if (!state.shellMounted) return;
    if (state.sourceOnly) {
      elOutline.innerHTML = `<div class="pe-ws-outline-note" data-ws-source-only-note>
        <div class="pe-ws-outline-filehead"><span class="pe-eyebrow">仅源码 / CSS 编辑</span></div>
        <p class="small muted">当前页面/层级不提供区块可视化编辑（不显示结构大纲与画布区块操作）。请在右侧「源码」面板编辑页面、CSS 与主题令牌，并持写锁显式保存；草稿、冲突处理与版本历史同样可用。</p>
        <p class="small muted">支持层级：L1-old（旧版内置模板源码/CSS）、L2a（其他 Astro 项目源码/CSS；满足契约的文件才可区块编辑）、L2b（静态 HTML/CSS 源码）。L1 中缺少 sf-contract 标记的页面同样以源码方式编辑。</p>
      </div>`;
      return;
    }
    const groups = state.rels.map((rel) => ({
      rel,
      blocks: state.blocks.filter((b) => b.rel === rel),
    }));
    const selected = selectedBlock();
    const insertTarget = selected && selected.rel === state.page.rel && !selected.inExpression && !selected.nested
      ? selected.blockId : null;
    const insertHint = insertTarget
      ? `插入到所选区块 ${insertTarget} 之后`
      : '插入到页面文件末尾的静态区块之后';
    const rowsHtml = groups.map((group) => {
      const isShared = /^src\/(layouts|components)\//i.test(group.rel);
      return `<div class="pe-ws-outline-file">
        <div class="pe-ws-outline-filehead">
          <code class="pe-rel">${esc(group.rel)}</code>
          <span class="chip ${isShared ? 'warn' : ''}">${isShared ? '共享布局 · 影响全站' : '页面文件'}</span>
        </div>
        ${group.blocks.length ? `<ul class="pe-ws-outline-list">${group.blocks.map((block) => renderOutlineRow(block, isShared)).join('')}</ul>`
          : '<p class="small muted">该文件未解析到带 data-sf-block 的区块。</p>'}
      </div>`;
    }).join('');
    elOutline.innerHTML = `<div class="pe-ws-panel-head">
        <h3 class="pe-ws-panel-title">${icon('list', 15)} 结构大纲 <span class="chip">${state.blocks.length}</span></h3>
        <span class="small muted">点击选中；可拖拽同组区块排序</span>
      </div>
      ${rowsHtml}
      <div class="pe-ws-insert">
        <div class="pe-ws-insert-title">${icon('plus', 14)} 新增静态区块</div>
        <div class="pe-ws-insert-row">
          <select class="select" data-ws-preset aria-label="选择内置静态区块预设">${BLOCK_PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('')}</select>
          <button type="button" class="btn btn-sm" data-ws-action="insert-block">插入</button>
        </div>
        <p class="small muted">${esc(insertHint)}。仅支持内置静态预设（不含表达式/脚本），新块自动分配全站唯一 ID。</p>
      </div>
      ${state.duplicates.length ? `<div class="pe-ws-banner pe-ws-banner-warn" role="status"><div class="pe-ws-banner-head">${icon('alert', 14)}<span>工作区存在重复区块 ID：${esc(state.duplicates.join('、'))}（相关区块操作已禁用）</span></div></div>` : ''}`;
  }

  function renderOutlineRow(block, isShared) {
    const isSelected = block.blockId === state.selectedBlockId;
    const ops = explainBlockOps({ block, blocks: state.blocks, page: state.page, files: state.files });
    const file = state.files[block.rel];
    const isHidden = file ? hiddenStateOf(file.content, block) : false;
    const flags = [];
    if (block.protected) flags.push('<span class="chip warn">受保护</span>');
    if (block.replaceable) flags.push('<span class="chip ok">可替换</span>');
    if (block.inExpression) flags.push('<span class="chip">表达式内</span>');
    if (block.nested) flags.push('<span class="chip">嵌套</span>');
    if (isHidden) flags.push('<span class="chip warn">已隐藏</span>');
    if (block.duplicate) flags.push('<span class="chip danger">重复 ID</span>');
    if (isShared) flags.push('<span class="chip warn">共享</span>');
    const btn = (op, label, extra = '') => {
      const st = ops[op] || { allowed: false, reason: '不可用' };
      return `<button type="button" class="btn btn-sm pe-ws-op-btn ${extra}" data-ws-action="block-op" data-op="${op}" data-block-id="${esc(block.blockId)}" ${st.allowed ? '' : 'disabled'} title="${esc(st.allowed ? label : st.reason)}" aria-label="${esc(label)}${st.allowed ? '' : `（不可用：${st.reason}）`}">${label}</button>`;
    };
    const hidden = ops.hide?.allowed || false;
    return `<li class="pe-ws-outline-item ${isSelected ? 'is-selected' : ''}" data-ws-outline-item="${esc(block.blockId)}" data-block-id="${esc(block.blockId)}" ${ops['reorder-to']?.allowed ? 'draggable="true"' : ''} aria-current="${isSelected ? 'true' : 'false'}">
      <div class="pe-ws-outline-row">
        <button type="button" class="pe-ws-outline-select" data-ws-action="select-block" data-block-id="${esc(block.blockId)}" aria-label="选中区块 ${esc(block.blockId)}">
          <span class="pe-block-id">${esc(block.blockId)}</span>
          <span class="chip">${esc(block.type || '未声明类型')}</span>
          ${flags.join('')}
        </button>
      </div>
      <div class="pe-ws-outline-ops">
        ${btn('move-up', '↑ 上移')}
        ${btn('move-down', '↓ 下移')}
        ${btn('duplicate', '复制')}
        ${btn('delete', '删除')}
        ${hidden ? btn('hide', isHidden ? '显示' : '隐藏') : `<button type="button" class="btn btn-sm pe-ws-op-btn" disabled title="${esc(ops.hide?.reason || '不可显隐')}" aria-label="显隐不可用">隐藏</button>`}
      </div>
    </li>`;
  }

  /* ----------------------------- 画布工具栏与画布 ----------------------------- */

  function renderCanvasBar() {
    if (!state.shellMounted) return;
    if (state.sourceOnly) {
      elCanvasBar.innerHTML = '<div class="pe-ws-canvasbar"><div class="pe-ws-canvasinfo"><span class="chip">仅只读预览 · 不提供区块选择</span></div></div>';
      applyViewportWidth();
      return;
    }
    elCanvasBar.innerHTML = `<div class="pe-ws-canvasbar">
      <div class="pe-ws-viewports" role="group" aria-label="画布视口切换">
        ${VIEWPORTS.map((v) => `<button type="button" class="btn btn-sm ${state.viewport === v.id ? 'btn-primary' : ''}" data-ws-action="viewport" data-viewport="${v.id}" aria-pressed="${state.viewport === v.id}">${esc(v.label)}</button>`).join('')}
      </div>
      <div class="pe-ws-canvasinfo">
        <span class="chip" title="iframe sandbox=&quot;allow-same-origin&quot;（无 allow-scripts）+ canvas.html 严格 CSP">沙箱画布 · 无脚本</span>
        <span class="small muted" data-ws-selected-label>${state.selectedBlockId ? `已选：${esc(state.selectedBlockId)}` : '未选中区块'}</span>
        ${state.canvasError ? `<span class="chip danger" role="alert">画布提示：${esc(state.canvasError)}</span>` : ''}
      </div>
    </div>`;
    applyViewportWidth();
  }

  function applyViewportWidth() {
    if (!elViewport) return;
    const vp = VIEWPORTS.find((v) => v.id === state.viewport) || VIEWPORTS[0];
    elViewport.style.width = vp.width;
    elViewport.style.maxWidth = '100%';
  }

  function findCanvasBlock(blockId) {
    const doc = state.canvasDoc;
    if (!doc || !blockId) return null;
    const list = doc.querySelectorAll('[data-sf-block]');
    for (const el of list) if (el.getAttribute('data-sf-block') === blockId) return el;
    return null;
  }

  function updateOverlay() {
    if (state.disposed) return;
    const doc = state.canvasDoc;
    const overlay = state.overlayEl;
    if (!doc || !overlay) return;
    const blockId = state.selectedBlockId;
    if (!blockId) { overlay.style.display = 'none'; return; }
    const el = findCanvasBlock(blockId);
    if (!el) { overlay.style.display = 'none'; return; }
    let rect;
    try { rect = el.getBoundingClientRect(); } catch { rect = null; }
    if (!rect || rect.width <= 0 || rect.height <= 0) { overlay.style.display = 'none'; return; }
    const cwin = state.canvasWin || doc.defaultView;
    const sx = Number(cwin?.scrollX) || 0;
    const sy = Number(cwin?.scrollY) || 0;
    overlay.style.left = `${Math.round(rect.left + sx)}px`;
    overlay.style.top = `${Math.round(rect.top + sy)}px`;
    overlay.style.width = `${Math.round(rect.width)}px`;
    overlay.style.height = `${Math.round(rect.height)}px`;
    overlay.style.display = 'block';
    const label = overlay.querySelector('.sf-canvas-overlay-label');
    if (label) label.textContent = blockId;
  }

  function onCanvasClick(event) {
    try { event.preventDefault(); } catch { /* ignore */ }
    if (state.sourceOnly) return;
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-sf-block]') : null;
    if (!target) return;
    const blockId = target.getAttribute('data-sf-block');
    if (!blockId || !state.blocks.some((b) => b.blockId === blockId)) return;
    selectBlock(blockId, { scrollIntoView: false });
  }

  function onCanvasNav(event) {
    try { event.preventDefault(); } catch { /* ignore */ }
  }

  function onCanvasScroll() {
    updateOverlay();
  }

  function onFrameLoad() {
    if (state.disposed) return;
    let fdoc = null;
    try { fdoc = iframe.contentDocument; } catch { fdoc = null; }
    if (!fdoc) { state.canvasError = '无法访问画布文档（沙箱限制）'; state.iframeReady = false; renderCanvasBar(); return; }
    let pathname = '';
    try { pathname = String(fdoc.location?.pathname || ''); } catch { pathname = ''; }
    if (pathname && pathname !== CANVAS_SHELL_PATH) {
      state.frameResetCount += 1;
      state.iframeReady = false;
      if (state.frameResetCount > 3) {
        state.canvasError = '画布发生了意外导航，已停止重置';
        renderCanvasBar();
        return;
      }
      try { iframe.src = `${CANVAS_SHELL_PATH}?reset=${state.frameResetCount}`; } catch { /* ignore */ }
      return;
    }
    // 清理旧文档上的监听（导航后文档已替换时旧文档不可达，直接覆盖引用）
    state.canvasDoc = fdoc;
    try { state.canvasWin = fdoc.defaultView; } catch { state.canvasWin = null; }
    fdoc.addEventListener('click', onCanvasClick, true);
    fdoc.addEventListener('auxclick', onCanvasNav, true);
    fdoc.addEventListener('submit', onCanvasNav, true);
    try { state.canvasWin?.addEventListener('scroll', onCanvasScroll, true); } catch { /* ignore */ }
    state.iframeReady = true;
    state.canvasError = '';
    injectCanvas();
    renderCanvasBar();
  }

  function injectCanvas() {
    if (state.disposed || !state.iframeReady || !state.canvasDoc) return;
    try {
      const skeleton = buildCanvasSkeleton({
        files: state.files,
        page: state.page,
        siteId,
        siteData: state.siteData || {},
      });
      const fdoc = state.canvasDoc;
      const rootEl = fdoc.getElementById('sf-canvas-root');
      if (!rootEl) { state.canvasError = '画布壳缺少 #sf-canvas-root'; renderCanvasBar(); return; }
      // 直接写入壳页已有文档的容器（不使用 document.write / 不替换文档）
      rootEl.innerHTML = skeleton.html;
      let styleEl = fdoc.querySelector('style[data-sf-canvas-style]');
      if (!styleEl) {
        styleEl = fdoc.createElement('style');
        styleEl.setAttribute('data-sf-canvas-style', '1');
        fdoc.head.appendChild(styleEl);
      }
      styleEl.textContent = skeleton.css;
      // 覆盖层标记使用 data-pe-* 命名空间（与站点 data-sf-* 分离，且清洗器不会保留站点自带 data-pe-* 属性）
      let overlay = fdoc.querySelector('body > [data-pe-canvas-overlay]');
      if (!overlay) {
        overlay = fdoc.createElement('div');
        overlay.setAttribute('data-pe-canvas-overlay', '1');
        overlay.setAttribute('aria-hidden', 'true');
        fdoc.body.appendChild(overlay);
      }
      overlay.style.cssText = 'position:absolute;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #b04a17;background:rgba(176,74,23,0.10);border-radius:4px;z-index:2147483000;';
      let label = overlay.querySelector('.sf-canvas-overlay-label');
      if (!label) {
        label = fdoc.createElement('span');
        label.className = 'sf-canvas-overlay-label';
        overlay.appendChild(label);
      }
      label.style.cssText = 'position:absolute;left:-2px;top:-21px;padding:1px 6px;border-radius:3px;background:#b04a17;color:#fff;font:11px/1.5 ui-monospace,Consolas,monospace;white-space:nowrap;';
      state.overlayEl = overlay;
      if (state.canvasError) { state.canvasError = ''; renderCanvasBar(); }
      updateOverlay();
    } catch (error) {
      state.canvasError = error?.message || '画布渲染失败';
      renderCanvasBar();
    }
  }

  /* ----------------------------- 右侧面板 ----------------------------- */

  function renderSide() {
    if (!state.shellMounted) return;
    const tabs = [];
    if (!state.sourceOnly) tabs.push({ id: 'props', label: '属性' });
    tabs.push({ id: 'source', label: '源码' });
    if (tokensAvailable()) tabs.push({ id: 'tokens', label: '主题令牌' });
    tabs.push({ id: 'preview', label: '真实预览' });
    tabs.push({ id: 'templates', label: '模板库' });
    tabs.push({ id: 'history', label: '历史' });
    let tab = state.rightTab;
    if (!tabs.some((t) => t.id === tab)) {
      tab = tabs[0].id;
      state.rightTab = tab;
    }
    const body = tab === 'source' ? renderSourcePanel() : tab === 'tokens' ? renderTokensPanel() : tab === 'preview' ? renderPreviewPanel() : tab === 'templates' ? renderTemplatesPanel() : tab === 'history' ? renderHistoryPanel() : renderPropsPanel();
    elSide.innerHTML = `<div class="pe-ws-tabs" role="tablist" aria-label="属性与源码面板">
        ${tabs.map((item) => `<button type="button" role="tab" class="pe-ws-tab ${tab === item.id ? 'active' : ''}" aria-selected="${tab === item.id}" data-ws-action="tab" data-tab="${item.id}">${esc(item.label)}</button>`).join('')}
      </div>
      <div class="pe-ws-tab-body" role="tabpanel">${body}</div>`;
  }

  function renderPropsPanel() {
    const block = selectedBlock();
    if (!block) return '<p class="small muted pe-ws-hint">在画布或结构大纲中选择一个区块以编辑属性。</p>';
    const ops = explainBlockOps({ block, blocks: state.blocks, page: state.page, files: state.files });
    const restrictions = Object.entries(ops)
      .filter(([, value]) => value && !value.allowed && value.reason)
      .map(([op, value]) => `<li><span class="chip">${esc(OP_LABELS[op] || op)}</span> ${esc(value.reason)}</li>`);
    const file = state.files[block.rel];
    const isHidden = file ? hiddenStateOf(file.content, block) : false;
    const flags = [];
    if (block.protected) flags.push('<span class="chip warn">受保护</span>');
    if (block.replaceable) flags.push('<span class="chip ok">可替换</span>');
    if (block.inExpression) flags.push('<span class="chip">表达式内</span>');
    if (block.nested) flags.push('<span class="chip">嵌套</span>');
    if (block.hideable === false) flags.push('<span class="chip">禁止隐藏</span>');
    if (block.duplicate) flags.push('<span class="chip danger">重复 ID</span>');
    if (isHidden) flags.push('<span class="chip warn">已隐藏</span>');
    const parts = [];
    parts.push(`<div class="pe-ws-block-head">
      <div class="pe-ws-block-title"><span class="pe-block-id">${esc(block.blockId)}</span><span class="chip">${esc(block.type || '未声明类型')}</span></div>
      <code class="pe-rel">${esc(block.rel)}</code>
      <div class="pe-ws-block-flags">${flags.join('')}</div>
      ${block.shared || block.impact === 'site' ? `<div class="pe-ws-shared-warn">${icon('globe', 14)} 共享布局区块：修改将影响全站所有页面（保存前请确认影响范围）。</div>` : ''}
    </div>`);
    if (restrictions.length) {
      parts.push(`<div class="pe-ws-restrictions" aria-label="区块操作限制"><div class="pe-ws-subtitle">受限操作说明</div><ul>${restrictions.join('')}</ul></div>`);
    }

    /* 字段文本 */
    if (block.fields && block.fields.length) {
      parts.push(`<section class="pe-ws-section"><h4 class="pe-ws-subtitle">${icon('pen', 14)} 字段文本（data-sf-field）</h4>
        ${block.fields.map((field) => {
          const label = FIELD_LABELS[field.key] ? `${FIELD_LABELS[field.key]} · ${field.key}` : field.key;
          if (!field.editable) {
            return `<div class="pe-ws-field pe-ws-field-disabled"><span class="pe-ws-label">${esc(label)}</span><em>${esc(describeFieldReason(field.reason))}</em><code class="mono small">${esc(String(field.text || '').slice(0, 120))}</code></div>`;
          }
          return `<label class="pe-ws-field"><span class="pe-ws-label">${esc(label)}</span>
            <input class="input" type="text" data-ws-field="${esc(field.key)}" value="${esc(unescapeHtmlText(field.text))}" autocomplete="off"></label>`;
        }).join('')}
        <p class="small muted">仅替换字段元素的纯文本内容（自动 HTML 转义），保留标签与其它字节。</p>
      </section>`);
    }

    /* 站点信息绑定 */
    if (block.binds && block.binds.length) {
      const siteData = state.siteData || {};
      parts.push(`<section class="pe-ws-section"><h4 class="pe-ws-subtitle">${icon('globe', 14)} 站点信息绑定（data-sf-bind → site.json）</h4>
        ${block.binds.map((bind) => {
          const label = BIND_LABELS[bind.key] || bind.key;
          if (!bind.valid) {
            return `<div class="pe-ws-field pe-ws-field-disabled"><span class="pe-ws-label">${esc(label)}</span><em>${esc(BIND_REASON_TEXT[bind.reason] || `绑定无效（${bind.reason}）`)}</em></div>`;
          }
          const value = typeof siteData[bind.key] === 'string' ? siteData[bind.key] : '';
          return `<label class="pe-ws-field"><span class="pe-ws-label">${esc(label)}</span>
            <input class="input" type="text" data-ws-bind="${esc(bind.key)}" value="${esc(value)}" autocomplete="off"></label>`;
        }).join('')}
        <p class="small muted">修改写入站点信息文件（如 src/data/site.json，仅白名单字段），全站引用同一 key 的绑定会同步更新。</p>
      </section>`);
    }

    /* 图片字段 */
    if (block.images && block.images.length) {
      const mediaItems = state.media.items || [];
      parts.push(`<section class="pe-ws-section"><h4 class="pe-ws-subtitle">${icon('image', 14)} 图片（data-sf-image）</h4>
        ${block.images.map((image, index) => {
          if (!image.editable) {
            return `<div class="pe-ws-field pe-ws-field-disabled"><span class="pe-ws-label">图片 #${index + 1}</span><em>${esc(describeImageReason(image.reason))}</em><code class="mono small">${esc(image.src || '(无 src)')}</code></div>`;
          }
          const decodedSrc = unescapeHtmlText(image.src || '');
          const decodedAlt = unescapeHtmlText(image.alt || '');
          const mediaOptions = [`<option value="">从素材库选择…</option>`, ...mediaItems.map((item) => `<option value="${esc(item.url)}" ${item.url === decodedSrc ? 'selected' : ''}>${esc(item.name)}（${esc(item.url)}）</option>`)].join('');
          return `<div class="pe-ws-image-field">
            <label class="pe-ws-field"><span class="pe-ws-label">图片地址 src（站点内路径，如 /img/photo.png）</span>
              <input class="input mono" type="text" data-ws-image-src="${index}" value="${esc(decodedSrc)}" autocomplete="off"></label>
            <label class="pe-ws-field"><span class="pe-ws-label">替代文本 alt</span>
              <input class="input" type="text" data-ws-image-alt="${index}" value="${esc(decodedAlt)}" autocomplete="off"></label>
            <label class="pe-ws-field"><span class="pe-ws-label">从站点素材目录选择（沿用既有素材库 public/img）</span>
              <select class="select" data-ws-image-media="${index}">${mediaOptions}</select></label>
            <label class="pe-ws-field"><span class="pe-ws-label">上传新素材到站点素材目录</span>
              <input class="input" type="file" accept="image/*" data-ws-image-upload="${index}"></label>
          </div>`;
        }).join('')}
        <p class="small muted">图片 src 仅允许站点内绝对路径（/img/...），复用现有素材目录与上传接口，不新建素材库。</p>
      </section>`);
    }

    /* 区块样式 */
    const managedRel = Object.keys(state.files).find((rel) => state.files[rel]?.managed) || 'src/styles/sf-custom.css';
    const managedFile = state.files[managedRel];
    if (ops.style?.allowed) {
      const styleInfo = managedFile ? readBlockStyles(managedFile.content) : { ok: false, errors: [{ message: '未找到 sf-custom.css' }] };
      if (!styleInfo.ok) {
        parts.push(`<section class="pe-ws-section"><h4 class="pe-ws-subtitle">区块样式（sf:blocks）</h4><p class="pe-ws-field-disabled">${esc(styleInfo.errors?.[0]?.message || '区块样式暂不可用')}；可在源码面板修复 ${esc(managedRel)}。</p></section>`);
      } else {
        const current = styleInfo.rules[block.blockId] || {};
        parts.push(`<section class="pe-ws-section"><h4 class="pe-ws-subtitle">${icon('sparkles', 14)} 区块样式（写入 ${esc(managedRel)} 的 sf:blocks 段）</h4>
          ${QUICK_STYLE_FIELDS.map((field) => `<label class="pe-ws-field"><span class="pe-ws-label">${esc(field.label)}</span>
            <input class="input mono" type="text" data-ws-style-prop="${esc(field.prop)}" value="${esc(current[field.prop] || '')}" placeholder="${esc(field.placeholder || '')}" autocomplete="off"></label>`).join('')}
          <p class="small muted">规则形如 <code>[data-sf-block="${esc(block.blockId)}"] { … }</code>，区块 ID 全站唯一，样式只命中当前页面对应区块；清空输入框可移除该属性。仅支持白名单属性与安全值（禁止 !important / 远程 url / expression）。</p>
        </section>`);
      }
    } else if (block.duplicate) {
      parts.push('<section class="pe-ws-section"><h4 class="pe-ws-subtitle">区块样式</h4><p class="pe-ws-field-disabled">区块 ID 重复，禁止写入区块样式。</p></section>');
    }

    return parts.join('');
  }

  function renderTokensPanel() {
    const rel = Object.keys(state.files).find((r) => r === 'src/styles/global.css')
      || Object.keys(state.files).find((r) => state.files[r]?.kind === 'css' && state.files[r]?.tokens)
      || 'src/styles/global.css';
    const file = state.files[rel];
    if (!file) return `<p class="small muted pe-ws-hint">未找到主题令牌文件（src/styles/global.css）。</p>`;
    const parsed = parseTokenDeclarations(file.content);
    const renderMode = (mode, title) => `<section class="pe-ws-section"><h4 class="pe-ws-subtitle">${esc(title)}</h4>
      <div class="pe-ws-token-grid">
        ${TOKEN_NAMES.map((name) => {
          const value = parsed.values?.[mode]?.[name] ?? parsed[mode]?.[name]?.value ?? '';
          return `<label class="pe-ws-field pe-ws-token-field"><span class="pe-ws-label mono">${esc(name)}</span>
            <input class="input mono" type="text" data-ws-token-mode="${mode}" data-ws-token-name="${esc(name)}" value="${esc(value)}" autocomplete="off"></label>`;
        }).join('')}
      </div></section>`;
    return `<div class="pe-ws-tokens">
      <div class="pe-ws-banner pe-ws-banner-info" role="note"><div class="pe-ws-banner-head">${icon('info', 14)}<span>主题令牌仅整站生效（不提供页面级主题/令牌覆盖）。修改写入 ${esc(rel)} 的 :root 与 html[data-theme='dark'] 声明值区间。</span></div></div>
      ${parsed.errors.length ? `<div class="pe-ws-banner pe-ws-banner-error" role="alert"><div class="pe-ws-banner-head">${icon('alert', 14)}<span>${esc(parsed.errors[0].message || 'CSS 结构不完整')}</span></div></div>` : ''}
      ${renderMode('light', '浅色主题令牌（:root）')}
      ${renderMode('dark', "深色主题令牌（html[data-theme='dark']）")}
      <p class="small muted">仅允许契约白名单令牌；颜色/字体栈/阴影会做格式校验，非法值不会写入。</p>
    </div>`;
  }

  function renderSourcePanel() {
    const rels = state.sourceRels || [];
    if (!rels.length) return '<p class="small muted pe-ws-hint">当前页面没有可编辑的页面/样式源文件。</p>';
    const activeRel = rels.includes(state.activeFileRel) ? state.activeFileRel : rels[0];
    state.activeFileRel = activeRel;
    const file = state.files[activeRel];
    const isAstro = file && (file.kind === 'astro' || /\.astro$/i.test(activeRel));
    const isHtml = file && !isAstro && (file.kind === 'html' || /\.html?$/i.test(activeRel));
    const tabs = rels.map((rel) => {
      const isAstroTab = state.files[rel] && (state.files[rel].kind === 'astro' || /\.astro$/i.test(rel));
      const isHtmlTab = state.files[rel] && !isAstroTab && (state.files[rel].kind === 'html' || /\.html?$/i.test(rel));
      return `<button type="button" class="pe-ws-file-tab ${rel === activeRel ? 'active' : ''}" data-ws-action="source-tab" data-rel="${esc(rel)}" aria-pressed="${rel === activeRel}">${esc(shortRel(rel))}<span class="chip">${isAstroTab ? 'astro' : isHtmlTab ? 'html' : 'css'}</span></button>`;
    }).join('');
    if (!file) return `<div class="pe-ws-file-tabs">${tabs}</div><p class="small muted pe-ws-hint">未找到文件 ${esc(activeRel)}。</p>`;
    if (!isAstro) {
      const lineCount = String(file.content || '').split('\n').length;
      const kind = isHtml ? 'html' : 'css';
      const editableLabel = isHtml ? 'HTML 可编辑' : 'CSS 可编辑';
      const footer = isHtml
        ? 'HTML 源码为唯一事实源；保存前由服务端校验并写入磁盘（非法时不会写入）。保存会创建快照，不自动构建或部署。'
        : 'CSS 源码为唯一事实源；保存前会做括号/字符串配对与托管段校验（非法时不会写入磁盘）。';
      return `<div class="pe-ws-source">
        <div class="pe-ws-file-tabs" role="group" aria-label="源码文件切换">${tabs}</div>
        <div class="pe-ws-source-head"><code class="pe-rel">${esc(activeRel)}</code><span class="chip">${editableLabel}</span>${state.sourceOnly ? '<span class="chip">当前页面仅源码/CSS 编辑</span>' : ''}${file.readOnly ? '<span class="chip warn">只读</span>' : ''}</div>
        <div class="pe-ws-source-wrap">
          <pre class="pe-ws-gutter" data-ws-gutter aria-hidden="true">${lineNumbers(1, lineCount)}</pre>
          <textarea class="pe-ws-textarea" data-ws-source="${esc(activeRel)}" data-ws-source-kind="${kind}" spellcheck="false" wrap="off" aria-label="${esc(activeRel)} 源码" ${file.readOnly ? 'readonly' : ''}>${esc(file.content || '')}</textarea>
        </div>
        <p class="small muted">${footer}</p>
        ${file.managed || /sf-custom\.css$/i.test(activeRel) ? `<p class="small muted" data-ws-normalize-note>说明：sf:blocks 段在保存时会由服务端规范化（按区块 ID 归并排序、去除注释与多余空白，缺失的 sf:base / sf:blocks / sf:theme 段会自动补齐）。若手写形式与规范形式不同，保存成功后源码面板会自动回读为磁盘上的规范化内容。</p>` : ''}
      </div>`;
    }
    const fm = findFrontmatterSpan(file.content);
    const fmRaw = fm ? fm.raw : '';
    const prefix = fmRaw;
    state.sourcePrefix[activeRel] = prefix;
    const body = fmRaw ? file.content.slice(fmRaw.length) : file.content;
    const fmLineCount = fmRaw ? fmRaw.split('\n').length - (fmRaw.endsWith('\n') ? 1 : 0) : 0;
    const bodyLineCount = body.split('\n').length;
    state.sourceMeta = state.sourceMeta || {};
    state.sourceMeta[activeRel] = { fmLineCount };
    return `<div class="pe-ws-source">
      <div class="pe-ws-file-tabs" role="group" aria-label="源码文件切换">${tabs}</div>
      <div class="pe-ws-source-head"><code class="pe-rel">${esc(activeRel)}</code><span class="chip">.astro 主体可编辑</span><span class="chip warn">frontmatter 只读</span>${file.readOnly ? '<span class="chip warn">只读</span>' : ''}</div>
      ${fmRaw ? `<div class="pe-ws-fm"><div class="pe-ws-fm-label">frontmatter（只读 · 服务端保存时逐字节校验）</div><pre class="pe-ws-frontmatter" aria-label="frontmatter 只读">${esc(fmRaw)}</pre></div>` : '<div class="pe-ws-fm-label">该文件没有 frontmatter</div>'}
      <div class="pe-ws-source-wrap">
        <pre class="pe-ws-gutter" data-ws-gutter aria-hidden="true">${lineNumbers(fmLineCount + 1, bodyLineCount)}</pre>
        <textarea class="pe-ws-textarea" data-ws-source="${esc(activeRel)}" data-ws-source-kind="astro" spellcheck="false" wrap="off" aria-label="${esc(activeRel)} 模板主体源码" ${file.readOnly ? 'readonly' : ''}>${esc(body)}</textarea>
      </div>
      <p class="small muted">${state.sourceOnly ? '当前页面仅提供源码/CSS 编辑（不提供区块可视化）。' : '主体与画布/属性面板双向同步（源码为唯一事实源）；'}frontmatter 区在界面只读且保存时由服务端逐字节校验。</p>
    </div>`;
  }

  function shortRel(rel) {
    return String(rel || '').replace(/^src\//, '');
  }

  /* ----------------------------- 草稿 / 冲突 / 外部变更 / 历史 渲染 ----------------------------- */

  function renderDraftPromptBanner() {
    const prompt = state.draft.prompt || {};
    const plan = prompt.plan || { applied: [], conflicts: [] };
    const summary = prompt.summary || summarizeDraftRestore(plan) || '草稿中没有可恢复的文件';
    const timeText = prompt.updatedAt ? formatSnapshotTime(prompt.updatedAt) : '时间未知';
    return `<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-draft-prompt>
      <div class="pe-ws-banner-head">${icon('info', 16)}<strong>发现本地草稿（${esc(timeText)}）</strong>${!prompt.record ? '<span class="chip">来自其他页面的共享文件草稿</span>' : (prompt.plan?.hasSharedDraft ? '<span class="chip">含其他页面的共享文件草稿</span>' : '')}</div>
      <p>${esc(summary)}。恢复后不会自动写入磁盘，仍需显式保存；丢弃需确认。草稿仅保存在本机 IndexedDB，不含令牌或敏感内容。</p>
      ${plan.applied.length ? `<p class="small muted">草稿涉及：${plan.applied.map((a) => `<code>${esc(a.rel)}</code>${a.diskChanged ? '（磁盘已更新）' : ''}`).join('、')}</p>` : ''}
      <div class="pe-ws-banner-actions">
        <button type="button" class="btn btn-sm btn-primary" data-ws-action="draft-restore">恢复草稿</button>
        <button type="button" class="btn btn-sm" data-ws-action="draft-discard">丢弃草稿…</button>
      </div>
    </div>`;
  }

  function renderConflictDiffHtml(entry) {
    const view = buildConflictDiff(entry);
    if (!view.unified) {
      return `<p class="small muted">磁盘与本地内容一致或仅有换行差异（${entry.diskExists ? '磁盘文件存在' : '磁盘文件已删除'}）。</p>`;
    }
    const lines = view.unified.split('\n').map((line) => {
      const cls = line.startsWith('+') && !line.startsWith('+++') ? 'add'
        : line.startsWith('-') && !line.startsWith('---') ? 'del'
          : line.startsWith('@@') ? 'hunk'
            : line.startsWith('---') || line.startsWith('+++') ? 'file' : 'ctx';
      return `<span class="pe-diff-line pe-diff-${cls}">${esc(line)}</span>`;
    }).join('\n');
    return `<div class="pe-ws-diff-summary small muted">本地相对磁盘：+${view.summary.additions} 行 / -${view.summary.deletions} 行${entry.diskExists ? '' : '（磁盘文件已删除，本地为新增内容）'}</div>
      <pre class="pe-ws-diff" data-ws-conflict-diff="${esc(entry.rel)}">${lines}</pre>`;
  }

  function renderConflictBanner() {
    const conflict = state.conflict;
    const entries = conflict.entries || [];
    const allKnown = entries.length > 0 && entries.every((e) => e.diskKnown);
    const items = entries.map((entry) => `<details class="pe-ws-conflict-entry" data-ws-conflict-entry="${esc(entry.rel)}" open>
        <summary><code>${esc(entry.rel)}</code> <span class="chip warn">${esc(entry.reasonLabel)}</span>
          ${entry.diskKnown ? (entry.diskExists ? `<span class="chip">磁盘 ${esc(entry.disk.sha256 ? entry.disk.sha256.slice(0, 8) : '')}</span>` : '<span class="chip danger">磁盘已删除</span>') : '<span class="chip">读取磁盘中…</span>'}
        </summary>
        ${entry.diskKnown ? renderConflictDiffHtml(entry) : '<p class="small muted">正在读取磁盘最新内容…</p>'}
      </details>`).join('');
    return `<div class="pe-ws-banner pe-ws-banner-error pe-ws-conflict-banner" role="alert" data-ws-error="CONFLICT" data-ws-conflict>
      <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>保存被拒绝：文件冲突（409 CONFLICT）</strong><span class="chip danger">${entries.length} 个文件</span></div>
      <p>磁盘上的文件在你编辑期间发生了变化，本次保存未写入任何文件，你的本地修改与草稿已保留。以下为多文件冲突逐一展示（<strong>-</strong> 磁盘版本，<strong>+</strong> 本地修改）：</p>
      ${conflict.error ? `<p class="small danger" role="alert">${esc(conflict.error)}</p>` : ''}
      <div class="pe-ws-conflict-entries">${items}</div>
      <div class="pe-ws-conflict-actions">
        <button type="button" class="btn btn-sm" data-ws-conflict-action="use-disk" ${conflict.busy || !allKnown ? 'disabled' : ''} title="采用磁盘最新版本替换本地修改（本地修改会先另存草稿副本）">采用磁盘版本</button>
        <button type="button" class="btn btn-sm btn-primary" data-ws-conflict-action="overwrite" ${conflict.busy || !allKnown ? 'disabled' : ''} title="明确确认后用本地内容覆盖磁盘（服务端先创建快照）">覆盖磁盘…</button>
        <button type="button" class="btn btn-sm" data-ws-conflict-action="keep-draft" ${conflict.busy ? 'disabled' : ''} title="保留本地修改并另存草稿副本，暂缓保存">保留本地草稿并暂缓保存</button>
        <button type="button" class="btn btn-sm" data-ws-conflict-action="manual-merge" ${conflict.busy || !allKnown ? 'disabled' : ''} title="以磁盘最新版本为新基线，在源码面板手动合并后重新保存">在源码面板手动合并</button>
        ${!allKnown && !conflict.busy ? '<button type="button" class="btn btn-sm" data-ws-conflict-action="retry-disk">重新读取磁盘</button>' : ''}
      </div>
      <p class="small muted">四个处理路径都不会静默丢弃修改或静默覆盖磁盘；采用磁盘/覆盖前会先另存你的草稿副本，处理后基线与历史会自动刷新。</p>
    </div>`;
  }

  function renderExternalChangesBanner() {
    const list = state.events.external || [];
    return `<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-external-changes>
      <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>检测到外部文件变更（${list.length} 个文件）</strong></div>
      <p>以下文件在编辑器外被修改（不会自动写回或覆盖你的本地修改）：${list.map((e) => `<code>${esc(e.rel)}</code>`).join('、')}</p>
      <div class="pe-ws-banner-actions">
        <button type="button" class="btn btn-sm" data-ws-action="external-refresh">重新读取受影响文件</button>
        <button type="button" class="btn btn-sm btn-ghost" data-ws-action="external-dismiss">忽略</button>
      </div>
      <p class="small muted">本地未修改的文件会更新为磁盘内容；本地有修改的文件会保留本地内容并以磁盘最新版本作为新基线，可在源码面板合并后保存。</p>
    </div>`;
  }

  function renderSnapshotDiff(diff) {
    if (diff.loading) return '<p class="small muted">正在读取快照文件…</p>';
    if (diff.error) return `<p class="small danger" role="alert">${esc(diff.error)}</p>`;
    const lines = String(diff.unified || '').split('\n').map((line) => {
      const cls = line.startsWith('+') && !line.startsWith('+++') ? 'add'
        : line.startsWith('-') && !line.startsWith('---') ? 'del'
          : line.startsWith('@@') ? 'hunk'
            : line.startsWith('---') || line.startsWith('+++') ? 'file' : 'ctx';
      return `<span class="pe-diff-line pe-diff-${cls}">${esc(line)}</span>`;
    }).join('\n');
    return `<div class="pe-ws-diff-block" data-ws-snapshot-diff="${esc(diff.rel)}">
      <div class="small muted">${esc(diff.rel)}：快照 → 本地当前（+${diff.summary.additions} / -${diff.summary.deletions} 行${diff.summary.eolChanged ? '；换行符变化' : ''}${diff.summary.trailingNewlineChanged ? '；末尾换行变化' : ''}）</div>
      ${diff.unified ? `<pre class="pe-ws-diff">${lines}</pre>` : '<p class="small muted">快照内容与本地当前文件一致（无行级差异）。</p>'}
    </div>`;
  }

  function renderSnapshotDetail() {
    const s = state.snapshots;
    const item = s.items.find((i) => i.id === s.selectedId);
    const detailItem = s.detail && s.detail.id === s.selectedId ? s.detail : item;
    if (!detailItem) return '';
    const raw = s.detail && s.detail.id === s.selectedId ? s.detail : null;
    const files = raw && Array.isArray(raw.files) ? snapshotFileList(raw) : (detailItem.files || []);
    const timeText = detailItem.timeText || formatSnapshotTime(detailItem.createdAt);
    const kindLabel = detailItem.kindLabel || '';
    return `<div class="pe-ws-snap-detail" data-ws-snapshot-detail="${esc(s.selectedId)}">
      <h5 class="pe-ws-subtitle">快照详情：${esc(timeText)} · ${esc(kindLabel)}</h5>
      <p class="small">${esc(detailItem.label || '')}${detailItem.note ? `（${esc(detailItem.note)}）` : ''}</p>
      <p class="small muted mono">ID：${esc(s.selectedId)}</p>
      <ul class="pe-ws-snap-files">${files.map((f) => `<li><code>${esc(f.rel)}</code> <span class="small muted">${f.existed ? `${f.size} B · ${esc(String(f.sha256 || '').slice(0, 8))}` : '快照中不存在'}</span>${f.existed ? ` <button type="button" class="btn btn-sm btn-ghost" data-ws-action="snapshot-diff" data-snapshot-id="${esc(s.selectedId)}" data-rel="${esc(f.rel)}" ${s.diffLoading ? 'disabled' : ''}>与本地对比</button>` : ''}</li>`).join('')}</ul>
      ${s.diff && s.diff.snapshotId === s.selectedId ? renderSnapshotDiff(s.diff) : ''}
      <div class="pe-ws-banner-actions">
        <button type="button" class="btn btn-sm btn-primary" data-ws-action="snapshot-plan" data-snapshot-id="${esc(s.selectedId)}" ${s.planLoading || s.busy ? 'disabled' : ''}>回滚到此快照…</button>
        ${s.planLoading ? '<span class="small muted">正在生成回滚计划…</span>' : ''}
      </div>
    </div>`;
  }

  function renderRollbackPlan(planState) {
    const raw = planState.raw || {};
    const summary = planState.summary || buildRollbackPlanSummary(raw);
    const rows = summary.changes.map((c) => `<li><code>${esc(c.rel)}</code> <span class="chip ${c.blocked ? 'danger' : c.differs ? 'warn' : 'ok'}">${c.blocked ? `已阻止：${esc(c.reason || '不在白名单')}` : c.differs ? c.actionLabel : '无变化'}</span></li>`).join('');
    return `<div class="pe-ws-rollback-plan" data-ws-rollback-plan>
      <h5 class="pe-ws-subtitle">回滚计划（快照 ${esc(summary.snapshotId)}）</h5>
      <p class="small">将影响 ${summary.actionable.length} 个文件：${summary.affectedRels.length ? summary.affectedRels.map((r) => `<code>${esc(r)}</code>`).join('、') : '无'}${summary.blocked.length ? `；${summary.blocked.length} 个文件被阻止（已跳过）` : ''}</p>
      <ul class="pe-ws-rollback-files">${rows || '<li class="small muted">快照中没有文件</li>'}</ul>
      ${summary.warnings.length ? `<ul class="pe-warning-list">${summary.warnings.map((w) => `<li>${icon('alert', 13)}<span>${esc(w.message || w.code || '')}</span></li>`).join('')}</ul>` : ''}
      <p class="small muted">回滚前服务端会自动为当前状态创建「回滚前快照」；不会自动构建或部署；未保存的本地修改会保留为本地未保存修改/草稿。</p>
      <div class="pe-ws-banner-actions">
        <button type="button" class="btn btn-sm btn-primary" data-ws-action="snapshot-rollback-confirm" ${planState.busy || isOffline() ? 'disabled' : ''} title="${isOffline() ? '离线（仅草稿）状态下无法回滚；本地编辑与草稿仍保留' : ''}">${planState.busy ? '回滚中…' : '确认回滚（先自动再快照）'}</button>
        <button type="button" class="btn btn-sm" data-ws-action="snapshot-plan-cancel" ${planState.busy ? 'disabled' : ''}>取消</button>
      </div>
    </div>`;
  }

  function renderHistoryPanel() {
    const s = state.snapshots;
    const parts = [];
    parts.push(`<div class="pe-ws-history-head">
      <div><h4 class="pe-ws-subtitle">${icon('clock', 14)} 版本历史</h4><p class="small muted">基于服务端快照：保存与回滚都会自动创建快照；不自动构建或部署。</p></div>
      <button type="button" class="btn btn-sm" data-ws-action="snapshot-refresh" ${s.loading ? 'disabled' : ''}>${s.loading ? '加载中…' : '刷新'}</button>
    </div>`);
    if (s.message) parts.push(`<p class="pe-ws-history-message small" role="status" data-ws-history-message>${esc(s.message)}</p>`);
    if (s.error) parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert"><div class="pe-ws-banner-head">${icon('alert', 14)}<span>${esc(s.error)}</span></div></div>`);
    if (!s.loaded && s.loading) parts.push('<p class="small muted pe-ws-hint">正在加载版本历史…</p>');
    if (s.loaded && !s.items.length) parts.push('<p class="small muted pe-ws-hint">尚无快照。首次保存后会生成快照记录。</p>');
    if (s.items.length) {
      parts.push(`<ul class="pe-ws-snap-list" aria-label="快照列表">${s.items.map((item) => `<li class="pe-ws-snap-item ${item.id === s.selectedId ? 'is-selected' : ''}" data-snapshot-id="${esc(item.id)}">
        <button type="button" class="pe-ws-snap-main" data-ws-action="snapshot-select" data-snapshot-id="${esc(item.id)}">
          <span class="pe-ws-snap-time">${esc(item.timeText)}</span>
          <span class="chip">${esc(item.kindLabel)}</span>
          ${item.isLatest ? '<span class="chip ok">最新</span>' : ''}
          <span class="pe-ws-snap-label">${esc(item.label)}</span>
          <span class="small muted">${item.fileCount} 个文件</span>
        </button>
        <button type="button" class="btn btn-sm btn-ghost pe-ws-snap-delete" data-ws-action="snapshot-delete" data-snapshot-id="${esc(item.id)}" ${item.canDelete ? '' : 'disabled'} title="${esc(item.deleteReason || '删除该快照（需确认；仅非最新快照可删）')}" aria-label="删除快照 ${esc(item.id)}">删除</button>
      </li>`).join('')}</ul>`);
      if (s.total > s.items.length) parts.push(`<p class="small muted">共 ${s.total} 条，仅显示最近 ${s.items.length} 条。</p>`);
    }
    if (s.selectedId) parts.push(renderSnapshotDetail());
    if (s.plan) parts.push(renderRollbackPlan(s.plan));
    return `<div class="pe-ws-history">${parts.join('')}</div>`;
  }

  /* ----------------------------- 真实预览面板（Phase 3B） ----------------------------- */

  function previewChipHtml() {
    const p = state.preview;
    if (p.status === 'submitting') return '<span class="chip" data-ws-preview-chip>预览提交中…</span>';
    if (p.status === 'running') return '<span class="chip warn" data-ws-preview-chip>预览构建中…</span>';
    if (p.status === 'success') return '<span class="chip ok" data-ws-preview-chip>预览成功</span>';
    if (p.status === 'canceled') return '<span class="chip warn" data-ws-preview-chip>预览已取消</span>';
    if (p.status === 'error') return '<span class="chip danger" data-ws-preview-chip>预览失败</span>';
    return '';
  }

  function renderPreviewPanel() {
    const p = state.preview;
    const reason = previewBlockReason({ lock: state.lock, taskBusy: state.taskBusy, status: p.status, offline: isOffline() });
    const busy = p.status === 'submitting' || p.status === 'running';
    const progress = derivePreviewProgress({ job: p.job, logs: p.logs });
    const parts = [];
    parts.push(`<div class="pe-ws-preview-head">
      <div><h4 class="pe-ws-subtitle">${icon('layout', 14)} 真实预览（隔离工作区构建）</h4>
        <p class="small muted">在隔离预览工作区构建当前草稿，不会写入正式站点、不会自动保存或部署；结果基于提交预览时的草稿。</p></div>
      <button type="button" class="btn btn-sm" data-ws-action="preview-refresh-list" ${p.previews.loading ? 'disabled' : ''}>${p.previews.loading ? '刷新中…' : '刷新列表'}</button>
    </div>`);
    parts.push(`<div class="pe-ws-preview-actions">
      <button type="button" class="btn btn-sm btn-primary" data-ws-action="preview-rebuild" ${reason ? 'disabled' : ''} title="${esc(reason || '提交当前全部脏文件（无脏文件则按已保存状态）构建真实预览')}">${busy ? '预览构建中…' : p.status === 'success' ? '重新构建预览' : (p.status === 'error' || p.status === 'canceled') ? '重新构建预览（新 requestId）' : '开始构建预览'}</button>
      ${busy ? `<button type="button" class="btn btn-sm" data-ws-action="preview-cancel" ${p.canceling ? 'disabled' : ''} title="取消当前预览构建（校验当前写锁）">${p.canceling ? '取消中…' : '取消预览'}</button>` : ''}
    </div>`);
    if (reason) parts.push(`<p class="small muted pe-ws-preview-blocked" data-ws-preview-blocked>${esc(reason)}</p>`);
    if (p.status === 'submitting') {
      parts.push('<div class="pe-ws-preview-status" data-ws-preview-status="submitting"><span class="spinner" aria-hidden="true"></span><span>正在提交真实预览构建请求…</span></div>');
    }
    if (busy || p.job) {
      const pct = Math.max(0, Math.min(100, Number(progress.progress) || 0));
      const stagesHtml = progress.stages.map((stage) => `<li class="pe-pv-stage is-${stage.status}" data-stage-index="${stage.index}" data-stage-status="${stage.status}"><span class="pe-pv-stage-dot" aria-hidden="true"></span>${esc(stage.label)}</li>`).join('');
      const statusText = p.status === 'success' ? '构建成功' : (p.job ? progress.statusLabel : '提交中…');
      const submittedText = p.submittedDirty?.length
        ? `${p.submittedDirty.length} 个未保存文件：${p.submittedDirty.map((rel) => `<code>${esc(rel)}</code>`).join('、')}`
        : '无未保存修改，使用已保存状态';
      parts.push(`<div class="pe-ws-preview-progress" data-ws-preview-status="${esc(progress.statusKey || p.status)}">
        <div class="pe-ws-preview-statusline"><strong>${esc(statusText)}</strong><span class="chip">${pct}%</span>${p.jobId ? `<code class="mono small">${esc(p.jobId)}</code>` : ''}<span class="small muted">耗时：${esc(progress.durationText)}</span></div>
        <div class="pe-ws-progressbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
        <ol class="pe-pv-stages" aria-label="构建阶段">${stagesHtml}</ol>
        ${p.jobId ? `<p class="small muted" data-ws-preview-submitted-note>构建期间可继续编辑；本结果对应 ${esc(formatSnapshotTime(p.submittedAt))} 提交的草稿（${submittedText}），之后的新编辑不会自动更新本次预览。</p>` : ''}
      </div>`);
      const summary = progress.logSummary;
      const lastText = summary.lastLines.map((line) => line.text).join(' ｜ ') || '等待日志…';
      parts.push(`<div class="pe-ws-preview-logs-wrap" data-ws-preview-logs>
        <div class="pe-ws-preview-log-summary"><span class="small muted">日志摘要（${summary.counts.total} 行${summary.counts.error ? `，错误 ${summary.counts.error}` : ''}）：</span><span class="mono small">${esc(lastText)}</span>
          <button type="button" class="btn btn-sm btn-ghost" data-ws-action="preview-log-toggle">${p.logExpanded ? '收起日志' : '展开日志'}</button></div>
        ${p.logExpanded ? `<pre class="pe-ws-preview-loglist" aria-label="预览构建日志">${(p.logs || []).map((line) => `<span class="pe-log-line pe-log-${esc(line.level || 'info')}">${esc(line.text)}</span>`).join('\n') || '暂无日志'}</pre>` : ''}
      </div>`);
    }
    if (p.status === 'success' && p.result) {
      const r = p.result;
      if (r.ok) {
        parts.push(`<div class="pe-ws-preview-success" data-ws-preview-success>
          <div class="pe-ws-banner pe-ws-banner-ok" role="status">
            <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>真实预览构建成功</strong><span class="chip ok">${esc(r.filesText)}</span><span class="chip">${esc(r.sizeText)}</span></div>
            <p class="small">预览地址：<code data-ws-preview-url>${esc(r.previewUrl)}</code></p>
            <p class="small muted">页面路径：<code>${esc(r.pagePath || '/')}</code> · 预览 ID：<code>${esc(r.previewId)}</code> · 耗时：${esc(r.durationText)} · 完成于 ${esc(r.builtAtText)}</p>
            <p class="small muted" data-ws-preview-draft-note><strong>${esc(r.note)}</strong>：提交于 ${esc(r.submittedAtText)}，涉及 ${r.submittedFileCount} 个未保存文件${r.submittedDirty.length ? `（${r.submittedDirty.map((rel) => `<code>${esc(rel)}</code>`).join('、')}）` : ''}。预览产物不会写入站点，也不会触发部署。</p>
          </div>
          <div class="pe-ws-preview-open-actions">
            <button type="button" class="btn btn-sm btn-primary" data-ws-action="preview-open" title="在新标签页打开独立预览（window.open + noopener，不泄漏 opener）">${icon('globe', 14)} 打开独立预览</button>
            <a class="btn btn-sm" href="${esc(r.previewUrl)}" target="_blank" rel="noopener noreferrer" data-ws-preview-link>新标签打开（rel=noopener）</a>
            <button type="button" class="btn btn-sm" data-ws-action="preview-copy">复制预览链接</button>
            <button type="button" class="btn btn-sm" data-ws-action="preview-rebuild" ${reason ? 'disabled' : ''} title="${esc(reason || '重新构建预览（新 requestId，使用最新草稿）')}">重新构建</button>
          </div>
          ${p.copyMessage ? `<p class="small" data-ws-preview-copy-msg>${esc(p.copyMessage)}</p>` : ''}
          ${p.openError ? `<p class="small danger" role="alert" data-ws-preview-open-error>${esc(p.openError)}</p>` : ''}
        </div>`);
      } else {
        parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-preview-error="PREVIEW_RESULT_INVALID"><div class="pe-ws-banner-head">${icon('alert', 16)}<strong>预览结果异常</strong></div><p>${esc(r.error || '预览结果缺少合法地址')}</p></div>`);
      }
    }
    if (p.status === 'error' && p.error) {
      const info = p.error;
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-preview-error="${esc(info.code)}">
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>${esc(info.title)}</strong>${p.jobId ? `<code class="mono small">${esc(p.jobId)}</code>` : ''}</div>
        <p>${esc(info.message)}</p>
        ${info.hint ? `<p class="small muted">${esc(info.hint)}</p>` : ''}
        <div class="pe-ws-banner-actions"><button type="button" class="btn btn-sm" data-ws-action="preview-rebuild" ${reason ? 'disabled' : ''} title="${esc(reason || '使用最新草稿重新构建预览（新 requestId）')}">重新构建预览</button></div>
      </div>`);
    }
    if (p.status === 'canceled') {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="status" data-ws-preview-canceled><div class="pe-ws-banner-head">${icon('info', 16)}<strong>预览构建已取消</strong></div><p>旧预览已保留，本地修改与草稿未丢失；可重新构建（使用新 requestId 与最新草稿）。</p></div>`);
    }
    if (p.cancelError) parts.push(`<p class="small danger" role="alert" data-ws-preview-cancel-error>${esc(p.cancelError)}</p>`);
    const list = p.previews;
    parts.push(`<div class="pe-ws-preview-list-wrap" data-ws-preview-list>
      <h5 class="pe-ws-subtitle">历史预览${list.retention?.maxPreviews ? `（保留最近 ${list.retention.maxPreviews} 个）` : ''}</h5>
      ${list.error ? `<p class="small danger">${esc(list.error)}</p>` : ''}
      ${list.loading && !list.loaded ? '<p class="small muted">正在加载预览列表…</p>' : ''}
      ${list.loaded && !list.items.length ? '<p class="small muted">尚无已发布的预览。成功构建后会自动出现在这里。</p>' : ''}
      ${list.items.length ? `<ul class="pe-ws-preview-items">${list.items.map((item) => `<li class="pe-ws-preview-item ${item.isCurrent ? 'is-current' : ''}" data-preview-id="${esc(item.previewId)}">
        <div><code>${esc(item.previewId)}</code>${item.isCurrent ? ' <span class="chip ok">当前</span>' : ''} <span class="small muted">${esc(item.timeText)} · ${esc(item.pagePath || '/')} · ${item.files} 文件 ${esc(item.sizeText)}</span></div>
        <div class="pe-ws-preview-item-actions">${item.canOpen ? `<button type="button" class="btn btn-sm btn-ghost" data-ws-action="preview-open-item" data-preview-url="${esc(item.previewUrl)}">打开</button><button type="button" class="btn btn-sm btn-ghost" data-ws-action="preview-copy-item" data-preview-url="${esc(item.previewUrl)}">复制</button>` : '<span class="chip warn">地址异常</span>'}</div>
      </li>`).join('')}</ul>` : ''}
    </div>`);
    return `<div class="pe-ws-preview">${parts.join('')}</div>`;
  }

  /* ----------------------------- 模板库面板（Phase 4B） ----------------------------- */

  function templateWarningsHtml(warnings, dataAttr = 'data-ws-template-warnings') {
    const list = Array.isArray(warnings) ? warnings : [];
    if (!list.length) return '';
    return `<ul class="pe-ws-tpl-warnings" ${dataAttr}>${list.map((w) => `<li data-warning-code="${esc(w.code || '')}"><span class="chip warn">${esc(w.label || w.code || '提醒')}</span><span>${esc(w.message || '')}</span>${w.rel ? `<code>${esc(w.rel)}</code>` : ''}</li>`).join('')}</ul>`;
  }

  function templateErrorBoxHtml(info, dataAttrName) {
    if (!info) return '';
    const attr = dataAttrName ? ` ${dataAttrName}="${esc(info.code || '')}"` : '';
    return `<div class="pe-ws-banner pe-ws-banner-error" role="alert"${attr}>
      <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>${esc(info.title || '模板操作失败')}</strong></div>
      <p>${esc(info.message || '')}</p>
      ${Array.isArray(info.errors) && info.errors.length ? `<ul class="pe-ws-tpl-error-list">${info.errors.map((msg) => `<li>${esc(msg)}</li>`).join('')}</ul>` : ''}
      ${info.hint ? `<p class="small muted">${esc(info.hint)}</p>` : ''}
    </div>`;
  }

  function renderTemplatesPanel() {
    const tm = state.templates;
    const imp = tm.importState;
    const apply = tm.apply;
    const libraryBlockedReason = templateSiteBlockedReason();
    const siteBlockActive = Boolean(libraryBlockedReason);
    const parts = [];
    parts.push(`<div class="pe-ws-tpl" data-ws-templates>
      <div class="pe-ws-tpl-head">
        <div><h4 class="pe-ws-subtitle">${icon('book', 14)} 模板库（本地）</h4>
          <p class="small muted">浏览内置与已导入模板，选择本地 .zip / 文件夹导入预检，在无脚本沙箱中预览，再按「生成计划 → 确认应用」应用到站点；不提供 URL / Git / 市场抓取。</p></div>
        <button type="button" class="btn btn-sm" data-ws-action="templates-refresh" ${tm.loading ? 'disabled' : ''}>${tm.loading ? '刷新中…' : '刷新列表'}</button>
      </div>
      <div class="pe-ws-tpl-copyright small muted" data-ws-template-copyright>${icon('info', 13)} ${esc(TEMPLATE_COPYRIGHT_NOTICE)}</div>`);
    if (siteBlockActive) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-warn" role="alert" data-ws-template-site-blocked>
        <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>当前站点层级不支持模板应用</strong></div>
        <p>${esc(libraryBlockedReason)}</p>
        <p class="small muted">模板库仍可查看详情、沙箱预览、导入与删除（库级操作）；「应用… / 生成应用计划 / 确认应用」已禁用且不会发起模板 plan/apply 请求。</p>
      </div>`);
    }
    if (tm.notice?.message) {
      parts.push(`<div class="pe-ws-banner ${tm.notice.type === 'error' ? 'pe-ws-banner-error' : 'pe-ws-banner-ok'}" role="status" data-ws-template-notice>${icon(tm.notice.type === 'error' ? 'alert' : 'checkCircle', 15)}<span>${esc(tm.notice.message)}</span></div>`);
    }
    if (tm.deleteState.error) parts.push(`<p class="small danger" role="alert" data-ws-template-delete-error>${esc(tm.deleteState.error)}</p>`);

    /* —— 应用成功结果（独立于详情/列表，持续展示回滚引导） —— */
    if (apply.result) {
      const r = apply.result;
      parts.push(`<div class="pe-ws-tpl-result" data-ws-template-apply-result>
        <div class="pe-ws-banner pe-ws-banner-ok" role="status">
          <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>模板应用成功</strong><span class="chip">${esc(r.templateName || r.appliedTemplate?.id || '模板')}${r.appliedTemplate?.version ? `@${r.appliedTemplate.version}` : ''}</span><span class="chip">${esc(r.scopeLabel || r.scope || '')}</span></div>
          <p class="small">应用前快照：<code data-ws-template-snapshot-id>${esc(r.snapshotId)}</code> · 已应用 ${r.filesCount} 个文件${r.preservedLocalCount ? ` · 保留了 ${r.preservedLocalCount} 个应用期间的本地修改（未保存）` : ''}</p>
          ${r.files?.length ? `<p class="small muted">应用文件：${r.files.map((f) => `<code>${esc(f.rel)}</code>`).join('、')}</p>` : ''}
          ${templateWarningsHtml(r.warnings, 'data-ws-template-result-warnings')}
          <p class="small muted" data-ws-template-rollback-hint>回滚引导：${esc(r.rollbackHint || '')} 可在下方「回滚到应用前快照」一键进入版本历史生成回滚计划；回滚前服务端会自动再创建快照，不会自动构建或部署。</p>
        </div>
        <div class="pe-ws-tpl-actions">
          <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-rollback" data-snapshot-id="${esc(r.snapshotId)}" ${state.lock.status === 'held' && state.lock.lockId && !isOffline() ? '' : 'disabled'} title="${isOffline() ? '离线（仅草稿）状态下无法回滚；本地编辑与草稿仍保留' : (state.lock.status === 'held' && state.lock.lockId ? '在版本历史中生成回滚到应用前快照的计划（需确认）' : '未持有写锁，无法生成回滚计划')}">${icon('history', 14)} 回滚到应用前快照</button>
          <button type="button" class="btn btn-sm" data-ws-action="templates-open-history">打开版本历史</button>
        </div>
      </div>`);
    }

    /* —— 导入预检区域（仅本地） —— */
    parts.push(`<div class="pe-ws-tpl-section" data-ws-template-import>
      <h5 class="pe-ws-subtitle">导入本地模板包</h5>
      <p class="small muted">支持本地 .zip 或文件夹：原始/解压总量 ≤10MB、单文件 ≤2MB、文件数 ≤256、JSON 请求 ≤14MB。只在本地读取并 base64 编码提交后端 dryRun 预检，不上传网络、不写入日志/草稿/本地存储；不支持 URL / Git / 市场抓取。</p>
      <div class="pe-ws-tpl-import-inputs">
        <label class="pe-ws-tpl-file-label">选择 .zip 模板包
          <input type="file" accept=".zip,application/zip" data-ws-template-file="zip" ${imp.busy ? 'disabled' : ''} aria-label="选择本地 .zip 模板包">
        </label>
        <label class="pe-ws-tpl-file-label">选择模板文件夹
          <input type="file" webkitdirectory multiple data-ws-template-dir ${imp.busy ? 'disabled' : ''} aria-label="选择本地模板文件夹">
        </label>
      </div>`);
    if (imp.busy) {
      parts.push(`<div class="pe-ws-preview-status" data-ws-template-import-busy><span class="spinner" aria-hidden="true"></span><span>${esc(imp.message || '正在处理本地模板包…')}</span></div>`);
    } else if (imp.phase === 'error' && imp.error) {
      parts.push(`<div data-ws-template-import-error="${esc(imp.error.code || 'TEMPLATE_INVALID')}">
        ${templateErrorBoxHtml(imp.error, 'data-ws-template-import-error-box')}
        ${imp.fileName ? `<p class="small muted">所选本地来源：<code>${esc(imp.fileName)}</code>${imp.sizeText ? `（${esc(imp.sizeText)}）` : ''}；未导入任何文件，模板库与站点保持不变。</p>` : ''}
      </div>`);
    } else if (imp.phase === 'preflight-ok' && imp.preflight) {
      const p = imp.preflight;
      const t = p.template;
      parts.push(`<div class="pe-ws-banner pe-ws-banner-ok" role="status" data-ws-template-import-preflight>
        <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>导入预检通过（dryRun，尚未写入模板库）</strong></div>
        <p class="small">${esc(p.message)}</p>
        ${t ? `<p class="small">模板：<strong>${esc(t.name)}</strong> <code>${esc(t.id)}@${esc(t.version)}</code> · 作者：${esc(t.author || '未声明')} · 许可：${esc(t.license || '未声明')} · 范围：${esc(t.scopeText)} · 区块：${t.blocks.length ? esc(t.blocks.join('、')) : '无'} · 声明文件 ${t.filesCount} 个</p>` : ''}
        ${templateWarningsHtml(imp.warnings, 'data-ws-template-import-warnings')}
        <div class="pe-ws-tpl-actions">
          <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-import-confirm">确认导入到本地模板库</button>
          <button type="button" class="btn btn-sm" data-ws-action="template-import-cancel">取消</button>
        </div>
      </div>`);
    } else if (imp.phase === 'done') {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-ok" role="status" data-ws-template-import-done>
        <div class="pe-ws-banner-head">${icon('checkCircle', 16)}<strong>${esc(imp.message || '模板已导入本地模板库')}</strong></div>
        ${templateWarningsHtml(imp.warnings, 'data-ws-template-import-warnings')}
      </div>`);
    }
    parts.push('</div>');

    /* —— 模板列表 —— */
    parts.push('<div class="pe-ws-tpl-section" data-ws-template-list>');
    if (tm.loading && !tm.loaded) parts.push('<p class="small muted" data-ws-template-loading>正在加载模板库…</p>');
    else if (tm.error) {
      parts.push(`<div class="pe-ws-banner pe-ws-banner-error" role="alert" data-ws-template-list-error>${icon('alert', 16)}<span>${esc(tm.error)}</span></div>`);
    } else if (tm.loaded && !tm.items.length) {
      parts.push('<p class="small muted" data-ws-template-empty>模板库为空；可导入本地 .zip 或文件夹模板包。</p>');
    } else if (tm.items.length) {
      parts.push(`<div class="pe-ws-tpl-list-meta small muted" data-ws-template-counts>共 ${tm.items.length} 个模板（内置 ${tm.builtinCount} · 已导入 ${tm.importedCount}）</div>`);
      parts.push(`<div class="pe-ws-tpl-items">${tm.items.map((item) => {
        const thumb = tm.thumbnails[item.key];
        const thumbHtml = thumb?.url
          ? `<img class="pe-ws-tpl-thumb" src="${esc(thumb.url)}" alt="${esc(item.name)} 缩略图" data-ws-template-thumb>`
          : `<div class="pe-ws-tpl-thumb pe-ws-tpl-thumb-empty" data-ws-template-thumb-placeholder>${thumb?.loading ? '缩略图加载中…' : '无缩略图'}</div>`;
        const deleteBusy = tm.deleteState.busyKey === item.key;
        // 层级/能力原因优先：即便模板自身目标兼容，只要站点层级不支持或不兼容，也禁用并显示原因
        let itemBlockedReason = '';
        if (siteBlockActive) {
          itemBlockedReason = item.compatible === false && item.incompatibleReason
            ? ((item.incompatibleReason.includes(libraryBlockedReason) || item.incompatibleReason.includes('当前站点层级不支持模板应用'))
              ? item.incompatibleReason : `${libraryBlockedReason}；${item.incompatibleReason}`)
            : libraryBlockedReason;
        } else if (item.compatible === false) {
          itemBlockedReason = item.incompatibleReason || '模板目标与当前站点不兼容';
        }
        const applyBlocked = Boolean(itemBlockedReason);
        const compatLabel = applyBlocked ? (siteBlockActive ? '当前站点层级不支持模板应用' : '不兼容当前站点') : '兼容当前站点';
        return `<article class="pe-ws-tpl-item ${tm.selectedKey === item.key ? 'is-selected' : ''}" data-template-key="${esc(item.key)}" data-template-compatible="${applyBlocked ? '0' : '1'}">
          ${thumbHtml}
          <div class="pe-ws-tpl-item-main">
            <div class="pe-ws-tpl-item-title"><strong>${esc(item.name)}</strong> <code>${esc(item.id)}@${esc(item.version)}</code>
              <span class="chip ${item.builtin ? '' : 'ok'}" data-ws-template-origin>${item.builtin ? '内置只读' : '已导入'}</span>
              <span class="chip ${applyBlocked ? 'warn' : 'ok'}" data-ws-template-compat title="${esc(itemBlockedReason || '兼容当前站点')}">${compatLabel}</span>
            </div>
            <div class="small muted">作者：${esc(item.author || '未声明')} · 许可：${esc(item.license || '未声明')} · 范围：${esc(item.scopeText)} · 区块：${item.blocks.length ? esc(item.blocks.join('、')) : '无'}${item.hasTokens ? ' · 含令牌' : ''}${item.hasThemeCss ? ' · 含主题样式' : ''}</div>
            <div class="small muted">目标：${esc(item.targetText)}${item.importedAtText ? ` · 导入于 ${esc(item.importedAtText)}` : ''}${item.description ? ` · ${esc(item.description)}` : ''}</div>
            ${itemBlockedReason ? `<div class="small danger" data-ws-template-incompatible-reason${siteBlockActive ? ' data-ws-template-level-reason' : ''}>${esc(itemBlockedReason)}</div>` : ''}
            <div class="pe-ws-tpl-actions">
              <button type="button" class="btn btn-sm" data-ws-action="template-detail" data-template-key="${esc(item.key)}">详情与沙箱预览</button>
              <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-apply-open" data-template-key="${esc(item.key)}" ${applyBlocked ? 'disabled' : ''} title="${esc(applyBlocked ? itemBlockedReason : '选择模板范围并生成应用计划')}">应用…</button>
              <button type="button" class="btn btn-sm" data-ws-action="template-delete" data-template-key="${esc(item.key)}" ${item.builtin || deleteBusy ? 'disabled' : ''} title="${esc(item.builtin ? '内置模板只读，不可删除' : '删除已导入模板（不影响已应用站点）')}">${deleteBusy ? '删除中…' : '删除'}</button>
            </div>
          </div>
        </article>`;
      }).join('')}</div>`);
    }
    parts.push('</div>');

    /* —— 详情 + 沙箱预览 + 应用流程 —— */
    if (tm.selectedKey) {
      const det = tm.detail;
      const item = templateByKey(tm.selectedKey);
      const detailSiteReason = templateSiteBlockedReason();
      const detailBlockedReason = detailSiteReason
        || (det.data && det.data.compatible === false ? (det.data.incompatibleReason || item?.incompatibleReason || '模板目标与当前站点不兼容') : '');
      parts.push('<div class="pe-ws-tpl-section" data-ws-template-detail>');
      if (det.loading && !det.data) parts.push('<p class="small muted" data-ws-template-detail-loading>正在加载模板详情…</p>');
      if (det.error) parts.push(templateErrorBoxHtml(det.error, 'data-ws-template-detail-error'));
      const data = det.data;
      if (data) {
        const meta = buildTemplateDetailModel(data);
        parts.push(`<div class="pe-ws-tpl-detail-head">
          <h5 class="pe-ws-subtitle">${esc(meta.name)} <code>${esc(meta.id)}@${esc(meta.version)}</code> <span class="chip">${esc(meta.builtinText)}</span></h5>
          <button type="button" class="btn btn-sm btn-ghost" data-ws-action="template-detail-close" title="关闭详情">${icon('x', 13)} 关闭</button>
        </div>
        <div class="pe-ws-tpl-meta small" data-ws-template-detail-meta>
          <div>作者：${esc(meta.author)} · 许可：${esc(meta.license)} · 来源：${esc(meta.source)}</div>
          <div>范围：${esc(meta.scopeText || meta.scope.map((s) => TEMPLATE_SCOPE_LABELS[s] || s).join(' / '))} · 目标：${esc(meta.targetText)}</div>
          <div>区块类型：${meta.blocks.length ? meta.blocks.map((b) => `<code>${esc(b)}</code>`).join('、') : '无'} · 令牌：${meta.hasTokens ? '含' : '无'} · 主题样式：${meta.hasThemeCss ? `含（${meta.themeCssLength} 字符）` : '无'} · 声明文件：${meta.fileCount} 个</div>
          ${meta.description ? `<div>简介：${esc(meta.description)}</div>` : ''}
          <div data-ws-template-limits>限制与说明：${esc(meta.notes || '仅展示经校验的区块片段 / 令牌 / 主题样式；模板脚本与外部资源已被拒绝；应用前会创建应用前快照，可通过版本历史回滚。')}</div>
          ${detailBlockedReason ? `<div class="danger" data-ws-template-detail-incompatible${detailSiteReason ? ' data-ws-template-detail-level-reason' : ''}>${esc(detailBlockedReason)}</div>` : ''}
          ${templateWarningsHtml(meta.warnings, 'data-ws-template-detail-warnings')}
          <div class="small muted">沙箱预览说明：仅展示经后端校验的片段/tokens/主题样式；模板脚本与外部资源已被拒绝，前端预览再次过滤并在 <code>sandbox=""</code>（无脚本、opaque、无同源）iframe 中渲染，不写入编辑器主文档。预览不代表已应用。</div>
        </div>
        <div class="pe-ws-tpl-preview-wrap">
          ${det.previewDoc ? `<iframe class="pe-ws-tpl-preview" data-ws-template-preview title="模板沙箱预览（无脚本）" sandbox="" referrerpolicy="no-referrer" srcdoc="${esc(det.previewDoc)}"></iframe>` : '<p class="small muted">正在生成沙箱预览…</p>'}
        </div>`);
      } else if (!det.loading && item) {
        parts.push(`<div class="small muted">正在打开模板详情…</div>`);
      }
      /* 应用表单：已选择应用此模板时展示 */
      const applyKey = apply.templateKey || '';
      if (applyKey && applyKey === tm.selectedKey) {
        const ctx = templateApplyContext();
        const tpl = ctx.template || data || item;
        const options = templateScopeOptions(tpl);
        const effScope = ctx.scope;
        const blockedReason = templateApplyDisabledReason({
          template: tpl, scope: effScope, lock: state.lock, taskBusy: state.taskBusy,
          pageId: ctx.pageId, siteId, planning: apply.planning, applying: apply.applying, offline: isOffline(),
          templatesSupported: ctx.templatesSupported, siteIncompatibleReason: ctx.siteIncompatibleReason, level: ctx.level,
        });
        const dirty = dirtyRels();
        parts.push(`<div class="pe-ws-tpl-apply" data-ws-template-apply>
          <h5 class="pe-ws-subtitle">${icon('sparkles', 14)} 应用模板</h5>
          <div class="pe-ws-tpl-scopes" role="radiogroup" aria-label="模板应用范围">
            ${options.length ? options.map((opt) => `<label class="pe-ws-tpl-scope"><input type="radio" name="pe-template-scope" data-ws-template-scope="${opt.scope}" value="${opt.scope}" ${effScope === opt.scope ? 'checked' : ''} ${(apply.planning || apply.applying) ? 'disabled' : ''}><span><strong>${esc(TEMPLATE_SCOPE_SHORT[opt.scope])}</strong>：${esc(opt.label)}${opt.scope === 'page' ? '（X1：仅替换当前页标记区块，不修改主题令牌/模板样式）' : '（包含主题令牌、模板样式与可替换区块）'}</span></label>`).join('') : '<p class="small danger">该模板未声明可应用范围（scope）。</p>'}
          </div>
          <p class="small muted">当前页面：<code>${esc(ctx.pageId || '未知')}</code>${effScope === 'page' ? '（仅该页标记区块会被替换，不含 tokens/theme）' : '（将替换整站可替换区块并更新主题令牌/模板样式）'}</p>
          ${blockedReason ? `<p class="small muted pe-ws-tpl-blocked" data-ws-template-apply-blocked>${esc(blockedReason)}</p>` : ''}
          ${(!apply.dirtyGuard && dirty.length) ? `<p class="small warn pe-ws-tpl-dirty-hint" data-ws-template-dirty-hint>当前有 ${dirty.length} 个未保存的本地修改；点击生成计划时会先提示「先保存并继续 / 取消」，不会静默丢弃或覆盖。</p>` : ''}
          <div class="pe-ws-tpl-actions">
            <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-plan" ${(blockedReason || apply.planning || apply.applying) ? 'disabled' : ''} title="${esc(blockedReason || '生成应用计划（只读预览变更，不改文件）')}">${apply.planning ? '生成计划中…' : (apply.plan ? '重新生成应用计划' : '生成应用计划')}</button>
            ${apply.plan ? `<button type="button" class="btn btn-sm" data-ws-action="template-plan-cancel" ${apply.applying ? 'disabled' : ''}>取消计划</button>` : ''}
          </div>
          ${apply.message ? `<p class="small" data-ws-template-apply-message>${esc(apply.message)}</p>` : ''}
          ${apply.dirtyGuard ? `<div class="pe-ws-banner pe-ws-banner-warn" role="alert" data-ws-template-dirty-guard>
            <div class="pe-ws-banner-head">${icon('alert', 16)}<strong>存在 ${apply.dirtyGuard.dirtyRels?.length || dirty.length} 个未保存的本地修改</strong></div>
            <p>应用模板前需要先保存当前修改（保存后会重新生成应用计划），或取消本次应用；不会静默丢弃/覆盖本地修改与草稿。</p>
            <p class="small muted">未保存文件：${(apply.dirtyGuard.dirtyRels || []).map((rel) => `<code>${esc(rel)}</code>`).join('、')}</p>
            <div class="pe-ws-tpl-actions">
              <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-dirty-save" ${state.saving ? 'disabled' : ''}>先保存当前修改并继续</button>
              <button type="button" class="btn btn-sm" data-ws-action="template-dirty-cancel">取消（保留本地修改）</button>
            </div>
          </div>` : ''}
          ${apply.planError ? `<div data-ws-template-plan-error="${esc(apply.planError.code || '')}">${templateErrorBoxHtml(apply.planError, 'data-ws-template-plan-error-box')}</div>` : ''}
          ${apply.error ? `<div data-ws-template-apply-error="${esc(apply.error.code || '')}">${templateErrorBoxHtml(apply.error, 'data-ws-template-apply-error-box')}</div>` : ''}
          ${apply.plan ? (() => {
            const plan = apply.plan;
            return `<div class="pe-ws-tpl-plan" data-ws-template-plan>
              <div class="pe-ws-tpl-plan-head"><strong>应用计划</strong><span class="chip ${plan.requiresConfirm ? 'warn' : 'ok'}">${plan.requiresConfirm ? '需要确认' : '可直接确认'}</span><code class="mono small">${esc(plan.planId)}</code><span class="small muted">范围：${esc(plan.scopeLabel || '')}${plan.expiresAtText ? ` · 有效期至 ${esc(plan.expiresAtText)}` : ''}</span></div>
              <div class="small muted">共 ${plan.changeCount} 项变更 · ${plan.impactCount} 个受影响页面${plan.warnings.length ? ` · ${plan.warnings.length} 条提醒` : ''}。确认应用前不会修改任何文件；应用时会先创建应用前快照，不自动构建或部署。</div>
              <div class="pe-ws-tpl-plan-block"><strong class="small">变更文件与动作</strong>
                ${plan.changes.length ? `<ul class="pe-ws-tpl-changes" data-ws-template-plan-changes>${plan.changes.map((c) => `<li data-change-action="${esc(c.action)}"><code>${esc(c.rel)}</code> <span class="chip">${esc(c.actionLabel)}</span>${c.blockId ? `<span class="chip">区块 ${esc(c.blockId)}${c.blockType ? ` / ${esc(c.blockType)}` : ''}</span>` : ''}${c.token ? `<span class="chip">${esc(c.token)}${c.mode ? ` / ${esc(c.mode)}` : ''}</span>` : ''}<div class="small muted">${esc(c.diffSummary || '')}</div></li>`).join('')}</ul>` : '<p class="small muted">无变更条目。</p>'}
              </div>
              <div class="pe-ws-tpl-plan-block"><strong class="small">受影响页面</strong>
                ${plan.impacts.length ? `<ul class="pe-ws-tpl-impacts" data-ws-template-plan-impacts>${plan.impacts.map((i) => `<li><code>${esc(i.pageId || '')}</code> ${esc(i.title || '')}</li>`).join('')}</ul>` : '<p class="small muted">无（仅修改全局主题/令牌/样式文件）。</p>'}
              </div>
              ${templateWarningsHtml(plan.warnings, 'data-ws-template-plan-warnings')}
              ${plan.files.length ? `<p class="small muted">计划涉及文件：${plan.files.map((rel) => `<code>${esc(rel)}</code>`).join('、')}</p>` : ''}
              <div class="pe-ws-tpl-actions">
                <button type="button" class="btn btn-sm btn-primary" data-ws-action="template-apply-confirm" ${(apply.applying || apply.planning || state.lock.status !== 'held' || state.taskBusy) ? 'disabled' : ''} title="${state.lock.status !== 'held' ? '未持有写锁，无法应用模板' : (state.taskBusy ? '站点正忙，暂不可应用' : '确认后将先创建应用前快照并写入文件')}">${apply.applying ? '应用模板中…' : '确认应用模板（创建应用前快照）'}</button>
                <button type="button" class="btn btn-sm" data-ws-action="template-plan-cancel" ${apply.applying ? 'disabled' : ''}>取消计划</button>
              </div>
              <p class="small muted">应用前会先创建快照；成功后可通过「回滚到应用前快照」在版本历史中回滚；不会自动构建或部署。</p>
            </div>`;
          })() : ''}
        </div>`);
      } else if (data) {
        parts.push(`<div class="pe-ws-tpl-actions"><button type="button" class="btn btn-sm btn-primary" data-ws-action="template-apply-open" data-template-key="${esc(tm.selectedKey)}" ${detailBlockedReason ? 'disabled' : ''} title="${esc(detailBlockedReason || '选择模板范围并生成应用计划')}">应用此模板…</button></div>`);
      }
      parts.push('</div>');
    }
    parts.push('</div>');
    return parts.join('');
  }

  /* ----------------------------- 选择 / 编辑应用 ----------------------------- */

  function selectBlock(blockId, options = {}) {
    if (state.disposed) return;
    if (blockId && !state.blocks.some((b) => b.blockId === blockId)) return;
    state.selectedBlockId = blockId || null;
    renderOutline();
    renderCanvasBar();
    if (state.rightTab === 'props') renderSide();
    updateOverlay();
    if (options.scrollIntoView && blockId && state.iframeReady) {
      const el = findCanvasBlock(blockId);
      if (el && typeof el.scrollIntoView === 'function') {
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* ignore */ }
        updateOverlay();
      }
    }
  }

  function afterHistoryChange() {
    refreshModel();
    clearTransient();
    state.leaveApproved = false;
    if (state.conflict) {
      for (const entry of state.conflict.entries) {
        const file = state.files[entry.rel];
        if (file) entry.localContent = String(file.content ?? '');
      }
    }
    syncDraftAfterChange('history');
    renderToolbar();
    renderBanner();
    renderOutline();
    renderSide();
    renderCanvasBar();
    injectCanvas();
  }

  /**
   * 应用单文件内容修改（记录历史命令 + 刷新模型/画布/面板）。
   * @returns {boolean} 是否产生了变更
   */
  function applyContentEdit({ rel, content, label, coalesceKey, selectedBlockId, refreshSide = true, sourceMode = false }) {
    if (state.disposed) return false;
    const file = state.files[rel];
    if (!file) { setNotice('error', `未找到文件：${rel}`); return false; }
    if (file.readOnly) { setNotice('error', `${rel} 为只读文件，无法编辑`); return false; }
    const nextContent = String(content ?? '');
    if (nextContent === file.content) return false;
    const beforeSnapshot = snapshotContents(state.files);
    file.content = nextContent;
    clearTransient();
    refreshModel();
    const afterSnapshot = snapshotContents(state.files);
    state.history.push({
      label,
      coalesceKey: coalesceKey || `${rel}:${label || 'edit'}`,
      before: beforeSnapshot,
      after: afterSnapshot,
      undo: () => { restoreContents(state.files, beforeSnapshot); },
      redo: () => { restoreContents(state.files, afterSnapshot); },
    });
    if (selectedBlockId !== undefined) state.selectedBlockId = selectedBlockId;
    if (!state.selectedBlockId) {
      const pageBlocks = state.blocks.filter((b) => b.rel === state.page.rel);
      state.selectedBlockId = (pageBlocks[0] || state.blocks[0] || {}).blockId || null;
    }
    state.leaveApproved = false;
    if (state.conflict) {
      for (const entry of state.conflict.entries) {
        const file = state.files[entry.rel];
        if (file) entry.localContent = String(file.content ?? '');
      }
    }
    syncDraftAfterChange(sourceMode ? 'source' : 'edit');
    renderToolbar();
    renderBanner();
    renderOutline();
    // 非源码输入的编辑（大纲/画布/属性面板等）即使当前停在「源码」标签也必须重建右侧面板，
    // 让 textarea 与 state.files 保持一致（否则陈旧 textarea 会把区块操作回退）；
    // 源码输入路径 sourceMode=true 仍不重建 textarea，仅更新行号以保持焦点/光标。
    if (refreshSide && !sourceMode) renderSide();
    renderCanvasBar();
    injectCanvas();
    if (sourceMode) {
      // 源码输入保持 textarea 焦点：只更新行号与状态，不重建右侧面板
      updateSourceGutterFromTextarea(rel);
    }
    return true;
  }

  function applyPlan(plan, options = {}) {
    if (!plan || !plan.ok) {
      setNotice('error', plan?.reason || '操作未生效');
      return false;
    }
    return applyContentEdit({
      rel: plan.rel,
      content: plan.content,
      label: plan.label || '编辑',
      coalesceKey: options.coalesceKey,
      selectedBlockId: options.selectedBlockId !== undefined ? options.selectedBlockId : plan.selectedBlockId,
      refreshSide: options.refreshSide !== false,
      sourceMode: Boolean(options.sourceMode),
    });
  }

  function updateSourceGutterFromTextarea(rel) {
    const textarea = root.querySelector('[data-ws-source]');
    const gutter = root.querySelector('[data-ws-gutter]');
    if (!textarea || !gutter) return;
    const kind = textarea.getAttribute('data-ws-source-kind');
    const startLine = kind === 'astro' ? ((state.sourceMeta?.[rel]?.fmLineCount || 0) + 1) : 1;
    const count = String(textarea.value || '').split('\n').length;
    gutter.textContent = lineNumbers(startLine, count);
  }

  function setRightTab(tab) {
    if (!PANEL_TABS.includes(tab)) return;
    if (tab === 'props' && state.sourceOnly) return;
    if (tab === 'history') { openHistoryTab(); return; }
    if (tab === 'preview') { openPreviewTab(); return; }
    if (tab === 'templates') { openTemplatesTab(); return; }
    if (state.rightTab === tab) return;
    state.rightTab = tab;
    renderSide();
  }

  function setSourceFile(rel) {
    if (!rel || rel === state.activeFileRel) return;
    if (Array.isArray(state.sourceRels) && state.sourceRels.length && !state.sourceRels.includes(rel)) return;
    state.activeFileRel = rel;
    renderSide();
  }

  /** 源码 textarea 输入路径：sourceMode=true 保留 textarea 焦点，不重建右侧面板 */
  function applySourceInput(rel, value, kind) {
    const file = state.files[rel];
    if (!file || file.readOnly) return false;
    let nextContent;
    if (kind === 'astro') {
      const prefix = state.sourcePrefix[rel] !== undefined ? state.sourcePrefix[rel] : '';
      nextContent = prefix + String(value ?? '');
    } else {
      nextContent = String(value ?? '');
    }
    const label = kind === 'astro' ? '编辑 .astro 源码' : kind === 'html' ? '编辑 HTML 源码' : '编辑 CSS 源码';
    return applyContentEdit({
      rel, content: nextContent, label,
      coalesceKey: `source:${rel}`, selectedBlockId: state.selectedBlockId,
      refreshSide: false, sourceMode: true,
    });
  }

  /* ----------------------------- 区块操作 ----------------------------- */

  function runBlockOp(op, blockId, extra = {}) {
    const used = new Set();
    if (state.extraUsedIds) for (const id of state.extraUsedIds) used.add(id);
    const mappedOp = op === 'hide' ? 'toggle-hidden' : op;
    const plan = planBlockOp({
      op: mappedOp, blockId, blocks: state.blocks, files: state.files, page: state.page,
      usedIds: used, ...extra,
    });
    if (!plan.ok) { setNotice('error', plan.reason || '操作未生效'); return false; }
    const ok = applyPlan(plan, { selectedBlockId: plan.selectedBlockId });
    return ok;
  }

  function runInsert(presetId) {
    const used = new Set();
    if (state.extraUsedIds) for (const id of state.extraUsedIds) used.add(id);
    const selected = selectedBlock();
    const targetBlockId = selected && selected.rel === state.page.rel && !selected.inExpression && !selected.nested
      ? selected.blockId : undefined;
    const plan = planBlockOp({
      op: 'insert', presetId, blocks: state.blocks, files: state.files, page: state.page,
      usedIds: used, targetBlockId,
    });
    if (!plan.ok) { setNotice('error', plan.reason || '插入失败'); return false; }
    return applyPlan(plan, { selectedBlockId: plan.selectedBlockId });
  }

  /* ----------------------------- 草稿（IndexedDB） ----------------------------- */

  // 未解决草稿提示（prompt）的统一生命周期：
  //  - 用户编辑内容 → 先把旧草稿另存独立副本，再清除 prompt，让新编辑正常进入自动保存；
  //  - 离开/隐藏/unload/保存成功 → 同样先备份旧草稿再清除 prompt，避免旧稿覆盖新内容或残留过期提示。
  let promptResolvePromise = null;

  function draftPageId() {
    return String(state.pageEntry?.id || state.page?.id || state.page?.rel || 'draft');
  }

  /** 把当前未解决的旧草稿（prompt）另存为独立副本，然后清除 prompt/plan/record 状态并重绘横幅 */
  function beginResolvePromptForEdit() {
    if (!state.draft.prompt) return promptResolvePromise || Promise.resolve(false);
    const prompt = state.draft.prompt;
    const resolvedPageId = draftPageId();
    // 立即移除 prompt（横幅/恢复入口），防止用户在备份/后续编辑期间点击恢复旧稿覆盖新内容
    state.draft.prompt = null;
    state.draft.plan = null;
    state.draft.record = null;
    renderBanner();
    renderToolbar();
    const task = (async () => {
      let backupPageId = '';
      try {
        let files = null;
        if (prompt.record && prompt.record.files && typeof prompt.record.files === 'object' && Object.keys(prompt.record.files).length) {
          files = prompt.record.files;
        } else if (prompt.plan && Array.isArray(prompt.plan.applied) && prompt.plan.applied.length) {
          files = {};
          for (const item of prompt.plan.applied) {
            if (!item || !item.rel || typeof item.content !== 'string') continue;
            files[item.rel] = { content: item.content, baseline: item.draftBaseline || null };
          }
        }
        if (files && Object.keys(files).length) {
          const copyPageId = `${resolvedPageId}::pre-draft:${Date.now()}`;
          await draftStore.save({
            siteId, pageId: copyPageId, files,
            meta: buildDraftMeta({
              pageId: resolvedPageId, pageRel: state.page.rel || '', pageTitle: state.page.title || '',
              level: state.page.level || '', dirtyRels: Object.keys(files), origin: 'prompt-copy:edit',
            }),
            baseline: { pageId: resolvedPageId, pageRel: state.page.rel || '', copy: true },
          });
          backupPageId = copyPageId;
          state.draft.lastCopy = { pageId: copyPageId, at: Date.now(), reason: 'prompt-resolved' };
        }
      } catch (error) {
        state.draft.lastPromptBackupError = error?.message || '旧草稿备份失败';
      }
      return backupPageId;
    })();
    promptResolvePromise = task;
    return task;
  }

  async function waitPromptResolved() {
    if (!promptResolvePromise) return;
    try { await promptResolvePromise; } catch { /* ignore */ }
  }

  async function loadDraftOnOpen() {
    if (state.disposed) return;
    promptResolvePromise = null;
    try {
      const pageId = draftPageId();
      const own = await draftStore.load({ siteId, pageId }).catch(() => null);
      let overlayRaw = null;
      try { overlayRaw = await draftStore.collectOverlay({ siteId, pageId, rels: Object.keys(state.files) }); } catch { overlayRaw = null; }
      const overlayFiles = {};
      let hasOther = false;
      for (const [rel, entry] of Object.entries(overlayRaw?.files || {})) {
        if (entry.pageId && entry.pageId !== pageId) { overlayFiles[rel] = entry; hasOther = true; }
      }
      let plan = null;
      if (own || hasOther) {
        plan = prepareDraftRestore({
          files: state.files, record: own,
          overlay: (hasOther || overlayRaw?.conflicts?.length)
            ? { files: overlayFiles, conflicts: (overlayRaw?.conflicts || []).filter((c) => (c.pageIds || []).some((p) => p !== pageId)) }
            : null,
        });
      }
      state.draft.ready = true;
      state.draft.record = own || null;
      if (own || hasOther) {
        state.draft.prompt = {
          pageId, record: own || null, overlay: hasOther ? overlayRaw : null, plan,
          summary: summarizeDraftRestore(plan) || '草稿中没有可恢复的文件',
          updatedAt: plan?.updatedAt || own?.updatedAt || 0,
        };
        state.draft.saved = Boolean(own);
        state.draft.savedAt = own?.updatedAt || 0;
        state.draft.dirty = false;
      }
      renderToolbar();
      renderBanner();
      if (!state.draft.prompt && dirtyRels().length) scheduleDraftSave();
    } catch (error) {
      state.draft.ready = true;
      state.draft.error = error?.message || '读取本地草稿失败';
      renderToolbar();
      renderBanner();
    }
  }

  async function flushDraftSave(origin = 'autosave', options = {}) {
    if (state.disposed) return false;
    if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
    const hadPrompt = Boolean(state.draft.prompt);
    if (hadPrompt) {
      // 不再因 prompt 跳过落盘：先把旧草稿另存为副本并清除 prompt，再保存当前 dirty 内容
      beginResolvePromptForEdit();
    }
    await waitPromptResolved();
    const dirty = dirtyRels();
    const pageId = draftPageId();
    if (!dirty.length) {
      if (hadPrompt) {
        // 只是清除了旧草稿提示而没有新修改：保留页面草稿记录（下次打开仍可恢复旧稿）
        state.draft.dirty = false;
        state.draft.saved = false;
        state.draft.savedAt = 0;
        renderToolbar();
        renderBanner();
        return false;
      }
      try { await draftStore.remove({ siteId, pageId }); } catch { /* ignore */ }
      state.draft.dirty = false; state.draft.saved = false; state.draft.savedAt = 0; state.draft.record = null;
      renderToolbar();
      return false;
    }
    if (!state.draft.ready && !options.force) { state.draft.dirty = true; return false; }
    const files = buildDraftFiles({ files: state.files, dirtyRels: dirty });
    if (!Object.keys(files).length) return false;
    const meta = buildDraftMeta({
      pageId, pageRel: state.page.rel || '', pageTitle: state.page.title || '',
      level: state.page.level || '', dirtyRels: dirty, origin,
    });
    state.draft.saving = true;
    renderToolbar();
    try {
      const record = await draftStore.save({
        siteId, pageId, files, meta,
        baseline: { pageId, pageRel: state.page.rel || '', files: Object.fromEntries(dirty.map((rel) => [rel, state.files[rel]?.baseline || null])) },
      });
      if (state.disposed) return false;
      state.draft = { ...state.draft, ready: true, record, saved: true, savedAt: record?.updatedAt || Date.now(), dirty: false, saving: false, error: '' };
      renderToolbar();
      renderBanner();
      return true;
    } catch (error) {
      state.draft.saving = false;
      state.draft.error = error?.message || 'IndexedDB 草稿保存失败';
      renderToolbar();
      renderBanner();
      return false;
    }
  }

  function scheduleDraftSave(origin = 'autosave') {
    if (state.disposed) return;
    // 编辑触发自动保存时若仍有未解决 prompt：先备份旧草稿并清除 prompt（不阻断编辑）
    if (state.draft.prompt) beginResolvePromptForEdit();
    state.draft.dirty = true;
    if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
    state.draftTimer = setTimeoutFn(() => {
      state.draftTimer = null;
      (async () => {
        await waitPromptResolved();
        await flushDraftSave(origin);
      })().catch(() => {});
    }, DRAFT_DEBOUNCE_MS);
    renderToolbar();
  }

  function syncDraftAfterChange(origin = 'edit') {
    if (state.disposed) return;
    const hadPromptBefore = Boolean(state.draft.prompt);
    if (hadPromptBefore) beginResolvePromptForEdit();
    if (dirtyRels().length) {
      scheduleDraftSave(origin);
      return;
    }
    if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
    const hadDraft = hadPromptBefore || state.draft.saved || state.draft.record;
    state.draft.dirty = false;
    state.draft.saved = false;
    state.draft.savedAt = 0;
    state.draft.record = null;
    if (hadDraft && state.draft.ready) {
      Promise.resolve().then(async () => {
        await waitPromptResolved();
        // 延迟到微任务后再确认仍无脏内容，避免并发编辑被误删草稿
        if (!dirtyRels().length && !state.draft.prompt) await draftStore.remove({ siteId, pageId: draftPageId() });
      }).catch(() => {});
    }
  }

  async function restoreDraftPrompt() {
    const prompt = state.draft.prompt;
    if (!prompt) return false;
    const plan = prompt.plan || prepareDraftRestore({ files: state.files, record: prompt.record, overlay: null });
    if (!plan.applied.length) { setNotice('warn', '草稿中没有可恢复到当前页面的文件。'); return false; }
    const before = snapshotContents(state.files);
    for (const item of plan.applied) {
      const file = state.files[item.rel];
      if (!file || file.readOnly) continue;
      file.content = item.content;
    }
    const after = snapshotContents(state.files);
    state.history.push({
      label: '恢复本地草稿', coalesceKey: `draft-restore:${Date.now()}`,
      before, after,
      undo: () => { restoreContents(state.files, before); },
      redo: () => { restoreContents(state.files, after); },
    });
    refreshModel();
    state.draft.prompt = null;
    state.draft.plan = null;
    promptResolvePromise = null;
    state.draft.ready = true;
    state.draft.saved = true;
    state.draft.savedAt = prompt.updatedAt || Date.now();
    state.draft.dirty = false;
    clearTransient();
    renderToolbar(); renderBanner(); renderOutline(); renderSide(); renderCanvasBar(); injectCanvas();
    const shared = plan.applied.filter((a) => a.source === 'shared');
    setNotice('ok', `已恢复本地草稿（${plan.applied.length} 个文件${shared.length ? `，含共享文件 ${shared.map((s) => s.rel).join('、')}` : ''}${plan.applied.some((a) => a.diskChanged) ? '；部分文件在草稿保存后磁盘已更新，请核对并手动合并后保存' : ''}）。尚未写入磁盘。`);
    scheduleDraftSave('restore');
    return true;
  }

  async function discardDraftPrompt() {
    const prompt = state.draft.prompt;
    if (!prompt) return false;
    let ok = false;
    try { ok = win.confirm('确定丢弃本地草稿吗？丢弃后未保存的本地修改将无法找回（不会影响磁盘文件或其他页面的草稿）。'); } catch { ok = false; }
    if (!ok) return false;
    try { if (prompt.record) await draftStore.remove({ siteId, pageId: draftPageId() }); } catch { /* ignore */ }
    state.draft.prompt = null;
    state.draft.plan = null;
    promptResolvePromise = null;
    state.draft.saved = false;
    state.draft.savedAt = 0;
    state.draft.dirty = false;
    state.draft.record = null;
    renderToolbar();
    renderBanner();
    setNotice('info', '已丢弃本地草稿（其他页面的共享草稿保持不变）。');
    return true;
  }

  async function cleanupDraftAfterSave() {
    if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
    // 保存成功说明当前内容已落盘：旧草稿提示（prompt/plan/record）已过期，必须清除，
    // 使横幅不再显示、恢复入口不可用，避免旧稿覆盖刚保存的内容。
    if (state.draft.prompt || state.draft.plan || state.draft.record || promptResolvePromise) {
      state.draft.prompt = null;
      state.draft.plan = null;
      state.draft.record = null;
      promptResolvePromise = null;
    }
    if (dirtyRels().length) { state.draft.dirty = true; scheduleDraftSave('post-save'); return; }
    try { await draftStore.remove({ siteId, pageId: draftPageId() }); } catch { /* ignore */ }
    state.draft = { ...state.draft, record: null, saved: false, savedAt: 0, dirty: false, saving: false, error: '' };
    renderToolbar();
  }

  /* ----------------------------- 冲突处理 ----------------------------- */

  async function loadConflictDisk() {
    const conflict = state.conflict;
    if (!conflict) return false;
    conflict.busy = true;
    conflict.error = '';
    renderBanner();
    try {
      const res = await api.readFiles(siteId, conflict.entries.map((e) => e.rel));
      if (state.disposed || !state.conflict) return false;
      state.conflict.entries = attachDiskContents(conflict.entries, res?.files || []);
      state.conflict.ready = true;
      state.conflict.busy = false;
      renderBanner();
      return true;
    } catch (error) {
      if (state.disposed || !state.conflict) return false;
      state.conflict.busy = false;
      state.conflict.error = `读取磁盘最新内容失败：${error?.message || '网络错误'}`;
      renderBanner();
      return false;
    }
  }

  async function saveConflictCopy(origin) {
    const conflict = state.conflict;
    if (!conflict) return null;
    try {
      const input = conflictCopyInput({
        siteId, pageId: draftPageId(), pageRel: state.page.rel || '', entries: conflict.entries, files: state.files, origin,
      });
      input.meta = { ...(input.meta || {}), pageTitle: state.page.title || '', level: state.page.level || '' };
      await draftStore.save(input);
      state.draft.lastCopy = { pageId: input.pageId, at: Date.now() };
      return input.pageId;
    } catch { return null; }
  }

  async function runConflictAction(action) {
    if (state.disposed) return;
    if (action === 'retry-disk') {
      if (state.conflict) { state.conflict.ready = false; state.conflict.error = ''; await loadConflictDisk(); }
      return;
    }
    const conflict = state.conflict;
    if (!conflict || conflict.busy) return;
    if (!['use-disk', 'overwrite', 'keep-draft', 'manual-merge'].includes(action)) return;
    if (action === 'keep-draft') {
      conflict.busy = true;
      renderBanner();
      try {
        const copyPageId = await saveConflictCopy('keep-draft');
        await flushDraftSave('conflict-keep', { force: true }).catch(() => {});
        if (state.disposed) return;
        conflict.busy = false;
        state.conflict = null; state.lastError = null; state.lastSaved = null;
        state.notice = { type: 'info', message: `${describeConflictResolution('keep-draft').message}${copyPageId ? `（草稿副本：${copyPageId}）` : ''}` };
        renderToolbar(); renderBanner(); renderSide();
      } catch (error) {
        conflict.busy = false;
        conflict.error = `保留草稿失败：${error?.message || '未知错误'}`;
        renderBanner();
      }
      return;
    }
    if (action === 'use-disk') {
      let ok = false;
      try { ok = win.confirm('采用磁盘版本会用磁盘最新内容替换本地修改；你的本地修改会先另存为草稿副本（可在本机 IndexedDB 草稿中找回）。继续吗？'); } catch { ok = false; }
      if (!ok) return;
      conflict.busy = true; conflict.error = '';
      renderBanner();
      try {
        const copyPageId = await saveConflictCopy('use-disk');
        const fresh = await api.readFiles(siteId, conflict.entries.map((e) => e.rel));
        if (state.disposed || !state.conflict) return;
        const before = snapshotContents(state.files);
        const result = planUseDisk({ files: state.files, entries: conflict.entries, readFiles: fresh?.files || [] });
        const after = snapshotContents(state.files);
        if (result.changed.length) {
          state.history.push({
            label: '采用磁盘版本（冲突处理）', coalesceKey: `conflict-use-disk:${Date.now()}`,
            before, after,
            undo: () => { restoreContents(state.files, before); },
            redo: () => { restoreContents(state.files, after); },
          });
        }
        conflict.busy = false;
        state.conflict = null; state.lastError = null; state.lastSaved = null;
        refreshModel();
        const message = describeConflictResolution('use-disk', { changed: result.changed }).message
          + (copyPageId ? `（草稿副本：${copyPageId}）` : '')
          + (result.skipped.length ? `；${result.skipped.length} 个文件未处理` : '');
        state.notice = { type: 'ok', message };
        if (!dirtyRels().length) {
          if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
          try { await draftStore.remove({ siteId, pageId: draftPageId() }); } catch { /* ignore */ }
          state.draft = { ...state.draft, saved: false, savedAt: 0, dirty: false, record: null };
        } else {
          scheduleDraftSave('conflict-use-disk');
        }
        renderToolbar(); renderBanner(); renderOutline(); renderSide(); renderCanvasBar(); injectCanvas();
      } catch (error) {
        conflict.busy = false;
        conflict.error = `采用磁盘版本失败：${error?.message || '未知错误'}`;
        renderBanner();
      }
      return;
    }
    if (action === 'manual-merge') {
      conflict.busy = true; conflict.error = '';
      renderBanner();
      try {
        const fresh = await api.readFiles(siteId, conflict.entries.map((e) => e.rel));
        if (state.disposed || !state.conflict) return;
        const { attached, rebased } = planManualMergeRebase({ files: state.files, entries: conflict.entries, readFiles: fresh?.files || [] });
        conflict.busy = false;
        state.conflict = null; state.lastError = null; state.lastSaved = null;
        refreshModel();
        const firstRel = attached[0]?.rel || rebased[0] || '';
        if (firstRel && state.files[firstRel]) { state.rightTab = 'source'; state.activeFileRel = firstRel; }
        state.notice = { type: 'info', message: `${describeConflictResolution('manual-merge').message}（已切换源码面板：${attached.map((e) => e.rel).join('、') || firstRel}；磁盘文件未被修改）` };
        scheduleDraftSave('conflict-manual-merge');
        renderToolbar(); renderBanner(); renderOutline(); renderSide(); renderCanvasBar(); injectCanvas();
      } catch (error) {
        conflict.busy = false;
        conflict.error = `准备手动合并失败：${error?.message || '未知错误'}`;
        renderBanner();
      }
      return;
    }
    if (action === 'overwrite') {
      const rels = conflict.entries.map((e) => e.rel).join('、');
      let ok = false;
      try {
        ok = win.confirm(`确认覆盖磁盘吗？\n以下文件在磁盘上已被外部修改：${rels}\n覆盖将用你的本地内容写入磁盘（服务端会先为当前磁盘状态创建快照）；你的本地修改也会另存草稿副本。`);
      } catch { ok = false; }
      if (!ok) return;
      conflict.busy = true; conflict.error = '';
      renderBanner();
      try {
        const copyPageId = await saveConflictCopy('overwrite');
        const fresh = await api.readFiles(siteId, conflict.entries.map((e) => e.rel));
        if (state.disposed || !state.conflict) return;
        const freshEntries = attachDiskContents(conflict.entries, fresh?.files || []);
        const built = planOverwritePayload({
          files: state.files, dirtyRels: dirtyRels(), entries: freshEntries, readFiles: [],
          lockId: state.lock.lockId, requestId: generateRequestId(),
          note: `页面编辑器覆盖保存（冲突已确认）：${state.page.title || state.page.rel || ''}`,
        });
        if (!built.ok) throw new Error(built.reason || '无法构造覆盖保存请求');
        const result = await api.save(siteId, built.payload);
        if (state.disposed) return;
        if (!result || result.ok !== true) throw new Error('保存响应异常');
        conflict.busy = false;
        state.conflict = null; state.lastError = null;
        const overwriteMessage = describeConflictResolution('overwrite', { changed: built.payload.files }).message + (copyPageId ? `（草稿副本：${copyPageId}）` : '');
        state.saveAttempt = null;
        await applySaveSuccess({ result, payload: built.payload, dirty: built.payload.files.map((f) => f.rel) });
        if (state.disposed) return;
        state.notice = { type: 'ok', message: overwriteMessage };
        renderBanner();
      } catch (error) {
        if (state.disposed || !state.conflict) return;
        const info = describeSaveError(error);
        state.conflict.busy = false;
        if (info.code === 'CONFLICT') {
          const freshConflict = buildConflictEntries({ error, files: state.files });
          state.conflict.entries = freshConflict.entries;
          state.conflict.diskTime = freshConflict.diskTime;
          state.conflict.ready = false;
          state.conflict.error = '磁盘在处理期间又发生变化，已重新读取冲突信息；请再次确认处理方式。';
          state.lastError = info;
          await loadConflictDisk();
        } else {
          state.conflict.error = `覆盖保存失败：${info.title} ${info.message}`;
          if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
          renderBanner(); renderToolbar();
        }
      }
    }
  }

  /* ----------------------------- 事件流 / 外部变更 / 锁恢复 ----------------------------- */

  function applyTask(task) {
    if (!task) return;
    state.task = task;
    state.taskBusy = Boolean(task.busy);
  }

  function markExternalChanges(rels) {
    const list = rels.filter((rel) => state.files[rel]);
    if (!list.length) return;
    const existing = new Map((state.events.external || []).map((e) => [e.rel, e]));
    for (const rel of list) existing.set(rel, { rel, at: Date.now() });
    state.events.external = [...existing.values()];
    renderBanner();
    renderToolbar();
  }

  function handleServerEvent(event) {
    if (state.disposed || !event || typeof event !== 'object') return;
    if (event.type === 'state-sync') {
      if (event.lock) applyRemoteLock(event.lock);
      if (event.task) applyTask(event.task);
      if (Number.isFinite(Number(event.cursor))) state.events.cursor = Math.max(Number(state.events.cursor) || 0, Number(event.cursor));
      renderToolbar(); renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
      return;
    }
    const info = interpretServerEvent(event, { rels: Object.keys(state.files) });
    if (info.cursor) state.events.cursor = Math.max(Number(state.events.cursor) || 0, Number(info.cursor));
    state.events.lastEventAt = Date.now();
    if (info.kind === 'hello') {
      if (info.lock) applyRemoteLock(info.lock);
      if (info.task) applyTask(info.task);
      renderToolbar(); renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    } else if (info.kind === 'file-changed' || info.kind === 'tree-changed') {
      if (info.external && info.affectedRels?.length) markExternalChanges(info.affectedRels);
    } else if (info.kind === 'self-saved') {
      // 自身保存回显：不误报外部变更
    } else if (info.kind === 'lock') {
      Promise.resolve().then(() => reconcileLockState({ allowSilent: state.lock.status === 'lost' || state.lock.status === 'held' })).catch(() => {});
    } else if (info.kind === 'task') {
      applyTask(info.task);
      renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    }
  }

  async function refreshExternalChanges() {
    const rels = (state.events.external || []).map((e) => e.rel).filter((rel) => state.files[rel]);
    if (!rels.length) { state.events.external = []; renderBanner(); return; }
    try {
      const res = await api.readFiles(siteId, rels);
      if (state.disposed) return;
      const byRel = new Map((res?.files || []).map((f) => [f.rel, f]));
      const before = snapshotContents(state.files);
      const reloaded = []; const rebased = []; const skipped = [];
      for (const rel of rels) {
        const file = state.files[rel];
        const disk = byRel.get(rel);
        if (!file || !disk) { skipped.push(rel); continue; }
        if (file.readOnly) { skipped.push(rel); continue; }
        const dirty = submittedFileHash(file, file.content) !== (file.baseline?.sha256 || '');
        const baseline = disk.baseline && disk.baseline.sha256
          ? { sha256: disk.baseline.sha256, size: Number.isFinite(disk.baseline.size) ? disk.baseline.size : 0 }
          : (disk.sha256 ? { sha256: disk.sha256, size: Number.isFinite(disk.size) ? disk.size : 0 } : null);
        if (disk.exists === false) {
          if (!dirty) { file.content = ''; file.baseline = null; file.sha256 = null; file.size = 0; file.exists = false; reloaded.push(rel); }
          else { file.baseline = null; file.sha256 = null; file.size = 0; rebased.push(rel); }
          continue;
        }
        if (typeof disk.content !== 'string') { skipped.push(rel); continue; }
        if (!dirty) {
          file.content = disk.content;
          file.baseline = baseline;
          file.sha256 = disk.sha256 || null;
          file.size = Number.isFinite(disk.size) ? disk.size : file.size;
          file.mtimeMs = Number.isFinite(disk.mtimeMs) ? disk.mtimeMs : file.mtimeMs;
          file.exists = true;
          if (file.kind === 'astro' || /\.astro$/i.test(rel)) {
            const fm = findFrontmatterSpan(file.content);
            file.originalFrontmatterRaw = fm ? fm.raw : '';
          }
          reloaded.push(rel);
        } else {
          file.baseline = baseline;
          file.sha256 = disk.sha256 || null;
          file.size = Number.isFinite(disk.size) ? disk.size : file.size;
          file.exists = true;
          rebased.push(rel);
        }
      }
      const after = snapshotContents(state.files);
      if (reloaded.length) {
        state.history.push({
          label: '重新读取外部变更文件', coalesceKey: `external-refresh:${Date.now()}`,
          before, after,
          undo: () => { restoreContents(state.files, before); },
          redo: () => { restoreContents(state.files, after); },
        });
      }
      state.events.external = state.events.external.filter((e) => !rels.includes(e.rel));
      state.lastError = null; state.lastSaved = null;
      refreshModel();
      state.notice = { type: (rebased.length || skipped.length) ? 'info' : 'ok', message: `已重新读取 ${reloaded.length} 个未修改文件；${rebased.length} 个本地有修改的文件已保留本地修改并以磁盘最新版本作为新基线（请手动合并后保存）${skipped.length ? `；${skipped.length} 个文件不可读取已跳过` : ''}。` };
      if (dirtyRels().length) scheduleDraftSave('external-refresh');
      else {
        try { await draftStore.remove({ siteId, pageId: draftPageId() }); } catch { /* ignore */ }
        state.draft = { ...state.draft, saved: false, savedAt: 0, dirty: false, record: null };
      }
      renderToolbar(); renderBanner(); renderOutline(); renderSide(); renderCanvasBar(); injectCanvas();
    } catch (error) {
      setNotice('error', `重新读取受影响文件失败：${error?.message || '网络错误'}`);
    }
  }

  function applyRemoteLock(lockInfo, { allowSilentReacquire = false } = {}) {
    const client = state.lockClient;
    if (!client || !lockInfo) return;
    const current = client.getState();
    const decision = decideLockReconcile({ stateLock: lockInfo, status: current.status, clientId, tabId });
    if (decision.action === 'held') {
      if (current.status !== 'held') client.acquire().catch(() => {});
      return;
    }
    if (decision.action === 'taken-over') {
      if (current.status !== 'lost' || current.holder?.clientId !== decision.holder?.clientId) {
        client.applyLost({ reason: 'taken_over', holder: decision.holder, expiresAt: lockInfo.expiresAt || null });
      }
      return;
    }
    if (decision.action === 'silent-reacquire') {
      // 锁已过期且无持有者（或同一会话续期）时静默重取可写；acquiring 进行中不重复发起
      if (allowSilentReacquire !== false && current.status !== 'acquiring') client.acquire().catch(() => {});
      else if (current.status !== 'acquiring' && current.status !== 'readonly') client.acquire().catch(() => {});
      return;
    }
    // offer-reacquire：只读/空闲/错误 → 不自动抢占
  }

  async function reconcileLockState({ allowSilent = false } = {}) {
    if (state.disposed || state.reconciling || isOffline()) return null;
    state.reconciling = true;
    try {
      const res = await api.state(siteId, { clientId, tabId, lockId: state.lock.lockId || undefined });
      if (state.disposed || !res) return null;
      applyTask(res.task);
      if (res.lock) applyRemoteLock(res.lock, { allowSilentReacquire: allowSilent });
      if (Number.isFinite(Number(res.cursor))) state.events.cursor = Math.max(Number(state.events.cursor) || 0, Number(res.cursor));
      if (Array.isArray(res.events)) for (const ev of res.events) handleServerEvent(ev);
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
      return res;
    } catch (error) {
      if (error?.code === 'SESSION_INVALID' || Number(error?.status) === 401) {
        state.lastError = describeSaveError(error);
        state.notice = null;
        renderToolbar();
        renderBanner();
        return null;
      }
      noteNetworkFailure(error);
      return null;
    } finally {
      state.reconciling = false;
    }
  }

  async function wakeAndReconcile(reason = 'wake') {
    if (state.disposed || isOffline()) return;
    const now = Date.now();
    if (reason === 'focus' && now - state.lastWakeAt < 1500) return;
    state.lastWakeAt = now;
    try { await state.lockClient?.heartbeat?.(); } catch { /* ignore */ }
    if (state.disposed) return;
    await reconcileLockState({ allowSilent: true });
    if (state.disposed) return;
    try {
      const es = state.eventClient?.getStatus?.();
      if (state.eventClient && es && es.mode !== 'stream' && es.mode !== 'stopped') state.eventClient.reconnect();
    } catch { /* ignore */ }
    renderToolbar();
    renderBanner();
  }

  async function takeoverLock() {
    if (state.disposed || !state.lockClient) return;
    if (isOffline()) {
      setNotice('error', '离线（仅草稿）状态下无法接管写锁；本地编辑与草稿已保留。');
      return;
    }
    const holder = state.lock.holder;
    const holderText = holder ? `${holder.holderLabel || holder.clientId || '其他会话'}${holder.tabId ? `（标签页 ${holder.tabId}）` : ''}` : '当前持有者';
    let ok = false;
    try {
      ok = win.confirm(`确认接管写锁吗？\n当前持有者：${holderText}。\n接管后对方会转为只读并保留其本地草稿；你将继续持有写锁并可保存本地修改。`);
    } catch { ok = false; }
    if (!ok) return;
    const result = await state.lockClient.takeover();
    if (state.disposed) return;
    if (result.status === 'held') {
      state.notice = { type: 'ok', message: `已接管写锁（新 lockId ${result.lockId}）；本地修改/草稿保留，可继续编辑并保存。` };
      await reconcileLockState({ allowSilent: false });
    } else if (result.status === 'readonly') {
      state.notice = { type: 'info', message: '接管未成功：写锁仍被其他会话持有。' };
    } else {
      state.notice = { type: 'error', message: `接管写锁失败：${result.error || result.reason || '未知错误'}` };
    }
    renderToolbar(); renderBanner(); renderSide();
  }

  /* ----------------------------- 快照历史 / 回滚 ----------------------------- */

  async function loadSnapshots() {
    if (state.disposed || state.snapshots.loading) return;
    state.snapshots.loading = true;
    state.snapshots.error = '';
    if (state.rightTab === 'history') renderSide();
    try {
      const res = await api.listSnapshots(siteId, { limit: 30 });
      if (state.disposed) return;
      const model = buildSnapshotListModel(res);
      state.snapshots.items = model.items;
      state.snapshots.total = model.total;
      state.snapshots.loaded = true;
      state.snapshots.loading = false;
      if (state.snapshots.selectedId && !model.items.some((i) => i.id === state.snapshots.selectedId)) {
        state.snapshots.selectedId = '';
        state.snapshots.detail = null;
        state.snapshots.diff = null;
        state.snapshots.plan = null;
      }
    } catch (error) {
      if (state.disposed) return;
      state.snapshots.loading = false;
      state.snapshots.error = error?.message || '加载版本历史失败';
    }
    if (state.rightTab === 'history') renderSide();
  }

  async function selectSnapshot(snapshotId) {
    if (!snapshotId) return;
    state.snapshots.selectedId = snapshotId;
    state.snapshots.plan = null;
    state.snapshots.diff = null;
    state.snapshots.detail = null;
    state.snapshots.detailLoading = true;
    state.snapshots.message = '';
    renderSide();
    try {
      const res = await api.getSnapshot(siteId, snapshotId);
      if (state.disposed || state.snapshots.selectedId !== snapshotId) return;
      const snap = res?.snapshot;
      if (snap && typeof snap === 'object') {
        const model = buildSnapshotListModel({ snapshots: [snap] }).items[0];
        state.snapshots.detail = { ...model, isLatest: state.snapshots.items[0]?.id === snapshotId };
      }
      state.snapshots.detailLoading = false;
    } catch (error) {
      if (state.disposed || state.snapshots.selectedId !== snapshotId) return;
      state.snapshots.detailLoading = false;
      state.snapshots.error = error?.message || '读取快照详情失败';
    }
    if (state.rightTab === 'history') renderSide();
  }

  async function viewSnapshotDiff(snapshotId, rel) {
    if (!snapshotId || !rel) return;
    state.snapshots.diff = { snapshotId, rel, loading: true, error: '' };
    state.snapshots.diffLoading = true;
    renderSide();
    try {
      const item = state.snapshots.items.find((i) => i.id === snapshotId);
      const files = state.snapshots.detail && state.snapshots.detail.id === snapshotId
        ? snapshotFileList(state.snapshots.detail)
        : (item?.files || []);
      const fileEntry = files.find((f) => f.rel === rel) || null;
      let snapshotText = '';
      if (!fileEntry || fileEntry.existed !== false) {
        const res = await api.readSnapshotFile(siteId, snapshotId, rel);
        snapshotText = typeof res?.content === 'string' ? res.content : '';
      }
      if (state.disposed) return;
      const localText = state.files[rel] && typeof state.files[rel].content === 'string' ? state.files[rel].content : '';
      const unified = unifiedDiff(snapshotText, localText, { oldName: `快照/${rel}`, newName: `本地/${rel}`, context: 3 });
      state.snapshots.diff = {
        snapshotId, rel, loading: false, error: '', unified,
        summary: diffSummary(snapshotText, localText), snapshotText, localText,
        fileExisted: Boolean(fileEntry ? fileEntry.existed !== false : true),
      };
      state.snapshots.diffLoading = false;
    } catch (error) {
      if (state.disposed) return;
      state.snapshots.diff = { snapshotId, rel, loading: false, error: error?.message || '读取快照文件失败', unified: '', summary: { additions: 0, deletions: 0 } };
      state.snapshots.diffLoading = false;
    }
    if (state.rightTab === 'history') renderSide();
  }

  async function planSnapshotRollback(snapshotId) {
    if (!snapshotId || state.snapshots.planLoading || state.snapshots.busy) return;
    if (isOffline()) {
      state.snapshots.error = '离线（仅草稿）状态下无法生成回滚计划；本地编辑与草稿已保留。';
      if (state.rightTab === 'history') renderSide();
      return;
    }
    state.snapshots.planLoading = true;
    state.snapshots.message = '';
    state.snapshots.error = '';
    renderSide();
    try {
      const res = await api.planRollback(siteId, snapshotId);
      if (state.disposed) return;
      const raw = res && typeof res === 'object' ? { ...res } : {};
      state.snapshots.plan = { raw, summary: buildRollbackPlanSummary(raw), busy: false };
      state.snapshots.planLoading = false;
    } catch (error) {
      if (state.disposed) return;
      state.snapshots.planLoading = false;
      noteNetworkFailure(error);
      state.snapshots.error = `生成回滚计划失败：${error?.message || '未知错误'}`;
    }
    if (state.rightTab === 'history') renderSide();
  }

  async function confirmSnapshotRollback() {
    const planState = state.snapshots.plan;
    if (!planState || state.snapshots.busy) return;
    if (isOffline()) {
      setNotice('error', '离线（仅草稿）状态下无法回滚；本地编辑与草稿已保留，不会排队写入或覆盖磁盘。');
      return;
    }
    const raw = planState.raw || {};
    const summary = planState.summary || buildRollbackPlanSummary(raw);
    if (!summary.hasChanges) { state.snapshots.message = '该快照与当前磁盘内容一致，无需回滚。'; renderSide(); return; }
    if (state.lock.status !== 'held' || !state.lock.lockId) {
      setNotice('error', '未持有写锁，无法回滚；本地修改已保留为草稿。');
      return;
    }
    const dirty = dirtyRels();
    let ok = false;
    try {
      ok = win.confirm(`确认回滚到快照 ${summary.snapshotId} 吗？\n将影响 ${summary.actionable.length} 个文件：${summary.affectedRels.join('、')}\n服务端会先自动创建「回滚前快照」；${dirty.length ? `当前 ${dirty.length} 个未保存文件的本地修改将保留为本地未保存修改/草稿，不会丢失。` : '当前没有未保存的本地修改。'}\n回滚不会自动构建或部署。`);
    } catch { ok = false; }
    if (!ok) return;
    planState.busy = true;
    state.snapshots.busy = true;
    renderSide();
    try {
      if (dirty.length) await flushDraftSave('pre-rollback', { force: true }).catch(() => false);
      const payload = buildRollbackPayload({ snapshotId: summary.snapshotId, plan: raw, lockId: state.lock.lockId, requestId: generateRequestId() });
      const result = await api.rollback(siteId, payload);
      if (state.disposed) return;
      const rollSummary = summarizeRollbackResult(result, summary.snapshotId);
      const localDirty = new Map();
      for (const rel of dirty) if (state.files[rel]) localDirty.set(rel, state.files[rel].content);
      const before = snapshotContents(state.files);
      const openRes = await api.openPage(siteId, state.pageEntry?.id || state.page?.id || state.page.id).catch(() => null);
      if (state.disposed) return;
      if (openRes && openRes.ok === true) {
        const fresh = filesFromOpenResponse(openRes);
        if (openRes.page) state.page = openRes.page;
        state.duplicateBlockIds = openRes.duplicateBlockIds || [];
        for (const rel of Object.keys(fresh)) {
          if (localDirty.has(rel) && !fresh[rel].readOnly) fresh[rel].content = localDirty.get(rel);
        }
        state.files = fresh;
      } else {
        for (const item of result?.files || []) {
          const file = state.files[item.rel];
          if (!file) continue;
          if (item.exists) {
            file.baseline = { sha256: item.sha256, size: Number.isFinite(item.size) ? item.size : 0 };
            file.sha256 = item.sha256; file.size = Number.isFinite(item.size) ? item.size : 0;
            file.mtimeMs = Number.isFinite(item.mtimeMs) ? item.mtimeMs : file.mtimeMs; file.exists = true;
          } else {
            file.baseline = null; file.sha256 = null; file.size = 0; file.exists = false;
            if (!localDirty.has(item.rel)) file.content = '';
          }
        }
      }
      const after = snapshotContents(state.files);
      state.history.push({
        label: `回滚到快照 ${summary.snapshotId}`, coalesceKey: `rollback:${Date.now()}`,
        before, after,
        undo: () => { restoreContents(state.files, before); },
        redo: () => { restoreContents(state.files, after); },
      });
      state.snapshots.plan = null;
      state.snapshots.busy = false;
      planState.busy = false;
      state.snapshots.message = rollSummary.message + (localDirty.size ? ` 未保存的 ${localDirty.size} 个文件本地修改已保留。` : '');
      state.lastError = null; state.lastSaved = null;
      state.notice = { type: 'ok', message: state.snapshots.message };
      refreshModel();
      syncOfflineCacheNow('rollback').catch(() => {});
      await loadSnapshots();
      if (dirtyRels().length) { state.draft.dirty = true; scheduleDraftSave('post-rollback'); }
      else {
        try { await draftStore.remove({ siteId, pageId: draftPageId() }); } catch { /* ignore */ }
        state.draft = { ...state.draft, saved: false, savedAt: 0, dirty: false, record: null };
      }
      renderToolbar(); renderBanner(); renderOutline(); renderSide(); renderCanvasBar(); injectCanvas();
    } catch (error) {
      if (state.disposed) return;
      state.snapshots.busy = false;
      planState.busy = false;
      const info = describeSaveError(error);
      noteNetworkFailure(error);
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      state.snapshots.plan = null;
      state.snapshots.message = '';
      state.snapshots.error = `回滚失败：${info.title} ${info.message}（${info.code || error?.code || ''}）`;
      renderSide(); renderBanner(); renderToolbar();
    }
  }

  async function deleteSnapshotById(snapshotId) {
    if (!snapshotId || state.snapshots.busy) return;
    const check = canDeleteSnapshot(snapshotId, state.snapshots.items);
    if (!check.allowed) { state.snapshots.message = check.reason; renderSide(); return; }
    let ok = false;
    try { ok = win.confirm(`确认删除快照 ${snapshotId} 吗？删除后该快照记录将不可恢复（不会影响当前磁盘文件；最新快照与服务端保留策略仍受保护）。`); } catch { ok = false; }
    if (!ok) return;
    state.snapshots.busy = true;
    renderSide();
    try {
      await api.deleteSnapshot(siteId, snapshotId);
      if (state.disposed) return;
      state.snapshots.busy = false;
      state.snapshots.selectedId = '';
      state.snapshots.detail = null;
      state.snapshots.diff = null;
      state.snapshots.plan = null;
      state.snapshots.message = `已删除快照 ${snapshotId}。`;
      await loadSnapshots();
    } catch (error) {
      if (state.disposed) return;
      state.snapshots.busy = false;
      state.snapshots.error = `删除快照失败：${error?.message || '未知错误'}`;
    }
    renderSide();
  }

  function openHistoryTab() {
    state.rightTab = 'history';
    state.snapshots.error = '';
    renderSide();
    if (!state.snapshots.loaded || !state.snapshots.loading) loadSnapshots();
  }

  /* ----------------------------- 真实预览（Phase 3B） ----------------------------- */

  function setPreviewState(patch) {
    state.preview = { ...state.preview, ...patch };
  }

  function openPreviewTab() {
    state.rightTab = 'preview';
    state.preview.openError = '';
    renderSide();
    if (!state.preview.previews.loaded && !state.preview.previews.loading) loadPreviews();
  }

  async function loadPreviews({ silent = false } = {}) {
    if (state.disposed || typeof api.listPreviews !== 'function') return;
    if (state.preview.previews.loading) return;
    setPreviewState({ previews: { ...state.preview.previews, loading: true } });
    if (state.rightTab === 'preview') renderSide();
    try {
      const res = await api.listPreviews(siteId);
      if (state.disposed) return;
      const model = buildPreviewListModel(res, state.preview.result?.previewId || '');
      setPreviewState({ previews: { loaded: true, loading: false, error: '', items: model.items, retention: model.retention } });
    } catch (error) {
      if (state.disposed) return;
      noteNetworkFailure(error);
      const info = describePreviewError(error);
      setPreviewState({ previews: { ...state.preview.previews, loaded: true, loading: false, error: `${info.title}：${info.message}` } });
    }
    if (state.rightTab === 'preview') renderSide();
    else renderToolbar();
  }

  function previewPageIdValue() {
    return String(state.pageEntry?.id || state.page?.id || state.page?.rel || draftPageId());
  }

  /** 点击「真实预览」：收集当前全部脏文件（无脏提交空数组）→ POST preview-build → 启动自封装轮询；不保存、不部署 */
  async function startPreviewBuild() {
    if (state.disposed) return false;
    if (state.preview.status === 'submitting' || state.preview.status === 'running') return false;
    const reason = previewBlockReason({ lock: state.lock, taskBusy: state.taskBusy, status: state.preview.status, offline: isOffline() });
    if (reason) {
      setNotice('error', `无法构建真实预览：${reason}`);
      return false;
    }
    refreshModel();
    const dirty = dirtyRels();
    const pageId = previewPageIdValue();
    let template;
    try {
      template = buildPreviewPayload({
        pageId, lockId: state.lock.lockId, files: state.files, dirtyRels: dirty, requestId: 'pending',
      });
    } catch (error) {
      const info = describePreviewError(error);
      setPreviewState({ status: 'error', error: info, job: null, logs: [], result: null, canceling: false, cancelError: '' });
      state.notice = { type: 'error', message: `真实预览失败：${info.title} — ${info.message}` };
      state.rightTab = 'preview';
      renderToolbar(); renderBanner(); renderSide();
      return false;
    }
    const key = previewAttemptKey(template);
    const picked = pickPreviewRequestId({
      previous: state.preview.attempt,
      payload: template,
      generate: generateRequestId,
    });
    const requestId = picked.requestId;
    const payload = { ...template, requestId };
    const submittedAt = Date.now();
    // 结束旧的轮询器（单飞：同一时间只允许一个预览任务）
    try { state.preview.poller?.stop?.(); } catch { /* ignore */ }
    setPreviewState({
      status: 'submitting', jobId: '', requestId, pageId,
      submittedAt, submittedDirty: [...dirty], submittedFiles: payload.files.map((f) => f.rel),
      logs: [], seq: 0, total: 0, job: null, poller: null,
      canceling: false, cancelError: '', openError: '', copyMessage: '',
      result: null, error: null, logExpanded: false,
      attempt: { key, requestId, reusable: false },
    });
    state.rightTab = 'preview';
    state.notice = { type: 'info', message: `正在提交真实预览构建（${dirty.length ? `${dirty.length} 个未保存草稿文件` : '无未保存修改，使用已保存状态'}；不会保存站点或部署）…` };
    state.lastError = null;
    renderToolbar();
    renderBanner();
    renderSide();
    try {
      const res = await api.previewBuild(siteId, payload);
      if (state.disposed) return false;
      if (!res || res.ok !== true || !res.jobId) throw new Error('预览构建响应异常');
      setPreviewState({
        status: 'running', jobId: String(res.jobId),
        submittedFiles: payload.files.map((f) => f.rel),
        attempt: { key, requestId, reusable: false, jobId: String(res.jobId) },
        reused: Boolean(res.reused),
      });
      state.notice = null;
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview') renderSide();
      startPreviewPolling(String(res.jobId));
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describePreviewError(error);
      // 仅网络错误（响应丢失、任务可能已创建）保留同一 requestId 供重试幂等；其它错误清空 attempt（下次新 ID）
      const reusableAttempt = info.code === 'NETWORK' ? { key, requestId, reusable: true } : null;
      setPreviewState({ status: 'error', error: info, result: null, poller: null, canceling: false, cancelError: '', attempt: reusableAttempt });
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      if (info.code === 'SITE_BUSY') state.taskBusy = true;
      state.notice = { type: 'error', message: `真实预览失败：${info.title} — ${info.message}` };
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview') renderSide();
      return false;
    }
  }

  function startPreviewPolling(jobId) {
    const poller = createPreviewJobPoller({
      api, jobId, since: 0, intervalMs: PREVIEW_POLL_INTERVAL_MS, maxFailures: 5,
      setTimeoutFn, clearTimeoutFn,
      onUpdate: (snap) => {
        if (state.disposed || state.preview.jobId !== jobId) return;
        const job = snap.job || null;
        const derived = derivePreviewProgress({ job, logs: snap.logs });
        setPreviewState({
          status: job?.status === 'running' ? 'running' : state.preview.status,
          logs: snap.logs, seq: snap.seq, total: snap.total, job,
          pollFailures: snap.pollFailures || 0, pollError: snap.pollError || '',
        });
        void derived;
        renderToolbar();
        if (state.rightTab === 'preview') renderSide();
      },
      onDone: (snap) => {
        if (state.disposed || state.preview.jobId !== jobId) return;
        const job = snap.job || null;
        const terminal = String(job?.status || 'error');
        setPreviewState({ logs: snap.logs, seq: snap.seq, total: snap.total, job, poller: null, attempt: null, canceling: false });
        if (terminal === 'success') {
          const result = buildPreviewResultModel({
            job, logs: snap.logs, siteId,
            submittedAt: state.preview.submittedAt,
            submittedDirty: state.preview.submittedDirty,
            submittedFiles: state.preview.submittedFiles,
          });
          setPreviewState({
            status: 'success', result, error: null,
            lastMessage: result.ok ? `预览构建成功：${result.previewUrl}` : (result.error || '预览结果异常'),
          });
          state.notice = result.ok
            ? { type: 'ok', message: `真实预览构建成功（基于提交预览时的草稿）：${result.previewUrl}` }
            : { type: 'error', message: `真实预览结果异常：${result.error || '缺少合法预览地址'}` };
          loadPreviews({ silent: true }).catch(() => {});
        } else if (terminal === 'canceled') {
          setPreviewState({ status: 'canceled', result: null, error: null, lastMessage: '预览构建已取消' });
          state.notice = { type: 'info', message: '预览构建已取消；旧预览已保留，本地修改与草稿未丢失，可重新构建。' };
          loadPreviews({ silent: true }).catch(() => {});
        } else {
          const info = describePreviewError({ code: job?.errorCode || 'BUILD_FAILED', message: job?.error || '' });
          setPreviewState({ status: 'error', result: null, error: info, lastMessage: info.title });
          state.notice = { type: 'error', message: `真实预览构建失败：${info.title} — ${info.message}` };
        }
        renderToolbar();
        renderBanner();
        if (state.rightTab === 'preview') renderSide();
      },
      onError: (error, snap) => {
        if (state.disposed || state.preview.jobId !== jobId) return;
        noteNetworkFailure(error);
        const info = describePreviewError({ code: 'POLL_FAILED', message: error?.message || '' });
        setPreviewState({
          status: 'error', poller: null, attempt: null, canceling: false,
          logs: snap?.logs || state.preview.logs, job: snap?.job || state.preview.job,
          error: info, result: null, lastMessage: info.title,
        });
        state.notice = { type: 'error', message: `无法读取预览任务状态：${info.title} — ${info.message}` };
        renderToolbar();
        renderBanner();
        if (state.rightTab === 'preview') renderSide();
      },
    });
    setPreviewState({ poller });
    poller.start();
  }

  async function cancelPreviewBuildRun() {
    if (state.disposed) return false;
    const p = state.preview;
    if (!p.jobId || !['running', 'submitting'].includes(p.status) || p.canceling) return false;
    if (state.lock.status !== 'held' || !state.lock.lockId) {
      setPreviewState({ cancelError: '未持有写锁，无法取消预览构建（任务可能仍在后台结束；本地编辑与草稿已保留）。' });
      if (state.rightTab === 'preview') renderSide();
      return false;
    }
    setPreviewState({ canceling: true, cancelError: '' });
    renderToolbar();
    if (state.rightTab === 'preview') renderSide();
    try {
      const res = await api.cancelPreviewBuild(siteId, p.jobId, { lockId: state.lock.lockId });
      if (state.disposed) return false;
      setPreviewState({ canceling: false, cancelError: '' });
      if (res && res.canceled) {
        state.notice = { type: 'info', message: '已请求取消预览构建，正在确认取消状态…' };
        // 立即补一次轮询，尽快显示 canceled
        try { state.preview.poller?.pollNow?.(); } catch { /* ignore */ }
      } else {
        state.notice = { type: 'info', message: '预览任务已结束或无法取消（可能已完成）。' };
      }
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describePreviewError(error);
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      setPreviewState({ canceling: false, cancelError: `取消失败：${info.title} — ${info.message}` });
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview') renderSide();
      return false;
    }
  }

  function openPreviewResult(url = '') {
    const targetUrl = url || state.preview.result?.previewUrl || '';
    const res = openPreviewWindow({ url: targetUrl, siteId, win });
    if (!res.ok) {
      setPreviewState({ openError: res.reason || '无法打开独立预览' });
      state.notice = { type: 'error', message: res.reason || '无法打开独立预览' };
      renderBanner();
      if (state.rightTab === 'preview') renderSide();
      return false;
    }
    setPreviewState({ openError: '' });
    state.notice = { type: 'info', message: '已在新标签页打开独立预览（noopener，不泄漏 opener）。' };
    renderBanner();
    if (state.rightTab === 'preview') renderSide();
    return true;
  }

  async function copyPreviewLink(url = '') {
    const targetUrl = url || state.preview.result?.previewUrl || '';
    if (!targetUrl) return false;
    const ok = await copyPreviewText({ text: targetUrl, navigator: win.navigator, doc });
    if (state.disposed) return false;
    const message = ok ? `已复制预览链接：${targetUrl}` : `无法自动复制，请手动复制预览链接：${targetUrl}`;
    setPreviewState({ copyMessage: message });
    state.notice = { type: ok ? 'ok' : 'warn', message };
    renderBanner();
    if (state.rightTab === 'preview') renderSide();
    return ok;
  }

  /* ----------------------------- 模板库 / 导入预检 / 计划 / 应用（Phase 4B） ----------------------------- */

  function setTemplateState(patch) {
    state.templates = { ...state.templates, ...patch };
  }

  function setTemplateImportState(patch) {
    state.templates = { ...state.templates, importState: { ...state.templates.importState, ...patch } };
  }

  function setTemplateApplyState(patch) {
    state.templates = { ...state.templates, apply: { ...state.templates.apply, ...patch } };
  }

  function setTemplateDeleteState(patch) {
    state.templates = { ...state.templates, deleteState: { ...state.templates.deleteState, ...patch } };
  }

  function templateByKey(key) {
    if (!key) return null;
    const found = state.templates.items.find((t) => t.key === key);
    if (found) return found;
    if (state.templates.detail.data && state.templates.detail.key === key) return state.templates.detail.data;
    return null;
  }

  /**
   * 站点层级/能力层面的模板应用禁用原因（空字符串表示未被站点级能力阻止）：
   * - capabilities.templates=false（L1-old / 无契约 L2a / L2b 等）：本地直接给出层级原因；
   * - 后端 GET /templates 返回顶层 compatible:false / incompatibleReason：优先原样使用后端原因。
   */
  function templateSiteBlockedReason() {
    if (!templatesCapabilitySupported) {
      return state.templates.siteIncompatibleReason || templateLevelUnsupportedReason(siteLevel);
    }
    if (state.templates.siteCompatible === false || state.templates.siteIncompatibleReason) {
      return state.templates.siteIncompatibleReason || templateLevelUnsupportedReason(siteLevel);
    }
    return '';
  }

  function templateCurrentPageId() {
    return String(state.pageEntry?.id || state.page?.id || state.page?.rel || draftPageId());
  }

  function templateApplyTarget() {
    const apply = state.templates.apply;
    const key = apply.templateKey || state.templates.selectedKey;
    if (!key) return null;
    if (state.templates.detail.data && state.templates.detail.key === key) return state.templates.detail.data;
    return state.templates.items.find((t) => t.key === key) || null;
  }

  function templateApplyContext() {
    const template = templateApplyTarget();
    const apply = state.templates.apply;
    const scope = apply.scope && template && Array.isArray(template.scope) && template.scope.includes(apply.scope)
      ? apply.scope
      : (template ? defaultTemplateScope(template) : '');
    return {
      template,
      scope,
      pageId: templateCurrentPageId(),
      lock: state.lock,
      taskBusy: state.taskBusy,
      siteId,
      planning: apply.planning,
      applying: apply.applying,
      templatesSupported: templatesCapabilitySupported,
      siteIncompatibleReason: state.templates.siteIncompatibleReason || templateSiteBlockedReason(),
      level: siteLevel,
    };
  }

  function openTemplatesTab() {
    state.rightTab = 'templates';
    renderSide();
    if (!state.templates.loaded && !state.templates.loading) loadTemplates().catch(() => {});
  }

  async function loadTemplates({ silent = false } = {}) {
    if (state.disposed) return false;
    if (typeof api.listTemplates !== 'function') {
      setTemplateState({ loaded: true, loading: false, error: '当前环境不支持模板库接口' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    if (state.templates.loading) return false;
    setTemplateState({ loading: true, error: '' });
    if (!silent && state.rightTab === 'templates') renderSide();
    try {
      const res = await api.listTemplates(siteId);
      if (state.disposed) return false;
      const model = normalizeTemplateList(res, { templatesSupported: templatesCapabilitySupported, level: siteLevel });
      setTemplateState({
        loaded: true, loading: false, error: '',
        items: model.items, builtinCount: model.builtinCount, importedCount: model.importedCount,
        siteCompatible: model.siteCompatible, siteIncompatibleReason: model.siteIncompatibleReason,
        templatesSupported: model.templatesSupported,
      });
      for (const item of model.items) {
        if (item.hasThumbnail) loadTemplateThumbnail(item).catch(() => {});
      }
      if (state.rightTab === 'templates') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describeTemplateError(error);
      if (info.code === TEMPLATE_LEVEL_UNSUPPORTED_CODE) {
        setTemplateState({ siteCompatible: false, siteIncompatibleReason: `当前站点层级不支持模板应用（${String(error?.message || '后端返回 TEMPLATE_LEVEL_UNSUPPORTED')}）` });
      }
      setTemplateState({ loaded: true, loading: false, error: `${info.title}：${info.message}` });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  function setTemplateThumbnail(key, value) {
    state.templates = { ...state.templates, thumbnails: { ...state.templates.thumbnails, [key]: value } };
  }

  async function loadTemplateThumbnail(item) {
    if (!item || !item.key || !item.thumbnailPath || state.templates.thumbnails[item.key]) return;
    if (typeof api.fetchTemplateAsset !== 'function') return;
    if (!win || !win.URL || typeof win.URL.createObjectURL !== 'function') return;
    setTemplateThumbnail(item.key, { url: '', loading: true, error: '' });
    try {
      const response = await api.fetchTemplateAsset(item.id, item.version, item.thumbnailPath);
      if (state.disposed) return;
      const blob = await response.blob();
      if (state.disposed) return;
      const url = win.URL.createObjectURL(blob);
      setTemplateThumbnail(item.key, { url, loading: false, error: '' });
    } catch (error) {
      if (state.disposed) return;
      const info = describeTemplateError(error);
      setTemplateThumbnail(item.key, { url: '', loading: false, error: info.title || info.message || '缩略图加载失败' });
    }
    if (state.rightTab === 'templates') renderSide();
  }

  async function openTemplateDetail(key, { forApply = false } = {}) {
    if (state.disposed) return false;
    const item = templateByKey(key);
    if (!item) return false;
    state.rightTab = 'templates';
    const sameDetail = state.templates.detail.key === key && state.templates.detail.data;
    const keep = sameDetail ? state.templates.detail : { key, loading: true, error: null, data: null, previewDoc: '' };
    setTemplateState({ selectedKey: key, detail: keep, notice: { type: '', message: '' } });
    if (forApply) {
      setTemplateApplyState({
        templateKey: key, scope: defaultTemplateScope(item), pageId: templateCurrentPageId(),
        plan: null, planError: null, error: null, result: null, dirtyGuard: null, attempt: null, message: '',
      });
    }
    if (sameDetail || typeof api.getTemplateDetail !== 'function') {
      if (typeof api.getTemplateDetail !== 'function') {
        setTemplateState({ detail: { key, loading: false, error: describeTemplateError({ code: 'TEMPLATE_NOT_FOUND', message: '当前环境不支持模板详情接口' }), data: null, previewDoc: '' } });
      }
      renderSide();
      return true;
    }
    renderSide();
    try {
      const res = await api.getTemplateDetail(item.id, item.version, siteId);
      if (state.disposed || state.templates.selectedKey !== key) return false;
      const data = normalizeTemplateDetail(res);
      if (!data) throw Object.assign(new Error('模板详情响应异常'), { code: 'TEMPLATE_INVALID' });
      const previewDoc = buildTemplatePreviewDoc({ detail: data });
      setTemplateState({ detail: { key, loading: false, error: null, data, previewDoc } });
    } catch (error) {
      if (state.disposed || state.templates.selectedKey !== key) return false;
      setTemplateState({ detail: { key, loading: false, error: describeTemplateError(error), data: null, previewDoc: '' } });
    }
    if (state.rightTab === 'templates') renderSide();
    return true;
  }

  function closeTemplateDetail() {
    const key = state.templates.selectedKey;
    setTemplateState({ selectedKey: '', detail: { key: '', loading: false, error: null, data: null, previewDoc: '' } });
    if (key && state.templates.apply.templateKey === key) {
      setTemplateApplyState({ templateKey: '', scope: '', plan: null, planError: null, error: null, dirtyGuard: null, attempt: null, message: '' });
    }
    if (state.rightTab === 'templates') renderSide();
  }

  function openTemplateApply(key) {
    const item = templateByKey(key);
    if (!item) return false;
    const siteBlockedReason = templateSiteBlockedReason();
    if (siteBlockedReason) {
      // 站点层级/能力不支持模板应用：不请求详情（forApply）也不进入应用表单；模板库查看/管理仍可用
      state.rightTab = 'templates';
      setTemplateState({ notice: { type: 'error', message: `当前站点层级不支持模板应用：${siteBlockedReason}；可查看详情、导入与删除模板，但不能生成计划或应用。` } });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    state.rightTab = 'templates';
    openTemplateDetail(key, { forApply: true }).catch(() => {});
    return true;
  }

  function setTemplateScope(scope) {
    const ctx = templateApplyContext();
    if (!ctx.template || !Array.isArray(ctx.template.scope) || !ctx.template.scope.includes(scope)) return;
    setTemplateApplyState({
      scope, plan: null, planError: null, error: null, dirtyGuard: null, attempt: null, message: '',
    });
    if (state.rightTab === 'templates') renderSide();
  }

  async function readTemplateFileBase64(file) {
    if (!file || typeof file.arrayBuffer !== 'function') {
      throw Object.assign(new Error('当前浏览器不支持读取所选文件'), { code: 'TEMPLATE_INVALID' });
    }
    const buffer = await file.arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  }

  /** 本地选择 .zip / 文件夹 → 客户端大小/路径预检 → base64 → dryRun 预检（不上传网络、不写日志/草稿/本地存储） */
  async function handleTemplateImportFiles(fileList, kind = 'zip') {
    if (state.disposed || state.templates.importState.busy) return false;
    if (isOffline()) {
      const info = describeTemplateError({ code: 'OFFLINE' });
      state.rightTab = 'templates';
      setTemplateImportState({ busy: false, phase: 'error', preflight: null, warnings: [], errors: [], error: info, message: '' });
      if (state.shellMounted) renderSide();
      return false;
    }
    const entries = Array.from(fileList || []).map((file) => ({
      file,
      name: String(file?.name || ''),
      size: Number.isFinite(Number(file?.size)) ? Number(file.size) : 0,
      path: String(file?.webkitRelativePath || file?.name || '').replaceAll('\\', '/'),
    }));
    state.rightTab = 'templates';
    const selection = validateLocalTemplateSelection({ kind, files: entries.map((e) => ({ name: e.name, size: e.size, path: e.path })) });
    const displayName = kind === 'zip'
      ? (entries[0]?.name || '未选择文件')
      : (entries[0]?.path?.split('/')[0] || entries[0]?.name || '未选择文件夹');
    if (!selection.ok) {
      pendingTemplateImport = null;
      const info = describeTemplateError({ code: 'TEMPLATE_INVALID', message: selection.errors[0] || '模板包校验失败', details: { errors: selection.errors } });
      setTemplateImportState({
        busy: false, phase: 'error', fileName: displayName, kind: selection.kind || kind,
        sizeText: formatTemplateBytes(selection.totalBytes), preflight: null, warnings: [], errors: selection.errors,
        error: info, message: '',
      });
      renderSide();
      return false;
    }
    setTemplateImportState({
      busy: true, phase: 'preflighting', fileName: displayName, kind: selection.kind,
      sizeText: formatTemplateBytes(selection.totalBytes), preflight: null, warnings: [], errors: [], error: null,
      message: '正在本地读取并预检模板包（仅本地 dryRun 校验，不联网）…',
    });
    renderSide();
    try {
      let payload;
      if (kind === 'zip') {
        const base64 = await readTemplateFileBase64(entries[0].file);
        payload = buildTemplateImportRequest({ kind: 'zip', fileName: entries[0].name, base64, dryRun: true });
      } else {
        const files = [];
        for (const entry of entries) {
          const base64 = await readTemplateFileBase64(entry.file);
          files.push({ path: entry.path, base64 });
        }
        payload = buildTemplateImportRequest({ kind: 'files', fileName: displayName, files, dryRun: true });
      }
      if (state.disposed) return false;
      const sizeCheck = checkTemplateImportJsonSize(payload);
      if (!sizeCheck.ok) {
        pendingTemplateImport = null;
        const info = describeTemplateError({ code: 'PAYLOAD_TOO_LARGE', message: sizeCheck.error, status: 413 });
        setTemplateImportState({ busy: false, phase: 'error', preflight: null, warnings: [], errors: [sizeCheck.error], error: info, message: '' });
        renderSide();
        return false;
      }
      pendingTemplateImport = payload;
      const res = await api.importTemplate(payload);
      if (state.disposed) return false;
      const preflight = buildTemplateImportPreflight(res, { fileName: displayName, kind });
      if (!preflight.ok) throw Object.assign(new Error(preflight.message || '预检未通过'), { code: 'TEMPLATE_INVALID' });
      setTemplateImportState({
        busy: false, phase: 'preflight-ok', preflight, warnings: preflight.warnings, errors: [], error: null,
        message: preflight.message,
      });
      if (state.rightTab === 'templates') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      pendingTemplateImport = null;
      const info = describeTemplateError(error);
      setTemplateImportState({ busy: false, phase: 'error', preflight: null, warnings: info.warnings, errors: info.errors, error: info, message: '' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  async function confirmTemplateImport() {
    const payload = pendingTemplateImport;
    const importState = state.templates.importState;
    if (state.disposed || !payload || importState.busy || importState.phase !== 'preflight-ok') return false;
    setTemplateImportState({ busy: true, phase: 'importing', error: null, errors: [], message: '正在导入本地模板库（不会修改已应用站点的文件）…' });
    if (state.rightTab === 'templates') renderSide();
    try {
      const res = await api.importTemplate({ ...payload, dryRun: false });
      if (state.disposed) return false;
      const result = buildTemplateImportResult(res, { fileName: payload.fileName || importState.fileName || '' });
      pendingTemplateImport = null;
      setTemplateImportState({
        busy: false, phase: 'done', preflight: null, error: null, errors: [], warnings: result.warnings,
        message: result.message,
      });
      setTemplateState({ notice: { type: 'ok', message: result.message } });
      state.notice = { type: 'ok', message: result.message };
      await loadTemplates({ silent: true });
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      pendingTemplateImport = null;
      const info = describeTemplateError(error);
      setTemplateImportState({ busy: false, phase: 'error', preflight: null, warnings: info.warnings, errors: info.errors, error: info, message: '' });
      state.notice = { type: 'error', message: `模板导入失败：${info.title} — ${info.message}（模板库与站点未改变）` };
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  function cancelTemplateImport() {
    pendingTemplateImport = null;
    setTemplateImportState({
      busy: false, phase: 'idle', fileName: '', kind: '', sizeText: '', preflight: null,
      warnings: [], errors: [], error: null, message: '',
    });
    if (state.rightTab === 'templates') renderSide();
  }

  async function deleteTemplateItem(key) {
    if (state.disposed || state.templates.deleteState.busyKey) return false;
    const item = templateByKey(key);
    if (!item) return false;
    if (item.builtin) {
      setTemplateDeleteState({ error: '内置模板只读，不可删除' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    let ok = false;
    try {
      ok = win.confirm(`确认删除已导入模板「${item.name}」（${item.id}@${item.version}）吗？\n删除仅移除本地模板库条目，不会修改已应用到站点的文件。`);
    } catch { ok = false; }
    if (!ok) return false;
    setTemplateDeleteState({ busyKey: key, error: null });
    if (state.rightTab === 'templates') renderSide();
    try {
      await api.deleteTemplate(item.id, item.version);
      if (state.disposed) return false;
      setTemplateDeleteState({ busyKey: '', error: null });
      const message = `已删除导入模板 ${item.id}@${item.version}；不影响已应用模板的站点文件。`;
      setTemplateState({ notice: { type: 'ok', message } });
      state.notice = { type: 'ok', message };
      if (state.templates.selectedKey === key) {
        setTemplateState({ selectedKey: '', detail: { key: '', loading: false, error: null, data: null, previewDoc: '' } });
        if (state.templates.apply.templateKey === key) {
          setTemplateApplyState({ templateKey: '', scope: '', plan: null, planError: null, error: null, dirtyGuard: null, attempt: null, message: '' });
        }
      }
      await loadTemplates({ silent: true });
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describeTemplateError(error);
      setTemplateDeleteState({ busyKey: '', error: `${info.title}：${info.message}` });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  async function requestTemplatePlan() {
    if (state.disposed) return false;
    const ctx = templateApplyContext();
    if (!ctx.template) return false;
    const reason = templateApplyDisabledReason({
      template: ctx.template, scope: ctx.scope, lock: state.lock, taskBusy: state.taskBusy,
      pageId: ctx.pageId, siteId, planning: ctx.planning, applying: ctx.applying, offline: isOffline(),
      templatesSupported: ctx.templatesSupported, siteIncompatibleReason: ctx.siteIncompatibleReason, level: ctx.level,
    });
    if (reason) {
      const siteBlocked = Boolean(templateSiteBlockedReason());
      const info = describeTemplateError({ code: siteBlocked ? TEMPLATE_LEVEL_UNSUPPORTED_CODE : 'TEMPLATE_BLOCKED', message: reason });
      if (!siteBlocked) info.title = '暂时无法应用模板';
      setTemplateApplyState({ planError: info, error: null, message: '' });
      if (siteBlocked) {
        state.notice = { type: 'error', message: `当前站点层级不支持模板应用：${reason}（未生成计划、未修改任何文件；本地编辑与草稿已保留）` };
      }
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    const dirty = dirtyRels();
    if (dirty.length) {
      setTemplateApplyState({
        dirtyGuard: { action: 'plan', dirtyRels: [...dirty], scope: ctx.scope, templateKey: ctx.template.key || `${ctx.template.id}@${ctx.template.version}` },
        planError: null, error: null, message: '',
      });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    return runTemplatePlan();
  }

  async function runTemplatePlan() {
    if (state.disposed) return false;
    const ctx = templateApplyContext();
    if (!ctx.template) return false;
    // 站点层级/能力与禁用条件兜底：即使绕过按钮直接调用也不发 plan 请求
    const preBlocked = templateApplyDisabledReason({
      template: ctx.template, scope: ctx.scope, lock: state.lock, taskBusy: state.taskBusy,
      pageId: ctx.pageId, siteId, planning: ctx.planning, applying: ctx.applying, offline: isOffline(),
      templatesSupported: ctx.templatesSupported, siteIncompatibleReason: ctx.siteIncompatibleReason, level: ctx.level,
    });
    if (preBlocked) {
      const siteBlocked = Boolean(templateSiteBlockedReason());
      const info = describeTemplateError({ code: siteBlocked ? TEMPLATE_LEVEL_UNSUPPORTED_CODE : 'TEMPLATE_BLOCKED', message: preBlocked });
      if (!siteBlocked) info.title = '暂时无法应用模板';
      setTemplateApplyState({ planning: false, plan: null, planError: info, error: null, message: '' });
      if (siteBlocked) state.notice = { type: 'error', message: `当前站点层级不支持模板应用：${preBlocked}（未生成计划、未修改任何文件；本地编辑与草稿已保留）` };
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    let payload;
    try {
      payload = buildTemplatePlanPayload({ siteId, template: ctx.template, scope: ctx.scope, pageId: ctx.pageId, lockId: state.lock.lockId });
    } catch (error) {
      const info = describeTemplateError(error);
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      setTemplateApplyState({ planning: false, plan: null, planError: info, error: null, message: '' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    setTemplateApplyState({
      planning: true, plan: null, planError: null, error: null, dirtyGuard: null, attempt: null,
      message: '正在生成应用计划（不会改动任何文件，也不会自动构建/部署）…',
    });
    renderToolbar();
    if (state.rightTab === 'templates') renderSide();
    try {
      const res = await api.planTemplate(payload);
      if (state.disposed) return false;
      const plan = normalizeTemplatePlan(res);
      if (!plan.planId) throw Object.assign(new Error('模板计划响应异常'), { code: 'INVALID_PLAN_ID' });
      setTemplateApplyState({ planning: false, plan, planError: null, error: null, result: null, message: '' });
      state.notice = {
        type: 'info',
        message: `已生成模板应用计划：${plan.changes.length} 项变更、${plan.impacts.length} 个受影响页面${plan.warnings.length ? `、${plan.warnings.length} 条提醒` : ''}；确认后才会应用（不会自动构建或部署）。`,
      };
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describeTemplateError(error);
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      if (info.code === 'SITE_BUSY') state.taskBusy = true;
      if (info.code === TEMPLATE_LEVEL_UNSUPPORTED_CODE) {
        setTemplateState({ siteCompatible: false, siteIncompatibleReason: `当前站点层级不支持模板应用（${String(error?.message || '后端返回 TEMPLATE_LEVEL_UNSUPPORTED')}）` });
      }
      setTemplateApplyState({ planning: false, plan: null, planError: info, error: null, message: '' });
      state.notice = { type: 'error', message: `生成模板应用计划失败：${info.title} — ${info.message}（本地编辑与草稿已保留）` };
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  async function saveAndContinueTemplateGuard() {
    if (state.disposed || state.saving) return false;
    const guard = state.templates.apply.dirtyGuard;
    if (!guard) return false;
    state.notice = { type: 'info', message: '正在保存当前未保存修改，保存完成后将继续生成模板应用计划…' };
    renderBanner();
    await save();
    if (state.disposed) return false;
    if (state.lastError || state.saving || state.conflict || dirtyRels().length) {
      const detail = state.conflict
        ? '保存时发生文件冲突，请先解决冲突后再应用模板。'
        : state.lastError
          ? `保存失败：${state.lastError.title || state.lastError.message || '未知错误'}。`
          : `仍有 ${dirtyRels().length} 个未保存文件。`;
      setTemplateApplyState({
        dirtyGuard: guard,
        error: {
          code: 'SAVE_FAILED', title: '保存未完成，已暂停模板应用', message: `${detail}未继续应用模板，本地修改与草稿已保留。`,
          hint: '请先解决保存问题或冲突，再重新生成模板应用计划；不会静默丢弃/覆盖本地修改。', errors: [], warnings: [], keepLocal: true, retryable: true, status: 0,
        },
      });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    setTemplateApplyState({ dirtyGuard: null, error: null, message: '' });
    return runTemplatePlan();
  }

  function cancelTemplateDirtyGuard() {
    if (!state.templates.apply.dirtyGuard) return;
    setTemplateApplyState({ dirtyGuard: null });
    state.notice = { type: 'info', message: '已取消模板应用；本地修改与草稿保持不变，不会丢弃任何编辑。' };
    renderBanner();
    if (state.rightTab === 'templates') renderSide();
  }

  async function confirmTemplateApply() {
    if (state.disposed) return false;
    const siteBlockedReason = templateSiteBlockedReason();
    if (siteBlockedReason) {
      const info = describeTemplateError({ code: TEMPLATE_LEVEL_UNSUPPORTED_CODE, message: siteBlockedReason });
      setTemplateApplyState({ error: info, message: '' });
      state.notice = { type: 'error', message: `应用模板失败：${info.title} — ${info.message}（本地编辑与草稿已保留）` };
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    const apply = state.templates.apply;
    const plan = apply.plan;
    if (!plan || !plan.planId || apply.applying) return false;
    if (state.lock.status !== 'held' || !state.lock.lockId) {
      const info = describeTemplateError({ code: 'LOCK_LOST', message: '未持有写锁，无法应用模板' });
      setTemplateApplyState({ error: info, message: '' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    if (state.taskBusy) {
      const info = describeTemplateError({ code: 'SITE_BUSY', message: '站点有任务正在进行' });
      setTemplateApplyState({ error: info, message: '' });
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    const dirty = dirtyRels();
    if (dirty.length) {
      setTemplateApplyState({
        dirtyGuard: { action: 'apply', dirtyRels: [...dirty], scope: apply.scope, templateKey: apply.templateKey },
        error: null, message: '',
      });
      state.notice = { type: 'error', message: '应用模板前检测到未保存的本地修改，请先保存（保存后将重新生成计划）或取消；不会静默丢弃/覆盖。' };
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
    const tpl = templateApplyTarget();
    const expected = buildTemplateApplyExpected({ plan, files: state.files });
    let attempt = null;
    let requestId = '';
    try {
      const picked = pickTemplateApplyRequestId({
        previous: apply.attempt,
        payload: { planId: plan.planId, lockId: state.lock.lockId, expected },
        generate: generateRequestId,
      });
      requestId = picked.requestId;
      attempt = { key: picked.key, requestId, reusable: false };
      const body = buildTemplateApplyPayload({ siteId, plan, lockId: state.lock.lockId, requestId, expected });
      const preservedLocal = new Map();
      for (const rel of dirtyRels()) if (state.files[rel]) preservedLocal.set(rel, state.files[rel].content);
      setTemplateApplyState({
        applying: true, error: null, message: '正在应用模板（将先创建应用前快照；不会自动构建或部署）…',
        attempt,
      });
      renderToolbar();
      if (state.rightTab === 'templates') renderSide();
      const res = await api.applyTemplate(body);
      if (state.disposed) return false;
      const result = normalizeTemplateApplyResult(res);
      if (!result.ok || !result.snapshotId) {
        throw Object.assign(new Error('模板应用响应缺少快照信息'), { code: 'TEMPLATE_APPLY_RESPONSE_INVALID' });
      }
      // 统一草稿收尾：已成功应用模板时，若有未解决的旧草稿提示，先归档为 `::pre-draft:` 副本并清除
      // prompt/plan/record（使恢复横幅与恢复入口立即失效，旧稿不能在之后恢复覆盖模板结果），
      // 随后由 cleanupDraftAfterSave() 统一处理：保留应用期间的新本地编辑并安排草稿保存，无脏内容时删除 own 草稿。
      if (state.draft.prompt || promptResolvePromise) {
        beginResolvePromptForEdit();
        await waitPromptResolved();
        if (state.disposed) return false;
      }
      // 应用期间若用户继续编辑，刷新后保留这些本地修改为未保存修改，不静默丢弃
      for (const rel of dirtyRels()) if (state.files[rel] && !preservedLocal.has(rel)) preservedLocal.set(rel, state.files[rel].content);
      let openRes = null;
      try { openRes = await api.openPage(siteId, state.pageEntry?.id || state.page?.id || state.page?.rel || state.page.id); } catch { openRes = null; }
      if (state.disposed) return false;
      const before = snapshotContents(state.files);
      if (openRes && openRes.ok === true) {
        const fresh = filesFromOpenResponse(openRes);
        if (openRes.page) state.page = openRes.page;
        state.duplicateBlockIds = openRes.duplicateBlockIds || [];
        for (const rel of Object.keys(fresh)) {
          if (preservedLocal.has(rel) && !fresh[rel].readOnly) fresh[rel].content = preservedLocal.get(rel);
        }
        state.files = fresh;
      } else {
        for (const item of result.files) {
          const file = state.files[item.rel];
          if (!file) continue;
          if (item.exists) {
            file.baseline = { sha256: item.sha256, size: item.size };
            file.sha256 = item.sha256; file.size = item.size; file.exists = true;
          } else {
            file.baseline = null; file.sha256 = null; file.size = 0; file.exists = false;
            if (!preservedLocal.has(item.rel)) file.content = '';
          }
        }
      }
      const after = snapshotContents(state.files);
      state.history.push({
        label: `应用模板 ${result.appliedTemplate.id || tpl?.id || ''}@${result.appliedTemplate.version || tpl?.version || ''}`,
        coalesceKey: `template-apply:${Date.now()}`,
        before, after,
        undo: () => { restoreContents(state.files, before); },
        redo: () => { restoreContents(state.files, after); },
      });
      state.history.markSaved();
      refreshModel();
      state.validation = validateWorkspace({ files: state.files, page: state.page });
      state.lastError = null;
      state.lastSaved = null;
      setTemplateApplyState({
        applying: false, plan: null, planError: null, error: null, dirtyGuard: null, attempt: null, message: '',
        result: {
          ...result,
          templateKey: tpl?.key || apply.templateKey,
          templateName: tpl?.name || plan.template?.name || result.appliedTemplate.id || '',
          scope: plan.scope,
          scopeLabel: plan.scopeLabel,
          pageId: plan.pageId,
          appliedAt: Date.now(),
          preservedLocalCount: preservedLocal.size,
        },
      });
      const successMessage = `模板应用成功：${result.appliedTemplate.id || tpl?.id || ''}@${result.appliedTemplate.version || tpl?.version || ''}（${plan.scope === 'page' ? '仅当前页面' : '整站'}）；应用前快照 ${result.snapshotId}；不会自动构建或部署。`;
      setTemplateState({ notice: { type: 'ok', message: successMessage } });
      state.notice = { type: 'ok', message: `已应用模板并刷新编辑器；应用前快照：${result.snapshotId}。可在模板成功结果或版本历史中回滚到该快照。${preservedLocal.size ? ` 应用期间产生的 ${preservedLocal.size} 个本地修改已保留为未保存修改。` : ''}` };
      try { await cleanupDraftAfterSave(); } catch { /* ignore */ }
      syncOfflineCacheNow('template-apply').catch(() => {});
      state.snapshots.loaded = false;
      state.snapshots.plan = null;
      state.snapshots.detail = null;
      state.snapshots.diff = null;
      // 应用成功后刷新快照历史（版本历史页签随后打开即可看到应用前快照与最新状态）
      loadSnapshots().catch(() => {});
      loadTemplates({ silent: true }).catch(() => {});
      renderToolbar();
      renderBanner();
      renderOutline();
      renderSide();
      renderCanvasBar();
      injectCanvas();
      return true;
    } catch (error) {
      if (state.disposed) return false;
      noteNetworkFailure(error);
      const info = describeTemplateError(error);
      if (info.code === 'LOCK_LOST') state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      if (info.code === 'SITE_BUSY') state.taskBusy = true;
      if (info.code === TEMPLATE_LEVEL_UNSUPPORTED_CODE) {
        setTemplateState({ siteCompatible: false, siteIncompatibleReason: `当前站点层级不支持模板应用（${String(error?.message || '后端返回 TEMPLATE_LEVEL_UNSUPPORTED')}）` });
      }
      const stale = ['PLAN_STALE', 'PLAN_EXPIRED', 'TEMPLATE_PLAN_NOT_FOUND', 'INVALID_PLAN_ID', 'CONFLICT', TEMPLATE_LEVEL_UNSUPPORTED_CODE].includes(info.code);
      const reusableAttempt = info.code === 'NETWORK' && attempt ? { ...attempt, reusable: true } : null;
      setTemplateApplyState({
        applying: false, error: info, attempt: reusableAttempt,
        plan: stale ? null : state.templates.apply.plan, message: '',
      });
      state.notice = { type: 'error', message: `应用模板失败：${info.title} — ${info.message}（本地编辑与草稿已保留）` };
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'templates') renderSide();
      return false;
    }
  }

  /** 从应用成功结果一键进入版本历史并生成回滚到应用前快照的计划（复用现有快照 plan/rollback UI） */
  async function templateStartRollback(snapshotId) {
    if (state.disposed || !snapshotId) return false;
    if (isOffline()) {
      state.rightTab = 'history';
      state.snapshots.error = '离线（仅草稿）状态下无法生成回滚计划；本地编辑与草稿已保留。';
      if (state.shellMounted) renderSide();
      return false;
    }
    state.rightTab = 'history';
    state.snapshots.error = '';
    state.snapshots.message = '';
    state.snapshots.selectedId = snapshotId;
    renderSide();
    if (!state.snapshots.loaded) await loadSnapshots();
    if (state.disposed) return false;
    if (!state.snapshots.items.some((item) => item.id === snapshotId)) {
      state.snapshots.error = `未找到应用前快照 ${snapshotId}（可能已按快照保留策略清理）；请刷新版本历史。`;
      renderSide();
      return false;
    }
    state.snapshots.selectedId = snapshotId;
    await selectSnapshot(snapshotId);
    if (state.disposed) return false;
    if (state.lock.status !== 'held' || !state.lock.lockId) {
      state.snapshots.error = '未持有写锁，无法生成回滚计划；本地修改已保留为草稿。';
      renderSide();
      return false;
    }
    await planSnapshotRollback(snapshotId);
    if (state.disposed) return false;
    state.notice = { type: 'info', message: `已打开版本历史并生成回滚计划：确认回滚后将恢复到应用前快照 ${snapshotId}（回滚前会自动再创建快照，不会自动构建或部署）。` };
    renderBanner();
    if (state.rightTab === 'history') renderSide();
    return true;
  }

  /* ----------------------------- 锁 / 状态 / 保存 ----------------------------- */

  async function refreshRemoteState() {
    try {
      const res = await api.state(siteId, {
        clientId, tabId, lockId: state.lock.lockId || undefined,
      });
      if (state.disposed || !res) return;
      state.task = res.task || state.task;
      state.taskBusy = Boolean(res.task?.busy);
      if (state.lock.status === 'held' && state.lock.lockId) {
        const info = res.lock || {};
        const mine = Boolean(info.mine) || (info.active && info.lockId === state.lock.lockId);
        if (!info.active || !mine) {
          state.lockClient?.invalidate('LOCK_LOST', '刷新状态时发现写锁已失效或被接管');
        }
      }
      renderToolbar();
      renderBanner();
      if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    } catch (error) {
      if (state.disposed) return;
      if (error?.code === 'SESSION_INVALID') { state.lastError = describeSaveError(error); renderBanner(); return; }
      noteNetworkFailure(error);
      setNotice('warn', `刷新状态失败：${error?.message || '网络错误'}`);
    }
  }

  async function reacquireOrRefresh() {
    if (isOffline()) {
      setNotice('error', '离线（仅草稿）状态下无法操作写锁；本地编辑与草稿已保留。');
      renderBanner();
      return;
    }
    if (state.lock.status === 'held' && state.lock.lockId) {
      await refreshRemoteState();
      return;
    }
    await state.lockClient?.acquire();
    await refreshRemoteState();
  }

  async function save() {
    if (state.disposed || state.saving) return;
    if (isOffline()) {
      state.notice = { type: 'error', message: '离线（仅草稿）状态下无法保存到站点；本地编辑与草稿已保留，不会排队写入或覆盖磁盘。' };
      state.lastError = null;
      renderBanner();
      return;
    }
    refreshModel();
    const dirty = dirtyRels();
    if (!state.validation.ok) {
      state.notice = { type: 'error', message: `保存前校验未通过：${state.validation.errors[0]?.message || '请先修复错误'}` };
      state.lastError = null;
      renderBanner();
      return;
    }
    if (!dirty.length) {
      state.notice = { type: 'info', message: '没有需要保存的修改。' };
      renderBanner();
      return;
    }
    if (state.lock.status !== 'held' || !state.lock.lockId) {
      state.notice = { type: 'error', message: '未持有写锁（写锁被占用、失效或获取失败），无法保存；本地修改已保留。' };
      renderBanner();
      return;
    }
    if (state.taskBusy) {
      state.notice = { type: 'error', message: '站点有任务正在进行（构建 / 预览等），暂不可保存；本地修改已保留。' };
      renderBanner();
      return;
    }
    const basePayload = buildSavePayload({
      files: state.files,
      dirtyRels: dirty,
      lockId: state.lock.lockId,
      requestId: 'pending',
      note: `页面编辑器保存：${state.page.title || state.page.rel || ''}`,
    });
    if (!basePayload) return;
    // 同一保存内容（响应丢失后重试）复用同一 requestId，保证服务端幂等去重
    const picked = pickSaveRequestId({ previous: state.saveAttempt, payload: basePayload, generate: generateRequestId });
    const payload = { ...basePayload, requestId: picked.requestId };
    state.saveAttempt = { key: picked.key, requestId: picked.requestId };
    state.saving = true;
    state.lastError = null;
    state.notice = null;
    state.lastSaved = null;
    renderToolbar();
    renderBanner();
    try {
      const result = await api.save(siteId, payload);
      if (state.disposed) return;
      if (!result || result.ok !== true) throw new Error('保存响应异常');
      state.conflict = null;
      state.lastError = null;
      state.saveAttempt = null;
      await applySaveSuccess({ result, payload, dirty });
    } catch (error) {
      if (state.disposed) return;
      state.saving = false;
      const info = describeSaveError(error);
      noteNetworkFailure(error);
      state.lastError = info;
      state.notice = null;
      state.lastSaved = null;
      if (info.code === 'LOCK_LOST') {
        state.lockClient?.invalidate('LOCK_LOST', info.detail || info.message);
      }
      if (info.code === 'SITE_BUSY') {
        state.taskBusy = true;
      }
      if (info.code === 'CONFLICT' || info.conflict) {
        const conflict = buildConflictEntries({ error, files: state.files });
        state.conflict = {
          entries: conflict.entries, diskTime: conflict.diskTime, ready: false, busy: false, error: '',
        };
        // 冲突期间先落盘草稿，确保本地修改不丢
        scheduleDraftSave('conflict');
        renderToolbar();
        renderBanner();
        renderSide();
        await loadConflictDisk();
        return;
      }
      renderToolbar();
      renderBanner();
      renderSide();
    }
  }

  /** 保存成功后的统一收尾：基线合并、规范化回读、快照/历史刷新、草稿清理（save 与冲突覆盖共用） */
  async function applySaveSuccess({ result, payload, dirty }) {
    if (state.disposed) return;
    // 记录本次提交的每个文件内容：保存期间若用户继续编辑，回读时以「仍等于提交内容」为前提
    const submittedByRel = new Map(payload.files.map((item) => [item.rel, item.content]));
    state.files = mergeSaveResult(state.files, result);
    // 服务端会对 sf-custom.css 做 ensureManagedCss 规范化（补齐缺失托管段/归并排序 sf:blocks/去注释），
    // 这类文件返回的 sha256 与提交内容哈希不同：回读磁盘内容，避免「保存成功却永久显示未保存」。
    const readbackRels = findRelsNeedingReadback({ files: state.files, payload, result });
    let readback = { synced: [], skipped: [], failed: false };
    if (readbackRels.length) {
      try {
        const readRes = await api.readFiles(siteId, readbackRels);
        if (state.disposed) return;
        if (readRes && Array.isArray(readRes.files)) {
          readback = applyReadbackSync({ files: state.files, submittedByRel, readFiles: readRes.files });
        } else {
          readback.failed = true;
        }
      } catch {
        readback.failed = true;
      }
    }
    refreshModel();
    state.history.markSaved();
    state.saving = false;
    state.lastError = null;
    state.conflict = null;
    state.notice = null;
    const saveWarnings = Array.isArray(result.warnings) ? [...result.warnings] : [];
    if (readback.failed) {
      saveWarnings.push({
        code: 'READBACK_FAILED',
        message: '保存成功，但读取服务端规范化后的内容失败；源码面板可能仍显示保存前文本，请刷新页面以与磁盘同步。',
      });
    }
    state.lastSaved = {
      at: Date.now(),
      snapshotId: result.snapshotId || '',
      unchanged: Boolean(result.unchanged),
      count: Array.isArray(result.files) ? result.files.length : dirty.length,
      files: (result.files || []).map((item) => item.rel),
      warnings: saveWarnings,
      normalizedRels: readback.synced,
      skippedReadbackRels: readback.skipped,
    };
    state.validation = validateWorkspace({ files: state.files, page: state.page });
    // 保存成功后清理对应页面草稿；若保存期间本地又有新编辑则保留并继续自动保存
    try { await cleanupDraftAfterSave(); } catch { /* ignore */ }
    // 保存成功后更新离线缓存基线/内容（失败只降级提示，不影响已完成的保存）
    syncOfflineCacheNow('save').catch(() => {});
    // 保存后刷新版本历史（若历史面板已打开或已加载）
    if (state.rightTab === 'history' || state.snapshots.loaded) {
      state.snapshots.loaded = false;
      loadSnapshots().catch(() => {});
    }
    renderToolbar();
    renderBanner();
    renderOutline();
    renderSide();
    renderCanvasBar();
    injectCanvas();
  }

  function undo() {
    if (!state.history.canUndo()) return;
    state.history.undo();
    afterHistoryChange();
  }

  function redo() {
    if (!state.history.canRedo()) return;
    state.history.redo();
    afterHistoryChange();
  }

  /* ----------------------------- 事件处理器 ----------------------------- */

  /** 统一离开守卫：草稿先行落盘 → 原生确认；返回列表、切换站点、离开编辑器/路由均走这里 */
  async function confirmLeaveFlow(message = '当前页面有未保存的修改，确定离开页面编辑器吗？') {
    if (state.leaveApproved) return true;
    const localDirtyBefore = dirtyRels();
    // 没有任何本地修改（仅为旧草稿提示或未处理错误提示）时无需落盘/确认；旧草稿保持原位
    if (!isDirty() && !state.draft.dirty) return true;
    // 实际尝试落盘（含未解决 prompt：先备份旧草稿为副本并清除 prompt，再保存当前 dirty 内容）
    let flushOk = false;
    let flushError = '';
    if (localDirtyBefore.length || state.draft.dirty || (state.draft.ready && isDirty())) {
      try {
        flushOk = await flushDraftSave('leave', { force: true });
      } catch (error) {
        flushOk = false;
        flushError = error?.message || '草稿保存异常';
      }
    }
    if (!isDirty() && !state.draft.dirty) return true;
    let note;
    if (!localDirtyBefore.length) {
      note = '当前没有需要保留的本地草稿修改。';
    } else if (flushOk === true && state.draft.saved && !state.draft.dirty && !state.draft.error) {
      note = '本地草稿已保存到本机 IndexedDB（不含令牌/敏感内容），重新打开页面时可恢复。';
    } else {
      const reason = flushError || state.draft.error || '';
      note = `本地草稿未保存${reason ? `（${reason}）` : ''}：离开后新修改将丢失，请先复制需要保留的内容或修复本地存储后再离开。`;
    }
    let ok = false;
    try {
      ok = win.confirm(`${message}\n${note}是否仍要离开？`);
    } catch { ok = false; }
    if (ok) state.leaveApproved = true;
    return ok;
  }

  async function confirmDiscard(message) {
    return confirmLeaveFlow(message);
  }

  async function backToList() {
    if (!(await confirmLeaveFlow('当前页面有未保存的修改，确定返回页面列表吗？'))) return;
    await shutdown();
    onClose?.();
  }

  async function shutdown() {
    if (state.disposed || state.shuttingDown) return;
    state.shuttingDown = true;
    // 离开前尽力落盘草稿（不阻塞于失败；IndexedDB 不可用时忽略）
    try {
      if ((state.draft.ready || state.draft.prompt) && dirtyRels().length) await flushDraftSave('shutdown', { force: true });
    } catch { /* ignore */ }
    state.disposed = true;
    stopHealthWatch();
    if (state.draftTimer) { try { clearTimeoutFn(state.draftTimer); } catch { /* ignore */ } state.draftTimer = null; }
    try { state.preview.poller?.stop?.(); } catch { /* ignore */ }
    state.preview.poller = null;
    pendingTemplateImport = null;
    try {
      for (const thumb of Object.values(state.templates.thumbnails || {})) {
        if (thumb?.url && win?.URL?.revokeObjectURL) win.URL.revokeObjectURL(thumb.url);
      }
    } catch { /* ignore */ }
    try { state.eventClient?.stop?.(); } catch { /* ignore */ }
    state.eventClient = null;
    state.events.client = null;
    cleanupGlobalListeners();
    try { state.iframeReady = false; state.overlayEl = null; } catch { /* ignore */ }
    const lockClient = state.lockClient;
    state.lockClient = null;
    if (lockClient) {
      try { await lockClient.release(); } catch { /* ignore */ }
      try { lockClient.destroy(); } catch { /* ignore */ }
    }
    if (coreMod && typeof coreMod.clearLeaveGuard === 'function') {
      try { coreMod.clearLeaveGuard(); } catch { /* ignore */ }
    }
    coreMod = null;
  }

  function onClick(event) {
    const target = event?.target && typeof event.target.closest === 'function' ? event.target : null;
    if (!target) return;
    const actionEl = target.closest('[data-ws-action]');
    if (actionEl && root.contains(actionEl)) {
      const action = actionEl.getAttribute('data-ws-action');
      if (action === 'select-block') {
        event.preventDefault();
        selectBlock(actionEl.getAttribute('data-block-id'), { scrollIntoView: true });
        return;
      }
      if (action === 'block-op') {
        event.preventDefault();
        if (actionEl.disabled) return;
        const op = actionEl.getAttribute('data-op');
        const blockId = actionEl.getAttribute('data-block-id');
        runBlockOp(op, blockId);
        return;
      }
      if (action === 'insert-block') {
        event.preventDefault();
        const select = elOutline.querySelector('[data-ws-preset]');
        runInsert(select ? select.value : BLOCK_PRESETS[0].id);
        return;
      }
      if (action === 'viewport') {
        event.preventDefault();
        const next = actionEl.getAttribute('data-viewport');
        if (VIEWPORTS.some((v) => v.id === next)) {
          state.viewport = next;
          renderCanvasBar();
          setTimeout(updateOverlay, 80);
          setTimeout(updateOverlay, 260);
        }
        return;
      }
      if (action === 'tab') {
        event.preventDefault();
        const tab = actionEl.getAttribute('data-tab');
        setRightTab(tab);
        return;
      }
      if (action === 'source-tab') {
        event.preventDefault();
        const rel = actionEl.getAttribute('data-rel');
        setSourceFile(rel);
        return;
      }
      if (action === 'undo') { event.preventDefault(); undo(); return; }
      if (action === 'redo') { event.preventDefault(); redo(); return; }
      if (action === 'save') { event.preventDefault(); save(); return; }
      if (action === 'back') { event.preventDefault(); backToList(); return; }
      if (action === 'reacquire') { event.preventDefault(); reacquireOrRefresh(); return; }
      if (action === 'takeover') { event.preventDefault(); takeoverLock(); return; }
      if (action === 'draft-restore') { event.preventDefault(); restoreDraftPrompt(); return; }
      if (action === 'draft-discard') { event.preventDefault(); discardDraftPrompt(); return; }
      if (action === 'external-refresh') { event.preventDefault(); refreshExternalChanges(); return; }
      if (action === 'external-dismiss') {
        event.preventDefault();
        state.events.external = [];
        renderBanner(); renderToolbar();
        return;
      }
      if (action === 'history-open') { event.preventDefault(); openHistoryTab(); return; }
      if (action === 'preview-build' || action === 'preview-rebuild') { event.preventDefault(); startPreviewBuild(); return; }
      if (action === 'preview-cancel') { event.preventDefault(); cancelPreviewBuildRun(); return; }
      if (action === 'preview-open') { event.preventDefault(); openPreviewResult(); return; }
      if (action === 'preview-copy') { event.preventDefault(); copyPreviewLink(); return; }
      if (action === 'preview-refresh-list') { event.preventDefault(); loadPreviews(); return; }
      if (action === 'preview-log-toggle') {
        event.preventDefault();
        setPreviewState({ logExpanded: !state.preview.logExpanded });
        if (state.rightTab === 'preview') renderSide();
        return;
      }
      if (action === 'preview-open-item') {
        event.preventDefault();
        openPreviewResult(actionEl.getAttribute('data-preview-url') || '');
        return;
      }
      if (action === 'preview-copy-item') {
        event.preventDefault();
        copyPreviewLink(actionEl.getAttribute('data-preview-url') || '');
        return;
      }
      if (action === 'templates-open') { event.preventDefault(); openTemplatesTab(); return; }
      if (action === 'templates-refresh') { event.preventDefault(); loadTemplates().catch(() => {}); return; }
      if (action === 'templates-open-history') { event.preventDefault(); openHistoryTab(); return; }
      if (action === 'template-detail') { event.preventDefault(); openTemplateDetail(actionEl.getAttribute('data-template-key') || '').catch(() => {}); return; }
      if (action === 'template-detail-close') { event.preventDefault(); closeTemplateDetail(); return; }
      if (action === 'template-apply-open') { event.preventDefault(); openTemplateApply(actionEl.getAttribute('data-template-key') || ''); return; }
      if (action === 'template-scope') { event.preventDefault(); setTemplateScope(actionEl.getAttribute('data-ws-template-scope') || ''); return; }
      if (action === 'template-plan') { event.preventDefault(); requestTemplatePlan().catch(() => {}); return; }
      if (action === 'template-plan-cancel') {
        event.preventDefault();
        setTemplateApplyState({ plan: null, planError: null, error: null, dirtyGuard: null, attempt: null, message: '' });
        state.notice = { type: 'info', message: '已取消模板应用计划，未修改任何站点文件。' };
        renderBanner();
        if (state.rightTab === 'templates') renderSide();
        return;
      }
      if (action === 'template-dirty-save') { event.preventDefault(); saveAndContinueTemplateGuard().catch(() => {}); return; }
      if (action === 'template-dirty-cancel') { event.preventDefault(); cancelTemplateDirtyGuard(); return; }
      if (action === 'template-apply-confirm') { event.preventDefault(); confirmTemplateApply().catch(() => {}); return; }
      if (action === 'template-import-confirm') { event.preventDefault(); confirmTemplateImport().catch(() => {}); return; }
      if (action === 'template-import-cancel') { event.preventDefault(); cancelTemplateImport(); return; }
      if (action === 'template-delete') { event.preventDefault(); deleteTemplateItem(actionEl.getAttribute('data-template-key') || '').catch(() => {}); return; }
      if (action === 'template-rollback') {
        event.preventDefault();
        templateStartRollback(actionEl.getAttribute('data-snapshot-id') || state.templates.apply.result?.snapshotId || '').catch(() => {});
        return;
      }
      if (action === 'reload-reconnect') {
        event.preventDefault();
        try { if (win && win.location && typeof win.location.reload === 'function') win.location.reload(); } catch { /* ignore */ }
        return;
      }
      if (action === 'recheck-connection') {
        event.preventDefault();
        probeServiceOnline({ fromReconnect: true }).catch(() => {});
        return;
      }
      if (action === 'offline-cache-retry') {
        event.preventDefault();
        syncOfflineCacheNow('retry').catch(() => {});
        return;
      }
      if (action === 'snapshot-refresh') { event.preventDefault(); loadSnapshots(); return; }
      if (action === 'snapshot-select') {
        event.preventDefault();
        selectSnapshot(actionEl.getAttribute('data-snapshot-id'));
        return;
      }
      if (action === 'snapshot-diff') {
        event.preventDefault();
        viewSnapshotDiff(actionEl.getAttribute('data-snapshot-id'), actionEl.getAttribute('data-rel'));
        return;
      }
      if (action === 'snapshot-plan') {
        event.preventDefault();
        planSnapshotRollback(actionEl.getAttribute('data-snapshot-id'));
        return;
      }
      if (action === 'snapshot-plan-cancel') {
        event.preventDefault();
        if (state.snapshots.plan && !state.snapshots.busy) { state.snapshots.plan = null; renderSide(); }
        return;
      }
      if (action === 'snapshot-rollback-confirm') { event.preventDefault(); confirmSnapshotRollback(); return; }
      if (action === 'snapshot-delete') {
        event.preventDefault();
        deleteSnapshotById(actionEl.getAttribute('data-snapshot-id'));
        return;
      }
      if (action === 'switch-site') {
        event.preventDefault();
        const slot = doc.getElementById('site-switcher-slot');
        if (slot && typeof slot.click === 'function') slot.click();
        else if (win?.location) win.location.hash = '#/dashboard';
        return;
      }
      if (action === 'dismiss-error') {
        event.preventDefault();
        state.lastError = null;
        state.conflict = null;
        state.notice = null;
        state.lastSaved = null;
        renderBanner();
        renderToolbar();
        return;
      }
      return;
    }
    const conflictEl = target.closest('[data-ws-conflict-action]');
    if (conflictEl && root.contains(conflictEl)) {
      event.preventDefault();
      if (conflictEl.disabled) return;
      runConflictAction(conflictEl.getAttribute('data-ws-conflict-action'));
      return;
    }
  }

  function onChange(event) {
    const target = event?.target;
    if (!target || typeof target.getAttribute !== 'function') return;
    if (target.hasAttribute('data-ws-template-file')) {
      const files = target.files ? Array.from(target.files) : [];
      handleTemplateImportFiles(files, 'zip').catch(() => {});
      return;
    }
    if (target.hasAttribute('data-ws-template-dir')) {
      const files = target.files ? Array.from(target.files) : [];
      handleTemplateImportFiles(files, 'files').catch(() => {});
      return;
    }
    if (target.hasAttribute('data-ws-template-scope')) {
      setTemplateScope(target.getAttribute('data-ws-template-scope') || target.value || '');
      return;
    }
    if (target.hasAttribute('data-ws-field')) {
      const key = target.getAttribute('data-ws-field');
      const block = selectedBlock();
      if (!block) return;
      const plan = planFieldEdit({ block, fieldKey: key, value: target.value, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '字段编辑失败'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `field:${block.rel}:${block.blockId}:${key}`, selectedBlockId: block.blockId });
      return;
    }
    if (target.hasAttribute('data-ws-bind')) {
      const key = target.getAttribute('data-ws-bind');
      const plan = planBindEdit({ key, value: target.value, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '站点信息修改失败'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `bind:${key}`, selectedBlockId: state.selectedBlockId });
      return;
    }
    if (target.hasAttribute('data-ws-image-src') || target.hasAttribute('data-ws-image-alt') || target.hasAttribute('data-ws-image-media')) {
      const block = selectedBlock();
      if (!block) return;
      const attr = target.hasAttribute('data-ws-image-src') ? 'data-ws-image-src'
        : target.hasAttribute('data-ws-image-alt') ? 'data-ws-image-alt' : 'data-ws-image-media';
      const index = Number(target.getAttribute(attr));
      const patch = {};
      if (attr === 'data-ws-image-src') patch.src = target.value;
      else if (attr === 'data-ws-image-alt') patch.alt = target.value;
      else { if (!target.value) return; patch.src = target.value; }
      const plan = planImageEdit({ block, index, ...patch, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '图片修改失败'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `image:${block.rel}:${block.blockId}:${index}:${Object.keys(patch)[0]}`, selectedBlockId: block.blockId });
      return;
    }
    if (target.hasAttribute('data-ws-style-prop')) {
      const block = selectedBlock();
      if (!block) return;
      const prop = target.getAttribute('data-ws-style-prop');
      const plan = planBlockStyleEdit({ blockId: block.blockId, updates: { [prop]: target.value }, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '区块样式写入失败'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `style:${block.blockId}:${prop}`, selectedBlockId: block.blockId });
      return;
    }
    if (target.hasAttribute('data-ws-token-name')) {
      const mode = target.getAttribute('data-ws-token-mode');
      const name = target.getAttribute('data-ws-token-name');
      const plan = planTokenEdit({ mode, name, value: target.value, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '令牌值不合法'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `token:${mode}:${name}`, selectedBlockId: state.selectedBlockId });
      return;
    }
    if (target.hasAttribute('data-ws-image-upload')) {
      const file = target.files && target.files[0];
      if (!file) return;
      uploadAndApplyImage(Number(target.getAttribute('data-ws-image-upload')), file);
    }
  }

  function onInput(event) {
    const target = event?.target;
    if (!target || typeof target.hasAttribute !== 'function') return;
    if (!target.hasAttribute('data-ws-source')) return;
    const rel = target.getAttribute('data-ws-source');
    const kind = target.getAttribute('data-ws-source-kind');
    applySourceInput(rel, target.value, kind);
  }

  function onKeyDown(event) {
    const target = event?.target;
    if (target && typeof target.closest === 'function' && !target.closest('[data-ws-root]') && !root.contains(target)) return;
    const key = String(event.key || '').toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) {
      if (key === 'enter' && target && target.matches && target.matches('[data-ws-field],[data-ws-bind],[data-ws-image-src],[data-ws-image-alt],[data-ws-style-prop],[data-ws-token-name]')) {
        event.preventDefault();
        try { target.blur(); } catch { /* ignore */ }
      }
      return;
    }
    if (key === 's') {
      event.preventDefault();
      save();
    } else if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      redo();
    }
  }

  function onScrollSync(event) {
    const target = event?.target;
    if (!target || typeof target.hasAttribute !== 'function') return;
    if (!target.hasAttribute('data-ws-source')) return;
    const wrap = target.closest('.pe-ws-source-wrap');
    const gutter = wrap ? wrap.querySelector('[data-ws-gutter]') : null;
    if (gutter) gutter.scrollTop = target.scrollTop;
  }

  async function uploadAndApplyImage(index, file) {
    // 上传开始即捕获目标 block/rel/index，避免上传期间切换选中区块导致图片写入错误区块
    const captured = selectedBlock();
    if (!captured) { setNotice('error', '请先选择包含图片的区块后再上传'); return; }
    const capturedBlockId = captured.blockId;
    const capturedRel = captured.rel;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await api.uploadMedia(siteId, { name: file.name || 'image.png', dataUrl });
      if (state.disposed) return;
      const item = res?.item;
      if (!item || !item.url) throw new Error('上传响应缺少图片地址');
      state.media = { loaded: true, items: [item, ...(state.media.items || []).filter((x) => x.url !== item.url)], error: '' };
      const block = state.blocks.find((b) => b.blockId === capturedBlockId && b.rel === capturedRel) || null;
      if (!block) {
        setNotice('warn', `图片已上传到站点素材目录（${item.url}），但目标区块 ${capturedBlockId} 已不在当前工作区，未自动应用。`);
        return;
      }
      const plan = planImageEdit({ block, index, src: item.url, files: state.files });
      if (!plan.ok) { setNotice('error', plan.reason || '图片修改失败'); renderSide(); return; }
      applyPlan(plan, { coalesceKey: `image-upload:${block.blockId}:${block.rel}:${index}`, selectedBlockId: state.selectedBlockId });
      setNotice('ok', `已上传素材到站点素材目录：${item.url}`);
    } catch (error) {
      if (state.disposed) return;
      setNotice('error', `上传图片失败：${error?.message || '未知错误'}`);
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      try {
        const reader = new win.FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片文件失败'));
        reader.readAsDataURL(file);
      } catch (e) { reject(e); }
    });
  }

  /* ----------------------------- 拖拽调序 ----------------------------- */

  let dragBlockId = '';
  function outlineItemOf(node) {
    return node && typeof node.closest === 'function' ? node.closest('[data-ws-outline-item]') : null;
  }
  function onDragStart(event) {
    const item = outlineItemOf(event.target);
    if (!item) return;
    const blockId = item.getAttribute('data-block-id');
    const block = state.blocks.find((b) => b.blockId === blockId);
    if (!block) return;
    const ops = explainBlockOps({ block, blocks: state.blocks, page: state.page, files: state.files });
    if (!ops['reorder-to']?.allowed) { event.preventDefault(); return; }
    dragBlockId = blockId;
    try {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', blockId);
    } catch { /* ignore */ }
    item.classList.add('is-dragging');
  }
  function onDragOver(event) {
    if (!dragBlockId) return;
    const item = outlineItemOf(event.target);
    if (!item) return;
    const targetId = item.getAttribute('data-block-id');
    const from = state.blocks.find((b) => b.blockId === dragBlockId);
    const to = state.blocks.find((b) => b.blockId === targetId);
    if (!from || !to || from.rel !== to.rel || !from.group || from.group !== to.group) return;
    const ops = explainBlockOps({ block: from, blocks: state.blocks, page: state.page, files: state.files });
    if (!ops['reorder-to']?.allowed) return;
    event.preventDefault();
    try { event.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
    for (const el of elOutline.querySelectorAll('.pe-ws-outline-item.is-droptarget')) el.classList.remove('is-droptarget');
    item.classList.add('is-droptarget');
  }
  function onDrop(event) {
    if (!dragBlockId) return;
    const item = outlineItemOf(event.target);
    if (!item) { dragBlockId = ''; return; }
    const targetId = item.getAttribute('data-block-id');
    const fromId = dragBlockId;
    dragBlockId = '';
    event.preventDefault();
    for (const el of elOutline.querySelectorAll('.pe-ws-outline-item.is-droptarget,.pe-ws-outline-item.is-dragging')) {
      el.classList.remove('is-droptarget');
      el.classList.remove('is-dragging');
    }
    if (!targetId || targetId === fromId) return;
    const from = state.blocks.find((b) => b.blockId === fromId);
    const to = state.blocks.find((b) => b.blockId === targetId);
    if (!from || !to || from.rel !== to.rel || !from.group || from.group !== to.group) {
      setNotice('warn', '只能在同一可调序组内拖拽排序（受保护/表达式内/嵌套/非相邻区块不参与调序）。');
      return;
    }
    runBlockOp('reorder-to', fromId, { targetBlockId: targetId });
  }
  function onDragEnd() {
    dragBlockId = '';
    for (const el of elOutline.querySelectorAll('.pe-ws-outline-item.is-droptarget,.pe-ws-outline-item.is-dragging')) {
      el.classList.remove('is-droptarget');
      el.classList.remove('is-dragging');
    }
  }

  /* ----------------------------- 离开保护 / 生命周期 ----------------------------- */

  let coreMod = null;
  function onBeforeUnload(event) {
    if ((state.draft.ready || state.draft.prompt) && dirtyRels().length) {
      try { flushDraftSave('beforeunload', { force: true }).catch(() => {}); } catch { /* ignore */ }
    }
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  }
  function onVisibilityChange() {
    if (state.disposed) return;
    const vis = typeof doc.visibilityState === 'string'
      ? doc.visibilityState
      : (typeof doc.hidden === 'boolean' ? (doc.hidden ? 'hidden' : 'visible') : '');
    if (vis === 'hidden') {
      if ((state.draft.ready || state.draft.prompt) && dirtyRels().length) {
        try { flushDraftSave('visibility-hidden', { force: true }).catch(() => {}); } catch { /* ignore */ }
      }
      return;
    }
    if (vis === 'visible') {
      if (typeof api.health === 'function' && state.online !== false) probeServiceOnline({ reason: 'visible' }).catch(() => {});
      wakeAndReconcile('visible').catch(() => {});
    }
  }
  function onPageShow() { wakeAndReconcile('pageshow').catch(() => {}); }
  function onFocus() {
    if (typeof api.health === 'function' && state.online !== false) probeServiceOnline({ reason: 'focus' }).catch(() => {});
    wakeAndReconcile('focus').catch(() => {});
  }
  async function onOnline() {
    if (state.disposed) return;
    state.online = true;
    state.serviceOnline = null;
    state.reconnectReady = false;
    renderToolbar(); renderBanner();
    if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    setNotice('info', '网络已恢复：正在检查本机服务与会话；不会自动保存或覆盖磁盘。');
    await probeServiceOnline({ fromReconnect: true });
  }
  function onOffline() {
    if (state.disposed) return;
    state.online = false;
    state.serviceOnline = null;
    state.reconnectReady = false;
    renderToolbar(); renderBanner();
    if (state.rightTab === 'preview' || state.rightTab === 'templates') renderSide();
    setNotice('warn', '网络已断开：已进入离线（仅草稿）模式；可继续本地编辑、草稿与撤销，保存、真实预览、模板应用、回滚与写锁操作已禁用；不会排队写入。');
  }
  // 页面刷新/关闭/进入 bfcache 时用 keepalive 释放写锁（sendBeacon 无法携带令牌头）
  function onPageHide() {
    if (state.disposed) return;
    if ((state.draft.ready || state.draft.prompt) && dirtyRels().length) {
      try { flushDraftSave('pagehide', { force: true }).catch(() => {}); } catch { /* ignore */ }
    }
    const lockId = state.lock && state.lock.lockId;
    if (!lockId) return;
    try {
      api.lock(siteId, { op: 'release', clientId, tabId, lockId }, { keepalive: true }).catch(() => {});
    } catch { /* ignore */ }
    try { state.lockClient?.invalidate('PAGE_HIDDEN', '页面离开，已释放写锁'); } catch { /* ignore */ }
    state.leaveApproved = false;
  }
  function cleanupGlobalListeners() {
    try { root.removeEventListener('click', onClick); } catch { /* ignore */ }
    try { root.removeEventListener('change', onChange); } catch { /* ignore */ }
    try { root.removeEventListener('input', onInput); } catch { /* ignore */ }
    try { doc.removeEventListener('keydown', onKeyDown); } catch { /* ignore */ }
    try { root.removeEventListener('scroll', onScrollSync, true); } catch { /* ignore */ }
    try { root.removeEventListener('dragstart', onDragStart); } catch { /* ignore */ }
    try { root.removeEventListener('dragover', onDragOver); } catch { /* ignore */ }
    try { root.removeEventListener('drop', onDrop); } catch { /* ignore */ }
    try { root.removeEventListener('dragend', onDragEnd); } catch { /* ignore */ }
    try { win.removeEventListener('beforeunload', onBeforeUnload); } catch { /* ignore */ }
    try { win.removeEventListener('pagehide', onPageHide); } catch { /* ignore */ }
    try { win.removeEventListener('pageshow', onPageShow); } catch { /* ignore */ }
    try { win.removeEventListener('focus', onFocus); } catch { /* ignore */ }
    try { win.removeEventListener('online', onOnline); } catch { /* ignore */ }
    try { win.removeEventListener('offline', onOffline); } catch { /* ignore */ }
    try { doc.removeEventListener('visibilitychange', onVisibilityChange); } catch { /* ignore */ }
    try { win.removeEventListener('resize', updateOverlay); } catch { /* ignore */ }
    try { state.resizeObserver?.disconnect?.(); } catch { /* ignore */ }
    state.resizeObserver = null;
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  doc.addEventListener('keydown', onKeyDown);
  root.addEventListener('scroll', onScrollSync, true);
  root.addEventListener('dragstart', onDragStart);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('drop', onDrop);
  root.addEventListener('dragend', onDragEnd);
  win.addEventListener('beforeunload', onBeforeUnload);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  win.addEventListener('focus', onFocus);
  win.addEventListener('online', onOnline);
  win.addEventListener('offline', onOffline);
  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('resize', updateOverlay);
  if (typeof win.ResizeObserver === 'function') {
    try {
      state.resizeObserver = new win.ResizeObserver(() => updateOverlay());
      if (iframe) state.resizeObserver.observe(iframe);
    } catch { state.resizeObserver = null; }
  }
  iframe.addEventListener('load', onFrameLoad);
  try {
    const initialDoc = iframe.contentDocument;
    if (initialDoc && initialDoc.readyState === 'complete' && initialDoc.getElementById('sf-canvas-root')) onFrameLoad();
  } catch { /* ignore */ }

  // 注册应用内离开守卫（切视图/切站点走 core.confirmLeave；动态导入避免 Node 单测导入本模块时访问 DOM）
  import('../core.js').then((mod) => {
    if (state.disposed) return;
    coreMod = mod;
    if (typeof mod.setLeaveGuard === 'function') {
      mod.setLeaveGuard(async () => {
        return confirmLeaveFlow('当前页面有未保存的修改，确定离开页面编辑器吗？');
      });
    }
  }).catch(() => { /* core 不可用时仅保留 beforeunload */ });

  // 首次渲染（列表已由编辑器替换为工作区）
  applyViewportWidth();
  renderToolbar();
  renderBanner();
  renderOutline();
  renderCanvasBar();
  renderSide();

  // 获取写锁（异步；期间允许浏览与本地草稿编辑，保存按钮禁用）
  Promise.resolve().then(() => state.lockClient?.acquire()).catch(() => {});
  // 检测并提示本地草稿（IndexedDB；不阻塞首次渲染）
  Promise.resolve().then(() => loadDraftOnOpen()).catch(() => {});
  // 写入离线数据缓存（pagesIndex + sessions；失败仅降级提示，不阻塞打开/编辑/草稿）
  Promise.resolve().then(() => syncOfflineCacheNow('open')).catch(() => {});
  startHealthWatch();
  // 事件流（fetch + x-siteforge-token 读取 NDJSON；失败自动降级 /state 轮询）
  if (typeof api.eventsFetch === 'function') {
    try {
      const eventClient = createEventStreamClient({
        api, siteId, params: { clientId, tabId },
        onEvent: handleServerEvent,
        onStatus: (status) => {
          state.events.mode = status.mode;
          state.events.streamOk = status.streamOk;
          state.events.lastError = status.lastError || '';
          if (Number.isFinite(Number(status.cursor))) state.events.cursor = Math.max(Number(state.events.cursor) || 0, Number(status.cursor));
          if (state.shellMounted && !state.disposed) renderBanner();
        },
        pollMs: Number.isFinite(Number(options.eventPollMs)) ? Number(options.eventPollMs) : 5000,
        retryMs: Number.isFinite(Number(options.eventRetryMs)) ? Number(options.eventRetryMs) : 15000,
        setIntervalFn, clearIntervalFn, setTimeoutFn, clearTimeoutFn,
        ...(typeof options.eventFetchImpl === 'function' ? { fetchImpl: options.eventFetchImpl } : {}),
      });
      state.eventClient = eventClient;
      state.events.client = eventClient;
      Promise.resolve().then(() => eventClient.start()).catch(() => {});
    } catch (error) {
      state.events.mode = 'polling';
      state.events.lastError = error?.message || '事件流初始化失败';
    }
  }
  // 加载既有素材列表（仅用于图片字段选择；失败不阻塞）
  api.listMedia?.().then((res) => {
    if (state.disposed) return;
    state.media = { loaded: true, items: Array.isArray(res?.items) ? res.items : [], error: '' };
    const block = selectedBlock();
    if (state.rightTab === 'props' && block && block.images && block.images.length) renderSide();
  }).catch((error) => {
    if (state.disposed) return;
    state.media = { loaded: true, items: [], error: error?.message || '素材接口不可用' };
    renderBanner();
  });

  return {
    getState: () => ({
      page: state.page, selectedBlockId: state.selectedBlockId, lock: { ...state.lock },
      dirtyRels: dirtyRels(), validation: state.validation, saving: state.saving,
      sourceOnly: state.sourceOnly, rightTab: state.rightTab,
      online: state.online,
      offline: isOffline(),
      serviceOnline: state.serviceOnline,
      reconnectReady: state.reconnectReady,
      offlineCache: {
        ok: state.offlineCache.ok, error: state.offlineCache.error,
        savedAt: state.offlineCache.savedAt, fileCount: state.offlineCache.fileCount,
        skipped: state.offlineCache.skipped, busy: state.offlineCache.busy,
      },
      draft: { saved: state.draft.saved, savedAt: state.draft.savedAt, dirty: state.draft.dirty, saving: state.draft.saving, prompt: Boolean(state.draft.prompt), error: state.draft.error, lastCopy: state.draft.lastCopy },
      conflict: state.conflict ? { entries: state.conflict.entries.length, ready: state.conflict.ready, busy: state.conflict.busy } : null,
      events: { mode: state.events.mode, streamOk: state.events.streamOk, external: state.events.external.map((e) => e.rel), cursor: state.events.cursor },
      snapshots: { loaded: state.snapshots.loaded, count: state.snapshots.items.length, selectedId: state.snapshots.selectedId, plan: state.snapshots.plan ? { snapshotId: state.snapshots.plan.summary?.snapshotId, affected: state.snapshots.plan.summary?.affectedRels || [] } : null, busy: state.snapshots.busy, message: state.snapshots.message },
      preview: {
        status: state.preview.status, jobId: state.preview.jobId, requestId: state.preview.requestId,
        submittedDirty: [...state.preview.submittedDirty], logsCount: state.preview.logs.length, seq: state.preview.seq,
        error: state.preview.error ? { code: state.preview.error.code, title: state.preview.error.title } : null,
        result: state.preview.result ? { ok: state.preview.result.ok, previewId: state.preview.result.previewId, previewUrl: state.preview.result.previewUrl, pagePath: state.preview.result.pagePath } : null,
        previews: state.preview.previews.items.map((i) => i.previewId), canceling: state.preview.canceling,
      },
      templates: {
        loaded: state.templates.loaded, loading: state.templates.loading, count: state.templates.items.length,
        builtinCount: state.templates.builtinCount, importedCount: state.templates.importedCount,
        siteCompatible: state.templates.siteCompatible, siteIncompatibleReason: state.templates.siteIncompatibleReason,
        templatesSupported: state.templates.templatesSupported,
        keys: state.templates.items.map((t) => t.key), selectedKey: state.templates.selectedKey,
        detailLoaded: Boolean(state.templates.detail.data), detailKey: state.templates.detail.key,
        importPhase: state.templates.importState.phase, importErrors: state.templates.importState.errors.length,
        apply: {
          templateKey: state.templates.apply.templateKey, scope: state.templates.apply.scope,
          planning: state.templates.apply.planning, applying: state.templates.apply.applying,
          hasPlan: Boolean(state.templates.apply.plan),
          planId: state.templates.apply.plan?.planId || '',
          error: state.templates.apply.error ? { code: state.templates.apply.error.code } : null,
          result: state.templates.apply.result ? { snapshotId: state.templates.apply.result.snapshotId, appliedTemplate: state.templates.apply.result.appliedTemplate } : null,
          dirtyGuard: state.templates.apply.dirtyGuard ? { action: state.templates.apply.dirtyGuard.action, dirtyRels: [...state.templates.apply.dirtyGuard.dirtyRels] } : null,
        },
      },
    }),
    isDirty,
    async confirmLeave() {
      return confirmLeaveFlow('当前页面有未保存的修改，确定离开页面编辑器吗？');
    },
    destroy() {
      if (state.disposed) return;
      // 离开编辑器/视图：释放写锁并清理监听（不阻塞调用方）
      shutdown().catch(() => {});
      if (state.shellMounted) {
        state.shellMounted = false;
        try { root.innerHTML = ''; } catch { /* ignore */ }
      }
    },
    // 测试/调试辅助（只读状态 + 动作入口，供 Node DOM stub 单测驱动与真实 UI 相同的代码路径）
    _debug: {
      state,
      actions: {
        selectBlock,
        runBlockOp,
        runInsert,
        applyPlan,
        applyContentEdit,
        applySourceInput,
        setRightTab,
        setSourceFile,
        save,
        undo,
        redo,
        updateOverlay,
        restoreDraftPrompt,
        discardDraftPrompt,
        flushDraftSave,
        startPreviewBuild,
        cancelPreviewBuildRun,
        openPreviewResult,
        copyPreviewLink,
        loadPreviews,
        openPreviewTab,
        openTemplatesTab,
        loadTemplates,
        openTemplateDetail,
        closeTemplateDetail,
        openTemplateApply,
        setTemplateScope,
        handleTemplateImportFiles,
        confirmTemplateImport,
        cancelTemplateImport,
        deleteTemplateItem,
        requestTemplatePlan,
        runTemplatePlan,
        saveAndContinueTemplateGuard,
        cancelTemplateDirtyGuard,
        confirmTemplateApply,
        templateStartRollback,
        runConflictAction,
        loadConflictDisk,
        refreshExternalChanges,
        handleServerEvent,
        wakeAndReconcile,
        reconcileLockState,
        takeoverLock,
        openHistoryTab,
        loadSnapshots,
        selectSnapshot,
        viewSnapshotDiff,
        planSnapshotRollback,
        confirmSnapshotRollback,
        deleteSnapshotById,
        onVisibilityChange,
        onPageShow,
        onFocus,
        onOnline,
        onOffline,
        probeServiceOnline,
        syncOfflineCacheNow,
        onPageHide,
        onBeforeUnload,
        confirmLeaveFlow,
        uploadAndApplyImage,
      },
    },
  };
}

export default {
  VIEWPORTS,
  PANEL_TABS,
  DRAFT_DEBOUNCE_MS,
  mountWorkspace,
  esc,
  findRelsNeedingReadback,
  applyReadbackSync,
};
