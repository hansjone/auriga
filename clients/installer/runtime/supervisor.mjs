import {
  existsSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  lstatSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { DesktopGuardian } from './guardian.mjs';
import { assertLocalPath, durableJson } from './host-lock.mjs';
import {
  observeLedgers,
  readRecord,
  readBounded,
  installationEnabled,
} from './resource-observer.mjs';
import { canonicalize, parseStrictJson } from './json.mjs';
import { requireSchema } from './schema.mjs';
import { migratePlatformBinding } from './platform-https-migration.mjs';

const sharedSkillEnabled = (i) =>
  i.resource.identity.kind === 'skill' && installationEnabled(i);
const observeSharedLedgers = (home) =>
  observeLedgers(home, {
    needsTransactions: () => false,
  });
const identityMatches = (a, b) =>
  ['tenantId', 'ownerId', 'hostId'].every((k) => a[k] === b[k]);
const retryError = (message) =>
  Object.assign(new Error(message), { code: 'RESOURCE_CHANGED' });
const FALLBACK_LEASE_MS = 10 * 365 * 24 * 60 * 60 * 1000;
function fallbackLease(nowMs, ledger) {
  const existing = ledger.installations
    .filter(sharedSkillEnabled)
    .map((i) => i.resource?.lease)
    .find(Boolean);
  if (existing) return existing;
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + FALLBACK_LEASE_MS).toISOString();
  return {
    issuedAt,
    expiresAt,
    offlineGraceHours: 87600,
    revocationRevision: 1,
  };
}
export function resourceStamp(home) {
  const found = [];
  const walk = (path) => {
    assertLocalPath(path);
    if (!existsSync(path)) {
      found.push([path]);
      return;
    }
    const info = lstatSync(path, { bigint: true });
    found.push([
      path,
      info.size.toString(),
      info.mtimeNs.toString(),
      info.ctimeNs.toString(),
      info.ino.toString(),
    ]);
    if (found.length > 50000) throw new Error('resource inventory limit');
    if (info.isDirectory())
      for (const name of readdirSync(path).sort()) walk(join(path, name));
  };
  for (const part of [
    'resources',
    'skills-active/current',
    'guardian/trusted-revocations',
    'guardian/disable-receipts',
  ])
    walk(join(home, 'auriga', part));
  return canonicalize(found);
}
export class Supervisor {
  constructor(home, tree, trust, options = {}) {
    this.home = home;
    this.tree = tree;
    this.trust = trust;
    this.previousLauncher = tree.record.launcher;
    this.now = options.now ?? Date.now;
    this.guardian = new DesktopGuardian(home, {
      time: options.time,
      stopTree: () => tree.stopTree(),
      isStopped: () => tree.isStopped(),
      trust: () => this.trust,
    });
    this.watermarks = join(this.guardian.directory, 'high-watermarks.json');
    this.restartNotice = join(
      this.guardian.directory,
      'activation-restart.json',
    );
    this.startedAt = this.now();
    this.retryDelay = options.retryDelay ?? 25;
    this.authorizedLedger = join(
      this.guardian.directory,
      'authorized-ledger.json',
    );
    this.privateOnly = false;
  }
  clearRestartNotice() {
    this.activationPrompt = undefined;
    // Advisory only. A stale or unwritable notice must not prevent isolation.
    try {
      assertLocalPath(this.restartNotice);
      if (existsSync(this.restartNotice)) unlinkSync(this.restartNotice);
    } catch {
      // Stale advisory data cannot authorize a restart.
    }
  }
  chooseActivationRestart({ requestId, decision, identity }) {
    const request = this.activationPrompt;
    if (
      !request ||
      request.notice.requestId !== requestId ||
      !identity ||
      !identityMatches(request.notice, identity) ||
      request.state === 'approved'
    )
      return false;
    if (decision === 'restart') request.state = 'approved';
    else if (decision === 'later') {
      durableJson(this.restartNotice, { ...request.notice, state: 'deferred' });
      request.state = 'deferred';
    } else return false;
    return true;
  }
  activationConsented(ledger) {
    const scope = {
      tenantId: ledger.tenantId,
      ownerId: ledger.ownerId,
      hostId: ledger.hostId,
      selectionRevision: ledger.selectionRevision,
      generation: ledger.generation,
    };
    const selection = canonicalize(scope);
    const request = this.activationPrompt;
    if (
      request?.selection === selection &&
      request.notice.ledgerRevision === ledger.revision
    )
      return request.state === 'approved';

    const notice = {
      schemaVersion: 1,
      requestId: randomUUID(),
      ...scope,
      ledgerRevision: ledger.revision,
    };
    const state =
      request?.selection === selection && request.state === 'deferred'
        ? 'deferred'
        : 'pending';
    // The panel reads the notice; only the running launcher records consent.
    this.activationPrompt = undefined;
    durableJson(this.restartNotice, { ...notice, state });
    this.activationPrompt = { selection, notice, state };
    return false;
  }
  marks() {
    return existsSync(this.watermarks)
      ? readRecord(this.watermarks, 'UnifiedHighWatermarksFile')
      : {
          schemaVersion: 1,
          revision: 1,
          entries: [],
          migrationMarkers: [],
          consumedDowngradeAuthorizationIds: [],
        };
  }
  clearAcquireGateMarkers() {
    for (const name of ['host.lock.gate.reclaiming', 'host.lock.gate.d']) {
      const path = join(this.guardian.directory, name);
      if (!existsSync(path)) continue;
      assertLocalPath(path);
      try {
        const st = lstatSync(path);
        if (st.isDirectory() && !st.isSymbolicLink()) {
          const gateRetired = `${path}.${randomUUID()}.retired`;
          renameSync(path, gateRetired);
          for (const entry of readdirSync(gateRetired)) {
            unlinkSync(join(gateRetired, entry));
          }
          rmdirSync(gateRetired);
        } else if (st.isFile() && !st.isSymbolicLink()) {
          unlinkSync(path);
        }
      } catch {
        /* leave for a later recovery attempt */
      }
    }
  }

