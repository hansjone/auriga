import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  assertLocalPath,
  checkedLocalStat,
  sameFileIdentity,
} from './host-lock.mjs';
import { processIdentity, sameProcess } from './process-tree.mjs';
import { systemTool } from './system-tools.mjs';

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

// Track only this JS instance's published claims. A PID alone may have
// been reused, and another worker in this process can release its own lock.
const publishedOwners = new Map();
const ownerName = /^(\d+)-[0-9a-f-]{36}$/;
const sleep = new Int32Array(new SharedArrayBuffer(4));
const lockReleased = (cause) =>
  Object.assign(
    new Error('diagnostic lock released while checking its owner', { cause }),
    {
      code: 'desktop.lock_released',
    },
  );

function existingLockStat(path, expected) {
  const info = checkedLocalStat(path);
  if (!info)
    throw Object.assign(new Error('local path changed'), { code: 'ENOENT' });
  if (expected && !sameFileIdentity(info, expected))
    throw new Error('local path changed');
  return info;
}

function retiredOwner(path, name, pid) {
  if (!processAlive(pid)) return true;
  if (process.platform !== 'win32') return false;
  try {
    const stored = JSON.parse(readFileSync(join(path, name), 'utf8'));
    if (stored?.pid !== pid || !Number.isFinite(Date.parse(stored.createdAt)))
      return false;
    const actual = processIdentity(pid);
    return Boolean(actual && !sameProcess(actual, stored));
  } catch {
    return false;
  }
}

function removeEmpty(path) {
  try {
    rmdirSync(path);
  } catch (error) {
    if (
      !['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES'].includes(error.code)
    )
      throw error;
  }
}

function inspectLockDirectory(lockDir) {
  const details = {
    lockDir,
    exists: false,
    kind: 'missing',
  };
  try {
    const st = lstatSync(lockDir);
    details.exists = true;
    details.kind = st.isSymbolicLink()
      ? 'symlink'
      : st.isDirectory()
        ? 'directory'
        : st.isFile()
          ? 'file'
          : 'other';
  } catch (error) {
    details.statCode = error.code ?? 'UNKNOWN';
  }
  if (process.platform === 'win32') {
    const user = [process.env.USERDOMAIN, process.env.USERNAME]
      .filter(Boolean)
      .join('\\');
    const profile = process.env.USERPROFILE
      ? resolve(process.env.USERPROFILE).toLowerCase()
      : null;
    const local = process.env.LOCALAPPDATA
      ? resolve(process.env.LOCALAPPDATA).toLowerCase()
      : null;
    details.user = user || 'unknown';
    if (profile && local) {
      details.localAppDataMatchesProfile =
        local === profile || local.startsWith(profile + '\\');
    }
    if (details.exists) {
      try {
        const acl = spawnSync(systemTool('icacls'), [lockDir], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (acl.status === 0 && acl.stdout) {
          details.acl = acl.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !/Successfully processed/i.test(line))
            .slice(0, 8)
            .join(' | ');
        }
      } catch {
        /* best-effort diagnostics only */
      }
    }
  }
  return details;
}

function mkdirWithRetry(
  target,
  options,
  { mkdir = mkdirSync, delays = [50, 150, 300, 600] } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      mkdir(target, options);
      return;
    } catch (error) {
      if (
        !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ||
        attempt >= delays.length
      )
        throw error;
      Atomics.wait(sleep, 0, 0, delays[attempt]);
    }
  }
}

