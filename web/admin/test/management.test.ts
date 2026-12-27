import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { orgRouter } from './orgRouter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import { createAurigaI18n, type Member, type OrgPaths } from '@auriga/shared';
import type { Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import MembersView from '../src/views/MembersView.vue';
import MemberRoles from '../src/admin/MemberRoles.vue';
import { apiClient, bindApiRouter } from '../src/api';
import { adminApi } from '../src/admin/api';
const memberId = '01900000-0000-7000-8000-000000000003';
const tenantId = '01900000-0000-7000-8000-000000000004';
const timestamp = '2026-10-23T00:00:00Z';
const allPermissions = ['org.members.read', 'org.members.write'];
type Membership =
  OrgPaths['/me']['get']['responses']['200']['content']['application/json'];
let member: Member;
let permissions: string[];
let calls: { path: string; method: string; init: RequestInit }[];
let wrapper: VueWrapper | undefined;
let listEmpty: boolean;
let failure:
  | {
      path: string;
      method: string;
      status: number;
      code: string;
      retryAfter?: string;
    }
  | undefined;
let intercept:
  | ((path: string, init: RequestInit) => Promise<Response> | undefined)
  | undefined;
const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const memberBase = (): Member => ({
  id: memberId,
  displayName: 'Alice',
  email: 'alice@example.com',
  memberType: 'member',
  status: 'active',
  roleKeys: ['member'],
  groupIds: [],
  createdAt: timestamp,
});

beforeEach(() => {
  permissions = [...allPermissions];
  calls = [];
  listEmpty = false;
  failure = undefined;
  intercept = undefined;
  member = memberBase();
  document.head.innerHTML = '<meta name="auriga-access-mode" content="domain">';
  document.cookie = 'auriga_csrf=test-csrf; path=/';
  apiClient.resetSession();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), location.href);
      const path = url.pathname + url.search;
      const method = init.method || 'GET';
      calls.push({ path, method, init });
      const custom = intercept?.(path, init);
      if (custom) return custom;
      if (failure && path === failure.path && method === failure.method)
        return json(
          {
            status: failure.status,
            code: failure.code,
            title: 'Request rejected',
          },
          failure.status,
          failure.retryAfter ? { 'Retry-After': failure.retryAfter } : {},
        );
      if (path === '/api/org/v1/me') {
        const membership: Membership = {
          member,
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
        return json(membership);
      }
      if (path.startsWith('/api/org/v1/admin/members?'))
        return json({ items: listEmpty ? [] : [member] });
      if (path === `/api/org/v1/admin/members/${memberId}`) return json(member);
      if (path === `/api/org/v1/admin/members/${memberId}/disable`) {
        member = { ...member, status: 'disabled' };
        return json(member);
      }
      if (path === `/api/org/v1/admin/members/${memberId}/enable`) {
        member = { ...member, status: 'active' };
        return json(member);
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    }),
  );
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
  document.cookie = 'auriga_csrf=; Max-Age=0; path=/';
});

async function render(component: Component, locale: 'zh-CN' | 'en' = 'zh-CN') {
  wrapper = mount(component, {
    global: {
      plugins: [
        await orgRouter('/members'),
        createAurigaI18n(locale),
        ElementPlus,
      ],
    },
  });
  await flushPromises();
  return wrapper;
}
async function click(text: string) {
  const matches = wrapper!
    .findAll('button')
    .filter(
      (item) =>
        item.text().trim() === text || item.attributes('aria-label') === text,
    );
  const button =
    matches.find((item) => !(item.element as HTMLButtonElement).disabled) ??
    matches[0];
  expect(button, `button ${text}`).toBeDefined();
  await button!.trigger('click');
  await flushPromises();
}
async function confirm() {
  await wrapper!.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
}
const writes = () => calls.filter((call) => call.method !== 'GET');

