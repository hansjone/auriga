/* global structuredClone */
import { Buffer } from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import validate from '../../src/generated/network/validate-input.js';
import { workflow } from '../../src/network/tools/agent-workflow.js';
import { createRemoteManager } from '../../src/network/remote/manager.js';
import {
  decodeRemote,
  encodeRemote,
} from '../../src/network/remote/protocol.js';

const target = 'aur1:1.2.0';
const msg = (text = '查版本') => ({ body: { subtype: 'text', text } });
function fixture(t, opts = {}) {
  let nextId = 0;
  const calls = [],
    activations = [],
    watches = [],
    interrupts = [];
  const db = opts.db ?? { rows: [] };
  const options = {
    read: async () => db.rows,
    write: async (rows) => {
      db.rows = structuredClone(rows);
    },
    current() {},
    enabled: async () => true,
    native: {
      async start(input) {
        const result = input.run();
        activations.push({ ...input, result });
        return { result };
      },
      async watch(args) {
        const p = Promise.withResolvers();
        watches.push({ ...p, args });
        return p.promise;
      },
      async interrupt(args) {
        interrupts.push(args);
        return true;
      },
    },
    async send(input) {
      const event = decodeRemote(input.body);
      assert.ok(event);
      const address =
        input.target === target ? 'aur1:1.2.' + ++nextId : input.target;
      await input.pin?.(address, 't');
      calls.push({ ...input, event, address });
      return { target: address, thread: 't' };
    },
    ...opts,
  };
  const manager = createRemoteManager(options);
  t.after(() => manager.dispose());
  return {
    manager,
    native: options.native,
    db,
    calls,
    activations,
    watches,
    interrupts,
    invoke: (input, callId = randomUUID(), sessionId = 'p') =>
      manager.execute(input, { callId }, sessionId),
  };
}
function delivery(call, kind = 'completed', text = '版本 1') {
  return {
    sessionId: 'p',
    requestId: randomUUID(),
    from: call.address,
    event: {
      kind,
      taskId: call.event.taskId,
      roundId: call.event.roundId,
      ...(kind === 'completed' ? { text } : {}),
    },
  };
}
test('远程信封符合既有协议，拒绝伪装正文、未知版本、超限及多余字段', () => {
  const e = {
    kind: 'request',
    taskId: randomUUID(),
    roundId: randomUUID(),
    text: '查询',
  };
  const body = encodeRemote(e);
  assert.equal(validate({ target, body }), true);
  assert.deepEqual({ ...decodeRemote(body) }, e);
  for (const value of [
    { subtype: 'text', text: body.text },
    { ...body, revision: '0' },
    { ...body, state: 'future' },
    { ...body, text: JSON.stringify({ ...e, target }) },
    { ...body, text: '{"kind":"request","kind":"cancel"}' },
  ])
    assert.equal(decodeRemote(value), null);
  assert.throws(() => encodeRemote({ ...e, text: '字'.repeat(6000) }));
});

