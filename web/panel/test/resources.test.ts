import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mountPanel,
  flushPromises,
  flushSearch,
  type NativeWrapper,
} from './native-host';
import type { PanelContext, SkillPackage } from '../src/resources';
import { AurigaTeamPanel } from '../src';
import { DesktopCatalog } from '../src/desktop-catalog';
const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const wrappers: NativeWrapper[] = [];
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function useHttpCrypto() {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
}
afterEach(() => {
  wrappers.splice(0).forEach((w) => {
    w.element.destroy();
    w.unmount();
  });
  AurigaTeamPanel.clearCatalog({ ownerId: desktopOwner.ownerId });
  AurigaTeamPanel.clearCatalog({
    ownerId: desktopOwner.ownerId,
    generation: 'generation-2',
  });
  vi.unstubAllGlobals();
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
async function click(w: NativeWrapper, label: string) {
  if (
    w.find('[data-menu="kind"]').exists() &&
    ['All', 'Plugins', 'Skills', '插件', '技能'].includes(label)
  ) {
    kindButton(w, label === 'All' ? 'All types' : label).click();
    await flushPromises();
    return;
  }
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
    if (path.split('?')[0]!.endsWith('/versions/' + version.id))
      return json(version);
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
  const zh = extra.locale === 'zh-CN';
  await click(
    w,
    kind === 'skill' ? (zh ? '技能' : 'Skills') : zh ? '插件' : 'Plugins',
  );
  await flushPromises();
  return w;
}

const desktopOwner = { ownerId: id(3), tenantId: id(1) };
const availableInventory = { plugins: 'available', skills: 'available' };

it('edits a portal skill using the member channel without offering publication', async () => {
  const f = fixture('skill');
  const direct = vi.fn();
  vi.stubGlobal('fetch', direct);
  const session = {
    ownerId: desktopOwner.ownerId,
    generation: 'a'.repeat(64),
    portal: true as const,
  };
  const native = {
    localInventory: availableInventory,
    localResources: [
      {
        id: 'skill:note',
        name: 'note',
        kind: 'skill',
        state: 'installed',
        provider: 'private',
      },
    ],
  };
  const calls: unknown[] = [];
  const w = await render(
    'skill',
    async (path, init) => {
      if (path === 'catalog/local-inventory') return json(native);
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [], ...native });
      if (path === 'catalog/private-skills') {
        const headers = new Headers(init?.headers);
        calls.push([
          headers.get('x-auriga-catalog-owner'),
          headers.get('x-auriga-catalog-generation'),
          JSON.parse(String(init?.body)),
        ]);
        return json({ revision: 'one', source: 'Example' });
      }
      if (path === 'catalog/doctor')
        return json({ environment: { platform: 'linux', localPathOk: true } });
      return f.fetch(path, init);
    },
    { catalogSession: session },
  );
  await click(w, 'My resources');
  expect(w.text()).not.toContain('Publish');
  await click(w, 'Diagnostics');
  const doctor = w.get('.resource-doctor-panel');
  expect(doctor.text()).toContain('linux');
  expect(doctor.text()).not.toMatch(
    /Trust roots|Guardian & lease|Refresh trust/,
  );
  await click(w, 'Diagnostics');
  await click(w, 'Edit');
  expect(w.get('.resource-private-editor textarea').element.value).toBe(
    'Example',
  );
  expect(calls).toEqual([
    [
      session.ownerId,
      session.generation,
      { action: 'read', name: 'note', enabled: true },
    ],
  ]);
  expect(direct).not.toHaveBeenCalled();
});

it.each([true, false])(
  'only opens an editor with the actual private SKILL.md (present=%s)',
  async (present) => {
    const f = fixture('skill');
    const native = {
      localInventory: availableInventory,
      localResources: [
        {
          id: 'skill:local',
          name: 'local',
          kind: 'skill',
          state: 'installed',
          provider: 'private',
        },
      ],
    };
    vi.stubGlobal('fetch', async () =>
      json({
        revision: 'one',
        files: present ? { 'SKILL.md': 'Original skill' } : {},
      }),
    );
    const w = await render(
      'skill',
      async (path, init) => {
        if (path === 'catalog/local-inventory') return json(native);
        if (path === 'catalog/installations')
          return json({ identity: desktopOwner, items: [], ...native });
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    await click(w, 'My resources');
    await click(w, 'Edit');
    const editor = w.find('.resource-private-editor textarea');
    expect(editor.exists()).toBe(present);
    if (present)
      expect(w.get('.resource-private-editor textarea').element.value).toBe(
        'Original skill',
      );
  },
);

it.each([
  { atRoot: true, importFile: false, update: false },
  { atRoot: false, importFile: true, update: false },
  { atRoot: true, importFile: true, update: true },
])(
  'publishes a frozen private skill without manual bilingual fields ($atRoot, $importFile, $update)',
  async ({ atRoot, importFile, update }) => {
    useHttpCrypto();
    const f = fixture('skill');
    const snapshotId = id(10);
    const importedSnapshotId = id(11);
    const manifest =
      '{\r\n  "localizedTags": {"en": ["Audit"], "zh-CN": ["审计"]},\r\n  "usage": {"en": "Run audit.", "zh-CN": "运行审计。"}\r\n}\r\n';
    const writes: unknown[] = [];
    const native = {
      localInventory: availableInventory,
      localResources: [
        {
          id: 'skill:example',
          name: 'example',
          kind: 'skill',
          state: 'installed',
          provider: 'private',
        },
      ],
    };
    const settings = vi.fn(async (path: string, init?: RequestInit) => {
      expect(path).toBe('/auriga/settings/skills');
      const input = JSON.parse(String(init?.body));
      if (input.action === 'read')
        return json({
          revision: 'current',
          files: atRoot ? { 'auriga-resource.json': manifest } : {},
        });
      expect(input).toEqual({
        action: 'freeze',
        name: 'example',
        enabled: true,
        revision: 'current',
        ...(input.manifest !== undefined ? { manifest } : {}),
      });
      return json({
        snapshotId:
          input.manifest === undefined ? snapshotId : importedSnapshotId,
        revision: 'current',
      });
    });
    vi.stubGlobal('fetch', settings);
    const w = await render(
      'skill',
      async (path, init) => {
        if (path === 'catalog/local-inventory') return json(native);
        if (path === 'catalog/installations')
          return json({ identity: desktopOwner, items: [], ...native });
        if (path === 'catalog/submission-targets')
          return json({
            items: update ? [{ id: f.pack.id, name: 'example' }] : [],
          });
        if (path === 'catalog/submissions') {
          writes.push(JSON.parse(String(init?.body)));
          return json({ state: 'pending_review' });
        }
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    await click(w, 'My resources');
    await click(w, 'Publish');
    expect(settings).toHaveBeenCalledTimes(atRoot ? 2 : 1);
    expect(w.findAll('.resource-private-submit input[type=text]')).toHaveLength(
      4,
    );
    const picker = '.resource-private-submit input[type=file]';
    expect(w.get(picker).element.accept).toBe('.json');
    if (importFile) {
      const file = {
        name: 'auriga-resource.json',
        size: new TextEncoder().encode(manifest).byteLength,
        arrayBuffer: async () => new TextEncoder().encode(manifest).buffer,
      };
      if (!atRoot) {
        await click(w, 'Submit for review');
        expect(writes).toHaveLength(0);
        Object.defineProperty(w.get(picker).element, 'files', {
          value: [{ ...file, name: 'auriga-resource.json.market.json' }],
        });
        await w.get(picker).trigger('change');
        await flushPromises();
        expect(settings).toHaveBeenCalledTimes(1);
        expect(w.text()).toContain('Could not prepare the submission');
      }
      Object.defineProperty(w.get(picker).element, 'files', { value: [file] });
      await w.get(picker).trigger('change');
      await flushPromises();
      expect(settings).toHaveBeenCalledTimes(atRoot ? 3 : 2);
      expect(w.text()).toContain('Release manifest loaded.');
    }
    expect(w.find('.resource-private-submit textarea').exists()).toBe(false);
    await w.get('input[placeholder="Team / Name"]').setValue('Author');
    await w
      .get('input[placeholder="Describe purpose and changes"]')
      .setValue('Review');
    await click(w, 'Submit for review');
    expect(writes).toEqual([
      {
        snapshotId: importFile ? importedSnapshotId : snapshotId,
        version: '1.0.0',
        license: 'MIT',
        author: 'Author',
        reason: 'Review',
        permissions: { tools: [], outboundHosts: [], dataAccess: [] },
        key: expect.stringMatching(/^[0-9a-f]{32}$/),
        ...(update ? { packageId: f.pack.id } : {}),
      },
    ]);
  },
);

it.each([
  ['card', 'private'],
  ['detail', 'private'],
  ['card', 'auriga-shared'],
  ['detail', 'auriga-shared'],
])(
  'opens same-name skill confirmation from the market %s for %s',
  async (surface, provider) => {
    const f = fixture('skill');
    const writes: Record<string, unknown>[] = [];
    const native = {
      localInventory: availableInventory,
      localResources: [
        {
          id: 'skill:' + f.pack.name,
          name: f.pack.name,
          kind: 'skill',
          state: 'installed',
          provider,
        },
      ],
    };
    const w = await render(
      'skill',
      async (path, init) => {
        if (path === 'catalog/local-inventory') return json(native);
        if (path === 'catalog/installations')
          return json({ identity: desktopOwner, items: [], ...native });
        if (path === 'catalog/actions') {
          const input = JSON.parse(String(init?.body));
          writes.push(input);
          return json(
            input.confirmation
              ? { accepted: true, installation: { ...f.row, state: 'applied' } }
              : {
                  confirmationRequired: true,
                  confirmation: 'exact-skill-proof',
                  conflicts: [{ provider }],
                },
            202,
          );
        }
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    if (surface === 'detail') {
      await w.get('.resource-card').trigger('click');
      await flushPromises();
    }
    const primary = w.get(
      surface === 'card' ? '.resource-card-action' : '.resource-detail-action',
    );
    expect(primary.text()).toBe('Available locally');
    expect(primary.element.disabled).toBe(false);
    await primary.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('A private or host skill has the same name');
    expect(writes).toHaveLength(1);
    await click(w, 'Install this exact version anyway');
    expect(writes).toEqual([
      expect.objectContaining({
        packageId: f.pack.id,
        versionId: f.version.id,
      }),
      { ...writes[0], confirmation: 'exact-skill-proof' },
    ]);
  },
);

it('removes the extra native skill card and stale market observation immediately after removing a skill', async () => {
  const f = fixture('skill');
  let removed = false;
  const forcedInventory: string[] = [];
  const local = {
    id: 'skill:' + f.pack.name,
    name: f.pack.name,
    kind: 'skill',
    state: 'installed',
    provider: 'auriga-shared',
  };
  // The market can still hold inline observations from before the mutation.
  Object.assign(f.pack, { localObservation: { state: 'installed' } });
  const w = await render(
    'skill',
    async (path, init) => {
      const native = {
        inventoryRevision: removed ? 2 : 1,
        localInventory: availableInventory,
        localResources: removed ? [] : [local],
      };
      if (path === 'catalog/local-inventory') {
        const header = new Headers(init?.headers).get(
          'x-auriga-inventory-refresh',
        );
        if (header) forcedInventory.push(header);
        return json(native);
      }
      const installation = {
        ...f.row,
        state: removed ? 'removed' : 'applied',
        nativeResourceId: local.id,
      };
      if (path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          items: [installation],
          ...native,
        });
      if (path === 'catalog/actions') {
        expect(JSON.parse(String(init?.body)).action).toBe('remove');
        removed = true;
        return json(
          { installation: { ...installation, state: 'removed' } },
          202,
        );
      }
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'My resources');
  expect(w.findAll('.cards .resource-card')).toHaveLength(1);
  forcedInventory.length = 0;
  await click(w, 'Remove');
  expect(forcedInventory).toEqual(['1']);
  expect(w.findAll('.cards .resource-card')).toHaveLength(0);
  await click(w, 'Resource market');
  expect(w.get('.resource-card-action').text()).toBe('Install');
  expect(w.get('.resource-card-action').element.disabled).toBe(false);
});

it.each([false, true])(
  'refreshes My resources before opening the market using only inventory and installations, login prefetch=%s',
  async (prefetch) => {
    const paths: string[] = [];
    const context = {
      mode: 'connect',
      protocol: 1,
      locale: 'en',
      catalogSession: { ownerId: desktopOwner.ownerId },
      fetch: async (path: string) => {
        paths.push(path);
        return json({
          identity: desktopOwner,
          items: [],
          total: 0,
          localInventory: availableInventory,
          localResources: [],
        });
      },
    } as const;
    const w = mountPanel();
    wrappers.push(w);
    w.element.setAttribute('tabs', 'host');
    if (prefetch) await AurigaTeamPanel.prefetchCatalog(context);
    w.element.context = context;
    w.element.showTab('mine');
    await flushPromises();
    paths.length = 0;
    await click(w, 'Refresh');
    expect(paths.sort()).toEqual([
      'catalog/installations',
      'catalog/local-inventory',
    ]);
  },
);

it('never uses the viewed market tag for an older install or an unlinked local copy', async () => {
  const f = desktopFixture();
  const pack = {
    ...f.pack,
    defaultVersionId: id(99),
    packageName: '@example/npm-original',
    market: {
      authorId: desktopOwner.ownerId,
      version: '2.0.0',
      description: 'New release',
      installationCount: 0,
      starCount: 0,
      tags: ['new-release-tag'],
    },
  };
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path.startsWith('catalog/packages?'))
        return json({ items: [pack], total: 1 });
      if (path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          localInventory: availableInventory,
          localResources: [
            {
              id: 'local-only',
              name: pack.packageName,
              kind: 'plugin',
              state: 'installed',
            },
          ],
          items: [{ ...f.row, state: 'applied' }],
        });
      if (path.endsWith('/versions/' + f.version.id)) return json({}, 404);
      if (path.endsWith('/versions/' + pack.defaultVersionId))
        return json({
          ...f.version,
          id: pack.defaultVersionId,
          version: '2.0.0',
        });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  expect(w.get('.resource-tags button').text()).toBe('new-release-tag');
  await click(w, 'My resources');
  expect(w.findAll('.resource-card')).toHaveLength(2);
  expect(w.find('.resource-tags').exists()).toBe(false);
});

it.each([true, false])(
  'recognizes a native plugin change on return to the panel with revision-only change=%s',
  async (revisionOnly) => {
    const f = desktopFixture();
    const name = '@example/npm-original';
    let now = Date.now();
    let revision = 1;
    let enabled = true;
    let hidden = false;
    const paths: string[] = [];
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
      hidden ? 'hidden' : 'visible',
    );
    try {
      const w = await render(
        'plugin',
        async (path, init) => {
          paths.push(path);
          const native = {
            inventoryRevision: revision,
            localInventory: availableInventory,
            localResources: [
              {
                id: 'plugin:' + name,
                name,
                kind: 'plugin',
                state: 'installed',
                version: '1.0.0',
                enabled,
              },
            ],
          };
          if (path === 'catalog/local-inventory') return json(native);
          if (path === 'catalog/installations')
            return json({ identity: desktopOwner, items: [], ...native });
          return f.fetch(path, init);
        },
        { catalogSession: { ownerId: desktopOwner.ownerId } },
      );
      expect(w.get('.resource-card-action').text()).toBe('Installed');
      paths.length = 0;
      now += 1500;
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      expect(paths).toEqual([]);
      if (revisionOnly) revision++;
      else enabled = false;
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      expect(
        paths.filter((path) => path === 'catalog/local-inventory'),
      ).toHaveLength(1);
      expect(
        paths.filter((path) => path === 'catalog/installations'),
      ).toHaveLength(1);
      expect(paths.some((path) => /^catalog\/packages\?/.test(path))).toBe(
        true,
      );
      expect(w.get('.resource-card-action').text()).toBe(
        revisionOnly ? 'Installed' : 'Installed · Disabled',
      );
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it('refreshes My resources independently after visiting the market and can return to the market', async () => {
  const f = desktopFixture();
  const paths: string[] = [];
  let marketDown = false;
  const w = await render(
    'plugin',
    async (path, init) => {
      paths.push(path);
      if (marketDown && path.startsWith('catalog/packages'))
        return json({ reason: 'platform_unreachable' }, 503);
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  expect(w.text()).toContain(f.pack.name);
  await click(w, 'My resources');
  paths.length = 0;
  marketDown = true;
  await click(w, 'Refresh');
  expect(paths.sort()).toEqual([
    'catalog/installations',
    'catalog/local-inventory',
    `catalog/packages/${f.pack.id}/versions/${f.version.id}`,
  ]);
  expect(w.text()).toContain(f.pack.name);
  marketDown = false;
  await click(w, 'Resource market');
  expect(w.find('.resource-card-action').exists()).toBe(true);
});

it('drops market follow-up when focus inventory resolves after switching to My resources', async () => {
  const f = desktopFixture();
  let now = Date.now();
  let focused = false;
  let finishInventory: ((response: Response) => void) | undefined;
  let marketReads = 0;
  let installationReads = 0;
  const inventory = {
    inventoryRevision: 1,
    localInventory: availableInventory,
    localResources: [],
  };
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    const w = await render(
      'plugin',
      async (path, init) => {
        if (path === 'catalog/local-inventory') {
          if (
            focused &&
            new Headers(init?.headers).has('x-auriga-inventory-refresh')
          )
            return new Promise<Response>((resolve) => {
              finishInventory = resolve;
            });
          return json(inventory);
        }
        if (path === 'catalog/installations') {
          if (focused) installationReads++;
          return json({ ...inventory, identity: desktopOwner, items: [f.row] });
        }
        if (focused && path.startsWith('catalog/packages?')) {
          marketReads++;
          return new Promise<Response>(() => {});
        }
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    now += 1500;
    focused = true;
    window.dispatchEvent(new Event('focus'));
    expect(finishInventory).toBeTypeOf('function');
    await click(w, 'My resources');
    inventory.inventoryRevision++;
    finishInventory!(json(inventory));
    await flushPromises();
    await click(w, 'Refresh');
    expect(marketReads).toBe(0);
    expect(installationReads).toBe(1);
    expect(w.text()).toContain(f.pack.name);
  } finally {
    vi.restoreAllMocks();
  }
});

it('skips the queued market follow-up after switching to My resources', async () => {
  const f = desktopFixture();
  let now = Date.now();
  let holdMarket = false;
  let finishMarket: (() => void) | undefined;
  let marketReads = 0;
  let installationReads = 0;
  let forcedScans = 0;
  const inventory = {
    inventoryRevision: 1,
    localInventory: availableInventory,
    localResources: [],
  };
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    const w = await render(
      'plugin',
      async (path, init) => {
        if (path === 'catalog/local-inventory') {
          if (
            holdMarket &&
            new Headers(init?.headers).has('x-auriga-inventory-refresh')
          )
            forcedScans++;
          return json(inventory);
        }
        if (path === 'catalog/installations') {
          if (holdMarket) installationReads++;
          return json({ ...inventory, identity: desktopOwner, items: [f.row] });
        }
        if (holdMarket && path.startsWith('catalog/packages?')) {
          marketReads++;
          return new Promise<Response>((resolve) => {
            if (marketReads === 1)
              finishMarket = () => void f.fetch(path, init).then(resolve);
          });
        }
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    holdMarket = true;
    await w.get('input[type="search"]').setValue('uncached');
    await flushSearch();
    expect(finishMarket).toBeTypeOf('function');
    now += 1500;
    inventory.inventoryRevision++;
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    expect(forcedScans).toBe(1);
    expect(marketReads).toBe(1);

    await click(w, 'My resources');
    finishMarket!();
    await flushPromises();
    expect(marketReads).toBe(1);
    await click(w, 'Refresh');
    expect(installationReads).toBe(1);
  } finally {
    vi.restoreAllMocks();
  }
});

it('keeps a profile plugin residue off My resources and falls back to Install on the market summary', async () => {
  const f = desktopFixture();
  Object.assign(f.pack, { packageName: '@example/npm-original' });
  const native = {
    localInventory: availableInventory,
    localResources: [],
    unknownPlugins: ['@example/npm-original'],
  };
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path === 'catalog/local-inventory') return json(native);
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [], ...native });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  expect(w.get('.resource-card-action').text()).toBe('Install');
  expect(w.get('.resource-card-action').element.disabled).toBe(false);
  await click(w, 'My resources');
  expect(w.find('.resource-card').exists()).toBe(false);
});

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

it('combines a card tag with market search without opening the detail', async () => {
  const f = desktopFixture();
  const tags = ['automation', 'automation', '', 'development'];
  const pack = {
    ...f.pack,
    market: {
      authorId: desktopOwner.ownerId,
      authorName: 'Example author 000123',
      authorDepartment: 'Network / Operations',
      version: '1.0.0',
      description: 'Example summary',
      installationCount: 0,
      starCount: 0,
      tags,
    },
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('catalog/packages?'))
      return json({ items: [pack], total: 1 });
    return f.fetch(path, init);
  });
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.find('.resource-card-status').exists()).toBe(false);
  expect(w.findAll('.resource-tags button').map((tag) => tag.text())).toEqual([
    'automation',
    'development',
  ]);
  expect(w.get('.resource-card').text()).not.toContain('Example author');
  expect(w.get('.resource-card').text()).not.toContain('Network');
  const search = w.get('.market-search input');
  search.element.value = 'example';
  await search.trigger('input');
  await click(w, 'automation');
  expect(w.find('.resource-detail').exists()).toBe(false);
  const listQuery = () =>
    new URLSearchParams(
      fetch.mock.calls
        .filter(([path]) => path.startsWith('catalog/packages?'))
        .at(-1)?.[0]
        .split('?')[1],
    );
  expect(Object.fromEntries(listQuery())).toMatchObject({
    kind: 'plugin',
    page: '1',
    search: 'example',
    tag: 'automation',
  });
  expect(
    w.get('.resource-tags button').element.getAttribute('aria-pressed'),
  ).toBe('true');
  await w.get('.resource-tag-clear').trigger('click');
  await flushPromises();
  expect(listQuery().has('tag')).toBe(false);
  expect(listQuery().get('search')).toBe('example');
});

async function openPortalMine(
  kind: 'plugin' | 'skill',
  fetch: NonNullable<PanelContext['fetch']>,
) {
  const w = mountPanel();
  wrappers.push(w);
  w.element.setAttribute('tabs', 'host');
  w.element.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    catalogSession: {
      ownerId: desktopOwner.ownerId,
      generation: 'c'.repeat(64),
      portal: true,
    },
    fetch,
  };
  w.element.showTab('mine');
  await flushPromises();
  if (kind === 'skill') await click(w, '技能');
  return w;
}

it.each(['skill', 'plugin'] as const)(
  'keeps a portal Mine search open until the installed %s title arrives',
  async (kind) => {
    const f = fixture(kind, { identity: desktopOwner });
    f.row.state = 'applied';
    const path = 'catalog/packages/' + f.pack.id;
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn(async (url: string, init?: RequestInit) =>
      url === path ? delayed : f.fetch(url, init),
    );
    const w = await openPortalMine(kind, fetch);
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => url === path)).toBe(true),
    );
    const search = w.get('input[type="search"]');
    await search.setValue('核对资料');
    expect(w.text()).not.toContain('没有符合条件的资源');
    expect(w.get('.market-count').text()).toBe('正在读取资源…');
    await search.setValue('');
    expect(w.findAll('.resource-card')).toHaveLength(1);
    expect(w.get('.market-count').text()).toBe('共 1 个资源');
    await search.setValue('核对资料');
    release(
      json({
        ...f.pack,
        market: {
          displayName: { en: 'Local entry', 'zh-CN': '核对资料' },
          version: f.version.version,
        },
      }),
    );
    await vi.waitFor(() =>
      expect(w.get('.resource-card h3').text()).toBe('核对资料'),
    );
    expect(w.get('.market-count').text()).toBe('共 1 个资源');
    expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
  },
);

