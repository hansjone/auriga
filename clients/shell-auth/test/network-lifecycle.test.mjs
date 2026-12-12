import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { NetworkProxy } from '../network.mjs';
import { createBrokerNetworkPort } from '../../dsh-plugin/src/network/broker-port.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { encodeReady } from '../../dsh-plugin/src/network/session/frames.js';
import { Streams } from '../streams.mjs';
import { fixture, login, OWNER } from './fixtures.mjs';
import * as core from '../network-core.mjs';
import { signingFixture } from '../../dsh-plugin/test/network/trust/fixtures.js';

async function desktop(t) {
  const f = fixture();
  await login(f);
  const context = f.broker.guard();
  const streams = new Streams(f.broker);
  let peer = true;
  const proxy = new NetworkProxy(
    f.broker,
    {
      peers: new Map(),
      checkPeer() {
        if (!peer) throw Error('peer disconnected');
      },
    },
    streams,
    { core },
  );
  const sent = [];
  const record = {
    owner: OWNER,
    core,
    context,
    registration: {
      tenant: f.identity.tenantId,
      device: f.identity.deviceId,
      realm: '2',
      node: '64',
      systemAddress: 'aur1:2.40.0',
      created: false,
    },
    installation: { realm: '2' },
    ready: { channelNonce: 'nonce-test' },
    epoch: '7',
    until: Date.now() + 3_600_000,
    controller: new AbortController(),
    sources: new Map(),
    pending: new Map(),
    sequence: 0,
    streams: new Set(),
    link: {
      async close() {},
      async send(bytes) {
        sent.push(bytes);
      },
    },
  };
  proxy.links.set(OWNER, record);
  const signal = new AbortController().signal;
  const {
    body: { streamId },
  } = await proxy.execute(
    { operation: 'network_open' },
    {},
    context,
    OWNER,
    signal,
  );
  const args = {
    streamId,
    shellEpoch: context.epoch,
    expectedRevision: context.revision,
  };
  const send = (frame) =>
    proxy.execute(
      { operation: 'network_send' },
      {
        streamId,
        frameWire: Buffer.from(JSON.stringify(frame)).toString('base64'),
      },
      context,
      OWNER,
      signal,
    );
  t.after(async () => {
    proxy.close();
    streams.close();
    await f.broker.close();
  });
  return {
    proxy,
    streams,
    record,
    context,
    args,
    send,
    sent,
    broker: {
      state: {
        subscribeInvalidation: () => () => {},
        fence: () => () => {},
        current: () => ({
          shellEpoch: context.epoch,
          revision: context.revision,
          identity: context.identity,
        }),
      },
      async call(operation, input) {
        if (operation === 'network_open')
          return {
            body: {
              streamId,
              registration: record.registration,
              binding: {
                shellEpoch: context.epoch,
                revision: context.revision,
              },
            },
          };
        return proxy.execute({ operation }, input, context, OWNER, signal);
      },
      async subscribeStream(id, listener) {
        assert.equal(id, streamId);
        streams.subscribe(
          args,
          OWNER,
          (event) => void nextTurn().then(() => listener(event)),
        );
      },
      async streamCommand(input) {
        await nextTurn();
        return streams.command({ ...args, ...input }, OWNER);
      },
    },
    disconnect: () => {
      peer = false;
    },
  };
}