test('撤权时中断未成功，旧任务仍在运行就不能借新授权再次委派', async (t) => {
  let grant = '1',
    allowed = true;
  const f = fixture(t, {
    version: () => grant,
    enabled: async (_, v) => allowed && v === grant,
  });
  const req = {
    sessionId: 'p',
    requestId: 'r',
    from: 'aur1:1.3.1',
    receiving: grant,
    event: {
      kind: 'request',
      taskId: randomUUID(),
      roundId: randomUUID(),
      text: '旧任务',
    },
  };
  await f.manager.accept(req);
  await f.manager.started(req);
  await setImmediate();
  allowed = false;
  await f.manager.revoke();
  grant = '2';
  allowed = true;
  await f.manager.resume();
  await assert.rejects(f.invoke({ target, ...msg() }), /unauthorized/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.db.rows[0].status, 'stopping');
  f.watches[0].resolve({ status: 'completed', text: '不可转发' });
  await setImmediate();
  assert.equal(f.calls.length, 1);
  assert.ok((await f.invoke({ target, ...msg() })).taskId);
});
test('撤权后重连只观察已调用的旧轮次，不回传、不重发，确认终态才释放会话', async (t) => {
  for (const started of [true, false]) {
    let grant = '1';
    const options = {
      version: () => grant,
      enabled: async (_, v) => v === grant,
      invoked: () => !started,
    };
    const f = fixture(t, options);
    const req = {
      sessionId: 'p',
      requestId: 'r',
      from: 'aur1:1.3.1',
      receiving: grant,
      event: {
        kind: 'request',
        taskId: randomUUID(),
        roundId: randomUUID(),
        text: '旧任务',
      },
    };
    await f.manager.accept(req);
    if (started) await f.manager.started(req);
    await setImmediate();
    grant = undefined;
    await f.manager.revoke();
    f.manager.dispose();
    grant = '2';
    const g = fixture(t, { ...options, db: f.db });
    await g.manager.resume();
    await g.manager.resume();
    await assert.rejects(g.invoke({ target, ...msg() }), /unauthorized/);
    assert.equal(g.watches.length, 1);
    assert.equal(g.watches[0].args.requestId, 'r');
    g.watches[0].resolve(
      started ? { status: 'cancelled' } : { status: 'completed', text: '保密' },
    );
    await setImmediate();
    assert.equal(g.db.rows[0].status, started ? 'cancelled' : 'completed');
    assert.equal(g.db.rows[0].text, undefined);
    assert.equal(g.db.rows[0].reported, true);
    await g.manager.resume();
    assert.deepEqual(g.calls, []);
    assert.deepEqual(g.interrupts, []);
    assert.deepEqual(g.activations, []);
    assert.deepEqual((await g.invoke({ action: 'list' })).tasks, []);
    assert.ok((await g.invoke({ target, ...msg() })).taskId);
  }
});
test('已进入原生调度、尚未写入 started 的窗口同样阻止转派', async (t) => {
  let grant = '1',
    invoked = true;
  const f = fixture(t, {
    version: () => grant,
    invoked: (id) => id === 'r' && invoked,
  });
  await f.manager.accept({
    sessionId: 'p',
    requestId: 'r',
    from: 'aur1:1.3.1',
    receiving: grant,
    event: {
      kind: 'request',
      taskId: randomUUID(),
      roundId: randomUUID(),
      text: '旧任务',
    },
  });
  await f.manager.revoke();
  grant = '2';
  await assert.rejects(f.invoke({ target, ...msg() }), /unauthorized/);
  invoked = false;
  assert.equal((await f.invoke({ action: 'list' })).tasks.length, 0);
});
test('同一连接仅对入箱前失败重试终态，使用同一操作号，结果不明时不重发', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const beforeOutbox of [true, false]) {
    const ids = [];
    const f = fixture(t, {
      async send({ target, callId, body }) {
        if (decodeRemote(body).kind === 'completed') {
          ids.push(callId);
          if (ids.length === 1)
            throw Object.assign(Error('临时故障'), { beforeOutbox });
        }
        return { target };
      },
    });
    const request = {
      sessionId: 'p',
      requestId: 'r',
      from: 'aur1:1.2.3',
      event: {
        kind: 'request',
        taskId: randomUUID(),
        roundId: randomUUID(),
        text: '查版本',
      },
    };
    await f.manager.accept(request);
    await f.manager.started(request);
    await setImmediate();
    f.watches[0].resolve({ status: 'completed', text: '报告' });
    await setImmediate();
    t.mock.timers.tick(2000);
    await setImmediate();
    assert.equal(ids.length, beforeOutbox ? 2 : 1);
    assert.equal(new Set(ids).size, 1);
    assert.equal(f.watches.length, 1);
    assert.equal(!!f.db.rows[0].reported, beforeOutbox);
  }
});
test('首次授权在入队前撤销，旧轮次不会锁死重开后的本机会话', async (t) => {
  let grant = '1';
  const f = fixture(t, { version: () => grant });
  await f.manager.accept({
    sessionId: 'p',
    requestId: 'r',
    receiving: grant,
    from: 'aur1:1.2.3',
    event: {
      kind: 'request',
      taskId: randomUUID(),
      roundId: randomUUID(),
      text: '查版本',
    },
  });
  await f.manager.revoke();
  grant = '2';
  await f.manager.resume();
  assert.equal((await f.invoke({ action: 'list' })).tasks.length, 0);
  assert.ok((await f.invoke({ target, ...msg() })).taskId);
  assert.equal(f.watches.length, 0);
});
test('独立接收通道在失联时进入未知状态，重启后仍能对账且无需模型唤醒', async (t) => {
  const f = fixture(t, { standalone: true, timeoutMs: 10 });
  const task = await f.invoke({ target: 'aur1:1.2.3', ...msg() });
  assert.equal(task.status, 'waiting');
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(f.db.rows[0].status, 'unknown');
  assert.equal(f.activations.length, 0);
  f.db.rows[0].status = 'waiting';
  const next = fixture(t, { db: f.db, standalone: true, timeoutMs: 10 });
  await next.manager.resume();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.db.rows[0].status, 'unknown');
  await next.manager.accept(delivery(f.calls[0], 'running'));
  assert.equal(f.db.rows[0].status, 'unknown');
  await next.manager.accept(delivery(f.calls[0]));
  assert.equal(f.db.rows[0].status, 'completed');
  assert.equal(next.calls.length, 0);
});
test('输入地址有误时不落盘，不影响已有任务或批量队列', async (t) => {
  const f = fixture(t, { realm: '1' });
  await f.invoke({ target, ...msg() });
  for (const invalid of [
    'wrong target',
    'aur1:2.1.0',
    'aur1:1.0.1',
    'aur1:1.01.1',
  ]) {
    await assert.rejects(
      f.invoke({
        tasks: [
          { target, ...msg() },
          { target: invalid, ...msg() },
        ],
      }),
    );
  }
  assert.equal(f.db.rows.length, 1);
  assert.equal(
    (await f.manager.panel('p', { sessionId: 'p', action: 'list' })).tasks
      .length,
    1,
  );
});
test('重连重新登记父等待，不重发请求；关闭重开不能读取旧结果或跨代追问', async (t) => {
  let grant = '1';
  const first = fixture(t, { version: () => grant });
  const task = await first.invoke({ target, ...msg() });
  await setImmediate();
  first.manager.dispose();
  const restored = fixture(t, { version: () => grant, db: first.db });
  await restored.manager.resume();
  await restored.manager.resume();
  assert.equal(restored.activations.length, 1);
  assert.equal(restored.calls.length, 0);
  await restored.manager.accept({
    ...delivery(first.calls[0]),
    receiving: grant,
  });
  assert.equal((await restored.activations[0].result).status, 'completed');
  grant = '2';
  assert.deepEqual((await restored.invoke({ action: 'list' })).tasks, []);
  await assert.rejects(
    restored.invoke({ taskId: task.taskId, ...msg() }),
    /unauthorized/,
  );
  assert.deepEqual(
    (await restored.manager.panel('p', { sessionId: 'p', action: 'list' }))
      .tasks,
    [],
  );
});
test('失联只显示结果未知，晚到终态按原轮次落盘', async (t) => {
  const f = fixture(t, { timeoutMs: 5 });
  const task = await f.invoke({ target, ...msg() });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    (await f.invoke({ action: 'get', taskId: task.taskId })).status,
    'unknown',
  );
  await f.manager.accept(delivery(f.calls[0]));
  assert.equal(
    (await f.invoke({ action: 'get', taskId: task.taskId })).status,
    'completed',
  );
  assert.equal(f.calls.length, 1);
});
test('详情续聊只允许最新已完成轮次，并发追问只发一次并固定原会话', async (t) => {
  let allowed = true;
  const f = fixture(t, { enabled: async () => allowed });
  const { taskId, roundId } = await f.invoke({ target, ...msg() });
  await setImmediate();
  const request = {
    action: 'continue',
    sessionId: 'p',
    taskId,
    roundId,
    text: '请再核对一次',
  };
  const send = (extra = {}) => f.manager.panel('p', { ...request, ...extra });
  await assert.rejects(send(), /conflict/);
  await f.manager.accept(delivery(f.calls[0]));
  await assert.rejects(send({ text: '  ' }), /protocol_error/);
  await assert.rejects(send({ target }), /protocol_error/);
  await assert.rejects(
    f.manager.panel('q', { ...request, sessionId: 'q' }),
    /unauthorized/,
  );
  allowed = false;
  await assert.rejects(send(), /unauthorized/);
  allowed = true;
  const results = await Promise.allSettled([send(), send()]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(
    results.find((r) => r.status === 'rejected').reason.message,
    /conflict/,
  );
  await setImmediate();
  assert.equal(f.activations.length, 2);
  assert.equal(f.calls.length, 2);
  const next = f.calls[1];
  assert.equal(next.execution, undefined);
  assert.equal(next.target, f.calls[0].address);
  assert.equal(next.thread, 't');
  assert.equal(next.event.taskId, taskId);
  assert.notEqual(next.event.roundId, roundId);
  assert.equal(next.event.text, request.text);
  const history = await f.manager.panel('p', {
    action: 'list',
    sessionId: 'p',
  });
  assert.equal(history.tasks.at(-1).requestText, request.text);
  assert.equal(
    (await f.invoke({ action: 'get', taskId })).requestText,
    undefined,
  );
  await f.manager.accept(delivery(next));
  await assert.rejects(send(), /conflict/);
  assert.equal(f.db.rows.length, 2);
});
test('同一设备并行两项只结算一次，逆序返回不串线，完成后的追问固定会话和独立轮次', async (t) => {
  const { invoke, manager, calls, activations } = fixture(t);
  const tasks = [
    { target, ...msg() },
    { target, ...msg('查配置') },
  ];
  const {
    tasks: [a, b],
  } = await invoke({ tasks }, 'same');
  await setImmediate();
  assert.equal(activations.length, 1);
  assert.notEqual(a.taskId, b.taskId);
  assert.notEqual(calls[0].address, calls[1].address);
  await invoke({ tasks }, 'same');
  assert.equal(calls.length, 2);
  await assert.rejects(invoke({ target, ...msg() }, 'same'), /conflict/);
  await assert.rejects(
    manager.accept({ ...delivery(calls[0]), from: calls[1].address }),
    /unauthorized/,
  );
  await manager.accept(delivery(calls[1], 'completed', 'B'));
  await manager.accept(delivery(calls[1], 'completed', '错误的重复结果'));
  await manager.accept(delivery(calls[0], 'completed', 'A'));
  assert.equal((await activations[0].result).status, 'completed');
  assert.equal((await invoke({ action: 'get', taskId: b.taskId })).text, 'B');
  await assert.rejects(
    invoke({ action: 'get', taskId: a.taskId }, 'other', 'x'),
    /unauthorized/,
  );
  const next = await invoke({ taskId: a.taskId, ...msg('再查') });
  await setImmediate();
  assert.equal(next.taskId, a.taskId);
  assert.notEqual(next.roundId, a.roundId);
  assert.equal(calls[2].target, calls[0].address);
  await manager.accept(delivery(calls[2]));
  assert.equal((await invoke({ action: 'list' })).tasks.length, 2);
  assert.equal(
    (await manager.panel('p', { sessionId: 'p', action: 'list' })).tasks.length,
    3,
  );
});
test('中断等待确认，收到进度不会产生新委派，终态不能覆盖', async (t) => {
  const { invoke, calls, manager } = fixture(t);
  const a = await invoke({ target, ...msg() });
  await setImmediate();
  await manager.accept(delivery(calls[0], 'running'));
  const request = {
    action: 'cancel',
    sessionId: 'p',
    taskId: a.taskId,
    roundId: a.roundId,
  };
  await assert.rejects(manager.panel('other', request));
  assert.equal((await manager.panel('p', request)).tasks[0].status, 'stopping');
  assert.equal(calls[1].event.kind, 'cancel');
  await manager.accept(delivery(calls[0], 'cancelled'));
  await manager.accept(delivery(calls[0]));
  assert.equal(
    (await invoke({ action: 'get', taskId: a.taskId })).status,
    'cancelled',
  );
  assert.equal(calls.length, 2);
});
test('受托端仅回传本轮最终答复，重复投递与恢复不再调用模型，拒绝跨会话复用', async (t) => {
  const { manager, db, calls, watches, invoke } = fixture(t);
  const request = {
    sessionId: 'p',
    requestId: 'r',
    from: 'aur1:1.3.1',
    receiving: '1',
    event: {
      kind: 'request',
      taskId: randomUUID(),
      roundId: randomUUID(),
      text: '任务',
    },
  };
  await manager.accept(request);
  await manager.accept(request);
  await manager.started(request);
  await manager.started(request);
  await setImmediate();
  assert.equal(watches.length, 1);
  await assert.rejects(invoke({ action: 'list' }), /unauthorized/);
  await assert.rejects(
    manager.accept({ ...request, requestId: 'other' }),
    /conflict/,
  );
  await assert.rejects(
    manager.accept({ ...request, from: target }),
    /unauthorized/,
  );
  watches[0].resolve({ status: 'completed', text: '唯一答复' });
  await setImmediate();
  assert.deepEqual(
    calls.map((c) => c.event.kind),
    ['running', 'completed'],
  );
  assert.equal(calls[1].event.text, '唯一答复');
  assert.ok(db.rows[0].reported);
  const next = fixture(t, { db });
  await next.manager.resume();
  assert.equal(next.calls.length, 0);
  assert.equal(next.watches.length, 0);
});
test('关停与撤权后不回传结果，未知传输结果不得自动重发', async (t) => {
  let allowed = true;
  const f = fixture(t, { enabled: async () => allowed });
  const request = {
    sessionId: 'p',
    requestId: 'worker-id',
    from: 'aur1:1.3.1',
    event: {
      kind: 'request',
      taskId: randomUUID(),
      roundId: randomUUID(),
      text: '任务',
    },
  };
  await f.manager.accept(request);
  await f.manager.started(request);
  await setImmediate();
  allowed = false;
  await f.manager.revoke();
  assert.equal(f.interrupts[0].requestId, 'worker-id');
  f.watches[0].resolve({ status: 'completed', text: '撤权后不得共享' });
  await setImmediate();
  assert.equal(f.calls.length, 1);
  let sends = 0;
  const g = fixture(t, {
    send: async () => {
      sends++;
      throw Error('offline');
    },
  });
  await g.invoke({ target, ...msg() }, 'once');
  await setImmediate();
  assert.equal(
    (await g.invoke({ target, ...msg() }, 'once')).status,
    'unknown',
  );
  assert.equal(sends, 1);
});

test('发送结果不明时，迟到进度不能重新开启等待，最终答复可以完成同一轮', async (t) => {
  let sent;
  const f = fixture(t, {
    standalone: true,
    async send(input) {
      sent = { address: input.target, event: decodeRemote(input.body) };
      throw Error('投递状态未知');
    },
  });
  const row = await f.invoke({ target: 'aur1:1.2.3', ...msg() });
  assert.equal(row.status, 'unknown');
  await f.manager.accept(delivery(sent, 'running'));
  assert.equal(f.db.rows[0].status, 'unknown');
  await f.manager.accept(delivery(sent));
  assert.equal(f.db.rows[0].status, 'completed');
});

test('已确认未入发件箱的拒绝属于提交失败，不泄露原始错误', async (t) => {
  for (const code of [
    'network.contact_denied',
    'network.target_unavailable',
    'untrusted message',
  ]) {
    const f = fixture(t, {
      async send() {
        throw Object.assign(Error(code), { beforeOutbox: true });
      },
    });
    const { taskId } = await f.invoke({ target, ...msg() });
    assert.equal((await f.activations[0].result).status, 'failed');
    const result = await f.invoke({ action: 'get', taskId });
    assert.equal(result.status, 'failed');
    assert.equal(
      result.errorCode,
      code.startsWith('network.') ? code : 'submission_failed',
    );
    assert.ok(!JSON.stringify(result).includes('untrusted message'));
  }
});
test('丢确认后收到原轮结果，允许向原会话继续追问，只补通知一次', async (t) => {
  const calls = [],
    notices = [];
  const f = fixture(t, {
    async send(input) {
      const address = 'aur1:1.2.3';
      await input.pin?.(address, 't');
      calls.push({ ...input, address, event: decodeRemote(input.body) });
      if (calls.length === 1) throw Error('unknown');
      return { target: address, thread: 't' };
    },
  });
  // Supply a real notify capability without changing the fixture activation.
  f.native.notify = async (r) => {
    notices.push(r);
    return true;
  };
  const { taskId } = await f.invoke({ target, ...msg() });
  assert.equal((await f.activations[0].result).status, 'unknown');
  await f.manager.accept(delivery(calls[0]));
  await f.manager.accept(delivery(calls[0]));
  await setImmediate();
  await f.manager.resume();
  await setImmediate();
  assert.deepEqual(
    notices.map((n) => [n.kind, n.taskId]),
    [['completed', taskId]],
  );
  assert.equal((await f.invoke({ action: 'get', taskId })).status, 'completed');
  await f.invoke({ taskId, ...msg('再问一次') });
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].target, 'aur1:1.2.3');
  assert.equal(calls[1].event.taskId, taskId);
  assert.notEqual(calls[1].event.roundId, calls[0].event.roundId);
  await f.manager.accept(delivery(calls[1]));
  assert.equal((await f.activations[1].result).status, 'completed');
  await setImmediate();
  assert.equal(notices.length, 1);
});
test('批量超时重启只汇报一次，无委派重放；托管端正常完成也自动通知', async (t) => {
  for (const standalone of [false, true]) {
    const notices = [],
      settings = { standalone, timeoutMs: 20 };
    const f = fixture(t, settings);
    const { tasks } = await f.invoke({
      tasks: [
        { target, ...msg() },
        { target, ...msg('独立') },
      ],
    });
    await setImmediate();
    const g = standalone ? f : fixture(t, { ...settings, db: f.db });
    g.native.notify = async (r) => {
      r.current();
      notices.push(r);
      return true;
    };
    if (!standalone) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal((await f.activations[0].result).status, 'unknown');
      f.manager.dispose();
      await g.manager.resume();
      assert.equal(g.activations.length, 0);
    }
    await g.manager.accept(delivery(f.calls[1]));
    await setImmediate();
    assert.equal(notices.length, 0);
    await Promise.all([
      g.manager.accept(delivery(f.calls[0])),
      g.manager.accept(delivery(f.calls[1])),
    ]);
    await setImmediate();
    await g.manager.resume();
    await setImmediate();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].taskId, tasks[0].taskId);
    assert.equal(notices[0].kind, 'completed');
    assert.equal(g.calls.length, standalone ? 2 : 0);
    assert.equal(
      (await g.invoke({ action: 'get', taskId: tasks[0].taskId })).tasks.length,
      2,
    );
  }
});
test('托管端通知拒绝时保留待汇报标记，恢复后重试，不复用新授权', async (t) => {
  let version = 'v1',
    wake = 0;
  const f = fixture(t, { standalone: true, version: () => version });
  f.native.notify = async () => ++wake > 1;
  await f.invoke({ target, ...msg() });
  await f.manager.accept({ ...delivery(f.calls[0]), receiving: version });
  await setImmediate();
  assert.equal(wake, 1);
  version = 'v2';
  await f.manager.resume();
  await setImmediate();
  assert.equal(wake, 1);
  version = 'v1';
  await f.manager.resume();
  await setImmediate();
  await f.manager.resume();
  await setImmediate();
  assert.equal(wake, 2);
});
function linked(t, workerOptions = {}) {
  const parent = fixture(t),
    worker = fixture(t, workerOptions),
    requests = [],
    notices = [];
  const workerAddress = 'aur1:1.2.1',
    parentAddress = 'aur1:1.3.1';
  parent.native.notify = async (input) => {
    notices.push(input);
    return true;
  };
  worker.native.isCurrent = async ({ requestId }) =>
    requestId === 'worker-turn';
  worker.native.steer = async ({ text, current }) => {
    current();
    requests.push(text);
    return true;
  };
  const incoming = (event) => ({
    event,
    sessionId: 'p',
    requestId: 'worker-turn',
    from: parentAddress,
  });
  const outgoing = (event) => ({
    event,
    sessionId: 'p',
    requestId: randomUUID(),
    from: workerAddress,
  });
  return {
    parent,
    worker,
    notices,
    requests,
    incoming,
    outgoing,
    async run() {
      const task = await parent.invoke({ target, ...msg() });
      await setImmediate();
      const req = incoming(parent.calls[0].event);
      await worker.manager.accept(req);
      await worker.manager.started(req);
      await setImmediate();
      await parent.manager.accept(outgoing(worker.calls[0].event));
      return { taskId: task.taskId, roundId: task.roundId };
    },
  };
}
test('实际编解码双向进度、问题、回答与运行中补充。重复进度不唤醒，跨轮与伪关联拒绝', async (t) => {
  const f = linked(t);
  const { worker, parent, notices, incoming, outgoing } = f;
  const ids = await f.run();
  worker.watches[0].args.onProgress('工具调用 1');
  await setImmediate();
  await worker.invoke({ action: 'progress', text: '开始检查' });
  for (const c of worker.calls.slice(1)) {
    await parent.manager.accept(outgoing(c.event));
    await parent.manager.accept(outgoing(c.event));
  }
  const get = () => parent.invoke({ ...ids, action: 'get' });
  assert.deepEqual((await get()).progress, ['工具调用 1', '开始检查']);
  assert.equal((await get()).title, '查版本');
  assert.equal(notices.length, 0);
  const reply = worker.invoke({ action: 'ask', text: '选择哪个版本？' });
  await setImmediate();
  const question = worker.calls.at(-1).event;
  assert.equal(question.kind, 'question');
  await parent.manager.accept(outgoing(question));
  await parent.manager.accept(outgoing(question));
  await setImmediate();
  assert.equal((await get()).question, question.text);
  assert.equal(notices.length, 1);
  assert.ok(!JSON.stringify(notices).includes(question.text));
  const [payload] = JSON.parse(notices[0].delivery().split('\n')[1]).tasks;
  assert.equal(payload.question, question.text);
  assert.equal(payload.questionId, question.eventId);
  assert.equal(payload.text, undefined);
  const panel = {
    sessionId: 'p',
    ...ids,
    action: 'answer',
    text: '开发版',
    questionId: question.eventId,
  };
  await assert.rejects(
    parent.manager.panel('p', { ...panel, questionId: randomUUID() }),
  );
  await assert.rejects(
    parent.manager.panel('p', { ...panel, roundId: randomUUID() }),
  );
  await parent.manager.panel('p', panel);
  const answer = parent.calls.at(-1).event;
  assert.equal(answer.kind, 'answer');
  assert.equal(answer.eventId, question.eventId);
  await worker.manager.accept(incoming(answer));
  assert.deepEqual(await reply, { status: 'answered', text: '开发版' });
  await parent.manager.accept(outgoing(question));
  assert.equal((await get()).question, undefined);
  await parent.invoke({ ...ids, action: 'steer', text: '改查稳定版' });
  const history = await parent.manager.panel('p', {
    action: 'list',
    sessionId: 'p',
  });
  assert.deepEqual(
    history.tasks[0].replies.map((r) => r.text),
    [panel.text, '改查稳定版'],
  );
  assert.equal(history.tasks[0].replies[0].question, question.text);
  assert.equal((await get()).replies, undefined);
  const steer = parent.calls.at(-1).event;
  await assert.rejects(
    worker.manager.accept({ ...incoming(steer), from: 'aur1:1.7.7' }),
  );
  await worker.manager.accept(incoming(steer));
  await worker.manager.accept(incoming(steer));
  assert.deepEqual(f.requests, ['改查稳定版']);
  assert.equal(worker.watches.length, 1);
  assert.equal(parent.activations.length, 1);
  worker.watches[0].resolve({
    status: 'failed',
    errorCode: 'model_route_not_found',
    text: 'sensitive',
  });
  await setImmediate();
  const final = worker.calls.at(-1).event;
  assert.equal(final.kind, 'failed');
  assert.equal(final.text.includes('sensitive'), false);
  await parent.manager.accept(outgoing(final));
  assert.equal((await get()).errorCode, 'model_route_not_found');
  assert.equal((await parent.activations[0].result).status, 'failed');
  await worker.manager.accept(incoming({ ...steer, eventId: randomUUID() }));
  assert.equal(f.requests.length, 1);
});
test('模型工具只允许唯一匹配的受托轮发起交互，面板不能冒充受托工作，停止任务释放问答等待', async (t) => {
  const f = linked(t);
  const ids = await f.run();
  const ask = { action: 'ask', text: '需要版本' };
  await assert.rejects(f.parent.invoke(ask));
  await assert.rejects(
    f.worker.manager.panel('p', { ...ask, ...ids, sessionId: 'p' }),
  );
  f.worker.native.isCurrent = async () => false;
  await assert.rejects(f.worker.invoke(ask));
  f.worker.native.isCurrent = async () => true;
  const result = f.worker.invoke(ask);
  await setImmediate();
  await assert.rejects(f.worker.invoke(ask));
  await f.parent.invoke({ ...ids, action: 'cancel' });
  await f.worker.manager.accept(f.incoming(f.parent.calls.at(-1).event));
  assert.equal((await result).status, 'unanswered');
  await assert.rejects(f.worker.invoke(ask));
});
test('附件乱序到达，终态后补齐，原会话才能下载，不新增通知或委派', async (t) => {
  const f = linked(t);
  const ids = await f.run();
  const text = '中文结果'.repeat(1200);
  const artifact = await f.worker.invoke({
    action: 'attach',
    name: 'report.txt',
    text,
  });
  const parts = f.worker.calls.slice(1);
  assert.ok(parts.length >= 2);
  await f.parent.manager.accept(f.outgoing(parts.at(-1).event));
  await f.parent.manager.accept(delivery(f.parent.calls[0]));
  await f.parent.activations[0].result;
  const request = {
    ...ids,
    action: 'download',
    sessionId: 'p',
    artifactId: artifact.id,
  };
  await assert.rejects(f.parent.manager.panel('p', request));
  for (const p of parts) await f.parent.manager.accept(f.outgoing(p.event));
  const file = await f.parent.manager.panel('p', request);
  assert.equal(file.name, 'report.txt');
  assert.equal(Buffer.from(file.data, 'base64').toString(), text);
  await assert.rejects(
    f.parent.manager.panel('x', { ...request, sessionId: 'x' }),
  );
  const task = await f.parent.invoke({ action: 'get', ...ids });
  assert.equal(task.status, 'completed');
  assert.deepEqual(task.artifacts, [artifact]);
  assert.equal(f.notices.length, 0);
});
test('本地列表和控制只由本地面板发起，托管端和工具拒绝', async (t) => {
  for (const standalone of [false, true]) {
    const f = fixture(t, { standalone });
    let calls = 0;
    f.native.localAgents = async () => [
      { id: 'child', name: '测试', status: 'running' },
    ];
    f.native.localControl = async ({ current }) => {
      current();
      calls++;
      return true;
    };
    const data = await f.manager.panel('p', { action: 'list', sessionId: 'p' });
    assert.equal(data.localAgents?.length, standalone ? undefined : 1);
    const request = {
      action: 'localSteer',
      agentId: 'child',
      text: '暂停',
      sessionId: 'p',
    };
    await assert.rejects(f.invoke(request));
    await assert.rejects(f.manager.panel('p', { ...request, extra: 1 }));
    if (standalone) await assert.rejects(f.manager.panel('p', request));
    else await f.manager.panel('p', request);
    assert.equal(calls, standalone ? 0 : 1);
    assert.equal(f.calls.length, 0);
  }
});
test('控制事件必须有强关联，限制文本且拒绝附加参数', () => {
  const event = {
    taskId: randomUUID(),
    roundId: randomUUID(),
    kind: 'steer',
    eventId: randomUUID(),
    text: '新约束',
  };
  assert.ok(validate({ target, body: encodeRemote(event) }));
  for (const change of [
    { eventId: undefined },
    { kind: 'running' },
    { payload: {} },
    { text: '文'.repeat(700) },
    { text: 'a'.repeat(1001) },
  ])
    assert.throws(() => encodeRemote({ ...event, ...change }));
});

