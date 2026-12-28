import { resolvePage } from './resolvePage';
import { describe, it, expect, vi } from 'vitest';
import { devicesApi } from '../src/admin/devicesApi';
import { apiClient } from '../src/api';
import AlertsView from '../src/views/ops/AlertsView.vue';
import NotificationsView from '../src/views/ops/NotificationsView.vue';
import DevicesView from '../src/views/DevicesView.vue';
import ServiceStatusView from '../src/views/ops/ServiceStatusView.vue';
import BackupsView from '../src/views/ops/BackupsView.vue';

describe('merged administration routes', () => {
  it('resolves devices and both operations pages to their implemented views', async () => {
    for (const [path, view] of [
      ['/runtime/devices', DevicesView],
      ['/ops/alerts', AlertsView],
      ['/ops/notifications', NotificationsView],
      ['/ops/inventory', ServiceStatusView],
      ['/ops/backups', BackupsView],
    ] as const) {
      expect(await resolvePage(path)).toBe(view);
    }
  });
});
describe('devices API', () => {
  it('preserves the acknowledged revocation when read-back is temporarily unavailable', async () => {
    const previous = {
      id: 'device',
      status: 'active',
      online: 'online',
    } as Awaited<ReturnType<typeof devicesApi.get>>;
    vi.spyOn(apiClient, 'delete').mockResolvedValue({
      credentialRevoked: true,
      disconnectStatus: 'pending',
    });
    vi.spyOn(apiClient, 'get').mockRejectedValue(
      new ApiError({
        status: 503,
        code: 'common.unavailable',
        title: 'Unavailable',
      }),
    );
    expect(await devicesApi.revoke('device', previous)).toMatchObject({
      status: 'revoked',
      online: 'unknown',
      disconnectStatus: 'pending',
    });
    vi.restoreAllMocks();
  });
  it('requires an offline read-back after credential revocation', async () => {
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      id: 'device',
      status: 'revoked',
      online: 'unknown',
    });
    expect((await devicesApi.revoke('device')).disconnectStatus).toBe(
      'pending',
    );
    vi.restoreAllMocks();
  });
  it('does not report success when read-back still shows active access', async () => {
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      id: 'device',
      status: 'active',
    });
    await expect(devicesApi.revoke('device')).rejects.toThrow(
      'Revocation not confirmed',
    );
    vi.restoreAllMocks();
  });
  it('does not mistake an inactive credential for successful address retirement', async () => {
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      ...device,
      status: 'revoked',
      systemAddress: 'aur1:1.12.0',
    });
    await expect(devicesApi.revoke('device')).rejects.toThrow(
      'Revocation not confirmed',
    );
    vi.restoreAllMocks();
  });
  it('requires the same node after retirement, even when the old login was already revoked', async () => {
    const prior = {
      ...device,
      status: 'revoked' as const,
      networkNode: '18',
      systemAddress: 'aur1:1.12.0',
    };
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    const get = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValue({ ...device, status: 'revoked' });
    await expect(devicesApi.revoke(device.id, prior)).rejects.toMatchObject({
      status: 409,
    });
    get.mockResolvedValue({
      ...prior,
      systemAddress: undefined,
      online: 'offline',
    });
    await expect(devicesApi.revoke(device.id, prior)).resolves.toMatchObject({
      networkNode: '18',
      status: 'revoked',
    });
    vi.restoreAllMocks();
  });
  it('requires read-back for address retirement after an acknowledged delete', async () => {
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('unavailable'));
    await expect(
      devicesApi.revoke(device.id, {
        ...device,
        networkNode: '18',
        systemAddress: 'aur1:1.12.0',
      }),
    ).rejects.toThrow('unavailable');
    vi.restoreAllMocks();
  });
  it('encodes filters and reads back after revoke', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({
      id: 'device',
      status: 'revoked',
      online: 'offline',
    });
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined);
    await devicesApi.list('member /', 'unknown');
    expect(get).toHaveBeenCalledWith(
      '/api/iam/v1/admin/devices?member=member+%2F&online=unknown',
      { cache: 'no-store' },
    );
    await devicesApi.revoke('device');
    expect(del).toHaveBeenCalledWith('/api/iam/v1/admin/devices/device');
    expect(get).toHaveBeenLastCalledWith('/api/iam/v1/admin/devices/device', {
      cache: 'no-store',
    });
    vi.restoreAllMocks();
  });
});