function lockAccessError(
  stage,
  lockDir,
  error,
  { diagnose = true, quiet } = {},
) {
  if (quiet)
    return Object.assign(new Error('desktop.lock_access_denied'), {
      code: 'desktop.lock_access_denied',
      errno: error.code,
    });
  const diag = diagnose ? inspectLockDirectory(lockDir) : { lockDir };
  const payload = {
    code: 'desktop.lock_access_denied',
    stage,
    errno: error.code ?? 'UNKNOWN',
    ...diag,
  };
  const hint =
    payload.localAppDataMatchesProfile === false
      ? `检测到提权账号（${payload.user}）与 LOCALAPPDATA 所属用户目录不一致，请使用当前登录账号权限重试。`
      : '可能是终端安全软件/杀软拦截了安装进程，或该目录权限受限。请将安装目录与该锁目录加入白名单后重试。';
  return Object.assign(
    new Error(
      `无法创建操作锁目录（${payload.errno}）：${lockDir}。${hint}[desktop.lock_access_denied]`,
    ),
    {
      code: 'desktop.lock_access_denied',
      errno: error.code,
      cause: error,
      diagnostics: payload,
    },
  );
}

function probePidStatus(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return '无效 PID';
  try {
    process.kill(pid, 0);
    return '进程存活';
  } catch (error) {
    if (error.code === 'EPERM') return '进程存活但无权探测（EPERM）';
    if (error.code === 'ESRCH') return '进程已退出（ESRCH）';
    return `探测异常（${error.code ?? error.message}）`;
  }
}

function lockTimeoutError(lockPath, readDir = readdirSync) {
  let holderPid;
  let detail = '持锁者未知';
  try {
    const entries = readDir(lockPath);
    if (entries.length === 0) {
      detail = '锁目录为空但未能移除';
    } else if (entries.length === 1) {
      const match = ownerName.exec(entries[0]);
      if (match) {
        holderPid = Number(match[1]);
        detail = `持锁进程 PID ${holderPid}（${probePidStatus(holderPid)}）`;
      } else {
        detail = `锁目录含未识别条目（${entries[0]}）`;
      }
    } else {
      detail = `锁目录含多个条目（${entries.slice(0, 3).join(', ')}）`;
    }
  } catch (error) {
    detail = `无法读取持锁者（${error.code ?? error.message}）`;
  }
  return Object.assign(
    new Error(
      `Auriga DSH 已在运行或正在更改，请先退出或稍后重试。（锁路径：${lockPath}；${detail}）`,
    ),
    {
      code: 'desktop.in_use',
      lockPath,
      ...(holderPid ? { holderPid } : {}),
    },
  );
}

/** Publish a nonempty lock directory atomically. Only the exact retired owner
 * file may be removed, and a newly published nonempty directory cannot be removed. */
