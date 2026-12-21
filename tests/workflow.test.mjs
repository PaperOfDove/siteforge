import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildWorkflowYaml, secretEntriesForServers, secretNames, WORKFLOW_FILE } from '../src/workflow.mjs';
import { backoffName } from '../src/ssh.mjs';

const SCP_DIGEST = 'sha256:0e0597678b948b0aa09888c66ac75af904cce81baf6af955208527d259c61818';
const SSH_DIGEST = 'sha256:179cbd253771007f2ebcaf7a3860afe059207351de1f3378efafac93bd310158';

test('生成双服务器 Actions 工作流', () => {
  const site = {
    name: '测试站',
    path: process.cwd(),
    outDir: 'dist',
    buildCmd: 'npm run build',
    packageManager: 'npm',
    repo: { name: 'my-site' },
  };
  const servers = [
    { id: 'a', name: '生产服务器', host: '203.0.113.10', port: 22, user: 'ubuntu', remotePath: '/www/wwwroot/blog' },
    { id: 'b', name: '备用 "节点"', host: 'example.com', port: 2222, user: 'deploy', remotePath: '/srv/site', postCommand: 'chmod -R 755 /srv/site', hostFingerprint: 'SHA256:abc' },
  ];
  const yaml = buildWorkflowYaml({ site, servers, branch: 'main' });
  assert.match(yaml, /name: SiteForge Deploy/);
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /deploy-1:/);
  assert.match(yaml, /deploy-2:/);
  assert.match(yaml, /secrets\.SF_1_HOST/);
  assert.match(yaml, /secrets\.SF_2_PATH/);
  // 第三方 Action 必须钉不可变版本；上传/远程执行钉容器镜像摘要
  assert.ok(yaml.includes(`uses: docker://ghcr.io/appleboy/drone-scp@${SCP_DIGEST}`));
  assert.ok(yaml.includes(`uses: docker://ghcr.io/appleboy/drone-ssh@${SSH_DIGEST}`));
  assert.doesNotMatch(yaml, /appleboy\/(?:scp|ssh)-action@/);
  // 镜像没有 action.yml，输入通过 INPUT_* 环境变量传入
  assert.match(yaml, /INPUT_HOST: \$\{\{ secrets\.SF_1_HOST \}\}/);
  assert.match(yaml, /INPUT_USERNAME: \$\{\{ secrets\.SF_1_USER \}\}/);
  assert.match(yaml, /INPUT_KEY: \$\{\{ secrets\.SF_1_KEY \}\}/);
  assert.match(yaml, /INPUT_SOURCE: dist\.tar\.gz/);
  assert.match(yaml, /INPUT_SCRIPT: \|/);
  assert.match(yaml, /INPUT_TIMEOUT: 60s/);
  assert.match(yaml, /INPUT_COMMAND_TIMEOUT: 30m/);
  // 仅配置了指纹的服务器才传 INPUT_FINGERPRINT
  const deploy1 = yaml.slice(yaml.indexOf('deploy-1:'), yaml.indexOf('deploy-2:'));
  const deploy2 = yaml.slice(yaml.indexOf('deploy-2:'));
  assert.doesNotMatch(deploy1, /INPUT_FINGERPRINT/);
  assert.match(deploy2, /INPUT_FINGERPRINT: "SHA256:abc"/);
  assert.match(yaml, /rsync -a --delete/);
  assert.match(yaml, /chmod -R 755 \/srv\/site/);
  // 远端根目录守卫：realpath 规范化 + 系统目录列表（防 /./、/..、/www/.. 绕过）
  assert.match(yaml, /TARGET_REAL=\$\(realpath -m -- "\$TARGET" 2>\/dev\/null \|\| printf %s "\$TARGET"\)/);
  assert.match(yaml, /\|\/etc\|\/usr\|\/var\|\/boot\|\/root\|\/bin\|\/sbin\|\/lib\|\/lib64\|\/proc\|\/sys\|\/dev\|\/run\|\/home\|\/opt\|\/tmp\)/);
  assert.match(yaml, /github\.run_id/);
  assert.doesNotMatch(yaml, /\$\{GITHUB_RUN_ID\}/);
  assert.match(yaml, /\$HOME\/\.siteforge\/backups\/my-site/);
  // 服务器名中的引号必须被安全转义
  assert.match(yaml, /name: "部署到 备用 \\"节点\\""/);
  assert.match(yaml, /run: "test -f 'dist\/index\.html'"/);
  assert.equal(WORKFLOW_FILE, 'siteforge-deploy.yml');
});

