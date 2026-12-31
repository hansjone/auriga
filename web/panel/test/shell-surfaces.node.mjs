import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  surfaceHost,
  flush,
  boot,
  response,
  openSettings,
  ensureOverlay,
} from './shell-host.mjs';

const button = (root, label) =>
  [...root.querySelectorAll('button')].find(
    (el) =>
      el.textContent === label ||
      el.getAttribute('aria-label') === label ||
      el.getAttribute('title') === label,
  );

async function openMarket(main) {
  await flush();
  main.root.querySelector('#auriga-tab-market').click();
  await flush();
  return main.root.querySelector('#auriga-panel-market');
}

test('the local sign-in launch fragment selects the existing Auriga home', async () => {
  for (const hash of ['', '#auriga=login-other', '#auriga=login']) {
    const host = surfaceHost(async () => response(), { hash });
    try {
      assert.deepEqual(
        host.selections,
        hash === '#auriga=login' ? ['auriga-team'] : [],
      );
      if (host.selections.length) {
        const main = host.mount('main');
        await flush();
        assert.equal(
          main.root.querySelector('#auriga-panel-overview').hidden,
          false,
        );
        main.close();
      }
    } finally {
      host.dispose();
      host.close();
    }
  }
});

test('denied desktop polls cannot identify a native workspace before bootstrap', async () => {
  for (const status of [401, 403]) {
    let allowed = false,
      reads = 0,
      inventory = 0;
    const host = surfaceHost(
      async (url) => {
        if (
          new URL(url).pathname.endsWith(
            '/auriga/resources/catalog/local-inventory',
          )
        )
          inventory++;
        return response(503);
      },
      {
        settingsFetch: async (url) => {
          if (!new URL(url).pathname.endsWith('/auriga/settings/desktop'))
            return response(404);
          reads++;
          return allowed
            ? response(200, { desktop: { enabled: true } })
            : response(status);
        },
      },
    );
    let main;
    try {
      main = host.mount('main');
      await flush();
      await flush();
      assert.equal(reads, 1);
      assert.equal(inventory, 0);
      allowed = true;
      host.expire(15000);
      await flush();
      await flush();
      assert.equal(reads, 2);
      assert.equal(inventory, 1);
    } finally {
      if (main?.alive) main.close();
      host.dispose();
      host.close();
    }
  }
});

test('the native sidebar and panel share desktop update polling until both unmount', async () => {
  let desktop = null;
  let reads = 0;
  let pollingSignal;
  const actions = [];
  const host = surfaceHost(async () => response(), {
    accountLauncher: true,
    settingsFetch: async (url, init) => {
      if (init.method !== 'POST') {
        reads++;
        pollingSignal = init.signal;
        return response(200, { desktop });
      }
      actions.push(JSON.parse(init.body).action);
      return response(200, desktop);
    },
  });
  let main, sidebar;
  try {
    main = host.mount('main');
    sidebar = host.mount('settings.launcher');
    await flush();
    assert.equal(reads, 1);
    // Resolve the separate idle catalog warmup before testing desktop timers.
    host.expire(600);
    await flush();
    desktop = { available: { version: '2.0.0' }, required: true };
    host.expire(15000);
    await flush();
    assert.equal(reads, 2);
    assert.ok(button(sidebar.root, '需要更新'));
    assert.equal(main.root.querySelector('.auriga-banner'), null);
    assert.equal(main.root.querySelector('auriga-team-panel').hidden, true);
    await button(sidebar.root, '需要更新').onclick();
    assert.deepEqual(actions, ['update']);
    desktop = {
      available: { version: '2.0.0' },
      downloading: true,
      totalBytes: 100,
      downloadedBytes: 40,
    };
    // Previous idle cadence was 15s; downloading only shortens the next schedule.
    host.expire(15000);
    await flush();
    assert.equal(reads, 3);
    assert.equal(
      sidebar.root
        .querySelector('[role="progressbar"]')
        .getAttribute('aria-valuenow'),
      '40',
    );
    main.close();
    assert.equal(pollingSignal.aborted, false);
    sidebar.close();
    assert.equal(pollingSignal.aborted, true);
    assert.equal(host.counts.timers.size, 0);
    host.expire(1000);
    await flush();
    assert.equal(reads, 3);
  } finally {
    if (main?.alive) main.close();
    if (sidebar?.alive) sidebar.close();
    host.dispose();
    host.close();
  }
});

