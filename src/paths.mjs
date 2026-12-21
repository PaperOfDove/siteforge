/**
 * 运行时路径：所有用户数据集中在 SITEFORGE_HOME（默认 ~/.siteforge）。
 * 与具体工作目录解耦，工具拷到任何位置都能读到同一份配置。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const DOCS_DIR = path.join(ROOT_DIR, 'docs');

export const HOME_DIR = process.env.SITEFORGE_HOME
  ? path.resolve(process.env.SITEFORGE_HOME)
  : path.join(os.homedir(), '.siteforge');

export const CONFIG_FILE = path.join(HOME_DIR, 'config.json');
export const SECRETS_FILE = path.join(HOME_DIR, 'secrets.json');
export const LOGS_DIR = path.join(HOME_DIR, 'logs');
export const KEYS_DIR = path.join(HOME_DIR, 'keys');
export const CACHE_DIR = path.join(HOME_DIR, 'cache');

export const PORT = Number(process.env.SITEFORGE_PORT) || 4517;
export const HOST = '127.0.0.1';

export function ensureRuntimeDirs() {
  for (const dir of [HOME_DIR, LOGS_DIR, KEYS_DIR, CACHE_DIR]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  // Windows 会忽略 mode，这里只对类 Unix 系统收紧权限
  if (process.platform !== 'win32') {
    for (const dir of [HOME_DIR, LOGS_DIR, KEYS_DIR, CACHE_DIR]) {
      try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
    }
  }
}
