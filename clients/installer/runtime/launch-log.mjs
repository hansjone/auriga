import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  assertLocalPath,
  checkedLocalStat,
  hostTime,
  sameFileIdentity,
} from './host-lock.mjs';
import { acquireOperationLock } from './operation-lock.mjs';
import { systemTool } from './system-tools.mjs';

export const LAUNCH_LOG_MAX_BYTES = 1024 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_SUMMARY_EVENTS = 64;
const MAX_RECORD_CHARS = 1024;
// A single Win32 path-identity check and lock cleanup can consume 150 ms.
// Keep retries bounded while allowing short-lived Windows holders to release.
const LOCK_WAIT_MS = process.platform === 'win32' ? 500 : 150;
const LOCK_POLL_MS = 10;
const MAX_COUNTER_BYTES = 256;
const lockWaitBuffer = new Int32Array(new SharedArrayBuffer(4));
const NO_FOLLOW = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const POSIX = process.platform !== 'win32';

const stages = new Set([
  'singleton',
  'ntfs_check',
  'release_verify',
  'pending_update',
  'guardian_prepare',
  'shell_auth_start',
  'dsh_supervise',
  'dsh_cleanup',
  'dsh_spawn',
  'dsh_exit',
  'launch_complete',
  'launch_failed',
]);
const phases = new Set(['start', 'ok', 'fail', 'exit']);
const codeReasons = new Map([
  ['desktop.in_use', 'instance_running'],
  ['EEXIST', 'lock_busy'],
  ['EACCES', 'permission_denied'],
  ['EPERM', 'permission_denied'],
  ['desktop.lock_access_denied', 'permission_denied'],
  ['desktop.data_home_access_denied', 'permission_denied'],
  ['desktop.data_home_not_writable', 'permission_denied'],
  ['desktop.python_runtime_modified', 'python_runtime_modified'],
  ['EBUSY', 'file_busy'],
  ['ENOENT', 'file_missing'],
  ['ENOTDIR', 'invalid_path'],
  ['ELOOP', 'unsafe_path'],
  ['ENOSPC', 'disk_full'],
  ['EROFS', 'read_only_filesystem'],
  ['EADDRINUSE', 'port_in_use'],
  ['EADDRNOTAVAIL', 'address_unavailable'],
  ['EAI_AGAIN', 'network_unavailable'],
  ['ENETUNREACH', 'network_unavailable'],
  ['EHOSTUNREACH', 'network_unavailable'],
  ['ENOTFOUND', 'network_unavailable'],
  ['ECONNREFUSED', 'connection_refused'],
  ['ECONNRESET', 'connection_reset'],
  ['EPIPE', 'connection_closed'],
  ['ETIMEDOUT', 'timeout'],
  ['ERR_MODULE_NOT_FOUND', 'component_missing'],
  ['desktop.pending_incomplete', 'update_incomplete'],
  ['desktop.release_invalid', 'update_invalid'],
  ['desktop.archive_invalid', 'update_invalid'],
  ['desktop.package_invalid', 'update_invalid'],
  ['desktop.extract_failed', 'update_extract_failed'],
  ['desktop.release_withdrawn', 'update_withdrawn'],
  ['desktop.release_replaced', 'update_replaced'],
  ['desktop.update_unconfigured', 'update_not_configured'],
  ['desktop.smoke_failed', 'update_smoke_failed'],
  ['desktop.https_migration_failed', 'https_migration_failed'],
  ['desktop.https_identity_mismatch', 'https_identity_mismatch'],
  ['desktop.strict_proxy_invalid', 'strict_proxy_invalid'],
  ['desktop.strict_proxy_unavailable', 'strict_proxy_unavailable'],
  ['desktop.strict_proxy_port', 'strict_proxy_port'],
  ['desktop.strict_proxy_restart', 'strict_proxy_restart'],
]);
// Exact literals from the runtime and older installed Supervisors. The input
// text selects a constant; none of the text itself goes to the sink.
const knownMessages = new Map([
  ['guardian already running', 'instance_running'],
  ['desktop session busy', 'lock_busy'],
  ['supervisor changed', 'lock_busy'],
  ['unknown supervisor lock', 'lock_invalid'],
  ['invalid desktop session lock', 'lock_invalid'],
  ['invalid local drive', 'local_volume_required'],
  ['only local fixed NTFS volumes are supported', 'ntfs_required'],
  ['only local fixed volumes are supported', 'local_volume_required'],
  ['local absolute path required', 'local_volume_required'],
  ['unable to resolve local volume', 'local_volume_required'],
  ['reparse point rejected', 'unsafe_path'],
  ['guardian path contains a link', 'unsafe_path'],
  ['guardian path alias', 'unsafe_path'],
  ['invalid guardian state', 'guardian_state_invalid'],
  ['invalid guardian identity or state', 'guardian_state_invalid'],
  ['invalid pending isolation', 'guardian_state_invalid'],
  ['guardian transition rejected', 'guardian_state_invalid'],
  ['ambiguous isolation recovery', 'guardian_isolation_failed'],
  ['shared view not cleared', 'guardian_isolation_failed'],
  [
    'pending isolation must recover before activation',
    'guardian_isolation_failed',
  ],
  ['unowned shared view; startup blocked', 'guardian_isolation_failed'],
  ['writers remain alive', 'guardian_writers_alive'],
  ['DSH tree still running', 'guardian_writers_alive'],
  ['owned processes remain alive', 'guardian_writers_alive'],
  ['owned process tree stop failed', 'guardian_writers_alive'],
  ['managed process identity unavailable', 'guardian_process_probe_failed'],
  ['incomplete Windows process inventory', 'guardian_process_probe_failed'],
  [
    'unknown stale lock owner; refusing recovery',
    'guardian_lock_owner_unknown',
  ],
  ['unknown incomplete lock contents', 'guardian_lock_incomplete'],
  ['stale lock changed', 'guardian_lock_changed'],
  ['lock owner changed', 'guardian_lock_changed'],
  ['DSH exited before process identity was recorded', 'dsh_spawn_failed'],
]);
const stageFailures = new Map([
  ['ntfs_check', 'volume_check_failed'],
  ['release_verify', 'release_invalid'],
  ['pending_update', 'update_failed'],
  ['guardian_prepare', 'guardian_prepare_failed'],
  ['shell_auth_start', 'broker_start_failed'],
  ['dsh_spawn', 'dsh_spawn_failed'],
  ['dsh_supervise', 'dsh_supervision_failed'],
  ['dsh_cleanup', 'dsh_supervision_failed'],
]);
const failureReasons = new Set([
  ...codeReasons.values(),
  ...knownMessages.values(),
  ...stageFailures.values(),
  'unexpected_failure',
  'lock_access_denied',
  'dsh_start_timeout',
  'dsh_stop_timeout',
  'dsh_nonzero_exit',
  'dsh_signaled',
  'vault_acl_failed',
]);
// Tray.test verifies that Tray.cs accepts the same finite vocabulary.
export const LAUNCH_FAILURE_CODES = Object.freeze([
  ...codeReasons.keys(),
  ...failureReasons,
]);
const reasons = new Set([
  ...failureReasons,
  'version_lock',
  'probe_skipped',
  'update_applied',
  'no_update_applied',
  'update_rolled_back',
  'guardian_isolated',
  'broker_not_configured',
  'stop_requested',
  'dsh_exited',
  'dsh_restart',
  'dsh_isolation_restart',
]);
const signals = new Set([
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGHUP',
  'SIGILL',
  'SIGINT',
  'SIGKILL',
  'SIGQUIT',
  'SIGSEGV',
  'SIGTERM',
  'SIGTRAP',
  'SIGUSR1',
  'SIGUSR2',
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isoTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const isIsoTime = (value) =>
  typeof value === 'string' &&
  isoTime.test(value) &&
  Number.isFinite(Date.parse(value));
const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
const isBootId = (value) =>
  typeof value === 'string' && /^[a-z0-9_.:-]{1,80}$/i.test(value);
const isMonotonicNs = (value) =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,19})$/.test(value);
const isVersion = (value) =>
  typeof value === 'string' && value.length <= 64 && versionPattern.test(value);

