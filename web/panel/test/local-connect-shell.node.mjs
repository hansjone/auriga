import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  surfaceHost,
  boot as managedBoot,
  flush,
  response,
  openSettings,
  ensureOverlay,
} from './shell-host.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Buffer } from 'node:buffer';
import { Socket } from 'node:net';
import { setTimeout, clearTimeout } from 'node:timers';
import { createSettingsStore } from '../../../clients/dsh-plugin/src/settings/store.js';
import { createSettingsHandler } from '../../../clients/dsh-plugin/src/settings/host.js';
import { createNetworkPreferences } from '../../../clients/dsh-plugin/src/settings/network-preferences.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

// One test-only deadline covers asset I/O, status consumption and DOM commit.
// A generic input exists before Promise.all(state, status) has settled.
function waitForSettings(host, root, statusBody, timeout = 5000) {
  return new Promise((resolve, reject) => {
    let statusComplete = false;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (settled || !statusComplete) return;
      const input =
        root.querySelector('#auriga-platform-address') ||
        root.querySelector('input[aria-label="云平台地址"]') ||
        root.querySelector('input[aria-label="平台地址"]');
      const save = [...root.querySelectorAll('button')].find(
        (button) => button.textContent === '保存',
      );
      // Save stays disabled while the loaded address already matches state.
      if (
        input?.value === 'https://example.com' &&
        /alice/.test(root.textContent) &&
        save
      )
        finish();
    };
    const observer = new host.window.MutationObserver(check);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    const timer = setTimeout(
      () =>
        finish(new Error('settings readiness timed out: ' + root.textContent)),
      timeout,
    );
    statusBody.then(({ ok, data }) => {
      try {
        assert.equal(ok, true, 'settings status response must succeed');
        assert.equal(data.loggedIn, true);
        assert.equal(data.connected, true);
        assert.equal(data.account?.subject, 'alice');
        statusComplete = true;
        check();
      } catch (error) {
        finish(error);
      }
    }, finish);
  });
}

const localBoot = (connected) => ({
  mode: 'connect',
  protocol: 1,
  pluginVersion: '0.0.0',
  status: connected ? 'connected' : 'disconnected',
  connection: {
    connected,
    endpointId: '00000000-0000-4000-8000-000000000001',
    received: 3,
  },
  localPanel: {
    source: 'package',
    version: '0.0.0',
    entry: 'auriga/local-panel.js',
    integrity: 'sha384-YQ==',
  },
  fetchBase: null,
});
const testSystemAddress = 'aur1:1.a.0';
const defaultConsentSnapshot = {
  policyRevision: 1,
  defaults: { conversation: 'ask_each', execution: 'ask_each' },
  organization: {
    available: true,
    revision: 'org-1',
    conversation: 'allow',
    execution: 'allow',
  },
  rules: [],
  pending: [],
};

test('desktop login prefetches after idle and replaces the scope on generation change or logout', async () => {
  let loggedIn = false;
  let generation = 'a'.repeat(64);
  const ownerId = '01900000-0000-7000-8000-000000000001';
  const prefetched = [];
  const cleared = [];
  const suspended = [];
  const resumed = [];
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/auriga/shell/status'))
        return response(200, {
          loggedIn,
          connected: loggedIn,
          account: loggedIn
            ? { subject: ownerId, catalogGeneration: generation }
            : null,
        });
      if (path.endsWith('/auriga/uac/status'))
        return response(200, { available: false });
      assert.ok(path.endsWith('/auriga/bootstrap'), path);
      return response(200, localBoot(true));
    },
    { defined: false, accountLauncher: true, url: 'http://127.0.0.1:12345/' },
  );
  try {
    const launcher = host.mount('settings.launcher');
    await flush();
    assert.equal(
      host.document.querySelector('script[data-auriga-panel]'),
      null,
    );
    loggedIn = true;
    host.expire(15000);
    await flush();
    // Login and overview finish before the idle warmup.
    assert.equal(
      host.document.querySelector('script[data-auriga-panel]'),
      null,
    );
    assert.equal(prefetched.length, 0);
    const main = host.mount('main');
    await flush();
    const script = host.document.querySelector('script[data-auriga-panel]');
    assert.ok(script);
    host.completeScript(
      script,
      class extends host.window.HTMLElement {
        static prefetchCatalog(context) {
          prefetched.push(context.catalogSession);
        }
        static clearCatalog(scope) {
          cleared.push(scope);
        }
        static suspendCatalog(scope) {
          suspended.push(scope);
        }
        static resumeCatalog(scope) {
          resumed.push(scope);
        }
      },
    );
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.ok(panel);
    const firstScope = panel.context.catalogSession;
    assert.equal(firstScope.ownerId, ownerId);
    assert.equal(firstScope.generation, generation);
    host.expire(600);
    await flush();
    assert.deepEqual(prefetched, [firstScope]);
    panel.dispatchEvent(new host.window.CustomEvent('auriga-auth-required'));
    await flush();
    assert.equal(suspended.at(-1), firstScope);
    assert.equal(
      resumed.length,
      0,
      'a resource 401 must wait for the normal status poll',
    );
    assert.equal(
      main.root.querySelector('.auriga-tabpanel > .auriga-banner'),
      null,
    );
    host.expire(4000);
    await flush();
    assert.equal(resumed.at(-1), firstScope);
    generation = 'b'.repeat(64);
    host.expire(4000);
    await flush();
    assert.equal(cleared[0], firstScope);
    const secondScope = panel.context.catalogSession;
    assert.equal(secondScope.generation, generation);
    loggedIn = false;
    host.expire(4000);
    await flush();
    assert.deepEqual(cleared, [firstScope, secondScope]);
    assert.equal(panel.context, undefined);
    loggedIn = true;
    host.expire(4000);
    await flush();
    assert.notEqual(panel.context.catalogSession, secondScope);
    assert.equal(panel.context.catalogSession.generation, generation);
    main.close();
    launcher.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('desktop logout before the idle warmup cancels the market script load', async () => {
  let loggedIn = true;
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/auriga/shell/status'))
        return response(200, {
          loggedIn,
          account: loggedIn ? { subject: 'alice' } : null,
        });
      if (path.endsWith('/auriga/uac/status'))
        return response(200, { available: false });
      return response(200, localBoot(true));
    },
    { defined: false, accountLauncher: true, url: 'http://127.0.0.1:12345/' },
  );
  try {
    const launcher = host.mount('settings.launcher');
    await flush();
    assert.equal(
      host.document.querySelector('script[data-auriga-panel]'),
      null,
    );
    loggedIn = false;
    host.expire(15000);
    await flush();
    host.expire(4000);
    await flush();
    assert.equal(
      host.document.querySelector('script[data-auriga-panel]'),
      null,
    );
    launcher.close();
    host.dispose();
  } finally {
    host.close();
  }
});

const localInventoryPath = '/auriga/resources/catalog/local-inventory';
const localSnapshot = {
  localResources: [
    {
      id: 'plugin:lab-plugin',
      kind: 'plugin',
      name: 'lab-plugin',
      version: '1.2.3',
      state: 'installed',
    },
    {
      id: 'skill:lab-skill',
      kind: 'skill',
      name: 'lab-skill',
      state: 'installed',
    },
  ],
  localInventory: { plugins: 'available', skills: 'available' },
};