async function delayedPrivateMine() {
  const f = fixture('skill', { identity: desktopOwner });
  const path = 'catalog/packages/' + f.pack.id + '/versions/' + f.version.id;
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const inventory = {
    localInventory: availableInventory,
    localResources: [
      {
        id: 'skill:note',
        name: 'note',
        kind: 'skill',
        state: 'installed',
        provider: 'private',
      },
    ],
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === path) return delayed;
    if (url === 'catalog/private-skills')
      return json({ revision: 'one', source: '本机草稿' });
    if (url === 'catalog/local-inventory') return json(inventory);
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [{ ...f.row, state: 'applied' }],
        sharedAvailable: true,
        ...inventory,
      });
    return f.fetch(url, init);
  });
  const w = await openPortalMine('skill', fetch);
  await vi.waitFor(() =>
    expect(fetch.mock.calls.some(([url]) => url === path)).toBe(true),
  );
  expect(w.findAll('.resource-card')).toHaveLength(2);
  return { w, release, version: f.version };
}

it('settles local-only portal Mine search without waiting for unrelated shared titles', async () => {
  const { w, release } = await delayedPrivateMine();
  await w.get('[data-menu="status"] > button').trigger('click');
  await w
    .findAll('[role="option"]')
    .find((x) => x.text() === '本地自建')!
    .trigger('click');
  expect(w.findAll('.resource-card')).toHaveLength(1);
  await w.get('input[type="search"]').setValue('未找到的名字');
  expect(w.get('.market-count').text()).toBe('共 0 个资源');
  expect(w.text()).toContain('没有符合条件的资源');
  release(json({}, 503));
  await flushPromises();
});

it.each(['success', 'unavailable'] as const)(
  'preserves a private editor while a portal Mine search settles with %s',
  async (outcome) => {
    const { w, release, version } = await delayedPrivateMine();
    await click(w, '编辑');
    const selector = '.resource-private-editor textarea';
    const draft = w.get(selector);
    draft.element.focus();
    await draft.setValue('临时编辑草稿');
    draft.element.setSelectionRange(2, 4);
    release(outcome === 'success' ? json(version) : json({}, 503));
    await flushPromises();
    expect(w.get(selector).element).toBe(draft.element);
    expect(w.element.shadowRoot!.activeElement).toBe(draft.element);
    expect(draft.element.value).toBe('临时编辑草稿');
    expect([draft.element.selectionStart, draft.element.selectionEnd]).toEqual([
      2, 4,
    ]);
    await click(w, '取消');
    expect(w.find(selector).exists()).toBe(false);
  },
);

it('settles a portal Mine search after an unavailable installed version', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'applied';
  const path = 'catalog/packages/' + f.pack.id + '/versions/' + f.version.id;
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    url === path ? delayed : f.fetch(url, init),
  );
  const w = await openPortalMine('skill', fetch);
  await vi.waitFor(() =>
    expect(fetch.mock.calls.some(([url]) => url === path)).toBe(true),
  );
  await w.get('input[type="search"]').setValue('找不到的技能');
  expect(w.get('.market-count').text()).toBe('正在读取资源…');
  expect(w.text()).not.toContain('没有符合条件的资源');
  release(json({}, 503));
  await vi.waitFor(() => expect(w.text()).toContain('没有符合条件的资源'));
  expect(w.get('.market-count').text()).toBe('共 0 个资源');
  await w.get('input[type="search"]').setValue('');
  expect(w.findAll('.resource-card')).toHaveLength(1);
  expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
});

it.each(['skill', 'plugin'] as const)(
  'opens portal Mine directly with the installed %s title, search and details',
  async (kind) => {
    const f = fixture(kind, { identity: desktopOwner });
    f.row.state = 'applied';
    const title = '已安装的中文标题';
    const path = 'catalog/packages/' + f.pack.id;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === path + '/star') {
        const { starred } = JSON.parse(String(init?.body));
        return json({ starred, starCount: starred ? 1 : 0 });
      }
      if (url === path)
        return json({
          ...f.pack,
          market: {
            displayName: { en: 'Local title', 'zh-CN': title },
            version: f.version.version,
            description: 'Market summary',
            tags: [],
            starCount: 0,
            installationCount: 1,
          },
        });
      return f.fetch(url, init);
    });
    const w = await openPortalMine(kind, fetch);
    await vi.waitFor(() =>
      expect(w.get('.resource-card h3').text()).toBe(title),
    );
    expect(w.text()).toContain('Signed capability');
    const search = w.get('input[type="search"]');
    search.element.value = '中文标题';
    await search.trigger('input');
    expect(w.findAll('.resource-card')).toHaveLength(1);
    const reads = fetch.mock.calls.filter(([url]) => url === path);
    expect(reads).toHaveLength(1);
    const headers = new Headers(reads[0]![1]?.headers);
    expect(headers.get('x-auriga-catalog-owner')).toBe(desktopOwner.ownerId);
    expect(headers.get('x-auriga-catalog-generation')).toBe('c'.repeat(64));
    await click(w, '详情');
    await vi.waitFor(() => expect(w.get('h2').text()).toBe(title));
    expect(
      fetch.mock.calls.some(([url]) => url.startsWith('catalog/packages?')),
    ).toBe(false);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
      false,
    );
    await click(w, '点赞');
    await vi.waitFor(() =>
      expect(w.get('.resource-star').element.getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    await click(w, '取消点赞');
    await vi.waitFor(() =>
      expect(w.get('.resource-star').element.getAttribute('aria-pressed')).toBe(
        'false',
      ),
    );
    expect(
      fetch.mock.calls.filter(([url]) => url === path + '/star'),
    ).toHaveLength(2);
  },
);

it.each([
  'id',
  'tenant',
  'kind',
  'denied',
  'not found',
  'requestable',
  'wrong version',
  'plan',
] as const)(
  'drops old portal Mine details on %s while keeping the local controls',
  async (scenario) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = 'applied';
    const path = 'catalog/packages/' + f.pack.id;
    let changed = false;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === path) {
        if (changed && scenario === 'denied') return json({}, 403);
        if (changed && scenario === 'not found') return json({}, 404);
        return json({
          ...f.pack,
          ...(changed && scenario === 'id' && { id: id(34) }),
          ...(changed && scenario === 'tenant' && { tenantId: id(53) }),
          ...(changed && scenario === 'kind' && { kind: 'plugin' }),
          ...(changed &&
            scenario === 'requestable' && {
              installAccess: { state: 'requestable' },
            }),
          ...(changed &&
            scenario === 'plan' && { desktopPlan: { status: 'ready' } }),
          market: {
            displayName: { 'zh-CN': '版面名称', en: 'Title' },
            version: '1.0.0',
          },
        });
      }
      if (
        changed &&
        scenario === 'wrong version' &&
        url.endsWith('/versions/' + f.version.id)
      )
        return json({ ...f.version, packageId: id(92) });
      return f.fetch(url, init);
    });
    const w = await openPortalMine('skill', fetch);
    await vi.waitFor(() =>
      expect(w.get('.resource-card h3').text()).toBe('版面名称'),
    );
    changed = true;
    await click(w, '刷新');
    await flushPromises();
    expect(w.get('.resource-card h3').text()).toBe(f.pack.name);
    expect(w.find('.resource-card-detail-btn').exists()).toBe(false);
    expect(w.get('.resource-card-actions').text()).toContain('停用');
    expect(w.get('.resource-card-actions').text()).toContain('卸载');
    expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(
      scenario === 'wrong version' ? 1 : 2,
    );
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
      false,
    );
  },
);

it('ignores a late portal Mine read after refresh and never matches private names', async () => {
  const f = fixture('skill');
  const path = 'catalog/packages/' + f.pack.id;
  let replaced = false;
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: replaced ? [] : [{ ...f.row, state: 'applied' }],
        localInventory: availableInventory,
        localResources: [
          {
            id: 'skill:private',
            name: f.pack.name,
            kind: 'skill',
            state: 'installed',
            provider: 'private',
          },
        ],
      });
    if (url === path) return delayed;
    return f.fetch(url, init);
  });
  const w = await openPortalMine('skill', fetch);
  await vi.waitFor(() =>
    expect(fetch.mock.calls.some(([url]) => url === path)).toBe(true),
  );
  expect(w.findAll('.resource-card')).toHaveLength(2);
  expect(w.text()).toContain('卸载');
  replaced = true;
  await click(w, '刷新');
  release(
    json({
      ...f.pack,
      market: { displayName: { 'zh-CN': '旧标题', en: 'Old title' } },
    }),
  );
  await flushPromises();
  expect(w.findAll('.resource-card')).toHaveLength(1);
  expect(w.get('.resource-card-actions').text()).toContain('编辑');
  expect(w.get('.resource-card-actions').text()).not.toContain('详情');
  expect(w.text()).not.toContain('旧标题');
  expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
});

it('shows portal Mine updates only for a matching native plugin offer', async () => {
  const { pack, previous, row } = pluginUpgradeFixture();
  let offered = true;
  const fetch = vi.fn(async (url: string) => {
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [row],
        localInventory: availableInventory,
      });
    if (url.endsWith('/versions/' + previous.id)) return json(previous);
    if (url === 'catalog/packages/' + pack.id)
      return json({ ...pack, upgradeAvailable: offered });
    return json({}, 404);
  });
  const w = await openPortalMine('plugin', fetch);
  await vi.waitFor(() =>
    expect(w.get('.resource-card-actions').text()).toContain('更新'),
  );
  expect(w.get('.resource-card').text()).toContain('1.0.0');
  offered = false;
  await click(w, '刷新');
  await vi.waitFor(() =>
    expect(w.get('.resource-card-actions').text()).toContain('详情'),
  );
  expect(w.get('.resource-card-actions').text()).not.toContain('更新');
  expect(
    fetch.mock.calls.some(([url]) => url.startsWith('catalog/packages?')),
  ).toBe(false);
});

it('does not lend portal Mine display or actions to a private skill of the same name', async () => {
  const f = fixture('skill');
  const w = await openPortalMine('skill', async (url, init) => {
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [{ ...f.row, state: 'applied' }],
        localInventory: availableInventory,
        localResources: [
          {
            id: 'skill:mine',
            name: f.pack.name,
            kind: 'skill',
            state: 'installed',
            provider: 'private',
          },
        ],
      });
    if (url === 'catalog/packages/' + f.pack.id)
      return json({
        ...f.pack,
        market: { displayName: { 'zh-CN': '平台技能', en: 'Shared' } },
      });
    return f.fetch(url, init);
  });
  await vi.waitFor(() => expect(w.text()).toContain('平台技能'));
  expect(
    w
      .findAll('.resource-card h3')
      .map((n) => n.text())
      .sort(),
  ).toEqual([f.pack.name, '平台技能'].sort());
  const privateCard = w
    .findAll('.resource-card')
    .find((c) => c.text().includes('编辑'))!;
  expect(privateCard.text()).not.toContain('详情');
  expect(
    w
      .findAll('.resource-card-actions')
      .filter((c) => c.text().includes('详情')),
  ).toHaveLength(1);
});

it.each(['detail', 'list', 'absent'] as const)(
  'refreshes portal Mine %s with the new default and never submits the old release',
  async (where) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = 'applied';
    let release = 2;
    const path = 'catalog/packages/' + f.pack.id;
    const writes: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === path)
        return json({
          ...f.pack,
          defaultVersionId: id(70 + release),
          market: {
            displayName: {
              'zh-CN': '发布版本' + release,
              en: 'Release ' + release,
            },
            version: release + '.0.0',
            description: 'Current',
            starCount: 0,
            starred: false,
          },
        });
      if (url.startsWith(path + '/versions?')) {
        const entry = (value: number) => ({
          ...f.version,
          id: id(70 + value),
          version: value + '.0.0',
          manifest: { ...f.version.manifest, version: value + '.0.0' },
        });
        const includeNew = release === 3 && where !== 'absent';
        return json({
          items: [...(includeNew ? [entry(3)] : []), entry(2), f.version],
        });
      }
      if (url === 'catalog/actions')
        writes.push(JSON.parse(String(init?.body)).versionId);
      return f.fetch(url, init);
    });
    const w = await openPortalMine('skill', fetch);
    await click(w, '详情');
    await vi.waitFor(() => expect(w.get('h2').text()).toBe('发布版本2'));
    if (where !== 'detail')
      await w.get('.resource-detail-back').trigger('click');
    release = 3;
    await click(w, '刷新');
    if (where !== 'detail') {
      await vi.waitFor(() =>
        expect(w.get('.resource-card h3').text()).toBe('发布版本3'),
      );
      await click(w, '详情');
    }
    await vi.waitFor(() => expect(w.get('h2').text()).toBe('发布版本3'));
    if (where === 'absent') {
      expect(w.find('.resource-detail-action').exists()).toBe(false);
      expect(writes).toHaveLength(0);
    } else {
      expect(w.get('.resource-detail-action').text()).toBe('更新');
      await w.get('.resource-detail-action').trigger('click');
      await vi.waitFor(() => expect(writes).toEqual([id(73)]));
    }
    expect(
      fetch.mock.calls.filter(([p]) => p.startsWith(path + '/versions?')),
    ).toHaveLength(2);
  },
);

it.each([
  ['inventory', 'denied'],
  ['inventory', 'updated'],
  ['package', 'denied'],
  ['package', 'updated'],
  ['versions', 'updated'],
  ['reconnect', 'denied'],
] as const)(
  'prevents portal Mine reentry while refreshing %s with access %s',
  async (stage, result) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = 'applied';
    const path = 'catalog/packages/' + f.pack.id;
    const writes: string[] = [];
    let refreshing = false;
    let waiting = false;
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const release = (n: number) => ({
      ...f.version,
      id: id(70 + n),
      version: n + '.0.0',
      manifest: { ...f.version.manifest, version: n + '.0.0' },
    });
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const versions = url.startsWith(path + '/versions?');
      if (
        refreshing &&
        ((stage === 'inventory' && url === 'catalog/installations') ||
          ((stage === 'package' || stage === 'reconnect') && url === path) ||
          (stage === 'versions' && versions))
      ) {
        waiting = true;
        await gate;
      }
      if (url === path) {
        if (refreshing && result === 'denied') return json({}, 403);
        const n = refreshing ? 3 : 2;
        return json({
          ...f.pack,
          defaultVersionId: id(70 + n),
          market: {
            displayName: { 'zh-CN': '默认版本' + n },
            version: n + '.0.0',
            starCount: 0,
            starred: false,
          },
        });
      }
      if (versions) return json({ items: [release(3), release(2), f.version] });
      if (url === 'catalog/actions')
        writes.push(JSON.parse(String(init?.body)).versionId);
      return f.fetch(url, init);
    });
    const w = await openPortalMine('skill', fetch);
    await click(w, '详情');
    await vi.waitFor(() => expect(w.get('h2').text()).toBe('默认版本2'));
    expect(w.get('.resource-detail-action').text()).toBe('更新');
    refreshing = true;
    await click(w, '刷新');
    await vi.waitFor(() => expect(waiting).toBe(true));
    if (stage === 'reconnect') {
      w.element.remove();
      document.body.append(w.element);
    } else {
      await w.get('.resource-detail-back').trigger('click');
      const detail = w.find('.resource-card-detail-btn');
      if (detail.exists()) (detail.element as HTMLButtonElement).click();
    }
    await flushPromises();
    const reopened = w.find('.resource-detail-back').exists();
    resume();
    await flushPromises();
    expect(reopened).toBe(false);
    await vi.waitFor(() =>
      expect(w.get('.resource-refresh').element.disabled).toBe(false),
    );
    expect(w.text()).not.toContain('默认版本2');
    expect(w.find('.resource-star').exists()).toBe(false);
    expect(w.find('.resource-detail-action').exists()).toBe(false);
    expect(writes).toHaveLength(0);
    if (result === 'denied') {
      expect(w.find('.resource-card-detail-btn').exists()).toBe(false);
      expect(w.get('.resource-card-actions').text()).toContain('卸载');
    } else {
      await vi.waitFor(() =>
        expect(w.get('.resource-card h3').text()).toBe('默认版本3'),
      );
      await click(w, '详情');
      await vi.waitFor(() => expect(w.get('h2').text()).toBe('默认版本3'));
      await w.get('.resource-detail-action').trigger('click');
      await vi.waitFor(() => expect(writes).toEqual([id(73)]));
    }
  },
);

it('does not read a disposed portal Mine detail after inventory settles', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'applied';
  const path = 'catalog/packages/' + f.pack.id;
  let waiting = false;
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (waiting && url === 'catalog/installations') await gate;
    if (url === path) return json(f.pack);
    // Opening an empty market must not request the installed version.
    if (url.startsWith('catalog/packages?'))
      return json({ items: [], total: 0 });
    return f.fetch(url, init);
  });
  const w = await openPortalMine('skill', fetch);
  await click(w, '详情');
  await vi.waitFor(() =>
    expect(w.find('.resource-detail-back').exists()).toBe(true),
  );
  const reads = () =>
    fetch.mock.calls.filter(
      ([u]) =>
        u === path || u.split('?')[0] === path + '/versions/' + f.version.id,
    ).length;
  expect(reads()).toBe(2);
  waiting = true;
  const start = fetch.mock.calls.length;
  await click(w, '刷新');
  await vi.waitFor(() =>
    expect(
      fetch.mock.calls
        .slice(start)
        .some(([u]) => u === 'catalog/installations'),
    ).toBe(true),
  );
  w.element.showTab('market');
  resume();
  await flushPromises();
  expect(reads()).toBe(2);
});

