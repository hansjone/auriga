import { BRAND_NAME } from './brand.mjs';
import { GIT_RUNTIME_DIR, gitRuntimeEntry } from './git-runtime.mjs';
import {
  buildRedactedPostgresUrl,
  ensureUserDatabase,
  isProcessAlive,
  listPluginSchemas,
  pgQueryWithMeta,
  postgresDataDir,
  postgresEnvForUser,
  readPostgresState,
  resolvePostgresRuntime,
  runtimeExecEnv,
  startPostgresRuntime,
  stopPostgresRuntime,
  stopPostgresRuntimeSync,
  userDatabaseName,
} from './postgres-runtime.mjs';
import { updateOrigin, normalizePlatformBinding } from './platform-origin.mjs';
import {
  boundSiteTrust,
  desktopReleaseKey,
  loadSiteTrust,
} from './platform-site-trust.mjs';
import { verifyMigrationPolicy } from './platform-migration-policy.mjs';
import {
  MIGRATION_JOURNAL,
  readMigrationPolicy,
  recoverPlatformMigration,
} from './platform-https-migration.mjs';
import {
  cleanupDownloads,
  clearSupersededUpdateFailure,
  holdsTransfer,
  transferLock,
  withUpdateStateLock,
} from './update-state.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { upgradeSkillPatch, yamlParser } from './skill-config.mjs';
import { normalizeLocale, writeDshLocalePreference } from './locale-config.mjs';
import * as processTreeModule from './process-tree.mjs';
const {
  ProcessTree,
  processIdentity,
  sameProcess,
  assertNTFS,
  notifySharedRestart,
} = processTreeModule;
import { Supervisor, packagedTrust } from './supervisor.mjs';
import { superviseDsh } from './desktop-supervision.mjs';
import { startShellAuth, registerFallbackLogin } from './shell-auth.mjs';
import { createShellAuthOwner } from './shell-auth-owner.mjs';
import { createDesktopReporter } from './desktop-report.mjs';
import {
  classifyLaunchError,
  createLaunchLogger,
  launchLogPath,
  readRecentLaunch,
} from './launch-log.mjs';
import { assertLocalPath } from './host-lock.mjs';
import { pathOperationLock, processAlive } from './operation-lock.mjs';
import {
  bundledDefaultsPath,
  createControlledFetch,
  createProxyConfigStore,
  resolveWsProxyAgent,
  sessionProxyConfig,
  startLocalProxyServer,
  stripSystemProxyEnv,
} from './network-proxy.mjs';
import { guardedCommand, prepareStrictGuard } from './strict-guard.mjs';
/**
 * Installer core: pure Node (no dependencies) so it runs under the bundled
 * Node runtime on any platform and under plain `node --test`.
 *
 * Layout under <root> (the install directory, owned via a marker file):
 *   .auriga-desktop-install  ownership marker; uninstall only removes known entries
 *   versions/<id>/           immutable component set (upstream/ + tools/ + auriga/)
 *   install.json             { dataHome, current, previous }  (authoritative pointer)
 *   current.txt              id of the active version (plain text for the .cmd launcher)
 *   bin/                     launchers of the active version
 *   txn.json                 present only while a change is in flight (crash recovery)
 * User data lives in <dataHome>, never inside <root> and never deleted by default.
 *
 * Every change (install, upgrade, manual rollback) is a transaction: the
 * profile is snapshotted first, a journal is written, and any failure or
 * crash before the pointers are committed restores the pre-change state.
 */
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  parse as parsePath,
  relative,
  resolve,
  sep,
} from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { clearInterval, setInterval } from 'node:timers';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import {
  PRODUCT,
  computeId,
  sha256File,
  treeDigest,
  verifyPackage,
  verifyPackageAsync,
  verifyPackageManifest,
} from './verify.mjs';
import {
  createPythonDirectory,
  protectPythonDirectory,
} from './python-protection.mjs';
import {
  cleanPythonEnv,
  preparePythonUser,
  resetPythonUser,
  configurePythonIndex,
  pythonUserFailureReason,
  pythonUserFailureStage,
} from './python-user.mjs';
import { ensureDataHomeWritable } from './data-home-access.mjs';
import { snapshotProfileBackup } from './profile-backup.mjs';
import {
  pruneRetiredHistory,
  recordTiming,
  retireInstallHistory,
} from './install-history.mjs';
import {
  relocateWinHelperIfInside,
  setWinHelperPath,
  spawnWinHelper,
} from './win-helper.mjs';
import { desktopPlatform } from './desktop-platform.mjs';

export const PROFILE = 'auriga';
/** Fixed loopback port for the published Auriga desktop DSH web UI. */
export const DESKTOP_DSH_PORT = 12721;
const PLUGIN = 'auriga-dsh';
const CLIENT_ID = 'auriga-dsh';
const PROVIDER_ID = 'discover';
// The profile points at a tarball inside itself so the bundled pnpm can
// reinstall the plugin (it is not on the npm registry) without breaking it.
const PLUGIN_SPEC = 'file:./.auriga/auriga-dsh.tgz';
const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', PLUGIN];

/** Default the desktop web UI to {@link DESKTOP_DSH_PORT} when no `--port` is given. */
export function desktopLaunchArgs(args = []) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' || args[i].startsWith('--port=')) return [...args];
  }
  return [...args, '--port', String(DESKTOP_DSH_PORT)];
}
const INSTALL_MARKER = '.auriga-desktop-install';
const UNINSTALL_MARKER = '.auriga-desktop-uninstall-pending';
const DATA_MARKER = '.auriga-desktop';
const DATA_OWNER = '.auriga-desktop-data-owner';
/** Everything uninstall may remove from the install directory. */
const OWNED_ENTRIES = [
  'versions',
  'bin',
  'bin.prev',
  'bin.prev.partial',
  'current.txt',
  'install.json',
  'shell.json',
  'txn.json',
  'desktop-update.json',
  'desktop-update.json.tmp',
  'desktop-update.log',
  'desktop-update.log.1',
  'desktop-pending',
  '.desktop-resume',
  '.desktop-update-lock',
  'desktop-origin.json',
  MIGRATION_JOURNAL,
  'desktop-tray.json',
  'desktop-tray.json.tmp',
  'shell.json.tmp',
];

export class CrashError extends Error {}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

/** Retry transient Windows file/dir rename errors caused by AV/EDR or closing handles. */
export function renameWithRetry(
  from,
  to,
  { rename = renameSync, retries = 15 } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (
        !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ||
        attempt >= retries
      )
        throw error;
      Atomics.wait(sleepBuffer, 0, 0, Math.min(50 + attempt * 25, 250));
    }
  }
}

// A scanner holding even one child open can block an NTFS directory rename.
// Only the final version directory gets the longer, cancellable wait.
function* versionRenameDelays(
  from,
  to,
  {
    progress,
    checkpoint,
    onRename,
    platform = process.platform,
    rename = renameSync,
    now = () => performance.now(),
  } = {},
) {
  if (platform !== 'win32') return renameWithRetry(from, to, { rename });
  const start = now();
  let retries = 0;
  let lastCode;
  let outcome = 'failed';
  try {
    for (;;) {
      try {
        rename(from, to);
        outcome = 'succeeded';
        return;
      } catch (error) {
        lastCode = error.code;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(lastCode)) throw error;
        if (!retries) progress?.('wait-files', 0);
        const remaining = 30_000 - (now() - start);
        if (remaining <= 0) throw error;
        yield Math.min(remaining, 50 + retries * 25, 250);
        checkpoint?.();
        retries++;
      }
    }
  } catch (error) {
    if (error instanceof CancelledError) outcome = 'cancelled';
    throw error;
  } finally {
    if (lastCode) {
      try {
        onRename?.({
          outcome,
          retries,
          elapsedMs: Math.round(now() - start),
          lastCode,
        });
      } catch {
        // Logging must not fail a completed rename or mask the original error.
      }
    }
  }
}

// Standalone setup and restart-time installation run in a dedicated process.
export function renameVersionDirectory(from, to, options = {}) {
  const sleep = options.sleep ?? ((ms) => Atomics.wait(sleepBuffer, 0, 0, ms));
  for (const ms of versionRenameDelays(from, to, options)) sleep(ms);
}

/** Retry transient Windows file/dir removal errors caused by AV/EDR or closing handles. */
export function rmWithRetry(
  target,
  { rm = rmSync, retries = 10, retryDelay = 200, ...opts } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      rm(target, opts);
      return;
    } catch (error) {
      if (
        !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code) ||
        attempt >= retries
      )
        throw error;
      Atomics.wait(sleepBuffer, 0, 0, retryDelay);
    }
  }
}

function clearReadOnlyTree(target) {
  let info;
  try {
    info = lstatSync(target);
  } catch {
    return;
  }
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    try {
      chmodSync(target, 0o777);
    } catch {
      /* Best-effort before removing children. */
    }
    let children;
    try {
      children = readdirSync(target);
    } catch {
      return;
    }
    for (const name of children) clearReadOnlyTree(join(target, name));
    return;
  }
  try {
    chmodSync(target, 0o666);
  } catch {
    /* Best-effort before retry. */
  }
}

function rmTreeForce(target) {
  try {
    rmWithRetry(target, { recursive: true, force: true });
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !['EPERM', 'EACCES'].includes(error?.code)
    )
      throw error;
    clearReadOnlyTree(target);
    rmWithRetry(target, { recursive: true, force: true });
  }
}

/** Write via a temp file and rename so readers never see a partial file. */
export function writeAtomic(file, content, ops) {
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, content);
  try {
    renameWithRetry(tmp, file, ops);
  } catch (error) {
    try {
      rmWithRetry(tmp, { force: true });
    } catch {
      /* Preserve the original rename error. */
    }
    throw error;
  }
}
const writeJsonAtomic = (file, value) =>
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');

export function versionDir(root, id) {
  return join(root, 'versions', id);
}

const windowsCuaLog =
  'upstream/app/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.log';

function isRegisteredVersion(state, id) {
  return Boolean(state && (id === state.current || id === state.previous));
}

function assertVersionPath(root, file) {
  assertLocalPath(file);
  if (
    existsSync(file) &&
    norm(realpathSync.native(file)) !==
      norm(join(realpathSync.native(root), relative(root, file)))
  )
    throw new Error('Unexpected installed version path');
}

// Recheck metadata even on a retry where the log has already been archived.
function verifyVersionDirectory(dir, id, expectedTarget) {
  const m = verifyPackage(dir);
  // target is not covered by computeId, but the bundled Node path is.
  const node =
    m.target === 'win-x64'
      ? 'upstream/node/node.exe'
      : 'upstream/node/bin/node';
  if (
    m.id !== id ||
    desktopPlatform(m.target).target !== m.target ||
    !m.files.some((entry) => entry.path === node) ||
    (expectedTarget !== undefined && m.target !== expectedTarget)
  )
    throw new Error('Installed version metadata mismatch');
  return m;
}

// Only stopped, previously installed versions may have a runtime log beside
// the native helper. Keep incoming packages and live pre-staging strict.
function verifyStoppedVersion(root, id, state, replacement = null) {
  const dir = versionDir(root, id);
  try {
    return verifyVersionDirectory(dir, id, replacement?.target);
  } catch (failure) {
    const log = join(dir, windowsCuaLog);
    if (!isRegisteredVersion(state, id) || !existsSync(log)) {
      if (replacement) return null;
      throw failure;
    }
    if (!/^[0-9][a-zA-Z0-9.+-]*$/.test(id)) throw failure;
    const archive = dir + '.runtime-logs';
    assertVersionPath(root, log);
    assertVersionPath(root, archive);
    const info = lstatSync(log);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (replacement && replacement.target !== 'win-x64')
    )
      throw failure;
    let manifest;
    let replaceDamaged = false;
    try {
      manifest = verifyPackageManifest(dir);
      // The platform is not part of computeId. A damaged target field
      // requires reconstruction just like a malformed installed manifest.
      if (manifest.target !== 'win-x64') throw failure;
    } catch (error) {
      if (!replacement) throw error;
      // Only a known replacement of the same version can repair a broken
      // manifest. Never reuse that installed directory, even after moving the log.
      manifest = replacement;
      replaceDamaged = true;
    }
    if (
      manifest.id !== id ||
      manifest.target !== 'win-x64' ||
      manifest.files.some((item) => item.path === windowsCuaLog)
    )
      throw failure;
    const created = mkdirSync(archive, { recursive: true }) !== undefined;
    assertVersionPath(root, archive);
    const saved = join(archive, 'dsh-cua-windows-' + randomUUID() + '.log');
    let moved = false;
    try {
      renameWithRetry(log, saved);
      moved = true;
      if (replaceDamaged) return null;
      // No file or extension is excluded from the manifest check.
      return verifyVersionDirectory(dir, id, 'win-x64');
    } catch (error) {
      // A reinstall can still stage a clean copy of a damaged version.
      // Only the failed installed tree is replaced. Rollback has no such copy.
      if (moved && replacement) return null;
      cleanupAfterFailure(error, 'restore Windows CUA log', () => {
        if (moved) {
          if (existsSync(log)) throw new Error('Runtime log was recreated');
          renameWithRetry(saved, log);
        }
        if (created) removeEmptyDirSafe(archive);
      });
      throw error;
    }
  }
}

export function readState(root) {
  const file = join(root, 'install.json');
  return existsSync(file) ? readJson(file) : null;
}

function writeState(root, state) {
  // install.json is authoritative; current.txt is the launcher's plain-text
  // copy. If a crash separates the two writes, recover() sees the journal and
  // restores the previous state.
  writeJsonAtomic(join(root, 'install.json'), state);
  writeAtomic(join(root, 'current.txt'), state.current + '\n');
}

export function profileDir(dataHome) {
  return join(dataHome, 'profiles', PROFILE);
}

function backupsDir(dataHome) {
  return join(dataHome, 'profile-backups', PROFILE);
}

