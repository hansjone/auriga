import { afterEach, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import App from '../App.vue';
import {
  bindPageRecovery,
  navigatePage,
  pageLoading,
  page,
  unavailablePage,
  canDismissPageError,
} from './pageRecovery';

const form = {
  render: () => h('input', { 'aria-label': '编辑' }),
};
const target = { render: () => h('p', '目标页') };
const failure = new Error('private browser detail');
function routes(load: () => Promise<typeof target>) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: form },
      { path: '/other', component: target },
      { path: '/lazy', component: page(load) },
    ],
  });
  bindPageRecovery(router);
  return router;
}
afterEach(() => {
  unavailablePage.value = '';
});

it('keeps input when the next page is unavailable and retries the requested address safely', async () => {
  const load = vi
    .fn<() => Promise<typeof target>>()
    .mockRejectedValueOnce(failure)
    .mockResolvedValue(target);
  const router = routes(load);
  await router.push('/');
  const w = mount(App, { global: { plugins: [router, createAurigaI18n()] } });
  try {
    await w.get('input').setValue('正在编辑');
    const path = '/lazy?panel=pools#summary';
    await expect(router.push(path)).rejects.toThrow('Admin page unavailable');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/');
    expect(w.get('input').element.value).toBe('正在编辑');
    const alert = w.get('[role=alert]');
    expect(alert.text()).toContain('当前页面仍然保留');
    expect(canDismissPageError.value).toBe(true);
    expect(alert.text()).not.toContain(failure.message);
    expect(alert.get('a').attributes()).toMatchObject({
      href: path,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    await alert.get('button').trigger('click');
    expect(w.find('[role=alert]').exists()).toBe(false);
    await router.push(path);
    await nextTick();
    expect(w.text()).toContain('目标页');
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    w.unmount();
  }
});

it('clears an earlier failure on successful navigation and ignores unrelated errors', async () => {
  const router = routes(async () => {
    throw failure;
  });
  await router.push('/');
  await expect(router.push('/lazy')).rejects.toThrow('Admin page unavailable');
  expect(unavailablePage.value).toBe('/lazy');
  await router.push('/other');
  expect(unavailablePage.value).toBe('');
  router.beforeEach(() => {
    throw failure;
  });
  await expect(router.push('/')).rejects.toBe(failure);
  expect(unavailablePage.value).toBe('');
});

it('ignores a stale import failure after navigating elsewhere', async () => {
  let reject!: (cause: Error) => void;
  let started!: () => void;
  const ready = new Promise<void>((r) => {
    started = r;
  });
  const router = routes(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
        started();
      }),
  );
  await router.push('/');
  const attempt = router.push('/lazy');
  await ready;
  await router.push('/other');
  reject(failure);
  await expect(attempt).rejects.toThrow('Admin page unavailable');
  expect(unavailablePage.value).toBe('');
});

it('cancels a pending hint and stale error if the user selects the current page again', async () => {
  vi.useFakeTimers();
  try {
    let reject!: (error: Error) => void;
    let started!: () => void;
    const ready = new Promise<void>((r) => {
      started = r;
    });
    const router = routes(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
          started();
        }),
    );
    await router.push('/');
    const attempt = router.push('/lazy');
    await ready;
    vi.advanceTimersByTime(400);
    expect(pageLoading.value).toBe(true);
    await router.push('/');
    const stopped = !pageLoading.value;
    reject(failure);
    await expect(attempt).rejects.toThrow('Admin page unavailable');
    expect(stopped).toBe(true);
    expect(unavailablePage.value).toBe('');
    await router.push('/other');
    expect(router.currentRoute.value.path).toBe('/other');
  } finally {
    vi.useRealTimers();
  }
});

it('handles failed page imports from programmatic navigation but propagates other errors', async () => {
  const router = routes(async () => {
    throw failure;
  });
  await router.push('/');
  await expect(navigatePage(router.replace('/lazy'))).resolves.toBeUndefined();
  expect(unavailablePage.value).toBe('/lazy');
  expect(router.currentRoute.value.path).toBe('/');
  await router.push('/other');
  router.beforeEach(() => {
    throw failure;
  });
  await expect(navigatePage(router.push('/'))).rejects.toBe(failure);
  expect(unavailablePage.value).toBe('');
});

it('leaves a recovery link on an unavailable initial page', async () => {
  const router = routes(async () => {
    throw failure;
  });
  await expect(router.push('/lazy?panel=pools')).rejects.toThrow(
    'Admin page unavailable',
  );
  expect(unavailablePage.value).toBe('/lazy?panel=pools');
  expect(canDismissPageError.value).toBe(false);
});

it('only announces slow page loads and clears the indicator after completion', async () => {
  vi.useFakeTimers();
  try {
    let release!: (value: typeof target) => void;
    let start!: () => void;
    const loading = new Promise<void>((resolve) => {
      start = resolve;
    });
    const router = routes(
      () =>
        new Promise((resolve) => {
          release = resolve;
          start();
        }),
    );
    await router.push('/');
    const pending = router.push('/lazy');
    await loading;
    vi.advanceTimersByTime(300);
    expect(pageLoading.value).toBe(false);
    vi.advanceTimersByTime(100);
    expect(pageLoading.value).toBe(true);
    release(target);
    await pending;
    expect(pageLoading.value).toBe(false);
    vi.runAllTimers();
    expect(pageLoading.value).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('does not offer an external destination on a malformed recovery link', async () => {
  const router = routes(async () => {
    throw failure;
  });
  await router.push('/');
  const resolve = router.resolve.bind(router);
  const normal = resolve('/lazy');
  const stub = vi
    .spyOn(router, 'resolve')
    .mockReturnValue({ ...normal, href: '//other.invalid/lazy' });
  try {
    await expect(router.push('/lazy')).rejects.toThrow(
      'Admin page unavailable',
    );
    expect(unavailablePage.value).toBe('/overview');
  } finally {
    stub.mockRestore();
  }
});

it('loads every deferred view through the production routes with no permanent placeholder', async () => {
  const { router: source } = await import('../router');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: source.options.routes,
  });
  const deferred = router
    .getRoutes()
    .filter((r) => typeof r.components?.default === 'function');
  const paths = deferred.map((r) => r.path);
  expect(paths).toEqual(
    expect.arrayContaining([
      '/runtime/agents',
      '/runtime/devices',
      '/models/manage',
      '/models/usage',
      '/about',
      '/members',
    ]),
  );
  expect(paths).not.toContain('/login');
  expect(paths).not.toContain('/overview');
  for (const record of deferred) {
    const path = record.path
      .replace(':kind(plugins|skills)', 'plugins')
      .replace('/:phase(review|published|distribution)?', '')
      .replace(/:\w+/g, 'view-test');
    await router.push(path);
    expect(router.currentRoute.value.matched.at(-1)?.path).toBe(record.path);
    expect(
      typeof router.currentRoute.value.matched.at(-1)?.components?.default,
    ).toBe('object');
  }
}, 30000);
