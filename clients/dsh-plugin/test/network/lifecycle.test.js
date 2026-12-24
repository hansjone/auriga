import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers';
import { createNetworkLifecycle } from '../../src/network/lifecycle.js';
import { createBrokerNetworkProvider } from '../../src/network/broker-provider.js';
import { openNetworkRuntime } from '../../src/network/runtime.js';
import { generateKeyPairSync } from 'node:crypto';
import { platformConfig } from '../../src/local/config.js';

const turn = () => new Promise((resolve) => setImmediate(resolve));

test('offline control import pauses the only writer and cannot resurrect a logout during import', async (t) => {
  let writer = false,
    acceptsLegacyContact,
    release,
    entered;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => 'test',
    authorizeLocal: async () => false,
    acceptsNewConversations: async () => false,
    defaultProvider: { prepare: async () => ({}) },
    open: async (options) => {
      acceptsLegacyContact = await options.acceptsNewConversations?.();
      writer = true;
      return {
        status: { connected: true },
        start: async () => {},
        close: async () => {
          writer = false;
        },
      };
    },
    offlineControl: {
      importPackage: async (input) => {
        assert.equal(writer, false);
        assert.equal(input, 'public');
        entered();
        await gate;
        return 'receipt';
      },
    },
  });
  t.after(async () => {
    release();
    await lifecycle.close();
  });
  lifecycle.login();
  await until(() => lifecycle.status.connected);
  assert.equal(acceptsLegacyContact, false);
  const operation = lifecycle.importControlOffline('public');
  await started;
  lifecycle.logout();
  release();
  assert.equal(await operation, 'receipt');
  await turn();
  assert.equal(writer, false);
  assert.equal(lifecycle.status.connected, false);
});

test('R2 consent capability requires a live authenticated runtime and disappears on logout', async () => {
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => 'native',
    authorizeLocal: async () => false,
    defaultProvider: {
      async prepare() {
        return {};
      },
    },
    async open() {
      return {
        consentAvailable: true,
        status: { connected: true },
        async start() {},
        async close() {},
        consentUI() {},
      };
    },
  });
  try {
    assert.equal(lifecycle.consentAvailable, false);
    lifecycle.login();
    await until(() => lifecycle.status.connected);
    assert.equal(lifecycle.consentAvailable, true);
    lifecycle.logout();
    assert.equal(lifecycle.consentAvailable, false);
  } finally {
    await lifecycle.close();
  }
});

test('network-only forbidden reason remains diagnostic after a running runtime closes', async () => {
  let input,
    revoked = 0;
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => 'native',
    authorizeLocal: async () => false,
    defaultProvider: {
      kind: 'device-connection',
      async prepare() {
        return { kind: 'device-connection' };
      },
    },
    onRevoked: () => {
      revoked++;
    },
    async open(options) {
      input = options;
      return {
        status: { connected: true },
        async start() {},
        async close() {},
        consentUI() {},
      };
    },
  });
  lifecycle.login();
  try {
    await until(() => lifecycle.status.connected);
    input.onClosed('forbidden');
    await turn();
    assert.equal(lifecycle.status.state, 'unavailable');
    assert.equal(lifecycle.status.reason, 'forbidden');
    assert.equal(revoked, 0);
  } finally {
    await lifecycle.close();
  }
});

for (const point of ['prepare', 'start'])
  for (const error of [
    { status: 403 },
    { status: 403, code: 'network.unauthorized' },
    { status: 401 },
    { status: 403, code: 'network.revoked' },
  ])
    test(
      'official lifecycle ' +
        point +
        ' distinguishes denial ' +
        JSON.stringify(error),
      async () => {
        let revoked = 0;
        const lifecycle = createNetworkLifecycle({
          directory: 'unused',
          ctx: {},
          getAccess: async () => 'native',
          authorizeLocal: async () => false,
          defaultProvider: {
            kind: 'device-connection',
            async prepare() {
              if (point === 'prepare') throw error;
              return { kind: 'device-connection' };
            },
          },
          onRevoked: () => {
            revoked++;
          },
          async open() {
            return {
              async start() {
                throw error;
              },
              async close() {},
              consentUI() {},
            };
          },
        });
        lifecycle.login();
        try {
          await until(() => lifecycle.status.state !== 'connecting');
          const expected = error.code === 'network.revoked';
          assert.equal(revoked, expected ? 1 : 0);
          assert.equal(
            lifecycle.status.state,
            expected ? 'idle' : 'unavailable',
          );
          if (!expected)
            assert.equal(
              lifecycle.status.reason,
              error.status === 403 ? 'forbidden' : 'unavailable',
            );
        } finally {
          await lifecycle.close();
        }
      },
    );
