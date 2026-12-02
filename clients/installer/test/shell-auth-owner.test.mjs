import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { setImmediate as flush } from 'node:timers/promises';
import { createShellAuthOwner } from '../runtime/shell-auth-owner.mjs';
import { shellAuthFailureReason } from '../runtime/shell-auth.mjs';

function fixture(start, options = {}) {
  let clock = 0;
  const timers = new Map();
  const owner = createShellAuthOwner({
    start,
    now: () => clock,
    schedule(fn, ms) {
      const key = {};
      timers.set(key, { fn, ms });
      return key;
    },
    cancel(key) {
      timers.delete(key);
    },
    ...options,
  });
  return {
    owner,
    timers,
    advance(ms) {
      clock += ms;
    },
    async fire(ms) {
      assert.equal(timers.size, 1);
      const [[key, timer]] = timers;
      assert.equal(timer.ms, ms);
      clock += ms;
      timers.delete(key);
      timer.fn();
      await flush();
    },
  };
}
function peer() {
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    exitCode: null,
    signalCode: null,
    sent: [],
    send(message) {
      this.sent.push(message);
    },
  });
  child.request = (requestId, manualRetry = false) =>
    child.emit('message', {
      aurigaDesktop: 'shell-descriptor-request',
      requestId,
      manualRetry,
    });
  return child;
}

test('background startup backs off to a cap, never relaunches DSH, serves requests after plugin reload', async () => {
  let n = 0;
  const p = peer();
  const f = fixture(async () => {
    if (++n < 10) throw Error('temporary');
    return {
      issueDescriptor(child) {
        assert.equal(child, p);
        return { sequence: n };
      },
      close() {},
    };
  });
  await f.owner.start();
  f.owner.attach(p);
  p.request('initial');
  await flush();
  assert.equal(p.sent[0].error, 'ipc_unavailable');
  for (const ms of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000])
    await f.fire(ms);
  assert.equal(f.timers.size, 0);
  p.request('plugin');
  p.request('reload');
  await flush();
  assert.deepEqual(
    p.sent.slice(1).map((m) => [m.requestId, m.descriptor.sequence]),
    [
      ['plugin', 10],
      ['reload', 10],
    ],
  );
  await f.owner.close();
});

test('manual retry preempts the timer once, joins concurrent attempts and is rate limited', async () => {
  let n = 0;
  const gate = Promise.withResolvers();
  const f = fixture(async (fail) => {
    if (++n === 2) await gate.promise;
    fail('unavailable');
  });
  const p = peer();
  await f.owner.start();
  f.owner.attach(p);
  p.request('a', true);
  p.request('b', true);
  await flush();
  assert.equal(n, 2);
  assert.equal(f.timers.size, 0);
  gate.resolve();
  await flush();
  p.request('c', true);
  p.request('automatic');
  await flush();
  assert.equal(n, 2);
  f.advance(5000);
  p.request('d', true);
  await flush();
  assert.equal(n, 3);
  assert.equal(f.timers.size, 1);
  await f.owner.close();
  assert.equal(f.timers.size, 0);
});

test('known permanent failures remain local-only even on explicit requests', async () => {
  for (const reason of [
    'origin_rejected',
    'helper_missing',
    'not_configured',
    'acl_failed',
    'vault_invalid',
    'component_missing',
    'reparse_rejected',
  ]) {
    let n = 0;
    const f = fixture(async (fail) => {
      n++;
      fail(reason);
    });
    const p = peer();
    await f.owner.start();
    f.owner.attach(p);
    p.request('retry', true);
    await flush();
    assert.equal(n, 1);
    assert.equal(f.timers.size, 0);
    assert.equal(f.owner.failure, reason);
    await f.owner.close();
  }
  assert.equal(
    shellAuthFailureReason(
      Object.assign(new TypeError('invalid URL'), {
        aurigaStartupStage: 'broker',
        code: 'ERR_INVALID_URL',
      }),
    ),
    'origin_rejected',
  );
});

test('old or disconnected children never receive a late descriptor', async () => {
  const issued = [],
    gate = Promise.withResolvers();
  const f = fixture(async () => ({
    issueDescriptor(p) {
      issued.push(p);
      return gate.promise;
    },
    close() {},
  }));
  const a = peer(),
    b = peer();
  await f.owner.start();
  f.owner.attach(a);
  a.request('old');
  f.owner.attach(b);
  a.request('removed');
  b.request('new');
  b.emit('disconnect');
  gate.resolve({ ok: true });
  await flush();
  assert.deepEqual(issued, [a, b]);
  assert.deepEqual(a.sent, []);
  assert.deepEqual(b.sent, []);
  await f.owner.close();
});

test('shutdown drains in-flight recovery, closes late result once and never serves it', async () => {
  const gate = Promise.withResolvers(),
    signal = new AbortController();
  let closed = 0,
    n = 0;
  const f = fixture(
    async (fail) => {
      if (++n === 1) {
        fail('unavailable');
        return;
      }
      return gate.promise;
    },
    { signal: signal.signal },
  );
  const p = peer();
  await f.owner.start();
  f.owner.attach(p);
  p.request('manual', true);
  await flush();
  signal.abort();
  const end = f.owner.close();
  assert.equal(end, f.owner.close());
  gate.resolve({
    close() {
      closed++;
    },
  });
  await end;
  await flush();
  assert.equal(closed, 1);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(p.sent, []);
});

test('unavailable helper is drained before replacement, failure to drain fences the writer', async () => {
  for (const closeFails of [false, true]) {
    let n = 0;
    const gate = Promise.withResolvers();
    const f = fixture(async () =>
      ++n === 1
        ? {
            issueDescriptor() {
              throw Error('shell IPC unavailable');
            },
            close: () => gate.promise,
          }
        : { issueDescriptor: () => ({ generation: 2 }), close() {} },
    );
    const p = peer();
    await f.owner.start();
    f.owner.attach(p);
    p.request('broken');
    await flush();
    p.request('manual', true);
    await flush();
    assert.equal(n, 1);
    assert.equal(f.timers.size, 0);
    if (closeFails) gate.reject(Error('busy'));
    else gate.resolve();
    await flush();
    if (closeFails) {
      assert.equal(f.owner.failure, 'shutdown_failed');
      assert.equal(f.timers.size, 0);
    } else {
      await f.fire(1000);
      p.request('retry');
      await flush();
      assert.equal(p.sent.at(-1).descriptor.generation, 2);
    }
    await f.owner.close();
  }
});