for (const outcome of ['retry', 'post-denied', 'poll-denied', 'no-headers']) {
  test(
    'desktop restart keeps settings and sidebar consistent: ' + outcome,
    async () => {
      let posts = 0,
        stage = 'ready',
        deniedRead = false;
      const pending = {
        enabled: true,
        canRestart: true,
        currentVersion: '1.0',
        pendingVersion: '2.0',
        restartRequired: true,
        desktopRunId: 'old-workspace',
        ...(outcome === 'retry'
          ? { phase: 'failed', error: 'updateFailed', applyFailures: 1 }
          : {}),
      };
      const host = surfaceHost(async () => response(), {
        url: 'http://127.0.0.1:12345/',
        accountLauncher: true,
        settingsFetch: async (url, init = {}) => {
          const path = new URL(url).pathname;
          if (path.endsWith('/view.js'))
            return new Response(
              readFileSync(
                new URL(
                  '../../../clients/dsh-plugin/src/settings/view.js',
                  import.meta.url,
                ),
                'utf8',
              ),
            );
          if (init.method === 'POST') {
            posts++;
            assert.deepEqual(JSON.parse(init.body), { action: 'restart' });
            if (outcome === 'post-denied') return response(401);
            if (outcome === 'no-headers')
              return new Promise((_, reject) =>
                init.signal.addEventListener(
                  'abort',
                  () => reject(init.signal.reason),
                  { once: true },
                ),
              );
            return response(202, pending);
          }
          if (stage === 'offline') throw new TypeError('restart');
          if (stage === 'denied') {
            if (path.endsWith('/state')) deniedRead = true;
            return response(403);
          }
          const desktop =
            stage === 'retried'
              ? { ...pending, desktopRunId: 'new-workspace' }
              : stage === 'done'
                ? {
                    desktopRunId: 'new-workspace',
                    currentVersion: '2.0',
                    restartRequired: false,
                    enabled: true,
                    canRestart: true,
                  }
                : pending;
          return response(
            200,
            path.endsWith('/desktop')
              ? { desktopVersion: desktop.currentVersion, desktop }
              : {
                  mode: 'connect',
                  platformOrigin: 'https://example.com',
                  activeOrigin: 'https://example.com',
                  desktop,
                },
          );
        },
      });
      Object.defineProperty(host.document, 'hidden', {
        configurable: true,
        value: false,
      });
      let main, sidebar;
      try {
        main = host.mount('main');
        sidebar = host.mount('settings.launcher');
        const settings = await openSettings(main);
        const tick = async (ms) => {
          host.expire(ms);
          await flush();
          await flush();
        };
        await flush();
        await flush();
        const restart = () => button(settings.root, '立即重启并更新');
        const side = () => sidebar.root.querySelector('.auriga-sidebar-update');
        const stale = restart();
        assert.ok(stale, settings.root.textContent.slice(0, 200));
        assert.ok(side());
        stale.click();
        await flush();
        if (outcome === 'no-headers') await tick(15000);
        if (outcome !== 'post-denied') {
          const status = outcome === 'no-headers' ? '正在确认' : '正在重启';
          assert.equal(side()?.getAttribute('aria-label'), status);
          assert.equal(restart(), undefined);
          await tick(1000);
          assert.equal(side()?.getAttribute('aria-label'), status);
          stage = 'offline';
          await tick(1000);
          assert.equal(side()?.getAttribute('aria-label'), status);
          if (outcome === 'poll-denied') {
            stage = 'denied';
            await tick(1000);
            host.document.dispatchEvent(
              new host.window.Event('visibilitychange'),
            );
            await flush();
            assert.ok(deniedRead);
          }
        }
        if (outcome.endsWith('denied')) {
          assert.equal(side(), null);
          assert.equal(restart(), undefined);
          assert.match(
            settings.root.textContent,
            outcome === 'post-denied' ? /DSH 主人认证已失效/ : /DSH 拒绝访问/,
          );
          assert.doesNotMatch(
            settings.root.textContent,
            /未能发起重启|正在重启并安装更新/,
          );
          stale.click();
          await flush();
          assert.equal(posts, 1);
        }
        stage = outcome === 'retry' ? 'retried' : 'done';
        await tick(1000);
        await tick(15000);
        if (outcome === 'retry') {
          assert.equal(side()?.getAttribute('aria-label'), '重试更新');
          assert.ok(restart());
          assert.match(settings.root.textContent, /更新未完成/);
        } else {
          assert.equal(side(), null);
          assert.match(settings.root.textContent, /当前版本 v2\.0/);
          assert.doesNotMatch(
            settings.root.textContent,
            /DSH 拒绝访问|DSH 主人认证已失效|未能发起重启/,
          );
        }
        assert.doesNotMatch(
          settings.root.textContent,
          /正在重启并安装更新|正在确认更新状态/,
        );
        assert.equal(posts, 1);
        assert.ok(
          ![...host.counts.timers.values()].some((t) =>
            [300000, 30000].includes(t.delay),
          ),
        );
      } finally {
        if (main?.alive) main.close();
        if (sidebar?.alive) sidebar.close();
        host.dispose();
        host.close();
      }
    },
  );
}

for (const locale of ['zh-CN', 'en'])
  test(`settings verification reopens the pending platform form without restarting login: ${locale}`, async () => {
    const commands = [];
    let authenticating = false;
    const localBoot = {
      mode: 'connect',
      protocol: 1,
      pluginVersion: '0.0.0',
      status: 'disconnected',
      connection: { connected: false },
      localPanel: {
        source: 'package',
        version: '0.0.0',
        entry: 'auriga/local-panel.js',
        integrity: 'sha384-YQ==',
      },
      fetchBase: null,
    };
    const host = surfaceHost(
      async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/shell/command')) {
          commands.push(init);
          authenticating = true;
          return response(200, {});
        }
        if (path.endsWith('/shell/status'))
          return response(200, {
            loggedIn: false,
            connected: false,
            configured: true,
            platform: authenticating ? 'authenticating' : 'signed_out',
            brokerAvailable: true,
            csrf: 'settings-login-csrf',
            ...(authenticating
              ? {
                  // Retain coverage of an explicit inline form projection.
                  inlineLogin: {
                    providerId: '11111111-2222-4333-8444-555555555555',
                    providers: [
                      {
                        id: '11111111-2222-4333-8444-555555555555',
                        connectorType: 'team-account',
                        displayName: { zh: '团队账号', en: 'Team account' },
                      },
                    ],
                    step: {
                      type: 'form',
                      formId: 'password',
                      fields: [
                        {
                          name: 'password',
                          kind: 'password',
                          label: { zh: '口令', en: 'Password' },
                        },
                      ],
                    },
                  },
                }
              : {}),
          });
        return response(200, localBoot);
      },
      {
        locale,
        url: 'http://127.0.0.1:12345/',
        settingsFetch: async (url) => {
          if (String(url).endsWith('/view.js')) {
            return new Response(
              readFileSync(
                new URL(
                  '../../../clients/dsh-plugin/src/settings/view.js',
                  import.meta.url,
                ),
                'utf8',
              ),
            );
          }
          return response(200, {
            mode: 'connect',
            platformOrigin: 'https://example.com',
            activeOrigin: 'https://example.com',
          });
        },
      },
    );
    let main;
    try {
      main = host.mount('main');
      const overlay = ensureOverlay(host);
      const settings = await openSettings(main);
      await flush();
      await flush();
      assert.equal(settings.root.hidden, false);
      // The overlay already started an inline login. Reopen that same form.
      const signIn = button(
        settings.root,
        locale === 'en' ? 'Complete verification' : '完成平台验证',
      );
      assert.ok(signIn, settings.root.textContent);
      signIn.click();
      for (let i = 0; i < 20; i++) await flush();
      assert.equal(commands.length, 1);
      assert.deepEqual(JSON.parse(commands[0].body), {
        action: 'inline_login',
      });
      assert.equal(
        commands[0].headers['X-Auriga-CSRF'] ??
          commands[0].headers['x-auriga-csrf'],
        'settings-login-csrf',
      );
      // Login UI lives on the shell.overlay PlatformLogin surface.
      const loginRoot = overlay.root;
      assert.ok(
        loginRoot.querySelector('input[type="password"]') ||
          /口令|Password|Sign in|登录/.test(loginRoot.textContent),
        loginRoot.textContent,
      );
      assert.deepEqual(host.navigations, []);
    } finally {
      main?.close();
      host._overlayView?.close();
      host.dispose();
      host.close();
    }
  });

