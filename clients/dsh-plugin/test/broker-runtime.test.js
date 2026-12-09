import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Streams } from '../../shell-auth/streams.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createConnectRuntime } from '../src/local/runtime.js';
import { desktopUpdater } from '../src/local/desktop.js';
import { resourceRequest } from '../src/resources/broker-transport.js';
import { createVault } from '../src/local/vault.js';
import { brokerFixture } from './broker-fixture.js';
import { teamRuntimePeer } from './team-runtime-peer.js';
import { openLedger } from '../src/network/host/ledger.js';
import { createFileLedgerStore } from '../src/network/host/store.js';

async function fixture(
  t,
  legacy = false,
  platformOrigin = '',
  desktop,
  desktopStarting,
) {
  const directory = await mkdtemp(join(tmpdir(), 'auriga-shell-runtime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'private-content.txt'), 'private content');
  if (legacy) {
    const vault = await createVault(directory);
    await vault.update((s) => {
      if (legacy === 'revocation')
        s.revocations = [{ refreshToken: randomUUID() }];
      else s.credential = { accessToken: randomUUID(), claims: {} };
    });
    vault.close();
  }
  const connection = brokerFixture(),
    ctx = { sessions: { get: () => ({ id: 'session' }) } };
  const runtime = await createConnectRuntime({
    config: { platformOrigin },
    directory,
    ctx,
    connection,
    desktop,
    desktopStarting,
  });
  t.after(() => runtime.close());
  const req = runtime.nativeRequest({ principal: { kind: 'owner' } });
  return { runtime, connection, req, directory };
}

test('provider diagnostics ignore a late success after the shell loses its connection', async (t) => {
  for (const recover of [false, true]) {
    await t.test(
      recover
        ? 'same session recovers before the reply'
        : 'shell stays unreachable',
      async (t) => {
        const { runtime, connection } = await fixture(t);
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        const original = connection.ipc.call;
        connection.ipc.call = async (command) => {
          if (command.call?.operation !== 'provider_diagnostic')
            return original(command);
          entered.resolve();
          await release.promise;
          return {
            requestId: command.requestId,
            operation: command.call.operation,
            output: { statusCode: 200, body: { available: true } },
          };
        };
        const authorization = runtime.broker.state.authorization();
        const pending = runtime.probeProvider();
        await entered.promise;
        connection.transition('unreachable');
        if (recover) connection.transition('authenticated');
        const expected = recover ? 'unverified' : 'unavailable';
        assert.equal(runtime.broker.state.authorization(), authorization);
        assert.equal(runtime.diagnostics().linkHealth, expected);
        release.resolve();
        assert.deepEqual(await pending, {
          statusCode: 200,
          body: { available: true },
        });
        assert.equal(runtime.diagnostics().linkHealth, expected);
        assert.equal(runtime.baseTools.getState().reachable, null);
        assert.equal(
          runtime
            .diagnostics()
            .recentEvents.some(
              (event) =>
                event.stage === 'link_health' && event.state === 'healthy',
            ),
          false,
        );
      },
    );
  }
});

test('required Desktop updates block broker business and credentials while shell status and cleanup remain available', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'auriga-required-update-'));
  const savedRoot = process.env.AURIGA_DESKTOP_ROOT;
  const savedRuntime = process.env.AURIGA_DESKTOP_RUNTIME;
  t.after(async () => {
    if (savedRoot === undefined) delete process.env.AURIGA_DESKTOP_ROOT;
    else process.env.AURIGA_DESKTOP_ROOT = savedRoot;
    if (savedRuntime === undefined) delete process.env.AURIGA_DESKTOP_RUNTIME;
    else process.env.AURIGA_DESKTOP_RUNTIME = savedRuntime;
    await rm(root, { recursive: true, force: true });
  });
  const folder = join(root, 'versions', 'v1', 'auriga', 'runtime');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(root, 'install.json'),
    JSON.stringify({ current: 'v1' }),
  );
  const modulePath = join(folder, 'update.mjs');
  await writeFile(
    modulePath,
    `export function platformUrl() {}
     export function createUpdater() {
       let required = false;
       return {status: () => ({required}), configure(value) { required = value; }, start: () => () => {}};
     }`,
  );
  process.env.AURIGA_DESKTOP_ROOT = root;
  process.env.AURIGA_DESKTOP_RUNTIME = modulePath;
  const origin = 'https://example.com';
  const updater = await desktopUpdater({ origin });
  t.after(() => updater.close());
  let initializing = true;
  const { runtime, connection, req } = await fixture(
    t,
    false,
    origin,
    () => (initializing ? undefined : updater),
    () => initializing,
  );
  const context = {
    kind: 'session',
    hostSessionId: 'session',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  assert.equal(runtime.status(req).loggedIn, true);
  assert.equal(runtime.isReady(), false);
  await assert.rejects(runtime.broker.register(context), {
    code: 'common.unavailable',
  });
  initializing = false;
  const registered = await runtime.broker.register(context);
  await runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  updater.configure(true);
  const before = connection.calls.length;
  await assert.rejects(
    runtime.broker.call('UnifiedListResourcePackages', {
      limit: 10,
      kind: 'skill',
    }),
    {
      code: 'desktop.update_required',
    },
  );
  await assert.rejects(runtime.broker.register(context), {
    code: 'desktop.update_required',
  });
  await assert.rejects(
    runtime.broker.credentials(registered.executionContextId, 'raw'),
    { code: 'desktop.update_required' },
  );
  await assert.rejects(
    runtime.broker.streamCommand({
      streamId: randomUUID(),
      action: 'credit',
      creditBytes: 1,
    }),
    { code: 'desktop.update_required' },
  );
  await assert.rejects(
    runtime.broker.subscribeStream(randomUUID(), () => {}),
    { code: 'desktop.update_required' },
  );
  assert.equal(connection.calls.length, before);
  assert.equal(runtime.status(req).loggedIn, true);
  assert.equal(runtime.isReady(), false);
  await runtime.broker.revoke(registered.executionContextId);
  const cancelled = [];
  connection.ipc.streamCommand = async (command) => {
    cancelled.push(command);
  };
  await runtime.broker.streamCommand({
    streamId: randomUUID(),
    action: 'cancel',
  });
  assert.equal(cancelled.length, 1);
  assert.equal(connection.contexts.size, 0);
  updater.configure(false);
  await runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
});

