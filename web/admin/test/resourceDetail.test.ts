import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createMemoryHistory,
  createRouter,
  type RouteComponent,
} from 'vue-router';
import {
  bindPageRecovery,
  page,
  unavailablePage,
} from '../src/admin/pageRecovery';
import { bindStepUp } from '../src/admin/stepUp';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import { apiClient } from '../src/api';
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

async function setup(
  publisher = false,
  versions = [version],
  resource = pack,
  extra: string[] = [],
  catalog?: () => Promise<RouteComponent>,
  canReview = true,
  versionPages?: typeof api.versions,
) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    member: { id: 'reviewer' },
    tenant: { id: 'tenant' },
    permissions: [
      ...extra,
      'resource.packages.read',
      ...(canReview ? ['resource.versions.review'] : []),
      ...(publisher ? ['resource.versions.publish'] : []),
    ],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.spyOn(api, 'get').mockResolvedValue({ data: resource, etag: '"1"' });
  vi.spyOn(api, 'versions').mockImplementation(
    versionPages ?? (async () => ({ items: versions })),
  );
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/resources/skills/packages/:packageId',
        component: ResourceDetailView,
        props: true,
      },
      {
        path: '/resources/skills',
        component: catalog ?? { template: '<div />' },
      },
      { path: '/resources/plugins', component: { template: '<div />' } },
    ],
  });
  await router.push('/resources/skills/packages/p1?version=v1');
  if (resource.kind === 'tool') throw new Error('Expected a plugin or Skill');
  const view = mount(ResourceDetailView, {
    props: { kind: resource.kind, packageId: resource.id },
    global: {
      plugins: [router, createAurigaI18n('zh-CN')],
      stubs: catalog ? {} : { RouterLink: true },
    },
  });
  views.push(view);
  await flushPromises();
  return view;
}

it('shows the linked version when the server returns an older version first', async () => {
  const older = {
    ...version,
    id: 'other',
    version: '0.9.0',
    manifest: { ...version.manifest, description: 'Separate older release' },
  };
  const view = await setup(false, [older, version]);
  expect(view.text()).toContain('Example skill');
  expect(view.text()).not.toContain('Separate older release');
  expect(view.text()).not.toContain('与链接指定的版本不一致');
});

it('warns if the version in the link is no longer among the visible versions', async () => {
  const fallback = { ...version, id: 'other', version: '0.9.0' };
  const view = await setup(false, [fallback]);
  expect(view.text()).toContain('与链接指定的版本不一致');
  expect(view.text()).toContain('0.9.0');
});

it('warns as soon as a different version is shown while its review is pending', async () => {
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const review = vi.spyOn(api, 'review').mockImplementationOnce(async () => {
    await delayed;
    throw new Error('Review unavailable');
  });
  const view = await setup(false, [
    {
      ...version,
      id: 'other',
      version: '0.9.0',
      state: 'rejected',
      reviewId: 'review-b',
    },
  ]);
  try {
    expect(review).toHaveBeenCalledWith('review-b');
    expect(view.text()).toContain('0.9.0');
    expect(view.text()).toContain('与链接指定的版本不一致');
  } finally {
    finish();
    await flushPromises();
  }
  expect(view.text()).toContain('与链接指定的版本不一致');
});

it('discards mismatched review evidence and refreshes the exact version on retry', async () => {
  const item: CatalogVersion = {
    ...version,
    state: 'rejected',
    reviewId: 'review-A',
  };
  const evidence = {
    reviewId: 'review-A',
    authorId: 'other',
    status: 'rejected' as const,
    version: item,
    revision: 2,
    decisions: [
      {
        reviewerId: 'a',
        role: 'general' as const,
        decision: 'reject' as const,
        reason: 'Current feedback',
        versionRevision: item.revision,
        digest: item.digest,
        createdAt: item.createdAt,
      },
    ],
  };
  const read = vi
    .spyOn(api, 'review')
    .mockResolvedValueOnce({
      data: { ...evidence, version: { ...item, digest: 'other' } },
      etag: '"2"',
    })
    .mockResolvedValue({ data: evidence, etag: '"2"' });
  const view = await setup(false, [item]);
  await view
    .findAll('[role=tab]')
    .find((b) => b.text() === '审核记录')!
    .trigger('click');
  await flushPromises();
  expect(view.text()).toContain('暂时无法获取当前版本的审核记录');
  expect(view.text()).not.toContain('Current feedback');
  await view
    .findAll('button')
    .find((b) => b.text() === '重试')!
    .trigger('click');
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.get('.resource-decision-list').text()).toContain(
    'Current feedback',
  );
});

