import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DeviceControlUnavailable } from '../src/network/device-provider.js';
import { createAttemptDiagnostics } from '../src/network/diagnostics.js';
import { WebSocketServer } from 'ws';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  cloudNetworkConfig,
  createCloudNetworkProvider,
} from '../src/network/cloud-provider.js';

function deriveDevice(tenantId, instanceId, deploymentId, scope) {
  const sum = createHash('sha256')
    .update(
      ['auriga/network/v1', tenantId, instanceId, deploymentId, scope].join(
        '/',
      ),
    )
    .digest();
  sum[6] = (sum[6] & 15) | 0x80;
  sum[8] = (sum[8] & 63) | 0x80;
  return sum
    .toString('hex', 0, 16)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function validEnv(overrides = {}) {
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const instanceId = '019c8000-0000-7000-8000-000000000041';
  const deploymentId = 'a'.repeat(64);
  const ownerId = '019c8000-0000-7000-8000-000000000042';
  const shared = overrides.AURIGA_CLOUD_SHARED === '1';
  const member = (overrides.AURIGA_CLOUD_MEMBER ?? '0') === '1';
  const scope = member && shared ? ownerId : 'default';
  return {
    AURIGA_TENANT_ID: tenantId,
    AURIGA_INSTANCE_ID: instanceId,
    AURIGA_CLOUD_DEPLOYMENT_ID: deploymentId,
    AURIGA_CLOUD_OWNER: ownerId,
    AURIGA_CLOUD_CHANNEL: '/tmp/auriga-abc123/control.sock',
    AURIGA_CLOUD_NETWORK: '/tmp/auriga-abc123/network.sock',
    AURIGA_CLOUD_MEMBER: '0',
    AURIGA_CLOUD_SHARED: '0',
    AURIGA_CLOUD_NETWORK_DEVICE: deriveDevice(
      tenantId,
      instanceId,
      deploymentId,
      scope,
    ),
    ...overrides,
  };
}

test('cloudNetworkConfig validates default and shared member scopes', () => {
  assert.equal(cloudNetworkConfig(validEnv(), 'win32'), undefined);
  assert.equal(
    cloudNetworkConfig(validEnv({ AURIGA_CLOUD_NETWORK: '' }), 'linux'),
    undefined,
  );

  const mainCfg = cloudNetworkConfig(validEnv(), 'linux');
  assert.equal(mainCfg?.scope, 'default');
  assert.equal(mainCfg?.socketPath, '/tmp/auriga-abc123/network.sock');

  const memberCfg = cloudNetworkConfig(
    validEnv({ AURIGA_CLOUD_MEMBER: '1', AURIGA_CLOUD_SHARED: '1' }),
    'linux',
  );
  assert.equal(memberCfg?.scope, '019c8000-0000-7000-8000-000000000042');
  assert.notEqual(memberCfg?.deviceId, mainCfg?.deviceId);

  assert.throws(
    () =>
      cloudNetworkConfig(
        validEnv({
          AURIGA_CLOUD_NETWORK_DEVICE: '00000000-0000-4000-8000-000000000099',
        }),
        'linux',
      ),
    /device identity mismatch/,
  );

  assert.throws(
    () =>
      cloudNetworkConfig(
        validEnv({ AURIGA_CLOUD_NETWORK: '/tmp/other/network.sock' }),
        'linux',
      ),
    /Invalid cloud network scope/,
  );
});

test('createCloudNetworkProvider completes config, register, ticket, systems and submit over socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auriga-cloud-net-'));
  const socketPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\auriga-cloud-net-${process.pid}-${Date.now()}`
      : join(dir, 'network.sock');
  const { publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url');
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const deviceId = validEnv().AURIGA_CLOUD_NETWORK_DEVICE;
  const realm = '9223372036854775810';
  const seen = [];
  const connectionExpiresAt = new Date(Date.now() + 600_000).toISOString();
  let override = {};
  let failingPath;
  let waitingForGrant = true;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method, url: req.url, body });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/api/iam/v1/network/config') {
        if (waitingForGrant) {
          res.statusCode = 503;
          res.end(JSON.stringify({ code: 'cloud.grant_pending' }));
          return;
        }
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            tenant: tenantId,
            device: deviceId,
            platformOrigin: 'https://portal.example.com',
            network: {
              realm,
              wssUrl: 'wss://portal.example.com/net/v1/ws',
              roots: [{ kid: 'root-1', public_key_spki: spki }],
            },
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/iam/v1/network/register') {
        res.statusCode = 201;
        res.end(
          JSON.stringify({
            realm,
            node: '42',
            systemAddress: `aur1:${realm}:42:0`,
            created: true,
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/iam/v1/network/tickets') {
        res.end(
          JSON.stringify({
            ticket: 'A'.repeat(43),
            realm,
            node: '42',
            audience: 'nats-gw-1',
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
            connectionExpiresAt,
            ...override,
          }),
        );
        return;
      }
      if (
        req.method === 'GET' &&
        req.url?.startsWith('/api/iam/v1/network/systems')
      ) {
        res.end(
          JSON.stringify({
            items: [{ systemAddress: `aur1:${realm}:42:0` }],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/ai/v1/network/submit') {
        res.end(JSON.stringify({ accepted: true }));
        return;
      }
      if (req.url?.startsWith('/api/collab/v2/network/')) {
        if (req.url === failingPath) {
          res.statusCode = 503;
          res.end('{"code":"private-code","message":"private-message"}');
        } else res.end('{}');
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });

  await new Promise((resolve) => server.listen(socketPath, resolve));
  try {
    const provider = createCloudNetworkProvider({
      socketPath,
      tenantId,
      deviceId,
    });
    const ac = new AbortController();
    await assert.rejects(provider.prepare({ signal: ac.signal }), {
      status: 503,
      code: 'cloud.grant_pending',
    });
    waitingForGrant = false;
    seen.length = 0;
    const prepared = await provider.prepare({ signal: ac.signal });
    assert.equal(prepared.url, 'wss://portal.example.com/net/v1/ws');
    assert.equal(prepared.origin, 'https://portal.example.com');

    const reg = await prepared.register(ac.signal);
    assert.equal(reg.node, '42');
    assert.equal(reg.systemAddress, `aur1:${realm}:42:0`);
    assert.equal(reg.created, true);

    const ticket = await prepared.getTicket(ac.signal);
    assert.ok(ticket.auth.token.includes('"node":"42"'));
    const expected = 'auriga.net.up.e.b4ahhbnw7hklp3vsosdall7bve';
    assert.equal(ticket.subjects.upSubject, expected);
    assert.equal(ticket.expiresAtMs, Date.parse(connectionExpiresAt));

    const systems = await prepared.listSystems();
    assert.equal(systems.items.length, 1);

    const submitted = await prepared.submit(
      /** @type {any} */ ({ message: 'hello' }),
      ac.signal,
    );
    assert.deepEqual(JSON.parse(submitted.toString('utf8')), {
      accepted: true,
    });
    assert.equal(seen.length, 5);

    const events = [];
    const diagnostics = createAttemptDiagnostics({
      valid: () => true,
      emit: (e) => events.push(e),
      onCloudReady() {},
    });
    const cloud = await provider.prepare({ signal: ac.signal, diagnostics });
    const refresh = (trust) =>
      diagnostics
        .scope('trust_refresh')
        .run(() => cloud.refresh(trust, ac.signal));
    const methods = {
      installControl() {},
      update() {},
      announce() {},
      assertUsable() {},
    };
    for (const [path, stage, method] of [
      ['bootstrap/controls', 'bootstrap_controls', 'installControl'],
      ['keys', 'keys', 'update'],
      ['keys/announcement', 'keys_announcement', 'announce'],
    ]) {
      failingPath = '/api/collab/v2/network/' + path;
      await assert.rejects(refresh(methods), { status: 503 });
      const event = events.at(-1);
      assert.equal(event.phase, stage + '_http');
      assert.equal(event.http_status, 503);
      assert.equal(event.code, 'http_error');
      failingPath = undefined;
      await assert.rejects(
        refresh({
          ...methods,
          [method]() {
            throw new Error('private-error');
          },
        }),
        /private-error/,
      );
      assert.equal(events.at(-1).phase, stage + '_validate');
    }
    assert.equal(events.length, 6);
    assert.doesNotMatch(JSON.stringify(events), /private|api\/collab/);
    await refresh(methods);

    for (override of [
      { node: '43' },
      { realm: '123' },
      { connectionExpiresAt: null },
      { connectionExpiresAt: '2099-01-01T00:00:00Z' },
      { expiresAt: '2000-01-01T00:00:00Z' },
    ])
      await assert.rejects(
        prepared.getTicket(ac.signal),
        /Invalid cloud network ticket/,
      );

    const broker = new WebSocketServer({ server, path: '/net/v1/ws' });
    let subscribed = false;
    const published = Promise.withResolvers();
    broker.on('connection', (ws) => {
      ws.on('message', (bytes) => {
        const text = bytes.toString();
        if (text.includes('PUB ')) published.resolve(text);
        if (text.includes('SUB ' + ticket.subjects.downSubject))
          subscribed = true;
        if (text.includes('PING\r\n')) ws.send(Buffer.from('PONG\r\n'));
      });
      ws.send(
        Buffer.from(
          'INFO {"server_id":"cloud","version":"2.10.0","proto":1,"max_payload":1048576}\r\n',
        ),
      );
    });
    const transport = prepared.transportFactory({
      url: prepared.url,
      ...ticket.subjects,
      getTicket: async () => ticket,
    });
    const timeout = setTimeout(() => {
      published.resolve('');
      void transport.stop();
    }, 4000);
    try {
      await transport.start();
      assert.equal(transport.state, 'ready');
      assert.equal(subscribed, true);
      await transport.send(Buffer.from('READY'));
      assert.ok(
        (await published.promise).includes(
          'PUB ' + expected + ' 5\r\nREADY\r\n',
        ),
      );
    } finally {
      clearTimeout(timeout);
      await transport.stop();
      broker.close();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'private relay signals pending only before grant readiness',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { networkRelay } =
      await import('../../../deploy/compose/real-dsh/cloud/network.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'aur-grant-'));
    const socketPath = join(dir, 'network.sock');
    const worker = {};
    const relay = networkRelay(worker, socketPath, assert.fail);
    t.after(() => {
      relay.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await relay.listen();
    const provider = createCloudNetworkProvider({
      ...cloudNetworkConfig(validEnv(), 'linux'),
      socketPath,
    });
    const prepare = () =>
      provider.prepare({ signal: new AbortController().signal });
    const pending = { status: 503, code: 'cloud.grant_pending' };
    await assert.rejects(prepare, pending);
    worker.grant = { active: true, ready: false };
    await assert.rejects(prepare, pending);
    worker.grant.ready = true;
    await assert.rejects(
      prepare,
      (error) =>
        error instanceof DeviceControlUnavailable && error.status === undefined,
    );
  },
);
