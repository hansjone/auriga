import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { inboxFixture } from './inbox-fixture.mjs';
import { decodeRemote } from '../../src/network/remote/protocol.js';

import { createSharedRuntime } from '../../src/shared/runtime.js';
import { createSharedMessageManager } from '../../src/shared/message-manager.js';
import { createMemoryLedgerStore } from '../../src/network/host/store.js';
import { openSharedMessageReceiver } from '../../src/shared/message-receiver.js';
import { remoteTasks } from '../../src/shared/message-remote.js';
import { remoteAction } from '../../src/shared/remote-action.js';
test('成员任务只读、答复、中止分别映射原生权限，禁止跨端本地控制和夹带字段', () => {
  const ids = { sessionId: 's', taskId: 't', roundId: 'r' };
  assert.equal(
    remoteAction({ ...ids, action: 'download', artifactId: '1'.repeat(64) }),
    'session/page',
  );
  assert.equal(
    remoteAction({ ...ids, action: 'steer', text: '补充' }),
    'session/prompt',
  );
  assert.equal(
    remoteAction({ ...ids, action: 'answer', text: '答复', questionId: 'q' }),
    'session/prompt',
  );
  assert.equal(
    remoteAction({ ...ids, action: 'continue', text: '继续' }),
    'session/prompt',
  );
  assert.equal(remoteAction({ ...ids, action: 'cancel' }), 'session/cancel');
  for (const value of [
    { action: 'localCancel', agentId: 'u' },
    { action: 'continue', text: '继续', target: 'aur1:2.41.9' },
    { action: 'steer', text: 'abc', owner: 'u' },
    { action: 'answer', text: 'no' },
    { action: 'download', artifactId: '../private' },
  ])
    assert.throws(() => remoteAction({ ...ids, ...value }));
});

async function open(t) {
  const f = inboxFixture();
  t.after(() => f.close());
  const receiver = await f.openReceiver();
  await receiver.reconcile(true);
  const item = f.delivery();
  f.deliveries.push(item);
  return { f, receiver, item };
}

test('成员会话使用独立发送授权回传本轮最终答复，重拉不再发送', async (t) => {
  const { f, receiver, item } = await open(t);
  const request = decodeRemote(item.message.body);
  await receiver.pull();
  await receiver.observe();
  const session = f.agent.session;
  const events = (await f.ctx.sessionQuery.readSession(session.id)).events;
  const end = {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'completed' } },
  };
  events.push(
    { type: 'turn/start', data: { turn: 1 } },
    {
      type: 'user/message',
      data: {
        source: { kind: 'user', rpcId: item.recipients[0].recipient_id },
      },
    },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'text', text: '草稿' }] },
      },
    },
    { type: 'step/start', data: { turn: 1, step: 2 } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 2,
        message: { content: [{ type: 'text', text: '最终答复' }] },
      },
    },
    end,
  );
  await f.listeners.get('session/event')(session, end);
  await setImmediate();
  await receiver.observe();
  await receiver.pull();
  await receiver.observe();
  const sends = f.events
    .filter((e) => e.operation === 'send')
    .map((e) => e.body);
  assert.deepEqual(
    sends.map((e) => decodeRemote(e.body).kind),
    ['running', 'completed'],
  );
  for (const s of sends) {
    assert.deepEqual(s.target, { realm: '2', node: '63', local: '1' });
    const owner = f.events.find(
      (e) => e.operation === 'beginTask' && e.body.taskId === s.taskId,
    );
    assert.deepEqual(owner.body.scopes, ['message.send']);
    assert.ok(
      f.events.some(
        (e) => e.operation === 'finishTask' && e.body.taskId === s.taskId,
      ),
    );
  }
  assert.deepEqual(
    { ...decodeRemote(sends[1].body) },
    { ...request, kind: 'completed', text: '最终答复' },
  );
  assert.equal(f.active.size, 0);
  assert.equal(f.store.snapshot().remote.rows[0].reported, true);
  assert.equal(f.calls.filter(([name]) => name === 'prompt').length, 1);
});

for (const mode of ['legacy', 'expired', 'spoofed'])
  test('未获本次授权的投递无法委派 ' + mode, async (t) => {
    const { f, receiver, item } = await open(t);
    if (mode === 'legacy')
      item.message.body = { subtype: 'text', text: item.message.body.text };
    if (mode === 'expired')
      item.message.created_at = new Date(f.state.now - 5000).toISOString();
    if (mode === 'spoofed') item.message.body.revision = '2';
    await receiver.pull();
    assert.equal(
      f.calls.some(([name]) => name === 'prompt'),
      false,
    );
    assert.equal(
      f.events.some((e) => e.operation === 'send'),
      false,
    );
    assert.equal(
      f.requests.some((frame) => frame.type === 'execution_admit'),
      false,
    );
  });

