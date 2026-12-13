import { afterEach, expect, it } from 'vitest';
import { mountPanel, flushPromises, type NativeWrapper } from './native-host';
import { AurigaTeamPanel } from '../src';
const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const scope = { ownerId: id(3), generation: 'review-tests' };
let wrapper: NativeWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  AurigaTeamPanel.clearCatalog(scope);
});

it('shows owner pending-review metadata and never offers an enabled installation', async () => {
  const version = {
    id: id(4),
    packageId: id(2),
    kind: 'plugin',
    version: '1.2.3',
    state: 'pending_review',
    authorName: 'Uploader',
    authorDepartment: 'Research',
    createdAt: '2026-11-30T00:00:00Z',
    manifest: {
      kind: 'plugin',
      name: 'Pending upload',
      version: '1.2.3',
      description: 'Complete pending description',
      plugin: { packageName: '@example/pending', dshVersionRange: '*' },
      permissions: {},
    },
  };
  const pack = {
    id: id(2),
    tenantId: id(1),
    ownerId: id(3),
    kind: 'plugin',
    name: 'Pending upload',
    enabled: true,
    defaultVersionId: null,
    revision: 1,
    latestVersion: {
      versionId: version.id,
      version: version.version,
      state: version.state,
      description: version.manifest.description,
      authorName: version.authorName,
      authorDepartment: version.authorDepartment,
      createdAt: version.createdAt,
    },
  };
  wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: scope,
    fetch: async (path) => {
      if (path === 'catalog/installations')
        return Response.json({
          identity: { ownerId: id(3), tenantId: id(1) },
          items: [],
          sharedAvailable: true,
        });
      if (path.includes('/versions?'))
        return Response.json({ items: [version] });
      if (path.endsWith('/versions/' + version.id))
        return Response.json(version);
      const items = path.includes('kind=skill') ? [] : [pack];
      return Response.json({ items, total: items.length });
    },
  });
  await flushPromises();
  await wrapper.get('[data-menu="kind"] > button').trigger('click');
  const plugins = wrapper
    .findAll('[data-menu="kind"] [role=option]')
    .find((b) => b.text() === 'Plugins');
  await plugins!.trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('Complete pending description');
  expect(wrapper.get('.resource-card').text()).not.toContain('Uploader');
  expect(wrapper.get('.resource-card').text()).not.toContain('Research');
  expect(wrapper.text()).toContain('pending review');
  const blocked = wrapper
    .findAll('button')
    .find((b) => b.text().includes('Not installable'));
  expect(blocked).toBeDefined();
  expect((blocked!.element as HTMLButtonElement).disabled).toBe(true);
  expect(wrapper.text()).not.toContain('Unknown');
});

it('lists manually installed local resources even without platform installation records', async () => {
  wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    catalogSession: scope,
    fetch: async (path) =>
      Response.json(
        path === 'catalog/installations'
          ? {
              identity: { ownerId: id(3), tenantId: id(1) },
              items: [],
              sharedAvailable: true,
              localResources: [
                {
                  id: '@manual/plugin',
                  name: 'Manual disabled plugin',
                  kind: 'plugin',
                  state: 'installed',
                  version: '4.0.0',
                  enabled: false,
                  provider: 'manual',
                },
              ],
              localInventory: { plugins: 'available', skills: 'available' },
            }
          : { items: [], total: 0 },
      ),
  });
  await flushPromises();
  const mine = wrapper
    .findAll('button')
    .find((b) => b.text() === 'My resources');
  await mine!.trigger('click');
  await flushPromises();
  const plugins = wrapper.findAll('button').find((b) => b.text() === 'Plugins');
  await plugins!.trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('Manual disabled plugin');
  expect(wrapper.text()).toContain('Disabled');
  expect(wrapper.text()).toContain('4.0.0');
  expect(wrapper.text()).not.toContain('Source: manual');
  expect(wrapper.text()).not.toContain('No shared');
  expect(wrapper.text()).not.toContain('No installed');
});

it.each([
  [undefined, 'Installed · Version unconfirmed'],
  ['0.9.0', 'Newer market version · 0.9.0 → 1.0.0'],
])(
  'never offers blind installation for locally present version %s',
  async (localVersion, label) => {
    const pack = {
      id: id(2),
      tenantId: id(1),
      ownerId: id(3),
      kind: 'plugin',
      name: 'Existing manual plugin',
      enabled: true,
      defaultVersionId: id(4),
      revision: 1,
      localObservation: {
        state: 'installed',
        installed: true,
        version: localVersion,
      },
      market: {
        authorId: id(3),
        version: '1.0.0',
        dshVersionRange: '*',
        description: 'Published package',
        tags: [],
        installationCount: 0,
        starCount: 0,
        starred: false,
      },
    };
    wrapper = mountPanel({
      mode: 'connect',
      protocol: 1,
      locale: 'en',
      catalogSession: scope,
      fetch: async (path) =>
        Response.json(
          path === 'catalog/installations'
            ? {
                identity: { ownerId: id(3), tenantId: id(1) },
                items: [],
                sharedAvailable: true,
              }
            : {
                items: path.includes('kind=skill') ? [] : [pack],
                total: path.includes('kind=skill') ? 0 : 1,
              },
        ),
    });
    await flushPromises();
    await wrapper.get('[data-menu="kind"] > button').trigger('click');
    const plugins = wrapper
      .findAll('[data-menu="kind"] [role=option]')
      .find((b) => b.text() === 'Plugins');
    await plugins!.trigger('click');
    await flushPromises();
    if (localVersion) {
      const summary = wrapper.get('.resource-update-help > summary');
      expect(summary.text()).toBe(`${label} · How to update`);
      expect(wrapper.find('.resource-card-action').exists()).toBe(false);
    } else {
      const action = wrapper.get('.resource-card-action');
      expect(action.text()).toBe(label);
      expect(action.element.disabled).toBe(true);
    }
    expect(wrapper.text()).toContain('Published');
  },
);
