import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as unitTest } from 'node:test';
import { createSharedRuntime } from '../../src/shared/runtime.js';
import { memberWorkspace } from '../../src/shared/member-files.js';
import { createSharedMessageNative } from '../../src/shared/message-native.js';
import { canonical } from '../../src/shared/protocol.js';
import { createDedicatedHost } from '../../src/dedicated/host.js';
import { networkSettingsForm } from '../../src/settings/network-options.js';
import { createNetworkPreferences } from '../../src/settings/network-preferences.js';
import { test, load } from './public.js';

unitTest(
  'dedicated message witness binds to the exact live native session',
  async () => {
    const sessionId = randomUUID();
    const session = {
      id: sessionId,
      header: { id: sessionId, cwd: '/home/dsh/workspace' },
    };
    const agent = { id: sessionId, session };
    const ctx = {
      agents: new Map([[sessionId, agent]]),
      sessions: new Map([[sessionId, session]]),
      sessionPersistence: { identity: {} },
      workspaceRegistry: { archivedSessionIds: [] },
      sessionController: { resolveAgent: async () => ({ agent }) },
    };
    const binding = {
      tenantId: randomUUID(),
      memberId: randomUUID(),
      placementId: randomUUID(),
      physicalInstanceId: randomUUID(),
      platformSessionId: randomUUID(),
      sessionId,
      mode: 'dedicated',
      epoch: 1,
      revision: 1,
      authGeneration: 1,
    };
    const native = createSharedMessageNative(ctx);
    const proof = await native.capture({ agent }, binding);
    assert.equal(proof.bootstrap, true);
    await assert.rejects(
      native.capture({ agent }, { ...binding, sessionId: randomUUID() }),
      {
        code: 'shared.binding_mismatch',
      },
    );
    ctx.agents.delete(sessionId);
    assert.throws(() => proof.check());
  },
);

const request = (endpoint, args) => ({
  channel: '/api',
  endpoint,
  payload: { args },
});
async function setup(t, messaging, networkPreferences) {
  const [
    { Context },
    { Peer },
    { default: Registry },
    { default: Gateway },
    { RemoteAccessService },
  ] = await Promise.all([
    load('cordis'),
    load('dsh-client-connection'),
    load('dsh-typert-registry'),
    load('dsh-api-gateway'),
    load('dsh-api-remote-access'),
  ]);
  const ctx = new Context();
  new Registry(ctx);
  new RemoteAccessService(ctx);
  const gateway = new Gateway(ctx, {
    websocketHeartbeatIntervalMs: 1000,
    streamInboxBytes: 262144,
  });
  const binding = {
    tenantId: randomUUID(),
    memberId: randomUUID(),
    placementId: randomUUID(),
    physicalInstanceId: randomUUID(),
    mode: 'dedicated',
    epoch: 1,
    revision: 1,
  };
  let workspace;
  ctx.provide('workspaceRegistry', {
    archivedSessionIds: [],
    pinnedSessionIds: [],
    resolveByPath: async (path) =>
      workspace?.path === path ? workspace : undefined,
    get: (id) => (workspace?.id === id ? workspace : undefined),
    async create(path, title) {
      workspace ??= {
        id: randomUUID(),
        path,
        title,
        sessionIds: [],
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        async attachSession(id) {
          if (!this.sessionIds.includes(id)) this.sessionIds.unshift(id);
        },
      };
      return workspace;
    },
  });
  ctx.provide('agentPresets', {
    async resolve(id = 'standard') {
      if (!['standard', 'auriga-dedicated'].includes(id))
        throw new Error('unknown preset');
      return { id };
    },
  });
  const key = generateKeyPairSync('ed25519'),
    rows = new Map(),
    audit = [];
  const state = {
    binding,
    platformSessionId: randomUUID(),
    authGeneration: 1,
    active: true,
  };
  const ports = {
    resolve: async () => state,
    lookup: async (id) => {
      if (!rows.has(id))
        throw Object.assign(new Error('missing'), { code: 'common.not_found' });
      return rows.get(id);
    },
    register: async (row) => {
      audit.push('register');
      rows.set(row.sessionId, row);
      return row;
    },
    createPeer: (options) => new Peer(ctx, options),
    sessions: {
      prepare: async (id) => {
        audit.push('prepare');
        return { id };
      },
      publish: async () => {
        audit.push('publish');
      },
      discard: async () => {},
    },
  };
  const runtime = createSharedRuntime({
    ports,
    identityKeys: new Map([['test', key.publicKey]]),
    capabilityKeys: {},
    physicalInstanceId: binding.physicalInstanceId,
    expectedMode: 'dedicated',
    now: () => 1000,
  });
  const host = createDedicatedHost(ctx, {
    runtime,
    ports,
    binding,
    resources: { verify: async () => {} },
    messaging,
    networkPreferences,
  });
  const issue = (override = {}) => {
    const claims = {
      schemaVersion: 2,
      issuer: 'auriga.edge',
      audience: 'auriga.shared.ingress',
      binding: { ...binding },
      platformSessionId: state.platformSessionId,
      method: 'POST',
      canonicalPath: '/auriga/dedicated/browser/rpc',
      jti: randomUUID(),
      issuedAt: 1000,
      expiresAt: 1030,
      ...override,
    };
    const raw = [
      { alg: 'EdDSA', kid: 'test', typ: 'auriga-shared-identity+jwt' },
      claims,
    ]
      .map((part) => Buffer.from(canonical(part)).toString('base64url'))
      .join('.');
    return (
      raw +
      '.' +
      sign(null, Buffer.from(raw), key.privateKey).toString('base64url')
    );
  };
  const admit = (token = issue()) =>
    host.admit(token, {
      method: 'POST',
      canonicalPath: '/auriga/dedicated/browser/rpc',
    });
  t.after(async () => {
    await host.close();
    runtime.close();
    await ctx.fiber.dispose();
  });
  return {
    ctx,
    gateway,
    binding,
    rows,
    audit,
    state,
    host,
    runtime,
    issue,
    admit,
  };
}

