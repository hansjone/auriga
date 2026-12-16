/* global fetch, AbortSignal */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { fork, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { Buffer } from 'node:buffer';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { privatePath, processIdentity, waitUntil, repo } from './runner.mjs';
import { readConnect } from './demo-network-send-config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const origin = 'http://127.0.0.1:18080';

// One collector per stream: never persist partial lines, including split query
// credentials. An overlong line is discarded until its next newline.
export function createHostOutput(write, onURL) {
  const decoder = new StringDecoder('utf8');
  let pending = '',
    dropping = false;
  const line = (value) => {
    const clean = stripVTControlCharacters(value);
    for (const url of clean.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s<>"']*/g) ??
      [])
      onURL(url);
    write(
      clean.replace(/https?:\/\/[^\s<>"']+/gi, (url) =>
        url.replace(/[?#].*$/, '?[redacted]'),
      ) + '\n',
    );
  };
  const accept = (text, end = false) => {
    pending += text;
    for (;;) {
      const index = pending.search(/[\r\n]/);
      if (index < 0) break;
      const value = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (!dropping && value.length <= 65536) line(value);
      else write('[host output line omitted]\n');
      dropping = false;
    }
    if (pending.length > 65536) {
      pending = '';
      dropping = true;
    }
    if (end) {
      if (dropping) write('[host output line omitted]\n');
      else if (pending) line(pending);
      pending = '';
      dropping = false;
    }
  };
  return {
    write: (chunk) => accept(decoder.write(Buffer.from(chunk))),
    end: () => accept(decoder.end(), true),
  };
}
export const hostPin = Object.freeze({
  version: '0.3.0-rc.2',
  integrity:
    'sha512-BJ0uIr5IzKTt3ngON6wwzl1SNTTmU4PMFmPO3lpaxOGgfk7Mrk765Xie+Wptmm7lK9wWVs004+iVaTmuPkAM/A==',
});

// Only the public, integrity-locked host package installation shares this cache.
// Profile, credential, npmrc and Corepack environments remain private per host.
export function hostInstallOptions(source = process.env, overrides = {}) {
  const environment = Object.fromEntries(
    Object.entries(source).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const npmCache =
    overrides.npmCache ??
    environment.AURIGA_DSH_HOST_NPM_CACHE ??
    path.join(os.homedir(), '.cache', 'auriga', 'npm-dsh-host');
  if (
    typeof npmCache !== 'string' ||
    !path.isAbsolute(npmCache) ||
    npmCache.includes('\0')
  )
    throw new Error('DSH host npm cache must be an absolute path');
  assertHostCachePath(npmCache, environment);
  const timeoutMs = Number(
    overrides.timeoutMs ??
      environment.AURIGA_DSH_HOST_INSTALL_TIMEOUT_MS ??
      300000,
  );
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 300000 ||
    timeoutMs > 2147483647
  )
    throw new Error(
      'DSH host install timeout must be an integer from 300000 to 2147483647 ms',
    );
  return {
    npmCache: path.resolve(npmCache),
    timeoutMs,
    args: [
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
      '--cache',
      path.resolve(npmCache),
    ],
  };
}

// Resolve protected roots even when their final profile directory is absent.
// Cache paths themselves must have only ordinary, non-aliased ancestors.
function existingRealPath(input) {
  let current = path.resolve(input);
  const suffix = [];
  for (;;) {
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    // A dangling link exists even though realpath reports ENOENT. Do not append
    // its name as a missing ordinary directory: fail closed before cache mkdir.
    if (stat) {
      try {
        return path.resolve(fs.realpathSync(current), ...suffix);
      } catch (error) {
        throw new Error(
          'DSH profile root has an unresolved existing ancestor',
          {
            cause: error,
          },
        );
      }
    }
    const parent = path.dirname(current);
    if (parent === current)
      throw new Error('DSH profile root cannot be resolved');
    suffix.unshift(path.basename(current));
    current = parent;
  }
}

function assertHostCachePath(input, env) {
  const cache = path.resolve(input);
  if (
    input.startsWith('\\\\') ||
    input.startsWith('//') ||
    (process.platform === 'win32' && cache.slice(2).includes(':'))
  )
    throw new Error(
      'DSH host npm cache must be a local path without device streams',
    );
  const normalize = (value) =>
    process.platform === 'win32' ? value.toLowerCase() : value;
  for (let current = cache; ; current = path.dirname(current)) {
    try {
      const stat = fs.lstatSync(current);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        normalize(path.resolve(fs.realpathSync(current))) !== normalize(current)
      )
        throw new Error(
          'DSH host npm cache ancestors must be ordinary directories without links',
        );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (path.dirname(current) === current) break;
  }
  const roots = [
    ...[os.homedir(), env.HOME, env.USERPROFILE]
      .filter(Boolean)
      .map((home) => path.resolve(home, '.dsh')),
    env.DSH_HOME,
  ].filter(Boolean);
  for (const root of roots) {
    for (const protectedPath of [path.resolve(root), existingRealPath(root)]) {
      if (inside(protectedPath, cache) || inside(cache, protectedPath))
        throw new Error('DSH host npm cache overlaps a real DSH profile');
    }
  }
}

export function assertPublicHostLock(lock) {
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name) continue;
    if (
      !/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved ?? '') ||
      !/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity ?? '')
    )
      throw new Error(
        'Host cache requires public npm registry packages with SHA512 integrity: ' +
          name,
      );
  }
}

