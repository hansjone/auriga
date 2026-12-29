import type { CatalogKind } from './resourceCatalogUpload';

// Package details are paged oldest first. Only a version ID can select the
// requested version, including when the selected row is on a later page.
export function packageDetailPath(
  kind: CatalogKind,
  packageId: string,
  versionId?: string,
) {
  const path =
    '/resources/' +
    (kind === 'plugin' ? 'plugins' : 'skills') +
    '/packages/' +
    encodeURIComponent(packageId);
  return versionId ? { path, query: { version: versionId } } : path;
}