const clickTab = async (main, name) => {
  main.root.querySelector('#auriga-tab-' + name).click();
  await flush();
  return main.root.querySelector('#auriga-panel-' + name);
};
const buttonIn = (node, text) =>
  [...node.querySelectorAll('button')].find(
    (button) => button.textContent.trim() === text,
  );

// Use the real ModuleLoader slot on loopback. Both reads are independently
// controlled: a pending bundle must not delay a native inventory observation.
test('desktop startup prewarms local inventory before opening Mine, and offline Mine joins the read without a panel bundle', async () => {
  const pending = deferred(),
    requests = [],
    cloudReads = [];
  const host = surfaceHost(
    async (url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === localInventoryPath) {
        requests.push({ origin: parsed.origin, method: init.method ?? 'GET' });
        return pending.promise;
      }
      if (parsed.pathname.endsWith('/bootstrap'))
        return response(200, localBoot(false));
      if (parsed.pathname.endsWith('/shell/status'))
        return response(200, {
          loggedIn: false,
          connected: false,
          platform: 'unreachable',
        });
      if (parsed.pathname.endsWith('/uac/status'))
        return response(200, { available: false });
      cloudReads.push(parsed.pathname);
      return response(503, {});
    },
    {
      defined: false,
      accountLauncher: true,
      url: 'http://127.0.0.1:12345/',
      settingsFetch: async (url) =>
        response(
          200,
          String(url).endsWith('/desktop')
            ? { desktop: { enabled: true } }
            : {},
        ),
    },
  );
  let launcher, main;
  try {
    launcher = host.mount('settings.launcher');
    await flush();
    assert.equal(
      requests.length,
      1,
      'desktop launcher prewarms before user interaction',
    );
    assert.equal(
      host.document.querySelector('script[data-auriga-panel]'),
      null,
    );
    main = host.mount('main');
    await flush();
    await clickTab(main, 'mine');
    pending.resolve(response(200, localSnapshot));
    await flush();
    const mine = main.root.querySelector('#auriga-panel-mine');
    const inventory = mine.querySelector('.auriga-local-inventory');
    assert.ok(inventory, 'local resource UI does not await the signed panel');
    assert.match(inventory.textContent, /lab-plugin/);
    assert.match(inventory.textContent, /1\.2\.3/);
    assert.match(inventory.textContent, /lab-skill/);
    assert.ok(
      !buttonIn(mine, '平台资源管理') ||
        buttonIn(mine, '平台资源管理').disabled,
    );
    await clickTab(main, 'overview');
    await clickTab(main, 'mine');
    assert.deepEqual(requests, [
      { origin: 'http://127.0.0.1:12345', method: 'GET' },
    ]);
    assert.deepEqual(cloudReads, []);
  } finally {
    pending.resolve(response(503, {}));
    main?.close();
    launcher?.close();
    host.dispose();
    host.close();
  }
});

test('Mine recovers local inventory, then shows the unified signed panel only while platform access is ready', async () => {
  let online = false,
    reads = 0,
    bootstraps = 0;
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      if (path === localInventoryPath)
        return ++reads === 1 ? response(503, {}) : response(200, localSnapshot);
      if (path.endsWith('/shell/status'))
        return response(200, {
          loggedIn: online,
          connected: online,
          platform: online ? 'authenticated' : 'unreachable',
          account: online ? { subject: 'alice' } : null,
        });
      if (path.endsWith('/uac/status'))
        return response(200, { available: false });
      if (path.endsWith('/bootstrap')) {
        bootstraps++;
        return response(200, localBoot(false));
      }
      return response(503, {});
    },
    { url: 'http://127.0.0.1:12345/' },
  );
  let main;
  try {
    main = host.mount('main');
    await flush();
    const mine = await clickTab(main, 'mine');
    assert.match(mine.textContent, /未能读取本机资源/);
    const refresh = buttonIn(mine, '刷新');
    assert.ok(refresh, 'failed local observation remains retryable');
    refresh.click();
    await flush();
    assert.match(mine.textContent, /lab-plugin/);
    assert.equal(reads, 2);
    online = true;
    host.expire(4000);
    await flush();
    const panel = mine.querySelector('auriga-team-panel');
    assert.equal(panel.hidden, false);
    assert.equal(panel.context.mode, 'connect');
    assert.equal(panel.context.catalogSession.ownerId, 'alice');
    assert.equal(buttonIn(mine, '平台资源管理'), undefined);
    assert.equal(mine.querySelector('.auriga-local-inventory'), null);
    online = false;
    host.expire(4000);
    await flush();
    const offlinePanel = mine.querySelector('auriga-team-panel');
    assert.equal(offlinePanel.hidden, true);
    assert.equal(offlinePanel.context, undefined);
    assert.match(
      mine.querySelector('.auriga-local-inventory').textContent,
      /lab-plugin/,
    );
    assert.equal(bootstraps, 1);
  } finally {
    main?.close();
    host.dispose();
    host.close();
  }
});

test('managed Mine stays on the signed resource panel and never requests desktop inventory, even on loopback', async () => {
  const reads = [];
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      reads.push(path);
      return response(200, managedBoot());
    },
    { url: 'http://127.0.0.1:12345/', accountLauncher: true },
  );
  let main, launcher;
  try {
    launcher = host.mount('settings.launcher');
    main = host.mount('main');
    await flush();
    const mine = await clickTab(main, 'mine');
    assert.equal(mine.querySelector('.auriga-local-inventory'), null);
    assert.equal(
      mine.querySelector('auriga-team-panel')?.context?.mode,
      'managed',
    );
    assert.equal(reads.includes(localInventoryPath), false);
  } finally {
    main?.close();
    launcher?.close();
    host.dispose();
    host.close();
  }
});

test('connect resource elements remain hidden until platform sign-in', async () => {
  const host = surfaceHost(async (url) =>
    response(
      200,
      String(url).endsWith('/auriga/shell/status')
        ? {
            configured: true,
            loggedIn: false,
            connected: false,
            platform: 'signed_out',
            brokerAvailable: true,
          }
        : localBoot(false),
    ),
  );
  let main;
  try {
    main = host.mount('main');
    await flush();
    for (const name of ['market', 'mine']) {
      main.root.querySelector('#auriga-tab-' + name).click();
      await flush();
      const element = main.root.querySelector('auriga-team-panel');
      assert.ok(element);
      assert.equal(element.hidden, true);
      assert.ok(element.hasAttribute('hidden'));
    }
  } finally {
    main?.close();
    host.dispose();
    host.close();
  }
});