const isDetailToken = (value) =>
  typeof value === 'string' && /^[a-z0-9_:|.-]{1,120}$/i.test(value);

export function classifyLaunchError(error, stage) {
  const fallback = stageFailures.get(stage) ?? 'unexpected_failure';
  try {
    const ownValue = (key) =>
      Object.getOwnPropertyDescriptor(error, key)?.value;
    const helperDetail = ownValue('helperDetail');
    const detailField = isDetailToken(helperDetail)
      ? { detail: helperDetail }
      : {};
    const code = ownValue('code');
    if (codeReasons.has(code)) {
      const reason =
        code === 'ETIMEDOUT' && stage === 'dsh_spawn'
          ? 'dsh_start_timeout'
          : codeReasons.get(code);
      return { reason, code, ...detailField };
    }
    const message = ownValue('message');
    if (
      stage === 'shell_auth_start' &&
      typeof message === 'string' &&
      (/secure failed \(secure:[a-z_]+\)|\bsecure:[a-z_]+\b/.test(message) ||
        /wrong directory owner|vault key permissions/.test(message))
    )
      return { reason: 'vault_acl_failed', ...detailField };
    const reason = knownMessages.get(message) ?? fallback;
    return reason === 'instance_running'
      ? { reason, code: 'desktop.in_use', ...detailField }
      : { reason, ...detailField };
  } catch {
    return { reason: fallback };
  }
}

