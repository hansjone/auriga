import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { orgRouter } from './orgRouter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, type Component } from 'vue';
import ElementPlus from 'element-plus';
import { createAurigaI18n, type Member, type OrgPaths } from '@auriga/shared';
import { apiClient, bindApiRouter } from '../src/api';
import { orgAdminApi, type Group, type Invitation } from '../src/admin/orgApi';
import { rolesApi, type Role } from '../src/admin/rolesApi';
import InvitationsView from '../src/views/InvitationsView.vue';
import GroupsView from '../src/views/GroupsView.vue';

const groupId = '01900000-0000-7000-8000-000000000001';
const memberId = '01900000-0000-7000-8000-000000000002';
const invitationId = '01900000-0000-7000-8000-000000000003';
const parentId = '01900000-0000-7000-8000-000000000004';
const tenantId = '01900000-0000-7000-8000-000000000005';
const timestamp = '2026-10-24T00:00:00Z';
const credential = 'invitation-example-credential';
const permissionsAll = [
  'org.roles.read',
  'org.invitations.read',
  'org.invitations.write',
  'org.groups.read',
  'org.groups.write',
  'org.members.read',
];
type Membership =
  OrgPaths['/me']['get']['responses']['200']['content']['application/json'];
const invitationRoles: Role[] = [
  {
    id: 'member-role',
    key: 'member',
    name: { en: 'Member', zh: '普通成员' },
    builtin: true,
    permissions: [],
    bindingCount: 0,
  },
  {
    id: 'custom-role',
    key: 'reader',
    name: { en: 'Reader', zh: '只读角色' },
    builtin: false,
    permissions: ['org.members.read'],
    bindingCount: 0,
  },
  {
    id: 'owner-role',
    key: 'owner',
    name: { en: 'Owner', zh: '所有者' },
    builtin: true,
    permissions: ['system.write'],
    bindingCount: 1,
  },
];
let permissions: string[];
let invitations: Invitation[];
let groups: Group[];
let members: Member[];
let calls: { path: string; method: string; init: RequestInit }[];
let wrapper: VueWrapper | undefined;
let clipboardWrite: ReturnType<typeof vi.fn>;
let returnedUrl: string;
let fail:
  { path: string; method: string; status: number; code: string } | undefined;
let intercept:
  | ((path: string, init: RequestInit) => Promise<Response> | undefined)
  | undefined;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const noContent = () => new Response(null, { status: 204 });
const writes = () => calls.filter((call) => call.method !== 'GET');

beforeEach(() => {
  vi.spyOn(rolesApi, 'list').mockResolvedValue({ items: invitationRoles });
  permissions = [...permissionsAll];
  calls = [];
  fail = undefined;
  intercept = undefined;
  returnedUrl = `https://portal.example.com/invite/${credential}`;
  invitations = [
    {
      id: invitationId,
      status: 'active',
      memberType: 'member',
      roleIds: [],
      groupIds: [],
      providerIds: [],
      uses: 0,
      maxUses: 1,
      expiresAt: '2026-10-31T00:00:00Z',
      createdBy: memberId,
      createdAt: timestamp,
    },
  ];
  groups = [
    {
      id: groupId,
      name: 'Engineering',
      description: 'Example group',
      source: 'manual',
      memberCount: 1,
      createdAt: timestamp,
    },
    {
      id: parentId,
      name: 'Example parent',
      source: 'manual',
      memberCount: 0,
      createdAt: timestamp,
    },
  ];
  members = [
    {
      id: memberId,
      displayName: 'Alice',
      email: 'alice@example.com',
      memberType: 'member',
      status: 'active',
      roleKeys: ['member'],
      groupIds: [],
      createdAt: timestamp,
    },
  ];
  document.head.innerHTML = '<meta name="auriga-access-mode" content="domain">';
  document.cookie = 'auriga_csrf=example-csrf; path=/';
  apiClient.resetSession();
  clipboardWrite = vi.fn().mockResolvedValue(undefined);
  const clipboard = { writeText: clipboardWrite };
  vi.stubGlobal(
    'navigator',
    new Proxy(navigator, {
      get(target, key) {
        return key === 'clipboard'
          ? clipboard
          : Reflect.get(target, key, target);
      },
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), location.href);
      const path = url.pathname + url.search;
      const method = init.method || 'GET';
      calls.push({ path, method, init });
      const custom = intercept?.(path, init);
      if (custom) return custom;
      if (fail?.path === path && fail.method === method)
        return json(
          {
            status: fail.status,
            code: fail.code,
            title: 'Rejected',
            detail: 'Sensitive detail must not be displayed',
          },
          fail.status,
        );
      if (path === '/api/org/v1/me') {
        const body: Membership = {
          member: members[0],
          tenant: {
            id: tenantId,
            displayName: 'Example',
            slug: 'example',
            locale: 'zh-CN',
            hosts: [],
            createdAt: timestamp,
          },
          permissions,
        };
        return json(body);
      }
      if (path === '/api/org/v1/admin/invitations' && method === 'POST')
        return json(
          {
            ...invitations[0],
            ...JSON.parse(String(init.body)),
            code: credential,
            url: returnedUrl,
          },
          201,
        );
      if (path.startsWith('/api/org/v1/admin/invitations?'))
        return json({
          items: invitations.filter(
            (item) =>
              !url.searchParams.get('status') ||
              item.status === url.searchParams.get('status'),
          ),
        });
      if (
        path === `/api/org/v1/admin/invitations/${invitationId}` &&
        method === 'DELETE'
      ) {
        invitations = invitations.map((item) => ({
          ...item,
          status: 'revoked',
        }));
        return noContent();
      }
      if (path === '/api/org/v1/admin/groups') {
        if (method === 'POST') {
          const body = JSON.parse(String(init.body));
          const group = {
            id: '01900000-0000-7000-8000-000000000006',
            ...body,
            source: 'manual',
            memberCount: 0,
            createdAt: timestamp,
          };
          groups.push(group);
          return json(group, 201);
        }
        return json({ items: groups });
      }
      const group = groups.find(
        (item) => path === `/api/org/v1/admin/groups/${item.id}`,
      );
      if (group) {
        if (method === 'PATCH') {
          Object.assign(group, JSON.parse(String(init.body)));
          return json(group);
        }
        if (method === 'DELETE') {
          groups = groups.filter((item) => item.id !== group.id);
          return noContent();
        }
        return json(group);
      }
      if (path.match(/\/groups\/[^/]+\/members\?/))
        return json({
          items: members.filter((item) =>
            item.groupIds.includes(url.pathname.split('/')[6]),
          ),
        });
      if (path.startsWith('/api/org/v1/admin/members?'))
        return json({ items: members });
      if (path === `/api/org/v1/admin/groups/${groupId}/members/${memberId}`) {
        members[0].groupIds = method === 'PUT' ? [groupId] : [];
        groups[0].memberCount = method === 'PUT' ? 1 : 0;
        return noContent();
      }
      throw new Error(`Unexpected request ${method} ${path}`);
    }),
  );
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.cookie = 'auriga_csrf=; Max-Age=0; path=/';
});
async function render(component: Component, locale: 'zh-CN' | 'en' = 'zh-CN') {
  wrapper = mount(component, {
    attachTo: document.body,
    global: {
      plugins: [
        await orgRouter(component === GroupsView ? '/groups' : '/invitations'),
        createAurigaI18n(locale),
        ElementPlus,
      ],
    },
  });
  await flushPromises();
  return wrapper;
}
async function click(label: string) {
  const matches = wrapper!
    .findAll('button')
    .filter(
      (item) =>
        item.text() === label || item.attributes('aria-label') === label,
    );
  // Prefer the real DOM disabled flag — attribute "" is still disabled.
  const button =
    matches.find((item) => !(item.element as HTMLButtonElement).disabled) ??
    matches[0];
  expect(button, label).toBeDefined();
  await button!.trigger('click');
  await flushPromises();
}
async function confirm() {
  await wrapper!.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
}
async function choose(label: string, value: string | string[]) {
  const select = wrapper!
    .findAllComponents({ name: 'ElSelect' })
    .find((item) => item.props('ariaLabel') === label);
  expect(select, label).toBeDefined();
  select!.vm.$emit('update:modelValue', value);
  await flushPromises();
}
function expectOnlyOrgTabLinks() {
  expect(wrapper!.find('.org-module__body a').exists()).toBe(false);
  expect(wrapper!.findAll('a').map((a) => a.attributes('href'))).toEqual([
    '/members',
    '/invitations',
    '/groups',
    '/roles',
  ]);
}
async function createInvitation() {
  await click('创建成员邀请');
  await wrapper!.findAll('form').at(-1)!.trigger('submit');
  await flushPromises();
  await confirm();
}

