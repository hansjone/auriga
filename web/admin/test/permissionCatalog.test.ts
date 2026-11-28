import { describe, expect, it } from 'vitest';
import {
  domainLabel,
  groupPermissions,
  permissionDomain,
  PERMISSION_DOMAIN_LABELS,
} from '../src/admin/permissionCatalog';
import type { Permission } from '../src/admin/rolesApi';

const item = (
  key: string,
  service = '',
  description: Permission['description'] = { en: '', zh: '' },
): Permission => ({
  key,
  service,
  description,
  sensitive: false,
});

describe('permissionCatalog display helpers', () => {
  it('prefers key prefix over localized service for domain identity', () => {
    expect(permissionDomain(item('audit.events.read', '审计'))).toBe('audit');
    expect(permissionDomain(item('org.members.read', '组织'))).toBe('org');
  });

  it('maps known domains for zh and en without changing raw keys', () => {
    expect(domainLabel('org', 'zh-CN')).toBe('成员与组织');
    expect(domainLabel('ai', 'en')).toBe(PERMISSION_DOMAIN_LABELS.ai.en);
    expect(domainLabel('unknown.domain', 'zh-CN')).toBe('unknown.domain');
  });

  it('keeps unknown domains visible when grouping', () => {
    const groups = groupPermissions([
      item('custom.thing.read', 'custom'),
      item('org.members.read', 'org', {
        en: 'View members',
        zh: '查看成员',
      }),
    ]);
    expect(groups.map((group) => group.domain)).toEqual(['custom', 'org']);
  });
});