function safeRecord(value) {
  if (!value || typeof value !== 'object') return null;
  const {
    ts,
    started_at,
    launch_id,
    launch_seq,
    boot_epoch,
    started_mono_ns,
    stage,
    phase,
    duration_ms,
    reason,
    code,
    startup_stage,
    auth_failure,
    detail,
    exit_code,
    signal,
    version,
    pid,
  } = value;
  if (
    !isIsoTime(ts) ||
    typeof launch_id !== 'string' ||
    !uuid.test(launch_id) ||
    !stages.has(stage) ||
    !phases.has(phase) ||
    !nonnegative(duration_ms) ||
    !nonnegative(pid) ||
    pid === 0
  )
    return null;
  return {
    ts,
    ...(isIsoTime(started_at) && { started_at }),
    launch_id,
    ...(Number.isSafeInteger(launch_seq) && launch_seq > 0 && { launch_seq }),
    ...(isMonotonicNs(started_mono_ns) && {
      started_mono_ns,
      ...(nonnegative(boot_epoch) && boot_epoch > 0 && { boot_epoch }),
    }),
    stage,
    phase,
    duration_ms,
    ...(reasons.has(reason) && { reason }),
    ...(codeReasons.has(code) && { code }),
    ...(isDetailToken(startup_stage) && { startup_stage }),
    ...(isDetailToken(auth_failure) && { auth_failure }),
    ...(isDetailToken(detail) && { detail }),
    ...(Number.isSafeInteger(exit_code) && { exit_code }),
    ...(signals.has(signal) && { signal }),
    ...(isVersion(version) && { version }),
    pid,
  };
}

export function launchLogPath(dataHome) {
  return typeof dataHome === 'string' && isAbsolute(dataHome)
    ? join(dataHome, 'auriga', 'logs', 'desktop-launch.jsonl')
    : null;
}

function logStat(file, expected) {
  // On Windows both the active file and the rotated file can have distinct
  // 64-bit NTFS identities that round to the same JavaScript number.
  const info = checkedLocalStat(file, expected, { bigint: true });
  if (
    info &&
    (!info.isFile() ||
      info.nlink !== 1n ||
      (POSIX &&
        (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n)))
  )
    throw new Error('unsafe launch log');
  return info;
}

function checkedHandle(file, flags, action, expected) {
  const fd = openSync(file, flags | NO_FOLLOW, 0o600);
  try {
    const info = fstatSync(fd, { bigint: true });
    const current = logStat(file, expected);
    if (!sameFileIdentity(info, current) || info.nlink !== 1n)
      throw new Error('launch log changed');
    if (POSIX && flags & constants.O_EXCL && (info.mode & 0o777n) !== 0o600n)
      fchmodSync(fd, 0o600);
    return action(fd, info);
  } finally {
    closeSync(fd);
  }
}

