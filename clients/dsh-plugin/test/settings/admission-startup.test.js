import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { apply } from '../../src/plugin.js';
import { logDirectory } from '../../src/observability/index.js';
import { createSettingsStore } from '../../src/settings/store.js';
import { catalogFixture } from '../resources/catalog-fixture.js';

const nativePeer = { principal: { kind: 'owner' } };

// Public host-port lifecycle fixture, not a real DSH/browser or IAM claim.
async function installation(t, preferences) {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-startup-admission-'));
  const routes = [],
    injections = [],
    disposers = [],
    effects = new Map();
  const hostEvents = new EventEmitter();
  const native = (req) =>
    req.headers.cookie?.split('; ').includes('native=valid');
  const ctx = {
    connection: {
      admit(req) {
        return native(req) ? { peer: nativePeer } : { rejection: 401 };
      },
      requestRejection(req) {
        return this.admit(req).rejection;
      },
      authorizeIndex(req, res) {
        if (native(req)) return true;
        res.writeHead(401);
        res.end();
        return false;
      },
      isTrusted(req) {
        return req.headers.host === 'localhost:3000';
      },
    },
    webServer: {
      protocol: 'http:',
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
    on(name, callback) {
      assert.ok(
        [
          'connection/request',
          'plugin-manager/changed',
          'auriga/private-skills/changed',
          'tools/execute',
          'tools/result',
        ].includes(name),
        name,
      );
      hostEvents.on(name, callback);
      return () => hostEvents.off(name, callback);
    },
    effect(fn, name) {
      const dispose = fn();
      if (dispose) {
        disposers.push(dispose);
        effects.set(name, dispose);
      }
    },
    inject(keys, callback) {
      if (keys.includes('llm') || keys.includes('aurigaNetwork')) return;
      const row = { keys, callback, started: false, disposed: false };
      const childEffects = [];
      if (keys.join(',') === 'shellEnv,webServer' && ctx.shellEnv) {
        row.started = true;
        callback({
          ...ctx,
          effect(fn) {
            childEffects.push(fn());
          },
          on(name, listener) {
            childEffects.push(ctx.on(name, listener));
          },
        });
      }
      injections.push(row);
      return {
        dispose: () => {
          row.disposed = true;
          for (const dispose of childEffects.reverse()) dispose?.();
        },
      };
    },
  };
  t.after(async () => {
    await Promise.all(disposers.reverse().map((dispose) => dispose()));
    await rm(dir, { recursive: true, force: true });
  });
  if (preferences) {
    const store = await createSettingsStore(join(dir, 'auriga-settings'));
    await store.save(preferences);
  }
  function request(
    path = '/api/test',
    body,
    cookies = 'native=valid',
    extra = {},
  ) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    const socket = new EventEmitter();
    socket.destroy = () => {
      socket.destroyed = true;
      socket.emit('close');
    };
    Object.assign(req, {
      url: path,
      method: body ? 'POST' : 'GET',
      socket,
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        cookie: cookies,
        'content-type': 'application/json',
        ...extra,
      },
    });
    req.rawHeaders = Object.entries(req.headers).flat();
    return req;
  }
  function response() {
    const res = new EventEmitter();
    res.writeHead = (status, headers) => {
      res.status = status;
      res.headers = headers ?? {};
    };
    res.end = (body) => {
      res.body = body;
      res.writableEnded = true;
    };
    res.destroy = () => {
      res.destroyed = true;
      res.emit('close');
    };
    return res;
  }
  async function call(path, body, cookies, extra) {
    const req = request(path, body, cookies, extra),
      res = response();
    const route = routes
      .filter((row) => path.startsWith(row.path))
      .sort((a, b) => b.path.length - a.path.length)[0];
    await route.handler(req, res);
    return {
      status: res.status,
      headers: res.headers,
      body: res.body ? JSON.parse(res.body) : null,
    };
  }
  async function runReady() {
    const outcomes = [];
    for (;;) {
      const ready = injections.filter(
        (row) =>
          !row.disposed && !row.started && row.keys.every((key) => ctx[key]),
      );
      if (!ready.length) break;
      for (const row of ready) row.started = true;
      const results = await Promise.allSettled(
        ready.map((row) => row.callback(ctx)),
      );
      for (const result of results)
        if (result.status === 'rejected') outcomes.push(result.reason);
    }
    return outcomes;
  }
  async function closed() {
    await standalone();
  }
  async function standalone() {
    assert.equal(ctx.connection.authorizeIndex(request('/'), response()), true);
    for (const upgrade of [undefined, 'websocket'])
      assert.equal(
        ctx.connection.admit(
          request('/api/test', undefined, 'native=valid', { upgrade }),
        ).peer,
        nativePeer,
      );
    assert.equal(
      ctx.connection.admit(request('/api/test', undefined, '')).rejection,
      401,
    );
    assert.equal(
      hostEvents.listenerCount('connection/request'),
      0,
      'local DSH HTTP is not bound to platform response lifetimes',
    );
  }
  await apply(ctx);
  return {
    dir,
    ctx,
    request,
    response,
    call,
    runReady,
    closed,
    standalone,
    executionBindings: () =>
      injections.filter(
        (row) =>
          row.keys.join(',') ===
            'agents,sessionPersistence,workspaceRegistry' && !row.disposed,
      ).length,
    closeProfile: () => effects.get('auriga-dsh: profile admission')?.(),
  };
}