describe('invitation management', () => {
  it.each([true, false])(
    'links to redemptions only for exact audit readers (%s)',
    async (allowed) => {
      permissions.push(allowed ? 'audit.events.read' : 'audit.*');
      const router = await orgRouter('/invitations');
      wrapper = mount(InvitationsView, {
        global: { plugins: [router, createAurigaI18n('zh-CN'), ElementPlus] },
      });
      await flushPromises();
      expect(
        wrapper.find('a[href="/audit?action=org.invitation.redeem"]').exists(),
      ).toBe(allowed);
    },
  );
  it('opens the active invitations filter from the dashboard', async () => {
    const router = await orgRouter('/invitations?status=active');
    const read = vi.spyOn(orgAdminApi, 'invitations');
    wrapper = mount(InvitationsView, {
      global: { plugins: [router, createAurigaI18n('zh-CN'), ElementPlus] },
    });
    await flushPromises();
    expect(read.mock.calls[0][0]).toBe('active');
    await choose('全部状态', '');
    expect(router.currentRoute.value.fullPath).toBe('/invitations');
    expect(read.mock.calls.at(-1)?.[0]).toBeUndefined();
    await choose('全部状态', 'expired');
    expect(router.currentRoute.value.query.status).toBe('expired');
    expect(read.mock.calls.at(-1)?.[0]).toBe('expired');
    expect(read).toHaveBeenCalledTimes(3);
    await router.push('/invitations?status=active&from=overview#list');
    await flushPromises();
    expect(read.mock.calls.at(-1)?.[0]).toBe('active');
    await choose('全部状态', '');
    expect(router.currentRoute.value.query).toEqual({ from: 'overview' });
    expect(router.currentRoute.value.hash).toBe('#list');
    await router.push('/invitations?status=active&status=revoked');
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(5);
    await router.push('/invitations/?status=expired');
    await flushPromises();
    expect(read.mock.calls.at(-1)?.[0]).toBe('expired');
    await wrapper!.get('[data-reset-status]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/invitations/');
    expect(read.mock.calls.at(-1)?.[0]).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(7);
    expect(writes()).toHaveLength(0);
  });
  it('submits the chosen external type and multiple initial roles', async () => {
    await render(InvitationsView);
    await click('创建成员邀请');
    await choose('成员类型', 'external');
    await choose('初始角色', ['member-role', 'custom-role']);
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    expect(JSON.parse(String(writes()[0].init.body))).toMatchObject({
      memberType: 'external',
      roleIds: ['member-role', 'custom-role'],
    });
  });
  it('blocks unavailable defaults instead of silently inviting with no role', async () => {
    vi.mocked(rolesApi.list).mockResolvedValue({ items: [] });
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).toContain('普通成员角色不可用');
  });
  it('blocks role option failures and supports an explicit retry', async () => {
    vi.mocked(rolesApi.list).mockRejectedValueOnce(new Error('unavailable'));
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
    await click('重新加载选项');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    expect(writes()).toHaveLength(1);
  });
  it('requires role-read and disables roles exceeding the operator permissions', async () => {
    await render(InvitationsView);
    await click('创建成员邀请');
    const select = wrapper!
      .findAllComponents({ name: 'ElSelect' })
      .find((s) => s.props('ariaLabel') === '初始角色')!;
    expect(select.props('options')).toContainEqual(
      expect.objectContaining({ value: 'owner-role', disabled: true }),
    );
    select.vm.$emit('update:modelValue', ['owner-role']);
    await flushPromises();
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
  });
  it('does not fetch roles or submit defaults without role-read', async () => {
    permissions = permissions.filter((p) => p !== 'org.roles.read');
    await render(InvitationsView);
    await click('创建成员邀请');
    expect(rolesApi.list).not.toHaveBeenCalled();
    expect(wrapper!.text()).toContain(
      '创建邀请需要角色查看权限（org.roles.read）',
    );
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
  });
  it('does not expand wildcard invitation permissions', async () => {
    permissions = ['*'];
    await render(InvitationsView);
    expect(rolesApi.list).not.toHaveBeenCalled();
    expect(
      wrapper!.findAll('button').some((b) => b.text() === '创建成员邀请'),
    ).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it.each([
    'https://portal.example.com:9443/team/invite/example%2Bcode?source=invitation',
    'http://192.0.2.10:8080/invite/example-code',
    'http://192.0.2.10:8080/portal/path/invite/example-code',
  ])(
    'copies the exact official invitation URL %s without deriving it from the admin origin',
    async (value) => {
      returnedUrl = value;
      await render(InvitationsView);
      await createInvitation();
      expect(wrapper!.get('[data-testid="invitation-url"]').text()).toBe(value);
      await click('复制邀请链接');
      expect(clipboardWrite).toHaveBeenLastCalledWith(value);
      expectOnlyOrgTabLinks();
      expect(location.href).not.toContain(credential);
      expect(clipboardWrite).toHaveBeenCalledTimes(1);
      expect(wrapper!.text()).not.toContain(credential);
      expect(wrapper!.text()).not.toContain('复制邀请凭据');
      await click('关闭');
      expect(wrapper!.text()).not.toContain(value);
      expect(wrapper!.text()).not.toContain(credential);
    },
  );
  it('clears the invitation URL on explicit refresh and on starting another invitation', async () => {
    await render(InvitationsView);
    await createInvitation();
    await click('刷新');
    expect(wrapper!.text()).not.toContain(returnedUrl);
    await createInvitation();
    await click('创建成员邀请');
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
  });
  it('clears the result when a filter changes or an invitation is revoked', async () => {
    await render(InvitationsView);
    await createInvitation();
    await choose('全部状态', 'active');
    expect(wrapper!.text()).not.toContain(returnedUrl);
    await createInvitation();
    await click('撤销邀请');
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
  });
  it('clears the invitation link if the post-create membership check fails', async () => {
    let created = false;
    let checked = false;
    intercept = (path, init) => {
      if (path === '/api/org/v1/admin/invitations' && init.method === 'POST') {
        created = true;
        return Promise.resolve(
          json({ ...invitations[0], code: credential, url: returnedUrl }, 201),
        );
      }
      if (created && path === '/api/org/v1/me') {
        checked = true;
        return Promise.resolve(
          json(
            { status: 503, code: 'common.unavailable', title: 'Unavailable' },
            503,
          ),
        );
      }
    };
    await render(InvitationsView);
    await createInvitation();
    expect(checked).toBe(true);
    expect(writes()).toHaveLength(1);
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
    expect(wrapper!.text()).not.toContain('复制邀请链接');
  });
  it('preserves a one-time result after list failure and retries only GET without discarding it', async () => {
    let created = false;
    intercept = (path, init) => {
      if (path === '/api/org/v1/admin/invitations' && init.method === 'POST') {
        created = true;
        return Promise.resolve(
          json({ ...invitations[0], code: credential, url: returnedUrl }, 201),
        );
      }
      if (created && path.includes('/admin/invitations?'))
        return Promise.resolve(
          json(
            { status: 503, code: 'common.unavailable', title: 'Unavailable' },
            503,
          ),
        );
    };
    await render(InvitationsView);
    await createInvitation();
    expect(wrapper!.text()).toContain('勿重复提交');
    expect(wrapper!.text()).toContain(returnedUrl);
    intercept = undefined;
    const retry = wrapper!
      .findAllComponents({ name: 'ElDialog' })
      .at(-1)!
      .findAll('button')
      .find((button) => button.text() === '重试');
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    await flushPromises();
    expect(writes()).toHaveLength(1);
    expect(wrapper!.text()).toContain(returnedUrl);
    await click('复制邀请链接');
    expect(clipboardWrite).toHaveBeenLastCalledWith(returnedUrl);
  });
  it.each([401, 403])(
    'clears the invitation link when a result readback returns %s',
    async (status) => {
      let created = false;
      intercept = (path, init) => {
        if (
          path === '/api/org/v1/admin/invitations' &&
          init.method === 'POST'
        ) {
          created = true;
          return Promise.resolve(
            json(
              { ...invitations[0], code: credential, url: returnedUrl },
              201,
            ),
          );
        }
        if (created && path.includes('/admin/invitations?'))
          return Promise.resolve(
            json(
              {
                status,
                code:
                  status === 401
                    ? 'common.unauthenticated'
                    : 'common.forbidden',
                title: 'Denied',
              },
              status,
            ),
          );
      };
      await render(InvitationsView);
      await createInvitation();
      expect(wrapper!.text()).not.toContain(returnedUrl);
      expect(wrapper!.text()).not.toContain(credential);
      expect(
        wrapper!
          .findAll('[data-testid="invitation-url"]')
          .every((node) => node.text() === ''),
      ).toBe(true);
    },
  );
  it('reports unavailable trusted portal configuration without a fake result or automatic POST replay', async () => {
    fail = {
      path: '/api/org/v1/admin/invitations',
      method: 'POST',
      status: 503,
      code: 'common.unavailable',
    };
    await render(InvitationsView);
    await createInvitation();
    expect(wrapper!.text()).toContain('受信门户配置');
    expect(wrapper!.text()).not.toContain('邀请已创建');
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
    expect(writes()).toHaveLength(1);
  });
  it.each([
    'javascript:alert(1)',
    'data:text/html,<b>example</b>',
    '/invite/relative',
    `${location.origin}/invite/example-code`,
    'https://user@portal.example.com/invite/example-code',
  ])(
    'does not present an unsupported returned URL as a usable invitation: %s',
    async (value) => {
      returnedUrl = value;
      await render(InvitationsView);
      await createInvitation();
      expect(wrapper!.text()).toContain('未提供有效的邀请链接');
      expect(wrapper!.text()).not.toContain(value);
      expect(wrapper!.text()).not.toContain('邀请已创建');
      expectOnlyOrgTabLinks();
    },
  );
  it('keeps the link selectable when clipboard access fails and hides exception text', async () => {
    clipboardWrite.mockRejectedValue(
      new Error('example-private-clipboard-error'),
    );
    await render(InvitationsView);
    await createInvitation();
    await click('复制邀请链接');
    expect(wrapper!.text()).toContain('手动选择并复制');
    expect(wrapper!.get('[data-testid="invitation-url"]').text()).toBe(
      returnedUrl,
    );
    expect(wrapper!.text()).not.toContain('example-private-clipboard-error');
  });
  it('does not restore a cleared result or copy notice from a late clipboard response', async () => {
    let resolve!: () => void;
    clipboardWrite.mockImplementation(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    await render(InvitationsView);
    await createInvitation();
    await click('复制邀请链接');
    await click('关闭');
    resolve();
    await flushPromises();
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
    expect(wrapper!.text()).not.toContain('已复制');
  });
  it('ignores an old copy failure even if a new creation returns the same credential', async () => {
    let reject!: (e: Error) => void;
    clipboardWrite.mockImplementationOnce(
      () =>
        new Promise((_done, fail) => {
          reject = fail;
        }),
    );
    await render(InvitationsView);
    await createInvitation();
    await click('复制邀请链接');
    await click('关闭');
    await createInvitation();
    reject(new Error('old-copy'));
    await flushPromises();
    expect(wrapper!.text()).not.toContain('无法访问剪贴板');
    expect(wrapper!.text()).toContain(returnedUrl);
  });
  it('does not save a creation response that arrives after results were cleared', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path, init) =>
      path === '/api/org/v1/admin/invitations' && init.method === 'POST'
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    wrapper!.findAllComponents({ name: 'ElDialog' }).at(-1)!.vm.$emit('close');
    await flushPromises();
    resolve(
      json({ ...invitations[0], code: credential, url: returnedUrl }, 201),
    );
    await flushPromises();
    expect(wrapper!.text()).not.toContain(returnedUrl);
    expect(wrapper!.text()).not.toContain(credential);
  });
  it('uses English link and copy labels', async () => {
    await render(InvitationsView, 'en');
    await click('Create invitation');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    expect(wrapper!.text()).toContain('One-time invitation link');
    await click('Copy invitation link');
    expect(clipboardWrite).toHaveBeenLastCalledWith(returnedUrl);
  });
  it('shows just the full link and expiry for a default member invitation', async () => {
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!
      .get('input[aria-label="邮箱"]')
      .setValue('alice@example.com');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({
      memberType: 'member',
      maxUses: 1,
      roleIds: ['member-role'],
      groupIds: [],
      providerIds: [],
      email: 'alice@example.com',
    });
    expect(new Headers(writes()[0].init.headers).get('X-Auriga-CSRF')).toBe(
      'example-csrf',
    );
    expect(wrapper!.find('[data-testid="invitation-code"]').exists()).toBe(
      false,
    );
    expect(wrapper!.text().split(credential)).toHaveLength(2);
    expect(wrapper!.text()).not.toContain('邀请凭据');
    expect(wrapper!.text()).toContain('只能使用一次');
    expect(
      wrapper!
        .get('[data-testid="invitation-expiry"] time')
        .attributes('datetime'),
    ).toBe(invitations[0]!.expiresAt);
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(wrapper!.get('[data-testid="invitation-url"]').text()).toBe(
      `https://portal.example.com/invite/${credential}`,
    );
    expectOnlyOrgTabLinks();
    expect(wrapper!.text()).toContain('没有发送邮件');
    expect(location.href).not.toContain(credential);
    expect(document.cookie).not.toContain(credential);
    expect(JSON.stringify(localStorage)).not.toContain(credential);
    expect(JSON.stringify(sessionStorage)).not.toContain(credential);
    await click('关闭');
    expect(wrapper!.text()).not.toContain(credential);
    await click('刷新');
    expect(wrapper!.text()).not.toContain(credential);
  });
  it('copies the full URL explicitly and clears it on unmount', async () => {
    await render(InvitationsView);
    await createInvitation();
    await click('复制邀请链接');
    expect(clipboardWrite).toHaveBeenCalledWith(returnedUrl);
    expect(wrapper!.text()).toContain('已复制');
    wrapper!.unmount();
    wrapper = undefined;
    expect(document.body.textContent).not.toContain(credential);
  });
  it('handles clipboard failure without echoing the failed value', async () => {
    clipboardWrite.mockRejectedValue(new Error(credential));
    await render(InvitationsView);
    await createInvitation();
    await click('复制邀请链接');
    expect(wrapper!.text()).toContain('无法访问剪贴板');
    await click('关闭');
    expect(wrapper!.text()).not.toContain(credential);
  });
  it('cancels creation without making a write', async () => {
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await wrapper!
      .getComponent({ name: 'ActionConfirm' })
      .findAll('button')[0]
      .trigger('click');
    await flushPromises();
    expect(writes()).toHaveLength(0);
  });
  it('filters status and uses opaque next/previous cursors', async () => {
    intercept = (path) => {
      if (path === '/api/org/v1/admin/invitations?limit=20')
        return Promise.resolve(
          json({ items: invitations, nextCursor: 'opaque+/cursor' }),
        );
      if (path.includes('cursor=opaque%2B%2Fcursor'))
        return Promise.resolve(
          json({ items: [{ ...invitations[0], status: 'used' }] }),
        );
    };
    await render(InvitationsView);
    await click('下一页');
    expect(wrapper!.text()).toContain('已用完');
    await click('上一页');
    expect(wrapper!.text()).toContain('可使用');
    await choose('全部状态', 'revoked');
    expect(calls.at(-1)?.path).toBe(
      '/api/org/v1/admin/invitations?limit=20&status=revoked',
    );
    expect(wrapper!.text()).toContain('没有符合当前状态的邀请');
    await wrapper!.get('[data-reset-status]').trigger('click');
    await flushPromises();
    expect(calls.at(-1)?.path).toBe('/api/org/v1/admin/invitations?limit=20');
    expect(wrapper!.text()).toContain('可使用');
    expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it('confirms revocation and rereads actual status', async () => {
    await render(InvitationsView);
    await click('撤销邀请');
    expect(
      wrapper!.getComponent({ name: 'ActionConfirm' }).props('message'),
    ).toBe(`确认撤销邀请「${invitationId}」？撤销后不能再用此邀请加入。`);
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(writes()[0].method).toBe('DELETE');
    expect(wrapper!.text()).toContain('已撤销');
    expect(
      wrapper!
        .findAll('button')
        .find((item) => item.text() === '撤销邀请')!
        .attributes('disabled'),
    ).toBeDefined();
  });
  it('names the invitation in English and cancels without revoking it', async () => {
    await render(InvitationsView, 'en');
    await click('Revoke invitation');
    const dialog = wrapper!.getComponent({ name: 'ActionConfirm' });
    expect(dialog.props('message')).toBe(
      `Revoke invitation “${invitationId}”? It can no longer be used to join.`,
    );
    await dialog
      .findAll('button')
      .find((button) => button.text() === 'Cancel')!
      .trigger('click');
    await flushPromises();
    expect(dialog.props('message')).toBeFalsy();
    expect(writes()).toHaveLength(0);
  });
  it('blocks a write after permission revocation', async () => {
    await render(InvitationsView);
    await click('撤销邀请');
    permissions = ['org.invitations.read'];
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).toContain('common.forbidden');
  });
  it('does not create twice while a response is pending', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path, init) =>
      path === '/api/org/v1/admin/invitations' && init.method === 'POST'
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    await confirm();
    expect(writes()).toHaveLength(1);
    resolve(
      json(
        {
          ...invitations[0],
          code: credential,
          url: `https://portal.example.com/invite/${credential}`,
        },
        201,
      ),
    );
    await flushPromises();
    expect(wrapper!.text()).toContain(credential);
  });
  it('rejects an old response after a status filter changes', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path) =>
      path === '/api/org/v1/admin/invitations?limit=20'
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(InvitationsView);
    await choose('全部状态', 'expired');
    resolve(json({ items: invitations }));
    await flushPromises();
    expect(wrapper!.text()).toContain('没有符合当前状态的邀请');
    expect(wrapper!.text()).not.toContain(invitationId);
  });
  it('discards a credential response received after navigation/unmount', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path, init) =>
      path.endsWith('/invitations') && init.method === 'POST'
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(InvitationsView);
    await click('创建成员邀请');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    wrapper!.unmount();
    wrapper = undefined;
    resolve(
      json(
        {
          ...invitations[0],
          code: credential,
          url: `https://portal.example.com/invite/${credential}`,
        },
        201,
      ),
    );
    await flushPromises();
    expect(document.body.textContent).not.toContain(credential);
  });
  it('does not replay a create when its following refresh fails', async () => {
    let creates = 0;
    intercept = (path, init) => {
      if (path.endsWith('/invitations') && init.method === 'POST') {
        ++creates;
        return Promise.resolve(
          json(
            {
              ...invitations[0],
              code: credential,
              url: 'https://portal.example.com/example',
            },
            201,
          ),
        );
      }
      if (creates && path.includes('/invitations?'))
        return Promise.resolve(
          json(
            { status: 503, code: 'common.unavailable', title: 'Unavailable' },
            503,
          ),
        );
    };
    await render(InvitationsView);
    await createInvitation();
    expect(creates).toBe(1);
    expect(wrapper!.text()).toContain('勿重复提交');
    expect(wrapper!.text()).toContain('https://portal.example.com/example');
    expect(wrapper!.text()).not.toContain(credential);
  });
});

