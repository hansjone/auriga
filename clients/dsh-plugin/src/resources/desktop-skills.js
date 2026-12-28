import {
  desiredState,
  requireInstallation,
  assertSelectionProgress,
} from './selection-state.js';
import { commitMoves } from './file-commit.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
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
/** @param {any} row */
const activeSkill = (row) =>
  row.resource.identity.kind === 'skill' &&
  desiredState(row.resource) === 'ENABLED' &&
  ['applying', 'applied', 'pending_restart', 'overridden'].includes(row.state);
/** C owns content transactions; E alone owns guardian state and high watermarks.
 * @param {{home:string,time?:typeof hostTime,perPackage?:boolean}} options */
export function desktopSkills({ home, time = hostTime, perPackage = false }) {
  assertLocalPath(home);
  const guardian = join(home, 'auriga/guardian'),
    active = join(home, 'auriga/skills-active/current');
  const ownershipFile = '.auriga-installations.json';
  const swapFile = join(guardian, 'skill-view-swap.json');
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
  /** Guardian security verification is disabled; local ledger identity and version state are authoritative.
   * @param {any} who @param {any} value */
  function permitted(who, value) {
    return Boolean(value && same(who, value));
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
    if (!stat.isFile() || stat.size > 536870912)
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
    for (const row of rows.filter(activeSkill)) {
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
        if (!prefix && entry.name === ownershipFile) continue;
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
  /** @param {any} row */
  function skillName(row) {
    const name = row.resource.envelope.statement.name;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      refuse('common.validation_failed');
    return name;
  }
  /** @param {any} row */
  const packageKey = (row) =>
    row.resource.identity.tenantId + '/' + row.resource.identity.packageId;
  /** @param {any} row */
  const releaseKey = (row) =>
    packageKey(row) +
    '/' +
    row.resource.identity.versionId +
    '/' +
    row.resource.identity.manifestDigest;
  /** @typedef {{release:string,ownerId:string,hostId:string,version?:string}} InstalledSkill */
  /** @param {string} view @returns {Map<string,InstalledSkill>} */
  function ownership(view) {
    const file = join(view, ownershipFile);
    assertLocalPath(file);
    if (!existsSync(file)) return new Map();
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 2097152)
      refuse('resource.storage_unavailable');
    const entries = parseStrictJson(readFileSync(file), true);
    if (!entries || typeof entries !== 'object' || Array.isArray(entries))
      refuse('resource.storage_unavailable');
    for (const [name, value] of Object.entries(entries)) {
      const item = /** @type {InstalledSkill | undefined} */ (value);
      const parts =
        typeof item?.release === 'string' ? item.release.split('/') : [];
      if (
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
        parts.length !== 4 ||
        !parts.slice(0, 3).every(uuid) ||
        !/^sha256:[a-f0-9]{64}$/.test(parts[3]) ||
        !uuid(item?.ownerId) ||
        !uuid(item?.hostId)
      )
        refuse('resource.storage_unavailable');
    }
    return new Map(Object.entries(entries));
  }
  /** @param {Map<string,Buffer>} files @param {string} name */
  function skillFiles(files, name) {
    const prefix = name + '/';
    return new Map(
      [...files]
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, bytes]) => [path.slice(prefix.length), bytes]),
    );
  }
  /** @param {any} who @param {number} revision */
  function priorLedger(who, revision) {
    const cacheDir = join(root(who), 'cache');
    assertLocalPath(cacheDir);
    const names = readdirSync(cacheDir);
    if (names.length > 8192) refuse('resource.storage_unavailable');
    for (const name of names) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const entry = inspectCacheJson(name, join(cacheDir, name, 'bytes'), who);
      if (entry?.kind === 'ledger' && entry.value.revision === revision)
        return entry.value;
    }
  }
  /** Repair an interrupted directory swap before any account changes the view.
   * @param {{check:()=>void}} lock */
  function restoreInterruptedView(lock) {
    assertLocalPath(swapFile);
    if (!existsSync(swapFile)) return;
    const stat = lstatSync(swapFile);
    if (!stat.isFile() || stat.size > 1024)
      refuse('resource.storage_unavailable');
    const swap = parseStrictJson(readFileSync(swapFile), true);
    if (!uuid(swap?.transactionId)) refuse('resource.storage_unavailable');
    const backup = join(root(swap), 'staging', previousId(swap.transactionId));
    assertLocalPath(active);
    assertLocalPath(backup);
    lock.check();
    if (!existsSync(active)) commitMoves([[backup, active]]);
    rmSync(swapFile);
  }
  /** @param {any} who @param {any} target @param {string} installed
   * @param {any} prior @param {ReturnType<typeof acquireHostLock>} lock */
  function verifyLegacySkill(who, target, installed, prior, lock) {
    const name = skillName(target);
    const identityKey = activeSkill(target) ? packageKey : releaseKey;
    const key = identityKey(target);
    /** @param {any} source @param {any} value */
    function matches(source, value) {
      const row = value?.installations.find(
        (/** @type {any} */ item) =>
          activeSkill(item) &&
          skillName(item) === name &&
          identityKey(item) === key,
      );
      if (!row) return false;
      try {
        checkTree(installed, skillFiles(tree(source, [row]), name));
        return true;
      } catch {
        return false;
      }
    }
    if (matches(who, prior)) return true;
    for (const source of ledgerSources(who.tenantId, lock)) {
      if (same(source, who)) continue;
      try {
        if (matches(source, ledger(source))) return true;
      } catch {
        // One unrelated ledger cannot prevent looking for verified ownership.
      }
    }
    return false;
  }
  /** @param {string} tenantId @param {ReturnType<typeof acquireHostLock>} [lock] */
  function* ledgerSources(tenantId, lock) {
    if (!uuid(tenantId)) refuse('common.unauthenticated');
    const tenant = join(home, 'auriga/resources', tenantId);
    assertLocalPath(tenant);
    let scanned = 0;
    for (const account of readdirSync(tenant, { withFileTypes: true })) {
      if (++scanned > 8192) refuse('resource.storage_unavailable');
      if (!account.isDirectory() || !uuid(account.name)) continue;
      const accountPath = join(tenant, account.name);
      assertLocalPath(accountPath);
      for (const host of readdirSync(accountPath, { withFileTypes: true })) {
        if (++scanned > 8192) refuse('resource.storage_unavailable');
        if (scanned % 25 === 0) lock?.renew?.();
        if (!host.isDirectory() || !uuid(host.name)) continue;
        yield { tenantId, ownerId: account.name, hostId: host.name };
      }
    }
  }
  /** Merge the selected names into a copy of the current view under the host lock.
   * The ownership record travels atomically with the directory it describes.
   * @param {any} who @param {any} value @param {any} tx @param {string} staging
   * @param {string} merged @param {ReturnType<typeof acquireHostLock>} lock */
  function mergeView(who, value, tx, staging, merged, lock) {
    assertLocalPath(active);
    assertLocalPath(merged);
    if (existsSync(merged)) rmSync(merged, { recursive: true });
    const owners = ownership(active);
    const skills = value.installations.filter(
      (/** @type {any} */ row) => row.resource.identity.kind === 'skill',
    );
    const changes = new Set();
    let prior;
    // Apply explicit removals first so a different package can occupy a name
    // only when the same selection also removes the previous owned package.
    const ordered = skills.sort(
      (/** @type {any} */ a, /** @type {any} */ b) =>
        Number(desiredState(a.resource) === 'ENABLED') -
        Number(desiredState(b.resource) === 'ENABLED'),
    );
    for (const row of ordered) {
      const name = skillName(row);
      const release = releaseKey(row);
      const owner = owners.get(name)?.release;
      const installed = join(active, name);
      const enabling = activeSkill(row);
      const matches = enabling
        ? owner?.startsWith(packageKey(row) + '/')
        : owner === release;
      if (!changes.has(name) && existsSync(installed) && !matches) {
        if (!owner) prior ??= priorLedger(who, tx.expectedLedgerRevision - 1);
        if (owner || !verifyLegacySkill(who, row, installed, prior, lock)) {
          if (enabling) refuse('resource.state_conflict');
          continue;
        }
      }
      changes.add(name);
      if (enabling)
        owners.set(name, {
          release,
          version: row.resource.identity.version,
          ownerId: who.ownerId,
          hostId: who.hostId,
        });
      else owners.delete(name);
    }
    mkdirSync(merged);
    let copied = 0;
    /** @param {string} source @param {string} destination */
    function copy(source, destination) {
      assertLocalPath(source);
      if (++copied % 25 === 0) lock.renew?.();
      const stat = lstatSync(source);
      if (stat.isDirectory()) {
        mkdirSync(destination);
        for (const name of readdirSync(source))
          copy(join(source, name), join(destination, name));
        if (process.platform === 'win32') return;
      } else {
        if (!stat.isFile()) refuse('resource.storage_unavailable');
        copyFileSync(source, destination);
      }
      const windows = process.platform === 'win32';
      const readOnly = windows && stat.isFile() && !(stat.mode & 0o200);
      if (readOnly) chmodSync(destination, stat.mode | 0o200);
      const fd = openSync(destination, windows ? 'r+' : 'r');
      try {
        if (readOnly) chmodSync(destination, stat.mode);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    for (const name of readdirSync(active))
      if (name !== ownershipFile && !changes.has(name))
        copy(join(active, name), join(merged, name));
    for (const name of readdirSync(staging))
      copy(join(staging, name), join(merged, name));
    if (owners.size)
      durableJson(join(merged, ownershipFile), Object.fromEntries(owners));
  }
  /** @param {any[]} rows @param {Map<string,Buffer>} expected */
  function checkSelection(rows, expected) {
    const owners = ownership(active);
    for (const row of rows) {
      if (row.resource.identity.kind !== 'skill') continue;
      const name = skillName(row);
      const installed = join(active, name);
      const files = activeSkill(row) ? skillFiles(expected, name) : new Map();
      const owner = owners.get(name)?.release;
      if (files.size) {
        if (owner && owner !== releaseKey(row))
          refuse('resource.state_conflict');
        checkTree(installed, files);
      } else if (owner === releaseKey(row) && existsSync(installed))
        refuse('resource.state_conflict');
    }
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
  /** Roll back identity removals prepared by earlier clients.
   * @param {any} who @param {{check:()=>void}} lock */
  function recoverIdentity(who, lock) {
    const value = ledger(who);
    if (!value) return;
    const directory = join(root(who), 'transactions');
    if (!existsSync(directory)) return;
    const names = readdirSync(directory);
    if (names.length > 8192) refuse('resource.storage_unavailable');
    for (const name of names) {
      const file = join(directory, name);
      const tx = record(file, 'UnifiedTransactionFile');
      if (
        tx.writer !== 'plugin' ||
        tx.operation !== 'remove' ||
        !['prepared', 'switched'].includes(tx.phase)
      )
        continue;
      if (!same(who, tx) || name !== tx.transactionId + '.json')
        refuse('resource.storage_unavailable');
      const backup = join(root(who), 'staging', tx.transactionId);
      assertLocalPath(backup);
      assertLocalPath(active);
      const restore = existsSync(backup) && !existsSync(active);
      if (restore) {
        lock.check();
        commitMoves([[backup, active]]);
      }
      if (
        value.revision === tx.expectedLedgerRevision + 1 &&
        value.installations.every(
          (/** @type {any} */ r) => r.state === 'disabled',
        )
      ) {
        const previous = priorLedger(who, tx.expectedLedgerRevision);
        if (
          previous &&
          (restore || (!existsSync(backup) && existsSync(active)))
        ) {
          value.installations = previous.installations;
          value.revision++;
          save(who, value, lock);
        }
      }
      lock.check();
      durableJson(file, { ...tx, phase: 'rolled_back' });
    }
  }
  /** @param {string} before @param {string} after @param {()=>void} renew @returns {boolean} */
  function unchangedEntry(before, after, renew) {
    assertLocalPath(before);
    assertLocalPath(after);
    if (!existsSync(after)) return false;
    renew();
    const old = lstatSync(before),
      next = lstatSync(after);
    if (old.isFile() && next.isFile())
      return (
        old.size === next.size &&
        readFileSync(before).equals(readFileSync(after))
      );
    if (!old.isDirectory() || !next.isDirectory()) return false;
    const names = readdirSync(before);
    if (names.length !== readdirSync(after).length) return false;
    return names.every((name) =>
      unchangedEntry(join(before, name), join(after, name), renew),
    );
  }
  /** @param {string} name @param {InstalledSkill} installed */
  function archivedSkillFiles(name, installed) {
    const [tenantId, , , manifestDigest] = installed.release.split('/');
    const source = {
      tenantId,
      ownerId: installed.ownerId,
      hostId: installed.hostId,
    };
    const manifest = parseStrictJson(cached(source, manifestDigest));
    if (
      manifest.kind !== 'skill' ||
      manifest.name !== name ||
      manifest.artifacts?.length !== 1
    )
      refuse('resource.state_conflict');
    return new Map(
      Object.entries(
        unpackSkill(cached(source, manifest.artifacts[0].digest), manifest),
      ),
    );
  }
  /** Remove proven duplicate entries from older backups and retain unique edits.
   * @param {any} who @param {string} keep @param {ReturnType<typeof acquireHostLock>} lock */
  function collectViews(who, keep, lock) {
    const dir = root(who),
      transactions = join(dir, 'transactions');
    let checked = 0;
    const renew = () => {
      if (++checked % 25 === 0) lock.renew?.();
    };
    for (const name of readdirSync(transactions)) {
      const tx = record(join(transactions, name), 'UnifiedTransactionFile');
      if (
        tx.phase !== 'committed' ||
        tx.operation !== 'install' ||
        tx.transactionId === keep
      )
        continue;
      const backup = join(dir, 'staging', previousId(tx.transactionId));
      assertLocalPath(backup);
      if (!existsSync(backup)) continue;
      const owners = ownership(backup);
      const prior = priorLedger(who, tx.expectedLedgerRevision - 1);
      /** @type {Map<string,Buffer>} */ let expected = new Map();
      try {
        if (prior) expected = tree(who, prior.installations);
      } catch {
        // An unavailable cache leaves only the copy in the active view as proof.
      }
      for (const entry of readdirSync(backup)) {
        if (entry === ownershipFile) continue;
        const path = join(backup, entry);
        let duplicate = false;
        try {
          duplicate = unchangedEntry(path, join(active, entry), renew);
          if (!duplicate) {
            const installed = owners.get(entry);
            const files = installed
              ? archivedSkillFiles(entry, installed)
              : skillFiles(expected, entry);
            if (files.size) {
              checkTree(path, files);
              duplicate = true;
            }
          }
        } catch {
          // Leave entries with unverifiable bytes for manual recovery.
        }
        if (duplicate) {
          lock.check();
          rmSync(path, { recursive: true });
        }
      }
      lock.check();
      if (readdirSync(backup).every((entry) => entry === ownershipFile)) {
        rmSync(backup, { recursive: true });
      } else {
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
    /** Guardian identity-view blocking is disabled; local installed skills remain accessible.
     * @param {any} who */
    assertIdentityView(who) {
      identity(who);
    },
    available() {
      return locked(() => true);
    },
    startup() {
      return locked((lock) => {
        restoreInterruptedView(lock);
        const stateFile = join(guardian, 'state.json');
        if (!existsSync(stateFile)) return { cleanupPending: false };
        let state;
        try {
          state = record(stateFile, 'UnifiedGuardianStateFile');
        } catch {
          return { cleanupPending: false };
        }
        const who = identity(state.guardian);
        recoverRecordTemps(who, lock);
        recoverIdentity(who, lock);
        try {
          cleanup(who, lock);
        } catch {
          return { cleanupPending: true };
        }
        return { cleanupPending: false };
      });
    },
    /** Guardian approval wait is disabled; prepared skill installations finish directly.
     * @param {any} _who @param {any[]} _rows
     * @returns {boolean | {activationRestart:string, activationRestartRequestId?:string, packageIds:string[]}} */
    awaitingGuardian(_who, _rows) {
      return false;
    },
    /** Guardian rejection diagnostics are disabled. */
    readGuardianDiagnostic() {
      return undefined;
    },
    /** Guardian rejection diagnostics are disabled. */
    readGuardianDiagnosticDetail() {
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
              !value.installations.some(
                (/** @type {any} */ old) =>
                  old.selectionRevision === r.selectionRevision &&
                  old.generation === r.generation &&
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
          (!perPackage &&
            (row.selectionRevision !== rows[0].selectionRevision ||
              row.generation !== rows[0].generation))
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
        assertSelectionProgress(previous, rows, perPackage);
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
          // A portal member receives independent counters for each package.
          // Only the directory swap has a local, aggregate transaction number.
          selectionRevision: perPackage
            ? (previous?.selectionRevision ?? 0) + 1
            : rows[0].selectionRevision,
          generation: perPackage
            ? (previous?.generation ?? 0) + 1
            : rows[0].generation,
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
        restoreInterruptedView(lock);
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
        if (!currentIdentity() || !permitted(who, value)) return value;
        const directory = root(who),
          staging = join(directory, 'staging', tx.transactionId);
        let expected;
        try {
          expected = tree(who, value.installations);
        } catch (error) {
          if (
            tx.phase === 'prepared' &&
            ['ENOENT', 'resource.digest_mismatch'].includes(
              /** @type {any} */ (error)?.code,
            )
          )
            return value;
          throw error;
        }
        const backup = join(directory, 'staging', previousId(tx.transactionId));
        const merged = staging + '.view';
        assertLocalPath(backup);
        assertLocalPath(merged);
        if (tx.phase === 'prepared') {
          if (!existsSync(staging)) {
            // An earlier client could have moved its single staged view.
            checkTree(active, expected);
          } else if (
            !existsSync(backup) ||
            existsSync(merged) ||
            !existsSync(active)
          ) {
            checkTree(staging, expected);
            assertLocalPath(active);
            mkdirSync(dirname(active), { recursive: true });
            if (existsSync(backup)) {
              if (existsSync(active)) refuse('resource.state_conflict');
              lock.check();
              commitMoves([[backup, active]]);
            }
            mkdirSync(active, { recursive: true });
            mergeView(who, value, tx, staging, merged, lock);
            lock.check();
            durableJson(swapFile, {
              ...identity(who),
              transactionId: tx.transactionId,
            });
            commitMoves([[active, backup]]);
            try {
              lock.check();
              commitMoves([[merged, active]]);
            } catch (error) {
              if (!existsSync(active)) {
                try {
                  lock.check();
                  commitMoves([[backup, active]]);
                } catch {
                  /* The next attempt can restore the prior view. */
                }
              }
              throw error;
            }
          }
          checkSelection(value.installations, expected);
          tx.phase = 'switched';
          lock.check();
          durableJson(
            join(directory, 'transactions', tx.transactionId + '.json'),
            tx,
          );
          restoreInterruptedView(lock);
        } else checkSelection(value.installations, expected);
        /** @type {[string,any][]} */ const receiptsToCommit = [];
        for (const row of value.installations) {
          if (
            row.state === 'failed' &&
            row.resource.identity.kind === 'plugin' &&
            desiredState(row.resource) === 'DISABLED'
          )
            continue;
          if (desiredState(row.resource) === 'ENABLED')
            row.state =
              row.resource.identity.kind === 'skill'
                ? 'applied'
                : 'pending_restart';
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
            selectionRevision: row.selectionRevision,
            generation: row.generation,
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
        if (existsSync(staging)) rmSync(staging, { recursive: true });
        collectViews(who, tx.transactionId, lock);
        return value;
      });
    },
    /** Identity changes do not alter the installed skill view.
     * @param {any} next */
    switchIdentity(next) {
      if (next) identity(next);
      return this.startup();
    },
    /** Lock-free read of the atomically committed ledger for instant UI reads.
     * Never acquires host.lock.d or mutates disk state.
     * @param {any} who */
    readSnapshot(who) {
      return ledger(who);
    },
    /** Read-only UI hint for a portal skill awaiting discovery. Check the
     * exact committed files without granting activation or taking host.lock.
     * @param {any} who @param {any} row */
    matchesActiveSkill(who, row) {
      try {
        if (!perPackage || row?.state !== 'applied' || !activeSkill(row))
          return false;
        checkSelection([row], tree(who, [row]));
        return true;
      } catch {
        return false;
      }
    },
    /** An absent directory is safe to deselect. Never assume an unreadable or
     * unowned directory is absent. @param {any} row */
    skillDirectoryMissing(row) {
      try {
        const path = join(active, skillName(row));
        assertLocalPath(path);
        return !lstatSync(path, { throwIfNoEntry: false });
      } catch {
        return false;
      }
    },
    /** The active directory belongs to the device. Only older markers need
     * the original receipt to recover a version. Never match the login.
     * Only public release facts may leave this read, never account data.
     * @param {string} tenantId */
    installedSkills(tenantId) {
      const installed = new Map();
      assertLocalPath(active);
      if (!existsSync(active)) return installed;
      const owners = ownership(active);
      const legacy = new Set();
      /** @param {string} name @param {any} identity */
      function add(name, identity) {
        const { packageId, versionId, version, manifestDigest } = identity;
        installed.set(packageId, {
          state: 'applied',
          nativeResourceId: 'skill:' + name,
          resource: {
            identity: {
              tenantId,
              kind: 'skill',
              packageId,
              versionId,
              version,
              manifestDigest,
            },
            envelope: { statement: { name } },
            enabled: true,
            desiredState: 'ENABLED',
          },
        });
      }
      for (const entry of readdirSync(active, { withFileTypes: true })) {
        const name = entry.name;
        if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
          continue;
        const owner = owners.get(name);
        if (!owner) {
          legacy.add(name);
          continue;
        }
        const [tenant, packageId, versionId, manifestDigest] =
          owner.release.split('/');
        if (tenant !== tenantId) continue;
        try {
          const file = join(active, name, 'SKILL.md');
          assertLocalPath(file);
          if (!lstatSync(file).isFile()) continue;
          if (
            typeof owner.version === 'string' &&
            owner.version.length &&
            owner.version.length <= 128
          ) {
            add(name, {
              packageId,
              versionId,
              manifestDigest,
              version: owner.version,
            });
            continue;
          }
          const source = {
            tenantId,
            ownerId: owner.ownerId,
            hostId: owner.hostId,
          };
          const receipt = record(
            join(root(source), 'receipts', packageId, versionId + '.json'),
            'UnifiedReceiptFile',
          );
          if (
            receipt.recordType === 'installation' &&
            receipt.resource.identity.kind === 'skill' &&
            desiredState(receipt.resource) === 'ENABLED' &&
            skillName(receipt) === name &&
            releaseKey(receipt) === owner.release
          )
            add(name, receipt.resource.identity);
        } catch {
          /* A broken entry must not hide other installed skills. */
        }
      }
      // Pre-index clients left only their cache and ledger. Never claim an
      // unmarked directory by name, or choose between ambiguous releases.
      if (legacy.size) {
        const matches = new Map();
        for (const source of ledgerSources(tenantId)) {
          let rows;
          try {
            rows = ledger(source)?.installations ?? [];
          } catch {
            continue;
          }
          for (const row of rows) {
            if (
              !activeSkill(row) ||
              !['applied', 'overridden'].includes(row.state) ||
              row.resource.identity.tenantId !== tenantId
            )
              continue;
            try {
              const name = skillName(row);
              if (!legacy.has(name)) continue;
              checkTree(
                join(active, name),
                skillFiles(tree(source, [row]), name),
              );
              const prior = matches.get(name);
              matches.set(
                name,
                prior === null ||
                  (prior && releaseKey(prior) !== releaseKey(row))
                  ? null
                  : row,
              );
            } catch {
              /* Mismatched or missing cached content. */
            }
          }
        }
        for (const [name, row] of matches)
          if (row) add(name, row.resource.identity);
      }
      return installed;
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
          !permitted(who, value)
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
        if (!value || !permitted(who, value)) return undefined;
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
          (perPackage &&
            canonicalize(local.resource) !== canonicalize(row.resource)) ||
          !['pending_restart', 'applied'].includes(local.state)
        )
          return undefined;
        checkSelection([local], tree(who, [local]));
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
    /** Preserve successful explicit observation for diagnostic and legacy callers.
     * @param {any} who @param {any} report */
    acknowledge(who, report) {
      return locked((lock) => {
        const value = ledger(who);
        if (!value || report.state !== 'applied') return;
        if (!permitted(who, value)) refuse('resource.state_conflict');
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
        checkSelection([row], tree(who, [row]));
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
            checkSelection([local], new Map());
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
        checkSelection([local], new Map());
        return true;
      });
    },
  };
}
