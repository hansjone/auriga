import { commitMoves } from './file-commit.js';
import { uptime } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  statfsSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { parseStrictJson } from './json.js';
import { requireSchema } from './schema.js';

const processStartedAt = new Date(
  Date.now() - process.uptime() * 1000,
).toISOString();
let cachedBootId = '';
const checkedDrives = new Set();

/** Resolve the launcher-bundled Win32 helper when running under Auriga Desktop.
 * Uses the same trusted AURIGA_DESKTOP_RUNTIME ancestry rules as trust.js.
 * @param {string|undefined} [runtime] */
function packagedWinHelper(runtime = process.env.AURIGA_DESKTOP_RUNTIME) {
  if (
    process.platform !== 'win32' ||
    !runtime ||
    !isAbsolute(runtime) ||
    basename(runtime) !== 'update.mjs' ||
    basename(dirname(runtime)) !== 'runtime' ||
    basename(dirname(dirname(runtime))) !== 'auriga'
  )
    return undefined;
  const candidate = join(dirname(runtime), 'auriga-win-helper.exe');
  try {
    const info = lstatSync(candidate);
    if (!info.isFile() || info.isSymbolicLink()) return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}

/** @param {string[]} args */
function execPackagedWinHelper(args) {
  const helper = packagedWinHelper();
  if (!helper) return undefined;
  try {
    return execFileSync(helper, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return undefined;
  }
}

/** Only the directly supervised DSH process inherits the launcher's sample.
 * @param {NodeJS.ProcessEnv} env @param {number} parentPid @param {boolean} ipc */
export function desktopHostBootId(env, parentPid, ipc) {
  const id = env.AURIGA_DESKTOP_HOST_BOOT_ID;
  return ipc &&
    env.AURIGA_DESKTOP_AUTH_OWNER_PID === String(parentPid) &&
    id &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(id) &&
    Number.isFinite(Date.parse(id))
    ? id
    : undefined;
}

// Both values are host boot scoped, never Node's process-relative performance.now().
export function hostTime() {
  const bootId =
    cachedBootId ||
    (process.platform === 'linux'
      ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
      : process.platform === 'win32'
        ? (desktopHostBootId(
            process.env,
            process.ppid,
            typeof process.send === 'function',
          ) ??
          execPackagedWinHelper(['boot-id']) ??
          execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')",
            ],
            { encoding: 'utf8', windowsHide: true, timeout: 10000 },
          ).trim())
        : '');
  if (!bootId) throw new Error('unsupported host boot clock');
  cachedBootId = bootId;
  return { bootId, monotonicMillis: Math.floor(uptime() * 1000) };
}

/** Same encoding as E's trustedClockTime: UUID Linux boot identity, Windows SHA-256 prefix.
 * The raw host-lock identity remains untouched.
 * @param {string} raw */
export function clockBootId(raw) {
  if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw)) return raw;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z$/.test(raw))
    throw new Error('unverifiable boot identity');
  const h = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return (
    h.slice(0, 8) +
    '-' +
    h.slice(8, 12) +
    '-' +
    h.slice(12, 16) +
    '-' +
    h.slice(16, 20) +
    '-' +
    h.slice(20)
  );
}

/** @param {string} path */
function isNetworkPath(path) {
  if (typeof path !== 'string') return false;
  if (/^\\\\\?\\UNC\\/i.test(path)) return true;
  if (/^\\\\\?\\/.test(path)) return false;
  return path.startsWith('\\\\') || path.startsWith('//');
}

/** @param {string} path */
function windowsReparsePoint(path) {
  const helperOut = execPackagedWinHelper(['ntfs-check', path]);
  if (helperOut !== undefined) {
    const data = parseStrictJson(Buffer.from(helperOut));
    if (!data?.reparse) return false;
    if (data.reparsePath)
      return (
        resolve(data.reparsePath).toLowerCase() === resolve(path).toLowerCase()
      );
    return true;
  }
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $p=$env:AURIGA_GUARDIAN_PATH; if (-not $p) { throw 'missing path' }; $a=(Get-Item -LiteralPath $p -Force).Attributes; if ($a -band [IO.FileAttributes]::ReparsePoint) { 'reparse' } else { 'ok' }",
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      env: { ...process.env, AURIGA_GUARDIAN_PATH: path },
    },
  ).trim();
  if (result === 'reparse') return true;
  if (result === 'ok') return false;
  throw new Error('guardian path reparse probe failed');
}

