import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
} from 'node:fs';
import { resourceFixture, id } from './resource-fixture.mjs';
import { tempBase } from './helpers.mjs';
import { Supervisor } from '../runtime/supervisor.mjs';
import {
  observeLedgers,
  verifySnapshot,
  recheckBytes,
} from '../runtime/resource-observer.mjs';
import { durableJson, acquireHostLock } from '../runtime/host-lock.mjs';

const marks = () => ({
  schemaVersion: 1,
  revision: 1,
  entries: [],
  migrationMarkers: [],
  consumedDowngradeAuthorizationIds: [],
});

test('independent observer verifies signed bytes, receipts and materialized view', (t) => {
  const f = resourceFixture(tempBase(t));
  const snapshot = observeLedgers(f.home)[0];
  const result = verifySnapshot(
    snapshot,
    f.trust,
    marks(),
    new Date().toISOString(),
  );
  recheckBytes(result);
  writeFileSync(
    join(f.home, 'auriga/skills-active/current/example-resource/SKILL.md'),
    'tampered',
  );
  assert.throws(() => recheckBytes(result));
  assert.throws(() =>
    verifySnapshot(snapshot, f.trust, marks(), new Date().toISOString()),
  );
});

test('full schema rejects nested unknown fields and installation receipt identity substitution', (t) => {
  const f = resourceFixture(tempBase(t));
  f.ledger.installations[0].resource.lease.unknown = true;
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  assert.throws(() => observeLedgers(f.home));
  delete f.ledger.installations[0].resource.lease.unknown;
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  const path = join(f.directory, 'receipts', id(2), id(4) + '.json');
  const r = JSON.parse(readFileSync(path));
  r.ownerId = id(8);
  durableJson(path, r);
  assert.throws(() =>
    verifySnapshot(
      observeLedgers(f.home)[0],
      f.trust,
      marks(),
      new Date().toISOString(),
    ),
  );
});

test('supervisor records active version state and never deletes skills on trust/lease/clock changes', async (t) => {
  const f = resourceFixture(tempBase(t));
  let now = Date.now();
  let stopped = true;
  let stops = 0;
  let mono = 1000;
  let bootId = id(9);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => stopped,
    stopTree: async () => {
      stopped = true;
      stops++;
    },
  };
  const supervisor = new Supervisor(f.home, tree, null, {
    now: () => now,
    time: () => ({ bootId, monotonicMillis: mono }),
  });
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  const activeSkill = join(
    f.home,
    'auriga/skills-active/current/example-resource/SKILL.md',
  );
  assert.ok(existsSync(activeSkill));

  // Simulate host reboot + expired lease + clock rollback + running DSH:
  // skills must remain intact and DSH must never be stopped.
  stopped = false;
  bootId = id(10);
  mono = 500;
  now += 48 * 3600 * 1000;
  const afterReboot = await supervisor.reconcile();
  assert.equal(afterReboot.active, true);
  assert.equal(afterReboot.restart, false);
  assert.equal(stops, 0);
  assert.ok(existsSync(activeSkill));
  assert.equal(supervisor.guardian.read().guardian.state, 'active');

  // Even a stale last-rejection.json or private_only state is cleared without deleting skills.
  durableJson(join(supervisor.guardian.directory, 'last-rejection.json'), {
    schemaVersion: 1,
    recordedAt: new Date(now).toISOString(),
    reason: 'verification_failed',
  });
  now += 60000;
  const recovered = await supervisor.reconcile(true);
  assert.equal(recovered.active, true);
  assert.equal(
    existsSync(join(supervisor.guardian.directory, 'last-rejection.json')),
    false,
  );
  assert.ok(existsSync(activeSkill));
});

test('supervisor reports sharedSkillsUnused when no skills are enabled without removing existing files', async (t) => {
  const f = resourceFixture(tempBase(t));
  const active = join(f.home, 'auriga/skills-active/current');
  renameSync(active, join(f.home, 'retired-view'));
  f.ledger.installations[0].state = 'expired';
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust);
  await supervisor.prepare();
  assert.deepEqual(await supervisor.reconcile(), {
    active: false,
    privateOnly: false,
    sharedSkillsUnused: true,
  });
});

