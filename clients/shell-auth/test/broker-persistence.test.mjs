import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Broker } from '../broker.mjs';
import { PlatformError } from '../platform.mjs';
import { fixture, login } from './fixtures.mjs';

const restart = (f) => new Broker({
  platform: f.platform,
  vault: f.vault,
  openBrowser: async () => {},
});

test('ordinary checks still validate device and profile without saving unchanged tokens', async () => {
  const f = fixture();
  await login(f);
  const writes = f.saved.length;
  let devices = 0, profiles = 0, refreshes = 0;
  f.platform.verifyDevice = async () => { devices++; return f.claims; };
  f.platform.profile = async () => { profiles++; return { identity: f.identity }; };
  f.platform.refresh = async () => { refreshes++; return f.tokens; };
  for (let i = 0; i < 3; i++) await f.broker.check();
  assert.equal(f.saved.length, writes);
  assert.equal(devices, 3);
  assert.equal(profiles, 3);
  assert.equal(refreshes, 0);
  assert.equal(f.broker.state, 'authenticated');
  await f.broker.close();
});

test('forced refresh persists even when platform returns the same token object', async () => {
  const f = fixture();
  await login(f);
  const writes = f.saved.length;
  await f.broker.check(true);
  assert.equal(f.saved.length, writes + 1);
  assert.equal(f.broker.persistencePending, false);
  await f.broker.close();
});

test('missing legacy issuer is durably migrated once without skipping validation', async () => {
  const f = fixture();
  await login(f);
  const { tokensIssuer, ...legacy } = await f.vault.load();
  const payload = Buffer.from(JSON.stringify({ iss: tokensIssuer })).toString(
    'base64url',
  );
  await f.vault.save({
    ...legacy,
    tokens: {
      ...legacy.tokens,
      access_token: 'header.' + payload + '.signature',
    },
  });
  await f.broker.close();
  const writes = f.saved.length;
  const restored = await restart(f).initialize();
  assert.equal(restored.snapshot().state, 'authenticated');
  assert.equal(f.saved.length, writes + 1);
  assert.equal(f.saved.at(-1).tokensIssuer, f.broker.issuer());
  await restored.check();
  assert.equal(f.saved.length, writes + 1);
  await restored.close();
});

test('successful rotation keeps both checkpoint and verified-token durable writes', async () => {
  const f = fixture();
  await login(f);
  const next = { ...f.tokens, access_token: randomUUID(), refresh_token: randomUUID() };
  f.platform.refresh = async () => next;
  const writes = f.saved.length;
  await f.broker.check(true);
  assert.equal(f.saved.length, writes + 2);
  assert.equal(f.saved.at(-2).tokens.access_token, f.tokens.access_token);
  assert.equal(f.saved.at(-2).tokens.refresh_token, next.refresh_token);
  assert.deepEqual(f.saved.at(-1).tokens, next);
  await f.broker.check();
  assert.equal(f.saved.length, writes + 2);
  await f.broker.close();
});

test('restart never submits saved credentials to a different issuer', async () => {
  const f = fixture();
  await login(f);
  await f.broker.close();
  f.platform.config.issuer = 'https://other.example.com';
  f.platform.refresh = async () => { assert.fail('wrong issuer refresh'); };
  f.platform.profile = async () => { assert.fail('wrong issuer profile'); };
  const restored = restart(f);
  await restored.initialize();
  assert.equal(restored.record.tokens, undefined);
  assert.equal(restored.record.manualLoginRequired, true);
  await restored.close();
});

test('legacy grants without an issuer label never reach a different issuer', async (t) => {
  const f = fixture();
  await f.vault.save({
    manualLoginRequired: false,
    tokens: {
      ...f.tokens,
      access_token:
        'header.' +
        Buffer.from(JSON.stringify({ iss: 'http://127.0.0.1:8080' })).toString(
          'base64url',
        ) +
        '.signature',
    },
    revocations: ['old-revocation'],
  });
  f.platform.refresh = async () => assert.fail('foreign refresh sent');
  f.platform.revoke = async () => assert.fail('foreign revocation sent');
  const restored = await restart(f).initialize();
  t.after(() => restored.close());
  assert.equal(restored.record.manualLoginRequired, true);
  assert.equal(restored.record.tokens, undefined);
  assert.deepEqual(restored.record.revocations, []);
});

test('unchanged tokens still fail closed on profile credential rejection', async () => {
  const f = fixture();
  await login(f);
  f.platform.profile = async () => { throw new PlatformError(403, 'iam.member_disabled'); };
  await f.broker.check();
  assert.equal(f.broker.state, 'revoked');
  assert.equal(f.saved.at(-1).tokens, undefined);
  assert.equal(f.saved.at(-1).manualLoginRequired, true);
  await f.broker.close();
});