test('显式关闭撤销尚未执行的本轮，不会借用旧授权继续回传', async (t) => {
  const { f, receiver } = await open(t);
  await receiver.pull();
  await receiver.observe();
  const [pending] = f.agent.inbox.nextTurn;
  pending.id = 'test-pending';
  let removed;
  f.agent.inbox.remove = (id) => {
    removed = id;
    return true;
  };
  await receiver.fence();
  assert.equal(removed, 'test-pending');
  assert.equal(receiver.remote.version(), undefined);
  await assert.rejects(
    receiver.remote.execute({ action: 'list' }, f.task.execution, () =>
      assert.fail(),
    ),
  );
  assert.deepEqual(
    f.events
      .filter((e) => e.operation === 'send')
      .map((e) => decodeRemote(e.body.body).kind),
    ['running'],
  );
});

test('成员任务面板按会话核权，取消只发控制帧，重开收件不会继承旧结果', async (t) => {
  const f = inboxFixture();
  const runtime = createSharedRuntime({ ...f.ports.options, ports: f.ports });
  const messaging = createSharedMessageManager(f.ctx, {
    runtime,
    ports: f.ports,
    preferenceStore: createMemoryLedgerStore(),
    inboxStore: () => f.store,
  });
  t.after(async () => {
    await messaging.close();
    runtime.close();
    await f.close();
  });
  const { sessionId } = f.binding;
  const list = { action: 'list', sessionId };
  await assert.rejects(remoteTasks(messaging, sessionId, list));
  await messaging.setReceive(f.binding, true);
  await assert.rejects(remoteTasks(messaging, 'another-session', list));
  const remote = await messaging.remoteFor(sessionId);
  const task = await remote.execute(
    { target: 'aur1:2.41.9', body: { subtype: 'text', text: '检查版本' } },
    { ...f.task.execution, callId: 'desktop-command' },
    async () => ({ status: 'platform_stored' }),
  );
  const result = await remoteTasks(messaging, sessionId, list);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].taskId, task.taskId);
  assert.equal(result.tasks[0].status, 'waiting');
  await remote.accept({
    sessionId,
    requestId: 'test-complete',
    from: 'aur1:2.41.9',
    receiving: remote.version(),
    event: {
      kind: 'completed',
      taskId: task.taskId,
      roundId: task.roundId,
      text: '已完成',
    },
  });
  const follow = {
    action: 'continue',
    sessionId,
    taskId: task.taskId,
    roundId: task.roundId,
    text: '继续核实',
  };
  const continued = await remoteTasks(messaging, sessionId, follow);
  assert.equal(continued.tasks.length, 2);
  assert.equal(continued.tasks[1].taskId, task.taskId);
  assert.equal(continued.tasks[1].status, 'waiting');
  await assert.rejects(remoteTasks(messaging, sessionId, follow));
  const cancel = {
    action: 'cancel',
    sessionId,
    taskId: task.taskId,
    roundId: continued.tasks[1].roundId,
  };
  await assert.rejects(
    remoteTasks(messaging, sessionId, { ...cancel, roundId: 'not-mine' }),
  );
  const stopped = await remoteTasks(messaging, sessionId, cancel);
  assert.equal(stopped.tasks[1].status, 'stopping');
  const sends = f.events.filter((e) => e.operation === 'send');
  assert.deepEqual(
    sends.map((s) => decodeRemote(s.body.body).kind),
    ['request', 'cancel'],
  );
  await messaging.setReceive(f.binding, false);
  await assert.rejects(remoteTasks(messaging, sessionId, list));
  await messaging.setReceive(f.binding, true);
  assert.deepEqual((await remoteTasks(messaging, sessionId, list)).tasks, []);
  await assert.rejects(remoteTasks(messaging, sessionId, cancel));
});

test('重开成员会话仍保留原协作归属，禁止其他任务接管上下文', async (t) => {
  const { f, receiver } = await open(t);
  await receiver.pull();
  await receiver.observe();
  await receiver.close();
  const replacement = await f.ports.openMessageInbox(f.binding);
  const other = await openSharedMessageReceiver(f.ctx, {
    scope: replacement,
    store: f.store,
    isEnabled: () => true,
    getRevision: () => 'second-grant',
    consentSince: () => f.state.now - 1000,
  });

  try {
    f.deliveries.push(f.delivery());
    await other.pull();
    assert.equal(f.calls.filter(([name]) => name === 'prompt').length, 1);
    assert.ok(other.failures().length);
  } finally {
    await other.close();
  }
});
test('摘要和单任务详情限定只读权限及精确参数', () => {
  const input = {
    action: 'detail',
    sessionId: 's',
    side: 'parent',
    taskId: 't',
  };
  assert.equal(remoteAction(input), 'session/page');
  assert.equal(remoteAction({ ...input, side: 'worker' }), 'session/page');
  assert.equal(
    remoteAction({ action: 'summary', sessionId: 's' }),
    'session/page',
  );
  for (const bad of [
    { side: 'other' },
    { taskId: '' },
    { owner: 'other' },
    { action: 'summary' },
  ])
    assert.throws(() => remoteAction({ ...input, ...bad }));
});
