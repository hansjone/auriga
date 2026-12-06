import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  cpSync,
  unlinkSync,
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
test('private polling skips inactive transaction history but validates it when selected again', async (t) => {
  const f = resourceFixture(tempBase(t));
  const active = join(f.home, 'auriga/skills-active/current');
  renameSync(active, join(f.home, 'retired-view'));
  const ledgerFile = join(f.directory, 'ledger.json');
  const transactions = join(f.directory, 'transactions');
  mkdirSync(transactions, { recursive: true });
  f.ledger.installations[0].state = 'expired';
  durableJson(ledgerFile, f.ledger);
  writeFileSync(join(transactions, id(7) + '.json'), '{}');
  assert.throws(() => observeLedgers(f.home));
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust);
  await supervisor.prepare();
  assert.deepEqual(await supervisor.reconcile(), {
    privateOnly: true,
    sharedSkillsUnused: true,
  });
  f.ledger.installations[0].state = 'applying';
  durableJson(ledgerFile, f.ledger);
  assert.throws(() => supervisor.snapshot());
});

test('supervisor persists high-water marks and earliest lease, then independently disables revoked bytes', async (t) => {
  const f = resourceFixture(tempBase(t));
  let now = Date.now();
  let stopped = true;
  let stops = 0;
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => stopped,
    stopTree: async () => {
      stopped = true;
      stops++;
    },
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    now: () => now,
    time: () => ({ bootId: id(9), monotonicMillis: now }),
  });
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert.equal(supervisor.marks().entries[0].releaseSequence, 7);
  stopped = false;
  f.cache(
    JSON.stringify(
      f.revocations(2, [
        {
          packageId: id(2),
          versionId: id(4),
          digest: f.ref.identity.manifestDigest,
        },
      ]),
    ),
  );
  await supervisor.reconcile();
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
  assert.equal(stops, 1);
  assert.equal(supervisor.marks().entries[0].releaseSequence, 7);
  assert(supervisor.guardian.cleared());
  await supervisor.reconcile(true); // Offline private startup survives stale C installation records.
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
  stopped = false;
  await supervisor.reconcile();
  assert.equal(stopped, false);
});
for (const mode of ['clock_rollback', 'lease_expired', 'identity_changed'])
  test(`supervisor stops before isolation: ${mode}`, async (t) => {
    const f = resourceFixture(tempBase(t));
    let now = Date.now(),
      mono = 1000;
    let stopped = true;
    const tree = {
      record: { launcher: null, root: null, children: [] },
      isStopped: async () => stopped,
      stopTree: async () => {
        stopped = true;
      },
    };
    const supervisor = new Supervisor(f.home, tree, f.trust, {
      now: () => now,
      time: () => ({ bootId: id(9), monotonicMillis: mono }),
    });
    await supervisor.prepare();
    stopped = false;
    if (mode === 'clock_rollback') now -= 120001;
    if (mode === 'lease_expired') mono += 3600001;
    if (mode === 'identity_changed') {
      renameSync(
        join(f.home, 'auriga/resources', id(1), id(5)),
        join(f.home, 'auriga/resources', id(1), id(8)),
      );
      f.ledger.ownerId = id(8);
      durableJson(
        join(
          f.home,
          'auriga/resources',
          id(1),
          id(8),
          id(3),
          'skills/ledger.json',
        ),
        f.ledger,
      );
    }
    await supervisor.reconcile();
    assert(stopped);
    assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
    assert.equal(supervisor.guardian.read().guardian.reason, mode);
  });

