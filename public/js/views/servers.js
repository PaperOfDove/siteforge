import { icon } from '../icons.js';
import { api } from '../api.js';
import { state, refreshBootstrap, requestRerender, watchJob } from '../core.js';
import { toast, openDrawer, openModal, confirmDialog, copyWithToast, setButtonLoading, formValues } from '../ui.js';
import {
  esc, formatDate, timeAgo, statusLabel, formatBytes,
} from '../utils.js';

const serverState = {
  testResults: {},
  testing: {},
  siteId: null,
};

function serverCard(server) {
  const test = serverState.testResults[server.id];
  const isTesting = serverState.testing[server.id];
  return `
    <article class="server-card ${server.enabled ? '' : 'disabled'}">
      <div class="server-card-head">
        <div style="min-width:0">
          <div class="server-name">
            <span class="dot ${server.enabled ? (test?.ok ? 'ok' : 'accent') : ''}"></span>
            ${esc(server.name)}
            ${server.enabled ? '' : '<span class="chip">已停用</span>'}
          </div>
          <div class="server-addr">${esc(server.user)}@${esc(server.host)}:${server.port}</div>
        </div>
        <button type="button" class="icon-btn" data-action="server.edit" data-id="${esc(server.id)}" title="编辑" aria-label="编辑服务器：${esc(server.name)}">${icon('edit', 15)}</button>
      </div>

      <div class="server-kv">
        <div class="server-kv-row">${icon('folder', 13)}<span>${esc(server.remotePath)}</span></div>
        <div class="server-kv-row">${icon('key', 13)}<span>${esc(authLabel(server))}</span></div>
        ${server.url ? `<div class="server-kv-row">${icon('globe', 13)}<span>${esc(server.url)}</span></div>` : ''}
        ${server.note ? `<div class="server-kv-row">${icon('info', 13)}<span>${esc(server.note)}</span></div>` : ''}
      </div>

      ${test ? `
        <div class="test-result ${test.ok ? 'ok' : 'fail'}">
          <div class="row between">
            <strong>${test.ok ? '连接正常' : '连接失败'}</strong>
            <span class="faint tiny">${test.ok ? test.latency + 'ms' : ''}</span>
          </div>
          ${test.ok ? `<div class="test-grid">
            <div class="test-kv"><span>系统</span><span>${esc(test.os || '—')}</span></div>
            <div class="test-kv"><span>用户</span><span>${esc(test.user || '—')}</span></div>
            <div class="test-kv"><span>目录</span><span>${test.targetState === 'dir' ? '存在' : test.targetState === 'missing' ? '不存在' : '是文件'}</span></div>
            <div class="test-kv"><span>可写</span><span>${test.writable ? '是' : '否'}</span></div>
            <div class="test-kv"><span>rsync</span><span>${test.rsync ? '已安装' : '未安装（用 cp）'}</span></div>
            <div class="test-kv"><span>磁盘</span><span>${test.disk ? test.disk.freeLabel + ' 可用' : '—'}</span></div>
          </div>` : `<div class="small" style="color:var(--danger)">${esc(test.error || '未知错误')}</div>`}
        </div>` : ''}

      <div class="server-foot">
        <div class="server-status">
          <span class="dot ${server.lastDeployStatus === 'success' ? 'ok' : server.lastDeployStatus === 'failed' ? 'danger' : ''}"></span>
          ${server.lastDeployAt ? `上次部署 ${esc(timeAgo(server.lastDeployAt))}` : '还没有部署记录'}
        </div>
        <div class="row" style="gap:4px">
          <button type="button" class="btn btn-sm" data-action="server.test" data-id="${esc(server.id)}" ${isTesting ? 'disabled' : ''}>
            ${isTesting ? '<span class="spinner"></span>' : icon('wifi', 12)} 测试
          </button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="server.backups" data-id="${esc(server.id)}" title="备份与回滚" aria-label="备份与回滚：${esc(server.name)}">${icon('rotate', 13)}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="server.toggle" data-id="${esc(server.id)}" title="${server.enabled ? '停用' : '启用'}" aria-label="${server.enabled ? '停用' : '启用'}服务器：${esc(server.name)}">${icon(server.enabled ? 'pause' : 'play', 13)}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="server.delete" data-id="${esc(server.id)}" title="删除" aria-label="删除服务器：${esc(server.name)}">${icon('trash', 13)}</button>
        </div>
      </div>
    </article>`;
}

function authLabel(server) {
  if (server.authType === 'agent') return 'SSH Agent / 默认密钥';
  if (server.authType === 'keyFile') return server.keyPath || '密钥文件（未设置）';
  return server.keyConfigured ? '已保存私钥内容' : '私钥内容（未设置）';
}

