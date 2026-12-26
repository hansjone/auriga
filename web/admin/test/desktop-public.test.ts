import { createAurigaI18n } from '@auriga/shared';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { apiClient, bindApiRouter } from '../src/api';
import DesktopView from '../src/views/DesktopView.vue';
afterEach(() => {
  vi.unstubAllGlobals();
});
it.each(['latest', 'packages'])(
  '公开 %s 的 401 不注销管理员，真正会话失效仍回登录页',
  async (failed) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: ['/ops/desktop', '/login'].map((path) => ({
        path,
        component: { template: '<div />' },
      })),
    });
    await router.push('/ops/desktop');
    const pushed = vi.spyOn(router, 'push');
    bindApiRouter(router);
    const release = {
      platform: 'win-x64',
      channel: 'stable',
      sequence: 4,
      version: '2.1.0',
      notAfter: '2099-10-10T00:00:00Z',
      sizeBytes: 3,
      sha256: 'a'.repeat(64),
    };
    const denied = () =>
      Response.json(
        { status: 401, code: 'common.unauthenticated', title: 'Expired' },
        { status: 401 },
      );
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = new globalThis.URL(url, globalThis.location.href).pathname;
      if (path === '/api/org/v1/me')
        return Response.json({ permissions: ['resource.versions.publish'] });
      if (path === '/api/resource/v1/admin/desktop/releases')
        return Response.json({
          items: [],
          highestSequence: 4,
          channels: { stable: release },
        });
      if (path.startsWith('/api/resource/v1/desktop/')) {
        calls.push(init);
        return path.includes(failed) ? denied() : Response.json(release);
      }
      if (path === '/api/iam/v1/me') return denied();
      throw new Error('Unexpected request');
    });
    const view = mount(DesktopView, {
      global: { plugins: [createAurigaI18n('zh-CN'), router] },
    });
    try {
      await flushPromises();
      await view
        .get('[data-test="check-archive-win-x64-stable"]')
        .trigger('click');
      await flushPromises();
      expect(calls).toHaveLength(failed === 'latest' ? 1 : 2);
      for (const init of calls) {
        expect(init.credentials).toBe('omit');
        expect(new globalThis.Headers(init.headers).has('Authorization')).toBe(
          false,
        );
      }
      expect(view.get('.channel [role="alert"]').text()).toContain(
        '无法读取公开发行',
      );
      expect(pushed).not.toHaveBeenCalled();
      expect(router.currentRoute.value.path).toBe('/ops/desktop');
      await expect(apiClient.get('/api/iam/v1/me')).rejects.toMatchObject({
        status: 401,
      });
      await flushPromises();
      expect(pushed).toHaveBeenCalledWith({
        path: '/login',
        query: { returnTo: '/ops/desktop' },
      });
      expect(router.currentRoute.value.path).toBe('/login');
    } finally {
      view.unmount();
    }
  },
);