test('complete provider detach restores official default after old runtime releases its lock', async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const fallback = {
    kind: 'device-connection',
    async prepare() {
      calls.push('default-prepare');
      return { kind: 'device-connection' };
    },
  };
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    defaultProvider: fallback,
    getAccess: async () => '',
    authorizeLocal: async () => false,
    async open(input) {
      const kind = input.kind ?? 'full';
      calls.push(kind + '-open');
      return {
        status: { connected: true },
        async start() {},
        async close() {
          calls.push(kind + '-close');
          if (kind === 'full') await gate;
        },
        consentUI() {},
      };
    },
  });
  const full = {
    ports: {},
    async prepare() {
      calls.push('full-prepare');
      return {};
    },
  };
  const detach = lifecycle.attach(full);
  lifecycle.login();
  await turn();
  await turn();
  detach();
  await turn();
  assert.equal(calls.includes('default-prepare'), false);
  release();
  await turn();
  await turn();
  assert.equal(calls.includes('default-prepare'), true);
  assert.ok(calls.indexOf('full-close') < calls.indexOf('default-prepare'));
  await lifecycle.close();
});
test('installation alone has zero network side effects; only trusted prepare receives immutable pins', async () => {
  const installation = platformConfig({
    platformOrigin: 'https://portal.example.com',
    issuer: 'https://portal.example.com',
    clientId: 'auriga-dsh',
    providerId: 'team',
    network: {
      realm: '1',
      wssUrl: 'wss://network.example.com/custom/ws',
      roots: [
        {
          kid: 'root',
          public_key_spki: generateKeyPairSync('ed25519')
            .publicKey.export({ format: 'der', type: 'spki' })
            .toString('base64url'),
        },
      ],
    },
  }).network;
  const calls = {
    access: 0,
    tickets: 0,
    keys: 0,
    send: 0,
    authorization: 0,
    open: 0,
  };
  const options = {
    directory: 'unused',
    installation,
    ctx: {
      tools: {
        register() {
          calls.send++;
        },
      },
      emit() {
        calls.authorization++;
      },
    },
    getAccess: async () => {
      calls.access++;
      return 'native';
    },
    authorizeLocal: async () => true,
    async open() {
      calls.open++;
      throw new Error('unexpected open');
    },
  };
  const lifecycle = createNetworkLifecycle(options);
  options.installation = undefined;
  lifecycle.login();
  await turn();
  assert.equal(lifecycle.status.state, 'unconfigured');
  assert.equal(lifecycle.status.available, false);
  assert.ok(Object.values(calls).every((count) => count === 0));
  assert.equal(
    JSON.stringify(lifecycle.status).includes('public_key_spki'),
    false,
  );
  let received;
  lifecycle.attach({
    ports: {
      prepareTicket() {
        calls.tickets++;
      },
      refreshKeys() {
        calls.keys++;
      },
    },
    prepare(input) {
      received = input;
      return new Promise(() => {});
    },
  });
  await until(() => received);
  assert.equal(received.installation, installation);
  assert.deepEqual(Object.keys(received).sort(), [
    'accessToken',
    'installation',
    'signal',
  ]);
  assert.ok(Object.isFrozen(received.installation.roots[0]));
  assert.equal(calls.access, 1);
  assert.ok(
    Object.entries(calls)
      .filter(([key]) => key !== 'access')
      .every(([, count]) => count === 0),
  );
  await lifecycle.close();
});
async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('lifecycle timeout');
    await turn();
  }
}

test('stable desktop generations reset penalties, short flaps back off with jitter and retire their provider', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const calls = [],
    signals = [];
  const lifecycle = createNetworkLifecycle({
    ctx: {},
    directory: 'unused',
    getAccess: async () => '',
    authorizeLocal: async () => false,
    random: () => 0.5,
    defaultProvider: {
      kind: 'device-connection',
      async prepare({ signal }) {
        signals.push(signal);
        return {};
      },
    },
    async open(options) {
      calls.push(options);
      return {
        status: { connected: true },
        async start() {},
        async close() {},
      };
    },
  });
  t.after(() => lifecycle.close());
  lifecycle.login();
  await turn();
  for (const [age, wait] of [
    [200, 375],
    [1500, 750],
    [4000, 1500],
    [600000, 375],
    [600000, 375],
    [100, 750],
  ]) {
    assert.equal(lifecycle.status.connected, true);
    now += age;
    const n = calls.length;
    calls.at(-1).onClosed('unavailable');
    await turn();
    assert.equal(signals.at(-1).aborted, true);
    assert.equal(lifecycle.status.connected, false);
    t.mock.timers.tick(wait - 1);
    await turn();
    assert.equal(calls.length, n);
    t.mock.timers.tick(1);
    await turn();
    assert.equal(calls.length, n + 1);
  }
  calls.at(-1).onClosed('unavailable');
  await turn();
  lifecycle.logout();
  t.mock.timers.tick(600000);
  await turn();
  assert.equal(calls.length, 7);
});

