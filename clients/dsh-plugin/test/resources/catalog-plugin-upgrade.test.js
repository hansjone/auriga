import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { localInventory } from '../../src/resources/local-inventory.js';
import { resourceHost } from '../../src/resources/host.js';
import { higherPluginVersion } from '../../src/resources/plugin-version.js';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';

const oldId = '019a0000-0000-7000-8000-000000000004';
const newId = '019a0000-0000-7000-8000-000000000005';
const oldSpec = 'file:' + join(tmpdir(), 'auriga-plugin-AbCd03', 'payload.tgz');
const local = (path, data) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.isBuffer(data) ? data : JSON.stringify(data));
};

function setup(t, opts = {}) {
  const keys = {
    release: generateKeyPairSync('ed25519'),
    revocation: generateKeyPairSync('ed25519'),
  };
  const a = catalogFixture(t, undefined, {
    kind: 'plugin',
    version: '1.2.0',
    versionId: oldId,
    releaseSequence: 1,
    watermarkSequence: 1,
  });
  const f = catalogFixture(t, undefined, {
    ...keys,
    home: a.home,
    kind: 'plugin',
    version: '1.3.0',
    versionId: newId,
    releaseSequence: 2,
    ...opts,
  });
  const n = f.manifest.plugin.packageName;
  a.allow();
  if (!opts.unproven) {
    const receipt = {
      schemaVersion: 1,
      ...a.who,
      recordType: 'installation',
      writer: 'plugin',
      receiptId: randomUUID(),
      resource: a.resource,
      installationRevision: a.getRow().installationRevision,
      selectionRevision: a.getRow().selectionRevision,
      generation: a.getRow().generation,
      recordedAt: new Date().toISOString(),
      ...opts.receipt,
    };
    local(join(a.directory, 'receipts', a.packageId, oldId + '.json'), receipt);
    local(
      join(
        a.directory,
        'cache',
        a.resource.identity.manifestDigest.slice(7),
        'bytes',
      ),
      opts.corruptCache ? Buffer.from('{}') : a.raw,
    );
  }
  let target = {
    name: opts.liveName ?? a.manifest.plugin.packageName,
    installed: true,
    availability: 'profile',
    official: false,
    removable: true,
    source: oldSpec,
    enabled: opts.enabled ?? true,
    version: opts.liveVersion ?? '1.2.0',
    rows: [],
    ...opts.inventory,
  };
  const calls = [];
  let afterInstall;
  let chosen = f;
  let fetchHook;
  const fetchImpl = (url, options) => {
    fetchHook?.(url, options);
    return chosen.fetchImpl(url, options);
  };
  // Retain real native adapter guards, model only the manager and its live inventory.
  const host = resourceHost({
    get: () => ({
      listBundles: async () => (target ? [target] : []),
      listPlugins: async () =>
        opts.manualRows ??
        (opts.nativeActive && target?.rows.length
          ? [{ entryId: 'managed', enabled: true, fiberPhase: 'active' }]
          : []),
      installBundle: async (spec, native) => {
        calls.push({ spec, native });
        assert.deepEqual(readFileSync(spec.slice(5)), chosen.archive);
        if (opts.nativeFailure)
          return {
            error: {
              code: 'incompatible-version',
              incompatible: [
                {
                  name: n,
                  version: chosen.manifest.version,
                  runtimeVersion: '0.3.0-rc.3',
                  requirements: { 'engines.dsh': '>=0.3.0' },
                },
              ],
            },
            packageResult: { kind: 'unknown' },
            application: 'failed',
          };
        target = {
          ...target,
          source: spec,
          version: chosen.manifest.version,
          rows: opts.nativeActive ? [{ entryId: 'managed' }] : [],
        };
        afterInstall?.();
        return {
          target: n,
          version: chosen.manifest.version,
          application: opts.restart ? 'restart-required' : 'applied',
        };
      },
      removeBundle: () => assert.fail('must not uninstall'),
      setBundle: () => assert.fail('must not toggle configuration'),
    }),
  });
  const openService = () =>
    catalogService({
      ...chosen,
      fetchImpl,
      privateSkills: {},
      host: {},
      pluginHost: host,
      invalidateInventory: opts.invalidateInventory,
      desktop: { awaitingGuardian: () => false, read: () => undefined },
    });
  const input = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 1,
    key: 'explicit-upgrade',
    upgrade: true,
  };
  const pack = {
    id: f.packageId,
    tenantId: f.who.tenantId,
    kind: 'plugin',
    enabled: true,
    archived: false,
    defaultVersionId: f.versionId,
  };
  return {
    ...f,
    inventory: () =>
      localInventory({
        pluginHost: host,
        host: { list: async () => [] },
        refresh: true,
      }),
    service: openService(),
    input,
    pack,
    calls,
    openService,
    nextRelease: () => {
      chosen = catalogFixture(t, undefined, {
        ...keys,
        home: f.home,
        kind: 'plugin',
        version: '1.4.0',
        versionId: randomUUID(),
        releaseSequence: 3,
        revocationRevision: 2,
      });
      return chosen;
    },
    setAfterInstall: (hook) => {
      afterInstall = hook;
    },
    setTarget: (value) => {
      target = value;
    },
    setFetchHook: (hook) => {
      fetchHook = hook;
    },
  };
}

