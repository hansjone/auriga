import DesktopView from './views/DesktopView.vue';
import AboutView from './views/AboutView.vue';
import EntriesView from './views/security/EntriesView.vue';
import EgressView from './views/security/EgressView.vue';
import CredentialsView from './views/CredentialsView.vue';
import DevicesView from './views/DevicesView.vue';
import ServiceStatusView from './views/ops/ServiceStatusView.vue';
import BackupsView from './views/ops/BackupsView.vue';
import {
  createRouter,
  createWebHistory,
  type RouteRecordRaw,
} from 'vue-router';
import AuditView from './views/AuditView.vue';
import LoginView from './views/LoginView.vue';
import AdminLayout from './layouts/AdminLayout.vue';
import MembersView from './views/MembersView.vue';
import GroupsView from './views/GroupsView.vue';
import InvitationsView from './views/InvitationsView.vue';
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
import PoolDetailView from './views/models/PoolDetailView.vue';
import KeysView from './views/models/KeysView.vue';
import UsageView from './views/models/UsageView.vue';

import AlertsView from './views/ops/AlertsView.vue';
import NotificationsView from './views/ops/NotificationsView.vue';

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
        { path: 'ops/inventory', component: ServiceStatusView },
        { path: 'ops/desktop', component: DesktopView },
        { path: 'ops/backups', component: BackupsView },
        { path: 'audit', component: AuditView },
        { path: 'ops/alerts', component: AlertsView },
        { path: 'ops/notifications', component: NotificationsView },
        { path: 'resources', redirect: '/resources/plugins' },
        {
          path: 'resources/tools',
          redirect: () => ({ path: '/resources/plugins', query: {}, hash: '' }),
        },
        {
          path: 'resources/taxonomy',
          component: () => import('./views/resources/ResourceTaxonomyView.vue'),
        },
        {
          path: 'resources/install-requests',
          component: () => import('./views/resources/InstallRequestsView.vue'),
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
          redirect: () => ({ path: '/members', query: {}, hash: '' }),
        },
        { path: 'runtime/devices', component: DevicesView },
        {
          path: 'runtime/agents',
          component: () => import('./views/AgentsView.vue'),
        },
        { path: 'groups', component: GroupsView },
        { path: 'invitations', component: InvitationsView },
        { path: 'roles', component: RolesView },
        { path: 'providers', component: IdentityProvidersView },
        { path: 'settings', component: SettingsView },
        { path: 'models/relay', component: RelayView },
        { path: 'models/manage', component: ModelsManageView },
        {
          path: 'models/providers',
          alias: 'models/providers-legacy',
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
        {
          path: ':pathMatch(.*)*',
          component: WorkflowUnavailableView,
          meta: { missing: true },
        },
      ],
    },
  ],
});
