import type { components } from './generated/resource';
import { pickResourceText } from './locale';

export type PluginMarket = NonNullable<
  components['schemas']['UnifiedPackage']['market']
>;

export function marketTitle(
  pack: {
    name: string;
    market?: PluginMarket | null;
    latestVersion?: { displayName?: unknown };
  },
  locale?: string,
) {
  return (
    pickResourceText(pack.market?.displayName, locale) ||
    pickResourceText(pack.latestVersion?.displayName, locale) ||
    pack.name
  );
}

export function marketSummary(
  pack: {
    market?: PluginMarket | null;
    latestVersion?: { description?: unknown };
  },
  locale?: string,
  legacy?: string,
) {
  return (
    pickResourceText(pack.market?.description, locale) ||
    pickResourceText(pack.latestVersion?.description, locale) ||
    legacy ||
    ''
  );
}

export type StarResult = Pick<PluginMarket, 'starred' | 'starCount'>;
export type MarketSort =
  | ''
  | 'publishedAt'
  | 'installationCount'
  | 'downloadCount'
  | 'starCount'
  | 'name';

export type MarketCategory = {
  id: string;
  zh: string;
  en: string;
  icon: string;
};
export type CategoryOption = MarketCategory & { count: number };

function isCategory(value: unknown): value is MarketCategory {
  const item = value as Partial<MarketCategory> | null;
  return (
    typeof item?.id === 'string' &&
    /^[a-z0-9-]{1,64}$/.test(item.id) &&
    typeof item.zh === 'string' &&
    !!item.zh.trim() &&
    typeof item.en === 'string' &&
    !!item.en.trim() &&
    typeof item.icon === 'string'
  );
}

export function readCategoryOptions(
  value: unknown,
): CategoryOption[] | undefined {
  if (!Array.isArray(value) || !value.length) return;
  if (
    !value.every(
      (item: CategoryOption) =>
        isCategory(item) && Number.isSafeInteger(item.count) && item.count >= 0,
    ) ||
    new Set(value.map((item) => item.id)).size !== value.length
  )
    throw new Error('invalid');
  return value;
}

export function marketCategories(pack: object): MarketCategory[] {
  return 'categories' in pack && Array.isArray(pack.categories)
    ? pack.categories.filter(isCategory).slice(0, 2)
    : [];
}

export function categoryLabel(item: MarketCategory, locale: string) {
  return locale.toLowerCase().startsWith('zh') ? item.zh : item.en;
}

export function categoryCounts(packages: MarketPackage[]): CategoryOption[] {
  const options = new Map<
    string,
    CategoryOption & { downloads: number; stars: number }
  >();
  for (const pack of packages) {
    for (const category of marketCategories(pack)) {
      const found = options.get(category.id) ?? {
        ...category,
        count: 0,
        downloads: 0,
        stars: 0,
      };
      found.count++;
      found.downloads += pack.market?.downloadCount ?? 0;
      found.stars += pack.market?.starCount ?? 0;
      options.set(category.id, found);
    }
  }
  return [...options.values()].sort(
    (a, b) =>
      b.downloads - a.downloads ||
      b.stars - a.stars ||
      a.id.localeCompare(b.id),
  );
}

interface MarketPackage {
  id: string;
  name: string;
  market?: PluginMarket | null;
  tagAliases?: string[];
  localizedTags?: components['schemas']['BilingualTags'];
}

export function validateStar(value: unknown): StarResult {
  const result = value as StarResult | null;
  if (
    typeof result?.starred !== 'boolean' ||
    !Number.isSafeInteger(result.starCount) ||
    result.starCount < 0
  )
    throw new Error('invalid');
  return { starred: result.starred, starCount: result.starCount };
}

export class PluginPaginationError extends Error {
  constructor() {
    super('Invalid plugin catalog pagination');
  }
}

export async function allPluginPackages<T extends { id: string }>(
  read: (cursor?: string) => Promise<{ packages: T[]; cursor?: string }>,
) {
  const packages: T[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const next = await read(cursor);
    for (const pack of next.packages) {
      if (typeof pack.id !== 'string' || !pack.id || seenIds.has(pack.id))
        throw new PluginPaginationError();
      seenIds.add(pack.id);
      packages.push(pack);
    }
    cursor = next.cursor;
    if (cursor) {
      if (seenCursors.has(cursor) || seenCursors.size >= 999)
        throw new PluginPaginationError();
      seenCursors.add(cursor);
    }
  } while (cursor);
  return { packages, cursor: undefined };
}

