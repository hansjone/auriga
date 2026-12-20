import { createHash, randomUUID } from 'node:crypto';
import { uptime } from 'node:os';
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
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseStrictJson } from './json.mjs';
import { requireSchema } from './schema.mjs';
import { execWinHelper } from './win-helper.mjs';

const processStartedAt = new Date(
  Date.now() - process.uptime() * 1000,
).toISOString();

let bootId;
const WIN_BOOT_ID_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/;

export function seedBootId(value) {
  if (
    process.platform === 'win32' &&
    typeof value === 'string' &&
    WIN_BOOT_ID_RE.test(value) &&
    Number.isFinite(Date.parse(value))
  ) {
    bootId = value;
  }
}

// C/E host-lock sources: raw UTC boot identity and OS uptime, never process uptime.
export function hostTime() {
  if (!bootId && process.platform === 'linux')
    bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  if (!bootId && process.platform === 'win32') {
    const helperOut = execWinHelper(['boot-id'], { timeout: 10000 });
    const result = (
      helperOut !== null
        ? helperOut
        : execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              "$ErrorActionPreference='Stop'; (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')",
            ],
            {
              encoding: 'utf8',
              windowsHide: true,
              timeout: 10000,
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          )
    ).trim();
    if (!WIN_BOOT_ID_RE.test(result) || !Number.isFinite(Date.parse(result)))
      throw new Error('unable to read boot identity');
    bootId = result;
  }
  if (!bootId) throw new Error('unsupported guardian platform');
  const monotonicMillis = Math.floor(uptime() * 1000);
  if (!Number.isSafeInteger(monotonicMillis) || monotonicMillis < 0)
    throw new Error('invalid OS uptime');
  return { bootId, monotonicMillis };
}

// UnifiedTrustedClock still requires UUIDs. Keep this encoding separate from the
// raw host-lock identity agreed with C; never change the frozen schema to fit it.
export function trustedClockTime() {
  const sample = hostTime();
  if (process.platform !== 'win32') return sample;
  const hex = createHash('sha256')
    .update(sample.bootId)
    .digest('hex')
    .slice(0, 32);
  return {
    ...sample,
    bootId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  };
}

function isNetworkPath(path) {
  if (typeof path !== 'string') return false;
  if (/^\\\\\?\\UNC\\/i.test(path)) return true;
  if (/^\\\\\?\\/.test(path)) return false;
  return path.startsWith('\\\\') || path.startsWith('//');
}

/** True when Win32 attributes mark a reparse point on `path` itself (junction, mount, symlink). */
function windowsReparsePoint(path) {
  const helperOut = execWinHelper(['ntfs-check', path], { timeout: 10000 });
  if (helperOut !== null) {
    const data = JSON.parse(helperOut);
    if (!data.reparse) return false;
    if (data.reparsePath)
      return (
        resolve(data.reparsePath).toLowerCase() === resolve(path).toLowerCase()
      );
    return true;
  }
  // Pass the path via env so directory names cannot break -Command quoting.
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      [
        "$ErrorActionPreference='Stop'; $p=$env:AURIGA_GUARDIAN_PATH;",
        "if (-not $p) { throw 'missing path' };",
        'try { $a=(Get-Item -LiteralPath $p -Force).Attributes }',
        'catch [System.Management.Automation.ItemNotFoundException] { $a=$null };',
        // A missing item can also yield no output under a bracketed alias.
        "if ($null -eq $a) { 'missing' }",
        "elseif ($a -band [IO.FileAttributes]::ReparsePoint) { 'reparse' }",
        "else { 'ok' }",
      ].join(' '),
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      env: { ...process.env, AURIGA_GUARDIAN_PATH: path },
    },
  ).trim();
  if (result === 'missing') {
    // A worker may release its lock during PowerShell startup. Only native
    // ENOENT can enter the existing ancestor check. A replacement must fail.
    lstatSync(path);
    throw new Error('guardian path changed during reparse probe');
  }
  if (result === 'reparse') return true;
  if (result === 'ok') return false;
  throw new Error('guardian path reparse probe failed');
}

