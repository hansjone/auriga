import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { computed } from 'vue';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import { adminEntryKey } from '../src/admin/adminEntry';
import {
  resourceCatalogApi as api,
  type CatalogPackage,
  type CatalogVersion,
} from '../src/admin/resourceCatalogApi';
import ResourcePicker from '../src/admin/ui/ResourcePicker.vue';

const canRead = 'resource.packages.read';
const canPublish = 'resource.versions.publish';
const pack = (id: string, fields: Partial<CatalogPackage> = {}) =>
  ({
    id,
    tenantId: 'tenant',
    name: 'Name ' + id,
    enabled: true,
    kind: 'skill',
    ...fields,
  }) as CatalogPackage;
const version = (
  packageId: string,
  id: string,
  fields: Partial<CatalogVersion> = {},
) =>
  ({
    id,
    packageId,
    version: id,
    kind: 'skill',
    state: 'published',
    ...fields,
  }) as CatalogVersion;
let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  vi.restoreAllMocks();
});
function render(
  permissions = [canRead, canPublish],
  locale: 'zh-CN' | 'en' = 'zh-CN',
  entry = (s: string) => s,
) {
  const view = mount(ResourcePicker, {
    props: {
      packageId: '',
      versionId: '',
      kind: 'skill',
      tenantId: 'tenant',
      permissions,
    },
    global: {
      plugins: [createAurigaI18n(locale)],
      provide: { [adminEntryKey as symbol]: computed(() => entry) },
      stubs: {
        ElSelect: {
          name: 'ElSelect',
          props: ['modelValue', 'disabled'],
          emits: ['update:modelValue'],
          template:
            '<section :aria-disabled="String(disabled)"><slot /></section>',
        },
        ElOption: { props: ['label'], template: '<span>{{label}}</span>' },
      },
    },
  });
  close = () => view.unmount();
  return view;
}
it('links an empty skill catalog in a separate tab and refreshes without submitting the form', async () => {
  const load = vi
    .spyOn(api, 'packages')
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValue({ items: [pack('s')] });
  const view = render();
  await flushPromises();
  const hint = view.get('[data-testid="distribution-hint"]');
  expect(hint.text()).toContain('暂无可用技能');
  const link = hint.get('a');
  expect(link.attributes('href')).toBe('/resources/skills');
  expect(link.attributes('target')).toBe('_blank');
  expect(link.attributes('rel')).toContain('noopener');
  expect(hint.get('button').attributes('type')).toBe('button');
  await hint.get('button').trigger('click');
  await flushPromises();
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.text()).toContain('Name s');
  expect(view.find('[data-testid="distribution-hint"]').exists()).toBe(false);
});
it('does not link to a hidden catalog or back to distribution', async () => {
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
  const view = render([], 'en');
  await flushPromises();
  expect(view.text()).toContain('resource administrator');
  expect(view.find('a').exists()).toBe(false);
  await view.setProps({ permissions: [canRead] });
  expect(view.get('a').attributes('href')).toBe('/resources/skills');
  close?.();
  const restricted = render([canRead], 'en', (p) => p + '/distribution');
  await flushPromises();
  expect(restricted.find('a').exists()).toBe(false);
});
it('reads later pages and excludes incompatible, archived, disabled and retired candidates', async () => {
  const packages = vi
    .spyOn(api, 'packages')
    .mockResolvedValueOnce({
      items: [
        pack('off', { enabled: false }),
        pack('archived', { archived: true }),
        pack('other', { tenantId: 'different' }),
        pack('wrong', { kind: 'plugin' }),
      ],
      nextCursor: 'p2',
    })
    .mockResolvedValueOnce({ items: [pack('valid'), pack('valid')] });
  const versions = vi
    .spyOn(api, 'versions')
    .mockResolvedValueOnce({
      items: [
        version('valid', 'draft', { state: 'draft' }),
        version('other', 'cross'),
        version('valid', 'retired', { filesRetired: true }),
        version('valid', 'wrong', { kind: 'plugin' }),
      ],
      nextCursor: 'v2',
    })
    .mockResolvedValueOnce({ items: [version('valid', '1.0.0')] });
  const view = render();
  await flushPromises();
  expect(packages).toHaveBeenLastCalledWith('p2', 'skill', 50);
  expect(view.findAll('section')[0]!.text()).toBe('Name valid');
  await view.setProps({ packageId: 'val' });
  expect(versions).not.toHaveBeenCalled();
  await view.setProps({ packageId: 'valid' });
  await flushPromises();
  expect(versions).toHaveBeenLastCalledWith('valid', 'v2', 50);
  expect(view.findAll('section')[1]!.text()).toContain('1.0.0');
  expect(view.text()).not.toMatch(/draft|retired|cross|wrong/);
  view
    .getComponent({ name: 'ElSelect' })
    .vm.$emit('update:modelValue', undefined);
  expect(view.emitted('update:packageId')).toEqual([['']]);
  expect(view.emitted('update:versionId')).toEqual([['']]);
});
it('rejects a cursor loop without showing a partial list and can retry', async () => {
  vi.spyOn(api, 'packages')
    .mockResolvedValueOnce({ items: [pack('partial')], nextCursor: 'again' })
    .mockResolvedValueOnce({ items: [], nextCursor: 'again' })
    .mockResolvedValueOnce({ items: [pack('fresh')] });
  const view = render();
  await flushPromises();
  expect(view.get('[role="alert"]').text()).toContain('无法读取资源');
  expect(view.text()).not.toContain('partial');
  expect(view.find('[data-testid="distribution-hint"]').exists()).toBe(false);
  await view.get('[role="alert"] button').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('Name fresh');
  expect(view.find('[role="alert"]').exists()).toBe(false);
});
it('keeps a denied read separate from an empty catalog', async () => {
  vi.spyOn(api, 'packages').mockRejectedValue(
    new ApiError({
      status: 403,
      code: 'common.forbidden',
      title: 'private-fixture',
    }),
  );
  const view = render();
  await flushPromises();
  expect(view.get('[role="alert"]').text()).toContain('权限');
  expect(view.text()).not.toMatch(/暂无可用|private-fixture/);
  expect(view.find('a').exists()).toBe(false);
  expect(view.find('[data-testid="assignment-package"]').exists()).toBe(false);
});
it('offers an authorized published list and distinguishes errors from no versions', async () => {
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [pack('s')] });
  vi.spyOn(api, 'versions')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      items: [version('s', 'old', { state: 'withdrawn' })],
    })
    .mockResolvedValue({ items: [version('s', '1.0.1')] });
  const view = render();
  await flushPromises();
  await view.setProps({ packageId: 's' });
  await flushPromises();
  expect(view.get('[role="alert"]').text()).toContain('无法读取版本');
  expect(view.find('a').exists()).toBe(false);
  await view.get('[role="alert"] button').trigger('click');
  await flushPromises();
  const hint = view.get('[data-testid="distribution-hint"]');
  expect(hint.text()).toContain('没有可分发的已发布版本');
  expect(hint.get('a').attributes('href')).toBe('/resources/skills/published');
  await view.setProps({ permissions: [canRead] });
  expect(hint.get('a').attributes('href')).toBe('/resources/skills');
  await hint.get('button').trigger('click');
  await flushPromises();
  expect(view.find('[role="alert"]').exists()).toBe(false);
  expect(view.text()).toContain('1.0.1');
});
it('abandons a late version page on switch or clear and never keeps the spinner active', async () => {
  vi.spyOn(api, 'packages').mockResolvedValue({
    items: [pack('p'), pack('q')],
  });
  let done!: (v: { items: CatalogVersion[]; nextCursor: string }) => void;
  const versions = vi
    .spyOn(api, 'versions')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    )
    .mockResolvedValueOnce({ items: [version('q', '2.0')] });
  const view = render();
  await flushPromises();
  await view.setProps({ packageId: 'p' });
  await view.setProps({ packageId: '' });
  expect(view.text()).not.toContain('加载中');
  await view.setProps({ packageId: 'q' });
  await flushPromises();
  done({ items: [version('p', 'stale')], nextCursor: 'ignored' });
  await flushPromises();
  expect(versions).toHaveBeenCalledTimes(2);
  expect(view.text()).not.toContain('stale');
  expect(view.text()).toContain('2.0');
  expect(view.findAll('section')[1]!.attributes('aria-disabled')).toBe('false');
});
it('does not fetch later pages after leaving the picker', async () => {
  let done!: (v: { items: CatalogPackage[]; nextCursor: string }) => void;
  const read = vi.spyOn(api, 'packages').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  render();
  close?.();
  close = undefined;
  done({ items: [], nextCursor: 'ignored' });
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(1);
});