export const marketAuthor = (market: PluginMarket) =>
  market.authorName?.trim() || undefined;
export const marketDepartment = (market: PluginMarket) =>
  market.authorDepartment?.trim() || undefined;
export const marketDate = (market: PluginMarket) => {
  const timestamp = Date.parse(market.publishedAt ?? '');
  return Number.isFinite(timestamp) ? timestamp : undefined;
};

export function marketTags(pack: MarketPackage, locale: string) {
  return (
    pack.localizedTags?.[
      locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
    ] ??
    pack.market?.tags ??
    []
  );
}

export function marketOptions(
  packages: MarketPackage[],
  locale: string,
  category = '',
) {
  const authors = new Map<string, string | undefined>();
  const departments = new Set<string>();
  const tags = new Set<string>();
  for (const pack of packages) {
    const { market } = pack;
    if (!market) continue;
    const author = marketAuthor(market);
    if (author || !authors.has(market.authorId))
      authors.set(market.authorId, author);
    const department = marketDepartment(market);
    if (department) departments.add(department);
    if (
      !category ||
      marketCategories(pack).some((item) => item.id === category)
    )
      marketTags(pack, locale).forEach((tag) => tags.add(tag));
  }
  const alphabetic = (a: string, b: string) => a.localeCompare(b, locale);
  return {
    authors: [...authors].sort(([, a], [, b]) => alphabetic(a ?? '', b ?? '')),
    departments: [...departments].sort(alphabetic),
    tags: [...tags].sort(alphabetic),
  };
}

export function filterPlugins<T extends MarketPackage>(
  packages: T[],
  filters: {
    search: string;
    author: string;
    department: string;
    tag: string;
    category?: string;
    locale?: string;
    sort: MarketSort;
  },
  legacyDescription: (pack: T) => string | undefined = () => undefined,
) {
  const hasMarket = packages.some((pack) => pack.market);
  const { author, department, tag, sort } = hasMarket
    ? filters
    : { author: '', department: '', tag: '', sort: '' as const };
  const query = filters.search.trim().toLowerCase();
  const result = packages.filter((pack) => {
    const market = pack.market;
    const description = market?.description;
    const displayName = market?.displayName;
    const tags = pack.localizedTags
      ? [...pack.localizedTags.en, ...pack.localizedTags['zh-CN']]
      : (market?.tags ?? []);
    return (
      (!query ||
        [
          pack.name,
          pickResourceText(displayName, 'en'),
          pickResourceText(displayName, 'zh-CN'),
          pickResourceText(description, 'en', legacyDescription(pack)),
          pickResourceText(description, 'zh-CN'),
          ...tags,
          ...(pack.tagAliases ?? []),
          market ? marketAuthor(market) : undefined,
          market ? marketDepartment(market) : undefined,
        ].some((text) => text?.toLowerCase().includes(query))) &&
      (!filters.category ||
        marketCategories(pack).some((item) => item.id === filters.category)) &&
      (!author || market?.authorId === author) &&
      (!department || (market && marketDepartment(market) === department)) &&
      (!tag ||
        (filters.locale ? marketTags(pack, filters.locale) : tags).includes(
          tag,
        ))
    );
  });
  if (!hasMarket) return result;
  if (!sort)
    return result.sort(
      (a, b) =>
        (b.market?.downloadCount ?? 0) - (a.market?.downloadCount ?? 0) ||
        (b.market?.starCount ?? 0) - (a.market?.starCount ?? 0) ||
        b.id.localeCompare(a.id),
    );
  if (sort === 'name')
    return result.sort((a, b) => a.name.localeCompare(b.name));
  const score = (pack: T) =>
    !pack.market
      ? -Infinity
      : sort === 'publishedAt'
        ? (marketDate(pack.market) ?? -Infinity)
        : (pack.market[sort] ?? 0);
  return result.sort((a, b) => {
    const left = score(a);
    const right = score(b);
    return left === right ? 0 : right < left ? -1 : 1;
  });
}
