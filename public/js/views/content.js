import { icon } from '../icons.js';
import { api, uploadMedia } from '../api.js';
import {
  state, setLeaveGuard, clearLeaveGuard, requestRerender, refreshBootstrap, replaceRouteHash, getRoute,
} from '../core.js';
import { toast, confirmDialog, setButtonLoading } from '../ui.js';
import {
  esc, formatDate, timeAgo, truncate, debounce, sanitizeHtml,
  createSaveGate, isSaveShortcut, shouldStartSave,
  createSequenceGate, postSnapshot, isPostDirty, restorePostSnapshot,
} from '../utils.js';

const content = {
  loaded: false,
  loading: false,
  failed: false,
  errorMessage: '',
  posts: [],
  fields: null,
  tags: [],
  categories: [],
  current: null,
  filter: 'all',
  query: '',
  viewMode: 'split',
  previewHtml: '',
  previewPending: false,
  newHandled: false,
  lastSavedAt: '',
};

let previewTimer = null;
let keyHandler = null;
const saveGate = createSaveGate();
const previewGate = createSequenceGate();
let openPostSeq = 0;
let contentLoadSeq = 0;

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isDirty() {
  return syncDirty();
}

export function hasUnsaved() {
  return isDirty();
}

/** 按「当前字段快照 vs 基线快照」同步 dirty 标记：新建未输入、编辑后改回初始值都不算 dirty */
function syncDirty() {
  if (!content.current) return false;
  const dirty = isPostDirty(content.current, content.current.baseline);
  content.current.dirty = dirty;
  return dirty;
}

function filteredPosts() {
  const query = content.query.trim().toLowerCase();
  return content.posts.filter((post) => {
    if (content.filter === 'pinned' && !post.pinned) return false;
    if (content.filter === 'draft' && !post.draft) return false;
    if (content.filter === 'published' && post.draft) return false;
    if (!query) return true;
    return [post.title, post.description, ...(post.tags || []), ...(post.categories || [])]
      .join(' ').toLowerCase().includes(query);
  });
}

function counts() {
  return {
    all: content.posts.length,
    pinned: content.posts.filter((p) => p.pinned).length,
    draft: content.posts.filter((p) => p.draft).length,
    published: content.posts.filter((p) => !p.draft).length,
  };
}

function renderPostList() {
  const posts = filteredPosts();
  if (!posts.length) {
    return `<div class="empty" style="border:0;background:transparent;padding:28px 14px">
      <p>${content.query ? '没有匹配的文章' : '还没有文章'}</p>
      <button type="button" class="btn btn-sm" data-action="content.new">${icon('plus', 13)} 写第一篇</button>
    </div>`;
  }
  return posts.map((post) => `
    <button type="button" class="post-item ${content.current?.slug === post.slug ? 'active' : ''}" data-slug="${esc(post.slug)}">
      <span class="post-item-title">
        <span>${esc(post.title || '未命名')}</span>
        ${post.pinned ? '<span class="chip accent" style="padding:0 5px;min-height:17px;font-size:.58rem">置顶</span>' : ''}
        ${post.draft ? '<span class="chip warn" style="padding:0 5px;min-height:17px;font-size:.58rem">草稿</span>' : ''}
        ${post.unsupported ? '<span class="chip danger" style="padding:0 5px;min-height:17px;font-size:.58rem">只读</span>' : ''}
      </span>
      <span class="post-item-meta">
        <span>${esc(post.date ? formatDate(post.date) : '无日期')}</span>
        ${post.tags?.length ? `<span>· ${esc(post.tags.slice(0, 2).join(' / '))}</span>` : ''}
      </span>
      ${post.excerpt ? `<span class="post-item-excerpt">${esc(truncate(post.excerpt, 70))}</span>` : ''}
    </button>`).join('');
}

function renderTagTokens(kind) {
  const values = content.current?.[kind] || [];
  return values.map((value) => `
    <span class="tag-token">${esc(value)}
      <button type="button" data-remove-tag="${esc(kind)}" data-value="${esc(value)}" aria-label="移除">${icon('x', 10)}</button>
    </span>`).join('');
}

function dirtyChipState(current) {
  if (current?.dirty) return { className: 'chip warn', inner: '<span class="dot warn"></span> 未保存' };
  if (current?.isNew) return { className: 'chip', inner: '<span class="dot"></span> 新文章' };
  return { className: 'chip ok', inner: '<span class="dot ok"></span> 已保存' };
}

function dirtyChipHtml(current) {
  const state = dirtyChipState(current);
  return `<span class="${state.className}">${state.inner}</span>`;
}

