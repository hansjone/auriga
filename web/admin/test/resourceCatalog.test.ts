import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import { taxonomyApi } from '../src/admin/resourceTaxonomy';
import { adminApi } from '../src/admin/api';
import {
  resourceCatalogApi as api,
  type CatalogVersion,
  type CatalogReview,
} from '../src/admin/resourceCatalogApi';
import {
  reviewStats,
  publicationReady,
  riskOptions,
} from '../src/admin/resourceCatalogPolicy';
import { tarText, boundedBytes } from '../src/admin/resourceSkillPreview';
import * as preview from '../src/admin/resourceSkillPreview';
import * as uploadHelpers from '../src/admin/resourceUploadParser';
import * as stepUp from '../src/admin/stepUp';
import Catalog from '../src/views/resources/ResourceCatalogView.vue';
import Workbench from '../src/views/resources/ResourceReviewWorkbenchView.vue';

const v: CatalogVersion = {
  id: 'v1',
  packageId: 'p1',
  kind: 'skill',
  version: '1.0.0',
  digest: 'sha256:' + 'a'.repeat(64),
  state: 'pending_review',
  revision: 2,
  createdAt: '2026-11-12T00:00:00Z',
  manifestDownloadPath:
    '/api/resource/v1/catalog/packages/p1/versions/v1/manifest',
  risk: {
    level: 'r2',
    minimumLevel: 'r2',
    requiredReviewers: 2,
    requiredSecurityReviewers: 1,
  },
  manifest: {
    schemaVersion: 1,
    kind: 'skill',
    name: 'sample-skill',
    version: '1.0.0',
    displayName: { en: 'Sample skill', 'zh-CN': '示例技能' },
    description: { en: 'Example', 'zh-CN': '示例' },
    author: { displayName: 'Author' },
    license: 'MIT',
    permissions: { tools: ['terminal'], outboundHosts: [], dataAccess: [] },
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
const r: CatalogReview = {
  reviewId: 'review-1',
  categoryIds: ['office'],
  authorId: 'author',
  version: v,
  revision: 4,
  status: 'pending',
  decisions: [],
};
const record = (
  reviewerId: string,
  role: 'general' | 'security' = 'general',
) => ({
  reviewerId,
  role,
  decision: 'approve' as const,
  reason: 'Checked',
  versionRevision: 2,
  digest: v.digest,
  createdAt: v.createdAt,
});
const stubs = {
  RouterLink: true,
  ActionConfirm: {
    props: ['message'],
    template:
      '<button v-if="message" data-testid="confirm" @click="$emit(\'confirm\')">Confirm</button>',
  },
};
const views: ReturnType<typeof mount>[] = [];
async function openUploadDialog(view: ReturnType<typeof mount>) {
  const button = view
    .findAll('button')
    .find(
      (b) =>
        b.text().includes('上传') || b.text().toLowerCase().includes('upload'),
    );
  expect(button, 'upload action').toBeTruthy();
  await button!.trigger('click');
  await flushPromises();
}
async function openDecision(
  view: ReturnType<typeof mount>,
  action: 'approve' | 'publish' | 'submit' | 'withdraw' | 'revoke',
) {
  if (action === 'approve') {
    await view.get('[data-testid="catalog-approve"]').trigger('click');
  } else if (action === 'publish') {
    await view.get('[data-testid="catalog-publish"]').trigger('click');
  } else if (action === 'submit') {
    const button = view.findAll('button').find((b) => b.text() === '送审');
    expect(button, 'submit action').toBeTruthy();
    await button!.trigger('click');
  } else {
    const label = action === 'withdraw' ? '下架' : '紧急撤销';
    const button = view.findAll('button').find((b) => b.text() === label);
    expect(button, label).toBeTruthy();
    await button!.trigger('click');
  }
  await flushPromises();
}
async function confirmDecision(
  view: ReturnType<typeof mount>,
  reason: string,
  extras?: { role?: string },
) {
  if (extras?.role) {
    await view.get('[data-testid="catalog-role"]').setValue(extras.role);
  }
  await view.get('[data-testid="catalog-reason"]').setValue(reason);
  await view.get('.resource-decision-form').trigger('submit');
  await flushPromises();
}
function member(id = 'reviewer', security = false, onlyPublish = false) {
  vi.spyOn(taxonomyApi, 'read').mockResolvedValue({
    revision: 1,
    categories: [
      {
        id: 'office',
        zh: '文档办公',
        en: 'Office',
        enabled: true,
        icon: '',
        sort: 10,
      },
      {
        id: 'design',
        zh: '设计',
        en: 'Design',
        enabled: true,
        icon: '',
        sort: 20,
      },
    ],
    tags: [],
    packages: [
      {
        id: 'p1',
        name: 'Sample skill',
        kind: 'skill',
        categoryIds: ['design'],
        localizedTags: { en: [], 'zh-CN': [] },
      },
    ],
  });
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    member: { id },
    tenant: { id: 'tenant' },
    permissions: onlyPublish
      ? ['resource.versions.publish']
      : [
          'resource.packages.read',
          'resource.packages.upload',
          'resource.versions.submit',
          'resource.versions.review',
          ...(security ? ['resource.versions.security_review'] : []),
          'resource.versions.publish',
          'resource.distributions.manage',
        ],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
}
function setup(
  phase: 'directory' | 'review' | 'published' | 'distribution' = 'review',
  locale: 'en' | 'zh-CN' = 'zh-CN',
  memberId = 'reviewer',
  security = false,
  onlyPublish = false,
) {
  member(memberId, security, onlyPublish);
  vi.spyOn(api, 'assignments').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'reviews').mockResolvedValue({ items: [r] });
  vi.spyOn(api, 'review').mockResolvedValue({ data: r, etag: '"review-tag"' });
  vi.spyOn(api, 'version').mockResolvedValue({
    data: v,
    etag: '"version-tag"',
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      {
        path: '/resources/:kind/packages/:packageId',
        component: { template: '<div />' },
      },
      {
        path: '/resources/:kind/reviews/:reviewId',
        component: Workbench,
        props: true,
      },
      {
        path: '/resources/:kind/review',
        component: { template: '<div />' },
      },
    ],
  });
  const view = mount(Catalog, {
    props: { phase },
    global: { plugins: [router, createAurigaI18n(locale)], stubs },
  });
  views.push(view);
  return view;
}
function setupWorkbench(
  locale: 'en' | 'zh-CN' = 'zh-CN',
  memberId = 'reviewer',
  reviewData: CatalogReview = r,
  security = false,
  onlyPublish = false,
) {
  member(memberId, security, onlyPublish);
  vi.spyOn(api, 'review').mockResolvedValue({
    data: reviewData,
    etag: '"review-tag"',
  });
  vi.spyOn(api, 'version').mockResolvedValue({
    data: reviewData.version,
    etag: '"version-tag"',
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      {
        path: '/resources/:kind/review',
        component: { template: '<div />' },
      },
      {
        path: '/resources/:kind/reviews/:reviewId',
        component: Workbench,
        props: true,
      },
    ],
  });
  const view = mount(Workbench, {
    props: {
      kind: reviewData.version.kind === 'plugin' ? 'plugin' : 'skill',
      reviewId: reviewData.reviewId,
    },
    global: { plugins: [router, createAurigaI18n(locale)], stubs },
  });
  views.push(view);
  return view;
}
afterEach(() => {
  views.splice(0).forEach((v) => v.unmount());
  vi.restoreAllMocks();
});

