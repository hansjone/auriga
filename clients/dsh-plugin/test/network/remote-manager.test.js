/* global structuredClone */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import validate from '../../src/generated/network/validate-input.js';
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
  const manager = createRemoteManager({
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
  });
  t.after(() => manager.dispose());
  return {
    manager,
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
