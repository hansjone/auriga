import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setImmediate as settleEvents } from 'node:timers/promises';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { BRAND_NAME } from '../runtime/brand.mjs';
import {
  diagnoseStartup,
  install,
  readState,
  rollback,
} from '../runtime/core.mjs';
import { launchLogPath } from '../runtime/launch-log.mjs';
import { SITE_TRUST_TYPE } from '../runtime/platform-site-trust.mjs';
import { canonical } from '../runtime/release.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

const records = (text) =>
  text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

for (const code of [
  'desktop.smoke_failed',
  'unexpected_failure',
  'desktop.private_token',
])
  test(`launch logs only the safe update failure notice: ${code}`, async (t) => {
    const base = tempBase(t),
      root = join(base, 'app'),
      dataHome = join(base, 'home'),
      runtime = join(base, 'runtime');
    const payload = buildPayload(base);
    install({ payload: payload.dir, root, dataHome, smoke: () => {} });
    const before = readState(root);

    // Exercise the unmodified launch implementation. Only its unrelated OS,
    // supervisor and DSH boundaries are isolated; no processes are started.
    cpSync(new URL('../runtime/', import.meta.url), runtime, {
      recursive: true,
    });
    writeFileSync(
      join(runtime, 'process-tree.mjs'),
      `export class ProcessTree {
        record = { children: [] };
        singleton() { return () => {}; }
        async stopTree() {}
      }
      export function assertNTFS() {}
      export function processIdentity() { return null; }
      export function sameProcess() { return false; }
      export function notifySharedRestart() {}`,
    );
    writeFileSync(
      join(runtime, 'supervisor.mjs'),
      `export class Supervisor {
        guardian = { read: () => null };
        async prepareForUpdate() {}
        async prepare() {}
        async reconcile() {}
      }
      export function packagedTrust() { return {}; }`,
    );
    writeFileSync(
      join(runtime, 'desktop-supervision.mjs'),
      'export async function superviseDsh() { return 0; }',
    );
    writeFileSync(
      join(runtime, 'resource-plugins.mjs'),
      'export function resourcePluginControl() { return {}; }',
    );
    const sensitive = 'PRIVATE_UPSTREAM_CONFIG_' + randomUUID();
    writeFileSync(
      join(runtime, 'update.mjs'),
      `export async function applyPending() {
        throw Object.assign(new Error(${JSON.stringify(sensitive)}, {
          cause: new Error('PRIVATE_UPSTREAM_CAUSE')
        }), {
          code: ${JSON.stringify(code)},
          ...( ${JSON.stringify(code)} === 'desktop.private_token' && {
            updateFailure: { code: 'desktop.private_token', stage: 'PRIVATE_STAGE', pathCategory: 'PRIVATE_PATH', token: 'PRIVATE_TOKEN' }
          })
        });
      }`,
    );
    const { launch } = await import(pathToFileURL(join(runtime, 'core.mjs')));
    const errors = [];
    t.mock.method(console, 'error', (...args) => errors.push(args));

    assert.equal(await launch({ root }), 0);
    const expected =
      `${BRAND_NAME} 更新失败，已保留旧版。` +
      (code === 'desktop.smoke_failed'
        ? '[desktop.smoke_failed]'
        : '[updateFailed/unknown]');
    // Both startup and post-exit application must retain the same safe output.
    assert.deepEqual(errors, [[expected], [expected]]);
    assert.ok(!JSON.stringify(errors).includes(sensitive));
    assert.ok(!JSON.stringify(errors).includes('PRIVATE_UPSTREAM_CAUSE'));
    const file = launchLogPath(dataHome);
    const text = readFileSync(file, 'utf8');
    for (const secret of [
      sensitive,
      'PRIVATE_UPSTREAM_CAUSE',
      'desktop.private_token',
      'PRIVATE_STAGE',
      'PRIVATE_TOKEN',
    ])
      assert.ok(!text.includes(secret));
    const entries = records(text);
    assert.equal(new Set(entries.map((entry) => entry.launch_id)).size, 1);
    const failures = entries.filter((entry) => entry.phase === 'fail');
    assert.deepEqual(
      failures.map(({ stage, reason, code: loggedCode }) => [
        stage,
        reason,
        loggedCode,
      ]),
      Array.from({ length: 2 }, () => [
        'pending_update',
        code === 'desktop.smoke_failed'
          ? 'update_smoke_failed'
          : 'update_failed',
        code === 'desktop.smoke_failed' ? code : undefined,
      ]),
    );
    assert.equal(entries.at(-1).stage, 'launch_complete');
    const diagnosis = await diagnoseStartup(root);
    assert.equal(diagnosis.core, 'legacy_layout');
    assert.equal(diagnosis.launchLogPath, file);
    assert.equal(diagnosis.recentLaunch.launch_id, entries[0].launch_id);
    assert.equal(diagnosis.recentLaunch.lastFailure.stage, 'pending_update');
    assert.equal(diagnosis.recentLaunch.lastFailure.reason, failures[0].reason);
    assert.deepEqual(readState(root), before);
    assert.equal(existsSync(join(root, 'desktop-session.json')), false);
  });

