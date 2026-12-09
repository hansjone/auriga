import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createBroker } from '../src/local/broker.js';
import { bindLocalUacProof } from '../src/local/uac/platform-proof.js';

test('backend local proof lease renews, changes immediately and withdraws on close without page exposure', async () => {
  let credential = {
      generation: randomUUID(),
      empNo: '001Ab',
      token: 'synthetic-secret',
    },
    listener,
    tick,
    cleared = false,
    unsubscribed = false;
  const sent = [];
  const identity = {
    proofCredentials: () => credential,
    subscribe(fn) {
      listener = fn;
      return () => {
        unsubscribed = true;
      };
    },
  };
  const stop = bindLocalUacProof({
    identity,
    broker: {
      async localUac(value) {
        sent.push(value);
      },
    },
    setTimer(fn, ms) {
      assert.equal(ms, 10000);
      tick = fn;
      return { unref() {} };
    },
    clearTimer() {
      cleared = true;
    },
  });
  assert.equal(sent.length, 1);
  await stop.flush(); // shares the initial delivery; a later tick renews it
  tick();
  assert.equal(sent.length, 2);
  const original = credential.generation;
  credential = { ...credential, generation: randomUUID(), empNo: '002Cd' };
  listener();
  assert.notEqual(sent.at(-1).generation, original);
  credential = null;
  listener();
  assert.equal(sent.at(-1), null);
  stop();
  assert.equal(cleared, true);
  assert.equal(unsubscribed, true);
  const count = sent.length;
  tick();
  assert.equal(sent.length, count);
});

test('a disconnected platform never changes the valid local identity', async () => {
  const credential = {
    generation: randomUUID(),
    empNo: '001Ab',
    token: 'synthetic-secret',
  };
  let tick;
  const stop = bindLocalUacProof({
    identity: { proofCredentials: () => credential, subscribe: () => () => {} },
    broker: {
      async localUac() {
        throw new Error('offline');
      },
    },
    setTimer(fn) {
      tick = fn;
      return { unref() {} };
    },
    clearTimer() {},
  });
  tick();
  await Promise.resolve();
  await assert.rejects(stop.flush(), { code: 'common.unavailable' });
  assert.equal(credential.empNo, '001Ab');
  stop();
  await Promise.resolve();
});

function signal() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { resolve, promise };
}

// Real broker, subscription handshake and guarded IPC dispatch; no QR/UI timers.
async function disconnectedFixture(
  acknowledge = () => {},
  acknowledgeLogout = () => {},
) {
  const epoch = randomUUID(),
    subscribed = signal(),
    allowSubscription = signal();
  let discoveries = 0,
    ready = false,
    failLogout = false,
    dropConnection,
    listener,
    timer,
    pushSnapshot,
    state = 'signed_out',
    revision = 0,
    credential = null;
  let identity = {
    tenantId: randomUUID(),
    memberId: randomUUID(),
    deviceId: randomUUID(),
    providerId: randomUUID(),
  };
  const calls = [];
  const snapshot = () => ({
    protocolVersion: 1,
    shellEpoch: epoch,
    revision,
    state,
    ...(state === 'authenticated' ? { identity } : {}),
    expiresAt: new Date(Date.now() + 25000).toISOString(),
  });
  const broker = await createBroker({
    ipc: {
      async call(command) {
        if (command.action === 'snapshot') {
          discoveries++;
          if (!ready) throw Error('not ready');
          return {
            requestId: command.requestId,
            type: 'snapshot',
            snapshot: snapshot(),
          };
        }
        if (command.action === 'logout') {
          if (failLogout) {
            failLogout = false;
            dropConnection();
            throw new Error('logout was not delivered');
          }
          await acknowledgeLogout();
          state = 'signed_out';
          revision++;
          return {
            requestId: command.requestId,
            type: 'snapshot',
            snapshot: snapshot(),
          };
        }
        assert.equal(command.path, '/host/local-uac');
        calls.push(command.body);
        await acknowledge(command.body.credential);
        return { body: { requestId: command.requestId, shellEpoch: epoch } };
      },
      async subscribe(command, next) {
        dropConnection = () => next(undefined);
        subscribed.resolve();
        await allowSubscription.promise;
        pushSnapshot = () =>
          next({
            requestId: command.requestId,
            type: 'snapshot',
            snapshot: snapshot(),
          });
        pushSnapshot();
      },
      close() {},
    },
    validate() {},
  });
  const stop = bindLocalUacProof({
    identity: {
      proofCredentials: () => credential && { ...credential },
      subscribe(fn) {
        listener = fn;
        return () => {};
      },
    },
    broker,
    setTimer(fn) {
      timer = fn;
      return { unref() {} };
    },
    clearTimer() {},
  });
  ready = true;
  return {
    broker,
    calls,
    stop,
    subscribed,
    allowSubscription,
    discoveries: () => discoveries,
    dropConnection: () => dropConnection(),
    failLogout() {
      failLogout = true;
    },
    switchMember() {
      identity = { ...identity, memberId: randomUUID() };
      revision++;
    },
    refreshProfile() {
      identity = { ...identity, displayName: 'Updated profile' };
      revision++;
    },
    tick: () => timer(),
    transition(next) {
      state = next;
      revision++;
      pushSnapshot();
    },
    set(next) {
      credential = next;
      listener();
    },
    close() {
      stop();
      broker.close();
    },
  };
}
const proof = () => ({
  generation: randomUUID(),
  empNo: '001Ab',
  token: 'synthetic',
});