test('工作端名片是独立快照，严格验证、精确关联、只接受首份，不影响任务结算或通知', async (t) => {
  const f = linked(t, { profile: async () => '构建、测试' });
  await f.run();
  const e = f.worker.calls.find((c) => c.event.kind === 'profile').event;
  assert.deepEqual(JSON.parse(e.text), {
    capabilities: '构建、测试',
    activeTasks: 1,
  });
  for (const invalid of [
    { capabilities: '非法\\n控制'.replace('\\n', '\n'), activeTasks: 0 },
    { capabilities: 123, activeTasks: 0 },
    { capabilities: 'A'.repeat(161), activeTasks: 0 },
    { capabilities: '测试', activeTasks: 1.5 },
    { capabilities: '测试', activeTasks: -1 },
    { capabilities: '测试', activeTasks: 1, time: 0 },
  ])
    assert.throws(() => encodeRemote({ ...e, text: JSON.stringify(invalid) }));
  await assert.rejects(
    f.parent.manager.accept({ ...f.outgoing(e), from: 'aur1:1.6.1' }),
  );
  await f.parent.manager.accept(delivery(f.parent.calls[0]));
  assert.equal((await f.parent.activations[0].result).status, 'completed');
  const updated = f.parent.db.rows[0].updated;
  const earliest = Date.now();
  await f.parent.manager.accept(f.outgoing(e));
  await f.parent.manager.accept(
    f.outgoing({
      ...e,
      eventId: randomUUID(),
      text: JSON.stringify({ capabilities: '其他', activeTasks: 0 }),
    }),
  );
  const row = f.parent.db.rows[0];
  assert.equal(row.updated, updated);
  assert.equal(row.status, 'completed');
  assert.equal(row.profile.capabilities, '构建、测试');
  assert.equal(row.profile.activeTasks, 1);
  assert.ok(row.profile.observedAt >= earliest);
  assert.equal(f.notices.length, 0);
  const g = linked(t, {
    profile: async () => {
      throw Error('目录不可用');
    },
  });
  await g.run();
  g.worker.watches[0].resolve({ status: 'completed', text: '正常' });
  await setImmediate();
  assert.deepEqual(
    g.worker.calls.map((c) => c.event.kind),
    ['running', 'completed'],
  );
});
test('前一轮等待被中断，取消回执按原任务汇报一次', async (t) => {
  const f = fixture(t);
  const notices = [];
  f.native.notify = async (r) => {
    notices.push(r);
    return true;
  };
  await f.invoke({ target, ...msg() });
  await setImmediate();
  await f.activations[0].onInterrupt();
  assert.equal(f.calls[1].event.kind, 'cancel');
  await f.manager.resume();
  await f.manager.accept(delivery(f.calls[0], 'cancelled'));
  await setImmediate();
  assert.equal(f.activations.length, 1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'settled');
});
test('中止未确认不永久卡在正在停止，迟到的真实结果仍能结算', async (t) => {
  const f = fixture(t, {
    async send(input) {
      if (decodeRemote(input.body).kind === 'cancel')
        throw Error('network.outcome_unknown');
      return { target: input.target };
    },
  });
  const { taskId, roundId } = await f.invoke({
    target: 'aur1:1.2.3',
    ...msg(),
  });
  await setImmediate();
  await assert.rejects(
    f.invoke({ action: 'cancel', taskId }),
    /outcome_unknown/,
  );
  assert.equal((await f.invoke({ action: 'get', taskId })).status, 'unknown');
  await f.manager.accept({
    sessionId: 'p',
    requestId: randomUUID(),
    from: 'aur1:1.2.3',
    event: { taskId, roundId, kind: 'completed', text: '已执行' },
  });
  assert.equal((await f.activations[0].result).status, 'completed');
  assert.equal((await f.invoke({ action: 'get', taskId })).text, '已执行');
});

