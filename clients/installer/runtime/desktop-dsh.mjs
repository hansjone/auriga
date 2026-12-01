/** Boot the signed Desktop composition through the public DSH profile API. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertLocalPath } from './host-lock.mjs';
import { DESKTOP_CORE_DIR, DESKTOP_MEMWIKI_DIR } from './verify.mjs';
import { ensureNativeProvider } from './native-provider-config.mjs';
import { legacyMemwikiEnv } from './desktop-memwiki-profile.mjs';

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
const memwiki = join(dir, DESKTOP_MEMWIKI_DIR);
const memwikiHost = require.resolve(memwikiName);
if (memwikiHost !== join(memwiki, 'lib', 'host.js'))
  throw new Error('desktop memory entry is outside the release');
assertLocalPath(memwikiHost);
const memwikiHostUrl = pathToFileURL(memwikiHost).href;

const fromInstallation = (name) =>
  import(pathToFileURL(require.resolve(name)).href);
const [boot, { runProfile }] = await Promise.all([
  fromInstallation('@deepseek-ai/dsh-app-boot'),
  fromInstallation('@deepseek-ai/dsh/profile-boot'),
]);

const home = resolve(process.env.DSH_HOME);
const profileName = 'auriga';
const profileDir = join(home, 'profiles', profileName);
const [mode, ...args] = process.argv.slice(2);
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
      memwikiName,
    ]);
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
  const desktopRoot = process.env.AURIGA_DESKTOP_ROOT;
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
  const coreLayer = { packageName: coreName, patches: corePatches };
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
    layers: layers.filter((layer) => layer.packageName !== memwikiName),
  };
  const effectiveEntries = boot.composeEntries([
    boot.readProfilePatches(
      'dsh',
      { dir: profileDir, home, patchPath: profile.patchPath, overlays: [] },
      runtimeProfile,
    ),
  ]);
  const config = effectiveEntries.find(
    (row) => row.id === coreName && row.name === coreName,
  )?.config;
  // Keep product default selection below user/home settings, not final overlay.
  // Packaged patches no longer carry agent-default-model; do not promote it here.
  const overlayPatches = globalThis.structuredClone(packaged);
  const memwikiEnv = Object.fromEntries(
    [
      'DSH_HOME',
      'AURIGA_MEMWIKI_HOME',
      'AURIGA_DESKTOP_ROOT',
      'AURIGA_GIT_RUNTIME',
      'AURIGA_GIT_PATH',
      'AURIGA_GIT_CREDENTIAL_HELPER',
      'AURIGA_GIT_SSH',
      'AURIGA_GIT_ASKPASS',
      'GIT_SSL_CAINFO',
      'GIT_SSL_CAPATH',
      'MEMWIKI_DIR',
      'MEMWIKI_GIT',
      'MEMWIKI_GIT_PUSH',
      'MEMWIKI_SECRETS_FILE',
    ].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]],
    ),
  );
  const memwikiEntries = [
    { id: 'memwiki-host', name: memwikiHostUrl, disabled: false },
    {
      id: 'memwiki',
      name: '@deepseek-ai/dsh-mcp-client',
      disabled: false,
      config: {
        serverName: 'memwiki',
        transport: 'stdio',
        command: process.execPath,
        args: [join(memwiki, 'lib', 'cli.js'), 'serve'],
        env: { ...memwikiEnv, MEMWIKI_AGENT: 'dsh' },
      },
    },
  ];
  for (const row of memwikiEntries)
    overlayPatches.push(
      effectiveEntries.some((entry) => entry.id === row.id)
        ? row
        : { insert: [row] },
    );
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
    }
  } finally {
    rmSync(working, { recursive: true, force: true });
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
        !plugins.some(
          (item) =>
            item.moduleName === memwikiHostUrl && item.fiberPhase === 'active',
        ) ||
        !browser.some((item) => item.id === memwikiName)
      )
        throw new Error(
          'desktop memory failed its installation activation check',
        );
      console.log('auriga-core-active');
    } catch (error) {
      process.exitCode = 1;
      throw error;
    } finally {
      await runtime.shutdown.shutdown(process.exitCode ?? 0);
    }
  }
}