/** @param {string} path */
export function assertLocalPath(path) {
  if (!isAbsolute(path) || isNetworkPath(path))
    throw new Error('local absolute path required');
  const resolved = resolve(path);
  let current = parse(resolved).root;
  if (process.platform === 'win32' && !checkedDrives.has(current)) {
    if (!/^[A-Za-z]:\\$/.test(current))
      throw new Error('local NTFS volume required');
    const helperOut = execPackagedWinHelper(['ntfs-check', current]);
    if (helperOut !== undefined) {
      const info = parseStrictJson(Buffer.from(helperOut));
      if (info?.fs !== 'NTFS' || info?.type !== 3)
        throw new Error('fixed local NTFS volume required');
    } else {
      const result = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$taskVolume=Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${current.slice(0, 2)}'"; Write-Output ($taskVolume.FileSystem+' '+$taskVolume.DriveType)`,
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 },
      ).trim();
      if (result !== 'NTFS 3')
        throw new Error('fixed local NTFS volume required');
    }
    checkedDrives.add(current);
  }
  if (process.platform === 'win32') {
    let targetInfo = null;
    try {
      targetInfo = lstatSync(resolved);
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
    }
    if (targetInfo) {
      if (targetInfo.isSymbolicLink())
        throw new Error('guardian path contains a link');
      const canonical = realpathSync.native(resolved);
      if (isNetworkPath(canonical))
        throw new Error('local absolute path required');
      // Align with installer/runtime/host-lock.mjs: allow legitimate local
      // ancestor redirections (e.g. C:\Users -> D:\Users junctions) while
      // rejecting a target that is itself a reparse point or different object.
      if (canonical.toLowerCase() !== resolved.toLowerCase()) {
        if (windowsReparsePoint(resolved))
          throw new Error('guardian path contains a link');
        const left = lstatSync(resolved, { bigint: true });
        const right = lstatSync(canonical, { bigint: true });
        if (left.dev !== right.dev || left.ino !== right.ino)
          throw new Error('guardian path alias');
      }
      return;
    }
    let probe = dirname(resolved);
    while (true) {
      try {
        const canonical = realpathSync.native(probe);
        if (isNetworkPath(canonical))
          throw new Error('local absolute path required');
        return;
      } catch (error) {
        if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
        const parent = dirname(probe);
        if (parent === probe) return;
        probe = parent;
      }
    }
  }
  for (const part of resolved.slice(current.length).split(/[\\/]/)) {
    if (!part) continue;
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if (/** @type {any} */ (error).code === 'ENOENT') continue;
      throw error;
    }
    if (info.isSymbolicLink()) throw new Error('guardian path contains a link');
    if (
      process.platform === 'linux' &&
      ![
        0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x2fc12fc1,
      ].includes(Number(statfsSync(current).type))
    )
      throw new Error('unsupported or non-local guardian filesystem');
    const canonical = realpathSync.native(current);
    if (canonical !== current) {
      throw new Error('guardian path alias');
    }
  }
}

