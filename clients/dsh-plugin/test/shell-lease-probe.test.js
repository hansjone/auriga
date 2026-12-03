import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createShellState } from '../src/local/shell-state.js';

async function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Date.now();
  let elapsed = 0;
  let drop;
  let subscribed;
  let push;
  const probes = [];
  const invalidations = [];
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
      ...snapshot,
      expiresAt: new Date(started + elapsed + 30000).toISOString(),
      ...change,
    },
  });
  const state = createShellState({
    now: () => started + elapsed,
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
    probes,
    invalidations,
    disconnect: () => drop(),
    push: (change) => push(change),
    async advance(ms) {
      elapsed += ms;
      t.mock.timers.tick(ms);
      await nextTurn();
    },
  };
}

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
