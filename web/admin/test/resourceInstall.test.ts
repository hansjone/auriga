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
const packageA = '126374ab-4511-4d7e-9123-b30b4088326b';
const packageB = '2a5331c8-b4f5-4a27-a3b5-eab4af6f9f7b';
const request = {
  id: 'r/1',
  packageId: packageA,
  packageName: 'Sample',
  version: '1.8.2',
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

async function open(
  policyPage = false,
  locale: 'zh-CN' | 'en' = 'zh-CN',
  query = '',
) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue(actor);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/resources/install-requests', component: InstallRequestsView },
      { path: '/resources/:rest(.*)*', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/install-requests' + query);
  const global = { plugins: [router, createAurigaI18n(locale)] };
  view = policyPage
    ? mount(InstallPolicy, { global, props: { packageId: 'p1', actor } })
    : mount(InstallRequestsView, { global });
  await flushPromises();
  return router;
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
  expect(view.text()).toContain('Sample · 1.8.2');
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
  expect(view.get('[role="dialog"]').text()).toContain(
    '已安装的桌面插件不会自动停用或卸载',
  );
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
it.each(['plugin', 'skill'] as const)(
  'opens the requested %s version rather than the first version in the package',
  async (kind) => {
    const versionId = packageB;
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      items: [{ ...request, kind, versionId }],
      total: 1,
    });
    const router = await open(false, 'zh-CN', '?packageId=' + packageA);
    const href = view
      .findAll('a')
      .find((a) => a.text() === 'Sample · 1.8.2')!
      .attributes('href')!;
    const target = router.resolve(href);
    expect(target.path).toBe('/resources/' + kind + 's/packages/' + packageA);
    expect(target.query).toEqual({ version: versionId });
  },
);

it('does not manufacture an ID from the display version of an old request', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [request], total: 1 });
  const router = await open();
  const href = view
    .findAll('a')
    .find((a) => a.text() === 'Sample · 1.8.2')!
    .attributes('href')!;
  expect(router.resolve(href).fullPath).toBe(
    '/resources/plugins/packages/' + packageA,
  );
});

it('opens all statuses from an empty queue without losing the selected package or sending a decision', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValueOnce({ items: [], total: 0 })
    .mockResolvedValueOnce({
      items: [{ ...request, status: 'revoked' }],
      total: 1,
    })
    .mockResolvedValue({ items: [], total: 0 });
  const write = vi.spyOn(apiClient, 'request');
  const router = await open(false, 'zh-CN', '?packageId=' + packageA);
  await button('查看全部状态').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.query).toEqual({
    packageId: packageA,
    status: 'all',
  });
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?packageId=' + packageA + '&limit=20',
  );
  expect(view.text()).toContain('Sample · 1.8.2');
  expect(view.text()).toContain('不会自动停用或卸载');
  expect(button('撤销授权')).toBeUndefined();
  await view.get('.resource-phase-toolbar input').setValue(packageB);
  expect(view.text()).not.toContain('不会自动停用或卸载');
  expect(button('查看全部状态')).toBeUndefined();
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(view.text()).toContain('没有符合条件的安装申请');
  expect(button('查看全部状态')).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});

