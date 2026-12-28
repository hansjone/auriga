import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopCatalog } from '../src/desktop-catalog';
import type { SkillPackage } from '../src/resources';

function samplePack(extra: Partial<SkillPackage> = {}): SkillPackage {
  return {
    id: 'tool',
    tenantId: 'tenant',
    ownerId: 'member',
    name: 'Tool',
    kind: 'plugin',
    enabled: true,
    defaultVersionId: 'v1',
    revision: 1,
    visibility: 'tenant',
    groupIds: [],
    createdAt: '2026-12-01T00:00:00Z',
    ...extra,
  };
}

const action = { packageId: 'tool', versionId: 'v1', revision: 0 };
function fixture() {
  let busy = false,
    actionMode = 'busy',
    ownerId = 'member';
  const host = vi.fn(async (path: string) => {
    if (path.startsWith('catalog/packages'))
      return Response.json({ items: [] });
    if (path === 'catalog/plugin-progress')
      return Response.json({ operation: null });
    if (path === 'catalog/actions') {
      if (actionMode === 'lost') throw new Error('lost');
      return Response.json({ reason: 'host_busy' }, { status: 409 });
    }
    return Response.json({
      identity: { ownerId, tenantId: 'tenant' },
      items: [],
      hostBusy: busy,
    });
  });
  const catalog = new DesktopCatalog(host, { ownerId: 'member' });
  return {
    host,
    catalog,
    busy: (value: boolean) => (busy = value),
    owner: (value: string) => (ownerId = value),
    lost: () => (actionMode = 'lost'),
  };
}
afterEach(() => vi.useRealTimers());

