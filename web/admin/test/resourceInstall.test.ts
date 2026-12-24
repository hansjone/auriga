import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import { adminApi } from '../src/admin/api';
import { apiClient } from '../src/api';
import { bindStepUp } from '../src/admin/stepUp';
import InstallPolicy from '../src/views/resources/InstallPolicy.vue';
import InstallRequestsView from '../src/views/resources/InstallRequestsView.vue';

const base = '/api/resource/v1/admin/catalog';
const policy = {
  packageId: 'p1',
  scope: 'selected',
  groupIds: ['g0'],
  memberIds: ['old'],
  requestable: false,
  revision: 7,
};
const request = {
  id: 'r/1',
  packageId: 'p1',
  packageName: 'Sample',
  kind: 'plugin',
  accountId: 'alice',
  displayName: 'Alice',
  reason: 'For work',
  status: 'pending',
  createdAt: '2026-12-01T00:00:00Z',
  revision: 4,
};
const actor = {
  member: { id: 'admin' },
  tenant: { id: 'tenant' },
  permissions: [
    'resource.distributions.manage',
    'org.groups.read',
    'org.members.read',
  ],
} as Awaited<ReturnType<typeof adminApi.membership>>;
let view: VueWrapper;
let unbind: (() => void) | undefined;
afterEach(() => {
  view?.unmount();
  unbind?.();
  unbind = undefined;
  vi.restoreAllMocks();
});