test('dedicated settings persist through authorized RPC and reject a revoked operator', async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), 'auriga-dedicated-net-settings-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = await setup(
    t,
    undefined,
    networkSettingsForm(createNetworkPreferences(directory), {}, () => false),
  );
  const row = await f.admit();
  const call = (args) =>
    f.host.call(
      row,
      request('aurigaDedicated/messagePreferences', args),
      new AbortController().signal,
    );
  const { value: before } = await call({});
  const write = {
    revision: before.revision,
    preferences: {
      ...before.preferences,
      displayName: '',
      receiveMessages: false,
    },
  };
  await assert.rejects(
    call({
      ...write,
      preferences: { ...write.preferences, displayName: '总部' },
    }),
    { code: 'common.validation_failed' },
  );
  const { value: saved } = await call(write);
  assert.deepEqual(saved.preferences, write.preferences);
  assert.deepEqual(await createNetworkPreferences(directory).load(), saved);
  await assert.rejects(call(write), { code: 'common.conflict' });
  f.state.active = false;
  await assert.rejects(call({}), { code: 'shared.revoked' });
});

test('总部系统节点仅接受当前节点新版开关的明确授权', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'auriga-headquarters-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let owner = 'node-1';
  const prefs = createNetworkPreferences(directory, () => owner);
  const f = await setup(
    t,
    undefined,
    networkSettingsForm(prefs, {}, () => true),
  );
  const row = await f.admit();
  const call = (args) =>
    f.host.call(
      row,
      request('aurigaDedicated/messagePreferences', args),
      new AbortController().signal,
    );
  const { value: before } = await call({});
  const write = {
    revision: before.revision,
    preferences: { ...before.preferences, receiveMessages: true },
  };
  await assert.rejects(call(write), { code: 'common.conflict' });
  await assert.rejects(
    call({
      ...write,
      receiveConsent: before.receiveConsent,
      preferences: { ...write.preferences, workspace: 'other' },
    }),
    { code: 'common.validation_failed' },
  );
  const { value: saved } = await call({
    ...write,
    receiveConsent: before.receiveConsent,
  });
  assert.equal(saved.preferences.receiveMessages, true);
  owner = 'node-2';
  assert.equal((await call({})).value.preferences.receiveMessages, false);
});

test('dedicated message settings use only the current native session binding', async (t) => {
  const received = [];
  const registered = [];
  const f = await setup(t, {
    register: async (binding) => {
      registered.push(binding);
    },
    status: async (binding) => ({ sessionId: binding.sessionId }),
    setReceive: async (binding, enabled) => {
      received.push(binding);
      return { sessionId: binding.sessionId, enabled };
    },
  });
  const row = await f.admit();
  const signal = new AbortController().signal;
  const created = await f.host.call(
    row,
    request('session/create', { request: {} }),
    signal,
  );
  const sessionId = created.value.sessionId;
  assert.deepEqual(registered, [f.rows.get(sessionId)]);
  const messageSettings = (args) =>
    f.host.call(
      row,
      request('aurigaDedicated/messagingSettings', args),
      signal,
    );
  assert.deepEqual(await messageSettings({ sessionId }), {
    ok: true,
    value: { sessionId },
  });
  await assert.rejects(
    messageSettings({
      sessionId: randomUUID(),
      enabled: true,
      receiveConsent: 'remote-agent-v1',
    }),
    { code: 'common.not_found' },
  );
  await assert.rejects(messageSettings({ sessionId, memberId: randomUUID() }), {
    code: 'common.validation_failed',
  });
  await assert.rejects(messageSettings({ sessionId, enabled: true }), {
    code: 'common.validation_failed',
  });
  await assert.rejects(
    messageSettings({ sessionId, enabled: true, receiveConsent: 'messages' }),
    { code: 'common.validation_failed' },
  );
  assert.deepEqual(
    await messageSettings({
      sessionId,
      enabled: true,
      receiveConsent: 'remote-agent-v1',
    }),
    {
      ok: true,
      value: { sessionId, enabled: true },
    },
  );
  assert.deepEqual(received, [f.rows.get(sessionId)]);
});

