import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate } from 'node:timers';
import { JSDOM } from 'jsdom';

async function fixture({ enabled, standalone = false, skin } = {}) {
  const dom = new JSDOM('<!doctype html>', { url: 'http://127.0.0.1:12345/' });
  if (enabled !== undefined)
    dom.window.localStorage.setItem('auriga.theme.enabled', String(enabled));
  if (skin) dom.window.localStorage.setItem('dsh-dream-skin:skin', skin);
  let active = 0;
  let module;
  let values = [];
  let effects = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(Infinity),
    }),
    useState(initial) {
      const i = cursor++;
      if (!(i in values))
        values[i] = typeof initial === 'function' ? initial() : initial;
      return [
        values[i],
        (v) => {
          values[i] = typeof v === 'function' ? v(values[i]) : v;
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
  const source = await readFile(
    new URL('../../src/client.js', import.meta.url),
    'utf8',
  );
  vm.runInNewContext(source, {
    window: dom.window,
    document: dom.window.document,
    URL,
    AbortController,
    customElements: dom.window.customElements,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  const plugin = module.factory((name) => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives')
      return { Modal: function Modal() {} };
    if (name === 'auriga-dsh/appearance')
      return {
        __aurigaAppearanceInject: ['slots', 'locale', 'theme'],
        install() {
          active++;
        },
      };
    if (standalone && name === 'dsh-dream-skin') return {};
    throw new Error(name);
  });
  const slots = new Map();
  const slotOptions = new Map();
  let dictionaries;
  const ctx = {
    locale: {
      register: (_ns, d) => {
        dictionaries = d;
      },
      bind: () => (k) => dictionaries.zh[k] ?? k,
      getLocale: () => ({ active: 'zh' }),
    },
    theme: { getTheme: () => ({ active: { colorScheme: 'dark' } }) },
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, component) => {
        slots.set(options.name, component);
        slotOptions.set(options.name, options);
        return () => {
          if (slots.get(options.name) === component) {
            slots.delete(options.name);
            slotOptions.delete(options.name);
          }
        };
      },
    },
    on: () => () => {},
    inject(dependencies, apply) {
      if (!dependencies.includes('theme')) return;
      apply();
      return { dispose: () => active-- };
    },
    effect: (fn) => fn(),
    get: () => undefined,
  };
  const dispose = plugin.apply(ctx);
  for (const effect of effects) effect();
  await new Promise((resolve) => setImmediate(resolve));
  return {
    slots,
    slotOptions,
    dictionaries,
    active: () => active,
    preference: (key) => dom.window.localStorage.getItem(key),
    theme() {
      const props = { renderSlot: (name) => name };
      cursor = 0;
      const first = slots.get('main')(props);
      first.props.onTabChange('appearance');
      cursor = 0;
      const tree = slots.get('main')(props);
      const panel = tree.children.find(
        (child) => child?.props?.id === 'auriga-panel-appearance',
      );
      const page = panel.children.find(
        (child) => typeof child?.type === 'function',
      );
      return page.type(page.props);
    },
    close: () => {
      for (const v of values) v?.cleanup?.();
      dispose?.();
      dom.window.close();
    },
  };
}

test('Auriga registers Theme as a first-level Activity Bar route', async () => {
  const f = await fixture();
  try {
    assert.equal(f.dictionaries.zh.tab_appearance, '主题');
    assert.equal(f.dictionaries.en.tab_appearance, 'Theme');
    const main = f.slotOptions.get('main');
    assert.ok(main?.children?.['auriga.appearance.body']);
    assert.equal(main.children['auriga.appearance.body'].kind, 'single');
  } finally {
    f.close();
  }
});

test('first launch enables the integrated theme without saving a switch preference', async () => {
  const f = await fixture();
  try {
    assert.equal(f.active(), 1);
    const page = f.theme();
    assert.equal(page.children[0].children[1].props['aria-checked'], 'true');
    assert.ok(page.children.includes('auriga.appearance.body'));
    assert.equal(f.preference('auriga.theme.enabled'), null);
  } finally {
    f.close();
  }
});

test('the theme switch unloads and restores only the Auriga appearance scope', async () => {
  const f = await fixture({ enabled: false, skin: 'ember' });
  const toggle = () => f.theme().children[0].children[1];
  try {
    assert.equal(f.active(), 0);
    assert.equal(toggle().props['aria-checked'], 'false');
    assert.ok(!f.theme().children.includes('auriga.appearance.body'));
    await toggle().props.onClick();
    assert.equal(f.active(), 1);
    assert.equal(toggle().props['aria-checked'], 'true');
    assert.equal(f.preference('auriga.theme.enabled'), 'true');
    assert.equal(f.preference('dsh-dream-skin:skin'), 'ember');
    assert.ok(f.theme().children.includes('auriga.appearance.body'));
    await toggle().props.onClick();
    assert.equal(f.active(), 0);
    assert.equal(toggle().props['aria-checked'], 'false');
    assert.equal(f.preference('auriga.theme.enabled'), 'false');
    assert.ok(!f.theme().children.includes('auriga.appearance.body'));
  } finally {
    f.close();
  }
  for (const options of [{ enabled: true }, { standalone: true }]) {
    const restored = await fixture(options);
    try {
      assert.equal(restored.active(), options.enabled === true ? 1 : 0);
      const page = restored.theme();
      if (options.enabled === true)
        assert.ok(page.children.includes('auriga.appearance.body'));
      else assert.ok(!page.children.includes('auriga.appearance.body'));
    } finally {
      restored.close();
    }
  }
});