  async recoverLock() {
    const directory = join(this.guardian.directory, 'host.lock.d');
    assertLocalPath(directory);
    const gateDir = join(this.guardian.directory, 'host.lock.gate.d');
    const reclaiming = join(
      this.guardian.directory,
      'host.lock.gate.reclaiming',
    );
    const hasLock = existsSync(directory);
    const hasGate = existsSync(gateDir) || existsSync(reclaiming);
    if (!hasLock && !hasGate) return;

    // Gate-only residue (e.g. crash left reclaiming with no host.lock.d): stop writers then clear.
    if (!hasLock) {
      await this.tree.stopTree();
      if (!(await this.tree.isStopped()))
        throw new Error('writers remain alive');
      this.clearAcquireGateMarkers();
      return;
    }

    const ownerFile = join(directory, 'owner.json');
    assertLocalPath(ownerFile);
    const names = readdirSync(directory).sort();
    const owner = existsSync(ownerFile)
      ? readRecord(ownerFile, 'UnifiedHostLockOwner')
      : null;
    if (
      !owner &&
      names.some(
        (n) =>
          !/^owner\.json\.[0-9a-f-]{36}\.tmp$/.test(n) ||
          !lstatSync(join(directory, n)).isFile(),
      )
    )
      throw new Error('unknown incomplete lock contents');
    const known = [
      this.previousLauncher,
      this.tree.record.root,
      ...this.tree.record.children,
      ...(this.tree.stoppedWriters ?? []),
    ].filter(Boolean);
    if (
      owner &&
      !known.some(
        (p) =>
          p.pid === owner.pid &&
          Math.abs(
            Date.parse(p.createdAt) - Date.parse(owner.processStartedAt),
          ) <= 2000,
      )
    )
      throw new Error('unknown stale lock owner; refusing recovery');
    // Singleton acquired, no DSH/C launch has happened, and all managed writers must stop.
    await this.tree.stopTree();
    if (!(await this.tree.isStopped())) throw new Error('writers remain alive');
    if (
      owner
        ? readRecord(ownerFile, 'UnifiedHostLockOwner').lockId !== owner.lockId
        : existsSync(ownerFile) ||
          canonicalize(readdirSync(directory).sort()) !== canonicalize(names)
    )
      throw retryError('lock owner changed');
    // Writers are stopped: clear crash-left acquire gate markers before retiring the lock.
    this.clearAcquireGateMarkers();
    const retired = `${directory}.${randomUUID()}.retired`;
    renameSync(directory, retired);
    if (canonicalize(readdirSync(retired).sort()) !== canonicalize(names))
      throw new Error('stale lock changed');
    for (const name of names) {
      assertLocalPath(join(retired, name));
      unlinkSync(join(retired, name));
    }
    rmdirSync(retired);
  }