test('a runtime storage failure becomes unavailable and is rebuilt with backoff without relogin', async () => {
  const opened = [];
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => 'native',
    authorizeLocal: async () => true,
    backoff: { baseMs: 10, maxMs: 20 },
    async open(options) {
      opened.push(options);
      const ordinal = opened.length;
      return {
        status: { connected: true },
        async start() {
          if (ordinal === 1) await new Promise(() => {});
        },
        async close() {
          options.onClosed?.('stopped');
        },
        consentUI: () => ({}),
      };
    },
  });
  lifecycle.attach({ prepare: async () => ({}), ports: {} });
  lifecycle.login();
  await until(() => opened.length === 1);
  assert.equal(typeof opened[0].onClosed, 'function');
  opened[0].onClosed('storage_failure');
  assert.equal(lifecycle.status.connected, false);
  assert.equal(lifecycle.status.state, 'unavailable');
  assert.equal(opened.length, 1);
  await until(() => opened.length === 2 && lifecycle.status.connected);
  await lifecycle.close();
});
function fixture() {
  const calls = [];
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => 'native-token',
    authorizeLocal: async () => true,
    async open(options) {
      calls.push(['open', options.prepared]);
      return {
        status: { connected: true },
        async start() {
          calls.push(['start']);
        },
        async close() {
          calls.push(['close']);
        },
        consentUI: () => ({}),
      };
    },
  });
  return {
    lifecycle,
    calls,
    provider: {
      ports: {},
      async prepare(input) {
        assert.equal(input.installation, undefined);
        calls.push(['prepare', input.accessToken]);
        return { id: 'node' };
      },
    },
  };
}
test('shared Linux sessions stay offline and the maintenance channel can suspend an existing connection', async (t) => {
  const env = {
    AURIGA_CLOUD_CHANNEL: 'test',
    AURIGA_CLOUD_MEMBER: '1',
    AURIGA_CLOUD_SHARED: '1',
    AURIGA_CLOUD_NETWORK_PAUSED: '0',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const event = 'auriga:cloud-network';
  const count = process.listenerCount(event);
  const user = fixture();
  t.after(() => user.lifecycle.close());
  user.lifecycle.login();
  user.lifecycle.attach(user.provider);
  await turn();
  if (process.platform !== 'linux') {
    assert.equal(user.lifecycle.status.connected, true);
    assert.equal(process.listenerCount(event), count);
    return;
  }
  // ADR 0026 (1A): shared members use isolated 1+N network identities and stay
  // enabled unless explicitly paused via AURIGA_CLOUD_NETWORK_PAUSED=1.
  await until(() => user.lifecycle.status.connected);
  assert.equal(user.lifecycle.status.connected, true);
  process.env.AURIGA_CLOUD_NETWORK_PAUSED = '1';
  const pausedUser = fixture();
  t.after(() => pausedUser.lifecycle.close());
  pausedUser.lifecycle.login();
  pausedUser.lifecycle.attach(pausedUser.provider);
  await turn();
  assert.deepEqual(pausedUser.calls, []);
  assert.equal(pausedUser.lifecycle.status.available, false);
  assert.throws(() => pausedUser.lifecycle.messagingUI({}), /unavailable/);
  process.env.AURIGA_CLOUD_NETWORK_PAUSED = '0';
  process.env.AURIGA_CLOUD_MEMBER = '0';
  process.env.AURIGA_CLOUD_SHARED = '0';
  const admin = fixture();
  t.after(() => admin.lifecycle.close());
  admin.lifecycle.attach(admin.provider);
  admin.lifecycle.login();
  await until(() => admin.lifecycle.status.connected);
  assert.equal(process.listenerCount(event), count + 1);
  const change = async (paused) => {
    const pending = [];
    process.emit(event, paused, pending);
    await Promise.all(pending);
  };
  await change(true);
  assert.equal(admin.lifecycle.status.connected, false);
  assert.equal(admin.calls.at(-1)[0], 'close');
  admin.lifecycle.logout();
  admin.lifecycle.login();
  admin.lifecycle.attach(admin.provider);
  await turn();
  assert.equal(admin.lifecycle.status.connected, false);
  await change(false);
  await until(() => admin.lifecycle.status.connected);
  assert.deepEqual(pausedUser.calls, []);
  await admin.lifecycle.close();
  assert.equal(process.listenerCount(event), count);
  process.env.AURIGA_CLOUD_NETWORK_PAUSED = '1';
  const restart = fixture();
  t.after(() => restart.lifecycle.close());
  restart.lifecycle.attach(restart.provider);
  restart.lifecycle.login();
  await turn();
  assert.deepEqual(restart.calls, []);
});

function maintenance(t) {
  for (const [key, value] of Object.entries({
    AURIGA_CLOUD_CHANNEL: 'test',
    AURIGA_CLOUD_MEMBER: '0',
    AURIGA_CLOUD_SHARED: '0',
    AURIGA_CLOUD_NETWORK_PAUSED: '0',
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  return async () => {
    const pending = [];
    process.emit('auriga:cloud-network', true, pending);
    assert.ok(pending.length);
    await Promise.all(pending);
  };
}

for (const fails of [false, true])
  test(
    'maintenance waits for the broker to retire a late network_open, cancel fails=' +
      fails,
    { skip: process.platform !== 'linux', timeout: 5000 },
    async (t) => {
      const pause = maintenance(t);
      const first = Promise.withResolvers(),
        release = Promise.withResolvers(),
        cancel = Promise.withResolvers();
      const calls = [];
      const identity = { tenantId: 'tenant', deviceId: 'device' };
      const binding = { shellEpoch: 'epoch', revision: 1 };
      const provider = createBrokerNetworkProvider({
        contexts: {},
        issuer: 'https://portal.example.com',
        origin: 'https://portal.example.com',
        installation: {
          realm: '2',
          wssUrl: 'wss://network.example.com/ws',
          roots: [
            {
              kid: 'root',
              public_key_spki: generateKeyPairSync('ed25519')
                .publicKey.export({ format: 'der', type: 'spki' })
                .toString('base64url'),
            },
          ],
        },
        broker: {
          state: {
            fence: () => () => {},
            current: () => ({ identity, ...binding }),
            subscribeInvalidation: () => () => {},
          },
          async call(method) {
            calls.push(method);
            assert.equal(method, 'network_open');
            first.resolve();
            await release.promise;
            return {
              body: {
                streamId: 'late',
                binding,
                registration: {
                  tenant: 'tenant',
                  device: 'device',
                  realm: '2',
                  node: '64',
                  systemAddress: 'aur1:2.40.0',
                },
              },
            };
          },
          async subscribeStream() {
            calls.push('subscribe');
          },
          async streamCommand({ action }) {
            calls.push(action);
            if (action === 'cancel') {
              await cancel.promise;
              if (fails) throw new Error('cancel failed');
            }
          },
        },
      });
      const lifecycle = createNetworkLifecycle({
        ctx: {},
        directory: 'unused',
        defaultProvider: provider,
        getAccess: async () => 'test',
        authorizeLocal: async () => false,
        open: (input) =>
          openNetworkRuntime({
            ...input,
            stores: {
              ledger: { open: async () => ({ close: async () => {} }) },
            },
          }),
      });
      t.after(async () => {
        release.resolve();
        cancel.resolve();
        await lifecycle.close();
        provider.close();
      });
      lifecycle.login();
      await first.promise;
      let success = false;
      const result = pause().then(() => {
        success = true;
      });
      const done = fails ? assert.rejects(result) : result;
      release.resolve();
      await turn();
      cancel.resolve();
      assert.deepEqual(calls, ['network_open', 'cancel']);
      assert.equal(success, false);
      await done;
      assert.equal(success, !fails);
    },
  );

test(
  'maintenance cannot acknowledge a failed runtime shutdown',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const pause = maintenance(t);
    const lifecycle = createNetworkLifecycle({
      ctx: {},
      directory: 'unused',
      getAccess: async () => 'test',
      authorizeLocal: async () => false,
      open: async () => ({
        status: { connected: true },
        async start() {},
        async close() {
          throw new Error('stop failed');
        },
      }),
    });
    t.after(() => lifecycle.close());
    lifecycle.attach({ prepare: async () => ({}), ports: {} });
    lifecycle.login();
    await until(() => lifecycle.status.connected);
    await assert.rejects(pause());
    await assert.rejects(pause());
  },
);

test('one authenticated DSH shares one runtime; logout/disposal removes it and relogin rebuilds', async () => {
  const { lifecycle, calls, provider } = fixture();
  lifecycle.attach(provider);
  await turn();
  assert.deepEqual(calls, []);
  lifecycle.login();
  lifecycle.login();
  await turn();
  assert.equal(calls.filter(([kind]) => kind === 'start').length, 1);
  lifecycle.logout();
  assert.equal(lifecycle.status.connected, false);
  await turn();
  assert.equal(calls.filter(([kind]) => kind === 'close').length, 1);
  lifecycle.login();
  await turn();
  assert.equal(calls.filter(([kind]) => kind === 'start').length, 2);
  await lifecycle.close();
  assert.throws(() => lifecycle.consentUI({}), /unavailable/);
});
test('logout during prepare ignores late credentials and never opens a runtime', async () => {
  const { lifecycle, calls, provider } = fixture();
  let release;
  provider.prepare = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  lifecycle.login();
  lifecycle.attach(provider);
  await turn();
  lifecycle.logout();
  release({ id: 'stale-node' });
  await turn();
  assert.deepEqual(calls, []);
  await lifecycle.close();
});
test('provider unload retires connection even while native login remains valid', async () => {
  const { lifecycle, calls, provider } = fixture();
  lifecycle.login();
  const detach = lifecycle.attach(provider);
  await turn();
  detach();
  assert.equal(lifecycle.status.connected, false);
  await turn();
  assert.equal(calls.filter(([kind]) => kind === 'close').length, 1);
  assert.equal(lifecycle.status.state, 'unconfigured');
  await lifecycle.close();
});

test('closing never waits for an uncooperative obsolete prepare response', async () => {
  const { lifecycle, calls, provider } = fixture();
  let release;
  provider.prepare = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  lifecycle.attach(provider);
  lifecycle.login();
  await turn();
  await lifecycle.close();
  assert.equal(lifecycle.status.connected, false);
  release({ id: 'obsolete' });
  await turn();
  assert.deepEqual(calls, []);
});

for (const kind of ['device-connection', 'legacy'])
  for (const error of [
    { status: 401 },
    { status: 403 },
    { status: 403, code: 'network.unauthorized' },
  ])
    test(
      'temporary lifecycle denial retries and restores messaging ' +
        kind +
        JSON.stringify(error),
      async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const retryMs = 20;
        let attempts = 0,
          revoked = 0;
        const lifecycle = createNetworkLifecycle({
          directory: 'unused',
          ctx: {},
          getAccess: async () => 'native',
          authorizeLocal: async () => false,
          backoff: { baseMs: retryMs, maxMs: retryMs },
          random: () => 1,
          defaultProvider: {
            ...(kind === 'device-connection' ? { kind } : {}),
            async prepare() {
              if (++attempts === 1) throw error;
              return {};
            },
          },
          onRevoked() {
            revoked++;
          },
          async open() {
            return {
              status: { connected: true },
              async start() {},
              async close() {},
              messagingUI() {
                return 'ready';
              },
            };
          },
        });
        t.after(() => lifecycle.close());
        lifecycle.login();
        await turn();
        t.mock.timers.tick(retryMs - 1);
        await turn();
        assert.equal(attempts, 1);
        assert.equal(lifecycle.status.state, 'unavailable');
        assert.throws(() => lifecycle.messagingUI({}), /unavailable/);
        assert.equal(revoked, 0);
        t.mock.timers.tick(1);
        await turn();
        assert.equal(attempts, 2);
        assert.equal(revoked, 0);
        assert.equal(lifecycle.status.connected, true);
        assert.equal(lifecycle.messagingUI({}), 'ready');
      },
    );

test('cloud failures expose a fixed issue only during the active login', async (t) => {
  const previous = process.env.AURIGA_CLOUD_CHANNEL;
  process.env.AURIGA_CLOUD_CHANNEL = 'test';
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: {},
    getAccess: async () => '',
    authorizeLocal: async () => false,
    defaultProvider: {
      kind: 'device-connection',
      async prepare() {
        throw Object.assign(new Error('private message'), {
          status: 403,
          code: 'private code',
        });
      },
    },
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.AURIGA_CLOUD_CHANNEL;
    else process.env.AURIGA_CLOUD_CHANNEL = previous;
    await lifecycle.close();
  });
  lifecycle.login();
  await until(() => lifecycle.status.state === 'unavailable');
  assert.equal(
    lifecycle.status.cloudIssue,
    process.platform === 'linux' ? 'denied' : undefined,
  );
  assert.doesNotMatch(JSON.stringify(lifecycle.status), /private/);
  lifecycle.logout();
  assert.equal(lifecycle.status.cloudIssue, undefined);
});