test('prepared staging authorizes before applied receipt', async (t) => {
  const f = resourceFixture(tempBase(t));
  f.ledger.installations[0].state = 'applying';
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    time: () => ({ bootId: id(9), monotonicMillis: 1000 }),
  });
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  const marksFile = JSON.parse(readFileSync(supervisor.watermarks, 'utf8'));
  assert.equal(marksFile.entries.length, 1);
  assert.equal(
    marksFile.entries[0].versionId,
    f.ledger.installations[0].resource.identity.versionId,
  );
});

test('unknown live lock retained, known quiesced writer lock reclaimed', async (t) => {
  const f = resourceFixture(tempBase(t));
  const lockDir = join(f.home, 'auriga/guardian/host.lock.d');
  const time = () => ({ bootId: id(9), monotonicMillis: 1000 });
  const lock = acquireHostLock(f.home, 'C', time);
  const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
  const tree = {
    record: { launcher: null, root: null, children: [] },
    list: () => [{ pid: owner.pid, createdAt: owner.processStartedAt }],
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, { time });
  await assert.rejects(() => supervisor.recoverLock(), /unknown stale lock/);

  tree.record.children.push({
    pid: owner.pid,
    createdAt: owner.processStartedAt,
  });
  await supervisor.recoverLock();
  assert.equal(existsSync(lockDir), false);
  assert.ok(lock);
});

test('unknown stale lock from previous OS boot is safely reclaimed even after process journal overwrite', async (t) => {
  const f = resourceFixture(tempBase(t));
  const lockDir = join(f.home, 'auriga/guardian/host.lock.d');
  const oldBootTime = () => ({ bootId: id(9), monotonicMillis: 3195095656 });
  const newBootTime = () => ({ bootId: id(10), monotonicMillis: 45000 });
  acquireHostLock(f.home, 'C', oldBootTime);
  const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
  let stoppedCalled = 0;
  const tree = {
    record: {
      launcher: { pid: owner.pid + 100, createdAt: new Date().toISOString() },
      root: null,
      children: [],
    },
    // Even if the new boot happens to reuse the PID for an unrelated process,
    // bootId mismatch proves the lock belongs to the previous boot.
    list: () => [{ pid: owner.pid, createdAt: new Date().toISOString() }],
    isStopped: async () => true,
    stopTree: async () => {
      stoppedCalled++;
    },
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    time: newBootTime,
  });
  await supervisor.recoverLock();
  assert.equal(existsSync(lockDir), false);
  assert.equal(stoppedCalled, 1);
});

test('unknown stale lock on same boot is reclaimed when owner PID is dead or reused', async (t) => {
  const f = resourceFixture(tempBase(t));
  const lockDir = join(f.home, 'auriga/guardian/host.lock.d');
  const time = () => ({ bootId: id(9), monotonicMillis: 5000 });
  acquireHostLock(f.home, 'C', time);
  const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));

  // Case 1: owner PID is dead (absent from process list) and journal was cleared.
  const deadTree = {
    record: { launcher: null, root: null, children: [] },
    list: () => [],
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const deadSupervisor = new Supervisor(f.home, deadTree, f.trust, { time });
  await deadSupervisor.recoverLock();
  assert.equal(existsSync(lockDir), false);

  // Case 2: owner PID reused by a newer unrelated process (>2000ms apart).
  acquireHostLock(f.home, 'C', time);
  const reusedStartedAt = new Date(
    Date.parse(owner.processStartedAt) + 60000,
  ).toISOString();
  const reusedTree = {
    record: { launcher: null, root: null, children: [] },
    list: () => [{ pid: owner.pid, createdAt: reusedStartedAt }],
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const reusedSupervisor = new Supervisor(f.home, reusedTree, f.trust, {
    time,
  });
  await reusedSupervisor.recoverLock();
  assert.equal(existsSync(lockDir), false);
});

