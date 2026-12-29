import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { catalogRoutes, catalogService } from './broker-fixture.js';
import { createResourceHandler } from './broker-fixture.js';
import { catalogFixture as createFixture } from './catalog-fixture.js';
import { createPrivateSkills } from '../../src/resources/private-skills.js';
import { parseStrictJson } from '../../src/resources/json.js';
import { resourceHost } from '../../src/resources/host.js';

// Routes and native observation can also resolve paths from the environment.
function catalogFixture(t, ...args) {
  const fixture = createFixture(t, ...args);
  for (const key of ['DSH_HOME', 'DSH_PROFILE_DIR']) {
    const original = process.env[key];
    process.env[key] = fixture.home;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  return fixture;
}

function response() {
  return {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status;
    },
    end(body) {
      this.body = body;
    },
  };
}
function request(body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
  req.url = '/auriga/resources/catalog/actions';
  req.headers = {
    host: 'localhost:7777',
    'content-type': 'application/json',
    'x-auriga-catalog': '1',
    origin: 'http://localhost:7777',
    ...headers,
  };
  return req;
}
test('catalog mutations require native admission, runtime admission, same-origin JSON and a strict input without renderer-selected roots or identity', async (t) => {
  const f = catalogFixture(t);
  let calls = 0;
  const input = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'route-test',
  };
  const route = catalogRoutes({
    ...f,
    service: () => ({
      apply: async (value) => {
        calls++;
        assert.deepEqual(JSON.parse(JSON.stringify(value)), input);
        return { accepted: true };
      },
    }),
  });
  for (const [extra, headers, status] of [
    [{ root: 'C:/evil' }, {}, 400],
    [{ clientId: f.who.hostId }, {}, 400],
    [{ reportSource: 'node' }, {}, 400],
    [{}, { origin: 'https://evil.test' }, 403],
    [{}, { 'x-auriga-catalog': '' }, 403],
    [{}, { 'content-type': 'text/plain' }, 403],
    [{}, { 'sec-fetch-site': 'cross-site' }, 403],
  ]) {
    const res = response();
    await route(request({ ...input, ...extra }, headers), res);
    assert.equal(res.status, status);
  }
  assert.equal(calls, 0);
  const res = response();
  await route(request(input), res);
  assert.equal(res.status, 202);
  assert.equal(calls, 1);
  f.runtime.resolve = () => null;
  const denied = response();
  await route(request(input), denied);
  assert.equal(denied.status, 401);
  assert.equal(calls, 1);
  const native = createResourceHandler({
    auth: { requestRejection: () => 401 },
    current: f.current,
    fetchImpl: () => assert.fail('native gate must precede network'),
  });
  const rejected = response();
  await native(request(input), rejected);
  assert.equal(rejected.status, 401);
});
for (const [code, reason] of [
  ['ERR_PNPM_NO_OFFLINE_META', 'plugin_install_offline_metadata'],
  ['ERR_PNPM_NO_OFFLINE_TARBALL', 'plugin_install_offline_archive'],
]) {
  test(
    'desktop catalog reloads a deferred failure for ' + code,
    { timeout: 15000 },
    async (t) => {
      const f = catalogFixture(t, undefined, { kind: 'plugin' });
      const done = Promise.withResolvers();
      const release = Promise.withResolvers();
      let calls = 0;
      let trace;
      const pluginHost = resourceHost({
        get: () => ({
          listBundles: async () => [],
          async installBundle(_spec, { requestId }) {
            calls++;
            trace = requestId.replaceAll('-', '');
            await release.promise;
            const output =
              '[' +
              code +
              '] fixture-directory\r\nAuriga Desktop pnpm diagnostic: mode=market-offline';
            return {
              application: 'failed',
              error: { code: 'operation-error', diagnostic: output },
              packageResult: { kind: 'unknown', exitCode: 1, output },
            };
          },
        }),
      });
      const makeService = () =>
        catalogService({
          ...f,
          host: {},
          privateSkills: {},
          pluginHost,
          invalidateInventory: done.resolve,
        });
      const service = makeService();
      const route = catalogRoutes({ ...f, service: () => service });
      const accepted = response();
      try {
        await route(
          request({
            packageId: f.packageId,
            versionId: f.versionId,
            action: 'install',
            revision: 0,
            key: 'offline-install',
          }),
          accepted,
        );
        assert.equal(accepted.status, 202);
        assert.equal(JSON.parse(accepted.body).accepted, true);
        assert.ok(service.pluginOperation());
      } finally {
        release.resolve();
      }
      // Wait for the actual background queue, not a fixed delay.
      await done.promise;
      assert.equal(service.pluginOperation(), null);
      assert.equal(f.getRow().state, 'failed');
      assert.equal(f.getRow().report.errorCode, 'resource.apply_failed');
      assert.equal(f.getRow().pluginFailure, undefined);
      assert.match(trace, /^[a-f0-9]{32}$/);

      const read = async () => {
        const fresh = makeService();
        const list = catalogRoutes({ ...f, service: () => fresh });
        const res = response();
        await list(
          {
            method: 'GET',
            url: '/auriga/resources/catalog/installations',
            headers: {},
          },
          res,
        );
        assert.equal(res.status, 200);
        assert.doesNotMatch(res.body, /fixture-directory|pnpm diagnostic/);
        const { items } = JSON.parse(res.body);
        assert.equal(items.length, 1);
        return items[0];
      };
      const row = await read();
      assert.equal(row.state, 'failed');
      assert.equal(row.installationRevision, f.getRow().installationRevision);
      assert.deepEqual(row.pluginFailure, {
        reason,
        stage: 'plugin',
        detail: code,
        trace_id: trace,
      });
      // A new selection must not inherit the diagnostic from this attempt.
      const prev = f.getRow();
      f.setRow({
        ...prev,
        installationRevision: prev.installationRevision + 1,
        resource: {
          ...prev.resource,
          installationRevision: prev.installationRevision + 1,
        },
      });
      assert.equal((await read()).pluginFailure, undefined);
      assert.equal(calls, 1);
    },
  );
}

