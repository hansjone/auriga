import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { refuse } from './trust.js';
import { nativePluginFailure } from './diagnostics.js';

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

/** Only an explicit catalog install may write through the public native manager. */
/** @param {any} ctx */
export function resourceHost(ctx) {
  function manager() {
    const host = ctx?.get?.('pluginManager') ?? ctx?.pluginManager;
    if (!host || typeof host.listBundles !== 'function')
      refuse('resource.apply_failed');
    return host;
  }
  return {
    /** Read native third-party bundles, including disabled/manual installations. */
    async list() {
      const rows = await manager().listBundles();
      if (!Array.isArray(rows)) refuse('resource.apply_failed');
      const bundles = rows
        .filter(
          (row) =>
            row &&
            typeof row.name === 'string' &&
            row.name !== 'auriga-dsh' &&
            row.official !== true &&
            !row.name.startsWith('@deepseek-ai/') &&
            (row.installed === true ||
              row.availability === 'installation' ||
              row.availability === 'profile'),
        )
        .map((row) => ({
          name: row.name,
          ...(typeof row.version === 'string' ? { version: row.version } : {}),
          ...(typeof row.description === 'string'
            ? { description: row.description }
            : {}),
          ...(typeof row.enabled === 'boolean' ? { enabled: row.enabled } : {}),
        }));
      // Hand-written profile patches can load third-party modules without a bundle.
      const host = manager();
      if (typeof host.listPlugins === 'function') {
        const entries = await host.listPlugins();
        if (!Array.isArray(entries)) refuse('resource.apply_failed');
        const covered = new Set(
          rows.flatMap((row) =>
            (row.rows ?? []).map((/** @type {any} */ item) => item.entryId),
          ),
        );
        const names = new Set(bundles.map((row) => row.name));
        for (const entry of entries) {
          if (
            covered.has(entry.entryId) ||
            typeof entry.moduleName !== 'string'
          )
            continue;
          const name = packageNameFromModule(entry.moduleName);
          if (
            !name ||
            name === 'auriga-dsh' ||
            name.startsWith('@deepseek-ai/') ||
            names.has(name)
          )
            continue;
          names.add(name);
          bundles.push({ name, enabled: entry.enabled === true });
        }
      }
      return bundles;
    },
    /** @param {string} name */
    async observe(name) {
      try {
        const host = manager();
        const rows = await host.listBundles();
        if (!Array.isArray(rows)) throw new Error('invalid inventory');
        const matches = rows.filter((row) => row.name === name);
        if (matches.length > 1) throw new Error('ambiguous inventory');
        const row = matches[0];
        if (!row) return { state: 'not_installed', installed: false };
        if (typeof row.installed !== 'boolean')
          throw new Error('invalid inventory');
        if (!row.installed && row.availability !== 'installation') {
          if (row.enabled || row.error || row.availability !== 'missing')
            return { state: 'unknown' };
          return { state: 'not_installed', installed: false };
        }
        let active = false;
        if (row.enabled && !row.error && row.rows?.length) {
          const inventory = await host.listPlugins();
          if (!Array.isArray(inventory)) throw new Error('invalid inventory');
          /** @type {any[][]} */ const entries = row.rows.map(
            (/** @type {any} */ member) =>
              inventory.filter((p) => p.entryId === member.entryId),
          );
          active =
            entries.some(([entry]) => entry?.enabled === true) &&
            entries.every(
              ([entry, duplicate]) =>
                entry &&
                !duplicate &&
                (!entry.enabled || entry.fiberPhase === 'active'),
            );
        }
        return {
          state: 'installed',
          name: row.name,
          installed: true,
          version: row.version,
          enabled: row.enabled,
          active,
        };
      } catch {
        return { state: 'unknown' };
      }
    },
    /** @param {string} file @param {string} name @param {(phase:string,attempt?:{index:number,total:number})=>void} [progress] */
    async install(file, name, progress) {
      if (name === 'auriga-dsh' || !isAbsolute(file) || !file.endsWith('.tgz'))
        refuse('resource.apply_failed');
      // installed is native profile dependency membership, not package presence:
      // shipped installation bundles must not be replaced, while an unselected
      // offered catalog row (availability:missing) is safe for a first install.
      const actual = await this.observe(name);
      // Never overwrite an existing native installation, including another version.
      if (actual.state !== 'not_installed') refuse('resource.state_conflict');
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
        // Omit enabled: false: native installation owns its normal activation result.
        const result = await manager().installBundle('file:' + file, {
          approvedBuilds: [],
          requestId,
        });
        if (
          !result ||
          result.error ||
          result.target !== name ||
          !['applied', 'restart-required'].includes(result.application)
        )
          throw nativePluginFailure(result, 'install', requestId);
        return { restartRequired: result.application === 'restart-required' };
      } catch (error) {
        if (/** @type {any} */ (error)?.nativePluginOperation) throw error;
        throw nativePluginFailure(undefined, 'install', requestId);
      } finally {
        dispose?.();
      }
    },
  };
}