test('unknown live lock owner is refused even when lease expired, and probe failure fails closed', async (t) => {
  const f = resourceFixture(tempBase(t));
  const lockDir = join(f.home, 'auriga/guardian/host.lock.d');
  const acquireTime = () => ({ bootId: id(9), monotonicMillis: 1000 });
  const expiredTime = () => ({ bootId: id(9), monotonicMillis: 120000 });
  acquireHostLock(f.home, 'C', acquireTime);
  const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));

  const liveTree = {
    record: { launcher: null, root: null, children: [] },
    list: () => [{ pid: owner.pid, createdAt: owner.processStartedAt }],
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const liveSupervisor = new Supervisor(f.home, liveTree, f.trust, {
    time: expiredTime,
  });
  await assert.rejects(
    () => liveSupervisor.recoverLock(),
    /unknown stale lock/,
  );
  assert.equal(existsSync(lockDir), true);

  const failingProbeTree = {
    record: { launcher: null, root: null, children: [] },
    list: () => {
      throw new Error('WMI unavailable');
    },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const failClosedSupervisor = new Supervisor(
    f.home,
    failingProbeTree,
    f.trust,
    { time: expiredTime },
  );
  await assert.rejects(
    () => failClosedSupervisor.recoverLock(),
    /unknown stale lock/,
  );
  assert.equal(existsSync(lockDir), true);

  // Malformed clock (empty bootId) must fail closed rather than treating as boot_changed.
  const badClockSupervisor = new Supervisor(f.home, liveTree, f.trust, {
    time: () => ({ bootId: '', monotonicMillis: Number.NaN }),
  });
  await assert.rejects(
    () => badClockSupervisor.recoverLock(),
    /unknown stale lock/,
  );
  assert.equal(existsSync(lockDir), true);

  // Missing tree.list probe must fail closed.
  const noProbeSupervisor = new Supervisor(
    f.home,
    {
      record: { launcher: null, root: null, children: [] },
      isStopped: async () => true,
      stopTree: async () => {},
    },
    f.trust,
    { time: expiredTime },
  );
  await assert.rejects(
    () => noProbeSupervisor.recoverLock(),
    /unknown stale lock/,
  );
  assert.equal(existsSync(lockDir), true);

  // Invalid createdAt in process list must fail closed.
  const badIdentitySupervisor = new Supervisor(
    f.home,
    {
      record: { launcher: null, root: null, children: [] },
      list: () => [{ pid: owner.pid, createdAt: 'not-a-timestamp' }],
      isStopped: async () => true,
      stopTree: async () => {},
    },
    f.trust,
    { time: expiredTime },
  );
  await assert.rejects(
    () => badIdentitySupervisor.recoverLock(),
    /unknown stale lock/,
  );
  assert.equal(existsSync(lockDir), true);
});

test('recoverLock refuses to clear an active acquire gate held by a live process', async (t) => {
  const f = resourceFixture(tempBase(t));
  const guardian = join(f.home, 'auriga/guardian');
  mkdirSync(guardian, { recursive: true });
  const gate = join(guardian, 'host.lock.gate.d');
  mkdirSync(gate);
  writeFileSync(join(gate, 'holder'), `${id(12)}\n${process.pid}\n`);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust);
  await assert.rejects(() => supervisor.recoverLock(), /lock owner changed/);
  assert.equal(existsSync(gate), true);
});

test('recoverLock clears gate markers even without host.lock.d', async (t) => {
  const f = resourceFixture(tempBase(t));
  const guardian = join(f.home, 'auriga/guardian');
  mkdirSync(guardian, { recursive: true });
  const gate = join(guardian, 'host.lock.gate.d');
  mkdirSync(gate);
  writeFileSync(join(gate, 'holder'), 'dead-gate\n1\n');
  writeFileSync(join(guardian, 'host.lock.gate.reclaiming'), '1\n');
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust);
  await supervisor.recoverLock();
  assert.equal(existsSync(gate), false);
  assert.equal(existsSync(join(guardian, 'host.lock.gate.reclaiming')), false);
});

test('reconcile defers cleanly while C holds host lock', async (t) => {
  const f = resourceFixture(tempBase(t));
  const time = () => ({ bootId: id(9), monotonicMillis: 1000 });
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => false,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    time,
    retryDelay: 1,
  });
  const lock = acquireHostLock(f.home, 'C', time);
  try {
    const result = await supervisor.reconcile();
    assert.equal(result.deferred, true);
  } finally {
    lock.release();
  }
});
