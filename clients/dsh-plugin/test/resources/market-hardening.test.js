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

test('inventoryReader coalesces concurrent scans into a single flight', async () => {
  let calls = 0;
  /** @type {(v:any)=>void} */ let releaseFirst = () => {};
  const reader = inventoryReader((refresh) => {
    calls++;
    return new Promise((resolve) => {
      releaseFirst = () => resolve({ refresh, version: calls });
    });
  });
  const p1 = reader.read(false);
  const p2 = reader.read(true);
  assert.equal(p1, p2);
  await Promise.resolve();
  releaseFirst({});
  const result = await p2;
  assert.equal(calls, 1);
  assert.deepEqual(result, { refresh: false, version: 1 });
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

test('nativePluginFailure reports only the offline code for failed desktop market installs', async () => {
  const { nativePluginFailure } =
    await import('../../src/resources/diagnostics.js');
  const marker =
    'Auriga Desktop pnpm diagnostic: mode=market-offline autoInstallPeers=false';
  const local = 'private-fixture-directory';
  for (const [code, reason] of [
    ['ERR_PNPM_NO_OFFLINE_META', 'plugin_install_offline_metadata'],
    ['ERR_PNPM_NO_OFFLINE_TARBALL', 'plugin_install_offline_archive'],
  ]) {
    const output =
      'installing\r\n[' +
      code +
      '] ' +
      local +
      ' https://fixture.invalid/pkg\r\n' +
      marker;
    const err = nativePluginFailure(
      {
        application: 'failed',
        error: { code: 'operation-error', diagnostic: output, stack: output },
        packageResult: { exitCode: 1, kind: 'unknown', output },
      },
      'install',
      'a'.repeat(32),
    );
    const events = [];
    const result = diagnoseResource(err, 'host', (...args) =>
      events.push(args),
    );
    const audit = recentResourceAudits(1)[0];
    assert.deepEqual(result.body, {
      code: 'resource.apply_failed',
      reason,
      stage: 'plugin',
      trace_id: 'a'.repeat(32),
      detail: code,
    });
    assert.equal(audit.reason, reason);
    assert.equal(audit.detail, code);
    assert.equal(err.rawStack, undefined);
    assert.doesNotMatch(
      JSON.stringify([result, events, audit]),
      /private-fixture-directory|fixture\.invalid|pnpm diagnostic/,
    );
  }
});

test('nativePluginFailure keeps existing classifications outside exact offline failures', async () => {
  const { nativePluginFailure } =
    await import('../../src/resources/diagnostics.js');
  const marker =
    'Auriga Desktop pnpm diagnostic: mode=market-offline autoInstallPeers=false';
  const code = '[ERR_PNPM_NO_OFFLINE_META] missing';
  const pkg = { kind: 'unknown', exitCode: 1, output: code + '\n' + marker };
  const outcome = { application: 'failed', packageResult: pkg };
  for (const [patch, expected] of [
    [{ output: code }, 'apply_failed'],
    [
      { output: code + '\n' + marker.replace('market-offline', 'standard') },
      'apply_failed',
    ],
    [
      {
        output:
          code +
          '\n' +
          marker.replace('market-offline', 'market-offline-other'),
      },
      'apply_failed',
    ],
    [{ output: 'unexpected ' + pkg.output }, 'apply_failed'],
    [{ output: pkg.output.replace('_META]', '_META_SUFFIX]') }, 'apply_failed'],
    [{ output: 1 }, 'apply_failed'],
    [{ exitCode: 0 }, 'apply_failed'],
    [{ kind: 'integrity' }, 'signature_invalid'],
    [{ kind: 'permission' }, 'plugin_install_permission'],
    [{ ok: true }, 'plugin_activation_failed'],
  ]) {
    const err = nativePluginFailure(
      { ...outcome, packageResult: { ...pkg, ...patch } },
      'install',
    );
    assert.equal(err.reason, expected);
    assert.doesNotMatch(
      err.detail || '',
      /ERR_PNPM_NO_OFFLINE|pnpm diagnostic/,
    );
  }
  assert.equal(nativePluginFailure(outcome, 'remove').reason, 'apply_failed');
  assert.equal(
    nativePluginFailure({ ...outcome, application: 'cancelled' }, 'install')
      .reason,
    'plugin_install_cancelled',
  );
  assert.equal(
    nativePluginFailure(
      { ...outcome, error: { code: 'schema-invalid' } },
      'install',
    ).reason,
    'plugin_schema_invalid',
  );
  assert.equal(
    nativePluginFailure(
      { ...outcome, error: { code: 'incompatible-version' } },
      'install',
    ).reason,
    'plugin_install_incompatible',
  );
});

test('nativePluginFailure classifies schema, activation, version mismatch and thrown errors without leaking raw text', async () => {
  const { nativePluginFailure } =
    await import('../../src/resources/diagnostics.js');
  const reqId = 'c97bcfbe-5a69-4e37-8d30-78300430d787';
  const schemaErr = nativePluginFailure(
    {
      target: '@local/cnms-file-assistant',
      application: 'failed',
      error: {
        name: 'JsonSchemaError',
        message:
          'unsupported JSON schema: schema.properties.labels.additionalProperties must be a boolean',
      },
    },
    'install',
    reqId,
  );
  assert.equal(schemaErr.reason, 'plugin_schema_invalid');
  assert.equal(schemaErr.traceId, reqId.replaceAll('-', ''));
  assert.match(schemaErr.detail, /additionalProperties must be a boolean/);

  const thrownSchema = nativePluginFailure(
    undefined,
    'install',
    reqId,
    Object.assign(new Error('unsupported JSON schema'), {
      name: 'JsonSchemaError',
    }),
  );
  assert.equal(thrownSchema.reason, 'plugin_schema_invalid');

  const actErr = nativePluginFailure(
    {
      target: '@local/cnms-file-assistant',
      application: 'failed',
      packageResult: { ok: true },
    },
    'install',
    reqId,
  );
  assert.equal(actErr.reason, 'plugin_activation_failed');

  const mismatchErr = nativePluginFailure(
    {
      target: '@local/cnms-file-assistant',
      application: 'applied',
      versionMismatch: true,
    },
    'install',
    reqId,
  );
  assert.equal(mismatchErr.reason, 'plugin_version_mismatch');

  const permErr = nativePluginFailure(
    undefined,
    'install',
    reqId,
    Object.assign(new Error('busy'), { code: 'EBUSY' }),
  );
  assert.equal(permErr.reason, 'plugin_install_permission');
});

test('desktopSkills.readGuardianDiagnostic ignores legacy last-rejection.json now that guardian verification is disabled', async () => {
  const { desktopSkills } =
    await import('../../src/resources/desktop-skills.js');
  const dir = mkdtempSync(join(tmpdir(), 'auriga-guardian-diag-'));
  try {
    const guardianDir = join(dir, 'auriga', 'guardian');
    mkdirSync(guardianDir, { recursive: true });
    const store = desktopSkills({ home: dir, dshHome: dir });
    assert.equal(store.readGuardianDiagnostic(), undefined);
    writeFileSync(
      join(guardianDir, 'last-rejection.json'),
      JSON.stringify({
        schemaVersion: 1,
        recordedAt: '2026-12-06T00:00:00.000Z',
        reason: 'lease_expired',
        detail: 'legacy rejection detail',
      }),
    );
    assert.equal(store.readGuardianDiagnostic(), undefined);
    assert.equal(store.readGuardianDiagnosticDetail(), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rethrowVerificationWindowError reclassifies not-yet-valid windows as clock_skew with timing details', async () => {
  const { rethrowVerificationWindowError } =
    await import('../../src/resources/diagnostics.js');
  const issuedAt = '2026-12-28T11:41:54.179Z';
  const notAfter = '2026-12-29T11:41:54.179Z';
  const clientBehind = '2026-12-28T11:41:52.557Z';
  const clientExpired = '2026-12-29T11:42:04.179Z';

  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('release_expired'), {
        packageName: 'auriga-dsh-hub',
        release: {
          now: clientBehind,
          envelope: { statement: { issuedAt }, notAfter },
        },
      }),
    (err) => {
      assert.equal(err.code, 'resource.signature_invalid');
      assert.equal(err.reason, 'clock_skew');
      assert.equal(err.stage, 'verification');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'release_not_yet_valid');
      assert.equal(detail.packageName, 'auriga-dsh-hub');
      assert.equal(detail.issuedAt, issuedAt);
      assert.equal(detail.notAfter, notAfter);
      assert.equal(detail.clientNow, clientBehind);
      assert.equal(detail.remainingUntilValidMs, 1622);
      return true;
    },
  );

  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('release_expired'), {
        packageName: 'auriga-dsh-hub',
        release: {
          now: clientExpired,
          envelope: { statement: { issuedAt }, notAfter },
        },
      }),
    (err) => {
      assert.equal(err.code, 'resource.signature_invalid');
      assert.equal(err.reason, 'release_expired');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'release_expired');
      assert.equal(detail.expiredByMs, 10000);
      return true;
    },
  );

  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('release_expired'), {
        packageName: 'auriga-dsh-hub',
        release: {
          now: clientBehind,
          envelope: {
            statement: { issuedAt: notAfter },
            notAfter: issuedAt,
          },
        },
      }),
    (err) => {
      assert.equal(err.reason, 'release_expired');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'release_invalid_window');
      return true;
    },
  );

  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('revocation_expired'), {
        packageName: 'auriga-dsh-hub',
        release: { now: clientBehind },
        list: { revision: 7, issuedAt, expiresAt: notAfter },
      }),
    (err) => {
      assert.equal(err.reason, 'clock_skew');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'revocation_not_yet_valid');
      assert.equal(detail.revision, 7);
      assert.equal(detail.remainingUntilValidMs, 1622);
      return true;
    },
  );

  const downgradeExpiresAt = '2026-12-28T11:51:54.179Z';
  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('downgrade_expired'), {
        packageName: 'auriga-dsh-hub',
        release: { now: clientExpired },
        downgrade: {
          now: clientBehind,
          authorization: { issuedAt, expiresAt: downgradeExpiresAt },
        },
      }),
    (err) => {
      assert.equal(err.reason, 'clock_skew');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'downgrade_not_yet_valid');
      assert.equal(detail.clientNow, clientBehind);
      assert.equal(detail.remainingUntilValidMs, 1622);
      return true;
    },
  );

  // Over-long windows (>24h for release, >10m for downgrade) must report invalid_window, never clock_skew.
  const overlongReleaseEnd = '2026-12-30T11:41:54.179Z';
  for (const now of [clientBehind, '2026-12-31T00:00:00Z']) {
    assert.throws(
      () =>
        rethrowVerificationWindowError(new Error('release_expired'), {
          packageName: 'auriga-dsh-hub',
          release: {
            now,
            envelope: { statement: { issuedAt }, notAfter: overlongReleaseEnd },
          },
        }),
      (err) => {
        assert.equal(err.reason, 'release_expired');
        const detail = JSON.parse(err.detail);
        assert.equal(detail.detail, 'release_invalid_window');
        return true;
      },
    );
  }
  for (const now of [clientBehind, clientExpired]) {
    assert.throws(
      () =>
        rethrowVerificationWindowError(new Error('downgrade_expired'), {
          packageName: 'auriga-dsh-hub',
          downgrade: {
            now,
            authorization: { issuedAt, expiresAt: notAfter },
          },
        }),
      (err) => {
        assert.equal(err.reason, 'release_expired');
        const detail = JSON.parse(err.detail);
        assert.equal(detail.detail, 'downgrade_invalid_window');
        return true;
      },
    );
  }

  // Invalid timestamp strings fall back to invalid_window without classifying as clock_skew.
  assert.throws(
    () =>
      rethrowVerificationWindowError(new Error('release_expired'), {
        packageName: 'auriga-dsh-hub',
        release: {
          now: clientBehind,
          envelope: { statement: { issuedAt: 'not-a-time' }, notAfter },
        },
      }),
    (err) => {
      assert.equal(err.reason, 'release_expired');
      const detail = JSON.parse(err.detail);
      assert.equal(detail.detail, 'release_invalid_window');
      return true;
    },
  );

  // Non-window verification rules pass through unchanged.
  for (const rule of ['rollback', 'watermark_alias', 'signature', 'revoked']) {
    const original = new Error(rule);
    assert.throws(
      () =>
        rethrowVerificationWindowError(original, {
          packageName: 'auriga-dsh-hub',
          release: {
            now: clientBehind,
            envelope: { statement: { issuedAt }, notAfter },
          },
        }),
      (err) => err === original,
    );
  }
});

