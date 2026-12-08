import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createShellState } from '../src/local/shell-state.js';

async function fixture(t, options = {}) {
  let time = Date.now(),
    mono = 0,
    callback,
    disconnect,
    sub,
    send;
  let revision = 1,
    epoch = randomUUID(),
    state = 'authenticated';
  const ids = {
    tenantId: randomUUID(),
    memberId: randomUUID(),
    deviceId: randomUUID(),
    providerId: randomUUID(),
  };
  const commands = [];
  const row = () => ({
    protocolVersion: 1,
    shellEpoch: epoch,
    revision,
    state,
    expiresAt: new Date(time + 30000).toISOString(),
    ...(state === 'authenticated' ? { identity: ids } : {}),
  });
  const transport = {
    async send(command) {
      commands.push(command);
      if (send) return send(command);
      if (command.action === 'subscribe') {
        sub = command.requestId;
        return {
          protocolVersion: 1,
          requestId: sub,
          type: 'snapshot',
          snapshot: row(),
        };
      }
      return {
        protocolVersion: 1,
        requestId: command.requestId,
        type: 'snapshot',
        snapshot: row(),
      };
    },
    subscribe(fn, off) {
      callback = fn;
      disconnect = off;
      return () => {};
    },
  };
  const shell = createShellState({
    transport,
    now: () => time,
    monotonic: () => mono,
    ...options,
  });
  t.after(() => shell.close());
  await shell.connect();
  return {
    shell,
    commands,
    transport,
    ids,
    event(change = {}) {
      callback({
        protocolVersion: 1,
        requestId: sub,
        type: 'changed',
        snapshot: { ...row(), ...change },
      });
    },
    disconnect() {
      disconnect();
    },
    expired() {
      time += 30001;
      mono += 30001;
    },
    rollback() {
      time -= 60000;
      mono += 30001;
    },
    next(s) {
      revision++;
      state = s;
    },
    restart() {
      epoch = randomUUID();
      revision = 0;
    },
    override(fn) {
      send = fn;
    },
  };
}
test('discovers once, subscribes with exact epoch/revision, projects no credentials', async (t) => {
  const f = await fixture(t);
  assert.equal(
    f.commands[0].shellEpoch,
    '00000000-0000-0000-0000-000000000000',
  );
  assert.equal(f.commands[1].shellEpoch, f.shell.current().shellEpoch);
  assert.equal(f.commands[1].expectedRevision, 1);
  f.event({ token: 'must-not-project' });
  assert.equal(f.shell.current().token, undefined);
});
test('push authentication becomes visible and invalidates old requests on logout', async (t) => {
  const f = await fixture(t),
    check = f.shell.fence();
  f.next('signed_out');
  f.event();
  assert.equal(f.shell.current().state, 'signed_out');
  assert.throws(check, { code: 'common.unauthenticated' });
});
test('same epoch lower revision cannot roll back current identity', async (t) => {
  const f = await fixture(t);
  f.next('revoked');
  f.event();
  f.event({ revision: 1, state: 'authenticated', identity: f.ids });
  assert.equal(f.shell.current().state, 'revoked');
});
test('same revision identity replacement fails closed', async (t) => {
  const f = await fixture(t);
  f.event({ identity: { ...f.ids, memberId: randomUUID() } });
  assert.equal(f.shell.current(), undefined);
});
test('snapshot expires independently of a backward wall clock', async (t) => {
  const f = await fixture(t),
    check = f.shell.fence();
  f.rollback();
  assert.equal(f.shell.current(), undefined);
  assert.throws(check, { code: 'common.unauthenticated' });
});
test('disconnect immediately invalidates platform state', async (t) => {
  const f = await fixture(t),
    check = f.shell.fence();
  f.disconnect();
  assert.equal(f.shell.current(), undefined);
  assert.throws(check);
});
test('broker restart requires new discovery, old requests stay fenced', async (t) => {
  const f = await fixture(t),
    check = f.shell.fence(),
    old = f.shell.current().shellEpoch;
  f.restart();
  f.event();
  assert.equal(f.shell.current().shellEpoch, old);
  await f.shell.connect();
  assert.notEqual(f.shell.current().shellEpoch, old);
  assert.throws(check);
});
test('logout clears local authority before acknowledgment and rejects old snapshots', async (t) => {
  const f = await fixture(t);
  let finish;
  f.override(
    (command) =>
      new Promise((r) => {
        finish = () =>
          r({ protocolVersion: 1, requestId: command.requestId, type: 'ack' });
      }),
  );
  const pending = f.shell.command('logout');
  assert.equal(f.shell.current(), undefined);
  f.event();
  assert.equal(f.shell.current(), undefined);
  finish();
  await pending;
});
test('unknown commands, expiry and invalid snapshot producers cannot gain authority', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.shell.command('arbitrary_url'), {
    code: 'common.validation_failed',
  });
  f.event({ expiresAt: new Date(Date.now() + 600000).toISOString() });
  assert.equal(f.shell.current(), undefined);
});
test('missing broker leaves owner usable with no platform authority', async (t) => {
  const shell = createShellState({ transport: undefined });
  t.after(() => shell.close());
  await shell.connect();
  assert.equal(shell.current(), undefined);
  assert.throws(() => shell.fence(), { code: 'common.unauthenticated' });
});
test('enterprise authentication generation survives offline recovery and changes after logout', async (t) => {
  const f = await fixture(t);
  const initial = f.shell.authorization();
  assert.ok(initial);
  f.next('unreachable');
  f.event();
  assert.equal(f.shell.authorization(), initial);
  assert.throws(() => f.shell.fence());
  f.next('authenticated');
  f.event();
  assert.equal(f.shell.authorization(), initial);
  f.next('signed_out');
  f.event();
  assert.equal(f.shell.authorization(), null);
  f.next('authenticated');
  f.event();
  assert.notEqual(f.shell.authorization(), initial);
});

