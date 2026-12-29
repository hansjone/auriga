import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import { apiClient, orgApi } from '../src/api';
import { orgAdminApi } from '../src/admin/orgApi';
import { resourceCatalogApi as catalog } from '../src/admin/resourceCatalogApi';
import { bindStepUp } from '../src/admin/stepUp';
import Assignments from '../src/views/resources/ResourceAssignments.vue';

const base = '/api/resource/v1/admin/catalog/desktop-assignments';
const preview = '/api/resource/v1/admin/catalog/desktop-preview';
const draft = {
  packageId: 'p',
  scope: 'tenant',
  targetId: 't',
  installationMode: 'optional',
  versionPolicy: 'latest_compatible',
};
const row = { ...draft, id: 'r', revision: 7, active: true };
const members = Array.from({ length: 51 }, (_, i) => ({
  id: String(i),
  displayName: 'Alice ' + i,
  status: 'active',
}));
const access = [
  'resource.distributions.manage',
  'org.members.read',
  'org.groups.read',
  'resource.packages.read',
];
const membership = (permissions = access) =>
  ({
    member: { id: 'admin' },
    tenant: { id: 't', displayName: 'Example' },
    permissions,
  }) as never;
let cleanup: () => void;
afterEach(() => {
  cleanup?.();
  vi.restoreAllMocks();
});
async function setup(permissions = access, locale: 'zh-CN' | 'en' = 'zh-CN') {
  vi.spyOn(catalog, 'assignments').mockResolvedValue({ items: [] });
  vi.spyOn(catalog, 'get').mockResolvedValue({
    data: { name: 'Alpha' } as never,
    etag: null,
  });
  vi.spyOn(catalog, 'packages').mockImplementation(async (cursor) => ({
    items: (cursor
      ? [{ id: 'q', name: 'Beta' }]
      : [{ id: 'p', name: 'Alpha' }]
    ).map((p) => ({
      ...p,
      enabled: true,
      kind: 'plugin',
      tenantId: 't',
    })) as never,
    nextCursor: cursor ? undefined : 'more',
  }));
  vi.spyOn(catalog, 'versions').mockResolvedValue({
    items: [
      {
        id: 'v',
        packageId: 'q',
        kind: 'plugin',
        state: 'published',
        version: '1.2.3',
      },
      {
        id: 'draft',
        packageId: 'q',
        kind: 'plugin',
        state: 'draft',
        version: '2.0.0',
      },
    ] as never,
  });
  vi.spyOn(orgAdminApi, 'groups').mockResolvedValue({
    items: [
      { id: 'parent', name: 'Product' },
      { id: 'g', parentId: 'parent', name: 'UX', source: 'mapped' },
    ] as never,
  });
  const list = vi
    .spyOn(orgApi, 'listMembers')
    .mockImplementation(async (query) =>
      query?.cursor || query?.q
        ? { items: members.slice(50) as never }
        : { items: members.slice(0, 50) as never, nextCursor: 'tail' },
    );
  const get = vi
    .spyOn(apiClient, 'get')
    .mockResolvedValue({ items: [row], total: 2, nextCursor: 'n+' });
  const request = vi
    .spyOn(apiClient, 'request')
    .mockImplementation(async (url, init) => {
      if (url !== preview) return row;
      const body = JSON.parse(String(init?.body));
      return {
        items: body.memberIds.map((memberId: string) => ({
          memberId,
          status: memberId === '1' ? 'blocked' : 'allowed',
          devices:
            memberId === '0'
              ? [
                  {
                    clientId: 'desk',
                    status: 'ready',
                    targetVersion: '2.0',
                    state: 'disabled',
                    version: '1.0',
                    lastSeenAt: '2026-01-02T12:00:00Z',
                    updatedAt: '2026-01-01T12:00:00Z',
                  },
                  { clientId: 'old', status: 'incompatible' },
                ]
              : [],
        })),
      };
    });
  const view = mount(Assignments, {
    props: { kind: 'plugin', member: membership(permissions) },
    global: { plugins: [createAurigaI18n(locale)] },
  });
  cleanup = () => view.unmount();
  const el = (id: string) => view.get('[data-testid="' + id + '"]');
  const click = async (id: string) => {
    await el(id).trigger('click');
    await flushPromises();
  };
  const set = async (id: string, value: string | boolean) => {
    await el(id).setValue(value);
    await flushPromises();
  };
  const start = async () => {
    await click('desktop-create');
    await set('plugin-p', true);
  };
  await flushPromises();
  return { view, el, click, set, start, get, list, request };
}

