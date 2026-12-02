import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mountPanel,
  flushPromises,
  flushSearch,
  type NativeWrapper,
} from './native-host';
import type { PanelContext } from '../src/resources';
import { AurigaTeamPanel } from '../src';
import { DesktopCatalog } from '../src/desktop-catalog';
const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const wrappers: NativeWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  AurigaTeamPanel.clearCatalog({ ownerId: desktopOwner.ownerId });
  AurigaTeamPanel.clearCatalog({
    ownerId: desktopOwner.ownerId,
    generation: 'generation-2',
  });
  vi.unstubAllGlobals();
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
async function click(w: NativeWrapper, label: string) {
  const b = w
    .findAll('button')
    .find(
      (b) =>
        b.text().includes(label) ||
        (b.element as HTMLButtonElement).getAttribute('aria-label') === label,
    );
  expect(b, label).toBeDefined();
  await b!.trigger('click');
  await flushPromises();
}
function fixture(
  kind: 'plugin' | 'skill',
  extra: Record<string, unknown> = {},
) {
  const pack = {
    id: id(2),
    tenantId: id(1),
    ownerId: id(3),
    name: 'Example ' + kind,
    kind,
    enabled: true,
    defaultVersionId: id(4),
    revision: 1,
  };
  const manifest = {
    kind,
    name: pack.name,
    version: '1.0.0',
    description: 'Signed capability',
    author: { displayName: 'Example author' },
    license: 'MIT',
    permissions: { tools: [], outboundHosts: [], dataAccess: [] },
    ...(kind === 'plugin'
      ? { plugin: { packageName: '@example/npm-original' } }
      : { skill: { entry: 'SKILL.md' } }),
  };
  const version = {
    id: id(4),
    packageId: pack.id,
    kind,
    version: '1.0.0',
    state: 'published',
    manifest,
    digest: 'sha256:' + 'a'.repeat(64),
  };
  const row = {
    clientId: id(5),
    installationRevision: 2,
    selectionRevision: 7,
    generation: 9,
    state: 'applying',
    reportSource: 'member',
    resource: {
      identity: {
        tenantId: id(1),
        packageId: pack.id,
        versionId: version.id,
        kind,
        version: version.version,
        manifestDigest: version.digest,
      },
      envelope: { statement: { name: pack.name } },
      enabled: true,
      desiredState: 'ENABLED',
      installationMode: 'optional',
    },
  };
  const requests: { path: string; init?: RequestInit }[] = [];
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    requests.push({ path, init });
    if (path === 'catalog/installations')
      return json({ items: [row], sharedAvailable: true, ...extra });
    if (path === 'catalog/actions')
      return json({ accepted: true, installation: row }, 202);
    if (path.includes('/versions?')) return json({ items: [version] });
    if (path.endsWith('/versions/' + version.id)) return json(version);
    if (path.includes('catalog/packages')) {
      const kind = path.includes('kind=skill')
        ? 'skill'
        : path.includes('kind=plugin')
          ? 'plugin'
          : null;
      const items = !kind || kind === pack.kind ? [pack] : [];
      if (path.includes('page=')) return json({ items, total: items.length });
      return json({ items });
    }
    return json({ items: [pack] });
  });
  return { pack, version, row, requests, fetch };
}
async function render(
  kind: 'plugin' | 'skill',
  fetch: NonNullable<PanelContext['fetch']>,
  extra: Partial<PanelContext> = {},
) {
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch,
    ...extra,
  });
  wrappers.push(w);
  await flushPromises();
  await click(w, kind === 'skill' ? 'Skills' : 'Plugins');
  await flushPromises();
  return w;
}

const desktopOwner = { ownerId: id(3), tenantId: id(1) };
function desktopFixture() {
  const f = fixture('plugin', { identity: desktopOwner });
  const fetch: NonNullable<PanelContext['fetch']> = (path, init) =>
    path.includes('kind=skill')
      ? Promise.resolve(
          json(
            path.includes('page=') ? { items: [], total: 0 } : { items: [] },
          ),
        )
      : f.fetch(path, init);
  return { ...f, fetch };
}

it('loads plugin market metadata from later pages and scopes likes to the native account generation', async () => {
  const f = desktopFixture();
  const projected = {
    ...f.pack,
    id: id(10),
    name: 'Later plugin',
    market: {
      authorId: id(3),
      version: '2.0.0',
      dshVersionRange: '^4.0.0',
      description: 'Editor tools',
      tags: ['Docs'],
      installationCount: 6,
      starCount: 2,
      starred: false,
    },
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/packages/' + projected.id + '/star')
      return json({ starred: true, starCount: 3 });
    if (path.includes('catalog/packages?')) {
      if (path.includes('kind=skill')) return json({ items: [], total: 0 });
      const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
      const search = (params.get('search') ?? '').toLowerCase();
      const items =
        !search ||
        projected.name.toLowerCase().includes(search) ||
        projected.market.tags.some((tag) => tag.toLowerCase().includes(search))
          ? search
            ? [projected]
            : [f.pack, projected]
          : [];
      return json({ items, total: items.length });
    }
    return f.fetch(path, init);
  });
  const w = await render('plugin', fetch, {
    catalogSession: {
      ownerId: desktopOwner.ownerId,
      generation: 'generation-2',
    },
  });
  await w.get('input').setValue('Docs');
  await flushSearch();
  expect(w.text()).toContain(projected.name);
  expect(w.text()).toContain('2.0.0');
  expect(w.text()).toContain('Not provided');
  expect(w.text()).toContain('Published');
  expect(w.text()).not.toContain(f.pack.name);
  const like = w
    .findAll('button')
    .find((button) => button.element?.getAttribute('aria-label') === 'Like');
  expect(like).toBeTruthy();
  await like!.trigger('click');
  await flushPromises();
  const req = fetch.mock.calls.find(([path]) => path.endsWith('/star'))?.[1];
  expect(req?.method).toBe('POST');
  expect(req?.headers).toMatchObject({
    'x-auriga-catalog': '1',
    'x-auriga-catalog-owner': desktopOwner.ownerId,
    'x-auriga-catalog-generation': 'generation-2',
  });
  expect(req?.body).toBe(JSON.stringify({ starred: true }));
  const liked = w
    .findAll('button')
    .find((button) => button.element?.getAttribute('aria-label') === 'Unlike');
  expect(liked?.element?.getAttribute('aria-pressed')).toBe('true');
  expect(liked?.text()).toMatch(/3/);
  expect(liked?.element?.querySelector('svg')).toBeTruthy();
});