test('panel links a retained release on the first listing using only the exact local receipt and native source', async (t) => {
  const f = setup(t);
  await f.service.apply(f.input);
  const fresh = f.openService();
  const row = f.getRow();
  const name = f.manifest.plugin.packageName;
  const snapshot = await f.inventory();
  const project = (item, inventory = snapshot) =>
    fresh.panelInstallations([item], inventory.localResources)[0];
  const count = f.requests.length;
  const linked = project(row);
  assert.equal(linked.nativeResourceId, 'plugin:' + name);
  assert.ok(linked.nativeSourceId);
  assert.equal(
    linked.nativeSourceId,
    snapshot.localResources[0].nativeSourceId,
  );
  assert.equal(linked.pluginObservation.state, 'installed');
  assert.equal(
    JSON.stringify([linked, snapshot]).includes('auriga-plugin-'),
    false,
  );
  assert.equal(f.requests.length, count);
  const wrong = JSON.parse(JSON.stringify(linked));
  wrong.resource.identity.manifestDigest = 'sha256:' + '0'.repeat(64);
  assert.equal(project(wrong).nativeResourceId, undefined);
  for (const source of [oldSpec, 'link:' + tmpdir(), 'npm:example@1.3.0']) {
    f.setTarget({
      name,
      source,
      version: '1.3.0',
      installed: true,
      enabled: true,
      availability: 'profile',
      removable: true,
      official: false,
      rows: [],
    });
    const changed = project(linked, await f.inventory());
    assert.equal(changed.nativeResourceId, undefined);
    assert.equal(changed.nativeSourceId, undefined);
  }
});

test('refuses an upgrade for another operating system before selection or native writes', async (t) => {
  const os = process.platform === 'win32' ? 'linux' : 'windows';
  const f = setup(t, { os });
  Object.assign(f.pack, {
    market: {
      version: f.manifest.version,
      packageName: f.manifest.plugin.packageName,
      os,
    },
  });
  await f.service.annotatePluginUpgrades({ items: [f.pack] }, 'packages');
  assert.equal(f.pack.localObservation.installed, true);
  assert.equal(f.pack.upgradeAvailable, undefined);
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeAvailable, undefined);
  await assert.rejects(f.service.apply(f.input), {
    reason: 'plugin_platform_incompatible',
  });
  assert.equal(
    f.requests.some((r) => r.options.method === 'POST'),
    false,
  );
  assert.deepEqual(f.calls, []);
});

test(
  'installs a signed upgrade for the current operating system',
  {
    skip: !['linux', 'win32'].includes(process.platform),
  },
  async (t) => {
    const os = process.platform === 'win32' ? 'windows' : 'linux';
    const f = setup(t, { os });
    const result = await f.service.apply(f.input);
    assert.equal(result.installation.pluginObservation.version, '1.3.0');
    assert.equal(f.calls.length, 1);
  },
);