it('defaults to desktop for plugins, filters and pages, retaining history and skill distribution', async () => {
  const { view, get, click, set, el } = await setup(access, 'en');
  expect(get).toHaveBeenCalledWith(base + '?limit=20', expect.anything());
  expect(el('desktop-tab').attributes('aria-pressed')).toBe('true');
  expect(el('desktop-rules').text()).toContain('Latest compatible');
  await set('desktop-filter-scope', 'group');
  await set('desktop-filter-mode', 'required');
  await view
    .get('[data-testid="desktop-rules"] button[aria-label="Next page"]')
    .trigger('click');
  await flushPromises();
  expect(get).toHaveBeenLastCalledWith(
    base + '?limit=20&cursor=n%2B&scope=group&installationMode=required',
    expect.anything(),
  );
  await click('history-tab');
  expect(view.find('[data-testid="desktop-rules"]').exists()).toBe(false);
  expect(el('assignment-create').text()).toBeTruthy();
  await view.setProps({ kind: 'skill' });
  expect(view.find('[data-testid="desktop-tab"]').exists()).toBe(false);
});
it('previews every direct group member in chunks for mixed policies and retries only the uncertain package', async () => {
  const { view, el, click, set, start, list, request } = await setup();
  await start();
  await set('plugin-q', true);
  await set('policy-q', 'fixed');
  expect(el('version-q').text()).not.toContain('2.0.0');
  await set('version-q', 'v');
  await set('desktop-scope', 'group');
  expect(el('desktop-group').text()).toContain('Product / UX');
  await set('desktop-group', 'g');
  await set('desktop-mode', 'required');
  await click('desktop-preview');
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ groupId: 'g', cursor: 'tail', status: 'active' }),
  );
  const calls = request.mock.calls;
  expect(calls).toHaveLength(4);
  const previewKeys = calls.map(([, init]) => {
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('If-Match')).toBe('"0"');
    expect(headers.get('Idempotency-Key')).toBeTruthy();
    return headers.get('Idempotency-Key');
  });
  expect(new Set(previewKeys).size).toBe(4);
  expect(
    calls.map(([url, init]) => [
      url,
      JSON.parse(String(init?.body)).memberIds.length,
    ]),
  ).toEqual([
    [preview, 50],
    [preview, 1],
    [preview, 50],
    [preview, 1],
  ]);
  const p = {
    ...draft,
    scope: 'group',
    targetId: 'g',
    installationMode: 'required',
  };
  const q = { ...p, packageId: 'q', versionPolicy: 'fixed', versionId: 'v' };
  expect(JSON.parse(String(calls[3]![1]?.body))).toEqual({
    rule: q,
    memberIds: ['50'],
  });
  expect(view.text()).toContain('无设备明细 50 人');
  expect(view.text()).toContain('缺少授权 1');
  expect(view.text()).toContain('无兼容版 1');
  request
    .mockResolvedValueOnce(row)
    .mockRejectedValueOnce(new Error('network'));
  await click('desktop-save');
  expect(JSON.parse(String(calls[4]![1]?.body))).toEqual(p);
  expect(JSON.parse(String(calls[5]![1]?.body))).toEqual(q);
  const headers = (i: number) => new Headers(calls[i]![1]?.headers);
  expect(calls[4]![0]).toBe(base);
  expect(calls[4]![1]?.method).toBe('POST');
  expect(headers(4).get('Idempotency-Key')).toBeTruthy();
  expect(previewKeys).not.toContain(headers(4).get('Idempotency-Key'));
  expect(headers(4).get('If-Match')).toBe('"0"');
  expect(headers(4).get('Idempotency-Key')).not.toBe(
    headers(5).get('Idempotency-Key'),
  );
  expect(view.text()).toContain('已登记');
  await click('desktop-retry');
  expect(calls).toHaveLength(7);
  expect(calls[6]).toEqual(calls[5]);
});
it('searches names and email, clears and pages beyond 50, previews only the selected member and blocks conflicts', async () => {
  const { el, set, start, click, request, list, view } = await setup();
  await start();
  await set('desktop-scope', 'member');
  await set('member-query', 'alice@example.com');
  await el('member-query').trigger('keydown.enter');
  await flushPromises();
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: 'alice@example.com' }),
  );
  await set('member-query', '');
  await click('member-next');
  expect(el('desktop-member').attributes('aria-label')).toBe('目标成员');
  expect(el('desktop-member').text()).toContain('Alice 50');
  await set('desktop-member', '50');
  await set('desktop-mode', 'default');
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '50',
        status: 'allowed',
        devices: [{ clientId: 'x', status: 'conflict' }],
      },
    ],
  });
  await click('desktop-preview');
  expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toEqual({
    memberIds: ['50'],
    rule: {
      ...draft,
      scope: 'member',
      targetId: '50',
      installationMode: 'default',
    },
  });
  expect(el('desktop-save').attributes('disabled')).toBeDefined();
  expect(view.text()).toContain('策略冲突');
  await click('desktop-edit');
  await set('desktop-scope', 'tenant');
  expect(view.find('[data-testid="desktop-save"]').exists()).toBe(false);
});
it.each(['zh-CN', 'en'] as const)(
  'separates missing member reports from reported devices and refreshes the guidance in %s',
  async (locale) => {
    const { view, click, request, list, get, set } = await setup(
      access,
      locale,
    );
    const zh = locale === 'zh-CN';
    get.mockResolvedValue({
      items: [{ ...row, scope: 'group', targetId: 'g' }],
      total: 1,
    });
    await set('desktop-filter-scope', 'group');
    const activeMembers = { items: members.slice(0, 3) as never };
    list
      .mockResolvedValueOnce(activeMembers)
      .mockResolvedValueOnce(activeMembers);
    const devices = [
      {
        clientId: 'desk-a',
        status: 'ready',
        lastSeenAt: '2026-01-02T12:00:00Z',
        state: 'removed',
        version: '1.1.0',
        updatedAt: '2026-01-02T11:59:00Z',
      },
      {
        clientId: 'desk-b',
        status: 'ready',
        lastSeenAt: '2026-01-02T12:00:01Z',
        supportsAutoInstall: true,
      },
    ];
    const rows = [
      { memberId: '0', status: 'outside', devices: [] },
      { memberId: '1', status: 'allowed', devices },
    ];
    request.mockResolvedValueOnce({
      items: [...rows, { memberId: '2', status: 'allowed', devices: [] }],
    });
    await click('desktop-status');
    const count = zh ? '无设备明细' : 'Members without device details';
    const empty = zh ? '尚无桌面设备上报' : 'No desktop device report yet';
    const tip = zh ? '登录桌面客户端' : 'sign in to the desktop client';
    expect(view.text()).toContain(zh ? '覆盖成员 2 人' : 'Members covered 2');
    expect(view.text()).toContain(
      zh ? '桌面设备记录 2 条' : 'Desktop device records 2',
    );
    expect(view.text()).toContain(
      zh ? '可能包含旧记录' : 'may include older records',
    );
    expect(view.text()).toContain(count + ' 1');
    expect(view.text()).toContain(zh ? '范围外 1 人' : 'Outside scope 1');
    expect(view.text()).toContain(
      zh ? '自动安装能力未知 1 台' : 'Automatic installation support unknown 1',
    );
    expect(view.text()).toContain(tip);
    expect(view.text()).toContain(zh ? '云端 Agent' : 'cloud Agent');
    const articles = view.findAll('article');
    expect(articles[0]!.text()).not.toContain(empty);
    expect(articles[2]!.text()).toContain(empty);
    const observation = articles[1]!
      .findAll('[data-testid="last-known"]')[0]!
      .text();
    expect(observation).toContain(zh ? '未安装' : 'Not installed');
    expect(observation).not.toContain(zh ? '已卸载' : 'Uninstalled');
    expect(observation).toContain('1.1.0');
    request.mockResolvedValueOnce({
      items: [
        ...rows,
        {
          memberId: '2',
          status: 'allowed',
          devices: [
            {
              clientId: 'desk-c',
              status: 'ready',
              lastSeenAt: '2026-01-02T12:00:02Z',
            },
          ],
        },
      ],
    });
    await click('desktop-status-refresh');
    expect(view.text()).toContain(count + ' 0');
    expect(view.text()).toContain(
      zh ? '桌面设备记录 3 条' : 'Desktop device records 3',
    );
    expect(view.text()).not.toContain(tip);
    expect(view.text()).not.toContain(empty);
    expect(request.mock.calls.map(([url]) => url)).toEqual([preview, preview]);
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ groupId: 'g' }),
    );
    expect(
      JSON.parse(String(request.mock.calls[1]![1]?.body)).rule,
    ).toMatchObject({ scope: 'group', targetId: 'g' });
  },
);