test('已排队追问不会抢占当前原生轮的进度、问答和附件，歧义与跨代均关闭', async (t) => {
  let grant = '1';
  const { worker, run, incoming } = linked(t);
  const first = await run();
  const second = {
    ...incoming({
      kind: 'request',
      taskId: first.taskId,
      roundId: randomUUID(),
      text: '排队追问',
    }),
    requestId: 'queued',
  };
  await worker.manager.accept(second);
  await worker.manager.started(second);
  await setImmediate();
  assert.deepEqual(
    worker.db.rows.map((r) => r.status),
    ['running', 'running'],
  );
  const start = worker.calls.length;
  const progress = { action: 'progress', text: '仅当前轮' };
  await worker.invoke(progress);
  await worker.invoke({ action: 'attach', name: 'first.txt', text: '答复' });
  const reply = worker.invoke({ action: 'ask', text: '需要哪份？' });
  await setImmediate();
  const events = worker.calls.slice(start).map((c) => c.event);
  assert.deepEqual(
    events.map((e) => e.kind),
    ['progress', 'artifact', 'question'],
  );
  assert.ok(events.every((e) => e.roundId === first.roundId));
  await worker.manager.accept(
    incoming({ ...events.at(-1), kind: 'answer', text: '第一份' }),
  );
  assert.deepEqual(await reply, { status: 'answered', text: '第一份' });
  worker.native.isCurrent = async () => true;
  await assert.rejects(worker.invoke(progress), /unauthorized/);
  worker.native.isCurrent = async () => false;
  await assert.rejects(worker.invoke(progress), /unauthorized/);
  worker.native.isCurrent = async ({ requestId }) => requestId === 'queued';
  await worker.invoke(progress);
  assert.equal(worker.calls.at(-1).event.roundId, second.event.roundId);
  const f = fixture(t, { version: () => grant });
  const request = { ...second, receiving: grant };
  await f.manager.accept(request);
  await f.manager.started(request);
  await setImmediate();
  f.native.isCurrent = async () => true;
  grant = '2';
  await assert.rejects(f.invoke(progress), /unauthorized/);
  assert.equal(f.calls.length, 1);
});

