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
