import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setTimeout, clearTimeout } from 'node:timers';
import {
  surfaceHost,
  flush,
  response,
  portalUrl,
  portalBoot,
} from './shell-host.mjs';

// Exercise the shipped artifact and actual client adapter with contract fixtures,
// without claiming an authorized backend or a real DSH acceptance run.
const packageId = '01900000-0000-7000-8000-000000000001';
const versionId = '01900000-0000-7000-8000-000000000002';
const item = {
  id: packageId,
  tenantId: '01900000-0000-7000-8000-000000000003',
  ownerId: '01900000-0000-7000-8000-000000000004',
  name: 'Built portal plugin',
  kind: 'plugin',
  revision: 1,
  enabled: true,
  defaultVersionId: versionId,
};
const version = {
  id: versionId,
  packageId,
  kind: 'plugin',
  version: '1.2.3',
  digest: `sha256:${'a'.repeat(64)}`,
  state: 'published',
  manifest: {
    kind: 'plugin',
    name: item.name,
    version: '1.2.3',
    description: 'Signed portal capability',
    author: { displayName: 'Example author' },
    license: 'MIT',
    permissions: { tools: [], outboundHosts: [], dataAccess: [] },
    plugin: { packageName: '@example/portal-plugin' },
  },
};
const installed = {
  clientId: '01900000-0000-7000-8000-000000000005',
  installationRevision: 2,
  selectionRevision: 7,
  generation: 9,
  state: 'applied',
  pluginObservation: { state: 'installed', enabled: true, version: '1.2.3' },
  reportSource: 'member',
  resource: {
    identity: {
      tenantId: item.tenantId,
      packageId,
      versionId,
      kind: 'plugin',
      version: version.version,
      manifestDigest: version.digest,
    },
    envelope: { statement: { name: item.name } },
    enabled: true,
    desiredState: 'ENABLED',
    installationMode: 'optional',
  },
};
// Assets and data stay under the same authorized portal mount.
const base = new URL(portalUrl).pathname + 'auriga/resources/catalog';
const calls = [];
const profiles = [];
let authorizationStatus = 200;
let legacyInventoryRequests = 0;
let replyOwner = portalBoot().portalCatalog.ownerId;
let installationResult = {
  status: 200,
  body: { items: [], sharedAvailable: false },
};
const host = surfaceHost(
  async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auriga/bootstrap')) return response(200, portalBoot());
    if (path === new URL(portalUrl).pathname + 'auriga/cloud/profile') {
      profiles.push({ url: new URL(url), init });
      return Response.json({ entry: 'portal', displayName: 'Test member' });
    }
    if (path.endsWith('/auriga/uac/status')) return response(200, {});
    if (path === base + '/local-inventory') return Response.json({ items: [] });
    if (path.endsWith('/auriga/shell/status'))
      return Response.json({
        loggedIn: true,
        connected: true,
        account: { subject: 'fixture-member' },
        network: { connected: true, state: 'connected' },
      });
    assert.equal(new URL(url).origin, 'https://instance.example.com');
    calls.push({ url: new URL(url), init });
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.redirect, 'manual');
    const headers = new globalThis.Headers(init.headers);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('authorization'), false);
    if (authorizationStatus !== 200)
      return Response.json(
        { detail: 'private-detail' },
        { status: authorizationStatus },
      );
    if (path === `${base}/packages`)
      return Response.json({ items: [item], total: 1 });
    if (path === `${base}/packages/${packageId}`) return Response.json(item);
    if (path === `${base}/packages/${packageId}/versions/${versionId}`)
      return Response.json(version);
    if (path === `${base}/packages/${packageId}/versions`)
      return Response.json({ items: [version] });
    if (path === `${base}/installations`) {
      if (installationResult instanceof Error) throw installationResult;
      return Response.json(
        {
          ...installationResult.body,
          identity: { ownerId: replyOwner, tenantId: item.tenantId },
        },
        {
          status: installationResult.status,
        },
      );
    }
    assert.fail(`unexpected host request: ${path}`);
  },
  {
    defined: false,
    url: portalUrl,
    locale: 'en',
    hostTheme: 'dark',
    osTheme: 'light',
    remote: {
      pluginInventory: {
        async list() {
          legacyInventoryRequests++;
          throw new Error(
            'The unified panel must not read the legacy inventory',
          );
        },
      },
    },
  },
);