test('a receipt cannot fill in the npm identity of a short market row', async (t) => {
  const f = setup(t);
  const row = { ...f.pack, market: { version: '1.3.0' } };
  delete row.packageName;
  await f.service.annotatePluginUpgrades({ items: [row] }, 'packages');
  assert.equal(row.packageName, undefined);
  assert.equal(row.upgradeAvailable, undefined);
  const version = {
    id: f.versionId,
    packageId: f.packageId,
    kind: 'plugin',
    state: 'published',
    manifest: f.manifest,
    version: '1.3.0',
  };
  await f.service.annotatePluginUpgrades(
    version,
    'packages/' + f.packageId + '/versions/' + f.versionId,
  );
  assert.equal(version.packageName, f.manifest.plugin.packageName);
  assert.equal(version.upgradeAvailable, true);
  assert.equal(version.upgradeFromVersion, '1.2.0');
});

test('same-version native install stays visible without update eligibility', async (t) => {
  const f = setup(t, { liveVersion: '1.3.0' });
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.localObservation.installed, true);
  assert.equal(f.pack.localObservation.version, '1.3.0');
  assert.equal(f.pack.packageName, f.manifest.plugin.packageName);
  assert.equal(f.pack.upgradeAvailable, undefined);
  assert.equal(f.pack.upgradeOverwriteConfirm, undefined);
  assert.equal(f.calls.length, 0);
});

for (const [label, opts] of [
  ['no receipt', { unproven: true }],
  ['corrupt legacy manifest', { corruptCache: true }],
  ['manual source', { inventory: { source: '@example/catalog-plugin@1.2.0' } }],
  ['registry source', { inventory: { source: 'registry:unrelated' } }],
])
  test(`owned older install without market provenance offers overwrite upgrade (${label})`, async (t) => {
    const f = setup(t, opts);
    await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
    assert.equal(f.pack.localObservation.installed, true);
    assert.equal(f.pack.localObservation.version, '1.2.0');
    assert.equal(f.pack.upgradeAvailable, true);
    assert.equal(f.pack.upgradeFromVersion, '1.2.0');
    assert.equal(f.pack.upgradeOverwriteConfirm, true);
    assert.match(f.pack.overwriteSourceId, /^[a-f0-9]{64}$/);
    await assert.rejects(
      f.service.apply({ ...f.input, overwriteFromVersion: '1.2.0' }),
      { code: 'resource.state_conflict' },
    );
    await assert.rejects(f.service.apply(f.input), {
      code: 'resource.state_conflict',
    });
    await assert.rejects(f.service.apply(f.input, true), {
      code: 'resource.state_conflict',
    });
    assert.deepEqual(f.calls, []);
    assert.equal(
      f.requests.some((r) => r.options.method === 'POST'),
      false,
    );
    const result = await f.service.apply({
      ...f.input,
      overwriteFromVersion: '1.2.0',
      overwriteSourceId: f.pack.overwriteSourceId,
    });
    assert.equal(
      f.requests.some((r) =>
        /overwriteFromVersion|overwriteSourceId/.test(r.options.body),
      ),
      false,
    );
    assert.equal(result.accepted, true);
    assert.equal(result.installation.pluginObservation.version, '1.3.0');
    assert.equal(f.calls.length, 1);
  });

for (const enabled of [true, false])
  test(`upgrades signed 1.2.0 -> 1.3.0 in place; preserves enabled=${enabled}`, async (t) => {
    const f = setup(t, { enabled });
    await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
    assert.equal(f.pack.upgradeAvailable, true);
    assert.equal(f.pack.upgradeFromVersion, '1.2.0');
    assert.equal(f.pack.packageName, f.manifest.plugin.packageName);
    assert.equal(f.pack.localObservation.enabled, enabled);
    const version = {
      packageId: f.packageId,
      id: f.versionId,
      kind: 'plugin',
      state: 'published',
      version: '1.3.0',
      manifest: f.manifest,
    };
    await f.service.annotatePluginUpgrades(
      { items: [version] },
      `packages/${f.packageId}/versions`,
    );
    assert.equal(version.upgradeFromVersion, '1.2.0');
    const result = await f.service.apply(f.input);
    assert.equal(result.accepted, true);
    assert.equal(result.installation.pluginObservation.version, '1.3.0');
    assert.equal(result.installation.pluginObservation.enabled, enabled);
    assert.equal(result.installation.nativeRestartRequired, false);
    assert.equal(f.calls[0].native.enabled, false);
    assert.deepEqual(f.calls[0].native.approvedBuilds, []);
    const write = f.requests.find(
      (r) =>
        r.path.endsWith('member/installations') && r.options.method === 'POST',
    );
    assert.equal(JSON.parse(write.options.body).selection.action, 'install');
    assert.equal(JSON.parse(write.options.body).selection.upgrade, undefined);
    assert.equal(f.calls.length, 1);
  });

