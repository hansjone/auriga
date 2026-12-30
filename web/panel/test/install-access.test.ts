import { afterEach, expect, it, vi } from 'vitest';
import { AurigaTeamPanel } from '../src';
import { DesktopCatalog } from '../src/desktop-catalog';
import { flushPromises, mountPanel, type NativeWrapper } from './native-host';

const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const scope = { ownerId: id(3), generation: 'desktop-access' };
const identity = { tenantId: id(1), ownerId: scope.ownerId };
const pack = (n: number, state: string) => ({
  ...identity,
  id: id(n),
  name: 'sample-' + n,
  kind: 'plugin',
  enabled: true,
  defaultVersionId: id(100 + n),
  market: {
    version: '2.0.0',
    displayName: { 'zh-CN': '编辑器' + n, en: 'Editor ' + n },
    description: { 'zh-CN': '编辑文档', en: 'Edit documents' },
    tags: ['办公'],
    starred: false,
    starCount: 0,
    installationCount: 0,
  },
  installAccess: {
    state,
    reason: state === 'restricted' ? undefined : '审批意见' + n,
  },
});
const ready = (n: number) => ({
  packageId: id(n),
  planId: id(300 + n),
  installationMode: 'required',
  status: 'ready',
  installationRevision: 7,
  releaseSequence: 3,
  identity: {
    tenantId: id(1),
    packageId: id(n),
    kind: 'plugin',
    version: '1.8.0',
    versionId: id(200 + n),
    manifestDigest: 'sha256:' + 'a'.repeat(64),
  },
});
const approval = (n: number, approvalVersionId = id(200 + n)) => ({
  packageId: id(n),
  installationMode: 'optional',
  installationRevision: 0,
  status: 'approval_required',
  approvalVersionId,
});
let w: NativeWrapper;
afterEach(() => {
  vi.unstubAllGlobals();
  if (!w) return;
  const session = w.element.context?.catalogSession;
  w.unmount();
  if (session) AurigaTeamPanel.clearCatalog(session);
});
async function open(
  items: unknown[],
  options: {
    portal?: true;
    plan?: unknown[];
    planError?: number;
    nativeDetail?: { id: string; [key: string]: unknown };
    planFailure?: string;
    inventory?: object;
    request?: () => Response;
  } = {},
) {
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/desktop-plan' || path === 'catalog/install-requests')
      expect(init?.method).toBe('POST');
    if (path.startsWith('catalog/packages?'))
      return Response.json({ items, total: items.length });
    if (path === 'catalog/installations' || path === 'catalog/local-inventory')
      return Response.json({
        identity,
        items: [],
        sharedAvailable: true,
        ...options.inventory,
      });
    if (path === 'catalog/desktop-plan')
      return Response.json(
        options.planFailure
          ? { code: options.planFailure }
          : { items: options.plan ?? [] },
        { status: options.planError ?? 200 },
      );
    if (
      options.nativeDetail &&
      path.endsWith('/versions/' + options.nativeDetail.id)
    )
      return Response.json(options.nativeDetail);
    if (path === 'catalog/install-requests' && options.request)
      return options.request();
    if (path === 'catalog/actions') return Response.json({ accepted: true });
    if (path.includes('/versions?'))
      return Response.json({
        items: [
          {
            kind: 'plugin',
            packageId: id(4),
            id: id(104),
            state: 'published',
            version: '2.0.0',
            manifest: { kind: 'plugin', permissions: {} },
          },
        ],
      });
    return Response.json({}, { status: 404 });
  });
  w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    catalogSession: { ...scope, portal: options.portal },
    fetch,
  });
  await flushPromises();
  const calls = (route: string) =>
    fetch.mock.calls.filter(([path]) => path === 'catalog/' + route);
  return {
    calls,
    bodies: (route: string) =>
      calls(route).map(([, init]) => JSON.parse(String(init?.body))),
    details: () =>
      fetch.mock.calls.filter(([path]) => path.includes('packages/')),
  };
}
const card = (n: number) => `[data-package-id="${id(n)}"]`;

it('invalidates earlier pages and version caches when a search returns a restriction', async () => {
  let state = 'allowed';
  const calls: string[] = [];
  const catalog = new DesktopCatalog(async (path) => {
    calls.push(path);
    if (path.startsWith('catalog/packages?'))
      return Response.json({ items: [pack(4, state)], total: 1 });
    if (path === 'catalog/desktop-plan')
      return Response.json({ items: state === 'allowed' ? [ready(4)] : [] });
    return Response.json({ identity, items: [] });
  }, scope);
  const query = { page: 1, pageSize: 24, search: '', sort: '' as const };
  try {
    await catalog.refresh(undefined, query);
    const original = catalog.pageFor(query)!.packages[0];
    const signal = new AbortController().signal;
    await catalog.versionsFor(original, signal);
    expect(catalog.versions.has(original.id)).toBe(true);
    state = 'restricted';
    await catalog.refresh(original, { ...query, search: 'Editor' }, false);
    expect(catalog.versions.has(original.id)).toBe(false);
    await catalog.refresh(undefined, query, false);
    expect(catalog.pageFor(query)?.packages[0].installAccess?.state).toBe(
      'restricted',
    );
    await catalog.star(original);
    await expect(catalog.versionsFor(original, signal)).rejects.toThrow();
    expect(calls.filter((path) => path.includes('packages/'))).toHaveLength(1);
  } finally {
    catalog.dispose();
  }
});

it('keeps expired grants and duplicate plan results out of installation', async () => {
  const expired = {
    ...pack(5, 'allowed'),
    installAccess: { state: 'allowed', expiresAt: '2020-01-01T00:00:00Z' },
  };
  const { bodies } = await open([pack(4, 'allowed'), expired], {
    plan: [ready(4), ready(4), ready(5)],
  });
  expect(bodies('desktop-plan')).toEqual([{ packageIds: [id(4)] }]);
  expect(w.get(card(5)).text()).toContain('已到期');
  expect(w.find(card(5) + ' .resource-star').exists()).toBe(false);
  expect(w.find('.resource-card-action').exists()).toBe(false);
});

