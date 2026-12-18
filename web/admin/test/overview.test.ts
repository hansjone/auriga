import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createAurigaI18n, type Member } from '@auriga/shared';
import OverviewView from '../src/views/OverviewView.vue';
import { adminApi } from '../src/admin/api';
import { orgApi } from '../src/api';
import { router } from '../src/router';
import { relayApi } from '../src/admin/relayApi';
import { devicesApi } from '../src/admin/devicesApi';
import { resourceCatalogApi } from '../src/admin/resourceCatalogApi';
import { orgAdminApi } from '../src/admin/orgApi';
import { auditApi } from '../src/admin/auditApi';
import { aiUsageApi } from '../src/admin/aiUsageApi';
import AuditView from '../src/views/AuditView.vue';
import AlertsView from '../src/views/ops/AlertsView.vue';
import NotificationsView from '../src/views/ops/NotificationsView.vue';
import UpgradesView from '../src/views/ops/UpgradesView.vue';
import BackupsView from '../src/views/ops/BackupsView.vue';
import LifecycleView from '../src/views/ops/LifecycleView.vue';

afterEach(() => vi.restoreAllMocks());

function stubDashboardApis() {
  vi.spyOn(relayApi, 'providers').mockResolvedValue({ items: [] });
  vi.spyOn(relayApi, 'pools').mockResolvedValue({ items: [] });
  vi.spyOn(relayApi, 'keys').mockResolvedValue({ items: [] });
  vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'packages').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'published').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'reviews').mockResolvedValue({ items: [] });
  vi.spyOn(orgAdminApi, 'invitations').mockResolvedValue({ items: [] });
  vi.spyOn(aiUsageApi, 'page').mockResolvedValue({ items: [] });
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['audit.events.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(auditApi, 'list').mockResolvedValue({ items: [] });
}

describe('overview snapshots', () => {
  it('skips legacy runtime requests and links when independent agents are enabled', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    const nodes = vi.spyOn(adminApi, 'nodes');
    const instances = vi.spyOn(adminApi, 'instances');
    const marker = document.createElement('meta');
    marker.name = 'auriga-cloud-agents';
    marker.content = '1';
    document.head.append(marker);
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    try {
      await flushPromises();
      expect(nodes).not.toHaveBeenCalled();
      expect(instances).not.toHaveBeenCalled();
      expect(wrapper.text()).not.toMatch(/运行节点|成员实例|总部 Agent/);
      expect(wrapper.text()).toContain('现场终端');
    } finally {
      marker.remove();
      wrapper.unmount();
    }
  });
  it('makes overview the default and connects operations and audit pages', () => {
    expect(
      router
        .getRoutes()
        .some((route) => route.path === '/' && route.redirect === '/overview'),
    ).toBe(true);
    expect(
      router.resolve('/overview').matched.at(-1)?.components?.default,
    ).toBe(OverviewView);
    expect(
      router.resolve('/ops/alerts').matched.at(-1)?.components?.default,
    ).toBe(AlertsView);
    expect(
      router.resolve('/ops/notifications').matched.at(-1)?.components?.default,
    ).toBe(NotificationsView);
    expect(router.resolve('/audit').matched.at(-1)?.components?.default).toBe(
      AuditView,
    );
    expect(
      router.resolve('/ops/upgrades').matched.at(-1)?.components?.default,
    ).toBe(UpgradesView);
    expect(
      router.resolve('/ops/backups').matched.at(-1)?.components?.default,
    ).toBe(BackupsView);
    expect(
      router.resolve('/ops/lifecycle').matched.at(-1)?.components?.default,
    ).toBe(LifecycleView);
  });

  it('reads every page and leaves independent failures unknown', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers')
      .mockResolvedValueOnce({ items: [], nextCursor: 'next' })
      .mockResolvedValue({ items: [] });
    vi.spyOn(adminApi, 'nodes').mockRejectedValue(new Error('offline'));
    vi.spyOn(adminApi, 'instances').mockResolvedValue({ items: [] });
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    expect(orgApi.listMembers).toHaveBeenLastCalledWith({
      cursor: 'next',
      limit: 100,
    });
    expect(wrapper.get('[data-summary="nodes"]').text()).toContain(
      '暂时无法获取数据',
    );
    expect(wrapper.get('[data-summary="members"]').text()).toContain('0');
    expect(wrapper.get('[data-summary="members"]').text()).not.toContain(
      '暂无数据',
    );
    expect(wrapper.find('[data-summary="usage"]').exists()).toBe(false);
    expect(wrapper.find('a[href="/ai/ui/"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('最近更新');
    expect(wrapper.text()).toContain('待处理事项');
    wrapper.unmount();
  });

  it('counts later member pages and does not turn permission errors into zero', async () => {
    stubDashboardApis();
    const member: Member = {
      id: 'member',
      displayName: 'Alice',
      memberType: 'member',
      status: 'active',
      groupIds: [],
      roleKeys: [],
      createdAt: '2026-10-27T00:00:00Z',
    };
    vi.spyOn(orgApi, 'listMembers')
      .mockResolvedValueOnce({ items: [member], nextCursor: 'next' })
      .mockResolvedValue({ items: [member] });
    vi.spyOn(adminApi, 'nodes').mockRejectedValue(
      new ApiError({
        status: 403,
        code: 'common.forbidden',
        title: 'Forbidden',
      }),
    );
    vi.spyOn(adminApi, 'instances').mockResolvedValue({ items: [] });
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    expect(
      wrapper.get('[data-summary="members"] .metric-card__value').text(),
    ).toBe('2');
    expect(wrapper.get('[data-summary="nodes"]').text()).toContain(
      '当前账户无此权限',
    );
    expect(
      wrapper.find('[data-summary="nodes"] .metric-card__value').exists(),
    ).toBe(false);
    wrapper.unmount();
  });

  it('does not claim all todos done when todo sources fail', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    vi.spyOn(adminApi, 'nodes').mockResolvedValue({ items: [] });
    vi.spyOn(adminApi, 'instances').mockResolvedValue({ items: [] });
    vi.spyOn(resourceCatalogApi, 'packages').mockRejectedValue(
      new ApiError({
        status: 403,
        code: 'common.forbidden',
        title: 'Forbidden',
      }),
    );
    vi.spyOn(orgAdminApi, 'invitations').mockRejectedValue(
      new ApiError({
        status: 403,
        code: 'common.forbidden',
        title: 'Forbidden',
      }),
    );
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    expect(wrapper.text()).not.toContain('当前没有需要处理的事项');
    expect(wrapper.text()).toMatch(/无此权限|暂时不可用/);
    wrapper.unmount();
  });
});
