import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs/promises';
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  openLedger,
  reserveLocal,
  registerReservedLocal,
  loadConnectionLedger,
} from '../../../src/network/host/ledger.js';
import {
  createFileLedgerStore,
  createMemoryLedgerStore,
} from '../../../src/network/host/store.js';
import { CODES } from '../../../src/network/host/errors.js';
import {
  IDENTITY,
  boundSessionWithRelation,
  createFixturePlatform,
  createWorld,
  unicast,
} from './fixtures.js';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-host-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const code = (c) => (e) => e?.code === c;

test('connection ledger loads once under caller handle and consumes missing-ledger initialization once', async () => {
  const store = createMemoryLedgerStore();
  const handle = await store.open();
  const registration = { ...IDENTITY, created: true };
  let loads = 0;
  const locked = await loadConnectionLedger(
    {
      ...handle,
      load: () => {
        loads++;
        return handle.load();
      },
    },
    registration,
  );
  assert.equal(locked.state, undefined);
  await locked.initialize(IDENTITY);
  assert.deepEqual(locked.state.identity, IDENTITY);
  await assert.rejects(
    locked.initialize(IDENTITY),
    code(CODES.ledgerUnavailable),
  );
  await assert.rejects(store.open(), code(CODES.ledgerUnavailable));
  assert.equal(loads, 1);
  await handle.close();
  const next = await store.open();
  const existing = await loadConnectionLedger(next, {
    ...registration,
    created: false,
  });
  assert.equal(
    existing.state.identity.nodeIncarnation,
    IDENTITY.nodeIncarnation,
  );
  await next.close();
});

test('file ledger: explicit init, single writer, durable reopen', async (t) => {
  const dir = await tempDir(t);
  const store = createFileLedgerStore({ dir });
  await assert.rejects(
    openLedger({ store, identity: IDENTITY }),
    code(CODES.ledgerUnavailable),
  );
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await assert.rejects(
    openLedger({ store, identity: IDENTITY }),
    code(CODES.ledgerUnavailable),
  );
  await assert.rejects(
    openLedger({ store: createFileLedgerStore({ dir }), identity: IDENTITY }),
    code(CODES.ledgerUnavailable),
  );
  await ledger.update((d) => {
    d.audit.push({ at: 'x', recipientId: 'r', reason: 'probe' });
  });
  await ledger.close();
  const again = await openLedger({ store, identity: IDENTITY });
  assert.equal(again.read().audit.length, 1);
  assert.equal(again.read().revision, 1);
  assert.equal(again.read().receiptRevision, 1);
  await again.close();
  await assert.rejects(
    openLedger({ store, identity: { ...IDENTITY, nodeIncarnation: 'other' } }),
    code(CODES.ledgerUnavailable),
  );
});

test('receipt witness counts evidence changes, survives removal/reopen and cannot be reset', async (t) => {
  const store = createFileLedgerStore({ dir: await tempDir(t) });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  assert.equal(ledger.read().receiptRevision, 0);
  await reserveLocal(ledger, {
    opId: 'local-only',
    purpose: 'bind',
    mappingDigest: 'mapping',
    addressType: 'session',
  });
  assert.equal(ledger.read().revision, 1);
  assert.equal(ledger.read().receiptRevision, 0);
  let expected = 0;
  for (const field of ['recipients', 'inbox', 'results', 'bodies', 'audit']) {
    await ledger.update((draft) => {
      if (field === 'audit')
        draft.audit.push({ at: 'x', recipientId: 'r', reason: 'probe' });
      else draft[field].probe = { marker: field };
    });
    assert.equal(ledger.read().receiptRevision, ++expected, field + ' added');
    await ledger.update(() => {});
    assert.equal(ledger.read().receiptRevision, expected, field + ' unchanged');
    await ledger.update((draft) => {
      if (field === 'audit') draft.audit.length = 0;
      else delete draft[field].probe;
    });
    assert.equal(ledger.read().receiptRevision, ++expected, field + ' removed');
  }
  const before = ledger.read();
  await assert.rejects(
    ledger.update((draft) => {
      draft.receiptRevision = 0;
    }),
    code(CODES.recoveryConflict),
  );
  await assert.rejects(
    ledger.update((draft) => {
      delete draft.receiptRevision;
    }),
    code(CODES.recoveryConflict),
  );
  assert.deepEqual(ledger.read(), before);
  await ledger.close();
  const reopened = await openLedger({ store, identity: IDENTITY });
  assert.equal(reopened.read().receiptRevision, expected);
  await reopened.close();
});