export function hostInstallFailure(error, timeoutMs) {
  if (
    error.code === 'ETIMEDOUT' ||
    (error.code == null && error.killed === true && error.signal)
  )
    return `timed out after ${timeoutMs} ms`;
  const npmCode = String(error.stderr ?? '').match(
    /npm (?:error|ERR!) code ([A-Z][A-Z0-9_]+)/,
  )?.[1];
  return `${npmCode ? 'npm ' + npmCode + '; ' : ''}exit ${error.code ?? 'unknown'}${error.signal ? '; signal ' + error.signal : ''}`;
}

export function assertHostCapabilities(connection) {
  for (const method of ['admit', 'rpc', 'fetch']) {
    const descriptor =
      connection && Object.getOwnPropertyDescriptor(connection, method);
    // Accessors are scoped to a live Cordis context. Never invoke them on the prototype.
    if (
      typeof (method === 'admit' ? descriptor?.value : descriptor?.get) !==
      'function'
    )
      throw new Error(
        `DSH ${hostPin.version} 缺少必要能力 connection.${method}；拒绝启动插件`,
      );
  }
}

export function assertRuntimeLock(lock) {
  const pinned = lock.packages?.['node_modules/@deepseek-ai/dsh'];
  if (
    lock.packages?.['']?.dependencies?.['@deepseek-ai/dsh'] !==
      hostPin.version ||
    pinned?.version !== hostPin.version ||
    pinned?.integrity !== hostPin.integrity
  )
    throw new Error('DSH runtime 锁文件的版本或 integrity 与已核实基线不符');
  assertPublicHostLock(lock);
}

export function verifyPackageManagerVersion(packageManager, output) {
  const expected = /^pnpm@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
  if (!expected || output.trim() !== expected)
    throw new Error(
      '隔离 pnpm 版本必须精确匹配仓库 packageManager，拒绝使用最新版或不符版本',
    );
  return expected;
}

