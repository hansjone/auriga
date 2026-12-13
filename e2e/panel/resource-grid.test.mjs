import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const bundle = fileURLToPath(
  new URL('../../web/panel/dist/auriga-team-panel.js', import.meta.url),
);
const origin = 'http://auriga-panel.test';
const widths = [185, 300, 600, 900, 1200, 1320, 1600, 1920, 2560, 3200, 4000];
const zooms = [0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const longName = 'AurigaResource' + 'LongNameWithoutSpaces'.repeat(4);
const longVersion = '12.34.56-preview.' + 'longbuild'.repeat(6);
const author = '欧阳测试作者 00001234';
const department = '技术研发中心 / 平台基础设施 / 资源分发与客户端应用支持团队';
const tags = [
  '端侧工具',
  'DesktopAutomation',
  '自动化任务与监控',
  'PortableResourceDiagnostics',
  '治理反馈',
];

const html =
  '<!doctype html><meta charset="utf-8"><style>' +
  'html,body{margin:0;height:100%;font:14px system-ui}' +
  'body{display:flex;background:Canvas;color:CanvasText}' +
  '#sidebar{flex:0 0 var(--sidebar,64px);background:ButtonFace}' +
  '#content{display:flex;flex:1;min-width:0}' +
  '</style><aside id="sidebar"></aside><main id="content"></main>';

async function openPanel(page, count, tab = 'market', privateSkill = false) {
  await page.goto(origin + '/');
  await page.evaluate(
    async ({
      count,
      tab,
      privateSkill,
      longName,
      longVersion,
      tags,
      author,
      department,
    }) => {
      const { registerPanel } = await import('/panel.js');
      registerPanel();
      const id = (n) =>
        '01900000-0000-7000-8000-' + String(n).padStart(12, '0');
      const identity = { ownerId: id(1), tenantId: id(2) };
      const packs = Array.from({ length: count }, (_, i) => ({
        id: id(100 + i),
        tenantId: identity.tenantId,
        ownerId: identity.ownerId,
        name: i === 0 ? longName : 'Resource ' + String(i + 1).padStart(3, '0'),
        kind: 'plugin',
        enabled: true,
        defaultVersionId: id(300 + i),
        revision: 1,
        market: {
          version:
            i === 0
              ? longVersion
              : privateSkill && i === 2
                ? '1.0.0-beta.10'
                : '1.2.3',
          authorName: i === 0 ? author : 'Auriga',
          authorDepartment: i === 0 ? department : 'Resource team',
          description: 'Catalog information for this resource. '.repeat(
            i === 0 ? 12 : 2,
          ),
          tags: i === 0 ? tags : i === 99 ? ['Last page only'] : ['Tools'],
          starCount: i,
          starred: false,
          installationCount: 0,
        },
      }));
      const localResources =
        tab === 'mine' && count === 100
          ? [
              {
                id: 'plugin:aurigaz-local-plugin',
                name: 'aurigaz-local-plugin',
                kind: 'plugin',
                state: 'installed',
                version: '1.2.3',
              },
            ]
          : [];
      const inventory = {
        localResources,
        localInventory: { plugins: 'available', skills: 'available' },
      };
      const installed =
        localResources.length > 0
          ? packs.filter((_, index) => index !== 1)
          : packs;
      if (privateSkill)
        localResources.push({
          id: 'skill:local-example',
          kind: 'skill',
          provider: 'private',
          name: 'local-example',
          state: 'installed',
          enabled: true,
          version: '1.2.3',
        });
      const allTags = [...tags, 'Tools', 'Last page only'];
      const digest = 'sha256:' + 'a'.repeat(64);
      const requests = [];
      window.catalogRequests = requests;
      const panel = document.createElement('auriga-team-panel');
      panel.setAttribute('tabs', 'host');
      panel.context = {
        mode: 'connect',
        protocol: 1,
        catalogSession: { ownerId: identity.ownerId },
        locale: 'en',
        theme: 'light',
        nativePluginManager: {
          inspect: async () => null,
          setBundleEnabled: async () => ({}),
          setPluginEnabled: async () => ({}),
          removeBundle: async () => ({}),
        },
        fetch: async (path) => {
          if (path === 'catalog/local-inventory')
            return Response.json(inventory);
          if (path === 'catalog/installations') {
            return Response.json({
              identity,
              ...inventory,
              sharedAvailable: true,
              items: installed.map((pack, i) => ({
                clientId: id(500 + i),
                installationRevision: 1,
                selectionRevision: 1,
                generation: 1,
                state: 'applied',
                reportSource: 'member',
                resource: {
                  identity: {
                    tenantId: identity.tenantId,
                    packageId: pack.id,
                    versionId: pack.defaultVersionId,
                    kind: 'plugin',
                    version: pack.market.version,
                    manifestDigest: digest,
                  },
                  envelope: { statement: { name: pack.name } },
                  enabled: true,
                  desiredState: 'ENABLED',
                  installationMode: 'optional',
                },
              })),
            });
          }
          if (path.startsWith('catalog/packages?')) {
            const query = new URLSearchParams(path.split('?')[1]);
            requests.push(Object.fromEntries(query));
            let items = packs.filter(
              (pack) =>
                (!query.has('kind') || query.get('kind') === pack.kind) &&
                (!query.has('tag') ||
                  pack.market.tags.includes(query.get('tag'))) &&
                (!query.has('search') ||
                  pack.name
                    .toLowerCase()
                    .includes(query.get('search').toLowerCase())),
            );
            if (query.get('sort') === 'starCount') items = items.toReversed();
            const limit = Number(query.get('limit'));
            const start = (Number(query.get('page')) - 1) * limit;
            return Response.json({
              items: items.slice(start, start + limit),
              total: items.length,
              tagOptions: { en: allTags, 'zh-CN': allTags },
            });
          }
          const pack = packs.find(
            (pack) =>
              path.endsWith('/versions/' + pack.defaultVersionId) ||
              path.startsWith('catalog/packages/' + pack.id + '/versions?'),
          );
          if (pack) {
            const version = {
              id: pack.defaultVersionId,
              packageId: pack.id,
              kind: 'plugin',
              version: pack.market.version,
              digest,
              state: 'published',
              authorDepartment: pack.market.authorDepartment,
              manifest: {
                kind: 'plugin',
                name: pack.name,
                version: pack.market.version,
                description: pack.market.description,
                usage: {
                  en:
                    '1. Open the panel\n2. Run the following command\n\n  example --input=' +
                    'x'.repeat(120),
                },
                author: { displayName: pack.market.authorName },
                plugin: {
                  packageName: '@fixture/plugin',
                  tags: pack.market.tags,
                },
              },
            };
            return Response.json(
              path.includes('/versions?') ? { items: [version] } : version,
            );
          }
          throw new Error('Unexpected fixture request ' + path);
        },
      };
      document.querySelector('#content').append(panel);
      panel.showTab(tab);
    },
    {
      count,
      tab,
      privateSkill,
      longName,
      longVersion,
      tags,
      author,
      department,
    },
  );
  await waitForCards(page, tab === 'mine' ? count : Math.min(48, count));
  if (tab === 'mine')
    await page
      .getByRole('button', { name: tags[0], exact: true })
      .first()
      .waitFor();
}

async function waitForCards(page, count) {
  await page.waitForFunction((count) => {
    const root = document.querySelector('auriga-team-panel').shadowRoot;
    return root.querySelectorAll('.resource-card').length === count;
  }, count);
}

// Brute-force every feasible column count as an independent oracle.
function expectedTracks(width) {
  let columns = 1;
  let error = Infinity;
  let track = width;
  for (let n = 1; n === 1 || n * 260 + (n - 1) * 12 <= width; n++) {
    const candidate = (width - (n - 1) * 12) / n;
    const distance = Math.abs(candidate - 300);
    if (distance > error) continue;
    columns = n;
    track = candidate;
    error = distance;
  }
  return { columns, track: Math.min(360, track) };
}

async function fitGrid(page, width) {
  await page.evaluate((width) => {
    const grid = document
      .querySelector('auriga-team-panel')
      .shadowRoot.querySelector('.cards');
    const css = getComputedStyle(grid);
    const available =
      grid.clientWidth -
      parseFloat(css.paddingLeft) -
      parseFloat(css.paddingRight);
    const content = document.querySelector('#content');
    const contentWidth = content.getBoundingClientRect().width;
    content.style.flex = 'none';
    content.style.width = contentWidth + width - available + 'px';
  }, width);
}

async function measure(page) {
  return page.locator('.cards').evaluate(async (grid) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const css = getComputedStyle(grid);
    const rect = grid.getBoundingClientRect();
    const box = (el) => {
      const { top, right, bottom, left, width, height } =
        el.getBoundingClientRect();
      return { top, right, bottom, left, width, height };
    };
    const cards = [...grid.querySelectorAll('.resource-card')].map((card) => {
      const actions = card.querySelector('.resource-card-actions');
      const actionsBottom = actions?.getBoundingClientRect().bottom;
      const footer = actions?.closest('.resource-card-footer');
      const hidden = [...card.querySelectorAll('.resource-tag[hidden]')];
      const marker = card.querySelector('.resource-tag-overflow:not([hidden])');
      if (hidden.length || marker) {
        const count = '+' + hidden.length;
        const title = [count, ...hidden.map((tag) => tag.textContent)].join(
          ' · ',
        );
        if (
          !hidden.length ||
          hidden.some((tag) => getComputedStyle(tag).display !== 'none') ||
          !marker?.getClientRects().length ||
          marker.textContent !== count ||
          marker.title !== title
        )
          throw new Error('Incorrect tag overflow: ' + title);
      }
      const contents = [
        ...card.querySelectorAll(
          'h3, .resource-card-version, .resource-tag:not([hidden]), .resource-tag-overflow:not([hidden]), .resource-card-actions button',
        ),
      ];
      return {
        ...box(card),
        actionsBottom,
        actionsBottomGap:
          footer && actionsBottom !== undefined
            ? footer.getBoundingClientRect().bottom - actionsBottom
            : undefined,
        overflow: card.scrollWidth > card.clientWidth + 1,
        contents: contents.map((el) => ({
          ...box(el),
          overflow:
            el.scrollWidth > el.clientWidth + 1 ||
            el.scrollHeight > el.clientHeight + 1,
        })),
      };
    });
    const padding = parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
    return {
      width: grid.clientWidth - padding,
      left: rect.left + parseFloat(css.paddingLeft),
      tracks: css.gridTemplateColumns.split(' ').map(parseFloat),
      gap: parseFloat(css.columnGap),
      overflow: [
        grid,
        grid.parentElement,
        grid.closest('.resources'),
        document.documentElement,
      ].some((el) => el.scrollWidth > el.clientWidth + 1),
      cards,
    };
  });
}

