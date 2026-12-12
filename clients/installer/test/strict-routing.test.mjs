import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createControlledFetch,
  createProxyConfigStore,
  createProxyRuntime,
  resolveProxy,
  sessionProxyConfig,
  startLocalProxyServer,
  validateProxyConfig,
} from '../runtime/network-proxy.mjs';

const strict = { mode: 'strict', globalProxy: 'http://192.0.2.10:8080' };
const special = {
  id: 'special',
  pattern: 'api.example.test',
  action: 'proxy',
  proxy: 'https://[2001:db8::10]:8443',
};

function fixture(t) {
  const dataHome = mkdtempSync(join(tmpdir(), 'auriga-strict-routing-'));
  t.after(() => rmSync(dataHome, { recursive: true, force: true }));
  return { dataHome, store: createProxyConfigStore({ dataHome }) };
}

test('strict follows custom routing order for domains, suffixes, IPs and subnets', () => {
  const config = {
    ...strict,
    noProxy: [special.pattern, '*.free.test', '203.0.113.0/24'],
    rules: [
      { pattern: special.pattern, action: 'direct', enabled: false },
      special,
      { pattern: '*.example.test', action: 'direct' },
      { pattern: 'public.test', action: 'direct' },
      { ...special, id: 'mirror', pattern: '*.mirror.test' },
      { pattern: '192.0.2.3', action: 'direct' },
      { ...special, id: 'subnet', pattern: '192.0.2.0/24' },
      { pattern: '2001:db8:1::/48', action: 'direct' },
      { ...special, id: 'ip', pattern: '203.0.113.5' },
    ],
  };
  const custom = validateProxyConfig({ ...config, mode: 'proxy' });
  const isolated = validateProxyConfig(config);
  for (const [host, proxy] of [
    ['API.Example.test.', special.proxy],
    ['other.example.test', ''],
    ['example.test', strict.globalProxy],
    ['public.test', ''],
    ['nested.api.mirror.test', special.proxy],
    ['mirror.test', strict.globalProxy],
    ['192.0.2.3', ''],
    ['192.0.2.4', special.proxy],
    ['[2001:db8:1::1]', ''],
    ['203.0.113.5', special.proxy],
    ['203.0.113.6', ''],
    ['files.free.test', ''],
    ['unmatched.test', strict.globalProxy],
  ]) {
    const route = resolveProxy(host, 443, isolated);
    assert.equal(route.action, proxy ? 'proxy' : 'direct', host);
    assert.equal(route.proxy, proxy, host);
    assert.deepEqual(route, resolveProxy(host, 443, custom), host);
  }
});

test('strict rejects catch-all direct routes in both noProxy and rules', () => {
  for (const pattern of ['*', '0.0.0.0/0', '::/0', '192.0.2.1/00']) {
    for (const input of [
      { noProxy: [pattern] },
      { rules: [{ pattern, action: 'direct' }] },
    ]) {
      assert.throws(
        () => validateProxyConfig({ ...strict, ...input }),
        { code: 'invalidPattern' },
        pattern,
      );
    }
  }
});

test('strict requires an IP upstream for every proxy rule and the global fallback', () => {
  assert.throws(
    () => validateProxyConfig({ mode: 'strict', rules: [special] }),
    { code: 'strictProxyAddress' },
  );
  for (const [proxy, code] of [
    [undefined, 'invalidProxyUrl'],
    ['http://proxy.example.test:8080', 'strictProxyAddress'],
  ]) {
    assert.throws(
      () => validateProxyConfig({ ...strict, rules: [{ ...special, proxy }] }),
      { code },
    );
  }
});

function activeRuntime(dataHome, relay) {
  const previous = process.env.AURIGA_DESKTOP_STRICT_PROXY;
  try {
    process.env.AURIGA_DESKTOP_STRICT_PROXY = relay;
    return createProxyRuntime({ dataHome, root: dataHome });
  } finally {
    if (previous === undefined) delete process.env.AURIGA_DESKTOP_STRICT_PROXY;
    else process.env.AURIGA_DESKTOP_STRICT_PROXY = previous;
  }
}

