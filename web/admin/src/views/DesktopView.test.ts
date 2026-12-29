import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { Blob as NodeBlob } from 'node:buffer';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import DesktopView from './DesktopView.vue';
import ActionConfirm from '../admin/ActionConfirm.vue';
const api = vi.hoisted(() => ({
  membership: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
  request: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('../admin/api', () => ({ adminApi: { membership: api.membership } }));
vi.mock('../api', () => ({ apiClient: api }));
vi.mock('../admin/stepUp', async (load) => ({
  ...(await load<typeof import('../admin/stepUp')>()),
  requestStepUp: api.verify,
}));
const base = '/api/resource/v1/admin/desktop/releases';
const spki = generateKeyPairSync('ed25519').publicKey.export({
  type: 'spki',
  format: 'der',
});
const fingerprint = createHash('sha256').update(spki).digest('hex');
const body = {
  schema: 2,
  product: 'Auriga Desktop',
  platform: 'win-x64',
  packageId: 'package-2',
  sequence: 2,
  version: '2.0.0',
  channel: 'beta',
  minimumVersion: '1.0.0',
  rolloutPercentage: 25,
  rollbackFrom: '3.0.0',
  sizeBytes: 3,
  sha256: createHash('sha256').update('zip').digest('hex'),
  publishedAt: '2026-11-12T00:00:00Z',
  notAfter: '2099-12-01T00:00:00Z',
  notes: 'release',
  components: {
    nodeVersion: '24.0.0',
    dshVersion: '0.2.1',
    pluginVersion: '1.0.0',
  },
  signature: {
    alg: 'Ed25519',
    kid: 'auriga-desktop-release-1',
    value: 'a'.repeat(86),
  },
};
const ledger = {
  highestSequence: 1,
  items: [],
  channels: {},
  publicKeySpki: spki.toString('base64'),
  publicKeyFingerprint: fingerprint,
};
const denied = (code: string, status = 403) =>
  new ApiError({ title: 'Error', code, status });
function view(locale: 'zh-CN' | 'en' = 'zh-CN') {
  return mount(DesktopView, {
    global: { plugins: [createAurigaI18n(locale)] },
  });
}
function file(data: string | Uint8Array, name: string) {
  const bytes =
    typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const result = new File([new Uint8Array(bytes)], name);
  Object.defineProperty(result, 'text', {
    value: async () => new TextDecoder().decode(bytes),
  });
  Object.defineProperty(result, 'slice', {
    value: (start = 0, end = bytes.length) => ({
      arrayBuffer: async () => bytes.slice(start, end).buffer,
    }),
  });
  return result;
}
async function select(
  wrapper: ReturnType<typeof view>,
  manifest = body,
  bytes: string | Uint8Array = 'zip',
  filename = 'setup.exe',
) {
  for (const [index, value] of [
    file(JSON.stringify(manifest), 'release.json'),
    file(bytes, filename),
  ].entries()) {
    const input = wrapper.findAll('input[type="file"]')[index]!;
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [value],
    });
    await input.trigger('change');
  }
  await flushPromises();
  return wrapper
    .findAll('button')
    .find((b) => ['校验文件', 'Validate files'].includes(b.text()))!
    .trigger('click')
    .then(flushPromises);
}
async function confirm(wrapper: ReturnType<typeof view>) {
  await wrapper.find('input[type="checkbox"]').setValue(true);
  await wrapper.find('form').trigger('submit');
  await flushPromises();
}
afterEach(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
    Response.json(await api.get(url, init)),
  );
  api.membership.mockResolvedValue({
    permissions: ['resource.versions.publish', 'iam.network.manage'],
  });
  api.get.mockImplementation(async (path: string) =>
    path.startsWith('/api/iam')
      ? { items: [] }
      : path.includes('/desktop/latest')
        ? body
        : structuredClone(ledger),
  );
  api.request.mockImplementation(async (path: string) =>
    path.endsWith('/preflight') ? { publicKeyFingerprint: fingerprint } : body,
  );
});
const checkPackage = '[data-test="check-archive-win-x64-beta"]';
function withOnlineVersion() {
  api.get.mockResolvedValue({
    ...ledger,
    channels: { beta: body },
    items: [{ manifest: body, withdrawn: false }],
  });
  return view();
}

it('手动按渠道核验公开清单、在线文件及最终清单，刷新后清掉下载入口', async () => {
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(body))
    .mockResolvedValueOnce(new Response('zip'))
    .mockResolvedValueOnce(Response.json({ ...body }));
  vi.stubGlobal('fetch', response);
  const wrapper = withOnlineVersion();
  await flushPromises();
  expect(response).not.toHaveBeenCalled();
  expect(wrapper.findAll('[data-test^="check-archive-"]')).toHaveLength(1);
  expect(wrapper.find('a[download]').exists()).toBe(false);
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  const latest =
    '/api/resource/v1/desktop/latest?channel=beta&platform=win-x64';
  expect(response.mock.calls.map(([url]) => url)).toEqual([
    latest,
    '/api/resource/v1/desktop/packages/2',
    latest,
  ]);
  for (const [, options] of response.mock.calls) {
    expect(options).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
  }
  expect(wrapper.text()).toContain('清单、大小和 SHA-256 一致');
  expect(wrapper.text()).toContain(body.sha256);
  expect(wrapper.get('a[download]').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/2',
  );
  await wrapper.get('.page-head button').trigger('click');
  await flushPromises();
  expect(wrapper.find('a[download]').exists()).toBe(false);
  expect(api.request).not.toHaveBeenCalled();
  wrapper.unmount();
});
it.each([
  ['公开版本已变化', () => [Response.json({ ...body, sequence: 9 })]],
  [
    '公开版本已变化',
    () => [
      Response.json(body),
      new Response('zip'),
      Response.json({
        ...body,
        signature: { ...body.signature, value: 'other' },
      }),
    ],
  ],
  ['安装包大小不一致', () => [Response.json(body), new Response('zi')]],
  ['安装包大小不一致', () => [Response.json(body), new Response('zip!')]],
  [
    '安装包大小不一致',
    () => [
      Response.json(body),
      new Response('zip', { headers: { 'content-length': '4' } }),
    ],
  ],
  ['安装包摘要不一致', () => [Response.json(body), new Response('bad')]],
  [
    '无法读取公开发行',
    () => [
      Response.json(
        { status: 401, code: 'common.unauthenticated' },
        { status: 401 },
      ),
    ],
  ],
  [
    '无法读取公开发行',
    () => [Response.json(body), new Response('zip', { status: 206 })],
  ],
  [
    '无法读取公开发行',
    () => [
      Response.json(body),
      new Response('zip'),
      new Response(null, { status: 404 }),
    ],
  ],
] as const)(
  '核验异常时不提供安装包也不触发发布 · %s',
  async (message, responses) => {
    const pending = [...responses()];
    const response = vi.fn(async () => pending.shift()!);
    vi.stubGlobal('fetch', response);
    const wrapper = withOnlineVersion();
    await flushPromises();
    await wrapper.get(checkPackage).trigger('click');
    await flushPromises();
    expect(wrapper.get('.channel [role="alert"]').text()).toContain(message);
    expect(pending).toHaveLength(0);
    expect(wrapper.find('a[download]').exists()).toBe(false);
    expect(api.request).not.toHaveBeenCalled();
    expect(api.verify).not.toHaveBeenCalled();
    wrapper.unmount();
  },
);
function interruptedDownload(
  bytes: Uint8Array,
  headers?: Record<string, string>,
) {
  let first = true;
  return new Response(
    new globalThis.ReadableStream<Uint8Array>({
      pull(controller) {
        if (first) {
          first = false;
          controller.enqueue(bytes);
        } else controller.error(new TypeError('network interrupted'));
      },
    }),
    { status: headers ? 206 : 200, headers },
  );
}