test('legacy ledger never acquires a guessed empty receipt witness', async () => {
  const store = createMemoryLedgerStore();
  const first = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await first.update(() => {});
  await first.close();
  const h = await store.open();
  const old = await h.load();
  delete old.receiptRevision;
  await h.commit(old);
  await h.close();
  const ledger = await openLedger({ store, identity: IDENTITY });
  await ledger.update(() => {});
  assert.equal(ledger.read().receiptRevision, undefined);
  assert.equal(ledger.read().revision, 2);
  await ledger.close();
});

for (const receiptRevision of [-1, 0.5, '0', 1, null])
  test(
    'invalid durable receipt witness is rejected: ' +
      JSON.stringify(receiptRevision),
    async () => {
      const store = createMemoryLedgerStore();
      const ledger = await openLedger({
        store,
        identity: IDENTITY,
        initialize: true,
      });
      await ledger.close();
      const h = await store.open();
      await h.commit({ ...(await h.load()), receiptRevision });
      await h.close();
      await assert.rejects(
        openLedger({ store, identity: IDENTITY }),
        code(CODES.ledgerUnavailable),
      );
    },
  );

test('file ledger: stale lock of a dead pid is reclaimed, a live one is not', async (t) => {
  const dir = await tempDir(t);
  const init = await openLedger({
    store: createFileLedgerStore({ dir }),
    identity: IDENTITY,
    initialize: true,
  });

  test('zero receipt witness cannot hide existing evidence at file load', async () => {
    const store = createMemoryLedgerStore();
    const ledger = await openLedger({
      store,
      identity: IDENTITY,
      initialize: true,
    });
    await ledger.close();
    const h = await store.open();
    const saved = await h.load();
    saved.audit.push({ at: 'x', recipientId: 'r', reason: 'probe' });
    await h.commit(saved);
    await h.close();
    await assert.rejects(
      openLedger({ store, identity: IDENTITY }),
      code(CODES.ledgerUnavailable),
    );
  });
  await init.close();
  await writeFile(
    join(dir, 'ledger.lock'),
    JSON.stringify({ pid: 424242, token: 'old' }),
  );
  await assert.rejects(
    openLedger({
      store: createFileLedgerStore({ dir, isAlive: () => true }),
      identity: IDENTITY,
    }),
    code(CODES.ledgerUnavailable),
  );
  const ledger = await openLedger({
    store: createFileLedgerStore({ dir, isAlive: () => false }),
    identity: IDENTITY,
  });
  const lock = JSON.parse(await readFile(join(dir, 'ledger.lock'), 'utf8'));
  assert.equal(lock.pid, process.pid);
  await ledger.close();
});

for (const transient of ['EPERM', 'EACCES', 'EBUSY'])
  test(`file ledger: Windows ${transient} retries the same synced snapshot without removing the destination`, async (t) => {
    const dir = await tempDir(t);
    let failures = 0,
      attempts = 0;
    const store = createFileLedgerStore({
      dir,
      platform: 'win32',
      fs: {
        ...nodeFs,
        async rename(from, to) {
          attempts++;
          if (failures-- > 0)
            throw Object.assign(new Error('temporarily held by reader'), {
              code: transient,
            });
          await nodeFs.rename(from, to);
        },
        async rm(path, options) {
          assert.notEqual(
            path,
            join(dir, 'ledger.json'),
            'atomic destination must never be deleted',
          );
          await nodeFs.rm(path, options);
        },
      },
    });
    const handle = await store.open();
    t.after(() => handle.close());
    await handle.commit({ original: true });
    attempts = 0;
    failures = 2;
    await handle.commit({ accepted: true, originalRequest: 'unchanged' });
    assert.equal(attempts, 3);
    assert.deepEqual(await handle.load(), {
      accepted: true,
      originalRequest: 'unchanged',
    });
  });