export function assertLocalPath(path) {
  if (!isAbsolute(path) || isNetworkPath(path))
    throw new Error(`local absolute path required: ${path}`);
  const resolved = resolve(path);
  let targetInfo = null;
  try {
    targetInfo = lstatSync(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (targetInfo) {
    if (targetInfo.isSymbolicLink())
      throw new Error(`guardian path contains a link: ${resolved}`);
    try {
      const canonical = realpathSync.native(resolved);
      if (isNetworkPath(canonical))
        throw new Error(
          `local absolute path required (resolved to network share: ${canonical})`,
        );
      // Allow legitimate local ancestor redirections (e.g. enterprise C:\Users -> D:\Users
      // junctions or FSLogix/OneDrive volume mounts) while still rejecting a target that
      // is itself a reparse point or different object.
      if (
        process.platform === 'win32' &&
        canonical.toLowerCase() !== resolved.toLowerCase()
      ) {
        if (windowsReparsePoint(resolved))
          throw new Error(`guardian path contains a link: ${resolved}`);
        const left = lstatSync(resolved, { bigint: true });
        const right = lstatSync(canonical, { bigint: true });
        if (left.dev !== right.dev || left.ino !== right.ino)
          throw new Error(`guardian path alias: ${resolved}`);
      }
      return;
    } catch (error) {
      // Another worker can unlink a transient lock file between lstatSync and
      // realpathSync; fall through to verify the deepest existing ancestor.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  // Target does not exist yet: verify the deepest existing ancestor resolves locally
  // rather than to a UNC network share.
  let probe = dirname(resolved);
  while (true) {
    try {
      const canonical = realpathSync.native(probe);
      if (isNetworkPath(canonical))
        throw new Error(
          `local absolute path required (resolved to network share: ${canonical})`,
        );
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(probe);
      if (parent === probe) return;
      probe = parent;
    }
  }
}

export const sameFileIdentity = (a, b) =>
  Boolean(a && b && a.dev === b.dev && a.ino === b.ino);

export function checkedLocalStat(path, expected, { bigint = false } = {}) {
  assertLocalPath(path);
  const current = lstatSync(path, { throwIfNoEntry: false, bigint });
  if (
    current?.isSymbolicLink() ||
    (expected && !sameFileIdentity(current, expected))
  )
    throw new Error('local path changed');
  return current;
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const windowsRenameDelaysMs = [50, 120, 250, 500];

export function renameWithRetry(source, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      const code = error?.code;
      if (
        process.platform === 'win32' &&
        (code === 'EBUSY' || code === 'EACCES' || code === 'EPERM') &&
        attempt < windowsRenameDelaysMs.length
      ) {
        Atomics.wait(sleepBuffer, 0, 0, windowsRenameDelaysMs[attempt]);
        continue;
      }
      throw error;
    }
  }
}

export function durableWrite(file, content) {
  assertLocalPath(file);
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameWithRetry(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* Preserve original rename error. */
    }
    throw error;
  }
  if (process.platform !== 'win32') {
    const parent = openSync(dirname(file), 'r');
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  }
}

export const durableJson = (file, value) =>
  durableWrite(file, JSON.stringify(value) + '\n');

/** @param {number} pid */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** Restore only when the official path is absent; never touch a contender.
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
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  rmdirSync(reclaimDir);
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
    if (readFileSync(holderFile, 'utf8') !== observed) return false;
    if (!isAbandonedHostLockGate(gate, holderFile)) return false;
    try {
      unlinkSync(holderFile);
    } catch (error) {
      if (error?.code !== 'ENOENT') return false;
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
        });
      }
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      if (isAbandonedHostLockGate(gate, holderFile))
        tryClearAbandonedHostLockGate(parent, gate, holderFile);
      if (Date.now() > deadline)
        throw Object.assign(new Error('host lock gate busy'), {
          code: 'EEXIST',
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

/** Read-only inspection of host.lock.d for reclaim decisions.
 * @param {string} dataHome @param {typeof hostTime} [time] */
export function inspectHostLock(dataHome, time = hostTime) {
  const lock = join(dataHome, 'auriga', 'guardian', 'host.lock.d');
  let dirInfo;
  try {
    dirInfo = lstatSync(lock);
  } catch (error) {
    if (error?.code === 'ENOENT') return { occupied: false, stale: false };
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
    const code = error?.code;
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
  // Stale when: reboot, or dead owner with expired lease (incl. crashed E),
  // or missing/corrupt owner already marked stale above via dir age.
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

/** Unlocked reclaim body; callers must hold withHostLockGate.
 * Unlike C, E may reclaim same-boot dead+expired locks of either role.
 * @param {string} dataHome @param {typeof hostTime} [time] */
function reclaimStaleHostLockUnlocked(dataHome, time = hostTime) {
  const parent = join(dataHome, 'auriga', 'guardian');
  const lock = join(parent, 'host.lock.d');
  assertLocalPath(lock);
  const status = inspectHostLock(dataHome, time);
  if (!status.occupied)
    return { reclaimed: false, reason: 'not_occupied', status };
  if (!status.stale) return { reclaimed: false, reason: 'lock_active', status };
  const reclaimDir = join(parent, 'host.lock.d.reclaim.' + randomUUID());
  try {
    renameSync(lock, reclaimDir);
  } catch (error) {
    if (error?.code === 'ENOENT')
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
        if (probeError?.code && probeError.code !== 'ENOENT') {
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
    if (!verified) restoreHostLockDir(reclaimDir, lock);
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

/** Reclaim host.lock.d only when provably stale. Atomic rename + lockId
 * re-check prevents TOCTOU removal of a newly acquired live lock.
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

function formatPersistenceCause(error) {
  const parts = [];
  let cur = error;
  for (let depth = 0; depth < 3 && cur && typeof cur === 'object'; depth++) {
    if (
      typeof cur.code === 'string' &&
      /^[A-Za-z0-9_.-]{1,64}$/.test(cur.code) &&
      !parts.includes(cur.code)
    )
      parts.push(cur.code);
    if (Number.isInteger(cur.win32)) {
      const token = `win32=${cur.win32}`;
      if (!parts.includes(token)) parts.push(token);
    }
    cur = cur.cause;
  }
  return parts.length ? `: ${parts.join(' / ')}` : '';
}

export function acquireHostLock(dataHome, role = 'E', time = hostTime) {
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
      if (error?.code !== 'EEXIST') throw error;
      // Auto-reclaim confirmed zombie locks (incl. crashed E) then retry once.
      let reclaim;
      try {
        reclaim = reclaimStaleHostLockUnlocked(dataHome, time);
      } catch {
        throw error;
      }
      if (!reclaim.reclaimed) throw error;
      mkdirSync(lock);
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
      const actual = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
      const now = time();
      if (
        actual.lockId !== owner.lockId ||
        now.bootId !== owner.bootId ||
        now.monotonicMillis < owner.monotonicMillis ||
        now.monotonicMillis - owner.monotonicMillis > 30000
      )
        throw new Error('host lock ownership lost or expired');
    };
    return {
      owner,
      check,
      release() {
        check();
        unlinkSync(join(lock, 'owner.json'));
        rmdirSync(lock);
      },
    };
  });
}

// Recovery policy is exposed separately: callers must establish host quiescence before rename.
export function evaluateHostLock(input) {
  const result = (decision, reason) => ({ decision, reason });
  if (input.operation === 'reclaim' && input.callerRole !== 'E')
    return result('reject', 'guardian_only');
  if (!input.owner) return result('wait', 'unverifiable_owner');
  if (input.owner.lockId !== input.observedLockId)
    return result('reject', 'owner_changed');
  if (input.operation === 'release')
    return input.callerRole === input.owner.role &&
      input.callerPid === input.owner.pid
      ? result('allow', 'owner_release')
      : result('reject', 'not_owner');
  if (!input.newStartsBlocked || !input.otherWritersStopped)
    return result('wait', 'quiesce_host_first');
  if (input.holderStatus === 'dead') return result('allow', 'owner_dead');
  if (input.holderStatus !== 'alive')
    return result('wait', 'unverifiable_owner');
  if (
    input.bootId !== input.owner.bootId ||
    input.monotonicNowMillis - input.owner.monotonicMillis <=
      input.owner.leaseDurationMillis
  )
    return result('wait', 'owner_alive');
  return input.writerStopped
    ? result('allow', 'lease_expired')
    : result('wait', 'stop_writer_first');
}
