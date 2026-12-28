import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { catalogHost } from '../../src/resources/catalog-host.js';
import { createResourceHandler } from '../../src/resources/channel.js';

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

test('only a portal can signal directory swaps, without creating an alternate skill source', async () => {
  const ctx = createStrictCordisContext();
  const host = catalogHost(ctx, true);
  const desktop = catalogHost(ctx);
  let provider;
  let count = 0;
  const attach = (step) =>
    ctx.emitService('skills', {
      async list() {
        return [];
      },
      registerProvider(factory) {
        provider = factory({ invalidate: () => (count += step) });
      },
    });
  assert.equal(host.directoryChanged(), false);
  const first = attach(1);
  assert.deepEqual(await provider.list(), []);
  assert.equal(await provider.get(), undefined);
  assert.equal(desktop.directoryChanged(), false);
  assert.equal(host.directoryChanged(), true);
  assert.equal(count, 1);
  const second = attach(10);
  first();
  assert.equal(host.directoryChanged(), true);
  second();
  assert.equal(host.directoryChanged(), false);
  assert.equal(count, 11);
});

test('only the portal resource channel registers a change signal, without probing login', () => {
  for (const desktopSubmission of [true, undefined, false]) {
    const ctx = createStrictCordisContext();
    let registrations = 0;
    createResourceHandler({
      auth: { requestRejection: () => 401 },
      current() {
        assert.fail('runtime lookup before a request');
      },
      ctx,
      desktopSubmission,
    });
    ctx.emitService('skills', {
      registerProvider(factory) {
        registrations++;
        factory({ invalidate() {} });
      },
    });
    assert.equal(registrations, desktopSubmission === false ? 1 : 0);
  }
});

test('an unavailable change signal leaves native discovery intact', async () => {
  const ctx = createStrictCordisContext();
  const host = catalogHost(ctx, true);
  const unavailable = () => {
    throw new Error('provider unavailable');
  };
  for (const registerProvider of [
    undefined,
    unavailable,
    (create) => create({ invalidate: unavailable }),
  ]) {
    const dispose = ctx.emitService('skills', {
      registerProvider,
      async list() {
        return [{ name: 'existing', provider: 'filesystem' }];
      },
    });
    assert.equal(host.directoryChanged(), false);
    assert.equal((await host.list()).skills[0].name, 'existing');
    dispose();
  }
});

test('catalogHost observes skills with the Desktop launcher outside the app module tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auriga-catalog-host-'));
  const originalEntry = process.argv[1];
  try {
    const modules = join(root, 'upstream', 'app', 'node_modules');
    const scopeDir = join(modules, '@deepseek-ai', 'dsh-scope');
    const resources = join(modules, 'auriga-dsh', 'src', 'resources');
    await mkdir(scopeDir, { recursive: true });
    await mkdir(resources, { recursive: true });
    await writeFile(
      join(scopeDir, 'package.json'),
      JSON.stringify({ exports: './index.mjs' }),
    );
    await writeFile(
      join(scopeDir, 'index.mjs'),
      'export const scopeOf = ctx => ctx.scope;',
    );
    await writeFile(
      join(modules, 'auriga-dsh', 'package.json'),
      '{"type":"module"}',
    );
    for (const name of ['catalog-host.js', 'trust.js', 'json.js'])
      await copyFile(
        new URL(`../../src/resources/${name}`, import.meta.url),
        join(resources, name),
      );
    const { catalogHost: desktopHost } = await import(
      pathToFileURL(join(resources, 'catalog-host.js')).href
    );
    const scope = {};
    process.argv[1] = join(root, 'auriga', 'runtime', 'desktop-dsh.mjs');
    const skill = {
      name: 'auriga-icenter',
      provider: 'auriga-shared',
      path: join(root, 'auriga-icenter', 'SKILL.md'),
    };
    const host = desktopHost({
      skills: {
        list(options) {
          assert.equal(options.scope, scope);
          return [skill];
        },
        get(name, options) {
          assert.equal(name, skill.name);
          assert.equal(options.scope, scope);
          return { content: 'hello' };
        },
      },
      sessionController: {
        create({ agentPreset }) {
          assert.equal(agentPreset, 'standard');
          return { sessionId: 'new-session' };
        },
        resolveAgent(id) {
          assert.equal(id, 'new-session');
          return { agent: { ctx: { scope } } };
        },
      },
    });
    assert.deepEqual(await host.observe(skill.name), {
      state: 'observed',
      provider: skill.provider,
      path: skill.path,
      sessionId: 'new-session',
      contentDigest:
        'sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    });
  } finally {
    process.argv[1] = originalEntry;
    await rm(root, { recursive: true, force: true });
  }
});
