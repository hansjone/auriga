import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  mkdirSync,
  rmdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';
import { nativePluginPolicy } from '../../src/resources/native-policy.js';
import { verifyRevocations } from '../../src/resources/trust.js';

// Native state belongs to DSH. Legacy lifecycle hooks deliberately remain traps:
// neither a policy refresh nor a historical Guardian receipt may call them.
function setup(t, config = {}) {
  const f = catalogFixture(t, undefined, { kind: 'plugin', ...config });
  let actual = { state: 'not_installed', installed: false };
  const installs = [];
  const observations = [];
  const pluginHost = {
    observe: async (name) => {
      assert.equal(name, f.manifest.plugin.packageName);
      observations.push(name);
      return actual;
    },
    install: async (file, name) => {
      assert.equal(name, f.manifest.plugin.packageName);
      assert.deepEqual(readFileSync(file), f.archive);
      installs.push(name);
      actual = {
        state: 'installed',
        installed: true,
        enabled: true,
        active: true,
        version: '1.0.0',
      };
      return { restartRequired: false };
    },
    enable: async () =>
      assert.fail('policy must not enable or disable DSH plugins'),
    remove: async () => assert.fail('policy must not remove DSH plugins'),
    enforcePersonalPolicy: async () =>
      assert.fail('policy must not quarantine personal plugins'),
  };
  const options = { ...f, privateSkills: {}, host: {}, pluginHost };
  return {
    ...f,
    options,
    pluginHost,
    installs,
    observations,
    service: catalogService(options),
    setActual: (value) => {
      actual = value;
    },
    input: {
      packageId: f.packageId,
      versionId: f.versionId,
      action: 'install',
      revision: 0,
      key: 'explicit-install',
    },
  };
}
const reports = (f) =>
  f.requests
    .filter((r) => r.path.endsWith('/installation-reports'))
    .map((r) => JSON.parse(r.options.body));
const downloads = (f) =>
  f.requests.filter(
    (r) =>
      r.path.endsWith('/downloads') || r.path.endsWith('/download-tickets'),
  );
function policyOptions(f) {
  return { home: f.home, who: f.who, origin: f.runtime.config.platformOrigin };
}
function policyFile(f) {
  const base = join(f.home, 'auriga/native-plugin-policy');
  return join(
    base,
    readdirSync(base)[0],
    f.who.tenantId,
    f.who.ownerId,
    f.who.hostId + '.json',
  );
}

test('real revocation fixture signs the unsigned body, not a prior signature', async (t) => {
  const f = catalogFixture(t, undefined, { kind: 'plugin' });
  const roots = await f.roots();
  const checked = verifyRevocations(
    f.revoke(),
    f.who.tenantId,
    roots.revocationKeys,
    Date.now(),
  );
  assert.equal(
    checked.list.revokedArtifacts[0].digest,
    f.resource.identity.manifestDigest,
  );
});

test('authenticated restrictions survive offline restart without touching the native profile', async (t) => {
  const f = setup(t, { allowPersonalPlugins: false });
  f.setActual({
    state: 'installed',
    installed: true,
    enabled: true,
    active: true,
    version: '1.0.0',
  });
  await f.service.reconcile({ changed: true });
  assert.equal((await f.service.list()).items[0].state, 'applied');
  assert.equal(nativePluginPolicy(policyOptions(f)).read(), false);
  const offlineState = await catalogService({
    ...f.options,
    fetchImpl: async () => {
      throw Object.assign(new Error('offline'), { code: 'common.unavailable' });
    },
  }).list();
  assert.equal(offlineState.offline, true);
  assert.equal(offlineState.allowPersonalPlugins, false);
  assert.deepEqual(offlineState.blockedPersonalPlugins, []);
  assert.equal(offlineState.personalPluginPolicyPendingRestart, false);
  assert.deepEqual(f.installs, []);
  for (const who of [
    { ...f.who, ownerId: '019a0000-0000-7000-8000-000000000099' },
    { ...f.who, hostId: '019a0000-0000-7000-8000-000000000099' },
    { ...f.who, tenantId: '019a0000-0000-7000-8000-000000000099' },
  ])
    assert.equal(nativePluginPolicy({ ...policyOptions(f), who }).read(), true);
  assert.equal(
    nativePluginPolicy({
      ...policyOptions(f),
      origin: 'https://different.example.test',
    }).read(),
    true,
  );
});