test('async native restart-required is retained on installations refresh', async (t) => {
  const settled = Promise.withResolvers();
  const f = setup(t, { restart: true, invalidateInventory: settled.resolve });
  assert.equal((await f.service.apply(f.input, true)).accepted, true);
  // The background queue invalidates inventory after removing this item.
  await settled.promise;
  assert.equal(f.service.pluginOperation(), null);
  await f.service.reconcile({ changed: true });
  const row = (await f.service.list()).items[0];
  assert.equal(row.state, 'pending_restart');
  assert.equal(row.nativeRestartRequired, true);
  assert.equal(f.calls.length, 1);
  f.setTarget(undefined);
  await f.service.reconcile({ changed: true });
  const removed = (await f.service.list()).items[0];
  assert.equal(removed.state, 'removed');
  assert.equal(removed.nativeRestartRequired, undefined);
});

for (const [label, opts] of [
  ['different npm name', { packageName: '@other/catalog-plugin' }],
  ['official source', { inventory: { official: true } }],
  ['non-profile source', { inventory: { availability: 'installation' } }],
  [
    'manual same-name row',
    {
      manualRows: [
        { entryId: 'manual', moduleName: '@example/catalog-plugin/subpath' },
      ],
    },
  ],
  ['same precedence', { liveVersion: '1.3.0' }],
  ['higher installed version', { liveVersion: '1.4.0' }],
  ['malformed installed version', { liveVersion: 'v1.2.0' }],
  ['archived', { marketArchived: true }],
  ['disabled market package', { marketEnabled: false }],
  ['withdrawn', { marketState: 'withdrawn' }],
])
  test(`upgrade refuses ${label} before any platform or profile write`, async (t) => {
    const f = setup(t, opts);
    await assert.rejects(f.service.apply(f.input));
    assert.equal(
      f.requests.some((r) => r.options.method === 'POST'),
      false,
    );
    assert.deepEqual(f.calls, []);
  });

test('a second login sees the installed native plugin without an account receipt or a selection', async (t) => {
  const f = setup(t, { ownerId: '019a0000-0000-7000-8000-000000000099' });
  f.setRow(null);
  Object.assign(f.pack, {
    market: { packageName: f.manifest.plugin.packageName, version: '1.2.0' },
  });
  await f.service.annotatePluginUpgrades({ items: [f.pack] }, 'packages');
  assert.equal(f.pack.localObservation.state, 'installed');
  assert.equal(f.pack.localObservation.version, '1.2.0');
  assert.equal(f.pack.upgradeAvailable, undefined);
  assert.equal(f.getRow(), null);
  assert.equal(
    f.requests.some((r) => r.options.method === 'POST'),
    false,
  );
  assert.deepEqual(f.calls, []);
});

test('wrong receipt scope still allows owned overwrite upgrade', async (t) => {
  const f = setup(t, { receipt: { ownerId: newId } });
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeAvailable, true);
  assert.equal(f.pack.upgradeOverwriteConfirm, true);
  const result = await f.service.apply({
    ...f.input,
    overwriteFromVersion: '1.2.0',
    overwriteSourceId: f.pack.overwriteSourceId,
  });
  assert.equal(result.accepted, true);
  assert.equal(result.installation.pluginObservation.version, '1.3.0');
  assert.equal(f.calls.length, 1);
});

