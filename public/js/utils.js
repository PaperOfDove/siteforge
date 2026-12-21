/** 前端通用工具 */
export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function qs(sel, root = document) { return root.querySelector(sel); }
export function qsa(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function iconEl(name, size, cls) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = window.__icon?.(name, size, cls) || '';
  return span;
}

export function on(el, event, handler, opts) {
  if (!el) return () => {};
  el.addEventListener(event, handler, opts);
  return () => el.removeEventListener(event, handler, opts);
}

export function debounce(fn, wait = 300) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function throttle(fn, wait = 120) {
  let last = 0;
  let timer = null;
  return (...args) => {
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      clearTimeout(timer);
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn(...args);
      }, remaining);
    }
  };
}

export function formatDate(value, { withYear = true } = {}) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(String(value).length <= 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return String(value);
  const opts = withYear
    ? { year: 'numeric', month: 'long', day: 'numeric' }
    : { month: 'long', day: 'numeric' };
  return new Intl.DateTimeFormat('zh-CN', opts).format(date);
}

export function timeAgo(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

export function truncate(text, max = 120) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function initials(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  return [...s][0].toUpperCase();
}

export function slugify(text) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/['’"]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .slice(0, 60);
  return s;
}

export function makeId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
}

export async function copyText(text) {
  const value = String(text ?? '');
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function escapeAttr(value) {
  return esc(value).replaceAll('`', '&#96;');
}

/* ------------------------------------------------------------------ */
/* 消毒与脱敏                                                          */
/* ------------------------------------------------------------------ */

/** 写入 innerHTML 前的最后一道消毒：白名单标签/属性 + 协议校验（无第三方依赖） */
const SAFE_TAGS = new Set(['P', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'STRONG', 'EM', 'DEL', 'CODE',
  'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'A', 'IMG', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
  'HR', 'SPAN', 'DIV', 'BUTTON']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE',
  'FORM', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT']);
const SAFE_ATTRS = new Set(['href', 'src', 'alt', 'title', 'id', 'class', 'loading', 'type',
  'target', 'rel', 'data-copy-code']);
const UNSAFE_URL_SCHEME = /^(?:javascript|vbscript|data|file|blob):/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
// 解析前先剔掉的危险片段：脚本/样式整块 + 危险标签 + 内联事件（解析阶段可能触发 onerror）
const PRE_BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const PRE_DROP_TAG = /<\s*\/?\s*(?:script|style|iframe|object|embed|link|meta|base|form|svg|math|template|noscript)\b[^>]*>/gi;
const PRE_HANDLER = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

function preCleanHtml(input) {
  return String(input ?? '')
    .replace(PRE_BLOCK, '')
    .replace(PRE_DROP_TAG, '')
    .replace(/<[^>]*>/g, (tag) => tag.replace(PRE_HANDLER, ''));
}

/** 允许 http(s)/mailto 与相对路径，拦截 javascript:/vbscript:/data:/file:/blob: */
function isSafeUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return false;
  if (SAFE_DATA_IMAGE.test(raw)) return true;
  // 浏览器解析 URL 时会忽略控制字符与空白（java\nscript: 仍是 javascript:）
  const compact = raw.replace(/[\u0000-\u0020\u007f]+/g, '');
  return !UNSAFE_URL_SCHEME.test(compact);
}

export function sanitizeHtml(html) {
  // 用 <template> 解析：内容处于惰性文档，解析期间不会加载图片、也不会触发内联事件
  const tpl = document.createElement('template');
  tpl.innerHTML = preCleanHtml(html);
  for (const el of [...tpl.content.querySelectorAll('*')]) {
    // SVG / MathML 等外来命名空间的 tagName 是小写，统一转大写再判断
    const tag = String(el.tagName || '').toUpperCase();
    if (DROP_TAGS.has(tag)) { el.remove(); continue; }
    if (!SAFE_TAGS.has(tag)) { el.replaceWith(...el.childNodes); continue; }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const isUrl = name === 'href' || name === 'src';
      if (!SAFE_ATTRS.has(name) || name.startsWith('on')
        || (isUrl && !isSafeUrl(attr.value))) {
        el.removeAttribute(attr.name);
      }
    }
    if (tag === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return tpl.innerHTML;
}

const REDACT_RULES = [
  // 私钥整块（PEM / OpenSSH）
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[私钥已隐藏]'],
  // GitHub Token
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[GitHub Token 已隐藏]'],
  // Authorization 头整行（含 Bearer / Basic / token）
  [/(^|\s)(authorization\s*[:=]\s*)\S.*$/gim, '$1$2[已隐藏]'],
  // Bearer / Basic 凭据
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [已隐藏]'],
  // URL 内嵌凭据（https://user:pass@host）
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[已隐藏]@'],
  // AWS Access Key ID
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[AWS Key 已隐藏]'],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, '[JWT 已隐藏]'],
  // JSON 形式的凭据（{"apiKey":"…"}）
  [/(["']?[A-Za-z0-9_.-]*(?:password|passwd|pwd|tokens?|secrets?|api[_-]?key|auth[_-]?token)[A-Za-z0-9_.-]*["']?\s*:\s*["'])[^"']+/gi, '$1[已隐藏]'],
  // 命令行凭据：curl -u user:pass / mysql -pSECRET（-p 只对 mysql 系命令生效，避免误伤 tar/cp -p）
  [/(\s-u\s+)[^\s:]+:[^\s]+/g, '$1[已隐藏]'],
  [/(\b(?:mysql|mysqldump|mariadb|mysqladmin|mysqlimport|mysqlshow)\b[^\n]*?\s-p)\S+/gi, '$1[已隐藏]'],
  // key=value 形式的凭据：变量名里只要出现关键词就整段脱敏
  // （access_token / refresh_token / my_secret / AWS_SECRET_ACCESS_KEY / _authToken 都要覆盖）
  [/(^|[^A-Za-z0-9])([A-Za-z0-9_.-]*(?:password|passwd|pwd|tokens?|secrets?|api[_-]?key|auth[_-]?token)[A-Za-z0-9_.-]*)(\s*[=:]\s*)(["']?)[^\s"',;]+/gi,
    (_m, pre, key, sep, quote) => `${pre}${key}${sep}${quote}[已隐藏]`],
  // 本机用户目录（复制日志给他人时避免暴露真实用户名）
  [/([A-Za-z]:\\Users\\)[^\\/\s"']+/g, '$1***'],
  [/(\/(?:home|Users)\/)[^/\s"']+/g, '$1***'],
];

/** 复制/上报日志前脱敏：私钥、Token、密码与本机用户目录 */
export function redactText(text) {
  let out = String(text ?? '');
  for (const [pattern, replacement] of REDACT_RULES) out = out.replace(pattern, replacement);
  return out;
}

export function greeting() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export function relativePath(full, base = '') {
  const path = String(full || '').replaceAll('\\', '/');
  const b = String(base || '').replaceAll('\\', '/').replace(/\/+$/, '');
  return b && path.startsWith(b) ? path.slice(b.length + 1) : path;
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export function statusLabel(status) {
  return {
    success: '成功', failed: '失败', running: '进行中', error: '异常', queued: '排队中',
    canceled: '已取消', pending: '等待中',
  }[status] || '—';
}

export function modeLabel(mode) {
  return {
    'local-ssh': '直连服务器', pages: 'GitHub Pages', actions: 'Actions', rollback: '回滚', build: '构建',
  }[mode] || '—';
}

/**
 * GitHub Pages 部署处于待确认（pending）时的专属提示：
 * 区分「构建未完成」与「构建完成但访问校验未通过」，不复用 Actions 的工作流文案。
 */
export function pagesPendingNotice(result) {
  const message = result?.message ? String(result.message) : '';
  if (message) return message;
  if (result?.reason === 'verify-failed') {
    return 'GitHub Pages 构建已完成，但站点访问校验未通过；请稍后手动访问确认。';
  }
  return 'GitHub Pages 尚未确认发布完成（构建仍在进行或访问校验未通过）；请稍后刷新或手动访问站点确认。';
}

/* ------------------------------------------------------------------ */
/* 交互纯逻辑（视图与单测共用）                                          */
/* ------------------------------------------------------------------ */

/** 部署页三条路线（与 deploy.js 面板 data-mode 对应） */
export const DEPLOY_PANEL_MODES = Object.freeze(['local', 'pages', 'actions']);

/** 某条路线对应的面板展开状态：进入部署页时只展开该路线 */
export function deployPanelOpenState(mode) {
  return {
    local: mode === 'local',
    pages: mode === 'pages',
    actions: mode === 'actions',
  };
}

/**
 * 根据路由上的 ?mode= 计算是否需要重置面板。
 * - 只有出现「新的合法 mode」才返回 { appliedMode, open }；
 * - 同一个 mode 只应用一次（返回 null），所以用户点击标题切换面板后，
 *   requestRerender / sf:job 触发的 bind 重跑不会把 open 重置回 ?mode= 指定的路线；
 * - 路由上的 mode 变化（local → pages）会重新应用；离开部署页后由 destroy() 清空 appliedMode，
 *   下次从工作台带 ?mode= 进入同一路线仍会重新聚焦。
 */
export function nextDeployPanelState({ routeMode, appliedMode } = {}) {
  if (!DEPLOY_PANEL_MODES.includes(routeMode)) return null;
  if (appliedMode === routeMode) return null;
  return { appliedMode: routeMode, open: deployPanelOpenState(routeMode) };
}

/** 点击面板标题：只翻转该路线面板，不修改 appliedMode，也不改动原对象 */
export function toggleDeployPanel(open, mode) {
  if (!DEPLOY_PANEL_MODES.includes(mode)) return open;
  return { ...open, [mode]: !open?.[mode] };
}

/**
 * 计算按钮进入/退出加载态后的状态（ui.js 的 setButtonLoading 使用）。
 * 返回 { html, disabled, originalHtml }：
 * - originalHtml 为 undefined 表示没有需要保存/恢复的原始 HTML；
 * - 连续 loading=true（并发保存等场景）保留第一次记录的 originalHtml，不会把 spinner HTML 当成原文；
 * - 退出加载态时若没有 originalHtml（例如按钮原本无内容），html 为 null，调用方不覆盖按钮内容。
 */
export function buttonLoadingState({ loading, currentHtml = '', originalHtml, label = '处理中…' } = {}) {
  if (loading) {
    const saved = originalHtml === undefined ? currentHtml : originalHtml;
    return {
      html: `<span class="spinner"></span><span>${esc(label)}</span>`,
      disabled: true,
      originalHtml: saved,
    };
  }
  return {
    html: originalHtml === undefined ? null : originalHtml,
    disabled: false,
    originalHtml: undefined,
  };
}

/** 单飞保存守卫：保存请求进行中时忽略重复触发（连按/长按 Ctrl+S、连点按钮） */
export function createSaveGate() {
  let busy = false;
  return {
    get busy() { return busy; },
    tryStart() {
      if (busy) return false;
      busy = true;
      return true;
    },
    finish() { busy = false; },
  };
}

/** 是否为保存快捷键（Ctrl/Cmd+S，不区分大小写） */
export function isSaveShortcut(event) {
  if (!event) return false;
  const key = String(event.key || '').toLowerCase();
  return (Boolean(event.ctrlKey) || Boolean(event.metaKey)) && key === 's';
}

/**
 * 保存快捷键是否应真正触发保存：
 * - 长按自动重复（event.repeat）不再触发；
 * - 保存请求进行中（saving）不再触发。
 * 调用方仍应对 isSaveShortcut 命中的事件 preventDefault，避免长按时浏览器弹出「保存网页」。
 */
export function shouldStartSave(event, { saving = false } = {}) {
  return isSaveShortcut(event) && !event.repeat && !saving;
}

/* ------------------------------------------------------------------ */
/* 文章脏检查、任务恢复与登录轮询（视图与单测共用）                      */
/* ------------------------------------------------------------------ */

/**
 * 文章可编辑字段的规范化快照（字段顺序固定）。
 * 用于判断文章相对「上次加载 / 上次保存」的基线是否有未保存修改：
 * 新建后未做任何输入、或编辑后又改回初始值，都不算 dirty。
 */
export function postSnapshot(post = {}) {
  return JSON.stringify({
    title: String(post?.title ?? ''),
    description: String(post?.description ?? ''),
    date: String(post?.date ?? ''),
    updated: String(post?.updated ?? ''),
    tags: Array.isArray(post?.tags) ? post.tags.map((item) => String(item)) : [],
    categories: Array.isArray(post?.categories) ? post.categories.map((item) => String(item)) : [],
    pinned: Boolean(post?.pinned),
    draft: Boolean(post?.draft),
    cover: String(post?.cover ?? ''),
    slug: String(post?.slug ?? ''),
    body: String(post?.body ?? ''),
  });
}

/** 当前文章相对基线快照是否有未保存修改（没有基线时退回 dirty 标记） */
export function isPostDirty(post, baseline = post?.baseline) {
  if (!post) return false;
  if (typeof baseline !== 'string') return Boolean(post.dirty);
  return postSnapshot(post) !== baseline;
}

/** 从基线快照还原可编辑字段（用户确认放弃修改时使用） */
export function restorePostSnapshot(snapshot) {
  if (typeof snapshot !== 'string') return null;
  try {
    const data = JSON.parse(snapshot);
    if (!data || typeof data !== 'object') return null;
    return {
      title: String(data.title ?? ''),
      description: String(data.description ?? ''),
      date: String(data.date ?? ''),
      updated: String(data.updated ?? ''),
      tags: Array.isArray(data.tags) ? data.tags.map((item) => String(item)) : [],
      categories: Array.isArray(data.categories) ? data.categories.map((item) => String(item)) : [],
      pinned: Boolean(data.pinned),
      draft: Boolean(data.draft),
      cover: String(data.cover ?? ''),
      slug: String(data.slug ?? ''),
      body: String(data.body ?? ''),
    };
  } catch {
    return null;
  }
}

/**
 * 从 /api/bootstrap 的 jobs 摘要中选择需要恢复跟踪的运行中任务：
 * - 只恢复 status === 'running' 的任务，已完成/失败/取消的不恢复；
 * - 优先当前站点的运行中任务（保持当前站点忙碌状态与按钮禁用一致），否则取最新一条。
 */
export function pickRunningJob(jobs, siteId = '') {
  const running = (Array.isArray(jobs) ? jobs : []).filter((job) => job && job.id && job.status === 'running');
  if (!running.length) return null;
  if (siteId) {
    const own = running.find((job) => job.siteId === siteId);
    if (own) return own;
  }
  return running[0];
}

/** 最新请求序号门：并发/乱序响应只有最新一次请求的结果会被采用 */
export function createSequenceGate() {
  let current = 0;
  return {
    next() { current += 1; return current; },
    invalidate() { current += 1; },
    isCurrent(token) { return token === current; },
    get current() { return current; },
  };
}

/**
 * 设备码登录轮询控制器。
 * 约束：
 * - 任意时刻最多一个待触发定时器、一个在途轮询请求（下一次轮询只在本次响应结束后调度）；
 * - 重复 start() 会先完整停止上一轮（取消定时器并递增代次，旧请求的迟到响应被丢弃）；
 * - authorized / expired / denied 会清理定时器并停止后续轮询；slow_down 按 RFC 8628 增大间隔后重建定时器；
 * - stop() 之后不再发起请求，也不派发任何回调。
 * 定时器可注入，便于在 Node 单测中验证。
 */
export function createDeviceFlowPoller({
  request,
  onStatus = () => {},
  onAuthorized = null,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (id) => clearTimeout(id),
  initialDelayMs = 1200,
  minIntervalSec = 5,
  slowDownStepSec = 3,
} = {}) {
  let timer = null;
  let generation = 0;
  let active = false;
  let intervalSec = minIntervalSec;

  const clearTimer = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  };

  const stop = () => {
    active = false;
    generation += 1;
    clearTimer();
  };

  const schedulePoll = (delayMs) => {
    clearTimer();
    const gen = generation;
    timer = schedule(() => {
      timer = null;
      pollOnce(gen);
    }, delayMs);
  };

  const pollOnce = async (gen) => {
    if (!active || gen !== generation) return;
    let response;
    try {
      response = await request();
    } catch (error) {
      if (!active || gen !== generation) return;
      onStatus('error', { message: error?.message || '轮询失败', intervalSec });
      schedulePoll(intervalSec * 1000);
      return;
    }
    if (!active || gen !== generation) return;
    const status = response?.status;
    if (status === 'authorized') {
      active = false;
      generation += 1;
      clearTimer();
      onStatus('authorized', { intervalSec });
      try { await onAuthorized?.(response); } catch { /* 由调用方处理后续 */ }
      return;
    }
    if (status === 'expired' || status === 'denied') {
      active = false;
      generation += 1;
      clearTimer();
      onStatus(status, { intervalSec });
      return;
    }
    if (status === 'slow_down') {
      intervalSec += slowDownStepSec;
      onStatus('slow_down', { intervalSec });
      schedulePoll(intervalSec * 1000);
      return;
    }
    onStatus('pending', { intervalSec });
    schedulePoll(intervalSec * 1000);
  };

  const start = (interval) => {
    stop();
    active = true;
    intervalSec = Math.max(minIntervalSec, Number(interval) || minIntervalSec);
    const gen = generation;
    schedulePoll(initialDelayMs);
    return gen;
  };

  return {
    start,
    stop,
    get active() { return active; },
    get intervalSec() { return intervalSec; },
    get scheduled() { return timer !== null; },
  };
}