test('catalogService records clock_skew with sanitized timing detail when plugin release issuedAt is in the future', async (t) => {
  const { catalogFixture } = await import('./catalog-fixture.js');
  const { catalogService } = await import('./broker-fixture.js');
  const f = catalogFixture(t, undefined, {
    kind: 'plugin',
    nowMillis: Date.now() + 120000,
  });
  const s = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    pluginHost: {
      observe: async () => ({ state: 'not_installed', installed: false }),
      install: async () => assert.fail('must not install on future issuedAt'),
      enable: async () => assert.fail('must not enable'),
      remove: async () => assert.fail('must not remove'),
      enforcePersonalPolicy: async () => assert.fail('must not enforce policy'),
    },
  });
  const res = await s.apply({
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'clock-skew-test-key',
  });
  assert.equal(res.accepted, true);
  const row = res.installation;
  assert.equal(row.state, 'failed');
  assert.equal(row.pluginFailure?.reason, 'clock_skew');
  assert.equal(row.pluginFailure?.stage, 'verification');
  const detail = JSON.parse(row.pluginFailure?.detail ?? '{}');
  assert.equal(detail.detail, 'release_not_yet_valid');
  assert.equal(detail.packageName, f.manifest.name);
  assert.ok(detail.remainingUntilValidMs > 0);
  assert.ok(typeof detail.issuedAt === 'string');
  assert.ok(typeof detail.notAfter === 'string');
  assert.ok(typeof detail.clientNow === 'string');
});

