import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { resourceHost } from '../../src/resources/host.js';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';

function setup(t, config = {}) {
  const f = catalogFixture(t, undefined, { kind: 'plugin', ...config });
  let actual = { state: 'not_installed', installed: false };
  const calls = [];
  const pluginHost = {
    observe: async () => actual,
    install: async (file, name) => {
      assert.deepEqual(readFileSync(file), f.archive);
      assert.equal(name, f.manifest.plugin.packageName);
      calls.push('install');
      actual = {
        state: 'installed',
        installed: true,
        enabled: true,
        active: true,
        version: '1.0.0',
      };
      return { restartRequired: false };
    },
    enable: async () => assert.fail('must not enable/disable'),
    remove: async () => assert.fail('must not remove'),
    enforcePersonalPolicy: async () =>
      assert.fail('must not enforce native policy'),
  };
  const service = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    pluginHost,
  });
  const input = {
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'explicit-install',
  };
  return {
    ...f,
    service,
    input,
    pluginHost,
    calls,
    setActual: (value) => {
      actual = value;
    },
  };
}

test('legacy manual install must reauthorize the selection even when download already succeeded', async (t) => {
  const f = setup(t);
  let tickets = 0;
  const service = catalogService({
    ...f,
    host: {},
    privateSkills: {},
    fetchImpl: async (url, options) => {
      if (url.pathname.endsWith('/download-tickets') && ++tickets === 2)
        return new Response(null, { status: 403 });
      return f.fetchImpl(url, options);
    },
  });
  await assert.rejects(service.apply(f.input), { code: 'common.forbidden' });
  assert.equal(tickets, 2);
  assert.deepEqual(f.calls, []);
  assert.equal(
    f.requests.filter((r) => r.path.endsWith('/downloads')).length,
    1,
  );
});

test('only explicit install downloads and installs; list and restart never repair user uninstall', async (t) => {
  const f = setup(t);
  await f.service.list();
  assert.deepEqual(f.calls, []);
  assert.equal(
    f.requests.some((r) => r.path.endsWith('/downloads')),
    false,
  );
  const result = await f.service.apply(f.input, true);
  assert.equal(result.accepted, true);
  let afterInstall;
  for (let i = 0; i < 100; i++) {
    if (f.calls.length > 0 && f.service.pluginOperation() === null) {
      afterInstall = await f.service.list();
      if (afterInstall.items[0]?.state === 'applied') break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepEqual(f.calls, ['install']);
  assert.equal(afterInstall?.items[0]?.state, 'applied');
  f.setActual({ state: 'not_installed', installed: false });
  await f.service.reconcile({ changed: true });
  const listed = await f.service.list();
  assert.equal(listed.items[0].pluginObservation.state, 'not_installed');
  assert.equal(listed.items[0].state, 'removed');
  const restarted = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    pluginHost: f.pluginHost,
  });
  await restarted.list();
  assert.deepEqual(f.calls, ['install']);
});

test('unknown inventory does not report removed or trust an old installation claim', async (t) => {
  const f = setup(t);
  f.setRow({ ...f.getRow(), state: 'applied' });
  f.setActual({ state: 'unknown' });
  await f.service.reconcile({ changed: true });
  const value = await f.service.list();
  assert.equal(value.items[0].pluginObservation.state, 'unknown');
  assert.equal(value.items[0].state, 'applied');
  assert.equal(
    f.requests.some((r) => r.path.endsWith('installation-reports')),
    false,
  );
  assert.deepEqual(f.calls, []);
});

test('a natively removed plugin can reinstall the same admitted release', async (t) => {
  const f = setup(t);
  const installed = await f.service.apply(f.input);
  assert.equal(installed.installation.state, 'applied');
  f.setActual({ state: 'not_installed', installed: false });
  await f.service.reconcile({ changed: true });
  const {
    items: [removed],
  } = await f.service.list();
  assert.equal(removed.state, 'removed');
  assert.equal(f.getRow().report.state, 'removed');
  const reinstalled = await f.service.apply({
    ...f.input,
    key: 'explicit-reinstall',
    revision: removed.installationRevision,
  });
  assert.equal(reinstalled.installation.state, 'applied');
  assert.deepEqual(f.calls, ['install', 'install']);
});

