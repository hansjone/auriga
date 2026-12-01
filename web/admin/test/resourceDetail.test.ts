import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import { adminApi } from '../src/admin/api';
import {
  resourceCatalogApi as api,
  type CatalogPackage,
  type CatalogVersion,
} from '../src/admin/resourceCatalogApi';
import ResourceDetailView from '../src/views/resources/ResourceDetailView.vue';

const version: CatalogVersion = {
  id: 'v1',
  packageId: 'p1',
  kind: 'skill',
  version: '1.0.0',
  digest: 'sha256:' + 'a'.repeat(64),
  state: 'draft',
  revision: 1,
  createdAt: '2026-11-12T00:00:00Z',
  manifestDownloadPath:
    '/api/resource/v1/catalog/packages/p1/versions/v1/manifest',
  risk: {
    level: 'r1',
    minimumLevel: 'r1',
    requiredReviewers: 1,
    requiredSecurityReviewers: 0,
  },
  manifest: {
    schemaVersion: 1,
    kind: 'skill',
    name: 'sample-skill',
    version: '1.0.0',
    description: 'Example skill',
    author: { displayName: 'Author' },
    license: 'MIT',
    permissions: {
      tools: ['terminal'],
      outboundHosts: ['example.com'],
      dataAccess: ['workspace_read'],
    },
    runtimes: [],
    artifacts: [
      {
        id: 'payload',
        role: 'payload',
        digest: 'sha256:' + 'b'.repeat(64),
        sizeBytes: 20,
        mediaType: 'application/gzip',
        os: 'any',
        arch: 'any',
      },
    ],
    signature: { mode: 'detached', algorithm: 'Ed25519' },
    skill: {
      entry: 'SKILL.md',
      contentProfile: 'text-only',
      dshVersionRange: '*',
    },
  },
};

const pack: CatalogPackage = {
  id: 'p1',
  tenantId: 'tenant',
  kind: 'skill',
  name: 'sample-skill',
  ownerId: 'author',
  visibility: 'tenant',
  groupIds: [],
  revision: 1,
  enabled: true,
  defaultVersionId: 'v1',
  createdAt: version.createdAt,
  latestVersion: {
    versionId: 'v1',
    version: '1.0.0',
    state: 'draft',
    displayName: { en: 'Example skill', 'zh-CN': '示例技能' },
    description: { en: 'Example skill', 'zh-CN': '示例技能' },
    createdAt: version.createdAt,
  },
};

const views: ReturnType<typeof mount>[] = [];

afterEach(() => {
  views.splice(0).forEach((v) => v.unmount());
  vi.restoreAllMocks();
});

async function setup() {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    member: { id: 'reviewer' },
    tenant: { id: 'tenant' },
    permissions: ['resource.packages.read', 'resource.versions.review'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(api, 'get').mockResolvedValue({ data: pack, etag: '"1"' });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [version] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/resources/skills/packages/:packageId',
        component: ResourceDetailView,
        props: true,
      },
      { path: '/resources/skills', component: { template: '<div />' } },
      { path: '/resources/plugins', component: { template: '<div />' } },
      { path: '/resources/tools', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/skills/packages/p1?version=v1');
  const view = mount(ResourceDetailView, {
    props: { kind: 'skill', packageId: 'p1' },
    global: {
      plugins: [router, createAurigaI18n('zh-CN')],
      stubs: { RouterLink: true },
    },
  });
  views.push(view);
  await flushPromises();
  return view;
}

it('loads independent resource detail with structured permissions and version select', async () => {
  const view = await setup();
  expect(view.text()).toContain('sample-skill');
  expect(view.text()).toContain('Example skill');
  expect(view.find('[data-testid="resource-version-select"]').exists()).toBe(
    true,
  );
  expect(view.get('[data-testid="catalog-permissions"]').text()).toContain(
    'terminal',
  );
  expect(view.get('[data-testid="catalog-permissions"]').text()).toContain(
    'example.com',
  );
  expect(view.get('[data-testid="catalog-permissions"]').text()).toContain(
    '读取工作区',
  );
  expect(view.text()).toContain('不等于平台已授予权限');
});

it('archives a published package after loading lifecycle impact', async () => {
  const publishedVersion: CatalogVersion = { ...version, state: 'published' };
  const publishedPack: CatalogPackage = { ...pack, archived: false };
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    member: { id: 'publisher' },
    tenant: { id: 'tenant' },
    permissions: [
      'resource.packages.read',
      'resource.versions.review',
      'resource.versions.publish',
    ],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(api, 'get').mockResolvedValue({ data: publishedPack, etag: '"1"' });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [publishedVersion] });
  const impactSpy = vi.spyOn(api, 'impact').mockResolvedValue({
    packageId: 'p1',
    versionId: null,
    publishedVersionCount: 1,
    assignmentCount: 2,
    requiredAssignmentCount: 1,
    defaultAssignmentCount: 1,
    optionalAssignmentCount: 0,
    installationCount: 3,
  });
  const archiveSpy = vi.spyOn(api, 'archivePackage').mockResolvedValue({
    ...publishedPack,
    archived: true,
    enabled: false,
    defaultVersionId: null,
    revision: 2,
  });

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/resources/skills/packages/:packageId',
        component: ResourceDetailView,
        props: true,
      },
      { path: '/resources/skills', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/skills/packages/p1?version=v1');
  const view = mount(ResourceDetailView, {
    props: { kind: 'skill', packageId: 'p1' },
    global: {
      plugins: [router, createAurigaI18n('zh-CN')],
      stubs: { RouterLink: true },
    },
  });
  views.push(view);
  await flushPromises();

  await view.get('[data-testid="detail-archive-package"]').trigger('click');
  await flushPromises();
  expect(impactSpy).toHaveBeenCalledWith('p1', undefined);
  expect(view.get('[data-testid="archive-impact"]').text()).toContain('2');

  await view.get('[data-testid="archive-reason"]').setValue('retire old skill');
  await view.get('[data-testid="archive-pkg-confirm"]').trigger('click');
  await flushPromises();
  expect(archiveSpy).toHaveBeenCalledWith(
    'p1',
    { reason: 'retire old skill', cascade: true },
    '"1"',
    expect.any(String),
  );
  expect(view.text()).toContain('已归档');
});

it('allows author to delete unpublished draft package', async () => {
  const draftPack: CatalogPackage = {
    ...pack,
    ownerId: 'author',
    enabled: false,
    defaultVersionId: null,
    archived: false,
  };
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    member: { id: 'author' },
    tenant: { id: 'tenant' },
    permissions: ['resource.packages.read', 'resource.packages.upload'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(api, 'get').mockResolvedValue({ data: draftPack, etag: '"1"' });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [version] });
  const deletePkgSpy = vi
    .spyOn(api, 'deletePackage')
    .mockResolvedValue(undefined);

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/resources/skills/packages/:packageId',
        component: ResourceDetailView,
        props: true,
      },
      { path: '/resources/skills', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/skills/packages/p1?version=v1');
  const view = mount(ResourceDetailView, {
    props: { kind: 'skill', packageId: 'p1' },
    global: {
      plugins: [router, createAurigaI18n('zh-CN')],
      stubs: { RouterLink: true },
    },
  });
  views.push(view);
  await flushPromises();

  await view.get('[data-testid="detail-delete-package"]').trigger('click');
  await flushPromises();
  await view.get('[data-testid="delete-pkg-confirm"]').trigger('click');
  await flushPromises();
  expect(deletePkgSpy).toHaveBeenCalledWith('p1', '"1"', expect.any(String));
  expect(router.currentRoute.value.path).toBe('/resources/skills');
});