/** Resolve the upstream `dsh` bin script inside a version directory. */
export function dshBin(dir) {
  const pkgDir = join(
    dir,
    'upstream',
    'app',
    'node_modules',
    '@deepseek-ai',
    'dsh',
  );
  const pkg = readJson(join(pkgDir, 'package.json'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh;
  if (!bin) throw new Error('upstream dsh package declares no dsh bin');
  return join(pkgDir, bin);
}

export const isScopedCore = (dir) =>
  existsSync(join(dir, 'manifest.json')) &&
  readJson(join(dir, 'manifest.json')).plugin?.scope === 'installation';
const scopedCore = (dir) =>
  readJson(join(dir, 'manifest.json')).plugin.scope === 'installation';

function dshArgs(dir, args, mode = 'profile') {
  if (scopedCore(dir))
    return [join(dir, 'auriga/runtime/desktop-dsh.mjs'), mode, ...args];
  if (mode === 'plugin')
    return [dshBin(dir), 'plugin', '--profile', PROFILE, ...args];
  return [dshBin(dir), '--profile', PROFILE, ...args];
}

export function nodeBin(dir) {
  return join(
    dir,
    'upstream',
    'node',
    process.platform === 'win32' ? 'node.exe' : 'bin/node',
  );
}

// ---------------------------------------------------------------- layout --

const norm = (p) =>
  process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);

function isInside(parent, child) {
  const rel = relative(norm(parent), norm(child));
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
  );
}

/**
 * Install directory and data directory must be separate trees, and an
 * existing install directory must be empty or already ours.
 */
export function assertLayout(root, dataHome) {
  assertLocalPath(root);
  assertLocalPath(dataHome);
  if (parsePath(root).root === resolve(root))
    throw new Error('install directory must not be a drive or filesystem root');
  if (isInside(root, dataHome))
    throw new Error('data directory must not be inside the install directory');
  if (isInside(dataHome, root))
    throw new Error('install directory must not be inside the data directory');
  if (
    dataHome
      .split(/[\\/]/)
      .some((part) =>
        /^\.(?:uninstall|auriga-data-purge)-[0-9a-f-]{36}$/i.test(part),
      )
  )
    throw new Error('data directory may not be an uninstall quarantine');
  for (let path = dataHome; path !== dirname(path); path = dirname(path))
    if (
      existsSync(join(path, INSTALL_MARKER)) ||
      existsSync(join(path, UNINSTALL_MARKER))
    )
      throw new Error('data directory may not be an installation directory');
  if (existsSync(root)) {
    const entries = readdirSync(root);
    if (entries.includes(UNINSTALL_MARKER))
      throw new Error('卸载清理尚未完成，请重新登录 Windows 后再安装。');
    if (entries.length > 0 && !entries.includes(INSTALL_MARKER))
      throw new Error(
        `install directory is not empty and is not an ${BRAND_NAME} installation`,
      );
  }
}

function assertOwned(root) {
  if (!existsSync(join(root, INSTALL_MARKER)))
    throw new Error(`not an ${BRAND_NAME} installation: ${root}`);
}

// --------------------------------------------------------------- profile --

function configureSharedSkills(dataHome, target, patch, marker) {
  // Use the locked upstream parser, preserving !!js as inert scalar text.
  // Invalid or conflicting patches are left untouched.
  try {
    if (marker) {
      assertLocalPath(marker);
      if (!existsSync(marker)) return;
      const info = lstatSync(marker);
      const expected = 'Auriga Desktop profile\n';
      if (
        !info.isFile() ||
        info.size !== Buffer.byteLength(expected) ||
        readFileSync(marker, 'utf8') !== expected
      )
        return;
    }
    assertLocalPath(patch);
    const yaml = createRequire(join(target, 'upstream', 'app', 'package.json'))(
      'yaml',
    );
    upgradeSkillPatch(patch, yamlParser(yaml), dataHome, {
      polling: process.platform === 'win32',
      existingOnly: Boolean(marker),
    });
  } catch {
    console.error(
      `${BRAND_NAME} 共享技能配置未启用。[shared_skill_setup_failed]`,
    );
  }
}

function configureDshLocale(dataHome, target, locale) {
  const normalized = normalizeLocale(locale);
  if (!normalized) return;
  try {
    const yaml = createRequire(join(target, 'upstream', 'app', 'package.json'))(
      'yaml',
    );
    writeDshLocalePreference(dataHome, yamlParser(yaml), normalized);
  } catch {
    console.error(`${BRAND_NAME} 语言配置写入失败。[locale_setup_failed]`);
  }
}

/** Seed profile manifest and (only when absent) the patch with the platform address. */
function seedProfile(
  dataHome,
  { platformOrigin, target, isolated = false, upgradeWatch = false },
) {
  const dir = profileDir(dataHome);
  const patch = join(dir, 'cordis.patch.yml');
  // Only a genuinely new profile may receive the baseline. During a Windows
  // upgrade, touch at most the known stock block in an Auriga-owned profile.
  if (existsSync(dir)) {
    if (process.platform === 'win32' && upgradeWatch)
      configureSharedSkills(dataHome, target, patch, join(dir, DATA_MARKER));
    syncBundledUacConfig(dir, target);
    return;
  }
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeFileSync(join(dir, DATA_MARKER), 'Auriga Desktop profile\n');
  const manifestFile = join(dir, 'package.json');
  const existing = {};
  const dependencies = { ...existing.dependencies };
  if (isolated) delete dependencies[PLUGIN];
  else dependencies[PLUGIN] = PLUGIN_SPEC;
  const bundles = [...(existing.dsh?.profile?.bundles ?? [])];
  for (const b of BUNDLES) if (!bundles.includes(b)) bundles.push(b);
  writeFileSync(
    manifestFile,
    JSON.stringify(
      {
        ...existing,
        name: existing.name ?? 'auriga-desktop-profile',
        private: true,
        dependencies,
        dsh: {
          ...existing.dsh,
          profile: { ...existing.dsh?.profile, bundles },
        },
      },
      null,
      2,
    ) + '\n',
  );
  if (!existsSync(patch)) {
    const rows = ['- id: auriga-dsh', '  disabled: false'];
    if (platformOrigin) {
      const origin = new URL(platformOrigin).origin;
      rows.push(
        // The loader row must be complete: with only platformOrigin the plugin
        // rejects the config (issuer/clientId/providerId required) and the
        // login runtime never starts.
        `  config: ${JSON.stringify({ connect: { ...(origin.startsWith('http:') ? { allowLocalHttp: true } : {}), platformOrigin: origin, issuer: origin, clientId: CLIENT_ID, providerId: PROVIDER_ID } })}`,
      );
    } else {
      rows.push('  config: {}');
    }
    writeFileSync(patch, rows.join('\n') + '\n');
  }
  configureSharedSkills(dataHome, target, patch);
  syncBundledUacConfig(dir, target);
}

/** Sync optional site UAC config (adapter.json + provider.json) from the
 * verified version payload into <profile>/auriga-connect/uac/.
 * Rejects symlinks and oversized files; leaves existing profile untouched when
 * the package does not bundle UAC config. */
function syncBundledUacConfig(profileDirectory, target) {
  const srcRoot = join(target, 'auriga', 'uac');
  if (!existsSync(srcRoot)) return;
  const srcRootStat = lstatSync(srcRoot);
  if (!srcRootStat.isDirectory() || srcRootStat.isSymbolicLink())
    throw new Error('invalid bundled UAC config directory');
  const files = ['adapter.json', 'provider.json'];
  const payload = {};
  for (const name of files) {
    const src = join(srcRoot, name);
    const st = lstatSync(src);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 65536)
      throw new Error(`invalid bundled UAC config file: ${name}`);
    payload[name] = readFileSync(src);
  }
  const connectDir = join(profileDirectory, 'auriga-connect');
  if (existsSync(connectDir)) {
    const st = lstatSync(connectDir);
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new Error('auriga-connect must be a regular directory');
  } else {
    mkdirSync(connectDir, { recursive: true });
    if (process.platform !== 'win32') chmodSync(connectDir, 0o700);
  }
  const dstRoot = join(connectDir, 'uac');
  if (existsSync(dstRoot)) {
    const st = lstatSync(dstRoot);
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new Error('auriga-connect/uac must be a regular directory');
  } else {
    mkdirSync(dstRoot, { recursive: true });
    if (process.platform !== 'win32') chmodSync(dstRoot, 0o700);
  }
  // Check the complete destination pair before modifying either file.
  for (const name of files) {
    const dst = join(dstRoot, name);
    if (existsSync(dst)) {
      const st = lstatSync(dst);
      if (!st.isFile() || st.isSymbolicLink())
        throw new Error(`refusing to overwrite non-regular UAC file: ${name}`);
    }
  }
  for (const name of files) {
    const dst = join(dstRoot, name);
    if (
      !existsSync(dst) ||
      lstatSync(dst).size !== payload[name].length ||
      !readFileSync(dst).equals(payload[name])
    )
      writeAtomic(dst, payload[name]);
    if (process.platform !== 'win32') chmodSync(dst, 0o600);
  }
}

// An old launcher silently interprets an unknown user proxy mode as direct.
// Require the guard in the verified release file list before switching the
// active version, including signed downgrades and pre-staged updates.
function assertProxyCompatible(manifest, dataHome) {
  if (manifest.files.some((f) => f.path === 'auriga/runtime/strict-guard.mjs'))
    return;
  if (createProxyConfigStore({ dataHome }).get().config.mode === 'strict')
    throw Object.assign(
      new Error(
        '目标版本不支持系统级强制执行。请先在网络代理设置中关闭该功能，再切换版本。',
      ),
      { code: 'desktop.strict_proxy_unavailable' },
    );
}

function assertGuardianCompatible(target, dataHome) {
  const stateFile = join(dataHome, 'auriga', 'guardian', 'state.json');
  if (
    !existsSync(stateFile) ||
    existsSync(join(target, 'auriga', 'runtime', 'supervisor.mjs'))
  )
    return;
  const state = readJson(stateFile);
  const current = join(dataHome, 'auriga', 'skills-active', 'current');
  if (
    state.guardian?.state !== 'private_only' ||
    state.pendingIsolation ||
    (existsSync(current) && readdirSync(current).length)
  )
    throw new Error(
      '目标版本缺少可信 guardian；请先停用并隔离共享技能再回滚。',
    );
}

const copyTree = (from, to) =>
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });

/**
 * Snapshot the whole profile. The snapshot only counts once its `.complete`
 * marker exists and the directory has its final name.
 */
function snapshotProfile(dataHome, label) {
  snapshotProfileBackup(
    { profile: profileDir(dataHome), base: backupsDir(dataHome), label },
    { rename: renameWithRetry },
  );
}

/** Copy the plugin closure into the profile. */
function syncPlugin(dir, dataHome) {
  const profile = profileDir(dataHome);
  const modules = join(profile, 'node_modules');
  const tarball = join(dir, 'auriga', 'plugin', 'auriga-dsh.tgz');
  if (existsSync(tarball)) {
    mkdirSync(join(profile, '.auriga'), { recursive: true });
    cpSync(tarball, join(profile, '.auriga', 'auriga-dsh.tgz'));
  }
  const source = join(dir, 'auriga', 'plugin', 'node_modules');
  mkdirSync(modules, { recursive: true });
  for (const entry of readdirSync(source)) {
    if (entry === '.package-lock.json') continue;
    if (entry.startsWith('@')) {
      for (const sub of readdirSync(join(source, entry))) {
        const target = join(modules, entry, sub);
        rmWithRetry(target, { recursive: true, force: true });
        mkdirSync(join(modules, entry), { recursive: true });
        copyTree(join(source, entry, sub), target);
      }
    } else {
      const target = join(modules, entry);
      rmWithRetry(target, { recursive: true, force: true });
      copyTree(join(source, entry), target);
    }
  }
}

// ----------------------------------------------------------------- smoke --

/** Environment inherited by DSH and its shell tools; never changes system settings. */
export function launchEnv(
  dir,
  dataHome,
  base = process.env,
  {
    localProxy,
    prepareUserPython = true,
    hostBootId,
    postgres,
    postgresUserId,
  } = {},
) {
  const pathKey =
    Object.keys(base).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const python = join(dir, 'runtime', 'python');
  const pythonPath =
    process.platform === 'win32' ? python : join(python, 'bin');
  let personal;
  if (prepareUserPython) {
    try {
      personal = preparePythonUser(dir, dataHome, base);
    } catch (error) {
      console.error(
        `个人 Python 环境不可用，已使用内置 Python。请在托盘设置中重置个人 Python 环境。[${pythonUserFailureReason(error)}][python_user.stage_${pythonUserFailureStage(error)}]`,
      );
    }
  }
  const gitRoot = join(dir, GIT_RUNTIME_DIR);
  const git = gitRuntimeEntry(gitRoot);
  const pgBinDir =
    postgres?.info?.binDir ??
    resolvePostgresRuntime(dir, { env: base })?.binDir ??
    null;
  const pgEnv = postgres?.info
    ? postgresEnvForUser(postgres.info, postgresUserId)
    : {};
  const extra = [
    process.platform === 'linux' && existsSync(git) ? dirname(git) : null,
    personal?.bin,
    existsSync(python) ? pythonPath : null,
    pgBinDir,
    join(dir, 'tools', 'bin'),
    dirname(nodeBin(dir)),
  ].filter(Boolean);
  const trailing = [
    process.platform === 'win32' && existsSync(git) ? dirname(git) : null,
  ].filter(Boolean);
  const clean = Object.fromEntries(
    Object.entries(stripSystemProxyEnv(cleanPythonEnv(base))).filter(
      ([key]) =>
        !/^(NODE_(OPTIONS|PATH)|AURIGA_DESKTOP_HOST_BOOT_ID)$/i.test(key),
    ),
  );
  const proxyEnv = localProxy
    ? localProxy.env()
    : {
        NO_PROXY: '*',
        no_proxy: '*',
      };
  return {
    ...clean,
    ...proxyEnv,
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(personal
      ? {
          PIP_CONFIG_FILE: personal.config,
          PIP_CONSTRAINT: personal.constraints,
          PIP_REQUIRE_VIRTUALENV: 'true',
          PIP_DISABLE_PIP_VERSION_CHECK: '1',
          PIP_NO_INPUT: '1',
          PIP_NO_INDEX: personal.index ? '0' : '1',
          ...(personal.index ? { PIP_INDEX_URL: personal.index } : {}),
          PIP_RETRIES: '0',
          PIP_TIMEOUT: '5',
          PIP_ONLY_BINARY: ':all:',
          PIP_CACHE_DIR: join(personal.root, 'cache'),
        }
      : {}),
    DSH_HOME: dataHome,
    AURIGA_MEMWIKI_HOME: dataHome,
    ...pgEnv,
    ...(process.platform === 'win32' && hostBootId
      ? { AURIGA_DESKTOP_HOST_BOOT_ID: hostBootId }
      : {}),
    AURIGA_GIT_RUNTIME: gitRoot,
    // Keep the pnpm package store (plugin manager) with the user data, not the system.
    npm_config_store_dir: join(dataHome, 'pnpm-store'),
    [pathKey]: [...extra, base[pathKey], ...trailing]
      .filter(Boolean)
      .join(delimiter),
  };
}

