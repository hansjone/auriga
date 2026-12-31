import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { apply } from './cloud/entry.mjs';
import { controller } from './cloud/supervisor.mjs';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clientIdle,
  idleCollector,
  idleLimit,
  samplePeriod,
} from './cloud/activity.mjs';
import { messagingGuard } from './cloud/messaging.mjs';

test(
  'shared entry sends readiness and then real activity frames on the member channel',
  { skip: process.platform !== 'linux', timeout: 5000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cloud-entry-'));
    const socket = join(root, 'entry.sock');
    const server = createServer();
    const effects = [];
    const env = {
      AURIGA_CLOUD_CHANNEL: socket,
      AURIGA_CLOUD_MEMBER: '1',
      AURIGA_CLOUD_SHARED: '1',
      AURIGA_CLOUD_PORT: '23876',
    };
    const prev = { ...process.env };
    let peer;
    t.after(() => {
      for (const release of effects.reverse()) release();
      peer?.destroy();
      server.close();
      for (const name of Object.keys(env)) {
        if (prev[name] === undefined) delete process.env[name];
        else process.env[name] = prev[name];
      }
      rmSync(root, { recursive: true, force: true });
    });
    Object.assign(process.env, env);
    t.mock.timers.enable({ apis: ['setInterval'] });
    t.mock.method(globalThis, 'fetch', async (url) =>
      url instanceof URL
        ? new Response(null, {
            status: 303,
            headers: { 'set-cookie': 'dsh-auth-test=fixture' },
          })
        : new Response(
            '<html><script type="module">__DSH_BOOT__</script></html>',
            { headers: { 'content-type': 'text/html' } },
          ),
    );
    const origin = 'http://127.0.0.1:23876';
    let status = 'idle';
    const ctx = {
      webServer: { getOrigin: () => origin },
      get(key) {
        if (key === 'agents') return { list: () => [{ id: 'member', status }] };
        if (key === 'jobs') return { list: () => [] };
        if (key === 'sessions' || key === 'sessionPersistence')
          return { list: () => [] };
      },
      effect: (create) => effects.push(create()),
      inject: (_, fn) => fn(ctx),
      on() {},
      shellEnv: { register() {} },
      emit(_, event, base, entries) {
        assert.equal(base, origin);
        assert.equal(event, 'webserver/entry-url');
        entries.push({
          open: true,
          label: 'dsh web',
          url: origin + '/?token=fixture',
        });
      },
    };
    server.listen(socket);
    await once(server, 'listening');
    const connection = once(server, 'connection');
    apply(ctx);
    [peer] = await connection;
    const lines = createInterface({ input: peer })[Symbol.asyncIterator]();
    const frame = async () => JSON.parse((await lines.next()).value);
    assert.equal((await frame()).ready, true);
    for (status of ['idle', 'busy', 'idle']) {
      t.mock.timers.tick(samplePeriod);
      assert.deepEqual(await frame(), { idle: status === 'idle' });
    }
  },
);

