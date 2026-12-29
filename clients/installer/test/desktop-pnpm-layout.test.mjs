import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  desktopPnpmLayout,
  hasLegacyDesktopCore,
  isMarketTarballSpec,
  pruneLegacyCoreLock,
  resolveDesktopPnpmArgs,
} from '../runtime/desktop-pnpm-layout.mjs';

function fixture(t) {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-pnpm-layout-')),
  );
  // Only this newly allocated fixture is ever removed, never a Desktop profile.
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
}

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('only an owned legacy seed is a candidate for retirement', (t) => {
  const root = fixture(t);
  const marker = join(root, '.auriga-desktop');
  const name = 'auriga-dsh';
  const seed = {
    name: 'auriga-desktop-profile',
    private: true,
    dependencies: { [name]: 'file:./.auriga/auriga-dsh.tgz' },
  };
  const matches = (overrides = {}) =>
    hasLegacyDesktopCore(root, { ...seed, ...overrides });
  assert.equal(matches(), false);
  put(marker, 'Different user profile\n');
  assert.equal(matches(), false);
  put(marker, 'Auriga Desktop profile\n');
  assert.equal(matches(), true);
  for (const other of [
    { name: 'personal' },
    { private: false },
    { dependencies: {} },
    { dependencies: { [name]: 'file:./other.tgz' } },
    { dependencies: { [name]: '1.0.0' } },
    { devDependencies: { [name]: '1.0.0' } },
    { peerDependencies: { [name]: '1.0.0' } },
    { optionalDependencies: { [name]: '1.0.0' } },
  ])
    assert.equal(matches(other), false);
});

test('legacy locks require known v9 graph shapes and matching declarations', () => {
  const specifier = 'file:./.auriga/auriga-dsh.tgz';
  const version = 'file:.auriga/auriga-dsh.tgz';
  const key = 'auriga-dsh@' + version;
  const seed = { dependencies: { 'auriga-dsh': specifier } };
  const importer = { dependencies: { 'auriga-dsh': { specifier, version } } };
  const lock = {
    lockfileVersion: '9.0',
    settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
    importers: { '.': importer },
    packages: { [key]: { resolution: { tarball: version } } },
    snapshots: { [key]: {} },
  };
  assert.ok(pruneLegacyCoreLock(seed, lock));
  for (const extra of [
    { dependencies: { ...seed.dependencies, user: '1.0.0' } },
    { optionalDependencies: { other: '2' } },
    { devDependencies: { other: '3' } },
    { peerDependencies: { other: '4' } },
    { pnpm: { overrides: { other: '1' } } },
    { workspaces: ['sub'] },
  ])
    assert.ok(!pruneLegacyCoreLock({ ...seed, ...extra }, lock));
  for (const other of [
    null,
    {},
    { ...lock, lockfileVersion: '6.0' },
    { ...lock, overrides: { unrelated: '1' } },
    { ...lock, snapshots: {} },
    { ...lock, snapshots: { [key]: 'invalid' } },
    { ...lock, snapshots: { [key]: [] } },
    { ...lock, packages: {} },
    { ...lock, importers: { '.': importer, sub: {} } },
    {
      ...lock,
      importers: { '.': { ...importer, devDependencies: { user: {} } } },
    },
    {
      ...lock,
      importers: {
        '.': { dependencies: { ...importer.dependencies, user: {} } },
      },
    },
    {
      ...lock,
      importers: {
        '.': { dependencies: { 'auriga-dsh': { specifier, version: '1' } } },
      },
    },
  ])
    assert.ok(!pruneLegacyCoreLock(seed, other));
});

