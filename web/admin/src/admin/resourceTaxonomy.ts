import { apiClient } from '../api';
import { catalogKey } from './resourceCatalogApi';

export type TaxTerm = { id: string; zh: string; en: string };
export type Category = TaxTerm & {
  icon: string;
  sort: number;
  enabled: boolean;
};
export type StandardTag = TaxTerm & { aliases: string[] };
export type TaxPackage = {
  id: string;
  name: string;
  kind: 'plugin' | 'skill';
  categoryIds: string[];
  localizedTags: { en: string[]; 'zh-CN': string[] };
};
export type Taxonomy = {
  revision: number;
  categories: Category[];
  tags: StandardTag[];
  packages: TaxPackage[];
};
type Draft<T> = Omit<T, 'id'> & { id?: string };
export type TaxChange =
  | ({ action: 'saveCategory' } & Draft<Category>)
  | ({ action: 'saveTag' } & Draft<StandardTag>)
  | { action: 'mergeCategory' | 'mergeTag'; id: string; targetId: string }
  | { action: 'assign'; packageIds: string[]; categoryIds: string[] };

const url = '/api/resource/v1/admin/catalog/taxonomy';
export const taxonomyApi = {
  read: () => apiClient.get<Taxonomy>(url, { cache: 'no-store' }),
  change: (body: TaxChange, revision: number) => {
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new Error('revision');
    return apiClient.post<Taxonomy>(url, body, {
      headers: {
        'If-Match': '"' + revision + '"',
        'Idempotency-Key': catalogKey(),
      },
    });
  },
};
export function termLabel(term: TaxTerm, locale: string) {
  return locale.startsWith('zh') ? term.zh : term.en;
}
export const tagKey = (value: string) => value.trim().toLowerCase();
export const tagNames = (tag: StandardTag) => [tag.zh, tag.en, ...tag.aliases];
export const rawTags = (pkg: TaxPackage) => [
  ...new Set([...pkg.localizedTags['zh-CN'], ...pkg.localizedTags.en]),
];
export function indexTerms(snapshot: Taxonomy) {
  const byName = new Map<string, StandardTag>();
  const usage = new Map<string, number>();
  const counts = new Map<string, { plugin: number; skill: number }>();
  const unknown = new Map<string, string>();
  for (const tag of snapshot.tags)
    for (const name of tagNames(tag)) byName.set(tagKey(name), tag);
  const entries = snapshot.packages.map((pkg) => {
    for (const id of pkg.categoryIds) {
      const bucket = counts.get(id) ?? { plugin: 0, skill: 0 };
      bucket[pkg.kind]++;
      counts.set(id, bucket);
    }
    const terms = new Set<StandardTag>();
    const unmapped: string[] = [];
    for (const name of rawTags(pkg)) {
      const key = tagKey(name);
      const term = byName.get(key);
      if (term) terms.add(term);
      else if (key) {
        unmapped.push(name);
        unknown.set(key, name);
      }
    }
    for (const term of terms) usage.set(term.id, (usage.get(term.id) ?? 0) + 1);
    const search = [
      pkg.name,
      ...unmapped,
      ...Array.from(terms).flatMap(tagNames),
    ]
      .map(tagKey)
      .join('\n');
    return { pkg, unmapped, search, terms: Array.from(terms) };
  });
  return {
    entries,
    usage,
    counts,
    unknown: Array.from(unknown.values()),
    byName,
  };
}
