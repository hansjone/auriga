import { normalizePlatformBinding } from '../runtime/platform-origin.mjs';
import {
  MIGRATION_FILE,
  verifyMigrationPolicy,
} from '../runtime/platform-migration-policy.mjs';
import {
  SITE_TRUST_FILE,
  SITE_TRUST_LIMIT,
  verifySiteTrust,
} from '../runtime/platform-site-trust.mjs';
import {
  readBoundedJsonFile,
  validateBundledProxyConfig,
} from '../runtime/network-proxy.mjs';
/**
 * Build the Desktop installer package.
 *
 *   node scripts/build.mjs [--target win-x64|linux-x64] [--upstream <dsh version>]
 *        [--plugin-tgz <file>] [--out <dir>] [--cache <dir>] [--no-zip]
 *
 * Upstream DSH is a replaceable, version-pinned component: changing
 * `--upstream` (or upstream.json) rebuilds the package against another DSH
 * release. Nothing of upstream is modified; it is installed from npm as-is.
 * Default target follows the host OS; Windows still produces the SFX exe.
 */
import { Buffer } from 'node:buffer';
import { createPublicKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compileHelper,
  compileLauncher,
  compileTray,
  makeExe,
} from './make-exe.mjs';
import {
  copyBrokerArtifact,
  verifyBrokerArtifact,
} from '../../shell-auth/artifact.mjs';
import { parse as parseVersion } from '../runtime/semver-lite.mjs';
import { satisfiesMin } from '../runtime/semver-lite.mjs';
import {
  PINNED_TREES,
  DESKTOP_CORE_DIR,
  DESKTOP_MEMWIKI_DIR,
  computeId,
  isPinnedPath,
  treeDigest,
} from '../runtime/verify.mjs';
import { sha256File, assertNoSecrets, listFiles } from './lib/files.mjs';
import { verifyInputs } from '../../../scripts/client-release/inputs.mjs';
import {
  matchTools,
  toolsBaselineOption,
} from '../../../scripts/client-release/baseline.mjs';
import {
  clientPlatform,
  hostClientTarget,
} from '../../../scripts/client-release/platform.mjs';
import { assemblePython, pythonLockForTarget } from './python-runtime.mjs';
import {
  gitRuntimeScanException,
  readGitLock,
  prepareGitArchive,
  stageGitRuntime,
} from './git-runtime.mjs';
import {
  readPostgresLock,
  preparePostgresArchive,
  stagePostgresRuntime,
} from './postgres-runtime.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const installerDir = resolve(here, '..');
const pluginDir = resolve(installerDir, '..', 'dsh-plugin');
export function validateResourceRoots(trust) {
  if (
    !trust ||
    typeof trust !== 'object' ||
    Array.isArray(trust) ||
    Object.keys(trust).sort().join() !== 'downgrade,release,revocation'
  )
    throw new Error('invalid resource trust roles');
  const fixtureKeys = Object.values(
    JSON.parse(
      readFileSync(
        join(installerDir, '../../contracts/resource/unified-vectors.json'),
        'utf8',
      ),
    ).trust,
  ).map((k) => k.publicKeySpkiBase64);
  const canonicalKeys = [];
  const normalized = { ...trust };
  for (const role of ['release', 'revocation', 'downgrade']) {
    const root = trust[role];
    if (
      !root ||
      typeof root !== 'object' ||
      Array.isArray(root) ||
      Object.keys(root).sort().join() !== 'kid,publicKeySpkiBase64' ||
      typeof root.kid !== 'string' ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(root.kid) ||
      typeof root.publicKeySpkiBase64 !== 'string'
    )
      throw new Error('invalid resource trust root');
    const encoded = root.publicKeySpkiBase64.trim();
    if (/\s/.test(encoded))
      throw new Error('invalid resource trust public key encoding');
    const der = Buffer.from(encoded, 'base64');
    if (der.toString('base64') !== encoded)
      throw new Error('invalid resource trust public key encoding');
    const key = createPublicKey({
      key: der,
      type: 'spki',
      format: 'der',
    });
    if (key.asymmetricKeyType !== 'ed25519')
      throw new Error('resource trust must be Ed25519');
    const canonical = key
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    if (fixtureKeys.includes(canonical))
      throw new Error('public test resource key cannot be deployed');
    if (canonical !== encoded) throw new Error('invalid resource trust SPKI');
    canonicalKeys.push(canonical);
    normalized[role] = { ...root, publicKeySpkiBase64: canonical };
  }
  if (new Set(canonicalKeys).size !== 3)
    throw new Error('resource trust roles require independent keys');
  if (new Set(Object.values(trust).map((root) => root.kid)).size !== 3)
    throw new Error('resource trust roles require independent kids');
  return normalized;
}
const MAX_UAC_CONFIG_BYTES = 65536;
/** Validate an optional site UAC config directory containing adapter.json + provider.json. */
export function validateUacConfigDir(dir) {
  if (typeof dir !== 'string' || !dir.trim())
    throw new Error('invalid --uac-config-dir');
  const rootStat = lstatSync(dir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('--uac-config-dir must be a regular directory');
  const readRegularJson = (name) => {
    const file = join(dir, name);
    const st = lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_UAC_CONFIG_BYTES)
      throw new Error(`invalid UAC config file: ${name}`);
    const bytes = readFileSync(file);
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error(`invalid UAC JSON object: ${name}`);
    return { bytes, parsed };
  };
  const adapter = readRegularJson('adapter.json');
  const provider = readRegularJson('provider.json');
  const providerKeys = Object.keys(provider.parsed);
  if (
    providerKeys.some(
      (k) => !['baseUrl', 'systemCode', 'revalidation'].includes(k),
    ) ||
    typeof provider.parsed.baseUrl !== 'string' ||
    !provider.parsed.baseUrl.trim() ||
    typeof provider.parsed.systemCode !== 'string' ||
    !provider.parsed.systemCode.trim()
  )
    throw new Error('invalid UAC provider.json');
  return { adapterBytes: adapter.bytes, providerBytes: provider.bytes };
}
const isWin = process.platform === 'win32';
// Git Bash's GNU tar treats `D:` as a remote host; use the Windows bsdtar.
const DEFAULT_TAR = isWin
  ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  : '/usr/bin/tar';

