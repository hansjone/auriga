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
it('完整包详情提示旧 Windows 更新器的升级办法，区分更新清单过期和文件下载', async () => {
  api.get.mockImplementation(async (url: string) => ({
    ...manifest,
    platform: url.includes('linux-x64') ? 'linux-x64' : 'win-x64',
    notAfter: '2020-01-01T00:00:00Z',
  }));
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  const windows = view.get('[data-platform="win-x64"]');
  const linux = view.get('[data-platform="linux-x64"]');
  expect(windows.get('details').text()).toContain('覆盖安装');
  expect(windows.text()).toContain('保留原数据');
  expect(linux.text()).not.toContain('覆盖安装');
  for (const platform of [windows, linux]) {
    expect(platform.text()).toContain('自动更新清单已过期');
    expect(platform.get('a').attributes('href')).toBe(
      '/api/resource/v1/desktop/packages/4',
    );
  }
  view.unmount();
});
it('英文详情提供 Windows 完整安装建议，有效清单不提示过期', async () => {
  api.get.mockResolvedValue({ ...manifest, notAfter: '2099-01-01T00:00:00Z' });
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('en')] },
  });
  await flushPromises();
  expect(view.get('[data-platform="win-x64"] details').text()).toContain(
    'existing installation folder',
  );
  expect(view.text()).not.toContain('has expired');
  view.unmount();
});
it.each(['open-later', 'keep-open', 'return-to-page'] as const)(
  '页面跨过有效期时更新提示并保留整包入口 %s',
  async (scenario) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const start = Date.parse('2026-12-27T00:00:00Z');
    vi.setSystemTime(start);
    api.get.mockImplementation(async (url: string) => ({
      ...manifest,
      platform: url.includes('linux-x64') ? 'linux-x64' : 'win-x64',
      notAfter: new Date(start + 3000).toISOString(),
    }));
    const view = mount(DesktopDownload, {
      global: { plugins: [createAurigaI18n('zh-CN')] },
    });
    try {
      await flushPromises();
      const windows = view.get('[data-platform="win-x64"]');
      const details = windows.get('details');
      const open = async () => {
        (details.element as HTMLDetailsElement).open = true;
        await details.trigger('toggle');
      };
      expect(details.text()).toContain('自动更新清单有效至');
      if (scenario === 'open-later') {
        vi.setSystemTime(start + 4000);
        await open();
      } else {
        await open();
        if (scenario === 'keep-open') {
          await vi.advanceTimersByTimeAsync(2999);
          expect(details.text()).not.toContain('清单已过期');
          await vi.advanceTimersByTimeAsync(1);
        } else {
          vi.setSystemTime(start + 4000);
          document.dispatchEvent(new Event('visibilitychange'));
          await flushPromises();
        }
      }
      expect(details.text()).toContain('自动更新清单已过期');
      expect(windows.get('a').attributes('href')).toBe(
        '/api/resource/v1/desktop/packages/4',
      );
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  },
);

it('清单超过单个计时器范围时分段计时，面板关闭和卸载后释放计时器', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const start = Date.parse('2026-12-27T00:00:00Z');
  const limit = 2_147_483_647;
  vi.setSystemTime(start);
  api.get.mockResolvedValue({
    ...manifest,
    notAfter: new Date(start + limit + 60000).toISOString(),
  });
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  try {
    await flushPromises();
    const details = view.get('[data-platform="win-x64"] details');
    const toggle = async (open: boolean) => {
      (details.element as HTMLDetailsElement).open = open;
      await details.trigger('toggle');
      await vi.advanceTimersByTimeAsync(0);
    };
    await toggle(true);
    await vi.advanceTimersByTimeAsync(limit);
    expect(details.text()).toContain('有效至');
    expect(vi.getTimerCount()).toBe(1);
    await toggle(false);
    expect(vi.getTimerCount()).toBe(0);
    await toggle(true);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    view.unmount();
    const remaining = vi.getTimerCount();
    vi.useRealTimers();
    expect(remaining).toBe(0);
  }
});