it.each([
  ['zh-CN', '本页暂无安装申请', '查看全部状态', '下一页'],
  ['en', 'No installation requests on this page', 'View all statuses', 'Next'],
] as const)(
  'keeps the active status when an empty first page has a continuation (%s)',
  async (locale, hint, showAll, next) => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValueOnce({ items: [], nextCursor: 'more', total: 21 })
      .mockResolvedValue({ items: [request], total: 21 });
    await open(false, locale);
    expect(view.text()).toContain(hint);
    expect(button(showAll)).toBeUndefined();
    await view.get('[aria-label="' + next + '"]').trigger('click');
    await flushPromises();
    expect(get.mock.calls.at(-1)?.[0]).toContain('cursor=more');
    expect(get.mock.calls.at(-1)?.[0]).toContain('status=pending');
    expect(view.text()).toContain('Alice');
  },
);
it('keeps an empty next page distinct from an empty queue', async () => {
  vi.spyOn(apiClient, 'get')
    .mockResolvedValueOnce({ items: [request], nextCursor: 'more', total: 21 })
    .mockResolvedValue({ items: [], total: 0 });
  await open();
  await view.get('[aria-label="下一页"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('本页暂无安装申请');
  expect(button('查看全部状态')).toBeUndefined();
  expect(
    view.get('[aria-label="上一页"]').attributes('disabled'),
  ).toBeUndefined();
});

it.each([
  ['zh-CN', '批准', '权限未超出本次申请', '不会自动到期'],
  ['en', 'Approve', 'no additional permissions', 'does not expire'],
] as const)(
  'clarifies approval scope and optional expiry in %s',
  async (locale, action, scope, noExpiry) => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      items: [request],
      total: 1,
    });
    await open(false, locale);
    await button(action).trigger('click');
    await flushPromises();
    const dialog = view.get('[role="dialog"]');
    expect(dialog.text()).toContain(scope);
    expect(dialog.text()).toContain(noExpiry);
    const field = dialog.get('[type="datetime-local"]');
    expect(field.attributes('aria-describedby')).toBe('install-no-expiry');
    expect(field.element.closest('label')?.textContent).not.toContain(noExpiry);
    await field.setValue('2099-01-01T10:00');
    expect(field.attributes('aria-describedby')).toBeUndefined();
    expect(dialog.text()).not.toContain(noExpiry);
    expect(dialog.text()).toContain(scope);
    await field.setValue('');
    expect(dialog.text()).toContain(noExpiry);
  },
);

it.each(['plugin', 'skill'])(
  'distinguishes %s revocation from uninstalling a desktop plugin',
  async (kind) => {
    vi.spyOn(apiClient, 'get')
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({
        items: [{ ...request, kind, status: 'approved' }],
        total: 1,
      })
      .mockResolvedValueOnce({
        items: [{ ...request, kind, status: 'expired' }],
        total: 1,
      });
    await open(false, 'en');
    await button('View all statuses').trigger('click');
    await flushPromises();
    const hint = 'does not automatically disable or uninstall';
    expect(view.text()).not.toContain(hint);
    await button('Revoke access').trigger('click');
    await flushPromises();
    const dialog = view.get('[role="dialog"]');
    expect(dialog.text()).toContain('Other grants remain valid');
    expect(dialog.text().includes(hint)).toBe(kind === 'plugin');
    expect(dialog.text()).not.toContain('no additional permissions');
    await button('Cancel').trigger('click');
    await view.get('select').setValue('expired');
    await flushPromises();
    expect(view.text().includes(hint)).toBe(kind === 'plugin');
  },
);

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
it('applies typed and cleared package IDs to status changes, refresh and all-status URLs', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValue({ items: [request], total: 1 });
  const router = await open();
  const input = view.get('.resource-phase-toolbar input');
  expect(button('批准')).toBeDefined();
  await input.setValue('  ' + packageA + '  ');
  expect(view.text()).toContain('筛选条件已更改');
  expect(view.text()).not.toContain('Alice');
  expect(button('批准')).toBeUndefined();
  expect(get).toHaveBeenCalledOnce();
  get.mockResolvedValue({ items: [], total: 0 });
  await view.get('select').setValue('approved');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base +
      '/install-requests?status=approved&packageId=' +
      packageA +
      '&limit=20',
  );
  expect(router.currentRoute.value.query).toEqual({
    status: 'approved',
    packageId: packageA,
  });
  await input.setValue('');
  await button('刷新').trigger('click');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?status=approved&limit=20',
  );
  expect(router.currentRoute.value.query).toEqual({ status: 'approved' });
  await input.setValue(packageB);
  await button('刷新').trigger('click');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base +
      '/install-requests?status=approved&packageId=' +
      packageB +
      '&limit=20',
  );
  await input.setValue('');
  await view.get('select').setValue('');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(base + '/install-requests?limit=20');
  expect(router.currentRoute.value.query).toEqual({ status: 'all' });
  await router.push('/resources/install-requests?status=pending');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?status=pending&limit=20',
  );
  expect(get).toHaveBeenCalledTimes(6);
});

