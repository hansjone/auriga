import DesktopView from './views/DesktopView.vue';
import AboutView from './views/AboutView.vue';
import EntriesView from './views/security/EntriesView.vue';
import EgressView from './views/security/EgressView.vue';
import CredentialsView from './views/CredentialsView.vue';
import DevicesView from './views/DevicesView.vue';
import UpgradesView from './views/ops/UpgradesView.vue';
import BackupsView from './views/ops/BackupsView.vue';
import LifecycleView from './views/ops/LifecycleView.vue';
import {
  createRouter,
  createWebHistory,
  type RouteRecordRaw,
} from 'vue-router';
import AuditView from './views/AuditView.vue';
import LoginView from './views/LoginView.vue';
import AdminLayout from './layouts/AdminLayout.vue';
import MembersView from './views/MembersView.vue';
import NodesView from './views/NodesView.vue';
import InstancesView from './views/InstancesView.vue';
import GroupsView from './views/GroupsView.vue';
import InvitationsView from './views/InvitationsView.vue';
import QuotasView from './views/QuotasView.vue';
import RolesView from './views/RolesView.vue';
import ResourceCenterView from './views/resources/ResourceCenterView.vue';
import ResourceDetailView from './views/resources/ResourceDetailView.vue';
import ResourceReviewWorkbenchView from './views/resources/ResourceReviewWorkbenchView.vue';

import IdentityProvidersView from './views/IdentityProvidersView.vue';
import SettingsView from './views/SettingsView.vue';
import WorkflowUnavailableView from './views/WorkflowUnavailableView.vue';
import OverviewView from './views/OverviewView.vue';
import RelayView from './views/models/RelayView.vue';
import ModelsManageView from './views/models/ModelsManageView.vue';
import ProvidersView from './views/models/ProvidersView.vue';
import PoolDetailView from './views/models/PoolDetailView.vue';
import KeysView from './views/models/KeysView.vue';
import UsageView from './views/models/UsageView.vue';
import { navigation } from './admin/navigation';
import { adminApi } from './admin/api';
import { hasCloudAgents, isApiError } from '@auriga/shared';

import AlertsView from './views/ops/AlertsView.vue';
import NotificationsView from './views/ops/NotificationsView.vue';

const legacyRuntime = () => (hasCloudAgents() ? '/runtime/agents' : true);

