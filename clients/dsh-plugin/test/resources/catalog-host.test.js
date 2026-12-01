import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogHost } from '../../src/resources/catalog-host.js';

function createStrictCordisContext() {
  /** @type {Map<string, Array<(scoped: any) => void>>} */
  const listeners = new Map();
  const ctx = {
    inject(deps, callback) {
      const key = deps.join(',');
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(callback);
    },
    emitService(name, impl) {
      /** @type {Array<() => void>} */
      const disposers = [];
      const scoped = {
        [name]: impl,
        effect(fn) {
          const dispose = fn();
          if (typeof dispose === 'function') disposers.push(dispose);
        },
      };
      for (const cb of listeners.get(name) ?? []) cb(scoped);
      return () => {
        for (const fn of disposers) fn();
      };
    },
  };
  Object.defineProperty(ctx, 'skills', {
    get() {
      throw new Error('cannot get property "skills" without inject');
    },
  });
  Object.defineProperty(ctx, 'sessionController', {
    get() {
      throw new Error('cannot get property "sessionController" without inject');
    },
  });
  return ctx;
}

test('catalogHost binds Cordis skills via inject and tracks load/dispose lifecycle', async () => {
  const ctx = createStrictCordisContext();
  const host = catalogHost(ctx);

  // Before skills service is ready: no Cordis getter throw; inspect reports unknown.
  assert.deepEqual(await host.inspect('auriga-icenter'), [
    { provider: 'unknown' },
  ]);
  await assert.rejects(() => host.list(), { code: 'resource.apply_failed' });

  // After skills service is injected: inspect detects same-name skill and list succeeds.
  const dispose = ctx.emitService('skills', {
    async list() {
      return [
        {
          name: 'auriga-icenter',
          provider: 'filesystem',
          path: '/skills/auriga-icenter/SKILL.md',
        },
      ];
    },
  });

  assert.deepEqual(await host.inspect('auriga-icenter'), [
    { provider: 'filesystem', path: '/skills/auriga-icenter/SKILL.md' },
  ]);
  const listed = await host.list();
  assert.equal(listed.complete, true);
  assert.equal(listed.skills.length, 1);
  assert.equal(listed.skills[0].name, 'auriga-icenter');

  // After skills service is disposed: host releases reference cleanly.
  dispose();
  assert.deepEqual(await host.inspect('auriga-icenter'), [
    { provider: 'unknown' },
  ]);
  await assert.rejects(() => host.list(), { code: 'resource.apply_failed' });
});