test('pruning follows both dependency trees and keeps shared pins and cycles', () => {
  const specifier = 'file:./.auriga/auriga-dsh.tgz';
  const version = 'file:.auriga/auriga-dsh.tgz';
  const core = 'auriga-dsh@' + version;
  const manifest = {
    dependencies: { 'auriga-dsh': specifier, first: '^1', second: '2' },
  };
  const dependencies = {
    'auriga-dsh': { specifier, version },
    first: { specifier: '^1', version: '1.0.1' },
    second: { specifier: '2', version: '2.0.0' },
  };
  const snapshots = {
    [core]: { dependencies: { obsolete: '1', shared: '2' } },
    'obsolete@1': { dependencies: { '@lab/common': '3' } },
    'first@1.0.1': { dependencies: { shared: '2' } },
    'second@2.0.0': { optionalDependencies: { shared: '2' } },
    'shared@2': { dependencies: { '@lab/common': '3' } },
    '@lab/common@3': { dependencies: { shared: '2' } },
  };
  const packages = Object.fromEntries(
    Object.keys(snapshots).map((id) => [
      id,
      {
        resolution:
          id === core ? { tarball: version } : { integrity: 'pin-' + id },
      },
    ]),
  );
  const lock = {
    lockfileVersion: '9.0',
    importers: { '.': { dependencies } },
    packages,
    snapshots,
  };
  const original = structuredClone(lock);
  const next = pruneLegacyCoreLock(manifest, lock);
  assert.deepEqual(lock, original);
  assert.deepEqual(next.importers['.'].dependencies, {
    first: dependencies.first,
    second: dependencies.second,
  });
  for (const table of ['packages', 'snapshots']) {
    const retained = { ...lock[table] };
    delete retained[core];
    delete retained['obsolete@1'];
    assert.deepEqual(next[table], retained);
  }
  for (const extra of [
    { 'orphan@1': {} },
    { 'first@1.0.1': { dependencies: { shared: 'missing' } } },
    { 'second@2.0.0': { dependencies: { 'auriga-dsh': version } } },
    { 'second@2.0.0': { dependencies: { shared: '2(peer@1)' } } },
    { 'shared@2': { unknownEdges: { child: '3' } } },
    { 'shared@2': { optionalDependencies: [] } },
  ])
    assert.equal(
      pruneLegacyCoreLock(manifest, {
        ...lock,
        snapshots: { ...snapshots, ...extra },
      }),
      undefined,
    );
});

test('desktop pnpm layout uses command-independent pnpmfile config syntax', (t) => {
  const root = fixture(t);
  const profile = join(root, 'profile');
  const layout = desktopPnpmLayout(profile, join(root, 'store'));
  assert.ok(layout.includes('--config.ignore-pnpmfile=true'));
  assert.ok(!layout.includes('--ignore-pnpmfile'));
  assert.ok(layout.includes('--config.auto-install-peers=false'));
  assert.ok(layout.includes('--config.strict-peer-dependencies=false'));
  assert.ok(layout.includes('--config.node-linker=isolated'));
  assert.ok(layout.includes('--config.enable-global-virtual-store=false'));
  assert.ok(
    layout.includes(
      '--config.virtual-store-dir=' + join(profile, 'node_modules/.pnpm'),
    ),
  );
});

