import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  portalCatalog,
  hasPortalCatalog,
  portalCatalogRequest,
} from '../../src/resources/portal-catalog.js';

const scope = {
  AURIGA_CLOUD_MEMBER: '1',
  AURIGA_TENANT_ID: '00000000-0000-0000-0000-000000000001',
  AURIGA_INSTANCE_ID: '019c8000-0000-7000-8000-000000000041',
  AURIGA_CLOUD_DEPLOYMENT_ID: 'd'.repeat(64),
  AURIGA_CLOUD_OWNER: '019c8000-0000-7000-8000-000000000042',
  AURIGA_CLOUD_CHANNEL: '/tmp/auriga-Ab1234/control.sock',
  AURIGA_CLOUD_MARKET: '/tmp/auriga-Ab1234/market.sock',
};

test('Linux member market identity agrees with Edge and survives restarts without a portable session', async () => {
  const first = portalCatalog(scope, 'linux');
  const next = portalCatalog(scope, 'linux');
  assert.equal(hasPortalCatalog(first), true);
  assert.equal(hasPortalCatalog({ ...first }), false);
  assert.equal(
    first.identity().clientId,
    'c65cb7b0-2562-8c30-ba0c-b30246c85a56',
  );
  assert.deepEqual(first.identity(), next.identity());
  assert.equal(first.catalogSession.ownerId, scope.AURIGA_CLOUD_OWNER);
  assert.equal(first.catalogSession.generation, first.catalogGeneration());
  assert.notEqual(first.catalogGeneration(), next.catalogGeneration());
  assert.doesNotMatch(
    JSON.stringify(first),
    /token|credential|market\.sock|control\.sock/i,
  );
  for (const change of [
    { AURIGA_CLOUD_OWNER: scope.AURIGA_INSTANCE_ID },
    { AURIGA_INSTANCE_ID: scope.AURIGA_CLOUD_OWNER },
    { AURIGA_CLOUD_DEPLOYMENT_ID: '1'.repeat(64) },
    { AURIGA_TENANT_ID: scope.AURIGA_CLOUD_OWNER },
  ]) {
    const other = portalCatalog({ ...scope, ...change }, 'linux');
    assert.notEqual(first.identity().clientId, other.identity().clientId);
  }
  for (const [path, opts] of [
    ['/api/iam/v1/me', {}],
    ['/api/resource/v1/catalog/packages', { method: 'DELETE' }],
    ['/api/resource/v1/catalog/packages', { method: 'POST' }],
  ]) {
    await assert.rejects(portalCatalogRequest(first, path, opts), {
      code: 'common.forbidden',
    });
  }
});

test('main worker activates market when socket exists; Windows, invalid mode and old Edge never activate', () => {
  assert.equal(portalCatalog(scope, 'win32'), undefined);
  assert.ok(portalCatalog({ ...scope, AURIGA_CLOUD_MEMBER: '0' }, 'linux'));
  assert.equal(
    portalCatalog({ ...scope, AURIGA_CLOUD_MEMBER: '2' }, 'linux'),
    undefined,
  );
  assert.equal(
    portalCatalog({ ...scope, AURIGA_CLOUD_MARKET: undefined }, 'linux'),
    undefined,
  );
  for (const change of [
    { AURIGA_CLOUD_OWNER: 'other' },
    { AURIGA_CLOUD_CHANNEL: '../control.sock' },
    { AURIGA_CLOUD_MARKET: '/tmp/auriga-Ab1235/market.sock' },
    { AURIGA_CLOUD_MARKET: 'https://other.invalid' },
    { AURIGA_CLOUD_DEPLOYMENT_ID: undefined },
  ])
    assert.throws(
      () => portalCatalog({ ...scope, ...change }, 'linux'),
      /Invalid cloud catalog scope/,
    );
});

test(
  'catalog request goes to the private worker socket and never forwards a credential',
  { skip: process.platform !== 'linux', timeout: 5000 },
  async (t) => {
    const dir = mkdtempSync('/tmp/auriga-');
    const env = {
      ...scope,
      AURIGA_CLOUD_CHANNEL: dir + '/control.sock',
      AURIGA_CLOUD_MARKET: dir + '/market.sock',
    };
    const runtime = portalCatalog(env);
    const calls = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      calls.push({
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(201, {
        'set-cookie': 'not-visible',
        etag: '"9"',
        'content-type': 'application/octet-stream',
      });
      res.end(Buffer.from([0, 255, 1]));
    });
    t.after(async () => {
      const closed = once(server, 'close');
      server.close();
      await closed;
      rmdirSync(dir);
    });
    server.listen(env.AURIGA_CLOUD_MARKET);
    await once(server, 'listening');
    let checks = 0;
    const opts = {
      method: 'POST',
      body: '{"sample":"用例"}',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'sample',
        'if-match': '"0"',
        authorization: 'ignored',
        cookie: 'ignored',
      },
      assertCurrent: async () => {
        checks++;
      },
    };
    const path = '/api/resource/v1/catalog/member/downloads';
    const res = await portalCatalogRequest(runtime, path, opts);
    assert.equal(checks, 2);
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.headers.get('etag'), '"9"');
    assert.deepEqual(
      Array.from(new Uint8Array(await res.arrayBuffer())),
      [0, 255, 1],
    );
    assert.equal(calls.length, 1);
    const [sent] = calls;
    assert.equal(sent.url, path);
    assert.equal(sent.body, opts.body);
    assert.equal(
      sent.headers['content-length'],
      String(Buffer.byteLength(opts.body)),
    );
    assert.equal(sent.headers.authorization, undefined);
    assert.equal(sent.headers.cookie, undefined);
    assert.equal(sent.headers['if-match'], '"0"');
    await assert.rejects(
      portalCatalogRequest(runtime, path, {
        ...opts,
        check() {
          throw new Error('expired');
        },
      }),
      /expired/,
    );
    assert.equal(calls.length, 1);
    let attempts = 0;
    await assert.rejects(
      portalCatalogRequest(runtime, path, {
        ...opts,
        check() {
          if (++attempts === 2) throw new Error('changed');
        },
      }),
      /changed/,
    );
    assert.equal(calls.length, 2);
  },
);