it('does not accept an application receipt for another account', async () => {
  await open([pack(4, 'requestable')], {
    planError: 404,
    request: () =>
      Response.json({
        packageId: id(4),
        kind: 'plugin',
        accountId: id(99),
        status: 'pending',
      }),
  });
  await click(card(4) + ' .resource-card-action');
  await w.get('textarea').setValue('项目需要');
  w.get('button[type=submit]').element.click();
  await flushPromises();
  expect(w.get('textarea').element.value).toBe('项目需要');
  expect(w.get(card(4)).text()).not.toContain('待审批');
  expect(w.find('[role=alert]').exists()).toBe(true);
});
async function click(selector: string) {
  await w.get(selector).trigger('click');
  await flushPromises();
}

it('keeps restricted cards summary-only even during native identity resolution', async () => {
  const { details, bodies } = await open(
    ['restricted', 'pending', 'rejected', 'unknown'].map((state, i) =>
      pack(4 + i, state),
    ),
    {
      planError: 404,
      inventory: {
        localResources: [
          {
            kind: 'plugin',
            state: 'installed',
            id: 'native',
            name: '@example/native',
          },
        ],
      },
    },
  );
  expect(details()).toHaveLength(0);
  expect(bodies('desktop-plan')).toEqual([
    { packageIds: [4, 5, 6, 7].map(id) },
  ]);
  expect(w.text()).toContain('编辑文档');
  expect(w.text()).toContain('办公');
  expect(w.get(card(4)).text()).toContain('仅查看');
  expect(w.get(card(5)).text()).toContain('待审批');
  expect(w.get(card(6)).text()).toContain('已驳回');
  expect(w.get(card(6)).text()).toContain('审批意见6');
  expect(w.find('.resource-card-detail-btn,.resource-star').exists()).toBe(
    false,
  );
  expect(w.findAll('.resource-card-action')).toHaveLength(1);
  expect(w.get(card(6) + ' .resource-card-action').text()).toBe('重新申请');
  await click(card(4));
  w.get(card(5)).element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  expect(details()).toHaveLength(0);
});

it.each(['rejected', 'permissions'])(
  'allows a new application after %s, then fences pending duplicates',
  async (mode) => {
    const rejected = mode === 'rejected';
    const reason = rejected ? '请补充项目名称' : '兼容版本需重新授权';
    const item = pack(4, rejected ? 'rejected' : 'allowed');
    if (rejected) item.installAccess.reason = reason;
    const { bodies, details } = await open([item], {
      planError: rejected ? 404 : undefined,
      plan: [approval(4)],
      inventory: {
        localResources: [
          {
            id: 'native',
            name: '@example/editor',
            state: 'installed',
            kind: 'plugin',
          },
        ],
      },
      request: () =>
        Response.json({
          packageId: item.id,
          versionId: rejected ? item.defaultVersionId : id(204),
          kind: item.kind,
          accountId: scope.ownerId,
          status: 'pending',
        }),
    });
    const button = card(4) + ' .resource-card-action';
    expect(w.get(button).text()).toBe('重新申请');
    expect(w.find('.resource-card-detail-btn,.resource-star').exists()).toBe(
      false,
    );
    await click(button);
    expect(w.get(card(4)).text()).toContain(reason);
    expect(w.get('textarea').element.value).toBe('');
    expect(w.element.shadowRoot?.activeElement).toBe(w.get('textarea').element);
    await click('.resource-request button[type=button]');
    expect(w.element.shadowRoot?.activeElement).toBe(w.get(button).element);
    await click(button);
    await w.get('textarea').setValue('  研发项目  ');
    const submit = w.get('button[type=submit]').element;
    submit.click();
    submit.click();
    await flushPromises();
    expect(bodies('install-requests')).toEqual([
      {
        packageId: item.id,
        reason: '研发项目',
        key: expect.any(String),
        ...(rejected ? {} : { versionId: id(204) }),
      },
    ]);
    expect(w.get(card(4)).text()).toContain('待审批');
    expect(w.find(button).exists()).toBe(false);
    expect(w.find('textarea').exists()).toBe(false);
    expect(details()).toHaveLength(0);
    expect(bodies('actions')).toHaveLength(0);
  },
);

it('ignores legacy plan access and never offers requests for blocked or pending packages', async () => {
  await open([pack(4, 'allowed'), pack(5, 'pending')], {
    plan: [
      {
        ...ready(4),
        status: 'blocked',
        installAccess: { state: 'requestable' },
      },
      { ...approval(5), approvalState: 'pending' },
    ],
  });
  expect(w.get(card(5)).text()).toContain('待审批');
  expect(w.find('.resource-card-action').exists()).toBe(false);
  expect(w.find(card(5) + ' .resource-card-detail-btn').exists()).toBe(false);
});

it('rejects malformed approval targets and contradictory ready plans', async () => {
  await open(
    [4, 5, 6].map((n) => pack(n, 'allowed')),
    {
      plan: [
        { ...approval(4), approvalVersionId: undefined },
        approval(5, 'not-a-uuid'),
        { ...ready(6), approvalVersionId: id(206) },
      ],
    },
  );
  expect(w.find('.resource-card-action').exists()).toBe(false);
  for (const n of [4, 5])
    expect(w.find(card(n) + ' .resource-star').exists()).toBe(false);
});

it.each([undefined, id(104)])(
  'rejects a compatibility receipt with version %s',
  async (versionId) => {
    const { bodies, details } = await open([pack(4, 'allowed')], {
      plan: [approval(4)],
      request: () =>
        Response.json({
          packageId: id(4),
          accountId: scope.ownerId,
          kind: 'plugin',
          status: 'approved',
          versionId,
        }),
    });
    await click(card(4) + ' .resource-card-action');
    await w.get('textarea').setValue('导出报表');
    w.get('button[type=submit]').element.click();
    await flushPromises();
    expect(w.find('[role=alert]').exists()).toBe(true);
    expect(w.get('textarea').element.value).toBe('导出报表');
    expect(bodies('desktop-plan')).toHaveLength(1);
    expect(bodies('actions')).toEqual([]);
    expect(details()).toEqual([]);
  },
);