/** @param {string} file @param {any} value */
export function durableJson(file, value) {
  durableRecords([[file, value]]);
}
/** @param {[string,any][]} records */
export function durableRecords(records) {
  /** @type {[string,string][]} */ const moves = [];
  try {
    for (const [file, value] of records) {
      assertLocalPath(file);
      const temporary = file + '.' + randomUUID() + '.tmp';
      const fd = openSync(temporary, 'wx', 0o600);
      moves.push([temporary, file]);
      try {
        writeFileSync(fd, JSON.stringify(value) + '\n');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    commitMoves(moves);
  } catch (error) {
    for (const [temporary] of moves) {
      try {
        unlinkSync(temporary);
      } catch {
        // A partial commit may already have moved this file. Keep the original error.
      }
    }
    throw error;
  }
}

const hostLockGateWait = new Int32Array(new SharedArrayBuffer(4));

/** True when holder exists, is aged, and the recorded PID is dead.
 * Empty gates are never abandoned here: mkdir→write holder is in progress.
 * @param {string} gate @param {string} holderFile */
function isAbandonedHostLockGate(gate, holderFile) {
  try {
    const st = lstatSync(gate);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    const names = readdirSync(gate);
    // Empty dirs are concurrent creators, not reclaim targets on the acquire path.
    if (names.length !== 1 || names[0] !== 'holder') return false;
    const holderInfo = lstatSync(holderFile);
    if (
      !holderInfo.isFile() ||
      holderInfo.isSymbolicLink() ||
      Date.now() - holderInfo.mtimeMs <= 60000
    )
      return false;
    const body = readFileSync(holderFile, 'utf8');
    // Exact UUID\npid\n only; truncated/extra fields keep the gate for E recoverLock.
    const match =
      /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\n([1-9]\d*)\n$/i.exec(
        body,
      );
    if (!match) return false;
    return !isPidAlive(Number(match[2]));
  } catch {
    return false;
  }
}

/** Clear an abandoned gate without renaming the live path out from under a holder.
 * Serialized by host.lock.gate.reclaiming (wx); stuck reclaiming files are left for E recoverLock.
 * @param {string} parent @param {string} gate @param {string} holderFile */
function tryClearAbandonedHostLockGate(parent, gate, holderFile) {
  const reclaiming = join(parent, 'host.lock.gate.reclaiming');
  try {
    writeFileSync(reclaiming, `${process.pid}\n`, { flag: 'wx' });
  } catch {
    return false;
  }
  try {
    if (!isAbandonedHostLockGate(gate, holderFile)) return false;
    const observed = readFileSync(holderFile, 'utf8');
    // Refuse to unlink if holder changed under the reclaiming marker.
    if (readFileSync(holderFile, 'utf8') !== observed) return false;
    if (!isAbandonedHostLockGate(gate, holderFile)) return false;
    try {
      unlinkSync(holderFile);
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'ENOENT') return false;
    }
    try {
      rmdirSync(gate);
      return true;
    } catch {
      return false;
    }
  } finally {
    try {
      unlinkSync(reclaiming);
    } catch {
      /* E recoverLock clears a crash-left reclaiming marker */
    }
  }
}

/** Serialize acquire/reclaim so inspect→rename→restore→mkdir cannot race.
 * Gate ownership is holder UUID(+pid); exit only removes our holder.
 * Abandoned gates are cleared in place under a wx reclaiming marker — never renamed.
 * @param {string} parent @param {() => any} fn */
function withHostLockGate(parent, fn) {
  const gate = join(parent, 'host.lock.gate.d');
  const holderId = randomUUID();
  const holderFile = join(gate, 'holder');
  const holderBody = `${holderId}\n${process.pid}\n`;
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      mkdirSync(gate);
      try {
        writeFileSync(holderFile, holderBody, { flag: 'wx' });
      } catch {
        try {
          rmdirSync(gate);
        } catch {
          /* contender already claimed */
        }
        throw Object.assign(new Error('host lock gate busy'), {
          code: 'EEXIST',
          hostLockOccupied: true,
        });
      }
      break;
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'EEXIST') throw error;
      if (isAbandonedHostLockGate(gate, holderFile))
        tryClearAbandonedHostLockGate(parent, gate, holderFile);
      if (Date.now() > deadline)
        throw Object.assign(new Error('host lock gate busy'), {
          code: 'EEXIST',
          hostLockOccupied: true,
        });
      Atomics.wait(hostLockGateWait, 0, 0, 25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(holderFile, 'utf8') === holderBody) {
        unlinkSync(holderFile);
        rmdirSync(gate);
      }
    } catch {
      /* already released */
    }
  }
}