async function exerciseRealSettings(delayed) {
  const directory = await mkdtemp(join(tmpdir(), 'auriga-shell-settings-'));
  const socket = new Socket();
  let host;
  const shellCommands = [];
  let shellSignedOut = false;
  const gate = deferred(),
    entered = deferred(),
    statusBody = deferred();
  try {
    const store = await createSettingsStore(directory, 'https://example.com');
    const handler = createSettingsHandler({
      uiOrigin: 'https://instance.example.com',
      store,
      networkPreferences: createNetworkPreferences(directory),
      auth: { requestRejection: () => undefined },
      activeOrigin: 'https://example.com',
      deviceName: 'Auriga DSH',
    });
    const calls = [];
    host = surfaceHost(
      async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/shell/command')) {
          shellCommands.push(init);
          if (JSON.parse(init.body).action === 'logout') shellSignedOut = true;
        }
        if (path.endsWith('/uac/status'))
          return response(200, { available: false });
        const data = path.endsWith('/shell/status')
          ? shellSignedOut
            ? { loggedIn: false, platform: 'signed_out' }
            : {
                loggedIn: true,
                connected: true,
                account: { subject: 'alice', displayName: 'alice' },
                network: {
                  connected: true,
                  state: 'ready',
                  systemAddress: testSystemAddress,
                },
                connection: localBoot(true).connection,
                csrf: 'native-csrf',
              }
          : localBoot(true);
        const result = response(200, data);
        if (new URL(url).pathname.endsWith('/shell/status')) {
          result.json = async () => {
            if (delayed === 'status') {
              entered.resolve();
              await gate.promise;
            }
            statusBody.resolve({ ok: result.ok, data });
            return data;
          };
        }
        return result;
      },
      {
        async settingsFetch(url, init = {}) {
          calls.push({ url: String(url), init });
          const req = Readable.from(init.body ? [Buffer.from(init.body)] : []);
          Object.assign(req, {
            url: new URL(url).pathname.replace('/i/example', ''),
            method: init.method ?? 'GET',
            socket,
            headers: {
              host: 'instance.example.com',
              origin: 'https://instance.example.com',
              ...Object.fromEntries(
                Object.entries(init.headers ?? {}).map(([k, v]) => [
                  k.toLowerCase(),
                  v,
                ]),
              ),
            },
          });
          req.rawHeaders = Object.entries(req.headers).flat();
          let status, body;
          if (
            delayed === 'asset' &&
            new URL(url).pathname.endsWith('/view.js')
          ) {
            entered.resolve();
            await gate.promise;
          }
          await handler(req, {
            writeHead(code) {
              status = code;
            },
            end(value) {
              body = value;
            },
          });
          return {
            status,
            ok: status >= 200 && status < 300,
            json: async () => JSON.parse(body),
            text: async () => String(body),
          };
        },
      },
    );
    const main = host.mount('main'),
      settings = await openSettings(main);
    const ready = waitForSettings(host, settings.root, statusBody.promise);
    if (delayed !== 'none') {
      // Hold the real route/body beyond every turn of the old guard.
      // Release by an explicit event, never by guessed I/O latency.
      await Promise.race([entered.promise, ready]);
      let completed = false;
      void ready.then(
        () => {
          completed = true;
        },
        () => {},
      );
      for (let i = 0; i < 100; i++) await flush();
      assert.equal(
        completed,
        false,
        'pending real resource/status is not ready',
      );
      gate.resolve();
    }
    await ready;
    const panel = main.root.querySelector('auriga-team-panel');
    const openSettingsNav = async (label) => {
      const item = [...settings.root.querySelectorAll('button')].find(
        (button) => button.textContent === label,
      );
      assert.ok(item, label);
      item.click();
      await flush();
    };
    await openSettingsNav('消息网络');
    assert.match(
      settings.root.textContent,
      /DSH 系统地址（URL）aur1:1\.a\.0.*已收消息3/,
    );
    assert.doesNotMatch(settings.root.textContent, /公有控制包|本机端点/);
    await openSettingsNav('账户');
    assert.match(settings.root.textContent, /alice/);
    await openSettingsNav('平台连接');
    const input =
      settings.root.querySelector('#auriga-platform-address') ||
      settings.root.querySelector('input[aria-label="云平台地址"]') ||
      settings.root.querySelector('input[aria-label="平台地址"]');
    assert.ok(input, 'real settings asset evaluated in registered native slot');
    input.value = 'https://next.example.com';
    input.onchange({ target: input });
    await flush();
    await [...settings.root.querySelectorAll('button')]
      .find((b) => b.textContent === '保存')
      .onclick();
    await flush();
    assert.match(settings.root.textContent, /已保存/);
    assert.deepEqual((await createSettingsStore(directory)).snapshot(), {
      platformOrigin: 'https://next.example.com',
      deployment: 'cloud',
    });
    assert.equal(
      calls.find((c) => c.url.endsWith('/save')).init.credentials,
      'same-origin',
    );
    assert.ok(calls.some((c) => c.url.endsWith('/view.js')));
    // The explicit native settings action delegates to the shell; no plugin
    // login page or browser-selected navigation participates.
    await openSettingsNav('账户');
    const logout = [...settings.root.querySelectorAll('button')].find(
      (button) => button.textContent === '退出登录',
    );
    assert.ok(logout);
    logout.click();
    await flush();
    assert.deepEqual(host.navigations, []);
    assert.equal(shellCommands.length, 1);
    assert.deepEqual(JSON.parse(shellCommands[0].body), { action: 'logout' });
    assert.equal(shellCommands[0].headers['x-auriga-csrf'], 'native-csrf');
    assert.equal(shellCommands[0].credentials, 'same-origin');
    assert.equal(shellCommands[0].redirect, 'error');
    assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    assert.equal(panel.context, undefined, 'logout discards the catalog scope');
    settings.close();
    assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    assert.equal(panel.context, undefined);
    main.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
    assert.equal(host.subscriptions.size, 0);
  } finally {
    gate.resolve();
    host?.close();
    socket.destroy();
    await rm(directory, { recursive: true, force: true });
  }
}

for (const delayed of ['none', 'asset', 'status']) {
  test(
    'registered settings loads its real authenticated asset and saves through the real API without replacing main: ' +
      delayed,
    () => exerciseRealSettings(delayed),
  );
}

