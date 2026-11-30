import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNativeModelLifecycle,
  MODEL_KEY_REF,
  MODEL_KEY_BLOCKED,
} from '../../src/ai/native-credentials.js';
import { setImmediate as tick } from 'node:timers/promises';

const fixture = () => {
  let now = 1000000;
  let mono = 0;
  const timers = [];
  const values = new Map();
  const writes = [];
  let calls = 0;
  const credentials = {
    async set(ref, value) {
      values.set(ref, value);
      writes.push(['set', ref]);
    },
    async unset(ref) {
      values.delete(ref);
      writes.push(['unset', ref]);
    },
    async resolve(ref) {
      if (!values.has(ref)) return undefined;
      return { value: values.get(ref) };
    },
  };
  let result = async () => ({
    apiKey: 'test-only-key',
    expiresAt: new Date(now + 259200000).toISOString(),
  });
  const lifecycle = createNativeModelLifecycle({
    broker: {
      modelKey() {
        calls++;
        return result();
      },
    },
    now: () => now,
    monotonicNow: () => mono,
    setTimer(work, delay) {
      const timer = { work, delay, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimer(timer) {
      if (timer) timer.cancelled = true;
    },
  });
  return {
    lifecycle,
    credentials,
    values,
    writes,
    timers,
    get calls() {
      return calls;
    },
    setResult(next) {
      result = next;
    },
    advance(ms) {
      now += ms;
      mono += ms;
    },
    shiftWall(ms) {
      now += ms;
    },
    advanceMono(ms) {
      mono += ms;
    },
  };
};

const activeTimer = (f, delay) =>
  f.timers.filter((x) => !x.cancelled && x.delay === delay).at(-1);

test('native credentials: login supplies one key, repeat login does not need model metadata', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  f.lifecycle.login();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  assert.equal(f.lifecycle.status.available, true);
  assert.equal(f.calls, 1);
  assert.ok(f.timers.some((x) => x.delay === 259140000));
  await f.lifecycle.logout();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  assert.equal(f.lifecycle.status.available, false);
});

test('native credentials: logout fences delayed key and does not install it later', async () => {
  const f = fixture();
  const pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  await f.lifecycle.attach(f.credentials);
  f.lifecycle.login();
  await f.lifecycle.logout();
  pending.resolve({
    apiKey: 'test-only-late-key',
    expiresAt: new Date(2000000).toISOString(),
  });
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: rotation updates native key and expiry removes failed-renewal key', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  f.lifecycle.login();
  await tick();
  f.advance(259140000);
  f.setResult(async () => ({
    apiKey: 'test-only-rotated-key',
    expiresAt: new Date(1000000 + 259140000 + 259200000).toISOString(),
  }));
  f.timers.find((x) => x.delay === 259140000).work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-rotated-key');
  f.setResult(async () => {
    throw new Error('private provider error');
  });
  const activeExpiry = f.timers
    .filter((x) => !x.cancelled && x.delay === 259200000)
    .at(-1);
  f.advance(259200000);
  activeExpiry.work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: stalled key read times out, retries, and discards its late result', async () => {
  const f = fixture(),
    pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  await f.lifecycle.attach(f.credentials);
  f.lifecycle.login();
  await tick();
  f.timers.find((x) => x.delay === 30000 && !x.cancelled).work();
  await tick();
  assert.equal(f.lifecycle.status.available, false);
  f.setResult(async () => ({
    apiKey: 'test-only-retry-key',
    expiresAt: new Date(2000000).toISOString(),
  }));
  f.timers
    .filter((x) => x.delay === 30000 && !x.cancelled)
    .at(-1)
    .work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-retry-key');
  pending.resolve({
    apiKey: 'test-only-late-key',
    expiresAt: new Date(2000000).toISOString(),
  });
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-retry-key');
  await f.lifecycle.close();
});

test('native credentials: old detach cannot remove a newer binding of the same service', async () => {
  const f = fixture();
  const oldDetach = await f.lifecycle.attach(f.credentials);
  f.lifecycle.login();
  await tick();
  const newDetach = await f.lifecycle.attach(f.credentials);
  await oldDetach();
  assert.ok(f.values.has(MODEL_KEY_REF));
  assert.equal(f.lifecycle.status.available, true);
  await newDetach();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: a former runtime cannot delete the replacement runtime key', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  f.lifecycle.login();
  await tick();
  const replacement = fixture();
  await replacement.lifecycle.attach(f.credentials);
  replacement.lifecycle.login();
  await tick();
  await f.lifecycle.close();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  await replacement.lifecycle.close();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
});

test('native credentials: wall rollback cannot extend monotonic expiry', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  f.shiftWall(-3600000);
  f.advanceMono(259200000);
  assert.equal(f.lifecycle.status.available, false);
  activeTimer(f, 259200000).work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: failed refresh retains valid same-account key until actual expiry', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  f.setResult(async () => {
    throw new Error('sensitive error not logged');
  });
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  assert.equal(f.lifecycle.status.available, true);
  assert.equal(f.lifecycle.status.state, 'credential_refresh_pending');
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  f.advance(60000);
  activeTimer(f, 259200000).work();
  await tick();
  assert.equal(f.lifecycle.status.available, false);
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: authority switch fences old response even when new acquisition fails', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  const pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  f.setResult(async () => {
    throw new Error('unreachable');
  });
  const switched = f.lifecycle.syncAuthority('account-b');
  assert.equal(f.lifecycle.status.available, false);
  await switched;
  pending.resolve({
    apiKey: 'old-account',
    expiresAt: new Date(300000000).toISOString(),
  });
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  assert.equal(f.lifecycle.status.available, false);
  await f.lifecycle.close();
});