for (const action of ['cancel_login', 'logout']) {
  test(`${action} reply cannot replace a newer revocation push`, async (t) => {
    const f = await fixture(t);
    f.override(async (command) => {
      f.next('signed_out');
      f.event();
      const snapshot = f.shell.current();
      f.next('revoked');
      f.event();
      return { requestId: command.requestId, type: 'snapshot', snapshot };
    });
    await assert.rejects(f.shell.command(action), { code: 'common.conflict' });
    assert.equal(f.shell.current().state, 'revoked');
  });

  test(`${action} reply cannot restore authority after transport disconnect`, async (t) => {
    const f = await fixture(t);
    f.override(async (command) => {
      f.next('signed_out');
      f.event();
      const snapshot = f.shell.current();
      f.disconnect();
      return { requestId: command.requestId, type: 'snapshot', snapshot };
    });
    await assert.rejects(f.shell.command(action), { code: 'common.conflict' });
    assert.equal(f.shell.current(), undefined);
  });
}

test('login reply acknowledges uninterrupted progress already received by subscription', async (t) => {
  const f = await fixture(t);
  f.next('signed_out');
  f.event();
  f.override(async (command) => {
    f.next('authenticating');
    f.event();
    const snapshot = f.shell.current();
    f.next('authenticating');
    f.event();
    f.next('authenticated');
    f.event();
    return { requestId: command.requestId, type: 'snapshot', snapshot };
  });
  await f.shell.command('open_login');
  assert.equal(f.shell.current().state, 'authenticated');
  assert.equal(f.shell.current().revision, 5);
});
test('login reply cannot acknowledge progress interrupted by cancellation and a new login', async (t) => {
  const f = await fixture(t);
  f.next('signed_out');
  f.event();
  f.override(async (command) => {
    f.next('authenticating');
    f.event();
    const snapshot = f.shell.current();
    f.next('signed_out');
    f.event();
    f.next('authenticating');
    f.event();
    return { requestId: command.requestId, type: 'snapshot', snapshot };
  });
  await assert.rejects(f.shell.command('open_login'), {
    code: 'common.conflict',
  });
  assert.equal(f.shell.current().state, 'authenticating');
  assert.equal(f.shell.current().revision, 5);
});

test('owner device attempt and platform error survive safe projection and clear on next state', async (t) => {
  const f = await fixture(t);
  f.next('authenticating');
  const attempt = {
    attemptId: randomUUID(),
    pageOwner: randomUUID(),
    userCode: 'BCDF-GHJK',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    verificationRequired: true,
  };
  f.event({ deviceAttempt: { ...attempt, device_code: 'secret' } });
  assert.deepEqual(f.shell.current().deviceAttempt, attempt);
  f.next('signed_out');
  const loginError = { code: 'invalid_client', correlationId: randomUUID() };
  f.event({
    reason: 'platform_rejected',
    loginError: { ...loginError, body: 'secret' },
  });
  assert.equal(f.shell.current().reason, 'platform_rejected');
  assert.deepEqual(f.shell.current().loginError, loginError);
  assert.equal(f.shell.current().deviceAttempt, undefined);
  f.next('authenticating');
  f.event();
  assert.equal(f.shell.current().loginError, undefined);
});

test('expired lease fences immediately then automatically discovers fresh state singleflight', async (t) => {
  const f = await fixture(t);
  let reconnects = 0;
  f.transport.reconnect = () => {
    reconnects++;
  };
  const check = f.shell.fence();
  f.expired();
  assert.equal(f.shell.current(), undefined);
  assert.throws(check);
  const a = f.shell.connect(),
    b = f.shell.connect();
  assert.equal(a, b);
  await a;
  assert.equal(reconnects, 1);
  assert.equal(f.shell.current().state, 'authenticated');
  assert.throws(check);
});

