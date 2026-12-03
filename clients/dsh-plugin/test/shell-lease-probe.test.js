import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { PlatformError } from '../../shell-auth/platform.mjs';
import { fixture, login } from '../../shell-auth/test/fixtures.mjs';
import { createShellState } from '../src/local/shell-state.js';

async function setup(t, { platformLeaseMs } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Date.now();
  let elapsed = 0;
  let wallOffset = 0;
  let drop;
  let subscribed;
  let push;
  const probes = [];
  const invalidations = [];
  let broker;
  const now = () => started + elapsed + wallOffset;
  if (platformLeaseMs !== undefined) {
    const source = fixture();
    broker = source.broker;
    broker.now = now;
    broker.mono = () => elapsed;
    t.after(() => broker.close());
    await login(source);
    broker.tokenUntil = started + platformLeaseMs;
    broker.tokenMonoUntil = platformLeaseMs;
  }
  const snapshot = {
    protocolVersion: 1,
    shellEpoch: randomUUID(),
    revision: 1,
    state: 'authenticated',
    identity: Object.fromEntries(
      ['tenantId', 'memberId', 'deviceId', 'providerId'].map((key) => [
        key,
        randomUUID(),
      ]),
    ),
  };
  const reply = (requestId, change) => ({
    protocolVersion: 1,
    type: 'snapshot',
    requestId,
    snapshot: {
      ...(broker?.snapshot() ?? {
        ...snapshot,
        expiresAt: new Date(now() + 30000).toISOString(),
      }),
      ...change,
    },
  });
  const state = createShellState({
    now,
    monotonic: () => elapsed,
    onInvalidate: (event) => invalidations.push(event),
    transport: {
      send(command) {
        if (command.action === 'logout') {
          return Promise.resolve(
            reply(command.requestId, {
              revision: 2,
              state: 'signed_out',
              identity: undefined,
            }),
          );
        }
        if (!subscribed || command.action === 'subscribe') {
          if (command.action === 'subscribe') subscribed = command.requestId;
          return Promise.resolve(reply(command.requestId));
        }
        assert.equal(command.action, 'snapshot');
        const pending = Promise.withResolvers();
        probes.push((change) =>
          pending.resolve(reply(command.requestId, change)),
        );
        return pending.promise;
      },
      subscribe(listener, disconnected) {
        push = (change) => listener(reply(subscribed, change));
        drop = disconnected;
        return () => {};
      },
    },
  });
  t.after(() => state.close());
  await state.connect();
  invalidations.length = 0;
  return {
    state,
    broker,
    probes,
    invalidations,
    disconnect: () => drop(),
    push: (change) => push(change),
    jumpWall: (ms) => (wallOffset += ms),
    async advance(ms) {
      elapsed += ms;
      t.mock.timers.tick(ms);
      await nextTurn();
    },
  };
}

test('a same-expiry producer push after wall-clock rollback cannot extend the monotonic lease', async (t) => {
  const f = await setup(t, { platformLeaseMs: 30000 });
  const initial = f.state.current();
  const check = f.state.fence();
  await f.advance(20000);
  f.jumpWall(-10000);
  assert.equal(f.broker.snapshot().expiresAt, initial.expiresAt);
  assert.equal(f.broker.snapshot().revision, initial.revision);
  f.push();
  assert.doesNotThrow(check);
  await f.advance(10001);
  assert.equal(f.state.current(), undefined);
  assert.throws(check, { code: 'common.unauthenticated' });
});

test('a newer revocation still clears authority after the same-expiry lease runs out', async (t) => {
  const f = await setup(t, { platformLeaseMs: 30000 });
  const initial = f.state.current();
  assert.ok(f.state.authorization());
  f.jumpWall(-10000);
  await f.advance(30001);
  assert.equal(f.state.current(), undefined);
  f.push({
    expiresAt: initial.expiresAt,
    revision: initial.revision + 1,
    state: 'revoked',
    identity: undefined,
  });
  assert.equal(f.state.authorization(), null);
  assert.equal(f.state.current(), undefined);
});

