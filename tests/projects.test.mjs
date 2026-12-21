import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  createSiteFromTemplate, detectProject, inspectSite, listPosts, readPost, savePost,
  deletePost, listMedia, saveMedia, deleteMedia, readBrand, writeBrand,
  patchSiteDeployConfig, findOutDir, outDirFiles, snapshotDeployConfig,
  restoreDeployConfig, sourceFiles, sourceFileScan, isSensitiveFile,
  detectSensitiveContent, scanFilesForSecrets,
} from '../src/projects.mjs';
import { templateById } from '../src/templates.mjs';

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-project-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('模板可创建完整 Astro 站点', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'my-blog');
    const site = await createSiteFromTemplate({
      templateId: 'astro-journal',
      dir,
      name: '测试博客',
      title: '测试博客',
      description: '摘要',
      author: '作者',
    });
    assert.equal(site.name, '测试博客');
    assert.equal(site.contentDir, 'src/content/posts');
    assert.equal(site.outDir, 'dist');
    for (const rel of [
      'package.json', 'astro.config.mjs', 'src/data/site.json', 'src/content.config.ts',
      'src/pages/index.astro', 'src/pages/posts/[...slug].astro', 'src/styles/global.css',
      'src/content/posts/welcome.md', 'public/favicon.svg', '.gitignore',
    ]) {
      assert.ok(fs.existsSync(path.join(dir, rel)), `缺少 ${rel}`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.ok(pkg.dependencies.astro);
    const info = detectProject(dir);
    assert.equal(info.type, 'astro');
    assert.equal(info.outDir, 'dist');
    assert.equal(info.contentDir, 'src/content/posts');
    const view = await inspectSite(site);
    assert.equal(view.stats.posts, 1);
    assert.equal(view.project.type, 'astro');
    assert.ok(view.brand.title);
  });
});

test('文章创建 / 读取 / 更新 / 改名 / 删除', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    const site = await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S', title: 'S', author: 'A' });

    const created = await savePost(site, {
      title: '第一篇文章',
      description: '摘要',
      date: '2026-05-06',
      categories: ['随笔'],
      tags: ['测试', '写作'],
      pinned: true,
      body: '## 标题\n\n正文内容。',
    });
    assert.equal(created.created, true);
    assert.equal(created.slug, '第一篇文章');

    let list = await listPosts(site);
    assert.equal(list.posts.length, 2);
    const found = list.posts.find((p) => p.slug === created.slug);
    assert.equal(found.title, '第一篇文章');
    assert.deepEqual(found.tags, ['测试', '写作']);

    const read = await readPost(site, created.slug);
    assert.equal(read.meta.pinned, true);
    assert.match(read.body, /正文内容/);
    assert.equal(read.fields.dateField, 'pubDate');

    const updated = await savePost(site, {
      originalSlug: created.slug,
      slug: 'renamed-post',
      title: '改名后的文章',
      description: '',
      date: '2026-05-07',
      tags: ['测试'],
      categories: [],
      pinned: false,
      body: '新的正文',
    });
    assert.equal(updated.created, false);
    assert.equal(updated.slug, 'renamed-post');
    assert.equal(fs.existsSync(path.join(dir, 'src/content/posts', `${created.slug}.md`)), false);

    const renamed = await readPost(site, 'renamed-post');
    assert.equal(renamed.meta.title, '改名后的文章');
    assert.equal(renamed.meta.pinned, false);

    await deletePost(site, 'renamed-post');
    list = await listPosts(site);
    assert.equal(list.posts.length, 1);
  });
});

test('素材上传、URL 与删除', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    const site = await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S' });
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const item = await saveMedia(site, {
      name: '截图 1.png',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    });
    assert.match(item.url, /^\/img\//);
    assert.ok(fs.existsSync(path.join(dir, 'public/img', item.name)));
    const media = await listMedia(site);
    assert.equal(media.items.length, 1);
    assert.equal(media.items[0].isImage, true);
    await deleteMedia(site, item.name);
    assert.equal((await listMedia(site)).items.length, 0);
  });
});

test('站点信息读写与部署配置适配', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    const site = await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S', title: '旧名字' });
    const brand = readBrand(site);
    assert.equal(brand.data.title, '旧名字');

    await writeBrand(site, {
      title: '新名字',
      description: '新摘要',
      nav: [{ label: '首页', href: '/' }, { label: '文章', href: '/posts/' }],
      url: 'https://blog.example.com',
    });
    const next = readBrand(site);
    assert.equal(next.data.title, '新名字');
    assert.equal(next.data.nav.length, 2);
    const siteConfig = fs.readFileSync(path.join(dir, 'src/site.config.mjs'), 'utf8');
    assert.match(siteConfig, /https:\/\/blog\.example\.com/);

    const patched = await patchSiteDeployConfig(site, {
      siteUrl: 'https://owner.github.io',
      base: '/my-repo',
      customDomain: 'blog.example.com',
    });
    assert.ok(patched.patched.includes('src/site.config.mjs'));
    assert.ok(patched.patched.includes('public/CNAME'));
    const cfg = fs.readFileSync(path.join(dir, 'src/site.config.mjs'), 'utf8');
    assert.match(cfg, /BASE_PATH = '\/my-repo'/);
    assert.match(cfg, /SITE_URL = 'https:\/\/owner\.github\.io'/);
    assert.equal(fs.readFileSync(path.join(dir, 'public/CNAME'), 'utf8').trim(), 'blog.example.com');
  });
});