/** Called after the tray stops DSH. Uses the normal installation/data writer locks. */
export function pythonCommand(root, action, { index } = {}) {
  const session = openVersionSession(root);
  try {
    const state = readState(root);
    if (!state) throw new Error('desktop installation missing');
    const dir = versionDir(root, state.current);
    verifyPackage(dir, { trees: false });
    if (action === 'configure')
      return configurePythonIndex(state.dataHome, index);
    if (action !== 'reset') throw new Error('unknown Python action');
    if (!existsSync(join(dir, 'auriga/python/pip.json')))
      throw new Error('此版本未提供个人 Python 环境');
    resetPythonUser(state.dataHome);
    if (!preparePythonUser(dir, state.dataHome))
      throw new Error('此版本未提供个人 Python 环境');
    return { reset: true };
  } finally {
    session.close();
  }
}

/**
 * Companion CLI operations for the embedded plugin PostgreSQL instance:
 *   status | start | stop | url | ensure | schemas | sql | psql | dump | restore
 */
export async function postgresCommand(
  root,
  action = 'status',
  { user, extraArgs = [], env = process.env } = {},
) {
  const state = readState(root);
  if (!state) throw new Error('desktop installation missing');
  const dir = versionDir(root, state.current);
  const runtime = resolvePostgresRuntime(dir, { env });
  const pgState = readPostgresState(state.dataHome);
  const running = Boolean(pgState && isProcessAlive(pgState.pid));
  const effectiveUser =
    user !== undefined && user !== null && String(user).trim()
      ? user
      : env?.PGDATABASE && env.PGDATABASE !== 'postgres'
        ? env.PGDATABASE
        : undefined;
  const dbName = userDatabaseName(effectiveUser);
  const dataDir = postgresDataDir(state.dataHome);

  if (action === 'status') {
    return {
      bundled: Boolean(runtime),
      running,
      hasPgvector: Boolean(pgState?.hasPgvector ?? runtime?.hasPgvector),
      host: pgState?.host ?? null,
      port: pgState?.port ?? null,
      user: pgState?.user ?? 'postgres',
      authenticated: Boolean(pgState?.password),
      pid: running ? pgState.pid : null,
      database: dbName,
      dataDir,
      url: running ? buildRedactedPostgresUrl(pgState, effectiveUser) : null,
    };
  }
  if (!runtime) {
    throw new Error('此版本未内置 PostgreSQL 运行时');
  }
  if (action === 'stop') {
    const stopped = await stopPostgresRuntime(runtime, dataDir, {
      dataHome: state.dataHome,
      env,
    });
    return { stopped, running: false, dataDir };
  }
  if (action === 'start') {
    const started = await startPostgresRuntime({
      installDir: dir,
      dataHome: state.dataHome,
      env,
      initialUserId: effectiveUser,
    });
    if (!started) {
      throw new Error('内置 PostgreSQL 无法启动，请检查运行权限与日志');
    }
    return {
      started: started.owned,
      running: true,
      host: started.info.host,
      port: started.info.port,
      pid: started.info.pid,
      database: dbName,
      url: buildRedactedPostgresUrl(started.info, effectiveUser),
    };
  }
  if (action === 'url') {
    if (!running || !pgState) {
      throw new Error(
        '内置 PostgreSQL 未运行，请先启动 Auriga 桌面端或执行 `auriga-pg start`',
      );
    }
    await ensureUserDatabase(runtime, pgState, effectiveUser, { env });
    return {
      database: dbName,
      running: true,
      url: postgresEnvForUser(pgState, effectiveUser).AURIGA_PG_URL,
    };
  }
  let handle = null;
  let info = running ? pgState : null;
  if (!info) {
    handle = await startPostgresRuntime({
      installDir: dir,
      dataHome: state.dataHome,
      env,
      initialUserId: effectiveUser,
    });
    if (!handle) {
      throw new Error('内置 PostgreSQL 无法启动，请检查运行权限与日志');
    }
    info = handle.info;
  }
  try {
    if (action === 'ensure') {
      const ensured = await ensureUserDatabase(runtime, info, effectiveUser, {
        env,
      });
      return {
        ...ensured,
        url: buildRedactedPostgresUrl(info, effectiveUser),
      };
    }
    if (action === 'schemas') {
      await ensureUserDatabase(runtime, info, effectiveUser, { env });
      const schemas = await listPluginSchemas(runtime, info, effectiveUser, {
        env,
      });
      return { database: dbName, schemas };
    }
    if (action === 'sql') {
      const query = extraArgs.join(' ').trim();
      if (!query) throw new Error('pg sql requires a SQL query argument');
      await ensureUserDatabase(runtime, info, effectiveUser, { env });
      const { columns, rows } = await pgQueryWithMeta({
        host: info.host,
        port: info.port,
        user: info.user,
        password: info.password || '',
        database: dbName,
        sql: query,
      });
      return { database: dbName, columns, rows };
    }
    if (action === 'psql' || action === 'dump' || action === 'restore') {
      await ensureUserDatabase(runtime, info, effectiveUser, { env });
      const tool =
        action === 'psql'
          ? runtime.psql
          : action === 'dump'
            ? runtime.pgDump
            : runtime.pgRestore;
      if (!tool) throw new Error(`内置 PostgreSQL 缺少 ${action} 工具`);
      const toolEnv = {
        ...runtimeExecEnv(runtime, env),
        ...postgresEnvForUser(info, effectiveUser),
      };
      const result = spawnSync(tool, extraArgs, {
        env: toolEnv,
        stdio: 'inherit',
      });
      return { exitCode: result.status ?? 1, database: dbName };
    }
    throw new Error(`unknown pg action: ${action}`);
  } finally {
    if (handle) await handle.stop();
  }
}

export const DEFAULT_SMOKE_TIMEOUT_MS = 120_000;
export const DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS = 300_000;
const MIN_SMOKE_TIMEOUT_MS = 1_000;
const MAX_SMOKE_TIMEOUT_MS = 1_800_000;

/**
 * Resolve the startup smoke timeout in milliseconds.
 * Windows defaults to 300s because first-run AV/EDR scanning of freshly extracted
 * Node/JS files can exceed 120s; non-Windows keeps 120s. `AURIGA_SMOKE_TIMEOUT_MS`
 * (1000..1800000) or an explicit positive `timeoutMs` option overrides the default.
 */
export function resolveSmokeTimeoutMs({
  timeoutMs,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.round(timeoutMs);
  }
  const raw =
    typeof env?.AURIGA_SMOKE_TIMEOUT_MS === 'string'
      ? env.AURIGA_SMOKE_TIMEOUT_MS.trim()
      : '';
  if (/^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (parsed >= MIN_SMOKE_TIMEOUT_MS && parsed <= MAX_SMOKE_TIMEOUT_MS) {
      return parsed;
    }
  }
  return platform === 'win32'
    ? DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS
    : DEFAULT_SMOKE_TIMEOUT_MS;
}

function formatSmokeSeconds(ms) {
  return `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)}s`;
}

function formatSmokeMeta({
  status,
  signal,
  errorCode,
  execMs,
  cleanupMs,
  timeoutMs,
  cleanupErrorCode,
}) {
  const parts = [`exit ${status}`];
  if (signal) parts.push(`signal ${signal}`);
  if (errorCode) parts.push(`error ${errorCode}`);
  parts.push(`exec ${execMs}ms/${timeoutMs}ms`);
  if (cleanupMs > 0 || cleanupErrorCode) {
    parts.push(
      `cleanup ${cleanupMs}ms${cleanupErrorCode ? ` (${cleanupErrorCode})` : ''}`,
    );
  }
  return parts.join(', ');
}

/** Default smoke check: the upstream CLI must load the profile with the plugin row. */
export function defaultSmoke(
  dir,
  dataHome,
  {
    timeoutMs: requestedTimeoutMs,
    onSmoke,
    env = process.env,
    platform = process.platform,
    spawn = spawnSync,
    now = () => performance.now(),
    rm = rmWithRetry,
  } = {},
) {
  ensureDataHomeWritable(dataHome);
  const isolated = existsSync(join(dir, 'manifest.json')) && scopedCore(dir);
  const timeoutMs = resolveSmokeTimeoutMs({
    timeoutMs: requestedTimeoutMs,
    env,
    platform,
  });
  // Setup can be elevated. Only the release composition may execute in smoke.
  const smokeHome = isolated
    ? mkdtempSync(join(tmpdir(), 'auriga-core-smoke-'))
    : null;
  let result;
  let execMs = 0;
  let cleanupMs = 0;
  let cleanupErrorCode = null;
  const execStart = now();
  try {
    result = spawn(
      nodeBin(dir),
      isolated
        ? dshArgs(dir, [], 'check')
        : [dshBin(dir), '--profile', PROFILE, '--dump-config'],
      {
        env: launchEnv(dir, smokeHome ?? dataHome, env, {
          prepareUserPython: !isolated,
        }),
        ...(smokeHome ? { cwd: smokeHome } : {}),
        encoding: 'utf8',
        timeout: timeoutMs,
      },
    );
  } finally {
    execMs = Math.max(0, Math.round(now() - execStart));
    if (smokeHome) {
      const cleanupStart = now();
      try {
        rm(smokeHome, { recursive: true, force: true });
      } catch (cleanupError) {
        cleanupErrorCode = cleanupError?.code ?? 'CLEANUP_ERROR';
      } finally {
        cleanupMs = Math.max(0, Math.round(now() - cleanupStart));
      }
    }
  }
  const status = result?.status ?? null;
  const signal = result?.signal ?? null;
  const errorCode = result?.error?.code ?? null;
  const tail = (result?.stderr || result?.stdout || '')
    .replace(/token=[A-Za-z0-9_-]+/g, 'token=REDACTED')
    .slice(-600);
  const emitDiagnostic = (outcome) => {
    const detail = {
      outcome,
      isolated,
      status,
      ...(signal ? { signal } : {}),
      ...(errorCode ? { errorCode } : {}),
      execMs,
      cleanupMs,
      timeoutMs,
      ...(cleanupErrorCode ? { cleanupErrorCode } : {}),
    };
    try {
      onSmoke?.(detail);
    } catch {
      // Logging must not fail a completed smoke check or mask the original error.
    }
    return detail;
  };
  if (status !== 0 || result?.error) {
    let outcome;
    let hint;
    if (errorCode === 'ETIMEDOUT') {
      outcome = 'timeout';
      hint = `启动自检超时（${formatSmokeSeconds(execMs)}/${formatSmokeSeconds(timeoutMs)}）：可能是磁盘较慢或杀软/终端安全软件正在扫描新文件，请将安装目录与用户数据目录加入白名单后重试，或设置 AURIGA_SMOKE_TIMEOUT_MS 调大超时`;
    } else if (errorCode === 'EPERM' || errorCode === 'EACCES') {
      outcome = 'spawn_denied';
      hint = `启动自检被系统或安全软件拒绝（${errorCode}）：请先完全退出旧版客户端，检查目录权限，或将安装目录与用户数据目录加入杀软/安全软件白名单后重试`;
    } else if (result?.error) {
      outcome = 'spawn_error';
      hint = `无法启动内置运行环境（${errorCode ?? result.error.message}）：请检查安装包是否完整或文件是否被安全软件隔离`;
    } else if (status === null && signal) {
      outcome = 'signal';
      hint = `启动自检进程被外部信号终止（${signal}）：可能被杀软、终端安全策略或系统资源限制中止`;
    } else if (/\b(?:EPERM|EACCES)\b/.test(tail)) {
      outcome = 'permission_denied';
      hint =
        '文件写入被拒绝：请先完全退出旧版客户端，或将安装目录与用户数据目录加入杀软/安全软件白名单后重试';
    } else {
      outcome = 'exit_error';
      hint = `启动自检进程异常退出（exit ${status}）`;
    }
    const smokeDetail = emitDiagnostic(outcome);
    const meta = formatSmokeMeta(smokeDetail);
    throw Object.assign(
      new Error(`smoke failed (${meta})（${hint}）${tail ? `: ${tail}` : ''}`),
      { code: 'desktop.smoke_failed', smokeDetail },
    );
  }
  const expectedMarker = isolated ? /^auriga-core-active$/m : /auriga-dsh/;
  if (!expectedMarker.test(result.stdout || '')) {
    const smokeDetail = emitDiagnostic('marker_missing');
    const meta = formatSmokeMeta(smokeDetail);
    const hint = `核心组件加载失败（未检测到启动标记 ${isolated ? 'auriga-core-active' : 'auriga-dsh'}）`;
    throw Object.assign(
      new Error(
        `smoke failed (${meta})（${hint}）: auriga-dsh startup marker missing${tail ? ` | ${tail}` : ''}`,
      ),
      { code: 'desktop.smoke_failed', smokeDetail },
    );
  }
  emitDiagnostic('succeeded');
}

/** Inspect the installed release independently of the user's plugin profile. */
export async function diagnoseStartup(root) {
  root = resolve(root);
  assertOwned(root);
  const state = readState(root);
  if (!state) throw new Error('installation state missing');
  const logPath = launchLogPath(state.dataHome);
  const diagnostics = {
    launchLogPath: logPath,
    recentLaunch: readRecentLaunch(logPath),
  };
  const dir = versionDir(root, state.current);
  try {
    const manifest = await verifyPackageAsync(dir, { trees: false });
    if (manifest.id !== state.current)
      return { core: 'release_invalid', ...diagnostics };
  } catch {
    return { core: 'release_invalid', ...diagnostics };
  }
  if (!scopedCore(dir)) return { core: 'legacy_layout', ...diagnostics };
  const scratch = mkdtempSync(join(tmpdir(), 'auriga-core-diagnostics-'));
  try {
    defaultSmoke(dir, scratch);
  } catch {
    return { core: 'startup_failed', ...diagnostics };
  } finally {
    rmWithRetry(scratch, { recursive: true, force: true });
  }
  const manifest = join(profileDir(state.dataHome), 'package.json');
  try {
    assertLocalPath(manifest);
    const value = readJson(manifest);
    if (!Array.isArray(value?.dsh?.profile?.bundles))
      return { core: 'ready', profile: 'invalid', ...diagnostics };
  } catch {
    return { core: 'ready', profile: 'invalid', ...diagnostics };
  }
  return { core: 'ready', profile: 'readable', ...diagnostics };
}