test('launch stops after initial apply when control already requested stop', async (t) => {
  const base = tempBase(t),
    root = join(base, 'app'),
    dataHome = join(base, 'home'),
    runtime = join(base, 'runtime');
  const payload = buildPayload(base);
  install({ payload: payload.dir, root, dataHome, smoke: () => {} });

  cpSync(new URL('../runtime/', import.meta.url), runtime, {
    recursive: true,
  });
  writeFileSync(
    join(runtime, 'process-tree.mjs'),
    `export class ProcessTree {
      record = { children: [] };
      singleton() { return () => {}; }
      async stopTree() {}
    }
    export function assertNTFS() {}
    export function processIdentity() { return null; }
    export function sameProcess() { return false; }
    export function notifySharedRestart() {}`,
  );
  writeFileSync(
    join(runtime, 'supervisor.mjs'),
    `export class Supervisor {
      guardian = { read: () => null };
      async prepareForUpdate() {}
        async prepare() {}
      async reconcile() { throw new Error('should not reconcile after stop'); }
    }
    export function packagedTrust() { return {}; }`,
  );
  writeFileSync(
    join(runtime, 'desktop-supervision.mjs'),
    'export async function superviseDsh() { throw new Error("should not start dsh after stop"); }',
  );
  writeFileSync(
    join(runtime, 'resource-plugins.mjs'),
    'export function resourcePluginControl() { return {}; }',
  );
  writeFileSync(
    join(runtime, 'update.mjs'),
    `export let calls = 0;
    export async function applyPending() {
      calls++;
      return false;
    }`,
  );
  const { launch } = await import(pathToFileURL(join(runtime, 'core.mjs')));
  const updateMod = await import(pathToFileURL(join(runtime, 'update.mjs')));
  const events = [];
  const control = {
    requested: true,
    on() {},
    report(event) {
      events.push(event);
    },
  };
  assert.equal(await launch({ root, control }), 0);
  assert.equal(updateMod.calls, 1);
  assert.equal(events.length, 0);
});