it('retires the old portal Mine detail after a denied refresh, even after liking', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'applied';
  const path = 'catalog/packages/' + f.pack.id;
  let deny = false;
  let release!: (response: Response) => void;
  const denied = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === path + '/star') return json({ starred: true, starCount: 1 });
    if (url === path)
      return deny
        ? denied
        : json({
            ...f.pack,
            market: {
              displayName: { 'zh-CN': '可以访问' },
              version: f.version.version,
              starred: false,
              starCount: 0,
            },
          });
    return f.fetch(url, init);
  });
  const w = await openPortalMine('skill', fetch);
  await click(w, '详情');
  await click(w, '点赞');
  expect(w.get('.resource-star').element.getAttribute('aria-pressed')).toBe(
    'true',
  );
  deny = true;
  await click(w, '刷新');
  await vi.waitFor(() =>
    expect(fetch.mock.calls.filter(([p]) => p === path)).toHaveLength(2),
  );
  expect(w.get('.resource-star').element.disabled).toBe(true);
  release(json({}, 403));
  await vi.waitFor(() => expect(w.find('.resource-star').exists()).toBe(false));
  expect(w.find('.resource-card-detail-btn').exists()).toBe(false);
  expect(w.text()).not.toContain('可以访问');
  expect(w.get('.resource-card-actions').text()).toContain('卸载');
});

it.each([false, true])(
  'fences portal Mine likes through view replacement, new scope=%s',
  async (changeScope) => {
    const f = fixture('plugin', { identity: desktopOwner });
    f.row.state = 'applied';
    const path = 'catalog/packages/' + f.pack.id;
    let finish!: () => void;
    const result = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let starred = false;
    const toggles: boolean[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const newMember =
        new Headers(init?.headers).get('x-auriga-catalog-generation') ===
        'e'.repeat(64);
      if (url === path + '/star') {
        const body = JSON.parse(String(init?.body));
        toggles.push(body.starred);
        await result;
        starred = body.starred;
        return json({ starred, starCount: starred ? 1 : 0 });
      }
      if (url === path) {
        const liked = !newMember && starred;
        return json({
          ...f.pack,
          market: {
            displayName: { 'zh-CN': '点赞示例' },
            version: f.version.version,
            starred: liked,
            starCount: liked ? 1 : 0,
          },
        });
      }
      return f.fetch(url, init);
    });
    const w = await openPortalMine('plugin', fetch);
    await click(w, '详情');
    await click(w, '点赞');
    await vi.waitFor(() => expect(toggles).toEqual([true]));
    if (changeScope) {
      const ctx = w.element.context!;
      w.element.context = {
        ...ctx,
        catalogSession: { ...ctx.catalogSession!, generation: 'e'.repeat(64) },
      };
      w.element.showTab('mine');
    } else {
      await click(w, '技能');
      await click(w, '插件');
      expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
    }
    finish();
    await vi.waitFor(() =>
      expect(w.find('.resource-card-detail-btn').exists()).toBe(true),
    );
    await click(w, '详情');
    const button = w.get('.resource-star');
    expect(button.element.getAttribute('aria-pressed')).toBe(
      String(!changeScope),
    );
    expect(button.text()).toBe(changeScope ? '0' : '1');
    if (!changeScope) {
      await click(w, '取消点赞');
      expect(toggles).toEqual([true, false]);
    }
  },
);

it('applies portal Mine metadata arriving behind another open detail', async () => {
  const f = fixture('plugin');
  const g = pluginUpgradeFixture();
  f.row.state = 'applied';
  const second = {
    ...g.pack,
    id: id(41),
    name: 'another',
    market: { ...g.pack.market, displayName: { 'zh-CN': '另一项' } },
  };
  const row = {
    ...g.row,
    resource: {
      ...g.row.resource,
      identity: { ...g.row.resource.identity, packageId: second.id },
      envelope: { statement: { name: second.name } },
    },
  };
  const path = 'catalog/packages/' + second.id;
  let include = false;
  let release!: (response: Response) => void;
  const later = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: include ? [f.row, row] : [f.row],
        localInventory: availableInventory,
      });
    if (url === 'catalog/packages/' + f.pack.id) return json(f.pack);
    if (url === path + '/versions/' + g.previous.id)
      return json({ ...g.previous, packageId: second.id });
    if (url === path) return later;
    return f.fetch(url, init);
  });
  const w = await openPortalMine('plugin', fetch);
  include = true;
  AurigaTeamPanel.resumeCatalog(w.element.context!.catalogSession!);
  await vi.waitFor(() =>
    expect(fetch.mock.calls.some(([url]) => url === path)).toBe(true),
  );
  await click(w, '详情');
  release(json(second));
  await flushPromises();
  expect(w.get('h2').text()).toBe(f.pack.name);
  await w.get('.resource-detail-back').trigger('click');
  const card = w
    .findAll('.resource-card')
    .find((c) => c.text().includes('另一项'))!;
  expect(card.text()).toContain('详情');
  expect(card.text()).toContain('更新');
  expect(fetch.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
});

it('submits only the refreshed portal Mine plugin update, including the installation revision', async () => {
  const { pack, previous, row, version } = pluginUpgradeFixture();
  let offered = true;
  const writes: unknown[] = [];
  const path = 'catalog/packages/' + pack.id;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [row],
        localInventory: availableInventory,
      });
    if (url === path + '/versions/' + previous.id) return json(previous);
    const target = { ...version, upgradeAvailable: offered };
    if (url.startsWith(path + '/versions?'))
      return json({ items: [target, previous] });
    if (url === path)
      return json({
        ...pack,
        upgradeAvailable: offered,
        market: {
          ...pack.market,
          displayName: { en: 'Updated plugin', 'zh-CN': '更新插件' },
        },
      });
    if (url === 'catalog/actions') {
      writes.push(JSON.parse(String(init?.body)));
      return json({ accepted: true, installation: row }, 202);
    }
    return json({}, 404);
  });
  const w = await openPortalMine('plugin', fetch);
  await click(w, '详情');
  await vi.waitFor(() =>
    expect(w.get('.resource-detail-action').text()).toBe('更新'),
  );
  offered = false;
  await click(w, '刷新');
  await vi.waitFor(() => expect(w.get('h2').text()).toBe('更新插件'));
  expect(w.find('.resource-detail-action').exists()).toBe(false);
  expect(writes).toHaveLength(0);
  offered = true;
  await click(w, '刷新');
  w.element.context = { ...w.element.context!, locale: 'en' };
  await vi.waitFor(() => expect(w.get('h2').text()).toBe('Updated plugin'));
  expect(w.get('.resource-detail-action').text()).toBe('Update');
  await w.get('.resource-detail-action').trigger('click');
  await vi.waitFor(() =>
    expect(writes).toEqual([
      expect.objectContaining({
        packageId: pack.id,
        versionId: pack.defaultVersionId,
        revision: row.installationRevision,
        action: 'install',
        upgrade: true,
      }),
    ]),
  );
});

it('discards a late portal Mine versions page after a newer refresh and reopen', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'applied';
  let release!: (response: Response) => void;
  const late = new Promise<Response>((resolve) => {
    release = resolve;
  });
  let old = true;
  const path = 'catalog/packages/' + f.pack.id;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === path)
      return json({
        ...f.pack,
        name: 'same',
        market: {
          displayName: { 'zh-CN': old ? '旧页面' : '新页面' },
          version: '1.0.0',
        },
      });
    if (old && url.startsWith(path + '/versions?')) return late;
    return f.fetch(url, init);
  });
  const w = await openPortalMine('skill', fetch);
  await click(w, '详情');
  await vi.waitFor(() =>
    expect(
      fetch.mock.calls.some(([u]) => u.startsWith(path + '/versions?')),
    ).toBe(true),
  );
  old = false;
  await click(w, '刷新');
  await vi.waitFor(() =>
    expect(w.get('.resource-card h3').text()).toBe('新页面'),
  );
  await click(w, '详情');
  release(json({ items: [{ ...f.version, id: id(80), version: '8.0.0' }] }));
  await flushPromises();
  expect(w.get('h2').text()).toBe('新页面');
  await w.get('.resource-detail-back').trigger('click');
  await click(w, '详情');
  expect(w.text()).not.toContain('8.0.0');
  expect(
    fetch.mock.calls.filter(([u]) => u.startsWith(path + '/versions?')),
  ).toHaveLength(3);
});

it('refreshes access to the installed version tags without reading the market', async () => {
  const f = desktopFixture();
  let denied = false;
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/installations')
      return json({
        identity: desktopOwner,
        sharedAvailable: true,
        items: [{ ...f.row, state: 'applied' }],
        localInventory: availableInventory,
        localResources: [
          {
            id: 'local-plugin',
            kind: 'plugin',
            name: 'Local only',
            state: 'installed',
          },
        ],
      });
    if (path.split('?')[0]!.endsWith('/versions/' + f.version.id))
      return denied
        ? json({}, 404)
        : json({
            ...f.version,
            manifest: {
              ...f.version.manifest,
              plugin: {
                packageName: '@example/npm-original',
                tags: ['networking'],
              },
            },
          });
    return f.fetch(path, init);
  });
  const w = mountPanel();
  wrappers.push(w);
  w.element.setAttribute('tabs', 'host');
  w.element.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: { ownerId: desktopOwner.ownerId },
    fetch,
  };
  w.element.showTab('mine');
  await vi.waitFor(() =>
    expect(w.get('.resource-tags button').text()).toBe('networking'),
  );
  expect(w.findAll('.resource-card')).toHaveLength(2);
  await click(w, 'networking');
  expect(w.findAll('.resource-card')).toHaveLength(1);
  expect(w.get('.resource-card h3').text()).toBe(f.pack.name);
  await w.get('.resource-tag-clear').trigger('click');
  const search = w.get('input[type="search"]');
  search.element.value = 'network';
  await search.trigger('input');
  expect(w.findAll('.resource-card')).toHaveLength(1);
  expect(w.get('.resource-card h3').text()).toBe(f.pack.name);
  denied = true;
  await click(w, 'Refresh');
  await vi.waitFor(() => expect(w.findAll('.resource-card')).toHaveLength(0));
  const paths = fetch.mock.calls.map(([path]) => path);
  expect(
    paths.filter((path) =>
      path.split('?')[0]!.endsWith('/versions/' + f.version.id),
    ),
  ).toHaveLength(2);
  expect(paths.some((path) => path.startsWith('catalog/packages?'))).toBe(
    false,
  );
});

it.each([false, true])(
  'reads the visible pending version of a disabled market card (desktop=%s)',
  async (desktop) => {
    const f = desktopFixture();
    const latest = {
      ...f.version,
      id: id(12),
      version: '1.1.0',
      state: 'pending_review',
      manifest: {
        ...f.version.manifest,
        plugin: { packageName: '@example/npm-original', tags: ['draft-tag'] },
      },
    };
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('catalog/packages?'))
        return json({
          items: [
            {
              ...f.pack,
              enabled: false,
              defaultVersionId: f.version.id,
              latestVersion: { ...latest, versionId: latest.id },
            },
          ],
          total: 1,
        });
      if (path.endsWith('/versions/' + latest.id)) return json(latest);
      return f.fetch(path, init);
    });
    const panel = await render(
      'plugin',
      fetch,
      desktop ? { catalogSession: { ownerId: desktopOwner.ownerId } } : {},
    );
    await vi.waitFor(() =>
      expect(panel.get('.resource-tags button').text()).toBe('draft-tag'),
    );
    expect(panel.get('.resource-card-version').text()).toBe('1.1.0');
    expect(panel.get('.resource-card-status').text()).toBe('pending review');
    expect(
      fetch.mock.calls.some(([path]) =>
        path.endsWith('/versions/' + f.version.id),
      ),
    ).toBe(false);
  },
);

it.each([
  ['plugin', 'en'],
  ['skill', 'en'],
  ['plugin', 'zh-CN'],
  ['skill', 'zh-CN'],
] as const)(
  'filters %s by a tag on another page and displays localized usage (%s)',
  async (kind, locale) => {
    const f = fixture(kind);
    const tagOptions = {
      en: ['Current', 'Another page'],
      'zh-CN': ['当前', '另一页'],
    };
    const first = {
      ...f.pack,
      localizedTags: { en: ['Current'], 'zh-CN': ['当前'] },
    };
    const other = {
      ...first,
      localizedTags: { en: ['Another page'], 'zh-CN': ['另一页'] },
    };
    const usage = {
      en: 'Open the panel.\nRun the example.',
      'zh-CN': '打开面板。\n运行示例。',
    };
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('catalog/packages?')) {
        const params = new URLSearchParams(path.split('?')[1]);
        const tag = params.get('tag');
        return json({
          items: [tag ? other : first],
          tagOptions,
          total: tag ? 1 : 13,
        });
      }
      if (path.includes('/versions?'))
        return json({
          items: [{ ...f.version, manifest: { ...f.version.manifest, usage } }],
        });
      return f.fetch(path, init);
    });
    const w = await render(kind, fetch, { locale });
    const [currentTag, otherTag] = tagOptions[locale];
    expect(w.get('.resource-tags button').text()).toBe(currentTag);
    const trigger = '[data-menu="tag"] > button';
    await w.get(trigger).trigger('click');
    const option = w
      .findAll('[data-menu="tag"] [role="option"]')
      .find((row) => row.text() === otherTag);
    expect(option).toBeDefined();
    await option!.trigger('click');
    await flushPromises();
    expect(
      fetch.mock.calls.some(([path]) => {
        const params = new URLSearchParams(path.split('?')[1]);
        return (
          params.get('tag') === otherTag && params.get('tagLocale') === locale
        );
      }),
    ).toBe(true);
    expect(w.get('.resource-tags button').text()).toBe(otherTag);
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    expect(w.get('.resource-detail-usage').text()).toContain(
      locale === 'en' ? 'Usage instructions' : '使用说明',
    );
    expect(w.get('.resource-usage-text').element.textContent).toBe(
      usage[locale],
    );
  },
);

it('filters by installation status beside sort without changing the market query or count', async () => {
  const f = desktopFixture();
  const other = {
    ...f.pack,
    id: id(88),
    name: 'Available plugin',
    defaultVersionId: null,
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('catalog/packages?'))
      return json({ items: [f.pack, other], total: 2 });
    if (path === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [{ ...f.row, state: 'applied' }],
      });
    return f.fetch(path, init);
  });
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(
    w
      .findAll(
        '.market-toolbar-tools .market-dropdown-trigger, .market-summary .market-dropdown-trigger, .market-summary > .resource-refresh',
      )
      .map((node) => node.element?.getAttribute('aria-label')),
  ).toEqual([
    'Resource kind: Plugins',
    'Tags',
    'Installation status',
    'Sort',
    'Refresh',
  ]);
  expect(w.find('select[aria-label="Status filter"]').exists()).toBe(false);
  const status = '[data-menu="status"] > button';
  const sort = '[data-menu="sort"] > button';
  const chose = async (name: string) => {
    const option = w
      .findAll('[role="option"]')
      .find((node) => node.text() === name);
    expect(option).toBeDefined();
    await option!.trigger('click');
    await flushPromises();
  };
  const packageReads = () =>
    fetch.mock.calls
      .map(([path]) => path)
      .filter((path) => path.startsWith('catalog/packages?'));
  const reads = packageReads();
  expect(w.get(status).text()).toBe('Installation status');
  expect(w.findAll('.resource-card')).toHaveLength(2);
  await w.get(status).trigger('click');
  expect(w.findAll('[role="option"]').map((node) => node.text())).toEqual([
    'Installation status',
    'Installed',
    'Upgradable',
    'Failed',
  ]);
  await chose('Installed');
  expect(w.get(status).text()).toBe('Installed');
  expect(w.get(status).element.getAttribute('aria-label')).toBe(
    'Installation status: Installed',
  );
  expect(w.get('.market-count').text()).toBe('1 on this page');
  expect(
    w
      .findAll('.resource-card')
      .map((node) => node.element?.getAttribute('data-package-id')),
  ).toEqual([f.pack.id]);
  expect(packageReads()).toEqual(reads);
  await w.get(status).trigger('click');
  await w.get(sort).trigger('click');
  expect(w.findAll('[role="listbox"]')).toHaveLength(1);
  expect(w.get('[role="listbox"]').element.getAttribute('aria-label')).toBe(
    'Sort',
  );
  await chose('Most installed');
  expect(packageReads().at(-1)).toContain('sort=installationCount');
  expect(w.get(status).text()).toBe('Installed');
  await w.get(status).trigger('click');
  await chose('Installation status');
  expect(w.get(status).text()).toBe('Installation status');
  expect(w.findAll('.resource-card')).toHaveLength(2);
});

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
    if (path === 'catalog/packages/' + projected.id + '/star') {
      projected.market.starred = true;
      projected.market.starCount = 3;
      return json({ starred: true, starCount: 3 });
    }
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
  expect(w.get('.resource-card').text()).not.toContain('Not provided');
  expect(w.get('.resource-card').text()).not.toContain('Published');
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
  expect(paths.some((path) => path.includes('limit=48'))).toBe(true);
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

it('renders only the requested 48 of 500 packages before native inventory resolves', async () => {
  const f = desktopFixture();
  const catalog = Array.from({ length: 500 }, (_, i) => ({
    ...f.pack,
    id: id(100 + i),
    name: `Resource ${i}`,
    kind: i % 2 ? 'skill' : 'plugin',
    market: { version: '1.0.0', tags: [], description: 'Summary' },
  }));
  let release!: (value: Response) => void;
  const inventory = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const pages: number[] = [];
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/installations') return inventory;
    if (!path.startsWith('catalog/packages?'))
      throw new Error('Unexpected request ' + path);
    const params = new URLSearchParams(path.split('?')[1]);
    const page = Number(params.get('page'));
    const size = Number(params.get('limit'));
    expect(size).toBe(48);
    expect(new Headers(init?.headers).get('x-auriga-catalog-view')).toBe(
      'summary',
    );
    pages.push(page);
    const items = params.has('kind')
      ? catalog.filter((pack) => pack.kind === params.get('kind'))
      : catalog;
    return json({
      items: items.slice((page - 1) * size, page * size),
      total: items.length,
    });
  });
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: { ownerId: desktopOwner.ownerId },
    fetch,
  });
  wrappers.push(w);
  await flushPromises();
  expect(w.findAll('article.resource-card')).toHaveLength(48);
  expect(w.get('.resource-card-action').text()).toBe('Install');
  expect(w.find('.resource-read-notice').exists()).toBe(false);
  expect(pages).toEqual([1]);
  await click(w, 'Skills');
  expect(w.findAll('article.resource-card')).toHaveLength(48);
  expect(w.get('.resource-card').text()).toContain('Resource 1');
  expect(w.get('.resource-card-action').text()).toBe('Install');
  expect(w.get('.resource-card-action').element.disabled).toBe(true);
  expect(pages).toEqual([1, 1]);
  release(json({ identity: desktopOwner, items: [] }));
  await flushPromises();
  await w.get('.market-pager-page[aria-label="Page 2"]').trigger('click');
  await flushPromises();
  expect(w.findAll('article.resource-card')).toHaveLength(48);
  expect(w.get('.resource-card').text()).toContain('Resource 97');
  expect(pages).toEqual([1, 1, 2]);
  expect(
    fetch.mock.calls.filter(([path]) => path !== 'catalog/local-inventory'),
  ).toHaveLength(4);
});

it.each(['wrong-owner', '401', '403', 'manifest-403'])(
  'withdraws single-page previews immediately on %s even with a pending manifest',
  async (denial) => {
    const f = desktopFixture();
    let finishInventory!: (response: Response) => void;
    let finishManifest!: (response: Response) => void;
    const inventory = new Promise<Response>((resolve) => {
      finishInventory = resolve;
    });
    const manifest = new Promise<Response>((resolve) => {
      finishManifest = resolve;
    });
    const fetch = vi.fn(async (path: string) => {
      if (path === 'catalog/installations') return inventory;
      if (path.endsWith('/versions/' + f.version.id)) return manifest;
      return json({
        items: [
          f.pack,
          {
            ...f.pack,
            id: id(33),
            kind: 'skill',
            name: 'Other',
            defaultVersionId: null,
          },
        ],
        total: 2,
      });
    });
    const w = mountPanel({
      mode: 'connect',
      protocol: 1,
      locale: 'en',
      catalogSession: { ownerId: desktopOwner.ownerId },
      fetch,
    });
    wrappers.push(w);
    await flushPromises();
    expect(w.findAll('.resource-card')).toHaveLength(2);
    await click(w, 'Plugins');
    expect(w.findAll('.resource-card')).toHaveLength(1);
    expect(w.get('.resource-card').text()).toContain(f.pack.name);
    expect(
      fetch.mock.calls.filter(([path]) => path.startsWith('catalog/packages?')),
    ).toHaveLength(1);
    if (denial === 'manifest-403') {
      finishManifest(json({}, 403));
      await flushPromises();
      expect(w.find('.resource-card').exists()).toBe(false);
      finishInventory(json({ identity: desktopOwner, items: [] }));
      await flushPromises();
      expect(w.find('.resource-card').exists()).toBe(false);
      return;
    }
    finishInventory(
      denial === 'wrong-owner'
        ? json({ identity: { ...desktopOwner, ownerId: id(99) }, items: [] })
        : json({}, Number(denial)),
    );
    await flushPromises();
    expect(w.find('.resource-card').exists()).toBe(false);
    finishManifest(json(f.version));
    await flushPromises();
    expect(w.find('.resource-card').exists()).toBe(false);
  },
);