test('resolveDesktopPnpmArgs enforces offline mode only for verified market tarballs', (t) => {
  const root = fixture(t);
  const tgz = join(root, 'auriga-plugin-Ab12Cd', 'payload.tgz');
  put(tgz, 'placeholder');

  assert.equal(isMarketTarballSpec('file:' + tgz, root), true);
  assert.equal(
    isMarketTarballSpec('file:' + join(root, 'other/payload.tgz'), root),
    false,
  );
  assert.equal(isMarketTarballSpec('dsh-context', root), false);

  const market = resolveDesktopPnpmArgs(
    ['add', 'file:' + tgz, '--registry=https://artnj.example.internal/npm/'],
    { tmpRoot: root },
  );
  assert.equal(market.marketOffline, true);
  assert.deepEqual(market.args, [
    'add',
    'file:' + tgz,
    '--config.offline=true',
    '--config.ignore-scripts=true',
  ]);

  const marketSplitFlag = resolveDesktopPnpmArgs(
    ['add', '--registry', 'https://artnj.example.internal/npm/', 'file:' + tgz],
    { tmpRoot: root },
  );
  assert.equal(marketSplitFlag.marketOffline, true);
  assert.deepEqual(marketSplitFlag.args, [
    'add',
    'file:' + tgz,
    '--config.offline=true',
    '--config.ignore-scripts=true',
  ]);

  const registryPkg = resolveDesktopPnpmArgs(
    ['add', 'dsh-context', '--registry=https://registry.npmjs.org/'],
    { tmpRoot: root },
  );
  assert.equal(registryPkg.marketOffline, false);
  assert.deepEqual(registryPkg.args, [
    'add',
    'dsh-context',
    '--registry=https://registry.npmjs.org/',
  ]);

  const multiTarget = resolveDesktopPnpmArgs(
    ['add', 'file:' + tgz, 'other-pkg'],
    { tmpRoot: root },
  );
  assert.equal(multiTarget.marketOffline, false);

  const remove = resolveDesktopPnpmArgs(['remove', 'dsh-context'], {
    tmpRoot: root,
  });
  assert.equal(remove.marketOffline, false);
});

/** Build a minimal POSIX ustar .tgz in memory so tests need no external tar binary. */
function makeTgz(entries) {
  const blocks = [];
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(
      data.length.toString(8).padStart(11, '0') + '\0',
      124,
      12,
      'ascii',
    );
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // '0' regular file
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(header, data);
    const rem = data.length % 512;
    if (rem) blocks.push(Buffer.alloc(512 - rem, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

// Opt in with actual bundled executables, not a fake pnpm or a --help probe:
// AURIGA_TEST_PNPM_CLI=<release>/tools/pnpm/node_modules/pnpm/bin/pnpm.cjs
// AURIGA_TEST_NODE=<release>/upstream/node/node.exe (defaults to process.execPath)
// CI sets INSTALLER_STAGE after building the Windows package. Missing files
// there must fail the package check instead of silently skipping these tests.
const staged =
  process.env.INSTALLER_STAGE && join(process.env.INSTALLER_STAGE, 'payload');
const pnpmCli = staged
  ? join(staged, 'tools/pnpm/node_modules/pnpm/bin/pnpm.cjs')
  : process.env.AURIGA_TEST_PNPM_CLI;
const node = staged
  ? join(staged, 'upstream/node/node.exe')
  : process.env.AURIGA_TEST_NODE || process.execPath;

// Do not inherit user package-manager settings, auth, hooks or Node preload.
function pnpmTestEnv(home) {
  put(join(home, '.npmrc'), '');
  put(join(home, 'global.npmrc'), '');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(?:npm_config_|pnpm_|node_options$|node_path$|corepack_)/i.test(key),
    ),
  );
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    PNPM_HOME: join(home, 'pnpm'),
    npm_config_userconfig: join(home, '.npmrc'),
    npm_config_globalconfig: join(home, 'global.npmrc'),
    // Unreachable blackhole registry: any metadata fetch must fail immediately.
    npm_config_registry: 'http://127.0.0.1:1/',
    npm_config_fetch_retries: '0',
    npm_config_update_notifier: 'false',
    CI: 'true',
    PATH:
      dirname(node) +
      (process.platform === 'win32' ? ';' : ':') +
      (process.env.PATH || ''),
  });
  return env;
}