test('proof ticks skip an acknowledged credential only on the current authenticated peer', async () => {
  let credential = proof();
  let listener, peerReady, tick;
  let state = 'authenticated';
  let reject = false;
  let now = 0;
  const sent = [];
  const stop = bindLocalUacProof({
    identity: {
      proofCredentials: () => credential && { ...credential },
      subscribe(fn) {
        listener = fn;
        return () => {};
      },
    },
    broker: {
      state: {
        ipcReady: () => true,
        current: () => ({ state }),
        subscribeReady(fn) {
          peerReady = fn;
          return () => {};
        },
      },
      async localUac(value) {
        sent.push(value);
        if (reject) throw new Error('delivery failed');
      },
    },
    setTimer(fn) {
      tick = fn;
      return { unref() {} };
    },
    clearTimer() {},
    monotonic: () => now,
  });
  try {
    await nextTurn();
    tick();
    assert.deepEqual(sent, [credential]);
    reject = true;
    peerReady();
    await nextTurn();
    assert.deepEqual(sent, [credential, credential]);
    reject = false;
    tick();
    await nextTurn();
    assert.equal(sent.length, 3, 'new peer must acknowledge its own delivery');
    tick();
    assert.equal(sent.length, 3);
    await stop.flush();
    assert.equal(sent.length, 4, 'explicit flush still delivers immediately');
    listener();
    await nextTurn();
    assert.equal(
      sent.length,
      5,
      'identity notification still delivers immediately',
    );
    credential = { ...credential, token: 'rotated-synthetic' };
    tick();
    await nextTurn();
    assert.equal(sent.length, 6);
    assert.deepEqual(sent.at(-1), credential);
    now = 10_050;
    tick();
    assert.equal(sent.length, 6, 'a slightly late first tick is skipped');
    now = 20_100;
    tick();
    await nextTurn();
    assert.equal(
      sent.length,
      7,
      'proof is renewed before the 30s lease expires',
    );
    state = 'signed_out';
    tick();
    assert.equal(
      sent.length,
      8,
      'proof is renewed when authentication is needed again',
    );
    credential = null;
    listener();
    await nextTurn();
    assert.equal(sent.length, 9);
    assert.equal(sent.at(-1), null);
    state = 'authenticated';
    now = 60_000;
    tick();
    assert.equal(
      sent.length,
      9,
      'withdrawn credentials have no lease to renew',
    );
  } finally {
    stop();
  }
});

test('an authenticated peer leaving that state receives proof immediately without discovery', async (t) => {
  const f = await disconnectedFixture();
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.transition('authenticated');
  const credential = proof();
  f.set(credential);
  await f.stop.flush();
  const discoveries = f.discoveries();
  const before = f.calls.length;
  f.transition('signed_out');
  await nextTurn();
  assert.equal(f.calls.length, before + 1);
  assert.deepEqual(f.calls.at(-1).credential, credential);
  f.transition('unreachable');
  await nextTurn();
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.discoveries(), discoveries);
});

test('scan expedites discovery, shares one send with retry/ticks, and renews on a new peer', async (t) => {
  const f = await disconnectedFixture();
  t.after(f.close);
  const fresh = proof();
  f.set(fresh);
  const explicit = f.stop.flush();
  await f.subscribed.promise;
  assert.equal(f.broker.state.ipcReady(), false);
  f.tick();
  f.set({ ...fresh });
  assert.equal(f.calls.length, 0);
  f.allowSubscription.resolve();
  await explicit;
  assert.deepEqual(
    f.calls.map((x) => x.credential),
    [fresh],
  );
  assert.equal(f.discoveries(), 2);
  await f.broker.state.connect();
  assert.deepEqual(
    f.calls.map((x) => x.credential),
    [fresh, fresh],
  );
  assert.ok(f.calls[1].sequence > f.calls[0].sequence);
});

test('logout while discovery is pending suppresses stale proof even after a later scan', async (t) => {
  const f = await disconnectedFixture();
  t.after(f.close);
  f.set(proof());
  const old = f.stop.flush();
  await f.subscribed.promise;
  f.set(null);
  await assert.rejects(f.stop.flush(), { code: 'common.unauthenticated' });
  const fresh = proof();
  f.set(fresh);
  const newest = f.stop.flush();
  f.allowSubscription.resolve();
  await assert.rejects(old, { code: 'common.conflict' });
  await newest;
  assert.deepEqual(
    f.calls.map((x) => x.credential),
    [null, fresh],
  );
});