it('keeps the target after rejection and waits for a ready plan even on immediate approval', async () => {
  let status = 'rejected';
  const { bodies, details } = await open([pack(4, 'allowed')], {
    plan: [approval(4)],
    request: () =>
      Response.json({
        packageId: id(4),
        accountId: scope.ownerId,
        versionId: id(204),
        kind: 'plugin',
        status,
        decisionReason: status === 'rejected' ? '请注明项目' : undefined,
      }),
  });
  const button = card(4) + ' .resource-card-action';
  for (const reason of ['报表', '研发项目报表']) {
    await click(button);
    await w.get('textarea').setValue(reason);
    w.get('button[type=submit]').element.click();
    await flushPromises();
    if (status === 'rejected') {
      expect(w.get(card(4)).text()).toContain('请注明项目');
      status = 'approved';
    }
  }
  const requests = bodies('install-requests');
  expect(requests.map((r) => r.versionId)).toEqual([id(204), id(204)]);
  expect(requests[0].key).not.toBe(requests[1].key);
  expect(bodies('desktop-plan')).toHaveLength(2);
  expect(w.get(button).text()).toBe('重新申请');
  expect(bodies('actions')).toEqual([]);
  expect(details()).toEqual([]);
});

it('drops a stale draft and retry key when the approval version changes', async () => {
  const plan = [approval(4)];
  const { bodies } = await open([pack(4, 'allowed')], {
    plan,
    request: () => Response.json({}, { status: 503 }),
  });
  const button = card(4) + ' .resource-card-action';
  await click(button);
  await w.get('textarea').setValue('导出报表');
  const form = w.get('form.resource-request').element;
  w.get('button[type=submit]').element.click();
  await flushPromises();
  plan[0] = approval(4, id(304));
  await click('.resource-refresh');
  expect(w.find('textarea').exists()).toBe(false);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await flushPromises();
  expect(bodies('install-requests')).toHaveLength(1);
  await click(button);
  await w.get('textarea').setValue('导出报表');
  w.get('button[type=submit]').element.click();
  await flushPromises();
  const requests = bodies('install-requests');
  expect(requests.map((r) => r.versionId)).toEqual([id(204), id(304)]);
  expect(requests[0].key).not.toBe(requests[1].key);
});

it('invalidates cached ready and approval pages when a search changes the target', async () => {
  let plan: unknown = ready(4);
  const actions: string[] = [];
  const catalog = new DesktopCatalog(async (path) => {
    if (path === 'catalog/actions') actions.push(path);
    if (path.startsWith('catalog/packages?'))
      return Response.json({ items: [pack(4, 'allowed')], total: 1 });
    if (path === 'catalog/desktop-plan')
      return Response.json({ items: [plan] });
    return Response.json({ identity, items: [] });
  }, scope);
  const query = { page: 1, pageSize: 24, search: '', sort: '' as const };
  try {
    await catalog.refresh(undefined, query);
    for (const version of [204, 304]) {
      plan = approval(4, id(version));
      await catalog.refresh(
        undefined,
        { ...query, search: String(version) },
        false,
      );
      await catalog.refresh(undefined, query, false);
      const current = catalog.pageFor(query)!.packages[0];
      expect(current.installAccess?.state).toBe('requestable');
      expect(current.desktopPlan).toMatchObject({
        approvalVersionId: id(version),
      });
      await expect(
        catalog.act(
          {
            packageId: id(4),
            action: 'install',
            versionId: id(204),
            revision: 7,
          },
          'plugin',
        ),
      ).rejects.toThrow();
      expect(actions).toEqual([]);
    }
  } finally {
    catalog.dispose();
  }
});

it.each(['allowed', 'requestable'])(
  'binds the first request and subsequent decisions to the compatible target when the default is %s',
  async (state) => {
    const plan: unknown[] = [approval(4)];
    const { bodies, details } = await open([pack(4, state)], {
      plan,
      request: () =>
        Response.json({
          packageId: id(4),
          accountId: scope.ownerId,
          versionId: id(204),
          kind: 'plugin',
          status: 'pending',
        }),
    });
    const button = card(4) + ' .resource-card-action';
    const submit = async (reason: string) => {
      await click(button);
      await w.get('textarea').setValue(reason);
      w.get('button[type=submit]').element.click();
      await flushPromises();
    };
    expect(w.get(button).text()).toBe(
      state === 'allowed' ? '重新申请' : '申请安装',
    );
    await submit('报表');
    expect(bodies('install-requests')[0]).toMatchObject({
      packageId: id(4),
      versionId: id(204),
      reason: '报表',
    });
    plan[0] = {
      ...approval(4),
      approvalState: 'pending',
      approvalReason: '过期意见',
    };
    await click('.resource-refresh');
    expect(w.get(card(4)).text()).toContain('待审批');
    expect(w.get(card(4)).text()).not.toContain('过期意见');
    expect(w.find(button).exists()).toBe(false);
    expect(bodies('install-requests')).toHaveLength(1);
    plan[0] = {
      ...approval(4),
      approvalState: 'rejected',
      approvalReason: '请注明项目',
    };
    await click('.resource-refresh');
    expect(w.get(card(4)).text()).toContain('已驳回');
    expect(w.get(card(4)).text()).toContain('请注明项目');
    expect(w.get(button).text()).toBe('重新申请');
    await submit('研发项目报表');
    const requests = bodies('install-requests');
    expect(requests.map((r) => r.versionId)).toEqual([id(204), id(204)]);
    expect(requests[0].key).not.toBe(requests[1].key);
    expect(w.get(card(4)).text()).toContain('待审批');
    expect(w.get(card(4)).text()).not.toContain('请注明项目');
    expect(details()).toEqual([]);
    expect(bodies('actions')).toEqual([]);
    plan[0] = ready(4);
    await click('.resource-refresh');
    expect(w.get(button).text()).toBe('安装');
  },
);

it.each(['requestable', 'restricted', 'pending', 'rejected'])(
  'offers only the attested older version when the new default is %s',
  async (state) => {
    const { bodies, details } = await open([pack(4, state)], {
      plan: [ready(4)],
    });
    expect(w.get(card(4)).text()).toContain('1.8.0');
    expect(w.get(card(4) + ' .resource-card-action').text()).toBe('安装');
    expect(w.find('.resource-card-detail-btn,.resource-star').exists()).toBe(
      false,
    );
    await click(card(4));
    await click(card(4) + ' .resource-card-action');
    expect(bodies('actions')).toEqual([
      expect.objectContaining({
        packageId: id(4),
        versionId: id(204),
        revision: 7,
        action: 'install',
      }),
    ]);
    expect(bodies('install-requests')).toEqual([]);
    expect(details()).toEqual([]);
  },
);

