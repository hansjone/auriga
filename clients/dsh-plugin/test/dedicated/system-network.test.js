import { dedicatedNetworkPreferences } from '../../src/dedicated/host.js';
import { registerDirectoryTool } from '../../src/network/tools/directory.js';
import { createSystemProvider } from '../../../shell-auth/device-provider.mjs';
import { testRoots } from '../network/trust/keyset-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  systemHost,
  systemNetwork,
} from '../../src/dedicated/system-network.js';
import { memberWorkspace } from '../../src/shared/member-files.js';

const binding = {
  memberId: randomUUID(),
  tenantId: randomUUID(),
  physicalInstanceId: randomUUID(),
  epoch: '1',
  revision: '3',
  placementId: randomUUID(),
  mode: 'dedicated',
};
const runtimeSession = randomUUID();
test('dedicated first contact requires the pinned workspace, registration ACK and live runtime before create/prompt/tool', async () => {
  const sessionId = randomUUID(),
    calls = [];
  let owner;
  const session = { id: sessionId };
  const agent = { session, id: 'agent' };
  const ctx = {
    inject: (_names, fn) => fn(ctx),
    sessions: new Map([[sessionId, session]]),
    agents: new Map([['agent', agent]]),
    sessionController: {
      create: (input) => calls.push(['create', input.sessionId]),
      prompt: (input) => calls.push(['prompt', input.sessionId]),
    },
    tools: { register: (tool) => tool },
  };
  const delegated = systemHost(ctx, {
    binding,
    resources: { verify: async () => calls.push(['verify']) },
    check: () => ({ runtimeSession }),
    ports: {
      resolve: async (b, id) => {
        assert.equal(b, binding);
        assert.equal(id, runtimeSession);
        return { authGeneration: '9' };
      },
      register: async (b, parent) => {
        assert.equal(parent, null);
        calls.push(['register', b]);
        owner = b;
      },
    },
    runtime: {
      session: async (id) => {
        assert.equal(id, sessionId);
        return owner;
      },
    },
  }).inject([], (child) => child);
  await assert.rejects(
    delegated.sessionController.create({ sessionId, cwd: '/foreign' }),
  );
  await assert.rejects(
    delegated.sessionController.create({
      sessionId: 'sess-bad',
      cwd: memberWorkspace(binding),
    }),
  );
  await delegated.sessionController.create({
    sessionId,
    cwd: memberWorkspace(binding),
  });
  assert.deepEqual(calls, [
    ['verify'],
    [
      'register',
      {
        ...binding,
        sessionId,
        platformSessionId: runtimeSession,
        authGeneration: '9',
      },
    ],
    ['create', sessionId],
  ]);
  await delegated.sessionController.prompt({ sessionId });
  const tool = delegated.tools.register({
    execute: () => calls.push(['tool']),
  });
  await tool.execute({}, { agent });
  owner = { ...owner, platformSessionId: randomUUID() };
  await assert.rejects(delegated.sessionController.prompt({ sessionId }));
  await assert.rejects(tool.execute({}, { agent }));
  assert.deepEqual(calls.slice(3), [['prompt', sessionId], ['tool']]);
});
test('system network refuses a changed endpoint address or role, does not log credential, and stops polling on close', async () => {
  let calls = 0;
  const warnings = [];
  const lease = {
    node: '42',
    realm: '2',
    role: 'headquarters',
    endpointId: randomUUID(),
    runtimeSession,
    accessToken: 'test-credential',
    bootstrapId: '',
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    platformOrigin: 'https://platform.test',
  };
  const network = systemNetwork(
    { logger: { warn: (...args) => warnings.push(args) } },
    {
      binding,
      trust: { realm: '2' },
      preferences: {
        load: async () => ({
          preferences: {
            displayName: '总部助手',
            publicId: 'hq',
            department: '',
            clientLabel: '',
            description: '',
            workspace: 'private',
            model: 'private',
            preset: 'private',
            receiveMessages: true,
          },
        }),
      },
      address: { role: 'headquarters', systemAddress: 'aur1:2.2a.0' },
      bridge: {
        call: async (op, body) => {
          assert.equal(op, 'acquireSystemNetworkLease');
          assert.deepEqual(body, {
            binding,
            directoryProfile: {
              displayName: '总部助手',
              publicId: 'hq',
              department: '',
              clientLabel: '',
              description: '',
            },
          });
          calls++;
          return calls === 1
            ? { ...lease, role: 'user' }
            : { ...lease, node: '41' };
        },
      },
    },
  );
  await Promise.all([network.tick(), network.tick()]);
  await network.tick();
  assert.equal(network.isReceiveReady(), false);
  assert.equal(await network.appliedRevision(), null);
  await network.close();
  await network.tick();
  assert.equal(calls, 2);
  assert.equal(warnings.length, 2);
  assert.ok(!JSON.stringify(warnings).includes(lease.accessToken));
});