it('does not open a stale row submission when its review arrives after a second choice', async () => {
  const first: CatalogVersion = {
    ...version,
    id: 'v2',
    version: '1.2.0',
    authorId: 'reviewer',
    state: 'rejected',
    reviewId: 'r2',
  };
  const second: CatalogVersion = {
    ...version,
    id: 'v1',
    authorId: 'reviewer',
    state: 'draft',
  };
  let skip!: () => void;
  vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...first, authorRejectionReason: 'Respond to the review' },
    etag: '"2"',
  });
  vi.spyOn(api, 'review').mockImplementation(
    () =>
      new Promise((_, reject) => {
        skip = () => reject(new Error('late'));
      }),
  );
  const view = await setup(false, [first, second], pack, [
    'resource.versions.submit',
  ]);
  await view
    .findAll('[role=tab]')
    .find((b) => b.text() === '版本管理')!
    .trigger('click');
  await flushPromises();
  const row = view
    .findAll('button')
    .find((b) => b.text() === '重新送审' && !b.attributes('data-testid'))!;
  await row.trigger('click');
  await flushPromises();
  await view
    .findAll('button')
    .find((b) => b.text() === '送审' && !b.attributes('data-testid'))!
    .trigger('click');
  await flushPromises();
  await view
    .get('[data-testid=detail-submit-reason]')
    .setValue('Chosen second');
  skip();
  await flushPromises();
  expect(view.get('[data-testid=detail-submit-reason]').element).toHaveProperty(
    'value',
    'Chosen second',
  );
  expect(view.get('[role=dialog]').text()).toContain('v1.0.0');
});

it('opens the linked rejection on its actual page and preserves previous-page navigation', async () => {
  const linked: CatalogVersion = {
    ...version,
    authorId: 'reviewer',
    state: 'rejected',
    reviewId: 'r21',
  };
  const older = Array.from({ length: 20 }, (_, i) => ({
    ...version,
    id: 'old-' + i,
    version: '0.1.' + i,
  }));
  const read = vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...linked, authorRejectionReason: 'Clarify this release' },
    etag: '"1"',
  });
  const view = await setup(
    false,
    [],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
    async (_id, cursor) =>
      cursor === 'after20'
        ? { items: [linked], total: 21 }
        : { items: older, total: 21, nextCursor: 'after20' },
  );
  expect(api.versions).toHaveBeenLastCalledWith('p1', 'after20', 20);
  expect(view.get('[data-testid=author-rejection]').text()).toContain(
    'Clarify this release',
  );
  expect(read).toHaveBeenCalledExactlyOnceWith('p1', 'v1');
  await view
    .findAll('[role=tab]')
    .find((b) => b.text() === '版本管理')!
    .trigger('click');
  await flushPromises();
  await view
    .findAll('button')
    .find(
      (b) => b.text() === '上一页' || b.attributes('aria-label') === '上一页',
    )!
    .trigger('click');
  await flushPromises();
  expect(api.versions).toHaveBeenLastCalledWith('p1', undefined, 20);
  expect(view.text()).toContain('0.1.0');
  expect(view.text()).not.toContain('Clarify this release');
  expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
});

it.each([false, true])(
  'clears removed versions on empty refresh, with a late reason: %s',
  async (late) => {
    const rejected: CatalogVersion = {
      ...version,
      authorId: 'reviewer',
      state: 'rejected',
      reviewId: 'r1',
    };
    const reply = {
      data: { ...rejected, authorRejectionReason: 'Only for this version' },
      etag: '"1"',
    };
    const read = vi.spyOn(api, 'version').mockResolvedValue(reply);
    const view = await setup(
      false,
      [rejected],
      pack,
      ['resource.versions.submit'],
      undefined,
      false,
    );
    expect(view.get('[data-testid=author-rejection]').text()).toContain(
      'Only for this version',
    );
    let finish: (() => void) | undefined;
    if (late) {
      read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(reply);
          }),
      );
      await view
        .findAll('[role=tab]')
        .find((b) => b.text() === '版本管理')!
        .trigger('click');
      await flushPromises();
      await view
        .findAll('button')
        .find((b) => b.text() === '重新送审' && !b.attributes('data-testid'))!
        .trigger('click');
      await flushPromises();
      expect(finish).toBeDefined();
    }
    vi.mocked(api.versions).mockResolvedValueOnce({ items: [], total: 0 });
    await view
      .findAll('button')
      .find((b) => b.text() === '刷新')!
      .trigger('click');
    await flushPromises();
    finish?.();
    await flushPromises();
    expect(api.versions).toHaveBeenCalledTimes(2);
    expect(view.find('[data-testid=resource-version-select]').exists()).toBe(
      false,
    );
    expect(view.find('[data-testid=author-rejection]').exists()).toBe(false);
    expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
    expect(view.find('[role=dialog]').exists()).toBe(false);
    expect(view.text()).not.toContain('Only for this version');
    expect(view.text()).not.toContain('重新送审');
  },
);

