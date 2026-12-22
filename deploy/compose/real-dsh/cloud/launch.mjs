import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { startCloudPostgres } from './postgres.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const plugin = 'auriga-dsh';
const stock = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];

function directory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory())
    throw new Error('Invalid client directory');
}

// initProfile preserves all existing settings. Repair only the image-owned
// link and selection, never replace the user's plugin list on an upgrade.
export function prepareHome(home, installation, sdk, modelBundle) {
  directory(home);
  const workspace = join(home, 'workspace');
  const dsh = join(home, '.dsh');
  const profile = join(dsh, 'profiles', 'web');
  const modules = join(profile, 'node_modules');
  for (const dir of [workspace, dsh, join(dsh, 'profiles'), profile, modules])
    directory(dir);
  const file = join(profile, 'package.json');
  const previous = lstatSync(file, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw new Error('Invalid client profile');
  sdk.initProfile(profile, stock);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  const bundles = json.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !stock.every((id) => bundles.includes(id)))
    throw new Error('Not a DSH web profile');
  const link = join(modules, plugin);
  const current = lstatSync(link, { throwIfNoEntry: false });
  if (!current) symlinkSync(installation, link, 'dir');
  else if (!current.isSymbolicLink() || readlinkSync(link) !== installation)
    throw new Error('Conflicting Auriga installation in client profile');
  json.dependencies ??= {};
  const spec = 'link:' + installation;
  let dirty = false;
  if (json.dependencies[plugin] !== spec || !bundles.includes(plugin)) {
    json.dependencies[plugin] = spec;
    if (!bundles.includes(plugin)) bundles.push(plugin);
    dirty = true;
  }
  if (modelBundle) {
    const name = 'auriga-cloud-model-default';
    const path = join(modules, name);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) symlinkSync(modelBundle, path, 'dir');
    else if (!st.isSymbolicLink() || readlinkSync(path) !== modelBundle)
      throw new Error('Conflicting cloud model bundle');
    if (
      json.dependencies[name] !== 'link:' + modelBundle ||
      !bundles.includes(name)
    ) {
      json.dependencies[name] = 'link:' + modelBundle;
      if (!bundles.includes(name)) bundles.push(name);
      dirty = true;
    }
  }
  // ADR 0026 (2A): overlay instance-level plugins installed in the maintenance
  // profile into shared member profiles without overwriting member-owned installs
  // or leaving stale symlinks after uninstall.
  if (home !== '/home/dsh/maintenance') {
    const sharedProfile = '/home/dsh/maintenance/.dsh/profiles/web';
    const sharedFile = join(sharedProfile, 'package.json');
    const sharedModules = join(sharedProfile, 'node_modules');
    const validPkg =
      /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
    const sharedPrefix = 'link:' + sharedModules + '/';
    let sharedRealRoot = null;
    try {
      if (lstatSync(sharedModules, { throwIfNoEntry: false })?.isDirectory()) {
        sharedRealRoot = realpathSync(sharedModules);
      }
    } catch {
      sharedRealRoot = null;
    }
    const activeShared = new Map();
    if (
      sharedRealRoot &&
      lstatSync(sharedFile, { throwIfNoEntry: false })?.isFile()
    ) {
      try {
        const sharedJson = JSON.parse(readFileSync(sharedFile, 'utf8'));
        const sharedBundles = Array.isArray(sharedJson.dsh?.profile?.bundles)
          ? sharedJson.dsh.profile.bundles
          : [];
        for (const id of sharedBundles) {
          if (
            typeof id !== 'string' ||
            stock.includes(id) ||
            id === plugin ||
            !validPkg.test(id)
          )
            continue;
          const srcPkg = join(sharedModules, ...id.split('/'));
          try {
            const realPkg = realpathSync(srcPkg);
            if (
              !realPkg.startsWith(sharedRealRoot + '/') ||
              !statSync(realPkg).isDirectory()
            )
              continue;
            activeShared.set(id, srcPkg);
          } catch {
            continue;
          }
        }
      } catch {
        /* ignore unreadable maintenance profile overlay */
      }
    }
    // Remove previously overlaid shared plugins that were uninstalled from maintenance.
    for (const [id, depSpec] of Object.entries(json.dependencies)) {
      if (
        typeof depSpec === 'string' &&
        depSpec.startsWith(sharedPrefix) &&
        !activeShared.has(id)
      ) {
        delete json.dependencies[id];
        const idx = bundles.indexOf(id);
        if (idx >= 0) bundles.splice(idx, 1);
        if (validPkg.test(id)) {
          const dstPkg = join(modules, ...id.split('/'));
          const st = lstatSync(dstPkg, { throwIfNoEntry: false });
          if (st?.isSymbolicLink()) {
            try {
              unlinkSync(dstPkg);
            } catch {}
          }
        }
        dirty = true;
      }
    }
    // Overlay active shared plugins without overriding member-owned installs or disabled state.
    for (const [id, srcPkg] of activeShared) {
      if (Object.prototype.hasOwnProperty.call(json.dependencies, id)) continue;
      const dstPkg = join(modules, ...id.split('/'));
      if (lstatSync(dstPkg, { throwIfNoEntry: false })) continue;
      if (id.includes('/')) directory(join(modules, id.split('/')[0]));
      symlinkSync(srcPkg, dstPkg, 'dir');
      json.dependencies[id] = 'link:' + srcPkg;
      if (!bundles.includes(id)) bundles.push(id);
      dirty = true;
    }
  }
  if (dirty) {
    const temp = file + '.' + crypto.randomUUID();
    writeFileSync(temp, JSON.stringify(json, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temp, file);
  }
  return { workspace, dsh };
}

