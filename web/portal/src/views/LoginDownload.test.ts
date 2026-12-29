import { mount, flushPromises } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import { afterEach, it, expect, vi } from 'vitest';
import LoginView from './LoginView.vue';
import LandingView from './LandingView.vue';
import { apiClient, bindApiRouter } from '../api';

const listLoginProviders = vi.hoisted(() => vi.fn());
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  iamApi: { listLoginProviders },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const release = {
  platform: 'win-x64',
  channel: 'stable',
  version: '0.1.0',
  sequence: 4,
  sizeBytes: 1048576,
  publishedAt: '2026-11-12T00:00:00Z',
  sha256: 'a'.repeat(64),
};

function failed(status: number) {
  return Response.json(
    { title: 'Unavailable', status, code: 'common.unavailable' },
    { status },
  );
}

async function landing() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: LandingView }],
  });
  await router.push('/');
  const navigate = vi.fn();
  bindApiRouter(router, navigate);
  const view = mount(LandingView, {
    global: { plugins: [router, createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  return { view, navigate };
}

it('公共产品首页显示公开版本与下载入口', async () => {
  const get = vi.fn(async (url: string) => {
    const platform = new URL(url, globalThis.location.href).searchParams.get(
      'platform',
    );
    return Response.json({ ...release, platform });
  });
  vi.stubGlobal('fetch', get);
  const { view } = await landing();
  expect(view.text()).not.toContain('0.1.0');
  expect(view.get('.download-button').text()).toBe('下载 Windows 版');
  expect(view.get('.landing-brand').text()).toBe('Auriga DSH');
  expect(view.get('h1').text()).toBe('探索未至之境');
  expect(view.get('.hero-sub').text()).toBe('仰望星空时，我们也在回望时间');
  expect(
    view
      .find('figure, article, footer, .capabilities, .product-preview')
      .exists(),
  ).toBe(false);
  expect(view.get('.sign-in').attributes('href')).toBe('/login');
  expect(view.findAll('a[href="/login"]')).toHaveLength(1);
  expect(view.get('header nav .sign-in').text()).toBe('登录');
  expect(view.get('[data-platform="win-x64"] a').attributes('title')).toContain(
    '0.1.0',
  );
  expect(view.get('.download-button').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/4',
  );
  expect(get).toHaveBeenCalledWith(
    expect.stringContaining(
      '/api/resource/v1/desktop/latest?platform=win-x64&channel=stable',
    ),
    expect.objectContaining({ credentials: 'omit' }),
  );
  view.unmount();
});

it.each([401, 403])(
  '公开下载返回 %i 时首页可用，受限请求仍能触发登录',
  async (status) => {
    const get = vi.fn(async () => failed(status));
    vi.stubGlobal('fetch', get);
    const { view, navigate } = await landing();
    expect(navigate).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(2);
    expect(view.get('.sign-in').attributes('href')).toBe('/login');
    expect(view.find('.download-button').exists()).toBe(false);
    expect(view.find('.retry-btn').exists()).toBe(false);
    for (const [platform, name] of [
      ['win-x64', 'Windows'],
      ['linux-x64', 'Linux x64'],
    ]) {
      const message = view.get(`[data-platform="${platform}"] [role=status]`);
      expect(message.get('strong').text()).toBe(name);
      expect(message.get('span').text()).toBe('暂未开放下载');
    }
    await view.get('button.language').trigger('click');
    expect(view.text()).toContain('Downloads unavailable');
    expect(view.get('header nav .sign-in').text()).toBe('Sign in');
    expect(view.get('.hero-sub').text()).toBe(
      'To look at the stars is to look back in time',
    );
    get.mockImplementation(async () => failed(401));
    await expect(apiClient.get('/api/iam/v1/me')).rejects.toMatchObject({
      status: 401,
    });
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/login?returnTo=%2F');
    view.unmount();
  },
);

it('一个平台的公测版未开放时另一个平台仍可下载', async () => {
  const get = vi.fn(async (url: string) => {
    const query = new URL(url, globalThis.location.href).searchParams;
    if (query.get('platform') === 'win-x64') return Response.json(release);
    return failed(query.get('channel') === 'stable' ? 404 : 401);
  });
  vi.stubGlobal('fetch', get);
  const { view, navigate } = await landing();
  expect(navigate).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(3);
  expect(
    view.get('[data-platform="win-x64"] .download-button').attributes('href'),
  ).toBe('/api/resource/v1/desktop/packages/4');
  expect(
    view.get('[data-platform="linux-x64"] [role=status]').text(),
  ).toContain('暂未开放下载');
  expect(view.findAll('.download-button')).toHaveLength(1);
  view.unmount();
});

it('稳定版缺失时按平台回退到公测版，隐藏未发布的系统', async () => {
  const get = vi.fn(async (url: string) => {
    const query = new URL(url, globalThis.location.href).searchParams;
    if (query.get('platform') === 'win-x64' && query.get('channel') === 'beta')
      return Response.json({ ...release, channel: 'beta' });
    return failed(404);
  });
  vi.stubGlobal('fetch', get);
  const { view, navigate } = await landing();
  expect(navigate).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(4);
  expect(view.get('.download-button').text()).toBe('下载 Windows 公测版');
  expect(view.find('[data-platform="linux-x64"]').exists()).toBe(false);
  expect(view.text()).not.toContain('暂无可用版本');
  expect(view.findAll('.download-button')).toHaveLength(1);
  view.unmount();
});

it('临时故障仍可单独重试并恢复下载', async () => {
  const get = vi.fn(async () => failed(503));
  vi.stubGlobal('fetch', get);
  const { view, navigate } = await landing();
  expect(view.text()).toContain('无法读取版本');
  get.mockImplementation(async () => Response.json(release));
  await view.get('[data-platform="win-x64"] .retry-btn').trigger('click');
  await flushPromises();
  expect(navigate).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(3);
  expect(view.get('.download-button').attributes('href')).toBe(
    '/api/resource/v1/desktop/packages/4',
  );
  view.unmount();
});

it('登录页带首页顶栏与返回，不请求下载信息', async () => {
  const get = vi.fn();
  vi.stubGlobal('fetch', get);
  listLoginProviders.mockResolvedValue({ items: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/login', component: LoginView }],
  });
  await router.push('/login');
  const view = mount(LoginView, {
    global: { plugins: [router, createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(view.text()).toContain('登录团队工作台');
  expect(view.text()).not.toContain('下载 Windows');
  expect(get).not.toHaveBeenCalled();
  expect(view.get('a').attributes('href')).toBe('/');
  expect(view.get('.auriga-login-topbar .back').text()).toBe('返回');
  expect(view.text()).not.toContain('返回首页');
  view.unmount();
});
