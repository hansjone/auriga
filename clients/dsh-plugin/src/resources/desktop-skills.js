import {
  desiredState,
  requireInstallation,
  assertSelectionProgress,
} from './selection-state.js';
import { commitMoves } from './file-commit.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import {
  acquireHostLock,
  assertLocalPath,
  durableJson,
  durableRecords,
  hostTime,
  clockBootId,
} from './host-lock.js';
import { requireSchema, schemaValid } from './schema.js';
import { parseStrictJson, canonicalize } from './json.js';
import { refuse, uuid } from './trust.js';
import { unpackSkill } from './skill-package.js';
export const sha = (/** @type {Uint8Array} */ bytes) =>
  'sha256:' + createHash('sha256').update(bytes).digest('hex');
/** @param {string} file @param {string} schema */
function record(file, schema) {
  assertLocalPath(file);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 2097152)
    refuse('resource.storage_unavailable');
  return requireSchema(schema, parseStrictJson(readFileSync(file), true));
}
/** Deterministic UUID sibling for a transaction's retained prior view.
 * @param {string} id */
const previousId = (id) =>
  id.slice(0, -1) + (parseInt(id.at(-1) ?? '0', 16) ^ 1).toString(16);
/** C owns content transactions; E alone owns guardian state and high watermarks.
 * @param {{home:string,time?:typeof hostTime}} options */