it('never expands access for missing, blocked, incomplete or mismatched plans', async () => {
  const changes = [
    { tenantId: id(99) },
    { packageId: id(99) },
    { kind: 'skill' },
    { versionId: 'invalid' },
    { version: '' },
    { version: 'invalid' },
    { version: ' 1.8.0 ' },
    { manifestDigest: undefined },
    { manifestDigest: 'sha256:invalid' },
    { manifestDigest: [ready(4).identity.manifestDigest] },
  ];
  const plan = [
    { ...ready(4), status: 'blocked' },
    { ...ready(5), planId: undefined },
    { ...ready(6), planId: 'invalid' },
    { ...ready(7), installationRevision: -1 },
    ...changes.map((change, i) => ({
      ...ready(8 + i),
      identity: { ...ready(8 + i).identity, ...change },
    })),
  ];
  const { details, bodies } = await open(
    [
      ...plan.map((_, i) => pack(4 + i, 'requestable')),
      pack(25, 'requestable'),
    ],
    { plan },
  );
  expect(
    w
      .find('.resource-card-action,.resource-card-detail-btn,.resource-star')
      .exists(),
  ).toBe(false);
  expect(details()).toEqual([]);
  expect(bodies('actions')).toEqual([]);
});

it.each([
  ['missing', '选版不可用'],
  ['outage', '选版不可用'],
  ['standalone', '选版不可用'],
  ['incompatible', '暂无兼容版本'],
  ['conflict', '分发规则冲突'],
  ['blocked', '安装受限'],
])(
  'keeps directory decisions and explains %s without guessing a target',
  async (status, notice) => {
    const items = ['pending', 'rejected', 'requestable'].map((state, i) =>
      pack(i + 4, state),
    );
    const { details, bodies } = await open(items, {
      plan:
        status === 'missing'
          ? []
          : items.map((_, i) => ({ ...ready(i + 4), status })),
      planError: status === 'outage' || status === 'standalone' ? 503 : 200,
      planFailure: status === 'standalone' ? 'common.unavailable' : undefined,
    });
    expect(w.get(card(4)).text()).toContain('待审批');
    expect(w.get(card(5)).text()).toContain('已驳回');
    expect(w.get(card(5)).text()).toContain('审批意见5');
    for (const n of [4, 5, 6]) expect(w.get(card(n)).text()).toContain(notice);
    expect(
      w
        .find(
          '.resource-card-action,.resource-card-detail-btn,.resource-star,textarea',
        )
        .exists(),
    ).toBe(false);
    expect(details()).toEqual([]);
    expect(bodies('install-requests')).toEqual([]);
    expect(bodies('actions')).toEqual([]);
  },
);

it('opens the summary-only directory without requesting a forbidden desktop plan', async () => {
  const item = pack(4, 'restricted');
  item.installAccess.reason = '缺少资源读取权限';
  const { bodies, details } = await open([item], { planError: 403 });
  expect(bodies('desktop-plan')).toEqual([]);
  expect(w.get(card(4)).text()).toContain('编辑文档');
  expect(w.get(card(4)).text()).toContain('缺少资源读取权限');
  await click(card(4));
  expect(details()).toEqual([]);
  expect(
    w
      .find('.resource-card-action,.resource-card-detail-btn,.resource-star')
      .exists(),
  ).toBe(false);
});

it('retains a summary-only market and skips planning after device read permission is revoked', async () => {
  const items = [pack(4, 'allowed')];
  const options = { plan: [ready(4)], planError: 200 };
  const { details, bodies } = await open(items, options);
  expect(w.get(card(4) + ' .resource-card-action').text()).toBe('安装');
  items[0] = pack(4, 'restricted');
  items[0].installAccess.reason = '缺少资源读取权限';
  options.planError = 403;
  await click('.resource-refresh');
  expect(bodies('desktop-plan')).toHaveLength(1);
  expect(w.get(card(4)).text()).toContain('缺少资源读取权限');
  expect(w.get(card(4)).text()).toContain('编辑文档');
  expect(
    w
      .find('.resource-card-action,.resource-card-detail-btn,.resource-star')
      .exists(),
  ).toBe(false);
  expect(details()).toEqual([]);
});

it('only plans ordinary restrictions, even if a mixed response includes an unrequested ready item', async () => {
  const denied = pack(4, 'restricted');
  denied.installAccess.reason = '缺少资源读取权限';
  const { bodies } = await open([denied, pack(5, 'restricted')], {
    plan: [ready(4), ready(5)],
  });
  expect(bodies('desktop-plan')).toEqual([{ packageIds: [id(5)] }]);
  expect(w.get(card(4)).text()).toContain('缺少资源读取权限');
  expect(w.find(card(4) + ' .resource-card-action').exists()).toBe(false);
  expect(w.get(card(5) + ' .resource-card-action').text()).toBe('安装');
});

it.each([401, 403])(
  'propagates an actual %i from desktop-plan',
  async (status) => {
    const catalog = new DesktopCatalog(async (path) => {
      if (path.startsWith('catalog/packages?'))
        return Response.json({ items: [pack(4, 'allowed')], total: 1 });
      if (path === 'catalog/desktop-plan') return Response.json({}, { status });
      return Response.json({ identity, items: [] });
    }, scope);
    try {
      await catalog.refresh(undefined, {
        page: 1,
        pageSize: 24,
        search: '',
        sort: '',
      });
      expect(catalog.error).toMatchObject({ status });
      expect(catalog.snapshot?.market.plugin.packages.length ?? 0).toBe(0);
    } finally {
      catalog.dispose();
    }
  },
);

it('withdraws the old version on a plan outage instead of using the default or a stale click', async () => {
  const options = { plan: [ready(4)], planError: 200 };
  const { bodies, details } = await open([pack(4, 'requestable')], options);
  const old = w.get(card(4) + ' .resource-card-action').element;
  options.planError = 503;
  await click('.resource-refresh');
  old.click();
  await flushPromises();
  expect(
    w
      .find('.resource-card-action,.resource-card-detail-btn,.resource-star')
      .exists(),
  ).toBe(false);
  expect(bodies('actions')).toEqual([]);
  expect(bodies('install-requests')).toEqual([]);
  expect(details()).toEqual([]);
});

