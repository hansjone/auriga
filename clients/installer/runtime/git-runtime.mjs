/** Shared Desktop Git process boundary. It never changes the parent environment. */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const executable = windows ? 'git.exe' : 'git';
const credentialHelpers = [
  'manager',
  'manager-core',
  'wincred',
  'libsecret',
  'osxkeychain',
  'cache',
  'store',
];
const REPO_CACHE_TTL_MS = 2_000;
const LOCAL_UNSAFE_CONFIG_RE =
  /^(?:filter\..+\.(?:clean|smudge|process)|diff\.(?:external|.+\.(?:command|textconv))|merge\..+\.driver|core\.(?:sshcommand|askpass|gitproxy)|gpg\..*program)$/;
const NETWORK_UNSAFE_CONFIG_RE =
  /^(?:url\..+\.(?:insteadof|pushinsteadof)|remote\..+\.(?:receivepack|uploadpack|proxy)|http(?:\..+)?\.(?:sslverify|sslbackend|proxy|extraheader|cookiefile|sslcert|sslkey))$/;
export const GIT_RUNTIME_DIR = 'runtime/git';
export const gitRuntimeEntry = (root, platform = process.platform) =>
  path.join(root, platform === 'win32' ? 'cmd/git.exe' : 'bin/git');

function variable(env, name) {
  return windows
    ? Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]
    : env[name];
}

async function absoluteExecutable(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined;
  if (windows && (!/^[A-Za-z]:[\\/]/.test(file) || !/\.exe$/i.test(file)))
    return undefined;
  try {
    const actual = await realpath(file);
    if (!(await stat(actual)).isFile()) return undefined;
    await access(actual, constants.X_OK);
    return actual;
  } catch {
    return undefined;
  }
}

function childEnvironment(env, runtime, network) {
  const result = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !/^GIT_|^PATH$|^LD_PRELOAD$|^DYLD_/i.test(key),
    ),
  );
  const paths = (variable(env, 'PATH') ?? '')
    .split(path.delimiter)
    .filter(path.isAbsolute);
  result.PATH = [
    ...(runtime.source === 'bundled' && windows
      ? [
          path.join(runtime.root, 'ucrt64/bin'),
          path.join(runtime.root, 'usr/bin'),
        ]
      : []),
    path.dirname(runtime.path),
    ...paths,
  ].join(path.delimiter);
  Object.assign(result, {
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  });
  if (network) {
    // A trusted launcher can opt in to explicit CA and credential programs.
    for (const key of [
      'GIT_SSL_CAINFO',
      'GIT_SSL_CAPATH',
      'AURIGA_GIT_ASKPASS',
      'AURIGA_GIT_SSH',
    ]) {
      const value = variable(env, key);
      if (value && path.isAbsolute(value))
        result[key.replace(/^AURIGA_/, '')] = value;
    }
    if (runtime.source === 'bundled') {
      if (windows)
        result.GIT_SSH ??= path.join(runtime.root, 'usr/bin/ssh.exe');
      result.GIT_SSL_CAINFO ??= path.join(
        runtime.root,
        windows
          ? 'ucrt64/etc/ssl/certs/ca-bundle.crt'
          : 'ssl/certs/ca-bundle.crt',
      );
    }
  }
  return result;
}

function invoke(
  runtime,
  args,
  {
    cwd,
    env,
    network = false,
    timeout,
    maxBuffer,
    signal,
    readNativeConfig = false,
  },
) {
  const child = childEnvironment(env, runtime, network);
  if (readNativeConfig) {
    delete child.GIT_CONFIG_NOSYSTEM;
    delete child.GIT_CONFIG_GLOBAL;
  }
  const bufferLimit =
    Number.isSafeInteger(maxBuffer) && maxBuffer > 0
      ? Math.min(maxBuffer, 32 * 1024 * 1024)
      : 8 * 1024 * 1024;
  return exec(runtime.path, args, {
    cwd,
    env: child,
    windowsHide: true,
    encoding: 'utf8',
    timeout: timeout ?? (network ? 60_000 : 10_000),
    maxBuffer: bufferLimit,
    signal,
  });
}