/**
 * 服务器表单校验（保存/编辑前调用，与 server.mjs 的 serverPayload 约束保持一致）。
 * 返回 { ok: true } 或 { ok: false, field, message }；field 用于把焦点移回对应输入框。
 */
export function validateServerForm(values = {}) {
  const name = String(values.name ?? '').trim();
  if (!name) return { ok: false, field: 'name', message: '请填写服务器名称' };

  const host = String(values.host ?? '').trim();
  if (!host) return { ok: false, field: 'host', message: '请填写服务器地址' };
  if (/\s/.test(host)) return { ok: false, field: 'host', message: '服务器地址不能包含空格' };

  const user = String(values.user ?? '').trim();
  if (!user) return { ok: false, field: 'user', message: '请填写 SSH 用户名' };
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(user)) {
    return { ok: false, field: 'user', message: 'SSH 用户名格式不合法（仅支持字母、数字、点、下划线与连字符）' };
  }

  const portRaw = String(values.port ?? '').trim();
  const port = Number(portRaw);
  if (!portRaw || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, field: 'port', message: 'SSH 端口需为 1–65535 之间的整数' };
  }

  const remotePath = String(values.remotePath ?? '').trim();
  if (!remotePath) return { ok: false, field: 'remotePath', message: '请填写站点根目录' };
  if (!remotePath.startsWith('/')) {
    return { ok: false, field: 'remotePath', message: '站点根目录必须是绝对路径（以 / 开头）' };
  }
  if (/[\r\n]/.test(remotePath)) return { ok: false, field: 'remotePath', message: '站点根目录不能包含换行' };

  const keepRaw = String(values.backupKeep ?? '').trim();
  const backupKeep = Number(keepRaw);
  if (!keepRaw || !Number.isInteger(backupKeep) || backupKeep < 1 || backupKeep > 20) {
    return { ok: false, field: 'backupKeep', message: '备份保留份数需为 1–20 之间的整数' };
  }

  const url = String(values.url ?? '').trim();
  if (url) {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    let valid = false;
    try { new URL(normalized); valid = true; } catch { valid = false; }
    if (!valid || /\s/.test(url)) {
      return { ok: false, field: 'url', message: '站点地址格式不合法（例如 https://blog.example.com）' };
    }
  }

  const fingerprint = String(values.hostFingerprint ?? '').trim();
  if (fingerprint) {
    const match = fingerprint.match(/SHA256:[A-Za-z0-9+/=]+/);
    if (!match || !/^SHA256:[A-Za-z0-9+/=]{10,}$/.test(match[0])) {
      return { ok: false, field: 'hostFingerprint', message: '主机指纹格式不合法（应为 ssh-keygen -lf 输出中的 SHA256:… 文本）' };
    }
  }

  const keyText = String(values.keyText ?? '').trim();
  if (keyText && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyText)) {
    return { ok: false, field: 'keyText', message: '私钥格式不正确（需包含 BEGIN PRIVATE KEY 行）' };
  }

  return { ok: true };
}

/** 校验通过后组装保存/编辑服务器的请求体（保持既有字段、数值转换与默认语义） */
export function buildServerPayload(values = {}, keyText = '') {
  const payload = {
    name: values.name,
    host: values.host,
    port: Number(values.port),
    user: values.user,
    authType: values.authType,
    keyPath: values.keyPath,
    remotePath: values.remotePath,
    hostFingerprint: values.hostFingerprint,
    url: values.url,
    deployMode: values.deployMode,
    backupKeep: Number(values.backupKeep),
    postCommand: values.postCommand,
    note: values.note,
    enabled: values.enabled !== '0',
  };
  const key = String(keyText ?? '').trim();
  if (key) payload.keyText = key;
  if (values.clearKey === true) payload.clearKey = true;
  return payload;
}