test('overwrite confirmation requires exact semver on an explicit upgrade', async (t) => {
  const f = catalogFixture(t);
  const calls = [];
  const route = catalogRoutes({
    ...f,
    service: () => ({
      apply: async (input) => {
        calls.push(input);
        return { accepted: true };
      },
    }),
  });
  const input = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 1,
    key: 'upgrade',
    upgrade: true,
    overwriteFromVersion: '1.2.0-rc.1+build',
    overwriteSourceId: 'f'.repeat(64),
  };
  for (const override of [
    { upgrade: undefined },
    { overwriteFromVersion: undefined, overwriteConfirmed: true },
    { overwriteFromVersion: undefined },
    { overwriteSourceId: 'not-valid' },
    { overwriteFromVersion: true },
    { overwriteFromVersion: '1.2' },
    { overwriteFromVersion: '01.2.3' },
    { overwriteFromVersion: '1.2.3-01' },
    { overwriteFromVersion: '1.2.3 ' },
    { action: 'remove' },
  ]) {
    const res = response();
    await route(request({ ...input, ...override }), res);
    assert.equal(res.status, 400);
  }
  const res = response();
  await route(request(input), res);
  assert.equal(res.status, 202);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [input]);
});
test('desktop plan request rejects renderer-supplied authority and capabilities', async (t) => {
  const f = catalogFixture(t);
  const route = catalogRoutes({ ...f, service: () => ({}) });
  for (const extra of [
    { clientId: f.who.hostId },
    { dshVersion: '99.0.0' },
    { os: 'linux' },
    { packageIds: undefined },
    { planId: f.packageId },
  ]) {
    const res = response();
    const req = request({ packageIds: [f.packageId], ...extra });
    req.url = '/auriga/resources/catalog/desktop-plan';
    await route(req, res);
    assert.equal(res.status, 400);
  }
  assert.equal(f.requests.length, 0);
});