it('allows legacy or explicit requestable plans but fails closed on unknown states and invalid targets', async () => {
  const { details } = await open(
    [4, 5, 6, 7, 8, 9].map((n) => pack(n, 'allowed')),
    {
      plan: [
        approval(4),
        {
          ...approval(5),
          approvalState: 'requestable',
          approvalReason: '旧意见',
        },
        { ...approval(6), approvalState: 'allowed' },
        { ...approval(7), approvalState: null },
        {
          ...approval(8, 'invalid'),
          approvalState: 'rejected',
          approvalReason: '旧意见',
        },
        { ...approval(9), approvalState: 'future' },
      ],
    },
  );
  for (const n of [4, 5])
    expect(w.get(card(n) + ' .resource-card-action').text()).toBe('重新申请');
  for (const n of [6, 7, 8, 9]) {
    expect(w.get(card(n)).text()).toContain('仅查看');
    expect(w.find(card(n) + ' .resource-card-action').exists()).toBe(false);
  }
  expect(w.text()).not.toContain('旧意见');
  expect(w.find('.resource-card-detail-btn,.resource-star').exists()).toBe(
    false,
  );
  expect(details()).toEqual([]);
});

it('explains a compatibility reapproval without server copy and waits for the approved target', async () => {
  const plan: unknown[] = [approval(4)];
  const { bodies } = await open([pack(4, 'allowed')], {
    plan,
    request: () =>
      Response.json({
        packageId: id(4),
        accountId: scope.ownerId,
        versionId: id(204),
        kind: 'plugin',
        status: 'pending',
      }),
  });
  expect(w.get(card(4)).text()).toContain('兼容版本需重新授权');
  await click(card(4) + ' .resource-card-action');
  await w.get('textarea').setValue('导出报表');
  w.get('button[type=submit]').element.click();
  await flushPromises();
  expect(w.get(card(4)).text()).toContain('待审批');
  plan[0] = ready(4);
  await click('.resource-refresh');
  expect(bodies('actions')).toEqual([]);
  await click(card(4) + ' .resource-card-action');
  expect(bodies('actions')[0]).toMatchObject({
    versionId: id(204),
    revision: 7,
  });
});

it('submits a scoped, trimmed reason once, retains the key on retry and refreshes approval', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const items = [pack(4, 'requestable')];
  let failed = true;
  const { calls, bodies } = await open(items, {
    planError: 404,
    request: () => {
      if (failed) {
        failed = false;
        return Response.json({}, { status: 503 });
      }
      return Response.json({
        id: id(9),
        packageId: id(4),
        kind: 'plugin',
        accountId: scope.ownerId,
        status: 'pending',
        revision: 1,
      });
    },
  });
  await click(card(4) + ' .resource-card-action');
  const input = w.get('textarea');
  await input.setValue('  ');
  expect(w.get('button[type=submit]').element.disabled).toBe(true);
  await input.setValue('  编辑周报  ');
  w.get('button[type=submit]').element.click();
  await flushPromises();
  expect(w.get('textarea').element.value.trim()).toBe('编辑周报');
  const submit = w.get('button[type=submit]').element;
  submit.click();
  submit.click();
  await flushPromises();
  expect(bodies('install-requests')).toEqual(
    [0, 1].map(() => ({
      packageId: id(4),
      reason: '编辑周报',
      key: expect.any(String),
    })),
  );
  expect(bodies('install-requests')[0].key).toBe(
    bodies('install-requests')[1].key,
  );
  expect(calls('install-requests')[0][1]?.headers).toMatchObject({
    'x-auriga-catalog-generation': scope.generation,
    'x-auriga-catalog-owner': scope.ownerId,
  });
  expect(w.get(card(4)).text()).toContain('待审批');
  expect(w.find('textarea').exists()).toBe(false);
  items[0] = {
    ...pack(4, 'allowed'),
    installAccess: {
      state: 'allowed',
      reason: '批准使用',
      ...{ expiresAt: '2099-12-30T00:00:00Z' },
    },
  };
  await click('.resource-refresh');
  expect(w.get(card(4)).text()).toContain('2099');
  expect(w.get(card(4) + ' .resource-card-action').text()).toBe('安装');
  expect(calls('actions')).toHaveLength(0);
});

it('batches desktop plugins, blocks unusable targets and installs only the planned identity and revision', async () => {
  const items = [4, 5, 6, 7, 8, 9, 10].map((n) => pack(n, 'allowed'));
  const { bodies } = await open(
    [
      ...items,
      pack(11, 'restricted'),
      { ...pack(12, 'allowed'), kind: 'skill' },
    ],
    {
      plan: [
        ready(4),
        ...['incompatible', 'conflict', 'blocked', 'opted_out'].map(
          (status, i) => ({ ...ready(5 + i), status }),
        ),
        { ...ready(9), identity: ready(4).identity },
        { ...ready(10), status: 'unsupported' },
      ],
    },
  );
  expect(bodies('desktop-plan')).toEqual([
    { packageIds: [...items.map((p) => p.id), id(11)] },
  ]);
  for (const n of [5, 6, 7, 8, 9, 10]) {
    expect(
      w
        .findAll(card(n) + ' button')
        .some(
          (b) =>
            b.text() === '安装' && !(b.element as HTMLButtonElement).disabled,
        ),
    ).toBe(false);
  }
  expect(w.get(card(5)).text()).toContain('兼容');
  expect(w.get(card(6)).text()).toContain('冲突');
  expect(w.get(card(10)).text()).toContain('请刷新确认版本');
  expect(w.get(card(4)).text()).toContain('1.8.0');
  await click(card(4) + ' .resource-card-detail-btn');
  await click('.resource-detail-action');
  expect(bodies('actions')).toEqual([
    expect.objectContaining({
      packageId: id(4),
      versionId: id(204),
      revision: 7,
      action: 'install',
    }),
  ]);
});

