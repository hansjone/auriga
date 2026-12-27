import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import WorkflowUnavailableView from '../src/views/WorkflowUnavailableView.vue';
import { adminApi } from '../src/admin/api';
import { navigation } from '../src/admin/navigation';
import { resourceCatalogApi } from '../src/admin/resourceCatalogApi';
import { apiClient } from '../src/api';
import { router } from '../src/router';
import ResourceCenterView from '../src/views/resources/ResourceCenterView.vue';

let view: VueWrapper | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
  vi.restoreAllMocks();
});

function memoryRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: router.options.routes,
  });
}

async function open(path: string, permissions: string[]) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions,
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  const routes = memoryRouter();
  await routes.push(path);
  view = mount(RouterView, {
    global: {
      plugins: [routes, createAurigaI18n('en')],
      stubs: { AdminLayout: { template: '<RouterView />' } },
    },
  });
  await flushPromises();
  return { routes, view };
}

it('opens the plugin and skill directories and review queues via the catalog', async () => {
  const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
  const { routes, view } = await open('/resources', [
    'resource.packages.read',
    'resource.versions.review',
  ]);
  expect(routes.currentRoute.value.path).toBe('/resources/plugins');
  expect(
    view.findAll('[aria-current="page"]').map((n) => n.attributes('href')),
  ).toContain('/resources/plugins');
  expect(get).toHaveBeenCalledTimes(1);
  await routes.push('/resources/skills');
  await flushPromises();
  expect(
    view.findAll('[aria-current="page"]').map((n) => n.attributes('href')),
  ).toContain('/resources/skills');
  expect(get).toHaveBeenCalledTimes(2);
  await routes.push('/resources/plugins/review');
  await flushPromises();
  expect(get).toHaveBeenCalledTimes(3);
  await routes.push('/resources/review?kind=skill');
  await flushPromises();
  expect(routes.currentRoute.value.path).toBe('/resources/skills/review');
  expect(
    view.findAll('[aria-current="page"]').map((n) => n.attributes('href')),
  ).toContain('/resources/skills/review');
  expect(get.mock.calls.map(([path]) => path)).toEqual([
    '/api/resource/v1/catalog/packages?kind=plugin&limit=20',
    '/api/resource/v1/catalog/packages?kind=skill&limit=20',
    '/api/resource/v1/admin/catalog/review?kind=plugin&limit=20',
    '/api/resource/v1/admin/catalog/review?kind=skill&limit=20',
  ]);
});

it('requires review permission before loading the review queue', async () => {
  const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
  const { view } = await open('/resources/plugins/review', [
    'resource.packages.read',
  ]);
  expect(view.text()).toContain('Permission denied');
  expect(get).not.toHaveBeenCalled();
});

it('keeps every resource phase and its phase-first redirect', async () => {
  const routes = memoryRouter();
  for (const kind of ['plugins', 'skills']) {
    for (const phase of ['', '/review', '/published', '/distribution']) {
      const path = `/resources/${kind}${phase}`;
      await routes.push(path);
      const to = routes.currentRoute.value;
      expect(to.path).toBe(path);
      expect(to.matched.at(-1)?.components?.default).toBe(ResourceCenterView);
    }
    for (const phase of ['review', 'published', 'distribution']) {
      await routes.push(
        `/resources/${phase}${kind === 'skills' ? '?kind=skill' : ''}`,
      );
      expect(routes.currentRoute.value.path).toBe(
        `/resources/${kind}/${phase}`,
      );
    }
  }
});

it('resolves independent review workbench routes', async () => {
  const routes = memoryRouter();
  for (const kind of ['plugins', 'skills'] as const) {
    const to = routes.resolve(`/resources/${kind}/reviews/review-1`);
    expect(to.name || to.matched.at(-1)?.components?.default).toBeTruthy();
    expect(to.matched.at(-1)?.path).toContain('reviews/:reviewId');
  }
});

