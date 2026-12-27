import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import AlertsView from '../src/views/ops/AlertsView.vue';
import AdminDialog from '../src/admin/AdminDialog.vue';
import ActionConfirm from '../src/admin/ActionConfirm.vue';
import NotificationsView from '../src/views/ops/NotificationsView.vue';
import { adminApi } from '../src/admin/api';
import { opsApi } from '../src/admin/opsApi';
const plugins = () => [createAurigaI18n('zh-CN')];
function permissions(perms: string[]) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: perms,
  } as Awaited<ReturnType<typeof adminApi.membership>>);
}
afterEach(() => vi.restoreAllMocks());
describe('ops pages', () => {
  it('identifies disabled test destinations and distinguishes success, throttle and rejection', async () => {
    permissions(['ops.notifications.read', 'ops.notifications.write']);
    vi.spyOn(opsApi, 'channels').mockResolvedValue({
      items: [
        {
          id: 'c',
          name: 'primary',
          enabled: false,
          minSeverity: 'critical',
          configured: true,
        },
      ],
      available: true,
    });
    const test = vi
      .spyOn(opsApi, 'test')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new ApiError({
          status: 429,
          code: 'ops.test_limited',
          title: 'limited',
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          status: 502,
          code: 'ops.delivery_failed',
          title: 'failed',
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({ status: 400, code: 'ops.invalid', title: 'invalid' }),
      );
    const w = mount(NotificationsView, { global: { plugins: plugins() } });
    await flushPromises();
    const click = async (name: string) =>
      w
        .findAll('button')
        .find((b) => b.text() === name)!
        .trigger('click');
    const dialog = w.getComponent(ActionConfirm);
    for (const [i, expected] of [
      '接收端已返回成功响应',
      '30 秒',
      'Webhook 投递失败',
      '域名解析',
    ].entries()) {
      await click('发送测试');
      expect(dialog.props('message')).toContain('primary');
      expect(dialog.props('message')).toContain('停用');
      expect(test).toHaveBeenCalledTimes(i);
      dialog.vm.$emit('confirm');
      await flushPromises();
      expect(test).toHaveBeenCalledWith('c', expect.any(AbortSignal));
      expect(w.text()).toContain(expected);
      if (i) expect(w.text()).not.toContain('成功响应');
    }
    await click('删除');
    expect(dialog.props('message')).toContain('删除渠道“primary”');
    dialog.vm.$emit('cancel');
    await flushPromises();
    w.unmount();
  });
  it('creates only after confirmation and clears the credential', async () => {
    permissions(['ops.notifications.read', 'ops.notifications.write']);
    vi.spyOn(opsApi, 'channels').mockResolvedValue({
      items: [],
      available: true,
    });
    const create = vi
      .spyOn(opsApi, 'create')
      .mockResolvedValue({ id: 'channel' });
    const w = mount(NotificationsView, { global: { plugins: plugins() } });
    await flushPromises();
    await w
      .findAll('button')
      .find((b) => b.text() === '新增渠道')!
      .trigger('click');
    await w.get('input[name="name"]').setValue('primary');
    await w.get('input[name="url"]').setValue('https://example.com/hook');
    await w.get('input[name="bearer"]').setValue('ephemeral');
    await w.get('form').trigger('submit');
    expect(create).not.toHaveBeenCalled();
    w.getComponent(ActionConfirm).vm.$emit('confirm');
    await flushPromises();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'primary', bearer: 'ephemeral' }),
      expect.any(AbortSignal),
    );
    expect(w.find('input[name="bearer"]').exists()).toBe(false);
    w.unmount();
  });
  it('does not request protected data without permission', async () => {
    permissions([]);
    const spy = vi.spyOn(opsApi, 'alerts');
    const w = mount(AlertsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).toContain('无权限');
    expect(spy).not.toHaveBeenCalled();
    w.unmount();
  });
  it('counts by severity within the server limit, prioritizes active records, and resets without writing', async () => {
    permissions(['ops.alerts.read', 'ops.alerts.write']);
    const seed = {
      id: 'a',
      source: 'iam_uac',
      subject: 'ongoing',
      severity: 'warning' as const,
      first_seen: '2026-11-11T00:00:00Z',
      last_seen: '2026-11-11T00:00:00Z',
      silenced_until: null,
      acknowledged_at: null,
      resolved_at: null,
    };
    const list = vi.spyOn(opsApi, 'alerts').mockResolvedValue({
      limit: 7,
      items: [
        {
          ...seed,
          id: 'b',
          subject: 'recovered',
          severity: 'critical',
          resolved_at: '2026-11-12T00:00:00Z',
        },
        seed,
        {
          ...seed,
          id: 'c',
          subject: 'ack-only',
          acknowledged_at: '2026-11-12T00:00:00Z',
          silenced_until: '2099-12-31T00:00:00Z',
        },
      ],
    });
    const action = vi.spyOn(opsApi, 'action');
    const w = mount(AlertsView, { global: { plugins: plugins() } });
    await flushPromises();
    const count = (value: string) =>
      w.get('[data-state="' + value + '"] strong').text();
    expect(w.text()).toContain('最多读取最近 7 条');
    expect(w.text()).not.toContain('本次读取已达上限');
    expect(['all', 'active', 'resolved'].map(count)).toEqual(['3', '2', '1']);
    expect(w.get('tbody tr:first-child button').text()).toBe('ongoing');
    expect(w.findAll('tbody tr')[1]!.text()).toContain('ack-only');
    const flags = w.findAll('tbody tr')[1]!.get('td:nth-child(4)');
    expect(flags.findAll('div > div').map((line) => line.text())).toEqual([
      '已确认',
      expect.stringContaining('静默中'),
    ]);
    expect(w.get('tbody tr:last-child').text()).toContain('recovered');
    expect(
      w.get('tbody tr:first-child td:nth-child(4)').attributes('data-label'),
    ).toBe('状态');
    await w.get('[data-state=active]').trigger('click');
    expect(w.findAll('tbody tr')).toHaveLength(2);
    await w.get('select').setValue('critical');
    expect(['all', 'active', 'resolved'].map(count)).toEqual(['1', '0', '1']);
    expect(w.text()).not.toContain('均已恢复');
    expect(w.text()).toContain('当前筛选条件下没有告警');
    await w.get('[data-reset-alerts]').trigger('click');
    expect(w.get('[data-state=all]').attributes('aria-pressed')).toBe('true');
    expect(w.findAll('tbody tr')).toHaveLength(3);
    expect(list).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
    list.mockRejectedValueOnce(new Error('unavailable'));
    await w.get('header button').trigger('click');
    await flushPromises();
    expect(w.get('[role=alert]').text()).toContain('操作失败');
    expect(w.find('.alert-status').exists()).toBe(false);
    expect(w.text()).not.toContain('均已恢复');
    expect(w.text()).not.toContain('没有读到告警');
    w.unmount();
  });
  for (const locale of ['zh-CN', 'en'] as const) {
    it(
      'warns about active records outside a full alert result in ' + locale,
      async () => {
        permissions(['ops.alerts.read']);
        vi.spyOn(opsApi, 'alerts').mockResolvedValue({
          limit: 1,
          items: [
            {
              id: 'a',
              source: 'iam_uac',
              subject: 'recovered',
              severity: 'critical',
              first_seen: '2026-11-11T00:00:00Z',
              last_seen: '2026-11-11T00:00:00Z',
              silenced_until: null,
              acknowledged_at: null,
              resolved_at: '2026-11-12T00:00:00Z',
            },
          ],
        });
        const w = mount(AlertsView, {
          global: { plugins: [createAurigaI18n(locale)] },
        });
        await flushPromises();
        const warning =
          locale === 'en'
            ? 'Older active alerts may be missing'
            : '较早的未恢复告警可能未列出';
        expect(w.text()).toContain(warning);
        await w.get('[data-state=active]').trigger('click');
        expect(w.text()).toContain(warning);
        expect(w.get('[data-reset-alerts]').text()).toBe(
          locale === 'en' ? 'Clear filters' : '清空筛选',
        );
        w.unmount();
      },
    );
  }
  function renderDelivery() {
    permissions(['ops.alerts.read']);
    vi.spyOn(opsApi, 'alerts').mockResolvedValue({
      limit: 20,
      items: [
        {
          id: 'a',
          source: 'iam_uac',
          subject: 'ongoing',
          severity: 'warning',
          first_seen: '2026-11-11T00:00:00Z',
          last_seen: '2026-11-11T00:00:00Z',
          acknowledged_at: null,
          silenced_until: null,
          resolved_at: null,
        },
      ],
    });
    const w = mount(AlertsView, { global: { plugins: plugins() } });
    const open = async () => {
      await w.get('.alert-table tbody td:nth-child(2) button').trigger('click');
      await flushPromises();
    };
    return { w, open };
  }
  it('keeps the list usable after delivery failures but clears it on access loss', async () => {
    const deliveries = vi
      .spyOn(opsApi, 'deliveries')
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockRejectedValueOnce(
        new ApiError({ status: 403, code: 'ops.forbidden', title: 'denied' }),
      );
    const { w, open } = renderDelivery();
    await flushPromises();
    await open();
    expect(w.get('.admin-dialog [role=alert]').text()).toContain('操作失败');
    expect(w.find('.admin-dialog table').exists()).toBe(false);
    expect(w.get('.admin-dialog').text()).not.toContain('暂无记录');
    expect(w.findAll('[role=alert]')).toHaveLength(1);
    w.getComponent(AdminDialog).vm.$emit('close');
    await flushPromises();
    await w.get('[data-state=resolved]').trigger('click');
    expect(w.find('[role=alert]').exists()).toBe(false);
    expect(w.text()).toContain('当前筛选条件下没有告警');
    await w.get('[data-reset-alerts]').trigger('click');
    expect(w.findAll('.alert-table tbody tr')).toHaveLength(1);
    await open();
    expect(w.get('[role=alert]').text()).toContain('无权限');
    expect(w.find('.admin-dialog').exists()).toBe(false);
    expect(w.find('.alert-status').exists()).toBe(false);
    expect(w.text()).not.toContain('ongoing');
    expect(deliveries).toHaveBeenCalledTimes(2);
    expect(opsApi.alerts).toHaveBeenCalledOnce();
    w.unmount();
  });
  it('does not carry a failed delivery back to a closed dialog or a later retry', async () => {
    let reject!: (reason: Error) => void;
    const read = vi
      .spyOn(opsApi, 'deliveries')
      .mockImplementationOnce(
        () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      )
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ items: [] });
    const { w, open } = renderDelivery();
    await flushPromises();
    await open();
    w.getComponent(AdminDialog).vm.$emit('close');
    await flushPromises();
    reject(new Error('delayed'));
    await flushPromises();
    expect(w.find('[role=alert]').exists()).toBe(false);
    await open();
    expect(w.get('.admin-dialog [role=alert]').text()).toContain('操作失败');
    await w.get('.admin-dialog .head button').trigger('click');
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(3);
    expect(w.find('[role=alert]').exists()).toBe(false);
    expect(w.find('.admin-dialog table').exists()).toBe(false);
    expect(w.get('.admin-dialog [role=status]').text()).toContain('暂无记录');
    expect(w.find('.admin-dialog').exists()).toBe(true);
    w.unmount();
  });
  it('does not describe an empty window as fully recovered', async () => {
    permissions(['ops.alerts.read']);
    vi.spyOn(opsApi, 'alerts').mockResolvedValue({ limit: 500, items: [] });
    const w = mount(AlertsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).toContain('本次没有读到告警记录');
    expect(w.text()).not.toContain('均已恢复');
    expect(w.find('.alert-table').exists()).toBe(false);
    w.unmount();
  });
  it('loads alerts and filters resolved history', async () => {
    permissions(['ops.alerts.read']);
    vi.spyOn(opsApi, 'alerts').mockResolvedValue({
      limit: 500,
      items: [
        {
          id: 'a',
          source: 'iam_uac',
          subject: 'provider-a',
          severity: 'critical',
          first_seen: '2026-11-11T00:00:00Z',
          last_seen: '2026-11-11T00:00:00Z',
          acknowledged_at: null,
          silenced_until: null,
          resolved_at: null,
        },
      ],
    });
    const w = mount(AlertsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).toContain('provider-a');
    expect(w.get('tbody tr:first-child td:first-child').text()).toBe(
      'UAC 身份源',
    );
    expect(w.text()).not.toContain('节点离线');
    const delivery = vi.spyOn(opsApi, 'deliveries').mockResolvedValue({
      items: [
        {
          id: 'd',
          channelId: 'c',
          channelName: 'primary',
          status: 'failed',
          attempts: 5,
          error: 'ops.delivery_failed',
          delivered_at: null,
          next_attempt_at: '2099-11-11T00:00:00Z',
        },
        {
          id: 'done',
          channelId: 'c',
          channelName: 'primary',
          status: 'sent',
          attempts: 1,
          delivered_at: '2025-10-11T00:00:00Z',
          next_attempt_at: null,
        },
        {
          id: 'cancelled',
          channelId: 'c',
          channelName: 'previous',
          status: 'cancelled',
          attempts: 3,
          delivered_at: null,
          error: 'ops.delivery_failed',
          next_attempt_at: '2099-12-11T00:00:00Z',
        },
        {
          id: 'queued',
          channelId: 'c',
          channelName: 'primary',
          status: 'pending',
          attempts: 1,
          delivered_at: null,
          next_attempt_at: '2027-11-11T00:00:00Z',
        },
      ],
    });
    await w.get('tbody td:nth-child(2) button').trigger('click');
    await flushPromises();
    expect(delivery).toHaveBeenCalledWith('a', expect.any(AbortSignal));
    const table = w.get('.admin-dialog .alert-list table');
    expect(table.classes()).toContain('alert-table');
    expect(table.findAll('thead th').map((h) => h.text())).toEqual([
      '名称',
      '状态',
      '尝试次数',
      '投递时间 / 下次尝试',
    ]);
    expect(table.findAll('tbody tr')).toHaveLength(4);
    for (const tr of table.findAll('tbody tr')) {
      expect(tr.findAll('td').map((td) => td.attributes('data-label'))).toEqual(
        table.findAll('thead th').map((h) => h.text()),
      );
    }
    expect(w.text()).toContain('primary');
    expect(w.text().match(/Webhook 投递失败/g)).toHaveLength(1);
    expect(w.text()).toContain('此前投递失败，已停止重试。');
    expect(w.text()).toContain('等待重试');
    expect(w.text()).toContain('重试已结束');
    expect(w.text()).not.toContain('2099');
    expect(w.text()).toContain('2025');
    expect(w.text()).toContain('2027');

    expect(
      w
        .findAll('tbody td:last-child button')
        .every((b) => b.attributes('disabled') !== undefined),
    ).toBe(true);
    await w.get('[data-state=resolved]').trigger('click');
    expect(w.get('[data-state=resolved]').attributes('aria-pressed')).toBe(
      'true',
    );
    expect(w.text()).toContain('当前筛选条件下没有告警');
    expect(w.text()).not.toContain('provider-a');
    w.unmount();
  });
  it('links to authorized sources, keeps recovery timestamps and hides actions on resolved records', async () => {
    permissions([
      'ops.alerts.read',
      'ops.alerts.write',
      'org.policies.read',
      'ops.inventory.read',
    ]);
    const row = {
      id: 'entry',
      source: 'upstream_failed',
      subject: 'entry:portal',
      severity: 'critical' as const,
      first_seen: '2026-11-11T00:00:00Z',
      last_seen: '2026-11-11T00:00:00Z',
      resolved_at: '2026-11-12T00:00:00Z',
      silenced_until: null,
      acknowledged_at: null,
    };
    vi.spyOn(opsApi, 'alerts').mockResolvedValue({
      limit: 500,
      items: [
        row,
        { ...row, id: 'disk', source: 'disk_low', subject: 'backup:storage' },
        {
          ...row,
          id: 'credential',
          source: 'credential_expiring',
          subject: 'credential:' + 'a'.repeat(24),
        },
        { ...row, id: 'unknown', subject: 'entry:portal?spoof' },
      ],
    });
    const w = mount(AlertsView, {
      global: {
        plugins: plugins(),
        stubs: {
          RouterLink: {
            props: ['to'],
            template:
              '<a :href="to.path" :data-entry="to.query?.entry"><slot/></a>',
          },
        },
      },
    });
    await flushPromises();
    expect(w.text()).toContain('恢复时间');
    expect(w.get('[data-state=active] strong').text()).toBe('0');
    expect(w.get('[data-state=resolved] strong').text()).toBe('4');
    expect(w.text()).toContain('本次读取的 4 条告警均已恢复');
    expect(w.findAll('tbody a')).toHaveLength(2);
    expect(w.get('a[href="/security/entries"]').attributes('data-entry')).toBe(
      'portal',
    );
    expect(w.find('a[href="/ops/inventory"]').exists()).toBe(true);
    expect(w.find('tbody td:last-child button').exists()).toBe(false);
    w.unmount();
  });
  it('does not confuse unavailable channels with a missing encryption key', async () => {
    permissions(['ops.notifications.read']);
    vi.spyOn(opsApi, 'channels').mockRejectedValue(new Error('unavailable'));
    const w = mount(NotificationsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).not.toContain('通知密钥');
    expect(w.get('[role=alert]').text()).toContain('操作失败');
    w.unmount();
  });
  it('shows channel metadata and clears secret fields on cancel', async () => {
    permissions(['ops.notifications.read', 'ops.notifications.write']);
    vi.spyOn(opsApi, 'channels').mockResolvedValue({
      available: true,
      items: [
        {
          id: 'a',
          name: 'channel-a',
          enabled: true,
          minSeverity: 'critical',
          configured: true,
        },
      ],
    });
    const w = mount(NotificationsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).toContain('channel-a');
    await w.findAll('tbody button')[0]!.trigger('click');
    expect(w.get('input[name="url"]').element).toHaveProperty('value', '');
    await w.get('input[name="bearer"]').setValue('secret');
    await w.get('form button[type="button"]').trigger('click');
    expect(w.find('input[name="bearer"]').exists()).toBe(false);
    expect(w.text()).not.toContain('邮件尚未接入');
    expect(w.get('h1').text()).toBe('告警通知');
    w.unmount();
  });
  it('fails closed with a clear missing-key message', async () => {
    permissions(['ops.notifications.read', 'ops.notifications.write']);
    vi.spyOn(opsApi, 'channels').mockResolvedValue({
      available: false,
      items: [],
    });
    const w = mount(NotificationsView, { global: { plugins: plugins() } });
    await flushPromises();
    expect(w.text()).toContain('通知密钥');
    const create = w.findAll('button').find((b) => b.text() === '新增渠道')!;
    expect(create.attributes('disabled')).toBeDefined();
    w.unmount();
  });
});
