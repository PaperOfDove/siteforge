/** 任务日志控制台（部署页与任务弹窗共用） */
import { esc } from './utils.js';

function timeLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

export function consoleHtml(job, logs = [], { height = 300, empty = '暂无日志。开始构建或部署后，这里会实时显示输出。' } = {}) {
  const status = job?.status || '';
  const statusText = { running: '运行中', success: '已完成', error: '失败', canceled: '已取消' }[status] || '待命';
  const lines = (logs || []).map((line) => `
    <div class="console-line ${esc(line.level || 'info')}">
      <span class="console-time">${esc(timeLabel(line.t))}</span>
      <span class="console-text">${esc(line.text)}</span>
    </div>`).join('');
  return `
    <div class="console">
      <div class="console-head">
        <span class="console-dots"><i></i><i></i><i></i></span>
        <span>${esc(job?.title || 'SiteForge Console')}</span>
        <span class="row" style="gap:6px">
          ${status === 'running' ? '<span class="spinner"></span>' : ''}
          <span>${esc(statusText)}</span>
        </span>
      </div>
      <div class="console-body" data-console-body style="max-height:${Number(height) || 300}px">
        ${lines || `<div class="console-empty">${esc(empty)}</div>`}
      </div>
      <div class="console-foot">
        <span>${job?.startedAt ? '开始于 ' + esc(new Date(job.startedAt).toLocaleTimeString('zh-CN', { hour12: false })) : '尚未运行'}</span>
        <span>${logs?.length || 0} 行${job?.truncated ? ' · 日志已截断（仅保留最近 5000 行）' : ''}</span>
      </div>
    </div>`;
}

export function updateConsole(root, job, logs) {
  const body = root?.querySelector('[data-console-body]');
  if (!body) return;
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  body.innerHTML = (logs || []).map((line) => `
    <div class="console-line ${esc(line.level || 'info')}">
      <span class="console-time">${esc(timeLabel(line.t))}</span>
      <span class="console-text">${esc(line.text)}</span>
    </div>`).join('') || '<div class="console-empty">等待输出…</div>';
  if (atBottom) body.scrollTop = body.scrollHeight;
}