function dirtyStatusText(current) {
  if (current?.dirty) return '有未保存的修改';
  if (current?.isNew) return '新文章尚未保存';
  return content.lastSavedAt ? `已保存 ${content.lastSavedAt}` : '已保存';
}

function renderEditor() {
  const current = content.current;
  if (!current) {
    return `<div class="empty-editor">
      <div class="empty-icon">${icon('pen', 24)}</div>
      <h3>${content.posts.length ? '选择一篇文章开始编辑' : '还没有文章'}</h3>
      <p>${content.posts.length ? '从左侧列表选择，或新建一篇。' : '写下第一段文字，它会成为站点里的第一篇文章。'}</p>
      <button type="button" class="btn btn-primary" data-action="content.new">${icon('plus', 15)} 新建文章</button>
    </div>`;
  }

  const charCount = (current.body || '').replace(/\s/g, '').length;
  const lineCount = (current.body || '').split('\n').length;
  const reading = Math.max(1, Math.round(charCount / 400));
  const preview = content.previewHtml
    ? sanitizeHtml(content.previewHtml)
    : `<div class="console-empty" style="padding:20px 0">开始写作后，这里会实时显示渲染效果。</div>`;

  return `
    <div class="editor-head">
      <div class="editor-head-top">
        <div class="editor-kind">${icon('file', 13)} ${current.isNew ? 'NEW POST' : 'POST'} · ${esc(content.fields?.dateField || 'pubDate')}</div>
        <div class="row" style="gap:6px">
          ${dirtyChipHtml(current)}
          <button type="button" class="icon-btn" data-action="content.delete" title="删除文章">${icon('trash', 16)}</button>
        </div>
      </div>
      <input class="editor-title-input" data-field="title" value="${esc(current.title)}" placeholder="文章标题" autocomplete="off" spellcheck="false">
      <div class="editor-meta-row">
        <div class="field narrow">
          <label>发布日期</label>
          <input class="input" type="date" data-field="date" value="${esc(current.date || today())}">
        </div>
        <div class="field">
          <label>标签 <span class="faint tiny">回车添加</span></label>
          <div class="tag-editor" data-tag-editor="tags">
            ${renderTagTokens('tags')}
            <input data-tag-input="tags" placeholder="${(current.tags || []).length ? '' : '例如：随笔、教程'}" autocomplete="off">
          </div>
        </div>
        <div class="field">
          <label>分类</label>
          <div class="tag-editor" data-tag-editor="categories">
            ${renderTagTokens('categories')}
            <input data-tag-input="categories" placeholder="${(current.categories || []).length ? '' : '可选'}" autocomplete="off">
          </div>
        </div>
      </div>
      <div class="editor-meta-row">
        <div class="field">
          <label>摘要 <span class="faint tiny">显示在列表与分享卡片</span></label>
          <input class="input" data-field="description" value="${esc(current.description || '')}" placeholder="一句话概括这篇文章">
        </div>
        <div class="field status-field">
          <label>状态</label>
          <div class="row" style="gap:14px;min-height:38px">
            <button type="button" class="switch ${current.pinned ? 'on' : ''}" data-toggle="pinned" role="switch" aria-checked="${current.pinned ? 'true' : 'false'}" title="置顶"></button>
            <span class="small muted">置顶</span>
            <button type="button" class="switch ${current.draft ? 'on' : ''}" data-toggle="draft" role="switch" aria-checked="${current.draft ? 'true' : 'false'}" title="草稿"></button>
            <span class="small muted">草稿</span>
          </div>
        </div>
      </div>
      <details style="margin-top:12px">
        <summary class="small muted" style="cursor:pointer">更多字段（链接标识 / 封面 / 更新时间）</summary>
        <div class="editor-meta-row" style="margin-top:10px">
          <div class="field">
            <label>链接标识（slug）</label>
            <input class="input mono" data-field="slug" value="${esc(current.slug || '')}" placeholder="留空则根据标题生成">
          </div>
          <div class="field">
            <label>封面图 URL</label>
            <input class="input mono" data-field="cover" value="${esc(current.cover || '')}" placeholder="/img/cover.jpg">
          </div>
          ${content.fields?.updatedField ? `<div class="field">
            <label>更新时间（${esc(content.fields.updatedField)}）</label>
            <input class="input" type="date" data-field="updated" value="${esc(current.updated || '')}">
          </div>` : ''}
        </div>
      </details>
    </div>

    <div class="editor-body ${content.viewMode === 'split' ? '' : 'single'}">
      ${content.viewMode !== 'preview' ? `
        <div class="editor-pane">
          <div class="editor-pane-head"><span>Markdown</span><span>${lineCount} 行 · ${charCount} 字</span></div>
          <div class="editor-toolbar">
            <button type="button" class="tool-btn" data-md="h2" title="二级标题">H2</button>
            <button type="button" class="tool-btn" data-md="bold" title="加粗">${icon('bold', 14)}</button>
            <button type="button" class="tool-btn" data-md="italic" title="斜体">${icon('italic', 14)}</button>
            <button type="button" class="tool-btn" data-md="link" title="链接">${icon('link', 14)}</button>
            <span class="sep"></span>
            <button type="button" class="tool-btn" data-md="quote" title="引用">${icon('quote', 14)}</button>
            <button type="button" class="tool-btn" data-md="ul" title="无序列表">${icon('list', 14)}</button>
            <button type="button" class="tool-btn" data-md="code" title="代码块">${icon('code', 14)}</button>
            <button type="button" class="tool-btn" data-md="image" title="插入图片">${icon('imagePlus', 14)}</button>
            <span class="grow"></span>
            <div class="segmented" data-viewmode>
              <button type="button" class="${content.viewMode === 'edit' ? 'active' : ''}" data-viewmode-value="edit">编辑</button>
              <button type="button" class="${content.viewMode === 'split' ? 'active' : ''}" data-viewmode-value="split">分屏</button>
              <button type="button" class="${content.viewMode === 'preview' ? 'active' : ''}" data-viewmode-value="preview">预览</button>
            </div>
          </div>
          <textarea class="editor-textarea" data-field="body" spellcheck="false" placeholder="开始写正文…支持 Markdown；可以直接拖入或粘贴图片。">${esc(current.body || '')}</textarea>
          <div class="editor-drop-hint">
            <span>${icon('image', 12)} 支持拖拽 / 粘贴图片自动上传</span>
            <span>Ctrl + S 保存</span>
          </div>
        </div>` : ''}
      ${content.viewMode !== 'edit' ? `
        <div class="editor-pane">
          <div class="editor-pane-head"><span>预览</span><span>约 ${reading} 分钟阅读</span></div>
          <div class="editor-preview"><div class="md-preview" data-preview>${preview}</div></div>
        </div>` : ''}
    </div>

    <div class="editor-actions">
      <div class="row" style="gap:8px">
        <span class="editor-status ${current.dirty ? 'dirty' : ''}" data-editor-status>${dirtyStatusText(current)}</span>
      </div>
      <div class="editor-actions-right">
        <button type="button" class="btn" data-action="content.previewSite" ${state.site?.stats?.outExists ? '' : 'disabled'}>${icon('eye', 14)} 预览站点</button>
        <button type="button" class="btn btn-primary" data-action="content.save">${icon('save', 14)} 保存文章</button>
      </div>
    </div>`;
}

