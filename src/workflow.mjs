/**
 * GitHub Actions 工作流生成：Actions 构建 + 部署到一台或多台服务器。
 * 产物只经由 GitHub 内置 Actions 构建，再通过 drone-scp / drone-ssh 镜像原子替换。
 */
import { shQuote, backupDirName } from './util.mjs';
import { remotePathGuardLines } from './ssh.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const WORKFLOW_FILE = 'siteforge-deploy.yml';

/**
 * 工作流用到的 Action。
 * 第三方 Action 一律钉到 commit SHA（tag 是可变的，被劫持即可读走 Secrets 里的私钥），
 * 注释里保留可读版本号，升级时同时改 SHA 与注释；SHA 取自官方仓库 tags/<tag> 指向的 commit。
 * GitHub 官方的 actions/* 保留主版本 tag（由 GitHub 维护）。
 *
 * appleboy 的 scp/ssh 两个 Action 的封装层 Dockerfile 只是 FROM ghcr.io/appleboy/drone-*:<tag>，
 * 钉 Action 仓库 SHA 并不能锁住真正执行的容器镜像（tag 可被重新推送）。因此这里直接引用
 * 镜像摘要（index digest），并通过 step env 传 INPUT_* 变量（镜像内二进制直接读取这些环境变量）。
 */
const ACTIONS = {
  checkout: 'actions/checkout@v4',
  setupNode: 'actions/setup-node@v4',
  uploadArtifact: 'actions/upload-artifact@v4',
  downloadArtifact: 'actions/download-artifact@v4',
  pnpmSetup: 'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4',
  hugo: 'peaceiris/actions-hugo@d1c81a15d4e6dca7086a17b9c2565cb70fd576bf # v3',
  bun: 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2',
  // ghcr.io/appleboy/drone-scp:1.6.14 的 index digest
  scp: 'docker://ghcr.io/appleboy/drone-scp@sha256:0e0597678b948b0aa09888c66ac75af904cce81baf6af955208527d259c61818',
  // ghcr.io/appleboy/drone-ssh:1.7.3 的 index digest
  ssh: 'docker://ghcr.io/appleboy/drone-ssh@sha256:179cbd253771007f2ebcaf7a3860afe059207351de1f3378efafac93bd310158',
};

function yamlString(value) {
  return JSON.stringify(String(value ?? ''));
}

export function secretNames(index) {
  const prefix = `SF_${index + 1}`;
  return {
    host: `${prefix}_HOST`,
    port: `${prefix}_PORT`,
    user: `${prefix}_USER`,
    key: `${prefix}_KEY`,
    path: `${prefix}_PATH`,
  };
}

export function secretEntriesForServers(servers, privateKeys) {
  const entries = {};
  servers.forEach((server, index) => {
    const names = secretNames(index);
    entries[names.host] = server.host;
    entries[names.port] = String(server.port || 22);
    entries[names.user] = server.user;
    entries[names.key] = String(privateKeys[server.id] || '').replace(/\r\n/g, '\n');
    entries[names.path] = server.remotePath;
  });
  return entries;
}

function installSteps(packageManager, site) {
  const pm = packageManager || 'npm';
  const hasLock = (name) => fs.existsSync(path.join(site.path || '.', name));
  if (pm === 'pnpm') {
    const frozen = hasLock('pnpm-lock.yaml') ? ' --frozen-lockfile' : '';
    return [
      '      - name: 安装 pnpm',
      `        uses: ${ACTIONS.pnpmSetup}`,
      '        with:',
      "          version: 9",
      '      - name: 安装 Node.js',
      `        uses: ${ACTIONS.setupNode}`,
      '        with:',
      "          node-version: '22'",
      ...(hasLock('pnpm-lock.yaml') ? ["          cache: 'pnpm'"] : []),
      '      - name: 安装依赖',
      `        run: pnpm install${frozen}`,
    ];
  }
  if (pm === 'yarn') {
    const frozen = hasLock('yarn.lock') ? ' --frozen-lockfile' : '';
    return [
      '      - name: 安装 Node.js',
      `        uses: ${ACTIONS.setupNode}`,
      '        with:',
      "          node-version: '22'",
      ...(hasLock('yarn.lock') ? ["          cache: 'yarn'"] : []),
      '      - name: 安装依赖',
      `        run: yarn install${frozen}`,
    ];
  }
  if (pm === 'bun') {
    const frozen = hasLock('bun.lock') || hasLock('bun.lockb') ? ' --frozen-lockfile' : '';
    return [
      '      - name: 安装 Bun',
      `        uses: ${ACTIONS.bun}`,
      "        with:",
      "          bun-version: latest",
      '      - name: 安装依赖',
      `        run: bun install${frozen}`,
    ];
  }
  return [
    '      - name: 安装 Node.js',
    `        uses: ${ACTIONS.setupNode}`,
    '        with:',
    "          node-version: '22'",
    ...(hasLock('package-lock.json') ? ["          cache: 'npm'"] : []),
    '      - name: 安装依赖',
    `        run: ${fs.existsSync(path.join(site.path || '.', 'package-lock.json')) ? 'npm ci' : 'npm install'}`,
  ];
}

