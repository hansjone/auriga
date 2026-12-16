import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  canonical,
  SHARED_RISK,
  verifyToken,
} from '../../src/shared/protocol.js';
import { createSharedRuntime } from '../../src/shared/runtime.js';
import { createEnterpriseAdapter } from '../../src/shared/enterprise.js';
import { installSharedHost } from '../../src/shared/host.js';
import { createSharedCarrier } from '../../src/shared/carrier.js';
import { openSharedTask } from '../../src/shared/task-context.js';
import { createSharedDownstream } from '../../src/shared/downstream.js';
import { createEnterpriseOutbound } from '../../src/shared/enterprise-transport.js';
import { memberFilePath } from '../../src/shared/member-files.js';

test('member file entry checks real paths, rejects traversal and symlinks, retains hard-link risk', async () => {
  const parent = fileURLToPath(
    new URL('../../../../.dev/shared-member-files/', import.meta.url),
  );
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'case-'));
  const a = join(directory, 'A'),
    b = join(directory, 'A-other');
  try {
    await mkdir(a);
    await mkdir(b);
    await writeFile(join(a, 'own.txt'), 'A');
    await writeFile(join(b, 'private.txt'), 'B');
    assert.equal(
      await memberFilePath(a, 'own.txt'),
      await memberFilePath(a, join(a, 'own.txt')),
    );
    for (const path of [
      '../A-other/private.txt',
      join(b, 'private.txt'),
      'missing.txt',
    ])
      await assert.rejects(memberFilePath(a, path));
    await symlink(
      b,
      join(a, 'outside'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(memberFilePath(a, 'outside/private.txt'));
    await link(join(b, 'private.txt'), join(a, 'hardlink.txt'));
    assert.equal(
      await memberFilePath(a, 'hardlink.txt'),
      join(a, 'hardlink.txt'),
    );
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(parent) + sep));
    await rm(directory, { recursive: true, force: true });
  }
});

test('self-owned file actions reject other member paths before the host port runs', async () => {
  const f = setup(),
    peer = await f.peer(0),
    binding = await f.runtime.create(peer, f.host);
  let invoked = 0;
  const ctx = {
    tools: { guard: () => () => {}, register: () => () => {} },
    remoteAccess: { registerPolicy: () => () => {} },
    webServer: { register: () => () => {} },
  };
  const host = installSharedHost(ctx, {
    runtime: f.runtime,
    enterprise: f.enterprise,
    ports: {
      createPeer() {},
      assertProfile: () => true,
      invoke: async () => {
        invoked++;
        return {};
      },
    },
  });
  try {
    for (const action of [
      'workspaceFiles/read',
      'workspaceFiles/readBytes',
      'workspaceFiles/stat',
    ])
      await assert.rejects(
        host.invoke(peer, action, binding.sessionId, {
          path: '../other/workspace/private.txt',
        }),
      );
    assert.equal(invoked, 0);
    await host.invoke(peer, 'session/page', binding.sessionId, {});
    assert.equal(invoked, 1);
  } finally {
    host.close();
  }
});

test('enterprise handler normalizes methods, caps timeout and discards non-string business header values', async () => {
  const f = setup(),
    binding = await f.runtime.create(await f.peer(0), f.host);
  let observed;
  f.enterprisePorts.outbound = async (request) => {
    observed = request;
    return { statusCode: 200, body: 'ok' };
  };
  const call = f.call(binding, f.token(binding));
  call.body.method = 'patch';
  call.body.timeoutMs = 120000;
  call.body.headers = {
    accept: 42,
    'x-lang-id': ['en'],
    'content-type': 'application/json',
    authorization: 'discard-me',
  };
  await f.enterprise.outbound(call);
  assert.equal(observed.method, 'PATCH');
  assert.equal(observed.timeoutMs, 60000);
  assert.deepEqual(observed.headers, { 'content-type': 'application/json' });
  call.body.headers = { accept: 'application/json\r\nInjected: yes' };
  await assert.rejects(f.enterprise.outbound(call));
});

test('enterprise HTTPS transport injects private headers and cancels timed-out requests', async () => {
  const seen = [];
  const config = () => ({
    empNoHeader: 'x-test-member',
    authValueHeader: 'x-test-auth',
  });
  const outbound = createEnterpriseOutbound({
    config,
    fetchImpl: async (url, options) => {
      seen.push({ url, options });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });
  const result = await outbound(
    {
      url: 'https://app-one.invalid/api',
      method: 'POST',
      headers: { accept: 'application/json' },
      body: { query: 'test' },
      timeoutMs: 1000,
    },
    { empNo: 'fixture-member', token: 'fixture-material' },
  );
  assert.equal(result.statusCode, 202);
  assert.equal(result.json.ok, true);
  assert.equal(seen[0].options.headers['x-test-member'], 'fixture-member');
  assert.equal(seen[0].options.headers['x-test-auth'], 'fixture-material');
  assert.equal(seen[0].options.redirect, 'error');
  const blocked = createEnterpriseOutbound({
    config,
    fetchImpl: async (_url, options) =>
      new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(new Error('cancelled')),
          { once: true },
        ),
      ),
  });
  await assert.rejects(
    blocked(
      {
        url: 'https://app-two.invalid/api',
        method: 'GET',
        headers: {},
        timeoutMs: 1,
      },
      { empNo: 'fixture-member', token: 'fixture-material' },
    ),
  );
});