it('blocks malformed or repeated package IDs without sending a request or showing stale actions', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValue({ items: [request], total: 1, nextCursor: 'old' });
  const router = await open(false, 'zh-CN', '?packageId=' + packageA);
  expect(view.text()).toContain('Alice');
  const input = view.get('.resource-phase-toolbar input');
  await input.setValue('not-a-package');
  await view.get('select').setValue('rejected');
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(view.get('[role="alert"]').text()).toContain('完整的资源包 ID');
  expect(button('筛选').attributes('disabled')).toBeDefined();
  expect(button('刷新').attributes('disabled')).toBeDefined();
  expect(view.find('[aria-label="下一页"]').exists()).toBe(false);
  expect(view.text()).not.toContain('Alice');
  expect(button('批准')).toBeUndefined();
  expect(get).toHaveBeenCalledOnce();
  await input.setValue(packageA);
  expect(view.text()).not.toContain('Alice');
  expect(view.text()).toContain('筛选条件已更改');
  get.mockResolvedValue({ items: [], total: 0 });
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base +
      '/install-requests?status=rejected&packageId=' +
      packageA +
      '&limit=20',
  );
  await router.push(
    '/resources/install-requests?packageId=' +
      packageA +
      '&packageId=' +
      packageB,
  );
  await flushPromises();
  expect(view.get('[role="alert"]').text()).toContain('完整的资源包 ID');
  expect(get).toHaveBeenCalledTimes(2);
  await input.setValue('');
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(router.currentRoute.value.query).toEqual({});
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base + '/install-requests?status=pending&limit=20',
  );
});

it('discards late responses after a package switch and resets pagination', async () => {
  let finish!: (page: { items: (typeof request)[]; total: number }) => void;
  const slow = new Promise<{ items: (typeof request)[]; total: number }>(
    (resolve) => {
      finish = resolve;
    },
  );
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValueOnce({ items: [request], nextCursor: 'older', total: 21 })
    .mockImplementationOnce(() => slow)
    .mockResolvedValue({
      items: [{ ...request, packageId: packageB, displayName: 'Bob' }],
      total: 1,
    });
  await open(false, 'zh-CN', '?packageId=' + packageA);
  await view.get('[aria-label="下一页"]').trigger('click');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toContain('cursor=older');
  await view.get('.resource-phase-toolbar input').setValue(packageB);
  await button('刷新').trigger('click');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base +
      '/install-requests?status=pending&packageId=' +
      packageB +
      '&limit=20',
  );
  expect(view.text()).toContain('Bob');
  finish({ items: [request], total: 21 });
  await flushPromises();
  expect(view.text()).toContain('Bob');
  expect(view.text()).not.toContain('Alice');
});

it('shows invalid deep links in English and limits the disclosure reminder to rejections', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValue({ items: [request], total: 1 });
  await open(false, 'en', '?packageId=bad');
  expect(view.get('[role="alert"]').text()).toContain('complete package ID');
  expect(get).not.toHaveBeenCalled();
  await view.get('.resource-phase-toolbar input').setValue(packageA);
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  await button('Approve').trigger('click');
  await flushPromises();
  expect(view.text()).not.toContain('The applicant can see');
  await button('Cancel').trigger('click');
  await flushPromises();
  await button('Reject').trigger('click');
  await flushPromises();
  expect(view.get('[role="dialog"]').text()).toContain('The applicant can see');
});

it('keeps another package or status out of the decision list and retries the applied filters', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValueOnce({
      items: [{ ...request, packageId: packageB }],
      total: 1,
    })
    .mockResolvedValueOnce({
      items: [{ ...request, status: 'approved' }],
      total: 1,
    })
    .mockResolvedValue({ items: [request], total: 1 });
  await open(false, 'zh-CN', '?packageId=' + packageA);
  for (let n = 0; n < 2; n++) {
    expect(view.text()).toContain('无法核对返回的数据');
    expect(view.text()).not.toContain('Alice');
    expect(button('批准')).toBeUndefined();
    expect(button('撤销授权')).toBeUndefined();
    await button('重试').trigger('click');
    await flushPromises();
  }
  expect(get).toHaveBeenCalledTimes(3);
  expect(get.mock.calls.map((c) => c[0])).toEqual(
    Array(3).fill(
      base +
        '/install-requests?status=pending&packageId=' +
        packageA +
        '&limit=20',
    ),
  );
  expect(button('批准')).toBeDefined();
});

