// This is the real dedicated entrypoint. Its generated configuration is a
// separate Agent-owned readonly mount, never a writable profile include.
import * as fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join, relative, isAbsolute, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dedicatedPaths } from './dedicated-prepare.mjs';

const sha = (bytes) =>
  'sha256:' + createHash('sha256').update(bytes).digest('hex');
const fail = () => {
  throw new Error('Dedicated prepared profile rejected');
};

// EnvHttpProxyAgent treats a NO_PROXY DNS entry as a suffix as well as an
// exact host. The installation only approved Edge's own aliases. Choose a pool
// by the exact URL hostname and never inherit broader proxy bypasses.
export function dedicatedDispatcher({ Agent, Pool, EnvHttpProxyAgent }, env) {
  const direct = new Set((env.NO_PROXY ?? '').split(','));
  if (direct.has('::1')) direct.add('[::1]');
  const httpProxy = env.HTTP_PROXY;
  const httpsProxy = env.HTTPS_PROXY;
  return new Agent({
    factory(origin) {
      if (direct.has(new URL(origin).hostname)) return new Pool(origin);
      return new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy: '' });
    },
  });
}

const clientAccountAndOnboarding = new Set([
  'deepseek-account',
  'llm-deepseek-account',
  'ui-settings-account',
  'ui-account-notifications',
  'ui-settings-models',
  'ui-settings-general',
]);

const insideInstallation = (parent, path) => {
  const suffix = relative(parent, path);
  return suffix && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
};

export function loadLinuxClientLayers(sdk, anchor, files, templates) {
  const root = files.realpathSync(dirname(anchor));
  const bundles = templates.web?.bundles;
  if (!bundles?.length) fail();
  return bundles.map((packageName) => {
    const packageDir = files.realpathSync(sdk.resolveBundleDir('dsh', packageName, anchor, root));
    if (!insideInstallation(root, packageDir)) fail();
    const manifest = JSON.parse(files.readFileSync(join(packageDir, 'package.json'), 'utf8'));
    if (manifest.name !== packageName || !manifest.dsh?.bundle) fail();
    const patchPaths = sdk.bundlePatchPaths(packageDir, manifest.dsh.bundle).map((path) => {
      const actual = files.realpathSync(path);
      if (!insideInstallation(packageDir, actual)) fail();
      return actual;
    });
    return {
      packageName,
      packageDir,
      patchPaths,
      patches: patchPaths.flatMap((path) => sdk.loadOverlayPatches('dsh', path)),
    };
  });
}

function installedModule(name, anchor, files, requireFrom) {
  const path = files.realpathSync(requireFrom(anchor).resolve(name));
  if (!insideInstallation(files.realpathSync(dirname(anchor)), path)) fail();
  return pathToFileURL(path).href;
}

/** Use the installed client composition and add the Node-owned host policy.
 * The approved user's resource modules and the old sealed boot inputs are
 * already verified by the preparation receipt before this function runs. */
export function composeLinuxDedicatedClient(sdk, layers, prepared) {
  const entries = new Map(sdk.composeEntries(layers.map((layer) => layer.patches)).map((row) => [row.id, row]));
  const host = new Map(prepared.map((row) => [row.id, row]));
  const copyConfig = (id, from = id) => {
    if (!entries.has(id) || !host.has(from)) fail();
    entries.get(id).config = host.get(from).config;
  };
  copyConfig('fs-sandbox', 'fs');
  copyConfig('session-persistence-jsonl', 'session-persistence');
  copyConfig('storage-json');
  copyConfig('working-directory');
  copyConfig('sandbox-policy');
  copyConfig('approval');
  copyConfig('tools');
  copyConfig('credentials', 'connection-credentials');
  copyConfig('connection');
  copyConfig('webserver');
  // Owner-cookie login and pairing cannot coexist with managed member admission.
  for (const id of ['authentication-token', 'remote-connection', 'hmr', 'client-hmr', 'session-telemetry-otel', 'desktop-product-telemetry', 'product-analytics']) {
    if (!entries.has(id)) fail();
    entries.get(id).disabled = true;
  }
  entries.get('web-runtime').config = { openBrowser: false, printUrl: false, surfaceContext: false };
  const privateSkills = host.get('private-skills');
  const owner = host.get('auriga-dsh');
  const picker = host.get('directory-picker');
  if (!privateSkills || !owner || !picker || !entries.has('skill-filesystem')) fail();
  entries.set('skill-filesystem', { ...privateSkills, id: 'skill-filesystem' });
  entries.set('directory-picker', picker);
  for (const row of prepared) {
    if (row !== owner && !row.name.startsWith('file:///home/dsh/.host/.dsh/profiles/auriga-dedicated/node_modules/')) continue;
    if (entries.has(row.id)) fail();
    entries.set(row.id, row);
  }
  return [...entries.values()];
}

