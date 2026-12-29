import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, it, expect, vi } from 'vitest';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import DesktopDownload from './DesktopDownload.vue';
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../api', () => ({ desktopDownloadApi: api }));
afterEach(() => vi.unstubAllGlobals());
const manifest = {
  platform: 'win-x64',
  channel: 'stable',
  sequence: 4,
  version: '2.1.0',
  sizeBytes: 1048576,
  publishedAt: '2026-11-12T00:00:00Z',
  sha256: 'a'.repeat(64),
};
it.each(['hero', 'compact'] as const)(
  '每个平台只展示下载按钮，版本与大小放在悬停提示中 (%s)',
  async (variant) => {
    api.get.mockImplementation(async (url: string) => ({
      ...manifest,
      platform: url.includes('linux-x64') ? 'linux-x64' : 'win-x64',
      notAfter: '2020-01-01T00:00:00Z',
    }));
    const i18n = createAurigaI18n('zh-CN');
    const view = mount(DesktopDownload, {
      props: { variant },
      global: { plugins: [i18n] },
    });
    await flushPromises();
    expect(view.get('section').attributes('aria-label')).toBe('Auriga DSH');
    for (const platform of view.findAll('[data-platform]')) {
      expect(platform.get('a').attributes('title')).toBe('2.1.0 · 1.0 MiB');
      expect(platform.text()).not.toMatch(/2\.1\.0|MiB/);
      expect(platform.get('a').attributes('href')).toBe(
        '/api/resource/v1/desktop/packages/4',
      );
      expect(platform.get('a').text()).toMatch(/^下载 (Windows|Linux x64) 版$/);
    }
    expect(view.findAll('a')).toHaveLength(2);
    expect(view.find('details,button,code').exists()).toBe(false);
    expect(view.text()).not.toMatch(/校验|SHA-256|清单|覆盖安装/);
    expect(view.html()).not.toContain(manifest.sha256);
    i18n.global.locale.value = 'en';
    await flushPromises();
    expect(view.get('a').text()).toBe('Download for Windows');
    expect(view.text()).not.toMatch(/checksum|manifest|SHA-256/i);
    view.unmount();
  },
);
it('服务失败时不给虚假下载按钮', async () => {
  api.get.mockRejectedValue(new Error('offline'));
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(view.find('a').exists()).toBe(false);
  expect(view.find('[role=status]').exists()).toBe(true);
  view.unmount();
});

it.each(['beta', 'missing', 'failure', 'wrong-platform', 'wrong-channel'])(
  'Windows 正式版与公测版选择：%s',
  async (scenario) => {
    const missing = new ApiError({
      title: 'Missing',
      status: 404,
      code: 'common.not_found',
    });
    api.get.mockClear();
    api.get.mockImplementation(async (path: string) => {
      if (path.includes('linux-x64'))
        return { ...manifest, platform: 'linux-x64', sequence: 8 };
      if (scenario === 'failure') throw new Error('offline');
      if (path.includes('stable') || scenario === 'missing') throw missing;
      return {
        ...manifest,
        sequence: 9,
        platform: scenario === 'wrong-platform' ? 'linux-x64' : 'win-x64',
        channel: scenario === 'wrong-channel' ? 'stable' : 'beta',
      };
    });
    const wrapper = mount(DesktopDownload, {
      global: { plugins: [createAurigaI18n('zh-CN')] },
    });
    await flushPromises();
    const win = wrapper.find('[data-platform="win-x64"]');
    expect(api.get.mock.calls.some(([path]) => path.includes('beta'))).toBe(
      scenario !== 'failure',
    );
    if (scenario === 'beta') {
      expect(win.get('a').text()).toContain('Windows 公测版');
      expect(win.get('a').attributes('href')).toBe(
        '/api/resource/v1/desktop/packages/9',
      );
    } else if (scenario === 'missing') {
      expect(win.exists()).toBe(false);
      expect(
        wrapper.get('[data-platform="linux-x64"] a').attributes('href'),
      ).toContain('/packages/8');
    } else {
      expect(win.find('a').exists()).toBe(false);
      expect(win.text()).toContain('无法读取版本');
    }
    wrapper.unmount();
  },
);