test('local connection state drives the real shell entry and system address settings', async () => {
  for (const [connected, legacyConsent] of [
    [true, false],
    [false, false],
    [true, true],
  ]) {
    let consentReads = 0;
    const consentWrites = [];
    let pending = [
      {
        request: { layer: 'conversation', requestId: 'old-contact' },
        source: { realm: '2', node: '63', userId: 'alice' },
        preview: '旧会话审批',
      },
      {
        request: { layer: 'execution', requestId: 'old-tool' },
        source: { realm: '2', node: '63', userId: 'alice' },
        preview: '待批准的工具执行',
      },
    ];
    const host = surfaceHost(
      async (url) =>
        String(url).endsWith('/auriga/shell/status')
          ? response(200, {
              ...localBoot(connected),
              configured: true,
              loggedIn: true,
              connected,
              communication: connected ? 'ready' : 'idle',
              platform: 'authenticated',
              brokerAvailable: true,
              network: {
                connected,
                state: connected ? 'ready' : 'idle',
                ...(connected ? { systemAddress: testSystemAddress } : {}),
              },
              capabilities: { consent: legacyConsent },
              csrf: 'local-csrf',
              account: { subject: 'alice', catalogGeneration: 'c'.repeat(64) },
            })
          : String(url).includes('/auriga/shell/mail/')
            ? response(200, { items: [], unreadCount: 0 })
            : response(200, localBoot(connected)),
      {
        url: 'http://127.0.0.1:12345/',
        async consentFetch(_url, init) {
          if (init.method === 'POST') {
            const write = JSON.parse(init.body);
            consentWrites.push(write);
            pending = pending.filter(
              (item) => item.request.requestId !== write.requestId,
            );
            return response(200, { ok: true });
          }
          consentReads++;
          return response(200, { ...defaultConsentSnapshot, pending });
        },
        async settingsFetch(url) {
          if (String(url).endsWith('/view.js')) {
            return {
              text: async () =>
                readFileSync(
                  new URL(
                    '../../../clients/dsh-plugin/src/settings/view.js',
                    import.meta.url,
                  ),
                  'utf8',
                ),
            };
          }
          return response(
            200,
            String(url).endsWith('/network-preferences')
              ? { revision: 1, preferences: { receiveMessages: false } }
              : { platformOrigin: '', activeOrigin: '', deployment: 'cloud' },
          );
        },
      },
    );
    try {
      const main = host.mount('main'),
        settings = await openSettings(main);
      await flush();
      await flush();
      const pane = settings.root.querySelector('.auriga-settings-main-inner');
      assert.ok(pane);
      const paneStyle = pane.ownerDocument.defaultView.getComputedStyle(pane);
      assert.equal(paneStyle.width, '100%');
      assert.ok(!paneStyle.maxWidth || paneStyle.maxWidth === 'none');
      const network = [...settings.root.querySelectorAll('button')].find(
        (button) => button.textContent === '消息网络',
      );
      assert.ok(network);
      network.click();
      await flush();
      assert.equal(
        settings.root.textContent.includes(testSystemAddress),
        connected,
      );
      assert.doesNotMatch(settings.root.textContent, /本机端点|公有控制包/);
      assert.match(settings.root.textContent, /已收消息3/);
      assert.doesNotMatch(settings.root.textContent, /尚未配置总部连接/);
      assert.equal(
        settings.root.querySelectorAll(
          '[role="switch"][aria-label="接收网络消息"]',
        ).length,
        1,
      );
      const consent = [...settings.root.querySelectorAll('button')].find(
        (button) => button.textContent === '同意策略',
      );
      assert.equal(Boolean(consent), legacyConsent);
      if (consent) {
        consent.click();
        await flush();
        await flush();
        assert.match(settings.root.textContent, /是否允许自动执行工具/);
        assert.match(settings.root.textContent, /待批准的工具执行/);
        assert.doesNotMatch(
          settings.root.textContent,
          /是否允许对方建立对话|旧会话审批/,
        );
        const allow = [...settings.root.querySelectorAll('button')].find(
          (button) => button.textContent === '允许本次',
        );
        assert.ok(allow);
        await allow.onclick();
        assert.deepEqual(consentWrites, [
          {
            layer: 'execution',
            requestId: 'old-tool',
            choice: 'allow_once',
            expectedRevision: 1,
          },
        ]);
        assert.doesNotMatch(settings.root.textContent, /待批准的工具执行/);
      }
      const tabs = [...main.root.querySelectorAll('.auriga-nav-item')];
      assert.deepEqual(
        tabs.map((tab) => tab.getAttribute('aria-label')),
        ['首页', '资源市场', '我的资源', 'Team 工具', '邮件', '主题', '设置'],
      );
      const readsBeforeMail = consentReads;
      tabs[4].click();
      await flush();
      await flush();
      const mail = main.root.querySelector('.auriga-mail');
      assert.ok(mail);
      assert.match(mail.textContent, /收件箱/);
      assert.match(mail.textContent, /写信/);
      assert.match(mail.textContent, /收信不会启动模型/);
      assert.match(mail.textContent, /Agent 设置/);
      assert.match(mail.textContent, /仅看本页待处理/);
      assert.equal(main.root.querySelector('.auriga-consent'), null);
      assert.equal(consentReads, readsBeforeMail);
      tabs[3].click();
      await flush();
      await flush();
      const start = [...main.root.querySelectorAll('button')].find(
        (b) => b.textContent === '在会话中使用 Team 工具',
      );
      // Team tools render only with a connected platform; otherwise the tab
      // shows the platform state and the next step instead of a dead button.
      assert.equal(!!start, connected, main.root.textContent);
      assert.match(
        main.root.textContent,
        connected ? /平台已连接/ : /已登录，平台连接不可用.*前往设置/,
      );
      main.close();
      settings.close();
      host.dispose();
    } finally {
      host.close();
    }
  }
});
test('desktop resource port uses current local CSRF and keeps member credentials out of browser requests', async () => {
  const calls = [];
  let loggedIn = true;
  const host = surfaceHost(async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    if (path.endsWith('/shell/status'))
      return response(200, { loggedIn, csrf: 'test-csrf' });
    if (path.includes('/resources/local/')) return response(200, { ok: true });
    return response(200, {
      ...localBoot(true),
      memberResourcesAvailable: true,
    });
  });
  try {
    const main = host.mount('main');
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    const port = panel.context.memberResources;
    assert(port);
    await port.list();
    const input = {
      packageId: 'package',
      versionId: 'version',
      action: 'install',
      key: 'intent',
    };
    await port.apply(input);
    const post = calls.find(({ path }) =>
      path.endsWith('/resources/local/actions'),
    );
    assert.equal(post.init.method, 'POST');
    assert.equal(post.init.headers['X-Auriga-CSRF'], 'test-csrf');
    assert.deepEqual(JSON.parse(post.init.body), input);
    assert.equal(post.init.redirect, 'error');
    assert.equal(post.init.credentials, 'same-origin');
    assert.equal(post.init.headers.authorization, undefined);
    loggedIn = false;
    await assert.rejects(port.apply(input), { reason: 'auth' });
    assert.equal(
      calls.filter(({ path }) => path.endsWith('/resources/local/actions'))
        .length,
      1,
    );
    main.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});
