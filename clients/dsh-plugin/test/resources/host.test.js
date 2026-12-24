import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import {
  marketTarballRoot,
  marketTarballSource,
  resourceHost,
} from '../../src/resources/host.js';
import { matchesPluginRelease } from '../../src/resources/plugin-release-gate.js';
const file = join(tmpdir(), 'verified.tgz');

test('list skips path-traversal module names instead of inventing packages', async () => {
  const host = resourceHost({
    get: () => ({
      listBundles: async () => [],
      listPlugins: async () => [
        {
          entryId: 'traversal',
          moduleName: 'not-a-package/../prettier/bin/prettier.cjs',
          enabled: true,
        },
        {
          entryId: 'relative',
          moduleName: './local-plugin.js',
          enabled: true,
        },
        {
          entryId: 'dotdot',
          moduleName: '../outside/plugin.js',
          enabled: false,
        },
        {
          entryId: 'manual',
          moduleName: '@third-party/manual/plugin',
          enabled: false,
        },
        {
          entryId: 'subpath',
          moduleName: 'prettier/bin/prettier.cjs',
          enabled: true,
        },
      ],
    }),
  });
  assert.deepEqual(await host.list(), [
    { name: '@third-party/manual', enabled: false },
    { name: 'prettier', enabled: true },
  ]);
});

test('core install and managed enable refuse before accessing manager', async () => {
  const host = resourceHost({
    get: () => assert.fail('must not access profile'),
  });
  await assert.rejects(host.install(file, 'auriga-dsh'), {
    code: 'resource.apply_failed',
  });
  await assert.rejects(
    host.enableManaged('auriga-dsh', '1.0.0', '', () => {}),
    {
      code: 'resource.state_conflict',
    },
  );
  assert.deepEqual(Object.keys(host).sort(), [
    'enableManaged',
    'install',
    'invalidate',
    'list',
    'observe',
    'snapshot',
    'supportsAutoInstall',
  ]);
});

test('native applied and restart-required outcomes are returned without activation writes', async () => {
  for (const application of ['applied', 'restart-required']) {
    const calls = [];
    const host = resourceHost({
      get: () => ({
        listBundles: async () => [],
        installBundle: async (spec, options) => {
          calls.push({ spec, options });
          return { target: 'example', application };
        },
      }),
    });
    assert.deepEqual(await host.install(file, 'example'), {
      restartRequired: application === 'restart-required',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].spec, 'file:' + file);
    assert.equal(Object.hasOwn(calls[0].options, 'enabled'), false);
    assert.deepEqual(calls[0].options.approvedBuilds, []);
  }
});

test('existing native or installation-provided bundle cannot be replaced', async () => {
  for (const installed of [true, false]) {
    const host = resourceHost({
      get: () => ({
        listBundles: async () => [{ name: 'example', installed }],
        installBundle: async () => assert.fail('replacement forbidden'),
      }),
    });
    await assert.rejects(host.install(file, 'example'), {
      code: 'resource.state_conflict',
    });
  }
});

test('shipped bundle is installed fact despite absent profile dependency; offered missing bundle allows install', async () => {
  const shipped = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: false,
          availability: 'installation',
          enabled: false,
          version: '1.0.0',
        },
      ],
    }),
  });
  assert.equal((await shipped.observe('example')).installed, true);
  assert.deepEqual(await shipped.list(), [
    { name: 'example', version: '1.0.0', enabled: false },
  ]);
  await assert.rejects(shipped.install(file, 'example'), {
    code: 'resource.state_conflict',
  });
  let installs = 0;
  const offered = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: false,
          availability: 'missing',
          enabled: false,
        },
      ],
      installBundle: async () => {
        installs++;
        return { target: 'example', application: 'applied' };
      },
    }),
  });
  await offered.install(file, 'example');
  assert.equal(installs, 1);
});

