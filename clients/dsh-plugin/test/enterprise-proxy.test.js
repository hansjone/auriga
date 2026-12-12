/* global AbortSignal */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createTestPki } from './network/transport/support/pki.js';

const host = 'identity.example.com';
const key = 'AURIGA_DESKTOP_STRICT_PROXY';
const ip = '127.0.0.1';

async function listen(server) {
  server.listen(0, ip);
  await once(server, 'listening');
  return server.address().port;
}

test('desktop strict proxy for local UAC and enterprise HTTPS', async (t) => {
  const pki = createTestPki(host);
  const previous = getCACertificates('default');
  const inherited = process.env[key];
  const sockets = new Set();
  const requests = [];
  const connects = [];
  let mode = 'pass';
  const target = https.createServer(
    { key: pki.keyPem, cert: pki.certPem },
    (req, res) => {
      requests.push({
        url: req.url,
        headers: req.headers,
        sni: req.socket.servername,
      });
      req.resume();
      if (req.url === '/large')
        return res.end(Buffer.alloc(2 * 1024 * 1024 + 1));
      if (req.url === '/redirect') res.writeHead(302, { location: '/other' });
      res.end('{"ok":true}');
    },
  );
  const proxy = http.createServer();
  t.after(() => {
    for (const s of sockets) s.destroy();
    if (proxy.listening) proxy.close();
    target.closeAllConnections();
    target.close();
    setDefaultCACertificates(previous);
    if (inherited === undefined) delete process.env[key];
    else process.env[key] = inherited;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  setDefaultCACertificates([pki.rootPem]);
  const port = await listen(target);
  const local = await listen(proxy);
  const origin = 'https://' + host + ':' + port;
  const url = new URL('/scan', origin);
  const serve = (sock) => {
    sockets.add(sock);
    sock.on('error', () => sock.destroy());
    sock.on('close', () => sockets.delete(sock));
  };
  proxy.on('connect', (req, client, head) => {
    serve(client);
    connects.push({ authority: req.url, headers: req.headers, head });
    if (mode === 'deny') {
      client.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nX-Diagnostic: private\r\n\r\n',
      );
      return;
    }
    if (mode === 'stall') return;
    if (mode === 'stall-tls') {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      client.once('data', () => proxy.emit('client-hello'));
      return;
    }
    const upstream = connect(port, ip, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    serve(upstream);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  // A direct fallback could reach the same TLS target if the client did a local lookup.
  const lookup = t.mock.method(dns, 'lookup', async (_name, opts) => {
    const record = { address: ip, family: 4 };
    return opts?.all ? [record] : record;
  });
  syncBuiltinESMExports();
  process.env[key] = 'http://127.0.0.1:' + local;
  const { bindEnterpriseTunnel, enterpriseTunnel: viaDesktop } =
    await import('../src/local/enterprise-proxy.js');
  const { enterpriseTunnel } =
    await import('../../installer/runtime/enterprise-tunnel.mjs');
  await t.test(
    'a strict worker needs its launcher and cannot replace the bound transport',
    async () => {
      await assert.rejects(
        viaDesktop(url, undefined, AbortSignal.timeout(1000)),
        { code: 'strict_proxy_invalid' },
      );
      bindEnterpriseTunnel(enterpriseTunnel);
      assert.throws(() => bindEnterpriseTunnel(enterpriseTunnel), {
        code: 'strict_proxy_invalid',
      });
      assert.equal(connects.length, 0);
    },
  );
  const { createUacHttp, uacTransportReason } =
    await import('../src/local/uac/http.js');
  const { enterpriseRequest } = await import('../src/local/enterprise.js');
  delete process.env[key]; // A plugin changing its environment cannot disable the policy.
  const unpinned = createUacHttp({});
  const post = (target = url) =>
    unpinned.post(target, { foo: 1 }, { 'x-test': 'opaque' }, 3);
  const send = (signal = AbortSignal.timeout(3000), check = () => {}) =>
    enterpriseRequest(url, {
      method: 'POST',
      headers: { 'x-test': 'opaque' },
      body: '{}',
      signal,
      check,
    });

  await t.test(
    'both clients use one tunnel per request, without local DNS or proxy-visible business headers',
    async () => {
      assert.equal((await post()).status, 200);
      assert.equal((await send()).statusCode, 200);
      assert.equal(connects.length, 2);
      assert.equal(requests.length, 2);
      for (const c of connects) {
        assert.equal(c.authority, host + ':' + port);
        assert.equal(c.headers.host, c.authority);
        assert.equal(c.headers['x-test'], undefined);
        assert.equal(c.head.length, 0);
      }
      for (const r of requests) {
        assert.equal(r.sni, host);
        assert.equal(r.headers.host, host + ':' + port);
        assert.equal(r.headers['x-test'], 'opaque');
        assert.equal(r.url, '/scan');
      }
    },
  );

  await t.test(
    'UAC retains the allowlist, all-answer validation and numeric CONNECT pin',
    async () => {
      const pin = '192.0.2.10';
      const config = { allowedDestinations: [{ origin, addresses: [pin] }] };
      const before = connects.length;
      await assert.rejects(createUacHttp(config).post(url, {}, {}, 3), {
        code: 'dns_unavailable',
      });
      const checked = (...ips) =>
        createUacHttp(config, {
          lookup: async () => ips.map((address) => ({ address, family: 4 })),
        });
      await assert.rejects(checked(pin, '192.0.2.99').post(url, {}, {}, 3), {
        code: 'dns_address_mismatch',
      });
      await assert.rejects(
        checked(pin).post(new URL('https://other.example.com'), {}, {}, 3),
        { code: 'destination_not_allowed' },
      );
      assert.equal(connects.length, before);
      assert.equal((await checked(pin).post(url, {}, {}, 3)).status, 200);
      assert.equal(connects.at(-1).authority, pin + ':' + port);
      assert.equal(requests.at(-1).sni, host);
      assert.equal(requests.at(-1).headers.host, host + ':' + port);
    },
  );

  await t.test(
    'blocks loopback and unspecified endpoints including aliases and mapped addresses',
    async () => {
      const before = connects.length;
      for (const targetHost of [
        'localhost.',
        'app.localhost',
        '127.1',
        '[::1]',
        '[::ffff:127.0.0.1]',
        '[::ffff:0.0.0.0]',
        '0.0.0.0',
        '[::]',
      ]) {
        await assert.rejects(
          post(new URL('https://' + targetHost + ':' + local)),
          { code: 'destination_not_allowed' },
        );
      }
      assert.equal(connects.length, before);
    },
  );
  await t.test(
    'TLS identity is checked against the URL, redirects not followed, body size bounded',
    async () => {
      const before = requests.length;
      await assert.rejects(post(new URL('https://wrong.example.com/scan')), {
        code: 'ERR_TLS_CERT_ALTNAME_INVALID',
      });
      // The replacement issuer has the same name but a different signing key.
      setDefaultCACertificates([createTestPki().rootPem]);
      try {
        await assert.rejects(post(), { code: 'CERT_SIGNATURE_FAILURE' });
      } finally {
        setDefaultCACertificates([pki.rootPem]);
      }
      assert.equal(requests.length, before);
      assert.equal((await post(new URL('/redirect', origin))).status, 302);
      assert.equal(requests.length, before + 1);
      await assert.rejects(post(new URL('/large', origin)), /response limit/);
    },
  );
  await t.test(
    'rechecks the task after establishing the tunnel and before writing credentials',
    async () => {
      const before = requests.length;
      const n = connects.length;
      await assert.rejects(
        send(undefined, () => {
          if (connects.length > n) throw Error('revoked');
        }),
        /revoked/,
      );
      assert.equal(requests.length, before);
    },
  );
  await t.test(
    '407 and cancellation cannot send a direct request',
    async () => {
      const before = requests.length;
      mode = 'deny';
      await assert.rejects(
        post(),
        (e) =>
          uacTransportReason(e) === 'transport_error' &&
          !e.message.includes('private'),
      );
      await assert.rejects(send());
      for (const [stall, event] of [
        ['stall', 'connect'],
        ['stall-tls', 'client-hello'],
      ]) {
        mode = stall;
        const controller = new AbortController();
        const waiting = once(proxy, event, {
          signal: AbortSignal.timeout(3000),
        });
        const pending = send(controller.signal);
        await waiting;
        controller.abort();
        await assert.rejects(pending, { name: 'AbortError' });
      }
      assert.equal(requests.length, before);
    },
  );
  await t.test(
    'unavailable proxy does not fall back to a working target',
    async () => {
      const before = requests.length;
      proxy.close();
      await assert.rejects(post());
      await assert.rejects(send());
      assert.equal(requests.length, before);
    },
  );
  assert.equal(lookup.mock.callCount(), 0);
});

test('invalid launch capability never selects direct mode', async (t) => {
  const inherited = process.env[key];
  t.after(() => {
    if (inherited === undefined) delete process.env[key];
    else process.env[key] = inherited;
  });
  for (const [i, value] of [
    '',
    'http://localhost:7890',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://alice@127.0.0.1:7890',
    'http://127.0.0.1:7890/p',
    'https://127.0.0.1:7890',
    'http://192.0.2.10:7890',
  ].entries()) {
    process.env[key] = value;
    const { strictProxyPort } = await import(
      '../src/local/enterprise-proxy.js?invalid=' + i
    );
    assert.throws(() => strictProxyPort(), { code: 'strict_proxy_invalid' });
  }
});
