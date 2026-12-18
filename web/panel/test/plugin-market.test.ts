import { describe, expect, it, vi } from 'vitest';
import { DesktopCatalog } from '../src/desktop-catalog';
import { ResourceDiagnosticError } from '../src/resource-diagnostics';
import {
  allPluginPackages,
  filterPlugins,
  marketOptions,
  validateStar,
} from '../../shared/src/plugin-market';

function actionBody(call: unknown) {
  const init = (call as [string, RequestInit?] | undefined)?.[1];
  return JSON.parse(String(init?.body));
}
const market = {
  authorId: 'a',
  version: '1.0.0',
  dshVersionRange: '^1.0.0',
  displayName: { en: 'Doc editor', 'zh-CN': '文档编辑' },
  description: { en: 'Edit documents', 'zh-CN': '编辑文档' },
  tags: ['办公'],
  installationCount: 0,
  starCount: 1,
  starred: false,
};
const older = {
  id: '1',
  name: '旧工具',
  market: {
    ...market,
    publishedAt: '2026-08-01',
    installationCount: 5,
    downloadCount: 10,
  },
};
const newer = {
  id: '2',
  name: '新工具',
  market: {
    ...market,
    authorId: 'b',
    authorDepartment: '研发',
    tags: ['终端'],
    starCount: 3,
    publishedAt: '2026-09-01',
  },
};
const legacy = { id: '3', name: '经典工具' };
const filters = {
  search: '',
  author: '',
  department: '',
  tag: '',
  sort: '' as const,
};