it('renders both sources in one My resources list and keeps same-name records and their distinct actions', async () => {
  const f = fixture('skill');
  const name = 'Shared name';
  const platformRow = {
    ...f.row,
    resource: {
      ...f.row.resource,
      envelope: { statement: { name } },
      installationMode: 'required',
    },
  };
  const local = {
    id: 'skill:local',
    kind: 'skill',
    state: 'installed',
    name,
    version: f.version.version,
    description: 'Local skill description',
    provider: 'local provider',
    enabled: false,
  };
  const w = await render(
    'skill',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [
                platformRow,
                {
                  ...platformRow,
                  resource: {
                    ...platformRow.resource,
                    identity: {
                      ...platformRow.resource.identity,
                      packageId: id(18),
                    },
                    envelope: { statement: { name: 'First alphabetically' } },
                  },
                },
              ],
              localInventory: { plugins: 'available', skills: 'available' },
              localResources: [local],
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'My resources');
  const grid = w.get('.cards[role="list"]').element;
  const cards = [...grid.children];
  expect(cards.map((card) => card.querySelector('h3')?.textContent)).toEqual([
    'First alphabetically',
    name,
    name,
  ]);
  for (const card of cards) {
    expect(card.className).toBe('card resource-card');
    expect(card.matches('[role="listitem"]')).toBe(true);
    expect(
      card.querySelector(
        '.resource-card-top .resource-kind-version .resource-card-version',
      )?.textContent,
    ).toBe('1.0.0');
  }
  const [, localCard, platformCard] = cards;
  expect(localCard.textContent).toContain('Disabled');
  expect(localCard.textContent).not.toContain('Local resource');
  expect(localCard.textContent).toContain(local.description);
  expect(localCard.textContent).not.toContain('Source:');
  expect(localCard.textContent).not.toContain(local.provider);
  expect(localCard.querySelector('.resource-card-footer')).toBeNull();
  expect(platformCard.textContent).toContain('applying');
  expect(platformCard.textContent).not.toContain('Platform-managed resource');
  const actions = Array.from(
    platformCard.querySelectorAll(
      '.resource-card-actions button',
    ) as NodeListOf<HTMLButtonElement>,
  );
  expect(
    actions.map((button) => [button.textContent, button.disabled]),
  ).toEqual([
    ['Details', false],
    ['Enable', false],
    ['Disable', true],
    ['Remove', true],
  ]);
  expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
});

it('retains platform-managed skills read-only when the catalog goes offline', async () => {
  const f = fixture('skill');
  let offline = false;
  const w = await render(
    'skill',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: offline ? [] : [f.row],
              cloudUnavailable: offline,
              localInventory: { plugins: 'available', skills: 'unknown' },
              localResources: [],
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'My resources');
  offline = true;
  await click(w, 'Refresh');
  expect(w.text()).toContain('platform records are last known results');
  expect(w.text()).toContain('Local inventory is unavailable');
  expect(w.text()).not.toContain('No installed');
  const card = w.get('.cards .resource-card').element;
  expect(card.textContent).toContain('applying');
  expect(card.textContent).not.toContain('Platform-managed resource');
  const actions = Array.from(
    card.querySelectorAll(
      '.resource-card-actions button',
    ) as NodeListOf<HTMLButtonElement>,
  );
  expect(actions.map((button) => button.textContent)).toEqual([
    'Details',
    'Enable',
    'Disable',
    'Remove',
  ]);
  for (const action of actions.filter((button) =>
    ['Enable', 'Disable', 'Remove'].includes(button.textContent ?? ''),
  )) {
    expect(action.disabled).toBe(true);
    action.click();
  }
  expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
});

it.each(['skill', 'plugin'] as const)(
  'renders confirmed %s inventory in Market and My resources even on the first hostBusy read',
  async (kind) => {
    const f = fixture(kind);
    const name = kind === 'skill' ? 'field-skill' : '@field/desktop-plugin';
    const pack = {
      ...f.pack,
      name,
      packageName: name,
      market: { version: '1.0.0', tags: [] },
    };
    const localOnly = kind + '-not-in-market';
    const writes: string[] = [];
    const w = await render(
      kind,
      async (path, init) => {
        if (init?.method === 'POST') writes.push(path);
        if (path === 'catalog/installations')
          return json({
            identity: desktopOwner,
            hostBusy: true,
            reportPending: true,
            cloud: false,
            sharedAvailable: true,
            items: [],
            localInventory: { plugins: 'available', skills: 'available' },
            localResources: [name, localOnly].map((name) => ({
              id: kind + ':' + name,
              name,
              kind,
              version: '1.0.0',
              state: 'installed',
            })),
          });
        if (path.includes('/versions')) return f.fetch(path, init);
        return json({ items: [pack], total: 1 });
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    const action = w.get('.resource-card-action');
    expect(w.get('.market-summary .resource-read-notice > span').text()).toBe(
      'Local inventory available',
    );
    expect(w.find('.notice.resource-read-notice').exists()).toBe(false);
    expect(action.text()).toBe(
      kind === 'skill' ? 'Available locally' : 'Installed',
    );
    expect(action.element.disabled).toBe(true);
    action.element.click();
    await click(w, 'My resources');
    await click(w, kind === 'plugin' ? 'Plugins' : 'Skills');
    expect(w.text()).toContain(localOnly);
    expect(writes).toEqual([]);
  },
);

it.each([
  [false, 'a'.repeat(64), 'a'.repeat(64)],
  [true, undefined, undefined],
  [true, undefined, 'a'.repeat(64)],
  [true, 'a'.repeat(64), undefined],
  [true, '', ''],
  [true, 'invalid', 'invalid'],
  [true, 'z'.repeat(64), 'z'.repeat(64)],
] as const)(
  'keeps plugin rows separate without a host identity and two valid fingerprints (%s, %s, %s)',
  async (linked, platformSource, localSource) => {
    const f = fixture('plugin');
    const name = f.pack.name;
    const w = await render(
      'plugin',
      async (path, init) => {
        if (path === 'catalog/installations')
          return json({
            identity: desktopOwner,
            items: [
              {
                ...f.row,
                nativeSourceId: platformSource,
                ...(linked ? { nativeResourceId: 'plugin:' + name } : {}),
              },
            ],
            localInventory: { plugins: 'available', skills: 'available' },
            localResources: [
              {
                id: 'plugin:' + name,
                name,
                nativeSourceId: localSource,
                kind: 'plugin',
                state: 'installed',
                version: '1.3.0',
              },
            ],
          });
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    await click(w, 'My resources');
    await click(w, 'Plugins');
    expect(w.findAll('.cards .resource-card')).toHaveLength(2);
    expect(w.text()).toContain('1.3.0');
  },
);

it.each([true, false])(
  'binds a market receipt only to its current host source (%s)',
  async (same) => {
    const f = fixture('plugin');
    const name = '@example/npm-original';
    const nativeResourceId = 'plugin:' + name;
    let source = (same ? 'a' : 'b').repeat(64);
    const w = await render(
      'plugin',
      async (path, init) => {
        if (path === 'catalog/installations')
          return json({
            identity: desktopOwner,
            items: [
              { ...f.row, nativeResourceId, nativeSourceId: 'a'.repeat(64) },
            ],
            localInventory: availableInventory,
            localResources: [
              {
                id: nativeResourceId,
                name,
                kind: 'plugin',
                state: 'installed',
                enabled: true,
                version: '1.0.0',
                nativeSourceId: source,
              },
            ],
          });
        return f.fetch(path, init);
      },
      {
        catalogSession: { ownerId: desktopOwner.ownerId },
        nativePluginManager: {
          inspect: async () => null,
          setBundleEnabled: vi.fn(),
          setPluginEnabled: vi.fn(),
          removeBundle: vi.fn(),
        },
      },
    );
    await click(w, 'My resources');
    await click(w, 'Plugins');
    expect(w.findAll('.cards .resource-card')).toHaveLength(same ? 1 : 2);
    await click(w, 'Uninstall');
    expect(w.text()).toContain('Confirm uninstall');
    const original = source;
    for (const current of ['c'.repeat(64), original]) {
      source = current;
      await click(w, 'Refresh');
      expect(w.text()).not.toContain('Confirm uninstall');
    }
    expect(
      w.findAll('button').filter((b) => b.text() === 'Uninstall'),
    ).toHaveLength(1);
  },
);

it('forgets uninstall confirmation after native observation loss and recovery', async () => {
  const f = fixture('plugin');
  const name = '@example/npm-original';
  let mode = 'available';
  const removeBundle = vi.fn();
  const w = await render(
    'plugin',
    async (path, init) => {
      if (
        path === 'catalog/installations' ||
        path === 'catalog/local-inventory'
      )
        return json({
          identity: desktopOwner,
          items: [],
          localInventory: {
            ...availableInventory,
            plugins: mode === 'missing' ? 'unknown' : 'available',
          },
          localResources:
            mode === 'missing'
              ? []
              : [
                  {
                    id: 'plugin:' + name,
                    name,
                    kind: 'plugin',
                    state: 'installed',
                    enabled: true,
                    version: '1.0.0',
                    nativeSourceId:
                      mode === 'unidentified' ? undefined : 'a'.repeat(64),
                  },
                ],
          unknownPlugins: mode === 'ambiguous' ? [name] : [],
        });
      return f.fetch(path, init);
    },
    {
      catalogSession: { ownerId: desktopOwner.ownerId },
      nativePluginManager: {
        inspect: async () => null,
        setBundleEnabled: vi.fn(),
        setPluginEnabled: vi.fn(),
        removeBundle,
      },
    },
  );
  await click(w, 'My resources');
  await click(w, 'Plugins');
  for (const loss of ['missing', 'unidentified', 'ambiguous']) {
    await click(w, 'Uninstall');
    expect(w.text()).toContain('Confirm uninstall');
    mode = loss;
    await click(w, 'Refresh');
    expect(w.text()).toContain(name);
    expect(w.text()).not.toContain('Confirm uninstall');
    expect(w.text()).not.toContain('Uninstall');
    if (loss !== 'unidentified') expect(w.text()).not.toContain('Disable');
    mode = 'available';
    await click(w, 'Refresh');
    expect(w.text()).not.toContain('Confirm uninstall');
    expect(w.text()).toContain('Uninstall');
  }
  expect(removeBundle).not.toHaveBeenCalled();
});

it('publishes independent local inventory while market and cloud ledger both hang', async () => {
  const w = await render(
    'plugin',
    async (path) => {
      if (path === 'catalog/local-inventory')
        return json({
          localInventory: { plugins: 'available', skills: 'available' },
          localResources: [
            {
              id: 'plugin:@local/offline',
              name: '@local/offline',
              kind: 'plugin',
              state: 'installed',
              version: '1.3.0',
            },
          ],
        });
      return new Promise<Response>(() => {});
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'My resources');
  await click(w, 'Plugins');
  expect(w.text()).toContain('@local/offline');
  expect(w.text()).toContain('1.3.0');
});

it('shows a skill found in this read even when the other local provider is unavailable', async () => {
  const f = desktopFixture();
  const pack = {
    ...f.pack,
    kind: 'skill',
    name: 'field-skill',
    market: { version: '1.0.0', tags: [] },
  };
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [],
        localInventory: { plugins: 'available', skills: 'unknown' },
        localResources: [
          {
            id: 'skill:field-skill',
            name: 'field-skill',
            kind: 'skill',
            state: 'installed',
            version: '1.0.0',
          },
        ],
      });
    return json({ items: [pack], total: 1 });
  });
  const w = await render('skill', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.get('.resource-card-action').text()).toBe('Available locally');
  expect(w.get('.resource-card-action').element.disabled).toBe(false);
});

it.each([
  ['1.2.0', 'available', 'Newer market version · 1.2.0 → 1.3.0'],
  ['1.3.0', 'available', 'Installed'],
  ['1.4.0', 'available', 'Installed · Local version 1.4.0'],
  [undefined, 'available', 'Installed · Version unconfirmed'],
  ['dev', 'available', 'Installed · Local version dev'],
  ['01.2.0', 'available', 'Installed · Local version 01.2.0'],
  ['1.2.0', 'unknown', 'Installed · Local version 1.2.0'],
  ['1.2.0', 'available', 'Installed · Local version 1.2.0', 'draft'],
])(
  'checks signed CNMS identity without writing: %s/%s → %s',
  async (local, availability, label, state = 'published') => {
    const f = desktopFixture();
    const name = '@local/cnms-file-assistant';
    const pack = {
      ...f.pack,
      name: 'cnms-file-assistant',
      market: { version: '1.3.0', tags: [], description: 'CNMS' },
    };
    const version = {
      ...f.version,
      version: '1.3.0',
      state,
      manifest: {
        ...f.version.manifest,
        version: '1.3.0',
        plugin: { packageName: name },
      },
    };
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      if (path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          items: [],
          localInventory: { plugins: availability, skills: 'available' },
          localResources: [
            {
              id: 'plugin:' + name,
              kind: 'plugin',
              name,
              state: 'installed',
              version: local,
            },
          ],
        });
      if (path.endsWith('/versions/' + version.id)) return json(version);
      if (path.includes('/versions?')) return json({ items: [version] });
      return json({ items: [pack], total: 1 });
    });
    const w = await render('plugin', fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    const newer =
      availability === 'available' &&
      local === '1.2.0' &&
      state === 'published';
    if (newer) {
      const help = w.get('.resource-card-footer .resource-update-help');
      const summary = w.get(
        '.resource-card-footer .resource-update-help > summary',
      );
      expect(summary.text()).toBe(`${label} · How to update`);
      summary.element.click();
      expect(help.element.hasAttribute('open')).toBe(true);
      expect(help.text()).toContain('DSH sidebar → Plugins → Installed');
      expect(help.text()).toContain(
        'obtain a newer package from a trusted source',
      );
      expect(w.find('.resource-detail-actions').exists()).toBe(false);
      expect(w.find('.resource-card-action').exists()).toBe(false);
    } else {
      expect(w.find('.resource-update-help').exists()).toBe(false);
      const action = w.get('.resource-card-action');
      expect(action.text()).toBe(label);
      expect(action.element.disabled).toBe(label !== 'Install');
      if (label !== 'Install') action.element.click();
    }
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    expect(
      w.find('.resource-detail-actions .resource-update-help').exists(),
    ).toBe(newer);
    await click(w, 'Versions');
    expect(w.find('.resource-detail-actions').exists()).toBe(false);
    expect(
      w.findAll('.resource-version-row button').map((b) => b.text()),
    ).toEqual(['Details']);
    expect(
      fetch.mock.calls.every(
        ([path, init]) =>
          path !== 'catalog/actions' && (init?.method ?? 'GET') === 'GET',
      ),
    ).toBe(true);
  },
);

it.each([
  ['@other/cnms-file-assistant', 'Install'],
  [undefined, 'Install'],
])(
  'does not infer CNMS ownership from a basename: %s',
  async (manifestName, expected) => {
    const f = desktopFixture();
    const name = '@local/cnms-file-assistant';
    const pack = {
      ...f.pack,
      name: 'cnms-file-assistant',
      market: { version: '1.3.0', tags: [] },
    };
    const fetch = vi.fn(async (path: string) => {
      if (path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          items: [],
          localInventory: { plugins: 'available', skills: 'available' },
          localResources: [
            {
              id: 'plugin:' + name,
              kind: 'plugin',
              name,
              state: 'installed',
              version: '1.2.0',
            },
          ],
        });
      if (path.endsWith('/versions/' + f.version.id))
        return manifestName
          ? json({
              ...f.version,
              version: '1.3.0',
              manifest: {
                ...f.version.manifest,
                plugin: { packageName: manifestName },
              },
            })
          : json({}, 404);
      return json({ items: [pack], total: 1 });
    });
    const w = await render('plugin', fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    expect(w.get('.resource-card-action').text()).toBe(expected);
    expect(w.get('.resource-card-action').element.disabled).toBe(false);
    expect(fetch.mock.calls.some(([path]) => path === 'catalog/actions')).toBe(
      false,
    );
  },
);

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
        return json({ items: [second], total: 49 });
      }
      return json({ items: [f.pack], total: 49 });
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

function kindButton(w: NativeWrapper, label: string) {
  const trigger = w.get('[data-menu="kind"] > button')
    .element as HTMLButtonElement;
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  return w
    .findAll('[data-menu="kind"] [role="option"]')
    .find((b) => b.text() === label)!.element as HTMLButtonElement;
}

it('reuses the cached All page immediately during a slow kind read', async () => {
  const f = desktopFixture();
  const packs = Array.from({ length: 12 }, (_, index) => ({
    ...f.pack,
    id: id(40 + index),
    name: `Cached resource ${index}`,
    defaultVersionId: undefined,
  }));
  let finish!: (response: Response) => void;
  const slow = new Promise<Response>((resolve) => (finish = resolve));
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (!path.startsWith('catalog/packages?')) return f.fetch(path, init);
    return path.includes('kind=plugin')
      ? slow
      : json({ items: packs, total: 13 });
  });
  const catalogSession = { ownerId: desktopOwner.ownerId };
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch,
    catalogSession,
  });
  wrappers.push(w);
  try {
    await flushPromises();
    expect(w.text()).toContain(packs[0].name);
    kindButton(w, 'Plugins').click();
    await flushPromises();
    expect(
      fetch.mock.calls.filter(([p]) => p.includes('kind=plugin')),
    ).toHaveLength(1);
    const reads = fetch.mock.calls.length;
    expect(w.get('button.resource-refresh').element.disabled).toBe(true);
    expect(kindButton(w, 'All types').disabled).toBe(false);
    kindButton(w, 'All types').click();
    expect(kindButton(w, 'All types').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(w.text()).toContain(packs[0].name);
    kindButton(w, 'All types').click();
    finish(json({}, 503));
    await flushPromises();
    expect(fetch.mock.calls).toHaveLength(reads);
    expect(w.find('[role="alert"]').exists()).toBe(false);
    expect(kindButton(w, 'Plugins').disabled).toBe(false);
    expect(w.get('button.resource-refresh').element.disabled).toBe(false);
    expect(w.text()).toContain(packs[0].name);
  } finally {
    finish(json({}, 503));
    w.unmount();
    AurigaTeamPanel.clearCatalog(catalogSession);
  }
});

it.each([false, true])(
  'shows the latest kind before a slower request settles (desktop=%s)',
  async (desktop) => {
    const f = desktopFixture();
    const skill = {
      ...f.pack,
      id: id(22),
      kind: 'skill',
      name: 'Latest skill',
      defaultVersionId: undefined,
    };
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => (finish = resolve));
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (!path.startsWith('catalog/packages?')) return f.fetch(path, init);
      const kind = new URLSearchParams(path.split('?')[1]).get('kind');
      if (kind === 'plugin') return slow; // Intentionally ignore cancellation.
      if (kind === 'skill') return json({ items: [skill], total: 1 });
      // No complete catalog to filter locally: each kind requires its own read.
      return json({ items: [{ ...skill, name: 'Unfiltered row' }], total: 13 });
    });
    const w = mountPanel({
      mode: 'connect',
      protocol: 1,
      locale: 'en',
      fetch,
      ...(desktop && { catalogSession: { ownerId: desktopOwner.ownerId } }),
    });
    wrappers.push(w);
    await flushPromises();
    const button = (label: string) => kindButton(w, label);
    try {
      button('Plugins').click();
      await flushPromises();
      expect(
        fetch.mock.calls.filter(([p]) => p.includes('kind=plugin')),
      ).toHaveLength(1);
      expect(button('Skills').disabled).toBe(false);
      button('Skills').click();
      if (desktop) {
        // All three clicks share one turn: the queued first Skills must not
        // deduplicate away the final Skills, nor should cached All be fetched.
        button('All types').click();
        button('Skills').click();
      }
      await flushPromises();
      expect(
        fetch.mock.calls.filter(
          ([p]) => p.startsWith('catalog/packages?') && !p.includes('kind='),
        ),
      ).toHaveLength(1);
      expect(button('Skills').getAttribute('aria-selected')).toBe('true');
      expect(w.text()).toContain(skill.name);
      expect(
        fetch.mock.calls.filter(([p]) => p.includes('kind=skill')),
      ).toHaveLength(1);
    } finally {
      finish(json({ items: [f.pack], total: 1 }));
      await flushPromises();
    }
    expect(w.text()).toContain(skill.name);
    expect(w.text()).not.toContain(f.pack.name);
    expect(w.find('[role="alert"]').exists()).toBe(false);
    expect(w.get('button.resource-refresh').element.disabled).toBe(false);
  },
);

