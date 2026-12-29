import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mountPanel, type NativeWrapper } from './native-host';
import { AurigaTeamPanel } from '../src';
import type { NativePluginManager, PanelContext } from '../src/resources';

const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const wrappers: NativeWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  AurigaTeamPanel.clearCatalog({ ownerId: id(3) });
});

const packA = {
  id: id(2),
  tenantId: id(1),
  ownerId: id(3),
  name: 'plugin-a',
  kind: 'plugin' as const,
  enabled: true,
  defaultVersionId: id(4),
  revision: 1,
  packageName: '@example/a',
  market: {
    authorId: id(9),
    authorName: 'Alice',
    publishedAt: '2026-09-01T08:00:00Z',
    version: '1.0.0',
    dshVersionRange: '^0.2.1-rc.3',
    displayName: { en: 'Plugin A', 'zh-CN': '插件甲' },
    description: { en: 'A', 'zh-CN': '甲' },
    tags: [],
    installationCount: 1,
    starCount: 0,
    starred: false,
    packageName: '@example/a',
  },
};
const packB = {
  ...packA,
  id: id(12),
  name: 'plugin-b',
  packageName: '@example/b',
  defaultVersionId: id(14),
  market: {
    ...packA.market,
    displayName: { en: 'Plugin B', 'zh-CN': '插件乙' },
    description: { en: 'B', 'zh-CN': '乙' },
    packageName: '@example/b',
  },
};

function versionFor(
  pack: typeof packA,
  versionId: string,
  packageName: string,
) {
  return {
    id: versionId,
    packageId: pack.id,
    kind: 'plugin' as const,
    version: '1.0.0',
    state: 'published',
    createdAt: '2026-09-01T08:00:00Z',
    digest: 'sha256:' + 'a'.repeat(64),
    manifest: {
      kind: 'plugin' as const,
      name: pack.name,
      version: '1.0.0',
      description: { en: 'x', 'zh-CN': 'x' },
      author: { displayName: 'Alice' },
      license: 'MIT',
      permissions: { tools: [], outboundHosts: [], dataAccess: [] },
      plugin: { packageName, dshVersionRange: '^0.2.1-rc.3' },
    },
  };
}

function installation(packId: string, versionId: string, nativeName?: string) {
  return {
    state: 'applied',
    installationRevision: 1,
    ...(nativeName ? { nativeResourceId: 'plugin:' + nativeName } : {}),
    pluginObservation: { state: 'installed' as const, installed: true },
    resource: {
      identity: { packageId: packId, versionId, kind: 'plugin' as const },
    },
  };
}

async function click(w: NativeWrapper, label: string) {
  const b = w
    .findAll('button')
    .find(
      (button) =>
        button.text().includes(label) ||
        (button.element as HTMLButtonElement).getAttribute('aria-label') ===
          label,
    );
  expect(b, label).toBeDefined();
  await b!.trigger('click');
  await flushPromises();
}

async function openPack(w: NativeWrapper, label: string) {
  const card = w
    .findAll('.resource-card')
    .find((node) => node.text().includes(label));
  expect(card, label).toBeDefined();
  await card!.trigger('click');
  await flushPromises();
  await flushPromises();
}

it('strips plugin: prefix and inspects the host package name (R1 #1)', async () => {
  const inspect = vi.fn(async (name: string) => ({
    name,
    enabled: true,
    installed: true,
    components: [],
  }));
  const nativePluginManager = {
    inspect,
    setBundleEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    removeBundle: vi.fn(),
  } satisfies NativePluginManager;
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return Response.json({
        items: [installation(packA.id, id(4), '@example/a')],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packA, id(4), '@example/a')],
      });
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return Response.json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return Response.json(
        path.includes('page=')
          ? { items: [packA], total: 1 }
          : { items: [packA] },
      );
    }
    return Response.json({});
  });
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: fetch as PanelContext['fetch'],
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager,
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, 'Plugin A');
  expect(inspect).toHaveBeenCalledWith('@example/a');
  expect(wrapper.text()).toContain('@example/a');
});

