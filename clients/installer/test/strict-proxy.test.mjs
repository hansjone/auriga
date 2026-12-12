import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createControlledFetch,
  createProxyConfigStore,
  createProxyRuntime,
  resolveProxy,
  resolveWsProxyAgent,
  sessionProxyConfig,
  startLocalProxyServer,
  stripSystemProxyEnv,
  testProxyTarget,
  validateBundledProxyConfig,
  validateProxyConfig,
} from '../runtime/network-proxy.mjs';
import {
  guardedCommand,
  prepareStrictGuard,
  strictLaunchPort,
} from '../runtime/strict-guard.mjs';

const strict = {
  mode: 'strict',
  globalProxy: 'http://proxy-user:password@127.0.0.1:7890',
};
function fixture(t) {
  const dataHome = mkdtempSync(join(tmpdir(), 'auriga-net-'));
  t.after(() => rmSync(dataHome, { recursive: true, force: true }));
  return { dataHome, store: createProxyConfigStore({ dataHome }) };
}

test('strict routes require an IP upstream and never forward to loopback or unspecified IPs', () => {
  for (const input of [
    { globalProxy: '' },
    { globalProxy: 'http://proxy.invalid:80' },
    { globalProxy: 'http://0.0.0.0:7890' },
    { globalProxy: 'http://[::]:7890' },
    {
      rules: [
        { action: 'proxy', pattern: '*', proxy: 'http://127.0.0.1:8800' },
      ],
    },
  ])
    assert.throws(() => validateProxyConfig({ ...strict, ...input }));
  const cfg = validateProxyConfig({
    ...strict,
    globalProxy: 'https://[::1]:8080',
  });
  for (const host of ['example.test', '192.0.2.1', '2001:db8::1'])
    assert.equal(resolveProxy(host, 443, cfg).action, 'proxy');
  assert.throws(() =>
    resolveProxy('example.test', 443, cfg, { selfPort: 8080 }),
  );
  for (const host of ['localhost', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
    assert.equal(resolveProxy(host, 80, cfg).action, 'direct');
    assert.throws(() => resolveProxy(host, 80, cfg, { selfPort: 8123 }));
  }
  assert.throws(() => resolveProxy('anything.localhost', 443, cfg));
  for (const host of ['0.0.0.0', '::', '::ffff:0:0'])
    assert.throws(() => resolveProxy(host, 443, cfg, { selfPort: 8123 }));
});

test('bundled defaults remain readable by launchers that predate enforcement', (t) => {
  const { dataHome } = fixture(t);
  const defaultsFile = join(dataHome, 'defaults.json');
  const config = { mode: 'strict', globalProxy: 'http://127.0.0.1:7890' };
  assert.throws(() => validateBundledProxyConfig(config), {
    code: 'invalidSettings',
  });
  writeFileSync(defaultsFile, JSON.stringify({ networkProxy: config }));
  assert.throws(
    () => createProxyConfigStore({ dataHome, defaultsFile }).get(),
    { code: 'desktop.strict_proxy_invalid' },
  );
  for (const mode of ['direct', 'proxy', 'system'])
    assert.equal(validateBundledProxyConfig({ ...config, mode }).mode, mode);
});

test('strict rejects unsupported protocols before routing and preserves bare host ports and websocket agents', async () => {
  const config = validateProxyConfig({
    ...strict,
    noProxy: ['files.example.test'],
  });
  const get = () => config;
  const bad = 'ftp://files.example.test';
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return new Response(null, { status: 200 });
  };
  const invalid = { code: 'invalidTarget' };
  assert.throws(
    () => resolveProxy('files.example.test', 21, config, { protocol: 'ftp:' }),
    invalid,
  );
  assert.throws(() => resolveWsProxyAgent(bad, get), invalid);
  await assert.rejects(createControlledFetch(get)(bad), invalid);
  for (const value of [
    bad,
    'file:///tmp',
    'mailto:x',
    'ws://files.example.test',
  ])
    await assert.rejects(testProxyTarget(value, get, { fetchImpl }), invalid);
  for (const value of [
    'files.example.test',
    'files.example.test:9443/path',
    'http://files.example.test/path',
  ])
    await testProxyTarget(value, get, { fetchImpl });
  assert.deepEqual(seen, [
    'https://files.example.test/',
    'https://files.example.test:9443/path',
    'http://files.example.test/path',
  ]);
  for (const protocol of ['ws:', 'wss:']) {
    const agent = resolveWsProxyAgent(protocol + '//files.example.test', get);
    assert.ok(agent);
    agent.destroy();
  }
});