const existing = new Set([
  '/runtime/agents',
  '/ops/desktop',
  '/security/entries',
  '/security/egress',
  '/security/credentials',
  '/runtime/devices',
  '/runtime/headquarters',
  '/runtime/maintenance',
  '/ops/upgrades',
  '/ops/backups',
  '/ops/lifecycle',
  '/audit',
  '/ops/alerts',
  '/ops/notifications',
  '/overview',
  '/models/providers',
  '/settings',
  '/resources',
  '/resources/plugins',
  '/resources/skills',
  '/resources/taxonomy',
  '/members',
  '/nodes',
  '/instances',
  '/groups',
  '/invitations',
  '/quotas',
  '/roles',
  '/providers',
  '/models/relay',
  '/models/manage',
  '/models/usage',
  '/models/keys',
]);
const unavailable = [
  ...new Set(
    navigation.flatMap((item) => [
      item.path,
      ...item.children.map((child) => child[0]),
    ]),
  ),
].filter((path) => !existing.has(path));

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: LoginView, meta: { public: true } },
    {
      path: '/',
      component: AdminLayout,
      children: [
        { path: 'about', component: AboutView },
        { path: '', redirect: '/overview' },
        { path: 'security/credentials', component: CredentialsView },
        { path: 'overview', component: OverviewView },
        { path: 'security/entries', component: EntriesView },
        { path: 'security/egress', component: EgressView },
        { path: 'ops/upgrades', component: UpgradesView },
        { path: 'ops/desktop', component: DesktopView },
        { path: 'ops/backups', component: BackupsView },
        {
          path: 'ops/lifecycle',
          component: LifecycleView,
          beforeEnter: legacyRuntime,
        },
        { path: 'audit', component: AuditView },
        { path: 'ops/alerts', component: AlertsView },
        { path: 'ops/notifications', component: NotificationsView },
        { path: 'resources', redirect: '/resources/plugins' },
        {
          path: 'resources/taxonomy',
          component: () => import('./views/resources/ResourceTaxonomyView.vue'),
        },
        // Old phase-first links (`/resources/review?kind=skill`) keep working.
        ...(['review', 'published', 'distribution'] as const).map(
          (phase): RouteRecordRaw => ({
            path: 'resources/' + phase,
            redirect: (to) =>
              `/resources/${to.query.kind === 'skill' ? 'skills' : 'plugins'}/${phase}`,
          }),
        ),
        {
          path: 'resources/:kind(plugins|skills)/packages/:packageId',
          component: ResourceDetailView,
          props: (to) => ({
            kind: to.params.kind === 'skills' ? 'skill' : 'plugin',
            packageId: String(to.params.packageId),
          }),
        },
        {
          path: 'resources/:kind(plugins|skills)/reviews/:reviewId',
          component: ResourceReviewWorkbenchView,
          props: (to) => ({
            kind: to.params.kind === 'skills' ? 'skill' : 'plugin',
            reviewId: String(to.params.reviewId),
          }),
        },
        {
          path: 'resources/:kind(plugins|skills)/:phase(review|published|distribution)?',
          component: ResourceCenterView,
          props: (to) => ({
            kind: to.params.kind === 'skills' ? 'skill' : 'plugin',
            phase: to.params.phase || 'directory',
          }),
        },
        { path: 'members', component: MembersView },
        {
          path: 'members/:memberId',
          beforeEnter: () => (hasCloudAgents() ? '/members' : true),
          component: () => import('./views/members/MemberMigrationDetail.vue'),
          props: true,
        },
        {
          path: 'instances/migration',
          redirect: (to) => ({
            path: '/runtime/maintenance',
            query: { ...to.query, panel: 'migration' },
          }),
        },
        { path: 'runtime/devices', component: DevicesView },
        {
          path: 'runtime/agents',
          component: () => import('./views/AgentsView.vue'),
          beforeEnter: () => (hasCloudAgents() ? true : '/overview'),
        },
        {
          path: 'runtime/headquarters',
          component: () => import('./views/HeadquartersView.vue'),
          beforeEnter: async (to) => {
            if (hasCloudAgents()) return '/runtime/agents';
            try {
              await adminApi.headquartersAccess();
              return true;
            } catch (error) {
              if (isApiError(error) && error.status === 401)
                return { path: '/login', query: { returnTo: to.fullPath } };
              return '/overview';
            }
          },
        },
        {
          path: 'runtime/maintenance',
          beforeEnter: legacyRuntime,
          component: () => import('./views/MaintenanceView.vue'),
        },
        { path: 'nodes', component: NodesView, beforeEnter: legacyRuntime },
        {
          path: 'instances',
          component: InstancesView,
          beforeEnter: legacyRuntime,
        },
        { path: 'groups', component: GroupsView },
        { path: 'invitations', component: InvitationsView },
        { path: 'quotas', component: QuotasView },
        { path: 'roles', component: RolesView },
        { path: 'providers', component: IdentityProvidersView },
        { path: 'settings', component: SettingsView },
        { path: 'models/relay', component: RelayView },
        { path: 'models/manage', component: ModelsManageView },
        {
          path: 'models/providers',
          redirect: { path: '/models/manage', query: { panel: 'providers' } },
        },
        {
          path: 'models/pools/:poolId',
          component: PoolDetailView,
          props: true,
        },
        {
          path: 'models/pools',
          redirect: { path: '/models/manage', query: { panel: 'pools' } },
        },
        { path: 'models/keys', component: KeysView },
        { path: 'models/usage', component: UsageView },
        // Keep for tests that mount ProvidersView directly without the shell.
        { path: 'models/providers-legacy', component: ProvidersView },
        {
          path: 'models/:pathMatch(.*)*',
          component: WorkflowUnavailableView,
        },
        ...unavailable.map((path) => ({
          path: path.slice(1),
          component: WorkflowUnavailableView,
        })),
      ],
    },
  ],
});
