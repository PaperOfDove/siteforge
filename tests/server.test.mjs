import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function request(port, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('服务端安全回归：沙箱 / 路径拦截 / https 强制 / 令牌与 Host', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-home-'));
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-site-'));

  // 先把站点产物与 config.json 准备好：服务启动时只读一次配置（initStore）
  fs.mkdirSync(path.join(siteDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(siteDir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(siteDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'dist', 'index.html'), '<!doctype html><title>ok</title>');
  fs.writeFileSync(path.join(siteDir, 'dist', 'evil.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(siteDir, 'dist', 'feed.xml'), '<?xml version="1.0"?><rss/>');
  fs.writeFileSync(path.join(siteDir, 'public', 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(siteDir, '.git', 'config'),
    '[remote "origin"]\n\turl = https://user:token@github.com/a/b.git\n');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    version: 1,
    activeSiteId: 'site_test',
    sites: [{
      id: 'site_test', name: 'T', path: siteDir,
      contentDir: 'src/content/posts', mediaDir: 'public/img', outDir: 'dist', repo: {},
    }],
    servers: [], github: {}, settings: {}, history: [],
  }));

  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      SITEFORGE_HOME: home,
      SITEFORGE_PORT: String(46000 + Math.floor(Math.random() * 2000)),
      SITEFORGE_NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  try {
    // 等服务打印实际监听地址（端口被占用时会自动顺延）
    let port = 0;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !port) {
      const m = output.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) port = Number(m[1]);
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(port, `服务未在 20 秒内启动：${output.slice(-400)}`);

    // —— F1：预览产物里的 SVG / XML 必须带 CSP sandbox ——
    for (const name of ['evil.svg', 'feed.xml']) {
      const res = await request(port, 'GET', `/preview/site_test/${name}`);
      assert.equal(res.status, 200, `${name} 应可访问`);
      assert.match(String(res.headers['content-security-policy'] || ''), /sandbox/, `${name} 必须带 CSP sandbox`);
      assert.doesNotMatch(String(res.headers['content-security-policy'] || ''), /allow-top-navigation/);
    }

    // —— F16：预览 sandbox 不放行顶层导航，但仍允许弹窗（预览内点击链接）——
    const previewHtml = await request(port, 'GET', '/preview/site_test/');
    assert.equal(previewHtml.status, 200);
    assert.match(String(previewHtml.headers['content-security-policy'] || ''), /allow-popups/);

    // —— 素材路由用更严格的 sandbox（连脚本都不放行）——
    const asset = await request(port, 'GET', '/site-assets/site_test/pic.svg');
    assert.equal(asset.status, 200);
    assert.equal(String(asset.headers['content-security-policy'] || ''), 'sandbox');

    // —— F14：预览与素材路由都不得暴露 .git ——
    for (const url of ['/preview/site_test/.git/config', '/site-assets/site_test/.git/config']) {
      const res = await request(port, 'GET', url);
      assert.equal(res.status, 404, `${url} 应返回 404`);
      assert.doesNotMatch(res.body, /user:token@github\.com/, '拒绝访问时不能泄露 .git/config 内容');
    }

    // —— 令牌与 Host 校验 ——
    const noToken = await request(port, 'GET', '/api/bootstrap');
    assert.equal(noToken.status, 401);

    const badHost = await request(port, 'GET', '/api/bootstrap', { headers: { Host: 'evil.example' } });
    assert.equal(badHost.status, 403);

    // —— 工作台自身静态资源带 CORP；预览资源不带（否则沙箱文档加载不了自己的 CSS/图片）——
    const app = await request(port, 'GET', '/');
    assert.equal(app.status, 200);
    assert.equal(String(app.headers['cross-origin-resource-policy'] || ''), 'same-origin');
    assert.equal(String(asset.headers['cross-origin-resource-policy'] || ''), '');

    // —— F4：API 地址必须是 https ——
    const token = (app.body.match(/name="siteforge-token" content="([^"]+)"/) || [])[1];
    assert.ok(token, '应能从页面读出会话令牌');
    const auth = { 'x-siteforge-token': token };

    const badBase = await request(port, 'PATCH', '/api/settings', {
      headers: auth, body: { githubApiBase: 'http://evil.example' },
    });
    assert.equal(badBase.status, 400);

    const okBase = await request(port, 'PATCH', '/api/settings', {
      headers: auth, body: { githubApiBase: 'https://ghe.example.com/api/v3' },
    });
    assert.equal(okBase.status, 200);

    // —— F10：open-url 只接受 http(s)，javascript:/file: 一律 400（不会启动外部进程）——
    for (const url of ['javascript:alert(1)', 'file:///C:/Windows/System32/calc.exe', 'data:text/html,x']) {
      const res = await request(port, 'POST', '/api/open-url', { headers: auth, body: { url } });
      assert.equal(res.status, 400, `${url} 应被拒绝`);
    }

    // —— 根目录守卫：规范化后的系统目录被拒绝 ——
    for (const remotePath of ['/', '/www/..', '/etc', '/tmp']) {
      const res = await request(port, 'POST', '/api/servers', {
        headers: auth,
        body: { name: 'T', host: '127.0.0.1', user: 'deploy', remotePath },
      });
      assert.equal(res.status, 400, `站点根目录 ${remotePath} 应被拒绝`);
    }
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const dir of [home, siteDir]) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { /* Windows 句柄未释放时重试 */ }
      }
    }
  }
});
