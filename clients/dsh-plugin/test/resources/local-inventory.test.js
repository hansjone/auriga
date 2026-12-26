import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import {
  inventoryComplete,
  inventoryPluginEvidence,
  inventoryReader,
  inventoryTtl,
  localInventory,
  localObservation,
} from '../../src/resources/local-inventory.js';
import { resourceHost } from '../../src/resources/host.js';
import { catalogHost } from '../../src/resources/catalog-host.js';
import { catalogRoutes } from './broker-fixture.js';
import { catalogFixture } from './catalog-fixture.js';
import { createSettingsHandler } from '../../src/settings/host.js';

test('host inventory coalesces scans, expires, and never caches incomplete or invalidated reads', async () => {
  let clock = 0,
    count = 0,
    complete = true;
  const reader = inventoryReader(
    async () => ({
      localResources: [++count],
      localInventory: {
        plugins: 'available',
        skills: complete ? 'available' : 'unknown',
      },
    }),
    () => clock,
    inventoryComplete,
  );
  const warm = reader.read();
  assert.equal(reader.read(true), warm);
  const first = await warm;
  assert.equal(await reader.read(), first);
  clock = inventoryTtl;
  assert.notEqual(await reader.read(), first);
  const stale = reader.read(true);
  reader.invalidate();
  await stale;
  complete = false;
  await reader.read();
  complete = true;
  await reader.read();
  await reader.read();
  assert.equal(count, 5);
});

const ctx = {
  pluginManager: {
    listPlugins: async () => [
      {
        entryId: 'manual',
        moduleName: '@third-party/manual/plugin',
        enabled: false,
      },
      { entryId: 'core', moduleName: '@deepseek-ai/core', enabled: true },
      { entryId: 'path', moduleName: 'D:/private/secret.js', enabled: true },
    ],
    listBundles: async () => [
      {
        name: 'cnms',
        installed: true,
        availability: 'profile',
        enabled: false,
        version: '1.2.3',
        source: 'https://secret@host',
      },
      { name: 'other-plugin', installed: true, enabled: true },
      { name: '@deepseek-ai/core', installed: true },
      { name: 'offered', installed: false, availability: 'missing' },
      { name: 'residue', installed: false, availability: 'profile' },
    ],
  },
  skills: {
    list: async () => [],
    snapshot: async () => ({
      complete: true,
      skills: [
        {
          name: 'handmade',
          source: 'user-dsh',
          provider: 'filesystem',
          path: '/private/path',
          content: 'secret',
        },
        { name: 'plugin-skill', source: 'bundled', provider: 'third-party' },
        {
          name: 'dsh-doc',
          source: 'bundled',
          path: '/node_modules/@deepseek-ai/preset/SKILL.md',
        },
      ],
    }),
  },
};
const options = {
  pluginHost: resourceHost(ctx),
  host: catalogHost(ctx),
  privateSkills: {
    list: async () => [
      { name: 'handmade', enabled: true },
      { name: 'disabled-private', enabled: false },
    ],
  },
};
test('native inventory includes manual/market, disabled bundles and all third-party skill sources without secrets', async () => {
  const snapshot = await localInventory(options);
  assert.deepEqual(snapshot.localResources.map((r) => r.name).sort(), [
    '@third-party/manual',
    'cnms',
    'disabled-private',
    'handmade',
    'other-plugin',
    'plugin-skill',
  ]);
  assert.equal(
    snapshot.localResources.find((r) => r.name === 'cnms').enabled,
    false,
  );
  assert.deepEqual(snapshot.localInventory, {
    plugins: 'available',
    skills: 'available',
  });
  assert.ok(!JSON.stringify(snapshot).includes('secret'));
  assert.ok(!JSON.stringify(snapshot).includes('/private/path'));
  assert.deepEqual(
    localObservation(
      { kind: 'plugin', manifest: { plugin: { packageName: 'cnms' } } },
      snapshot,
    ),
    { state: 'installed', installed: true, version: '1.2.3', enabled: false },
  );
  assert.equal(
    localObservation({ kind: 'plugin', name: 'cnms' }, snapshot).state,
    'unknown',
  );
  assert.deepEqual(snapshot.unknownPlugins, ['residue']);
  for (const [packageName, state] of [
    ['residue', 'unknown'],
    ['offered', 'not_installed'],
  ])
    assert.equal(
      localObservation({ kind: 'plugin', packageName }, snapshot).state,
      state,
    );
});
test('legacy CNMS slug is not evidence of absence; exact manifest identity resolves the native version', () => {
  const snapshot = {
    localInventory: { plugins: 'available' },
    localResources: [
      { kind: 'plugin', name: '@local/cnms-file-assistant', version: '1.2.0' },
    ],
  };
  const summary = {
    kind: 'plugin',
    name: 'cnms-file-assistant',
    market: { version: '1.3.0' },
  };
  assert.deepEqual(localObservation(summary, snapshot), { state: 'unknown' });
  const version = (packageName) => ({
    ...summary,
    manifest: { plugin: { packageName } },
  });
  assert.deepEqual(
    localObservation(version('@local/cnms-file-assistant'), snapshot),
    { state: 'installed', installed: true, version: '1.2.0' },
  );
  assert.deepEqual(
    localObservation(version('@other/cnms-file-assistant'), snapshot),
    { state: 'not_installed', installed: false },
  );
});

