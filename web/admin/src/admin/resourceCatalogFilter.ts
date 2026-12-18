import type {
  CatalogPackage,
  CatalogReview,
  CatalogVersion,
} from './resourceCatalogApi';

type Row = CatalogPackage | CatalogReview | CatalogVersion;

export function matchesCatalog(row: Row, query: string, state: string) {
  const pkg = !('version' in row) ? row : undefined;
  const review =
    'version' in row && typeof row.version !== 'string'
      ? (row as CatalogReview)
      : undefined;
  const version = pkg
    ? undefined
    : (review?.version ?? (row as CatalogVersion));
  const latest = pkg?.latestVersion;
  if (state && state !== (version?.state ?? latest?.state)) return false;
  if (!query) return true;
  const info = version?.manifest ?? latest ?? pkg?.market;
  const display = info && 'displayName' in info ? info.displayName : undefined;
  const desc = info?.description;
  return [
    pkg?.name ?? version?.manifest.name,
    display?.en,
    display?.['zh-CN'],
    typeof desc === 'string' ? desc : desc?.en,
    typeof desc === 'string' ? undefined : desc?.['zh-CN'],
    version?.version ?? latest?.version,
    latest?.publishedVersion ?? pkg?.market?.version,
    review?.authorName ??
      version?.authorName ??
      latest?.authorName ??
      pkg?.market?.authorName,
    review?.authorDepartment ??
      version?.authorDepartment ??
      latest?.authorDepartment ??
      pkg?.market?.authorDepartment,
  ].some((field) => field?.toLowerCase().includes(query));
}

// Only explicit searches traverse cursors. Keep results in this view until refresh.
export async function filterCatalog(
  read: (cursor?: string) => Promise<{ items: Row[]; nextCursor?: string }>,
  current: () => boolean,
  query: string,
  state: string,
) {
  const items: Row[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    if (!current()) return;
    for (const row of page.items)
      if (matchesCatalog(row, query, state)) items.push(row);
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor)) throw new Error('Repeated catalog cursor');
      seen.add(cursor);
    }
  } while (cursor);
  return { items, total: items.length, nextCursor: undefined };
}