test('plugin loading and panel mounting preserve the native host title', async () => {
  const title = 'DSH · Existing session';
  const host = surfaceHost(async () => response(), { title });
  try {
    assert.equal(host.document.title, title);
    const main = host.mount('main');
    const settings = await openSettings(main);
    await flush();
    assert.equal(host.document.title, title);
    main.close();
    settings.close();
    assert.equal(host.document.title, title);
  } finally {
    host.dispose();
    host.close();
  }
});

test('the browser tab uses the Auriga name and icon while following the active session', async () => {
  const host = surfaceHost(async () => response(), {
    title: 'DeepSeek Harness',
  });
  const { document } = host;
  const icon = () => document.head.querySelector('link[rel="icon"]');
  try {
    assert.equal(document.title, 'Auriga DSH');
    const favicon = icon();
    assert.equal(favicon?.type, 'image/svg+xml');
    const svg = decodeURIComponent(favicon.href.split(',')[1]);
    const officialIcon = readFileSync(
      new URL('../../../assets/brand/favicon.svg', import.meta.url),
      'utf8',
    ).trim();
    assert.match(svg, /<svg [^>]*viewBox="0 0 240 240"/);
    assert.match(svg, /prefers-color-scheme:dark/);
    assert.doesNotMatch(svg, /<rect|Gradient|<image/);
    assert.equal(svg, officialIcon);

    document.title = 'Resource market review — DeepSeek Harness';
    await flush();
    assert.equal(document.title, 'Resource market review — Auriga DSH');
    assert.equal(icon(), favicon);

    document.title = 'Portal verification';
    await flush();
    assert.equal(document.title, 'Portal verification');
    assert.equal(icon(), null);

    document.title = 'DSH Local Build';
    await flush();
    assert.equal(document.title, 'Auriga DSH');
    host.dispose();
    assert.equal(document.title, 'DSH Local Build');
    assert.equal(icon(), null);

    document.title = 'Next session — DeepSeek Harness';
    await flush();
    assert.equal(document.title, 'Next session — DeepSeek Harness');
  } finally {
    host.dispose();
    host.close();
  }
});

test('only the Auriga sidebar launcher hides its native unpin button', () => {
  const host = surfaceHost(async () => response());
  try {
    const { document, window } = host;
    const { Component } = host.registrations.get('sidebar.panellist');
    const nav = document.createElement('nav');
    document.body.append(nav);
    // DSH rc.3 PanelRow renders the launcher and its unpin button as siblings.
    const row = (iconClass) => {
      const entry = document.createElement('div');
      entry.innerHTML = `<button><span><svg class="${iconClass}"></svg></span></button>
        <button><svg data-icon="dsw-icon-pin-fill-regular"></svg></button>`;
      nav.append(entry);
      return entry.children;
    };
    const visible = (node) => window.getComputedStyle(node).display !== 'none';
    const [, otherPin] = row('other');
    for (const active of [false, true]) {
      const icon = Component({ size: 16, active });
      const [launcher, pin] = row(icon.props.className);
      assert.ok(visible(launcher));
      assert.ok(!visible(pin));
      assert.ok(visible(otherPin));
    }
  } finally {
    host.dispose();
    host.close();
  }
});

test('sidebar label uses the native SlotLabel getter contract across host locale changes', () => {
  const host = surfaceHost(async () => response());
  try {
    const {
      meta: { label },
      Component,
    } = host.registrations.get('sidebar.panellist');
    assert.equal(typeof label, 'function');
    // Native resolveSlotLabel reads a string verbatim or invokes its getter;
    // the registration's locale namespace never translates a string label.
    const read = () => (typeof label === 'function' ? label() : label);
    assert.equal(read(), 'Auriga');
    host.locale('en');
    assert.equal(read(), 'Auriga');
    host.locale('zh-CN');
    assert.equal(read(), 'Auriga');
    // The public sidebar brand slots carry the Auriga DSH mark and name.
    const mark = host.registrations.get('sidebar.brand.mark');
    const name = host.registrations.get('sidebar.brand.name');
    assert.equal(mark.meta.name, 'sidebar.brand.mark');
    assert.equal(mark.meta.priority, -1);
    assert.equal(name.meta.name, 'sidebar.brand.name');
    assert.equal(name.meta.priority, -1);
    const glyph = mark.Component({ size: 24 });
    assert.equal(glyph.type, 'svg');
    assert.equal(glyph.props.width, 24);
    assert.equal(glyph.props['aria-hidden'], true);
    const text = (node) =>
      typeof node === 'string'
        ? node
        : (node?.children ?? []).map(text).join(' ');
    assert.equal(text(name.Component({})), 'Auriga DSH');
    for (const [size, active] of [
      [16, false],
      [18, true],
    ]) {
      const icon = Component({ size, active });
      assert.ok(icon, 'sidebar renderer supplies a decorative icon');
      assert.equal(
        icon.type,
        active
          ? host.primitives.IconUsersOutlineMedium
          : host.primitives.IconUsersOutlineRegular,
      );
      assert.equal(icon.props.size, size);
      assert.equal(icon.props['aria-hidden'], true);
      const glyph = icon.type(icon.props);
      assert.equal(glyph.type, 'svg');
      assert.equal(glyph.props.width, size);
      assert.equal(glyph.props.height, size);
      assert.equal(glyph.props['aria-hidden'], true);
    }
  } finally {
    host.dispose();
    host.close();
  }
});

test('review H1: registrations name the declared native slot rather than the locale namespace', () => {
  const host = surfaceHost(async () => response());
  try {
    for (const [slot, registration] of host.registrations)
      assert.equal(registration.meta.name, slot);
  } finally {
    host.dispose();
    host.close();
  }
});