test('duplicate disconnects back off once, recover and close cancels retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t);
  let reconnects = 0;
  f.transport.reconnect = () => {
    reconnects++;
  };
  f.disconnect();
  f.disconnect();
  t.mock.timers.tick(249);
  assert.equal(reconnects, 0);
  t.mock.timers.tick(1);
  await f.shell.connect();
  assert.equal(reconnects, 1);
  assert.equal(f.shell.current().state, 'authenticated');
  f.transport.reconnect = () => {
    reconnects++;
    throw new Error('offline');
  };
  f.disconnect();
  t.mock.timers.tick(250);
  await f.shell.connect();
  assert.equal(reconnects, 2);
  t.mock.timers.tick(499);
  assert.equal(reconnects, 2);
  f.shell.close();
  t.mock.timers.tick(60000);
  assert.equal(reconnects, 2);
});

test('discovery rejects rollback and same revision identity substitution after loss', async (t) => {
  const f = await fixture(t);
  const old = f.shell.current();
  f.next('revoked');
  f.event();
  f.disconnect();
  f.override(async (command) => ({
    type: 'snapshot',
    requestId: command.requestId,
    snapshot: old,
  }));
  await f.shell.connect();
  assert.equal(f.shell.current(), undefined);
});

test('model authority metadata distinguishes outages, scope changes and logout before snapshot publication', async (t) => {
  const events = [];
  let shell;
  const f = await fixture(t, {
    onInvalidate: (event) => events.push({ event, observed: shell?.current() }),
  });
  shell = f.shell;
  const scope = shell.authorization();
  f.next('unreachable');
  f.event();
  assert.equal(events.at(-1).observed.state, 'authenticated');
  assert.deepEqual(events.at(-1).event, {
    kind: 'transition',
    state: 'unreachable',
    previousAuthorization: scope,
    authorization: scope,
    epochChanged: false,
  });
  f.disconnect();
  assert.deepEqual(events.at(-1).event, {
    kind: 'unavailable',
    authorization: scope,
  });
  await assert.rejects(shell.command('logout'));
  assert.deepEqual(events.at(-1).event, {
    kind: 'unavailable',
    authorization: null,
  });
});

test('model authority metadata invalidates epoch and account changes', async (t) => {
  const events = [];
  const f = await fixture(t, { onInvalidate: (event) => events.push(event) });
  const scope = f.shell.authorization();
  f.ids.memberId = randomUUID();
  f.next('authenticated');
  f.event();
  assert.notEqual(events.at(-1).authorization, scope);
  assert.equal(events.at(-1).previousAuthorization, scope);
  f.restart();
  f.next('unreachable');
  await f.shell.connect();
  assert.equal(events.at(-1).epochChanged, true);
  assert.equal(events.at(-1).authorization, null);
});

test('failed logout stops background recovery and fences old discovery revision', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t);
  const old = f.shell.current();
  f.override(async (command) => {
    if (command.action === 'logout') {
      f.disconnect();
      throw new Error('offline');
    }
    return { type: 'snapshot', requestId: command.requestId, snapshot: old };
  });
  await assert.rejects(f.shell.command('logout'));
  const count = f.commands.length;
  t.mock.timers.tick(60000);
  assert.equal(f.commands.length, count);
  assert.equal(f.shell.authorization(), null);
  await f.shell.connect();
  assert.equal(f.shell.current(), undefined);
});

test('accepts small clock-skew ttl up to 32s while rejecting larger future ttl', async (t) => {
  const f = await fixture(t);
  f.event({ expiresAt: new Date(Date.now() + 31500).toISOString() });
  assert.equal(f.shell.current()?.state, 'authenticated');
  f.event({ expiresAt: new Date(Date.now() + 35000).toISOString() });
  assert.equal(f.shell.current(), undefined);
});

test('throttles repeated identical ipc_connect warnings to 5 minutes after 3 failures and resets on reason change', async (t) => {
  const recorded = [];
  const diagnostics = {
    record(level, component, stage, fields, throttleMs) {
      recorded.push({ level, component, stage, fields, throttleMs });
    },
  };
  let errCode = 'ENOENT';
  const f = await fixture(t, { diagnostics });
  f.override(async () => {
    throw Object.assign(new Error('pipe missing'), { code: errCode });
  });
  for (let i = 0; i < 4; i++) {
    await f.shell.connect();
  }
  const warns = recorded.filter((r) => r.stage === 'ipc_connect');
  assert.equal(warns.length, 4);
  assert.deepEqual(
    warns.map((w) => w.throttleMs),
    [30000, 30000, 30000, 300000],
  );
  // Reason/code change resets the throttle window back to 30s.
  errCode = 'ECONNREFUSED';
  await f.shell.connect();
  const afterChange = recorded.filter((r) => r.stage === 'ipc_connect');
  assert.equal(afterChange.at(-1).throttleMs, 30000);
});
