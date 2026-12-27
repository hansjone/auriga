import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import ElementPlus from 'element-plus';
import { adminApi } from '../src/admin/api';
import { ApiError } from '@auriga/shared';
import { opsRuntimeApi } from '../src/admin/opsRuntimeApi';
import { staleReport } from '../src/admin/useOpsRuntime';
import BackupsView from '../src/views/ops/BackupsView.vue';
import AboutView from '../src/views/AboutView.vue';
import ServiceStatusView from '../src/views/ops/ServiceStatusView.vue';
import ActionConfirm from '../src/admin/ActionConfirm.vue';
vi.mock('../src/admin/api', () => ({
  adminApi: { membership: vi.fn() },
}));
vi.mock('../src/admin/opsRuntimeApi', () => ({
  opsRuntimeApi: {
    inventory: vi.fn(),
    backups: vi.fn(),
    plan: vi.fn(),
    trigger: vi.fn(),
    download: vi.fn(),
    remove: vi.fn(),
  },
}));
const wrappers: ReturnType<typeof mount>[] = [];
let permissions: string[];
const backupStatus = {
  plan: { enabled: false, intervalHours: 24, revision: 3, minimumSuccesses: 1 },
  items: [
    {
      id: '01900000-0000-7000-8000-000000000001',
      status: 'succeeded',
      createdAt: '2026-11-11T00:00:00Z',
      sizeBytes: 18,
      sha256: 'a'.repeat(64),
    },
  ],
  worker: { reportedAt: new Date().toISOString() },
};
function render(view: typeof BackupsView, locale = 'zh-CN') {
  const w = mount(view, {
    global: {
      plugins: [ElementPlus, createI18n({ legacy: false, locale })],
    },
  });
  wrappers.push(w);
  return w;
}
beforeEach(() => {
  permissions = [
    'ops.backups.read',
    'ops.backups.write',
    'ops.backups.download',
    'ops.inventory.read',
  ];
  vi.mocked(adminApi.membership).mockImplementation(
    async () =>
      ({
        permissions,
        member: { status: 'active', memberType: 'member', roleKeys: ['owner'] },
      }) as never,
  );
  vi.mocked(opsRuntimeApi.backups).mockResolvedValue(backupStatus);
  vi.mocked(opsRuntimeApi.inventory).mockResolvedValue({
    inventory: {
      reportedAt: '2026-11-11T00:00:00Z',
      items: [
        {
          name: 'platform',
          image: 'example.com/platform@sha256:actual',
          imageId: 'sha256:actual',
          state: 'running',
          version: '1.0',
        },
      ],
    },
  });
});
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
describe('runtime backend workflows', () => {
  const disabled = new ApiError({
    status: 503,
    title: 'Do not expose the server message',
    code: 'common.unavailable',
    params: { reason: 'ops.runtime_disabled' },
  });
  it.each(['zh-CN', 'en'])(
    '三页区分功能未启用与暂时故障，刷新后可恢复 · %s',
    async (locale) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
      vi.mocked(opsRuntimeApi.inventory)
        .mockRejectedValueOnce(disabled)
        .mockRejectedValueOnce(disabled);
      vi.mocked(opsRuntimeApi.backups).mockRejectedValueOnce(disabled);
      const service = render(ServiceStatusView, locale);
      const backup = render(BackupsView, locale);
      const about = render(AboutView, locale);
      await flushPromises();
      const text = locale === 'en' ? 'not enabled' : '尚未启用';
      for (const wrapper of [service, backup, about]) {
        expect(wrapper.text()).toContain(text);
        expect(wrapper.text()).not.toContain('common.unavailable');
        expect(wrapper.text()).not.toContain(disabled.message);
        expect(wrapper.get('details summary').text()).toBe(
          locale === 'en' ? 'Operator checklist' : '运维核对清单',
        );
        expect(wrapper.get('details').text()).toContain('Python 3.10');
        expect(wrapper.get('details').text()).toContain(
          'deploy/nas/OPS-RUNTIME.md',
        );
      }
      expect(about.get('details').text()).toContain(
        locale === 'en' ? 'Running images' : '运行镜像',
      );
      expect(backup.find('[data-testid="trigger-backup"]').exists()).toBe(
        false,
      );
      const download =
        locale === 'en' ? 'Download and retention' : '下载与保存';
      expect(backup.text()).not.toContain(download);
      expect(backup.text()).toContain(
        locale === 'en' ? 'Backup scope' : '备份范围',
      );
      expect(backup.text()).toContain(
        locale === 'en' ? 'Database recovery guide' : '数据库恢复指引',
      );
      expect(opsRuntimeApi.trigger).not.toHaveBeenCalled();
      await service.get('button').trigger('click');
      await flushPromises();
      expect(service.text()).not.toContain(text);
      expect(service.find('.ops-checklist').exists()).toBe(false);
      expect(backup.get('details').text()).toContain(
        locale === 'en' ? 'does not schedule backups' : '不会自动创建备份计划',
      );
      await backup.get('button').trigger('click');
      await flushPromises();
      expect(backup.find('.ops-checklist').exists()).toBe(false);
      expect(backup.text()).toContain(download);
      expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
      expect(opsRuntimeApi.trigger).not.toHaveBeenCalled();
      const refresh = about
        .findAll('button')
        .find(
          (b) =>
            b.text() ===
            (locale === 'en' ? 'Refresh service versions' : '重新读取服务版本'),
        );
      await refresh!.trigger('click');
      await flushPromises();
      expect(about.find('.ops-checklist').exists()).toBe(false);
      expect(about.text()).toContain('platform');
      expect(service.text()).toContain('platform');
    },
  );
  it.each([
    [403, 'common.forbidden', 'ops.runtime_disabled', '没有此操作所需权限'],
    [503, 'common.unavailable', undefined, '服务暂时不可用'],
    [503, 'other.code', 'ops.runtime_disabled', '服务暂时不可用'],
  ] as const)(
    '不误判其他响应 · %s %s',
    async (status, code, reason, expected) => {
      vi.mocked(opsRuntimeApi.backups).mockRejectedValueOnce(
        new ApiError({ status, code, title: code, params: { reason } }),
      );
      const view = render(BackupsView);
      await flushPromises();
      expect(view.text()).toContain(expected);
      expect(view.text()).not.toContain('尚未启用');
      expect(view.find('.ops-checklist').exists()).toBe(false);
      expect(view.text()).not.toContain('首次使用');
    },
  );
  it('clears setup help when read permissions are lost and never offers a backup retry', async () => {
    vi.mocked(opsRuntimeApi.backups).mockRejectedValueOnce(disabled);
    const backup = render(BackupsView);
    await flushPromises();
    expect(backup.find('.ops-checklist').exists()).toBe(true);
    permissions = [];
    await backup.get('button').trigger('click');
    await flushPromises();
    expect(backup.find('.ops-checklist').exists()).toBe(false);
    expect(backup.text()).not.toContain('执行器');
    expect(backup.text()).toContain('没有此操作所需权限');
    expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(1);
    expect(opsRuntimeApi.trigger).not.toHaveBeenCalled();
  });
  it('成员资格检查失败不会被误报为站点未启用', async () => {
    vi.mocked(adminApi.membership).mockRejectedValueOnce(disabled);
    const view = render(ServiceStatusView);
    await flushPromises();
    expect(view.text()).toContain('服务暂时不可用');
    expect(opsRuntimeApi.inventory).not.toHaveBeenCalled();
  });

  it('distinguishes a site without reporting, missing inventory and a failed refresh', async () => {
    vi.mocked(opsRuntimeApi.inventory)
      .mockRejectedValueOnce(
        new ApiError({
          status: 404,
          code: 'common.not_found',
          title: 'Missing',
        }),
      )
      .mockResolvedValueOnce({
        inventory: null,
      })
      .mockRejectedValueOnce(new Error('unavailable'));
    const w = render(ServiceStatusView);
    await flushPromises();
    expect(w.text()).toContain('此站点未提供镜像清单');
    expect(w.find('[role="alert"]').exists()).toBe(false);
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('尚未收到运行镜像清单');
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.find('[role="alert"]').exists()).toBe(true);
    expect(w.text()).not.toContain('尚未收到');
  });
  it('makes a native download rejection visible on the page', async () => {
    vi.mocked(opsRuntimeApi.download).mockImplementation(
      async (_id, _signal, failed) => {
        failed?.();
      },
    );
    const w = render(BackupsView);
    await flushPromises();
    await w
      .findAll('button')
      .find((b) => b.text() === '下载与保存')!
      .trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(w.get('[data-testid="download-feedback"]').attributes('role')).toBe(
      'alert',
    );
    expect(w.text()).toContain('下载未成功开始');
  });

  it('shows the missing optional database in archive coverage', async () => {
    vi.mocked(opsRuntimeApi.backups).mockResolvedValue({
      ...backupStatus,
      items: [
        {
          ...backupStatus.items[0],
          databases: ['auriga'],
          skippedDatabases: ['bifrost'],
          includesRoles: true,
        },
      ],
    });
    const w = render(BackupsView);
    await flushPromises();
    expect(w.text()).toContain('未安装，已跳过: bifrost');
  });

  it('rejects a retention age shorter than the backup interval', async () => {
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid="backup-interval"]').setValue('720');
    await w.get('[data-testid="retention-days"]').setValue('29');
    await w.get('[data-testid="save-backup-plan"]').trigger('click');
    expect(w.text()).toContain('保留天数');
    expect(w.text()).toContain('最近 1 份');
    expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
    expect(w.getComponent(ActionConfirm).props('message')).toBeUndefined();
  });

  it('requires read permission before requesting backup metadata', async () => {
    permissions = [];
    const w = render(BackupsView);
    await flushPromises();
    expect(opsRuntimeApi.backups).not.toHaveBeenCalled();
    expect(w.text()).toContain('没有此操作');
  });
  it('validates schedule bounds and preserves the authoritative revision', async () => {
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid="backup-interval"]').setValue('721');
    await w.get('[data-testid="save-backup-plan"]').trigger('click');
    expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
    expect(w.text()).toContain('1–720');
    await w.get('[data-testid="backup-interval"]').setValue('1');
    await w.get('[data-testid="save-backup-plan"]').trigger('click');
    expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
    expect(w.getComponent(ActionConfirm).props('message')).toContain(
      '关闭定时备份',
    );
    expect(w.getComponent(ActionConfirm).props('message')).toContain(': 1');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.plan).toHaveBeenCalledWith(
      {
        enabled: false,
        intervalHours: 1,
        revision: 3,
        retentionCount: 7,
        retentionDays: 30,
        minFreeMiB: 1024,
        minimumSuccesses: 1,
      },
      expect.any(AbortSignal),
    );
  });
  it('validates retention and requires confirmation before deleting an archive', async () => {
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid="retention-count"]').setValue('0');
    await w.get('[data-testid="save-backup-plan"]').trigger('click');
    expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
    const button = w.findAll('button').find((b) => b.text() === '删除备份');
    await button!.trigger('click');
    expect(opsRuntimeApi.remove).not.toHaveBeenCalled();
    expect(w.getComponent(ActionConfirm).props('message')).toContain(
      '永久删除',
    );
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.remove).toHaveBeenCalledWith(
      backupStatus.items[0].id,
      expect.any(AbortSignal),
    );
  });
  it('tracks the accepted backup by id across refreshes, not the last successful archive', async () => {
    const task = {
      id: 'new-request',
      status: 'queued',
      createdAt: '2026-12-26T00:00:00Z',
    };
    vi.mocked(opsRuntimeApi.trigger).mockResolvedValue(task);
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid=trigger-backup]').trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    const result = () => w.get('[data-testid=current-backup]').text();
    expect(result()).toContain('尚未查到');
    for (const status of ['queued', 'failed']) {
      vi.mocked(opsRuntimeApi.backups).mockResolvedValueOnce({
        ...backupStatus,
        items: [{ ...task, status }, ...backupStatus.items],
      });
      await w.get('button').trigger('click');
      await flushPromises();
      expect(result()).toContain(status === 'queued' ? '排队中' : '失败');
      expect(
        w.get('[data-testid=trigger-backup]').attributes('disabled') !==
          undefined,
      ).toBe(status === 'queued');
    }
  });
  it.each([
    { worker: null },
    { items: [{ ...backupStatus.items[0], cancelPending: true }] },
  ])(
    'keeps archives accessible while backup creation is unavailable',
    async (patch) => {
      vi.mocked(opsRuntimeApi.backups).mockResolvedValueOnce({
        ...backupStatus,
        ...patch,
      });
      const w = render(BackupsView);
      await flushPromises();
      expect(
        w.get('[data-testid=trigger-backup]').attributes('disabled'),
      ).toBeDefined();
      expect(w.text()).toContain('下载与保存');
    },
  );
  it('keeps the recovery guide without advertising downloads to a read-only viewer', async () => {
    permissions = ['ops.backups.read'];
    const w = render(BackupsView);
    await flushPromises();
    expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(1);
    expect(w.text()).not.toContain('下载与保存');
    expect(w.text()).toContain('数据库恢复指引');
    expect(w.text()).toContain('备份范围');
    permissions = [...permissions, 'ops.backups.download'];
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.findAll('button').some((b) => b.text() === '下载与保存')).toBe(
      true,
    );
    expect(w.findAll('h2').some((h) => h.text() === '下载与保存')).toBe(true);
    permissions = ['ops.backups.read'];
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.text()).not.toContain('下载与保存');
    expect(opsRuntimeApi.download).not.toHaveBeenCalled();
  });
  it('does not trigger after permission is revoked during confirmation', async () => {
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid="trigger-backup"]').trigger('click');
    permissions = ['ops.backups.read'];
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.trigger).not.toHaveBeenCalled();
  });
  it('blocks changed writes after an unknown trigger result until readback', async () => {
    const w = render(BackupsView);
    await flushPromises();
    vi.mocked(opsRuntimeApi.trigger).mockRejectedValue(
      new Error('connection lost'),
    );
    await w.get('[data-testid="trigger-backup"]').trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.trigger).toHaveBeenCalledTimes(1);
    expect(w.find('[data-testid="trigger-backup"]').exists()).toBe(false);
    expect(w.text()).toContain('请求失败');
    expect(w.text()).toContain('请先刷新核对操作结果');
    expect(w.find('.ops-checklist').exists()).toBe(false);
    vi.mocked(opsRuntimeApi.backups).mockRejectedValueOnce(
      new Error('still unavailable'),
    );
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="trigger-backup"]').exists()).toBe(false);
    expect(w.text()).toContain('请先刷新核对操作结果');
    expect(w.text()).not.toContain('首次使用');
    await w.get('button').trigger('click');
    await flushPromises();
    expect(
      w.get('[data-testid="trigger-backup"]').attributes('disabled'),
    ).toBeUndefined();
    expect(w.text()).not.toContain('请先刷新核对操作结果');
    expect(opsRuntimeApi.trigger).toHaveBeenCalledTimes(1);
  });
  it('asks before issuing a session-bound archive download', async () => {
    const w = render(BackupsView);
    await flushPromises();
    const button = w.findAll('button').find((b) => b.text() === '下载与保存');
    expect(button).toBeDefined();
    await button!.trigger('click');
    expect(opsRuntimeApi.download).not.toHaveBeenCalled();
    expect(w.getComponent(ActionConfirm).props('message')).toContain('60 秒');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.download).toHaveBeenCalledWith(
      backupStatus.items[0].id,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });
  it('discards the inventory when owner membership changes even if the explicit permission remains', async () => {
    const w = render(ServiceStatusView);
    await flushPromises();
    expect(w.text()).toContain('sha256:actual');
    for (const member of [
      { status: 'active', memberType: 'member', roleKeys: ['observer'] },
      { status: 'disabled', memberType: 'member', roleKeys: ['owner'] },
      { status: 'active', memberType: 'external', roleKeys: ['owner'] },
    ]) {
      vi.mocked(adminApi.membership).mockResolvedValueOnce({
        permissions,
        member,
      } as never);
      await w.get('button').trigger('click');
      await flushPromises();
      expect(w.text()).not.toContain('sha256:actual');
      expect(opsRuntimeApi.inventory).toHaveBeenCalledOnce();
    }
  });
  it('distinguishes container health, unreported checks and historical snapshots', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const image = {
        name: 'platform',
        image: 'platform:1',
        imageId: 'sha256:abc',
        state: 'running',
        version: '1',
      };
      vi.mocked(opsRuntimeApi.inventory).mockResolvedValueOnce({
        inventory: {
          reportedAt: new Date().toISOString(),
          freeMiB: 12,
          minFreeMiB: 64,
          items: [
            { ...image, health: 'healthy' },
            { ...image, name: 'ops', health: 'unhealthy' },
            { ...image, name: 'pg' },
            { ...image, name: 'stopped', state: 'exited' },
          ],
        },
      });
      const w = render(ServiceStatusView);
      await flushPromises();
      expect(w.text()).toContain('空间不足');
      expect(w.text()).toContain('未上报');
      expect(w.text()).toContain('异常');
      expect(w.text()).toContain('未运行');
      vi.advanceTimersByTime(181000);
      await flushPromises();
      expect(w.text()).toContain('快照过期');
      expect(w.text()).not.toContain('空间不足');
      expect(w.text()).not.toContain('未运行');
    } finally {
      vi.useRealTimers();
    }
  });
  it('shows running image IDs as read-only inventory', async () => {
    const w = render(ServiceStatusView);
    await flushPromises();
    expect(w.text()).toContain('sha256:actual');
    expect(w.find('[data-testid="register-upgrade"]').exists()).toBe(false);
    expect(w.find('[data-testid="upgrade-target"]').exists()).toBe(false);
    expect(w.findComponent(ActionConfirm).exists()).toBe(false);
    expect(opsRuntimeApi.inventory).toHaveBeenCalledOnce();
  });
});

it('flags expired, malformed and future reports using server tolerances', () => {
  const now = Date.now();
  for (const offset of [-180000, 0, 30000])
    expect(staleReport(new Date(now + offset).toISOString(), now)).toBe(false);
  for (const offset of [-180001, 30001])
    expect(staleReport(new Date(now + offset).toISOString(), now)).toBe(true);
  expect(staleReport('invalid', now)).toBe(true);
});