export function acquireOperationLock(path, waitMs = 0, ops = {}) {
  const renameDir = ops.renameSync ?? renameSync;
  const readDir = ops.readdirSync ?? readdirSync;
  const makeDir = ops.mkdirSync ?? mkdirSync;
  const bestEffort = ops.bestEffort === true;
  const mkdirDelays =
    ops.mkdirRetryDelays ?? (bestEffort ? [] : [50, 150, 300, 600]);
  assertLocalPath(path);
  const localOwner = !bestEffort && publishedOwners.get(path);
  if (localOwner) {
    // A synchronous second acquisition cannot release our own lock. Avoid
    // another slow Windows identity probe (including after a failed probe).
    // This hint can only delay/refuse, never authorize or retire a claim.
    const deadline = performance.now() + waitMs;
    while (existsSync(join(path, localOwner))) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw lockTimeoutError(path, readDir);
      Atomics.wait(sleep, 0, 0, Math.min(15, remaining));
    }
  }
  const lockDir = dirname(path);
  const parent = bestEffort && checkedLocalStat(lockDir, ops.expectedParent);
  if (bestEffort && !parent?.isDirectory())
    throw new Error('diagnostic lock parent missing');
  const directoryAt = (target, expected) => {
    if (!bestEffort) return;
    checkedLocalStat(lockDir, parent);
    const info = expected
      ? existingLockStat(target, expected)
      : checkedLocalStat(target);
    if (info && !info.isDirectory())
      throw new Error('invalid diagnostic lock directory');
    return info;
  };
  const rethrowInspectionError = (error, ownerDirectory) => {
    if (bestEffort && error.code === 'ENOENT') {
      const current = directoryAt(path);
      if (!current) throw lockReleased(error);
      if (sameFileIdentity(current, ownerDirectory)) {
        let entries;
        try {
          entries = readDir(path);
        } catch (readError) {
          if (readError.code !== 'ENOENT') throw readError;
        }
        const verified = directoryAt(path);
        if (
          !verified ||
          (entries?.length === 0 && sameFileIdentity(verified, ownerDirectory))
        )
          throw lockReleased(error);
      }
    }
    throw error;
  };
  const ownerAt = (target, name, directory, expected) => {
    if (!bestEffort) return;
    directoryAt(target, directory);
    const info = existingLockStat(join(target, name), expected);
    if (!info.isFile() || info.nlink !== 1)
      throw new Error('invalid diagnostic lock owner');
    return info;
  };
  const removeOwner = (target, name, directory, expected) => {
    ownerAt(target, name, directory, expected);
    unlinkSync(join(target, name));
  };
  const removeDirectory = (target, expected) => {
    directoryAt(target, expected);
    removeEmpty(target);
  };
  try {
    if (!bestEffort)
      mkdirWithRetry(
        lockDir,
        { recursive: true },
        { mkdir: makeDir, delays: mkdirDelays },
      );
  } catch (error) {
    if (!bestEffort && ['EPERM', 'EACCES'].includes(error.code))
      throw lockAccessError('mkdir-parent', lockDir, error, {
        diagnose: ops.diagnose !== false,
        quiet: ops.quiet,
      });
    throw error;
  }
  const token = randomUUID();
  const owner = `${process.pid}-${token}`;
  // Avoid leading dot on the temporary claim directory: Windows EDR/AV filters
  // often block unsigned/temp installers from creating dot-prefixed entries.
  const claim = join(lockDir, `auriga-lock-claim-${token}`);
  try {
    if (directoryAt(claim)) throw new Error('diagnostic lock claim exists');
    mkdirWithRetry(claim, undefined, { mkdir: makeDir, delays: mkdirDelays });
  } catch (error) {
    if (!bestEffort && ['EPERM', 'EACCES'].includes(error.code))
      throw lockAccessError('mkdir-claim', lockDir, error, {
        diagnose: ops.diagnose !== false,
        quiet: ops.quiet,
      });
    throw error;
  }
  const claimInfo = directoryAt(claim);
  if (bestEffort && !claimInfo)
    throw new Error('diagnostic lock claim missing');
  let ownerInfo,
    published = false;
  try {
    const identity =
      !bestEffort && process.platform === 'win32'
        ? processIdentity(process.pid)
        : null;
    directoryAt(claim, claimInfo);
    if (bestEffort) assertLocalPath(join(claim, owner));
    const fd = openSync(join(claim, owner), 'wx', 0o600);
    try {
      ownerInfo = fstatSync(fd);
      ownerAt(claim, owner, claimInfo, ownerInfo);
      writeFileSync(fd, JSON.stringify(identity ?? { pid: process.pid }));
    } finally {
      closeSync(fd);
    }
    const start = performance.now();
    // On Windows (e.g. LTSC / endpoint filter drivers scanning the newly written
    // owner file inside claim), the initial directory rename can transiently fail
    // with EPERM/EACCES even when the target lock directory does not exist yet.
    let missingTargetRetries = bestEffort ? 0 : 20;
    for (let attempt = 0; ; attempt++) {
      if (bestEffort && attempt > 2) throw new Error('diagnostic lock changed');
      ownerAt(claim, owner, claimInfo, ownerInfo);
      try {
        directoryAt(path);
      } catch (error) {
        rethrowInspectionError(error);
      }
      try {
        renameDir(claim, path);
        published = true;
        if (!bestEffort) publishedOwners.set(path, owner);
        return () => {
          try {
            removeOwner(path, owner, claimInfo, ownerInfo);
            removeDirectory(path, claimInfo);
          } finally {
            if (!bestEffort && publishedOwners.get(path) === owner)
              publishedOwners.delete(path);
          }
        };
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code))
          throw error;
      }
      let ownerDirectory;
      try {
        if (!bestEffort) assertLocalPath(path);
        const existing = directoryAt(path);
        if (bestEffort && !existing) throw lockReleased();
        let entries;
        try {
          entries = readDir(path);
        } catch (error) {
          // A concurrent release can leave a Windows directory delete-pending
          // between rename and scandir. Never infer ownership from EPERM.
          // Only a fresh atomic rename can grant the lock.
          if (
            !bestEffort &&
            process.platform === 'win32' &&
            error.code === 'EPERM'
          ) {
            const remaining = waitMs - (performance.now() - start);
            if (remaining > 0) {
              Atomics.wait(sleep, 0, 0, Math.min(15, remaining));
              if (performance.now() - start < waitMs) continue;
            }
            throw error;
          }
          if (bestEffort || error.code !== 'ENOENT') throw error;
          if (performance.now() - start < waitMs) continue;
          if (missingTargetRetries > 0) {
            missingTargetRetries--;
            Atomics.wait(sleep, 0, 0, 15);
            continue;
          }
          throw error;
        }
        if (entries.length === 0) {
          removeDirectory(path, existing);
          if (!existsSync(path)) continue;
        } else if (entries.length === 1) {
          const previous = ownerName.exec(entries[0]);
          if (previous) ownerDirectory = existing;
          const retired = previous && ownerAt(path, entries[0], existing);
          if (
            previous &&
            (bestEffort
              ? !processAlive(Number(previous[1]))
              : retiredOwner(path, entries[0], Number(previous[1])))
          ) {
            try {
              removeOwner(path, entries[0], existing, retired);
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
            }
            removeDirectory(path, existing);
            continue;
          }
        }
      } catch (error) {
        rethrowInspectionError(error, ownerDirectory);
      }
      if (performance.now() - start >= waitMs)
        throw lockTimeoutError(path, readDir);
      Atomics.wait(sleep, 0, 0, 15);
    }
  } finally {
    if (!published && existsSync(claim)) {
      try {
        if (ownerInfo) {
          if (!bestEffort) checkedLocalStat(join(claim, owner), ownerInfo);
          removeOwner(claim, owner, claimInfo, ownerInfo);
        }
        removeDirectory(claim, claimInfo);
      } catch {
        /* A failed unpublished claim cannot block acquisitions. */
      }
    }
  }
}

