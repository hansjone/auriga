import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import AdminLayout from '../src/layouts/AdminLayout.vue';

beforeEach(async () => {
  resetMockState();
  await enableAurigaMock();
  setMockSession('admin');
});

afterEach(() => {
  disableAurigaMock();
});

describe('AdminLayout', () => {
  it('renders sidebar navigation', async () => {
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