it('does not replay the prior package decision when verification finishes on a different filter', async () => {
  let complete!: () => void;
  const stepUp = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const verify = vi.fn(() => stepUp);
  unbind = bindStepUp(verify);
  vi.spyOn(apiClient, 'get')
    .mockResolvedValueOnce({ items: [request], total: 1 })
    .mockResolvedValue({
      items: [
        { ...request, packageId: packageB, id: 'r2', displayName: 'Bob' },
      ],
      total: 1,
    });
  const submit = vi
    .spyOn(apiClient, 'request')
    .mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'iam.step_up_required',
        title: 'Verify',
      }),
    )
    .mockResolvedValue({ ...request, status: 'approved' });
  const router = await open(false, 'zh-CN', '?packageId=' + packageA);
  await button('批准').trigger('click');
  await flushPromises();
  await view.get('textarea').setValue('checked');
  await view.get('[role="dialog"] form').trigger('submit');
  await flushPromises();
  expect(verify).toHaveBeenCalledOnce();
  await router.push('/resources/install-requests?packageId=' + packageB);
  await flushPromises();
  complete();
  await flushPromises();
  expect(submit).toHaveBeenCalledOnce();
  expect(view.text()).toContain('Bob');
  expect(view.text()).not.toContain('Alice');
  await button('驳回').trigger('click');
  await flushPromises();
  expect(view.get('[role="dialog"]').text()).toContain('Bob');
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
  await view
    .get('.resource-phase-toolbar input')
    .setValue(' ' + packageA + ' ');
  await view.get('.resource-phase-toolbar').trigger('submit');
  await flushPromises();
  expect(get.mock.calls.at(-1)?.[0]).toBe(
    base +
      '/install-requests?status=pending&packageId=' +
      packageA +
      '&limit=20',
  );
  await button('驳回').trigger('click');
  await flushPromises();
  expect(view.find('[type="datetime-local"]').exists()).toBe(false);
  expect(view.get('[role="dialog"]').text()).toContain(
    '申请人可在资源市场看到驳回理由',
  );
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