function verify(layout, label) {
  const { columns, track } = expectedTracks(layout.width);
  const near = (actual, expected, detail) =>
    assert.ok(
      Math.abs(actual - expected) < 0.75,
      label + ' ' + detail + ': ' + actual + ' vs ' + expected,
    );
  assert.equal(layout.tracks.length, columns, label + ' column count');
  assert.equal(layout.gap, 12);
  assert.ok(!layout.overflow, label + ' page overflow');
  for (const width of layout.tracks) near(width, track, 'track width');
  for (const [index, card] of layout.cards.entries()) {
    const row = layout.cards[index - (index % columns)];
    near(card.width, track, 'card width');
    near(
      card.left,
      layout.left + (index % columns) * (track + 12),
      'card start',
    );
    near(card.top, row.top, 'row top');
    near(card.height, row.height, 'equal row height');
    if (card.actionsBottom !== undefined && row.actionsBottom !== undefined)
      near(card.actionsBottom, row.actionsBottom, 'action baseline');
    if (card.actionsBottomGap !== undefined)
      near(card.actionsBottomGap, 0, 'actions at footer bottom');
    if (index >= columns && index % columns === 0)
      near(card.top - layout.cards[index - columns].bottom, 12, 'row gap');
    assert.ok(!card.overflow, label + ' card overflow');
    for (const child of card.contents)
      assert.ok(
        !child.overflow &&
          child.left >= card.left - 0.5 &&
          child.right <= card.right + 0.5 &&
          child.bottom <= card.bottom + 0.5,
        label + ' clipped card content ' + JSON.stringify({ card, child }),
      );
  }
  return columns;
}