it.each(['zh-CN', 'en'] as const)(
  'drops member guidance when a second administrator deactivates the rule in %s',
  async (locale) => {
    const { view, get, list, click } = await setup(access, locale);
    const zh = locale === 'zh-CN';
    const tip = zh ? '登录桌面客户端' : 'sign in to the desktop client';
    list.mockResolvedValue({ items: [members[2]] as never });
    await click('desktop-status');
    expect(view.text()).toContain(tip);
    get.mockResolvedValue({
      items: [{ ...row, revision: 8, active: false }],
      total: 1,
    });
    await click('desktop-status-refresh');
    expect(view.text()).not.toContain(tip);
    expect(view.find('article').exists()).toBe(false);
    expect(view.text()).toContain(
      zh ? '规则已变更或移出当前页' : 'The rule changed or left this page',
    );
    for (const action of ['status-refresh', 'preview', 'save']) {
      expect(view.find('[data-testid="desktop-' + action + '"]').exists()).toBe(
        false,
      );
    }
    await click('desktop-close');
    await click('desktop-status');
    expect(view.text()).toContain(
      zh ? '此规则已停用' : 'This rule is inactive',
    );
    expect(view.text()).not.toContain(tip);
  },
);

const filteredPage = base + '?limit=20&scope=group&installationMode=required';
const secondPage =
  base + '?limit=20&cursor=n%2B&scope=group&installationMode=required';
const groupRule = {
  ...row,
  scope: 'group',
  targetId: 'g',
  installationMode: 'required',
};
async function openSecondPage() {
  const ui = await setup(access, 'en');
  const { view, get, list, set } = ui;
  vi.spyOn(orgAdminApi, 'group').mockResolvedValue({
    id: 'g',
    name: 'UX',
  } as never);
  get.mockResolvedValue({
    items: [groupRule],
    total: 21,
    nextCursor: 'n+',
  });
  await set('desktop-filter-scope', 'group');
  await set('desktop-filter-mode', 'required');
  await view
    .get('[data-testid="desktop-rules"] button[aria-label="Next page"]')
    .trigger('click');
  await flushPromises();
  list.mockResolvedValue({ items: [members[2]] as never });
  get.mockClear();
  return ui;
}
const invalidPage = () =>
  new ApiError({
    title: 'Invalid',
    status: 400,
    code: 'common.validation_failed',
  });

it('checks the filtered cursor page before showing status and rejects a different rule', async () => {
  const { view, get, click } = await openSecondPage();
  get.mockResolvedValue({
    items: [{ ...groupRule, id: 'other' }],
    total: 21,
  });
  await click('desktop-status');
  expect(get).toHaveBeenNthCalledWith(
    1,
    secondPage,
    expect.objectContaining({
      cache: 'no-store',
      signal: expect.any(globalThis.AbortSignal),
    }),
  );
  expect(get).toHaveBeenNthCalledWith(2, secondPage, expect.anything());
  expect(view.text()).toContain('The rule changed or left this page');
  expect(view.find('article').exists()).toBe(false);
  expect(view.text()).not.toContain('sign in to the desktop client');
});