test('cloud policy and revoked selection never disable or remove native plugins', async (t) => {
  const f = setup(t, { allowPersonalPlugins: false });
  f.setActual({
    installed: true,
    enabled: false,
    active: false,
    version: '1.0.0',
  });
  f.resource.desiredState = 'REMOVED';
  f.resource.enabled = false;
  await f.service.reconcile({ changed: true });
  const value = await f.service.list();
  assert.equal(value.items[0].state, 'disabled');
  assert.deepEqual(value.blockedPersonalPlugins, []);
  assert.deepEqual(f.calls, []);
});

test('plugin lifecycle actions are refused before cloud selection', async (t) => {
  const f = setup(t);
  for (const action of ['enable', 'disable', 'remove'])
    await assert.rejects(f.service.apply({ ...f.input, action, revision: 1 }), {
      code: 'common.forbidden',
    });
  assert.equal(
    f.requests.some((r) => r.options.method === 'POST'),
    false,
  );
});

test('native adapter exposes inventory/observe/install and lets native installation choose activation', async () => {
  const calls = [];
  const host = resourceHost({
    get: () => ({
      listBundles: async () => [],
      installBundle: async (spec, options) => {
        calls.push({ spec, options });
        return { target: 'example', application: 'applied' };
      },
    }),
  });
  assert.deepEqual(Object.keys(host).sort(), [
    'enableManaged',
    'install',
    'invalidate',
    'list',
    'observe',
    'snapshot',
    'supportsAutoInstall',
  ]);
  await host.install(join(tmpdir(), 'example.tgz'), 'example');
  assert.equal(calls.length, 1);
  assert.equal(Object.hasOwn(calls[0].options, 'enabled'), false);
});

test('native adapter refuses replacement and treats observation failures as unknown', async () => {
  for (const rows of [
    [{ name: 'example', installed: true, enabled: false }],
    null,
  ]) {
    const host = resourceHost({
      get: () => ({
        listBundles: async () => rows,
        installBundle: async () => assert.fail('replacement forbidden'),
      }),
    });
    await assert.rejects(
      host.install(join(tmpdir(), 'example.tgz'), 'example'),
      {
        code: 'resource.state_conflict',
      },
    );
  }
  const host = resourceHost({
    get: () => ({
      listBundles: async () => {
        throw new Error('offline');
      },
    }),
  });
  assert.deepEqual(await host.observe('example'), { state: 'unknown' });
});

test('native plugin inventory failure is unknown, not absent', async () => {
  const host = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: true,
          enabled: true,
          rows: [{ entryId: 'x' }],
        },
      ],
      listPlugins: async () => {
        throw new Error('failed');
      },
    }),
  });
  assert.deepEqual(await host.observe('example'), { state: 'unknown' });
});

for (const observation of [
  { state: 'installed' },
  { state: 'not_installed' },
  undefined,
  {},
  { installed: true },
  { installed: true, enabled: true, active: true, version: '9.0.0' },
])
  test(
    'incomplete or different-version observation never claims current selection applied: ' +
      JSON.stringify(observation),
    async (t) => {
      const f = setup(t);
      f.setActual(observation);
      await f.service.reconcile({ changed: true });
      assert.equal(
        f.requests.some((r) => r.path.endsWith('installation-reports')),
        false,
      );
      assert.deepEqual(f.calls, []);
    },
  );

function standaloneDesktop(t) {
  const version = process.env.AURIGA_DESKTOP_DSH_VERSION;
  delete process.env.AURIGA_DESKTOP_DSH_VERSION;
  t.after(() => {
    if (version !== undefined) process.env.AURIGA_DESKTOP_DSH_VERSION = version;
  });
}