it.each([
  ['required', 'ready', '自动安装并启用'],
  ['required', 'no_downgrade', '自动安装并启用'],
  ['default', 'ready', '默认安装'],
  ['default', 'opted_out', '已停止自动安装'],
  ['optional', 'ready', ''],
])(
  'keeps %s policy (%s) prose in the overview and marks only required plugins',
  async (installationMode, status, message) => {
    await open([pack(4, 'allowed')], {
      plan: [{ ...ready(4), installationMode, status }],
    });
    expect(w.get(card(4)).text()).not.toMatch(/默认安装|自动安装|停用或卸载/);
    expect(w.get(card(4)).text().includes('必装')).toBe(
      installationMode === 'required',
    );
    await click(card(4) + ' .resource-card-detail-btn');
    const overview = w.get('.resource-detail-layout').text();
    if (message) {
      expect(overview).toContain('安装策略');
      expect(overview).toContain(message);
      expect(w.get('.resource-detail').text().split(message)).toHaveLength(2);
    } else expect(overview).not.toContain('安装策略');
  },
);

it('uses the current plugin plan and skill inventory after returning to all types', async () => {
  const items = [pack(4, 'allowed'), { ...pack(5, 'allowed'), kind: 'skill' }];
  await open(items, {
    plan: [{ ...ready(4), installationMode: 'optional' }],
    inventory: {
      items: items.map(({ kind }, i) => ({
        resource: {
          identity: { ...ready(i + 4).identity, kind },
          installationMode: 'required',
        },
        state: 'applied',
      })),
    },
  });
  const check = () => {
    expect(w.get(card(4)).text()).not.toMatch(/必装|自动安装/);
    expect(w.get(card(5)).text()).toContain('必装');
  };
  check();
  for (const label of ['技能', '所有']) {
    await click('[data-menu="kind"] > button');
    const option = w
      .findAll('[data-menu="kind"] [role="option"]')
      .find((b) => b.text() === label)!;
    await option.trigger('click');
    await flushPromises();
  }
  check();
});

it('closes an open detail and suppresses further version reads on revocation', async () => {
  const items = [pack(4, 'allowed')];
  const plan = [ready(4)];
  const { details } = await open(items, { plan });
  await click(card(4));
  expect(w.find('.resource-detail').exists()).toBe(true);
  items[0] = pack(4, 'restricted');
  plan.length = 0;
  const other = mountPanel(w.element.context);
  await flushPromises();
  await other.get('.resource-refresh').trigger('click');
  await flushPromises();
  other.unmount();
  expect(details()).toHaveLength(1);
  expect(w.find('.resource-detail').exists()).toBe(false);
  expect(w.get(card(4)).text()).toContain('仅查看');
});

it.each(['legacy', 'portal', 'missing route'])(
  'preserves default installation for %s',
  async (mode) => {
    const item = pack(4, 'allowed');
    const { bodies } = await open(
      [mode === 'legacy' ? { ...item, installAccess: undefined } : item],
      { portal: mode === 'portal' ? true : undefined, planError: 404 },
    );
    expect(bodies('desktop-plan')).toHaveLength(
      mode === 'missing route' ? 1 : 0,
    );
    await click(card(4) + ' .resource-card-action');
    expect(bodies('actions')[0]).toMatchObject({
      versionId: id(104),
      revision: 0,
    });
  },
);

const upgradePlan = (n: number, from = '1.7.0') => ({
  ...ready(n),
  packageName: '@example/editor',
  upgradeAvailable: true,
  upgradeFromVersion: from,
  localObservation: { state: 'installed', installed: true, version: from },
});
const installed = (version = '1.7.0') => ({
  localResources: [
    {
      id: 'native',
      name: '@example/editor',
      kind: 'plugin',
      state: 'installed',
      version,
    },
  ],
});

it.each([false, true])(
  'updates the granted compatible target without reading the restricted default, overwrite %s',
  async (overwrite) => {
    const { details, bodies } = await open([pack(4, 'requestable')], {
      plan: [
        {
          ...upgradePlan(4),
          overwriteSourceId: 'native-source',
          upgradeOverwriteConfirm: overwrite,
        },
      ],
      inventory: installed(),
    });
    const button = card(4) + ' .resource-card-action';
    expect(w.get(button).text()).toBe(overwrite ? '覆盖更新' : '更新');
    expect(w.get(button).element.title).toBe('1.7.0 → 1.8.0');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      if (overwrite) {
        await click(button);
        expect(bodies('actions')).toEqual([]);
        confirm.mockReturnValue(true);
      }
      await click(button);
      expect(confirm).toHaveBeenCalledTimes(overwrite ? 2 : 0);
      expect(bodies('actions')[0]?.overwriteSourceId).toBe(
        overwrite ? 'native-source' : undefined,
      );
      expect(bodies('actions')[0]?.overwriteFromVersion).toBe(
        overwrite ? '1.7.0' : undefined,
      );
      expect(bodies('actions')).toEqual([
        expect.objectContaining({
          packageId: id(4),
          versionId: id(204),
          revision: 7,
          upgrade: true,
        }),
      ]);
      expect(details()).toEqual([]);
    } finally {
      confirm.mockRestore();
    }
  },
);

it('does not reuse an old update click when the same target now requires overwrite confirmation', async () => {
  const plan: unknown[] = [upgradePlan(4)];
  const { bodies } = await open([pack(4, 'requestable')], { plan });
  const button = card(4) + ' .resource-card-action';
  const old = w.get(button).element;
  expect(old.textContent).toBe('更新');
  plan[0] = { ...upgradePlan(4), upgradeOverwriteConfirm: true };
  await click('.resource-refresh');
  expect(w.get(button).text()).toBe('覆盖更新');
  old.click();
  await flushPromises();
  expect(bodies('actions')).toEqual([]);
});

it.each([true, false])(
  'keeps a native default-version offer on an older host, route missing %s',
  async (missing) => {
    const item = {
      ...pack(4, 'allowed'),
      upgradeAvailable: true,
      upgradeFromVersion: '1.7.0',
      localObservation: { state: 'installed', version: '1.7.0' },
    };
    const { bodies } = await open([item], {
      planError: missing ? 404 : 200,
      plan: [
        {
          ...ready(4),
          identity: {
            ...ready(4).identity,
            versionId: item.defaultVersionId,
            version: item.market.version,
          },
        },
      ],
    });
    const button = card(4) + ' .resource-card-action';
    expect(w.get(button).text()).toBe('更新');
    await click(button);
    expect(bodies('actions')[0]).toMatchObject({
      versionId: item.defaultVersionId,
      upgrade: true,
    });
  },
);