it('中断后按实际字节续传并保留已读摘要，重新检查同一份清单', async () => {
  // jsdom removes Range on every append, even without a no-cors guard.
  // Use the native Fetch Headers implementation paired with Response.
  vi.stubGlobal('Headers', new Response().headers.constructor);
  const bytes = new Uint8Array(4 * 1024 * 1024 + 80).fill(4);
  const offset = bytes.length - 12;
  bytes[offset - 1] = 5;
  let resume!: (response: Response) => void;
  const release = {
    ...body,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  api.get.mockResolvedValue({ ...ledger, channels: { beta: release } });
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(interruptedDownload(bytes.subarray(0, offset)))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resume = resolve;
      }),
    )
    .mockResolvedValueOnce(
      new Response(bytes.slice(offset), {
        status: 206,
        headers: {
          'content-range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}`,
          'content-length': '12',
        },
      }),
    )
    .mockResolvedValueOnce(Response.json(release));
  vi.stubGlobal('fetch', response);
  const wrapper = view();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('已核验 99%');
  expect(wrapper.text()).not.toContain('已核验 100%');
  expect(wrapper.find('a[download]').exists()).toBe(false);
  resume(Response.json(release));
  await flushPromises();
  expect(wrapper.text()).toContain('清单、大小和 SHA-256 一致');
  expect(wrapper.get('a[download]').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/2',
  );
  expect(response).toHaveBeenCalledTimes(5);
  expect(response.mock.calls[2]![0]).toBe(response.mock.calls[0]![0]);
  const [url, init] = response.mock.calls[3]!;
  expect(url).toBe(response.mock.calls[1]![0]);
  expect(init).toMatchObject({
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  });
  expect(init.headers.get('range')).toBe(`bytes=${offset}-`);
  expect(api.request).not.toHaveBeenCalled();
  wrapper.unmount();
});

it.each([
  'changed',
  'ignored',
  'offset',
  'total',
  'length',
  'bad-digest',
  'withdrawn',
] as const)('中途断线后拒绝清单或续传不一致的结果 · %s', async (kind) => {
  const next = kind === 'changed' ? { ...body, version: '3.0.0' } : body;
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(body))
    .mockResolvedValueOnce(interruptedDownload(new Uint8Array([122])))
    .mockResolvedValueOnce(
      kind === 'withdrawn'
        ? new Response(null, { status: 404 })
        : Response.json(next),
    )
    .mockResolvedValueOnce(
      new Response(kind === 'bad-digest' ? 'ii' : 'ip', {
        status: kind === 'ignored' ? 200 : 206,
        headers: {
          'content-range':
            kind === 'offset'
              ? 'bytes 0-2/3'
              : kind === 'total'
                ? 'bytes 1-2/4'
                : 'bytes 1-2/3',
          'content-length': kind === 'length' ? '4' : '2',
        },
      }),
    );
  vi.stubGlobal('fetch', response);
  const wrapper = withOnlineVersion();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  expect(response).toHaveBeenCalledTimes(
    ['changed', 'withdrawn'].includes(kind) ? 3 : 4,
  );
  expect(wrapper.find('a[download]').exists()).toBe(false);
  expect(wrapper.text()).toContain(
    kind === 'changed'
      ? '公开版本已变化'
      : kind === 'bad-digest'
        ? '安装包摘要不一致'
        : kind === 'length'
          ? '安装包大小不一致'
          : '无法读取公开发行',
  );
  expect(api.request).not.toHaveBeenCalled();
  wrapper.unmount();
});
it('续传次数有上限，断线不会反复提交请求', async () => {
  const release = { ...body, sizeBytes: 5 };
  api.get.mockResolvedValue({ ...ledger, channels: { beta: release } });
  let offset = 0;
  const response = vi.fn(async (url: string) => {
    if (url.includes('/latest?')) return Response.json(release);
    const start = offset++;
    return interruptedDownload(
      new Uint8Array([122]),
      start ? { 'content-range': `bytes ${start}-4/5` } : undefined,
    );
  });
  vi.stubGlobal('fetch', response);
  const wrapper = view();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('无法读取公开发行');
  expect(
    response.mock.calls.filter(([url]) => url.includes('/packages/')),
  ).toHaveLength(4);
  expect(wrapper.find('a[download]').exists()).toBe(false);
  wrapper.unmount();
});
it('等待续传清单期间可取消，不再下载剩余字节', async () => {
  let finish!: (response: Response) => void;
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(body))
    .mockResolvedValueOnce(interruptedDownload(new Uint8Array([122])))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    );
  vi.stubGlobal('fetch', response);
  const wrapper = withOnlineVersion();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('下载中断，正在续传');
  await wrapper.get('[data-test="cancel-archive-check"]').trigger('click');
  finish(Response.json(body));
  await flushPromises();
  expect(response).toHaveBeenCalledTimes(3);
  expect(response.mock.calls[2]![1].signal.aborted).toBe(true);
  expect(wrapper.find('a[download]').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('正在续传');
  wrapper.unmount();
});