export function buildWorkflowYaml({ site, servers, branch = 'main' }) {
  const outDir = String(site.outDir || 'dist').replaceAll('\\', '/') || 'dist';
  const artifactPath = outDir === '.' ? '.' : outDir;
  const buildCmd = String(site.buildCmd || '').trim();
  const pm = site.packageManager || 'npm';
  const hasPackage = fs.existsSync(path.join(site.path || '.', 'package.json'));
  const lines = [];

  lines.push('name: SiteForge Deploy');
  lines.push('');
  lines.push('on:');
  lines.push('  push:');
  lines.push('    branches:');
  lines.push(`      - ${yamlString(branch)}`);
  lines.push('  workflow_dispatch:');
  lines.push('');
  lines.push('permissions:');
  lines.push('  contents: read');
  lines.push('');
  lines.push('concurrency:');
  lines.push('  group: siteforge-${{ github.ref }}');
  lines.push('  cancel-in-progress: false');
  lines.push('');
  lines.push('jobs:');
  lines.push('  build:');
  lines.push('    name: 构建站点');
  lines.push('    runs-on: ubuntu-latest');
  lines.push('    steps:');
  lines.push('      - name: 检出代码');
  lines.push(`        uses: ${ACTIONS.checkout}`);
  lines.push('        with:');
  lines.push('          submodules: recursive');
  if (hasPackage) lines.push(...installSteps(pm, site));
  if (/^hugo(?:\s|$)/i.test(String(buildCmd).trim())) {
    lines.push('      - name: 安装 Hugo');
    lines.push(`        uses: ${ACTIONS.hugo}`);
    lines.push('        with:');
    lines.push("          hugo-version: 'latest'");
    lines.push('          extended: true');
  }
  if (buildCmd) {
    lines.push('      - name: 构建');
    lines.push(`        run: ${yamlString(buildCmd)}`);
  } else {
    lines.push('      - name: 跳过构建（使用仓库中已有产物）');
    lines.push('        run: echo "using committed site files"');
  }
  lines.push('      - name: 校验构建产物');
  // run 值用 YAML 字符串包裹：outDir 含 ` #` 或 `: ` 时裸标量会破坏 YAML
  lines.push(`        run: ${yamlString(`test -f ${shQuote(artifactPath === '.' ? 'index.html' : `${outDir}/index.html`)}`)}`);
  lines.push('      - name: 上传构建产物');
  lines.push(`        uses: ${ACTIONS.uploadArtifact}`);
  lines.push('        with:');
  lines.push('          name: site-dist');
  if (artifactPath === '.') {
    lines.push('          path: |');
    lines.push('            .');
    lines.push('            !node_modules');
    lines.push('            !.git');
    lines.push('            !.astro');
  } else {
    lines.push(`          path: ${yamlString(artifactPath)}`);
  }
  lines.push('          if-no-files-found: error');
  lines.push('          retention-days: 7');
  lines.push('');

  servers.forEach((server, index) => {
    const names = secretNames(index);
    const jobId = `deploy-${index + 1}`;
    const backupKey = backupDirName(site);
    const keep = Math.min(20, Math.max(1, Number(server.backupKeep) || 5));
    const postCommand = String(server.postCommand || '').trim();
    const fingerprint = String(server.hostFingerprint || '').trim();
    const pushFingerprint = () => {
      if (fingerprint) lines.push(`          INPUT_FINGERPRINT: ${yamlString(fingerprint)}`);
    };
    lines.push(`  ${jobId}:`);
    lines.push(`    name: ${yamlString(`部署到 ${server.name || server.host}`)}`);
    lines.push('    needs: build');
    lines.push('    runs-on: ubuntu-latest');
    lines.push('    steps:');
    lines.push('      - name: 下载构建产物');
    lines.push(`        uses: ${ACTIONS.downloadArtifact}`);
    lines.push('        with:');
    lines.push('          name: site-dist');
    lines.push('          path: dist');
    lines.push('      - name: 打包产物');
    lines.push('        run: tar -czf dist.tar.gz -C dist .');
    lines.push('      - name: 上传到服务器');
    lines.push(`        uses: ${ACTIONS.scp}`);
    lines.push('        env:');
    lines.push(`          INPUT_HOST: \${{ secrets.${names.host} }}`);
    lines.push(`          INPUT_PORT: \${{ secrets.${names.port} }}`);
    lines.push(`          INPUT_USERNAME: \${{ secrets.${names.user} }}`);
    lines.push(`          INPUT_KEY: \${{ secrets.${names.key} }}`);
    lines.push('          INPUT_SOURCE: dist.tar.gz');
    lines.push(`          INPUT_TARGET: /tmp/siteforge-build-\${{ github.run_id }}-${index + 1}`);
    lines.push('          INPUT_TIMEOUT: 60s');
    lines.push('          INPUT_COMMAND_TIMEOUT: 30m');
    pushFingerprint();
    lines.push('      - name: 原子化替换站点目录');
    lines.push(`        uses: ${ACTIONS.ssh}`);
    lines.push('        env:');
    lines.push(`          INPUT_HOST: \${{ secrets.${names.host} }}`);
    lines.push(`          INPUT_PORT: \${{ secrets.${names.port} }}`);
    lines.push(`          INPUT_USERNAME: \${{ secrets.${names.user} }}`);
    lines.push(`          INPUT_KEY: \${{ secrets.${names.key} }}`);
    lines.push('          INPUT_TIMEOUT: 60s');
    lines.push('          INPUT_COMMAND_TIMEOUT: 30m');
    lines.push('          INPUT_SCRIPT_STOP: "true"');
    pushFingerprint();
    lines.push('          INPUT_SCRIPT: |');
    lines.push('            set -eu');
    lines.push(`            TARGET="\${{ secrets.${names.path} }}"`);
    for (const guardLine of remotePathGuardLines()) lines.push(`            ${guardLine}`);
    lines.push(`            STAGE="/tmp/siteforge-stage-\${{ github.run_id }}-${index + 1}"`);
    lines.push(`            BACKUP_DIR="$HOME/.siteforge/backups/${backupKey}"`);
    lines.push('            mkdir -p "$STAGE" "$BACKUP_DIR"');
    lines.push(`            tar -xzf /tmp/siteforge-build-\${{ github.run_id }}-${index + 1}/dist.tar.gz -C "$STAGE"`);
    lines.push('            test -f "$STAGE/index.html"');
    lines.push('            if [ -d "$TARGET" ]; then');
    lines.push('              tar -czf "$BACKUP_DIR/release-$(date +%Y%m%d%H%M%S).tgz" -C "$TARGET" . 2>/dev/null || true');
    lines.push('            else');
    lines.push('              mkdir -p "$TARGET"');
    lines.push('            fi');
    lines.push('            if command -v rsync >/dev/null 2>&1; then');
    lines.push('              rsync -a --delete "$STAGE"/ "$TARGET"/');
    lines.push('            else');
    lines.push('              find "$TARGET" -mindepth 1 -maxdepth 1 -exec rm -rf {} +');
    lines.push('              cp -a "$STAGE"/. "$TARGET"/');
    lines.push('            fi');
    if (postCommand) {
      lines.push('            echo "执行后置命令"');
      lines.push('            if (');
      for (const commandLine of postCommand.split(/\r?\n/)) {
        lines.push(`            ${commandLine}`);
      }
      lines.push('            ); then');
      lines.push('              echo "后置命令完成"');
      lines.push('            else');
      lines.push('              echo "SITEFORGE_WARN: 后置命令执行失败（文件已同步）"');
      lines.push('            fi');
    }
    lines.push('            test -f "$TARGET/index.html"');
    lines.push('            echo "SITEFORGE_DEPLOY_OK"');
    lines.push('            rm -rf "$STAGE"');
    lines.push(`            rm -rf /tmp/siteforge-build-\${{ github.run_id }}-${index + 1}`);
    lines.push(`            ls -1t "$BACKUP_DIR"/release-*.tgz 2>/dev/null | tail -n +${keep + 1} | xargs -r rm -f 2>/dev/null || true`);
    lines.push('');
  });

  return `${lines.join('\n').trimEnd()}\n`;
}

export function workflowPath() {
  return `.github/workflows/${WORKFLOW_FILE}`;
}