it.each([104, 204])(
  'asks before replacing an unmapped local install using exact native detail %s',
  async (n) => {
    const item = pack(4, 'allowed');
    const version = n === 104 ? '2.0.0' : '1.8.0';
    const plan = {
      ...ready(4),
      identity: { ...ready(4).identity, versionId: id(n), version },
    };
    const { bodies } = await open([item], {
      plan: [plan],
      inventory: installed(),
      nativeDetail: {
        ...upgradePlan(4),
        id: id(n),
        kind: 'plugin',
        state: 'published',
        version,
        manifest: {
          kind: 'plugin',
          plugin: { packageName: '@example/editor' },
        },
        upgradeOverwriteConfirm: true,
      },
    });
    const button = card(4) + ' .resource-card-action';
    expect(w.get(button).text()).toBe('覆盖更新');
    await click('[data-menu="status"] > button');
    await w
      .findAll('[role="option"]')
      .find((n) => n.text() === '可更新')!
      .trigger('click');
    await flushPromises();
    expect(w.get(button).text()).toBe('覆盖更新');
    expect(w.find('.market-update-all').exists()).toBe(false);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      await click(button);
      expect(bodies('actions')).toEqual([]);
      confirm.mockReturnValue(true);
      await click(button);
      expect(bodies('actions')).toEqual([
        expect.objectContaining({
          versionId: id(n),
          upgrade: true,
          overwriteFromVersion: '1.7.0',
        }),
      ]);
    } finally {
      confirm.mockRestore();
    }
  },
);

it('honors a newer overwrite requirement even if the plan selects the default', async () => {
  const item = {
    ...pack(4, 'allowed'),
    upgradeAvailable: true,
    upgradeFromVersion: '1.7.0',
  };
  await open([item], {
    plan: [
      {
        ...upgradePlan(4),
        identity: {
          ...ready(4).identity,
          versionId: item.defaultVersionId,
          version: item.market.version,
        },
        upgradeOverwriteConfirm: true,
      },
    ],
  });
  expect(w.get(card(4) + ' .resource-card-action').text()).toBe('覆盖更新');
});

it('never borrows upgrade eligibility from the default or a stale native observation', async () => {
  const items = [4, 5, 6, 7].map((n) => ({
    ...pack(n, 'allowed'),
    packageName: '@example/editor',
    upgradeAvailable: true,
    upgradeFromVersion: '1.7.0',
  }));
  const { bodies } = await open(items, {
    inventory: installed(),
    plan: [
      ready(4),
      { ...upgradePlan(5), upgradeAvailable: false },
      upgradePlan(6, '1.6.0'),
      { ...upgradePlan(7), localObservation: { state: 'unknown' } },
    ],
  });
  expect(w.find('.market-update-all').exists()).toBe(false);
  for (const n of [4, 5, 6, 7]) {
    expect(
      w
        .findAll(card(n) + ' button')
        .some((b) => b.text() === '更新' || b.text() === '安装'),
    ).toBe(false);
  }
  expect(bodies('actions')).toEqual([]);
});

it('uses the compatible version for an attested upgrade, never downgrades or falls back after an outage', async () => {
  const items = [4, 5, 6].map((n, i) => {
    const from = ['1.5.0', '1.9.0', '1.2.0'][i];
    return {
      ...pack(n, 'allowed'),
      upgradeAvailable: true,
      upgradeFromVersion: from,
      localObservation: { state: 'installed', version: from },
    };
  });
  const options = {
    plan: [
      upgradePlan(4, '1.5.0'),
      upgradePlan(5, '1.9.0'),
      { ...ready(6), status: 'conflict' },
    ],
    planError: 200,
  };
  const { bodies } = await open(items, options);
  expect(w.get(card(4) + ' .resource-card-action').element.title).toBe(
    '1.5.0 → 1.8.0',
  );
  expect(w.get(card(5)).text()).not.toContain('更新');
  expect(w.get(card(6)).text()).not.toContain('更新');
  await click(card(4) + ' .resource-card-action');
  expect(bodies('actions')[0]).toMatchObject({
    versionId: id(204),
    revision: 7,
    upgrade: true,
  });
  options.planError = 503;
  await click('.resource-refresh');
  expect(w.get(card(4)).text()).not.toContain('更新');
});

it('retains local controls without fetching restricted metadata in My resources', async () => {
  const item = pack(4, 'restricted');
  const { details } = await open([item], {
    inventory: {
      localInventory: { plugins: 'available', skills: 'available' },
      items: [
        {
          resource: {
            identity: ready(4).identity,
            envelope: { statement: { name: item.name } },
            installationMode: 'required',
          },
          state: 'applied',
          nativeResourceId: 'plugin:@example/native',
          nativeSourceId: 'e'.repeat(64),
        },
      ],
      localResources: [
        {
          id: 'plugin:@example/native',
          nativeSourceId: 'e'.repeat(64),
          name: '@example/native',
          state: 'installed',
          kind: 'plugin',
          enabled: true,
        },
      ],
    },
  });
  const setBundleEnabled = vi.fn(async () => ({}));
  const removeBundle = vi.fn(async () => ({}));
  w.element.context!.nativePluginManager = {
    setBundleEnabled,
    removeBundle,
    inspect: async () => null,
    setPluginEnabled: async () => ({}),
  };
  const button = async (label: string) => {
    const target = w.findAll('button').find((b) => b.text() === label);
    expect(target, label).toBeDefined();
    await target!.trigger('click');
    await flushPromises();
  };
  await button('我的资源');
  expect(w.findAll('.cards .resource-card')).toHaveLength(1);
  await button('停用');
  await button('卸载');
  await button('确认卸载');
  expect(setBundleEnabled).toHaveBeenCalledWith('@example/native', false);
  expect(removeBundle).toHaveBeenCalledWith('@example/native');
  expect(details()).toHaveLength(0);
  expect(w.find('.resource-card-detail-btn').exists()).toBe(false);
});

