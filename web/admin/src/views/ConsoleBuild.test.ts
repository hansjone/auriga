import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import ConsoleBuild from './ConsoleBuild.vue';
vi.mock('../admin/archive-revision.txt?raw', () => ({
  default: 'a'.repeat(40) + '\n',
}));
function prepare(locale: 'en' | 'zh-CN' = 'zh-CN') {
  const script = globalThis.document.createElement('script');
  script.type = 'module';
  script.src = '/assets/index-first.js';
  globalThis.document.head.append(script);
  const site = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', site);
  const view = mount(ConsoleBuild, {
    global: { plugins: [createAurigaI18n(locale)] },
  });
  script.remove();
  return { view, site };
}
function page(src: string) {
  return new Response(
    '<script type="module" crossorigin src="' + src + '"></script>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('shows the archive and only requests a new comparison on demand', async () => {
  const { view, site } = prepare();
  try {
    expect(view.text()).toContain('a'.repeat(40));
    expect(site).not.toHaveBeenCalled();
    site.mockResolvedValueOnce(page('/assets/index-first.js'));
    await view.get('button').trigger('click');
    await flushPromises();
    expect(site).toHaveBeenCalledWith(
      '/',
      expect.objectContaining({
        cache: 'no-store',
        redirect: 'error',
        mode: 'same-origin',
      }),
    );
    expect(view.get('[role=status]').text()).toContain('相同');
    expect(view.find('a').exists()).toBe(false);
    site.mockResolvedValueOnce(page('/assets/index-second.js'));
    await view.get('button').trigger('click');
    await flushPromises();
    expect(view.get('[role=status]').text()).toContain('入口文件已变更');
    expect(view.get('a').attributes()).toMatchObject({
      href: '/about',
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    site.mockRejectedValueOnce(new Error('internal marker'));
    await view.get('button').trigger('click');
    await flushPromises();
    expect(view.get('[role=status]').text()).toContain('暂时无法比对');
    expect(view.text()).not.toContain('internal marker');
    expect(view.find('a').exists()).toBe(false);
  } finally {
    view.unmount();
  }
});
it('reports unrecognised pages, non-HTML and errors without offering an external link', async () => {
  const { view, site } = prepare('en');
  try {
    for (const r of [
      page('https://other.invalid/assets/index-third.js'),
      new Response('No site', { status: 404 }),
      new Response('invalid'),
      new Response(
        '<script type="module" src="/assets/index-first.js"></script>'.repeat(
          2,
        ),
        { headers: { 'content-type': 'text/html' } },
      ),
    ]) {
      site.mockResolvedValueOnce(r);
      await view.get('button').trigger('click');
      await flushPromises();
      expect(view.get('[role=status]').text()).toContain('Could not compare');
      expect(view.find('a').exists()).toBe(false);
    }
  } finally {
    view.unmount();
  }
});
it('prevents duplicate checks and cancels a check when leaving the page', async () => {
  const { view, site } = prepare();
  site.mockImplementationOnce(() => new Promise(() => {}));
  const button = view.get('button');
  await button.trigger('click');
  await button.trigger('click');
  expect(site).toHaveBeenCalledTimes(1);
  const signal = site.mock.calls[0]?.[1]?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
});

it('allows another check on timeout and ignores a late answer', async () => {
  vi.useFakeTimers();
  const { view, site } = prepare();
  try {
    let finish!: (x: Response) => void;
    site.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await view.get('button').trigger('click');
    await vi.advanceTimersByTimeAsync(12000);
    expect(site.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(view.get('[role=status]').text()).toContain('暂时无法比对');
    site.mockResolvedValueOnce(page('/assets/index-first.js'));
    await view.get('button').trigger('click');
    await flushPromises();
    expect(view.get('[role=status]').text()).toContain('相同');
    finish(page('/assets/index-obsolete.js'));
    await flushPromises();
    expect(view.get('[role=status]').text()).toContain('相同');
  } finally {
    view.unmount();
  }
});