// ----------------------------------------------------------- transaction --

const txnFile = (root) => join(root, 'txn.json');

/**
 * Launchers are never swapped as a directory: that would leave a window with
 * no entry points. They are version-independent scripts that read current.txt,
 * so each file is replaced atomically on its own and the old set is kept in
 * bin.prev until the change is final.
 */
function writeLaunchers(root, dir, fault) {
  const source = join(dir, 'auriga', 'launcher');
  if (!existsSync(source)) return;
  const bin = join(root, 'bin');
  const prev = join(root, 'bin.prev');
  mkdirSync(bin, { recursive: true });
  rmWithRetry(`${prev}.partial`, { recursive: true, force: true });
  rmWithRetry(prev, { recursive: true, force: true });
  mkdirSync(`${prev}.partial`);
  for (const name of readdirSync(bin))
    cpSync(join(bin, name), join(`${prev}.partial`, name));
  renameWithRetry(`${prev}.partial`, prev);
  // Older packages only ship auriga.ico. Do not mix their logo with a
  // different release's dark variant. bin.prev still covers a failed switch.
  if (
    process.platform === 'win32' &&
    existsSync(join(source, 'auriga.ico')) &&
    !existsSync(join(source, 'auriga-white.ico'))
  )
    rmWithRetry(join(bin, 'auriga-white.ico'), { force: true });
  const keepMaintenance =
    existsSync(join(bin, 'maintenance.ps1')) &&
    !existsSync(join(source, 'maintenance.ps1'));
  const maintenance = [
    'uninstall.cmd',
    'uninstall.ps1',
    'rollback.cmd',
    'rollback.ps1',
    'maintenance.ps1',
    'shell-integration.ps1',
    'DesktopShortcut.cs',
    'uninstall-cleanup.ps1',
    'auriga-autostart.ps1',
  ];
  for (const name of readdirSync(source)) {
    if (keepMaintenance && maintenance.includes(name)) continue;
    const destination = join(bin, name);
    writeAtomic(destination, readFileSync(join(source, name)));
    if (process.platform !== 'win32') {
      try {
        const mode = lstatSync(join(source, name)).mode & 0o777;
        chmodSync(destination, mode || 0o755);
      } catch {
        chmodSync(destination, 0o755);
      }
    }
    fault('launcher-file');
  }
}

function restoreLaunchers(root) {
  const prev = join(root, 'bin.prev');
  rmWithRetry(`${prev}.partial`, { recursive: true, force: true });
  if (!existsSync(prev)) return;
  const bin = join(root, 'bin');
  const old = new Set(readdirSync(prev));
  for (const name of existsSync(bin) ? readdirSync(bin) : [])
    if (!old.has(name)) rmWithRetry(join(bin, name), { force: true });
  mkdirSync(bin, { recursive: true });
  for (const name of old) {
    const destination = join(bin, name);
    writeAtomic(destination, readFileSync(join(prev, name)));
    if (process.platform !== 'win32') {
      try {
        const mode = lstatSync(join(prev, name)).mode & 0o777;
        chmodSync(destination, mode || 0o755);
      } catch {
        chmodSync(destination, 0o755);
      }
    }
  }
}

// A busy Windows version directory can also make rollback fail. Report the
// cleanup stage without losing the error that initiated rollback. Preserve
// the cleanup code and keep its failure fatal (including after cancellation).
function cleanupAfterFailure(original, stage, cleanup) {
  try {
    cleanup();
  } catch (failure) {
    const error = new Error(stage + ' failed: ' + failure.message, {
      cause: original,
    });
    if (failure.code) error.code = failure.code;
    throw error;
  }
}

// A repair publishes into a path that is still referenced by install.json.
// Keep its previous contents on the same volume until both pointers commit.
function repairBackup(root, txn) {
  if (!Object.hasOwn(txn, 'repairId')) return null;
  if (
    txn.freshVersion ||
    !isRegisteredVersion(txn.from, txn.to) ||
    typeof txn.to !== 'string' ||
    !/^[0-9][a-zA-Z0-9.+-]*$/.test(txn.to) ||
    typeof txn.repairId !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(txn.repairId)
  )
    throw new Error('Invalid registered version repair');
  const target = versionDir(root, txn.to);
  const backup = versionDir(root, '.repair-' + txn.repairId);
  for (const file of [target, backup, backup + '.partial']) {
    assertVersionPath(root, file);
    if (existsSync(file) && !lstatSync(file).isDirectory())
      throw new Error('Invalid repair directory');
  }
  return backup;
}

function repairEntry(path) {
  const info = lstatSync(path);
  if (!info.isDirectory() && !info.isFile())
    throw new Error('Unexpected link or special file in registered version');
  return info;
}

function copyRepairTree(from, to, checkpoint) {
  cpSync(from, to, {
    recursive: true,
    filter(path) {
      checkpoint();
      repairEntry(path);
      return true;
    },
  });
}

// current.txt and install.json can both name this directory. Never move it
// out of their reach, even briefly. Copy only differences, using the same
// procedure to restore a complete backup after interruption. Neither source
// is consumed, so automatic retries and interrupted recovery are replayable.
function reconcileVersion(
  source,
  target,
  scratch,
  changed = noFault,
  checkpoint = noFault,
) {
  mkdirSync(scratch);
  const temp = join(scratch, 'file');
  const python = 'runtime/python';
  const walk = (from, to) => {
    const old = new Map(
      readdirSync(to).map((name) => [norm(join(to, name)), name]),
    );
    for (const name of readdirSync(from)) {
      checkpoint();
      const input = join(from, name);
      const output = join(to, name);
      const src = repairEntry(input);
      const dst = old.delete(norm(output)) ? repairEntry(output) : null;
      if (dst && src.isDirectory() !== dst.isDirectory())
        throw new Error('Conflicting entry types in registered version');
      if (src.isDirectory()) {
        // A sealed Windows Python tree denies child writes. If damaged,
        // prepare and seal a complete replacement before touching that tree.
        if (process.platform === 'win32' && input === join(source, python)) {
          if (
            dst &&
            treeDigest(source, python).sha256 ===
              treeDigest(target, python).sha256
          )
            continue;
          createPythonDirectory(scratch);
          const next = join(scratch, python);
          copyRepairTree(input, next, checkpoint);
          protectPythonDirectory(scratch);
          checkpoint();
          if (dst) renameWithRetry(output, join(scratch, 'old-python'));
          renameWithRetry(next, output);
          changed('after-repair-file');
          continue;
        }
        if (!dst) mkdirSync(output);
        walk(input, output);
        continue;
      }
      if (
        dst &&
        dst.size === src.size &&
        sha256File(input) === sha256File(output)
      )
        continue;
      copyFileSync(input, temp, fsConstants.COPYFILE_EXCL);
      renameWithRetry(temp, output);
      changed('after-repair-file');
    }
    for (const name of old.values()) {
      const extra = join(to, name);
      repairEntry(extra);
      rmWithRetry(extra, { recursive: true, force: true });
      changed('after-repair-file');
    }
  };
  walk(source, target);
  rmWithRetry(scratch, { recursive: true, force: true });
  protectPythonDirectory(target);
}

/** Put everything back as it was before the transaction started. */
function abort(root, dataHome, txn) {
  const backup = repairBackup(root, txn);
  if (backup) {
    const target = versionDir(root, txn.to);
    const scratch = backup + '.partial';
    if (!existsSync(target))
      throw new Error('Missing original version during repair');
    rmWithRetry(scratch, { recursive: true, force: true });
    if (existsSync(backup)) {
      if (txn.from.current !== txn.to)
        writeState(root, { dataHome, ...txn.from });
      reconcileVersion(backup, target, scratch);
      // Retire the complete snapshot atomically before removing any files.
      renameWithRetry(backup, scratch);
      rmWithRetry(scratch, { recursive: true, force: true });
    }
  }
  restoreLaunchers(root);
  // Never replay legacy profile backups: they may overwrite user-managed plugins.
  if (!txn.profileExisted)
    rmWithRetry(profileDir(dataHome), { recursive: true, force: true });
  if (txn.from) writeState(root, { dataHome, ...txn.from });
  else {
    rmWithRetry(join(root, 'install.json'), { force: true });
    rmWithRetry(join(root, 'current.txt'), { force: true });
    rmWithRetry(join(root, 'bin'), { recursive: true, force: true });
  }
  rmWithRetry(join(root, 'bin.prev'), { recursive: true, force: true });
  if (txn.freshVersion)
    rmWithRetry(versionDir(root, txn.to), { recursive: true, force: true });
  rmWithRetry(txnFile(root), { force: true });
}

function finish(root, onTiming, transfer, from) {
  const start = performance.now();
  rmWithRetry(join(root, 'bin.prev'), { recursive: true, force: true });
  rmWithRetry(join(root, 'bin.prev.partial'), { recursive: true, force: true });
  rmWithRetry(txnFile(root), { force: true });
  recordTiming(onTiming, 'commit-finalize', start);
  // Setup owns link creation. After a committed upgrade/rollback, refresh
  // existing icons even if the tray is closed. Never start a new helper from
  // an unverified location or let Explorer failures undo a committed version.
  if (process.platform === 'win32' && from?.current) {
    try {
      spawnWinHelper(['shortcut-refresh', root], { timeout: 3000 });
    } catch {
      // The active tray also repairs links at startup and on theme changes.
    }
  }
  try {
    // During launch-time recovery the tray can be preparing a version
    // between its staging rename and publishing prepared.json. Never inspect
    // history in that window. Commit recovery itself must still finish.
    const release = holdsTransfer(root, transfer) ? null : transferLock(root);
    try {
      retireInstallHistory(root, readState(root), onTiming);
    } finally {
      release?.();
    }
  } catch {
    // History maintenance is best effort and happens after the change is final.
  }
}

/**
 * Finish or undo a change that was interrupted (crash, power loss).
 * Called at the start of every command.
 */
export function recover(root, transfer) {
  root = resolve(root);
  if (!existsSync(txnFile(root)))
    return (
      existsSync(join(root, MIGRATION_JOURNAL)) &&
      recoverPlatformMigration(root, readState(root)?.dataHome)
    );
  const txn = readJson(txnFile(root));
  const state = readState(root);
  const currentTxt = existsSync(join(root, 'current.txt'))
    ? readFileSync(join(root, 'current.txt'), 'utf8').trim()
    : null;
  if (
    txn.phase === 'commit' &&
    state?.current === txn.to &&
    currentTxt === txn.to
  ) {
    finish(root, undefined, transfer, txn.from);
    return true;
  }
  abort(root, txn.dataHome, txn);
  return true;
}

/**
 * Run one change as a transaction. `apply` mutates the profile and runs the
 * smoke check; it is undone by `abort` on any failure.
 */
function transition({
  root,
  transfer,
  dataHome,
  from,
  toId,
  fresh,
  repair = false,
  target,
  apply,
  fault,
  dataOwner = from?.dataOwner,
  backupLabel = from?.current ?? 'initial',
  onTiming,
  progress,
}) {
  const profile = profileDir(dataHome);
  const profileExisted = existsSync(profile);
  const label = backupLabel;
  if (profileExisted) {
    progress?.('profile-backup', 0);
    const start = performance.now();
    try {
      snapshotProfile(dataHome, label);
    } finally {
      recordTiming(onTiming, 'profile-backup', start);
    }
  }
  const txn = {
    phase: 'prepare',
    dataHome,
    from: from
      ? {
          current: from.current,
          previous: from.previous ?? null,
          ...(from.dataOwner && { dataOwner: from.dataOwner }),
        }
      : null,
    to: toId,
    label,
    profileExisted,
    freshVersion: fresh,
    ...(repair ? { repairId: randomUUID() } : {}),
  };
  const backup = repairBackup(root, txn);
  if (backup && (existsSync(backup) || existsSync(backup + '.partial')))
    throw new Error('Repair backup already exists');
  writeJsonAtomic(txnFile(root), txn);
  try {
    fault('after-backup');
    apply(backup);
    fault('after-apply');
    const commitStart = performance.now();
    // Same-version pointers can already match before a repair has started.
    // Its commit marker must follow the launcher and pointer writes.
    if (!repair) writeJsonAtomic(txnFile(root), { ...txn, phase: 'commit' });
    writeLaunchers(root, target, fault);
    fault('after-launchers');
    const previous =
      from && from.current !== toId ? from.current : (from?.previous ?? null);
    writeJsonAtomic(join(root, 'install.json'), {
      dataHome,
      current: toId,
      previous,
      ...(dataOwner && { dataOwner }),
    });
    fault('after-install-json');
    writeAtomic(join(root, 'current.txt'), toId + '\n');
    if (repair) writeJsonAtomic(txnFile(root), { ...txn, phase: 'commit' });
    fault('after-current-txt');
    recordTiming(onTiming, 'commit-pointers', commitStart);
  } catch (error) {
    if (!(error instanceof CrashError))
      cleanupAfterFailure(error, 'installation rollback', () =>
        abort(root, dataHome, txn),
      );
    throw error;
  }
  finish(root, onTiming, transfer, from);
}

const noFault = () => {};

/** Thrown at a cancellation checkpoint; the normal failure path then rolls back. */
export class CancelledError extends Error {
  constructor() {
    super('installation cancelled');
    this.code = 'desktop.install_cancelled';
  }
}

/**
 * Copy a payload in many small units so a long copy can report progress and
 * stop at a checkpoint. Directories are expanded down to package contents.
 */