test('reserved role lookup ignores devices with a matching name and searches the published description', async () => {
  const id = randomUUID(),
    session = { id, header: { id, cwd: '/work' } },
    agent = { id, session };
  const tool = registerDirectoryTool({
    realm: '2',
    current: () => {},
    ctx: {
      tools: { register: (entry) => entry },
      agents: new Map([[id, agent]]),
      sessions: new Map([[id, session]]),
      sessionPersistence: { identity: Symbol() },
      workspaceRegistry: { archivedSessionIds: [] },
    },
    list: async (cursor) =>
      cursor
        ? {
            items: [
              {
                role: 'headquarters',
                systemAddress: 'aur1:2.2a.0',
                displayName: '系统助手',
                description: '资源协调',
              },
            ],
          }
        : {
            items: [{ displayName: '总部', systemAddress: 'aur1:2.1.0' }],
            nextCursor: 'next',
          },
  });
  for (const input of [
    { query: '总部' },
    { query: 'headquarters' },
    { role: 'headquarters' },
    { query: '资源协调' },
  ]) {
    const result = await tool.execute(input, { agent });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.items.map((item) => item.systemAddress),
      ['aur1:2.2a.0'],
    );
  }
});

test('dedicated executor registers without device claims and checks the endpoint again before submitting', async (t) => {
  const signal = new AbortController().signal;
  let credential = {
    accessToken: 'fixture-service',
    tenant: binding.tenantId,
    endpoint: randomUUID(),
    owner: binding.memberId,
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url.pathname);
    assert.equal(init.headers.authorization, 'Bearer fixture-service');
    return Response.json({
      tenant: binding.tenantId,
      device: credential.endpoint,
      realm: '2',
      node: '42',
      systemAddress: 'aur1:2.2a.0',
      created: true,
    });
  });
  const provider = createSystemProvider({
    config: {
      platformOrigin: 'https://system.example.com',
      issuer: 'https://system.example.com',
      clientId: 'auriga-system-network',
      providerId: 'system',
      network: {
        realm: '2',
        roots: testRoots,
        wssUrl: 'wss://system.example.com/net/v1/ws',
      },
    },
    getEndpoint: async () => credential,
  });
  const prepared = await provider.prepare({ signal });
  assert.equal((await prepared.register(signal)).systemAddress, 'aur1:2.2a.0');
  credential = { ...credential, endpoint: randomUUID() };
  await assert.rejects(prepared.submit({}, signal));
  assert.deepEqual(calls, ['/api/iam/v1/network/register']);
});

test('dedicated operator cannot save a different workspace or model; legacy values do not block supported edits', async () => {
  const saved = {
    revision: 'old',
    preferences: {
      workspace: 'foreign',
      model: 'unsupported',
      preset: 'original',
    },
  };
  const store = { load: async () => saved, save: async (input) => input };
  for (const key of ['workspace', 'model']) {
    await assert.rejects(
      dedicatedNetworkPreferences(store, {
        revision: 'old',
        preferences: { workspace: '', model: '', [key]: 'foreign' },
      }),
      { code: 'common.validation_failed' },
    );
  }
  const view = await dedicatedNetworkPreferences(store, {});
  assert.deepEqual(view.preferences, {
    workspace: '',
    model: '',
    preset: 'original',
  });
  view.preferences.preset = 'new';
  assert.deepEqual(await dedicatedNetworkPreferences(store, view), view);
});
