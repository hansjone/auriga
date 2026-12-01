/** Shared Desktop Git process boundary. It never changes the parent environment. */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const executable = windows ? 'git.exe' : 'git';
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
    if (runtime.source === 'bundled' && windows) {
      result.GIT_SSH ??= path.join(runtime.root, 'usr/bin/ssh.exe');
      result.GIT_SSL_CAINFO ??= path.join(
        runtime.root,
        'ucrt64/etc/ssl/certs/ca-bundle.crt',
      );
    }
  }
  return result;
}

function invoke(
  runtime,
  args,
  { cwd, env, network = false, timeout, signal, readNativeConfig = false },
) {
  const child = childEnvironment(env, runtime, network);
  if (readNativeConfig) {
    delete child.GIT_CONFIG_NOSYSTEM;
    delete child.GIT_CONFIG_GLOBAL;
  }
  return exec(runtime.path, args, {
    cwd,
    env: child,
    windowsHide: true,
    encoding: 'utf8',
    timeout: timeout ?? (network ? 60_000 : 10_000),
    maxBuffer: 8 * 1024 * 1024,
    signal,
  });
}

export function createGitService({ env = process.env } = {}) {
  let selected;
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
          for (const scope of ['--global', '--system']) {
            const setting = await invoke(
              runtime,
              ['config', scope, '--get', 'core.autocrlf'],
              {
                cwd: path.dirname(file),
                env,
                timeout: 3000,
                readNativeConfig: true,
              },
            ).then(
              (result) => result.stdout.trim().toLowerCase(),
              () => '',
            );
            if (['true', 'false', 'input'].includes(setting))
              return { ...runtime, version, autocrlf: setting };
          }
          return {
            ...runtime,
            version,
            autocrlf: windows ? 'true' : undefined,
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

  return {
    status,
    async run(
      args,
      { cwd, network = false, repository = false, timeout, signal } = {},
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
      const options = { cwd: directory, env, network, timeout, signal };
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
      ];
      if (network) {
        for (const protocol of ['file', 'https', 'ssh', 'http', 'git'])
          safe.push('-c', `protocol.${protocol}.allow=always`);
        const helper =
          variable(env, 'AURIGA_GIT_CREDENTIAL_HELPER') ??
          (runtime.source === 'bundled' && windows ? 'manager' : undefined);
        if (
          ['manager', 'manager-core', 'wincred', 'libsecret', 'cache'].includes(
            helper,
          )
        )
          safe.push('-c', `credential.helper=${helper}`);
      }
      if (repository) {
        const probe = await invoke(
          runtime,
          ['rev-parse', '--show-toplevel'],
          options,
        );
        if (path.relative(directory, await realpath(probe.stdout.trim())))
          throw Object.assign(
            new Error('Git working directory is not the repository root'),
            { code: 'GIT_REPOSITORY' },
          );
        // Listing configuration only parses it. Block repository-controlled executable
        // configuration before running any command that could invoke it.
        const { stdout } = await invoke(
          runtime,
          ['config', '--null', '--list', '--includes'],
          options,
        );
        const keys = stdout
          .split('\0')
          .map((value) => value.split('\n', 1)[0].toLowerCase());
        const unsafe = keys.some((key) => {
          if (/^url\..+\.(?:insteadof|pushinsteadof)$/.test(key)) return true;
          return /^(?:filter\..+\.(?:clean|smudge|process)|diff\.(?:external|.+\.(?:command|textconv))|merge\..+\.driver|core\.(?:sshcommand|askpass|gitproxy)|gpg\..*program|remote\..+\.(?:receivepack|uploadpack|proxy)|http(?:\..+)?\.(?:sslverify|sslbackend|proxy|extraheader|cookiefile|sslcert|sslkey))$/.test(
            key,
          );
        });
        if (unsafe)
          throw Object.assign(
            new Error('Unsafe Git repository configuration'),
            { code: 'GIT_CONFIG' },
          );
        if (runtime.autocrlf && !keys.includes('core.autocrlf'))
          safe.push('-c', `core.autocrlf=${runtime.autocrlf}`);
      }
      try {
        return (await invoke(runtime, [...safe, ...args], options)).stdout;
      } catch (error) {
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
      }
    },
  };
}

export const desktopGit = createGitService();