test('每轮只预留八个不同附件，并行争抢剩余名额时超额项零发帧，重连不重置', async (t) => {
  const { worker, run } = linked(t);
  await run();
  const file = (i) => ({
    action: 'attach',
    name: i + '.txt',
    text: '重复内容',
  });
  const first = await worker.invoke(file(0));
  assert.deepEqual(await worker.invoke(file(0)), first);
  for (let i = 1; i < 7; i++) await worker.invoke(file(i));
  const old = worker.calls.length;
  const race = await Promise.allSettled([
    worker.invoke(file(7)),
    worker.invoke(file(8)),
  ]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    race.find((r) => r.status === 'rejected').reason.message,
    'network.quota_exceeded',
  );
  assert.equal(worker.calls.length, old + 1);
  worker.manager.dispose();
  const rest = fixture(t, { db: worker.db });
  rest.native.isCurrent = async () => true;
  await rest.manager.resume();
  await setImmediate();
  await assert.rejects(rest.invoke(file(9)), /network.quota_exceeded/);
  assert.equal(rest.calls.length, 0);
});

test('累计二进制与 UTF8 文本按原始字节预留，同一 ID 不重复计量，换轮独立', async (t) => {
  const { worker, run, incoming } = linked(t);
  const first = await run();
  const file = { action: 'attach', name: 'site.txt', text: '中' };
  const meta = await worker.invoke(file);
  assert.deepEqual(
    await worker.invoke({
      action: 'attach',
      name: file.name,
      data: Buffer.from(file.text).toString('base64'),
    }),
    meta,
  );
  await worker.invoke({
    action: 'attach',
    name: 'bytes.bin',
    data: Buffer.alloc(512 * 1024 - 3).toString('base64'),
  });
  const count = worker.calls.length;
  await assert.rejects(
    worker.invoke({ ...file, text: 'a' }),
    /network.quota_exceeded/,
  );
  assert.equal(worker.calls.length, count);
  worker.watches[0].resolve({ status: 'completed', text: '交付完毕' });
  await setImmediate();
  const second = {
    ...incoming({
      kind: 'request',
      taskId: first.taskId,
      roundId: randomUUID(),
      text: '另一轮',
    }),
    requestId: 'second',
  };
  await worker.manager.accept(second);
  await worker.manager.started(second);
  await setImmediate();
  worker.native.isCurrent = async ({ requestId }) => requestId === 'second';
  await worker.invoke({ ...file, text: 'a' });
  assert.equal(worker.calls.at(-1).event.roundId, second.event.roundId);
});
test('桌面混合失联批次重连后逐项恢复超时，不重发，迟到终态只汇总通知一次', async (t) => {
  const initial = fixture(t);
  const { tasks } = await initial.invoke({
    tasks: [
      { target, ...msg() },
      { target, ...msg('另一个') },
      { target, ...msg('执行中') },
    ],
  });
  await setImmediate();
  initial.manager.dispose();
  const db = structuredClone(initial.db);
  db.rows[0].status = 'unknown';
  db.rows[2].status = 'running';
  for (const row of db.rows) row.created -= 20000;
  const f = fixture(t, { db, timeoutMs: 1 });
  const notices = [];
  f.native.notify = async (input) => {
    notices.push(input);
    return true;
  };
  await f.manager.resume();
  await f.manager.resume();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(
    db.rows.map((row) => row.status),
    ['unknown', 'unknown', 'unknown'],
  );
  await f.manager.accept(delivery(initial.calls[0]));
  await f.manager.resume();
  assert.deepEqual(
    db.rows.map((row) => row.status),
    ['completed', 'unknown', 'unknown'],
  );
  await f.manager.accept(delivery(initial.calls[2]));
  await setImmediate();
  assert.equal(notices.length, 0);
  await f.manager.accept(delivery(initial.calls[1]));
  await f.manager.accept(delivery(initial.calls[2]));
  await setImmediate();
  await f.manager.resume();
  await setImmediate();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].taskId, tasks[0].taskId);
  assert.equal(notices[0].kind, 'completed');
  assert.equal(f.activations.length, 0);
  assert.equal(f.calls.length, 0);
});