it('commits the final queued Skills navigation without a panel listener retry', async () => {
  const f = desktopFixture();
  const all = { page: 1, pageSize: 12, search: '', sort: '' } as const;
  const skills = { ...all, kind: 'skill' } as const;
  let finish!: (response: Response) => void;
  const slow = new Promise<Response>((resolve) => (finish = resolve));
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (!path.startsWith('catalog/packages?')) return f.fetch(path, init);
    if (path.includes('kind=plugin')) return slow;
    return json({ items: [], total: path.includes('kind=skill') ? 0 : 13 });
  });
  const catalog = new DesktopCatalog(fetch, desktopOwner);
  try {
    await catalog.refresh(undefined, all);
    const pending = catalog.refresh(
      undefined,
      { ...all, kind: 'plugin' },
      false,
    );
    await flushPromises();
    const queued = [skills, all, skills].map((query) =>
      catalog.refresh(undefined, query, false),
    );
    await Promise.all(queued);
    await flushPromises(); // Queuing a refresh does not await its background read.
    expect(catalog.snapshot?.marketPage?.query.kind).toBe('skill');
    expect(
      fetch.mock.calls.filter(([p]) => p.startsWith('catalog/packages?')),
    ).toHaveLength(3);
    finish(json({ items: [], total: 0 }));
    await pending;
    expect(catalog.snapshot?.marketPage?.query.kind).toBe('skill');
  } finally {
    finish(json({ items: [], total: 0 }));
    catalog.dispose();
  }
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
        : 'Read-only cache',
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
  const catalog = new DesktopCatalog(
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
      if (failSummary && /\/versions\/[^?]+$/.test(path)) return json({}, 503);
      return f.fetch(path, init);
    },
    { ownerId: desktopOwner.ownerId },
  );
  try {
    await catalog.refresh();
    expect(catalog.nativeInventory?.localResources).toEqual([native]);
    failSummary = true;
    await catalog.refresh();
    expect(catalog.nativeInventory?.localResources).toEqual([native]);
    expect(catalog.snapshot?.installations.cloudUnavailable).toBe(true);
    expect(catalog.stale).toBe(true);
  } finally {
    catalog.dispose();
  }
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
  await click(w, 'Details');
  await click(w, 'Versions');
  failVersionList = true;
  const live = (
    AurigaTeamPanel as unknown as {
      desktopCatalogs: WeakMap<object, DesktopCatalog>;
    }
  ).desktopCatalogs.get(catalogSession);
  expect(live).toBeDefined();
  await live!.refresh(f.pack as never, {
    page: 1,
    pageSize: 48,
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
  expect(live!.stale).toBe(false);
  expect(w.find('.resource-read-notice').exists()).toBe(false);
  expect(w.get('.resource-version-list [role="alert"]').text()).toBe(
    'Could not load versions.',
  );
  failVersionList = false;
  await w.get('.resource-version-read-error button').trigger('click');
  await flushPromises();
  expect(w.find('.resource-version-read-error').exists()).toBe(false);
  expect(w.find('.resource-version-row').exists()).toBe(true);
  await click(w, 'My resources');
  expect(w.text()).toContain(native.name);
  expect(w.text()).toContain('Disabled');
});

it('opens a package with an inline version error and retries without touching the market', async () => {
  const f = desktopFixture();
  let fail = true;
  const w = await render(
    'plugin',
    async (path, init) =>
      fail && path.includes('/versions?') ? json({}, 503) : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'Details');
  expect(
    w.get('.resource-detail [role="tab"][aria-selected="true"]').text(),
  ).toBe('Versions');
  expect(w.get('.resource-version-read-error [role="alert"]').text()).toBe(
    'Could not load versions.',
  );
  expect(w.find('.resource-read-notice').exists()).toBe(false);
  fail = false;
  await click(w, 'Retry');
  expect(w.find('.resource-version-read-error').exists()).toBe(false);
  expect(w.find('.resource-version-row').exists()).toBe(true);
});

it('does not redraw the market after leaving during diagnostics', async () => {
  const f = desktopFixture();
  let status = 200;
  let holdInventory = false;
  let releaseDoctor!: () => void;
  let releaseInventory!: () => void;
  const doctor = new Promise<void>((resolve) => {
    releaseDoctor = resolve;
  });
  const inventory = new Promise<void>((resolve) => {
    releaseInventory = resolve;
  });
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path === 'catalog/doctor') {
        await doctor;
        return json({});
      }
      if (path === 'catalog/installations') {
        if (holdInventory) await inventory;
        if (status !== 200) return json({}, status);
      }
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  status = 503;
  await click(w, 'Refresh');
  await click(w, 'Diagnostics');
  expect(w.find('.resource-doctor-panel').exists()).toBe(true);
  status = 200;
  holdInventory = true;
  await click(w, 'My resources');
  releaseDoctor();
  await flushPromises();
  expect(w.find('.market-chrome, .resource-doctor-panel').exists()).toBe(false);
  releaseInventory();
  await flushPromises();
});

it('keeps the connected detail open when refreshing its versions fails', async () => {
  const f = fixture('plugin');
  const pack = {
    ...f.pack,
    market: { version: '1.0.0', starred: false, starCount: 0, tags: [] },
  };
  let fail = false;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (fail && path.includes('/versions?')) return json({}, 503);
      if (path.endsWith('/star')) return json({ starred: true, starCount: 1 });
      if (path.startsWith('catalog/packages?') && !path.includes('kind=skill'))
        return json({ items: [pack], total: 1 });
      return f.fetch(path, init);
    },
    { mode: 'connect' },
  );
  await click(w, 'Details');
  fail = true;
  await click(w, 'Like');
  await click(w, 'Versions');
  expect(w.find('.resource-detail-hero button').exists()).toBe(false);
  expect(w.find('.resource-detail').exists()).toBe(true);
  expect(w.find('.resource-read-notice').exists()).toBe(false);
  expect(w.get('.resource-version-read-error [role="alert"]').text()).toBe(
    'Could not load versions.',
  );
  expect(w.find('.resource-version-row').exists()).toBe(true);
  fail = false;
  await w.get('.resource-version-read-error button').trigger('click');
  await flushPromises();
  expect(w.find('.resource-version-read-error').exists()).toBe(false);
});

it('preserves visible versions when loading the next page fails and retries that page', async () => {
  const f = desktopFixture();
  let fail = true;
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path.includes('&cursor=next'))
        return fail
          ? json({}, 503)
          : json({ items: [{ ...f.version, id: id(98), version: '0.9.0' }] });
      if (path.includes('/versions?'))
        return json({ items: [f.version], nextCursor: 'next' });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  await click(w, 'Details');
  await click(w, 'Versions');
  await click(w, 'More versions');
  expect(w.find('.resource-read-notice').exists()).toBe(false);
  expect(w.find('.resource-version-read-error').exists()).toBe(true);
  expect(w.findAll('.resource-version-row')).toHaveLength(1);
  fail = false;
  await w.get('.resource-version-read-error button').trigger('click');
  await flushPromises();
  expect(w.find('.resource-version-read-error').exists()).toBe(false);
  expect(w.findAll('.resource-version-row')).toHaveLength(2);
});

it('ignores a late version page after the desktop session is suspended', async () => {
  const f = desktopFixture();
  const scope = { ownerId: desktopOwner.ownerId };
  let reply!: (response: Response) => void;
  const latePage = new Promise<Response>((resolve) => {
    reply = resolve;
  });
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path.includes('&cursor=next')) return latePage;
      if (path.includes('/versions?'))
        return json({ items: [f.version], nextCursor: 'next' });
      return f.fetch(path, init);
    },
    { catalogSession: scope },
  );
  await click(w, 'Details');
  await click(w, 'Versions');
  await click(w, 'More versions');
  AurigaTeamPanel.suspendCatalog(scope);
  reply(json({ items: [{ ...f.version, id: id(98), version: '0.9.0' }] }));
  await flushPromises();
  expect(w.findAll('.resource-version-row')).toHaveLength(1);
  expect(w.find('.resource-version-read-error').exists()).toBe(false);
});

it.each(['open', 'retry'])(
  'clears connected results on version access denial during %s',
  async (stage) => {
    const f = fixture('plugin');
    let response = stage === 'open' ? 403 : 503;
    const w = await render(
      'plugin',
      async (path, init) =>
        path.includes('/versions?') ? json({}, response) : f.fetch(path, init),
      { mode: 'connect' },
    );
    await click(w, 'Details');
    if (stage === 'retry') {
      expect(w.find('.resource-version-read-error').exists()).toBe(true);
      response = 403;
      await w.get('.resource-version-read-error button').trigger('click');
      await flushPromises();
    }
    expect(w.find('.resource-detail, .resource-card').exists()).toBe(false);
    expect(w.find('.resource-operation-notice [role="alert"]').exists()).toBe(
      true,
    );
  },
);

it.each([200, 503])(
  'shows manual market refresh until the read settles (%i)',
  async (status) => {
    const f = desktopFixture();
    let refreshing = false;
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => (finish = resolve));
    const w = await render(
      'plugin',
      async (path, init) => {
        if (refreshing && path.startsWith('catalog/packages?')) return pending;
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    refreshing = true;
    const button = w.get('button.resource-refresh')
      .element as HTMLButtonElement;
    button.click();
    expect(button.classList.contains('is-turning')).toBe(true);
    await flushPromises();
    expect(button.disabled).toBe(true);
    expect(button.classList.contains('is-loading')).toBe(true);
    if (status === 503) {
      button.dispatchEvent(new Event('animationiteration'));
      expect(button.classList.contains('is-turning')).toBe(false);
      expect(button.classList.contains('is-loading')).toBe(true);
    }
    finish(json({ items: [], total: 0 }, status));
    await flushPromises();
    expect(w.get('button.resource-refresh').element).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.classList.contains('is-loading')).toBe(false);
    if (status === 200) {
      expect(button.classList.contains('is-turning')).toBe(true);
      button.dispatchEvent(new Event('animationend'));
      expect(button.classList.contains('is-turning')).toBe(false);
    }
  },
);

it('keeps filters enabled during the desktop read after a successful like', async () => {
  const f = desktopFixture();
  const pack = {
    ...f.pack,
    market: { version: '1.0.0', starred: false, starCount: 0, tags: [] },
  };
  let starred = false;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const w = await render(
    'plugin',
    async (path, init) => {
      if (path.endsWith('/star')) {
        starred = true;
        return json({ starred: true, starCount: 1 });
      }
      if (
        path.startsWith('catalog/packages?') &&
        !path.includes('kind=skill')
      ) {
        if (starred) await waiting;
        return json({ items: [pack], total: 1 });
      }
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  try {
    await click(w, 'Like');
    expect(w.find('.resource-refresh.is-loading').exists()).toBe(true);
    expect(w.get('.resource-star').element.disabled).toBe(false);
    expect(w.get('[data-menu="sort"] > button').element.disabled).toBe(false);
    expect(w.get('[data-menu="kind"] > button').element.disabled).toBe(false);
  } finally {
    release();
    await flushPromises();
  }
});

it('dismisses operation errors on close, timeout, navigation and refresh', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const f = desktopFixture();
    const pack = {
      ...f.pack,
      market: { version: '1.0.0', starred: false, starCount: 0, tags: [] },
    };
    const w = await render(
      'plugin',
      async (path, init) => {
        if (path.endsWith('/star')) return json({}, 503);
        if (
          path.startsWith('catalog/packages?') &&
          !path.includes('kind=skill')
        )
          return json({ items: [pack], total: 1 });
        return f.fetch(path, init);
      },
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    const notice = '.resource-operation-notice';
    const show = async () => {
      await w.get('.resource-star').trigger('click');
      await flushPromises();
      expect(w.find(`${notice} [role="alert"]`).exists()).toBe(true);
    };
    await show();
    await click(w, 'Dismiss notice');
    expect(w.find(notice).exists()).toBe(false);
    await show();
    await vi.advanceTimersByTimeAsync(4499);
    expect(w.find(notice).exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.find(notice).exists()).toBe(false);
    await show();
    await click(w, 'Details');
    expect(w.find(notice).exists()).toBe(false);
    await w.get('.resource-detail-back').trigger('click');
    await show();
    await click(w, 'My resources');
    await click(w, 'Resource market');
    expect(w.find(notice).exists()).toBe(false);
    await show();
    await click(w, 'Refresh');
    expect(w.find(notice).exists()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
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
    expect(w.get('.market-summary .resource-read-notice > span').text()).toBe(
      'Read-only cache',
    );
    expect(w.find('.notice.resource-read-notice').exists()).toBe(false);
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
    const status = '[data-menu="status"] > button';
    expect(w.get(status).element.disabled).toBe(false);
    expect(w.get('[data-menu="sort"] > button').element.disabled).toBe(false);
    await w.get(status).trigger('click');
    expect(
      w.get('[role="option"][aria-selected="true"]').element.disabled,
    ).toBe(false);
    await w.get('[role="option"][aria-selected="true"]').trigger('click');
  }
  await click(w, 'Diagnostics');
  expect(w.get('.resource-doctor-panel [data-catalog-read-error]').text()).toBe(
    w
      .get('.market-summary .resource-read-notice')
      .element.getAttribute('title'),
  );
  await w.get('.resource-sync-diagnostics').trigger('click');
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
  expect(w.get('.resource-card-action').text()).toBe('Install');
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
  expect(action.disabled).toBe(false);
  expect(w.get('[data-menu="sort"] > button').element.disabled).toBe(false);
  expect(w.get('.resource-card-detail-btn').element.disabled).toBe(false);
  expect(w.find('.resource-refresh.is-loading').exists()).toBe(true);
  release!();
  await flushPromises();
  expect(w.get('.cards').element).toBe(cards);
  expect(w.get('.resource-card-action').element).toBe(action);
  expect(cards.scrollTop).toBe(73);
  expect(action.textContent).toBe('Install');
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
  expect(w.get('.market-summary .resource-read-notice > span').text()).toBe(
    'Host busy',
  );
  expect(w.find('.notice.resource-read-notice').exists()).toBe(false);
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
    const retry = w.get('.market-summary .resource-read-notice button');
    expect((retry.element as HTMLButtonElement).disabled).toBe(false);
    busy = false;
    await retry.trigger('click');
    await flushPromises();
    expect(w.find('.resource-read-notice').exists()).toBe(false);
    expect(w.get('.cards').element).toBe(cards);
    expect(w.get('.resource-card-action').text()).toBe('Install');
    expect(f.requests.some(({ path }) => path === 'catalog/actions')).toBe(
      false,
    );
  } finally {
    wrappers.splice(0).forEach((w) => {
      w.element.destroy();
      w.unmount();
    });
    AurigaTeamPanel.clearCatalog({ ownerId: desktopOwner.ownerId });
    vi.useRealTimers();
  }
});

it.each([
  ['applied', 'Install'],
  ['disabled', 'Install'],
  ['overridden', 'Install'],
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
    ).toBe(false);
  },
);

