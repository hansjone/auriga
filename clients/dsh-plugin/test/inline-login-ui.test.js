/* global structuredClone */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalUacIdentity } from '../src/local/uac/session.js';
import { createUacRoutes } from '../src/local/uac/routes.js';
import vm from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import * as overviewModule from '../src/shell/overview.js';
import * as settingsModule from '../src/settings/ui.js';
import { createSettingsIcons } from '../src/settings/icons.js';
import * as mailModule from '../src/shell/mail.js';
import { setImmediate } from 'node:timers';
import { JSDOM } from 'jsdom';

// A React hook/element harness: tests actual registered component handlers.
// It does not pretend to implement native ModuleLoader resolution or rendering.
async function fixture(http, options = {}) {
  const api = undefined,
    locale = options.locale ?? 'zh';
  const dom = new JSDOM('<!doctype html>', {
    url: options.url ?? 'http://127.0.0.1:12345/',
    pretendToBeVisual: options.visible ?? false,
  });
  if (options.hash) dom.window.history.replaceState(null, '', options.hash);
  if (options.downloads) {
    Object.defineProperty(dom.window, 'crypto', { value: webcrypto });
    dom.window.HTMLAnchorElement.prototype.click = function () {
      options.downloads.push({ name: this.download, href: this.href });
    };
  }
  if (options.skipped)
    dom.window.sessionStorage.setItem('auriga.login.skipped', '1');
  Object.defineProperty(dom.window.navigator, 'locks', {
    value: options.locks ?? lockManager(),
  });
  const intervals = new Map();
  const timeouts = new Map();
  const surfaceValues = new Map();
  let intervalId = 0;
  let timeoutId = 0;
  let module;
  let values = [],
    effects = [],
    cursor = 0;
  const React = {
    useId: () => 'test-carousel',
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(Infinity),
    }),
    useState(initial) {
      const i = cursor++;
      const hooks = values;
      if (!(i in hooks))
        hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks[i],
        (v) => {
          hooks[i] = typeof v === 'function' ? v(hooks[i]) : v;
        },
      ];
    },
    useReducer(fn, initial) {
      const [value, set] = React.useState(initial);
      return [value, (action) => set((v) => fn(v, action))];
    },
    useRef(initial) {
      const [ref] = React.useState({ current: initial });
      return ref;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!values[i] || deps.some((v, j) => v !== values[i].deps[j])) {
        values[i]?.cleanup?.();
        const entry = { deps };
        values[i] = entry;
        effects.push(() => {
          entry.cleanup = fn();
        });
      }
    },
  };
  dom.window.__ModuleLoader__ = {
    load: (m) => {
      module = m;
    },
  };
  vm.runInNewContext(
    (
      options.source ??
      (await readFile(new URL('../src/client.js', import.meta.url), 'utf8'))
    )
      .replaceAll(
        "import(localURL('auriga/shell-ui/overview.js?view=home'))",
        options.homeFailure
          ? 'Promise.reject(new Error())'
          : 'Promise.resolve(overviewModule)',
      )
      .replaceAll(
        "import(localURL('auriga/settings/ui.js'))",
        'Promise.resolve(settingsModule)',
      )
      .replaceAll(
        "import(localURL('auriga/shell-ui/mail.js?view=mail'))",
        'Promise.resolve(mailModule)',
      )
      .replaceAll(
        'import(moduleURL.href)',
        "Promise.resolve({ AurigaTeamPanel: customElements.get('auriga-team-panel') })",
      ),
    {
      ...options.runtime,
      overviewModule,
      settingsModule,
      mailModule,
      window: dom.window,
      document: dom.window.document,
      TextEncoder,
      URL: options.downloads
        ? class TestURL extends URL {
            static createObjectURL(blob) {
              options.downloads.push({ type: blob.type, size: blob.size });
              return 'blob:https://localhost/test';
            }
            static revokeObjectURL(href) {
              options.downloads.push({ revoked: href });
            }
          }
        : URL,
      AbortController,
      customElements: dom.window.customElements,
      setTimeout(fn, ms) {
        if (!options.controlTimeouts && ms !== 15000) return setTimeout(fn, ms);
        const id = ++timeoutId;
        timeouts.set(id, { fn, ms });
        return id;
      },
      clearTimeout(id) {
        if (!timeouts.delete(id) && !options.controlTimeouts) clearTimeout(id);
      },
      setInterval: (fn, ms) => {
        const id = ++intervalId;
        intervals.set(id, { fn, ms });
        return id;
      },
      clearInterval: (id) => intervals.delete(id),
      fetch:
        http ??
        (async (url, init = {}) => {
          if (!api) return { ok: false, status: 503, json: async () => ({}) };
          if (String(url).endsWith('/status'))
            return {
              ok: true,
              json: async () => ({
                loggedIn: true,
                csrf: 'native-test-csrf',
                capabilities: { consent: true },
              }),
            };
          try {
            const input = init.body ? JSON.parse(init.body) : undefined;
            let result;
            if (String(url).endsWith('/snapshot'))
              result = await api.snapshot();
            else if (String(url).endsWith('/decide')) await api.decide(input);
            else if (String(url).endsWith('/default'))
              await api.setDefault(input.layer, input.mode);
            else if (String(url).endsWith('/revoke')) await api.revoke(input);
            return { ok: true, json: async () => result ?? { ok: true } };
          } catch (error) {
            return {
              ok: false,
              status: 503,
              json: async () => ({
                reason:
                  error.reason === 'cooldown' ? 'cooldown' : 'unavailable',
              }),
            };
          }
        }),
    },
  );
  const plugin = module.factory((name) => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives')
      return { Modal: function Modal() {} };
    throw new Error(name);
  });
  const slots = new Map();
  const subscriptions = new Map();
  let remoteKey;
  let dictionaries;
  const ctx = {
    locale: {
      register: (_ns, d) => {
        dictionaries = d;
      },
      bind: () => (k) => dictionaries[locale][k] ?? k,
      getLocale: () => ({ active: locale }),
    },
    theme: {
      getTheme: () => ({ active: { colorScheme: options.scheme ?? 'dark' } }),
    },
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, component) => {
        if (options.name === 'tool.call.toolview') remoteKey = options.key;
        slots.set(options.name, component);
        return () => {
          if (slots.get(options.name) === component) {
            slots.delete(options.name);
          }
        };
      },
    },
    on: (event, listener) => {
      subscriptions.set(event, listener);
      return () => subscriptions.delete(event);
    },
    effect: (fn) => fn(),
    get: (name) =>
      name === 'remote.pluginManager'
        ? options.pluginManager
        : name === 'aurigaConsentUI'
          ? api
          : undefined,
  };
  if (options.panel)
    ctx.inject = (deps, fn) =>
      deps.includes('sessionPanelActivities')
        ? fn({ ...ctx, ...options.panel })
        : undefined;
  const dispose = plugin.apply(ctx);
  const shallow = (component, props = {}) => {
    cursor = 0;
    effects = [];
    return component(props);
  };
  // Overview no longer mounts PlatformCard; the harness seat exposes it for login tests.
  const PlatformCard = slots.get('auriga.platform-card');
  assert.ok(PlatformCard, 'native shell registers shared PlatformCard');
  values = [];
  effects = [];
  const render = async (shell, modal = true) => {
    let tree = shallow(PlatformCard, {
      boot: { mode: 'connect' },
      shell,
      modal,
      reloadShell() {},
      gotoSettings() {},
    });
    for (const effect of effects) effect();
    await new Promise((resolve) => setImmediate(resolve));
    tree = shallow(PlatformCard, {
      boot: { mode: 'connect' },
      shell,
      modal,
      reloadShell() {},
      gotoSettings() {},
    });
    return tree;
  };
  const catalogMount =
    options.mountCatalog && dom.window.document.createElement('div');
  const renderSurface = async (name, component, props) => {
    let tree;
    for (let pass = 0; pass < 2; pass++) {
      const saved = { values, effects, cursor };
      values = surfaceValues.get(name) ?? [];
      tree = shallow(component, props);
      if (name === 'main' && catalogMount) {
        const mount = all(tree).find((n) => n.type?.name === 'PanelMount');
        if (mount) mount.props.mountRef.current = catalogMount;
      }
      surfaceValues.set(name, values);
      const pending = effects;
      ({ values, effects, cursor } = saved);
      for (const effect of pending) effect();
      await new Promise((resolve) => setImmediate(resolve));
    }
    return tree;
  };
  const clearSurface = (name) => {
    for (const value of surfaceValues.get(name) ?? []) value?.cleanup?.();
    surfaceValues.delete(name);
  };
  return {
    render,
    document: dom.window.document,
    catalogContext: () =>
      catalogMount.querySelector('auriga-team-panel').context,
    changeScheme: (colorScheme) =>
      subscriptions.get('theme/change')?.({ active: { colorScheme } }),
    requestCatalogSignIn() {
      const panel = catalogMount.querySelector('auriga-team-panel');
      assert.ok(panel && !panel.hidden);
      panel.dispatchEvent(new dom.window.CustomEvent('auriga-auth-required'));
    },
    async loadFixturePanel() {
      const script = dom.window.document.querySelector(
        'script[data-auriga-panel]',
      );
      assert.ok(script);
      dom.window.customElements.define(
        'auriga-team-panel',
        class extends dom.window.HTMLElement {},
      );
      await script.onload();
      await new Promise((resolve) => setImmediate(resolve));
    },
    async renderHomepage(props) {
      const node = all(await this.renderMain()).find(
        (node) => node.type?.name === 'OverviewHome',
      );
      return renderSurface('home', node.type, { ...node.props, ...props });
    },
    async renderCarousel(page) {
      const carousel = all(page.type(page.props)).find(
        (node) => node.type?.name === 'FeatureCarousel',
      );
      return renderSurface('carousel', carousel.type, {
        ...carousel.props,
        active: false,
      });
    },
    async renderSharing(cloudEntry) {
      clearSurface('home');
      const page = await this.renderHomepage({ cloudEntry, active: true });
      const node = page.type(page.props);
      const setting = all(node).find(
        (item) => item.type?.name === 'CloudSharing',
      );
      if (!setting) return undefined;
      clearSurface('sharing');
      return renderSurface('sharing', setting.type, setting.props);
    },
    renderOverview: (shell) =>
      renderSurface('overview', PlatformCard, {
        boot: { mode: 'connect' },
        shell,
        modal: false,
        reloadShell() {},
      }),
    async renderLocalIdentity(uac, { active = false, modal } = {}) {
      const overlay = await this.renderLogin();
      const card = all(overlay).find(
        (node) => node.type?.name === 'LocalIdentityCard',
      );
      assert.ok(card);
      return renderSurface('local-card', card.type, {
        ...card.props,
        uac,
        active,
        ...(modal === undefined ? {} : { modal }),
      });
    },
    clearLocalIdentity() {
      clearSurface('local-card');
    },
    async renderLoginContent() {
      const overlay = await this.renderLogin();
      if (!overlay) {
        clearSurface('login-card');
        return null;
      }
      const card = all(overlay).find(
        (node) => node.type?.name === 'PlatformCard',
      );
      // Mount the real overlay's child and its actual props, never force modal.
      return card
        ? renderSurface('login-card', card.type, card.props)
        : overlay;
    },
    async renderLogin() {
      let tree;
      for (let i = 0; i < 5; i++) {
        tree = shallow(slots.get('shell.overlay'));
        for (const effect of effects) effect();
        await new Promise((resolve) => setImmediate(resolve));
      }
      return tree;
    },
    intervals,
    timeouts,
    pollStatus() {
      for (const [id, timer] of [...timeouts]) {
        if (timer.ms !== 15000) continue;
        this.fireTimeout(id);
      }
    },
    fireTimeout(id) {
      const timer = timeouts.get(id);
      assert.ok(timer, 'the component must have scheduled this timeout');
      timeouts.delete(id);
      timer.fn();
    },
    hash: () => dom.window.location.hash,
    remount() {
      for (const v of values) v?.cleanup?.();
      values = [];
      effects = [];
    },
    manual(shell) {
      const saved = values;
      values = [];
      const tree = shallow(PlatformCard, {
        boot: { mode: 'connect' },
        shell,
        reloadShell() {},
      });
      values = saved;
      all(tree)
        .find(
          (n) =>
            n.type?.name === 'Action' && n.props.primary && n.props.onClick,
        )
        ?.props.onClick();
    },
    reopen() {
      dom.window.history.replaceState(null, '', '#auriga=platform-login');
      dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    },
    hasModelsCard: () => slots.has('settings.models.provider-card'),
    hasAccountLauncher: () => slots.has('settings.launcher'),
    hasSettingsSection: () => slots.has('settings.section'),
    renderMain: () => renderSurface('main', slots.get('main')),
    remoteKey,
    remoteTool: (props) => shallow(slots.get('tool.call.toolview'), props),
    async renderRemoteTab(params) {
      const tab = await renderSurface(
        'remote-tab',
        slots.get('sidebar.right.pane.tab'),
        {
          useTabInfo: () => ({ tab: { navigation: { params } } }),
        },
      );
      return renderSurface(tab.props.key, tab.type, tab.props);
    },
    async renderRemote() {
      const header = await renderSurface(
        'remote-header',
        slots.get('conversation.session.header.actions'),
        {
          sessionId: 'parent',
          useSessions: (select) => select({ projectionsBySession: {} }),
          useSessionStatus: (select) => select(new Map()),
        },
      );
      return header
        ? renderSurface(header.props.key, header.type, header.props)
        : null;
    },
    async renderMail() {
      const home = all(await this.renderMain()).find(
        (node) => node.type?.name === 'MailHome',
      );
      assert.ok(home);
      const view = await renderSurface('mailHome', home.type, home.props);
      return renderSurface('mail', view.type, view.props);
    },
    async grants() {
      const node = all(await this.renderMail()).find(
        (n) => n.type?.name === 'Grants',
      );
      return renderSurface('grants', node.type, node.props);
    },
    disposePlugin: dispose,
    remountLauncher: () => clearSurface('settings-launcher'),
    renderLauncher: (props = { wide: true }) =>
      renderSurface('settings-launcher', slots.get('settings.launcher'), props),
    renderBrandName: () => shallow(slots.get('sidebar.brand.name')),
    hasHeroBrandMark: () => slots.has('conversation.hero.brand.mark'),
    renderHeroBrandMark: (props = { size: 34 }) =>
      shallow(slots.get('conversation.hero.brand.mark'), props),
    styleText: () =>
      Array.from(dom.window.document.querySelectorAll('style'))
        .map((el) => el.textContent)
        .join('\n'),
    close: () => {
      for (const v of values) v?.cleanup?.();
      for (const name of surfaceValues.keys()) clearSurface(name);
      dispose();
      dom.window.close();
    },
  };
}
const remoteTask = (n, status, overrides = {}) => ({
  taskId: '10000000-0000-4000-8000-000000000000',
  roundId: String(n).padStart(8, '0') + '-0000-4000-8000-000000000000',
  target: 'aur1:1.2.a',
  side: 'parent',
  created: 1,
  updated: 61001,
  status,
  ...overrides,
});
test('native panel folds six external activations into two clickable tasks and continues only the selected latest round', async (t) => {
  const tasks = Array.from({ length: 6 }, (_, i) =>
    remoteTask(i + 1, 'completed', {
      taskId: (i % 2) + 1 + '0000000-0000-4000-8000-000000000000',
      title: i % 2 ? '部署' : '审查',
      text: '结果' + i,
    }),
  );
  const local = { id: 'local', text: '本地', action: { kind: 'goto' } };
  const foreign = { id: 'foreign', text: 'Other job' };
  const descendant = {
    id: 'child-task',
    text: 'Auriga 远程任务 ' + tasks[0].taskId,
  };
  const native = [
    local,
    foreign,
    descendant,
    ...tasks.map((r) => ({
      id: r.roundId,
      text: 'Auriga 远程任务 ' + r.taskId,
    })),
  ];
  let raw, params;
  const requests = [];
  const read = () => raw;
  const hub = {
    registeredActivities: { getSnapshot: () => [] },
    items: { getSnapshot: read },
    register(activity) {
      const source = activity.observe('parent');
      const update = () => {
        raw = new Map([
          [
            'parent',
            new Map([
              ['subagents', native],
              [activity.id, source.getSnapshot()],
            ]),
          ],
        ]);
      };
      const off = source.subscribe(update);
      update();
      return off;
    },
  };
  const f = await fixture(
    async (url, init) => {
      if (String(url).endsWith('/status'))
        return {
          ok: true,
          json: async () => ({
            loggedIn: true,
            csrf: 'test',
            account: { subject: 'owner' },
          }),
        };
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) return { ok: false };
      return { ok: true, json: async () => ({ tasks }) };
    },
    {
      visible: true,
      controlTimeouts: true,
      panel: {
        sessions: {
          list: {
            getSnapshot: () => ({
              projectionsBySession: {
                parent: {
                  values: {
                    subagentCatalog: tasks.map((r) => ({
                      id: r.roundId,
                      mode: 'external',
                    })),
                  },
                },
              },
            }),
          },
        },
        sessionPanelActivities: hub,
        sidebarRightTabs: { register: () => () => {} },
        sidebarRight: {
          openContent(kind, input) {
            assert.equal(kind, 'auriga-remote');
            params = input;
          },
        },
      },
    },
  );
  t.after(f.close);
  assert.equal(await f.renderRemote(), null);
  assert.equal(
    hub.items.getSnapshot().get('parent').get('subagents').length,
    9,
  );
  f.pollStatus();
  assert.equal(await f.renderRemote(), null);
  const snapshot = hub.items.getSnapshot();
  assert.equal(hub.items.getSnapshot(), snapshot);
  const rows = snapshot.get('parent').get('subagents');
  assert.equal(rows.length, 5);
  assert.equal(rows[0], local);
  assert.equal(rows[1], foreign);
  assert.equal(rows[2], descendant);
  assert.equal(native.length, 9);
  rows.find((row) => row.text.includes('审查')).action.onClick();
  assert.equal(params.taskId, tasks[0].taskId);
  const detail = await f.renderRemoteTab(params);
  assert.match(text(detail), /结果0.*结果2.*结果4/s);
  assert.doesNotMatch(text(detail), /结果1|部署/);
  all(detail)
    .find((n) => n.type === 'textarea')
    .props.onChange({ target: { value: '请继续' } });
  const next = await f.renderRemoteTab(params);
  all(next)
    .find((n) => n.children?.includes('继续对话'))
    .props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests.at(-1), {
    action: 'continue',
    sessionId: 'parent',
    taskId: tasks[0].taskId,
    roundId: tasks[4].roundId,
    text: '请继续',
  });
  f.disposePlugin();
  assert.equal(hub.items.getSnapshot, read);
});
test('remote header folds follow-ups per handle, stops one round and isolates foreign output', async (t) => {
  const requests = [];
  const tasks = [
    remoteTask(1, 'completed', { text: '<b>结果</b>' }),
    remoteTask(2, 'running'),
    remoteTask(3, 'completed', {
      side: 'worker',
      taskId: '20000000-0000-4000-8000-000000000000',
      text: 'hidden-local-answer',
    }),
  ];
  const f = await fixture(
    async (url, init) => {
      if (String(url).endsWith('/status'))
        return {
          ok: true,
          json: async () => ({
            loggedIn: true,
            csrf: 'test-token',
            account: { subject: 'owner' },
          }),
        };
      assert.equal(new URL(url).pathname, '/auriga/shell/messaging/remote');
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['X-Auriga-CSRF'], 'test-token');
      const input = JSON.parse(init.body);
      requests.push(input);
      if (input.action === 'cancel')
        tasks[1] = { ...tasks[1], status: 'stopping' };
      return {
        ok: true,
        json: async () => ({ tasks: JSON.parse(JSON.stringify(tasks)) }),
      };
    },
    { visible: true, controlTimeouts: true },
  );
  t.after(f.close);
  const trigger = await f.renderRemote();
  assert.match(text(trigger), /远程子 Agent 2/);
  all(trigger)
    .find((n) => n.props?.className === 'auriga-remote-trigger')
    .props.onClick();
  const open = await f.renderRemote();
  assert.equal(all(open).filter((n) => n.type === 'details').length, 2);
  assert.equal(all(open).filter((n) => n.type === 'section').length, 3);
  assert.match(text(open), /1:01/);
  assert.match(text(open), /<b>结果<\/b>/);
  assert.ok(
    !all(open).some((n) => n.type === 'b' || n.props?.dangerouslySetInnerHTML),
  );
  assert.doesNotMatch(text(open), /hidden-local-answer/);
  const stop = all(open).find(
    (n) => n.type?.name === 'Action' && text(n) === '请求中止',
  );
  await stop.props.onClick();
  const next = await f.renderRemote();
  assert.match(text(next), /正在停止/);
  assert.doesNotMatch(text(next), /已停止/);
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'cancel',
    taskId: tasks[1].taskId,
    roundId: tasks[1].roundId,
  });
  assert.equal(requests.filter((v) => v.action === 'cancel').length, 1);
  assert.deepEqual(requests[0], { sessionId: 'parent', action: 'list' });
});
test('malformed historical rows cannot hide a healthy task or offer stop actions', async (t) => {
  const calls = [];
  const live = remoteTask(4, 'running', { target: 'aur1:2.0' });
  const tasks = [
    remoteTask(1, 'running', { target: 'invalid-address' }),
    remoteTask(2, 'running', { target: 'aur1:1.00.a' }),
    remoteTask(3, 'running', { target: 'aur1:0.1.a' }),
    live,
    remoteTask(5, 'running', { side: 'other' }),
    remoteTask(6, 'running', { taskId: 'broken' }),
    null,
    remoteTask(7, 'completed', { target: 'aur1:0.0', text: 'broken-output' }),
  ];
  const f = await fixture(
    async (url, init) => {
      if (String(url).endsWith('/status'))
        return {
          ok: true,
          json: async () => ({
            loggedIn: true,
            csrf: 'test',
            account: { subject: 'owner' },
          }),
        };
      calls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ tasks }) };
    },
    { visible: true, controlTimeouts: true },
  );
  t.after(f.close);
  const trigger = await f.renderRemote();
  assert.match(text(trigger), /远程子 Agent 1/);
  all(trigger)
    .find((n) => n.props?.className === 'auriga-remote-trigger')
    .props.onClick();
  const open = await f.renderRemote();
  assert.equal(all(open).filter((n) => n.type === 'section').length, 1);
  assert.match(text(open), /aur1:2\.0/);
  assert.doesNotMatch(text(open), /broken-output/);
  const stop = all(open).filter(
    (n) => n.type?.name === 'Action' && text(n) === '请求中止',
  );
  assert.equal(stop.length, 1);
  await stop[0].props.onClick();
  assert.deepEqual(calls.at(-1), {
    sessionId: 'parent',
    action: 'cancel',
    taskId: live.taskId,
    roundId: live.roundId,
  });
});
const panelButton = (tree, label) =>
  all(tree).find((n) => n.type?.name === 'Action' && text(n).trim() === label);