test('connection bootstrap without an explicit validated status cannot claim connected', async () => {
  const value = localBoot(true);
  delete value.connection;
  const host = surfaceHost(async () => response(200, value));
  try {
    const main = host.mount('main');
    await flush();
    assert.equal(main.root.querySelector('auriga-team-panel'), null);
    main.root.querySelector('#auriga-tab-market').click();
    await flush();
    assert.match(
      main.root.querySelector('#auriga-panel-market').textContent,
      /验证未通过/,
    );
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

for (const consent of [false, undefined])
  test(
    'R2 shell omits unsupported first-contact UI and never reads a snapshot: ' +
      consent,
    async () => {
      let snapshots = 0;
      const host = surfaceHost(
        async (url) =>
          response(
            200,
            new URL(url).pathname.endsWith('/status')
              ? {
                  loggedIn: true,
                  connected: true,
                  account: { subject: 'alice', displayName: 'Alice' },
                  capabilities: { consent },
                }
              : localBoot(true),
          ),
        {
          consentFetch() {
            snapshots++;
            throw Error('unsupported consent');
          },
        },
      );
      try {
        const main = host.mount('main'),
          settings = await openSettings(main);
        await flush();
        assert.equal(main.root.querySelector('.auriga-consent'), null);
        assert.equal(settings.root.querySelector('.auriga-consent'), null);
        assert.doesNotMatch(settings.root.textContent, /首联授权|暂时无法加载/);
        assert.equal(snapshots, 0);
        main.close();
        settings.close();
        host.dispose();
        assert.equal(host.subscriptions.size, 0);
        assert.equal(host.counts.timers.size, 0);
      } finally {
        host.close();
      }
    },
  );

test('managed consent children use independent hooks and the authenticated HTTP bridge without replacing the main panel', async () => {
  let snapshot = {
    ...defaultConsentSnapshot,
    pending: [
      {
        request: { layer: 'conversation', requestId: 'contact-1' },
        source: { realm: '2', node: '63', userId: 'alice' },
        preview: '<script>untrusted</script>',
      },
    ],
  };
  const writes = [];
  const host = surfaceHost(
    async (url) =>
      response(
        200,
        new URL(url).pathname.endsWith('/status')
          ? {
              mode: 'managed',
              loggedIn: true,
              connected: true,
              account: { subject: 'alice' },
              capabilities: { consent: true },
              csrf: 'native-csrf',
            }
          : managedBoot(),
      ),
    {
      async consentFetch(_url, init) {
        if (init.method === 'POST') {
          writes.push(init);
          snapshot = { ...snapshot, pending: [] };
          return response(200, { ok: true });
        }
        return response(200, snapshot);
      },
    },
  );
  try {
    const main = host.mount('main'),
      settings = await openSettings(main);
    await flush();
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    const context = panel.context;
    const inboxTab = main.root.querySelector('#auriga-tab-inbox');
    assert.ok(inboxTab);
    inboxTab.click();
    await flush();
    const inbox = main.root.querySelector('.auriga-consent');
    assert.match(inbox.textContent, /<script>untrusted<\/script>/);
    assert.equal(inbox.querySelector('script'), null);
    // Settings unmounts when the activity tab leaves; reopen before nav asserts.
    main.root.querySelector('#auriga-tab-settings')?.click();
    await flush();
    await flush();
    const consentNav = [...settings.root.querySelectorAll('button')].find(
      (button) => button.textContent === '同意策略',
    );
    assert.ok(consentNav);
    consentNav.click();
    await flush();
    await flush();
    assert.equal(
      settings.root.querySelectorAll('.auriga-consent .auriga-setting-select')
        .length,
      2,
    );
    const allow = [...inbox.querySelectorAll('button')].find(
      (element) => element.textContent === '允许本次',
    );
    await allow.onclick();
    await flush();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].headers['X-Auriga-CSRF'], 'native-csrf');
    assert.equal(writes[0].credentials, 'same-origin');
    assert.deepEqual(JSON.parse(writes[0].body), {
      layer: 'conversation',
      requestId: 'contact-1',
      choice: 'allow_once',
      expectedRevision: 1,
    });
    assert.match(
      main.root.querySelector('.auriga-consent').textContent,
      /暂无待处理请求/,
    );
    settings.close();
    assert.equal(main.root.querySelector('auriga-team-panel'), panel);
    assert.equal(panel.context, context);
    main.close();
    host.dispose();
    assert.equal(host.subscriptions.size, 0);
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

test('managed settings retain conversation policy when panel bootstrap is unavailable', async () => {
  const host = surfaceHost(
    async (url) =>
      new URL(url).pathname.endsWith('/auriga/shell/status')
        ? response(200, {
            mode: 'managed',
            loggedIn: true,
            connected: true,
            account: { subject: 'alice' },
            capabilities: { consent: true },
          })
        : response(502, { code: 'common.unavailable' }),
    {
      consentFetch: async () =>
        response(200, {
          ...defaultConsentSnapshot,
          pending: [
            {
              request: { layer: 'execution', requestId: 'managed-tool' },
              source: { realm: '2', node: '63', userId: 'alice' },
              preview: '托管执行待办',
            },
          ],
        }),
    },
  );
  try {
    const main = host.mount('main');
    const settings = await openSettings(main);
    await flush();
    await flush();
    const consent = [...settings.root.querySelectorAll('button')].find(
      (button) => button.textContent === '同意策略',
    );
    assert.ok(consent);
    consent.click();
    await flush();
    await flush();
    assert.match(settings.root.textContent, /是否允许对方建立对话/);
    assert.match(settings.root.textContent, /是否允许自动执行工具/);
    assert.doesNotMatch(settings.root.textContent, /托管执行待办/);
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('connect resource context mounts the authenticated Node catalogue proxy', async () => {
  const calls = [];
  const host = surfaceHost(async (url, init) => {
    calls.push({ url: String(url), init });
    return response(200, localBoot(true));
  });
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
    assert.equal(calls.at(-1).init.headers, undefined);
    main.close();
    host.dispose();
  } finally {
    host.close();
  }
});

test('local UAC scan works without a platform: waiting → scanned → signed in, hidden when not configured', async () => {
  for (const configured of [true, false]) {
    const writes = [];
    const challenge = (state) => ({
      id: '00000000-0000-4000-8000-0000000000aa',
      state,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      qr: { size: 29, path: 'M4 4h1v1h-1z' },
      correlationId: '00000000-0000-4000-8000-0000000000bb',
    });
    let uac = {
      available: configured,
      state: 'signed_out',
      ownerBound: false,
      csrf: 'uac-csrf',
      platformLink: 'none',
    };
    const replies = [
      { ...uac, challenge: challenge('waiting') },
      { ...uac, challenge: challenge('scanned') },
      {
        ...uac,
        state: 'authenticated',
        ownerBound: true,
        empNo: 'A1001',
        loginAt: new Date(0).toISOString(),
        verifiedAt: new Date(0).toISOString(),
        revalidation: 'ok',
        challenge: { ...challenge('authenticated'), qr: undefined },
      },
    ];
    const host = surfaceHost(
      async (url, init = {}) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/auriga/uac/status')) return response(200, uac);
        if (path.includes('/auriga/uac/')) {
          writes.push({ path, init });
          uac = replies.shift();
          return response(200, uac);
        }
        if (path.endsWith('/auriga/shell/status'))
          return response(200, {
            available: true,
            configured: false,
            loggedIn: false,
          });
        return response(200, {
          ...localBoot(false),
          mode: 'standalone',
          status: 'unconfigured',
          connection: undefined,
        });
      },
      { url: 'http://127.0.0.1:12345/', accountLauncher: true },
    );
    try {
      const main = host.mount('main');
      const launcher = host.mount('settings.launcher');
      const overlay = ensureOverlay(host);
      await flush();
      await flush();
      const text = () =>
        (overlay?.root?.textContent || '') + (main.root.textContent || '');
      assert.match(main.root.textContent, /未配置平台/);
      if (!configured) {
        assert.doesNotMatch(text(), /本机身份|获取二维码/);
        launcher.close();
        main.close();
        overlay?.close();
        host.dispose();
        continue;
      }
      const login = launcher.root.querySelector(
        'button[data-signed-out="true"]',
      );
      assert.ok(login, main.root.textContent);
      login.click();
      await flush();
      await flush();
      // Modal UAC caption is「公司扫码登录」; waiting state is the QR + progressbar.
      assert.match(text(), /公司扫码登录|Company QR sign-in|本机身份|UAC 扫码/);
      assert.ok(
        overlay.root.querySelector('svg[role="img"] path') ||
          main.root.querySelector('svg[role="img"] path'),
        text(),
      );
      assert.ok(
        overlay.root.querySelector('[role="progressbar"]') ||
          main.root.querySelector('[role="progressbar"]'),
        text(),
      );
      assert.equal(writes[0].init.headers['X-Auriga-CSRF'], 'uac-csrf');
      host.expire(2000);
      await flush();
      assert.match(text(), /已扫码，请在手机上确认/);
      host.expire(2000);
      await flush();
      assert.match(text(), /本地登录已登录/);
      assert.equal(
        overlay.root.querySelector('svg[role="img"]') ||
          main.root.querySelector('svg[role="img"]'),
        null,
      );
      assert.deepEqual(
        writes.map((w) => w.path.split('/').pop()),
        ['start', 'poll', 'poll'],
      );
      assert.equal(JSON.parse(writes[1].init.body).id, challenge('x').id);
      const authenticated = uac;
      for (const lastOutcome of [
        'revalidation_rejected',
        'revalidation_unreachable',
        'user_logout',
      ]) {
        uac = {
          ...authenticated,
          state: 'signed_out',
          lastOutcome,
          // An older response can retain the previous successful challenge.
          challenge: challenge('authenticated'),
        };
        host.expire(15000);
        await flush();
        await flush();
        // Successful local sign-in closes the overlay when the platform is
        // Unconfigured hosts return to the signed-out local status.
        assert.doesNotMatch(main.root.textContent, /登录成功|已登录本机/);
        const home = main.root.querySelector('#auriga-panel-overview');
        assert.match(home.textContent, /本地登录未登录/);
        assert.ok(
          [...home.querySelectorAll('button')].every(
            (button) => !/公司扫码登录|配置平台地址/.test(button.textContent),
          ),
        );
        assert.equal(overlay.root.querySelector('svg[role="img"]'), null);
      }
      launcher.close();
      main.close();
      overlay?.close();
      host.dispose();
    } finally {
      host.close();
    }
  }
});

test('company sign-in stays visible while the platform reconnects without requesting another scan', async () => {
  let local = { available: true, state: 'authenticated', empNo: 'A1001' };
  let platform = 'authenticated';
  const writes = [];
  const host = surfaceHost(
    async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST') writes.push(path);
      if (path.endsWith('/auriga/shell/command')) {
        const command = JSON.parse(init.body);
        assert.equal(command.action, 'inline_advance');
        assert.equal(command.input.formId, 'mfa');
        platform = 'authenticated';
        return response(200, {});
      }
      if (path.endsWith('/auriga/uac/status')) return response(200, local);
      if (path.endsWith('/auriga/uac/start')) {
        local = {
          ...local,
          challenge: {
            id: '00000000-0000-4000-8000-0000000000aa',
            state: 'waiting',
            expiresAt: new Date(Date.now() + 60000).toISOString(),
            qr: { size: 29, path: 'M4 4h1v1h-1z' },
          },
        };
        return response(200, local);
      }
      if (path.endsWith('/auriga/uac/poll')) {
        local = { available: true, state: 'authenticated', empNo: 'A1001' };
        return response(200, local);
      }
      if (path.endsWith('/auriga/shell/status')) {
        const connected = platform === 'authenticated';
        return response(200, {
          configured: true,
          brokerAvailable: true,
          loggedIn: connected,
          connected,
          platform,
          localUacProof: !connected,
          csrf: 'shell-csrf',
          inlineLogin: connected
            ? undefined
            : {
                providerId: 'team',
                providers: [],
                step: {
                  type: 'form',
                  formId: 'mfa',
                  fields: [{ name: 'code', kind: 'text' }],
                },
              },
          account: connected ? { subject: 'alice' } : null,
        });
      }
      return response(200, localBoot(true));
    },
    {
      url: 'http://127.0.0.1:12345/',
      settingsFetch: async (url) => {
        if (String(url).endsWith('/view.js'))
          return new Response(
            readFileSync(
              new URL(
                '../../../clients/dsh-plugin/src/settings/view.js',
                import.meta.url,
              ),
              'utf8',
            ),
          );
        return response(200, {
          mode: 'connect',
          platformOrigin: 'https://example.com',
        });
      },
    },
  );
  const main = host.mount('main');
  const overlay = ensureOverlay(host);
  try {
    await flush();
    await flush();
    const overview = main.root.querySelector('#auriga-panel-overview');
    for (const state of ['reauth_required', 'unreachable', 'authenticated']) {
      platform = state;
      host.expire(4000);
      host.expire(15000);
      await flush();
      await flush();
      assert.match(overview.textContent, /本地登录已登录/);
      assert.doesNotMatch(
        overview.textContent,
        /重新扫码|重试连接|平台登录已过期|登录平台|部分云平台功能暂不可用/,
      );
      assert.equal(overlay.root.textContent.trim(), '');
    }
    platform = 'authenticating';
    host.expire(4000);
    host.expire(15000);
    await flush();
    assert.equal(overlay.root.textContent.trim(), '');
    const settings = await openSettings(main);
    await flush();
    const verifyPlatform = [...settings.root.querySelectorAll('button')].find(
      (el) => el.textContent === '完成平台验证',
    );
    assert.ok(verifyPlatform, settings.root.textContent);
    verifyPlatform.click();
    await flush();
    await flush();
    const form = overlay.root.querySelector('form');
    assert.ok(form);
    form.dispatchEvent(
      new host.window.Event('submit', { bubbles: true, cancelable: true }),
    );
    await flush();
    await flush();
    assert.deepEqual(
      writes.map((path) => path.split('/').at(-1)),
      ['command'],
    );
    writes.length = 0;
    local = {
      available: true,
      state: 'signed_out',
      lastOutcome: 'revalidation_rejected',
      csrf: 'local-csrf',
    };
    host.expire(15000);
    await flush();
    assert.match(overview.textContent, /本地登录未登录/);
    assert.deepEqual(writes, []);
    const signIn = [...settings.root.querySelectorAll('button')].find(
      (el) => el.textContent === '登录',
    );
    assert.ok(signIn, settings.root.textContent);
    signIn.click();
    await flush();
    await flush();
    assert.ok(overlay.root.querySelector('svg[role="img"] path'));
    host.expire(2000);
    await flush();
    await flush();
    assert.deepEqual(
      writes.map((path) => path.split('/').at(-1)),
      ['start', 'poll'],
    );
    assert.equal(overlay.root.textContent.trim(), '');
  } finally {
    main.close();
    overlay.close();
    host.dispose();
    host.close();
  }
});

for (const locale of ['zh-CN', 'en-US']) {
  test(
    'platform authentication stays connected independently of Team: ' + locale,
    async () => {
      const status = {
        configured: true,
        brokerAvailable: true,
        loggedIn: true,
        connected: true,
        platform: 'authenticated',
        communication: 'unavailable',
        network: { connected: false },
      };
      const host = surfaceHost(
        async (url) => {
          const path = new URL(url).pathname;
          if (path.endsWith('/auriga/shell/status'))
            return response(200, status);
          if (path.endsWith('/auriga/uac/status'))
            return response(200, { available: false });
          return response(200, localBoot(false));
        },
        { locale },
      );
      const main = host.mount('main');
      try {
        await flush();
        await flush();
        const overview = main.root.querySelector('#auriga-panel-overview');
        assert.match(
          overview.textContent,
          locale === 'zh-CN'
            ? /云平台已连接Team暂未开放消息网络未就绪/
            : /Cloud platformConnectedTeamNot available yetMessage networkNot ready/,
        );
        assert.doesNotMatch(
          overview.textContent,
          /已认证，Team 通信未就绪|Authenticated; Team/,
        );
      } finally {
        main.close();
        host.dispose();
        host.close();
      }
    },
  );
}

test('Team availability follows the live authenticated shell without reloading bootstrap', async () => {
  const status = {
    available: true,
    configured: true,
    brokerAvailable: true,
    loggedIn: false,
    connected: false,
    platform: 'signed_out',
  };
  let shell = response(200, status);
  let bootstraps = 0;
  const host = surfaceHost(async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auriga/shell/status')) return shell;
    if (path.endsWith('/auriga/uac/status'))
      return response(200, { available: false });
    if (path.endsWith('/auriga/bootstrap')) bootstraps++;
    return response(200, localBoot(false));
  });
  const main = host.mount('main');
  try {
    await flush();
    await flush();
    main.root.querySelector('#auriga-tab-team').click();
    await flush();
    const team = main.root.querySelector('#auriga-panel-team');
    const overview = main.root.querySelector('#auriga-panel-overview');
    const assertState = (connected, state, overviewState = state) => {
      assert.equal(team.hidden, false);
      assert.equal(
        [...team.querySelectorAll('button')].some(
          (button) =>
            button.textContent === '在会话中使用 Team 工具' && !button.disabled,
        ),
        connected,
      );
      // Overview uses status chips; Team keeps the platformBlocked copy.
      assert.match(overview.textContent, overviewState);
      assert.match(team.textContent, state);
    };
    const update = async (next) => {
      shell = next;
      host.expire(4000);
      await flush();
    };
    const signedIn = {
      ...status,
      loggedIn: true,
      platform: 'authenticated',
      account: {
        displayName: 'Alice',
        avatarUrl: 'https://profile.example.com/alice.png',
      },
    };
    const connected = { ...signedIn, connected: true, communication: 'ready' };
    assertState(false, /未登录平台/, /云平台.*未连接/);
    await update(response(200, signedIn));
    assert.equal(overview.querySelector('img'), null);
    assert.doesNotMatch(overview.textContent, /Alice/);
    assertState(
      false,
      /已登录，平台连接不可用/,
      /云平台.*已保留平台身份，连接未就绪/,
    );
    await update(response(200, connected));
    assertState(true, /平台已连接/, /云平台.*已连接/);
    assert.match(overview.textContent, /Team暂未开放/);
    assert.match(overview.textContent, /消息网络未就绪/);
    for (const communication of ['idle', 'connecting', undefined]) {
      await update(response(200, { ...connected, communication }));
      assertState(false, /Team暂未开放/, /云平台.*已连接/);
      assert.doesNotMatch(overview.textContent, /已认证，Team 通信未就绪/);
    }
    await update(response(200, { ...connected, communication: 'unavailable' }));
    assertState(false, /Team暂未开放/, /云平台.*已连接/);
    await update(response(200, connected));
    assertState(true, /平台已连接/, /云平台.*已连接/);
    await update(
      response(200, { ...status, platform: 'revoked', connected: true }),
    );
    assertState(false, /平台登录已过期/, /云平台.*需要重新验证平台身份/);
    assert.equal(overview.querySelector('img'), null);
    await update(response(200, connected));
    assertState(true, /平台已连接/, /云平台.*已连接/);
    await update(response(503, {}));
    assertState(true, /平台已连接/, /云平台.*已连接/);
    await update(response(503, {}));
    assertState(true, /平台已连接/, /云平台.*已连接/);
    await update(response(503, {}));
    assertState(false, /平台不可达/, /云平台/);
    assert.equal(bootstraps, 1);
  } finally {
    main.close();
    host.dispose();
    host.close();
  }
});

test('Auriga Home rotates the five posters only while visible and permits manual selection', async () => {
  const host = surfaceHost(
    async (url) =>
      new URL(url).pathname.endsWith('/auriga/bootstrap')
        ? response(200, localBoot(false))
        : response(404, {}),
    {
      settingsFetch: async () =>
        response(200, { desktop: null, desktopVersion: '4.5.6' }),
    },
  );
  const main = host.mount('main');
  const { root } = main;
  const poster = () => root.querySelector('.auriga-home-poster');
  const feature = () => poster().getAttribute('data-feature');
  const timer = () =>
    [...host.counts.timers].find(([, value]) => value.delay === 6000)?.[0];
  const rotate = async (expected) => {
    host.expire(6000);
    await flush();
    assert.equal(feature(), expected);
  };
  const button = (label) =>
    root.querySelector(
      '.auriga-home-carousel button[aria-label="' + label + '"]',
    );
  const setVisibility = (hidden) => {
    Object.defineProperty(host.document, 'hidden', {
      configurable: true,
      value: hidden,
    });
    host.document.dispatchEvent(new host.window.Event('visibilitychange'));
  };
  try {
    await flush();
    await flush();
    assert.equal(
      root.querySelector('#auriga-tab-overview').getAttribute('aria-label'),
      '首页',
    );
    assert.match(
      root.querySelector('.auriga-home-header').textContent,
      /Auriga DSHv4.5.6探索未至之境/,
    );
    assert.equal(root.querySelectorAll('.auriga-home-state').length, 4);
    assert.equal(root.querySelectorAll('.auriga-home button').length, 7);
    assert.equal(root.querySelector('.auriga-home a, .auriga-home img'), null);
    assert.equal(feature(), 'market');
    assert.ok(timer());
    assert.ok(poster().querySelector('svg'));
    for (const id of ['memory', 'theme', 'resources', 'team', 'market'])
      await rotate(id);
    const previousTimer = timer();
    button('上一张').click();
    await flush();
    assert.equal(feature(), 'team');
    assert.match(poster().textContent, /敬请期待/);
    assert.ok(timer());
    assert.notEqual(timer(), previousTimer);
    button('我的资源').click();
    await flush();
    assert.equal(feature(), 'resources');
    assert.equal(button('我的资源').getAttribute('aria-current'), 'true');
    button('下一张').click();
    await flush();
    assert.equal(feature(), 'team');
    const carousel = root.querySelector('.auriga-home-carousel');
    carousel.onmouseenter();
    await flush();
    assert.equal(timer(), undefined);
    await rotate('team');
    carousel.onmouseleave();
    await flush();
    await rotate('market');
    setVisibility(true);
    assert.equal(timer(), undefined);
    await rotate('market');
    setVisibility(false);
    assert.ok(timer());
    const motion = host.window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.matches = true;
    motion.dispatchEvent(new host.window.Event('change'));
    assert.equal(timer(), undefined);
    button('记忆').click();
    await flush();
    assert.equal(feature(), 'memory');
    motion.matches = false;
    motion.dispatchEvent(new host.window.Event('change'));
    assert.ok(timer());
    root.querySelector('#auriga-tab-market').click();
    await flush();
    assert.equal(timer(), undefined);
    await rotate('memory');
    root.querySelector('#auriga-tab-overview').click();
    await flush();
    assert.ok(timer());
    assert.equal(feature(), 'memory');
    main.close();
    assert.equal(timer(), undefined);
    setVisibility(false);
    motion.dispatchEvent(new host.window.Event('change'));
    assert.equal(timer(), undefined);
  } finally {
    if (main.alive !== false) main.close();
    host.close();
  }
});

test('authenticated sidebar warms market after short idle without opening Main', async () => {
  const scopes = [];
  let bootstraps = 0;
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/shell/status'))
        return response(200, {
          mode: 'connect',
          loggedIn: true,
          platform: 'authenticated',
          account: {
            subject: 'fixture-member',
            catalogGeneration: 'a'.repeat(64),
          },
        });
      if (path.endsWith('/uac/status'))
        return response(200, { available: false });
      if (path.endsWith('/bootstrap')) {
        bootstraps++;
        return response(200, localBoot(true));
      }
      return response(503, {});
    },
    { defined: false, accountLauncher: true, url: 'http://127.0.0.1:12345/' },
  );
  try {
    const sidebar = host.mount('settings.launcher');
    await flush();
    assert.equal(bootstraps, 0);
    host.expire(600);
    await flush();
    assert.equal(bootstraps, 1);
    const script = host.document.querySelector('script[data-auriga-panel]');
    assert.ok(script);
    host.completeScript(
      script,
      class extends host.window.HTMLElement {
        static prefetchCatalog(context) {
          scopes.push(context.catalogSession);
        }
      },
    );
    await flush();
    assert.equal(scopes.length, 1);
    assert.equal(host.document.querySelector('auriga-team-panel'), null);
    const main = host.mount('main');
    await flush();
    assert.equal(bootstraps, 1);
    assert.equal(
      main.root.querySelector('auriga-team-panel').context.catalogSession,
      scopes[0],
    );
    main.close();
    sidebar.close();
    host.dispose();
    assert.equal(host.counts.timers.size, 0);
  } finally {
    host.close();
  }
});

test('cancelled prefetch leaves the market module loading for the foreground', async () => {
  let generation = 'a'.repeat(64);
  const host = surfaceHost(
    async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/shell/status'))
        return response(200, {
          loggedIn: true,
          platform: 'authenticated',
          account: { subject: 'fixture-member', catalogGeneration: generation },
        });
      if (path.endsWith('/uac/status'))
        return response(200, { available: false });
      return response(200, localBoot(true));
    },
    { defined: false, accountLauncher: true, url: 'http://127.0.0.1:12345/' },
  );
  try {
    const sidebar = host.mount('settings.launcher');
    await flush();
    host.expire(600);
    await flush();
    const script = host.document.querySelector('script[data-auriga-panel]');
    assert.ok(script);
    const main = host.mount('main');
    await clickTab(main, 'market');
    assert.equal(
      host.document.querySelectorAll('script[data-auriga-panel]').length,
      1,
    );
    generation = 'b'.repeat(64);
    host.expire(4000);
    await flush();
    assert.equal(script.isConnected, true);
    host.completeScript(script);
    await flush();
    const panel = main.root.querySelector('auriga-team-panel');
    assert.equal(panel?.context.catalogSession.generation, generation);
    assert.equal(main.root.querySelector('[role="alert"]'), null);
    main.close();
    sidebar.close();
  } finally {
    host.dispose();
    host.close();
  }
});