test('a prior ordinary upgrade offer cannot authorize a changed source', async (t) => {
  const f = setup(t);
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeAvailable, true);
  assert.equal(f.pack.upgradeOverwriteConfirm, undefined);
  f.setTarget({
    name: f.manifest.plugin.packageName,
    installed: true,
    availability: 'profile',
    official: false,
    removable: true,
    source: 'npm:outside',
    enabled: true,
    version: '1.2.0',
    rows: [],
  });
  await assert.rejects(f.service.apply(f.input, true), {
    code: 'resource.state_conflict',
  });
  assert.deepEqual(f.calls, []);
  assert.equal(
    f.requests.some((r) => r.options.method === 'POST'),
    false,
  );
});
test('an overwrite confirmation expires when the local version changes before the click', async (t) => {
  const f = setup(t, { unproven: true });
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeOverwriteConfirm, true);
  const confirmed = f.pack.upgradeFromVersion;
  assert.equal(confirmed, '1.2.0');
  f.setTarget({
    name: f.manifest.plugin.packageName,
    installed: true,
    availability: 'profile',
    official: false,
    removable: true,
    source: oldSpec,
    enabled: true,
    version: '1.2.1',
    rows: [],
  });
  await assert.rejects(
    f.service.apply(
      {
        ...f.input,
        overwriteFromVersion: confirmed,
        overwriteSourceId: f.pack.overwriteSourceId,
      },
      true,
    ),
    { code: 'resource.state_conflict' },
  );
  await assert.rejects(
    f.service.apply({
      ...f.input,
      overwriteFromVersion: '1.2.1+other',
      overwriteSourceId: f.pack.overwriteSourceId,
    }),
    { code: 'resource.state_conflict' },
  );
  assert.deepEqual(f.calls, []);
  assert.equal(
    f.requests.some((r) => r.options.method === 'POST'),
    false,
  );
  const result = await f.service.apply({
    ...f.input,
    overwriteFromVersion: '1.2.1',
    overwriteSourceId: f.pack.overwriteSourceId,
  });
  assert.equal(result.accepted, true);
  assert.equal(f.calls.length, 1);
});
test('ordinary market updates also reject a stale explicit overwrite version', async (t) => {
  const f = setup(t);
  await assert.rejects(
    f.service.apply({ ...f.input, overwriteFromVersion: '1.1.9' }),
    { code: 'resource.state_conflict' },
  );
  assert.deepEqual(f.calls, []);
});
test('native write refuses a source swap after confirmation and final authorization', async (t) => {
  const f = setup(t, { unproven: true });
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  let tickets = 0;
  f.setFetchHook((url) => {
    if (url.pathname.endsWith('/download-tickets') && ++tickets === 2)
      f.setTarget({
        name: f.manifest.plugin.packageName,
        installed: true,
        availability: 'profile',
        official: false,
        removable: true,
        source: 'npm:outside',
        enabled: true,
        version: '1.2.0',
        rows: [],
      });
  });
  await assert.rejects(
    f.service.apply({
      ...f.input,
      overwriteFromVersion: '1.2.0',
      overwriteSourceId: f.pack.overwriteSourceId,
    }),
    { code: 'resource.state_conflict' },
  );
  assert.equal(tickets, 2);
  assert.deepEqual(f.calls, []);
});
for (const stage of ['before click', 'after download', 'before native write'])
  test(
    'external source change ' + stage + ' invalidates the opaque confirmation',
    async (t) => {
      const f = setup(t, {
        unproven: true,
        inventory: { source: 'https://private.invalid/a.tgz' },
      });
      await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
      const { overwriteSourceId, upgradeFromVersion: overwriteFromVersion } =
        f.pack;
      assert.match(overwriteSourceId, /^[a-f0-9]{64}$/);
      assert.equal(JSON.stringify(f.pack).includes('private.invalid'), false);
      const change = () =>
        f.setTarget({
          name: f.manifest.plugin.packageName,
          installed: true,
          availability: 'profile',
          official: false,
          removable: true,
          source: 'https://private.invalid/b.tgz',
          enabled: true,
          version: '1.2.0',
          rows: [],
        });
      let tickets = 0;
      if (stage === 'before click') change();
      f.setFetchHook((url) => {
        if (url.pathname.endsWith('/download-tickets')) tickets++;
        if (
          (stage === 'after download' && url.pathname.endsWith('/downloads')) ||
          (stage === 'before native write' && tickets === 2)
        )
          change();
      });
      await assert.rejects(
        f.service.apply({
          ...f.input,
          overwriteSourceId,
          overwriteFromVersion,
        }),
        { code: 'resource.state_conflict' },
      );
      assert.equal(
        tickets,
        stage === 'before click' ? 0 : stage === 'after download' ? 1 : 2,
      );
      if (stage === 'before click')
        assert.equal(
          f.requests.some((r) => r.options.method === 'POST'),
          false,
        );
      assert.deepEqual(f.calls, []);
    },
  );
