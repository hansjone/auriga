import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  desktopPnpmLayout,
  isMarketTarballSpec,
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
const pnpmCli = process.env.AURIGA_TEST_PNPM_CLI;
const node = process.env.AURIGA_TEST_NODE || process.execPath;

test(
  'bundled pnpm really adds, offline-installs and removes in an isolated profile',
  {
    skip: !pnpmCli && 'set AURIGA_TEST_PNPM_CLI to run bundled pnpm',
    timeout: 120000,
  },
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
    put(join(home, '.npmrc'), '');
    put(join(home, 'global.npmrc'), '');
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

    // Do not inherit user package-manager settings, auth, hooks or Node preload.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(?:npm_config_|pnpm_|node_options$|node_path$|corepack_)/i.test(
            key,
          ),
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
      npm_config_registry: 'http://127.0.0.1:1/',
      npm_config_update_notifier: 'false',
      CI: 'true',
      PATH:
        dirname(node) +
        (process.platform === 'win32' ? ';' : ':') +
        (process.env.PATH || ''),
    });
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
  {
    skip: !pnpmCli && 'set AURIGA_TEST_PNPM_CLI to run bundled pnpm',
    timeout: 120000,
  },
  (t) => {
    const root = fixture(t);
    const profile = join(root, 'profile');
    const store = join(root, 'store');
    const home = join(root, 'home');
    const modules = join(profile, 'node_modules');
    const manifest = join(profile, 'package.json');
    mkdirSync(home, { recursive: true });
    put(manifest, JSON.stringify({ name: 'auriga-peer-test', private: true }));
    put(join(home, '.npmrc'), '');
    put(join(home, 'global.npmrc'), '');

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

    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(?:npm_config_|pnpm_|node_options$|node_path$|corepack_)/i.test(
            key,
          ),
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