function nativeInventory() {
  const item = pack(4, 'restricted');
  const local = {
    id: 'plugin:@example/native',
    name: '@example/native',
    nativeSourceId: 'e'.repeat(64),
    state: 'installed',
    kind: 'plugin',
    enabled: true,
  };
  const row = {
    resource: {
      identity: ready(4).identity,
      envelope: { statement: { name: item.name } },
      installationMode: 'required',
    },
    clientId: id(12),
    state: 'applied',
    installationRevision: 7,
    selectionRevision: 3,
    generation: 1,
    nativeResourceId: local.id,
    nativeSourceId: local.nativeSourceId,
    pluginObservation: { state: 'installed' },
  };
  const inventory = {
    identity: { ...identity },
    localInventory: { plugins: 'available', skills: 'available' },
    items: [row],
    localResources: [local],
  };
  return { item, row, inventory };
}

async function removeNativePlugin(fail = false, pending?: Promise<void>) {
  const { item, row, inventory } = nativeInventory();
  const { calls, details } = await open([item], { inventory });
  const removeBundle = vi.fn(async () => {
    await pending;
    if (fail) throw Error('remove failed');
    // The native host has already removed the bundle, but reporting the
    // change to the platform finishes after the first installation read.
    inventory.localResources = [];
    row.pluginObservation.state = 'unknown';
    return {};
  });
  w.element.context!.nativePluginManager = {
    removeBundle,
    setBundleEnabled: async () => ({}),
    inspect: async () => null,
    setPluginEnabled: async () => ({}),
  };
  for (const label of ['我的资源', '卸载', '确认卸载']) {
    const button = w.findAll('button').find((b) => b.text() === label);
    expect(button, label).toBeDefined();
    await button!.trigger('click');
    await flushPromises();
  }
  const reads = () => calls('installations').length;
  return { inventory, row, reads, initial: reads(), removeBundle, details };
}

it('reads the removal report back without leaving My resources or writing twice', async () => {
  vi.useFakeTimers();
  try {
    const { row, reads, initial, removeBundle, details } =
      await removeNativePlugin();
    expect(w.get('.cards .resource-card').text()).toContain('状态待确认');
    row.state = 'removed';
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.findAll('.cards .resource-card')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30000);
    expect(reads() - initial).toBe(1);
    expect(removeBundle).toHaveBeenCalledTimes(1);
    expect(details()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps unresolved plugin state visible and bounds the follow-up reads', async () => {
  vi.useFakeTimers();
  try {
    const { reads, initial, removeBundle } = await removeNativePlugin();
    await vi.advanceTimersByTimeAsync(60000);
    expect(reads() - initial).toBe(3);
    expect(w.get('.cards .resource-card').text()).toContain('状态待确认');
    await vi.advanceTimersByTimeAsync(60000);
    expect(reads() - initial).toBe(3);
    expect(removeBundle).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['failure', 'new selection', 'sign out', 'owner mismatch'])(
  'does not follow a stale or failed uninstall after %s',
  async (reason) => {
    vi.useFakeTimers();
    try {
      const { inventory, row, reads, initial, removeBundle } =
        await removeNativePlugin(reason === 'failure');
      if (reason === 'new selection') row.selectionRevision++;
      if (reason === 'owner mismatch') inventory.identity.ownerId = id(99);
      if (reason === 'sign out')
        AurigaTeamPanel.clearCatalog(w.element.context!.catalogSession!);
      await vi.advanceTimersByTimeAsync(60000);
      expect(reads() - initial).toBe(
        reason === 'new selection' || reason === 'owner mismatch' ? 1 : 0,
      );
      if (reason === 'owner mismatch')
        expect(w.findAll('.cards .resource-card')).toHaveLength(0);
      expect(removeBundle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(['switch', 'destroy', 'failure'])(
  'isolates a new account from a late native uninstall after %s',
  async (mode) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { reads, initial, removeBundle } = await removeNativePlugin(
      mode === 'failure',
      pending,
    );
    const old = w.element.context!.catalogSession!;
    const next = { ...scope, generation: 'new-session', ownerId: id(99) };
    expect(w.findAll('.cards .resource-card')).toHaveLength(1);
    w.element.setAttribute('tabs', 'host');
    if (mode === 'destroy') w.element.destroy();
    w.element.context = {
      mode: 'connect',
      protocol: 1,
      locale: 'zh-CN',
      catalogSession: next,
      fetch: async () =>
        Response.json({
          identity: { ...identity, ownerId: next.ownerId },
          items: [],
          localInventory: { plugins: 'available', skills: 'available' },
          localResources: [],
        }),
    };
    w.element.showTab('mine');
    await flushPromises();
    expect(w.findAll('.cards .resource-card')).toHaveLength(0);
    expect(w.text()).toContain('暂无已安装的插件');
    finish();
    await flushPromises();
    expect(w.findAll('.cards .resource-card')).toHaveLength(0);
    expect(w.text()).toContain('暂无已安装的插件');
    expect(w.text()).not.toContain('卸载本机插件失败');
    expect(removeBundle).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(initial);
    AurigaTeamPanel.clearCatalog(old);
  },
);

it('discards a late uninstall report once a newer foreground read lost access', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  const { inventory, row } = nativeInventory();
  const catalog = new DesktopCatalog(async (path) => {
    if (path !== 'catalog/installations') return Response.json(inventory);
    reads++;
    if (reads === 2) {
      await pending;
      return Response.json({
        ...inventory,
        items: [{ ...row, state: 'removed' }],
        localResources: [],
      });
    }
    if (reads > 2)
      return Response.json({ code: 'common.forbidden' }, { status: 403 });
    return Response.json(inventory);
  }, scope);
  try {
    await catalog.refreshMine();
    catalog.followPluginRemoval(catalog.snapshot!.installations.items[0]);
    await vi.advanceTimersByTimeAsync(1200);
    expect(reads).toBe(2);
    await catalog.refreshMine();
    expect(catalog.stale).toBe(true);
    finish();
    await flushPromises();
    expect(catalog.snapshot!.installations.items[0].state).toBe('applied');
    expect(catalog.nativeInventory!.localResources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30000);
    expect(reads).toBe(3);
    expect(catalog.stale).toBe(true);
  } finally {
    finish();
    catalog.dispose();
    vi.useRealTimers();
  }
});