test('native credentials: suspended refresh keeps expiry timer and rejects late result', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  const pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  f.lifecycle.suspend();
  pending.resolve({
    apiKey: 'late',
    expiresAt: new Date(300000000).toISOString(),
  });
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  assert.equal(f.lifecycle.status.available, true);
  const calls = f.calls;
  f.timers.filter((x) => x.delay === 259140000).forEach((x) => x.work());
  await tick();
  assert.equal(f.calls, calls);
  f.shiftWall(-3600000);
  f.advanceMono(60000);
  activeTimer(f, 259200000).work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: same scope resumes suspended refresh and remains single flight', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  f.lifecycle.suspend();
  const pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  const first = f.lifecycle.syncAuthority('account-a');
  const second = f.lifecycle.syncAuthority('account-a');
  await tick();
  assert.equal(f.calls, 2);
  pending.resolve({
    apiKey: 'resumed',
    expiresAt: new Date(2000000).toISOString(),
  });
  await Promise.all([first, second]);
  assert.equal(f.values.get(MODEL_KEY_REF), 'resumed');
  await f.lifecycle.close();
  f.lifecycle.login();
  await f.lifecycle.syncAuthority('account-b');
  await tick();
  assert.equal(f.calls, 2);
  assert.equal(f.lifecycle.status.state, 'closed');
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
});

test('native credentials: logout immediately revokes status and fences an ongoing store write', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  const writing = Promise.withResolvers();
  const original = f.credentials.set;
  f.credentials.set = async (ref, value) => {
    if (value !== MODEL_KEY_BLOCKED) await writing.promise;
    await original(ref, value);
  };
  const login = f.lifecycle.syncAuthority('account-a');
  await tick();
  const logout = f.lifecycle.logout();
  assert.equal(f.lifecycle.status.available, false);
  writing.resolve();
  await Promise.all([login, logout]);
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  assert.equal(f.timers.filter((x) => !x.cancelled).length, 0);
  await f.lifecycle.close();
});

test('native credentials: stale expiry callback cannot clear a rotated credential', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  const expiredCallback = activeTimer(f, 259200000);
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  f.advance(60000);
  expiredCallback.work();
  await tick();
  assert.equal(f.lifecycle.status.available, true);
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  await f.lifecycle.close();
});

test('native credentials: queued old expiry cannot tombstone a replacement write', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  const expiry = activeTimer(f, 259200000);
  const writing = Promise.withResolvers();
  const original = f.credentials.set;
  f.credentials.set = async (ref, value) => {
    if (value !== MODEL_KEY_BLOCKED) await writing.promise;
    await original(ref, value);
  };
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  f.advance(60000);
  expiry.work();
  writing.resolve();
  await tick();
  assert.equal(f.lifecycle.status.available, true);
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  await f.lifecycle.close();
});