describe('group management', () => {
  it('creates a group with confirmed name, description and selected parent', async () => {
    await render(GroupsView);
    await click('创建分组');
    await wrapper!.get('input[aria-label="名称"]').setValue('Example child');
    await wrapper!.get('textarea').setValue('Example description');
    await choose('父组', parentId);
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({
      name: 'Example child',
      description: 'Example description',
      parentId,
    });
    expect(wrapper!.text()).toContain('分组已保存');
  });
  it('edits a group through merge patch while excluding its descendants as parents', async () => {
    groups[1].parentId = groupId;
    await render(GroupsView);
    await click('详情');
    await click('修改分组');
    const parentSelect = wrapper!
      .findAllComponents({ name: 'ElSelect' })
      .find((item) => item.props('ariaLabel') === '父组')!;
    expect(
      parentSelect
        .findAllComponents({ name: 'ElOption' })
        .map((item) => item.props('value')),
    ).not.toContain(parentId);
    await wrapper!.get('input[aria-label="名称"]').setValue('Engineering B');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    expect(new Headers(writes()[0].init.headers).get('Content-Type')).toBe(
      'application/merge-patch+json',
    );
    expect(wrapper!.text()).toContain('Engineering B');
  });
  it('clears a parent with explicit null in the merge patch', async () => {
    groups[0].parentId = parentId;
    await render(GroupsView);
    await click('详情');
    await click('修改分组');
    expect(wrapper!.text()).toContain('解除父组不会改变成员已有的角色');
    const options = wrapper!
      .findAllComponents({ name: 'ElSelect' })
      .find((item) => item.props('ariaLabel') === '父组')!
      .findAllComponents({ name: 'ElOption' });
    expect(options.map((item) => item.props('value'))).toContain('');
    await choose('父组', '');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(
      wrapper!.getComponent({ name: 'ActionConfirm' }).props('message'),
    ).toContain('成员不会自动获得上级分组的角色');
    await confirm();
    expect(JSON.parse(String(writes()[0].init.body))).toMatchObject({
      parentId: null,
    });
  });
  it('reports group-not-empty and keeps the group after deletion is rejected', async () => {
    fail = {
      path: `/api/org/v1/admin/groups/${groupId}`,
      method: 'DELETE',
      status: 409,
      code: 'org.group_not_empty',
    };
    await render(GroupsView);
    await click('详情');
    await click('删除分组');
    expect(wrapper!.text()).toContain('分组角色绑定将一并删除');
    expect(wrapper!.text()).not.toContain('配额');
    await confirm();
    expect(wrapper!.text()).toContain('org.group_not_empty');
    expect(wrapper!.text()).not.toContain('分组已删除');
    expect(groups).toHaveLength(2);
  });
  it('deletes a group only after confirmation and refreshes the list', async () => {
    await render(GroupsView);
    await click('详情');
    await click('删除分组');
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(groups).toHaveLength(1);
    expect(wrapper!.text()).not.toContain('Engineering');
    expect(wrapper!.text()).toContain('分组已删除');
  });
  async function openMembers() {
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
  }
  const departmentPath = `/api/org/v1/admin/groups/${groupId}/departments`;
  const department = {
    id: 'engineering',
    name: '研发部',
    providerId: 'company',
    memberCount: 1,
    linked: false,
  };
  async function openDepartments() {
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('按部门添加');
  }
  it('links current and future department members with one confirmed rule change', async () => {
    intercept = (path, init) => {
      if (path === departmentPath)
        return Promise.resolve(
          init.method === 'POST'
            ? noContent()
            : json({
                items: [
                  department,
                  {
                    ...department,
                    id: 'sales',
                    name: '销售部',
                    memberCount: 0,
                  },
                ],
              }),
        );
    };
    await openDepartments();
    expect(wrapper!.text()).toContain('以后登录');
    const search = wrapper!.get('[aria-label="搜索部门"]');
    await search.setValue('研发');
    expect(wrapper!.findAll('.department')).toHaveLength(1);
    await wrapper!.get('.department input').setValue(true);
    await search.setValue('销售');
    await wrapper!.get('.department input').setValue(true);
    await click('关联所选部门（2）');
    expect(wrapper!.text()).toContain('研发部、销售部');
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ path: departmentPath, method: 'POST' });
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({
      departmentIds: ['engineering', 'sales'],
      linked: true,
    });
    expect(wrapper!.text()).toContain('部门关联已更新');
    expect(calls.some((c) => c.path.includes('/admin/members?'))).toBe(false);
  });
  it('distinguishes companies with the same department name at confirmation', async () => {
    intercept = (path) =>
      path === departmentPath
        ? Promise.resolve(
            json({
              items: [
                department,
                { ...department, id: 'second', providerId: 'other-company' },
              ],
            }),
          )
        : undefined;
    await openDepartments();
    await wrapper!.findAll('.department input')[1].setValue(true);
    await click('关联所选部门（1）');
    expect(wrapper!.text()).toContain('研发部 (other-company)');
    expect(writes()).toHaveLength(0);
  });
  it('marks department membership and confirms unlinking instead of removing individuals', async () => {
    members[0].groupIds = [groupId];
    members[0].viaDepartment = true;
    intercept = (path, init) =>
      path === departmentPath
        ? Promise.resolve(
            init.method === 'POST'
              ? noContent()
              : json({ items: [{ ...department, linked: true }] }),
          )
        : undefined;
    await openDepartments();
    expect(wrapper!.text()).toContain('随部门加入');
    expect(wrapper!.find('.department input').exists()).toBe(false);
    await click('解除关联');
    expect(wrapper!.text()).toContain('手动或通过其他部门');
    await confirm();
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({
      departmentIds: ['engineering'],
      linked: false,
    });
  });
  it('shows empty department guidance and keeps individual selection available', async () => {
    intercept = (path) =>
      path === departmentPath
        ? Promise.resolve(json({ items: [] }))
        : undefined;
    await openDepartments();
    expect(wrapper!.text()).toContain('首位成员扫码登录');
    await click('取消');
    await click('加入成员');
    expect(wrapper!.get('.member-picker').text()).toContain('Alice');
  });
  it('rechecks member read permission before linking a department', async () => {
    intercept = (path) =>
      path === departmentPath
        ? Promise.resolve(json({ items: [department] }))
        : undefined;
    await openDepartments();
    await wrapper!.get('.department input').setValue(true);
    await click('关联所选部门（1）');
    permissions = permissions.filter((p) => p !== 'org.members.read');
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.find('.departments').exists()).toBe(false);
  });
  it('loads immediately, marks existing members and retries only failed selections across pages', async () => {
    const bob = {
      ...members[0],
      id: 'bob',
      displayName: 'Bob',
      email: 'bob@example.com',
    };
    const joined = {
      ...bob,
      id: 'joined',
      displayName: 'Existing',
      groupIds: [groupId],
    };
    intercept = (path) => {
      if (path.startsWith('/api/org/v1/admin/members?'))
        return Promise.resolve(
          json(
            path.includes('cursor=next%2B%2F')
              ? { items: [bob] }
              : { items: [members[0], joined], nextCursor: 'next+/' },
          ),
        );
    };
    fail = {
      path: `/api/org/v1/admin/groups/${groupId}/members/bob`,
      method: 'PUT',
      status: 503,
      code: 'common.unavailable',
    };
    await openMembers();
    const picker = () => wrapper!.get('.member-picker');
    expect(picker().text()).toContain('已加入');
    const inputs = picker().findAll('input[type=checkbox]');
    expect(inputs[1].attributes('disabled')).toBeDefined();
    await inputs[0].setValue(true);
    await picker().get('button[aria-label="下一页"]').trigger('click');
    await flushPromises();
    await picker().get('input[type=checkbox]').setValue(true);
    expect(picker().text()).toContain('已选 2 人');
    await click('确认加入');
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(writes().map((c) => c.path.split('/').pop())).toEqual([
      memberId,
      'bob',
    ]);
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(wrapper!.text()).toContain('已加入 1 人');
    expect(picker().text()).toContain('已选 1 人');
    expect(wrapper!.text()).not.toContain('Sensitive detail');
    fail = undefined;
    intercept = (path) =>
      path.endsWith('/members/bob') ? Promise.resolve(noContent()) : undefined;
    await click('确认加入');
    await confirm();
    expect(writes().map((c) => c.path.split('/').pop())).toEqual([
      memberId,
      'bob',
      'bob',
    ]);
    expect(wrapper!.find('.member-picker').exists()).toBe(false);
    expect(wrapper!.get('[aria-label="分组成员"]').text()).toContain('Alice');
  });
  it('keeps earlier successes disabled on repeated partial retries', async () => {
    members.push({
      ...members[0],
      id: 'bob',
      displayName: 'Bob',
      email: 'bob@example.com',
    });
    fail = {
      path: `/api/org/v1/admin/groups/${groupId}/members/bob`,
      method: 'PUT',
      status: 503,
      code: 'common.unavailable',
    };
    await openMembers();
    for (const input of wrapper!.findAll('.member-picker input[type=checkbox]'))
      await input.setValue(true);
    for (let i = 0; i < 2; i++) {
      await click('确认加入');
      await confirm();
      expect(
        wrapper!
          .get('.member-picker input[type=checkbox]')
          .attributes('disabled'),
      ).toBeDefined();
    }
    expect(writes().map((c) => c.path.split('/').pop())).toEqual([
      memberId,
      'bob',
      'bob',
    ]);
  });
  it('retries a failed page on its original cursor and ignores stale responses after switching groups', async () => {
    let finish!: (response: Response) => void;
    intercept = (path) => {
      if (path.includes('cursor=after%2B'))
        return Promise.resolve(
          json(
            { status: 503, code: 'common.unavailable', title: 'Unavailable' },
            503,
          ),
        );
      if (path.includes('/admin/members?'))
        return Promise.resolve(json({ items: members, nextCursor: 'after+' }));
    };
    await openMembers();
    await wrapper!
      .get('.member-picker button[aria-label="下一页"]')
      .trigger('click');
    await flushPromises();
    expect(wrapper!.get('.member-picker').text()).not.toContain('Alice');
    intercept = (path) =>
      path.includes('cursor=after%2B')
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : undefined;
    await click('重新加载选项');
    expect(
      calls.filter((c) => c.path.includes('cursor=after%2B')),
    ).toHaveLength(2);
    const details = wrapper!
      .findAll('button')
      .filter((b) => b.text() === '详情');
    await details[1].trigger('click');
    await flushPromises();
    await click('分组成员');
    await click('加入成员');
    finish(json({ items: [{ ...members[0], displayName: 'Stale' }] }));
    await flushPromises();
    expect(wrapper!.get('.member-picker').text()).toContain('Alice');
    expect(wrapper!.text()).not.toContain('Stale');
  });
  it('drops selected people when a new search returns forbidden', async () => {
    await openMembers();
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    intercept = (path) =>
      path.includes('/admin/members?')
        ? Promise.resolve(
            json(
              { status: 403, code: 'common.forbidden', title: 'Denied' },
              403,
            ),
          )
        : undefined;
    const search = wrapper!.get('.member-picker input[aria-label="搜索成员"]');
    await search.setValue('Bob');
    await search.trigger('keydown.enter');
    await flushPromises();
    expect(wrapper!.text()).toContain('common.forbidden');
    expect(wrapper!.text()).not.toContain('Alice');
    expect(writes()).toHaveLength(0);
  });
  it('stops the batch when member read permission is revoked between writes', async () => {
    members.push({
      ...members[0],
      id: 'bob',
      displayName: 'Bob',
      email: 'bob@example.com',
    });
    await openMembers();
    for (const input of wrapper!.findAll('.member-picker input[type=checkbox]'))
      await input.setValue(true);
    intercept = (_, init) => {
      if (init.method === 'PUT')
        permissions = ['org.groups.read', 'org.groups.write'];
      return undefined;
    };
    await click('确认加入');
    await confirm();
    expect(writes()).toHaveLength(1);
    expect(wrapper!.text()).toContain('common.forbidden');
    expect(wrapper!.text()).not.toContain('Bob');
    expect(wrapper!.find('.member-picker').exists()).toBe(false);
  });
  it('selects a real member to add and confirms removal from a group', async () => {
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    await click('确认加入');
    await confirm();
    expect(writes()[0].path).toBe(
      `/api/org/v1/admin/groups/${groupId}/members/${memberId}`,
    );
    expect(writes()[0].method).toBe('PUT');
    expect(wrapper!.text()).toContain('Alice');
    await click('移出成员');
    await confirm();
    expect(writes()[1].method).toBe('DELETE');
    expect(members[0].groupIds).toEqual([]);
    expect(wrapper!.text()).toContain('已将成员移出分组。');
    expect(wrapper!.text()).not.toContain('正在重新读取');
    expect(wrapper!.text()).not.toContain('Alice');
    await click('基本信息');
    expect(wrapper!.text()).not.toContain('正在重新读取');
  });
  it('移出成员已提交但读回失败时只建议重读，不再次提交', async () => {
    members[0].groupIds = [groupId];
    groups[0].memberCount = 1;
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('移出成员');
    fail = {
      path: '/api/org/v1/admin/groups',
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    await confirm();
    expect(wrapper!.text()).toContain('已将成员移出分组。');
    expect(wrapper!.text()).toContain('刷新失败');
    expect(wrapper!.text()).not.toContain('正在重新读取');
    fail = undefined;
    await click('刷新');
    expect(wrapper!.text()).not.toContain('刷新失败');
    expect(writes().map((item) => item.method)).toEqual(['DELETE']);
  });
  it.each([503, 429, 0])(
    '移出后成员资格回读临时失败（%s），仅重读且仅展示一次原因',
    async (status) => {
      members[0].groupIds = [groupId];
      groups[0].memberCount = 1;
      await render(GroupsView);
      await click('详情');
      await click('分组成员');
      let saved = false;
      const code =
        status === 429 ? 'common.rate_limited' : 'common.unavailable';
      intercept = (path, init) => {
        if (init.method === 'DELETE') saved = true;
        if (!saved || path !== '/api/org/v1/me') return;
        if (!status) return Promise.reject(new TypeError('offline'));
        return Promise.resolve(json({ status, code, title: 'Failed' }, status));
      };
      await click('移出成员');
      await confirm();
      expect(wrapper!.text()).toContain('已将成员移出分组。');
      expect(wrapper!.text()).toContain('请重试读取，勿重复提交');
      if (status) expect(wrapper!.text().split(code)).toHaveLength(2);
      expect(wrapper!.text()).not.toContain('Alice');
      intercept = undefined;
      await click('刷新');
      expect(wrapper!.text()).not.toContain('刷新失败');
      expect(wrapper!.text()).not.toContain(code);
      expect(wrapper!.text()).toContain('Engineering');
      expect(writes().map((item) => item.method)).toEqual(['DELETE']);
    },
  );
  it('移出后失去读取权限，保留拒绝原因，恢复读取后清除过期提示', async () => {
    members[0].groupIds = [groupId];
    groups[0].memberCount = 1;
    const before = [...permissions];
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    intercept = (_, init) => {
      if (init.method === 'DELETE') permissions = [];
      return undefined;
    };
    await click('移出成员');
    await confirm();
    expect(wrapper!.text()).toContain('common.forbidden');
    expect(wrapper!.text()).not.toContain('Alice');
    expect(wrapper!.text()).not.toContain('刷新失败');
    permissions = before;
    await click('刷新');
    expect(wrapper!.text()).not.toContain('common.forbidden');
    expect(writes().map((item) => item.method)).toEqual(['DELETE']);
  });
  it('keeps candidate selection empty on option failure and supports retry', async () => {
    fail = {
      path: '/api/org/v1/admin/members?limit=20',
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
    expect(wrapper!.text()).toContain('选项加载失败');
    expect(
      wrapper!
        .findAll('button')
        .find((item) => item.text() === '确认加入')!
        .attributes('disabled'),
    ).toBeDefined();
    fail = undefined;
    await click('重新加载选项');
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    await click('确认加入');
    await confirm();
    expect(writes()).toHaveLength(1);
  });
  it('does not offer arbitrary IDs or member choices without member read permission', async () => {
    permissions = ['org.groups.read', 'org.groups.write'];
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    expect(wrapper!.text()).toContain('选择新成员需要成员查看权限');
    expect(calls.some((call) => call.path.includes('/admin/members?'))).toBe(
      false,
    );
    expect(
      wrapper!
        .findAll('button')
        .find((item) => item.text() === '加入成员')!
        .attributes('disabled'),
    ).toBeDefined();
    expect(wrapper!.text()).not.toContain('选择要加入的成员');
  });
  it('shows server grant rejection without claiming member addition', async () => {
    fail = {
      path: `/api/org/v1/admin/groups/${groupId}/members/${memberId}`,
      method: 'PUT',
      status: 403,
      code: 'org.grant_exceeds_own',
    };
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    await click('确认加入');
    await confirm();
    expect(wrapper!.text()).toContain('org.grant_exceeds_own');
    expect(members[0].groupIds).toEqual([]);
    expect(wrapper!.text()).not.toContain('已加入 1 人。');
  });
  it('distinguishes an empty group, an empty later page and an empty group list', async () => {
    let firstEmpty = false;
    intercept = (path) => {
      if (path.endsWith('/members?limit=20'))
        return Promise.resolve(
          json(
            firstEmpty
              ? { items: [] }
              : { items: [members[0]], nextCursor: 'empty-roster-page' },
          ),
        );
      if (path.includes('cursor=empty-roster-page'))
        return Promise.resolve(json({ items: [] }));
    };
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('下一页');
    expect(wrapper!.text()).toContain('当前页没有记录，请返回上一页');
    expect(wrapper!.text()).not.toContain('该分组暂无成员');
    firstEmpty = true;
    await click('上一页');
    expect(wrapper!.text()).toContain('该分组暂无成员');
    expect(wrapper!.text()).not.toContain('当前页没有记录，请返回上一页');
    expect(wrapper!.text()).not.toContain('还没有分组');
    expect(writes()).toHaveLength(0);
  });
  it('pages group members with opaque cursors', async () => {
    intercept = (path) => {
      if (path === `/api/org/v1/admin/groups/${groupId}/members?limit=20`)
        return Promise.resolve(
          json({ items: [members[0]], nextCursor: 'member+/cursor' }),
        );
      if (path.includes('cursor=member%2B%2Fcursor'))
        return Promise.resolve(
          json({ items: [{ ...members[0], displayName: 'Bob' }] }),
        );
    };
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('下一页');
    expect(wrapper!.text()).toContain('Bob');
    await click('上一页');
    expect(wrapper!.text()).toContain('Alice');
  });
  it('keeps mapped groups read-only', async () => {
    groups[0].source = 'mapped';
    await render(GroupsView);
    await click('详情');
    expect(wrapper!.text()).toContain('由身份源映射维护');
    expect(wrapper!.text()).not.toContain('修改分组');
    expect(wrapper!.text()).not.toContain('删除分组');
  });
  it('clears an old member selection after group changes', async () => {
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    const detailsButtons = wrapper!
      .findAll('button')
      .filter((button) => button.text() === '详情');
    await detailsButtons[1].trigger('click');
    await flushPromises();
    expect(wrapper!.get('section.details h2').text()).toBe('Example parent');
    await click('分组成员');
    expect(wrapper!.text()).not.toContain('选择要加入的成员');
    expect(
      wrapper!
        .findAll('button')
        .find((button) => button.text() === '加入成员')!
        .exists(),
    ).toBe(true);
  });
});