function npmFlags(target) {
  return [
    '--omit=dev',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    `--os=${target.npmOs}`,
    `--cpu=${target.npmCpu}`,
  ];
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--'))
      throw new Error(`unexpected argument ${argv[i]}`);
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: isWin && /^(npm|npx)$/.test(command),
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').slice(-800)}`,
    );
  return result.stdout;
}

const NOTICE = [
  'Auriga DSH',
  '',
  'Auriga DSH is built on the open-source DSH (@deepseek-ai/dsh, MIT License).',
  'The upstream package is installed unmodified; its licence text is kept in',
  'LICENSE.dsh.txt. Auriga DSH is not an official DeepSeek product and is not',
  'endorsed by DeepSeek. Node.js is bundled under its own licence (LICENSE.node.txt).',
  '',
].join('\r\n');

/**
 * Secret scan over everything we ship, including the expanded plugin tarball.
 * Existing exclusions cover pinned dependencies. MinGit false positives are
 * excluded only when the exact path and hash match the upstream distribution.
 */
export function scanForSecrets(stage, tgz, work, tar = DEFAULT_TAR) {
  const upstreamGitFile = gitRuntimeScanException(stage);
  const thirdParty = (p) =>
    (p.startsWith('/payload/upstream/app/node_modules/') &&
      (!p.startsWith('/payload/' + DESKTOP_CORE_DIR + '/') ||
        p.startsWith('/payload/' + DESKTOP_CORE_DIR + '/node_modules/'))) ||
    p.startsWith('/payload/tools/pnpm/node_modules/') ||
    p.startsWith('/payload/upstream/node/') ||
    upstreamGitFile(p) ||
    (p.startsWith('/payload/runtime/postgres/') &&
      p !== '/payload/runtime/postgres/auriga-postgres.json') ||
    (p.startsWith('/payload/runtime/python/') &&
      p !== '/payload/runtime/python/runtime.json') ||
    (p.startsWith('/payload/auriga/plugin/node_modules/') &&
      !p.startsWith('/payload/auriga/plugin/node_modules/auriga-dsh/'));
  assertNoSecrets(stage, thirdParty);
  const expanded = join(work, 'plugin-tgz-scan');
  rmSync(expanded, { recursive: true, force: true });
  mkdirSync(expanded, { recursive: true });
  run(tar, ['-xf', tgz, '-C', expanded]);
  assertNoSecrets(expanded, () => false);
}

function dirSize(dir) {
  let total = 0;
  for (const f of listFiles(dir)) total += statSync(join(dir, f)).size;
  return total;
}

const PLATFORM_DIRS = /^(linux|darwin|android|freebsd|openbsd|win32)(?:-|$)/;

