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
  installAccess: { state, reason: '审批意见' + n },
});
const ready = (n: number) => ({
  packageId: id(n),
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
let w: NativeWrapper;
afterEach(() => {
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
        { items: options.plan ?? [] },
        { status: options.planError ?? 200 },
      );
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
      return Response.json({ items: [ready(4)] });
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
    plan: [ready(4), ready(4)],
  });
  expect(bodies('desktop-plan')).toEqual([{ packageIds: [id(4)] }]);
  expect(w.get(card(5)).text()).toContain('已到期');
  expect(w.find(card(5) + ' .resource-star').exists()).toBe(false);
  expect(w.find('.resource-card-action').exists()).toBe(false);
});

it('does not accept an application receipt for another account', async () => {
  await open([pack(4, 'requestable')], {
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
  const { details, calls } = await open(
    ['restricted', 'pending', 'rejected', 'unknown'].map((state, i) =>
      pack(4 + i, state),
    ),
    {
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
  expect(calls('desktop-plan')).toHaveLength(0);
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
    const reason = rejected ? '请补充项目名称' : '本机兼容版本需要重新确认权限';
    const item = pack(4, rejected ? 'rejected' : 'allowed');
    if (rejected) item.installAccess.reason = reason;
    const { bodies, details } = await open([item], {
      plan: [
        {
          packageId: item.id,
          status: 'blocked',
          installationMode: 'optional',
          installationRevision: 0,
          installAccess: { state: 'requestable', reason },
        },
      ],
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
      { packageId: item.id, reason: '研发项目', key: expect.any(String) },
    ]);
    expect(w.get(card(4)).text()).toContain('待审批');
    expect(w.find(button).exists()).toBe(false);
    expect(w.find('textarea').exists()).toBe(false);
    expect(details()).toHaveLength(0);
    expect(bodies('actions')).toHaveLength(0);
  },
);

it('never offers requests for a generic block or a pending compatibility review', async () => {
  const pending = { state: 'pending' };
  await open([pack(4, 'allowed'), pack(5, 'allowed')], {
    plan: [
      { ...ready(4), status: 'blocked' },
      { ...ready(5), status: 'blocked', installAccess: pending },
    ],
  });
  expect(w.get(card(5)).text()).toContain('待审批');
  expect(w.find('.resource-card-action').exists()).toBe(false);
  expect(w.find(card(5) + ' .resource-card-detail-btn').exists()).toBe(false);
});

it('explains a compatibility reapproval without server copy and waits for the approved target', async () => {
  const plan: unknown[] = [
    {
      packageId: id(4),
      status: 'blocked',
      installationMode: 'optional',
      installationRevision: 0,
      installAccess: { state: 'requestable' },
    },
  ];
  const { bodies } = await open([pack(4, 'allowed')], {
    plan,
    request: () =>
      Response.json({
        packageId: id(4),
        accountId: scope.ownerId,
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
  const items = [pack(4, 'requestable')];
  let failed = true;
  const { calls, bodies } = await open(items, {
    plan: [ready(4)],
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

it('batches allowed plugins, blocks unusable targets and installs only the planned identity and revision', async () => {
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
      ],
    },
  );
  expect(bodies('desktop-plan')).toEqual([
    { packageIds: items.map((p) => p.id) },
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

it('closes an open detail and suppresses further version reads on revocation', async () => {
  const items = [pack(4, 'allowed')];
  const { details } = await open(items, { plan: [ready(4)] });
  await click(card(4));
  expect(w.find('.resource-detail').exists()).toBe(true);
  items[0] = pack(4, 'restricted');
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
    plan: [ready(4), ready(5), { ...ready(6), status: 'conflict' }],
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
      items: [
        {
          resource: {
            identity: ready(4).identity,
            installationMode: 'required',
          },
          state: 'applied',
          nativeResourceId: 'plugin:@example/native',
        },
      ],
      localResources: [
        {
          id: 'plugin:@example/native',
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
  await button('停用');
  await button('卸载');
  await button('确认卸载');
  expect(setBundleEnabled).toHaveBeenCalledWith('@example/native', false);
  expect(removeBundle).toHaveBeenCalledWith('@example/native');
  expect(details()).toHaveLength(0);
  expect(w.find('.resource-card-detail-btn').exists()).toBe(false);
});