test('slow plugin discovery does not delay starting either skill scan', async () => {
  const started = [];
  let finish;
  const gate = new Promise((resolve) => {
    finish = resolve;
  });
  const scan = (name) => ({
    list: async () => {
      started.push(name);
      await gate;
      return [];
    },
  });
  const result = localInventory({
    pluginHost: scan('plugin'),
    host: scan('skill'),
    privateSkills: scan('private'),
  });
  try {
    await Promise.resolve();
    assert.deepEqual(started.sort(), ['plugin', 'private', 'skill']);
  } finally {
    finish();
    await result;
  }
});
test('incomplete native discovery never proves absence but preserves observed skills', async () => {
  const snapshot = await localInventory({
    host: {
      list: async () => ({ complete: false, skills: [{ name: 'known' }] }),
    },
  });
  assert.equal(snapshot.localInventory.skills, 'unknown');
  assert.equal(
    localObservation({ kind: 'skill', manifest: { name: 'known' } }, snapshot)
      .state,
    'installed',
  );
  assert.equal(
    localObservation({ kind: 'skill', manifest: { name: 'missing' } }, snapshot)
      .state,
    'unknown',
  );
});
test('cwd skills.list fallback is a complete empty observation, not unknown', async () => {
  const snapshot = await localInventory({
    host: catalogHost({
      skills: {
        list: async () => [],
      },
    }),
  });
  assert.deepEqual(snapshot.localInventory, {
    plugins: 'unknown',
    skills: 'available',
  });
  assert.equal(snapshot.localResources.length, 0);
  assert.equal(
    localObservation({ kind: 'skill', manifest: { name: 'missing' } }, snapshot)
      .state,
    'not_installed',
  );
});
const response = () => ({
  status: 0,
  writeHead(status) {
    this.status = status;
  },
  end(body) {
    this.value = JSON.parse(body);
  },
});
test('startup scan feeds offline inventory and authenticated installations without a second discovery', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  let scans = 0;
  const route = catalogRoutes({
    ...f,
    ctx: {
      ...ctx,
      skills: {
        ...ctx.skills,
        snapshot: () => {
          scans++;
          return ctx.skills.snapshot();
        },
      },
    },
    service: () => ({ list: async () => ({ items: [] }) }),
  });
  const warm = await route.warmInventory();
  for (const path of ['local-inventory', 'installations']) {
    const res = response();
    await route(
      { method: 'GET', url: '/auriga/resources/catalog/' + path, headers: {} },
      res,
    );
    assert.equal(res.status, 200);
    assert.equal(res.value.inventoryRevision, 1);
    assert.equal(res.value.inventoryScan, 1);
    assert.equal(res.value.inventoryEpoch, warm.inventoryEpoch);
    assert.ok(res.value.localResources.some((row) => row.name === 'handmade'));
  }
  assert.equal(scans, 1);
  const fresh = response();
  await route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/local-inventory',
      headers: { 'x-auriga-inventory-refresh': '1' },
    },
    fresh,
  );
  assert.equal(scans, 2);
  assert.equal(fresh.value.inventoryRevision, 1);
  assert.equal(fresh.value.inventoryScan, 2);
  assert.equal(fresh.value.inventoryEpoch, warm.inventoryEpoch);
});

test('independent native route returns while the cloud ledger never settles and without login', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  let ledgerStarted = false;
  const route = catalogRoutes({
    ...f,
    ctx,
    service: () => ({
      list: () => {
        ledgerStarted = true;
        return new Promise(() => {});
      },
    }),
  });
  void route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/installations',
      headers: {},
    },
    response(),
  );
  await Promise.resolve();
  const res = response();
  await route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/local-inventory',
      headers: {},
    },
    res,
  );
  assert.equal(ledgerStarted, true);
  assert.equal(res.status, 200);
  assert.ok(res.value.localResources.some((row) => row.name === 'cnms'));
  const offline = catalogRoutes({ ...f, ctx, current: () => undefined });
  const offlineRes = response();
  await offline(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/local-inventory',
      headers: {},
    },
    offlineRes,
  );
  assert.equal(offlineRes.status, 200);
  assert.notEqual(offlineRes.value.inventoryEpoch, res.value.inventoryEpoch);
  assert.ok(offlineRes.value.localResources.some((row) => row.name === 'cnms'));
});