export function desktopSkills({ home, time = hostTime }) {
  assertLocalPath(home);
  const guardian = join(home, 'auriga/guardian'),
    active = join(home, 'auriga/skills-active/current');
  /** Bounded cache for content-addressed immutable cache entries & unpacked trees. */
  /** @type {Map<string, {stamp:string, kind:'ledger'|'revocation'|'other', value?:any}>} */
  const cacheIndex = new Map();
  /** @type {Map<string, Map<string, Buffer>>} */
  const unpackedCache = new Map();
  /** @param {string} name @param {string} file @param {any} who */
  function inspectCacheJson(name, file, who) {
    assertLocalPath(file);
    if (!existsSync(file)) return undefined;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 2097152) return undefined;
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
    const hit = cacheIndex.get(name);
    if (hit && hit.stamp === stamp) return hit;
    const bytes = readFileSync(file);
    if (bytes[0] !== 123 || sha(bytes) !== 'sha256:' + name) {
      const entry = { stamp, kind: /** @type {'other'} */ ('other') };
      if (cacheIndex.size >= 4096) {
        const oldest = cacheIndex.keys().next().value;
        if (oldest !== undefined) cacheIndex.delete(oldest);
      }
      cacheIndex.set(name, entry);
      return entry;
    }
    let parsed;
    try {
      parsed = parseStrictJson(bytes, true);
    } catch {
      const entry = { stamp, kind: /** @type {'other'} */ ('other') };
      if (cacheIndex.size >= 4096) {
        const oldest = cacheIndex.keys().next().value;
        if (oldest !== undefined) cacheIndex.delete(oldest);
      }
      cacheIndex.set(name, entry);
      return entry;
    }
    /** @type {'ledger'|'revocation'|'other'} */
    let kind = 'other';
    if (
      schemaValid('unified', 'UnifiedLedgerFile', parsed) &&
      same(who, parsed)
    )
      kind = 'ledger';
    else if (
      schemaValid('signatures', 'RevocationList', parsed) &&
      parsed.tenantId === who.tenantId
    )
      kind = 'revocation';
    const entry = {
      stamp,
      kind,
      ...(kind !== 'other' ? { value: parsed } : {}),
    };
    if (cacheIndex.size >= 4096) {
      const oldest = cacheIndex.keys().next().value;
      if (oldest !== undefined) cacheIndex.delete(oldest);
    }
    cacheIndex.set(name, entry);
    return entry;
  }
  /** @param {any} who */
  function identity(who) {
    if (!['tenantId', 'ownerId', 'hostId'].every((k) => uuid(who?.[k])))
      refuse('common.unauthenticated');
    return { tenantId: who.tenantId, ownerId: who.ownerId, hostId: who.hostId };
  }
  /** @param {any} who */
  const root = (who) =>
    join(
      home,
      'auriga/resources',
      identity(who).tenantId,
      who.ownerId,
      who.hostId,
      'skills',
    );
  /** @param {any} who @param {any} value */
  function same(who, value) {
    return ['tenantId', 'ownerId', 'hostId'].every((k) => who[k] === value[k]);
  }
  /** E owns boot verification. C consumes its active permit and enforces the same persisted lease deadline.
   * @param {any} who @param {any} value @param {any} state */
  function permitted(who, value, state) {
    const g = state.guardian,
      c = state.clock,
      stamp = time(),
      wall = Date.now();
    return (
      clockBootId(stamp.bootId) === c.bootId &&
      !state.pendingIsolation &&
      same(who, g) &&
      g.state === 'active' &&
      g.selectionRevision === value.selectionRevision &&
      g.generation === value.generation &&
      stamp.monotonicMillis >= c.lastMonotonicMillis &&
      stamp.monotonicMillis < c.leaseDeadlineMonotonicMillis &&
      wall >= Date.parse(c.maxObservedTime) - 120000 &&
      Math.max(
        wall,
        Date.parse(c.maxObservedTime) +
          stamp.monotonicMillis -
          c.lastMonotonicMillis,
        Date.parse(c.lastTrustedTime),
      ) < Date.parse(g.lease.expiresAt)
    );
  }
  /** Only coordinate's synchronous stack may reuse a lock; never an async request. */
  /** @type {ReturnType<typeof acquireHostLock>|undefined} */ let coordinationLock;
  /** @template T @param {(lock:ReturnType<typeof acquireHostLock>)=>T} work */
  function locked(work) {
    if (coordinationLock) {
      coordinationLock.check();
      return work(coordinationLock);
    }
    const lock = acquireHostLock(home, 'C', time);
    try {
      return work(lock);
    } finally {
      lock.release();
    }
  }
  /** @param {any} who */
  function ledger(who) {
    const file = join(root(who), 'ledger.json');
    if (!existsSync(file)) return undefined;
    const value = record(file, 'UnifiedLedgerFile');
    if (!same(who, value)) refuse('resource.storage_unavailable');
    for (const row of value.installations) requireInstallation(row);
    return value;
  }
  /** Preserve interrupted owned files outside all discovery/cache readers.
   * @param {any} who @param {string} file */
  function orphan(who, file) {
    assertLocalPath(file);
    if (!lstatSync(file).isFile()) refuse('resource.storage_unavailable');
    const directory = join(root(who), 'staging', randomUUID());
    assertLocalPath(directory);
    mkdirSync(directory, { recursive: true });
    commitMoves([[file, join(directory, 'interrupted-file')]]);
  }
  /** @param {any} who @param {Buffer} bytes @param {[string,string][]} [moves] */
  function cache(who, bytes, moves) {
    const digest = sha(bytes),
      dir = join(root(who), 'cache', digest.slice(7));
    assertLocalPath(dir);
    mkdirSync(dir, { recursive: true });
    if (moves?.some(([, destination]) => destination === join(dir, 'bytes')))
      return;
    for (const name of readdirSync(dir))
      if (/^bytes\.[a-f0-9-]{36}\.tmp$/.test(name))
        orphan(who, join(dir, name));
    const target = join(dir, 'bytes');
    assertLocalPath(target);
    if (existsSync(target)) {
      if (!lstatSync(target).isFile()) refuse('resource.storage_unavailable');
      if (
        lstatSync(target).size === bytes.length &&
        sha(readFileSync(target)) === digest
      )
        return;
      orphan(who, target);
    }
    const temporary = target + '.' + randomUUID() + '.tmp',
      fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (moves) moves.push([temporary, target]);
    else commitMoves([[temporary, target]]);
  }
  /** @param {any} who @param {{check:()=>void}} lock */
  function recoverRecordTemps(who, lock) {
    const directory = root(who);
    assertLocalPath(directory);
    if (!existsSync(directory)) return;
    for (const parent of [directory, join(directory, 'transactions')]) {
      assertLocalPath(parent);
      if (!existsSync(parent)) continue;
      const entries = readdirSync(parent);
      if (entries.length > 8192) refuse('resource.storage_unavailable');
      for (const name of entries)
        if (/^(?:ledger|[a-f0-9-]{36})\.json\.[a-f0-9-]{36}\.tmp$/.test(name)) {
          lock.check();
          orphan(who, join(parent, name));
        }
    }
    const receipts = join(directory, 'receipts');
    assertLocalPath(receipts);
    if (!existsSync(receipts)) return;
    const packages = readdirSync(receipts);
    if (packages.length > 8192) refuse('resource.storage_unavailable');
    for (const packageId of packages) {
      if (!uuid(packageId)) refuse('resource.storage_unavailable');
      const parent = join(receipts, packageId);
      assertLocalPath(parent);
      const names = readdirSync(parent);
      if (names.length > 8192) refuse('resource.storage_unavailable');
      for (const name of names)
        if (/^[a-f0-9-]{36}\.json\.[a-f0-9-]{36}\.tmp$/.test(name)) {
          lock.check();
          orphan(who, join(parent, name));
        }
    }
  }
  /** @param {any} who @param {string} digest */
  function cached(who, digest) {
    if (!/^sha256:[a-f0-9]{64}$/.test(digest))
      refuse('resource.signature_invalid');
    const file = join(root(who), 'cache', digest.slice(7), 'bytes');
    assertLocalPath(file);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 67108864)
      refuse('resource.storage_unavailable');
    const bytes = readFileSync(file);
    if (sha(bytes) !== digest) refuse('resource.digest_mismatch');
    return bytes;
  }
  /** Reconstruct the complete view from verified immutable cache, never from the old current tree.
   * @param {any} who @param {any[]} rows */
  function tree(who, rows) {
    /** @type {Map<string,Buffer>} */ const files = new Map();
    const names = new Set();
    for (const row of rows.filter(
      (r) =>
        r.resource.identity.kind === 'skill' &&
        desiredState(r.resource) === 'ENABLED' &&
        ['applying', 'applied', 'pending_restart', 'overridden'].includes(
          r.state,
        ),
    )) {
      requireInstallation(row);
      const ref = row.resource,
        manifest = parseStrictJson(cached(who, ref.identity.manifestDigest));
      if (
        manifest.kind !== 'skill' ||
        names.has(manifest.name) ||
        manifest.name !== ref.envelope.statement.name ||
        manifest.artifacts.length !== 1
      )
        refuse('resource.state_conflict');
      names.add(manifest.name);
      const artifactDigest = manifest.artifacts[0].digest;
      const cacheKey = ref.identity.manifestDigest + ':' + artifactDigest;
      // Still verify on-disk cached bytes against digest before reusing unpacked map.
      const archiveBytes = cached(who, artifactDigest);
      let unpacked = unpackedCache.get(cacheKey);
      if (!unpacked) {
        unpacked = new Map();
        for (const [path, bytes] of Object.entries(
          unpackSkill(archiveBytes, manifest),
        )) {
          if (/~[0-9]/i.test(path)) refuse('common.validation_failed');
          unpacked.set(path, bytes);
        }
        if (unpackedCache.size >= 64) {
          const oldest = unpackedCache.keys().next().value;
          if (oldest !== undefined) unpackedCache.delete(oldest);
        }
        unpackedCache.set(cacheKey, unpacked);
      }
      for (const [path, bytes] of unpacked)
        files.set(manifest.name + '/' + path, bytes);
    }
    return files;
  }
  /** @param {string} dir @param {Map<string,Buffer>} expected */
  function checkTree(dir, expected) {
    assertLocalPath(dir);
    const observed = new Map();
    /** @param {string} parent @param {string} prefix */
    function visit(parent, prefix) {
      assertLocalPath(parent);
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        const path = join(parent, entry.name);
        assertLocalPath(path);
        if (observed.size > 65536) refuse('resource.storage_unavailable');
        if (entry.isDirectory()) visit(path, prefix + entry.name + '/');
        else if (entry.isFile()) {
          const key = prefix + entry.name;
          if (
            !expected.has(key) ||
            lstatSync(path).size !== expected.get(key)?.length
          )
            refuse('resource.state_conflict');
          observed.set(key, readFileSync(path));
        } else refuse('resource.state_conflict');
      }
    }
    visit(dir, '');
    if (
      observed.size !== expected.size ||
      [...observed].some(([k, b]) => !b.equals(expected.get(k)))
    )
      refuse('resource.state_conflict');
  }
  /** @param {any} who @param {any} value @param {{check:()=>void}} lock @returns {void} */
  function save(who, value, lock) {
    requireSchema('UnifiedLedgerFile', value);
    lock.check();
    const file = join(root(who), 'ledger.json');
    if (existsSync(file)) {
      assertLocalPath(file);
      cache(who, readFileSync(file));
    }
    lock.check();
    durableJson(file, value);
  }
  /** Quarantine can belong to an older generation; recover its exact owned view from immutable ledger history.
   * @param {any} who @param {any} receipt @param {any} current */
  function receiptTree(who, receipt, current) {
    const candidates = [current],
      directory = join(root(who), 'cache');
    assertLocalPath(directory);
    const names = readdirSync(directory);
    if (names.length > 8192) refuse('resource.storage_unavailable');
    for (const name of names) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const entry = inspectCacheJson(name, join(directory, name, 'bytes'), who);
      if (entry?.kind === 'ledger') candidates.push(entry.value);
    }
    const matching = candidates
      .filter(
        (value) =>
          value.selectionRevision === receipt.selectionRevision &&
          value.generation === receipt.generation &&
          value.installations.some(
            (/** @type {any} */ row) =>
              desiredState(row.resource) === 'ENABLED' &&
              ['applying', 'applied', 'pending_restart', 'overridden'].includes(
                row.state,
              ),
          ),
      )
      .sort((a, b) => b.revision - a.revision);
    if (!matching.length) refuse('resource.state_conflict');
    return tree(who, matching[0].installations);
  }
  /** @param {any} who @param {{check:()=>void}} lock @returns {void} */
  function cleanup(who, lock) {
    const value = ledger(who);
    if (!value) return;
    const receipts = join(guardian, 'disable-receipts');
    assertLocalPath(receipts);
    if (!existsSync(receipts)) return;
    const entries = readdirSync(receipts);
    if (entries.length > 8192) refuse('resource.storage_unavailable');
    value.processedDisableReceiptIds = value.processedDisableReceiptIds.filter(
      (/** @type {string} */ id) => entries.includes(id + '.json'),
    );
    for (const name of entries) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name))
        refuse('resource.storage_unavailable');
      const receipt = record(join(receipts, name), 'UnifiedReceiptFile');
      if (
        receipt.recordType !== 'disable' ||
        !same(who, receipt) ||
        value.processedDisableReceiptIds.includes(receipt.receiptId)
      )
        continue;
      if (
        name !== receipt.receiptId + '.json' ||
        receipt.quarantinePath !==
          'auriga/skills-active/quarantine/' + receipt.transactionId
      )
        refuse('resource.storage_unavailable');
      const tx = {
        schemaVersion: 1,
        ...identity(who),
        transactionId: randomUUID(),
        writer: 'plugin',
        operation: 'cleanup',
        phase: 'prepared',
        expectedLedgerRevision: value.revision,
        selectionRevision: value.selectionRevision,
        generation: value.generation,
        receiptId: receipt.receiptId,
        recordedAt: new Date().toISOString(),
      };
      const file = join(root(who), 'transactions', tx.transactionId + '.json');
      mkdirSync(dirname(file), { recursive: true });
      lock.check();
      durableJson(file, requireSchema('UnifiedTransactionFile', tx));
      const path = resolve(home, receipt.quarantinePath);
      assertLocalPath(path);
      if (existsSync(path)) {
        try {
          checkTree(path, receiptTree(who, receipt, value));
          lock.check();
          rmSync(path, { recursive: true });
        } catch (error) {
          if (
            ![
              'resource.state_conflict',
              'resource.digest_mismatch',
              'ENOENT',
            ].includes(/** @type {any} */ (error).code)
          )
            throw error;
          const parent = join(root(who), 'staging', receipt.transactionId),
            conflict = join(parent, 'conflict-view');
          assertLocalPath(conflict);
          mkdirSync(parent, { recursive: true });
          lock.check();
          commitMoves([[path, conflict]]);
          durableJson(join(parent, 'conflict.json'), {
            receiptId: receipt.receiptId,
            transactionId: receipt.transactionId,
            source: receipt.quarantinePath,
          });
        }
      }
      const transactions = join(root(who), 'transactions');
      for (const name of readdirSync(transactions)) {
        const path = join(transactions, name),
          previous = record(path, 'UnifiedTransactionFile');
        if (
          previous.operation === 'install' &&
          previous.selectionRevision === receipt.selectionRevision &&
          previous.generation === receipt.generation &&
          ['prepared', 'switched'].includes(previous.phase)
        ) {
          lock.check();
          durableJson(path, { ...previous, phase: 'rolled_back' });
        }
      }
      value.processedDisableReceiptIds.push(receipt.receiptId);
      value.revision++;
      if (
        receipt.selectionRevision === value.selectionRevision &&
        receipt.generation === value.generation
      )
        value.installations = value.installations.map(
          (/** @type {any} */ r) => ({
            ...r,
            state:
              desiredState(r.resource) === 'REMOVED'
                ? 'removed'
                : desiredState(r.resource) === 'DISABLED'
                  ? 'disabled'
                  : /** @type {Record<string,string>} */ ({
                      revoked: 'revoked',
                      lease_expired: 'expired',
                      identity_changed: 'superseded',
                      clock_rollback: 'failed',
                      verification_failed: 'failed',
                    })[receipt.reason],
          }),
        );
      save(who, value, lock);
      lock.check();
      durableJson(file, { ...tx, phase: 'committed' });
    }
  }
  /** Recover C's own interrupted identity removals without restoring an old view.
   * @param {any} who @param {{check:()=>void}} lock @param {boolean} [resumeRemoval] */
  function recoverIdentity(who, lock, resumeRemoval = false) {
    const value = ledger(who);
    if (!value) return;
    const directory = join(root(who), 'transactions');
    if (!existsSync(directory)) return;
    const names = readdirSync(directory);
    if (names.length > 8192) refuse('resource.storage_unavailable');
    let reusable;
    for (const name of names) {
      const tx = record(join(directory, name), 'UnifiedTransactionFile');
      if (
        tx.operation !== 'remove' ||
        !['prepared', 'switched'].includes(tx.phase)
      )
        continue;
      if (!same(who, tx) || name !== tx.transactionId + '.json')
        refuse('resource.storage_unavailable');
      const backup = join(root(who), 'staging', tx.transactionId);
      assertLocalPath(backup);
      if (
        existsSync(backup) &&
        existsSync(active) &&
        (!lstatSync(active).isDirectory() || readdirSync(active).length)
      )
        refuse('resource.state_conflict');
      if (!existsSync(backup) && existsSync(active)) {
        // A failed directory move leaves the original view intact. On another
        // switch away from this identity, resume that exact prepared removal.
        if (
          resumeRemoval &&
          !reusable &&
          tx.writer === 'plugin' &&
          tx.phase === 'prepared' &&
          tx.expectedLedgerRevision === value.revision &&
          tx.selectionRevision === value.selectionRevision &&
          tx.generation === value.generation
        ) {
          reusable = tx;
          continue;
        }
        lock.check();
        durableJson(join(directory, name), { ...tx, phase: 'rolled_back' });
        continue;
      }
      if (tx.expectedLedgerRevision === value.revision) {
        value.installations = value.installations.map(
          (/** @type {any} */ r) => ({ ...r, state: 'disabled' }),
        );
        value.revision++;
        save(who, value, lock);
      }
      lock.check();
      durableJson(join(directory, name), { ...tx, phase: 'committed' });
    }
    return reusable?.expectedLedgerRevision === value.revision
      ? reusable
      : undefined;
  }
  /** Collect only proven unmodified owned backups after a committed transaction. Conflicts are retained.
   * @param {any} who @param {any} keep @param {{check:()=>void}} lock */
  function collectViews(who, keep, lock) {
    const dir = root(who),
      cacheDir = join(dir, 'cache'),
      history = [];
    for (const name of readdirSync(cacheDir)) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const entry = inspectCacheJson(name, join(cacheDir, name, 'bytes'), who);
      if (entry?.kind === 'ledger') history.push(entry.value);
    }
    for (const name of readdirSync(join(dir, 'transactions'))) {
      const tx = record(
        join(dir, 'transactions', name),
        'UnifiedTransactionFile',
      );
      if (
        tx.phase !== 'committed' ||
        !['install', 'remove'].includes(tx.operation) ||
        tx.transactionId === keep.transactionId
      )
        continue;
      const backup = join(
        dir,
        'staging',
        tx.operation === 'install'
          ? previousId(tx.transactionId)
          : tx.transactionId,
      );
      assertLocalPath(backup);
      if (!existsSync(backup)) continue;
      const prior = history.find(
        (v) =>
          v.revision ===
          tx.expectedLedgerRevision - (tx.operation === 'install' ? 1 : 0),
      );
      if (!prior) continue;
      let unchanged = true;
      try {
        checkTree(backup, tree(who, prior.installations));
      } catch {
        unchanged = false;
      }
      lock.check();
      if (unchanged) rmSync(backup, { recursive: true });
      else {
        const parent = join(dir, 'staging', randomUUID());
        mkdirSync(parent);
        commitMoves([[backup, join(parent, 'conflict-view')]]);
        durableJson(join(parent, 'conflict.json'), {
          transactionId: tx.transactionId,
          reason: 'modified-backup',
        });
      }
    }
  }
  return {
    /** @param {any} who @param {Buffer[]} lists */
    acceptRevocations(who, lists) {
      return locked((lock) => {
        const directory = join(root(who), 'cache');
        assertLocalPath(directory);
        mkdirSync(directory, { recursive: true });
        let greatest;
        const names = readdirSync(directory);
        if (names.length > 8192) refuse('resource.storage_unavailable');
        for (const name of names) {
          if (!/^[a-f0-9]{64}$/.test(name)) continue;
          const entry = inspectCacheJson(
            name,
            join(directory, name, 'bytes'),
            who,
          );
          if (
            entry?.kind === 'revocation' &&
            (!greatest || entry.value.revision > greatest.revision)
          )
            greatest = entry.value;
        }
        /** @type {[string,string][]} */ const moves = [];
        for (const bytes of lists) {
          const list = parseStrictJson(bytes, true);
          if (
            !schemaValid('signatures', 'RevocationList', list) ||
            list.tenantId !== who.tenantId
          )
            refuse('resource.signature_invalid');
          if (
            greatest &&
            (list.revision < greatest.revision ||
              (list.revision === greatest.revision &&
                canonicalize(list) !== canonicalize(greatest)))
          )
            refuse('resource.signature_invalid');
          greatest = list;
          lock.check();
          cache(who, bytes, moves);
        }
        lock.check();
        commitMoves(moves);
      });
    },
    /** Identity publication must not trust E's new identity while old unowned bytes remain.
     * @param {any} who */
    assertIdentityView(who) {
      return locked(() => {
        const state = record(
          join(guardian, 'state.json'),
          'UnifiedGuardianStateFile',
        );
        if (
          !same(who, state.guardian) ||
          !existsSync(active) ||
          !readdirSync(active).length
        )
          return;
        const value = ledger(who);
        if (!value || !permitted(who, value, state))
          refuse('resource.storage_unavailable');
        checkTree(active, tree(who, value.installations));
        for (const row of value.installations.filter(
          (/** @type {any} */ r) => desiredState(r.resource) === 'ENABLED',
        )) {
          if (!['applied', 'pending_restart'].includes(row.state))
            refuse('resource.storage_unavailable');
          const receipt = record(
            join(
              root(who),
              'receipts',
              row.resource.identity.packageId,
              row.resource.identity.versionId + '.json',
            ),
            'UnifiedReceiptFile',
          );
          if (
            receipt.recordType !== 'installation' ||
            !same(who, receipt) ||
            canonicalize(receipt.resource) !== canonicalize(row.resource) ||
            receipt.installationRevision !== row.installationRevision
          )
            refuse('resource.storage_unavailable');
        }
      });
    },
    available() {
      return locked(() => {
        // E creates state only after observing the first prepared ledger. C may
        // stage outside discovery before that, but can never issue E's permit.
        if (existsSync(join(guardian, 'state.json')))
          record(join(guardian, 'state.json'), 'UnifiedGuardianStateFile');
        else if (existsSync(active) && readdirSync(active).length)
          refuse('resource.state_conflict');
        return true;
      });
    },
    startup() {
      return locked((lock) => {
        const state = record(
            join(guardian, 'state.json'),
            'UnifiedGuardianStateFile',
          ),
          who = identity(state.guardian);
        recoverRecordTemps(who, lock);
        recoverIdentity(who, lock);
        try {
          cleanup(who, lock);
        } catch (error) {
          assertLocalPath(active);
          if (
            state.guardian.state !== 'private_only' ||
            !state.guardian.viewCleared ||
            (existsSync(active) &&
              (!lstatSync(active).isDirectory() || readdirSync(active).length))
          )
            throw error;
          return { cleanupPending: true };
        }
        return { cleanupPending: false };
      });
    },
    /** Read-only waiting never takes C's writer lock: E must be able to acquire it
     * to authorize the prepared snapshot. This shortcut can only delay work;
     * finish still rechecks the permit and bytes under the lock before activation.
     * @param {any} who @param {any[]} rows */
    awaitingGuardian(who, rows) {
      const value = ledger(who);
      if (!value || !rows.length) return false;
      const requested = new Set(rows.map((r) => r.resource.identity.packageId));
      const applicable = value.installations.filter(
        (/** @type {any} */ old) =>
          old.state !== 'failed' ||
          old.resource.identity.kind !== 'plugin' ||
          desiredState(old.resource) !== 'DISABLED' ||
          requested.has(old.resource.identity.packageId),
      );
      if (rows.length !== applicable.length) return false;
      if (
        !rows.every((r) =>
          applicable.some(
            (/** @type {any} */ old) =>
              old.installationRevision === r.installationRevision &&
              old.selectionRevision === r.selectionRevision &&
              old.generation === r.generation &&
              canonicalize(old.resource) === canonicalize(r.resource),
          ),
        )
      )
        return false;
      if (
        !value.installations.some(
          (/** @type {any} */ r) =>
            r.state === 'applying' && desiredState(r.resource) === 'ENABLED',
        )
      )
        return false;
      const transactions = readdirSync(join(root(who), 'transactions'));
      if (transactions.length > 8192) refuse('resource.storage_unavailable');
      const prepared = transactions
        .map((file) => {
          const tx = record(
            join(root(who), 'transactions', file),
            'UnifiedTransactionFile',
          );
          return tx;
        })
        .find(
          (tx) =>
            tx.phase === 'prepared' &&
            tx.operation === 'install' &&
            tx.expectedLedgerRevision === value.revision &&
            tx.selectionRevision === value.selectionRevision &&
            tx.generation === value.generation,
        );
      if (!prepared) return false;
      try {
        for (const r of value.installations.filter(
          (/** @type {any} */ r) => desiredState(r.resource) === 'ENABLED',
        )) {
          cached(who, r.resource.identity.manifestDigest);
          for (const a of r.resource.artifacts) cached(who, a.digest);
        }
      } catch (error) {
        if (
          ['ENOENT', 'resource.digest_mismatch'].includes(
            /** @type {any} */ (error).code,
          )
        )
          return false;
        throw error;
      }
      const stateFile = join(guardian, 'state.json');
      const state = existsSync(stateFile)
        ? record(stateFile, 'UnifiedGuardianStateFile')
        : undefined;
      // E owns this advisory sidecar. It may delay an exact prepared snapshot,
      // never authorize bytes, extend a lease, or acknowledge an installation.
      if (
        !state?.pendingIsolation &&
        state?.guardian.state === 'private_only'
      ) {
        const file = join(guardian, 'activation-restart.json');
        let intent;
        try {
          assertLocalPath(file);
          const stat = lstatSync(file);
          if (stat.isFile() && stat.size <= 4096)
            intent = parseStrictJson(readFileSync(file), true);
        } catch {
          // Missing, malformed or unsafe sidecars leave normal recovery intact.
        }
        if (
          intent?.schemaVersion === 1 &&
          ['pending', 'deferred'].includes(intent.state) &&
          same(who, intent) &&
          intent.ledgerRevision === value.revision &&
          intent.selectionRevision === value.selectionRevision &&
          intent.generation === value.generation
        ) {
          const packageIds = value.installations
            .filter(
              (/** @type {any} */ r) =>
                r.state === 'applying' &&
                r.resource.identity.kind === 'skill' &&
                desiredState(r.resource) === 'ENABLED',
            )
            .map((/** @type {any} */ r) => r.resource.identity.packageId);
          if (packageIds.length)
            return {
              activationRestart: intent.state,
              activationRestartRequestId:
                typeof intent.requestId === 'string' && uuid(intent.requestId)
                  ? intent.requestId
                  : undefined,
              packageIds,
            };
        }
      }
      const waiting =
        !state ||
        state.guardian.state === 'verifying' ||
        (state.guardian.state === 'active' && !permitted(who, value, state));
      const age = Date.now() - Date.parse(prepared.recordedAt);
      // A prepared install can also be stranded behind private_only/isolation
      // or another host identity. Those states still need identity cleanup below,
      // but must not leave an uninstalled plugin 'applying' forever.
      const unpermitted = !state || !permitted(who, value, state);
      if (unpermitted && (age >= 300000 || age < -120000))
        throw Object.assign(new Error('guardian preparation wait expired'), {
          code: 'resource.apply_failed',
          guardianWaitExpired: true,
        });
      return waiting;
    },
    /** Read advisory guardian rejection reason (strict enum allowlist). */
    readGuardianDiagnostic() {
      const reasonMap = /** @type {Record<string, string>} */ ({
        lease_expired: 'guardian_lease_expired',
        fresh_trust_required: 'fresh_trust_required',
        release_expired: 'release_expired',
        revocation_expired: 'revocation_expired',
        artifact_revoked: 'artifact_revoked',
        revoked: 'artifact_revoked',
        clock_skew: 'clock_skew',
        clock_rollback: 'clock_skew',
        rollback_detected: 'rollback_detected',
        identity_changed: 'identity_changed',
        verification_failed: 'guardian_verification_failed',
      });
      try {
        const rejectionFile = join(guardian, 'last-rejection.json');
        if (existsSync(rejectionFile)) {
          assertLocalPath(rejectionFile);
          const stat = lstatSync(rejectionFile);
          if (stat.isFile() && stat.size <= 16384) {
            const parsed = parseStrictJson(readFileSync(rejectionFile), true);
            if (
              parsed?.schemaVersion === 1 &&
              typeof parsed.reason === 'string' &&
              Object.hasOwn(reasonMap, parsed.reason)
            ) {
              return reasonMap[parsed.reason];
            }
          }
        }
      } catch {
        // Ignore malformed or unsafe advisory sidecar.
      }
      try {
        const stateFile = join(guardian, 'state.json');
        if (existsSync(stateFile)) {
          const state = record(stateFile, 'UnifiedGuardianStateFile');
          if (
            state?.guardian?.state === 'private_only' &&
            typeof state.guardian.reason === 'string' &&
            Object.hasOwn(reasonMap, state.guardian.reason)
          ) {
            return reasonMap[state.guardian.reason];
          }
        }
      } catch {
        // Ignore unreadable state.json; caller falls back to local_apply_timeout.
      }
      return undefined;
    },
    /** Read raw native guardian rejection detail from last-rejection.json. */
    readGuardianDiagnosticDetail() {
      try {
        const rejectionFile = join(guardian, 'last-rejection.json');
        if (existsSync(rejectionFile)) {
          assertLocalPath(rejectionFile);
          const stat = lstatSync(rejectionFile);
          if (stat.isFile() && stat.size <= 16384) {
            const parsed = parseStrictJson(readFileSync(rejectionFile), true);
            if (
              parsed?.schemaVersion === 1 &&
              typeof parsed.detail === 'string' &&
              parsed.detail.trim()
            ) {
              return parsed.detail.trim().slice(0, 2000);
            }
          }
        }
      } catch {
        // Ignore malformed or unsafe advisory sidecar.
      }
      return undefined;
    },
    /** A timed out prepared snapshot cannot be activated by a late permit.
     * @param {any} who @param {any[]} rows */
    failGuardianWait(who, rows) {
      return locked((lock) => {
        try {
          this.awaitingGuardian(who, rows);
          return undefined;
        } catch (error) {
          if (!(/** @type {any} */ (error).guardianWaitExpired)) throw error;
        }
        const value = ledger(who);
        if (!value) return undefined;
        /** @type {string[]} */
        const failedPackageIds = [];
        for (const row of value.installations)
          if (
            row.state === 'applying' &&
            desiredState(row.resource) === 'ENABLED'
          ) {
            row.state = 'failed';
            failedPackageIds.push(row.resource.identity.packageId);
          }
        value.revision++;
        save(who, value, lock);
        for (const file of readdirSync(join(root(who), 'transactions'))) {
          const path = join(root(who), 'transactions', file);
          const tx = record(path, 'UnifiedTransactionFile');
          if (
            tx.phase === 'prepared' &&
            tx.operation === 'install' &&
            tx.expectedLedgerRevision === value.revision - 1 &&
            tx.selectionRevision === value.selectionRevision &&
            tx.generation === value.generation
          ) {
            lock.check();
            durableJson(path, { ...tx, phase: 'rolled_back' });
          }
        }
        return {
          failedPackageIds,
          reason: this.readGuardianDiagnostic() ?? 'local_apply_timeout',
          detail: this.readGuardianDiagnosticDetail(),
        };
      });
    },
    /** A changed metadata CAS invalidates a prepared permit; retry only the exact current selection.
     * @param {any} who @param {any[]} rows */
    needsPreparation(who, rows) {
      return locked((lock) => {
        if (!rows.length) return false;
        recoverRecordTemps(who, lock);
        const value = ledger(who);
        if (!value) return true;
        if (
          rows.some(
            (r) =>
              r.selectionRevision !== value.selectionRevision ||
              r.generation !== value.generation ||
              !value.installations.some(
                (/** @type {any} */ old) =>
                  old.installationRevision === r.installationRevision &&
                  canonicalize(old.resource.identity) ===
                    canonicalize(r.resource.identity) &&
                  canonicalize(old.resource) === canonicalize(r.resource) &&
                  desiredState(old.resource) === desiredState(r.resource),
              ),
          )
        )
          return true;
        if (
          value.installations.some(
            (/** @type {any} */ r) =>
              desiredState(r.resource) === 'ENABLED' &&
              ['expired', 'revoked', 'superseded', 'failed'].includes(r.state),
          )
        )
          return false;
        if (
          !value.installations.some(
            (/** @type {any} */ r) => r.state === 'applying',
          ) &&
          !rows.some(
            (r) =>
              desiredState(r.resource) !== 'ENABLED' && r.state === 'applying',
          )
        )
          return false;
        try {
          tree(who, value.installations);
        } catch (error) {
          if (
            ['resource.digest_mismatch', 'ENOENT'].includes(
              /** @type {any} */ (error).code,
            )
          )
            return true;
          throw error;
        }
        const transactions = readdirSync(join(root(who), 'transactions'));
        if (transactions.length > 8192) refuse('resource.storage_unavailable');
        return !transactions
          .map((name) =>
            record(
              join(root(who), 'transactions', name),
              'UnifiedTransactionFile',
            ),
          )
          .some(
            (t) =>
              t.operation === 'install' &&
              t.selectionRevision === value.selectionRevision &&
              t.generation === value.generation &&
              ((t.phase === 'committed' &&
                t.expectedLedgerRevision + 1 === value.revision &&
                !value.installations.some(
                  (/** @type {any} */ r) => r.state === 'applying',
                )) ||
                (t.phase === 'prepared' &&
                  t.expectedLedgerRevision === value.revision) ||
                (t.phase === 'switched' &&
                  [value.revision, value.revision - 1].includes(
                    t.expectedLedgerRevision,
                  ))),
          );
      });
    },
    /** All expensive transfer/verification happens before this short lock.
     * @param {any} who @param {any[]} rows @param {{manifest:Buffer,artifacts:Buffer[],revocations:Buffer}[]} downloads @param {Set<string>} [retainedPluginIds] */
    prepare(who, rows, downloads, retainedPluginIds = new Set()) {
      identity(who);
      if (!rows.length || rows.length > 128)
        refuse('resource.storage_unavailable');
      for (const row of rows) {
        requireInstallation(row);
        if (
          row.clientId !== who.hostId ||
          row.resource.identity.tenantId !== who.tenantId ||
          row.selectionRevision !== rows[0].selectionRevision ||
          row.generation !== rows[0].generation
        )
          refuse('resource.state_conflict');
      }
      // Cache is outside all discovery roots; writes still participate in the host lock.
      return locked((lock) => {
        recoverRecordTemps(who, lock);
        recoverIdentity(who, lock);
        cleanup(who, lock);
        assertLocalPath(active);
        const previous = ledger(who),
          transactionId = randomUUID();
        if (!previous && existsSync(active) && readdirSync(active).length)
          refuse('resource.state_conflict');
        assertSelectionProgress(previous, rows);
        const omitted = (previous?.installations ?? []).filter(
          (/** @type {any} */ row) =>
            row.resource.identity.kind === 'plugin' &&
            retainedPluginIds.has(row.resource.identity.packageId),
        );
        if (rows.length + omitted.length > 128)
          refuse('resource.storage_unavailable');
        const value = {
          schemaVersion: 1,
          ...identity(who),
          revision: (previous?.revision ?? 0) + 1,
          selectionRevision: rows[0].selectionRevision,
          generation: rows[0].generation,
          installations: [
            ...rows.map((r) => ({
              ...r,
              state:
                desiredState(r.resource) === 'ENABLED'
                  ? 'applying'
                  : desiredState(r.resource) === 'REMOVED'
                    ? 'removed'
                    : 'disabled',
            })),
            ...omitted.map((/** @type {any} */ old) => {
              // Keep the verified bytes addressable for ownership and isolation.
              // This historical row no longer participates in the activation permit.
              const inactive = {
                ...old,
                state: 'failed',
                resource: {
                  ...old.resource,
                  desiredState: 'DISABLED',
                  enabled: false,
                },
              };
              delete inactive.report;
              return inactive;
            }),
          ],
          processedDisableReceiptIds:
            previous?.processedDisableReceiptIds ?? [],
        };
        const directory = root(who);
        assertLocalPath(directory);
        mkdirSync(directory, { recursive: true });
        /** @type {[string,string][]} */ const cacheMoves = [];
        for (const download of downloads)
          for (const bytes of [
            download.manifest,
            ...download.artifacts,
            download.revocations,
          ]) {
            lock.check();
            cache(who, bytes, cacheMoves);
          }
        lock.check();
        commitMoves(cacheMoves);
        lock.renew?.();
        const staging = join(directory, 'staging', transactionId);
        mkdirSync(staging, { recursive: true });
        let writtenFiles = 0;
        for (const [path, bytes] of tree(who, value.installations)) {
          if (++writtenFiles % 25 === 0) lock.renew?.();
          const target = join(staging, path);
          assertLocalPath(target);
          mkdirSync(dirname(target), { recursive: true });
          const fd = openSync(target, 'wx', 0o600);
          try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
        lock.renew?.();
        const tx = {
          schemaVersion: 1,
          ...identity(who),
          transactionId,
          writer: 'plugin',
          operation: 'install',
          phase: 'prepared',
          expectedLedgerRevision: value.revision,
          selectionRevision: value.selectionRevision,
          generation: value.generation,
          receiptId: randomUUID(),
          recordedAt: new Date().toISOString(),
        };
        mkdirSync(join(directory, 'transactions'), { recursive: true });
        lock.check();
        durableJson(
          join(directory, 'transactions', transactionId + '.json'),
          requireSchema('UnifiedTransactionFile', tx),
        );
        save(who, value, lock);
        return { transactionId, ledgerRevision: value.revision };
      });
    },
    /** Coordinate identity recovery and activation under one owner-checked lock.
     * No snapshot escapes this scope as an activation permit: readers and byte
     * confirmations still acquire their own lock after any asynchronous work.
     * @param {any} who @param {()=>boolean} currentIdentity */
    coordinate(who, currentIdentity) {
      return locked((lock) => {
        const previous = coordinationLock;
        coordinationLock = lock;
        try {
          if (!currentIdentity()) refuse('common.unauthenticated');
          this.switchIdentity(who);
          return this.finish(who, currentIdentity);
        } finally {
          coordinationLock = previous;
        }
      });
    },
    /** Activation permit is checked under the same host lock, after E has released it.
     * @param {any} who @param {()=>boolean} currentIdentity */
    finish(who, currentIdentity) {
      return locked((lock) => {
        recoverRecordTemps(who, lock);
        recoverIdentity(who, lock);
        cleanup(who, lock);
        const value = ledger(who);
        if (!value) return undefined;
        const files = readdirSync(join(root(who), 'transactions'));
        if (files.length > 8192) refuse('resource.storage_unavailable');
        const pending = files
          .map((f) =>
            record(
              join(root(who), 'transactions', f),
              'UnifiedTransactionFile',
            ),
          )
          .filter(
            (t) =>
              t.operation === 'install' &&
              ['prepared', 'switched'].includes(t.phase) &&
              (t.expectedLedgerRevision === value.revision ||
                (t.phase === 'switched' &&
                  t.expectedLedgerRevision + 1 === value.revision)) &&
              t.selectionRevision === value.selectionRevision &&
              t.generation === value.generation,
          );
        if (pending.length === 0) return value;
        if (pending.length !== 1) refuse('resource.state_conflict');
        const tx = pending[0];
        if (!existsSync(join(guardian, 'state.json'))) return value;
        const state = record(
          join(guardian, 'state.json'),
          'UnifiedGuardianStateFile',
        );
        const g = state.guardian;
        const enabled = value.installations.filter(
          (/** @type {any} */ r) => desiredState(r.resource) === 'ENABLED',
        );
        if (
          !currentIdentity() ||
          state.pendingIsolation ||
          !same(who, g) ||
          (enabled.length && !permitted(who, value, state))
        )
          return value;
        if (enabled.length) {
          const lease = enabled
            .map((/** @type {any} */ row) => row.resource.lease)
            .sort(
              (/** @type {any} */ a, /** @type {any} */ b) =>
                Date.parse(a.expiresAt) - Date.parse(b.expiresAt),
            )[0];
          if (canonicalize(lease) !== canonicalize(g.lease)) return value;
          const water = record(
            join(guardian, 'high-watermarks.json'),
            'UnifiedHighWatermarksFile',
          );
          for (const row of enabled) {
            const r = row.resource;
            const w = water.entries.find(
              (/** @type {any} */ e) =>
                e.tenantId === who.tenantId &&
                e.packageId === r.identity.packageId,
            );
            if (
              !w ||
              w.releaseSequence !== r.releaseSequence ||
              w.versionId !== r.identity.versionId ||
              !w.verifiedDigestAliases.includes(r.identity.manifestDigest)
            )
              refuse('resource.signature_invalid');
          }
        }
        const directory = root(who),
          staging = join(directory, 'staging', tx.transactionId),
          expected = tree(who, value.installations);
        if (tx.phase === 'prepared') {
          if (!existsSync(staging) && existsSync(active)) {
            checkTree(active, expected);
            tx.phase = 'switched';
            lock.check();
            durableJson(
              join(directory, 'transactions', tx.transactionId + '.json'),
              tx,
            );
          }
        }
        if (tx.phase === 'prepared') {
          checkTree(staging, expected);
          assertLocalPath(active);
          mkdirSync(dirname(active), { recursive: true });
          if (statSync(staging).dev !== statSync(dirname(active)).dev)
            refuse('resource.storage_unavailable');
          const backup = join(
            directory,
            'staging',
            previousId(tx.transactionId),
          );
          if (existsSync(active)) {
            if (existsSync(backup)) refuse('resource.state_conflict');
            lock.check();
            commitMoves([[active, backup]]);
          }
          try {
            lock.check();
            commitMoves([[staging, active]]);
          } catch (error) {
            if (existsSync(backup) && !existsSync(active)) {
              try {
                lock.check();
                commitMoves([[backup, active]]);
              } catch {
                /* Keep the original activation error if rollback also fails. */
              }
            }
            throw error;
          }
          tx.phase = 'switched';
          lock.check();
          durableJson(
            join(directory, 'transactions', tx.transactionId + '.json'),
            tx,
          );
        } else checkTree(active, expected);
        /** @type {[string,any][]} */ const receiptsToCommit = [];
        for (const row of value.installations) {
          if (
            row.state === 'failed' &&
            row.resource.identity.kind === 'plugin' &&
            desiredState(row.resource) === 'DISABLED'
          )
            continue;
          if (desiredState(row.resource) === 'ENABLED')
            row.state = 'pending_restart'; // Public host observation, not the permit, decides applied.
          const ref = row.resource,
            path = join(
              directory,
              'receipts',
              ref.identity.packageId,
              ref.identity.versionId + '.json',
            );
          mkdirSync(dirname(path), { recursive: true });
          const receipt = {
            schemaVersion: 1,
            ...identity(who),
            recordType: 'installation',
            writer: 'plugin',
            receiptId: tx.receiptId,
            resource: ref,
            installationRevision: row.installationRevision,
            selectionRevision: value.selectionRevision,
            generation: value.generation,
            recordedAt: new Date().toISOString(),
          };
          lock.check();
          receiptsToCommit.push([
            path,
            requireSchema('UnifiedReceiptFile', receipt),
          ]);
        }
        lock.check();
        durableRecords(receiptsToCommit);
        if (value.revision === tx.expectedLedgerRevision) {
          value.revision++;
          save(who, value, lock);
        }
        lock.check();
        durableJson(
          join(directory, 'transactions', tx.transactionId + '.json'),
          { ...tx, phase: 'committed' },
        );
        collectViews(who, tx, lock);
        return value;
      });
    },
    /** Clear only the old identity's complete owned view; do not grant activation to a new identity.
     * @param {any} next */
    switchIdentity(next) {
      return locked((lock) => {
        const file = join(guardian, 'state.json');
        assertLocalPath(active);
        if (!existsSync(file)) return;
        const state = record(file, 'UnifiedGuardianStateFile'),
          old = identity(state.guardian);
        recoverRecordTemps(old, lock);
        const changing = !next || !same(next, old);
        const pending = recoverIdentity(old, lock, changing);
        if (!changing) return;
        const value = ledger(old);
        if (!existsSync(active)) return;
        if (!value) {
          if (readdirSync(active).length)
            refuse('resource.storage_unavailable');
          return;
        }
        if (!lstatSync(active).isDirectory()) refuse('resource.state_conflict');
        // Preserve the entire owned view, including hand edits, outside discovery. Never delete it here.
        const tx = pending ?? {
          schemaVersion: 1,
          ...old,
          transactionId: randomUUID(),
          writer: 'plugin',
          operation: 'remove',
          phase: 'prepared',
          expectedLedgerRevision: value.revision,
          selectionRevision: value.selectionRevision,
          generation: value.generation,
          receiptId: randomUUID(),
          recordedAt: new Date().toISOString(),
        };
        const txFile = join(
          root(old),
          'transactions',
          tx.transactionId + '.json',
        );
        if (!pending) {
          mkdirSync(dirname(txFile), { recursive: true });
          lock.check();
          durableJson(txFile, requireSchema('UnifiedTransactionFile', tx));
        }
        const backup = join(root(old), 'staging', tx.transactionId);
        mkdirSync(dirname(backup), { recursive: true });
        lock.check();
        commitMoves([[active, backup]]);
        lock.check();
        durableJson(txFile, { ...tx, phase: 'switched' });
        value.installations = value.installations.map(
          (/** @type {any} */ r) => ({ ...r, state: 'disabled' }),
        );
        value.revision++;
        save(old, value, lock);
        lock.check();
        durableJson(txFile, { ...tx, phase: 'committed' });
      });
    },
    /** Lock-free read of the atomically committed ledger for instant UI reads.
     * Never acquires host.lock.d or mutates disk state.
     * @param {any} who */
    readSnapshot(who) {
      return ledger(who);
    },
    /** @param {any} who */ read(who) {
      return locked((lock) => {
        recoverRecordTemps(who, lock);
        recoverIdentity(who, lock);
        cleanup(who, lock);
        return ledger(who);
      });
    },
    /** A guardian permit authorizes these exact cached plugin bytes, outside skill discovery.
     * @param {any} who @param {any} row */
    pluginBundle(who, row) {
      return locked(() => {
        const value = ledger(who);
        const local = value?.installations.find(
          (/** @type {any} */ i) =>
            i.resource.identity.packageId === row.resource.identity.packageId,
        );
        if (
          !local ||
          row.resource.identity.kind !== 'plugin' ||
          canonicalize(local.resource) !== canonicalize(row.resource) ||
          local.installationRevision !== row.installationRevision ||
          local.selectionRevision !== row.selectionRevision ||
          local.generation !== row.generation ||
          !['pending_restart', 'applied'].includes(local.state) ||
          !permitted(
            who,
            value,
            record(join(guardian, 'state.json'), 'UnifiedGuardianStateFile'),
          )
        )
          return undefined;
        const manifest = parseStrictJson(
          cached(who, row.resource.identity.manifestDigest),
        );
        if (manifest.kind !== 'plugin' || manifest.artifacts.length !== 1)
          refuse('resource.state_conflict');
        const bytes = cached(who, manifest.artifacts[0].digest);
        const directory = join(root(who), 'plugin-bundles');
        assertLocalPath(directory);
        mkdirSync(directory, { recursive: true });
        const file = join(
          directory,
          manifest.artifacts[0].digest.slice(7) + '.tgz',
        );
        assertLocalPath(file);
        if (existsSync(file)) {
          if (
            !lstatSync(file).isFile() ||
            lstatSync(file).size !== bytes.length ||
            sha(readFileSync(file)) !== manifest.artifacts[0].digest
          )
            refuse('resource.digest_mismatch');
        } else {
          const fd = openSync(file, 'wx', 0o600);
          try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
        return { manifest, file, bytes };
      });
    },
    /** Every catalog plugin remains catalog-owned even when removed or expired.
     * Read-only exemption lookup never installs or authorizes code.
     * @param {any} who */
    policyNames(who) {
      const names = [];
      const value = ledger(who);
      for (const row of value?.installations ?? []) {
        if (row.resource.identity.kind !== 'plugin') continue;
        const manifest = parseStrictJson(
          cached(who, row.resource.identity.manifestDigest),
        );
        if (
          manifest.kind !== 'plugin' ||
          typeof manifest.plugin?.packageName !== 'string'
        )
          refuse('resource.storage_unavailable');
        names.push(manifest.plugin.packageName);
      }
      return names;
    },
    /** Read only a digest-bound manifest for a removal; expiry never prevents disabling.
     * @param {any} who @param {any} row */
    pluginName(who, row) {
      return locked(() => {
        const manifest = parseStrictJson(
          cached(who, row.resource.identity.manifestDigest),
        );
        if (manifest.kind !== 'plugin') refuse('resource.state_conflict');
        return manifest.plugin.packageName;
      });
    },
    /** Validate actual bytes again after public host observation; a path match alone is insufficient.
     * @param {any} who @param {any} row */
    confirm(who, row) {
      return locked(() => {
        const value = ledger(who);
        if (
          !value ||
          !permitted(
            who,
            value,
            record(join(guardian, 'state.json'), 'UnifiedGuardianStateFile'),
          )
        )
          return undefined;
        const local = value.installations.find(
          (/** @type {any} */ i) =>
            i.resource.identity.packageId === row.resource.identity.packageId,
        );
        if (
          !local ||
          local.installationRevision !== row.installationRevision ||
          local.selectionRevision !== row.selectionRevision ||
          local.generation !== row.generation ||
          desiredState(local.resource) !== desiredState(row.resource) ||
          !['pending_restart', 'applied'].includes(local.state)
        )
          return undefined;
        checkTree(active, tree(who, value.installations));
        const manifest = parseStrictJson(
            cached(who, row.resource.identity.manifestDigest),
          ),
          files = unpackSkill(
            cached(who, manifest.artifacts[0].digest),
            manifest,
          );
        const source = files['SKILL.md']
          .toString('utf8')
          .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
          .trim();
        return { contentDigest: sha(Buffer.from(source)) };
      });
    },
    /** Only successful public observation becomes applied locally; overridden content remains guarded.
     * @param {any} who @param {any} report */
    acknowledge(who, report) {
      return locked((lock) => {
        const value = ledger(who);
        if (!value || report.state !== 'applied') return;
        if (
          !permitted(
            who,
            value,
            record(join(guardian, 'state.json'), 'UnifiedGuardianStateFile'),
          )
        )
          refuse('resource.state_conflict');
        const row = value.installations.find(
          (/** @type {any} */ i) =>
            i.resource.identity.packageId === report.identity.packageId,
        );
        if (
          !row ||
          row.installationRevision !== report.installationRevision ||
          row.selectionRevision !== report.selectionRevision ||
          row.generation !== report.generation
        )
          refuse('common.conflict');
        checkTree(active, tree(who, value.installations));
        row.state = 'applied';
        row.report = report;
        value.revision++;
        save(who, value, lock);
      });
    },
    /** A disabled/removal report needs a matching persisted receipt and an actually cleared view.
     * @param {any} who @param {any} row */
    confirmDisabled(who, row) {
      return locked(() => {
        const value = ledger(who),
          local = value?.installations.find(
            (/** @type {any} */ i) =>
              i.resource.identity.packageId === row.resource.identity.packageId,
          );
        if (
          !local ||
          !['disabled', 'removed'].includes(local.state) ||
          local.installationRevision !== row.installationRevision ||
          local.selectionRevision !== row.selectionRevision ||
          local.generation !== row.generation ||
          desiredState(local.resource) !== desiredState(row.resource)
        )
          return false;
        const ownReceipt = join(
          root(who),
          'receipts',
          row.resource.identity.packageId,
          row.resource.identity.versionId + '.json',
        );
        {
          const cleared = value.processedDisableReceiptIds.some(
            (/** @type {string} */ id) => {
              const path = join(guardian, 'disable-receipts', id + '.json');
              if (!existsSync(path)) return false;
              const r = record(path, 'UnifiedReceiptFile');
              return (
                r.recordType === 'disable' &&
                same(who, r) &&
                r.selectionRevision === row.selectionRevision &&
                r.generation === row.generation
              );
            },
          );
          if (cleared) {
            const expected = tree(who, value.installations);
            if (existsSync(active)) checkTree(active, expected);
            else if (expected.size) return false;
            return true;
          }
        }
        if (!existsSync(ownReceipt)) return false;
        const receipt = record(ownReceipt, 'UnifiedReceiptFile');
        if (
          receipt.recordType !== 'installation' ||
          !same(who, receipt) ||
          receipt.installationRevision !== row.installationRevision ||
          receipt.selectionRevision !== row.selectionRevision ||
          receipt.generation !== row.generation ||
          canonicalize(receipt.resource) !== canonicalize(local.resource)
        )
          return false;
        const expected = tree(who, value.installations);
        if (existsSync(active)) checkTree(active, expected);
        else if (expected.size) return false;
        return true;
      });
    },
  };
}