it.each(['open', 'refresh'])(
  'recovers from a cursor rejected during status %s without losing the filters',
  async (action) => {
    const { view, get, click } = await openSecondPage();
    if (action === 'refresh') {
      await click('desktop-status');
      expect(view.text()).toContain('sign in to the desktop client');
      get.mockClear();
    }
    get.mockRejectedValueOnce(invalidPage());
    await click(
      action === 'open' ? 'desktop-status' : 'desktop-status-refresh',
    );
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      secondPage,
      filteredPage,
    ]);
    expect(view.text()).toContain('The page expired');
    expect(view.find('article').exists()).toBe(false);
    expect(view.text()).not.toContain('sign in to the desktop client');
    expect(view.find('[data-testid="desktop-status-refresh"]').exists()).toBe(
      false,
    );
    await click('desktop-close');
    await click('desktop-status');
    expect(get).toHaveBeenLastCalledWith(filteredPage, expect.anything());
    expect(view.text()).toContain('sign in to the desktop client');
  },
);

it('retains the cursor on preview validation errors and on network errors', async () => {
  const { view, get, click, request } = await openSecondPage();
  request.mockRejectedValueOnce(invalidPage());
  await click('desktop-status');
  expect(get).not.toHaveBeenCalled();
  expect(view.text()).toContain('common.validation_failed');
  get.mockRejectedValueOnce(new Error('offline'));
  await click('desktop-status-refresh');
  expect(view.text()).not.toContain('The page expired');
  await click('desktop-status-refresh');
  expect(get.mock.calls.map(([url]) => url)).toEqual([secondPage, secondPage]);
  expect(view.text()).toContain('sign in to the desktop client');
});

it.each([true, false])(
  'rechecks a missing preview without obscuring the original error when unchanged (changed=%s)',
  async (changed) => {
    const { view, get, click, request } = await openSecondPage();
    request.mockRejectedValueOnce(
      new ApiError({ title: 'Missing', status: 404, code: 'common.not_found' }),
    );
    if (changed)
      get.mockResolvedValue({
        items: [{ ...groupRule, active: false, revision: 8 }],
        total: 21,
      });
    await click('desktop-status');
    expect(get).toHaveBeenNthCalledWith(1, secondPage, expect.anything());
    expect(view.text()).toContain(
      changed ? 'The rule changed or left this page' : 'common.not_found',
    );
    expect(view.find('article').exists()).toBe(false);
    expect(view.find('[data-testid="desktop-status-refresh"]').exists()).toBe(
      !changed,
    );
  },
);

it('ignores a stale check that finishes after closing and reopening the dialog', async () => {
  const { view, get, click } = await openSecondPage();
  let fail!: (reason: unknown) => void;
  get.mockImplementationOnce(
    () =>
      new Promise<never>((_, reject) => {
        fail = reject;
      }),
  );
  await click('desktop-status');
  const signal = get.mock.calls[0]![1]?.signal;
  expect(signal?.aborted).toBe(false);
  await click('desktop-close');
  expect(signal?.aborted).toBe(true);
  await click('desktop-status');
  fail(invalidPage());
  await flushPromises();
  expect(get.mock.calls.map(([url]) => url)).toEqual([secondPage, secondPage]);
  expect(view.text()).toContain('sign in to the desktop client');
  expect(view.text()).not.toContain('The page expired');
});

it('clears stale device data on a failed rule check and allows a fresh retry', async () => {
  const { view, get, list, click } = await setup();
  list.mockResolvedValue({ items: [members[2]] as never });
  await click('desktop-status');
  expect(view.text()).toContain('登录桌面客户端');
  get.mockRejectedValueOnce(new Error('network'));
  await click('desktop-status-refresh');
  expect(view.find('article').exists()).toBe(false);
  expect(view.text()).not.toContain('登录桌面客户端');
  expect(view.find('[role="alert"]').exists()).toBe(true);
  await click('desktop-status-refresh');
  expect(view.text()).toContain('登录桌面客户端');
});

it('does not ask blocked or conflicting members to sign in to fix missing details', async () => {
  const { view, click, request, list } = await setup();
  list.mockResolvedValueOnce({ items: members.slice(0, 2) as never });
  request.mockResolvedValueOnce({
    items: [
      { memberId: '0', status: 'blocked', devices: [] },
      { memberId: '1', status: 'conflict', devices: [] },
    ],
  });
  await click('desktop-status');
  expect(view.text()).toContain('无设备明细 2 人');
  expect(view.text()).toContain('冲突成员 1');
  expect(view.text()).toContain('缺少授权 1');
  expect(view.text()).not.toContain('尚无桌面设备上报');
  expect(view.text()).not.toContain('登录桌面客户端');
});

it('keeps inactive desktop rules informational even without a device report', async () => {
  const { view, get, set, click, list, request } = await setup();
  get.mockResolvedValue({ items: [{ ...row, active: false }], total: 1 });
  await set('desktop-filter-scope', 'tenant');
  list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
  request.mockResolvedValueOnce({
    items: [{ memberId: '0', status: 'allowed', devices: [] }],
  });
  await click('desktop-status');
  expect(view.text()).toContain('此规则已停用');
  expect(view.text()).toContain('无设备明细 1 人');
  expect(view.text()).not.toContain('登录桌面客户端');
});

