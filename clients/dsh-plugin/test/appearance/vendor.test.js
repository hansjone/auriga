import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const appearance = join(root, 'src/appearance');
const require = createRequire(import.meta.url);

test('appearance module vendors dream-skin 11.29.0 under Auriga', () => {
  const upstream = readFileSync(join(appearance, 'UPSTREAM.md'), 'utf8');
  assert.match(upstream, /dsh-dream-skin/);
  assert.match(upstream, /11\.29\.0/);
  assert.match(upstream, /MIT/);
  assert.equal(existsSync(join(appearance, 'LICENSE')), true);
  assert.equal(existsSync(join(appearance, 'client-bundle.js')), true);
  assert.equal(existsSync(join(appearance, 'host.js')), true);
});

test('vendored client is not an independent dream-skin plugin', () => {
  const client = readFileSync(join(appearance, 'client-bundle.js'), 'utf8');
  assert.match(client, /id: "auriga-dsh\/appearance"/);
  assert.doesNotMatch(client, /id: "dsh-dream-skin"/);
  assert.match(client, /auriga\.appearance\.body/);
  assert.doesNotMatch(client, /inject\("settings\.section"/);
  assert.doesNotMatch(client, /inject\("settings\.section\.icon"/);
  assert.match(client, /exports\.install = apply/);
  assert.match(client, /aurigaAppearanceNoop/);
  assert.match(client, /"settings\.nav": "外观"/);
  assert.match(client, /auriga\/appearance\/api/);
  // Full upstream capability surface retained.
  assert.match(client, /const SKINS = \[/);
  assert.match(client, /MATERIAL_PRESETS/);
  assert.match(client, /WALLPAPER_KEY/);
  assert.match(client, /dsh-dream-skin:skin/);
  assert.match(client, /const FACTORY_SKIN_ID = "ember"/);
  assert.doesNotMatch(client, /const FACTORY_SKIN_ID = "nebula"/);
  assert.match(client, /appearanceHostRequest/);
  assert.doesNotMatch(client, /\bawait fetch\(HOST_API/);
});

test('vendored host mounts Auriga persistence routes', () => {
  const host = readFileSync(join(appearance, 'host.js'), 'utf8');
  assert.match(host, /\/auriga\/appearance\/api/);
  assert.match(host, /auriga-appearance\.json/);
  assert.doesNotMatch(host, /\/dream-skin\/api/);
  assert.match(host, /requestRejection/);
  assert.match(host, /nativeAuth/);
  const mod = require(join(appearance, 'host.js'));
  assert.equal(typeof mod.apply, 'function');
  assert.equal(mod.name, 'auriga-appearance-host');
});

test('vendored client keeps late host-restore ownership across dispose races', () => {
  const client = readFileSync(join(appearance, 'client-bundle.js'), 'utf8');
  assert.match(client, /let sessionAlive = true/);
  assert.match(client, /const myOnHostReady = \(\) =>/);
  assert.match(
    client,
    /if \(onHostReady === myOnHostReady\) onHostReady = null/,
  );
  assert.match(client, /onHostReady = myOnHostReady/);
  assert.match(client, /async function loadFromHost\(owner\)/);
  assert.match(client, /loadFromHost\(owner\);/);
  assert.equal(
    [
      ...client.matchAll(
        /clearTimeout\(timeoutId\);\s+if \(!holdsPageOwner\(owner\)\) return;/g,
      ),
    ].length,
    2,
  );
  assert.doesNotMatch(
    client,
    /if \(typeof onHostReady === 'function'\) onHostReady = null/,
  );
});

test('vendor-appearance script re-applies auth and lifecycle patches', () => {
  const script = readFileSync(
    join(root, 'scripts/vendor-appearance.mjs'),
    'utf8',
  );
  assert.match(script, /requestRejection/);
  assert.match(script, /sessionAlive/);
  assert.match(script, /myOnHostReady/);
  assert.match(script, /appearanceHostRequest/);
});

test('package client entry is a classic ModuleLoader bundle without ESM import', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./client'], './browser-entry.js');
  const browser = readFileSync(join(root, 'browser-entry.js'), 'utf8');
  const source = readFileSync(join(root, 'src/client.js'), 'utf8');
  assert.ok(
    browser
      .replaceAll('\r\n', '\n')
      .endsWith(source.replaceAll('\r\n', '\n') + '\n'),
    'Regenerate the packaged client with node scripts/build-browser.mjs',
  );
  assert.doesNotMatch(browser, /^\s*import\s/m);
  assert.doesNotMatch(browser, /^\s*export\s/m);
  assert.match(browser, /id: "auriga-dsh\/appearance"/);
  assert.match(browser, /window\.__ModuleLoader__\.load/);
  assert.match(browser, /auriga-appearance-page|tab_appearance/);
  // DSH 0.3 performs bundle arrival by exact package id. The /client
  // alias applies only when another factory requires an arrived module.
  const loaded = [];
  runInNewContext(browser, {
    window: { __ModuleLoader__: { load: (row) => loaded.push(row) } },
  });
  assert.equal(loaded.filter((row) => row.id === pkg.name).length, 1);
  assert.equal(
    typeof loaded.find((row) => row.id === pkg.name).factory,
    'function',
  );
});

test('folder image path gate accepts Auriga appearance API links', () => {
  const client = readFileSync(join(appearance, 'client-bundle.js'), 'utf8');
  assert.match(client, /auriga\\\/appearance\\\/api\\\/folder\\\/file/);
  assert.doesNotMatch(client, /dream-skin\\\/api\\\/folder\\\/file/);
});