let main;
try {
  host.document.cookie = 'auriga_portal=browser-cookie; path=/';
  main = host.mount('main');
  await flush();
  const script = host.document.querySelector('script');
  assert.ok(script, 'the real shell must request its verified panel module');
  const source = await readFile(
    new URL('../dist/auriga-team-panel.js', import.meta.url),
    'utf8',
  );
  vm.runInNewContext(source.replace(/export\s*\{[^}]*\};?\s*$/, ''), {
    HTMLElement: host.window.HTMLElement,
    customElements: host.window.customElements,
    document: host.document,
    CustomEvent: host.window.CustomEvent,
    ShadowRoot: host.window.ShadowRoot,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    Headers: globalThis.Headers,
    URLSearchParams: globalThis.URLSearchParams,
    setTimeout,
    clearTimeout,
  });
  host.completeScript(
    script,
    host.window.customElements.get('auriga-team-panel'),
  );
  await flush();
  const panel = main.root.querySelector('auriga-team-panel');
  assert.ok(
    panel?.shadowRoot,
    'the real shell must mount the built Custom Element',
  );
  main.root.querySelector('#auriga-tab-market').click();
  await flush();
  const root = panel.shadowRoot;
  const button = (label) => {
    const found = [...root.querySelectorAll('button')].find(
      (element) =>
        element.textContent === label ||
        element.getAttribute('aria-label') === label,
    );
    assert.ok(found, label);
    return found;
  };
  assert.equal(root.querySelector('aside').dataset.theme, 'dark');
  assert.equal(root.querySelectorAll('.card').length, 1);
  const card = root.querySelector('.resource-card');
  assert.equal(
    card.querySelector('.resource-heading h3').textContent,
    item.name,
  );
  assert.ok(
    !card.textContent.includes('Setup required'),
    'native plugin installation does not require skill guardian setup',
  );
  assert.equal(
    card.querySelector('.resource-card-footer .secondary').disabled,
    false,
    'missing skill guardian must not disable explicit native plugin install',
  );
  assert.deepEqual(
    calls.map((call) => call.url.pathname + call.url.search),
    [
      // Default market filter is "all" (no kind=).
      `${base}/packages?limit=48&page=1`,
      `${base}/installations`,
      `${base}/packages/${packageId}/versions/${versionId}`,
    ],
  );
  assert.equal(
    root.querySelector('.resource-heading h3').textContent,
    item.name,
  );
  assert.equal(
    card.querySelector('.resource-card-footer .secondary').textContent,
    'Install',
  );
  assert.ok(profiles.length > 0);
  for (const { url, init } of profiles) {
    assert.equal(url.origin, new URL(portalUrl).origin);
    assert.equal(url.search, '');
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.credentials, 'same-origin');
    const headers = new globalThis.Headers(init.headers);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('x-auriga-catalog-owner'), false);
  }
  const expected = portalBoot().portalCatalog;
  for (const call of calls) {
    const headers = new globalThis.Headers(call.init.headers);
    assert.equal(headers.get('x-auriga-catalog-owner'), expected.ownerId);
    assert.equal(
      headers.get('x-auriga-catalog-generation'),
      expected.generation,
    );
  }
  // An explicit credentials override cannot widen the client channel.
  await panel.context.fetch('catalog/packages?limit=50&kind=plugin', {
    method: 'GET',
    credentials: 'include',
  });
  assert.equal(calls.at(-1).init.credentials, 'same-origin');

  installationResult = {
    status: 200,
    body: { items: [installed], sharedAvailable: true },
  };
  const requestsBeforeInventory = calls.length;
  main.root.querySelector('#auriga-tab-mine').click();
  await flush();
  button('Refresh').click();
  await flush();
  assert.deepEqual(
    calls.slice(requestsBeforeInventory).map((call) => call.url.pathname),
    [
      `${base}/installations`,
      `${base}/packages/${packageId}/versions/${versionId}`,
      `${base}/packages/${packageId}`,
    ],
  );
  assert.equal(root.querySelectorAll('.card').length, 1);
  assert.equal(button('Details').disabled, false);
  assert.equal(
    new globalThis.Headers(calls.at(-1).init.headers).get(
      'x-auriga-catalog-owner',
    ),
    expected.ownerId,
  );
  assert.ok(root.textContent.includes(item.name));
  assert.equal(root.querySelector('.resource-card-status'), null);
  assert.ok(
    !root.querySelector('.resource-card').textContent.includes('Installed'),
  );
  assert.equal(
    root.querySelector('.resource-kind-version .resource-card-version')
      .textContent,
    '1.2.3',
  );
  assert.ok(
    ![...root.querySelectorAll('button')].some((element) =>
      ['Enable', 'Disable', 'Remove', 'Update', 'Switch version'].includes(
        element.textContent,
      ),
    ),
  );
  for (const failure of [
    {
      status: 503,
      body: {
        code: 'private-inventory-code',
        detail: 'private-inventory-error',
      },
    },
    new Error('private-inventory-transport-error'),
  ]) {
    installationResult = failure;
    button('Refresh').click();
    await flush();
    assert.ok(
      root
        .querySelector('[role="alert"]')
        .textContent.includes('Cannot reach the platform'),
    );
    assert.ok(
      root.querySelector('[role=alert]').textContent.includes('read-only'),
    );
    assert.equal(root.querySelectorAll('.card').length, 1);
    assert.ok(root.textContent.includes(item.name));
    assert.equal(
      root.querySelector('.card .resource-card-action:enabled'),
      null,
    );
  }
  installationResult = {
    status: 200,
    body: { items: [installed], sharedAvailable: true },
  };
  button('Refresh').click();
  await flush();
  assert.equal(
    root.querySelectorAll('.card').length,
    1,
    'a later successful catalog read recovers installation state',
  );
  for (const [status, hint] of [
    [403, 'Your account or device is not authorized'],
    [401, 'The cloud session is unavailable'],
  ]) {
    authorizationStatus = 200;
    main.root.querySelector('#auriga-tab-market').click();
    await flush();
    button('Refresh').click();
    await flush();
    authorizationStatus = status;
    button('Refresh').click();
    await flush();
    assert.ok(root.querySelector('[role=alert]').textContent.includes(hint));
    const currentRoot =
      main.root.querySelector('auriga-team-panel')?.shadowRoot;
    assert.ok(currentRoot, 'the shell retains its mounted resource panel');
    assert.ok(
      currentRoot
        .querySelector('[role=alert]')
        .textContent.includes('read-only'),
    );
    assert.ok(currentRoot.textContent.includes(item.name));
    assert.equal(
      currentRoot.querySelector('.resource-card-action').disabled,
      true,
    );
  }
  // A contradictory member is different from a temporary failure for the same member.
  authorizationStatus = 200;
  replyOwner = '01900000-0000-7000-8000-000000000099';
  button('Refresh').click();
  await flush();
  assert.equal(root.querySelector('.resource-card'), null);
  assert.ok(!root.textContent.includes(item.name));
  assert.ok(
    root.querySelector('[role=alert]').textContent.includes('cloud session'),
  );
  assert.ok(
    calls.every((call) => call.url.pathname.startsWith(`${base}/`)),
    'the panel only uses the unified host channel',
  );
  assert.equal(
    legacyInventoryRequests,
    0,
    'the unified panel must not fall back to legacy inventory',
  );
  main.close();
  main = undefined;
  host.dispose();
  assert.equal(host.counts.timers.size, 0);
  console.log(
    'Built portal catalog uses the member mount. Installation recovery and 401/403 are checked at the host boundary.',
  );
} finally {
  main?.close();
  host.close();
}