function marketFixture(t) {
  const root = fixture(t);
  const profile = join(root, 'profiles/auriga');
  const home = join(root, 'home');
  const manifest = join(profile, 'package.json');
  const modules = join(profile, 'node_modules');
  const lock = join(profile, 'pnpm-lock.yaml');
  const oldCore = join(profile, '.auriga/auriga-dsh.tgz');
  const seed = {
    name: 'auriga-desktop-profile',
    private: true,
    dependencies: {
      'auriga-dsh': 'file:./.auriga/auriga-dsh.tgz',
    },
    dsh: { profile: { bundles: ['auriga-dsh'] } },
  };

  put(join(profile, '.auriga-desktop'), 'Auriga Desktop profile\n');
  put(join(profile, '.pnpmfile.cjs'), 'throw new Error("unexpected hook")');
  const tgz = (name, extra = {}) =>
    makeTgz({
      'package/package.json': JSON.stringify({
        name,
        version: '1.0.0',
        ...extra,
      }),
    });
  const archived = tgz('auriga-dsh', {
    dependencies: { 'uncached-legacy-fixture': '1.0.0' },
  });
  put(oldCore, archived);

  // Run the source wrapper against the real release CLI. Never start a desktop.
  const runtime = join(root, 'auriga/runtime');
  cpSync(new URL('../runtime/', import.meta.url), runtime, { recursive: true });
  put(
    join(root, 'manifest.json'),
    JSON.stringify({ plugin: { scope: 'installation' } }),
  );
  put(
    join(root, 'tools/pnpm/node_modules/pnpm/bin/pnpm.cjs'),
    'require(' + JSON.stringify(resolve(pnpmCli)) + ');',
  );
  const env = pnpmTestEnv(home);
  Object.assign(env, { TEMP: root, TMP: root, TMPDIR: root });

  const wrapper = join(runtime, 'desktop-pnpm.mjs');
  return {
    root,
    profile,
    manifest,
    modules,
    lock,
    oldCore,
    seed,
    tgz,
    archived,
    wrapper,
    env,
  };
}

const releaseTest = {
  skip: !pnpmCli && 'set AURIGA_TEST_PNPM_CLI to run bundled pnpm',
  timeout: 120000,
};