class Channel extends EventEmitter {
  replies = [];
  resume() {
    return this;
  }
  write(bytes) {
    this.replies.push(JSON.parse(bytes));
  }
  end() {
    this.destroy();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

const shared = {
  operation: 'SHARED',
  audience: 'portal',
  member: 'a',
  session: 'a1',
  route: 'ra',
  revision: '2',
};
const self = { ...shared, operation: 'RESTART_SELF' };
const all = {
  operation: 'RESTART_ALL',
  audience: 'admin',
  member: 'operator',
  session: 's',
  route: 'r',
  revision: '0',
};
const restarted = [{ ready: true, restarted: true }];
const busy = [{ ready: false, busy: true }];

async function restartFixture(t) {
  const workers = [];
  const guard = { admits: () => true, paused: true };
  const timing = {};
  const runner = controller(
    null,
    () => assert.fail('restart exited the container'),
    guard,
    async (_, member, exit, catalog, mode) => {
      const end = Promise.withResolvers();
      const worker = {
        member,
        catalog,
        mode,
        cookie: 'fixture',
        ready: timing.ready ?? Promise.resolve(),
        stopped: end.promise,
        answers: [],
        answer(reply) {
          this.answers.push(reply);
        },
        stop() {
          if (this.cookie) {
            this.cookie = undefined;
            exit(this);
            end.resolve(this.delayedExit);
          }
          return end.promise;
        },
      };
      workers.push(worker);
      return worker;
    },
  );
  t.after(() => runner.stop());
  await runner.boot();
  const enter = async (actor, socket = new Channel()) => {
    await runner.handle(actor, socket);
    return socket;
  };
  return { workers, enter, guard, timing };
}

test('a shared restart drains only the signed member and preserves peer streams and task replies', async (t) => {
  const { workers, enter, guard } = await restartFixture(t);
  const alice = await enter(shared);
  const bob = await enter({
    ...shared,
    member: 'b',
    session: 'b1',
    route: 'rb',
  });
  const [main, a, b] = workers;
  const streamA = new Channel();
  const streamB = new Channel();
  a.grant.streams.add(streamA);
  b.grant.streams.add(streamB);
  b.grant.requests.add('pending');
  for (const bad of [
    { session: 'other' },
    { revision: '3' },
    { route: 'rb' },
    { member: 'b' },
    { audience: 'admin' },
    { operation: 'RESTART_ALL' },
  ])
    await assert.rejects(enter({ ...self, ...bad }));
  guard.admits = () => false;
  await assert.rejects(enter(self));
  guard.admits = () => true;
  assert.ok(!alice.destroyed && !bob.destroyed);
  const drained = Promise.withResolvers();
  a.delayedExit = drained.promise;
  const socket = new Channel();
  const pending = enter(self, socket);
  assert.ok(alice.destroyed && streamA.destroyed);
  assert.deepEqual((await enter(self)).replies, busy);
  assert.deepEqual((await enter(all)).replies, busy);
  await assert.rejects(enter(shared));
  assert.deepEqual(socket.replies, []);
  assert.ok(!bob.destroyed && !streamB.destroyed && main.cookie);
  assert.ok(b.grant.requests.has('pending'));
  bob.emit('data', Buffer.from('{"request":"pending"}\n'));
  assert.deepEqual(b.answers, [{ request: 'pending' }]);
  drained.resolve();
  assert.deepEqual((await pending).replies, restarted);
  await assert.rejects(enter(self));
  assert.equal(workers.length, 3);
  await enter(shared);
  assert.equal(workers[3].member, 'a');
  assert.ok(!bob.destroyed && !streamB.destroyed && b.cookie && main.cookie);
});

test('an in-flight admission and a replaced session cannot be restarted by a stale request', async (t) => {
  const { workers, enter, timing } = await restartFixture(t);
  const ready = Promise.withResolvers();
  timing.ready = ready.promise;
  const first = enter(shared);
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(enter(self));
  assert.deepEqual((await enter(all)).replies, busy);
  ready.resolve();
  const old = await first;
  const current = await enter({ ...shared, session: 'next' });
  assert.ok(old.destroyed);
  await assert.rejects(enter(self));
  assert.ok(!current.destroyed && workers.at(-1).cookie);
  assert.deepEqual(
    (await enter({ ...self, session: 'next' })).replies,
    restarted,
  );
});

test('personal restart replaces the main profile and waits for readiness before admitting another lease', async (t) => {
  const { workers, enter, timing } = await restartFixture(t);
  const personal = { ...shared, operation: 'LEASE' };
  const lease = await enter(personal);
  const ready = Promise.withResolvers();
  timing.ready = ready.promise;
  const socket = new Channel();
  const pending = enter(self, socket);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(lease.destroyed);
  assert.deepEqual(socket.replies, []);
  assert.equal(workers.length, 2);
  assert.equal(workers[1].member, null);
  assert.equal(workers[1].catalog, true);
  assert.equal(workers[1].mode.paused, true);
  await assert.rejects(enter(personal));
  assert.deepEqual((await enter(all)).replies, busy);
  ready.resolve();
  assert.deepEqual((await pending).replies, restarted);
  await enter(personal);
  assert.equal(workers.length, 2);
});

test('admin restart needs no maintenance lease, drains all workers, and recovers from a failed start', async (t) => {
  const { workers, enter, guard, timing } = await restartFixture(t);
  const alice = await enter(shared);
  const bob = await enter({ ...shared, member: 'b', route: 'rb' });
  guard.changing = true;
  assert.deepEqual((await enter(all)).replies, busy);
  guard.changing = false;
  assert.ok(!alice.destroyed && !bob.destroyed);
  const drained = Promise.withResolvers();
  workers[2].delayedExit = drained.promise;
  const pending = enter(all);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(alice.destroyed && bob.destroyed);
  assert.equal(workers.length, 3);
  assert.ok(workers.every((worker) => !worker.cookie));
  await assert.rejects(enter(shared));
  drained.resolve();
  assert.deepEqual((await pending).replies, restarted);
  assert.equal(workers.length, 4);
  assert.equal(workers.at(-1).member, null);
  const maintenance = await enter({ ...all, operation: 'LEASE' });
  timing.ready = Promise.reject(new Error('failed readiness'));
  await assert.rejects(enter(all), /failed readiness/);
  assert.ok(maintenance.destroyed);
  assert.ok(!workers.at(-1).cookie);
  timing.ready = undefined;
  await enter({ ...all, operation: 'LEASE' });
  assert.ok(workers.at(-1).cookie);
  assert.equal(workers.length, 6);
});

test(
  'each grant controls only its own shared client while maintenance stays open',
  {
    skip: process.platform !== 'linux',
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cloud-workers-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const guard = messagingGuard('b'.repeat(64), join(root, 'state.json'));
    const started = [],
      stopped = [],
      messages = [];
    const runner = controller(
      null,
      () => assert.fail(),
      guard,
      async (_, member, exit, catalog, mode) => {
        const end = Promise.withResolvers();
        started.push({ member, catalog, ...mode });
        const worker = {
          member,
          cookie: 'fixture',
          ready: Promise.resolve(),
          stopped: end.promise,
          setMessaging: (paused) => messages.push(paused),
          stop() {
            if (!worker.cookie) return end.promise;
            stopped.push(member);
            worker.cookie = undefined;
            exit(worker);
            end.resolve();
            return end.promise;
          },
        };
        return worker;
      },
    );
    t.after(() => runner.stop());
    await runner.boot();
    const admin = {
      operation: 'LEASE',
      audience: 'admin',
      member: 'operator',
      session: 's',
      route: 'r',
      revision: '0',
    };
    const a = {
      operation: 'SHARED',
      audience: 'portal',
      member: 'a',
      session: 'a1',
      route: 'ra',
      revision: '2',
      catalog: true,
    };
    const b = { ...a, member: 'b', session: 'b1', route: 'rb', revision: '3' };
    const enter = async (actor) => {
      const socket = new Channel();
      await runner.handle(actor, socket);
      return socket;
    };
    const pause = { ...admin, operation: 'PAUSE', accessRevision: 0 };
    const resume = { ...admin, operation: 'RESUME', accessRevision: 5 };
    await assert.rejects(enter(pause));
    const maintenance = await enter(admin);
    await assert.rejects(enter({ ...pause, session: 'other' }));
    assert.equal(guard.admits(a), true);
    assert.deepEqual((await enter(pause)).replies, [
      { ready: true, paused: true },
    ]);
    const [first, second] = await Promise.all([enter(a), enter(b)]);
    await assert.rejects(
      enter({ ...a, operation: 'RESUME', accessRevision: 5 }),
    );
    await assert.rejects(enter(a));
    assert.deepEqual(started, [
      { member: null, postgres: null, catalog: true, paused: false, shared: false },
      { member: 'a', postgres: null, catalog: true, paused: true, shared: true },
      { member: 'b', postgres: null, catalog: true, paused: true, shared: true },
    ]);
    first.destroy();
    assert.deepEqual(stopped, ['a']);
    assert.ok(!second.destroyed && !maintenance.destroyed);
    assert.deepEqual((await enter(resume)).replies, [
      { ready: false, busy: true },
    ]);
    second.destroy();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual((await enter(resume)).replies, [
      { ready: true, paused: false },
    ]);
    assert.deepEqual(messages, [true, false]);
    assert.ok(!maintenance.destroyed);
    await assert.rejects(enter(b));
    const live = await enter({
      ...a,
      operation: 'LEASE',
      revision: '7',
      session: 'new',
    });
    for (const revision of ['1', '5', '6']) {
      await assert.rejects(
        enter({ ...a, operation: 'LEASE', revision, session: 'delayed' }),
      );
      assert.ok(!live.destroyed);
      assert.deepEqual(stopped, ['a', 'b', null]);
    }
    live.destroy();
    maintenance.destroy();
    assert.deepEqual(stopped, ['a', 'b', null]);
  },
);

test(
  'a quiet browser never substitutes for an idle DSH driver, tool and job registry',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const agents = [
      { id: 'a', status: 'idle' },
      { id: 'b', status: 'idle' },
    ];
    const jobs = new Map();
    const services = {
      agents: { list: () => agents },
      jobs: { list: (id) => jobs.get(id) ?? [] },
      sessions: { list: () => [{ id: 'warm' }] },
      sessionPersistence: { list: async () => [{ header: { id: 'cold' } }] },
    };
    const ctx = { get: (name) => services[name] };
    const ok = () => true;
    assert.equal(await clientIdle(ctx, ok), true);
    assert.equal(await clientIdle(ctx, () => false), false);
    assert.equal(await clientIdle(ctx), false);
    agents[1].status = 'running';
    assert.equal(await clientIdle(ctx, ok), false);
    agents[1].status = 'idle';
    for (const owner of [undefined, 'a', 'b', 'warm', 'cold']) {
      jobs.set(owner, [{ status: 'running' }]);
      assert.equal(await clientIdle(ctx, ok), false);
      jobs.set(owner, [{ status: 'completed' }]);
    }
    assert.equal(await clientIdle(ctx, ok), true);
    const owner = { pending: new Map() };
    const terminal = { state: 'running' };
    const backend = { kind: 'running' };
    services.terminalController = {
      owners: new Map([['detached', owner]]),
      list: () => [terminal],
    };
    assert.equal(await clientIdle(ctx, ok), false);
    terminal.state = 'exited';
    owner.pending.set('starting', true);
    assert.equal(await clientIdle(ctx, ok), false);
    owner.pending.clear();
    services.terminals = {
      pendingSpawns: new Map(),
      sessions: new Map([['pty', { session: { status: () => backend } }]]),
    };
    assert.equal(await clientIdle(ctx, ok), false);
    backend.kind = 'exited';
    assert.equal(await clientIdle(ctx, ok), true);
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},5000)'], {
      detached: true,
      stdio: 'ignore',
    });
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill();
    });
    await once(child, 'spawn');
    assert.equal(await clientIdle(ctx, ok), false);
    const ended = once(child, 'exit');
    child.kill();
    await ended;
    assert.equal(await clientIdle(ctx, ok), true);
    services.sessionPersistence.list = async () => {
      throw new Error();
    };
    assert.equal(await clientIdle(ctx, ok), false);
    services.sessionPersistence.list = async () => [];
    services.jobs = undefined;
    assert.equal(await clientIdle(ctx, ok), false);
  },
);

