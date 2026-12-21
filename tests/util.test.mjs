import test from 'node:test';
import assert from 'node:assert/strict';
import { openExternal, externalOpenCommand } from '../src/util.mjs';
import { redactText } from '../public/js/utils.js';

test('openExternal 只接受合法的 http(s) 链接', () => {
  for (const url of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    'data:text/html,<script>alert(1)</script>',
    'mailto:a@b.c',
    'not a url',
    '',
  ]) {
    assert.throws(() => openExternal(url), /http\(s\)/, `应拒绝 ${JSON.stringify(url)}`);
  }
});

test('Windows 外部链接不经 cmd.exe（元字符不会被当成命令分隔符）', () => {
  const url = 'https://example.com/?a=1&calc=2|3';
  const win = externalOpenCommand(url, 'win32');
  assert.equal(win.cmd, 'rundll32');
  assert.deepEqual(win.args, ['url.dll,FileProtocolHandler', url]);   // URL 是单个参数，没有 shell 参与
  assert.notEqual(win.cmd, 'cmd');
  assert.equal(win.args.filter((arg) => arg === url).length, 1);

  assert.equal(externalOpenCommand('https://x.test', 'darwin').cmd, 'open');
  assert.equal(externalOpenCommand('https://x.test', 'linux').cmd, 'xdg-open');
  // 任何平台都必须是「命令 + 参数数组」，不允许把 URL 拼进命令行
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { cmd, args } = externalOpenCommand(url, platform);
    assert.ok(Array.isArray(args));
    assert.ok(!String(cmd).includes(url));
    assert.ok(args.every((arg) => !arg.includes('cmd /c')));
  }
});

test('日志脱敏隐藏私钥、Token、密码与本机用户目录', () => {
  const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nza\n-----END OPENSSH PRIVATE KEY-----';
  assert.equal(redactText(`写入 ${key} 完成`), '写入 [私钥已隐藏] 完成');
  assert.equal(redactText('使用 ghp_abcdefghijklmnopqrstuvwxyz0123 拉取'), '使用 [GitHub Token 已隐藏] 拉取');
  assert.equal(redactText('Authorization: Bearer abcdefghijklmnopqrst'), 'Authorization: [已隐藏]');
  assert.equal(redactText('password=Hunter2'), 'password=[已隐藏]');
  assert.equal(redactText('站点 C:\\Users\\alice\\blog 构建失败'), '站点 C:\\Users\\***\\blog 构建失败');
  assert.equal(redactText('远端 /home/deploy/site 权限不足'), '远端 /home/***/site 权限不足');
  // 普通日志不应被改动
  assert.equal(redactText('构建完成，用时 12 秒'), '构建完成，用时 12 秒');
});

test('日志脱敏覆盖 URL 凭据 / AWS Key / JWT / JSON / curl -u / mysql -p', () => {
  assert.equal(
    redactText('连接 https://user:pass@example.com/a 失败'),
    '连接 https://[已隐藏]@example.com/a 失败',
  );
  assert.equal(redactText('AKIAIOSFODNN7EXAMPLE 泄露'), '[AWS Key 已隐藏] 泄露');
  assert.equal(
    redactText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij'),
    '[JWT 已隐藏]',
  );
  assert.equal(
    redactText('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij'),
    'Bearer [已隐藏]',
  );
  assert.equal(redactText('{"apiKey":"secret123"}'), '{"apiKey":"[已隐藏]"}');
  assert.equal(redactText('curl -u user:pass https://x.test'), 'curl -u [已隐藏] https://x.test');
  assert.equal(redactText('mysql -uroot -pSECRET db'), 'mysql -uroot -p[已隐藏] db');
  // tar/cp 的 -p 不是凭据，不应误伤
  assert.equal(redactText('tar -p archive.tar'), 'tar -p archive.tar');
});
