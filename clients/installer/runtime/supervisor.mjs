import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  lstatSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { DesktopGuardian, checkLease } from './guardian.mjs';
import { guardianProtocol } from './guardian-protocol.mjs';
import { assertLocalPath, durableJson } from './host-lock.mjs';
import {
  observeLedgers,
  readRecord,
  readBounded,
  verifySnapshot,
  recheckBytes,
  sha,
  installationEnabled,
  acceptedView,
} from './resource-observer.mjs';
import { canonicalize, parseStrictJson } from './json.mjs';
import { requireSchema } from './schema.mjs';

const sharedSkillEnabled = (i) =>
  i.resource.identity.kind === 'skill' && installationEnabled(i);
const observeSharedLedgers = (home) =>
  observeLedgers(home, {
    needsTransactions: (ledger) =>
      ledger.installations.some(sharedSkillEnabled),
  });
const identityMatches = (a, b) =>
  ['tenantId', 'ownerId', 'hostId'].every((k) => a[k] === b[k]);
const retryError = (message) =>
  Object.assign(new Error(message), { code: 'RESOURCE_CHANGED' });
function classifyGuardianRejection(error) {
  const msg = String(error?.message ?? '');
  if (msg === 'lease_expired') return 'lease_expired';
  if (msg === 'fresh signed online trust required')
    return 'fresh_trust_required';
  if (msg === 'revoked') return 'artifact_revoked';
  if (msg === 'identity_changed') return 'identity_changed';
  if (msg === 'clock_rollback' || /clock/i.test(msg)) return 'clock_skew';
  if (/release.*expired|envelope.*expired|notAfter/i.test(msg))
    return 'release_expired';
  if (/revocation.*expired|no valid signed revocations/i.test(msg))
    return 'revocation_expired';
  if (/rollback|watermark/i.test(msg)) return 'rollback_detected';
  return 'verification_failed';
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
  async recoverLock() {
    const directory = join(this.guardian.directory, 'host.lock.d');
    assertLocalPath(directory);
    if (!existsSync(directory)) return;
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

  // Called only under the host lock. A retained receipt belongs to its own
  // identity, not necessarily the candidate or the now-active guardian.
  disableReceipt(state, ledgers) {
    const receiptId = state?.lastDisableReceiptId;
    if (!receiptId) return null;
    const receipt = readRecord(
      join(this.guardian.directory, 'disable-receipts', `${receiptId}.json`),
      'UnifiedReceiptFile',
    );
    if (
      receipt.recordType !== 'disable' ||
      receipt.writer !== 'guardian' ||
      receipt.receiptId !== receiptId ||
      receipt.transactionId !== receiptId ||
      receipt.quarantinePath !==
        `auriga/skills-active/quarantine/${receiptId}` ||
      receipt.processStopped !== true ||
      receipt.viewCleared !== true ||
      receipt.newSessionRequired !== true
    )
      throw new Error('invalid disable receipt');
    const owners = ledgers.filter(({ ledger }) =>
      identityMatches(ledger, receipt),
    );
    if (
      owners.length !== 1 ||
      !owners[0].ledger.processedDisableReceiptIds.includes(receiptId)
    )
      throw new Error('disable receipt not reconciled');
    return receipt;
  }

  snapshot() {
    return this.guardian.locked(() => {
      const state = this.guardian.read();
      const ledgers = observeSharedLedgers(this.home);
      return {
        state,
        ledgers,
        marks: this.marks(),
        disableReceipt:
          this.guardian.cleared() &&
          !ledgers.some((s) => s.ledger.installations.some(sharedSkillEnabled))
            ? null
            : this.disableReceipt(state, ledgers),
      };
    });
  }
  privateResult(error) {
    this.privateOnly = true;
    this.privateReason = error?.message;
    this.writeRejectionNotice(error);
    // Failed shared activation must not hash an unchanged, large staging set
    // every second while private Desktop is running. Any file change retries now.
    try {
      this.privateRejection = {
        stamp: resourceStamp(this.home),
        trust: this.trust,
        until: this.now() + 30000,
      };
    } catch {
      this.privateRejection = undefined;
    }
    return { privateOnly: true };
  }
  writeRejectionNotice(error) {
    try {
      const file = join(this.guardian.directory, 'last-rejection.json');
      if (!existsSync(this.guardian.directory)) return;
      assertLocalPath(file);
      const detail =
        typeof error?.message === 'string' && error.message.trim()
          ? error.message.trim().slice(0, 2000)
          : undefined;
      durableJson(file, {
        schemaVersion: 1,
        recordedAt: new Date(this.now()).toISOString(),
        reason: classifyGuardianRejection(error),
        ...(detail ? { detail } : {}),
      });
    } catch {
      // Advisory diagnostic sidecar must never disrupt guardian isolation.
    }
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
      // Best-effort cleanup of stale authorized ledger after view isolation.
    }
  }
  async prepareForUpdate() {
    await this.recoverLock();
    // Updates need exclusive, stopped writers, not successful plugin maintenance.
    // Never weaken this boundary when plugin isolation itself is broken.
    if (!(await this.tree.isStopped())) await this.tree.stopTree();
    if (!(await this.tree.isStopped())) throw new Error('writers remain alive');
  }
  async prepare() {
    await this.prepareForUpdate();
    this.clearRestartNotice();
    const state = this.guardian.locked(() => this.guardian.read());
    if (
      (state?.pendingIsolation ||
        (state &&
          !['active', 'private_only'].includes(state.guardian.state))) &&
      (!this.guardian.cleared() ||
        observeLedgers(this.home, { needsTransactions: () => false }).some(
          (s) => s.ledger.installations.some(sharedSkillEnabled),
        ))
    ) {
      await this.guardian.disable('verification_failed');
      this.activeExpected = undefined;
      this.clearAuthorizedLedger();
    }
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
          const state = this.lastState;
          const busyNow = this.guardian.lockTime().monotonicMillis;
          this.busySince ??= busyNow;
          const busyLease =
            state?.guardian.state === 'active'
              ? checkLease(state.clock, state.guardian.lease, {
                  ...this.guardian.time(),
                  wallMillis: this.now(),
                })
              : null;
          if (
            busyLease &&
            !busyLease.valid &&
            busyLease.reason !== 'clock_reverify'
          ) {
            await this.tree.stopTree();
            await this.recoverLock();
            await this.guardian.disable('lease_expired');
            this.activeExpected = undefined;
            this.clearAuthorizedLedger();
            this.privateOnly = true;
            this.writeRejectionNotice(new Error('lease_expired'));
            return { privateOnly: true, restart: true };
          }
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
        let old;
        try {
          old = this.guardian.locked(() => this.guardian.read());
        } catch (check) {
          if (check.code !== 'EEXIST') throw check;
          if (attempt < 2) {
            await delay(this.retryDelay);
            continue;
          }
          return { deferred: true };
        }
        if (
          (!old || old.guardian.state === 'private_only') &&
          this.guardian.cleared()
        ) {
          return this.privateResult(error);
        }
        if (!old) throw error;
        await this.guardian.disable('verification_failed');
        this.activeExpected = undefined;
        this.clearAuthorizedLedger();
        this.privateOnly = true;
        this.writeRejectionNotice(error);
        return { privateOnly: true };
      }
    }
  }
  async reconcileOnce(startup) {
    const snapshot = this.snapshot(),
      old = snapshot.state;
    this.lastState = old;
    // Plugin-only ledgers, including legacy guardian/pending state, are observations.
    // They cannot stop DSH or isolate the shared-skill view on identity/lease changes.
    if (
      this.guardian.cleared() &&
      !snapshot.ledgers.some((s) =>
        s.ledger.installations.some(sharedSkillEnabled),
      )
    ) {
      this.privateOnly = true;
      return { privateOnly: true, sharedSkillsUnused: !old };
    }
    if (this.shellSnapshot) {
      const shell = this.shellSnapshot();
      const identity = shell?.identity;
      const current =
        shell?.state === 'authenticated' &&
        Date.parse(shell.expiresAt) > this.now();
      const matches =
        current &&
        identity &&
        snapshot.ledgers.every(
          (entry) =>
            !entry.ledger.installations.some(sharedSkillEnabled) ||
            (entry.ledger.tenantId === identity.tenantId &&
              entry.ledger.ownerId === identity.memberId &&
              entry.ledger.hostId === identity.deviceId),
        );
      this.platformPaused = !current;
      const stoppedByIdentity =
        shell?.state === 'revoked' ||
        (shell?.state === 'signed_out' && shell.reason === 'user_logout');
      if (stoppedByIdentity || (current && !matches)) {
        let restart = false;
        if (
          old &&
          (old.guardian.state !== 'private_only' || !this.guardian.cleared())
        ) {
          const disableReason = current ? 'identity_changed' : 'revoked';
          await this.guardian.disable(disableReason);
          this.activeExpected = undefined;
          this.clearAuthorizedLedger();
          this.writeRejectionNotice(new Error(disableReason));
          restart = true;
        }
        this.privateOnly = true;
        return { privateOnly: true, restart };
      }
      // Keep independent signed-resource/lease checks for an existing view.
      // Without an authenticated identity, never activate a new shared view.
      if (!current && (!old || old.guardian.state === 'private_only')) {
        this.privateOnly = true;
        return { privateOnly: true, platformPaused: true };
      }
    }
    if (
      (!old || old.guardian.state === 'private_only') &&
      this.guardian.cleared() &&
      this.privateRejection &&
      this.privateRejection.trust === this.trust &&
      this.now() < this.privateRejection.until &&
      this.privateRejection.stamp === resourceStamp(this.home)
    ) {
      this.privateOnly = true;
      return { privateOnly: true };
    }
    const candidates = snapshot.ledgers.filter((s) =>
      s.ledger.installations.some(sharedSkillEnabled),
    );
    if (!candidates.length) {
      if (old?.guardian.state === 'active' || !this.guardian.cleared()) {
        if (!old) throw new Error('unowned shared view; startup blocked');
        await this.guardian.disable('identity_changed');
        this.activeExpected = undefined;
        this.clearAuthorizedLedger();
      }
      this.privateOnly = Boolean(old);
      return { privateOnly: true };
    }
    let stoppedForRestart = false;
    try {
      if (candidates.length !== 1 || !this.trust)
        throw new Error('ambiguous identity or missing packaged trust roots');
      const candidate = candidates[0];
      if (old?.pendingIsolation)
        throw new Error('pending isolation must recover before activation');
      if (
        old?.guardian.state === 'active' &&
        !identityMatches(old.guardian, candidate.ledger)
      )
        throw new Error('identity_changed');
      const advancing =
        old?.guardian.state === 'active' &&
        (candidate.ledger.selectionRevision !==
          old.guardian.selectionRevision ||
          candidate.ledger.generation !== old.guardian.generation);
      if (advancing) {
        if (
          candidate.ledger.selectionRevision < old.guardian.selectionRevision ||
          candidate.ledger.generation < old.guardian.generation
        )
          throw new Error('resource revision rollback');
        if (
          !candidate.transactions.some(
            (t) =>
              t.phase === 'prepared' &&
              t.expectedLedgerRevision === candidate.ledger.revision &&
              t.selectionRevision === candidate.ledger.selectionRevision &&
              t.generation === candidate.ledger.generation,
          )
        )
          throw new Error('new revision requires prepared transaction');
      }
      if (old?.guardian.state === 'private_only' && !this.guardian.cleared())
        throw new Error('shared content restored without authorization');
      const sample = { ...this.guardian.time(), wallMillis: this.now() };
      const rebooted =
        old?.guardian.state === 'active' && old.clock.bootId !== sample.bootId;
      if (old?.guardian.state === 'active') {
        const lease = checkLease(old.clock, old.guardian.lease, sample);
        if (!lease.valid && !(rebooted && lease.reason === 'clock_reverify'))
          throw new Error(lease.reason);
      }
      if (rebooted) {
        if (
          sample.wallMillis <
          Date.parse(old.clock.maxObservedTime) -
            guardianProtocol.clock.rollbackToleranceMillis
        ) {
          throw new Error('clock_rollback');
        }
        const rebootEffective = Math.max(
          sample.wallMillis,
          Date.parse(old.clock.maxObservedTime),
          Date.parse(old.clock.lastTrustedTime),
        );
        if (rebootEffective >= Date.parse(old.guardian.lease.expiresAt)) {
          throw new Error('lease_expired');
        }
      }
      const stamp = resourceStamp(this.home);
      // Only cache waiting in an already isolated, non-executable view. On Yes
      // always re-verify the complete snapshot before doing anything disruptive.
      const prompt = this.activationPrompt;
      if (
        !startup &&
        old?.guardian.state === 'private_only' &&
        prompt &&
        prompt.state !== 'approved' &&
        prompt.stamp === stamp &&
        prompt.trust === this.trust &&
        sample.wallMillis < prompt.recheckAt &&
        sample.monotonicMillis < prompt.recheckMono &&
        !old.pendingIsolation &&
        this.guardian.cleared() &&
        !(await this.tree.isStopped())
      )
        return { privateOnly: true, activationRestartRequired: true };
      if (
        !startup &&
        !advancing &&
        !rebooted &&
        old?.guardian.state === 'active' &&
        this.lastStamp === stamp &&
        this.lastTrust === this.trust &&
        this.now() - this.lastVerifiedAt < 30000 &&
        Date.parse(old.guardian.lease.expiresAt) - this.now() > 30000 &&
        sample.wallMillis <=
          Date.parse(old.clock.maxObservedTime) +
            sample.monotonicMillis -
            old.clock.lastMonotonicMillis +
            1000
      )
        return { active: true };
      let previous = new Map();
      if (old?.guardian.state === 'active' && !this.guardian.cleared()) {
        previous = this.activeExpected ?? new Map();
        if (existsSync(this.authorizedLedger)) {
          const ledger = readRecord(this.authorizedLedger, 'UnifiedLedgerFile');
          if (identityMatches(ledger, candidate.ledger))
            previous = acceptedView(
              {
                directory: candidate.directory,
                ledger: {
                  ...ledger,
                  installations:
                    ledger.installations.filter(sharedSkillEnabled),
                },
              },
              this.trust,
              new Date(this.now()).toISOString(),
            );
        }
      }
      const verified = verifySnapshot(
        {
          ...candidate,
          ledger: {
            ...candidate.ledger,
            installations:
              candidate.ledger.installations.filter(sharedSkillEnabled),
          },
        },
        this.trust,
        snapshot.marks,
        new Date(this.now()).toISOString(),
        previous,
      );
      if (!verified) throw new Error('empty verification');
      if (
        old?.guardian.state === 'active' &&
        verified.lease.revocationRevision <
          old.guardian.lease.revocationRevision
      )
        throw new Error('revocation revision rollback');
      const fresh = !old || old.guardian.state !== 'active';
      const issued = Math.min(
        ...candidate.ledger.installations
          .filter(sharedSkillEnabled)
          .map((i) => Date.parse(i.resource.envelope.statement.issuedAt)),
      );
      if (fresh && issued < this.startedAt - (old ? 0 : 120000))
        throw new Error('fresh signed online trust required');
      const effective = Math.max(
        sample.wallMillis,
        old
          ? Date.parse(old.clock.maxObservedTime) +
              (old.clock.bootId === sample.bootId
                ? sample.monotonicMillis - old.clock.lastMonotonicMillis
                : 0)
          : 0,
        old ? Date.parse(old.clock.lastTrustedTime) : 0,
      );
      if (effective >= Date.parse(verified.lease.expiresAt))
        throw new Error('lease_expired');
      // Skills are scanned dynamically by DSH sessions and do not require restarting
      // the running DSH process when transitioning from private_only to active.
      this.clearRestartNotice();
      this.guardian.locked((lock) => {
        const ledgers = observeSharedLedgers(this.home);
        if (
          canonicalize(ledgers) !== canonicalize(snapshot.ledgers) ||
          canonicalize(this.disableReceipt(old, ledgers)) !==
            canonicalize(snapshot.disableReceipt) ||
          canonicalize(this.marks()) !== canonicalize(snapshot.marks) ||
          canonicalize(this.guardian.read()) !== canonicalize(old)
        )
          throw retryError('resource snapshot changed');
        recheckBytes(verified);
        if (
          Math.max(
            this.now(),
            effective +
              this.guardian.time().monotonicMillis -
              sample.monotonicMillis,
          ) >= Date.parse(verified.lease.expiresAt)
        )
          throw new Error('lease_expired');
        const marks = snapshot.marks;
        let marksChanged = false;
        for (const next of verified.releases) {
          const existing = marks.entries.find(
            (w) =>
              w.tenantId === next.tenantId && w.packageId === next.packageId,
          );
          if (!existing) {
            marks.entries.push(next);
            marksChanged = true;
          } else if (next.releaseSequence > existing.releaseSequence) {
            Object.assign(existing, next);
            marksChanged = true;
          }
        }
        if (marksChanged || !existsSync(this.watermarks)) {
          marks.revision++;
          requireSchema('UnifiedHighWatermarksFile', marks);
          lock.check();
          durableJson(this.watermarks, marks);
        }
        const deadline =
          sample.monotonicMillis +
          Date.parse(verified.lease.expiresAt) -
          effective;
        const state = old ?? { schemaVersion: 1, revision: 1 };
        state.clock = {
          bootId: sample.bootId,
          maxObservedTime: new Date(effective).toISOString(),
          lastTrustedTime: new Date(
            Math.max(
              issued,
              old ? Date.parse(old.clock.lastTrustedTime) : issued,
            ),
          ).toISOString(),
          lastTrustedTimeSource: 'signed_release',
          lastMonotonicMillis: sample.monotonicMillis,
          leaseDeadlineMonotonicMillis:
            old?.guardian.state === 'active' &&
            old.clock.bootId === sample.bootId &&
            Date.parse(verified.lease.expiresAt) <=
              Date.parse(old.guardian.lease.expiresAt)
              ? Math.min(old.clock.leaseDeadlineMonotonicMillis, deadline)
              : deadline,
        };
        const was = old?.guardian.state;
        state.guardian = {
          tenantId: candidate.ledger.tenantId,
          ownerId: candidate.ledger.ownerId,
          hostId: candidate.ledger.hostId,
          selectionRevision: candidate.ledger.selectionRevision,
          generation: candidate.ledger.generation,
          state: was ?? 'verifying',
          reason: 'startup',
          lease: verified.lease,
          processStopped: startup || stoppedForRestart,
          viewCleared: this.guardian.cleared(),
          newSessionRequired: false,
        };
        if (was === 'private_only')
          this.guardian.move(
            state,
            'retry_shared',
            { onlineVerified: true, processStopped: true, viewCleared: true },
            lock,
          );
        else if (was) this.guardian.move(state, 'restart', {}, lock);
        else this.guardian.write(state, lock);
        this.guardian.move(
          state,
          'trust_valid',
          {
            onlineVerified: true,
            leaseValid: true,
            clockValid: true,
            identityMatches: true,
            verificationDurable: true,
            noPendingIsolation: !state.pendingIsolation,
          },
          lock,
        );
        if (
          candidate.ledger.installations
            .filter(sharedSkillEnabled)
            .every((i) => i.state !== 'applying')
        ) {
          if (
            !existsSync(this.authorizedLedger) ||
            canonicalize(
              readRecord(this.authorizedLedger, 'UnifiedLedgerFile'),
            ) !== canonicalize(candidate.ledger)
          )
            durableJson(this.authorizedLedger, candidate.ledger);
          this.activeExpected = verified.expected;
        } else if (this.guardian.cleared()) {
          this.clearAuthorizedLedger();
          this.activeExpected ??= verified.expected;
        }
        this.lastState = state;
      });
      this.privateOnly = false;
      this.privateRejection = undefined;
      this.clearRejectionNotice();
      this.lastStamp = stamp;
      this.lastTrust = this.trust;
      this.lastVerifiedAt = this.now();
      return { active: true, restart: stoppedForRestart };
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'RESOURCE_CHANGED') {
        if (stoppedForRestart) this.restartPending = true;
        throw error;
      }
      if (error.revocationList)
        this.guardian.locked((lock) => {
          const list = error.revocationList,
            directory = join(
              this.guardian.directory,
              'trusted-revocations',
              list.tenantId,
            );
          assertLocalPath(directory);
          mkdirSync(directory, { recursive: true });
          lock.check();
          durableJson(
            join(directory, sha(JSON.stringify(list)).slice(7) + '.json'),
            list,
          );
        });
      if (!old) {
        if (!this.guardian.cleared()) throw error;
        return this.privateResult(error);
      }
      if (old.guardian.state === 'private_only' && this.guardian.cleared()) {
        return { ...this.privateResult(error), restart: stoppedForRestart };
      }
      await this.guardian.disable(
        [
          'identity_changed',
          'lease_expired',
          'clock_rollback',
          'revoked',
        ].includes(error.message)
          ? error.message
          : 'verification_failed',
      );
      this.activeExpected = undefined;
      this.clearAuthorizedLedger();
      this.privateOnly = true;
      this.writeRejectionNotice(error);
      return { privateOnly: true, restart: true };
    }
  }
}

export function packagedTrust(dir) {
  const file = join(dir, 'auriga', 'runtime', 'resource-roots.json');
  return existsSync(file) ? parseStrictJson(readBounded(file)) : null;
}
