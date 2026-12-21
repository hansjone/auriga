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
  // A durable stop is safe on the next boot. It is not an acknowledgement
  // from the running maintenance process.
  let changing = false;
  let confirmed = true;
  return {
    get paused() {
      return confirmed && current.paused;
    },
    get uncertain() {
      return !confirmed;
    },
    get changing() {
      return changing;
    },
    admits(actor) {
      if (actor.audience === 'admin') return true;
      if (
        changing ||
        !confirmed ||
        BigInt(actor.revision) <= BigInt(current.revision)
      )
        return false;
      // ADR 0026 (1A): multi-user shared workers each get an isolated 1+N
      // network identity and no longer require pausing the instance network.
      return true;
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
      confirmed = false;
      const previous = current;
      const next = { deploymentId, paused, revision };
      try {
        if (paused && (!current.paused || current.revision !== revision))
          save(next);
        await apply(paused);
        // Only a confirmed resume may enable networking on the next boot.
        if (!paused) save(next);
        confirmed = true;
      } catch (error) {
        if (!paused && previous.paused) {
          // A delayed reply cannot turn the old operation into an ACK. Try
          // to stop the live process again before admitting any member.
          try {
            if (current !== previous) save(previous);
            await apply(true);
            confirmed = true;
          } catch {
            // Admission stays closed until a subsequent confirmed stop or reboot.
          }
        }
        throw error;
      } finally {
        changing = false;
      }
    },
  };
}