it('requires a primary category for approval and sends distinct choices in order', async () => {
  const view = setupWorkbench('en', 'reviewer', { ...r, categoryIds: [] });
  const decide = vi.spyOn(api, 'decide').mockResolvedValue(r);
  await flushPromises();
  await openDecision(view, 'approve');
  await confirmDecision(view, 'Checked');
  expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
  const primary = view.get('[data-testid="primary-category"]');
  const secondary = view.get('[data-testid="secondary-category"]');
  await primary.setValue('design');
  await secondary.setValue('office');
  await primary.setValue('office');
  expect((secondary.element as HTMLSelectElement).value).toBe('');
  await secondary.setValue('design');
  await confirmDecision(view, 'Checked');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[0]?.[1]).toMatchObject({
    categoryIds: ['office', 'design'],
  });
});

it('loads reviewId detail, exact preconditions and command risk floor; text stays inert', async () => {
  const view = setupWorkbench();
  vi.spyOn(api, 'artifact').mockResolvedValue({} as Response);
  vi.spyOn(preview, 'archivePreviewWithMeta').mockResolvedValue({
    files: [
      { path: 'SKILL.md', text: '<script>alert(1)</script>\nrun terminal' },
    ],
    truncated: false,
  });
  const decide = vi.spyOn(api, 'decide').mockResolvedValue(r);
  await flushPromises();
  expect(api.review).toHaveBeenCalledWith('review-1');
  await openDecision(view, 'approve');
  expect(
    view.findAll('[data-testid="catalog-risk"] option').map((n) => n.text()),
  ).toEqual(['R2', 'R3']);
  await confirmDecision(view, 'Checked');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(decide).toHaveBeenCalledWith(
    'review-1',
    {
      decision: 'approve',
      categoryIds: ['office'],
      reason: 'Checked',
      role: 'general',
      riskLevel: 'r2',
      versionRevision: 2,
      digest: v.digest,
    },
    '"review-tag"',
    expect.any(String),
  );
  const button = view.findAll('button').find((b) => b.text() === '文本预览')!;
  await button.trigger('click');
  await flushPromises();
  expect(view.get('[data-testid="skill-text"]').text()).toContain('<script>');
  expect(view.find('script').exists()).toBe(false);
});
it('rejects author review and publication in the component', async () => {
  const view = setupWorkbench('zh-CN', 'author');
  await flushPromises();
  expect(view.text()).toContain('作者不能审核或发布自己的版本');
  expect(view.find('[data-testid="catalog-approve"]').exists()).toBe(false);
  expect(
    view.get('[data-testid="catalog-publish"]').attributes('disabled'),
  ).toBeDefined();
  expect(view.find('[data-testid="catalog-reason"]').exists()).toBe(false);
});
it('opens an independent review workbench route from the review list', async () => {
  const view = setup('review');
  const router = view.vm.$.appContext.config.globalProperties.$router;
  await flushPromises();
  await view.get('[data-testid="catalog-review"]').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe(
    '/resources/skills/reviews/review-1',
  );
});
it('counts distinct current non-author reviewers and enforces security duty', () => {
  const approved = {
    ...r,
    status: 'approved' as const,
    version: { ...v, state: 'approved' as const },
    decisions: [record('a')],
  };
  expect(publicationReady(approved, 'publisher')).toBe(false);
  expect(
    publicationReady(
      { ...approved, decisions: [record('a'), record('b')] },
      'publisher',
    ),
  ).toBe(false);
  expect(
    publicationReady(
      { ...approved, decisions: [record('a'), record('a', 'security')] },
      'publisher',
    ),
  ).toBe(false);
  expect(
    publicationReady(
      { ...approved, decisions: [record('a'), record('author', 'security')] },
      'publisher',
    ),
  ).toBe(false);
  expect(
    publicationReady(
      {
        ...approved,
        decisions: [
          record('a'),
          { ...record('b', 'security'), digest: 'different' },
        ],
      },
      'publisher',
    ),
  ).toBe(false);
  expect(
    publicationReady(
      { ...approved, decisions: [record('a'), record('b', 'security')] },
      'publisher',
    ),
  ).toBe(true);
  expect(riskOptions(r)).toEqual(['r2', 'r3']);
});
it('blocks the publish control until the full quorum is available', async () => {
  const approved = {
    ...r,
    status: 'approved' as const,
    version: { ...v, state: 'approved' as const },
    decisions: [record('a'), record('b', 'security')],
  };
  const view = setupWorkbench('zh-CN', 'reviewer', approved);
  const publish = vi.spyOn(api, 'publish').mockResolvedValue(v);
  await flushPromises();
  expect(
    view.get('[data-testid="catalog-publish"]').attributes('disabled'),
  ).toBeUndefined();
  await openDecision(view, 'publish');
  await confirmDecision(view, 'Publish');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(publish).toHaveBeenCalledWith(
    'p1',
    'v1',
    'Publish',
    '"2"',
    expect.any(String),
  );
});
it('allows a corrected vote after a definitive validation rejection and bounds its reason', async () => {
  const view = setupWorkbench();
  const decide = vi
    .spyOn(api, 'decide')
    .mockRejectedValueOnce(
      new ApiError({
        status: 400,
        code: 'common.invalid_argument',
        title: 'Invalid',
      }),
    )
    .mockResolvedValue(r);
  await flushPromises();
  await openDecision(view, 'approve');
  expect(view.get('[data-testid=catalog-reason]').attributes('maxlength')).toBe(
    '1024',
  );
  await confirmDecision(view, 'Rejected reason');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(view.text()).not.toContain('继续原请求');
  await openDecision(view, 'approve');
  await confirmDecision(view, 'Corrected reason');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[1]?.[1].reason).toBe('Corrected reason');
  expect(decide.mock.calls[1]?.[3]).not.toBe(decide.mock.calls[0]?.[3]);
});

