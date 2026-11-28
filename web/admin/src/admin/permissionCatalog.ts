import type { Permission } from './rolesApi';

/** Display-only domain labels. Unknown domains stay visible under their raw key. */
export const PERMISSION_DOMAIN_LABELS: Record<
  string,
  { zh: string; en: string }
> = {
  ai: { zh: '模型与用量', en: 'Models & usage' },
  audit: { zh: '审计日志', en: 'Audit log' },
  auriga: { zh: 'Auriga 接入', en: 'Auriga access' },
  collab: { zh: '协作通信', en: 'Collaboration' },
  iam: { zh: '身份与访问', en: 'Identity & access' },
  ops: { zh: '平台运维', en: 'Platform operations' },
  org: { zh: '成员与组织', en: 'Members & organization' },
  resource: { zh: '资源治理', en: 'Resource governance' },
  workspace: { zh: '工作区与运行', en: 'Workspace & runtime' },
  relay: { zh: '模型与中继', en: 'Model relay' },
  system: { zh: '系统', en: 'System' },
  other: { zh: '其他', en: 'Other' },
};

/** Prefer key prefix so UI domains stay stable even if API `service` is localized. */
export function permissionDomain(item: Permission): string {
  const fromKey = item.key.split('.').filter(Boolean)[0];
  if (fromKey) return fromKey;
  return item.service || 'other';
}

export function domainLabel(
  domain: string,
  locale: string,
  known: Record<string, { zh: string; en: string }> = PERMISSION_DOMAIN_LABELS,
): string {
  const entry = known[domain];
  if (!entry) return domain;
  return locale.startsWith('zh') ? entry.zh : entry.en;
}

export function localizedPermissionText(
  value: Permission['description'] | undefined,
  locale: string,
): string {
  if (!value) return '';
  return locale.startsWith('zh')
    ? value.zh || value['zh-CN'] || value.en || ''
    : value[locale] || value.en || '';
}

export type PermissionGroup = {
  domain: string;
  items: Permission[];
};

/** Group permissions by domain; unknown domains are kept (never dropped). */
export function groupPermissions(
  items: Permission[],
  query = '',
): PermissionGroup[] {
  const q = query.trim().toLowerCase();
  const filtered = !q
    ? items
    : items.filter((item) => {
        const description = `${item.description?.zh || ''} ${item.description?.en || ''} ${item.description?.['zh-CN'] || ''}`;
        return (
          item.key.toLowerCase().includes(q) ||
          description.toLowerCase().includes(q) ||
          permissionDomain(item).toLowerCase().includes(q)
        );
      });
  const groups = new Map<string, Permission[]>();
  for (const item of filtered) {
    const domain = permissionDomain(item);
    const list = groups.get(domain) || [];
    list.push(item);
    groups.set(domain, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, groupItems]) => ({
      domain,
      items: groupItems.sort((a, b) => a.key.localeCompare(b.key)),
    }));
}

/** Keys present on a role but missing from the live catalog. */
export function orphanPermissions(
  keys: string[],
  catalog: Permission[],
): Permission[] {
  const known = new Set(catalog.map((item) => item.key));
  return keys
    .filter((key) => !known.has(key))
    .map((key) => ({
      key,
      service: key.split('.')[0] || 'other',
      description: { en: '', zh: '' },
      sensitive: false,
    }));
}

export function canTogglePermission(
  key: string,
  selected: string[],
  held: readonly string[],
): boolean {
  if (selected.includes(key)) return true;
  return held.includes(key);
}
