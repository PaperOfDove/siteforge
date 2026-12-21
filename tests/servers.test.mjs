import test from 'node:test';
import assert from 'node:assert/strict';

// servers.js 依赖的 api.js 在模块顶层读取页面 meta；Node 环境用最小 document 占位后导入
if (!globalThis.document) globalThis.document = { querySelector: () => null };
const { validateServerForm, buildServerPayload, render } = await import('../public/js/views/servers.js');

const validValues = {
  name: '生产服务器',
  host: '203.0.113.10',
  user: 'deploy',
  port: '22',
  remotePath: '/www/wwwroot/example.com',
  backupKeep: '5',
  url: '',
  hostFingerprint: '',
  authType: 'keyText',
  keyText: '',
};

test('服务器表单校验：合法输入通过（边界值与可选字段）', () => {
  assert.deepEqual(validateServerForm(validValues), { ok: true });

  // 端口边界 1 / 65535、保留份数边界 1 / 20
  assert.deepEqual(validateServerForm({ ...validValues, port: '1', backupKeep: '1' }), { ok: true });
  assert.deepEqual(validateServerForm({ ...validValues, port: '65535', backupKeep: '20' }), { ok: true });
  assert.deepEqual(validateServerForm({ ...validValues, port: 2222, backupKeep: 10 }), { ok: true });

  // 可选字段合法值：站点地址（无协议时后端会补 https://）、主机指纹（兼容整段 ssh-keygen 输出）、合法私钥
  assert.deepEqual(validateServerForm({ ...validValues, url: 'https://blog.example.com' }), { ok: true });
  assert.deepEqual(validateServerForm({ ...validValues, url: 'blog.example.com' }), { ok: true });
  assert.deepEqual(validateServerForm({
    ...validValues,
    hostFingerprint: 'SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCD',
  }), { ok: true });
  assert.deepEqual(validateServerForm({
    ...validValues,
    hostFingerprint: '256 SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCD root@host (ED25519)',
  }), { ok: true });
  assert.deepEqual(validateServerForm({
    ...validValues,
    keyText: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
  }), { ok: true });
  // SSH Agent 不需要私钥
  assert.deepEqual(validateServerForm({ ...validValues, authType: 'agent', keyText: '' }), { ok: true });
});

test('服务器表单校验：必填项缺失给出明确字段与提示', () => {
  assert.deepEqual(validateServerForm({ ...validValues, name: '' }), {
    ok: false, field: 'name', message: '请填写服务器名称',
  });
  assert.deepEqual(validateServerForm({ ...validValues, name: '   ' }), {
    ok: false, field: 'name', message: '请填写服务器名称',
  });
  assert.deepEqual(validateServerForm({ ...validValues, host: '' }), {
    ok: false, field: 'host', message: '请填写服务器地址',
  });
  assert.deepEqual(validateServerForm({ ...validValues, host: 'bad host' }), {
    ok: false, field: 'host', message: '服务器地址不能包含空格',
  });
  assert.deepEqual(validateServerForm({ ...validValues, user: '' }), {
    ok: false, field: 'user', message: '请填写 SSH 用户名',
  });
  assert.equal(validateServerForm({ ...validValues, user: 'deploy user' }).ok, false);
  assert.equal(validateServerForm({ ...validValues, user: 'root;rm -rf /' }).field, 'user');
  assert.deepEqual(validateServerForm({ ...validValues, remotePath: '' }), {
    ok: false, field: 'remotePath', message: '请填写站点根目录',
  });
  assert.deepEqual(validateServerForm({ ...validValues, remotePath: 'relative/path' }), {
    ok: false, field: 'remotePath', message: '站点根目录必须是绝对路径（以 / 开头）',
  });
  assert.equal(validateServerForm({ ...validValues, remotePath: '/www/a\nb' }).ok, false);
});

test('服务器表单校验：端口 1–65535、backupKeep 1–20 约束', () => {
  for (const port of ['0', '65536', '-1', '', '   ', '22.5', 'abc', 'NaN']) {
    const result = validateServerForm({ ...validValues, port });
    assert.equal(result.ok, false, `端口 ${JSON.stringify(port)} 应被拒绝`);
    assert.equal(result.field, 'port');
    assert.match(result.message, /1–65535/);
  }
  for (const backupKeep of ['0', '21', '-1', '', '  ', '2.5', 'abc']) {
    const result = validateServerForm({ ...validValues, backupKeep });
    assert.equal(result.ok, false, `保留份数 ${JSON.stringify(backupKeep)} 应被拒绝`);
    assert.equal(result.field, 'backupKeep');
    assert.match(result.message, /1–20/);
  }
});