test('background catalog refreshes do not count as a browser while idle', async (t) => {
  let expired = 0,
    worker;
  const runner = controller(
    undefined,
    () => {},
    {
      admits: () => true,
      paused: true,
    },
    async (_, member) => {
      const done = Promise.withResolvers();
      worker = {
        member,
        cookie: 'test',
        ready: Promise.resolve(),
        stopped: done.promise,
        stop: () => done.resolve(),
        idle: idleCollector(() => expired++),
        catalog: {
          attach: (_nonce, grant, stream) => {
            assert.equal(grant, worker.grant);
            const sockets = grant.catalogStreams;
            sockets.add(stream);
            stream.once('close', () => sockets.delete(stream));
          },
        },
      };
      return worker;
    },
  );
  t.after(() => runner.stop());
  const member = {
    operation: 'SHARED',
    audience: 'portal',
    member: 'a',
    route: 'ra',
    session: 's',
    revision: '2',
    catalog: true,
  };
  const owner = new Channel();
  await runner.handle(member, owner);
  const attach = async () => {
    const socket = new Channel();
    await runner.handle({ ...member, operation: 'CATALOG' }, socket);
    return socket;
  };
  for (let now = 0; now < idleLimit; now += samplePeriod) {
    if (now % 60000 === 0) (await attach()).end();
    worker.idle.sample(worker.grant, true, now);
    assert.equal(expired, 0);
  }
  const open = await attach();
  worker.idle.sample(worker.grant, true, idleLimit);
  assert.equal(expired, 0, 'do not cut a catalog response in flight');
  open.end();
  worker.idle.sample(worker.grant, true, idleLimit + samplePeriod);
  assert.equal(expired, 1, 'expire after the next quiet sample');
  const pending = await attach();
  owner.destroy();
  assert(
    pending.destroyed,
    'revoke active catalog connections with the session',
  );
});