test('a newer producer denial clears old authority even when both lease deadlines have passed', async (t) => {
  for (const state of ['revoked', 'signed_out', 'reauth_required']) {
    await t.test(state, async (t) => {
      const f = await setup(t, { platformLeaseMs: 30000 });
      const initial = f.state.current();
      const authority = f.state.authorization();
      assert.ok(authority);
      await f.advance(1000);

      const emitted = Promise.withResolvers();
      f.broker.once('changed', emitted.resolve);
      if (state === 'revoked') {
        f.broker.platform.profile = async () => {
          throw new PlatformError(401, 'invalid_token');
        };
        await f.broker.check();
      } else if (state === 'signed_out') {
        await f.broker.logout();
      } else {
        f.broker.tokenMonoUntil = f.broker.mono();
        f.broker.snapshot();
      }
      const denied = await emitted.promise;
      assert.equal(denied.state, state);
      assert.ok(denied.revision > initial.revision);

      await f.advance(31001);
      assert.ok(Date.parse(denied.expiresAt) < f.broker.now());
      assert.equal(f.state.current(), undefined);
      assert.equal(f.state.authorization(), authority);

      if (state === 'revoked') {
        f.push({ ...denied, shellEpoch: randomUUID() });
        f.push({ ...denied, revision: initial.revision });
        f.push({
          ...denied,
          state: 'authenticated',
          identity: initial.identity,
        });
        assert.equal(f.state.current(), undefined);
        assert.equal(f.state.authorization(), authority);
      }

      f.push(denied);
      assert.equal(f.state.authorization(), null);
      assert.equal(f.state.current(), undefined);
      assert.ok(
        f.invalidations.some(
          (event) =>
            event.kind === 'transition' &&
            event.state === state &&
            event.previousAuthorization === authority &&
            event.authorization === null,
        ),
      );
    });
  }
});

test('a 4-second initial subscription lease can renew through a probe before hard expiry', async (t) => {
  const f = await setup(t, { platformLeaseMs: 4000 });
  const initial = f.state.current();
  const check = f.state.fence();
  await f.advance(1000);
  await f.broker.check(true);
  assert.equal(f.broker.snapshot().revision, initial.revision);
  await f.advance(1000);
  assert.equal(f.probes.length, 1);
  f.probes[0]();
  await f.advance(0);
  await f.advance(2001);
  assert.equal(f.state.current().state, 'authenticated');
  assert.doesNotThrow(check);
  assert.deepEqual(f.invalidations, []);
});

test('a delayed subscription renews the lease after one short snapshot retry without fencing', async (t) => {
  const f = await setup(t);
  const check = f.state.fence();
  await f.advance(25000);
  assert.equal(f.probes.length, 1);
  await f.advance(2000);
  assert.equal(f.probes.length, 2);
  f.probes[1]();
  await f.advance(0);
  await f.advance(3001);
  assert.equal(f.state.current().state, 'authenticated');
  assert.doesNotThrow(check);
  assert.deepEqual(f.invalidations, []);
});

test('late lease replies cannot cross hard expiry, disconnect, epoch switch, logout or a newer push', async (t) => {
  for (const boundary of ['expiry', 'disconnect', 'epoch', 'logout', 'push']) {
    await t.test(boundary, async (t) => {
      const f = await setup(t);
      const check = f.state.fence();
      await f.advance(25000);
      assert.equal(f.probes.length, 1);
      if (boundary === 'expiry') {
        await f.advance(2000);
        await f.advance(2000);
        await f.advance(1000);
        f.probes[1]();
      } else if (boundary === 'disconnect') {
        f.disconnect();
        assert.equal(f.state.current(), undefined);
        f.probes[0]();
      } else if (boundary === 'epoch') {
        f.probes[0]({ shellEpoch: randomUUID(), revision: 0 });
      } else if (boundary === 'logout') {
        await f.state.command('logout');
        f.probes[0]();
      } else {
        f.push({ revision: 2, state: 'revoked', identity: undefined });
        f.probes[0]();
      }
      await f.advance(0);
      assert.throws(check);
      assert.equal(
        f.state.current()?.state,
        { logout: 'signed_out', push: 'revoked' }[boundary],
      );
      if (boundary === 'epoch') assert.equal(f.state.authorization(), null);
    });
  }
});
