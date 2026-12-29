import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CrashError, install } from '../runtime/core.mjs';
import { verifyPackage } from '../runtime/verify.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

for (const scenario of [
  'no-update',
  'update-failed',
  'writers-alive',
  'repair-incomplete',
  'repair-valid',
]) {
  test(`startup repair boundary: ${scenario}`, async (t) => {
    const base = tempBase(t),
      root = join(base, 'app'),
      home = join(base, 'home');
    const runtime = join(base, 'runtime');
    const payload = buildPayload(base);
    const options = {
      payload: payload.dir,
      root,
      dataHome: home,
      smoke: () => {},
    };
    install(options);
    const incomplete = scenario === 'repair-incomplete';
    const repairing = incomplete || scenario === 'repair-valid';
    const dir = join(root, 'versions', payload.id);
    const pnpm = join(dir, 'tools/pnpm/node_modules/pnpm/package.json');
    if (repairing) {
      if (incomplete) rmSync(pnpm);
      else {
        // Keep startup verification valid, but force a full tree repair.
        // The extra marker distinguishes two manifests with the same ID.
        const file = join(dir, 'manifest.json');
        const old = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(
          file,
          JSON.stringify({ ...old, fixtureMarker: 'restored' }),
        );
        writeFileSync(
          join(dir, 'tools/pnpm/node_modules/pnpm/extra.txt'),
          'extra',
        );
        assert.equal(verifyPackage(dir, { trees: false }).id, payload.id);
      }
      assert.throws(
        () =>
          install({
            ...options,
            fault(stage) {
              if (stage === 'after-apply') throw new CrashError(stage);
            },
          }),
        CrashError,
      );
      assert.equal(verifyPackage(dir).id, payload.id);
      assert.ok(existsSync(join(root, 'txn.json')));
    }
    cpSync(new URL('../runtime/', import.meta.url), runtime, {
      recursive: true,
    });
    writeFileSync(join(runtime, 'trace.mjs'), 'export const calls = [];');
    writeFileSync(
      join(runtime, 'resource-plugins.mjs'),
      'export function resourcePluginControl(){return {};}',
    );
    writeFileSync(
      join(runtime, 'process-tree.mjs'),
      `
      export class ProcessTree { record={children:[]}; singleton(){return ()=>{};} async stopTree(){} }
      export function assertNTFS(){} export function processIdentity(){return null;}
      export function sameProcess(){return false;}
      export function notifySharedRestart(){}`,
    );
    writeFileSync(
      join(runtime, 'supervisor.mjs'),
      `
      import {calls} from './trace.mjs';
      export class Supervisor {
        guardian={read:()=>null};
        async prepareForUpdate(){calls.push('writers'); ${scenario === 'writers-alive' ? "throw new Error('writers remain alive');" : ''}}
        async prepare(){calls.push('isolate'); throw new Error('isolation failed');}
      }
      export function packagedTrust(){return {};}`,
    );
    writeFileSync(
      join(runtime, 'update.mjs'),
      `
      import {calls} from './trace.mjs';
      export async function applyPending(root, {verifiedCurrentManifest}){calls.push('update');
        if (verifiedCurrentManifest?.fixtureMarker) calls.push(verifiedCurrentManifest.fixtureMarker);
        ${scenario === 'update-failed' ? "throw new Error('SECRET');" : 'return false;'} }`,
    );
    writeFileSync(
      join(runtime, 'desktop-supervision.mjs'),
      `
      export async function superviseDsh(){throw new Error('UNSAFE business launch');}`,
    );
    const { launch } = await import(pathToFileURL(join(runtime, 'core.mjs')));
    const { calls } = await import(pathToFileURL(join(runtime, 'trace.mjs')));
    const errors = [];
    t.mock.method(console, 'error', (...args) => errors.push(args));
    if (incomplete) {
      await assert.rejects(launch({ root }), {
        message: /pnpm version differs/,
        aurigaLaunchStage: 'release_verify',
      });
      assert.deepEqual(calls, ['writers']);
      assert.equal(existsSync(pnpm), false);
    } else {
      await assert.rejects(
        launch({ root }),
        scenario === 'writers-alive'
          ? /writers remain alive/
          : /isolation failed/,
      );
      assert.deepEqual(
        calls,
        scenario === 'writers-alive'
          ? ['writers']
          : repairing
            ? ['writers', 'update', 'restored', 'isolate']
            : ['writers', 'update', 'isolate'],
      );
    }
    assert.equal(existsSync(join(root, 'txn.json')), false);
    assert.ok(!JSON.stringify(errors).includes('SECRET'));
    assert.equal(existsSync(join(root, 'desktop-session.json')), false);
  });
}
