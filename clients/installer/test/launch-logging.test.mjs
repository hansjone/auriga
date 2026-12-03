import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { BRAND_NAME } from '../runtime/brand.mjs';
import { diagnoseStartup, install, readState } from '../runtime/core.mjs';
import { launchLogPath } from '../runtime/launch-log.mjs';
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
      export function notifyPrivateOnly() {}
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
    export function notifyPrivateOnly() {}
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
    export function assertNTFS() {}
    export function processIdentity() { return null; }
    export function sameProcess() { return false; }
    export function notifyPrivateOnly() {}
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
    export const superviseDsh = (options) => supervise({
      ...options,
      poll: async () => {},
      start() {
        const child = new EventEmitter();
        child.pid = process.pid;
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

  const held = openVersionSession(root, { launching: true });
  try {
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

test('launch stays quiet for unused shared skills and warns for an actual disable', async (t) => {
  const base = tempBase(t),
    root = join(base, 'app'),
    dataHome = join(base, 'home'),
    runtime = join(base, 'runtime');
  const payload = buildPayload(base);
  install({ payload: payload.dir, root, dataHome, smoke: () => {} });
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
    export function notifyPrivateOnly() { notices++; }
    export function notifySharedRestart() {}`,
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
  assert.equal(processTree.notices, 1);
});
