// Explicit baseline integration; requires the existing real-dsh lockfile install.
// Resolve public exports from that installation, never import internal paths.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  createNativeHostPort,
  createNativeSourceResolver,
} from '../../../../src/network/host/native/index.js';
import { fixture } from './fixtures.js';

const baseline = process.env.AURIGA_DSH_BASELINE
  ? pathToFileURL(process.env.AURIGA_DSH_BASELINE.replace(/[\\/]?$/, '/'))
  : new URL('../../../../../../deploy/compose/real-dsh/', import.meta.url);
const requireBaseline = createRequire(new URL('package.json', baseline));
const load = (name) =>
  import(pathToFileURL(requireBaseline.resolve(name)).href);
import { publicSessions } from './public-sessions.mjs';
const { SessionController } = await load(
  '@deepseek-ai/dsh-api-session-controller',
);
async function storage(t) {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-public-host-'));
  const root = join(dir, 'sessions');
  await mkdir(root);
  const setup = await publicSessions(load, root);
  t.after(async () => {
    await setup.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    ...setup,
    dir,
    provider: setup.owner.sessionPersistence,
    create: (id = 'real', meta = {}) => setup.create(id, { cwd: dir, ...meta }),
    inspect: (id) => setup.owner.sessionQuery.readSession(id),
  };
}

test('baseline is rc.2 and public controller exposes the selected service methods', () => {
  assert.equal(
    requireBaseline('@deepseek-ai/dsh/package.json').version,
    '0.3.0-rc.2',
  );
  for (const method of ['create', 'resolveAgent', 'prompt', 'projections'])
    assert.equal(typeof SessionController.prototype[method], 'function');
});

test('minimal host descriptor typechecks against rc.2 public exports', () => {
  const program = ts.createProgram(
    [fileURLToPath(new URL('baseline-contract.ts', import.meta.url))],
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: fileURLToPath(new URL('node_modules/', baseline)),
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: [],
    },
  );
  const errors = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(
    errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')),
    [],
  );
});

test('public JSONL barrier materializes a header without inspecting writer internals', async (t) => {
  const s = await storage(t);
  const session = await s.create();
  assert.equal(typeof s.provider.identity, 'symbol');
  assert.equal((await s.provider.stat(session.id)).header.id, session.id);
  assert.equal(await s.store.flush(session), true);
  assert.equal(await s.provider.flush(), undefined);
  assert.equal((await s.inspect(session.id)).session.cwd, s.dir);
});

test('public JSONL and fake controller facade preserve origin; lineage alone is ordinary session', async (t) => {
  const s = await storage(t),
    f = fixture();
  f.ctx.sessions = s.store;
  f.ctx.sessionPersistence = s.provider;
  f.ctx.sessionQuery.readSession = s.inspect;
  const host = await createNativeHostPort({ ctx: f.ctx });
  for (const [id, meta] of [
    ['ordinary', {}],
    ['fork', { parentSession: 'ordinary' }],
    ['child', { origin: 'subagent', parentSession: 'ordinary' }],
  ]) {
    await s.create(id, meta);
    await s.provider.flush();
    const inspected = await s.inspect(id);
    assert.equal(inspected.session.origin, meta.origin);
    assert.equal((await host.getSession(id)).origin, meta.origin);
  }
  // Public stat returns undefined for an absent session; read failures still reject.
  assert.equal(await host.getSession('missing'), null);
  for (const origin of ['', null, false, 'user', 'unknown'])
    await assert.rejects(s.create('bad', { origin }));
});

test('public SessionStore flush reports missing listeners rather than durability success', async (t) => {
  const { store, create, dispose } = await publicSessions(load);
  t.after(dispose);
  const session = await create('memory', { cwd: '/work/project' });
  assert.equal(await store.flush(session), false);
});

