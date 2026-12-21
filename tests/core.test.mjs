import test from 'node:test';
import assert from 'node:assert/strict';
import { pickRunningJob, createDeviceFlowPoller } from '../public/js/utils.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createFakeScheduler() {
  let nextId = 1;
  const timers = new Map();
  return {
    schedule(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    cancel(id) { timers.delete(id); },
    get pending() { return [...timers.values()].map((timer) => timer.ms); },
    get count() { return timers.size; },
    nextId() { return timers.keys().next().value; },
    fire(id) {
      const timer = timers.get(id);
      if (!timer) throw new Error(`timer ${id} not found`);
      timers.delete(id);
      timer.fn();
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setupPoller(options = {}) {
  const scheduler = createFakeScheduler();
  const statuses = [];
  const requests = [];
  const authorized = [];
  const poller = createDeviceFlowPoller({
    request: () => {
      const deferred = createDeferred();
      requests.push(deferred);
      return deferred.promise;
    },
    onStatus: (status, info) => statuses.push({ status, info }),
    onAuthorized: (response) => authorized.push(response),
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    ...options,
  });
  return { scheduler, statuses, requests, authorized, poller };
}

test('任务恢复选择：只恢复运行中任务，优先当前站点，忽略已完成/失败/取消的任务', () => {
  const finished = [
    { id: 'job_ok', status: 'success', siteId: 'site_a' },
    { id: 'job_err', status: 'error', siteId: 'site_a' },
    { id: 'job_cancel', status: 'canceled', siteId: 'site_a' },
  ];
  assert.equal(pickRunningJob(finished, 'site_a'), null, '已完成/失败/取消的任务不得恢复跟踪');
  assert.equal(pickRunningJob([], 'site_a'), null);
  assert.equal(pickRunningJob(null, 'site_a'), null);

  const mixed = [
    { id: 'job_old_ok', status: 'success', siteId: 'site_b' },
    { id: 'job_new_b', status: 'running', siteId: 'site_b' },
    { id: 'job_a', status: 'running', siteId: 'site_a' },
  ];
  assert.equal(pickRunningJob(mixed, 'site_a').id, 'job_a', '当前站点的运行中任务优先，保持忙碌状态一致');
  assert.equal(pickRunningJob(mixed, 'site_c').id, 'job_new_b', '当前站点没有运行任务时取最新一条运行中任务');
  assert.equal(pickRunningJob(mixed, '').id, 'job_new_b');
  assert.equal(pickRunningJob(mixed, 'site_b').id, 'job_new_b');
});

test('设备码轮询：初始延迟、pending 续约与 slow_down 增大间隔后重建唯一计时器', async () => {
  const { scheduler, statuses, requests, poller } = setupPoller();
  poller.start(5);
  assert.deepEqual(scheduler.pending, [1200], '开始后只应有一个初始轮询计时器');
  assert.equal(requests.length, 0, '初始延迟前不应发起请求');

  scheduler.fire(scheduler.nextId());
  assert.equal(requests.length, 1, '计时器触发后只发一次轮询请求');
  assert.equal(scheduler.count, 0, '请求在途时不应叠加新的定时器');
  requests[0].resolve({ status: 'pending' });
  await flush();
  assert.deepEqual(scheduler.pending, [5000]);
  assert.equal(statuses.at(-1).status, 'pending');

  scheduler.fire(scheduler.nextId());
  requests[1].resolve({ status: 'slow_down' });
  await flush();
  assert.equal(poller.intervalSec, 8);
  assert.deepEqual(scheduler.pending, [8000], 'slow_down 后只保留一个按新间隔重建的计时器');
  assert.equal(statuses.at(-1).status, 'slow_down');

  scheduler.fire(scheduler.nextId());
  requests[2].resolve({ status: 'slow_down' });
  await flush();
  assert.equal(poller.intervalSec, 11);
  assert.deepEqual(scheduler.pending, [11000]);

  // 最小间隔 5 秒；合法的更大间隔按原值采用
  const minCase = setupPoller();
  minCase.poller.start(2);
  assert.equal(minCase.poller.intervalSec, 5);
  minCase.poller.stop();
  minCase.poller.start(12);
  assert.equal(minCase.poller.intervalSec, 12);
});

test('设备码轮询：expired / denied 停止并清理定时器，authorized 只回调一次且不再轮询', async () => {
  for (const terminal of ['expired', 'denied']) {
    const { scheduler, statuses, requests, poller } = setupPoller();
    poller.start(5);
    scheduler.fire(scheduler.nextId());
    requests[0].resolve({ status: terminal });
    await flush();
    assert.equal(scheduler.count, 0, `${terminal} 后不得残留定时器`);
    assert.equal(poller.active, false);
    assert.equal(statuses.at(-1).status, terminal);
    assert.equal(requests.length, 1, `${terminal} 后不得再发起轮询`);
  }

  const auth = setupPoller();
  auth.poller.start(7);
  auth.scheduler.fire(auth.scheduler.nextId());
  auth.requests[0].resolve({ status: 'authorized', github: { login: 'octocat' } });
  await flush();
  assert.equal(auth.authorized.length, 1);
  assert.equal(auth.authorized[0].github.login, 'octocat');
  assert.equal(auth.scheduler.count, 0);
  assert.equal(auth.poller.active, false);
  assert.equal(auth.requests.length, 1, '授权成功后不得继续轮询');
});

test('设备码轮询：重复开始/关闭清理旧定时器并丢弃迟到响应，不产生额外轮询', async () => {
  const { scheduler, statuses, requests, authorized, poller } = setupPoller();
  poller.start(5);
  const firstTimer = scheduler.nextId();
  // 流程进行中重复开始：旧计时器必须被取消，只保留新计时器
  poller.start(5);
  assert.equal(scheduler.count, 1);
  assert.notEqual(scheduler.nextId(), firstTimer, '旧计时器应已被取消');

  // 请求在途时 stop（模拟弹窗关闭）：迟到响应必须被丢弃且不再调度
  scheduler.fire(scheduler.nextId());
  assert.equal(requests.length, 1);
  poller.stop();
  requests[0].resolve({ status: 'pending' });
  await flush();
  assert.equal(scheduler.count, 0, 'stop 后不得再调度');
  assert.equal(requests.length, 1, 'stop 后不得再发起请求');
  assert.equal(statuses.length, 0, 'stop 后迟到的响应不得派发状态');

  // 重新获取登录码（start）时旧流程的迟到 authorized 不能生效
  poller.start(5);
  scheduler.fire(scheduler.nextId());
  assert.equal(requests.length, 2);
  const staleRequest = requests[1];
  poller.start(6);
  assert.equal(scheduler.count, 1, '重启后只保留新流程的一个计时器');
  staleRequest.resolve({ status: 'authorized' });
  await flush();
  assert.equal(authorized.length, 0, '旧流程的授权响应不得生效');
  assert.deepEqual(scheduler.pending, [1200]);

  scheduler.fire(scheduler.nextId());
  assert.equal(requests.length, 3);
  requests[2].resolve({ status: 'pending' });
  await flush();
  assert.deepEqual(scheduler.pending, [6000], '新流程按新间隔继续轮询');
});

test('设备码轮询：网络/服务错误提示后按当前间隔重试，不叠加定时器', async () => {
  const { scheduler, statuses, requests, poller } = setupPoller();
  poller.start(5);
  scheduler.fire(scheduler.nextId());
  requests[0].reject(new Error('网络中断'));
  await flush();
  assert.equal(statuses.at(-1).status, 'error');
  assert.equal(statuses.at(-1).info.message, '网络中断');
  assert.deepEqual(scheduler.pending, [5000], '出错后继续轮询但只保留一个定时器');
  scheduler.fire(scheduler.nextId());
  assert.equal(requests.length, 2);
});