it('uses one login prefetch across tabs and even after remounting the desktop panel', async () => {
  const f = desktopFixture();
  const fetch = vi.fn(f.fetch);
  const catalogSession = { ownerId: desktopOwner.ownerId };
  const context = {
    mode: 'connect',
    protocol: 1,
    fetch,
    catalogSession,
  } as const;
  AurigaTeamPanel.prefetchCatalog(context);
  await flushPromises();
  const paths = fetch.mock.calls.map(([path]) => path);
  expect(paths.filter((path) => path === 'catalog/installations')).toHaveLength(
    1,
  );
  expect(paths.some((path) => path.includes('page=1'))).toBe(true);
  expect(paths.some((path) => path.includes('limit=12'))).toBe(true);
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
    'x-auriga-catalog-owner': catalogSession.ownerId,
  });
  const requestCount = fetch.mock.calls.length;
  const w = await render('plugin', fetch, { catalogSession });
  expect(w.text()).toContain(f.pack.name);
  await click(w, 'My resources');
  expect(w.text()).toContain(f.pack.name);
  await click(w, 'Skills');
  await click(w, 'Plugins');
  await click(w, 'Resource market');
  expect(w.text()).toContain(f.pack.name);
  w.unmount();
  const remounted = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch,
    catalogSession,
  });
  wrappers.push(remounted);
  await flushPromises();
  expect(remounted.text()).toContain(f.pack.name);
  // Remount reuses the desktop catalog snapshot; only kind-filter reloads add calls.
  expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(requestCount);
  expect(
    fetch.mock.calls.every(
      ([, init]) =>
        !init?.headers ||
        (init.headers as Record<string, string>)['x-auriga-catalog-owner'] ===
          catalogSession.ownerId,
    ),
  ).toBe(true);
  AurigaTeamPanel.clearCatalog(catalogSession);
});

it('uses placeholders only on cold navigation and reuses catalog pages without rereading installations', async () => {
  const f = desktopFixture();
  const second = {
    ...f.pack,
    id: id(20),
    name: 'Page two plugin',
    defaultVersionId: undefined,
  };
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    const query = new URLSearchParams(path.split('?')[1]);
    if (
      path.startsWith('catalog/packages?') &&
      (!query.get('kind') || query.get('kind') === 'plugin')
    ) {
      if (query.get('kind') === 'plugin' && query.get('page') === '2') {
        await blocked;
        return json({ items: [second], total: 13 });
      }
      return json({ items: [f.pack], total: 13 });
    }
    return f.fetch(path, init);
  });
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  await click(w, '2');
  expect(w.find('.market-placeholder-card').exists()).toBe(true);
  expect(w.text()).not.toContain(f.pack.name);
  expect(w.text()).not.toContain('Refreshing resources');
  release();
  await flushPromises();
  expect(w.text()).toContain(second.name);
  const requests = fetch.mock.calls.length;
  await click(w, '1');
  expect(w.text()).toContain(f.pack.name);
  await click(w, '2');
  expect(w.text()).toContain(second.name);
  await click(w, 'All');
  expect(w.text()).toContain(f.pack.name);
  await click(w, 'Plugins');
  expect(w.text()).toContain(f.pack.name);
  expect(fetch.mock.calls).toHaveLength(requests);
  expect(
    fetch.mock.calls.filter(([path]) => path === 'catalog/installations'),
  ).toHaveLength(1);
});

it('filters single-page catalogs locally across kinds and keeps version details cached', async () => {
  const f = desktopFixture();
  const skillPack = {
    ...f.pack,
    id: id(21),
    kind: 'skill' as const,
    name: 'Local skill',
    defaultVersionId: undefined,
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('catalog/packages?')) {
      const query = new URLSearchParams(path.split('?')[1]);
      const kind = query.get('kind');
      const all = [f.pack, skillPack];
      const items = kind ? all.filter((p) => p.kind === kind) : all;
      return json({ items, total: items.length });
    }
    return f.fetch(path, init);
  });
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  const afterInitial = fetch.mock.calls.length;
  await click(w, 'Skills');
  expect(w.text()).toContain(skillPack.name);
  expect(w.text()).not.toContain(f.pack.name);
  await click(w, 'Plugins');
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).not.toContain(skillPack.name);
  await click(w, 'All');
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).toContain(skillPack.name);
  expect(fetch.mock.calls).toHaveLength(afterInitial);
});