function makeDirectory(directory) {
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function prepareDirectory(directory) {
  assertLocalPath(directory);
  let info = lstatSync(directory, { throwIfNoEntry: false });
  if (!info) {
    // Do not recreate a data home that a concurrent uninstall just detached.
    makeDirectory(dirname(directory));
    assertLocalPath(dirname(directory));
    makeDirectory(directory);
    assertLocalPath(directory);
    info = lstatSync(directory);
  }
  if (!info.isDirectory() || (POSIX && info.uid !== process.getuid()))
    throw new Error('unsafe launch log directory');
  // Windows uses the data-home ACL inherited by the directory.
  if (!POSIX || (info.mode & 0o777) === 0o700) return info;
  const fd = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | NO_FOLLOW,
  );
  try {
    const opened = fstatSync(fd);
    if (!sameFileIdentity(opened, info))
      throw new Error('launch log directory changed');
    fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
  return info;
}

function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, null);
    if (written <= 0) throw new Error('launch log write made no progress');
    offset += written;
  }
}

function retainedLaunchCounter(file) {
  let seq = 0;
  let epoch = 0;
  // Recovery scans both bounded files because old launchers can fill the tails
  // with lower sequences after a more recent attempt has stopped logging.
  for (const path of [file, `${file}.1`]) {
    const info = logStat(path);
    if (!info) continue;
    for (const { launch_seq, boot_epoch } of readLog(
      path,
      info,
      LAUNCH_LOG_MAX_BYTES,
      true,
    ).records) {
      seq = Math.max(seq, launch_seq ?? 0);
      epoch = Math.max(epoch, boot_epoch ?? 0);
    }
  }
  return { seq, epoch };
}

function acquireLaunchLogLock(path, expectedParent) {
  const deadline = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return acquireOperationLock(path, 0, {
        bestEffort: true,
        expectedParent,
      });
    } catch (error) {
      const remaining = deadline - performance.now();
      // The target can disappear between the rename and its identity check
      // when the other process releases the lock.
      if (
        remaining <= 0 ||
        (error.code !== 'desktop.in_use' &&
          error.code !== 'desktop.lock_released')
      )
        throw error;
      Atomics.wait(lockWaitBuffer, 0, 0, Math.min(LOCK_POLL_MS, remaining));
      if (performance.now() >= deadline) throw error;
    }
  }
}

function withLaunchLogLock(file, run) {
  const directory = dirname(file);
  const directoryInfo = prepareDirectory(directory);
  const guard = () => {
    if (!checkedLocalStat(directory, directoryInfo)?.isDirectory())
      throw new Error('launch log directory changed');
  };
  // A rejected launch can log alongside the current owner. Use the same lock
  // for sequence allocation, rotation and append.
  const unlock = acquireLaunchLogLock(
    join(directory, '.desktop-launch.lock'),
    directoryInfo,
  );
  try {
    guard();
    return run(guard);
  } finally {
    unlock();
  }
}

function readLaunchCounter(file, expected) {
  if (!expected) return undefined;
  return checkedHandle(
    file,
    constants.O_RDONLY,
    (fd, { size }) => {
      if (!size || size > MAX_COUNTER_BYTES) return undefined;
      const text = readBytes(fd, Number(size), 0).toString('utf8');
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        return undefined;
      }
      // Older versions stored only the sequence as a decimal integer.
      if (nonnegative(value)) return { seq: value };
      if (
        nonnegative(value?.seq) &&
        nonnegative(value?.epoch) &&
        value.epoch > 0 &&
        (value.bootId === null || isBootId(value.bootId))
      )
        return { seq: value.seq, epoch: value.epoch, bootId: value.bootId };
      return undefined;
    },
    expected,
  );
}

function allocateLaunchOrder(file, bootId) {
  return withLaunchLogLock(file, (guard) => {
    const counter = join(dirname(file), 'desktop-launch.seq');
    const previous = logStat(counter);
    const stored = readLaunchCounter(counter, previous);
    const last = stored?.epoch ? stored : retainedLaunchCounter(file);
    const seq = Math.max(stored?.seq ?? 0, last.seq) + 1;
    const epoch =
      last.bootId && bootId !== last.bootId ? last.epoch + 1 : last.epoch || 1;
    if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(epoch))
      throw new Error('launch order exhausted');
    // Close the fully written replacement before publishing it. An interrupted
    // write leaves the previous high-water mark readable.
    const temporary = `${counter}.${randomUUID()}.tmp`;
    let staged;
    try {
      guard();
      checkedHandle(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        (fd, info) => {
          staged = info;
          guard();
          writeAll(
            fd,
            Buffer.from(JSON.stringify({ seq, bootId, epoch }) + '\n'),
          );
          fsyncSync(fd);
        },
      );
      guard();
      logStat(temporary, staged);
      if (logStat(counter, previous) && !previous)
        throw new Error('launch sequence file appeared');
      renameSync(temporary, counter);
      staged = undefined;
      return { seq, epoch };
    } finally {
      if (staged) {
        guard();
        logStat(temporary, staged);
        unlinkSync(temporary);
      }
    }
  });
}