it('refreshes membership after a denied security vote and does not retry it as general review', async () => {
  const view = setupWorkbench('zh-CN', 'reviewer', r, true);
  const decide = vi
    .spyOn(api, 'decide')
    .mockRejectedValueOnce(
      new ApiError({ status: 403, code: 'common.forbidden', title: 'Denied' }),
    );
  await flushPromises();
  await openDecision(view, 'approve');
  await confirmDecision(view, 'Checked', { role: 'security' });
  member();
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(view.text()).not.toContain('继续原请求');
  expect(decide).toHaveBeenCalledOnce();
  await openDecision(view, 'approve');
  expect(
    view.find('[data-testid=catalog-role] option[value=security]').exists(),
  ).toBe(false);
  expect(view.get('[data-testid=catalog-role]').element).toHaveProperty(
    'value',
    'general',
  );
});

it.each(['published', 'withdrawn', 'deprecated'] as const)(
  'opens a %s management row directly with publish-only access, without member reads',
  async (state) => {
    const view = await openPublisher({ ...signedRow, state }, true);
    expect(api.version).not.toHaveBeenCalled();
    expect(api.review).not.toHaveBeenCalled();
    expect(view.find('[role=alert]').exists()).toBe(false);
    expect(view.text()).toContain('紧急撤销');
    expect(view.find('[data-testid=catalog-publish]').exists()).toBe(false);
    if (state === 'published') {
      const withdraw = vi
        .spyOn(api, 'withdraw')
        .mockResolvedValue({ ...signedRow, state: 'withdrawn', revision: 4 });
      await openDecision(view, 'withdraw');
      await confirmDecision(view, 'Retire');
      await view.get('[data-testid=confirm]').trigger('click');
      await flushPromises();
      expect(withdraw).toHaveBeenCalledWith(
        'p1',
        'v1',
        'withdrawn',
        'Retire',
        '"3"',
        expect.any(String),
      );
    }
  },
);

it('requires refresh after ETag conflict and retains identical retry after uncertain failure', async () => {
  const view = setupWorkbench();
  const decide = vi
    .spyOn(api, 'decide')
    .mockRejectedValueOnce(new Error('Network'))
    .mockRejectedValueOnce(
      new ApiError({
        status: 412,
        title: 'Conflict',
        code: 'common.precondition_failed',
      }),
    );
  await flushPromises();
  await openDecision(view, 'approve');
  await confirmDecision(view, 'Checked');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  const retry = view.findAll('button').find((b) => b.text() === '继续原请求')!;
  await retry.trigger('click');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[1]).toEqual(decide.mock.calls[0]);
  expect(view.text()).toContain('数据已变化');
});
it('keeps assignment rules without direct installation on old instances', async () => {
  const view = setup('distribution');
  await flushPromises();
  expect(api.assignments).toHaveBeenCalled();
  expect(view.find('[data-testid="assignment-create"]').exists()).toBe(true);
  expect(view.find('[data-testid="distribution-sub-records"]').exists()).toBe(
    false,
  );
  expect(view.find('[data-testid="distribute-create"]').exists()).toBe(false);
});
type CatalogPackageForTest = Awaited<ReturnType<typeof api.get>>['data'];
it('rejects preview traversal, links, invalid UTF-8 and oversized streams', async () => {
  const tar = (name: string, type = '0', byte = 65) => {
    const b = new Uint8Array(2048);
    b.set(new TextEncoder().encode(name));
    b.set(new TextEncoder().encode('00000000001\0'), 124);
    b[156] = type.charCodeAt(0);
    b[512] = byte;
    return b;
  };
  expect(tarText(tar('SKILL.md'))).toEqual([{ path: 'SKILL.md', text: 'A' }]);
  expect(() => tarText(tar('../SKILL.md'))).toThrow();
  expect(() => tarText(tar('SKILL.md', '2'))).toThrow();
  expect(() => tarText(tar('SKILL.md', '0', 255))).toThrow();
  await expect(
    boundedBytes(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(21 * 1024 * 1024));
          c.close();
        },
      }),
    ),
  ).rejects.toThrow('Preview budget');

  const bigTar = (tail: string) => {
    const body = 'a'.repeat(300 * 1024) + tail;
    const bodyBytes = new TextEncoder().encode(body);
    const padded = Math.ceil(bodyBytes.length / 512) * 512;
    const buf = new Uint8Array(512 + padded + 1024);
    buf.set(new TextEncoder().encode('scripts/big.py'));
    buf.set(
      new TextEncoder().encode(
        bodyBytes.length.toString(8).padStart(11, '0') + '\0',
      ),
      124,
    );
    buf[156] = 48;
    buf.set(bodyBytes, 512);
    return buf;
  };
  const a = tarText(bigTar('ONE'))[0]!;
  const b = tarText(bigTar('TWO'))[0]!;
  expect(a.truncated).toBe(true);
  expect(b.truncated).toBe(true);
  expect(a.text).toBe(b.text);
  expect(a.contentHash).not.toBe(b.contentHash);
});

it('renders truncated tail diff notice in review comparison when visible prefix matches', async () => {
  const view = setupWorkbench();
  vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...v, id: 'v0', version: '0.9.0' },
    etag: '"1"',
  });
  vi.spyOn(api, 'artifact').mockResolvedValue({} as Response);
  const spy = vi.spyOn(preview, 'archivePreviewWithMeta');
  spy.mockResolvedValueOnce({
    files: [
      {
        path: 'scripts/big.py',
        text: 'same-prefix',
        sizeBytes: 300000,
        truncated: true,
        contentHash: 'aaaaaaaaaaaaaaaa',
      },
    ],
    truncated: false,
  });
  spy.mockResolvedValueOnce({
    files: [
      {
        path: 'scripts/big.py',
        text: 'same-prefix',
        sizeBytes: 300000,
        truncated: true,
        contentHash: 'bbbbbbbbbbbbbbbb',
      },
    ],
    truncated: false,
  });
  await flushPromises();
  await view.get('[data-testid="catalog-compare-id"]').setValue('v0');
  await view.get('[data-testid="catalog-compare"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('截断预览外内容已变更');
});

