import * as nodeFs from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CODES, HostSeamError } from './errors.js';
import { diagnosticReason } from '../diagnostics.js';

const MAIN = 'ledger.json';
const TMP = 'ledger.json.tmp';
const LOCK = 'ledger.lock';
/** Paths locked by this process: same-process double open is a conflict too. */
const heldInProcess = new Set();
// Test-only crash simulation identifies an abandoned owner by exact token.
const abandoned = new Set();

/**
 * @typedef {{
 *   load(): Promise<unknown>,
 *   loadHistory?(ref:string):Promise<string>,
 *   commit(state: unknown, archive?:import('./history.js').Archive): Promise<void>,
 *   close(): Promise<void>,
 *   abandon?(): void,
 * }} LedgerStoreHandle
 *
 * @typedef {'write_tmp'|'sync_tmp'|'rename'|'sync_dir'} CommitStep
 */

/** @param {unknown} error */
function errno(error) {
  return /** @type {{ code?: unknown }} */ (error)?.code;
}

/** @param {number} pid */
function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errno(error) === 'EPERM';
  }
}

/**
 * File-backed ledger: single-writer lock file, whole-snapshot atomic replace
 * (write tmp → fsync → rename → fsync dir). A crash leaves either the previous
 * or the new snapshot, never a mix. A stale lock is reclaimed only when its
 * recorded pid is not alive on this machine (PID reuse would fail closed).
 *
 * @param {{
 *   dir: string,
 *   fs?: typeof nodeFs,
 *   isAlive?: (pid: number) => boolean,
 *   beforeStep?: (step: CommitStep) => Promise<void>|void,
 *   platform?: string,
 * }} options
 */