test('queued dispatch fenced on logout; explicit disconnect never becomes manual reconnect', async (t) => {
  const f = await disconnectedFixture();
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.set(proof());
  const stale = f.stop.flush();
  f.set(null);
  await assert.rejects(stale, { code: 'common.conflict' });
  assert.ok(f.calls.every((x) => x.credential === null));
  f.broker.state.disconnect();
  const discoveries = f.discoveries();
  f.set(proof());
  await assert.rejects(f.stop.flush(), { code: 'common.unavailable' });
  assert.equal(f.discoveries(), discoveries);
});

test('an active local proof resumes discovery after cloud logout and lost IPC', async (t) => {
  const f = await disconnectedFixture();
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.transition('authenticated');
  const credential = proof();
  f.set(credential);
  await f.stop.flush();
  f.set(null);
  await f.broker.state.command('logout');
  f.dropConnection();
  const discoveries = f.discoveries();
  await f.broker.state.recoverConnection();
  assert.equal(f.discoveries(), discoveries);
  f.set(credential);
  await f.stop.flush();
  assert.equal(f.broker.state.ipcReady(), true);
  assert.equal(f.discoveries(), discoveries + 1);
  assert.deepEqual(f.calls.at(-1).credential, credential);
});

test('an active local proof can recover when the logout command never reached the peer', async (t) => {
  const replay = signal();
  const confirm = signal();
  const f = await disconnectedFixture(undefined, () => {
    replay.resolve();
    return confirm.promise;
  });
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.transition('authenticated');
  f.failLogout();
  await assert.rejects(
    f.broker.state.command('logout'),
    /logout was not delivered/,
  );
  const discoveries = f.discoveries();
  await f.broker.state.recoverConnection();
  assert.equal(f.discoveries(), discoveries);
  f.refreshProfile();
  await f.broker.state.connect(true);
  assert.equal(f.discoveries(), discoveries + 1);
  assert.equal(f.broker.state.current(), undefined);
  assert.equal(f.broker.state.authorization(), null);
  const credential = proof();
  const priorProofs = f.calls.length;
  f.set(credential);
  const flush = f.stop.flush();
  try {
    await replay.promise;
    assert.equal(f.broker.state.current(), undefined);
    assert.equal(f.broker.state.authorization(), null);
    assert.throws(() => f.broker.state.fence(), {
      code: 'common.unauthenticated',
    });
    assert.equal(f.calls.length, priorProofs);
  } finally {
    confirm.resolve();
    await flush;
  }
  assert.equal(f.broker.state.ipcReady(), true);
  assert.equal(f.broker.state.current().state, 'signed_out');
  assert.equal(f.discoveries(), discoveries + 2);
  assert.deepEqual(f.calls.at(-1).credential, credential);
});

test('a subscription update cannot reinstate authorization during cloud logout', async (t) => {
  const started = signal();
  const confirm = signal();
  const f = await disconnectedFixture(undefined, () => {
    started.resolve();
    return confirm.promise;
  });
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.transition('authenticated');
  const logout = f.broker.state.command('logout');
  try {
    await started.promise;
    f.transition('authenticated');
    assert.equal(f.broker.state.current(), undefined);
    assert.equal(f.broker.state.authorization(), null);
  } finally {
    confirm.resolve();
    await logout;
  }
  assert.equal(f.broker.state.current().state, 'signed_out');
});

test('a lost logout does not discard a different platform identity on recovery', async (t) => {
  let replayed = false;
  const f = await disconnectedFixture(undefined, () => {
    replayed = true;
  });
  t.after(f.close);
  f.allowSubscription.resolve();
  await f.broker.state.connect();
  f.transition('authenticated');
  f.failLogout();
  await assert.rejects(
    f.broker.state.command('logout'),
    /logout was not delivered/,
  );
  f.switchMember();
  f.set(proof());
  await assert.rejects(f.stop.flush(), { code: 'common.unavailable' });
  assert.equal(replayed, false);
  assert.equal(f.broker.state.current(), undefined);
  assert.equal(f.broker.state.authorization(), null);
});

test('logout withdraws without waiting for old acknowledgment; late success cannot satisfy retry', async (t) => {
  const started = signal(),
    ack = signal();
  const first = proof();
  const f = await disconnectedFixture((sent) => {
    if (sent?.token !== first.token) return;
    started.resolve();
    return ack.promise;
  });
  t.after(f.close);
  f.allowSubscription.resolve();
  f.set(first);
  const stale = f.stop.flush();
  await started.promise;
  f.set(null);
  await Promise.resolve(); // let receive() dispatch the withdrawal before the new scan
  const fresh = { ...first, token: 'renewed' };
  f.set(fresh);
  await f.stop.flush();
  assert.deepEqual(
    f.calls.map((x) => x.credential),
    [first, null, fresh],
  );
  assert.ok(
    f.calls[0].sequence < f.calls[1].sequence &&
      f.calls[1].sequence < f.calls[2].sequence,
  );
  ack.resolve();
  await assert.rejects(stale, { code: 'common.conflict' });
});