it('treats plugin and skill R1 the same and keeps R2 quorum when level is raised', () => {
  const pluginR1 = {
    ...r,
    version: {
      ...v,
      kind: 'plugin' as const,
      state: 'approved' as const,
      risk: {
        level: 'r1' as const,
        minimumLevel: 'r1' as const,
        requiredReviewers: 1,
        requiredSecurityReviewers: 0,
      },
    },
    status: 'approved' as const,
    decisions: [record('a')],
  };
  expect(riskOptions(pluginR1)).toEqual(['r1', 'r2', 'r3']);
  expect(publicationReady(pluginR1, 'publisher')).toBe(true);
  const pluginR2 = {
    ...pluginR1,
    version: {
      ...pluginR1.version,
      risk: {
        level: 'r2' as const,
        minimumLevel: 'r1' as const,
        requiredReviewers: 2,
        requiredSecurityReviewers: 1,
      },
    },
  };
  expect(riskOptions(pluginR2)).toEqual(['r2', 'r3']);
  expect(publicationReady(pluginR2, 'publisher')).toBe(false);
  expect(
    publicationReady(
      { ...pluginR2, decisions: [record('a'), record('b', 'security')] },
      'publisher',
    ),
  ).toBe(true);
});
it.each(['plugin', 'skill'] as const)(
  'creates, uploads and submits a %s using parsed manifest metadata and actual ETags',
  async (kind) => {
    const pack: CatalogPackageForTest = {
      id: 'p1',
      tenantId: 'tenant',
      kind,
      name: v.manifest.name,
      ownerId: 'author',
      visibility: 'tenant',
      groupIds: [],
      revision: 1,
      enabled: false,
      defaultVersionId: null,
      createdAt: v.createdAt,
    };
    const draft = { ...v, kind, state: 'draft' as const };
    vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
    vi.spyOn(api, 'versions').mockResolvedValue({ items: [] });
    vi.spyOn(api, 'get').mockResolvedValue({
      data: pack,
      etag: '"package-tag"',
    });
    const create = vi.spyOn(api, 'create').mockResolvedValue(pack);
    const upload = vi.spyOn(api, 'upload').mockResolvedValue(draft);
    const submit = vi
      .spyOn(api, 'submit')
      .mockResolvedValue({ ...r, version: draft });
    const file = new File(['{}'], 'auriga-resource.json'),
      payload = new File(
        ['tgz'],
        kind === 'plugin' ? 'payload.tgz' : 'skill.tar.gz',
      );
    if (v.manifest.kind !== 'skill') throw new Error('Skill fixture');
    const manifest =
      kind === 'plugin'
        ? {
            ...v.manifest,
            kind: 'plugin' as const,
            plugin: { packageName: '@example/sample', dshVersionRange: '*' },
          }
        : v.manifest;
    draft.manifest = manifest;
    const editable = {
      ...manifest,
      localizedTags: {
        en: ['Operations', 'Networking'],
        'zh-CN': ['运维', '网络'],
      },
      usage: {
        en: 'Open the page and run the check.',
        'zh-CN': '打开页面并运行检查。',
      },
    } as uploadHelpers.Manifest;
    const updated = {
      ...editable,
      localizedTags: {
        en: ['Edited', 'Networking'],
        'zh-CN': ['已修改', '网络'],
      },
      usage: { en: 'Run the edited check.', 'zh-CN': '运行修改后的检查。' },
    };
    const preparedArchive = {
      manifest: editable,
      file,
      artifacts: [payload],
      metadata: {
        version: '1.0.0',
        expectedDigest: v.digest,
      },
    };
    vi.spyOn(uploadHelpers, 'parseResourceSource').mockResolvedValue({
      manifest: editable,
      hasUploadManifest: true,
      preparedArchive,
      payload,
      embedded: false,
    });
    vi.spyOn(uploadHelpers, 'finalizeResourceUpload').mockResolvedValue({
      ...preparedArchive,
      manifest: updated,
    });
    const view = setup('directory');
    await view.setProps({ kind });
    await flushPromises();
    await openUploadDialog(view);
    const input = view.get('[data-testid="catalog-artifacts"]');
    Object.defineProperty(input.element, 'files', {
      value: [payload],
      configurable: true,
    });
    await input.trigger('change');
    await flushPromises();
    expect(
      (view.get('[data-testid="upload-name"]').element as HTMLInputElement)
        .value,
    ).toBe(manifest.name);
    expect(
      (view.get('[data-testid="upload-version"]').element as HTMLInputElement)
        .value,
    ).toBe(manifest.version);
    if (kind === 'plugin') expect(view.text()).toContain('@example/sample');
    for (const [field, expected, value] of [
      ['tags-zh-CN', '运维，网络', '已修改，网络'],
      ['tags-en', 'Operations, Networking', 'Edited, Networking'],
      ['usage-zh-CN', '打开页面并运行检查。', updated.usage['zh-CN']],
      ['usage-en', 'Open the page and run the check.', updated.usage.en],
    ]) {
      const input = view.get('[data-testid="upload-' + field + '"]');
      expect(input.attributes('readonly')).toBeUndefined();
      expect(input.element).toHaveProperty('value', expected);
      await input.setValue(value);
    }
    await view.get('[data-testid="permissions-confirm"]').setValue(true);
    await view.get('[data-testid="catalog-upload"]').trigger('submit');
    await flushPromises();
    expect(uploadHelpers.finalizeResourceUpload).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        localizedTags: updated.localizedTags,
        usage: updated.usage,
      }),
    );
    expect(create).toHaveBeenCalledWith(
      { name: v.manifest.name, kind, visibility: 'tenant', groupIds: [] },
      expect.any(String),
    );
    expect(upload).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ version: '1.0.0', expectedDigest: v.digest }),
      file,
      [payload],
      '"package-tag"',
      expect.any(String),
    );
    expect(submit).toHaveBeenCalledWith(
      'p1',
      'v1',
      expect.any(String),
      '"2"',
      expect.any(String),
    );
  },
);
const approvedRow: CatalogVersion = {
  ...v,
  state: 'approved',
  reviewId: r.reviewId,
  authorId: r.authorId,
};
const signedRow: CatalogVersion = {
  ...approvedRow,
  state: 'published',
  revision: 3,
};
const approvedReview: CatalogReview = {
  ...r,
  version: approvedRow,
  status: 'approved',
  decisions: [record('a'), record('b', 'security')],
};