it('retries membership before loading the new package and restores its author actions', async () => {
  const view = await setup(
    false,
    [],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
  );
  const second = { ...pack, id: 'p2', name: 'another-skill' };
  const item: CatalogVersion = {
    ...version,
    packageId: second.id,
    state: 'rejected',
    authorId: 'reviewer',
    reviewId: 'second-review',
  };
  const member = vi
    .mocked(adminApi.membership)
    .mockRejectedValueOnce(new Error('member lookup failed'));
  vi.mocked(api.get).mockResolvedValue({ data: second, etag: '"1"' });
  vi.mocked(api.versions).mockResolvedValue({ items: [item] });
  const read = vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...item, authorRejectionReason: 'Please explain scope' },
    etag: '"1"',
  });
  await view.setProps({ packageId: second.id });
  await flushPromises();
  expect(member).toHaveBeenCalledTimes(2);
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(api.versions).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  expect(view.find('.admin-async-state--loading').exists()).toBe(false);
  expect(view.find('[role="alert"]').exists()).toBe(true);
  await view.get('.admin-async-state__retry').trigger('click');
  await flushPromises();
  expect(member).toHaveBeenCalledTimes(3);
  expect(api.get).toHaveBeenLastCalledWith(second.id);
  expect(read).toHaveBeenCalledWith(second.id, item.id);
  expect(view.get('[data-testid="author-rejection"]').text()).toContain(
    'Please explain scope',
  );
  expect(view.get('[data-testid="detail-submit"]').text()).toBe('重新送审');
});

it.each(['success', 'error', 'step-up'])(
  'discards the old deletion %s while reading the next package membership',
  async (outcome) => {
    let finishDelete!: () => void;
    const drop = vi.spyOn(api, 'deleteVersion').mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finishDelete = () => {
            if (outcome === 'success') resolve();
            else if (outcome === 'step-up')
              reject(
                new ApiError({
                  status: 403,
                  code: 'iam.step_up_required',
                  title: 'Step up',
                }),
              );
            else reject(new Error('late write'));
          };
        }),
    );
    const view = await setup(true, [version], {
      ...pack,
      defaultVersionId: null,
    });
    await view
      .findAll('[role="tab"]')
      .find((b) => b.text() === '版本管理')!
      .trigger('click');
    await flushPromises();
    await view.get('[data-testid="detail-delete-version"]').trigger('click');
    await view.get('[data-testid="version-action-confirm"]').trigger('click');
    await flushPromises();
    expect(drop).toHaveBeenCalledOnce();

    const second = {
      ...pack,
      id: 'p2',
      name: 'second-skill',
      defaultVersionId: null,
    };
    let finishRead!: () => void;
    vi.mocked(adminApi.membership).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () =>
            resolve({
              member: { id: 'second-author' },
              tenant: { id: 'tenant' },
              permissions: [
                'resource.packages.read',
                'resource.versions.submit',
              ],
            } as Awaited<ReturnType<typeof adminApi.membership>>);
        }),
    );
    vi.mocked(api.get).mockResolvedValue({ data: second, etag: '"2"' });
    vi.mocked(api.versions).mockResolvedValue({
      items: [{ ...version, packageId: second.id, authorId: 'second-author' }],
    });
    await view.setProps({ packageId: second.id });
    await flushPromises();
    finishDelete();
    await flushPromises();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.versions).toHaveBeenCalledTimes(1);
    expect(view.find('[role="dialog"]').exists()).toBe(false);
    expect(view.find('.admin-async-state--loading').exists()).toBe(true);
    finishRead();
    await flushPromises();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.get).toHaveBeenLastCalledWith(second.id);
    expect(api.versions).toHaveBeenCalledTimes(2);
    expect(view.text()).not.toContain('版本已删除');
    expect(view.find('[role="alert"]').exists()).toBe(false);
    expect(view.find('[data-testid="detail-submit"]').exists()).toBe(true);
    expect(drop).toHaveBeenCalledOnce();
  },
);

it('ignores a late membership read after a second navigation', async () => {
  const view = await setup();
  let finish!: () => void;
  vi.mocked(adminApi.membership).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        finish = () => reject(new Error('late'));
      }),
  );
  const current = { ...pack, id: 'p3', name: 'third-skill' };
  vi.mocked(api.get).mockResolvedValue({ data: current, etag: '"3"' });
  vi.mocked(api.versions).mockResolvedValue({ items: [] });
  await view.setProps({ packageId: 'p2' });
  await flushPromises();
  expect(view.text()).not.toContain(pack.name);
  await view.setProps({ packageId: current.id });
  await flushPromises();
  expect(view.text()).toContain(current.name);
  finish();
  await flushPromises();
  expect(view.find('[role="alert"]').exists()).toBe(false);
  expect(vi.mocked(api.get).mock.calls.map(([id]) => id)).toEqual([
    pack.id,
    current.id,
  ]);
  expect(vi.mocked(api.versions).mock.calls.map(([id]) => id)).toEqual([
    pack.id,
    current.id,
  ]);
});

