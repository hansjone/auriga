import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { fixture, id } from './fixtures.js';

const input = {
  packageId: id(4),
  versionId: id(5),
  action: 'install',
  key: 'initial-install',
};

test(
  'reconciliation and a duplicate install wait for an in-flight install',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    let enterInstall, releaseInstall;
    const entered = new Promise((resolve) => {
      enterInstall = resolve;
    });
    const released = new Promise((resolve) => {
      releaseInstall = resolve;
    });
    const originalInstall = f.host.install;
    f.host.install = async (...args) => {
      const result = await originalInstall(...args);
      enterInstall();
      await released;
      return result;
    };
    const applying = f.engine.apply(input);
    // Fail promptly if installation fails before reaching the host barrier.
    await Promise.race([
      entered,
      applying.then(() => {
        throw new Error('install completed without reaching the host barrier');
      }),
    ]);
    f.revocations.revision = 2;
    const list = await (
      await f.fetchImpl(
        new URL(
          '/api/resource/v1/revocations',
          f.runtime.config.platformOrigin,
        ),
        { method: 'GET' },
      )
    ).json();
    let repeated = false,
      accepted = false,
      enforced = false;
    const repeating = f.engine.apply(input).then((result) => {
      repeated = true;
      return result;
    });
    const accepting = f.engine.acceptRevocations(list).then(() => {
      accepted = true;
    });
    const enforcing = f.engine.enforce().then((result) => {
      enforced = true;
      return result;
    });
    let outcomes;
    try {
      // Run independent queued work without using a guessed installation delay.
      await setImmediate();
      assert.equal(repeated, false);
      assert.equal(accepted, false);
      assert.equal(enforced, false);
      assert.equal(f.engine.cachedRevocations().revision, 1);
      assert.deepEqual(f.hostCalls, ['install']);
    } finally {
      releaseInstall();
      outcomes = await Promise.allSettled([
        applying,
        repeating,
        accepting,
        enforcing,
      ]);
    }
    assert.deepEqual(
      outcomes.map((outcome) => outcome.status),
      ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'],
    );
    for (const outcome of outcomes.slice(0, 2)) {
      // Installing bytes does not enable or activate the host plugin.
      assert.equal(outcome.value.state, 'applying');
      assert.equal(outcome.value.localVersion, f.version.version);
      assert.equal(outcome.value.localEnabled, false);
      assert.equal(outcome.value.restartRequired, false);
    }
    assert.equal(f.engine.cachedRevocations().revision, 2);
    assert.equal(outcomes[3].value.items[0].renewalState, 'current');
    assert.equal((await f.engine.list()).items[0].localEnabled, false);
    assert.equal((await f.host.observe(f.pack.name)).enabled, false);
    // Neither replay nor reconciliation may enable, disable or reinstall.
    assert.deepEqual(f.hostCalls, ['install']);
  },
);

test(
  'an upgrade is refused while concurrent monitoring only observes the installed plugin',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    f.pack.level = 'l1';
    const installed = await f.engine.apply(input);
    const actual = await f.host.observe(f.pack.name);
    assert.deepEqual(f.hostCalls, ['install']);
    f.upgrade();

    // The API exposes install only: an explicit upgrade is invalid and must not
    // issue any upstream request or mutate the host.
    const requests = f.calls.length;
    await assert.rejects(
      f.engine.apply({
        ...input,
        versionId: f.version.id,
        action: 'upgrade',
        key: 'explicit-upgrade',
      }),
      { code: 'common.validation_failed' },
    );
    assert.equal(f.calls.length, requests);

    // Selecting newer bytes through install is not an implicit upgrade either.
    // Queue monitoring behind the refused operation to verify rejection does not
    // poison the serial queue or trigger an enforcement write to the host.
    const outcomes = await Promise.allSettled([
      f.engine.apply({
        ...input,
        versionId: f.version.id,
        key: 'concurrent-upgrade',
      }),
      f.engine.monitor(),
      f.engine.enforce(),
    ]);
    assert.deepEqual(
      outcomes.map((outcome) => outcome.status),
      ['rejected', 'fulfilled', 'fulfilled'],
    );
    assert.equal(outcomes[0].reason.code, 'resource.state_conflict');
    for (const outcome of outcomes.slice(1)) {
      assert.equal(outcome.value.items[0].localVersion, installed.localVersion);
      assert.equal(outcome.value.items[0].localEnabled, false);
      assert.deepEqual(outcome.value.items[0].pluginObservation, actual);
    }
    assert.deepEqual(await f.host.observe(f.pack.name), actual);
    assert.deepEqual(f.hostCalls, ['install']);
  },
);
