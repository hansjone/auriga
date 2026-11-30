import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { install } from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

for (const scenario of ['no-update', 'update-failed', 'writers-alive']) {
  test(`startup repair boundary: ${scenario}`, async (t) => {
    const base = tempBase(t),
      root = join(base, 'app'),
      home = join(base, 'home');
    const runtime = join(base, 'runtime');
    const payload = buildPayload(base);
    install({ payload: payload.dir, root, dataHome: home, smoke: () => {} });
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
      export function sameProcess(){return false;} export function notifyPrivateOnly(){}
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
      export async function applyPending(){calls.push('update');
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
        : ['writers', 'update', 'isolate'],
    );
    assert.ok(!JSON.stringify(errors).includes('SECRET'));
    assert.equal(existsSync(join(root, 'desktop-session.json')), false);
  });
}