test('missing cache defaults true and corrupt policy denies only cloud policy until authenticated replacement', (t) => {
  const f = catalogFixture(t);
  const options = policyOptions(f);
  const initial = nativePluginPolicy(options);
  assert.equal(initial.read(), true);
  initial.write(false);
  const file = policyFile(f);
  const before = readFileSync(file, 'utf8');
  initial.write(false);
  assert.equal(readFileSync(file, 'utf8'), before);
  writeFileSync(file, '{invalid');
  const damaged = nativePluginPolicy(options);
  assert.equal(damaged.read(), false);
  damaged.write(true);
  assert.equal(nativePluginPolicy(options).read(), true);
});

test('policy cache failure remains readable and fail-closed without native enforcement, then recovers', async (t) => {
  const config = { kind: 'plugin', allowPersonalPlugins: false };
  const f = catalogFixture(t, undefined, config);
  const service = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    pluginHost: {
      observe: async () => ({ state: 'unknown' }),
      install: async () =>
        assert.fail('cache recovery is not an explicit install'),
      enforcePersonalPolicy: async () =>
        assert.fail('cache failure must not enforce local policy'),
      enable: async () => assert.fail('cache failure must not enable/disable'),
      remove: async () => assert.fail('cache failure must not remove'),
    },
  });
  await service.list();
  const file = policyFile(f);
  const blockReplacement = () => {
    unlinkSync(file);
    mkdirSync(file);
  };
  blockReplacement();
  config.allowPersonalPlugins = true;
  const failedAllow = await service.list();
  assert.equal(failedAllow.items.length, 1);
  assert.equal(failedAllow.policyCacheUnavailable, true);
  assert.equal(failedAllow.allowPersonalPlugins, false);
  assert.deepEqual(failedAllow.blockedPersonalPlugins, []);
  rmdirSync(file);
  const recovered = await service.list();
  assert.equal(recovered.policyCacheUnavailable, false);
  assert.equal(recovered.allowPersonalPlugins, true);
  assert.equal(
    JSON.parse(readFileSync(file, 'utf8')).allowPersonalPlugins,
    true,
  );
  blockReplacement();
  config.allowPersonalPlugins = false;
  const failedDeny = await service.list();
  assert.equal(failedDeny.policyCacheUnavailable, true);
  assert.equal(failedDeny.allowPersonalPlugins, false);
  assert.deepEqual(failedDeny.blockedPersonalPlugins, []);
  assert.deepEqual(reports(f), []);
  assert.deepEqual(downloads(f), []);
});

test('cloud restriction, removal, revocation and expiry cannot override an active native plugin', async (t) => {
  const config = { kind: 'plugin', allowPersonalPlugins: true };
  const f = catalogFixture(t, undefined, config);
  let observations = 0;
  const pluginHost = {
    observe: async () => {
      observations++;
      return {
        installed: true,
        enabled: true,
        active: true,
        version: '1.0.0',
      };
    },
    install: async () => assert.fail('cloud changes must not install'),
    enable: async () => assert.fail('cloud changes must not enable/disable'),
    remove: async () => assert.fail('cloud changes must not remove'),
    enforcePersonalPolicy: async () =>
      assert.fail('cloud changes must not quarantine'),
  };
  const service = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    pluginHost,
  });
  for (const [allowed, desired, remote] of [
    [true, 'ENABLED', 'applying'],
    [false, 'DISABLED', 'disabled'],
    [false, 'REMOVED', 'removed'],
    [false, 'ENABLED', 'revoked'],
    [true, 'ENABLED', 'expired'],
  ]) {
    config.allowPersonalPlugins = allowed;
    f.setRow({
      ...f.getRow(),
      state: remote,
      resource: {
        ...f.resource,
        desiredState: desired,
        enabled: desired === 'ENABLED',
      },
    });
    await service.reconcile({ changed: true });
    const value = await service.list();
    assert.equal(value.allowPersonalPlugins, allowed);
    assert.equal(value.items[0].state, 'applied');
    assert.equal(value.items[0].pluginObservation.enabled, true);
    assert.deepEqual(value.blockedPersonalPlugins, []);
    assert.equal(value.personalPluginPolicyPendingRestart, false);
  }
  assert.equal(observations, 5);
  assert.equal(reports(f).length, 5);
  assert.ok(reports(f).every((r) => r.state === 'applied'));
  assert.deepEqual(downloads(f), []);
});