it.each([
  ['0.9.0', 'Install'],
  ['1.0.0', 'Install'],
  ['2.0.0', 'Install'],
  ['unknown', 'Install'],
  ['1.0.0-rc.10', 'Install'],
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
    expect(w.get('.resource-card-action').text()).toBe('Restart DSH required');
    expect(
      (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
    ).toBe(true);
  },
);

it.each([
  ['applied', 'Installed'],
  ['applying', 'Installing…'],
  ['pending_restart', 'Awaiting refresh'],
  ['overridden', 'Installed'],
  ['disabled', 'Enable'],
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
    expect((action.element as HTMLButtonElement).disabled).toBe(
      state !== 'disabled',
    );
    expect(w.text()).not.toContain('Version unconfirmed');
    expect(w.text()).not.toContain('restart');
    const slots = w.findAll('.resource-card .resource-install-progress');
    if (state === 'applying') {
      expect(slots).toHaveLength(1);
      const slot = w.get('.resource-card .resource-install-progress').element;
      const track = slot.querySelector(
        '.resource-install-progress-track[role="progressbar"]',
      );
      expect(track?.getAttribute('aria-label')).toBe('Installing skill…');
      expect(track?.hasAttribute('aria-valuenow')).toBe(false);
      expect(
        track?.querySelector('.resource-install-progress-bar'),
      ).not.toBeNull();
      expect(slot.querySelector('span')?.textContent).toBe('Installing skill…');
      expect(slot.getAttribute('aria-live')).toBe('polite');
      expect((slot as HTMLElement).hidden).toBe(false);
    } else expect(slots).toHaveLength(0);
  },
);

it.each([
  ['private', 'missing', '1.0.0', '本地已有', false, false],
  ['auriga-shared', 'missing', '1.0.0', '本地已有', false, false],
  ['auriga-shared', 'applied', '1.0.0', '已安装', true, false],
  ['private', 'applied', '1.0.0', '已安装', true, false],
  ['filesystem', 'overridden', '1.0.0', '已安装', true, false],
  ['none', 'applied', '2.0.0', '已安装', true, false],
  ['none', 'applied', '0.9.0', '更新', true, true],
  ['none', 'disabled', '1.0.0', '启用', true, false],
  ['none', 'missing', '1.0.0', '安装', false, false],
  ['auriga-shared', 'revoked', '1.0.0', '已撤销', false, false],
  ['auriga-shared', 'expired', '1.0.0', '已过期', false, false],
  ['none', 'unconfirmed', '1.0.0', '核对安装', false, false],
  ['none', 'removed', '0.9.0', '安装', false, false],
  ['none', 'failed', '0.9.0', '安装', false, false],
  ['auriga-shared', 'priorFailure', '1.0.0', '已安装', true, false],
  ['auriga-shared', 'priorFailure', '0.9.0', '更新', true, true],
] as const)(
  'skill %s / %s / %s uses one status for the market, details and filters',
  async (provider, state, version, label, installed, upgrade) => {
    const f = fixture('skill');
    const identity = f.row.resource.identity;
    identity.version = version;
    if (version !== '1.0.0') identity.versionId = id(29);
    const native = {
      localInventory: availableInventory,
      localResources:
        provider === 'none'
          ? []
          : [
              {
                id: 'skill:' + f.pack.name,
                kind: 'skill',
                name: f.pack.name,
                provider,
                state: 'installed',
              },
            ],
    };
    const row =
      state === 'unconfirmed'
        ? { ...f.row, state: 'applied', skillUnconfirmed: 'unknown' }
        : state === 'priorFailure'
          ? {
              ...f.row,
              state: 'applied',
              localOnly: true,
              platformRevision: 6,
              lastInstallFailed: true,
              skillFailure: { reason: 'install_failed', trace_id: 'from-b' },
            }
          : { ...f.row, state };
    const w = await render(
      'skill',
      async (path, init) => {
        if (path === 'catalog/local-inventory') return json(native);
        if (path === 'catalog/installations')
          return json({
            identity: desktopOwner,
            items: state === 'missing' ? [] : [row],
            ...native,
          });
        return f.fetch(path, init);
      },
      { locale: 'zh-CN', catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    expect(w.get('.resource-card-action').text()).toBe(label);
    const filter = async (name: string) => {
      await w.get('[data-menu="status"] > button').trigger('click');
      await w
        .findAll('[role="option"]')
        .find((n) => n.text() === name)!
        .trigger('click');
      await flushPromises();
    };
    if (state === 'priorFailure') {
      await filter('异常');
      expect(w.find('.resource-card-alert').exists()).toBe(true);
    }
    await filter('已安装');
    expect(w.find('.resource-card').exists()).toBe(installed);
    await filter('可更新');
    expect(w.find('.resource-card').exists()).toBe(upgrade);
    await filter('安装状态');
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    expect(w.get('.resource-detail-action').text()).toBe(label);
  },
);

it.each([
  ['missing', 'optional', true, true, false],
  ['missing', 'required', false, false, false],
  ['missing', 'optional', false, false, true],
  ['unknown', 'optional', false, false, false],
] as const)(
  'can deselect a %s %s skill only with an authorized revision and no ambiguous directory',
  async (skillUnconfirmed, mode, disable, remove, cloudUnavailable) => {
    const f = fixture('skill');
    const row = {
      ...f.row,
      resource: { ...f.row.resource, installationMode: mode },
      state: 'applied',
      skillUnconfirmed,
    };
    const w = await render(
      'skill',
      async (path, init) =>
        path === 'catalog/installations'
          ? json({ identity: desktopOwner, items: [row], cloudUnavailable })
          : f.fetch(path, init),
      { catalogSession: { ownerId: desktopOwner.ownerId } },
    );
    await click(w, 'My resources');
    await click(w, 'Skills');
    const actions = w
      .findAll('.resource-card-action')
      .filter((b) => !(b.element as HTMLButtonElement).disabled)
      .map((b) => b.text());
    expect(actions.includes('Disable')).toBe(disable);
    expect(actions.includes('Remove')).toBe(remove);
    if (remove) {
      await click(w, 'Remove');
      expect(
        JSON.parse(
          String(
            f.requests.find((r) => r.path === 'catalog/actions')?.init?.body,
          ),
        ),
      ).toMatchObject({
        action: 'remove',
        revision: 2,
        versionId: f.version.id,
      });
    }
  },
);

it.each([
  ['applied', true, 'Disable', 'Enable'],
  ['disabled', true, 'Enable', 'Disable'],
  ['disabled', false, 'Enable', 'Disable'],
  ['applied', false, 'Enable', 'Disable'],
] as const)(
  'my skills offers only %s / enabled=%s transition %s',
  async (state, enabled, offered, hidden) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = state;
    f.row.resource.enabled = enabled;
    f.row.resource.desiredState = enabled ? 'ENABLED' : 'DISABLED';
    const w = await render('skill', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    await click(w, 'My resources');
    await click(w, 'Skills');
    const actions = w.findAll('.resource-card-actions button');
    expect(actions.map((button) => button.text())).toContain('Remove');
    expect(actions.map((button) => button.text())).not.toContain(hidden);
    const transition = actions.filter((button) => button.text() === offered);
    expect(transition).toHaveLength(1);
    expect((transition[0]!.element as HTMLButtonElement).disabled).toBe(false);
    await transition[0]!.trigger('click');
    await flushPromises();
    const requests = f.requests.filter((r) => r.path === 'catalog/actions');
    expect(requests).toHaveLength(1);
    expect(JSON.parse(String(requests[0].init?.body))).toMatchObject({
      action: offered.toLowerCase(),
      versionId: f.version.id,
      revision: f.row.installationRevision,
    });
  },
);

it.each([
  ['applying', 'pending', 'optional', false, true],
  ['applying', 'deferred', 'optional', false, true],
  ['applying', 'unavailable', 'required', false, false],
  ['failed', undefined, 'optional', true, true],
  ['applied', undefined, 'required', undefined, false],
] as const)(
  'my skills keeps recovery controls for %s / restart=%s / %s',
  async (state, activationRestart, installationMode, enable, removable) => {
    const f = fixture('skill', { identity: desktopOwner });
    f.row.state = state;
    const canRestart =
      activationRestart === 'pending' || activationRestart === 'deferred';
    Object.assign(f.row, {
      activationRestart,
      activationRestartRequestId: canRestart ? id(16) : undefined,
    });
    Object.assign(f.row.resource, { installationMode, enabled: true });
    const w = await render('skill', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    await click(w, 'My resources');
    await click(w, 'Skills');
    const buttons = w.findAll('.resource-card-actions button');
    const available = (name: string) => {
      const controls = buttons.filter((b) => b.text() === name);
      expect(controls.length).toBeLessThanOrEqual(1);
      return (
        controls[0] && !(controls[0].element as HTMLButtonElement).disabled
      );
    };
    expect(available('Enable')).toBe(enable);
    expect(available('Disable')).toBe(removable);
    expect(available('Remove')).toBe(removable);
    const options = w.findAll('.resource-actions button').map((b) => b.text());
    expect(options.includes('Restart DSH now')).toBe(canRestart);
    expect(options.includes('Restart later')).toBe(
      activationRestart === 'pending',
    );
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
  },
);

it('enables a disabled skill using its platform revision', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'disabled';
  const w = await render('skill', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  await w.get('.resource-card-action').trigger('click');
  await flushPromises();
  const request = f.requests.find((r) => r.path === 'catalog/actions');
  expect(JSON.parse(String(request?.init?.body))).toMatchObject({
    action: 'enable',
    revision: 2,
    versionId: f.version.id,
  });
});

it.each(['plugin', 'skill'] as const)(
  'keeps the device %s installed in a second login without inheriting its selection',
  async (kind) => {
    const f = fixture(kind);
    const owner = { ...desktopOwner, ownerId: id(73) };
    const name = kind === 'plugin' ? '@example/npm-original' : f.pack.name;
    const local = {
      id: kind + ':' + name,
      name,
      kind,
      state: 'installed',
      provider: kind === 'skill' ? 'auriga-shared' : 'native',
      version: f.version.version,
    };
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (
        path === 'catalog/installations' ||
        path === 'catalog/local-inventory'
      )
        return json({
          identity: owner,
          items:
            kind === 'plugin'
              ? []
              : [
                  {
                    localOnly: true,
                    nativeResourceId: local.id,
                    state: 'applied',
                    resource: {
                      identity: f.row.resource.identity,
                      envelope: { statement: { name } },
                      enabled: true,
                    },
                  },
                ],
          localResources: [local],
          localInventory: availableInventory,
        });
      if (path.startsWith('catalog/packages?'))
        return json({
          items: [
            {
              ...f.pack,
              market: {
                version: f.version.version,
                packageName: name,
                tags: [],
              },
            },
          ],
          total: 1,
        });
      return f.fetch(path, init);
    });
    const w = await render(kind, fetch, {
      catalogSession: { ownerId: owner.ownerId },
    });
    await w.get('[data-menu="status"]>button').trigger('click');
    await w
      .findAll('[role="option"]')
      .find((n) => n.text() === 'Installed')!
      .trigger('click');
    await flushPromises();
    const btn = w.get('.resource-card-action');
    expect(btn.text()).toBe('Installed');
    expect(btn.element.disabled).toBe(true);
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    expect(w.get('.resource-detail-actions button').text()).toBe('Installed');
    expect(fetch.mock.calls.every(([path]) => path !== 'catalog/actions')).toBe(
      true,
    );
    AurigaTeamPanel.clearCatalog({ ownerId: owner.ownerId });
  },
);

it('recovered skills use their receipt version and never send an old platform revision', async () => {
  const f = fixture('skill');
  const name = f.pack.name;
  const row = {
    ...f.row,
    state: 'applied',
    nativeResourceId: 'skill:' + name,
    localOnly: true,
  };
  const native = {
    localInventory: availableInventory,
    localResources: [
      {
        id: 'skill:' + name,
        name,
        kind: 'skill',
        provider: 'auriga-shared',
        state: 'installed',
      },
    ],
  };
  const w = await render(
    'skill',
    async (path, init) => {
      if (path === 'catalog/local-inventory') return json(native);
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [row], ...native });
      return f.fetch(path, init);
    },
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  expect(w.get('.resource-card-action').text()).toBe('Installed');
  await click(w, 'My resources');
  await click(w, 'Skills');
  expect(w.findAll('.resource-card')).toHaveLength(1);
  expect(w.get('.resource-card-version').text()).toBe('1.0.0');
  expect(w.text()).not.toContain('Remove');
  await click(w, 'Reinstall');
  expect(
    JSON.parse(
      String(f.requests.find((r) => r.path === 'catalog/actions')?.init?.body),
    ),
  ).toMatchObject({ action: 'install', revision: 0 });
});

it('shows a pending skill as awaiting refresh in All after viewing Plugins', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'pending_restart';
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  await click(w, 'All');
  expect(w.get('.resource-card-action').text()).toBe('Awaiting refresh');
  expect(w.get('.resource-card-action').element.disabled).toBe(true);
});

it.each(['plugin', 'skill'] as const)(
  'reports only pending cloud plugin changes to the host: %s',
  async (kind) => {
    const f = fixture(kind, { identity: desktopOwner });
    f.row.state = 'pending_restart';
    const onCloudPluginsPending = vi.fn();
    const w = await render(kind, f.fetch, {
      catalogSession: {
        ownerId: desktopOwner.ownerId,
        generation: 'b'.repeat(64),
        portal: true,
      },
      onCloudPluginsPending,
    });
    expect(onCloudPluginsPending).toHaveBeenLastCalledWith(
      kind === 'plugin' ? [f.pack.id + '/' + f.version.id + '/2'] : [],
    );
    if (kind === 'plugin') {
      expect(w.text()).toContain('Restart cloud DSH to apply.');
      expect(w.text()).not.toContain('Quit and reopen Auriga');
    }
  },
);

it('shows one transition while a portal skill awaits native confirmation', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  f.row.state = 'pending_restart';
  f.row.resource.enabled = true;
  f.row.resource.desiredState = 'ENABLED';
  const w = await render('skill', f.fetch, {
    catalogSession: {
      ownerId: desktopOwner.ownerId,
      generation: 'b'.repeat(64),
      portal: true,
    },
  });
  expect(w.get('.resource-card-action').text()).toBe(
    'Awaiting host confirmation',
  );
  expect(w.get('.resource-card-action').element.disabled).toBe(true);
  await click(w, 'My resources');
  await click(w, 'Skills');
  const actions = w
    .findAll('.resource-card-actions button')
    .map((b) => b.text());
  expect(actions).toContain('Disable');
  expect(actions).toContain('Remove');
  expect(actions).not.toContain('Enable');
  expect(w.text()).toContain('Awaiting host confirmation');
  expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
});

it.each(['missing', 'unknown'] as const)(
  'recovers a required portal skill with %s files at the selected revision',
  async (skillUnconfirmed) => {
    const f = fixture('skill', { identity: desktopOwner });
    const row = {
      ...f.row,
      state: 'pending_restart',
      skillUnconfirmed,
      resource: {
        ...f.row.resource,
        installationMode: 'required',
        enabled: true,
        desiredState: 'ENABLED',
      },
    };
    const w = await render(
      'skill',
      async (path, init) =>
        path === 'catalog/installations'
          ? json({ identity: desktopOwner, items: [row] })
          : f.fetch(path, init),
      {
        catalogSession: {
          ownerId: desktopOwner.ownerId,
          generation: 'b'.repeat(64),
          portal: true,
        },
      },
    );
    await click(w, 'My resources');
    await click(w, 'Skills');
    const actions = w
      .findAll('.resource-card-actions button')
      .filter((b) => !(b.element as HTMLButtonElement).disabled)
      .map((b) => b.text());
    expect(actions).toContain('Reinstall');
    for (const label of ['Enable', 'Disable', 'Remove'])
      expect(actions).not.toContain(label);
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
    await click(w, 'Reinstall');
    const writes = f.requests.filter((r) => r.path === 'catalog/actions');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]!.init?.body))).toMatchObject({
      action: 'install',
      packageId: row.resource.identity.packageId,
      versionId: row.resource.identity.versionId,
      revision: row.installationRevision,
    });
  },
);

it('sends a portal plugin install on HTTP without crypto.randomUUID', async () => {
  useHttpCrypto();
  const f = fixture('plugin', { identity: desktopOwner, items: [] });
  const w = await render('plugin', f.fetch, {
    catalogSession: {
      ownerId: desktopOwner.ownerId,
      generation: 'a'.repeat(64),
      portal: true,
    },
  });
  const install = w.get('.resource-card-action');
  expect(install.text()).toBe('Install');
  await install.trigger('click');
  await flushPromises();
  const writes = f.requests.filter((r) => r.path === 'catalog/actions');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]!.init?.body))).toMatchObject({
    action: 'install',
    packageId: f.pack.id,
    versionId: f.version.id,
    key: expect.stringMatching(uuidV4),
  });
});

it('offers an optional persistent chat reload after a portal skill install', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  const w = await render(
    'skill',
    async (path, init) => {
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [] });
      if (path === 'catalog/actions')
        return json({ installation: { ...f.row, state: 'applied' } }, 202);
      return f.fetch(path, init);
    },
    {
      catalogSession: {
        ownerId: desktopOwner.ownerId,
        generation: 'a'.repeat(64),
        portal: true,
      },
    },
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await w.get('.resource-card-action').trigger('click');
    await flushPromises();
    await vi.advanceTimersByTimeAsync(5000);
    const notice = '.resource-operation-notice';
    expect(w.get(notice).text()).toContain('Reload page');
    await w.get(notice + ' .resource-notice-close').trigger('click');
    expect(w.find(notice).exists()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['applied', 'pending_restart'])(
  'updates the desktop skill card from the %s install response without observing a session',
  async (state) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const f = fixture('skill', { identity: desktopOwner });
    let installed = false;
    const fetch = vi.fn<NonNullable<PanelContext['fetch']>>(
      async (path, init) => {
        if (path === 'catalog/actions') {
          installed = true;
          return json(
            {
              installation: { ...f.row, state },
              reportPending: state === 'applied',
            },
            202,
          );
        }
        if (path === 'catalog/installations')
          return json({
            identity: desktopOwner,
            items: installed ? [{ ...f.row, state: 'applied' }] : [],
          });
        return f.fetch(path, init);
      },
    );
    try {
      const w = await render('skill', fetch, {
        catalogSession: { ownerId: desktopOwner.ownerId },
      });
      const readsBeforeInstall = fetch.mock.calls.filter(
        ([path]) => path === 'catalog/installations',
      ).length;
      const install = w.get('.resource-card-action');
      expect(install.text()).toBe('Install');
      expect(install.element.disabled).toBe(false);
      await install.trigger('click');
      await flushPromises();
      expect(installed).toBe(true);
      expect(w.text()).not.toContain('Reload page');
      expect(w.get('.resource-card-action').text()).toBe(
        state === 'applied' ? 'Installed' : 'Awaiting refresh',
      );
      expect(w.get('.resource-card-action').element.disabled).toBe(true);
      expect(
        fetch.mock.calls.filter(([path]) => path === 'catalog/installations'),
      ).toHaveLength(readsBeforeInstall);
      await vi.advanceTimersByTimeAsync(1000);
      expect(w.get('.resource-card-action').text()).toBe('Installed');
      expect(
        fetch.mock.calls.filter(([path]) => path === 'catalog/installations'),
      ).toHaveLength(
        readsBeforeInstall + (state === 'pending_restart' ? 1 : 0),
      );
      expect(
        fetch.mock.calls.some(([path]) => path === 'catalog/observe'),
      ).toBe(false);
    } finally {
      wrappers.splice(0).forEach((w) => {
        w.element.destroy();
        w.unmount();
      });
      AurigaTeamPanel.clearCatalog({ ownerId: desktopOwner.ownerId });
      vi.useRealTimers();
    }
  },
);

it('shows an installed restart-required result without offering another install', async () => {
  const f = desktopFixture();
  f.row.state = 'pending_restart';
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.get('.resource-card-action').text()).toBe(
    'Installed · restart DSH required',
  );
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
  const slot = w.get('.resource-card .resource-install-progress');
  expect(slot.text()).toContain('restart DSH');
  expect(slot.text()).toContain('reloading the plugin is not sufficient');
  expect(
    (
      slot.element.querySelector(
        '.resource-install-progress-track',
      ) as HTMLElement
    ).hidden,
  ).toBe(true);
});

function pluginUpgradeFixture() {
  const f = desktopFixture();
  const name = '@example/npm-original';
  const installedObservation = {
    state: 'installed',
    installed: true,
    enabled: false,
    version: '1.0.0',
  };
  const offer = {
    upgradeAvailable: true,
    upgradeFromVersion: installedObservation.version,
    packageName: name,
    localObservation: installedObservation,
  };
  const previous = { ...f.version, id: id(40) };
  const version = {
    ...f.version,
    ...offer,
    version: '2.0.0',
    manifest: { ...f.version.manifest, version: '2.0.0' },
  };
  const pack = {
    ...f.pack,
    ...offer,
    market: {
      authorId: id(3),
      version: version.version,
      dshVersionRange: '*',
      description: 'Published package',
      tags: [],
      installationCount: 0,
      starCount: 0,
      starred: false,
    },
  };
  const row = {
    ...f.row,
    state: 'applied',
    pluginObservation: installedObservation,
    resource: {
      ...f.row.resource,
      identity: { ...f.row.resource.identity, versionId: previous.id },
    },
  };
  return { pack, version, previous, row };
}

it.each(['list', 'detail', 'delayed detail', 'after viewing history'] as const)(
  'uses a single native upgrade transaction and progress from %s',
  async (surface) => {
    const { pack, version, previous, row } = pluginUpgradeFixture();
    let installation = row;
    let resolveAction!: (response: Response) => void;
    const actionResponse = new Promise<Response>((resolve) => {
      resolveAction = resolve;
    });
    const select = vi.fn<(input: unknown) => Promise<Response>>(
      () => actionResponse,
    );
    let releaseOldRead!: () => void;
    const oldRead = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    const inspect = vi.fn(async (name: string) => {
      const version = installation.pluginObservation.version;
      if (surface === 'delayed detail' && version === '1.0.0') await oldRead;
      return { name, installed: true, enabled: false, version, components: [] };
    });
    const fetch = async (path: string, init?: RequestInit) => {
      if (path === 'catalog/local-inventory')
        return json({
          localInventory: availableInventory,
          localResources: [
            {
              id: 'plugin:' + pack.packageName,
              name: pack.packageName,
              kind: 'plugin',
              state: 'installed',
              enabled: true,
              version: installation.pluginObservation.version,
            },
          ],
        });
      if (path === 'catalog/installations')
        return json({ identity: desktopOwner, items: [installation] });
      if (path === 'catalog/actions')
        return select(JSON.parse(init!.body as string));
      if (path.includes('/versions?'))
        return json({ items: [version, previous] });
      if (path.endsWith('/versions/' + version.id)) return json(version);
      const items = path.includes('kind=skill') ? [] : [pack];
      return json({ items, total: items.length });
    };
    const w = await render('plugin', fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
      nativePluginManager: {
        inspect,
        setBundleEnabled: vi.fn(),
        setPluginEnabled: vi.fn(),
        removeBundle: vi.fn(),
      },
    });
    expect(w.find('.resource-update-help').exists()).toBe(false);
    if (surface !== 'list') {
      await w.get('.resource-card').trigger('click');
      await flushPromises();
      if (surface === 'delayed detail') expect(inspect).toHaveBeenCalled();
      else expect(w.get('.native-plugin-version').text()).toBe('v1.0.0');
    }
    if (surface === 'after viewing history') {
      await click(w, 'Versions');
      expect(w.find('.resource-detail-actions').exists()).toBe(false);
      expect(
        w.findAll('.resource-version-row button').map((b) => b.text()),
      ).toEqual(['Details', 'Details']);
      await w.get('.resource-version-toggle').trigger('click');
      expect(w.find('.resource-version-row-body').exists()).toBe(true);
      expect(select).not.toHaveBeenCalled();
      await click(w, 'Overview');
    }
    const selector =
      surface === 'list' ? '.resource-card-action' : '.resource-detail-action';
    const button = w.get(selector);
    expect(button.text()).toBe('Update');
    expect(button.element.title).toBe('1.0.0 → 2.0.0');
    expect(button.element.disabled).toBe(false);
    await button.trigger('click');
    // A detached old button and the newly rendered control are both inert.
    await button.trigger('click');
    expect(w.get(selector).element.disabled).toBe(true);
    expect(select).toHaveBeenCalledExactlyOnceWith({
      packageId: pack.id,
      versionId: version.id,
      action: 'install',
      upgrade: true,
      revision: row.installationRevision,
      key: expect.any(String),
    });
    expect(w.get('.resource-install-progress:not([hidden])').text()).toContain(
      'Confirming installation result',
    );
    if (surface === 'after viewing history') {
      await click(w, 'Versions');
      expect(w.find('.resource-detail-actions').exists()).toBe(false);
      expect(w.find('.resource-version-install').exists()).toBe(false);
      await click(w, 'Overview');
    }
    installation = {
      ...row,
      state: surface === 'detail' ? 'applied' : 'pending_restart',
      installationRevision: row.installationRevision + 1,
      pluginObservation: { ...row.pluginObservation, version: version.version },
      resource: {
        ...row.resource,
        identity: {
          ...row.resource.identity,
          versionId: version.id,
          version: version.version,
        },
      },
    };
    resolveAction(json({ accepted: true, installation }, 202));
    await flushPromises();
    if (surface === 'detail') {
      await flushPromises();
      expect(w.get('.resource-detail-actions').text()).toBe('Installed');
    } else
      expect(
        w.get('.resource-install-progress:not([hidden])').text(),
      ).toContain('reloading the plugin is not sufficient');
    expect(w.findAll('button').some((b) => b.text() === 'Update')).toBe(false);
    expect(select).toHaveBeenCalledTimes(1);
    if (surface === 'detail' || surface === 'delayed detail') {
      expect(w.get('.native-plugin-version').text()).toBe('v2.0.0');
      releaseOldRead();
      await flushPromises();
      expect(w.get('.native-plugin-version').text()).toBe('v2.0.0');
    }
  },
);