function setup({ expectedMode, mode = 'shared' } = {}) {
  const key = generateKeyPairSync('ed25519'),
    keys = new Map([['test', key.publicKey]]);
  const physicalInstanceId = randomUUID(),
    tenantId = randomUUID();
  const bindings = [0, 1].map(() => ({
    tenantId,
    physicalInstanceId,
    memberId: randomUUID(),
    placementId: randomUUID(),
    mode,
    epoch: 1,
    revision: 1,
  }));
  const states = bindings.map((binding) => ({
    binding,
    active: true,
    platformSessionId: randomUUID(),
    authGeneration: 1,
    credentialVersion: 1,
    allowRawAgentToken: true,
    authorizationSetDigest: 'sha256:' + 'a'.repeat(64),
  }));
  const rows = new Map(),
    tasks = new Map(),
    audit = [],
    events = [];
  let clock = 1000,
    raw = true;
  const stateFor = (b) =>
    states.find((s) => s.binding.placementId === b.placementId);
  const signed = (c, type = 'capability') => {
    const input = [
      { alg: 'EdDSA', kid: 'test', typ: `auriga-shared-${type}+jwt` },
      c,
    ]
      .map((v) => Buffer.from(canonical(v)).toString('base64url'))
      .join('.');
    return (
      input +
      '.' +
      sign(null, Buffer.from(input), key.privateKey).toString('base64url')
    );
  };
  const ports = {
    async resolve(b) {
      return stateFor(b);
    },
    async register(b, parent) {
      events.push('register');
      if (parent) assert.equal(rows.get(parent).memberId, b.memberId);
      rows.set(b.sessionId, b);
      return b;
    },
    async lookup(id) {
      return rows.get(id);
    },
    async authorizeTask(c) {
      return { ...stateFor(c.binding), active: tasks.get(c.taskId) === c.jti };
    },
    async resourceView(b) {
      return {
        schemaVersion: 1,
        binding: b,
        source: 'platform',
        viewId: randomUUID(),
        authorizationSetDigest: stateFor(b).authorizationSetDigest,
        resources: [],
      };
    },
  };
  const runtime = createSharedRuntime({
    ports,
    identityKeys: keys,
    capabilityKeys: keys,
    physicalInstanceId,
    expectedMode,
    now: () => clock,
  });
  async function peer(i) {
    const s = states[i];
    return runtime.admit(
      signed(
        {
          schemaVersion: 2,
          issuer: 'auriga.edge',
          audience: 'auriga.shared.ingress',
          binding: s.binding,
          platformSessionId: s.platformSessionId,
          method: 'POST',
          canonicalPath: '/shared',
          issuedAt: clock,
          expiresAt: clock + 60,
          jti: randomUUID(),
        },
        'identity',
      ),
      { method: 'POST', canonicalPath: '/shared' },
      (principal) => ({ principal }),
    );
  }
  const host = {
    prepare: async (id) => ({ id }),
    publish: async () => {
      events.push('publish');
    },
    discard: async () => {
      events.push('discard');
    },
  };
  function token(b, extra = {}) {
    const c = {
      schemaVersion: 1,
      binding: b,
      taskId: randomUUID(),
      audience: 'auriga.shared.enterprise',
      scopes: ['outbound', 'credentials'],
      credentialVersion: stateFor(b).credentialVersion,
      issuedAt: clock,
      expiresAt: clock + 600,
      jti: randomUUID(),
      ...extra,
    };
    tasks.set(c.taskId, c.jti);
    return signed(c);
  }
  const enterprisePorts = {
    taskId: async (t) => verifyToken(t, 'Capability', keys).taskId,
    credentials: async (b) => ({
      empNo: b.memberId,
      token: 'runtime-material-' + stateFor(b).credentialVersion,
      credentialVersion: stateFor(b).credentialVersion,
      updatedAt: null,
    }),
    outbound: async (req, capability, b) => {
      assert.equal(capability.binding.memberId, b.memberId);
      assert.equal(capability.audience, 'auriga.shared.enterprise');
      audit.push(b.memberId);
      return {
        statusCode: 200,
        headers: { 'set-cookie': 'forbidden' },
        body: '[REDACTED]',
        json: { actor: b.memberId, application: new URL(req.url).hostname },
      };
    },
  };
  const enterprise = createEnterpriseAdapter({
    runtime,
    ports: enterprisePorts,
    config: () => ({
      allowRawAgentToken: raw,
      outboundAllowedHosts: ['app-one.invalid', 'app-two.invalid'],
    }),
  });
  const call = (b, t, url = 'https://app-one.invalid/api') => ({
    remoteAddress: '127.0.0.1',
    body: { sessionId: b.sessionId, taskCapability: t, url },
  });
  return {
    runtime,
    peer,
    host,
    token,
    states,
    ports,
    rows,
    events,
    enterprise,
    enterprisePorts,
    call,
    audit,
    keys,
    signed,
    setRaw: (v) => (raw = v),
    setClock: (v) => (clock = v),
  };
}
test('packaged K schema has no drift', () => {
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        new URL('../../src/shared/contract.schema.json', import.meta.url),
      ),
    ),
    JSON.parse(
      readFileSync(
        new URL(
          '../../../../contracts/shared-dsh/shared-dsh.schema.json',
          import.meta.url,
        ),
      ),
    ),
  );
});
test('two members: register before publish, child inheritance, restore and strict actions', async () => {
  const f = setup(),
    a = await f.peer(0),
    b = await f.peer(1);
  const sa = await f.runtime.create(a, f.host),
    sb = await f.runtime.create(b, f.host);
  assert.deepEqual(f.events, ['register', 'publish', 'register', 'publish']);
  const child = await f.runtime.create(a, f.host, {
    parentSessionId: sa.sessionId,
  });
  assert.equal(child.memberId, sa.memberId);
  await assert.rejects(f.runtime.create(a, f.host, { cwd: '/tmp' }));
  await assert.rejects(
    f.runtime.create(a, f.host, { parentSessionId: sb.sessionId }),
  );
  await assert.rejects(f.runtime.authorize(a, 'session/prompt', sb.sessionId));
  await assert.rejects(f.runtime.authorize(a, 'terminal/create', sa.sessionId));
  await assert.rejects(
    f.runtime.authorize(
      { principal: { kind: 'owner' } },
      'session/page',
      sa.sessionId,
    ),
  );
  assert.equal((await f.runtime.session(sa.sessionId)).memberId, sa.memberId);
  assert.equal((await f.runtime.resources(sa.sessionId)).risk, SHARED_RISK);
});
test('dual enterprise applications, concurrent member binding and response redaction', async () => {
  const f = setup(),
    members = await Promise.all([f.peer(0), f.peer(1)]),
    sessions = await Promise.all(
      members.map((p) => f.runtime.create(p, f.host)),
    );
  const results = await Promise.all(
    sessions.map((b, i) =>
      f.enterprise.outbound(
        f.call(b, f.token(b), `https://app-${i ? 'two' : 'one'}.invalid/api`),
      ),
    ),
  );
  assert.deepEqual(
    results.map((r) => r.json.actor),
    sessions.map((b) => b.memberId),
  );
  assert(
    results.every((r) => r.body === '[REDACTED]' && !r.headers['set-cookie']),
  );
  await assert.rejects(
    f.enterprise.credentials(f.call(sessions[0], f.token(sessions[1]))),
  );
  await assert.rejects(
    f.enterprise.outbound(
      f.call(
        sessions[0],
        f.token(sessions[0]),
        'https://app-one.invalid.evil/api',
      ),
    ),
  );
  await assert.rejects(
    f.enterprise.credentials({
      ...f.call(sessions[0], f.token(sessions[0])),
      remoteAddress: '192.0.2.1',
    }),
  );
  await assert.rejects(
    f.enterprise.credentials({
      ...f.call(sessions[0], f.token(sessions[0])),
      headers: { 'x-dsh-session-id': sessions[1].sessionId },
    }),
  );
});
test('rotation, raw default and next-call disable, task end and late responses', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(0), f.host),
    old = f.token(b);
  assert.equal(
    (await f.enterprise.credentials(f.call(b, old))).token,
    'runtime-material-1',
  );
  f.states[0].credentialVersion = 2;
  await assert.rejects(f.enterprise.credentials(f.call(b, old)));
  const fresh = f.token(b);
  assert.equal(
    (await f.enterprise.credentials(f.call(b, fresh))).token,
    'runtime-material-2',
  );
  f.setRaw(false);
  await assert.rejects(f.enterprise.credentials(f.call(b, fresh)));
  f.enterprisePorts.credentials = async () => {
    assert.fail('outbound must never read raw credentials');
  };
  await f.enterprise.outbound(f.call(b, fresh));
  let release;
  const pending = new Promise((r) => (release = r));
  f.enterprisePorts.outbound = async () => {
    await pending;
    return { statusCode: 200, body: 'late' };
  };
  const work = f.enterprise.outbound(f.call(b, fresh));
  await new Promise((r) => setTimeout(r, 10));
  f.states[0].active = false;
  release();
  await assert.rejects(work);
  await assert.rejects(f.enterprise.outbound(f.call(b, fresh)));
});
test('expiry and revoked epochs never resume old sessions', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(0), f.host),
    t = f.token(b);
  f.setClock(1600);
  await assert.rejects(f.enterprise.credentials(f.call(b, t)));
  f.setClock(1000);
  f.runtime.revoke({
    schemaVersion: 1,
    ...Object.fromEntries(
      [
        'tenantId',
        'memberId',
        'placementId',
        'epoch',
        'authGeneration',
        'revision',
      ].map((k) => [k, b[k]]),
    ),
    authGeneration: 2,
    reason: 'logout',
    revokedAt: 1000,
  });
  await assert.rejects(f.runtime.session(b.sessionId));
});
test('accepted counterexample: native owner drives B, business and audit bind B', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(1), f.host);
  // Native owner bypasses self-owned authorize(). A can drive B's task there.
  const nativeTask = f.token(b),
    r = await f.enterprise.outbound(f.call(b, nativeTask));
  assert.equal(r.json.actor, b.memberId);
  assert.deepEqual(f.audit, [b.memberId]);
  assert.match(SHARED_RISK, /审计记在被冒用者名下/);
});
test('host refuses missing profile and guard rejects execution tools', () => {
  const f = setup();
  let guard;
  const ctx = {
    tools: {
      register: () => () => {},
      guard: (fn) => {
        guard = fn;
        return () => {};
      },
    },
    remoteAccess: { registerPolicy: () => () => {} },
    connection: { createPeer: () => {} },
    webServer: { register: () => () => {} },
  };
  assert.throws(() =>
    installSharedHost(ctx, {
      runtime: f.runtime,
      enterprise: f.enterprise,
      ports: {},
    }),
  );
  const installed = installSharedHost(ctx, {
    runtime: f.runtime,
    enterprise: f.enterprise,
    ports: {
      createPeer: () => {},
      assertProfile: (p) => {
        assert.equal(p.shell, false);
        return true;
      },
    },
  });
  for (const name of ['shell', 'terminal', 'jobs', 'subagent', 'unknown'])
    assert.equal(guard({ name }), 'shared-mode-disabled');
  installed.close();
});