test('portal writes require the account and generation of the current worker', async (t) => {
  const f = catalogFixture(t);
  const ownerId = f.who.ownerId;
  const generation = '8'.repeat(64);
  f.runtime.catalogGeneration = () => generation;
  f.runtime.catalogSession = { ownerId, generation };
  let calls = 0;
  const route = catalogRoutes({
    ...f,
    service: () => ({
      apply: async () => {
        calls++;
        return { accepted: true };
      },
    }),
  });
  const input = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'portal-test',
  };
  for (const [owner, worker, status] of [
    [undefined, undefined, 401],
    [ownerId, undefined, 401],
    [undefined, generation, 401],
    [f.packageId, generation, 401],
    [ownerId, '9'.repeat(64), 401],
    [ownerId, generation, 202],
  ]) {
    const res = response();
    await route(
      request(input, {
        'x-auriga-catalog-owner': owner,
        'x-auriga-catalog-generation': worker,
      }),
      res,
    );
    assert.equal(res.status, status);
  }
  assert.equal(calls, 1);
});

test('portal diagnostics do not expect a desktop guardian or resource keys', async (t) => {
  const f = catalogFixture(t);
  f.runtime.catalogSession = {
    ownerId: f.who.ownerId,
    generation: '1'.repeat(64),
  };
  let reads = 0;
  const service = catalogService({
    ...f,
    roots: async () => {
      reads++;
      throw new Error('unexpected roots');
    },
  });
  const status = await service.doctor();
  assert.equal(status.guardian, undefined);
  assert.equal(status.trust, undefined);
  await assert.rejects(service.repair('refresh_trust_and_sync'), {
    code: 'common.forbidden',
  });
  assert.equal(reads, 0);
});

test('portal private edits stay in the member home and require its current worker', async (t) => {
  const f = catalogFixture(t);
  const name = 'personal-note';
  const source =
    '---\nname: personal-note\ndescription: "My note"\n---\nFirst\n';
  const skills = createPrivateSkills({ home: f.home });
  const { revision } = await skills.create(source);
  const generation = 'a'.repeat(64);
  f.runtime.catalogGeneration = () => generation;
  const route = catalogRoutes({
    ...f,
    service: () => ({}),
    fetchImpl: () => assert.fail('no platform request'),
  });
  async function call(body, status, gen = generation) {
    const req = request(body, {
      'x-auriga-catalog-owner': f.who.ownerId,
      'x-auriga-catalog-generation': gen,
    });
    req.url = '/auriga/resources/catalog/private-skills';
    const res = response();
    await route(req, res);
    assert.equal(res.status, status);
    return JSON.parse(res.body);
  }
  const read = { action: 'read', name, enabled: true };
  await call(read, 403);
  f.runtime.catalogSession = { ownerId: f.who.ownerId, generation };
  await call(read, 401, '9'.repeat(64));
  await call({ ...read, home: f.home }, 400);
  await call({ ...read, action: 'freeze', revision }, 400);
  assert.deepEqual(await call(read, 200), { source, revision });
  const updated = source + 'x'.repeat(70000);
  const encoded = (obj) => Buffer.from(JSON.stringify(obj));
  assert.throws(() => parseStrictJson(encoded({ source: updated })));
  for (const value of [
    { revision: updated },
    { nested: { source: updated } },
    { source: 'x'.repeat(262145) },
  ])
    assert.throws(() =>
      parseStrictJson(encoded(value), false, undefined, true),
    );
  await call({ ...read, action: 'edit', source: updated, revision }, 200);
  const next = await call(read, 200);
  assert.equal(next.source, updated);
  await call({ ...read, action: 'disable', revision }, 409);
  await call({ ...read, action: 'disable', revision: next.revision }, 200);
  const disabled = await call({ ...read, enabled: false }, 200);
  await call(
    { ...read, action: 'enable', enabled: false, revision: disabled.revision },
    200,
  );
  const active = await call(read, 200);
  await call({ ...read, action: 'remove', revision: active.revision }, 200);
  assert.equal(
    (await skills.list()).some((s) => s.name === name),
    false,
  );
});