it('显示平台版本、摘要并链接到固定下载接口', async () => {
  api.get.mockResolvedValue({
    ...manifest,
    sequence: 4,
    version: '2.1.0',
    sizeBytes: 1048576,
    publishedAt: '2026-11-12T00:00:00Z',
    sha256: 'a'.repeat(64),
  });
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(view.text()).toContain('2.1.0');
  expect(view.text()).toContain('a'.repeat(64));
  expect(view.get('a').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/4',
  );
  view.unmount();
});

it.each([true, false])('复制校验值的成功/失败反馈：%s', async (success) => {
  api.get.mockResolvedValue(manifest);
  const writeText = success
    ? vi.fn().mockResolvedValue(undefined)
    : vi.fn().mockRejectedValue(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  await view.get('.release-panel button').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(manifest.sha256);
  expect(view.get('[role=status]').text()).toBe(
    success ? '已复制' : '复制失败，请手动复制',
  );
  view.unmount();
});

it('剪贴板不可用时仍保留可手动复制的完整校验值', async () => {
  api.get.mockResolvedValue(manifest);
  vi.stubGlobal('navigator', {});
  const view = mount(DesktopDownload, {
    global: { plugins: [createAurigaI18n('en')] },
  });
  await flushPromises();
  await view.get('.release-panel button').trigger('click');
  await flushPromises();
  expect(view.get('[role=status]').text()).toContain('Copy failed');
  expect(view.get('code').text()).toBe(manifest.sha256);
  view.unmount();
});

it('Esc 恢复焦点、点外部关闭，显示本地化时间与品牌无障碍名称', async () => {
  api.get.mockResolvedValue(manifest);
  const i18n = createAurigaI18n('en');
  const view = mount(DesktopDownload, {
    attachTo: document.body,
    global: { plugins: [i18n] },
  });
  await flushPromises();
  const details = view.get('details').element as globalThis.HTMLDetailsElement;
  details.open = true;
  document.dispatchEvent(
    new globalThis.KeyboardEvent('keydown', { key: 'Escape' }),
  );
  expect(details.open).toBe(false);
  expect(document.activeElement).toBe(view.get('summary').element);
  details.open = true;
  await view.get('.release-panel').trigger('click');
  expect(details.open).toBe(true);
  document.body.click();
  expect(details.open).toBe(false);
  expect(view.get('section').attributes('aria-label')).toBe('Auriga DSH');
  expect(view.get('time').attributes('datetime')).toBe(manifest.publishedAt);
  const formatted = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(manifest.publishedAt));
  expect(view.get('time').text()).toBe(formatted);
  i18n.global.locale.value = 'zh-CN';
  await flushPromises();
  expect(view.get('time').text()).not.toBe(formatted);
  view.unmount();
});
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
  '工作台直接展示版本与大小，下载与校验操作独立 (%s)',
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
    const summary = win.get('summary');
    expect(win.get('details').attributes('open')).toBeUndefined();
    expect(summary.text()).toContain('2.1.0');
    expect(summary.text()).toContain('1.0 MiB');
    expect(summary.text()).toContain(locale === 'en' ? 'Beta' : '公测版');
    expect(win.get('a').attributes('aria-label')).toBe(
      locale === 'en' ? 'Download Windows beta' : '下载 Windows 公测版',
    );
    expect(win.get('a').attributes('href')).toBe(
      '/api/resource/v1/desktop/packages/4',
    );
    expect(win.find('details a').exists()).toBe(false);
    expect(win.get('details code').text()).toBe(manifest.sha256);
    const linux = view.get('[data-platform="linux-x64"]');
    expect(linux.get('button').text()).toBe(locale === 'en' ? 'Retry' : '重试');
    expect(linux.find('a').exists()).toBe(false);
    view.unmount();
  },
);