it.each([
  { kind: 'members', requestable: true, effect: '仍可申请安装' },
  { kind: 'groups', requestable: false, effect: '仅可查看市场摘要' },
])(
  'requires confirmation to remove the last $kind grant and reloads the empty policy',
  async ({ kind, requestable, effect }) => {
    const before = {
      ...policy,
      groupIds: kind === 'groups' ? ['g0'] : [],
      memberIds: kind === 'members' ? ['old'] : [],
      requestable,
    };
    const after = { ...before, groupIds: [], memberIds: [], revision: 8 };
    const get = vi
      .spyOn(apiClient, 'get')
      .mockImplementation(async (path) => directory(path))
      .mockResolvedValueOnce(before);
    const write = vi.spyOn(apiClient, 'request').mockResolvedValue(after);
    await open(true);
    await view
      .get('[data-picker="' + kind + '"] .chosen button')
      .trigger('click');
    await button('保存安装权限').trigger('click');
    await flushPromises();
    expect(view.get('[role="dialog"]').text()).toContain(effect);
    expect(write).not.toHaveBeenCalled();
    await button('取消').trigger('click');
    await flushPromises();
    expect(view.find('[role="dialog"]').exists()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    await button('保存安装权限').trigger('click');
    await flushPromises();
    await button('确认保存空名单').trigger('click');
    await flushPromises();
    expect(write).toHaveBeenCalledOnce();
    expect(captured(write.mock.calls[0]!)).toEqual({
      url: base + '/packages/p1/install-policy',
      method: 'PUT',
      match: '"7"',
      body: { scope: 'selected', groupIds: [], memberIds: [], requestable },
    });
    get.mockResolvedValueOnce(after);
    await button('刷新').trigger('click');
    await flushPromises();
    expect(
      view.get<HTMLInputElement>('input[value="selected"]').element.checked,
    ).toBe(true);
    expect(
      view.get<HTMLInputElement>('[name="requestable"]').element.checked,
    ).toBe(requestable);
    expect(view.find('.chosen').exists()).toBe(false);
    expect(button('保存安装权限').attributes('disabled')).toBeDefined();
    expect(view.text()).toContain(effect);
  },
);

function denied(status: number) {
  return new ApiError({
    status,
    code: status === 401 ? 'common.unauthenticated' : 'common.forbidden',
    title: 'Access denied',
  });
}
it.each([401, 403])(
  'drops cached labels and ignores late name lookups after a %i page denial',
  async (status) => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path.endsWith('/install-policy'))
        return { ...policy, memberIds: ['old', 'pending', 'later'] };
      if (path.endsWith('/members/pending')) return pending;
      if (path.includes('cursor=')) throw denied(status);
      return directory(path);
    });
    const write = vi.spyOn(apiClient, 'request');
    await open(true);
    expect(view.text()).toContain('Existing');
    await view.get('input[value="first"]').setValue(true);
    await view
      .get('[data-picker="members"] [aria-label="下一页"]')
      .trigger('click');
    await flushPromises();
    expect(view.text()).not.toContain('Existing');
    expect(view.text()).not.toContain('First');
    expect(view.find('[title="old"]').exists()).toBe(false);
    expect(view.get('[role="alert"]').text()).toContain('目录');
    finish({ id: 'pending', displayName: 'Late name' });
    await flushPromises();
    expect(view.text()).not.toContain('Late name');
    expect(get.mock.calls.some(([url]) => url.endsWith('/members/later'))).toBe(
      false,
    );
    expect(button('保存安装权限')).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  },
);
it('drops pending page data when an off-page account lookup is forbidden', async () => {
  let fail!: (reason: unknown) => void;
  let finish!: (value: unknown) => void;
  const lookup = new Promise((_, reject) => {
    fail = reject;
  });
  const page = new Promise((resolve) => {
    finish = resolve;
  });
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/members/old')) return lookup;
    if (path.includes('cursor=')) return page;
    return directory(path);
  });
  await open(true);
  await view
    .get('[data-picker="members"] [aria-label="下一页"]')
    .trigger('click');
  fail(denied(403));
  await flushPromises();
  finish({
    items: [{ id: 'last', displayName: 'Late page', status: 'active' }],
  });
  await flushPromises();
  expect(view.text()).not.toContain('Late page');
  expect(view.get('[role="alert"]').text()).toContain('目录');
});
it('discards old group paths after group read access is revoked and restores only fresh policy data', async () => {
  const get = vi
    .spyOn(apiClient, 'get')
    .mockImplementation(async (path) => directory(path));
  await open(true);
  await view
    .get('[data-picker="groups"] [aria-label="下一页"]')
    .trigger('click');
  await view.get('input[value="g10"]').setValue(true);
  expect(view.text()).toContain('Team 0 / Team 10');
  await view.setProps({
    actor: {
      ...actor,
      permissions: actor.permissions.filter((p) => p !== 'org.groups.read'),
    },
  });
  await flushPromises();
  expect(view.text()).not.toContain('Team 0');
  expect(view.find('[title="g10"]').exists()).toBe(false);
  expect(button('保存安装权限')).toBeUndefined();
  get.mockResolvedValueOnce({ ...policy, groupIds: ['g1'] });
  await view.setProps({ actor });
  await button('重试').trigger('click');
  await flushPromises();
  expect(view.get('[data-picker="groups"] .chosen').text()).toContain(
    'Team 0 / Team 1',
  );
  expect(view.find('[title="g10"]').exists()).toBe(false);
});
it.each([
  { locale: 'zh-CN', hint: '完整工号' },
  { locale: 'en', hint: 'exact employee number' },
] as const)(
  'advertises employee number search in $locale and preserves leading zeroes',
  async ({ locale, hint }) => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockImplementation(async (path) => directory(path));
    await open(true, locale);
    const search = view.get('[data-picker="members"] input[type="search"]');
    expect(search.attributes('placeholder')).toContain(hint);
    await search.setValue('00123');
    await search.trigger('keydown.enter');
    await flushPromises();
    expect(get.mock.calls.at(-1)?.[0]).toContain('q=00123');
  },
);