test('only uninterrupted inactivity expires a shared worker', () => {
  let expired = 0;
  const collector = idleCollector(() => expired++);
  const grant = {
    active: true,
    ready: true,
    streams: new Set(),
    catalogStreams: new Set(),
    requests: new Set(),
  };
  let now = 0;
  function sample(idle = true) {
    collector.sample(grant, idle, now);
    now += samplePeriod;
  }
  for (const kind of ['active', 'browser', 'task', 'touch', 'lost']) {
    for (let i = 0; i < idleLimit; i += samplePeriod) sample();
    if (kind === 'browser') grant.streams.add('stream');
    if (kind === 'task') grant.requests.add('job');
    if (kind === 'touch') collector.touch();
    if (kind === 'lost') now += 3 * samplePeriod;
    sample(kind !== 'active');
    grant.streams.clear();
    grant.requests.clear();
    assert.equal(expired, 0);
    sample(false);
  }
  for (let i = 0; i <= idleLimit; i += samplePeriod) sample();
  assert.equal(expired, 1);
});

test(
  'network pause survives restarts and rejects stale resumes or another deployment',
  {
    skip: process.platform !== 'linux',
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cloud-network-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'network.json');
    const open = () => messagingGuard('a'.repeat(64), file);
    const state = open();
    const shared = { audience: 'portal', operation: 'SHARED', revision: '4' };
    const exclusive = { audience: 'portal', operation: 'LEASE', revision: '1' };
    assert.equal(state.admits(shared), true);
    assert.equal(state.admits(exclusive), true);
    const barrier = Promise.withResolvers();
    const first = state.set(true, 2, () => barrier.promise);
    assert.equal(open().paused, true);
    assert.equal(state.paused, false);
    assert.equal(state.admits(shared), false);
    await assert.rejects(state.set(false, 3, () => assert.fail()));
    barrier.resolve();
    await first;
    assert.equal(state.admits(shared), true);
    assert.equal(state.admits(exclusive), false);
    assert.equal(open().admits(shared), true);
    assert.throws(() => messagingGuard('b'.repeat(64), file));
    await assert.rejects(state.set(false, 2, () => assert.fail()));
    await assert.rejects(state.set(false, 1, () => assert.fail()));
    await assert.rejects(
      state.set(false, 5, async () => {
        throw new Error('timeout');
      }),
    );
    assert.equal(open().paused, true);
    assert.equal(state.admits(shared), false);
    assert.equal(state.uncertain, true);
    await state.set(true, 2, async () => {});
    assert.equal(state.admits(shared), true);
    const release = Promise.withResolvers();
    const resume = state.set(false, 5, () => release.promise);
    assert.equal(open().paused, true);
    assert.equal(state.admits(shared), false);
    release.resolve();
    await resume;
    assert.equal(open().paused, false);
    assert.equal(state.admits(shared), false);
    await assert.rejects(state.set(true, 4, () => assert.fail()));
    await assert.rejects(
      state.set(true, 5, () => {
        throw new Error('unavailable');
      }),
    );
    assert.equal(open().paused, true);
    assert.equal(state.paused, false);
    assert.equal(state.admits({ ...shared, revision: '6' }), false);
    assert.equal(open().admits({ ...shared, revision: '6' }), true);
    writeFileSync(file, '{}');
    assert.throws(open);
  },
);