function renderLoadError(title = '文章加载失败') {
  return `<div class="empty" data-content-error role="alert" style="border:0;background:transparent;padding:28px 14px">
    <div class="empty-icon">${icon('alert', 24)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(content.errorMessage || '无法读取文章列表，请检查本地服务后重试。')}</p>
    <button type="button" class="btn btn-primary" data-action="content.retry">${icon('refresh', 14)} 重试</button>
  </div>`;
}

export function render(appState) {
  const site = appState.site;
  const siteId = site?.id || null;
  if (content.siteId !== siteId) {
    if (content.siteId !== null) {
      content.loaded = false;
      content.loading = false;
      content.failed = false;
      content.errorMessage = '';
      content.posts = [];
      content.current = null;
      content.previewHtml = '';
      content.newHandled = false;
      content.query = '';
      content.filter = 'all';
      content.lastSavedAt = '';
      contentLoadSeq += 1;
      openPostSeq += 1;
      previewGate.invalidate();
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    content.siteId = siteId;
  }
  if (content.current) syncDirty();
  if (!site) {
    return `<div class="empty">
      <div class="empty-icon">${icon('pen', 24)}</div>
      <h3>还没有站点</h3>
      <p>先创建或导入一个站点，才能开始写文章。</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-primary" data-action="site.create">创建站点</button>
        <button type="button" class="btn" data-action="site.import">导入已有项目</button>
      </div>
    </div>`;
  }

  const c = counts();
  const failedFirst = content.failed && !content.loaded;
  const loadingFirst = !content.loaded && !content.failed;
  const filters = [
    ['all', `全部 ${c.all}`],
    ['published', `已发布 ${c.published}`],
    ['draft', `草稿 ${c.draft}`],
    ['pinned', `置顶 ${c.pinned}`],
  ];

  return `
    <div class="content-layout">
      <aside class="posts-panel">
        <div class="posts-panel-head">
          <div class="row" style="gap:6px">
            <input class="input input-search" data-post-search value="${esc(content.query)}" placeholder="搜索文章…" style="min-height:34px">
            <button type="button" class="btn btn-primary btn-icon" data-action="content.new" title="新建文章" aria-label="新建文章" style="width:36px;min-height:34px">${icon('plus', 16)}</button>
          </div>
          <div class="posts-filter">
            ${filters.map(([id, label]) => `<button type="button" class="filter-pill ${content.filter === id ? 'active' : ''}" data-filter="${id}">${label}</button>`).join('')}
          </div>
        </div>
        <div class="posts-list" data-posts-list>
          ${failedFirst
            ? renderLoadError('文章列表加载失败')
            : loadingFirst
            ? Array.from({ length: 5 }).map(() => `<div class="skeleton" style="height:58px;margin:8px 6px"></div>`).join('')
            : renderPostList()}
        </div>
      </aside>
      <section class="editor-main" data-editor-main>
        ${failedFirst
          ? `<div class="card card-pad">${renderLoadError('文章加载失败')}</div>`
          : loadingFirst
          ? `<div class="card card-pad"><div class="skeleton" style="height:38px;width:56%;margin-bottom:16px"></div><div class="skeleton" style="height:120px"></div></div>`
          : renderEditor()}
      </section>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 数据与交互                                                          */
/* ------------------------------------------------------------------ */

function applyPostsData(data) {
  content.posts = data.posts || [];
  content.fields = data.fields || null;
  content.tags = data.tags || [];
  content.categories = data.categories || [];
}

async function loadPosts({ keepSelection = true } = {}) {
  const data = await api.get('/api/posts');
  applyPostsData(data);
  if (keepSelection && content.current?.slug) {
    const still = content.posts.find((p) => p.slug === content.current.slug);
    if (!still) content.current = null;
  }
}

async function refreshPostsOnly() {
  await loadPosts();
  const list = document.querySelector('[data-posts-list]');
  if (list) { list.innerHTML = renderPostList(); bindPostItemButtons(); }
  document.querySelectorAll('.filter-pill').forEach((el) => {
    const map = { all: content.posts.length, pinned: content.posts.filter((p) => p.pinned).length, draft: content.posts.filter((p) => p.draft).length, published: content.posts.filter((p) => !p.draft).length };
    const base = el.textContent.split(' ')[0];
    el.textContent = `${base} ${map[el.dataset.filter] || 0}`;
  });
}

async function ensureLoaded(route) {
  if (content.loaded || content.loading || content.failed) return;
  content.loading = true;
  const requestId = ++contentLoadSeq;
  const siteId = state.site?.id;
  try {
    const data = await api.get('/api/posts');
    if (requestId !== contentLoadSeq || state.site?.id !== siteId) return;
    applyPostsData(data);
    content.loaded = true;
    content.failed = false;
    content.errorMessage = '';
    if (route?.params?.new === '1') {
      content.newHandled = true;
      startNewPost();
    } else if (route?.params?.slug && content.posts.some((post) => post.slug === route.params.slug)) {
      await openPost(route.params.slug, { skipGuard: true });
    } else if (!content.current && content.posts.length) {
      await openPost(content.posts[0].slug, { skipGuard: true });
    }
  } catch (e) {
    if (requestId !== contentLoadSeq || state.site?.id !== siteId) return;
    content.failed = true;   // 失败后不自动重试，由用户点击重试或切换站点
    content.errorMessage = e?.message || '加载失败';
    toast(content.errorMessage, { type: 'error' });
  } finally {
    if (requestId === contentLoadSeq) {
      content.loading = false;
      requestRerender();
    }
  }
}

async function openPost(slug, { skipGuard = false } = {}) {
  if (!skipGuard && isDirty()) {
    const ok = await confirmDialog({ title: '放弃未保存的修改？', message: '当前文章有未保存的内容，切换文章会丢失这些修改。', confirmText: '放弃修改', danger: true });
    if (!ok) return;
    discardCurrentChanges({ rerender: false });
  }
  const requestId = ++openPostSeq;
  const siteId = state.site?.id;
  try {
    const data = await api.get(`/api/posts/post?slug=${encodeURIComponent(slug)}`);
    // 请求期间切换了文章/站点或离开了内容页：丢弃过期响应，避免地址栏与编辑器漂移
    if (requestId !== openPostSeq || state.site?.id !== siteId || getRoute().name !== 'content') return;
    content.fields = data.fields || content.fields;
    content.current = {
      slug: data.slug,
      originalSlug: data.slug,
      isNew: false,
      title: data.meta.title || '',
      description: data.meta.description || '',
      date: data.meta.date || today(),
      updated: data.meta.updated || '',
      tags: data.meta.tags || [],
      categories: data.meta.categories || [],
      pinned: Boolean(data.meta.pinned),
      draft: Boolean(data.meta.draft),
      cover: data.meta.cover || '',
      body: data.body || '',
      dirty: false,
    };
    content.current.baseline = postSnapshot(content.current);
    content.previewHtml = '';
    content.lastSavedAt = '';
    previewGate.invalidate();
    clearTimeout(previewTimer);
    previewTimer = null;
    replaceRouteHash(`#/content?slug=${encodeURIComponent(data.slug)}`);
    requestRerender();
    fetchPreview();
  } catch (e) {
    if (requestId !== openPostSeq) return;
    if (getRoute().name === 'content') requestRerender();
    toast(e.message, { type: 'error' });
  }
}

