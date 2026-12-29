import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { install, readState, versionDir } from '../runtime/core.mjs';
import { computeId, sha256File, verifyPackage } from '../runtime/verify.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

for (const tampered of [false, true])
  test(`launch repair update ${tampered ? 'rejects tampered runtime before importing it' : 'prepares with the verified new supervisor without legacy plugin control'}`, async (t) => {
    const base = tempBase(t);
    const root = join(base, 'app');
    const dataHome = join(base, 'home');
    const runtime = join(base, 'launch-runtime');
    const eventsFile = join(base, 'events.jsonl');
    writeFileSync(eventsFile, '');
    const record = `import { appendFileSync } from 'node:fs';
        const record = (event) => appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify(event) + '\\n');`;
    const old = buildPayload(base, { name: 'old', pluginVersion: '1.0.0' });
    const next = buildPayload(base, { name: 'new', pluginVersion: '1.1.0' });
    const newModules = {
      'supervisor.mjs': `${record}
          record('new-supervisor-import');
          export class Supervisor {
            guardian = { read: () => null };
            constructor(home, tree, trust, options = {}) {
              if (trust.release !== 'new') throw new Error('old release dependencies');
              if ('plugins' in options || 'release' in options) throw new Error('legacy plugin control must not be supplied');
              record('new-supervisor-construct');
            }
            async prepareForUpdate() { throw new Error('new update boundary must not rerun'); }
            async prepare() { record('new-prepare'); }
            async reconcile() { record('new-reconcile'); }
          }
          export function packagedTrust() { return { release: 'new' }; }`,
      'resource-plugins.mjs': `${record}
          record('new-plugins-import');
          export function resourcePluginControl() {
            record('new-plugins-control');
            throw new Error('legacy plugin control must not run');
          }`,
    };
    // Add test runtime modules to the real manifest BEFORE installation. The
    // production verifier remains intact, including identity and file hashes.
    for (const [name, content] of Object.entries(newModules)) {
      const path = 'auriga/runtime/' + name;
      const file = join(next.dir, path);
      writeFileSync(file, content);
      next.manifest.files.push({
        path,
        size: readFileSync(file).length,
        sha256: sha256File(file),
      });
    }
    next.manifest.id = computeId(next.manifest);
    next.id = next.manifest.id;
    writeFileSync(
      join(next.dir, 'manifest.json'),
      JSON.stringify(next.manifest),
    );
    assert.equal(verifyPackage(next.dir).id, next.id);
    assert.equal(verifyPackage(old.dir).id, old.id);
    install({ payload: old.dir, root, dataHome, smoke: () => {} });

    const retired = join(
      root,
      'versions/.retired-a1111111-2222-4333-8444-555555555555',
    );
    mkdirSync(retired);
    writeFileSync(join(retired, 'old'), 'previously retired');
    // Copy only into the private temporary fixture; isolate OS/process and
    // update transport boundaries, never the launch implementation or verifier.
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
      `${record}
        export class Supervisor {
          guardian = { read: () => null };
          async prepareForUpdate() { record('old-prepareForUpdate'); }
          async prepare() { record('old-prepare'); throw new Error('broken old recovery must not run'); }
          async reconcile() { throw new Error('old reconcile must not run'); }
        }
        export function packagedTrust() { return { release: 'old' }; }`,
    );
    writeFileSync(
      join(runtime, 'resource-plugins.mjs'),
      `${record}
        record('old-plugins-import');
        export function resourcePluginControl() {
          record('old-plugins-control');
          throw new Error('legacy plugin control must not run');
        }`,
    );
    writeFileSync(
      join(runtime, 'desktop-supervision.mjs'),
      `${record}
        import { EventEmitter } from 'node:events';
        import { existsSync } from 'node:fs';
        import { setTimeout as delay } from 'node:timers/promises';
        export async function superviseDsh({attach}) {
          record('supervise');
          const retired = ${JSON.stringify(retired)};
          const child = Object.assign(new EventEmitter(), { connected: true });
          await attach(child);
          if (!existsSync(retired)) throw new Error('cleanup ran before readiness');
          const message = { aurigaDesktop:'runtime-ready', path:${JSON.stringify(versionDir(root, old.id))} };
          child.emit('message', message);
          child.emit('message', message);
          for (let i=0; i<250 && existsSync(retired); i++) await delay(20);
          if (existsSync(retired)) throw new Error('cleanup not triggered');
          if (!existsSync(message.path)) throw new Error('IPC path accepted');
          return 0;
        }`,
    );
    writeFileSync(
      join(runtime, 'update.mjs'),
      `${record}
        import { cpSync, readFileSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        export function logUpdateTiming(root, detail) {
          if (detail.stage === 'runtime-ready') record('runtime-ready');
        }
        let applied = false;
        export async function applyPending(root) {
          if (applied) return false;
          applied = true;
          record('apply');
          const target = join(root, 'versions', ${JSON.stringify(next.id)});
          cpSync(${JSON.stringify(next.dir)}, target, { recursive: true });
          const stateFile = join(root, 'install.json');
          const state = JSON.parse(readFileSync(stateFile, 'utf8'));
          writeFileSync(stateFile, JSON.stringify({ ...state, previous: state.current, current: ${JSON.stringify(next.id)} }));
          writeFileSync(join(root, 'current.txt'), ${JSON.stringify(next.id + '\n')});
          ${tampered ? `writeFileSync(join(target, 'auriga/runtime/supervisor.mjs'), "throw new Error('TAMPERED_MODULE_EXECUTED');");` : ''}
          return true;
        }`,
    );
    const { launch } = await import(pathToFileURL(join(runtime, 'core.mjs')));
    if (tampered) {
      await assert.rejects(
        launch({ root }),
        (error) =>
          /size mismatch|checksum mismatch/.test(error.message) &&
          error.message.includes('auriga/runtime/supervisor.mjs'),
      );
    } else {
      assert.equal(await launch({ root }), 0);
      assert.equal(verifyPackage(versionDir(root, next.id)).id, next.id);
    }
    const events = readFileSync(eventsFile, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(readState(root).current, next.id);
    assert.equal(existsSync(retired), tampered);
    assert.equal(existsSync(join(root, 'desktop-session.json')), false);
    assert.ok(!events.includes('old-prepare'));
    for (const release of ['old', 'new']) {
      assert.ok(!events.includes(`${release}-plugins-import`));
      assert.ok(!events.includes(`${release}-plugins-control`));
    }
    assert.deepEqual(
      events,
      tampered
        ? ['old-prepareForUpdate', 'apply']
        : [
            'old-prepareForUpdate',
            'apply',
            'new-supervisor-import',
            'new-supervisor-construct',
            'new-prepare',
            'new-reconcile',
            'supervise',
            'runtime-ready',
          ],
    );
  });