test('服务器表单校验：站点地址、主机指纹与私钥格式约束与后端一致', () => {
  assert.equal(validateServerForm({ ...validValues, url: 'http://' }).field, 'url');
  assert.equal(validateServerForm({ ...validValues, url: 'not a url' }).field, 'url');
  assert.equal(validateServerForm({ ...validValues, hostFingerprint: 'random-text' }).field, 'hostFingerprint');
  assert.equal(validateServerForm({ ...validValues, hostFingerprint: 'SHA256:short' }).field, 'hostFingerprint');
  assert.equal(validateServerForm({ ...validValues, keyText: 'not-a-private-key' }).field, 'keyText');
  assert.equal(validateServerForm({ ...validValues, keyText: 'not-a-private-key' }).ok, false);
});

test('服务器卡片：icon-only 按钮与启用开关具备可读 aria-label，并保留原有 title / 行为属性', () => {
  const html = render({
    site: { id: 'site_1' },
    servers: [{
      id: 'srv_1', name: '生产 <主站>', host: '10.0.0.1', port: 22, user: 'deploy',
      authType: 'agent', keyConfigured: true, remotePath: '/var/www/site', enabled: true,
    }],
  });
  const htmlDisabled = render({
    site: { id: 'site_1' },
    servers: [{
      id: 'srv_2', name: '备用节点', host: '10.0.0.2', port: 22, user: 'deploy',
      authType: 'keyText', keyConfigured: false, remotePath: '/var/www/backup', enabled: false,
    }],
  });

  // 编辑 / 备份与回滚 / 停用 / 删除按钮都有 aria-label，名称经过转义
  assert.match(html, /data-action="server\.edit"[^>]*aria-label="编辑服务器：生产 &lt;主站&gt;"/);
  assert.match(html, /data-action="server\.backups"[^>]*aria-label="备份与回滚：生产 &lt;主站&gt;"/);
  assert.match(html, /data-action="server\.toggle"[^>]*aria-label="停用服务器：生产 &lt;主站&gt;"/);
  assert.match(html, /data-action="server\.delete"[^>]*aria-label="删除服务器：生产 &lt;主站&gt;"/);
  // 原有 title 与 data-action 行为属性未回归
  assert.match(html, /data-action="server\.edit"[^>]*title="编辑"/);
  assert.match(html, /data-action="server\.backups"[^>]*title="备份与回滚"/);
  assert.match(html, /data-action="server\.toggle"[^>]*title="停用"/);
  assert.match(html, /data-action="server\.delete"[^>]*title="删除"/);
  assert.match(html, /data-action="server\.test"[^>]*data-id="srv_1"/);

  // 停用状态的服务器：切换按钮提示「启用」
  assert.match(htmlDisabled, /data-action="server\.toggle"[^>]*aria-label="启用服务器：备用节点"/);
  assert.match(htmlDisabled, /title="启用"/);
});

test('服务器保存请求体：字段、数值转换、私钥/清除私钥/启用状态语义保持不回归', () => {
  const formValues = {
    name: '生产服务器', host: '10.0.0.1', user: 'deploy', port: '2222',
    authType: 'keyText', keyPath: '', remotePath: '/www/site', hostFingerprint: '',
    url: 'https://blog.example.com', deployMode: 'rsync', backupKeep: '8',
    postCommand: 'sudo chown -R www:www /www/site', note: '主站', enabled: '1',
  };
  // 新增：port / backupKeep 转为数字；未填私钥时不发送 keyText
  const created = buildServerPayload(formValues, '');
  assert.deepEqual(created, {
    name: '生产服务器', host: '10.0.0.1', port: 2222, user: 'deploy', authType: 'keyText',
    keyPath: '', remotePath: '/www/site', hostFingerprint: '', url: 'https://blog.example.com',
    deployMode: 'rsync', backupKeep: 8, postCommand: 'sudo chown -R www:www /www/site',
    note: '主站', enabled: true,
  });
  assert.equal('keyText' in created, false);
  assert.equal('clearKey' in created, false);

  // 编辑：粘贴新私钥 / 清除已保存私钥 / 停用状态
  const keyText = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----';
  const updated = buildServerPayload({ ...formValues, enabled: '0', clearKey: true }, keyText);
  assert.equal(updated.keyText, keyText);
  assert.equal(updated.clearKey, true);
  assert.equal(updated.enabled, false);
  // 只有空白私钥时不发送 keyText
  assert.equal('keyText' in buildServerPayload(formValues, '   '), false);

  // 空态列表仍提供添加入口
  const emptyHtml = render({ site: { id: 'site_1' }, servers: [] });
  assert.match(emptyHtml, /data-action="server\.add"/);
  assert.match(emptyHtml, /还没有服务器/);
});