test('installations adds native resources even when cloud ledger is empty/offline', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  for (const offline of [false, true]) {
    const route = catalogRoutes({
      ...f,
      ctx,
      service: () => ({
        list: async () => {
          if (offline)
            throw Object.assign(new Error('offline'), {
              code: 'common.unavailable',
            });
          return { items: [] };
        },
      }),
    });
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/installations',
        headers: {},
      },
      res,
    );
    assert.equal(res.status, 200);
    assert.ok(res.value.localResources.some((r) => r.name === 'cnms'));
    assert.deepEqual(res.value.items, []);
    assert.equal(res.value.cloudUnavailable, offline ? true : undefined);
  }
});
test('catalog annotates installed CNMS directly from list summary without extra version RPCs, leaves unpublished packages alone', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  let versionCalls = 0;
  const route = catalogRoutes({
    ...f,
    ctx,
    fetchImpl: async (url) => {
      if (url.pathname.includes('/versions/')) versionCalls++;
      return Response.json({
        items: [
          {
            id: f.packageId,
            kind: 'plugin',
            name: 'CNMS display name',
            packageName: 'cnms',
            defaultVersionId: f.versionId,
          },
          { kind: 'plugin', name: 'pending' },
        ],
      });
    },
  });
  const res = response();
  await route(
    { method: 'GET', url: '/auriga/resources/catalog/packages', headers: {} },
    res,
  );
  assert.equal(res.status, 200);
  assert.equal(versionCalls, 0);
  assert.equal(res.value.items[0].localObservation.state, 'installed');
  assert.equal(res.value.items[0].localObservation.version, '1.2.3');
  assert.equal(res.value.items[1].localObservation, undefined);
});

test('upgrade intent is a protected client action; upstream market flags cannot grant eligibility', async (t) => {
  const f = catalogFixture(t, undefined, { kind: 'plugin', desktop: false });
  const calls = [];
  const service = () => ({
    apply: async (input, defer) => {
      calls.push([input, defer]);
      return { accepted: true };
    },
  });
  const upstream = async () =>
    Response.json({
      items: [
        { kind: 'plugin', upgradeAvailable: true, upgradeFromVersion: '1.2.0' },
      ],
    });
  const body = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 1,
    key: 'upgrade',
    upgrade: true,
  };
  const route = catalogRoutes({
    ...f,
    ctx,
    service,
    fetchImpl: upstream,
  });
  const summary = response();
  await route(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/packages',
      headers: { 'x-auriga-catalog-view': 'summary' },
    },
    summary,
  );
  assert.equal(summary.status, 200);
  assert.equal(summary.value.items[0].upgradeAvailable, undefined);
  assert.equal(summary.value.items[0].upgradeFromVersion, undefined);
  for (const allowed of [false, true]) {
    const res = response();
    await route(
      {
        method: 'POST',
        url: '/auriga/resources/catalog/actions',
        headers: {
          'content-type': 'application/json',
          'x-auriga-catalog': allowed ? '1' : '0',
        },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify(body));
        },
      },
      res,
    );
    assert.equal(res.status, allowed ? 202 : 403);
  }
  assert.deepEqual(
    calls.map(([input, defer]) => [JSON.parse(JSON.stringify(input)), defer]),
    [[body, true]],
  );
});