async function openPublisher(row: CatalogVersion, onlyPublish = false) {
  const view = setup('published', 'zh-CN', 'publisher', false, onlyPublish);
  vi.spyOn(api, 'published').mockResolvedValue({ items: [row] });
  vi.mocked(api.review).mockResolvedValue({
    data: approvedReview,
    etag: '"4"',
  });
  await flushPromises();
  const names = view
    .findAll('button')
    .filter((b) => b.text() === row.manifest.name);
  expect(names).toHaveLength(1);
  expect(names[0]!.classes()).toContain('resource-name-cell__name');
  await names[0]!.trigger('click');
  await flushPromises();
  return view;
}

it.each([true, false])(
  'opens a published version with reviewId as a version (publish-only=%s)',
  async (onlyPublish) => {
    const view = await openPublisher(approvedRow, onlyPublish);
    if (onlyPublish) expect(view.text()).toContain('重新核验审核人数与资格');
    else expect(view.get('.resource-progress').text()).toContain('2/2');
    const publish = vi.spyOn(api, 'publish').mockResolvedValue(signedRow);
    vi.mocked(api.published).mockResolvedValue({ items: [signedRow] });
    await openDecision(view, 'publish');
    await confirmDecision(view, 'Sign');
    await view.get('[data-testid=confirm]').trigger('click');
    await flushPromises();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'p1',
      'v1',
      'Sign',
      '"2"',
      expect.any(String),
    );
    expect(api.review).toHaveBeenCalledTimes(onlyPublish ? 0 : 1);
    expect(api.version).not.toHaveBeenCalled();
    expect(view.find('[role=alert]').exists()).toBe(false);
    expect(view.find('[data-testid=catalog-publish]').exists()).toBe(false);
    expect(view.text()).toContain('已发布');
    expect(view.text()).toContain('下架');
    expect(view.text()).not.toContain('继续原请求');
  },
);

it.each([
  { authorId: 'publisher' },
  { authorId: undefined },
  { reviewId: undefined },
  { digest: 'invalid' },
  { revision: 0 },
  { filesRetired: true },
])(
  'never enables publish-only signing for incomplete or ineligible snapshot %o',
  async (patch) => {
    const view = await openPublisher({ ...approvedRow, ...patch }, true);
    expect(
      view.get('[data-testid=catalog-publish]').attributes('disabled'),
    ).toBeDefined();
    expect(api.review).not.toHaveBeenCalled();
    expect(view.find('[data-testid=catalog-approve]').exists()).toBe(false);
  },
);

it('distinguishes a failed list refresh from a failed publication and does not replay the write', async () => {
  const view = await openPublisher(approvedRow);
  const publish = vi.spyOn(api, 'publish').mockResolvedValue(signedRow);
  vi.mocked(api.published).mockRejectedValueOnce(new Error('network'));
  await openDecision(view, 'publish');
  await confirmDecision(view, 'Release');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('操作已保存，暂时无法获取最新状态');
  expect(view.text()).not.toContain('继续原请求');
  expect(publish).toHaveBeenCalledTimes(1);
  expect(api.review).toHaveBeenCalledTimes(1);
});

it('discards workbench signing controls when publication succeeded but evidence refresh failed', async () => {
  const view = setupWorkbench('zh-CN', 'publisher', approvedReview);
  await flushPromises();
  const publish = vi.spyOn(api, 'publish').mockResolvedValue(signedRow);
  vi.mocked(api.review).mockRejectedValueOnce(new Error('network'));
  await openDecision(view, 'publish');
  await confirmDecision(view, 'Release');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('操作已保存，暂时无法获取最新状态');
  expect(view.find('[data-testid=catalog-publish]').exists()).toBe(false);
  expect(view.text()).not.toContain('继续原请求');
  expect(publish).toHaveBeenCalledTimes(1);
});

it('requires review access before requesting workbench evidence, including retry', async () => {
  const view = setupWorkbench('zh-CN', 'reviewer', r, false, true);
  await flushPromises();
  expect(api.review).not.toHaveBeenCalled();
  expect(view.find('[data-testid=catalog-approve]').exists()).toBe(false);
  member();
  await view
    .findAll('button')
    .find((b) => b.text() === '重试')!
    .trigger('click');
  await flushPromises();
  expect(api.review).toHaveBeenCalledWith(r.reviewId);
});

it('invalidates earlier votes after raising risk and rejects at the current level without categories', async () => {
  const before = { ...r, decisions: [record('a')] };
  const view = setupWorkbench('zh-CN', 'reviewer', before);
  const after: CatalogReview = {
    ...before,
    revision: 5,
    version: { ...v, revision: 3, risk: { ...v.risk, level: 'r3' } },
  };
  const decide = vi.spyOn(api, 'decide').mockResolvedValue(after);
  await flushPromises();
  expect(view.get('.resource-progress').text()).toContain('1/2');
  await openDecision(view, 'approve');
  await view.get('[data-testid=catalog-risk]').setValue('r3');
  vi.mocked(api.review).mockResolvedValue({ data: after, etag: '"5"' });
  await confirmDecision(view, 'Raise');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(view.get('.resource-progress').text()).toContain('0/2');
  await view
    .findAll('button')
    .find((b) => b.text() === '驳回')!
    .trigger('click');
  await flushPromises();
  expect(view.find('[data-testid=catalog-risk]').exists()).toBe(false);
  expect(view.get('[data-testid=author-rejection-notice]').text()).toContain(
    '原作者可以',
  );
  await confirmDecision(view, 'More detail');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[1]?.[1]).toEqual({
    decision: 'reject',
    reason: 'More detail',
    role: 'general',
    riskLevel: 'r3',
    versionRevision: 3,
    digest: v.digest,
  });
  expect(decide.mock.calls[1]?.[2]).toBe('"5"');
});

