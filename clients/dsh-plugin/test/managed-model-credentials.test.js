import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createManaged } from '../src/modes/managed.js';
import { brokerFixture } from './broker-fixture.js';

test('managed facade preserves durable model keys across startup, revocation and reattachment', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-managed-model-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const connection = brokerFixture();
  const { publicKey } = generateKeyPairSync('ed25519');
  const runtime = await createManaged({
    env: {
      AURIGA_INSTANCE_ID: randomUUID(),
      AURIGA_OWNER_ID: connection.identity.memberId,
      AURIGA_TENANT_ID: connection.identity.tenantId,
      AURIGA_PLATFORM_URL: 'https://platform.example',
    },
    identityKeys: {
      keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }],
    },
    connection,
    config: {
      browserOrigin: { scheme: 'https', host: 'instance.example', port: 443 },
    },
    startHeartbeat: false,
    watchKeys: false,
  });
  const writes = [],
    effects = [],
    jobs = [];
  let key = 'fixture-existing-key';
  const credentials = {
    async resolve() {
      return { value: key };
    },
    async set(ref, value) {
      writes.push([ref, value]);
      key = value;
    },
    async unset() {
      assert.fail('model key must not be removed');
    },
  };
  const server = createServer();
  const ctx = {
    connection: { requestRejection: () => 401, register: () => () => {} },
    webServer: { server, register: () => () => {} },
    profileContext: { dir },
    tools: { register: () => () => {} },
    sessions: { get: () => undefined },
    sessionController: {},
    credentials,
    on: () => () => {},
    provide() {},
    effect(fn) {
      effects.push(fn());
    },
    inject(names, fn) {
      if (names.every((name) => ctx[name]))
        jobs.push(Promise.resolve().then(() => fn(ctx)));
    },
  };
  const stop = runtime.apply(ctx);
  t.after(async () => {
    for (const dispose of effects.splice(0).reverse()) await dispose?.();
    await stop();
  });
  for (let i = 0; i < jobs.length; i++) await jobs[i];
  await runtime.ready;
  for (let i = 0; i < 100 && !writes.length; i++) await nextTurn();
  assert.equal(writes.length, 1, 'only an issued key replaces the saved key');
  assert.notEqual(key, 'fixture-existing-key');
  assert.match(key, /^[\x21-\x7e]+$/);
  const issued = key;
  connection.transition('revoked');
  for (let i = 0; i < 20; i++) await nextTurn();
  assert.equal(key, issued);
  assert.equal(writes.length, 1);
  connection.transition('authenticated');
  for (let i = 0; i < 20; i++) await nextTurn();
  assert.equal(key, issued);
  assert.equal(
    writes.length,
    1,
    'resolve delegation prevents unchanged-key rewrites',
  );
  for (const dispose of effects.splice(0).reverse()) await dispose?.();
  await stop();
  for (let i = 0; i < 20; i++) await nextTurn();
  assert.equal(key, issued, 'shutdown retains the existing key');
  assert.equal(writes.length, 1);
});
