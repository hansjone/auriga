import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { formatErrorChain } from '../runtime/update.mjs';
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, parse, resolve } from 'node:path';
import {
  CrashError,
  DESKTOP_DSH_PORT,
  defaultSmoke,
  desktopLaunchArgs,
  install,
  launchEnv,
  nodeBin,
  profileDir,
  readState,
  recover,
  rollback,
  uninstall,
} from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';
import {
  DESKTOP_CORE_DIR,
  verifyPackage,
  verifyPackageAsync,
} from '../runtime/verify.mjs';
import { classifyLaunchError } from '../runtime/launch-log.mjs';
import { createProxyConfigStore } from '../runtime/network-proxy.mjs';

const noSmoke = () => {};

test('desktop launch defaults DSH to the published port', () => {
  assert.equal(DESKTOP_DSH_PORT, 12721);
  assert.deepEqual(desktopLaunchArgs(['--no-open']), [
    '--no-open',
    '--port',
    '12721',
  ]);
  assert.deepEqual(desktopLaunchArgs(['--port', '3080', '--no-open']), [
    '--port',
    '3080',
    '--no-open',
  ]);
  assert.deepEqual(desktopLaunchArgs([]), ['--port', '12721']);
});

for (const args of [
  ['--port', '3090', '--no-open'],
  ['--port=3090', '--no-open'],
  ['--port', '0', '--no-open'],
  ['--port=0', '--no-open'],
]) {
  test(`desktop launch preserves explicit port arguments: ${args.join(' ')}`, () => {
    const input = Object.freeze([...args]);
    const launched = desktopLaunchArgs(input);
    assert.deepEqual(launched, args);
    assert.notEqual(launched, input);
  });
}

test('default smoke distinguishes command and missing-plugin failures with a safe reason code', (t) => {
  const base = tempBase(t);
  const executable = nodeBin(base);
  mkdirSync(dirname(executable), { recursive: true });
  copyFileSync(process.execPath, executable);
  const dsh = join(base, 'upstream/app/node_modules/@deepseek-ai/dsh');
  mkdirSync(dsh, { recursive: true });
  writeFileSync(join(dsh, 'package.json'), JSON.stringify({ bin: 'cli.cjs' }));
  for (const source of ['process.exit(1)', 'console.log("unrelated-plugin")']) {
    writeFileSync(join(dsh, 'cli.cjs'), source);
    assert.throws(() => defaultSmoke(base, join(base, 'home')), {
      code: 'desktop.smoke_failed',
    });
  }
  writeFileSync(join(dsh, 'cli.cjs'), 'console.log("auriga-dsh")');
  assert.doesNotThrow(() => defaultSmoke(base, join(base, 'home')));
});

function fixture(t) {
  const base = tempBase(t);
  return { base, root: join(base, 'app'), dataHome: join(base, 'home') };
}

const text = (file) => readFileSync(file, 'utf8');
const pluginVersion = (dataHome) =>
  JSON.parse(
    text(
      join(profileDir(dataHome), 'node_modules', 'auriga-dsh', 'package.json'),
    ),
  ).version;
const launcher = (root) => text(join(root, 'bin', 'auriga-desktop.cmd'));
const profileManifest = (dataHome) =>
  text(join(profileDir(dataHome), 'package.json'));

function put(f, options, extra = {}) {
  const p = buildPayload(f.base, options);
  const result = install({
    payload: p.dir,
    root: f.root,
    dataHome: f.dataHome,
    smoke: noSmoke,
    ...extra,
  });
  return { ...result, payload: p };
}

/** What a user-visible installation looks like, for before/after comparison. */
function snapshot(f) {
  return {
    state: readState(f.root),
    currentTxt: existsSync(join(f.root, 'current.txt'))
      ? text(join(f.root, 'current.txt')).trim()
      : null,
    versions: readdirSync(join(f.root, 'versions')).sort(),
    launcher: existsSync(join(f.root, 'bin')) ? launcher(f.root) : null,
    rollbackCmd: existsSync(join(f.root, 'bin', 'rollback.cmd'))
      ? text(join(f.root, 'bin', 'rollback.cmd'))
      : null,
    txn: existsSync(join(f.root, 'txn.json')),
    profile: profileManifest(f.dataHome),
    plugin: pluginVersion(f.dataHome),
    userFile: text(join(profileDir(f.dataHome), 'user-setting.txt')),
    tarball: text(join(profileDir(f.dataHome), '.auriga', 'auriga-dsh.tgz')),
  };
}

/** Install version A and add user customisations to the profile. */
function installA(f) {
  const a = put(f, { name: 'a', pluginVersion: '1.0.0' });
  const profile = profileDir(f.dataHome);
  writeFileSync(join(profile, 'user-setting.txt'), 'keep-me');
  const manifest = JSON.parse(profileManifest(f.dataHome));
  manifest.dependencies['user-plugin'] = '^1.0.0';
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest));
  return a;
}

test('successful standalone upgrade clears superseded tray failure without losing history or policy', (t) => {
  const f = fixture(t);
  installA(f);
  const file = join(f.root, 'desktop-update.json');
  const failed = {
    phase: 'failed',
    error: 'updateFailed',
    stage: 'verify-package',
    failure: { code: 'desktop.package_invalid' },
    downloadedBytes: 100,
    totalBytes: 100,
    autoDownload: false,
    channelWatermarks: { stable: { highestSequence: 17 } },
    lastAttempt: { targetVersion: '2.0.0', result: 'failed' },
  };
  writeFileSync(file, JSON.stringify(failed));
  assert.throws(
    () =>
      put(
        f,
        { name: 'broken', pluginVersion: '3.0.0' },
        {
          smoke() {
            throw new Error('fixture smoke failed');
          },
        },
      ),
    /fixture smoke failed/,
  );
  assert.deepEqual(JSON.parse(text(file)), failed);
  put(f, { name: 'older', pluginVersion: '1.5.0' });
  assert.deepEqual(JSON.parse(text(file)), failed);
  put(f, { name: 'new', pluginVersion: '3.0.0' });
  assert.deepEqual(JSON.parse(text(file)), {
    ...failed,
    phase: 'idle',
    error: null,
    stage: null,
    failure: null,
    applyRetry: null,
    downloadedBytes: 0,
    totalBytes: 0,
  });
  assert.equal(
    text(join(profileDir(f.dataHome), 'user-setting.txt')),
    'keep-me',
  );
});

test('fresh desktop release keeps the verified core and its closure out of the package-manager tree', (t) => {
  const f = fixture(t);
  const result = put(f, { isolated: true });
  const profile = profileDir(f.dataHome);
  const dir = join(f.root, 'versions', result.id);
  assert.deepEqual(JSON.parse(profileManifest(f.dataHome)).dependencies, {});
  assert.ok(!existsSync(join(profile, '.auriga', 'auriga-dsh.tgz')));
  assert.deepEqual(readdirSync(join(profile, 'node_modules')), []);
  const dependency = join(
    DESKTOP_CORE_DIR,
    'node_modules/@nats-io/nats-core/package.json',
  );
  assert.ok(existsSync(join(dir, dependency)));
  writeFileSync(join(dir, dependency), 'changed');
  assert.throws(
    () => verifyPackage(dir, { trees: false }),
    /size mismatch.*nats-core/,
  );
});