function copyTreeSteps(from, to, step) {
  const units = [];
  const walk = (rel, depth) => {
    mkdirSync(join(to, rel), { recursive: true });
    for (const entry of readdirSync(join(from, rel), { withFileTypes: true })) {
      const path = rel ? join(rel, entry.name) : entry.name;
      if (entry.isDirectory() && !entry.isSymbolicLink() && depth < 4)
        walk(path, depth + 1);
      else units.push(path);
    }
  };
  walk('', 0);
  let reported = -1;
  units.forEach((path, index) => {
    const src = join(from, path);
    const dst = join(to, path);
    for (let attempt = 0; ; attempt++) {
      try {
        copyTree(src, dst);
        break;
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt >= 4)
          throw error;
        Atomics.wait(sleepBuffer, 0, 0, Math.min(50 * 2 ** attempt, 500));
      }
    }
    const fraction = Math.floor(((index + 1) / units.length) * 100);
    if (fraction !== reported) {
      reported = fraction;
      step(fraction / 100);
    }
  });
}

/**
 * Move heavy subtrees from a caller-owned staging payload into `staging` via
 * same-volume rename (zero-copy, milliseconds) while safely copying tiny
 * directories that may still be open by the running installer Node/PowerShell
 * process (e.g. `upstream/node/node.exe` or `auriga/launcher`).
 */
function movePayloadToStaging(payload, staging, step) {
  // Fast path: whole-directory rename succeeds when the running Node is outside
  // `payload` (e.g. in-app update prestage). `protectPythonDirectory(staging)`
  // subsequently sets the current-user Owner and protected read-only DACL on
  // `runtime/python` in place without copying thousands of files.
  try {
    renameWithRetry(payload, staging, { retries: 2 });
    relocateWinHelperIfInside(payload, staging);
    step(1);
    return 'whole';
  } catch (error) {
    if (!['EXDEV', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code))
      throw error;
    if (error.code === 'EXDEV') return false;
  }
  // Move heavy subtrees (including runtime/python) with zero-copy rename; copy
  // only tiny directories that may still be open by the running installer
  // Node/PowerShell process (`upstream/node`, `auriga/launcher`, `auriga/runtime`).
  mkdirSync(staging, { recursive: true });
  const moveEntry = (rel) => {
    const src = join(payload, rel);
    const dst = join(staging, rel);
    mkdirSync(dirname(dst), { recursive: true });
    try {
      renameWithRetry(src, dst, { retries: 2 });
    } catch (error) {
      if (!['EXDEV', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code))
        throw error;
      copyTree(src, dst);
    }
  };
  const topEntries = readdirSync(payload, { withFileTypes: true });
  let done = 0;
  for (const entry of topEntries) {
    const name = entry.name;
    if (name === 'upstream' && entry.isDirectory()) {
      for (const sub of readdirSync(join(payload, 'upstream'))) {
        if (sub === 'node')
          copyTree(
            join(payload, 'upstream', sub),
            join(staging, 'upstream', sub),
          );
        else moveEntry(join('upstream', sub));
      }
    } else if (name === 'auriga' && entry.isDirectory()) {
      for (const sub of readdirSync(join(payload, 'auriga'))) {
        if (sub === 'launcher' || sub === 'runtime')
          copyTree(join(payload, 'auriga', sub), join(staging, 'auriga', sub));
        else moveEntry(join('auriga', sub));
      }
    } else {
      moveEntry(name);
    }
    done++;
    step(done / Math.max(1, topEntries.length));
  }
  return 'partial';
}

/**
 * Pre-stage a verified extracted payload into `versions/<id>` while the current
 * version keeps running. Caller must hold the transfer lock.
 */
export async function stageVersionDir({
  root,
  payload,
  id,
  progress,
  onRename,
  signal,
  preverifiedManifest = null,
  archiveVerified = false,
}) {
  root = resolve(root);
  assertOwned(root);
  mkdirSync(join(root, 'versions'), { recursive: true });
  const target = versionDir(root, id);
  if (existsSync(target)) {
    try {
      verifyPackage(target);
      protectPythonDirectory(target);
      return target;
    } catch {
      rmWithRetry(target, { recursive: true, force: true });
    }
  }
  const staging = `${target}.staging`;
  rmWithRetry(staging, { recursive: true, force: true });
  let moved = false;
  try {
    moved = movePayloadToStaging(payload, staging, () => {});
    if (!moved) {
      if (existsSync(join(payload, 'runtime/python')))
        createPythonDirectory(staging);
      copyTreeSteps(payload, staging, () => {});
    }
    if (archiveVerified) {
      verifyPackageManifest(staging);
    } else if (!preverifiedManifest || !moved) {
      verifyPackage(staging);
    } else if (moved === 'partial') {
      verifyPackage(staging, { trees: false });
    }
    protectPythonDirectory(staging);
    // Settings can prepare an update inside the running DSH. Keep serving
    // requests while retaining the caller's transfer lock until publication.
    for (const ms of versionRenameDelays(staging, target, {
      progress,
      onRename,
      checkpoint() {
        if (signal?.aborted) throw new CancelledError();
      },
    }))
      await delay(ms);
    return target;
  } catch (error) {
    cleanupAfterFailure(error, 'staged version cleanup', () =>
      rmWithRetry(staging, { recursive: true, force: true }),
    );
    throw error;
  }
}

/** Remove only the empty directories and marker a failed first install created. */
function cleanupFreshInstall(root, dataHome, created) {
  const removeEmpty = (dir) => {
    try {
      rmdirSync(dir);
    } catch {
      // Not empty (user files) or absent: keep it.
    }
  };
  for (const entry of OWNED_ENTRIES)
    rmWithRetry(join(root, entry), { recursive: true, force: true });
  rmWithRetry(join(root, INSTALL_MARKER), { force: true });
  if (created.root) removeEmpty(root);
  if (created.profile) {
    rmWithRetry(join(backupsDir(dataHome), DATA_MARKER), { force: true });
    removeEmpty(backupsDir(dataHome));
    removeEmpty(dirname(backupsDir(dataHome)));
    removeEmpty(dirname(profileDir(dataHome)));
  }
  if (created.dataHome) {
    rmWithRetry(join(dataHome, DATA_OWNER), { force: true });
    removeEmpty(dataHome);
  }
}

function dataIdentity(path) {
  const info = statSync(path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

function claimDataHome(root, dataHome, existing, created) {
  const marker = join(dataHome, DATA_OWNER);
  if (!existsSync(dataHome)) {
    const parent = dirname(dataHome);
    // On Windows, mkdirSync('D:\\', { recursive: true }) throws EPERM on an
    // existing volume root (e.g. when dataHome is D:\Auriga Data).
    if (parent && parent !== dataHome && !existsSync(parent)) {
      mkdirSync(parent, { recursive: true });
    }
    mkdirSync(dataHome);
    created.dataHome = true;
    const owner = {
      root: norm(root),
      token: randomUUID(),
      identity: dataIdentity(dataHome),
    };
    writeFileSync(marker, JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
    return owner.token;
  }
  if (ownsDataHome(root, dataHome, existing?.dataOwner))
    return existing.dataOwner;
  // Reinstalling into the exact same root after a keep-data uninstall keeps
  // ownership when no other installation ever claimed or revoked the directory.
  if (!existing) {
    const previous = readDataOwner(dataHome);
    if (
      previous &&
      previous.root === norm(root) &&
      previous.identity === dataIdentity(dataHome)
    ) {
      const owner = {
        root: norm(root),
        token: randomUUID(),
        identity: previous.identity,
      };
      writeAtomic(marker, JSON.stringify(owner));
      return owner.token;
    }
  }
  // Reuse by another installation revokes the original installation's claim.
  revokeForeignDataClaim(root, dataHome, existing?.dataOwner);
  return null;
}

function revokeForeignDataClaim(root, dataHome, token) {
  const previous = readDataOwner(dataHome);
  if (
    previous &&
    (previous.root !== norm(root) || previous.token !== token) &&
    previous.identity === dataIdentity(dataHome)
  )
    rmWithRetry(join(dataHome, DATA_OWNER));
}

function ownsDataHome(root, dataHome, token) {
  const owner = token && readDataOwner(dataHome);
  return Boolean(
    owner &&
    owner.root === norm(root) &&
    owner.token === token &&
    owner.identity === dataIdentity(dataHome),
  );
}

function readDataOwner(dataHome) {
  try {
    const marker = join(dataHome, DATA_OWNER);
    assertLocalPath(marker);
    const info = statSync(marker);
    if (!info.isFile() || info.size > 2048) return null;
    const owner = readJson(marker);
    return typeof owner?.root === 'string' &&
      /^[0-9a-f-]{36}$/.test(owner.token)
      ? owner
      : null;
  } catch {
    return null;
  }
}

const versionSessions = new WeakMap();

function defaultProbeProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return 'alive';
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (error) {
    if (error.code === 'ESRCH') return 'dead';
    if (error.code === 'EPERM') return 'eperm';
    return 'alive';
  }
}

export function desktopWriters(root, dataHome, ops = {}) {
  const getIdentity = ops.processIdentity ?? processIdentity;
  const probe = ops.probeProcess ?? defaultProbeProcess;
  const platform = ops.platform ?? process.platform;
  const file = join(dataHome, 'auriga', 'guardian', 'process.json');
  const record = existsSync(file) ? new ProcessTree(dataHome).record : null;
  const identities = new Map();
  const current = (pid) => {
    if (!identities.has(pid)) identities.set(pid, getIdentity(pid));
    return identities.get(pid);
  };
  const recorded = record
    ? [record.launcher, record.root, ...record.children].filter(Boolean)
    : [];
  const active = record
    ? [record.root, ...record.children].filter(Boolean)
    : [];
  if (record?.launcher && existsSync(join(dirname(file), 'supervisor.lock.d')))
    active.push(record.launcher);
  const activeDetail = () => {
    for (const entry of active) {
      const initial = probe(entry.pid);
      if (initial === 'dead') continue;
      if (platform !== 'win32') {
        return {
          pid: entry.pid,
          reason:
            initial === 'eperm'
              ? '进程存在但无权探测（EPERM）'
              : '写入进程仍在运行',
        };
      }
      const actual = current(entry.pid);
      if (!actual) {
        // Re-probe via kill(pid, 0): processIdentity(pid) returns null both when
        // the process just exited and when identity lookup fails/is denied.
        const recheck = probe(entry.pid);
        if (recheck === 'dead') continue;
        return {
          pid: entry.pid,
          reason:
            recheck === 'eperm'
              ? '进程存在但无权读取身份（EPERM）'
              : '进程仍在运行但无法读取身份',
        };
      }
      if (sameProcess(actual, entry)) {
        return { pid: entry.pid, reason: '写入进程仍在运行' };
      }
    }
    return null;
  };
  return {
    active: () => Boolean(activeDetail()),
    activeDetail,
    staleSession({ pid, createdAt }) {
      if (platform !== 'win32') return false;
      const actual = current(pid);
      if (!actual) return false;
      if (Number.isFinite(Date.parse(createdAt)))
        return !sameProcess(actual, { pid, createdAt });
      if (recorded.some((entry) => sameProcess(actual, entry))) return false;
      // Known bundled Windows launchers use versions/<id>/upstream/node/node.exe.
      // A legacy lock has no creation time of its own. A different historical
      // journal entry for the same PID cannot disprove a live bundled process.
      if (!actual.executable || !/^[a-z]:\\/i.test(actual.executable))
        return false;
      try {
        const versions = realpathSync.native(join(root, 'versions'));
        const executable = realpathSync.native(actual.executable);
        const rel = relative(norm(versions), norm(executable));
        return !/^[^\\/]+[\\/]upstream[\\/]node[\\/]node\.exe$/i.test(rel);
      } catch {
        return false;
      }
    },
  };
}

// Both the installation root and the separate data directory are locked.
// The old launcher also observes desktop-session.json during bridge upgrades.
export function openVersionSession(
  root,
  { dataHome, launching = false, waitMs = 8000 } = {},
) {
  root = resolve(root);
  assertLocalPath(root);
  const deadline = performance.now() + Math.max(0, waitMs);
  const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()));
  const lock = (path) =>
    pathOperationLock(path, 'version', remaining(), { quiet: launching });
  const releaseRoot = lock(root);
  let releaseData, legacy;
  try {
    const current = readState(root);
    dataHome = resolve(dataHome ?? current?.dataHome);
    if (current && norm(dataHome) !== norm(current.dataHome))
      throw new Error(
        'this installation already uses the data directory ' +
          current.dataHome +
          '; moving data is not supported',
      );
    assertLocalPath(dataHome);
    releaseData = lock(dataHome);
    if (!launching) {
      const writers = desktopWriters(root, dataHome);
      if (existsSync(join(root, INSTALL_MARKER)))
        legacy = desktopSession(root, writers.staleSession);
      const activeWriter = writers.activeDetail();
      if (activeWriter)
        throw Object.assign(
          new Error(
            `Auriga DSH 的数据仍在使用（PID ${activeWriter.pid}：${activeWriter.reason}），请先退出。`,
          ),
          {
            code: 'desktop.in_use',
            pid: activeWriter.pid,
            reason: activeWriter.reason,
          },
        );
    }
  } catch (error) {
    try {
      legacy?.close();
    } finally {
      try {
        releaseData?.();
      } finally {
        releaseRoot();
      }
    }
    throw error;
  }
  const session = {
    close() {
      versionSessions.delete(session);
      try {
        legacy?.close();
      } finally {
        try {
          releaseData();
        } finally {
          releaseRoot();
        }
      }
    },
  };
  versionSessions.set(session, { root: norm(root), dataHome: norm(dataHome) });
  return session;
}

function useVersionSession(root, dataHome, session, run, waitMs) {
  if (session) {
    const held = versionSessions.get(session);
    if (held?.root !== norm(root) || held.dataHome !== norm(dataHome))
      throw new Error('installation session ownership lost');
    return run();
  }
  const own = openVersionSession(root, {
    dataHome,
    ...(waitMs !== undefined && { waitMs }),
  });
  try {
    return run();
  } finally {
    own.close();
  }
}

/**
 * Install or upgrade from a staged payload directory.
 * Returns { id, previous, upgraded }.
 *
 * `progress(stage, fraction)` reports the current step; `cancelled()` is
 * polled at checkpoints before the commit. A failed or cancelled first install
 * leaves no installation behind; an upgrade is rolled back to the old version.
 */
