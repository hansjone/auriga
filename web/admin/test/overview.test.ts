import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createAurigaI18n, type Member } from '@auriga/shared';
import OverviewView from '../src/views/OverviewView.vue';
import { adminApi } from '../src/admin/api';
import { orgApi } from '../src/api';
import { router } from '../src/router';
import { relayApi } from '../src/admin/relayApi';
import { installApi } from '../src/admin/resourceInstallApi';
import { devicesApi } from '../src/admin/devicesApi';
import { resourceCatalogApi } from '../src/admin/resourceCatalogApi';
import { orgAdminApi } from '../src/admin/orgApi';
import { auditApi } from '../src/admin/auditApi';
import { aiUsageApi } from '../src/admin/aiUsageApi';
import AuditView from '../src/views/AuditView.vue';
import AlertsView from '../src/views/ops/AlertsView.vue';
import NotificationsView from '../src/views/ops/NotificationsView.vue';
import ServiceStatusView from '../src/views/ops/ServiceStatusView.vue';
import BackupsView from '../src/views/ops/BackupsView.vue';

afterEach(() => vi.restoreAllMocks());

function stubDashboardApis() {
  vi.spyOn(relayApi, 'providers').mockResolvedValue({ items: [] });
  vi.spyOn(relayApi, 'pools').mockResolvedValue({ items: [] });
  vi.spyOn(relayApi, 'keys').mockResolvedValue({ items: [] });
  vi.spyOn(installApi, 'list').mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'packages').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'published').mockResolvedValue({ items: [] });
  vi.spyOn(resourceCatalogApi, 'reviews').mockResolvedValue({ items: [] });
  vi.spyOn(orgAdminApi, 'invitations').mockResolvedValue({ items: [] });
  vi.spyOn(aiUsageApi, 'page').mockResolvedValue({ items: [] });
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: [
      'org.members.read',
      'ai.providers.read',
      'audit.events.read',
      'org.invitations.read',
      'iam.network.manage',
      'resource.packages.read',
      'resource.versions.review',
      'resource.versions.publish',
      'resource.distributions.manage',
    ],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(auditApi, 'list').mockResolvedValue({ items: [] });
}

