import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';

function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const idleDesktop = () => ({
  coordinate() {},
  awaitingGuardian: () => false,
  needsPreparation: () => false,
  read: () => undefined,
});

function setup(t) {
  const f = catalogFixture(t);
  const entered = gate(),
    response = gate();
  let calls = 0;
  const service = catalogService({
    ...f,
    desktop: idleDesktop(),
    privateSkills: {},
    host: {},
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        entered.release();
        await response.promise;
      }
      return Response.json({ items: [] });
    },
  });
  return { f, service, entered, response, calls: () => calls };
}

test('concurrent list calls share only in-flight reconciliation, with isolated results', async (t) => {
  const s = setup(t);
  const first = s.service.list();
  await s.entered.promise;
  const second = s.service.list();
  s.response.release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(s.calls(), 1);
  assert.deepEqual(a, b);
  a.items.push({ mutated: true });
  assert.deepEqual(b.items, []);
  await s.service.list();
  assert.equal(s.calls(), 2, 'settled results are never cached');
});

test('shared list clones preserve strict JSON null prototypes at every depth', async (t) => {
  const f = catalogFixture(t);
  const entered = gate(),
    response = gate();
  const service = catalogService({
    ...f,
    desktop: idleDesktop(),
    privateSkills: {},
    host: {},
    fetchImpl: async () => {
      entered.release();
      await response.promise;
      return Response.json({ items: [f.getRow()] });
    },
  });
  const first = service.list();
  await entered.promise;
  const second = service.list();
  response.release();
  const [a, b] = await Promise.all([first, second]);
  for (const result of [a, b]) {
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
    assert.equal(Object.getPrototypeOf(result.items), Array.prototype);
    assert.equal(Object.getPrototypeOf(result.items[0]), null);
    assert.equal(Object.getPrototypeOf(result.items[0].resource), null);
    assert.equal(
      Object.getPrototypeOf(result.items[0].resource.identity),
      null,
    );
  }
  a.items[0].resource.identity.version = 'mutated';
  assert.equal(
    b.items[0].resource.identity.version,
    f.getRow().resource.identity.version,
  );
});

test('queued write invalidates a pending read even when the write fails', async (t) => {
  const s = setup(t);
  const before = s.service.list();
  await s.entered.promise;
  const write = assert.rejects(s.service.apply({}), {
    code: 'common.validation_failed',
  });
  const after = s.service.list();
  s.response.release();
  await Promise.all([before, write, after]);
  assert.equal(
    s.calls(),
    2,
    'post-write read must not reuse the pre-write flight',
  );
});

test('successful selection between reads produces fresh post-write installations', async (t) => {
  const f = catalogFixture(t);
  const entered = gate(),
    response = gate();
  let firstRequest = true;
  const service = catalogService({
    ...f,
    privateSkills: {},
    host: {},
    fetchImpl: async (...args) => {
      if (firstRequest) {
        firstRequest = false;
        entered.release();
        await response.promise;
        return Response.json({ items: [] });
      }
      return f.fetchImpl(...args);
    },
  });
  const before = service.list();
  await entered.promise;
  const write = service.apply({
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'singleflight-fresh',
  });
  const after = service.list();
  response.release();
  const [old, selected, fresh] = await Promise.all([before, write, after]);
  assert.deepEqual(old.items, []);
  assert.equal(selected.accepted, true);
  assert.equal(fresh.items.length, 1);
  assert.equal(fresh.items[0].resource.identity.packageId, f.packageId);
});

for (const mode of ['identity', 'generation']) {
  test(`in-flight list rejects every subscriber after ${mode} changes`, async (t) => {
    const s = setup(t);
    let generation = 1;
    // Generation is captured when constructing the service, so use a separate
    // service with the same fixture broker and a live generation source.
    s.f.runtime.catalogGeneration = () => generation;
    const service = catalogService({
      ...s.f,
      privateSkills: {},
      host: {},
      fetchImpl: async () => {
        s.entered.release();
        await s.response.promise;
        return Response.json({ items: [] });
      },
    });
    const first = service.list();
    await s.entered.promise;
    const second = service.list();
    if (mode === 'identity') s.f.setCurrent({ ...s.f.runtime });
    else generation++;
    const checks = [first, second].map((p) =>
      assert.rejects(p, { code: 'common.unauthenticated' }),
    );
    s.response.release();
    await Promise.all(checks);
    await assert.rejects(service.list(), { code: 'common.unauthenticated' });
  });
}

test('failed flights are evicted and a later list retries', async (t) => {
  const f = catalogFixture(t);
  let calls = 0;
  const service = catalogService({
    ...f,
    desktop: idleDesktop(),
    privateSkills: {},
    host: {},
    fetchImpl: async () => {
      if (++calls === 1) throw new Error('offline');
      return Response.json({ items: [] });
    },
  });
  await assert.rejects(service.list());
  await service.list();
  assert.equal(calls, 2);
});

test('desktop coordination reuses one checked lock and releases it after errors', (t) => {
  const f = catalogFixture(t);
  const owner = join(f.home, 'auriga/guardian/host.lock.d/owner.json');
  const originalSwitch = f.desktop.switchIdentity.bind(f.desktop);
  const originalFinish = f.desktop.finish.bind(f.desktop);
  let switches = 0,
    finishes = 0,
    lockId;
  f.desktop.switchIdentity = (who) => {
    switches++;
    lockId = JSON.parse(readFileSync(owner, 'utf8')).lockId;
    return originalSwitch(who);
  };
  f.desktop.finish = (who, check) => {
    finishes++;
    assert.equal(JSON.parse(readFileSync(owner, 'utf8')).lockId, lockId);
    return originalFinish(who, check);
  };
  assert.equal(
    f.desktop.coordinate(f.who, () => true),
    undefined,
  );
  assert.equal(switches, 1);
  assert.equal(finishes, 1);
  assert.equal(existsSync(owner), false);
  assert.throws(() => f.desktop.coordinate(f.who, () => false), {
    code: 'common.unauthenticated',
  });
  f.desktop.finish = () => {
    throw new Error('injected finish failure');
  };
  assert.throws(
    () => f.desktop.coordinate(f.who, () => true),
    /injected finish failure/,
  );
  f.desktop.finish = originalFinish;
  assert.equal(
    f.desktop.coordinate(f.who, () => true),
    undefined,
    'failure leaves no stale lock',
  );
  assert.equal(existsSync(owner), false);
});