test('a genuinely absent source still requires the matching version', async (t) => {
  const f = setup(t, { unproven: true, inventory: { source: undefined } });
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeOverwriteConfirm, true);
  assert.equal(f.pack.overwriteSourceId, undefined);
  await assert.rejects(
    f.service.apply({
      ...f.input,
      overwriteFromVersion: '1.2.0',
      overwriteSourceId: 'a'.repeat(64),
    }),
    { code: 'resource.state_conflict' },
  );
  const result = await f.service.apply({
    ...f.input,
    overwriteFromVersion: '1.2.0',
  });
  assert.equal(result.accepted, true);
});
test('ordinary install never replaces an eligible live plugin', async (t) => {
  const f = setup(t);
  const { upgrade: _upgrade, ...input } = f.input;
  await assert.rejects(f.service.apply(input), {
    code: 'resource.state_conflict',
  });
  assert.deepEqual(f.calls, []);
});

test('explicit upgrade rechecks provenance and live native config after download', async (t) => {
  const f = setup(t);
  f.setFetchHook((url) => {
    if (url.pathname.endsWith('/downloads')) f.setTarget(undefined);
  });
  await assert.rejects(f.service.apply(f.input), {
    code: 'resource.state_conflict',
  });
  assert.deepEqual(f.calls, []);
});

for (const mismatch of [
  { archiveVersion: '1.4.0' },
  { archivePackageName: '@other/lookalike' },
])
  test(`signed upgrade archive must match exact npm identity (${JSON.stringify(mismatch)})`, async (t) => {
    const f = setup(t, mismatch);
    const result = await f.service.apply(f.input);
    assert.ok(result.installation.pluginFailure);
    assert.deepEqual(f.calls, []);
  });

test('native failure does not advance release proof or remove prior installation', async (t) => {
  const f = setup(t, { nativeFailure: true });
  await assert.rejects(f.service.apply(f.input), {
    code: 'resource.apply_failed',
    reason: 'plugin_install_incompatible',
    detail: /DSH 0\.3\.0-rc\.3.*@1\.3\.0.*engines\.dsh >=0\.3\.0/,
  });
  assert.equal(f.calls.length, 1);
  const ledger = JSON.parse(
    readFileSync(
      join(
        f.home,
        'auriga/resources',
        f.who.tenantId,
        f.who.ownerId,
        f.who.hostId,
        'plugin-release',
        f.packageId,
        'ledger.json',
      ),
    ),
  );
  assert.deepEqual(ledger.watermarks.entries, []);
  await f.service.annotatePluginUpgrades(f.pack, 'packages/' + f.packageId);
  assert.equal(f.pack.upgradeFromVersion, '1.2.0');
});