it('取消在线核验会中断读取，过期回包不能恢复链接', async () => {
  let complete!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(body))
    .mockReturnValueOnce(pending);
  vi.stubGlobal('fetch', response);
  const wrapper = withOnlineVersion();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  const signal = response.mock.calls[1]![1].signal;
  expect(signal.aborted).toBe(false);
  await wrapper.get('[data-test="cancel-archive-check"]').trigger('click');
  expect(signal.aborted).toBe(true);
  complete(new Response('zip'));
  await flushPromises();
  expect(response).toHaveBeenCalledTimes(2);
  expect(wrapper.find('a[download]').exists()).toBe(false);
  expect(wrapper.find('.channel [role="alert"]').exists()).toBe(false);
  wrapper.unmount();
});
it.each(['刷新', '离开'])('%s页面时中断已开始的流式核验', async (action) => {
  const cancel = vi.fn();
  const stream = new globalThis.ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([0]));
    },
    cancel,
  });
  const get = vi
    .fn()
    .mockResolvedValueOnce(Response.json(body))
    .mockResolvedValueOnce(new Response(stream));
  vi.stubGlobal('fetch', get);
  const wrapper = withOnlineVersion();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  expect(stream.locked).toBe(true);
  expect(wrapper.get('.channel [role="status"]').text()).toContain('正在核验');
  if (action === '刷新')
    await wrapper.get('.page-head button').trigger('click');
  else wrapper.unmount();
  await flushPromises();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(stream.locked).toBe(false);
  expect(get).toHaveBeenCalledTimes(2);
  if (action === '刷新') {
    expect(wrapper.find('a[download]').exists()).toBe(false);
    expect(wrapper.get(checkPackage).attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  }
});
it('核验较大的 Linux 稳定版支持不等长分片和同一缓冲区内的偏移量', async () => {
  const archive = new Uint8Array(4 * 1024 * 1024 + 67).fill(3);
  const release = {
    ...body,
    platform: 'linux-x64',
    channel: 'stable',
    sequence: 32,
    sizeBytes: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'),
  };
  api.get.mockResolvedValue({
    ...ledger,
    platforms: { 'linux-x64': { stable: release } },
  });
  const chunks = new globalThis.ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(archive.subarray(0, 55));
      controller.enqueue(archive.subarray(55, 4123));
      controller.enqueue(archive.subarray(4123));
      controller.close();
    },
  });
  const response = vi
    .fn()
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(new Response(chunks))
    .mockResolvedValueOnce(Response.json(release));
  vi.stubGlobal('fetch', response);
  const wrapper = view('en');
  await flushPromises();
  await wrapper
    .get('[data-test="check-archive-linux-x64-stable"]')
    .trigger('click');
  await flushPromises();
  expect(response.mock.calls[0]![0]).toContain(
    'channel=stable&platform=linux-x64',
  );
  expect(wrapper.get('a[download]').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/32',
  );
  expect(wrapper.text()).toContain('Download full installer');
  expect(wrapper.text()).not.toContain('older Windows');
  wrapper.unmount();
});
it('发布服务缺失时保留设备上报并隐藏上传表单', async () => {
  api.get.mockImplementation(async (path) => {
    if (path === base) throw denied('common.not_found', 404);
    return { items: [] };
  });
  const wrapper = view();
  await flushPromises();
  expect(wrapper.text()).toContain('发布公钥');
  expect(wrapper.find('form').exists()).toBe(false);
  expect(api.get.mock.calls.some(([path]) => path.startsWith('/api/iam'))).toBe(
    true,
  );
  wrapper.unmount();
});
it('无发布权限不读取发行记录', async () => {
  api.membership.mockResolvedValue({ permissions: [] });
  const wrapper = view();
  await flushPromises();
  expect(api.get).not.toHaveBeenCalled();
  expect(wrapper.find('form').exists()).toBe(false);
  wrapper.unmount();
});
it.each(['common.forbidden', 'iam.step_up_required', 'common.unavailable'])(
  '台账加载失败显示真实原因 %s，绝不显示空台账',
  async (code) => {
    api.get.mockRejectedValue(
      denied(code, code === 'common.unavailable' ? 503 : 403),
    );
    const wrapper = view();
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain(code);
    if (code === 'iam.step_up_required') {
      expect(wrapper.text()).toContain('重新登录管理台');
      expect(wrapper.text()).not.toContain('点击“验证身份”');
      expect(api.verify).not.toHaveBeenCalled();
    }
    expect(wrapper.text()).not.toContain('暂无版本');
    expect(wrapper.text()).not.toContain('暂无生效版本');
    wrapper.unmount();
  },
);
it('空台账成功加载才显示暂无版本，且不提示二次验证', async () => {
  const wrapper = view();
  await flushPromises();
  expect(wrapper.text()).toContain('暂无版本');
  expect(wrapper.text()).not.toContain('发布/下架前需验证身份');
  expect(api.verify).not.toHaveBeenCalled();
  wrapper.unmount();
});
async function requestWithdrawal(
  wrapper: ReturnType<typeof view>,
  label = '下架',
) {
  await wrapper
    .findAll('button')
    .find((b) => b.text() === label)!
    .trigger('click');
  await flushPromises();
  return wrapper.getComponent(ActionConfirm);
}

it('确认下架前展示平台、渠道、版本、序号和影响，确认只提交一次', async () => {
  api.get.mockImplementation(async (path) =>
    path.startsWith('/api/iam')
      ? { items: [] }
      : {
          ...ledger,
          items: [{ manifest: body, withdrawn: false }],
          channels: { beta: body },
        },
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.text()).toContain('2.0.0');
  expect(wrapper.text()).toContain('25%');
  const dialog = await requestWithdrawal(wrapper);
  expect(api.delete).not.toHaveBeenCalled();
  const message = dialog.props('message');
  for (const text of ['Windows x64', '测试', '2.0.0', '#2', '下载', '回退'])
    expect(message).toContain(text);
  let finish!: () => void;
  api.delete.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  dialog.vm.$emit('confirm');
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(dialog.props('busy')).toBe(true);
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(api.delete).toHaveBeenCalledWith(`${base}/2`);
  finish();
  await flushPromises();
  expect(dialog.props('message')).toBeUndefined();
  wrapper.unmount();
});
it('同包续期只下架所选序号，保留仍然有效的旧序号', async () => {
  const renewal = { ...body, sequence: 3, notAfter: '2099-12-31T00:00:00Z' };
  let withdrawn = false;
  api.get.mockImplementation(async (path: string) =>
    path === base
      ? {
          ...ledger,
          highestSequence: 3,
          channels: { beta: withdrawn ? body : renewal },
          items: [
            { manifest: body, withdrawn: false },
            { manifest: renewal, withdrawn },
          ],
        }
      : { items: [] },
  );
  api.delete.mockImplementationOnce(async () => {
    withdrawn = true;
  });
  const wrapper = view();
  await flushPromises();
  const dialog = await requestWithdrawal(wrapper);
  expect(dialog.props('message')).toContain('只停用该序号的下载');
  expect(dialog.props('message')).toContain('其他序号仍可能提供同一安装包');
  expect(dialog.props('message')).toContain('#3');
  expect(api.delete).not.toHaveBeenCalled();
  await dialog.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(api.delete).toHaveBeenCalledWith(`${base}/3`);
  const rows = wrapper.findAll('.release');
  expect(rows.find((row) => row.text().includes('#3'))!.text()).toContain(
    '已下架',
  );
  expect(rows.find((row) => row.text().includes('#2'))!.text()).toContain(
    '当前版本',
  );
  wrapper.unmount();
});
it('取消下架不提交、不刷新、不丢失核验结果，晚到确认无效', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(body))
      .mockResolvedValueOnce(new Response('zip'))
      .mockResolvedValueOnce(Response.json(body)),
  );
  const wrapper = withOnlineVersion();
  await flushPromises();
  await wrapper.get(checkPackage).trigger('click');
  await flushPromises();
  const before = api.get.mock.calls.length;
  const dialog = await requestWithdrawal(wrapper);
  dialog.vm.$emit('cancel');
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(api.delete).not.toHaveBeenCalled();
  expect(api.get).toHaveBeenCalledTimes(before);
  expect(dialog.props('message')).toBeUndefined();
  expect(wrapper.text()).toContain('下载完整安装包');
  wrapper.unmount();
});
it('刷新台账立即取消待下架选择，旧确认不能命中新台账', async () => {
  const wrapper = withOnlineVersion();
  await flushPromises();
  const dialog = await requestWithdrawal(wrapper);
  expect(dialog.props('message')).toContain('#2');
  await wrapper.get('.page-head button').trigger('click');
  await flushPromises();
  expect(dialog.props('message')).toBeUndefined();
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(api.delete).not.toHaveBeenCalled();
  wrapper.unmount();
});
it('取消后改选另一平台正式版时只提交新目标，失败后关闭弹窗并允许重试', async () => {
  const linux = {
    ...body,
    platform: 'linux-x64',
    channel: 'stable',
    sequence: 3,
    version: '3.1.1',
  };
  api.get.mockResolvedValue({
    ...ledger,
    items: [
      { manifest: body, withdrawn: false },
      { manifest: linux, withdrawn: false },
    ],
  });
  const wrapper = view('en');
  await flushPromises();
  const dialog = await requestWithdrawal(wrapper, 'Withdraw');
  for (const text of ['Linux x64', 'Stable', '3.1.1', '#3', 'download'])
    expect(dialog.props('message')).toContain(text);
  expect(dialog.props('message')).toContain('only this release number');
  expect(dialog.props('message')).toContain(
    'Other releases may still offer the same installer',
  );
  dialog.vm.$emit('cancel');
  await flushPromises();
  await wrapper
    .findAll('button')
    .filter((b) => b.text() === 'Withdraw')[1]!
    .trigger('click');
  expect(dialog.props('message')).toContain('Windows x64');
  expect(dialog.props('message')).toContain('#2');
  api.delete.mockRejectedValueOnce(denied('common.unavailable', 503));
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(api.delete).toHaveBeenCalledWith(`${base}/2`);
  expect(dialog.props('message')).toBeUndefined();
  expect(wrapper.get('.desktop-console > [role=alert]').text()).toBe(
    'The service or network is unavailable. Refresh and retry. (503 / common.unavailable)',
  );
  expect(
    (await requestWithdrawal(wrapper, 'Withdraw')).props('message'),
  ).toContain('#3');
  wrapper.unmount();
});
it.each([
  { sizeBytes: 4 },
  { sha256: '0'.repeat(64) },
  { sequence: 1 },
  { channel: 'wrong' },
  { signature: undefined },
  { sizeBytes: null },
  { minimumVersion: {} },
])('本地校验不符阻止发布 %j', async (change) => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper, { ...body, ...change } as typeof body);
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  expect(api.request).not.toHaveBeenCalled();
  expect(wrapper.find('[data-test="validation-error"]').exists()).toBe(true);
  wrapper.unmount();
});
it('公钥指纹不符阻止预检和发布', async () => {
  api.get.mockResolvedValue({
    ...ledger,
    publicKeyFingerprint: '0'.repeat(64),
  });
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  expect(api.request).not.toHaveBeenCalled();
  expect(wrapper.text()).toContain('公钥指纹');
  wrapper.unmount();
});
it('错签清单由预检拒绝，不上传安装包', async () => {
  api.request.mockRejectedValue(denied('common.validation_failed', 400));
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  await wrapper.find('form').trigger('submit');
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(api.request.mock.calls[0]![0]).toBe(`${base}/preflight`);
  wrapper.unmount();
});