function appendRecord(file, record) {
  withLaunchLogLock(file, (guard) => {
    const backup = `${file}.1`;
    const current = logStat(file);
    let previous = logStat(backup);
    const bytes = Buffer.from(JSON.stringify(record) + '\n');
    if (previous?.size > LAUNCH_LOG_MAX_BYTES) {
      guard();
      logStat(backup, previous);
      unlinkSync(backup);
      previous = undefined;
    }
    if (
      current &&
      Number(current.size) + bytes.length <= LAUNCH_LOG_MAX_BYTES
    ) {
      const appended = checkedHandle(
        file,
        constants.O_RDWR | constants.O_APPEND,
        (fd, info) => {
          const size = Number(info.size);
          const lastByte = Buffer.alloc(1, 10);
          if (size && readSync(fd, lastByte, 0, 1, size - 1) !== 1)
            throw new Error('launch log tail changed');
          const separator = lastByte[0] !== 10;
          if (size + bytes.length + Number(separator) > LAUNCH_LOG_MAX_BYTES)
            return false;
          guard();
          logStat(file, info);
          if (separator) writeAll(fd, Buffer.from('\n'));
          writeAll(fd, bytes);
          return true;
        },
        current,
      );
      if (appended) return;
    }
    guard();
    if (current) {
      const beforeRotation = logStat(file, current);
      if (beforeRotation.size > LAUNCH_LOG_MAX_BYTES) unlinkSync(file);
      else {
        if (logStat(backup, previous) && !previous)
          throw new Error('launch log backup appeared');
        renameSync(file, backup);
      }
    }
    guard();
    checkedHandle(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      (fd, info) => {
        guard();
        logStat(file, info);
        writeAll(fd, bytes);
      },
    );
  });
}

function existingLogPath(dataHome) {
  try {
    // Only an existing installation data home can receive diagnostics.
    const candidate = launchLogPath(dataHome);
    if (!candidate) return undefined;
    assertLocalPath(dataHome);
    if (lstatSync(dataHome).isDirectory()) return candidate;
  } catch {
    // A missing or unsafe diagnostic path must not affect the launch.
  }
  return undefined;
}

let cachedBootId;
function systemBootId() {
  if (cachedBootId) return cachedBootId;
  if (process.platform === 'linux') return (cachedBootId = hostTime().bootId);

  const options = {
    encoding: 'utf8',
    timeout: 150,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  if (process.platform === 'darwin')
    return (cachedBootId = execFileSync(
      '/usr/sbin/sysctl',
      ['-n', 'kern.bootsessionuuid'],
      options,
    ).trim());
  if (process.platform === 'win32') {
    // The registry boot counter is independent of wall-clock adjustments.
    const result = execFileSync(
      systemTool('reg'),
      [
        'query',
        'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters',
        '/v',
        'BootId',
      ],
      options,
    );
    const id = /^\s*BootId\s+REG_DWORD\s+0x([a-f\d]{1,8})\s*$/im.exec(
      result,
    )?.[1];
    if (id) return (cachedBootId = `win-${id.toLowerCase()}`);
  }
  return undefined;
}

function getBootId(readBootId) {
  try {
    const id = readBootId();
    return isBootId(id) ? id : null;
  } catch {
    return null;
  }
}

export function createLaunchLogger(
  dataHome,
  { monotonicNs = () => process.hrtime.bigint(), bootId = systemBootId } = {},
) {
  const startedMonoNs = monotonicNs().toString();
  const startedAt = new Date().toISOString();
  const initialFile = existingLogPath(dataHome);
  let launchId,
    order,
    file = initialFile,
    version;
  if (initialFile && isMonotonicNs(startedMonoNs)) {
    try {
      const currentBootId = getBootId(bootId);
      // An unknown boot can log without claiming a persistent sequence or epoch.
      order =
        currentBootId === null
          ? {}
          : allocateLaunchOrder(initialFile, currentBootId);
    } catch {
      // Without an allocated sequence this attempt stays silent.
    }
  }
  return {
    setDataHome(dataHome) {
      file = existingLogPath(dataHome);
    },
    setVersion(value) {
      version = isVersion(value) ? value : undefined;
    },
    start(stage, reason) {
      const start = performance.now();
      const write = (phase, details, end = performance.now()) => {
        try {
          if (!order || file !== initialFile) return;
          launchId ??= randomUUID();
          const {
            reason,
            code,
            startup_stage,
            auth_failure,
            detail,
            exit_code,
            signal,
          } = details ?? {};
          const record = safeRecord({
            ts: new Date().toISOString(),
            started_at: startedAt,
            launch_id: launchId,
            launch_seq: order.seq,
            boot_epoch: order.epoch,
            started_mono_ns: startedMonoNs,
            stage,
            phase,
            duration_ms: phase === 'start' ? 0 : Math.floor(end - start),
            reason,
            code,
            startup_stage,
            auth_failure,
            detail,
            exit_code,
            signal,
            version,
            pid: process.pid,
          });
          if (record) appendRecord(file, record);
        } catch {
          // Logging must never replace a launch result or exception.
        }
      };
      if (stage !== 'launch_complete' && stage !== 'launch_failed')
        write('start', { reason });
      return write;
    },
  };
}

function readableLog(file) {
  try {
    return logStat(file) ?? null;
  } catch {
    return null;
  }
}

function readBytes(fd, length, offset) {
  const bytes = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const count = readSync(fd, bytes, read, length - read, offset + read);
    if (!count) throw new Error('launch log changed during read');
    read += count;
  }
  return bytes;
}