it('stops a step-up replay when directory access is denied during verification', async () => {
  let fail!: (reason: unknown) => void;
  const lookup = new Promise((_, reject) => {
    fail = reject;
  });
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
    path.endsWith('/members/old') ? lookup : directory(path),
  );
  const write = vi
    .spyOn(apiClient, 'request')
    .mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'iam.step_up_required',
        title: 'Verify',
      }),
    )
    .mockResolvedValue({ ...policy, revision: 8 });
  const verify = vi.fn(async () => {
    fail(denied(403));
    await flushPromises();
  });
  unbind = bindStepUp(verify);
  await open(true);
  await view.get('[name="requestable"]').setValue(true);
  await button('保存安装权限').trigger('click');
  await flushPromises();
  await flushPromises();
  expect(verify).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  expect(view.get('[role="alert"]').text()).toContain('目录');
  expect(view.text()).not.toContain('安装权限已保存');
});

it.each([
  {
    locale: 'zh-CN',
    restriction: '已有资源读取权限',
    exceptions: '指定个人和获批的申请人',
    tenant: '租户内有资源读取权限的用户',
    save: '保存安装权限',
  },
  {
    locale: 'en',
    restriction: 'already have resource read permission',
    exceptions: 'Named individuals and approved applicants',
    tenant: 'Tenant users with resource read permission',
    save: 'Save installation access',
  },
] as const)(
  'keeps the legacy read restriction visible in $locale without writing it back',
  async ({ locale, restriction, exceptions, tenant, save }) => {
    const legacy = { ...policy, requiresRead: true };
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
      path.endsWith('/install-policy') ? legacy : directory(path),
    );
    let revision = legacy.revision;
    const write = vi
      .spyOn(apiClient, 'request')
      .mockImplementation(async (_url, init) => ({
        ...legacy,
        ...JSON.parse(String(init?.body)),
        revision: ++revision,
      }));
    await open(true, locale);
    expect(view.get('[role="note"]').text()).toContain(restriction);
    expect(view.get('[role="note"]').text()).toContain(exceptions);
    expect(view.text()).toContain(tenant);
    expect(view.find('[name="requiresRead"]').exists()).toBe(false);
    await view.get('[name="requestable"]').setValue(true);
    await button(save).trigger('click');
    await flushPromises();
    expect(view.get('[role="note"]').text()).toContain(restriction);
    await view.get('input[value="first"]').setValue(true);
    await button(save).trigger('click');
    await flushPromises();
    await view.get('input[value="first"]').setValue(false);
    await button(save).trigger('click');
    await flushPromises();
    expect(write).toHaveBeenCalledTimes(3);
    for (const [i, call] of write.mock.calls.entries()) {
      expect(captured(call)).toEqual({
        url: base + '/packages/p1/install-policy',
        method: 'PUT',
        match: '"' + (7 + i) + '"',
        body: {
          scope: 'selected',
          groupIds: ['g0'],
          memberIds: i === 1 ? ['old', 'first'] : ['old'],
          requestable: true,
        },
      });
    }
    expect(view.get('[role="note"]').text()).toContain(exceptions);
  },
);
it.each([false, undefined])(
  'does not infer a legacy restriction from scope or revision when requiresRead is %s',
  async (requiresRead) => {
    const current = {
      ...policy,
      scope: 'tenant',
      revision: 1,
      ...(requiresRead === undefined ? {} : { requiresRead }),
    };
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
      path.endsWith('/install-policy') ? current : directory(path),
    );
    await open(true);
    expect(view.find('[role="note"]').exists()).toBe(false);
    expect(view.text()).toContain('租户全员（含外部协作者）');
  },
);
it('rejects a malformed legacy read flag before editing', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({
    ...policy,
    requiresRead: 'true',
  });
  await open(true);
  expect(view.text()).toContain('无法核对');
  expect(button('保存安装权限')).toBeUndefined();
});