test('profile residue is not installed inventory, even if the old bundle still has entries', async () => {
  const host = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: false,
          availability: 'profile',
          enabled: false,
          rows: [{ entryId: 'stale' }],
        },
      ],
      listPlugins: async () => [
        {
          entryId: 'stale',
          moduleName: 'example',
          enabled: false,
        },
      ],
    }),
  });
  assert.deepEqual(await host.list(), []);
  assert.deepEqual((await host.snapshot()).unknownPlugins, ['example']);
  assert.deepEqual(await host.observe('example'), { state: 'unknown' });
});

test('market sources accept temporary-root aliases without treating arbitrary local files as receipts', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'auriga-source-'));
  const real = join(fixture, 'Runner Account');
  const alias = join(fixture, 'RUNNER~1');
  const outside = join(fixture, 'outside');
  for (const root of [real, outside]) mkdirSync(root);
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
  if (!existsSync(alias)) symlinkSync(real, alias, directoryLink);
  symlinkSync(outside, join(real, 'auriga-plugin-escape'), directoryLink);
  symlinkSync(
    join(fixture, 'missing'),
    join(real, 'auriga-plugin-dangle'),
    directoryLink,
  );
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) {
    const previous = process.env[key];
    process.env[key] = alias;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const from = (root, folder = 'auriga-plugin-AbCd03', ...tail) =>
    'file:' + join(root, folder, 'payload.tgz', ...tail);
  const canonical = marketTarballSource(from(marketTarballRoot()));
  const filename = join('auriga-plugin-AbCd03', 'payload.tgz');
  // Keep the raw segments so path.join cannot erase the test input.
  const traversal =
    'file:' + [alias, 'auriga-plugin-escape', '..', filename].join(sep);
  const dot = 'file:' + [alias, '.', filename].join(sep);
  assert.ok(canonical);
  assert.equal(marketTarballSource(from(alias)), canonical);
  assert.equal(marketTarballSource(from(real)), canonical);
  if (process.platform === 'win32')
    assert.equal(
      marketTarballSource('file:' + from(alias).slice(5).toUpperCase()),
      canonical,
    );
  for (const invalid of [
    traversal,
    dot,
    from(outside),
    from(real, 'auriga-plugin-short'),
    from(real, 'auriga-plugin-escape'),
    from(real, 'auriga-plugin-dangle'),
    from(real, undefined, 'nested'),
    'file:' + join(real, 'auriga-plugin-AbCd03', 'other.tgz'),
  ])
    assert.equal(marketTarballSource(invalid), undefined);

  // The saved source uses the old root alias, and its download no longer
  // exists when the next host starts with the physical temporary directory.
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) process.env[key] = real;
  assert.equal(marketTarballSource(from(alias)), canonical);
  const release = { name: 'example', version: '1.0.0', source: from(alias) };
  const actual = {
    ...release,
    state: 'installed',
    installed: true,
    enabled: true,
    owned: true,
    source: from(real),
  };
  assert.equal(matchesPluginRelease(release, actual), true);
  assert.equal(
    matchesPluginRelease({ ...release, source: traversal }, actual),
    false,
  );
  assert.equal(
    matchesPluginRelease(
      { ...release, source: from(real, 'auriga-plugin-dangle') },
      actual,
    ),
    false,
  );
});

test('apply_failed host capability errors and native error arrays preserve concrete detail', async () => {
  const { diagnoseResource, nativePluginFailure } =
    await import('../../src/resources/diagnostics.js');
  const host = resourceHost({});
  await assert.rejects(
    () => host.install('relative.tgz', 'bad name'),
    (error) => {
      const diag = diagnoseResource(error, 'host', () => {});
      assert.equal(diag.body.reason, 'apply_failed');
      assert.match(diag.body.detail ?? '', /Invalid plugin install target/);
      return true;
    },
  );
  const err = nativePluginFailure(
    {
      target: '@example/demo',
      application: 'failed',
      errors: [{ message: 'schema mismatch in tool config' }],
    },
    'install',
  );
  assert.match(err.detail ?? '', /schema mismatch in tool config/);
});