function managedClientOverlays(sdk, layers, nativeEntries) {
  const original = new Map(
    sdk.composeEntries(layers.map((layer) => layer.patches)).map((row) => [row.id, row]),
  );
  return nativeEntries.flatMap((row) => {
    const base = original.get(row.id);
    if (!base) return [{ insert: [row] }];
    const patch = { id: row.id };
    if (base.disabled !== row.disabled) patch.disabled = row.disabled;
    if (JSON.stringify(base.config) !== JSON.stringify(row.config))
      patch.config = row.config;
    return Object.keys(patch).length > 1 ? [patch] : [];
  });
}

// DSH re-reads overlayPaths when settings or bundles change. Keep the policy
// outside the writable profile, with no path for a later package to replace.
// The Linux runtime supplies a private /tmp tmpfs and procfs. Opening the
// read-only descriptor via procfs starts each read at offset zero.
export function openDedicatedOverlay(patches) {
  const bytes = Buffer.from(JSON.stringify(patches));
  const dir = fs.mkdtempSync('/tmp/auriga-policy-');
  const file = join(dir, 'overlay.json');
  let fd;
  try {
    try {
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o400 });
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } finally {
      fs.rmSync(file, { force: true });
      fs.rmdirSync(dir);
    }
    const path = '/proc/self/fd/' + fd;
    if (!fs.readFileSync(path).equals(bytes)) fail();
    return {
      path,
      close() {
        if (fd !== undefined) fs.closeSync(fd);
        fd = undefined;
      },
    };
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    throw error;
  }
}