test('upgrading a damaged mixed profile retains user state and never rolls back into the mixed layout', (t) => {
  const f = fixture(t);
  put(f, { name: 'old' });
  const profile = profileDir(f.dataHome);
  const modules = join(profile, 'node_modules');
  mkdirSync(join(modules, '.ignored'));
  renameSync(
    join(modules, 'auriga-dsh'),
    join(modules, '.ignored', 'auriga-dsh'),
  );
  const settings = join(profile, 'auriga-settings-fixture.json');
  writeFileSync(settings, 'saved');
  const newVersion = put(f, {
    name: 'new',
    pluginVersion: '1.1.0',
    isolated: true,
  });
  assert.equal(readState(f.root).current, newVersion.id);
  assert.equal(text(settings), 'saved');
  assert.ok(existsSync(join(modules, '.ignored', 'auriga-dsh')));
  assert.ok(JSON.parse(profileManifest(f.dataHome)).dependencies['auriga-dsh']);
  assert.throws(() => rollback({ root: f.root, smoke: noSmoke }), {
    code: 'desktop.plugin_layout_rollback',
  });
  assert.equal(readState(f.root).current, newVersion.id);
});

test('upgrading never rebuilds profile dependencies, even without an offline cache', (t) => {
  const f = fixture(t);
  installA(f);
  const before = profileManifest(f.dataHome);
  const version = pluginVersion(f.dataHome);
  const next = put(f, { name: 'next', pluginVersion: '1.1.0', isolated: true });
  assert.equal(readState(f.root).current, next.id);
  assert.equal(profileManifest(f.dataHome), before);
  assert.equal(pluginVersion(f.dataHome), version);
});

test('upgrade preserves and snapshots even malformed plugin inputs', (t) => {
  const f = fixture(t);
  const old = put(f, { name: 'old' });
  const profile = profileDir(f.dataHome);
  writeFileSync(join(profile, 'package.json'), '{broken');
  rmSync(join(profile, 'cordis.patch.yml'));
  writeFileSync(join(profile, 'user-state.txt'), 'preserved');
  const before = pluginVersion(f.dataHome);
  const next = put(f, { name: 'next', pluginVersion: '1.1.0', isolated: true });
  assert.equal(readState(f.root).current, next.id);
  assert.equal(profileManifest(f.dataHome), '{broken');
  assert.equal(text(join(profile, 'user-state.txt')), 'preserved');
  assert.equal(existsSync(join(profile, 'cordis.patch.yml')), false);
  assert.equal(pluginVersion(f.dataHome), before);
  const snapshot = join(f.dataHome, 'profile-backups', 'auriga', old.id);
  assert.equal(text(join(snapshot, '.complete')), old.id);
  assert.equal(text(join(snapshot, 'profile', 'package.json')), '{broken');
  assert.equal(text(join(snapshot, 'profile', 'user-state.txt')), 'preserved');
});

test('fresh install seeds profile, plugin, ownership marker and platform address', (t) => {
  const f = fixture(t);
  const result = put(
    f,
    { name: 'a' },
    { platformOrigin: 'https://portal.example.com/ignored/path' },
  );
  assert.deepEqual(result, {
    id: result.payload.id,
    previous: null,
    upgraded: false,
    payload: result.payload,
  });
  const profile = profileDir(f.dataHome);
  const manifest = JSON.parse(profileManifest(f.dataHome));
  assert.ok(manifest.dsh.profile.bundles.includes('auriga-dsh'));
  assert.equal(
    manifest.dependencies['auriga-dsh'],
    'file:./.auriga/auriga-dsh.tgz',
  );
  assert.ok(existsSync(join(profile, 'node_modules', '@nats-io', 'nats-core')));
  const row = JSON.parse(
    text(join(profile, 'cordis.patch.yml')).split('config: ')[1],
  );
  assert.deepEqual(row.connect, {
    platformOrigin: 'https://portal.example.com',
    issuer: 'https://portal.example.com',
    clientId: 'auriga-dsh',
    providerId: 'discover',
  });
  assert.equal(text(join(f.root, 'current.txt')).trim(), result.id);
  assert.ok(existsSync(join(f.root, '.auriga-desktop-install')));
  assert.equal(existsSync(join(f.root, 'txn.json')), false);
});