test('cloud reports current failure across reconnects while logs stay deduplicated', async (t) => {
  const previous = process.env.AURIGA_CLOUD_CHANNEL;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  process.env.AURIGA_CLOUD_CHANNEL = 'test';
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    if (previous === undefined) delete process.env.AURIGA_CLOUD_CHANNEL;
    else process.env.AURIGA_CLOUD_CHANNEL = previous;
  });
  const logs = [];
  let diagnostics;
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: { logger: { warn: (line) => logs.push(line) } },
    getAccess: async () => '',
    authorizeLocal: async () => false,
    defaultProvider: {
      kind: 'device-connection',
      async prepare() {
        return {};
      },
    },
    async open(input) {
      diagnostics = input.diagnostics;
      return {
        status: { connected: false },
        async start() {},
        async close() {},
      };
    },
  });
  t.after(() => lifecycle.close());
  lifecycle.login();
  await until(() => !!diagnostics);
  const failure = (phase, code) => diagnostics.scope(phase).fail({ code });
  failure('ledger_open', 'ledger_locked');
  assert.equal(lifecycle.status.cloudIssue, 'ledger_locked');
  diagnostics.milestone('ready');
  assert.equal(lifecycle.status.cloudIssue, undefined);
  const error = Object.assign(new Error('private'), { status: 503 });
  diagnostics.scope('keys_http').fail(error);
  diagnostics.scope('wss_connect').fail(error);
  assert.equal(lifecycle.status.cloudIssue, 'keys');
  await diagnostics.scope('normal_ready').run(async () => ({}));
  assert.equal(lifecycle.status.cloudIssue, undefined);
  diagnostics.scope('keys_http').fail(error);
  assert.equal(lifecycle.status.cloudIssue, 'keys');
  failure('keys_announcement_http', 'http_error');
  assert.equal(lifecycle.status.cloudIssue, 'announcement');
  failure('runtime_open', 'unknown');
  assert.equal(lifecycle.status.cloudIssue, 'announcement');
  assert.equal(logs.length, 4);
  lifecycle.logout();
  failure('ledger_restore', 'ledger_missing');
  assert.equal(lifecycle.status.cloudIssue, undefined);
});