for (const retryCurrent of [true, false])
  test(`native upgrade recovers a failed ledger commit before ${retryCurrent ? 'the same version' : 'a newer release'}`, async (t) => {
    const f = setup(t);
    const ledger = join(
      f.home,
      'auriga/resources',
      f.who.tenantId,
      f.who.ownerId,
      f.who.hostId,
      'plugin-release',
      f.packageId,
      'ledger.json',
    );
    const blocked = ledger + '.tmp';
    f.setAfterInstall(() => mkdirSync(blocked));
    await assert.rejects(f.service.apply(f.input));
    const state = JSON.parse(readFileSync(ledger, 'utf8'));
    assert.equal(state.pending.market.version, '1.3.0');
    assert.deepEqual(state.watermarks.entries, []);
    rmdirSync(blocked);
    f.setAfterInstall(undefined);
    const next = retryCurrent ? f : f.nextRelease();
    const result = await f.openService().apply({
      ...f.input,
      versionId: next.versionId,
      key: 'after-interruption',
    });
    assert.equal(result.accepted, true);
    assert.equal(
      result.installation.pluginObservation.version,
      next.manifest.version,
    );
    if (retryCurrent) {
      assert.equal(result.installation.state, 'applied');
      assert.equal(result.installation.nativeRestartRequired, undefined);
    }
    assert.equal(f.calls.length, retryCurrent ? 1 : 2);
    const recovered = JSON.parse(readFileSync(ledger, 'utf8'));
    assert.equal(recovered.pending, undefined);
    assert.equal(recovered.watermarks.entries[0].versionId, next.versionId);
  });

test('an interrupted upgrade cannot adopt a different installation of the same version', async (t) => {
  const f = setup(t);
  f.setAfterInstall(() => {
    throw new Error('native result interrupted');
  });
  await assert.rejects(f.service.apply(f.input));
  f.setTarget({
    name: f.manifest.plugin.packageName,
    version: f.manifest.version,
    source: oldSpec,
    installed: true,
    availability: 'profile',
    official: false,
    removable: true,
    enabled: true,
    rows: [],
  });
  await assert.rejects(f.openService().apply(f.input), {
    code: 'resource.state_conflict',
  });
  assert.equal(f.calls.length, 1);
});

test('an interrupted native reply cannot infer that the new code is running or needs restart', async (t) => {
  const f = setup(t, { nativeActive: true });
  f.setAfterInstall(() => {
    throw new Error('native result interrupted');
  });
  await assert.rejects(f.service.apply(f.input));
  const result = await f.openService().apply(f.input);
  assert.equal(result.installation.pluginObservation.active, true);
  assert.equal(result.installation.state, 'applying');
  assert.equal(result.installation.nativeRestartRequired, undefined);
  assert.equal(f.calls.length, 1);
});

test('strict SemVer comparisons (build metadata has no precedence)', () => {
  for (const [a, b] of [
    ['1.3.0', '1.2.0'],
    ['1.2.0', '1.2.0-rc.1'],
    ['1.2.0-rc.10', '1.2.0-rc.2'],
    ['123456789012345678901.0.0', '123456789012345678900.0.0'],
  ])
    assert.equal(higherPluginVersion(a, b), true);
  for (const [a, b] of [
    ['1.2.0+x', '1.2.0+y'],
    ['1.2.0-1', '1.2.0-alpha'],
    ['1.2.0-01', '1.1.0'],
    ['1.2.0', '1.02.0'],
    ['1.2.0', '1.2.0\n'],
    ['1.2.0-rc.1', '1.2.0'],
  ])
    assert.equal(higherPluginVersion(a, b), false);
});

// The native inventory must not be scanned once per package, even when the
// market response declares all exact native identities.
test('market page projects twelve plugins from one batch native snapshot', async (t) => {
  const f = catalogFixture(t, undefined, { kind: 'plugin', desktop: false });
  const rows = Array.from({ length: 12 }, (_, i) => ({
    tenantId: f.who.tenantId,
    kind: 'plugin',
    enabled: true,
    archived: false,
    defaultVersionId: f.versionId,
    id: '019a0000-0000-7000-8000-' + String(100 + i).padStart(12, '0'),
    packageName: 'market-plugin-' + i,
  }));
  let batches = 0;
  const service = catalogService({
    ...f,
    home: undefined,
    privateSkills: {},
    host: {},
    pluginHost: resourceHost({
      get: () => ({
        listBundles: async () => {
          batches++;
          return rows.map((row) => ({
            name: row.packageName,
            installed: true,
            enabled: false,
            version: '1.0.0',
          }));
        },
        listPlugins: async () => [],
      }),
    }),
  });
  await service.annotatePluginUpgrades({ items: rows }, 'packages');
  assert.equal(batches, 1);
  for (const row of rows) assert.equal(row.localObservation.version, '1.0.0');
});