it('offers overwrite update with confirm for unproven owned local plugins', async () => {
  const { pack, version, row } = pluginUpgradeFixture();
  Object.assign(pack, { upgradeOverwriteConfirm: true as const });
  Object.assign(version, { upgradeOverwriteConfirm: true as const });
  const installation = row;
  const select = vi.fn<(input: unknown) => Promise<Response>>(async () =>
    json(
      {
        accepted: true,
        installation: {
          ...installation,
          state: 'applied',
          pluginObservation: {
            ...installation.pluginObservation,
            version: version.version,
          },
        },
      },
      202,
    ),
  );
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const fetch = async (path: string, init?: RequestInit) => {
    if (path === 'catalog/installations')
      return json({ identity: desktopOwner, items: [installation] });
    if (path === 'catalog/actions')
      return select(JSON.parse(init!.body as string));
    if (path.includes('/versions?')) return json({ items: [version] });
    if (path.endsWith('/versions/' + version.id)) return json(version);
    const items = path.includes('kind=skill') ? [] : [pack];
    return json({ items, total: items.length });
  };
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.find('.resource-update-help').exists()).toBe(false);
  const button = w.get('.resource-card-action');
  expect(button.text()).toBe('Overwrite update');
  expect(button.element.title).toBe('1.0.0 → 2.0.0');
  await button.trigger('click');
  expect(confirm).toHaveBeenCalledOnce();
  expect(select).toHaveBeenCalledExactlyOnceWith({
    packageId: pack.id,
    versionId: version.id,
    action: 'install',
    upgrade: true,
    overwriteFromVersion: '1.0.0',
    revision: row.installationRevision,
    key: expect.any(String),
  });
  confirm.mockRestore();
});

it('cancels overwrite update when the user declines confirm', async () => {
  const { pack, version, row } = pluginUpgradeFixture();
  Object.assign(pack, { upgradeOverwriteConfirm: true as const });
  Object.assign(version, { upgradeOverwriteConfirm: true as const });
  const select = vi.fn();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const fetch = async (path: string, init?: RequestInit) => {
    if (path === 'catalog/installations')
      return json({ identity: desktopOwner, items: [row] });
    if (path === 'catalog/actions') {
      select(JSON.parse(init!.body as string));
      return json({}, 500);
    }
    if (path.includes('/versions?')) return json({ items: [version] });
    if (path.endsWith('/versions/' + version.id)) return json(version);
    const items = path.includes('kind=skill') ? [] : [pack];
    return json({ items, total: items.length });
  };
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  await w.get('.resource-card-action').trigger('click');
  expect(confirm).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it('excludes overwrite upgrades from Update all', async () => {
  useHttpCrypto();
  const verified = pluginUpgradeFixture();
  const verifiedB = pluginUpgradeFixture();
  Object.assign(verifiedB.pack, {
    id: id(301),
    name: '@example/npm-second',
    packageName: '@example/npm-second',
    defaultVersionId: id(304),
  });
  Object.assign(verifiedB.version, {
    id: id(304),
    packageId: id(301),
  });
  Object.assign(verifiedB.row, {
    resource: {
      ...verifiedB.row.resource,
      identity: {
        ...verifiedB.row.resource.identity,
        packageId: id(301),
        versionId: id(340),
      },
    },
  });
  const overwrite = pluginUpgradeFixture();
  Object.assign(overwrite.pack, {
    id: id(201),
    name: '@example/overwrite-plugin',
    packageName: '@example/overwrite-plugin',
    defaultVersionId: id(204),
    upgradeOverwriteConfirm: true as const,
  });
  Object.assign(overwrite.version, {
    id: id(204),
    packageId: id(201),
    upgradeOverwriteConfirm: true as const,
  });
  Object.assign(overwrite.row, {
    resource: {
      ...overwrite.row.resource,
      identity: {
        ...overwrite.row.resource.identity,
        packageId: id(201),
        versionId: id(240),
      },
    },
  });
  const packs = [verified.pack, verifiedB.pack, overwrite.pack];
  const rows = [verified.row, verifiedB.row, overwrite.row];
  const versions = [verified.version, verifiedB.version, overwrite.version];
  type Update = { packageId: string; key: string };
  const select = vi.fn<(input: Update) => Promise<Response>>(async (input) => {
    const pack = packs.find((item) => item.id === input.packageId)!;
    const version = versions.find((item) => item.packageId === pack.id)!;
    const row = rows.find(
      (item) => item.resource.identity.packageId === pack.id,
    )!;
    return json(
      {
        accepted: true,
        installation: {
          ...row,
          state: 'applied',
          pluginObservation: {
            ...row.pluginObservation,
            version: version.version,
          },
        },
      },
      202,
    );
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const fetch = async (path: string, init?: RequestInit) => {
    if (path === 'catalog/installations')
      return json({ identity: desktopOwner, items: rows });
    if (path === 'catalog/actions')
      return select(JSON.parse(init!.body as string));
    if (path.includes('/versions?')) return json({ items: versions });
    for (const version of versions) {
      if (path.endsWith('/versions/' + version.id)) return json(version);
    }
    const items = path.includes('kind=skill') ? [] : packs;
    return json({ items, total: items.length });
  };
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  const updateAll = w.get('.market-update-all');
  expect(updateAll.text()).toBe('Update all (2)');
  expect(
    w
      .findAll('.resource-card-action')
      .map((node) => node.text())
      .filter((label) => label === 'Overwrite update'),
  ).toHaveLength(1);
  await updateAll.trigger('click');
  await flushPromises();
  expect(confirm).not.toHaveBeenCalled();
  expect(select.mock.calls.map(([input]) => input.packageId).sort()).toEqual(
    [verified.pack.id, verifiedB.pack.id].sort(),
  );
  const keys = select.mock.calls.map(([input]) => input.key);
  for (const key of keys) expect(key).toMatch(uuidV4);
  expect(new Set(keys).size).toBe(2);
  confirm.mockRestore();
});

it('hides Update all when only overwrite upgrades remain', async () => {
  const a = pluginUpgradeFixture();
  Object.assign(a.pack, { upgradeOverwriteConfirm: true as const });
  Object.assign(a.version, { upgradeOverwriteConfirm: true as const });
  const b = pluginUpgradeFixture();
  Object.assign(b.pack, {
    id: id(211),
    name: '@example/overwrite-two',
    packageName: '@example/overwrite-two',
    defaultVersionId: id(214),
    upgradeOverwriteConfirm: true as const,
  });
  Object.assign(b.version, {
    id: id(214),
    packageId: id(211),
    upgradeOverwriteConfirm: true as const,
  });
  Object.assign(b.row, {
    resource: {
      ...b.row.resource,
      identity: {
        ...b.row.resource.identity,
        packageId: id(211),
        versionId: id(241),
      },
    },
  });
  const packs = [a.pack, b.pack];
  const rows = [a.row, b.row];
  const fetch = async (path: string) => {
    if (path === 'catalog/installations')
      return json({ identity: desktopOwner, items: rows });
    if (path.includes('/versions?'))
      return json({ items: [a.version, b.version] });
    const items = path.includes('kind=skill') ? [] : packs;
    return json({ items, total: items.length });
  };
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  expect(w.findAll('.resource-card-action')).toHaveLength(2);
  expect(
    w
      .findAll('.resource-card-action')
      .every((node) => node.text().includes('Overwrite')),
  ).toBe(true);
  expect(w.find('.market-update-all').exists()).toBe(false);
});

it.each([
  'missing provenance',
  'missing availability',
  'unknown inventory',
  'disabled package',
  'archived package',
  'same version',
  'downgrade',
  'stale installed version',
  'draft',
] as const)(
  'does not advertise or submit plugin updates with %s',
  async (scenario) => {
    const { pack, version, row } = pluginUpgradeFixture();
    let nativeStatus = 'available';
    if (scenario === 'missing provenance') {
      delete (pack as Partial<typeof pack>).upgradeAvailable;
      delete (version as Partial<typeof version>).upgradeAvailable;
    }
    if (scenario === 'missing availability') {
      delete (pack as Partial<typeof pack>).localObservation;
      delete (version as Partial<typeof version>).localObservation;
    }
    if (scenario === 'unknown inventory') nativeStatus = 'unknown';
    if (scenario === 'disabled package') pack.enabled = false;
    if (scenario === 'archived package')
      Object.assign(pack, { archived: true });
    if (scenario === 'same version')
      pack.market.version = version.version = '1.0.0';
    if (scenario === 'downgrade')
      pack.market.version = version.version = '0.9.0';
    if (scenario === 'draft') {
      version.state = 'draft';
      Object.assign(pack, {
        latestVersion: { versionId: version.id, state: version.state },
      });
    }
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      expect(init?.method).toBe('GET');
      if (path === 'catalog/installations')
        return json({
          identity: desktopOwner,
          items:
            scenario === 'missing availability'
              ? []
              : scenario === 'stale installed version'
                ? [
                    {
                      ...row,
                      pluginObservation: {
                        ...row.pluginObservation,
                        version: '3.0.0',
                      },
                    },
                  ]
                : [row],
          localInventory: { plugins: nativeStatus, skills: 'available' },
        });
      if (path.includes('/versions?')) return json({ items: [version] });
      if (path.endsWith('/versions/' + version.id)) return json(version);
      const items = path.includes('kind=skill') ? [] : [pack];
      return json({ items, total: items.length });
    });
    const w = await render('plugin', fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    const check = () =>
      expect(
        w
          .findAll('button')
          .some((button) =>
            (scenario === 'missing availability' ||
            scenario === 'unknown inventory'
              ? ['Update']
              : ['Update', 'Install', 'Install this exact version']
            ).includes(button.text()),
          ),
      ).toBe(false);
    check();
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    check();
    await click(w, 'Versions');
    check();
    expect(fetch.mock.calls.every(([path]) => path !== 'catalog/actions')).toBe(
      true,
    );
  },
);

it('shows indeterminate accessible progress within an applying plugin card', async () => {
  const f = desktopFixture();
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  const slot = w.get('.resource-card .resource-install-progress');
  expect(slot.text()).toContain('Confirming installation result');
  expect(
    slot.element.querySelector('.resource-install-progress-track'),
  ).toBeTruthy();
  expect(
    slot.element.querySelector('.resource-install-progress-bar'),
  ).toBeTruthy();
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
  expect(w.get('.resource-card-action').text()).toBe('Installing…');
  expect(
    (w.get('.resource-card-action').element as HTMLButtonElement).disabled,
  ).toBe(true);
});

it('hides idle plugin progress on Mine for already-installed cards', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  Object.assign(f.row, {
    pluginObservation: { state: 'installed', installed: true, enabled: true },
  });
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  w.element.showTab('mine');
  await flushPromises();
  const slots = w.findAll('.resource-card .resource-install-progress');
  expect(slots.length).toBeGreaterThan(0);
  expect(slots.every((slot) => (slot.element as HTMLElement).hidden)).toBe(
    true,
  );
});

it('updates plugin progress in place without remounting the card', async () => {
  const f = desktopFixture();
  const catalogSession = { ownerId: desktopOwner.ownerId };
  const w = await render('plugin', f.fetch, { catalogSession });
  expect(w.get('.resource-card-action').text()).toBe('Installing…');
  const live = (
    AurigaTeamPanel as unknown as {
      desktopCatalogs: WeakMap<object, DesktopCatalog>;
    }
  ).desktopCatalogs.get(catalogSession)!;
  const versionId = f.pack.defaultVersionId!;
  // Establish active operation first so later phase/attempt ticks do not
  // flip isTrackingPlugin and remount the card.
  live.pluginOperation = {
    packageId: f.pack.id,
    versionId,
    phase: 'downloading',
    attempt: { index: 1, total: 2 },
  };
  for (const listener of live.listeners) listener();
  await flushPromises();
  const card = w.get('.resource-card').element as HTMLElement;
  const detail = w.get('.resource-card-detail-btn')
    .element as HTMLButtonElement;
  detail.focus();
  expect(w.element.shadowRoot?.activeElement).toBe(detail);
  expect(w.get('.resource-install-progress span').text()).toContain('1/2');
  live.pluginOperation = {
    packageId: f.pack.id,
    versionId,
    phase: 'verifying',
    attempt: { index: 2, total: 2 },
  };
  for (const listener of live.listeners) listener();
  await flushPromises();
  expect(w.get('.resource-card').element).toBe(card);
  expect(w.get('.resource-card-detail-btn').element).toBe(detail);
  expect(w.element.shadowRoot?.activeElement).toBe(detail);
  expect(w.get('.resource-install-progress span').text()).toContain('2/2');
});

it('remounts a queued plugin card so Install becomes Installing', async () => {
  const active = desktopFixture();
  const waiting = {
    ...active.pack,
    id: id(20),
    name: 'Queued plugin',
    defaultVersionId: id(21),
    market: {
      authorId: id(3),
      version: '1.0.0',
      dshVersionRange: '^4.0.0',
      description: 'Waiting in queue',
      tags: [],
      installationCount: 0,
      starCount: 0,
      starred: false,
    },
  };
  const catalogSession = { ownerId: desktopOwner.ownerId };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes('catalog/packages?')) {
      if (path.includes('kind=skill')) return json({ items: [], total: 0 });
      return json({ items: [active.pack, waiting], total: 2 });
    }
    if (path === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [{ ...active.row, state: 'applied' }],
        sharedAvailable: true,
      });
    return active.fetch(path, init);
  });
  const w = await render('plugin', fetch, { catalogSession });
  expect(w.findAll('.resource-card')).toHaveLength(2);
  const queuedSel = `.resource-card[data-package-id="${waiting.id}"]`;
  expect(w.get(`${queuedSel} .resource-card-action`).text()).toBe('Install');
  const live = (
    AurigaTeamPanel as unknown as {
      desktopCatalogs: WeakMap<object, DesktopCatalog>;
    }
  ).desktopCatalogs.get(catalogSession)!;
  live.pluginOperation = {
    packageId: active.pack.id,
    versionId: active.pack.defaultVersionId!,
    phase: 'downloading',
    queued: [waiting.id],
  };
  for (const listener of live.listeners) listener();
  await flushPromises();
  const action = w.get(`${queuedSel} .resource-card-action`)
    .element as HTMLButtonElement;
  expect(action.textContent).toBe('Installing…');
  expect(action.disabled).toBe(true);
  expect(w.get(`${queuedSel} .resource-install-progress span`).text()).toBe(
    'Queued for installation',
  );
  // Dequeue into the active operation: button must stay Installing, not flip
  // back to a clickable Install while phase text still advances.
  live.pluginOperation = {
    packageId: waiting.id,
    versionId: waiting.defaultVersionId!,
    phase: 'installing_dependencies',
  };
  for (const listener of live.listeners) listener();
  await flushPromises();
  const activeAction = w.get(`${queuedSel} .resource-card-action`)
    .element as HTMLButtonElement;
  expect(activeAction.textContent).toBe('Installing…');
  expect(activeAction.disabled).toBe(true);
  expect(w.get(`${queuedSel} .resource-install-progress span`).text()).toBe(
    'Installing dependencies',
  );
});

it.each([
  ['verification', 'signature_invalid', 'Verification failed'],
  ['download', 'platform_unreachable', 'Download failed'],
  [undefined, 'signature_invalid', 'Verification failed'],
  ['verification', 'state_conflict', 'Install failed'],
])(
  'shows %s/%s install failure on the card instead of unknown and offers retry',
  async (stage, reason, headline) => {
    const f = desktopFixture();
    const failed = f.row as typeof f.row & {
      pluginFailure: { reason: string; trace_id: string; stage?: string };
      pluginObservation: { state: 'unknown' };
    };
    failed.state = 'failed';
    failed.pluginFailure = {
      reason,
      trace_id: 'a'.repeat(32),
      ...(stage ? { stage } : {}),
    };
    failed.pluginObservation = { state: 'unknown' };
    const w = await render('plugin', f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
      locale: 'en',
    });
    expect(w.text()).toContain(headline);
    // Market card keeps a compact status pill instead of dumping the full error notice wall.
    const alertPill = w.get('.resource-card-alert');
    expect(alertPill.text()).toContain(headline);
    const action = w.get('.resource-card-action');
    expect(action.text()).toBe('Retry');
    expect((action.element as HTMLButtonElement).disabled).toBe(false);
    expect(action.text()).not.toBe('Status unconfirmed');
    expect(action.text()).not.toBe('Unknown');
    // Opening details shows the full localized failure explanation.
    await alertPill.trigger('click');
    await flushPromises();
    if (reason === 'signature_invalid')
      expect(w.text()).toContain(
        'Signature, digest, revocation or expiry checks failed',
      );
    else if (reason === 'platform_unreachable')
      expect(w.text()).toContain('Cannot reach the platform');
    else expect(w.text()).toContain('installation state changed');
    // Go back to market card and verify Retry triggers catalog/actions.
    await w.get('.resource-detail-back').trigger('click');
    await flushPromises();
    await w.get('.resource-card-action').trigger('click');
    await flushPromises();
    expect(f.requests.some(({ path }) => path === 'catalog/actions')).toBe(
      true,
    );
  },
);