async function open(policyPage = false) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue(actor);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/resources/install-requests', component: InstallRequestsView },
      { path: '/resources/:rest(.*)*', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/install-requests');
  const global = { plugins: [router, createAurigaI18n('zh-CN')] };
  view = policyPage
    ? mount(InstallPolicy, { global, props: { packageId: 'p1', actor } })
    : mount(InstallRequestsView, { global });
  await flushPromises();
}
function button(text: string) {
  return view.findAll('button').find((b) => b.text() === text)!;
}
function captured(call: Parameters<typeof apiClient.request>) {
  const [url, init] = call;
  const headers = new Headers(init?.headers);
  expect(headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
  return {
    url,
    method: init?.method,
    match: headers.get('If-Match'),
    body: JSON.parse(String(init?.body)),
  };
}
function directory(path: string) {
  if (path.endsWith('/install-policy')) return structuredClone(policy);
  if (path.endsWith('/groups'))
    return {
      items: Array.from({ length: 11 }, (_, i) => ({
        id: 'g' + i,
        name: 'Team ' + i,
        parentId: i ? 'g0' : undefined,
        source: 'mapped',
      })),
    };
  if (path.endsWith('/members/old'))
    return { id: 'old', displayName: 'Existing' };
  if (path.includes('cursor='))
    return { items: [{ id: 'last', displayName: 'Last', status: 'active' }] };
  return {
    items: [
      { id: 'first', displayName: 'First', status: 'active' },
      { id: 'disabled', displayName: 'Disabled', status: 'disabled' },
    ],
    nextCursor: 'page/2',
  };
}
it('keeps selected people and group paths across pages and sends only policy fields with the returned revision', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockImplementation(async (path) => directory(path));
  const write = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValue({ ...policy, revision: 1 });
  await open(true);
  expect(view.text()).toContain('Existing');
  expect(view.text()).toContain('Team 0 / Team 1');
  expect(view.find('input[value="disabled"]').exists()).toBe(false);
  await view
    .get('[data-picker="groups"] [aria-label="下一页"]')
    .trigger('click');
  await view.get('input[value="g10"]').setValue(true);
  await view
    .get('[data-picker="groups"] input[type="search"]')
    .setValue('Team 3');
  expect(view.text()).toContain('Team 0 / Team 3');
  expect(view.find('input[value="g2"]').exists()).toBe(false);
  await view.get('input[value="first"]').setValue(true);
  await view
    .get('[data-picker="members"] [aria-label="下一页"]')
    .trigger('click');
  await flushPromises();
  expect(get.mock.calls.some(([url]) => url.includes('cursor=page%2F2'))).toBe(
    true,
  );
  await view.get('input[value="last"]').setValue(true);
  await view.get('[name="requestable"]').setValue(true);
  await button('保存安装权限').trigger('click');
  await flushPromises();
  expect(captured(write.mock.calls[0]!)).toEqual({
    url: base + '/packages/p1/install-policy',
    method: 'PUT',
    match: '"7"',
    body: {
      scope: 'selected',
      groupIds: ['g0', 'g10'],
      memberIds: ['old', 'first', 'last'],
      requestable: true,
    },
  });
});
it('ignores late member searches and preserves additive targets after a scope change', async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
    path.includes('q=old')
      ? pending
      : path.includes('q=new')
        ? { items: [{ id: 'new', displayName: 'New', status: 'active' }] }
        : directory(path),
  );
  const write = vi.spyOn(apiClient, 'request').mockResolvedValue({
    ...policy,
    scope: 'members',
    groupIds: ['g0'],
    memberIds: ['old'],
    revision: 1,
  });
  await open(true);
  const search = view.get('[data-picker="members"] input[type="search"]');
  for (const q of ['old', 'new']) {
    await search.setValue(q);
    await search.trigger('keydown.enter');
    await flushPromises();
  }
  finish({ items: [{ id: 'stale', displayName: 'Stale', status: 'active' }] });
  await flushPromises();
  expect(view.text()).toContain('New');
  expect(view.text()).not.toContain('Stale');
  await view.get('input[value="members"]').setValue(true);
  expect(view.text()).toContain('Existing');
  await button('保存安装权限').trigger('click');
  await flushPromises();
  expect(captured(write.mock.calls[0]!).body).toEqual({
    scope: 'members',
    groupIds: ['g0'],
    memberIds: ['old'],
    requestable: false,
  });
});
it('filters and paginates requests, suppresses self review and only revokes approved grants', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValueOnce({
      items: [{ ...request, accountId: 'admin' }],
      total: 1,
    })
    .mockResolvedValueOnce({ items: [], nextCursor: 'n+', total: 21 })
    .mockResolvedValue({
      items: [{ ...request, status: 'approved', decisionReason: 'OK' }],
      total: 21,
    });
  const write = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValue({ ...request, status: 'revoked' });
  await open();
  expect(button('批准')).toBeUndefined();
  expect(button('驳回')).toBeUndefined();
  await view.get('select').setValue('approved');
  await flushPromises();
  await view.get('[aria-label="下一页"]').trigger('click');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?status=approved&limit=20&cursor=n%2B',
  );
  expect(view.text()).toContain('OK');
  await button('撤销授权').trigger('click');
  await flushPromises();
  await view.get('textarea').setValue('  left  ');
  await view.get('[role="dialog"] form').trigger('submit');
  await flushPromises();
  expect(captured(write.mock.calls[0]!)).toEqual({
    url: base + '/install-requests/r%2F1/decisions',
    method: 'POST',
    match: '"4"',
    body: { decision: 'revoke', reason: 'left' },
  });
});
it('keeps the exact decision through step-up and rejects expired input or duplicate clicks', async () => {
  const verify = vi.fn().mockResolvedValue(undefined);
  unbind = bindStepUp(verify);
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [request], total: 1 });
  const write = vi
    .spyOn(apiClient, 'request')
    .mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'iam.step_up_required',
        title: 'Verify',
      }),
    )
    .mockResolvedValue({ ...request, status: 'approved' });
  await open();
  await button('批准').trigger('click');
  await flushPromises();
  const form = view.get('[role="dialog"] form');
  await form.get('textarea').setValue('ok');
  const expires = form.get('input[type="datetime-local"]');
  await expires.setValue('2000-01-01T10:00');
  await form.trigger('submit');
  expect(write).not.toHaveBeenCalled();
  await expires.setValue('2099-01-01T10:00');
  await Promise.all([form.trigger('submit'), form.trigger('submit')]);
  await flushPromises();
  expect(verify).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[0]?.[1]).toBe(write.mock.calls[1]?.[1]);
  expect(captured(write.mock.calls[1]!).body).toEqual({
    decision: 'approve',
    reason: 'ok',
    expiresAt: new Date('2099-01-01T10:00').toISOString(),
  });
});
it('blocks decisions when distribution rights are lost before confirmation', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [request], total: 1 });
  const write = vi.spyOn(apiClient, 'request');
  await open();
  vi.mocked(adminApi.membership).mockResolvedValue({
    ...actor,
    permissions: [],
  });
  await button('驳回').trigger('click');
  await flushPromises();
  await view.get('textarea').setValue('not required');
  await view.get('[role="dialog"] form').trigger('submit');
  await flushPromises();
  expect(write).not.toHaveBeenCalled();
  expect(view.text()).toContain('没有权限');
  expect(view.text()).not.toContain('Alice');
});

