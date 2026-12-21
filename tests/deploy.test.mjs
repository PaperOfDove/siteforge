import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJob } from '../src/jobs.mjs';
import {
  actionsRunState, waitForRunFinish, pagesDeployState, preparePagesDomainChange,
  buildWithDeployConfigRestore,
} from '../src/deploy.mjs';
import { pagesPendingNotice, nextDeployPanelState, toggleDeployPanel } from '../public/js/utils.js';

test('部署路线面板：带 ?mode= 进入后点击其它面板标题，重渲染不会把状态重置回原路线', () => {
  // 1) 从工作台带 ?mode=local 进入部署页：首次 bind 应用 local
  const entered = nextDeployPanelState({ routeMode: 'local', appliedMode: '' });
  assert.deepEqual(entered, { appliedMode: 'local', open: { local: true, pages: false, actions: false } });

  // 2) 用户点击 02 GitHub Pages 标题（旧实现会在这里清空 appliedMode）
  let open = toggleDeployPanel(entered.open, 'pages');
  assert.deepEqual(open, { local: true, pages: true, actions: false });
  assert.equal(entered.open.pages, false, 'toggleDeployPanel 不应修改传入的 open 对象');

  // 3) requestRerender / sf:job 触发 bind 重跑：仍是同一个 ?mode=local，不得再重置 open
  assert.equal(nextDeployPanelState({ routeMode: 'local', appliedMode: 'local' }), null);

  // 4) 三个路线均可展开 / 收起
  open = toggleDeployPanel(open, 'pages');
  assert.equal(open.pages, false);
  open = toggleDeployPanel(open, 'actions');
  assert.equal(open.actions, true);
  open = toggleDeployPanel(open, 'local');
  assert.equal(open.local, false);
  open = toggleDeployPanel(open, 'pages');
  assert.equal(open.pages, true);

  // 5) 站内路由切到另一条路线（local → pages）：应用新路线
  assert.deepEqual(
    nextDeployPanelState({ routeMode: 'pages', appliedMode: 'local' }),
    { appliedMode: 'pages', open: { local: false, pages: true, actions: false } },
  );
  // 6) 离开部署页后 destroy() 清空 appliedMode：再次从工作台带同一个 ?mode=pages 进入时重新聚焦
  assert.deepEqual(
    nextDeployPanelState({ routeMode: 'pages', appliedMode: '' }),
    { appliedMode: 'pages', open: { local: false, pages: true, actions: false } },
  );
  // 7) 非法 / 缺失 mode 不改变面板
  assert.equal(nextDeployPanelState({ routeMode: 'evil', appliedMode: '' }), null);
  assert.equal(nextDeployPanelState({ routeMode: undefined, appliedMode: 'local' }), null);
  assert.equal(nextDeployPanelState({ routeMode: '', appliedMode: '' }), null);
  assert.equal(nextDeployPanelState(), null);
  // 8) toggle 非法 mode 返回原对象
  assert.equal(toggleDeployPanel(open, 'nope'), open);
});

test('Actions 状态判定：只有 completed + success 才算成功', () => {
  assert.equal(actionsRunState({ status: 'completed', conclusion: 'success' }), 'success');
  assert.equal(actionsRunState({ status: 'completed', conclusion: 'failure' }), 'failed');
  assert.equal(actionsRunState({ status: 'completed', conclusion: 'cancelled' }), 'failed');
  assert.equal(actionsRunState({ status: 'completed', conclusion: null }), 'failed');
  assert.equal(actionsRunState({ status: 'in_progress', conclusion: null }), 'pending');
  assert.equal(actionsRunState({ status: 'queued' }), 'pending');
  assert.equal(actionsRunState(null), 'pending');
});

