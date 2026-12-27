import {
  createRouter,
  createWebHistory,
  type RouteRecordRaw,
} from 'vue-router';
import LoginView from './views/LoginView.vue';
import AdminLayout from './layouts/AdminLayout.vue';
import WorkflowUnavailableView from './views/WorkflowUnavailableView.vue';
import OverviewView from './views/OverviewView.vue';
import { bindPageRecovery, page } from './admin/pageRecovery';
import './admin/management.css';
import './admin/org-module.css';

const DesktopView = page(() => import('./views/DesktopView.vue'));
const AboutView = page(() => import('./views/AboutView.vue'));
const EntriesView = page(() => import('./views/security/EntriesView.vue'));
const EgressView = page(() => import('./views/security/EgressView.vue'));
const CredentialsView = page(() => import('./views/CredentialsView.vue'));
const DevicesView = page(() => import('./views/DevicesView.vue'));
const ServiceStatusView = page(
  () => import('./views/ops/ServiceStatusView.vue'),
);
const BackupsView = page(() => import('./views/ops/BackupsView.vue'));
const AuditView = page(() => import('./views/AuditView.vue'));
const MembersView = page(() => import('./views/MembersView.vue'));
const GroupsView = page(() => import('./views/GroupsView.vue'));
const InvitationsView = page(() => import('./views/InvitationsView.vue'));
const RolesView = page(() => import('./views/RolesView.vue'));
const ResourceCenterView = page(
  () => import('./views/resources/ResourceCenterView.vue'),
);
const ResourceDetailView = page(
  () => import('./views/resources/ResourceDetailView.vue'),
);
const ResourceReviewWorkbenchView = page(
  () => import('./views/resources/ResourceReviewWorkbenchView.vue'),
);
const IdentityProvidersView = page(
  () => import('./views/IdentityProvidersView.vue'),
);
const SettingsView = page(() => import('./views/SettingsView.vue'));
const RelayView = page(() => import('./views/models/RelayView.vue'));
const ModelsManageView = page(
  () => import('./views/models/ModelsManageView.vue'),
);
const PoolDetailView = page(() => import('./views/models/PoolDetailView.vue'));
const KeysView = page(() => import('./views/models/KeysView.vue'));
const UsageView = page(() => import('./views/models/UsageView.vue'));
const AlertsView = page(() => import('./views/ops/AlertsView.vue'));
const NotificationsView = page(
  () => import('./views/ops/NotificationsView.vue'),
);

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
          component: page(
            () => import('./views/resources/ResourceTaxonomyView.vue'),
          ),
        },
        {
          path: 'resources/install-requests',
          component: page(
            () => import('./views/resources/InstallRequestsView.vue'),
          ),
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
          component: page(() => import('./views/AgentsView.vue')),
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

bindPageRecovery(router);
