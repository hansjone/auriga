import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, send } from './http-fixture.js';
import fs, { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request as httpRequest } from 'node:http';
import {
  createSettingsHandler,
  installSettings,
} from '../../src/settings/host.js';
import { createSettingsStore } from '../../src/settings/store.js';
import { createPrivateSkills } from '../../src/resources/private-skills.js';
import { createConnectionDiagnostics } from '../../src/local/diagnostic-events.js';
import { createConnectRuntime } from '../../src/local/runtime.js';
import { brokerFixture } from '../broker-fixture.js';
import { unzip } from '../diagnostic-zip-fixture.js';

test('the settings probe feeds the desktop diagnostic export using the running DSH version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-probe-export-'));
  const env = ['DSH_VERSION', 'DSH_CLIENT_VERSION'].map((name) => [
    name,
    process.env[name],
  ]);
  t.after(async () => {
    for (const [name, value] of env) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  for (const [name] of env) delete process.env[name];
  const desktopRoot = join(dir, 'installed');
  const running = join(desktopRoot, 'versions', 'desktop-old');
  const runtimeDir = join(running, 'auriga', 'runtime');
  await mkdir(runtimeDir, { recursive: true });
  const desktopRuntime = join(runtimeDir, 'update.mjs');
  await writeFile(desktopRuntime, '');
  await writeFile(
    join(desktopRoot, 'install.json'),
    JSON.stringify({ current: 'desktop-new' }),
  );
  const manifest = join(running, 'manifest.json');
  const manifestJson = JSON.stringify({
    bundleVersion: '1.2.3',
    upstream: { name: '@deepseek-ai/dsh', version: '0.2.1-rc.3' },
    plugin: { name: 'auriga-dsh', version: '0.1.17' },
    files: Object.fromEntries(
      Array.from({ length: 4096 }, (_, i) => [
        'upstream/node_modules/module-' + i + '/index.js',
        'a'.repeat(64),
      ]),
    ),
  });
  assert.ok(Buffer.byteLength(manifestJson) > 256 * 1024);
  await writeFile(manifest, manifestJson);
  const origin = 'https://platform.example.com';
  const connection = brokerFixture();
  const call = connection.ipc.call;
  const reconnect = Promise.withResolvers();
  let available = false,
    fail = false,
    probeCalls = 0;
  connection.ipc.call = async (command) => {
    if (command.action === 'reconnect') reconnect.resolve();
    if (command.call?.operation !== 'provider_diagnostic') return call(command);
    probeCalls++;
    return {
      requestId: command.requestId,
      operation: command.call.operation,
      ...(fail
        ? {
            error: {
              code: 'common.unavailable',
              retryable: true,
              upstreamStatus: 503,
            },
          }
        : { output: { statusCode: 200, body: { available } } }),
    };
  };
  const runtime = await createConnectRuntime({
    config: { platformOrigin: origin },
    directory: join(dir, 'runtime'),
    connection,
    ctx: {},
  });
  t.after(() => runtime.close());
  const handler = createSettingsHandler({
    store: await createSettingsStore(join(dir, 'settings')),
    auth: { requestRejection() {} },
    activeOrigin: origin,
    diagnosticRuntime: () => runtime,
    diagnosticPaths: {
      plugin: join(dir, 'logs'),
      dataHome: dir,
      desktopRoot,
      desktopRuntime,
    },
  });
  const post = (path, body) =>
    request(path, {
      method: 'POST',
      origin: 'http://localhost:3000',
      body,
      headers: { 'content-type': 'application/json', 'x-auriga-settings': '1' },
    });
  const testOrigin = async (platformOrigin) =>
    JSON.parse((await send(handler, post('test', { platformOrigin }))).body);
  const exportSnapshot = async () => {
    const download = await send(handler, post('diagnostics/export', {}));
    assert.equal(download.status, 200);
    return JSON.parse(unzip(download.body).get('diagnostics-snapshot.json'));
  };
  assert.deepEqual(await testOrigin('https://different.example.com'), {
    reachable: false,
    reason: 'unavailable',
  });
  assert.equal(probeCalls, 0);

  available = true;
  connection.transition('unreachable');
  const recovering = testOrigin(origin);
  await reconnect.promise;
  assert.equal(probeCalls, 0);
  assert.equal(runtime.diagnostics().linkHealth, 'unavailable');
  connection.transition('authenticated');
  assert.deepEqual(await recovering, { reachable: true });
  assert.equal(probeCalls, 1);
  assert.equal((await exportSnapshot()).linkHealth, 'healthy');

  available = false;
  assert.deepEqual(await testOrigin(origin), { reachable: true });
  const view = JSON.parse((await send(handler, request('state'))).body);
  assert.equal(view.linkHealth, 'degraded');
  assert.equal(view.lastFailure.reason, 'provider_not_ready');
  const opened = Promise.withResolvers(),
    release = Promise.withResolvers();
  const open = fs.open;
  let held = false;
  t.mock.method(fs, 'open', async (path, ...args) => {
    if (path === manifest && !held) {
      held = true;
      opened.resolve();
      await release.promise;
    }
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  const previousDownload = exportSnapshot();
  let freshDownload;
  try {
    await opened.promise;
    available = true;
    assert.deepEqual(await testOrigin(origin), { reachable: true });
    freshDownload = exportSnapshot();
  } finally {
    release.resolve();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const degraded = await previousDownload;
  assert.equal(degraded.linkHealth, 'degraded');
  assert.equal(degraded.lastFailure.reason, 'provider_not_ready');
  assert.equal(degraded.lastFailure.correlation_id, view.lastFailure.traceId);
  assert.equal(degraded.versions.client, '0.2.1-rc.3');
  assert.equal(degraded.versions.desktop, '1.2.3');
  assert.equal((await freshDownload).linkHealth, 'healthy');
  fail = true;
  assert.deepEqual(await testOrigin(origin), {
    reachable: false,
    reason: 'http',
    status: 503,
  });
  assert.equal((await exportSnapshot()).linkHealth, 'degraded');
  assert.equal(probeCalls, 4);
});

test('settings diagnostics exposes a bounded summary and only downloads for an admitted same-origin write', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-diagnostics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const diagnostics = createConnectionDiagnostics();
  const traceId = '0123456789abcdef0123456789abcdef';
  diagnostics.record('WARN', 'broker', 'verify_package', {
    reason: 'package_invalid',
    code: 'unknown-secret-code',
    trace_id: traceId,
  });
  for (let i = 0; i < 15; i++)
    diagnostics.record('INFO', 'shell', 'shell_state', {
      state: 'authenticated',
    });
  const handoffs = [];
  let rejected = 401;
  const handler = createSettingsHandler({
    store: await createSettingsStore(join(dir, 'settings')),
    auth: { requestRejection: () => rejected },
    activeOrigin: '',
    diagnosticRuntime: () => ({
      diagnostics: () => ({
        authState: 'authenticated',
        linkHealth: 'unverified',
        ...diagnostics.snapshot(),
      }),
      reportHandoff: (reason) => handoffs.push(reason),
    }),
    diagnosticPaths: {
      plugin: join(dir, 'plugin'),
      dataHome: dir,
      desktopRoot: '',
    },
  });
  const post = (
    path = 'diagnostics/export',
    origin = 'http://localhost:3000',
    headers = {},
  ) =>
    request(path, {
      method: 'POST',
      origin,
      body: {},
      headers: {
        'content-type': 'application/json',
        'x-auriga-settings': '1',
        ...headers,
      },
    });
  assert.equal((await send(handler, post())).status, 401);
  rejected = undefined;
  assert.equal(
    (await send(handler, post('diagnostics/export', 'https://wrong.example')))
      .status,
    403,
  );
  assert.equal(
    (
      await send(
        handler,
        post('diagnostics/export', undefined, {
          'sec-fetch-site': 'cross-site',
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await send(
        handler,
        post('diagnostics/export', undefined, { 'x-auriga-settings': 'wrong' }),
      )
    ).status,
    403,
  );
  assert.equal(
    (await send(handler, request('diagnostics/export'))).status,
    404,
  );
  const read = JSON.parse((await send(handler, request('state'))).body);
  assert.equal(read.exportAvailable, true);
  assert.equal(read.logDirectory.plugin, join(dir, 'plugin'));
  assert.equal(read.logDirectory.desktop, join(dir, 'auriga', 'logs'));
  assert.equal(read.recentEvents.length, 10);
  assert.deepEqual(
    [read.lastFailure.stage, read.lastFailure.reason, read.lastFailure.traceId],
    ['verify_package', 'package_invalid', traceId],
  );
  assert.equal(read.lastFailure.code, undefined);
  const res = await send(handler, post());
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/zip');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(res.headers['content-length'], res.body.length);
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="auriga-diagnostics-[\dTZ-]+\.zip"$/,
  );
  assert.match(res.headers['x-auriga-bundle-id'], /^[\da-f-]{36}$/);
  assert.equal(res.body.readUInt32LE(), 0x04034b50);
  assert.ok(!res.body.includes('unknown-secret-code'));
  assert.equal(
    (
      await send(
        handler,
        post('handoff/exchange_failed', 'https://wrong.example'),
      )
    ).status,
    403,
  );
  assert.equal(
    (await send(handler, post('handoff/raw-secret-probe'))).status,
    404,
  );
  assert.equal(
    (await send(handler, post('handoff/followup_elapsed', ''))).status,
    200,
  );
  assert.deepEqual(handoffs, ['followup_elapsed']);
});

test('desktop restart requires an admitted same-origin settings request and a ready tray', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let rejected;
  let ready = false;
  let calls = 0;
  const desktop = {
    status: () => ({ restartRequired: ready, canRestart: true }),
    restart: async () => {
      calls++;
      return ready;
    },
  };
  const handler = createSettingsHandler({
    store: await createSettingsStore(dir),
    auth: { requestRejection: () => rejected },
    activeOrigin: '',
    desktop: () => desktop,
  });
  const restart = () =>
    request('desktop', {
      method: 'POST',
      origin: 'http://localhost:3000',
      body: { action: 'restart' },
      headers: {
        'content-type': 'application/json',
        'x-auriga-settings': '1',
      },
    });
  rejected = 401;
  assert.equal((await send(handler, restart())).status, 401);
  rejected = undefined;
  const cross = restart();
  cross.headers.origin = 'https://other.example.com';
  assert.equal((await send(handler, cross)).status, 403);
  assert.equal(calls, 0);
  assert.equal((await send(handler, restart())).status, 409);
  ready = true;
  assert.equal((await send(handler, restart())).status, 202);
  assert.equal(calls, 2);
  const read = await send(handler, request('desktop'));
  assert.deepEqual(JSON.parse(read.body), { desktop: desktop.status() });
});

for (const mode of ['connect', 'managed'])
  test(
    'native owner control import works offline with same-origin admission: ' +
      mode,
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'auriga-control-route-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const store = await createSettingsStore(join(dir, 'settings'));
      let rejected,
        calls = 0;
      const handler = createSettingsHandler({
        store,
        mode,
        activeOrigin: '',
        auth: { requestRejection: () => rejected },
        networkControl: () => ({
          available: true,
          importPackage: async (input) => {
            calls++;
            assert.equal(input, 'original public JSON');
            return { package_id: 'installed' };
          },
        }),
      });
      const write = (
        body = { packageJson: 'original public JSON' },
        headers = {},
      ) =>
        request('network-control', {
          method: 'POST',
          origin: 'http://localhost:3000',
          body,
          headers: {
            'content-type': 'application/json',
            'x-auriga-settings': '1',
            ...headers,
          },
        });
      rejected = 401;
      assert.equal((await send(handler, write())).status, 401);
      rejected = undefined;
      const cross = write();
      cross.headers.origin = 'https://other.example.com';
      assert.equal((await send(handler, cross)).status, 403);
      assert.equal(
        (await send(handler, write(undefined, { 'x-auriga-settings': '0' })))
          .status,
        403,
      );
      assert.equal(
        (
          await send(
            handler,
            write({
              packageJson: 'original public JSON',
              keyFile: 'forbidden',
            }),
          )
        ).status,
        400,
      );
      assert.equal(calls, 0);
      const response = await send(handler, write());
      assert.equal(response.status, 200);
      assert.equal(calls, 1);
      assert.equal(JSON.parse(response.body).receipt.package_id, 'installed');
      assert.deepEqual(
        JSON.parse((await send(handler, request('state'))).body).networkControl,
        { available: true },
      );
    },
  );

test('private skills use native owner admission and same-origin writes offline, including managed mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-private-route-'));
  try {
    const store = await createSettingsStore(join(dir, 'settings'));
    const privateSkills = createPrivateSkills({ home: dir });
    let rejected;
    const handler = createSettingsHandler({
      store,
      privateSkills,
      activeOrigin: '',
      mode: 'managed',
      auth: { requestRejection: () => rejected },
    });
    const source =
      '---\nname: example\ndescription: "Private skill"\n---\nPrivate body';
    const write = (body, headers = {}) =>
      request('skills', {
        method: 'POST',
        origin: 'http://localhost:3000',
        body,
        headers: {
          'content-type': 'application/json',
          'x-auriga-settings': '1',
          ...headers,
        },
      });
    rejected = 401;
    assert.equal(
      (await send(handler, write({ action: 'create', source }))).status,
      401,
    );
    rejected = undefined;
    const cross = write({ action: 'create', source });
    cross.headers.origin = 'https://evil.example.com';
    assert.equal((await send(handler, cross)).status, 403);
    assert.equal(
      (
        await send(
          handler,
          write({ action: 'create', source }, { 'x-auriga-settings': '0' }),
        )
      ).status,
      403,
    );
    assert.deepEqual(
      JSON.parse((await send(handler, request('skills'))).body).items,
      [],
    );
    const created = await send(handler, write({ action: 'create', source }));
    assert.equal(created.status, 200);
    const row = JSON.parse(created.body);
    assert.equal(row.name, 'example');
    assert.equal(
      (
        await send(
          handler,
          write({
            action: 'remove',
            name: row.name,
            enabled: true,
            revision: 'stale',
          }),
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await send(
          handler,
          write({
            action: 'read',
            name: row.name,
            enabled: true,
            home: 'untrusted',
          }),
        )
      ).status,
      400,
    );
    assert.equal(
      (await send(handler, write({ action: 'create', source }))).status,
      409,
    );
    assert.equal(
      (
        await send(
          handler,
          write({
            action: 'disable',
            name: row.name,
            enabled: true,
            revision: row.revision,
          }),
        )
      ).status,
      200,
    );
    const listed = JSON.parse(
      (await send(handler, request('skills'))).body,
    ).items;
    assert.equal(listed[0].enabled, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('plain HTTP ingress accepts trusted external HTTPS origin, never forwarded headers or invalid CSRF/native auth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-proxy-'));
  let server;
  try {
    const store = await createSettingsStore(dir);
    const handler = createSettingsHandler({
      store,
      activeOrigin: '',
      uiOrigin: 'https://instance.example.com:8443',
      auth: {
        requestRejection: (req) =>
          req.headers['x-native-test'] === 'valid' ? undefined : 401,
      },
    });
    const directHandler = createSettingsHandler({
      store,
      activeOrigin: '',
      auth: {
        requestRejection: (req) =>
          req.headers['x-native-test'] === 'valid' ? undefined : 401,
      },
    });
    server = createServer((req, res) => {
      const direct = req.url.startsWith('/direct/');
      if (direct) req.url = req.url.slice('/direct'.length);
      void (direct ? directHandler : handler)(req, res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const sendHTTP = (headers = {}, method = 'POST', direct = false) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path:
              (direct ? '/direct' : '') +
              '/auriga/settings/' +
              (method === 'GET' ? 'state' : 'save'),
            method,
            headers: {
              host: 'upstream.internal:3000',
              origin: 'https://instance.example.com:8443',
              'content-type': 'application/json',
              'x-auriga-settings': '1',
              'x-native-test': 'valid',
              ...headers,
            },
          },
          (res) => {
            res.resume();
            res.once('end', () => resolve(res.statusCode));
          },
        );
        req.once('error', reject);
        req.end(
          method === 'GET'
            ? undefined
            : JSON.stringify({
                platformOrigin: 'https://example.com',
                deployment: 'local',
              }),
        );
      });
    assert.equal(await sendHTTP(), 200);
    assert.equal(await sendHTTP({}, 'GET'), 200);
    for (const origin of [
      'https://evil.example.com:8443',
      'http://instance.example.com:8443',
      'https://instance.example.com',
      'https://instance.example.com:9443',
      'null',
      [
        'https://instance.example.com:8443',
        'https://instance.example.com:8443',
      ],
    ]) {
      assert.equal(
        await sendHTTP({
          origin,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'instance.example.com:8443',
          forwarded: 'proto=https;host=instance.example.com:8443',
        }),
        403,
      );
    }
    assert.equal(await sendHTTP({ 'x-auriga-settings': 'invalid' }), 403);
    assert.equal(await sendHTTP({ 'x-native-test': 'invalid' }), 401);
    assert.equal(await sendHTTP({ 'sec-fetch-site': 'cross-site' }), 403);
    assert.equal(await sendHTTP({ origin: '' }), 403);
    assert.equal(
      await sendHTTP({ origin: 'http://upstream.internal:3000' }, 'POST', true),
      200,
    );
    assert.equal(
      await sendHTTP(
        {
          origin: 'https://upstream.internal:3000',
          'x-forwarded-proto': 'https',
        },
        'POST',
        true,
      ),
      403,
    );
    assert.equal(
      await sendHTTP({ origin: 'https://example.com' }, 'POST', true),
      403,
      'saved platform origin never establishes UI trust',
    );
    assert.equal(store.snapshot().deployment, 'local');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('settings route rejects missing native capability, unauthenticated, cross-origin and non-JSON writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-route-'));
  try {
    const store = await createSettingsStore(dir);
    const make = (auth) =>
      createSettingsHandler({ store, auth, activeOrigin: '' });
    assert.equal((await send(make({}), request('state'))).status, 503);
    assert.equal(
      (await send(make({ requestRejection: () => 401 }), request('state')))
        .status,
      401,
    );
    const handler = make({ requestRejection: () => undefined });
    const spoofed = request('save', {
      method: 'POST',
      origin: 'https://localhost:3000',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'localhost:3000',
        'content-type': 'application/json',
        'x-auriga-settings': '1',
      },
      body: { platformOrigin: 'https://example.com', deployment: 'local' },
    });
    assert.equal((await send(handler, spoofed)).status, 403);
    const duplicate = request('state', { origin: 'http://localhost:3000' });
    duplicate.rawHeaders.push('Host', 'localhost:3000');
    assert.equal((await send(handler, duplicate)).status, 403);
    for (const uiOrigin of [
      'https://example.com/',
      'https://user@example.com',
      'https://example.com/path',
      'https://example.com:443',
      'ftp://example.com',
      '',
    ])
      assert.throws(() =>
        createSettingsHandler({ store, auth: {}, activeOrigin: '', uiOrigin }),
      );
    const body = { platformOrigin: 'https://example.com', deployment: 'local' };
    for (const origin of [undefined, 'http://example.com', 'null']) {
      assert.equal(
        (await send(handler, request('save', { method: 'POST', origin, body })))
          .status,
        403,
      );
    }
    assert.equal(
      (
        await send(
          handler,
          request('save', {
            method: 'POST',
            origin: 'http://localhost:3000',
            body,
          }),
        )
      ).status,
      403,
    );
    const headers = {
      'content-type': 'application/json',
      'x-auriga-settings': '1',
    };
    const res = await send(
      handler,
      request('save', {
        method: 'POST',
        origin: 'http://localhost:3000',
        body,
        headers,
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).deployment, 'local');
    assert.equal(
      JSON.parse((await send(handler, request('state'))).body).activeOrigin,
      '',
    );
    const invalid = await send(
      handler,
      request('save', {
        method: 'POST',
        origin: 'http://localhost:3000',
        body: { ...body, platformOrigin: 'http://example.com' },
        headers,
      }),
    );
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(invalid.body).reason, 'httpsRequired');
    assert.equal((await send(handler, request('../store.js'))).status, 404);
    assert.match(
      (await send(handler, request('view.js'))).headers['content-type'],
      /javascript/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('public host adapter owns a profile-scoped route and disposal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-host-'));
  let route,
    disposed = false;
  try {
    const ctx = {
      profileContext: { dir },
      connection: { requestRejection: () => undefined },
      webServer: {
        register(value) {
          route = value;
          return () => {
            disposed = true;
          };
        },
      },
      effect(fn) {
        this.dispose = fn();
      },
      inject(keys, callback) {
        if (
          keys.length === 1 &&
          ['agentPresets', 'workspaceRegistry', 'sessionController'].includes(
            keys[0],
          )
        )
          return;
        assert.deepEqual(keys, ['profileContext']);
        this.ready = callback(this);
      },
    };
    installSettings(
      ctx,
      {
        browserOrigin: {
          scheme: 'https',
          host: 'instance.example.com',
          port: 8443,
        },
        connect: { platformOrigin: 'https://example.com' },
      },
      { uiOrigin: 'https://ignored.example.com' },
    );
    await ctx.ready;
    assert.equal(route.path, '/auriga/settings');
    const accepted = request('state', {
      origin: 'https://instance.example.com:8443',
    });
    assert.equal((await send(route.handler, accepted)).status, 200);
    const denied = request('state', { origin: 'https://ignored.example.com' });
    assert.equal((await send(route.handler, denied)).status, 403);
    assert.equal(
      JSON.parse((await send(route.handler, request('state'))).body).deviceName,
      null,
    );
    assert.equal(
      JSON.parse((await send(route.handler, request('state'))).body)
        .activeOrigin,
      'https://example.com',
    );
    ctx.dispose();
    assert.equal(disposed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('control import rejects declared oversize before reading and stops chunked input at the first excess', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-control-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const handler = createSettingsHandler({
    store: await createSettingsStore(dir),
    activeOrigin: '',
    auth: { requestRejection: () => undefined },
    networkControl: () => ({
      available: true,
      importPackage: async () => {
        throw Error('must not import');
      },
    }),
  });
  const make = () =>
    request('network-control', {
      method: 'POST',
      origin: 'http://localhost:3000',
      headers: { 'content-type': 'application/json', 'x-auriga-settings': '1' },
    });
  const declared = make();
  declared.headers['content-length'] = String(64 * 1024 * 1024 + 1);
  let reads = 0,
    closed = false;
  declared[Symbol.asyncIterator] = async function* () {
    reads++;
    yield Buffer.from('ignored');
  };
  assert.equal((await send(handler, declared)).status, 413);
  assert.equal(reads, 0);
  const chunked = make(),
    chunk = Buffer.alloc(8 * 1024 * 1024);
  chunked[Symbol.asyncIterator] = async function* () {
    try {
      for (let i = 0; i < 100; i++) {
        reads++;
        yield chunk;
      }
    } finally {
      closed = true;
    }
  };
  assert.equal((await send(handler, chunked)).status, 413);
  assert.equal(reads, 9);
  assert.equal(closed, true);
});