function preparePackageManager(state, env) {
  const packageManager = regularJson(
    path.join(repo, 'package.json'),
  ).packageManager;
  verifyPackageManagerVersion(packageManager, packageManager?.slice(5) ?? '');
  json(path.join(state, 'package.json'), { private: true, packageManager });
  const root = path.join(
    path.dirname(process.execPath),
    'node_modules/corepack',
  );
  const bin = regularJson(path.join(root, 'package.json')).bin?.corepack;
  if (!bin || !inside(root, path.resolve(root, bin)))
    throw new Error('Node 分发缺少 Corepack CLI，不能准备隔离 pnpm');
  const corepack = path.resolve(root, bin);
  runLogged(
    process.execPath,
    [corepack, 'prepare', packageManager, '--activate'],
    state,
    env,
    'pnpm-prepare',
  );
  // Test the activated fallback itself: do not let the enclosing checkout's
  // packageManager accidentally hide the missing default that root encountered.
  runLogged(
    process.execPath,
    [corepack, 'pnpm', '--version'],
    state,
    { ...env, COREPACK_ENABLE_PROJECT_SPEC: '0' },
    'pnpm-version',
  );
  const version = verifyPackageManagerVersion(
    packageManager,
    fs.readFileSync(path.join(state, 'pnpm-version.log'), 'utf8'),
  );
  return { packageManager, pnpmVersion: version };
}

async function installHost(state, env) {
  const install = hostInstallOptions();
  const runtime = path.join(state, 'runtime');
  fs.mkdirSync(runtime, { mode: 0o700 });
  const template = path.join(here, 'dsh-runtime');
  assertRuntimeLock(regularJson(path.join(template, 'package-lock.json')));
  fs.mkdirSync(install.npmCache, { recursive: true });
  for (const file of ['package.json', 'package-lock.json'])
    fs.copyFileSync(path.join(template, file), path.join(runtime, file));
  const npm = path.join(
    path.dirname(process.execPath),
    'node_modules/npm/bin/npm-cli.js',
  );
  if (!fs.existsSync(npm))
    throw new Error('Node 分发缺少 npm CLI，不能安装锁定的隔离宿主');
  runLogged(
    process.execPath,
    [npm, ...install.args],
    state,
    env,
    'host-install',
    runtime,
    install,
  );
  const root = path.join(runtime, 'node_modules/@deepseek-ai/dsh');
  const pkg = regularJson(path.join(root, 'package.json'));
  if (pkg.name !== '@deepseek-ai/dsh' || pkg.version !== hostPin.version)
    throw new Error('隔离宿主没有安装预期精确版本');
  // Only the package's published root export is loaded; no private module paths.
  const require = createRequire(path.join(root, 'package.json'));
  const connection = await import(
    pathToFileURL(require.resolve('@deepseek-ai/dsh-client-connection')).href
  );
  assertHostCapabilities(connection.HostConnectionService?.prototype);
  json(path.join(state, 'host-capabilities.json'), {
    ...hostPin,
    connectionVersion:
      require('@deepseek-ai/dsh-client-connection/package.json').version,
    methods: ['admit', 'rpc', 'fetch'],
  });
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh;
  if (!bin || !inside(root, path.resolve(root, bin)))
    throw new Error('DSH 未声明公开 dsh CLI');
  return { bin: path.resolve(root, bin), version: pkg.version };
}
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return (
    rel === '' ||
    (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
  );
};
const json = (file, data) =>
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });

export function parseArguments(args) {
  const [action, ...rest] = args;
  if (!['launch', 'status', 'stop'].includes(action) || rest.length % 2)
    throw new Error(
      '用法：plugin-dsh.mjs launch|status|stop --state <绝对路径>',
    );
  const values = {};
  const allowed =
    action === 'launch'
      ? ['--state', '--port', '--connect-config']
      : ['--state'];
  for (let i = 0; i < rest.length; i += 2) {
    if (
      !allowed.includes(rest[i]) ||
      Object.hasOwn(values, rest[i]) ||
      !rest[i + 1] ||
      rest[i + 1].startsWith('--')
    )
      throw new Error('参数未知、重复或缺少值');
    values[rest[i]] = rest[i + 1];
  }
  if (!values['--state'] || !path.isAbsolute(values['--state']))
    throw new Error('StateDir 必须是绝对路径');
  // Random ports only: this acceptance host must not replace an existing service.
  if (values['--port'] !== undefined && values['--port'] !== '0')
    throw new Error('仅允许随机端口 --port 0');
  return {
    action,
    state: path.resolve(values['--state']),
    port: 0,
    ...(values['--connect-config']
      ? { connectConfig: values['--connect-config'] }
      : {}),
  };
}

