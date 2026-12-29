import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import { ElDropdownItem } from 'element-plus';
import { mountInstanceLogin } from '../src/native-login/page';
import HomeView from '../src/views/HomeView.vue';
import LoginView from '../src/views/LoginView.vue';
import { router as portalRouter } from '../src/router';

const me = {
  account: { id: 'owner', displayName: 'Alice', status: 'active' },
  session: { audience: 'portal', current: true },
};
const base = '/api/workspace/v1/me/agents';
const item = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  name: 'Lab',
  mode: 'personal',
  status: 'ready',
  accessVersion: 'a'.repeat(64),
};
const id = '01900000-0000-7000-8000-000000000001';
const second = {
  ...item,
  instanceId: id,
  name: 'Writing',
  accessVersion: 'b'.repeat(64),
};
const json = (body: unknown, status = 200) => Response.json(body, { status });
function meta(name: string, content: string) {
  const tag = document.createElement('meta');
  tag.name = 'auriga-' + name;
  tag.content = content;
  document.head.append(tag);
}
beforeEach(() => {
  meta('shared-placement-enabled', 'true');
  meta('cloud-agents', '1');
  meta('cloud-portal-origin', location.origin);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document
    .querySelectorAll('meta[name^="auriga-"]')
    .forEach((el) => el.remove());
});

async function home(fetcher: typeof fetch) {
  vi.stubGlobal('fetch', fetcher);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: HomeView },
      { path: '/account/security', component: { template: '<div/>' } },
    ],
  });
  await router.push('/');
  const wrapper = mount(HomeView, {
    global: {
      plugins: [router, createAurigaI18n('zh-CN')],
      stubs: {
        DesktopDownload: true,
      },
    },
  });
  await flushPromises();
  return wrapper;
}