test('upgrade keeps user data and settings and keeps the previous version', (t) => {
  const f = fixture(t);
  const a = installA(f);
  const { dataOwner } = readState(f.root);
  assert.match(dataOwner, /^[a-f0-9-]{36}$/);
  mkdirSync(join(f.dataHome, 'sessions'), { recursive: true });
  writeFileSync(join(f.dataHome, 'sessions', 's1.json'), 'user-session');
  for (const [folder, filename] of [
    ['memwiki', 'note.md'],
    ['memwiki-private', 'secrets.json'],
    ['memwiki-private', 'secrets-access.log'],
  ]) {
    mkdirSync(join(f.dataHome, folder), { recursive: true });
    writeFileSync(join(f.dataHome, folder, filename), `fixture:${filename}`);
  }
  const patchFile = join(profileDir(f.dataHome), 'cordis.patch.yml');
  writeFileSync(patchFile, text(patchFile) + '# user edit\n');
  const b = put(f, { name: 'b', pluginVersion: '1.1.0' });
  assert.equal(b.upgraded, true);
  assert.equal(b.previous, a.id);
  assert.equal(text(join(f.dataHome, 'sessions', 's1.json')), 'user-session');
  assert.equal(text(join(f.dataHome, 'memwiki', 'note.md')), 'fixture:note.md');
  assert.equal(
    text(join(f.dataHome, 'memwiki-private', 'secrets.json')),
    'fixture:secrets.json',
  );
  assert.equal(
    text(join(f.dataHome, 'memwiki-private', 'secrets-access.log')),
    'fixture:secrets-access.log',
  );
  assert.match(text(patchFile), /# user edit/);
  assert.equal(pluginVersion(f.dataHome), '1.0.0');
  assert.equal(
    JSON.parse(profileManifest(f.dataHome)).dependencies['user-plugin'],
    '^1.0.0',
  );
  assert.deepEqual(readState(f.root), {
    dataHome: f.dataHome,
    current: b.id,
    previous: a.id,
    dataOwner,
  });
});

test('components with equal versions but different content get different ids and replace the old ones', (t) => {
  const f = fixture(t);
  const a = put(f, { name: 'a', nodeContent: 'node-1', coreContent: 'core-1' });
  const nodeOnly = buildPayload(f.base, {
    name: 'a2',
    nodeContent: 'node-2',
    coreContent: 'core-1',
  });
  const coreOnly = buildPayload(f.base, {
    name: 'a3',
    nodeContent: 'node-1',
    coreContent: 'core-2',
  });
  const pnpmOnly = buildPayload(f.base, { name: 'a4', pnpmVersion: '11.29.0' });
  assert.notEqual(nodeOnly.id, a.id);
  assert.notEqual(coreOnly.id, a.id);
  assert.notEqual(pnpmOnly.id, a.id);
  assert.match(a.id, /^1\.0\.0-dsh0\.3\.0-rc\.3-[0-9a-f]{12}$/);
  const upgraded = install({
    payload: nodeOnly.dir,
    root: f.root,
    dataHome: f.dataHome,
    smoke: noSmoke,
  });
  assert.equal(upgraded.upgraded, true);
  assert.equal(
    text(join(f.root, 'versions', nodeOnly.id, 'upstream', 'node', 'node.exe')),
    'node-2',
  );
});

// ---------------------------------------------------------- fault injection

const POINTS = [
  'after-backup',
  'after-apply',
  'launcher-file',
  'after-launchers',
  'after-install-json',
  'after-current-txt',
];

for (const point of POINTS) {
  test(`upgrade failing at ${point} returns to the exact pre-upgrade state`, (t) => {
    const f = fixture(t);
    installA(f);
    const before = snapshot(f);
    assert.throws(
      () =>
        put(
          f,
          { name: 'b', pluginVersion: '1.1.0' },
          {
            fault(p) {
              if (p === point) throw new Error(`injected ${p}`);
            },
          },
        ),
      /injected/,
    );
    assert.deepEqual(snapshot(f), before);
  });

  test(`crash at ${point} is repaired by recover()`, (t) => {
    const f = fixture(t);
    installA(f);
    const before = snapshot(f);
    const b = buildPayload(f.base, { name: 'b', pluginVersion: '1.1.0' });
    assert.throws(
      () =>
        install({
          payload: b.dir,
          root: f.root,
          dataHome: f.dataHome,
          smoke: noSmoke,
          fault(p) {
            if (p === point) throw new CrashError(`crash ${p}`);
          },
        }),
      CrashError,
    );
    assert.equal(recover(f.root), true);
    if (point === 'after-current-txt') {
      // Both pointers were already written: the change is final.
      assert.equal(readState(f.root).current, b.id);
      assert.equal(existsSync(join(f.root, 'txn.json')), false);
    } else {
      assert.deepEqual(snapshot(f), before);
    }
  });
}

test('a crash between the two pointer writes never leaves mixed pointers', (t) => {
  const f = fixture(t);
  const a = installA(f);
  const b = buildPayload(f.base, { name: 'b', pluginVersion: '1.1.0' });
  assert.throws(
    () =>
      install({
        payload: b.dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
        fault(p) {
          if (p === 'after-install-json') throw new CrashError('power loss');
        },
      }),
    CrashError,
  );
  // install.json already says B, current.txt still says A: the journal exists.
  assert.equal(readState(f.root).current, b.id);
  assert.equal(text(join(f.root, 'current.txt')).trim(), a.id);
  assert.ok(existsSync(join(f.root, 'txn.json')));
  recover(f.root);
  assert.equal(readState(f.root).current, a.id);
  assert.equal(text(join(f.root, 'current.txt')).trim(), a.id);
});

test('failed smoke check during upgrade restores everything', (t) => {
  const f = fixture(t);
  installA(f);
  const before = snapshot(f);
  assert.throws(
    () =>
      put(
        f,
        { name: 'b', pluginVersion: '1.1.0' },
        {
          smoke() {
            throw new Error('boom');
          },
        },
      ),
    /boom/,
  );
  assert.deepEqual(snapshot(f), before);
});

test('profile is fully backed up before it is modified', (t) => {
  const f = fixture(t);
  installA(f);
  const original = profileManifest(f.dataHome);
  let seen;
  put(
    f,
    { name: 'b', pluginVersion: '1.1.0' },
    {
      fault(p) {
        if (p !== 'after-backup') return;
        seen = {
          profileUntouched: profileManifest(f.dataHome) === original,
          complete: existsSync(
            join(
              f.dataHome,
              'profile-backups',
              'auriga',
              readState(f.root).current,
              '.complete',
            ),
          ),
        };
      },
    },
  );
  assert.deepEqual(seen, { profileUntouched: true, complete: true });
});

test('an unfinished backup is never used for restoring', (t) => {
  const f = fixture(t);
  const a = installA(f);
  // Leftover from a crash while copying: no .complete marker, final name absent.
  const partial = join(
    f.dataHome,
    'profile-backups',
    'auriga',
    `${a.id}.partial`,
  );
  mkdirSync(join(partial, 'profile'), { recursive: true });
  writeFileSync(join(partial, 'profile', 'package.json'), '{"broken":true}');
  const before = snapshot(f);
  assert.throws(
    () =>
      put(
        f,
        { name: 'b', pluginVersion: '1.1.0' },
        {
          smoke() {
            throw new Error('boom');
          },
        },
      ),
    /boom/,
  );
  // The new complete backup replaced the stale partial one and was used.
  assert.deepEqual(snapshot(f), before);
});

test('first install failing leaves no pointers, profile or version behind', (t) => {
  const f = fixture(t);
  for (const point of POINTS) {
    assert.throws(
      () =>
        put(
          f,
          { name: 'a' },
          {
            fault(p) {
              if (p === point) throw new Error(`injected ${p}`);
            },
          },
        ),
      /injected/,
    );
    assert.equal(existsSync(join(f.root, 'install.json')), false, point);
    assert.equal(existsSync(join(f.root, 'current.txt')), false, point);
    assert.equal(existsSync(join(f.root, 'bin')), false, point);
    assert.equal(existsSync(profileDir(f.dataHome)), false, point);
    // No half-installed state: no version tree and no ownership marker remain.
    assert.equal(existsSync(join(f.root, 'versions')), false, point);
    assert.equal(
      existsSync(join(f.root, '.auriga-desktop-install')),
      false,
      point,
    );
    assert.equal(existsSync(join(f.root, 'txn.json')), false, point);
  }
});

// ---------------------------------------------------------------- rollback

test('system enforcement prevents rollback or install of a same-layout legacy launcher until disabled', (t) => {
  const f = fixture(t);
  const older = { name: 'old', pluginVersion: '1.0.0', isolated: true };
  const a = put(f, older);
  const b = put(f, {
    name: 'guarded',
    pluginVersion: '2.0.0',
    isolated: true,
    strictGuard: true,
  });
  const store = createProxyConfigStore({ dataHome: f.dataHome });
  const custom = {
    mode: 'proxy',
    globalProxy: 'http://127.0.0.1:7890',
    rules: [{ pattern: '*.corp.example', action: 'direct' }],
    noProxy: ['192.0.2.0/24'],
  };
  const previousProxy = store.save(custom);
  store.save({ ...previousProxy, mode: 'strict' });
  const previousState = readState(f.root);
  const separate = fixture(t);
  const separateA = put(separate, older);
  put(separate, {
    name: 'other-client',
    pluginVersion: '1.2.0',
    isolated: true,
  });
  assert.equal(
    rollback({ root: separate.root, smoke: noSmoke }).current,
    separateA.id,
  );
  assert.equal(
    createProxyConfigStore({ dataHome: separate.dataHome }).snapshot().mode,
    'direct',
  );
  const legacy = () =>
    install({
      payload: a.payload.dir,
      root: f.root,
      dataHome: f.dataHome,
      smoke: noSmoke,
      preverifiedManifest: verifyPackage(a.payload.dir),
    });
  for (const apply of [
    () => rollback({ root: f.root, smoke: noSmoke }),
    legacy,
    () => put(f, { ...older, name: 'replacement' }),
  ]) {
    assert.throws(apply, { code: 'desktop.strict_proxy_unavailable' });
    assert.deepEqual(readState(f.root), previousState);
    assert.equal(store.snapshot().mode, 'strict');
  }
  const saved = text(store.userFile);
  writeFileSync(store.userFile, '{');
  assert.throws(() => rollback({ root: f.root, smoke: noSmoke }), {
    code: 'desktop.strict_proxy_invalid',
  });
  assert.deepEqual(readState(f.root), previousState);
  writeFileSync(store.userFile, saved);
  const c = put(f, {
    name: 'compatible',
    pluginVersion: '2.1.0',
    isolated: true,
    strictGuard: true,
  });
  assert.equal(readState(f.root).current, c.id);
  assert.equal(rollback({ root: f.root, smoke: noSmoke }).current, b.id);
  store.save({ ...store.snapshot(), mode: 'proxy' });
  assert.equal(legacy().id, a.id);
  assert.deepEqual(
    createProxyConfigStore({ dataHome: f.dataHome }).snapshot(),
    previousProxy,
  );
});

test('explicit offline proxy reset restores defaults only in the selected installation', (t) => {
  const f = fixture(t);
  put(f, { name: 'guarded', isolated: true, strictGuard: true });
  const store = createProxyConfigStore({ dataHome: f.dataHome });
  store.save({ mode: 'strict', globalProxy: 'http://127.0.0.1:7890' });
  writeFileSync(store.userFile, '{');
  const reset = (args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url)),
        'proxy',
        'reset',
        ...args,
        '--root',
        f.root,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 },
    );
  assert.notEqual(reset([]).status, 0);
  assert.throws(() => store.get(), { code: 'desktop.strict_proxy_invalid' });
  const run = reset(['--confirm-reset']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).mode, 'direct');
  assert.equal(store.snapshot().source, 'builtin');
});