function startNewPost() {
  content.current = {
    slug: '',
    originalSlug: '',
    isNew: true,
    title: '',
    description: '',
    date: today(),
    updated: '',
    tags: [],
    categories: [],
    pinned: false,
    draft: false,
    cover: '',
    body: '',
    dirty: false,
  };
  content.current.baseline = postSnapshot(content.current);
  content.previewHtml = '';
  content.viewMode = 'split';
  previewGate.invalidate();
  clearTimeout(previewTimer);
  previewTimer = null;
  // 新建后地址栏不再保留 ?new=1，避免刷新时再次新建空白文章
  replaceRouteHash('#/content');
  requestRerender();
  setTimeout(() => document.querySelector('[data-field="title"]')?.focus(), 80);
}

async function guardDirtyForNew() {
  if (!isDirty()) return true;
  const ok = await confirmDialog({ title: '放弃未保存的修改？', message: '新建文章会丢失当前未保存的内容。', confirmText: '继续新建', danger: true });
  if (!ok) return false;
  discardCurrentChanges({ rerender: false });
  return true;
}

/** 用户确认放弃未保存修改后：还原到基线（未保存的新文章直接丢弃），后续不再残留 dirty */
function discardCurrentChanges({ rerender = true } = {}) {
  const current = content.current;
  if (!current) return;
  if (current.isNew && !current.originalSlug) {
    content.current = null;
  } else {
    const restored = restorePostSnapshot(current.baseline);
    if (restored) Object.assign(current, restored);
    if (content.current) content.current.dirty = false;
  }
  content.previewHtml = '';
  previewGate.invalidate();
  clearTimeout(previewTimer);
  previewTimer = null;
  if (rerender && getRoute().name === 'content') requestRerender();
}