export function assertStatePath(input, source = process.env) {
  if (
    !path.isAbsolute(input) ||
    input.startsWith('\\\\') ||
    input.startsWith('//') ||
    input.includes('\0')
  )
    throw new Error('StateDir 必须是本机绝对路径');
  const state = path.resolve(input);
  if (process.platform === 'win32' && state.slice(2).includes(':'))
    throw new Error('StateDir 不接受设备流');
  const env = Object.fromEntries(
    Object.entries(source).map(([k, v]) => [k.toUpperCase(), v]),
  );
  const homes = [os.homedir(), env.HOME, env.USERPROFILE]
    .filter(Boolean)
    .map((x) => path.resolve(x));
  const protectedRoots = [
    ...homes.map((x) => path.join(x, '.dsh')),
    env.DSH_HOME,
  ]
    .filter(Boolean)
    .map((x) => path.resolve(x));
  if (
    homes.some((home) => inside(state, home)) ||
    protectedRoots.some((root) => inside(root, state) || inside(state, root)) ||
    state.split(/[\\/]/).some((part) => part.toLowerCase() === '.dsh') ||
    (inside(repo, state) && !inside(path.join(repo, '.dev/plugin-dsh'), state))
  )
    throw new Error('StateDir 与真实用户目录、DSH profile 或仓库源码重叠');
  // Inspect every existing ancestor before creating anything; no junction escape.
  for (let current = state; ; current = path.dirname(current)) {
    try {
      const stat = fs.lstatSync(current);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        path.resolve(fs.realpathSync(current)).toLowerCase() !==
          current.toLowerCase()
      )
        throw new Error('StateDir 祖先必须是普通目录，不能包含链接');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (path.dirname(current) === current) break;
  }
  return state;
}

export function claimState(state) {
  assertStatePath(state);
  if (!fs.existsSync(path.dirname(state)))
    throw new Error('请先创建 StateDir 的父目录');
  fs.mkdirSync(state, { mode: 0o700 }); // Exclusive: never reuse even an empty directory.
}

export function isolatedEnvironment(state, source = process.env) {
  // Allowlist instead of inheriting API keys, real profile overrides, .env or Node hooks.
  const allowed =
    /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|NO_PROXY)$/i;
  const env = Object.fromEntries(
    Object.entries(source).filter(([key]) => allowed.test(key)),
  );
  const p = (...parts) => path.join(state, ...parts);
  return {
    ...env,
    DSH_HOME: p('dsh'),
    HOME: p('home'),
    USERPROFILE: p('home'),
    APPDATA: p('home/roaming'),
    LOCALAPPDATA: p('home/local'),
    XDG_CONFIG_HOME: p('config'),
    XDG_DATA_HOME: p('data'),
    XDG_CACHE_HOME: p('cache'),
    TMP: p('tmp'),
    TEMP: p('tmp'),
    TMPDIR: p('tmp'),
    COREPACK_HOME: p('cache/corepack'),
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_ENABLE_PROJECT_SPEC: '1',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    npm_config_cache: p('cache/npm'),
    npm_config_userconfig: p('config/npmrc'),
    npm_config_globalconfig: p('config/global-npmrc'),
    npm_config_store_dir: p('cache/pnpm'),
    PNPM_HOME: p('cache/pnpm-home'),
    CI: 'true',
    AURIGA_MODE: 'connect',
  };
}

export function buildEnvironment(state, source = process.env) {
  const env = isolatedEnvironment(state, source);
  const approved = Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => /^(AURIGA_PNPM_STORE|COREPACK_HOME)$/i.test(key))
      .map(([key, value]) => [key.toUpperCase(), value]),
  );
  delete env.AURIGA_MODE;
  return { ...env, ...approved };
}