test('prepared staging authorizes before applied receipt', (t) => {
  const f = resourceFixture(tempBase(t));
  f.ledger.installations[0].state = 'applying';
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  const transactionId = id(7);
  mkdirSync(join(f.directory, 'staging', transactionId), { recursive: true });
  renameSync(
    join(f.home, 'auriga/skills-active/current/example-resource'),
    join(f.directory, 'staging', transactionId, 'example-resource'),
  );
  mkdirSync(join(f.directory, 'transactions'), { recursive: true });
  durableJson(join(f.directory, 'transactions', transactionId + '.json'), {
    schemaVersion: 1,
    tenantId: f.ledger.tenantId,
    ownerId: f.ledger.ownerId,
    hostId: f.ledger.hostId,
    transactionId,
    writer: 'plugin',
    operation: 'activate',
    phase: 'prepared',
    expectedLedgerRevision: 1,
    selectionRevision: 1,
    generation: 1,
    receiptId: id(6),
    recordedAt: new Date().toISOString(),
  });
  const verified = verifySnapshot(
    observeLedgers(f.home)[0],
    f.trust,
    marks(),
    new Date().toISOString(),
  );
  recheckBytes(verified);
  writeFileSync(
    join(
      f.directory,
      'staging',
      transactionId,
      'example-resource',
      'extra.txt',
    ),
    'unverified',
  );
  assert.throws(() => recheckBytes(verified));
});
test('unknown stale lock retained, known quiesced writer lock reclaimed', async (t) => {
  const home = tempBase(t);
  const lock = acquireHostLock(home, 'C', () => ({
    bootId: id(9),
    monotonicMillis: 1000,
  }));
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(home, tree, null);
  await assert.rejects(supervisor.recoverLock());
  assert(existsSync(join(home, 'auriga/guardian/host.lock.d/owner.json')));
  supervisor.previousLauncher = {
    pid: lock.owner.pid,
    createdAt: lock.owner.processStartedAt,
  };
  await supervisor.recoverLock();
  assert(!existsSync(join(home, 'auriga/guardian/host.lock.d')));
});
async function crossHostFixture(t) {
  const f = resourceFixture(tempBase(t));
  let stopped = true;
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => stopped,
    stopTree: async () => {
      stopped = true;
    },
  };
  const supervisor = new Supervisor(f.home, tree, f.trust);
  await supervisor.prepare();
  await supervisor.guardian.disable('identity_changed');
  const state = supervisor.guardian.read();
  const receiptId = state.lastDisableReceiptId;
  const receiptFile = join(
    f.home,
    'auriga/guardian/disable-receipts',
    `${receiptId}.json`,
  );
  f.renew();
  const directory = join(f.directory, '..', '..', id(8), 'skills');
  const ledger = structuredClone(f.ledger);
  ledger.hostId = id(8);
  ledger.installations[0].clientId = id(8);
  ledger.installations[0].state = 'applying';
  mkdirSync(directory, { recursive: true });
  cpSync(join(f.directory, 'cache'), join(directory, 'cache'), {
    recursive: true,
  });
  mkdirSync(join(directory, 'staging', id(7)), { recursive: true });
  cpSync(
    join(
      f.home,
      'auriga/skills-active/quarantine',
      receiptId,
      'example-resource',
    ),
    join(directory, 'staging', id(7), 'example-resource'),
    { recursive: true },
  );
  mkdirSync(join(directory, 'transactions'), { recursive: true });
  durableJson(join(directory, 'transactions', `${id(7)}.json`), {
    schemaVersion: 1,
    tenantId: ledger.tenantId,
    ownerId: ledger.ownerId,
    hostId: ledger.hostId,
    transactionId: id(7),
    writer: 'plugin',
    operation: 'activate',
    phase: 'prepared',
    expectedLedgerRevision: 1,
    selectionRevision: 1,
    generation: 1,
    receiptId: id(6),
    recordedAt: new Date().toISOString(),
  });
  durableJson(join(directory, 'ledger.json'), ledger);
  f.ledger.installations = [];
  f.ledger.processedDisableReceiptIds = [receiptId];
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  return {
    f,
    supervisor,
    tree,
    ledger,
    directory,
    receiptId,
    receiptFile,
    runPrivate: () => {
      stopped = false;
    },
  };
}

test('cross-host activation uses receipt owner acknowledgment and survives repeated reconcile', async (t) => {
  const { supervisor, ledger, receiptId } = await crossHostFixture(t);
  assert.deepEqual(ledger.processedDisableReceiptIds, []);
  assert.equal((await supervisor.reconcile()).active, true);
  assert.equal(supervisor.guardian.read().guardian.hostId, id(8));
  assert.equal(supervisor.guardian.read().lastDisableReceiptId, receiptId);
  assert.equal((await supervisor.reconcile()).active, true);
  assert.equal((await supervisor.reconcile(true)).active, true);
});

