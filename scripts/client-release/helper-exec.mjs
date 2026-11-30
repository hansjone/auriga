/** Stage only audited, data-only PowerShell helpers; never change execution policy. */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  fstatSync,
  unlinkSync,
  rmdirSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const helpers = new Map(
  ['windows-integrity.ps1', 'verify-private-path.ps1'].map((name) => [
    name,
    fileURLToPath(new URL(`./${name}`, import.meta.url)),
  ]),
);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Explicit root must be trusted by the operator. Windows ignores POSIX mode
// for DACL isolation: these checks are NOT a same-user attacker/TOCTOU boundary.
// Check ancestors first with lstat, never stat/realpath (which follow links).
function directoryChain(path) {
  const chain = [];
  for (let current = path; ; current = dirname(current)) {
    chain.unshift(current);
    if (dirname(current) === current) break;
  }
  for (const current of chain) {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error(
        'Helper execution root/ancestor must be a real directory',
      );
  }
}
function regular(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new Error('Helper must be a regular, non-linked file');
  return stat;
}
function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

/** options (including env/timeout) are forwarded without modification. */
export function spawnReleaseHelper(
  name,
  command,
  beforeFile,
  afterFile,
  options,
  { spawn = spawnSync } = {},
) {
  const source = helpers.get(name);
  if (!source) throw new Error('Unknown release helper');
  const rootValue = (options.env ?? process.env).AURIGA_CLIENT_EXEC_ROOT;
  const run = (script) =>
    spawn(command, [...beforeFile, '-File', script, ...afterFile], options);
  if (rootValue === undefined || rootValue === '') return run(source);
  if (typeof rootValue !== 'string' || !isAbsolute(rootValue))
    throw new Error(
      'AURIGA_CLIENT_EXEC_ROOT must be an absolute existing directory',
    );
  const root = resolve(rootValue);
  directoryChain(root);
  const rootIdentity = lstatSync(root);
  directoryChain(dirname(source));
  regular(source);
  const bytes = readFileSync(source);
  const digest = sha256(bytes);
  const directory = join(root, `auriga-helper-${randomUUID()}`);
  let created = false,
    identity,
    fileIdentity;
  const staged = join(directory, name);
  let result;
  let cleanupError;
  try {
    // Non-recursive mkdir rejects EVERY existing leaf, including symlinks.
    mkdirSync(directory, { mode: 0o700 });
    created = true;
    identity = lstatSync(directory);
    directoryChain(directory);
    if (!same(rootIdentity, lstatSync(root)))
      throw new Error('Helper execution root changed');
    const fd = openSync(staged, 'wx', 0o600);
    try {
      fileIdentity = fstatSync(fd);
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    if (!same(fileIdentity, regular(staged)))
      throw new Error('Staged helper identity changed');
    if (sha256(readFileSync(staged)) !== digest)
      throw new Error('Staged helper SHA-256 mismatch');
    directoryChain(directory);
    if (
      !same(identity, lstatSync(directory)) ||
      !same(rootIdentity, lstatSync(root))
    )
      throw new Error('Helper execution directory changed');
    result = run(staged);
  } finally {
    // No recursive deletion: never remove a foreign/pre-existing tree, even on failure.
    // Keep cleanup free of ThrowStatement so eslint no-unsafe-finally stays clean.
    if (created) {
      try {
        directoryChain(directory);
        if (
          !identity ||
          !same(identity, lstatSync(directory)) ||
          !same(rootIdentity, lstatSync(root))
        ) {
          cleanupError = new Error(
            'Helper cleanup refused: directory identity changed',
          );
        } else if (fileIdentity && !same(fileIdentity, regular(staged))) {
          cleanupError = new Error(
            'Helper cleanup refused: file identity changed',
          );
        } else {
          if (fileIdentity) unlinkSync(staged);
          rmdirSync(directory);
        }
      } catch (error) {
        cleanupError = error;
      }
    }
  }
  if (cleanupError) throw cleanupError;
  return result;
}