test('catalog readers allow plugin/skill with native access token, rejecting arbitrary query and download paths', async (t) => {
  const f = catalogFixture(t);
  let calls = 0;
  const route = catalogRoutes({
    ...f,
    fetchImpl: async (url, init) => {
      calls++;
      assert.ok(
        [null, 'skill', 'plugin'].includes(url.searchParams.get('kind')),
      );
      assert.equal(init.headers.authorization, 'Bearer fixture-token');
      assert.equal(init.headers.cookie, undefined);
      return Response.json({ items: [] });
    },
  });
  for (const path of [
    'packages?kind=tool',
    'packages?root=C:/evil',
    'packages?limit=201',
    'packages?cursor=x&cursor=y',
    'packages%2f..',
    'member/downloads',
  ]) {
    const res = response();
    await route(
      { method: 'GET', url: '/auriga/resources/catalog/' + path, headers: {} },
      res,
    );
    assert.ok([400, 404].includes(res.status), path + ':' + res.status);
  }
  assert.equal(calls, 0);
  const res = response();
  await route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/packages?limit=50',
      headers: { cookie: 'browser=secret' },
    },
    res,
  );
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  for (const kind of ['plugin', 'skill']) {
    const selected = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/packages?kind=' + kind,
        headers: {},
      },
      selected,
    );
    assert.equal(selected.status, 200);
  }
  assert.equal(calls, 3);
});

test('market summary skips native discovery but legacy lists still observe it', async (t) => {
  const f = catalogFixture(t);
  let scans = 0;
  const route = catalogRoutes({
    ...f,
    ctx: {
      skills: {
        list() {
          scans++;
          return [];
        },
      },
    },
    fetchImpl: async () => Response.json({ items: [] }),
  });
  for (const path of [
    'packages?kind=skill',
    `packages/${f.packageId}/versions/${f.versionId}`,
  ]) {
    for (const summary of [true, false]) {
      const before = scans;
      const res = response();
      await route(
        {
          method: 'GET',
          url: '/auriga/resources/catalog/' + path,
          headers: summary ? { 'x-auriga-catalog-view': 'summary' } : {},
        },
        res,
      );
      assert.equal(res.status, 200);
      assert.equal(scans - before, summary ? 0 : 1);
    }
  }
});

test(
  'legacy plugin market summaries return even when a version detail would never reply',
  { timeout: 2000 },
  async (t) => {
    const f = catalogFixture(t, undefined, { kind: 'plugin' });
    const pack = {
      id: f.packageId,
      tenantId: f.who.tenantId,
      kind: 'plugin',
      enabled: true,
      archived: false,
      defaultVersionId: f.versionId,
    };
    let detailRequests = 0;
    let releaseDetail;
    const waiting = new Promise((resolve) => {
      releaseDetail = resolve;
    });
    t.after(() => releaseDetail(Response.json({})));
    const fetchImpl = (url) => {
      if (url.pathname.endsWith('/packages'))
        return Response.json({ items: [pack] });
      detailRequests++;
      return waiting;
    };
    const service = catalogService({ ...f, fetchImpl, pluginHost: {} });
    const route = catalogRoutes({ ...f, fetchImpl, service: () => service });
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/packages?kind=plugin',
        headers: { 'x-auriga-catalog-view': 'summary' },
      },
      res,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body).items, [pack]);
    assert.equal(detailRequests, 0);
  },
);

for (const suffix of ['', '/id'])
  test(`market version ${suffix ? 'detail' : 'list'} rechecks the current identity after optional enrichment`, async (t) => {
    const f = catalogFixture(t, undefined, { kind: 'plugin' });
    const versions = `/packages/${f.packageId}/versions`;
    const path = suffix ? versions + '/' + f.versionId : versions;
    let checkedPackage = false;
    const fetchImpl = (url, options) => {
      if (url.pathname.endsWith(path))
        return suffix
          ? f.fetchImpl(url, options)
          : Response.json({ items: [] });
      assert.ok(url.pathname.endsWith('/packages/' + f.packageId));
      checkedPackage = true;
      f.setCurrent(null);
      return Response.json({ id: f.packageId });
    };
    const service = catalogService({ ...f, fetchImpl, pluginHost: {} });
    const route = catalogRoutes({ ...f, fetchImpl, service: () => service });
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog' + path,
        headers: { 'x-auriga-catalog-view': 'summary' },
      },
      res,
    );
    assert.equal(checkedPackage, true);
    assert.equal(res.status, 401);
    assert.doesNotMatch(res.body, /"manifest"|"items"/);
  });