test('public SessionStore flush awaits listeners and propagates errors', async (t) => {
  const {
    owner: ctx,
    store,
    create,
    dispose: disposeStore,
  } = await publicSessions(load);
  t.after(disposeStore);
  const session = await create('flush', { cwd: '/work/project' });
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const dispose = ctx.on(
    'session/flush',
    () =>
      new Promise((resolve) => {
        release = resolve;
        entered();
      }),
  );
  try {
    let done = false;
    const result = store.flush(session).then((v) => {
      done = true;
      return v;
    });
    await started;
    assert.equal(done, false);
    release();
    assert.equal(await result, true);
    dispose();
    const off = ctx.on('session/flush', () => {
      throw new Error('barrier');
    });
    try {
      await assert.rejects(store.flush(session), /barrier/);
    } finally {
      off();
    }
  } finally {
    await dispose();
  }
});

test('native port composes public store/persistence with a minimal controller facade for create and restore', async (t) => {
  const s = await storage(t),
    f = fixture();
  let creates = 0,
    resumes = 0;
  f.ctx.sessions = s.store;
  f.ctx.sessionPersistence = s.provider;
  f.ctx.sessionQuery.readSession = s.inspect;
  const attach = (session) => {
    const agent = {
      id: session.id,
      session,
      inbox: { nextTurn: [], nextStep: [] },
    };
    f.agents.set(session.id, agent);
    return agent;
  };
  f.ctx.sessionController.create = async (input) => {
    creates++;
    const session = await s.create(input.sessionId, {
      cwd: input.cwd,
      agentPreset: input.agentPreset,
    });
    f.presets.set(session.id, input.agentPreset);
    attach(session);
    return { sessionId: session.id, agentPreset: input.agentPreset };
  };
  f.ctx.sessionController.resolveAgent = async (id) => {
    if (f.agents.has(id)) return { agent: f.agents.get(id) };
    resumes++;
    const session = await s.restore(id);
    return { agent: attach(session) };
  };
  const host = await createNativeHostPort({ ctx: f.ctx });
  await host.createSession({ id: 'new', cwd: s.dir, preset: null });
  assert.equal(await host.hasDurableProvider('new'), true);
  await s.detach('new');
  f.agents.delete('new');
  assert.equal((await host.getSession('new')).cwd, s.dir);
  assert.equal(resumes, 0);
  assert.equal(await host.flush('new'), true);
  assert.equal(resumes, 1);
  assert.equal(creates, 1);
  assert.equal((await s.inspect('new')).session.cwd, s.dir);
  const resolve = await createNativeSourceResolver({
    ctx: f.ctx,
    lookupBinding: async (id) => ({
      local: '1',
      bindingId: 'binding',
      hostSessionId: id,
      cwd: s.dir,
      state: 'bound',
      lifecycle: 'open',
      kind: 'session',
    }),
  });
  assert.equal(
    (await resolve({ agent: f.agents.get('new') })).hostSessionId,
    'new',
  );
});

test('public entry factory needs no package loader or isolation services', async () => {
  const f = fixture();
  const host = await createNativeHostPort({ ctx: f.ctx });
  assert.equal(host.getDiagnostics().isolation.mode, 'development_unisolated');
  await host.createSession({ id: 'new', cwd: '/work/project', preset: null });
  assert.equal(await host.flush('new'), true);
});

test('public entry isolates missing capabilities and diagnoses behavior failures', async () => {
  const f = fixture();
  delete f.ctx.sessionController.prompt;
  const host = await createNativeHostPort({ ctx: f.ctx });
  assert.equal(host.getDiagnostics().capabilities.prompt.available, false);
  assert.equal(await host.flush('session-a'), true);
  f.ctx.sessionQuery.readSession = async () => ({
    session: { id: 'wrong' },
    inheritedEventCount: 0,
    events: [],
  });
  await assert.rejects(host.getSession('session-a'), {
    code: 'network.host_incompatible',
  });
  assert.equal(
    host.getDiagnostics().capabilities.read.lastFailure,
    'public_inspect_failed',
  );
});
