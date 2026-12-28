import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import Panel from '../src/views/resources/ResourceUploadPanel.vue';
import {
  resourceCatalogApi as api,
  type CatalogPackage,
  type CatalogVersion,
} from '../src/admin/resourceCatalogApi';
import * as parser from '../src/admin/resourceUploadParser';
import { File as NodeFile } from 'node:buffer';
const manifest = {
  schemaVersion: 1,
  kind: 'skill',
  name: 'sample',
  version: '1.0.0',
  localizedTags: { en: ['Example'], 'zh-CN': ['示例'] },
  usage: { en: 'Run the check.', 'zh-CN': '执行检查。' },
  displayName: { en: 'Sample', 'zh-CN': '示例' },
  description: { en: 'Test', 'zh-CN': '测试' },
  author: { displayName: 'Alice' },
  license: 'MIT',
  permissions: { tools: [], outboundHosts: [], dataAccess: [] },
  runtimes: [],
  artifacts: [],
  signature: { mode: 'detached', algorithm: 'Ed25519' },
  skill: {
    entry: 'SKILL.md',
    contentProfile: 'text-only',
    dshVersionRange: '*',
  },
} as parser.ResourceSource['manifest'];
const file = new NodeFile(['x'], 'skill.tar.gz') as unknown as File;
const pack = {
  id: 'p1',
  name: 'sample',
  kind: 'skill',
  revision: 1,
  tenantId: 'tenant',
  ownerId: 'owner',
  createdAt: '2026-11-18T00:00:00Z',
  enabled: true,
  defaultVersionId: null,
  visibility: 'tenant',
  groupIds: [],
} as CatalogPackage;
const draft = {
  id: 'v1',
  packageId: 'p1',
  kind: 'skill',
  version: '1.0.0',
  state: 'draft',
  revision: 2,
  manifest,
} as CatalogVersion;
const wrappers: ReturnType<typeof mount>[] = [];
function setup() {
  vi.spyOn(parser, 'parseResourceSource').mockResolvedValue({
    manifest,
    hasUploadManifest: true,
    payload: file,
    embedded: false,
  });
  vi.spyOn(parser, 'finalizeResourceUpload').mockResolvedValue({
    manifest,
    file,
    artifacts: [file],
    metadata: {
      version: '1.0.0',
      expectedDigest: 'sha256:' + 'a'.repeat(64),
    },
  });
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'create').mockResolvedValue(pack);
  vi.spyOn(api, 'get').mockResolvedValue({ data: pack, etag: '"3"' });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'upload').mockResolvedValue(draft);
  vi.spyOn(api, 'submit').mockResolvedValue({
    reviewId: 'r1',
    version: draft,
  } as Awaited<ReturnType<typeof api.submit>>);
  const wrapper = mount(Panel, {
    props: { kind: 'skill', author: 'Alice', canSubmit: true },
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  wrappers.push(wrapper);
  return wrapper;
}
async function select(w: ReturnType<typeof mount>) {
  const input = w.get('[data-testid="catalog-folder"]');
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  });
  await input.trigger('change');
  await flushPromises();
}
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.restoreAllMocks();
});
it('previews without resource ID or raw manifest inputs and requires permission confirmation', async () => {
  const w = setup();
  await select(w);
  expect(w.find('[data-testid="catalog-manifest"]').exists()).toBe(false);
  expect(w.text()).not.toContain('资源 ID');
  expect(
    w.get('[data-testid="upload-submit"]').attributes('disabled'),
  ).toBeDefined();
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  expect(api.create).toHaveBeenCalledWith(
    { name: 'sample', kind: 'skill', visibility: 'tenant', groupIds: [] },
    expect.any(String),
  );
  expect(api.upload).toHaveBeenCalledWith(
    'p1',
    expect.any(Object),
    file,
    [file],
    '"3"',
    expect.any(String),
  );
  expect(api.submit).toHaveBeenCalledWith(
    'p1',
    'v1',
    expect.any(String),
    '"2"',
    expect.any(String),
  );
  expect(w.emitted('completed')).toHaveLength(1);
});
it('loads the plugin platform from the manifest and submits the selection', async () => {
  const w = setup();
  await w.setProps({ kind: 'plugin' });
  const pluginManifest = {
    ...manifest,
    kind: 'plugin',
    plugin: { packageName: 'sample', dshVersionRange: '*' },
    artifacts: [
      {
        id: 'payload',
        role: 'payload',
        digest: 'sha256:' + 'a'.repeat(64),
        sizeBytes: 1,
        mediaType: 'application/gzip',
        os: 'windows',
        arch: 'any',
      },
    ],
  } as const;
  vi.mocked(parser.parseResourceSource).mockResolvedValue({
    manifest: { ...pluginManifest, artifacts: [...pluginManifest.artifacts] },
    hasUploadManifest: true,
    payload: file,
    embedded: false,
  });
  const input = w.get('[data-testid="catalog-artifacts"]');
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  });
  await input.trigger('change');
  await flushPromises();
  const platform = w.get<HTMLSelectElement>('[data-testid="upload-platform"]');
  expect(platform.element.value).toBe('windows');
  await platform.setValue('linux');
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  expect(parser.finalizeResourceUpload).toHaveBeenCalledWith(
    expect.objectContaining({
      manifest: expect.objectContaining({
        artifacts: [expect.objectContaining({ os: 'windows' })],
      }),
    }),
    expect.objectContaining({
      artifacts: [expect.objectContaining({ os: 'linux' })],
    }),
  );
});

