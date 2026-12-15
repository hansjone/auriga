import {
  BeforeNetworkDispatch,
  createBrokerNetworkPort,
} from '../../src/network/broker-port.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openLedger } from '../../src/network/host/ledger.js';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createFileLedgerStore,
  createMemoryLedgerStore,
} from '../../src/network/host/store.js';
import { IDENTITY } from './host/fixtures.js';
import { canonicalize } from '../../src/network/trust/jcs.js';
import {
  createDurableOutbox,
  saveProducerEpoch,
} from '../../src/network/durable/outbox.js';

const request = () => ({
  kind: 'message',
  intent: 'information',
  durability: 'durable',
  dispatch_mode: 'atomic',
  ttl: 60,
  to: { version: 1, realm: '2', node: '65', local: '1', type: 'session' },
  body: { subtype: 'text', text: '耐久消息' },
  source: { source_binding: 'source-1' },
  idempotency: { producer_epoch: '42', key: 'original-key' },
});
async function fixture(t) {
  let fail = false;
  const store = createMemoryLedgerStore({
    beforeCommit() {
      if (fail) throw new Error('storage failed');
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  t.after(() => ledger.close());
  await saveProducerEpoch(ledger, '42');
  return {
    store,
    ledger,
    fail() {
      fail = true;
    },
  };
}
test('提交前耐久保存完整原请求与来源；同键返回完整原结果且异体拒绝', async (t) => {
  const { store, ledger } = await fixture(t);
  let calls = 0;
  const original = request();
  const raw =
    '{"status":"platform_stored","message_id":"message-1","optional":{"kept":true}}';
  const outbox = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit(value) {
      calls++;
      const saved = Object.values(store.snapshot().durable.submissions)[0];
      assert.deepEqual(
        saved.request,
        original,
        'original SubmitRequest must be durable before HTTPS',
      );
      assert.equal(saved.bindingId, 'binding-1');
      assert.deepEqual(value, original);
      return Buffer.from(raw);
    },
  });
  assert.equal(
    canonicalize(await outbox.send(original, 'binding-1')),
    canonicalize(JSON.parse(raw)),
  );
  assert.equal(
    canonicalize(await outbox.send(original, 'binding-1')),
    canonicalize(JSON.parse(raw)),
  );
  assert.equal(calls, 1);
  await assert.rejects(
    outbox.send(
      { ...original, body: { subtype: 'text', text: 'changed' } },
      'binding-1',
    ),
    /conflict/,
  );
});
test('确认丢失后重建 outbox 复用原请求身份；producer_epoch 跨重连不可替换', async (t) => {
  const { ledger } = await fixture(t);
  const original = request();
  const broken = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit() {
      throw new Error('reply lost');
    },
  });
  await assert.rejects(broken.send(original, 'binding-1'), /reply lost/);
  await saveProducerEpoch(ledger, '42');
  await assert.rejects(saveProducerEpoch(ledger, '43'), /producer epoch/);
  const seen = [];
  const recovered = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit(value) {
      seen.push(value);
      return Buffer.from(
        '{"status":"platform_stored","message_id":"original"}',
      );
    },
  });
  await recovered.recover();
  assert.deepEqual(seen, [original]);
});
test('持久保存失败禁止联网，不能称已提交', async (t) => {
  const { ledger, fail } = await fixture(t);
  fail();
  let called = false;
  const outbox = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit() {
      called = true;
      return Buffer.from('{}');
    },
  });
  await assert.rejects(outbox.send(request(), 'binding-1'));
  assert.equal(called, false);
});