it('reports a risk increase separately and clears the prior reason before the next vote', async () => {
  const view = setupWorkbench('zh-CN', 'reviewer', {
    ...r,
    authorName: 'Sample submitter',
  });
  await flushPromises();
  expect(view.text()).toContain('Sample submitter');
  await openDecision(view, 'approve');
  await view.get('[data-testid=catalog-risk]').setValue('r3');
  expect(view.text()).toContain('本次只调高风险');
  expect(view.text()).toContain('调高至 R3');
  const raised: CatalogReview = {
    ...r,
    revision: 5,
    version: { ...v, revision: 3, risk: { ...v.risk, level: 'r3' } },
  };
  const decide = vi.spyOn(api, 'decide').mockResolvedValue(raised);
  vi.mocked(api.review).mockResolvedValue({ data: raised, etag: '"5"' });
  await confirmDecision(view, 'Escalate');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[0]?.[1]).toMatchObject({
    riskLevel: 'r3',
    versionRevision: 2,
  });
  expect(decide.mock.calls[0]?.[1]).not.toHaveProperty('categoryIds');
  expect(view.text()).toContain('已调高风险');
  expect(view.get('.resource-progress').text()).toContain('0/2');
  await openDecision(view, 'approve');
  expect(view.get('[data-testid=catalog-reason]').element).toHaveProperty(
    'value',
    '',
  );
  expect(view.text()).not.toContain('本次只调高风险');
  vi.mocked(api.review).mockResolvedValue({
    data: {
      ...approvedReview,
      version: {
        ...approvedRow,
        revision: raised.version.revision,
        risk: raised.version.risk,
      },
      decisions: approvedReview.decisions.map((d) => ({
        ...d,
        versionRevision: raised.version.revision,
      })),
    },
    etag: '"6"',
  });
  await confirmDecision(view, 'Vote');
  await view.get('[data-testid=confirm]').trigger('click');
  await flushPromises();
  await openDecision(view, 'publish');
  expect(view.get('[data-testid=catalog-reason]').element).toHaveProperty(
    'value',
    '',
  );
});

it('automatically loads approved review evidence and blocks mismatched versions', async () => {
  const view = setup('published');
  vi.spyOn(api, 'published').mockResolvedValue({
    items: [{ ...v, state: 'approved', reviewId: 'review-1' }],
  });
  const approved = {
    ...r,
    status: 'approved' as const,
    version: { ...v, state: 'approved' as const },
    decisions: [record('a'), record('b', 'security')],
  };
  vi.mocked(api.version).mockResolvedValue({
    data: approved.version,
    etag: '"v"',
  });
  vi.mocked(api.review).mockResolvedValue({ data: approved, etag: '"r"' });
  await flushPromises();
  await view.get('[data-testid="catalog-version"]').trigger('click');
  await flushPromises();
  expect(api.review).toHaveBeenCalledWith('review-1');
  expect(view.find('[data-testid="catalog-review-id"]').exists()).toBe(false);
  expect(
    view.get('[data-testid="catalog-publish"]').attributes('disabled'),
  ).toBeUndefined();
  vi.mocked(api.review).mockResolvedValue({
    data: { ...approved, version: { ...v, id: 'another' } },
    etag: '"r"',
  });
  await view.get('[data-testid="catalog-version"]').trigger('click');
  await flushPromises();
  expect(view.find('[data-testid="catalog-publish"]').exists()).toBe(false);
});
it('continues a definitely rejected submission from the saved version details with fresh evidence', async () => {
  const pack: CatalogPackageForTest = {
    id: 'p1',
    tenantId: 'tenant',
    kind: 'skill',
    name: v.manifest.name,
    ownerId: 'author',
    visibility: 'tenant',
    groupIds: [],
    revision: 1,
    enabled: true,
    defaultVersionId: null,
    createdAt: v.createdAt,
  };
  const draft = { ...v, state: 'draft' as const };
  const file = new File(['payload'], 'skill.tar.gz');
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [pack] });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'get').mockResolvedValue({ data: pack, etag: '"1"' });
  vi.spyOn(api, 'upload').mockResolvedValue(draft);
  vi.spyOn(api, 'submit').mockRejectedValueOnce(
    new ApiError({ status: 403, code: 'common.forbidden', title: 'Denied' }),
  );
  const editable = v.manifest as uploadHelpers.Manifest;
  vi.spyOn(uploadHelpers, 'parseResourceSource').mockResolvedValue({
    manifest: editable,
    hasUploadManifest: true,
    payload: file,
    embedded: false,
  });
  vi.spyOn(uploadHelpers, 'finalizeResourceUpload').mockResolvedValue({
    manifest: editable,
    file,
    artifacts: [file],
    metadata: {
      version: v.version,
      expectedDigest: v.digest,
    },
  });
  const view = setup('directory', 'zh-CN', 'author');
  vi.mocked(api.version).mockResolvedValue({
    data: draft,
    etag: '"latest-draft"',
  });
  await flushPromises();
  await openUploadDialog(view);
  const input = view.get('[data-testid="catalog-folder"]');
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  });
  await input.trigger('change');
  await flushPromises();
  await view.get('[data-testid="permissions-confirm"]').setValue(true);
  await view.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  await view.get('[data-testid="upload-open-draft"]').trigger('click');
  await flushPromises();
  expect(api.version).toHaveBeenCalledWith('p1', 'v1');
  expect(view.findAll('button').some((b) => b.text() === '送审')).toBe(true);
  await openDecision(view, 'submit');
  expect(view.find('[data-testid="catalog-reason"]').exists()).toBe(true);
  expect(api.upload).toHaveBeenCalledTimes(1);
  vi.mocked(api.submit).mockResolvedValue(r);
  await confirmDecision(view, 'Ready for review');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('作者不能审核或发布自己的版本');
  expect(view.find('[data-testid="catalog-approve"]').exists()).toBe(false);
});
it.each(['withdrawn', 'malicious'] as const)(
  'sends %s with the version ETag, including revocation after withdrawal',
  async (mode) => {
    const view = setup('published');
    const state = mode === 'malicious' ? 'withdrawn' : 'published';
    vi.spyOn(api, 'published').mockResolvedValue({ items: [{ ...v, state }] });
    vi.mocked(api.version).mockResolvedValue({
      data: { ...v, state },
      etag: '"published-tag"',
    });
    const withdraw = vi.spyOn(api, 'withdraw').mockResolvedValue(v);
    await flushPromises();
    await view.get('[data-testid="catalog-version"]').trigger('click');
    await flushPromises();
    await openDecision(view, mode === 'malicious' ? 'revoke' : 'withdraw');
    await confirmDecision(view, 'Reason');
    await view.get('[data-testid="confirm"]').trigger('click');
    await flushPromises();
    expect(withdraw).toHaveBeenCalledWith(
      'p1',
      'v1',
      mode,
      'Reason',
      '"published-tag"',
      expect.any(String),
    );
  },
);
it.each(['plugin', 'skill'] as const)(
  'resets security duty after membership refresh on an R1 %s review',
  async (kind) => {
    if (v.manifest.kind !== 'skill') throw new Error('Skill fixture');
    const { skill, ...base } = v.manifest;
    const permissions = { ...base.permissions, tools: [] };
    const review: CatalogReview = {
      ...r,
      version: {
        ...v,
        kind,
        manifest:
          kind === 'plugin'
            ? {
                ...base,
                kind,
                permissions,
                plugin: {
                  packageName: '@example/sample',
                  dshVersionRange: '*',
                },
              }
            : { ...base, kind, permissions, skill },
        risk: {
          level: 'r1',
          minimumLevel: 'r1',
          requiredReviewers: 1,
          requiredSecurityReviewers: 0,
        },
      },
    };
    const view = setupWorkbench('zh-CN', 'reviewer', review, true);
    await flushPromises();
    expect(view.text()).toContain('安全审核（服务端核资格）');
    await selectSecurityAndCancel(view);

    member();
    const next = {
      ...review,
      reviewId: 'review-2',
      version: { ...review.version, id: 'v2' },
    };
    vi.mocked(api.review).mockResolvedValue({ data: next, etag: '"next"' });
    await view.setProps({ reviewId: next.reviewId });
    await flushPromises();
    expect(view.text()).not.toContain('安全审核（服务端核资格）');
    expect(
      view.findAll('.resource-progress__row strong').map((n) => n.text()),
    ).toEqual(['0/1', '0 人（无最低要求）']);
    await expectGeneralDecision(view, next);
  },
);