const cuaLog =
  'upstream/app/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.log';

function installedWithLog(f) {
  const { id } = put(f, { name: 'a', isolated: true });
  const dir = join(f.root, 'versions', id);
  const log = join(dir, cuaLog);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, 'runtime log A');
  return { id, dir, log, archive: dir + '.runtime-logs' };
}

test('Windows runtime log is retained outside the verified version on rollback', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  assert.throws(() => verifyPackage(a.dir), /distributed files differ/);
  const b = put(f, { name: 'b', pluginVersion: '1.1.0', isolated: true });
  assert.equal(rollback({ root: f.root, smoke: noSmoke }).current, a.id);
  assert.equal(verifyPackage(a.dir).id, a.id);
  assert.equal(existsSync(a.log), false);
  const archived = () =>
    readdirSync(a.archive)
      .map((x) => text(join(a.archive, x)))
      .sort();
  assert.deepEqual(archived(), ['runtime log A']);
  mkdirSync(dirname(a.log), { recursive: true });
  writeFileSync(a.log, 'runtime log B');
  assert.equal(rollback({ root: f.root, smoke: noSmoke }).current, b.id);
  assert.equal(rollback({ root: f.root, smoke: noSmoke }).current, a.id);
  assert.deepEqual(archived(), ['runtime log A', 'runtime log B']);
  put(f, { name: 'c', pluginVersion: '1.2.0', isolated: true });
  assert.equal(existsSync(a.archive), true);
  put(f, { name: 'd', pluginVersion: '1.3.0', isolated: true });
  assert.equal(existsSync(a.archive), false);
});

test('Windows runtime log no longer forces replacement of an identical installed version', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  const steps = [];
  const result = put(
    f,
    { name: 'a', isolated: true },
    { progress: (step) => steps.push(step) },
  );
  assert.ok(!steps.includes('copy'));
  assert.equal(result.id, a.id);
  assert.equal(verifyPackage(a.dir).id, a.id);
  assert.equal(existsSync(a.log), false);
  assert.deepEqual(
    readdirSync(a.archive).map((n) => text(join(a.archive, n))),
    ['runtime log A'],
  );
});

test('Windows runtime log is kept when a clean reinstall repairs other damage', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  const signed = join(
    a.dir,
    'upstream/app/node_modules/@deepseek-ai/dsh/index.js',
  );
  const original = text(signed);
  writeFileSync(signed, 'damaged');
  assert.equal(put(f, { name: 'a', isolated: true }).id, a.id);
  assert.equal(text(signed), original);
  assert.equal(verifyPackage(a.dir).id, a.id);
  assert.deepEqual(
    readdirSync(a.archive).map((n) => text(join(a.archive, n))),
    ['runtime log A'],
  );
});

test('Windows runtime log survives a reinstall when the installed manifest is unreadable', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  writeFileSync(join(a.dir, 'manifest.json'), '{');
  assert.equal(put(f, { name: 'a', isolated: true }).id, a.id);
  assert.equal(verifyPackage(a.dir).id, a.id);
  assert.deepEqual(
    readdirSync(a.archive).map((n) => text(join(a.archive, n))),
    ['runtime log A'],
  );
});

for (const target of [undefined, 'linux-x64']) {
  test(
    'Windows runtime log requires a replacement for damaged target metadata: ' +
      target,
    (t) => {
      const f = fixture(t);
      const a = installedWithLog(f);
      const path = join(a.dir, 'manifest.json');
      const manifest = JSON.parse(text(path));
      manifest.target = target;
      writeFileSync(path, JSON.stringify(manifest));
      const b = put(f, { name: 'b', pluginVersion: '1.1.0', isolated: true });
      assert.throws(() => rollback({ root: f.root, smoke: noSmoke }));
      assert.equal(readState(f.root).current, b.id);
      assert.equal(text(a.log), 'runtime log A');
      assert.equal(existsSync(a.archive), false);
      // A failed repair already moved the log. The otherwise valid files must
      // not make the next rollback or retry accept the same broken metadata.
      assert.throws(
        () =>
          put(
            f,
            { name: 'a', isolated: true },
            {
              smoke() {
                throw new Error('retry repair');
              },
            },
          ),
        /retry repair/,
      );
      assert.equal(text(path), JSON.stringify(manifest));
      assert.equal(existsSync(a.log), false);
      assert.throws(() => rollback({ root: f.root, smoke: noSmoke }));
      assert.equal(readState(f.root).current, b.id);
      const steps = [];
      assert.equal(
        put(
          f,
          { name: 'a', isolated: true },
          { progress: (s) => steps.push(s) },
        ).id,
        a.id,
      );
      assert.ok(steps.includes('copy'));
      assert.equal(verifyPackage(a.dir).target, 'win-x64');
      assert.deepEqual(
        readdirSync(a.archive).map((n) => text(join(a.archive, n))),
        ['runtime log A'],
      );
    },
  );
}

for (const stop of [
  'cancel',
  'smoke',
  'after-repair-backup',
  'after-repair-file',
  'after-apply',
  'after-launchers',
  'after-current-txt',
]) {
  test(
    'Windows runtime log and registered directory survive interrupted repair at ' +
      stop,
    async (t) => {
      const f = fixture(t);
      const a = installedWithLog(f);
      const state = readState(f.root);
      const damaged = join(
        a.dir,
        'upstream/app/node_modules/@deepseek-ai/dsh/index.js',
      );
      const original = text(damaged);
      writeFileSync(damaged, 'damaged');
      const extra = join(dirname(damaged), 'extra.txt');
      writeFileSync(extra, 'original extra');
      // The original version passes launch verification. Only a full tree
      // check detects the broken files inside the pinned dependency tree.
      assert.equal(
        (await verifyPackageAsync(a.dir, { trees: false })).id,
        a.id,
      );
      const staged = () =>
        readdirSync(join(f.root, 'versions')).filter(
          (n) => n.includes('.repair-') || n.endsWith('.partial'),
        );
      let cancel = false,
        entered = false;
      const crash = stop !== 'cancel' && stop !== 'smoke';
      assert.throws(
        () =>
          put(
            f,
            { name: 'a', isolated: true },
            {
              progress(s) {
                if (s === 'copy' && stop === 'cancel') cancel = true;
              },
              cancelled: () => cancel,
              smoke() {
                entered = true;
                if (stop === 'smoke') throw new Error('smoke failed');
              },
              fault(stage) {
                if (stage === stop) throw new CrashError(stage);
              },
            },
          ),
        crash
          ? CrashError
          : stop === 'cancel'
            ? /installation cancelled/
            : /smoke failed/,
      );
      if (crash) {
        // The launcher has to resolve current.txt, then Node checks the
        // active release (without pinned trees) before it can call recover.
        const launcherId = text(join(f.root, 'current.txt')).trim();
        assert.equal(launcherId, a.id);
        const active = join(f.root, 'versions', launcherId);
        assert.equal(
          text(join(active, 'upstream/node/node.exe')),
          'node-binary',
        );
        assert.equal(text(join(active, 'auriga/runtime/core.mjs')), 'core');
        assert.equal(readState(f.root).current, launcherId);
        assert.equal(
          (await verifyPackageAsync(active, { trees: false })).id,
          launcherId,
        );
        assert.equal(recover(f.root), true);
        assert.equal(recover(f.root), false);
      }
      assert.equal(
        entered,
        !['cancel', 'after-repair-backup', 'after-repair-file'].includes(stop),
      );
      assert.deepEqual(readState(f.root), state);
      assert.equal(text(join(f.root, 'current.txt')).trim(), a.id);
      assert.equal(
        text(damaged),
        stop === 'after-current-txt' ? original : 'damaged',
      );
      if (stop === 'after-current-txt') assert.equal(existsSync(extra), false);
      else assert.equal(text(extra), 'original extra');
      assert.deepEqual(
        readdirSync(a.archive).map((n) => text(join(a.archive, n))),
        ['runtime log A'],
      );
      assert.deepEqual(staged(), []);
      assert.equal(put(f, { name: 'a', isolated: true }).id, a.id);
      assert.equal(verifyPackage(a.dir).id, a.id);
      assert.equal(text(damaged), original);
      assert.deepEqual(staged(), []);
    },
  );
}

