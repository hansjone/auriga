import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
    request: async (path, { body }) => {
      assert.equal(path, '/api/resource/v1/catalog/member/desktop-plan');
      assert.equal(body.clientId, f.who.clientId);
      assert.equal(body.nodeVersion, process.versions.node);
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

import { catalogService } from './broker-fixture.js';
import { catalogFixture } from './catalog-fixture.js';
import { resourceHost } from '../../src/resources/host.js';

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
          enabled: bundle?.enabled ?? true,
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
      setBundleEnabled: async (name, on) => {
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
    privateSkills: {},
    host: {},
  });
  const planId = randomUUID();
  const call = f.runtime.broker.call;
  const selections = [];
  f.runtime.broker.call = async (op, input) => {
    if (input.body?.selection) {
      selections.push(input.body.desktopPlanId);
      // Stand in for the new server plan check before the legacy broker fixture.
      assert.equal(input.body.desktopPlanId, planId);
      delete input.body.desktopPlanId;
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
    run: (get = plan) => service.distribute(() => {}, get),
    disable: () => {
      bundle.enabled = false;
    },
    remove: () => {
      bundle = undefined;
    },
  };
}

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
