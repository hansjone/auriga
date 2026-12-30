import { reactive } from 'vue';
import { routeLocationKey } from 'vue-router';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import AuditView from '../src/views/AuditView.vue';
import { auditApi } from '../src/admin/auditApi';
import { adminApi } from '../src/admin/api';
const row = {
  id: 'event',
  tenantId: 'tenant',
  time: '2026-11-01T00:00:00Z',
  actor: { id: 'alice', ip: '192.0.2.10' },
  action: 'org.member.update',
  result: 'success' as const,
  source: 'auriga/org',
  traceId: 'trace',
};
const mountView = () =>
  mount(AuditView, { global: { plugins: [createAurigaI18n('zh-CN')] } });
afterEach(() => vi.restoreAllMocks());
it('lists, filters, pages and opens structured details', async () => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['audit.events.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  const list = vi
    .spyOn(auditApi, 'list')
    .mockResolvedValue({ items: [row], nextCursor: 'next', total: 51 });
  vi.spyOn(auditApi, 'detail').mockResolvedValue(row);
  const w = mountView();
  await flushPromises();
  expect(w.text()).toContain('alice');
  expect(w.text()).toContain('共 51 条 · 共 2 页');
  list.mockResolvedValueOnce({ items: [row], total: 51 });
  await w.get('[data-next]').trigger('click');
  await flushPromises();
  expect(list.mock.calls.at(-1)?.[1]).toBe('next');
  expect(w.get('[data-next]').attributes('disabled')).toBeDefined();
  const back = w.get('footer button:not([data-next])');
  expect(back.attributes('disabled')).toBeUndefined();
  await back.trigger('click');
  await flushPromises();
  expect(list.mock.calls.at(-1)?.[1]).toBeUndefined();
  await w.get('[data-detail]').trigger('click');
  await flushPromises();
  expect(w.get('[role="dialog"]').text()).toContain('trace');
  await w.get('[name="actor"]').setValue('bob');
  expect(w.find('[role="dialog"]').exists()).toBe(false);
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(list.mock.calls.at(-1)?.[0].actor).toBe('bob');
  w.unmount();
});
it.each([0, 1])(
  'keeps totals but omits paging when there are %i events',
  async (total) => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: ['audit.events.read'],
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    vi.spyOn(auditApi, 'list').mockResolvedValue({
      items: total ? [row] : [],
      total,
    });
    const view = mountView();
    await flushPromises();
    expect(view.get('footer').text()).toContain(`共 ${total} 条`);
    expect(view.find('footer button').exists()).toBe(false);
    expect(view.get('footer .muted').text()).toBeTruthy();
    view.unmount();
  },
);

it('denies without permission and never queries events', async () => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: [],
  } as unknown as Awaited<ReturnType<typeof adminApi.membership>>);
  const list = vi.spyOn(auditApi, 'list');
  const w = mountView();
  await flushPromises();
  expect(w.text()).toContain('无权查看审计日志');
  expect(list).not.toHaveBeenCalled();
  w.unmount();
});
it('exports the applied actor name and offers a CSV download', async () => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['audit.events.read', 'org.members.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(auditApi, 'list').mockResolvedValue({ items: [row] });
  const exp = vi
    .spyOn(auditApi, 'export')
    .mockResolvedValue({ csv: 'time,actor\r\nnow,alice' });
  const create = vi.fn().mockReturnValue('blob:test');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    },
  );
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  const w = mountView();
  await flushPromises();
  expect(w.get('[name="actor"]').attributes('placeholder')).toBe('用户名或 ID');
  await w.get('[name="actor"]').setValue(' 张三 ');
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(auditApi.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ actor: '张三' }),
    undefined,
  );
  await w.get('[data-export]').trigger('click');
  await flushPromises();
  expect(exp).toHaveBeenCalledWith(expect.objectContaining({ actor: '张三' }));
  expect(create).toHaveBeenCalled();
  expect(click).toHaveBeenCalled();
  w.unmount();
  vi.unstubAllGlobals();
});

it('applies linked filters again on navigation and rejects malformed links', async () => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['audit.events.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  const list = vi
    .spyOn(auditApi, 'list')
    .mockResolvedValue({ items: [row], nextCursor: 'next', total: 51 });
  const route = reactive<{ query: Record<string, string> }>({
    query: { action: 'resource.version.publish', q: 'v-1' },
  });
  const view = mount(AuditView, {
    global: {
      plugins: [createAurigaI18n('zh-CN')],
      provide: { [routeLocationKey as symbol]: route },
    },
  });
  await flushPromises();
  expect(list.mock.calls[0]?.[0]).toMatchObject(route.query);
  await view.get('[data-next]').trigger('click');
  await flushPromises();
  route.query = { q: 'pool2' };
  await flushPromises();
  expect(list.mock.calls.at(-1)).toEqual([
    expect.objectContaining({ q: 'pool2', action: '' }),
    undefined,
  ]);
  route.query = { q: 'x'.repeat(201) };
  await flushPromises();
  expect(list).toHaveBeenCalledTimes(3);
  expect(view.text()).not.toContain('alice');
  view.unmount();
});
const account = '01940001-0000-7000-8000-000000000001';
const userRow = { ...row, actor: { type: 'user', id: account } };
it('resolves visible user actors once, keeps device identities and original audit data', async () => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['audit.events.read', 'org.members.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  const lookup = vi
    .spyOn(adminApi, 'member')
    .mockResolvedValue({ id: account, displayName: '张三' } as Awaited<
      ReturnType<typeof adminApi.member>
    >);
  vi.spyOn(auditApi, 'list').mockResolvedValue({
    items: [
      { ...userRow, target: { type: 'account', id: account } },
      { ...userRow, id: 'second', target: { type: 'member', id: account } },
      {
        ...row,
        id: 'device',
        actor: { type: 'device', id: account },
        target: { type: 'device', id: account },
      },
      {
        ...userRow,
        id: 'named',
        target: { type: 'member', id: account, name: '原始名称' },
      },
    ],
  });
  vi.spyOn(auditApi, 'detail').mockResolvedValue(userRow);
  const w = mountView();
  await flushPromises();
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledWith(account);
  expect(w.findAll('tbody td:nth-child(2)').map((cell) => cell.text())).toEqual(
    ['张三', '张三', account, '张三'],
  );
  expect(w.findAll('tbody td:nth-child(4)').map((cell) => cell.text())).toEqual(
    ['张三', '张三', account, '原始名称'],
  );
  expect(w.get('tbody td:nth-child(2)').attributes('title')).toBe(account);
  await w.get('[data-detail]').trigger('click');
  await flushPromises();
  expect(w.get('aside').text()).toContain('张三');
  expect(w.get('aside').text()).toContain(account);
  w.unmount();
});
it.each([true, false])(
  'keeps audit rows when names are unavailable (read=%s)',
  async (readable) => {
    vi.spyOn(adminApi, 'membership').mockResolvedValue({
      permissions: readable
        ? ['audit.events.read', 'org.members.read']
        : ['audit.events.read'],
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    const lookup = vi
      .spyOn(adminApi, 'member')
      .mockRejectedValue(new Error('missing'));
    vi.spyOn(auditApi, 'list').mockResolvedValue({ items: [userRow] });
    const w = mountView();
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(readable ? 1 : 0);
    expect(w.get('tbody').text()).toContain(account);
    expect(w.find('[role="alert"]').exists()).toBe(false);
    w.unmount();
  },
);