function readLog(file, expected, limit, includeUnterminated = false) {
  return checkedHandle(
    file,
    constants.O_RDONLY,
    (fd, info) => {
      const size = Number(info.size);
      const length = Math.min(size, limit);
      const offset = size - length;
      const lines = readBytes(fd, length, offset).toString('utf8').split('\n');
      // The writer also reserves sequences from complete JSON at EOF: a
      // subsequent append may repair its missing final newline.
      if (!includeUnterminated) lines.pop();
      if (offset) lines.shift();
      const records = [];
      for (const line of lines) {
        if (line[0] !== '{' || line.length > MAX_RECORD_CHARS) continue;
        try {
          const record = safeRecord(JSON.parse(line));
          if (record) records.push(record);
        } catch {
          // A malformed record does not hide later complete records.
        }
      }
      return { info, records };
    },
    expected,
  );
}

function readTail(file) {
  try {
    const expected = readableLog(file);
    return expected ? readLog(file, expected, TAIL_BYTES) : null;
  } catch {
    return null;
  }
}

function recentRecords(file) {
  const backupPath = `${file}.1`;
  let active, backup;
  // A rotation can happen between opening the two files, or leave the active
  // name absent for a moment. Retry the whole snapshot once in either case.
  for (let attempt = 0; attempt < 2; attempt++) {
    backup = readTail(backupPath);
    active = readTail(file);
    const currentBackup = readableLog(backupPath);
    if (
      sameFileIdentity(active?.info, readableLog(file)) &&
      (sameFileIdentity(backup?.info, currentBackup) ||
        (!backup && !currentBackup))
    )
      break;
  }
  if (sameFileIdentity(backup?.info, active?.info)) backup = null;
  return [...(backup?.records ?? []), ...(active?.records ?? [])];
}

function lastLaunchFailure(entries) {
  let index = entries.findLastIndex(({ phase }) => phase === 'fail');
  let failure = entries[index];
  if (failure?.stage === 'launch_failed') {
    const previous = entries.findLastIndex(
      (entry, i) => i < index && entry.phase === 'fail',
    );
    const detail = entries[previous];
    if (
      detail &&
      (failure.reason === detail.reason ||
        (failure.reason === 'dsh_nonzero_exit' && detail.stage === 'dsh_exit'))
    ) {
      index = previous;
      failure = detail;
    }
  }
  if (failure?.stage === 'dsh_supervise') {
    for (let i = index - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.stage === 'dsh_supervise') break;
      if (entry.phase !== 'fail') continue;
      // Spawn and registration failures abort the current supervision call.
      if (entry.stage === 'dsh_spawn') return entry;
      if (
        entry.stage === 'dsh_exit' &&
        failure.code &&
        entry.code === failure.code
      )
        return entry;
    }
  }
  return failure;
}