test('Windows runtime log and incomplete original tree survive a failed repair', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  const missing = join(a.dir, 'tools/pnpm/node_modules/pnpm');
  rmSync(missing, { recursive: true });
  assert.throws(
    () => verifyPackage(a.dir, { trees: false }),
    /pnpm version differs/,
  );
  assert.throws(
    () =>
      put(
        f,
        { name: 'a', isolated: true },
        {
          smoke() {
            assert.equal(verifyPackage(a.dir).id, a.id);
            throw new Error('retry incomplete tree');
          },
        },
      ),
    /retry incomplete tree/,
  );
  assert.equal(existsSync(missing), false);
  assert.deepEqual(
    readdirSync(a.archive).map((n) => text(join(a.archive, n))),
    ['runtime log A'],
  );
  assert.equal(put(f, { name: 'a', isolated: true }).id, a.id);
  assert.equal(verifyPackage(a.dir).id, a.id);
});

test('Windows runtime log and protected Python tree support repair and abort', (t) => {
  const f = fixture(t);
  const pkg = { name: 'with-python', isolated: true, pythonContent: 'python' };
  const { id } = put(f, pkg);
  const dir = join(f.root, 'versions', id);
  const log = join(dir, cuaLog);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, 'runtime log');
  const missing = join(dir, 'runtime/python/Lib/site-packages/fixture.py');
  rmSync(missing);
  assert.throws(
    () =>
      put(f, pkg, {
        smoke() {
          assert.equal(verifyPackage(dir).id, id);
          throw new Error('abort Python repair');
        },
      }),
    /abort Python repair/,
  );
  assert.equal(existsSync(missing), false);
  assert.equal(put(f, pkg).id, id);
  assert.equal(verifyPackage(dir).id, id);
  assert.equal(text(missing), 'pass');
  assert.equal(readdirSync(dir + '.runtime-logs').length, 1);
});

test('Windows runtime log stays in place when rollback cannot read the old manifest', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  const b = put(f, { name: 'b', pluginVersion: '1.1.0', isolated: true });
  writeFileSync(join(a.dir, 'manifest.json'), '{');
  assert.throws(
    () => rollback({ root: f.root, smoke: noSmoke }),
    /manifest.json is not valid JSON/,
  );
  assert.equal(readState(f.root).current, b.id);
  assert.equal(text(a.log), 'runtime log A');
  assert.equal(existsSync(a.archive), false);
});

test('Windows runtime log is retained for diagnosis if the rollback smoke check fails', (t) => {
  const f = fixture(t);
  const a = installedWithLog(f);
  const b = put(f, { name: 'b', pluginVersion: '1.1.0', isolated: true });
  assert.throws(
    () =>
      rollback({
        root: f.root,
        smoke() {
          throw new Error('smoke interrupted');
        },
      }),
    /smoke interrupted/,
  );
  assert.equal(readState(f.root).current, b.id);
  assert.deepEqual(
    readdirSync(a.archive).map((n) => text(join(a.archive, n))),
    ['runtime log A'],
  );
  assert.equal(verifyPackage(a.dir).id, a.id);
  assert.equal(rollback({ root: f.root, smoke: noSmoke }).current, a.id);
});

for (const failure of [
  'unexpected sibling',
  'changed dependency',
  'hard link',
  'archive is a link',
]) {
  test(
    'Windows runtime log cannot mask ' + failure + ' during rollback',
    (t) => {
      const f = fixture(t);
      const a = installedWithLog(f);
      const b = put(f, { name: 'b', pluginVersion: '1.1.0', isolated: true });
      const outside = join(f.base, 'unrelated');
      mkdirSync(outside);
      if (failure === 'unexpected sibling')
        writeFileSync(a.log + '.1', 'unexpected');
      if (failure === 'changed dependency')
        writeFileSync(
          join(a.dir, 'upstream/app/node_modules/@deepseek-ai/dsh/index.js'),
          'changed',
        );
      if (failure === 'hard link') fs.linkSync(a.log, join(outside, 'linked'));
      if (failure === 'archive is a link')
        fs.symlinkSync(outside, a.archive, 'junction');
      const files = readdirSync(outside);
      assert.throws(() => rollback({ root: f.root, smoke: noSmoke }));
      assert.equal(readState(f.root).current, b.id);
      assert.equal(text(a.log), 'runtime log A');
      assert.deepEqual(readdirSync(outside), files);
      if (failure !== 'archive is a link')
        assert.equal(existsSync(a.archive), false);
    },
  );
}

test('Windows runtime log is rejected in a fresh package', (t) => {
  const f = fixture(t);
  const { dir } = buildPayload(f.base, { name: 'a', isolated: true });
  const file = join(dir, cuaLog);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'not a runtime file');
  assert.throws(
    () =>
      install({
        payload: dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /distributed files differ/,
  );
  assert.equal(text(file), 'not a runtime file');
  assert.equal(readState(f.root), null);
});

test('rollback restores previous version, plugin files and launchers', (t) => {
  const f = fixture(t);
  const a = installA(f);
  const { dataOwner } = readState(f.root);
  const maintenance = {
    'auriga-autostart.ps1': 'dispatch current at sign-in',
    'maintenance.ps1': 'find compatible runtime',
    'rollback.cmd': 'rem safe rollback',
    'rollback.ps1': 'switch version using compatible runtime',
    'uninstall.ps1': 'check ownership before cleanup',
    'uninstall.cmd': 'rem safe uninstall',
  };
  const b = put(f, {
    name: 'b',
    pluginVersion: '1.1.0',
    launchers: maintenance,
  });
  const checkMaintenance = () => {
    for (const [name, contents] of Object.entries(maintenance))
      assert.equal(text(join(f.root, 'bin', name)), contents);
  };
  assert.deepEqual(rollback({ root: f.root, smoke: noSmoke }), {
    current: a.id,
  });
  assert.equal(text(join(f.root, 'current.txt')).trim(), a.id);
  assert.equal(pluginVersion(f.dataHome), '1.0.0');
  assert.match(launcher(f.root), /rem a/);
  checkMaintenance();
  assert.deepEqual(readState(f.root), {
    dataHome: f.dataHome,
    current: a.id,
    previous: b.id,
    dataOwner,
  });
  // And forward again.
  assert.deepEqual(rollback({ root: f.root, smoke: noSmoke }), {
    current: b.id,
  });
  assert.equal(pluginVersion(f.dataHome), '1.0.0');
  checkMaintenance();
});

test('rollback keeps settings changed after the upgrade', (t) => {
  const f = fixture(t);
  installA(f);
  put(f, { name: 'b', pluginVersion: '1.1.0' });
  const settings = join(profileDir(f.dataHome), 'auriga-settings');
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, 'settings.json'), '{"platformOrigin":"x"}');
  rollback({ root: f.root, smoke: noSmoke });
  assert.equal(text(join(settings, 'settings.json')), '{"platformOrigin":"x"}');
});

