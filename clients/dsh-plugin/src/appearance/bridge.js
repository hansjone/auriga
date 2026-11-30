/**
 * Load the vendored appearance client factory from the ModuleLoader table.
 * The bundle registers as `auriga-dsh/appearance` (see client-bundle.js).
 * @param {(id: string) => any} require
 */
export function loadAppearanceModule(require) {
  try {
    return require('auriga-dsh/appearance');
  } catch {
    return undefined;
  }
}