test('missing, damaged and partially replaced strict policy cannot downgrade on restart', (t) => {
  const { store, dataHome } = fixture(t);
  const saved = store.save(strict);
  assert.equal(saved.mode, 'strict');
  assert.ok(!saved.globalProxy.includes('password'));
  const current = sessionProxyConfig(store);
  assert.equal(current().mode, 'strict');
  for (const text of ['{', '{"mode":"direct"}', null]) {
    if (text === null) rmSync(store.userFile);
    else writeFileSync(store.userFile, text);
    assert.throws(current, { code: 'desktop.strict_proxy_invalid' });
    assert.throws(() => createProxyConfigStore({ dataHome }).get(), {
      code: 'desktop.strict_proxy_invalid',
    });
  }
  assert.equal(store.reset().mode, 'direct');
  assert.throws(current, { code: 'desktop.strict_proxy_invalid' });
  assert.equal(
    createProxyConfigStore({ dataHome }).get().config.mode,
    'direct',
  );
});

test('a strict session never switches to a new exit in-place or trusts inherited relay variables', (t) => {
  const { store, dataHome } = fixture(t);
  store.save(strict);
  const get = sessionProxyConfig(store);
  const via = sessionProxyConfig(store, 'http://127.0.0.1:11803');
  assert.equal(via().globalProxy, 'http://127.0.0.1:11803');
  assert.throws(() => sessionProxyConfig(store, 'http://192.0.2.1:11803'));
  assert.deepEqual(
    stripSystemProxyEnv({ Auriga_Desktop_Strict_Proxy: 'x', PATH: 'bin' }),
    { PATH: 'bin' },
  );
  const runtime = createProxyRuntime({ dataHome });
  assert.equal(
    runtime.snapshot().strictPlatformSupported,
    process.platform === 'linux',
  );
  assert.equal(runtime.snapshot().restartRequired, true);
  assert.throws(() => runtime.test('https://example.test'), {
    code: 'strictProxyRestart',
  });
  store.save({ ...strict, globalProxy: 'http://127.0.0.1:8090' });
  assert.throws(get, { code: 'desktop.strict_proxy_invalid' });
  assert.equal(via().globalProxy, 'http://127.0.0.1:11803');
});

test('guarded launch preserves IPC, fails without the platform component, and rejects ambiguous UI ports', async (t) => {
  const { dataHome } = fixture(t);
  assert.equal(strictLaunchPort(['--port=12721']), 12721);
  for (const args of [
    [],
    ['--port', '0'],
    ['--port=70000'],
    ['--port=1', '--port', '2'],
  ])
    assert.throws(() => strictLaunchPort(args));
  const localProxy = { port: 13881, url: 'http://127.0.0.1:13881' };
  await assert.rejects(
    prepareStrictGuard({
      dir: dataHome,
      localProxy,
      args: ['--port', '12721'],
    }),
    { code: 'desktop.strict_proxy_unavailable' },
  );
  const stdio = ['ignore', 'inherit', 'inherit', 'ignore', 'ipc'];
  const guard = {
    wrap: (command, args, options) => ({ command, args, options }),
  };
  const wrapped = guardedCommand(
    guard,
    localProxy,
    'node',
    ['desktop-dsh.mjs'],
    { stdio, env: {} },
  );
  assert.equal(wrapped.options.stdio, stdio);
  assert.equal(wrapped.options.env.AURIGA_DESKTOP_STRICT_PROXY, localProxy.url);
  assert.throws(() =>
    guardedCommand({ wrap: () => undefined }, localProxy, 'node', [], {}),
  );
});

test('real local relay uses only the named upstream, blocks host loopback and stops forwarding after reset', async (t) => {
  const { store } = fixture(t);
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push([req.url, req.headers['proxy-authorization']]);
    res.end('proxied');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  store.save({
    ...strict,
    globalProxy: 'http://a:b@127.0.0.1:' + upstream.address().port,
  });
  const router = await startLocalProxyServer({
    getConfig: sessionProxyConfig(store),
  });
  t.after(() => router.close());
  const request = createControlledFetch(sessionProxyConfig(store, router.url));
  const target = 'http://destination.invalid/resource';
  assert.equal(await (await request(target)).text(), 'proxied');
  assert.deepEqual(seen, [[target, 'Basic YTpi']]);
  const socket = net.connect(router.port, '127.0.0.1');
  socket.write(
    'CONNECT 127.0.0.1:' +
      upstream.address().port +
      ' HTTP/1.1\r\nHost: localhost\r\n\r\n',
  );
  const [answer] = await once(socket, 'data');
  socket.destroy();
  assert.match(answer.toString(), /^HTTP\/1.1 502/);
  store.reset();
  assert.equal((await request(target)).status, 502);
  assert.equal(seen.length, 1);
});