test('rollback failing at the smoke check restores plugin files and pointers', (t) => {
  const f = fixture(t);
  installA(f);
  put(f, { name: 'b', pluginVersion: '1.1.0' });
  const before = snapshot(f);
  assert.throws(
    () =>
      rollback({
        root: f.root,
        smoke() {
          throw new Error('smoke broke');
        },
      }),
    /smoke broke/,
  );
  assert.deepEqual(snapshot(f), before);
  assert.equal(pluginVersion(f.dataHome), '1.0.0');
});

for (const point of POINTS) {
  test(`rollback failing at ${point} leaves version and plugin consistent`, (t) => {
    const f = fixture(t);
    installA(f);
    put(f, { name: 'b', pluginVersion: '1.1.0' });
    const before = snapshot(f);
    assert.throws(
      () =>
        rollback({
          root: f.root,
          smoke: noSmoke,
          fault(p) {
            if (p === point) throw new Error(`injected ${p}`);
          },
        }),
      /injected/,
    );
    assert.deepEqual(snapshot(f), before);
  });
}

test('rollback without previous version fails', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  assert.throws(
    () => rollback({ root: f.root, smoke: noSmoke }),
    /no previous/,
  );
});

// --------------------------------------------------------- layout & ownership

test('data directory inside the install directory is refused before any write', (t) => {
  const f = fixture(t);
  const p = buildPayload(f.base, { name: 'a' });
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: f.root,
        dataHome: join(f.root, 'home'),
        smoke: noSmoke,
      }),
    /inside the install directory/,
  );
  assert.equal(existsSync(f.root), false);
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: f.root,
        dataHome: f.root,
        smoke: noSmoke,
      }),
    /inside the install directory/,
  );
});

test('install directory inside or above the data directory is refused', (t) => {
  const f = fixture(t);
  const p = buildPayload(f.base, { name: 'a' });
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: join(f.dataHome, 'app'),
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /inside the data directory/,
  );
});

test('a drive or filesystem root is refused as install directory', (t) => {
  const f = fixture(t);
  const p = buildPayload(f.base, { name: 'a' });
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: parse(tmpdir()).root,
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /drive or filesystem root/,
  );
});

test('a non-empty directory without our marker is refused and left untouched', (t) => {
  const f = fixture(t);
  mkdirSync(f.root, { recursive: true });
  writeFileSync(join(f.root, 'precious.txt'), 'user file');
  const p = buildPayload(f.base, { name: 'a' });
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /not empty and is not an Auriga DSH installation/,
  );
  assert.deepEqual(readdirSync(f.root), ['precious.txt']);
  assert.throws(() => uninstall({ root: f.root }), /not an Auriga DSH/);
  assert.equal(text(join(f.root, 'precious.txt')), 'user file');
});

test('uninstall removes only what we own and keeps user data and foreign files', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  writeFileSync(join(f.dataHome, 'keep.txt'), 'x');
  writeFileSync(join(f.root, 'notes.txt'), 'user note in install dir');
  writeFileSync(join(f.root, 'desktop-tray.json'), '{"autoDownload":true}');
  mkdirSync(join(f.root, 'extra'), { recursive: true });
  mkdirSync(join(f.root, '.desktop-resume'));
  writeFileSync(join(f.root, '.desktop-resume/desktop.exe'), 'partial update');
  writeFileSync(
    join(f.root, 'desktop-update.json.tmp'),
    'interrupted state write',
  );
  assert.deepEqual(uninstall({ root: f.root }), {
    dataKept: true,
    dataHome: f.dataHome,
    pending: [],
  });
  assert.deepEqual(readdirSync(f.root).sort(), ['extra', 'notes.txt']);
  assert.ok(existsSync(join(profileDir(f.dataHome), 'package.json')));
  assert.equal(text(join(f.dataHome, 'keep.txt')), 'x');
});

test('uninstall never deletes a data directory that ended up inside the install directory', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  // Corrupted/legacy state pointing the data home inside the install dir.
  const inside = join(f.root, 'home');
  mkdirSync(inside, { recursive: true });
  writeFileSync(join(inside, 'session.json'), 'precious');
  const state = readState(f.root);
  writeFileSync(
    join(f.root, 'install.json'),
    JSON.stringify({ ...state, dataHome: inside }),
  );
  uninstall({ root: f.root });
  assert.equal(text(join(inside, 'session.json')), 'precious');
});

test('purge only removes a positively proven dedicated data directory', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  mkdirSync(join(f.dataHome, 'sessions'), { recursive: true });
  writeFileSync(join(f.dataHome, 'sessions', 's.json'), 'x');
  uninstall({ root: f.root, purgeData: true });
  assert.equal(existsSync(f.dataHome), false);

  const shared = fixture(t);
  put(shared, { name: 'a' });
  // Another DSH profile lives in the same data directory: keep everything not ours.
  mkdirSync(join(shared.dataHome, 'profiles', 'web'), { recursive: true });
  writeFileSync(join(shared.dataHome, 'keep.txt'), 'x');
  uninstall({ root: shared.root, purgeData: true });
  assert.equal(existsSync(profileDir(shared.dataHome)), true);
  assert.equal(text(join(shared.dataHome, 'keep.txt')), 'x');
  assert.ok(existsSync(join(shared.dataHome, 'profiles', 'web')));

  const custom = fixture(t);
  const preexisting = join(custom.dataHome, 'sessions', 'external.json');
  mkdirSync(dirname(preexisting), { recursive: true });
  writeFileSync(preexisting, 'external session');
  put(custom, { name: 'a' });
  assert.equal(readState(custom.root).dataOwner, undefined);
  const customResult = uninstall({ root: custom.root, purgeData: true });
  assert.equal(customResult.dataKept, true);
  assert.deepEqual(customResult.pending, []);
  assert.equal(text(preexisting), 'external session');
  assert.equal(existsSync(profileDir(custom.dataHome)), true);

  const g = fixture(t);
  put(g, { name: 'a' });
  writeFileSync(join(profileDir(g.dataHome), 'user-file.txt'), 'u');
  // A profile that is not ours (no marker): never removed.
  rmSync(join(profileDir(g.dataHome), '.auriga-desktop'));
  assert.equal(uninstall({ root: g.root, purgeData: true }).dataKept, true);
  assert.equal(text(join(profileDir(g.dataHome), 'user-file.txt')), 'u');
});

test('another install and reinstall revoke an earlier exclusive data claim', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  const second = { ...f, root: join(f.base, 'second') };
  put(second, { name: 'b' });
  const session = join(f.dataHome, 'sessions', 'new-user-file.json');
  mkdirSync(dirname(session), { recursive: true });
  writeFileSync(session, 'second installation session');
  assert.equal(uninstall({ root: f.root, purgeData: true }).dataKept, true);
  uninstall({ root: second.root });
  put(second, { name: 'c' });
  assert.equal(
    uninstall({ root: second.root, purgeData: true }).dataKept,
    true,
  );
  assert.equal(text(session), 'second installation session');
});

test('copying an ownership marker into a replacement data directory cannot authorize destruction', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  const saved = join(f.base, 'old-data');
  const marker = '.auriga-desktop-data-owner';
  renameSync(f.dataHome, saved);
  mkdirSync(join(f.dataHome, 'sessions'), { recursive: true });
  copyFileSync(join(saved, marker), join(f.dataHome, marker));
  const session = join(f.dataHome, 'sessions', 'new-session');
  writeFileSync(session, 'new directory identity');
  assert.equal(uninstall({ root: f.root, purgeData: true }).dataKept, true);
  assert.equal(text(session), 'new directory identity');
});

// --------------------------------------------------------- verification

