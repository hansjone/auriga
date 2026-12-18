import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

// Access is decided by the platform. Persist only the local network stop
// across reboots. A failed switch may leave messaging off, never turn it on.
export function messagingGuard(
  deploymentId,
  file = '/home/dsh/.cloud-messaging.json',
) {
  let current = { deploymentId, paused: false, revision: -1 };
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.size > 512)
      throw new Error('Invalid network state');
    const row = JSON.parse(readFileSync(file, 'utf8'));
    if (
      row?.deploymentId !== deploymentId ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0 ||
      typeof row.paused !== 'boolean'
    )
      throw new Error('Invalid network state');
    current = row;
  }
  function save(value) {
    const tmp = file + '.' + randomUUID();
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    current = value;
    const dir = openSync(dirname(file), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
  let changing = false;
  return {
    get paused() {
      return current.paused;
    },
    get changing() {
      return changing;
    },
    admits(actor) {
      if (actor.audience === 'admin') return true;
      if (changing) return false;
      if (actor.operation === 'SHARED') {
        return current.paused && Number(actor.revision) > current.revision;
      }
      return !current.paused || Number(actor.revision) > current.revision;
    },
    async set(paused, revision, apply) {
      // A delayed resume must never undo a pause for that same revision.
      if (
        changing ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        revision < current.revision ||
        (!paused && current.paused && revision === current.revision)
      )
        throw new Error('Stale network change');
      changing = true;
      try {
        if (current.paused !== paused || current.revision !== revision)
          save({ deploymentId, paused, revision });
        await apply(paused);
      } finally {
        changing = false;
      }
    },
  };
}