describe('administrative resource workflows', () => {
  it('reports failed member readback after a role write without claiming refreshed permissions', async () => {
    await render(MembersView);
    await click('详情');
    failure = {
      path: `/api/org/v1/admin/members/${memberId}`,
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    wrapper!.findComponent(MemberRoles).vm.$emit('updated');
    await flushPromises();
    expect(wrapper!.text()).toContain('操作已提交，但刷新失败');
    expect(wrapper!.text()).not.toContain('成员角色已更新，并重新读取当前权限');
  });
  it('disables and enables a member with returned status feedback', async () => {
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    expect(wrapper!.text()).toContain('成员状态已更新');
    expect(member.status).toBe('disabled');
    await click('启用成员');
    await confirm();
    expect(member.status).toBe('active');
    expect(writes()).toHaveLength(2);
  });
  it('shows last-owner rejection without claiming success', async () => {
    failure = {
      path: `/api/org/v1/admin/members/${memberId}/disable`,
      method: 'POST',
      status: 409,
      code: 'org.last_owner',
    };
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    expect(wrapper!.text()).toContain('org.last_owner');
    expect(wrapper!.text()).not.toContain('成员状态已更新');
    expect(member.status).toBe('active');
  });
  function expectRevokedList() {
    const alert = wrapper!.get('.org-module__body > [role=alert]');
    expect(alert.text()).toContain('没有此操作所需权限');
    expect(wrapper!.find('.org-empty-results').exists()).toBe(false);
    expect(wrapper!.find('[data-clear-search]').exists()).toBe(false);
    expect(wrapper!.text()).not.toContain('当前没有成员记录');
    expect(wrapper!.text()).not.toContain('没有匹配的成员');
    expect(wrapper!.find('tbody tr').exists()).toBe(false);
    expect(wrapper!.find('.admin-drawer-head--member').exists()).toBe(false);
    expect(wrapper!.text()).not.toContain('成员状态已更新');
  }
  it.each([
    { search: '', grants: ['org.members.read'] },
    { search: 'Alice', grants: ['org.members.read'] },
    { search: '', grants: ['org.members.write'] },
    { search: 'Alice', grants: [] },
  ])(
    'rechecks permissions before writing and only retries the list ($search / $grants)',
    async ({ search, grants }) => {
      await render(MembersView);
      if (search) {
        await wrapper!.get('input').setValue(search);
        await vi.waitFor(
          () => expect(wrapper!.find('tbody tr').exists()).toBe(true),
          { timeout: 3000 },
        );
        expect(calls.at(-1)?.path).toContain('q=Alice');
      }
      await click('详情');
      await click('停用成员');
      permissions = grants;
      await confirm();
      expect(writes()).toHaveLength(0);
      expectRevokedList();
      permissions = ['org.members.read'];
      await click('重试');
      expect(wrapper!.get('tbody tr').text()).toContain('Alice');
      expect(wrapper!.get<HTMLInputElement>('input').element.value).toBe(
        search,
      );
      expect(wrapper!.find('[role=alert]').exists()).toBe(false);
      await click('详情');
      expect(wrapper!.text()).not.toContain('停用成员');
      expect(writes()).toHaveLength(0);
    },
  );
  it('shows a failed detail request outside the closed drawer and allows a new selection', async () => {
    await render(MembersView);
    let rejectDetail!: (response: Response) => void;
    intercept = (path) =>
      path === `/api/org/v1/admin/members/${memberId}`
        ? new Promise((done) => {
            rejectDetail = done;
          })
        : undefined;
    await click('详情');
    const drawer = wrapper!.getComponent({ name: 'ElDrawer' });
    expect(drawer.props('modelValue')).toBe(true);
    rejectDetail(
      json(
        { status: 503, code: 'common.unavailable', title: 'Request rejected' },
        503,
      ),
    );
    await flushPromises();
    expect(drawer.props('modelValue')).toBe(false);
    expect(wrapper!.get('.org-module__body > [role=alert]').text()).toContain(
      'common.unavailable',
    );
    expect(wrapper!.get('tbody tr').text()).toContain('Alice');
    // The real drawer emits both events after the leave transition.
    drawer.vm.$emit('closed');
    drawer.vm.$emit('update:modelValue', false);
    await flushPromises();
    expect(wrapper!.get('.org-module__body > [role=alert]').text()).toContain(
      'common.unavailable',
    );
    intercept = undefined;
    await click('详情');
    expect(wrapper!.find('.org-module__body > [role=alert]').exists()).toBe(
      false,
    );
    expect(wrapper!.text()).toContain('停用成员');
    expect(drawer.props('modelValue')).toBe(true);
    drawer.vm.$emit('update:modelValue', false);
    await flushPromises();
    expect(drawer.props('modelValue')).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it('handles a server-side 403 after the permission check and hides further writes', async () => {
    failure = {
      path: `/api/org/v1/admin/members/${memberId}/disable`,
      method: 'POST',
      status: 403,
      code: 'common.forbidden',
    };
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    expectRevokedList();
    expect(wrapper!.text()).toContain('common.forbidden');
    expect(wrapper!.find('.actions').exists()).toBe(false);
    expect(writes()).toHaveLength(1);
  });
  it('does not request a list when read permission is missing', async () => {
    permissions = [];
    await render(MembersView);
    expect(calls.map((call) => call.path)).toEqual(['/api/org/v1/me']);
    expect(wrapper!.text()).toContain('没有此操作所需权限');
    expect(wrapper!.find('.org-empty-results').exists()).toBe(false);
  });
  it.each([
    [429, 'common.rate_limited'],
    [503, 'common.unavailable'],
  ] as const)(
    'shows status %s and Retry-After without replaying a mutation',
    async (status, code) => {
      failure = {
        path: `/api/org/v1/admin/members/${memberId}/disable`,
        method: 'POST',
        status,
        code,
        retryAfter: '30',
      };
      await render(MembersView);
      await click('详情');
      await click('停用成员');
      await confirm();
      expect(wrapper!.text()).toContain(code);
      expect(wrapper!.text()).toContain('30');
      expect(writes()).toHaveLength(1);
    },
  );
  it.each([MembersView])(
    'renders empty data separately from errors',
    async (component) => {
      listEmpty = true;
      await render(component);
      expect(wrapper!.get('.org-empty-results').text()).toBe(
        '当前没有成员记录。',
      );
      expect(wrapper!.find('[data-clear-search]').exists()).toBe(false);
      expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
    },
  );
  it('retries a failed list without leaving stale rows or a misleading empty state', async () => {
    failure = {
      path: '/api/org/v1/admin/members?limit=20',
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    await render(MembersView);
    expect(wrapper!.text()).toContain('common.unavailable');
    expect(wrapper!.find('.org-empty-results').exists()).toBe(false);
    expect(wrapper!.text()).not.toContain('暂无数据');
    failure = undefined;
    await click('重试');
    expect(wrapper!.text()).toContain('Alice');
    expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
  });
  it('renders loading state until list resolves', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path) =>
      path === '/api/org/v1/admin/members?limit=20'
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(MembersView);
    expect(wrapper!.find('[aria-busy="true"]').exists()).toBe(true);
    expect(wrapper!.find('.org-empty-results').exists()).toBe(false);
    expect(wrapper!.text()).not.toContain('暂无数据');
    resolve(json({ items: [member] }));
    await flushPromises();
    expect(wrapper!.find('[aria-busy="true"]').exists()).toBe(false);
  });
  it('ignores repeated confirmation while the write is in flight', async () => {
    let resolve!: (response: Response) => void;
    intercept = (path) =>
      path.endsWith('/disable')
        ? new Promise((done) => {
            resolve = done;
          })
        : undefined;
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    await confirm();
    expect(writes()).toHaveLength(1);
    resolve(json({ ...member, status: 'disabled' }));
    await flushPromises();
    expect(wrapper!.text()).toContain('成员状态已更新');
  });
  it('keeps opaque pagination cursors and returns to the first page', async () => {
    intercept = (path) => {
      if (path === '/api/org/v1/admin/members?limit=20')
        return Promise.resolve(
          json({ items: [member], nextCursor: 'opaque+/cursor' }),
        );
      if (path.includes('cursor=opaque%2B%2Fcursor'))
        return Promise.resolve(
          json({ items: [{ ...member, displayName: 'Bob' }] }),
        );
    };
    await render(MembersView);
    await click('下一页');
    expect(wrapper!.text()).toContain('Bob');
    await click('上一页');
    expect(wrapper!.text()).toContain('Alice');
    expect(
      calls.filter(
        (call) => call.path === '/api/org/v1/admin/members?limit=20',
      ),
    ).toHaveLength(2);
  });
  it('uses English management copy', async () => {
    await render(MembersView, 'en');
    await click('Details');
    await click('Disable member');
    expect(wrapper!.text()).toContain('Confirm operation');
    await confirm();
    expect(wrapper!.text()).toContain('Member status updated');
  });
  it('discards a stale member response after a new search and cancels search on unmount', async () => {
    vi.useFakeTimers();
    let resolveOld!: (response: Response) => void;
    intercept = (path) => {
      if (path === '/api/org/v1/admin/members?limit=20')
        return new Promise((done) => {
          resolveOld = done;
        });
      if (path.includes('/admin/members?q=bob'))
        return Promise.resolve(
          json({ items: [{ ...member, displayName: 'Bob' }] }),
        );
    };
    await render(MembersView);
    await wrapper!.get('input').setValue('bob');
    await vi.advanceTimersByTimeAsync(251);
    await flushPromises();
    expect(wrapper!.text()).toContain('Bob');
    resolveOld(json({ items: [member] }));
    await flushPromises();
    expect(wrapper!.text()).toContain('Bob');
    expect(wrapper!.text()).not.toContain('Alice');
    await wrapper!.get('input').setValue('alice');
    const before = calls.length;
    wrapper!.unmount();
    wrapper = undefined;
    await vi.advanceTimersByTimeAsync(251);
    expect(calls).toHaveLength(before);
  });
  it('clears stale detail data on a 404 and allows reopening after refresh', async () => {
    failure = {
      path: `/api/org/v1/admin/members/${memberId}`,
      method: 'GET',
      status: 404,
      code: 'common.not_found',
    };
    await render(MembersView);
    await click('详情');
    expect(wrapper!.text()).toContain('common.not_found');
    expect(wrapper!.find('.details').exists()).toBe(false);
    failure = undefined;
    await click('刷新');
    await click('详情');
    expect(wrapper!.text()).toContain('Alice');
  });
  it.each([[MembersView, 'org.members.read']] as const)(
    'does not expose write actions to read-only users',
    async (component, permission) => {
      permissions = [permission];
      await render(component);
      await click('详情');
      expect(wrapper!.text()).toContain('当前权限仅允许查看');
      expect(wrapper!.find('.actions').exists()).toBe(false);
      expect(writes()).toHaveLength(0);
    },
  );
  it('shows a failed membership request and does not guess permissions', async () => {
    failure = {
      path: '/api/org/v1/me',
      method: 'GET',
      status: 503,
      code: 'common.unavailable',
    };
    await render(MembersView);
    expect(calls).toHaveLength(1);
    expect(wrapper!.text()).toContain('common.unavailable');
  });
  it('uses the shared 401 handling for an expired session', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/members', component: MembersView },
        { path: '/login', component: { template: '<div />' } },
      ],
    });
    await router.push('/members');
    bindApiRouter(router);
    failure = {
      path: '/api/org/v1/me',
      method: 'GET',
      status: 401,
      code: 'common.unauthenticated',
    };
    await render(MembersView);
    expect(wrapper!.text()).toContain('common.unauthenticated');
    expect(wrapper!.text()).toContain('会话已失效');
    expect(wrapper!.find('.org-empty-results').exists()).toBe(false);
    expect(writes()).toHaveLength(0);
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.returnTo).toBe('/members');
  });
  it('registers in-memory CSRF in IP mode before the existing management mutation', async () => {
    document.head.innerHTML = '<meta name="auriga-access-mode" content="ip">';
    let token = '';
    intercept = (path, init) => {
      if (path !== '/api/iam/v1/admin/session/csrf-tokens') return;
      token = JSON.parse(String(init.body)).token;
      expect(new Headers(init.headers).get('X-Auriga-CSRF-Bootstrap')).toBe(
        'admin-session-v1',
      );
      return Promise.resolve(
        json({
          token,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        }),
      );
    };
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    expect(writes().map((call) => call.path)).toEqual([
      '/api/iam/v1/admin/session/csrf-tokens',
      `/api/org/v1/admin/members/${memberId}/disable`,
    ]);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Headers(writes()[1].init.headers).get('X-Auriga-CSRF')).toBe(
      token,
    );
    expect(token).not.toBe('test-csrf');
    expect(document.cookie).not.toContain(token);
  });
  it('does not mutate if IP CSRF registration is rejected', async () => {
    document.head.innerHTML = '<meta name="auriga-access-mode" content="ip">';
    failure = {
      path: '/api/iam/v1/admin/session/csrf-tokens',
      method: 'POST',
      status: 403,
      code: 'common.forbidden',
    };
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    await confirm();
    expect(writes().map((call) => call.path)).toEqual([
      '/api/iam/v1/admin/session/csrf-tokens',
    ]);
    expect(wrapper!.text()).toContain('common.forbidden');
    expect(member.status).toBe('active');
  });
  it('does not send an administrative write if access mode is invalid', async () => {
    await render(MembersView);
    await click('详情');
    await click('停用成员');
    document.head.innerHTML = '';
    await confirm();
    expect(writes()).toHaveLength(0);
    expect(wrapper!.find('[role="alert"]').exists()).toBe(true);
  });
  it('encodes identifiers rather than allowing path injection', async () => {
    intercept = (path) =>
      path.includes('/admin/members/')
        ? Promise.resolve(json(member))
        : undefined;
    await adminApi.member('a/b?c');
    expect(calls[0].path).toBe('/api/org/v1/admin/members/a%2Fb%3Fc');
  });
});