test('capability binding, task, audience, scopes, signature and maximum lifetime reject', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(0), f.host);
  for (const extra of [
    { binding: { ...b, memberId: randomUUID() } },
    { binding: { ...b, sessionId: randomUUID() } },
    { binding: { ...b, epoch: 2 } },
    { audience: 'auriga.shared.model', scopes: ['model.invoke'] },
    { scopes: ['outbound', 'model.invoke'] },
    { expiresAt: 1601 },
    { issuedAt: 1001 },
    { credentialVersion: 2 },
    { unexpected: true },
  ])
    await assert.rejects(f.enterprise.outbound(f.call(b, f.token(b, extra))));
  const t = f.token(b);
  await assert.rejects(f.enterprise.outbound(f.call(b, t + 'a')));
  await assert.rejects(
    f.runtime.capability(t, b.sessionId, randomUUID(), 'outbound'),
  );
  f.ports.authorizeTask = async () => ({ active: false, credentialVersion: 1 });
  await assert.rejects(f.enterprise.outbound(f.call(b, t)));
});
test('register failure never publishes and authority outage denies recovery', async () => {
  const f = setup(),
    p = await f.peer(0);
  f.ports.register = async () => {
    throw new Error('unavailable');
  };
  await assert.rejects(f.runtime.create(p, f.host));
  assert.deepEqual(f.events, ['discard']);
  f.ports.resolve = async () => {
    throw new Error('unavailable');
  };
  await assert.rejects(f.runtime.create(p, f.host));
});

