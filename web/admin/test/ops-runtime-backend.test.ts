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
import AdminPagination from '../src/admin/ui/AdminPagination.vue';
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
  it.each(['zh-CN', 'en'])(
    'does not report an accepted task missing while the initial read-back is pending (%s)',
    async (locale) => {
      const job = {
        id: 'fresh-backup',
        status: 'queued',
        createdAt: new Date().toISOString(),
      };
      let finish!: () => void;
      vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(job);
      vi.mocked(opsRuntimeApi.backups)
        .mockResolvedValueOnce(backupStatus)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () =>
                resolve({
                  ...backupStatus,
                  items: [job, ...backupStatus.items],
                });
            }),
        );
      const w = render(BackupsView, locale);
      await flushPromises();
      await w.get('[data-testid=trigger-backup]').trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      const current = () => w.get('[data-testid=current-backup]').text();
      expect(current()).toContain(job.id);
      expect(current()).toContain(
        locale === 'en' ? 'Checking this task' : '正在核对本次任务',
      );
      expect(current()).not.toContain(
        locale === 'en' ? 'missing from' : '尚未查到',
      );
      expect(current()).not.toContain(locale === 'en' ? 'Succeeded' : '成功');
      finish();
      await flushPromises();
      expect(current()).toContain(locale === 'en' ? 'Queued' : '排队中');
      expect(opsRuntimeApi.trigger).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(2);
    },
  );
  it('keeps the missing task warning during an unrelated plan change', async () => {
    const job = {
      id: 'not-in-history',
      status: 'queued',
      createdAt: new Date().toISOString(),
    };
    vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(job);
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid=trigger-backup]').trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    const result = () => w.get('[data-testid=current-backup]').text();
    expect(result()).toContain('尚未查到');
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(opsRuntimeApi.plan).mockImplementationOnce(async () => {
      await waiting;
      return backupStatus.plan;
    });
    await w.get('[data-testid=backup-interval]').setValue('1');
    await w.get('[data-testid=save-backup-plan]').trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.plan).toHaveBeenCalledOnce();
    expect(result()).toContain('尚未查到');
    expect(result()).not.toContain('正在核对本次任务');
    release();
    await flushPromises();
    expect(result()).toContain('尚未查到');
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
  it.each(['zh-CN', 'en'])(
    'recovers a queued task by its accepted id after the first status read fails (%s)',
    async (locale) => {
      const en = locale === 'en';
      const task = {
        id: 'accepted-before-read-failure',
        status: 'queued',
        createdAt: new Date().toISOString(),
      };
      vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(task);
      const w = render(BackupsView, locale);
      await flushPromises();
      vi.mocked(opsRuntimeApi.backups)
        .mockRejectedValueOnce(new Error('status unavailable'))
        .mockResolvedValueOnce({
          ...backupStatus,
          items: [task, ...backupStatus.items],
        });
      await w.get('[data-testid=trigger-backup]').trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      const retry = en
        ? 'Refresh and check the outcome'
        : '请先刷新核对操作结果';
      const checking = en ? 'Checking this task' : '正在核对本次任务';
      expect(w.text()).toContain(retry);
      expect(w.text()).not.toContain(checking);
      expect(w.text()).not.toContain(en ? 'missing from the list' : '尚未查到');
      expect(w.text()).not.toContain(
        en ? 'Backup status refreshed' : '已重新读取备份状态',
      );
      expect(w.find('[data-testid=current-backup]').exists()).toBe(false);
      expect(w.find('[data-testid=trigger-backup]').exists()).toBe(false);
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(2);
      await w.get('button').trigger('click');
      await flushPromises();
      const current = w.get('[data-testid=current-backup]').text();
      expect(current).toContain(task.id);
      expect(current).toContain(en ? 'Queued' : '排队中');
      expect(current).not.toContain(en ? 'Succeeded' : '成功');
      expect(w.text()).not.toContain(retry);
      expect(w.text()).not.toContain(checking);
      expect(
        w.get('[data-testid=trigger-backup]').attributes('disabled'),
      ).toBeDefined();
      expect(opsRuntimeApi.trigger).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(3);
    },
  );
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
  it('HTTP/IP 下缺少 randomUUID 仍可确认和提交一次备份', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: globalThis.crypto.getRandomValues.bind(
        globalThis.crypto,
      ),
    });
    vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce({
      ...backupStatus.items[0],
      status: 'queued',
    });
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid=trigger-backup]').trigger('click');
    expect(opsRuntimeApi.trigger).not.toHaveBeenCalled();
    expect(w.getComponent(ActionConfirm).props('message')).toContain(
      '确认触发',
    );
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.trigger).toHaveBeenCalledOnce();
    expect(opsRuntimeApi.trigger).toHaveBeenCalledWith(
      expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      ),
      expect.any(AbortSignal),
    );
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
  it.each(['zh-CN', 'en'])(
    '关于页仅在无版本时给所有者提供可核对的摘要 · %s',
    async (locale) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
      const image = {
        image: 'private.example/service',
        imageId: 'sha256:' + 'a'.repeat(64),
        name: 'platform',
        version: '',
        state: 'running',
      };
      vi.mocked(opsRuntimeApi.inventory).mockResolvedValueOnce({
        inventory: {
          reportedAt: new Date().toISOString(),
          items: [
            image,
            { ...image, name: 'relay', imageId: 'invalid-id' },
            {
              ...image,
              name: 'web',
              version: '2.3',
              imageId: 'sha256:' + 'b'.repeat(64),
            },
          ],
        },
      });
      const w = render(AboutView, locale);
      await flushPromises();
      expect(w.text()).toContain(
        locale === 'en' ? 'No version label' : '未标注版本',
      );
      expect(w.text()).toContain(image.imageId);
      expect(w.text()).not.toContain('invalid-id');
      expect(w.text()).not.toContain(image.image);
      expect(w.text()).not.toContain('b'.repeat(64));
      expect(w.text()).toContain('2.3');
      permissions = [];
      await w.get('button').trigger('click');
      await flushPromises();
      expect(w.text()).not.toContain(image.imageId);
      expect(opsRuntimeApi.inventory).toHaveBeenCalledTimes(1);
    },
  );
  it('两个列表独立翻页，旧任务可操作，审计只展示动作和结果，不回显会话', async () => {
    const items = Array.from({ length: 65 }, (_, i) => ({
      ...backupStatus.items[0],
      id: 'job-' + String(i).padStart(3, '0'),
    }));
    const audit = items.map((row, i) => ({
      backupId: row.id,
      actor: 'tester',
      session: 'must-never-appear',
      action: i === 64 ? 'delete_requested' : 'download',
      result: i === 64 ? 'queued' : 'completed',
      bytes: 18,
      at: row.createdAt,
    }));
    vi.mocked(opsRuntimeApi.backups).mockResolvedValueOnce({
      ...backupStatus,
      items,
      audit,
    });
    const w = render(BackupsView);
    await flushPromises();
    const jobs = w.get('[data-testid=backup-history]');
    const log = w.get('[data-testid=backup-audit]');
    expect(jobs.findAll('li.backup-row')).toHaveLength(10);
    expect(log.text()).toContain('申请删除 · 已受理');
    expect(log.text()).not.toContain('must-never-appear');
    expect(log.text()).toContain('传输完成');
    expect(log.text()).toContain('tester');
    const [history, auditPages] = w.findAllComponents(AdminPagination);
    expect(history.props('total')).toBe(65);
    history.vm.$emit('update:pageSize', 50);
    await flushPromises();
    expect(jobs.findAll('li.backup-row')).toHaveLength(50);
    history.vm.$emit('next');
    await flushPromises();
    expect(jobs.text()).toContain('job-000');
    expect(jobs.text()).not.toContain('job-064');
    expect(log.text()).toContain('job-064');
    auditPages.vm.$emit('next');
    await flushPromises();
    expect(log.text()).not.toContain('job-064');
    expect(log.text()).toContain('job-054');
    expect(history.props('page')).toBe(2);
    const first = jobs
      .findAll('li.backup-row')
      .find((x) => x.text().includes('job-000'))!;
    await first
      .findAll('button')
      .find((x) => x.text() === '下载与保存')!
      .trigger('click');
    expect(w.getComponent(ActionConfirm).props('message')).toContain('job-000');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(opsRuntimeApi.download).toHaveBeenCalledWith(
      'job-000',
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(w.get('[data-testid=backup-history]').text()).toContain(
      backupStatus.items[0].id,
    );
    expect(w.findComponent(AdminPagination).exists()).toBe(false);
  });
  it('正在导出、等待删除、取消待确认和失败任务不会误标为旧单库或提供归档操作', async () => {
    const task = backupStatus.items[0];
    vi.mocked(opsRuntimeApi.backups).mockResolvedValueOnce({
      ...backupStatus,
      plan: { ...backupStatus.plan, nextAt: '2030-05-05T00:00:00Z' },
      items: [
        { ...task, id: 'one', status: 'running' },
        { ...task, id: 'two', status: 'failed', reason: 'pg_dump_timeout' },
        { ...task, id: 'three', status: 'queued', cancelPending: true },
        {
          ...task,
          id: 'four',
          format: 'tar',
          deleteRequestedAt: '2026-01-01T00:00:00Z',
        },
      ],
    });
    const w = render(BackupsView);
    await flushPromises();
    const rows = w.get('[data-testid=backup-history]');
    expect(w.text()).toContain('定时备份已关闭');
    expect(w.text()).not.toContain('2030');
    for (const msg of [
      '等待删除',
      '等待确认已停止导出',
      '数据库导出超时',
      '完成后显示',
      '未记录覆盖范围',
    ])
      expect(rows.text()).toContain(msg);
    for (const msg of ['旧版单库', '删除备份', '下载与保存', '校验本机文件'])
      expect(rows.text()).not.toContain(msg);
    expect(rows.find('input[type=file]').exists()).toBe(false);
  });
  it('最后一份备份删除前有额外提示，取消确认不会发出删除请求', async () => {
    const w = render(BackupsView);
    await flushPromises();
    await w
      .findAll('button')
      .find((x) => x.text() === '删除备份')!
      .trigger('click');
    const dialog = w.getComponent(ActionConfirm);
    expect(dialog.props('message')).toContain('最后一份');
    dialog.vm.$emit('cancel');
    await flushPromises();
    expect(opsRuntimeApi.remove).not.toHaveBeenCalled();
    expect(dialog.props('message')).toBeUndefined();
  });
  it.each(['zh-CN', 'en'])(
    '在浏览器分段比对本地归档，不传输文件，区分长度、内容、读取失败 · %s',
    async (locale) => {
      const digest =
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
      const file = {
        ...backupStatus.items[0],
        sizeBytes: 3,
        sha256: digest.toUpperCase(),
        format: 'tar',
        databases: ['auriga', 'bifrost'],
        includesRoles: true,
      };
      vi.mocked(opsRuntimeApi.backups).mockResolvedValueOnce({
        ...backupStatus,
        items: [file],
      });
      const w = render(BackupsView, locale);
      await flushPromises();
      const network = vi.fn();
      vi.stubGlobal('fetch', network);
      const en = locale === 'en';
      const select = w
        .findAll('button')
        .find((b) => b.text() === (en ? 'Verify local file' : '校验本机文件'))!;
      const input = w.get('[data-testid=verify-file]');
      const verify = async (
        name: string,
        size: number,
        read: () => Promise<ArrayBuffer>,
      ) => {
        await select.trigger('click');
        const slice = vi.fn(() => ({ arrayBuffer: read }));
        Object.defineProperty(input.element, 'files', {
          configurable: true,
          value: [{ name, size, slice }],
        });
        await input.trigger('change');
        await flushPromises();
        return slice;
      };
      const note = () => w.get('[data-testid=verify-feedback]');
      const abc = async () => new Uint8Array([97, 98, 99]).buffer;
      const ok = await verify('complete.tar', 3, abc);
      expect(ok).toHaveBeenCalledWith(0, 3);
      expect(note().attributes('role')).toBe('status');
      expect(note().text()).toContain(
        en ? 'matches this archive' : '与这份归档一致',
      );
      const small = await verify('short.tar', 1, abc);
      expect(small).not.toHaveBeenCalled();
      expect(note().attributes('role')).toBe('alert');
      expect(note().text()).toContain(en ? 'differs' : '大小与归档不符');
      await verify(
        'wrong.tar',
        3,
        async () => new Uint8Array([1, 2, 3]).buffer,
      );
      expect(note().text()).toContain(
        en ? 'SHA-256 mismatch' : 'SHA-256 与归档不符',
      );
      await verify('offline.tar', 3, async () => {
        throw new Error('internal-message');
      });
      expect(note().text()).toContain(en ? 'Could not read' : '无法读取');
      expect(note().text()).not.toContain('internal-message');
      let finish!: (a: ArrayBuffer) => void;
      const long = () =>
        new Promise<ArrayBuffer>((resolve) => {
          finish = resolve;
        });
      await verify('old.tar', 3, long);
      expect(w.find('progress').exists()).toBe(true);
      const stop = w
        .findAll('button')
        .find((b) => b.text() === (en ? 'Stop verification' : '停止校验'))!;
      await stop.trigger('click');
      finish(await abc());
      await flushPromises();
      expect(w.find('[data-testid=verify-feedback]').exists()).toBe(false);
      await verify('delayed.tar', 3, long);
      await verify('recent.tar', 3, abc);
      finish(new Uint8Array([1, 2, 3]).buffer);
      await flushPromises();
      expect(note().text()).toContain('recent.tar');
      expect(note().attributes('role')).toBe('status');
      await verify('revoked.tar', 3, long);
      permissions = ['ops.backups.read'];
      await w.get('button').trigger('click');
      await flushPromises();
      finish(await abc());
      await flushPromises();
      expect(w.find('[data-testid=verify-file]').exists()).toBe(false);
      expect(w.text()).not.toContain('revoked.tar');
      expect(network).not.toHaveBeenCalled();
      expect(opsRuntimeApi.download).not.toHaveBeenCalled();
    },
  );
  it('编辑时保留本地草稿，计划版本冲突后须读取已保存的配置才能再次提交', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const current = {
        ...backupStatus,
        items: [{ ...backupStatus.items[0], status: 'running' }],
        worker: { reportedAt: new Date().toISOString() },
      };
      vi.mocked(opsRuntimeApi.backups).mockResolvedValue(current);
      const w = render(BackupsView);
      await flushPromises();
      const interval = () => w.get('[data-testid=backup-interval]');
      const save = () => w.get('[data-testid=save-backup-plan]');
      expect(save().attributes('disabled')).toBeDefined();
      await interval().setValue('8');
      expect(w.text()).toContain('有未保存的计划修改');
      vi.advanceTimersByTime(12000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
      await w.get('button').trigger('click');
      await flushPromises();
      expect((interval().element as HTMLInputElement).value).toBe('8');
      vi.mocked(opsRuntimeApi.backups).mockResolvedValue({
        ...current,
        plan: { ...current.plan, enabled: true, intervalHours: 6, revision: 4 },
      });
      await w.get('button').trigger('click');
      await flushPromises();
      expect((interval().element as HTMLInputElement).value).toBe('8');
      expect(w.text()).toContain('其他操作已更新计划');
      expect(save().attributes('disabled')).toBeDefined();
      expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
      await w
        .findAll('button')
        .find((b) => b.text() === '还原已保存配置')!
        .trigger('click');
      expect((interval().element as HTMLInputElement).value).toBe('6');
      expect(w.text()).not.toContain('其他操作已更新计划');
      expect(w.text()).not.toContain('有未保存的计划修改');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(4);
      await interval().setValue('12');
      await save().trigger('click');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(4);
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      expect(opsRuntimeApi.plan).toHaveBeenCalledWith(
        expect.objectContaining({
          revision: 4,
          enabled: true,
          intervalHours: 12,
        }),
        expect.any(AbortSignal),
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it('自动读取任务由排队到成功，终态后停止，不重发写操作', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const now = new Date().toISOString();
      const task = { id: 'new-job', status: 'queued', createdAt: now };
      const response = (status: string) => ({
        ...backupStatus,
        worker: { reportedAt: now },
        items: [{ ...task, status }],
      });
      vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(task);
      vi.mocked(opsRuntimeApi.backups)
        .mockResolvedValueOnce({ ...backupStatus, worker: { reportedAt: now } })
        .mockResolvedValueOnce(response('queued'))
        .mockResolvedValueOnce(response('running'))
        .mockResolvedValueOnce(response('succeeded'));
      const w = render(BackupsView);
      await flushPromises();
      await w.get('[data-testid=trigger-backup]').trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      const result = () => w.get('[data-testid=current-backup]').text();
      expect(result()).toContain('排队中');
      expect(w.text()).toContain('正在自动更新任务状态');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(result()).toContain('执行中');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(result()).toContain('成功');
      expect(w.find('[data-testid=backup-progress]').exists()).toBe(false);
      vi.advanceTimersByTime(60000);
      await flushPromises();
      expect(adminApi.membership).toHaveBeenCalledTimes(4);
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(4);
      expect(opsRuntimeApi.trigger).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('仅在已确认的删除请求读回后显示清单变化，结束当前备份追踪', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const now = new Date().toISOString();
      const base = { ...backupStatus, worker: { reportedAt: now } };
      const job = { ...base.items[0], id: 'new-archive', createdAt: now };
      vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(job);
      vi.mocked(opsRuntimeApi.backups)
        .mockResolvedValueOnce(base)
        .mockResolvedValueOnce({ ...base, items: [job, ...base.items] })
        .mockResolvedValueOnce({
          ...base,
          items: [{ ...job, deleteRequestedAt: now }, ...base.items],
        })
        .mockResolvedValue(base);
      const w = render(BackupsView);
      await flushPromises();
      await w.get('[data-testid=trigger-backup]').trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      expect(w.get('[data-testid=current-backup]').text()).toContain('成功');
      await w
        .findAll('li.backup-row')
        .find((row) => row.text().includes(job.id))!
        .findAll('button')
        .find((button) => button.text() === '删除备份')!
        .trigger('click');
      expect(w.find('[data-testid=latest-removal]').exists()).toBe(false);
      expect(w.get('[data-testid=current-backup]').text()).toContain(job.id);
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      const deletion = () => w.get('[data-testid=latest-removal]').text();
      expect(deletion()).toContain('等待删除');
      expect(deletion()).toContain(job.id);
      expect(w.text()).toContain('已重新读取备份状态');
      expect(w.text()).not.toContain('已从备份清单移除');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(w.find('[data-testid=current-backup]').exists()).toBe(false);
      expect(w.text()).not.toContain('尚未查到');
      expect(deletion()).toContain('已从备份清单移除');
      expect(w.text()).toContain(base.items[0].id);
      expect(w.find('[data-testid=backup-progress]').exists()).toBe(false);
      await w.get('button').trigger('click');
      await flushPromises();
      expect(deletion()).toContain('已从备份清单移除');
      expect(opsRuntimeApi.remove).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.trigger).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(['zh-CN', 'en'])(
    '删除受理后旧清单未变化时不误报完成，刷新只读且不重发删除 · %s',
    async (locale) => {
      const en = locale === 'en';
      const accepted = en ? 'Deletion requested' : '删除申请已受理';
      const removed = en ? 'Removed from the backup list' : '已从备份清单移除';
      vi.mocked(opsRuntimeApi.backups)
        .mockResolvedValueOnce(backupStatus)
        .mockResolvedValueOnce(backupStatus)
        .mockResolvedValue({ ...backupStatus, items: [] });
      const w = render(BackupsView, locale);
      await flushPromises();
      await w
        .findAll('button')
        .find(
          (button) => button.text() === (en ? 'Delete backup' : '删除备份'),
        )!
        .trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      const notice = () => w.get('[data-testid=latest-removal]').text();
      expect(notice()).toContain(backupStatus.items[0].id);
      expect(notice()).toContain(accepted);
      expect(notice()).not.toContain(removed);
      await w.get('button').trigger('click');
      await flushPromises();
      expect(notice()).toContain(removed);
      expect(notice()).not.toContain(accepted);
      expect(opsRuntimeApi.remove).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(3);
    },
  );
  it('删除另一份归档时不覆盖本次备份，刷新失败不宣称清理完成', async () => {
    const old = backupStatus.items[0];
    const job = { ...old, id: 'new-request' };
    vi.mocked(opsRuntimeApi.trigger).mockResolvedValueOnce(job);
    vi.mocked(opsRuntimeApi.backups)
      .mockResolvedValueOnce(backupStatus)
      .mockResolvedValueOnce({ ...backupStatus, items: [job, old] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ...backupStatus, items: [job] });
    const w = render(BackupsView);
    await flushPromises();
    await w.get('[data-testid=trigger-backup]').trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    await w
      .findAll('li.backup-row')
      .find((row) => row.text().includes(old.id))!
      .findAll('button')
      .find((button) => button.text() === '删除备份')!
      .trigger('click');
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(w.text()).not.toContain('已从备份清单移除');
    expect(w.text()).not.toContain('已重新读取备份状态');
    expect(w.text()).toContain('请先刷新核对操作结果');
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.get('[data-testid=current-backup]').text()).toContain(job.id);
    expect(w.get('[data-testid=latest-removal]').text()).toContain(old.id);
    expect(w.text()).toContain('已从备份清单移除');
    expect(opsRuntimeApi.remove).toHaveBeenCalledOnce();
  });
  it('只读轮询因权限撤回而终止并清空旧记录', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const current = {
        ...backupStatus,
        items: [{ ...backupStatus.items[0], status: 'running' }],
        worker: { reportedAt: new Date().toISOString() },
      };
      vi.mocked(opsRuntimeApi.backups).mockResolvedValue(current);
      const w = render(BackupsView);
      await flushPromises();
      expect(w.text()).toContain(current.items[0].id);
      permissions = [];
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(w.text()).not.toContain(current.items[0].id);
      expect(w.find('[data-testid=backup-history]').exists()).toBe(false);
      vi.advanceTimersByTime(24000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
      expect(adminApi.membership).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(['zh-CN', 'en'])(
    '镜像按运行和健康检查分类，支持按名称、版本、摘要交叉筛选并清除过期统计 · %s',
    async (locale) => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      try {
        const now = new Date().toISOString();
        const image = {
          name: 'gateway',
          image: 'dev:latest',
          imageId: 'sha256:abc',
          version: '26.04',
          state: 'running',
        };
        vi.mocked(opsRuntimeApi.inventory).mockResolvedValueOnce({
          inventory: {
            reportedAt: now,
            items: [
              { ...image, health: 'healthy' },
              { ...image, name: 'offline', health: 'healthy', state: 'exited' },
              { ...image, name: 'unwell', health: 'unhealthy', version: '' },
              { ...image, name: 'init', health: 'starting' },
              {
                ...image,
                name: 'local',
                imageId: 'sha256:bbb',
                image: 'sha256:bbb',
              },
            ],
          },
        });
        const w = render(ServiceStatusView, locale);
        await flushPromises();
        const rows = () =>
          w
            .findAll('[data-testid=inventory-item]')
            .map((x) => x.get('strong').text());
        const en = locale === 'en';
        const group = async (label: string) =>
          w
            .get('[role=group]')
            .findAll('button')
            .find((b) => b.text() === label)!
            .trigger('click');
        expect(rows()).toHaveLength(5);
        await group(en ? 'Healthy 1/3' : '健康检查通过 1/3');
        expect(rows()).toEqual(['gateway']);
        await group(en ? 'Unhealthy 1' : '异常 1');
        expect(rows()).toEqual(['unwell']);
        await group(en ? 'Starting 1' : '启动中 1');
        expect(rows()).toEqual(['init']);
        await group(en ? 'Not running 1' : '未运行 1');
        expect(rows()).toEqual(['offline']);
        const noCheckResult = en ? 'No health result' : '未上报检查结果';
        await group(noCheckResult + ' 1');
        expect(rows()).toEqual(['local']);
        expect(w.get('[data-testid=inventory-item]').text()).toContain(
          noCheckResult,
        );
        expect(w.text()).not.toContain(en ? 'No check 1' : '未配置检查 1');
        expect(w.text().match(/sha256:bbb/g)).toHaveLength(1);
        await w.get('input').setValue('  ABC ');
        expect(rows()).toEqual([]);
        expect(w.text()).toContain(
          en ? 'No matching containers' : '没有符合条件的容器',
        );
        await group(en ? 'Running 4' : '运行中 4');
        expect(rows()).toEqual(['gateway', 'unwell', 'init']);
        await w.get('input').setValue('INIt');
        expect(rows()).toEqual(['init']);
        await w.get('input').setValue('26.04');
        expect(rows()).toEqual(['gateway', 'init', 'local']);
        vi.advanceTimersByTime(181000);
        await flushPromises();
        expect(rows()).toHaveLength(5);
        expect(w.find('[role=group]').exists()).toBe(false);
        expect(w.text()).not.toContain(en ? 'Healthy 1/3' : '健康检查通过 1/3');
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it('数字前导零不触发计划变更或暂停跟进，非法和实际修改仍按原版本处理', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const status = {
        ...backupStatus,
        plan: { ...backupStatus.plan, enabled: true },
        items: [{ ...backupStatus.items[0], status: 'queued' }],
        worker: { reportedAt: new Date().toISOString() },
      };
      vi.mocked(opsRuntimeApi.backups).mockResolvedValue(status);
      const w = render(BackupsView);
      await flushPromises();
      for (const [field, value] of [
        ['backup-interval', '024'],
        ['minimum-successes', '01'],
        ['retention-count', '07'],
        ['retention-days', '030'],
        ['min-free-mib', '01024'],
      ]) {
        await w.get('[data-testid=' + field + ']').setValue(value);
      }
      const save = w.get('[data-testid=save-backup-plan]');
      expect(save.attributes('disabled')).toBeDefined();
      await save.trigger('click');
      expect(w.getComponent(ActionConfirm).props('message')).toBeUndefined();
      expect(opsRuntimeApi.plan).not.toHaveBeenCalled();
      expect(w.text()).toContain('正在自动更新任务状态');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(2);
      await w.get('[data-testid=backup-interval]').setValue('24.0');
      await save.trigger('click');
      expect(w.text()).toContain('间隔 1–720');
      expect(w.getComponent(ActionConfirm).props('message')).toBeUndefined();
      await w.get('[data-testid=backup-interval]').setValue('003');
      await save.trigger('click');
      w.getComponent(ActionConfirm).vm.$emit('confirm');
      await flushPromises();
      expect(opsRuntimeApi.plan).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.plan).toHaveBeenCalledWith(
        expect.objectContaining({
          enabled: true,
          revision: 3,
          intervalHours: 3,
        }),
        expect.any(AbortSignal),
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(['zh-CN', 'en'])(
    '核验选文件时暂停跟进，取消后恢复，两个分页器含独立条数标签 · %s',
    async (locale) => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      try {
        const items = Array.from({ length: 12 }, (_, i) => ({
          ...backupStatus.items[0],
          id: 'a' + i,
          status: i === 0 ? 'running' : 'succeeded',
        }));
        const audit = items.map((x) => ({
          backupId: x.id,
          action: 'download',
          result: 'completed',
          at: x.createdAt,
        }));
        vi.mocked(opsRuntimeApi.backups).mockResolvedValue({
          ...backupStatus,
          items,
          audit,
          worker: { reportedAt: new Date().toISOString() },
        });
        const w = render(BackupsView, locale);
        await flushPromises();
        const en = locale === 'en';
        expect(
          w.findAll('[role=combobox]').map((x) => x.attributes('aria-label')),
        ).toEqual(en ? ['Rows', 'Rows'] : ['每页', '每页']);
        await w
          .findAll('button')
          .find(
            (x) => x.text() === (en ? 'Verify local file' : '校验本机文件'),
          )!
          .trigger('click');
        vi.advanceTimersByTime(6000);
        await flushPromises();
        expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
        await w.get('[data-testid=verify-file]').trigger('cancel');
        vi.advanceTimersByTime(6000);
        await flushPromises();
        expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it('跨页删除只按确认的旧记录发送一次，遇到未知结果只允许手动读回', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const items = Array.from({ length: 11 }, (_, i) => ({
        ...backupStatus.items[0],
        id: 'archive-' + i,
        status: i === 1 ? 'running' : 'succeeded',
      }));
      vi.mocked(opsRuntimeApi.backups).mockResolvedValue({
        ...backupStatus,
        items,
        worker: { reportedAt: new Date().toISOString() },
      });
      const w = render(BackupsView);
      await flushPromises();
      w.getComponent(AdminPagination).vm.$emit('next');
      await flushPromises();
      await w
        .findAll('button')
        .find((x) => x.text() === '删除备份')!
        .trigger('click');
      const d = w.getComponent(ActionConfirm);
      expect(d.props('message')).toContain('archive-0');
      expect(d.props('message')).not.toContain('最后一份');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
      let fail!: (reason: Error) => void;
      vi.mocked(opsRuntimeApi.remove).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      );
      d.vm.$emit('confirm');
      d.vm.$emit('confirm');
      await flushPromises();
      d.vm.$emit('confirm');
      vi.advanceTimersByTime(6000);
      await flushPromises();
      expect(opsRuntimeApi.remove).toHaveBeenCalledOnce();
      expect(opsRuntimeApi.remove).toHaveBeenCalledWith(
        'archive-0',
        expect.any(AbortSignal),
      );
      expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
      fail(new Error('connection lost'));
      await flushPromises();
      vi.advanceTimersByTime(12000);
      await flushPromises();
      expect(w.text()).toContain('请先刷新核对操作结果');
      expect(w.find('[data-testid=backup-history]').exists()).toBe(false);
      expect(opsRuntimeApi.backups).toHaveBeenCalledOnce();
      await w.get('button').trigger('click');
      await flushPromises();
      expect(opsRuntimeApi.backups).toHaveBeenCalledTimes(2);
      expect(opsRuntimeApi.remove).toHaveBeenCalledOnce();
      expect(w.text()).not.toContain('请先刷新核对操作结果');
      expect(w.find('[data-testid=latest-removal]').exists()).toBe(false);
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