const panelTextareas = (tree) => all(tree).filter((n) => n.type === 'textarea');
async function openAgentPanel(t, data, options = {}) {
  const requests = [];
  const f = await fixture(
    async (url, init) => {
      if (String(url).endsWith('/status'))
        return {
          ok: true,
          json: async () => ({
            loggedIn: true,
            csrf: 'panel-test',
            account: { subject: 'owner' },
          }),
        };
      const input = JSON.parse(init.body);
      requests.push(input);
      const result = await options.onRequest?.(input);
      return {
        ok: !data.failed,
        json: async () => structuredClone(result ?? data),
      };
    },
    { visible: true, controlTimeouts: true, ...options },
  );
  t.after(f.close);
  const trigger = await f.renderRemote();
  all(trigger)
    .find((n) => n.props?.className === 'auriga-remote-trigger')
    .props.onClick();
  const open = await f.renderRemote();
  const refresh = async () => {
    panelButton(
      await f.renderRemote(),
      options.locale === 'en' ? 'Refresh status' : '刷新状态',
    ).props.onClick();
    return f.renderRemote();
  };
  return { f, requests, open, refresh };
}
test('remote and local agents share a session panel with distinct control targets', async (t) => {
  const task = remoteTask(21, 'running', {
    title: '现场检查',
    progress: ['读取版本', '<img src=x>'],
  });
  const data = {
    tasks: [task],
    localAgents: [
      {
        id: 'alpha',
        name: 'reviewer',
        description: '检查构建报告',
        status: 'running',
        canSteer: true,
        canCancel: true,
      },
      { id: 'beta', name: 'tester', status: 'inactive' },
      { id: 'gamma', name: 'offline', status: 'unavailable', canSteer: 'yes' },
      null,
    ],
  };
  const { open, f, requests } = await openAgentPanel(t, data);
  assert.match(text(open), /本地子 Agent/);
  assert.match(text(open), /远程子 Agent/);
  assert.match(text(open), /检查构建报告/);
  assert.match(text(open), /空闲/);
  assert.match(text(open), /暂不可用/);
  assert.match(text(open), /现场检查/);
  assert.match(text(open), /读取版本/);
  assert.match(text(open), /<img src=x>/);
  assert.ok(
    !all(open).some(
      (n) => n.type === 'img' || n.props?.dangerouslySetInnerHTML,
    ),
  );
  const [local, remote] = panelTextareas(open);
  assert.equal(panelTextareas(open).length, 2);
  assert.equal(
    all(open).filter((n) => n.type?.name === 'Action' && text(n) === '请求中止')
      .length,
    2,
  );
  assert.ok(panelButton(open, '补充指令').props.disabled);
  local.props.onChange({ target: { value: '检查测试' } });
  remote.props.onChange({ target: { value: '  补充版本号  ' } });
  const send = panelButton(await f.renderRemote(), '补充指令');
  await Promise.all([send.props.onClick(), send.props.onClick()]);
  assert.equal(requests.filter((r) => r.action === 'localSteer').length, 1);
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'localSteer',
    agentId: 'alpha',
    text: '检查测试',
  });
  const next = await f.renderRemote();
  assert.equal(panelTextareas(next)[0].props.value, '');
  assert.equal(panelTextareas(next)[1].props.value, '  补充版本号  ');
  await panelButton(next, '请求中止').props.onClick();
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'localCancel',
    agentId: 'alpha',
  });
  const last = all(await f.renderRemote())
    .filter((n) => n.type?.name === 'Action' && text(n) === '补充指令')
    .at(-1);
  await last.props.onClick();
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'steer',
    taskId: task.taskId,
    roundId: task.roundId,
    text: '补充版本号',
  });
  assert.equal(panelTextareas(await f.renderRemote())[1].props.value, '');
});
test('remote question drafts stay bound to the exact turn and question after refresh', async (t) => {
  const task = remoteTask(22, 'unknown', {
    question: '哪个版本？',
    questionId: 'q1',
  });
  const { open, refresh, requests, f } = await openAgentPanel(t, {
    tasks: [task],
  });
  assert.match(text(open), /等待回答/);
  // React joins adjacent text nodes in a flex child with no extra spacing.
  const trigger = all(open).find(
    (node) => node.props?.className === 'auriga-remote-trigger',
  );
  assert.equal(
    trigger.children.filter((child) => typeof child === 'string').join(''),
    '远程子 Agent 1 · 等待回答',
  );
  assert.match(text(open), /哪个版本/);
  assert.ok(panelButton(open, '发送回答').props.disabled);
  panelTextareas(open)[0].props.onChange({ target: { value: '旧草稿' } });
  assert.equal(panelTextareas(await refresh())[0].props.value, '旧草稿');
  task.questionId = 'q2';
  task.question = '哪个环境？';
  const fresh = await refresh();
  assert.equal(panelTextareas(fresh)[0].props.value, '');
  for (const value of ['试'.repeat(700), 'a'.repeat(1001)]) {
    panelTextareas(fresh)[0].props.onChange({ target: { value } });
    const tooLong = await f.renderRemote();
    assert.match(text(tooLong), /内容过长/);
    assert.equal(panelButton(tooLong, '发送回答').props.disabled, true);
  }
  panelTextareas(fresh)[0].props.onChange({ target: { value: ' 测试环境 ' } });
  const send = panelButton(await f.renderRemote(), '发送回答');
  delete task.questionId;
  delete task.question;
  await send.props.onClick();
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'answer',
    taskId: task.taskId,
    roundId: task.roundId,
    text: '测试环境',
    questionId: 'q2',
  });
  assert.equal(panelTextareas(await f.renderRemote()).length, 0);
});
test('remote unknown stays cancellable and refreshes through to a late result', async (t) => {
  const task = remoteTask(23, 'unknown');
  const { open, requests, f } = await openAgentPanel(t, { tasks: [task] });
  assert.match(text(open), /请勿重复委派/);
  assert.ok(panelButton(open, '请求中止'));
  assert.ok(!panelButton(open, '补充指令'));
  task.status = 'completed';
  task.text = '迟到的完成结果';
  const timer = [...f.timeouts].find(([, v]) => v.ms === 2000);
  assert.ok(timer);
  f.fireTimeout(timer[0]);
  const done = await f.renderRemote();
  assert.match(text(done), /迟到的完成结果/);
  assert.ok(!panelButton(done, '请求中止'));
  assert.ok(requests.every((r) => r.action === 'list'));
});
test('remote malformed history never creates control actions or exposes raw errors', async (t) => {
  const tasks = [
    remoteTask(31, 'failed', { errorCode: 'model_route_not_found' }),
    remoteTask(32, 'failed', { errorCode: 'network.contact_denied' }),
    remoteTask(33, 'failed', { errorCode: 'private-error' }),
    remoteTask(34, 'running', {
      side: 'worker',
      question: 'worker question',
      questionId: 'worker q',
      artifacts: [{ name: 'private file' }],
    }),
    remoteTask(35, 'running', {
      question: 'incomplete question',
      progress: [{}, null, 9],
    }),
  ];
  const { open } = await openAgentPanel(t, { tasks }, { locale: 'en' });
  assert.match(text(open), /Model request returned 404/);
  assert.match(text(open), /Contact declined/);
  assert.doesNotMatch(text(open), /private-error|private file/);
  assert.equal(panelTextareas(open).length, 0);
  assert.ok(!panelButton(open, 'Send reply'));
});
test('remote artifacts download only verified, explicitly selected bytes with safe filenames', async (t) => {
  const file = {
    id: 'a'.repeat(64),
    name: '报告.txt',
    size: 3,
    sha256: createHash('sha256').update('abc').digest('hex'),
  };
  const bad = ['../bad', 'LPT3.txt', 'evil\u202Etxt', 'bad.', ''].map(
    (name) => ({ ...file, name }),
  );
  const task = remoteTask(41, 'completed', {
    artifacts: [file, ...bad, { ...file, id: 5 }, { ...file, size: 600000 }],
  });
  const downloads = [];
  let response = { name: file.name, data: 'YWJj' };
  const { open, refresh, requests, f } = await openAgentPanel(
    t,
    { tasks: [task] },
    {
      downloads,
      onRequest: (input) =>
        input.action === 'download' ? response : undefined,
    },
  );
  assert.match(text(open), /报告.txt/);
  assert.equal(
    all(open).filter((n) => n.props?.['aria-label']?.startsWith('下载 '))
      .length,
    1,
  );
  assert.deepEqual(downloads, []);
  await panelButton(open, '下载').props.onClick();
  assert.deepEqual(requests.at(-1), {
    sessionId: 'parent',
    action: 'download',
    taskId: task.taskId,
    roundId: task.roundId,
    artifactId: file.id,
  });
  assert.deepEqual(downloads, [
    { type: 'application/octet-stream', size: 3 },
    { name: file.name, href: 'blob:https://localhost/test' },
  ]);
  const [timer] = [...f.timeouts].find(([, v]) => v.ms === 1000);
  f.fireTimeout(timer);
  assert.deepEqual(downloads.at(-1), {
    revoked: 'blob:https://localhost/test',
  });
  for (response of [
    { name: file.name, data: 'YWJk' },
    { name: 'renamed', data: 'YWJj' },
    { name: file.name, data: 'QQ==' },
  ]) {
    await panelButton(await refresh(), '下载').props.onClick();
    assert.match(text(await f.renderRemote()), /无法下载附件/);
    assert.equal(downloads.length, 3);
  }
});
test('remote uncertain control failure refreshes without reissuing a write', async (t) => {
  const data = { tasks: [remoteTask(51, 'running')] };
  const { open, requests, f } = await openAgentPanel(t, data);
  data.failed = true;
  await panelButton(open, '请求中止').props.onClick();
  assert.match(text(await f.renderRemote()), /未能确认中止/);
  data.failed = false;
  const [timer] = [...f.timeouts].find(([, v]) => v.ms === 5000);
  f.fireTimeout(timer);
  assert.match(text(await f.renderRemote()), /执行中/);
  assert.equal(requests.filter((r) => r.action === 'cancel').length, 1);
});
test('remote panel discards delayed download responses after disposal', async (t) => {
  const file = {
    id: 'f'.repeat(64),
    name: 'result.log',
    size: 3,
    sha256: createHash('sha256').update('abc').digest('hex'),
  };
  const task = remoteTask(44, 'completed', { artifacts: [file] });
  const downloads = [];
  const reply = Promise.withResolvers();
  const { f, open } = await openAgentPanel(
    t,
    { tasks: [task] },
    {
      downloads,
      onRequest: (input) =>
        input.action === 'download' ? reply.promise : undefined,
    },
  );
  const download = panelButton(open, '下载').props.onClick();
  f.disposePlugin();
  reply.resolve({ name: file.name, data: 'YWJj' });
  await download;
  assert.deepEqual(downloads, []);
});
test('remote tool history is read only and scoped to auriga_send_message', async (t) => {
  const f = await fixture(undefined, { locale: 'en' });
  t.after(f.close);
  assert.equal(f.remoteKey, 'auriga_send_message');
  const result = f.remoteTool({
    phase: 'result',
    block: {
      args: { action: 'get' },
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            remoteTask(1, 'completed', { text: '<em>Done</em>' }),
          ),
        },
      ],
    },
  });
  assert.match(text(result), /Read remote result/);
  assert.match(text(result), /Completed/);
  assert.match(text(result), /<em>Done<\/em>/);
  assert.ok(
    !all(result).some(
      (n) => n.type === 'button' || n.props?.dangerouslySetInnerHTML,
    ),
  );
  const failed = f.remoteTool({
    phase: 'result',
    block: {
      isError: true,
      content: [{ type: 'text', text: 'private detail' }],
    },
  });
  assert.match(text(failed), /Call failed/);
  assert.doesNotMatch(text(failed), /private detail/);
});
test('remote tool history distinguishes questions and file operations without rendering their payload', async (t) => {
  const meta = {
    name: 'private-report.txt',
    size: 3,
    id: 'a'.repeat(64),
    sha256: 'c'.repeat(64),
  };
  const payload = { name: meta.name, data: 'YWJj' };
  for (const locale of ['zh', 'en']) {
    const f = await fixture(undefined, { locale });
    t.after(f.close);
    const label = (action, data, isError = false) => {
      const result = f.remoteTool({
        phase: 'result',
        block: {
          args: { action },
          isError,
          content: [{ type: 'text', text: JSON.stringify(data) }],
        },
      });
      assert.doesNotMatch(text(result), /private|YWJj/);
      assert.ok(
        !all(result).some((n) => n.type === 'button' || n.type === 'a'),
      );
      return text(result);
    };
    const zh = locale === 'zh';
    assert.match(
      label('ask', { status: 'answered', text: 'private reply' }),
      zh ? /已回答/ : /Answered/,
    );
    assert.match(
      label('ask', { status: 'unanswered' }),
      zh ? /未获回答/ : /No answer received/,
    );
    assert.match(label('attach', meta), zh ? /已提交/ : /Submitted/);
    assert.match(label('download', payload), zh ? /已下载/ : /Downloaded/);
    assert.match(
      label('download', { ...payload, status: 'error' }),
      zh ? /调用失败/ : /Call failed/,
    );
    assert.match(label('attach', meta, true), zh ? /调用失败/ : /Call failed/);
    for (const [action, data] of [
      ['attach', payload],
      ['download', meta],
      ['download', { ...payload, data: '!' }],
      ['get', { status: 'answered' }],
    ]) {
      assert.match(label(action, data), zh ? /结果待确认/ : /Outcome unknown/);
    }
  }
});
test('remote session unavailable after sign-out does not request a list', async (t) => {
  const calls = [];
  const f = await fixture(async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ loggedIn: false }) };
  });
  t.after(f.close);
  assert.equal(await f.renderRemote(), null);
  assert.ok(!calls.some((p) => p.endsWith('/messaging/remote')));
});