it.each(['unavailable', 'different kind', 'different package'])(
  'keeps retry visible when the second package is %s and the first list is still pending',
  async (failure) => {
    let finishFirst!: () => void;
    const view = await setup(false, [], pack, [], undefined, false, (id) =>
      id === pack.id
        ? new Promise<Awaited<ReturnType<typeof api.versions>>>((resolve) => {
            finishFirst = () => resolve({ items: [version] });
          })
        : Promise.resolve({ items: [] }),
    );
    expect(view.find('.admin-async-state--loading').exists()).toBe(true);
    const second = { ...pack, id: 'p2', name: 'another-skill' };
    const get = vi.mocked(api.get);
    if (failure === 'unavailable')
      get.mockRejectedValueOnce(new Error('unavailable'));
    else if (failure === 'different package')
      get.mockResolvedValueOnce({ data: pack, etag: '"1"' });
    else
      get.mockResolvedValueOnce({
        data: { ...second, kind: 'plugin' },
        etag: '"2"',
      });
    get.mockResolvedValue({ data: second, etag: '"3"' });
    await view.setProps({ packageId: second.id });
    await flushPromises();
    expect(view.find('.admin-async-state--loading').exists()).toBe(false);
    expect(view.get('.admin-async-state__retry').text()).toBe('重试');
    expect(view.text()).not.toContain(pack.name);
    finishFirst();
    await flushPromises();
    expect(api.versions).toHaveBeenCalledTimes(1);
    expect(view.text()).not.toContain(pack.name);
    await view.get('.admin-async-state__retry').trigger('click');
    await flushPromises();
    expect(get).toHaveBeenLastCalledWith(second.id);
    expect(api.versions).toHaveBeenLastCalledWith(second.id, undefined, 20);
    expect(view.find('.admin-async-state__retry').exists()).toBe(false);
    expect(view.text()).toContain(second.name);
  },
);

it('keeps the recovered first page instead of searching for a deleted deep link', async () => {
  const removed: CatalogVersion = {
    ...version,
    authorId: 'reviewer',
    state: 'rejected',
    reviewId: 'r41',
  };
  const older = Array.from({ length: 40 }, (_, i) => ({
    ...version,
    id: 'older-' + i,
    version: '0.2.' + i,
  }));
  const read = vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...removed, authorRejectionReason: 'Removed release' },
    etag: '"1"',
  });
  let deleted = false;
  const view = await setup(
    false,
    [],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
    async (_id, cursor) => {
      if (cursor === 'after40')
        return deleted
          ? { items: [], total: 40 }
          : { items: [removed], total: 41 };
      if (cursor === 'after20') {
        if (deleted) throw new Error('do not fetch unrelated pages');
        return { items: older.slice(20), total: 41, nextCursor: 'after40' };
      }
      return {
        items: older.slice(0, 20),
        total: deleted ? 40 : 41,
        nextCursor: 'after20',
      };
    },
  );
  expect(view.text()).toContain('Removed release');
  expect(api.versions).toHaveBeenCalledTimes(3);
  deleted = true;
  await view
    .findAll('button')
    .find((b) => b.text() === '刷新')!
    .trigger('click');
  await flushPromises();
  expect(vi.mocked(api.versions).mock.calls.slice(3)).toEqual([
    ['p1', 'after40', 20],
    ['p1', undefined, 20],
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(view.text()).toContain('0.2.0');
  expect(view.text()).not.toContain('Removed release');
  expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
  expect(view.find('[role=alert]').exists()).toBe(false);
});

it('drops the old rejection before a failed fallback from an empty later page', async () => {
  const removed: CatalogVersion = {
    ...version,
    authorId: 'reviewer',
    state: 'rejected',
    reviewId: 'r21',
  };
  vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...removed, authorRejectionReason: 'Obsolete reason' },
    etag: '"1"',
  });
  const firstPage = {
    items: [{ ...version, id: 'older', version: '0.1.0' }],
    nextCursor: 'after',
    total: 2,
  };
  const view = await setup(
    false,
    [],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
    async (_id, cursor) =>
      cursor ? { items: [removed], total: 2 } : firstPage,
  );
  expect(view.get('[data-testid=author-rejection]').text()).toContain(
    'Obsolete reason',
  );
  let fail: (error: Error) => void = () => {
    throw new Error('No first page request');
  };
  vi.mocked(api.versions)
    .mockResolvedValueOnce({ items: [], total: 1 })
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
  const refresh = async () => {
    await view
      .findAll('button')
      .find((b) => b.text() === '刷新')!
      .trigger('click');
    await flushPromises();
  };
  await refresh();
  expect(api.versions).toHaveBeenLastCalledWith('p1', undefined, 20);
  expect(view.find('[data-testid=author-rejection]').exists()).toBe(false);
  expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
  expect(view.find('[role=status][aria-busy=true]').exists()).toBe(true);
  fail(new Error('network'));
  await flushPromises();
  expect(view.find('[role=status][aria-busy=true]').exists()).toBe(false);
  expect(view.text()).not.toContain('Obsolete reason');
  expect(view.text()).not.toContain('重新送审');
  vi.mocked(api.versions).mockResolvedValue({
    ...firstPage,
    total: 1,
    nextCursor: undefined,
  });
  await refresh();
  expect(api.versions).toHaveBeenLastCalledWith('p1', undefined, 20);
  expect(view.text()).toContain('0.1.0');
});