function certainLaunchOrder(id, events) {
  let latest;
  for (const event of events) {
    if (!event.boot_epoch) continue;
    const order = [
      event.boot_epoch,
      BigInt(event.started_mono_ns),
      event.launch_seq ?? 0,
      id,
    ];
    if (!latest || isLaterLaunch(order, latest)) latest = order;
  }
  return latest;
}

function legacyLaunchOrder(id, events) {
  let seq = 0;
  let startedAt;
  let firstEvent = events[0].ts;
  for (const event of events) {
    seq = Math.max(seq, event.launch_seq ?? 0);
    if (event.started_at && (!startedAt || event.started_at < startedAt))
      startedAt = event.started_at;
    if (event.ts < firstEvent) firstEvent = event.ts;
  }
  return [seq, Date.parse(startedAt ?? firstEvent), id];
}

function isLaterLaunch(order, previous) {
  for (let i = 0; i < order.length; i++) {
    if (order[i] !== previous[i]) return order[i] > previous[i];
  }
  return false;
}

export function readRecentLaunch(file) {
  if (!file) return null;
  const attempts = new Map();
  for (const [position, entry] of recentRecords(file).entries()) {
    const id = entry.launch_id;
    if (!attempts.has(id))
      attempts.set(id, {
        entries: [],
        lastFailureIndex: -1,
        completedIndex: -1,
      });
    const attempt = attempts.get(id);
    attempt.entries.push(entry);
    attempt.position = position;
    if (entry.phase === 'fail') attempt.lastFailureIndex = position;
    if (entry.stage === 'launch_complete' && entry.phase === 'ok')
      attempt.completedIndex = position;
  }
  let latestCertain, latestCertainFailure;
  let latestUncertain, latestUncertainFailure, latestLegacy;
  let latestCertainCompletedIndex = -1;
  let hasUnknownBoot = false;
  for (const [id, attempt] of attempts) {
    const { entries, position, lastFailureIndex } = attempt;
    const failure = lastLaunchFailure(entries);
    const summary = { ...attempt, failure };
    const certainOrder = certainLaunchOrder(id, entries);
    if (certainOrder) {
      if (attempt.completedIndex > latestCertainCompletedIndex)
        latestCertainCompletedIndex = attempt.completedIndex;
      if (!latestCertain || isLaterLaunch(certainOrder, latestCertain.order))
        latestCertain = { ...summary, order: certainOrder };
      if (
        failure &&
        (!latestCertainFailure ||
          lastFailureIndex > latestCertainFailure.lastFailureIndex)
      )
        latestCertainFailure = summary;
      continue;
    }
    if (!latestUncertain || position > latestUncertain.position)
      latestUncertain = summary;
    if (
      failure &&
      (!latestUncertainFailure ||
        lastFailureIndex > latestUncertainFailure.lastFailureIndex)
    )
      latestUncertainFailure = summary;
    // A monotonic sample without an epoch identifies a new-format unknown boot.
    if (entries.some((entry) => entry.started_mono_ns !== undefined)) {
      hasUnknownBoot = true;
    } else {
      const order = legacyLaunchOrder(id, entries);
      if (!latestLegacy || isLaterLaunch(order, latestLegacy.order))
        latestLegacy = { ...summary, order };
    }
  }
  const orderUncertain = Boolean(
    latestUncertain && (latestCertain || hasUnknownBoot),
  );
  let selected = latestCertain ?? latestLegacy;
  if (orderUncertain) {
    selected =
      latestUncertainFailure &&
      (!latestCertainFailure ||
        latestUncertainFailure.lastFailureIndex >
          latestCertainFailure.lastFailureIndex) &&
      latestUncertainFailure.lastFailureIndex > latestCertainCompletedIndex
        ? latestUncertainFailure
        : (latestCertain ?? latestUncertainFailure ?? latestUncertain);
  }
  if (!selected) return null;
  const { entries, failure } = selected;
  return {
    launch_id: entries[0].launch_id,
    stages: entries.slice(-MAX_SUMMARY_EVENTS),
    orderUncertain,
    lastFailure: failure
      ? {
          stage: failure.stage,
          ...(failure.reason && { reason: failure.reason }),
          ...(failure.code && { code: failure.code }),
        }
      : null,
  };
}