test('a missing Home module does not block Team reconnect', async (t) => {
  const calls = [];
  const f = await fixture(
    async (url, init) => {
      if (new URL(url).pathname === '/auriga/shell/command')
        calls.push(JSON.parse(init.body));
      return {
        ok: true,
        json: async () => ({
          configured: true,
          brokerAvailable: true,
          loggedIn: true,
          connected: false,
          csrf: 'test-csrf',
        }),
      };
    },
    { homeFailure: true },
  );
  t.after(() => f.close());
  (await f.renderMain()).props.onTabChange('team');
  const team = all(await f.renderMain()).find(
    (n) => n.props.id === 'auriga-panel-team',
  );
  assert.match(text(team), /重新连接/);
  assert.doesNotMatch(text(team), /状态未知/);
  await all(team)
    .find((n) => n.type?.name === 'Action' && text(n) === '重新连接')
    .props.onClick();
  assert.deepEqual(calls, [{ action: 'reconnect' }]);
});
for (const action of ['reconnect', 'retry_local_uac']) {
  test(
    'cloud pages use Settings action once and keep the active page: ' + action,
    async (t) => {
      const calls = [];
      let connected = false;
      const f = await fixture(async (url, init = {}) => {
        const path = new URL(url).pathname;
        const ok = (value) => ({ ok: true, json: async () => value });
        if (path === '/auriga/shell/status')
          return ok({
            configured: true,
            loggedIn: connected || action === 'reconnect',
            connected,
            brokerAvailable: true,
            platform: connected
              ? 'authenticated'
              : action === 'reconnect'
                ? 'unreachable'
                : 'signed_out',
            communication: 'ready',
            csrf: 'test-csrf',
            account: { catalogGeneration: 'c'.repeat(64), subject: 'me' },
          });
        if (path === '/auriga/uac/status')
          return ok({ available: true, state: 'authenticated' });
        if (path === '/auriga/shell/command') {
          calls.push([JSON.parse(init.body), init.headers['X-Auriga-CSRF']]);
          connected = true;
        }
        return ok({});
      });
      t.after(() => f.close());
      const main = await f.renderMain();
      main.props.onTabChange('inbox');
      const panel = (tree, id) =>
        all(tree).find((n) => n.props.id === 'auriga-panel-' + id);
      const offline = panel(await f.renderMain(), 'inbox');
      assert.match(text(offline), /收发团队邮件/);
      const retry = all(offline).find(
        (n) => n.type?.name === 'Action' && text(n) === '重新连接',
      );
      assert.equal(retry.props.disabled, false);
      await Promise.all([retry.props.onClick(), retry.props.onClick()]);
      assert.deepEqual(calls, [[{ action }, 'test-csrf']]);
      const after = await f.renderMain();
      assert.equal(after.props.tab, 'inbox');
      assert.ok(
        all(panel(after, 'inbox')).some((n) => n.type?.name === 'MailHome'),
      );
      after.props.onTabChange('team');
      const team = panel(await f.renderMain(), 'team');
      assert.match(text(team), /云平台已连接.*Team 群聊暂未开放/);
      assert.doesNotMatch(text(team), /auriga_open_thread|重新连接|登录平台/);
      all(team)
        .find((n) => n.type?.name === 'Action' && text(n) === '前往邮件')
        .props.onClick();
      assert.equal((await f.renderMain()).props.tab, 'inbox');
    },
  );
}

test('desktop mail tab reads untrusted text, replies as the signed-in owner and reuses a draft id on retry', async (t) => {
  const calls = [];
  const generation = 'c'.repeat(64);
  const row = {
    id: 'incoming',
    senderName: '李四',
    senderId: 'peer',
    subject: 'Hi',
    createdAt: '2026-12-12T00:00:00Z',
  };
  const f = await fixture(async (url, init = {}) => {
    const path = new URL(url).pathname;
    const ok = (value) => ({ ok: true, json: async () => value });
    if (path === '/auriga/shell/status')
      return ok({
        loggedIn: true,
        configured: true,
        connected: true,
        platform: 'authenticated',
        csrf: 'csrf',
        account: {
          catalogGeneration: generation,
          displayName: '张三',
          subject: 'me',
        },
      });
    if (!path.startsWith('/auriga/shell/mail/')) return ok({});
    const action = path.split('/').at(-1);
    calls.push({
      action,
      ...JSON.parse(init.body),
      csrf: init.headers['X-Auriga-CSRF'],
    });
    if (action === 'list') return ok({ items: [row], unreadCount: 1 });
    if (action === 'read')
      return ok({
        ...row,
        text: '<script>bad()</script>',
        readAt: row.createdAt,
      });
    if (
      action === 'send' &&
      calls.filter((c) => c.action === 'send').length === 1
    )
      return { ok: false, json: async () => ({ code: 'common.unavailable' }) };
    return ok({ id: 'out' });
  });
  t.after(() => f.close());
  const layout = all(await f.renderMain()).find(
    (node) => node.type?.name === 'AurigaLayout',
  );
  layout.props.onTabChange('inbox');
  const list = await f.renderMail();
  assert.match(text(list), /李四/);
  await all(list)
    .find((n) => n.props.className === 'am-row')
    .props.onClick();
  const detail = await f.renderMail();
  assert.match(text(detail), /<script>bad/);
  assert.ok(
    !all(detail).some(
      (n) => n.type === 'script' || n.props.dangerouslySetInnerHTML,
    ),
  );
  const click = (view, label) =>
    all(view)
      .find((n) => n.type?.name === 'Action' && text(n) === label)
      .props.onClick();
  await click(detail, '已完成');
  assert.deepEqual(calls.at(-1).input, { id: 'incoming', handling: 'done' });
  assert.equal(calls.at(-1).action, 'mark');
  const done = await f.renderMail();
  assert.match(
    text(all(done).find((n) => n.props.className === 'am-row')),
    /已完成/,
  );
  click(done, '仅看本页待处理');
  const filtered = await f.renderMail();
  assert.match(text(filtered), /本页没有待处理邮件/);
  assert.equal(
    all(filtered).some((n) => n.props.className === 'am-row'),
    false,
  );
  click(filtered, '仅看本页待处理');
  await all(await f.renderMail())
    .find((n) => n.props.className === 'am-row')
    .props.onClick();
  await click(await f.renderMail(), '无需处理');
  assert.equal(calls.at(-1).input.handling, 'ignored');
  await click(await f.renderMail(), '待处理');
  assert.equal(calls.at(-1).input.handling, 'pending');
  click(await f.renderMail(), '回复');
  const draft = await f.renderMail();
  all(draft)
    .find((n) => n.type === 'textarea')
    .props.onChange({ target: { value: '回复内容' } });
  click(await f.renderMail(), '发送');
  const failed = await f.renderMail();
  assert.match(text(failed), /未能确认投递/);
  click(failed, '重试发送');
  assert.match(text(await f.renderMail()), /已投递至对方收件箱/);
  const sent = calls.filter((c) => c.action === 'send');
  assert.equal(sent.length, 2);
  assert.ok(sent[0].input.requestId);
  assert.deepEqual(sent[0].input, sent[1].input);
  assert.deepEqual(sent[0].input, {
    requestId: sent[0].input.requestId,
    recipientId: 'peer',
    subject: 'Re: Hi',
    text: '回复内容',
    replyTo: 'incoming',
  });
  assert.ok(
    calls.every((c) => c.csrf === 'csrf' && c.generation === generation),
  );
});

function all(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...(tree.children ?? []).flatMap(all)];
}
const text = (tree) =>
  typeof tree === 'string' ? tree : (tree?.children ?? []).map(text).join(' ');

for (const platform of ['signed_out', 'reauth_required'])
  test(`default inline primary action for ${platform} (no system browser jump)`, async () => {
    const calls = [];
    const f = await fixture(async (_url, init = {}) => {
      if (init.body) calls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({}) };
    });
    try {
      const tree = await f.render({
        configured: true,
        brokerAvailable: true,
        loggedIn: false,
        platform,
        csrf: 'csrf',
      });
      const primary = all(tree).find(
        (node) => node.type?.name === 'Action' && node.props.primary,
      );
      assert.match(text(primary), /登录平台/);
      primary.props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(calls, [{ action: 'inline_login' }]);
    } finally {
      f.close();
    }
  });

test('existing browser device attempt is displayed without starting another login', async () => {
  const calls = [];
  const f = await fixture(async (_url, init = {}) => {
    if (init.body) calls.push(JSON.parse(init.body));
    return {
      ok: true,
      json: async () => ({
        configured: true,
        brokerAvailable: true,
        loggedIn: false,
        platform: 'authenticating',
        csrf: 'csrf',
        deviceAttempt: { userCode: 'BCDF-GHJK' },
      }),
    };
  });
  try {
    const tree = await f.renderLogin();
    const card = all(tree).find((node) => node.type?.name === 'PlatformCard');
    assert.equal(card.props.shell.deviceAttempt.userCode, 'BCDF-GHJK');
    assert.deepEqual(calls, []);
  } finally {
    f.close();
  }
});

test('default login modal starts inline login without opening system browser', async () => {
  const calls = [];
  const f = await fixture(
    async (url, init = {}) => {
      if (String(url).includes('/auriga/uac/status'))
        return {
          ok: true,
          json: async () => ({ available: false, state: 'signed_out' }),
        };
      if (init.body) calls.push(JSON.parse(init.body));
      return {
        ok: true,
        json: async () => ({
          configured: true,
          brokerAvailable: true,
          loggedIn: false,
          platform: 'signed_out',
          csrf: 'csrf',
        }),
      };
    },
    { hash: '#auriga=platform-login' },
  );
  try {
    const tree = await f.renderLogin();
    assert.equal(tree.type.name, 'Modal');
    assert.equal(calls.filter((c) => c.action === 'inline_login').length, 1);
    assert.equal(calls.filter((c) => c.action === 'open_login').length, 0);
  } finally {
    f.close();
  }
});

test('local UAC silent SSO suppresses modal; unsigned local UAC defaults to direct QR even when platform is offline', async () => {
  const ssoCalls = [];
  const ssoFixture = await fixture(async (url, init = {}) => {
    if (String(url).includes('/auriga/uac/status'))
      return {
        ok: true,
        json: async () => ({
          available: true,
          state: 'authenticated',
          empNo: '0010329667',
          department: 'Platform',
          authMethod: 'sso',
          loginAt: new Date().toISOString(),
          csrf: 'uac-csrf',
        }),
      };
    if (init.body) ssoCalls.push(JSON.parse(init.body));
    return {
      ok: true,
      json: async () => ({
        configured: true,
        brokerAvailable: true,
        loggedIn: false,
        platform: 'signed_out',
        csrf: 'csrf',
      }),
    };
  });
  try {
    const tree = await ssoFixture.renderLogin();
    assert.equal(
      tree,
      null,
      'valid local identity waits for automatic association without a second login',
    );
    assert.equal(
      ssoCalls.length,
      0,
      'the renderer never initiates a second native challenge',
    );
  } finally {
    ssoFixture.close();
  }

  // Silent SSO authenticated + platform offline/unconfigured: modal stays closed
  const standaloneSsoFixture = await fixture(async (url) => {
    if (String(url).includes('/auriga/uac/status'))
      return {
        ok: true,
        json: async () => ({
          available: true,
          state: 'authenticated',
          empNo: '0010329667',
          authMethod: 'sso',
          loginAt: new Date().toISOString(),
          csrf: 'uac-csrf',
        }),
      };
    return {
      ok: true,
      json: async () => ({
        configured: false,
        brokerAvailable: false,
        loggedIn: false,
        platform: 'signed_out',
        csrf: 'csrf',
      }),
    };
  });
  try {
    assert.equal(await standaloneSsoFixture.renderLogin(), null);
  } finally {
    standaloneSsoFixture.close();
  }

  // Platform offline/broker unavailable: local UAC scan still opens and runs independently
  const offlineCalls = [];
  const offlineFixture = await fixture(async (url, init = {}) => {
    if (String(url).includes('/auriga/uac/status'))
      return {
        ok: true,
        json: async () => ({
          available: true,
          state: 'signed_out',
          ownerBound: false,
          csrf: 'uac-csrf',
        }),
      };
    if (String(url).includes('/auriga/uac/start')) {
      offlineCalls.push('uac_start');
      return {
        ok: true,
        json: async () => ({
          available: true,
          state: 'signed_out',
          ownerBound: false,
          csrf: 'uac-csrf',
          challenge: {
            id: '11111111-2222-4333-8444-555555555555',
            state: 'waiting',
            expiresAt: new Date(Date.now() + 60000).toISOString(),
            qr: { size: 21, path: 'M0 0h1v1h-1z' },
            correlationId: '22222222-2222-4333-8444-555555555555',
          },
        }),
      };
    }
    if (init.body) offlineCalls.push(JSON.parse(init.body));
    return {
      ok: true,
      json: async () => ({
        configured: true,
        brokerAvailable: false,
        loggedIn: false,
        platform: 'unreachable',
        csrf: 'csrf',
      }),
    };
  });
  try {
    const tree = await offlineFixture.renderLogin();
    assert.equal(tree.type.name, 'Modal');
    assert.ok(
      all(tree).some((n) => n.type?.name === 'LocalIdentityCard'),
      'local UAC scan renders even when platform is unreachable',
    );
    assert.ok(
      offlineCalls.every((c) => typeof c === 'string'),
      'no platform shell commands are sent for local UAC scan',
    );
  } finally {
    offlineFixture.close();
  }
});