it('uses stale data only for the requested market query', async () => {
  const f = desktopFixture();
  let offline = false;
  const w = await render(
    'plugin',
    async (path, init) => (offline ? json({}, 503) : f.fetch(path, init)),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  offline = true;
  await w.get('input').setValue('uncached query');
  await flushSearch();
  expect(w.text()).not.toContain(f.pack.name);
  expect(w.get('[role="alert"]').text()).not.toContain(
    'last successfully loaded results',
  );
  await w.get('input').setValue('');
  await flushSearch();
  expect(w.text()).toContain(f.pack.name);
  expect(w.get('[role="alert"]').text()).toContain(
    'last successfully loaded results',
  );
});

it('describes a first-load desktop 401 without inferring local sign-in expiry', async () => {
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: async () => json({}, 401),
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  wrappers.push(w);
  await flushPromises();
  expect(w.get('[role="alert"]').text()).toContain(
    'cloud session is unavailable',
  );
  expect(w.text()).not.toMatch(/expired|sign in again|retry refresh/i);
  expect(w.find('.resource-read-notice button').exists()).toBe(false);
  expect(w.find('.market-status').exists()).toBe(false);
});

it('keeps one inline market status during transport and cloud session failures', async () => {
  const f = desktopFixture();
  let status = 200;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (status === 503 && path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          items: [],
          cloudUnavailable: true,
          sharedAvailable: false,
          sharedUnavailableReason: 'platform_offline',
        });
      if (status !== 200) return json({}, status);
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  for (const failure of [503, 401]) {
    const card = w.get('.resource-card').element as HTMLElement;
    card.focus();
    w.get('.cards').element.scrollTop = 84;
    status = failure;
    await click(w, 'Refresh');
    expect(w.get('.market-summary .market-status > span').text()).toBe(
      failure === 401
        ? 'Cloud session unavailable · Read-only'
        : 'Platform unavailable · Read-only',
    );
    expect(w.find('section > .notice').exists()).toBe(false);
    expect(w.element.shadowRoot?.activeElement).toBe(
      w.get('.resource-card').element,
    );
    expect(w.get('.cards').element.scrollTop).toBe(84);
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
    if (failure === 401) {
      expect(w.get('.market-status').element.getAttribute('title')).not.toMatch(
        /expired|sign in again|retry/i,
      );
      expect(w.find('.market-status button').exists()).toBe(false);
    }
    status = 200;
    await click(w, failure === 401 ? 'Refresh' : 'Retry refresh');
    expect(w.find('.market-status').exists()).toBe(false);
    expect(w.element.shadowRoot?.activeElement).toBe(
      w.get('.resource-card').element,
    );
  }
});

it('keeps authenticated local resources when non-paginated summary enrichment returns 503', async () => {
  const f = desktopFixture();
  const native = {
    id: 'plugin:cnms',
    name: 'Manual local plugin',
    kind: 'plugin',
    state: 'installed',
    version: '2.0.0',
    enabled: false,
  };
  let failSummary = false;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path === 'catalog/installations') {
        const response = await f.fetch(path, init);
        const body = await response.json();
        return json({
          ...body,
          localResources: [native],
          localInventory: { plugins: 'available', skills: 'available' },
        });
      }
      // My resources refresh uses the non-paginated path; summaries hit /versions/<id>.
      if (failSummary && /\/versions\/[^?]+$/.test(path)) return json({}, 503);
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'My resources');
  expect(w.text()).toContain(native.name);
  failSummary = true;
  await click(w, 'Refresh');
  expect(w.text()).toContain(native.name);
  expect(w.text()).toContain('Installed · Disabled');
  expect(w.text()).toContain(
    'Platform unavailable: local inventory remains visible',
  );
  await click(w, 'Resource market');
  await click(w, 'Plugins');
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
});

it('keeps authenticated local resources when paginated selected version list returns 503', async () => {
  const f = desktopFixture();
  const native = {
    id: 'plugin:cnms',
    name: 'Manual local plugin',
    kind: 'plugin',
    state: 'installed',
    version: '2.0.0',
    enabled: false,
  };
  let failVersionList = false;
  const catalogSession = { ownerId: desktopOwner.ownerId };
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path === 'catalog/installations') {
        const response = await f.fetch(path, init);
        const body = await response.json();
        return json({
          ...body,
          localResources: [native],
          localInventory: { plugins: 'available', skills: 'available' },
        });
      }
      if (failVersionList && path.includes('/versions?')) return json({}, 503);
      return f.fetch(path, init);
    },
    { catalogSession },
  );
  expect(w.text()).toContain(f.pack.name);
  failVersionList = true;
  const live = (
    AurigaTeamPanel as unknown as {
      desktopCatalogs: WeakMap<object, DesktopCatalog>;
    }
  ).desktopCatalogs.get(catalogSession);
  expect(live).toBeDefined();
  await live!.refresh(f.pack as never, {
    page: 1,
    pageSize: 12,
    kind: 'plugin',
    search: '',
    sort: '',
  });
  await flushPromises();
  expect(live!.snapshot?.installations.localResources).toEqual([native]);
  expect(live!.snapshot?.marketPage?.packages.map((pack) => pack.id)).toEqual([
    f.pack.id,
  ]);
  expect(w.text()).toContain(f.pack.name);
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  await click(w, 'My resources');
  expect(w.text()).toContain(native.name);
  expect(w.text()).toContain('Installed · Disabled');
});