for (const mode of [
  'ready',
  'ordinary',
  'no subscription',
  'no credit',
  'no reader',
  'blocked',
  'partial credit',
  'zero credit',
  'no READY',
  'lost peer',
  'expired',
]) {
  test('idle network lease: ' + mode, async (t) => {
    let mono = 0;
    t.mock.method(performance, 'now', () => mono);
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { streams, record, context, args, disconnect } = await desktop(t);
    const stream =
      mode === 'ordinary'
        ? streams.create(context, OWNER)
        : streams.get(args.streamId, OWNER);
    const input = { ...args, streamId: stream.id };
    const events = [];
    if (mode !== 'no subscription')
      streams.subscribe(input, OWNER, (event) => events.push(event));
    if (mode !== 'no credit')
      void streams.command(
        {
          ...input,
          action: 'credit',
          creditBytes:
            mode === 'zero credit'
              ? 0
              : ['blocked', 'partial credit'].includes(mode)
                ? 1024
                : 65536,
        },
        OWNER,
      );
    if (mode === 'blocked') streams.push(stream, Buffer.alloc(1025));
    if (mode === 'no reader') {
      streams.push(stream, Buffer.from('read once'));
      assert.equal(events.shift().type, 'data');
      assert.equal(stream.reply, undefined);
    }
    if (mode === 'lost peer') disconnect();
    if (mode === 'no READY') delete record.epoch;
    if (mode === 'expired') stream.until = 30000;
    mono = 29999;
    t.mock.timers.tick(29000);
    assert.equal(events.length, 0);
    mono = 30000;
    t.mock.timers.tick(1000);
    if (mode === 'ready' || mode === 'partial credit') {
      mono = 180000;
      t.mock.timers.tick(150000);
      assert.equal(events.length, 0);
      assert.ok(!record.closed);
      streams.push(stream, Buffer.from('available'));
      assert.equal(events[0].type, 'data');
      disconnect();
      mono += 30000;
      t.mock.timers.tick(30000);
      assert.equal(events[1].type, 'error');
    } else if (mode === 'no subscription') assert.ok(stream.terminal);
    else assert.equal(events[0].type, 'error');
    if (mode !== 'ordinary') assert.ok(record.closed);
  });
}

test('planned renewal spreads long lifetimes and waits for an idle slot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  t.mock.method(Math, 'random', () => 0.5);
  const { record, proxy } = await desktop(t);
  record.submitting = 1;
  proxy.scheduleRenewal(record);
  t.mock.timers.tick(3600000 - 22500);
  assert.ok(!record.closed);
  record.submitting = 0;
  const entry = { until: performance.now() + 30000 };
  record.pending.set(randomUUID(), entry);
  t.mock.timers.tick(1000);
  assert.ok(!record.closed);
  entry.settled = true;
  t.mock.timers.tick(1000);
  assert.ok(record.closed);
  assert.ok(Date.now() < record.until);
});

test('short remaining device lifetime is not shortened or extended by in-flight work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { record, proxy } = await desktop(t);
  record.until = Date.now() + 40000;
  record.submitting = 1;
  proxy.scheduleRenewal(record);
  t.mock.timers.tick(39999);
  assert.ok(!record.closed);
  t.mock.timers.tick(1);
  assert.ok(record.closed);
});

test('READY overload cannot open the epoch and only the original READY may retry', async (t) => {
  const { record, proxy, send, sent } = await desktop(t);
  delete record.epoch;
  delete record.ready;
  const signer = await signingFixture();
  record.trust = signer.trust;
  record.core = {
    ...core,
    verifyEnvelopeWithRefresh: (frame, options) =>
      core.verifyEnvelopeWithRefresh(frame, { ...options, now: signer.now }),
  };
  const request = JSON.parse(
    Buffer.from(
      encodeReady({
        requestId: signer.context.requestId,
        channelNonce: signer.context.channelNonce,
        bootId: 'boot-test',
        keysetVersion: '5',
        resumeCursor: '0',
        localHighWater: '0',
        registrationRevision: '0',
        receiptCheckpoint: {
          checkpoint_seq: '0',
          checkpoint_revision: '0',
          summary_digest: 'sha256:' + '0'.repeat(64),
        },
        pendingRegistration: null,
      }),
    ).toString(),
  );
  const refusal = signer.seal(
    {
      app_version: '1.0',
      type: 'error',
      request_id: request.request_id,
      code: 'network.overloaded',
      scope: 'request',
      retryable: true,
      retry_after: null,
    },
    { ...signer.context, nodeIncarnation: 'unbound', epoch: '0' },
  );
  await send(request);
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  for (let i = 0; i < 4; i++) {
    await proxy.receive(record, Buffer.from(JSON.stringify(refusal)));
    assert.equal(record.epoch, undefined);
    await assert.rejects(
      () => send({ ...request, channel_nonce: randomUUID() }),
      { code: 'common.forbidden' },
    );
    await send(request);
  }
  await proxy.receive(record, Buffer.from(JSON.stringify(refusal)));
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  assert.equal(sent.length, 5);
  assert.deepEqual(sent[0], sent[4]);
});