async function pendingDetailRemoval() {
  let finishRemove!: () => void;
  const removeWait = new Promise<void>((resolve) => {
    finishRemove = resolve;
  });
  const inspect = vi.fn(async (name: string) => ({
    name,
    enabled: true,
    installed: true,
    removable: true,
    components: [],
  }));
  const nativePluginManager = {
    inspect,
    setBundleEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    removeBundle: vi.fn(async () => {
      await removeWait;
      return {};
    }),
  } satisfies NativePluginManager;
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return Response.json({
        items: [
          installation(packA.id, id(4), '@example/a'),
          installation(packB.id, id(14), '@example/b'),
        ],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes(packA.id) && path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packA, id(4), '@example/a')],
      });
    if (path.includes(packB.id) && path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packB, id(14), '@example/b')],
      });
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return Response.json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return Response.json(
        path.includes('page=')
          ? { items: [packA, packB], total: 2 }
          : { items: [packA, packB] },
      );
    }
    return Response.json({});
  });
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: fetch as PanelContext['fetch'],
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager,
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, 'Plugin A');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    await click(wrapper, 'Uninstall');
    await flushPromises();
    expect(nativePluginManager.removeBundle).toHaveBeenCalledTimes(1);
    return { wrapper, inspect, finishRemove };
  } finally {
    confirm.mockRestore();
  }
}

it('drops late uninstall results after navigating to another detail (R1 #6)', async () => {
  const { wrapper, inspect, finishRemove } = await pendingDetailRemoval();
  await click(wrapper, 'Marketplace');
  await openPack(wrapper, 'Plugin B');
  expect(inspect).toHaveBeenCalledWith('@example/b');
  finishRemove();
  await flushPromises();
  await flushPromises();
  expect(wrapper.text()).not.toMatch(/Plugin uninstalled|插件已卸载/);
  expect(wrapper.text()).toContain('@example/b');
});

it('does not restore a previous account’s plugin detail after host reuse', async () => {
  const { wrapper, finishRemove } = await pendingDetailRemoval();
  const panel = wrapper.element;
  panel.setAttribute('tabs', 'host');
  panel.destroy();
  panel.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: { ownerId: id(90), generation: 'new-user' },
    fetch: async () =>
      Response.json({
        items: [],
        total: 0,
        sharedAvailable: true,
        identity: { ownerId: id(90), tenantId: id(1) },
      }),
  };
  panel.showTab('mine');
  await flushPromises();
  expect(wrapper.text()).not.toContain('@example/a');
  finishRemove();
  await flushPromises();
  expect(wrapper.text()).not.toMatch(/@example\/a|Plugin A|Plugin uninstalled/);
  expect(wrapper.find('.resource-detail').exists()).toBe(false);
  panel.destroy();
});

it('does not inspect the previous pack name when opening uncached detail (R1 #7)', async () => {
  const inspect = vi.fn(async (name: string) => ({
    name,
    enabled: true,
    installed: true,
    components: [],
  }));
  const nativePluginManager = {
    inspect,
    setBundleEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    removeBundle: vi.fn(),
  } satisfies NativePluginManager;
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return Response.json({
        items: [
          installation(packA.id, id(4), '@example/a'),
          installation(packB.id, id(14)),
        ],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes(packA.id) && path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packA, id(4), '@example/a')],
      });
    if (path.includes(packB.id) && path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packB, id(14), '@example/b')],
      });
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return Response.json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return Response.json(
        path.includes('page=')
          ? { items: [packA, packB], total: 2 }
          : { items: [packA, packB] },
      );
    }
    return Response.json({});
  });
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: fetch as PanelContext['fetch'],
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager,
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, 'Plugin A');
  inspect.mockClear();
  await click(wrapper, 'Marketplace');
  await openPack(wrapper, 'Plugin B');
  expect(inspect.mock.calls.map((c) => c[0])).toEqual(['@example/b']);
});