function hasActiveLockOwner(lockPath) {
  if (!existsSync(lockPath)) return false;
  try {
    const entries = readdirSync(lockPath);
    if (entries.length === 0) return false;
    if (entries.length === 1) {
      const previous = ownerName.exec(entries[0]);
      if (previous && retiredOwner(lockPath, entries[0], Number(previous[1])))
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function pathOperationLock(path, scope = 'version', waitMs = 0, ops) {
  path = resolve(path);
  const key = process.platform === 'win32' ? path.toLowerCase() : path;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
  // All launchers for a Windows user inherit this location. A writable existing
  // install can reside under a parent directory where that user cannot write.
  const local = process.platform === 'win32' && process.env.LOCALAPPDATA;
  const directory = local
    ? join(local, 'AurigaDesktop', 'locks')
    : dirname(path);
  // Respect an active legacy dot-prefixed lock held by an older running binary,
  // while creating new locks without a leading dot to avoid Windows EDR blocks.
  const legacyLock = join(directory, `.auriga-desktop-${scope}-${hash}.lock`);
  const legacyDeadline = performance.now() + waitMs;
  while (hasActiveLockOwner(legacyLock)) {
    if (performance.now() >= legacyDeadline) {
      throw lockTimeoutError(legacyLock);
    }
    Atomics.wait(sleep, 0, 0, 15);
  }
  return acquireOperationLock(
    join(directory, `auriga-desktop-${scope}-${hash}.lock`),
    waitMs,
    ops,
  );
}