async function fetchFixture(t) {
  const f = await desktop(t);
  const { record } = f;
  const signer = await signingFixture();
  record.incarnation = signer.context.nodeIncarnation;
  record.trust = signer.trust;
  record.core = {
    ...core,
    verifyEnvelopeWithRefresh: (frame, options) =>
      core.verifyEnvelopeWithRefresh(frame, { ...options, now: signer.now }),
  };
  const request = {
    app_version: '1.0',
    type: 'fetch',
    request_id: signer.context.requestId,
    epoch: '7',
    resume_cursor: '0',
    continuation: null,
    max_items: 32,
    max_bytes: 65536,
    held_ids: [],
    paused: [],
    state_barrier: [],
  };
  const refusal = signer.seal({
    app_version: '1.0',
    type: 'error',
    request_id: request.request_id,
    code: 'network.overloaded',
    scope: 'request',
    retryable: true,
    retry_after: null,
  });
  function response(id, overloaded = false) {
    const base = { ...refusal };
    delete base.server_auth;
    return Buffer.from(
      JSON.stringify(
        signer.seal(
          {
            ...base,
            request_id: id,
            code: overloaded ? 'network.overloaded' : 'network.protocol_error',
            retryable: overloaded,
          },
          { ...signer.context, requestId: id },
        ),
      ),
    );
  }
  return { ...f, request, refusal, response };
}

test('an old signed overload cannot reopen a settled FETCH after a terminal reply', async (t) => {
  const { record, proxy, send, sent, request, response } =
    await fetchFixture(t);
  const overload = response(request.request_id, true);
  await send(request);
  await proxy.receive(record, overload);
  await send(request);
  await proxy.receive(record, response(request.request_id));
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  await assert.rejects(() => proxy.receive(record, overload), {
    code: 'common.forbidden',
  });
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  assert.equal(sent.length, 2);
});

test('signed bursts over asynchronous broker IPC stay readable across long idle gaps', async (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { record, proxy, broker, streams, args, request, response } =
    await fetchFixture(t);
  const client = createBrokerNetworkPort({ broker });
  t.after(() => client.close());
  const received = [];
  const port = await client.open((bytes) =>
    received.push(JSON.parse(bytes).request_id),
  );
  const stream = streams.get(args.streamId, OWNER);
  const ids = ['req-one', 'req-two', 'req-three'];
  for (const request_id of ids.slice(0, 2))
    await port.send(Buffer.from(JSON.stringify({ ...request, request_id })));
  await nextTurn();
  await proxy.receive(record, response(ids[0]));
  await proxy.receive(record, response(ids[1]));
  for (let i = 0; i < 5; i++) await nextTurn();
  assert.deepEqual(received, ids.slice(0, 2));
  assert.equal(stream.queued.length, 0);
  assert.ok(stream.reply);
  mono = 180000;
  t.mock.timers.tick(180000);
  assert.ok(!record.closed);
  await port.send(
    Buffer.from(JSON.stringify({ ...request, request_id: ids[2] })),
  );
  await proxy.receive(record, response(ids[2]));
  await nextTurn();
  assert.deepEqual(received, ids);
  await port.close();
  assert.ok(record.closed);
});

test('only a verified overload enables an identical FETCH retry under its original deadline', async (t) => {
  const { record, proxy, send, sent, request, refusal } = await fetchFixture(t);
  await send(request);
  const until = record.pending.get(request.request_id).until;
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  await assert.rejects(() =>
    proxy.receive(
      record,
      Buffer.from(JSON.stringify({ ...refusal, retry_after: 2 })),
    ),
  );
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  await proxy.receive(record, Buffer.from(JSON.stringify(refusal)));
  await assert.rejects(() => send({ ...request, max_items: 16 }), {
    code: 'common.forbidden',
  });
  await send(request);
  assert.equal(record.pending.get(request.request_id).until, until);
  await assert.rejects(() => send(request), { code: 'common.forbidden' });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);

  const late = proxy.receive(record, Buffer.from(JSON.stringify(refusal)));
  const replacement = { ...record.pending.get(request.request_id) };
  record.pending.set(request.request_id, replacement);
  await assert.rejects(late, { code: 'common.forbidden' });
  assert.equal(replacement.retryable, undefined);
});
