import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate } from 'node:timers';
import { JSDOM } from 'jsdom';

async function fixture() {
  const dom = new JSDOM('<!doctype html>', { url: 'http://127.0.0.1:12345/' });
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
    close: () => {
      for (const v of values) v?.cleanup?.();
      dispose?.();
      dom.window.close();
    },
  };
}

test('Auriga shell registers appearance as a first-level Activity Bar route', async () => {
  const f = await fixture();
  try {
    assert.equal(f.dictionaries.zh.tab_appearance, '外观设置');
    assert.equal(f.dictionaries.en.tab_appearance, 'Appearance');
    const main = f.slotOptions.get('main');
    assert.ok(main?.children?.['auriga.appearance.body']);
    assert.equal(main.children['auriga.appearance.body'].kind, 'single');
  } finally {
    f.close();
  }
});