test('identity binds method/path, rejects replay, unknown fields and noncanonical JSON', async () => {
  const f = setup(),
    s = f.states[0];
  const claims = {
    schemaVersion: 2,
    issuer: 'auriga.edge',
    audience: 'auriga.shared.ingress',
    binding: s.binding,
    platformSessionId: s.platformSessionId,
    method: 'POST',
    canonicalPath: '/auriga/shared/session',
    issuedAt: 1000,
    expiresAt: 1060,
    jti: randomUUID(),
  };
  const request = { method: 'POST', canonicalPath: claims.canonicalPath },
    peer = (p) => ({ principal: p });
  const t = f.signed(claims, 'identity');
  await assert.rejects(f.runtime.admit(t, { ...request, method: 'GET' }, peer));
  await f.runtime.admit(t, request, peer);
  await assert.rejects(f.runtime.admit(t, request, peer));
  for (const extra of [
    { schemaVersion: 1 },
    { expiresAt: 1061 },
    { canonicalPath: '/a/%2e%2e/b' },
    { extra: true },
    { constructor: 'unknown' },
  ]) {
    await assert.rejects(
      f.runtime.admit(
        f.signed({ ...claims, jti: randomUUID(), ...extra }, 'identity'),
        request,
        peer,
      ),
    );
  }
  const [h, c, sig] = f
    .signed({ ...claims, jti: randomUUID() }, 'identity')
    .split('.');
  const pretty = Buffer.from(
    JSON.stringify(JSON.parse(Buffer.from(c, 'base64url').toString()), null, 2),
  ).toString('base64url');
  await assert.rejects(
    f.runtime.admit([h, pretty, sig].join('.'), request, peer),
  );
});
test('cold restoration uses authority, resource expiry and digest mismatch deny', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(0), f.host);
  const cold = createSharedRuntime({
    ports: f.ports,
    identityKeys: f.keys,
    capabilityKeys: f.keys,
    physicalInstanceId: b.physicalInstanceId,
    now: () => 1000,
  });
  assert.equal((await cold.session(b.sessionId)).memberId, b.memberId);
  await assert.rejects(cold.session(randomUUID()));
  f.ports.resourceView = async (binding) => ({
    schemaVersion: 1,
    binding,
    viewId: randomUUID(),
    source: 'platform',
    authorizationSetDigest: 'sha256:' + 'b'.repeat(64),
    resources: [],
  });
  await assert.rejects(cold.resources(b.sessionId));
  f.ports.resourceView = async (binding) => ({
    schemaVersion: 1,
    binding,
    viewId: randomUUID(),
    source: 'platform',
    authorizationSetDigest: f.states[0].authorizationSetDigest,
    resources: [
      {
        resourceId: randomUUID(),
        leaseId: randomUUID(),
        digest: 'sha256:' + 'a'.repeat(64),
        expiresAt: 1000,
      },
    ],
  });
  await assert.rejects(cold.resources(b.sessionId));
  cold.close();
});
test('real temporary HTTP helper preserves aliases, statuses, raw flag and no-store', async () => {
  const f = setup(),
    b = await f.runtime.create(await f.peer(0), f.host),
    t = f.token(b);
  const server = createServer(f.enterprise.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}/dsh-team`;
    const headers = {
      'X-DSH-Session-Id': b.sessionId,
      'X-Dsh-Team-Task-Capability': t,
    };
    let r = await fetch(base + '/agent-credentials', { headers });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await r.json()).token, 'runtime-material-1');
    f.setRaw(false);
    r = await fetch(base + '/agent-credentials', { headers });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'raw_token_disabled');
    r = await fetch(base + '/outbound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        dshSessionId: b.sessionId,
        capability: t,
        url: 'https://app-two.invalid/api',
      }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-dsh-team-outbound-status'), '200');
    assert.equal((await r.json()).json.application, 'app-two.invalid');
    r = await fetch(base + '/agent-credentials', {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: randomUUID(), taskCapability: t }),
    });
    assert.equal(r.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
test('self-owned carrier rejects unknown methods and arbitrary create paths', async () => {
  const f = setup(),
    p = await f.peer(0);
  const host = {
    admit: async () => p,
    create: (peer, body) => f.runtime.create(peer, f.host, body),
  };
  const server = createServer(
    createSharedCarrier({ host, runtime: f.runtime }),
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}/auriga/shared`;
    let r = await fetch(base + '/unknown', { method: 'POST' });
    assert.equal(r.status, 400);
    r = await fetch(base + '/session', {
      method: 'POST',
      body: JSON.stringify({ cwd: '/foreign' }),
    });
    assert.equal(r.status, 400);
    r = await fetch(base + '/status', { method: 'POST', body: '{}' });
    assert.equal((await r.json()).risk, SHARED_RISK);
    r = await fetch(base + '/session', { method: 'POST', body: '{}' });
    assert.equal(r.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('message settings are exact, member-owned and reauthorize after mutations; native warming never exposes another member', async () => {
  const f = setup(),
    a = await f.peer(0),
    b = await f.peer(1);
  const own = await f.runtime.create(a, f.host),
    other = await f.runtime.create(b, f.host);
  let changes = 0;
  const ctx = {
    tools: { guard: () => () => {}, register: () => () => {} },
    remoteAccess: { registerPolicy: () => () => {} },
    webServer: { register: () => () => {} },
    sessionPersistence: {
      list: async () =>
        [...f.rows.values()].map((row) => ({ header: { id: row.sessionId } })),
    },
    sessions: {
      list: () => [...f.rows.values()].map((row) => ({ id: row.sessionId })),
    },
  };
  const host = installSharedHost(ctx, {
    runtime: f.runtime,
    enterprise: f.enterprise,
    ports: { createPeer() {}, assertProfile: () => true },
    messaging: {
      status: async (binding) => ({
        sessionId: binding.sessionId,
        receiveEnabled: false,
      }),
      setReceive: async (binding, enabled) => {
        changes++;
        return { sessionId: binding.sessionId, receiveEnabled: enabled };
      },
    },
  });
  try {
    assert.deepEqual(await host.messagingSessions(a), [
      { sessionId: own.sessionId, label: '会话 1' },
    ]);
    assert.deepEqual(await host.refresh(a), [own.sessionId]);
    ctx.sessions.list = () => [];
    assert.deepEqual(
      await host.refresh(a),
      [own.sessionId],
      'public persistence preserves cold member history without attaching it',
    );
    const unknown = randomUUID(),
      lookup = f.ports.lookup;
    f.ports.lookup = async (id) => {
      if (id === unknown)
        throw Object.assign(new Error(), { code: 'common.not_found' });
      return lookup(id);
    };
    const persistentList = ctx.sessionPersistence.list;
    ctx.sessionPersistence.list = async () => [
      ...(await persistentList()),
      { header: { id: unknown } },
      { header: { id: 'legacy-owner' } },
    ];
    assert.deepEqual(await host.refresh(a), [own.sessionId]);
    await host.authorize(a, 'session/follow', own.sessionId);
    await host.authorize(a, 'session/projections', own.sessionId);
    await assert.rejects(host.authorize(a, 'session/follow', other.sessionId));
    await assert.rejects(
      host.messagingSettings(a, {
        sessionId: other.sessionId,
        enabled: true,
        receiveConsent: 'remote-agent-v1',
      }),
    );
    for (const input of [
      { sessionId: own.sessionId, enabled: 1 },
      { sessionId: own.sessionId, enabled: true },
      { sessionId: own.sessionId, enabled: true, receiveConsent: 'messages' },
      {
        sessionId: own.sessionId,
        enabled: false,
        receiveConsent: 'remote-agent-v1',
      },
      { sessionId: own.sessionId, ownerId: 'arbitrary' },
      { sessionId: own.sessionId, enabled: undefined },
    ])
      await assert.rejects(host.messagingSettings(a, input));
    assert.equal(changes, 0);
    assert.equal(
      (await host.messagingSettings(a, { sessionId: own.sessionId }))
        .receiveEnabled,
      false,
    );
    assert.equal(
      (
        await host.messagingSettings(a, {
          sessionId: own.sessionId,
          receiveConsent: 'remote-agent-v1',
          enabled: true,
        })
      ).receiveEnabled,
      true,
    );
    assert.equal(changes, 1);
    f.states[0].active = false;
    await assert.rejects(host.refresh(a));
    await assert.rejects(host.messagingSessions(a));
  } finally {
    host.close();
  }
});

test('native browser admission preserves signed member/current/replay gates and keeps carrier interactions none', async () => {
  const f = setup();
  const host = installSharedHost(
    {
      tools: { guard: () => () => {}, register: () => () => {} },
      remoteAccess: { registerPolicy: () => () => {} },
      webServer: { register: () => () => {} },
    },
    {
      runtime: f.runtime,
      enterprise: f.enterprise,
      ports: {
        assertProfile: () => true,
        createPeer: (options) => ({ ...options }),
      },
    },
  );
  const request = { method: 'GET', canonicalPath: '/@api/ws' };
  const token = () =>
    f.signed(
      {
        schemaVersion: 2,
        issuer: 'auriga.edge',
        audience: 'auriga.shared.ingress',
        binding: f.states[0].binding,
        platformSessionId: f.states[0].platformSessionId,
        ...request,
        issuedAt: 1000,
        expiresAt: 1060,
        jti: randomUUID(),
      },
      'identity',
    );
  try {
    const once = token(),
      browser = await host.admitBrowser(once, request);
    assert.equal(browser.interactions, 'answer');
    assert.equal(browser.principal.kind, 'auriga-shared-member');
    await assert.rejects(host.admitBrowser(once, request));
    assert.equal((await host.admit(token(), request)).interactions, 'none');
    f.states[0].active = false;
    await assert.rejects(host.admitBrowser(token(), request));
  } finally {
    host.close();
  }
});

test('native list/control grant is global read entry plus exact own-session filtering; revoke clears both', async () => {
  const f = setup(),
    a = await f.peer(0),
    b = await f.peer(1);
  const own = await f.runtime.create(a, f.host),
    other = await f.runtime.create(b, f.host);
  const projected = f.runtime.bindings(a.principal);
  assert.deepEqual(
    projected.find((entry) => entry.resource.kind === 'global'),
    {
      resource: { kind: 'global' },
      role: {
        name: 'auriga-shared-native-read',
        resource: 'global',
        actions: [
          'session/list',
          'session/control',
          'agentPresets/list',
          'models/catalog',
        ],
      },
    },
  );
  const ownRole = projected.find(
    (entry) => entry.resource.kind === 'session',
  ).role;
  assert.ok(ownRole.actions.includes('session/list'));
  assert.ok(ownRole.actions.includes('session/control'));
  assert.equal(
    projected.some((entry) => entry.resource.id === other.sessionId),
    false,
  );
  for (const denied of [
    'session/create',
    'session/modelCatalog',
    'credentials/read',
    'mcp/list',
    'event:owner',
    'event:credentials',
  ])
    assert.equal(
      projected.some((entry) => entry.role.actions.includes(denied)),
      false,
    );
  assert.deepEqual(f.runtime.bindings({ kind: 'owner' }), []);
  f.runtime.revoke({
    schemaVersion: 1,
    tenantId: own.tenantId,
    memberId: own.memberId,
    placementId: own.placementId,
    epoch: 2,
    revision: 2,
    authGeneration: 2,
    reason: 'logout',
    revokedAt: 1000,
  });
  assert.deepEqual(f.runtime.bindings(a.principal), []);
  f.runtime.close();
});

test('only the installation factory chooses exact shared/dedicated mode; default shared never admits dedicated or browser mode changes', async () => {
  for (const expectedMode of [null, 'SHARED', '', {}, true, 1])
    assert.throws(() => setup({ expectedMode }));
  for (const options of [
    { mode: 'dedicated' },
    { expectedMode: 'shared', mode: 'dedicated' },
    { expectedMode: 'dedicated', mode: 'shared' },
  ]) {
    const f = setup(options);
    try {
      await assert.rejects(f.peer(0));
    } finally {
      f.runtime.close();
    }
  }
  for (const expectedMode of ['shared', 'dedicated']) {
    const f = setup({ expectedMode, mode: expectedMode });
    try {
      const peer = await f.peer(0),
        binding = await f.runtime.create(peer, f.host);
      assert.equal(binding.mode, expectedMode);
      await f.runtime.authorize(peer, 'session/page', binding.sessionId);
      await assert.rejects(
        f.runtime.create(peer, f.host, {
          mode: expectedMode === 'shared' ? 'dedicated' : 'shared',
        }),
      );
      f.rows.set(binding.sessionId, {
        ...binding,
        mode: expectedMode === 'shared' ? 'dedicated' : 'shared',
      });
      await assert.rejects(f.runtime.session(binding.sessionId));
    } finally {
      f.runtime.close();
    }
  }
});

test('original Python helper resolve/request runs with task-local variables and no parent env mutation', async () => {
  const f = setup(),
    binding = await f.runtime.create(await f.peer(0), f.host);
  const agent = { id: binding.sessionId, session: { id: binding.sessionId } };
  const execution = { agent };
  const ctx = {
    sessions: { get: () => agent.session },
    agents: { get: () => agent },
  };
  const server = createServer(f.enterprise.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ports = {
    config: () => ({ allowRawAgentToken: true }),
    helperBase: `http://127.0.0.1:${server.address().port}/dsh-team`,
    enterprise: f.enterprisePorts,
    acquireExecution: async () => ({
      binding,
      ordinaryToken: 'synthetic-helper-ordinary-parent',
      close: async () => {},
    }),
    issueTask: async (b) => f.token(b),
    finishTask: async () => {
      f.states[0].active = false;
    },
  };
  const environmentKeys = Object.keys(process.env).sort();
  const task = await openSharedTask({
    ctx,
    runtime: f.runtime,
    ports,
    execution,
    raw: true,
  });
  const runPython = (script) =>
    new Promise((resolve, reject) => {
      const child = spawn('python', ['-c', script], {
        env: {
          ...process.env,
          ...task.env,
          PYTHONPATH: task.env.DSH_TEAM_HELPERS,
          PYTHONDONTWRITEBYTECODE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
      child.stdout.resume();
      child.on('error', reject);
      child.on('close', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`helper failed (${code}): ${stderr}`)),
      );
    });
  try {
    await runPython(
      "from uds_skill_auth import resolve, request\nc=resolve(apply_env_aliases=False)\nassert c['token']=='runtime-material-1'\nr=request('POST','https://app-one.invalid/api',body={'query':'test'})\nassert r['statusCode']==200 and r['json']['application']=='app-one.invalid'\n",
    );
    f.setRaw(false);
    await runPython(
      "from uds_skill_auth import resolve, request, DshTeamError\ntry:\n resolve(apply_env_aliases=False)\n raise AssertionError('raw enabled')\nexcept DshTeamError as e:\n assert e.code=='raw_token_disabled'\nassert request('GET','https://app-two.invalid/api')['statusCode']==200\n",
    );
    assert.ok(
      JSON.stringify(Object.keys(process.env).sort()) ===
        JSON.stringify(environmentKeys),
      'parent environment keys changed',
    );
    await task.close();
    await assert.rejects(f.enterprise.credentials(f.call(binding, task.token)));
    await assert.rejects(f.enterprise.outbound(f.call(binding, task.token)));
    const skill = fileURLToPath(
      new URL(
        '../../src/shared/skills/uds-skill-auth/scripts/uds_skill_auth.py',
        import.meta.url,
      ),
    );
    assert.deepEqual(
      readFileSync(skill),
      readFileSync(
        fileURLToPath(
          new URL(
            '../../src/shared/skill-helpers/python/uds_skill_auth.py',
            import.meta.url,
          ),
        ),
      ),
    );
  } finally {
    await task.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('N model/message ports bind concurrent members, preserve call IDs and discard late chunks', async () => {
  const f = setup(),
    bindings = await Promise.all(
      [0, 1].map(async (i) => f.runtime.create(await f.peer(i), f.host)),
    );
  const modelKeys = generateKeyPairSync('ed25519'),
    messageKeys = generateKeyPairSync('ed25519');
  const modelMap = new Map([['test', modelKeys.publicKey]]),
    messageMap = new Map([['test', messageKeys.publicKey]]);
  const runtime = createSharedRuntime({
    ports: f.ports,
    identityKeys: f.keys,
    capabilityKeys: {
      'auriga.shared.model': modelMap,
      'auriga.shared.message': messageMap,
    },
    physicalInstanceId: bindings[0].physicalInstanceId,
    now: () => 1000,
  });
  const tasks = new Map(
    bindings.map((b) => [
      b.sessionId,
      { taskId: randomUUID(), callId: randomUUID() },
    ]),
  );
  const observed = [];
  const ports = {
    taskForSession: async (b) => tasks.get(b.sessionId),
    issue: async (b, taskId, audience, scopes) => {
      const original = f.token(b, { taskId, audience, scopes }),
        claims = verifyToken(original, 'Capability', f.keys);
      const header = Buffer.from(
        canonical({
          alg: 'EdDSA',
          kid: 'test',
          typ: 'auriga-shared-capability+jwt',
        }),
      ).toString('base64url');
      const input =
        header + '.' + Buffer.from(canonical(claims)).toString('base64url');
      return (
        input +
        '.' +
        sign(
          null,
          Buffer.from(input),
          audience === 'auriga.shared.model'
            ? modelKeys.privateKey
            : messageKeys.privateKey,
        ).toString('base64url')
      );
    },
    async *model(request) {
      observed.push(request);
      yield { type: 'text-delta', text: request.sessionId };
    },
    send: async (request) => ({
      messageId: request.messageId,
      sessionId: request.sessionId,
    }),
    receive: async (request) => ({
      messageId: request.messageId,
      sessionId: request.sessionId,
    }),
  };
  const downstream = createSharedDownstream({
    runtime,
    ports,
    sdk: { LlmAdapter: class {} },
  });
  try {
    const collect = async (binding) => {
      const output = [];
      for await (const chunk of downstream.adapter.stream({
        sessionId: binding.sessionId,
        model: 'fixture',
        messages: [],
      }))
        output.push(chunk);
      return output;
    };
    const result = await Promise.all(bindings.map(collect));
    assert.deepEqual(
      result.map((chunks) => chunks[0].text),
      bindings.map((b) => b.sessionId),
    );
    assert.deepEqual(
      observed.map((request) => request.callId),
      bindings.map((b) => tasks.get(b.sessionId).callId),
    );
    const id = randomUUID(),
      b = bindings[0];
    assert.equal(
      (
        await downstream.send(b.sessionId, {
          messageId: id,
          target: { sessionId: bindings[1].sessionId },
          body: 'test',
        })
      ).sessionId,
      b.sessionId,
    );
    assert.equal(
      (await downstream.receive(b.sessionId, { messageId: id, body: 'test' }))
        .messageId,
      id,
    );
    ports.model = async function* (request) {
      f.states[0].active = false;
      yield { type: 'text-delta', text: request.sessionId };
    };
    await assert.rejects(collect(b));
    await assert.rejects(collect({ sessionId: randomUUID() }));
  } finally {
    downstream.close();
    runtime.close();
  }
});
