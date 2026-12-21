/**
 * 预览/素材安全策略与预览 HTML/CSS 根路径改写（从 server.mjs 等价抽取）。
 * 纯函数模块：不访问文件系统、不创建定时器/watcher；现有 /preview 与 /site-assets
 * 路由、以及后续 /page-editor-preview 路由共用同一策略，避免安全边界漂移。
 */
import { isSensitiveFile } from '../projects.mjs';

// 预览文档一律放进 sandbox：允许脚本与表单，但禁止把工作台标签页导航到别处（防钓鱼劫持）
export const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-modals';
// 素材/图片路由更严格：连脚本都不放行
export const ASSET_SANDBOX_CSP = 'sandbox';
// 编辑态画布壳页 CSP（与 canvas.html 内 meta CSP 一致；由静态路由同时以 HTTP 头下发）
export const CANVAS_SHELL_CSP = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

/** 预览/素材路由一律拒绝的目录（密钥、版本库、工具数据） */
export const BLOCKED_PATH_PARTS = new Set([
  'node_modules', '.git', '.siteforge', '.ssh', '.aws', '.gnupg', '.kube', '.docker',
]);

/** 预览/素材路由不得暴露的站点根元文件（无 public/static 目录回落到站点根时尤为重要） */
export const BLOCKED_META_FILE_NAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json',
  'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
]);

/**
 * 作为文档加载时可能执行脚本的类型（HTML / SVG / XML）必须带 CSP sandbox，
 * 否则预览产物里的恶意 SVG 会以工作台同源身份执行脚本。
 */
export function needsSandbox(type) {
  const base = String(type || '').split(';')[0].trim().toLowerCase();
  return base === 'text/html'
    || base === 'application/xhtml+xml'
    || base === 'image/svg+xml'
    || base === 'application/xml'
    || base === 'text/xml';
}

/**
 * 预览与素材路由的统一路径拦截：敏感文件 + 危险目录。
 * 目录段使用大小写不敏感比较（Windows 文件系统大小写不敏感，`.GIT/config`、`Node_Modules/pkg/x`
 * 等变体在 /preview、/site-assets、预览发布器与 /page-editor-preview 路由都必须被拒绝）；
 * 同时做 Windows 规范化：拒绝任何含冒号的段（ADS 流/盘符，与 normalizeRel 口径一致），
 * 去掉段尾的点/空格并小写后得到 canonical rel，原始 rel 与 canonical rel 都必须通过
 * isSensitiveFile 与危险目录黑名单检查（覆盖 `secrets.json::$DATA`、`.npmrc.`、`secrets./x` 等变体）。
 */
export function isBlockedRelPath(rel) {
  const normalized = String(rel || '').replaceAll('\\', '/');
  if (isSensitiveFile(normalized)) return true;
  const segments = normalized.split('/');
  // NTFS ADS（`file:stream` / `file::$DATA`）或盘符段一律拒绝
  if (segments.some((part) => part.includes(':'))) return true;
  const canonicalSegments = segments.map((part) => part.replace(/[. ]+$/g, '').toLowerCase());
  const canonicalRel = canonicalSegments.join('/');
  if (isSensitiveFile(canonicalRel)) return true;
  // package.json / lockfile 等元文件：大小写不敏感 + 尾随点/空格 canonical 后与 ADS 检查协同拦截
  if (canonicalSegments.some((part) => BLOCKED_META_FILE_NAMES.has(part))) return true;
  // isSensitiveFile 对 .DS_Store / Thumbs.db 是精确大小写比较；canonical 已小写，这里补一次大小写不敏感覆盖
  const lastCanonical = canonicalSegments[canonicalSegments.length - 1] || '';
  if (lastCanonical === '.ds_store' || lastCanonical === 'thumbs.db') return true;
  return canonicalSegments.some((part) => BLOCKED_PATH_PARTS.has(part));
}

/**
 * 解析预览根路径前缀：传入 siteId（兼容旧调用）→ `/preview/<siteId>/`；
 * 传入以 `/` 开头的完整前缀 → 原样使用（如 `/page-editor-preview/<siteId>/<previewId>/`）。
 */
function previewPrefixOf(idOrPrefix) {
  const value = String(idOrPrefix ?? '');
  if (value.startsWith('/')) return value.endsWith('/') ? value : `${value}/`;
  return `/preview/${value}/`;
}

/** 把预览 HTML 中的根路径资源改写为 `<prefix>…`（`//` 协议相对地址保持不变） */
export function rewritePreviewHtml(html, siteIdOrPrefix) {
  const text = String(html ?? '');
  const prefix = previewPrefixOf(siteIdOrPrefix);
  let out = text.replace(/(\s(?:href|src|poster|action)=["'])\/(?!\/)/g, `$1${prefix}`);
  out = out.replace(/(srcset=["'])([^"']+)(["'])/g, (_m, start, value, end) =>
    start + value.split(',').map((part) => part.trim().replace(/^\/(?!\/)/, prefix)).join(', ') + end);
  return out;
}

/** 把预览 CSS 中的根路径 `url(/…)` 改写为 `<prefix>…`（`//` 与远程地址保持不变） */
export function rewritePreviewCss(css, siteIdOrPrefix) {
  const text = String(css ?? '');
  const prefix = previewPrefixOf(siteIdOrPrefix);
  return text.replace(/url\(\s*(['"]?)\/(?!\/)/g, (_m, quote) => `url(${quote}${prefix}`);
}