export function install(options) {
  const { root, dataHome, session, transfer, lockWaitMs } = options;
  assertLayout(resolve(root), resolve(dataHome));
  return useVersionSession(
    root,
    dataHome,
    session,
    () => {
      if (transfer && !holdsTransfer(root, transfer))
        throw new Error('installer update ownership lost');
      const release = transfer ? null : transferLock(root);
      try {
        const result = installStopped({
          ...options,
          transfer: transfer ?? release,
        });
        if (!transfer && existsSync(join(root, 'desktop-update.json'))) {
          try {
            const active = readJson(
              join(versionDir(root, result.id), 'manifest.json'),
            );
            clearSupersededUpdateFailure(root, active.bundleVersion);
          } catch {
            // An advisory updater record cannot undo a committed installation.
          }
        }
        return result;
      } finally {
        release?.();
      }
    },
    lockWaitMs,
  );
}

function installStopped({
  payload,
  transfer,
  root,
  dataHome,
  platformOrigin,
  platformBinding = {},
  locale,
  smoke = defaultSmoke,
  fault = noFault,
  progress = () => {},
  onRename,
  onSmoke,
  onTiming,
  cancelled = () => false,
  beginCommit = () => {},
  movePayload = false,
  archiveVerified = false,
  preverifiedManifest = null,
  prestaged = false,
  skipPreverifiedSmoke = false,
}) {
  const checkpoint = () => {
    if (cancelled()) throw new CancelledError();
  };
  const explicitConfirmation = platformBinding.confirmedOrigin !== undefined;
  const selectedBinding = platformOrigin
    ? normalizePlatformBinding(platformOrigin, platformBinding)
    : undefined;
  if (explicitConfirmation && !selectedBinding)
    throw new Error('explicit confirmation requires a platform address');
  platformOrigin = selectedBinding?.origin;
  root = resolve(root);
  dataHome = resolve(dataHome);
  assertLayout(root, dataHome);
  const bindingFile = join(root, 'desktop-origin.json');
  const previousBinding =
    !explicitConfirmation && existsSync(bindingFile)
      ? readJson(bindingFile)
      : null;
  if (previousBinding) {
    updateOrigin(previousBinding.origin, previousBinding);
  }
  // An existing installation keeps its data directory: moving data is not
  // supported, so a different one is refused before anything changes.
  const existing = existsSync(join(root, 'install.json'))
    ? readState(root)
    : null;
  if (existing && norm(existing.dataHome) !== norm(dataHome))
    throw new Error(
      `this installation already uses the data directory ${existing.dataHome}; ` +
        'moving data is not supported, uninstall first or keep the same directory',
    );
  // Verify before anything is copied into place or executed.
  // When movePayload is true, the caller unpacked a fresh staging directory on
  // the target volume (or preverified it concurrently); we validate the manifest
  // id here and run the single full verifyPackage() after moving into staging.
  progress('verify', 0);
  let manifest;
  if (preverifiedManifest) {
    manifest = preverifiedManifest;
  } else if (archiveVerified) {
    manifest = verifyPackageManifest(payload);
  } else if (movePayload) {
    const manifestFile = join(payload, 'manifest.json');
    if (!existsSync(manifestFile)) throw new Error('manifest.json missing');
    try {
      manifest = readJson(manifestFile);
    } catch {
      throw new Error('manifest.json is not valid JSON');
    }
    if (
      manifest.schema !== 1 ||
      manifest.product !== PRODUCT ||
      typeof manifest.id !== 'string' ||
      !Array.isArray(manifest.files) ||
      !manifest.upstream ||
      !manifest.plugin ||
      !manifest.pnpm ||
      !Array.isArray(manifest.trees)
    )
      throw new Error('manifest is malformed');
    if (computeId(manifest) !== manifest.id)
      throw new Error('manifest id does not match its component digest');
  } else {
    manifest = verifyPackage(payload, { trees: false });
  }
  assertProxyCompatible(manifest, dataHome);
  const currentDir = existing && versionDir(root, existing.current);
  const currentTrust = currentDir && boundSiteTrust(root, currentDir);
  const siteTrust = loadSiteTrust(payload, { version: manifest.bundleVersion });
  if (currentTrust) {
    if (siteTrust?.origin !== currentTrust.origin)
      throw new Error(
        'the replacement release must carry signed trust for the bound site',
      );
    loadSiteTrust(payload, {
      publicKey: desktopReleaseKey(currentDir),
      version: manifest.bundleVersion,
    });
  }
  if (
    siteTrust &&
    selectedBinding &&
    selectedBinding.origin !== siteTrust.origin
  )
    throw new Error('installer address differs from the signed site origin');
  if (
    previousBinding &&
    selectedBinding &&
    previousBinding.origin !== selectedBinding.origin
  ) {
    // A site package defaults to HTTPS for fresh installs. A confirmed old
    // binding must survive a cover install until the new Supervisor can probe it.
    const envelope = siteTrust && currentDir && readMigrationPolicy(payload);
    if (
      !envelope ||
      envelope.from !== previousBinding.origin ||
      envelope.to !== siteTrust.origin
    )
      throw new Error(
        'platform binding differs; reinstall with explicit address confirmation',
      );
    const publicKey = desktopReleaseKey(currentDir);
    verifyMigrationPolicy(envelope, {
      publicKey,
      version: manifest.bundleVersion,
    });
    loadSiteTrust(payload, { publicKey, version: manifest.bundleVersion });
    platformOrigin = previousBinding.origin;
  }
  if (existsSync(payload)) assertGuardianCompatible(payload, dataHome);
  checkpoint();
  const created = {
    root: !existsSync(root),
    dataHome: false,
    profile: false,
  };
  const firstInstall = !existing;
  // Legacy recovery requests no longer authorize local plugin management.
  mkdirSync(join(root, 'versions'), { recursive: true });
  writeFileSync(
    join(root, INSTALL_MARKER),
    JSON.stringify({ product: 'Auriga Desktop', schema: 1 }) + '\n',
  );
  let id, previous;
  try {
    recover(root, transfer);
    id = manifest.id;
    const state = readState(root);
    if (
      state &&
      manifest.plugin.scope !== 'installation' &&
      scopedCore(versionDir(root, state.current))
    )
      throw Object.assign(new Error('旧版使用混合插件目录，无法覆盖隔离版。'), {
        code: 'desktop.plugin_layout_rollback',
      });
    const dataStart = performance.now();
    const dataOwner = claimDataHome(root, dataHome, state, created);
    // Kept data from a prior uninstall must be writable before profile seed/smoke;
    // upstream dump-config always rewrites cordis.yml.
    ensureDataHomeWritable(dataHome);
    recordTiming(onTiming, 'data-home', dataStart);
    previous = state?.current ?? null;
    const target = versionDir(root, id);
    let fresh = !existsSync(target);
    let repair = false;
    const prepared = prestaged && preverifiedManifest?.id === id;
    if (
      !fresh &&
      !prepared &&
      !verifyStoppedVersion(root, id, state, manifest)
    ) {
      repair = isRegisteredVersion(state, id);
      if (!repair) {
        rmWithRetry(target, { recursive: true, force: true });
        fresh = true;
      }
    }
    const stage = () => {
      const staging = `${target}.partial`;
      rmWithRetry(staging, { recursive: true, force: true });
      let moved = false;
      try {
        if (movePayload) {
          moved = movePayloadToStaging(payload, staging, (fraction) => {
            progress('copy', fraction);
            checkpoint();
          });
        }
        if (!moved) {
          if (existsSync(join(payload, 'runtime/python')))
            createPythonDirectory(staging);
          copyTreeSteps(payload, staging, (fraction) => {
            progress('copy', fraction);
            checkpoint();
          });
        }
        if (archiveVerified) {
          progress('verify-copy', 0);
          verifyPackageManifest(staging);
        } else if (!preverifiedManifest || !moved) {
          progress('verify-copy', 0);
          verifyPackage(staging);
        } else if (moved === 'partial') {
          // Partial move copies active entries while renaming already-verified
          // pinned trees; verify all listed files in staging.
          progress('verify-copy', 0);
          verifyPackage(staging, { trees: false });
        }
        protectPythonDirectory(staging);
        checkpoint();
        renameVersionDirectory(staging, target, {
          progress,
          checkpoint,
          onRename,
        });
        relocateWinHelperIfInside(payload, target);
      } catch (error) {
        cleanupAfterFailure(error, 'staged version cleanup', () => {
          setWinHelperPath(null);
          if (
            moved === 'whole' &&
            existsSync(staging) &&
            !existsSync(payload)
          ) {
            try {
              renameWithRetry(staging, payload, { retries: 2 });
            } catch {
              rmWithRetry(staging, { recursive: true, force: true });
            }
          } else {
            rmWithRetry(staging, { recursive: true, force: true });
          }
        });
        throw error;
      }
    };
    if (fresh) stage();
    else if (!repair) {
      assertGuardianCompatible(target, dataHome);
      if (!prepared) protectPythonDirectory(target);
    }
    transition({
      root,
      transfer,
      dataHome,
      from: state,
      toId: id,
      fresh,
      repair,
      target,
      fault,
      dataOwner,
      onTiming,
      progress,
      apply(backup) {
        if (backup) {
          const scratch = backup + '.partial';
          progress('copy', 0);
          checkpoint();
          verifyVersionDirectory(payload, id, manifest.target);
          copyRepairTree(target, scratch, checkpoint);
          protectPythonDirectory(scratch);
          renameVersionDirectory(scratch, backup, {
            progress,
            checkpoint,
            onRename,
          });
          fault('after-repair-backup');
          reconcileVersion(payload, target, scratch, fault, checkpoint);
          progress('verify-copy', 0);
          verifyVersionDirectory(target, id, manifest.target);
          checkpoint();
        }
        progress('profile', 0);
        created.profile = !existsSync(profileDir(dataHome));
        const isolated = scopedCore(target);
        seedProfile(dataHome, {
          platformOrigin,
          target,
          isolated,
          upgradeWatch: true,
        });
        if (!isolated && created.profile) syncPlugin(target, dataHome);
        checkpoint();
        if (!(skipPreverifiedSmoke && smoke === defaultSmoke && isolated)) {
          progress('smoke', 0);
          if (smoke === defaultSmoke)
            defaultSmoke(target, dataHome, { onSmoke });
          else smoke(target, dataHome);
          checkpoint();
        }
        beginCommit();
        progress('commit', 0);
      },
    });
  } catch (error) {
    if (firstInstall && !(error instanceof CrashError))
      cleanupAfterFailure(error, 'first installation cleanup', () =>
        cleanupFreshInstall(root, dataHome, created),
      );
    throw error;
  }
  progress('done', 1);
  if (selectedBinding && (explicitConfirmation || !previousBinding))
    writeJsonAtomic(bindingFile, selectedBinding);
  if (locale) configureDshLocale(dataHome, versionDir(root, id), locale);
  return {
    id,
    previous,
    upgraded: Boolean(previous && previous !== id),
  };
}

/** Switch back to the previous release without modifying user plugin inputs. */
export function rollback(options) {
  const root = resolve(options.root);
  assertOwned(root);
  const session = openVersionSession(root);
  try {
    const release = transferLock(root);
    try {
      return rollbackStopped({ ...options, transfer: release });
    } finally {
      release();
    }
  } finally {
    session.close();
  }
}

function rollbackStopped({
  root,
  transfer,
  smoke = defaultSmoke,
  onSmoke,
  fault = noFault,
}) {
  root = resolve(root);
  assertOwned(root);
  recover(root, transfer);
  const state = readState(root);
  if (!state?.previous) throw new Error('no previous version to roll back to');
  stopPostgresRuntimeSync(versionDir(root, state.current), state.dataHome);
  const dir = versionDir(root, state.previous);
  if (!existsSync(dir))
    throw new Error(`previous version missing: ${state.previous}`);
  const rollbackManifest = verifyStoppedVersion(root, state.previous, state);
  assertProxyCompatible(rollbackManifest, state.dataHome);
  const currentTrust = boundSiteTrust(root, versionDir(root, state.current));
  if (
    currentTrust &&
    boundSiteTrust(root, dir, rollbackManifest.bundleVersion)?.origin !==
      currentTrust.origin
  )
    throw new Error(
      'the rollback release lacks signed trust for the bound site',
    );
  const isolated = scopedCore(dir);
  if (!isolated && scopedCore(versionDir(root, state.current)))
    throw Object.assign(
      new Error('旧版使用混合插件目录，无法作为隔离版的回滚目标。'),
      {
        code: 'desktop.plugin_layout_rollback',
      },
    );
  protectPythonDirectory(dir);
  assertGuardianCompatible(dir, state.dataHome);
  revokeForeignDataClaim(root, state.dataHome, state.dataOwner);
  transition({
    root,
    transfer,
    dataHome: state.dataHome,
    from: state,
    toId: state.previous,
    fresh: false,
    target: dir,
    fault,
    apply() {
      seedProfile(state.dataHome, { target: dir, isolated });
      if (smoke === defaultSmoke)
        defaultSmoke(dir, state.dataHome, { onSmoke });
      else smoke(dir, state.dataHome);
    },
  });
  return { current: state.previous };
}

/**
 * Remove what this installer created in the install directory. Unknown files
 * are left alone; the directory itself goes only if nothing else is in it.
 * User data is kept unless purgeData is set, and then only our own marked
 * profile and backup folders are removed.
 */
export function uninstall({ root, purgeData = false }) {
  root = resolve(root);
  assertOwned(root);
  const session = openVersionSession(root);
  let result;
  try {
    const release = transferLock(root);
    try {
      result = withUpdateStateLock(root, () =>
        uninstallStopped(root, purgeData, release),
      );
    } finally {
      release();
    }
  } finally {
    session.close();
  }
  if (purgeData) {
    cleanupOperationLocks(root, result.dataKept ? null : result.dataHome);
    if (!result.dataKept) removeEmptyParent(result.dataHome);
  }
  if (!result.pending.length) {
    try {
      rmdirSync(root);
    } catch {
      /* Keep unrelated files and directories. */
    }
  }
  return result;
}