test('failed ordinary save remains dirty and a check retries it before authenticating', async () => {
  const f = fixture();
  await login(f);
  const save = f.vault.save;
  f.vault.save = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(f.broker.save(), /disk unavailable/);
  assert.equal(f.broker.persistencePending, true);
  f.vault.save = save;
  const writes = f.saved.length;
  await f.broker.check();
  assert.equal(f.saved.length, writes + 1);
  assert.equal(f.broker.persistencePending, false);
  assert.equal(f.broker.state, 'authenticated');
  await f.broker.close();
});

test('older queued save success cannot clear a newer failed save', async () => {
  const f = fixture();
  await login(f);
  const save = f.vault.save;
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  let calls = 0;
  f.vault.save = async (record) => {
    if (++calls === 1) {
      entered();
      await new Promise(resolve => { release = resolve; });
      await save(record);
    } else throw new Error('second write failed');
  };
  const first = f.broker.save();
  await started;
  const second = f.broker.save();
  const rejected = assert.rejects(second, /second write failed/);
  release();
  await first;
  assert.equal(f.broker.persistencePending, true);
  await rejected;
  assert.equal(f.broker.persistencePending, true);
  f.vault.save = save;
  await f.broker.check();
  assert.equal(f.broker.persistencePending, false);
  await f.broker.close();
});

test('rotation checkpoints successor before profile failure and restart consumes successor', async () => {
  const f = fixture();
  await login(f);
  const oldAccess = f.tokens.access_token;
  const next = { ...f.tokens, access_token: randomUUID(), refresh_token: randomUUID() };
  f.platform.refresh = async () => next;
  const profile = f.platform.profile;
  f.platform.profile = async () => { throw new Error('profile offline'); };
  const writes = f.saved.length;
  await f.broker.check(true);
  assert.equal(f.broker.state, 'unreachable');
  assert.equal(f.saved.length, writes + 1);
  assert.equal(f.saved.at(-1).tokens.refresh_token, next.refresh_token);
  assert.equal(f.saved.at(-1).tokens.access_token, oldAccess);
  await f.broker.close();
  f.platform.profile = profile;
  let submitted;
  f.platform.refresh = async (token) => { submitted = token; return next; };
  const restored = restart(f);
  await restored.initialize();
  assert.equal(submitted, next.refresh_token);
  assert.equal(restored.state, 'authenticated');
  assert.equal(f.saved.at(-1).tokens.access_token, next.access_token);
  await restored.close();
});

test('failed checkpoint is retried before successor is submitted or profile is called', async () => {
  const f = fixture();
  await login(f);
  const next = { ...f.tokens, access_token: randomUUID(), refresh_token: randomUUID() };
  f.platform.refresh = async () => next;
  const save = f.vault.save;
  f.vault.save = async () => { throw new Error('disk unavailable'); };
  let profiles = 0;
  f.platform.profile = async () => { profiles++; return { identity: f.identity }; };
  await f.broker.check(true);
  assert.equal(profiles, 0);
  assert.equal(f.broker.state, 'unreachable');
  assert.equal(f.broker.uncommittedRotation, f.broker.record.tokens);
  assert.equal(f.broker.persistencePending, true);
  f.vault.save = save;
  f.platform.refresh = async (token) => {
    assert.equal(token, next.refresh_token);
    assert.equal(f.saved.at(-1).tokens.refresh_token, next.refresh_token);
    return next;
  };
  await f.broker.check();
  assert.equal(f.broker.state, 'authenticated');
  assert.equal(f.broker.uncommittedRotation, undefined);
  assert.equal(f.broker.persistencePending, false);
  assert.equal(profiles, 1);
  await f.broker.close();
});

test('final token save failure preserves checkpoint for restart, never unchecked access', async () => {
  const f = fixture();
  await login(f);
  const next = { ...f.tokens, access_token: randomUUID(), refresh_token: randomUUID() };
  f.platform.refresh = async () => next;
  const save = f.vault.save;
  let writes = 0;
  f.vault.save = async (record) => {
    if (++writes === 2) throw new Error('final write failed');
    await save(record);
  };
  await f.broker.check(true);
  assert.equal(f.broker.state, 'unreachable');
  assert.equal(f.broker.persistencePending, true);
  assert.equal(f.saved.at(-1).tokens.refresh_token, next.refresh_token);
  assert.equal(f.saved.at(-1).tokens.access_token, f.tokens.access_token);
  await assert.rejects(f.broker.close(), /final write failed/);
  f.vault.save = save;
  f.platform.refresh = async (token) => {
    assert.equal(token, next.refresh_token);
    return next;
  };
  const restored = restart(f);
  await restored.initialize();
  assert.equal(restored.state, 'authenticated');
  assert.equal(f.saved.at(-1).tokens.access_token, next.access_token);
  await restored.close();
});