it('resubmits a rejected version with a fresh reason and revision as the original author', async () => {
  const rejected: CatalogVersion = {
    ...version,
    state: 'rejected',
    revision: 7,
    authorId: 'reviewer',
    reviewId: 'previous',
  };
  const accepted: CatalogVersion = {
    ...rejected,
    state: 'pending_review',
    revision: 8,
    reviewId: 'new',
  };
  const review = vi.spyOn(api, 'review');
  const detail = vi.spyOn(api, 'version').mockResolvedValue({
    data: { ...rejected, authorRejectionReason: '请明确本次分发范围。' },
    etag: '"7"',
  });
  const submit = vi.spyOn(api, 'submit').mockResolvedValue({
    reviewId: 'new',
    authorId: 'reviewer',
    status: 'pending',
    revision: 1,
    version: accepted,
    decisions: [],
  });
  const view = await setup(
    false,
    [rejected],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
  );
  expect(view.findAll('[role=tab]').map((b) => b.text())).not.toContain(
    '审核记录',
  );
  expect(detail).toHaveBeenCalledWith('p1', 'v1');
  expect(view.get('[data-testid=author-rejection]').text()).toContain(
    '请明确本次分发范围。',
  );
  expect(view.get('[data-testid=detail-submit]').text()).toBe('重新送审');
  await view
    .findAll('[role=tab]')
    .find((b) => b.text() === '版本管理')!
    .trigger('click');
  await flushPromises();
  const button = view
    .findAll('button')
    .find((b) => b.text() === '重新送审' && !b.attributes('data-testid'));
  expect(button).toBeDefined();
  await button!.trigger('click');
  await flushPromises();
  expect(view.get('[role=dialog]').text()).toContain('同一份文件');
  expect(view.get('[data-testid=resubmit-rejection]').text()).toContain(
    '请明确本次分发范围。',
  );
  const field = view.get('[data-testid=detail-submit-reason]');
  expect(field.element).toHaveProperty('value', '');
  await field.setValue('补充分发说明');
  vi.mocked(api.versions).mockResolvedValue({ items: [accepted] });
  await view.get('.resource-decision-form').trigger('submit');
  await flushPromises();
  expect(submit).toHaveBeenCalledWith(
    'p1',
    'v1',
    '补充分发说明',
    '"7"',
    expect.any(String),
  );
  expect(submit).toHaveBeenCalledOnce();
  expect(review).not.toHaveBeenCalled();
  expect(view.text()).toContain('已送审');
  expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
  expect(view.text()).not.toContain('重新送审');
  expect(view.text()).not.toContain('请明确本次分发范围。');
});

it.each([
  'authorId',
  'reviewId',
  'packageId',
  'digest',
  'revision',
  'state',
  'kind',
  'id',
  'failure',
])(
  'discards unrelated author feedback on %s mismatch or read failure',
  async (key) => {
    const rejected: CatalogVersion = {
      ...version,
      authorId: 'reviewer',
      state: 'rejected',
      revision: 4,
      reviewId: 'now',
    };
    const read = vi.spyOn(api, 'version');
    if (key === 'failure')
      read.mockRejectedValue(new Error('hidden-internal-error'));
    else
      read.mockResolvedValue({
        data: {
          ...rejected,
          [key]: key === 'revision' ? 3 : 'other',
          authorRejectionReason: 'hidden-internal-feedback',
        },
        etag: '"4"',
      });
    const review = vi.spyOn(api, 'review');
    const view = await setup(
      false,
      [rejected],
      pack,
      ['resource.versions.submit'],
      undefined,
      false,
    );
    expect(view.get('[data-testid=author-rejection]').text()).toContain(
      '暂时无法读取本轮驳回理由',
    );
    expect(view.text()).not.toContain('hidden-internal');
    expect(review).not.toHaveBeenCalled();
  },
);

it('does not request author feedback for another author, even if a list item contains it', async () => {
  const item: CatalogVersion = {
    ...version,
    state: 'rejected',
    reviewId: 'x',
    authorId: 'another',
    authorRejectionReason: 'private feedback',
  };
  const read = vi.spyOn(api, 'version');
  const view = await setup(
    false,
    [item],
    pack,
    ['resource.versions.submit'],
    undefined,
    false,
  );
  expect(read).not.toHaveBeenCalled();
  expect(view.find('[data-testid=author-rejection]').exists()).toBe(false);
  expect(view.text()).not.toContain('private feedback');
});

it.each(['other', 'archived', 'noGrant', 'retired', 'badRevision'])(
  'withholds rejected version actions when %s',
  async (option) => {
    const rejected: CatalogVersion = {
      ...version,
      state: 'rejected',
      authorId: option === 'other' ? 'other' : 'reviewer',
      revision: option === 'badRevision' ? 0 : 3,
      filesRetired: option === 'retired',
    };
    const view = await setup(
      true,
      [rejected],
      { ...pack, archived: option === 'archived' },
      option === 'noGrant' ? [] : ['resource.versions.submit'],
    );
    await view
      .findAll('[role=tab]')
      .find((b) => b.text() === '版本管理')!
      .trigger('click');
    await flushPromises();
    expect(view.find('[data-testid=detail-submit]').exists()).toBe(false);
    expect(view.text()).not.toContain('重新送审');
  },
);