test('file ledger: persistent Windows rename denial remains bounded and keeps the prior snapshot', async (t) => {
  const dir = await tempDir(t);
  let deny = false,
    attempts = 0;
  const handle = await createFileLedgerStore({
    dir,
    platform: 'win32',
    fs: {
      ...nodeFs,
      async rename(from, to) {
        attempts++;
        if (deny) throw Object.assign(new Error('denied'), { code: 'EPERM' });
        await nodeFs.rename(from, to);
      },
    },
  }).open();
  t.after(() => handle.close());
  await handle.commit({ revision: 1 });
  deny = true;
  attempts = 0;
  await assert.rejects(handle.commit({ revision: 2 }), code('EPERM'));
  assert.equal(attempts, 5);
  assert.deepEqual(await handle.load(), { revision: 1 });
});

test('file ledger: rename acknowledgement loss remains uncertain and never rewrites the destination', async (t) => {
  const dir = await tempDir(t);
  let unknown = false,
    attempts = 0;
  const handle = await createFileLedgerStore({
    dir,
    platform: 'win32',
    fs: {
      ...nodeFs,
      async rename(from, to) {
        attempts++;
        await nodeFs.rename(from, to);
        if (unknown)
          throw Object.assign(new Error('rename acknowledgement lost'), {
            code: 'EPERM',
          });
      },
    },
  }).open();
  t.after(() => handle.close());
  await handle.commit({ revision: 1 });
  unknown = true;
  attempts = 0;
  await assert.rejects(handle.commit({ revision: 2 }), code('ENOENT'));
  assert.equal(attempts, 2);
  assert.deepEqual(await handle.load(), { revision: 2 });
});

test('file ledger: POSIX permission and Windows non-transient errors do not retry', async (t) => {
  for (const [platform, failure] of [
    ['linux', 'EPERM'],
    ['win32', 'ENOSPC'],
  ]) {
    const dir = await tempDir(t);
    let attempts = 0;
    const handle = await createFileLedgerStore({
      dir,
      platform,
      fs: {
        ...nodeFs,
        async rename() {
          attempts++;
          throw Object.assign(new Error('denied'), { code: failure });
        },
      },
    }).open();
    t.after(() => handle.close());
    await assert.rejects(handle.commit({ revision: 1 }), code(failure));
    assert.equal(attempts, 1);
  }
});

test('file ledger: crash mid-commit keeps the previous snapshot; ENOSPC never half-applies', async (t) => {
  const dir = await tempDir(t);
  let failAt = null;
  const store = createFileLedgerStore({
    dir,
    beforeStep(step) {
      if (step === failAt) {
        failAt = null;
        throw Object.assign(new Error('injected'), { code: 'ENOSPC' });
      }
    },
  });
  const ledger = await openLedger({
    store,
    identity: IDENTITY,
    initialize: true,
  });
  await reserveLocal(ledger, {
    opId: 'a',
    purpose: 't',
    mappingDigest: 'm',
    addressType: 'session',
  });
  failAt = 'rename';
  await assert.rejects(
    ledger.update((d) => {
      d.localHighWater = '9';
    }),
    code('ENOSPC'),
  );
  // In-memory view did not move; disk still holds revision with local 1.
  assert.equal(ledger.read().localHighWater, '1');
  ledger.abandon();
  assert.ok((await readdir(dir)).includes('ledger.json.tmp'));
  const reopened = await openLedger({
    store: createFileLedgerStore({ dir, isAlive: () => false }),
    identity: IDENTITY,
  });
  assert.equal(reopened.read().localHighWater, '1');
  assert.ok(!(await readdir(dir)).includes('ledger.json.tmp'));
  await reopened.close();
  await writeFile(join(dir, 'ledger.json'), '{"version":1,');
  await assert.rejects(
    openLedger({ store: createFileLedgerStore({ dir }), identity: IDENTITY }),
    code(CODES.ledgerUnavailable),
  );
});

