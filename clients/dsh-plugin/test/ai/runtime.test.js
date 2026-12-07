import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { shellRuntimePeer } from '../shell-runtime-peer.js';
import { MODEL_KEY_REF } from '../../src/ai/native-credentials.js';

async function models(t, options = {}) {
  const f = await shellRuntimePeer(t, options),
    keys = new Map(),
    writes = [];
  const detach = await f.runtime.attachModels({
    async set(ref, value) {
      keys.set(ref, value);
      writes.push('set');
    },
    async unset(ref) {
      keys.delete(ref);
      writes.push('unset');
    },
  });
  t.after(() => detach());
  await nextTurn();
  return { ...f, keys, writes, detach };
}
async function waitFor(predicate) {
  const until = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < until, 'runtime state did not settle');
    await nextTurn();
  }
}
test('runtime supplies native credentials independently of Team, with zero adapter registration', async (t) => {
  const f = await models(t, {
    config: { legacyTeam: true },
    ctx: {
      tools: {
        register() {
          return () => {};
        },
      },
    },
  });
  await waitFor(
    () => f.runtime.status(f.request).communication === 'unavailable',
  );
  assert.ok(f.runtime.resolve(f.request));
  assert.ok(f.keys.has(MODEL_KEY_REF));
  assert.equal(f.runtime.modelStatus.available, true);
  assert.equal(f.runtime.status(f.request).connected, true);
  assert.equal(f.runtime.isReady(), false);
  assert.equal(
    f.connection.calls.filter((c) => c.path === '/host/model-key').length,
    1,
  );
  assert.equal(
    f.connection.calls.filter((c) => c.call?.operation?.startsWith('createAi'))
      .length,
    0,
  );
});
for (const state of ['reauth_required', 'revoked', 'signed_out'])
  test(`runtime shell ${state} preserves model key while removing identity authority`, async (t) => {
    const f = await models(t);
    const key = f.keys.get(MODEL_KEY_REF);
    const writes = f.writes.length;
    f.connection.transition(state);
    await waitFor(() => !f.runtime.modelStatus.available);
    assert.equal(f.keys.get(MODEL_KEY_REF), key);
    assert.equal(f.writes.length, writes);
    assert.equal(f.runtime.modelStatus.available, false);
    assert.equal(f.runtime.resolve(f.request), undefined);
    assert.equal(f.runtime.getAccess, undefined);
    assert.equal(f.runtime.vault.snapshot().credential, undefined);
  });
for (const scenario of ['other_member', 'other_tenant', 'other_generation'])
  test(`runtime ${scenario} retains the old key until isolated identity is restored`, async (t) => {
    const f = await models(t),
      gate = Promise.withResolvers(),
      entered = Promise.withResolvers();
    const off = f.runtime.vault.subscribeResourceIdentityGate(async () => {
      entered.resolve();
      await gate.promise;
    });
    t.after(off);
    const key = f.keys.get(MODEL_KEY_REF);
    const patch =
      scenario === 'other_member'
        ? { memberId: randomUUID() }
        : scenario === 'other_tenant'
          ? { tenantId: randomUUID() }
          : {
              uacSessionBinding: {
                ...f.connection.identity.uacSessionBinding,
                authGeneration: 2,
              },
            };
    f.connection.transition('authenticated', patch);
    await entered.promise;
    await waitFor(() => !f.runtime.modelStatus.available);
    assert.equal(f.keys.get(MODEL_KEY_REF), key);
    assert.equal(f.runtime.resolve(f.request), undefined);
    gate.resolve();
    await waitFor(() => f.runtime.modelStatus.available);
    assert.equal(
      f.runtime.resolve(f.request).ownerId,
      f.connection.identity.memberId,
    );
  });
test('runtime retains issued model key on same-scope revision and platform outage, including explicit logout', async (t) => {
  const f = await models(t);
  const key = f.keys.get(MODEL_KEY_REF);
  const count = () =>
    f.connection.calls.filter((c) => c.path === '/host/model-key').length;
  const before = count();
  f.connection.transition('authenticated');
  await nextTurn();
  assert.equal(f.keys.get(MODEL_KEY_REF), key);
  assert.equal(count(), before);
  f.connection.transition('unreachable');
  await nextTurn();
  assert.equal(f.keys.get(MODEL_KEY_REF), key);
  assert.equal(f.runtime.modelStatus.available, true);
  assert.equal(f.runtime.resolve(f.request), undefined);
  assert.equal(count(), before, 'outage must not issue another credential');
  f.connection.transition('signed_out');
  await waitFor(() => !f.runtime.modelStatus.available);
  assert.equal(f.runtime.modelStatus.available, false);
});

test('runtime retains key across missing IPC snapshot but explicit logout preserves it', async (t) => {
  const f = await models(t);
  const key = f.keys.get(MODEL_KEY_REF);
  f.connection.disconnect();
  await nextTurn();
  assert.equal(f.keys.get(MODEL_KEY_REF), key);
  assert.equal(f.runtime.resolve(f.request), undefined);
  await f.rpc('aurigaAuth/logout');
  await waitFor(() => !f.runtime.modelStatus.available);
  assert.equal(f.keys.get(MODEL_KEY_REF), key);
});

test('runtime model key failure is sanitized without custom discovery or generation transport', async (t) => {
  const f = await shellRuntimePeer(t);
  const original = f.connection.ipc.call.bind(f.connection.ipc);
  f.connection.ipc.call = async (message) => {
    if (message.path === '/host/model-key')
      throw new Error('PRIVATE_UPSTREAM_DETAIL');
    return original(message);
  };
  const keys = new Map();
  await f.runtime.attachModels({
    async set(r, v) {
      keys.set(r, v);
    },
    async unset(r) {
      keys.delete(r);
    },
  });
  assert.equal(keys.get(MODEL_KEY_REF), undefined);
  assert.equal(f.runtime.modelStatus.available, false);
  assert.ok(f.runtime.resolve(f.request));
  assert.doesNotMatch(
    JSON.stringify(f.runtime.modelStatus),
    /PRIVATE_UPSTREAM_DETAIL/,
  );
  await f.rpc('aurigaAuth/logout');
  assert.equal(f.runtime.resolve(f.request), undefined);
});