test('native modal QR/form controls submit inline commands', async () => {
  const calls = [];
  const f = await fixture(async (url, init = {}) => {
    if (init.body) calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({}) };
  });
  try {
    const status = {
      configured: true,
      platform: 'signed_out',
      brokerAvailable: true,
      loggedIn: false,
      csrf: 'csrf',
    };
    let tree = await f.render(status);
    all(tree)
      .find((n) => n.type?.name === 'Action' && /登录平台/.test(text(n)))
      .props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls[0].action, 'inline_login');
    const providerId = '11111111-2222-4333-8444-555555555555';
    const inline = {
      providerId,
      providers: [
        { id: providerId, displayName: { zh: 'UAC' }, connectorType: 'uac' },
      ],
      step: { type: 'qr', status: 'waiting' },
      qr: { size: 21, path: 'M0 0h1v1h-1z' },
    };
    tree = await f.render({
      ...status,
      platform: 'authenticating',
      inlineLogin: inline,
    });
    assert.equal(all(tree).find((n) => n.type === 'svg').props.width, 160);
    assert.ok(
      !all(tree).some(
        (n) => n.props?.role === 'tablist' || n.type?.name === 'SegmentedTabs',
      ),
    );
    assert.ok(
      !all(tree).some((n) => n.type === 'h3' && text(n) === '平台连接'),
    );
    assert.doesNotMatch(text(tree), /用户码|系统浏览器/);
    const step = {
      type: 'form',
      formId: 'password',
      fields: [{ name: 'password', kind: 'password' }],
    };
    tree = await f.render({
      ...status,
      platform: 'authenticating',
      inlineLogin: { ...inline, step },
    });
    const form = all(tree).find((n) => n.type === 'form');
    let cleared = false;
    form.props.onSubmit({
      preventDefault() {},
      currentTarget: {
        elements: { namedItem: () => ({ value: 'test-password' }) },
        reset() {
          cleared = true;
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cleared, true);
    assert.equal(calls.at(-1).action, 'inline_advance');
    assert.equal(calls.at(-1).input.formId, 'password');
  } finally {
    f.close();
  }
});

test('business denial and wrong credentials show retry feedback separately from client configuration', async () => {
  const f = await fixture(async () => ({ ok: true, json: async () => ({}) }));
  try {
    const status = {
      configured: true,
      platform: 'signed_out',
      brokerAvailable: true,
      loggedIn: false,
      csrf: 'csrf',
    };
    let tree = await f.render({
      ...status,
      reason: 'login_denied',
      loginError: { code: 'access_denied' },
    });
    assert.match(text(tree), /已拒绝.*重新登录/);
    assert.doesNotMatch(text(tree), /检查客户端配置/);
    tree = await f.render({
      ...status,
      platform: 'authenticating',
      inlineLogin: {
        providerId: 'test',
        providers: [],
        step: {
          type: 'form',
          formId: 'password',
          fields: [],
          error: { code: 'iam.invalid_credentials' },
        },
      },
    });
    assert.match(text(tree), /口令或验证码错误.*重试/);
    assert.doesNotMatch(text(tree), /检查客户端配置/);
    tree = await f.render({
      ...status,
      reason: 'platform_rejected',
      loginError: { code: 'invalid_client' },
    });
    assert.match(text(tree), /检查客户端配置/);
  } finally {
    f.close();
  }
});

test('offline cold start leaves platform recovery in charge until the next status', async () => {
  for (const next of ['authenticated', 'signed_out', 'manual']) {
    let status = {
      configured: true,
      brokerAvailable: true,
      loggedIn: false,
      platform: 'unreachable',
      reason: 'offline',
      csrf: 'csrf',
    };
    const calls = [];
    let reads = 0;
    const f = await fixture(async (url, init = {}) => {
      if (String(url).includes('/auriga/uac/status'))
        return { ok: true, json: async () => ({ available: false }) };
      if (init.body) calls.push(JSON.parse(init.body).action);
      else reads++;
      return { ok: true, json: async () => status };
    });
    try {
      const first = await f.renderLogin();
      assert.deepEqual(calls, [], 'startup must not open a second sign-in');
      assert.equal(first, null);
      const before = reads;
      f.pollStatus();
      assert.equal(await f.renderLogin(), null);
      assert.ok(reads > before, 'the offline platform still polls status');
      assert.deepEqual(calls, []);
      if (next === 'manual') {
        // A manual request can originate from an older signed-out card.
        f.manual(signedOut);
      } else {
        status = {
          ...status,
          loggedIn: next === 'authenticated',
          platform: next,
          reason: undefined,
        };
        f.pollStatus();
      }
      const tree = await f.renderLogin();
      if (next === 'authenticated') {
        assert.equal(tree, null);
        assert.deepEqual(calls, []);
      } else {
        assert.equal(tree?.type.name, 'Modal', next);
        assert.deepEqual(calls, ['inline_login']);
      }
    } finally {
      f.close();
    }
  }
});

test('offline cold start also checks the fresh status after the login lock', async (t) => {
  const calls = [];
  let reads = 0;
  const f = await fixture(async (url, init = {}) => {
    if (String(url).includes('/auriga/uac/status'))
      return { ok: true, json: async () => ({ available: false }) };
    if (init.body) calls.push(JSON.parse(init.body).action);
    else reads++;
    const status =
      reads === 1
        ? signedOut
        : { ...signedOut, platform: 'unreachable', reason: 'offline' };
    return { ok: true, json: async () => status };
  });
  t.after(f.close);
  const tree = await f.renderLogin();
  assert.ok(reads > 1);
  assert.deepEqual(
    calls,
    [],
    'a fresh offline status supersedes the initial sign-out',
  );
  assert.equal(tree, null);
});

test('global native modal starts inline login, skips for the session, reopens and closes on success', async () => {
  let status = {
    configured: true,
    brokerAvailable: true,
    loggedIn: false,
    platform: 'signed_out',
    csrf: 'csrf',
  };
  const calls = [];
  const f = await fixture(async (url, init = {}) => {
    if (String(url).includes('/auriga/uac/status'))
      return { ok: true, json: async () => ({ available: false }) };
    if (init.body) calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => status };
  });
  try {
    let tree = await f.renderLogin();
    assert.equal(tree.type.name, 'Modal');
    assert.equal(tree.props.className, 'auriga-platform-login-dialog');
    assert.ok(
      all(tree).some((n) => n.props?.className === 'auriga-login-footer'),
    );
    assert.equal(calls.filter((c) => c.action === 'inline_login').length, 1);
    tree.props.onClose();
    assert.equal(await f.renderLogin(), null);
    assert.equal(calls.at(-1).action, 'cancel_login');
    f.manual(status);
    tree = await f.renderLogin();
    assert.equal(tree.type.name, 'Modal');
    assert.equal(calls.filter((c) => c.action === 'inline_login').length, 2);
    status = { ...status, loggedIn: true, platform: 'authenticated' };
    const card = all(tree).find((n) => n.type?.name === 'PlatformCard');
    card.props.reloadShell();
    assert.equal(await f.renderLogin(), null);
    assert.equal(f.intervals.size, 0);
    assert.ok(calls.every((c) => c.action !== 'open_login'));
  } finally {
    f.close();
  }
});

function lockManager() {
  let held = false;
  const queue = [];
  const pump = () => {
    if (held || !queue.length) return;
    const job = queue.shift();
    if (job.signal.aborted) {
      job.reject(new Error('aborted'));
      pump();
      return;
    }
    held = true;
    Promise.resolve(job.fn({ name: 'login' })).finally(() => {
      held = false;
      job.resolve();
      pump();
    });
  };
  return {
    request(_name, { signal }, fn) {
      return new Promise((resolve, reject) => {
        queue.push({ signal, fn, resolve, reject });
        pump();
      });
    },
  };
}
const signedOut = {
  configured: true,
  brokerAvailable: true,
  loggedIn: false,
  platform: 'signed_out',
  csrf: 'csrf',
};
test('tray fragment is consumed and cannot bypass skip after a remount', async () => {
  const calls = [];
  const f = await fixture(
    async (_url, init = {}) => {
      if (init.body) calls.push(JSON.parse(init.body));
      return { ok: true, json: async () => signedOut };
    },
    { hash: '#auriga=platform-login' },
  );
  try {
    const tree = await f.renderLogin();
    assert.equal(tree.type.name, 'Modal');
    assert.equal(f.hash(), '');
    tree.props.onClose();
    await f.renderLogin();
    f.reopen();
    f.remount();
    assert.equal(await f.renderLogin(), null);
    assert.equal(f.hash(), '');
    assert.equal(calls.filter((c) => c.action === 'inline_login').length, 1);
    assert.equal(f.intervals.size, 0);
  } finally {
    f.close();
  }
});
for (const status of [
  { ...signedOut, configured: false },
  { ...signedOut, brokerAvailable: false },
])
  test(
    'tray does not open modal without configuration and broker readiness ' +
      JSON.stringify(status),
    async () => {
      const calls = [];
      const f = await fixture(
        async (_url, init = {}) => {
          if (init.body) calls.push(JSON.parse(init.body));
          return { ok: true, json: async () => status };
        },
        { hash: '#auriga=platform-login' },
      );
      try {
        assert.equal(await f.renderLogin(), null);
        assert.equal(calls.length, 0);
        assert.equal(f.hash(), '');
        assert.ok([...f.intervals.values()].every((v) => v.ms !== 2000));
      } finally {
        f.close();
      }
    },
  );
test('manual launcher waits through broker readiness and sends one login when still offline', async (t) => {
  const offline = { ...signedOut, platform: 'unreachable', reason: 'offline' };
  const shellRead = Promise.withResolvers();
  const uacRead = Promise.withResolvers();
  const calls = [];
  let ready = false;
  let pause = false;
  let reads = 0;
  const f = await fixture(async (url, init = {}) => {
    const uac = String(url).includes('/auriga/uac/status');
    if (init.body) calls.push(JSON.parse(init.body).action);
    if (pause && !init.body) await (uac ? uacRead : shellRead).promise;
    if (uac) return { ok: true, json: async () => ({ available: false }) };
    if (ready && !init.body) reads++;
    const status = ready ? offline : { ...signedOut, brokerAvailable: false };
    return { ok: true, json: async () => status };
  });
  t.after(f.close);
  assert.equal(await f.renderLogin(), null);
  const launcher = await f.renderLauncher();
  const account = all(launcher).find((n) => n.type === 'button');
  pause = true;
  account.props.onClick();
  assert.equal((await f.renderLogin())?.type.name, 'Modal');
  uacRead.resolve();
  await f.renderLogin();
  assert.deepEqual(calls, []);
  ready = true;
  pause = false;
  shellRead.resolve();
  const manual = await f.renderLogin();
  assert.equal(
    manual?.type.name,
    'Modal',
    'manual opening must survive an offline response',
  );
  assert.ok(reads >= 2);
  assert.deepEqual(calls, ['inline_login']);
  manual.props.onClose();
  assert.equal(await f.renderLogin(), null);
});

test('an offline interactive login failure can retry on remount and still honors skip', async (t) => {
  let status = { ...signedOut, platform: 'authenticating' };
  const calls = [];
  const f = await fixture(async (url, init = {}) => {
    if (String(url).includes('/auriga/uac/status'))
      return { ok: true, json: async () => ({ available: false }) };
    if (init.body) calls.push(JSON.parse(init.body).action);
    return { ok: true, json: async () => status };
  });
  t.after(f.close);
  await f.renderLogin();
  assert.deepEqual(calls, []);
  status = {
    ...signedOut,
    platform: 'unreachable',
    reason: 'offline',
    loginError: {
      code: 'common.unavailable',
      correlationId: '10000000-0000-4000-8000-000000000001',
    },
  };
  f.remount();
  const retried = await f.renderLogin();
  assert.equal(retried?.type.name, 'Modal');
  assert.deepEqual(calls, ['inline_login']);
  retried.props.onClose();
  await f.renderLogin();
  f.remount();
  assert.equal(await f.renderLogin(), null);
  assert.equal(calls.filter((c) => c === 'inline_login').length, 1);
});

test('queued offline window releases the login lock to the next window without starting login', async (t) => {
  const locks = lockManager();
  const states = [signedOut, signedOut, signedOut];
  const calls = [[], [], []];
  const windows = await Promise.all(
    calls.map((list, i) =>
      fixture(
        async (url, init = {}) => {
          if (String(url).includes('/auriga/uac/status'))
            return { ok: true, json: async () => ({ available: false }) };
          if (init.body) list.push(JSON.parse(init.body).action);
          const status = states[i];
          return { ok: true, json: async () => status };
        },
        { locks },
      ),
    ),
  );
  t.after(() => windows.forEach((f) => f.close()));
  const first = await windows[0].renderLogin();
  for (const index of [1, 2]) {
    assert.match(text(await windows[index].renderLogin()), /其他窗口/);
  }
  assert.deepEqual(calls, [['inline_login'], [], []]);
  states[1] = { ...signedOut, platform: 'unreachable', reason: 'offline' };
  first.props.onClose();
  await windows[0].renderLogin();
  assert.equal(await windows[1].renderLogin(), null);
  assert.equal((await windows[2].renderLogin())?.type.name, 'Modal');
  assert.deepEqual(calls[1], []);
  assert.deepEqual(calls[2], ['inline_login']);
});

test('only one tab owns login while the other waits without sending commands', async () => {
  const locks = lockManager(),
    calls = [[], []];
  const fixtures = await Promise.all(
    calls.map((list) =>
      fixture(
        async (_url, init = {}) => {
          if (init.body) list.push(JSON.parse(init.body));
          return { ok: true, json: async () => signedOut };
        },
        { locks },
      ),
    ),
  );
  try {
    await fixtures[0].renderLogin();
    const waiting = await fixtures[1].renderLogin();
    assert.equal(calls[0].filter((c) => c.action === 'inline_login').length, 1);
    assert.equal(calls[1].length, 0);
    assert.ok(!all(waiting).some((n) => n.type?.name === 'PlatformCard'));
    assert.match(text(waiting), /\u5176\u4ed6\u7a97\u53e3/);
    assert.doesNotMatch(text(waiting), /unreachable/);
    assert.equal(fixtures[1].intervals.size, 0);
  } finally {
    fixtures.forEach((f) => f.close());
  }
});

test('overview never duplicates modal QR rendering and a busy broker is not reported offline', async () => {
  const calls = [];
  const f = await fixture(async (_url, init = {}) => {
    if (init.body) calls.push(JSON.parse(init.body));
    return { ok: false, status: 409, json: async () => ({}) };
  });
  const status = {
    ...signedOut,
    platform: 'authenticating',
    inlineLogin: {
      providerId: 'test',
      providers: [],
      step: { type: 'qr', status: 'waiting' },
      qr: { size: 21, path: '' },
    },
  };
  try {
    const overview = await f.render(status, false);
    assert.ok(!all(overview).some((n) => n.type === 'svg'));
    const tree = await f.render({ ...signedOut });
    all(tree)
      .find((n) => n.type?.name === 'Action' && n.props.primary)
      .props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    const result = await f.render(signedOut);
    assert.doesNotMatch(text(result), /\u5e73\u53f0\u4e0d\u53ef\u8fbe/);
    assert.equal(calls.at(-1).action, 'inline_login');
  } finally {
    f.close();
  }
});

for (const dismiss of ['skip', 'close'])
  test(`overview explicit scan after ${dismiss} opens visible QR, keeps polling and submits the team form`, async () => {
    let status = { ...signedOut };
    const calls = [];
    const providers = [
      { id: 'company', displayName: { zh: '公司扫码' }, connectorType: 'uac' },
      {
        id: 'team',
        displayName: { zh: '团队账号' },
        connectorType: 'team-account',
      },
    ];
    const f = await fixture(
      async (_url, init = {}) => {
        if (init.body) {
          const command = JSON.parse(init.body);
          calls.push(command);
          if (command.action === 'open_login')
            status = {
              ...signedOut,
              platform: 'authenticating',
              deviceAttempt: { userCode: 'BCDF-GHJK' },
            };
          if (command.action === 'cancel_login') status = { ...signedOut };
          if (command.action === 'inline_login')
            status = {
              ...signedOut,
              platform: 'authenticating',
              inlineLogin: {
                providerId: 'company',
                providers,
                step: { type: 'qr', status: 'waiting' },
                qr: { size: 21, path: 'M0 0h1v1h-1z' },
              },
            };
          if (command.action === 'inline_advance') {
            const inline = status.inlineLogin;
            if (command.input.operation === 'poll')
              status = {
                ...status,
                inlineLogin: {
                  ...inline,
                  step: { type: 'qr', status: 'scanned' },
                },
              };
            if (command.input.operation === 'select')
              status = {
                ...status,
                inlineLogin: {
                  ...inline,
                  providerId: command.input.providerId,
                  step: {
                    type: 'form',
                    formId: 'password',
                    fields: [{ name: 'password', kind: 'password' }],
                  },
                },
              };
            if (command.input.operation === 'submit')
              status = {
                ...signedOut,
                loggedIn: true,
                platform: 'authenticated',
              };
          }
        }
        return { ok: true, json: async () => status };
      },
      { controlTimeouts: true },
    );
    const polling = () =>
      [...f.timeouts].filter(([, timer]) => timer.ms === 2000);
    try {
      const initial = await f.renderLogin();
      assert.equal(initial.type.name, 'Modal');
      assert.equal(
        calls.filter((call) => call.action === 'inline_login').length,
        1,
      );
      if (dismiss === 'close') initial.props.onClose();
      else
        all(initial)
          .find(
            (node) =>
              typeof node.props?.className === 'string' &&
              node.props.className.includes('auriga-login-skip') &&
              /暂不登录/.test(text(node)),
          )
          .props.onClick();
      assert.equal(await f.renderLogin(), null);
      assert.equal(calls.at(-1).action, 'cancel_login');
      const overview = await f.renderOverview(status);
      all(overview)
        .find(
          (node) =>
            node.type?.name === 'Action' && /扫码或团队账号/.test(text(node)),
        )
        .props.onClick();
      let visible = await f.renderLoginContent();
      assert.ok(
        visible,
        'explicit platform sign-in must reopen a visible surface after Skip',
      );
      assert.equal(
        all(visible).find((node) => node.type === 'svg')?.props.width,
        160,
      );
      assert.equal(
        calls.filter((call) => call.action === 'inline_login').length,
        2,
      );
      assert.equal(polling().length, 1);
      const background = await f.renderOverview(status);
      assert.ok(!all(background).some((node) => node.type === 'svg'));
      assert.equal(polling().length, 1, 'only the visible login surface polls');
      f.fireTimeout(polling()[0][0]);
      visible = await f.renderLoginContent();
      assert.deepEqual(calls.at(-1), {
        action: 'inline_advance',
        input: { operation: 'poll' },
      });
      assert.equal(polling().length, 1, 'a scanned QR continues polling');
      if (dismiss === 'close') {
        (await f.renderLogin()).props.onClose();
        assert.equal(await f.renderLoginContent(), null);
        assert.equal(calls.at(-1).action, 'cancel_login');
        assert.equal(polling().length, 0, 'closing inline cancels QR polling');
        assert.equal(f.intervals.size, 0);
        const cancelled = calls.length;
        f.reopen();
        assert.equal(await f.renderLoginContent(), null);
        assert.equal(
          calls.length,
          cancelled,
          'Tray cannot reopen a skipped attempt',
        );
        const retry = await f.renderOverview(status);
        all(retry)
          .find(
            (node) =>
              node.type?.name === 'Action' && /扫码或团队账号/.test(text(node)),
          )
          .props.onClick();
        visible = await f.renderLoginContent();
        assert.equal(
          all(visible).find((node) => node.type === 'svg')?.props.width,
          160,
        );
        assert.equal(polling().length, 1);
      }
      all(visible)
        .find((node) => node.type === 'button' && text(node) === '团队账号')
        .props.onClick();
      visible = await f.renderLoginContent();
      assert.equal(calls.at(-1).input.providerId, 'team');
      assert.equal(
        polling().length,
        0,
        'switching to the form cancels QR polling',
      );
      const form = all(visible).find((node) => node.type === 'form');
      assert.ok(form, 'the selected team form is visible');
      let cleared = false;
      form.props.onSubmit({
        preventDefault() {},
        currentTarget: {
          elements: { namedItem: () => ({ value: 'fixture-password' }) },
          reset() {
            cleared = true;
          },
        },
      });
      assert.equal(await f.renderLoginContent(), null);
      assert.equal(cleared, true);
      assert.deepEqual(calls.at(-1), {
        action: 'inline_advance',
        input: {
          operation: 'submit',
          formId: 'password',
          values: { password: 'fixture-password' },
        },
      });
      assert.equal(polling().length, 0);
      assert.equal(f.intervals.size, 0);
      assert.equal(
        calls.filter((call) => call.action === 'inline_login').length,
        dismiss === 'close' ? 3 : 2,
        'each opening starts inline exactly once',
      );
      assert.equal(
        calls.filter((call) => call.action === 'open_login').length,
        0,
        'system browser open_login is never triggered automatically',
      );
    } finally {
      f.close();
    }
  });