describe('permissions and API boundaries', () => {
  it('clears the invitation main list on read revocation while retaining the denial error', async () => {
    await render(InvitationsView);
    expect(wrapper!.text()).toContain(`${invitationId.slice(0, 8)}…`);
    await click('撤销邀请');
    permissions = [];
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).not.toContain(`${invitationId.slice(0, 8)}…`);
    expect(wrapper!.text()).toContain('common.forbidden');
  });
  it('clears group rows and details on read revocation while retaining the denial error', async () => {
    await render(GroupsView);
    await click('详情');
    await click('删除分组');
    permissions = [];
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).not.toContain('Engineering');
    expect(wrapper!.text()).toContain('common.forbidden');
  });
  it('does not add a selected member after member-read permission is revoked', async () => {
    await render(GroupsView);
    await click('详情');
    await click('分组成员');
    await click('加入成员');
    await wrapper!.get('.member-picker input[type=checkbox]').setValue(true);
    await click('确认加入');
    permissions = ['org.groups.read', 'org.groups.write'];
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).toContain('common.forbidden');
  });
  it('rejects a descendant parent before writing even if model state is changed directly', async () => {
    groups[1].parentId = groupId;
    await render(GroupsView);
    await click('详情');
    await click('修改分组');
    await choose('父组', parentId);
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).toContain('不能选择自身或下级分组');
  });
  it('renders group-list failure and retries without offering stale parent choices', async () => {
    fail = {
      path: '/api/org/v1/admin/groups',
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    await render(GroupsView);
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(
      wrapper!
        .findAll('button')
        .find((button) => button.text() === '创建分组')!
        .attributes('disabled'),
    ).toBeDefined();
    fail = undefined;
    await click('重试');
    expect(wrapper!.text()).toContain('Engineering');
  });
  it.each([InvitationsView, GroupsView])(
    'shows an empty list when the server returns no data',
    async (component) => {
      invitations = [];
      groups = [];
      await render(component);
      expect(wrapper!.text()).toContain(
        component === GroupsView ? '还没有分组' : '还没有成员邀请记录',
      );
      expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
      expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
    },
  );
  it.each([
    [InvitationsView, 'org.invitations.read'],
    [GroupsView, 'org.groups.read'],
  ] as const)(
    'renders read-only management without write actions',
    async (component, permission) => {
      permissions = [permission];
      await render(component);
      expect(wrapper!.text()).toContain('当前权限仅允许查看');
      expect(wrapper!.text()).not.toContain('创建成员邀请');
      expect(wrapper!.text()).not.toContain('创建分组');
    },
  );
  it.each([InvitationsView, GroupsView])(
    'does not fetch resources without read permission',
    async (component) => {
      permissions = [];
      await render(component);
      expect(calls.map((call) => call.path)).toEqual(['/api/org/v1/me']);
      expect(wrapper!.text()).toContain('common.forbidden');
      expect(wrapper!.text()).not.toContain('还没有成员邀请记录');
      expect(wrapper!.text()).not.toContain('还没有分组');
      expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
    },
  );
  it('clears group editing after write permission is revoked', async () => {
    await render(GroupsView);
    await click('创建分组');
    await wrapper!.get('input[aria-label="名称"]').setValue('Example');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    permissions = ['org.groups.read'];
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.text()).toContain('common.forbidden');
  });
  it('preserves the shared 401 redirect including returnTo', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/groups', component: GroupsView },
        { path: '/login', component: defineComponent({ template: '<div />' }) },
      ],
    });
    await router.push('/groups');
    bindApiRouter(router);
    fail = {
      path: '/api/org/v1/me',
      method: 'GET',
      status: 401,
      code: 'common.unauthenticated',
    };
    await render(GroupsView);
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.returnTo).toBe('/groups');
  });
  it('does not leak server error detail strings into invitation UI', async () => {
    fail = {
      path: '/api/org/v1/admin/invitations',
      method: 'POST',
      status: 503,
      code: 'common.unavailable',
    };
    await render(InvitationsView);
    await createInvitation();
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(wrapper!.text()).not.toContain('Sensitive detail');
    expect(writes()).toHaveLength(1);
  });
  it('shows the English filter reset only for successful invitation reads', async () => {
    permissions = ['org.invitations.read'];
    await render(InvitationsView, 'en');
    fail = {
      method: 'GET',
      path: '/api/org/v1/admin/invitations?limit=20&status=expired',
      status: 503,
      code: 'common.unavailable',
    };
    await choose('All statuses', 'expired');
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(wrapper!.text()).not.toContain('No invitations');
    expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
    fail = undefined;
    await choose('All statuses', 'revoked');
    expect(wrapper!.text()).toContain('No invitations match this status.');
    const reset = wrapper!.get('[data-reset-status]');
    expect(reset.text()).toBe('Show all invitations');
    await reset.trigger('click');
    await flushPromises();
    expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
    expect(calls.at(-1)?.path).toBe('/api/org/v1/admin/invitations?limit=20');
    expect(writes()).toHaveLength(0);
  });
  it.each([true, false])(
    'clears only the membership read failure on a later successful filter (initial=%s)',
    async (initial) => {
      if (!initial) await render(InvitationsView);
      fail = {
        path: '/api/org/v1/me',
        method: 'GET',
        status: 503,
        code: 'common.unavailable',
      };
      if (initial) await render(InvitationsView);
      else await choose('全部状态', 'expired');
      expect(wrapper!.text()).toContain('common.unavailable');
      expect(wrapper!.find('[data-reset-status]').exists()).toBe(false);
      expect(wrapper!.text()).not.toContain('没有符合当前状态的邀请');
      fail = undefined;
      await choose('全部状态', 'revoked');
      expect(wrapper!.text()).toContain('没有符合当前状态的邀请');
      expect(wrapper!.get('[data-reset-status]').text()).toBe('查看全部邀请');
      expect(wrapper!.find('[role=alert]').exists()).toBe(false);
      expect(wrapper!.text()).not.toContain('common.unavailable');
      expect(writes()).toHaveLength(0);
    },
  );
  it('keeps a write error when a different invitation list is loaded', async () => {
    await render(InvitationsView);
    fail = {
      path: '/api/org/v1/admin/invitations',
      method: 'POST',
      status: 503,
      code: 'common.unavailable',
    };
    await createInvitation();
    expect(wrapper!.text()).toContain('common.unavailable');
    await click('取消');
    fail = undefined;
    await choose('全部状态', 'expired');
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(wrapper!.text()).toContain('没有符合当前状态的邀请');
    expect(writes()).toHaveLength(1);
  });
  it('uses English invitation copy', async () => {
    await render(InvitationsView, 'en');
    expect(wrapper!.text()).toContain('Invitations');
    await click('Create invitation');
    expect(wrapper!.text()).toContain('No email is sent automatically');
    await wrapper!.findAll('form').at(-1)!.trigger('submit');
    await flushPromises();
    await confirm();
    expect(wrapper!.text().replace(returnedUrl, '')).not.toContain(
      'credential',
    );
    expect(wrapper!.text().split(returnedUrl)).toHaveLength(2);
    await click('Copy invitation link');
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(clipboardWrite).toHaveBeenCalledWith(returnedUrl);
    await click('Close');
    expect(wrapper!.text()).not.toContain(returnedUrl);
  });
  it('encodes group and invitation identifiers', async () => {
    intercept = () => Promise.resolve(noContent());
    await orgAdminApi.revokeInvitation('a/b?c');
    await orgAdminApi.addMember('g/a', 'm?b');
    expect(writes().map((call) => call.path)).toEqual([
      '/api/org/v1/admin/invitations/a%2Fb%3Fc',
      '/api/org/v1/admin/groups/g%2Fa/members/m%3Fb',
    ]);
  });
});