it('clears security duty when the catalog reloads membership and reopens review evidence', async () => {
  const view = setup('published', 'zh-CN', 'reviewer', true);
  // The publication row is a snapshot. The admin review supplies the current decision state.
  vi.spyOn(api, 'published').mockResolvedValue({
    items: [{ ...v, state: 'approved', reviewId: r.reviewId }],
  });
  await flushPromises();
  await view.get('[data-testid="catalog-version"]').trigger('click');
  await flushPromises();
  await selectSecurityAndCancel(view);

  member();
  await view
    .findAll('button')
    .find((b) => b.text() === '刷新')!
    .trigger('click');
  await flushPromises();
  await view.get('[data-testid="catalog-version"]').trigger('click');
  await flushPromises();
  await expectGeneralDecision(view, r);
});

async function selectSecurityAndCancel(view: ReturnType<typeof mount>) {
  await openDecision(view, 'approve');
  const role = view.get('[data-testid="catalog-role"]');
  await role.setValue('security');
  expect(role.element).toHaveProperty('value', 'security');
  await view
    .findAll('.resource-decision-form button')
    .find((b) => b.text() === '取消')!
    .trigger('click');
  await flushPromises();
  expect(view.find('[data-testid="catalog-role"]').exists()).toBe(false);
}

async function expectGeneralDecision(
  view: ReturnType<typeof mount>,
  review: CatalogReview,
) {
  const decide = vi.spyOn(api, 'decide').mockResolvedValue(review);
  await openDecision(view, 'approve');
  const role = view.get('[data-testid="catalog-role"]');
  expect(role.find('option[value="security"]').exists()).toBe(false);
  expect(role.element).toHaveProperty('value', 'general');
  await confirmDecision(view, 'Checked');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0]?.[0]).toBe(review.reviewId);
  expect(decide.mock.calls[0]?.[1]).toMatchObject({
    decision: 'approve',
    role: 'general',
    riskLevel: review.version.risk.level,
  });
}

it('offers only general review without the security permission', async () => {
  const view = setupWorkbench();
  await flushPromises();
  await openDecision(view, 'approve');
  expect(
    view.find('[data-testid="catalog-role"] option[value="security"]').exists(),
  ).toBe(false);
  expect(
    view.find('[data-testid="catalog-role"] option[value="general"]').exists(),
  ).toBe(true);
  expect(view.text()).not.toContain('安全审核（服务端核资格）');
});
it('continues the identical review decision after explicit step-up and supports security duty', async () => {
  const view = setupWorkbench('zh-CN', 'reviewer', r, true);
  const decide = vi
    .spyOn(api, 'decide')
    .mockRejectedValueOnce(
      new ApiError({
        title: 'Verify',
        status: 403,
        code: 'iam.step_up_required',
      }),
    )
    .mockResolvedValue(r);
  vi.spyOn(stepUp, 'requestStepUp').mockResolvedValue();
  await flushPromises();
  await openDecision(view, 'approve');
  await confirmDecision(view, 'Security checked', { role: 'security' });
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  await view
    .findAll('button')
    .find((b) => b.text() === '重新验证身份')!
    .trigger('click');
  await flushPromises();
  await view
    .findAll('button')
    .find((b) => b.text() === '继续原请求')!
    .trigger('click');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(decide.mock.calls[0]![1].role).toBe('security');
  expect(decide.mock.calls[0]).toEqual(decide.mock.calls[1]);
});
it('reads reviewer evidence through the admin endpoint when member version reads reject unpublished versions', async () => {
  const view = setupWorkbench();
  vi.mocked(api.version).mockRejectedValue(
    new ApiError({ status: 404, title: 'Not found', code: 'common.not_found' }),
  );
  await flushPromises();
  expect(view.find('[data-testid="catalog-approve"]').exists()).toBe(true);
  expect(api.version).not.toHaveBeenCalled();
});