it('shows failed status and error for components with fiberPhase=failed', async () => {
  const inspect = vi.fn(async (name: string) => ({
    name,
    version: '1.5.5',
    enabled: true,
    installed: true,
    components: [
      {
        entryId: 'entry-1',
        moduleName: name,
        title: 'CNMS Helper',
        enabled: true,
        fiberPhase: 'failed',
        error: 'JsonSchemaError: unsupported JSON schema',
      },
    ],
  }));
  const nativePluginManager = {
    inspect,
    setBundleEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    removeBundle: vi.fn(),
  } satisfies NativePluginManager;
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return Response.json({
        items: [installation(packA.id, id(4), '@example/a')],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packA, id(4), '@example/a')],
      });
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return Response.json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return Response.json(
        path.includes('page=')
          ? { items: [packA], total: 1 }
          : { items: [packA] },
      );
    }
    return Response.json({});
  });
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    fetch: fetch as PanelContext['fetch'],
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager,
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, '插件甲');
  expect(wrapper.text()).toContain('共 1 个 · 1 异常');
  expect(wrapper.text()).toContain('异常');
  expect(wrapper.text()).toContain('JsonSchemaError: unsupported JSON schema');
  const dot = wrapper.get('.native-plugin-dot').element as HTMLElement;
  expect(dot.dataset.state).toBe('failed');
});

it('falls back to live native component errors in the top failure alert when persisted pluginFailure has no detail', async () => {
  const inspect = vi.fn(async (name: string) => ({
    name,
    version: '1.5.5',
    enabled: true,
    installed: true,
    error: 'bundle activation error',
    components: [
      {
        entryId: 'entry-1',
        moduleName: name,
        title: 'CNMS Helper',
        meta: {
          title: { en: 'CNMS Helper', 'zh-cn': '网管助手' },
          description: { en: 'Network operations', zh: '网络运维组件' },
        },
        enabled: true,
        fiberPhase: 'failed',
        error: 'JsonSchemaError: unsupported JSON schema',
      },
    ],
  }));
  const nativePluginManager = {
    inspect,
    setBundleEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    removeBundle: vi.fn(),
  } satisfies NativePluginManager;
  const failedRow = {
    ...installation(packA.id, id(4), '@example/a'),
    state: 'failed',
    pluginFailure: {
      reason: 'apply_failed',
      stage: 'plugin',
      trace_id: 'd55628522df844dd88c74ca4999bd877',
    },
  };
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return Response.json({
        items: [failedRow],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes('/versions?'))
      return Response.json({
        items: [versionFor(packA, id(4), '@example/a')],
      });
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return Response.json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return Response.json(
        path.includes('page=')
          ? { items: [packA], total: 1 }
          : { items: [packA] },
      );
    }
    return Response.json({});
  });
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    fetch: fetch as PanelContext['fetch'],
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager,
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, '插件甲');
  const detailPre = wrapper.get('pre.native-plugin-error');
  expect(detailPre.text()).toContain('bundle activation error');
  expect(detailPre.text()).toContain(
    '网管助手: JsonSchemaError: unsupported JSON schema',
  );
  expect(wrapper.get('.native-plugin-component-title').text()).toBe('网管助手');
  expect(wrapper.get('.native-plugin-component-desc').text()).toBe(
    '网络运维组件',
  );
  expect(wrapper.get('.native-plugin-state').text()).toBe('异常');
  // bundle.error is already surfaced inside the top failure alert, so do not duplicate it as a standalone <p> above.
  expect(
    wrapper.findAll('p.native-plugin-error').map((n) => n.text()),
  ).not.toContain('bundle activation error');
});

async function openLocalPlugin(
  items: unknown[],
  name = '@example/a',
  inventory: Record<string, unknown> = {},
  manifestName = '@example/a',
  read?: NativePluginManager['inspect'],
  locale: 'en' | 'zh-CN' = 'en',
) {
  const inspect = vi.fn(
    read ??
      (async (name: string) => ({
        name,
        version: '1.0.0',
        enabled: true,
        installed: true,
        components: [],
      })),
  );
  const local = {
    localInventory: { plugins: 'available', skills: 'available' },
    localResources: [
      { id: 'plugin:' + name, kind: 'plugin', name, state: 'installed' },
    ],
    ...inventory,
  };
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale,
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
    nativePluginManager: {
      inspect,
      setBundleEnabled: vi.fn(),
      setPluginEnabled: vi.fn(),
      removeBundle: vi.fn(),
    },
    fetch: async (path) => {
      if (path === 'catalog/local-inventory') return Response.json(local);
      if (path === 'catalog/installations')
        return Response.json({
          ...local,
          items,
          sharedAvailable: true,
          identity: { ownerId: id(3), tenantId: id(1) },
        });
      if (path.includes('/versions?'))
        return Response.json({
          items: [versionFor(packA, id(4), manifestName)],
        });
      if (path.includes('catalog/packages') && !path.includes('kind=skill'))
        return Response.json({ items: [packA], total: 1 });
      return Response.json({ items: [], total: 0 });
    },
  });
  wrappers.push(wrapper);
  await flushPromises();
  await openPack(wrapper, locale === 'en' ? 'Plugin A' : '插件甲');
  return { inspect, wrapper };
}

