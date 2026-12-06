import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceRequest } from '../../src/resources/broker-transport.js';
import { inventoryReader } from '../../src/resources/local-inventory.js';
import {
  diagnoseResource,
  recentResourceAudits,
  resourceStage,
} from '../../src/resources/diagnostics.js';
import {
  acquireHostLock,
  inspectHostLock,
  reclaimStaleHostLock,
} from '../../src/resources/host-lock.js';

test('broker-transport honors AbortSignal on stalled broker RPC', async () => {
  const controller = new AbortController();
  const runtime = {
    operations: [
      {
        operation: 'UnifiedListResourcePackages',
        method: 'get',
        route: '/api/resource/v1/catalog/packages',
        requestHeaders: [],
      },
    ],
    broker: {
      call: () => new Promise(() => {}),
    },
  };
  setTimeout(() => controller.abort(new Error('timeout')), 30);
  await assert.rejects(
    resourceRequest(runtime, '/api/resource/v1/catalog/packages', {
      signal: controller.signal,
    }),
    /timeout/,
  );
});

test('inventoryReader force-refresh does not reuse an in-flight non-refresh read', async () => {
  let calls = 0;
  /** @type {(v:any)=>void} */ let releaseFirst = () => {};
  const reader = inventoryReader((refresh) => {
    calls++;
    if (calls === 1) {
      return new Promise((resolve) => {
        releaseFirst = resolve;
      });
    }
    return Promise.resolve({ refresh, version: 2 });
  });
  const p1 = reader.read(false);
  const p2 = reader.read(true);
  const fresh = await p2;
  assert.equal(calls, 2);
  assert.deepEqual(fresh, { refresh: true, version: 2 });
  releaseFirst({ refresh: false, version: 1 });
  await p1;
  const cached = await reader.read(false);
  assert.deepEqual(cached, { refresh: true, version: 2 });
});

test('diagnostics splits verification sub-reasons and records sanitized audit trail', async () => {
  for (const [rule, expectedReason] of [
    ['revoked', 'artifact_revoked'],
    ['rollback', 'rollback_detected'],
    ['release_expired', 'release_expired'],
    ['revocation_expired', 'revocation_expired'],
    ['clock_rollback', 'clock_skew'],
  ]) {
    let caught;
    try {
      await resourceStage('verification', async () => {
        throw new Error(rule);
      });
    } catch (error) {
      caught = error;
    }
    const diag = diagnoseResource(caught, 'verification', () => {});
    assert.equal(diag.body.code, 'resource.signature_invalid');
    assert.equal(diag.body.reason, expectedReason);
  }
  const audits = recentResourceAudits(10);
  assert.ok(audits.length >= 5);
  assert.equal(audits[0].status, 'error');
});

test('host-lock inspect/reclaim protects active locks, reclaims boot-changed stale locks, and supports renew', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auriga-lock-hardening-'));
  try {
    let ticks = 1000;
    const bootA = '2026-12-06T00:00:00.0000000Z';
    const bootB = '2026-12-06T01:00:00.0000000Z';
    const lock = acquireHostLock(dir, 'C', () => ({
      bootId: bootA,
      monotonicMillis: ticks,
    }));
    const active = inspectHostLock(dir, () => ({
      bootId: bootA,
      monotonicMillis: ticks + 5000,
    }));
    assert.equal(active.occupied, true);
    assert.equal(active.stale, false);
    assert.equal(active.owner?.role, 'C');

    const refused = reclaimStaleHostLock(dir, () => ({
      bootId: bootA,
      monotonicMillis: ticks + 5000,
    }));
    assert.equal(refused.reclaimed, false);
    assert.equal(refused.reason, 'lock_active');

    assert.equal(Object.isFrozen(lock.owner), true);
    ticks += 20000;
    lock.renew();
    ticks += 20000;
    lock.check();
    lock.release();

    const lockDir = join(dir, 'auriga', 'guardian', 'host.lock.d');
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        lockId: '00000000-0000-4000-8000-000000000002',
        role: 'E',
        pid: 999999,
        processStartedAt: '2026-12-06T00:00:00.000Z',
        createdAt: '2026-12-06T00:00:00.000Z',
        bootId: bootA,
        monotonicMillis: 1000,
        leaseDurationMillis: 30000,
      }),
    );
    const blockedForeign = reclaimStaleHostLock(dir, () => ({
      bootId: bootA,
      monotonicMillis: 50000,
    }));
    assert.equal(blockedForeign.reclaimed, false);
    assert.equal(blockedForeign.reason, 'foreign_role_active_boot');

    writeFileSync(
      join(lockDir, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        lockId: '00000000-0000-4000-8000-000000000001',
        role: 'C',
        pid: 999999,
        processStartedAt: '2026-12-06T00:00:00.000Z',
        createdAt: '2026-12-06T00:00:00.000Z',
        bootId: bootA,
        monotonicMillis: 1000,
        leaseDurationMillis: 30000,
      }),
    );
    const reclaimed = reclaimStaleHostLock(dir, () => ({
      bootId: bootB,
      monotonicMillis: 5000,
    }));
    assert.equal(reclaimed.reclaimed, true);
    assert.equal(reclaimed.reason, 'boot_changed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
