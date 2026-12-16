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
  modelController: {
    catalog: async () => ({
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
      resolveAgent: async () => ({ agent }),
      selectModel() {
        assert.fail('global selection');
      },
    },
    sessionProjections: {
      getProjections: () => ({ values: { modelSelection: { next: pending } } }),
    },
  };
  agent.model = {
    select(selection) {
      pending = selection;
    },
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

test('remote capability summaries follow only the current owner and never grant receipt', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'aur-capabilities-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let owner = 'owner-one-device';
  const store = createNetworkPreferences(directory, () => owner);
  const form = networkSettingsForm(store, ctx);
  const blank = await form.load();
  assert.equal(blank.preferences.capabilities, '');
  const preferences = { ...blank.preferences, capabilities: '  软件测试  ' };
  const saved = await form.save({ revision: blank.revision, preferences });
  assert.equal(saved.preferences.capabilities, '软件测试');
  assert.equal(saved.preferences.receiveMessages, false);
  assert.equal((await store.load()).preferences.capabilities, '软件测试');
  assert.equal((await form.load()).revision, saved.revision);
  await assert.rejects(
    form.save({
      revision: saved.revision,
      preferences: { ...preferences, displayName: '伪造姓名' },
    }),
    /invalidSettings/,
  );
  for (const capabilities of [
    'x'.repeat(161),
    'x\ny',
    'x\u2028y',
    'x\u202Ey',
    null,
  ]) {
    await assert.rejects(
      form.save({
        revision: saved.revision,
        preferences: { ...preferences, capabilities },
      }),
      /invalidSettings/,
    );
  }
  for (owner of ['owner-two-device', 'owner-one-other-device', undefined]) {
    assert.equal((await store.load()).preferences.capabilities, '');
    assert.equal((await form.load()).preferences.capabilities, '');
    await assert.rejects(
      form.save({ revision: saved.revision, preferences }),
      /networkPreferencesConflict/,
    );
  }
  owner = 'owner-one-device';
  const { capabilities, ...legacy } = saved.preferences;
  const enabled = await form.save({
    revision: saved.revision,
    receiveConsent: saved.receiveConsent,
    preferences: { ...legacy, receiveMessages: true },
  });
  assert.equal(enabled.preferences.capabilities, capabilities);
  assert.equal(enabled.preferences.receiveMessages, true);
  const cleared = await form.save({
    revision: enabled.revision,
    preferences: { ...enabled.preferences, capabilities: '' },
  });
  assert.equal(cleared.receiveRevision, enabled.receiveRevision);
  assert.equal((await store.load()).preferences.capabilities, '');
});
test('network card load and save reject identity switches during catalog reads', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'aur-card-identity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let owner = 'A';
  const store = createNetworkPreferences(directory, () => owner);
  const form = networkSettingsForm(store, ctx);
  const first = await form.load();
  const saved = await form.save({
    revision: first.revision,
    preferences: { ...first.preferences, capabilities: 'private' },
  });
  const switching = networkSettingsForm(store, {
    ...ctx,
    agentPresets: {
      async list() {
        owner = 'B';
        return ctx.agentPresets.list();
      },
    },
  });
  await assert.rejects(switching.load(), /networkPreferencesConflict/);
  owner = 'A';
  await assert.rejects(
    switching.save({
      revision: saved.revision,
      preferences: { ...saved.preferences, preset: 'valid' },
    }),
    /networkPreferencesConflict/,
  );
  assert.equal((await store.load()).preferences.capabilities, '');
  owner = 'A';
  assert.equal((await form.load()).revision, saved.revision);
});

test('first opt-in after login requires a current form and explicit consent, with separate card scope', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'aur-first-card-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let owner;
  const store = createNetworkPreferences(directory, () => owner);
  const form = networkSettingsForm(store, ctx);
  const signedOut = await form.load();
  assert.equal(signedOut.receiveConsent, null);
  owner = 'member';
  const first = await form.load();
  assert.notEqual(first.revision, first.receiveConsent);
  assert.notEqual(first.revision, signedOut.revision);
  const preferences = {
    ...first.preferences,
    capabilities: '检查报告',
    receiveMessages: true,
  };
  await assert.rejects(
    form.save({ revision: first.revision, preferences }),
    /networkPreferencesConflict/,
  );
  const enabled = await form.save({
    revision: first.revision,
    preferences,
    receiveConsent: first.receiveConsent,
  });
  assert.equal(enabled.receiveRevision, (await store.load()).receiveRevision);
  assert.equal(enabled.preferences.receiveMessages, true);
  const { revision } = await store.load();
  owner = 'second';
  await assert.rejects(
    store.save({
      revision,
      preferences: { ...preferences, receiveMessages: false },
    }),
    /networkPreferencesConflict/,
  );
  assert.equal((await form.load()).preferences.capabilities, '');
  assert.equal((await form.load()).preferences.receiveMessages, false);
});
