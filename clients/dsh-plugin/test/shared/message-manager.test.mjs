import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxFixture } from './inbox-fixture.mjs';
import { createMemoryLedgerStore } from '../../src/network/host/store.js';
import { createSharedRuntime } from '../../src/shared/runtime.js';
import { createSharedMessageManager } from '../../src/shared/message-manager.js';

function setup(t, options = {}) {
  const f = inboxFixture(options),
    runtime = createSharedRuntime({ ...f.ports.options, ports: f.ports });
  const preferenceStore = options.preferenceStore ?? createMemoryLedgerStore();
  const manager = createSharedMessageManager(f.ctx, {
    runtime,
    ports: f.ports,
    preferenceStore,
    inboxStore: () => f.store,
  });
  t.after(async () => {
    await manager.close();
    runtime.close();
    await f.close();
  });
  return { ...f, manager, preferenceStore, runtime };
}

test('automatic registration keeps receiving off until one persisted opt-in drives the inbox', async (t) => {
  const f = setup(t);
  await f.manager.start();
  const address = await f.manager.register(f.binding);
  assert.match(address, /^aur1/);
  assert.deepEqual(f.requests, []);
  const before = await f.manager.status(f.binding);
  assert.equal(before.address, address);
  assert.equal(before.receiveEnabled, false);
  assert.equal(f.manager.isReceiveReady(), false);
  await f.manager.pump();
  assert.deepEqual(f.requests, []);
  const enabled = await f.manager.setReceive(f.binding, true);
  assert.equal(enabled.receiveEnabled, true);
  assert.equal(enabled.pending, false);
  assert.equal(f.manager.isReceiveReady(), true);
  assert.equal(
    f.preferenceStore.snapshot().entries[f.binding.sessionId].enabled,
    true,
  );
  f.deliveries.push(f.delivery());
  await f.manager.pump();
  assert.equal(f.calls.filter(([name]) => name === 'prompt').length, 1);
  assert.equal(f.store.snapshot().state.durable.resumeCursor, '1');
  await f.manager.pump();
  assert.equal(
    f.requests.filter((frame) => frame.type === 'receive_set').length,
    1,
  );
});

test('a successful inbox observation clears a transient open failure', async (t) => {
  const f = setup(t);
  const open = f.ports.openMessageInbox;
  f.ports.openMessageInbox = async () => {
    throw Object.assign(new Error('outage'), { code: 'common.unavailable' });
  };
  await assert.rejects(f.manager.status(f.binding), {
    code: 'common.unavailable',
  });
  f.ports.openMessageInbox = open;

  const recovered = await f.manager.status(f.binding);
  assert.equal(recovered.available, true);
  assert.equal(recovered.lastError, null);
  assert.equal(recovered.receiveEnabled, false);
  assert.equal(
    (await f.manager.setReceive(f.binding, true)).receiveEnabled,
    true,
  );
});

test('disabling fences an in-flight fetch synchronously and eventually commits actual receiveSet false', async (t) => {
  let entered, release;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const f = setup(t, {
    beforeReceive: async (frame) => {
      if (frame.type === 'fetch') {
        entered();
        await gate;
      }
    },
  });
  await f.manager.setReceive(f.binding, true);
  f.deliveries.push(f.delivery());
  const pumping = f.manager.pump();
  await started;
  const disabling = f.manager.setReceive(f.binding, false);
  release();
  await pumping;
  const result = await disabling;
  assert.equal(result.receiveEnabled, false);
  assert.equal(result.desiredReceiveEnabled, false);
  assert.equal(
    f.calls.some(([name]) => name === 'prompt'),
    false,
  );
  assert.equal(f.requests.at(-1).type, 'receive_set');
  assert.equal(f.requests.at(-1).enabled, false);
});

test('explicit preference survives manager restart but never cold-resumes an unloaded native agent', async (t) => {
  const f = setup(t);
  await f.manager.setReceive(f.binding, true);
  await f.manager.close();
  const restored = createSharedMessageManager(f.ctx, {
    runtime: f.runtime,
    ports: f.ports,
    preferenceStore: f.preferenceStore,
    inboxStore: () => f.store,
  });
  t.after(() => restored.close());
  f.agents.delete(f.binding.sessionId);
  const count = f.events.length,
    resumes = f.calls.filter(([name]) => name === 'resume').length;
  await restored.pump();
  assert.equal(f.events.length, count);
  assert.equal(f.calls.filter(([name]) => name === 'resume').length, resumes);
  f.agents.set(f.binding.sessionId, f.agent);
  await restored.pump();
  assert.equal(
    f.requests.filter((frame) => frame.type === 'receive_set').length,
    1,
  );
  assert.equal((await restored.status(f.binding)).receiveEnabled, true);
});

test('uncertain preference write poisons writer and fences intake rather than overwriting from old memory', async (t) => {
  let reject = false;
  const preferenceStore = createMemoryLedgerStore({
    beforeCommit() {
      if (reject) throw new Error('uncertain commit');
    },
  });
  const f = setup(t, { preferenceStore });
  await f.manager.setReceive(f.binding, true);
  reject = true;
  await assert.rejects(f.manager.setReceive(f.binding, false));
  f.deliveries.push(f.delivery());
  await f.manager.pump();
  await assert.rejects(f.manager.setReceive(f.binding, true));
  assert.equal(
    f.calls.some(([name]) => name === 'prompt'),
    false,
  );
});

test('revocation immediately cancels member recipient and cannot re-enable the old binding', async (t) => {
  const f = setup(t);
  await f.manager.setReceive(f.binding, true);
  f.deliveries.push(f.delivery());
  f.manager.revoke({ ...f.binding, epoch: 2, revision: 2, authGeneration: 2 });
  await f.manager.pump();
  await assert.rejects(f.manager.status(f.binding));
  assert.equal(
    f.calls.some(([name]) => name === 'prompt'),
    false,
  );
});