import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { afterEach } from 'vitest';
import ElementPlus from 'element-plus';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import { adminApi } from '../src/admin/api';
let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});
const device = {
  id: 'device',
  accountId: 'member',
  memberName: 'Alice',
  name: 'Desktop',
  status: 'active' as const,
  online: 'unknown' as const,
  accessMode: 'native_tx' as const,
};
import {
  createMemoryHistory,
  createRouter,
  routeLocationKey,
} from 'vue-router';
import { ref } from 'vue';
import { agentAccessKey } from '../src/admin/navigation';
function page(mainDevice?: string, agentAccess = false) {
  wrapper = mount(DevicesView, {
    attachTo: document.body,
    global: {
      plugins: [ElementPlus, createAurigaI18n()],
      provide: {
        [agentAccessKey as symbol]: ref(agentAccess),
        [routeLocationKey as symbol]: { query: { mainDevice } },
      },
      stubs: {
        RouterLink: { template: '<a><slot /></a>', props: ['to'] },
      },
    },
  });
  return wrapper;
}
const networkTeam = {
  permissions: ['iam.network.manage'],
  tenant: {
    id: '00000000-0000-4000-8000-000000000031',
    displayName: '松柏测试团队',
  },
  member: { id: '00000000-0000-4000-8000-000000000032' },
};
const realmReply = {
  tenant: networkTeam.tenant.id,
  realm: '18446744073709551615',
};
function realmButton(label: string) {
  const el = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  );
  if (!el) throw new Error('Missing button ' + label);
  return el;
}
async function startRealmPage() {
  const membership = vi
    .spyOn(adminApi, 'membership')
    .mockResolvedValue(networkTeam as never);
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue(realmReply);
  vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [] });
  const view = page();
  await flushPromises();
  return { membership, post, view };
}
async function openNetworkId() {
  realmButton('网络编号').click();
  await flushPromises();
}

