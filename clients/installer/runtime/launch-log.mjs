import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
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
import { assertLocalPath } from './host-lock.mjs';
import { acquireOperationLock } from './operation-lock.mjs';

export const LAUNCH_LOG_MAX_BYTES = 1024 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_SUMMARY_EVENTS = 64;
const MAX_RECORD_CHARS = 1024;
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
]);
const reasons = new Set([
  ...codeReasons.values(),
  ...knownMessages.values(),
  ...stageFailures.values(),
  'unexpected_failure',
  'version_lock',
  'update_applied',
  'no_update_applied',
  'update_rolled_back',
  'guardian_isolated',
  'broker_not_configured',
  'stop_requested',
  'dsh_start_timeout',
  'dsh_stop_timeout',
  'dsh_nonzero_exit',
  'dsh_signaled',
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
const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
const isVersion = (value) =>
  typeof value === 'string' && value.length <= 64 && versionPattern.test(value);

export function classifyLaunchError(error, stage) {
  const fallback = stageFailures.get(stage) ?? 'unexpected_failure';
  try {
    const ownValue = (key) =>
      Object.getOwnPropertyDescriptor(error, key)?.value;
    const code = ownValue('code');
    if (codeReasons.has(code)) {
      const reason =
        code === 'ETIMEDOUT' && stage === 'dsh_spawn'
          ? 'dsh_start_timeout'
          : codeReasons.get(code);
      return { reason, code };
    }
    return { reason: knownMessages.get(ownValue('message')) ?? fallback };
  } catch {
    return { reason: fallback };
  }
}

function safeRecord(value) {
  if (!value || typeof value !== 'object') return null;
  const {
    ts,
    launch_id,
    stage,
    phase,
    duration_ms,
    reason,
    code,
    exit_code,
    signal,
    version,
    pid,
  } = value;
  if (
    typeof ts !== 'string' ||
    !isoTime.test(ts) ||
    !Number.isFinite(Date.parse(ts)) ||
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
    launch_id,
    stage,
    phase,
    duration_ms,
    ...(reasons.has(reason) && { reason }),
    ...(codeReasons.has(code) && { code }),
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

function logStat(file) {
  assertLocalPath(file);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (
    info &&
    (!info.isFile() ||
      info.nlink !== 1 ||
      (POSIX && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)))
  )
    throw new Error('unsafe launch log');
  return info;
}

function checkedHandle(file, flags, action) {
  const fd = openSync(file, flags | NO_FOLLOW, 0o600);
  try {
    const info = fstatSync(fd);
    const current = logStat(file);
    if (
      !current ||
      info.dev !== current.dev ||
      info.ino !== current.ino ||
      info.nlink !== 1
    )
      throw new Error('launch log changed');
    if (POSIX && flags & constants.O_EXCL && (info.mode & 0o777) !== 0o600)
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
  if (!POSIX || (info.mode & 0o777) === 0o700) return;
  const fd = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | NO_FOLLOW,
  );
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== info.dev || opened.ino !== info.ino)
      throw new Error('launch log directory changed');
    fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
}

function appendRecord(file, record) {
  const directory = dirname(file);
  prepareDirectory(directory);
  // A rejected launch may log concurrently with the running owner. Keep the
  // size check, rotation and append under one best-effort lock, without waits.
  const unlock = acquireOperationLock(
    join(directory, '.desktop-launch.lock'),
    0,
    { bestEffort: true },
  );
  try {
    const bytes = Buffer.from(JSON.stringify(record) + '\n');
    const backup = `${file}.1`;
    const current = logStat(file);
    const previous = logStat(backup);
    if (previous?.size > LAUNCH_LOG_MAX_BYTES) unlinkSync(backup);
    let flags = constants.O_WRONLY | constants.O_APPEND;
    if (!current || current.size + bytes.length > LAUNCH_LOG_MAX_BYTES) {
      if (current?.size > LAUNCH_LOG_MAX_BYTES) unlinkSync(file);
      else if (current) renameSync(file, backup);
      flags |= constants.O_CREAT | constants.O_EXCL;
    }
    checkedHandle(file, flags, (fd, info) => {
      if (info.size + bytes.length <= LAUNCH_LOG_MAX_BYTES)
        writeSync(fd, bytes);
    });
  } finally {
    unlock();
  }
}

export function createLaunchLogger() {
  let launchId, file, version;
  return {
    setDataHome(dataHome) {
      file = undefined;
      try {
        // Only an existing installation data home can receive diagnostics.
        const candidate = launchLogPath(dataHome);
        if (!candidate) return;
        assertLocalPath(dataHome);
        if (lstatSync(dataHome).isDirectory()) file = candidate;
      } catch {
        // A missing or unsafe diagnostic path must not affect the launch.
      }
    },
    setVersion(value) {
      version = isVersion(value) ? value : undefined;
    },
    start(stage, reason) {
      const start = performance.now();
      const write = (phase, details, end = performance.now()) => {
        try {
          if (!file) return;
          launchId ??= randomUUID();
          const { reason, code, exit_code, signal } = details ?? {};
          const record = safeRecord({
            ts: new Date().toISOString(),
            launch_id: launchId,
            stage,
            phase,
            duration_ms: phase === 'start' ? 0 : Math.floor(end - start),
            reason,
            code,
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

function readTail(file) {
  try {
    if (!logStat(file)) return null;
    return checkedHandle(file, constants.O_RDONLY, (fd, { size, dev, ino }) => {
      const bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
      const offset = size - bytes.length;
      const read = readSync(fd, bytes, 0, bytes.length, offset);
      const lines = bytes.toString('utf8', 0, read).split('\n');
      lines.pop(); // Ignore incomplete records, including an interrupted append.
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
      return { dev, ino, records };
    });
  } catch {
    return null;
  }
}

export function readRecentLaunch(file) {
  if (!file) return null;
  // Read the active name first so rotation during the read cannot hide its tail.
  let active = readTail(file);
  const backup = readTail(`${file}.1`);
  if (
    active &&
    backup &&
    active.dev === backup.dev &&
    active.ino === backup.ino
  )
    active = readTail(file);
  const records = [...(backup?.records ?? []), ...(active?.records ?? [])];
  const latest =
    records.findLast(
      ({ stage, phase, reason }) =>
        stage === 'singleton' && phase === 'start' && reason === 'version_lock',
    ) ?? records.at(-1);
  if (!latest) return null;
  const entries = records.filter(
    ({ launch_id }) => launch_id === latest.launch_id,
  );
  const last = entries.findLast(({ phase }) => phase === 'fail');
  const detail = entries.findLast(
    ({ phase, stage }) => phase === 'fail' && stage !== 'launch_failed',
  );
  // Prefer the failed operation over the terminal echo of the same failure.
  const failure =
    last?.stage === 'launch_failed' &&
    detail &&
    (last.reason === detail.reason ||
      (last.reason === 'dsh_nonzero_exit' && detail.stage === 'dsh_exit'))
      ? detail
      : last;
  return {
    launch_id: latest.launch_id,
    stages: entries.slice(-MAX_SUMMARY_EVENTS),
    lastFailure: failure
      ? {
          stage: failure.stage,
          ...(failure.reason && { reason: failure.reason }),
          ...(failure.code && { code: failure.code }),
        }
      : null,
  };
}