export function createDedicatedPoolLauncher({
  openOverlay = openDedicatedOverlay,
  files = fs,
  requireFrom = createRequire,
  importModule = (url) => import(url),
  interfaces = networkInterfaces,
  env = process.env,
  onSignal = (name, listener) => process.on(name, listener),
  exit = (code) => process.exit(code),
} = {}) {
  const read = (file, maximum) => {
    const info = files.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) fail();
    return files.readFileSync(file);
  };
  const fingerprint = (file) => {
    const before = files.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.size > 536870912)
      fail();
    const fd = files.openSync(
      file,
      files.constants.O_RDONLY | (files.constants.O_NOFOLLOW ?? 0),
    );
    try {
      const opened = files.fstatSync(fd);
      if (
        opened.ino !== before.ino ||
        opened.dev !== before.dev ||
        opened.size !== before.size
      )
        fail();
      const hash = createHash('sha256'),
        chunk = Buffer.alloc(65536);
      let size = 0,
        n;
      while ((n = files.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
        size += n;
        if (size > 536870912) fail();
        hash.update(chunk.subarray(0, n));
      }
      return { size, digest: 'sha256:' + hash.digest('hex') };
    } finally {
      files.closeSync(fd);
    }
  };
  return async () => {
    const p = dedicatedPaths;
    // Load the packaged native addons directly from the signed runtime image.
    // The normal loader cache lives in /tmp, which is mounted noexec.
    env.NARB_DISABLE_NATIVE_CACHE = '1';
    const inputBytes = read(p.input, 1048576),
      input = JSON.parse(inputBytes);
    const proof = JSON.parse(read(p.output + '/manifest.json', 4194304));
    const config = read(p.output + '/config.json', 4194304);
    const normalizer = await importModule(
      'file:///opt/auriga-dsh/src/dedicated/profile-resolution.js',
    );
    const { canonical, validate } = await importModule(
      'file:///opt/auriga-dsh/src/shared/protocol.js',
    );
    if (
      input.binding?.mode !== 'dedicated' ||
      env.AURIGA_MODE !== 'dedicated' ||
      env.AURIGA_INSTANCE_ID !== input.binding.physicalInstanceId ||
      proof.schemaVersion !== 1 ||
      proof.attemptId !== input.attemptId ||
      proof.inputDigest !== sha(inputBytes) ||
      proof.imageId !== input.imageId ||
      proof.templateDigest !== input.templateDigest ||
      proof.baselineDigest !== normalizer.DEDICATED_BASELINE_DIGEST ||
      proof.intentDigest !== input.intentDigest ||
      canonical(proof.binding) !== canonical(input.binding) ||
      canonical(proof.view) !== canonical(input.view) ||
      proof.configDigest !== sha(config) ||
      proof.configBytes !== config.length ||
      !Array.isArray(proof.profileFiles) ||
      proof.profileFiles.length > 16384
    )
      fail();
    for (const key of Object.keys(env))
      if (
        /^(AURIGA_OWNER_ID|AURIGA_.*(?:TOKEN|CREDENTIAL).*|DSH_AURIGA_(?:ID|TOKEN)|DSH_TEAM_.*|DSH_SESSION_ID)$/.test(
          key,
        )
      )
        fail();
    const checkFiles = () => {
      for (const file of proof.profileFiles) {
        const suffix = relative(p.profile, file.path);
        if (
          file.path !== p.home + '/cordis.patch.yml' &&
          (isAbsolute(suffix) ||
            suffix === '..' ||
            suffix.startsWith('..' + sep))
        )
          fail();
        const real = files.realpathSync(file.path),
          root = files.realpathSync(p.profile);
        const resolved = relative(root, real);
        if (
          file.path !== p.home + '/cordis.patch.yml' &&
          (isAbsolute(resolved) ||
            resolved === '..' ||
            resolved.startsWith('..' + sep))
        )
          fail();
        const actual = fingerprint(file.path);
        if (actual.size !== file.size || actual.digest !== file.digest) fail();
      }
    };
    checkFiles();
    const sdk = await importModule(
      normalizer.resolveDedicatedSdkModule('@deepseek-ai/dsh-app-boot'),
    );
    const loaded = sdk.loadProfileDirectory(
      'auriga-dedicated',
      p.profile,
      p.anchor,
    );
    const { PROFILE_TEMPLATES } = await importModule(
      normalizer.resolveDedicatedSdkModule('@deepseek-ai/dsh-official-bundles'),
    );
    const nativeLayers = loadLinuxClientLayers(sdk, p.anchor, files, PROFILE_TEMPLATES);
    const stockNames = new Set(nativeLayers.map((row) => row.packageName));
    if (
      loaded.skippedBundles.length ||
      canonical(loaded.layers.map((row) => row.packageName)) !==
        canonical([...stockNames, ...proof.startedBundles])
    )
      fail();
    const context = {
      name: 'auriga-dedicated',
      dir: p.profile,
      home: p.home,
      cwd: '/home/dsh/.host/workspace',
      installAnchor: p.anchor,
      patchPath: p.profile + '/cordis.patch.yml',
      overlayPaths: [],
      startedBundles: [...stockNames, ...proof.startedBundles],
      packageManager: {
        command: process.execPath,
        args: [
          p.pnpm,
          '--offline',
          '--ignore-scripts',
          '--store-dir',
          p.home + '/pnpm-store',
        ],
        env: {
          COREPACK_ENABLE_NETWORK: '0',
          PNPM_HOME: p.home + '/pnpm-home',
          XDG_CACHE_HOME: '/home/dsh/.host/.cache',
        },
      },
    };
    const productDefaults = sdk
      .loadOverlayPatches('auriga-dedicated', '/opt/auriga-dsh/cordis.patch.yml')
      .filter((patch) => clientAccountAndOnboarding.has(patch.id));
    const resolveModule = (name) => installedModule(name, p.anchor, files, requireFrom);
    const { provideCmdline } = await importModule(resolveModule('@deepseek-ai/dsh-cmdline'));
    const resolution = await sdk.createRuntimeResolution({
      installAnchor: p.anchor,
      profile: loaded,
      home: p.home,
    });
    checkFiles();
    // The Node owns the prepared binding and replaces a stopped lifetime only
    // after its stop and preparation receipts. Advance the same owner's Host
    // resource ledger while retaining its revision and managed-resource state.
    const resourceDir = '/home/dsh/.host/auriga-dedicated-resources';
    const resourceState = resourceDir + '/state.json';
    if (files.existsSync(resourceState)) {
      if (files.realpathSync(resourceDir) !== resourceDir) fail();
      const state = JSON.parse(read(resourceState, 1048576));
      validate('Binding', state.binding);
      validate('Binding', input.binding);
      if (canonical(state.binding) !== canonical(input.binding)) {
        const prior = state.binding;
        if (
          state.schemaVersion !== 1 ||
          state.pending !== null ||
          input.binding.epoch <= prior.epoch ||
          input.binding.revision <= prior.revision ||
          ['tenantId', 'memberId', 'physicalInstanceId', 'placementId', 'mode'].some(
            (field) => input.binding[field] !== prior[field],
          )
        ) fail();
        const temporary = resourceState + '.' + randomUUID() + '.tmp';
        const fd = files.openSync(temporary, 'wx', 0o600);
        try {
          files.writeFileSync(fd, canonical({ ...state, binding: input.binding }));
          files.fsyncSync(fd);
        } finally {
          files.closeSync(fd);
        }
        files.renameSync(temporary, resourceState);
        const parent = files.openSync(resourceDir, 'r');
        try {
          files.fsyncSync(parent);
        } finally {
          files.closeSync(parent);
        }
      }
    }
    // The socket is reachable only over the container's isolated bridge. Bind
    // its concrete address after validating the complete prepared profile.
    const prepared = JSON.parse(config);
    const webserver = normalizer.resolveDedicatedSdkModule(
      '@deepseek-ai/dsh-host-webserver',
    );
    const listeners = prepared.filter(
      (row) => row.id === 'webserver' && row.name === webserver,
    );
    const addresses = Object.values(interfaces())
      .flatMap((entries) => entries ?? [])
      .filter((entry) => !entry.internal && isIPv4(entry.address));
    const installedEntry = join(dirname(p.anchor), 'auriga-managed-entry.json');
    const rootEntry = files.existsSync(installedEntry)
      ? installedEntry
      : '/run/auriga/dedicated-entry.json';
    if (
      listeners.length !== 1 ||
      listeners[0].config?.host !== '127.0.0.1' ||
      addresses.length !== 1 ||
      addresses[0].address.startsWith('127.') ||
      read(rootEntry, 16).toString().trim() !== '[]'
    )
      fail();
    listeners[0].config.host = addresses[0].address;
    env.HOME = '/home/dsh/.host';
    env.DSH_HOME = p.home;
    delete env.DSH_BUNDLED_SKILL_DIR;
    // The locked Node runtime does not read proxy environment variables for fetch.
    if (env.HTTPS_PROXY) {
      const undici = requireFrom('/opt/auriga-dsh/package.json')('undici');
      undici.setGlobalDispatcher(dedicatedDispatcher(undici, env));
    }
    const clientEntries = composeLinuxDedicatedClient(
      sdk,
      [...nativeLayers, { patches: productDefaults }],
      prepared,
    );
    const overlay = openOverlay(managedClientOverlays(sdk, loaded.layers, clientEntries));
    const callbacks = new Set();
    let ctx;
    try {
      context.overlayPaths = [overlay.path];
      const bootPatches = sdk.readProfilePatches('auriga-dedicated', context, loaded);
      ctx = await sdk.boot(
        'auriga-dedicated',
        rootEntry,
        bootPatches,
        async (root) => {
          root.provide('profileContext', context);
          provideCmdline(root, {
            args: ['--no-open'],
            exit,
            ready: {
              onReady(callback) {
                callbacks.add(callback);
                return () => callbacks.delete(callback);
              },
            },
          });
          await root.plugin(sdk.PluginPackages, { resolution });
        },
        'file:///opt/dsh/package.json',
      );
      if (
        !ctx.aurigaDedicated ||
        !ctx.webServer ||
        !ctx.pluginManager ||
        !ctx.settings ||
        !ctx.clientModules?.graph().batches.some((batch) => batch.phase === 'bootstrap') ||
        !ctx.skills
      )
        fail();
      const preset = await ctx.agentPresets?.resolve();
      if (!preset || preset.broken)
        throw new Error('Dedicated default agent preset is unavailable', {
          cause: preset?.broken,
        });
      for (const callback of callbacks) await callback();
      const detach = ctx.webServer.register({
        auth: 'anonymous',
        kind: 'prefix',
        path: '/_auriga/health',
        handler(req, res) {
          if (
            req.method !== 'GET' ||
            req.url?.split('?')[0] !== '/_auriga/health'
          ) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(
            JSON.stringify({
              status: 'ok',
              ready: true,
              protocol: 1,
              pluginVersion: JSON.parse(
                read('/opt/auriga-dsh/package.json', 1048576),
              ).version,
            }),
          );
        },
      });
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        detach();
        try {
          await ctx.fiber.dispose();
        } finally {
          overlay.close();
        }
        exit(0);
      };
      onSignal('SIGTERM', stop);
      onSignal('SIGINT', stop);
      return ctx;
    } catch (error) {
      try {
        await ctx?.fiber.dispose();
      } finally {
        overlay.close();
      }
      throw error;
    }
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await createDedicatedPoolLauncher()();