function uninstallStopped(root, purgeData, transfer) {
  recover(root, transfer);
  const state = readState(root);
  if (!state) throw new Error(`no installation state in ${root}`);
  stopPostgresRuntimeSync(versionDir(root, state.current), state.dataHome);
  const entries = [
    ...OWNED_ENTRIES,
    ...readdirSync(root).filter((entry) =>
      /^(?:\.desktop-download-[A-Za-z0-9-]+|desktop-pending\.replaced\.[a-f0-9-]+|desktop-update\.json\.[a-f0-9-]{36}\.tmp)$/.test(
        entry,
      ),
    ),
    INSTALL_MARKER,
  ].filter((entry) => existsSync(join(root, entry)));
  for (const entry of entries) {
    const source = join(root, entry);
    assertLocalPath(source);
    if (isInside(source, state.dataHome))
      throw new Error('the data directory overlaps program files');
  }
  const cleanupId = randomUUID();
  const trash = join(root, `.uninstall-${cleanupId}`);
  const moved = [];
  mkdirSync(trash);
  try {
    for (const entry of entries) {
      renameSync(join(root, entry), join(trash, entry));
      moved.push(entry);
    }
  } catch (cause) {
    for (const entry of moved.reverse())
      renameSync(join(trash, entry), join(root, entry));
    rmdirSync(trash);
    throw Object.assign(
      new Error(`${BRAND_NAME} 的文件正在使用，请先退出后再卸载。`, { cause }),
      { code: 'desktop.in_use' },
    );
  }

  if (purgeData) removeShellAuthFallbacks(root);
  const dataKept = !purgeData || !removeDedicatedData(root, state);
  const result = { dataKept, dataHome: state.dataHome, pending: [] };
  try {
    rmTreeForce(trash);
    return result;
  } catch {
    // Only the unique program quarantine is eligible for delayed cleanup.
    writeFileSync(join(root, UNINSTALL_MARKER), cleanupId, { flag: 'wx' });
    return { ...result, pending: [trash], cleanupId };
  }
}

function removeEmptyDirSafe(dir) {
  try {
    if (existsSync(dir)) rmdirSync(dir);
  } catch {
    /* Keep non-empty or busy parent directories. */
  }
}

function removeEmptyParent(dataHome) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  const localRoot = join(resolve(process.env.LOCALAPPDATA), 'AurigaDesktop');
  if (norm(dirname(resolve(dataHome))) === norm(localRoot))
    removeEmptyDirSafe(localRoot);
}

function cleanupOperationLocks(root, dataHome) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  const locksDir = join(process.env.LOCALAPPDATA, 'AurigaDesktop', 'locks');
  if (!existsSync(locksDir)) return;
  const scopes = ['version', 'transfer', 'update', 'update-state', 'data'];
  for (const targetPath of [root, dataHome].filter(Boolean)) {
    const key = resolve(targetPath).toLowerCase();
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
    for (const scope of scopes) {
      for (const prefix of ['auriga-desktop-', '.auriga-desktop-']) {
        const lockPath = join(locksDir, `${prefix}${scope}-${hash}.lock`);
        try {
          if (!existsSync(lockPath)) continue;
          assertLocalPath(lockPath);
          const info = lstatSync(lockPath);
          if (info.isDirectory()) {
            // pathOperationLock uses lock directories; only remove empty ones
            // so an active lock holder is never disturbed.
            rmdirSync(lockPath);
          } else if (info.isFile()) {
            rmWithRetry(lockPath, { force: true, retries: 2, retryDelay: 50 });
          }
        } catch {
          /* Best-effort cleanup of released per-install lock entries. */
        }
      }
    }
  }
  removeEmptyDirSafe(locksDir);
}

function canonicalLinuxBase(dir) {
  if (process.platform !== 'linux') return dir;
  try {
    return existsSync(dir) ? realpathSync(dir) : dir;
  } catch {
    return dir;
  }
}

function removeShellAuthFallbacks(root) {
  const effectiveRoot = canonicalLinuxBase(root);
  const resolvedRoot = resolve(effectiveRoot);
  const rootVariants = new Set([resolvedRoot]);
  if (process.platform === 'win32' && /^[A-Za-z]:\\/.test(resolvedRoot)) {
    rootVariants.add(resolvedRoot[0].toUpperCase() + resolvedRoot.slice(1));
    rootVariants.add(resolvedRoot[0].toLowerCase() + resolvedRoot.slice(1));
  }
  const hashes = [...rootVariants].map((variant) =>
    createHash('sha256').update(variant).digest('hex').slice(0, 16),
  );
  const targets = [];
  const winBrandDir =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Auriga DSH')
      : null;
  const winFallbackRoot = winBrandDir
    ? join(winBrandDir, 'shell-auth-local')
    : null;
  if (winFallbackRoot) {
    for (const installHash of new Set(hashes))
      targets.push(join(winFallbackRoot, installHash));
  } else if (process.platform === 'linux') {
    const stateHome = canonicalLinuxBase(
      process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
    );
    const runtimeDir = process.env.XDG_RUNTIME_DIR
      ? canonicalLinuxBase(process.env.XDG_RUNTIME_DIR)
      : null;
    for (const installHash of new Set(hashes)) {
      targets.push(join(stateHome, 'auriga-shell-auth', installHash));
      if (runtimeDir && typeof process.getuid === 'function') {
        targets.push(
          join(
            runtimeDir,
            `auriga-shell-auth-${process.getuid()}`,
            installHash,
          ),
        );
      }
    }
  }
  for (const target of targets) {
    try {
      if (!existsSync(target)) continue;
      assertLocalPath(target);
      rmTreeForce(target);
    } catch {
      /* Best-effort cleanup of per-install shell-auth fallback directories. */
    }
  }
  if (winFallbackRoot) {
    removeEmptyDirSafe(winFallbackRoot);
    removeEmptyDirSafe(winBrandDir);
  }
}

/**
 * A matching install-time claim is necessary. Foreign content or another install
 * revoking the claim keeps the entire data directory. Data is never queued.
 */
function removeDedicatedData(root, { dataHome, dataOwner }) {
  let detached;
  try {
    if (
      isInside(root, dataHome) ||
      isInside(dataHome, root) ||
      !ownsDataHome(root, dataHome, dataOwner)
    )
      return false;
    const known = new Set([
      DATA_OWNER,
      'auriga',
      'profiles',
      'profile-backups',
      'sessions',
      'pnpm-store',
      'python-user',
      'skills',
      'storages',
      '.anonymous-user-id',
      '.credentials.yaml',
      'cordis.patch.yml',
      'auriga-appearance.json',
      'dream-skin.json',
      'memwiki',
      'logs',
      'cache',
    ]);
    const isKnownEntry = (name) =>
      known.has(name) || /^auriga-write-probe-[0-9a-f-]{36}$/.test(name);
    if (readdirSync(dataHome).some((name) => !isKnownEntry(name))) return false;
    for (const dir of ['profiles', 'profile-backups']) {
      const path = join(dataHome, dir);
      assertLocalPath(path);
      if (
        existsSync(path) &&
        readdirSync(path).some((name) => name !== PROFILE)
      )
        return false;
    }
    assertLocalPath(join(profileDir(dataHome), DATA_MARKER));
    if (!existsSync(join(profileDir(dataHome), DATA_MARKER))) return false;
    const journal = join(dataHome, 'auriga', 'guardian', 'process.json');
    if (existsSync(journal)) {
      assertLocalPath(journal);
      const { launcher } = readJson(journal);
      if (
        launcher &&
        (!launcher.executable || !isInside(root, launcher.executable))
      )
        return false;
    }
    const quarantine = join(
      dirname(dataHome),
      `.auriga-data-purge-${randomUUID()}`,
    );
    renameSync(dataHome, quarantine);
    detached = quarantine;
    if (!ownsDataHome(root, detached, dataOwner))
      throw new Error('data ownership changed during removal');
    rmTreeForce(detached);
    return true;
  } catch {
    // Never give the remaining data path to a deferred cleanup job.
    if (detached && !existsSync(dataHome)) {
      try {
        renameSync(detached, dataHome);
      } catch {
        /* Preserve the quarantined remainder. */
      }
    }
    return false;
  }
}

/** One running DSH per installation: deferred updates may only mutate a stopped profile. */
export function desktopSession(root, staleSession = () => false) {
  const file = join(root, 'desktop-session.json');
  const token = randomUUID();
  const claim = (pid) => {
    const identity = process.platform === 'win32' ? processIdentity(pid) : null;
    return { pid, token, createdAt: identity?.createdAt };
  };
  const mine = JSON.stringify(claim(process.pid));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(fd, mine);
      } finally {
        closeSync(fd);
      }
      return {
        child(pid) {
          writeJsonAtomic(file, claim(pid));
        },
        close() {
          if (existsSync(file) && readJson(file).token === token)
            rmWithRetry(file, { force: true });
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const previous = readFileSync(file, 'utf8');
      const record = JSON.parse(previous);
      const { pid } = record;
      if (!Number.isSafeInteger(pid) || pid < 1)
        throw new Error('invalid desktop session lock');
      if (
        (!processAlive(pid) || staleSession(record)) &&
        readFileSync(file, 'utf8') === previous
      ) {
        rmWithRetry(file);
        continue;
      }
      throw Object.assign(new Error(`${BRAND_NAME} 已在运行，请先退出。`), {
        code: 'desktop.in_use',
      });
    }
  }
  throw new Error('desktop session busy');
}

/** Secret-free platform status for the tray: state and fixed reason codes only. */
export function platformStatus(shellAuth, failure) {
  if (!shellAuth)
    return { state: 'unavailable', reason: failure ?? 'unavailable' };
  try {
    const { state, reason } = shellAuth.snapshot();
    return reason ? { state, reason } : { state };
  } catch {
    return { state: 'unavailable', reason: 'snapshot_failed' };
  }
}

/**
 * `control` (tray mode): `{ requested, report(event), release() }`. A stop
 * request ends DSH cleanly, applies a queued update and returns; status
 * events are reported without tokens, identities or paths.
 */
export async function launch(options) {
  const root = resolve(options.root);
  assertOwned(root);
  let diagnosticHome;
  try {
    // Find the diagnostic sink even for an attempt rejected by the first lock.
    // openVersionSession still owns the authoritative state and lock checks.
    assertLocalPath(join(root, 'install.json'));
    diagnosticHome = readState(root)?.dataHome;
  } catch {
    // The normal launcher will handle invalid or unreadable install state.
  }
  const log = createLaunchLogger(diagnosticHome);
  const complete = log.start('launch_complete');
  const fail = log.start('launch_failed');
  let failure;
  const track = async (stage, run, { reason, exit, optional } = {}) => {
    const finish = log.start(stage, reason);
    try {
      const result = await run();
      if (optional && !result) finish('exit', { reason: 'probe_skipped' });
      else finish(exit ? 'exit' : 'ok', exit?.(result));
      return result;
    } catch (error) {
      if (error && typeof error === 'object' && !error.aurigaLaunchStage) {
        try {
          Object.defineProperty(error, 'aurigaLaunchStage', {
            value: stage,
            configurable: true,
          });
        } catch {
          // Non-extensible error object.
        }
      }
      failure = { error, details: classifyLaunchError(error, stage) };
      finish('fail', failure.details);
      throw error;
    }
  };
  try {
    const versionSession = await track(
      'singleton',
      () => openVersionSession(root, { launching: true }),
      { reason: 'version_lock' },
    );
    let status;
    try {
      status = await launchLocked({ ...options, versionSession, log, track });
    } finally {
      versionSession.close();
    }
    if (status === 0)
      complete('ok', {
        exit_code: status,
        ...(options.control?.requested && { reason: 'stop_requested' }),
      });
    else fail('fail', { exit_code: status, reason: 'dsh_nonzero_exit' });
    return status;
  } catch (error) {
    fail(
      'fail',
      failure && failure.error === error
        ? failure.details
        : classifyLaunchError(error),
    );
    throw error;
  }
}

// Held by the desktop owner for the whole launch, including worker restarts.
export function createDistributionClaim() {
  let claimed = false;
  return (request, snapshot) => {
    const identity = snapshot?.identity;
    if (
      claimed ||
      snapshot?.state !== 'authenticated' ||
      !identity ||
      !['tenantId', 'memberId', 'deviceId'].every(
        (key) =>
          typeof identity[key] === 'string' &&
          identity[key] &&
          identity[key] === request?.[key],
      )
    )
      return false;
    claimed = true;
    return true;
  };
}