async function savePost(button) {
  // 保存单飞：请求进行中时忽略连点、连按/长按 Ctrl+S 带来的重复调用，避免并发写盘与按钮状态错乱
  if (!saveGate.tryStart()) return;
  try {
    const current = content.current;
    if (!current) return;
    if (!current.title.trim()) {
      toast('请先填写文章标题', { type: 'warn' });
      document.querySelector('[data-field="title"]')?.focus();
      return;
    }
    setButtonLoading(button, true, '保存中…');
    updateStatus('保存中…', false);
    const siteId = state.site?.id;
    const sent = {
      title: current.title.trim(),
      description: current.description,
      date: current.date,
      updated: current.updated,
      tags: [...(current.tags || [])],
      categories: [...(current.categories || [])],
      pinned: Boolean(current.pinned),
      draft: Boolean(current.draft),
      cover: current.cover,
      slug: current.slug || '',
      body: current.body,
    };
    let result;
    try {
      result = await api.post('/api/posts/save', {
        siteId,
        originalSlug: current.originalSlug || undefined,
        slug: current.slug || undefined,
        title: sent.title,
        description: sent.description,
        date: sent.date,
        updated: sent.updated,
        tags: sent.tags,
        categories: sent.categories,
        pinned: sent.pinned,
        draft: sent.draft,
        cover: sent.cover,
        body: sent.body,
      });
    } catch (e) {
      updateStatus('保存失败', true);
      toast(e.message, { type: 'error', duration: 6000 });
      return;
    }
    // 文章已成功写入磁盘：之后的列表/bootstrap 刷新失败只提示刷新失败，不能回退成“保存失败”或未保存
    const stillCurrent = content.current === current;
    if (stillCurrent) {
      if (current.slug === sent.slug) current.slug = result.slug;
      current.originalSlug = result.slug;
      current.isNew = false;
      // 基线记录的是实际提交并写入的内容；保存期间用户继续输入的文字仍会被判定为未保存
      current.baseline = postSnapshot({ ...sent, slug: result.slug });
      content.lastSavedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
      const slugInput = document.querySelector('[data-field="slug"]');
      if (slugInput && current.slug === result.slug) slugInput.value = result.slug;
      updateDirtyUi();
      if (state.site?.id === siteId && getRoute().name === 'content') {
        replaceRouteHash(`#/content?slug=${encodeURIComponent(result.slug)}`);
      }
    }
    toast('文章已保存', { type: 'ok', duration: 2000 });
    if (state.site?.id === siteId) {
      let refreshError = '';
      try {
        await refreshPostsOnly();
      } catch (error) {
        refreshError = error?.message || '文章列表刷新失败';
      }
      if (!refreshError) {
        const boot = await refreshBootstrap({ silent: true });
        if (!boot) refreshError = '页面状态刷新失败';
      }
      if (refreshError) {
        toast(`文章已保存，但刷新页面数据失败：${refreshError}`, { type: 'warn', duration: 6000 });
      }
    }
  } finally {
    setButtonLoading(button, false);
    updateToolsVisibility();
    saveGate.finish();
  }
}

