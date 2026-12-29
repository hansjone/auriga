/** Package-manager entry for the Desktop-owned, writable plugin profile. */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { assertLocalPath, durableWrite } from './host-lock.mjs';
import { yamlParser } from './skill-config.mjs';
import {
  desktopPnpmLayout,
  hasLegacyDesktopCore,
  pruneLegacyCoreLock,
  resolveDesktopPnpmArgs,
} from './desktop-pnpm-layout.mjs';

const [dataHome, ...args] = process.argv.slice(2);
const profile = resolve(dataHome, 'profiles/auriga');
const store = resolve(dataHome, 'pnpm-store');
const samePath = (left, right) =>
  process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
if (!samePath(process.cwd(), profile))
  throw new Error('desktop package manager must run in its own profile');
const layout = desktopPnpmLayout(profile, store);

const manifest = join(profile, 'package.json');
const readManifest = () => JSON.parse(readFileSync(manifest, 'utf8'));
const dependencies = () => {
  const value = readManifest();
  return {
    ...value.dependencies,
    ...value.optionalDependencies,
    ...value.devDependencies,
  };
};
const installing = args[0] === 'add';
const { marketOffline, args: effectiveArgs } = resolveDesktopPnpmArgs(args);
const pnpm = fileURLToPath(
  new URL('../../tools/pnpm/node_modules/pnpm/bin/pnpm.cjs', import.meta.url),
);
function run(command) {
  const result = spawnSync(process.execPath, [pnpm, ...layout, ...command], {
    cwd: profile,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status === 0) return 0;
  const hasProxy = Boolean(
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy,
  );
  console.error(
    `Auriga Desktop pnpm diagnostic: mode=${marketOffline ? 'market-offline' : 'standard'} autoInstallPeers=false proxy=${hasProxy ? 'env-proxy' : 'direct'} node=${process.version}`,
  );
  return result.status ?? 1;
}

function pruneOldResolutions(seed) {
  // pnpm verifies even unused dependencies before a lockfile-only remove.
  const path = join(profile, 'pnpm-lock.yaml');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 1024 * 1024) return;
  const yaml = createRequire(import.meta.url)(
    fileURLToPath(
      new URL('../../upstream/app/node_modules/yaml', import.meta.url),
    ),
  );
  const parse = yamlParser(yaml);
  const original = readFileSync(path, 'utf8');
  let next;
  try {
    const projected = pruneLegacyCoreLock(seed, parse(original));
    if (!projected) return;
    next = yaml.stringify(projected);
    if (!isDeepStrictEqual(parse(next), projected)) return;
  } catch {
    return; // Unknown formats remain subject to the normal pnpm checks.
  }
  if (readFileSync(path, 'utf8') !== original)
    throw new Error('desktop lockfile changed');
  durableWrite(path, next);
}

const seed = marketOffline && readManifest();
if (
  seed &&
  hasLegacyDesktopCore(profile, seed) &&
  JSON.parse(
    readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'),
  ).plugin?.scope === 'installation'
) {
  // installBundle holds the profile lock and restores both files on failure.
  // Drop only the old declaration before add resolves uncached registry deps.
  pruneOldResolutions(seed);
  const status = run([
    'remove',
    'auriga-dsh',
    '--config.lockfile-only=true',
    '--config.offline=true',
    '--config.ignore-scripts=true',
  ]);
  if (status) process.exit(status);
}
// Snapshot after removing the seed so even a new core with the old spec is refused.
const before = installing ? dependencies() : {};
const status = run(effectiveArgs);
if (installing) {
  const after = dependencies();
  const reserved = Object.keys(after).filter((name) => {
    if (before[name] === after[name]) return false;
    if (name === 'auriga-dsh') return true;
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
      return false;
    const packageFile = join(profile, 'node_modules', name, 'package.json');
    return (
      existsSync(packageFile) &&
      JSON.parse(readFileSync(packageFile, 'utf8')).name === 'auriga-dsh'
    );
  });
  if (reserved.length) {
    const modules = join(profile, 'node_modules');
    assertLocalPath(modules);
    for (const name of reserved) {
      const projection = join(modules, name);
      assertLocalPath(dirname(projection));
      rmSync(projection, { recursive: true, force: true });
    }
    // PluginManager owns the manifest/lock transaction. Fail before it accepts
    // the operation or activates a bundle using the release's metadata.
    console.error(
      'Auriga Desktop: auriga-dsh is reserved for the release core.',
    );
    process.exit(1);
  }
}
process.exitCode = status;