async function scanWidths(page) {
  await fitGrid(page, 299);
  return page.locator('.cards').evaluate(
    async (grid) => {
      const content = document.querySelector('#content');
      const shellOffset = content.getBoundingClientRect().width - 299;
      let onResize;
      const observer = new ResizeObserver(([entry]) =>
        onResize?.(entry.contentRect.width),
      );
      observer.observe(grid);
      const results = [];
      try {
        for (let width = 300; width <= 4000; width++) {
          const available = await new Promise((resolve) => {
            onResize = resolve;
            content.style.width = width + shellOffset + 'px';
          });
          const css = getComputedStyle(grid);
          results.push([
            available,
            css.gridTemplateColumns.split(' ').map(parseFloat),
            grid.scrollWidth - grid.clientWidth,
            grid.firstElementChild.getBoundingClientRect().width,
          ]);
        }
      } finally {
        observer.disconnect();
      }
      return results;
    },
    undefined,
    { timeout: 120_000 },
  );
}

test(
  'built DSH panel adapts both resource grids to the container, paging and native zoom',
  { timeout: 240_000 },
  async () => {
    const browser = await chromium.launchPersistentContext('', {
      channel: process.env.AURIGA_GRID_BROWSER || 'chromium',
      viewport: null,
      ignoreDefaultArgs: ['--hide-scrollbars'],
      args: ['--window-size=4200,1200', '--disable-gpu'],
    });
    try {
      await browser.route(origin + '/', (route) =>
        route.fulfill({ contentType: 'text/html', body: html }),
      );
      await browser.route(origin + '/panel.js', (route) =>
        route.fulfill({ contentType: 'application/javascript', path: bundle }),
      );
      const page = browser.pages()[0];
      const settings = await browser.newPage();
      await settings.goto('chrome://settings/appearance', {
        waitUntil: 'domcontentloaded',
      });
      await page.bringToFront();
      const setZoom = (factor) =>
        settings.evaluate(
          (factor) => chrome.settingsPrivate.setDefaultZoom(factor),
          factor,
        );
      const dpr = () => page.evaluate(() => devicePixelRatio);
      const requests = () => page.evaluate(() => window.catalogRequests);
      const widthsWithLimits = new Set(widths);
      const failures = [];
      page.on('pageerror', (error) => failures.push(error.message));
      const results = [];

      await openPanel(page, 1);
      await measure(page);
      const tagGap = await page
        .locator('.resource-card')
        .first()
        .evaluate((card) => {
          const tags = card
            .querySelector('.resource-tags')
            .getBoundingClientRect();
          const footer = card
            .querySelector('.resource-card-footer')
            .getBoundingClientRect();
          return footer.top - tags.bottom;
        });
      assert.ok(Math.abs(tagGap - 8) < 0.75, 'tag to divider gap: ' + tagGap);
      const sweep = await scanWidths(page);
      let last;
      for (const [
        index,
        [width, tracks, overflow, cardWidth],
      ] of sweep.entries()) {
        assert.equal(width, 300 + index);
        verify(
          { width, tracks, gap: 12, overflow: overflow > 1, cards: [] },
          'sweep ' + width,
        );
        assert.ok(
          Math.abs(cardWidth - expectedTracks(width).track) < 0.75,
          'actual width at ' + width,
        );
        if (last !== tracks.length) {
          for (const delta of [-1, 0, 1]) widthsWithLimits.add(width + delta);
          last = tracks.length;
        }
      }
      assert.equal(sweep.length, 3701);

      for (const tab of ['market', 'mine']) {
        await openPanel(page, 100, tab);
        if (tab === 'market') {
          await page.getByRole('button', { name: 'Next page' }).click();
          await page.getByText('Resource 049', { exact: true }).waitFor();
          await page.getByRole('button', { name: 'Next page' }).click();
          await waitForCards(page, 4);
          await page
            .getByRole('combobox', { name: 'Page size' })
            .selectOption('100');
          await waitForCards(page, 100);
        } else {
          const local = page.locator('.resource-card').filter({
            has: page.getByRole('heading', {
              name: 'aurigaz-local-plugin',
              exact: true,
            }),
          });
          await local
            .getByRole('button', { name: 'Disable', exact: true })
            .waitFor();
          assert.equal(await local.locator('.resource-attribution').count(), 0);
        }
        const before = await requests();
        for (const width of [...widthsWithLimits].sort((a, b) => a - b)) {
          await fitGrid(page, width);
          const layout = await measure(page);
          assert.equal(layout.width, width);
          verify(layout, tab + ' ' + width);
        }
        const card = page.locator('.resource-card').first();
        assert.equal(await card.locator('h3').textContent(), longName);
        assert.equal(
          await card.locator('.resource-card-version').textContent(),
          longVersion,
        );
        const text = await card.textContent();
        assert.ok(!text.includes(author));
        assert.ok(!text.includes('技术研发中心'));
        assert.equal(await card.locator('.resource-tag').count(), 5);
        assert.equal(
          await card
            .locator('.resource-tag')
            .first()
            .evaluate((el) => getComputedStyle(el).fontSize),
          '11px',
        );
        assert.equal(
          await card
            .locator('.resource-description')
            .evaluate((el) => getComputedStyle(el).webkitLineClamp),
          '3',
        );

        await page
          .locator('#content')
          .evaluate((content) => content.removeAttribute('style'));
        const baseDpr = await dpr();
        let previous = Infinity;
        for (const factor of zooms) {
          await setZoom(factor);
          await page.waitForFunction(
            ({ factor, baseDpr }) =>
              Math.abs(devicePixelRatio / baseDpr - factor) < 0.002,
            { factor, baseDpr },
          );
          const layout = await measure(page);
          const columns = verify(layout, tab + ' native zoom ' + factor);
          assert.ok(columns <= previous);
          previous = columns;
          results.push({ tab, zoom: factor, width: layout.width, columns });
        }
        assert.ok(
          results.find((result) => result.tab === tab).columns > previous,
        );
        await setZoom(1);
        await page.waitForFunction(
          (baseDpr) => Math.abs(devicePixelRatio - baseDpr) < 0.002,
          baseDpr,
        );
        await page.locator('.cards').evaluate((grid) => {
          grid.scrollTop = 0;
        });
        const chrome = page.locator(
          tab === 'market' ? '.market-chrome' : '.market-search-input',
        );
        const top = (await chrome.boundingBox()).y;
        await page.locator('.cards').evaluate((grid) => {
          grid.scrollTop = 600;
        });
        assert.ok(
          await page.locator('.cards').evaluate((grid) => grid.scrollTop > 0),
        );
        assert.equal(
          (await chrome.boundingBox()).y,
          top,
          'search and filters stay above the scroll pane',
        );
        assert.deepEqual(
          await requests(),
          before,
          'resizing and zoom must not reload the catalog',
        );

        for (const [windowWidth, height] of [
          [1366, 768],
          [1920, 1080],
          [2560, 1440],
          [3840, 2160],
          [3440, 1440],
        ]) {
          await page.setViewportSize({ width: windowWidth, height });
          for (const sidebar of [64, 272]) {
            await page.evaluate(
              (sidebar) =>
                document.body.style.setProperty('--sidebar', sidebar + 'px'),
              sidebar,
            );
            verify(
              await measure(page),
              tab + ' window ' + windowWidth + ' sidebar ' + sidebar,
            );
          }
        }
        // Let native Chrome zoom affect the next tab's real viewport as well.
        await page.setViewportSize({ width: 4200, height: 1200 });
        await (
          await browser.newCDPSession(page)
        ).send('Emulation.clearDeviceMetricsOverride');
        for (const count of [1, 3, 10, 12, 30]) {
          await openPanel(page, count, tab);
          await fitGrid(page, 3200);
          const layout = await measure(page);
          assert.equal(layout.cards.length, count);
          verify(layout, tab + ' sparse/partial rows ' + count);
          assert.equal(layout.tracks.length, 10);
        }
      }

      await openPanel(page, 100);
      await page.getByRole('searchbox').fill('Resource 100');
      await page.getByText('Resource 100', { exact: true }).waitFor();
      await waitForCards(page, 1);
      await page.getByRole('searchbox').fill('');
      await waitForCards(page, 48);
      await page.locator('[data-menu="tag"] button').first().click();
      await page.getByRole('option', { name: 'Last page only' }).click();
      await waitForCards(page, 1);
      assert.equal(
        await page.locator('.resource-card h3').textContent(),
        'Resource 100',
      );
      await page
        .getByRole('button', { name: 'Clear tag filter Last page only' })
        .click();
      await waitForCards(page, 48);
      await page.getByRole('button', { name: 'Sort', exact: true }).click();
      await page.getByRole('option', { name: 'Most liked' }).click();
      await page
        .locator('.resource-card h3')
        .first()
        .filter({ hasText: 'Resource 100' })
        .waitFor();
      assert.ok(
        (await requests()).some(
          ({ sort, page }) => sort === 'starCount' && page === '1',
        ),
      );
      await page.getByRole('button', { name: 'Sort', exact: true }).click();
      await page.getByRole('option', { name: 'Popular', exact: true }).click();
      await page
        .locator('.resource-card h3')
        .first()
        .filter({ hasText: longName })
        .waitFor();
      for (const [theme, background, surface, text] of [
        ['light', '#eef2f5', 'rgb(255, 255, 255)', '#162235'],
        ['dark', '#191e29', 'rgb(37, 45, 60)', '#ebedf7'],
        ['custom', '#15382c', 'rgb(31, 73, 59)', '#e4f7ec'],
      ]) {
        await page.evaluate(
          ({ theme, background, surface, text }) => {
            const panel = document.querySelector('auriga-team-panel');
            panel.style.colorScheme = theme === 'light' ? 'light' : 'dark';
            panel.style.setProperty('--dsw-alias-bg-layer-1', background);
            panel.style.setProperty('--dsw-menu-surface-fill', surface);
            panel.style.setProperty('--dsw-alias-label-primary', text);
            panel.context = { ...panel.context, theme };
          },
          { theme, background, surface, text },
        );
        await fitGrid(page, 3200);
        const card = page.locator('.resource-card').first();
        await card.evaluate((card) =>
          Promise.all(
            card.getAnimations().map((animation) => animation.finished),
          ),
        );
        assert.equal(
          await card.evaluate((card) => getComputedStyle(card).backgroundColor),
          surface,
        );
        verify(await measure(page), theme);
        const artifactDir = process.env.AURIGA_GRID_ARTIFACT_DIR;
        if (artifactDir) {
          await mkdir(artifactDir, { recursive: true });
          await page.locator('auriga-team-panel').screenshot({
            path: join(artifactDir, theme + '.png'),
            animations: 'disabled',
          });
        }
      }
      assert.deepEqual(failures, []);
      console.log(
        '3701 continuous widths; transitions exercised on both pages; native zoom:',
        results,
      );
    } finally {
      await browser.close();
    }
  },
);