test('识别已有静态项目与构建产物', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'static');
    fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    const info = detectProject(dir);
    assert.equal(info.type, 'static');
    assert.equal(info.outDir, '.');
    const site = { id: 'x', name: 'static', path: dir, contentDir: 'content/posts', outDir: '.', mediaDir: 'public/img' };
    const out = await outDirFiles(site);
    assert.ok(out.files.some((f) => f.rel === 'index.html'));
    assert.equal((await findOutDir(site)).abs, dir);
  });
});

test('每个内置模板都可以生成文件', () => {
  const tpl = templateById('astro-journal');
  const files = tpl.files({ title: 'T', author: 'A', siteUrl: 'https://x.test', slug: 't' });
  assert.ok(files['package.json']);
  assert.ok(files['src/pages/index.astro']);
  assert.ok(Object.keys(files).length >= 12);
});

test('Pages 部署配置快照与恢复', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    const site = await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S' });
    const before = fs.readFileSync(path.join(dir, 'src/site.config.mjs'), 'utf8');
    const snapshot = snapshotDeployConfig(site);
    assert.ok(snapshot.some((item) => item.rel === 'src/site.config.mjs'));
    await patchSiteDeployConfig(site, { siteUrl: 'https://owner.github.io', base: '/repo', customDomain: 'blog.example.com' });
    assert.match(fs.readFileSync(path.join(dir, 'src/site.config.mjs'), 'utf8'), /BASE_PATH = '\/repo'/);
    assert.ok(fs.existsSync(path.join(dir, 'public/CNAME')));
    const result = await restoreDeployConfig(snapshot);
    assert.equal(result.ok, true);
    assert.ok(result.restored.includes('src/site.config.mjs'));
    assert.deepEqual(result.failed, []);
    assert.equal(fs.readFileSync(path.join(dir, 'src/site.config.mjs'), 'utf8'), before);
    // 恢复配置不应该删除 CNAME，Pages 后续部署仍需要它
    assert.ok(fs.existsSync(path.join(dir, 'public/CNAME')));
  });
});

test('部署配置恢复失败会被显式报告（部分失败与全部失败）', async () => {
  await withTempDir(async (base) => {
    // 部分失败：一个目标正常写回，另一个目标被故障注入替换成目录，写入必然失败
    const okFile = path.join(base, 'ok.config.mjs');
    fs.writeFileSync(okFile, 'OLD_OK');
    const badPath = path.join(base, 'bad.config.mjs');
    fs.mkdirSync(badPath);
    const partial = await restoreDeployConfig([
      { rel: 'ok.config.mjs', file: okFile, content: 'RESTORED_OK' },
      { rel: 'bad.config.mjs', file: badPath, content: 'RESTORED_BAD' },
    ]);
    assert.equal(fs.readFileSync(okFile, 'utf8'), 'RESTORED_OK');
    assert.equal(partial.ok, false);
    assert.deepEqual(partial.restored, ['ok.config.mjs']);
    assert.equal(partial.failed.length, 1);
    assert.equal(partial.failed[0].rel, 'bad.config.mjs');
    assert.equal(partial.failed[0].file, badPath);
    assert.ok(partial.failed[0].error, '失败项必须带有错误信息');

    // 全部失败：只含故障目标的快照
    const total = await restoreDeployConfig([{ rel: 'bad.config.mjs', file: badPath, content: 'x' }]);
    assert.equal(total.ok, false);
    assert.deepEqual(total.restored, []);
    assert.equal(total.failed.length, 1);

    // 空快照：成功且无副作用
    assert.deepEqual(await restoreDeployConfig([]), { ok: true, restored: [], failed: [] });
  });
});

test('源码同步排除 .env 与密钥文件', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    const site = await createSiteFromTemplate({ templateId: 'astro-journal', dir, name: 'S' });
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(dir, 'deploy_key'), '-----BEGIN OPENSSH PRIVATE KEY-----\nxxx');
    fs.writeFileSync(path.join(dir, 'server.key'), 'key');
    fs.writeFileSync(path.join(dir, '.npmrc'), '//registry.npmjs.org/:_authToken=xxx');
    const files = await sourceFiles(site);
    const names = files.map((file) => file.rel);
    assert.ok(!names.includes('.env'));
    assert.ok(!names.includes('server.key'));
    assert.ok(!names.includes('.npmrc'));
    assert.ok(names.includes('package.json'));
    assert.ok(names.includes('src/pages/index.astro'));
    const scan = await sourceFileScan(site);
    assert.ok(scan.blocked.includes('.env'));
    assert.ok(scan.blocked.includes('.npmrc'));
  });
});