it('预检验签公钥变化时阻止发布', async () => {
  api.request.mockResolvedValue({ publicKeyFingerprint: '0'.repeat(64) });
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  expect(wrapper.text()).toContain('公钥指纹');
  await wrapper.find('form').trigger('submit');
  expect(api.request).toHaveBeenCalledTimes(1);
  wrapper.unmount();
});

it('重新选择文件会清除已校验与人工确认状态', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  await wrapper.find('input[type="checkbox"]').setValue(true);
  const input = wrapper.findAll('input[type="file"]')[1]!;
  Object.defineProperty(input.element, 'files', {
    configurable: true,
    value: [file('bad', 'setup.exe')],
  });
  await input.trigger('change');
  await wrapper.find('form').trigger('submit');
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(
    wrapper.find('input[type="checkbox"]').attributes('disabled'),
  ).toBeDefined();
  wrapper.unmount();
});
it.each(['zh-CN', 'en'] as const)(
  '大文件上传时展示等待提示，阻止重复提交并在完成后清除 · %s',
  async (locale) => {
    const wrapper = view(locale);
    await flushPromises();
    await select(wrapper);
    let release!: (value: typeof body) => void;
    api.request.mockReturnValueOnce(
      new Promise<typeof body>((resolve) => {
        release = resolve;
      }),
    );
    await confirm(wrapper);
    const selector = '[data-test="publish-progress"]';
    expect(wrapper.get(selector).text()).toContain(
      locale === 'en' ? 'Uploading' : '正在上传',
    );
    expect(wrapper.get(selector).text()).toContain(
      locale === 'en' ? 'Keep this page open' : '请保持页面打开',
    );
    expect(
      wrapper.get('form button[type="submit"]').attributes('disabled'),
    ).toBeDefined();
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.request).toHaveBeenCalledTimes(2);
    release(body);
    await flushPromises();
    expect(wrapper.find(selector).exists()).toBe(false);
    wrapper.unmount();
  },
);

it.each(['zh-CN', 'en'] as const)(
  '发布回执不明时显示台账回查状态，保持阻止重发 · %s',
  async (locale) => {
    const wrapper = view(locale);
    await flushPromises();
    await select(wrapper);
    api.request.mockRejectedValueOnce(denied('common.unavailable', 503));
    let finish!: (result: typeof ledger) => void;
    api.get.mockReturnValueOnce(
      new Promise<typeof ledger>((resolve) => {
        finish = resolve;
      }),
    );
    await confirm(wrapper);
    const selector = '[data-test="publish-progress"]';
    const progress = wrapper.get(selector).text();
    expect(progress).toContain(
      locale === 'en' ? 'Checking the release ledger' : '正在回查发行台账',
    );
    expect(progress).not.toContain(locale === 'en' ? 'Uploading' : '正在上传');
    await wrapper.find('form').trigger('submit');
    expect(api.request).toHaveBeenCalledTimes(2);
    finish(ledger);
    await flushPromises();
    expect(wrapper.find(selector).exists()).toBe(false);
    wrapper.unmount();
  },
);