for (const startsStandalone of [false, true])
  test(
    startsStandalone
      ? 'R2 local WebSockets survive platform configuration changes'
      : 'R2 saved platform does not block local owner while dependencies recover',
    async (t) => {
      const origin = 'https://portal.example.com';
      const host = await installation(
        t,
        startsStandalone
          ? undefined
          : {
              platformOrigin: origin,
              deployment: 'cloud',
            },
      );
      await host.closed();
      host.ctx.profileContext = { dir: host.dir };
      assert.deepEqual(await host.runReady(), []);
      if (startsStandalone) {
        await host.standalone();
        const live = host.request('/api/ws', undefined, 'native=valid', {
          upgrade: 'websocket',
        });
        const finished = host.request('/api/ws', undefined, 'native=valid', {
          upgrade: 'websocket',
        });
        const http = host.request();
        const rejected = host.request('/api/ws', undefined, '', {
          upgrade: 'websocket',
        });
        assert.equal(host.ctx.connection.admit(live).peer, nativePeer);
        assert.equal(host.ctx.connection.admit(live).peer, nativePeer);
        assert.equal(live.socket.listenerCount('close'), 0);
        assert.equal(host.ctx.connection.admit(finished).peer, nativePeer);
        assert.equal(host.ctx.connection.admit(http).peer, nativePeer);
        assert.equal(host.ctx.connection.admit(rejected).rejection, 401);
        const finish = t.mock.method(finished.socket, 'destroy');
        finished.socket.destroy();
        let rejectionWhileClosing;
        live.socket.once('close', () => {
          rejectionWhileClosing = host.ctx.connection.admit(
            host.request('/api/ws', undefined, 'native=valid', {
              upgrade: 'websocket',
            }),
          ).rejection;
        });
        const save = await host.call(
          '/auriga/settings/save',
          {
            platformOrigin: origin,
            deployment: 'cloud',
          },
          'native=valid',
          { 'x-auriga-settings': '1' },
        );
        assert.equal(save.status, 200);
        assert.equal(
          live.socket.destroyed,
          undefined,
          'the old multiplexed transport must be destroyed before platform login is enabled',
        );
        assert.equal(
          rejectionWhileClosing,
          undefined,
          'close callbacks cannot race a native-only reconnection',
        );
        assert.equal(
          finish.mock.callCount(),
          1,
          'naturally closed sockets are no longer tracked',
        );
        assert.equal(
          http.socket.destroyed,
          undefined,
          'ordinary native HTTP is not a standalone WebSocket',
        );
        assert.equal(
          rejected.socket.destroyed,
          undefined,
          'native rejection must not register a socket',
        );
      }
      await host.closed();
      assert.equal((await host.call('/auriga/shell/status')).status, 503);
      assert.equal(
        (await host.call('/auriga/settings/state')).body.platformOrigin,
        origin,
      );
      // The dependency can remain absent indefinitely: repeated requests stay shut.
      await host.closed();
      t.mock.method(globalThis, 'fetch', () => {
        assert.fail('plugin must not perform the removed platform login');
      });
      host.ctx.tools = {
        register() {
          return () => {};
        },
      };
      host.ctx.sessions = { get() {}, flush() {} };
      host.ctx.sessionController = { create() {}, prompt() {} };
      assert.deepEqual(await host.runReady(), []);
      await host.closed();
      const prepared = await host.call('/auriga/shell/status');
      assert.equal(prepared.status, 200);
      assert.equal(prepared.body.loggedIn, false);
      const cookies = 'native=valid';
      const headers = { 'x-auriga-csrf': prepared.body.csrf };
      const command = await host.call(
        '/auriga/shell/command',
        { action: 'open_login' },
        cookies,
        headers,
      );
      assert.equal(
        command.status,
        503,
        'missing packaged broker stays unavailable',
      );
      assert.equal(
        (
          await host.call(
            '/auriga/shell/login',
            { action: 'begin' },
            cookies,
            headers,
          )
        ).status,
        404,
      );
      const authenticated = 'native=valid';
      assert.equal(
        host.ctx.connection.authorizeIndex(
          host.request('/', undefined, authenticated),
          host.response(),
        ),
        true,
      );
      assert.equal(
        host.ctx.connection.admit(
          host.request('/api/test', undefined, authenticated),
        ).peer,
        nativePeer,
      );
      const authenticatedSocket = host.request(
        '/api/ws',
        undefined,
        authenticated,
        {
          upgrade: 'websocket',
        },
      );
      assert.equal(
        host.ctx.connection.admit(authenticatedSocket).peer,
        nativePeer,
      );
      assert.equal(
        (await host.call('/auriga/shell/status', undefined, authenticated)).body
          .loggedIn,
        false,
      );
      await host.closed();
      if (startsStandalone) {
        const cleared = await host.call(
          '/auriga/settings/save',
          {
            platformOrigin: '',
            deployment: 'cloud',
          },
          authenticated,
          { 'x-auriga-settings': '1' },
        );
        assert.equal(cleared.status, 200);
        assert.equal(authenticatedSocket.socket.destroyed, undefined);
        await host.standalone();
      }
    },
  );