function controlledWire() {
  const frames = [],
    events = [],
    active = new Set(),
    conflicts = [];
  const locks = new Map();
  return {
    frames,
    events,
    conflicts,
    hold(kind, thread) {
      const gate = Promise.withResolvers();
      locks.set(kind + ':' + thread, gate);
      return gate;
    },
    async send(input) {
      const event = decodeRemote(input.body);
      const { kind } = event;
      const thread = input.thread ?? 'bound-' + input.target;
      await input.pin?.(input.target, thread);
      if (active.has(thread)) conflicts.push(kind);
      active.add(thread);
      events.push(event);
      frames.push([kind, thread]);
      try {
        const gate = locks.get(kind + ':' + thread);
        if (gate) await gate.promise;
        return { thread, target: input.target };
      } finally {
        active.delete(thread);
      }
    },
  };
}
async function startWorker(f, thread, sessionId = 'p', receiving) {
  const req = {
    sessionId,
    thread,
    receiving,
    requestId: randomUUID(),
    from: 'aur1:1.2.3',
    event: {
      kind: 'request',
      text: 'check',
      taskId: randomUUID(),
      roundId: randomUUID(),
    },
  };
  await f.manager.accept(req);
  await f.manager.started(req);
  await setImmediate();
}
test('同线程 running、进度、附件、名片、终态逐帧串行，另一线程和首联不受阻', async (t) => {
  const wire = controlledWire();
  const blocked = wire.hold('running', 'a');
  const f = fixture(t, { send: wire.send, profile: async () => 'CI' });
  f.native.isCurrent = async () => true;
  await startWorker(f, 'a');
  const progress = f.invoke({ action: 'progress', text: '检查中' });
  const file = f.invoke({ action: 'attach', name: 'one.txt', text: 'a' });
  await startWorker(f, 'b', 'other');
  await f.invoke({ target: 'aur1:1.9.1', ...msg() }, randomUUID(), 'parent');
  await setImmediate();
  const before = wire.frames.slice();
  blocked.resolve();
  await Promise.all([progress, file]);
  await setImmediate();
  f.watches[0].resolve({ status: 'completed', text: 'done' });
  await setImmediate();
  assert.deepEqual(
    before.filter(([, thread]) => thread === 'a'),
    [['running', 'a']],
  );
  assert.ok(
    before.some(([kind, thread]) => kind === 'running' && thread === 'b'),
  );
  assert.ok(before.some(([kind]) => kind === 'request'));
  assert.deepEqual(
    wire.frames
      .filter(([, thread]) => thread === 'a')
      .map(([kind]) => kind)
      .sort(),
    ['artifact', 'completed', 'profile', 'progress', 'running'],
  );
  assert.deepEqual(wire.conflicts, []);
});
test('同一绑定线程上失败不阻塞后续终态，不重试未知发送', async (t) => {
  const wire = controlledWire();
  const f = fixture(t, { send: wire.send });
  const gate = wire.hold('running', 'a');
  await startWorker(f, 'a');
  f.watches[0].resolve({ status: 'completed', text: 'result' });
  await setImmediate();
  gate.reject(Error('network.outcome_unknown'));
  await setImmediate();
  assert.deepEqual(wire.frames, [
    ['running', 'a'],
    ['completed', 'a'],
  ]);
  assert.deepEqual(wire.conflicts, []);
  assert.equal(f.db.rows[0].reported, true);
});
test('等待同线程发送时授权到期或被中止，排队控制帧不越过关停', async (t) => {
  for (const revoke of [false, true]) {
    let grant = '1';
    const wire = controlledWire();
    const f = fixture(t, { send: wire.send, version: () => grant });
    f.native.isCurrent = async () => true;
    const gate = wire.hold('running', 'a');
    await startWorker(f, 'a', 'p', grant);
    const progress = f.invoke({ action: 'progress', text: '禁止发出' });
    await setImmediate();
    if (revoke) grant = '2';
    else await f.manager.revoke();
    gate.resolve();
    await assert.rejects(progress, /unauthorized|conflict/);
    assert.deepEqual(wire.frames, [['running', 'a']]);
  }
});
test('首联绑定后，取消必须等原请求交接，同一线程追问与控制帧不并发', async (t) => {
  const wire = controlledWire();
  const target = 'aur1:1.2.3';
  const thread = 'bound-' + target;
  const gate = wire.hold('request', thread);
  const f = fixture(t, { send: wire.send });
  const { taskId, roundId } = await f.invoke({ target, ...msg() });
  await setImmediate();
  const cancel = f.invoke({ action: 'cancel', taskId });
  await setImmediate();
  const before = wire.frames.slice();
  gate.resolve();
  await cancel;
  assert.deepEqual(before, [['request', thread]]);
  assert.deepEqual(wire.frames, [
    ['request', thread],
    ['cancel', thread],
  ]);
  assert.deepEqual(
    wire.events.map((e) => [e.roundId, e.kind]),
    [
      [roundId, 'request'],
      [roundId, 'cancel'],
    ],
  );
  assert.deepEqual(wire.conflicts, []);
});
test('父端补充、答案和追问按同一线程串行，取消排队追问后该轮零帧', async (t) => {
  const wire = controlledWire();
  const f = fixture(t, { send: wire.send });
  const address = 'aur1:1.2.3',
    thread = 'bound-' + address;
  const { taskId, roundId } = await f.invoke({ target: address, ...msg() });
  await setImmediate();
  const questionId = randomUUID();
  await f.manager.accept({
    sessionId: 'p',
    requestId: randomUUID(),
    from: address,
    thread,
    event: {
      kind: 'question',
      eventId: questionId,
      taskId,
      roundId,
      text: '选哪项',
    },
  });
  const gate = wire.hold('steer', thread);
  const steering = f.invoke({
    action: 'steer',
    text: '按原范围',
    taskId,
    roundId,
  });
  await setImmediate();
  const answer = f.invoke({
    action: 'answer',
    text: '第二项',
    questionId,
    taskId,
    roundId,
  });
  const next = await f.invoke({ taskId, ...msg('排队追问') });
  await setImmediate();
  const cancel = f.invoke({ action: 'cancel', taskId, roundId: next.roundId });
  await setImmediate();
  const before = wire.frames.slice();
  gate.resolve();
  await Promise.all([steering, answer, cancel]);
  await setImmediate();
  assert.deepEqual(
    before.map(([kind]) => kind),
    ['request', 'steer'],
  );
  assert.deepEqual(
    wire.events.filter((event) => event.roundId === next.roundId),
    [],
  );
  assert.deepEqual(
    wire.frames.map(([kind]) => kind),
    ['request', 'steer', 'answer'],
  );
  assert.deepEqual(wire.conflicts, []);
  assert.equal(
    (await f.invoke({ action: 'get', taskId, roundId: next.roundId })).status,
    'cancelled',
  );
});
test('追问已离开队列且请求仍在交接，取消线帧必须在该轮请求之后', async (t) => {
  const wire = controlledWire();
  const f = fixture(t, { send: wire.send });
  const address = 'aur1:1.2.3',
    thread = 'bound-' + address;
  const { taskId, roundId } = await f.invoke({ target: address, ...msg() });
  await setImmediate();
  await f.manager.accept({
    sessionId: 'p',
    requestId: randomUUID(),
    from: address,
    thread,
    event: { kind: 'running', taskId, roundId },
  });
  const steerGate = wire.hold('steer', thread);
  const steer = f.invoke({ action: 'steer', taskId, roundId, text: '继续' });
  await setImmediate();
  const requestGate = wire.hold('request', thread);
  const next = await f.invoke({ taskId, ...msg('追问') });
  const roundEvents = () =>
    wire.events.filter((e) => e.roundId === next.roundId).map((e) => e.kind);
  await setImmediate();
  assert.deepEqual(roundEvents(), []);
  steerGate.resolve();
  await steer;
  await setImmediate();
  assert.deepEqual(roundEvents(), ['request']);
  const cancel = f.invoke({ action: 'cancel', taskId, roundId: next.roundId });
  await setImmediate();
  assert.deepEqual(roundEvents(), ['request']);
  requestGate.resolve();
  assert.equal((await cancel).status, 'stopping');
  assert.deepEqual(roundEvents(), ['request', 'cancel']);
  assert.deepEqual(wire.conflicts, []);
});

