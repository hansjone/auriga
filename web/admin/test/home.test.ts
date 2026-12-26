import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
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
            ...['members', 'runtime/devices', 'providers'].map((path) => ({
              path,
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