export function connectionPatch(providerId, connect) {
  if (typeof providerId !== 'string' || !providerId || providerId.length > 128)
    throw new Error('团队身份源无效');
  // JSON flow mappings are valid YAML; no interpolation into YAML syntax.
  return (
    '- id: auriga-dsh\n  disabled: false\n  config: ' +
    JSON.stringify({
      connect: connect ?? {
        platformOrigin: origin,
        issuer: origin,
        clientId: 'auriga-beta-native',
        providerId,
        deviceName: 'Auriga Beta isolated DSH',
        allowLocalHttp: true,
      },
    }) +
    '\n'
  );
}

export async function stopOwnedProcess(
  record,
  { identity = processIdentity, kill = (pid) => process.kill(pid) } = {},
) {
  if (!record) return;
  if (
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    typeof record.identity !== 'string' ||
    !record.identity
  )
    throw new Error('进程记录无效');
  const current = identity(record.pid);
  if (!current) return;
  if (current !== record.identity)
    throw new Error('PID 已复用，拒绝终止其他进程');
  kill(record.pid);
  await waitUntil(
    () => identity(record.pid) !== current,
    '自有 DSH 进程没有退出',
    10000,
  );
}

async function stopHostProcesses(state, manifest) {
  let host = manifest.process;
  if (
    !host &&
    manifest.outputProcess &&
    fs.existsSync(path.join(state, 'host-process.json'))
  ) {
    const record = regularJson(path.join(state, 'host-process.json'));
    if (
      record.worker.pid !== manifest.outputProcess.pid ||
      record.worker.identity !== manifest.outputProcess.identity
    )
      throw new Error('输出转发进程记录不匹配，拒绝停止');
    host = record.host;
  }
  await stopOwnedProcess(host);
  if (manifest.outputProcess) {
    try {
      await waitUntil(
        () =>
          processIdentity(manifest.outputProcess.pid) !==
          manifest.outputProcess.identity,
        '输出转发进程未退出',
        5000,
      );
    } catch {
      await stopOwnedProcess(manifest.outputProcess);
    }
  }
}

function regularJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new Error('状态文件必须是无链接普通文件');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function runLogged(
  command,
  args,
  state,
  env,
  name,
  cwd = state,
  install,
) {
  const log = fs.openSync(path.join(state, name + '.log'), 'a', 0o600);
  const timeoutMs = install?.timeoutMs ?? 300000;
  const started = Date.now();
  try {
    if (install)
      fs.writeSync(
        log,
        JSON.stringify({
          command,
          args,
          cwd,
          timeoutMs,
          npmCache: install.npmCache,
        }) + '\n',
      );
    const result = spawnSync(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', log, log],
      timeout: timeoutMs,
    });
    const failure =
      install && (result.error || result.status !== 0)
        ? hostInstallFailure(
            {
              code: result.error?.code ?? result.status,
              signal: result.signal,
              stderr: fs.readFileSync(path.join(state, name + '.log'), 'utf8'),
            },
            timeoutMs,
          )
        : undefined;
    if (install)
      fs.writeSync(
        log,
        JSON.stringify({
          exitCode: result.status,
          signal: result.signal,
          errorCode: result.error?.code ?? null,
          durationMs: Date.now() - started,
          failure,
        }) + '\n',
      );
    if (result.error || result.status !== 0)
      throw new Error(
        install
          ? `${name} 失败：${failure}; npm cache=${install.npmCache}; 查看 StateDir/${name}.log`
          : `${name} 失败（退出码 ${result.status ?? result.error?.code}），查看 StateDir/${name}.log`,
      );
  } finally {
    fs.closeSync(log);
  }
}