test('install rejects a corrupted package before copying anything', (t) => {
  const f = fixture(t);
  const p = buildPayload(f.base, { name: 'a' });
  writeFileSync(join(p.dir, 'auriga/runtime/core.mjs'), 'tampered');
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /checksum mismatch|size mismatch/,
  );
  assert.equal(existsSync(join(f.root, 'versions')), false);
});

const NEGATIVE = [
  [
    'unlisted extra file',
    (p) => writeFileSync(join(p.dir, 'auriga/runtime/extra.mjs'), 'x'),
    /unlisted file/,
  ],
  [
    'missing listed file',
    (p) => rmSync(join(p.dir, 'licenses/NOTICE.txt')),
    /listed file missing/,
  ],
  [
    'id that does not match the component digest',
    (p) => {
      const m = JSON.parse(text(join(p.dir, 'manifest.json')));
      m.id = m.id.replace(/.$/, m.id.endsWith('0') ? '1' : '0');
      writeFileSync(join(p.dir, 'manifest.json'), JSON.stringify(m));
    },
    /component digest/,
  ],
  [
    'manifest without files',
    (p) => writeFileSync(join(p.dir, 'manifest.json'), '{"schema":1}'),
    /malformed/,
  ],
  [
    'unsafe path in the manifest',
    (p) => {
      const m = JSON.parse(text(join(p.dir, 'manifest.json')));
      m.files[0].path = '../escape';
      writeFileSync(join(p.dir, 'manifest.json'), JSON.stringify(m));
    },
    /unsafe manifest path|component digest/,
  ],
  [
    'upstream version different from the manifest',
    (p) =>
      writeFileSync(
        join(p.dir, 'upstream/app/node_modules/@deepseek-ai/dsh/package.json'),
        '{"version":"0.2.0-rc.2"}',
      ),
    /upstream dsh is 0\.2\.0-rc\.2/,
  ],
];

for (const [name, mutate, pattern] of NEGATIVE) {
  test(`install rejects ${name}`, (t) => {
    const f = fixture(t);
    const p = buildPayload(f.base, { name: 'a' });
    mutate(p);
    assert.throws(
      () =>
        install({
          payload: p.dir,
          root: f.root,
          dataHome: f.dataHome,
          smoke: noSmoke,
        }),
      pattern,
    );
    assert.equal(existsSync(join(f.root, 'install.json')), false);
  });
}

test('install rejects a plugin whose engines.dsh the upstream does not satisfy', (t) => {
  const f = fixture(t);
  const p = buildPayload(f.base, { name: 'a', enginesDsh: '>=9.0.0' });
  assert.throws(
    () =>
      install({
        payload: p.dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
      }),
    /plugin requires dsh >=9\.0\.0/,
  );
});

test('a corrupted installed version is replaced when the package is installed again', (t) => {
  const f = fixture(t);
  const a = put(f, { name: 'a' });
  writeFileSync(
    join(f.root, 'versions', a.id, 'auriga', 'runtime', 'core.mjs'),
    'bit rot',
  );
  const again = put(f, { name: 'a' });
  assert.equal(again.upgraded, false);
  assert.equal(
    text(join(f.root, 'versions', a.id, 'auriga', 'runtime', 'core.mjs')),
    'core',
  );
});

test('launch environment: own data home, bundled Python, node and pnpm first on PATH', () => {
  const dir = join(tmpdir(), 'v');
  const pythonRoot = join(dir, 'runtime', 'python');
  const pythonPath =
    process.platform === 'win32' ? pythonRoot : join(pythonRoot, 'bin');
  mkdirSync(pythonPath, { recursive: true });
  const env = launchEnv(dir, join(tmpdir(), 'h'), { PATH: 'base', Foo: '1' });
  assert.equal(env.DSH_HOME, join(tmpdir(), 'h'));
  assert.equal(env.AURIGA_MEMWIKI_HOME, env.DSH_HOME);
  assert.equal(env.npm_config_store_dir, join(tmpdir(), 'h', 'pnpm-store'));
  const parts = env.PATH.split(delimiter);
  assert.equal(parts[0], pythonPath);
  assert.equal(parts[1], join(dir, 'tools', 'bin'));
  assert.equal(parts[2], dirname(nodeBin(dir)));
  assert.equal(parts[3], 'base');
  assert.equal(env.Foo, '1');
});

test('only the explicit Windows supervisor boot sample reaches DSH', () => {
  const dir = join(tmpdir(), 'v');
  const base = { auriga_desktop_host_boot_id: 'inherited' };
  const hostBootId = '2026-12-02T11:34:38.7948100Z';
  const env = launchEnv(dir, dir, base, {
    prepareUserPython: false,
    hostBootId,
  });
  assert.equal(env.auriga_desktop_host_boot_id, undefined);
  assert.equal(
    env.AURIGA_DESKTOP_HOST_BOOT_ID,
    process.platform === 'win32' ? hostBootId : undefined,
  );
  assert.equal(
    launchEnv(dir, dir, base, { prepareUserPython: false })
      .AURIGA_DESKTOP_HOST_BOOT_ID,
    undefined,
  );
});

