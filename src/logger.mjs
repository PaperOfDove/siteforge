/**
 * 日志：统一出口，写入 ~/.siteforge/logs/siteforge-YYYY-MM-DD.log，保留 14 天。
 * 文件写入失败绝不能影响主流程。
 */
import fs from 'node:fs';
import path from 'node:path';
import { LOGS_DIR } from './paths.mjs';

const KEEP_DAYS = 14;
let lastCleanDate = '';

function dayString(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function cleanOldLogs() {
  const today = dayString();
  if (lastCleanDate === today) return;
  lastCleanDate = today;
  try {
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (const file of fs.readdirSync(LOGS_DIR)) {
      const m = file.match(/^siteforge-(\d{4}-\d{2}-\d{2})\.log$/);
      if (!m) continue;
      if (new Date(`${m[1]}T23:59:59`).getTime() < cutoff) {
        fs.rmSync(path.join(LOGS_DIR, file), { force: true });
      }
    }
  } catch { /* ignore */ }
}

export function logLine(level, message) {
  const flat = String(message ?? '').replace(/\r?\n/g, ' | ');
  const stamp = new Date().toTimeString().slice(0, 8);
  const line = `[${stamp}] [${level}] ${flat}`;
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOGS_DIR, `siteforge-${dayString()}.log`), line + '\n', 'utf8');
    cleanOldLogs();
  } catch { /* ignore */ }
  return line;
}

export function logFilePath() {
  return path.join(LOGS_DIR, `siteforge-${dayString()}.log`);
}

/** 保留原控制台行为：打印并落盘 */
export function info(message) { console.log(message); logLine('INFO', message); }
export function warn(message) { console.warn(message); logLine('WARN', message); }
export function error(message) { console.error(message); logLine('ERROR', message); }