/** @param {unknown} error */
function formatPersistenceCause(error) {
  /** @type {string[]} */
  const parts = [];
  let cur = error;
  for (let depth = 0; depth < 3 && cur && typeof cur === 'object'; depth++) {
    const anyCur = /** @type {any} */ (cur);
    if (typeof anyCur.code === 'string' && anyCur.code) parts.push(anyCur.code);
    if (Number.isInteger(anyCur.win32)) parts.push(`win32=${anyCur.win32}`);
    if (
      typeof anyCur.message === 'string' &&
      anyCur.message &&
      !parts.includes(anyCur.message)
    )
      parts.push(anyCur.message.slice(0, 120));
    cur = anyCur.cause;
  }
  return parts.length ? `: ${parts.join(' / ')}` : '';
}

/** @param {string} dataHome @param {'C'} [role] @param {typeof hostTime} [time] */
export function acquireHostLock(dataHome, role = 'C', time = hostTime) {
  assertLocalPath(dataHome);
  const parent = join(dataHome, 'auriga', 'guardian');
  mkdirSync(parent, { recursive: true });
  assertLocalPath(parent);
  const lock = join(parent, 'host.lock.d');
  const stamp = time();
  return withHostLockGate(parent, () => {
    try {
      mkdirSync(lock);
    } catch (error) {
      // Only a collision on this lock directory indicates another writer.
      if (
        !(error instanceof Error) ||
        /** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST'
      )
        throw error;
      // Reclaim confirmed-stale zombie locks then retry once under the gate.
      let reclaim;
      try {
        reclaim = reclaimStaleHostLockUnlocked(dataHome, time);
      } catch {
        // Recovery I/O faults must not drop hostLockOccupied or market retries die.
        throw Object.assign(error, { hostLockOccupied: true });
      }
      if (reclaim.reclaimed) {
        try {
          mkdirSync(lock);
        } catch (retryError) {
          if (
            retryError instanceof Error &&
            /** @type {NodeJS.ErrnoException} */ (retryError).code === 'EEXIST'
          )
            throw Object.assign(retryError, { hostLockOccupied: true });
          throw retryError;
        }
      } else {
        throw Object.assign(error, { hostLockOccupied: true });
      }
    }
    const owner = {
      schemaVersion: 1,
      lockId: randomUUID(),
      role,
      pid: process.pid,
      processStartedAt,
      createdAt: new Date().toISOString(),
      ...stamp,
      leaseDurationMillis: 30000,
    };
    try {
      durableJson(join(lock, 'owner.json'), owner);
    } catch (error) {
      // Still under withHostLockGate and we just created `lock`. If owner.json
      // never landed and the directory is empty, clean up the empty dir so
      // retries do not self-block for 60s waiting for orphan reclaim.
      let cleaned = false;
      try {
        if (
          !existsSync(join(lock, 'owner.json')) &&
          readdirSync(lock).length === 0
        ) {
          rmdirSync(lock);
          cleaned = true;
        }
      } catch {
        // Non-empty or removal failed: retain for guardian recovery.
      }
      const detail = formatPersistenceCause(error);
      throw new Error(
        cleaned
          ? `lock owner persistence failed; empty lock directory cleaned${detail}`
          : `lock owner persistence failed; retained for guardian recovery${detail}`,
        { cause: error },
      );
    }
    const check = () => {
      assertLocalPath(lock);
      const ownerFile = join(lock, 'owner.json');
      assertLocalPath(ownerFile);
      if (lstatSync(ownerFile).size > 65536)
        throw new Error('invalid host lock owner');
      const actual = requireSchema(
        'UnifiedHostLockOwner',
        parseStrictJson(readFileSync(ownerFile), true),
      );
      const now = time();
      if (
        actual.lockId !== owner.lockId ||
        JSON.stringify(actual) !== JSON.stringify(owner) ||
        now.bootId !== owner.bootId ||
        now.monotonicMillis < owner.monotonicMillis ||
        now.monotonicMillis - owner.monotonicMillis > 30000
      )
        throw new Error('host lock ownership lost or expired');
    };
    const renew = () => {
      check();
      const now = time();
      owner.monotonicMillis = now.monotonicMillis;
      owner.bootId = now.bootId;
      durableJson(join(lock, 'owner.json'), owner);
    };
    return {
      get owner() {
        return Object.freeze({ ...owner });
      },
      check,
      renew,
      release() {
        check();
        unlinkSync(join(lock, 'owner.json'));
        rmdirSync(lock);
      },
    };
  });
}

