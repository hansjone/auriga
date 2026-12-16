import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { inject } from '../../src/plugin.js';
import { installSettings } from '../../src/settings/host.js';
import { request, send } from './http-fixture.js';

const root = process.env.AURIGA_DSH_PUBLIC_PACKAGE_ROOT;
if (process.env.AURIGA_REQUIRE_PUBLIC_HOST === '1' && !root)
  throw new Error('Pinned public host is required');
const skip = !root && 'Requires Cordis from the pinned public host';

// Neither a root Context nor services provided by the settings plugin itself
// enforce the cross-plugin dependency declarations used by the desktop.
async function fixture(t) {
  const req = createRequire(join(root, 'package.json'));
  const { Context } = await import(
    pathToFileURL(req.resolve('@deepseek-ai/cordis'))
  );
  const app = new Context();
  const dir = await mkdtemp(join(tmpdir(), 'network-catalogs-'));
  t.after(async () => {
    await app.fiber.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const supply = (name, value) =>
    app.plugin({
      name: 'provide-' + name,
      apply(ctx) {
        ctx.provide(name, value);
      },
    });
  let handler,
    registrations = 0;
  const ready = Promise.withResolvers();
  await supply('webServer', {
    register(route) {
      assert.equal(route.path, '/auriga/settings');
      registrations++;
      handler = route.handler;
      ready.resolve();
      return () => {
        handler = undefined;
      };
    },
  });
  await supply('connection', { requestRejection() {} });
  await supply('connection.authentication', {});
  await supply('profileContext', { dir });
  for (const name of inject)
    assert.ok(app.get(name), `missing fixture service: ${name}`);
  const plugin = app.plugin({
    inject,
    apply(ctx) {
      installSettings(
        ctx,
        {},
        { networkControl: () => ({ remoteAgentOwner: 'member-1' }) },
      );
    },
  });
  await ready.promise;
  async function call(body, status = 200) {
    assert.equal(registrations, 1);
    assert.ok(handler);
    const response = await send(
      handler,
      request(
        'network-preferences',
        body && {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-auriga-settings': '1',
          },
          body,
        },
      ),
    );
    assert.equal(response.status, status);
    return JSON.parse(response.body);
  }
  return { supply, call, plugin, handler: () => handler };
}

const presets = { list: async () => [{ id: 'p' }] };
const workspaces = { list: () => [{ id: 'w', title: 'Project' }] };
const controller = {
  catalog: async () => ({
    groups: [{ id: 'local', models: [{ id: 'm' }] }],
  }),
};
const choices = {
  preset: [{ value: 'p', label: 'p' }],
  workspace: [{ value: 'w', label: 'Project' }],
  model: [{ value: '["local","m"]', label: 'local / m' }],
};

test(
  'desktop settings read and validate choices from independent Cordis plugins',
  { skip },
  async (t) => {
    const { supply, call, plugin, handler } = await fixture(t);
    assert.deepEqual((await call()).options, {
      preset: null,
      workspace: null,
      model: null,
    });
    assert.equal((await send(handler(), request('state'))).status, 200);
    await supply('agentPresets', presets);
    await supply('workspaceRegistry', workspaces);
    const models = supply('modelController', controller);
    await models;
    const first = await call();
    assert.deepEqual(first.options, choices);
    const preferences = {
      ...first.preferences,
      preset: 'p',
      workspace: 'w',
      model: choices.model[0].value,
    };
    await call({ revision: first.revision, preferences });
    const reopened = await call();
    assert.deepEqual(reopened.preferences, preferences);
    await models.dispose();
    assert.deepEqual((await call()).options, { ...choices, model: null });
    const toggled = { ...preferences, receiveMessages: true };
    await call({ revision: reopened.revision, preferences: toggled }, 409);
    await call({
      revision: reopened.revision,
      preferences: toggled,
      receiveConsent: reopened.receiveConsent,
    });
    assert.deepEqual((await call()).preferences, toggled);
    await supply('modelController', controller);
    assert.deepEqual((await call()).options, choices);
    await plugin.dispose();
    assert.equal(handler(), undefined);
  },
);

test(
  'missing, failed, empty and slow catalogs affect only their own choices',
  { skip },
  async (t) => {
    const { supply, call } = await fixture(t);
    const preset = supply('agentPresets', presets);
    await preset;
    await supply('modelController', controller);
    assert.deepEqual((await call()).options, { ...choices, workspace: null });
    await supply('workspaceRegistry', workspaces);
    await preset.dispose();
    assert.deepEqual((await call()).options, { ...choices, preset: null });
    const broken = supply('agentPresets', {
      list() {
        throw new Error('private value');
      },
    });
    await broken;
    assert.deepEqual((await call()).options, { ...choices, preset: null });
    await broken.dispose();
    const empty = supply('agentPresets', { list: async () => [] });
    await empty;
    assert.deepEqual((await call()).options, { ...choices, preset: [] });
    await empty.dispose();
    const entered = Promise.withResolvers();
    await supply('agentPresets', {
      list() {
        entered.resolve();
        return new Promise(() => {});
      },
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = call();
    await entered.promise;
    // Let the other two asynchronous lookups settle before advancing time.
    await setImmediate();
    t.mock.timers.tick(4000);
    assert.deepEqual((await pending).options, { ...choices, preset: null });
  },
);

test(
  'a reload invalidates both pending choices and choices read before a slow sibling',
  { skip },
  async (t) => {
    const { supply, call } = await fixture(t);
    const workspace = supply('workspaceRegistry', workspaces);
    await workspace;
    const original = supply('agentPresets', presets);
    await original;
    assert.deepEqual((await call()).options, { ...choices, model: null });
    const entered = Promise.withResolvers(),
      pending = Promise.withResolvers();
    const old = supply('modelController', {
      catalog() {
        entered.resolve();
        return pending.promise;
      },
    });
    await old;
    const loading = call();
    await entered.promise;
    await old.dispose();
    await supply('modelController', controller);
    pending.resolve(await controller.catalog());
    assert.deepEqual((await loading).options, { ...choices, model: null });
    const { revision, preferences } = await call();
    const reading = Promise.withResolvers(),
      slow = Promise.withResolvers();
    await original.dispose();
    await supply('agentPresets', {
      list() {
        reading.resolve();
        return slow.promise;
      },
    });
    const write = call(
      {
        revision,
        preferences: { ...preferences, preset: 'p', workspace: 'w' },
      },
      400,
    );
    await reading.promise;
    // The synchronous workspace lookup already succeeded. Rebinding even the same
    // service object must invalidate its answer before this save can proceed.
    await workspace.dispose();
    await supply('workspaceRegistry', workspaces);
    slow.resolve(await presets.list());
    assert.equal((await write).reason, 'invalidSettings');
    const after = await call();
    assert.equal(after.revision, revision);
    assert.deepEqual(after.preferences, preferences);
    assert.deepEqual(after.options, choices);
  },
);
