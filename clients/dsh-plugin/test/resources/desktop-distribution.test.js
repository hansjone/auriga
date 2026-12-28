import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import {
  watchDesktopConnection,
  desktopPlan,
  automaticDistribution,
} from '../../src/resources/desktop-distribution.js';

function setup() {
  const who = {
    tenantId: randomUUID(),
    ownerId: randomUUID(),
    clientId: randomUUID(),
  };
  let identity, listener;
  const runtime = {
    identity: () => identity,
    vault: {
      subscribeResourceIdentity(fn) {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    },
  };
  return {
    runtime,
    who,
    publish: async (value) => {
      identity = value;
      await listener?.();
    },
  };
}
test('first authenticated connection after offline startup runs once, even with concurrent notifications and account changes', async () => {
  const f = setup();
  let consumed = 0,
    runs = 0;
  const stop = watchDesktopConnection(
    f.runtime,
    () => f.runtime,
    async () => {
      runs++;
    },
    async () => {
      consumed++;
      return true;
    },
  );
  await f.publish(undefined);
  assert.equal(consumed, 0);
  await Promise.all([f.publish(f.who), f.publish(f.who)]);
  await f.publish(undefined);
  await f.publish(f.who);
  await f.publish({ ...f.who, ownerId: randomUUID() });
  assert.deepEqual([consumed, runs], [1, 1]);
  stop();
});
test('cloud, detached runtimes and stale claims cannot write', async () => {
  for (const mode of ['cloud', 'detach', 'stale', 'denied']) {
    const f = setup();
    let runs = 0;
    if (mode === 'cloud') f.runtime.catalogSession = {};
    const stop = watchDesktopConnection(
      f.runtime,
      () => (mode === 'detach' ? null : f.runtime),
      async () => {
        runs++;
      },
      async () => {
        if (mode === 'stale') await f.publish(undefined);
        return mode !== 'denied';
      },
    );
    await f.publish(f.who);
    assert.equal(runs, 0, mode);
    stop();
  }
});
test('manual plan supplies only trusted runtime inputs, refuses extra packages and cloud calls', async () => {
  const f = setup();
  const id = randomUUID();
  const item = {
    packageId: id,
    status: 'incompatible',
    installationMode: 'optional',
    installationRevision: 0,
  };
  const api = {
    who: { tenantId: f.who.tenantId, hostId: f.who.clientId },
    requestDesktopPlan: async (body) => {
      assert.equal(body.clientId, f.who.clientId);
      assert.equal(body.nodeVersion, process.versions.node);
      assert.equal(body.supportsNoDowngrade, true);
      assert.equal(body.dshVersion, '0.3.0-rc.3');
      assert.deepEqual(body.packageIds, [id]);
      return { value: { items: [item] } };
    },
  };
  assert.deepEqual(
    (await desktopPlan(api, f.runtime, [id], '0.3.0-rc.3')).items,
    [item],
  );
  await assert.rejects(desktopPlan(api, f.runtime, [], '0.3.0-rc.3'));
  await assert.rejects(
    desktopPlan(api, { catalogSession: {} }, [id], '0.3.0-rc.3'),
  );
  item.status = 'approval_required';
  item.approvalVersionId = randomUUID();
  assert.equal(
    (await desktopPlan(api, f.runtime, [id], '0.3.0-rc.3')).items[0]
      .approvalVersionId,
    item.approvalVersionId,
  );
  for (const state of ['requestable', 'pending', 'rejected']) {
    item.approvalState = state;
    if (state === 'rejected') item.approvalReason = 'More information required';
    const result = await desktopPlan(api, f.runtime, [id], '0.3.0-rc.3');
    assert.deepEqual(result.items, [item]);
    assert.equal(result.items[0].identity, undefined);
  }
  item.approvalVersionId = 'invalid';
  await assert.rejects(desktopPlan(api, f.runtime, [id], '0.3.0-rc.3'));
  delete item.approvalVersionId;
  item.packageId = randomUUID();
  await assert.rejects(desktopPlan(api, f.runtime, [id], '0.3.0-rc.3'));
});
test('distribution skips optional, opted-out and incompatible packages, isolates package failures and honors cancellation', async () => {
  const items = [
    'optional',
    'default',
    'required',
    'required',
    'default',
    'required',
  ].map((installationMode, i) => ({
    packageId: String(i),
    installationMode,
    status: ['ready', 'opted_out', 'incompatible', 'ready', 'ready', 'ready'][
      i
    ],
  }));
  const seen = [];
  let cancelled = false;
  await assert.rejects(
    automaticDistribution(
      { items },
      () => {
        if (cancelled) throw new Error('closed');
      },
      async (item) => {
        seen.push(item.packageId);
        if (seen.length === 1) throw new Error('failed');
        cancelled = true;
      },
    ),
    /closed/,
  );
  assert.deepEqual(seen, ['3', '4']);
});

import { catalogService, catalogRoutes } from './broker-fixture.js';
import { Readable } from 'node:stream';
import { catalogFixture } from './catalog-fixture.js';
import { resourceHost } from '../../src/resources/host.js';

function packagedDesktop(t) {
  const saved = process.env.AURIGA_DESKTOP_DSH_VERSION;
  process.env.AURIGA_DESKTOP_DSH_VERSION = '0.3.0-rc.3';
  t.after(() => {
    if (saved === undefined) delete process.env.AURIGA_DESKTOP_DSH_VERSION;
    else process.env.AURIGA_DESKTOP_DSH_VERSION = saved;
  });
}

for (const scenario of [
  'blocked',
  'tampered',
  'expired',
  'clock-skew',
  'rollback',
  'valid',
  'standalone-tampered',
])
  test(
    'queued manual install rechecks prefetched plugin: ' + scenario,
    async (t) => {
      packagedDesktop(t);
      const standalone = scenario === 'standalone-tampered';
      if (standalone) delete process.env.AURIGA_DESKTOP_DSH_VERSION;
      const keys = {
        release: generateKeyPairSync('ed25519'),
        revocation: generateKeyPairSync('ed25519'),
      };
      const first = catalogFixture(t, undefined, { kind: 'plugin', ...keys });
      const second = catalogFixture(t, undefined, {
        kind: 'plugin',
        packageId: randomUUID(),
        versionId: randomUUID(),
        packageName: '@example/second',
        releaseSequence: 2,
        ...(scenario === 'expired' && { nowMillis: Date.now() - 3700000 }),
        ...(scenario === 'clock-skew' && { nowMillis: Date.now() + 120000 }),
        ...keys,
      });
      if (scenario === 'tampered' || standalone)
        second.resource.envelope.signature.value = 'A'.repeat(86);
      if (scenario === 'rollback') {
        const seed = nativeFixture(t, 'optional', {
          ...keys,
          packageId: second.packageId,
          versionId: randomUUID(),
          home: first.home,
          packageName: second.manifest.plugin.packageName,
          releaseSequence: 3,
        });
        await seed.manual();
        assert.deepEqual(seed.writes, ['install']);
      }
      const plans = new Map([first, second].map((f) => [f, randomUUID()]));
      const queries = [];
      const writes = [];
      let blocked = false;
      const gate = Promise.withResolvers();
      const service = catalogService({
        ...first,
        privateSkills: {},
        host: {},
        pluginHost: {
          observe: async () => ({ installed: false, state: 'not_installed' }),
          install: async (_, name) => {
            writes.push(name);
            await gate.promise;
            return { restartRequired: true };
          },
        },
        fetchImpl: async (url, options) => {
          const f =
            (url.pathname + options.body).includes(second.packageId) ||
            (url.pathname.endsWith('/downloads') && writes.length > 0)
              ? second
              : first;
          if (url.pathname.endsWith('/desktop-plan')) {
            assert.deepEqual(JSON.parse(options.body).packageIds, [
              f.packageId,
            ]);
            queries.push(f.packageId);
            const item = {
              packageId: f.packageId,
              installationMode: 'optional',
              installationRevision: f.getRow().installationRevision,
            };
            return Response.json({
              items: [
                blocked && f === second
                  ? { ...item, status: 'blocked' }
                  : {
                      ...item,
                      status: 'ready',
                      identity: f.resource.identity,
                      releaseSequence: f.resource.releaseSequence,
                      planId: plans.get(f),
                    },
              ],
            });
          }
          return f.fetchImpl(url, options);
        },
      });
      async function waitFor(condition) {
        for (let i = 0; i < 500; i++) {
          if (condition()) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.fail(
          JSON.stringify({
            queries,
            writes,
            active: service.pluginOperation(),
            first: first.getRow().state,
            second: second.getRow().state,
          }),
        );
      }
      const install = (f) =>
        service.apply(
          {
            packageId: f.packageId,
            versionId: f.versionId,
            action: 'install',
            revision: 1,
            key: randomUUID(),
          },
          true,
        );
      try {
        first.setRow({ ...first.getRow(), state: 'removed' });
        await install(first);
        await waitFor(() => writes.length === 1);
        await install(second);
        await waitFor(() =>
          second.requests.some((r) => r.path.endsWith('/downloads')),
        );
        blocked = scenario === 'blocked';
      } finally {
        gate.resolve();
      }
      await waitFor(() => !service.pluginOperation());
      const allowed = scenario === 'valid';
      assert.deepEqual(writes, [
        first.manifest.plugin.packageName,
        ...(allowed ? [second.manifest.plugin.packageName] : []),
      ]);
      assert.deepEqual(
        queries,
        standalone
          ? []
          : [
              first.packageId,
              first.packageId,
              second.packageId,
              ...(blocked || allowed ? [second.packageId] : []),
            ],
      );
      assert.equal(
        second.getRow().state,
        allowed ? 'pending_restart' : 'failed',
      );
      if (scenario === 'clock-skew') {
        assert.equal(
          second.requests.filter((r) => r.path.endsWith('/download-tickets'))
            .length,
          2,
        );
      }
    },
  );

function nativeFixture(t, mode = 'required', opts = {}) {
  const f = catalogFixture(t, undefined, { kind: 'plugin', ...opts });
  f.resource.installationMode = mode;
  let bundle = opts.installed;
  const writes = [];
  const host = resourceHost({
    get: () => ({
      listBundles: async () => (bundle ? [bundle] : []),
      listPlugins: async () =>
        bundle?.enabled
          ? [{ entryId: 'example', enabled: true, fiberPhase: 'active' }]
          : [],
      installBundle: async (source) => {
        writes.push('install');
        bundle = {
          source,
          name: f.manifest.plugin.packageName,
          version: f.manifest.version,
          enabled: bundle?.enabled ?? !opts.disabledOnInstall,
          availability: 'profile',
          removable: true,
          official: false,
          installed: true,
          rows: [{ entryId: 'example' }],
        };
        return {
          target: bundle.name,
          application: 'applied',
          version: bundle.version,
        };
      },
      setBundleEnabled: opts.noManagement
        ? undefined
        : async (name, on) => {
            assert.equal(bundle.name, name);
            assert.equal(on, true);
            writes.push('enable');
            bundle.enabled = true;
            return { application: 'applied' };
          },
    }),
  });
  const service = catalogService({
    ...f,
    pluginHost: host,
    fetchImpl: async (url, options) => {
      if (url.pathname.endsWith('/packages'))
        return Response.json({
          items: [
            {
              kind: 'plugin',
              id: f.packageId,
              name: 'catalog-plugin',
              installAccess: { state: 'requestable' },
            },
            ...(opts.extraTargets ?? []).map((item, i) => ({
              kind: 'plugin',
              id: item.packageId,
              name: 'other-' + i,
              installAccess: { state: 'requestable' },
            })),
          ],
        });
      if (url.pathname.endsWith('/desktop-plan')) {
        const body = JSON.parse(options.body);
        inputs.push(body);
        if (opts.noManagement)
          return Response.json({
            items: [
              {
                packageId: f.packageId,
                status: 'unsupported',
                installationMode: mode,
                installationRevision: f.getRow().installationRevision,
              },
            ],
          });
        return Response.json({
          items: [
            ...plan().items,
            ...(opts.extraTargets ?? []).filter((item) =>
              body.packageIds?.includes(item.packageId),
            ),
          ],
        });
      }
      if (url.pathname.endsWith('/desktop-results')) {
        assert.equal(options.headers['if-match'], '"0"');
        assert.ok(options.headers['idempotency-key']);
        reports.push(JSON.parse(options.body));
        return Response.json({ accepted: true });
      }
      if (
        opts.defaultVersionId &&
        url.pathname.endsWith('/packages/' + f.packageId)
      ) {
        const pack = await (await f.fetchImpl(url, options)).json();
        return Response.json({
          ...pack,
          defaultVersionId: opts.defaultVersionId,
          installAccess: { state: 'requestable' },
        });
      }
      return f.fetchImpl(url, options);
    },
    privateSkills: {},
    host: {},
  });
  const inputs = [];
  const reports = [];
  const planId = randomUUID();
  const call = f.runtime.broker.call;
  const selections = [];
  f.runtime.broker.call = async (op, input) => {
    if (input.body?.selection) {
      selections.push(input.body.desktopPlanId);
      // Keep the plan binding intact through the generated broker input validator.
      assert.equal(input.body.desktopPlanId, planId);
    }
    return call(op, input);
  };
  const plan = () => ({
    items: [
      {
        packageId: f.packageId,
        identity: f.resource.identity,
        installationRevision: f.getRow().installationRevision,
        planId,
        releaseSequence: f.resource.releaseSequence,
        installationMode: mode,
        status: 'ready',
      },
    ],
  });
  return {
    f,
    writes,
    installed: () => bundle,
    plan,
    planId,
    selections,
    inputs,
    launch: () => service.distribute(() => {}),
    reports,
    refresh: async () => {
      await service.reconcile({ changed: true });
      return service.list();
    },
    lifecycle: (action) =>
      service.apply({
        packageId: f.packageId,
        versionId: f.versionId,
        action,
        key: randomUUID(),
        revision: f.getRow().installationRevision,
      }),
    run: (get = plan) => service.distribute(() => {}, get),
    panelPlan: async (list = false) => {
      const route = catalogRoutes({
        current: f.current,
        service: () => service,
      });
      const req = Readable.from([
        Buffer.from(
          JSON.stringify({
            packageIds: [
              f.packageId,
              ...(opts.extraTargets ?? []).map((item) => item.packageId),
            ],
          }),
        ),
      ]);
      req.method = 'POST';
      req.url = '/auriga/resources/catalog/desktop-plan';
      req.headers = {
        host: 'localhost:7777',
        origin: 'http://localhost:7777',
        'x-auriga-catalog': '1',
        'content-type': 'application/json',
      };
      const res = {
        writeHead(status) {
          this.status = status;
        },
        end(body) {
          this.body = body;
        },
      };
      if (list) {
        await route(
          {
            url: '/auriga/resources/catalog/packages?page=1',
            method: 'GET',
            headers: { 'x-auriga-catalog-view': 'summary' },
          },
          res,
        );
        assert.equal(res.status, 200);
      }
      await route(req, res);
      assert.equal(res.status, 200, String(res.body));
      return JSON.parse(res.body).items;
    },
    manual: (upgrade = false) =>
      service.apply({
        ...(upgrade && { upgrade: true }),
        packageId: f.packageId,
        versionId: f.versionId,
        action: 'install',
        key: randomUUID(),
        revision: 1,
      }),
    disable: () => {
      bundle.enabled = false;
    },
    remove: () => {
      bundle = undefined;
    },
  };
}

test('new and manual plans report the host capability and unsupported launch is skipped', async (t) => {
  packagedDesktop(t);
  const limited = nativeFixture(t, 'required', { noManagement: true });
  await limited.launch();
  assert.equal(limited.inputs[0].supportsAutoInstall, false);
  assert.deepEqual(limited.writes, []);
  assert.equal(limited.reports[0].items[0].status, 'skipped');
  const full = nativeFixture(t);
  await full.launch();
  assert.equal(full.inputs.length, 2);
  assert.ok(
    full.inputs.every(
      (body) => body.supportsAutoInstall === true && !body.packageIds,
    ),
  );
  const manual = nativeFixture(t, 'default');
  await manual.manual();
  assert.equal(manual.inputs.length, 2);
  assert.ok(
    manual.inputs.every(
      (body) =>
        body.supportsAutoInstall === true &&
        body.packageIds[0] === manual.f.packageId,
    ),
  );
});
test('desktop plan offers the authorized compatible upgrade independently of the restricted default', async (t) => {
  packagedDesktop(t);
  const previous = nativeFixture(t, 'optional', {
    version: '1.7.0',
    releaseSequence: 1,
  });
  await previous.manual();
  const defaultVersionId = randomUUID();
  const blocked = {
    packageId: randomUUID(),
    installationMode: 'optional',
    status: 'approval_required',
    approvalVersionId: randomUUID(),
    installationRevision: 0,
  };
  const current = nativeFixture(t, 'optional', {
    home: previous.f.home,
    installed: previous.installed(),
    version: '1.8.0',
    versionId: randomUUID(),
    releaseSequence: 2,
    defaultVersionId,
    extraTargets: [blocked],
  });
  const [item, denied] = await current.panelPlan();
  assert.equal(item.upgradeAvailable, true);
  assert.equal(item.upgradeFromVersion, '1.7.0');
  assert.equal(item.upgradeOverwriteConfirm, false);
  assert.equal(item.packageName, current.f.manifest.plugin.packageName);
  assert.equal(item.localObservation.version, '1.7.0');
  assert.deepEqual(denied, blocked);
  assert.deepEqual(current.writes, []);
  await current.manual(true);
  assert.deepEqual(current.writes, ['install']);
  assert.equal(current.installed().version, '1.8.0');
  const [fresh] = await current.panelPlan();
  assert.equal(fresh.upgradeAvailable, false);
  assert.equal(fresh.upgradeFromVersion, undefined);
  assert.equal(fresh.localObservation.version, '1.8.0');
  assert.equal(
    current.f.requests.some(
      ({ path }) =>
        path.includes(defaultVersionId) || path.includes(blocked.packageId),
    ),
    false,
  );
});
test('desktop plan skips uninstalled packages and never turns a same-name external install into an implicit upgrade', async (t) => {
  packagedDesktop(t);
  const targets = Array.from({ length: 20 }, () => {
    const packageId = randomUUID();
    return { packageId };
  });
  const a = nativeFixture(t, 'optional', { extraTargets: targets });
  for (const item of targets)
    Object.assign(item, {
      ...a.plan().items[0],
      packageId: item.packageId,
      identity: { ...a.f.resource.identity, packageId: item.packageId },
    });
  const items = await a.panelPlan();
  assert.equal(items.length, 21);
  assert.ok(items.every((item) => item.upgradeAvailable === false));
  assert.equal(a.f.requests.length, 0);
  const external = nativeFixture(t, 'optional', {
    extraTargets: targets,
    installed: {
      name: a.f.manifest.plugin.packageName,
      version: '0.7.0',
      source: 'npm:example',
      installed: true,
      enabled: true,
      availability: 'profile',
      removable: true,
      official: false,
      rows: [],
    },
  });
  const [offer] = await external.panelPlan();
  assert.equal(Object.hasOwn(offer, 'upgradeAvailable'), false);
  assert.equal(Object.hasOwn(offer, 'upgradeOverwriteConfirm'), false);
  assert.equal(external.f.requests.length, 0);
  await assert.rejects(external.manual(), { code: 'resource.state_conflict' });
  assert.deepEqual(external.writes, []);
  const [manual] = await external.panelPlan(true);
  assert.equal(manual.upgradeAvailable, true);
  assert.equal(manual.upgradeOverwriteConfirm, true);
  assert.match(manual.overwriteSourceId, /^[a-f0-9]{64}$/);
  assert.equal(manual.localObservation.sourceId, undefined);
  assert.equal(manual.upgradeFromVersion, '0.7.0');
  assert.equal(
    external.f.requests.some(({ path }) =>
      targets.some(({ packageId }) => path.includes(packageId)),
    ),
    false,
  );
  await assert.rejects(external.manual(true), {
    code: 'resource.state_conflict',
  });
  assert.deepEqual(external.writes, []);
});
test('desktop plan requires confirmation for unknown provenance and rejects mismatched candidate digest', async (t) => {
  packagedDesktop(t);
  const previous = nativeFixture(t, 'optional', { version: '1.7.0' });
  await previous.manual();
  const current = nativeFixture(t, 'optional', {
    home: previous.f.home,
    installed: {
      ...previous.installed(),
      source: '@example/catalog-plugin@1.7.0',
    },
    version: '1.8.0',
    versionId: randomUUID(),
    releaseSequence: 8,
  });
  const [offer] = await current.panelPlan();
  assert.equal(offer.upgradeAvailable, true);
  assert.equal(offer.upgradeOverwriteConfirm, true);
  current.f.resource.identity = {
    ...current.f.resource.identity,
    manifestDigest: 'sha256:' + 'a'.repeat(64),
  };
  const [stale] = await current.panelPlan();
  assert.equal(stale.upgradeAvailable, false);
  assert.equal(stale.upgradeFromVersion, undefined);
  assert.equal(stale.upgradeOverwriteConfirm, false);
  assert.equal(stale.packageName, undefined);
  assert.equal(stale.localObservation, undefined);
});
test('failed upgrade reports a failed target, never an observed installation at that version', async (t) => {
  const old = nativeFixture(t, 'required', {
    releaseSequence: 1,
    version: '1.8.0',
  });
  await old.run();
  const current = nativeFixture(t, 'required', {
    home: old.f.home,
    installed: old.installed(),
    releaseSequence: 2,
    version: '2.0.0',
    versionId: randomUUID(),
  });
  current.f.resource.envelope.signature.value = 'A'.repeat(86);
  await current.run();
  assert.deepEqual(current.writes, []);
  assert.equal(current.installed().version, '1.8.0');
  assert.deepEqual(current.reports[0].items, [
    { packageId: current.f.packageId, status: 'failed', version: '2.0.0' },
  ]);
  const states = current.f.requests
    .filter((r) => r.path.endsWith('/installation-reports'))
    .map((r) => JSON.parse(r.options.body).state);
  assert.deepEqual(states, ['failed']);
});
test('required distribution installs a verified package, enables it next launch, and restores after removal', async (t) => {
  const a = nativeFixture(t);
  await a.run();
  assert.deepEqual(a.writes, ['install']);
  assert.deepEqual(a.selections, [a.planId]);
  a.disable();
  await a.run();
  assert.deepEqual(a.writes, ['install', 'enable']);
  a.remove();
  await a.run();
  assert.deepEqual(a.writes, ['install', 'enable', 'install']);
});
test('old required assignments allow native disable and removal without changing launch results', async (t) => {
  const a = nativeFixture(t);
  await a.run();
  assert.equal(a.reports.length, 1);
  assert.deepEqual(a.reports[0].items, [
    {
      packageId: a.f.packageId,
      version: a.f.manifest.version,
      status: 'applied',
    },
  ]);
  await assert.rejects(a.lifecycle('disable'), {
    code: 'resource.state_conflict',
  });
  a.disable();
  await a.lifecycle('disable');
  assert.equal(a.f.getRow().state, 'disabled');
  assert.equal((await a.refresh()).items[0].state, 'disabled');
  a.remove();
  await a.lifecycle('remove');
  assert.equal(a.f.getRow().state, 'removed');
  assert.equal((await a.refresh()).items[0].state, 'removed');
  assert.equal(a.reports.length, 1);
  assert.deepEqual(a.writes, ['install']);
  await a.run();
  assert.deepEqual(a.writes, ['install', 'install']);
  assert.notEqual(a.reports[0].runId, a.reports[1].runId);
});
test('successful native response with disabled inventory cannot count as applied', async (t) => {
  const a = nativeFixture(t, 'required', { disabledOnInstall: true });
  await a.run();
  assert.deepEqual(a.writes, ['install']);
  assert.equal(a.reports[0].items[0].status, 'unknown');
});
test('default first install remembers removal even before the server learns it', async (t) => {
  const a = nativeFixture(t, 'default');
  await a.run();
  a.remove();
  await a.run();
  assert.deepEqual(a.writes, ['install']);
});
test('changed plan or invalid signature prevents native writes', async (t) => {
  const a = nativeFixture(t);
  let n = 0;
  await a.run(() => (++n === 1 ? a.plan() : { items: [] }));
  assert.deepEqual(a.writes, []);
  assert.ok(n > 1);
  const b = nativeFixture(t);
  b.f.revoked.signature.value = 'A'.repeat(86);
  await b.run();
  assert.deepEqual(b.writes, []);
  assert.equal(b.f.getRow().state, 'failed');
  assert.equal(b.reports[0].items[0].status, 'failed');
});
test('automatic results keep a single run across batches and never mark skipped items applied', async (t) => {
  const a = nativeFixture(t);
  const statuses = [
    'approval_required',
    'incompatible',
    'conflict',
    'blocked',
    'opted_out',
    'ready',
  ];
  const items = Array.from({ length: 201 }, (_, i) => ({
    packageId: randomUUID(),
    installationMode: 'optional',
    status: statuses[i % statuses.length],
  }));
  await a.run(() => ({ items }));
  assert.deepEqual(
    a.reports.map((r) => r.items.length),
    [200, 1],
  );
  assert.equal(a.reports[0].runId, a.reports[1].runId);
  assert.equal(a.reports[0].clientId, a.f.who.hostId);
  assert.deepEqual(
    a.reports[0].items.slice(0, 6).map((i) => i.status),
    ['blocked', 'incompatible', 'conflict', 'blocked', 'opted_out', 'skipped'],
  );
  assert.deepEqual(a.writes, []);
});
test('automatic plan accepts a first compatible release and rejects invalid signature or expired list', async (t) => {
  const valid = nativeFixture(t, 'required', { releaseSequence: 2 });
  await valid.run();
  assert.deepEqual(valid.writes, ['install']);
  const invalid = nativeFixture(t);
  invalid.f.resource.envelope.signature.value = 'A'.repeat(86);
  const expired = nativeFixture(t, 'required', {
    nowMillis: Date.now() - 3700000,
  });
  for (const a of [invalid, expired]) {
    await a.run();
    assert.deepEqual(a.writes, []);
    assert.equal(a.reports[0].items[0].status, 'failed');
  }
});
test('manual uninstall during launch wins over a queued enable', async (t) => {
  const a = nativeFixture(t);
  await a.run();
  a.disable();
  await a.run(() => {
    a.remove();
    return a.plan();
  });
  assert.deepEqual(a.writes, ['install']);
});

test('verified higher release upgrades in place, restores disabled selection and rejects unknown provenance', async (t) => {
  const old = nativeFixture(t, 'required', { releaseSequence: 4 });
  await old.run();
  old.disable();
  const next = {
    home: old.f.home,
    installed: old.installed(),
    version: '1.2.0',
    versionId: randomUUID(),
    releaseSequence: 5,
  };
  const current = nativeFixture(t, 'required', next);
  await current.run();
  assert.deepEqual(current.writes, ['install', 'enable']);
  assert.equal(current.installed().version, '1.2.0');
  const unproven = nativeFixture(t, 'required', { ...next, home: undefined });
  await unproven.run();
  assert.deepEqual(unproven.writes, []);
  assert.equal(unproven.reports[0].items[0].status, 'unknown');
});
test('manual compatibility selection checks release signature, revocations and previous version after removal', async (t) => {
  packagedDesktop(t);
  const old = nativeFixture(t, 'optional', { releaseSequence: 6 });
  await old.manual();
  assert.deepEqual(old.writes, ['install']);
  const lower = nativeFixture(t, 'optional', {
    home: old.f.home,
    version: '2.0.0',
    versionId: randomUUID(),
    releaseSequence: 5,
  });
  const tampered = nativeFixture(t, 'optional');
  tampered.f.resource.envelope.signature.value = 'A'.repeat(86);
  const revoked = nativeFixture(t, 'optional');
  Object.assign(revoked.f.revoked, revoked.f.revoke());
  revoked.f.resource.lease.revocationRevision = revoked.f.revoked.revision;
  const expired = nativeFixture(t, 'optional', {
    nowMillis: Date.now() - 3700000,
  });
  for (const fixture of [lower, tampered, revoked, expired]) {
    await fixture.manual();
    assert.deepEqual(fixture.writes, []);
    assert.equal(fixture.f.getRow().state, 'failed');
  }
});
test('distribution blocks release rollback even if semantic version increases', async (t) => {
  const old = nativeFixture(t, 'required', { releaseSequence: 6 });
  await old.run();
  const lower = nativeFixture(t, 'required', {
    home: old.f.home,
    installed: old.installed(),
    version: '2.0.0',
    versionId: randomUUID(),
    releaseSequence: 5,
  });
  await lower.run();
  assert.deepEqual(lower.writes, []);
});
test('same version with a queued manual disable stays disabled until next launch', async (t) => {
  const a = nativeFixture(t);
  await a.run();
  await a.run(() => {
    a.disable();
    return a.plan();
  });
  assert.equal(a.installed().enabled, false);
  assert.deepEqual(a.writes, ['install']);
});
test('authentication invalidated during plan preparation stops the queued mutation', async () => {
  const f = setup();
  await f.publish(f.who);
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers(),
    finished = Promise.withResolvers();
  let writes = 0;
  const stop = watchDesktopConnection(
    f.runtime,
    () => f.runtime,
    async (check) => {
      started.resolve();
      await gate.promise;
      try {
        check();
        writes++;
      } finally {
        finished.resolve();
      }
    },
    async () => true,
  );
  await started.promise;
  await f.publish(undefined);
  await f.publish(f.who);
  gate.resolve();
  await finished.promise;
  assert.equal(writes, 0);
  stop();
});

test('real desktop IPC correlates a single claim and ignores stale replies', async (t) => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const who = {
    tenantId: randomUUID(),
    ownerId: randomUUID(),
    clientId: randomUUID(),
  };
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
   import {watchDesktopConnection} from ${JSON.stringify(new URL('../../src/resources/desktop-distribution.js', import.meta.url).href)};
   const who=${JSON.stringify(who)};
   let listener;
   const runtime={identity:()=>who,vault:{subscribeResourceIdentity(fn){listener=fn;return ()=>{}}}};
   watchDesktopConnection(runtime,()=>runtime,async check=>{
     check();
     await listener();
     process.send({ran:true},()=>process.disconnect());
   });
 `,
    ],
    {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        AURIGA_DESKTOP_DSH_VERSION: '0.3.0-rc.3',
      },
      windowsHide: true,
      timeout: 30000,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  const received = [];
  child.on('message', (message) => {
    received.push(message);
    if (message.aurigaDesktop === 'distribution-claim') {
      child.send({
        aurigaDesktop: 'distribution-result',
        operationId: randomUUID(),
        accepted: false,
      });
      child.send({
        aurigaDesktop: 'distribution-result',
        operationId: message.operationId,
        accepted: true,
      });
    }
  });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], {
    aurigaDesktop: 'distribution-claim',
    operationId: received[0].operationId,
    tenantId: who.tenantId,
    memberId: who.ownerId,
    deviceId: who.clientId,
  });
  assert.deepEqual(received[1], { ran: true });
});

test('required directory links report only local version and switch, with no writes even after a market install', async (t) => {
  const old = nativeFixture(t);
  await old.run();
  for (const [version, enabled] of [
    ['0.1.0', true],
    ['3.0.0', false],
    [old.installed().version, true],
  ]) {
    const linked = nativeFixture(t, 'required', {
      home: old.f.home,
      installed: {
        ...old.installed(),
        source: 'link:' + old.f.home,
        version,
        enabled,
      },
    });
    linked.f.setRow({ ...linked.f.getRow(), state: 'removed' });
    await linked.run();
    const inventory = await linked.refresh();
    assert.equal(linked.f.getRow().state, 'removed');
    assert.equal(JSON.stringify(inventory).includes(old.f.home), false);
    assert.equal(inventory.items[0].pluginObservation?.development, undefined);

    assert.deepEqual(linked.writes, []);
    assert.deepEqual(linked.selections, []);
    assert.deepEqual(linked.reports[0].items, [
      {
        packageId: linked.f.packageId,
        status: 'local_development',
        version,
        enabled,
      },
    ]);
  }
  for (const source of ['link:relative', 'file:' + old.f.home, 'npm:other']) {
    const other = nativeFixture(t, 'required', {
      installed: { ...old.installed(), source },
    });
    await other.run();
    assert.equal(other.reports[0].items[0].status, 'unknown');
    assert.deepEqual(other.writes, []);
  }
});

test('newer verified market install is reported without downgrading, enabling or acknowledging an older target', async (t) => {
  const old = nativeFixture(t, 'required', {
    version: '2.0.0',
    releaseSequence: 5,
  });
  await old.run();
  for (const enabled of [true, false]) {
    const next = nativeFixture(t, 'required', {
      home: old.f.home,
      installed: { ...old.installed(), enabled },
      version: '1.0.0',
      versionId: randomUUID(),
      releaseSequence: 4,
    });
    await next.run();
    assert.deepEqual(next.writes, []);
    assert.deepEqual(next.selections, []);
    assert.deepEqual(next.reports[0].items, [
      {
        packageId: next.f.packageId,
        status: 'local_newer',
        version: '2.0.0',
        enabled,
      },
    ]);
  }
});

test('sequence rollback comparison cannot install a missing plugin or mutate an existing one', async (t) => {
  const current = nativeFixture(t, 'required', {
    version: '2.0.0',
    releaseSequence: 4,
  });
  await current.run();
  for (const installed of [current.installed(), undefined]) {
    const next = nativeFixture(t, 'required', {
      home: current.f.home,
      installed,
      version: '1.0.0',
      versionId: randomUUID(),
      releaseSequence: 3,
    });
    const plan = next.plan();
    plan.items[0].status = 'no_downgrade';
    delete plan.items[0].planId;
    await next.run(() => plan);
    assert.deepEqual(next.writes, []);
    assert.deepEqual(next.selections, []);
    assert.equal(
      next.reports[0].items[0].status,
      installed ? 'local_newer' : 'conflict',
    );
  }
});
