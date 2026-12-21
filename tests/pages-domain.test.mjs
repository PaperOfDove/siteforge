import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeCustomDomainInput, normalizePagesTarget, shouldClearCustomDomain, preparePagesDomainChange,
} from '../src/deploy.mjs';

// 规范化后为空的输入：以前 shouldClearCustomDomain 用未规范化值比较，会误判为「未清空」，
// 导致已记录的自定义域名既不删除 public/CNAME 也不解除 Pages 绑定，但 recordDeploy 又记录空域名。
const EMPTY_EQUIVALENTS = ['', '   ', '/', '//', 'https://', 'http://', 'https:///', 'https:///path'];

test('自定义域名规范化：协议、路径、空白剥离后，空值等价输入统一为「未填写」', () => {
  for (const input of EMPTY_EQUIVALENTS) {
    assert.equal(normalizeCustomDomainInput(input), '', `输入 ${JSON.stringify(input)} 规范化后应为空`);
  }
  assert.equal(normalizeCustomDomainInput(null), '');
  assert.equal(normalizeCustomDomainInput(undefined), '');
  assert.equal(normalizeCustomDomainInput('blog.example.com'), 'blog.example.com');
  assert.equal(normalizeCustomDomainInput('  blog.example.com  '), 'blog.example.com');
  assert.equal(normalizeCustomDomainInput('https://blog.example.com/path'), 'blog.example.com');
  assert.equal(normalizeCustomDomainInput('http://blog.example.com/'), 'blog.example.com');
  assert.equal(normalizeCustomDomainInput('https:///blog.example.com'), '');
});

test('解除判断使用规范化结果：记录过域名 + 规范化后为空的输入视为清空', () => {
  for (const requested of EMPTY_EQUIVALENTS) {
    assert.equal(
      shouldClearCustomDomain('old.example.com', requested),
      true,
      `已记录 old.example.com，本次输入 ${JSON.stringify(requested)} 应视为清空`,
    );
  }
  // 旧记录本身也按规范化值判断（兼容历史/手工写入的带协议或路径值）
  assert.equal(shouldClearCustomDomain('https://old.example.com/path', '/'), true);
  // 从未记录过域名：任何输入都不触发解除
  for (const requested of EMPTY_EQUIVALENTS) {
    assert.equal(shouldClearCustomDomain('', requested), false);
  }
  assert.equal(shouldClearCustomDomain(null, '/'), false);
  // 换新域名：不解除
  for (const requested of ['new.example.com', 'https://new.example.com', 'https://new.example.com/path']) {
    assert.equal(shouldClearCustomDomain('old.example.com', requested), false);
  }
});

test('Pages 目标地址使用同一份规范化结果：清空输入不产生自定义域名，新域名保持原行为', () => {
  for (const input of EMPTY_EQUIVALENTS) {
    const target = normalizePagesTarget('owner', 'repo', input);
    assert.equal(target.customDomain, '', `输入 ${JSON.stringify(input)} 不应得到自定义域名`);
    assert.equal(target.base, '/repo');
    assert.equal(target.url, 'https://owner.github.io/repo/');
  }
  // 专属仓库 + 清空输入：根路径，不残留自定义域名
  const rootRepo = normalizePagesTarget('owner', 'owner.github.io', 'https://');
  assert.equal(rootRepo.customDomain, '');
  assert.equal(rootRepo.base, '/');
  assert.equal(rootRepo.url, 'https://owner.github.io/');

  // 换新域名：规范化后用于 site / base / 最终记录
  const replaced = normalizePagesTarget('owner', 'repo', 'https://new.example.com/path');
  assert.equal(replaced.customDomain, 'new.example.com');
  assert.equal(replaced.siteUrl, 'https://new.example.com');
  assert.equal(replaced.base, '/');
  assert.equal(replaced.url, 'https://new.example.com/');
  assert.deepEqual(normalizePagesTarget('owner', 'repo', 'new.example.com'), replaced);
});

test('构建前 CNAME 处理：已记录域名配 `/`、`https://`、`https:///` 均清除 CNAME', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pages-domain-'));
  try {
    let seq = 0;
    const makeSite = (customDomain, cname = 'old.example.com\n') => {
      seq += 1;
      const dir = path.join(base, `site-${seq}`);
      fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
      if (cname !== null) fs.writeFileSync(path.join(dir, 'public', 'CNAME'), cname);
      return {
        dir,
        cnameFile: path.join(dir, 'public', 'CNAME'),
        site: { id: `s${seq}`, name: 'S', path: dir, repo: { customDomain } },
      };
    };

    for (const input of ['/', 'https://', 'https:///']) {
      const item = makeSite('old.example.com');
      assert.equal(fs.existsSync(item.cnameFile), true);
      const change = await preparePagesDomainChange(item.site, input);
      assert.equal(change.clearing, true, `输入 ${input} 应触发解除`);
      assert.equal(change.previousDomain, 'old.example.com');
      assert.equal(change.nextDomain, '');
      assert.equal(fs.existsSync(item.cnameFile), false, `输入 ${input} 应移除 public/CNAME`);
      assert.ok(change.removed.some((p) => p.includes('public/CNAME')));
    }

    // 旧记录带协议/路径 + 清空输入：同样触发解除
    const legacy = makeSite('https://old.example.com/path');
    const legacyChange = await preparePagesDomainChange(legacy.site, '/');
    assert.equal(legacyChange.clearing, true);
    assert.equal(legacyChange.previousDomain, 'old.example.com');
    assert.equal(fs.existsSync(legacy.cnameFile), false);

    // 从未记录过域名 + 手动维护的 CNAME：规范化后为空的输入也不能删除
    for (const input of EMPTY_EQUIVALENTS) {
      const manual = makeSite('', 'manual.example.com\n');
      const change = await preparePagesDomainChange(manual.site, input);
      assert.equal(change.clearing, false, `未记录域名时输入 ${JSON.stringify(input)} 不应触发解除`);
      assert.equal(fs.existsSync(manual.cnameFile), true, '手动维护的 CNAME 必须保留');
      assert.equal(fs.readFileSync(manual.cnameFile, 'utf8').trim(), 'manual.example.com');
    }

    // 换新域名：不删除旧 CNAME（后续由 patchSiteDeployConfig 写入新域名），nextDomain 为规范化值
    const replaced = makeSite('old.example.com');
    const change = await preparePagesDomainChange(replaced.site, 'https://new.example.com/path');
    assert.equal(change.clearing, false);
    assert.equal(change.previousDomain, 'old.example.com');
    assert.equal(change.nextDomain, 'new.example.com');
    assert.equal(fs.existsSync(replaced.cnameFile), true);
    assert.equal(fs.readFileSync(replaced.cnameFile, 'utf8').trim(), 'old.example.com');

    // 传规范化后的空串与传 `/` 行为一致（deployToGithubPages 入口会先规范化）
    const normalized = makeSite('old.example.com');
    const normalizedChange = await preparePagesDomainChange(normalized.site, normalizeCustomDomainInput('https:///'));
    assert.equal(normalizedChange.clearing, true);
    assert.equal(fs.existsSync(normalized.cnameFile), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
