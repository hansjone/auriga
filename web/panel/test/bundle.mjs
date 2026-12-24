import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  runScripts: 'outside-only',
});
const source = await readFile(
  new URL('../dist/auriga-team-panel.js', import.meta.url),
  'utf8',
);
const marketLicense = await readFile(
  new URL('../DSH-MARKET-LICENSE.txt', import.meta.url),
  'utf8',
);
assert.ok(
  source.includes(marketLicense.trim()),
  'the distributed bundle retains the adapted dshmarket MIT notice',
);
// Evaluate the built, self-contained ES module in a fresh document, with its exports removed.
assert.ok(!/^import\s/m.test(source), 'the panel must bundle its runtime');
dom.window.eval(source.replace(/export\s*\{[^}]*\};?\s*$/, ''));
const panel = dom.window.document.createElement('auriga-team-panel');
let requests = 0;
dom.window.fetch = () => {
  requests++;
  throw new Error('The built panel must not bypass the host channel');
};
panel.context = {
  locale: 'en',
  theme: 'light',
  mode: 'connect',
  protocol: 1,
  apiBase: 'https://platform.example.com',
};
dom.window.document.body.append(panel);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.ok(panel.shadowRoot?.textContent.includes('Team panel'));
assert.ok(
  panel.shadowRoot
    ?.querySelector('style')
    ?.textContent.includes('--dsw-alias-bg-layer-1'),
);
assert.equal(
  panel.shadowRoot?.querySelector('aside')?.getAttribute('data-theme'),
  'light',
);
assert.ok(panel.shadowRoot?.textContent.includes('No resource connection'));
assert.equal(panel.shadowRoot.querySelectorAll('.card').length, 0);
assert.equal(
  panel.shadowRoot.querySelector('[role="alert"]'),
  null,
  'missing transport must show its availability notice without pretending to read',
);
assert.equal(
  requests,
  0,
  'missing host transport must never use browser fetch',
);
for (const [status, message] of [
  [401, 'Your sign-in expired'],
  [403, 'Your account or device is not authorized for resources'],
]) {
  let hostRequests = 0;
  panel.context = {
    ...panel.context,
    fetch: async (path, init) => {
      hostRequests++;
      // Default market tab is "all": metadata and pagination without a kind filter.
      assert.equal(path, 'catalog/packages?limit=48&page=1');
      assert.equal(init.method, 'GET');
      return Response.json(
        { detail: 'private-authorization-detail' },
        { status },
      );
    },
  };
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(hostRequests, 1);
  assert.ok(
    panel.shadowRoot
      .querySelector('[role="alert"]')
      .textContent.includes(message),
  );
  assert.equal(panel.shadowRoot.querySelectorAll('.card').length, 0);
  assert.ok(!panel.shadowRoot.textContent.includes('No shared plugins'));
  assert.ok(
    panel.shadowRoot.textContent.includes('private-authorization-detail'),
  );
  assert.equal(
    requests,
    0,
    'failed authorization must never fall back to browser fetch',
  );
}
panel.context = { ...panel.context, theme: 'dark' };
assert.equal(panel.shadowRoot.querySelector('aside').dataset.theme, 'dark');
assert.equal(
  dom.window.document.querySelector('style'),
  null,
  'styles remain inside Shadow DOM',
);
const tabs = panel.shadowRoot.querySelectorAll('nav button');
assert.deepEqual(
  Array.from(tabs, (tab) => tab.textContent),
  ['Resource market', 'My resources'],
);
const installationRequests = [];
panel.context = {
  ...panel.context,
  fetch: async (path, init) => {
    installationRequests.push({ path, method: init.method });
    return Response.json(
      { detail: 'private-authorization-detail' },
      { status: 403 },
    );
  },
};
panel.shadowRoot.querySelectorAll('nav button')[1].click();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.deepEqual(installationRequests, [
  {
    path: 'catalog/packages?limit=48&page=1',
    method: 'GET',
  },
  { path: 'catalog/installations', method: 'GET' },
]);
assert.ok(
  panel.shadowRoot
    .querySelector('[role="alert"]')
    .textContent.includes('Your account or device is not authorized'),
);
assert.equal(panel.shadowRoot.querySelectorAll('.card').length, 0);
assert.ok(
  panel.shadowRoot.textContent.includes('private-authorization-detail'),
);
assert.equal(
  requests,
  0,
  'catalog installations must not fall back to browser fetch',
);
panel.remove();
dom.window.close();
console.log(
  'Built ES module mounts in a blank document with Shadow DOM and theme styles.',
);
// Exercise the real client adapter with the built element, including its cookie policy.
// The host harness uses native VM modules, so keep that flag local to this child.
execFileSync(
  process.execPath,
  [
    '--experimental-vm-modules',
    fileURLToPath(new URL('./bundle-portal.mjs', import.meta.url)),
  ],
  { stdio: 'inherit' },
);

const panelPackage = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
assert.equal(
  Object.keys(panelPackage.dependencies ?? {}).length,
  0,
  'native panel has no runtime package dependencies',
);
assert.doesNotMatch(
  source,
  /\bvue\b|@vue|defineCustomElement|__v_isRef|createApp/,
  'native bundle must not contain a Vue runtime',
);
assert.ok(
  Buffer.byteLength(source) < 205_000,
  // Includes bounded background recovery, inventory soft-fail retention, inline
  // progress, restart guidance, bilingual market fields, app-store detail chrome,
  // install/card diagnostics polish, native plugin status tab, doctor/self-repair
  // drawer, private skill management/submission UI, update preview, batch update
  // progress and the full MIT notice. No runtime dependency was added; keep a
  // bounded budget for the expanded native panel.
  'native market UI and diagnostics must stay below their 205 kB uncompressed budget',
);
const gzipBytes = gzipSync(source).byteLength;
assert.ok(
  // Includes desktop install requests, access states and compatible release selection.
  gzipBytes < 64_000,
  'the native panel must stay below its 64 kB gzip transfer budget',
);
console.log(
  JSON.stringify({
    native: true,
    bytes: Buffer.byteLength(source),
    gzipBytes,
    runtimeDependencies: [],
    noVue: true,
  }),
);
