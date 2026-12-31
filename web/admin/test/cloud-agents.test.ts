import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import { router } from '../src/router';
import WorkflowUnavailableView from '../src/views/WorkflowUnavailableView.vue';
import { apiClient } from '../src/api';
import AdminLayout from '../src/layouts/AdminLayout.vue';
import AgentsView from '../src/views/AgentsView.vue';

const member = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Alice',
  email: 'alice@example.com',
  status: 'active',
};
const item = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  status: 'ready',
  mode: 'personal',
  name: 'Lab',
  deploymentName: 'ToolBox-Agent-01',
  networkDeviceId: '99999999-9999-8999-8999-999999999999',
  nameVersion: 'f'.repeat(64),
  memberId: member.id,
  imageId: 'sha256:' + 'b'.repeat(64),
  accessVersion: 'a'.repeat(64),
};
const other = {
  ...item,
  instanceId: '33333333-3333-4333-8333-333333333333',
  status: 'unavailable',
  mode: 'unpublished',
  memberId: undefined,
  name: 'Writing',
  deploymentName: undefined,
  networkDeviceId: undefined,
  nameVersion: undefined,
};
const permission = 'workspace.agents.write';
const base = '/api/workspace/v1/admin/agents';
const path = '/runtime/agents';
const changes = (id: string) => base + '/' + id + '/access';
const config = (name: string, content: string) => {
  const element = document.createElement('meta');
  element.name = 'auriga-' + name;
  element.content = content;
  document.head.append(element);
};
const json = (data: unknown, status = 200) => Response.json(data, { status });
const problem = (code: string, status: number) =>
  json({ status, code, title: 'DO-NOT-RENDER' }, status);
const cleanMeta = () =>
  document
    .querySelectorAll('meta[name^="auriga-"]')
    .forEach((el) => el.remove());

beforeEach(() => {
  config('cloud-agents', '1');
  config('cloud-portal-origin', 'https://portal.example.com');
  config('access-mode', 'domain');
  document.cookie = 'auriga_csrf=test';
});
afterEach(() => {
  cleanMeta();
  apiClient.resetSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.cookie = 'auriga_csrf=; Max-Age=0';
  document.body.replaceChildren();
});