test('Auriga settings are accessible from its own panel without a native settings section', async () => {
  const f = await fixture();
  try {
    assert.equal(f.hasSettingsSection(), false);
    const main = await f.renderMain();
    const layout = all(main).find((node) => node.type?.name === 'AurigaLayout');
    assert.ok(layout);
    layout.props.onTabChange('settings');
    const settings = all(await f.renderMain()).find(
      (node) => node.type?.name === 'Settings',
    );
    assert.ok(settings);
    assert.equal(settings.props.embedded, true);
    f.disposePlugin();
    assert.equal(f.hasAccountLauncher(), false);
  } finally {
    f.close();
  }
});

for (const outcome of [
  'accepted',
  'interrupted',
  'rejected',
  'delayed',
  'hung',
  'denied',
  'failed',
]) {
  test(`desktop restart ${outcome} reconnects with status reads only and never queues twice`, async (t) => {
    let offline = false,
      restarted = false,
      posts = 0;
    const f = await fixture(
      async (url, init = {}) => {
        if (!String(url).endsWith('/auriga/settings/desktop'))
          return { ok: false, status: 404 };
        assert.equal(init.redirect, 'error');
        assert.equal(init.credentials, 'same-origin');
        if (init.method === 'POST') {
          posts++;
          assert.equal(JSON.parse(init.body).action, 'restart');
          if (outcome === 'interrupted') throw new TypeError('response lost');
          if (outcome === 'rejected') return { ok: false, status: 409 };
          return {
            ok: true,
            status: 202,
            json: async () => {
              throw new TypeError('workspace closed after headers');
            },
          };
        }
        if (offline && outcome === 'hung')
          return new Promise((_, reject) =>
            init.signal.addEventListener(
              'abort',
              () => reject(init.signal.reason),
              { once: true },
            ),
          );
        if (offline && outcome === 'denied') return { ok: false, status: 403 };
        if (offline && outcome === 'failed')
          return {
            ok: true,
            json: async () => ({
              desktopVersion: '1.0',
              desktop: {
                restartRequired: true,
                canRestart: true,
                pendingVersion: '2.0',
                error: 'apply',
                applyFailures: 1,
              },
            }),
          };
        if (offline) throw new TypeError('offline');
        if (posts && !restarted)
          return {
            ok: true,
            json: async () => ({
              desktopVersion: '1.0',
              desktop: {
                phase: 'installing',
                busy: true,
                restartRequired: false,
              },
            }),
          };
        return {
          ok: true,
          json: async () => ({
            desktopVersion: restarted ? '2.0' : '1.0',
            desktop: restarted
              ? { restartRequired: false, canRestart: true }
              : {
                  restartRequired: true,
                  canRestart: true,
                  pendingVersion: '2.0',
                },
          }),
        };
      },
      { url: 'https://instance.example.com:8443/', controlTimeouts: true },
    );
    t.after(() => f.close());
    const status = async () =>
      all(await f.renderLauncher({ wide: true })).find(
        (n) => n.props.className === 'auriga-sidebar-update',
      );
    const tick = async (ms) => {
      const timer = [...f.timeouts].find(([, x]) => x.ms === ms);
      assert.ok(timer, 'expected desktop timer ' + ms);
      f.timeouts.delete(timer[0]);
      await timer[1].fn();
    };
    await status();
    const first = await status();
    assert.equal(first.props['aria-label'], '安装并重启');
    await first.props.onClick();
    if (outcome === 'rejected') {
      assert.equal((await status()).props['aria-label'], '重试更新');
      assert.equal(posts, 1);
      return;
    }
    await first.props.onClick();
    const label = outcome === 'interrupted' ? '正在确认' : '正在重启';
    const waiting = await status();
    assert.equal(waiting.props['aria-label'], label);
    assert.equal(waiting.props.role, 'status');
    assert.equal(waiting.props.onClick, undefined);
    await tick(1000);
    assert.equal((await status()).props['aria-label'], label);
    offline = true;
    if (outcome === 'hung') {
      const pending = tick(1000);
      await tick(10000);
      await pending;
    } else await tick(1000);
    if (outcome === 'denied' || outcome === 'failed') {
      const read = await status();
      if (outcome === 'denied') assert.equal(read, undefined);
      else assert.equal(read.props['aria-label'], '重试更新');
      assert.equal(posts, 1);
      assert.ok(![...f.timeouts.values()].some((x) => x.ms === 300000));
      return;
    }
    assert.equal((await status()).props['aria-label'], label);
    if (outcome === 'delayed') {
      await tick(300000);
      assert.equal((await status()).props['aria-label'], '请查看托盘');
    }
    offline = false;
    restarted = true;
    await tick(1000);
    assert.equal(await status(), undefined);
    assert.equal(posts, 1);
    assert.ok(
      ![...f.timeouts.values()].some((x) => x.ms === 300000 || x.ms === 30000),
    );
  });
}

test('desktop updates stay in the sidebar as availability, byte progress, restart and retry', async () => {
  let desktop = null;
  let reads = 0;
  const actions = [];
  const f = await fixture(
    async (url, init = {}) => {
      if (!String(url).endsWith('/auriga/settings/desktop'))
        return { ok: false, status: 404 };
      if (init.method === 'POST') {
        actions.push(JSON.parse(init.body).action);
        if (actions.at(-1) === 'update')
          desktop = {
            ...desktop,
            transferActive: true,
            phase: 'downloading',
            downloadedBytes: 8,
            totalBytes: 100,
          };
        return { ok: true, status: 202, json: async () => desktop };
      }
      reads++;
      return { ok: true, json: async () => ({ desktop }) };
    },
    { url: 'https://instance.example.com:8443/', controlTimeouts: true },
  );
  const update = async (wide = true) =>
    all(await f.renderLauncher({ wide })).find(
      (node) => node.props.className === 'auriga-sidebar-update',
    );
  const refresh = async (value, ms = 15000) => {
    desktop = value;
    const entry = [...f.timeouts.entries()].find(
      ([, timer]) => timer.ms === ms,
    );
    assert.ok(entry, 'desktop poller delay ' + ms);
    const [id, timer] = entry;
    f.timeouts.delete(id);
    await timer.fn();
  };
  try {
    assert.equal(await update(), undefined);
    const main = await f.renderMain();
    assert.equal(reads, 1, 'the sidebar and Auriga panel share one poller');
    assert.deepEqual(Array.from(main.props.banners), []);
    await refresh({ available: { version: '2.0' } });
    const available = await update();
    assert.equal(available.props['aria-label'], '新版本');
    await available.props.onClick();
    const progress = await update();
    assert.equal(progress.props.role, 'progressbar');
    assert.equal(progress.props['aria-valuenow'], 8);
    assert.match(text(progress), /8%/);
    const collapsed = await update(false);
    assert.equal(collapsed.props['data-collapsed'], true);
    assert.equal(text(collapsed).trim(), '8%');
    await refresh({ required: true, restartRequired: true, canRestart: true });
    const ready = await update();
    assert.equal(ready.props['aria-label'], '安装并重启');
    await ready.props.onClick();
    assert.deepEqual(actions, ['update', 'restart']);
    assert.deepEqual(Array.from((await f.renderMain()).props.banners), []);
    await refresh(
      { error: 'updateFailed', available: { version: '2.0' } },
      1000,
    );
    assert.equal((await update()).props['aria-label'], '重试更新');
    await refresh({ confirmationRequired: true });
    assert.equal(await update(), undefined);
  } finally {
    f.close();
  }
});

test('settings.launcher replaces DSH bottom-left account slot with Auriga avatar, name, empNo and sign-in/out actions', async () => {
  const requests = [];
  let rejectLocalLogout = true;
  let uacState = {
    available: true,
    state: 'authenticated',
    empNo: '001001',
    department: '部门测试名',
    platformLink: 'matched',
    platformBinding: 'c'.repeat(64),
    csrf: undefined,
  };
  let shellState = {
    configured: true,
    brokerAvailable: true,
    loggedIn: true,
    connected: true,
    account: { displayName: '张三', profileBinding: 'c'.repeat(64) },
    csrf: 'shell-csrf',
  };
  const f = await fixture(async (url, init = {}) => {
    const href = String(url);
    if (init.method === 'POST')
      requests.push({ url: href, body: JSON.parse(init.body) });
    if (rejectLocalLogout && href.includes('/auriga/uac/logout'))
      return { ok: false, status: 403 };
    if (href.includes('/auriga/uac/status'))
      return { ok: true, json: async () => uacState };
    if (href.includes('/auriga/shell/status'))
      return { ok: true, json: async () => shellState };
    return { ok: true, json: async () => ({ ok: true }) };
  });
  try {
    assert.equal(f.hasAccountLauncher(), true);
    let settingsOpened = 0;
    const signedTree = await f.renderLauncher({
      wide: true,
      openSettings: () => settingsOpened++,
    });
    const renderedText = text(signedTree);
    assert.match(renderedText, /张/);
    assert.match(renderedText, /张三/);
    assert.match(renderedText, /001001/);
    assert.doesNotMatch(renderedText, /部门测试名|本地身份|平台已连接/);
    // Open fallback menu and trigger settings + sign-out
    const trigger = all(signedTree).find((n) => n.type === 'button');
    assert.equal(trigger.props.title, '张三 (001001)');
    trigger.props.onClick();
    const opened = await f.renderLauncher({
      wide: true,
      openSettings: () => settingsOpened++,
    });
    const items = all(opened).filter((n) => n.props?.role === 'menuitem');
    assert.equal(items.length, 2);
    items[0].props.onClick();
    assert.equal(settingsOpened, 1);
    items[1].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.includes('/auriga/uac/logout'));
    rejectLocalLogout = false;
    uacState = { ...uacState, csrf: 'uac-csrf' };
    const afterFailure = await f.renderLauncher({ wide: true });
    all(afterFailure)
      .find((n) => n.type === 'button')
      .props.onClick();
    const retryMenu = await f.renderLauncher({ wide: true });
    all(retryMenu)
      .filter((n) => n.props?.role === 'menuitem')[1]
      .props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 3);
    assert.ok(requests[1].url.includes('/auriga/uac/logout'));
    assert.ok(
      requests[2].url.includes('/auriga/shell/command') &&
        requests[2].body.action === 'logout',
    );
  } finally {
    f.close();
  }
});

for (const shellState of [
  null,
  { configured: false, brokerAvailable: false, loggedIn: false },
])
  test(
    'manual account login keeps local UAC visible while platform is unavailable: ' +
      (shellState ? 'unconfigured' : 'unknown'),
    async () => {
      const f = await fixture(
        async (url) =>
          String(url).includes('/auriga/uac/status')
            ? {
                ok: true,
                json: async () => ({
                  available: true,
                  state: 'signed_out',
                  csrf: 'uac-csrf',
                }),
              }
            : shellState
              ? { ok: true, json: async () => shellState }
              : { ok: false, status: 503 },
        { skipped: true },
      );
      try {
        await f.renderLogin();
        const launcher = await f.renderLauncher();
        all(launcher)
          .find((n) => n.type === 'button')
          .props.onClick();
        const overlay = await f.renderLogin();
        assert.ok(
          overlay,
          'local login must not be gated by platform readiness',
        );
        assert.ok(
          all(overlay).some((n) => n.type?.name === 'LocalIdentityCard'),
        );
      } finally {
        f.close();
      }
    },
  );

test('account launcher retries a failed image and reuses only the current verified session avatar', async () => {
  let uac = null;
  const f = await fixture(
    async (url) =>
      String(url).includes('/auriga/uac/status') && uac
        ? { ok: true, json: async () => uac }
        : { ok: false, status: 503 },
    { controlTimeouts: true },
  );
  try {
    const unknown = await f.renderLauncher();
    assert.match(text(unknown), /状态未知|正在确认/);
    uac = {
      available: true,
      state: 'authenticated',
      empNo: 'A1001',
      displayName: 'Alice Example',
      loginAt: '2026-11-29T05:00:00.000Z',
      avatarUrl: 'https://profile.example.com/alice.png',
    };
    f.pollStatus();
    await new Promise((resolve) => setImmediate(resolve));
    const signed = await f.renderLauncher();
    assert.match(text(signed), /Alice Example/);
    const avatar = all(signed).find((n) => n.type === 'img');
    assert.equal(avatar.props.src, uac.avatarUrl);
    assert.equal(avatar.props.referrerPolicy, 'no-referrer');
    avatar.props.onError();
    const fallback = await f.renderLauncher();
    assert.ok(!all(fallback).some((n) => n.type === 'img'));
    assert.match(text(fallback), /A/);
    const retry = [...f.timeouts].find(([, timer]) => timer.ms === 1500);
    assert.ok(retry);
    f.fireTimeout(retry[0]);
    const recovered = all(await f.renderLauncher()).find(
      (n) => n.type === 'img',
    );
    assert.equal(recovered.props.src, uac.avatarUrl);
    recovered.props.onLoad();
    const { avatarUrl, ...withoutAvatar } = uac;
    uac = withoutAvatar;
    f.remountLauncher();
    assert.equal(
      all(await f.renderLauncher()).find((n) => n.type === 'img').props.src,
      avatarUrl,
    );
    uac = { ...uac, loginAt: '2026-11-29T06:00:00.000Z' };
    f.remountLauncher();
    assert.ok(!all(await f.renderLauncher()).some((n) => n.type === 'img'));
    uac = { available: true, state: 'signed_out' };
    f.remountLauncher();
    assert.ok(!all(await f.renderLauncher()).some((n) => n.type === 'img'));
    uac = withoutAvatar;
    f.remountLauncher();
    assert.ok(!all(await f.renderLauncher()).some((n) => n.type === 'img'));
  } finally {
    f.close();
  }
});

test('launcher retains verified UAC presentation on status failure but drops it on sign-out or admission denial', async () => {
  const alice = {
    available: true,
    state: 'authenticated',
    empNo: 'A1001',
    displayName: 'Alice Example',
    loginAt: '2026-11-29T05:00:00.000Z',
    avatarUrl: 'https://profile.example.com/alice.png',
  };
  let value = alice;
  let status = 200;
  const f = await fixture(async (url) => {
    if (!String(url).includes('/auriga/uac/status'))
      return { ok: false, status: 503 };
    return { ok: status === 200, status, json: async () => value };
  });
  try {
    const poll = async () => {
      f.pollStatus();
      await new Promise((resolve) => setImmediate(resolve));
      return f.renderLauncher();
    };
    assert.match(text(await f.renderLauncher()), /Alice Example/);
    status = 503;
    const offline = await poll();
    assert.match(text(offline), /Alice Example/);
    assert.equal(
      all(offline).find((n) => n.type === 'img').props.src,
      alice.avatarUrl,
    );
    status = 403;
    assert.doesNotMatch(text(await poll()), /Alice Example/);
    status = 200;
    assert.match(text(await poll()), /Alice Example/);
    value = { available: true, state: 'signed_out' };
    assert.doesNotMatch(text(await poll()), /Alice Example/);
  } finally {
    f.close();
  }
});