test('native credentials: rollback during acquisition cannot lengthen received key lifetime', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  const pending = Promise.withResolvers();
  f.setResult(() => pending.promise);
  const login = f.lifecycle.syncAuthority('account-a');
  await tick();
  f.advanceMono(1000);
  f.shiftWall(-100000);
  pending.resolve({
    apiKey: 'delayed',
    expiresAt: new Date(1010000).toISOString(),
  });
  await login;
  assert.ok(activeTimer(f, 9000));
  f.advanceMono(9000);
  activeTimer(f, 9000).work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('native credentials: suspension during store write restores the retained key', async () => {
  const f = fixture();
  await f.lifecycle.attach(f.credentials);
  await f.lifecycle.syncAuthority('account-a');
  const writing = Promise.withResolvers();
  const original = f.credentials.set;
  f.credentials.set = async (ref, value) => {
    if (value === 'replacement') await writing.promise;
    await original(ref, value);
  };
  f.setResult(async () => ({
    apiKey: 'replacement',
    expiresAt: new Date(300000000).toISOString(),
  }));
  f.advance(259140000);
  activeTimer(f, 259140000).work();
  await tick();
  f.lifecycle.suspend();
  writing.resolve();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
  assert.equal(f.lifecycle.status.available, true);
  f.advance(60000);
  activeTimer(f, 259200000).work();
  await tick();
  assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
  await f.lifecycle.close();
});

test('deferred route refuses usable keys until armed', async () => {
  const {
    deferNativeModelRoute,
    armNativeModelRoute,
    confirmNativeModelRouteSeal,
    isNativeModelRouteArmed,
    sealNativeModelCredentialReads,
  } = await import('../../src/ai/native-credentials.js');
  const previouslyArmed = isNativeModelRouteArmed();
  deferNativeModelRoute();
  try {
    const f = fixture();
    f.values.set(MODEL_KEY_REF, 'stale-usable-key');
    sealNativeModelCredentialReads(f.credentials);
    assert.equal(
      (await f.credentials.resolve(MODEL_KEY_REF)).value,
      MODEL_KEY_BLOCKED,
    );
    const release = await f.lifecycle.attach(f.credentials);
    f.lifecycle.login();
    await tick();
    assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
    assert.equal(f.lifecycle.status.available, false);
    assert.equal(f.calls, 0);
    armNativeModelRoute();
    await tick();
    // Arm without a confirmed seal must keep the refusal marker.
    assert.equal(f.values.get(MODEL_KEY_REF), MODEL_KEY_BLOCKED);
    assert.equal(f.calls, 0);
    confirmNativeModelRouteSeal();
    armNativeModelRoute();
    await tick();
    assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
    assert.equal(f.lifecycle.status.available, true);
    assert.ok(f.calls >= 1);
    assert.equal(
      (await f.credentials.resolve(MODEL_KEY_REF)).value,
      'test-only-key',
    );
    await release();
    await f.lifecycle.close();
  } finally {
    if (previouslyArmed) {
      confirmNativeModelRouteSeal();
      armNativeModelRoute();
    } else deferNativeModelRoute();
  }
});

test('arming during a deferred seal write still publishes a usable key', async () => {
  const {
    deferNativeModelRoute,
    armNativeModelRoute,
    confirmNativeModelRouteSeal,
    isNativeModelRouteArmed,
  } = await import('../../src/ai/native-credentials.js');
  const previouslyArmed = isNativeModelRouteArmed();
  deferNativeModelRoute();
  try {
    const f = fixture();
    let releaseFirstBlock;
    let blockedSets = 0;
    const originalSet = f.credentials.set.bind(f.credentials);
    f.credentials.set = async (ref, value) => {
      if (value === MODEL_KEY_BLOCKED && blockedSets++ === 0) {
        await new Promise((resolve) => {
          releaseFirstBlock = resolve;
        });
      }
      return originalSet(ref, value);
    };
    const attached = f.lifecycle.attach(f.credentials);
    await tick();
    f.lifecycle.login();
    await tick();
    assert.equal(typeof releaseFirstBlock, 'function');
    confirmNativeModelRouteSeal();
    armNativeModelRoute();
    releaseFirstBlock();
    await attached;
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(f.values.get(MODEL_KEY_REF), 'test-only-key');
    assert.ok(f.calls >= 1);
    await f.lifecycle.close();
  } finally {
    if (previouslyArmed) {
      confirmNativeModelRouteSeal();
      armNativeModelRoute();
    } else deferNativeModelRoute();
  }
});