it('queries device status separately from registration, steps up and deactivates with the exact revision', async () => {
  const { view, click, request } = await setup();
  const verify = vi.fn().mockResolvedValue(undefined);
  const unbind = bindStepUp(verify);
  try {
    request.mockRejectedValueOnce(
      new ApiError({
        title: 'Verify',
        status: 403,
        code: 'iam.step_up_required',
      }),
    );
    await click('desktop-status');
    expect(verify).toHaveBeenCalledOnce();
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
    expect(view.text()).toContain('已停用');
    expect(view.text()).toContain('desk');
    expect(view.text()).toContain('1.0');
    expect(view.text()).toContain('2.0');
    expect(JSON.parse(String(request.mock.calls[0]![1]?.body)).rule).toEqual(
      draft,
    );
    await click('desktop-close');
    await click('desktop-remove');
    request.mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(
      new ApiError({
        title: 'Changed',
        status: 412,
        code: 'common.precondition_failed',
      }),
    );
    await click('confirm-action');
    await click('desktop-remove-retry');
    await click('confirm-action');
    const calls = request.mock.calls.slice(-2);
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]![0]).toBe(base + '/r');
    expect(calls[0]![1]?.method).toBe('DELETE');
    expect(
      new Headers(calls[0]![1]?.headers).get('Idempotency-Key'),
    ).toBeTruthy();
    expect(new Headers(calls[0]![1]?.headers).get('If-Match')).toBe('"7"');
    expect(view.text()).toContain('数据已变化');
  } finally {
    unbind();
  }
});
it('does not expose incomplete previews or stale results when permissions change', async () => {
  const { view, click, start, request, el } = await setup();
  await start();
  request.mockResolvedValueOnce({ items: [] });
  await click('desktop-preview');
  expect(view.find('[data-testid="desktop-save"]').exists()).toBe(false);
  expect(view.text()).toContain('预览不完整');
  await click('desktop-preview');
  expect(el('desktop-save').attributes('disabled')).toBeUndefined();
  await view.setProps({ member: membership([access[0]!]) });
  await flushPromises();
  expect(view.find('[data-testid="desktop-save"]').exists()).toBe(false);
  expect(view.text()).not.toContain('Alice 0');
  expect(el('desktop-create').attributes('disabled')).toBeDefined();
  expect(el('desktop-status').attributes('disabled')).toBeDefined();
  await view.setProps({ member: membership([]) });
  await flushPromises();
  expect(view.find('[data-testid="desktop-create"]').exists()).toBe(false);
});

it('ignores late member search responses after switching to a group', async () => {
  const { start, set, el, list, click, request } = await setup();
  await start();
  await set('desktop-scope', 'member');
  let resolve!: (value: Awaited<ReturnType<typeof orgApi.listMembers>>) => void;
  list.mockImplementationOnce(
    () =>
      new Promise<Awaited<ReturnType<typeof orgApi.listMembers>>>((done) => {
        resolve = done;
      }),
  );
  await set('member-query', 'Alice');
  await el('member-query').trigger('keydown.enter');
  await set('desktop-scope', 'group');
  await set('desktop-group', 'g');
  resolve({ items: members.slice(0, 1) as never });
  await flushPromises();
  expect(el('desktop-group').text()).not.toContain('Alice');
  await click('desktop-preview');
  expect(
    JSON.parse(String(request.mock.calls[0]![1]?.body)).rule.targetId,
  ).toBe('g');
});

it('stops the batch if verification is cancelled and continues with the original key only on explicit retry', async () => {
  const { start, set, click, request } = await setup();
  await start();
  await set('plugin-q', true);
  await click('desktop-preview');
  request.mockClear();
  const unbind = bindStepUp(() => Promise.reject(new Error('Cancelled')));
  try {
    request.mockRejectedValueOnce(
      new ApiError({
        title: 'Verify',
        status: 403,
        code: 'iam.step_up_required',
      }),
    );
    await click('desktop-save');
    expect(request).toHaveBeenCalledTimes(1);
    await click('desktop-retry');
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
    expect(JSON.parse(String(request.mock.calls[2]![1]?.body)).packageId).toBe(
      'q',
    );
  } finally {
    unbind();
  }
});

it('keeps the last automatic run independent of manual changes and missing reports', async () => {
  const { view, click, list, request } = await setup();
  const reportedAt = '2026-01-02T12:00:00Z';
  const updatedAt = '2026-01-03T14:00:00Z';
  const device = {
    clientId: 'desktop-a',
    lastSeenAt: '2026-01-04T12:00:00Z',
    status: 'ready',
    targetVersion: '3.0',
    state: 'disabled',
    version: '2.0',
    updatedAt,
  };
  list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '0',
        status: 'allowed',
        devices: [
          {
            ...device,
            lastRun: {
              runId: 'first',
              status: 'applied',
              version: '1.0',
              reportedAt,
            },
          },
          { ...device, clientId: 'desktop-b', state: 'applied' },
          {
            ...device,
            clientId: 'desktop-c',
            state: 'removed',
            lastRun: { runId: 'second', status: 'skipped', reportedAt },
          },
        ],
      },
    ],
  });
  await click('desktop-status');
  const devices = view.findAll('article dl');
  expect(devices).toHaveLength(3);
  const first = devices[0]!;
  const run = first.get('[data-testid="last-run"]');
  expect(run.text()).toContain('上次自动执行');
  expect(run.text()).toContain('已应用');
  expect(run.text()).toContain('1.0');
  expect(run.text()).toContain(new Date(reportedAt).toLocaleString('zh-CN'));
  expect(run.text()).not.toContain('2.0');
  const current = first.get('[data-testid="last-known"]');
  expect(current.text()).toContain('已停用');
  expect(current.text()).toContain('2.0');
  expect(current.text()).toContain(new Date(updatedAt).toLocaleString('zh-CN'));
  expect(current.text()).not.toContain('1.0');
  expect(devices[1]!.get('[data-testid="last-run"] dd').text()).toBe(
    '暂无上报',
  );
  const skipped = devices[2]!.get('[data-testid="last-run"]');
  expect(skipped.text()).toContain('已跳过');
  expect(skipped.text()).not.toMatch(/2\.0|3\.0/);
});