export async function discoverProvider(connect) {
  if (connect && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw new Error('所选部署禁止跳过 TLS 验证');
  const selectedOrigin = connect?.platformOrigin ?? origin;
  const response = await fetch(selectedOrigin + '/api/iam/v1/login/providers', {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Beta 团队身份源不可读；请先启动既有 Beta');
  const data = await response.json();
  const providers = data.items?.filter(
    (p) => p.connectorType === 'team-account' && p.primaryStep === 'form',
  );
  if (providers?.length !== 1)
    throw new Error('Beta 必须恰有一个团队账号表单身份源');
  if (connect && providers[0].id !== connect.providerId)
    throw new Error('所选部署的公开身份源与受信安装配置不一致');
  return providers[0].id;
}

async function launch(options) {
  const { state } = options;
  assertStatePath(state);
  const connect = options.connectConfig
    ? readConnect(options.connectConfig)
    : undefined;
  const providerId = await discoverProvider(connect);
  claimState(state);
  privatePath(state, true);
  const lock = path.join(state, 'plugin-dsh.lock');
  const handle = fs.openSync(lock, 'wx', 0o600);
  try {
    return await prepareLaunch({ ...options, connect }, providerId);
  } finally {
    fs.closeSync(handle);
    fs.unlinkSync(lock);
  }
}

async function prepareLaunch({ state, connect }, providerId) {
  const selectedOrigin = connect?.platformOrigin ?? origin;
  const env = isolatedEnvironment(state);
  for (const dir of [
    'dsh',
    'home',
    'home/roaming',
    'home/local',
    'config',
    'data',
    'cache',
    'tmp',
    'workspace',
    'packages',
  ])
    fs.mkdirSync(path.join(state, dir), { recursive: true, mode: 0o700 });
  fs.writeFileSync(env.npm_config_userconfig, '');
  fs.writeFileSync(env.npm_config_globalconfig, '');
  const manifest = {
    kind: 'auriga-beta-plugin-dsh',
    schema: 1,
    state,
    dshVersion: hostPin.version,
    dshIntegrity: hostPin.integrity,
    nodeVersion: process.version,
    process: null,
  };
  const manifestFile = path.join(state, 'plugin-dsh.json');
  json(manifestFile, manifest);
  Object.assign(manifest, preparePackageManager(state, env));
  json(manifestFile, manifest);
  const dsh = await installHost(state, env);
  runLogged(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(here, 'plugin-dsh-build.ps1'),
      '-StateDir',
      state,
    ],
    state,
    buildEnvironment(state),
    'build',
    repo,
  );
  const tar = path.join(state, 'packages/auriga-dsh-0.0.0.tgz');
  if (!fs.existsSync(tar)) throw new Error('插件成品包缺失');
  const cli = (args, name) =>
    runLogged(
      process.execPath,
      [dsh.bin, ...args],
      state,
      env,
      name,
      path.join(state, 'workspace'),
    );
  cli(['--profile', 'web', '--dump-config'], 'profile-init');
  const profileFile = path.join(state, 'dsh/profiles/web/package.json');
  json(profileFile, {
    ...regularJson(profileFile),
    packageManager: manifest.packageManager,
  });
  cli(
    [
      'plugin',
      '--profile',
      'web',
      'add',
      tar,
      '--ignore-scripts',
      '--store-dir',
      path.join(state, 'cache/pnpm'),
    ],
    'plugin-install',
  );
  fs.writeFileSync(
    path.join(state, 'dsh/profiles/web/cordis.patch.yml'),
    connectionPatch(providerId, connect),
  );
  cli(['--profile', 'web', '--dump-config'], 'profile-config');
  let worker;
  try {
    let startupURL, host, failure;
    worker = fork(path.join(here, 'plugin-dsh-output.mjs'), [state, dsh.bin], {
      cwd: path.join(state, 'workspace'),
      env,
      windowsHide: true,
      detached: true,
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    worker.on('message', (message) => {
      if (message.type === 'started') host = message.host;
      if (message.type === 'url') startupURL = message.url;
      if (message.type === 'failure' || message.type === 'exit') failure = true;
    });
    await new Promise((resolve, reject) => {
      worker.once('spawn', resolve);
      worker.once('error', reject);
    });
    const identity = processIdentity(worker.pid);
    if (!identity) throw new Error('输出转发进程在登记前退出');
    manifest.outputProcess = { pid: worker.pid, identity };
    json(manifestFile, manifest);
    await waitUntil(
      () => {
        if (failure || processIdentity(worker.pid) !== identity)
          throw new Error('DSH 启动失败，请检查 StateDir/dsh.log');
        return !!host;
      },
      'DSH 未登记，请检查 StateDir/dsh.log',
      10000,
    );
    manifest.process = host;
    json(manifestFile, manifest);
    let url;
    await waitUntil(
      async () => {
        if (failure || processIdentity(host.pid) !== host.identity)
          throw new Error('DSH 启动失败，请检查 StateDir/dsh.log');
        const found = startupURL;
        if (!found) return false;
        const parsed = new URL(found);
        try {
          const exchange = await fetch(found, {
            redirect: 'manual',
            signal: AbortSignal.timeout(2000),
          });
          const cookie = exchange.headers
            .getSetCookie()
            .map((line) => line.split(';')[0])
            .join('; ');
          const response = await fetch(parsed.origin + '/auriga/local-login', {
            headers: { cookie },
            redirect: 'manual',
            signal: AbortSignal.timeout(2000),
          });
          if (response.status !== 200) return false;
          const page = await response.text();
          if (!page.includes('auriga')) return false;
          const status = await fetch(
            parsed.origin + '/auriga/local-login/status',
            {
              headers: { cookie },
              redirect: 'manual',
              signal: AbortSignal.timeout(2000),
            },
          );
          if (!status.ok || (await status.json()).available !== true)
            return false;
          const settings = await fetch(
            parsed.origin + '/auriga/settings/state',
            {
              headers: { cookie },
              redirect: 'manual',
              signal: AbortSignal.timeout(2000),
            },
          );
          if (!settings.ok) return false;
          const configured = await settings.json();
          if (
            configured.platformOrigin !== selectedOrigin ||
            configured.activeOrigin !== selectedOrigin
          )
            return false;
          const view = await fetch(parsed.origin + '/auriga/settings/view.js', {
            headers: { cookie },
            redirect: 'manual',
            signal: AbortSignal.timeout(2000),
          });
          if (!view.ok || !(await view.text()).includes('createSettingsView'))
            return false;
        } catch {
          return false;
        }
        url = found;
        return true;
      },
      'DSH 插件登录路由未就绪，请检查 StateDir/dsh.log',
      60000,
    );
    manifest.startupChecks = {
      login: true,
      settingsState: true,
      settingsModule: true,
    };
    json(manifestFile, manifest);
    console.log(
      `DSH ${dsh.version}；全新隔离 profile 已启动，登录入口和设置接口自检通过。\n本机 URL（含宿主启动票据，仅私下打开）：${url}\nStateDir：${state}`,
    );
    worker.disconnect();
    worker.unref();
  } catch (error) {
    await stopHostProcesses(state, manifest);
    if (!manifest.outputProcess && worker?.pid) worker.kill();
    manifest.process = null;
    manifest.outputProcess = null;
    json(manifestFile, manifest);
    throw error;
  }
}

export async function main(args) {
  const options = parseArguments(args);
  if (process.platform !== 'win32') throw new Error('本脚手架要求原生 Windows');
  assertStatePath(options.state);
  if (options.action === 'launch') return launch(options);
  privatePath(options.state);
  const file = path.join(options.state, 'plugin-dsh.json');
  const manifest = regularJson(file);
  if (
    manifest.kind !== 'auriga-beta-plugin-dsh' ||
    manifest.schema !== 1 ||
    manifest.state !== options.state
  )
    throw new Error('不是本脚手架创建的 StateDir');
  const lock = path.join(options.state, 'plugin-dsh.lock');
  const handle = fs.openSync(lock, 'wx', 0o600);
  try {
    if (options.action === 'stop') {
      await stopHostProcesses(options.state, manifest);
      manifest.process = null;
      manifest.outputProcess = null;
      json(file, manifest);
      console.log('隔离 DSH 已停止；保留测试数据，不影响 Beta 或用户 DSH。');
    } else {
      console.log(
        JSON.stringify({
          dshVersion: manifest.dshVersion,
          running:
            !!manifest.process &&
            processIdentity(manifest.process.pid) === manifest.process.identity,
        }),
      );
    }
  } finally {
    fs.closeSync(handle);
    fs.unlinkSync(lock);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