for (const business of [false, true])
  test(
    'the bundled manager restores both files and installs offline with a ' +
      (business ? 'mixed' : 'core-only') +
      ' lock',
    releaseTest,
    async (t) => {
      const {
        root,
        profile,
        manifest,
        modules,
        lock,
        oldCore,
        seed,
        archived,
        wrapper,
        env,
      } = marketFixture(t);
      const release = resolve(dirname(pnpmCli), '../../../../..');
      const installAnchor = join(release, 'upstream/app/package.json');
      const fromRelease = createRequire(installAnchor);
      const load = (name) => import(pathToFileURL(fromRelease.resolve(name)));
      const { Context } = await load('@deepseek-ai/cordis');
      const { PluginManager } = await load('@deepseek-ai/dsh-plugin-manager');
      const yaml = fromRelease('yaml');
      put(
        join(root, 'upstream/app/node_modules/yaml/index.js'),
        'module.exports = require(' +
          JSON.stringify(fromRelease.resolve('yaml')) +
          ');',
      );
      const version = 'file:.auriga/auriga-dsh.tgz';
      const key = 'auriga-dsh@' + version;
      const digest = (data) =>
        'sha512-' + createHash('sha512').update(data).digest('base64');
      const dep = 'uncached-legacy-fixture@1.0.0';
      const saved = {
        lockfileVersion: '9.0',
        settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
        importers: {
          '.': {
            dependencies: {
              'auriga-dsh': {
                specifier: seed.dependencies['auriga-dsh'],
                version,
              },
            },
          },
        },
        packages: {
          [key]: {
            resolution: { integrity: digest(archived), tarball: version },
            version: '1.0.0',
          },
          [dep]: { resolution: { integrity: digest('unused fixture') } },
        },
        snapshots: {
          [key]: { dependencies: { 'uncached-legacy-fixture': '1.0.0' } },
          [dep]: {},
        },
      };
      const name = 'local-fixture';
      const local = 'file:local.tgz';
      const id = name + '@' + local;
      if (business) {
        const bytes = makeTgz({
          'package/package.json': JSON.stringify({ name, version: '1.0.0' }),
        });
        put(join(profile, 'local.tgz'), bytes);
        const specifier = 'file:./local.tgz';
        seed.dependencies[name] = specifier;
        seed.dsh.profile.bundles.push(name);
        saved.importers['.'].dependencies[name] = { specifier, version: local };
        saved.packages[id] = {
          resolution: { integrity: digest(bytes), tarball: local },
          version: '1.0.0',
        };
        saved.snapshots[id] = {};
      }
      const original = JSON.stringify(seed, null, 2) + '\n';
      const pinned = yaml.stringify(saved);
      put(manifest, original);
      put(lock, pinned);
      const patchPath = join(profile, 'cordis.patch.yml');
      put(patchPath, '[]\n');
      const ctx = new Context();
      ctx.provide('loader', { entries: () => [] });
      ctx.provide('profileContext', {
        name: 'auriga',
        dir: profile,
        home: root,
        cwd: profile,
        installAnchor,
        startedBundles: [],
        patchPath,
        overlayPaths: [],
        packageManager: { command: node, args: [wrapper, root], env },
      });
      const fiber = await ctx.plugin(PluginManager, {
        registry: 'http://127.0.0.1:1/',
        fallbackRegistries: [],
        outputBytes: 16384,
        lockWaitMs: 3000,
        inspectTimeoutMs: 15000,
        idleTimeoutMs: 30000,
      });
      t.after(() => fiber.dispose());
      const install = (id, payload) => {
        const target = join(root, 'auriga-plugin-' + id, 'payload.tgz');
        put(target, payload);
        return ctx.pluginManager.installBundle('file:' + target, {
          approvedBuilds: [],
          enabled: false,
        });
      };
      const bundle = (name) =>
        makeTgz({
          'package/package.json': JSON.stringify({
            name,
            version: '1.0.0',
            dsh: { bundle: { patch: 'cordis.patch.yml' } },
          }),
          'package/cordis.patch.yml': '[]\n',
        });
      const restored = () => {
        assert.equal(readFileSync(manifest, 'utf8'), original);
        assert.equal(readFileSync(lock, 'utf8'), pinned);
        assert.deepEqual(readFileSync(oldCore), archived);
      };
      if (!business) {
        // Another root might be a business package. Missing metadata must fail closed.
        const mixed = yaml.parse(pinned);
        mixed.importers['.'].dependencies['uncached-legacy-fixture'] = {
          specifier: '1.0.0',
          version: '1.0.0',
        };
        const mixedText = yaml.stringify(mixed);
        const user = JSON.stringify({
          ...seed,
          dependencies: {
            ...seed.dependencies,
            'uncached-legacy-fixture': '1.0.0',
          },
        });
        put(manifest, user);
        put(lock, mixedText);
        const refused = await install('Mixed1', bundle('market-fixture'));
        assert.equal(refused.application, 'failed');
        // The broker uses the public manager outcome and these standalone
        // lines to distinguish missing offline data from other failures.
        assert.equal(refused.error?.code, 'operation-error');
        assert.equal(refused.packageResult.kind, 'unknown');
        assert.notEqual(refused.packageResult.ok, true);
        assert.ok(
          Number.isInteger(refused.packageResult.exitCode) &&
            refused.packageResult.exitCode > 0,
        );
        assert.match(
          refused.packageResult.output,
          /^Auriga Desktop pnpm diagnostic: mode=market-offline(?: |$)/m,
        );
        assert.match(
          refused.packageResult.output,
          /^[ \t]*\[ERR_PNPM_NO_OFFLINE_META\](?=\s|$)/m,
        );
        assert.equal(readFileSync(lock, 'utf8'), mixedText);
        assert.equal(readFileSync(manifest, 'utf8'), user);
        put(manifest, original);
        put(lock, pinned);
      }
      const bad = await install('Bad001', 'truncated');
      assert.equal(bad.application, 'failed');
      assert.match(bad.packageResult.output, /ERR_PNPM_TARBALL_EXTRACT/);
      restored();
      const reserved = await install('Bad002', bundle('auriga-dsh'));
      assert.equal(reserved.application, 'failed');
      assert.match(reserved.packageResult.output, /auriga-dsh is reserved/);
      assert.ok(!existsSync(join(modules, 'auriga-dsh')));
      restored();
      const ok = await install('Good01', bundle('market-fixture'));
      assert.equal(ok.packageResult.exitCode, 0, ok.packageResult.output);
      assert.equal(ok.target, 'market-fixture');
      if (business) {
        const after = yaml.parse(readFileSync(lock, 'utf8'));
        assert.deepEqual(
          after.importers['.'].dependencies[name],
          saved.importers['.'].dependencies[name],
        );
        assert.deepEqual(after.packages[id], saved.packages[id]);
        assert.deepEqual(after.snapshots[id], saved.snapshots[id]);
        assert.equal(
          json(manifest).dependencies[name],
          seed.dependencies[name],
        );
        assert.equal(
          json(join(modules, name, 'package.json')).version,
          '1.0.0',
        );
      }
      assert.equal(ok.application, 'restart-required');
      assert.equal(json(manifest).dependencies['auriga-dsh'], undefined);
      assert.deepEqual(json(manifest).dsh, seed.dsh);
      assert.doesNotMatch(
        readFileSync(lock, 'utf8'),
        /auriga-dsh|uncached-legacy/,
      );
      assert.deepEqual(readFileSync(oldCore), archived);
    },
  );

