import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GIT_RUNTIME_DIR } from '../runtime/git-runtime.mjs';
import { sha256File } from '../runtime/verify.mjs';

export const GIT_LOCK = 'clients/installer/locks/git-win-x64.json';
export const LINUX_GIT_LOCK = 'clients/installer/locks/git-linux-x64.json';

function validArchive(entry, filename, base) {
  return (
    entry?.filename === filename &&
    entry.url === base + filename &&
    /^[a-f0-9]{64}$/.test(entry.sha256) &&
    Number.isSafeInteger(entry.bytes) &&
    entry.bytes > 0
  );
}

export function readGitLock(root, target) {
  if (target === 'linux-x64') {
    const lock = JSON.parse(readFileSync(join(root, LINUX_GIT_LOCK), 'utf8'));
    const release = `${lock.version}-${lock.revision}`;
    const name = `auriga-git-linux-x64-${release}`;
    const base = `https://git.hansjone.top/api/packages/hansjone/generic/auriga-git-linux-x64/${release}/`;
    if (
      !/^\d+\.\d+\.\d+$/.test(lock.version) ||
      !Number.isSafeInteger(lock.revision) ||
      lock.revision < 1 ||
      !validArchive(lock, name + '.tar.gz', base) ||
      !validArchive(lock.source, name + '-source.tar.gz', base) ||
      Object.keys(lock.scanExceptions ?? {}).length !== 1 ||
      !/^[a-f0-9]{64}$/.test(
        lock.scanExceptions?.['libexec/git-core/git-remote-https'],
      )
    )
      throw new Error('Invalid Linux Git runtime lock');
    return lock;
  }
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
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const exceptions = {
    ...readGitLock(root, 'win-x64').scanExceptions,
    ...readGitLock(root, 'linux-x64').scanExceptions,
  };
  return (file) => {
    if (!file.startsWith(prefix)) return false;
    const name = file.slice(prefix.length);
    return (
      Object.hasOwn(exceptions, name) &&
      sha256File(join(stage, file.slice(1))) === exceptions[name]
    );
  };
}

export async function prepareGitArchive(lock, dir, download) {
  for (const entry of lock.source ? [lock, lock.source] : [lock]) {
    await prepareArchive(entry, dir, download);
  }
  return join(dir, lock.filename);
}

async function prepareArchive(lock, dir, download) {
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
}

export function stageGitRuntime(lock, archive, payload, extract) {
  const destination = join(payload, GIT_RUNTIME_DIR);
  mkdirSync(destination, { recursive: true });
  extract(archive, destination);
  const required = lock.source
    ? [
        'bin/git',
        'libexec/git-core/git-remote-https',
        'libexec/git-core/git-upload-pack',
        'share/git-core/templates/hooks/pre-commit.sample',
        'ssl/certs/ca-bundle.crt',
        'licenses/Git.txt',
        'SOURCE.txt',
      ]
    : [
        'cmd/git.exe',
        'ucrt64/bin/git-remote-https.exe',
        'usr/bin/ssh.exe',
        'usr/bin/sh.exe',
        'ucrt64/etc/ssl/certs/ca-bundle.crt',
      ];
  for (const name of required) {
    if (!statSync(join(destination, name)).isFile())
      throw new Error(`Git runtime missing ${name}`);
  }
  writeFileSync(
    join(destination, 'auriga-git.json'),
    JSON.stringify(lock, null, 2) + '\n',
  );
  if (lock.source) {
    copyFileSync(
      join(dirname(archive), lock.source.filename),
      join(destination, lock.source.filename),
    );
    return;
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
}