it('combines submitter and status across review cursors, pages matches and resets', async () => {
  const view = setup();
  await flushPromises();
  const matches: CatalogReview[] = Array.from({ length: 21 }, (_, i) => ({
    ...r,
    reviewId: 'approved-' + i,
    status: 'approved',
    authorName: 'Alice',
    version: {
      ...v,
      state: 'approved',
      manifest: { ...v.manifest, name: 'target-' + i },
    },
  }));
  vi.mocked(api.reviews)
    .mockResolvedValueOnce({
      items: [
        { ...r, authorName: 'Alice' },
        { ...matches[0], authorName: 'Bob' },
      ],
      nextCursor: 'later',
    })
    .mockResolvedValueOnce({ items: matches });
  const form = view.get('.resource-catalog-filter');
  await form.get('input').setValue('  ALICE ');
  const select = view.getComponent({ name: 'ElSelect' });
  select.vm.$emit('update:modelValue', 'approved');
  select.vm.$emit('change', 'approved');
  await flushPromises();
  expect(api.reviews).toHaveBeenLastCalledWith('later', 'skill', 200);
  expect(view.findAll('[data-testid="catalog-review"]')).toHaveLength(20);
  expect(view.getComponent({ name: 'AdminPagination' }).props('total')).toBe(
    21,
  );
  await view.get('button[aria-label="下一页"]').trigger('click');
  expect(view.get('[data-testid="catalog-review"]').text()).toBe('target-20');
  await form
    .findAll('button')
    .find((b) => b.text() === '重置')!
    .trigger('click');
  await flushPromises();
  expect(api.reviews).toHaveBeenLastCalledWith(undefined, 'skill', 20);
  expect(view.get('[data-testid="catalog-review"]').text()).toBe(
    'sample-skill',
  );
});
it('searches bilingual descriptions and clears stale results after switching phase', async () => {
  vi.spyOn(api, 'published').mockResolvedValue({
    items: [{ ...v, state: 'published' }],
  });
  const view = setup('published');
  await flushPromises();
  const form = view.get('.resource-catalog-filter');
  await form.get('input').setValue('示例');
  await form.trigger('submit');
  await flushPromises();
  expect(view.get('[data-testid="catalog-version"]').text()).toBe(
    'sample-skill',
  );
  await form.get('input').setValue('missing');
  await form.trigger('submit');
  await flushPromises();
  expect(view.text()).toContain('没有符合筛选条件的资源');
  await view.setProps({ phase: 'review' });
  await flushPromises();
  expect(view.get('[data-testid="catalog-review"]').text()).toBe(
    'sample-skill',
  );
  expect(api.reviews).toHaveBeenLastCalledWith(undefined, 'skill', 20);
});

it('finds a plugin by latest version from a later directory page', async () => {
  const pack: CatalogPackageForTest = {
    id: 'p2',
    tenantId: 'tenant',
    name: 'late-plugin',
    kind: 'plugin',
    ownerId: 'author',
    visibility: 'tenant',
    groupIds: [],
    revision: 1,
    enabled: true,
    defaultVersionId: null,
    createdAt: v.createdAt,
    latestVersion: {
      versionId: 'v2',
      version: '2.3.4',
      state: 'approved',
      displayName: { en: 'Late', 'zh-CN': '插件' },
      description: { en: 'Demo', 'zh-CN': '演示' },
      createdAt: v.createdAt,
    },
  };
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
  const view = setup('directory');
  await view.setProps({ kind: 'plugin' });
  await flushPromises();
  vi.mocked(api.packages)
    .mockResolvedValueOnce({
      items: [{ ...pack, name: 'other', latestVersion: undefined }],
      nextCursor: 'more',
    })
    .mockResolvedValueOnce({ items: [pack] });
  const form = view.get('.resource-catalog-filter');
  await form.get('input').setValue('2.3.4');
  await form.trigger('submit');
  await flushPromises();
  expect(api.packages).toHaveBeenLastCalledWith('more', 'plugin', 200, false);
  expect(view.text()).toContain('late-plugin');
  expect(view.text()).toContain('演示');
  expect(view.text()).not.toContain('Demo');
  expect(view.text()).not.toContain('other');
});

it('opens the dashboard review filter and ignores unsupported states', async () => {
  const view = setup();
  const router = view.vm.$.appContext.config.globalProperties.$router;
  await flushPromises();
  vi.mocked(api.reviews).mockResolvedValue({
    items: [
      r,
      {
        ...r,
        reviewId: 'other',
        version: { ...v, state: 'approved' },
        status: 'approved',
      },
    ],
  });
  await router.push('/resources/skills/review?state=pending_review');
  await flushPromises();
  expect(api.reviews).toHaveBeenLastCalledWith(undefined, 'skill', 200);
  expect(view.findAll('[data-testid="catalog-review"]')).toHaveLength(1);
  await router.push('/resources/skills/review?state=invalid');
  await flushPromises();
  expect(view.findAll('[data-testid="catalog-review"]')).toHaveLength(2);
});

it('shows the signed snapshot after publishing but never allows a second publication', async () => {
  const review: CatalogReview = {
    ...r,
    status: 'approved',
    version: { ...v, state: 'published', revision: 3 },
    decisions: [
      record('a'),
      record('a'),
      record('b', 'security'),
      record(r.authorId),
      { ...record('old'), versionRevision: 1 },
      { ...record('changed'), digest: 'other' },
    ],
  };
  const view = setupWorkbench('zh-CN', 'reviewer', review);
  await flushPromises();
  expect(view.get('.resource-progress').text()).toContain('2/2');
  expect(view.get('.resource-progress').text()).toContain('1/1');
  expect(view.text()).not.toContain('发布条件');
  expect(view.find('[data-testid=catalog-publish]').exists()).toBe(false);
  expect(publicationReady(review, 'reviewer')).toBe(false);
  const next: CatalogReview = {
    ...review,
    version: { ...review.version, state: 'approved' },
  };
  expect(reviewStats(next).actual).toBe(0);
  expect(publicationReady(next, 'reviewer')).toBe(false);
});

it('keeps the latest reviewed snapshot through withdrawal and re-publication without pooling old votes', async () => {
  const review: CatalogReview = {
    ...r,
    status: 'approved',
    version: { ...v, state: 'published', revision: 5 },
    decisions: [
      { ...record('other'), versionRevision: 4, digest: 'different' },
      record('a'),
      record('b', 'security'),
      { ...record('old', 'security'), versionRevision: 1 },
      { ...record('future'), versionRevision: 6 },
    ],
  };
  const view = setupWorkbench('zh-CN', 'reviewer', review);
  await flushPromises();
  expect(view.get('.resource-progress').text()).toContain('2/2');
  expect(view.get('.resource-progress').text()).toContain('1/1');
  expect(view.find('[data-testid=catalog-publish]').exists()).toBe(false);
  const revised = {
    ...review,
    decisions: [{ ...record('c'), versionRevision: 3 }, ...review.decisions],
  };
  expect(reviewStats(revised)).toMatchObject({ actual: 1, secActual: 0 });
  expect(publicationReady(revised, 'reviewer')).toBe(false);
});