test('等待工作流完成使用最新状态，不会一直等到超时', async () => {
  const job = createJob({ type: 'deploy-actions', title: '等待测试', meta: {} });
  let calls = 0;
  const client = {
    async run() {
      calls += 1;
      return { id: 1, status: 'completed', conclusion: 'success', html_url: 'https://x.test/run/1' };
    },
    async runJobs() { return []; },
  };
  const started = Date.now();
  const finalRun = await waitForRunFinish(
    client, 'o', 'r',
    { id: 1, status: 'queued', html_url: 'https://x.test/run/1' },
    job,
    { intervalMs: 5, timeoutMs: 500 },
  );
  const elapsed = Date.now() - started;
  assert.equal(calls, 1, '拿到 completed 后应立即结束，不应继续轮询');
  assert.equal(finalRun.status, 'completed');
  assert.equal(actionsRunState(finalRun), 'success');
  assert.ok(elapsed < 300, `等待时间应接近一次轮询间隔，实际 ${elapsed}ms`);
  assert.ok(job.logs.some((line) => line.text.includes('工作流已排队')));
});

test('等待超时返回最后一次状态，结果仍为 pending', async () => {
  const job = createJob({ type: 'deploy-actions', title: '超时测试', meta: {} });
  const client = {
    async run() { return { id: 2, status: 'in_progress', conclusion: null }; },
    async runJobs() { return []; },
  };
  const finalRun = await waitForRunFinish(
    client, 'o', 'r',
    { id: 2, status: 'queued' },
    job,
    { intervalMs: 5, timeoutMs: 40 },
  );
  assert.equal(finalRun.status, 'in_progress');
  assert.equal(actionsRunState(finalRun), 'pending');
});

test('Pages 状态判定：只有 built 且访问校验通过才算成功，其余为 pending / failed', () => {
  const success = pagesDeployState({ pagesStatus: 'built', verify: { ok: true, status: 200 } });
  assert.equal(success.state, 'success');
  assert.equal(success.reason, 'verified');

  // 构建超时仍未完成（queued / building 等）→ pending
  for (const status of ['queued', 'building', '']) {
    const unfinished = pagesDeployState({ pagesStatus: status, verify: { ok: true, status: 200 } });
    assert.equal(unfinished.state, 'pending', `状态 ${status || '(空)'} 不应记为成功`);
    assert.equal(unfinished.reason, 'build-unfinished');
    assert.match(unfinished.message, /仍未完成/);
  }

  // 构建完成但访问校验失败 → pending，与「构建未完成」给出不同原因
  const verifyFailed = pagesDeployState({ pagesStatus: 'built', verify: { ok: false, status: 404 } });
  assert.equal(verifyFailed.state, 'pending');
  assert.equal(verifyFailed.reason, 'verify-failed');
  assert.match(verifyFailed.message, /访问校验未通过/);
  assert.match(verifyFailed.message, /404/);
  assert.notEqual(verifyFailed.message, pagesDeployState({ pagesStatus: 'building' }).message);

  // verify 缺失 / ok 非 true 一律不算成功
  assert.equal(pagesDeployState({ pagesStatus: 'built', verify: null }).state, 'pending');
  assert.equal(pagesDeployState({ pagesStatus: 'built', verify: { ok: 'yes' } }).state, 'pending');

  // errored 仍视为失败（即使访问检查通过）
  const errored = pagesDeployState({ pagesStatus: 'errored', pagesError: 'build boom', verify: { ok: true } });
  assert.equal(errored.state, 'failed');
  assert.equal(errored.reason, 'build-errored');
  assert.match(errored.message, /build boom/);
});

test('Pages pending 前端提示为 Pages 专属文案，不复用 Actions 文案', () => {
  const unfinished = pagesPendingNotice({ state: 'pending', reason: 'build-unfinished' });
  const verifyFailed = pagesPendingNotice({ state: 'pending', reason: 'verify-failed' });
  assert.match(unfinished, /GitHub Pages/);
  assert.match(verifyFailed, /GitHub Pages/);
  assert.match(verifyFailed, /访问校验未通过/);
  assert.notEqual(unfinished, verifyFailed, '构建未完成与访问校验失败应给出不同提示');
  assert.doesNotMatch(unfinished, /Actions|工作流已触发/);
  assert.doesNotMatch(verifyFailed, /Actions|工作流已触发/);
  // 后端给出的原因提示优先
  const custom = pagesPendingNotice({ state: 'pending', message: 'GitHub Pages 构建在等待时间内仍未完成（当前状态：building）' });
  assert.match(custom, /当前状态：building/);
});