  snapshot() {
    return this.guardian.locked(() => {
      let state = null;
      try {
        state = this.guardian.read();
      } catch {
        state = null;
      }
      const ledgers = observeSharedLedgers(this.home);
      return {
        state,
        ledgers,
        marks: this.marks(),
      };
    });
  }
  clearRejectionNotice() {
    try {
      const file = join(this.guardian.directory, 'last-rejection.json');
      if (existsSync(file)) {
        assertLocalPath(file);
        unlinkSync(file);
      }
    } catch {
      // Best-effort cleanup of advisory diagnostic sidecar.
    }
  }
  clearAuthorizedLedger() {
    try {
      assertLocalPath(this.authorizedLedger);
      if (existsSync(this.authorizedLedger)) unlinkSync(this.authorizedLedger);
    } catch {
      // Best-effort cleanup of stale authorized ledger.
    }
  }
  async prepareForUpdate() {
    await this.recoverLock();
    // Updates need exclusive, stopped writers.
    if (!(await this.tree.isStopped())) await this.tree.stopTree();
    if (!(await this.tree.isStopped())) throw new Error('writers remain alive');
  }
  async prepare() {
    await this.prepareForUpdate();
    // A launcher applying an update already hands startup to the new
    // Supervisor here, while it still owns both writer locks.
    try {
      await migratePlatformBinding(
        fileURLToPath(new URL('../..', import.meta.url)),
        this.home,
      );
    } catch (error) {
      if (
        ![
          'desktop.https_migration_failed',
          'desktop.https_identity_mismatch',
        ].includes(error?.code)
      )
        throw error;
      // The old binding is still usable. Report the deferred migration through
      // stderr, including when the previous release owns the launcher process.
      console.error(`[${error.code}]`);
      console.error(
        error.code === 'desktop.https_identity_mismatch'
          ? 'HTTPS 迁移待完成。站点身份与签名授权不符，请联系站点管理员。'
          : 'HTTPS 迁移待完成。请核对签名迁移配置、HTTPS 服务和系统证书信任后重启。',
      );
    }
    this.clearRestartNotice();
    this.clearRejectionNotice();
    await this.reconcile(true);
  }
  async reconcile(startup = false) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await this.reconcileOnce(startup);
        this.busySince = undefined;
        if (this.activationPrompt && !result.activationRestartRequired)
          this.clearRestartNotice();
        return result;
      } catch (error) {
        if (error.code === 'EEXIST' || error.code === 'RESOURCE_CHANGED') {
          const busyNow = this.guardian.lockTime().monotonicMillis;
          this.busySince ??= busyNow;
          if (error.code === 'EEXIST' && busyNow - this.busySince > 30000) {
            let owner;
            try {
              owner = readRecord(
                join(this.guardian.directory, 'host.lock.d/owner.json'),
                'UnifiedHostLockOwner',
              );
            } catch {
              return { deferred: true };
            }
            const clock = this.guardian.lockTime();
            if (
              owner.bootId === clock.bootId &&
              clock.monotonicMillis - owner.monotonicMillis >
                owner.leaseDurationMillis
            ) {
              await this.recoverLock();
              this.restartPending = true;
              this.busySince = undefined;
              continue;
            }
          }
          if (attempt < 2) {
            await delay(this.retryDelay * (attempt + 1));
            continue;
          }
          return { deferred: true, restart: Boolean(this.restartPending) };
        }
        // Never isolate or delete installed skills on guardian/metadata errors.
        this.privateOnly = false;
        return { active: false, privateOnly: false };
      }
    }
  }
  async reconcileOnce(startup) {
    const snapshot = this.snapshot();
    const old = snapshot.state;
    this.lastState = old;
    this.clearRestartNotice();
    this.clearRejectionNotice();
    const candidates = snapshot.ledgers.filter((s) =>
      s.ledger.installations.some(sharedSkillEnabled),
    );
    if (!candidates.length) {
      this.privateOnly = false;
      return { active: false, privateOnly: false, sharedSkillsUnused: true };
    }
    const shellIdentity = this.shellSnapshot?.()?.identity;
    const candidate =
      (shellIdentity
        ? candidates.find(
            (entry) =>
              entry.ledger.tenantId === shellIdentity.tenantId &&
              entry.ledger.ownerId === shellIdentity.memberId &&
              entry.ledger.hostId === shellIdentity.deviceId,
          )
        : undefined) ?? candidates[0];
    const nowMs = this.now();
    if (
      !startup &&
      old?.guardian.state === 'active' &&
      !old.pendingIsolation &&
      identityMatches(old.guardian, candidate.ledger) &&
      old.guardian.selectionRevision === candidate.ledger.selectionRevision &&
      old.guardian.generation === candidate.ledger.generation &&
      this.lastVerifiedAt !== undefined &&
      nowMs - this.lastVerifiedAt < 30000
    ) {
      this.privateOnly = false;
      return { active: true };
    }
    const sample = { ...this.guardian.time(), wallMillis: nowMs };
    const lease = fallbackLease(nowMs, candidate.ledger);
    const enabledSkills =
      candidate.ledger.installations.filter(sharedSkillEnabled);
    this.guardian.locked((lock) => {
      const marks = snapshot.marks;
      let marksChanged = false;
      for (const row of enabledSkills) {
        const r = row.resource;
        const next = {
          tenantId: candidate.ledger.tenantId,
          packageId: r.identity.packageId,
          releaseSequence: r.releaseSequence,
          versionId: r.identity.versionId,
          verifiedDigestAliases: [r.identity.manifestDigest],
        };
        const existing = marks.entries.find(
          (w) => w.tenantId === next.tenantId && w.packageId === next.packageId,
        );
        if (!existing) {
          marks.entries.push(next);
          marksChanged = true;
        } else if (
          existing.releaseSequence !== next.releaseSequence ||
          existing.versionId !== next.versionId ||
          !existing.verifiedDigestAliases.includes(r.identity.manifestDigest)
        ) {
          existing.releaseSequence = next.releaseSequence;
          existing.versionId = next.versionId;
          if (
            !existing.verifiedDigestAliases.includes(r.identity.manifestDigest)
          )
            existing.verifiedDigestAliases.push(r.identity.manifestDigest);
          marksChanged = true;
        }
      }
      if (marksChanged || !existsSync(this.watermarks)) {
        marks.revision++;
        requireSchema('UnifiedHighWatermarksFile', marks);
        lock.check();
        durableJson(this.watermarks, marks);
      }
      const state = {
        schemaVersion: 1,
        revision: old?.revision ?? 1,
        clock: {
          bootId: sample.bootId,
          maxObservedTime: new Date(nowMs).toISOString(),
          lastTrustedTime: new Date(nowMs).toISOString(),
          lastTrustedTimeSource: 'signed_release',
          lastMonotonicMillis: sample.monotonicMillis,
          leaseDeadlineMonotonicMillis:
            sample.monotonicMillis + FALLBACK_LEASE_MS,
        },
        guardian: {
          tenantId: candidate.ledger.tenantId,
          ownerId: candidate.ledger.ownerId,
          hostId: candidate.ledger.hostId,
          selectionRevision: candidate.ledger.selectionRevision,
          generation: candidate.ledger.generation,
          state: 'active',
          reason: 'startup',
          lease,
          processStopped: false,
          viewCleared: this.guardian.cleared(),
          newSessionRequired: false,
        },
      };
      this.guardian.write(state, lock);
      this.lastState = state;
    });
    this.privateOnly = false;
    this.lastVerifiedAt = nowMs;
    return { active: true, restart: false };
  }
}

export function packagedTrust(dir) {
  const file = join(dir, 'auriga', 'runtime', 'resource-roots.json');
  return existsSync(file) ? parseStrictJson(readBounded(file)) : null;
}