test(
  'Linux DSH shell resolves its packaged Git before system PATH',
  { skip: process.platform !== 'linux' },
  (t) => {
    const dir = tempBase(t);
    const bin = join(dir, 'runtime/git/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), '');
    const env = launchEnv(
      dir,
      dir,
      { PATH: '/usr/bin' },
      { prepareUserPython: false },
    );
    assert.equal(env.AURIGA_GIT_RUNTIME, dirname(bin));
    assert.equal(env.PATH.split(delimiter)[0], bin);
  },
);

// ------------------------------------------------- launchers and data directory

test('entry points exist at every moment of a launcher change (also after a crash in the middle)', (t) => {
  const f = fixture(t);
  installA(f);
  const entries = ['auriga-desktop.cmd', 'rollback.cmd'];
  const present = () =>
    entries.every((name) => existsSync(join(f.root, 'bin', name)));
  const seen = [];
  const b = buildPayload(f.base, { name: 'b', pluginVersion: '1.1.0' });
  assert.throws(
    () =>
      install({
        payload: b.dir,
        root: f.root,
        dataHome: f.dataHome,
        smoke: noSmoke,
        fault(p) {
          seen.push([p, present()]);
          if (p === 'launcher-file') throw new CrashError('crash mid-way');
        },
      }),
    CrashError,
  );
  assert.ok(seen.length > 0);
  assert.deepEqual(
    seen.filter(([, ok]) => !ok),
    [],
  );
  // Crashed with the first launcher already new and the second still old:
  // every entry point still exists and recover() puts the old set back.
  assert.match(launcher(f.root), /rem b/);
  assert.ok(present());
  recover(f.root);
  assert.ok(present());
  assert.match(launcher(f.root), /rem a/);
  assert.equal(text(join(f.root, 'bin', 'rollback.cmd')), 'rem rollback a');
});

test('a different data directory is refused for an existing installation', (t) => {
  const f = fixture(t);
  const a = installA(f);
  const before = snapshot(f);
  const other = join(f.base, 'elsewhere');
  const b = buildPayload(f.base, { name: 'b', pluginVersion: '1.1.0' });
  assert.throws(
    () =>
      install({
        payload: b.dir,
        root: f.root,
        dataHome: other,
        smoke: noSmoke,
      }),
    /already uses the data directory.*moving data is not supported/,
  );
  assert.deepEqual(snapshot(f), before);
  assert.equal(existsSync(other), false);
  assert.equal(readState(f.root).current, a.id);
  // The same directory written differently is fine.
  const again = install({
    payload: b.dir,
    root: f.root,
    dataHome: join(f.dataHome, '..', 'home'),
    smoke: noSmoke,
  });
  assert.equal(again.upgraded, true);
});

// --------------------------------------------- distributed upstream/pnpm files

const TREE_TAMPER = [
  [
    'a modified upstream DSH file',
    (p) =>
      writeFileSync(
        join(p.dir, 'upstream/app/node_modules/@deepseek-ai/dsh/index.js'),
        'process.exit(0) // tampered',
      ),
  ],
  [
    'an extra file in the upstream tree',
    (p) => writeFileSync(join(p.dir, 'upstream/app/node_modules/evil.js'), 'x'),
  ],
  [
    'a removed upstream file',
    (p) =>
      rmSync(
        join(p.dir, 'upstream/app/node_modules/@deepseek-ai/dsh/package.json'),
      ),
  ],
  [
    'a modified pnpm file',
    (p) =>
      writeFileSync(
        join(p.dir, 'tools/pnpm/node_modules/pnpm/package.json'),
        '{"name":"pnpm","version":"11.28.5","x":1}',
      ),
  ],
  [
    'an extra file in the pnpm tree',
    (p) => writeFileSync(join(p.dir, 'tools/pnpm/node_modules/evil.js'), 'x'),
  ],
];

for (const [name, mutate] of TREE_TAMPER) {
  test(`install rejects ${name} and leaves nothing behind`, (t) => {
    const f = fixture(t);
    const rebuilt = buildPayload(f.base, { name: 'a' });
    mutate(rebuilt);
    assert.throws(
      () =>
        install({
          payload: rebuilt.dir,
          root: f.root,
          dataHome: f.dataHome,
          smoke: noSmoke,
        }),
      /distributed files differ from the manifest|upstream dsh package missing/,
    );
    assert.equal(existsSync(join(f.root, 'install.json')), false);
    const versions = join(f.root, 'versions');
    assert.deepEqual(existsSync(versions) ? readdirSync(versions) : [], []);
  });
}

test('an upstream file changed after installation is replaced when the package is installed again', (t) => {
  const f = fixture(t);
  const a = put(f, { name: 'a' });
  writeFileSync(
    join(
      f.root,
      'versions',
      a.id,
      'upstream/app/node_modules/@deepseek-ai/dsh/package.json',
    ),
    '{"version":"0.3.0-rc.3","tampered":true}',
  );
  put(f, { name: 'a' });
  assert.equal(
    JSON.parse(
      text(
        join(
          f.root,
          'versions',
          a.id,
          'upstream/app/node_modules/@deepseek-ai/dsh/package.json',
        ),
      ),
    ).tampered,
    undefined,
  );
});

test('active shared state prevents rollback into a version without guardian', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  put(f, { name: 'b', pluginVersion: '1.1.0' });
  const before = readState(f.root);
  const directory = join(f.dataHome, 'auriga', 'guardian');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'state.json'),
    JSON.stringify({ guardian: { state: 'active' } }),
  );
  assert.throws(() => rollback({ root: f.root, smoke: noSmoke }));
  assert.deepEqual(readState(f.root), before);
  writeFileSync(
    join(directory, 'state.json'),
    JSON.stringify({ guardian: { state: 'private_only' } }),
  );
  rollback({ root: f.root, smoke: noSmoke });
  assert.equal(readState(f.root).current, before.previous);
});

test('purge removes dedicated data with DSH runtime files, readonly entries, keep-data reinstall, and shell-auth fallback', (t) => {
  const f = fixture(t);
  put(f, { name: 'a' });
  // Simulate files created by DSH / Auriga during normal desktop runs.
  mkdirSync(join(f.dataHome, 'skills'), { recursive: true });
  mkdirSync(join(f.dataHome, 'storages'), { recursive: true });
  writeFileSync(join(f.dataHome, '.anonymous-user-id'), 'anon-1');
  writeFileSync(join(f.dataHome, '.credentials.yaml'), 'cred: 1\n');
  writeFileSync(join(f.dataHome, 'auriga-appearance.json'), '{}');
  const roFile = join(f.dataHome, 'skills', 'readonly.txt');
  writeFileSync(roFile, 'locked');
  chmodSync(roFile, 0o444);

  // Keep-data uninstall followed by reinstalling into the exact same root
  // must retain exclusive ownership so a subsequent purge still removes data.
  assert.equal(uninstall({ root: f.root, purgeData: false }).dataKept, true);
  assert.equal(existsSync(f.dataHome), true);
  put(f, { name: 'b' });

  const localAppData = process.env.LOCALAPPDATA;
  const fakeLocalAppData = join(f.base, 'localappdata');
  const installHash = createHash('sha256')
    .update(resolve(f.root))
    .digest('hex')
    .slice(0, 16);
  const fallbackDir = join(
    fakeLocalAppData,
    'Auriga DSH',
    'shell-auth-local',
    installHash,
    'vault',
  );
  const rootLockHash = createHash('sha256')
    .update(resolve(f.root).toLowerCase())
    .digest('hex')
    .slice(0, 24);
  const staleLockDir = join(
    fakeLocalAppData,
    'AurigaDesktop',
    'locks',
    `auriga-desktop-update-state-${rootLockHash}.lock`,
  );
  if (process.platform === 'win32') {
    mkdirSync(fallbackDir, { recursive: true });
    writeFileSync(join(fallbackDir, 'credentials.dpapi'), 'stale');
    mkdirSync(staleLockDir, { recursive: true });
    process.env.LOCALAPPDATA = fakeLocalAppData;
    t.after(() => {
      if (localAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = localAppData;
    });
  }

  const result = uninstall({ root: f.root, purgeData: true });
  assert.equal(result.dataKept, false);
  assert.equal(existsSync(f.dataHome), false);
  if (process.platform === 'win32') {
    assert.equal(existsSync(dirname(fallbackDir)), false);
    assert.equal(existsSync(join(fakeLocalAppData, 'Auriga DSH')), false);
    assert.equal(existsSync(staleLockDir), false);
    assert.equal(
      existsSync(join(fakeLocalAppData, 'AurigaDesktop', 'locks')),
      false,
    );
  }
});

test('classifyLaunchError separates vault ACL failures from generic broker_start_failed', () => {
  assert.deepEqual(
    classifyLaunchError(
      new Error('secure failed (secure:access_denied)'),
      'shell_auth_start',
    ),
    { reason: 'vault_acl_failed' },
  );
  assert.deepEqual(
    classifyLaunchError(new Error('wrong directory owner'), 'shell_auth_start'),
    { reason: 'vault_acl_failed' },
  );
  assert.deepEqual(
    classifyLaunchError(
      new Error('unrelated secure transport error'),
      'shell_auth_start',
    ),
    { reason: 'broker_start_failed' },
  );
});

test('a locked versions directory preserves the first install failure through rollback and cleanup', (t) => {
  const f = fixture(t);
  const original = Object.assign(new Error('fixture smoke failed'), {
    code: 'desktop.smoke_failed',
  });
  const remove = fs.rmSync;
  let locked = false;
  const mocked = t.mock.method(fs, 'rmSync', (target, opts) => {
    if (
      locked &&
      (target === join(f.root, 'versions') ||
        dirname(target) === join(f.root, 'versions'))
    )
      throw Object.assign(new Error('fixture directory busy'), {
        code: 'EPERM',
      });
    return remove(target, opts);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () =>
        put(
          f,
          { name: 'a' },
          {
            smoke() {
              locked = true;
              throw original;
            },
          },
        ),
      (error) => {
        assert.equal(error.code, 'EPERM');
        assert.equal(error.cause.cause, original);
        const message = formatErrorChain(error);
        assert.match(message, /first installation cleanup failed/);
        assert.match(message, /installation rollback failed/);
        assert.match(message, /desktop.smoke_failed.*fixture smoke failed/);
        return true;
      },
    );
    assert.equal(existsSync(join(f.root, 'install.json')), false);
    assert.equal(existsSync(join(f.root, 'current.txt')), false);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});