function backend(permissions = [permission, 'org.members.read']) {
  const save = vi.fn<(body: unknown) => Response | Promise<Response>>(() =>
    json({ accessVersion: 'c'.repeat(64) }),
  );
  const rows = vi.fn<() => Response | Promise<Response>>(() =>
    json({ items: [item, other] }),
  );
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input), location.href);
    const p = url.pathname;
    if (p === '/api/iam/v1/me')
      return json({
        account: { id: 'admin', displayName: 'Admin' },
        session: { audience: 'admin', current: true },
      });
    if (p === '/api/org/v1/me') return json({ permissions });
    if (p === '/api/iam/v1/admin/session/csrf-tokens')
      return json({
        token: JSON.parse(String(init?.body)).token,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
    if (p === base) return rows();
    if (p === '/api/org/v1/admin/members/' + member.id) return json(member);
    if (p === '/api/org/v1/admin/members')
      return json({
        items: [
          member,
          {
            ...member,
            id: '55555555-5555-4555-8555-555555555555',
            displayName: 'Carol',
            email: 'carol@example.com',
          },
          {
            ...member,
            id: '44444444-4444-4444-8444-444444444444',
            status: 'disabled',
            displayName: 'Bob',
          },
        ],
      });
    if (
      /\/(access|sharing|members|name|restart)$/.test(p) &&
      init?.method === 'POST'
    )
      return save(JSON.parse(String(init?.body)));
    if (p === base + '/' + item.instanceId + '/open')
      return json({
        ticket: globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID(),
        exchangeUrl:
          'https://portal.example.com/i/01900000-0000-7000-8000-000000000001/_auriga/cloud-ticket',
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      });
    if (p.endsWith('/_auriga/cloud-ticket'))
      return new Response(null, { status: 204 });
    return problem('common.not_found', 404);
  });
  vi.stubGlobal('fetch', fetcher);
  const calls = () =>
    fetcher.mock.calls.map(([input, init]) => ({
      url: new URL(String(input), location.href),
      init,
    }));
  return { fetcher, calls, rows, save };
}
async function render(
  id?: string,
  permissions?: string[],
  locale: 'zh-CN' | 'en' = 'zh-CN',
) {
  const api = backend(permissions);
  const local = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path, component: AgentsView },
      { path: '/runtime/devices', component: { template: '<div />' } },
    ],
  });
  await local.push({ path, query: id ? { instanceId: id } : {} });
  const wrapper = mount(AgentsView, {
    attachTo: document.body,
    global: { plugins: [local, createAurigaI18n(locale)] },
  });
  await flushPromises();
  return { wrapper, local, ...api };
}
function button(selector: string) {
  const node = document.body.querySelector<HTMLButtonElement>(selector);
  expect(node).toBeTruthy();
  return node!;
}
async function renderSharedRoster(
  locale: 'zh-CN' | 'en',
  sharedMemberIds?: string[],
  allUsers = false,
  disable = false,
) {
  const state = await render(undefined, undefined, locale);
  const shared = {
    ...item,
    mode: 'shared',
    memberId: undefined,
    sharedMemberIds,
    allUsers,
  };
  state.rows.mockImplementation(() => json({ items: [shared] }));
  await state.wrapper.get('[data-refresh-agents]').trigger('click');
  await flushPromises();
  await state.local.replace({
    path,
    query: {
      instanceId: item.instanceId,
      ...(disable
        ? { sharing: 'disable', accessVersion: item.accessVersion }
        : {}),
    },
  });
  await flushPromises();
  return state;
}
async function confirm() {
  await flushPromises();
  button('[data-testid=confirm-action]').click();
  await flushPromises();
}
describe('cloud agent administration', () => {
  it('discards an unconfirmed restart when the selected instance is no longer visible', async () => {
    const { wrapper, local, save } = await render();
    await wrapper.get('[data-restart-agent]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-confirm-restart]').exists()).toBe(true);
    await local.push({ path, query: { recoverAgent: other.instanceId } });
    await flushPromises();
    expect(wrapper.find('[data-confirm-restart]').exists()).toBe(false);
    await local.replace({ path });
    await flushPromises();
    expect(wrapper.find('[data-confirm-restart]').exists()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it('confirms the full instance impact before a single CSRF-protected restart, then refreshes the list', async () => {
    const { wrapper, calls, rows, save } = await render(undefined, [
      permission,
    ]);
    rows.mockReturnValueOnce(
      json({
        items: [
          { ...item, memberId: undefined, mode: 'shared', allUsers: true },
          other,
        ],
      }),
    );
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    const [restart, unavailable] = wrapper.findAll('[data-restart-agent]');
    expect(unavailable!.attributes('disabled')).toBeDefined();
    await restart!.trigger('click');
    await flushPromises();
    const dialog = wrapper.get('.admin-dialog').text();
    for (const text of [
      item.name,
      item.instanceId,
      '所有成员',
      '断开',
      '正在运行的任务',
      '保存工作',
    ])
      expect(dialog).toContain(text);
    expect(save).not.toHaveBeenCalled();
    button('[data-cancel-restart]').click();
    await flushPromises();
    expect(wrapper.find('[data-confirm-restart]').exists()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    let finish!: (response: Response) => void;
    save.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    );
    await restart!.trigger('click');
    await flushPromises();
    const submit = button('[data-confirm-restart]');
    submit.click();
    submit.click();
    await flushPromises();
    expect(submit.disabled).toBe(true);
    expect(button('[data-cancel-restart]').disabled).toBe(true);
    expect(wrapper.text()).toContain('正在重启');
    button('.admin-dialog .el-dialog__headerbtn').click();
    await flushPromises();
    expect(wrapper.get('.admin-dialog').isVisible()).toBe(true);
    expect(save).toHaveBeenCalledExactlyOnceWith({
      accessVersion: item.accessVersion,
    });
    const post = calls().find(
      ({ url }) => url.pathname === base + '/' + item.instanceId + '/restart',
    )!.init!;
    expect(post.method).toBe('POST');
    expect(post.credentials).toBe('same-origin');
    expect(post.redirect).toBe('error');
    expect(new Headers(post.headers).get('X-Auriga-CSRF')).toBe('test');
    finish(json({ restarted: true }));
    await flushPromises();
    expect(rows).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).toContain('“Lab”已重启');
    expect(wrapper.find('[data-confirm-restart]').exists()).toBe(false);
    wrapper.unmount();
  });
  it.each([
    [401, 'common.unauthenticated', 'Your session expired'],
    [403, 'common.forbidden', 'Managing agents requires'],
    [403, 'iam.step_up_required', 'verify your identity'],
    [409, 'common.conflict', 'instance is busy'],
    [412, 'common.precondition_failed', 'access has changed'],
    [503, 'common.unavailable', 'Could not confirm the restart'],
    [200, 'invalid', 'Could not confirm the restart'],
    [202, 'accepted', 'Could not confirm the restart'],
  ] as const)(
    'never replays or assumes restart completion after %s %s',
    async (status, code, message) => {
      const { wrapper, save } = await render(undefined, [permission], 'en');
      save.mockReturnValueOnce(
        status === 202 ? json({ restarted: true }, 202) : problem(code, status),
      );
      await wrapper.get('[data-restart-agent]').trigger('click');
      await flushPromises();
      expect(wrapper.get('.admin-dialog').text()).toContain(
        'All members and administrators',
      );
      button('[data-confirm-restart]').click();
      await flushPromises();
      expect(wrapper.get('[role=alert]').text()).toContain(message);
      expect(wrapper.text()).not.toContain('DO-NOT-RENDER');
      expect(wrapper.find('[data-restart-agent]').exists()).toBe(false);
      await wrapper.get('[data-refresh-agents]').trigger('click');
      await flushPromises();
      expect(save).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    },
  );
  it.each(['personal', 'shared', 'unpublished'])(
    'lands on the %s management row without opening access or sharing from an expired workspace',
    async (mode) => {
      const { wrapper, local, calls, rows } = await render(undefined, [
        permission,
      ]);
      rows.mockReturnValueOnce(
        json({
          items: [
            {
              ...item,
              mode,
              memberId: mode === 'personal' ? member.id : undefined,
            },
            other,
          ],
        }),
      );
      await wrapper.get('[data-refresh-agents]').trigger('click');
      await flushPromises();
      const before = calls().length;
      await local.push({
        path,
        query: {
          recoverAgent: item.instanceId,
          instanceId: other.instanceId,
          sharing: 'enable',
        },
      });
      await flushPromises();
      expect(wrapper.findAll('[data-manage-agent]')).toHaveLength(1);
      expect(
        wrapper.get('[data-manage-agent]').attributes('disabled'),
      ).toBeUndefined();
      expect(wrapper.get('tbody').text()).toContain(item.name);
      expect(wrapper.get('.main-filter').text()).toContain('已定位原 Agent');
      expect(document.querySelector('[role=dialog]')).toBeNull();
      expect(wrapper.findComponent({ name: 'AgentAccess' }).exists()).toBe(
        false,
      );
      for (const query of [
        { recoverAgent: 'unknown' },
        { recoverAgent: [item.instanceId, item.instanceId] },
        { recoverAgent: item.instanceId, mainDevice: item.networkDeviceId },
      ]) {
        await local.push({ path, query });
        await flushPromises();
        expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
        expect(document.querySelector('[role=dialog]')).toBeNull();
      }
      await wrapper.get('.main-filter a').trigger('click');
      await flushPromises();
      expect(wrapper.findAll('[data-manage-agent]')).toHaveLength(2);
      expect(calls()).toHaveLength(before);
      wrapper.unmount();
    },
  );
  it('locates just the matching agent, with a way back and no automatic open or authorization', async () => {
    const { wrapper, local, calls } = await render(undefined, [
      permission,
      'iam.network.manage',
    ]);
    const before = calls().length;
    await local.push({
      path,
      query: { mainDevice: item.networkDeviceId, instanceId: other.instanceId },
    });
    await flushPromises();
    expect(wrapper.findAll('[data-manage-agent]')).toHaveLength(1);
    expect(wrapper.get('tbody').text()).toContain(item.name);
    expect(wrapper.find('[role=dialog]').exists()).toBe(false);
    expect(wrapper.get('.main-filter').text()).toContain('已定位');
    await wrapper.get('.main-filter a').trigger('click');
    await flushPromises();
    expect(local.currentRoute.value.fullPath).toBe(path);
    expect(wrapper.findAll('[data-manage-agent]')).toHaveLength(2);
    await wrapper.get('.reconnect-help summary').trigger('click');
    expect(wrapper.get('.reconnect-help p').text()).toContain('草稿');
    expect(calls()).toHaveLength(before);
    wrapper.unmount();
  });
  it.each(['no access', 'unknown', 'repeated', 'ambiguous'])(
    'avoids a misleading main process match when %s',
    async (reason) => {
      const { wrapper, local, rows } = await render(
        undefined,
        reason === 'no access'
          ? [permission]
          : [permission, 'iam.network.manage'],
      );
      if (reason === 'ambiguous') {
        rows.mockReturnValueOnce(
          json({
            items: [item, { ...other, networkDeviceId: item.networkDeviceId }],
          }),
        );
        await wrapper.get('[data-refresh-agents]').trigger('click');
        await flushPromises();
      }
      const mainDevice =
        reason === 'unknown'
          ? 'missing'
          : reason === 'repeated'
            ? [item.networkDeviceId, item.networkDeviceId]
            : item.networkDeviceId;
      await local.push({ path, query: { mainDevice } });
      await flushPromises();
      expect(wrapper.get('.main-filter').text()).toContain('没有可确认');
      expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
      expect(wrapper.find('[data-agent-access]').exists()).toBe(false);
      await wrapper.get('.main-filter a').trigger('click');
      await flushPromises();
      expect(wrapper.findAll('[data-manage-agent]')).toHaveLength(2);
      wrapper.unmount();
    },
  );
  it.each([true, false])(
    'keeps rename notices with the affected agent when the readback is late = %s',
    async (late) => {
      const { wrapper, local, rows, save } = await render(undefined, [
        permission,
        'iam.network.manage',
      ]);
      const second = {
        ...other,
        status: 'ready',
        nameVersion: 'b'.repeat(64),
        networkDeviceId: other.instanceId,
      };
      rows.mockReturnValueOnce(json({ items: [item, second] }));
      await wrapper.get('[data-refresh-agents]').trigger('click');
      await flushPromises();
      await local.push({ path, query: { mainDevice: second.networkDeviceId } });
      await wrapper.get('.main-filter a').trigger('click');
      await flushPromises();
      expect(wrapper.findAll('[data-rename-agent]')).toHaveLength(2);
      const name = 'Only for first';
      await wrapper.findAll('[data-rename-agent]')[0]!.trigger('click');
      await flushPromises();
      await wrapper.get('#agent-display-name').setValue(name);
      let finish!: () => void;
      rows.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = () =>
              resolve(json({ items: [{ ...item, name }, second] }));
          }),
      );
      save.mockReturnValueOnce(new Response(null, { status: 204 }));
      button('[data-save-agent-name]').click();
      await flushPromises();
      expect(save).toHaveBeenCalledTimes(1);
      if (!late) {
        finish();
        await flushPromises();
        expect(wrapper.text()).toContain('显示名称已更新');
      }
      local.back();
      await flushPromises();
      expect(local.currentRoute.value.query.mainDevice).toBe(
        second.networkDeviceId,
      );
      if (late) {
        finish();
        await flushPromises();
      }
      expect(wrapper.get('tbody').text()).toContain(second.name);
      expect(wrapper.text()).not.toContain('显示名称已更新');
      expect(wrapper.text()).not.toContain(name);
      wrapper.unmount();
    },
  );
  it('links the main process only with network management access', async () => {
    const { wrapper, local } = await render(undefined, [
      permission,
      'iam.network.manage',
    ]);
    const links = wrapper.findAll('details a');
    expect(links).toHaveLength(1);
    await links[0]!.trigger('click');
    await flushPromises();
    expect(local.currentRoute.value.fullPath).toBe(
      '/runtime/devices?mainDevice=' + item.networkDeviceId,
    );
  });
  it('keeps deployment details separate and renames with a dedicated revision and CSRF', async () => {
    const { wrapper, rows, calls, save } = await render(undefined, [
      permission,
    ]);
    expect(wrapper.findAll('[data-rename-agent]')).toHaveLength(1);
    const details = wrapper.get('.agents details');
    expect(details.find('a').exists()).toBe(false);
    expect(details.attributes('open')).toBeUndefined();
    expect(details.text()).toContain(item.deploymentName);
    expect(details.text()).toContain(item.instanceId);
    expect(details.text()).toContain(item.imageId);
    await wrapper.get('[data-rename-agent]').trigger('click');
    await flushPromises();
    const field = wrapper.get<HTMLInputElement>('#agent-display-name');
    expect(field.element.value).toBe(item.name);
    const submit = button('[data-save-agent-name]');
    expect(submit.disabled).toBe(true);
    for (const invalid of ['  ', '云'.repeat(65)]) {
      await field.setValue(invalid);
      expect(submit.disabled).toBe(true);
      await wrapper.get('form').trigger('submit');
      expect(save).not.toHaveBeenCalled();
    }
    const name = '𠀀'.repeat(64);
    await field.setValue('  ' + name + '  ');
    expect(submit.disabled).toBe(false);
    rows.mockReturnValueOnce(
      json({ items: [{ ...item, name, nameVersion: 'd'.repeat(64) }] }),
    );
    save.mockReturnValueOnce(new Response(null, { status: 204 }));
    submit.click();
    submit.click();
    await flushPromises();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      name,
      nameVersion: item.nameVersion,
    });
    const post = calls().find(
      ({ url }) => url.pathname === base + '/' + item.instanceId + '/name',
    )!;
    expect(post.init?.method).toBe('POST');
    expect(new Headers(post.init?.headers).get('X-Auriga-CSRF')).toBe('test');
    expect(wrapper.text()).toContain(name);
    expect(wrapper.text()).toContain(item.deploymentName);
    expect(wrapper.text()).toContain('显示名称已更新');
    expect(wrapper.find('#agent-display-name').exists()).toBe(false);
    wrapper.unmount();
  });
  it.each([
    [412, 'The deployment or name changed'],
    [403, 'Managing agents requires'],
    [503, 'Could not verify the new name'],
  ] as const)(
    'clears stale rows on rename failure %i',
    async (status, text) => {
      const { wrapper, save } = await render(undefined, [permission], 'en');
      await wrapper.get('[data-rename-agent]').trigger('click');
      await flushPromises();
      await wrapper.get('#agent-display-name').setValue('New name');
      save.mockReturnValueOnce(problem('common.error', status));
      button('[data-save-agent-name]').click();
      await flushPromises();
      expect(wrapper.text()).toContain(text);
      expect(wrapper.text()).not.toContain('DO-NOT-RENDER');
      expect(wrapper.find('[data-rename-agent]').exists()).toBe(false);
      wrapper.unmount();
    },
  );
  it('leaves a pending edit visible when the dialog close button is clicked', async () => {
    const { wrapper, save } = await render();
    let fail!: (value: Response) => void;
    save.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        fail = resolve;
      }),
    );
    await wrapper.get('[data-rename-agent]').trigger('click');
    await flushPromises();
    const field = wrapper.get<HTMLInputElement>('#agent-display-name');
    await field.setValue('Draft');
    button('[data-save-agent-name]').click();
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(1);
    button('.admin-dialog .el-dialog__headerbtn').click();
    await flushPromises();
    fail(problem('common.invalid', 400));
    await flushPromises();
    expect(field.isVisible()).toBe(true);
    expect(field.element.value).toBe('Draft');
    expect(wrapper.get('.admin-dialog [role="alert"]').text()).toContain(
      '有效名称',
    );
    expect(button('[data-save-agent-name]').disabled).toBe(false);
    wrapper.unmount();
  });
  it('does not claim success when the saved display name cannot be read back', async () => {
    const { wrapper, save } = await render();
    await wrapper.get('[data-rename-agent]').trigger('click');
    await flushPromises();
    await wrapper.get('#agent-display-name').setValue('New name');
    save.mockReturnValueOnce(new Response(null, { status: 204 }));
    button('[data-save-agent-name]').click();
    await flushPromises();
    expect(wrapper.text()).toContain('未能核实新名称');
    expect(wrapper.text()).not.toContain('显示名称已更新');
    wrapper.unmount();
  });
  it('requires a fresh maintenance entry after an identity challenge instead of replaying the change', async () => {
    const { wrapper, rows, save, local } = await render();
    const empty = { ...item, mode: 'unpublished', memberId: undefined };
    rows.mockImplementation(() => json({ items: [empty] }));
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    await local.replace({
      path,
      query: {
        instanceId: item.instanceId,
        sharing: 'enable',
        accessVersion: item.accessVersion,
      },
    });
    await flushPromises();
    save.mockReturnValueOnce(problem('iam.step_up_required', 403));
    button('[data-confirm-sharing]').click();
    await flushPromises();
    expect(document.body.textContent).toContain('重新登录管理台');
    expect(document.body.textContent).toContain('重新打开管理界面');
    expect(document.querySelector('[data-confirm-sharing]')).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it('requires a fresh explicit confirmation and offers the empty member list after enabling', async () => {
    const { wrapper, rows, save, local, calls } = await render();
    const unassigned = { ...item, mode: 'unpublished', memberId: undefined };
    rows.mockImplementation(() => json({ items: [unassigned] }));
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    const query = {
      instanceId: item.instanceId,
      sharing: 'enable',
      accessVersion: 'b'.repeat(64),
    };
    await local.replace({ path, query });
    await flushPromises();
    expect(document.body.textContent).toContain('重新操作');
    expect(document.body.querySelector('[data-confirm-sharing]')).toBeNull();
    await local.replace({
      path,
      query: { ...query, accessVersion: item.accessVersion },
    });
    await flushPromises();
    expect(document.body.textContent).toContain('1+N');
    expect(document.body.textContent).toContain('消息网络配置完成后');
    expect(document.body.textContent).toContain('请联系有消息网络权限的管理员');
    expect(document.body.textContent).not.toContain('消息网络保持可用');
    expect(save).not.toHaveBeenCalled();
    rows.mockImplementation(() =>
      json({
        items: [
          { ...unassigned, mode: 'shared', accessVersion: 'c'.repeat(64) },
        ],
      }),
    );
    button('[data-confirm-sharing]').click();
    await flushPromises();
    expect(save).toHaveBeenCalledWith({
      action: 'enable',
      accessVersion: item.accessVersion,
    });
    expect(
      calls().filter(
        ({ url }) => url.pathname === base + '/' + item.instanceId + '/sharing',
      ),
    ).toHaveLength(1);
    expect(document.body.textContent).toContain('还没有成员');
    expect(local.currentRoute.value.query).toEqual({
      instanceId: item.instanceId,
    });
    wrapper.unmount();
  });
  it('confirms all users and returns to the roster without sending a member ID', async () => {
    const { wrapper, rows, save, local, calls } = await render();
    const shared = {
      ...item,
      mode: 'shared',
      memberId: undefined,
      sharedMemberIds: [member.id],
    };
    rows.mockImplementation(() => json({ items: [shared] }));
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    await local.replace({ path, query: { instanceId: item.instanceId } });
    await flushPromises();
    button('[data-agent-scope]').click();
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('包括外部成员');
    rows.mockImplementation(() =>
      json({
        items: [{ ...shared, allUsers: true, accessVersion: 'c'.repeat(64) }],
      }),
    );
    await confirm();
    expect(save).toHaveBeenLastCalledWith({
      accessVersion: item.accessVersion,
      action: 'all',
    });
    expect(document.querySelector('[data-remove-member]')).toBeNull();
    button('[data-agent-scope]').click();
    await confirm();
    expect(save).toHaveBeenLastCalledWith({
      accessVersion: 'c'.repeat(64),
      action: 'roster',
    });
    expect(
      calls().filter(
        ({ url }) => url.pathname === base + '/' + item.instanceId + '/sharing',
      ),
    ).toHaveLength(2);
    wrapper.unmount();
  });
  it('adds and removes one member without granting the old personal endpoint a write', async () => {
    const { wrapper, rows, save, local, calls } = await render();
    const shared = { ...item, mode: 'shared', memberId: undefined };
    rows.mockImplementation(() => json({ items: [shared] }));
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    await local.replace({ path, query: { instanceId: item.instanceId } });
    await flushPromises();
    button('[data-agent-member]').click();
    await flushPromises();
    button('[data-agent-grant]').click();
    rows.mockImplementation(() =>
      json({
        items: [
          {
            ...shared,
            sharedMemberIds: [member.id],
            accessVersion: 'c'.repeat(64),
          },
        ],
      }),
    );
    await confirm();
    expect(save).toHaveBeenLastCalledWith({
      action: 'add',
      accessVersion: item.accessVersion,
      memberId: member.id,
    });
    expect(button('[data-agent-member]').disabled).toBe(true);
    button('[data-remove-member]').click();
    await confirm();
    expect(save).toHaveBeenLastCalledWith({
      action: 'remove',
      accessVersion: 'c'.repeat(64),
      memberId: member.id,
    });
    expect(
      calls().filter(
        ({ url }) => url.pathname === base + '/' + item.instanceId + '/members',
      ),
    ).toHaveLength(2);
    expect(calls().some(({ url }) => url.pathname.endsWith('/access'))).toBe(
      false,
    );
    wrapper.unmount();
  });
  it('requires a fresh maintenance view after a busy resume consumes its version', async () => {
    const { wrapper, rows, save, local } = await render();
    rows.mockImplementation(() =>
      json({ items: [{ ...item, mode: 'unpublished', memberId: undefined }] }),
    );
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    await local.replace({
      path,
      query: {
        instanceId: item.instanceId,
        sharing: 'resume',
        accessVersion: item.accessVersion,
      },
    });
    await flushPromises();
    expect(document.body.textContent).toContain('此操作不授予门户访问权');
    expect(save).not.toHaveBeenCalled();
    save.mockImplementationOnce(() => problem('common.conflict', 409));
    button('[data-confirm-sharing]').click();
    await flushPromises();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      action: 'resume',
      accessVersion: item.accessVersion,
    });
    expect(document.body.textContent).toContain('回到维护界面刷新');
    expect(document.body.querySelector('[data-confirm-sharing]')).toBeNull();
    wrapper.unmount();
  });
  it('uses the current roster when confirming disable and prevents replay on ambiguous failure', async () => {
    const { wrapper, rows, save, local } = await render();
    rows.mockImplementation(() =>
      json({
        items: [
          {
            ...item,
            mode: 'shared',
            memberId: undefined,
            sharedMemberIds: [member.id, other.instanceId],
          },
        ],
      }),
    );
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    await local.replace({
      path,
      query: {
        instanceId: item.instanceId,
        sharing: 'disable',
        accessVersion: item.accessVersion,
      },
    });
    await flushPromises();
    expect(document.body.textContent).toContain('全部 2 名成员');
    save.mockImplementationOnce(() => problem('common.unavailable', 503));
    button('[data-confirm-sharing]').click();
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('未能确认结果');
    expect(document.body.querySelector('[data-confirm-sharing]')).toBeNull();
    wrapper.unmount();
  });
  it.each([
    ['zh-CN', undefined, false, '当前指定名单为空', '撤销全部 0'],
    ['en', [], false, 'The selected member list is empty', '0 members'],
    ['zh-CN', [], true, '撤销所有用户的门户访问', '指定名单为空'],
    [
      'en',
      undefined,
      true,
      'Revoke portal access for all users',
      'list is empty',
    ],
    ['en', [member.id], false, 'Everyone on the list (1)', '1 members'],
  ] as const)(
    'describes disabling the active access scope in %s for %j and all=%s',
    async (locale, ids, all, expected, absent) => {
      const { wrapper, save } = await renderSharedRoster(
        locale,
        ids && [...ids],
        all,
        true,
      );
      expect(button('[data-confirm-sharing]').disabled).toBe(false);
      expect(document.body.textContent).toContain(expected);
      expect(document.body.textContent).not.toContain(absent);
      expect(document.body.textContent).toContain(
        locale === 'en' ? 'Personal data' : '个人数据',
      );
      expect(save).not.toHaveBeenCalled();
      wrapper.unmount();
    },
  );
  it.each(['zh-CN', 'en'] as const)(
    'warns that returning to an empty selection removes everyone in %s',
    async (locale) => {
      const { wrapper, save } = await renderSharedRoster(
        locale,
        undefined,
        true,
      );
      expect(document.body.textContent).toContain(
        locale === 'en' ? 'The selected member list is empty' : '指定名单为空',
      );
      button('[data-agent-scope]').click();
      await flushPromises();
      const dialog = button('[data-testid=confirm-action]').closest(
        '[role=dialog]',
      );
      expect(dialog?.textContent).toContain(
        locale === 'en'
          ? 'Everyone will lose portal access'
          : '所有成员都将失去门户访问权限',
      );
      expect(dialog?.textContent).toContain(item.name);
      expect(save).not.toHaveBeenCalled();
      await confirm();
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({
        accessVersion: item.accessVersion,
        action: 'roster',
      });
      wrapper.unmount();
    },
  );
  it.each([
    ['zh-CN', true, '移除后名单为空，多用户仍开启', '其他成员可以继续使用'],
    ['zh-CN', false, '其他成员可以继续使用', '移除后名单为空'],
    [
      'en',
      true,
      'Team access will stay enabled with no members',
      'Other members can keep working',
    ],
    ['en', false, 'Other members can keep working', 'with no members'],
  ] as const)(
    'confirms removing a member according to the actual roster in %s (last=%s)',
    async (locale, last, expected, absent) => {
      const { wrapper, save } = await renderSharedRoster(
        locale,
        last ? [member.id] : [member.id, other.instanceId],
      );
      button('[data-remove-member]').click();
      await flushPromises();
      const dialog = button('[data-testid=confirm-action]').closest(
        '[role=dialog]',
      );
      expect(dialog?.textContent).toContain(member.id);
      expect(dialog?.textContent).toContain(item.name);
      expect(dialog?.textContent).toContain(expected);
      expect(dialog?.textContent).not.toContain(absent);
      expect(save).not.toHaveBeenCalled();
      wrapper.unmount();
    },
  );
  it('keeps maintenance and usage independent and only selects the linked instance', async () => {
    const { wrapper, calls, save } = await render(item.instanceId);
    expect(wrapper.text()).toContain(item.name);
    expect(wrapper.text()).toContain('暂不可用');
    expect(wrapper.text()).toContain('Alice');
    expect(wrapper.html()).toContain(item.imageId);
    expect(document.body.textContent).toContain('门户访问');
    expect(save).not.toHaveBeenCalled();
    expect(calls().every(({ init }) => init?.method === 'GET')).toBe(true);
    expect(
      wrapper
        .find(
          'a[href="/runtime/maintenance"],a[href="/runtime/headquarters"],a[href="/instances"]',
        )
        .exists(),
    ).toBe(false);
    expect(
      wrapper.findAll('[data-manage-agent]')[1].attributes('disabled'),
    ).toBeDefined();
    wrapper.unmount();
  });
  it('helps operators diagnose an unreachable entry and retries only on a new click', async () => {
    const tabs = [0, 1].map(() => ({
      opener: {},
      closed: false,
      close: vi.fn(),
      location: { href: 'about:blank', replace: vi.fn() },
    }));
    vi.stubGlobal(
      'open',
      vi.fn().mockReturnValueOnce(tabs[0]).mockReturnValueOnce(tabs[1]),
    );
    const { wrapper, fetcher, rows, save } = await render(item.instanceId);
    rows.mockImplementation(() =>
      json({ items: [{ ...item, mode: 'unpublished', memberId: undefined }] }),
    );
    button('[data-refresh-access]').click();
    await flushPromises();
    const send = fetcher.getMockImplementation()!;
    let attempts = 0;
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/_auriga/cloud-ticket') && ++attempts === 1)
        throw new TypeError('private details');
      return send(input, init);
    });
    button('[data-setup-sharing]').click();
    await flushPromises();
    expect(attempts).toBe(1);
    expect(document.body.textContent).toContain('无法连接 Agent 入口');
    expect(document.body.textContent).toContain('Origin');
    expect(document.body.textContent).not.toContain('private details');
    expect(tabs[0].close).toHaveBeenCalledOnce();
    expect(tabs[0].location.replace).not.toHaveBeenCalled();
    expect(button('[data-setup-sharing]').disabled).toBe(false);
    button('[data-setup-sharing]').click();
    await flushPromises();
    expect(attempts).toBe(2);
    const submissions = fetcher.mock.calls.filter(([url]) =>
      String(url).endsWith('/_auriga/cloud-ticket'),
    );
    expect(submissions).toHaveLength(2);
    expect(submissions[0][1]?.body).not.toEqual(submissions[1][1]?.body);
    expect(document.body.textContent).not.toContain('无法连接 Agent 入口');
    expect(tabs[1].location.replace).toHaveBeenCalledOnce();
    expect(tabs[1].close).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it.each(['issue', 'exchange'])(
    'cancels a slow %s in the access drawer and protects a later retry',
    async (phase) => {
      const tabs = [0, 1].map(() => ({
        opener: {},
        closed: false,
        close: vi.fn(),
        location: { href: 'about:blank', replace: vi.fn() },
      }));
      const popup = vi
        .fn()
        .mockReturnValueOnce(tabs[0])
        .mockReturnValueOnce(tabs[1]);
      vi.stubGlobal('open', popup);
      const { wrapper, fetcher, rows, save } = await render(item.instanceId);
      rows.mockImplementation(() =>
        json({
          items: [{ ...item, mode: 'unpublished', memberId: undefined }],
        }),
      );
      button('[data-refresh-access]').click();
      await flushPromises();
      const send = fetcher.getMockImplementation()!;
      const pending: { signal: AbortSignal; finish: () => void }[] = [];
      fetcher.mockImplementation(async (input, init) => {
        const response = await send(input, init);
        const suffix = phase === 'issue' ? '/open' : '/_auriga/cloud-ticket';
        if (String(input).endsWith(suffix))
          await new Promise<void>((resolve) => {
            pending.push({ signal: init!.signal!, finish: resolve });
          });
        return response;
      });
      button('[data-setup-sharing]').click();
      await flushPromises();
      expect(pending).toHaveLength(1);
      expect(button('[data-refresh-access]').disabled).toBe(true);
      expect(button('[data-agent-grant]').disabled).toBe(true);
      button('[data-cancel-open]').click();
      await flushPromises();
      expect(pending[0].signal.aborted).toBe(true);
      expect(tabs[0].close).toHaveBeenCalledOnce();
      expect(button('[data-setup-sharing]').disabled).toBe(false);
      button('[data-setup-sharing]').click();
      await flushPromises();
      expect(pending).toHaveLength(2);
      pending[0].finish();
      await flushPromises();
      expect(button('[data-setup-sharing]').disabled).toBe(true);
      expect(tabs[0].location.replace).not.toHaveBeenCalled();
      expect(tabs[1].close).not.toHaveBeenCalled();
      expect(pending[1].signal.aborted).toBe(false);
      pending[1].finish();
      await flushPromises();
      expect(tabs[1].location.replace).toHaveBeenCalledOnce();
      expect(button('[data-refresh-access]').disabled).toBe(false);
      expect(document.querySelector('[data-cancel-open]')).toBeNull();
      expect(save).not.toHaveBeenCalled();
      wrapper.unmount();
    },
  );
  it('closing the drawer only aborts the chosen agent while a second one opens', async () => {
    const tabs = [0, 1].map(() => ({
      opener: {},
      closed: false,
      close: vi.fn(),
      location: { href: 'about:blank', replace: vi.fn() },
    }));
    vi.stubGlobal(
      'open',
      vi.fn().mockReturnValueOnce(tabs[0]).mockReturnValueOnce(tabs[1]),
    );
    const { wrapper, fetcher, rows, save, local } = await render();
    const empty = { ...item, mode: 'unpublished', memberId: undefined };
    rows.mockImplementation(() =>
      json({ items: [empty, { ...other, status: 'ready' }] }),
    );
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    const send = fetcher.getMockImplementation()!;
    const waiting: { signal: AbortSignal; finish: () => void }[] = [];
    fetcher.mockImplementation(async (input, init) => {
      const address = String(input);
      if (!address.endsWith('/open')) return send(input, init);
      await new Promise<void>((resolve) =>
        waiting.push({ signal: init!.signal!, finish: resolve }),
      );
      return send(base + '/' + item.instanceId + '/open', init);
    });
    await wrapper.findAll('[data-manage-agent]')[1].trigger('click');
    await flushPromises();
    await wrapper.findAll('[data-agent-access]')[0].trigger('click');
    await flushPromises();
    button('[data-setup-sharing]').click();
    await flushPromises();
    expect(waiting).toHaveLength(2);
    button('.admin-detail-drawer .el-drawer__close-btn').click();
    await flushPromises();
    expect(local.currentRoute.value.query.instanceId).toBeUndefined();
    expect(waiting[0].signal.aborted).toBe(false);
    expect(waiting[1].signal.aborted).toBe(true);
    expect(tabs[0].close).not.toHaveBeenCalled();
    expect(tabs[1].close).toHaveBeenCalledOnce();
    for (const attempt of waiting) attempt.finish();
    await flushPromises();
    expect(tabs[0].location.replace).toHaveBeenCalledOnce();
    expect(tabs[1].location.replace).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it('opens the real maintenance flow from an unassigned drawer and reads shared mode back before adding anyone', async () => {
    const tab = {
      opener: {},
      closed: false,
      close: vi.fn(),
      location: { href: 'about:blank', replace: vi.fn() },
    };
    const popup = vi.fn(() => tab);
    vi.stubGlobal('open', popup);
    const { wrapper, rows, save, calls, local } = await render(item.instanceId);
    expect(document.querySelector('[data-setup-sharing]')).toBeNull();
    const empty = { ...item, mode: 'unpublished', memberId: undefined };
    rows.mockImplementation(() => json({ items: [empty] }));
    button('[data-refresh-access]').click();
    await flushPromises();
    expect(popup).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('开启多用户');
    button('[data-agent-member]').click();
    await flushPromises();
    expect(button('[data-agent-grant]').disabled).toBe(false);
    button('[data-setup-sharing]').click();
    await flushPromises();
    expect(popup).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).toHaveBeenCalledOnce();
    const request = calls().find(
      ({ url }) => url.pathname === base + '/' + item.instanceId + '/open',
    );
    expect(request?.init?.body).toBe(
      JSON.stringify({ accessVersion: item.accessVersion }),
    );
    expect(new Headers(request?.init?.headers).get('X-Auriga-CSRF')).toBe(
      'test',
    );
    expect(button('[data-agent-grant]').disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
    const shared = {
      ...empty,
      mode: 'shared',
      accessVersion: 'b'.repeat(64),
      sharedMemberIds: [],
    };
    rows.mockImplementation(() => json({ items: [shared] }));
    button('[data-refresh-access]').click();
    await flushPromises();
    expect(document.body.textContent).toContain('还没有成员');
    expect(document.querySelector('[data-setup-sharing]')).toBeNull();
    expect(button('[data-agent-grant]').disabled).toBe(true);
    expect(local.currentRoute.value.query).toEqual({
      instanceId: item.instanceId,
    });
    button('[data-agent-member]').click();
    await flushPromises();
    button('[data-agent-grant]').click();
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    await confirm();
    expect(save).toHaveBeenCalledTimes(1);
    const writes = calls().filter(
      ({ url, init }) =>
        init?.method === 'POST' &&
        /\/(members|access|sharing)$/.test(url.pathname),
    );
    expect(writes.map(({ url }) => url.pathname)).toEqual([
      base + '/' + item.instanceId + '/members',
    ]);
    expect(JSON.parse(String(writes[0].init?.body))).toMatchObject({
      memberId: member.id,
      accessVersion: shared.accessVersion,
    });
    wrapper.unmount();
  });

  it('explains a blocked maintenance popup in the drawer and never issues a grant or opens an unavailable agent', async () => {
    const popup = vi.fn(() => null);
    vi.stubGlobal('open', popup);
    const { wrapper, rows, calls, save } = await render(item.instanceId, [
      permission,
    ]);
    const empty = { ...item, mode: 'unpublished', memberId: undefined };
    rows.mockImplementation(() => json({ items: [empty] }));
    button('[data-refresh-access]').click();
    await flushPromises();
    button('[data-setup-sharing]').click();
    await flushPromises();
    expect(
      document.querySelector('[data-access-open-error]')?.textContent,
    ).toContain('允许弹窗');
    expect(document.querySelector('[data-agent-grant]')).toBeNull();
    rows.mockImplementation(() =>
      json({ items: [{ ...empty, status: 'unavailable' }] }),
    );
    button('[data-refresh-access]').click();
    await flushPromises();
    expect(button('[data-setup-sharing]').disabled).toBe(true);
    button('[data-setup-sharing]').click();
    expect(popup).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(calls().every(({ init }) => init?.method === 'GET')).toBe(true);
    wrapper.unmount();
  });

  it('refreshing the drawer rechecks member access and clears an unconfirmed selection', async () => {
    const rights = [permission, 'org.members.read'];
    const { wrapper, save } = await render(item.instanceId, rights);
    button('[data-agent-member]:not(:disabled)').click();
    await flushPromises();
    expect(button('[data-agent-grant]').disabled).toBe(false);
    rights.pop();
    button('[data-refresh-access]').click();
    await flushPromises();
    expect(document.querySelector('[data-agent-member]')).toBeNull();
    expect(document.querySelector('[data-agent-grant]')).toBeNull();
    expect(document.body.textContent).not.toContain('Carol');
    expect(document.body.textContent).toContain('org.members.read');
    rights.push('org.members.read');
    button('[data-refresh-access]').click();
    await flushPromises();
    expect(button('[data-agent-grant]').disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('opens a maintenance tab using the administrative CSRF client and current version', async () => {
    const tab = {
      opener: {},
      closed: false,
      close: vi.fn(),
      location: { href: 'about:blank', replace: vi.fn() },
    };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    const { wrapper, calls, rows } = await render(undefined, [permission]);
    const name = '\u{20000}'.repeat(128);
    rows.mockReturnValueOnce(json({ items: [{ ...item, name }, other] }));
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain(name);
    expect(wrapper.text()).toContain(other.name);
    await wrapper.get('[data-manage-agent]').trigger('click');
    await flushPromises();
    const post = calls().find(
      ({ url }) => url.pathname === base + '/' + item.instanceId + '/open',
    )!;
    expect(post.init?.body).toBe(
      JSON.stringify({ accessVersion: item.accessVersion }),
    );
    expect(new Headers(post.init?.headers).get('X-Auriga-CSRF')).toBe('test');
    expect(post.init?.credentials).toBe('same-origin');
    expect(tab.location.replace).toHaveBeenCalledExactlyOnceWith(
      'https://portal.example.com/i/01900000-0000-7000-8000-000000000001/',
    );
    wrapper.unmount();
  });
  it('uses an IP session CSRF token and explicit null when revoking access', async () => {
    document
      .querySelector('meta[name=auriga-access-mode]')!
      .setAttribute('content', 'ip');
    const { wrapper, calls, rows, save } = await render(item.instanceId, [
      permission,
    ]);
    button('[data-agent-revoke]').click();
    rows.mockReturnValueOnce(
      json({
        items: [
          {
            ...item,
            mode: 'unpublished',
            memberId: undefined,
            accessVersion: 'c'.repeat(64),
          },
        ],
      }),
    );
    await confirm();
    const registration = calls().find(({ url }) =>
      url.pathname.endsWith('/csrf-tokens'),
    )!;
    const post = calls().find(
      ({ url }) => url.pathname === changes(item.instanceId),
    )!;
    const token = JSON.parse(String(registration.init?.body)).token;
    expect(token).not.toBe('test');
    expect(new Headers(post.init?.headers).get('X-Auriga-CSRF')).toBe(token);
    expect(save).toHaveBeenCalledExactlyOnceWith({
      accessVersion: item.accessVersion,
      memberId: null,
    });
    expect(wrapper.text()).toContain('已更新');
    wrapper.unmount();
  });
  it('does not auto-select any row for a missing or repeated identifier', async () => {
    const { wrapper, local, save } = await render('missing');
    expect(wrapper.text()).toContain('找不到');
    await local.replace({
      path,
      query: { instanceId: [item.instanceId, item.instanceId] },
    });
    await flushPromises();
    expect(document.body.querySelector('[data-agent-revoke]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it('does not replay an uncertain write after a failed readback or retry', async () => {
    const { wrapper, rows, save } = await render(item.instanceId, [permission]);
    button('[data-agent-revoke]').click();
    rows.mockReturnValueOnce(problem('common.unavailable', 503));
    await confirm();
    expect(wrapper.text()).toContain('已提交');
    expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(1);
    expect(rows).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });
  it('requires the exact permission before reading or opening a linked instance', async () => {
    const { wrapper, rows, calls } = await render(item.instanceId, [
      'workspace.*',
      'org.members.read',
    ]);
    expect(rows).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain(permission);
    expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
    expect(calls().every(({ url }) => url.pathname === '/api/org/v1/me')).toBe(
      true,
    );
    wrapper.unmount();
  });
  it.each(['zh-CN', 'en'] as const)(
    'explains personal directory retention when reassigning in %s',
    async (locale) => {
      const { wrapper, save } = await render(
        item.instanceId,
        undefined,
        locale,
      );
      try {
        button('[data-agent-member]:not(:disabled)').click();
        await flushPromises();
        button('[data-agent-grant]').click();
        await flushPromises();
        const copy = document.body.textContent!;
        expect(copy).toContain(
          locale === 'zh-CN'
            ? '新使用人将继承该 Agent 的原工作区、已安装插件与历史会话'
            : "The new user will inherit the agent's existing workspace, installed plugins, and conversation history",
        );
        expect(save).not.toHaveBeenCalled();
      } finally {
        wrapper.unmount();
      }
    },
  );
  it('grants one active member after confirmation without requiring step-up', async () => {
    const { wrapper, calls, save, rows } = await render(other.instanceId);
    try {
      expect(document.body.textContent).not.toContain('Bob');
      expect(
        calls()
          .find(({ url }) => url.pathname.endsWith('/members'))
          ?.url.searchParams.get('status'),
      ).toBe('active');
      button('[data-agent-member]').click();
      await flushPromises();
      button('[data-agent-grant]').click();
      await flushPromises();
      expect(document.body.textContent).toContain('不删除');
      expect(save).not.toHaveBeenCalled();
      rows.mockReturnValueOnce(
        json({
          items: [
            {
              ...other,
              mode: 'personal',
              memberId: member.id,
              accessVersion: 'c'.repeat(64),
            },
          ],
        }),
      );
      await confirm();
      expect(save).toHaveBeenCalledTimes(1);
      for (const [body] of save.mock.calls)
        expect(body).toEqual({
          accessVersion: other.accessVersion,
          memberId: member.id,
        });
      const posts = calls().filter(
        ({ url }) => url.pathname === changes(other.instanceId),
      );
      expect(posts).toHaveLength(1);
      expect(
        posts.every(
          ({ init }) =>
            new Headers(init?.headers).get('X-Auriga-CSRF') === 'test',
        ),
      ).toBe(true);
      expect(rows).toHaveBeenCalledTimes(2);
      expect(wrapper.text()).toContain('已更新');
    } finally {
      wrapper.unmount();
    }
  });
  it('permits revocation without member discovery, and requires refresh on a stale version', async () => {
    const { wrapper, save, calls, rows } = await render(item.instanceId, [
      permission,
    ]);
    expect(document.body.textContent).toContain('org.members.read');
    expect(
      calls().some(({ url }) => url.pathname.includes('/admin/members')),
    ).toBe(false);
    button('[data-agent-revoke]').click();
    await flushPromises();
    expect(document.body.textContent).toContain(
      '保留该 Agent 的工作区、插件与历史会话',
    );
    expect(document.body.textContent).toContain('不删除');
    save.mockReturnValueOnce(problem('common.precondition_failed', 412));
    await confirm();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      memberId: null,
      accessVersion: item.accessVersion,
    });
    expect(wrapper.text()).toContain('刷新');
    expect(wrapper.text()).not.toContain('DO-NOT-RENDER');
    expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    expect(rows).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it('rechecks permissions when confirming and never writes after losing access', async () => {
    const permissions = [permission, 'org.members.read'];
    const { wrapper, save } = await render(item.instanceId, permissions);
    button('[data-agent-revoke]').click();
    permissions.length = 0;
    await confirm();
    expect(save).not.toHaveBeenCalled();
    expect(wrapper.find('[data-manage-agent]').exists()).toBe(false);
    wrapper.unmount();
  });
  it('never mounts the retired runtime or probes its access, even when configuration is absent', async () => {
    const { calls } = backend();
    for (const p of [
      '/instances',
      '/runtime/headquarters',
      '/runtime/maintenance',
      '/instances/migration',
      '/nodes',
    ]) {
      await router.push(p);
      expect(
        router.currentRoute.value.matched.at(-1)?.components?.default,
      ).toBe(WorkflowUnavailableView);
    }
    await router.push('/members/' + member.id);
    expect(router.currentRoute.value.path).toBe('/members');
    const wrapper = mount(AdminLayout, {
      global: {
        plugins: [router, createAurigaI18n()],
        stubs: { RouterView: true },
      },
    });
    await flushPromises();
    expect(wrapper.find('a[href="/runtime/agents"]').exists()).toBe(true);
    expect(
      calls().some(({ url }) => url.pathname.includes('/headquarters/')),
    ).toBe(false);
    wrapper.unmount();
    cleanMeta();
    await router.push('/runtime/headquarters');
    expect(router.currentRoute.value.matched.at(-1)?.components?.default).toBe(
      WorkflowUnavailableView,
    );
    await router.push('/runtime/agents');
    expect(router.currentRoute.value.path).toBe('/runtime/agents');
    expect(
      calls().some(({ url }) => url.pathname.includes('/headquarters/')),
    ).toBe(false);
  });
});