test('launch correlates a Broker failure and a real superviseDsh nonzero child outcome', async (t) => {
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  const runtime = join(base, 'runtime');
  const secret = 'DO_NOT_WRITE_' + randomUUID();
  const payload = buildPayload(base, {
    shellAuth: `
    export async function startDesktopAuth() {
      throw Object.assign(new Error(${JSON.stringify(secret)}, {
        cause: new Error('BROKER_PRIVATE_CAUSE'),
      }), { code: 'EADDRINUSE', aurigaStartupStage: 'broker' });
    }
  `,
  });
  install({ payload: payload.dir, root, dataHome, smoke: () => {} });
  const file = launchLogPath(dataHome);
  assert.equal((await diagnoseStartup(root)).recentLaunch, null);
  cpSync(new URL('../runtime/', import.meta.url), runtime, { recursive: true });
  writeFileSync(
    join(runtime, 'process-tree.mjs'),
    `
    export class ProcessTree {
      record = { children: [] };
      singleton() { return () => {}; }
      attach() {}
      refresh() {}
      async stopTree() {}
    }
    export function primeStartupProbe() { return false; }
    export function assertNTFS() {
      if (process.env.AURIGA_TEST_PYTHON_MODIFIED === '1')
        throw Object.assign(new Error('PRIVATE_PYTHON_PATH'), { code: 'desktop.python_runtime_modified' });
    }
    export function processIdentity() { return null; }
    export function sameProcess() { return false; }
    export function notifySharedRestart() {}
  `,
  );
  writeFileSync(
    join(runtime, 'supervisor.mjs'),
    `
    export class Supervisor {
      guardian = { read: () => null };
      async prepareForUpdate() {}
      async prepare() {}
      async reconcile() {}
    }
    export function packagedTrust() { return {}; }
  `,
  );
  renameSync(
    join(runtime, 'desktop-supervision.mjs'),
    join(runtime, 'real-supervision.mjs'),
  );
  writeFileSync(
    join(runtime, 'desktop-supervision.mjs'),
    `
    import { EventEmitter } from 'node:events';
    import { superviseDsh as supervise } from './real-supervision.mjs';
    let scenario;
    export function selectScenario(value) { scenario = value; }
    export const superviseDsh = (options) => supervise({
      ...options,
      poll: async () => {},
      start() {
        if (scenario === 'sync')
          throw new Error('PRIVATE_SYNC_SPAWN');
        const child = new EventEmitter();
        if (scenario === 'async') {
          setImmediate(() => child.emit('error', Object.assign(new Error('PRIVATE_ASYNC_SPAWN'), { code: 'ETIMEDOUT' })));
          return child;
        }
        child.pid = process.pid;
        if (scenario === 'rapid') options.tree.attach = () => {
          throw new Error('DSH exited before process identity was recorded');
        };
        setImmediate(() => child.emit('exit', 42, null));
        return child;
      },
    });
  `,
  );

  const { launch, openVersionSession } = await import(
    pathToFileURL(join(runtime, 'core.mjs'))
  );
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  assert.equal(
    await launch({ root, args: ['--token', 'PRIVATE_ARG_VALUE'] }),
    42,
  );
  const text = readFileSync(file, 'utf8');
  for (const privateText of [
    secret,
    'BROKER_PRIVATE_CAUSE',
    'PRIVATE_ARG_VALUE',
  ])
    assert.ok(!(text + JSON.stringify(errors)).includes(privateText));
  const entries = records(text);
  assert.equal(new Set(entries.map(({ launch_id }) => launch_id)).size, 1);
  for (const stage of [
    'singleton',
    'ntfs_check',
    'pending_update',
    'guardian_prepare',
    'shell_auth_start',
    'dsh_supervise',
    'dsh_spawn',
    'dsh_exit',
    'dsh_cleanup',
  ])
    assert.ok(
      entries.some((entry) => entry.stage === stage && entry.phase === 'start'),
      stage,
    );
  assert.ok(
    entries.some(
      ({ stage, phase, code, reason }) =>
        stage === 'shell_auth_start' &&
        phase === 'fail' &&
        code === 'EADDRINUSE' &&
        reason === 'port_in_use',
    ),
  );
  assert.ok(
    entries.some(
      ({ stage, phase, reason, exit_code, version }) =>
        stage === 'dsh_exit' &&
        phase === 'fail' &&
        reason === 'dsh_nonzero_exit' &&
        exit_code === 42 &&
        version === payload.manifest.bundleVersion,
    ),
  );
  assert.equal(entries.at(-1).stage, 'launch_failed');
  const volume = entries.filter(({ stage }) => stage === 'ntfs_check');
  assert.equal(volume.filter(({ phase }) => phase === 'ok').length, 1);
  assert.ok(
    volume.some(
      ({ phase, reason }) => phase === 'exit' && reason === 'probe_skipped',
    ),
  );

  const { selectScenario } = await import(
    pathToFileURL(join(runtime, 'desktop-supervision.mjs'))
  );
  for (const [scenario, reason, code] of [
    ['sync', 'dsh_spawn_failed'],
    ['async', 'dsh_start_timeout', 'ETIMEDOUT'],
    ['rapid', 'dsh_spawn_failed'],
  ]) {
    selectScenario(scenario);
    await assert.rejects(launch({ root }));
    await settleEvents();
    const recent = (await diagnoseStartup(root)).recentLaunch;
    assert.deepEqual(recent.lastFailure, {
      stage: 'dsh_spawn',
      reason,
      ...(code && { code }),
    });
    if (scenario === 'rapid')
      assert.ok(
        recent.stages.some(
          (event) => event.stage === 'dsh_exit' && event.exit_code === 42,
        ),
      );
  }
  selectScenario(undefined);
  const cli = (env = {}) =>
    spawnSync(
      process.execPath,
      [join(runtime, 'cli.mjs'), 'launch', '--root', root],
      {
        env: { ...process.env, ...env },
        encoding: 'utf8',
        timeout: 15000,
      },
    );
  const python = cli({ AURIGA_TEST_PYTHON_MODIFIED: '1' });
  assert.equal(python.status, 1, python.error?.message);
  assert.equal(
    python.stderr.trim(),
    `${BRAND_NAME} 启动失败。[desktop.python_runtime_modified]`,
  );

  const held = openVersionSession(root, { launching: true });
  try {
    const duplicate = cli();
    assert.equal(duplicate.status, 1, duplicate.error?.message);
    assert.equal(
      duplicate.stderr.trim(),
      `${BRAND_NAME} 启动失败。[desktop.in_use]`,
    );
    await assert.rejects(launch({ root }), { code: 'desktop.in_use' });
  } finally {
    held.close();
  }
  let recent = (await diagnoseStartup(root)).recentLaunch;
  assert.notEqual(recent.launch_id, entries[0].launch_id);
  assert.deepEqual(recent.lastFailure, {
    stage: 'singleton',
    reason: 'instance_running',
    code: 'desktop.in_use',
  });

  // An ordinary directory occupying the log filename makes the sink fail.
  renameSync(file, file + '.saved');
  mkdirSync(file);
  assert.equal(await launch({ root }), 42);
  recent = (await diagnoseStartup(root)).recentLaunch;
  assert.equal(recent, null);
});