test('cancellation during persistence never replays the unsent text', async (t) => {
  const execution = new AbortController();
  const store = createMemoryLedgerStore({
    beforeCommit(state) {
      if (Object.keys(state.durable?.submissions ?? {}).length)
        execution.abort();
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await saveProducerEpoch(ledger, '42');
  const options = {
    ledger,
    assertCurrent() {},
    async submit() {
      assert.fail('cancelled submission');
    },
  };
  await assert.rejects(
    createDurableOutbox(options).send(request(), 'b', execution.signal),
    { name: 'AbortError' },
  );
  await ledger.close();
  const restarted = await openLedger({ store, identity: IDENTITY });
  t.after(() => restarted.close());
  let calls = 0;
  await createDurableOutbox({
    ...options,
    ledger: restarted,
    async submit() {
      calls++;
    },
  }).recover();
  assert.equal(calls, 0);
  assert.equal(
    Object.values(restarted.peek().durable.submissions)[0].recovery,
    'cancelled',
  );
});

test('concurrent producers share the last available slot', async (t) => {
  const { ledger } = await fixture(t);
  await ledger.update((d) => {
    for (let i = 0; i < 127; i++) {
      const r = request();
      r.idempotency.key = 'old' + i;
      d.durable.submissions[
        canonicalize(['source-1', '42', r.idempotency.key])
      ] = {
        request: r,
        bindingId: 'b',
        sourceSnapshot: null,
        result: null,
        expiresAt: Date.now() + 60000,
      };
    }
  });
  let attempts = 0;
  const box = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit() {
      attempts++;
      throw new Error('lost');
    },
  });
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) => {
      const r = request();
      r.idempotency.key = 'new' + i;
      return box.send(r, 'b');
    }),
  );
  assert.equal(attempts, 1);
  assert.equal(
    results.filter((v) => v.reason?.code === 'network.overloaded').length,
    7,
  );
  assert.equal(Object.keys(ledger.peek().durable.submissions).length, 128);
});
test('expired and interrupted requests only query their original result', async (t) => {
  const { ledger } = await fixture(t);
  let time = 0;
  const seen = [];
  const execution = new AbortController();
  const box = createDurableOutbox({
    ledger,
    assertCurrent() {},
    now: () => time,
    async submit(r) {
      seen.push(r);
      if (r.idempotency.key === 'cancel' && !r.lookup_only) execution.abort();
      if (!r.lookup_only) throw new Error('lost');
      return Buffer.from('{"status":"platform_stored","message_id":"saved"}');
    },
  });
  await assert.rejects(box.send(request(), 'b'), /lost/);
  time = 60001;
  assert.equal((await box.send(request(), 'b')).message_id, 'saved');
  const cancelled = request();
  cancelled.idempotency.key = 'cancel';
  await assert.rejects(box.send(cancelled, 'b', execution.signal));
  await box.recover();
  assert.deepEqual(seen, [
    request(),
    { ...request(), lookup_only: true },
    cancelled,
    { ...cancelled, lookup_only: true },
  ]);
});

for (const denial of [null, 'network.unauthorized', 'network.conflict'])
  test(
    'no background resubmission after ' +
      (denial ?? 'cancellable transport failure'),
    async (t) => {
      const { ledger } = await fixture(t);
      const execution = new AbortController(),
        sent = [];
      const box = createDurableOutbox({
        ledger,
        assertCurrent() {},
        async submit(r) {
          sent.push(r);
          if (denial)
            throw Object.assign(new Error('denied'), {
              code: denial,
              retryable: false,
            });
          throw new Error('transport');
        },
      });
      await assert.rejects(box.send(request(), 'b', execution.signal));
      execution.abort();
      await box.recover();
      assert.deepEqual(
        sent,
        denial ? [request()] : [request(), { ...request(), lookup_only: true }],
      );
    },
  );

const populate = (ledger, n, fence) =>
  ledger.update((d) => {
    for (let i = 0; i < n; i++) {
      const r = request();
      r.idempotency.key = 'history' + i;
      d.durable.submissions[
        canonicalize(['source-1', '42', r.idempotency.key])
      ] = {
        request: r,
        bindingId: 'b',
        sourceSnapshot: null,
        expiresAt: 1000,
        operation: i.toString(16).padStart(64, '0'),
        inputDigest: 'e'.repeat(64),
        result: JSON.stringify({
          status: 'platform_stored',
          message_id: String(i),
        }),
      };
    }
  }, fence);