test('built market reloads the active tab after a switch and a sign-out/sign-in', async () => {
  const output = await build({
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'silent',
    build: { write: false },
  });
  const source = output.output.find((entry) => entry.type === 'chunk').code;
  let owner = 'first-member';
  let generation = 'a'.repeat(64);
  const marketRequests = [];
  const host = surfaceHost(
    async (url, init) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/shell/status'))
        return response(200, {
          loggedIn: !!owner,
          platform: owner ? 'authenticated' : 'signed_out',
          account: owner && { subject: owner, catalogGeneration: generation },
        });
      if (path.endsWith('/uac/status'))
        return response(200, { available: false });
      if (path.endsWith('/bootstrap')) return response(200, localBoot(true));
      if (path.endsWith('/catalog/installations'))
        return Response.json({ items: [], identity: { ownerId: owner } });
      if (path.endsWith('/catalog/local-inventory'))
        return Response.json({ localResources: [] });
      if (path.endsWith('/catalog/packages')) {
        const scope = new globalThis.Headers(init.headers);
        marketRequests.push([
          scope.get('x-auriga-catalog-owner'),
          scope.get('x-auriga-catalog-generation'),
        ]);
        return Response.json({
          total: 1,
          items: [
            {
              id: '01900000-0000-7000-8000-000000000001',
              name: 'Market ' + generation[0],
              kind: 'plugin',
              tenantId: '01900000-0000-7000-8000-000000000002',
              ownerId: '01900000-0000-7000-8000-000000000003',
              revision: 1,
              enabled: true,
            },
          ],
        });
      }
      return Response.json({}, { status: 404 });
    },
    { defined: false, url: 'http://127.0.0.1:12345/' },
  );
  try {
    const main = host.mount('main');
    await flush();
    const script = host.document.querySelector('script[data-auriga-panel]');
    assert.ok(script);
    vm.runInNewContext(source.replace(/export\s*\{[^}]*\};?\s*$/, ''), {
      HTMLElement: host.window.HTMLElement,
      customElements: host.window.customElements,
      document: host.document,
      CustomEvent: host.window.CustomEvent,
      ShadowRoot: host.window.ShadowRoot,
      AbortController: globalThis.AbortController,
      AbortSignal: globalThis.AbortSignal,
      URLSearchParams: globalThis.URLSearchParams,
      setTimeout,
      clearTimeout,
    });
    host.completeScript(
      script,
      host.window.customElements.get('auriga-team-panel'),
    );
    await clickTab(main, 'market');
    const panel = main.root.querySelector('auriga-team-panel');
    const update = async (nextOwner, nextGeneration) => {
      owner = nextOwner;
      generation = nextGeneration;
      host.expire(4000);
      await flush();
    };
    const expectMarket = () => {
      assert.equal(main.root.querySelector('auriga-team-panel'), panel);
      assert.equal(
        main.root.querySelector('#auriga-panel-market').hidden,
        false,
      );
      assert.equal(
        panel.shadowRoot.querySelector('.resource-heading h3')?.textContent,
        'Market ' + generation[0],
      );
      assert.deepEqual(marketRequests.at(-1), [owner, generation]);
    };
    expectMarket();
    await update('second-member', 'b'.repeat(64));
    expectMarket();
    await update(null, generation);
    assert.equal(panel.shadowRoot.querySelector('.resource-card'), null);
    await update('second-member', 'c'.repeat(64));
    expectMarket();
    main.close();
  } finally {
    host.dispose();
    host.close();
  }
});
