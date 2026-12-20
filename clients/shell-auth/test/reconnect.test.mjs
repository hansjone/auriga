import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, login, command, OWNER } from './fixtures.mjs';
import { valid } from '../schema.mjs';

test('late rejected access token does not rotate a successor session or survive logout', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  await login(f);
  const context = f.broker.guard();
  let refreshes = 0;
  f.platform.refresh = async () => {
    refreshes++;
    return f.tokens;
  };
  const options = {
    forceRefresh: true,
    rejectedAccessToken: 'superseded-test-access',
    expectedGeneration: context.generation,
    expectedIdentityKey: f.broker.identityKey({ identity: context.identity }),
  };
  await f.broker.ensureAuthenticated(options);
  assert.equal(refreshes, 0);
  await f.broker.logout();
  await assert.rejects(f.broker.ensureAuthenticated(options), {
    code: 'common.unauthenticated',
  });
  assert.equal(refreshes, 0);
});

test('reconnect is a fixed no-input command and coalesces concurrent forced refreshes', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  await login(f);
  const reconnect = command(f.broker, 'reconnect');
  assert.equal(valid('ShellAuthCommand', reconnect), true);
  assert.equal(valid('ShellAuthCommand', { ...reconnect, input: {} }), false);
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let refreshes = 0;
  f.platform.refresh = async () => {
    refreshes++;
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const first = f.broker.command(reconnect, OWNER);
  await started;
  const second = f.broker.command(command(f.broker, 'reconnect'), OWNER);
  release(f.tokens);
  await Promise.all([first, second]);
  assert.equal(refreshes, 1);
  assert.equal(f.broker.state, 'authenticated');
  assert.equal(f.opened.length, 1);
});

test('reconnect queues a forced refresh behind an existing non-forced health check', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  await login(f);
  f.broker.transition('unreachable', 'offline');
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let refreshes = 0;
  f.platform.refresh = async () => {
    if (++refreshes > 1) return f.tokens;
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const health = f.broker.check();
  await started;
  const pending = f.broker.command(command(f.broker, 'reconnect'), OWNER);
  release(f.tokens);
  await Promise.all([health, pending]);
  assert.equal(refreshes, 2);
  assert.equal(f.broker.state, 'authenticated');
});

test('logout fences a pending reconnect and late rotated credentials cannot restore identity', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  await login(f);
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  f.platform.refresh = async () => {
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const pending = f.broker.command(command(f.broker, 'reconnect'), OWNER);
  await started;
  await f.broker.command(command(f.broker, 'logout'), OWNER);
  release({ ...f.tokens, refresh_token: 'rotated-test-refresh' });
  const reply = await pending;
  assert.equal(reply.snapshot.state, 'signed_out');
  assert.equal(f.broker.record.tokens, undefined);
  assert.equal(f.broker.record.manualLoginRequired, true);
  assert.equal(f.opened.length, 1);
});

test('reconnect does not initiate local proof admission without a resident platform grant', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  let proofs = 0;
  f.broker.checkProof = async () => {
    proofs++;
  };
  const reply = await f.broker.command(command(f.broker, 'reconnect'), OWNER);
  assert.equal(reply.snapshot.state, 'signed_out');
  assert.equal(proofs, 0);
  assert.equal(f.opened.length, 0);
});

test('refresh failure logs structured failureKind, refreshStep, httpStatus and transportCode', async (t) => {
  const f = fixture();
  t.after(() => f.broker.close());
  await login(f);
  const cases = [
    {
      error: Object.assign(new Error('bad gateway'), {
        status: 502,
        code: 'common.unavailable',
      }),
      expected: {
        refreshStep: 'token_refresh',
        failureKind: 'http_error',
        httpStatus: 502,
        code: 'common.unavailable',
      },
    },
    {
      error: Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('unable to verify'), {
          code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        }),
      }),
      expected: {
        refreshStep: 'token_refresh',
        failureKind: 'tls_error',
        transportCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      },
    },
    {
      error: Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect refused'), {
          code: 'ECONNREFUSED',
        }),
      }),
      expected: {
        refreshStep: 'token_refresh',
        failureKind: 'network_error',
        transportCode: 'ECONNREFUSED',
      },
    },
    {
      error: Object.assign(new Error('The operation timed out'), {
        name: 'TimeoutError',
      }),
      expected: {
        refreshStep: 'token_refresh',
        failureKind: 'timeout',
        transportCode: 'TIMEOUT_ERR',
      },
    },
  ];
  for (const { error, expected } of cases) {
    f.logs.length = 0;
    f.platform.refresh = async () => {
      throw error;
    };
    const reply = await f.broker.command(command(f.broker, 'reconnect'), OWNER);
    assert.equal(reply.snapshot.state, 'unreachable');
    const event = f.logs.find(
      (entry) =>
        entry.stage === 'session_revalidate' && entry.result === 'failure',
    );
    assert.ok(event, 'expected session_revalidate failure diagnostic event');
    assert.equal(event.chain, 'revalidation');
    assert.equal(event.refreshStep, expected.refreshStep);
    assert.equal(event.failureKind, expected.failureKind);
    assert.equal(event.httpStatus, expected.httpStatus);
    assert.equal(event.code, expected.code);
    assert.equal(event.transportCode, expected.transportCode);
    assert.equal(typeof event.durationMs, 'number');
  }
});