test('自定义域名解除：只移除 SiteForge 记录过且本次清空的 public/CNAME', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-domain-'));
  try {
    let seq = 0;
    const makeSite = (customDomain, cname = 'old.example.com\n') => {
      seq += 1;
      const dir = path.join(base, `site-${seq}`);
      fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
      if (cname !== null) fs.writeFileSync(path.join(dir, 'public', 'CNAME'), cname);
      return {
        dir,
        site: { id: `s${seq}`, name: 'S', path: dir, repo: { customDomain } },
      };
    };
    const cnameExists = (item) => fs.existsSync(path.join(item.dir, 'public', 'CNAME'));

    // 1) 站点记录过域名 + 本次清空 → 移除 CNAME
    const recorded = makeSite('old.example.com');
    assert.equal(cnameExists(recorded), true);
    const cleared = await preparePagesDomainChange(recorded.site, '');
    assert.equal(cleared.clearing, true);
    assert.equal(cleared.previousDomain, 'old.example.com');
    assert.equal(cleared.nextDomain, '');
    assert.equal(cnameExists(recorded), false);
    assert.ok(cleared.removed.some((item) => item.includes('public/CNAME')));

    // 2) 从未记录过域名 + 用户手动维护的 CNAME → 保留，不删除
    const manual = makeSite('', 'manual.example.com\n');
    const kept = await preparePagesDomainChange(manual.site, '');
    assert.equal(kept.clearing, false);
    assert.equal(cnameExists(manual), true);
    assert.equal(fs.readFileSync(path.join(manual.dir, 'public', 'CNAME'), 'utf8').trim(), 'manual.example.com');

    // 3) 之前有域名、本次换成新域名 → 不删除旧 CNAME（后续由部署配置写入新域名）
    const replaced = makeSite('old.example.com');
    const changed = await preparePagesDomainChange(replaced.site, 'new.example.com');
    assert.equal(changed.clearing, false);
    assert.equal(fs.readFileSync(path.join(replaced.dir, 'public', 'CNAME'), 'utf8').trim(), 'old.example.com');

    // 4) 之前记录过、但 CNAME 文件已不存在 → 仍标记为解除（后续会调用 Pages API 解除绑定）
    const missingCname = makeSite('old.example.com', null);
    const noFile = await preparePagesDomainChange(missingCname.site, '');
    assert.equal(noFile.clearing, true);
    assert.deepEqual(noFile.removed, []);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Pages 构建后配置恢复：成功恢复、恢复失败中止、构建失败不被覆盖', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-restore-'));
  try {
    let seq = 0;
    const makeStaticSite = ({ withIndex = true } = {}) => {
      seq += 1;
      const dir = path.join(base, `site-${seq}`);
      fs.mkdirSync(dir, { recursive: true });
      if (withIndex) fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>ok</title>');
      return {
        dir,
        site: {
          id: `s${seq}`, name: 'S', path: dir, contentDir: 'content/posts', mediaDir: 'public/img',
          outDir: '.', buildCmd: '', repo: {},
        },
      };
    };

    // 1) 正常路径：构建成功，配置被恢复
    const ok = makeStaticSite();
    const okFile = path.join(ok.dir, 'site.config.mjs');
    fs.writeFileSync(okFile, 'ORIGINAL');
    const okJob = createJob({ type: 'deploy-pages', title: '恢复成功', meta: {} });
    const okOut = await buildWithDeployConfigRestore(ok.site, okJob, {
      snapshot: [{ rel: 'site.config.mjs', file: okFile, content: 'ORIGINAL' }],
      beforeBuild: async () => { fs.writeFileSync(okFile, 'PAGES_BASE'); },
    });
    assert.equal(fs.readFileSync(okFile, 'utf8'), 'ORIGINAL');
    assert.equal(okOut.restore.ok, true);
    assert.deepEqual(okOut.restore.restored, ['site.config.mjs']);
    assert.equal(okOut.result.files > 0, true);

    // 2) 构建成功但恢复失败：抛出恢复失败错误（调用方据此中止后续推送）
    const bad = makeStaticSite();
    const badPath = path.join(bad.dir, 'site.config.mjs');
    fs.mkdirSync(badPath); // 故障注入：目标路径换成目录，写回必然失败
    const badJob = createJob({ type: 'deploy-pages', title: '恢复失败', meta: {} });
    await assert.rejects(
      () => buildWithDeployConfigRestore(bad.site, badJob, {
        snapshot: [{ rel: 'site.config.mjs', file: badPath, content: 'ORIGINAL' }],
      }),
      (err) => {
        assert.match(err.message, /部署配置恢复失败/);
        assert.match(err.message, /中止发布/);
        return true;
      },
    );
    assert.ok(badJob.logs.some((line) => line.level === 'error' && line.text.includes('部署配置恢复失败')));
    assert.ok(badJob.logs.some((line) => line.text.includes('site.config.mjs')));

    // 3) 构建本身失败 + 恢复也失败：保留原构建错误，同时明确记录恢复失败
    const failSite = makeStaticSite({ withIndex: false });
    const failPath = path.join(failSite.dir, 'site.config.mjs');
    fs.mkdirSync(failPath);
    const failJob = createJob({ type: 'deploy-pages', title: '双重失败', meta: {} });
    await assert.rejects(
      () => buildWithDeployConfigRestore(failSite.site, failJob, {
        snapshot: [{ rel: 'site.config.mjs', file: failPath, content: 'ORIGINAL' }],
      }),
      (err) => {
        // 不能丢失/覆盖原构建错误（无构建命令且没有产物目录）
        assert.match(err.message, /未设置构建命令|产物目录不存在/);
        assert.doesNotMatch(err.message, /部署配置恢复失败/);
        return true;
      },
    );
    assert.ok(failJob.logs.some((line) => line.level === 'error' && line.text.includes('部署配置恢复失败')));

    // 4) 构建失败但恢复成功：仍抛出原构建错误，配置已恢复
    const fail2 = makeStaticSite({ withIndex: false });
    const restoreFile = path.join(fail2.dir, 'site.config.mjs');
    fs.writeFileSync(restoreFile, 'PAGES_BASE');
    const fail2Job = createJob({ type: 'deploy-pages', title: '构建失败', meta: {} });
    await assert.rejects(
      () => buildWithDeployConfigRestore(fail2.site, fail2Job, {
        snapshot: [{ rel: 'site.config.mjs', file: restoreFile, content: 'ORIGINAL' }],
      }),
      (err) => {
        assert.match(err.message, /未设置构建命令|产物目录不存在/);
        return true;
      },
    );
    assert.equal(fs.readFileSync(restoreFile, 'utf8'), 'ORIGINAL');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* 部署页服务器选择（FE-6 / FE-18）：纯逻辑 + 渲染结果                   */
/* ------------------------------------------------------------------ */

// deploy.js 依赖的 api.js 在模块顶层读取页面 meta；Node 环境用最小 document 占位后动态导入
async function loadDeployModules() {
  if (!globalThis.document) globalThis.document = { querySelector: () => null };
  const deploy = await import('../public/js/views/deploy.js');
  const { state } = await import('../public/js/core.js');
  return { deploy, state };
}

test('服务器选择初始化：无服务器不被锁死、集合变化重新初始化、不自动选中停用服务器', async () => {
  const { deploy } = await loadDeployModules();
  const {
    serverSelectionSignature, defaultServerSelection, reconcileServerSelection, applyServerToggle,
  } = deploy;

  const agent = { id: 'srv_agent', name: 'Agent 服务器', enabled: true, authType: 'agent', keyConfigured: true };
  const keyed = { id: 'srv_key', name: '密钥服务器', enabled: true, authType: 'keyText', keyConfigured: true };
  const keyless = { id: 'srv_nokey', name: '未配置密钥', enabled: true, authType: 'keyText', keyConfigured: false };
  const disabled = { id: 'srv_off', name: '停用服务器', enabled: false, authType: 'agent', keyConfigured: true };

  // 1) 首次进入部署页时没有服务器：默认选择为空，之后新增服务器不会被初始化状态锁死
  assert.deepEqual(defaultServerSelection([]), []);
  assert.deepEqual(reconcileServerSelection([], []), []);
  assert.equal(serverSelectionSignature([]), '');

  // 2) 之后新增服务器：空选择按默认规则补全（可用且启用的优先），不选中停用服务器
  assert.deepEqual(reconcileServerSelection([], [agent, keyed, keyless, disabled]), ['srv_agent', 'srv_key']);
  assert.deepEqual(defaultServerSelection([agent, keyed, disabled]), ['srv_agent', 'srv_key']);

  // 3) 所有启用服务器都没有可用密钥时退回所有启用服务器（沿用现有规则），但仍不选停用服务器
  assert.deepEqual(defaultServerSelection([keyless, disabled]), ['srv_nokey']);
  assert.deepEqual(defaultServerSelection([keyless]), ['srv_nokey']);
  // 4) 只有停用服务器：不自动选中任何服务器
  assert.deepEqual(defaultServerSelection([disabled]), []);
  assert.deepEqual(reconcileServerSelection(['srv_off'], [disabled]), []);

  // 5) 服务器集合变化时保留仍然有效的选择（不误清空），并合并默认勾选让新增服务器生效
  assert.deepEqual(reconcileServerSelection(['srv_key'], [agent, keyed, keyless, disabled]), ['srv_key', 'srv_agent']);
  assert.deepEqual(reconcileServerSelection(['srv_agent'], [agent, keyed, keyless, disabled]), ['srv_agent', 'srv_key']);
  // 6) 已选服务器被停用/删除时移出选择，不误留停用服务器
  assert.deepEqual(reconcileServerSelection(['srv_agent', 'srv_key'], [agent, { ...keyed, enabled: false }]), ['srv_agent']);
  assert.deepEqual(reconcileServerSelection(['srv_key', 'srv_gone'], [agent]), ['srv_agent']);

  // 7) 指纹只随集合/启停/密钥可用性变化：仅改名称、备注不会触发重新初始化
  const renamed = { ...agent, name: '改名了', note: '备注', host: '10.0.0.9' };
  assert.equal(serverSelectionSignature([agent, keyed]), serverSelectionSignature([renamed, keyed]));
  assert.notEqual(serverSelectionSignature([agent, keyed]), serverSelectionSignature([agent, keyed, keyless]));
  assert.notEqual(serverSelectionSignature([agent, keyed]), serverSelectionSignature([agent, { ...keyed, enabled: false }]));
  assert.notEqual(serverSelectionSignature([agent, keyed]), serverSelectionSignature([agent, { ...keyed, keyConfigured: false }]));
  assert.notEqual(serverSelectionSignature([]), serverSelectionSignature([agent]));

  // 8) 任一面板勾选/取消都得到同一份选择（两个面板与提交 payload 共用）
  let selected = ['srv_agent'];
  selected = applyServerToggle(selected, 'srv_key', true);
  assert.deepEqual(selected, ['srv_agent', 'srv_key']);
  selected = applyServerToggle(selected, 'srv_agent', false);
  assert.deepEqual(selected, ['srv_key']);
  selected = applyServerToggle(selected, 'srv_off', true);
  assert.deepEqual(selected, ['srv_key', 'srv_off']);
  // 重复勾选不产生重复项；空 id 不改动选择
  assert.deepEqual(applyServerToggle(selected, 'srv_key', true), ['srv_key', 'srv_off']);
  assert.deepEqual(applyServerToggle(selected, '', true), ['srv_key', 'srv_off']);
});

test('部署页渲染：两个面板共用同一份服务器选择，重新进入/切站点/集合变化时重新初始化并带无障碍属性', async () => {
  const { deploy, state } = await loadDeployModules();
  const agent = {
    id: 'srv_agent', name: 'Agent 服务器', host: '10.0.0.1', port: 22, user: 'deploy',
    authType: 'agent', keyConfigured: true, remotePath: '/var/www/a', enabled: true,
  };
  const keyed = {
    id: 'srv_key', name: '密钥服务器', host: '10.0.0.2', port: 22, user: 'deploy',
    authType: 'keyText', keyConfigured: true, remotePath: '/var/www/b', enabled: true,
  };
  const disabled = {
    id: 'srv_off', name: '停用服务器', host: '10.0.0.3', port: 22, user: 'deploy',
    authType: 'agent', keyConfigured: true, remotePath: '/var/www/c', enabled: false,
  };
  state.servers = [];
  state.github = { connected: true, login: 'tester' };
  state.activeJob = null;
  state.jobLogs = [];
  state.diagnostics = { tools: { ssh: { available: true } } };
  const site = { id: 'site_selection_a', name: '渲染站点', path: '/tmp/site-a', repo: {} };
  const appState = { site, github: state.github, servers: state.servers, history: [] };
  const checkedIds = (html) => [...html.matchAll(/data-server-check="([^"]+)" checked/g)].map((match) => match[1]);
  const countLabels = (html) => [...html.matchAll(/data-server-count[^>]*>([^<]*)</g)].map((match) => match[1]);

  // 首次进入部署页时没有服务器：显示空态，不渲染复选框
  let html = deploy.render(appState);
  assert.match(html, /还没有配置服务器/);
  assert.doesNotMatch(html, /data-server-check=/);

  // 之后新增服务器并重新进入/刷新（同一站点再次 render）：不被 selectionInitialized 锁死
  state.servers = [agent, keyed, disabled];
  appState.servers = state.servers;
  html = deploy.render(appState);
  assert.deepEqual(checkedIds(html), ['srv_agent', 'srv_key', 'srv_agent', 'srv_key'], '本地与 Actions 两个面板默认勾选一致，停用服务器不自动选中');
  assert.deepEqual(countLabels(html), ['已选择 2 / 3 台服务器', '已选择 2 / 3 台服务器'], '两个面板的已选计数一致');
  assert.equal((html.match(/data-server-row="srv_off"/g) || []).length, 2);
  assert.equal((html.match(/data-deploy-submit=/g) || []).length, 2);

  // 无障碍属性：面板头带 aria-expanded / aria-controls，面板体有对应 id
  assert.match(html, /data-mode="local"[\s\S]*?aria-expanded="true" aria-controls="mode-panel-body-local"/);
  assert.match(html, /data-mode="pages"[\s\S]*?aria-expanded="false" aria-controls="mode-panel-body-pages"/);
  assert.match(html, /data-mode="actions"[\s\S]*?aria-expanded="false" aria-controls="mode-panel-body-actions"/);
  assert.match(html, /id="mode-panel-body-local"/);
  assert.match(html, /id="mode-panel-body-pages"/);
  assert.match(html, /id="mode-panel-body-actions"/);

  // 服务器集合变化（停用一台）：重新初始化，保留有效选择并移除被停用的服务器
  state.servers = [agent, { ...keyed, enabled: false }, disabled];
  appState.servers = state.servers;
  html = deploy.render(appState);
  assert.deepEqual(checkedIds(html), ['srv_agent', 'srv_agent']);
  assert.deepEqual(countLabels(html), ['已选择 1 / 3 台服务器', '已选择 1 / 3 台服务器']);

  // 站点切换：重新初始化默认勾选（恢复两台可用且启用的服务器）
  const siteB = { id: 'site_selection_b', name: '第二个站点', path: '/tmp/site-b', repo: {} };
  state.servers = [agent, keyed, disabled];
  const htmlB = deploy.render({ ...appState, site: siteB });
  assert.deepEqual(checkedIds(htmlB), ['srv_agent', 'srv_key', 'srv_agent', 'srv_key']);
  assert.deepEqual(countLabels(htmlB), ['已选择 2 / 3 台服务器', '已选择 2 / 3 台服务器']);
});
