import { existsSync, readFileSync, lstatSync } from 'node:fs';
import { assertLocalPath } from './host-lock.mjs';
import { managedPluginNames } from './resource-observer.mjs';
import { parseStrictJson } from './json.mjs';

/** Read-only observation of DSH-owned plugins. Legacy cleanup calls are inert:
 * authorization changes never grant Auriga permission to mutate local plugins. */
export function resourcePluginControl({ home, profileFile, trust }) {
  function dependencies() {
    assertLocalPath(profileFile);
    if (!existsSync(profileFile)) return {};
    if (
      !lstatSync(profileFile).isFile() ||
      lstatSync(profileFile).size > 2097152
    )
      throw new Error('invalid plugin profile');
    const manifest = parseStrictJson(readFileSync(profileFile), true);
    return { ...manifest.dependencies, ...manifest.optionalDependencies };
  }
  const installed = () => {
    const deps = dependencies();
    // With no non-core profile dependencies, no managed plugin can survive even
    // if an unrelated skill ledger is corrupt. Preserve private-only recovery.
    if (Object.keys(deps).every((name) => name === 'auriga-dsh')) return [];
    return managedPluginNames(
      home,
      typeof trust === 'function' ? trust() : trust,
    ).filter((name) => Object.hasOwn(deps, name));
  };
  return {
    pluginsCleared: () => installed().length === 0,
    installedPlugins: installed,
    // Compatibility for old pending isolation/recovery callers; no profile access.
    async clearPlugins() {},
  };
}