test('standalone desktop rejects expired release envelope and empty trust roots without launcher metadata', async (t) => {
  standaloneDesktop(t);
  const f = setup(t, { nowMillis: Date.now() - 48 * 3600 * 1000 });
  const service = catalogService({
    ...f,
    roots: async () => ({ releaseKeys: new Map(), revocationKeys: new Map() }),
    privateSkills: {},
    host: {},
    pluginHost: f.pluginHost,
  });
  const result = await service.apply(f.input);
  assert.ok(result.installation.pluginFailure);
  assert.equal(result.installation.state, 'failed');
  assert.deepEqual(f.calls, []);
});

test('cloud catalog session keeps its host trust path without desktop trust roots', async (t) => {
  const f = setup(t);
  f.runtime.catalogSession = { ownerId: f.who.ownerId };
  const service = catalogService({
    ...f,
    host: {},
    privateSkills: {},
    roots: async () => assert.fail('desktop roots unavailable on cloud'),
  });
  const result = await service.apply(f.input);
  assert.equal(result.installation.state, 'applied');
  assert.deepEqual(f.calls, ['install']);
});

test('native install failure is surfaced and list never retries', async (t) => {
  const f = setup(t);
  f.pluginHost.install = async () => {
    f.calls.push('install');
    throw Object.assign(new Error('native failure'), {
      code: 'resource.apply_failed',
    });
  };
  await assert.rejects(f.service.apply(f.input), {
    code: 'resource.apply_failed',
  });
  await f.service.list();
  assert.deepEqual(f.calls, ['install']);
});

test('explicit plugin install is not blocked by inherited Guardian high water', async (t) => {
  const f = setup(t, { releaseSequence: 2 });
  f.allow();
  const result = await f.service.apply(f.input);
  assert.equal(result.installation.pluginFailure, undefined);
  assert.equal(result.installation.state, 'applied');
  assert.deepEqual(f.calls, ['install']);
});

test('failed explicit install leaves release high water uncommitted', async (t) => {
  const f = setup(t, { releaseSequence: 2 });
  f.pluginHost.install = async () => {
    throw Object.assign(new Error('native install failed'), {
      code: 'resource.apply_failed',
    });
  };
  await assert.rejects(f.service.apply(f.input), {
    code: 'resource.apply_failed',
  });
  const persisted = JSON.parse(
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
      'utf8',
    ),
  );
  assert.deepEqual(persisted.watermarks.entries, []);
});

test('restart-required native outcome does not trigger follow-up enable or reinstall', async (t) => {
  const f = setup(t);
  f.pluginHost.install = async () => {
    f.calls.push('install');
    f.setActual({ state: 'unknown' });
    return { restartRequired: true };
  };
  const result = await f.service.apply(f.input);
  assert.equal(result.installation.state, 'pending_restart');
  await f.service.list();
  assert.deepEqual(f.calls, ['install']);
});

test('plugin observation works without storage but explicit install fails closed', async (t) => {
  const f = setup(t);
  const service = catalogService({
    ...f,
    home: undefined,
    desktop: undefined,
    privateSkills: {},
    host: {},
    pluginHost: f.pluginHost,
  });
  await service.reconcile({ changed: true });
  assert.equal(
    (await service.list()).items[0].pluginObservation.state,
    'not_installed',
  );
  await assert.rejects(service.apply(f.input), {
    code: 'resource.storage_unavailable',
  });
  assert.deepEqual(f.calls, []);
});

for (const restartRequired of [false, true])
  test(`standalone desktop persists release 2 and refuses installing release 1 (restart=${restartRequired})`, async (t) => {
    standaloneDesktop(t);
    const keys = {
      release: generateKeyPairSync('ed25519'),
      revocation: generateKeyPairSync('ed25519'),
    };
    const f = setup(t, { ...keys, releaseSequence: 2 });
    if (restartRequired)
      f.pluginHost.install = async () => {
        f.calls.push('install');
        return { restartRequired: true };
      };
    await f.service.apply(f.input);
    const persisted = JSON.parse(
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
        'utf8',
      ),
    );
    assert.equal(persisted.watermarks.entries[0].releaseSequence, 2);
    const lower = setup(t, { ...keys, home: f.home, releaseSequence: 1 });
    const result = await lower.service.apply(lower.input);
    assert.ok(result.installation.pluginFailure);
    assert.equal(result.installation.state, 'failed');
    assert.deepEqual(lower.calls, []);
  });