test('cloud waits quietly for a grant, then reports a real 503', async (t) => {
  const previous = process.env.AURIGA_CLOUD_CHANNEL;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  process.env.AURIGA_CLOUD_CHANNEL = 'test';
  const logs = [];
  let attempts = 0;
  let pending = true;
  let authorized = false;
  const lifecycle = createNetworkLifecycle({
    directory: 'unused',
    ctx: { logger: { warn: (line) => logs.push(line) } },
    getAccess: async () => '',
    authorizeLocal: async () => false,
    backoff: { baseMs: 5, maxMs: 10 },
    async open() {
      return {
        status: { connected: false, state: 'starting' },
        async start() {},
        async close() {},
      };
    },
    defaultProvider: {
      kind: 'device-connection',
      async prepare() {
        attempts++;
        if (authorized) return {};
        throw Object.assign(new Error('private socket'), {
          status: 503,
          code: pending ? 'cloud.grant_pending' : 'common.unavailable',
        });
      },
    },
  });
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform);
    if (previous === undefined) delete process.env.AURIGA_CLOUD_CHANNEL;
    else process.env.AURIGA_CLOUD_CHANNEL = previous;
    await lifecycle.close();
  });
  lifecycle.login();
  await until(() => attempts >= 3);
  assert.equal(lifecycle.status.cloudIssue, 'grant_pending');
  assert.equal(lifecycle.status.connected, false);
  assert.equal(logs.length, 0);
  pending = false;
  await until(() => lifecycle.status.cloudIssue === 'configuration');
  assert.equal(logs.length, 1);
  assert.doesNotMatch(JSON.stringify(logs), /private socket/);
  pending = true;
  await until(() => lifecycle.status.cloudIssue === 'grant_pending');
  authorized = true;
  await until(() => lifecycle.status.state === 'starting');
  assert.equal(lifecycle.status.cloudIssue, undefined);
});