it.each(['zh-CN', 'en'] as const)(
  'shows local versions and enablement separately from market state in %s',
  async (locale) => {
    const { view, click, request, list } = await setup(access, locale);
    const reportedAt = '2026-01-02T12:00:00Z';
    list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
    request.mockResolvedValueOnce({
      items: [
        {
          memberId: '0',
          status: 'allowed',
          devices: [
            {
              status: 'local_development',
              version: '0.9.0-dev',
              enabled: false,
            },
            { status: 'local_newer', version: '3.0.0', enabled: true },
          ].map((run) => ({
            clientId: run.status,
            lastSeenAt: reportedAt,
            status: run.status === 'local_newer' ? 'no_downgrade' : 'ready',
            targetVersion: '2.0.0',
            state: 'applied',
            version: '1.0.0',
            updatedAt: reportedAt,
            lastRun: { ...run, runId: 'run-' + run.status, reportedAt },
          })),
        },
      ],
    });
    await click('desktop-status');
    const runs = view
      .findAll('[data-testid="last-run"] dd')
      .map((r) => r.text().replace(/\s+/g, ' '));
    expect(runs[0]).toContain(
      locale === 'en'
        ? 'Local development build 0.9.0-dev · Disabled'
        : '本地开发版 0.9.0-dev · 已停用',
    );
    expect(view.text()).toContain(
      locale === 'en'
        ? 'Automatic downgrade blocked'
        : '保留本地版本，不自动降级',
    );
    expect(runs[1]).toContain(
      locale === 'en'
        ? 'Newer installed marketplace version 3.0.0 · Enabled'
        : '本地市场版本较高 3.0.0 · 已启用',
    );
    for (const state of view.findAll('[data-testid="last-known"] dd')) {
      expect(state.text()).toContain('1.0.0');
      expect(state.text()).not.toMatch(/0\.9\.0-dev|3\.0\.0/);
    }
  },
);

it('translates all automatic outcomes without treating past conflicts as current ones', async () => {
  const { view, start, click, el, request, list } = await setup(access, 'en');
  await start();
  const statuses = [
    'applied',
    'failed',
    'skipped',
    'incompatible',
    'conflict',
    'blocked',
    'opted_out',
    'unknown',
  ];
  const reportedAt = '2026-01-02T12:00:00Z';
  list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '0',
        status: 'allowed',
        devices: statuses.map((status) => ({
          clientId: status,
          lastSeenAt: reportedAt,
          status: 'ready',
          lastRun: { runId: 'run-' + status, status, reportedAt },
        })),
      },
    ],
  });
  await click('desktop-preview');
  const runs = view.findAll('[data-testid="last-run"]');
  expect(runs).toHaveLength(statuses.length);
  expect(runs[0]!.get('dt').text()).toBe('Last automatic run');
  expect(runs.map((r) => r.get('dd').text())).toEqual(
    [
      'Applied',
      'Failed',
      'Skipped',
      'No compatible version',
      'Policy conflict',
      'Blocked',
      'Opted out',
      'Unknown',
    ].map((label) => expect.stringContaining(label)),
  );
  expect(el('desktop-save').attributes('disabled')).toBeUndefined();
});

it('surfaces current conflicts first even for a member beyond the first page with no device', async () => {
  const { view, start, click, el, request } = await setup();
  await start();
  request
    .mockResolvedValueOnce({
      items: members
        .slice(0, 50)
        .map((m) => ({ memberId: m.id, status: 'blocked', devices: [] })),
    })
    .mockResolvedValueOnce({
      items: [{ memberId: '50', status: 'conflict', devices: [] }],
    });
  await click('desktop-preview');
  expect(view.text()).toContain('冲突成员 1');
  expect(view.text()).toContain('缺少授权 50');
  const details = view.get('details:has(article)');
  expect(details.attributes('open')).toBeDefined();
  expect(details.get('article').text()).toContain('Alice 50');
  expect(details.get('article').text()).toContain('版本策略冲突');
  expect(el('desktop-save').attributes('disabled')).toBeDefined();
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(['zh-CN', 'en'] as const)(
  'prompts for an exact employee ID and preserves leading zeros in %s',
  async (locale) => {
    const { start, set, el, list } = await setup(access, locale);
    await start();
    await set('desktop-scope', 'member');
    const hint = locale === 'en' ? 'exact employee ID' : '完整工号';
    expect(el('member-query').attributes('placeholder')).toContain(hint);
    expect(el('member-query').attributes('aria-label')).toContain(hint);
    await set('member-query', '000123');
    await el('member-query').trigger('keydown.enter');
    await flushPromises();
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '000123' }),
    );
  },
);