test('native restart-required is retained even when native inventory has not appeared yet', async (t) => {
  const f = setup(t);
  f.pluginHost.install = async () => ({ restartRequired: true });
  const result = await f.service.apply(f.input);
  assert.equal(result.installation.state, 'pending_restart');
  assert.equal(result.installation.nativeRestartRequired, true);
  assert.equal(result.installation.pluginObservation.state, 'not_installed');
});

test('plugin ledger list returns while native reconciliation is still pending', async (t) => {
  const f = catalogFixture(t, undefined, { kind: 'plugin', desktop: false });
  let release;
  let entered;
  const waiting = new Promise((resolve) => {
    entered = resolve;
  });
  const service = catalogService({
    ...f,
    home: undefined,
    privateSkills: {},
    host: {},
    pluginHost: {
      observe: async () => {
        if (release) return { state: 'unknown' };
        entered();
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    },
  });
  const listing = service.list();
  try {
    await waiting;
    const winner = await Promise.race([
      listing.then(() => 'list'),
      setImmediate('native-blocked'),
    ]);
    assert.equal(winner, 'list');
  } finally {
    release?.({ state: 'unknown' });
    await listing;
    await service.reconcile({ changed: true });
  }
});

for (const keepIdentity of [true, false])
  test(
    keepIdentity
      ? 'background reporting converges after native removal overtakes an in-flight report'
      : 'an invalidated background report cannot reconcile after identity closes',
    async (t) => {
      const f = catalogFixture(t, undefined, {
        kind: 'plugin',
        desktop: false,
      });
      // The pre-dispatch ledger already said removed. Reusing that snapshot
      // would suppress the correction after the delayed applied report lands.
      f.setRow({ ...f.getRow(), state: 'removed' });
      const outbound = Promise.withResolvers();
      const release = Promise.withResolvers();
      const reconciled = Promise.withResolvers();
      const reports = [];
      let installed = true;
      let ledgerReads = 0;
      const service = catalogService({
        ...f,
        home: undefined,
        privateSkills: {},
        host: {},
        pluginHost: {
          observe: async () =>
            installed
              ? {
                  state: 'installed',
                  installed: true,
                  enabled: true,
                  active: true,
                  version: f.manifest.version,
                }
              : { state: 'not_installed', installed: false },
        },
        fetchImpl: async (url, init) => {
          if (url.pathname.endsWith('/member/installations')) ledgerReads++;
          if (!url.pathname.endsWith('/installation-reports'))
            return f.fetchImpl(url, init);
          const { state } = JSON.parse(init.body);
          reports.push(state);
          if (state === 'applied') {
            outbound.resolve();
            await release.promise;
          }
          const response = await f.fetchImpl(url, init);
          if (state === 'removed') reconciled.resolve();
          return response;
        },
      });
      try {
        await service.list();
        assert.equal(
          await Promise.race([
            outbound.promise.then(() => true),
            setImmediate(false),
          ]),
          true,
        );
        installed = false;
        service.invalidatePluginSync();
        if (!keepIdentity) f.setCurrent(undefined);
        release.resolve();
        assert.equal(
          await Promise.race([
            reconciled.promise.then(() => true),
            setImmediate(false),
          ]),
          keepIdentity,
        );
        assert.deepEqual(
          reports,
          keepIdentity ? ['applied', 'removed'] : ['applied'],
        );
        assert.equal(f.getRow().state, keepIdentity ? 'removed' : 'applied');
        assert.equal(ledgerReads, keepIdentity ? 2 : 1);
      } finally {
        release.resolve();
      }
    },
  );
