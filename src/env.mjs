/**
 * 环境自检：工具链是否可用、数据目录是否可写。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { whichSync } from './util.mjs';
import { HOME_DIR, LOGS_DIR, ROOT_DIR } from './paths.mjs';

export function toolAvailability() {
  const find = (name) => {
    const bin = whichSync(name);
    return { available: Boolean(bin), path: bin || '' };
  };
  return {
    node: { available: true, path: process.execPath, version: process.version },
    npm: find('npm'),
    pnpm: find('pnpm'),
    yarn: find('yarn'),
    git: find('git'),
    ssh: find('ssh'),
    scp: find('scp'),
  };
}

export function diagnostics() {
  let writable = false;
  try {
    fs.accessSync(HOME_DIR, fs.constants.W_OK);
    writable = true;
  } catch { /* ignore */ }
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    homeDir: HOME_DIR,
    logsDir: LOGS_DIR,
    appRoot: ROOT_DIR,
    dataWritable: writable,
    tools: toolAvailability(),
  };
}

export function defaultSiteBaseDir() {
  const home = os.homedir();
  const documents = path.join(home, 'Documents');
  if (fs.existsSync(documents)) return path.join(documents, 'SiteForge');
  return path.join(home, 'SiteForge');
}