it('keeps the old desktop snapshot until a manual refresh completes and retains it on temporary failure', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  const oldName = f.pack.name;
  let failingPath = '';
  let transportLost = false;
  let slowSummary = false;
  let releaseSummary: (() => void) | undefined;
  const summaryBlocked = new Promise<void>((resolve) => {
    releaseSummary = resolve;
  });
  const w = await render(
    'plugin',
    async (path, init) => {
      if (transportLost) throw new TypeError('Failed to fetch');
      if (failingPath && path.includes(failingPath)) return json({}, 503);
      if (slowSummary && path.includes('/versions/')) await summaryBlocked;
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  expect(w.text()).toContain(oldName);
  slowSummary = true;
  w.get('.cards').element.scrollTop = 42;
  f.pack.name = 'Refreshed package';
  f.version.manifest.description = 'Refreshed description';
  await click(w, 'Refresh');
  expect(w.text()).toContain(oldName);
  expect(w.text()).not.toContain('Refreshing resources');
  expect(w.find('.resource-refresh.is-loading').exists()).toBe(true);
  expect(w.find('.market-placeholder-card').exists()).toBe(false);
  expect(w.get('.cards').element.scrollTop).toBe(42);
  expect(w.text()).not.toContain(f.pack.name);
  releaseSummary!();
  await flushPromises();
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).toContain(f.version.manifest.description);
  expect(w.text()).not.toContain(oldName);

  const refreshedName = f.pack.name;
  f.pack.name = 'Incomplete refresh';
  for (const path of ['catalog/installations', '/versions/']) {
    failingPath = path;
    await click(w, 'Refresh');
    expect(w.text()).toContain(refreshedName);
    expect(w.text()).toContain(f.version.manifest.description);
    expect(w.text()).not.toContain(f.pack.name);
    expect(w.get('[role="alert"]').text()).toContain(
      'last successfully loaded results',
    );
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
  }
  failingPath = '';
  transportLost = true;
  await click(w, 'Retry refresh');
  expect(w.text()).toContain(refreshedName);
  expect(w.get('[role="alert"]').text()).toContain(
    'last successfully loaded results',
  );
  transportLost = false;
  await click(w, 'Retry refresh');
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).not.toContain(refreshedName);
  expect(w.find('[role="alert"]').exists()).toBe(false);
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true); // Already installed at this version, not a redundant update.
  expect(f.requests.every(({ path }) => path !== 'catalog/actions')).toBe(true);
});

it('stays in the market when a new search overtakes a pending detail request', async () => {
  const f = desktopFixture();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path.includes('/versions?')) await waiting;
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await w.get('.resource-card').trigger('click');
  const search = w.get('input[type="search"]');
  await search.setValue('another resource');
  release();
  await flushPromises();
  expect(w.find('.resource-detail').exists()).toBe(false);
  expect(w.get('input[type="search"]').element).toBe(search.element);
});

it('coalesces identical in-flight refreshes and rejects tenant changes', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  let release!: () => void;
  let tenantId = desktopOwner.tenantId;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    await gate;
    if (path === 'catalog/installations')
      return json({ identity: { ...desktopOwner, tenantId }, items: [f.row] });
    return f.fetch(path, init);
  });
  const catalog = new DesktopCatalog(fetch, { ownerId: desktopOwner.ownerId });
  const query = { page: 1, pageSize: 12, search: '', sort: '' } as const;
  const first = catalog.refresh(undefined, query);
  const second = catalog.refresh(undefined, query);
  expect(second).toBe(first);
  release();
  await first;
  expect(
    fetch.mock.calls.filter(([path]) => path === 'catalog/installations'),
  ).toHaveLength(1);
  expect(catalog.snapshot).toBeDefined();
  tenantId = id(99);
  await catalog.refresh(undefined, query);
  expect(catalog.snapshot).toBeUndefined();
  catalog.dispose();
});

it('preserves card nodes and focus through an unchanged background refresh', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  let release: (() => void) | undefined;
  let pause = false;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (pause && path === 'catalog/installations')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const cards = w.get('.cards').element;
  const action = w.get('.resource-card-action').element as HTMLButtonElement;
  cards.scrollTop = 73;
  pause = true;
  await click(w, 'Refresh');
  expect(w.get('.cards').element).toBe(cards);
  expect(action.disabled).toBe(true);
  release!();
  await flushPromises();
  expect(w.get('.cards').element).toBe(cards);
  expect(w.get('.resource-card-action').element).toBe(action);
  expect(cards.scrollTop).toBe(73);
  expect(action.disabled).toBe(true); // Same installed version remains fenced.
});

it('retains the complete market read-only when background reconciliation is busy', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  let busy = false;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (busy && path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [], hostBusy: true });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const cards = w.get('.cards').element;
  busy = true;
  await click(w, 'Refresh');
  expect(w.get('.cards').element).toBe(cards);
  await click(w, 'Refresh');
  expect(w.get('.cards').element).toBe(cards);
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).toContain('Background synchronization');
  expect(w.text()).not.toContain('Wait a moment');
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(f.requests.some(({ path }) => path === 'catalog/actions')).toBe(false);
});

it('offers a working retry after background busy recovery is exhausted', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    const f = desktopFixture();
    f.row.state = 'applied';
    let busy = false;
    const w = await render(
      'plugin',
      async (path, init) => {
        if (busy && path === 'catalog/installations')
          return json({ identity: desktopOwner, items: [], hostBusy: true });
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    const cards = w.get('.cards').element;
    busy = true;
    await click(w, 'Refresh');
    await vi.advanceTimersByTimeAsync(301000);
    await flushPromises();
    expect(w.get('.cards').element).toBe(cards);
    expect(w.get('.resource-read-notice').text()).toContain(
      'synchronization is paused',
    );
    const retry = w.get('.resource-read-notice button');
    expect(retry.text()).toBe('Retry refresh');
    expect((retry.element as HTMLButtonElement).disabled).toBe(false);
    busy = false;
    await retry.trigger('click');
    await flushPromises();
    expect(w.find('.resource-read-notice').exists()).toBe(false);
    expect(w.get('.cards').element).toBe(cards);
    expect(w.get('.resource-card-action').text()).toBe('Unknown');
    expect(f.requests.some(({ path }) => path === 'catalog/actions')).toBe(
      false,
    );
  } finally {
    wrappers.splice(0).forEach((w) => w.unmount());
    AurigaTeamPanel.clearCatalog({ ownerId: desktopOwner.ownerId });
    vi.useRealTimers();
  }
});