test('desktop catalog requests are fenced to the current native owner', async (t) => {
  const f = catalogFixture(t);
  let calls = 0;
  const operation = {
    packageId: f.packageId,
    versionId: f.versionId,
    phase: 'installing_dependencies',
  };
  const route = catalogRoutes({
    ...f,
    service: () => ({ pluginOperation: () => operation }),
    fetchImpl: async () => {
      calls++;
      return Response.json({ items: [] });
    },
  });
  for (const [owner, status] of [
    ['019a0000-0000-7000-8000-000000000099', 401],
    [f.who.ownerId, 200],
  ]) {
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/packages?kind=plugin',
        headers: { 'x-auriga-catalog-owner': owner },
      },
      res,
    );
    assert.equal(res.status, status);
    const progress = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/plugin-progress',
        headers: { 'x-auriga-catalog-owner': owner },
      },
      progress,
    );
    assert.equal(progress.status, status);
    if (status === 200)
      assert.deepEqual(JSON.parse(progress.body), { operation });
  }
  assert.equal(calls, 1);
});

test('a live desktop runtime creates installation services for each owner and native generation', async (t) => {
  const f = catalogFixture(t);
  let owner = f.who.ownerId;
  let generation = 'a'.repeat(64);
  const snapshot = f.runtime.vault.snapshot;
  f.runtime.vault.snapshot = () => {
    const original = snapshot();
    return {
      credential: { claims: { ...original.credential.claims, sub: owner } },
    };
  };
  f.runtime.catalogGeneration = () => generation;
  const fetchImpl = async () => Response.json({ items: [] });
  let created = 0;
  const route = catalogRoutes({
    ...f,
    fetchImpl,
    service: (runtime) => {
      created++;
      return catalogService({
        ...f,
        runtime,
        home: undefined,
        desktop: undefined,
        fetchImpl,
      });
    },
  });
  const list = async (ownerHeader, generationHeader) => {
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/installations',
        headers: {
          'x-auriga-catalog-owner': ownerHeader,
          'x-auriga-catalog-generation': generationHeader,
        },
      },
      res,
    );
    return res;
  };
  assert.equal(
    JSON.parse((await list(owner, generation)).body).identity.ownerId,
    owner,
  );
  assert.equal((await list(owner, generation)).status, 200);
  assert.equal(created, 1);
  const firstOwner = owner;
  const firstGeneration = generation;
  owner = '019a0000-0000-7000-8000-000000000099';
  generation = 'b'.repeat(64);
  assert.equal((await list(firstOwner, generation)).status, 401);
  assert.equal(
    JSON.parse((await list(owner, generation)).body).identity.ownerId,
    owner,
  );
  assert.equal(created, 2);
  generation = 'c'.repeat(64);
  assert.equal((await list(owner, 'b'.repeat(64))).status, 401);
  assert.equal((await list(owner, generation)).status, 200);
  assert.equal(created, 3);
  assert.equal((await list(firstOwner, firstGeneration)).status, 401);
});

test('desktop install requests bind the current member and accept only reason, package and retry key', async (t) => {
  const f = catalogFixture(t);
  const calls = [];
  const route = catalogRoutes({
    ...f,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ status: 'pending' });
    },
  });
  const send = async (body, headers = {}) => {
    const req = request(body, headers);
    req.url = '/auriga/resources/catalog/install-requests';
    const res = response();
    await route(req, res);
    return res;
  };
  const input = {
    packageId: f.packageId,
    reason: '  project access  ',
    key: 'req-1',
  };
  for (const override of [
    { accountId: f.who.ownerId },
    { decision: 'approve' },
    { reason: '  ' },
    { reason: 'a'.repeat(1025) },
    { key: 'x\ny' },
    { packageId: '../packages' },
    { versionId: '../versions' },
  ]) {
    assert.equal((await send({ ...input, ...override })).status, 400);
  }
  assert.equal(
    (await send(input, { origin: 'https://evil.test' })).status,
    403,
  );
  assert.equal(calls.length, 0);
  assert.equal((await send(input)).status, 200);
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(
    url.pathname,
    '/api/resource/v1/catalog/packages/' + f.packageId + '/install-requests',
  );
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['idempotency-key'], input.key);
  assert.deepEqual(JSON.parse(init.body), { reason: 'project access' });
  assert.equal(
    (await send({ ...input, versionId: f.versionId, key: 'req-2' })).status,
    200,
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    reason: 'project access',
    versionId: f.versionId,
  });
});

