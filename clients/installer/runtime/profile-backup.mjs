import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants } from 'node:os';
import {
  copyProfileSnapshotTree,
  restoreProfileSnapshotTree,
} from './profile-snapshot-tree.mjs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

const diagnostics = new WeakMap();

/** Only errors created here qualify; never serialize arbitrary error properties. */
export function getProfileBackupDiagnostic(error) {
  return diagnostics.get(error) ?? null;
}

export function formatProfileBackupDiagnostic(error) {
  const diagnostic = getProfileBackupDiagnostic(error);
  return diagnostic ? JSON.stringify(diagnostic) : null;
}

const codes = new Set([
  ...Object.keys(constants.errno),
  'ERR_FS_CP_DIR_TO_NON_DIR',
  'ERR_FS_CP_EEXIST',
  'ERR_FS_CP_EINVAL',
  'ERR_FS_CP_FIFO_PIPE',
  'ERR_FS_CP_NON_DIR_TO_DIR',
  'ERR_FS_CP_SOCKET',
  'ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY',
  'ERR_FS_CP_UNKNOWN',
  'ERR_PROFILE_SNAPSHOT_TREE',
]);
const syscalls = new Set([
  'mkdir',
  'rmdir',
  'unlink',
  'scandir',
  'opendir',
  'readdir',
  'lstat',
  'stat',
  'open',
  'write',
  'close',
  'copyfile',
  'cp',
  'readlink',
  'symlink',
  'rename',
  'chmod',
  'utime',
]);

// Never stringify a thrown value, invoke an error getter, or retain an unsafe
// cause. In particular, native and third-party messages can contain credentials.
function own(error, key) {
  try {
    return Object.getOwnPropertyDescriptor(error, key)?.value;
  } catch {
    return undefined;
  }
}

function safePath(value, roots) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  // Node reports Windows fs failures using extended-length paths.
  if (process.platform === 'win32' && /^\\\\\?\\[A-Za-z]:\\/.test(value))
    value = value.slice(4);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f?#]/.test(value) || !isAbsolute(value)) return null;
  for (const [root, alias] of roots) {
    const suffix = relative(root, value);
    if (
      !isAbsolute(suffix) &&
      suffix !== '..' &&
      !suffix.startsWith(`..${sep}`)
    )
      return suffix ? `${alias}/${suffix.split(sep).join('/')}` : alias;
  }
  return null;
}

function backupStep(stage, operation, path, dest, roots, action) {
  try {
    return action();
  } catch (original) {
    const info = own(original, 'info');
    const field = (key) => own(info, key) ?? own(original, key);
    const rawCode = field('code');
    const rawSyscall = field('syscall');
    const code = codes.has(rawCode) ? rawCode : 'UNKNOWN';
    const syscall = syscalls.has(rawSyscall) ? rawSyscall : operation;
    const error = new Error(
      `Profile backup failed [profile_backup.${stage}] (${code})`,
    );
    error.code = 'desktop.profile_backup_failed';
    // Retain only Node fs locations and our fixed module location, never the
    // original header, function names, arguments, host paths or arbitrary frames.
    const location = /profile-backup\.mjs:(\d+):(\d+)/.exec(error.stack ?? '');
    const originalStack = own(original, 'stack');
    const frames =
      typeof originalStack === 'string'
        ? originalStack
            .slice(0, 32768)
            .split('\n')
            .slice(1)
            .map(
              (line) =>
                /^\s+at (?:[^()\r\n]* \()?((?:node:fs|node:internal\/fs\/[a-zA-Z0-9_/-]+):\d{1,8}:\d{1,8})\)?$/.exec(
                  line,
                )?.[1],
            )
            .filter(Boolean)
            .slice(0, 12)
            .map((location) => `    at ${location}`)
        : [];
    const stack = `${error.name}: ${error.message}\n${[
      ...frames,
      `    at profileBackup.${stage} (profile-backup.mjs${location ? `:${location[1]}:${location[2]}` : ''})`,
    ].join('\n')}`;
    error.stack = stack;
    const diagnostic = Object.freeze({
      version: 1,
      stage,
      operation,
      code,
      syscall,
      path: safePath(field('path'), roots) ?? safePath(path, roots),
      dest: safePath(field('dest'), roots) ?? safePath(dest, roots),
      stack: stack.split('\n').slice(1).join('\n'),
    });
    Object.defineProperty(error, 'profileBackupDiagnostic', {
      value: diagnostic,
    });
    diagnostics.set(error, diagnostic);
    throw error;
  }
}

/**
 * Preserve the snapshot publication protocol and fail closed. Windows stores
 * links as metadata beside the copied profile rather than recreating them;
 * use restoreProfileBackup for an explicit restore into a new directory.
 * No dereferencing, error recovery or best-effort success. The caller
 * can supply its existing rename policy; this diagnostic layer never retries.
 * ops is a narrow synchronous filesystem seam for fault-injection tests.
 * Diagnostic paths are relative to named roots, not raw host/user directories.
 */
export function restoreProfileBackup(snapshotDirectory, destination) {
  const snapshot = resolve(snapshotDirectory);
  const label = basename(snapshot);
  const marker = join(snapshot, '.complete');
  const stat = lstatSync(marker);
  if (
    label.endsWith('.partial') ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size > 4096 ||
    readFileSync(marker, 'utf8') !== label
  ) {
    const error = new Error(
      'Profile backup is not a completed published snapshot.',
    );
    error.code = 'ERR_PROFILE_SNAPSHOT_TREE';
    throw error;
  }
  // Explicit new-directory restore only; never used by automatic rollback.
  // Windows junctions bind to this final destination: do not rename it later.
  return restoreProfileSnapshotTree(join(snapshot, 'profile'), destination);
}

export function snapshotProfileBackup({ profile, base, label }, ops = {}) {
  const fs = {
    mkdir: mkdirSync,
    write: writeFileSync,
    rm: rmSync,
    cp:
      process.platform === 'win32'
        ? (from, to) => {
            mkdirSync(partial);
            return copyProfileSnapshotTree(from, to);
          }
        : cpSync,
    rename: renameSync,
    ...ops,
  };
  const finalDir = join(base, label);
  const partial = `${finalDir}.partial`;
  const destination = join(partial, 'profile');
  const roots = [
    [profile, '<profile>'],
    [base, '<backups>'],
  ];
  const step = (stage, op, path, dest, action) =>
    backupStep(stage, op, path, dest, roots, action);
  step('prepare_directory', 'mkdir', base, null, () =>
    fs.mkdir(base, { recursive: true }),
  );
  const ownerMarker = join(base, '.auriga-desktop');
  step('write_owner_marker', 'write', ownerMarker, null, () =>
    fs.write(ownerMarker, 'Auriga Desktop backups\n'),
  );
  step('remove_partial', 'rm', partial, null, () =>
    fs.rm(partial, { recursive: true, force: true }),
  );
  step('copy_profile', 'cp', profile, destination, () =>
    fs.cp(
      profile,
      destination,
      process.platform === 'win32'
        ? {}
        : {
            recursive: true,
            verbatimSymlinks: true,
          },
    ),
  );
  const complete = join(partial, '.complete');
  step('write_complete_marker', 'write', complete, null, () =>
    fs.write(complete, label),
  );
  step('remove_final', 'rm', finalDir, null, () =>
    fs.rm(finalDir, { recursive: true, force: true }),
  );
  step('publish_snapshot', 'rename', partial, finalDir, () =>
    fs.rename(partial, finalDir),
  );
}
