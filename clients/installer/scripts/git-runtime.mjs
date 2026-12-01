import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GIT_RUNTIME_DIR } from '../runtime/git-runtime.mjs';
import { sha256File } from '../runtime/verify.mjs';

export const GIT_LOCK = 'clients/installer/locks/git-win-x64.json';

export function readGitLock(root, target) {
  if (target !== 'win-x64') return undefined;
  const lock = JSON.parse(readFileSync(join(root, GIT_LOCK), 'utf8'));
  if (
    !/^\d+\.\d+\.\d+\.windows\.\d+$/.test(lock.version) ||
    lock.filename !==
      `MinGit-${lock.version.replace('.windows.', '.')}-64-bit.zip` ||
    lock.url !==
      `https://github.com/git-for-windows/git/releases/download/v${lock.version}/${lock.filename}` ||
    !/^[a-f0-9]{64}$/.test(lock.sha256) ||
    !Number.isSafeInteger(lock.bytes) ||
    lock.bytes <= 0 ||
    !lock.scanExceptions ||
    Array.isArray(lock.scanExceptions) ||
    typeof lock.scanExceptions !== 'object' ||
    Object.entries(lock.scanExceptions).some(
      ([file, hash]) =>
        !/^(?:(?:ucrt64|usr)\/)(?:[\w.-]+\/)*[\w.-]+$/.test(file) ||
        file.split('/').some((part) => part === '.' || part === '..') ||
        typeof hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(hash),
    )
  )
    throw new Error('Invalid Windows Git runtime lock');
  return lock;
}

export function gitRuntimeScanException(stage) {
  const prefix = `/payload/${GIT_RUNTIME_DIR}/`;
  const lock = readGitLock(
    fileURLToPath(new URL('../../../', import.meta.url)),
    'win-x64',
  );
  return (file) => {
    if (!file.startsWith(prefix)) return false;
    const name = file.slice(prefix.length);
    return (
      Object.hasOwn(lock.scanExceptions, name) &&
      sha256File(join(stage, file.slice(1))) === lock.scanExceptions[name]
    );
  };
}

export async function prepareGitArchive(lock, dir, download) {
  const archive = join(dir, lock.filename);
  if (!existsSync(archive)) {
    if (!download) throw new Error(`Offline input missing: ${lock.filename}`);
    await download(lock.url, archive, lock.sha256);
  }
  if (
    statSync(archive).size !== lock.bytes ||
    sha256File(archive) !== lock.sha256
  )
    throw new Error(`Git runtime checksum mismatch: ${lock.filename}`);
  return archive;
}

export function stageGitRuntime(lock, archive, payload, extract) {
  const destination = join(payload, GIT_RUNTIME_DIR);
  mkdirSync(destination, { recursive: true });
  extract(archive, destination);
  for (const name of [
    'cmd/git.exe',
    'ucrt64/bin/git-remote-https.exe',
    'usr/bin/ssh.exe',
    'usr/bin/sh.exe',
    'ucrt64/etc/ssl/certs/ca-bundle.crt',
  ]) {
    if (!statSync(join(destination, name)).isFile())
      throw new Error(`Git runtime missing ${name}`);
  }
  copyFileSync(
    new URL('../locks/git-COPYING.txt', import.meta.url),
    join(destination, 'COPYING.git.txt'),
  );
  writeFileSync(
    join(destination, 'SOURCE.txt'),
    [
      `Git: https://github.com/git-for-windows/git/tree/v${lock.version}`,
      'Build recipes and source collection: https://github.com/git-for-windows/build-extra',
      'Git for Windows packages and sources: https://gitforwindows.org/package-management',
      'The upstream distribution records component versions in etc/package-versions.txt.',
    ].join('\n') + '\n',
  );
  writeFileSync(
    join(destination, 'auriga-git.json'),
    JSON.stringify(lock, null, 2) + '\n',
  );
}