for (const local of [
  { available: true, state: 'signed_out' },
  { available: true, reason: 'status_unavailable' },
])
  test(
    'platform login cannot replace a separate local identity state: ' +
      (local.state ?? local.reason),
    async () => {
      const f = await fixture(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/auriga/uac/status')
            ? local
            : {
                configured: true,
                brokerAvailable: true,
                loggedIn: true,
                connected: true,
                account: { displayName: 'Platform Only' },
                csrf: 'shell-csrf',
              },
      }));
      try {
        const launcher = await f.renderLauncher();
        assert.doesNotMatch(text(launcher), /Platform Only/);
        assert.doesNotMatch(text(launcher), /平台已连接|本地身份|平台未连接/);
        assert.match(text(launcher), local.reason ? /身份状态未知/ : /未登录/);
        if (local.reason)
          assert.ok(
            !all(launcher).some((n) => n.props?.['data-signed-out'] === 'true'),
          );
        assert.ok(
          !all(launcher).some((n) => n.props?.role === 'menuitem'),
          'signed-out launcher opens login directly without a menu',
        );
      } finally {
        f.close();
      }
    },
  );

for (const [reason, hint] of [
  ['v20_app_bound', /不支持静默 SSO.*扫码/],
  ['browser_store_unreadable', /可能被占用.*关闭浏览器.*扫码/],
  ['dns_address_mismatch', /受控配置.*管理员.*DNS/],
])
  test('local login shows an actionable diagnostic: ' + reason, async () => {
    const uac = {
      available: true,
      state: 'signed_out',
      csrf: 'synthetic',
      ssoDiagnostic: reason,
    };
    const f = await fixture(async (url) => ({
      ok: true,
      json: async () =>
        String(url).includes('/auriga/uac/status')
          ? uac
          : { configured: false, loggedIn: false },
    }));
    try {
      assert.match(
        text(await f.renderLocalIdentity(uac, { modal: false })),
        hint,
      );
      assert.doesNotMatch(
        text(await f.renderLocalIdentity(uac, { modal: true, active: true })),
        hint,
      );
    } finally {
      f.close();
    }
  });

test('automatic association shows no browser instruction and keeps MFA visible in the normal card', async () => {
  const f = await fixture(async () => ({ ok: true, json: async () => ({}) }));
  const status = {
    configured: true,
    brokerAvailable: true,
    loggedIn: false,
    platform: 'authenticating',
    localUacProof: true,
    csrf: 'csrf',
  };
  try {
    const working = await f.render(status, false);
    assert.match(text(working), /正在连接平台/);
    assert.doesNotMatch(text(working), /请在系统浏览器/);
    const pending = await f.render(
      {
        ...status,
        inlineLogin: {
          providers: [],
          providerId: 'uac',
          step: {
            type: 'form',
            formId: 'platform_totp',
            fields: [{ name: 'otp', kind: 'otp', required: true }],
          },
        },
      },
      false,
    );
    assert.ok(
      all(pending).some((n) => n.type === 'form'),
      'automatic MFA remains visible even when the shared overlay is available',
    );
    assert.ok(all(pending).some((n) => n.props?.name === 'otp'));
  } finally {
    f.close();
  }
});

test('rejected local association has a one-click retry and safe diagnostics in the platform card', async () => {
  const calls = [];
  const shell = {
    configured: true,
    brokerAvailable: true,
    loggedIn: false,
    platform: 'reauth_required',
    reason: 'login_denied',
    canRetryLocalUac: true,
    loginError: {
      code: 'iam.uac_proof_subject_required',
      correlationId: '135955a8-3864-42da-93a6-dc6d20bc184b',
    },
    csrf: 'csrf',
  };
  const f = await fixture(async (url, init = {}) => {
    if (init.body) calls.push(JSON.parse(init.body));
    return {
      ok: true,
      json: async () =>
        String(url).includes('/auriga/uac/status')
          ? { available: true, state: 'authenticated', empNo: '001Ab' }
          : shell,
    };
  });
  try {
    assert.equal(await f.renderLogin(), null);
    assert.deepEqual(calls, []);
    const card = await f.renderOverview(shell);
    const details = all(card).find((node) => node.type === 'details');
    assert.match(text(details), /错误详情.*iam\.uac_proof_subject_required/);
    assert.ok(text(details).includes(shell.loginError.correlationId));
    assert.doesNotMatch(text(card), /平台登录已过期/);
    const primary = all(card).find(
      (node) => node.type?.name === 'Action' && node.props.primary,
    );
    assert.match(text(primary), /用本机身份重新连接平台/);
    primary.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [{ action: 'retry_local_uac' }]);
  } finally {
    f.close();
  }
});

for (const change of ['account', 'generation'])
  test(
    'launcher binds platform profile to the same UAC snapshot during ' +
      change +
      ' changes',
    async () => {
      const initialBinding = 'a'.repeat(64),
        nextBinding = 'b'.repeat(64);
      let shell = {
        configured: true,
        brokerAvailable: true,
        loggedIn: true,
        connected: true,
        account: {
          subject: 'account-a',
          displayName: 'Alice Example',
          avatarUrl: 'https://profile.example.com/alice.png',
          profileBinding: initialBinding,
        },
        csrf: 'shell-csrf',
      };
      let local = {
        available: true,
        state: 'authenticated',
        empNo: 'A1001',
        platformLink: 'matched',
        platformBinding: initialBinding,
        csrf: 'uac-csrf',
      };
      let hold = false,
        release;
      const f = await fixture(async (url) => {
        if (String(url).includes('/auriga/uac/status')) {
          if (hold)
            return new Promise((resolve) => {
              release = () => resolve({ ok: true, json: async () => local });
            });
          return { ok: true, json: async () => local };
        }
        return { ok: true, json: async () => shell };
      });
      try {
        assert.match(text(await f.renderLauncher()), /Alice Example/);
        hold = true;
        shell = {
          ...shell,
          account: {
            subject: change === 'account' ? 'account-b' : 'account-a',
            displayName: 'New Identity',
            avatarUrl: 'https://profile.example.com/new.png',
            profileBinding: nextBinding,
          },
        };
        f.pollStatus();
        await new Promise((resolve) => setImmediate(resolve));
        let current = await f.renderLauncher();
        assert.doesNotMatch(text(current), /New Identity/);
        assert.ok(
          !all(current).some((n) => n.props?.src === shell.account.avatarUrl),
        );
        assert.match(text(current), /A1001/);
        release?.();
        await new Promise((resolve) => setImmediate(resolve));
        assert.doesNotMatch(
          text(await f.renderLauncher()),
          /New Identity/,
          'late old matched status cannot bind the new snapshot',
        );
        hold = false;
        local = {
          ...local,
          platformBinding: nextBinding,
          empNo: change === 'account' ? 'B2002' : 'A1001',
        };
        f.pollStatus();
        await new Promise((resolve) => setImmediate(resolve));
        current = await f.renderLauncher();
        assert.match(text(current), /New Identity/);
      } finally {
        release?.();
        f.close();
      }
    },
  );

test('sidebar brand nameplate renders Auriga DSH in one consistent style', async () => {
  const f = await fixture();
  try {
    const brand = f.renderBrandName();
    assert.equal(brand.type, 'span');
    assert.equal(brand.props.className, 'auriga-brand-name');
    assert.deepEqual(brand.children, ['Auriga DSH']);
    assert.match(f.styleText(), /\.auriga-brand-name\{/);
    assert.doesNotMatch(f.styleText(), /\.auriga-brand-suffix\b/);
  } finally {
    f.close();
  }
});

test('brand slots follow DSH theme changes, skin precedence and teardown', async () => {
  const f = await fixture(undefined, { scheme: 'light' });
  try {
    const doc = f.document;
    const root = doc.documentElement;
    // jsdom ignores media queries. Apply the dark OS rule directly to model
    // a browser whose preferred scheme is the opposite of the DSH setting.
    const style = [...doc.querySelectorAll('style')].find((item) =>
      item.textContent.includes('.auriga-brand-mark'),
    );
    style.textContent = style.textContent.replace(
      /@media \(prefers-color-scheme: dark\) \{ (\.auriga-brand-mark \{[^}]+\}) \}/,
      '$1',
    );
    const icons = createSettingsIcons((type, props) => ({ type, props }));
    const marks = [f.renderHeroBrandMark(), icons.AurigaMark({ size: 24 })].map(
      ({ props }) => {
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', props.className);
        doc.body.append(svg);
        return svg;
      },
    );
    const assertColor = (color) => {
      for (const svg of marks) {
        const css = doc.defaultView.getComputedStyle(svg);
        assert.equal(css.getPropertyValue('--auriga-mark-color').trim(), color);
      }
    };
    assert.equal(root.dataset.aurigaBrandScheme, 'light');
    assertColor('#000');
    f.changeScheme('dark');
    assertColor('#fff');
    root.dataset.dshDreamSkinScheme = 'light';
    assertColor('#000');
    f.changeScheme('light');
    root.dataset.dshDreamSkinScheme = 'dark';
    assertColor('#fff');
    delete root.dataset.dshDreamSkinScheme;
    assertColor('#000');
    f.changeScheme('unknown');
    assertColor('#fff');
    f.changeScheme('light');
    doc.body.setAttribute('data-ds-dark-theme', '');
    assertColor('#000');
    f.changeScheme('unknown');
    assert.equal(root.dataset.aurigaBrandScheme, undefined);
    assertColor('#fff');
    f.changeScheme('dark');
    f.disposePlugin();
    f.changeScheme('light');
    assert.equal(root.dataset.aurigaBrandScheme, undefined);
  } finally {
    f.close();
  }
});

test('conversation hero brand mark reuses the Auriga BrandMark', async () => {
  const f = await fixture();
  try {
    assert.equal(f.hasHeroBrandMark(), true);
    const mark = f.renderHeroBrandMark({ size: 34, className: 'fish' });
    assert.equal(mark.type, 'svg');
    assert.equal(mark.props.width, 34);
    assert.equal(mark.props.height, 34);
    assert.equal(mark.props.viewBox, '0 0 240 240');
    assert.match(mark.props.className, /\bauriga-brand-mark\b/);
    assert.match(mark.props.className, /\bfish\b/);
    const icons = createSettingsIcons((type, props, ...children) => ({
      type,
      props,
      children,
    }));
    for (const [size, name] of [
      [24, 'small'],
      [34, 'icon'],
    ]) {
      const source = await readFile(
        new URL(
          `../../../assets/brand/auriga-dsh-${name}.svg`,
          import.meta.url,
        ),
        'utf8',
      );
      for (const logo of [
        f.renderHeroBrandMark({ size }),
        icons.AurigaMark({ size }),
      ]) {
        assert.match(logo.props.className, /\bauriga-brand-mark\b/);
        assert.equal(logo.children.length, 1);
        const path = logo.children[0];
        assert.equal(path.type, 'path');
        assert.equal(path.props.fill, 'var(--auriga-mark-color, #000)');
        assert.ok(source.includes(`d="${path.props.d}"`));
        assert.ok(source.includes(`transform="${path.props.transform}"`));
      }
    }
  } finally {
    f.close();
  }
});

for (const [source, action] of [
  ['saved', 'waiting'],
  ['sso', 'waiting'],
  ['saved', 'unavailable'],
  ['saved', 'skip'],
  ['sso', 'switch'],
  ['saved', 'before-code'],
]) {
  test(
    'automatic login modal respects startup intent via local routes: ' +
      source +
      ' ' +
      action,
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'auriga-modal-'));
      let now = Date.now(),
        offline = false,
        timer,
        status,
        starts = 0;
      const make = () =>
        createLocalUacIdentity({
          directory,
          now: () => now,
          setTimer(fn) {
            timer = fn;
          },
          clearTimer() {
            timer = undefined;
          },
          loadConfig: async () => ({
            revalidation: { retryIntervalSeconds: 5, intervalSeconds: 7200 },
          }),
          readBrowserCookies: async () => new Map([['test', 'value']]),
          createAdapter: () => ({
            validate() {},
            identityDomain: () => 'a'.repeat(64),
            ssoCookieSpec: () => (source === 'sso' || !offline ? {} : null),
            extractSsoCredentials: () => ({
              empNo: '00123',
              token: 'synthetic',
            }),
            async verify({ empNo, token }) {
              return offline
                ? { success: false, failureClass: 'upstream_fault' }
                : { success: true, empNo, token };
            },
            department: async () => ({ available: false }),
            scan: async () => ({
              state: 'unavailable',
              failureCode: 'transport_error',
            }),
            qrContent: () => 'synthetic-login',
          }),
        });
      t.after(async () => {
        await identity.close();
        await rm(directory, { recursive: true, force: true });
      });
      let identity;
      if (source === 'saved') {
        identity = make();
        await new Promise((resolve) => identity.subscribe(resolve));
        await identity.close();
      }
      offline = true;
      identity = make();
      const routes = createUacRoutes({
        auth: { requestRejection: () => undefined },
        sameOrigin: () => true,
        identity: () => identity,
      });
      const f = await fixture(
        async (url, init = {}) => {
          const path = new URL(url).pathname;
          if (!path.startsWith('/auriga/uac/'))
            return {
              ok: true,
              json: async () => ({
                configured: true,
                brokerAvailable: true,
                loggedIn: false,
                platform: 'signed_out',
              }),
            };
          if (path.endsWith('/start')) starts++;
          const req = Object.assign(init.body ? [Buffer.from(init.body)] : [], {
            url: path,
            method: init.method ?? 'GET',
            headers: {
              'content-type': init.headers?.['content-type'],
              'x-auriga-csrf': init.headers?.['X-Auriga-CSRF'],
            },
          });
          let code, payload;
          await routes(req, {
            writeHead(value) {
              code = value;
            },
            end(data) {
              status = payload = JSON.parse(data);
            },
          });
          return { ok: code === 200, json: async () => payload };
        },
        { controlTimeouts: true },
      );
      t.after(() => f.close());
      await identity.ready;
      await f.renderLogin();
      if (action !== 'before-code') {
        await f.renderLocalIdentity(status, { active: true });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(starts, 1);
        assert.equal(status.challenge.state, 'waiting');
        if (action !== 'waiting') {
          await f.renderLocalIdentity(status, { active: true });
          for (let attempt = 0; attempt < 3; attempt++) {
            now += 2000;
            const poll = [...f.timeouts].find(([, value]) => value.ms === 2000);
            assert.ok(poll);
            f.fireTimeout(poll[0]);
            await new Promise((resolve) => setImmediate(resolve));
          }
          assert.equal(status.challenge.state, 'unavailable');
        }
      }
      assert.equal(identity.credentials(), null);
      assert.equal(typeof timer, 'function');
      if (['skip', 'switch', 'before-code'].includes(action)) {
        const pending = timer;
        const modal = await f.renderLogin();
        const button = all(modal).find(
          (n) =>
            n.type === 'button' &&
            text(n) === (action === 'switch' ? '其他登录方式' : '暂不登录'),
        );
        assert.ok(button);
        button.props.onClick();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(timer, undefined);
        offline = false;
        now += 10000;
        await pending();
        assert.equal(identity.status().state, 'signed_out');
        assert.equal(identity.proofCredentials(), null);
        return;
      }
      offline = false;
      now += 5000;
      await timer();
      assert.equal(identity.credentials()?.empNo, '00123');
      assert.equal(identity.status().challenge, undefined);
    },
  );
}