it('keeps concurrent catalog detail response ETags isolated', async () => {
  const meta = document.createElement('meta');
  meta.name = 'auriga-access-mode';
  meta.content = 'domain';
  document.head.append(meta);
  const response = (etag: string) =>
    Response.json({}, { headers: { ETag: etag } });
  let respondFirst!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    respondFirst = resolve;
  });
  vi.spyOn(globalThis, 'fetch')
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(response('"second"'));
  try {
    const pendingFirst = resourceCatalogApi.get('first');
    const second = await resourceCatalogApi.get('second');
    respondFirst(response('"first"'));
    expect(second.etag).toBe('"second"');
    expect((await pendingFirst).etag).toBe('"first"');
  } finally {
    meta.remove();
  }
});

it('keeps the eight primary groups and existing management links', () => {
  expect(navigation).toHaveLength(8);
  for (const path of [
    '/members',
    '/runtime/agents',
    '/runtime/devices',
    '/groups',
    '/invitations',
    '/roles',
    '/providers',
    '/settings',
  ]) {
    expect(
      router.resolve(path).matched.at(-1)?.components?.default,
    ).toBeTruthy();
  }
});

it('does not mount an old controller or forward old parameters on a fresh site', async () => {
  const routes = memoryRouter();
  for (const path of [
    '/quotas',
    '/runtime/headquarters',
    '/runtime/maintenance',
    '/instances/migration',
    '/instances',
    '/nodes',
    '/ops/lifecycle',
  ]) {
    await routes.push(path + '?panel=migration');
    expect(routes.currentRoute.value.meta.missing).toBe(true);
    expect(routes.currentRoute.value.matched.at(-1)?.components?.default).toBe(
      WorkflowUnavailableView,
    );
  }
  await routes.push('/members/old?panel=migration');
  expect(routes.currentRoute.value.fullPath).toBe('/members');
});

it('exposes installation requests in governance and guards direct links', async () => {
  const path = '/resources/install-requests';
  expect(
    navigation
      .find((item) => item.path === '/resources')
      ?.children.map(([url]) => url),
  ).toContain(path);
  const get = vi.spyOn(apiClient, 'get');
  const { view } = await open(path, ['resource.versions.review']);
  expect(view.text()).toContain('Permission denied');
  expect(view.get('a[aria-current="page"]').attributes('href')).toBe(path);
  expect(get).not.toHaveBeenCalled();
});

it('resolves every menu entry to a page without a placeholder', async () => {
  const routes = memoryRouter();
  const paths = navigation.flatMap((item) => [
    item.path,
    ...item.children.map(([path]) => path),
  ]);
  expect(paths).not.toContain('/resources/tools');
  for (const path of new Set(paths)) {
    await routes.push(path);
    const route = routes.currentRoute.value;
    expect(route.meta.missing, path).not.toBe(true);
    const page = route.matched.at(-1)?.components?.default;
    expect(page, path).toBeTruthy();
    expect(page, path).not.toBe(WorkflowUnavailableView);
  }
});

it('redirects retired bookmarks to working tabs and removes the tools tab', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
  const { routes, view } = await open('/resources/tools?obsolete=1#old', [
    'resource.packages.read',
  ]);
  expect(routes.currentRoute.value.fullPath).toBe('/resources/plugins');
  expect(view.text()).toContain('The Tools page has been removed');
  expect(view.find('a[href="/resources/tools"]').exists()).toBe(false);
  await routes.push('/resources/skills');
  await flushPromises();
  expect(view.text()).not.toContain('The Tools page has been removed');
  const modelRoutes = memoryRouter();
  await modelRoutes.push('/models/providers-legacy?panel=pools');
  expect(modelRoutes.currentRoute.value.fullPath).toBe(
    '/models/manage?panel=providers',
  );
});

it('links alert results and notification channels for authorized users', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [], available: true });
  const { routes, view } = await open('/ops/alerts', [
    'ops.alerts.read',
    'ops.notifications.read',
  ]);
  await view.get('a[href="/ops/notifications"]').trigger('click');
  await flushPromises();
  expect(routes.currentRoute.value.path).toBe('/ops/notifications');
  expect(view.get('a[href="/ops/alerts"]').text()).toBe('Alerts & errors');
});