function updateStatus(text, dirty) {
  const el = document.querySelector('[data-editor-status]');
  if (el) {
    el.textContent = text;
    el.classList.toggle('dirty', Boolean(dirty));
  }
}

function updateToolsVisibility() {
  const save = document.querySelector('[data-action="content.save"]');
  if (save) save.disabled = false;
}

function markDirty() {
  if (!content.current) return;
  updateDirtyUi();
}

function updateDirtyUi() {
  if (!content.current) return;
  const dirty = syncDirty();
  updateStatus(dirtyStatusText(content.current), dirty);
  const chip = document.querySelector('.editor-head .chip');
  if (chip) {
    const chipState = dirtyChipState(content.current);
    chip.className = chipState.className;
    chip.innerHTML = chipState.inner;
  }
}

function fetchPreview() {
  if (!content.current) return;
  // 每次编辑/切换立即作废之前的预览请求，只有最新一次请求的响应可以更新预览
  const seq = previewGate.next();
  const post = content.current;
  const markdown = post.body || '';
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    previewTimer = null;
    if (!previewGate.isCurrent(seq) || content.current !== post) return;
    if (!markdown) {
      content.previewHtml = '';
      const pane = document.querySelector('[data-preview]');
      if (pane) pane.innerHTML = '<div class="console-empty" style="padding:20px 0">开始写作后，这里会实时显示渲染效果。</div>';
      return;
    }
    try {
      const response = await api.post('/api/preview', { markdown });
      if (!previewGate.isCurrent(seq) || content.current !== post) return;
      content.previewHtml = response.html || '';
      const pane = document.querySelector('[data-preview]');
      if (pane) pane.innerHTML = sanitizeHtml(content.previewHtml);
    } catch { /* 预览失败不打断写作 */ }
  }, 320);
}

function insertAtCursor(textarea, before, after = '', placeholder = '') {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const selected = textarea.value.slice(start, end) || placeholder;
  const next = textarea.value.slice(0, start) + before + selected + after + textarea.value.slice(end);
  textarea.value = next;
  textarea.selectionStart = start + before.length;
  textarea.selectionEnd = start + before.length + selected.length;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.focus();
}

function bindToolbar() {
  const textarea = document.querySelector('[data-field="body"]');
  if (!textarea) return;
  document.querySelectorAll('[data-md]').forEach((button) => {
    button.addEventListener('click', async () => {
      const kind = button.dataset.md;
      if (kind === 'image') { pickImage(); return; }
      if (kind === 'h2') insertAtCursor(textarea, '\n## ', '', '小标题');
      if (kind === 'bold') insertAtCursor(textarea, '**', '**', '加粗文字');
      if (kind === 'italic') insertAtCursor(textarea, '*', '*', '斜体文字');
      if (kind === 'link') insertAtCursor(textarea, '[', '](https://)', '链接文字');
      if (kind === 'quote') insertAtCursor(textarea, '\n> ', '', '引用内容');
      if (kind === 'ul') insertAtCursor(textarea, '\n- ', '', '列表项');
      if (kind === 'code') insertAtCursor(textarea, '\n```\n', '\n```\n', '代码');
    });
  });
}

function pickImage() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) uploadIntoEditor(file);
  });
  input.click();
}

async function uploadIntoEditor(file) {
  if (!state.site) return;
  try {
    toast('正在上传图片…', { type: 'info', duration: 1600 });
    const result = await uploadMedia(state.site.id, file);
    const textarea = document.querySelector('[data-field="body"]');
    const alt = file.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '') || '图片';
    if (textarea) {
      insertAtCursor(textarea, `\n\n![${alt}](${result.item.url})\n\n`);
    } else if (content.current) {
      content.current.body += `\n\n![${alt}](${result.item.url})\n\n`;
      markDirty();
      fetchPreview();
    }
    toast('图片已上传并插入', { type: 'ok', duration: 2000 });
  } catch (e) {
    toast(e.message, { type: 'error' });
  }
}

