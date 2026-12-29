/** Boot the signed Desktop composition through the public DSH profile API. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertLocalPath } from './host-lock.mjs';
import { DESKTOP_CORE_DIR } from './verify.mjs';
import { ensureNativeProvider } from './native-provider-config.mjs';
import { legacyMemwikiEnv } from './desktop-memwiki-profile.mjs';
import { boundSiteTrust } from './platform-site-trust.mjs';
import {
  bundledDefaultsPath,
  createProxyConfigStore,
  sessionProxyConfig,
} from './network-proxy.mjs';
import { createDesktopSiteFetch } from './desktop-site-fetch.mjs';

const coreName = 'auriga-dsh';
const memwikiName = 'dsh-memwiki';
const dir = fileURLToPath(new URL('../../', import.meta.url));
const anchor = join(dir, 'upstream/app/package.json');
const core = join(dir, DESKTOP_CORE_DIR);
assertLocalPath(core);
const require = createRequire(anchor);
const entry = require.resolve(coreName);
if (entry !== join(core, 'src', 'plugin.js'))
  throw new Error('desktop core entry is outside the release');
assertLocalPath(entry);
const coreUrl = pathToFileURL(entry).href;
const home = resolve(process.env.DSH_HOME);
const desktopRoot = process.env.AURIGA_DESKTOP_ROOT;
const [mode, ...args] = process.argv.slice(2);
if (desktopRoot && mode !== 'check' && mode !== 'plugin') {
  const proxy = createProxyConfigStore({
    dataHome: home,
    defaultsFile: bundledDefaultsPath(dir),
  });
  if (
    proxy.get().config.mode === 'strict' &&
    process.env.AURIGA_DESKTOP_STRICT_PROXY === undefined
  )
    throw Object.assign(new Error('系统级强制执行需要受管启动器'), {
      code: 'desktop.strict_proxy_unavailable',
    });
  // Install the desktop-only transport before loading any profile plugins.
  if (process.env.AURIGA_DESKTOP_STRICT_PROXY !== undefined) {
    const { bindEnterpriseTunnel } = await import(
      pathToFileURL(join(core, 'src/local/enterprise-proxy.js')).href
    );
    const { enterpriseTunnel } = await import('./enterprise-tunnel.mjs');
    bindEnterpriseTunnel(enterpriseTunnel);
  }
  const trust = boundSiteTrust(desktopRoot, dir);
  if (trust) {
    globalThis.fetch = createDesktopSiteFetch({
      trust,
      getProxyConfig: sessionProxyConfig(
        proxy,
        process.env.AURIGA_DESKTOP_STRICT_PROXY,
      ),
      undici: createRequire(entry)('undici'),
    });
  }
}
const fromInstallation = (name) =>
  import(pathToFileURL(require.resolve(name)).href);
const [boot, { runProfile }] = await Promise.all([
  fromInstallation('@deepseek-ai/dsh-app-boot'),
  fromInstallation('@deepseek-ai/dsh/profile-boot'),
]);

const profileName = 'auriga';
const profileDir = join(home, 'profiles', profileName);
const pnpm = {
  command: process.execPath,
  args: [fileURLToPath(new URL('./desktop-pnpm.mjs', import.meta.url)), home],
  env: { npm_config_store_dir: join(home, 'pnpm-store') },
};

if (mode === 'plugin') {
  const { runPluginCommand } = await fromInstallation(
    '@deepseek-ai/dsh-plugin-manager/operations',
  );
  if (args[0] !== 'remove' || args.includes(coreName))
    throw new Error('unsupported Desktop maintenance operation');
  const result = await runPluginCommand(
    {
      profile: profileName,
      dir: profileDir,
      installAnchor: anchor,
      home,
      cwd: profileDir,
    },
    args,
    { ...pnpm, execution: 'cli', outputBytes: 16384 },
  );
  process.exitCode = result.exitCode ?? 1;
} else {
  if (mode === 'check')
    boot.initProfile(profileDir, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      coreName,
    ]);
  // Reconciliation reads bundle selections from disk after settings edits.
  // Retire only the old selection, keeping its files and patches for rollback.
  const manifest = boot.readProfileManifest('dsh', profileDir);
  const bundles = manifest.dsh?.profile?.bundles;
  if (bundles?.includes(memwikiName))
    boot.writeProfileBundles(
      profileDir,
      manifest,
      bundles.filter((name) => name !== memwikiName),
    );
  const profile = boot.loadProfileDirectory('dsh', profileDir, anchor);
  Object.assign(
    process.env,
    legacyMemwikiEnv(boot, home, profile, process.env),
  );
  const packaged = boot.loadOverlayPatches(
    'dsh',
    join(core, 'cordis.patch.yml'),
  );
  const defaultsFile = join(dir, 'auriga', 'defaults.json');
  let defaults = {};
  try {
    defaults = JSON.parse(readFileSync(defaultsFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Model URL migration, default selection, and auth all require the same
  // verified install binding (desktop-origin.json). Packaged defaults alone do
  // not establish a platform connection, so they must not seed auriga/auriga.
  let bindingOrigin = '';
  if (desktopRoot) {
    try {
      const binding = JSON.parse(
        readFileSync(join(desktopRoot, 'desktop-origin.json'), 'utf8'),
      );
      if (typeof binding?.origin === 'string') bindingOrigin = binding.origin;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const platformOrigin = bindingOrigin || '';
  const modelDefaults = platformOrigin
    ? { ...defaults, platformOrigin }
    : { ...defaults, platformOrigin: undefined };
  // Product default model is not in the package patch: inject only when the
  // current install actually has a platform binding, including plain DSH
  // compositions that would otherwise load cordis.patch.yml unconditionally.
  const defaultModelPatch = {
    id: 'agent-default-model',
    config: { provider: 'auriga', model: 'auriga' },
  };
  const corePatches = platformOrigin
    ? [...packaged, defaultModelPatch]
    : packaged;
  // Reuse DSH's normal bundle, profile and home precedence to read the
  // effective core configuration before pinning the executable and enablement.
  const coreLayer = {
    packageName: coreName,
    packageDir: core,
    patchPaths: [join(core, 'cordis.patch.yml')],
    patches: corePatches,
  };
  const layers = profile.layers.some((layer) => layer.packageName === coreName)
    ? profile.layers.map((layer) =>
        layer.packageName === coreName ? coreLayer : layer,
      )
    : [...profile.layers, coreLayer];
  // Do not inject an in-memory provider default. ConfigEditor recomposes from
  // disk on every edit and would drop that layer; migration could also mistake
  // the transient default for a durable declaration. Add the missing provider
  // through the native settings writer after startup instead.
  const runtimeProfile = {
    ...profile,
    layers,
  };
  const effectiveEntries = boot.composeEntries([
    boot.readProfilePatches(
      'dsh',
      { dir: profileDir, home, patchPath: profile.patchPath, overlayPaths: [] },
      runtimeProfile,
    ),
  ]);
  const config = effectiveEntries.find(
    (row) => row.id === coreName && row.name === coreName,
  )?.config;
  // Keep product default selection below user/home settings, not final overlay.
  // Packaged patches no longer carry agent-default-model; do not promote it here.
  const overlayPatches = globalThis.structuredClone(packaged);
  // The core takes over the old local capability after reading its overrides.
  // Disable matching rows in this Desktop composition without editing the profile.
  for (const row of effectiveEntries) {
    if (
      (row.id === 'memwiki-host' &&
        (row.name === memwikiName ||
          row.name?.endsWith('/dsh-memwiki/lib/host.js'))) ||
      (row.id === 'memwiki' &&
        row.name === '@deepseek-ai/dsh-mcp-client' &&
        row.config?.serverName === 'memwiki')
    ) {
      overlayPatches.push({ id: row.id, name: row.name, disabled: true });
    }
  }
  const coreEntries = overlayPatches
    .flatMap((patch) => patch.insert ?? [])
    .filter((row) => row.id === coreName && row.name === coreName);
  if (coreEntries.length !== 1)
    throw new Error('invalid packaged desktop core entry');
  const [coreEntry] = coreEntries;
  coreEntry.name = coreUrl;
  coreEntry.disabled = false;
  if (config !== undefined) coreEntry.config = config;
  // Retain the compatibility patch without changing durable model-key reads.
  overlayPatches.push({
    insert: [
      {
        id: 'auriga-model-route-seal',
        name: new URL('./desktop-model-route-seal.mjs', import.meta.url).href,
        config: {
          credentialsModule: pathToFileURL(
            join(core, 'src/ai/native-credentials.js'),
          ).href,
        },
      },
      {
        id: 'auriga-desktop-core-policy',
        name: new URL('./desktop-core-policy.mjs', import.meta.url).href,
        config: { packageName: coreName, moduleUrl: coreUrl },
      },
    ],
  });
  const working = mkdtempSync(join(tmpdir(), 'auriga-core-'));
  const overlay = join(working, 'core.yml');
  let runtime;
  // DSH 0.3 rereads overlay paths on every settings edit and plugin change.
  // The signed core policy and model route must remain present for the run.
  const cleanupOverlay = () =>
    rmSync(working, { recursive: true, force: true });
  process.once('exit', cleanupOverlay);
  try {
    writeFileSync(overlay, JSON.stringify(overlayPatches), {
      mode: 0o600,
      flag: 'wx',
    });
    // Defer usable model keys until the product route matches this install
    // binding. Profile inject can otherwise publish credentials against a
    // stale providers.auriga URL before ensureNativeProvider finishes.
    const {
      deferNativeModelRoute,
      armNativeModelRoute,
      confirmNativeModelRouteSeal,
    } = await import(
      pathToFileURL(join(core, 'src/ai/native-credentials.js')).href
    );
    if (mode !== 'check') deferNativeModelRoute();
    runtime = await runProfile({
      environment: boot.loadLayeredEnv('dsh'),
      profile: profileName,
      resolvedProfile: { profile: runtimeProfile, installAnchor: anchor },
      patchFiles: [overlay],
      args: mode === 'check' ? ['--port', '0', '--no-open'] : args,
      packageManager: pnpm,
    });
    // Use the public settings writer, never a final providers overlay: an
    // overlay would reject every subsequent personal-provider settings edit.
    if (mode !== 'check') {
      const modelSetup = await ensureNativeProvider(
        runtime.ctx.get('settings'),
        modelDefaults,
      );
      if (
        modelSetup === 'present' ||
        modelSetup === 'updated' ||
        modelSetup === 'added'
      ) {
        // Confirm route readiness only. Never overwrite an existing key merely
        // to unlock publication of a newly issued credential.
        confirmNativeModelRouteSeal();
        armNativeModelRoute();
      } else if (modelSetup === 'unavailable') {
        console.warn('Auriga native model provider setup unavailable');
        // Keep new-key publication deferred and preserve the existing key.
      }
      // Advisory only. The launcher selects retired directories under its
      // own locks. A closed IPC pipe must never fail a successful startup.
      try {
        if (process.connected)
          process.send?.({ aurigaDesktop: 'runtime-ready' }, () => {});
      } catch {
        // Shutting down.
      }
    }
  } catch (error) {
    process.off('exit', cleanupOverlay);
    cleanupOverlay();
    throw error;
  }
  if (mode === 'check') {
    try {
      const manager = runtime.ctx.get('pluginManager');
      const bundle = (await manager.listBundles()).find(
        (item) => item.name === coreName,
      );
      const plugins = await manager.listPlugins();
      const mounted = plugins.find((item) => item.moduleName === coreUrl);
      const browser = runtime.ctx.get('clientModules')?.graph().entries;
      const expected = JSON.parse(
        readFileSync(join(core, 'package.json'), 'utf8'),
      ).version;
      if (
        bundle?.availability !== 'installation' ||
        bundle.version !== expected ||
        bundle.removable ||
        bundle.readOnlyReason !== 'management-required' ||
        mounted?.fiberPhase !== 'active' ||
        !browser?.some((item) => item.id === coreName)
      )
        throw new Error(
          'desktop core failed its installation activation check',
        );
      if (
        !runtime.ctx.get('tools')?.get('mcp__memwiki__memwiki_context') ||
        browser.some((item) => item.id === memwikiName)
      )
        throw new Error(
          'desktop memory failed its installation activation check',
        );
      for (const name of ['memwiki', 'skill-creator']) {
        const skill = await runtime.ctx.get('skills')?.get(name);
        if (
          skill?.provider !== coreName ||
          skill.source !== 'bundled' ||
          !skill.invocation.modelInvocable ||
          !skill.invocation.userInvocable ||
          !skill.content
        )
          throw new Error(`desktop skill ${name} failed its activation check`);
      }
      console.log('auriga-core-active');
    } catch (error) {
      process.exitCode = 1;
      throw error;
    } finally {
      await runtime.shutdown.shutdown(process.exitCode ?? 0);
    }
  }
}