test('expired scans wait for new sources and do not replay evidence on failure', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  const market =
    'file:' + join(tmpdir(), 'auriga-plugin-AbCd03', 'payload.tgz');
  let clock = Date.now(),
    source;
  t.mock.method(Date, 'now', () => clock);
  const route = catalogRoutes({
    ...f,
    ctx: {
      ...ctx,
      pluginManager: {
        listPlugins: async () => [],
        listBundles: async () => {
          if (!source) throw new Error('scan');
          return [
            {
              name: 'example',
              source,
              installed: true,
              enabled: true,
              version: '1.0.0',
              availability: 'profile',
              official: false,
              removable: true,
              rows: [],
            },
          ];
        },
      },
    },
    service: () => ({
      list: async () => ({ items: [] }),
      panelInstallations: (_, items) => {
        assert.equal(
          items.some((item) => !!inventoryPluginEvidence(item)),
          source === market,
        );
        return [];
      },
    }),
  });
  const read = async (next, path = 'installations') => {
    source = next;
    clock += inventoryTtl + 1;
    const res = response();
    await route(
      { method: 'GET', url: '/auriga/resources/catalog/' + path, headers: {} },
      res,
    );
    assert.equal(res.status, 200);
    return res.value;
  };
  const ids = new Set();
  let scan = 0;
  for (const [next, path] of [
    [market, 'installations'],
    ['npm:example@1.0.0', 'installations'],
    ['link:/dev/one', 'local-inventory'],
    ['link:/dev/two', 'installations'],
  ]) {
    const result = await read(next, path);
    assert.ok(result.inventoryScan > scan);
    scan = result.inventoryScan;
    const native = result.localResources.find(
      (item) => item.name === 'example',
    );
    assert.match(native.nativeSourceId, /^[0-9a-f]{64}$/);
    ids.add(native.nativeSourceId);
    assert.equal(JSON.stringify(result).includes(next), false);
  }
  assert.equal(ids.size, 4);
  await read(market);
  const failed = await read(undefined);
  assert.equal(failed.localInventory.plugins, 'unknown');
  assert.ok(!failed.localResources.some((item) => item.kind === 'plugin'));
  assert.equal(
    (await read('link:/dev/one')).localInventory.plugins,
    'available',
  );
});

test('native writes and identity generation changes invalidate the shared batch', async (t) => {
  const f = catalogFixture(t, undefined, { desktop: false });
  let generation = 'a';
  f.runtime.catalogGeneration = () => generation;
  let batches = 0;
  let changed;
  const route = catalogRoutes({
    ...f,
    ctx: {
      ...ctx,
      on(event, listener) {
        if (event === 'plugin-manager/changed') changed = listener;
      },
      pluginManager: {
        ...ctx.pluginManager,
        listBundles: async () => {
          batches++;
          return ctx.pluginManager.listBundles();
        },
      },
    },
    service: () => ({ list: async () => ({ items: [] }) }),
  });
  const read = async (path = 'local-inventory') => {
    const res = response();
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/' + path,
        headers: {},
      },
      res,
    );
    assert.equal(res.status, 200);
    assert.ok(res.value.localResources.some((row) => row.name === 'cnms'));
    return res.value.inventoryRevision;
  };
  assert.deepEqual(await Promise.all([read(), read(), read()]), [1, 1, 1]);
  assert.equal(await read(), 1);
  assert.equal(batches, 1);
  changed();
  assert.equal(await read(), 2);
  assert.equal(await read('installations'), 2);
  assert.equal(batches, 2);
  generation = 'b';
  assert.equal(await read(), 3);
  assert.equal(batches, 3);
});

test('successful private skill settings writes invalidate the shared inventory immediately', async () => {
  const handlers = new Map();
  let skills = [];
  const route = catalogRoutes({
    current: () => undefined,
    ctx: {
      ...ctx,
      on: (event, listener) => handlers.set(event, listener),
      skills: { list: async () => skills },
    },
  });
  const created = { name: 'private-example', enabled: true };
  const manifest = '{"localizedTags":{"en":["Audit"],"zh-CN":["审计"]}}';
  const settings = createSettingsHandler({
    store: { snapshot: () => ({}) },
    activeOrigin: '',
    auth: { requestRejection: () => undefined },
    privateSkills: {
      async create() {
        skills = [created];
        return created;
      },
      async change({ action, manifest: imported }) {
        if (action === 'freeze') assert.equal(imported, manifest);
        if (action === 'disable') skills = [{ ...created, enabled: false }];
        if (action === 'remove') skills = [];
        return {};
      },
    },
    onPrivateSkillsChanged: () =>
      handlers.get('auriga/private-skills/changed')(),
  });
  const write = async (input) => {
    const res = response();
    await settings(
      {
        method: 'POST',
        url: '/auriga/settings/skills',
        headers: {
          'content-type': 'application/json',
          'x-auriga-settings': '1',
        },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify(input));
        },
      },
      res,
    );
    assert.equal(res.status, 200);
    return route.warmInventory();
  };
  assert.equal((await route.warmInventory()).inventoryRevision, 1);
  const first = await write({ action: 'create', source: 'private body' });
  const input = { name: created.name, enabled: true, revision: 'r1' };
  const frozen = await write({ ...input, action: 'freeze', manifest });
  assert.equal(frozen.inventoryRevision, first.inventoryRevision);
  const second = await write({ ...input, action: 'disable' });
  const last = await write({ ...input, action: 'remove' });
  assert.deepEqual(
    [first, second, last].map((value) => value.inventoryRevision),
    [2, 3, 4],
  );
  assert.deepEqual(
    [first, second, last].map(
      (value) =>
        value.localResources.find((row) => row.name === created.name)?.enabled,
    ),
    [true, false, undefined],
  );
});
