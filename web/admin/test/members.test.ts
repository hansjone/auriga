import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import {
  createAurigaI18n,
  disableAurigaMock,
  enableAurigaMock,
  resetMockState,
  setMockSession,
} from '@auriga/shared';
import MembersView from '../src/views/MembersView.vue';
import { adminApi } from '../src/admin/api';
import { devicesApi } from '../src/admin/devicesApi';

beforeEach(async () => {
  resetMockState();
  await enableAurigaMock();
  setMockSession('admin');
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['org.members.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
});

afterEach(() => {
  disableAurigaMock();
  vi.restoreAllMocks();
});

describe('MembersView', () => {
  it('does not mount personal placement controls in the cloud agent deployment', async () => {
    const marker = document.createElement('meta');
    marker.name = 'auriga-cloud-agents';
    marker.content = '1';
    document.head.append(marker);
    const wrapper = mount(MembersView, {
      attachTo: document.body,
      global: {
        plugins: [createAurigaI18n('zh-CN'), ElementPlus],
        stubs: {
          MemberPlacement: true,
          RouterLink: { template: '<a><slot /></a>', props: ['to'] },
        },
      },
    });
    try {
      await flushPromises();
      await wrapper.get('.org-link-btn').trigger('click');
      await flushPromises();
      expect(document.body.textContent).not.toContain('运行模式');
      expect(document.body.querySelector('member-placement-stub')).toBeNull();
    } finally {
      wrapper.unmount();
      marker.remove();
    }
  });
  it('lists members from mock and filters', async () => {
    const wrapper = mount(MembersView, {
      global: {
        plugins: [createAurigaI18n('zh-CN'), ElementPlus],
        stubs: { RouterLink: { template: '<a><slot /></a>', props: ['to'] } },
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain('Alice');
    await wrapper.find('input').setValue('bob');
    await new Promise((r) => setTimeout(r, 300));
    await flushPromises();
    expect(wrapper.text()).toContain('Bob');
    expect(wrapper.text()).not.toContain('Alice');
    wrapper.unmount();
  });

  it('loads and displays active terminal versions in member detail when permitted', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['org.members.read', 'iam.network.manage'],
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    vi.spyOn(adminApi, 'member').mockResolvedValue({
      id: 'member-1',
      displayName: 'Alice',
      email: 'alice@example.com',
      memberType: 'member',
      status: 'active',
      roleKeys: ['member'],
      groupIds: [],
      createdAt: '2026-10-01T00:00:00Z',
    } as Awaited<ReturnType<typeof adminApi.member>>);
    const listDevices = vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [
        {
          id: 'dev-1',
          accountId: 'member-1',
          name: 'Alice-PC',
          status: 'active',
          online: 'online',
          platform: 'win32/x64',
          clientVersion: '0.2.5',
          endpointType: 'field',
        },
        {
          id: 'dev-2',
          accountId: 'member-1',
          name: 'Revoked-PC',
          status: 'revoked',
          online: 'offline',
          clientVersion: '0.0.1',
          endpointType: 'field',
        },
        {
          id: 'dev-other',
          accountId: 'member-other',
          name: 'Other-PC',
          status: 'active',
          online: 'online',
          clientVersion: '0.2.5',
          endpointType: 'field',
        },
      ] as Awaited<ReturnType<typeof devicesApi.list>>['items'],
    });
    const wrapper = mount(MembersView, {
      attachTo: document.body,
      global: {
        plugins: [createAurigaI18n('zh-CN'), ElementPlus],
        stubs: { RouterLink: { template: '<a><slot /></a>', props: ['to'] } },
      },
    });
    await flushPromises();
    await wrapper.find('.org-link-btn').trigger('click');
    await flushPromises();
    expect(listDevices).toHaveBeenCalledWith(
      expect.any(String),
      undefined,
      true,
    );
    const terminals = document.body.querySelector(
      '[data-test="member-terminals"]',
    );
    expect(terminals?.textContent).toContain('Alice-PC');
    expect(terminals?.textContent).toContain('0.2.5');
    expect(terminals?.textContent).not.toContain('Revoked-PC');
    expect(terminals?.textContent).not.toContain('Other-PC');
    wrapper.unmount();
  });

  it('does not query member devices without iam.network.manage permission', async () => {
    vi.spyOn(adminApi, 'member').mockResolvedValue({
      id: 'member-1',
      displayName: 'Alice',
      email: 'alice@example.com',
      memberType: 'member',
      status: 'active',
      roleKeys: ['member'],
      groupIds: [],
      createdAt: '2026-10-01T00:00:00Z',
    } as Awaited<ReturnType<typeof adminApi.member>>);
    const listDevices = vi.spyOn(devicesApi, 'list');
    const wrapper = mount(MembersView, {
      attachTo: document.body,
      global: {
        plugins: [createAurigaI18n('zh-CN'), ElementPlus],
        stubs: { RouterLink: { template: '<a><slot /></a>', props: ['to'] } },
      },
    });
    await flushPromises();
    await wrapper.find('.org-link-btn').trigger('click');
    await flushPromises();
    expect(listDevices).not.toHaveBeenCalled();
    expect(
      document.body.querySelector('[data-test="member-terminals"]'),
    ).toBeNull();
    wrapper.unmount();
  });

  it('shows graceful error when loading member terminals fails', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['org.members.read', 'iam.network.manage'],
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    vi.spyOn(adminApi, 'member').mockResolvedValue({
      id: 'member-1',
      displayName: 'Alice',
      email: 'alice@example.com',
      memberType: 'member',
      status: 'active',
      roleKeys: ['member'],
      groupIds: [],
      createdAt: '2026-10-01T00:00:00Z',
    } as Awaited<ReturnType<typeof adminApi.member>>);
    vi.spyOn(devicesApi, 'list').mockRejectedValue(new Error('network error'));
    const wrapper = mount(MembersView, {
      attachTo: document.body,
      global: {
        plugins: [createAurigaI18n('zh-CN'), ElementPlus],
        stubs: { RouterLink: { template: '<a><slot /></a>', props: ['to'] } },
      },
    });
    await flushPromises();
    await wrapper.find('.org-link-btn').trigger('click');
    await flushPromises();
    const terminals = document.body.querySelector(
      '[data-test="member-terminals"]',
    );
    expect(terminals?.textContent).toContain('暂时无法读取该成员的终端信息');
    wrapper.unmount();
  });
});
