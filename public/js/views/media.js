import { icon } from '../icons.js';
import { api, uploadMedia, siteAssetUrl } from '../api.js';
import { state, requestRerender, refreshBootstrap } from '../core.js';
import { toast, confirmDialog, copyWithToast } from '../ui.js';
import { esc, formatBytes, timeAgo, debounce } from '../utils.js';

const mediaState = {
  loaded: false,
  loading: false,
  failed: false,
  errorMessage: '',
  items: [],
  query: '',
  siteId: null,
};

function filtered() {
  const query = mediaState.query.trim().toLowerCase();
  if (!query) return mediaState.items;
  return mediaState.items.filter((item) => item.name.toLowerCase().includes(query));
}

function renderGrid() {
  const items = filtered();
  if (!items.length) {
    return `<div class="empty" style="grid-column:1/-1">
      <div class="empty-icon">${icon('image', 24)}</div>
      <h3>${mediaState.query ? '没有匹配的素材' : '还没有素材'}</h3>
      <p>${mediaState.query ? '换个关键词试试。' : '拖拽图片到这里，或点击右上角上传。图片会保存到站点的 public 目录。'}</p>
      ${mediaState.query ? '' : `<button type="button" class="btn btn-primary" data-action="media.upload">${icon('upload', 14)} 上传图片</button>`}
    </div>`;
  }
  return items.map((item) => `
    <article class="media-card">
      <div class="media-thumb">
        ${item.isImage
          ? `<img data-thumb src="${esc(siteAssetUrl(state.site.id, item.url))}" alt="${esc(item.name)}" loading="lazy">`
          : `<span class="file-icon">${icon('file', 28)}</span>`}
      </div>
      <div class="media-info">
        <div class="media-name" title="${esc(item.name)}">${esc(item.name)}</div>
        <div class="media-meta"><span>${esc(item.sizeLabel || formatBytes(item.size))}</span><span>${esc(timeAgo(item.mtime))}</span></div>
        <div class="media-actions">
          <button type="button" class="btn btn-sm" data-action="media.copyMarkdown" data-name="${esc(item.name)}" data-url="${esc(item.url)}" title="复制 Markdown">${icon('copy', 12)} MD</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="media.copyUrl" data-url="${esc(item.url)}" title="复制链接">${icon('link', 12)}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="media.delete" data-name="${esc(item.name)}" data-path="${esc(item.rel)}" title="删除">${icon('trash', 12)}</button>
        </div>
      </div>
    </article>`).join('');
}

export function render(appState) {
  const site = appState.site;
  if (!site) {
    return `<div class="empty">
      <div class="empty-icon">${icon('image', 24)}</div>
      <h3>还没有站点</h3>
      <p>创建或导入站点后，这里会显示可用于文章的图片与素材。</p>
      <div class="empty-actions"><button type="button" class="btn btn-primary" data-action="site.create">创建站点</button></div>
    </div>`;
  }
  if (mediaState.siteId && mediaState.siteId !== site.id) {
    mediaState.loaded = false;
    mediaState.loading = false;
    mediaState.failed = false;
    mediaState.errorMessage = '';
    mediaState.items = [];
    mediaState.query = '';
  }
  mediaState.siteId = site.id;

  return `
    <div class="media-toolbar">
      <div>
        <div class="section-title">${icon('image', 18)} 素材库</div>
        <div class="section-sub">保存位置：<span class="mono">${esc(site.mediaDir || 'public/img')}</span> · 共 ${mediaState.items.length} 个文件</div>
      </div>
      <div class="row">
        <input class="input input-search" data-media-search value="${esc(mediaState.query)}" placeholder="搜索素材…" style="min-height:34px;width:200px">
        <button type="button" class="btn btn-primary" data-action="media.upload">${icon('upload', 14)} 上传图片</button>
      </div>
    </div>

    <div class="dropzone" data-dropzone>
      <span class="dropzone-icon">${icon('upload', 20)}</span>
      <div>
        <div class="dropzone-title">拖拽图片到这里上传</div>
        <div class="dropzone-sub">支持 png / jpg / gif / webp / svg / avif，单张不超过 15MB；也可以直接粘贴到文章编辑器。</div>
      </div>
    </div>

    <div class="section" style="margin-top:18px">
      ${mediaState.failed && !mediaState.loaded
        ? `<div class="empty" data-media-error role="alert">
            <div class="empty-icon">${icon('alert', 24)}</div>
            <h3>素材加载失败</h3>
            <p>${esc(mediaState.errorMessage || '无法读取素材列表，请检查本地服务后重试。')}</p>
            <button type="button" class="btn btn-primary" data-action="media.retry">${icon('refresh', 14)} 重试</button>
          </div>`
        : !mediaState.loaded
        ? `<div class="media-grid">${Array.from({ length: 6 }).map(() => '<div class="skeleton" style="height:220px;border-radius:14px"></div>').join('')}</div>`
        : `<div class="media-grid" data-media-grid>${renderGrid()}</div>`}
    </div>`;
}