test('catalogApi downloadTicket rejects extreme clock skew with clock_skew reason and sanitized detail', async (t) => {
  const { catalogFixture } = await import('./catalog-fixture.js');
  const { resourceBroker } = await import('./broker-fixture.js');
  const { catalogApi } = await import('../../src/resources/catalog-api.js');
  const f = catalogFixture(t, undefined, { kind: 'plugin' });
  const futureExpiry = new Date(Date.now() + 600000).toISOString();
  resourceBroker(f.runtime, async (url, init) => {
    if (url.pathname.endsWith('/member/download-tickets')) {
      return Response.json({
        clientId: f.who.hostId,
        ticket: 'test-ticket',
        expiresAt: futureExpiry,
        resource: f.resource,
        revocations: f.revoked,
      });
    }
    return f.fetchImpl(url, init);
  });
  const api = catalogApi({
    runtime: f.runtime,
    current: () => f.runtime,
  });
  const selected = await api.select(
    { identity: f.resource.identity, action: 'install' },
    0,
    'clock-skew-ticket-key',
  );
  await assert.rejects(api.downloadTicket(selected), (err) => {
    assert.equal(err.code, 'resource.signature_invalid');
    assert.equal(err.reason, 'clock_skew');
    assert.equal(err.stage, 'verification');
    assert.ok(!err.detail.includes('test-ticket'));
    const detail = JSON.parse(err.detail);
    assert.equal(detail.detail, 'download_ticket_clock_skew');
    assert.equal(detail.ticketExpiresAt, futureExpiry);
    assert.ok(detail.skewBeyondMaxMs > 0);
    return true;
  });

  // Also cover expired / client-clock-ahead ticket boundary without leaking ticket secret.
  const pastExpiry = new Date(Date.now() - 5000).toISOString();
  resourceBroker(f.runtime, async (url, init) => {
    if (url.pathname.endsWith('/member/download-tickets')) {
      return Response.json({
        clientId: f.who.hostId,
        ticket: 'secret-ticket-value',
        expiresAt: pastExpiry,
        resource: f.resource,
        revocations: f.revoked,
      });
    }
    return f.fetchImpl(url, init);
  });
  await assert.rejects(api.downloadTicket(selected), (err) => {
    assert.equal(err.code, 'resource.signature_invalid');
    assert.equal(err.reason, 'clock_skew');
    assert.equal(err.stage, 'verification');
    assert.ok(!err.detail.includes('secret-ticket-value'));
    const detail = JSON.parse(err.detail);
    assert.equal(detail.detail, 'download_ticket_expired_or_clock_ahead');
    assert.equal(detail.ticketExpiresAt, pastExpiry);
    assert.ok(detail.expiredByMs >= 0);
    return true;
  });
});
