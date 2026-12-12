import type { components } from '../../../shared/src/generated/resource';
import { apiClient } from '../api';
import { catalogKey, catalogRevisionEtag } from './resourceCatalogApi';

type S = components['schemas'];
export type Category = S['CatalogManagedCategory'];
export type StandardTag = S['CatalogManagedTag'];
export type TaxPackage = S['CatalogManagedPackage'];
export type Taxonomy = S['UnifiedTaxonomy'];
export type TaxTerm = Pick<Category, 'id' | 'zh' | 'en'>;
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
    const etag = catalogRevisionEtag(revision);
    if (!etag) throw new Error('revision');
    return apiClient.post<Taxonomy>(url, body, {
      headers: {
        'If-Match': etag,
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
