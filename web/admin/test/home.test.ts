import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import { navigation } from '../src/admin/navigation';
import { createMemoryHistory, createRouter } from 'vue-router';
import ElementPlus from 'element-plus';
import {
  createAurigaI18n,
  disableAurigaMock,
  enableAurigaMock,
  resetMockState,
  setMockSession,
} from '@auriga/shared';
import { adminApi } from '../src/admin/api';
import { resolveEntry } from '../src/admin/adminEntry';
type Membership = Awaited<ReturnType<typeof adminApi.membership>>;
const access = (...permissions: string[]) => ({ permissions }) as Membership;
import OverviewView from '../src/views/OverviewView.vue';
import AdminLayout from '../src/layouts/AdminLayout.vue';

beforeEach(async () => {
  resetMockState();
  await enableAurigaMock();
  setMockSession('admin');
});

afterEach(() => {
  vi.restoreAllMocks();
  disableAurigaMock();
});

describe('AdminLayout', () => {
  it('renders sidebar navigation', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue(
      access(
        'org.members.read',
        'resource.packages.read',
        'iam.network.manage',
        'ai.providers.read',
        'iam.providers.read',
        'ops.alerts.read',
        'audit.events.read',
      ),
    );
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: { template: '<div/>' },
          children: [
            { path: '', component: { template: '<div>page</div>' } },
            { path: 'login', component: { template: '<div/>' } },
            { path: 'about', component: { template: '<div/>' } },
            ...Array.from(
              new Set(
                navigation.flatMap((item) => [
                  item.path,
                  ...item.children.map(([to]) => to),
                ]),
              ),
            ).map((to) => ({
              path: to.slice(1),
              component: { template: '<div/>' },
            })),
          ],
        },
        { path: '/login', component: { template: '<div/>' } },
      ],
    });
    await router.push('/');
    const wrapper = mount(AdminLayout, {
      global: {
        plugins: [
          createPinia(),
          router,
          createAurigaI18n('zh-CN'),
          ElementPlus,
        ],
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain('成员');
    expect(wrapper.text()).toContain('运行环境');
    expect(wrapper.text()).toContain('成员与权限');
    expect(wrapper.text()).toContain('工作台');
    expect(wrapper.text()).toContain('资源与组织');
    expect(wrapper.text()).toContain('系统管理');
    expect(wrapper.findAll('.admin-navlink')).toHaveLength(8);
    expect(wrapper.find('.admin-shell').classes()).not.toContain(
      'is-collapsed',
    );
    await wrapper.find('.admin-collapse-btn').trigger('click');
    expect(wrapper.find('.admin-shell').classes()).toContain('is-collapsed');
    await router.push('/members');
    await flushPromises();
    // Members tabs live in OrgModuleShell, not AdminLayout subnav.
    expect(wrapper.find('.admin-subnav').exists()).toBe(false);
    expect(wrapper.text()).toContain('成员与权限');
    await router.push('/runtime/devices');
    await flushPromises();
    // The runtime shell owns the Agent and message network tabs.
    expect(wrapper.text()).toContain('运行环境');
    await router.push('/providers');
    await flushPromises();
    expect(wrapper.text()).toContain('身份源');
    wrapper.unmount();
  });
});

it('picks the first permitted destination, hides empty groups, and handles retry and revocation', async () => {
  const membership = vi
    .spyOn(adminApi, 'membership')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(
      access(
        'org.roles.read',
        'ai.usage.admin',
        'ops.notifications.read',
        'resource.versions.review',
      ),
    );
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/:all(.*)*', component: { template: '<div data-mounted />' } },
    ],
  });
  await router.push('/models/keys');
  const wrapper = mount(AdminLayout, {
    global: { plugins: [router, createAurigaI18n('zh-CN'), ElementPlus] },
  });
  await flushPromises();
  const paths = () =>
    wrapper.findAll('.admin-navlink').map((link) => link.attributes('href'));
  expect(paths()).toEqual(['/overview']);
  expect(wrapper.find('[data-mounted]').exists()).toBe(false);
  await wrapper.get('[role=alert] button').trigger('click');
  await flushPromises();
  expect(paths()).toEqual([
    '/overview',
    '/resources/plugins/review',
    '/roles',
    '/models/usage',
    '/ops/notifications',
  ]);
  expect(wrapper.find('[data-mounted]').exists()).toBe(false);
  await router.push('/models/usage');
  await flushPromises();
  expect(wrapper.find('[data-mounted]').exists()).toBe(true);
  let finish!: (value: Membership) => void;
  membership.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await router.push('/resources/plugins');
  await flushPromises();
  expect(wrapper.find('[data-mounted]').exists()).toBe(false);
  finish(access('resource.packages.read'));
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/resources/plugins');
  expect(wrapper.find('[data-mounted]').exists()).toBe(true);
  membership.mockResolvedValue(access());
  await router.push('/roles');
  await flushPromises();
  expect(paths()).toEqual(['/overview']);
  expect(wrapper.find('[data-mounted]').exists()).toBe(false);
  expect(wrapper.findAll('.admin-nav-group')).toHaveLength(1);
  wrapper.unmount();
});
it('keeps owner-only inventory separate from ordinary read rights', () => {
  const member = access('ops.inventory.read');
  expect(resolveEntry(member)('/ops/inventory')).toBeUndefined();
  member.member = {
    memberType: 'member',
    status: 'active',
    roleKeys: ['owner'],
  } as Membership['member'];
  expect(resolveEntry(member)('/ops/inventory')).toBe('/ops/inventory');
  member.member.status = 'disabled';
  expect(resolveEntry(member)('/ops/inventory')).toBeUndefined();
});

it('shares one access result with the overview and removes stale links on failure', async () => {
  const membership = vi
    .spyOn(adminApi, 'membership')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(access('org.roles.read'))
    .mockResolvedValue(access());
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/overview', component: OverviewView },
      { path: '/:all(.*)*', component: { template: '<div/>' } },
    ],
  });
  await router.push('/overview');
  const wrapper = mount(AdminLayout, {
    global: { plugins: [router, createAurigaI18n('zh-CN'), ElementPlus] },
  });
  await flushPromises();
  expect(wrapper.find('.overview-page [role=alert]').exists()).toBe(true);
  expect(wrapper.find('.overview-page a').exists()).toBe(false);
  expect(membership).toHaveBeenCalledTimes(1);
  for (const visible of [true, false]) {
    await wrapper.get('.overview-head button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.admin-navlink[href="/roles"]').exists()).toBe(
      visible,
    );
  }
  expect(membership).toHaveBeenCalledTimes(3);
  wrapper.unmount();
});
