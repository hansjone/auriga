/**
 * Offline lock & staging helper for bundled lightweight PostgreSQL 17 runtime.
 * Mirrors clients/installer/scripts/git-runtime.mjs.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  POSTGRES_RUNTIME_DIR,
  verifyPostgresRuntimeDir,
} from '../runtime/postgres-runtime.mjs';
import { sha256File } from '../runtime/verify.mjs';

export const WIN_POSTGRES_LOCK =
  'clients/installer/locks/postgres-win-x64.json';
export const LINUX_POSTGRES_LOCK =
  'clients/installer/locks/postgres-linux-x64.json';

/**
 * Non-essential paths removed when staging a trimmed PostgreSQL 17 runtime
 * to keep the desktop installer lightweight (~50 MB).
 */
export const POSTGRES_TRIM_PATHS = [
  'doc',
  'include',
  'pgAdmin 4',
  'pgAdmin4',
  'StackBuilder',
  'symbols',
  'share/doc',
  'share/man',
  'share/locale',
  'share/postgresql/man',
  'share/postgresql/doc',
  'lib/pgxs',
];

export function readPostgresLock(root, target) {
  const rel =
    target === 'win-x64'
      ? WIN_POSTGRES_LOCK
      : target === 'linux-x64'
        ? LINUX_POSTGRES_LOCK
        : null;
  if (!rel) return undefined;
  const full = join(root, rel);
  if (!existsSync(full)) return undefined;
  const lock = JSON.parse(readFileSync(full, 'utf8'));
  if (
    typeof lock?.version !== 'string' ||
    !/^17\.\d+/.test(lock.version) ||
    typeof lock.filename !== 'string' ||
    !lock.filename ||
    typeof lock.url !== 'string' ||
    !lock.url ||
    !/^[a-f0-9]{64}$/.test(lock.sha256) ||
    !Number.isSafeInteger(lock.bytes) ||
    lock.bytes <= 0
  ) {
    throw new Error(`Invalid PostgreSQL runtime lock: ${rel}`);
  }
  return lock;
}

export async function preparePostgresArchive(lock, dir, download) {
  const archive = join(dir, lock.filename);
  if (!existsSync(archive)) {
    if (!download) throw new Error(`Offline input missing: ${lock.filename}`);
    await download(lock.url, archive, lock.sha256);
  }
  if (
    statSync(archive).size !== lock.bytes ||
    sha256File(archive) !== lock.sha256
  ) {
    throw new Error(`PostgreSQL runtime checksum mismatch: ${lock.filename}`);
  }
  return archive;
}

export function trimPostgresDirectory(root) {
  for (const rel of POSTGRES_TRIM_PATHS) {
    const target = join(root, rel);
    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
    }
  }
}

export function stagePostgresRuntime(
  lock,
  archive,
  payload,
  extract,
  platform = process.platform,
) {
  const destination = join(payload, POSTGRES_RUNTIME_DIR);
  mkdirSync(destination, { recursive: true });
  extract(archive, destination);
  trimPostgresDirectory(destination);
  verifyPostgresRuntimeDir(destination, platform);
  writeFileSync(
    join(destination, 'auriga-postgres.json'),
    JSON.stringify(
      {
        version: lock.version,
        filename: lock.filename,
        sha256: lock.sha256,
        pgvector: Boolean(lock.pgvector),
      },
      null,
      2,
    ) + '\n',
  );
  return destination;
}
