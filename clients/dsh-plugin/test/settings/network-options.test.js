import assert from 'node:assert/strict';
import test from 'node:test';
import { networkSettingsForm } from '../../src/settings/network-options.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNetworkPreferences } from '../../src/settings/network-preferences.js';
import {
  applyContactModel,
  resolveContactModel,
} from '../../src/network/durable/contact-model.js';

const model = '["provider","model"]';
const ctx = {
  agentPresets: {
    list: async () => [
      { id: 'valid', name: '预设' },
      { id: 'broken', broken: {} },
    ],
  },
  workspaceRegistry: {
    list: () => [{ id: 'work', title: '项目', path: 'private' }],
  },
  sessionController: {
    modelCatalog: async () => ({
      groups: [{ id: 'provider', models: [{ id: 'model' }] }],
    }),
  },
};
test('personal form ignores historical card data and checks the current host choices on write', async () => {
  const store = {
    load: async () => ({
      revision: 'a',
      preferences: {
        displayName: 'old',
        workspace: 'gone',
        preset: '',
        model: '',
      },
    }),
    save: async (input) => input,
  };
  const form = networkSettingsForm(store, ctx);
  const { preferences, options, revision } = await form.load();
  assert.equal(preferences.displayName, '');
  assert.deepEqual(options.workspace, [{ value: 'work', label: '项目' }]);
  assert.deepEqual(options.preset, [{ value: 'valid', label: '预设' }]);
  assert.equal(options.model[0].value, model);
  const write = (changes) =>
    form.save({ revision, preferences: { ...preferences, ...changes } });
  for (const key of [
    'displayName',
    'publicId',
    'department',
    'clientLabel',
    'description',
    'preset',
    'workspace',
    'model',
  ])
    await assert.rejects(write({ [key]: 'fake' }), /invalidSettings/);
  assert.equal(
    (await write({ receiveMessages: true })).preferences.workspace,
    'gone',
  );
  assert.equal(
    (await write({ model, preset: 'valid', workspace: 'work' })).preferences
      .model,
    model,
  );
});
test('first contact chooses a session model once, never the global default or a later manual selection', async () => {
  const agent = { id: 'a', session: { header: { cwd: 'path' } } };
  let pending,
    flush = 0;
  const local = {
    ...ctx,
    workspaceRegistry: { archivedSessionIds: [] },
    agents: new Map([['a', agent]]),
    sessions: new Map([['a', agent.session]]),
    sessionController: {
      ...ctx.sessionController,
      resolveAgent: async () => ({ agent }),
      agents: {
        selectForNextRequest(target, selection) {
          assert.equal(target, agent);
          pending = selection;
        },
      },
    },
    sessionProjections: { stateOf: () => ({ pending }) },
  };
  const apply = (value) =>
    applyContactModel(
      local,
      { flush: async () => ++flush },
      { hostSessionId: 'a', cwd: 'path' },
      value,
      () => {},
    );
  assert.equal(await resolveContactModel(local, 'missing'), undefined);
  assert.equal(await resolveContactModel(local, model), model);
  await apply(model);
  assert.deepEqual(pending, { provider: 'provider', model: 'model' });
  pending = { provider: 'other', model: 'manual' };
  await apply(model);
  assert.equal(pending.model, 'manual');
  assert.equal(flush, 2);
});

test('only the host system role grants editing and dedicated choices omit local paths and models', async () => {
  const store = {
    load: async () => ({
      revision: 'a',
      preferences: {
        displayName: '总部',
        preset: '',
        model: '',
        workspace: '',
      },
    }),
    save: async (input) => input,
  };
  let operator = true;
  const form = networkSettingsForm(store, ctx, () => operator);
  const { preferences, revision, options, editable } = await form.load();
  assert.equal(editable, true);
  assert.deepEqual(options.workspace, []);
  assert.deepEqual(options.model, []);
  const write = {
    revision,
    preferences: { ...preferences, displayName: '助手' },
  };
  assert.equal((await form.save(write)).preferences.displayName, '助手');
  operator = false;
  assert.equal((await form.load()).preferences.displayName, '');
  await assert.rejects(form.save(write), /invalidSettings/);
});

test('personal receive toggle keeps stored card while suppressing it in both responses', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'netcard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createNetworkPreferences(directory, () => 'member');
  const original = await store.load();
  await store.save({
    revision: '',
    preferences: {
      ...original.preferences,
      displayName: '旧名片',
      description: '用途',
    },
  });
  const form = networkSettingsForm(store, ctx);
  const { revision, preferences, receiveConsent } = await form.load();
  assert.equal(preferences.displayName, '');
  const saved = await form.save({
    revision,
    receiveConsent,
    preferences: { ...preferences, receiveMessages: true },
  });
  assert.equal(saved.preferences.description, '');
  const actual = await store.load();
  assert.equal(actual.preferences.displayName, '旧名片');
  assert.equal(actual.preferences.description, '用途');
  assert.equal(actual.preferences.receiveMessages, true);
});