it.each([false, true])(
  'keeps the newer native scan when an old ledger read settles last, host restarted=%s',
  async (restart) => {
    const identity = { ownerId: 'member', tenantId: 'tenant' };
    const native = (name: string, scan: number, epoch: string) => ({
      inventoryRevision: 1,
      inventoryEpoch: epoch,
      inventoryScan: scan,
      localInventory: { plugins: 'available', skills: 'available' },
      localResources: [
        { id: 'skill:' + name, kind: 'skill', name, state: 'installed' },
      ],
    });
    const before = native('old', 10, 'old-host');
    let observed = before;
    let reads = 0;
    let finish!: (response: Response) => void;
    const catalog = new DesktopCatalog(
      async (path) => {
        if (path === 'catalog/local-inventory') return Response.json(observed);
        if (++reads === 1)
          return Response.json({ identity, items: [], ...observed });
        if (reads === 2)
          return new Promise((resolve) => {
            finish = resolve;
          });
        return new Promise(() => {});
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refreshMine();
      const oldLedger = catalog.refreshMine();
      await vi.waitFor(() => expect(reads).toBe(2));
      observed = restart
        ? native('fresh', 1, 'new-host')
        : native('fresh', 11, 'old-host');
      await catalog.checkNativeChanges(undefined, true);
      expect(catalog.nativeInventory?.localResources?.[0].name).toBe('fresh');
      finish(Response.json({ identity, items: [], ...before }));
      await oldLedger;
      expect(catalog.nativeInventory?.localResources?.[0].name).toBe('fresh');
      expect(catalog.snapshot?.installations.localResources?.[0].name).toBe(
        'fresh',
      );
    } finally {
      catalog.dispose();
    }
  },
);

it('trails a throttled focus check and forces fresh inventory after a private skill edit', async () => {
  vi.useFakeTimers();
  const forced: string[] = [];
  let name = 'before';
  let scan = 0;
  const catalog = new DesktopCatalog(
    async (path, init) => {
      const force = new Headers(init?.headers).get(
        'x-auriga-inventory-refresh',
      );
      if (force) forced.push(force);
      const currentName = force ? name : 'before';
      return Response.json({
        identity: { ownerId: 'member', tenantId: 'tenant' },
        items: [],
        inventoryEpoch: 'host',
        inventoryRevision: name === 'before' ? 1 : 2,
        inventoryScan: force ? ++scan : 1,
        localInventory: { plugins: 'available', skills: 'available' },
        localResources: [
          {
            id: 'skill:' + currentName,
            kind: 'skill',
            name: currentName,
            state: 'installed',
          },
        ],
      });
    },
    { ownerId: 'member' },
  );
  try {
    await catalog.refreshMine();
    await catalog.checkNativeChanges(undefined, true);
    name = 'after';
    await catalog.checkNativeChanges(undefined, true);
    await vi.advanceTimersByTimeAsync(1499);
    expect(forced).toEqual(['1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(forced).toEqual(['1', '1']);
    expect(catalog.nativeInventory?.localResources?.[0].name).toBe('after');
  } finally {
    catalog.dispose();
  }
});

describe('desktop bounded synchronization', () => {
  it.each(['show', 'suspend', 'dispose'] as const)(
    'slow native read after cloud rejection: %s',
    async (outcome) => {
      let finish!: (value: Response) => void;
      let nativeSignal: AbortSignal | undefined;
      const catalog = new DesktopCatalog(
        async (path, init) => {
          if (path === 'catalog/local-inventory') {
            nativeSignal = init?.signal as AbortSignal;
            return new Promise<Response>((resolve) => {
              finish = resolve;
            });
          }
          return Response.json({}, { status: 403 });
        },
        { ownerId: 'member' },
      );
      await catalog.refresh(undefined, {
        page: 1,
        pageSize: 12,
        search: '',
        sort: '',
      });
      expect(nativeSignal?.aborted).toBe(false);
      if (outcome === 'suspend') catalog.suspend();
      if (outcome === 'dispose') catalog.dispose();
      finish(
        Response.json({
          localInventory: { plugins: 'available', skills: 'available' },
          localResources: [
            {
              id: 'plugin:late',
              kind: 'plugin',
              name: 'late',
              state: 'installed',
            },
          ],
        }),
      );
      await vi.waitFor(() => {
        if (outcome === 'show')
          expect(catalog.nativeInventory?.localResources?.[0]?.name).toBe(
            'late',
          );
        else expect(nativeSignal?.aborted).toBe(true);
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (outcome !== 'show') expect(catalog.nativeInventory).toBeUndefined();
      catalog.dispose();
    },
  );

  it('fresh independent native facts supersede busy inventory while cloud remains hanging', async () => {
    let phase = 0;
    const native = (version: string) => ({
      localInventory: { plugins: 'available', skills: 'available' },
      localResources: [
        {
          id: 'plugin:mine',
          kind: 'plugin',
          name: 'mine',
          state: 'installed',
          version,
        },
      ],
    });
    const catalog = new DesktopCatalog(
      async (path) => {
        if (path === 'catalog/local-inventory')
          return phase
            ? Response.json(native('2.0.0'))
            : Response.json({}, { status: 503 });
        if (phase) return new Promise<Response>(() => {});
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [],
            hostBusy: true,
            ...native('1.0.0'),
          });
        return Response.json({ items: [], total: 0 });
      },
      { ownerId: 'member' },
    );
    const query = { page: 1, pageSize: 12, search: '', sort: '' as const };
    await catalog.refresh(undefined, query);
    expect(catalog.nativeInventory?.localResources?.[0]?.version).toBe('1.0.0');
    phase = 1;
    void catalog.refresh(undefined, query);
    await vi.waitFor(() =>
      expect(catalog.nativeInventory?.localResources?.[0]?.version).toBe(
        '2.0.0',
      ),
    );
    expect(catalog.loading).toBe(true);
    expect(catalog.snapshot).toBeUndefined();
    catalog.dispose();
  });
  it('publishes native observations during first-load and refresh contention, retaining only reconciled cloud rows', async () => {
    vi.useFakeTimers();
    const query = { page: 1, pageSize: 12, search: '', sort: '' as const };
    const row = (revision: number) => ({
      state: 'applied',
      installationRevision: revision,
      resource: { identity: { kind: 'skill', packageId: 'selected' } },
    });
    const native = (version: string) => ({
      id: 'plugin:Tool',
      kind: 'plugin',
      name: 'Tool',
      state: 'installed',
      version,
    });
    let busy = true,
      revision = 1,
      version = '1.0.0';
    const writes: string[] = [];
    const catalog = new DesktopCatalog(
      async (path, init) => {
        if (init?.method === 'POST') {
          writes.push(path);
          return Response.json({ reason: 'host_busy' }, { status: 409 });
        }
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            hostBusy: busy,
            reportPending: busy,
            items: [row(revision)],
            localInventory: { plugins: 'available', skills: 'available' },
            localResources: [native(version)],
          });
        return Response.json({ items: [], total: 0 });
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh(undefined, query);
      expect(catalog.nativeInventory?.localResources).toEqual([
        native(version),
      ]);
      expect(catalog.snapshot).toBeUndefined();
      expect(catalog.syncReason).toBe('host_busy');
      await expect(catalog.act(action, 'skill')).rejects.toThrow('host_busy');
      await expect(catalog.act(action, 'plugin')).rejects.toThrow('host_busy');
      expect(writes).toEqual([]);
      busy = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(catalog.syncReason).toBeUndefined();
      expect(catalog.snapshot?.installations.items).toEqual([row(1)]);
      busy = true;
      revision++;
      version = '2.0.0';
      await catalog.refresh(undefined, query);
      expect(catalog.nativeInventory?.localResources).toEqual([
        native(version),
      ]);
      expect(catalog.snapshot?.installations.items).toEqual([row(1)]);
      await expect(catalog.act(action, 'skill')).rejects.toThrow('host_busy');
      await expect(catalog.act(action, 'plugin')).rejects.toThrow('host_busy');
      expect(writes).toEqual([]);
      busy = false;
      await catalog.refresh(undefined, query);
      expect(catalog.syncReason).toBeUndefined();
      expect(catalog.snapshot?.installations.items).toEqual([row(2)]);
      expect(writes).toEqual([]);
    } finally {
      catalog.dispose();
    }
  });
  it.each(['wrong-owner', 'denied'] as const)(
    'isolates wrong owners but retains local facts after access failure: %s',
    async (failure) => {
      vi.useFakeTimers();
      let rejected = false;
      const catalog = new DesktopCatalog(
        async (path) => {
          if (path !== 'catalog/installations')
            return Response.json({ items: [], total: 0 });
          if (rejected && failure === 'denied')
            return Response.json({}, { status: 403 });
          return Response.json({
            identity: {
              ownerId: rejected ? 'other' : 'member',
              tenantId: 'tenant',
            },
            hostBusy: true,
            localInventory: { plugins: 'available', skills: 'available' },
            localResources: [
              {
                id: 'skill:mine',
                name: 'mine',
                kind: 'skill',
                state: 'installed',
              },
            ],
            items: [],
          });
        },
        { ownerId: 'member' },
      );
      try {
        await catalog.refresh();
        expect(catalog.nativeInventory?.localResources).toHaveLength(1);
        rejected = true;
        await catalog.refresh();
        if (failure === 'wrong-owner')
          expect(catalog.nativeInventory).toBeUndefined();
        else expect(catalog.nativeInventory?.localResources).toHaveLength(1);
        expect(catalog.snapshot).toBeUndefined();
      } finally {
        catalog.dispose();
      }
    },
  );
  it('keeps authenticated local inventory when market returns 503', async () => {
    const native = {
      id: 'plugin:cnms',
      kind: 'plugin',
      name: 'cnms',
      state: 'installed',
      enabled: false,
    };
    const query = {
      page: 1,
      pageSize: 12,
      search: '',
      sort: '' as const,
    };
    const catalog = new DesktopCatalog(
      async (path) => {
        if (path.startsWith('catalog/packages'))
          return Response.json({}, { status: 503 });
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [],
            localResources: [native],
            localInventory: { plugins: 'available', skills: 'available' },
          });
        throw new Error(path);
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh(undefined, query);
      expect(catalog.snapshot?.installations.localResources).toEqual([native]);
      expect(catalog.snapshot?.installations.cloudUnavailable).toBe(true);
      expect(catalog.stale).toBe(true);
      expect(catalog.error).toBeTruthy();
      await expect(catalog.act(action, 'plugin')).resolves.toEqual({
        awaitingResult: true,
      });
    } finally {
      catalog.dispose();
    }
  });
  it('updates local inventory on refresh even when market stays 503', async () => {
    const query = {
      page: 1,
      pageSize: 12,
      search: '',
      sort: '' as const,
    };
    let resources: Array<{
      id: string;
      kind: string;
      name: string;
      state: string;
    }> = [];
    let marketDown = false;
    const catalog = new DesktopCatalog(
      async (path) => {
        if (path.startsWith('catalog/packages')) {
          if (marketDown) return Response.json({}, { status: 503 });
          return Response.json({ items: [], total: 0 });
        }
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [],
            localResources: resources,
            localInventory: { plugins: 'available', skills: 'available' },
          });
        throw new Error(path);
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh(undefined, query);
      expect(catalog.snapshot?.installations.localResources).toEqual([]);
      resources = [
        {
          id: 'plugin:cnms',
          kind: 'plugin',
          name: 'cnms',
          state: 'installed',
        },
      ];
      marketDown = true;
      await catalog.refresh(undefined, query);
      expect(catalog.snapshot?.installations.localResources).toEqual(resources);
      expect(catalog.snapshot?.installations.cloudUnavailable).toBe(true);
      expect(catalog.snapshot?.marketPage?.packages).toEqual([]);
    } finally {
      catalog.dispose();
    }
  });
  it.each([
    {
      label: 'paginated first load',
      mode: 'page' as const,
      cached: false,
      fail: 'versions' as const,
    },
    {
      label: 'paginated refresh with cache',
      mode: 'page' as const,
      cached: true,
      fail: 'versions' as const,
    },
    {
      label: 'non-paginated first load',
      mode: 'all' as const,
      cached: false,
      fail: 'summary' as const,
    },
    {
      label: 'non-paginated refresh with cache',
      mode: 'all' as const,
      cached: true,
      fail: 'summary' as const,
    },
  ])(
    'keeps identity-checked local inventory when $fail returns 503 ($label)',
    async ({ mode, cached, fail }) => {
      const native = {
        id: 'plugin:cnms',
        kind: 'plugin',
        name: 'cnms',
        state: 'installed',
        enabled: false,
      };
      const pack = samplePack();
      const version = {
        id: 'v1',
        packageId: pack.id,
        kind: 'plugin',
        version: '1.0.0',
        state: 'published',
        manifest: {
          kind: 'plugin',
          name: pack.name,
          version: '1.0.0',
          description: 'Tool',
          author: { displayName: 'Author' },
          license: 'MIT',
          permissions: { tools: [], outboundHosts: [], dataAccess: [] },
          plugin: { packageName: '@example/tool' },
        },
        digest: 'sha256:' + 'a'.repeat(64),
      };
      const query = {
        page: 1,
        pageSize: 12,
        search: '',
        sort: '' as const,
      };
      let resources = cached ? [] : [native];
      let failEnrichment = !cached;
      const catalog = new DesktopCatalog(
        async (path) => {
          if (path === 'catalog/installations')
            return Response.json({
              identity: { ownerId: 'member', tenantId: 'tenant' },
              items: [],
              localResources: resources,
              localInventory: { plugins: 'available', skills: 'available' },
            });
          if (path.startsWith('catalog/packages')) {
            if (path.includes('/versions?')) {
              // Selected version list: soft-fail target for the paginated path.
              if (failEnrichment && fail === 'versions')
                return Response.json({}, { status: 503 });
              return Response.json({ items: [version] });
            }
            if (path.includes('/versions/')) {
              // Default-version summary: soft-fail target for the non-page path.
              if (failEnrichment && fail === 'summary')
                return Response.json({}, { status: 503 });
              return Response.json(version);
            }
            if (path.includes('kind=skill'))
              return Response.json(
                path.includes('page=')
                  ? { items: [], total: 0 }
                  : { items: [] },
              );
            return Response.json(
              path.includes('page=')
                ? { items: [pack], total: 1 }
                : { items: [pack] },
            );
          }
          throw new Error(path);
        },
        { ownerId: 'member' },
      );
      try {
        if (mode === 'page') {
          await catalog.refresh(cached ? undefined : pack, query);
          if (cached) {
            expect(catalog.snapshot?.installations.localResources).toEqual([]);
            resources = [native];
            failEnrichment = true;
            await catalog.refresh(pack, query);
          }
        } else {
          await catalog.refresh(cached ? undefined : pack);
          if (cached) {
            expect(catalog.snapshot?.installations.localResources).toEqual([]);
            resources = [native];
            failEnrichment = true;
            await catalog.refresh(pack);
          }
        }
        expect(catalog.snapshot?.installations.localResources).toEqual([
          native,
        ]);
        if (mode === 'page') {
          expect(catalog.snapshot?.marketPage?.packages).toEqual([pack]);
          expect(catalog.versionFailure).toMatchObject({ packageId: pack.id });
          expect(catalog.error).toBeUndefined();
          expect(catalog.stale).toBe(false);
        } else {
          expect(catalog.error).toBeTruthy();
          expect(
            catalog.stale || catalog.snapshot?.installations.cloudUnavailable,
          ).toBeTruthy();
        }
        await expect(catalog.act(action, 'plugin')).resolves.toEqual({
          awaitingResult: true,
        });
      } finally {
        catalog.dispose();
      }
    },
  );
  it('still fails overall when version enrichment returns 403 after inventory succeeds', async () => {
    const native = {
      id: 'plugin:cnms',
      kind: 'plugin',
      name: 'cnms',
      state: 'installed',
    };
    const pack = samplePack();
    const catalog = new DesktopCatalog(
      async (path) => {
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [],
            localResources: [native],
            localInventory: { plugins: 'available', skills: 'available' },
          });
        if (path.startsWith('catalog/packages')) {
          if (path.includes('/versions'))
            return Response.json({}, { status: 403 });
          return Response.json({ items: [pack] });
        }
        throw new Error(path);
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh(pack);
      expect(catalog.snapshot?.installations.localResources).toBeUndefined();
      expect(catalog.error).toBeTruthy();
    } finally {
      catalog.dispose();
    }
  });
  it('retains native and cloud observations when providers become unavailable', async () => {
    let unavailable = false;
    const native = {
      id: 'plugin:cnms',
      kind: 'plugin',
      name: 'cnms',
      state: 'installed',
    };
    const cloud = {
      resource: {
        identity: { kind: 'plugin', packageId: 'tool', versionId: 'v1' },
      },
      state: 'applied',
    };
    const catalog = new DesktopCatalog(
      async (path) =>
        Response.json(
          path.startsWith('catalog/packages')
            ? { items: [] }
            : {
                identity: { ownerId: 'member', tenantId: 'tenant' },
                items: unavailable ? [] : [cloud],
                cloudUnavailable: unavailable,
                localResources: unavailable ? [] : [native],
                localInventory: {
                  plugins: unavailable ? 'unknown' : 'available',
                  skills: 'available',
                },
              },
        ),
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh();
      unavailable = true;
      await catalog.refresh();
      expect(catalog.snapshot?.installations.items).toEqual([cloud]);
      expect(catalog.snapshot?.installations.localResources).toEqual([
        { ...native, lastKnown: true },
      ]);
      expect(catalog.snapshot?.installations.cloudUnavailable).toBe(true);
      expect(catalog.snapshot?.installations.localInventory?.plugins).toBe(
        'unknown',
      );
    } finally {
      catalog.dispose();
    }
  });
  it('does not start plugin progress polling from stale cloud applying intent', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.host.mockImplementation(async (path) =>
      path.startsWith('catalog/packages')
        ? Response.json({ items: [] })
        : Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [
              {
                resource: {
                  identity: {
                    kind: 'plugin',
                    packageId: 'tool',
                    versionId: 'v1',
                  },
                },
                installationRevision: 2,
                state: 'applying',
                pluginObservation: { state: 'unknown' },
              },
            ],
          }),
    );
    await f.catalog.refresh();
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.catalog.isTrackingPlugin('tool')).toBe(false);
    expect(f.catalog.pendingPluginResult).toBeUndefined();
    expect(
      f.host.mock.calls.filter(([path]) => path === 'catalog/plugin-progress'),
    ).toHaveLength(0);
    f.catalog.dispose();
  });
  it('retains the complete snapshot silently and recovers without a pending plugin', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    const before = f.catalog.snapshot;
    f.busy(true);
    await f.catalog.refresh();
    expect(f.catalog.snapshot).toBe(before);
    expect(f.catalog.error).toBeUndefined();
    expect(f.catalog.syncState).toBe('waiting');
    expect(f.catalog.syncReason).toBe('host_busy');
    await expect(f.catalog.act(action, 'plugin')).rejects.toThrow('host_busy');
    f.busy(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.syncState).toBe('idle');
    expect(f.catalog.syncReason).toBeUndefined();
    expect(f.catalog.stale).toBe(false);
    expect(
      f.host.mock.calls.filter(([p]) => p === 'catalog/actions'),
    ).toHaveLength(0);
    f.catalog.dispose();
  });
  it('bounds backoff even when busy persists, without inventing a network error', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    f.busy(true);
    await f.catalog.refresh();
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.catalog.syncState).toBe('paused');
    expect(f.catalog.error).toBeUndefined();
    const count = f.host.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.host.mock.calls).toHaveLength(count);
    expect(
      f.host.mock.calls.filter(([p]) => p === 'catalog/installations'),
    ).toHaveLength(8);
    f.busy(false);
    await f.catalog.refresh();
    expect(f.catalog.syncState).toBe('idle');
    f.catalog.dispose();
  });
  it('recovers initial busy without publishing an incomplete snapshot', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.busy(true);
    await f.catalog.refresh();
    expect(f.catalog.snapshot).toBeUndefined();
    f.busy(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.snapshot).toBeDefined();
    f.catalog.dispose();
  });
  it('retains native pending-restart state without treating it as an active installation', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.host.mockImplementation(async (path) =>
      path.startsWith('catalog/packages')
        ? Response.json({ items: [] })
        : Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            pendingRestart: true,
            items: [
              {
                state: 'pending_restart',
                installationRevision: 1,
                resource: {
                  identity: {
                    packageId: 'tool',
                    versionId: 'v1',
                    kind: 'plugin',
                  },
                },
              },
            ],
          }),
    );
    await f.catalog.refresh();
    const count = f.host.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600000);
    expect(f.host.mock.calls).toHaveLength(count);
    expect(f.catalog.snapshot?.installations.pendingRestart).toBe(true);
    expect(f.catalog.error).toBeUndefined();
    f.catalog.dispose();
  });
  it('disposal cancels queued recovery', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    f.busy(true);
    await f.catalog.refresh();
    f.catalog.dispose();
    const count = f.host.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.host.mock.calls).toHaveLength(count);
    expect(f.catalog.snapshot).toBeUndefined();
  });
  it('contradictory identity drops the snapshot and stops background recovery', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    f.busy(true);
    await f.catalog.refresh();
    f.owner('other');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.snapshot).toBeUndefined();
    expect(f.catalog.syncState).toBe('idle');
    const count = f.host.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.host.mock.calls).toHaveLength(count);
    f.catalog.dispose();
  });
  it.each([401, 403])(
    'auth %s stops recovery without replaying a write',
    async (status) => {
      vi.useFakeTimers();
      const f = fixture();
      await f.catalog.refresh();
      f.busy(true);
      await f.catalog.refresh();
      f.host.mockImplementation(async () => Response.json({}, { status }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.catalog.syncState).toBe('idle');
      const count = f.host.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120000);
      expect(f.host.mock.calls).toHaveLength(count);
      expect(f.catalog.snapshot).toBeDefined();
      expect(f.catalog.stale).toBe(true);
      f.catalog.dispose();
    },
  );
  it('ignores a late background read after disposal and fences mutations while reading', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    f.busy(true);
    await f.catalog.refresh();
    let finish!: (response: Response) => void;
    f.host.mockImplementation(async (path) =>
      path === 'catalog/installations'
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : Response.json({ items: [] }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.loading).toBe(false);
    expect(f.catalog.syncState).toBe('syncing');
    await expect(f.catalog.act(action, 'plugin')).rejects.toThrow('host_busy');
    expect(f.host.mock.calls.some(([path]) => path === 'catalog/actions')).toBe(
      false,
    );
    f.catalog.dispose();
    finish(
      Response.json({
        identity: { ownerId: 'member', tenantId: 'tenant' },
        items: [],
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(f.catalog.snapshot).toBeUndefined();
    expect(f.catalog.syncState).toBe('idle');
  });
  it('a definite host_busy rejection schedules only GET recovery and never retries the action', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    await expect(f.catalog.act(action, 'plugin')).rejects.toMatchObject({
      reason: 'host_busy',
    });
    expect(f.catalog.pendingPluginResult).toBeUndefined();
    expect(f.catalog.error).toBeUndefined();
    expect(f.catalog.syncState).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.syncState).toBe('idle');
    expect(f.catalog.stale).toBe(false);
    expect(
      f.host.mock.calls.filter(([p]) => p === 'catalog/actions'),
    ).toHaveLength(1);
    f.catalog.dispose();
  });
  it.each(['read', 'write'] as const)(
    'defers a timer blocked by an active %s without spending its retry budget',
    async (gate) => {
      vi.useFakeTimers();
      const f = fixture();
      await f.catalog.refresh();
      f.busy(true);
      await f.catalog.refresh();
      // White-box interleaving: public writes are already fenced by stale. Exercise
      // the defensive timer gate as if an operation acquired it before the tick.
      const state = f.catalog as unknown as {
        readOperation?: AbortController;
        mutating: boolean;
        syncAttempt: number;
        scheduleSync(): void;
      };
      if (gate === 'read') state.readOperation = new AbortController();
      else state.mutating = true;
      const count = f.host.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.host.mock.calls).toHaveLength(count);
      expect(state.syncAttempt).toBe(0);
      state.readOperation = undefined;
      state.mutating = false;
      // Both run() and mutate() finally invoke this hook after releasing the gate.
      state.scheduleSync();
      f.busy(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.catalog.syncState).toBe('idle');
      expect(f.catalog.stale).toBe(false);
      f.catalog.dispose();
    },
  );
  it('serializes queued navigation after background recovery and keeps the latest requested page', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const query = (search: string) => ({
      page: 1,
      pageSize: 12,
      search,
      sort: '' as const,
    });
    let busy = false,
      slow = false;
    let finish!: (response: Response) => void;
    f.host.mockImplementation(async (path) => {
      if (path.startsWith('catalog/packages'))
        return Response.json({ items: [], total: 0 });
      if (slow && path === 'catalog/installations') {
        slow = false;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({
        identity: { ownerId: 'member', tenantId: 'tenant' },
        items: [],
        hostBusy: busy,
      });
    });
    await f.catalog.refresh(undefined, query('original'));
    busy = true;
    await f.catalog.refresh(undefined, query('original'));
    busy = false;
    slow = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.syncState).toBe('syncing');
    await f.catalog.refresh(undefined, query('older-navigation'));
    await f.catalog.refresh(undefined, query('latest-navigation'));
    finish(
      Response.json({
        identity: { ownerId: 'member', tenantId: 'tenant' },
        items: [],
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(f.catalog.snapshot?.marketPage?.query.search).toBe(
      'latest-navigation',
    );
    expect(f.catalog.syncState).toBe('idle');
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.catalog.snapshot?.marketPage?.query.search).toBe(
      'latest-navigation',
    );
    expect(
      f.host.mock.calls.filter(([p]) => p.includes('older-navigation')),
    ).toHaveLength(0);
    f.catalog.dispose();
  });
  it('preserves an unknown POST fence across busy recovery and does not retry POST', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.catalog.refresh();
    f.lost();
    expect(await f.catalog.act(action, 'plugin')).toEqual({
      awaitingResult: true,
    });
    f.busy(true);
    await f.catalog.refresh();
    f.busy(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.catalog.pendingPluginResult).toEqual(action);
    await expect(f.catalog.act(action, 'plugin')).rejects.toThrow(
      'unavailable',
    );
    expect(
      f.host.mock.calls.filter(([p]) => p === 'catalog/actions'),
    ).toHaveLength(1);
    f.catalog.dispose();
  });
  it('refreshes installations and desktop plan automatically after a 412/409 state_conflict', async () => {
    const conflictRow = (installationRevision: number) => ({
      installationRevision,
      selectionRevision: installationRevision,
      generation: 1,
      state: 'applied',
      resource: {
        identity: {
          kind: 'plugin',
          packageId: 'tool',
          versionId: 'v1',
        },
        desiredState: 'ENABLED',
      },
    });
    let revision = 1;
    let firstWrite = true;
    const submittedRevisions: number[] = [];
    const catalog = new DesktopCatalog(
      async (path, init) => {
        if (path.startsWith('catalog/packages'))
          return Response.json({ items: [], total: 0 });
        if (path === 'catalog/plugin-progress')
          return Response.json({ operation: null });
        if (path === 'catalog/installations')
          return Response.json({
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [conflictRow(revision)],
          });
        if (path === 'catalog/actions') {
          const body = JSON.parse(String(init?.body ?? '{}'));
          submittedRevisions.push(body.revision);
          if (firstWrite) {
            firstWrite = false;
            revision = 3;
            return Response.json(
              {
                code: 'common.precondition_failed',
                reason: 'state_conflict',
                stage: 'platform',
              },
              { status: 409 },
            );
          }
          return Response.json({
            accepted: true,
            installation: conflictRow(revision + 1),
          });
        }
        throw new Error(path);
      },
      { ownerId: 'member' },
    );
    try {
      await catalog.refresh();
      expect(
        catalog.snapshot?.installations.items[0]?.installationRevision,
      ).toBe(1);
      await expect(
        catalog.act({ ...action, revision: 1 }, 'plugin'),
      ).rejects.toThrow('state_conflict');
      // Wait for the background conflict-recovery refresh to update the snapshot.
      for (let i = 0; i < 20; i++) {
        if (
          catalog.snapshot?.installations.items[0]?.installationRevision === 3
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(
        catalog.snapshot?.installations.items[0]?.installationRevision,
      ).toBe(3);
      const next = await catalog.act({ ...action, revision: 3 }, 'plugin');
      expect(next.installation?.installationRevision).toBe(4);
      expect(submittedRevisions).toEqual([1, 3]);
    } finally {
      catalog.dispose();
    }
  });
  it.each([
    ['plugin', 412],
    ['skill', 409],
  ] as const)(
    'refreshes after HTTP %s state_conflict for %s without replaying writes',
    async (kind, status) => {
      const conflictRow = (installationRevision: number) => ({
        installationRevision,
        selectionRevision: installationRevision,
        generation: 1,
        state: 'applied',
        resource: {
          identity: { kind, packageId: 'tool', versionId: 'v1' },
          desiredState: 'ENABLED',
        },
      });
      let revision = 1;
      let actionCalls = 0;
      const catalog = new DesktopCatalog(
        async (path) => {
          if (path.startsWith('catalog/packages'))
            return Response.json({ items: [], total: 0 });
          if (path === 'catalog/plugin-progress')
            return Response.json({ operation: null });
          if (path === 'catalog/installations')
            return Response.json({
              identity: { ownerId: 'member', tenantId: 'tenant' },
              items: [conflictRow(revision)],
            });
          if (path === 'catalog/actions') {
            actionCalls++;
            revision = 4;
            return Response.json(
              {
                code: 'common.precondition_failed',
                reason: 'state_conflict',
                stage: 'platform',
              },
              { status },
            );
          }
          throw new Error(path);
        },
        { ownerId: 'member' },
      );
      try {
        await catalog.refresh();
        await expect(
          catalog.act({ ...action, revision: 1 }, kind),
        ).rejects.toThrow('state_conflict');
        for (let i = 0; i < 20; i++) {
          if (
            catalog.snapshot?.installations.items[0]?.installationRevision === 4
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(
          catalog.snapshot?.installations.items[0]?.installationRevision,
        ).toBe(4);
        expect(actionCalls).toBe(1);
      } finally {
        catalog.dispose();
      }
    },
  );
  it('does not trigger conflict refresh after host_busy 409 or after suspend/dispose', async () => {
    const makeHarness = () => {
      let installGets = 0;
      let finishAction!: (res: Response) => void;
      const catalog = new DesktopCatalog(
        async (path) => {
          if (path.startsWith('catalog/packages'))
            return Response.json({ items: [], total: 0 });
          if (path === 'catalog/plugin-progress')
            return Response.json({ operation: null });
          if (path === 'catalog/installations') {
            installGets++;
            return Response.json({
              identity: { ownerId: 'member', tenantId: 'tenant' },
              items: [],
            });
          }
          if (path === 'catalog/actions') {
            return new Promise<Response>((resolve) => {
              finishAction = resolve;
            });
          }
          throw new Error(path);
        },
        { ownerId: 'member' },
      );
      return {
        catalog,
        getInstallGets: () => installGets,
        finish: (res: Response) => finishAction(res),
      };
    };

    const busyCase = makeHarness();
    try {
      await busyCase.catalog.refresh();
      const before = busyCase.getInstallGets();
      const busyAct = busyCase.catalog.act(action, 'plugin');
      await new Promise((resolve) => setTimeout(resolve, 10));
      busyCase.finish(Response.json({ reason: 'host_busy' }, { status: 409 }));
      await expect(busyAct).rejects.toThrow('host_busy');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(busyCase.getInstallGets()).toBe(before);
    } finally {
      busyCase.catalog.dispose();
    }

    const suspendCase = makeHarness();
    try {
      await suspendCase.catalog.refresh();
      const before = suspendCase.getInstallGets();
      const suspendedAct = suspendCase.catalog.act(action, 'plugin');
      await new Promise((resolve) => setTimeout(resolve, 10));
      suspendCase.catalog.suspend();
      suspendCase.finish(
        Response.json({ reason: 'state_conflict' }, { status: 412 }),
      );
      await expect(suspendedAct).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(suspendCase.getInstallGets()).toBe(before);
    } finally {
      suspendCase.catalog.dispose();
    }
  });
});