test(
  'market add on an upgraded profile works offline without the legacy core cache',
  releaseTest,
  (t) => {
    const {
      root,
      profile,
      manifest,
      modules,
      lock,
      oldCore,
      seed,
      tgz,
      archived,
      wrapper,
      env,
    } = marketFixture(t);
    seed.dependencies['local-fixture'] = 'file:./local.tgz';
    seed.dsh.profile.bundles.push('local-fixture');
    put(manifest, JSON.stringify(seed));
    put(join(profile, 'local.tgz'), tgz('local-fixture'));
    const target = join(root, 'auriga-plugin-Ab12Cd/payload.tgz');
    put(
      target,
      tgz('market-fixture', {
        scripts: { preinstall: 'node -e "process.exit(91)"' },
        peerDependencies: { '@deepseek-ai/dsh-session': '>=0.2.0-rc.2' },
      }),
    );
    const run = (...args) => {
      const result = spawnSync(node, [wrapper, root, ...args], {
        cwd: profile,
        env,
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      assert.ifError(result.error);
      return result;
    };
    const success = (...args) => {
      const r = run(...args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    };
    const releaseFile = join(root, 'manifest.json');
    const release = readFileSync(releaseFile);
    put(releaseFile, JSON.stringify({ plugin: { scope: 'profile' } }));
    const prior = run('add', 'file:' + target);
    assert.notEqual(prior.status, 0);
    assert.match(prior.stdout + prior.stderr, /ERR_PNPM_NO_OFFLINE_/);
    assert.deepEqual(json(manifest), seed);
    put(releaseFile, release);
    success('add', 'file:' + target);
    assert.equal(json(manifest).dependencies['auriga-dsh'], undefined);
    assert.deepEqual(json(manifest).dsh, seed.dsh);
    assert.deepEqual(readFileSync(oldCore), archived);
    assert.doesNotMatch(
      readFileSync(lock, 'utf8'),
      /auriga-dsh|uncached-legacy/,
    );
    assert.ok(!existsSync(join(modules, '@deepseek-ai/dsh-session')));
    success('install', '--offline', '--ignore-scripts', '--frozen-lockfile');
    for (const name of ['market-fixture', 'local-fixture']) {
      assert.equal(json(join(modules, name, 'package.json')).name, name);
    }
    success(
      'remove',
      'market-fixture',
      '--config.offline=true',
      '--config.ignore-scripts=true',
    );
    assert.ok(!existsSync(join(modules, 'market-fixture')));
    assert.ok(existsSync(join(modules, 'local-fixture')));
  },
);

test(
  'bundled pnpm really adds, offline-installs and removes in an isolated profile',
  releaseTest,
  (t) => {
    const root = fixture(t);
    const profile = join(root, 'profile');
    const store = join(root, 'store');
    const home = join(root, 'home');
    const modules = join(profile, 'node_modules');
    const dependency = 'auriga-layout-fixture';
    const projection = join(modules, dependency);
    const manifest = join(profile, 'package.json');
    const lockfile = join(profile, 'pnpm-lock.yaml');
    mkdirSync(home, { recursive: true });
    put(
      manifest,
      JSON.stringify({ name: 'auriga-layout-test', private: true }),
    );
    put(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - profile\n');
    // Trusted sentinel fixtures: neither pnpm hooks nor lifecycle scripts may run.
    put(
      join(profile, '.pnpmfile.cjs'),
      'throw new Error("pnpmfile must not execute");\n',
    );
    put(
      join(root, 'dependency/package.json'),
      JSON.stringify({
        name: dependency,
        version: '1.0.0',
        scripts: {
          preinstall: 'node -e "process.exit(91)"',
          postinstall: 'node -e "process.exit(92)"',
        },
      }),
    );
    put(join(root, 'dependency/index.js'), 'module.exports = 42;\n');

    const env = pnpmTestEnv(home);
    const run = (args) => {
      const result = spawnSync(node, [resolve(pnpmCli), ...args], {
        cwd: profile,
        env,
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      assert.ifError(result.error);
      assert.equal(
        result.status,
        0,
        `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
      );
      return result.stdout.trim();
    };
    t.diagnostic(`Node ${node}; pnpm ${run(['--version'])}`);
    const layout = desktopPnpmLayout(profile, store);
    const safe = ['--offline', '--ignore-scripts'];
    const assertInstalled = () => {
      assert.equal(json(join(projection, 'package.json')).name, dependency);
      const target = realpathSync(projection);
      const inside = relative(join(modules, '.pnpm'), target);
      assert.ok(
        inside && !inside.startsWith('..'),
        `not in local virtual store: ${target}`,
      );
      assert.ok(existsSync(join(modules, '.modules.yaml')));
      assert.ok(existsSync(lockfile));
      assert.ok(existsSync(store));
      assert.equal(existsSync(join(root, 'node_modules')), false);
      assert.equal(existsSync(join(root, 'pnpm-lock.yaml')), false);
    };

    // Same argument order as desktop-pnpm.mjs.
    run([...layout, 'add', 'file:../dependency', ...safe]);
    assert.equal(json(manifest).dependencies[dependency], 'file:../dependency');
    assertInstalled();
    assert.match(readFileSync(lockfile, 'utf8'), /auriga-layout-fixture/);
    t.diagnostic(
      'add: dependency manifest, lockfile and local .pnpm projection verified',
    );

    // Force actual rebuilding, not an already-up-to-date install. As in core.mjs,
    // install options precede the common layout options. All input is local.
    renameSync(modules, join(profile, 'previous-node_modules'));
    run([
      'install',
      ...safe,
      '--no-frozen-lockfile',
      ...desktopPnpmLayout(profile, store),
    ]);
    assertInstalled();
    t.diagnostic(
      'offline install: rebuilt absent node_modules in isolated layout',
    );

    // remove also requires config syntax for offline/script suppression in pnpm 11.
    run([
      ...desktopPnpmLayout(profile, store),
      'remove',
      dependency,
      '--config.offline=true',
      '--config.ignore-scripts=true',
    ]);
    assert.equal(json(manifest).dependencies?.[dependency], undefined);
    assert.equal(existsSync(projection), false);
    assert.doesNotMatch(
      readFileSync(lockfile, 'utf8'),
      /auriga-layout-fixture/,
    );
    t.diagnostic(
      'remove: dependency removed from manifest, lockfile and node_modules',
    );
  },
);

test(
  'bundled pnpm installs market tarball with host DSH peerDependencies without touching registry',
  releaseTest,
  (t) => {
    const root = fixture(t);
    const profile = join(root, 'profile');
    const store = join(root, 'store');
    const home = join(root, 'home');
    const modules = join(profile, 'node_modules');
    const manifest = join(profile, 'package.json');
    mkdirSync(home, { recursive: true });
    put(manifest, JSON.stringify({ name: 'auriga-peer-test', private: true }));

    const tgzPath = join(root, 'auriga-plugin-Ab12Cd', 'payload.tgz');
    put(
      tgzPath,
      makeTgz({
        'package/package.json': JSON.stringify({
          name: 'dsh-context-fixture',
          version: '0.92.0',
          main: 'index.js',
          dependencies: { 'bundled-zod': '1.0.0' },
          bundledDependencies: ['bundled-zod'],
          peerDependencies: {
            '@deepseek-ai/dsh-session': '>=0.2.0-rc.2',
          },
        }),
        'package/index.js': 'module.exports = require("bundled-zod");\n',
        'package/node_modules/bundled-zod/package.json': JSON.stringify({
          name: 'bundled-zod',
          version: '1.0.0',
          main: 'index.js',
        }),
        'package/node_modules/bundled-zod/index.js':
          'module.exports = { ok: true };\n',
      }),
    );

    const env = pnpmTestEnv(home);

    const layout = desktopPnpmLayout(profile, store);
    const { marketOffline, args } = resolveDesktopPnpmArgs(
      ['add', 'file:' + tgzPath, '--registry=http://127.0.0.1:1/'],
      { tmpRoot: root },
    );
    assert.equal(marketOffline, true);

    const result = spawnSync(node, [resolve(pnpmCli), ...layout, ...args], {
      cwd: profile,
      env,
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(
      result.status,
      0,
      `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
    );
    assert.equal(
      json(join(modules, 'dsh-context-fixture', 'package.json')).version,
      '0.92.0',
    );
    assert.equal(
      existsSync(
        join(
          modules,
          'dsh-context-fixture',
          'node_modules',
          'bundled-zod',
          'package.json',
        ),
      ),
      true,
    );
    // Host peer must never be fetched or installed into profile node_modules.
    assert.equal(
      existsSync(join(modules, '@deepseek-ai', 'dsh-session')),
      false,
    );

    // Non-market local tarball (without --offline) must also skip host peers
    // thanks to --config.auto-install-peers=false in desktopPnpmLayout.
    const localTgz = join(root, 'local-plugin.tgz');
    put(
      localTgz,
      makeTgz({
        'package/package.json': JSON.stringify({
          name: 'dsh-local-peer-fixture',
          version: '1.0.0',
          main: 'index.js',
          peerDependencies: {
            '@deepseek-ai/dsh-session': '>=0.2.0-rc.2',
          },
        }),
        'package/index.js': 'module.exports = {};\n',
      }),
    );
    const nonMarket = resolveDesktopPnpmArgs(['add', 'file:' + localTgz], {
      tmpRoot: root,
    });
    assert.equal(nonMarket.marketOffline, false);
    const localResult = spawnSync(
      node,
      [resolve(pnpmCli), ...layout, ...nonMarket.args],
      {
        cwd: profile,
        env,
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      },
    );
    assert.ifError(localResult.error);
    assert.equal(
      localResult.status,
      0,
      `${nonMarket.args.join(' ')}\n${localResult.stdout}\n${localResult.stderr}`,
    );
    assert.equal(
      existsSync(join(modules, 'dsh-local-peer-fixture', 'package.json')),
      true,
    );
    assert.equal(
      existsSync(join(modules, '@deepseek-ai', 'dsh-session')),
      false,
    );
  },
);
