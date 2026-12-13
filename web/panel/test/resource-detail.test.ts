import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mountPanel, type NativeWrapper } from './native-host';
import type { PanelContext } from '../src/resources';
import { AurigaTeamPanel } from '../src';

const id = (n: number) =>
  `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const wrappers: NativeWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  AurigaTeamPanel.clearCatalog({ ownerId: id(3) });
});

const json = (body: unknown, status = 200) => Response.json(body, { status });

async function click(w: NativeWrapper, label: string) {
  const b = w
    .findAll('button')
    .find(
      (button) =>
        button.text().includes(label) ||
        (button.element as HTMLButtonElement).getAttribute('aria-label') ===
          label,
    );
  expect(b, label).toBeDefined();
  await b!.trigger('click');
  await flushPromises();
}

it('opens a shared plugin/skill detail page with market chrome and compact versions', async () => {
  const pack = {
    id: id(2),
    tenantId: id(1),
    ownerId: id(3),
    name: 'detail-sample',
    kind: 'plugin' as const,
    enabled: true,
    defaultVersionId: id(4),
    revision: 1,
    market: {
      authorId: id(9),
      authorName: 'Alice',
      authorDepartment: '集团 / 研发中心 / 平台组',
      publishedAt: '2026-09-01T08:00:00Z',
      version: '1.2.0',
      dshVersionRange: '^0.2.1-rc.3',
      displayName: { en: 'Detail Sample', 'zh-CN': '详情示例' },
      description: {
        en: 'Shared plugin summary',
        'zh-CN': '共享插件简介',
      },
      tags: ['ops', 'network'],
      installationCount: 12,
      downloadCount: 20,
      starCount: 4,
      starred: false,
    },
  };
  const usage =
    '1. Open <example>\r\n2. Export the selection\n\n  example --format=text\n3.14';
  const version = {
    id: id(4),
    packageId: pack.id,
    kind: 'plugin' as const,
    version: '1.2.0',
    state: 'published',
    createdAt: '2026-09-01T08:00:00Z',
    changeNotes: 'Adds export helpers',
    digest: 'sha256:' + 'a'.repeat(64),
    manifest: {
      kind: 'plugin',
      name: pack.name,
      version: '1.2.0',
      description: {
        en: 'Shared plugin summary',
        'zh-CN': '共享插件简介',
      },
      author: { displayName: 'Alice' },
      usage: { en: usage },
      license: 'MIT',
      permissions: {
        tools: ['export'],
        outboundHosts: [],
        dataAccess: [],
      },
      plugin: {
        packageName: '@example/detail-sample',
        dshVersionRange: '^0.2.1-rc.3',
      },
    },
  };
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/installations')
      return json({
        items: [],
        sharedAvailable: true,
        identity: { ownerId: id(3), tenantId: id(1) },
      });
    if (path.includes('/versions?')) return json({ items: [version] });
    if (path.endsWith('/versions/' + version.id)) return json(version);
    if (path.includes('catalog/packages')) {
      if (path.includes('kind=skill'))
        return json(
          path.includes('page=') ? { items: [], total: 0 } : { items: [] },
        );
      return json(
        path.includes('page=')
          ? { items: [pack], total: 1 }
          : { items: [pack] },
      );
    }
    return json({ items: [] });
  });
  const w = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: fetch as NonNullable<PanelContext['fetch']>,
    catalogSession: { ownerId: id(3), generation: 'generation-1' },
  });
  wrappers.push(w);
  await flushPromises();
  expect(w.text()).toContain('Detail Sample');

  const card = w.find('.resource-card');
  expect(card.exists()).toBe(true);
  w.get('.cards').element.scrollTop = 180;
  expect(card.text()).not.toContain(pack.market.authorName);
  expect(card.text()).not.toContain('研发中心');
  const icon = w.get('.resource-card .resource-icon').element.innerHTML;
  expect(w.get('.resource-card .resource-stat[title="Downloads"]').text()).toBe(
    '20',
  );
  await card.trigger('click');
  await flushPromises();

  expect(w.find('.resource-detail').exists()).toBe(true);
  expect(w.text()).toContain('Detail Sample');
  expect(w.text()).toContain('Shared plugin summary');
  expect(w.get('.resource-detail-icon').element.innerHTML).toBe(icon);
  expect(w.findAll('.resource-detail-hero .resource-star')).toHaveLength(1);
  expect(
    w.get('.resource-detail-hero .resource-stat[title="Downloads"]').text(),
  ).toBe('20');
  expect(w.get('.resource-detail-version').text()).toBe('1.2.0');
  expect(w.get('.resource-usage-text').text()).toBe(usage);
  expect(w.findAll('.resource-usage-text > div')).toHaveLength(2);
  expect(w.find('.resource-usage-text example').exists()).toBe(false);
  expect(w.get('.resource-origin').text()).toContain(pack.market.authorId);
  expect(w.get('.resource-detail-info').text()).not.toContain(
    pack.market.authorId,
  );
  expect(w.text()).toContain('Marketplace');
  expect(w.text()).not.toContain('Back to list');
  expect(w.text()).not.toContain('返回列表');
  expect(w.find('.resource-detail-tab[aria-selected="true"]').text()).toBe(
    'Overview',
  );
  expect(w.get('.resource-detail-info').text()).toContain(
    pack.market.authorName,
  );
  expect(w.get('.resource-department-label').text()).toBe('集团 / 研发中心');
  expect(
    w.find('.resource-department-label').element?.getAttribute('title'),
  ).toBe('集团 / 研发中心 / 平台组');
  expect(w.text()).toContain('ops');
  expect(w.text()).toContain('Install');

  await click(w, 'Versions');
  expect(w.find('.resource-version-list').exists()).toBe(true);
  expect(w.text()).toContain('1.2.0');
  expect(w.text()).toContain('Latest');
  expect(w.find('.resource-detail-actions').exists()).toBe(false);
  expect(
    w.findAll('.resource-version-list button').map((b) => b.text()),
  ).toEqual(['Details']);

  await click(w, 'Details');
  expect(
    w.get('.resource-version-toggle').element.getAttribute('aria-expanded'),
  ).toBe('true');
  expect(w.text()).toContain('Adds export helpers');
  expect(w.text()).toContain('@example/detail-sample');

  await click(w, 'Marketplace');
  expect(w.find('.resource-detail').exists()).toBe(false);
  expect(w.get('.cards').element.scrollTop).toBe(180);
  expect(w.element.shadowRoot?.activeElement).toBe(
    w.get('.resource-card').element,
  );
});