async function launchLocked({
  root,
  args = [],
  env = process.env,
  control,
  versionSession,
  log,
  track,
}) {
  root = resolve(root);
  const launchStart = performance.now();
  const report = (event) => {
    try {
      control?.report(event);
    } catch {
      // A closed tray pipe must not break the launcher.
    }
  };
  assertOwned(root);
  const initial = readState(root);
  if (!initial) throw new Error('installation state missing');
  log.setDataHome(initial.dataHome);
  // Run a single native startup probe (NTFS + bootId + process snapshot) and
  // concurrent manifest verification to avoid 10+ sequential PowerShell starts.
  await track(
    'ntfs_check',
    () => processTreeModule.primeStartupProbe?.(initial.dataHome),
    { optional: true },
  );
  const verifyActive = (id, label = 'installed') =>
    track('release_verify', async () => {
      const manifest = await verifyPackageAsync(versionDir(root, id), {
        trees: false,
      });
      if (manifest.id !== id)
        throw new Error(label + ' release does not match its version pointer');
      log.setVersion(manifest.bundleVersion);
      return manifest;
    });
  const initialManifest = await verifyActive(initial.current);
  await track('ntfs_check', () => assertNTFS(initial.dataHome));
  const { tree, writers, owner } = await track('guardian_prepare', () => {
    const tree = new ProcessTree(initial.dataHome);
    return {
      tree,
      writers: desktopWriters(root, initial.dataHome),
      owner: new Supervisor(
        initial.dataHome,
        tree,
        packagedTrust(versionDir(root, initial.current)),
      ),
    };
  });
  let supervisor = owner;
  const releaseSingleton = await track('singleton', () => tree.singleton());
  let session,
    shellOwner,
    statusTimer,
    pgWatchdogTimer,
    desktopReporter,
    localProxy,
    guard,
    postgres;
  const hasShell = existsSync(
    join(versionDir(root, initial.current), 'auriga/shell-auth/desktop.mjs'),
  );
  if (hasShell) supervisor.shellSnapshot = () => shellOwner?.auth?.snapshot();

  try {
    // Stop and verify all writers before applying a repair update. Do not run
    // optional-plugin isolation with the broken version before this boundary.
    await track('guardian_prepare', () => supervisor.prepareForUpdate());
    session = await track('singleton', () =>
      desktopSession(root, writers.staleSession),
    );
    const recovered = recover(root);
    const current = readState(root);
    if (!current) throw new Error('installation state missing');
    // A repair can restore different contents under the same ID. Verify the
    // recovered files before reading release defaults or applying any update.
    const currentManifest =
      recovered || current.current !== initial.current
        ? await verifyActive(current.current)
        : initialManifest;
    revokeForeignDataClaim(root, current.dataHome, current.dataOwner);
    cleanupDownloads(root);
    const { applyPending, logUpdateTiming } = await import('./update.mjs');
    // Initialize proxy config before applyPending so enterprise proxy settings
    // apply to check-release during restart-time update application.
    const currentDir = versionDir(root, current.current);
    const preUpdateProxyStore = createProxyConfigStore({
      dataHome: current.dataHome,
      defaultsFile: bundledDefaultsPath(currentDir),
    });
    const preUpdateFetch = createControlledFetch(
      sessionProxyConfig(preUpdateProxyStore),
      {},
      boundSiteTrust(root, currentDir, currentManifest.bundleVersion),
    );
    const apply = async (verifiedCurrentManifest) => {
      const finish = log.start('pending_update');
      try {
        if (
          existsSync(join(root, 'desktop-pending')) &&
          !existsSync(join(root, 'desktop-pending', 'approval-required'))
        )
          report({ event: 'update', phase: 'installing' });
        if (
          await applyPending(root, {
            session: versionSession,
            verifiedCurrentManifest,
            request: preUpdateFetch,
            onState: (state) => report({ event: 'update', ...state }),
          })
        ) {
          report({ event: 'update', phase: 'installed' });
          finish('ok', { reason: 'update_applied' });
          return true;
        }
        finish('ok', { reason: 'no_update_applied' });
        return false;
      } catch (error) {
        const classified = classifyLaunchError(error, 'pending_update');
        finish('fail', {
          ...classified,
          ...(error?.updateRolledBack === true && {
            reason: 'update_rolled_back',
          }),
        });
        const { stage, pathCategory } = error?.updateFailure ?? {};
        const safeStage = [
          'verify-input',
          'verify-current',
          'verify-release',
          'check-release',
          'verify-archive',
          'extract',
          'verify-package',
          'install',
          'profile-backup',
          'profile',
          'smoke',
        ].includes(stage)
          ? stage
          : undefined;
        const safeCategory = [
          'release',
          'pending',
          'data',
          'installation',
        ].includes(pathCategory)
          ? pathCategory
          : undefined;
        report({
          event: 'update',
          phase: 'failed',
          ...(error?.updateFailure && {
            code: classified.code ?? 'updateFailed',
          }),
          ...(safeStage && { stage: safeStage }),
          ...(safeCategory && { pathCategory: safeCategory }),
          reason:
            classified.code === 'desktop.smoke_failed'
              ? 'desktop.smoke_failed'
              : 'updateFailed',
        });
        // Keep upstream config/error output private; expose only a fixed reason.
        console.error(
          classified.code === 'desktop.smoke_failed'
            ? `${BRAND_NAME} 更新失败，已保留旧版。[desktop.smoke_failed]`
            : `${BRAND_NAME} 更新失败，已保留旧版。[${error?.updateFailure ? (classified.code ?? 'updateFailed') : 'updateFailed'}/${safeStage ?? 'unknown'}]`,
        );
        return false;
      }
    };
    const updatedBeforeLaunch = await apply(currentManifest);
    if (control?.requested) return 0;
    const state = readState(root);
    const dir = versionDir(root, state.current);
    const switched = updatedBeforeLaunch || state.current !== initial.current;
    const activeManifest =
      updatedBeforeLaunch || state.current !== current.current
        ? await verifyActive(state.current, 'updated')
        : currentManifest;
    syncBundledUacConfig(profileDir(state.dataHome), dir);
    await track('guardian_prepare', async () => {
      if (switched) {
        // The repaired release owns isolation recovery. Retaining the old class
        // here would still execute the defective recovery code after an update.
        const next = await import(
          pathToFileURL(join(dir, 'auriga/runtime/supervisor.mjs')).href
        );
        supervisor = new next.Supervisor(
          state.dataHome,
          tree,
          next.packagedTrust(dir),
        );
      } else supervisor.trust = packagedTrust(dir);
      if (existsSync(join(dir, 'auriga/shell-auth/desktop.mjs')))
        supervisor.shellSnapshot = () => shellOwner?.auth?.snapshot();
      await supervisor.prepare();
    });
    const proxyStore = createProxyConfigStore({
      dataHome: state.dataHome,
      defaultsFile: bundledDefaultsPath(dir),
    });
    const getProxyConfig = sessionProxyConfig(proxyStore);
    const strict = getProxyConfig().mode === 'strict';
    const launchArgs = desktopLaunchArgs(args);
    localProxy = await track('shell_auth_start', () =>
      startLocalProxyServer({
        getConfig: getProxyConfig,
      }),
    );
    if (strict) {
      if (process.platform === 'linux' && !launchArgs.includes('--no-open'))
        launchArgs.push('--no-open');
      guard = await track('guardian_prepare', () =>
        prepareStrictGuard({ dir, localProxy, args: launchArgs }),
      );
    }
    const spawnWorker = (command, workerArgs, options) => {
      if (!strict) {
        // A live change requires a full desktop restart, including when only
        // the DSH process would otherwise respawn for a plugin upgrade.
        if (getProxyConfig().mode === 'strict')
          throw Object.assign(new Error('强制代理需要重启桌面客户端'), {
            code: 'desktop.strict_proxy_restart',
          });
        return spawn(command, workerArgs, options);
      }
      getProxyConfig();
      const wrapped = guardedCommand(
        guard,
        localProxy,
        command,
        workerArgs,
        options,
      );
      return spawn(wrapped.command, wrapped.args, wrapped.options);
    };
    const controlledFetch = createControlledFetch(
      getProxyConfig,
      {},
      boundSiteTrust(root, dir, activeManifest.bundleVersion),
    );
    const resolveWsAgent = (url, tlsOpts) =>
      resolveWsProxyAgent(url, getProxyConfig, tlsOpts);
    if (existsSync(join(dir, 'auriga/shell-auth/desktop.mjs'))) {
      supervisor.shellSnapshot = () => shellOwner?.auth?.snapshot();
      shellOwner = createShellAuthOwner({
        signal: control?.signal,
        stopping: () => Boolean(control?.requested),
        start: (onFailure) =>
          startShellAuth({
            root,
            dataHome: state.dataHome,
            dir,
            fetcher: controlledFetch,
            resolveWsAgent,
            log,
            onFailure,
          }),
      });
      await shellOwner.start();
    } else {
      log.start('shell_auth_start')('ok', { reason: 'component_missing' });
    }
    desktopReporter = createDesktopReporter({
      root,
      getAuth: () => shellOwner?.auth,
      fetcher: controlledFetch,
    }).start();
    if (control) {
      let last = '';
      const publish = () => {
        const platform = platformStatus(
          shellOwner?.auth,
          shellOwner ? shellOwner.failure : 'component_missing',
        );
        const text = JSON.stringify(platform);
        if (text === last) return;
        last = text;
        report({ event: 'platform', ...platform });
      };
      publish();
      statusTimer = setInterval(publish, 2000);
      statusTimer.unref();
      registerFallbackLogin(control, () => shellOwner?.auth, report);
    }
    const sharedSkills = await track('guardian_prepare', () =>
      supervisor.reconcile(true),
    );
    postgres = null;
    const currentSnapshotUser = () => {
      const snap = shellOwner?.auth?.snapshot?.();
      return (
        snap?.identity?.memberId ??
        snap?.identity?.empNo ??
        snap?.account?.id ??
        ''
      );
    };
    pgWatchdogTimer = null;
    try {
      const initialUser = currentSnapshotUser();
      postgres = await startPostgresRuntime({
        installDir: dir,
        dataHome: state.dataHome,
        env,
        initialUserId: initialUser,
      });
      if (postgres?.owned) {
        pgWatchdogTimer = setInterval(() => {
          if (control?.requested || !postgres) return;
          if (!isProcessAlive(postgres.info?.pid)) {
            void postgres.ensureRunning().catch((err) => {
              console.warn(
                `[auriga-pg] 内置 PostgreSQL 自动恢复失败：${err.message}`,
              );
            });
          }
        }, 15_000);
        pgWatchdogTimer.unref();
      }
    } catch (error) {
      console.warn(
        `[auriga-pg] 内置插件 PostgreSQL 启动失败，将继续启动 DSH：${error.message}`,
      );
    }
    if (
      !sharedSkills?.sharedSkillsUnused &&
      (supervisor.privateOnly ||
        supervisor.guardian.read()?.guardian.state === 'private_only')
    )
      log.start('guardian_prepare')('ok', { reason: 'guardian_isolated' });
    const claimDistribution = createDistributionClaim();
    // Start maintenance only when the new profile is running. The IPC message
    // carries no path or version. Stop before applying another update or
    // releasing either ownership lock, even when supervision fails.
    const maintenance = new AbortController();
    let pruning;
    const onReady = () => {
      if (maintenance.signal.aborted || control?.requested || pruning) return;
      recordTiming(
        (detail) => logUpdateTiming?.(root, detail),
        'runtime-ready',
        launchStart,
      );
      pruning = pruneRetiredHistory(root, state.dataHome, {
        current: state.current,
        previous: state.previous,
        signal: control?.signal
          ? AbortSignal.any([control.signal, maintenance.signal])
          : maintenance.signal,
        onTiming: (detail) => logUpdateTiming?.(root, detail),
      }).catch(() => {
        /* Best effort, retry on the next launch. */
      });
    };
    const supervision = {
      stopRequested: () => Boolean(control?.requested),
      updatePending: () =>
        existsSync(join(root, 'desktop-pending', 'release.json')) &&
        !existsSync(join(root, 'desktop-pending', 'approval-required')),
      onStopTimeout: () => report({ event: 'dsh', state: 'stop-timeout' }),
      stopSignal: control?.signal,
      tree,
      supervisor,
      session,
      log,
      notify: notifySharedRestart,
      attach: async (child) => {
        child.on('message', (message) => {
          if (!child.connected || control?.requested) return;
          if (message?.aurigaDesktop === 'runtime-ready') {
            onReady();
          } else if (message?.aurigaDesktop === 'distribution-claim') {
            if (
              typeof message.operationId !== 'string' ||
              message.operationId.length !== 36
            )
              return;
            let accepted = false;
            try {
              accepted = claimDistribution(
                message,
                shellOwner?.auth?.snapshot(),
              );
            } catch {
              // Shell authority may have gone away while the child was starting.
            }
            child.send(
              {
                aurigaDesktop: 'distribution-result',
                operationId: message.operationId,
                accepted,
              },
              () => {},
            );
          } else if (message?.aurigaDesktop === 'skill-restart') {
            let accepted = false;
            try {
              accepted = supervisor.chooseActivationRestart?.(message) === true;
            } catch {
              // A notice write failure must leave the running session alone.
            }
            child.send(
              {
                aurigaDesktop: 'skill-restart-result',
                operationId: message.operationId,
                accepted,
              },
              () => {},
            );
          } else if (
            message?.aurigaDesktop === 'update-restart' &&
            control?.requestUpdateRestart &&
            existsSync(join(root, 'desktop-pending', 'release.json'))
          )
            control.requestUpdateRestart();
        });
        await shellOwner?.attach(child);
      },
      start: () =>
        spawnWorker(
          nodeBin(dir),
          [
            ...(process.allowedNodeEnvironmentFlags?.has('--use-system-ca')
              ? ['--use-system-ca']
              : []),
            ...(control
              ? [
                  '--import',
                  new URL('./dsh-shutdown.mjs', import.meta.url).href,
                ]
              : []),
            ...dshArgs(dir, launchArgs),
          ],
          {
            // In tray mode stdin is the tray's control pipe; DSH must not own it.
            stdio: [
              control ? 'ignore' : 'inherit',
              'inherit',
              control ? 'ignore' : 'inherit',
              'ignore',
              'ipc',
            ],
            env: launchEnv(
              dir,
              state.dataHome,
              {
                ...env,
                AURIGA_DESKTOP_AUTH_OWNER_PID: String(process.pid),
                AURIGA_DESKTOP_DSH_VERSION: activeManifest.upstream.version,
                AURIGA_DESKTOP_ROOT: root,
                AURIGA_DESKTOP_SKILL_RESTART: '1',
                AURIGA_DESKTOP_RUNTIME: join(dir, 'auriga/runtime/update.mjs'),
                AURIGA_DESKTOP_TRAY_UPDATE: control?.requestUpdateRestart
                  ? '1'
                  : '',
                AURIGA_DESKTOP_PROXY_RUNTIME: join(
                  dir,
                  'auriga/runtime/network-proxy.mjs',
                ),
              },
              {
                localProxy,
                postgres,
                postgresUserId: currentSnapshotUser(),
                // WMI's wall-clock boot timestamp can shift within one Windows
                // boot. Use the supervisor's sample across every DSH respawn.
                hostBootId:
                  process.platform === 'win32'
                    ? supervisor.guardian.lockTime().bootId
                    : undefined,
              },
            ),
          },
        ),
    };
    await tree.reapOrphanDsh?.(root);
    let status;
    try {
      status = await track('dsh_supervise', () => superviseDsh(supervision), {
        exit: (code) => ({
          exit_code: code,
          reason:
            code !== 0
              ? 'dsh_nonzero_exit'
              : control?.requested
                ? 'stop_requested'
                : 'dsh_exited',
        }),
      });
    } finally {
      maintenance.abort();
      await pruning;
    }
    session.child(process.pid);
    if (status === 0) {
      report({ event: 'dsh', state: 'stopped' });
      await apply();
    }
    void desktopReporter.tick();
    return status;
  } finally {
    supervisor.clearRestartNotice?.();
    clearInterval(statusTimer);
    clearInterval(pgWatchdogTimer);
    desktopReporter?.close();
    try {
      try {
        await postgres?.stop();
      } catch {
        // Best-effort graceful shutdown of embedded PostgreSQL.
      }
      try {
        await shellOwner?.close();
      } finally {
        try {
          await localProxy?.close();
        } finally {
          try {
            await tree.stopTree();
            try {
              await supervisor?.recoverLock?.();
            } catch {
              // Best-effort lock cleanup on launcher exit; next startup also recovers.
            }
          } finally {
            await guard?.close();
          }
        }
      }
    } finally {
      session?.close();
      releaseSingleton();
    }
  }
}