it.each([
  [
    'plugin_install_offline_metadata',
    'ERR_PNPM_NO_OFFLINE_META',
    '离线缓存缺少依赖信息',
    'dependency metadata',
  ],
  [
    'plugin_install_offline_archive',
    'ERR_PNPM_NO_OFFLINE_TARBALL',
    '离线缓存缺少依赖安装包',
    'dependency archive',
  ],
])(
  'shows %s and its code in the plugin status view without a native bundle',
  async (reason, detail, zh, en) => {
    const trace_id = 'a'.repeat(32);
    const failed = {
      ...installation(packA.id, id(4), '@example/a'),
      pluginObservation: undefined,
      state: 'failed',
      pluginFailure: { reason, stage: 'plugin', trace_id, detail },
    };
    for (const locale of ['zh-CN', 'en'] as const) {
      const { wrapper } = await openLocalPlugin(
        [failed],
        '@example/a',
        { localResources: [] },
        '@example/a',
        async () => null,
        locale,
      );
      const status = wrapper.get('.native-plugin-status');
      expect(status.text()).toContain(locale === 'en' ? en : zh);
      expect(status.text()).toContain(trace_id);
      expect(
        wrapper.get('.native-plugin-status pre.native-plugin-error').text(),
      ).toBe(detail);
      expect(status.text().split(detail)).toHaveLength(2);
    }
  },
);

it.each(['missing', 'error'])(
  'keeps incompatible version details when native inspect is %s',
  async (mode) => {
    const detail = 'DSH 0.3.0-rc.3 · @example/a@1.0.0 (engines.dsh >=0.3.0)';
    const failed = {
      ...installation(packA.id, id(4), '@example/a'),
      pluginObservation: undefined,
      state: 'failed',
      pluginFailure: {
        reason: 'plugin_install_incompatible',
        stage: 'plugin',
        detail,
      },
    };
    const { wrapper } = await openLocalPlugin(
      [failed],
      '@example/a',
      { localResources: [] },
      '@example/a',
      async () => {
        if (mode === 'error') throw new Error('inventory unavailable');
        return null;
      },
    );
    expect(
      wrapper.get('.native-plugin-status pre.native-plugin-error').text(),
    ).toBe(detail);
  },
);

it.each([
  { reason: 'missing', items: [] },
  {
    reason: 'removed',
    items: [
      { ...installation(packA.id, id(4), '@example/a'), state: 'removed' },
    ],
  },
  {
    reason: 'stale',
    items: [
      {
        ...installation(packA.id, id(4), '@example/a'),
        pluginObservation: { state: 'not_installed', installed: false },
      },
    ],
  },
])(
  'shows read-only native status for an exact local match with a $reason receipt',
  async ({ items }) => {
    const { inspect, wrapper } = await openLocalPlugin(items);
    expect(inspect).toHaveBeenCalledWith('@example/a');
    expect(wrapper.text()).toContain('v1.0.0');
    expect(
      wrapper.findAll(
        '.native-plugin-uninstall-btn, .native-plugin-status [role="switch"]',
      ),
    ).toHaveLength(0);
  },
);

it.each([
  { name: '@other/a' },
  { name: 'plugin-a' },
  { name: '@example/a', inventory: { unknownPlugins: ['@example/a'] } },
  {
    name: '@example/a',
    inventory: {
      localResources: [
        {
          id: 'plugin:@example/a',
          name: '@example/a',
          kind: 'plugin',
          state: 'installed',
          lastKnown: true,
        },
      ],
    },
  },
  { name: '@other/a', manifestName: '@other/a' },
])(
  'does not infer native status from a stale or ambiguous match %#',
  async ({ name, inventory, manifestName }) => {
    const { inspect, wrapper } = await openLocalPlugin(
      [],
      name,
      inventory,
      manifestName,
    );
    expect(inspect).not.toHaveBeenCalled();
    expect(wrapper.findAll('.native-plugin-status')).toHaveLength(0);
  },
);