function refreshTagEditor(editor, kind) {
  const values = content.current?.[kind] || [];
  const placeholder = kind === 'tags' ? '例如：随笔、教程' : '可选';
  editor.innerHTML = `${renderTagTokens(kind)}<input data-tag-input="${kind}" placeholder="${values.length ? '' : placeholder}" autocomplete="off">`;
}

function bindTagEditors() {
  document.querySelectorAll('[data-tag-editor]').forEach((editor) => {
    if (editor.dataset.bound === '1') return;
    editor.dataset.bound = '1';
    const kind = editor.dataset.tagEditor;

    const commit = () => {
      const input = editor.querySelector('[data-tag-input]');
      if (!input || !content.current) return;
      const raw = input.value.trim();
      if (!raw) return;
      const values = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      content.current[kind] = [...new Set([...(content.current[kind] || []), ...values])];
      markDirty();
      refreshTagEditor(editor, kind);
      editor.querySelector('[data-tag-input]')?.focus();
    };

    // 事件委托挂在容器上，内部 input 被重绘后依然有效
    editor.addEventListener('keydown', (event) => {
      const input = event.target.closest('[data-tag-input]');
      if (!input) return;
      if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Backspace' && !input.value && content.current?.[kind]?.length) {
        content.current[kind].pop();
        markDirty();
        refreshTagEditor(editor, kind);
        editor.querySelector('[data-tag-input]')?.focus();
      }
    });
    editor.addEventListener('focusout', (event) => {
      if (event.target.closest('[data-tag-input]')) commit();
    });
    editor.addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-tag]');
      if (!button) return;
      event.preventDefault();
      content.current[kind] = (content.current[kind] || []).filter((item) => item !== button.dataset.value);
      markDirty();
      refreshTagEditor(editor, kind);
      editor.querySelector('[data-tag-input]')?.focus();
    });
  });
}

function bindEditor() {
  const current = content.current;
  if (!current) return;
  const title = document.querySelector('[data-field="title"]');
  title?.addEventListener('input', () => {
    current.title = title.value;
    markDirty();
  });

  const body = document.querySelector('[data-field="body"]');
  if (body) {
    body.addEventListener('input', () => {
      current.body = body.value;
      markDirty();
      fetchPreview();
      const pane = document.querySelector('.editor-pane-head span:last-child');
      const chars = body.value.replace(/\s/g, '').length;
      const lines = body.value.split('\n').length;
      if (pane) pane.textContent = `${lines} 行 · ${chars} 字`;
    });
    body.addEventListener('paste', (event) => {
      const file = [...(event.clipboardData?.files || [])].find((item) => item.type.startsWith('image/'));
      if (file) {
        event.preventDefault();
        uploadIntoEditor(file);
      }
    });
    body.addEventListener('dragover', (event) => { event.preventDefault(); });
    body.addEventListener('drop', (event) => {
      const file = [...(event.dataTransfer?.files || [])].find((item) => item.type.startsWith('image/'));
      if (file) {
        event.preventDefault();
        uploadIntoEditor(file);
      }
    });
  }

  document.querySelectorAll('[data-field]').forEach((field) => {
    if (['body', 'title'].includes(field.dataset.field)) return;
    field.addEventListener('input', () => {
      current[field.dataset.field] = field.value;
      markDirty();
    });
  });

  document.querySelectorAll('[data-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.toggle;
      current[key] = !current[key];
      button.classList.toggle('on', current[key]);
      button.setAttribute('aria-checked', String(current[key]));
      markDirty();
    });
  });

  document.querySelectorAll('[data-viewmode-value]').forEach((button) => {
    button.addEventListener('click', () => {
      content.viewMode = button.dataset.viewmodeValue;
      requestRerender();
    });
  });

  bindToolbar();
  bindTagEditors();

  document.querySelector('[data-preview]')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-copy-code]');
    if (!button) return;
    const code = button.closest('pre')?.querySelector('code')?.textContent || '';
    navigator.clipboard.writeText(code).then(() => toast('代码已复制', { type: 'ok', duration: 1500 })).catch(() => {});
  });

  if (!content.previewHtml && current.body) fetchPreview();
}

function bindPostItemButtons() {
  document.querySelectorAll('[data-slug]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.slug === content.current?.slug) return;
      openPost(button.dataset.slug);
    });
  });
}

function bindPostList() {
  bindPostItemButtons();
  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      content.filter = button.dataset.filter;
      requestRerender();
    });
  });
}

function bindPostSearch() {
  const search = document.querySelector('[data-post-search]');
  if (!search || search.dataset.bound) return;
  search.dataset.bound = '1';
  search.addEventListener('input', debounce(() => {
    content.query = search.value;
    const list = document.querySelector('[data-posts-list]');
    if (list) list.innerHTML = renderPostList();
    bindPostItemButtons();
  }, 200));
}