test('post-commit fence failure keeps the old in-memory revision and archive together', async () => {
  let writing = false;
  const store = createMemoryLedgerStore({
    beforeCommit: () => {
      writing = true;
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await saveProducerEpoch(ledger, '42');
  const before = ledger.read();
  writing = false;
  await assert.rejects(
    populate(ledger, 128, () => {
      if (writing) throw new Error('session ended');
    }),
    /session ended/,
  );
  assert.deepEqual(ledger.read(), before);
  assert.equal(ledger.archivedOperation('0'.repeat(64)), undefined);
  await ledger.close();
  const reopened = await openLedger({ store, identity: IDENTITY });
  assert.equal(Object.keys(reopened.read().durable.submissions).length, 128);
  await reopened.close();
});
test('immutable history responds to old native calls and original keys after restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'outbox-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createFileLedgerStore({ dir });
  const first = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await saveProducerEpoch(first, '42');
  await populate(first, 260);
  assert.equal(Object.keys(first.peek().durable.submissions).length, 4);
  await first.close();
  const manifest = JSON.parse(await readFile(join(dir, 'ledger.json'), 'utf8'));
  assert.equal(manifest.version, 4);
  assert.equal(manifest.refs.length, 2);
  for (const refs of [manifest.refs.slice(1), manifest.refs.toReversed()]) {
    await writeFile(
      join(dir, 'ledger.json'),
      JSON.stringify({ ...manifest, refs }),
    );
    await assert.rejects(openLedger({ store, identity: IDENTITY }));
  }
  await writeFile(join(dir, 'ledger.json'), JSON.stringify(manifest));
  const ledger = await openLedger({ store, identity: IDENTITY });
  assert.equal(Object.keys(ledger.read().durable.submissions).length, 260);
  const saved = ledger.archivedOperation('0'.repeat(64));
  const box = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit() {
      assert.fail('resubmitted');
    },
  });
  assert.equal((await box.send(saved.request, 'b')).message_id, '0');
  saved.request.body.text = 'changed';
  await assert.rejects(box.send(saved.request, 'b'), /conflict/);
  await ledger.update(() => {});
  await ledger.close();
  const block = join(dir, 'history-' + manifest.refs[0] + '.json');
  await writeFile(block, '{}');
  await assert.rejects(openLedger({ store, identity: IDENTITY }));
  await rm(block);
  await assert.rejects(openLedger({ store, identity: IDENTITY }));
});
test('orphan blocks after a failed manifest commit do not replace the previous snapshot', async () => {
  let fail = false;
  const store = createMemoryLedgerStore({
    beforeCommit() {
      if (fail) throw new Error('failed write');
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await saveProducerEpoch(ledger, '42');
  await populate(ledger, 127);
  fail = true;
  await assert.rejects(populate(ledger, 128), /failed write/);
  await ledger.close();
  const restored = await openLedger({ store, identity: IDENTITY });
  assert.equal(Object.keys(restored.read().durable.submissions).length, 127);
  await restored.close();
});

for (const phase of ['session', 'authentication', 'dispatched'])
  test('temporary broker failure during ' + phase, async (t) => {
    const { ledger } = await fixture(t);
    let transient = true,
      dispatched = 0;
    const check = (where) => {
      if (transient && phase === where)
        throw Object.assign(new Error('common.unavailable'), {
          code: 'common.unavailable',
        });
    };
    const port = createBrokerNetworkPort({
      contexts: {
        session() {
          check('session');
          return { executionContextId: 'id' };
        },
        validSession: () => true,
      },
      broker: {
        state: { subscribeInvalidation: () => () => {}, fence: () => () => {} },
        async call(_op, _request, { onDispatch }) {
          check('authentication');
          onDispatch();
          dispatched++;
          check('dispatched');
          return {
            body: Buffer.from(
              '{"status":"platform_stored","message_id":"sent"}',
            ),
          };
        },
      },
    });
    t.after(() => port.close());
    const submitted = [];
    const box = createDurableOutbox({
      ledger,
      assertCurrent() {},
      async submit(r, signal) {
        submitted.push(r);
        return port.submit('native', Buffer.from(JSON.stringify(r)), signal);
      },
    });
    const signal = new AbortController().signal;
    await assert.rejects(
      box.send(request(), 'b', signal),
      /common.unavailable/,
    );
    transient = false;
    if (phase === 'dispatched') {
      await box.recover();
      assert.equal(submitted[1].lookup_only, true);
    } else {
      await box.recover();
      assert.equal(submitted.length, 1);
      assert.equal((await box.send(request(), 'b', signal)).message_id, 'sent');
      assert.deepEqual(submitted, [request(), request()]);
      assert.equal(dispatched, 1);
    }
  });

test('reconnect queued during manual transition never re-admits the operation', async (t) => {
  let queued,
    box,
    attempts = 0;
  const store = createMemoryLedgerStore({
    beforeCommit(state) {
      if (
        Object.values(state.durable?.submissions ?? {})[0]?.recovery ===
        'manual'
      )
        queued = box.recover();
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  t.after(() => ledger.close());
  await saveProducerEpoch(ledger, '42');
  box = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit() {
      if (++attempts === 1) throw new BeforeNetworkDispatch();
      return Buffer.from('{"status":"platform_stored","message_id":"sent"}');
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(box.send(request(), 'b', signal), BeforeNetworkDispatch);
  assert.ok(queued);
  await queued;
  assert.equal(attempts, 1);
  assert.equal((await box.send(request(), 'b', signal)).message_id, 'sent');
  assert.equal(attempts, 2);
});

test('对端占用线程时只重试明确拒绝的远程回传，同键同内容并复核来源', async (t) => {
  const { ledger } = await fixture(t);
  const frame = {
    ...request(),
    thread_id: 'thread',
    body: { ...request().body, state: 'auriga_remote_v1' },
  };
  let rechecked = false;
  const calls = [];
  const outbox = createDurableOutbox({
    ledger,
    assertCurrent() {},
    async submit(value) {
      calls.push(globalThis.structuredClone(value));
      if (calls.length === 1) {
        value.body.text = 'changed by transport';
        throw Object.assign(new Error('busy'), { code: 'network.conflict' });
      }
      return Buffer.from('{"status":"platform_stored"}');
    },
  });
  await outbox.send(frame, 'binding-1', undefined, () => {
    if (calls.length === 1) rechecked = true;
  });
  assert.deepEqual(calls, [frame, frame]);
  assert.equal(rechecked, true);
});

test('线程冲突不重放任务、普通消息、结果不明或已撤销的回传', async (t) => {
  for (const mode of [
    'task',
    'ordinary',
    'ambiguous',
    'revoked',
    'cancelled',
    'limit',
  ]) {
    const { ledger } = await fixture(t);
    const frame = {
      ...request(),
      thread_id: 'thread',
      body: { ...request().body, state: 'auriga_remote_v1' },
    };
    if (mode === 'task') frame.intent = 'request';
    if (mode === 'ordinary') delete frame.body.state;
    const controller = new AbortController();
    let calls = 0;
    const outbox = createDurableOutbox({
      ledger,
      assertCurrent() {},
      async submit() {
        calls++;
        if (mode === 'cancelled') controller.abort();
        if (mode === 'ambiguous') throw new Error('lost reply');
        throw Object.assign(new Error('busy'), { code: 'network.conflict' });
      },
    });
    await assert.rejects(
      outbox.send(frame, 'binding-1', controller.signal, () => {
        if (mode === 'revoked' && calls) throw new Error('revoked');
      }),
    );
    assert.equal(calls, mode === 'limit' ? 3 : 1, mode);
  }
});