test('敏感文件规则覆盖常见凭据文件且不误伤正文', () => {
  const blocked = [
    '.env', '.env.local', 'env.local', 'env.production',
    '.npmrc', '.npmrc.bak', '.netrc', '.git-credentials', '.htpasswd', '.pgpass', '.dockercfg',
    'credentials.json', 'credentials.json.bak', 'aws_credentials.json', 'secrets.yml', 'secrets.yml~',
    'secrets-prod.json', 'my-secrets.yaml', 'tokens.json', 'token.json', 'authinfo',
    'id_rsa', 'my_id_rsa', 'id_rsa.old', 'id_rsa2', 'deploy_key', 'deploy_key.bak', 'private_key.txt',
    'server.key', 'client.pem', 'cert.p12', 'app.pfx', 'a.jks', 'a.keystore', 'key.ppk', 'key.p8', 'db.kdbx', 'vpn.ovpn',
    'server.key.bak',
    'secrets.json.1', 'secrets.json.20240101', '.npmrc.1', 'credentials.json.0',
    'secrets.js', 'secrets.ts', 'credentials.mjs', 'auth.json', '.pypirc', 'secrets/db.json',
    '.ssh/config', 'src/.aws/credentials', 'nested/.gnupg/pubring.gpg',
    '.DS_Store', 'Thumbs.db',
  ];
  for (const name of blocked) assert.equal(isSensitiveFile(name), true, `应拦截 ${name}`);
  const allowed = [
    'package.json', 'README.md', 'token.md', 'my-secret.md', 'src/pages/index.astro',
    'public/favicon.svg', 'src/content/posts/hello.md', 'astro.config.mjs',
    // env.* 的源码文件不能误伤（Vite/Astro/TS 项目很常见）
    'env.d.ts', 'env.ts', 'env.js', 'env.mjs', 'env.cjs', 'src/env.d.ts',
    'src/utils/tokenizer.ts', 'credentials-helper.js',
  ];
  for (const name of allowed) assert.equal(isSensitiveFile(name), false, `不应拦截 ${name}`);
});

test('内容级扫描识别 GitHub Token / 私钥 / AWS Key', () => {
  assert.equal(detectSensitiveContent(Buffer.from('hello')), '');
  assert.equal(detectSensitiveContent('ghp_abcdefghijklmnopqrstuvwxyz0123'), 'GitHub Token');
  assert.equal(detectSensitiveContent('-----BEGIN OPENSSH PRIVATE KEY-----'), '私钥');
  assert.equal(detectSensitiveContent('AKIAIOSFODNN7EXAMPLE'), 'AWS Access Key');
  const hits = scanFilesForSecrets([
    { path: 'ok.txt', buffer: Buffer.from('hello') },
    { path: 'bad.txt', buffer: Buffer.from('token: ghp_abcdefghijklmnopqrstuvwxyz0123') },
    { path: 'bin.dat', buffer: Buffer.from([0, 1, 2]) },
  ]);
  assert.deepEqual(hits, [{ path: 'bad.txt', kind: 'GitHub Token' }]);
});

test('新建文章按现有文章推断日期字段，保存时保留原日期时间精度', async () => {
  await withTempDir(async (base) => {
    const dir = path.join(base, 'site');
    fs.mkdirSync(path.join(dir, 'content', 'posts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'content', 'posts', 'old.md'),
      '---\ntitle: 旧文\ndate: 2024-01-02T03:04:05+08:00\n---\n\n正文\n');
    const site = {
      id: 's', name: 'S', path: dir, contentDir: 'content/posts', mediaDir: 'public/img', outDir: 'dist',
      repo: {}, settings: {},
    };
    const created = await savePost(site, {
      title: '新文章', slug: 'new-post', date: '2026-01-01', body: '正文',
    });
    const createdRaw = fs.readFileSync(path.join(dir, 'content', 'posts', `${created.slug}.md`), 'utf8');
    assert.match(createdRaw, /^date: 2026-01-01$/m);
    assert.doesNotMatch(createdRaw, /^pubDate:/m);

    // 日期未修改：原样保留时分秒与时区
    await savePost(site, {
      originalSlug: 'old', title: '旧文', date: '2024-01-02', body: '正文改',
    });
    const kept = fs.readFileSync(path.join(dir, 'content', 'posts', 'old.md'), 'utf8');
    assert.match(kept, /^date: 2024-01-02T03:04:05\+08:00$/m);

    // 日期被修改：写入新的日期
    await savePost(site, {
      originalSlug: 'old', title: '旧文', date: '2024-02-03', body: '正文改',
    });
    const changed = fs.readFileSync(path.join(dir, 'content', 'posts', 'old.md'), 'utf8');
    assert.match(changed, /^date: 2024-02-03$/m);
  });
});