async function statSignature(file) {
  try {
    const info = await lstat(file);
    const kind = info.isDirectory() ? 'd' : info.isFile() ? 'f' : 'o';
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${kind}`;
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
}

async function detectWindowsBundledHelpers(runtime, env) {
  if (!windows || runtime.source !== 'bundled') return [];
  const dirs = [
    ...(runtime.root
      ? [
          path.join(runtime.root, 'ucrt64/bin'),
          path.join(runtime.root, 'mingw64/bin'),
        ]
      : []),
    ...(variable(env, 'PATH') ?? '')
      .split(path.delimiter)
      .filter(path.isAbsolute),
  ];
  for (const [helper, bin] of [
    ['manager', 'git-credential-manager.exe'],
    ['wincred', 'git-credential-wincred.exe'],
  ]) {
    for (const dir of dirs) {
      if (await absoluteExecutable(path.join(dir, bin))) return [helper];
    }
  }
  return [];
}

function parseNullConfig(stdout) {
  const entries = [];
  for (const record of stdout.split('\0')) {
    if (!record) continue;
    const newline = record.indexOf('\n');
    const key = (newline < 0 ? record : record.slice(0, newline)).toLowerCase();
    const value = newline < 0 ? '' : record.slice(newline + 1);
    entries.push([key, value]);
  }
  return entries;
}

async function inspectRepository(runtime, options) {
  const root = options.cwd;
  const marker = path.join(root, '.git');
  let markerType;
  try {
    markerType = await lstat(marker);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw Object.assign(
        new Error('Git working directory is not the repository root'),
        { code: 'GIT_REPOSITORY' },
      );
    }
    throw error;
  }
  let revStdout;
  try {
    revStdout = (
      await invoke(
        runtime,
        [
          'rev-parse',
          '--path-format=absolute',
          '--show-toplevel',
          '--absolute-git-dir',
          '--git-common-dir',
        ],
        options,
      )
    ).stdout.trim();
  } catch (error) {
    if (/dubious ownership/i.test(error.stderr ?? '')) {
      const ownership = Object.assign(
        new Error('Git repository ownership is not trusted by Git'),
        { code: 'GIT_OWNERSHIP' },
      );
      Object.defineProperty(ownership, 'stderr', { value: error.stderr });
      throw ownership;
    }
    throw error;
  }
  const [topLevel, directory, shared] = revStdout.split(/\r?\n/);
  if (!topLevel || !directory || !shared) {
    throw Object.assign(new Error('Git repository metadata is incomplete'), {
      code: 'GIT_REPOSITORY',
    });
  }
  const [resolvedTop, gitDir, common] = await Promise.all([
    realpath(topLevel),
    realpath(directory),
    realpath(shared),
  ]);
  if (path.relative(root, resolvedTop)) {
    throw Object.assign(
      new Error('Git working directory is not the repository root'),
      { code: 'GIT_REPOSITORY' },
    );
  }
  let owned = false;
  if (
    markerType.isDirectory() &&
    !path.relative(marker, gitDir) &&
    !path.relative(gitDir, common)
  ) {
    owned = true;
  } else if (markerType.isFile()) {
    if (!path.relative(path.join(common, 'worktrees'), path.dirname(gitDir))) {
      const backlink = (
        await readFile(path.join(gitDir, 'gitdir'), 'utf8')
      ).trim();
      const owner = await realpath(path.resolve(gitDir, backlink));
      if (!path.relative(await realpath(marker), owner)) owned = true;
    }
  }
  if (!owned) {
    throw Object.assign(
      new Error('Git metadata does not belong to this worktree'),
      { code: 'GIT_REPOSITORY' },
    );
  }
  // Listing configuration only parses it. Block repository-controlled executable
  // configuration before running any command that could invoke it.
  const { stdout } = await invoke(
    runtime,
    ['config', '--null', '--list', '--includes'],
    options,
  );
  const entries = parseNullConfig(stdout);
  let hasInclude = false;
  let hasAutocrlf = false;
  let unsafeLocalKey;
  let unsafeNetworkKey;
  for (const [key] of entries) {
    if (key === 'include.path' || key.startsWith('includeif.'))
      hasInclude = true;
    if (key === 'core.autocrlf') hasAutocrlf = true;
    if (!unsafeLocalKey && LOCAL_UNSAFE_CONFIG_RE.test(key))
      unsafeLocalKey = key;
    if (!unsafeNetworkKey && NETWORK_UNSAFE_CONFIG_RE.test(key))
      unsafeNetworkKey = key;
  }
  const [markerSig, configSig] = await Promise.all([
    statSignature(marker),
    statSignature(path.join(gitDir, 'config')),
  ]);
  return {
    gitDir,
    hasInclude,
    hasAutocrlf,
    unsafeLocalKey,
    unsafeNetworkKey,
    markerSig,
    configSig,
    expiresAt: Date.now() + REPO_CACHE_TTL_MS,
  };
}

function mutatesConfig(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (
      arg === '-c' ||
      arg === '-C' ||
      arg === '--git-dir' ||
      arg === '--work-tree'
    ) {
      i++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg === 'config' || arg === 'remote' || arg === 'branch';
  }
  return false;
}

export function createGitService({ env = process.env } = {}) {
  let selected;
  const repoCache = new Map();
  async function detect() {
    const root = variable(env, 'AURIGA_GIT_RUNTIME');
    const candidates = [
      { source: 'override', file: variable(env, 'AURIGA_GIT_PATH') },
      ...(root && path.isAbsolute(root)
        ? [{ source: 'bundled', file: gitRuntimeEntry(root), root }]
        : []),
      ...(variable(env, 'PATH') ?? '')
        .split(path.delimiter)
        .filter(path.isAbsolute)
        .map((dir) => ({ source: 'system', file: path.join(dir, executable) })),
    ];
    for (const candidate of candidates) {
      const file = await absoluteExecutable(candidate.file);
      if (!file) continue;
      const runtime = {
        source: candidate.source,
        path: file,
        root: candidate.root,
      };
      try {
        const { stdout } = await invoke(runtime, ['--version'], {
          cwd: path.dirname(file),
          env,
          timeout: 3000,
        });
        const version = /^git version (\S+)/.exec(stdout)?.[1];
        if (version) {
          // Existing working trees may have been checked out with CRLF conversion.
          // Read only this typed, non-executable policy from the native config.
          const native = {
            cwd: path.dirname(file),
            env,
            timeout: 3000,
            readNativeConfig: true,
          };
          const [globalConfig, bundledHelpers] = await Promise.all([
            invoke(
              runtime,
              ['config', '--global', '--null', '--list'],
              native,
            ).then(
              (result) => parseNullConfig(result.stdout),
              () => [],
            ),
            detectWindowsBundledHelpers(runtime, env),
          ]);
          const helpers = globalConfig
            .filter(([key]) => key === 'credential.helper')
            .map(([, value]) => value.trim())
            .filter((value) => credentialHelpers.includes(value));
          let autocrlf = globalConfig
            .findLast(([key]) => key === 'core.autocrlf')?.[1]
            ?.trim()
            .toLowerCase();
          if (!['true', 'false', 'input'].includes(autocrlf ?? '')) {
            autocrlf = await invoke(
              runtime,
              ['config', '--system', '--get', 'core.autocrlf'],
              native,
            ).then(
              (result) => result.stdout.trim().toLowerCase(),
              () => '',
            );
          }
          return {
            ...runtime,
            version,
            autocrlf: ['true', 'false', 'input'].includes(autocrlf ?? '')
              ? autocrlf
              : windows
                ? 'true'
                : undefined,
            helpers,
            bundledHelpers,
          };
        }
      } catch {
        /* Invalid candidate: try the next source. */
      }
    }
    return { source: 'unavailable' };
  }

  async function status() {
    selected ??= detect();
    const runtime = await selected;
    if (runtime.source === 'unavailable') selected = undefined;
    return runtime;
  }

  async function validatedRepository(runtime, directory, options) {
    const cached = repoCache.get(directory);
    if (cached && !cached.hasInclude && Date.now() < cached.expiresAt) {
      const [markerSig, configSig] = await Promise.all([
        statSignature(path.join(directory, '.git')),
        statSignature(path.join(cached.gitDir, 'config')),
      ]);
      if (markerSig === cached.markerSig && configSig === cached.configSig) {
        return cached;
      }
    }
    const fresh = await inspectRepository(runtime, options);
    if (repoCache.size >= 64) repoCache.clear();
    if (!fresh.hasInclude) repoCache.set(directory, fresh);
    else repoCache.delete(directory);
    return fresh;
  }

  return {
    status,
    async run(
      args,
      {
        cwd,
        network = false,
        repository = false,
        timeout,
        maxBuffer,
        signal,
        snapshot,
      } = {},
    ) {
      if (
        !path.isAbsolute(cwd ?? '') ||
        !Array.isArray(args) ||
        args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))
      )
        throw new TypeError(
          'Git requires an absolute working directory and an argument array',
        );
      const directory = await realpath(cwd);
      if (!(await stat(directory)).isDirectory())
        throw new TypeError('Git working directory is invalid');
      const runtime = await status();
      if (!runtime.path)
        throw Object.assign(new Error('Git unavailable'), { code: 'ENOENT' });
      const options = {
        cwd: directory,
        env,
        network,
        timeout,
        maxBuffer,
        signal,
      };
      const safe = [
        '--no-pager',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'tag.gpgSign=false',
        '-c',
        'credential.helper=',
        '-c',
        'http.sslVerify=true',
        '-c',
        'submodule.recurse=false',
        '-c',
        'fetch.recurseSubmodules=false',
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.ext.allow=never',
        '-c',
        'maintenance.auto=false',
        '-c',
        'core.attributesFile=/dev/null',
      ];
      if (network) {
        for (const protocol of ['file', 'https', 'ssh', 'http', 'git'])
          safe.push('-c', `protocol.${protocol}.allow=always`);
        const explicit = variable(env, 'AURIGA_GIT_CREDENTIAL_HELPER');
        const helpers =
          explicit !== undefined
            ? [explicit]
            : runtime.helpers.length
              ? runtime.helpers
              : (runtime.bundledHelpers ?? []);
        for (const helper of helpers)
          if (credentialHelpers.includes(helper))
            safe.push('-c', `credential.helper=${helper}`);
      }
      if (snapshot && (!repository || network || !path.isAbsolute(snapshot)))
        throw new TypeError(
          'A Git snapshot requires a local repository operation',
        );
      const invalidates = mutatesConfig(args);
      if (invalidates) repoCache.delete(directory);
      if (repository) {
        const repo = await validatedRepository(runtime, directory, options);
        const blockedKey =
          repo.unsafeLocalKey ?? (network ? repo.unsafeNetworkKey : undefined);
        if (blockedKey)
          throw Object.assign(
            new Error(`Unsafe Git repository configuration (${blockedKey})`),
            { code: 'GIT_CONFIG', configKey: blockedKey },
          );
        if (runtime.autocrlf && !repo.hasAutocrlf)
          safe.push('-c', `core.autocrlf=${runtime.autocrlf}`);
        if (snapshot) {
          options.cwd = await realpath(snapshot);
          safe.push(`--git-dir=${repo.gitDir}`, `--work-tree=${options.cwd}`);
        }
      }
      try {
        return (await invoke(runtime, [...safe, ...args], options)).stdout;
      } catch (error) {
        repoCache.delete(directory);
        if (error.code === 'ENOENT' || error.code === 'EACCES')
          selected = undefined;
        const failure = Object.assign(new Error('Git operation failed'), {
          code: error.code,
          killed: error.killed,
          signal: error.signal,
        });
        // Parsers use Git diagnostics for classification. Avoid exposing them in
        // generic logging and eliminate command arguments from the error message.
        Object.defineProperties(failure, {
          stderr: { value: error.stderr },
          stdout: { value: error.stdout },
        });
        throw failure;
      } finally {
        if (invalidates) repoCache.delete(directory);
      }
    },
  };
}

export const desktopGit = createGitService();
