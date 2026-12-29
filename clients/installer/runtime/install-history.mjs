import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
} from 'node:fs';
import { readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';

// Only installer-generated names can enter the retirement namespace. Names
// from the queue, the running process or the journal are never deletion paths.
const version = /^[0-9][a-zA-Z0-9.+-]*-dsh[0-9][a-zA-Z0-9.+-]*-[a-f0-9]{12}$/;
const repair =
  /^\.repair-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.partial)?$/;
const retired = /^\.retired-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function recordTiming(onTiming, stage, start, fields) {
  try {
    onTiming?.({
      stage,
      elapsedMs: Math.round(performance.now() - start),
      ...fields,
    });
  } catch {
    // Observing an installation must never change its outcome.
  }
}

// The install and data roots may live on different volumes. Reject redirected
// subdirectories, including redirects through an intermediate parent.
function ordinaryDirectory(root, path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  if (
    relative(realpathSync.native(root), realpathSync.native(path)) !==
    relative(root, path)
  )
    return;
  return stat;
}

function marker(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() && stat.size <= 4096) return readFileSync(file, 'utf8');
}

function noteFailure(counts, error) {
  counts.failed++;
  if (/^E[A-Z_]{1,30}$/.test(error?.code)) counts.lastCode = error.code;
}

function historyRoots(root, dataHome) {
  return [
    { base: root, path: join(root, 'versions'), kind: 'versions' },
    {
      base: dataHome,
      path: join(dataHome, 'profile-backups', 'auriga'),
      kind: 'backups',
    },
  ];
}

function ownedDirectory({ base, path, kind }) {
  return (
    ordinaryDirectory(base, path) &&
    (kind === 'versions' ||
      marker(join(path, '.auriga-desktop')) === 'Auriga Desktop backups\n')
  );
}

// Called only after committing both pointers and removing the journal. Never
// wait on busy files here. A later transaction can retry an unsuccessful move.
export function retireInstallHistory(root, state, onTiming) {
  const start = performance.now();
  const counts = { versions: 0, backups: 0, failed: 0 };
  for (const dir of historyRoots(root, state.dataHome)) {
    const { path, kind } = dir;
    const retire = (name) => {
      try {
        renameSync(join(path, name), join(path, '.retired-' + randomUUID()));
        counts[kind]++;
      } catch (error) {
        noteFailure(counts, error);
      }
    };
    try {
      if (!ownedDirectory(dir)) continue;
      const names = readdirSync(path);
      if (kind === 'versions') {
        const keep = new Set(
          [state.current, state.previous]
            .filter(Boolean)
            .map((id) => id.toLowerCase()),
        );
        const pending = join(root, 'desktop-pending', 'prepared.json');
        if (lstatSync(pending, { throwIfNoEntry: false })) {
          const prepared = JSON.parse(marker(pending));
          if (!prepared?.packageId || typeof prepared.packageId !== 'string')
            continue;
          keep.add(prepared.packageId.toLowerCase());
        }
        for (const name of names) {
          const id = name.replace(/\.(?:runtime-logs|partial)$/, '');
          if (
            keep.has(id.toLowerCase()) ||
            (!version.test(id) && !repair.test(name))
          )
            continue;
          if (ordinaryDirectory(path, join(path, name))) retire(name);
        }
      } else {
        const backups = [];
        for (const name of names) {
          if (name !== 'initial' && !version.test(name)) continue;
          const full = join(path, name);
          const stat = ordinaryDirectory(path, full);
          if (stat && marker(join(full, '.complete')) === name)
            backups.push({ name, mtime: stat.mtimeMs });
        }
        backups.sort((a, b) => b.mtime - a.mtime);
        for (const { name } of backups.slice(3)) retire(name);
      }
    } catch (error) {
      noteFailure(counts, error);
    }
  }
  recordTiming(onTiming, 'history-retire', start, counts);
}

// Keep only one filesystem operation outstanding. A recursive rm on a whole
// release can queue tens of thousands of requests and delay shutdown. Removing
// individual children lets us stop between operations and resume next launch.
async function removeRetiredTree(base, path, signal) {
  if (signal?.aborted) return false;
  const before = ordinaryDirectory(base, path);
  if (!before) return false;
  const entries = await readdir(path, { withFileTypes: true });
  const after = ordinaryDirectory(base, path);
  if (!after || before.dev !== after.dev || before.ino !== after.ino)
    return false;
  for (const entry of entries) {
    if (signal?.aborted) return false;
    const child = join(path, entry.name);
    if (entry.isSymbolicLink()) await unlink(child);
    else if (entry.isDirectory()) {
      if (!(await removeRetiredTree(base, child, signal))) return false;
    } else await rm(child, { force: true });
  }
  if (signal?.aborted) return false;
  await rmdir(path);
  return true;
}

// The launcher still owns the version and data locks. No live version or
// usable snapshot is ever selected here, even after a crash and re-install.
export async function pruneRetiredHistory(
  root,
  dataHome,
  { signal, onTiming, current, previous } = {},
) {
  const start = performance.now();
  const counts = { removed: 0, failed: 0 };
  const keep = new Set(
    [current, previous]
      .filter((id) => typeof id === 'string')
      .map((id) => id.toLowerCase()),
  );
  for (const dir of historyRoots(root, dataHome)) {
    try {
      if (signal?.aborted || !ownedDirectory(dir)) continue;
      for (const name of await readdir(dir.path)) {
        if (signal?.aborted) break;
        if (!retired.test(name) || keep.has(name.toLowerCase())) continue;
        try {
          if (await removeRetiredTree(dir.base, join(dir.path, name), signal))
            counts.removed++;
        } catch (error) {
          noteFailure(counts, error);
        }
      }
    } catch (error) {
      noteFailure(counts, error);
    }
  }
  if (counts.removed || counts.failed || signal?.aborted)
    recordTiming(onTiming, 'history-prune', start, {
      ...counts,
      interrupted: !!signal?.aborted,
    });
}