it('counts reapproval per device across preview batches and keeps prior results separate', async () => {
  const { start, click, el, view, request } = await setup();
  await start();
  const approvalVersionId = '01900000-0000-7000-8000-000000000018';
  const lastSeenAt = '2026-01-02T12:00:00Z';
  request
    .mockResolvedValueOnce({
      items: members.slice(0, 50).map((m) => ({
        memberId: m.id,
        status: 'allowed',
        devices:
          m.id === '0'
            ? [
                {
                  clientId: 'one',
                  lastSeenAt,
                  status: 'ready',
                  targetVersion: '2.0',
                },
                { clientId: 'two', lastSeenAt, status: 'incompatible' },
                { clientId: 'three', lastSeenAt, status: 'blocked' },
              ]
            : [],
      })),
    })
    .mockResolvedValueOnce({
      items: [
        {
          memberId: '50',
          status: 'allowed',
          devices: [
            {
              clientId: 'four',
              lastSeenAt,
              status: 'approval_required',
              approvalVersionId,
              targetVersion: '1.8',
              lastRun: {
                runId: 'previous',
                status: 'applied',
                version: '1.6',
                reportedAt: lastSeenAt,
              },
              state: 'disabled',
              version: '1.7',
              updatedAt: lastSeenAt,
            },
            { clientId: 'five', lastSeenAt, status: 'approval_required' },
            {
              clientId: 'six',
              lastSeenAt,
              status: 'ready',
              targetVersion: '2.0',
            },
          ],
        },
      ],
    });
  await click('desktop-preview');
  expect(view.text()).toContain('需重新审批 2 台');
  expect(view.text()).toContain('桌面设备记录 6 条');
  expect(view.text()).toContain('无设备明细 49 人');
  expect(view.text()).toContain('缺少授权 0');
  expect(view.text()).toContain('无兼容版 1');
  expect(view.text()).toContain('受限设备 1');
  expect(view.text()).toContain('冲突成员 0');
  expect(el('desktop-save').attributes('disabled')).toBeUndefined();
  const details = view.get('details:has(article)');
  expect(details.attributes('open')).toBeDefined();
  const member = details.get('article');
  expect(member.text()).toContain('Alice 50');
  expect(member.text()).not.toContain('已授权');
  const [withId, withoutId, ready] = member.findAll('dl');
  expect(withId!.text()).toContain('需重新审批');
  expect(withId!.text()).toContain('1.8');
  expect(withId!.get('code').attributes('title')).toBe(approvalVersionId);
  expect(withId!.get('[data-testid="last-run"]').text()).toContain(
    '已应用 1.6',
  );
  expect(withId!.get('[data-testid="last-known"]').text()).toContain(
    '已停用 1.7',
  );
  expect(withoutId!.text()).toContain('需重新审批');
  expect(withoutId!.find('code').exists()).toBe(false);
  expect(ready!.text()).toContain('可安装');
  expect(ready!.text()).not.toContain('需重新审批');
});

it('shows reapproval in English status details without a version number, keeping conflicts first', async () => {
  const { click, view, request, list } = await setup(access, 'en');
  list.mockResolvedValueOnce({ items: members.slice(0, 2) as never });
  const approvalVersionId = '01900000-0000-7000-8000-000000000019';
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '0',
        status: 'allowed',
        devices: [
          {
            clientId: 'device',
            lastSeenAt: '2026-01-02T12:00:00Z',
            status: 'approval_required',
            approvalVersionId,
          },
        ],
      },
      { memberId: '1', status: 'conflict', devices: [] },
    ],
  });
  await click('desktop-status');
  expect(view.text()).toContain('Devices requiring reapproval 1');
  expect(view.get('details:has(article) article').text()).toContain('Alice 1');
  const device = view.get('article dl');
  expect(device.text()).toContain('Reapproval required');
  expect(device.text()).toContain('Version ID for reapproval');
  expect(device.get('code').attributes('title')).toBe(approvalVersionId);
  expect(device.get('[data-testid="last-run"] dd').text()).toBe(
    'No report yet',
  );
});

it('still rejects unknown device statuses even when an approval version ID is present', async () => {
  const { start, click, view, request, list } = await setup();
  await start();
  list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '0',
        status: 'allowed',
        devices: [
          {
            clientId: 'device',
            lastSeenAt: '2026-01-02T12:00:00Z',
            status: 'unexpected',
            approvalVersionId: '01900000-0000-7000-8000-000000000019',
          },
        ],
      },
    ],
  });
  await click('desktop-preview');
  expect(view.text()).toContain('预览不完整');
  expect(view.find('[data-testid="desktop-save"]').exists()).toBe(false);
});

it('counts automatic install capability per device without double counting or replacing other outcomes', async () => {
  const { start, set, click, el, view, request, list } = await setup();
  await start();
  await set('desktop-mode', 'required');
  const lastSeenAt = '2026-01-02T12:00:00Z';
  list.mockResolvedValueOnce({ items: members.slice(0, 2) as never });
  request.mockResolvedValueOnce({
    items: [
      { memberId: '0', status: 'allowed', devices: [] },
      {
        memberId: '1',
        status: 'allowed',
        devices: [
          {
            clientId: 'legacy',
            lastSeenAt,
            status: 'unsupported',
            supportsAutoInstall: false,
            lastRun: {
              runId: 'previous',
              status: 'applied',
              version: '1.6',
              reportedAt: lastSeenAt,
            },
            state: 'disabled',
            version: '1.7',
            updatedAt: lastSeenAt,
          },
          {
            clientId: 'old',
            lastSeenAt,
            status: 'incompatible',
            supportsAutoInstall: false,
          },
          {
            clientId: 'modern',
            lastSeenAt,
            status: 'ready',
            supportsAutoInstall: true,
          },
          { clientId: 'unreported', lastSeenAt, status: 'ready' },
          { clientId: 'no-flag', lastSeenAt, status: 'unsupported' },
        ],
      },
    ],
  });
  await click('desktop-preview');
  expect(view.text()).toContain('暂不支持自动安装 3 台');
  expect(view.text()).toContain('自动安装能力未知 1 台');
  expect(view.text()).toContain('桌面设备记录 5 条');
  expect(view.text()).toContain('无设备明细 1 人');
  expect(view.text()).not.toContain('登录桌面客户端');
  expect(view.text()).toContain('无兼容版 1');
  expect(view.text()).toContain('受限设备 0');
  expect(view.text()).toContain('冲突成员 0');
  expect(el('desktop-save').attributes('disabled')).toBeUndefined();
  const details = view.get('details:has(article)');
  expect(details.attributes('open')).toBeDefined();
  const [legacy, old, modern, unreported, noFlag] = details.findAll('dl');
  for (const device of [legacy, old, noFlag]) {
    expect(device!.text()).toContain('客户端暂不支持自动安装');
    expect(device!.text()).not.toContain('自动安装能力未知');
  }
  expect(legacy!.get('[data-testid="last-run"]').text()).toContain(
    '已应用 1.6',
  );
  expect(legacy!.get('[data-testid="last-known"]').text()).toContain(
    '已停用 1.7',
  );
  expect(old!.text()).toContain('无兼容版');
  expect(modern!.text()).toContain('支持自动安装');
  expect(modern!.text()).not.toContain('暂不支持');
  expect(unreported!.text()).toContain('自动安装能力未知');
  expect(unreported!.text()).not.toContain('暂不支持');
});

