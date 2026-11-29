import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture, login } from './fixtures.mjs';
import { HostChannel } from '../host.mjs';
import { valid } from '../schema.mjs';

const envelope = (broker) => ({
  protocolVersion: 1,
  requestId: randomUUID(),
  shellEpoch: broker.epoch,
  expectedRevision: broker.revision,
  expiresAt: new Date(Date.now() + 25000).toISOString(),
});
const peer = (host) =>
  host.connect({
    verified: true,
    role: 'plugin-backend',
    connectionId: randomUUID(),
    sid: randomUUID(),
    processStart: '1',
  });
async function setup(t) {
  const f = fixture();
  await login(f);
  let calls = 0;
  const original = f.platform.verifyDevice;
  const aiClaims = { ...f.claims, exp: Math.floor(Date.now() / 1000) + 259200 };
  f.platform.audience = async (
    _refresh,
    _claims,
    audience,
    _client,
    checkpoint,
  ) => {
    assert.equal(audience, 'auriga.ai-gateway');
    calls++;
    const result = {
      access_token: 'model-secret-' + calls,
      refresh_token: randomUUID(),
    };
    await checkpoint(result);
    return result;
  };
  f.platform.verifyDevice = async (token, expected, audience) =>
    audience === 'auriga.ai-gateway'
      ? aiClaims
      : original(token, expected, audience);
  const host = new HostChannel(f.broker);
  const p = peer(host);
  t.after(async () => {
    host.close();
    await f.broker.close();
  });
  return { ...f, host, p, aiClaims, calls: () => calls };
}

test('modelKey: native-only envelope, same identity cached and parallel calls single-flight; no key in snapshots/vault', async (t) => {
  const f = await setup(t);
  const results = await Promise.all(
    Array.from({ length: 8 }, () => f.host.modelKey(envelope(f.broker), f.p)),
  );
  assert.equal(f.calls(), 1);
  for (const result of results) {
    assert.equal(result.apiKey, 'model-secret-1');
    assert.equal(Date.parse(result.expiresAt), f.aiClaims.exp * 1000);
  }
  assert.equal(
    (await f.host.modelKey(envelope(f.broker), f.p)).apiKey,
    'model-secret-1',
  );
  assert.equal(f.calls(), 1);
  assert.doesNotMatch(
    JSON.stringify([f.saved, f.broker.snapshot()]),
    /model-secret/,
  );
  assert.equal(
    (await f.host.modelKey(envelope(f.broker), {})).error.reason,
    'peer_not_allowed',
  );
  assert.equal(
    (await f.host.modelKey({ ...envelope(f.broker), provider: 'evil' }, f.p))
      .error.reason,
    'invalid_message',
  );
});

test('modelKey: expiry margin rotates and logout fences reuse and pending disclosure', async (t) => {
  const f = await setup(t);
  await f.host.modelKey(envelope(f.broker), f.p);
  f.broker.modelKeyCache.until = f.broker.mono() + 64000;
  await f.host.modelKey(envelope(f.broker), f.p);
  assert.equal(f.calls(), 2);
  let release;
  const gate = new Promise((r) => (release = r));
  const original = f.platform.audience;
  f.platform.audience = async (...args) => {
    await gate;
    return original(...args);
  };
  f.broker.modelKeyCache = undefined;
  const pending = f.host.modelKey(envelope(f.broker), f.p);
  await Promise.resolve();
  await f.broker.logout();
  release();
  const result = await pending;
  assert.equal(result.apiKey, undefined);
  assert.ok(result.error);
  assert.equal(f.broker.modelKeyCache, undefined);
  assert.equal(
    (await f.host.modelKey(envelope(f.broker), f.p)).error.reason,
    'not_authenticated',
  );
});

test('modelKey: expired/stale envelopes and disconnected peers cannot read a cached secret', async (t) => {
  const f = await setup(t);
  await f.host.modelKey(envelope(f.broker), f.p);
  assert.equal(
    (
      await f.host.modelKey(
        {
          ...envelope(f.broker),
          expiresAt: new Date(Date.now() - 1).toISOString(),
        },
        f.p,
      )
    ).error.reason,
    'expired',
  );
  assert.equal(
    (
      await f.host.modelKey(
        { ...envelope(f.broker), expectedRevision: f.broker.revision + 1 },
        f.p,
      )
    ).error.reason,
    'stale_identity',
  );
  f.host.disconnect(f.p);
  assert.equal(
    (await f.host.modelKey(envelope(f.broker), f.p)).error.reason,
    'peer_not_allowed',
  );
  assert.equal(f.calls(), 1);
});

test('modelKey: schema cannot mix error and secret or inject an origin', () => {
  const base = {
    protocolVersion: 1,
    requestId: randomUUID(),
    shellEpoch: randomUUID(),
    revision: 1,
  };
  const ok = { ...base, apiKey: 'secret', expiresAt: new Date().toISOString() };
  assert.equal(valid('ShellAuthModelKeyResult', ok), true);
  assert.equal(
    valid('ShellAuthModelKeyResult', { ...ok, origin: 'https://evil' }),
    false,
  );
  assert.equal(
    valid('ShellAuthModelKeyResult', {
      ...ok,
      error: {
        code: 'common.unavailable',
        reason: 'credentials_unavailable',
        retryable: true,
      },
    }),
    false,
  );
});