export function bind(appState, route) {
  if (!appState.site) return;
  if (route?.params?.new === '1') {
    if (!content.newHandled) {
      content.newHandled = true;
      if (content.loaded) {
        guardDirtyForNew().then((ok) => {
          if (ok) {
            startNewPost();
            return;
          }
          // 取消新建：把地址栏还原为当前编辑器中的文章，避免刷新后重新触发新建
          const current = content.current;
          const slug = current && !current.isNew ? (current.originalSlug || current.slug) : '';
          replaceRouteHash(slug ? `#/content?slug=${encodeURIComponent(slug)}` : '#/content');
        });
      }
    }
  } else {
    content.newHandled = false;
  }

  if (!content.loaded) {
    ensureLoaded(route);
    return;
  }

  bindPostList();
  bindPostSearch();
  bindEditor();

  setLeaveGuard(async () => {
    if (!isDirty()) return true;
    const ok = await confirmDialog({
      title: '有未保存的修改',
      message: '离开内容页会丢失当前文章的修改，确定要离开吗？',
      confirmText: '离开',
      danger: true,
    });
    if (ok) discardCurrentChanges();
    return ok;
  });

  if (keyHandler) document.removeEventListener('keydown', keyHandler);
  keyHandler = (event) => {
    if (!isSaveShortcut(event)) return;
    event.preventDefault();   // 长按 repeat 也要拦截浏览器默认的「保存网页」
    if (!shouldStartSave(event, { saving: saveGate.busy })) return;
    const saveButton = document.querySelector('[data-action="content.save"]');
    if (saveButton) savePost(saveButton);
  };
  document.addEventListener('keydown', keyHandler);

  syncRouteToEditor(route);
}

/** 让地址栏文章与编辑器保持一致：前进/后退或带 slug 深链进入时打开对应文章；当前文章同步回 URL */
function syncRouteToEditor(route) {
  if (!content.loaded || !state.site) return;
  const routeSlug = route?.params?.slug || '';
  const current = content.current;
  if (!current) {
    if (routeSlug && content.posts.some((post) => post.slug === routeSlug)) {
      openPost(routeSlug, { skipGuard: true });
    } else if (content.posts.length) {
      openPost(content.posts[0].slug, { skipGuard: true });
    } else if (routeSlug) {
      replaceRouteHash('#/content');
    }
    return;
  }
  if (current.isNew) {
    if (routeSlug) {
      if (content.posts.some((post) => post.slug === routeSlug)) openPost(routeSlug, { skipGuard: true });
      else replaceRouteHash('#/content');
    }
    return;
  }
  const currentSlug = current.originalSlug || current.slug;
  if (routeSlug && routeSlug !== current.originalSlug) {
    if (content.posts.some((post) => post.slug === routeSlug)) openPost(routeSlug, { skipGuard: true });
    else if (currentSlug) replaceRouteHash(`#/content?slug=${encodeURIComponent(currentSlug)}`);
    return;
  }
  if (!routeSlug && currentSlug) {
    replaceRouteHash(`#/content?slug=${encodeURIComponent(currentSlug)}`);
  }
}

export function destroy() {
  clearLeaveGuard();
  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler);
    keyHandler = null;
  }
}

export const actions = {
  'content.new': async () => {
    if (!(await guardDirtyForNew())) return;
    startNewPost();
  },
  'content.retry': async () => {
    if (content.loading) return;
    content.failed = false;
    content.errorMessage = '';
    const pending = ensureLoaded(getRoute());
    requestRerender();
    await pending;
  },
  'content.save': (el) => savePost(el),
  'content.delete': async () => {
    if (!content.current?.originalSlug) {
      content.current = null;
      previewGate.invalidate();
      replaceRouteHash('#/content');
      requestRerender();
      return;
    }
    const ok = await confirmDialog({
      title: '删除文章',
      message: `确定删除「${content.current.title || content.current.slug}」吗？文件会从磁盘移除，无法撤销。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.post('/api/posts/delete', { siteId: state.site.id, slug: content.current.originalSlug });
      content.current = null;
      content.loaded = false;
      previewGate.invalidate();
      replaceRouteHash('#/content');
      await refreshPostsOnly();
      await refreshBootstrap({ silent: true });
      toast('文章已删除', { type: 'ok' });
      requestRerender();
      await ensureLoaded();
    } catch (e) {
      toast(e.message, { type: 'error' });
    }
  },
  'content.previewSite': () => {
    if (!state.site?.stats?.outExists) { toast('还没有构建产物，先构建站点', { type: 'warn' }); return; }
    window.open(`/preview/${encodeURIComponent(state.site.id)}/`, '_blank', 'noopener');
  },
};