test('Secrets 名称与内容一一对应', () => {
  assert.deepEqual(secretNames(0), {
    host: 'SF_1_HOST', port: 'SF_1_PORT', user: 'SF_1_USER', key: 'SF_1_KEY', path: 'SF_1_PATH',
  });
  const entries = secretEntriesForServers([
    { id: 'a', host: 'h', port: 22, user: 'u', remotePath: '/p' },
  ], { a: '-----BEGIN OPENSSH PRIVATE KEY-----\r\nabc\r\n-----END OPENSSH PRIVATE KEY-----' });
  assert.equal(entries.SF_1_HOST, 'h');
  assert.equal(entries.SF_1_PORT, '22');
  assert.equal(entries.SF_1_PATH, '/p');
  assert.ok(!entries.SF_1_KEY.includes('\r'));
});

test('各包管理器与 Hugo 分支的第三方 Action 同样钉 SHA', () => {
  const baseSite = {
    name: 's',
    path: process.cwd(),
    outDir: 'dist',
    buildCmd: 'npm run build',
    repo: { name: 'my-site' },
  };
  const servers = [{ id: 'a', name: 'A', host: '203.0.113.10', port: 22, user: 'u', remotePath: '/srv/site' }];
  const cases = [
    ['pnpm', /pnpm\/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4/],
    ['yarn', /actions\/setup-node@v4/],
    ['bun', /oven-sh\/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2/],
  ];
  for (const [packageManager, expected] of cases) {
    const yaml = buildWorkflowYaml({ site: { ...baseSite, packageManager }, servers, branch: 'main' });
    assert.match(yaml, expected, `${packageManager} 分支缺少预期的 Action`);
  }
  const hugo = buildWorkflowYaml({
    site: { ...baseSite, packageManager: 'npm', buildCmd: 'hugo' },
    servers,
    branch: 'main',
  });
  assert.match(hugo, /peaceiris\/actions-hugo@d1c81a15d4e6dca7086a17b9c2565cb70fd576bf # v3/);
});

test('跨路线语义统一：备份目录名、保留份数、后置命令包裹', () => {
  const site = { name: '中文站点', path: process.cwd(), outDir: 'dist', buildCmd: 'npm run build', packageManager: 'npm' };
  const servers = [
    { id: 'a', name: 'A', host: 'h', port: 22, user: 'u', remotePath: '/srv/site', backupKeep: 3, postCommand: 'echo one\necho two' },
  ];
  const yaml = buildWorkflowYaml({ site, servers, branch: 'main' });
  // 中文站名：两条路线都兜底为 site（不再出现 ----）
  assert.equal(backoffName(site), 'site');
  assert.match(yaml, /\$HOME\/\.siteforge\/backups\/site"/);
  assert.doesNotMatch(yaml, /backups\/-+/);
  // backupKeep=3 -> 保留 3 份，删第 4 份起
  assert.match(yaml, /tail -n \+4 \| xargs -r rm -f/);
  // 后置命令失败不中断（与路线一一致）
  assert.match(yaml, /if \(/);
  assert.match(yaml, /echo one/);
  assert.match(yaml, /echo two/);
  assert.match(yaml, /SITEFORGE_WARN: 后置命令执行失败（文件已同步）/);
});

test('输出目录含 YAML 敏感字符时仍生成合法的卷引号 run', () => {
  const site = { name: 's', path: process.cwd(), outDir: 'dist #1', buildCmd: 'npm run build', packageManager: 'npm' };
  const servers = [{ id: 'a', name: 'A', host: 'h', port: 22, user: 'u', remotePath: '/srv/site' }];
  const yaml = buildWorkflowYaml({ site, servers, branch: 'main' });
  assert.match(yaml, /run: "test -f 'dist #1\/index\.html'"/);
});