describe('message network installation identifiers', () => {
  it('copies the two installation fields separately without rounding the network ID', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      await startRealmPage();
      await openNetworkId();
      realmButton('确认获取').click();
      await flushPromises();
      realmButton('复制租户 ID').click();
      realmButton('复制网络编号').click();
      expect(writeText.mock.calls).toEqual([
        [realmReply.tenant],
        [realmReply.realm],
      ]);
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
  it('ignores a late response from an earlier dialog and keeps the new team confirmation separate', async () => {
    const { post } = await startRealmPage();
    let finish!: () => void;
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(realmReply);
        }),
    );
    await openNetworkId();
    realmButton('确认获取').click();
    await flushPromises();
    expect(realmButton('确认获取').disabled).toBe(true);
    realmButton('关闭').click();
    await flushPromises();
    await openNetworkId();
    finish();
    await flushPromises();
    expect(document.body.textContent).not.toContain(realmReply.realm);
    expect(realmButton('确认获取').disabled).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('does not allocate on empty, refresh, open or cancel. Confirms once per explicit request', async () => {
    const { post } = await startRealmPage();
    realmButton('刷新').click();
    await flushPromises();
    await openNetworkId();
    expect(document.body.textContent).toContain(networkTeam.tenant.displayName);
    expect(document.body.textContent).toContain('首次获取');
    realmButton('取消').click();
    await flushPromises();
    expect(post).not.toHaveBeenCalled();
    for (let i = 1; i <= 2; i++) {
      await openNetworkId();
      const send = realmButton('确认获取');
      send.click();
      send.click();
      await flushPromises();
      expect(post).toHaveBeenCalledTimes(i);
      expect(post).toHaveBeenCalledWith('/api/iam/v1/admin/network/realm');
      const shown = Array.from(
        document.querySelectorAll('.admin-copyable-id code'),
      ).map((x) => x.textContent);
      expect(shown).toEqual([realmReply.tenant, realmReply.realm]);
      expect(document.body.textContent).toContain('在线状态');
      realmButton('完成').click();
      await flushPromises();
      expect(document.body.textContent).not.toContain(realmReply.realm);
    }
  });
  it('hides preparation without network management permission', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      ...networkTeam,
      permissions: [],
    } as never);
    const post = vi.spyOn(apiClient, 'post');
    page();
    await flushPromises();
    expect(document.body.textContent).not.toContain('网络编号');
    expect(post).not.toHaveBeenCalled();
  });
  it.each([
    { permissions: [] },
    {
      tenant: {
        ...networkTeam.tenant,
        id: '00000000-0000-4000-8000-000000000033',
      },
    },
    { member: { id: '00000000-0000-4000-8000-000000000034' } },
  ])(
    'rechecks permission and scope immediately before preparing %j',
    async (change) => {
      const { membership, post } = await startRealmPage();
      await openNetworkId();
      membership.mockResolvedValueOnce({ ...networkTeam, ...change } as never);
      realmButton('确认获取').click();
      await flushPromises();
      expect(post).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alert"]')).toBeTruthy();
      expect(document.body.textContent).not.toContain('确认获取');
    },
  );
  it('does not post if the page closes during the confirmation check', async () => {
    const { membership, post, view } = await startRealmPage();
    await openNetworkId();
    let resume!: () => void;
    membership.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = () => resolve(networkTeam as never);
        }),
    );
    realmButton('确认获取').click();
    await flushPromises();
    view.unmount();
    wrapper = undefined;
    resume();
    await flushPromises();
    expect(post).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    { ...realmReply, tenant: '00000000-0000-4000-8000-000000000035' },
    ...[1, '0', '01', '18446744073709551616', '1.2', '1e3'].map((realm) => ({
      ...realmReply,
      realm,
    })),
  ])('never presents unusable identifiers %j', async (reply) => {
    const { post } = await startRealmPage();
    post.mockResolvedValueOnce(reply);
    await openNetworkId();
    realmButton('确认获取').click();
    await flushPromises();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      '未能核对',
    );
    expect(document.querySelector('.admin-copyable-id')).toBeNull();
  });
  it('contains errors and allows confirmation of an idempotent retry after unavailability', async () => {
    const { post } = await startRealmPage();
    post.mockRejectedValueOnce(
      new ApiError({
        status: 503,
        code: 'common.unavailable',
        title: 'internal test detail',
      }),
    );
    await openNetworkId();
    realmButton('确认获取').click();
    await flushPromises();
    expect(document.body.textContent).not.toContain('internal test detail');
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
    realmButton('确认获取').click();
    await flushPromises();
    expect(post).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain(realmReply.realm);
  });
  it('does not let a rejected operation present a result or retry in the same dialog', async () => {
    const { post } = await startRealmPage();
    post.mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'common.forbidden',
        title: 'internal test detail',
      }),
    );
    await openNetworkId();
    realmButton('确认获取').click();
    await flushPromises();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      '权限',
    );
    expect(document.body.textContent).not.toContain('确认获取');
    expect(document.querySelector('.admin-copyable-id')).toBeNull();
  });
});

