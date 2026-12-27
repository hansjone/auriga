import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import ConsoleBuild from './ConsoleBuild.vue';
const archiveStub = vi.hoisted(() => ({ value: 'a'.repeat(40) + '\n' }));
vi.mock('../admin/archive-revision.txt?raw', () => ({
  get default() {
    return archiveStub.value;
  },
}));
it.each([
  '$Format:%H$',
  '',
  '0'.repeat(40),
  'a'.repeat(39),
  'not-a-source-commit',
])('hides an unconfirmed archive marker %s', (value) => {
  const saved = archiveStub.value;
  archiveStub.value = value;
  try {
    const { view, site } = prepare();
    try {
      expect(view.text()).not.toContain('源码归档提交');
      expect(view.text()).toContain('index-first.js');
      expect(view.text()).toContain('检查页面更新');
      expect(site).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  } finally {
    archiveStub.value = saved;
  }
});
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
const meta = '<meta name="auriga-app" content="admin">';
const root = '<div id="app"></div>';
function shell(src: string) {
  return (
    '<!doctype html><html><head>' +
    meta +
    '<script type="module" crossorigin src="' +
    src +
    '"></script></head><body>' +
    root +
    '</body></html>'
  );
}
function htmlPage(html: string, status = 200) {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
function page(src: string) {
  return htmlPage(shell(src));
}
const samePage = shell('/assets/index-first.js');
const otherPage = shell('/assets/index-other.js');
it.each([
  [
    'same name on the portal',
    samePage.replace(meta, '<title>Auriga DSH · 门户 / Portal</title>'),
    200,
  ],
  [
    'a different app',
    otherPage.replace(meta, '<meta name="auriga-app" content="portal">'),
    200,
  ],
  [
    'an isolated script',
    '<script type="module" src="/assets/index-other.js"></script>',
    200,
  ],
  ['a partial response', samePage, 206],
  ['a response for an accepted task', otherPage, 202],
  ['missing mount point', otherPage.replace(root, ''), 200],
  ['mixed app markers', samePage.replace(meta, meta + meta), 200],
  [
    'ambiguous scripts',
    samePage.replace(
      '</head>',
      '<script type="module" src="/assets/index-more.js"></script></head>',
    ),
    200,
  ],
  ['truncated markup', samePage.slice(0, -9), 200],
] as const)('does not infer an update from %s', async (_, html, status) => {
  const { view, site } = prepare();
  try {
    site.mockResolvedValueOnce(htmlPage(html, status));
    await view.get('button').trigger('click');
    await flushPromises();
    expect(view.get('[role=status]').text()).toContain('暂时无法比对');
    expect(view.find('a').exists()).toBe(false);
  } finally {
    view.unmount();
  }
});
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