test('review M1: a foreign constructor claimed during loading never receives authenticated context', async () => {
  const host = surfaceHost(async () => response(), { defined: false });
  try {
    const main = host.mount('main');
    const mainMarket = await openMarket(main);
    const script = host.document.querySelector('script');
    class Foreign extends host.window.HTMLElement {}
    host.window.customElements.define('auriga-team-panel', Foreign);
    host.completeScript(
      script,
      class Trusted extends host.window.HTMLElement {},
      { register: false },
    );
    await flush();
    assert.equal(main.root.querySelector('auriga-team-panel'), null);
    assert.ok(mainMarket.querySelector('[role="alert"]'));
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

for (const stop of ['timeout', 'unmount'])
  test(`review M1: A ${stop} then late A definition cannot be accepted as new B digest`, async () => {
    let current = boot();
    const host = surfaceHost(async () => response(200, current), {
      defined: false,
    });
    try {
      const first = host.mount('main');
      const firstMarket = await openMarket(first);
      const a = host.document.querySelector('script');
      if (stop === 'timeout') {
        host.expire(10_000);
        await flush();
      } else first.close();
      current = boot();
      current.localPanel.integrity = 'sha384-Yg==';
      let second;
      if (stop === 'timeout') {
        button(firstMarket, '重试').click();
        second = first;
      } else second = host.mount('main');
      const secondMarket = await openMarket(second);
      const b = host.document.querySelector('script');
      assert.notEqual(a, b);
      class Old extends host.window.HTMLElement {}
      host.completeScript(a, Old);
      host.completeScript(b, class New extends host.window.HTMLElement {}, {
        register: false,
      });
      await flush();
      assert.equal(second.root.querySelector('auriga-team-panel'), null);
      assert.ok(secondMarket.querySelector('[role="alert"]'));
      second.close();
      host.dispose();
      assert.equal(host.counts.timers.size, 0);
    } finally {
      host.close();
    }
  });

for (const variant of ['digest', 'source'])
  test(`review M1: simultaneous different ${variant} identities do not share a successful pending script`, async () => {
    let current = boot();
    const host = surfaceHost(async () => response(200, current), {
      defined: false,
    });
    try {
      const a = host.mount('main');
      await flush();
      const script = host.document.querySelector('script');
      current = boot();
      if (variant === 'digest') current.localPanel.integrity = 'sha384-Yg==';
      else current.localPanel.source = 'external';
      const b = host.mount('main');
      const bMarket = await openMarket(b);
      host.completeScript(script);
      await flush();
      assert.ok(a.root.querySelector('auriga-team-panel'));
      assert.equal(b.root.querySelector('auriga-team-panel'), null);
      assert.ok(bMarket.querySelector('[role="alert"]'));
      a.close();
      b.close();
      host.dispose();
    } finally {
      host.close();
    }
  });

test('independent native slots: settings retains trusted bootstrap and versions beside editable preferences without leaking bootstrap credentials', async () => {
  const calls = [];
  const host = surfaceHost(async (url, init) => {
    calls.push({ url, init });
    return response(200, {
      ...boot(),
      platformUrl: 'https://private.example.com',
      token: 'private-credential',
    });
  });
  try {
    assert.deepEqual(
      [...host.registrations.keys()],
      [
        'sidebar.panellist',
        'sidebar.brand.mark',
        'sidebar.brand.name',
        'shell.overlay',
        'main',
      ],
    );
    assert.equal(
      host.registrations.get('main').meta.key,
      host.registrations.get('sidebar.panellist').meta.id,
    );
    const settings = await openSettings(host);
    await flush();
    assert.match(settings.root.textContent, /协议版本1/);
    assert.match(settings.root.textContent, /插件版本0\.2\.3/);
    assert.match(settings.root.textContent, /账户/);
    // Settings ships a category <nav>; legacy preference forms stay absent.
    assert.equal(settings.root.querySelector('form,[role="dialog"]'), null);
    assert.ok(settings.root.querySelector('nav.auriga-settings-nav'));
    assert.equal(
      settings.root.querySelector('input[aria-label="平台地址"]'),
      null,
    );
    assert.equal(
      settings.root.querySelector('select[aria-label="默认部署位置"]'),
      null,
    );
    assert.equal(host.settingsImports.length, 1);
    assert.equal(host.document.querySelector('script'), null);
    assert.doesNotMatch(
      settings.root.textContent,
      /private|credential|连接成功|保存设置/,
    );
    assert.equal(
      calls[0].url.href,
      'https://instance.example.com/i/example/auriga/bootstrap',
    );
    assert.equal(calls[0].init.credentials, 'same-origin');
    assert.equal(calls[0].init.cache, 'no-store');
    assert.equal(calls[0].init.redirect, 'error');
    settings.close();
    host.dispose();
    assert.equal(host.counts.registered, 5);
    assert.equal(host.counts.unregistered, 5);
    assert.equal(host.registrations.size, 0);
    assert.equal(host.scheme.size, 0);
    assert.equal(host.subscriptions.size, 0);
    assert.equal(host.counts.timers.size, 0);
    assert.equal(host.document.querySelector('style'), null);
  } finally {
    host.close();
  }
});

test('opening, refreshing and closing host settings preserves main resource element and context', async () => {
  const host = surfaceHost(async () => response());
  try {
    const main = host.mount('main');
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.ok(panel);
    const context = panel.context;
    panel.dataset.resourceTab = 'mine';
    panel.dataset.search = 'retained';
    const settings = await openSettings(main);
    await flush();
    button(settings.root, '刷新状态').click();
    await flush();
    settings.close();
    await flush();
    assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    assert.equal(panel.context, context);
    assert.equal(panel.dataset.resourceTab, 'mine');
    assert.equal(panel.dataset.search, 'retained');
    // Activity-bar nav owns routes; resource chrome stays on the trusted element.
    assert.equal(main.root.querySelectorAll('.auriga-nav-item').length, 7);
    assert.equal(panel.getAttribute('tabs'), 'host');
    for (const tab of main.root.querySelectorAll('.auriga-nav-item')) {
      tab.click();
      await flush();
      const pane = main.root.querySelector(
        '#' + tab.getAttribute('aria-controls'),
      );
      assert.equal(pane.getAttribute('aria-labelledby'), tab.id);
      assert.equal(pane.hidden, false);
      assert.equal(
        main.root.querySelectorAll('[role="tabpanel"]:not([hidden])').length,
        1,
      );
      assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    }
    main.close();
    assert.equal(panel.context, context);
    host.dispose();
    assert.equal(panel.context, undefined);
  } finally {
    host.close();
  }
});

test('host language and dark/light changes update native settings and panel context', async () => {
  const host = surfaceHost(async () => response());
  try {
    const main = host.mount('main'),
      settings = await openSettings(main);
    await flush();
    host.locale('en');
    host.theme('dark');
    await flush();
    assert.match(settings.root.textContent, /Plugin version0\.2\.3/);
    const panel = main.root.querySelector('auriga-team-panel');
    assert.equal(panel.context.locale, 'en');
    assert.equal(panel.context.theme, 'dark');
    host.locale('zh-CN');
    host.theme('light');
    await flush();
    assert.match(settings.root.textContent, /插件版本0\.2\.3/);
    assert.equal(panel.context.theme, 'light');
    assert.match(
      host.document.querySelector('style').textContent,
      /var\(--dsw-alias-bg-layer-1,transparent\)/,
    );
    main.close();
    settings.close();
    host.dispose();
  } finally {
    host.close();
  }
});

for (const [status, code, text] of [
  [401, undefined, '登录状态已失效'],
  [403, undefined, '没有读取客户端状态的权限'],
  [404, undefined, '当前宿主无法提供 Auriga 客户端状态'],
  [426, undefined, '协议不受支持'],
  [502, 'common.unauthenticated', '界面清单验证未通过'],
  [502, 'common.validation_failed', '界面清单验证未通过'],
  [502, 'common.precondition_failed', '界面清单验证未通过'],
  [502, 'plugin.protocol_unsupported', '协议不受支持'],
  [503, 'secret-code', '暂时无法加载'],
])
  test(`settings classifies ${status}/${code} without exposing server details`, async () => {
    const host = surfaceHost(async () =>
      response(status, {
        code,
        detail: 'private-token private.example.com',
        error: { message: 'private-token' },
      }),
    );
    try {
      const settings = await openSettings(host);
      await flush();
      assert.ok(settings.root.querySelector('[role="alert"]'));
      assert.ok(settings.root.textContent.includes(text));
      assert.doesNotMatch(settings.root.textContent, /private|secret-code/);
      settings.close();
      host.dispose();
    } finally {
      host.close();
    }
  });

test('retry uses a new request; an aborted bootstrap cannot replace the next opening', async () => {
  let calls = 0,
    late,
    oldSignal;
  const host = surfaceHost(async (_url, init) => {
    if (!new URL(_url).pathname.endsWith('/bootstrap'))
      return response(200, { loggedIn: false, connected: false });
    calls++;
    if (calls === 1)
      throw Object.assign(new Error('private failure'), {
        reason: 'private-token https://private.example.com',
      });
    if (calls === 2) {
      oldSignal = init.signal;
      return new Promise((resolve) => {
        late = resolve;
      });
    }
    return response();
  });
  try {
    const first = host.mount('main');
    await flush();
    assert.doesNotMatch(
      first.root.textContent,
      /private-token|private\.example/,
    );
    first.root.querySelector('#auriga-tab-market').click();
    await flush();
    button(first.root, '重试').click();
    await flush();
    assert.equal(calls, 2);
    first.close();
    assert.equal(oldSignal.aborted, true);
    const next = await openSettings(host);
    await flush();
    late(response(200, { ...boot(), pluginVersion: '9.9.9' }));
    await flush();
    assert.match(next.root.textContent, /0\.2\.3/);
    assert.doesNotMatch(next.root.textContent, /9\.9\.9/);
    next.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

test('hung bootstrap times out and retry is available; plugin disposal aborts pending requests', async () => {
  let signal;
  const host = surfaceHost(async (_url, init) => {
    if (!new URL(_url).pathname.endsWith('/bootstrap'))
      return response(200, { loggedIn: false, connected: false });
    signal = init.signal;
    return new Promise(() => {});
  });
  try {
    const settings = await openSettings(host);
    await flush();
    host.expire(15_000);
    await flush();
    assert.equal(signal.aborted, true);
    assert.ok(button(settings.root, '重试'));
    button(settings.root, '重试').click();
    await flush();
    settings.close();
    host.dispose();
    await flush();
    assert.equal(signal.aborted, true);
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

test('SRI module failure can retry; late element definition and unload clean scripts and timers', async () => {
  const host = surfaceHost(async () => response(), { defined: false });
  try {
    const main = host.mount('main');
    const mainMarket = await openMarket(main);
    const first = host.document.querySelector('script');
    assert.ok(first);
    assert.equal(first.integrity, 'sha384-YQ==');
    assert.equal(first.crossOrigin, 'anonymous');
    first.onerror();
    await flush();
    assert.equal(first.isConnected, false);
    assert.equal(host.moduleImports.length, 0);
    button(mainMarket, '重试').click();
    await flush();
    const second = host.document.querySelector('script');
    host.provideModule(second, new Promise(() => {}));
    second.onload();
    host.expire(10_000);
    await flush();
    assert.equal(second.isConnected, false);
    button(mainMarket, '重试').click();
    await flush();
    const third = host.document.querySelector('script');
    host.completeScript(third);
    await flush();
    assert.ok(main.root.querySelector('auriga-team-panel'));
    assert.equal(third.isConnected, false);
    main.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

for (const locale of ['zh-CN', 'en'])
  test(`a late registration needs an explicit reload and never receives context (${locale})`, async () => {
    const host = surfaceHost(async () => response(), {
      defined: false,
      locale,
    });
    try {
      const main = host.mount('main');
      const market = await openMarket(main);
      const script = host.document.querySelector('script');
      assert.ok(script);
      host.expire(10_000);
      await flush();
      assert.equal(script.isConnected, false);
      let constructed = 0;
      host.completeScript(
        script,
        class Late extends host.window.HTMLElement {
          constructor() {
            super();
            constructed++;
          }
        },
      );
      const retry = locale === 'zh-CN' ? '重试' : 'Retry';
      button(market, retry).click();
      await flush();
      assert.equal(constructed, 0);
      assert.equal(main.root.querySelector('auriga-team-panel'), null);
      assert.equal(host.document.querySelector('script'), null);
      assert.equal(host.moduleImports.length, 0);
      assert.match(
        market.querySelector('[role="alert"]').textContent,
        locale === 'zh-CN' ? /保存工作后刷新页面/ : /Save your work and reload/,
      );
      assert.deepEqual(host.navigations, []);
      button(market, locale === 'zh-CN' ? '刷新页面' : 'Reload page').click();
      assert.deepEqual(host.navigations, ['reload']);
      main.close();
      host.dispose();
      assert.equal(host.counts.timers.size, 0);
    } finally {
      host.close();
    }
  });

test('unmount cancels an in-flight panel script and does not mount from a late load', async () => {
  const host = surfaceHost(async () => response(), { defined: false });
  try {
    const main = host.mount('main');
    await flush();
    const script = host.document.querySelector('script');
    const late = script.onload;
    main.close();
    await flush();
    assert.equal(script.isConnected, false);
    late();
    host.window.customElements.define(
      'auriga-team-panel',
      class extends host.window.HTMLElement {},
    );
    await flush();
    assert.equal(host.document.querySelector('auriga-team-panel'), null);
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

test('bootstrap rejects external panel sources and unknown modes and does not expose their values', async () => {
  for (const extra of [
    {
      localPanel: {
        ...boot().localPanel,
        entry: 'https://private.example.com/panel.js',
      },
    },
    {
      localPanel: {
        ...boot().localPanel,
        source: 'https://private.example.com/',
      },
    },
    { mode: 'managed' },
    { protocol: 2 },
  ]) {
    const host = surfaceHost(async () =>
      response(200, { ...boot(), ...extra }),
    );
    try {
      const settings = await openSettings(host);
      await flush();
      assert.ok(settings.root.querySelector('[role="alert"]'));
      assert.doesNotMatch(settings.root.textContent, /private.example/);
      settings.close();
      host.dispose();
    } finally {
      host.close();
    }
  }
});

test('packaged UI shows unconfigured native main/settings without a resource fetch capability', async () => {
  const local = {
    mode: 'standalone',
    protocol: 1,
    pluginVersion: '0.2.3',
    status: 'unconfigured',
    localPanel: {
      source: 'package',
      version: '2.4.6',
      entry: 'auriga/local-panel.js',
      integrity: 'sha384-YQ==',
    },
    fetchBase: null,
  };
  const host = surfaceHost(async () => response(200, local));
  try {
    const main = host.mount('main'),
      settings = await openSettings(main);
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.ok(panel);
    assert.equal(panel.context.mode, 'standalone');
    assert.equal(panel.context.fetch, undefined);
    assert.equal(panel.context.nativePluginManager, undefined);
    assert.equal(main.root.querySelector('.auriga-home-version'), null);
    assert.match(settings.root.textContent, /填写平台地址|未配置平台/);
    assert.match(settings.root.textContent, /界面来源package/);
    assert.doesNotMatch(settings.root.textContent, /已读取托管配置/);
    main.close();
    settings.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('market inventory and detail refresh after install, upgrade and removal with rc.3 RPC arity', async () => {
  const local = {
    mode: 'standalone',
    protocol: 1,
    pluginVersion: '0.2.3',
    status: 'unconfigured',
    localPanel: {
      source: 'package',
      version: '2.4.6',
      entry: 'auriga/local-panel.js',
      integrity: 'sha384-YQ==',
    },
    fetchBase: null,
  };
  const name = 'example-plugin';
  let bundles = [];
  let reads = 0;
  const host = surfaceHost(async () => response(200, local), {
    remote: {
      pluginInventory: {
        list: async (...args) => {
          assert.equal(args.length, 0);
          return { ok: true, value: { entries: [] } };
        },
      },
      pluginManager: {
        listBundles: async (...args) => {
          reads += 1;
          assert.equal(JSON.stringify(args), '[{}]');
          return { ok: true, value: bundles };
        },
        listPlugins: async (...args) => {
          assert.equal(args.length, 0);
          return { ok: true, value: [] };
        },
        removeBundle: async (...args) => {
          assert.deepEqual(args, [name]);
          bundles = [];
          return { ok: true, value: { application: 'applied' } };
        },
      },
    },
  });
  try {
    const main = host.mount('main');
    await flush();
    const { context } = main.root.querySelector('auriga-team-panel');
    const refresh = async (version) => {
      const installed = await context.listInstalled();
      const inspected = await context.nativePluginManager.inspect(name);
      assert.equal(installed.bundles.length, version ? 1 : 0);
      assert.equal(installed.bundles[0]?.name, version ? name : undefined);
      assert.equal(installed.bundles[0]?.version, version);
      assert.equal(inspected?.version, version);
      if (version) assert.equal(inspected.enabled, true);
      else assert.equal(inspected, null);
    };
    await refresh();
    for (const version of ['1.2.3', '1.3.0']) {
      bundles = [{ name, version, installed: true, enabled: true }];
      await refresh(version);
    }
    assert.equal(reads, 6);
    bundles[0].error = {
      code: 'incompatible-version',
      incompatible: [
        {
          name,
          version: '1.3.0',
          runtimeVersion: '0.3.0-rc.3',
          requirements: { 'engines.dsh': '>=0.3.0' },
        },
      ],
    };
    const rejected = await context.nativePluginManager.inspect(name);
    assert.match(
      rejected.error,
      /DSH 0\.3\.0-rc\.3.*example-plugin@1\.3\.0.*engines\.dsh >=0\.3\.0/,
    );
    await context.nativePluginManager.removeBundle(name);
    await refresh();
    assert.equal(reads, 9);
    main.close();
  } finally {
    host.dispose();
    host.close();
  }
});

test('an unavailable bootstrap never loads the packaged panel', async () => {
  const calls = [];
  const host = surfaceHost(
    async (url) => {
      calls.push(String(url));
      return response(503, {});
    },
    { defined: false },
  );
  try {
    const main = host.mount('main');
    const mainMarket = await openMarket(main);
    assert.ok(mainMarket.querySelector('[role="alert"]'));
    assert.equal(host.document.querySelector('script'), null);
    assert.ok(
      calls.some((url) => url.endsWith('/auriga/bootstrap')),
      calls.join(' '),
    );
    assert.ok(
      calls.filter((url) => url.endsWith('/auriga/shell/status')).length >= 1,
    );
    assert.doesNotMatch(calls.join(' '), /local-panel/);
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('a different package digest cannot reuse an already defined panel constructor', async () => {
  let active = {
    mode: 'standalone',
    protocol: 1,
    pluginVersion: '0.2.3',
    status: 'unconfigured',
    localPanel: {
      source: 'package',
      version: '2.4.6',
      entry: 'auriga/local-panel.js',
      integrity: 'sha384-YQ==',
    },
    fetchBase: null,
  };
  const host = surfaceHost(async () => response(200, active));
  try {
    const local = host.mount('main');
    await flush();
    assert.ok(local.root.querySelector('auriga-team-panel'));
    local.close();
    active = boot();
    active.localPanel.integrity = 'sha384-Yg==';
    host.reapply();
    const next = host.mount('main');
    const nextMarket = await openMarket(next);
    assert.match(nextMarket.textContent, /无法确认本页已加载的资源面板/);
    assert.ok(button(nextMarket, '刷新页面'));
    assert.deepEqual(host.navigations, []);
    assert.equal(next.root.querySelector('auriga-team-panel'), null);
    next.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('review M1: the same trusted module can share pending work and reuse its exact constructor', async () => {
  const host = surfaceHost(async () => response(), { defined: false });
  try {
    const a = host.mount('main'),
      b = host.mount('main');
    await flush();
    const scripts = host.document.querySelectorAll('script');
    assert.equal(scripts.length, 1);
    const Constructor = host.completeScript(scripts[0]);
    await flush();
    const panels = host.document.querySelectorAll('auriga-team-panel');
    assert.equal(panels.length, 1);
    assert.equal(panels[0].constructor, Constructor);
    assert.equal(host.moduleImports.length, 1);
    assert.equal(host.moduleImports[0], scripts[0].src);
    a.close();
    b.close();
    const reused = host.mount('main');
    await flush();
    assert.equal(
      reused.root.querySelector('auriga-team-panel').constructor,
      Constructor,
    );
    assert.equal(host.moduleImports.length, 1);
    assert.equal(host.document.querySelector('script'), null);
    reused.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('review M1: an import that finishes after timeout cannot claim its constructor during B retry', async () => {
  let current = boot(),
    resolveA;
  const host = surfaceHost(async () => response(200, current), {
    defined: false,
  });
  try {
    const main = host.mount('main');
    const mainMarket = await openMarket(main);
    const a = host.document.querySelector('script');
    host.provideModule(
      a,
      new Promise((resolve) => {
        resolveA = resolve;
      }),
    );
    a.onload();
    await flush();
    host.expire(10_000);
    await flush();
    current = boot();
    current.localPanel.integrity = 'sha384-Yg==';
    button(mainMarket, '重试').click();
    await flush();
    const b = host.document.querySelector('script');
    assert.notEqual(a.src, b.src);
    class Old extends host.window.HTMLElement {}
    host.window.customElements.define('auriga-team-panel', Old);
    resolveA(Old);
    await flush();
    host.completeScript(b, class New extends host.window.HTMLElement {}, {
      register: false,
    });
    await flush();
    assert.equal(main.root.querySelector('auriga-team-panel'), null);
    assert.ok(mainMarket.querySelector('[role="alert"]'));
    assert.equal(host.moduleImports.length, 2);
    assert.ok(button(mainMarket, '重试'), 'bootstrap can be retried');
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('review M1: a same-identity waiter arriving after definition still waits for positive module validation', async () => {
  let resolveModule;
  const host = surfaceHost(async () => response(), { defined: false });
  try {
    const a = host.mount('main');
    await flush();
    const script = host.document.querySelector('script');
    class Trusted extends host.window.HTMLElement {}
    host.provideModule(
      script,
      new Promise((resolve) => {
        resolveModule = resolve;
      }),
    );
    host.window.customElements.define('auriga-team-panel', Trusted);
    script.onload();
    await flush();
    const b = host.mount('main');
    await flush();
    resolveModule(Trusted);
    await flush();
    const panels = host.document.querySelectorAll('auriga-team-panel');
    assert.equal(panels.length, 1);
    assert.equal(panels[0].constructor, Trusted);
    assert.equal(host.moduleImports.length, 1);
    a.close();
    b.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('host theme overrides opposite OS preference and never installs an independent theme listener or switcher', async () => {
  const host = surfaceHost(async () => response(), {
    hostTheme: 'light',
    osTheme: 'dark',
  });
  try {
    const main = host.mount('main'),
      settings = await openSettings(main);
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.equal(panel.context.theme, 'light');
    assert.equal(host.scheme.size, 0);
    host.osTheme('light');
    await flush();
    assert.equal(panel.context.theme, 'light');
    host.theme('dark');
    await flush();
    assert.equal(panel.context.theme, 'dark');
    host.osTheme('light');
    await flush();
    assert.equal(panel.context.theme, 'dark');
    assert.equal(
      settings.root.querySelector(
        'select:not([aria-label="默认部署位置"]),input[type=radio],[data-theme-toggle]',
      ),
      null,
    );
    assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    main.close();
    settings.close();
    host.dispose();
    assert.equal(host.subscriptions.size, 0);
  } finally {
    host.close();
  }
});

test('connected resources use the same-origin local channel and public inventory reader', async () => {
  const calls = [];
  let reads = 0;
  const inventory = {
    entries: [
      {
        entryId: 'example',
        moduleName: 'example-plugin',
        enabled: true,
        fiberPhase: 'active',
      },
    ],
  };
  const host = surfaceHost(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return response(200, boot());
    },
    {
      remote: {
        pluginInventory: {
          async list() {
            reads++;
            return { ok: true, value: inventory };
          },
        },
      },
    },
  );
  try {
    const main = host.mount('main');
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    await panel.context.fetch('/api/resource/v1/packages?limit=50', {
      method: 'GET',
    });
    assert.equal(
      calls.at(-1).url,
      'https://instance.example.com/i/example/auriga/resources/api/resource/v1/packages?limit=50',
    );
    assert.equal(calls.at(-1).init.credentials, 'same-origin');
    assert.equal(calls.at(-1).init.redirect, 'manual');
    assert.deepEqual(await panel.context.listInstalled(), inventory);
    assert.equal(reads, 1);
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('public inventory Remote failures are rejected without exposing host errors', async () => {
  for (const result of [
    { ok: false, error: { code: 'private-code', message: 'private-message' } },
    { entries: [] },
    undefined,
    new Error('private-transport-error'),
  ]) {
    const host = surfaceHost(async () => response(), {
      remote: {
        pluginInventory: {
          async list() {
            if (result instanceof Error) throw result;
            return result;
          },
        },
      },
    });
    try {
      const main = host.mount('main');
      await flush();
      const panel = main.root.querySelector('auriga-team-panel');
      await assert.rejects(
        () => panel.context.listInstalled(),
        (error) =>
          error.message === 'Auriga DSH surface unavailable' &&
          error.reason === 'unavailable',
      );
      main.close();
      host.dispose();
    } finally {
      host.close();
    }
  }
});
test('the portal binds requests to the mount and exposes only the current member catalog', async () => {
  const calls = [];
  const { portalBoot, portalUrl } = await import('./shell-host.mjs');
  const host = surfaceHost(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return response(200, portalBoot());
    },
    { url: portalUrl },
  );
  try {
    const main = host.mount('main');
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.deepEqual(JSON.parse(JSON.stringify(panel.context.catalogSession)), {
      ...portalBoot().portalCatalog,
      portal: true,
    });
    assert.equal(panel.context.memberResources, undefined);
    await panel.context.fetch('catalog/packages', {
      method: 'GET',
      credentials: 'include',
    });
    assert.equal(
      calls.at(-1).url,
      portalUrl + 'auriga/resources/catalog/packages',
    );
    assert.equal(calls.at(-1).init.credentials, 'same-origin');
    assert.equal(calls.at(-1).init.redirect, 'manual');
    const before = calls.length;
    await assert.rejects(
      panel.context.fetch('https://foreign.example/api'),
      /only accepts/,
    );
    assert.equal(calls.length, before);
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

// React 18 serializes false on custom elements; hidden="false" still hides them.
test('resource tabs expose the trusted element with React 18 attribute semantics', async () => {
  const host = surfaceHost(async () => response());
  let main;
  try {
    main = host.mount('main');
    await flush();
    for (const label of ['market', 'mine', 'overview', 'market']) {
      main.root.querySelector('#auriga-tab-' + label).click();
      await flush();
      const el = main.root.querySelector('auriga-team-panel');
      assert.equal(el.hidden, false);
      if (label !== 'overview')
        assert.equal(el.closest('[role="tabpanel"]').hidden, false);
    }
  } finally {
    main?.close();
    host.dispose();
    host.close();
  }
});

test('Auriga reopens the selected tab with the same trusted panel and bootstrap', async () => {
  let reads = 0;
  const host = surfaceHost(async (url) => {
    if (String(url).endsWith('/auriga/bootstrap')) reads++;
    return response(200, boot());
  });
  try {
    const first = host.mount('main');
    await flush();
    const panel = first.root.querySelector('auriga-team-panel');
    let destroyed = 0;
    panel.destroy = () => destroyed++;
    first.root.querySelector('#auriga-tab-market').click();
    await flush();
    const before = reads;
    first.close();
    assert.equal(panel.isConnected, false);
    assert.ok(panel.context);
    const second = host.mount('main');
    await flush();
    assert.equal(second.root.querySelector('auriga-team-panel'), panel);
    assert.equal(
      second.root.querySelector('#auriga-panel-market').hidden,
      false,
    );
    assert.equal(reads, before);
    second.close();
    host.dispose();
    assert.equal(destroyed, 1);
  } finally {
    host.close();
  }
});

test('shared status polling debounces timeouts and fences explicit denial', async () => {
  let reads = 0;
  let outcome = 'ok';
  let suspensions = 0;
  const value = {
    ...boot(),
    mode: 'connect',
    status: 'connected',
    connection: { connected: true },
    localPanel: {
      source: 'package',
      version: '2.4.6',
      entry: 'auriga/local-panel.js',
      integrity: 'sha384-YQ==',
    },
    fetchBase: null,
  };
  const host = surfaceHost(
    async (url, init) => {
      if (!String(url).endsWith('/auriga/shell/status'))
        return response(200, value);
      reads++;
      if (outcome === 'timeout') {
        return new Promise((_, reject) =>
          init.signal.addEventListener(
            'abort',
            () => reject(new Error('timeout')),
            { once: true },
          ),
        );
      }
      if (outcome === 'denied') return response(401);
      if (outcome === 'forbidden') return response(403);
      return response(200, {
        loggedIn: true,
        connected: true,
        communication: 'ready',
        platform: 'authenticated',
        account: { subject: 'fixture-member', displayName: 'Example Member' },
      });
    },
    { accountLauncher: true, url: 'http://localhost:7000/' },
  );
  Object.defineProperty(host.document, 'hidden', {
    configurable: true,
    value: false,
  });
  try {
    const main = host.mount('main');
    const launcher = host.mount('settings.launcher');
    await flush();
    host.window.customElements.get('auriga-team-panel').suspendCatalog = () =>
      suspensions++;
    assert.equal(reads, 1);
    const settings = await openSettings(main);
    await flush();
    assert.equal(reads, 1);
    main.root.querySelector('#auriga-tab-team').click();
    await flush();
    const team = () =>
      main.root.querySelector('#auriga-panel-team').textContent;
    assert.match(team(), /云平台已连接/);
    outcome = 'timeout';
    for (let failure = 1; failure <= 3; failure++) {
      host.expire(4000);
      host.expire(5000);
      await flush();
      assert.equal(reads, failure + 1);
      assert.equal(team().includes('云平台已连接'), failure < 3);
      assert.equal(suspensions, 0);
    }
    outcome = 'denied';
    host.expire(4000);
    await flush();
    assert.equal(suspensions, 1);
    outcome = 'ok';
    host.expire(4000);
    await flush();
    assert.match(team(), /云平台已连接/);
    outcome = 'forbidden';
    host.expire(4000);
    await flush();
    assert.equal(suspensions, 2);

    const visibility = (hidden) => {
      Object.defineProperty(host.document, 'hidden', {
        configurable: true,
        value: hidden,
      });
      host.document.dispatchEvent(new host.window.Event('visibilitychange'));
    };
    const beforeHidden = reads;
    visibility(true);
    host.expire(4000);
    await flush();
    assert.equal(reads, beforeHidden);
    host.expire(15000);
    await flush();
    assert.equal(reads, beforeHidden + 1);
    visibility(false);
    await flush();
    assert.equal(reads, beforeHidden + 2);
    settings.close();
    launcher.close();
    main.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});