test('active cross-host fast path still requires receipt owner acknowledgment', async (t) => {
  const { f, supervisor } = await crossHostFixture(t);
  assert.equal((await supervisor.reconcile()).active, true);
  f.ledger.processedDisableReceiptIds = [];
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  assert.equal((await supervisor.reconcile()).privateOnly, true);
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
});

for (const mode of [
  'missing',
  'unacknowledged',
  'candidate-only',
  'wrong-identity',
  'wrong-id',
  'wrong-transaction',
  'wrong-quarantine',
  'process-running',
  'view-not-cleared',
  'session-not-required',
  'pending-isolation',
])
  test(`cross-host activation rejects disable receipt: ${mode}`, async (t) => {
    const { f, supervisor, ledger, directory, receiptId, receiptFile } =
      await crossHostFixture(t);
    const receipt = JSON.parse(readFileSync(receiptFile));
    if (mode === 'missing') unlinkSync(receiptFile);
    else if (mode === 'unacknowledged' || mode === 'candidate-only') {
      f.ledger.processedDisableReceiptIds = [];
      durableJson(join(f.directory, 'ledger.json'), f.ledger);
      if (mode === 'candidate-only') {
        ledger.processedDisableReceiptIds = [receiptId];
        durableJson(join(directory, 'ledger.json'), ledger);
      }
    } else if (mode === 'pending-isolation') {
      const state = supervisor.guardian.read();
      state.pendingIsolation = {
        transactionId: receiptId,
        quarantinePath: receipt.quarantinePath,
        phase: 'receipt_written',
      };
      durableJson(supervisor.guardian.file, state);
    } else {
      if (mode === 'wrong-identity') receipt.hostId = id(10);
      if (mode === 'wrong-id') receipt.receiptId = id(10);
      if (mode === 'wrong-transaction') receipt.transactionId = id(10);
      if (mode === 'wrong-quarantine')
        receipt.quarantinePath = `auriga/skills-active/quarantine/${id(10)}`;
      if (mode === 'process-running') receipt.processStopped = false;
      if (mode === 'view-not-cleared') receipt.viewCleared = false;
      if (mode === 'session-not-required') receipt.newSessionRequired = false;
      durableJson(receiptFile, receipt);
    }
    assert.equal((await supervisor.reconcile()).privateOnly, true);
    assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
  });

test('cross-host receipt tampered before commit is rejected without stopping private tree', async (t) => {
  const { supervisor, tree, receiptFile, runPrivate } =
    await crossHostFixture(t);
  runPrivate();
  const receipt = JSON.parse(readFileSync(receiptFile));
  receipt.hostId = id(10);
  durableJson(receiptFile, receipt);
  assert.equal((await supervisor.reconcile()).privateOnly, true);
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
  assert.equal(await tree.isStopped(), false);
});

test('shared skill activation from private_only activates in place without restarting DSH', async (t) => {
  const { supervisor, tree, runPrivate } = await crossHostFixture(t);
  runPrivate();
  assert.deepEqual(await supervisor.reconcile(), {
    active: true,
    restart: false,
  });
  assert.equal(await tree.isStopped(), false);
  assert.equal(existsSync(supervisor.restartNotice), false);
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
});

test('revocation blocks shared skill activation from private_only without stopping DSH', async (t) => {
  const { supervisor, tree, runPrivate } = await crossHostFixture(t);
  runPrivate();
  supervisor.shellSnapshot = () => ({ state: 'revoked' });
  assert.equal((await supervisor.reconcile()).privateOnly, true);
  assert.equal(existsSync(supervisor.restartNotice), false);
  assert.equal(await tree.isStopped(), false); // Already isolated, no shared view to revoke.
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
});

