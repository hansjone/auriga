import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { BusinessProxy } from '../../../shell-auth/business.mjs';
import { fixture, login, OWNER } from '../../../shell-auth/test/fixtures.mjs';
import { desktopPlan } from '../../src/resources/desktop-distribution.js';
import { catalogApi } from '../../src/resources/catalog-api.js';
import { createMemberApi } from '../../src/resources/member-api.js';
import { resourceRequest } from '../../src/resources/broker-transport.js';
import { createBroker } from '../../src/local/broker.js';
import { operations, validate } from '../broker-fixture.js';
import { resourceBroker } from './broker-fixture.js';

test('market pagination reaches the broker as a positive integer', async () => {
  const operation = operations.find(
    (entry) => entry.operation === 'UnifiedListResourcePackages',
  );
  const accepted = [];
  const runtime = {
    operations,
    broker: {
      call(id, input) {
        assert.equal(id, operation.operation);
        validate(operation.input, input);
        accepted.push(input);
        const body = {
          items: [],
          total: 0,
          categoryOptions: [
            { id: 'ops', zh: '运维', en: 'Operations', icon: '', count: 3 },
          ],
          tagOptions: { en: ['Audit'], 'zh-CN': ['审计'] },
        };
        const response = {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body,
        };
        validate(operation.output, response);
        return response;
      },
    },
  };
  for (const [query, status] of [
    ['limit=12&page=1&kind=plugin', 200],
    ['page=1&category=ops&includeCategories=true', 200],
    ['page=1&tag=Audit&tagLocale=en', 200],
    ['limit=12&cursor=opaque', 200],
    ['page=1&includeDownloadCount=true', 200],
    ['page=0', 400],
    ['page=1.5', 400],
    ['page=1e2', 400],
    ['page=9007199254740992', 400],
  ]) {
    const response = await resourceRequest(
      runtime,
      operation.route + '?' + query,
    );
    assert.equal(response.status, status, query);
  }
  await assert.rejects(
    resourceRequest(runtime, operation.route + '?page=1&page=2'),
    { code: 'common.validation_failed' },
  );
  assert.deepEqual(accepted, [
    { limit: 12, page: 1, kind: 'plugin' },
    { page: 1, category: 'ops', includeCategories: true },
    { page: 1, tag: 'Audit', tagLocale: 'en' },
    { limit: 12, cursor: 'opaque' },
    { page: 1, includeDownloadCount: true },
  ]);
});

function installation(tenantId, deviceId) {
  const packageId = randomUUID(),
    versionId = randomUUID(),
    manifestDigest = 'sha256:' + '1'.repeat(64),
    issuedAt = new Date().toISOString(),
    expiresAt = new Date(Date.now() + 3600000).toISOString();
  const identity = {
    tenantId,
    kind: 'skill',
    packageId,
    versionId,
    version: '1.0.0',
    manifestDigest,
  };
  const row = {
    clientId: deviceId,
    resource: {
      identity,
      envelope: {
        schemaVersion: 2,
        tenantId,
        packageId,
        versionId,
        releaseSequence: 1,
        notAfter: expiresAt,
        statement: {
          purpose: 'resource',
          kind: 'skill',
          name: 'market-example',
          version: '1.0.0',
          manifestDigest,
          artifactDigests: [manifestDigest],
          issuedAt,
        },
        signature: {
          alg: 'Ed25519',
          kid: 'fixture',
          value: Buffer.alloc(64).toString('base64url'),
        },
      },
      manifestDownloadPath:
        '/api/resource/v1/catalog/packages/' +
        packageId +
        '/versions/' +
        versionId +
        '/manifest',
      artifacts: [
        {
          artifactId: 'payload',
          digest: manifestDigest,
          sizeBytes: 42,
          downloadPath:
            '/api/resource/v1/catalog/packages/' +
            packageId +
            '/versions/' +
            versionId +
            '/artifacts/payload',
        },
      ],
      lease: {
        envelopeNotAfter: expiresAt,
        revocationsExpiresAt: expiresAt,
        expiresAt,
        revocationRevision: 1,
      },
      enabled: true,
      desiredState: 'ENABLED',
      releaseSequence: 1,
      installationRevision: 4,
      installationMode: 'optional',
    },
    installationRevision: 4,
    selectionRevision: 9,
    generation: 38,
    state: 'applied',
    reportSource: 'member',
  };
  return row;
}