/** @param {number} pid */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {any} */ (error)?.code === 'EPERM';
  }
}

/** Read-only inspection of host.lock.d for diagnostics and doctor endpoints.
 * @param {string} dataHome @param {typeof hostTime} [time] */
export function inspectHostLock(dataHome, time = hostTime) {
  const lock = join(dataHome, 'auriga', 'guardian', 'host.lock.d');
  let dirInfo;
  try {
    dirInfo = lstatSync(lock);
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT')
      return { occupied: false, stale: false };
    throw error;
  }
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) {
    return { occupied: true, corrupt: true, stale: false };
  }
  const dirAgeMillis = Math.max(0, Date.now() - dirInfo.mtimeMs);
  const ownerFile = join(lock, 'owner.json');
  let rawOwner;
  try {
    const fileInfo = lstatSync(ownerFile);
    if (fileInfo.isSymbolicLink() || fileInfo.size > 65536)
      return {
        occupied: true,
        corrupt: true,
        stale: dirAgeMillis > 60000,
        ageMillis: dirAgeMillis,
      };
    rawOwner = requireSchema(
      'UnifiedHostLockOwner',
      parseStrictJson(readFileSync(ownerFile), true),
    );
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === 'ENOENT')
      return {
        occupied: true,
        missingOwner: true,
        ageMillis: dirAgeMillis,
        stale: dirAgeMillis > 60000,
      };
    // Any filesystem errno (incl. EMFILE): keep occupied and refuse reclaim.
    if (typeof code === 'string')
      return {
        occupied: true,
        unreadable: true,
        ageMillis: dirAgeMillis,
        stale: false,
      };
    // Parse/schema invalid → corrupt; aged dirs may reclaim, fresh must wait.
    return {
      occupied: true,
      corrupt: true,
      ageMillis: dirAgeMillis,
      stale: dirAgeMillis > 60000,
    };
  }
  const now = time();
  const bootMatch = now.bootId === rawOwner.bootId;
  const leaseDurationMillis = rawOwner.leaseDurationMillis || 30000;
  const ageMillis = bootMatch
    ? Math.max(0, now.monotonicMillis - rawOwner.monotonicMillis)
    : dirAgeMillis;
  const expired = !bootMatch || ageMillis > leaseDurationMillis;
  const pidAlive = bootMatch && isPidAlive(rawOwner.pid);
  const stale = !bootMatch || (!pidAlive && expired);
  return {
    occupied: true,
    stale,
    expired,
    pidAlive,
    bootMatch,
    ageMillis,
    owner: {
      role: rawOwner.role,
      pid: rawOwner.pid,
      lockId: rawOwner.lockId,
      createdAt: rawOwner.createdAt,
      leaseDurationMillis,
    },
  };
}

/** Restore only when the official lock path is absent. Never mutate a concurrent
 * writer's directory (including empty mkdir or owner tmp) — leave quarantine.
 * @param {string} reclaimDir @param {string} lock */
function restoreHostLockDir(reclaimDir, lock) {
  try {
    if (existsSync(lock)) return false;
    renameSync(reclaimDir, lock);
    return true;
  } catch {
    return false;
  }
}

/** Validate name and file type of every entry before deleting anything.
 * @param {string} reclaimDir */
function disposeReclaimDir(reclaimDir) {
  const names = readdirSync(reclaimDir);
  /** @type {string[]} */
  const files = [];
  for (const name of names) {
    if (
      name !== 'owner.json' &&
      !/^owner\.json\.[0-9a-f-]{36}\.tmp$/i.test(name)
    )
      throw new Error('unknown host lock reclaim contents');
    const info = lstatSync(join(reclaimDir, name));
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error('unknown host lock reclaim contents');
    files.push(name);
  }
  for (const name of files) {
    try {
      unlinkSync(join(reclaimDir, name));
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'ENOENT') throw error;
    }
  }
  rmdirSync(reclaimDir);
}