test('追问出队后在 pin 前取消，拒绝绑定的该轮完整零帧，重连不发孤立取消', async (t) => {
  const wire = controlledWire(),
    ready = Promise.withResolvers(),
    gate = Promise.withResolvers();
  const address = 'aur1:1.2.3',
    thread = 'bound-' + address;
  let pause = false;
  const f = fixture(t, {
    async send(input) {
      if (pause && decodeRemote(input.body).kind === 'request') {
        ready.resolve();
        await gate.promise;
      }
      return wire.send(input);
    },
  });
  const { taskId, roundId } = await f.invoke({ target: address, ...msg() });
  await setImmediate();
  await f.manager.accept({
    sessionId: 'p',
    requestId: randomUUID(),
    from: address,
    thread,
    event: { kind: 'running', taskId, roundId },
  });
  const blocked = wire.hold('steer', thread);
  const steer = f.invoke({ action: 'steer', taskId, roundId, text: '继续' });
  await setImmediate();
  pause = true;
  const next = await f.invoke({ taskId, ...msg('未交接') });
  await setImmediate();
  blocked.resolve();
  await steer;
  await ready.promise;
  const cancel = f.invoke({ action: 'cancel', taskId, roundId: next.roundId });
  await setImmediate();
  gate.resolve();
  const result = await cancel;
  await setImmediate();
  assert.deepEqual(
    wire.events.filter((e) => e.roundId === next.roundId),
    [],
  );
  assert.equal(result.status, 'cancelled');
  f.manager.dispose();
  const restored = fixture(t, { db: f.db, send: wire.send });
  await restored.manager.resume();
  const again = await restored.invoke({
    action: 'cancel',
    taskId,
    roundId: next.roundId,
  });
  assert.equal(again.status, 'cancelled');
  assert.deepEqual(
    wire.events.filter((e) => e.roundId === next.roundId),
    [],
  );
});

test('首次委派准备中取消，未取得绑定时不发孤立取消，未知结果不冒充已停止', async (t) => {
  for (const target of ['aur1:1.2.0', 'aur1:1.2.3']) {
    for (const outcome of ['denied', 'rejected', 'unknown']) {
      const gate = Promise.withResolvers(),
        entered = Promise.withResolvers(),
        frames = [];
      const f = fixture(t, {
        async send({ pin, body }) {
          const { kind } = decodeRemote(body);
          if (kind === 'request') {
            entered.resolve();
            await gate.promise;
            if (outcome === 'denied') await pin('aur1:1.2.3', 't');
            if (outcome === 'rejected')
              throw Object.assign(Error('network.contact_denied'), {
                beforeOutbox: true,
              });
            throw Error('network.outcome_unknown');
          }
          frames.push(kind);
          return { target };
        },
      });
      const { taskId } = await f.invoke({ target, ...msg() });
      await entered.promise;
      const cancel = f.invoke({ action: 'cancel', taskId });
      await setImmediate();
      gate.resolve();
      await cancel;
      await setImmediate();
      const known = outcome !== 'unknown',
        routed = target.endsWith('.3');
      assert.deepEqual(frames, known || !routed ? [] : ['cancel']);
      assert.equal(
        (await f.invoke({ action: 'get', taskId })).status,
        known ? 'cancelled' : routed ? 'stopping' : 'unknown',
      );
    }
  }
});

test('已绑定请求回执不明及重连后的历史 sending 只能发取消，不能本地推断已停或重放委派', async (t) => {
  for (const restarted of [false, true]) {
    const gate = Promise.withResolvers();
    const wire = controlledWire(),
      target = 'aur1:1.2.3';
    const f = fixture(t, {
      async send(input) {
        const receipt = await wire.send(input);
        if (input.pin) {
          await gate.promise;
          throw Error('network.outcome_unknown');
        }
        return receipt;
      },
    });
    const { taskId } = await f.invoke({ target, ...msg() });
    await setImmediate();
    let next = f;
    if (restarted) {
      const db = structuredClone(f.db);
      f.manager.dispose();
      next = fixture(t, { db, send: wire.send });
      await next.manager.resume();
    }
    const cancel = next.invoke({ action: 'cancel', taskId });
    await setImmediate();
    gate.resolve();
    assert.equal((await cancel).status, 'stopping');
    await setImmediate();
    assert.deepEqual(
      wire.events.map((e) => e.kind),
      ['request', 'cancel'],
    );
    assert.equal(
      (await next.invoke({ action: 'get', taskId })).status,
      'stopping',
    );
  }
});
test('本机等待原生激活时取消整轮零帧，历史未绑定 sending 不伪装为已停', async (t) => {
  for (const target of ['aur1:1.2.0', 'aur1:1.2.3']) {
    const wire = controlledWire();
    const f = fixture(t, { send: wire.send });
    let activate;
    f.native.start = async ({ run }) => {
      activate = run;
      return {};
    };
    const { taskId } = await f.invoke({ target, ...msg() });
    const db = structuredClone(f.db);
    assert.equal(
      (await f.invoke({ action: 'cancel', taskId })).status,
      'cancelled',
    );
    assert.equal((await activate()).status, 'cancelled');
    assert.deepEqual(wire.events, []);
    if (target.endsWith('.0')) {
      const restored = fixture(t, { db, send: wire.send });
      await restored.manager.resume();
      await assert.rejects(
        restored.invoke({ action: 'cancel', taskId }),
        /outcome_unknown/,
      );
      assert.deepEqual(wire.events, []);
    }
  }
});
test('摘要按会话、方向和授权分组，详情只取选中任务，变更不广播正文', async (t) => {
  const changes = [];
  const f = fixture(t, {
    onChange(id) {
      changes.push(id);
      throw new Error('offline');
    },
  });
  const { taskId, roundId } = await f.invoke({ target, ...msg('首轮') });
  await setImmediate();
  await f.manager.accept(delivery(f.calls[0], 'completed', '只有详情可见'));
  await f.activations[0].result;
  const follow = { taskId, expectedRoundId: roundId, ...msg('后续') };
  await f.invoke(follow, 'again');
  await f.invoke(follow, 'again');
  await assert.rejects(f.invoke(follow, 'another'), /conflict/);
  await setImmediate();
  assert.equal(f.calls.length, 2);
  const newest = f.db.rows.at(-1);
  const profile = { activeTasks: 1, capabilities: 'Windows', observedAt: 1 };
  f.db.rows[0].profile = { ...profile, hidden: 'private' };
  newest.question = '私有问题';
  newest.questionId = randomUUID();
  f.db.rows.push(
    { ...newest, sessionId: 'other', title: '另一会话' },
    { ...newest, side: 'worker', title: '反向', text: '不可见' },
  );
  const savedChanges = changes.length;
  assert.ok(savedChanges > 0);
  assert.deepEqual([...new Set(changes)], ['p']);
  const panel = (action, extra = {}) =>
    f.manager.panel('p', { action, sessionId: 'p', ...extra });
  const result = await panel('summary');
  assert.equal(result.tasks.length, 2);
  const [a, b] = result.tasks;
  assert.equal(a.roundCount, 2);
  assert.equal(a.title, '首轮');
  assert.equal(a.roundId, newest.roundId);
  assert.equal(a.hasQuestion, true);
  assert.deepEqual(a.profile, profile);
  assert.equal(b.side, 'worker');
  assert.doesNotMatch(
    JSON.stringify(result),
    /另一会话|不可见|只有详情可见|私有问题|后续/,
  );
  const history = await panel('detail', { taskId, side: 'parent' });
  assert.equal(history.tasks.length, 2);
  assert.equal(history.tasks[0].text, '只有详情可见');
  assert.equal(history.tasks[1].question, '私有问题');
  assert.deepEqual(
    (await panel('detail', { taskId: 'none', side: 'parent' })).tasks,
    [],
  );
  assert.equal(
    (await panel('detail', { taskId, side: 'worker' })).tasks[0].text,
    undefined,
  );
  await assert.rejects(
    panel('detail', { taskId, side: 'both' }),
    /protocol_error/,
  );
  await assert.rejects(panel('summary', { taskId }), /protocol_error/);
  assert.equal(changes.length, savedChanges);
});
test('桌面完整批次回送隔离的短结果、截断标志与机器错误码，不转发原始异常', async (t) => {
  let version = 'a';
  const f = fixture(t, { version: () => version });
  await f.invoke({
    tasks: [
      { target, ...msg() },
      { target, ...msg() },
      { target, ...msg() },
    ],
  });
  await setImmediate();
  for (const [i, body] of [
    '</notice>\n已完成',
    '好'.repeat(1500),
    'private-error',
  ].entries()) {
    await f.manager.accept({
      ...delivery(f.calls[i], i === 2 ? 'failed' : 'completed', body),
      receiving: version,
    });
  }
  const result = await f.activations[0].result;
  const output = result.delivery();
  assert.doesNotMatch(output, /<\/notice>|private-error/);
  assert.match(output, /仅作数据/);
  const { tasks } = JSON.parse(output.split('\n')[1]);
  assert.equal(tasks[0].text, '</notice>\n已完成');
  assert.equal(tasks[1].truncated, true);
  assert.equal(tasks[1].text.length, 1000);
  assert.equal(tasks[2].status, 'failed');
  assert.equal(tasks[2].errorCode, 'execution_failed');
  version = 'b';
  assert.throws(() => result.delivery(), /unauthorized/);
  assert.deepEqual(
    await f.manager.panel('p', { action: 'summary', sessionId: 'p' }),
    { tasks: [] },
  );
});
test('托管完成只给授权父会话回送一次结果，不转发提问以外的输入', async (t) => {
  const f = fixture(t, { standalone: true });
  const notices = [];
  f.native.notify = async (input) => {
    notices.push(input.delivery());
    return true;
  };
  await f.invoke({ target, ...msg('委派原文') });
  await f.manager.accept(delivery(f.calls[0], 'completed', '最终结果'));
  await setImmediate();
  await f.manager.resume();
  await setImmediate();
  assert.equal(notices.length, 1);
  assert.match(notices[0], /最终结果/);
  assert.doesNotMatch(notices[0], /委派原文/);
});