test('local counter: starts at 1, persists before exposure, burns on crash, never goes back', async (t) => {
  const dir = await tempDir(t);
  const platform = createFixturePlatform();
  const open = (initialize = false) =>
    openLedger({
      store: createFileLedgerStore({ dir, isAlive: () => false }),
      identity: IDENTITY,
      initialize,
    });
  let ledger = await open(true);
  const first = await reserveLocal(ledger, {
    opId: 'op1',
    purpose: 't',
    mappingDigest: 'm',
    addressType: 'session',
  });
  assert.equal(first.local, '1');
  await registerReservedLocal(ledger, 'op1', platform.network.registerLocal);
  const second = await reserveLocal(ledger, {
    opId: 'op2',
    purpose: 't',
    mappingDigest: 'm',
    addressType: 'session',
  });
  assert.equal(second.local, '2');
  // Queue head unsettled: a later op cannot reserve a bigger number.
  await assert.rejects(
    reserveLocal(ledger, {
      opId: 'op3',
      purpose: 't',
      mappingDigest: 'm',
      addressType: 'session',
    }),
    code(CODES.localQueueBusy),
  );
  // LOCAL_REGISTER response lost, then the process dies.
  platform.drop.register = 1;
  await assert.rejects(
    registerReservedLocal(ledger, 'op2', platform.network.registerLocal),
  );
  ledger.abandon();
  ledger = await open();
  const resumed = await reserveLocal(ledger, {
    opId: 'op2',
    purpose: 't',
    mappingDigest: 'm',
    addressType: 'session',
  });
  assert.equal(resumed.local, '2');
  assert.equal(resumed.fingerprint, second.fingerprint);
  const reg = await registerReservedLocal(
    ledger,
    'op2',
    platform.network.registerLocal,
  );
  assert.equal(reg.state, 'registered');
  const third = await reserveLocal(ledger, {
    opId: 'op3',
    purpose: 't',
    mappingDigest: 'm',
    addressType: 'session',
  });
  assert.equal(third.local, '3');
  // Crash after reserve, before register: 3 is reserved and stays the head.
  ledger.abandon();
  ledger = await open();
  assert.equal(ledger.read().localHighWater, '3');
  assert.deepEqual(ledger.read().localQueue, ['op3']);
  await ledger.close();
});

test('rolled-back ledger snapshot collides with the platform high-water → recovery conflict', async () => {
  const store = createMemoryLedgerStore();
  const world = await createWorld({ store });
  await boundSessionWithRelation(world, { hostSessionId: 'h1' });
  const old = store.snapshot();
  world.host.addSession('h2', { cwd: 'D:/h2' });
  await world.adapter.bindExistingSession({
    opId: 'b2',
    hostSessionId: 'h2',
    cwd: 'D:/h2',
  });
  // Whole-ledger rollback to before local 2 was registered.
  world.ledger.abandon();
  store.crash();
  store.restore(old);
  const adapter = await world.boot(false);
  world.host.addSession('h3', { cwd: 'D:/h3' });
  await assert.rejects(
    adapter.bindExistingSession({
      opId: 'b3',
      hostSessionId: 'h3',
      cwd: 'D:/h3',
    }),
    code(CODES.localAllocationConflict),
  );
  assert.equal(
    world.ledger.read().identityConflict,
    CODES.localAllocationConflict,
  );
  await assert.rejects(
    reserveLocal(world.ledger, {
      opId: 'b4',
      purpose: 't',
      mappingDigest: 'm',
      addressType: 'session',
    }),
    code(CODES.recoveryConflict),
  );
  const { receipts } = await world.platform.pump(adapter, [
    unicast({ recipientId: 'z1', local: '1' }),
  ]);
  assert.equal(receipts[0].status, 'retry');
  assert.equal(receipts[0].code, CODES.recoveryConflict);
  assert.equal(world.host.counts.prompt, 0);
});

