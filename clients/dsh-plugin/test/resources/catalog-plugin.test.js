import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('only explicit install downloads and installs; list and restart never repair user uninstall', async (t) => {
  const f = setup(t);
  await f.service.list();
  assert.deepEqual(f.calls, []);
  assert.equal(
    f.requests.some((r) => r.path.endsWith('/downloads')),
    false,
  );
  const result = await f.service.apply(f.input, true);
  assert.deepEqual(f.calls, ['install']);
  assert.equal(result.installation.state, 'applied');
  f.setActual({ state: 'not_installed', installed: false });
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
  const value = await f.service.list();
  assert.equal(value.items[0].pluginObservation.state, 'unknown');
  assert.equal(value.items[0].state, 'applied');
  assert.equal(
    f.requests.some((r) => r.path.endsWith('installation-reports')),
    false,
  );
  assert.deepEqual(f.calls, []);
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

test('native adapter exposes only observe/install and lets native installation choose activation', async () => {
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
  assert.deepEqual(Object.keys(host).sort(), ['install', 'observe']);
  await host.install('D:/example.tgz', 'example');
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
    await assert.rejects(host.install('D:/example.tgz', 'example'), {
      code: 'resource.state_conflict',
    });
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
      await f.service.list();
      assert.equal(
        f.requests.some((r) => r.path.endsWith('installation-reports')),
        false,
      );
      assert.deepEqual(f.calls, []);
    },
  );

test('invalid signature never reaches native install and polling never retries download', async (t) => {
  const f = setup(t);
  const service = catalogService({
    ...f,
    roots: async () => ({ releaseKeys: new Map(), revocationKeys: new Map() }),
    privateSkills: {},
    host: {},
    pluginHost: f.pluginHost,
  });
  const result = await service.apply(f.input);
  assert.ok(result.installation.pluginFailure);
  assert.deepEqual(f.calls, []);
  const count = f.requests.filter((r) => r.path.endsWith('/downloads')).length;
  await service.list();
  assert.equal(
    f.requests.filter((r) => r.path.endsWith('/downloads')).length,
    count,
  );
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

test('plugin observation and explicit install work without guardian storage', async (t) => {
  const f = setup(t);
  const service = catalogService({
    ...f,
    home: undefined,
    desktop: undefined,
    privateSkills: {},
    host: {},
    pluginHost: f.pluginHost,
  });
  assert.equal(
    (await service.list()).items[0].pluginObservation.state,
    'not_installed',
  );
  assert.equal((await service.apply(f.input)).installation.state, 'applied');
  assert.deepEqual(f.calls, ['install']);
});

test('native restart-required is retained even when native inventory has not appeared yet', async (t) => {
  const f = setup(t);
  f.pluginHost.install = async () => ({ restartRequired: true });
  const result = await f.service.apply(f.input);
  assert.equal(result.installation.state, 'pending_restart');
  assert.equal(result.installation.nativeRestartRequired, true);
  assert.equal(result.installation.pluginObservation.state, 'not_installed');
});