test('explicit install needs no Guardian permit; subsequent disable and uninstall are observed, never repaired', async (t) => {
  const f = setup(t);
  unlinkSync(join(f.home, 'auriga/guardian/state.json'));
  const service = catalogService({ ...f.options, desktop: undefined });
  const installed = await service.apply(f.input);
  assert.equal(installed.installation.state, 'applied');
  assert.equal(f.installs.length, 1);
  assert.ok(downloads(f).length > 0);
  const downloadCount = downloads(f).length;
  f.setActual({
    installed: true,
    enabled: false,
    active: false,
    version: '1.0.0',
  });
  await service.reconcile({ changed: true });
  assert.equal((await service.list()).items[0].state, 'disabled');
  f.setActual({ state: 'not_installed', installed: false });
  await service.reconcile({ changed: true });
  const removed = await service.list();
  assert.equal(removed.items[0].state, 'removed');
  assert.equal(removed.sharedAvailable, false);
  await catalogService({ ...f.options, desktop: undefined }).list();
  assert.equal(f.installs.length, 1);
  assert.equal(downloads(f).length, downloadCount);
  assert.deepEqual(
    reports(f).map((r) => r.state),
    ['applied', 'disabled', 'removed'],
  );
});

for (const reason of ['unknown', 'throws', 'missing-name', 'corrupt-cache']) {
  test(`uncertain native observation (${reason}) neither reports absence nor trusts remote applied claim`, async (t) => {
    const f = setup(t);
    f.setRow({ ...f.getRow(), state: 'applied' });
    f.setActual({ state: 'unknown' });
    if (reason === 'throws')
      f.pluginHost.observe = async () => {
        throw new Error('inventory offline');
      };
    if (reason === 'missing-name') delete f.manifest.plugin.packageName;
    if (reason === 'corrupt-cache') {
      const directory = join(
        f.directory,
        'cache',
        f.resource.identity.manifestDigest.slice(7),
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'bytes'), 'broken');
      // Both historical name hints and the remote metadata lookup are unavailable.
      f.options.fetchImpl = async (url, options) => {
        if (url.pathname.endsWith('/versions/' + f.versionId))
          return new Response(null, { status: 503 });
        return f.fetchImpl(url, options);
      };
    }
    const service = catalogService(f.options);
    await service.reconcile({ changed: true });
    const result = await service.list();
    assert.equal(result.items[0].pluginObservation.state, 'unknown');
    assert.equal(result.items[0].state, 'applied');
    assert.deepEqual(reports(f), []);
    assert.deepEqual(downloads(f), []);
    assert.deepEqual(f.installs, []);
  });
}

for (const state of [
  'applying',
  'applied',
  'pending_restart',
  'disabled',
  'removed',
  'revoked',
  'expired',
  'failed',
]) {
  test(`historical ${state} ledger and aged prepared transaction never replay native installation`, async (t) => {
    const f = setup(t);
    const historical = { ...f.getRow(), state };
    const ledger = {
      schemaVersion: 1,
      ...f.who,
      revision: 1,
      selectionRevision: historical.selectionRevision,
      generation: historical.generation,
      installations: [historical],
      processedDisableReceiptIds: [],
    };
    mkdirSync(join(f.directory, 'transactions'), { recursive: true });
    const file = join(f.directory, 'ledger.json');
    writeFileSync(file, JSON.stringify(ledger));
    const transaction = join(
      f.directory,
      'transactions',
      '019a0000-0000-7000-8000-000000000088.json',
    );
    writeFileSync(
      transaction,
      JSON.stringify({
        schemaVersion: 1,
        ...f.who,
        transactionId: '019a0000-0000-7000-8000-000000000088',
        writer: 'plugin',
        operation: 'install',
        phase: 'prepared',
        expectedLedgerRevision: 1,
        selectionRevision: historical.selectionRevision,
        generation: historical.generation,
        receiptId: '019a0000-0000-7000-8000-000000000089',
        recordedAt: new Date(Date.now() - 301000).toISOString(),
      }),
    );
    const before = [
      readFileSync(file, 'utf8'),
      readFileSync(transaction, 'utf8'),
    ];
    // The Guardian's permit is intentionally irrelevant, including after restart.
    f.allow();
    f.setActual({ state: 'unknown' });
    await f.service.reconcile({ changed: true });
    await f.service.reconcile({ changed: true });
    await catalogService(f.options).reconcile({ changed: true });
    assert.deepEqual(
      [readFileSync(file, 'utf8'), readFileSync(transaction, 'utf8')],
      before,
    );
    assert.deepEqual(f.installs, []);
    assert.deepEqual(downloads(f), []);
    assert.deepEqual(reports(f), []);
    assert.equal(existsSync(f.active), false);
    assert.ok(f.observations.length >= 3);
  });
}
