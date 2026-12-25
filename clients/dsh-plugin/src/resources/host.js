import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { parseStrictJson } from './json.js';
import { tmpdir } from 'node:os';
import { higherPluginVersion, marketPluginName } from './plugin-version.js';

/** @param {string} path */
const sourceCasing = (path) =>
  process.platform === 'win32' ? path.toLowerCase() : path;

export function marketTarballRoot() {
  return resolve(realpathSync.native(tmpdir()));
}

/** @param {string} path */
function sourceEntry(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(/** @type {any} */ (error).code))
      throw error;
  }
}

/** The native adapter resolves saved file specs to absolute local paths.
 * @param {unknown} value */
export function marketTarballSource(value) {
  if (typeof value !== 'string' || !value.startsWith('file:')) return;
  const path = value.slice(5);
  if (!isAbsolute(path) || /(^|[\\/])\.{1,2}([\\/]|$)/.test(path)) return;
  const normalized = resolve(path);
  const directory = dirname(normalized);
  const folder = sourceCasing(basename(directory));
  const file = sourceCasing(basename(normalized));
  if (!/^auriga-plugin-[a-zA-Z0-9]{6}$/.test(folder) || file !== 'payload.tgz')
    return;
  try {
    const root = marketTarballRoot();
    const candidateRoot = realpathSync.native(dirname(directory));
    if (sourceCasing(candidateRoot) !== sourceCasing(root)) return;
    // lstat recognizes dangling links. Only missing download components
    // are compatible with a receipt whose staging directory was cleaned up.
    const entry = sourceEntry(directory);
    if (entry && !entry.isDirectory()) return;
    const payload = entry && sourceEntry(normalized);
    if (payload && !payload.isFile()) return;
    return 'file:' + sourceCasing(join(root, folder, file));
  } catch {
    return undefined;
  }
}

/** @param {unknown} a @param {unknown} b */
export function sameMarketTarballSource(a, b) {
  const source = marketTarballSource(a);
  return source !== undefined && source === marketTarballSource(b);
}
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { refuse } from './trust.js';
import { nativePluginFailure } from './diagnostics.js';
import { inventoryReader } from './local-inventory.js';

/**
 * Infer a package name from a module specifier. Path-like or traversal
 * specifiers stay unknown instead of inventing an installed package.
 * @param {string} moduleName
 */
function packageNameFromModule(moduleName) {
  if (
    !moduleName ||
    isAbsolute(moduleName) ||
    moduleName.includes('\\') ||
    moduleName.includes('\0') ||
    moduleName.startsWith('.') ||
    /(^|\/)\.\.?(\/|$)/.test(moduleName)
  )
    return;
  return /^(?:@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9][a-z0-9._-]*)(?=\/|$)/.exec(
    moduleName,
  )?.[0];
}

