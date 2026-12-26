import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import { adminApi } from '../admin/api';
import { opsRuntimeApi } from '../admin/opsRuntimeApi';
import AboutView from './AboutView.vue';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('仅向获授权所有者显示最近上报的服务版本及过期状态', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  const member = vi.spyOn(adminApi, 'membership');
  const inventory = vi.spyOn(opsRuntimeApi, 'inventory').mockResolvedValue({
    inventory: {
      reportedAt: '2020-01-01T00:00:00Z',
      items: [
        {
          name: 'platform',
          version: '1.2.3',
          image: 'hidden',
          imageId: 'hidden',
          state: 'running',
        },
      ],
    },
  });
  for (const owner of [false, true]) {
    member.mockResolvedValue({
      permissions: ['ops.inventory.read'],
      member: {
        status: 'active',
        memberType: 'member',
        roleKeys: owner ? ['owner'] : [],
      },
    } as Awaited<ReturnType<typeof adminApi.membership>>);
    const view = mount(AboutView, {
      global: { plugins: [createAurigaI18n('zh-CN')] },
    });
    await flushPromises();
    expect(inventory).toHaveBeenCalledTimes(Number(owner));
    expect(view.text().includes('1.2.3')).toBe(owner);
    expect(view.text().includes('上报已过期')).toBe(owner);
    expect(view.text()).not.toContain('hidden');
    view.unmount();
  }
});

it('显示现场版本、源码提交及改动来源', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        version: '0.2.0-site.3',
        upstreamVersion: '0.2.0',
        commit: 'a'.repeat(40),
        branch: 'site/fix',
        dirty: true,
        siteChanges: true,
        snapshotSha256: 'b'.repeat(64),
        builtAt: '2026-11-16T00:00:00Z',
      }),
    }),
  );
  const view = mount(AboutView, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(view.text()).toContain('0.2.0-site.3');
  expect(view.text()).toContain('site/fix');
  expect(view.text()).toContain('含现场改动');
  expect(view.text()).toContain('是');
  view.unmount();
});

it('缺少版本来源时显示明确状态', async () => {
  const script = globalThis.document.createElement('script');
  script.type = 'module';
  script.src = '/assets/index-hash_1.js';
  globalThis.document.head.append(script);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  const view = mount(AboutView, {
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  script.remove();
  expect(view.text()).toContain('index-hash_1.js');
  expect(view.text()).toContain('当前发行尚未记录版本来源');
  view.unmount();
});