export function render(appState) {
  if (serverState.siteId && serverState.siteId !== appState.site?.id) {
    serverState.testResults = {};
    serverState.siteId = appState.site?.id || null;
  }
  serverState.siteId = appState.site?.id || null;
  const servers = appState.servers || [];

  return `
    <div class="deploy-hero">
      <div>
        <h2>服务器</h2>
        <p>管理用于 SSH 部署的服务器。所有私钥只保存在本机；Actions 部署会把私钥加密后写入对应仓库的 Secrets。</p>
      </div>
      <button type="button" class="btn btn-primary" data-action="server.add">${icon('plus', 15)} 添加服务器</button>
    </div>

    <div class="info-banner" style="margin-bottom:18px">
      ${icon('shield', 16)}
      <div><strong>服务器准备清单：</strong>安全组放行 SSH 端口；部署用户对站点根目录有写权限（sudo chown -R 用户:用户 站点目录）；Nginx 已配置 <span class="mono">try_files $uri $uri/ $uri/index.html</span> 与 <span class="mono">error_page 404 /404.html</span>。</div>
    </div>

    ${servers.length ? `<div class="servers-grid">${servers.map(serverCard).join('')}</div>` : `
      <div class="empty">
        <div class="empty-icon">${icon('server', 24)}</div>
        <h3>还没有服务器</h3>
        <p>添加一台 Linux 服务器，就能把构建产物通过 SSH 直接部署上去。支持多台服务器同时发布与版本回滚。</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-action="server.add">${icon('plus', 14)} 添加服务器</button>
        </div>
      </div>`}`;
}