test('launch CLI keeps lock access diagnostics and probe stderr off the terminal', (t) => {
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
  const local = join(base, 'PRIVATE_LOCK_LOCATION');
  const payload = buildPayload(base);
  install({ payload: payload.dir, root, dataHome, smoke: () => {} });
  mkdirSync(local);
  const preload = join(base, 'fault.mjs');
  writeFileSync(
    preload,
    `
    import fs from 'node:fs';
    import child from 'node:child_process';
    import { basename } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    if (process.env.AURIGA_TEST_STARTUP_FAULT === 'lock') {
      const mkdir = fs.mkdirSync;
      fs.mkdirSync = (path, ...args) => {
        if (basename(path).startsWith('auriga-lock-claim-'))
          throw Object.assign(new Error('PRIVATE_ACCOUNT PRIVATE_ACL'), { code: 'EACCES' });
        return mkdir(path, ...args);
      };
    } else {
      const run = child.execFileSync;
      child.execFileSync = (file, args, options) =>
        file === 'powershell.exe'
          ? run(process.execPath, ['-e', "console.error('PRIVATE_PROBE_STDERR'); process.exit(17)"], options)
          : run(file, args, options);
    }
    syncBuiltinESMExports();
  `,
  );
  const invoke = (fault) =>
    spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, cli, 'launch', '--root', root],
      {
        env: {
          ...process.env,
          AURIGA_TEST_STARTUP_FAULT: fault,
          LOCALAPPDATA: local,
          USERNAME: 'PRIVATE_ACCOUNT',
        },
        encoding: 'utf8',
        timeout: 20000,
      },
    );
  const locked = invoke('lock');
  assert.equal(locked.status, 1, locked.error?.message);
  assert.equal(
    locked.stderr.trim(),
    `${BRAND_NAME} 启动失败。[desktop.lock_access_denied]`,
  );
  if (process.platform === 'win32') {
    const failedProbe = invoke('probe');
    assert.equal(failedProbe.status, 1, failedProbe.error?.message);
    assert.equal(
      failedProbe.stderr.trim(),
      `${BRAND_NAME} 启动失败。[volume_check_failed]`,
    );
  }
});