for (const field of ['noProxy', 'rules']) {
  test(`editing strict ${field} invalidates the shell and requires restart`, (t) => {
    const { store, dataHome } = fixture(t);
    const secret = randomUUID();
    const proxy = `http://alice:${secret}@192.0.2.12:8080`;
    const saved = store.save({
      ...strict,
      noProxy: ['public.test'],
      rules: [{ ...special, proxy }],
    });
    const shell = sessionProxyConfig(store);
    const relay = 'http://127.0.0.1:18080';
    const worker = sessionProxyConfig(store, relay);
    const runtime = activeRuntime(dataHome, relay);
    const relayOnly = validateProxyConfig({
      mode: 'strict',
      globalProxy: relay,
    });
    assert.deepEqual(worker(), relayOnly);
    assert.deepEqual(runtime.getConfig(), relayOnly);
    assert.equal(runtime.snapshot().restartRequired, false);
    assert.equal(saved.rules[0].proxy, 'http://alice:***@192.0.2.12:8080');
    assert.equal(saved.rules[0].hasPassword, true);
    assert.equal(shell().rules[0].proxy, proxy);

    const updated = runtime.save({
      ...saved,
      ...(field === 'noProxy'
        ? { noProxy: ['other.test'] }
        : { rules: [{ ...saved.rules[0], enabled: false }] }),
    });
    assert.equal(JSON.stringify(updated).includes(secret), false);
    assert.equal(updated.restartRequired, true);
    assert.throws(() => runtime.test('https://example.test'), {
      code: 'strictProxyRestart',
    });
    assert.throws(shell, { code: 'desktop.strict_proxy_invalid' });
    assert.deepEqual(worker(), relayOnly);
    const restarted = sessionProxyConfig(store)();
    assert.equal(restarted.rules[0].proxy, proxy);
    const target = field === 'noProxy' ? 'other.test' : special.pattern;
    assert.equal(
      resolveProxy(target, 443, restarted).proxy,
      field === 'noProxy' ? '' : strict.globalProxy,
    );
  });
}

async function upstream(t, label) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.end(label);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = async () => {
    if (!server.listening) return;
    const closed = once(server, 'close');
    server.close();
    await closed;
  };
  t.after(close);
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close };
}

test('strict relay never retries a failed rule through global or direct routes', async (t) => {
  const { store, dataHome } = fixture(t);
  const fallback = await upstream(t, 'global');
  const selected = await upstream(t, 'rule');
  store.save({
    mode: 'strict',
    globalProxy: fallback.url,
    noProxy: [special.pattern],
    rules: [{ ...special, proxy: selected.url }],
  });
  const lookups = [];
  const relay = await startLocalProxyServer({
    getConfig: sessionProxyConfig(store),
    lookup(host, options, callback) {
      lookups.push(host);
      callback(new Error('no direct DNS in this test'));
    },
  });
  t.after(() => relay.close());
  const worker = sessionProxyConfig(store, relay.url);
  assert.equal(resolveProxy(special.pattern, 80, worker()).proxy, relay.url);
  const request = createControlledFetch(worker);
  const target = `http://${special.pattern}/resource`;
  const other = 'http://other.test/resource';
  assert.equal(await (await request(target)).text(), 'rule');
  assert.equal(await (await request(other)).text(), 'global');

  await selected.close();
  assert.equal((await request(target)).status, 502);
  const probe = await activeRuntime(dataHome, relay.url).test(target);
  assert.equal(probe.reachable, false);
  assert.equal(probe.matchedBy, 'rule:' + special.pattern);
  assert.deepEqual(selected.seen, [target]);
  assert.deepEqual(fallback.seen, [other]);
  assert.deepEqual(lookups, []);
});