test('R2 empty profile keeps DSH owner access while tool services are absent', async (t) => {
  const host = await installation(t);
  await host.closed();
  host.ctx.profileContext = { dir: host.dir };
  assert.deepEqual(await host.runReady(), []);
  await host.standalone();
});

test('R2 corrupt platform settings do not revoke DSH owner access', async (t) => {
  const host = await installation(t);
  await mkdir(join(host.dir, 'auriga-settings'), { recursive: true });
  await writeFile(join(host.dir, 'auriga-settings/settings.json'), '{');
  host.ctx.profileContext = { dir: host.dir };
  assert.ok((await host.runReady()).length > 0);
  await host.closed();
});

test('R2 late platform settings do not change DSH owner authority', async (t) => {
  const host = await installation(t);
  host.ctx.profileContext = { dir: host.dir };
  const reading = host.runReady();
  host.closeProfile();
  await reading;
  await host.closed();
});

test('R2 saving a platform while tools are missing preserves owner admission', async (t) => {
  const host = await installation(t);
  host.ctx.profileContext = { dir: host.dir };
  assert.deepEqual(await host.runReady(), []);
  await host.standalone();
  const saved = await host.call(
    '/auriga/settings/save',
    { platformOrigin: 'https://portal.example.com', deployment: 'cloud' },
    'native=valid',
    { 'x-auriga-settings': '1' },
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.body.activeOrigin, '');
  await host.closed();
});

test('R2 plugin profile disposal does not destroy DSH local WebSockets', async (t) => {
  const host = await installation(t);
  host.ctx.profileContext = { dir: host.dir };
  assert.deepEqual(await host.runReady(), []);
  const req = host.request('/api/ws', undefined, 'native=valid', {
    upgrade: 'websocket',
  });
  assert.equal(host.ctx.connection.admit(req).peer, nativePeer);
  host.closeProfile();
  assert.equal(req.socket.destroyed, undefined);
  await host.closed();
});

