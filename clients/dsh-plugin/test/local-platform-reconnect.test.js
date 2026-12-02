import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createConnectRuntime } from '../src/local/runtime.js';
import { brokerFixture } from './broker-fixture.js';
import { fixture, login, OWNER } from '../../shell-auth/test/fixtures.mjs';
import { PlatformError } from '../../shell-auth/platform.mjs';

async function platformRuntime(t) {
  const platform = fixture();
  await login(platform);
  let refreshes = 0;
  const refresh = platform.platform.refresh;
  platform.platform.refresh = (...args) => {
    refreshes++;
    return refresh(...args);
  };
  const connection = brokerFixture();
  let stopSubscription;
  connection.ipc.call = async (command) => {
    if (command.action) return platform.broker.command(command, OWNER);
    // Team/profile/model availability is deliberately independent of IAM.
    throw Object.assign(new Error('common.unavailable'), {
      code: 'common.unavailable',
    });
  };
  connection.ipc.subscribe = async (command, receive) => {
    stopSubscription?.();
    stopSubscription = platform.broker.subscribe(command, OWNER, receive);
  };
  const directory = await mkdtemp(join(tmpdir(), 'auriga-platform-reconnect-'));
  const runtime = await createConnectRuntime({
    config: {},
    directory,
    connection,
    ctx: {
      tools: {
        register() {
          return () => {};
        },
      },
    },
  });
  t.after(async () => {
    await runtime.close();
    stopSubscription?.();
    await platform.broker.close();
    await rm(directory, { recursive: true, force: true });
  });
  const req = runtime.nativeRequest({ principal: { kind: 'owner' } });
  const deadline = Date.now() + 5_000;
  while (
    Date.now() < deadline &&
    runtime.status(req).communication !== 'unavailable'
  ) {
    await nextTurn();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    runtime.status(req).communication,
    'unavailable',
    'Team fixture must settle to unavailable before reconnect cases run',
  );
  return { runtime, req, platform, refreshes: () => refreshes };
}

test('reconnect reaches real broker forced platform refresh while Team failure retains authenticated identity', async (t) => {
  const f = await platformRuntime(t);
  const before = f.runtime.status(f.req);
  assert.equal(before.connected, true);
  assert.equal(before.communication, 'unavailable');
  assert.equal(f.runtime.isReady(), false); // Team safety gate is not relaxed.
  const status = await f.runtime.command(f.req, 'reconnect');
  assert.equal(f.refreshes(), 1);
  assert.equal(status.connected, true);
  assert.equal(status.account.subject, before.account.subject);
  assert.equal(
    status.account.catalogGeneration,
    before.account.catalogGeneration,
  );
  assert.equal(f.platform.broker.record.manualLoginRequired, false);
  assert.ok(f.platform.broker.record.tokens);
  assert.equal(f.platform.opened.length, 1); // Only the fixture's original login.
  assert.equal(f.runtime.isReady(), false);
  await assert.rejects(f.runtime.command(f.req, 'reconnect', {}), {
    code: 'common.validation_failed',
  });
  assert.equal(f.refreshes(), 1);
});

test('offline reconnect keeps resident credentials but never reports platform connected; recovery really refreshes', async (t) => {
  const f = await platformRuntime(t);
  const before = f.runtime.status(f.req).account;
  const refresh = f.platform.platform.refresh;
  f.platform.platform.refresh = async () => {
    throw new Error('offline');
  };
  const offline = await f.runtime.command(f.req, 'reconnect');
  assert.equal(offline.connected, false);
  assert.equal(offline.loggedIn, true);
  assert.equal(offline.platform, 'unreachable');
  assert.equal(offline.account.subject, before.subject);
  assert.ok(f.platform.broker.record.tokens);
  assert.equal(f.platform.broker.record.manualLoginRequired, false);
  f.platform.platform.refresh = refresh;
  f.runtime.broker.state.disconnect();
  const restored = await f.runtime.command(f.req, 'reconnect');
  assert.equal(restored.connected, true);
  assert.equal(restored.account.catalogGeneration, before.catalogGeneration);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.platform.opened.length, 1);
});

test('the settings retry button rediscovers lost IPC and revalidates an already admitted session', async (t) => {
  const f = await platformRuntime(t);
  const before = f.runtime.status(f.req).account;
  f.runtime.broker.state.disconnect();
  assert.equal(f.runtime.broker.state.current(), undefined);
  await assert.rejects(f.runtime.command(f.req, 'retry_local_uac', {}), {
    code: 'common.validation_failed',
  });
  const restored = await f.runtime.command(f.req, 'retry_local_uac');
  assert.equal(restored.connected, true);
  assert.equal(restored.account.subject, before.subject);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.platform.opened.length, 1);
});

test('revoked or signed-out platform session cannot be revived by reconnect', async (t) => {
  const f = await platformRuntime(t);
  f.platform.platform.refresh = async () => {
    throw new PlatformError(401, 'invalid_grant');
  };
  const revoked = await f.runtime.command(f.req, 'reconnect');
  assert.equal(revoked.platform, 'revoked');
  assert.equal(revoked.connected, false);
  assert.equal(revoked.loggedIn, false);
  assert.equal(revoked.account, null);
  assert.equal(f.runtime.isReady(), false);
  assert.equal(f.platform.broker.record.tokens, undefined);
  const generation = f.platform.broker.generation;
  await f.runtime.command(f.req, 'reconnect');
  assert.equal(f.platform.broker.generation, generation);
  assert.equal(f.platform.opened.length, 1);
  await f.runtime.command(f.req, 'logout');
  const signedOut = await f.runtime.command(f.req, 'reconnect');
  assert.equal(signedOut.platform, 'signed_out');
  assert.equal(signedOut.connected, false);
  assert.equal(f.platform.opened.length, 1);
});