test('different boot reverifies and preserves active shared skills', async (t) => {
  const f = resourceFixture(tempBase(t));
  let now = Date.now(),
    mono = 10000,
    bootId = id(9);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => true,
    stopTree: async () => {},
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    now: () => now,
    time: () => ({ bootId, monotonicMillis: mono }),
  });
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  const oldDeadline =
    supervisor.guardian.read().clock.leaseDeadlineMonotonicMillis;
  now += 5 * 60 * 1000;
  // Simulate a new boot whose monotonic uptime is already higher than the
  // previous boot's leaseDeadlineMonotonicMillis.
  mono = oldDeadline + 60000;
  bootId = id(10);
  const afterReboot = new Supervisor(f.home, tree, f.trust, {
    now: () => now,
    time: () => ({ bootId, monotonicMillis: mono }),
  });
  const outcome = await afterReboot.reconcile(true);
  assert.equal(outcome.active, true);
  assert.equal(afterReboot.guardian.read().guardian.state, 'active');
  assert.equal(afterReboot.guardian.read().clock.bootId, bootId);
  assert.equal(afterReboot.guardian.read().clock.lastMonotonicMillis, mono);
  assert(afterReboot.guardian.read().clock.leaseDeadlineMonotonicMillis > mono);
  assert(!afterReboot.guardian.cleared());
  assert(
    existsSync(
      join(f.home, 'auriga/skills-active/current/example-resource/SKILL.md'),
    ),
  );
  // A subsequent steady-state tick on the new boot must remain active.
  now += 5000;
  mono += 5000;
  const followUp = await afterReboot.reconcile(false);
  assert.equal(followUp.active, true);
  assert.equal(afterReboot.guardian.read().guardian.state, 'active');
});

test('expired authorizedLedger in private_only does not block fresh online recovery', async (t) => {
  const home = tempBase(t);
  let now = Date.now(),
    mono = 1000,
    stopped = true;
  const f1 = resourceFixture(home, now, 3600000);
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => stopped,
    stopTree: async () => {
      stopped = true;
    },
  };
  const supervisor = new Supervisor(home, tree, f1.trust, {
    now: () => now,
    time: () => ({ bootId: id(9), monotonicMillis: mono }),
  });
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert(existsSync(supervisor.authorizedLedger));

  // Advance clock beyond old lease + envelope expiry -> enters private_only.
  stopped = false;
  now += 7200000;
  mono += 7200000;
  await supervisor.reconcile();
  assert.equal(supervisor.guardian.read().guardian.state, 'private_only');
  assert(supervisor.guardian.cleared());
  const rejectionFile = join(
    supervisor.guardian.directory,
    'last-rejection.json',
  );
  assert(existsSync(rejectionFile));
  assert.equal(
    JSON.parse(readFileSync(rejectionFile, 'utf8')).reason,
    'lease_expired',
  );

  // Simulate an older client leaving an expired authorizedLedger behind on disk
  // while already in private_only, then re-install a fresh signed online skill.
  // Guardian must verify the new snapshot, clear the legacy expired
  // authorizedLedger on activation, and stay active after commit().
  durableJson(supervisor.authorizedLedger, f1.ledger);
  assert(existsSync(supervisor.authorizedLedger));
  stopped = true;
  const f2 = resourceFixture(home, now, 3600000);
  supervisor.trust = f2.trust;
  supervisor.startedAt = now - 1000;
  const txId = id(99);
  const staging = join(f2.directory, 'staging', txId, 'example-resource');
  mkdirSync(staging, { recursive: true });
  cpSync(join(home, 'auriga/skills-active/current/example-resource'), staging, {
    recursive: true,
  });
  // Clear skills-active/current again so it mirrors private_only cleared state.
  unlinkSync(
    join(home, 'auriga/skills-active/current/example-resource/SKILL.md'),
  );
  mkdirSync(join(f2.directory, 'transactions'), { recursive: true });
  f2.ledger.revision = 2;
  f2.ledger.selectionRevision = 2;
  f2.ledger.generation = 2;
  f2.ledger.processedDisableReceiptIds = [
    supervisor.guardian.read().lastDisableReceiptId,
  ];
  f2.ledger.installations[0].selectionRevision = 2;
  f2.ledger.installations[0].generation = 2;
  f2.ledger.installations[0].state = 'applying';
  durableJson(join(f2.directory, 'ledger.json'), f2.ledger);
  durableJson(join(f2.directory, 'transactions', `${txId}.json`), {
    schemaVersion: 1,
    transactionId: txId,
    tenantId: f2.ledger.tenantId,
    ownerId: f2.ledger.ownerId,
    hostId: f2.ledger.hostId,
    writer: 'plugin',
    operation: 'install',
    phase: 'prepared',
    expectedLedgerRevision: 2,
    selectionRevision: 2,
    generation: 2,
    receiptId: id(6),
    recordedAt: new Date(now).toISOString(),
  });
  // Remove empty skill dir so guardian.cleared() is true.
  const { rmSync } = await import('node:fs');
  rmSync(join(home, 'auriga/skills-active/current/example-resource'), {
    recursive: true,
    force: true,
  });

  const recovered = await supervisor.reconcile();
  assert.equal(
    recovered.active,
    true,
    `unexpected privateReason: ${supervisor.privateReason}`,
  );
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert.equal(existsSync(rejectionFile), false);
  // Stale expired authorizedLedger must be removed once recovery activates from cleared view.
  assert.equal(existsSync(supervisor.authorizedLedger), false);

  // Simulate commit() moving staged skill into skills-active/current and marking pending_restart.
  const activeSkillDir = join(
    home,
    'auriga/skills-active/current/example-resource',
  );
  mkdirSync(activeSkillDir, { recursive: true });
  cpSync(staging, activeSkillDir, { recursive: true });
  const pkg = f2.ledger.installations[0].resource.identity;
  const receiptDir = join(f2.directory, 'receipts', pkg.packageId);
  mkdirSync(receiptDir, { recursive: true });
  durableJson(join(receiptDir, `${pkg.versionId}.json`), {
    schemaVersion: 1,
    tenantId: f2.ledger.tenantId,
    ownerId: f2.ledger.ownerId,
    hostId: f2.ledger.hostId,
    recordType: 'installation',
    writer: 'plugin',
    receiptId: id(6),
    resource: f2.ledger.installations[0].resource,
    installationRevision: f2.ledger.installations[0].installationRevision,
    selectionRevision: 2,
    generation: 2,
    recordedAt: new Date(now).toISOString(),
  });
  f2.ledger.revision = 3;
  f2.ledger.installations[0].state = 'pending_restart';
  durableJson(join(f2.directory, 'ledger.json'), f2.ledger);
  durableJson(join(f2.directory, 'transactions', `${txId}.json`), {
    schemaVersion: 1,
    transactionId: txId,
    tenantId: f2.ledger.tenantId,
    ownerId: f2.ledger.ownerId,
    hostId: f2.ledger.hostId,
    writer: 'plugin',
    operation: 'install',
    phase: 'committed',
    expectedLedgerRevision: 2,
    selectionRevision: 2,
    generation: 2,
    receiptId: id(6),
    recordedAt: new Date(now).toISOString(),
  });

  // Post-commit reconcile must remain active and persist the fresh authorizedLedger
  // instead of crashing on a stale expired authorizedLedger.
  stopped = false;
  now += 5000;
  mono += 5000;
  const postCommit = await supervisor.reconcile();
  assert.equal(
    postCommit.active,
    true,
    `unexpected post-commit privateReason: ${supervisor.privateReason}`,
  );
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert(existsSync(supervisor.authorizedLedger));
  assert.equal(
    JSON.parse(readFileSync(supervisor.authorizedLedger, 'utf8')).revision,
    3,
  );
});

