/** 与本地 SiteForge 服务通信 */
import { fileToDataUrl } from './utils.js';

const token = document.querySelector('meta[name="siteforge-token"]')?.getAttribute('content') || '';
const version = document.querySelector('meta[name="siteforge-version"]')?.getAttribute('content') || '1.0.0';

export const APP_VERSION = version;
export const TOKEN = token;

export class ApiError extends Error {
  constructor(message, status, code = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let sessionInvalidHandler = null;
export function onSessionInvalid(fn) { sessionInvalidHandler = fn; }

async function request(method, path, body, options = {}) {
  const headers = { 'x-siteforge-token': token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
    });
  } catch (e) {
    throw new ApiError('无法连接本地服务，请确认 SiteForge 窗口仍在运行', 0, 'NETWORK');
  }
  const contentType = String(response.headers.get('content-type') || '');
  if (options.binary) {
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new ApiError(text || `下载失败（HTTP ${response.status}）`, response.status);
    }
    return response;
  }
  let data = null;
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    const text = await response.text().catch(() => '');
    data = text ? { error: text } : null;
  }
  if (!response.ok) {
    if (response.status === 401 && data?.code === 'SESSION_INVALID') {
      sessionInvalidHandler?.();
    }
    throw new ApiError(data?.error || `请求失败（HTTP ${response.status}）`, response.status, data?.code || '');
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),
  del: (path, body = {}) => request('DELETE', path, body),
};

export async function uploadMedia(siteId, file) {
  if (!file) throw new Error('没有选中文件');
  if (file.size > 15 * 1024 * 1024) throw new Error('图片不能超过 15MB');
  const dataUrl = await fileToDataUrl(file);
  return request('POST', '/api/media/upload', { siteId, name: file.name || 'image.png', dataUrl });
}

export async function downloadBuildZip(siteId) {
  const response = await request('POST', '/api/export/zip', { siteId }, { binary: true });
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const filename = match ? decodeURIComponent(match[1]) : 'site-build.zip';
  return { blob, filename };
}

export function previewUrl(siteId, path = '/') {
  return `/preview/${encodeURIComponent(siteId)}${path.startsWith('/') ? path : `/${path}`}`;
}

export function siteAssetUrl(siteId, path) {
  if (!siteId) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `/site-assets/${encodeURIComponent(siteId)}${path.startsWith('/') ? path : `/${path}`}`;
}