export function createFileLedgerStore({
  dir,
  fs = nodeFs,
  isAlive = defaultIsAlive,
  beforeStep = () => {},
  platform = process.platform,
}) {
  const mainPath = join(dir, MAIN);
  const tmpPath = join(dir, TMP);
  const lockPath = join(dir, LOCK);

  const locked = () =>
    diagnosticReason(
      new HostSeamError(CODES.ledgerUnavailable, 'ledger locked'),
      'ledger_locked',
    );
  // Never treat a partially written or unreadable lock as a dead owner.
  async function acquire(/** @type {string} */ token) {
    // Publish an already synced owner record with exclusive create semantics.
    const candidate = lockPath + '.' + token;
    const out = await fs.open(candidate, 'wx', 0o600);
    try {
      try {
        await out.writeFile(
          JSON.stringify({ pid: process.pid, token }),
          'utf8',
        );
        await out.sync();
      } finally {
        await out.close();
      }
      try {
        await fs.link(candidate, lockPath);
        return;
      } catch (error) {
        if (errno(error) !== 'EEXIST') throw error;
      }
      let raw, holder;
      try {
        raw = await fs.readFile(lockPath, 'utf8');
        holder = JSON.parse(raw);
      } catch {
        throw locked();
      }
      if (
        !Number.isSafeInteger(holder?.pid) ||
        holder.pid <= 0 ||
        typeof holder.token !== 'string' ||
        !holder.token ||
        (isAlive(holder.pid) && !abandoned.has(holder.token))
      )
        throw locked();
      // Claim a slot specific to this exact stale owner. A crashed reclaimer
      // leaves its slot in place. Contenders skip only dead slots and compete
      // atomically for the next one. Never unlink a guard to take ownership.
      const prefix =
        lockPath +
        '.reclaim.' +
        createHash('sha256').update(raw).digest('hex') +
        '.';
      let index = 0;
      for (; ; index++) {
        try {
          await fs.link(candidate, prefix + index);
          break;
        } catch (error) {
          if (errno(error) !== 'EEXIST') throw error;
        }
        let previous;
        try {
          previous = JSON.parse(await fs.readFile(prefix + index, 'utf8'));
        } catch {
          throw locked();
        }
        if (
          !Number.isSafeInteger(previous?.pid) ||
          previous.pid <= 0 ||
          isAlive(previous.pid)
        )
          throw locked();
      }
      let removed = false;
      try {
        if (
          (await fs.readFile(lockPath, 'utf8')) !== raw ||
          (isAlive(holder.pid) && !abandoned.has(holder.token))
        )
          throw locked();
        await fs.rm(lockPath);
        removed = true;
        abandoned.delete(holder.token);
        try {
          await fs.link(candidate, lockPath);
        } catch (error) {
          if (errno(error) === 'EEXIST') throw locked();
          throw error;
        }
      } finally {
        // Only after unlinking this generation may we retire its dead slots.
        await fs.rm(prefix + index, { force: true });
        if (removed)
          while (index > 0) await fs.rm(prefix + --index, { force: true });
      }
    } finally {
      await fs.rm(candidate, { force: true });
    }
  }

  async function release(/** @type {string} */ token) {
    try {
      const holder = JSON.parse(await fs.readFile(lockPath, 'utf8'));
      if (holder?.token === token) await fs.rm(lockPath, { force: true });
    } catch {
      // Missing or unreadable locks do not authorize removing a replacement.
    } finally {
      heldInProcess.delete(lockPath);
    }
  }

  return {
    /** @returns {Promise<LedgerStoreHandle>} */
    async open() {
      await fs.mkdir(dir, { recursive: true });
      if (heldInProcess.has(lockPath)) throw locked();
      const token = randomBytes(16).toString('hex');
      heldInProcess.add(lockPath);
      try {
        await acquire(token);
        await fs.rm(tmpPath, { force: true });
      } catch (error) {
        await release(token);
        throw error;
      }
      let closed = false;

      async function syncDir() {
        await beforeStep('sync_dir');
        // Windows cannot open a directory for fsync; NTFS rename is
        // metadata-journaled. POSIX needs the directory entry synced.
        if (platform === 'win32') return;
        const handle = await fs.open(dir, 'r');
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
      }

      const path = (/** @type {string} */ ref) => {
        if (!/^[a-f0-9]{64}$/.test(ref))
          throw new HostSeamError(CODES.ledgerUnavailable);
        return join(dir, 'history-' + ref + '.json');
      };
      /** @param {string} data @param {string} destination */
      async function write(data, destination) {
        await beforeStep('write_tmp');
        const handle = await fs.open(tmpPath, 'wx', 0o600);
        try {
          await handle.writeFile(data, 'utf8');
          await beforeStep('sync_tmp');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await beforeStep('rename');
        // Windows readers/scanners can briefly deny replacement. Retry only
        // this atomic rename of the already synced bytes; never delete the
        // destination or rewrite from an uncertain in-memory snapshot.
        for (let attempt = 0; ; attempt++) {
          try {
            await fs.rename(tmpPath, destination);
            break;
          } catch (error) {
            const failure = errno(error);
            if (
              platform !== 'win32' ||
              typeof failure !== 'string' ||
              !['EPERM', 'EACCES', 'EBUSY'].includes(failure) ||
              attempt === 4
            )
              throw error;
            await delay(10 * 2 ** attempt);
          }
        }
        await syncDir();
      }
      return {
        async loadHistory(ref) {
          if (closed) throw new HostSeamError(CODES.ledgerUnavailable);
          return fs.readFile(path(ref), 'utf8');
        },
        async load() {
          if (closed) throw new HostSeamError(CODES.ledgerUnavailable);
          let raw;
          try {
            raw = await fs.readFile(mainPath, 'utf8');
          } catch (error) {
            if (errno(error) === 'ENOENT') return undefined;
            throw new HostSeamError(
              CODES.ledgerUnavailable,
              'ledger unreadable',
            );
          }
          try {
            return JSON.parse(raw);
          } catch {
            throw new HostSeamError(CODES.ledgerUnavailable, 'ledger corrupt');
          }
        },
        /** @param {unknown} state @param {import('./history.js').Archive} [archive] */
        async commit(state, archive) {
          if (closed) throw new HostSeamError(CODES.ledgerUnavailable);
          const data = JSON.stringify(
            archive
              ? {
                  version: 4,
                  refs: archive.refs,
                  refsDigest: archive.refsDigest,
                  state,
                }
              : state,
          );
          if (archive)
            for (const [ref, bytes] of archive.files)
              await write(bytes, path(ref));
          await write(data, mainPath);
        },
        async close() {
          if (closed) return;
          closed = true;
          await release(token);
        },
        /** Simulated process death for tests: drop the handle, keep the lock
         * file on disk exactly as a killed process would. */
        abandon() {
          if (closed) return;
          abandoned.add(token);
          closed = true;
          heldInProcess.delete(lockPath);
        },
      };
    },
  };
}

/**
 * Memory-backed store for fixtures. Only committed snapshots survive
 * `crash()`; the lock models one live writer.
 * @param {{ beforeCommit?: (state: unknown) => Promise<void>|void }} [options]
 */
export function createMemoryLedgerStore({ beforeCommit = () => {} } = {}) {
  /** @type {string|undefined} */
  let persisted;
  const blocks = /** @type {Map<string,string>} */ (new Map());
  let locked = false;
  let generation = 0;
  return {
    async open() {
      if (locked)
        throw new HostSeamError(CODES.ledgerUnavailable, 'ledger locked');
      locked = true;
      const mine = ++generation;
      const live = () => locked && generation === mine;
      return {
        async loadHistory(/** @type {string} */ ref) {
          const data = blocks.get(ref);
          if (!live() || !data)
            throw new HostSeamError(CODES.ledgerUnavailable);
          return data;
        },
        async load() {
          if (!live()) throw new HostSeamError(CODES.ledgerUnavailable);
          return persisted === undefined ? undefined : JSON.parse(persisted);
        },
        /** @param {unknown} state @param {import('./history.js').Archive} [archive] */
        async commit(state, archive) {
          if (!live()) throw new HostSeamError(CODES.ledgerUnavailable);
          if (archive)
            for (const [ref, data] of archive.files) blocks.set(ref, data);
          await beforeCommit(state);
          if (!live()) throw new HostSeamError(CODES.ledgerUnavailable);
          persisted = JSON.stringify(
            archive
              ? {
                  version: 4,
                  refs: archive.refs,
                  refsDigest: archive.refsDigest,
                  state,
                }
              : state,
          );
        },
        async close() {
          if (live()) locked = false;
        },
        abandon() {
          if (live()) locked = false;
        },
      };
    },
    /** Process death: the live handle stops working, disk state stays. */
    crash() {
      locked = false;
      generation++;
    },
    snapshot() {
      return persisted === undefined ? undefined : JSON.parse(persisted);
    },
    /** Replace disk contents (rollback / clone experiments). @param {unknown} state */
    restore(state) {
      persisted = state === undefined ? undefined : JSON.stringify(state);
    },
  };
}
