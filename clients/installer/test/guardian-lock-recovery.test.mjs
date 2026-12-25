import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { superviseDsh } from '../runtime/desktop-supervision.mjs';
import { classifyLaunchError } from '../runtime/launch-log.mjs';
import { canonical, verifyRelease, RELEASE_KID } from '../runtime/release.mjs';

const keys = generateKeyPairSync('ed25519');

function signRelease(overrides = {}) {
  const body = {
    schema: 2,
    product: 'Auriga Desktop',
    version: '0.2.3',
    packageId: 'auriga-0.2.3-win-x64',
    channel: 'stable',
    platform: 'win-x64',
    sizeBytes: 1024,
    sha256: 'a'.repeat(64),
    minimumVersion: '0.0.0',
    publishedAt: '2026-12-25T01:00:00.000Z',
    notAfter: '2027-12-25T01:00:00.000Z',
    sequence: 86,
    notes: 'release',
    components: {
      dshVersion: '0.3.0-rc.3',
      nodeVersion: '24.22.3',
      pluginVersion: '0.2.3',
    },
    rolloutPercentage: 100,
    rollbackFrom: null,
    ...overrides,
  };
  const signature = {
    alg: 'Ed25519',
    kid: RELEASE_KID,
    value: sign(null, Buffer.from(canonical(body)), keys.privateKey).toString(
      'base64url',
    ),
  };
  return { ...body, signature };
}

test('superviseDsh recovers guardian lock immediately after stop-timeout forced kill', async () => {
  let stopRequested = false;
  let stopTreeCalls = 0;
  let recoverCalls = 0;
  const child = new EventEmitter();
  child.pid = 7848;
  child.connected = true;
  child.send = () => {};

  const keepAlive = setInterval(() => {}, 50);
  let status;
  try {
    status = await superviseDsh({
      start: () => child,
      tree: {
        attach: () => {},
        refresh: () => {},
        stopTree: async () => {
          stopTreeCalls++;
          child.emit('exit', 1, null);
        },
      },
      supervisor: {
        reconcile: async () => {
          stopRequested = true;
          return {};
        },
        recoverLock: async () => {
          recoverCalls++;
        },
      },
      session: { child: () => {} },
      poll: async () => {},
      stopRequested: () => stopRequested,
      graceMs: 10,
    });
  } finally {
    clearInterval(keepAlive);
  }

  assert.equal(status, 1);
  assert.equal(stopTreeCalls, 1);
  assert.equal(recoverCalls, 1);
});

test('superviseDsh recovers guardian lock after abnormal DSH crash (0xC0000409)', async () => {
  let recoverCalls = 0;
  const child = new EventEmitter();
  child.pid = 7848;
  child.connected = true;

  const status = await superviseDsh({
    start: () => child,
    tree: {
      attach: () => {},
      refresh: () => {},
      stopTree: async () => {},
    },
    supervisor: {
      reconcile: async () => {
        child.emit('exit', 3221226505, null);
        return {};
      },
      recoverLock: async () => {
        recoverCalls++;
      },
    },
    session: { child: () => {} },
    poll: async () => {},
    stopRequested: () => false,
  });

  assert.equal(status, 3221226505);
  assert.equal(recoverCalls, 1);
});

test('superviseDsh does not block exit when recoverLock throws', async () => {
  const child = new EventEmitter();
  child.pid = 7848;
  child.connected = true;

  const status = await superviseDsh({
    start: () => child,
    tree: {
      attach: () => {},
      refresh: () => {},
      stopTree: async () => {},
    },
    supervisor: {
      reconcile: async () => {
        child.emit('exit', 1, null);
        return {};
      },
      recoverLock: async () => {
        throw new Error('simulated lock recovery error');
      },
    },
    session: { child: () => {} },
    poll: async () => {},
    stopRequested: () => false,
  });

  assert.equal(status, 1);
});

test('classifyLaunchError distinguishes guardian lock recovery failures', () => {
  assert.equal(
    classifyLaunchError(
      new Error('unknown stale lock owner; refusing recovery'),
      'guardian_prepare',
    ).reason,
    'guardian_lock_owner_unknown',
  );
  assert.equal(
    classifyLaunchError(
      new Error('unknown incomplete lock contents'),
      'guardian_prepare',
    ).reason,
    'guardian_lock_incomplete',
  );
  assert.equal(
    classifyLaunchError(new Error('stale lock changed'), 'guardian_prepare')
      .reason,
    'guardian_lock_changed',
  );
  assert.equal(
    classifyLaunchError(new Error('lock owner changed'), 'guardian_prepare')
      .reason,
    'guardian_lock_changed',
  );
});

test('verifyRelease reports structured downgrade diagnostics and accepts signed rollbackFrom', () => {
  const now = Date.parse('2026-12-25T04:00:00.000Z');
  const unsignedRollbackToOld = signRelease({
    version: '0.2.3',
    sequence: 86,
    rollbackFrom: null,
  });
  let caught;
  try {
    verifyRelease(unsignedRollbackToOld, {
      publicKey: keys.publicKey,
      now,
      currentVersion: '0.2.3',
      highestVersion: '0.2.4',
      highestSequence: 88,
      channel: 'stable',
    });
  } catch (error) {
    caught = error;
  }
  assert.match(caught?.message ?? '', /release downgrade or minimum version/);
  assert.deepEqual(caught?.releaseDiagnostic, {
    channel: 'stable',
    currentVersion: '0.2.3',
    remoteVersion: '0.2.3',
    remoteSequence: 86,
    minimumVersion: '0.0.0',
    highestVersion: '0.2.4',
    highestSequence: 88,
    rollbackFrom: null,
    reason: 'version_below_highest_seen',
  });

  // Official signed rollback from 0.2.4 with monotonic sequence > 88 succeeds.
  const signedRollback = signRelease({
    version: '0.2.3',
    sequence: 89,
    rollbackFrom: '0.2.4',
  });
  const verified = verifyRelease(signedRollback, {
    publicKey: keys.publicKey,
    now,
    currentVersion: '0.2.3',
    highestVersion: '0.2.4',
    highestSequence: 88,
    channel: 'stable',
  });
  assert.equal(verified.version, '0.2.3');
  assert.equal(verified.sequence, 89);
  assert.equal(verified.rollbackFrom, '0.2.4');

  // Sequence rollback reports structured reason.
  let seqCaught;
  try {
    verifyRelease(
      signRelease({
        version: '0.2.4',
        sequence: 87,
        rollbackFrom: null,
      }),
      {
        publicKey: keys.publicKey,
        now,
        currentVersion: '0.2.3',
        highestVersion: '0.2.4',
        highestSequence: 88,
        channel: 'stable',
      },
    );
  } catch (error) {
    seqCaught = error;
  }
  assert.match(seqCaught?.message ?? '', /release replay/);
  assert.equal(seqCaught?.releaseDiagnostic?.reason, 'sequence_rollback');
});
