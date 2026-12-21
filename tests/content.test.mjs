import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSaveGate, isSaveShortcut, shouldStartSave,
  postSnapshot, isPostDirty, restorePostSnapshot, createSequenceGate,
} from '../public/js/utils.js';

test('保存守卫：保存进行中重复触发不会发出第二次保存请求，完成后可再次保存', async () => {
  const gate = createSaveGate();
  let requests = 0;
  const save = async () => {
    if (!gate.tryStart()) return;
    requests += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    gate.finish();
  };

  assert.equal(gate.busy, false);
  // 模拟：点击保存 + 立即连按/长按 Ctrl+S，同一时刻触发 3 次
  await Promise.all([save(), save(), save()]);
  assert.equal(requests, 1, '保存进行中时只应发出一次请求');
  assert.equal(gate.busy, false, '完成后必须释放守卫');

  // 完成后允许下一次保存
  await save();
  assert.equal(requests, 2);

  // 请求失败/抛错时也必须释放守卫（调用方在 finally 里 finish）
  const failing = createSaveGate();
  assert.equal(failing.tryStart(), true);
  try {
    await Promise.reject(new Error('network'));
  } catch { /* 保存失败 */ } finally {
    failing.finish();
  }
  assert.equal(failing.busy, false);
  assert.equal(failing.tryStart(), true);
});

test('保存快捷键：仅 Ctrl/Cmd+S 触发，长按 repeat 与保存进行中不触发', () => {
  assert.equal(isSaveShortcut({ ctrlKey: true, key: 's' }), true);
  assert.equal(isSaveShortcut({ ctrlKey: true, key: 'S' }), true);
  assert.equal(isSaveShortcut({ metaKey: true, key: 's' }), true);
  assert.equal(isSaveShortcut({ key: 's' }), false);
  assert.equal(isSaveShortcut({ ctrlKey: true, key: 'a' }), false);
  assert.equal(isSaveShortcut(null), false);

  // 首次按下触发保存
  assert.equal(shouldStartSave({ ctrlKey: true, key: 's' }), true);
  // 长按自动重复不触发（但调用方仍会 preventDefault）
  assert.equal(shouldStartSave({ ctrlKey: true, key: 's', repeat: true }), false);
  // 保存进行中再次按下不触发（即使 repeat 为 false）
  assert.equal(shouldStartSave({ ctrlKey: true, key: 's' }, { saving: true }), false);
  assert.equal(shouldStartSave({ metaKey: true, key: 'S' }, { saving: true }), false);
  // 非快捷键在 saving 状态下也不触发
  assert.equal(shouldStartSave({ key: 's' }, { saving: false }), false);
  assert.equal(shouldStartSave(null), false);
});

test('文章脏检查：新建未输入不算 dirty，编辑后改回初始值恢复为不 dirty', () => {
  const blank = {
    slug: '', originalSlug: '', isNew: true, title: '', description: '', date: '2026-12-16',
    updated: '', tags: [], categories: [], pinned: false, draft: false, cover: '', body: '', dirty: false,
  };
  const baseline = postSnapshot(blank);

  // 新建后未做任何输入：不 dirty，不触发离开/卸载确认
  assert.equal(isPostDirty(blank, baseline), false);
  // 即使 dirty 标记被别的路径写成 true，只要内容与基线一致就仍视为不 dirty
  assert.equal(isPostDirty({ ...blank, dirty: true }, baseline), false);

  // 输入标题 / 正文 / 标签 / 开关后变为 dirty
  assert.equal(isPostDirty({ ...blank, title: '第一篇文章' }, baseline), true);
  assert.equal(isPostDirty({ ...blank, body: '正文' }, baseline), true);
  assert.equal(isPostDirty({ ...blank, tags: ['随笔'] }, baseline), true);
  assert.equal(isPostDirty({ ...blank, pinned: true }, baseline), true);
  assert.equal(isPostDirty({ ...blank, slug: 'hello' }, baseline), true);

  // 编辑后又改回初始值：可视为不 dirty
  assert.equal(isPostDirty({ ...blank, dirty: true }, baseline), false);

  // 已有文章（基线含原字段）同样适用：改回原值即不 dirty
  const existing = {
    slug: 'a', originalSlug: 'a', isNew: false, title: '旧标题', description: '摘要', date: '2026-01-01',
    updated: '', tags: ['旧'], categories: [], pinned: false, draft: true, cover: '/a.png', body: '旧正文', dirty: false,
  };
  const existingBaseline = postSnapshot(existing);
  assert.equal(isPostDirty({ ...existing, title: '新标题' }, existingBaseline), true);
  assert.equal(isPostDirty({ ...existing, title: '新标题', description: '摘要' }, existingBaseline), true);
  assert.equal(isPostDirty({ ...existing, title: '旧标题', tags: ['旧'], draft: true }, existingBaseline), false);
  assert.equal(isPostDirty({ ...existing, draft: false }, existingBaseline), true, '切换草稿状态应视为修改');
});

test('放弃修改：按基线快照还原字段（新文章由视图丢弃，已有文章恢复为上次保存内容）', () => {
  const baselinePost = {
    title: '原题', description: '原摘要', date: '2026-01-01', updated: '', tags: ['a', 'b'],
    categories: ['c'], pinned: false, draft: false, cover: '', slug: 'orig', body: '原正文',
  };
  const baseline = postSnapshot(baselinePost);
  const edited = {
    ...baselinePost, title: '改过', body: '改过正文', tags: ['x'], pinned: true, slug: 'changed',
    baseline, dirty: true,
  };
  assert.equal(isPostDirty(edited), true);
  const restored = restorePostSnapshot(baseline);
  assert.equal(restored.title, '原题');
  assert.equal(restored.body, '原正文');
  assert.deepEqual(restored.tags, ['a', 'b']);
  assert.equal(restored.pinned, false);
  assert.equal(restored.slug, 'orig');
  Object.assign(edited, restored);
  edited.dirty = false;
  assert.equal(isPostDirty(edited), false, '还原基线后不应再残留 dirty');
  // 非法快照安全返回 null
  assert.equal(restorePostSnapshot('not-json'), null);
  assert.equal(restorePostSnapshot(null), null);
});

test('预览竞态：请求序号门只接受最新一次请求，慢响应乱序返回也不会覆盖当前预览', async () => {
  const gate = createSequenceGate();
  let previewHtml = '初始';
  const deferreds = [];
  const requestPreview = () => {
    const seq = gate.next();
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    deferreds.push({ resolve });
    return promise.then((html) => {
      if (gate.isCurrent(seq)) previewHtml = html;
    });
  };

  // 快速连续编辑两次：请求 1（慢）与请求 2（快）都在途
  const first = requestPreview();
  const second = requestPreview();
  deferreds[1].resolve('第二次预览');
  await second;
  assert.equal(previewHtml, '第二次预览');
  // 第一次的慢响应后到：必须被丢弃
  deferreds[0].resolve('第一次过期预览');
  await first;
  assert.equal(previewHtml, '第二次预览', '过期响应不得覆盖当前文章预览');

  // 切换文章时 invalidate：之前发出的请求全部失效
  const stale = requestPreview();
  gate.invalidate();
  deferreds[2].resolve('切换文章前的预览');
  await stale;
  assert.equal(previewHtml, '第二次预览');
});