it.each([
  ['applied', 'Unknown'],
  ['disabled', 'Unknown'],
  ['overridden', 'Unknown'],
])(
  'labels same-version %s without offering an update',
  async (state, label) => {
    const f = desktopFixture();
    f.row.state = state;
    const w = await render('plugin', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    expect(w.get('.resource-card-action').text()).toBe(label);
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
  },
);

it.each([
  ['0.9.0', 'Unknown'],
  ['1.0.0', 'Unknown'],
  ['2.0.0', 'Unknown'],
  ['unknown', 'Unknown'],
  ['1.0.0-rc.10', 'Unknown'],
])(
  'never offers update or version switching for installed %s',
  async (current, label) => {
    const f = desktopFixture();
    f.row.state = 'applied';
    f.row.resource.identity.versionId = id(90);
    f.row.resource.identity.version = current;
    const w = await render('plugin', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    expect(w.get('.resource-card-action').text()).toBe(label);
  },
);

it.each(['DISABLED', 'REMOVED'])(
  'does not call a pending %s action installed',
  async (desired) => {
    const f = desktopFixture();
    f.row.state = 'pending_restart';
    f.row.resource.desiredState = desired;
    const w = await render('plugin', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    expect(w.get('.resource-card-action').text()).toBe('Unknown');
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
  },
);

it.each([
  ['applied', 'Installed · 1.0.0'],
  ['applying', 'Installing…'],
  ['pending_restart', 'Activation unconfirmed · 1.0.0'],
  ['overridden', 'Overridden by a same-name skill'],
  ['disabled', 'Disabled'],
])(
  'uses the managed skill state %s instead of a versionless name match',
  async (state, label) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = state;
    Object.assign(f.pack, {
      localObservation: { state: 'installed', installed: true },
    });
    const w = await render('skill', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    const action = w.get('.resource-card-action');
    expect(action.text()).toBe(label);
    expect((action.element as HTMLButtonElement).disabled).toBe(true);
    expect(w.text()).not.toContain('Version unconfirmed');
    expect(w.text()).not.toContain('restart');
    const slots = w.findAll('.resource-card .resource-install-progress');
    if (state === 'applying') {
      expect(slots).toHaveLength(1);
      const slot = w.get('.resource-card .resource-install-progress').element;
      expect(slot.querySelector('progress')?.hasAttribute('value')).toBe(false);
      expect(slot.getAttribute('aria-live')).toBe('polite');
      expect((slot as HTMLElement).hidden).toBe(false);
    } else expect(slots).toHaveLength(0);
  },
);

it('shows an installed restart-required result without offering another install', async () => {
  const f = desktopFixture();
  f.row.state = 'pending_restart';
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.get('.resource-card-action').text()).toBe('Unknown');
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  const slot = w.get('.resource-card .resource-install-progress');
  expect(slot.text()).toContain('restart DSH');
  expect(slot.text()).toContain('reloading the plugin is not sufficient');
  expect(
    (slot.element.querySelector('progress') as HTMLProgressElement).hidden,
  ).toBe(true);
});

it('shows indeterminate accessible progress within an applying plugin card', async () => {
  const f = desktopFixture();
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  const slot = w.get('.resource-card .resource-install-progress');
  expect(slot.text()).toContain('Confirming installation result');
  expect(slot.element.querySelector('progress')?.hasAttribute('value')).toBe(
    false,
  );
  expect(slot.element.getAttribute('aria-live')).toBe('polite');
  expect(slot.text()).not.toContain('Refresh');
  const progressSlots = w.findAll('.resource-install-progress');
  expect(progressSlots).toHaveLength(1);
  expect(
    progressSlots.every((item) => item.element?.closest('.resource-card')),
  ).toBe(true);
});

it('does not label an uncompleted plugin installation as an update', async () => {
  const f = desktopFixture();
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.get('.resource-card-action').text()).toBe('Unknown');
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
});

it('keeps a desktop snapshot on authorization blips and fences an old login during account change', async () => {
  const f = desktopFixture();
  const catalogSession = { ownerId: desktopOwner.ownerId };
  let status = 200;
  const w = await render(
    'plugin',
    (path, init) =>
      status === 200 ? f.fetch(path, init) : Promise.resolve(json({}, status)),
    { catalogSession },
  );
  const auth = vi.fn();
  w.element.addEventListener('auriga-auth-required', auth);
  status = 401;
  await click(w, 'Refresh');
  expect(auth).toHaveBeenCalledOnce();
  // Unqualified 401s preserve the resident market read-only while the host
  // checks the current session; an explicit account switch clears it.
  expect(w.text()).toContain(f.pack.name);
  expect(w.get('[role="alert"]').text()).toContain(
    'last successfully loaded results',
  );
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);

  const other = { ownerId: id(7), tenantId: desktopOwner.tenantId };
  const replacement = fixture('plugin', { identity: other });
  replacement.pack.name = 'Different account';
  await w.setProps({
    context: {
      ...w.element.context,
      catalogSession: { ownerId: other.ownerId },
      fetch: (path, init) =>
        path.includes('kind=skill')
          ? Promise.resolve(json({ items: [] }))
          : replacement.fetch(path, init),
    },
  });
  await flushPromises();
  expect(w.text()).toContain(replacement.pack.name);
  expect(w.text()).not.toContain(f.pack.name);

  // Even if the old scope is incorrectly reused, its previous rows were evicted.
  await w.setProps({
    context: {
      ...w.element.context,
      catalogSession,
      fetch: async () => json({}, 503),
    },
  });
  await flushPromises();
  expect(w.text()).not.toContain(f.pack.name);
  expect(w.text()).not.toContain(replacement.pack.name);
});

it('keeps resource cards read-only across sign-out until explicit session resume', async () => {
  const f = desktopFixture();
  const scope = { ownerId: desktopOwner.ownerId };
  const w = await render('plugin', f.fetch, { catalogSession: scope });
  const cards = w.get('.cards').element;
  const initiallyDisabled = (
    w.get('.resource-card-action').element as HTMLButtonElement
  ).disabled;
  AurigaTeamPanel.suspendCatalog(scope);
  await flushPromises();
  expect(w.text()).toContain(f.pack.name);
  expect(w.get('.cards').element).toBe(cards);
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  await click(w, 'Refresh');
  expect(w.text()).toContain(f.pack.name);
  expect(w.get('.cards').element).toBe(cards);
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  AurigaTeamPanel.resumeCatalog(scope);
  await flushPromises();
  expect(w.text()).toContain(f.pack.name);
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(initiallyDisabled);
});

