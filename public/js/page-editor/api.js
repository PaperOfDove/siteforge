/**
 * 页面编辑器 · API 封装（Phase 1/2/3A/4A 后端接口：页面/保存/锁/事件流/快照 + 真实构建预览 + 模板库/导入/计划/应用；不调用 drafts / PWA 离线接口）。
 *
 * 纯逻辑工厂：不静态导入 public/js/api.js（其在导入时会读取 DOM）；令牌在请求时惰性读取
 * <meta name="siteforge-token">，也可通过 options.token / options.fetchImpl 注入，便于 Node 单测。
 * 事件流（/events）仅暴露 URL 与带请求头的 fetch 辅助；不自动建立连接。
 */

export const PAGE_EDITOR_API_PREFIX = '/api/page-editor';
export const EDITOR_API_VERSION = 1;

export class PageEditorApiError extends Error {
  constructor(message, status = 0, code = '', details = null) {
    super(message);
    this.name = 'PageEditorApiError';
    this.status = status;
    this.code = code;
    // 服务端结构化附加字段（如 CONFLICT 的 conflicts/diskTime、契约校验的 errors）
    this.details = details && typeof details === 'object' ? details : null;
  }
}

function defaultReadToken() {
  try {
    if (typeof document !== 'undefined' && document.querySelector) {
      return document.querySelector('meta[name="siteforge-token"]')?.getAttribute('content') || '';
    }
  } catch { /* ignore */ }
  return '';
}

function toQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, value === true ? '1' : String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function createPageEditorApi(options = {}) {
  const baseUrl = String(options.baseUrl || '');
  const tokenOption = options.token;
  const fetchImpl = options.fetchImpl
    || (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? (...args) => globalThis.fetch(...args)
      : null);
  const onSessionInvalid = typeof options.onSessionInvalid === 'function' ? options.onSessionInvalid : null;

  function resolveToken() {
    if (typeof tokenOption === 'function') return String(tokenOption() || '');
    if (tokenOption !== undefined) return String(tokenOption || '');
    return defaultReadToken();
  }

  function sitePath(siteId, suffix) {
    const id = String(siteId ?? '');
    if (!id) throw new PageEditorApiError('缺少站点 ID', 0, 'SITE_ID_REQUIRED');
    return `${PAGE_EDITOR_API_PREFIX}/sites/${encodeURIComponent(id)}${suffix}`;
  }

  async function request(method, path, body, requestOptions = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new PageEditorApiError('当前环境不支持 fetch', 0, 'FETCH_UNAVAILABLE');
    }
    const headers = { 'x-siteforge-token': resolveToken() };
    // 服务端对所有写方法（POST/PUT/PATCH/DELETE，除 /api/export/zip）强制要求
    // Content-Type: application/json — 即使 DELETE 没有请求体也必须带该头，否则 415。
    const upperMethod = String(method || 'GET').toUpperCase();
    if (body !== undefined || (upperMethod !== 'GET' && upperMethod !== 'HEAD')) {
      headers['Content-Type'] = 'application/json';
    }
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: requestOptions.signal,
        ...(requestOptions.keepalive ? { keepalive: true } : {}),
      });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new PageEditorApiError('无法连接本地服务，请确认 SiteForge 窗口仍在运行', 0, 'NETWORK');
    }
    const contentType = String(response.headers?.get?.('content-type') || '');
    let data = null;
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      const text = await response.text().catch(() => '');
      data = text ? { error: text } : null;
    }
    if (!response.ok) {
      if (response.status === 401 && data?.code === 'SESSION_INVALID') onSessionInvalid?.();
      throw new PageEditorApiError(
        data?.error || data?.message || `请求失败（HTTP ${response.status}）`,
        response.status,
        data?.code || '',
        data && typeof data === 'object' ? data : null,
      );
    }
    return data;
  }

  function eventsPath(siteId, params = {}) {
    return sitePath(siteId, `/events${toQuery(params)}`);
  }

  async function rawGet(path, requestOptions = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new PageEditorApiError('当前环境不支持 fetch', 0, 'FETCH_UNAVAILABLE');
    }
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { 'x-siteforge-token': resolveToken() },
        signal: requestOptions.signal,
      });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new PageEditorApiError('无法连接本地服务，请确认 SiteForge 窗口仍在运行', 0, 'NETWORK');
    }
    if (!response.ok) {
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (response.status === 401 && data?.code === 'SESSION_INVALID') onSessionInvalid?.();
      throw new PageEditorApiError(
        data?.error || data?.message || `请求失败（HTTP ${response.status}）`,
        response.status,
        data?.code || '',
        data && typeof data === 'object' ? data : null,
      );
    }
    return response;
  }

  function templateAssetPath(templateId, version, path) {
    return `${PAGE_EDITOR_API_PREFIX}/templates/${encodeURIComponent(String(templateId ?? ''))}/${encodeURIComponent(String(version ?? ''))}/asset?path=${encodeURIComponent(String(path ?? ''))}`;
  }

  const api = {
    /* —— Phase 1 只读信息 —— */
    overview(siteId, opts = {}) {
      return request('GET', sitePath(siteId, '/overview'), undefined, opts);
    },
    pages(siteId, opts = {}) {
      const query = toQuery({ rescan: opts.rescan ? 1 : undefined });
      return request('GET', sitePath(siteId, `/pages${query}`), undefined, opts);
    },
    state(siteId, params = {}, opts = {}) {
      return request('GET', sitePath(siteId, `/state${toQuery(params)}`), undefined, opts);
    },
    /* —— 页面打开 / 文件读取 / 保存（Phase 1） —— */
    openPage(siteId, pageId, opts = {}) {
      return request('POST', sitePath(siteId, '/page/open'), { pageId }, opts);
    },
    readFiles(siteId, paths, opts = {}) {
      return request('POST', sitePath(siteId, '/files/read'), { paths }, opts);
    },
    save(siteId, body, opts = {}) {
      return request('POST', sitePath(siteId, '/save'), body, opts);
    },
    /* —— 快照 / 回滚（Phase 1） —— */
    listSnapshots(siteId, params = {}, opts = {}) {
      return request('GET', sitePath(siteId, `/snapshots${toQuery(params)}`), undefined, opts);
    },
    getSnapshot(siteId, snapshotId, opts = {}) {
      return request('GET', sitePath(siteId, `/snapshots/${encodeURIComponent(String(snapshotId))}`), undefined, opts);
    },
    readSnapshotFile(siteId, snapshotId, rel, opts = {}) {
      const query = toQuery({ rel });
      return request('GET', sitePath(siteId, `/snapshots/${encodeURIComponent(String(snapshotId))}/file${query}`), undefined, opts);
    },
    planRollback(siteId, snapshotId, opts = {}) {
      return request('POST', sitePath(siteId, '/snapshots/plan'), { snapshotId }, opts);
    },
    rollback(siteId, body, opts = {}) {
      return request('POST', sitePath(siteId, '/snapshots/rollback'), body, opts);
    },
    deleteSnapshot(siteId, snapshotId, opts = {}) {
      return request('DELETE', sitePath(siteId, `/snapshots/${encodeURIComponent(String(snapshotId))}`), undefined, opts);
    },
    /* —— 真实构建预览（Phase 3A/3B：仅编辑器预览任务，不调用 SiteForge 构建/部署） —— */
    previewBuild(siteId, body, opts = {}) {
      return request('POST', sitePath(siteId, '/preview-build'), body, opts);
    },
    cancelPreviewBuild(siteId, jobId, body, opts = {}) {
      return request('POST', sitePath(siteId, `/preview-build/${encodeURIComponent(String(jobId))}/cancel`), body, opts);
    },
    listPreviews(siteId, opts = {}) {
      return request('GET', sitePath(siteId, '/previews'), undefined, opts);
    },
    /** 编辑器自封装任务轮询：GET /api/jobs/:id?since=<seq>（不使用 SiteForge 全局 watchJob） */
    getJob(jobId, since = 0, opts = {}) {
      const cursor = Number.isFinite(Number(since)) && Number(since) > 0 ? Math.floor(Number(since)) : 0;
      return request('GET', `/api/jobs/${encodeURIComponent(String(jobId))}?since=${cursor}`, undefined, opts);
    },
    /* —— 模板库 / 导入预检 / 计划 / 应用（Phase 4A/4B：仅本地模板库，不做 URL/Git/市场抓取） —— */
    listTemplates(siteId, opts = {}) {
      const query = toQuery({ siteId });
      return request('GET', `${PAGE_EDITOR_API_PREFIX}/templates${query}`, undefined, opts);
    },
    getTemplateDetail(templateId, version, siteId = '', opts = {}) {
      const query = toQuery({ siteId });
      return request('GET', `${PAGE_EDITOR_API_PREFIX}/templates/${encodeURIComponent(String(templateId ?? ''))}/${encodeURIComponent(String(version ?? ''))}/detail${query}`, undefined, opts);
    },
    templateAssetPath,
    /** 带令牌读取模板缩略图资产（返回原始 Response；由调用方转 blob URL 展示，不写入 DOM 文本） */
    fetchTemplateAsset(templateId, version, path, opts = {}) {
      return rawGet(templateAssetPath(templateId, version, path), opts);
    },
    importTemplate(body, opts = {}) {
      return request('POST', `${PAGE_EDITOR_API_PREFIX}/templates/import`, body, opts);
    },
    deleteTemplate(templateId, version, opts = {}) {
      return request('DELETE', `${PAGE_EDITOR_API_PREFIX}/templates/${encodeURIComponent(String(templateId ?? ''))}/${encodeURIComponent(String(version ?? ''))}`, undefined, opts);
    },
    planTemplate(body, opts = {}) {
      return request('POST', `${PAGE_EDITOR_API_PREFIX}/templates/plan`, body, opts);
    },
    applyTemplate(body, opts = {}) {
      return request('POST', `${PAGE_EDITOR_API_PREFIX}/templates/apply`, body, opts);
    },
    /* —— 编辑锁（Phase 1） —— */
    lock(siteId, body, opts = {}) {
      return request('POST', sitePath(siteId, '/lock'), body, opts);
    },
    /* —— 事件流（Phase 1）：URL + 带令牌请求头的一次性 fetch；不自动重连 —— */
    eventsPath,
    eventsFetch(siteId, params = {}, opts = {}) {
      if (typeof fetchImpl !== 'function') {
        throw new PageEditorApiError('当前环境不支持 fetch', 0, 'FETCH_UNAVAILABLE');
      }
      return fetchImpl(`${baseUrl}${eventsPath(siteId, params)}`, {
        method: 'GET',
        headers: { 'x-siteforge-token': resolveToken() },
        signal: opts.signal,
      });
    },
    /* —— 站点切换所需的最小既有接口（/api/bootstrap、/api/sites/activate） —— */
    bootstrap(opts = {}) {
      return request('GET', '/api/bootstrap', undefined, opts);
    },
    /** 本机服务健康探活（Phase 5B 重连/离线检测；服务端 /api/health 不要求令牌） */
    health(opts = {}) {
      return request('GET', '/api/health', undefined, opts);
    },
    activateSite(id, opts = {}) {
      return request('POST', '/api/sites/activate', { id }, opts);
    },
    /* —— 既有素材接口（沿用站点 public/img 素材目录，不新建素材库） —— */
    listMedia(opts = {}) {
      return request('GET', '/api/media', undefined, opts);
    },
    uploadMedia(siteId, { name, dataUrl }, opts = {}) {
      return request('POST', '/api/media/upload', { siteId, name, dataUrl }, opts);
    },
    /* —— 低层入口（测试/扩展用） —— */
    request,
  };
  return api;
}

export const pageEditorApi = createPageEditorApi();

export default { PAGE_EDITOR_API_PREFIX, EDITOR_API_VERSION, PageEditorApiError, createPageEditorApi, pageEditorApi };
