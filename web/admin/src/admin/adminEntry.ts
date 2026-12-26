import { computed, inject, type InjectionKey, type Ref } from 'vue';
import type { adminApi } from './api';
import { manageAgentsPermission, navigation } from './navigation';

type Membership = Awaited<ReturnType<typeof adminApi.membership>>;
export const refreshAccessKey: InjectionKey<() => Promise<Membership>> =
  Symbol('refreshAdminAccess');
export type Entry = (path: string) => string | undefined;
export const adminEntryKey: InjectionKey<Readonly<Ref<Entry>>> =
  Symbol('adminEntry');

// Visibility only. Each page and command still rechecks access with the service.
const required: Record<string, readonly string[]> = {
  '/overview': [],
  '/about': [],
  '/members': ['org.members.read'],
  '/invitations': ['org.invitations.read'],
  '/groups': ['org.groups.read'],
  '/roles': ['org.roles.read'],
  '/runtime/agents': [manageAgentsPermission],
  '/runtime/devices': ['iam.network.manage'],
  '/models/relay': ['ai.providers.read'],
  '/models/manage': ['ai.providers.read'],
  '/models/keys': ['ai.providers.read'],
  '/models/usage': ['ai.usage.admin'],
  '/providers': ['iam.providers.read'],
  '/security/credentials': ['iam.credentials.read'],
  '/security/entries': ['org.policies.read'],
  '/security/egress': ['org.policies.read'],
  '/ops/alerts': ['ops.alerts.read'],
  '/ops/inventory': ['ops.inventory.read'],
  '/ops/desktop': ['resource.versions.publish'],
  '/ops/backups': ['ops.backups.read'],
  '/ops/notifications': ['ops.notifications.read'],
  '/settings': ['org.tenant.write', 'org.policies.read'],
  '/audit': ['audit.events.read'],
  '/resources/taxonomy': [
    'resource.versions.review',
    'resource.versions.publish',
  ],
  '/resources/install-requests': ['resource.distributions.manage'],
};
export const resourcePhases = [
  ['', 'resource.packages.read'],
  ['/review', 'resource.versions.review'],
  ['/published', 'resource.versions.publish'],
  ['/distribution', 'resource.distributions.manage'],
] as const;

export function resolveEntry(membership?: Membership): Entry {
  const permissions = new Set(membership?.permissions);
  const member = membership?.member;
  return (path) => {
    if (
      path === '/ops/inventory' &&
      !(
        member?.memberType === 'member' &&
        member.status === 'active' &&
        member.roleKeys?.includes('owner')
      )
    )
      return;
    if (path === '/resources/plugins' || path === '/resources/skills') {
      const first = resourcePhases.find(([, key]) => permissions.has(key));
      return first ? path + first[0] : undefined;
    }
    const phase = path.match(
      /^\/resources\/(?:plugins|skills)(\/(?:review|published|distribution))$/,
    )?.[1];
    if (phase)
      return resourcePhases.some(
        ([suffix, key]) => suffix === phase && permissions.has(key),
      )
        ? path
        : undefined;
    const keys = required[path];
    if (keys && (!keys.length || keys.some((k) => permissions.has(k))))
      return path;
  };
}
export function useEntry() {
  return inject(
    adminEntryKey,
    computed<Entry>(() => (path) => path),
  );
}
export function useModuleTabs(key: string) {
  const entry = useEntry();
  const tabs = navigation.find((item) => item.key === key)?.children ?? [];
  return computed(() => tabs.filter(([path]) => entry.value(path)));
}