test('actual connect runtime inherits shell identity without platform credentials', async (t) => {
  const { runtime, connection, req } = await fixture(t);
  assert.equal(runtime.status(req).loggedIn, true);
  assert.equal(runtime.identity().ownerId, connection.identity.memberId);
  assert.equal(runtime.vault.snapshot().credential, undefined);
  assert.equal(runtime.getAccess, undefined);
  assert.equal(runtime.status({ headers: {} }).loggedIn, false);
});
test('Team initialization backs off to 300 seconds and resets on reconnect or new identity', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const directory = await mkdtemp(join(tmpdir(), 'auriga-team-retry-'));
  const connection = brokerFixture();
  const call = connection.ipc.call;
  let attempts = 0;
  let started = Promise.withResolvers();
  connection.ipc.call = async (request) => {
    if (request.call?.operation !== 'team_initialize') return call(request);
    attempts++;
    started.resolve();
    throw new Error('Team unavailable');
  };
  const runtime = await createConnectRuntime({
    config: {
      platformOrigin: 'https://platform.example.com',
      legacyTeam: true,
    },
    directory,
    ctx: { tools: { register: () => () => {} } },
    connection,
  });
  t.after(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  const waitForFailure = async () => {
    await started.promise;
    started = Promise.withResolvers();
    await nextTurn();
  };
  const retryAfter = async (delay) => {
    const prior = attempts;
    t.mock.timers.tick(delay - 1);
    await nextTurn();
    assert.equal(attempts, prior);
    t.mock.timers.tick(1);
    await waitForFailure();
    assert.equal(attempts, prior + 1);
  };
  await waitForFailure();
  assert.equal(attempts, 1);
  for (const delay of [
    5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000,
  ])
    await retryAfter(delay);
  const req = runtime.nativeRequest({ principal: { kind: 'owner' } });
  assert.equal(runtime.status(req).communication, 'unavailable');
  await runtime.command(req, 'reconnect');
  await waitForFailure();
  assert.equal(attempts, 10);
  await retryAfter(5000);
  connection.transition('authenticated', {});
  await nextTurn();
  assert.equal(attempts, 11, 'same identity revision retains its retry delay');
  await retryAfter(10000);
  connection.transition('authenticated', { memberId: randomUUID() });
  await waitForFailure();
  assert.equal(attempts, 13);
  await retryAfter(5000);
  await runtime.close();
  t.mock.timers.tick(300000);
  await nextTurn();
  assert.equal(attempts, 14);
});
test('legacy Team initialization is skipped by default when legacyTeam is not enabled', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'auriga-team-default-off-'));
  const connection = brokerFixture();
  const call = connection.ipc.call;
  let attempts = 0;
  connection.ipc.call = async (request) => {
    if (request.call?.operation === 'team_initialize') attempts++;
    return call(request);
  };
  const runtime = await createConnectRuntime({
    config: { platformOrigin: 'https://platform.example.com' },
    directory,
    ctx: { tools: { register: () => () => {} } },
    connection,
  });
  t.after(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  await nextTurn();
  const req = runtime.nativeRequest({ principal: { kind: 'owner' } });
  assert.equal(attempts, 0);
  assert.equal(runtime.status(req).communication, 'idle');
});
test('successful Team initialization resets the retry delay for the same authority', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  let allowTeam = false;
  let started = Promise.withResolvers();
  const f = await teamRuntimePeer(t, {
    before(operation) {
      if (operation !== 'team_initialize') return;
      attempts++;
      started.resolve();
      if (!allowTeam) throw new Error('Team unavailable');
    },
  });
  const waitForAttempt = async () => {
    await started.promise;
    started = Promise.withResolvers();
    await f.settled();
    await nextTurn();
  };
  await waitForAttempt();
  t.mock.timers.tick(5000);
  await waitForAttempt();
  assert.equal(attempts, 2);
  allowTeam = true;
  t.mock.timers.tick(10000);
  await waitForAttempt();
  assert.equal(f.tools.size, 4);
  const authority = f.runtime.broker.state.authorization();
  allowTeam = false;
  f.connection.transition('authenticated', {});
  await waitForAttempt();
  assert.equal(f.runtime.broker.state.authorization(), authority);
  assert.equal(attempts, 4);
  t.mock.timers.tick(4999);
  await nextTurn();
  assert.equal(attempts, 4);
  t.mock.timers.tick(1);
  await waitForAttempt();
  assert.equal(attempts, 5);
});
test('shell identity reads the existing device ledger without changing its writer or retaining access after logout', async (t) => {
  const { runtime, connection, directory, req } = await fixture(t);
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        '',
        connection.identity.tenantId,
        connection.identity.deviceId,
      ]),
    )
    .digest('hex');
  const dir = join(directory, 'network', 'devices', key, 'host');
  const ledger = await openLedger({
    identity: {
      tenant: connection.identity.tenantId,
      realm: '2',
      node: '64',
      nodeIncarnation: 'inc-1',
    },
    store: createFileLedgerStore({ dir }),
    initialize: true,
  });
  t.after(() => ledger.close());
  const before = await readFile(join(dir, 'ledger.json'), 'utf8');
  const lock = await readFile(join(dir, 'ledger.lock'), 'utf8');
  assert.deepEqual(
    (await runtime.baseTools.readLocal()).identity,
    ledger.peek().identity,
  );
  assert.equal(await readFile(join(dir, 'ledger.json'), 'utf8'), before);
  assert.equal(await readFile(join(dir, 'ledger.lock'), 'utf8'), lock);
  assert.deepEqual(runtime.baseTools.getState().network, runtime.networkStatus);
  assert.equal(
    runtime.status(req).capabilities.consent,
    runtime.consentAvailable,
  );
  connection.logout();
  assert.equal(await runtime.baseTools.readLocal(), null);
});
test('host contexts and latest credential version use the K2 IPC envelopes', async (t) => {
  const { runtime, connection } = await fixture(t);
  const context = await runtime.broker.register({
    kind: 'session',
    hostSessionId: 'session',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  const first = await runtime.broker.credentials(
    context.executionContextId,
    'raw',
  );
  assert.equal(first.token, connection.token());
  connection.rotate();
  const next = await runtime.broker.credentials(
    context.executionContextId,
    'outbound',
  );
  assert.notEqual(next.token, first.token);
  assert.equal(next.credentialVersion, first.credentialVersion + 1);
  await runtime.broker.revoke(context.executionContextId);
  assert.equal(connection.contexts.size, 0);
});
test('logout push invalidates the same admitted native owner immediately', async (t) => {
  const { runtime, connection, req } = await fixture(t);
  assert.ok(runtime.resolve(req));
  connection.logout();
  assert.equal(runtime.resolve(req), undefined);
  assert.equal(runtime.status(req).loggedIn, false);
});
test('legacy credential removal preserves private files and requires shell authority', async (t) => {
  const { runtime, directory } = await fixture(t, true);
  assert.equal(runtime.vault.snapshot().credential, undefined);
  assert.equal(
    await readFile(join(directory, 'private-content.txt'), 'utf8'),
    'private content',
  );
});
test('migration also removes queued legacy revocation credentials after local logout', async (t) => {
  const { runtime, directory } = await fixture(t, 'revocation');
  runtime.close();
  const stored = await createVault(directory);
  t.after(() => stored.close());
  assert.equal(stored.snapshot().credential, null);
  assert.deepEqual(stored.snapshot().revocations, []);
  assert.equal(stored.snapshot().endpoint, null);
  assert.equal(
    await readFile(join(directory, 'private-content.txt'), 'utf8'),
    'private content',
  );
});
test('resource transport selects a fixed operation and never calls fetch aliases', async (t) => {
  const { runtime, connection } = await fixture(t);
  const original = globalThis.fetch;
  let direct = 0;
  globalThis.fetch = async () => {
    direct++;
    throw new Error('unexpected direct network');
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  const alias = globalThis.fetch;
  const response = await resourceRequest(
    runtime,
    '/api/resource/v1/catalog/packages?limit=10&kind=skill',
    { fetch: alias, headers: { authorization: 'ignored' } },
  );
  assert.equal(response.status, 200);
  assert.equal(
    connection.calls.at(-1).call.operation,
    'UnifiedListResourcePackages',
  );
  assert.equal(connection.calls.at(-1).call.input.limit, 10);
  assert.equal(connection.calls.at(-1).call.input.headers, undefined);
  assert.equal(direct, 0);
});
test('arbitrary fetch-style platform targets and unknown operations fail before transport', async (t) => {
  const { runtime, connection } = await fixture(t);
  const before = connection.calls.length;
  for (const path of [
    'https://portal.example.com/api/resource/v1/catalog/packages',
    '//portal.example.com/api/resource/v1/catalog/packages',
    '/api/iam/v1/me',
    '/api/resource/v1/new',
    '/api/resource/v1/../packages',
  ])
    await assert.rejects(resourceRequest(runtime, path));
  // The real schema emits a coded validation error, mapped to an HTTP response
  // by the resource adapter before any IPC business request is sent.
  assert.equal(
    (
      await resourceRequest(
        runtime,
        '/api/resource/v1/catalog/packages?url=https://other.example.com',
      )
    ).status,
    400,
  );
  assert.equal(connection.calls.length, before);
  await assert.rejects(runtime.broker.call('unknown', {}));
});

test('an IPC business call that never settles rejects immediately when the shell is invalidated', async (t) => {
  const { runtime, connection } = await fixture(t);
  const entered = Promise.withResolvers();
  const call = connection.ipc.call;
  connection.ipc.call = (message) => {
    if (message.call?.operation === 'listAiModels') {
      entered.resolve();
      return new Promise(() => {});
    }
    return call(message);
  };
  const pending = runtime.broker.call('listAiModels', {});
  const denied = assert.rejects(pending, { code: 'common.unauthenticated' });
  await entered.promise;
  connection.logout();
  await denied;
});
test('a pre-invalidated shell cannot start a platform call', async (t) => {
  const { runtime, connection } = await fixture(t);
  const before = connection.calls.length;
  connection.logout();
  await assert.rejects(runtime.broker.call('listAiModels', {}), {
    code: 'common.unauthenticated',
  });
  assert.equal(connection.calls.length, before);
});

test('concurrent user calls trigger one resident recovery and never send after logout', async (t) => {
  const { runtime, connection } = await fixture(t);
  const original = connection.ipc.call;
  let reconnects = 0;
  connection.ipc.call = async (message) => {
    if (message.action === 'reconnect') {
      reconnects++;
      connection.transition('authenticated');
    }
    return original(message);
  };
  connection.transition('unreachable');
  await Promise.all(
    [1, 2, 3].map(() =>
      runtime.broker.call('UnifiedListResourcePackages', {
        limit: 10,
        kind: 'skill',
      }),
    ),
  );
  assert.equal(reconnects, 1);
  connection.transition('unreachable');
  const pending = runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  connection.logout();
  await assert.rejects(pending, { code: 'common.unauthenticated' });
  assert.equal(reconnects, 1);
});

test('broker.call waits for transient unreachable state to recover to authenticated', async (t) => {
  const { runtime, connection } = await fixture(t);
  connection.transition('unreachable');
  const pending = runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  await new Promise((r) => setTimeout(r, 20));
  connection.transition('authenticated');
  const output = await pending;
  assert.equal(output.statusCode, 200);
});

test('broker.call returns common.unavailable when unreachable does not recover before timeout', async (t) => {
  const { createBroker } = await import('../src/local/broker.js');
  const connection = brokerFixture();
  const broker = await createBroker({
    ipc: connection.ipc,
    validate: connection.validate,
    authWaitMs: 60,
  });
  t.after(() => broker.close());
  connection.transition('unreachable');
  await assert.rejects(
    broker.call('UnifiedListResourcePackages', { limit: 10, kind: 'skill' }),
    {
      code: 'common.unavailable',
    },
  );
});

test('broker.call retries once when same-identity revision advances and causes common.conflict', async (t) => {
  const { runtime, connection } = await fixture(t);
  const origCall = connection.ipc.call;
  let attempts = 0;
  connection.ipc.call = async (message) => {
    if (message.call?.operation === 'UnifiedListResourcePackages') {
      attempts++;
      if (attempts === 1) {
        connection.transition('authenticated');
        return {
          requestId: message.requestId,
          operation: 'UnifiedListResourcePackages',
          error: {
            code: 'common.conflict',
            retryable: true,
          },
        };
      }
    }
    return origCall(message);
  };
  const output = await runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  assert.equal(output.statusCode, 200);
  assert.equal(attempts, 2);
});

test('broker.call rejects queued call when account switches immediately after recovery', async (t) => {
  const { runtime, connection } = await fixture(t);
  const before = connection.calls.length;
  connection.transition('unreachable');
  const pending = runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  await new Promise((r) => setTimeout(r, 20));
  // Back-to-back delivery: A recovers, then immediately switches to B before microtask resumes.
  connection.transition('authenticated');
  connection.transition('authenticated', { memberId: randomUUID() });
  await assert.rejects(pending, { code: 'common.unauthenticated' });
  assert.deepEqual(
    connection.calls.slice(before).map((call) => call.action),
    ['reconnect'],
  );
});

test('broker.call never retries upstream HTTP 409 or non-retryable post-exec conflict even when revision advances', async (t) => {
  const { runtime, connection } = await fixture(t);
  const origCall = connection.ipc.call;
  let attempts = 0;
  let errorPayload = {
    code: 'common.conflict',
    retryable: false,
    upstreamStatus: 409,
  };
  connection.ipc.call = async (message) => {
    if (message.call?.operation === 'UnifiedListResourcePackages') {
      attempts++;
      connection.transition('authenticated');
      return {
        requestId: message.requestId,
        operation: 'UnifiedListResourcePackages',
        error: errorPayload,
      };
    }
    return origCall(message);
  };
  await assert.rejects(
    runtime.broker.call('UnifiedListResourcePackages', {
      limit: 10,
      kind: 'skill',
    }),
    { code: 'common.conflict' },
  );
  assert.equal(attempts, 1);

  attempts = 0;
  errorPayload = { code: 'common.conflict', retryable: false };
  await assert.rejects(
    runtime.broker.call('UnifiedListResourcePackages', {
      limit: 10,
      kind: 'skill',
    }),
    { code: 'common.conflict' },
  );
  assert.equal(attempts, 1);
});

test('transient unreachable keeps shell identity and account projection for UI', async (t) => {
  const { runtime, connection, req } = await fixture(t);
  assert.equal(runtime.status(req).loggedIn, true);
  const before = runtime.status(req).account?.subject;
  assert.ok(before);
  connection.transition('unreachable');
  await nextTurn();
  const status = runtime.status(req);
  assert.equal(status.loggedIn, true);
  assert.equal(status.recovering, true);
  assert.equal(status.connected, false);
  assert.equal(status.platform, 'unreachable');
  assert.equal(status.account?.subject, before);
  // Ops identity is gated to authenticated; presentation stays resident.
  assert.equal(runtime.identity(), undefined);
});

test('losing the local broker snapshot retains only the same account presentation', async (t) => {
  const { runtime, req } = await fixture(t);
  const before = runtime.status(req).account;
  runtime.broker.state.disconnect();
  await nextTurn();
  const offline = runtime.status(req);
  assert.equal(offline.recovering, true);
  assert.equal(offline.connected, false);
  assert.equal(offline.brokerAvailable, false);
  assert.equal(offline.account.catalogGeneration, before.catalogGeneration);
  assert.equal(runtime.resolve(req), undefined);
  await runtime.broker.state.connect();
  await nextTurn();
  assert.equal(
    runtime.status(req).account.catalogGeneration,
    before.catalogGeneration,
  );
  assert.equal(runtime.resolve(req).ownerId, before.subject);
});

test('true sign-out after unreachable still clears retained identity', async (t) => {
  const { runtime, connection, req } = await fixture(t);
  connection.transition('unreachable');
  await nextTurn();
  assert.equal(runtime.status(req).loggedIn, true);
  connection.logout();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runtime.status(req).loggedIn, false);
  assert.equal(runtime.status(req).recovering, false);
  assert.equal(runtime.status(req).account, null);
});

test('definitive reauth and revocation clear both resident UI and operation identity', async (t) => {
  const { runtime, connection, req } = await fixture(t);
  for (const terminal of ['reauth_required', 'revoked']) {
    assert.ok(runtime.status(req).account?.catalogGeneration);
    connection.transition(terminal);
    await nextTurn();
    const status = runtime.status(req);
    assert.equal(status.loggedIn, false);
    assert.equal(status.recovering, false);
    assert.equal(status.account, null);
    assert.equal(runtime.identity(), undefined);
    connection.transition('authenticated');
    await nextTurn();
  }
});

test('broker.call waits for reauth_required to recover when local identity is retained', async (t) => {
  const { runtime, connection } = await fixture(t);
  connection.transition('reauth_required');
  const pending = runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  await new Promise((r) => setTimeout(r, 20));
  connection.transition('authenticated');
  const output = await pending;
  assert.equal(output.statusCode, 200);
});

test('broker.call survives reauth_required then unreachable before same-identity recovery', async (t) => {
  const { runtime, connection } = await fixture(t);
  connection.transition('reauth_required');
  const pending = runtime.broker.call('UnifiedListResourcePackages', {
    limit: 10,
    kind: 'skill',
  });
  await new Promise((r) => setTimeout(r, 20));
  connection.transition('unreachable');
  await new Promise((r) => setTimeout(r, 20));
  connection.transition('authenticated');
  const output = await pending;
  assert.equal(output.statusCode, 200);
});

test('missing IPC snapshot is unavailable rather than a login demand', async (t) => {
  const { createBroker } = await import('../src/local/broker.js');
  const connection = brokerFixture();
  const broker = await createBroker({
    ipc: connection.ipc,
    validate: connection.validate,
    authWaitMs: 10,
  });
  t.after(() => broker.close());
  broker.state.disconnect();
  await assert.rejects(broker.call('listAiModels', {}), {
    code: 'common.unavailable',
  });
});

test('side-effecting business operation is not replayed on retryable revision conflict', async (t) => {
  const { runtime, connection } = await fixture(t);
  const original = connection.ipc.call;
  let attempts = 0;
  connection.ipc.call = async (message) => {
    if (message.call?.operation === 'upload_finish') {
      attempts++;
      connection.transition('authenticated');
      return {
        requestId: message.requestId,
        operation: 'upload_finish',
        error: { code: 'common.conflict', retryable: true },
      };
    }
    return original(message);
  };
  await assert.rejects(
    runtime.broker.call('upload_finish', { uploadId: randomUUID() }),
    { code: 'common.conflict' },
  );
  assert.equal(attempts, 1);
});

test('resource download drains several credit windows with delayed IPC event delivery', async (t) => {
  const { runtime, connection } = await fixture(t);
  const shell = Object.assign(new EventEmitter(), { assert() {} });
  const streams = new Streams(shell);
  t.after(() => streams.close());
  const snapshot = connection.snapshot();
  const owner = randomUUID();
  const stream = streams.create(
    { epoch: snapshot.shellEpoch, revision: snapshot.revision },
    owner,
  );
  const chunks = Array.from({ length: 48 }, (_, i) => Buffer.alloc(65536, i));
  const grants = [];
  connection.ipc.subscribeStream = async (command, listener) => {
    streams.subscribe(command, owner, (event) =>
      setImmediate(() => listener(event)),
    );
  };
  connection.ipc.streamCommand = async (command) => {
    if (command.action === 'credit') grants.push(command.creditBytes);
    return streams.command(command, owner);
  };
  const read = runtime.readStream(stream.id).catch((error) => error);
  await nextTurn();
  for (const chunk of chunks) {
    streams.push(stream, chunk);
    if (stream.ending) break;
    await streams.waitDrain(stream);
  }
  streams.end(stream, 'end');
  const result = await read;
  if (result instanceof Error) throw result;
  assert.ok(result.equals(Buffer.concat(chunks)));
  assert.ok(grants.length < 12);
});

test('resource download times out on inactivity and accepts continued progress past 30 seconds', async (t) => {
  const { runtime, connection } = await fixture(t);
  let deliver;
  const cancelled = [];
  connection.ipc.subscribeStream = async (
    { streamId, shellEpoch, expectedRevision },
    listener,
  ) => {
    let sequence = 0;
    deliver = (type) =>
      listener({
        streamId,
        shellEpoch,
        revision: expectedRevision,
        sequence: sequence++,
        type,
        ...(type === 'data' ? { data: 'YQ==' } : {}),
      });
  };
  connection.ipc.streamCommand = async ({ streamId, action }) => {
    if (action === 'cancel') cancelled.push(streamId);
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streamId = randomUUID();
  const outcome = runtime.readStream(streamId).catch((error) => error);
  await nextTurn();
  t.mock.timers.tick(20000);
  deliver('data');
  t.mock.timers.tick(20000);
  deliver('data');
  deliver('end');
  assert.deepEqual(await outcome, Buffer.from('aa'));
  const stalled = randomUUID();
  const failed = assert.rejects(runtime.readStream(stalled), /unavailable/);
  await nextTurn();
  t.mock.timers.tick(30001);
  await failed;
  deliver('data');
  assert.deepEqual(cancelled, [stalled]);
});

test('resource upload cancels staging when the subscription cannot start or closes before the first chunk', async (t) => {
  const { runtime } = await fixture(t);
  const streamId = randomUUID();
  const uploadId = randomUUID();
  const actions = [];
  runtime.broker.call = async (operation) => {
    assert.equal(operation, 'upload_open');
    return { body: { streamId, uploadId, maxChunkBytes: 65536 } };
  };
  runtime.broker.streamCommand = async ({ action }) => {
    actions.push(action);
  };
  runtime.broker.subscribeStream = async () => {
    throw new Error('subscribe failed');
  };
  await assert.rejects(
    runtime.upload(Buffer.from('resource'), 'application/octet-stream'),
    /subscribe failed/,
  );
  assert.deepEqual(actions, ['cancel']);
  runtime.broker.subscribeStream = async (_id, listener) =>
    listener({ type: 'closed' });
  await assert.rejects(
    runtime.upload(Buffer.from('resource'), 'application/octet-stream'),
    /unavailable/,
  );
  assert.deepEqual(actions, ['cancel', 'cancel']);
});