it('blocks stale policy retries until refreshed and reloads the server revision', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockImplementation(async (path) => directory(path));
  const write = vi
    .spyOn(apiClient, 'request')
    .mockRejectedValueOnce(
      new ApiError({
        status: 412,
        code: 'common.precondition_failed',
        title: 'Stale',
      }),
    )
    .mockResolvedValue({ ...policy, revision: 10 });
  await open(true);
  await view.get('[name="requestable"]').setValue(true);
  await button('保存安装权限').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('common.precondition_failed');
  expect(button('保存安装权限').attributes('disabled')).toBeDefined();
  get.mockResolvedValueOnce({ ...policy, revision: 9 });
  await button('刷新').trigger('click');
  await flushPromises();
  await view.get('[name="requestable"]').setValue(true);
  await button('保存安装权限').trigger('click');
  await flushPromises();
  expect(captured(write.mock.calls[1]!).match).toBe('"9"');
});
it('does not silently accept a zero revision or an unrelated package', async () => {
  vi.spyOn(apiClient, 'get')
    .mockResolvedValueOnce({ ...policy, revision: 0 })
    .mockResolvedValueOnce({ ...policy, packageId: 'p2' });
  await open(true);
  expect(view.find('[name="requestable"]').exists()).toBe(false);
  await button('重试').trigger('click');
  await flushPromises();
  expect(view.find('[name="requestable"]').exists()).toBe(false);
  expect(view.text()).toContain('无法核对');
});
it('filters requests by package, rejects with a reason and drops stale actions on a conflict', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValue({ items: [request], total: 1 });
  const write = vi
    .spyOn(apiClient, 'request')
    .mockRejectedValue(
      new ApiError({ status: 409, code: 'common.conflict', title: 'Conflict' }),
    );
  await open();
  await view.get('.resource-phase-toolbar input').setValue(' p1 ');
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?status=pending&packageId=p1&limit=20',
  );
  await button('驳回').trigger('click');
  await flushPromises();
  expect(view.find('[type="datetime-local"]').exists()).toBe(false);
  expect(view.get('textarea').attributes('maxlength')).toBe('1024');
  await view.get('textarea').setValue('  ');
  await view.get('[role="dialog"] form').trigger('submit');
  expect(write).not.toHaveBeenCalled();
  await view.get('textarea').setValue('incompatible');
  await view.get('[role="dialog"] form').trigger('submit');
  await flushPromises();
  expect(captured(write.mock.calls[0]!).body).toEqual({
    decision: 'reject',
    reason: 'incompatible',
  });
  expect(view.text()).toContain('common.conflict');
  expect(button('批准')).toBeUndefined();
});
it('cancels the replay if the admin session switches tenant during verification', async () => {
  unbind = bindStepUp(async () => {
    vi.mocked(adminApi.membership).mockResolvedValue({
      ...actor,
      tenant: { ...actor.tenant, id: 'another' },
    });
  });
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
    directory(path),
  );
  const write = vi.spyOn(apiClient, 'request').mockRejectedValueOnce(
    new ApiError({
      status: 403,
      code: 'iam.step_up_required',
      title: 'Verify',
    }),
  );
  await open(true);
  await view.get('[name="requestable"]').setValue(true);
  await button('保存安装权限').trigger('click');
  await flushPromises();
  expect(write).toHaveBeenCalledOnce();
  expect(view.text()).toContain('没有权限');
  expect(view.text()).not.toContain('Existing');
});