describe('plugin market', () => {
  it.each([
    'applying',
    'applied',
    'withdrawn',
    'wrong-version',
    'suspended',
    'denied',
  ])(
    'resolves only the first installed plugin on an empty device (%s)',
    async (mode) => {
      vi.useFakeTimers();
      const ownerId = 'member';
      const query = { page: 1, pageSize: 12, search: '', sort: '' as const };
      const pack = {
        id: 'tool',
        kind: 'plugin',
        enabled: true,
        name: 'Doc editor',
        defaultVersionId: 'v1',
        market,
      };
      const row = {
        installationRevision: 1,
        state: 'applied',
        resource: {
          identity: { kind: 'plugin', packageId: 'tool', versionId: 'v1' },
        },
      };
      const native = {
        id: 'plugin:@demo/editor',
        kind: 'plugin',
        name: '@demo/editor',
        state: 'installed',
        version: market.version,
      };
      const summary = {
        id: mode === 'wrong-version' ? 'v2' : 'v1',
        packageId: 'tool',
        kind: 'plugin',
        manifest: { kind: 'plugin', plugin: { packageName: native.name } },
      };
      let installed = false;
      const host = vi.fn(async (path: string) => {
        if (path.startsWith('catalog/packages?'))
          return Response.json({
            items: [pack, { ...pack, id: 'other' }],
            total: 2,
          });
        if (path === 'catalog/packages/tool/versions/v1') {
          if (mode === 'denied') return Response.json({}, { status: 403 });
          if (mode === 'suspended')
            await new Promise((resolve) => setTimeout(resolve, 500));
          return mode === 'withdrawn'
            ? Response.json({}, { status: 404 })
            : Response.json(summary);
        }
        if (path === 'catalog/actions') {
          installed = true;
          return Response.json({
            installation:
              mode === 'applying' ? { ...row, state: 'applying' } : row,
          });
        }
        if (path === 'catalog/plugin-progress')
          return Response.json({ operation: null });
        if (
          path === 'catalog/installations' ||
          path === 'catalog/local-inventory'
        )
          return Response.json({
            identity: { ownerId },
            items: installed ? [row] : [],
            localResources: installed ? [native] : [],
            localInventory: { plugins: 'available', skills: 'available' },
          });
        throw new Error(path);
      });
      const catalog = new DesktopCatalog(host, { ownerId });
      const reads = () =>
        host.mock.calls
          .map(([path]) => path)
          .filter((path) => path.includes('/versions/'));
      try {
        await catalog.refresh(undefined, query);
        expect(catalog.pageFor(query)?.packages).toHaveLength(2);
        expect(reads()).toEqual([]);
        await catalog.act(
          {
            action: 'install',
            packageId: 'tool',
            versionId: 'v1',
            revision: 0,
          },
          'plugin',
        );
        if (mode === 'suspended') {
          await vi.advanceTimersByTimeAsync(10);
          catalog.suspend();
        }
        await vi.advanceTimersByTimeAsync(3000);
        expect(catalog.stale).toBe(['denied', 'suspended'].includes(mode));
        expect(catalog.isTrackingPlugin('tool')).toBe(false);
        expect(catalog.snapshot?.installations.items).toEqual([row]);
        expect(catalog.nativeInventory?.localResources).toEqual([native]);
        expect(reads()).toEqual(['catalog/packages/tool/versions/v1']);
        const expected = ['applying', 'applied'].includes(mode)
          ? summary
          : undefined;
        expect(catalog.pageFor(query)?.summaries.get('tool')).toEqual(expected);
        expect(catalog.snapshot?.market.plugin.summaries.get('tool')).toEqual(
          expected,
        );
        expect(
          host.mock.calls.filter(([path]) => path === 'catalog/actions'),
        ).toHaveLength(1);
      } finally {
        catalog.dispose();
        vi.useRealTimers();
      }
    },
  );
  it.each([false, true])(
    'tracks a queued failure after the action response is lost (%s)',
    async (lostResponse) => {
      vi.useFakeTimers();
      const ownerId = 'member';
      const plugin = {
        state: 'applying',
        installationRevision: 1,
        resource: {
          identity: { packageId: 'tool', versionId: 'v1', kind: 'plugin' },
        },
      };
      const operation = {
        packageId: 'tool',
        versionId: 'v1',
        phase: 'installing_dependencies',
        attempt: { index: 2, total: 3 },
      };
      const failure = {
        ...plugin,
        state: 'failed',
        pluginFailure: {
          reason: 'plugin_install_network',
          trace_id: 'a'.repeat(32),
        },
      };
      let installing = false;
      let finish!: (response: Response) => void;
      const action = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const host = vi.fn(async (path: string) => {
        if (path.startsWith('catalog/packages'))
          return Response.json({ items: [] });
        if (path === 'catalog/actions') {
          installing = true;
          return action;
        }
        if (path === 'catalog/plugin-progress')
          return Response.json({ operation: installing ? operation : null });
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId },
            items: host.mock.calls.some(([path]) => path === 'catalog/actions')
              ? [failure]
              : [],
          });
        throw new Error(path);
      });
      const catalog = new DesktopCatalog(host, { ownerId });
      try {
        await catalog.refresh();
        const installingPlugin = catalog.act(
          {
            action: 'install',
            packageId: 'tool',
            versionId: 'v1',
            revision: 0,
          },
          'plugin',
        );
        const timedOut = lostResponse
          ? expect(installingPlugin).resolves.toEqual({ awaitingResult: true })
          : undefined;
        await vi.advanceTimersByTimeAsync(1000);
        expect(catalog.pluginOperation).toEqual(operation);
        expect(catalog.mutating).toBe(true);
        if (timedOut) {
          await vi.advanceTimersByTimeAsync(90000);
          await timedOut;
          expect(catalog.isTrackingPlugin('tool')).toBe(true);
          await expect(
            catalog.act(
              {
                action: 'install',
                packageId: 'tool',
                versionId: 'v1',
                revision: 0,
              },
              'plugin',
            ),
          ).rejects.toThrow('unavailable');
        }
        installing = false;
        if (!lostResponse) {
          finish(Response.json({ installation: plugin }, { status: 202 }));
          await installingPlugin;
        }
        await vi.advanceTimersByTimeAsync(1000);
        expect(catalog.snapshot?.installations.items).toEqual([failure]);
        expect(catalog.pluginOperation).toBeUndefined();
        expect(catalog.isTrackingPlugin('tool')).toBe(false);
        expect(catalog.error).toBeUndefined();
        const progressReads = host.mock.calls.filter(
          ([path]) => path === 'catalog/plugin-progress',
        ).length;
        await vi.advanceTimersByTimeAsync(5000);
        expect(
          host.mock.calls.filter(([path]) => path === 'catalog/actions'),
        ).toHaveLength(1);
        expect(
          host.mock.calls.filter(
            ([path]) => path === 'catalog/plugin-progress',
          ),
        ).toHaveLength(progressReads);
      } finally {
        catalog.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each([408, 503])(
    'releases the write fence after uncertain install polling expires (%s)',
    async (status) => {
      vi.useFakeTimers();
      const host = vi.fn(async (path: string) => {
        if (path.startsWith('catalog/packages'))
          return Response.json({ items: [] });
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member' },
            items: [],
          });
        if (path === 'catalog/plugin-progress')
          return Response.json({ operation: null });
        return Response.json({}, { status });
      });
      const catalog = new DesktopCatalog(host, { ownerId: 'member' });
      const input = {
        packageId: 'tool',
        versionId: 'v1',
        revision: 0,
        action: 'install',
        key: 'original-key',
      };
      try {
        await catalog.refresh();
        await catalog.act(input, 'plugin');
        // Observation budget + up to seven 10s reconciles, then unlock.
        await vi.advanceTimersByTimeAsync(370000);
        expect(catalog.isTrackingPlugin('tool')).toBe(false);
        expect(catalog.pendingPluginResult).toBeUndefined();
        expect(catalog.pluginOperation).toBeUndefined();
        expect(catalog.error).toMatchObject({
          reason: 'platform_unreachable',
        });
        expect(
          host.mock.calls.filter(([path]) => path === 'catalog/actions'),
        ).toHaveLength(1);
        // Same selection retry must reuse the released request identity.
        host.mockClear();
        host.mockImplementation(async (path: string) => {
          if (path.startsWith('catalog/packages'))
            return Response.json({ items: [] });
          if (path === 'catalog/installations')
            return Response.json({
              identity: { ownerId: 'member' },
              items: [],
            });
          if (path === 'catalog/plugin-progress')
            return Response.json({ operation: null });
          return Response.json({}, { status });
        });
        await catalog.act({ ...input, key: 'new-retry-key' }, 'plugin');
        const retry = host.mock.calls.find(
          ([path]) => path === 'catalog/actions',
        );
        expect(actionBody(retry).key).toBe('original-key');
      } finally {
        catalog.dispose();
        vi.useRealTimers();
      }
    },
  );

  it('keeps the released install key across other plugin actions', async () => {
    vi.useFakeTimers();
    const host = vi.fn(async (path: string) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({
          identity: { ownerId: 'member' },
          items: [],
        });
      if (path === 'catalog/plugin-progress')
        return Response.json({ operation: null });
      return Response.json({}, { status: 503 });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    try {
      await catalog.refresh();
      await catalog.act(
        {
          packageId: 'tool',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'original-key',
        },
        'plugin',
      );
      await vi.advanceTimersByTimeAsync(370000);
      expect(catalog.isTrackingPlugin('tool')).toBe(false);
      host.mockClear();
      // A different selection must proceed without dropping the retained key.
      await catalog.act(
        {
          packageId: 'other',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'other-key',
        },
        'plugin',
      );
      const other = host.mock.calls.find(
        ([path]) => path === 'catalog/actions',
      );
      expect(actionBody(other).key).toBe('other-key');
      await vi.advanceTimersByTimeAsync(370000);
      host.mockClear();
      await catalog.act(
        {
          packageId: 'tool',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'new-retry-key',
        },
        'plugin',
      );
      const retry = host.mock.calls.find(
        ([path]) => path === 'catalog/actions',
      );
      expect(actionBody(retry).key).toBe('original-key');
    } finally {
      catalog.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps a released install key when another plugin install succeeds', async () => {
    vi.useFakeTimers();
    const otherRow = {
      state: 'enabled',
      installationRevision: 1,
      resource: {
        identity: { packageId: 'other', versionId: 'v1', kind: 'plugin' },
      },
    };
    let otherInstalled = false;
    const host = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({
          identity: { ownerId: 'member' },
          items: otherInstalled ? [otherRow] : [],
        });
      if (path === 'catalog/plugin-progress')
        return Response.json({ operation: null });
      if (path === 'catalog/actions') {
        const body = JSON.parse(String(init?.body));
        if (body.packageId === 'other') {
          otherInstalled = true;
          return Response.json({ installation: otherRow });
        }
        return Response.json({}, { status: 503 });
      }
      return Response.json({}, { status: 503 });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    try {
      await catalog.refresh();
      await catalog.act(
        {
          packageId: 'tool',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'original-key',
        },
        'plugin',
      );
      await vi.advanceTimersByTimeAsync(370000);
      await catalog.act(
        {
          packageId: 'other',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'other-key',
        },
        'plugin',
      );
      host.mockClear();
      await catalog.act(
        {
          packageId: 'tool',
          versionId: 'v1',
          revision: 0,
          action: 'install',
          key: 'new-retry-key',
        },
        'plugin',
      );
      const retry = host.mock.calls.find(
        ([path]) => path === 'catalog/actions',
      );
      expect(actionBody(retry).key).toBe('original-key');
    } finally {
      catalog.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps a successful install selection fenced until an authoritative row appears', async () => {
    vi.useFakeTimers();
    let resolved = false;
    const row = {
      state: 'failed',
      installationRevision: 1,
      resource: {
        identity: { packageId: 'tool', versionId: 'v1', kind: 'plugin' },
      },
    };
    const host = vi.fn(async (path: string) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({
          identity: { ownerId: 'member' },
          items: resolved ? [row] : [],
        });
      if (path === 'catalog/plugin-progress')
        return Response.json({ operation: null });
      return Response.json({}, { status: 200 });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    const input = {
      packageId: 'tool',
      versionId: 'v1',
      revision: 0,
      action: 'install',
    };
    try {
      await catalog.refresh();
      await catalog.act(input, 'plugin');
      await vi.advanceTimersByTimeAsync(301000);
      expect(catalog.isTrackingPlugin('tool')).toBe(true);
      expect(catalog.pluginOperation).toBeUndefined();
      catalog.rejectAccess(
        Object.assign(new ResourceDiagnosticError('unauthenticated'), {
          status: 401,
        }),
      );
      expect(catalog.isTrackingPlugin('tool')).toBe(true);
      expect(catalog.stale).toBe(true);
      await catalog.refresh();
      await expect(catalog.act(input, 'plugin')).rejects.toThrow('unavailable');
      expect(
        host.mock.calls.filter(([path]) => path === 'catalog/actions'),
      ).toHaveLength(1);
      resolved = true;
      await catalog.refresh();
      expect(catalog.isTrackingPlugin('tool')).toBe(false);
      expect(catalog.snapshot?.installations.items[0].state).toBe('failed');
    } finally {
      catalog.dispose();
      vi.useRealTimers();
    }
  });

  it('stops polling an unchanged stuck operation and releases the write fence after the budget', async () => {
    vi.useFakeTimers();
    const host = vi.fn(async (path: string) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({ identity: { ownerId: 'member' }, items: [] });
      if (path === 'catalog/plugin-progress')
        return Response.json({
          operation: {
            packageId: 'tool',
            versionId: 'v1',
            phase: 'downloading',
          },
        });
      return Response.json({}, { status: 503 });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    try {
      await catalog.refresh();
      await catalog.act(
        { packageId: 'tool', versionId: 'v1', revision: 0, action: 'install' },
        'plugin',
      );
      await vi.advanceTimersByTimeAsync(363000);
      expect(catalog.pluginOperation).toBeUndefined();
      expect(catalog.isTrackingPlugin('tool')).toBe(false);
      expect(catalog.pendingPluginResult).toBeUndefined();
      expect(catalog.error).toMatchObject({ reason: 'platform_unreachable' });
      const reads = host.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10000);
      expect(host.mock.calls.length).toBe(reads);
      expect(
        host.mock.calls.filter(([path]) => path === 'catalog/actions'),
      ).toHaveLength(1);
    } finally {
      catalog.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    'failed',
    'applied',
    'unchanged',
    'network',
    'hanging',
    '401',
    '403',
    'tenant',
    'owner',
  ])(
    'reconciles after the observation deadline with bounded reads (%s)',
    async (outcome) => {
      vi.useFakeTimers();
      const start = Date.now();
      const row = {
        state: 'applying',
        installationRevision: 1,
        resource: {
          identity: { packageId: 'tool', versionId: 'v1', kind: 'plugin' },
        },
      };
      let reconciliationReads = 0;
      const host = vi.fn(async (path: string) => {
        if (path === 'catalog/actions')
          return Response.json({ installation: row });
        if (path.startsWith('catalog/packages'))
          return Response.json({ items: [] });
        if (path === 'catalog/plugin-progress')
          // A stuck progress endpoint must not hide the authoritative result.
          return Response.json({
            operation: {
              packageId: 'tool',
              versionId: 'v1',
              phase: 'downloading',
            },
          });
        if (path === 'catalog/installations') {
          const elapsed = Date.now() - start;
          if (elapsed >= 301000) reconciliationReads++;
          if (elapsed >= 311000) {
            if (outcome === 'network') throw new Error('offline');
            if (outcome === 'hanging') return new Promise<Response>(() => {});
            if (outcome === '401' || outcome === '403')
              return Response.json(
                { reason: 'unauthenticated' },
                { status: Number(outcome) },
              );
          }
          return Response.json({
            identity: {
              ownerId:
                elapsed >= 311000 && outcome === 'owner' ? 'other' : 'member',
              tenantId:
                elapsed >= 311000 && outcome === 'tenant' ? 'other' : 'tenant',
            },
            hostBusy:
              elapsed >= 311000 &&
              elapsed < 341000 &&
              ['failed', 'applied'].includes(outcome),
            items: [
              {
                ...row,
                state:
                  elapsed >= 341000 && ['failed', 'applied'].includes(outcome)
                    ? outcome
                    : 'applying',
              },
            ],
          });
        }
        throw new Error(path);
      });
      const catalog = new DesktopCatalog(host, { ownerId: 'member' });
      const listener = vi.fn();
      try {
        await catalog.refresh();
        await catalog.act(
          {
            packageId: 'tool',
            versionId: 'v1',
            revision: 0,
            action: 'install',
          },
          'plugin',
        );
        await vi.advanceTimersByTimeAsync(301000);
        expect(catalog.snapshot?.installations.items[0].state).toBe('applying');
        expect(reconciliationReads).toBe(1);
        expect(catalog.pendingPluginResult?.packageId).toBe('tool');
        catalog.listeners.add(listener);
        await vi.advanceTimersByTimeAsync(10000);
        if (outcome === 'failed' || outcome === 'applied') {
          expect(catalog.snapshot?.installations.items[0].state).toBe(
            'applying',
          );
          expect(listener).toHaveBeenCalledTimes(1);
          expect(catalog.syncReason).toBe('host_busy');
          expect(catalog.syncState).toBe('waiting');
          const before = catalog.snapshot;
          listener.mockClear();
          await vi.advanceTimersByTimeAsync(30000);
          expect(catalog.snapshot).toBe(before);
          // Busy recovery backs off 1, 2, 4, 8, 16 seconds: read at +31s.
          await vi.advanceTimersByTimeAsync(1000);
          expect(catalog.snapshot?.installations.items[0].state).toBe(outcome);
          expect(catalog.syncState).toBe('idle');
        }
        await vi.advanceTimersByTimeAsync(300000);
        expect(reconciliationReads).toBe(
          ['failed', 'applied'].includes(outcome)
            ? 7
            : ['401', '403', 'tenant', 'owner'].includes(outcome)
              ? 2
              : 7,
        );
        const reads = host.mock.calls.length;
        await vi.advanceTimersByTimeAsync(600000);
        expect(host.mock.calls.length).toBe(reads);
        expect(
          host.mock.calls.filter(([path]) => path === 'catalog/actions'),
        ).toHaveLength(1);
        if (['unchanged', 'network', 'hanging'].includes(outcome)) {
          expect(catalog.snapshot?.installations.items[0].state).toBe(
            'applying',
          );
          expect(catalog.error).toMatchObject({
            reason: 'platform_unreachable',
          });
          expect(listener).toHaveBeenCalledTimes(1);
        }
        if (['failed', 'applied'].includes(outcome))
          expect(catalog.error).toBeUndefined();
        if (['401', '403'].includes(outcome)) {
          expect(catalog.stale).toBe(true);
          expect(catalog.snapshot).toBeDefined();
        }
        if (['tenant', 'owner'].includes(outcome))
          expect(catalog.snapshot).toBeUndefined();
      } finally {
        catalog.dispose();
        vi.useRealTimers();
      }
    },
  );

  it('does not accept a contradictory installation result as success', async () => {
    const host = vi.fn(async (path: string) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({ identity: { ownerId: 'member' }, items: [] });
      return Response.json({
        installation: {
          installationRevision: 1,
          state: 'applied',
          resource: {
            identity: { kind: 'plugin', packageId: 'other', versionId: 'v1' },
          },
        },
      });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    try {
      await catalog.refresh();
      await expect(
        catalog.act(
          { packageId: 'tool', versionId: 'v1', revision: 0 },
          'plugin',
        ),
      ).resolves.toEqual({ awaitingResult: true });
      expect(catalog.snapshot?.installations.items).toEqual([]);
      expect(catalog.isTrackingPlugin('tool')).toBe(true);
    } finally {
      catalog.dispose();
    }
  });

  it('reports host_busy as a rejection rather than an accepted installation', async () => {
    const host = vi.fn(async (path: string) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [] });
      if (path === 'catalog/installations')
        return Response.json({ identity: { ownerId: 'member' }, items: [] });
      return Response.json({ reason: 'host_busy' }, { status: 503 });
    });
    const catalog = new DesktopCatalog(host, { ownerId: 'member' });
    try {
      await catalog.refresh();
      await expect(
        catalog.act(
          { packageId: 'tool', versionId: 'v1', revision: 0 },
          'plugin',
        ),
      ).rejects.toMatchObject({ reason: 'host_busy' });
      expect(catalog.isTrackingPlugin('tool')).toBe(false);
      expect(catalog.error).toBeUndefined();
      expect(catalog.syncReason).toBe('host_busy');
      expect(catalog.syncState).toBe('waiting');
    } finally {
      catalog.dispose();
    }
  });

  it('does not serve cached version permissions after a stale refresh or disposal', async () => {
    const catalog = new DesktopCatalog(async () => Response.json({}), {
      ownerId: 'member',
    });
    const pack = { id: 'tool', kind: 'plugin', name: 'Tool' } as Parameters<
      DesktopCatalog['versionsFor']
    >[0];
    catalog.versions.set(pack.id, { items: [] });
    catalog.stale = true;
    await expect(
      catalog.versionsFor(pack, new AbortController().signal),
    ).rejects.toThrow('unavailable');
    catalog.stale = false;
    catalog.dispose();
    await expect(
      catalog.act(
        { packageId: 'tool', versionId: 'v1', revision: 0 },
        'plugin',
      ),
    ).rejects.toThrow('unavailable');
    await expect(
      catalog.versionsFor(pack, new AbortController().signal),
    ).rejects.toThrow('unavailable');
  });

  it('builds filters and sorts over packages from every page', async () => {
    const { packages } = await allPluginPackages(async (cursor) =>
      cursor
        ? { packages: [newer, legacy] }
        : { packages: [older], cursor: 'next' },
    );
    expect(marketOptions(packages, 'zh-CN').departments).toEqual(['研发']);
    expect(filterPlugins(packages, { ...filters, search: '编辑' })).toEqual([
      older,
      newer,
    ]);
    const tied = {
      ...newer,
      market: {
        ...newer.market,
        starCount: older.market.starCount - 1,
        downloadCount: older.market.downloadCount,
      },
    };
    expect(filterPlugins([tied, older], filters)).toEqual([older, tied]);
    expect(
      filterPlugins(packages, { ...filters, sort: 'downloadCount' }),
    ).toEqual([older, newer, legacy]);
    expect(filterPlugins(packages, { ...filters, search: '研发' })).toEqual([
      newer,
    ]);
    expect(
      filterPlugins(packages, {
        ...filters,
        search: '终端',
        author: 'b',
        department: '研发',
        tag: '终端',
      }),
    ).toEqual([newer]);
    expect(filterPlugins(packages, { ...filters, search: '经典' })).toEqual([
      legacy,
    ]);
    expect(
      filterPlugins(packages, { ...filters, sort: 'publishedAt' }),
    ).toEqual([newer, older, legacy]);
    expect(
      filterPlugins(packages, { ...filters, sort: 'installationCount' }),
    ).toEqual([older, newer, legacy]);
    expect(filterPlugins(packages, { ...filters, sort: 'starCount' })).toEqual([
      newer,
      older,
      legacy,
    ]);
    expect(
      filterPlugins(packages, { ...filters, sort: 'name' }).map((p) => p.name),
    ).toEqual(
      [newer, legacy, older]
        .map((p) => p.name)
        .sort((a, b) => a.localeCompare(b)),
    );
  });
  it('rejects repeated cursors and duplicate packages', async () => {
    await expect(
      allPluginPackages(async () => ({ packages: [], cursor: 'next' })),
    ).rejects.toThrow('Invalid plugin catalog pagination');
    await expect(
      allPluginPackages(async (cursor) => ({
        packages: [older],
        cursor: cursor ? undefined : 'next',
      })),
    ).rejects.toThrow('Invalid plugin catalog pagination');
  });
  it('accepts only a boolean state and nonnegative integer count', () => {
    expect(validateStar({ starred: true, starCount: 3 })).toEqual({
      starred: true,
      starCount: 3,
    });
    expect(() => validateStar({ starred: true, starCount: -1 })).toThrow(
      'invalid',
    );
    expect(() => validateStar({ starred: 1, starCount: 1 })).toThrow('invalid');
  });
});