describe('cloud agent portal', () => {
  it.each([
    undefined,
    'http://example.com/img',
    'https://example.com/img',
    'HTTPS://example.com/img',
  ])(
    'uses only HTTPS avatars and falls back to the first character (%s)',
    async (avatarUrl) => {
      const wrapper = await home(async (path) =>
        String(path).endsWith('/me')
          ? json({
              ...me,
              uacLoginInfo: { purpose: 'login_info', status: 'unavailable' },
              account: {
                ...me.account,
                displayName: '陈晨 00123456',
                avatarUrl,
              },
            })
          : json({ items: [] }),
      );
      expect(wrapper.get('.user-name').text()).toBe('陈晨');
      expect(document.querySelector('.account-info')?.textContent).toContain(
        '陈晨 00123456',
      );
      if (avatarUrl?.toLowerCase().startsWith('https:')) {
        const image = wrapper.get('img.user-avatar');
        expect(image.attributes('src')).toBe(avatarUrl);
        expect(image.attributes('referrerpolicy')).toBe('no-referrer');
        await image.trigger('error');
      }
      expect(wrapper.find('img.user-avatar').exists()).toBe(false);
      expect(wrapper.get('.user-avatar').text()).toBe('陈');
      wrapper.unmount();
    },
  );
  it('keeps numeric parts of team account labels intact', async () => {
    const wrapper = await home(async (path) =>
      String(path).endsWith('/me')
        ? json({ ...me, account: { ...me.account, displayName: 'Team 02' } })
        : json({ items: [] }),
    );
    expect(wrapper.get('.user-name').text()).toBe('Team 02');
    wrapper.unmount();
  });
  it.each(['admin', 'device', undefined])(
    'does not query the directory for audience %s',
    async (audience) => {
      const fetcher = vi.fn<typeof fetch>(async () =>
        json({ ...me, session: { audience, current: true } }),
      );
      const wrapper = await home(fetcher);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(wrapper.find('[role=alert]').exists()).toBe(true);
      wrapper.unmount();
    },
  );

  it('lists personal and shared agents in one place with no administrative actions', async () => {
    const fetcher = vi.fn<typeof fetch>(async (path) =>
      String(path).endsWith('/me')
        ? json(me)
        : json({ items: [item, { ...second, mode: 'shared' }] }),
    );
    const wrapper = await home(fetcher);
    expect(wrapper.text()).toContain('个人独享');
    expect(wrapper.text()).toContain('团队共享');
    expect(wrapper.findAll('[data-open-agent]')).toHaveLength(2);
    expect(wrapper.get('.agent-list').classes()).not.toContain('solo');
    expect(
      wrapper
        .findAll('.agent-item')
        .map((row) => row.get('.agent-name').text()),
    ).toEqual([item.name, second.name]);
    expect(wrapper.text()).not.toMatch(
      /管理界面|门户访问|开启多用户|关闭多用户|连接帮助|重新连接中/,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it.each([
    { deploymentName: 'Hidden' },
    { nameVersion: 'a'.repeat(64) },
    { memberId: id },
    { sharedMemberIds: [id] },
    { imageId: 'sha256:' + 'b'.repeat(64) },
  ])('rejects a shared card with maintenance metadata %o', async (extra) => {
    const wrapper = await home(async (path) =>
      String(path).endsWith('/me')
        ? json(me)
        : json({ items: [{ ...item, mode: 'shared', ...extra }] }),
    );
    expect(wrapper.find('[data-open-agent]').exists()).toBe(false);
    expect(wrapper.find('[role=alert]').exists()).toBe(true);
    wrapper.unmount();
  });
  it('offers a single assigned agent without opening it or rendering administrative / legacy controls', async () => {
    const fetcher = vi.fn<typeof fetch>(async (path) =>
      String(path).endsWith('/me') ? json(me) : json({ items: [item] }),
    );
    const wrapper = await home(fetcher);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/iam/v1/me',
      base,
    ]);
    expect(wrapper.get('.agent-section').attributes('aria-label')).toBe(
      '云端工作台',
    );
    expect(wrapper.text()).not.toContain('云端工作台');
    const refresh = wrapper.get('[data-refresh-agents]');
    expect(refresh.text()).toBe('');
    expect(refresh.attributes('aria-label')).toBe('刷新');
    expect(refresh.attributes('title')).toBe('刷新');
    expect(wrapper.text()).toContain('个人独享');
    expect(wrapper.text()).toContain('Lab');
    expect(wrapper.text()).not.toMatch(/管理界面|门户访问/);
    expect(wrapper.findAll('[data-open-agent]')).toHaveLength(1);
    expect(wrapper.get('.agent-list').classes()).toContain('solo');
    expect(wrapper.get('[data-open-agent]').attributes('aria-label')).toBe(
      '进入工作台 Lab',
    );
    expect(wrapper.get('[data-open-agent]').text()).toBe('进入工作台');
    expect(wrapper.findAll('.workspace-tools button')).toHaveLength(1);
    expect(wrapper.text()).not.toMatch(/连接帮助|重新连接中|未发送的草稿/);
    expect(
      wrapper
        .get('.workspace-tools desktop-download-stub')
        .attributes('aria-label'),
    ).toBe('桌面客户端');
    expect(wrapper.find('#desktop-title').exists()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    wrapper.findAllComponents(ElDropdownItem)[0]!.vm.$emit('click');
    await flushPromises();
    expect(wrapper.vm.$router.currentRoute.value.path).toBe(
      '/account/security',
    );
    wrapper.unmount();
  });
  it('handles empty, error and unavailable responses without falling back', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(me))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ detail: 'private' }, 503))
      .mockResolvedValueOnce(
        json({ items: [{ ...item, status: 'unavailable' }] }),
      );
    const wrapper = await home(fetcher);
    expect(wrapper.text()).toContain('管理员');
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).not.toContain('private');
    await wrapper.get('[data-refresh-agents]').trigger('click');
    await flushPromises();
    expect(
      wrapper.get('[data-open-agent]').attributes('disabled'),
    ).toBeDefined();
    expect(fetcher.mock.calls.slice(1).map(([url]) => url)).toEqual([
      base,
      base,
      base,
    ]);
    wrapper.unmount();
  });
  it('keeps a visible agent on connection failure and omits operator and transport details', async () => {
    const tab = {
      opener: {},
      closed: false,
      location: { href: 'about:blank', replace: vi.fn() },
      close: vi.fn(),
    };
    vi.stubGlobal('open', vi.fn().mockReturnValue(tab));
    const issued = {
      exchangeUrl: location.origin + '/i/' + id + '/_auriga/cloud-ticket',
      ticket: globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID(),
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(me))
      .mockResolvedValueOnce(json({ items: [item] }))
      .mockResolvedValueOnce(json(issued))
      .mockRejectedValueOnce(new TypeError('private ' + issued.ticket));
    const wrapper = await home(fetcher);
    await wrapper.get('[data-open-agent]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('无法连接 Agent 入口');
    expect(wrapper.text()).toContain('管理员');
    expect(wrapper.text()).not.toContain('Origin');
    expect(wrapper.text()).not.toContain(issued.ticket);
    expect(wrapper.text()).not.toContain('private');
    expect(
      wrapper.get('[data-open-agent]').attributes('disabled'),
    ).toBeUndefined();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(4);
    wrapper.unmount();
  });
  it('can open separate agents concurrently, and cancels unfinished work on page exit', async () => {
    const tab = () => ({
      opener: {},
      closed: false,
      location: { href: 'about:blank', replace: vi.fn() },
      close: vi.fn(),
    });
    const one = tab(),
      two = tab();
    vi.stubGlobal(
      'open',
      vi.fn().mockReturnValueOnce(one).mockReturnValueOnce(two),
    );
    let resolve!: (response: Response) => void;
    const delayed = new Promise<Response>((done) => {
      resolve = done;
    });
    const ticket =
      globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID();
    const root = location.origin + '/i/' + id + '/';
    const issued = {
      exchangeUrl: root + '_auriga/cloud-ticket',
      ticket,
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    };
    const name = '\u{20000}'.repeat(65);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(me))
      .mockResolvedValueOnce(json({ items: [item, { ...second, name }] }))
      .mockImplementationOnce(() => delayed)
      .mockResolvedValueOnce(json(issued))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const wrapper = await home(fetcher);
    expect(wrapper.text()).toContain(item.name);
    expect(wrapper.text()).toContain(name);
    const [first, other] = wrapper.findAll('[data-open-agent]');
    await first.trigger('click');
    expect(first.attributes('aria-busy')).toBe('true');
    expect(other.attributes('aria-busy')).toBe('false');
    await other.trigger('click');
    await flushPromises();
    expect(fetcher.mock.calls[2][0]).toBe(
      base + '/' + item.instanceId + '/open',
    );
    expect(fetcher.mock.calls[3][0]).toBe(
      base + '/' + second.instanceId + '/open',
    );
    expect(fetcher.mock.calls[3][1]?.body).toBe(
      JSON.stringify({ accessVersion: second.accessVersion }),
    );
    expect(two.location.replace).toHaveBeenCalledExactlyOnceWith(root);
    expect(wrapper.html()).not.toContain(ticket);
    wrapper.unmount();
    resolve(json(issued));
    await flushPromises();
    expect(one.close).toHaveBeenCalled();
    expect(two.close).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it('cancels opening immediately when sign-out starts and ignores the late response', async () => {
    const tab = {
      opener: {},
      closed: false,
      close: vi.fn(),
      location: { href: 'about:blank', replace: vi.fn() },
    };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(me))
      .mockResolvedValueOnce(json({ items: [item] }))
      .mockImplementationOnce(() => delayed)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const wrapper = await home(fetcher);
    await wrapper.get('[data-open-agent]').trigger('click');
    wrapper.findAllComponents(ElDropdownItem)[1]!.vm.$emit('click');
    await flushPromises();
    expect(fetcher.mock.calls[3][0]).toBe('/api/iam/v1/logout');
    expect(tab.close).toHaveBeenCalledTimes(1);
    finish(
      json({
        ticket: 'a'.repeat(44),
        expiresAt: Math.floor(Date.now() / 1000) + 60,
        exchangeUrl: location.origin + '/i/' + id + '/_auriga/cloud-ticket',
      }),
    );
    await flushPromises();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(tab.location.replace).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it.each(['missing', 'duplicate'])(
    'shows configuration errors for %s metadata without requesting a legacy fallback',
    async (mode) => {
      if (mode === 'missing')
        document
          .querySelectorAll('meta[name^="auriga-cloud-"]')
          .forEach((tag) => tag.remove());
      else meta('cloud-agents', '1');
      const fetcher = vi.fn<typeof fetch>(async () => json(me));
      const wrapper = await home(fetcher);
      expect(wrapper.get('[role=alert]').text()).toContain('配置');
      expect(wrapper.find('[data-open-agent]').exists()).toBe(false);
      expect(fetcher.mock.calls[0]?.[0]).toBe('/api/iam/v1/me');
      expect(fetcher).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    },
  );
  it('directs a verified native login to selection without preparing or opening any DSH', async () => {
    const navigate = vi.fn();
    const fetcher = vi.fn<typeof fetch>(async () => json(me));
    const view = mountInstanceLogin(document.createElement('div'), {
      fetch: fetcher,
      navigate,
    });
    await flushPromises();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/');
    expect(fetcher).toHaveBeenCalledTimes(1);
    view.dispose();
  });
  it.each([
    '/instance-login.html',
    '/account/security?tab=%25',
    '/account/security?return=%2Faccount',
    '/account/security?tab=' + 'a'.repeat(2048),
    '/account/security?tab=%ZZ',
  ])(
    'drops invalid return and legacy complete targets before login %#',
    async (target) => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/login', component: LoginView },
          { path: '/', component: HomeView },
          { path: '/resources', component: HomeView },
        ],
      });
      await router.push({ path: '/login', query: { returnTo: target } });
      const provider = {
        id,
        connectorType: 'team-account',
        displayName: { en: 'Team' },
      };
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(json({ items: [provider] }))
        .mockResolvedValueOnce(
          json({
            provider,
            id,
            purpose: 'login',
            status: 'completed',
            step: { type: 'complete', redirectTo: '/resources' },
          }),
        );
      vi.stubGlobal('fetch', fetcher);
      const wrapper = mount(LoginView, {
        global: { plugins: [router, createAurigaI18n()] },
      });
      await flushPromises();
      expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).returnTo).toBe(
        '/',
      );
      expect(router.currentRoute.value.fullPath).toBe('/');
      wrapper.unmount();
    },
  );
  it('blocks old placement-backed resources while keeping device and security routes', async () => {
    await portalRouter.push('/resources');
    expect(portalRouter.currentRoute.value.path).toBe('/');
    for (const path of ['/device/ABC', '/account/security', '/login/qr/123']) {
      await portalRouter.push(path);
      expect(portalRouter.currentRoute.value.path).toBe(path);
    }
    document
      .querySelectorAll('meta[name^="auriga-cloud-"]')
      .forEach((el) => el.remove());
    await portalRouter.push('/resources?placement=outdated#legacy');
    expect(portalRouter.currentRoute.value.fullPath).toBe('/');
  });
});