it('separates unknown automatic install capability from explicit false in English status details', async () => {
  const { click, view, request, list } = await setup(access, 'en');
  const lastSeenAt = '2026-01-02T12:00:00Z';
  list.mockResolvedValueOnce({ items: members.slice(0, 1) as never });
  request.mockResolvedValueOnce({
    items: [
      {
        memberId: '0',
        status: 'allowed',
        devices: [
          {
            clientId: 'a',
            lastSeenAt,
            status: 'ready',
            supportsAutoInstall: false,
          },
          { clientId: 'b', lastSeenAt, status: 'approval_required' },
          {
            clientId: 'c',
            lastSeenAt,
            status: 'ready',
            supportsAutoInstall: true,
          },
        ],
      },
    ],
  });
  await click('desktop-status');
  expect(view.text()).toContain('Automatic installation unsupported 1');
  expect(view.text()).toContain('Automatic installation support unknown 1');
  expect(view.text()).toContain('Members without device details 0');
  const [legacy, unknown, modern] = view.findAll('article dl');
  expect(legacy!.text()).toContain(
    'This client does not support automatic installation',
  );
  expect(unknown!.text()).toContain('Automatic installation support unknown');
  expect(unknown!.text()).toContain('Reapproval required');
  expect(modern!.text()).toContain('Supports automatic installation');
});

it('opens an empty plugin catalog separately and clears an unmatched search without losing the draft', async () => {
  const { view, el, click, request } = await setup();
  vi.mocked(catalog.packages).mockResolvedValueOnce({ items: [] });
  await click('desktop-create');
  const hint = el('distribution-hint');
  expect(hint.text()).toContain('暂无可用插件');
  expect(hint.get('a').attributes('href')).toBe('/resources/plugins');
  expect(hint.get('a').attributes('target')).toBe('_blank');
  expect(el('desktop-preview').attributes('disabled')).toBeDefined();
  await hint.get('button').trigger('click');
  await flushPromises();
  expect(view.find('[data-testid="plugin-q"]').exists()).toBe(true);
  const search = view.get('.editor input[type="search"]');
  await search.setValue('no-match');
  expect(view.find('[data-testid="distribution-hint"]').exists()).toBe(false);
  expect(view.find('[data-testid="plugin-p"]').exists()).toBe(false);
  await view.get('.editor [role="status"] button').trigger('click');
  expect((search.element as HTMLInputElement).value).toBe('');
  expect(view.find('[data-testid="plugin-p"]').exists()).toBe(true);
  expect(view.find('[data-testid="plugin-q"]').exists()).toBe(true);
  expect(request).not.toHaveBeenCalled();
});
it('avoids a dead-end link when a distributor cannot enter the catalog', async () => {
  const { el, click, request } = await setup(
    ['resource.distributions.manage', 'org.members.read'],
    'en',
  );
  vi.mocked(catalog.packages).mockResolvedValueOnce({
    items: [
      {
        id: 'p',
        kind: 'plugin',
        enabled: true,
        tenantId: 'another',
        name: 'Hidden',
      } as never,
    ],
  });
  await click('desktop-create');
  const hint = el('distribution-hint');
  expect(hint.text()).toContain('resource administrator');
  expect(hint.find('a').exists()).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
it('refreshes only the fixed versions, retaining the selected plugin until a valid version is chosen', async () => {
  const { view, el, start, set, request } = await setup([
    ...access,
    'resource.versions.publish',
  ]);
  vi.mocked(catalog.versions)
    .mockResolvedValueOnce({
      items: [
        {
          id: 'gone',
          packageId: 'p',
          kind: 'plugin',
          state: 'published',
          filesRetired: true,
          version: '1.0',
        } as never,
      ],
    })
    .mockResolvedValueOnce({
      items: [
        {
          id: 'vv',
          packageId: 'p',
          kind: 'plugin',
          state: 'published',
          version: '1.2.3',
        } as never,
      ],
    });
  await start();
  await set('policy-p', 'fixed');
  const hint = el('distribution-hint');
  expect(hint.get('a').attributes('href')).toBe('/resources/plugins/published');
  expect(el('desktop-preview').attributes('disabled')).toBeDefined();
  await hint.get('button').trigger('click');
  await flushPromises();
  expect(catalog.packages).toHaveBeenCalledTimes(2);
  expect(catalog.versions).toHaveBeenCalledTimes(2);
  expect(view.find('[data-testid="distribution-hint"]').exists()).toBe(false);
  expect(el('version-p').text()).toContain('1.2.3');
  expect(el('desktop-preview').attributes('disabled')).toBeDefined();
  await set('version-p', 'vv');
  expect(el('desktop-preview').attributes('disabled')).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});