test('launch accepts upgraded signed site packages with large manifests and stays quiet for unused shared skills', async (t) => {
  const base = tempBase(t),
    root = join(base, 'app'),
    dataHome = join(base, 'home'),
    runtime = join(base, 'runtime');
  const origin = 'https://example.com';
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const smoke = () => {};
  const installSite = (version, size) => {
    const policy = {
      type: SITE_TRUST_TYPE,
      version,
      origin,
      roots: [rootCertificates[0]],
    };
    const payload = buildPayload(base, {
      name: version,
      pluginVersion: version,
      releasePublicKey: publicKey.export({ type: 'spki', format: 'pem' }),
      siteTrust: {
        ...policy,
        signature: sign(
          null,
          Buffer.from(canonical(policy)),
          privateKey,
        ).toString('base64url'),
      },
    });
    // Use the two field report sizes on top of otherwise valid package data.
    writeFileSync(
      join(payload.dir, 'manifest.json'),
      JSON.stringify(payload.manifest, null, 2).padEnd(size, ' '),
    );
    return install({
      payload: payload.dir,
      root,
      dataHome,
      platformOrigin: origin,
      smoke,
    });
  };
  installSite('0.1.44', 2_095_469);
  const upgraded = installSite('0.1.45', 2_098_082);
  cpSync(new URL('../runtime/', import.meta.url), runtime, { recursive: true });
  writeFileSync(
    join(runtime, 'process-tree.mjs'),
    `export class ProcessTree {
      record = { children: [] };
      singleton() { return () => {}; }
      async stopTree() {}
    }
    export function assertNTFS() {}
    export function processIdentity() { return null; }
    export function sameProcess() { return false; }
    export let notices = 0;
    export function notifySharedRestart() { notices++; }`,
  );
  writeFileSync(
    join(runtime, 'supervisor.mjs'),
    `export let unused = true;
    export function simulateDisable() { unused = false; }
    export class Supervisor {
      privateOnly = true;
      guardian = { read: () => unused ? null : { guardian: { state: 'private_only' } } };
      async prepareForUpdate() {}
      async prepare() {}
      async reconcile() { return { privateOnly: true, sharedSkillsUnused: unused }; }
    }
    export function packagedTrust() { return null; }`,
  );
  writeFileSync(
    join(runtime, 'desktop-supervision.mjs'),
    'export async function superviseDsh() { return 0; }',
  );
  const load = (path) => import(pathToFileURL(join(runtime, path)));
  const [{ launch }, processTree, supervisor] = await Promise.all([
    load('core.mjs'),
    load('process-tree.mjs'),
    load('supervisor.mjs'),
  ]);

  assert.equal(await launch({ root }), 0);
  assert.equal(await launch({ root }), 0);
  assert.equal(processTree.notices, 0);
  supervisor.simulateDisable();
  assert.equal(await launch({ root }), 0);
  assert.equal(processTree.notices, 0);
  installSite('0.1.46', 2_098_082);
  assert.equal(rollback({ root, smoke }).current, upgraded.id);
});
