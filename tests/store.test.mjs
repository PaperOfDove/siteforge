import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-store-'));
process.env.SITEFORGE_HOME = home;
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(home, 'secrets.json'), '{不是合法 JSON');
const store = await import('../src/store.mjs');
await store.initStore();

test('损坏的 secrets.json 会被备份而不是静默丢弃', () => {
  const backups = fs.readdirSync(home).filter((name) => name.startsWith('secrets.json.broken-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(home, backups[0]), 'utf8'), '{不是合法 JSON');
  assert.deepEqual(store.getSecrets(), { githubToken: '', serverKeys: {} });
});

test('updateConfig 失败时不污染内存与磁盘配置', async () => {
  const before = JSON.stringify(store.getConfig());
  await assert.rejects(
    store.updateConfig((cfg) => {
      cfg.sites.push({ id: 'half', name: '半截修改' });
      throw new Error('模拟写前失败');
    }),
    /模拟写前失败/,
  );
  assert.equal(JSON.stringify(store.getConfig()), before);

  await store.updateConfig((cfg) => { cfg.settings.theme = 'dark'; });
  assert.equal(store.getConfig().settings.theme, 'dark');
  const disk = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(disk.settings.theme, 'dark');
});

test('updateSecrets 写盘后更新内存，并保持文件结构', async () => {
  await store.updateSecrets((s) => { s.githubToken = 'test-token'; });
  assert.equal(store.getSecrets().githubToken, 'test-token');
  const disk = JSON.parse(fs.readFileSync(path.join(home, 'secrets.json'), 'utf8'));
  assert.equal(disk.githubToken, 'test-token');
  assert.deepEqual(disk.serverKeys, {});
});

after(() => {
  try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});
