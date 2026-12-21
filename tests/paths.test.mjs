import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRemotePath, checkRemotePath, remotePathGuardLines } from '../src/ssh.mjs';
import { isSensitiveFile } from '../src/projects.mjs';

test('根目录守卫：规范化后拒绝根目录与系统目录', () => {
  for (const bad of ['/', '//', '/./', '/..', '/www/..', '/etc', '/usr/', '/var', '/tmp']) {
    assert.notEqual(checkRemotePath(bad), '', `应拒绝 ${bad}`);
  }
  for (const ok of ['/www/wwwroot/blog', '/srv/site', '/var/www/html']) {
    assert.equal(checkRemotePath(ok), '', `应放行 ${ok}`);
  }
  assert.equal(normalizeRemotePath('/www/..'), '/');
  assert.equal(normalizeRemotePath('/www/wwwroot/blog/'), '/www/wwwroot/blog');
});

test('远端脚本守卫使用 realpath 规范化并列出系统目录', () => {
  const guard = remotePathGuardLines().join('\n');
  assert.match(guard, /realpath -m/);
  assert.match(guard, /\/etc\|\/usr\|\/var/);
  assert.match(guard, /exit 13/);
});

test('敏感文件规则：轮转后缀与源码凭据文件', () => {
  for (const name of ['secrets.json.1', 'secrets.json.20240101', '.npmrc.1', 'credentials.json.0',
    'secrets.js', 'secrets.ts', 'credentials.mjs', 'auth.json', '.pypirc', 'secrets/db.json']) {
    assert.equal(isSensitiveFile(name), true, `应拦截 ${name}`);
  }
  for (const name of ['token.md', 'my-secret.md', 'src/utils/tokenizer.ts', 'credentials-helper.js', 'package.json',
    'env.d.ts', 'env.js', 'src/env.d.ts']) {
    assert.equal(isSensitiveFile(name), false, `不应拦截 ${name}`);
  }
});