it('预检完成后必须人工确认，发布成功显示 latest 自检', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  expect(api.request).toHaveBeenCalledTimes(1);
  await confirm(wrapper);
  expect(api.request).toHaveBeenCalledTimes(2);
  expect(api.request).toHaveBeenLastCalledWith(
    base,
    expect.objectContaining({ method: 'POST', body: expect.any(File) }),
  );
  expect(wrapper.text()).toContain('latest 自检通过');
  wrapper.unmount();
});
it.each(['same', 'withdrawn', 'different', 'unavailable', 'conflict'])(
  '发布响应异常后核对完整台账，不自动重发：%s',
  async (scenario) => {
    const wrapper = view();
    await flushPromises();
    await select(wrapper);
    const conflict = scenario === 'conflict';
    api.request.mockRejectedValueOnce(
      conflict
        ? denied('common.conflict', 409)
        : denied('common.unavailable', 503),
    );
    api.get.mockClear();
    if (scenario === 'unavailable')
      api.get.mockRejectedValueOnce(denied('common.unavailable', 503));
    else
      api.get.mockResolvedValueOnce({
        ...ledger,
        items: [
          {
            manifest:
              scenario === 'different' ? { ...body, notes: '不同清单' } : body,
            withdrawn: scenario === 'withdrawn',
          },
        ],
      });
    await confirm(wrapper);
    expect(api.request).toHaveBeenCalledTimes(2);
    expect(api.get.mock.calls.filter(([path]) => path === base)).toHaveLength(
      conflict ? 0 : 1,
    );
    expect(wrapper.text().includes('已从台账核实')).toBe(scenario === 'same');
    expect(wrapper.text().includes('发布结果尚未确认')).toBe(
      !conflict && scenario !== 'same',
    );
    if (!conflict && scenario !== 'unavailable') {
      await wrapper.find('form').trigger('submit');
      expect(api.request).toHaveBeenCalledTimes(2);
    }
    wrapper.unmount();
  },
);
it('首次回查早于上传完成，手动刷新台账后核实相同签名版本', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  api.request.mockRejectedValueOnce(denied('common.unavailable', 503));
  await confirm(wrapper);
  expect(wrapper.text()).toContain('发布结果尚未确认');
  api.get.mockResolvedValueOnce({
    ...ledger,
    items: [{ manifest: body, withdrawn: false }],
  });
  await wrapper.get('header button').trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('已从台账核实');
  expect(wrapper.text()).not.toContain('发布结果尚未确认');
  expect(api.request).toHaveBeenCalledTimes(2);
  wrapper.unmount();
});
it('发布成功后续验过期只提示刷新台账，不误报失败或再次发布', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  api.get.mockImplementation(async (path) => {
    if (path === base) throw denied('iam.step_up_required');
    return body;
  });
  await confirm(wrapper);
  expect(api.request).toHaveBeenCalledTimes(2);
  expect(wrapper.text()).toContain('发行已发布，台账刷新失败');
  expect(wrapper.text()).toContain('latest 自检通过');
  wrapper.unmount();
});
it('发布后公开自检 401 提示检查下载，不要求管理员重新登录或重发', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { status: 401, code: 'common.unauthenticated' },
          { status: 401 },
        ),
      ),
  );
  await confirm(wrapper);
  expect(wrapper.text()).toContain('发行已发布');
  expect(wrapper.text()).toContain('无法读取公开发行');
  expect(wrapper.text()).not.toContain('会话已失效');
  expect(api.request).toHaveBeenCalledTimes(2);
  wrapper.unmount();
});
it('latest 自检失败保留发布成功并提示先核台账', async () => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper);
  api.get.mockImplementation(async (path) =>
    path.includes('/latest') ? { ...body, sequence: 9 } : ledger,
  );
  await confirm(wrapper);
  expect(wrapper.text()).toContain('发行已发布');
  expect(wrapper.text()).toContain('latest 自检未通过');
  expect(api.request).toHaveBeenCalledTimes(2);
  wrapper.unmount();
});
it('下架已提交但台账刷新失败时仍说明下架完成', async () => {
  api.get.mockResolvedValue({
    ...ledger,
    items: [{ manifest: body, withdrawn: false }],
  });
  const wrapper = view();
  await flushPromises();
  api.get.mockRejectedValue(denied('common.unavailable', 503));
  const dialog = await requestWithdrawal(wrapper);
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(wrapper.text()).toContain('发行已下架，台账刷新失败');
  wrapper.unmount();
});
it('设备按真实上报版本分布并保留未上报数，排除吊销设备', async () => {
  api.get.mockImplementation(async (path) =>
    path.startsWith('/api/iam')
      ? {
          items: [
            { status: 'active', clientVersion: '0.1.9' },
            { status: 'active', clientVersion: '0.1.9' },
            { status: 'active' },
            { status: 'revoked', clientVersion: '9.0.0' },
          ],
        }
      : ledger,
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.find('[data-test="devices"]').text()).toContain('0.1.9');
  expect(wrapper.find('[data-test="devices"]').text()).toContain('2');
  expect(wrapper.find('[data-test="devices"]').text()).toContain('1');
  expect(wrapper.find('[data-test="devices"]').text()).not.toContain('9.0.0');
  wrapper.unmount();
});
it.each([
  [
    'zh-CN',
    '未吊销终端 2 台',
    '消息网络',
    '版本上报时间',
    '离线',
    '仍可能在运行',
  ],
  [
    'en',
    'Unrevoked devices (2)',
    'Messaging network',
    'Version reported',
    'Offline',
    'may be running',
  ],
] as const)(
  '区分未吊销终端、消息网络和版本上报时间 %s',
  async (locale, count, connection, time, offline, hint) => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/iam')
        ? {
            items: [
              {
                id: 'local',
                name: 'Desk A',
                status: 'active',
                online: 'offline',
                platform: 'win32/x64',
                desktopReport: {
                  clientVersion: '1.0.0',
                  channel: 'stable',
                  reportedAt: '2026-12-10T10:00:00Z',
                },
                lastSeenAt: '2026-12-11T10:00:00Z',
              },
              {
                id: 'unknown',
                name: 'Desk B',
                status: 'active',
                online: 'unknown',
                clientVersion: '0.1.9',
                lastSeenAt: '2026-12-12T10:00:00Z',
              },
              {
                id: 'revoked',
                name: 'Desk C',
                status: 'revoked',
                online: 'offline',
              },
            ],
          }
        : ledger,
    );
    const wrapper = view(locale);
    await flushPromises();
    const devices = wrapper.get('[data-test=devices]');
    expect(devices.get('.count-badge').text()).toBe(count);
    expect(devices.text()).toContain(hint);
    const headers = devices.findAll('th').map((th) => th.text());
    expect(headers).toContain(connection);
    expect(headers).toContain(time);
    const rows = devices.findAll('[data-test=device-detail-row]');
    expect(rows).toHaveLength(2);
    const local = rows.find((row) => row.text().includes('Desk A'))!;
    expect(local.text()).toContain(offline);
    expect(local.text()).toContain('1.0.0');
    expect(local.get('time').attributes('datetime')).toBe(
      '2026-12-10T10:00:00Z',
    );
    const old = rows.find((row) => row.text().includes('Desk B'))!;
    expect(old.find('time').exists()).toBe(false);
    expect(old.findAll('td').at(-1)?.text()).toBe('—');
    expect(devices.text()).not.toContain('Desk C');
    wrapper.unmount();
  },
);
it('没有设备查看权限时不访问设备接口且明确说明', async () => {
  api.membership.mockResolvedValue({
    permissions: ['resource.versions.publish'],
  });
  const wrapper = view();
  await flushPromises();
  expect(api.get.mock.calls.some((c) => c[0].startsWith('/api/iam'))).toBe(
    false,
  );
  expect(wrapper.text()).toContain('iam.network.manage');
  wrapper.unmount();
});
it('英文界面翻译策略预览、台账和已完成但刷新失败的提示', async () => {
  api.get.mockResolvedValue({
    ...ledger,
    items: [{ manifest: body, withdrawn: true }],
    channels: { beta: body },
  });
  const wrapper = view('en');
  await flushPromises();
  expect(wrapper.text()).toContain('Rollback source');
  expect(wrapper.text()).toContain('25%');
  expect(wrapper.text()).not.toMatch(/[\u4e00-\u9fff]/);
  wrapper.unmount();
});
it.each([0, 55, 56, 64, 65, 4194305])(
  '流式SHA256覆盖填充与跨块边界 %i',
  async (size) => {
    const bytes = new Uint8Array(size).fill(97);
    const manifest = {
      ...body,
      sizeBytes: size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const wrapper = view();
    await flushPromises();
    await select(wrapper, manifest, bytes);
    if (size === 0) expect(api.request).not.toHaveBeenCalled();
    else
      expect(api.request).toHaveBeenCalledWith(
        `${base}/preflight`,
        expect.anything(),
      );
    wrapper.unmount();
  },
);
it('按真实渠道上报统计已更新、未更新、失败和回退，旧登记不冒充上报', async () => {
  const report = (version: string, channel: string, result?: string) => ({
    status: 'active',
    platform: 'win32/x64',
    clientVersion: version,
    desktopReport: {
      clientVersion: version,
      channel,
      ...(result ? { lastUpdate: { result } } : {}),
    },
  });
  api.get.mockImplementation(async (path) =>
    path.startsWith('/api/iam')
      ? {
          items: [
            {
              ...report('2.0.0', 'beta', 'succeeded'),
              platform: undefined,
              desktopReport: {
                ...report('2.0.0', 'beta', 'succeeded').desktopReport,
                platform: 'win-x64',
              },
            },
            report('1.0.0', 'beta', 'failed'),
            report('1.0.0', 'beta', 'rolled_back'),
            report('1.0.0', 'stable'),
            { status: 'active', clientVersion: '0.1.9' },
            { ...report('1.0.0', 'beta', 'failed'), status: 'revoked' },
          ],
        }
      : {
          ...ledger,
          items: [{ manifest: { ...body, version: '1.0.0' }, withdrawn: true }],
          channels: { beta: body },
        },
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.find('[data-test="updated"]').text()).toContain('1');
  expect(wrapper.find('[data-test="pending"]').text()).toContain('2');
  expect(wrapper.find('[data-test="unknown"]').text()).toContain('1');
  expect(wrapper.find('[data-test="failed"]').text()).toContain('2');
  expect(wrapper.find('[data-test="rolled-back"]').text()).toContain('1');
  expect(wrapper.find('[data-test="unreported"]').text()).toContain('1');
  wrapper.unmount();
});

it('Linux 公测的安装包通过预检并按同平台和渠道回查', async () => {
  const linux = { ...body, platform: 'linux-x64' };
  api.get.mockImplementation(async (path) =>
    path === base ? ledger : path.includes('/latest') ? linux : { items: [] },
  );
  const wrapper = view();
  await flushPromises();
  await select(wrapper, linux, 'zip', 'auriga-linux-x64.tar.gz');
  await confirm(wrapper);
  expect(api.request).toHaveBeenCalledTimes(2);
  const latest = api.get.mock.calls.find(([path]) =>
    path.includes('/latest'),
  )![0];
  expect(
    new globalThis.URL(latest, 'https://example.com').searchParams.get(
      'platform',
    ),
  ).toBe('linux-x64');
  expect(
    new globalThis.URL(latest, 'https://example.com').searchParams.get(
      'channel',
    ),
  ).toBe('beta');
  expect(wrapper.text()).toContain('latest 自检通过');
  wrapper.unmount();
});
it.each([
  ['linux-x64', 'setup.exe'],
  ['win-x64', 'archive.tar.gz'],
  ['linux-x64', 'bad.gz'],
])('拒绝 %s 清单与 %s 安装包组合', async (platform, name) => {
  const wrapper = view();
  await flushPromises();
  await select(wrapper, { ...body, platform }, 'zip', name);
  expect(api.request).not.toHaveBeenCalled();
  wrapper.unmount();
});

it('台账区分 Linux 与 Windows 同渠道策略，忽略放错平台的最新记录', async () => {
  const linux = {
    ...body,
    platform: 'linux-x64',
    version: '4.5.6',
    sequence: 8,
  };
  api.get.mockImplementation(async (path) =>
    path === base
      ? {
          ...ledger,
          platforms: {
            'win-x64': { beta: body },
            'linux-x64': {
              beta: linux,
              stable: { ...body, channel: 'stable' },
            },
          },
          items: [{ manifest: linux, withdrawn: false }],
        }
      : { items: [] },
  );
  const wrapper = view();
  await flushPromises();
  const linuxChannels = wrapper
    .findAll('.channel')
    .filter((node) => node.text().includes('Linux x64'));
  expect(linuxChannels).toHaveLength(2);
  expect(linuxChannels[0]!.text()).toContain('暂无生效版本');
  expect(linuxChannels[1]!.text()).toContain('4.5.6');
  expect(linuxChannels[1]!.text()).toContain('25%');
  expect(wrapper.get('.release h3').text()).toContain('Linux x64');
  await wrapper.get('.release button').trigger('click');
  expect(api.delete).not.toHaveBeenCalled();
  const dialog = wrapper.getComponent(ActionConfirm);
  expect(dialog.props('message')).toContain('Linux x64 · 测试 · 4.5.6 · #8');
  await dialog.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(api.delete).toHaveBeenCalledWith(base + '/8');
  wrapper.unmount();
});
it('Linux 发布后即使旧服务返回 Windows 同版同渠道清单也会提示回查失败', async () => {
  const linux = { ...body, platform: 'linux-x64' };
  const wrapper = view();
  await flushPromises();
  await select(wrapper, linux, 'zip', 'archive.tar.gz');
  await confirm(wrapper);
  expect(wrapper.text()).toContain('latest 自检未通过');
  expect(wrapper.text()).toContain('发行已发布');
  wrapper.unmount();
});

it('缺少平台时不从版本号推断，即使历史中只有一个平台发行过该版本', async () => {
  const win = { ...body, version: '3.0.0', platform: 'win-x64' };
  const linux = { ...body, version: '4.0.0', platform: 'linux-x64' };
  const history = [win, linux, { ...linux, version: '3.0.0' }];
  const report = (version: string, platform?: string) => ({
    status: 'active',
    platform,
    desktopReport: {
      clientVersion: version,
      channel: 'beta',
      installationId: 'demo',
      sequence: 2,
      reportedAt: '2026-12-01T00:00:00Z',
    },
  });
  api.get.mockImplementation(async (path) =>
    path === base
      ? {
          ...ledger,
          platforms: { 'win-x64': { beta: win }, 'linux-x64': { beta: linux } },
          items: history.map((manifest) => ({ manifest, withdrawn: false })),
        }
      : {
          items: [
            report('4.0.0'),
            report('3.0.0'),
            report('2.0.0'),
            report('3.0.0', 'win32/x64'),
            report('3.0.0', 'linux/amd64'),
          ],
        },
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.get('[data-test=updated]').text()).toContain('1');
  expect(wrapper.get('[data-test=pending]').text()).toContain('1');
  expect(wrapper.get('[data-test=unknown]').text()).toContain('3');
  wrapper.unmount();
});

it('英文界面报告安装包摘要错误', async () => {
  const wrapper = view('en');
  await flushPromises();
  await select(wrapper, { ...body, sha256: '0'.repeat(64) });
  expect(wrapper.get('[data-test=validation-error]').text()).toBe(
    'The package SHA256 differs from the manifest. Publication blocked.',
  );
  wrapper.unmount();
});

it('已装 Windows 稳定版切换公测，安装版本未变时不取同版 Linux 公测作为设备平台', async () => {
  const installed = {
    ...body,
    platform: 'win-x64',
    version: '4.0.0',
    channel: 'stable',
  };
  const winBeta = { ...installed, version: '3.0.0', channel: 'beta' };
  const linuxBeta = { ...installed, platform: 'linux-x64', channel: 'beta' };
  let reportChannel = 'stable';
  let sequence = 1;
  api.get.mockImplementation(async (path) =>
    path === base
      ? {
          ...ledger,
          platforms: {
            'win-x64': { stable: installed, beta: winBeta },
            'linux-x64': { beta: linuxBeta },
          },
          items: [installed, winBeta, linuxBeta].map((manifest) => ({
            manifest,
            withdrawn: false,
          })),
        }
      : {
          items: [undefined, 'windows/amd64'].map((platform, index) => ({
            status: 'active',
            platform,
            desktopReport: {
              clientVersion: installed.version,
              channel: reportChannel,
              installationId: `00000000-0000-4000-8000-00000000000${index}`,
              sequence,
            },
          })),
        },
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.get('[data-test=updated]').text()).toContain('1');
  expect(wrapper.get('[data-test=unknown]').text()).toContain('1');
  reportChannel = 'beta';
  sequence++;
  await wrapper.get('.page-head button').trigger('click');
  await flushPromises();
  expect(wrapper.get('[data-test=updated]').text()).toContain('0');
  expect(wrapper.get('[data-test=pending]').text()).toContain('1');
  expect(wrapper.get('[data-test=unknown]').text()).toContain('1');
  wrapper.unmount();
});

function cleanupHistory() {
  const preview = {
    token: 'desktop-v2',
    totalBytes: 6,
    reclaimableBytes: 3,
    items: ['2', '1'].map((id) => ({
      id,
      status: id === '2' ? 'blocked' : 'available',
      reasons: id === '2' ? ['current'] : [],
      installationCount: 0,
      sizeBytes: 3,
      files: [{ digest: id, sizeBytes: 3, references: 1 }],
    })),
  };
  api.get.mockImplementation(async (path: string) =>
    path.startsWith('/api/iam')
      ? {
          items: [
            { status: 'active', platform: 'win32/x64', clientVersion: '1.0.0' },
            { status: 'active', platform: 'linux/x64', clientVersion: '1.0.0' },
          ],
        }
      : path.endsWith('/cleanup')
        ? preview
        : {
            ...ledger,
            items: [
              { manifest: body, withdrawn: false },
              {
                manifest: { ...body, version: '1.0.0', sequence: 1 },
                withdrawn: false,
              },
            ],
            channels: { beta: body },
          },
  );
  return preview;
}

it('客户端只允许选择历史包，冲突后必须重新预览', async () => {
  cleanupHistory();
  api.request.mockRejectedValueOnce(denied('common.conflict', 409));
  const wrapper = view();
  await flushPromises();
  expect(wrapper.findAll('[data-testid="cleanup-delete"]')).toHaveLength(1);
  expect(wrapper.text()).toContain('当前发布版本');
  await wrapper.get('[data-testid="cleanup-delete"]').trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('上报设备约 1 台');
  expect(wrapper.text()).toContain('建议每个平台');
  await wrapper.get('[data-testid="cleanup-accept"]').setValue(true);
  await wrapper.get('[data-testid="cleanup-confirm"]').trigger('click');
  await flushPromises();
  expect(api.verify).not.toHaveBeenCalled();
  expect(api.request).toHaveBeenCalledTimes(1);
  for (const [path, init] of api.request.mock.calls) {
    expect(path).toBe(base + '/cleanup');
    expect(JSON.parse(init.body)).toEqual({ ids: ['1'], token: 'desktop-v2' });
  }
  expect(wrapper.text()).toContain('版本或引用已变更');
  expect(wrapper.find('[data-testid="cleanup-delete"]').exists()).toBe(false);
  await wrapper.get('[data-testid="cleanup-refresh"]').trigger('click');
  await flushPromises();
  expect(
    wrapper.get('[data-testid="cleanup-batch"]').attributes('disabled'),
  ).toBeDefined();
  wrapper.unmount();
});

it('hides cleaned files by default and offers retry for failed cleanup', async () => {
  const preview = cleanupHistory();
  const old = preview.items[1]!;
  old.status = 'cleaned';
  const wrapper = view('en');
  await flushPromises();
  expect(wrapper.findAll('article.release')).toHaveLength(1);
  await wrapper.findAll('.cleanup-bar input')[1]!.setValue(true);
  expect(wrapper.text()).toContain('Cleaned');
  expect(wrapper.findAll('article.release')).toHaveLength(2);
  old.status = 'failed';
  await wrapper.get('[data-testid="cleanup-refresh"]').trigger('click');
  await flushPromises();
  expect(wrapper.get('[data-testid="cleanup-delete"]').text()).toBe(
    'Retry cleanup',
  );
  expect(wrapper.text()).not.toMatch(/[\u4e00-\u9fff]/);
  wrapper.unmount();
});

it('展示终端版本明细表并支持点击版本芯片与成员搜索筛选', async () => {
  api.get.mockImplementation(async (path: string) =>
    path.startsWith('/api/iam')
      ? {
          items: [
            {
              id: 'dev-1',
              accountId: 'acc-1',
              memberName: '张三',
              name: '张三-Win',
              platform: 'win32/x64',
              status: 'active',
              clientVersion: '2.0.0',
              desktopReport: {
                clientVersion: '2.0.0',
                channel: 'beta',
                reportedAt: '2026-12-10T08:00:00Z',
              },
            },
            {
              id: 'dev-2',
              accountId: 'acc-2',
              memberName: '李四',
              name: '李四-Linux',
              platform: 'linux/x64',
              status: 'active',
              clientVersion: '1.0.0',
              desktopReport: {
                clientVersion: '1.0.0',
                channel: 'beta',
                lastUpdate: {
                  targetVersion: '2.0.0',
                  result: 'failed',
                  reasonCode: 'EBUSY',
                },
                reportedAt: '2026-12-10T09:00:00Z',
              },
            },
            {
              id: 'dev-3',
              accountId: 'acc-3',
              memberName: '王五',
              name: '王五-旧端',
              status: 'active',
            },
            {
              id: 'dev-4',
              accountId: 'acc-4',
              memberName: '已吊销用户',
              name: '吊销端',
              status: 'revoked',
              clientVersion: '9.9.9',
            },
          ],
        }
      : {
          ...ledger,
          channels: { beta: body },
          items: [{ manifest: body, withdrawn: false }],
        },
  );
  const wrapper = view();
  await flushPromises();
  const detailSection = wrapper.get('[data-test="device-details"]');
  expect(detailSection.findAll('[data-test="device-detail-row"]')).toHaveLength(
    3,
  );
  expect(detailSection.text()).toContain('张三');
  expect(detailSection.text()).toContain('李四');
  expect(detailSection.text()).toContain('EBUSY');
  expect(detailSection.text()).toContain('王五');
  expect(detailSection.text()).not.toContain('已吊销用户');

  // 点击版本分布芯片筛选 2.0.0
  const chip = wrapper
    .findAll('.dist-chip')
    .find((node) => node.text().includes('2.0.0'))!;
  await chip.trigger('click');
  expect(detailSection.findAll('[data-test="device-detail-row"]')).toHaveLength(
    1,
  );
  expect(detailSection.text()).toContain('张三');
  expect(detailSection.text()).not.toContain('李四');

  // 再次点击取消筛选，然后按成员搜索
  await chip.trigger('click');
  await detailSection.get('input[type="search"]').setValue('李四');
  expect(detailSection.findAll('[data-test="device-detail-row"]')).toHaveLength(
    1,
  );
  expect(detailSection.text()).toContain('李四-Linux');
  wrapper.unmount();
});

it('版本分布芯片优先采用 desktopReport.clientVersion 与明细保持一致，并支持筛选目标未知状态', async () => {
  api.get.mockImplementation(async (path: string) =>
    path.startsWith('/api/iam')
      ? {
          items: [
            {
              id: 'dev-rep',
              accountId: 'acc-1',
              memberName: '赵六',
              name: '赵六-PC',
              platform: 'win32/x64',
              status: 'active',
              clientVersion: '0.9.0',
              desktopReport: {
                clientVersion: '2.1.0',
                channel: 'stable',
                reportedAt: '2026-12-10T10:00:00Z',
              },
            },
          ],
        }
      : {
          ...ledger,
          channels: { beta: body },
          items: [{ manifest: body, withdrawn: false }],
        },
  );
  const wrapper = view();
  await flushPromises();
  const detailSection = wrapper.get('[data-test="device-details"]');
  const chip = wrapper
    .findAll('.dist-chip')
    .find((node) => node.text().includes('2.1.0'))!;
  expect(chip).toBeDefined();
  await chip.trigger('click');
  expect(detailSection.findAll('[data-test="device-detail-row"]')).toHaveLength(
    1,
  );
  expect(detailSection.text()).toContain('赵六');

  await chip.trigger('click');
  const stateSelect = detailSection.get('select[aria-label="更新状态"]');
  await stateSelect.setValue('unknown');
  expect(detailSection.findAll('[data-test="device-detail-row"]')).toHaveLength(
    1,
  );
  expect(detailSection.text()).toContain('目标未知');
  wrapper.unmount();
});

it('发行台账支持按平台与渠道筛选，并在超过一页时分页展示', async () => {
  const many = Array.from({ length: 12 }, (_, idx) => ({
    manifest: {
      ...body,
      sequence: idx + 2,
      version: `1.0.${idx}`,
      platform: idx % 2 === 0 ? 'win-x64' : 'linux-x64',
      channel: idx < 6 ? 'stable' : 'beta',
    },
    withdrawn: idx < 3,
  }));
  api.get.mockImplementation(async (path: string) =>
    path.startsWith('/api/iam')
      ? { items: [] }
      : {
          ...ledger,
          items: many,
        },
  );
  const wrapper = view();
  await flushPromises();
  expect(wrapper.findAll('article.release')).toHaveLength(10);
  const nextBtn = wrapper.findAll('button').find((b) => b.text() === '下一页')!;
  await nextBtn.trigger('click');
  expect(wrapper.findAll('article.release')).toHaveLength(2);

  // 按平台筛选 linux-x64（共 6 条）
  const platformSelect = wrapper.get('select[aria-label="目标平台"]');
  await platformSelect.setValue('linux-x64');
  expect(wrapper.findAll('article.release')).toHaveLength(6);
  wrapper.unmount();
});

it('按平台渠道定位设备和目标版本失败，历史失败、已恢复、其他平台及旧登记不混入', async () => {
  const device = (name: string, version: string, targetVersion: string) => ({
    id: name,
    name,
    status: 'active',
    platform: 'win32/x64',
    online: 'unknown',
    desktopReport: {
      clientVersion: version,
      channel: 'beta',
      reportedAt: '2026-12-10T10:00:00Z',
      lastUpdate: {
        targetVersion,
        result: 'failed',
        reasonCode: 'EBUSY',
        stage: 'install',
      },
    },
  });
  const failure = device('retry', '1.0.0', '2.0.0');
  const devices = [
    failure,
    { ...device('offline', '1.1.0', '1.2.0'), online: 'offline' },
    { ...device('recovered', '2.0.0', '2.0.0'), online: 'online' },
    {
      ...failure,
      id: 'rollback',
      name: 'rollback',
      desktopReport: {
        ...failure.desktopReport,
        lastUpdate: {
          ...failure.desktopReport.lastUpdate,
          result: 'rolled_back',
        },
      },
    },
    { ...failure, id: 'linux', name: 'linux', platform: 'linux/x64' },
    {
      ...failure,
      id: 'stable',
      name: 'stable',
      desktopReport: { ...failure.desktopReport, channel: 'stable' },
    },
    { ...failure, id: 'retired', name: 'retired', status: 'revoked' },
    {
      ...failure,
      id: 'old',
      name: 'old',
      desktopReport: undefined,
      clientVersion: '2.0.0',
      lastSeenAt: '2026-12-10T10:00:00Z',
    },
    { ...failure, id: 'unknown', name: 'unknown', platform: undefined },
  ];
  let release = body;
  api.get.mockImplementation(async (path) =>
    path.startsWith('/api/iam')
      ? { items: devices }
      : {
          ...ledger,
          platforms: {
            'win-x64': {
              beta: release,
              stable: { ...body, channel: 'stable', sequence: 3 },
            },
            'linux-x64': {
              beta: { ...body, platform: 'linux-x64', sequence: 4 },
            },
          },
        },
  );
  const wrapper = view();
  await flushPromises();
  const targets = wrapper.get('[data-test=channel-devices-win-x64-beta]');
  const failures = wrapper.get('[data-test=channel-failures-win-x64-beta]');
  expect(targets.text()).toContain('4');
  expect(failures.text()).toContain('2');
  const rows = () => wrapper.findAll('[data-test=device-detail-row]');
  await wrapper.get('.device-details input').setValue('no matches');
  await failures.trigger('click');
  expect(rows()).toHaveLength(2);
  expect(
    rows().every(
      (row) => row.text().includes('EBUSY') && row.text().includes('状态未知'),
    ),
  ).toBe(true);
  expect(rows().some((row) => row.text().includes('已回滚'))).toBe(true);
  await targets.trigger('click');
  expect(rows()).toHaveLength(4);
  expect(
    rows()
      .find((row) => row.text().includes('offline'))!
      .text(),
  ).toMatch(/离线.*1.1.0.*2.0.0.*历史记录.*1.2.0/);
  expect(
    rows()
      .find((row) => row.text().includes('recovered'))!
      .text(),
  ).toMatch(/在线.*版本一致.*历史记录/);
  await wrapper.get('[data-test=clear-device-filters]').trigger('click');
  expect(rows()).toHaveLength(8);
  expect(
    rows()
      .find((row) => row.text().includes('old'))!
      .text(),
  ).toContain('登记版本');
  await failures.trigger('click');
  release = { ...body, version: '2.1.0', sequence: 5 };
  await wrapper.get('.page-head button').trigger('click');
  await flushPromises();
  expect(rows()).toHaveLength(8);
  expect(
    wrapper
      .get('[data-test=channel-failures-win-x64-beta]')
      .attributes('disabled'),
  ).toBeDefined();
  wrapper.unmount();
});