test('resource startup failure leaves owner admission and platform status available', async (t) => {
  const resource = catalogFixture(t);
  const logRoot = await mkdtemp(join(tmpdir(), 'auriga-startup-logs-'));
  t.after(() => rm(logRoot, { recursive: true, force: true }));
  const environment = {
    DSH_HOME: resource.home,
    LOCALAPPDATA: logRoot,
    XDG_STATE_HOME: logRoot,
  };
  for (const [key, value] of Object.entries(environment)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const log = join(logDirectory(), 'auriga-dsh-0.jsonl');
  const origin = 'https://portal.example.com';
  const host = await installation(t, {
    platformOrigin: origin,
    deployment: 'cloud',
  });
  // A bad resource ledger must never block the host's platform routes.
  const badLedger = join(resource.directory, 'ledger.json');
  await mkdir(badLedger, { recursive: true });
  const conflict = join(badLedger, 'preserve.txt');
  await writeFile(conflict, 'preserve me');
  const uacOwners = new Set();
  const uacRegistrations = [];
  Object.assign(host.ctx, {
    profileContext: { dir: host.dir },
    tools: { register: () => () => {} },
    sessions: { get() {}, flush() {} },
    sessionController: { create() {}, prompt() {} },
    shellEnv: {
      register(contributor) {
        assert.ok(contributor.variables.DSH_AURIGA_TOKEN);
        assert.equal(
          uacOwners.size,
          0,
          'only one contributor can own the UAC keys',
        );
        uacRegistrations.push(contributor.name);
        uacOwners.add(contributor.name);
        return () => uacOwners.delete(contributor.name);
      },
    },
  });
  assert.deepEqual(await host.runReady(), []);
  await host.standalone();
  const status = await host.call('/auriga/shell/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.loggedIn, false);
  assert.equal(host.executionBindings(), 1);
  assert.deepEqual(uacRegistrations, ['auriga-local-uac', 'auriga-enterprise']);
  assert.deepEqual([...uacOwners], ['auriga-enterprise']);
  assert.equal(
    (await host.call('/auriga/shell/status', undefined, '')).status,
    401,
  );
  assert.equal(await readFile(conflict, 'utf8'), 'preserve me');

  assert.equal(
    (await host.call('/auriga/settings/state')).body.activeOrigin,
    origin,
  );
  if (process.platform !== 'darwin') {
    const failure = await t.waitFor(
      async () => {
        const events = (await readFile(log, 'utf8'))
          .trim()
          .split('\n')
          .map(JSON.parse);
        const event = events.find(
          (entry) => entry.stage === 'attach_resources',
        );
        assert.ok(event);
        return event;
      },
      { timeout: 6000 },
    );
    assert.equal(failure.level, 'WARN');
    assert.match(failure.exception, /resource\.storage_unavailable/);
  }
});

test('desktop checks and updates work before the runtime is ready and while signed out', async (t) => {
  const origin = 'https://portal.example.com';
  const host = await installation(t, {
    platformOrigin: '',
    deployment: 'cloud',
  });
  const root = join(host.dir, 'desktop');
  const runtime = join(root, 'versions/v1/auriga/runtime/update.mjs');
  await mkdir(join(runtime, '..'), { recursive: true });
  await writeFile(
    join(root, 'install.json'),
    JSON.stringify({ current: 'v1' }),
  );
  await writeFile(
    join(root, 'desktop-origin.json'),
    JSON.stringify({ origin }),
  );
  await writeFile(
    join(root, 'versions/v1/manifest.json'),
    JSON.stringify({ bundleVersion: '0.2.0' }),
  );
  await writeFile(
    runtime,
    `
    export function platformUrl() {}
    export function createUpdater({ origin }) {
      const status = () => ({ enabled: true, origin });
      return { status, start: () => () => {}, check: status, beginUpdate: status };
    }
  `,
  );
  for (const [key, value] of Object.entries({
    AURIGA_DESKTOP_ROOT: root,
    AURIGA_DESKTOP_RUNTIME: runtime,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  host.ctx.profileContext = { dir: host.dir };
  assert.deepEqual(await host.runReady(), []);
  const path = '/auriga/settings/desktop';
  const ownerPost = (path, body) =>
    host.call(path, body, 'native=valid', { 'x-auriga-settings': '1' });
  await t.waitFor(async () => {
    const result = await host.call(path);
    assert.equal(result.body.desktop?.origin, origin);
  });
  assert.equal(host.executionBindings(), 0);
  assert.deepEqual((await ownerPost(path, { action: 'check' })).body, {
    enabled: true,
    origin,
  });
  assert.equal((await ownerPost(path, { action: 'update' })).status, 202);

  // An unrelated platform preference must not bypass the installer's origin binding.
  await ownerPost('/auriga/settings/save', {
    platformOrigin: 'https://other.example.com',
    deployment: 'cloud',
  });
  assert.equal((await host.call(path)).body.desktop, null);
  assert.equal((await host.call('/auriga/shell/status')).status, 503);
  await ownerPost('/auriga/settings/save', {
    platformOrigin: origin,
    deployment: 'cloud',
  });
  Object.assign(host.ctx, {
    tools: { register: () => () => {} },
    sessions: { get() {}, flush() {} },
    sessionController: { create() {}, prompt() {} },
  });
  assert.deepEqual(await host.runReady(), []);
  assert.equal((await host.call('/auriga/shell/status')).body.loggedIn, false);
  await t.waitFor(async () => {
    assert.equal((await ownerPost(path, { action: 'check' })).status, 200);
  });
});

test('clearing the platform during backoff does not restart its old runtime', async (t) => {
  const host = await installation(t, {
    platformOrigin: 'https://portal.example.com',
    deployment: 'cloud',
  });
  const stateFile = join(host.dir, 'auriga-connect', 'connect.json');
  await mkdir(join(host.dir, 'auriga-connect'), { recursive: true });
  await writeFile(stateFile, '{');
  Object.assign(host.ctx, {
    profileContext: { dir: host.dir },
    tools: { register: () => () => {} },
    sessions: { get() {}, flush() {} },
    sessionController: { create() {}, prompt() {} },
  });
  assert.deepEqual(await host.runReady(), []);
  assert.equal((await host.call('/auriga/shell/status')).status, 503);

  const cleared = await host.call(
    '/auriga/settings/save',
    { platformOrigin: '', deployment: 'cloud' },
    'native=valid',
    { 'x-auriga-settings': '1' },
  );
  assert.equal(cleared.status, 200);
  await rm(stateFile);
  await delay(1200);
  assert.equal(
    (await host.call('/auriga/settings/state')).body.activeOrigin,
    '',
  );
  await host.standalone();
});
