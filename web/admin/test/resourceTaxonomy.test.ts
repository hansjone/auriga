import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, it, expect, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import { adminApi } from '../src/admin/api';
import { apiClient } from '../src/api';
import {
  taxonomyApi,
  indexTerms,
  type Taxonomy,
} from '../src/admin/resourceTaxonomy';
import ResourceTaxonomyView from '../src/views/resources/ResourceTaxonomyView.vue';

const data: Taxonomy = {
  revision: 3,
  categories: [
    {
      id: 'office',
      zh: '办公',
      en: 'Office',
      sort: 1,
      icon: '',
      enabled: true,
    },
    {
      id: 'design',
      zh: '设计',
      en: 'Design',
      sort: 2,
      icon: '',
      enabled: true,
    },
    {
      id: 'archive',
      zh: '旧',
      en: 'Legacy',
      sort: 3,
      icon: '',
      enabled: false,
    },
  ],
  tags: [{ id: 'slides', zh: '演示', en: 'Slides', aliases: ['PPT'] }],
  packages: Array.from({ length: 24 }, (_, i) => ({
    id: 'p' + i,
    kind: i % 2 ? 'plugin' : 'skill',
    name: 'Package ' + i,
    categoryIds: i === 0 ? ['office'] : [],
    localizedTags: { en: ['ppt', 'Slides'], 'zh-CN': ['演示', '演示文稿'] },
  })),
};
let wrapper: VueWrapper;
afterEach(() => {
  wrapper?.unmount();
  vi.restoreAllMocks();
});
async function open(permissions = ['resource.versions.publish']) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:all(.*)*', component: ResourceTaxonomyView }],
  });
  await router.push('/resources/taxonomy');
  vi.spyOn(adminApi, 'membership').mockResolvedValue({ permissions } as Awaited<
    ReturnType<typeof adminApi.membership>
  >);
  vi.spyOn(taxonomyApi, 'read').mockResolvedValue(data);
  const change = vi
    .spyOn(taxonomyApi, 'change')
    .mockResolvedValue({ ...data, revision: 4 });
  wrapper = mount(ResourceTaxonomyView, {
    global: { plugins: [router, createAurigaI18n('en')] },
  });
  await flushPromises();
  return change;
}
it('recognizes aliases and counts each package only once', () => {
  const idx = indexTerms(data);
  expect(idx.unknown).toEqual(['演示文稿']);
  expect(idx.usage.get('slides')).toBe(24);
  expect(idx.counts.get('office')).toEqual({ skill: 1, plugin: 0 });
});
it('assigns both categories to all matching pages while excluding classified resources', async () => {
  const change = await open();
  await wrapper.get('[data-testid=tax-category]').setValue(':none');
  await wrapper.get('input[type=search]').setValue('slides');
  expect(wrapper.findAll('tbody tr')).toHaveLength(20);
  await wrapper
    .findAll('button')
    .find((b) => b.text() === 'Select all results')!
    .trigger('click');
  await wrapper.get('[data-testid=tax-batch]').trigger('click');
  await flushPromises();
  const primary = wrapper.get('[data-testid=primary-category]');
  expect(primary.text()).not.toContain('Legacy');
  await primary.setValue('design');
  await wrapper.get('[data-testid=secondary-category]').setValue('office');
  await wrapper.get('.tax-form').trigger('submit');
  await flushPromises();
  expect(change).toHaveBeenCalledWith(
    {
      action: 'assign',
      categoryIds: ['design', 'office'],
      packageIds: data.packages.slice(1).map((p) => p.id),
    },
    3,
  );
  expect(wrapper.text()).toContain('0 selected');
});
it('resets selection when filters change and supports creating and merging categories', async () => {
  const change = await open();
  await wrapper.get('thead input').setValue(true);
  expect(wrapper.text()).toContain('20 selected');
  await wrapper.get('input[type=search]').setValue('foo');
  expect(wrapper.text()).toContain('0 selected');
  await wrapper.get('[data-testid=categories]').trigger('click');
  await wrapper.get('[data-testid=tax-new]').trigger('click');
  await flushPromises();
  await wrapper.get('[data-testid=tax-zh]').setValue('图像');
  await wrapper.get('.tax-form').trigger('submit');
  await flushPromises();
  expect(change).toHaveBeenCalledWith(
    {
      action: 'saveCategory',
      zh: '图像',
      en: '图像',
      sort: 13,
      icon: '',
      enabled: true,
    },
    3,
  );
  await wrapper.get('[data-testid=tax-edit]').trigger('click');
  await flushPromises();
  expect(wrapper.get('.tax-toggle input').attributes('disabled')).toBeDefined();
  await wrapper
    .findAll('button')
    .find((b) => b.text() === 'Cancel')!
    .trigger('click');
  await flushPromises();
  await wrapper.get('[data-testid=tax-merge]').trigger('click');
  await flushPromises();
  const target = wrapper.get('.tax-form select');
  expect(target.text()).not.toContain('Legacy');
  await target.setValue('design');
  await wrapper.get('.tax-form').trigger('submit');
  await flushPromises();
  expect(change).toHaveBeenLastCalledWith(
    { action: 'mergeCategory', id: 'office', targetId: 'design' },
    4,
  );
});
it('maps an unlisted label to an existing tag with its aliases intact', async () => {
  const change = await open();
  await wrapper.get('[data-testid=tagsAdmin]').trigger('click');
  await wrapper.get('[data-testid=tax-unknown]').setValue('演示文稿');
  await wrapper.get('[data-testid=tax-alias-for]').setValue('slides');
  await wrapper.get('[data-testid=tax-add-alias]').trigger('click');
  await flushPromises();
  await wrapper.get('.tax-form').trigger('submit');
  await flushPromises();
  expect(change).toHaveBeenCalledWith(
    { action: 'saveTag', ...data.tags[0], aliases: ['PPT', '演示文稿'] },
    3,
  );
});
it('does not expose editing to reviewers or fetch without permission', async () => {
  await open(['resource.versions.review']);
  expect(wrapper.find('[data-testid=tax-batch]').exists()).toBe(false);
  expect(wrapper.text()).toContain('Read only');
  wrapper.unmount();
  vi.restoreAllMocks();
  await open([]);
  expect(taxonomyApi.read).not.toHaveBeenCalled();
  expect(wrapper.text()).toContain('Permission denied');
});
it('sends the snapshot revision and an idempotency key', async () => {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue(data);
  const edit = { action: 'mergeTag' as const, id: 'a', targetId: 'b' };
  await taxonomyApi.change(edit, 12);
  expect(post).toHaveBeenCalledWith(
    '/api/resource/v1/admin/catalog/taxonomy',
    edit,
    { headers: { 'If-Match': '"12"', 'Idempotency-Key': expect.any(String) } },
  );
});
it('drops stale controls on a conflict and can refresh', async () => {
  const change = await open();
  change.mockRejectedValueOnce(
    new ApiError({ status: 412, title: 'Conflict', code: 'common.conflict' }),
  );
  await wrapper.get('[data-testid=categories]').trigger('click');
  await wrapper.get('[data-testid=tax-edit]').trigger('click');
  await flushPromises();
  await wrapper.get('.tax-form').trigger('submit');
  await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('412');
  expect(wrapper.find('.tax-form').exists()).toBe(false);
  await wrapper
    .findAll('button')
    .find((b) => b.text() === 'Refresh')!
    .trigger('click');
  await flushPromises();
  expect(taxonomyApi.read).toHaveBeenCalledTimes(2);
});
