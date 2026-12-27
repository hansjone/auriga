import { createSettingsView } from '../../src/settings/view.js';

export function harness(
  fetcher,
  locale = 'zh',
  gotoOverview,
  openLogin,
  options = {},
) {
  const values = [],
    effects = [];
  let cursor = 0,
    navigated;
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
      if (type === React.Fragment)
        return { type, props: props ?? {}, children: flat };
      return { type, props: props ?? {}, children: flat };
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = { current: initial };
      return values[i];
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = initial;
      return [
        values[i],
        (next) => {
          values[i] = typeof next === 'function' ? next(values[i]) : next;
        },
      ];
    },
    useReducer(fn, initial) {
      const [value, set] = React.useState(initial);
      return [value, () => set(fn)];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!values[i] || values[i].deps.some((v, j) => v !== deps[j])) {
        values[i]?.cleanup?.();
        values[i] = { deps };
        effects.push(() => {
          values[i].cleanup = fn();
        });
      }
    },
  };
  const View = createSettingsView(React, {
    localURL: (p) => 'https://example.com/' + p,
    fetcher,
    openLogin,
    ...options,
    navigate: (to) => {
      navigated = to;
    },
  });
  return {
    render({ hosted = false } = {}) {
      cursor = 0;
      const tree = View({
        locale,
        hosted,
        boot: { pluginVersion: '0.1.17' },
        consent: 'consent-capability-marker',
        gotoOverview,
      });
      effects.splice(0).forEach((fn) => fn());
      return tree;
    },
    get navigated() {
      return navigated;
    },
    dispose() {
      values.forEach((v) => v?.cleanup?.());
    },
  };
}
export function nodes(tree) {
  return tree && typeof tree === 'object'
    ? [tree, ...tree.children.flatMap(nodes)]
    : [];
}
export function text(tree) {
  return tree && typeof tree === 'object'
    ? tree.children.map(text).join(' ')
    : String(tree ?? '');
}