/** Remove source maps, type declarations, readmes and other-platform prebuilds. */
export function slim(modules, counter, target) {
  const nativePrefix = `${target.os}-${target.arch}`;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          basename(dir) === 'prebuilds' &&
          PLATFORM_DIRS.test(entry.name) &&
          entry.name !== target.os &&
          entry.name !== nativePrefix &&
          !entry.name.startsWith(nativePrefix + '-')
        ) {
          counter.files += listFiles(full).length;
          rmSync(full, { recursive: true, force: true });
        } else walk(full);
      } else if (
        /\.(map|d\.ts|d\.mts|d\.cts)$/.test(entry.name) ||
        // Names such as history.js are runtime imports. Only trim bare
        // documentation names or known documentation file extensions.
        /^(README|CHANGELOG|HISTORY)(?:\.(?:[\w.-]+\.)?(?:md|mdx|markdown|txt|rst|adoc))?$/i.test(
          entry.name,
        )
      ) {
        rmSync(full);
        counter.files += 1;
      }
    }
  };
  walk(modules);
}

async function download(url, file) {
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

export async function nodeRuntime(
  version,
  expected,
  cache,
  offline = false,
  target = clientPlatform('win-x64'),
) {
  if (!offline) mkdirSync(cache, { recursive: true });
  const name = target.nodeArchive(version);
  const archive = join(cache, name);
  const base = `https://nodejs.org/dist/v${version}`;
  let sha = expected;
  if (offline && (!sha || !existsSync(archive)))
    throw new Error(`缺少离线输入：${name} 或固定摘要`);
  if (!sha) {
    const sums = join(cache, `SHASUMS256-${version}.txt`);
    if (!existsSync(sums)) await download(`${base}/SHASUMS256.txt`, sums);
    const line = readFileSync(sums, 'utf8')
      .split('\n')
      .find((l) => l.trim().endsWith(` ${name}`));
    if (!line) throw new Error(`no checksum for ${name}`);
    sha = line.trim().split(/\s+/)[0];
  }
  if (!existsSync(archive)) await download(`${base}/${name}`, archive);
  const actual = sha256File(archive);
  if (actual !== sha) {
    if (!offline) rmSync(archive, { force: true });
    throw new Error(`node runtime checksum mismatch: ${actual} != ${sha}`);
  }
  return { zip: archive, archive, sha256: actual };
}

function readTgzPackageJson(tgz, tar) {
  return JSON.parse(run(tar, ['-xOf', tgz, 'package/package.json']));
}

export async function build(args, expectedTools) {
  if (typeof args['broker-artifact'] !== 'string')
    throw new Error('--broker-artifact is required');
  const target = clientPlatform(args.target ?? hostClientTarget());
  const flags = npmFlags(target);
  const resourceTrust = args['resource-trust-json']
    ? validateResourceRoots(
        JSON.parse(readFileSync(args['resource-trust-json'], 'utf8')),
      )
    : null;
  const uacConfig = args['uac-config-dir']
    ? validateUacConfigDir(args['uac-config-dir'])
    : null;
  const migrationPolicy = args['platform-https-migration']
    ? readBoundedJsonFile(resolve(args['platform-https-migration']))
    : null;
  if (
    args['platform-site-trust'] &&
    (!args['release-public-key'] || !args['desktop-version'])
  )
    throw new Error(
      'site trust requires a release public key and Desktop version',
    );
  const siteTrustEnvelope = args['platform-site-trust']
    ? readBoundedJsonFile(
        resolve(args['platform-site-trust']),
        SITE_TRUST_LIMIT,
      )
    : null;
  const siteTrust = args['platform-site-trust']
    ? verifySiteTrust(siteTrustEnvelope, {
        publicKey: readFileSync(args['release-public-key']),
        version: args['desktop-version'],
      })
    : null;
  const address = args['platform-origin'] ?? siteTrust?.origin;
  const platform = address
    ? normalizePlatformBinding(address, {
        accessMode: args['platform-access-mode'],
        confirmedOrigin: args['confirm-platform-origin'],
      })
    : null;
  if (
    siteTrust &&
    (siteTrust.origin !== platform.origin ||
      (migrationPolicy && siteTrust.origin !== migrationPolicy.to))
  )
    throw new Error(
      'installer address or migration target differs from the signed site origin',
    );
  if (args['platform-https-migration']) {
    if (!args['release-public-key'] || !args['desktop-version'])
      throw new Error(
        'HTTPS migration requires a release public key and Desktop version',
      );
    verifyMigrationPolicy(migrationPolicy, {
      publicKey: readFileSync(args['release-public-key']),
      version: args['desktop-version'],
    });
  }
  const config = JSON.parse(
    readFileSync(join(installerDir, 'upstream.json'), 'utf8'),
  );
  const offline = args.offline === true;
  const inputs = offline
    ? verifyInputs(
        args['offline-inputs'],
        args['offline-inputs-sha256'],
        undefined,
        {
          toolsBaseline: toolsBaselineOption(),
          target: target.target,
        },
      )
    : null;
  if (expectedTools && !matchTools(inputs?.verifiedTools, expectedTools))
    throw new Error('系统工具在构建期间发生变化，请重新核对工具基线');
  const tar =
    offline && target.os === 'linux'
      ? inputs.verifiedTools.find((tool) => tool.name === 'tar').path
      : DEFAULT_TAR;
  if (offline && args.upstream && args.upstream !== config.dsh)
    throw new Error('离线构建不能更换未批准的 DSH 版本');
  if (offline && !args['plugin-tgz'])
    throw new Error('离线构建必须提供本地重建的插件包');
  const dshVersion = args.upstream ?? config.dsh;
  const pinned = !args.upstream || args.upstream === config.dsh;
  const out = resolve(args.out ?? join(installerDir, 'target'));
  const cache = resolve(args.cache ?? join(out, 'cache'));
  const work = join(out, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  // 1. Our plugin tarball and the version lock against the chosen upstream.
  let tgz = args['plugin-tgz'] ? resolve(args['plugin-tgz']) : null;
  if (!tgz) {
    const name = run('npm', ['pack', '--pack-destination', work], {
      cwd: pluginDir,
    })
      .trim()
      .split('\n')
      .pop();
    tgz = join(work, name);
  }
  const pluginPkg = readTgzPackageJson(tgz, tar);
  if (
    (process.env.GITHUB_REF_NAME?.startsWith('desktop-v') ||
      process.env.RELEASE_BUILD === 'true') &&
    pluginPkg.version === '0.0.0-ci'
  )
    throw new Error(
      'CI placeholder plugin version forbidden in Desktop release',
    );
  if (!satisfiesMin(dshVersion, pluginPkg.engines?.dsh))
    throw new Error(
      `plugin ${pluginPkg.name}@${pluginPkg.version} requires dsh ${pluginPkg.engines?.dsh}, upstream is ${dshVersion}`,
    );
  const desktopVersion =
    args['desktop-version'] ??
    JSON.parse(readFileSync(join(installerDir, 'desktop.json'), 'utf8'))
      .version;
  parseVersion(desktopVersion);
  const bundleName = `${desktopVersion}-dsh${dshVersion}`;

  // 2. Stage the payload.
  const stage = join(out, `auriga-desktop-${bundleName}-${target.target}`);
  rmSync(stage, { recursive: true, force: true });
  const payload = join(stage, 'payload');
  mkdirSync(payload, { recursive: true });

  const nodeSha = config[target.nodeShaField];
  if (!nodeSha) throw new Error(`upstream.json missing ${target.nodeShaField}`);
  const node = await nodeRuntime(
    config.node,
    nodeSha,
    inputs ? join(inputs.directory, 'runtime') : cache,
    offline,
    target,
  );
  const nodeTmp = join(work, 'node');
  mkdirSync(nodeTmp, { recursive: true });
  run(tar, ['-xf', node.archive, '-C', nodeTmp]);
  const nodeSrc = join(nodeTmp, target.nodeExtractDir(config.node));
  mkdirSync(join(payload, 'upstream', 'node'), { recursive: true });
  const runtimeNode = join(payload, 'upstream', 'node', target.nodeBin);
  mkdirSync(dirname(runtimeNode), { recursive: true });
  cpSync(join(nodeSrc, target.nodeBin), runtimeNode);
  cpSync(join(nodeSrc, 'LICENSE'), join(payload, 'upstream', 'node/LICENSE'));
  if (target.os === 'linux') chmodSync(runtimeNode, 0o755);

  if (target.target === 'win-x64' || target.target === 'linux-x64') {
    await assemblePython({
      tar,
      payload,
      inputs: inputs ? inputs.directory : cache,
      offline,
      lockFile: pythonLockForTarget(target.target),
    });
  }
  const gitLock = readGitLock(resolve(installerDir, '../..'), target.target);
  if (gitLock) {
    const gitArchive = await prepareGitArchive(
      gitLock,
      inputs ? join(inputs.directory, 'runtime') : cache,
      offline ? undefined : download,
    );
    stageGitRuntime(gitLock, gitArchive, payload, (archive, directory) =>
      run(tar, ['-xf', archive, '-C', directory]),
    );
  }
  const pgLock = readPostgresLock(
    resolve(installerDir, '../..'),
    target.target,
  );
  if (pgLock) {
    const pgDir = inputs ? join(inputs.directory, 'runtime') : cache;
    const pgArchivePath = join(pgDir, pgLock.filename);
    if (offline && !existsSync(pgArchivePath)) {
      console.warn(
        `[auriga-pg] Offline input missing (${pgLock.filename}); skipping optional bundled PostgreSQL runtime.`,
      );
    } else {
      const pgArchive = await preparePostgresArchive(
        pgLock,
        pgDir,
        offline ? undefined : download,
      );
      stagePostgresRuntime(
        pgLock,
        pgArchive,
        payload,
        (archive, directory) => run(tar, ['-xf', archive, '-C', directory]),
        target.target === 'win-x64' || target.os === 'win32'
          ? 'win32'
          : 'linux',
      );
    }
  }

  const app = join(payload, 'upstream', 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify(
      {
        name: 'auriga-upstream-dsh',
        private: true,
        dependencies: { '@deepseek-ai/dsh': dshVersion },
      },
      null,
      2,
    ) + '\n',
  );
  const committedLock = join(
    installerDir,
    'locks',
    `dsh-${dshVersion}.package-lock.json`,
  );
  const locked = existsSync(committedLock);
  if (offline) {
    if (!locked) throw new Error('离线构建缺少固定 DSH 依赖锁');
    cpSync(join(inputs.directory, 'upstream-app'), app, { recursive: true });
    if (
      sha256File(join(app, 'package-lock.json')) !== sha256File(committedLock)
    )
      throw new Error('离线 DSH 闭包与当前锁不符');
  } else if (locked) {
    cpSync(committedLock, join(app, 'package-lock.json'));
    run('npm', ['ci', ...flags], { cwd: app });
  } else {
    run('npm', ['install', ...flags], { cwd: app });
  }
  const lockFile = join(app, 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  const dshEntry = lock.packages['node_modules/@deepseek-ai/dsh'];
  if (dshEntry?.version !== dshVersion)
    throw new Error(
      `lock resolves dsh ${dshEntry?.version}, expected ${dshVersion}`,
    );
  const registryIntegrity = offline
    ? config.dshIntegrity
    : JSON.parse(
        run('npm', [
          'view',
          `@deepseek-ai/dsh@${dshVersion}`,
          'dist.integrity',
          '--json',
        ]),
      );
  if (dshEntry.integrity !== registryIntegrity)
    throw new Error('dsh integrity differs between lock and registry');
  if (
    pinned &&
    config.dshIntegrity &&
    dshEntry.integrity !== config.dshIntegrity
  )
    throw new Error('dsh integrity differs from upstream.json pin');
  if (!locked) {
    mkdirSync(join(out, 'locks'), { recursive: true });
    cpSync(lockFile, join(out, 'locks', `dsh-${dshVersion}.package-lock.json`));
  }

  // 3. Plugin closure (production dependencies only, no install scripts).
  const plugin = join(work, 'plugin-closure');
  mkdirSync(plugin, { recursive: true });
  writeFileSync(
    join(plugin, 'package.json'),
    '{"name":"auriga-plugin-closure","private":true}\n',
  );
  if (offline) {
    const deps = join(inputs.directory, 'plugin-deps');
    const dependencyPackage = JSON.parse(
      readFileSync(join(deps, 'package.json'), 'utf8'),
    );
    if (
      JSON.stringify(dependencyPackage.dependencies) !==
      JSON.stringify(pluginPkg.dependencies)
    )
      throw new Error('离线插件依赖变化，请重新准备 devkit');
    cpSync(join(deps, 'node_modules'), join(plugin, 'node_modules'), {
      recursive: true,
    });
    const expanded = join(work, 'offline-plugin');
    mkdirSync(expanded);
    run(tar, ['-xf', tgz, '-C', expanded]);
    cpSync(join(expanded, 'package'), join(plugin, 'node_modules/auriga-dsh'), {
      recursive: true,
    });
  } else {
    run('npm', ['install', ...flags, '--omit=peer', '--no-package-lock', tgz], {
      cwd: plugin,
    });
  }
  mkdirSync(join(payload, 'auriga', 'plugin'), { recursive: true });
  cpSync(tgz, join(payload, 'auriga', 'plugin', 'auriga-dsh.tgz'));

  // 3b. Size trimming (no runtime code removed).
  const sizeBefore = dirSize(app) + dirSize(join(plugin, 'node_modules'));
  const removed = { files: 0 };
  slim(join(app, 'node_modules'), removed, target);
  slim(join(plugin, 'node_modules'), removed, target);
  const withoutLibreoffice = args['without-libreoffice'] === true;
  if (withoutLibreoffice)
    rmSync(join(app, 'node_modules', '@deepseek-ai', target.libreofficeKit), {
      recursive: true,
      force: true,
    });
  const sizeAfter = dirSize(app) + dirSize(join(plugin, 'node_modules'));
  const core = join(payload, DESKTOP_CORE_DIR);
  renameSync(join(plugin, 'node_modules', 'auriga-dsh'), core);
  renameSync(join(plugin, 'node_modules'), join(core, 'node_modules'));
  const anchor = join(app, 'package.json');
  const memwiki = join(payload, DESKTOP_MEMWIKI_DIR);
  // The offline release entry imports this module before its isolated workspace
  // has dependencies. Resolve Memwiki's locked esbuild only at packaging time.
  const { packageMemwiki } = await import('../../memwiki/package.mjs');
  await packageMemwiki(memwiki, join(core, 'browser-entry.js'));
  const appPackage = JSON.parse(readFileSync(anchor, 'utf8'));
  appPackage.dependencies['auriga-dsh'] = pluginPkg.version;
  writeFileSync(anchor, JSON.stringify(appPackage, null, 2) + '\n');
  const coreManifest = join(core, 'package.json');
  const corePackage = JSON.parse(readFileSync(coreManifest, 'utf8'));
  // The desktop entry adds the mandatory Loader row. A profile-level toggle
  // only selects this empty bundle metadata and cannot duplicate the row.
  corePackage.dsh.bundle.patch = './desktop-bundle.yml';
  writeFileSync(coreManifest, JSON.stringify(corePackage, null, 2) + '\n');
  writeFileSync(join(core, 'desktop-bundle.yml'), '[]\n');

  // 3c. pnpm (the plugin manager shells out to it); pinned and verified against the registry.
  const pnpmDir = join(payload, 'tools', 'pnpm');
  mkdirSync(pnpmDir, { recursive: true });
  writeFileSync(
    join(pnpmDir, 'package.json'),
    JSON.stringify({
      name: 'auriga-tools-pnpm',
      private: true,
      dependencies: { pnpm: config.pnpm },
    }) + '\n',
  );
  if (offline)
    cpSync(join(inputs.directory, 'payload-pnpm'), pnpmDir, {
      recursive: true,
    });
  else run('npm', ['install', ...flags], { cwd: pnpmDir });
  const pnpmLock = JSON.parse(
    readFileSync(join(pnpmDir, 'package-lock.json'), 'utf8'),
  );
  const pnpmIntegrity = pnpmLock.packages['node_modules/pnpm']?.integrity;
  const pnpmRegistry = offline
    ? config.pnpmIntegrity
    : JSON.parse(
        run('npm', ['view', `pnpm@${config.pnpm}`, 'dist.integrity', '--json']),
      );
  if (!pnpmIntegrity || pnpmIntegrity !== pnpmRegistry)
    throw new Error('pnpm integrity mismatch');
  if (config.pnpmIntegrity && config.pnpmIntegrity !== pnpmIntegrity)
    throw new Error('pnpm integrity differs from upstream.json pin');
  mkdirSync(join(payload, 'tools', 'bin'), { recursive: true });
  if (target.target === 'win-x64') {
    writeFileSync(
      join(payload, 'tools', 'bin', 'pnpm.cmd'),
      '@echo off\r\n"%~dp0..\\..\\upstream\\node\\node.exe" "%~dp0..\\pnpm\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n',
    );
  } else {
    const pnpmSh = join(payload, 'tools', 'bin', 'pnpm');
    writeFileSync(
      pnpmSh,
      '#!/usr/bin/env bash\n' +
        'ROOT=$(cd -- "$(dirname -- "$0")/../.." && pwd)\n' +
        'exec "$ROOT/upstream/node/bin/node" "$ROOT/tools/pnpm/node_modules/pnpm/bin/pnpm.cjs" "$@"\n',
    );
    chmodSync(pnpmSh, 0o755);
  }

  // 3d. Licences: upstream MIT text is kept, product notice added.
  mkdirSync(join(payload, 'licenses'), { recursive: true });
  cpSync(
    join(app, 'node_modules', '@deepseek-ai', 'dsh', 'LICENSE'),
    join(payload, 'licenses', 'LICENSE.dsh.txt'),
  );
  cpSync(
    join(nodeSrc, 'LICENSE'),
    join(payload, 'licenses', 'LICENSE.node.txt'),
  );
  cpSync(
    join(pluginDir, 'LICENSE'),
    join(payload, 'licenses', 'LICENSE.auriga-dsh.txt'),
  );
  writeFileSync(join(payload, 'licenses', 'NOTICE.txt'), NOTICE);
  const defaultsPayload = {};
  if (platform) {
    const { origin, ...platformBinding } = platform;
    defaultsPayload.platformOrigin = origin;
    defaultsPayload.platformBinding = platformBinding;
  }
  if (args['default-proxy-file']) {
    const proxyFile = resolve(String(args['default-proxy-file']));
    defaultsPayload.networkProxy = validateBundledProxyConfig(
      readBoundedJsonFile(proxyFile),
    );
  }
  if (Object.keys(defaultsPayload).length > 0) {
    mkdirSync(join(payload, 'auriga'), { recursive: true });
    writeFileSync(
      join(payload, 'auriga', 'defaults.json'),
      JSON.stringify(defaultsPayload, null, 2) + '\n',
    );
  }

  // 4. Our own runtime and platform wrappers.
  const shellAuthManifest = copyBrokerArtifact(
    args['broker-artifact'],
    join(payload, 'auriga', 'shell-auth'),
  );
  const pluginBroker = join(core, 'shell-auth');
  verifyBrokerArtifact(pluginBroker);
  for (const path of [
    'broker-manifest.json',
    ...shellAuthManifest.files.map((file) => file.path),
  ]) {
    if (
      sha256File(join(pluginBroker, path)) !==
      sha256File(join(payload, 'auriga', 'shell-auth', path))
    )
      throw new Error('Desktop and plugin broker artifacts differ');
  }
  cpSync(join(installerDir, 'runtime'), join(payload, 'auriga', 'runtime'), {
    recursive: true,
  });
  mkdirSync(join(payload, 'auriga', 'runtime', 'schemas'), { recursive: true });
  for (const name of ['package', 'signatures', 'unified'])
    cpSync(
      join(installerDir, '../../contracts/resource', name + '.schema.json'),
      join(payload, 'auriga', 'runtime', 'schemas', name + '.schema.json'),
    );
  cpSync(
    join(installerDir, '../../contracts/resource/guardian-transitions.json'),
    join(payload, 'auriga/runtime/schemas/guardian-transitions.json'),
  );
  if (resourceTrust) {
    writeFileSync(
      join(payload, 'auriga', 'runtime', 'resource-roots.json'),
      JSON.stringify(resourceTrust),
    );
  }
  if (uacConfig) {
    const uacOut = join(payload, 'auriga', 'uac');
    mkdirSync(uacOut, { recursive: true });
    writeFileSync(join(uacOut, 'adapter.json'), uacConfig.adapterBytes);
    writeFileSync(join(uacOut, 'provider.json'), uacConfig.providerBytes);
  }
  if (args['release-public-key']) {
    const key = createPublicKey(readFileSync(args['release-public-key']));
    if (key.asymmetricKeyType !== 'ed25519')
      throw new Error('Ed25519 release public key required');
    writeFileSync(
      join(payload, 'auriga', 'runtime', 'release-public-key.txt'),
      key.export({ type: 'spki', format: 'pem' }),
    );
  }
  if (migrationPolicy)
    writeFileSync(
      join(payload, 'auriga', 'runtime', MIGRATION_FILE),
      JSON.stringify(migrationPolicy) + '\n',
    );
  if (siteTrust)
    writeFileSync(
      join(payload, 'auriga', 'runtime', SITE_TRUST_FILE),
      JSON.stringify(siteTrustEnvelope) + '\n',
    );
  if (target.target === 'win-x64') {
    cpSync(
      join(installerDir, 'windows', 'launcher'),
      join(payload, 'auriga', 'launcher'),
      { recursive: true },
    );
    // Older launchers are resumed by byte offset after an update (see the
    // launcher header): the shipped bytes must be CRLF on any build machine.
    for (const name of readdirSync(join(payload, 'auriga', 'launcher')))
      if (name.endsWith('.cmd')) {
        const file = join(payload, 'auriga', 'launcher', name);
        writeFileSync(
          file,
          readFileSync(file, 'latin1').replace(/\r?\n/g, '\r\n'),
          'latin1',
        );
      }
    cpSync(
      resolve(installerDir, '../../assets/brand/auriga-dsh.ico'),
      join(payload, 'auriga', 'launcher', 'auriga.ico'),
    );
    cpSync(
      resolve(installerDir, '../../assets/brand/auriga-dsh-white.ico'),
      join(payload, 'auriga', 'launcher', 'auriga-white.ico'),
    );
    // Stable native .exe shortcut target placed in bin\AurigaDesktop.exe on install/upgrade.
    compileLauncher(
      join(payload, 'auriga', 'launcher', 'AurigaDesktop.exe'),
      resolve(installerDir, '../../assets/brand/auriga-dsh.ico'),
      { version: desktopVersion },
    );
    // Tray app (Start menu entry, update/exit owner), built with the Windows C# compiler.
    compileTray(
      join(payload, 'auriga', 'tray', 'AurigaDesktop.exe'),
      resolve(installerDir, '../../assets/brand/auriga-dsh.ico'),
      { version: desktopVersion },
    );
    compileHelper(join(payload, 'auriga', 'runtime', 'auriga-win-helper.exe'), {
      version: desktopVersion,
    });
    for (const f of ['install.ps1', 'install.cmd', 'README.txt'])
      cpSync(join(installerDir, 'windows', f), join(stage, f));
  } else {
    cpSync(
      join(installerDir, 'linux', 'launcher'),
      join(payload, 'auriga', 'launcher'),
      { recursive: true },
    );
    for (const name of [
      'auriga-desktop',
      'auriga-pg',
      'rollback.sh',
      'uninstall.sh',
      'shell-integration.sh',
    ]) {
      const file = join(payload, 'auriga', 'launcher', name);
      if (existsSync(file)) chmodSync(file, 0o755);
    }
    cpSync(
      join(installerDir, 'linux', 'tray'),
      join(payload, 'auriga', 'tray'),
      { recursive: true },
    );
    for (const name of [
      'auriga-desktop-tray',
      'auriga-desktop-tray.mjs',
      'auriga-tray-indicator.py',
    ]) {
      const file = join(payload, 'auriga', 'tray', name);
      if (existsSync(file)) chmodSync(file, 0o755);
    }
    cpSync(
      join(installerDir, 'linux/strict-proxy/guard.py'),
      join(payload, 'auriga/runtime/strict-linux-guard.py'),
    );
    for (const suffix of ['', '-white']) {
      const png = resolve(
        installerDir,
        `../../assets/brand/auriga-dsh${suffix}.png`,
      );
      for (const dest of ['launcher', 'tray'])
        cpSync(png, join(payload, 'auriga', dest, `auriga${suffix}.png`));
    }
    cpSync(
      join(installerDir, 'linux', 'install.sh'),
      join(stage, 'install.sh'),
    );
    cpSync(
      join(installerDir, 'linux', 'README.txt'),
      join(stage, 'README.txt'),
    );
    chmodSync(join(stage, 'install.sh'), 0o755);
  }

  // 5. Manifest: component versions and checksums (upstream tree is pinned by the lock).
  const ours = listFiles(payload).filter((f) => !isPinnedPath(f));
  const manifest = {
    schema: 1,
    id: '',
    bundleVersion: desktopVersion,
    product: 'Auriga Desktop',
    shellAuth: {
      version: shellAuthManifest.version,
      manifestSha256: sha256File(
        join(payload, 'auriga/shell-auth/broker-manifest.json'),
      ),
    },
    target: target.target,
    size: {
      upstreamAndPluginBeforeTrim: sizeBefore,
      afterTrim: sizeAfter,
      trimmedFiles: removed.files,
      withoutLibreoffice,
    },
    pnpm: { version: config.pnpm, integrity: pnpmIntegrity },
    upstream: {
      name: '@deepseek-ai/dsh',
      version: dshVersion,
      integrity: dshEntry.integrity,
      pinnedInRepo: pinned && Boolean(config.dshIntegrity),
      lockSha256: sha256File(lockFile),
      lockCommitted: locked,
      nodeVersion: config.node,
      nodeZipSha256: node.sha256,
    },
    plugin: {
      name: pluginPkg.name,
      scope: 'installation',
      version: pluginPkg.version,
      enginesDsh: pluginPkg.engines.dsh,
      tgzSha256: sha256File(tgz),
    },
    // Digests of the distributed upstream DSH and pnpm trees (not only their locks).
    trees: PINNED_TREES.map((p) => treeDigest(payload, p.slice(0, -1))),
    files: ours.map((f) => ({
      path: f,
      size: statSync(join(payload, f)).size,
      sha256: sha256File(join(payload, f)),
    })),
  };
  const id = computeId(manifest);
  manifest.id = id;
  writeFileSync(
    join(payload, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  scanForSecrets(stage, tgz, work, tar);

  // 6. Package archive.
  let zip = null;
  let archive = null;
  if (!args['no-zip']) {
    if (target.target === 'win-x64') {
      zip = `${stage}.zip`;
      rmSync(zip, { force: true });
      run(tar, ['-a', '-cf', zip, '-C', stage, '.']);
      archive = zip;
    } else {
      archive = join(out, target.setupName(desktopVersion));
      rmSync(archive, { force: true });
      run(tar, ['-czf', archive, '-C', stage, '.']);
    }
  }
  let exe = null;
  if (args.exe) {
    if (target.target !== 'win-x64')
      throw new Error('--exe is only supported for win-x64');
    exe = makeExe({
      stage,
      icon:
        args['installer-icon'] ??
        resolve(installerDir, '../../assets/brand/auriga-dsh.ico'),
      archive: zip,
      out: join(out, target.setupName(desktopVersion)),
      version: desktopVersion,
    });
  }
  return { id, stage, zip, archive, exe, manifest, target: target.target };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const result = await build(parseArgs(process.argv.slice(2)));
  console.log(
    JSON.stringify(
      { id: result.id, stage: result.stage, zip: result.zip, exe: result.exe },
      null,
      2,
    ),
  );
}