test('desktop market does not probe restricted package versions for upgrades', async (t) => {
  const f = catalogFixture(t);
  const seen = [];
  const probes = [];
  const route = catalogRoutes({
    ...f,
    service: () => ({
      annotatePluginUpgrades: ({ items }) => probes.push(...items),
    }),
    fetchImpl: async (url) => {
      seen.push(url.searchParams.get('includeInstallAccess'));
      return Response.json({
        items: ['pending', 'restricted', 'allowed'].map((state) => ({
          kind: 'plugin',
          installAccess: { state },
        })),
      });
    },
  });
  const res = response();
  await route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/packages?page=1',
      headers: { 'x-auriga-catalog-view': 'summary' },
    },
    res,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ['true']);
  assert.equal(JSON.parse(res.body).items.length, 3);
  assert.deepEqual(
    probes.map((row) => row.installAccess.state),
    ['allowed'],
  );
});

test('market query parameters default to page=1 and cannot be combined with a cursor', async (t) => {
  const f = catalogFixture(t);
  const seen = [];
  let legacyBroker = false;
  const route = catalogRoutes({
    ...f,
    fetchImpl: async (url) => {
      seen.push(String(url));
      if (legacyBroker && url.searchParams.has('includeDownloadCount'))
        return Response.json({}, { status: 400 });
      return Response.json({ items: [] });
    },
  });
  const get = async (url) => {
    const res = response();
    await route(
      {
        method: 'GET',
        url,
        headers: { host: 'localhost:7777', 'sec-fetch-site': 'same-origin' },
      },
      res,
    );
    return res;
  };
  assert.equal(
    (await get('/auriga/resources/catalog/packages?limit=5&sort=publishedAt'))
      .status,
    200,
  );
  assert.match(
    seen.at(-1),
    /limit=5&sort=publishedAt&page=1&includeDownloadCount=true&includeCategories=true&includeInstallAccess=true$/,
  );

  assert.equal(
    (await get('/auriga/resources/catalog/packages?search=netx&limit=5'))
      .status,
    200,
  );
  assert.match(
    seen.at(-1),
    /search=netx&limit=5&page=1&includeDownloadCount=true&includeCategories=true&includeInstallAccess=true$/,
  );
  assert.equal(
    (await get('/auriga/resources/catalog/packages?tag=automation&search=netx'))
      .status,
    200,
  );
  assert.match(
    seen.at(-1),
    /tag=automation&search=netx&page=1&includeDownloadCount=true&includeCategories=true&includeInstallAccess=true$/,
  );

  assert.equal(
    (await get('/auriga/resources/catalog/packages?cursor=abc&sort=name'))
      .status,
    400,
  );
  assert.equal(
    (
      await get(
        '/auriga/resources/catalog/packages?category=data-analysis&tag=sql',
      )
    ).status,
    200,
  );
  assert.match(
    seen.at(-1),
    /category=data-analysis&tag=sql&page=1&includeDownloadCount=true&includeCategories=true&includeInstallAccess=true$/,
  );
  for (const query of [
    'cursor=abc&tag=automation',
    'tag=',
    'tag=a&tag=b',
    'category=',
    'category=bad%20id',
    'category=a&category=b',
    'category=ops&cursor=abc',
    'category=' + 'a'.repeat(65),
  ]) {
    assert.equal(
      (await get('/auriga/resources/catalog/packages?' + query)).status,
      400,
    );
  }
  legacyBroker = true;
  assert.equal(
    (await get('/auriga/resources/catalog/packages?page=1')).status,
    200,
  );
  assert.match(seen.at(-2), /page=1&includeDownloadCount=true$/);
  assert.match(seen.at(-1), /packages\?page=1$/);
});