export async function launch(runtime) {
  process.umask(0o077);
  if (
    process.platform !== 'linux' ||
    !process.getuid() ||
    !uuid.test(process.env.AURIGA_INSTANCE_ID) ||
    !uuid.test(process.env.AURIGA_TENANT_ID) ||
    process.env.AURIGA_MODE !== undefined
  )
    throw new Error('Invalid independent DSH launch');
  const home = '/home/dsh/maintenance';
  // The read-only image already contains the pinned native addons. Do not
  // copy or load executables from the container's noexec /tmp filesystem.
  process.env.NARB_DISABLE_NATIVE_CACHE = '1';
  const load = createRequire('/opt/dsh/package.json');
  const sdk = await import(
    pathToFileURL(load.resolve('@deepseek-ai/dsh-app-boot')).href
  );
  let postgres = null;
  try {
    postgres = await startCloudPostgres();
  } catch (error) {
    console.warn(
      `[auriga-cloud-pg] failed to start embedded plugin PostgreSQL: ${error.message}`,
    );
  }
  if (
    process.env.AURIGA_CLOUD_DEPLOYMENT_ID !== undefined ||
    process.env.AURIGA_CLOUD_IMAGE_ID !== undefined
  ) {
    const { supervise } = await import('./supervisor.mjs');
    return supervise(
      (root, patch, options) =>
        start(runtime, sdk, root, patch, options, postgres, { detached: true }),
      { postgres },
    );
  }
  if (postgres) {
    try {
      await postgres.ensureUserDatabase('maintenance');
    } catch (error) {
      console.warn(
        `[auriga-cloud-pg] failed to ensure maintenance database: ${error.message}`,
      );
    }
  }
  const child = start(
    runtime,
    sdk,
    home,
    '/opt/fixture/cloud/web.patch.yml',
    postgres ? postgres.envFor('maintenance') : undefined,
    postgres,
    { detached: false },
  );
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => {
      child.kill(signal);
    });
  child.on('error', () => {
    process.exitCode = 1;
    void postgres?.stop();
  });
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
    void postgres?.stop();
  });
}

function start(
  runtime,
  sdk,
  home,
  patch,
  options,
  postgres,
  { detached = Boolean(options) } = {},
) {
  const { workspace, dsh } = prepareHome(
    home,
    '/opt/auriga-dsh',
    sdk,
    options?.AURIGA_CLOUD_NETWORK
      ? '/opt/fixture/cloud/model-default'
      : undefined,
  );
  const pgBinDir = postgres?.info?.binDir;
  const basePath = options?.PATH ?? process.env.PATH ?? '';
  const mergedPath = pgBinDir
    ? [pgBinDir, basePath].filter(Boolean).join(':')
    : basePath;
  const siteCAPath = '/run/auriga/edge/site-ca.pem';
  const siteCAEnv =
    !process.env.NODE_EXTRA_CA_CERTS &&
    !options?.NODE_EXTRA_CA_CERTS &&
    lstatSync(siteCAPath, { throwIfNoEntry: false })?.isFile()
      ? { NODE_EXTRA_CA_CERTS: siteCAPath }
      : {};
  return spawn(
    process.execPath,
    [
      ...(options?.AURIGA_CLOUD_NETWORK
        ? ['--import', '/opt/fixture/cloud/model-boot.mjs']
        : []),
      runtime.bin,
      '--profile',
      'web',
      '--patch',
      patch,
      '--no-open',
    ],
    {
      cwd: workspace,
      detached,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...siteCAEnv,
        ...options,
        ...(mergedPath ? { PATH: mergedPath } : {}),
        HOME: home,
        DSH_HOME: dsh,
        DSH_VERSION: runtime.dshVersion,
        XDG_CACHE_HOME: join(home, '.cache'),
        XDG_CONFIG_HOME: join(home, '.config'),
        AURIGA_WORKSPACE_ROOT: workspace,
        DSH_WORKSPACE_ROOT: workspace,
      },
    },
  );
}