describe('field terminals page', () => {
  it.each(['cloud', 'missing'])(
    'scopes agent network list to %s',
    async (mainDevice) => {
      vi.spyOn(adminApi, 'membership').mockResolvedValue({
        permissions: ['iam.network.manage'],
      } as never);
      vi.spyOn(devicesApi, 'list').mockResolvedValue({
        items: [
          device,
          {
            ...device,
            id: 'cloud',
            endpointType: 'client',
            name: 'Cloud worker',
          },
        ],
      });
      const view = page(mainDevice);
      await flushPromises();
      expect(view.text()).not.toContain('Desktop');
      expect(view.text().includes('Cloud worker')).toBe(mainDevice === 'cloud');
      expect(view.text().includes('暂未确认工作区类型')).toBe(
        mainDevice === 'cloud',
      );
      expect(view.text()).not.toContain('仅显示所选 Agent 的主进程');
      expect(view.text().includes('未找到主进程')).toBe(
        mainDevice === 'missing',
      );
    },
  );
  it('reads back a 503 revocation, updates the drawer and permits retrying disconnect', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [device] });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(device);
    const view = page();
    await flushPromises();
    await view
      .findAll('button')
      .find((button) => button.text() === '详情')!
      .trigger('click');
    await flushPromises();
    vi.spyOn(apiClient, 'delete').mockRejectedValue(
      new ApiError({
        status: 503,
        code: 'common.unavailable',
        title: 'Unavailable',
      }),
    );
    vi.mocked(devicesApi.get).mockResolvedValue({
      ...device,
      status: 'revoked',
      online: 'online',
    });
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === '撤销接入')!
      .click();
    await flushPromises();
    (
      document.querySelector(
        '[data-testid="confirm-action"]',
      ) as HTMLButtonElement
    ).click();
    await flushPromises();
    expect(document.body.textContent).toContain('凭据已撤销，断开连接未确认');
    expect(document.body.textContent).not.toContain('已读回：终端接入已撤销');
    expect(
      Array.from(document.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === '重试断开',
      ),
    ).toBe(true);
    vi.mocked(apiClient.delete).mockResolvedValue(undefined);
    vi.mocked(devicesApi.get).mockResolvedValue({
      ...device,
      status: 'revoked',
      online: 'offline',
    });
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === '重试断开')!
      .click();
    await flushPromises();
    (
      document.querySelector(
        '[data-testid="confirm-action"]',
      ) as HTMLButtonElement
    ).click();
    await flushPromises();
    expect(
      document.querySelector('.el-drawer [role=status]')?.textContent,
    ).toContain('已读回：终端接入已撤销');
  });
  it('renders authoritative heartbeat and reports monitoring outages as unknown', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    const onlineDevice = {
      ...device,
      online: 'online' as const,
      lastHeartbeatAt: '2026-11-11T12:00:00Z',
    };
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [onlineDevice],
    });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(onlineDevice);
    const view = page();
    await flushPromises();
    expect(view.text()).toContain('在线');
    await view
      .findAll('button')
      .find((button) => button.text().trim() === '详情')!
      .trigger('click');
    await flushPromises();
    expect(view.find('time[datetime="2026-11-11T12:00:00Z"]').exists()).toBe(
      true,
    );
    vi.mocked(devicesApi.list).mockResolvedValue({ items: [device] });
    await view
      .findAll('button')
      .find((button) => button.text().includes('刷新'))!
      .trigger('click');
    await flushPromises();
    expect(view.text()).toContain('状态未知');
    expect(view.find('time[datetime="2026-11-11T12:00:00Z"]').exists()).toBe(
      false,
    );
  });
  it('rejects missing permissions before listing', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: [],
    } as never);
    const list = vi.spyOn(devicesApi, 'list');
    const view = page();
    await flushPromises();
    expect(view.text()).toContain('没有此操作所需权限');
    expect(list).not.toHaveBeenCalled();
  });
  it('shows online members first and copies the full system address without opening details', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    const systemAddress = 'aur1:1a.ffffffffffffffff.0';
    const connected = { ...device, online: 'online' as const, systemAddress };
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [{ ...device, id: 'other', memberName: 'Bob' }, connected],
    });
    const get = vi.spyOn(devicesApi, 'get').mockResolvedValue(connected);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      const view = page();
      await flushPromises();
      const rows = view.findAll('.el-table__row');
      expect(rows[0]!.text()).toContain('Alice');
      expect(rows[0]!.text()).toContain(systemAddress);
      expect(rows[1]!.text()).not.toContain('aur1:');
      await rows[0]!.find('.admin-copyable-id__btn').trigger('click');
      expect(writeText).toHaveBeenCalledWith(systemAddress);
      expect(get).not.toHaveBeenCalled();
      await rows[0]!.trigger('click');
      await flushPromises();
      expect(view.find('.device-address').text()).toContain(systemAddress);
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
  it('keeps two installations for one owner distinct and confirms only the retained address', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    const retained = {
      ...device,
      status: 'revoked' as const,
      online: 'offline' as const,
      systemAddress: 'aur1:1.12.0',
    };
    const other = {
      ...device,
      id: 'second',
      online: 'online' as const,
      systemAddress: 'aur1:1.13.0',
    };
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [retained, other],
    });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(retained);
    const revoke = vi
      .spyOn(devicesApi, 'revoke')
      .mockResolvedValue({ ...retained, systemAddress: undefined });
    const view = page();
    await flushPromises();
    const rows = view.findAll('.el-table__row');
    expect(rows[0]!.text()).toContain(other.systemAddress);
    expect(rows[1]!.text()).toContain('地址保留');
    await rows[1]!.trigger('click');
    await flushPromises();
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === '撤销接入并注销地址')!
      .click();
    await flushPromises();
    expect(document.body.textContent).toContain('永久注销 aur1:1.12.0');
    expect(revoke).not.toHaveBeenCalled();
    document
      .querySelector<HTMLButtonElement>('[data-testid="confirm-action"]')!
      .click();
    await flushPromises();
    expect(revoke).toHaveBeenCalledWith(retained.id, retained);
    expect(view.text()).toContain(other.systemAddress);
    expect(view.text()).not.toContain(retained.systemAddress);
  });
  it('drops endpoint rows when the detail read loses authorization', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    const list = vi
      .spyOn(devicesApi, 'list')
      .mockResolvedValue({ items: [device] });
    vi.spyOn(devicesApi, 'get').mockRejectedValue(
      new ApiError({ status: 403, code: 'common.forbidden', title: 'Denied' }),
    );
    const revoke = vi.spyOn(devicesApi, 'revoke');
    const view = page();
    await flushPromises();
    await view.get('.el-table__row').trigger('click');
    await flushPromises();
    expect(view.find('.el-table__row').exists()).toBe(false);
    expect(view.text()).toContain('common.forbidden');
    expect(view.text()).not.toContain('Alice');
    expect(list).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
  });
  it('refreshes device code details and presence from inside the drawer', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    const active = {
      ...device,
      accessMode: 'manual' as const,
      online: 'online' as const,
    };
    const offline = { ...active, online: 'offline' as const };
    vi.spyOn(devicesApi, 'list')
      .mockResolvedValueOnce({ items: [active] })
      .mockResolvedValue({ items: [offline] });
    const get = vi
      .spyOn(devicesApi, 'get')
      .mockResolvedValueOnce(active)
      .mockResolvedValue(offline);
    const view = page();
    await flushPromises();
    await view.get('.el-table__row').trigger('click');
    await flushPromises();
    const drawer = () => document.querySelector('.el-drawer')!;
    expect(drawer().textContent).toContain('设备码授权');
    const refresh = Array.from(drawer().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刷新',
    )!;
    refresh.click();
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(2);
    expect(drawer().textContent).toContain('离线');
    expect(view.get('.el-table__row').text()).toContain('离线');
  });
  it('shows real rows and honest unavailable telemetry', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [device] });
    const view = page();
    await flushPromises();
    expect(view.text()).toContain('Desktop');
    expect(view.text()).toContain('Alice');
    expect(view.text()).toContain('系统未上报');
  });
  it.each([
    ['win-x64', 'Windows x64'],
    ['linux-x64', 'Linux x64'],
    ['windows/amd64', 'Windows x64'],
    ['linux/arm64', 'linux/arm64'],
  ])('shows %s consistently in the row and drawer', async (platform, label) => {
    const terminal = { ...device, platform };
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [terminal] });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(terminal);
    const view = page();
    await flushPromises();
    const row = view.get('.el-table__row');
    expect(row.text()).toContain(label);
    await row.trigger('click');
    await flushPromises();
    expect(document.querySelector('.el-drawer')?.textContent).toContain(label);
  });
  it('keeps online presence separate from missing platform telemetry', async () => {
    const active = { ...device, online: 'online' as const, platform: '  ' };
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [active] });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(active);
    const view = page();
    await flushPromises();
    const row = view.get('.el-table__row');
    expect(row.text()).toContain('在线');
    expect(row.text()).toContain('系统未上报');
    await row.trigger('click');
    await flushPromises();
    expect(document.body.textContent).not.toContain('尚未接入');
    expect(document.querySelector('.el-drawer')?.textContent).toContain(
      '系统未上报',
    );
  });
  it.each([
    ['offline', 'confirmed', false],
    ['offline', 'pending', true],
    ['unknown', 'pending', true],
    ['online', 'confirmed', true],
  ] as const)(
    '撤销后按连接状态 %s 和断开结果 %s 显示重试',
    async (online, disconnectStatus, show) => {
      vi.spyOn(adminApi, 'membership').mockResolvedValue({
        permissions: ['iam.network.manage'],
      } as never);
      const revoked = {
        ...device,
        status: 'revoked' as const,
        online,
        disconnectStatus,
      };
      vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [revoked] });
      vi.spyOn(devicesApi, 'get').mockResolvedValue(revoked);
      const view = page();
      await flushPromises();
      await view
        .findAll('button')
        .find((b) => b.text() === '详情')!
        .trigger('click');
      await flushPromises();
      expect(document.body.textContent?.includes('重试断开')).toBe(show);
    },
  );
  it('confirms revocation and displays the read-back result', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [device] });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(device);
    const revoke = vi
      .spyOn(devicesApi, 'revoke')
      .mockResolvedValue({ ...device, status: 'revoked', online: 'offline' });
    const view = page();
    await flushPromises();
    const details = view.findAll('button').find((b) => b.text() === '详情');
    await details!.trigger('click');
    await flushPromises();
    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '撤销接入',
    );
    button!.click();
    await flushPromises();
    expect(revoke).not.toHaveBeenCalled();
    (
      document.querySelector(
        '[data-testid="confirm-action"]',
      ) as HTMLButtonElement
    ).click();
    await flushPromises();
    expect(revoke).toHaveBeenCalledWith('device', device);
    expect(document.body.textContent).toContain('已读回：终端接入已撤销');
  });
});
describe('unified message network', () => {
  const connected = {
    ...device,
    id: 'endpoint',
    name: 'DSH',
    online: 'online' as const,
    systemAddress: 'aur1:1.22.0',
  };
  function button(label: string) {
    return Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    );
  }

  it('filters cloud workspaces independently of the non-revocable client kind', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    const client = { ...connected, endpointType: 'client' as const };
    const main = {
      ...client,
      id: 'a1',
      name: 'One',
      cloudWorkspace: 'main' as const,
    };
    const member = {
      ...client,
      id: 'a2',
      name: 'Two',
      cloudWorkspace: 'member' as const,
    };
    const other = { ...client, id: 'a3', name: 'Unclassified' };
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [main, member, other, { ...device, cloudWorkspace: 'main' }],
    });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(member);
    const view = page();
    await flushPromises();
    const groups = view
      .findAllComponents({ name: 'ElSelect' })
      .filter((c) => c.classes().includes('devices-filter-select'));
    const filter = async (value: string) => {
      await groups[0]!.vm.$emit('update:modelValue', value);
      await groups[0]!.vm.$emit('change', value);
      await flushPromises();
      return view.findAll('.el-table__row').map((r) => r.text());
    };
    expect(await filter('cloudMain')).toEqual([expect.stringContaining('One')]);
    const mainRow = view.get('.el-table__row').element;
    expect(await filter('client')).toEqual([
      expect.stringContaining('Unclassified'),
    ]);
    expect(await filter('field')).toEqual([expect.stringContaining('Desktop')]);
    expect(await filter('cloudMember')).toEqual([
      expect.stringContaining('Two'),
    ]);
    expect(view.get('.el-table__row').element).not.toBe(mainRow);
    expect(view.find('.el-table__row').text()).toContain('云端成员工作区');
    await view.find('.el-table__row').trigger('click');
    await flushPromises();
    expect(document.querySelector('.el-drawer')?.textContent).toContain(
      '云端成员工作区',
    );
    expect(button('撤销接入并注销地址')).toBeUndefined();
    expect(button('重试断开')).toBeUndefined();
    await expect(devicesApi.revoke(member.id, member)).rejects.toThrow(
      'Not a field terminal',
    );
  });

  it('confirms the main process only for a known main workspace', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [{ ...connected, endpointType: 'client', cloudWorkspace: 'main' }],
    });
    const view = page(connected.id);
    await flushPromises();
    expect(view.text()).toContain('仅显示所选 Agent 的主进程');
    expect(view.text()).not.toContain('暂未确认工作区类型');
  });

  it('does not present a confirmed member workspace as a main process', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [
        { ...connected, endpointType: 'client', cloudWorkspace: 'member' },
      ],
    });
    const view = page(connected.id);
    await flushPromises();
    expect(view.findAll('.el-table__row')).toHaveLength(0);
    expect(view.text()).toContain('未找到主进程');
  });

  it.each([
    ['main', 'offline', 'active', '打开管理界面'],
    ['member', 'offline', 'active', '从门户进入'],
    ['member', 'unknown', 'active', ''],
    ['main', 'offline', 'revoked', ''],
  ] as const)(
    'explains the right recovery for %s %s %s',
    async (cloudWorkspace, online, status, action) => {
      const row = {
        ...connected,
        endpointType: 'client' as const,
        cloudWorkspace,
        online,
        status,
      };
      vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
      vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [row] });
      vi.spyOn(devicesApi, 'get').mockResolvedValue(row);
      const view = page(undefined, true);
      await flushPromises();
      await view.find('.el-table__row').trigger('click');
      await flushPromises();
      const hint = document.querySelector('.el-drawer [data-workspace-help]');
      if (action) expect(hint?.textContent).toContain(action);
      else expect(hint).toBeNull();
      const jump = document.querySelector('.el-drawer [data-workspace-agent]');
      expect(!!jump).toBe(!!action && cloudWorkspace === 'main');
      if (jump) expect(jump.textContent).toContain('定位对应 Agent');
      if (action && cloudWorkspace === 'member') {
        expect(hint?.textContent).toContain('仍有门户访问权');
        expect(hint?.textContent).toContain('核对共享设置');
      }
    },
  );

  it('ignores a late detail after returning to a different main process', async () => {
    const a = {
      ...connected,
      id: 'first',
      name: 'First',
      endpointType: 'client' as const,
      cloudWorkspace: 'main' as const,
      online: 'offline' as const,
    };
    const b = { ...a, id: 'second', name: 'Second' };
    const local = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/runtime/devices', component: DevicesView },
        { path: '/runtime/agents', component: { template: '<div />' } },
      ],
    });
    await local.push('/runtime/devices?mainDevice=first');
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [a, b] });
    let finish!: () => void;
    const get = vi
      .spyOn(devicesApi, 'get')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(b);
          }),
      )
      .mockResolvedValue(a);
    wrapper = mount(DevicesView, {
      attachTo: document.body,
      global: {
        plugins: [local, ElementPlus, createAurigaI18n()],
        provide: { [agentAccessKey as symbol]: ref(true) },
      },
    });
    await flushPromises();
    expect(wrapper.findAll('.el-table__row')).toHaveLength(1);
    await wrapper.get('a[href="/runtime/devices"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.el-table__row')).toHaveLength(2);
    await wrapper.findAll('.el-table__row')[1]!.trigger('click');
    expect(get).toHaveBeenCalledWith('second', true);
    local.back();
    await flushPromises();
    expect(local.currentRoute.value.query.mainDevice).toBe('first');
    finish();
    await flushPromises();
    expect(document.querySelector('[data-workspace-agent]')).toBeNull();
    expect(wrapper.findAll('.el-table__row')).toHaveLength(1);
    await wrapper.get('.el-table__row').trigger('click');
    await flushPromises();
    expect(
      document.querySelector('[data-workspace-agent]')?.getAttribute('href'),
    ).toBe('/runtime/agents?mainDevice=first');
  });

  it('omits the main process link without agent access', async () => {
    const row = {
      ...connected,
      endpointType: 'client' as const,
      cloudWorkspace: 'main' as const,
      online: 'offline' as const,
      status: 'active' as const,
    };
    vi.spyOn(adminApi, 'membership').mockResolvedValue(networkTeam as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [row] });
    vi.spyOn(devicesApi, 'get').mockResolvedValue(row);
    const view = page();
    await flushPromises();
    await view.find('.el-table__row').trigger('click');
    await flushPromises();
    expect(
      document.querySelector('.el-drawer [data-workspace-help]')?.textContent,
    ).toContain('打开管理界面');
    expect(document.querySelector('[data-workspace-agent]')).toBeNull();
  });

  it('requests all network types only on opt-in reads', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({});
    await devicesApi.list('Alice', 'online', true);
    await devicesApi.get('endpoint', true);
    expect(get).toHaveBeenCalledWith(
      '/api/iam/v1/admin/devices?network=true&member=Alice&online=online',
      { cache: 'no-store' },
    );
    expect(get).toHaveBeenCalledWith(
      '/api/iam/v1/admin/devices/endpoint?network=true',
      { cache: 'no-store' },
    );
  });

  it.each(['system', 'client'] as const)(
    'does not allow terminal revocation for %s',
    async (endpointType) => {
      const endpoint = {
        ...connected,
        endpointType,
        status: 'revoked' as const,
      };
      vi.spyOn(adminApi, 'membership').mockResolvedValue({
        permissions: ['iam.network.manage'],
      } as never);
      const reads = vi.spyOn(apiClient, 'get');
      const del = vi.spyOn(apiClient, 'delete');
      vi.spyOn(devicesApi, 'list').mockResolvedValue({ items: [endpoint] });
      vi.spyOn(devicesApi, 'get').mockResolvedValue(endpoint);
      const view = page();
      await flushPromises();
      expect(view.text()).not.toContain('云端托管');
      await view.find('.el-table__row').trigger('click');
      await flushPromises();
      expect(
        reads.mock.calls.some(([url]) => url.includes('/instances/')),
      ).toBe(false);
      expect(button('撤销接入并注销地址')).toBeUndefined();
      expect(button('重试断开')).toBeUndefined();
      expect(button('重启')).toBeUndefined();
      expect(document.body.textContent).not.toContain('登录凭据已失效');
      await expect(devicesApi.revoke(endpoint.id, endpoint)).rejects.toThrow(
        'Not a field terminal',
      );
      expect(del).not.toHaveBeenCalled();
    },
  );

  it('shows a dedicated client version column with unreported fallback for field terminals', async () => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['iam.network.manage'],
    } as never);
    vi.spyOn(devicesApi, 'list').mockResolvedValue({
      items: [
        { ...device, id: 'dev-ver', clientVersion: '0.3.2', online: 'online' },
        {
          ...device,
          id: 'dev-none',
          name: '未上报终端',
          clientVersion: undefined,
          online: 'offline',
        },
      ],
    });
    const view = page();
    await flushPromises();
    const versions = view
      .findAll('[data-test="device-version"]')
      .map((el) => el.text());
    expect(versions).toContain('0.3.2');
    expect(versions).toContain('未上报');

    // 通过版本筛选器筛选未上报终端
    const versionSelect = view
      .findAllComponents({ name: 'ElSelect' })
      .filter((c) => c.classes().includes('devices-filter-select'))
      .at(-1)!;
    await versionSelect.vm.$emit('update:modelValue', '__unreported__');
    await versionSelect.vm.$emit('change', '__unreported__');
    await flushPromises();
    const filteredVersions = view
      .findAll('[data-test="device-version"]')
      .map((el) => el.text());
    expect(filteredVersions).toEqual(['未上报']);
  });
});