function openServerForm(server = null) {
  const isEdit = Boolean(server);
  const authType = server?.authType || 'keyText';
  const body = `
    <form id="server-form" class="col" style="gap:16px">
      <input type="hidden" name="authType" value="${esc(authType)}">
      <div class="field-row">
        <div class="field">
          <label for="srv-name">名称</label>
          <input class="input" id="srv-name" name="name" value="${esc(server?.name || '')}" placeholder="例如：生产服务器" required>
        </div>
        <div class="field">
          <label for="srv-enabled">启用状态</label>
          <input type="hidden" name="enabled" value="${server?.enabled === false ? '0' : '1'}">
          <button type="button" class="switch ${server?.enabled === false ? '' : 'on'}" data-enabled-switch role="switch" aria-checked="${server?.enabled === false ? 'false' : 'true'}" aria-label="启用该服务器"></button>
          <span class="field-hint">停用后不会出现在部署目标中。</span>
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="srv-host">服务器地址</label>
          <input class="input mono" id="srv-host" name="host" value="${esc(server?.host || '')}" placeholder="203.0.113.10 或 example.com" required autocomplete="off" spellcheck="false">
        </div>
        <div class="field" style="max-width:110px">
          <label for="srv-port">SSH 端口</label>
          <input class="input mono" id="srv-port" name="port" type="number" min="1" max="65535" value="${server?.port || 22}">
        </div>
      </div>
      <div class="field">
        <label for="srv-user">SSH 用户名</label>
        <input class="input mono" id="srv-user" name="user" value="${esc(server?.user || '')}" placeholder="ubuntu / root / deploy" required autocomplete="off" spellcheck="false">
      </div>

      <div class="field">
        <label>认证方式</label>
        <div class="segmented" data-auth-tabs>
          <button type="button" class="${authType === 'keyText' ? 'active' : ''}" data-auth="keyText">粘贴私钥</button>
          <button type="button" class="${authType === 'keyFile' ? 'active' : ''}" data-auth="keyFile">密钥文件</button>
          <button type="button" class="${authType === 'agent' ? 'active' : ''}" data-auth="agent">SSH Agent</button>
        </div>
      </div>

      <div data-auth-panel="keyText">
        <div class="field">
          <label for="srv-key">私钥内容</label>
          <textarea class="textarea mono" id="srv-key" rows="6" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;…&#10;-----END OPENSSH PRIVATE KEY-----" spellcheck="false"></textarea>
          <div class="field-hint">
            ${isEdit && server.keyConfigured ? '已保存过私钥：留空表示保持不变；粘贴新内容会覆盖。' : '推荐使用专用于部署的 ed25519 密钥（无密码），公钥追加到服务器 ~/.ssh/authorized_keys。'}
            私钥只保存在本机数据目录。
          </div>
          ${isEdit && server.keyConfigured ? `
            <label class="check" style="margin-top:6px">
              <input type="checkbox" name="clearKey" value="1"> 清除已保存的私钥
            </label>` : ''}
        </div>
      </div>

      <div data-auth-panel="keyFile">
        <div class="field">
          <label for="srv-keypath">私钥文件路径</label>
          <input class="input mono" id="srv-keypath" name="keyPath" value="${esc(server?.keyPath || '')}" placeholder="C:\\Users\\you\\.ssh\\id_ed25519" spellcheck="false">
          <div class="field-hint">使用本机已有的密钥文件；Actions 部署需要读取该文件内容写入 Secrets。</div>
        </div>
      </div>

      <div data-auth-panel="agent">
        <div class="info-banner">${icon('info', 16)}<div>使用系统 SSH Agent 中已加载的密钥（或 SSH 默认密钥）。适合本地部署；Actions 部署不能使用 Agent，请改用私钥内容。</div></div>
      </div>

      <div class="field">
        <label for="srv-path">站点根目录</label>
        <input class="input mono" id="srv-path" name="remotePath" value="${esc(server?.remotePath || '')}" placeholder="/www/wwwroot/example.com" required spellcheck="false">
        <div class="field-hint">Nginx 站点的根目录。部署会用构建产物替换该目录内容，并在服务器上保留最近 5 次备份。</div>
      </div>
      <div class="field">
        <label for="srv-url">站点地址（可选）</label>
        <input class="input mono" id="srv-url" name="url" value="${esc(server?.url || '')}" placeholder="https://blog.example.com" spellcheck="false">
        <div class="field-hint">部署完成后会请求这个地址检查是否返回 2xx/3xx。</div>
      </div>
      <div class="field">
        <label for="srv-fingerprint">主机指纹（可选，推荐）</label>
        <input class="input mono" id="srv-fingerprint" name="hostFingerprint" value="${esc(server?.hostFingerprint || '')}" placeholder="SHA256:xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" spellcheck="false" autocomplete="off">
        <div class="field-hint">服务器公钥指纹，用于 Actions 部署校验主机身份（本地部署用 known_hosts 校验）。在服务器执行 <span class="mono">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}'</span> 获取。</div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="srv-mode">同步方式</label>
          <select class="select" id="srv-mode" name="deployMode">
            <option value="rsync" ${server?.deployMode !== 'copy' ? 'selected' : ''}>优先 rsync（推荐）</option>
            <option value="copy" ${server?.deployMode === 'copy' ? 'selected' : ''}>始终用 cp 覆盖</option>
          </select>
        </div>
        <div class="field">
          <label for="srv-keep">备份保留份数</label>
          <input class="input mono" id="srv-keep" name="backupKeep" type="number" min="1" max="20" value="${server?.backupKeep || 5}">
        </div>
      </div>
      <div class="field">
        <label for="srv-post">部署后命令（可选）</label>
        <textarea class="textarea mono" id="srv-post" name="postCommand" rows="2" placeholder="例如：sudo chown -R www:www /www/wwwroot/example.com" spellcheck="false">${esc(server?.postCommand || '')}</textarea>
        <div class="field-hint">在同步完成后于服务器上执行，可用于修权限或重载服务。</div>
      </div>
      <div class="field">
        <label for="srv-note">备注</label>
        <input class="input" id="srv-note" name="note" value="${esc(server?.note || '')}" placeholder="例如：主站 / 备用节点">
      </div>
    </form>`;

  const drawer = openDrawer({
    title: isEdit ? '编辑服务器' : '添加服务器',
    subtitle: 'SSH 部署目标',
    body,
    footer: `<button type="button" class="btn" data-close>取消</button>
             <button type="button" class="btn btn-primary" data-save>${icon('save', 14)} 保存服务器</button>`,
    onMount(el, close) {
      const form = el.querySelector('#server-form');
      const authInput = form.querySelector('input[name="authType"]');
      const panels = el.querySelectorAll('[data-auth-panel]');
      const tabs = el.querySelectorAll('[data-auth]');
      const applyAuth = (value) => {
        authInput.value = value;
        tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.auth === value));
        panels.forEach((panel) => { panel.hidden = panel.dataset.authPanel !== value; });
      };
      tabs.forEach((tab) => tab.addEventListener('click', () => applyAuth(tab.dataset.auth)));
      applyAuth(authType);

      const switchEl = el.querySelector('[data-enabled-switch]');
      const enabledInput = form.querySelector('input[name="enabled"]');
      switchEl?.addEventListener('click', () => {
        const next = switchEl.classList.contains('on') ? '0' : '1';
        enabledInput.value = next;
        switchEl.classList.toggle('on', next === '1');
        switchEl.setAttribute('aria-checked', String(next === '1'));
      });

      el.querySelector('[data-save]').addEventListener('click', async () => {
        const values = formValues(form);
        const button = el.querySelector('[data-save]');
        const keyText = el.querySelector('#srv-key')?.value.trim() || '';
        const validation = validateServerForm({ ...values, keyText });
        if (!validation.ok) {
          toast(validation.message, { type: 'warn' });
          const target = validation.field === 'keyText'
            ? el.querySelector('#srv-key')
            : form.querySelector(`[name="${validation.field}"]`);
          target?.focus?.();
          return;
        }
        const payload = buildServerPayload(values, keyText);
        setButtonLoading(button, true, '保存中…');
        try {
          if (isEdit) await api.patch(`/api/servers/${encodeURIComponent(server.id)}`, payload);
          else await api.post('/api/servers', payload);
          const keyBox = el.querySelector('#srv-key');
          if (keyBox) keyBox.value = '';   // 保存成功后立即清空私钥明文，避免滞留在 DOM
          await refreshBootstrap({ silent: true });
          close();
          toast(isEdit ? '服务器已更新' : '服务器已添加', { type: 'ok' });
          requestRerender();
        } catch (error) {
          toast(error.message, { type: 'error', duration: 7000 });
        } finally {
          setButtonLoading(button, false);
        }
      });
    },
  });
  return drawer;
}