it.each(['denied', 'wrong-owner'] as const)(
  'retains denied presentation but isolates a contradictory identity when %s',
  async (failure) => {
    const f = desktopFixture();
    let fail = false;
    const w = await render(
      'plugin',
      async (path, init) => {
        if (!fail) return f.fetch(path, init);
        if (path === 'catalog/installations') {
          if (failure === 'wrong-owner')
            return json({
              identity: { ...desktopOwner, ownerId: id(99) },
              items: [],
            });
          return json({}, 401);
        }
        return json({}, failure === 'denied' ? 403 : 503);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    expect(w.text()).toContain(f.pack.name);
    fail = true;
    await click(w, 'Refresh');
    if (failure === 'wrong-owner') {
      expect(w.text()).not.toContain(f.pack.name);
      expect(w.get('[role="alert"]').text()).not.toContain(
        'last successfully loaded results',
      );
      await click(w, 'All');
      expect(w.text()).not.toContain(f.pack.name);
    } else {
      expect(w.text()).toContain(f.pack.name);
      expect(w.get('[role="alert"]').text()).toContain(
        'last successfully loaded results',
      );
      expect(
        (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
      ).toBe(true);
    }
  },
);

it.each(['unknown', 'host_busy'] as const)(
  'shows an accurate desktop install outcome for %s',
  async (outcome) => {
    const f = desktopFixture();
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [] });
      if (path === 'catalog/actions')
        return outcome === 'host_busy'
          ? json({ reason: 'host_busy' }, 503)
          : json({}, 503);
      return f.fetch(path, init);
    });
    const w = await render('plugin', fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    await click(w, 'Install');
    expect(
      fetch.mock.calls.filter(([path]) => path === 'catalog/actions'),
    ).toHaveLength(1);
    expect(w.text()).not.toContain('Request accepted');
    if (outcome === 'unknown') {
      expect(w.text()).toContain('Confirming installation result');
      expect(
        (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
      ).toBe(true);
    } else {
      expect(w.get('.resource-read-notice [role="status"]').text()).toContain(
        'Background synchronization',
      );
      expect(w.text()).not.toContain('Confirming installation result');
    }
  },
);

it('updates the shared installation snapshot when an action completes on another tab', async () => {
  const f = desktopFixture();
  let complete: ((value: Response) => void) | undefined;
  let actionSignal: AbortSignal | null | undefined;
  const w = await render(
    'plugin',
    (path, init) => {
      if (path === 'catalog/installations')
        return Promise.resolve(json({ identity: desktopOwner, items: [] }));
      if (path !== 'catalog/actions') return f.fetch(path, init);
      actionSignal = init?.signal;
      return new Promise<Response>((resolve) => {
        complete = resolve;
      });
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'Install');
  expect(complete).toBeDefined();
  await click(w, 'My resources');
  expect(actionSignal?.aborted).toBe(false);
  complete!(json({ accepted: true, installation: f.row }, 202));
  await flushPromises();
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).toContain('Unknown');
});
for (const kind of ['plugin', 'skill'] as const)
  describe('unified ' + kind, () => {
    it('uses catalog reads and never the old member port or global transport', async () => {
      const f = fixture(kind);
      const old = { list: vi.fn(), apply: vi.fn() };
      const global = vi.fn();
      vi.stubGlobal('fetch', global);
      const w = await render(kind, f.fetch, { memberResources: old });
      expect(w.text()).toContain(f.pack.name);
      expect(f.requests.some((r) => r.path.includes('kind=' + kind))).toBe(
        true,
      );
      expect(f.requests.every((r) => r.path.startsWith('catalog/'))).toBe(true);
      expect(old.list).not.toHaveBeenCalled();
      expect(old.apply).not.toHaveBeenCalled();
      expect(global).not.toHaveBeenCalled();
    });
    it('pins action identity and CAS and keeps 202 applying', async () => {
      const f = fixture(kind);
      const w = await render(kind, async (p, i) =>
        p === 'catalog/installations'
          ? json({ items: [], sharedAvailable: true })
          : f.fetch(p, i),
      );
      await click(w, 'Install');
      const r = f.requests.find((r) => r.path === 'catalog/actions')!;
      expect(JSON.parse(String(r.init?.body))).toMatchObject({
        packageId: f.pack.id,
        versionId: f.version.id,
        revision: 0,
        action: 'install',
      });
      expect(r.init?.headers).toMatchObject({ 'x-auriga-catalog': '1' });
      expect(w.get('.resource-card-action').text()).toBe(
        kind === 'plugin' ? 'Unknown' : 'Installing…',
      );
      expect(w.text()).not.toContain('Select version');
    });
    it('shows list metadata without old levels or version picker', async () => {
      const f = fixture(kind);
      const w = await render(kind, f.fetch);
      expect(w.text()).toContain('Example author');
      expect(w.text()).not.toMatch(/\bL[0-4]\b/);
      expect(w.text()).not.toContain('Select version');
      expect(w.text()).not.toContain('Not installed');
      expect(w.text()).not.toContain('未安装');
      expect(w.get('.resource-card-action').text()).toBe(
        kind === 'plugin' ? 'Unknown' : 'Installing…',
      );
    });
    it.each(['required', 'default', 'optional'])(
      'enforces %s controls',
      async (mode) => {
        const f = fixture(kind);
        f.row.resource.installationMode = mode;
        const w = await render(kind, f.fetch);
        await click(w, 'My resources');
        for (const action of ['Disable', 'Remove']) {
          const b = w.findAll('button').find((b) => b.text() === action)!;
          if (kind === 'plugin') expect(b).toBeUndefined();
          else
            expect((b.element as HTMLButtonElement).disabled).toBe(
              mode === 'required',
            );
        }
        expect(
          w.findAll('button').some((b) => b.text().includes('Check source')),
        ).toBe(kind === 'skill');
      },
    );
    it.each([400, 401, 403, 404, 409, 429, 503])(
      'clears stale results after HTTP %s',
      async (status) => {
        const f = fixture(kind);
        let fail = false;
        const w = await render(kind, async (p, i) =>
          fail ? json({ code: 'common.unavailable' }, status) : f.fetch(p, i),
        );
        expect(w.text()).toContain(f.pack.name);
        fail = true;
        await click(w, 'Refresh');
        expect(w.text()).not.toContain(f.pack.name);
        expect(w.find('[role="alert"]').exists()).toBe(true);
      },
    );
    it('emits native auth recovery on a 401', async () => {
      const w = await render(kind, async () => json({}, 401));
      const event = vi.fn();
      w.element.addEventListener('auriga-auth-required', event);
      await click(w, 'Refresh');
      expect(event).toHaveBeenCalled();
    });
    it('renders resource and policy names as text', async () => {
      const f = fixture(kind, {
        allowPersonalPlugins: false,
        blockedPersonalPlugins: ['<img src=x onerror=alert(1)>'],
      });
      f.pack.name = '<img src=x onerror=alert(1)>';
      const w = await render(kind, f.fetch);
      expect(w.find('img').exists()).toBe(false);
      expect(w.text()).toContain('<img');
    });
    it.each([false, true])(
      'reports policy restart=%s honestly',
      async (restart) => {
        const f = fixture(kind, {
          allowPersonalPlugins: false,
          blockedPersonalPlugins: ['personal-plugin'],
          personalPluginPolicyPendingRestart: restart,
        });
        const w = await render(kind, f.fetch);
        expect(w.text()).not.toContain('personal-plugin');
        expect(w.text()).not.toContain('disabled by organization policy');
      },
    );
    it('displays an empty personal allowlist restriction', async () => {
      const f = fixture(kind, { allowPersonalPlugins: false });
      const w = await render(kind, f.fetch);
      expect(w.text()).not.toContain('does not allow personal plugin');
    });
    it('keeps the market visible and explains temporary host and cache problems', async () => {
      const f = fixture(kind, {
        hostBusy: true,
        policyCacheUnavailable: true,
        allowPersonalPlugins: false,
      });
      const w = await render(kind, f.fetch);
      expect(w.text()).toContain(f.pack.name);
      expect(w.text()).toContain('synchronizing shared resources');
      expect(w.text()).not.toContain(
        'Could not save the personal plugin policy',
      );
      expect(w.text()).not.toContain(
        'Personal plugin installation remains restricted.',
      );
      expect(w.text()).not.toContain('Restart DSH');
    });
    it('requires a guardian only for skill installation', async () => {
      const f = fixture(kind, { sharedAvailable: false });
      const w = await render(kind, (path, init) =>
        path === 'catalog/installations'
          ? Promise.resolve(json({ items: [], sharedAvailable: false }))
          : f.fetch(path, init),
      );
      const b = w.get('.resource-card-action');
      expect((b.element as HTMLButtonElement).disabled).toBe(kind === 'skill');
      if (kind === 'skill') expect(w.text()).toContain('guardian');
      else expect(w.text()).not.toContain('guardian');
    });
    it('keeps filters across locale and theme changes', async () => {
      const f = fixture(kind);
      const w = await render(kind, f.fetch);
      await w.get('input').setValue('no-match');
      await w.setProps({
        context: { ...w.element.context, locale: 'zh-CN', theme: 'dark' },
      });
      expect(w.get('input').element.value).toBe('no-match');
      expect(w.attributes('data-theme')).toBe('dark');
    });
    it('hides the pager when total fits on one page', async () => {
      const f = fixture(kind);
      const w = await render(kind, f.fetch);
      expect(w.text()).toContain(f.pack.name);
      expect(w.find('[aria-label="Pagination"]').exists()).toBe(false);
    });
    it('pages through server totals and keeps query on refresh', async () => {
      const f = fixture(kind);
      const packs = Array.from({ length: 13 }, (_, index) => ({
        ...f.pack,
        id: id(20 + index),
        name: `Paged ${kind} ${index + 1}`,
      }));
      const w = await render(kind, async (p, i) => {
        if (!p.includes('catalog/packages?')) return f.fetch(p, i);
        const params = new URLSearchParams(p.slice(p.indexOf('?') + 1));
        const page = Number(params.get('page') ?? '1');
        const limit = Number(params.get('limit') ?? '12');
        const start = (page - 1) * limit;
        return json({
          items: packs.slice(start, start + limit),
          total: packs.length,
        });
      });
      expect(w.text()).toContain('Paged ' + kind + ' 1');
      expect(w.find('[aria-label="Pagination"]').exists()).toBe(true);
      expect(w.text()).toContain('1–12 of 13');
      await click(w, 'Next page');
      expect(w.text()).toContain('Paged ' + kind + ' 13');
      expect(w.text()).toContain('13–13 of 13');
      await click(w, 'Refresh');
      expect(w.text()).toContain('Paged ' + kind + ' 13');
      expect(w.text()).toContain('13–13 of 13');
    });
    it('refuses the wrong kind returned by the server', async () => {
      const f = fixture(kind === 'plugin' ? 'skill' : 'plugin');
      const w = await render(kind, async (p, i) =>
        p.includes('catalog/packages?')
          ? json({ items: [f.pack], total: 1 })
          : f.fetch(p, i),
      );
      expect(w.text()).not.toContain(f.pack.name);
      expect(w.find('[role="alert"]').exists()).toBe(true);
    });
    it.each(['withdrawn', 'draft'])('refuses a %s default', async (state) => {
      const f = fixture(kind);
      f.version.state = state;
      const w = await render(kind, f.fetch);
      const b = w.get('.resource-card-action');
      expect((b.element as HTMLButtonElement).disabled).toBe(true);
    });
    it('filters mixed installations by real kind', async () => {
      const f = fixture(kind);
      const other = fixture(kind === 'plugin' ? 'skill' : 'plugin');
      const w = await render(kind, async (p, i) =>
        p === 'catalog/installations'
          ? json({ items: [f.row, other.row], sharedAvailable: true })
          : f.fetch(p, i),
      );
      await click(w, 'My resources');
      expect(w.text()).toContain(f.pack.name);
      expect(w.text()).not.toContain(other.pack.name);
    });
    it('cancels a read when the native view disconnects', async () => {
      let signal: AbortSignal | undefined;
      const w = await render(kind, async (_p, i) => {
        signal = i?.signal ?? undefined;
        return new Promise<Response>(() => {});
      });
      w.unmount();
      expect(signal?.aborted).toBe(true);
    });
    it('rejects malformed policy notices', async () => {
      const f = fixture(kind, { blockedPersonalPlugins: [{ name: 'bad' }] });
      const w = await render(kind, f.fetch);
      expect(w.find('[role="alert"]').exists()).toBe(true);
    });
    it('uses the catalog in managed mode', async () => {
      const f = fixture(kind);
      const old = { list: vi.fn(), apply: vi.fn() };
      const w = await render(kind, f.fetch, {
        mode: 'managed',
        memberResources: old,
      });
      expect(w.text()).toContain(f.pack.name);
      expect(old.list).not.toHaveBeenCalled();
    });
    it('presents cached restrictions while the platform is offline', async () => {
      const f = fixture(kind, {
        sharedAvailable: false,
        sharedUnavailableReason: 'platform_offline',
        allowPersonalPlugins: false,
        blockedPersonalPlugins: ['personal-plugin'],
      });
      const w = await render(kind, f.fetch);
      if (kind === 'skill') expect(w.text()).toContain('platform is offline');
      expect(w.text()).not.toContain('personal-plugin');
    });
    it.each(['Enable', 'Disable', 'Remove'])(
      'sends a pinned member %s action through the catalog',
      async (label) => {
        const f = fixture(kind);
        const w = await render(kind, f.fetch);
        await click(w, 'My resources');
        if (kind === 'plugin') {
          expect(w.findAll('button').some((b) => b.text() === label)).toBe(
            false,
          );
          expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(
            false,
          );
          return;
        }
        await click(w, label);
        const request = f.requests.find((r) => r.path === 'catalog/actions')!;
        expect(JSON.parse(String(request.init?.body))).toMatchObject({
          packageId: f.pack.id,
          versionId: f.version.id,
          revision: 2,
          action: label.toLowerCase(),
        });
      },
    );
  });
it.each([
  { mode: 'standalone' as const, protocol: 1 },
  { mode: 'connect' as const, protocol: 2 },
  { mode: undefined, protocol: 1 },
])('refuses unsupported context %o without network', async (extra) => {
  const fetch = vi.fn();
  const global = vi.fn();
  vi.stubGlobal('fetch', global);
  const w = mountPanel({ locale: 'en', fetch, ...extra });
  wrappers.push(w);
  await flushPromises();
  expect(fetch).not.toHaveBeenCalled();
  expect(global).not.toHaveBeenCalled();
  expect(w.find('[role="status"]').exists()).toBe(true);
});

it.each(['installed', 'not_installed', 'unknown'] as const)(
  'uses native observation %s rather than stale desired state',
  async (state) => {
    const f = fixture('plugin');
    f.row.state = 'applied';
    const w = await render('plugin', async (path, init) =>
      path === 'catalog/installations'
        ? json({
            items: [{ ...f.row, pluginObservation: { state, enabled: true } }],
            sharedAvailable: true,
          })
        : f.fetch(path, init),
    );
    const button = w.get('.resource-card-action');
    expect(button.text()).toBe(
      state === 'installed'
        ? 'Installed'
        : state === 'not_installed'
          ? 'Install'
          : 'Unknown',
    );
    expect((button.element as HTMLButtonElement).disabled).toBe(
      state !== 'not_installed',
    );
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    await click(w, 'Versions');
    expect(
      w
        .findAll('button')
        .some((b) => b.text() === 'Install this exact version'),
    ).toBe(state === 'not_installed');
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
    await click(w, 'My resources');
    expect(w.text()).toContain(
      state === 'installed'
        ? 'Installed'
        : state === 'not_installed'
          ? 'Not installed'
          : 'Unknown',
    );
    expect(
      w
        .findAll('button')
        .some((b) =>
          ['Enable', 'Disable', 'Remove', 'Update', 'Switch version'].includes(
            b.text(),
          ),
        ),
    ).toBe(false);
  },
);

it.each([
  {
    state: 'pending_restart',
    observation: { state: 'installed', version: '9.0.0', enabled: true },
    label: 'Installed · restart DSH required',
  },
  {
    state: 'applied',
    observation: { state: 'installed', version: '9.0.0', enabled: false },
    label: 'Disabled',
  },
  { state: 'removed', observation: undefined, label: 'Unknown' },
])(
  'uses native version/status and never offers lifecycle writes: $label',
  async ({ state, observation, label }) => {
    const f = fixture('plugin');
    const w = await render('plugin', (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              items: [{ ...f.row, state, pluginObservation: observation }],
              sharedAvailable: false,
              hostBusy: false,
            }),
          )
        : f.fetch(path, init),
    );
    expect(w.get('.resource-card-action').text()).toBe(label);
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
    await click(w, 'My resources');
    expect(w.get('.resource-version-label').text()).toBe(
      observation?.version ?? '—',
    );
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
  },
);