describe('overview snapshots', () => {
  it('does not load old runtime controls even without a projection marker', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    try {
      await flushPromises();
      expect(wrapper.find('[data-summary="instances"]').exists()).toBe(false);
      expect(wrapper.text()).not.toMatch(/运行节点|成员实例|总部 Agent/);
      expect(wrapper.text()).toContain('消息网络');
      expect(devicesApi.list).toHaveBeenCalledWith('', '', true);
      expect(wrapper.text()).not.toContain('托管工具');
    } finally {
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
      router.resolve('/ops/inventory').matched.at(-1)?.components?.default,
    ).toBe(ServiceStatusView);
    expect(
      router.resolve('/ops/backups').matched.at(-1)?.components?.default,
    ).toBe(BackupsView);
  });

  it('reads every page and leaves independent failures unknown', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers')
      .mockResolvedValueOnce({ items: [], nextCursor: 'next' })
      .mockResolvedValue({ items: [] });
    vi.mocked(relayApi.providers).mockRejectedValue(new Error('offline'));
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
    expect(wrapper.get('[data-summary="models"]').text()).toContain(
      '暂时无法获取数据',
    );
    expect(wrapper.get('[data-summary="models"]').text()).not.toContain(
      '0 模型池',
    );
    expect(relayApi.keys).not.toHaveBeenCalled();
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
    vi.mocked(relayApi.providers).mockRejectedValue(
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
    expect(
      wrapper.get('[data-summary="members"] .metric-card__value').text(),
    ).toBe('2');
    expect(wrapper.get('[data-summary="models"]').text()).toContain(
      '当前账户无此权限',
    );
    expect(
      wrapper.find('[data-summary="models"] .metric-card__value').exists(),
    ).toBe(false);
    wrapper.unmount();
  });

  it('separates queues by kind and state and links to the matching filters', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    vi.mocked(devicesApi.list).mockResolvedValue({
      items: [
        { status: 'revoked' },
        { endpointType: 'system' },
        { endpointType: 'client' },
        { endpointType: 'client', cloudWorkspace: 'main' },
        { endpointType: 'client', cloudWorkspace: 'member' },
      ] as Awaited<ReturnType<typeof devicesApi.list>>['items'],
    });
    vi.mocked(installApi.list).mockResolvedValue({ items: [], total: 32 });
    vi.mocked(resourceCatalogApi.published).mockImplementation(
      async (cursor, kind) => {
        const states = cursor
          ? ['approved', 'withdrawn']
          : ['published', 'deprecated'];
        return {
          items: states.map((state) => ({ kind, state })) as Awaited<
            ReturnType<typeof resourceCatalogApi.published>
          >['items'],
          nextCursor: cursor ? undefined : 'more',
        };
      },
    );
    vi.mocked(resourceCatalogApi.reviews).mockImplementation(
      async (_, kind) => ({
        items: ['pending_review', 'approved'].map((state) => ({
          version: { kind, state },
        })) as Awaited<ReturnType<typeof resourceCatalogApi.reviews>>['items'],
      }),
    );
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    expect(wrapper.get('a[to="/runtime/devices"]').text()).toMatch(
      /现场终端 1.*系统 DSH 1|系统 DSH 1.*现场终端 1/,
    );
    expect(
      wrapper.get('a[to="/runtime/devices"] .overview-row__value').text(),
    ).toBe('5');
    const network = wrapper.get('a[to="/runtime/devices"]').text();
    expect(network).toContain('云端主进程 1');
    expect(network).toContain('云端成员工作区 1');
    expect(network).toContain('其他客户端 1');
    expect(
      wrapper.get('a[to="/resources/install-requests?status=pending"]').text(),
    ).toContain('32');
    expect(
      wrapper
        .get('a[to="/resources/skills/review?state=pending_review"]')
        .text(),
    ).toContain('待审核技能1');
    expect(
      wrapper.get('a[to="/resources/plugins/published?state=approved"]').text(),
    ).toContain('待发布插件1');
    expect(wrapper.get('a[to="/resources/plugins"]').text()).toContain(
      '已发布 1',
    );
    expect(wrapper.get('[data-summary="invitations"]').attributes('to')).toBe(
      '/invitations?status=active',
    );
    expect(wrapper.text()).not.toContain('待处理邀请');
    wrapper.unmount();
  });

  it('keeps readable work when a single queue fails and skips inaccessible sources', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    vi.mocked(adminApi.membership).mockResolvedValue({
      permissions: [
        'resource.versions.publish',
        'resource.distributions.manage',
      ],
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    vi.mocked(resourceCatalogApi.published).mockRejectedValueOnce(
      new Error('offline'),
    );
    vi.mocked(installApi.list).mockResolvedValue({ items: [], total: 4 });
    const wrapper = mount(OverviewView, {
      global: {
        plugins: [createAurigaI18n('zh-CN')],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    expect(resourceCatalogApi.reviews).not.toHaveBeenCalled();
    expect(orgApi.listMembers).not.toHaveBeenCalled();
    expect(relayApi.providers).not.toHaveBeenCalled();
    expect(relayApi.pools).not.toHaveBeenCalled();
    expect(wrapper.find('[data-summary]').exists()).toBe(false);
    expect(orgAdminApi.invitations).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('待审批安装申请4');
    expect(
      wrapper.get('a[to="/resources/plugins/published?state=approved"]').text(),
    ).toContain('暂时无法获取数据');
    expect(wrapper.text()).not.toContain('当前没有需要处理的事项');
    wrapper.unmount();
  });
  it('does not claim all todos done when todo sources fail', async () => {
    stubDashboardApis();
    vi.spyOn(orgApi, 'listMembers').mockResolvedValue({ items: [] });
    vi.spyOn(resourceCatalogApi, 'reviews').mockRejectedValue(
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