async function testServer(id, button) {
  serverState.testing[id] = true;
  if (button) setButtonLoading(button, true, '连接中…');
  try {
    const response = await api.post(`/api/servers/${encodeURIComponent(id)}/test`, {});
    serverState.testResults[id] = response.result;
    toast(response.ok ? '连接成功' : (response.result?.error || '连接失败'), { type: response.ok ? 'ok' : 'error', duration: 5000 });
  } catch (error) {
    serverState.testResults[id] = { ok: false, error: error.message };
    toast(error.message, { type: 'error' });
  } finally {
    serverState.testing[id] = false;
    requestRerender();
  }
}

async function openBackups(server) {
  if (!state.site) { toast('请先选择站点', { type: 'warn' }); return; }
  let backups = [];
  try {
    const response = await api.get(`/api/servers/${encodeURIComponent(server.id)}/backups?siteId=${encodeURIComponent(state.site.id)}`);
    backups = response.backups || [];
  } catch (error) {
    toast(error.message, { type: 'error' });
    return;
  }
  openModal({
    title: `${server.name} · 备份与回滚`,
    subtitle: `服务器目录 ${server.remotePath}`,
    body: backups.length ? `<div class="col" style="gap:8px">
      ${backups.map((name, index) => `
        <div class="server-select" style="cursor:default">
          <span class="site-switcher-mark">${icon('clock', 15)}</span>
          <div class="server-select-main">
            <div class="server-select-name mono">${esc(name)}</div>
            <div class="server-select-meta">${index === 0 ? '最近一次部署前备份' : '历史备份'}</div>
          </div>
          <button type="button" class="btn btn-sm" data-rollback="${esc(name)}">回滚到这里</button>
        </div>`).join('')}
    </div>` : `<div class="empty"><div class="empty-icon">${icon('rotate', 22)}</div><h3>还没有可用备份</h3><p>每次通过 SiteForge 部署时，服务器会保留最近几次的备份。</p></div>`,
    footer: `<button type="button" class="btn" data-close>关闭</button>`,
    onMount(el, close) {
      el.querySelectorAll('[data-rollback]').forEach((button) => button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '回滚站点',
          message: `将把 ${server.name} 的站点目录恢复到备份 ${button.dataset.rollback}。回滚会覆盖当前线上文件。`,
          confirmText: '确认回滚',
          danger: true,
        });
        if (!ok) return;
        close();
        try {
          const response = await api.post(`/api/servers/${encodeURIComponent(server.id)}/rollback`, {
            siteId: state.site.id,
            backup: button.dataset.rollback,
          });
          watchJob(response.jobId, { label: `回滚 ${server.name}` });
          toast('回滚任务已开始', { type: 'info' });
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      }));
    },
  });
}

export function bind() {}

export const actions = {
  'server.add': () => openServerForm(),
  'server.edit': (el) => {
    const server = state.servers.find((item) => item.id === el.dataset.id);
    if (server) openServerForm(server);
  },
  'server.test': (el) => testServer(el.dataset.id, el),
  'server.delete': async (el) => {
    const server = state.servers.find((item) => item.id === el.dataset.id);
    if (!server) return;
    const ok = await confirmDialog({
      title: '删除服务器',
      message: `确定删除「${server.name}」吗？只会移除本机记录，不会操作远程服务器文件。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/servers/${encodeURIComponent(server.id)}`);
      await refreshBootstrap({ silent: true });
      toast('服务器已删除', { type: 'ok' });
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  },
  'server.toggle': async (el) => {
    const server = state.servers.find((item) => item.id === el.dataset.id);
    if (!server) return;
    try {
      await api.patch(`/api/servers/${encodeURIComponent(server.id)}`, { enabled: !server.enabled });
      await refreshBootstrap({ silent: true });
      requestRerender();
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  },
  'server.backups': (el) => {
    const server = state.servers.find((item) => item.id === el.dataset.id);
    if (server) openBackups(server);
  },
};