test('exclusive process is retained for reconnect but replaced before a different login can use models', async (t) => {
  const workers = [];
  const runner = controller(
    null,
    () => assert.fail('unintended shutdown'),
    { admits: () => true },
    async (_, member, exit) => {
      const end = Promise.withResolvers();
      const worker = {
        member,
        cookie: 'fixture',
        ready: Promise.resolve(),
        stopped: end.promise,
        stop() {
          worker.cookie = undefined;
          exit(worker);
          end.resolve();
          return end.promise;
        },
      };
      workers.push(worker);
      return worker;
    },
  );
  t.after(() => runner.stop());
  await runner.boot();
  const actor = {
    operation: 'LEASE',
    audience: 'admin',
    session: 's',
    member: 'owner',
    route: 'r',
    revision: '0',
  };
  const first = new Channel();
  await runner.handle(actor, first);
  first.destroy();
  await runner.handle(actor, new Channel());
  assert.equal(workers.length, 1);
  const portal = {
    ...actor,
    audience: 'portal',
    session: 's2',
    member: 'alice',
    revision: '3',
  };
  await runner.handle(portal, new Channel());
  assert.equal(workers.length, 2);
  assert.equal(workers[0].cookie, undefined);
  await runner.handle({ ...portal, session: 's3' }, new Channel());
  assert.equal(workers.length, 3);
  assert.equal(workers[1].cookie, undefined);
});