test('provider rejection remains visible and cannot be presented as durable acceptance', async (t) => {
  const f = setup(t);
  await f.manager.setReceive(f.binding, true);
  f.deliveries.push(f.delivery());
  f.ctx.sessions.flush = async () => false;
  await f.manager.pump();
  const result = await f.manager.status(f.binding);
  assert.equal(result.available, false);
  assert.equal(result.lastError, 'common.unavailable');
  assert.equal(
    f.requests.some((frame) => frame.type === 'receipt'),
    false,
  );
});

test('each finite background task reopens through fresh K authorization without changing address or losing the inbox', async (t) => {
  let failOnce = true;
  const f = setup(t, {
    beforeReceive(frame) {
      if (frame.type === 'fetch' && failOnce) {
        failOnce = false;
        throw Object.assign(new Error('ended task'), {
          code: 'shared.revoked',
        });
      }
    },
  });
  const before = await f.manager.setReceive(f.binding, true);
  f.deliveries.push(f.delivery());
  await f.manager.pump();
  assert.equal(f.active.size, 0);
  await f.manager.pump();
  assert.equal((await f.manager.status(f.binding)).address, before.address);
  assert.equal(
    f.active.size,
    0,
    'each completed background operation releases its ordinary parent and message child',
  );
  assert.equal(f.calls.filter(([name]) => name === 'prompt').length, 1);
  assert.equal(f.store.snapshot().state.durable.resumeCursor, '1');
  assert.equal(
    f.requests.filter((frame) => frame.type === 'receive_set').length,
    1,
  );
});

test('the finite background ordinary parent stays live through native durable prompt and pending signed receipt, then releases', async (t) => {
  let entered, release;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const f = setup(t, {
    beforeReceive: async (frame) => {
      if (frame.type === 'receipt') {
        entered();
        await held;
      }
    },
  });
  await f.manager.setReceive(f.binding, true);
  assert.equal(
    f.active.size,
    0,
    'the persisted receive preference is not a permanent admission',
  );
  f.deliveries.push(f.delivery());
  const pending = f.manager.pump();
  try {
    await ready;
    const active = [...f.active.values()];
    assert.equal(
      active.filter((row) => row.scopes.includes('task.execute')).length,
      1,
    );
    assert.equal(
      active.filter((row) => row.scopes.includes('message.receive')).length,
      1,
    );
    assert.equal(f.calls.filter(([name]) => name === 'prompt').length, 1);
    assert.ok(
      Object.values(f.store.snapshot().state.durable.inbound).some(
        (row) => row.stage === 'accepted',
      ),
    );
  } finally {
    release();
  }
  await pending;
  await f.manager.status(f.binding);
  assert.equal(f.active.size, 0);
  assert.equal(f.store.snapshot().state.durable.resumeCursor, '1');
});

test('旧会话的接收授权先关闭并同步，手动重开后产生独立新代次', async (t) => {
  const f = setup(t);
  const old = await f.openReceiver();
  await old.reconcile(true);
  await old.close();
  const store = await f.preferenceStore.open();
  await store.commit({
    version: 1,
    entries: { [f.binding.sessionId]: { binding: f.binding, enabled: true } },
  });
  await store.close();
  await f.manager.start();
  const read = () => f.preferenceStore.snapshot().entries[f.binding.sessionId];
  assert.equal(f.preferenceStore.snapshot().version, 2);
  assert.equal(read().enabled, false);
  assert.equal(read().reset, true);
  assert.equal((await f.manager.status(f.binding)).receiveEnabled, false);
  assert.equal(f.manager.isReceiveReady(), false);
  await f.manager.pump();
  assert.equal(
    f.requests.some((x) => x.type === 'fetch'),
    false,
  );
  assert.equal(f.requests.at(-1).enabled, false);
  assert.equal(read().reset, false);
  await f.manager.setReceive(f.binding, true);
  assert.equal(f.requests.at(-1).enabled, true);
  const enabled = read();
  assert.ok(enabled.since > 0);
  await f.manager.setReceive(f.binding, false);
  await f.manager.setReceive(f.binding, true);
  assert.notEqual(read().revision, enabled.revision);
  assert.ok(read().since >= enabled.since);
});

test('立即重开也须先确认旧版收件已关闭，再以新代次接收', async (t) => {
  const f = setup(t);
  const old = await f.openReceiver();
  await old.reconcile(true);
  await old.close();
  const store = await f.preferenceStore.open();
  await store.commit({
    version: 1,
    entries: { [f.binding.sessionId]: { binding: f.binding, enabled: true } },
  });
  await store.close();
  const current = await f.manager.setReceive(f.binding, true);
  assert.equal(current.receiveEnabled, true);
  assert.deepEqual(
    f.requests.filter((x) => x.type === 'receive_set').map((x) => x.enabled),
    [true, false, true],
  );
  assert.equal(
    f.requests.some((x) => x.type === 'fetch'),
    false,
  );
  const before =
    f.preferenceStore.snapshot().entries[f.binding.sessionId].revision;
  await Promise.all([
    f.manager.setReceive(f.binding, false),
    f.manager.setReceive(f.binding, true),
  ]);
  const result = await f.manager.status(f.binding);
  assert.equal(result.receiveEnabled, true);
  assert.equal(result.pending, false);
  assert.notEqual(
    f.preferenceStore.snapshot().entries[f.binding.sessionId].revision,
    before,
  );
  assert.deepEqual(
    f.requests.filter((x) => x.type === 'receive_set').map((x) => x.enabled),
    [true, false, true, false, true],
  );
});