it('重试后平台没有版本，另一平台仍在请求时不保留空的下载区', async () => {
  const missing = new ApiError({
    title: 'Missing',
    status: 404,
    code: 'common.not_found',
  });
  let resolveLinux!: (value: typeof manifest) => void;
  const pendingLinux = new Promise<typeof manifest>((resolve) => {
    resolveLinux = resolve;
  });
  let failed = false;
  api.get.mockImplementation(async (path: string) => {
    if (path.includes('linux-x64')) return pendingLinux;
    if (failed) throw missing;
    failed = true;
    throw new Error('offline');
  });
  const wrapper = mount(DesktopDownload, {
    attachTo: document.body,
    props: { variant: 'compact' },
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(wrapper.get('section').isVisible()).toBe(true);
  await wrapper.get('button').trigger('click');
  await flushPromises();
  expect(wrapper.find('[data-platform]').exists()).toBe(false);
  expect(wrapper.get('section').isVisible()).toBe(false);
  resolveLinux({ ...manifest, platform: 'linux-x64' });
  await flushPromises();
  expect(wrapper.get('section').isVisible()).toBe(true);
  expect(wrapper.get('a').text()).toBe('下载 Linux x64 版');
  wrapper.unmount();
});

it('Windows 正式版返回 503 时不查询公测，重试后重新判断渠道', async () => {
  let recovered = false;
  api.get.mockClear();
  api.get.mockImplementation(async (path: string) => {
    if (path.includes('linux-x64'))
      return { ...manifest, platform: 'linux-x64' };
    if (path.includes('beta')) return { ...manifest, channel: 'beta' };
    throw new ApiError({
      title: 'Unavailable',
      status: recovered ? 404 : 503,
      code: recovered ? 'common.not_found' : 'common.unavailable',
    });
  });
  const wrapper = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  const win = wrapper.get('[data-platform="win-x64"]');
  expect(win.text()).toContain('无法读取版本');
  expect(api.get.mock.calls.some(([path]) => path.includes('beta'))).toBe(
    false,
  );
  recovered = true;
  await win.get('button').trigger('click');
  await flushPromises();
  expect(win.get('a').text()).toContain('Windows 公测版');
  wrapper.unmount();
});

it('Linux 稳定版空缺时提供明确标注的公测版，Windows 独立下载', async () => {
  const missing = new ApiError({
    title: 'Missing',
    status: 404,
    code: 'common.not_found',
  });
  api.get.mockImplementation(async (path: string) => {
    if (!path.includes('linux-x64')) return manifest;
    if (!path.includes('beta')) throw missing;
    return { ...manifest, platform: 'linux-x64', channel: 'beta', sequence: 7 };
  });
  const wrapper = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  const links = wrapper.findAll('a');
  expect(links.map((a) => a.attributes('href'))).toEqual([
    '/api/resource/v1/desktop/packages/4',
    '/api/resource/v1/desktop/packages/7',
  ]);
  expect(links[1]!.text()).toContain('Linux x64 公测版');
  wrapper.unmount();
});
it.each(['wrong-platform', 'failure', 'stable'])(
  'Linux 查询 %s 不误发 Windows 包也不自动转公测',
  async (scenario) => {
    api.get.mockClear();
    api.get.mockImplementation(async (path: string) => {
      if (!path.includes('linux-x64')) return manifest;
      if (scenario === 'failure') throw new Error('offline');
      return {
        ...manifest,
        platform: scenario === 'stable' ? 'linux-x64' : 'win-x64',
        sequence: 9,
      };
    });
    const wrapper = mount(DesktopDownload, {
      global: { plugins: [createAurigaI18n('zh-CN')] },
    });
    await flushPromises();
    expect(wrapper.findAll('a')).toHaveLength(scenario === 'stable' ? 2 : 1);
    expect(api.get.mock.calls.some(([path]) => path.includes('beta'))).toBe(
      false,
    );
    wrapper.unmount();
  },
);

it.each(['hero', 'compact'] as const)(
  '两个渠道均未发布时隐藏平台，全部未发布时隐藏整个下载区 (%s)',
  async (variant) => {
    const missing = new ApiError({
      title: 'Missing',
      status: 404,
      code: 'common.not_found',
    });
    for (const hasWindows of [true, false]) {
      api.get.mockClear();
      api.get.mockImplementation(async (path: string) => {
        if (hasWindows && path.includes('win-x64')) return manifest;
        throw missing;
      });
      const wrapper = mount(DesktopDownload, {
        props: { variant },
        slots: { default: '<h2>桌面客户端</h2>' },
        global: { plugins: [createAurigaI18n('zh-CN')] },
      });
      expect(wrapper.find('[data-platform]').exists()).toBe(false);
      await flushPromises();
      expect(api.get).toHaveBeenCalledTimes(hasWindows ? 3 : 4);
      expect(wrapper.find('section').exists()).toBe(hasWindows);
      expect(wrapper.find('h2').exists()).toBe(hasWindows);
      expect(wrapper.find('[data-platform="linux-x64"]').exists()).toBe(false);
      expect(wrapper.text()).not.toMatch(/暂无可用版本|Linux|重试/);
      if (hasWindows)
        expect(wrapper.get('a').attributes('href')).toBe(
          '/api/resource/v1/desktop/packages/4',
        );
      wrapper.unmount();
    }
  },
);
it.each(['zh-CN', 'en'] as const)(
  '工作台标明公测版本与大小，另一平台可单独重试 (%s)',
  async (locale) => {
    api.get.mockImplementation(async (url: string) => {
      if (url.includes('linux-x64')) throw new Error('offline');
      if (url.includes('stable'))
        throw new ApiError({
          status: 404,
          title: 'Not found',
          code: 'common.not_found',
        });
      return { ...manifest, channel: 'beta' };
    });
    const view = mount(DesktopDownload, {
      props: { variant: 'compact' },
      global: { plugins: [createAurigaI18n(locale)] },
    });
    await flushPromises();
    const win = view.get('[data-platform="win-x64"]');
    expect(win.get('a').attributes('title')).toBe('2.1.0 · 1.0 MiB');
    expect(win.get('a').text()).toBe(
      locale === 'en' ? 'Download Windows beta' : '下载 Windows 公测版',
    );
    expect(win.get('a').attributes('href')).toBe(
      '/api/resource/v1/desktop/packages/4',
    );
    expect(win.find('details').exists()).toBe(false);
    const linux = view.get('[data-platform="linux-x64"]');
    expect(linux.get('button').text()).toBe(locale === 'en' ? 'Retry' : '重试');
    expect(linux.find('a').exists()).toBe(false);
    view.unmount();
  },
);
