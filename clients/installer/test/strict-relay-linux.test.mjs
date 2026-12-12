import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  guardedCommand,
  prepareStrictGuard,
} from '../runtime/strict-guard.mjs';
import {
  createProxyConfigStore,
  createProxyRuntime,
  sessionProxyConfig,
  startLocalProxyServer,
} from '../runtime/network-proxy.mjs';

// The isolated process sees only the loopback endpoint, never the upstream
// address. Native fetch exercises Node's actual CONNECT and TCP plumbing.
const client = `
const run = async (msg) => {
  const response = await fetch(msg === 'fetch' ? 'http://guard.example.test/hello' : msg,
    { signal: AbortSignal.timeout(4000) });
  return [response.status, await response.text()];
};
process.on('message', async msg => {
  if (msg === 'stop') process.exit(0);
  try { process.send(await run(msg)); }
  catch { process.send('blocked'); }
});
process.send(process.env.AURIGA_DESKTOP_STRICT_PROXY);
`;

async function listen(server, host = '127.0.0.1') {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

test(
  'Linux isolated Node fetch reaches the real Auriga relay and fails closed when the upstream stops',
  { skip: process.platform !== 'linux', timeout: 25000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga-relay-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'auriga/runtime'), { recursive: true });
    mkdirSync(join(dir, 'runtime/python/bin'), { recursive: true });
    symlinkSync('/usr/bin/python3', join(dir, 'runtime/python/bin/python3'));
    copyFileSync(
      new URL('../linux/strict-proxy/guard.py', import.meta.url),
      join(dir, 'auriga/runtime/strict-linux-guard.py'),
    );
    const { probeLinuxGuard } = await import('../runtime/strict-linux.mjs');
    if (!probeLinuxGuard({ dir })) {
      if (process.env.AURIGA_REQUIRE_LINUX_GUARD_TEST === '1')
        assert.fail('isolation unavailable');
      return t.skip('requires unprivileged network namespaces');
    }
    let hits = 0;
    const upstream = http.createServer((req, res) => {
      hits++;
      assert.equal(req.url, 'http://guard.example.test/hello');
      res.setHeader('connection', 'close');
      res.end('forwarded');
    });
    // Node releases differ in whether HTTP is forwarded or tunneled.
    upstream.on('connect', (req, socket) => {
      hits++;
      assert.equal(req.url, 'guard.example.test:80');
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data', () =>
        socket.end(
          'HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforwarded',
        ),
      );
    });
    const port = await listen(upstream);
    const store = createProxyConfigStore({ dataHome: dir });
    // The optional outer, networkless test namespace assigns a documentation
    // IP only to its own loopback. Never bind a wildcard or a real LAN port.
    const address = '192.0.2.62';
    const withDirect = process.env.AURIGA_TEST_NETNS_DIRECT === '1';
    let directPort;
    if (withDirect) {
      const direct = http.createServer((req, res) => {
        assert.equal(req.headers['proxy-authorization'], undefined);
        assert.equal(req.url, '/inside');
        res.end('direct');
      });
      t.after(() => direct.close());
      directPort = await listen(direct, address);
    }
    const lookups = [];
    const custom = store.save({
      mode: 'proxy',
      globalProxy: 'http://127.0.0.1:' + port,
      rules: [{ pattern: '*.intranet.test', action: 'direct' }],
      noProxy: [address],
    });
    const settings = createProxyRuntime({
      root: dir,
      dataHome: dir,
      defaultsFile: join(dir, 'auriga/defaults.json'),
    });
    assert.equal(settings.snapshot().strictActive, false);
    const pending = await settings.save({ ...custom, mode: 'strict' });
    assert.equal(pending.restartRequired, true);
    assert.deepEqual(pending.rules, custom.rules);
    assert.deepEqual(pending.noProxy, custom.noProxy);
    assert.throws(() => settings.test('https://example.test'), {
      code: 'strictProxyRestart',
    });
    const localProxy = await startLocalProxyServer({
      getConfig: sessionProxyConfig(store),
      lookup(host, options, callback) {
        lookups.push(host);
        const ip = host === 'wiki.intranet.test' ? address : '127.0.0.1';
        globalThis.queueMicrotask(() =>
          options.all
            ? callback(null, [{ address: ip, family: 4 }])
            : callback(null, ip, 4),
        );
      },
    });
    let guard, child;
    try {
      const browser = net.createServer();
      const browserPort = await listen(browser);
      await new Promise((resolve) => browser.close(resolve));
      guard = await prepareStrictGuard({
        dir,
        localProxy,
        args: ['--port', String(browserPort)],
      });
      const item = guardedCommand(
        guard,
        localProxy,
        process.execPath,
        ['-e', client],
        {
          env: { ...localProxy.env() },
          stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ipc'],
        },
      );
      child = spawn(item.command, item.args, item.options);
      const outcome = () =>
        Promise.race([
          once(child, 'message').then(([result]) => result),
          once(child, 'exit').then(([code]) => {
            throw new Error('unexpected child exit ' + code);
          }),
        ]);
      assert.equal(await outcome(), localProxy.url);
      child.send('fetch');
      assert.deepEqual(await outcome(), [200, 'forwarded']);
      assert.equal(hits, 1);
      upstream.close();
      child.send('fetch');
      const offline = await outcome();
      assert.ok(offline === 'blocked' || offline[0] === 502);
      assert.equal(hits, 1);
      assert.deepEqual(lookups, []);
      if (withDirect) {
        for (const host of ['wiki.intranet.test', address]) {
          child.send('http://' + host + ':' + directPort + '/inside');
          assert.deepEqual(await outcome(), [200, 'direct']);
        }
        child.send('http://alias.intranet.test:' + port + '/inside');
        const blocked = await outcome();
        assert.ok(blocked === 'blocked' || blocked[0] === 502);
        assert.deepEqual(lookups, [
          'wiki.intranet.test',
          'alias.intranet.test',
        ]);
      }
      child.send('stop');
      assert.equal((await once(child, 'exit'))[0], 0);
    } finally {
      if (child && child.exitCode === null) child.kill();
      await guard?.close();
      await localProxy.close();
      if (upstream.listening) upstream.close();
    }
  },
);
