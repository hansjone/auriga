import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { assertLocalPath } from './host-lock.mjs';

const samePath = (left, right) =>
  process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;

/**
 * Recognize verified Auriga market plugin tarballs staged by `clients/dsh-plugin`
 * (`<tmpdir>/auriga-plugin-<6 chars>/payload.tgz`).
 * @param {unknown} spec
 * @param {string} [tmpRoot]
 */
export function isMarketTarballSpec(spec, tmpRoot = tmpdir()) {
  if (typeof spec !== 'string' || !spec.startsWith('file:')) return false;
  const rawPath = spec.slice(5);
  if (!isAbsolute(rawPath) || /(^|[\\/])\.{1,2}([\\/]|$)/.test(rawPath))
    return false;
  const normalized = resolve(rawPath);
  const directory = dirname(normalized);
  const folder = basename(directory);
  const file = basename(normalized);
  if (
    !/^auriga-plugin-[a-zA-Z0-9]{6}$/i.test(folder) ||
    !samePath(file, 'payload.tgz')
  )
    return false;
  try {
    const root = resolve(realpathSync.native(tmpRoot));
    const candidateRoot = resolve(realpathSync.native(dirname(directory)));
    if (!samePath(candidateRoot, root)) return false;
    const dirStat = lstatSync(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
    const fileStat = lstatSync(normalized);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Adjust pnpm subcommand arguments for Desktop plugin operations.
 * Verified Auriga market tarballs have all runtime dependencies bundled and only
 * declare host `@deepseek-ai/dsh*` peerDependencies, so adding them must stay
 * strictly offline and never query external registries or run lifecycle scripts.
 * @param {readonly string[]} args
 * @param {{ tmpRoot?: string }} [options]
 */
export function resolveDesktopPnpmArgs(args, options = {}) {
  if (args[0] !== 'add') return { marketOffline: false, args: [...args] };
  const positionals = [];
  const withoutRegistry = ['add'];
  let seenDoubleDash = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (seenDoubleDash) {
      positionals.push(arg);
      withoutRegistry.push(arg);
      continue;
    }
    if (arg === '--') {
      seenDoubleDash = true;
      withoutRegistry.push(arg);
      continue;
    }
    if (arg === '--registry') {
      i++;
      continue;
    }
    if (arg.startsWith('--registry=')) continue;
    if (!arg.startsWith('-')) positionals.push(arg);
    withoutRegistry.push(arg);
  }
  if (
    positionals.length !== 1 ||
    !isMarketTarballSpec(positionals[0], options.tmpRoot)
  )
    return { marketOffline: false, args: [...args] };
  const effective = [...withoutRegistry];
  if (
    !effective.includes('--offline') &&
    !effective.includes('--config.offline=true')
  )
    effective.push('--config.offline=true');
  if (
    !effective.includes('--ignore-scripts') &&
    !effective.includes('--config.ignore-scripts=true')
  )
    effective.push('--config.ignore-scripts=true');
  return { marketOffline: true, args: effective };
}

const legacySpec = 'file:./.auriga/auriga-dsh.tgz';

/** Only the exact old Desktop seed is superseded by an installation core. */
export function hasLegacyDesktopCore(profile, manifest) {
  const name = 'auriga-dsh';
  if (
    manifest.name !== 'auriga-desktop-profile' ||
    manifest.private !== true ||
    manifest.dependencies?.[name] !== legacySpec ||
    [
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ].some((group) => group && Object.hasOwn(group, name))
  )
    return false;
  const marker = join(profile, '.auriga-desktop');
  const stat = lstatSync(marker, { throwIfNoEntry: false });
  const expected = 'Auriga Desktop profile\n';
  return (
    stat?.isFile() === true &&
    stat.size === expected.length &&
    readFileSync(marker, 'utf8') === expected
  );
}

const mapping = (value) =>
  value !== null &&
  typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const sole = (value, key) =>
  mapping(value) &&
  Object.keys(value).length === 1 &&
  Object.hasOwn(value, key);

// Only handle plain v9 edges with exact, matching package and snapshot IDs.
// An alias, link, qualified peer or unknown edge must never lose its pin.
function reachable(lock, roots) {
  const ids = new Set(roots);
  for (const id of ids) {
    const snapshot = lock.snapshots[id];
    if (!mapping(lock.packages[id]?.resolution) || !mapping(snapshot)) return;
    for (const [kind, edges] of Object.entries(snapshot)) {
      if (
        kind === 'transitivePeerDependencies' &&
        Array.isArray(edges) &&
        edges.every((name) => typeof name === 'string')
      )
        continue;
      if (
        !['dependencies', 'optionalDependencies'].includes(kind) ||
        !mapping(edges)
      )
        return;
      for (const [name, version] of Object.entries(edges)) {
        if (typeof version !== 'string') return;
        ids.add(name + '@' + version);
      }
    }
  }
  return ids;
}

/** Drop only records exclusive to the old core. Leave unusual graphs to pnpm. */
export function pruneLegacyCoreLock(manifest, lock) {
  const core = 'auriga-dsh';
  const file = 'file:.auriga/auriga-dsh.tgz';
  const key = core + '@' + file;
  const importer = lock?.importers?.['.'];
  const deps = importer?.dependencies;
  if (
    manifest.dependencies?.[core] !== legacySpec ||
    [
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
      manifest.workspaces,
      manifest.pnpm,
    ].some((group) => group && Object.keys(group).length) ||
    lock?.lockfileVersion !== '9.0' ||
    !Object.keys(lock).every((name) =>
      [
        'lockfileVersion',
        'settings',
        'importers',
        'packages',
        'snapshots',
      ].includes(name),
    ) ||
    !sole(lock.importers, '.') ||
    !sole(importer, 'dependencies') ||
    !mapping(deps) ||
    !mapping(lock.packages) ||
    !mapping(lock.snapshots) ||
    Object.keys(deps).length !== Object.keys(manifest.dependencies).length ||
    deps[core]?.version !== file ||
    lock.packages[key]?.resolution?.tarball !== file
  )
    return;

  const roots = [];
  for (const [name, pin] of Object.entries(deps)) {
    if (
      typeof pin?.specifier !== 'string' ||
      pin.specifier !== manifest.dependencies[name] ||
      typeof pin.version !== 'string'
    )
      return;
    if (name !== core) roots.push(name + '@' + pin.version);
  }
  const legacy = reachable(lock, [key]);
  const keep = reachable(lock, roots);
  if (!legacy || !keep || keep.has(key)) return;
  // Unaccounted entries could refer to the same dependencies. Do not guess.
  for (const table of [lock.packages, lock.snapshots]) {
    if (Object.keys(table).some((id) => !legacy.has(id) && !keep.has(id)))
      return;
  }
  const result = structuredClone(lock);
  delete result.importers['.'].dependencies[core];
  if (!roots.length) result.importers['.'] = {};
  for (const id of legacy) {
    if (keep.has(id)) continue;
    delete result.packages[id];
    delete result.snapshots[id];
  }
  return result;
}

/** Use absolute roots. pnpm records the virtual store relative to modulesDir. */
export function desktopPnpmLayout(profile, store) {
  const modules = join(profile, 'node_modules');
  const virtualStore = join(modules, '.pnpm');
  for (const path of [
    profile,
    store,
    join(profile, 'package.json'),
    join(profile, 'pnpm-lock.yaml'),
    join(profile, 'pnpm-workspace.yaml'),
    join(modules, '.modules.yaml'),
    virtualStore,
  ])
    assertLocalPath(path);
  return [
    '--ignore-workspace',
    // pnpm 11 remove rejects the bare option; config syntax works for all verbs.
    '--config.ignore-pnpmfile=true',
    // Host @deepseek-ai/dsh* peers are supplied by the Desktop installation, not
    // the profile's dependencies; never auto-fetch or install them from a registry.
    '--config.auto-install-peers=false',
    '--config.strict-peer-dependencies=false',
    '--store-dir',
    store,
    '--config.node-linker=isolated',
    '--config.modules-dir=' + modules,
    '--config.virtual-store-dir=' + virtualStore,
    '--config.lockfile-dir=' + profile,
    '--config.enable-global-virtual-store=false',
  ];
}