async function loadMedia() {
  if (mediaState.loading || mediaState.failed) return;
  mediaState.loading = true;
  const siteId = state.site?.id;
  try {
    const data = await api.get('/api/media');
    if (state.site?.id !== siteId) return;
    mediaState.items = data.items || [];
    mediaState.loaded = true;
    mediaState.failed = false;
    mediaState.errorMessage = '';
  } catch (e) {
    if (state.site?.id !== siteId) return;
    mediaState.failed = true;   // 失败后不自动重试，由用户点击重试或切换站点
    mediaState.errorMessage = e?.message || '加载失败';
    toast(mediaState.errorMessage, { type: 'error' });
  } finally {
    if (state.site?.id === siteId) {
      mediaState.loading = false;
      requestRerender();
    }
  }
}

async function uploadFiles(files) {
  if (!state.site || !files?.length) return;
  const images = [...files].filter((file) => file.type.startsWith('image/'));
  if (!images.length) { toast('请选择图片文件', { type: 'warn' }); return; }
  let done = 0;
  for (const file of images) {
    try {
      await uploadMedia(state.site.id, file);
      done += 1;
    } catch (e) {
      toast(`${file.name}：${e.message}`, { type: 'error' });
    }
  }
  if (done) {
    toast(`已上传 ${done} 张图片`, { type: 'ok' });
    mediaState.loaded = false;
    mediaState.failed = false;
    await loadMedia();
    await refreshBootstrap({ silent: true });
  }
}

export function bind(appState) {
  if (!appState.site) return;
  if (!mediaState.loaded && !mediaState.failed) loadMedia();

  const search = document.querySelector('[data-media-search]');
  search?.addEventListener('input', debounce(() => {
    mediaState.query = search.value;
    const grid = document.querySelector('[data-media-grid]');
    if (grid) grid.innerHTML = renderGrid();
    bindThumbFallback();
  }, 180));

  const dropzone = document.querySelector('[data-dropzone]');
  if (dropzone) {
    dropzone.addEventListener('dragover', (event) => { event.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragover');
      uploadFiles(event.dataTransfer.files);
    });
    dropzone.addEventListener('click', () => pickFiles());
  }
  bindThumbFallback();
}

function bindThumbFallback() {
  document.querySelectorAll('[data-thumb]').forEach((img) => {
    img.addEventListener('error', () => {
      const parent = img.parentElement;
      if (parent) parent.innerHTML = `<span class="file-icon">${icon('image', 28)}</span>`;
    });
  });
}

function pickFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.addEventListener('change', () => uploadFiles(input.files));
  input.click();
}

export const actions = {
  'media.upload': () => pickFiles(),
  'media.retry': async () => {
    if (mediaState.loading) return;
    mediaState.failed = false;
    mediaState.errorMessage = '';
    mediaState.loaded = false;
    const pending = loadMedia();
    requestRerender();
    await pending;
  },
  'media.copyMarkdown': (el) => {
    const alt = el.dataset.name.replace(/\.[^.]+$/, '').replace(/[[\]()]/g, '');
    copyWithToast(`![${alt}](${el.dataset.url})`, 'Markdown 已复制');
  },
  'media.copyUrl': (el) => copyWithToast(el.dataset.url, '图片链接已复制'),
  'media.delete': async (el) => {
    if (!state.site) return;
    const name = el.dataset.name;
    const relPath = el.dataset.path || name;
    const ok = await confirmDialog({
      title: '删除素材',
      message: `确定删除「${name}」吗？引用它的文章可能会出现图片 404。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.post('/api/media/delete', { siteId: state.site.id, path: relPath });
      mediaState.items = mediaState.items.filter((item) => item.rel !== relPath);
      await refreshBootstrap({ silent: true });
      const grid = document.querySelector('[data-media-grid]');
      if (grid) grid.innerHTML = renderGrid();
      bindThumbFallback();
      toast('素材已删除', { type: 'ok' });
    } catch (e) {
      toast(e.message, { type: 'error' });
    }
  },
};