/** Unlocked reclaim body; callers must hold withHostLockGate.
 * @param {string} dataHome @param {typeof hostTime} [time] */
function reclaimStaleHostLockUnlocked(dataHome, time = hostTime) {
  const parent = join(dataHome, 'auriga', 'guardian');
  const lock = join(parent, 'host.lock.d');
  assertLocalPath(lock);
  const status = inspectHostLock(dataHome, time);
  if (!status.occupied)
    return { reclaimed: false, reason: 'not_occupied', status };
  if (!status.stale) return { reclaimed: false, reason: 'lock_active', status };
  // C-side repair must never reclaim an E-role lock on the same host boot.
  if (
    status.owner?.role &&
    status.owner.role !== 'C' &&
    status.bootMatch !== false
  ) {
    return { reclaimed: false, reason: 'foreign_role_active_boot', status };
  }
  const reclaimDir = join(parent, 'host.lock.d.reclaim.' + randomUUID());
  try {
    renameSync(lock, reclaimDir);
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT')
      return { reclaimed: false, reason: 'not_occupied', status };
    throw error;
  }
  const movedOwnerFile = join(reclaimDir, 'owner.json');
  let verified = false;
  try {
    if (status.owner?.lockId) {
      const actual = requireSchema(
        'UnifiedHostLockOwner',
        parseStrictJson(readFileSync(movedOwnerFile), true),
      );
      if (actual.lockId !== status.owner.lockId) {
        restoreHostLockDir(reclaimDir, lock);
        return { reclaimed: false, reason: 'owner_changed', status };
      }
      verified = true;
    } else {
      // Expected missing/corrupt owner; abort if a live owner or fresh dir appeared.
      try {
        const info = lstatSync(movedOwnerFile);
        if (!info.isSymbolicLink() && info.size <= 65536) {
          const actual = requireSchema(
            'UnifiedHostLockOwner',
            parseStrictJson(readFileSync(movedOwnerFile), true),
          );
          if (actual.lockId) {
            restoreHostLockDir(reclaimDir, lock);
            return { reclaimed: false, reason: 'owner_changed', status };
          }
        }
      } catch (probeError) {
        const code = /** @type {any} */ (probeError)?.code;
        if (code && code !== 'ENOENT') {
          restoreHostLockDir(reclaimDir, lock);
          return { reclaimed: false, reason: 'owner_unreadable', status };
        }
        /* still missing/corrupt as expected */
      }
      const movedDir = lstatSync(reclaimDir);
      if (Date.now() - movedDir.mtimeMs <= 60000) {
        restoreHostLockDir(reclaimDir, lock);
        return { reclaimed: false, reason: 'owner_changed', status };
      }
      verified = true;
    }
  } catch (error) {
    if (!verified) {
      restoreHostLockDir(reclaimDir, lock);
    }
    throw error;
  }
  try {
    disposeReclaimDir(reclaimDir);
  } catch (error) {
    restoreHostLockDir(reclaimDir, lock);
    throw error;
  }
  return {
    reclaimed: true,
    reason:
      status.bootMatch === false
        ? 'boot_changed'
        : status.missingOwner
          ? 'orphan_dir'
          : 'dead_expired_owner',
    status,
  };
}

/** Controlled repair primitive: reclaim host.lock.d only when provably stale
 * (different host boot, or C-role dead owner with expired lease, or orphaned >60s without owner.json).
 * Serialized with acquire via host.lock.gate.d.
 * @param {string} dataHome @param {typeof hostTime} [time] */
export function reclaimStaleHostLock(dataHome, time = hostTime) {
  assertLocalPath(dataHome);
  const parent = join(dataHome, 'auriga', 'guardian');
  assertLocalPath(parent);
  mkdirSync(parent, { recursive: true });
  return withHostLockGate(parent, () =>
    reclaimStaleHostLockUnlocked(dataHome, time),
  );
}