test('only one simultaneous ledger opener owns the directory, including stale recovery', async (t) => {
  const dir = await tempDir(t);
  for (const stale of [false, true]) {
    if (stale)
      await writeFile(
        join(dir, 'ledger.lock'),
        JSON.stringify({ pid: 98765, token: 'old' }),
      );
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        openLedger({
          store: createFileLedgerStore({
            dir,
            isAlive: (pid) => pid === process.pid,
          }),
          identity: IDENTITY,
          initialize: true,
        }),
      ),
    );
    const owners = results.filter((item) => item.status === 'fulfilled');
    assert.equal(owners.length, 1);
    const ledger = owners[0].value;
    await ledger.update(() => {});
    await ledger.close();
    assert.deepEqual(await readdir(dir), ['ledger.json']);
  }
});
test('unreadable and live same-pid locks are never stolen', async (t) => {
  const dir = await tempDir(t),
    path = join(dir, 'ledger.lock');
  for (const raw of [
    '',
    JSON.stringify({ pid: process.pid, token: 'worker' }),
  ]) {
    await writeFile(path, raw);
    await assert.rejects(
      createFileLedgerStore({ dir }).open(),
      code(CODES.ledgerUnavailable),
    );
    assert.equal(await readFile(path, 'utf8'), raw);
  }
});

test('recovery survives repeated reclaimer crashes and admits exactly one competing process', async (t) => {
  const dir = await tempDir(t);
  const script = join(dir, 'worker.mjs');
  const storeUrl = new URL(
    '../../../src/network/host/store.js',
    import.meta.url,
  );
  await writeFile(
    script,
    `import { createFileLedgerStore } from ${JSON.stringify(storeUrl.href)};
    import * as fs from 'node:fs/promises';
    const [dir, mode] = process.argv.slice(2);
    process.once('message', async () => {
      try {
        const h = await createFileLedgerStore({dir,fs:{...fs,async link(source,dest){
          await fs.link(source,dest);
          if(mode === 'crash' && dest.includes('.reclaim.')) process.exit(71);
        }}}).open();
        process.once('message', async()=>{ await h.close();process.exit(0); });
        process.send('owner');
      } catch (e) { process.send(e.code,()=>process.exit(0)); }
    });
    process.send('ready');`,
  );
  const worker = (mode) => {
    const child = fork(script, [dir, mode], {
      execArgv: [],
      windowsHide: true,
    });
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    return { child, ready: once(child, 'message'), done: once(child, 'exit') };
  };
  await writeFile(
    join(dir, 'ledger.lock'),
    JSON.stringify({ pid: 2147483647, token: 'dead' }),
  );
  for (let i = 0; i < 2; i++) {
    const w = worker('crash');
    await w.ready;
    w.child.send('start');
    assert.equal((await w.done)[0], 71);
  }
  const workers = Array.from({ length: 4 }, () => worker('race'));
  await Promise.all(workers.map((w) => w.ready));
  const results = await Promise.all(
    workers.map(async ({ child }) => {
      const answer = once(child, 'message');
      child.send('start');
      return (await answer)[0];
    }),
  );
  workers.forEach(({ child }, i) => {
    if (results[i] === 'owner') child.send('release');
  });
  await Promise.all(workers.map((w) => w.done));
  assert.deepEqual(
    results.sort(),
    [
      CODES.ledgerUnavailable,
      CODES.ledgerUnavailable,
      CODES.ledgerUnavailable,
      'owner',
    ].sort(),
  );
  const next = await createFileLedgerStore({ dir }).open();
  await next.close();
  assert.equal(
    (await readdir(dir)).some((name) => name.includes('.reclaim.')),
    false,
  );
});
