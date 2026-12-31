import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const browser = readFileSync(
  new URL('../../browser-entry.js', import.meta.url),
  'utf8',
);
const prefix = 'dsh-dream-skin:';

async function mount(t, saved = {}, local = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  t.after(() => window.close());
  for (const [key, value] of Object.entries(local))
    window.localStorage.setItem(prefix + key, value);
  const rows = new Map();
  const themes = ['light', 'dark'].map((id) => ({
    id,
    colorScheme: id,
    tokens: {},
  }));
  let active = themes[0];
  let plugin;
  window.__ModuleLoader__ = {
    load({ id, factory }) {
      if (id === 'auriga-dsh/appearance') {
        plugin = factory(() => ({ defineStore: (store) => store }));
      }
    },
  };
  window.fetch = async () => ({
    json: async () => ({ ok: true, value: await saved }),
  });
  window.eval(browser);
  plugin.install({
    theme: {
      register(theme) {
        themes.push(theme);
        return () => {};
      },
      getTheme: () => ({ themes, active, preference: active.id }),
      setTheme(id) {
        active = themes.find((s) => s.id === id) ?? themes[0];
      },
      overrideTokens: () => () => {},
    },
    effect: (fn) => fn(),
    on: () => () => {},
    slots: {
      inject: (_, fn) => fn(),
      register: (options) => rows.set(options.id, options),
    },
    locale: { register: () => () => {} },
  });
  await setImmediate();
  const bind = (id) => rows.get(id).inject({ sync() {} });
  return {
    active: () => active.id,
    skin: bind('auriga-appearance'),
    wallpaper: bind('dream-skin-wallpaper'),
    frame: bind('dream-skin-wallpaper-advanced'),
    layer: () => window.document.body.lastElementChild.style,
    text: bind('dream-skin-text-color'),
    read: (key) => window.localStorage.getItem(prefix + key),
    background: () =>
      window.document.body.firstElementChild?.style.backgroundImage,
    glow: (id) => {
      const style = window.document.createElement('div').style;
      style.backgroundImage = themes.find((s) => s.id === id).glow;
      assert.match(style.backgroundImage, /radial-gradient/);
      return style.backgroundImage;
    },
    factory: plugin.FACTORY_DEFAULTS[prefix + 'wallpaper'],
  };
}

test('fresh installs start on iOS Flat and keep existing local or host choices', async (t) => {
  const fresh = await mount(t);
  assert.equal(fresh.active(), 'ivory');
  assert.equal(fresh.read('skin'), 'ivory');
  assert.equal(fresh.background(), fresh.glow('ivory'));
  const local = await mount(t, {}, { skin: 'ember' });
  assert.equal(local.active(), 'ember');
  const host = await mount(t, { [prefix + 'skin']: 'rose' });
  assert.equal(host.active(), 'rose');
});

test('native host choices supersede only a factory-seeded skin', async (t) => {
  for (const id of ['light', 'dark']) {
    const saved = { [prefix + 'builtin-last']: id };
    const remote = await mount(t, saved);
    assert.equal(remote.active(), id);
    assert.equal(remote.read('skin'), null);
    const local = await mount(t, saved, { skin: 'ivory' });
    assert.equal(local.active(), 'ivory');
    const explicit = await mount(t, { ...saved, [prefix + 'skin']: 'rose' });
    assert.equal(explicit.active(), 'rose');
  }
});

test('a theme selected while the host loads wins over its native preference', async (t) => {
  const { promise, resolve } = Promise.withResolvers();
  const app = await mount(t, promise);
  app.skin.setSkin('rose');
  resolve({ [prefix + 'builtin-last']: 'dark' });
  await setImmediate();
  assert.equal(app.read('skin'), 'rose');
  assert.equal(app.active(), 'rose');
});

test('the packaged factory wallpaper tracks each skin without overwriting the image', async (t) => {
  const app = await mount(t);
  for (const id of ['ember', 'mist', 'ivory', 'rose', 'midnight']) {
    app.skin.setSkin(id);
    assert.equal(app.background(), app.glow(id));
    assert.equal(app.read('wallpaper'), app.factory);
  }
  app.skin.setSkin('system');
  assert.equal(app.background(), app.glow('mist'));
  app.wallpaper.clearWallpaper();
  assert.equal(app.read('wallpaper'), null);
  assert.ok(!app.background());
});

test('body text colour can be applied and cleared', async (t) => {
  const app = await mount(t);
  app.text.applyTextColor('#123456');
  assert.equal(app.read('text-color'), '#123456');
  app.text.clearTextColor();
  assert.equal(app.read('text-color'), null);
});

test('a saved light skin and factory image are corrected on host restore', async (t) => {
  const { factory } = await mount(t);
  const restored = await mount(t, {
    [prefix + 'skin']: 'ivory',
    [prefix + 'wallpaper-kind']: 'image',
    [prefix + 'wallpaper']: factory,
    [prefix + 'wallpaper-follows-skin']: '0',
  });
  assert.equal(restored.background(), restored.glow('ivory'));
  assert.equal(restored.read('wallpaper'), factory);
});

test('switching skins preserves a custom image, URL or gradient', async (t) => {
  const app = await mount(t);
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  app.wallpaper.setWallpaper(image);
  app.skin.setSkin('mist');
  assert.ok(app.background().includes(image));
  app.wallpaper.setWallpaperUrl('https://example.org/photo.png');
  app.skin.setSkin('rose');
  assert.match(app.background(), /photo\.png/);
  app.wallpaper.setWallpaperGradient('linear-gradient(45deg, #fff, #ddd)');
  app.skin.setSkin('ivory');
  assert.match(app.background(), /^linear-gradient\(45deg/);
});

test('factory wallpaper retains fitting and framing on drag, repaint and restore', async (t) => {
  const app = await mount(t);
  app.skin.setSkin('ivory');
  assert.match(app.layer().backgroundSize, /^max\(/);
  app.frame.setFit('contain');
  assert.match(app.layer().backgroundSize, /^min\(/);
  const centered = app.layer().backgroundPosition;
  app.frame.setFrameX(15);
  app.frame.setFrameZoom(180);
  const shifted = app.layer().backgroundPosition;
  assert.notEqual(shifted, centered);
  assert.equal(app.layer().transform, 'scale(1.8)');
  app.skin.setSkin('rose');
  assert.equal(app.layer().backgroundPosition, shifted);
  assert.equal(app.layer().transform, 'scale(1.8)');
  const restored = await mount(t, {
    [prefix + 'skin']: 'rose',
    [prefix + 'wallpaper-kind']: 'image',
    [prefix + 'wallpaper']: app.factory,
    [prefix + 'wallpaper-fit']: 'contain',
    [prefix + 'wallpaper-zoom']: '180',
  });
  assert.match(restored.layer().backgroundSize, /^min\(/);
  assert.equal(restored.layer().transform, 'scale(1.8)');
  assert.equal(restored.background(), app.glow('rose'));
});