for (const mode of ['clock_rollback', 'lease_expired'])
  test(`host reboot still isolates shared skills on ${mode}`, async (t) => {
    const f = resourceFixture(tempBase(t));
    let now = Date.now(),
      mono = 10000,
      bootId = id(9);
    let stopped = true;
    const tree = {
      record: { launcher: null, root: null, children: [] },
      isStopped: async () => stopped,
      stopTree: async () => {
        stopped = true;
      },
    };
    const beforeReboot = new Supervisor(f.home, tree, f.trust, {
      now: () => now,
      time: () => ({ bootId, monotonicMillis: mono }),
    });
    await beforeReboot.prepare();
    assert.equal(beforeReboot.guardian.read().guardian.state, 'active');

    bootId = id(10);
    mono = 1500;
    if (mode === 'clock_rollback') now -= 120001;
    if (mode === 'lease_expired') now += 3600001;
    const afterReboot = new Supervisor(f.home, tree, f.trust, {
      now: () => now,
      time: () => ({ bootId, monotonicMillis: mono }),
    });
    const outcome = await afterReboot.reconcile(true);
    assert.equal(outcome.privateOnly, true);
    assert.equal(afterReboot.guardian.read().guardian.state, 'private_only');
    assert.equal(afterReboot.guardian.read().guardian.reason, mode);
  });