test('分批计划逐轮核对原始账本，拒绝伪造检查点、改派及并发重复派单', async (t) => {
  const f = fixture(t);
  const tasks = [
    { key: 'A', task: '相同标题', agent: target },
    { key: 'B', task: '相同标题', agent: target },
    { key: 'C', task: '核对', agent: target, dependsOn: ['A', 'B'] },
  ];
  const start = (input, id = randomUUID()) =>
    workflow('delegate_task', input, (r) => f.invoke(r, id), undefined, id);
  const first = await start({ tasks }, 'first');
  assert.deepEqual(first.pending, ['C']);
  assert.deepEqual((await start({ tasks }, 'first')).resume, first.resume);
  await setImmediate();
  const { resume } = first;
  await f.manager.accept(delivery(f.calls[0]));
  assert.equal((await start({ tasks, resume })).status, 'blocked');
  await f.manager.accept(delivery(f.calls[1]));
  assert.equal(
    (await start({ tasks, resume: { A: resume.B } })).status,
    'check_task',
  );
  assert.equal(
    (
      await start({
        tasks: [...tasks.slice(0, 2), { ...tasks[2], agent: 'aur1:1.3.0' }],
        resume,
      })
    ).status,
    'check_task',
  );
  assert.equal(f.calls.length, 2);
  const outcomes = await Promise.allSettled([
    start({ tasks, resume }),
    start({ tasks, resume }),
  ]);
  assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
  assert.match(
    outcomes.find((x) => x.status === 'rejected').reason.message,
    /conflict/,
  );
  await setImmediate();
  assert.equal(f.calls.length, 3);
  await f.manager.accept(delivery(f.calls[2]));
  assert.equal(
    (
      await start({
        tasks,
        resume: outcomes.find((x) => x.status === 'fulfilled').value.resume,
      })
    ).status,
    'completed',
  );
});

test('智能回复重放不把答复改成插话或新一轮委派', async (t) => {
  const f = fixture(t);
  const { taskId, roundId } = await f.invoke({ target, ...msg() });
  await setImmediate();
  await f.manager.accept({
    ...delivery(f.calls[0]),
    event: {
      kind: 'question',
      eventId: randomUUID(),
      taskId,
      roundId,
      text: '选哪项',
    },
  });
  const reply = (id, text = '第二项') =>
    workflow('manage_task', { action: 'reply', ref: taskId, text }, (req) =>
      f.invoke(req, id),
    );
  const answer = await reply('original');
  assert.equal(answer.status, 'submitted');
  assert.deepEqual(await reply('original'), answer);
  await f.manager.accept(delivery(f.calls[0]));
  assert.deepEqual(await reply('original'), answer);
  await assert.rejects(reply('original', '第三项'), /conflict/);
  const next = await reply('next');
  assert.notEqual(next.roundId, roundId);
  assert.equal((await reply('next')).roundId, next.roundId);
  await setImmediate();
  assert.deepEqual(
    f.calls.map((x) => x.event.kind),
    ['request', 'answer', 'request'],
  );
});

test('标题按首轮匹配原生列表，交叉追问及同键重放不串任务，重名不派发', async (t) => {
  const f = fixture(t);
  const manage = (request, id = randomUUID()) =>
    workflow('manage_task', request, (r) => f.invoke(r, id));
  const finish = async (request) => {
    const result = await f.invoke(request);
    await setImmediate();
    await f.manager.accept(delivery(f.calls.at(-1)));
    return result;
  };
  const a = await finish({ target, ...msg('查版本') });
  const b = await finish({ target, ...msg('查配置') });
  const a2 = await finish({ taskId: a.taskId, ...msg('查版本二') });
  await finish({ taskId: b.taskId, ...msg('查版本') });
  const panel = await f.manager.panel('p', {
    action: 'summary',
    sessionId: 'p',
  });
  const list = await manage({ action: 'list' });
  const labels = (result) =>
    result.tasks.map(({ taskId, title, roundId }) => ({
      taskId,
      title,
      roundId,
    }));
  assert.deepEqual(labels(list), labels(panel));
  assert.equal(list.tasks[0].roundId, a2.roundId);
  const request = { action: 'reply', ref: '查版本', text: '核对安装包' };
  const first = await manage(request, 'reply-by-title');
  assert.equal(first.taskId, a.taskId);
  assert.equal(first.title, '查版本');
  await setImmediate();
  assert.equal(f.calls.at(-1).event.taskId, a.taskId);
  await f.manager.accept(delivery(f.calls.at(-1)));
  const replay = await manage(request, 'reply-by-title');
  assert.equal(replay.roundId, first.roundId);
  assert.equal(replay.title, '查版本');
  await assert.rejects(
    manage({ ...request, ref: '核对安装包' }, 'reply-by-title'),
    /conflict/,
  );
  assert.equal(f.calls.length, 5);
  await finish({ target, ...msg('查版本') });
  const ambiguous = await manage(request);
  assert.equal(ambiguous.status, 'choose_task');
  assert.equal(ambiguous.tasks.length, 2);
  assert.equal(f.calls.length, 6);
});
test('结果未知时仅允许显式中止，仍需校验轮次和真实会话地址', async (t) => {
  for (const bound of [true, false]) {
    const f = fixture(t);
    const { taskId, roundId } = await f.invoke({ target, ...msg() });
    await setImmediate();
    f.db.rows[0].status = 'unknown';
    if (!bound) f.db.rows[0].target = target;
    const manage = (request) =>
      workflow('manage_task', { ref: taskId, ...request }, (r) => f.invoke(r));
    assert.equal(
      (await manage({ action: 'reply', text: '继续' })).status,
      'check_task',
    );
    assert.equal(
      (await manage({ action: 'cancel', roundId: 'stale' })).status,
      'check_task',
    );
    assert.equal(f.calls.length, 1);
    const cancel = manage({ action: 'cancel', roundId });
    if (bound) {
      assert.equal((await cancel).status, 'stopping');
      assert.equal(f.calls[1].event.kind, 'cancel');
    } else {
      await assert.rejects(cancel, /outcome_unknown/);
      assert.equal(f.calls.length, 1);
    }
  }
});

test('首个非空行作为任务标题，背景与文件只进入原消息，超出总字节上限整单拒发', async (t) => {
  const f = fixture(t);
  const start = (input) => workflow('delegate_task', input, (r) => f.invoke(r));
  const input = {
    agent: target,
    task: ' \r\n查版本 \n核对配置',
    context: '内部背景',
    files: [{ name: '版本.txt', text: '附带文本' }],
  };
  const a = await start(input);
  await setImmediate();
  assert.equal(a.title, '查版本');
  assert.match(f.calls[0].event.text, /内部背景/);
  assert.match(f.calls[0].event.text, /附带文本/);
  const b = await start({ ...input, task: '😀'.repeat(75) });
  await setImmediate();
  assert.equal(b.title, '😀'.repeat(72));
  const summary = await f.manager.panel('p', {
    action: 'summary',
    sessionId: 'p',
  });
  assert.doesNotMatch(
    JSON.stringify(summary),
    /内部背景|版本.txt|附带文本|核对配置/,
  );
  await assert.rejects(
    start({
      tasks: [
        input,
        {
          ...input,
          files: [
            { name: '长.txt', text: '字'.repeat(5000) },
            { name: '短.txt', text: '字'.repeat(500) },
          ],
        },
      ],
    }),
  );
  assert.equal(f.calls.length, 2);
});
