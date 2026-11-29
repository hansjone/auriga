import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsView } from '../../src/settings/view.js';
import { SETTINGS_CATEGORY_KEY } from '../../src/settings/ui.js';

function text(tree) {
  if (typeof tree === 'string') return tree;
  return (tree?.children ?? []).map(text).join(' ');
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...(tree.children ?? []).flatMap(nodes)];
}

test('a saved private skills category falls back to account without mounting any skill UI', (t) => {
  const memory = new Map([[SETTINGS_CATEGORY_KEY, 'skills']]);
  const originalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    'sessionStorage',
  );
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => (memory.has(key) ? memory.get(key) : null),
      setItem: (key, value) => memory.set(key, String(value)),
      removeItem: (key) => memory.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage)
      Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
    else delete globalThis.sessionStorage;
  });
  let cursor = 0;
  const values = [];
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => {
      const flat = children.flat(Infinity);
      if (typeof type === 'function') {
        const merged = { ...(props ?? {}) };
        if (flat.length === 1) merged.children = flat[0];
        else if (flat.length > 1) merged.children = flat;
        return type(merged);
      }
      return { type, props: props ?? {}, children: flat };
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in values))
        values[i] = typeof initial === 'function' ? initial() : initial;
      return [values[i], () => {}];
    },
    useEffect() {},
    useReducer() {
      return [0, () => {}];
    },
    useRef(initial) {
      return { current: initial };
    },
  };
  const Settings = createSettingsView(React, {
    localURL: (path) => 'http://localhost/' + path,
    fetcher: async () => {
      throw new Error('settings UI must not call private skills endpoints');
    },
  });
  const tree = Settings({ locale: 'zh' });
  const body = text(tree);
  assert.doesNotMatch(body, /私有技能|Private skills|SKILL\.md|新建／导入/);
  assert.equal(
    nodes(tree).some(
      (node) => node.props?.['data-settings-panel'] === 'skills',
    ),
    false,
  );
  const active = nodes(tree).find(
    (node) => node.props?.['aria-current'] === 'page',
  );
  assert.equal(text(active).trim(), '账户');
  const account = nodes(tree).find(
    (node) => node.props?.['data-settings-panel'] === 'account',
  );
  assert.ok(account && !account.props.hidden);
});