it('uploads an edited imported manifest as a new version of the existing resource', async () => {
  const w = setup();
  const preparedArchive = {
    manifest,
    file,
    artifacts: [file],
    metadata: { version: '1.0.0', expectedDigest: 'sha256:' + 'a'.repeat(64) },
  };
  vi.mocked(parser.parseResourceSource).mockResolvedValue({
    manifest,
    hasUploadManifest: true,
    preparedArchive,
    payload: file,
    embedded: false,
  });
  vi.mocked(api.get).mockResolvedValue({
    data: { ...pack, visibility: 'members' },
    etag: '"3"',
  });
  await w.setProps({
    upgradeTarget: {
      packageId: pack.id,
      name: pack.name,
      latestVersion: '0.9.0',
      visibility: 'members',
      groupIds: [],
    },
  });
  await select(w);
  expect(w.get('[data-testid=upgrade-visibility]').text()).toContain(
    '内部成员',
  );
  expect(
    w.findAll('option').some((o) => o.attributes('value') === 'tenant'),
  ).toBe(false);
  expect(
    w.get('[data-testid="upload-name"]').attributes('readonly'),
  ).toBeDefined();
  await w.get('[data-testid="upload-tags-en"]').setValue('Updated');
  await w.get('[data-testid="upload-usage-zh-CN"]').setValue('执行新版本。');
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();

  expect(parser.finalizeResourceUpload).toHaveBeenCalledWith(
    expect.objectContaining({ preparedArchive }),
    expect.objectContaining({
      localizedTags: { en: ['Updated'], 'zh-CN': ['示例'] },
      usage: { en: 'Run the check.', 'zh-CN': '执行新版本。' },
    }),
  );
  expect(api.create).not.toHaveBeenCalled();
  expect(api.upload).toHaveBeenCalledWith(
    pack.id,
    preparedArchive.metadata,
    file,
    [file],
    '"3"',
    expect.any(String),
  );
});
it.each([
  ['members', [], 'tenant', []],
  ['tenant', [], 'members', []],
  ['groups', ['a', 'b'], 'groups', ['a', 'c']],
  ['groups', ['a'], 'groups', ['a', 'b']],
] as const)(
  'blocks an upgrade if the scope changes before upload (%s/%j to %s/%j)',
  async (visibility, before, afterVisibility, after) => {
    const w = setup();
    await w.setProps({
      upgradeTarget: {
        packageId: pack.id,
        name: pack.name,
        visibility,
        groupIds: [...before],
      },
    });
    vi.mocked(api.get)
      .mockResolvedValueOnce({
        data: { ...pack, visibility, groupIds: [...before] },
        etag: '"2"',
      })
      .mockResolvedValueOnce({
        data: { ...pack, visibility: afterVisibility, groupIds: [...after] },
        etag: '"3"',
      });
    await select(w);
    await w.get('[data-testid="permissions-confirm"]').setValue(true);
    await w.get('[data-testid="catalog-upload"]').trigger('submit');
    await flushPromises();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.submit).not.toHaveBeenCalled();
    expect(w.get('[role="alert"]').text()).toContain('文件未上传');
    expect(w.find('[data-testid="upload-retry"]').exists()).toBe(false);
    expect(w.get('[data-testid="permissions-confirm"]').element).toHaveProperty(
      'checked',
      false,
    );
    expect(
      w.get('[data-testid="upload-submit"]').attributes('disabled'),
    ).toBeDefined();
  },
);
it('keeps the same group set if the server reorders it', async () => {
  const w = setup();
  await w.setProps({
    upgradeTarget: {
      packageId: pack.id,
      name: pack.name,
      visibility: 'groups',
      groupIds: ['a', 'b'],
    },
  });
  vi.mocked(api.get).mockResolvedValue({
    data: { ...pack, visibility: 'groups', groupIds: ['b', 'a'] },
    etag: '"4"',
  });
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(api.upload).toHaveBeenCalledWith(
    pack.id,
    expect.anything(),
    file,
    [file],
    '"4"',
    expect.any(String),
  );
});
it('checks visibility when a new upload resolves to a package with the same name', async () => {
  const w = setup();
  vi.mocked(api.packages).mockResolvedValue({
    items: [{ ...pack, visibility: 'members' }],
  });
  vi.mocked(api.get).mockResolvedValue({
    data: { ...pack, visibility: 'members' },
    etag: '"4"',
  });
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(w.get('[role="alert"]').text()).toContain('刷新目录');
  expect(api.create).not.toHaveBeenCalled();
  expect(api.upload).not.toHaveBeenCalled();
});
it('normalizes manually entered group IDs before comparing the server scope', async () => {
  const w = setup();
  const id = 'ABCDEF01-1234-4678-9ABC-DEF123456789';
  const group = {
    ...pack,
    visibility: 'groups' as const,
    groupIds: [id.toLowerCase()],
  };
  vi.mocked(api.create).mockResolvedValue(group);
  vi.mocked(api.get).mockResolvedValue({ data: group, etag: '"3"' });
  await select(w);
  const selector = w
    .findAll('select')
    .find((x) => x.find('option[value=groups]').exists())!;
  await selector.setValue('groups');
  const label = w.findAll('label').find((x) => x.text().includes('组 ID'))!;
  await label.get('input').setValue(id);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({ groupIds: [id.toLowerCase()] }),
    expect.any(String),
  );
  expect(api.upload).toHaveBeenCalledOnce();
});
it('matches a package beyond the first page and saves only a draft', async () => {
  const w = setup();
  vi.mocked(api.packages)
    .mockResolvedValueOnce({ items: [], nextCursor: 'next' })
    .mockResolvedValueOnce({ items: [pack] });
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(api.packages).toHaveBeenNthCalledWith(2, 'next', 'skill');
  expect(api.create).not.toHaveBeenCalled();
  expect(api.submit).not.toHaveBeenCalled();
});
it('finds duplicate versions beyond the first page and never uploads', async () => {
  const w = setup();
  vi.mocked(api.packages).mockResolvedValue({ items: [pack] });
  vi.mocked(api.versions)
    .mockResolvedValueOnce({ items: [], nextCursor: 'older' })
    .mockResolvedValueOnce({ items: [draft] });
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('版本 1.0.0 已存在');
  expect(api.upload).not.toHaveBeenCalled();
});
it('retries submission with its original key and does not upload the saved draft again', async () => {
  const w = setup();
  vi.mocked(api.submit).mockRejectedValueOnce(
    new ApiError({
      status: 503,
      code: 'common.internal',
      title: 'Unavailable',
    }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  expect(w.text()).toContain('草稿已保存');
  await w.get('[data-testid="upload-retry"]').trigger('click');
  await flushPromises();
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(api.submit).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.submit).mock.calls[0]).toEqual(
    vi.mocked(api.submit).mock.calls[1],
  );
});
it('ignores a stale parse after a newer selection', async () => {
  const w = setup();
  let finish: (s: parser.ResourceSource) => void = () => {};
  vi.mocked(parser.parseResourceSource).mockReturnValueOnce(
    new Promise((r) => {
      finish = r;
    }),
  );
  const input = w.get('[data-testid="catalog-folder"]');
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  });
  await input.trigger('change');
  await input.trigger('change');
  await flushPromises();
  finish({
    manifest: { ...manifest, name: 'stale' },
    payload: file,
    embedded: false,
  });
  await flushPromises();
  expect(
    (w.get('[data-testid="upload-name"]').element as HTMLInputElement).value,
  ).toBe('sample');
});
it('does not submit after navigating away while upload is in flight', async () => {
  const w = setup();
  let finish: (v: CatalogVersion) => void = () => {};
  vi.mocked(api.upload).mockReturnValueOnce(
    new Promise((r) => {
      finish = r;
    }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  w.unmount();
  finish(draft);
  await flushPromises();
  expect(api.submit).not.toHaveBeenCalled();
});
it('preserves upload bytes, ETag and idempotency key after an uncertain upload result', async () => {
  const w = setup();
  vi.mocked(api.upload).mockRejectedValueOnce(new Error('Network interrupted'));
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  await w.get('[data-testid="upload-retry"]').trigger('click');
  await flushPromises();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.upload).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.upload).mock.calls[0]).toEqual(
    vi.mocked(api.upload).mock.calls[1],
  );
});
it('allows correcting a definite upload rejection with a fresh operation', async () => {
  const w = setup();
  vi.mocked(api.upload).mockRejectedValueOnce(
    new ApiError({
      status: 400,
      code: 'common.validation_failed',
      title: 'Invalid',
      detail: '清单中的运行时版本范围无效',
      errors: [
        {
          field: '/runtimes/0/versionRange',
          code: 'invalid_range',
          message: '请使用有效的版本范围',
        },
      ],
      traceId: '708bac8228f44f699bc77cca44877ed4',
    }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  const alert = w.get('[role="alert"]').text();
  expect(alert).toContain('清单中的运行时版本范围无效');
  expect(alert).toContain('/runtimes/0/versionRange');
  expect(alert).toContain('请使用有效的版本范围');
  expect(alert).toContain('HTTP 400');
  expect(alert).toContain('common.validation_failed');
  expect(alert).toContain('708bac8228f44f699bc77cca44877ed4');
  expect(w.find('[data-testid="upload-retry"]').exists()).toBe(false);
  expect(
    w.get('[data-testid="upload-name"]').attributes('disabled'),
  ).toBeUndefined();
});

it('shows the server path and limit when plugin archive validation rejects the depth', async () => {
  const w = setup();
  const path = 'package/node_modules/a/too-deep.js';
  vi.mocked(api.upload).mockRejectedValueOnce(
    new ApiError({
      status: 400,
      code: 'common.validation_failed',
      title: 'Invalid',
      params: { rule: 'plugin_archive_path_depth', path, maxDepth: 16 },
    }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  expect(w.text()).toContain('超过 16 段');
  expect(w.text()).toContain(path);
  expect(w.text()).toContain('plugin_archive_path_depth');
});
it('shows the archive format diagnostics returned by the server', async () => {
  const w = setup();
  vi.mocked(api.upload).mockRejectedValueOnce(
    new ApiError({
      status: 400,
      code: 'common.validation_failed',
      title: 'Bad Request',
      detail: '请求无效。',
      params: {
        archiveFormat: 'POSIX ustar',
        unsupportedExtensions: ['PAX', 'GNU', 'sparse'],
      },
    }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="catalog-upload"]').trigger('submit');
  await flushPromises();
  const alert = w.get('[role="alert"]').text();
  expect(alert).toContain('POSIX ustar');
  expect(alert).toContain('PAX, GNU, sparse');
  expect(alert).toContain('HTTP 400');
});
it.each([400, 403, 409, 412])(
  'opens the saved draft after definite submission rejection %s instead of uploading the version again',
  async (status) => {
    const w = setup();
    vi.mocked(api.submit).mockRejectedValueOnce(
      new ApiError({ status, code: 'common.conflict', title: 'Rejected' }),
    );
    await select(w);
    await w.get('[data-testid="permissions-confirm"]').setValue(true);
    await w.get('[data-testid="catalog-upload"]').trigger('submit');
    await flushPromises();
    expect(w.text()).toContain('草稿已保存');
    expect(w.text()).not.toContain('修改版本号');
    expect(w.find('[data-testid="catalog-upload"]').exists()).toBe(false);
    expect(w.find('[data-testid="upload-retry"]').exists()).toBe(false);
    await w.get('[data-testid="upload-open-draft"]').trigger('click');
    expect(w.emitted('resumeDraft')).toEqual([[draft]]);
    expect(api.upload).toHaveBeenCalledTimes(1);
  },
);
it('explains an invisible name conflict and leaves the name editable', async () => {
  const w = setup();
  vi.mocked(api.create).mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'common.conflict', title: 'Conflict' }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('同名资源已存在但你无权查看，请换名或联系管理员');
  expect(
    w.get('[data-testid="upload-name"]').attributes('disabled'),
  ).toBeUndefined();
  expect(api.upload).not.toHaveBeenCalled();
});
it('distinguishes a visible package created concurrently from an invisible name conflict', async () => {
  const w = setup();
  vi.mocked(api.packages)
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({ items: [pack] });
  vi.mocked(api.create).mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'common.conflict', title: 'Conflict' }),
  );
  await select(w);
  await w.get('[data-testid="permissions-confirm"]').setValue(true);
  await w.get('[data-testid="upload-draft"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('状态发生冲突');
  expect(w.text()).not.toContain('无权查看');
  expect(api.upload).not.toHaveBeenCalled();
});
it('shows editable metadata notices and clear unsigned/snapshot information', async () => {
  const w = setup();
  vi.mocked(parser.parseResourceSource).mockResolvedValueOnce({
    manifest: { ...manifest, name: 'a'.repeat(80) },
    payload: file,
    hasUploadManifest: true,
    embedded: false,
    warnings: ['nameInvalid', 'rangeDefaulted'],
  });
  await select(w);
  expect(w.get('[data-testid="upload-name"]').element).toHaveProperty(
    'value',
    'a'.repeat(80),
  );
  expect(w.get('[data-testid="upload-preview-notices"]').text()).toContain(
    '兼容范围',
  );
  expect(w.text()).toContain('未签发（发布时由平台签名）');
  expect(w.text()).toContain('规范 SKILL.md 顶部格式');
  expect(w.text()).not.toContain(' ?');
});