it('loads independent resource detail with structured permissions and version select', async () => {
  const read = vi.spyOn(apiClient, 'get');
  const view = await setup();
  expect(read).not.toHaveBeenCalled();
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

it('distinguishes draft version removal from later file collection', async () => {
  const drop = vi.spyOn(api, 'deleteVersion').mockResolvedValue(undefined);
  const view = await setup(true, [version], {
    ...pack,
    defaultVersionId: null,
  });
  await view
    .findAll('[role="tab"]')
    .find((b) => b.text() === '版本管理')!
    .trigger('click');
  await flushPromises();
  await view.get('[data-testid="detail-delete-version"]').trigger('click');
  const dialog = view.get('[role="dialog"]');
  expect(dialog.text()).toContain('v1.0.0');
  expect(dialog.text()).toContain('最后修改超过 24 小时');
  expect(dialog.text()).toContain('不再被引用');
  expect(drop).not.toHaveBeenCalled();
  vi.mocked(api.versions).mockResolvedValueOnce({ items: [] });
  await view.get('[data-testid="version-action-confirm"]').trigger('click');
  await flushPromises();
  expect(drop).toHaveBeenCalledOnce();
  expect(view.text()).toContain('版本已删除。未引用的文件由后台定期回收。');
  expect(view.find('[data-testid="detail-delete-version"]').exists()).toBe(
    false,
  );
});

it('shows artifact request failures inside the version comparison dialog', async () => {
  const artifact = vi.spyOn(api, 'artifact').mockRejectedValue(
    new ApiError({
      status: 503,
      code: 'resource.storage_unavailable',
      title: 'Service Unavailable',
      detail: '制品存储暂不可用',
    }),
  );
  const view = await setup(false, [
    version,
    { ...version, id: 'v2', version: '0.9.0' },
  ]);
  await view
    .findAll('[role="tab"]')
    .find((button) => button.text() === '版本管理')!
    .trigger('click');
  await view
    .findAll('button')
    .find((button) => button.text() === '版本对比')!
    .trigger('click');
  const dialog = view.get('[role="dialog"]');
  await dialog
    .findAll('button')
    .find((button) => button.text() === '版本对比')!
    .trigger('click');
  await flushPromises();
  expect(artifact).toHaveBeenCalledWith('p1', 'v1', 'payload');
  const alert = dialog.get('[role="alert"]').text();
  expect(alert).toContain('制品存储暂不可用');
  expect(alert).toContain('HTTP 503');
  expect(alert).toContain('resource.storage_unavailable');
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

  expect(view.find('[data-testid="detail-purge-package"]').exists()).toBe(
    false,
  );
  await view.get('[data-testid="detail-delete-package"]').trigger('click');
  await flushPromises();
  await view.get('[data-testid="delete-pkg-confirm"]').trigger('click');
  await flushPromises();
  expect(deletePkgSpy).toHaveBeenCalledWith('p1', '"1"', expect.any(String));
  expect(router.currentRoute.value.path).toBe('/resources/skills');
});

it('checks publication references, counts shared files once and submits the confirmed page selection', async () => {
  const archived = { ...version, state: 'withdrawn' as const };
  const items = [
    archived,
    { ...archived, id: 'v2', version: '1.1.0' },
    { ...archived, id: 'v3', version: '1.2.0' },
  ];
  const snapshot = {
    token: 'revision',
    totalBytes: 2048,
    reclaimableBytes: 1024,
    items: items.map(({ id }) => ({
      id,
      status: id === 'v1' ? 'blocked' : 'available',
      reasons: id === 'v1' ? ['assignment', 'installation'] : [],
      installationCount: id === 'v1' ? 2 : 0,
      sizeBytes: 1024,
      files: [{ digest: 'shared', references: 2, sizeBytes: 1024 }],
    })),
  };
  const preview = vi.spyOn(apiClient, 'get').mockResolvedValue(snapshot);
  const execute = vi.spyOn(apiClient, 'request').mockResolvedValue({
    ...snapshot,
    items: snapshot.items.map((i) =>
      i.id === 'v1' ? i : { ...i, status: 'cleaned', files: [] },
    ),
  });
  const view = await setup(true, items);
  vi.mocked(api.get).mockResolvedValue({
    data: { ...pack, revision: 2 },
    etag: '"2"',
  });
  await view.findAll('[role="tab"]')[1]!.trigger('click');
  await flushPromises();
  expect(preview).toHaveBeenCalledWith(
    '/api/resource/v1/admin/catalog/packages/p1/cleanup',
    expect.anything(),
  );
  expect(view.text()).toContain('分配策略仍在引用');
  expect(view.text()).toContain('安装数 2');
  const checks = view.findAll('[data-testid="cleanup-select"]');
  expect(checks).toHaveLength(2);
  await view.get('[data-testid="cleanup-delete"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('预计释放 0 B');
  await view
    .findAll('button')
    .find((b) => b.text() === '取消')!
    .trigger('click');
  await flushPromises();
  for (const check of checks) await check.setValue(true);
  await view.get('[data-testid="cleanup-batch"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('预计释放 1 KiB');
  expect(
    view.get('[data-testid="cleanup-confirm"]').attributes('disabled'),
  ).toBeDefined();
  expect(execute).not.toHaveBeenCalled();
  await view.get('[data-testid="cleanup-accept"]').setValue(true);
  await view.get('[data-testid="cleanup-confirm"]').trigger('click');
  await flushPromises();
  expect(execute).toHaveBeenCalledTimes(1);
  const [path, init] = execute.mock.calls[0]!;
  expect(path).toBe('/api/resource/v1/admin/catalog/packages/p1/cleanup');
  expect(JSON.parse(String(init!.body))).toEqual({
    ids: ['v2', 'v3'],
    token: 'revision',
  });
  const headers = new Headers(init!.headers);
  expect(headers.get('If-Match')).toBe('"revision"');
  expect(headers.get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/);
  const update = vi
    .spyOn(api, 'updatePackage')
    .mockResolvedValue({ ...pack, enabled: false, revision: 3 });
  await view.get('[data-testid="detail-edit-package"]').trigger('click');
  await flushPromises();
  await view.get('[data-testid="edit-pkg-enabled"]').setValue(false);
  await view.get('[data-testid="edit-pkg-confirm"]').trigger('click');
  await flushPromises();
  expect(update).toHaveBeenCalledWith(
    'p1',
    { enabled: false },
    '"2"',
    expect.any(String),
  );
});
const purgeSnapshot = {
  name: pack.name,
  token: 'b'.repeat(64),
  versionCount: 3,
  totalBytes: 2048,
  reclaimableBytes: 1024,
  installationCount: 0,
  assignmentCount: 0,
  reasons: [] as string[],
};
const snapshot = { data: purgeSnapshot, etag: '"' + purgeSnapshot.token + '"' };
const entry = '[data-testid="detail-purge-package"]';
const confirmPurge = '[data-testid="purge-confirm"]';
const input = 'input[data-testid="purge-name"]';
const refresh = '[data-testid="purge-refresh"]';
it.each([false, true])(
  'does not retry a completed deletion when the catalog cannot load (publisher %s)',
  async (publisher) => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
    const catalog = vi
      .fn<() => Promise<RouteComponent>>()
      .mockRejectedValueOnce(new Error('catalog load failed'))
      .mockResolvedValue({ template: '<div>目录</div>' });
    const view = await setup(
      publisher,
      [version],
      {
        ...pack,
        archived: false,
        enabled: false,
        defaultVersionId: null,
        ownerId: 'reviewer',
      },
      ['resource.packages.upload'],
      page(catalog),
    );
    const router = view.vm.$router;
    bindPageRecovery(router);
    const onError = vi.fn();
    router.onError(onError);

    const remove = vi.spyOn(api, 'deletePackage').mockResolvedValue(undefined);
    const purge = vi
      .spyOn(api, 'purge')
      .mockResolvedValue({ packageId: pack.id, pendingFiles: 0 });
    if (publisher) {
      vi.spyOn(api, 'purgePreview').mockResolvedValue(snapshot);
      await view.get(entry).trigger('click');
      await flushPromises();
      await view.get(input).setValue(pack.name);
      await view.get(confirmPurge).trigger('click');
    } else {
      await view.get('[data-testid="detail-delete-package"]').trigger('click');
      await flushPromises();
      await view.get('[data-testid="delete-pkg-confirm"]').trigger('click');
    }
    await flushPromises();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe(
      '/resources/skills/packages/p1',
    );
    expect(view.text()).toContain('资源包已永久删除');
    expect(view.find('[role=alert]').exists()).toBe(false);
    expect(view.find(entry).exists()).toBe(false);
    expect(view.find('[data-testid="detail-delete-package"]').exists()).toBe(
      false,
    );
    expect(view.find('[data-testid="detail-edit-package"]').exists()).toBe(
      false,
    );
    expect(unavailablePage.value).toBe('/resources/skills');
    const link = view.get('a[href="/resources/skills"]');
    await link.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/resources/skills');
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(unavailablePage.value).toBe('');
    expect(remove).toHaveBeenCalledTimes(publisher ? 0 : 1);
    expect(purge).toHaveBeenCalledTimes(publisher ? 1 : 0);
  },
);

it('keeps the draft available when the delete request itself fails', async () => {
  const view = await setup(
    false,
    [version],
    {
      ...pack,
      ownerId: 'reviewer',
      archived: false,
      enabled: false,
      defaultVersionId: null,
    },
    ['resource.packages.upload'],
  );
  vi.spyOn(api, 'deletePackage').mockRejectedValue(new Error('not removed'));
  await view.get('[data-testid="detail-delete-package"]').trigger('click');
  await flushPromises();
  await view.get('[data-testid="delete-pkg-confirm"]').trigger('click');
  await flushPromises();
  expect(view.text()).not.toContain('资源包已永久删除');
  expect(view.find('[role=alert]').exists()).toBe(true);
  expect(view.find('[data-testid="detail-delete-package"]').exists()).toBe(
    true,
  );
});

it('submits a single archived Skill purge after exact-name confirmation', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'purgePreview').mockResolvedValue(snapshot);
  const view = await setup(true, [{ ...version, state: 'withdrawn' }], {
    ...pack,
    defaultVersionId: null,
    archived: true,
  });
  expect(view.findAll(entry)).toHaveLength(1);
  expect(view.find('[data-testid="detail-delete-package"]').exists()).toBe(
    false,
  );
  await view.get(entry).trigger('click');
  await flushPromises();
  expect(view.text()).toContain('独立审计记录仍会保留');
  expect(view.text()).toContain('预计释放 1 KiB');
  const execute = vi
    .spyOn(apiClient, 'post')
    .mockResolvedValue({ packageId: pack.id, pendingFiles: 2 });
  for (const value of [pack.name + ' ', pack.name.toUpperCase()]) {
    await view.get(input).setValue(value);
    expect(view.get(confirmPurge).attributes('disabled')).toBeDefined();
  }
  expect(execute).not.toHaveBeenCalled();
  const verify = vi.fn().mockResolvedValue(undefined);
  const unbind = bindStepUp(verify);
  try {
    await view.get(input).setValue(pack.name);
    await view.get(confirmPurge).trigger('click');
    await flushPromises();
    expect(verify).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    const [path, body, init] = execute.mock.calls[0]!;
    expect(path).toBe('/api/resource/v1/admin/catalog/packages/p1/purge');
    expect(body).toEqual({
      name: pack.name,
      token: purgeSnapshot.token,
    });
    const headers = new Headers(init!.headers);
    expect(headers.get('If-Match')).toBe(snapshot.etag);
    expect(headers.get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/);
    expect(view.vm.$route.path).toBe('/resources/skills');
  } finally {
    unbind();
  }
});

it.each([409, 412])(
  'blocks unknown and active references and invalidates confirmation on %s',
  async (status) => {
    const preview = vi
      .spyOn(api, 'purgePreview')
      .mockResolvedValueOnce({
        ...snapshot,
        data: {
          ...purgeSnapshot,
          reasons: ['assignment', 'installation', 'future'],
        },
      })
      .mockResolvedValue(snapshot);
    const view = await setup(true, [], {
      ...pack,
      kind: 'plugin',
      defaultVersionId: null,
    });
    expect(view.find('[data-testid="detail-delete-package"]').exists()).toBe(
      false,
    );
    await view.get(entry).trigger('click');
    await flushPromises();
    expect(view.text()).toContain('取消有效分配');
    expect(view.text()).toContain('future');
    expect(view.find(confirmPurge).exists()).toBe(false);
    await view.get(refresh).trigger('click');
    await flushPromises();
    const execute = vi
      .spyOn(api, 'purge')
      .mockRejectedValueOnce(
        new ApiError({ status, code: 'resource.conflict', title: 'Conflict' }),
      )
      .mockResolvedValue({ packageId: pack.id, pendingFiles: 0 });
    await view.get(input).setValue(pack.name);
    await view.get(confirmPurge).trigger('click');
    await flushPromises();
    expect(view.find(confirmPurge).exists()).toBe(false);
    await view.get(refresh).trigger('click');
    await flushPromises();
    expect(preview).toHaveBeenCalledTimes(3);
    expect(view.get(confirmPurge).attributes('disabled')).toBeDefined();
    expect(execute).toHaveBeenCalledTimes(1);
    await view.get(input).setValue(pack.name);
    await view.get(confirmPurge).trigger('click');
    await flushPromises();
    expect(view.vm.$route.path).toBe('/resources/plugins');
  },
);

it('requires matching preview name and ETag before allowing a publisher to purge a draft', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });
  const view = await setup(true, [version], {
    ...pack,
    defaultVersionId: null,
  });
  expect(view.find('[data-testid="detail-delete-package"]').exists()).toBe(
    false,
  );
  vi.spyOn(api, 'purgePreview')
    .mockResolvedValueOnce({ ...snapshot, etag: null })
    .mockResolvedValueOnce({
      ...snapshot,
      data: { ...purgeSnapshot, name: 'other' },
    })
    .mockResolvedValue(snapshot);
  await view.get(entry).trigger('click');
  await flushPromises();
  expect(view.find(input).exists()).toBe(false);
  await view.get(refresh).trigger('click');
  await flushPromises();
  expect(view.find(input).exists()).toBe(false);
  await view.get(refresh).trigger('click');
  await flushPromises();
  expect(view.get(confirmPurge).attributes('disabled')).toBeDefined();
});

it('keeps legacy group visibility read-only even for an uploader', async () => {
  const view = await setup(
    false,
    [version],
    { ...pack, ownerId: 'reviewer', visibility: 'groups', groupIds: ['g1'] },
    ['resource.packages.upload'],
  );
  expect(view.text()).not.toContain('安装权限');
  expect(view.find('[data-testid="detail-edit-package"]').exists()).toBe(false);
  expect(view.text()).toContain('原可见范围');
});
it.each(['plugin', 'skill'] as const)(
  'opens the package-level %s policy only on demand',
  async (kind) => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({
      packageId: 'p1',
      scope: 'members',
      groupIds: [],
      memberIds: [],
      requestable: true,
      revision: 1,
    });
    const view = await setup(false, [{ ...version, kind }], { ...pack, kind }, [
      'resource.distributions.manage',
    ]);
    expect(get).not.toHaveBeenCalled();
    await view
      .findAll('[role="tab"]')
      .find((b) => b.text() === '安装权限')!
      .trigger('click');
    await flushPromises();
    expect(get.mock.calls[0]?.[0]).toBe(
      '/api/resource/v1/admin/catalog/packages/p1/install-policy',
    );
    expect(view.text()).toContain('正式成员');
  },
);
