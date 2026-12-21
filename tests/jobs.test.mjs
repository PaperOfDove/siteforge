import test from 'node:test';
import assert from 'node:assert/strict';
import { startJob, getJob, listJobs, jobInfo, jobLine } from '../src/jobs.mjs';

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('任务成功时记录日志与结果', async () => {
  const job = startJob({ type: 'build', title: '测试构建' }, async (j) => {
    jobInfo(j, '第一行');
    await tick(10);
    jobInfo(j, '第二行');
    return { files: 3 };
  });
  await tick(60);
  const detail = getJob(job.id, 0);
  assert.equal(detail.status, 'success');
  assert.equal(detail.result.files, 3);
  assert.equal(detail.logs.length, 2);
  const incremental = getJob(job.id, 1);
  assert.equal(incremental.from, 1);
  assert.equal(incremental.logs.length, 1);
});

test('任务失败时记录错误并调用 onError', async () => {
  let captured = null;
  const job = startJob({
    type: 'deploy-local',
    title: '失败任务',
    meta: { siteId: 'site_x' },
    onError: async (j, error) => { captured = { id: j.id, message: error.message }; },
  }, async () => {
    throw new Error('模拟失败');
  });
  await tick(60);
  const detail = getJob(job.id, 0);
  assert.equal(detail.status, 'error');
  assert.match(detail.error, /模拟失败/);
  assert.equal(captured.id, job.id);
  assert.equal(captured.message, '模拟失败');
  assert.ok(listJobs().some((item) => item.id === job.id));
});

test('同一站点并发任务被 409 拒绝，结束后释放', async () => {
  const first = startJob({ type: 'build', title: '第一个', meta: { siteId: 'site_lock' } }, async () => {
    await tick(40);
    return { ok: true };
  });
  assert.throws(
    () => startJob({ type: 'build', title: '第二个', meta: { siteId: 'site_lock' } }, async () => ({})),
    (err) => err.status === 409 && err.code === 'SITE_BUSY',
  );
  // 其它站点不受影响
  const other = startJob({ type: 'build', title: '其它站点', meta: { siteId: 'site_other' } }, async () => ({}));
  assert.ok(other.id);
  await tick(90);
  assert.equal(getJob(first.id, 0).status, 'success');
  const after = startJob({ type: 'build', title: '释放后', meta: { siteId: 'site_lock' } }, async () => ({}));
  await tick(30);
  assert.equal(getJob(after.id, 0).status, 'success');
});

test('日志超过 5000 行后 seq 游标仍能拿到新行', async () => {
  const job = startJob({ type: 'build', title: '长日志' }, async (j) => {
    for (let i = 1; i <= 5100; i += 1) jobLine(j, 'info', `第 ${i} 行`);
    return { ok: true };
  });
  await tick(30);
  const all = getJob(job.id, 0);
  assert.equal(all.status, 'success');
  assert.equal(all.truncated, true);
  assert.equal(all.total, 5100);
  assert.equal(all.logs.length, 5000);
  assert.equal(all.logs[0].seq, 101);
  const tail = getJob(job.id, 5050);
  assert.equal(tail.from, 5050);
  assert.equal(tail.logs.length, 50);
  assert.equal(tail.logs[0].seq, 5051);
  assert.equal(tail.logs[49].text, '第 5100 行');
});