test('minimal login modal auto-starts company QR, toggles mutually exclusively, and cleans up in-flight auth and polling', async () => {
  const requests = [];
  let uacState = {
    available: true,
    state: 'signed_out',
    ownerBound: true,
    csrf: 'uac-csrf',
  };
  let shellState = {
    configured: true,
    brokerAvailable: true,
    loggedIn: false,
    platform: 'signed_out',
    csrf: 'shell-csrf',
  };
  const f = await fixture(
    async (url, init = {}) => {
      const target = String(url);
      if (target.includes('/auriga/uac/status')) {
        return { ok: true, json: async () => uacState };
      }
      if (target.includes('/auriga/uac/start')) {
        requests.push({ kind: 'uac_start', body: JSON.parse(init.body) });
        uacState = {
          ...uacState,
          challenge: {
            id: '11111111-2222-4333-8444-555555555555',
            state: 'waiting',
            expiresAt: new Date(Date.now() + 60000).toISOString(),
            qr: { size: 21, path: 'M0 0h1v1h-1z' },
            correlationId: '22222222-2222-4333-8444-555555555555',
          },
        };
        return { ok: true, json: async () => uacState };
      }
      if (target.includes('/auriga/uac/cancel')) {
        requests.push({ kind: 'uac_cancel', body: JSON.parse(init.body) });
        uacState = { ...uacState, challenge: undefined };
        return { ok: true, json: async () => uacState };
      }
      if (target.includes('/auriga/uac/poll')) {
        return { ok: true, json: async () => uacState };
      }
      if (target.includes('/auriga/shell/command')) {
        const body = JSON.parse(init.body);
        requests.push({ kind: 'shell_command', body });
        if (body.action === 'inline_login') {
          shellState = {
            ...shellState,
            platform: 'authenticating',
            inlineLogin: {
              providerId: 'team-1',
              providers: [{ id: 'team-1', displayName: { zh: '团队账号' } }],
              step: {
                type: 'form',
                formId: 'password',
                fields: [{ name: 'username', kind: 'text' }],
              },
            },
          };
        } else if (body.action === 'cancel_login') {
          shellState = {
            ...shellState,
            platform: 'signed_out',
            inlineLogin: undefined,
          };
        }
        return { ok: true, json: async () => shellState };
      }
      return { ok: true, json: async () => shellState };
    },
    { controlTimeouts: true },
  );
  try {
    // 1. Opening the modal auto-starts company QR with a compact footer.
    let modal = await f.renderLogin();
    assert.equal(modal.type.name, 'Modal');
    assert.equal(modal.props.title, '登录 Auriga DSH');
    assert.ok(
      !all(modal).some(
        (n) =>
          n.props?.role === 'tablist' ||
          n.type?.name === 'SegmentedTabs' ||
          n.props?.className === 'auriga-login-intro',
      ),
    );
    assert.ok(all(modal).some((n) => n.type?.name === 'LocalIdentityCard'));
    assert.ok(!all(modal).some((n) => n.type?.name === 'PlatformCard'));
    const otherBtn = all(modal).find(
      (n) =>
        typeof n.props?.className === 'string' &&
        n.props.className.includes('auriga-login-link') &&
        !n.props.className.includes('auriga-login-skip'),
    );
    assert.equal(text(otherBtn), '其他登录方式');
    const skipBtn = all(modal).find(
      (n) =>
        typeof n.props?.className === 'string' &&
        n.props.className.includes('auriga-login-skip'),
    );
    assert.equal(text(skipBtn), '暂不登录');
    assert.match(f.styleText(), /\.auriga-login-ttl\{/);
    assert.match(f.styleText(), /width:min\(368px/);

    const localCardNode = all(modal).find(
      (n) => n.type?.name === 'LocalIdentityCard',
    );
    let localTree = await f.renderLocalIdentity(uacState, { active: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      requests.find((r) => r.kind === 'uac_start')?.body,
      { automatic: true },
      'opening the modal must request a passive challenge',
    );
    localTree = await f.renderLocalIdentity(uacState, { active: true });
    assert.ok(
      all(localTree).some((n) => n.type === 'svg' && n.props?.width === 160),
    );
    assert.ok(
      all(localTree).some((n) => n.props?.className === 'auriga-login-ttl'),
    );
    assert.match(text(localTree), /公司扫码登录/);
    assert.doesNotMatch(text(localTree), /剩余有效期|取消|请扫码登录/);
    assert.doesNotMatch(
      text(localTree),
      /本机已绑定工号|不要转发二维码|关联编号|凭据库|被占用/,
    );
    assert.ok(
      [...f.timeouts.values()].some((timer) => timer.ms === 2000),
      'active QR state schedules 2000ms polling',
    );
    assert.ok(
      localCardNode.props.modal === true,
      'LocalIdentityCard is rendered in modal mode',
    );

    // Expired QR stays in the same frame with an in-place refresh control.
    const expiredTree = await f.renderLocalIdentity(
      {
        ...uacState,
        challenge: {
          ...uacState.challenge,
          state: 'expired',
        },
      },
      { active: true },
    );
    assert.match(text(expiredTree), /点击刷新/);
    assert.ok(
      all(expiredTree).some(
        (n) => n.props?.className === 'auriga-login-uac-refresh',
      ),
    );

    // Verifying without QR keeps the stable frame and caption.
    const verifyingTree = await f.renderLocalIdentity(
      {
        ...uacState,
        challenge: {
          ...uacState.challenge,
          state: 'verifying',
          qr: undefined,
        },
      },
      { active: true },
    );
    assert.match(text(verifyingTree), /正在校验登录/);
    assert.match(text(verifyingTree), /公司扫码登录/);
    assert.doesNotMatch(text(verifyingTree), /取消/);
    assert.ok(
      !all(verifyingTree).some(
        (n) => n.props?.className === 'auriga-login-uac-icon',
      ),
    );

    // 2. Switch to team account mode: unmounts UAC polling, cancels pending UAC challenge, and renders PlatformCard exclusively
    f.clearLocalIdentity();
    assert.equal(
      [...f.timeouts.values()].filter((timer) => timer.ms === 2000).length,
      0,
      'unmounting UAC clears QR polling timeout',
    );
    modal = await f.renderLogin();
    all(modal)
      .find(
        (n) =>
          typeof n.props?.className === 'string' &&
          n.props.className.includes('auriga-login-link') &&
          !n.props.className.includes('auriga-login-skip'),
      )
      .props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      requests.some(
        (r) =>
          r.kind === 'uac_cancel' &&
          r.body.id === '11111111-2222-4333-8444-555555555555',
      ),
      'switching to team mode cancels pending UAC QR challenge',
    );
    modal = await f.renderLogin();
    assert.ok(!all(modal).some((n) => n.type?.name === 'LocalIdentityCard'));
    assert.ok(all(modal).some((n) => n.type?.name === 'PlatformCard'));
    assert.equal(
      text(
        all(modal).find(
          (n) =>
            typeof n.props?.className === 'string' &&
            n.props.className.includes('auriga-login-link') &&
            !n.props.className.includes('auriga-login-skip'),
        ),
      ),
      '使用公司扫码登录',
    );
    assert.ok(
      requests.some(
        (r) => r.kind === 'shell_command' && r.body.action === 'inline_login',
      ),
    );

    // 3. Switch back to company QR mode: cancels in-flight platform login and restores UAC mode
    all(modal)
      .find(
        (n) =>
          typeof n.props?.className === 'string' &&
          n.props.className.includes('auriga-login-link') &&
          !n.props.className.includes('auriga-login-skip'),
      )
      .props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      requests.some(
        (r) => r.kind === 'shell_command' && r.body.action === 'cancel_login',
      ),
      'switching back to UAC cancels in-flight platform authentication',
    );
    modal = await f.renderLogin();
    assert.ok(all(modal).some((n) => n.type?.name === 'LocalIdentityCard'));
    assert.ok(!all(modal).some((n) => n.type?.name === 'PlatformCard'));

    // 4. Skip closes the modal
    all(modal)
      .find(
        (n) =>
          typeof n.props?.className === 'string' &&
          n.props.className.includes('auriga-login-skip'),
      )
      .props.onClick();
    assert.equal(await f.renderLogin(), null);
  } finally {
    f.close();
  }
});

for (const terminal of [
  'connected',
  'loginError',
  'reauth_required',
  'revoked',
  'broker unavailable',
  'stale status',
  'unreachable',
  'timeout',
])
  test(
    'local QR follows the platform exchange at 800 ms until ' + terminal,
    async () => {
      let uac = {
        available: true,
        state: 'signed_out',
        csrf: 'uac-csrf',
        challenge: { id: 'qr', state: 'waiting' },
      };
      let shell = {
        configured: true,
        brokerAvailable: true,
        loggedIn: false,
        platform: 'signed_out',
        csrf: 'shell-csrf',
      };
      const commands = [],
        handoffReports = [];
      let shellReads = 0;
      const f = await fixture(
        async (url, init = {}) => {
          const handoff = String(url).split('/auriga/settings/handoff/')[1];
          if (handoff) {
            assert.equal(init.method, 'POST');
            assert.equal(init.headers['x-auriga-settings'], '1');
            assert.deepEqual(JSON.parse(init.body), {});
            handoffReports.push(handoff);
            return { ok: true };
          }
          if (String(url).endsWith('/auriga/uac/poll')) {
            uac = {
              ...uac,
              state: 'authenticated',
              authMethod: 'qr',
              empNo: 'A1001',
              loginAt: new Date().toISOString(),
              challenge: undefined,
            };
            return { ok: true, json: async () => uac };
          }
          if (String(url).endsWith('/auriga/uac/status'))
            return { ok: true, json: async () => uac };
          if (String(url).endsWith('/auriga/shell/status')) {
            shellReads++;
            return { ok: true, json: async () => shell };
          }
          if (init.body) commands.push(JSON.parse(init.body));
          return { ok: false, status: 404 };
        },
        { controlTimeouts: true, visible: true, locale: 'en' },
      );
      const timer = (ms) =>
        [...f.timeouts].find(([, value]) => value.ms === ms)?.[0];
      const fire = async (ms) => {
        f.fireTimeout(timer(ms));
        await new Promise((resolve) => setImmediate(resolve));
      };
      const cloudStatus = async () => {
        const status = all(await f.renderHomepage()).find(
          (node) => node.type?.name === 'OverviewPage',
        );
        return status.props.items.find((item) => item.id === 'cloud').detail;
      };
      try {
        await f.renderMain();
        assert.ok(timer(4000));
        await f.renderLocalIdentity(uac, { active: true });
        await fire(2000); // Use the QR card's real poll response and shared setUac.
        assert.equal(await f.renderLogin(), null);
        assert.equal(uac.state, 'authenticated');
        const linking = await cloudStatus();
        assert.match(linking, /Connecting to the platform automatically/);
        assert.deepEqual(commands, []);
        const before = shellReads;
        await fire(800);
        assert.equal(shellReads, before + 1);
        assert.ok(timer(800));
        if (terminal === 'timeout') {
          shell = { ...shell, platform: 'authenticating', localUacProof: true };
          await fire(800);
          await fire(12000);
          await fire(4000);
        } else {
          shell = {
            ...shell,
            ...(terminal === 'connected'
              ? { loggedIn: true, connected: true, platform: 'authenticated' }
              : terminal === 'loginError'
                ? { loginError: { code: 'iam.uac_proof_rejected' } }
                : terminal === 'broker unavailable'
                  ? { brokerAvailable: false, platform: 'authenticating' }
                  : terminal === 'stale status'
                    ? { statusStale: true }
                    : { platform: terminal }),
          };
          await fire(800);
        }
        assert.equal(timer(800), undefined);
        assert.equal(timer(12000), undefined);
        assert.ok(timer(4000));
        assert.deepEqual(handoffReports, [
          terminal === 'connected'
            ? 'exchange_completed'
            : terminal === 'timeout'
              ? 'followup_elapsed'
              : terminal === 'stale status'
                ? 'followup_cancelled'
                : 'exchange_failed',
        ]);
        const final = await cloudStatus();
        assert.doesNotMatch(final, /Connecting to the platform automatically/);
        if (terminal === 'connected') assert.equal(final, 'Connected');
        if (terminal === 'loginError')
          assert.match(final, /could not be verified/);
        if (
          ['broker unavailable', 'stale status', 'unreachable'].includes(
            terminal,
          )
        ) {
          assert.match(final, /temporarily unavailable|status unknown/i);
          assert.deepEqual(commands, []);
        }
      } finally {
        f.close();
      }
    },
  );

function navigationItems(main) {
  const layout = main.type(main.props);
  const bar = all(layout).find((n) => n.type?.name === 'AurigaActivityBar');
  return all(bar.type(bar.props)).filter((n) => n.props?.item?.route);
}

test('hosted navigation hides desktop mail and Team without losing messaging settings', async (t) => {
  const host = 'ffffa7ab-1234-7000-8123-111111111111';
  for (const [url, entry, paused] of [
    [`https://portal.example/i/${host}/`, 'portal', false],
    [`https://${host}.example/`, 'admin', false],
    [`https://portal.example/i/${host}/`, 'portal', true],
  ]) {
    const calls = [];
    const f = await fixture(
      async (request) => {
        const path = new URL(request).pathname;
        calls.push(path);
        const data = path.endsWith('/auriga/bootstrap')
          ? {
              mode: 'connect',
              protocol: 1,
              pluginVersion: '1.0.0',
              status: 'unconfigured',
              cloudEntry: entry,
              cloudMessagingPaused: paused,
              localPanel: {
                source: 'package',
                entry: 'auriga/local-panel.js',
                version: '1.0.0',
                integrity: 'sha384-abc',
              },
            }
          : path.endsWith('/auriga/shell/status')
            ? {
                loggedIn: false,
                cloudWorker: true,
                network: { connected: true, messagingState: 'ready' },
              }
            : { entry };
        return { ok: true, json: async () => data };
      },
      { url },
    );
    t.after(() => f.close());
    await f.renderMain();
    await f.loadFixturePanel();
    const main = await f.renderMain();
    const items = navigationItems(main);
    assert.deepEqual(
      items.map((n) => n.props.item.id),
      ['overview', 'market', 'mine', 'appearance', 'settings'],
    );
    assert.ok(
      !all(main).some((n) => /^auriga-panel-(inbox|team)$/.test(n.props?.id)),
    );
    const page = await f.renderHomepage();
    assert.ok(page.props.items.some((item) => item.id === 'network'));
    assert.ok(!page.props.items.some((item) => item.id === 'team'));
    const carousel = await f.renderCarousel(page);
    assert.ok(!all(carousel).some((node) => node.props?.key === 'team'));
    assert.ok(all(carousel).some((node) => node.props?.key === 'market'));
    let focus;
    items
      .find((n) => n.props.item.id === 'mine')
      .props.onKeyNav({
        key: 'ArrowDown',
        preventDefault() {},
        currentTarget: {
          closest: () => ({
            querySelector: (target) => ({
              focus: () => {
                focus = target;
              },
            }),
          }),
        },
      });
    assert.equal(focus, '#auriga-tab-appearance');
    assert.equal((await f.renderMain()).props.tab, 'appearance');
    for (const stale of ['team', 'inbox']) {
      main.props.onTabChange(stale);
      const fallback = await f.renderMain();
      assert.equal(fallback.props.tab, 'settings');
      assert.ok(all(fallback).some((node) => node.type?.name === 'Settings'));
    }
    main.props.onTabChange('market');
    const resources = await f.renderMain();
    assert.match(text(resources), /此工作区暂时无法访问平台资源/);
    assert.doesNotMatch(text(resources), /填写平台地址|前往设置/);
    assert.ok(!calls.some((path) => path.includes('/shell/mail/')));
  }
});

function assertCatalogHintPanel(tree, expected) {
  const panels = all(tree).filter((node) => node.props?.role === 'tabpanel');
  const visible = panels.filter((panel) => !panel.props.hidden);
  assert.equal(visible.length, 1);
  assert.equal(tree.props.tab, expected);
  const panel = visible[0];
  assert.equal(panel.props.id, 'auriga-panel-' + expected);
  assert.equal(panel.props['aria-labelledby'], 'auriga-tab-' + expected);
  const hints = /从原入口重新进入|需要重新登录平台/g;
  assert.deepEqual(text(panel).match(hints), text(tree).match(hints));
  for (const hidden of panels.filter((p) => p.props.hidden))
    assert.doesNotMatch(text(hidden), /从原入口重新进入|需要重新登录平台/);
  return text(tree);
}

for (const entry of ['portal', 'admin', 'desktop']) {
  test(`catalog sign-in event shows a single actionable hint on ${entry}`, async (t) => {
    const host = 'ffffa7ab-1234-7000-8123-111111111111';
    const hosted = entry !== 'desktop';
    let signedIn = !hosted;
    const url =
      entry === 'portal'
        ? `https://portal.example/i/${host}/`
        : hosted
          ? `https://${host}.example/`
          : undefined;
    const f = await fixture(
      async (request) => {
        const path = new URL(request).pathname;
        const data = path.endsWith('/auriga/bootstrap')
          ? {
              mode: 'connect',
              protocol: 1,
              pluginVersion: '1.0.0',
              status: 'unconfigured',
              cloudEntry: hosted ? entry : undefined,
              portalCatalog: hosted
                ? { ownerId: host, generation: 'a'.repeat(64) }
                : undefined,
              localPanel: {
                source: 'package',
                entry: 'auriga/local-panel.js',
                version: '1.0.0',
                integrity: 'sha384-abc',
              },
            }
          : path.endsWith('/auriga/shell/status')
            ? hosted
              ? { loggedIn: false, cloudWorker: true }
              : { loggedIn: signedIn }
            : {};
        return { ok: true, json: async () => data };
      },
      { url, mountCatalog: true },
    );
    t.after(() => f.close());
    await f.renderMain();
    await f.loadFixturePanel();
    const main = await f.renderMain();
    main.props.onTabChange('market');
    const market = await f.renderMain();
    if (hosted)
      assert.doesNotMatch(
        assertCatalogHintPanel(market, 'market'),
        /原入口|需要重新登录平台/,
      );
    signedIn = false;
    f.requestCatalogSignIn();
    const denied = assertCatalogHintPanel(await f.renderMain(), 'market');
    if (!hosted) {
      assert.equal(denied.match(/需要重新登录平台/g)?.length, 1);
      assert.doesNotMatch(denied, /原入口/);
      return;
    }
    main.props.onTabChange('mine');
    for (const page of [
      denied,
      assertCatalogHintPanel(await f.renderMain(), 'mine'),
    ]) {
      assert.equal(page.match(/从原入口重新进入/g)?.length, 1);
      assert.doesNotMatch(page, /需要重新登录平台|填写平台地址/);
    }
  });
}

test('regular desktop navigation and feature carousel still include Team and mail', async (t) => {
  const f = await fixture(async () => ({
    ok: true,
    json: async () => ({ loggedIn: false }),
  }));
  t.after(() => f.close());
  const items = navigationItems(await f.renderMain());
  assert.deepEqual(
    items.map((n) => n.props.item.id),
    ['overview', 'market', 'mine', 'team', 'inbox', 'appearance', 'settings'],
  );
  const page = await f.renderHomepage();
  assert.ok(page.props.items.some((n) => n.id === 'team'));
  const carousel = await f.renderCarousel(page);
  assert.ok(all(carousel).some((node) => node.props?.key === 'team'));
});

const restartButton = (tree, label) =>
  all(tree).find((node) => node.type === 'button' && text(node) === label);
async function cloudRestartFixture(t, scope, response) {
  const host = 'ffffa7ab-1234-7000-8123-111111111111';
  const url =
    scope === 'member'
      ? 'https://portal.example/i/' + host + '/'
      : 'https://' + host + '.example/';
  const token = 'b'.repeat(64);
  const calls = [],
    prompts = [];
  let reloads = 0,
    unavailable = false;
  const source = (
    await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
  ).replaceAll('window.location.reload()', 'reloadTestPage()');
  const boot = {
    mode: 'connect',
    protocol: 1,
    pluginVersion: '1.0.0',
    status: 'unconfigured',
    cloudEntry: scope === 'member' ? 'portal' : 'admin',
    portalCatalog: { ownerId: host, generation: 'a'.repeat(64) },
    localPanel: {
      source: 'package',
      entry: 'auriga/local-panel.js',
      version: '1.0.0',
      integrity: 'sha384-abc',
    },
  };
  const f = await fixture(
    async (request, init) => {
      const link = String(request);
      if (link === url + '_auriga/restart') {
        calls.push(init);
        if (init.method === 'POST') {
          unavailable = scope === 'member';
          return response();
        }
        return { status: 200, json: async () => ({ scope, token }) };
      }
      if (link === url + 'auriga/bootstrap' && unavailable) {
        unavailable = false;
        return { status: 503 };
      }
      const data =
        link === url + 'auriga/bootstrap'
          ? boot
          : link === url + 'auriga/cloud/profile'
            ? { entry: scope === 'maintenance' ? 'admin' : 'portal' }
            : {};
      return { ok: true, status: 200, json: async () => data };
    },
    {
      url,
      source,
      mountCatalog: true,
      pluginManager: {
        listBundles: async () => ({ ok: true, value: [] }),
        removeBundle: async () => ({
          ok: true,
          value: { application: 'restart-required' },
        }),
      },
      runtime: { reloadTestPage: () => reloads++ },
    },
  );
  t.after(() => f.close());
  f.document.defaultView.confirm = (question) => {
    prompts.push(question);
    return true;
  };
  await f.renderMain();
  await f.loadFixturePanel();
  const page = await f.renderHomepage();
  const button = restartButton(page.type(page.props), '重启我的 DSH');
  const banner = async () =>
    (await f.renderMain()).props.banners.find(
      (node) => node.props.key === 'cloud-restart',
    );
  return { f, button, banner, prompts, calls, token, reloads: () => reloads };
}
for (const scope of ['member', 'personal'])
  test(
    'confirms one scoped cloud restart and waits for the native proxy: ' +
      scope,
    async (t) => {
      const run = await cloudRestartFixture(t, scope, () => ({
        status: 200,
        json: async () => ({ restarted: true }),
      }));
      assert.deepEqual(run.calls, []);
      await Promise.all([
        run.button.props.onClick(),
        run.button.props.onClick(),
      ]);
      assert.equal(run.prompts.length, 1);
      assert.match(
        run.prompts[0],
        scope === 'member'
          ? /其他成员不受影响.*任务会中断/
          : /独享.*任务会中断/,
      );
      assert.deepEqual(
        run.calls.map((call) => call.method),
        ['GET', 'POST'],
      );
      for (const init of run.calls) {
        assert.equal(init.credentials, 'same-origin');
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
      }
      assert.deepEqual(JSON.parse(run.calls[1].body), {
        scope,
        token: run.token,
      });
      assert.equal(run.reloads(), 1);
    },
  );
test('native uninstall needing restart keeps a choice after its catalog row disappears', async (t) => {
  const { f, banner, calls } = await cloudRestartFixture(t, 'member');
  const context = f.catalogContext();
  await context.nativePluginManager.removeBundle('@example/plugin');
  context.onCloudPluginsPending([]);
  assert.ok(restartButton(await banner(), '立即重启'));
  restartButton(await banner(), '稍后重启').props.onClick();
  assert.equal(await banner(), undefined);
  assert.deepEqual(calls, []);
});
test('market restart can be deferred, cancelled and never replays a lost write', async (t) => {
  const { f, banner, calls, reloads } = await cloudRestartFixture(
    t,
    'member',
    () => {
      throw new Error('lost response');
    },
  );
  const context = f.catalogContext();
  context.onCloudPluginsPending(['one']);
  restartButton(await banner(), '稍后重启').props.onClick();
  context.onCloudPluginsPending(['one']);
  assert.equal(await banner(), undefined);
  assert.deepEqual(calls, []);
  context.onCloudPluginsPending(['one', 'two']);
  f.document.defaultView.confirm = () => false;
  await restartButton(await banner(), '立即重启').props.onClick();
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET'],
  );
  f.document.defaultView.confirm = () => true;
  await restartButton(await banner(), '立即重启').props.onClick();
  assert.match(text(await banner()), /未能确认重启结果/);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'GET', 'POST'],
  );
  assert.equal(reloads(), 0);
});
test('maintenance does not show self restart, a server-provided instance scope cannot be submitted', async (t) => {
  const maint = await cloudRestartFixture(t, 'maintenance');
  assert.equal(maint.button, undefined);
  maint.f.catalogContext().onCloudPluginsPending(['pending']);
  assert.equal(await maint.banner(), undefined);
  const wrong = await cloudRestartFixture(t, 'instance');
  await wrong.button.props.onClick();
  assert.equal(wrong.prompts.length, 0);
  assert.deepEqual(
    wrong.calls.map((call) => call.method),
    ['GET'],
  );
  assert.match(text(await wrong.banner()), /暂时无法重启/);
});