test('member catalog crosses the real schema and BusinessProxy', async (t) => {
  const f = fixture();
  await login(f);
  const urls = [];
  let row;
  let writes = 0;
  const proxy = new BusinessProxy(f.broker, async (url, init) => {
    urls.push(new URL(url));
    if (
      urls.at(-1).pathname === '/api/resource/v1/catalog/member/desktop-plan'
    ) {
      assert.equal(init.method, 'POST');
      const input = JSON.parse(init.body);
      assert.equal(input.clientId, f.identity.deviceId);
      assert.equal(input.dshVersion, '0.3.0-rc.3');
      assert.deepEqual(input.packageIds, [row.resource.identity.packageId]);
      return Response.json({ items: [] });
    }
    if (init.method === 'POST') {
      writes++;
      const headers = new globalThis.Headers(init.headers);
      assert.equal(
        headers.get('authorization'),
        'Bearer ' + f.tokens.access_token,
      );
      assert.equal(headers.get('cookie'), null);
      assert.equal(headers.get('if-match'), '"4"');
      const { clientId, selection } = JSON.parse(init.body);
      assert.equal(clientId, f.identity.deviceId);
      assert.deepEqual(selection, {
        identity: row.resource.identity,
        action: 'disable',
      });
      return Response.json(
        {
          ...row,
          resource: {
            ...row.resource,
            desiredState: 'DISABLED',
            enabled: false,
            installationRevision: 5,
          },
          state: 'applying',
          installationRevision: 5,
          report: undefined,
        },
        { status: 202, headers: { etag: '"5"' } },
      );
    }
    assert.equal(urls.at(-1).searchParams.get('clientId'), f.identity.deviceId);
    return Response.json({ items: row ? [row] : [] });
  });
  let unsubscribe;
  const client = await createBroker({
    validate,
    ipc: {
      call: (message) =>
        message.call
          ? proxy.call(message, OWNER)
          : f.broker.command(message, OWNER),
      subscribe(command, callback) {
        unsubscribe = f.broker.subscribe(command, OWNER, callback);
      },
      close() {
        unsubscribe?.();
      },
    },
  });
  t.after(async () => {
    client.close();
    proxy.close();
    await f.broker.close();
  });
  const runtime = {
    config: f.platform.config,
    operations,
    identity: () => ({
      tenantId: f.identity.tenantId,
      ownerId: f.identity.memberId,
      clientId: f.identity.deviceId,
    }),
    broker: client,
  };
  assert.deepEqual(
    await catalogApi({ runtime, current: () => runtime }).list(),
    [],
  );
  assert.deepEqual(
    await createMemberApi({ runtime, current: () => runtime }).list(),
    [],
  );
  assert.equal(urls.length, 2);
  assert.equal(
    urls[0].pathname,
    '/api/resource/v1/catalog/member/installations',
  );
  assert.equal(urls[0].searchParams.get('kind'), null);
  assert.equal(urls[1].pathname, '/api/resource/v1/member/installations');
  for (const url of urls)
    assert.equal(url.searchParams.get('clientId'), f.identity.deviceId);
  for (const base of [
    '/api/resource/v1/catalog/member',
    '/api/resource/v1/member',
  ])
    for (const clientId of [f.identity.deviceId, randomUUID()])
      assert.equal(
        (
          await resourceRequest(
            runtime,
            base + '/installations?clientId=' + clientId,
          )
        ).status,
        400,
      );
  assert.equal(urls.length, 2);
  row = installation(f.identity.tenantId, f.identity.deviceId);
  const api = catalogApi({ runtime, current: () => runtime });
  assert.equal((await api.list())[0].state, 'applied');
  assert.equal(
    (
      await api.select(
        { identity: row.resource.identity, action: 'disable' },
        4,
        'desktop',
      )
    ).reportSource,
    'member',
  );
  assert.equal(writes, 1);
  assert.deepEqual(
    (
      await desktopPlan(
        api,
        runtime,
        [row.resource.identity.packageId],
        '0.3.0-rc.3',
      )
    ).items,
    [],
  );
  assert.equal(
    urls.at(-1).pathname,
    '/api/resource/v1/catalog/member/desktop-plan',
  );
});

test('resource fixture rejects broker input identity overrides using generated schema', async () => {
  let sent = false;
  const runtime = resourceBroker(
    {
      config: { platformOrigin: 'https://example.com' },
      getAccess: async () => 'fixture-token',
    },
    async () => {
      sent = true;
      return Response.json({ items: [] });
    },
  );
  await assert.rejects(
    runtime.broker.call('UnifiedListInstallations', { clientId: randomUUID() }),
    { code: 'common.validation_failed' },
  );
  assert.equal(sent, false);
});
