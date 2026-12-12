import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as httpServer } from 'node:http';
import { Agent, createServer as httpsServer } from 'node:https';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as undici from 'undici';
import { WebSocketServer } from 'ws';
import { createSystemProvider } from '../../../shell-auth/device-provider.mjs';
import { createTestPki } from '../network/transport/support/pki.js';
import { testRoots } from '../network/trust/keyset-fixtures.js';
import { createWsSocketFactory } from '../../src/network/transport/ws-socket.js';

async function launcher(t) {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-launcher-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  // Preserve the filenames of the renderer-owned read-only projection.
  for (const file of ['prepare', 'launcher'])
    await copyFile(
      new URL(
        '../../../../infra/agent/internal/renderer/dedicated_' + file + '.mjs',
        import.meta.url,
      ),
      join(dir, 'dedicated-' + file + '.mjs'),
    );
  return import(pathToFileURL(join(dir, 'dedicated-launcher.mjs')).href);
}
test('dedicated HTTPS registration and WSS dial use the trusted private alias, external and child hosts still reach the public proxy', async (t) => {
  const { dedicatedDispatcher } = await launcher(t);
  const host = 'system.example.invalid';
  const { rootPem, certPem, keyPem } = createTestPki(host);
  const credential = {
    tenant: randomUUID(),
    owner: randomUUID(),
    endpoint: randomUUID(),
    accessToken: 'fixture-service',
  };
  const connected = [],
    requests = [];
  const proxy = httpServer();
  proxy.on('connect', (req, socket) => {
    connected.push(req.url);
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  });
  const platform = httpsServer({ cert: certPem, key: keyPem }, (req, res) => {
    requests.push([req.url, req.headers.authorization]);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        tenant: credential.tenant,
        device: credential.endpoint,
        realm: '2',
        node: '42',
        systemAddress: 'aur1:2.2a.0',
        created: true,
      }),
    );
  });
  const sockets = new WebSocketServer({ server: platform, path: '/net/v1/ws' });
  t.after(() => {
    for (const s of sockets.clients) s.terminate();
    sockets.close();
    platform.closeAllConnections();
    platform.close();
    proxy.close();
  });
  for (const server of [proxy, platform]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  const origin = 'https://' + host + ':' + platform.address().port;
  const wssUrl = origin.replace('https:', 'wss:') + '/net/v1/ws';
  const proxyUrl = 'http://127.0.0.1:' + proxy.address().port;
  // Model Docker DNS and the mounted CA without changing machine trust.
  const connect = {
    ca: rootPem,
    lookup(name, options, done) {
      assert.equal(name, host);
      if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]);
      else done(null, '127.0.0.1', 4);
    },
  };
  const dispatcher = dedicatedDispatcher(
    {
      ...undici,
      Pool: class extends undici.Pool {
        constructor(url) {
          super(url, { connect });
        }
      },
    },
    {
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY:
        'localhost,127.0.0.1,::1,control.internal,portal.example.test,' + host,
    },
  );
  const previous = undici.getGlobalDispatcher();
  undici.setGlobalDispatcher(dispatcher);
  t.after(async () => {
    undici.setGlobalDispatcher(previous);
    await dispatcher.destroy();
  });
  const signal = new AbortController().signal;
  const provider = createSystemProvider({
    config: {
      platformOrigin: origin,
      issuer: origin,
      clientId: 'auriga-system-network',
      providerId: 'system',
      network: { realm: '2', roots: testRoots, wssUrl },
    },
    getEndpoint: async () => credential,
  });
  const prepared = await provider.prepare({ signal });
  assert.equal((await prepared.register(signal)).systemAddress, 'aur1:2.2a.0');
  assert.deepEqual(requests, [
    ['/api/iam/v1/network/register', 'Bearer fixture-service'],
  ]);
  const socket = createWsSocketFactory({
    origin,
    resolveAgent: () => new Agent(connect),
  })(prepared.url);
  await once(socket, 'open');
  socket.terminate();
  assert.deepEqual(connected, []);
  for (const name of ['other.example.invalid', 'child.' + host]) {
    await assert.rejects(fetch('https://' + name + ':8443/'));
    assert.equal(connected.at(-1), name + ':8443');
  }
});