test('narrow resource panels keep menus readable and private skill actions reachable', async () => {
  const browser = await chromium.launch({
    channel: process.env.AURIGA_GRID_BROWSER || 'chromium',
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1060, height: 780 },
    });
    await page.route(origin + '/', (route) =>
      route.fulfill({ contentType: 'text/html', body: html }),
    );
    await page.route(origin + '/panel.js', (route) =>
      route.fulfill({ contentType: 'application/javascript', path: bundle }),
    );
    await page.route(origin + '/auriga/settings/skills', (route) => {
      assert.equal(route.request().postDataJSON().action, 'read');
      return route.fulfill({
        json: { revision: 'r1', source: '# local-example' },
      });
    });
    await openPanel(page, 3, 'market', true);
    const panel = page.locator('auriga-team-panel');
    const resize = (width, height) =>
      page.locator('#content').evaluate(
        (el, [w, h]) => {
          el.style.flex = 'none';
          el.style.width = w + 'px';
          el.style.height = h + 'px';
        },
        [width, height],
      );
    const headers = page.locator('.resource-card-top');
    assert.equal(await headers.count(), 3);
    for (const version of await headers.all())
      assert.ok(
        await version.evaluate((header) => {
          const name = header.querySelector('h3').getBoundingClientRect();
          const number = header
            .querySelector('.resource-card-version')
            .getBoundingClientRect();
          return (
            number.left >= name.right - 1 &&
            Math.abs(number.top - name.top) < 2 &&
            number.right >= header.getBoundingClientRect().right - 1
          );
        }),
      );
    for (const width of [300, 420]) {
      await resize(width, 470);
      await page.locator('[data-menu=tag] > button').click();
      const menu = page.getByRole('listbox');
      assert.ok(
        await menu.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          const last = el.lastElementChild;
          const target = last.getBoundingClientRect();
          const parent = el.closest('section').getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return (
            target.bottom <= parent.bottom + 1 &&
            last.contains(
              el
                .getRootNode()
                .elementFromPoint(
                  target.x + target.width / 2,
                  target.y + target.height / 2,
                ),
            ) &&
            box.left >= parent.left - 1 &&
            box.right <= parent.right + 1 &&
            el.scrollWidth <= el.clientWidth + 1
          );
        }),
      );
      await page.keyboard.press('Escape');
    }
    await page.locator('.resource-card-detail-btn').first().click();
    const detail = page.locator('.resource-detail');
    await page.getByRole('tab', { name: 'Overview' }).click({ timeout: 5000 });
    await page.locator('.resource-usage-text').waitFor({ timeout: 5000 });
    for (const width of [185, 300, 560, 920]) {
      await resize(width, 740);
      const metrics = await detail.evaluate((el) => {
        const bounds = (selector) =>
          el.querySelector(selector).getBoundingClientRect();
        const usage = el.querySelector('.resource-usage-text');
        const style = getComputedStyle(usage);
        return {
          overflow: el.scrollWidth - el.clientWidth,
          stacked:
            bounds('.resource-detail-side').top >=
            bounds('.resource-detail-main').bottom,
          gap:
            bounds('.resource-detail-usage h3').top -
            bounds('.resource-detail-tags').bottom,
          leading: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
        };
      });
      assert.ok(
        metrics.overflow <= 1,
        'detail width ' + width + ': ' + JSON.stringify(metrics),
      );
      assert.equal(metrics.stacked, width < 920);
      assert.ok(metrics.gap >= 24 && metrics.leading >= 1.65);
    }
    await resize(300, 740);
    await page.getByRole('tab', { name: 'Versions' }).click();
    assert.equal(await detail.locator('.resource-detail-actions').count(), 0);
    assert.deepEqual(
      await detail.locator('.resource-version-row button').allTextContents(),
      ['Details'],
    );
    await page.locator('.resource-version-toggle').first().click();
    assert.ok(
      await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await page.locator('.resource-detail-back').click();
    await panel.evaluate((el) => {
      el.context = { ...el.context, locale: 'zh-CN' };
      el.showTab('mine');
    });
    await page.locator('.market-kind-filter[data-kind=skill]').click();
    const edit = page.getByRole('button', { name: '编辑', exact: true });
    await edit.waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: '新建私有技能', exact: true })
        .count(),
      0,
    );
    for (const [width, height] of [
      [420, 400],
      [800, 360],
    ]) {
      await resize(width, height);
      await edit.click();
      const editor = page.locator('.resource-private-editor');
      await editor.waitFor();
      const visible = await editor.evaluate((el) => {
        const pane = el.parentElement;
        if (!['auto', 'scroll'].includes(getComputedStyle(pane).overflowY))
          return false;
        pane.scrollTop = el.offsetTop;
        const rect = pane.getBoundingClientRect();
        return [...el.querySelectorAll('button')].every((b) => {
          const r = b.getBoundingClientRect();
          return (
            r.top >= rect.top &&
            r.bottom <= rect.bottom &&
            el
              .getRootNode()
              .elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b
          );
        });
      });
      assert.ok(visible, 'editor actions at ' + width + 'x' + height);
      await editor
        .getByRole('button', { name: '保存', exact: true })
        .click({ trial: true });
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await editor.count(), 0);
    }
  } finally {
    await browser.close();
  }
});