it('keeps plugin retry after switching Skills then All', async () => {
  const f = desktopFixture();
  const failed = f.row as typeof f.row & {
    pluginFailure: { reason: string; trace_id: string; stage: string };
    pluginObservation: { state: 'unknown' };
  };
  failed.state = 'failed';
  failed.pluginFailure = {
    reason: 'signature_invalid',
    trace_id: 'a'.repeat(32),
    stage: 'verification',
  };
  failed.pluginObservation = { state: 'unknown' };
  const w = await render('plugin', f.fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
    locale: 'en',
  });
  expect(w.get('.resource-card-action').text()).toBe('Retry');
  await click(w, 'Skills');
  await flushPromises();
  await click(w, 'All');
  await flushPromises();
  const action = w.get('.resource-card-action');
  expect(action.text()).toBe('Retry');
  expect((action.element as HTMLButtonElement).disabled).toBe(false);
  await action.trigger('click');
  await flushPromises();
  expect(f.requests.some(({ path }) => path === 'catalog/actions')).toBe(true);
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
    await w.get('.resource-card-action').trigger('click');
    await flushPromises();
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
      expect(w.get('.resource-read-notice [role="alert"]').text()).toContain(
        'do not resubmit installs',
      );
      expect(w.text()).not.toContain('Background synchronization');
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
  await w.get('.resource-card-action').trigger('click');
  await flushPromises();
  expect(complete).toBeDefined();
  await click(w, 'My resources');
  expect(actionSignal?.aborted).toBe(false);
  complete!(json({ accepted: true, installation: f.row }, 202));
  await flushPromises();
  expect(w.text()).toContain(f.pack.name);
  expect(w.text()).toContain('Status unconfirmed');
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
      await w.get('.resource-card-action').trigger('click');
      await flushPromises();
      const r = f.requests.find((r) => r.path === 'catalog/actions')!;
      expect(JSON.parse(String(r.init?.body))).toMatchObject({
        packageId: f.pack.id,
        versionId: f.version.id,
        revision: 0,
        action: 'install',
      });
      expect(r.init?.headers).toMatchObject({ 'x-auriga-catalog': '1' });
      expect(w.get('.resource-card-action').text()).toBe('Installing…');
      expect(w.text()).not.toContain('Select version');
    });
    it('shows list metadata without old levels or version picker', async () => {
      const f = fixture(kind);
      const w = await render(kind, f.fetch);
      expect(w.text()).not.toContain('Example author');
      expect(w.text()).not.toMatch(/\bL[0-4]\b/);
      expect(w.text()).not.toContain('Select version');
      expect(w.text()).not.toContain('Not installed');
      expect(w.text()).not.toContain('未安装');
      expect(w.get('.resource-card-action').text()).toBe('Installing…');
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
        ).toBe(false);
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
      expect(w.text()).toContain('syncing shared resources');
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
      const packs = Array.from({ length: 49 }, (_, index) => ({
        ...f.pack,
        id: id(20 + index),
        name: `Paged ${kind} ${index + 1}`,
      }));
      const w = await render(kind, async (p, i) => {
        if (!p.includes('catalog/packages?')) return f.fetch(p, i);
        const params = new URLSearchParams(p.slice(p.indexOf('?') + 1));
        const page = Number(params.get('page') ?? '1');
        const limit = Number(params.get('limit'));
        const start = (page - 1) * limit;
        return json({
          items: packs.slice(start, start + limit),
          total: packs.length,
        });
      });
      expect(w.text()).toContain('Paged ' + kind + ' 1');
      expect(w.find('[aria-label="Pagination"]').exists()).toBe(true);
      expect(w.text()).toContain('1–48 of 49');
      await click(w, 'Next page');
      expect(w.text()).toContain('Paged ' + kind + ' 49');
      expect(w.text()).toContain('49–49 of 49');
      await click(w, 'Refresh');
      expect(w.text()).toContain('Paged ' + kind + ' 49');
      expect(w.text()).toContain('49–49 of 49');

      const pageSize = 'select[aria-label="Page size"]';
      w.get(pageSize).element.value = '100';
      await w.get(pageSize).trigger('change');
      await flushPromises();
      expect(w.findAll('.resource-card')).toHaveLength(49);
      w.get(pageSize).element.value = '24';
      await w.get(pageSize).trigger('change');
      await flushPromises();
      expect(w.findAll('.resource-card')).toHaveLength(24);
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
    it('retains in-flight work on detachment and aborts it on destroy', async () => {
      let signal: AbortSignal | undefined;
      const w = await render(kind, async (_p, i) => {
        signal = i?.signal ?? undefined;
        return new Promise<Response>(() => {});
      });
      w.unmount();
      expect(signal?.aborted).toBe(false);
      w.element.destroy();
      expect(signal?.aborted).toBe(true);
    });
    it('rejects malformed policy notices', async () => {
      const f = fixture(kind, { blockedPersonalPlugins: [{ name: 'bad' }] });
      const w = await render(kind, f.fetch);
      expect(w.find('[role="alert"]').exists()).toBe(true);
    });
    it('uses the host catalog without invoking the legacy member port', async () => {
      const f = fixture(kind);
      const old = { list: vi.fn(), apply: vi.fn() };
      const w = await render(kind, f.fetch, {
        mode: 'connect',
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
    expect(button.text()).toBe(state === 'installed' ? 'Installed' : 'Install');
    expect((button.element as HTMLButtonElement).disabled).toBe(
      state === 'installed',
    );
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    await click(w, 'Versions');
    expect(
      w
        .findAll('button')
        .some((b) => b.text() === 'Install this exact version'),
    ).toBe(false);
    expect(w.find('.resource-detail-actions').exists()).toBe(false);
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
    await click(w, 'My resources');
    if (state === 'installed') {
      expect(w.findAll('.resource-card')).toHaveLength(1);
      expect(w.find('.resource-card-status').exists()).toBe(false);
    } else {
      expect(w.get('.resource-card-status').text()).toBe(
        state === 'not_installed' ? 'Not installed' : 'Status unconfirmed',
      );
    }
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
  {
    state: 'removed',
    observation: undefined,
    label: 'Install',
  },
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
    ).toBe(label !== 'Install');
    await click(w, 'My resources');
    if (state === 'removed') {
      expect(w.findAll('.cards .resource-card')).toHaveLength(0);
    } else {
      expect(
        w.get('.resource-kind-version .resource-card-version').text(),
      ).toBe(observation?.version ?? '—');
      expect(w.get('.resource-card-status').text()).toBe(
        state === 'pending_restart' ? 'Restart DSH required' : 'Disabled',
      );
    }
    expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(false);
  },
);

it('reattaching the same market panel keeps search, scroll and the open detail', async () => {
  const f = desktopFixture();
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: { ownerId: desktopOwner.ownerId },
    fetch: f.fetch,
  });
  try {
    await flushPromises();
    const search = w.get('input[type="search"]');
    await search.setValue('Example');
    await flushSearch();
    const cards = w.get('.cards').element;
    cards.scrollTop = 71;
    cards.dispatchEvent(new Event('scroll'));
    const requests = f.requests.length;
    w.unmount();
    document.body.append(w.element);
    await flushPromises();
    expect(w.get('input[type="search"]').element).toBe(search.element);
    expect(search.element.value).toBe('Example');
    expect(w.get('.cards').element).toBe(cards);
    expect(cards.scrollTop).toBe(71);
    expect(f.requests.slice(requests).map(({ path }) => path)).toEqual([
      'catalog/local-inventory',
    ]);

    await w.get('.resource-card').trigger('click');
    await flushPromises();
    const detail = w.get('.resource-detail').element;
    const detailText = detail.textContent;
    detail.scrollTop = 42;
    detail.dispatchEvent(new Event('scroll'));
    w.unmount();
    document.body.append(w.element);
    await flushPromises();
    expect(w.get('.resource-detail').text()).toBe(detailText);
    expect(w.get('.resource-detail').element.scrollTop).toBe(42);
    w.element.destroy();
    expect(w.find('.resource-detail').exists()).toBe(false);
    expect(w.element.context).toBeUndefined();
  } finally {
    w.element.destroy();
    w.unmount();
  }
});

it('shows the new vote immediately and reloads the current server order after a star', async () => {
  const f = desktopFixture();
  const market = {
    authorId: id(3),
    version: '1.0.0',
    dshVersionRange: '^4.0.0',
    displayName: { en: 'Example plugin', 'zh-CN': '示例插件' },
    description: { en: 'Example plugin', 'zh-CN': '示例插件' },
    tags: [],
    installationCount: 0,
    starCount: 2,
    starred: false,
  };
  const first: SkillPackage = {
    ...f.pack,
    kind: 'plugin',
    visibility: 'tenant',
    groupIds: [],
    createdAt: '2026-12-01T00:00:00Z',
    defaultVersionId: null,
    market,
  };
  const second = { ...first, id: id(88), name: 'Second plugin' };
  const ranked = {
    ...second,
    market: { ...market, starCount: 3, starred: true },
  };
  const query = {
    page: 2,
    pageSize: 12,
    kind: 'plugin' as const,
    search: '',
    sort: 'starCount' as const,
  };
  let reads = 0;
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/star')) return json({ starCount: 3, starred: true });
    if (path.startsWith('catalog/packages?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      expect(params.get('sort')).toBe('starCount');
      expect(params.get('page')).toBe('2');
      if (++reads === 1)
        return json({ items: [first, second], total: 14, page: 2 });
      await hold;
      return json({ items: [ranked, first], total: 14, page: 2 });
    }
    return f.fetch(path, init);
  });
  const catalog = new DesktopCatalog(fetch, { ownerId: desktopOwner.ownerId });
  try {
    await catalog.refresh(undefined, query);
    const counts = () =>
      catalog.pageFor(query)?.packages.map((p) => p.market?.starCount);
    expect(counts()).toEqual([2, 2]);
    const writing = catalog.star(second);
    await flushPromises();
    expect(counts()).toEqual([2, 3]);
    expect(reads).toBe(2);
    finish();
    await writing;
    expect(counts()).toEqual([3, 2]);
  } finally {
    finish();
    catalog.dispose();
  }
});

it('falls back to clickable Install when plugin state is failed without pluginFailure (e.g. after uninstall/clear)', async () => {
  const f = desktopFixture();
  f.row.state = 'failed';
  const w = await render(
    'plugin',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [
                { ...f.row, pluginObservation: { state: 'not_installed' } },
              ],
              localInventory: { plugins: 'available', skills: 'available' },
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const action = w.get('.resource-card-action');
  expect(action.text()).toBe('Install');
  expect((action.element as HTMLButtonElement).disabled).toBe(false);
  await action.trigger('click');
  await flushPromises();
  expect(f.requests.some((r) => r.path === 'catalog/actions')).toBe(true);
});

it('shows Installed instead of Retry when a plugin is already installed locally but failed activation', async () => {
  const f = desktopFixture();
  f.row.state = 'failed';
  const w = await render(
    'plugin',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [
                {
                  ...f.row,
                  pluginFailure: {
                    reason: 'plugin_activation_failed',
                    stage: 'plugin',
                    trace_id: 'a'.repeat(32),
                    detail: 'TypeError: boot failed',
                  },
                  pluginObservation: {
                    state: 'installed',
                    installed: true,
                    enabled: true,
                    version: f.version.version,
                  },
                },
              ],
              localInventory: { plugins: 'available', skills: 'available' },
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const action = w.get('.resource-card-action');
  expect(action.text()).toBe('Installed');
  expect((action.element as HTMLButtonElement).disabled).toBe(true);
  expect(w.find('.resource-card-alert').exists()).toBe(true);
});

it('shows plugin install progress bar when applying even if pluginObservation is not_installed', async () => {
  const f = desktopFixture();
  f.row.state = 'applying';
  const w = await render(
    'plugin',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [
                {
                  ...f.row,
                  pluginObservation: { state: 'not_installed' },
                },
              ],
              localInventory: { plugins: 'available', skills: 'available' },
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const slot = w.get('.resource-card .resource-install-progress')
    .element as HTMLElement;
  expect(slot.hidden).toBe(false);
  expect(
    (slot.querySelector('.resource-install-progress-track') as HTMLElement)
      .hidden,
  ).toBe(false);
});

it('keeps already-installed plugin fenced when native localInventory is unknown (no dead Install click)', async () => {
  const f = desktopFixture();
  f.row.state = 'applied';
  const w = await render(
    'plugin',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [
                {
                  ...f.row,
                  pluginObservation: {
                    state: 'installed',
                    installed: true,
                    enabled: true,
                    version: f.version.version,
                  },
                },
              ],
              localInventory: { plugins: 'unknown', skills: 'available' },
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const action = w.get('.resource-card-action');
  expect(action.text()).toBe('Installed');
  expect((action.element as HTMLButtonElement).disabled).toBe(true);
});

it('falls back to Install for skills when local skill inventory is unknown', async () => {
  const f = fixture('skill', { identity: desktopOwner });
  const w = await render(
    'skill',
    (path, init) =>
      path === 'catalog/installations'
        ? Promise.resolve(
            json({
              identity: desktopOwner,
              items: [],
              localInventory: { plugins: 'available', skills: 'unknown' },
            }),
          )
        : f.fetch(path, init),
    { catalogSession: { ownerId: desktopOwner.ownerId } },
  );
  const action = w.get('.resource-card-action');
  expect(action.text()).toBe('Install');
  expect((action.element as HTMLButtonElement).disabled).toBe(false);
});

it('shares search and type controls while filtering my resources locally', async () => {
  const f = fixture('plugin');
  const inventory = {
    localInventory: availableInventory,
    localResources: [
      {
        id: 'plugin:alpha',
        kind: 'plugin',
        name: 'alpha',
        state: 'installed',
        enabled: true,
      },
      {
        id: 'plugin:beta',
        kind: 'plugin',
        name: 'beta',
        state: 'installed',
        enabled: false,
      },
      {
        id: 'skill:gamma',
        kind: 'skill',
        name: 'gamma',
        state: 'installed',
        enabled: true,
        provider: 'private',
      },
      {
        id: 'skill:delta',
        kind: 'skill',
        name: 'delta',
        state: 'installed',
        enabled: true,
      },
    ],
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/local-inventory') return json(inventory);
    if (path === 'catalog/installations')
      return json({
        identity: desktopOwner,
        items: [],
        sharedAvailable: true,
        ...inventory,
      });
    return f.fetch(path, init);
  });
  const w = mountPanel();
  wrappers.push(w);
  w.element.setAttribute('tabs', 'host');
  w.element.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    fetch,
    catalogSession: { ownerId: desktopOwner.ownerId },
  };
  w.element.showTab('mine');
  const titles = () => w.findAll('.resource-card h3').map((n) => n.text());
  await vi.waitFor(() => expect(titles()).toEqual(['alpha', 'beta']));
  expect(w.find('.resource-kind-tab').exists()).toBe(false);
  expect(w.findAll('.resource-card-status').map((n) => n.text())).toEqual([
    '已停用',
  ]);
  expect(
    w.findAll('.market-toolbar .market-kind-filter').map((n) => n.text()),
  ).toEqual(['插件', '技能']);
  const search = w.get('.market-search input');
  expect(search.element.getAttribute('aria-label')).toBe('搜索我的资源…');
  search.element.focus();
  search.element.value = 'beta';
  search.element.dispatchEvent(new InputEvent('input', { isComposing: true }));
  expect(titles()).toHaveLength(2);
  await search.trigger('compositionend');
  expect(titles()).toEqual(['beta']);
  expect(w.element.shadowRoot!.activeElement).toBe(search.element);
  search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(titles()).toHaveLength(2);
  const status = '[data-menu="status"] > button';
  const filter = async (label: string) => {
    await w.get(status).trigger('click');
    await w
      .findAll('[role="option"]')
      .find((option) => option.text() === label)!
      .trigger('click');
    expect(w.get(status).text()).toBe(label);
  };
  await filter('已停用');
  expect(titles()).toEqual(['beta']);
  expect(w.get('.market-count').text()).toBe('共 1 个资源');
  await filter('已启用');
  expect(titles()).toEqual(['alpha']);
  await w.get('[data-kind="skill"].market-kind-filter').trigger('click');
  await vi.waitFor(() => expect(titles()).toEqual(['delta', 'gamma']));
  expect(w.text()).not.toContain('新建私有技能');
  expect(w.findAll('button').some((button) => button.text() === '编辑')).toBe(
    true,
  );
  expect(w.find('.resource-doctor-btn').exists()).toBe(true);
  await filter('本地自建');
  expect(titles()).toEqual(['gamma']);
  expect(
    fetch.mock.calls.some(([path]) => path.startsWith('catalog/packages?')),
  ).toBe(false);
  w.element.showTab('market');
  await vi.waitFor(() =>
    expect(w.find('.market-chrome .market-search input').exists()).toBe(true),
  );
  expect(w.find('.market-kind-filter').exists()).toBe(false);
  await w.get('[data-menu="kind"] > button').trigger('click');
  expect(
    w.findAll('[data-menu="kind"] [role="option"]').map((n) => n.text()),
  ).toEqual(['所有', '插件', '技能']);
  expect(w.find('.resource-doctor-btn').exists()).toBe(false);
});

it.each(['skill', 'plugin'] as const)(
  'keeps ordinary %s installation labels only in the market',
  async (kind) => {
    const f = fixture(kind, { identity: desktopOwner });
    if (kind === 'plugin')
      Object.assign(f.row, {
        pluginObservation: {
          state: 'installed',
          version: '1.0.0',
          enabled: true,
        },
      });
    f.row.state = 'applied';
    const w = await render(kind, f.fetch, {
      locale: 'zh-CN',
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    expect(w.get('.resource-card-action').text()).toBe('已安装');
    w.element.showTab('mine');
    await vi.waitFor(() => expect(w.findAll('.resource-card')).toHaveLength(1));
    expect(w.get('.resource-card-version').text()).toBe('1.0.0');
    expect(w.find('.resource-card-status').exists()).toBe(false);
    expect(w.get('.resource-card').text()).not.toContain('已安装');
    await w.get('.resource-card-detail-btn').trigger('click');
    await vi.waitFor(() =>
      expect(w.find('.resource-detail-hero').exists()).toBe(true),
    );
    expect(w.get('.resource-detail-hero').text()).not.toContain('已安装');
    await click(w, '版本记录');
    expect(w.get('.resource-version-row').text()).not.toContain('已安装');
    expect(w.get('.resource-version-row').text()).toContain('当前版本');
    expect(w.find('.resource-version-install').exists()).toBe(false);
  },
);

it('distinguishes installed plugin builds with equal version precedence', async () => {
  const f = fixture('plugin', { identity: desktopOwner });
  const local = '1.0.0+build.2';
  f.row.state = 'applied';
  f.row.resource.identity.version = local;
  f.version.version = local;
  f.version.manifest.version = local;
  Object.assign(f.row, {
    pluginObservation: { state: 'installed', version: local, enabled: true },
  });
  const other = {
    ...f.version,
    id: id(91),
    version: '1.0.0+build.1',
    manifest: { ...f.version.manifest, version: '1.0.0+build.1' },
  };
  const fetch = async (path: string, init?: RequestInit) =>
    path.includes('/versions?')
      ? json({ items: [other, f.version] })
      : f.fetch(path, init);
  const w = await render('plugin', fetch, {
    catalogSession: { ownerId: desktopOwner.ownerId },
  });
  w.element.showTab('mine');
  await vi.waitFor(() =>
    expect(w.find('.resource-card-detail-btn').exists()).toBe(true),
  );
  await w.get('.resource-card-detail-btn').trigger('click');
  await flushPromises();
  await click(w, 'Versions');
  const rows = w.findAll('.resource-version-row');
  expect(rows).toHaveLength(2);
  const current = rows.filter((row) => row.text().includes('Current version'));
  expect(current).toHaveLength(1);
  expect(current[0]?.element?.querySelector('strong')?.textContent).toBe(local);
  expect(w.find('.resource-version-install').exists()).toBe(false);
});

it.each([
  ['plugin', 'plugin_install_disk_full', 'Clean orphan cache'],
  ['skill', 'apply_failed', 'Clear stale failures'],
] as const)(
  'keeps %s repair controls in the overview and out of history',
  async (kind, reason, repair) => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    const f = fixture(kind, { identity: desktopOwner });
    f.row.state = 'failed';
    Object.assign(f.row, {
      [kind + 'Failure']: { reason, trace_id: 'a'.repeat(32) },
    });
    const w = await render(kind, f.fetch, {
      catalogSession: { ownerId: desktopOwner.ownerId },
    });
    await w.get('.resource-card').trigger('click');
    await flushPromises();
    expect(w.get('.resource-detail-main').text()).toContain(repair);
    await click(w, 'Versions');
    expect(
      w.findAll('.resource-version-row button').map((b) => b.text()),
    ).toEqual(['Details']);
    await w.get('.resource-version-toggle').trigger('click');
    expect(
      w.findAll('.resource-version-row button').map((b) => b.text()),
    ).toEqual(['Hide']);
    expect(
      f.requests.some(
        ({ path }) => path === 'catalog/repair' || path === 'catalog/actions',
      ),
    ).toBe(false);
    await click(w, 'Overview');
    expect(w.get('.resource-detail-main').text()).toContain(repair);
  },
);

it.each([false, true])(
  'filters market by primary/secondary category and tag, desktop=%s',
  async (desktop) => {
    const f = desktopFixture();
    const categories = [
      { id: 'office', zh: '办公', en: 'Office', icon: '📄' },
      { id: 'dev', zh: '研发', en: 'Development', icon: '' },
    ];
    const categoryOptions = categories.map((item, index) => ({
      ...item,
      count: index + 1,
    }));
    const queries: URLSearchParams[] = [];
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('catalog/packages?') && path.includes('page=')) {
        const params = new URLSearchParams(path.split('?')[1]);
        queries.push(params);
        if (params.get('kind') === 'skill')
          return json({
            items: [],
            total: 0,
            categoryOptions: categoryOptions.map((row) => ({
              ...row,
              count: 0,
            })),
          });
        const item = {
          ...f.pack,
          categories,
          localizedTags: { en: ['Code'], 'zh-CN': ['代码'] },
        };
        const tags = params.has('category') ? ['Code'] : ['Code', 'Sheets'];
        return json({
          items: [item],
          total: 1,
          categoryOptions,
          tagOptions: { en: tags, 'zh-CN': ['代码'] },
        });
      }
      return f.fetch(path, init);
    });
    const w = await render(
      'plugin',
      fetch,
      desktop ? { catalogSession: { ownerId: desktopOwner.ownerId } } : {},
    );
    await vi.waitFor(() =>
      expect(w.findAll('.resource-category')).toHaveLength(2),
    );
    expect(w.get('.market-category-filter[value="dev"]').text()).toBe(
      'Development',
    );
    await w.findAll('.resource-category')[1].trigger('click');
    await flushPromises();
    expect(queries.at(-1)?.get('category')).toBe('dev');
    expect(queries.at(-1)?.get('page')).toBe('1');
    await w.get('[data-menu="tag"] > button').trigger('click');
    expect(w.get('[data-menu="tag"]').text()).not.toContain('Sheets');
    await w.get('[data-menu="tag"] > button').trigger('click');
    await w
      .get('.resource-tags button:not(.resource-category)')
      .trigger('click');
    await flushPromises();
    expect(queries.at(-1)?.get('tag')).toBe('Code');
    expect(queries.at(-1)?.get('category')).toBe('dev');
    await w.get('.market-category-filter[value="office"]').trigger('click');
    await flushPromises();
    expect(queries.at(-1)?.get('category')).toBe('office');
    expect(queries.at(-1)?.has('tag')).toBe(false);
    w.element.context = { ...w.element.context, locale: 'zh-CN' };
    await flushPromises();
    expect(w.get('.market-category-filter[aria-pressed="true"]').text()).toBe(
      '办公',
    );
    kindButton(w, '技能').click();
    await flushPromises();
    expect(queries.at(-1)?.get('category')).toBe('office');
    expect(
      w.findAll('.market-category-filter').map((item) => item.text()),
    ).toEqual(['全部']);
    expect(
      w.find('.market-category-filter[aria-pressed="true"]').exists(),
    ).toBe(false);
    expect(w.text()).toContain('没有符合条件的资源');
    await w.get('.market-clear').trigger('click');
    await flushPromises();
    expect(w.get('.market-clear').element.hidden).toBe(true);
    const typeButton = w.get('[data-menu="kind"] > button');
    expect(typeButton.text()).toBe('所有');
    expect(typeButton.element.getAttribute('aria-label')).toBe(
      '资源类型：所有',
    );
    expect(w.get('.market-category-filter[aria-pressed="true"]').text()).toBe(
      '全部',
    );
  },
);