/** Writes are limited to explicit installs and the authenticated desktop launch plan. */
/** @param {any} ctx */
export function resourceHost(ctx) {
  // Compare opaque source fingerprints within this host instance only.
  // They confer no market ownership and never contain the spec or credentials.
  const sourceKey = randomBytes(32);
  /** @param {string} name @param {unknown} source */
  function sourceId(name, source) {
    if (typeof source !== 'string' || !source.trim()) return undefined;
    return createHmac('sha256', sourceKey)
      .update(JSON.stringify([name, source]))
      .digest('hex');
  }
  function manager() {
    const host = ctx?.get?.('pluginManager') ?? ctx?.pluginManager;
    if (!host || typeof host.listBundles !== 'function')
      refuse(
        'resource.apply_failed',
        'DSH pluginManager host capability is unavailable',
      );
    return host;
  }
  async function readSnapshot() {
    const host = manager();
    const hasEntries = typeof host.listPlugins === 'function';
    const [rows, entries] = await Promise.all([
      host.listBundles(),
      hasEntries ? host.listPlugins() : [],
    ]);
    if (!Array.isArray(rows) || !Array.isArray(entries))
      refuse(
        'resource.apply_failed',
        'DSH pluginManager returned an invalid bundle/plugin list',
      );

    const byName = new Map();
    const covered = new Set();
    for (const row of rows) {
      if (!row || typeof row.name !== 'string') continue;
      byName.set(row.name, byName.has(row.name) ? null : row);
      for (const member of row.rows ?? []) covered.add(member.entryId);
    }
    const entriesById = new Map();
    const entriesByName = new Map();
    for (const entry of entries) {
      entriesById.set(
        entry.entryId,
        entriesById.has(entry.entryId) ? null : entry,
      );
      const name =
        typeof entry.moduleName === 'string' &&
        packageNameFromModule(entry.moduleName);
      if (!name) continue;
      if (!entriesByName.has(name)) entriesByName.set(name, []);
      entriesByName.get(name).push(entry);
    }
    /** @param {string} name @param {boolean} [authority]
     * @returns {{state:string,installed?:boolean,name?:string,version?:string,enabled?:boolean,active?:boolean,owned?:boolean,development?:boolean,source?:string,sourceId?:string}} */
    function observation(name, authority = false) {
      const row = byName.get(name);
      if (row === null) return { state: 'unknown' };
      const members = row?.rows ?? [];
      if (authority && entriesByName.has(name)) {
        const owned = new Set(
          members
            .map((/** @type {any} */ entry) => entry.entryId)
            .filter(Boolean),
        );
        if (
          entriesByName
            .get(name)
            .some((/** @type {any} */ entry) => !owned.has(entry.entryId))
        )
          return { state: 'unknown' };
      }
      if (!row) return { state: 'not_installed', installed: false };
      if (typeof row.installed !== 'boolean') return { state: 'unknown' };
      if (!row.installed && row.availability !== 'installation')
        return row.enabled || row.error || row.availability !== 'missing'
          ? { state: 'unknown' }
          : { state: 'not_installed', installed: false };
      if (row.enabled && !row.error && members.length && !hasEntries)
        return { state: 'unknown' };
      const running =
        row.enabled && !row.error
          ? members.map((/** @type {any} */ member) =>
              entriesById.get(member.entryId),
            )
          : [];
      return {
        state: 'installed',
        name,
        installed: true,
        version: row.version,
        enabled: row.enabled,
        active:
          running.some((/** @type {any} */ entry) => entry?.enabled === true) &&
          running.every(
            (/** @type {any} */ entry) =>
              entry && (!entry.enabled || entry.fiberPhase === 'active'),
          ),
        ...(typeof row.source === 'string' &&
          row.source.startsWith('link:') &&
          isAbsolute(row.source.slice(5)) && { development: true }),
        ...(authority && {
          owned:
            row.installed === true &&
            row.availability === 'profile' &&
            row.official === false &&
            row.removable === true &&
            !row.error,
          source: marketTarballSource(row.source),
          sourceId: sourceId(name, row.source),
        }),
      };
    }
    /** @param {string} name */
    const personal = (name) =>
      name !== 'auriga-dsh' && !name.startsWith('@deepseek-ai/');
    const resources = rows
      .filter(
        (row) =>
          row &&
          typeof row.name === 'string' &&
          personal(row.name) &&
          row.official !== true &&
          (row.installed === true || row.availability === 'installation'),
      )
      .map((row) => ({
        name: row.name,
        ...(typeof row.version === 'string' && { version: row.version }),
        ...(typeof row.description === 'string' && {
          description: row.description,
        }),
        ...(typeof row.enabled === 'boolean' && { enabled: row.enabled }),
      }));
    const names = new Set(resources.map((row) => row.name));
    for (const [name, modules] of entriesByName) {
      const bundle = byName.get(name);
      if (
        !personal(name) ||
        names.has(name) ||
        (bundle?.installed === false && bundle.availability === 'profile')
      )
        continue;
      const entry = modules.find(
        (/** @type {any} */ module) => !covered.has(module.entryId),
      );
      if (entry)
        resources.push({
          name,
          enabled: entry.enabled === true,
        });
    }
    const native = new Map();
    const eligible = new Map();
    for (const name of byName.keys()) {
      native.set(name, observation(name));
      eligible.set(name, observation(name, true));
    }
    return {
      resources,
      unknownPlugins: [...native]
        .filter(([name, value]) => personal(name) && value.state === 'unknown')
        .map(([name]) => name)
        .sort(),
      byName,
      /** @param {string} name @param {boolean} [authority] */
      lookup(name, authority = false) {
        if (authority && !byName.has(name) && entriesByName.has(name))
          return { state: 'unknown' };
        return (
          (authority ? eligible : native).get(name) ?? {
            state: 'not_installed',
            installed: false,
          }
        );
      },
    };
  }
  const reader = inventoryReader(readSnapshot);
  return {
    supportsAutoInstall() {
      try {
        const host = manager();
        return ['listPlugins', 'installBundle', 'setBundleEnabled'].every(
          (key) => typeof host[key] === 'function',
        );
      } catch {
        return false;
      }
    },
    snapshot: reader.read,
    invalidate: reader.invalidate,
    /** Read native third-party bundles, including disabled/manual installations. */
    async list(refresh = false) {
      return (await reader.read(refresh)).resources;
    },
    /** @param {string} name @param {boolean} [authority]
     * @returns {Promise<{state:string,installed?:boolean,name?:string,version?:string,enabled?:boolean,active?:boolean,owned?:boolean,development?:boolean,source?:string,sourceId?:string}>} */
    async observe(name, authority = false) {
      try {
        const { byName, lookup } = await readSnapshot();
        const profile = process.env.DSH_PROFILE_DIR;
        // Direct dependencies absent from the public bundle listing can only
        // veto first install. Upgrade authority always uses a fresh native read.
        if (
          authority &&
          !byName.get(name)?.installed &&
          profile &&
          isAbsolute(profile)
        ) {
          let manifest;
          try {
            manifest = parseStrictJson(
              readFileSync(join(profile, 'package.json')),
            );
          } catch (error) {
            if (/** @type {any} */ (error)?.code !== 'ENOENT') throw error;
          }
          if (
            manifest !== undefined &&
            (!manifest ||
              typeof manifest !== 'object' ||
              Array.isArray(manifest) ||
              Object.hasOwn(manifest.dependencies ?? {}, name))
          )
            return { state: 'unknown' };
        }
        return lookup(name, authority);
      } catch {
        return { state: 'unknown' };
      }
    },
    /** Enable only the proven managed version that was disabled in our snapshot.
     * @param {string} name @param {string} version @param {string} source @param {()=>void} check */
    async enableManaged(name, version, source, check) {
      if (!marketPluginName(name)) refuse('resource.state_conflict');
      const actual = await this.observe(name, true);
      if (
        !actual.owned ||
        actual.installed !== true ||
        actual.enabled !== false ||
        actual.version !== version ||
        !sameMarketTarballSource(actual.source, source)
      )
        refuse('resource.state_conflict');
      const host = manager();
      if (typeof host.setBundleEnabled !== 'function')
        refuse('common.unavailable');
      check();
      try {
        const result = await host.setBundleEnabled(name, true);
        if (
          !result ||
          result.error ||
          !['applied', 'restart-required'].includes(result.application)
        )
          refuse('resource.apply_failed');
        return { restartRequired: result.application === 'restart-required' };
      } finally {
        reader.invalidate();
      }
    },
    /** @param {string} file @param {string} name @param {(phase:string,attempt?:{index:number,total:number})=>void} [progress]
     * @param {{version:string,prior?:{version:string,source?:string,sourceId?:string,enabled:boolean,overwrite?:boolean},check:()=>void}} [selection] */
    async install(file, name, progress, selection) {
      if (
        !marketPluginName(name) ||
        !isAbsolute(file) ||
        !file.endsWith('.tgz')
      )
        refuse(
          'resource.apply_failed',
          `Invalid plugin install target: name=${String(name)}, file=${String(file)}`,
        );
      const actual = await this.observe(name, true);
      const prior = selection?.prior;
      // owned===true already excludes official / non-removable host plugins.
      // Overwrite upgrades may replace an owned local copy without matching
      // market tarball provenance or a prior.source.
      if (
        prior
          ? actual.state !== 'installed' ||
            actual.installed !== true ||
            actual.owned !== true ||
            actual.version !== prior.version ||
            actual.enabled !== prior.enabled ||
            !higherPluginVersion(selection?.version, actual.version) ||
            (!prior.overwrite && !actual.source) ||
            actual.source !== prior.source ||
            actual.sourceId !== prior.sourceId
          : actual.state !== 'not_installed'
      )
        refuse('resource.state_conflict');
      selection?.check();
      const requestId = randomUUID();
      const dispose =
        progress &&
        ctx.on?.('plugin-manager/install-state', (/** @type {any} */ event) => {
          if (event?.requestId !== requestId) return;
          if (event.phase === 'applying') progress('checking_installation');
          if (event.phase === 'installing') {
            const { index, total } = event.attempt ?? {};
            const attempt =
              Number.isInteger(index) &&
              Number.isInteger(total) &&
              index > 0 &&
              index <= total &&
              total <= 100
                ? { index, total }
                : undefined;
            progress('installing_dependencies', attempt);
          }
        });
      try {
        // Native enabled:false means skip selection, not deselect. Preserve the
        // existing complete configuration; ordinary first-install still activates.
        const result = await manager().installBundle('file:' + file, {
          approvedBuilds: [],
          requestId,
          ...(prior && { enabled: false }),
        });
        const versionMismatch = Boolean(
          prior && result?.version && result.version !== selection?.version,
        );
        if (
          !result ||
          result.error ||
          result.target !== name ||
          (prior && result.version !== selection?.version) ||
          !['applied', 'restart-required'].includes(result.application)
        ) {
          const packageWritten =
            result?.packageResult?.ok === true ||
            (result?.target === name &&
              !result?.packageResult?.kind &&
              Boolean(
                selection?.version && result?.version === selection.version,
              ));
          throw nativePluginFailure(
            result
              ? {
                  ...result,
                  ...(versionMismatch ? { versionMismatch: true } : {}),
                  ...(packageWritten && !result.packageResult
                    ? { packageResult: { ok: true } }
                    : {}),
                }
              : result,
            'install',
            requestId,
          );
        }
        return { restartRequired: result.application === 'restart-required' };
      } catch (error) {
        if (/** @type {any} */ (error)?.nativePluginOperation) throw error;
        throw nativePluginFailure(undefined, 'install', requestId, error);
      } finally {
        reader.invalidate();
        dispose?.();
      }
    },
  };
}
