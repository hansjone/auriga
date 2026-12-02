import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { BRAND_NAME } from '../runtime/brand.mjs';
import { install, readState } from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

for (const code of ['desktop.smoke_failed', 'unexpected_failure'])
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
        }), { code: ${JSON.stringify(code)} });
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