test('fresh dedicated admission maps only the pinned member, retains actual native Peer and K precedes publish', async (t) => {
  const f = await setup(t),
    row = await f.admit(),
    signal = new AbortController().signal;
  assert.equal(row.native.principal.kind, 'owner');
  assert.equal((await f.admit()).native, row.native);
  const created = await f.host.call(
    row,
    request('session/create', { request: {} }),
    signal,
  );
  assert.equal(created.ok, true);
  assert.deepEqual(f.audit, ['prepare', 'register', 'publish']);
  for (const extra of [
    { memberId: randomUUID() },
    { cwd: '/' },
    { agentPreset: 'shell' },
  ])
    await assert.rejects(
      f.host.call(row, request('session/create', { request: extra }), signal),
    );
  for (const changed of [
    { mode: 'shared' },
    { memberId: randomUUID() },
    { epoch: 2 },
    { revision: 2 },
  ])
    await assert.rejects(
      f.admit(f.issue({ binding: { ...f.binding, ...changed } })),
    );
  const token = f.issue();
  await f.admit(token);
  await assert.rejects(f.admit(token));
  f.state.active = false;
  await assert.rejects(
    f.host.call(row, request('session/create', { request: {} }), signal),
  );
});

test('real rc.2 Gateway waterfall answers work across fresh HTTP admission and reject unobserved/foreign events', async (t) => {
  const f = await setup(t),
    row = await f.admit(),
    signal = new AbortController().signal;
  const created = await f.host.call(
      row,
      request('session/create', { request: {} }),
      signal,
    ),
    id = created.value.sessionId;
  let answer;
  const agent = { id };
  const detach = f.gateway.registerRemoteEvents(
    async function* (abort) {
      const foreign = { id: randomUUID() };
      yield {
        event: 'approval/request',
        context: { agentId: foreign.id, subject: foreign, value: f.ctx },
        request: { agent: foreign, question: 'FOREIGN' },
        resolve() {},
        reject() {},
      };
      yield {
        event: 'approval/request',
        context: { agentId: id, subject: agent, value: f.ctx },
        request: { agent, question: 'fixture' },
        resolve: (outcome) => {
          answer = outcome;
        },
        reject: (error) => {
          throw error;
        },
      };
      await new Promise((resolve) =>
        abort.addEventListener('abort', resolve, { once: true }),
      );
    },
    { home: '/fixture' },
  );
  t.after(detach);
  const stop = new AbortController(),
    source = await f.host.open(row, request('$events', {}), stop.signal),
    iterator = source[Symbol.asyncIterator]();
  const ready = (await iterator.next()).value,
    event = (await iterator.next()).value;
  assert.equal(ready.type, 'ready');
  assert.equal(event.type, 'waterfall');
  assert.equal(event.agentId, id);
  await assert.rejects(
    f.host.call(
      row,
      request('$events/result', {
        clientId: ready.clientId,
        eventId: randomUUID(),
        outcome: { kind: 'result', value: 'bad' },
      }),
      signal,
    ),
  );
  const next = await f.admit();
  const result = await f.host.call(
    next,
    request('$events/result', {
      clientId: ready.clientId,
      eventId: event.eventId,
      outcome: { kind: 'result', value: 'approved' },
    }),
    signal,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(answer, { kind: 'result', value: 'approved' });
  await assert.rejects(
    f.host.call(
      next,
      request('$events/result', {
        clientId: ready.clientId,
        eventId: event.eventId,
        outcome: { kind: 'result' },
      }),
      signal,
    ),
  );
  stop.abort();
  await iterator.return();
});

test('native resource mutation and unknown session endpoints fail before Gateway, epoch replacement invalidates old Peer', async (t) => {
  const f = await setup(t),
    row = await f.admit(),
    signal = new AbortController().signal;
  for (const endpoint of [
    'pluginManager/installBundle',
    'pluginManager/updateBundle',
    'pluginManager/cancelInstall',
    'pluginManager/setBundleEnabled',
    'pluginManager/removeBundle',
    'pluginManager/setPluginEnabled',
    'pluginManager/setVersionExemption',
  ])
    await assert.rejects(f.host.call(row, request(endpoint, {}), signal), {
      code: 'common.forbidden',
    });
  for (const endpoint of [
    'session/fork',
    'session/restore',
    'session/unknown',
  ])
    await assert.rejects(f.host.call(row, request(endpoint, {}), signal));
  f.state.binding = { ...f.binding, epoch: 2 };
  await assert.rejects(f.host.check(row));
});

test('actual native SessionController list/control remain usable for dedicated owner while K filters foreign history', async (t) => {
  const f = await setup(t),
    row = await f.admit(),
    signal = new AbortController().signal;
  const own = (
    await f.host.call(row, request('session/create', { request: {} }), signal)
  ).value.sessionId;
  const foreign = randomUUID();
  f.rows.set(foreign, {
    ...f.rows.get(own),
    sessionId: foreign,
    memberId: randomUUID(),
  });
  const [{ SessionController }, { TYPERT }, { TypertRemoteService }] =
    await Promise.all([
      load('dsh-api-session-controller'),
      load('dsh-api-session-controller/typert'),
      load('dsh-typert-protocol'),
    ]);
  f.ctx.typert.register(TYPERT);
  // Persistence/projection bytes are fixtures; both controller functions,
  // descriptors, Gateway and private owner Peer are installed rc.2 code.
  class ControllerFixture extends TypertRemoteService {
    constructor(ctx) {
      super(ctx, 'sessionController', { namespace: 'session' });
      this.listState = {
        list: async () =>
          [own, foreign].map((sessionId) => ({
            sessionId,
            cwd: memberWorkspace(f.binding),
            updatedAt: 1000,
            blank: true,
            running: false,
            agentAvailable: true,
          })),
      };
      this.controlState = {
        async *control() {
          yield {
            type: 'baseline',
            value: {
              projections: {
                [own]: { asOfSeq: -1, values: {} },
                [foreign]: { asOfSeq: -1, values: {} },
              },
            },
          };
          yield {
            type: 'projection',
            sessionId: foreign,
            key: 'test',
            value: 'FOREIGN',
            seq: 0,
          };
          yield {
            type: 'projection',
            sessionId: own,
            key: 'test',
            value: 'OWN',
            seq: 0,
          };
        },
      };
    }
    list(...args) {
      return SessionController.prototype.list.apply(this, args);
    }
    control(...args) {
      return SessionController.prototype.control.apply(this, args);
    }
  }
  new ControllerFixture(f.ctx);
  const listed = await f.host.call(
    row,
    request('session/list', { _request: {} }),
    signal,
  );
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(
    listed.value.items.map((item) => item.sessionId),
    [own],
  );
  const fixed = await f.host.call(
    row,
    request('workspace/initializeDefault', {}),
    signal,
  );
  const native = await f.ctx.workspaceRegistry.resolveByPath(
    memberWorkspace(f.binding),
  );
  assert.equal(fixed.value.workspace.workspaceId, native.id);
  assert.equal(fixed.value.workspace.title, '默认工作区');
  assert.deepEqual(fixed.value.workspace.sessionIds, [own]);
  const [{ TYPERT: workspaceDescriptors }] = await Promise.all([
    load('dsh-api-workspace-controller/typert'),
  ]);
  f.ctx.typert.register(workspaceDescriptors);
  class WorkspaceFixture extends TypertRemoteService {
    constructor(ctx) {
      super(ctx, 'workspaceController', { namespace: 'workspace' });
    }
    async *follow() {
      yield {
        type: 'baseline',
        value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] },
      };
      native.title = '用户命名';
      native.sessionIds.push(foreign);
      yield { type: 'order', workspaceIds: [native.id] };
    }
  }
  new WorkspaceFixture(f.ctx);
  const workspaces = await f.host.open(
    row,
    request('workspace/follow', {}),
    signal,
  );
  assert.deepEqual((await workspaces.next()).value.value.items, [
    fixed.value.workspace,
  ]);
  const increment = (await workspaces.next()).value;
  assert.equal(increment.type, 'replace');
  assert.equal(increment.value.items[0].title, '用户命名');
  assert.deepEqual(increment.value.items[0].sessionIds, [own]);
  await workspaces.return();
  await assert.rejects(
    f.host.call(
      row,
      request('session/create', { request: { workspaceId: 'foreign' } }),
      signal,
    ),
    { code: 'shared.binding_mismatch' },
  );
  assert.equal(
    (
      await f.host.call(
        row,
        request('session/create', {
          request: {
            workspaceId: fixed.value.workspace.workspaceId,
            agentPreset: 'auriga-dedicated',
          },
        }),
        signal,
      )
    ).ok,
    true,
  );
  const frames = [];
  for await (const frame of await f.host.open(
    row,
    request('session/control', {}),
    signal,
  ))
    frames.push(frame);
  assert.deepEqual(Object.keys(frames[0].value.projections), [own]);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].sessionId, own);
});
