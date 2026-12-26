import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The version and bytes come from the client lock in the same source snapshot.
// The operator chooses a local archive, never a URL or a replacement checksum.
export function verifyArchive(file, pin) {
  if (!isAbsolute(file))
    throw new Error('PostgreSQL input must be an absolute path');
  if (
    !/^17\.\d+\.\d+$/.test(pin?.version ?? '') ||
    !Number.isSafeInteger(pin.bytes) ||
    pin.bytes < 1 ||
    pin.bytes > 256 * 1024 ** 2 ||
    !/^[0-9a-f]{64}$/.test(pin.sha256 ?? '')
  )
    throw new Error('Invalid PostgreSQL runtime lock');
  for (let current = file; ; current = dirname(current)) {
    if (lstatSync(current).isSymbolicLink())
      throw new Error('PostgreSQL archive links are refused');
    if (current === dirname(current)) break;
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== pin.bytes)
    throw new Error('PostgreSQL archive type or size mismatch');
  const bytes = readFileSync(file);
  if (
    bytes.length !== pin.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== pin.sha256
  )
    throw new Error('PostgreSQL archive digest mismatch');
  return bytes;
}

export function stagePostgres(file, pin, target) {
  if (file === undefined) return;
  const bytes = verifyArchive(file, pin);
  writeFileSync(target, bytes, { flag: 'wx', mode: 0o644 });
}

export function installPostgres(file, lockFile, root) {
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    console.log('Building without bundled plugin PostgreSQL');
    return;
  }
  const pin = JSON.parse(readFileSync(lockFile, 'utf8'));
  verifyArchive(file, pin);
  mkdirSync(root);
  execFileSync('tar', [
    '--extract',
    '--gzip',
    '--no-same-owner',
    '--file',
    file,
    '--directory',
    root,
  ]);
  const version = pin.version.replace(/\.0$/, '');
  for (const bin of ['postgres', 'pg_ctl', 'initdb']) {
    const executable = join(root, 'bin', bin);
    if (!lstatSync(executable).isFile())
      throw new Error('Invalid PostgreSQL executable');
    const output = execFileSync(executable, ['--version'], {
      env: { LD_LIBRARY_PATH: join(root, 'lib'), LANG: 'C' },
      encoding: 'utf8',
    });
    if (output.trim().split(/\s+/).at(-1) !== version)
      throw new Error('PostgreSQL executable version differs from the lock');
  }
  writeFileSync(
    join(root, 'auriga-postgres.json'),
    JSON.stringify({
      version: pin.version,
      sha256: pin.sha256,
      pgvector: pin.pgvector === true,
    }) + '\n',
    { flag: 'wx' },
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv[2] !== 'install' || process.argv.length !== 3)
    throw new Error('Expected install');
  installPostgres(
    '/offline/postgres.tgz',
    '/opt/runtime-input/postgres-lock.json',
    '/opt/auriga-tools/postgres',
  );
}