test('only the cloud maintenance home reads sharing and links to an explicit admin confirmation', async () => {
  const base = 'http://127.0.0.1:16080/i/ffffa7ab-1234-7000-8123-111111111111/';
  const account = {
    adminOrigin: 'http://127.0.0.1:16084',
    instanceId: '019c8000-0000-7000-8000-000000000071',
    accessVersion: 'a'.repeat(64),
    assigned: false,
    enabled: false,
    capable: true,
    messagingPaused: false,
    uncertain: false,
    memberCount: 0,
  };
  let state = account;
  const calls = [];
  const f = await fixture(
    async (url, init = {}) => {
      if (String(url).endsWith('/_auriga/sharing')) {
        calls.push([
          String(url),
          init.method ?? 'GET',
          init.credentials,
          init.redirect,
          init.cache,
        ]);
        return { ok: true, json: async () => state };
      }
      return { ok: true, json: async () => ({}) };
    },
    { url: base },
  );
  try {
    assert.equal(await f.renderSharing(undefined), undefined);
    assert.equal(await f.renderSharing('portal'), undefined);
    const member = await f.renderHomepage({
      active: true,
      cloudEntry: 'portal',
      cloudMessagingPaused: true,
    });
    assert.equal(
      member.props.items.find((item) => item.id === 'network').detail,
      '已暂停',
    );
    assert.deepEqual(calls, []);
    const actions = (tree) =>
      all(tree).filter(
        (node) => node.type === 'a' && node.props['data-action'],
      );
    for (const [fields, expected, message] of [
      [{ enabled: true, allUsers: true }, ['disable'], /所有用户/],
      [{ assigned: true }, [], /先撤销个人授权/],
      [{}, ['enable'], /未开启/],
      [
        { enabled: true, messagingPaused: true, memberCount: 2 },
        ['disable'],
        /授权人数 2.*消息网络已暂停/,
      ],
      [{ messagingPaused: true }, ['resume', 'enable'], /消息网络已暂停/],
      [{ capable: false }, [], /不支持多用户/],
      [{ uncertain: true }, ['enable'], /暂停状态待确认/],
      [{ adminOrigin: 'https://example.com/extra' }, [], /无法读取多用户设置/],
      [{ enabled: true, assigned: true }, [], /无法读取多用户设置/],
    ]) {
      state = { ...account, ...fields };
      const tree = await f.renderSharing('admin');
      assert.match(text(tree), message);
      const status = (
        await f.renderHomepage({ active: true, cloudEntry: 'admin' })
      ).props.items;
      if (fields.uncertain || fields.messagingPaused)
        assert.equal(
          status.find((item) => item.id === 'network').detail,
          fields.uncertain ? '待确认' : '已暂停',
        );
      const links = actions(tree);
      assert.deepEqual(
        links.map((node) => node.props['data-action']),
        expected,
      );
      for (const { props } of links) {
        const dest = new URL(props.href);
        assert.equal(dest.origin, account.adminOrigin);
        assert.equal(dest.pathname, '/runtime/agents');
        assert.equal(dest.searchParams.get('instanceId'), account.instanceId);
        assert.equal(dest.searchParams.get('sharing'), props['data-action']);
        assert.equal(
          dest.searchParams.get('accessVersion'),
          account.accessVersion,
        );
        assert.equal(props.rel, 'noopener noreferrer');
      }
      assert.deepEqual(calls.splice(0), [
        [base + '_auriga/sharing', 'GET', 'same-origin', 'error', 'no-store'],
      ]);
    }
  } finally {
    f.close();
  }
});

test('home status distinguishes automatic recovery, local admission, and resident reconnect', async () => {
  const calls = [];
  const f = await fixture(async (url, init = {}) => {
    if (init.body) calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({}) };
  });
  try {
    for (const [snapshot, detail] of [
      [{ platform: 'signed_out' }, /等待连接云平台/],
      [
        { platform: 'unreachable', loginError: { code: 'common.unavailable' } },
        /暂不可达/,
      ],
      [
        { platform: 'unreachable', loggedIn: true, recovering: true },
        /恢复已有连接/,
      ],
      [{ platform: 'authenticating', localUacProof: true }, /正在连接/],
      [
        {
          platform: 'unreachable',
          localUacProof: true,
          loginError: { code: 'common.unavailable' },
        },
        /自动重试身份验证/,
      ],
      [
        {
          platform: 'unreachable',
          localUacProof: true,
          reason: 'rate_limited',
          loginError: { code: 'common.rate_limited' },
        },
        /过于频繁.*自动重试/,
      ],
      [{ platform: 'revoked', reason: 'member_disabled' }, /请联系团队管理员/],
    ]) {
      const tree = await f.renderHomepage({
        shell: { csrf: 'csrf', loggedIn: false, ...snapshot },
        uac: { available: true, state: 'authenticated' },
      });
      const status = all(tree).find(
        (node) => node.type?.name === 'OverviewPage',
      );
      assert.match(
        status.props.items.find((item) => item.id === 'cloud').detail,
        detail,
      );
    }
    assert.deepEqual(calls, []);
  } finally {
    f.close();
  }
});

test('mail access uses a single switch and allows revocation even if the settings response is lost', async (t) => {
  let enabled = false;
  const f = await fixture(async (url, init = {}) => {
    const path = new URL(url).pathname;
    const ok = (value) => ({ ok: true, json: async () => value });
    if (path === '/auriga/shell/status')
      return ok({
        loggedIn: true,
        configured: true,
        connected: true,
        platform: 'authenticated',
        csrf: 'csrf',
        account: {
          catalogGeneration: 'd'.repeat(64),
          displayName: '张三',
          subject: 'me',
        },
      });
    if (path.endsWith('/list')) return ok({ items: [] });
    if (path.endsWith('/settings'))
      return enabled
        ? { ok: false, json: async () => ({ code: 'common.unavailable' }) }
        : ok({ enabled });
    if (path.endsWith('/authorize')) {
      const { input } = JSON.parse(init.body);
      assert.deepEqual(input, { enabled: !enabled });
      enabled = input.enabled;
    }
    return ok({});
  });
  t.after(() => f.close());
  all(await f.renderMain())
    .find((n) => n.type?.name === 'AurigaLayout')
    .props.onTabChange('inbox');
  const click = (tree, label) =>
    all(tree)
      .find((n) => n.type?.name === 'Action' && text(n) === label)
      .props.onClick();
  click(await f.renderMail(), 'Agent 设置');
  const grants = await f.grants();
  assert.doesNotMatch(text(grants), /自动回复|会话地址/);
  assert.equal(
    all(grants).some((n) => n.type === 'select'),
    false,
  );
  const toggle = all(grants).find((n) => n.props.role === 'switch');
  assert.equal(toggle.props['aria-checked'], false);
  await toggle.props.onClick();
  const lost = await f.grants();
  assert.equal(enabled, true);
  assert.doesNotMatch(text(lost), /未开启/);
  assert.match(text(lost), /无法确认/);
  await click(lost, '关闭邮件助手');
  assert.equal(enabled, false);
  assert.match(text(await f.grants()), /未开启/);
});

test('cloud profile identifies the actual entry even on a shared maintenance process', async () => {
  for (const [entry, displayName] of [
    ['portal', '张三'],
    ['portal', '张三 00127'],
    ['portal', '张三900127'],
    ['admin', '张三'],
  ]) {
    const f = await fixture(
      async (url) => {
        const path = String(url);
        const data = path.endsWith('/auriga/bootstrap')
          ? {
              mode: 'connect',
              protocol: 1,
              pluginVersion: '1.0.0',
              status: 'unconfigured',
              cloudEntry: 'admin',
              localPanel: {
                source: 'package',
                entry: 'auriga/local-panel.js',
                version: '1.0.0',
                integrity: 'sha384-abc',
              },
            }
          : path.endsWith('/auriga/cloud/profile')
            ? {
                entry,
                displayName,
                employeeId: '00127',
                avatarUrl: 'https://example.org/avatar.png',
              }
            : path.endsWith('/auriga/shell/status')
              ? {
                  loggedIn: false,
                  cloudWorker: true,
                  network: { connected: true, messagingState: 'ready' },
                }
              : {};
        return { ok: true, json: async () => data };
      },
      { url: 'http://127.0.0.1:16080/i/ffffa7ab-1234-7000-8123-111111111111/' },
    );
    try {
      await f.renderLauncher();
      const tree = await f.renderLauncher();
      if (entry === 'portal') {
        assert.match(text(tree), /张三.*00127/);
        assert.equal(
          text(
            all(tree).find(
              (n) => n.props?.className === 'auriga-launcher-name',
            ),
          ),
          displayName === '张三900127' ? '张三900127 00127' : '张三 00127',
        );
        assert.ok(
          !all(tree).some((n) => n.props?.className === 'auriga-launcher-sub'),
        );
        const count = displayName === '张三900127' ? 2 : 1;
        assert.equal(text(tree).match(/00127/g).length, count);
        const label = all(tree).find((n) =>
          n.props?.title?.includes('00127'),
        ).props;
        assert.equal(label.title, label['aria-label']);
        assert.equal(label.title.match(/00127/g).length, count);
        assert.equal(
          all(tree).find((n) => n.type === 'img')?.props.src,
          'https://example.org/avatar.png',
        );
      } else {
        assert.match(text(tree), /管理台维护/);
        assert.doesNotMatch(text(tree), /张三/);
      }
      const home = await f.renderHomepage({ active: true });
      assert.equal(
        home.props.items.find((i) => i.id === 'network').detail,
        '就绪',
      );
      for (const [cloudIssue, expected] of [
        ['ledger_missing', '缺少原账本'],
        ['ledger_locked', '账本被占用'],
        ['controls', '信任控制信息不可用'],
        ['keys', '密钥集不可用'],
        ['announcement', '密钥公告不可用'],
        ['denied', '授权失败'],
        ['transport', '连接失败'],
        ['unexpected secret', '未就绪'],
      ]) {
        const unavailable = await f.renderHomepage({
          active: true,
          shell: {
            cloudWorker: true,
            network: { connected: false, cloudIssue },
          },
        });
        assert.equal(
          unavailable.props.items.find((i) => i.id === 'network').detail,
          expected,
        );
      }
      assert.equal(
        home.props.items.find((i) => i.id === 'cloud').detail,
        entry === 'admin' ? '已连接' : '使用门户身份',
      );
    } finally {
      f.close();
    }
  }
});

test('cloud worker remote actions require a fresh connected scope, never a desktop account', async (t) => {
  const generation = 'a'.repeat(64);
  const url = 'http://127.0.0.1:16080/i/ffffa7ab-1234-7000-8123-111111111111/';
  for (const [allowed, overrides] of [
    [true, {}],
    [false, { statusStale: true }],
    [false, { cloudGeneration: null }],
    [false, { network: { connected: false } }],
    [false, { csrf: '' }],
  ]) {
    const calls = [];
    const f = await fixture(
      async (path, init) => {
        if (String(path).endsWith('/status'))
          return {
            ok: true,
            json: async () => ({
              loggedIn: false,
              cloudWorker: true,
              cloudGeneration: generation,
              csrf: 'worker-csrf',
              network: { connected: true, messagingState: 'ready' },
              ...overrides,
            }),
          };
        assert.equal(String(path), url + 'auriga/shell/messaging/remote');
        assert.equal(init.headers['X-Auriga-CSRF'], 'worker-csrf');
        const input = JSON.parse(init.body);
        calls.push(input);
        return {
          ok: true,
          json: async () => ({ tasks: [remoteTask(1, 'running')] }),
        };
      },
      { url, visible: true, controlTimeouts: true },
    );
    t.after(f.close);
    const tree = await f.renderRemote();
    if (!allowed) {
      assert.equal(tree, null);
      assert.equal(calls.length, 0);
      continue;
    }
    assert.match(text(tree), /远程子 Agent 1/);
    all(tree)
      .find((n) => n.props?.className === 'auriga-remote-trigger')
      .props.onClick();
    await all(await f.renderRemote())
      .find((n) => n.type?.name === 'Action' && text(n) === '请求中止')
      .props.onClick();
    assert.equal(calls[0].action, 'list');
    assert.equal(calls.at(-1).action, 'cancel');
  }
});
