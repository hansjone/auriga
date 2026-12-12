import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers';
import { Broker } from '../broker.mjs';
import { OWNER, OTHER } from './fixtures.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlatform, PlatformError, trustedConfig } from '../platform.mjs';
import { requireValid, valid } from '../schema.mjs';

import { fixture, command, login } from './fixtures.mjs';

test('device login opens prefilled HTTPS verification page, stores secrets privately and pushes snapshot', async () => {
  const f = fixture(),
    changes = [];
  f.broker.on('changed', (s) => changes.push(s));
  await f.broker.initialize();
  await login(f);
  assert.equal(new URL(f.opened[0]).origin, 'https://example.com');
  assert.match(new URL(f.opened[0]).pathname, /^\/device\/[A-Z]{8}$/);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.ok(changes.every((s) => valid('ShellAuthSnapshot', s)));
  assert.ok(!JSON.stringify(changes).includes(f.tokens.access_token));
  assert.ok(!JSON.stringify(f.logs).includes(f.tokens.refresh_token));
  assert.equal(f.saved.at(-1).tokens.refresh_token, f.tokens.refresh_token);
  await f.broker.close();
});

test('confirmed IP binding opens only its own HTTP device page; HTTPS platforms never accept HTTP', async () => {
  const lan = 'http://192.168.2.10:8080'; // gitleaks:allow
  const ipLogin = fixture();
  ipLogin.platform.config = { platformOrigin: lan };
  const begin = ipLogin.platform.begin;
  ipLogin.platform.begin = async () => ({
    ...(await begin()),
    verification_uri: `${lan}/device`,
  });
  await login(ipLogin);
  assert.equal(new URL(ipLogin.opened[0]).origin, lan);
  assert.match(new URL(ipLogin.opened[0]).pathname, /^\/device\/[A-Z]{8}$/);
  await ipLogin.broker.close();
  for (const [platformOrigin, verification_uri] of [
    ['https://example.com', 'http://example.com/device'],
    [lan, 'https://192.168.2.10:8080/device'], // gitleaks:allow
    [lan, 'http://192.168.2.11:8080/device'], // gitleaks:allow
  ]) {
    const f = fixture();
    f.platform.config = { platformOrigin };
    const original = f.platform.begin;
    f.platform.begin = async () => ({
      ...(await original()),
      verification_uri,
    });
    await login(f);
    assert.equal(f.broker.state, 'unreachable');
    assert.deepEqual(f.opened, []);
    await f.broker.close();
  }
});

test('device authorization rejects absent or untrusted verification URI and never falls back to the complete URI', async () => {
  for (const verification_uri of [
    undefined,
    'file:///device',
    'javascript:void(0)',
    'https://other.example.com/device',
    'https://example.com/device?code=test',
    'https://example.com/device#code',
    'https://user@example.com/device',
  ]) {
    const f = fixture();
    const begin = f.platform.begin;
    f.platform.begin = async () => ({
      ...(await begin()),
      verification_uri,
      verification_uri_complete: 'https://example.com/device?user_code=test',
    });
    await login(f);
    assert.equal(f.broker.state, 'unreachable');
    assert.deepEqual(f.opened, []);
    assert.equal(f.broker.record.tokens, undefined);
    await f.broker.close();
  }
  const f = fixture();
  const begin = f.platform.begin;
  f.platform.begin = async () => ({
    ...(await begin()),
    verification_uri_complete: 'https://other.example.com/device',
  });
  await login(f);
  assert.deepEqual(f.opened, []);
  await f.broker.close();
});
test('pending and slow_down are bounded, no workspace endpoint is called', async () => {
  let attempts = 0;
  const f = fixture({
    poll: async () => {
      if (++attempts === 1)
        throw new PlatformError(400, 'authorization_pending');
      if (attempts === 2) throw new PlatformError(400, 'slow_down');
      return f.tokens;
    },
  });
  const waits = [];
  f.broker.wait = async (ms) => {
    waits.push(ms);
  };
  await login(f);
  assert.deepEqual(waits, [5000, 5000, 10000]);
  assert.equal(f.broker.state, 'authenticated');
  await f.broker.close();
});
test('cancel after token request discards and revokes late credential', async () => {
  let release, entered;
  const polled = new Promise((resolve) => {
    entered = resolve;
  });
  const f = fixture({
    poll: () => {
      entered();
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  f.broker.begin(OWNER);
  await polled;
  f.broker.cancel();
  release(f.tokens);
  await Promise.all([...f.broker.inflight]);
  assert.equal(f.broker.state, 'signed_out');
  assert.equal(f.broker.record.tokens, undefined);
  assert.deepEqual(
    new Set(f.revoked),
    new Set([f.tokens.access_token, f.tokens.refresh_token]),
  );
  await f.broker.close();
});
test('cancel cannot affect another window; skip cannot revoke current authenticated identity', async () => {
  const f = fixture();
  f.broker.begin(OWNER);
  await assert.rejects(
    f.broker.command(command(f.broker, 'cancel_login'), OTHER),
    /common.conflict/,
  );
  await Promise.all([...f.broker.inflight]);
  await assert.rejects(
    f.broker.pageCommand(command(f.broker, 'skip_login'), OWNER),
    /common.conflict/,
  );
  assert.equal(f.broker.state, 'authenticated');
  await f.broker.close();
});
test('logout stops local access before remote revoke; durable outbox survives failure and requires manual login', async () => {
  const f = fixture();
  await login(f);
  f.platform.revoke = async () => {
    throw new Error('offline');
  };
  const logout = f.broker.logout();
  assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  await logout;
  await Promise.all([...f.broker.inflight]);
  assert.equal(f.saved.at(-1).manualLoginRequired, true);
  assert.equal(f.saved.at(-1).revocations.length, 2);
  assert.equal(f.broker.snapshot().reason, 'user_logout');
  const revocations = f.logs.filter(
    (event) => event.stage === 'session_revoke',
  );
  assert.ok(revocations.some((event) => event.result === 'committed'));
  assert.ok(
    revocations.every((event) => event.tenantId === f.identity.tenantId),
  );
  f.platform.revoke = async (token) => {
    f.revoked.push(token);
  };
  await f.broker.check();
  assert.equal(f.broker.record.revocations.length, 0);
  assert.equal(f.broker.snapshot().state, 'signed_out');
  assert.ok(
    f.logs.some(
      (event) =>
        event.stage === 'session_revoke' && event.result === 'propagated',
    ),
  );
  await f.broker.close();
});
function clockedFixture() {
  const f = fixture();
  let wall = Date.now(),
    mono = 0;
  f.broker.now = () => wall;
  f.broker.mono = () => mono;
  f.advance = (ms) => {
    wall += ms;
    mono += ms;
  };
  f.jumpWall = (ms) => {
    wall += ms;
  };
  return f;
}

test('wake health probe waits briefly, backs off after timeout and recovers without an offline event', async (t) => {
  const f = clockedFixture();
  t.after(() => f.broker.close());
  await login(f);
  const profile = f.platform.profile;
  const events = [];
  const waits = [];
  let probes = 0;
  f.broker.on('changed', ({ state }) => events.push(state));
  f.broker.wait = async (ms) => waits.push(ms);
  f.platform.refresh = async () => assert.fail('wake forced token rotation');
  f.platform.profile = async () => {
    probes++;
    throw Object.assign(new Error('network timeout'), { name: 'TimeoutError' });
  };
  f.jumpWall(45000);
  await f.broker.pollHealth(true);
  assert.equal(waits.length, 1);
  assert.ok(
    waits[0] >= 2000 && waits[0] < 5000,
    'allow routes to settle and stagger wake probes',
  );
  assert.equal(f.broker.linkHealth.state, 'degraded');
  assert.equal(f.broker.snapshot().state, 'authenticated');
  f.advance(15000);
  await f.broker.pollHealth();
  f.advance(15000);
  await f.broker.pollHealth();
  assert.equal(probes, 2);
  f.advance(15000);
  f.platform.profile = profile;
  await f.broker.pollHealth();
  assert.equal(f.broker.linkHealth.state, 'healthy');
  assert.deepEqual(events, []);
});

test('a wake probe reusing the verified token cannot extend its monotonic deadline on wall clock rollback', async (t) => {
  const f = clockedFixture();
  t.after(() => f.broker.close());
  await login(f);
  const deadline = f.broker.tokenMonoUntil;
  f.advance(30000);
  f.jumpWall(-90000);
  await f.broker.pollHealth(true);
  assert.equal(f.broker.tokenMonoUntil, deadline);
});

test('grace expiry fences while in-flight and restores authenticated once the verified profile succeeds', async (t) => {
  const f = clockedFixture();
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  t.after(async () => {
    reply.resolve({ identity: f.identity });
    await f.broker.close();
  });
  await login(f);
  f.platform.profile = async () => {
    throw new PlatformError(503, 'common.unavailable');
  };
  await f.broker.check();
  f.advance(119999);
  f.platform.profile = () => {
    entered.resolve();
    return reply.promise;
  };
  const inFlight = f.broker.check();
  await entered.promise;
  assert.equal(f.broker.snapshot().state, 'authenticated');
  f.advance(1);
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  reply.resolve({ identity: f.identity });
  await inFlight;
  assert.equal(f.broker.snapshot().state, 'authenticated');
});

test('the grace timer publishes offline and a late verified rotation immediately restores authenticated', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = clockedFixture();
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const next = {
    ...f.tokens,
    access_token: randomUUID(),
    refresh_token: randomUUID(),
  };
  t.after(async () => {
    reply.resolve(next);
    await f.broker.close();
  });
  await login(f);
  const states = [];
  f.broker.on('changed', ({ state }) => states.push(state));
  f.platform.profile = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connection reset'), {
        code: 'ECONNRESET',
      }),
    });
  };
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  f.platform.refresh = () => {
    entered.resolve();
    return reply.promise;
  };
  const inFlight = f.broker.check(true);
  await entered.promise;
  f.advance(120000);
  t.mock.timers.tick(120000);
  assert.deepEqual(states, ['unreachable']);
  f.platform.profile = async () => ({ identity: f.identity });
  reply.resolve(next);
  await inFlight;
  assert.equal(f.saved.at(-1).tokens.refresh_token, next.refresh_token);
  assert.equal(f.saved.at(-1).tokens.access_token, next.access_token);
  assert.deepEqual(states, ['unreachable', 'authenticated']);
});

test('production profile responses preserve the HTTP classification when the body is unusable', async (t) => {
  const oversized = 'x'.repeat(2097153);
  for (const [label, status, body] of [
    ['503 with JSON null', 503, 'null'],
    ['503 with an oversized body', 503, oversized],
    ['408 with malformed JSON', 408, '{'],
    ['429 with an oversized body', 429, oversized],
    ['200 with an invalid profile', 200, '{}'],
  ]) {
    await t.test(label, async (t) => {
      const f = clockedFixture();
      t.after(() => f.broker.close());
      await login(f);
      const platform = createPlatform(
        trustedConfig(f.platform.config),
        async (url) => {
          assert.equal(new URL(url).pathname, '/api/iam/v1/me/device-session');
          return new Response(body, { status });
        },
      );
      f.platform.profile = platform.profile;
      await f.broker.pollHealth(true);
      if (status === 200) {
        assert.equal(f.broker.snapshot().state, 'unreachable');
        assert.throws(() => f.broker.guard(), /common.unauthenticated/);
      } else {
        assert.equal(f.broker.linkHealth.state, 'degraded');
        assert.equal(f.broker.snapshot().state, 'authenticated');
        assert.doesNotThrow(() => f.broker.guard());
      }
    });
  }
});

test('deterministic profile failures bypass the network grace on wake and during ordinary health checks', async (t) => {
  for (const [wake, failure] of [
    [true, () => requireValid('StandardDeviceIdentity', {})],
    [false, () => requireValid('StandardDeviceIdentity', {})],
    [
      true,
      () => {
        throw new TypeError('invalid profile shape');
      },
    ],
    [
      false,
      () => {
        throw new PlatformError(200, 'common.unavailable');
      },
    ],
  ]) {
    const f = clockedFixture();
    t.after(() => f.broker.close());
    await login(f);
    f.platform.profile = async () => failure();
    if (wake) await f.broker.pollHealth(true);
    else await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'unreachable');
    assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  }
});

test('wake settling is cancelled on logout and close before any probe starts', async (t) => {
  for (const action of ['logout', 'close']) {
    const f = clockedFixture();
    await login(f);
    const wait = Promise.withResolvers();
    let pendingSignal;
    f.broker.wait = (_ms, _value, { signal }) => {
      pendingSignal = signal;
      signal?.addEventListener('abort', () => wait.reject(signal.reason), {
        once: true,
      });
      return wait.promise;
    };
    f.platform.profile = async () => assert.fail('stale wake probe ran');
    const pending = f.broker.pollHealth(true);
    t.after(async () => {
      wait.resolve();
      await pending;
      if (action !== 'close') await f.broker.close();
    });
    await f.broker[action]();
    assert.equal(pendingSignal?.aborted, true, action);
    await pending;
  }
});

test('wake outage expires at the monotonic grace boundary but credential rejection skips it', async (t) => {
  for (const code of [undefined, 'invalid_token', 'iam.member_disabled']) {
    await t.test(code ?? 'grace expires', async (t) => {
      const f = clockedFixture();
      t.after(() => f.broker.close());
      await login(f);
      f.platform.profile = async () => {
        if (!code)
          throw Object.assign(new Error('network timeout'), {
            name: 'TimeoutError',
          });
        throw new PlatformError(code === 'invalid_token' ? 401 : 403, code);
      };
      await f.broker.pollHealth(true);
      if (code) {
        assert.equal(f.broker.snapshot().state, 'revoked');
        assert.equal(f.broker.record.tokens, undefined);
        assert.notEqual(f.broker.linkHealth.state, 'degraded');
      } else {
        f.advance(119999);
        await f.broker.pollHealth();
        assert.equal(f.broker.snapshot().state, 'authenticated');
        f.advance(1);
        await f.broker.pollHealth();
        assert.equal(f.broker.linkHealth.state, 'unreachable');
        assert.equal(f.broker.snapshot().state, 'unreachable');
      }
      assert.throws(() => f.broker.guard(), /common.unauthenticated/);
    });
  }
});

test('transient failure grace lasts 120 seconds despite repeated 15-second probes, then source disable revokes', async () => {
  const f = clockedFixture();
  await login(f);
  const revision = f.broker.revision;
  const identity = f.broker.snapshot().identity;
  f.platform.profile = async () => {
    throw new PlatformError(503, 'common.unavailable');
  };
  for (let elapsed = 0; elapsed < 120000; elapsed += 15000) {
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'authenticated', `${elapsed}ms`);
    assert.equal(f.broker.revision, revision);
    assert.deepEqual(f.broker.snapshot().identity, identity);
    assert.ok(f.broker.guard());
    f.advance(15000);
  }
  assert.equal(f.broker.linkHealth.failures, 8);
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  f.platform.refresh = async () => {
    throw new PlatformError(403, 'iam.provider_disabled');
  };
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'revoked');
  assert.equal(f.broker.snapshot().reason, 'source_disabled');
  assert.equal(f.broker.snapshot().identity, undefined);
  await f.broker.close();
});
test('background checks keep the last unused grant throughout an IAM suspension and restore the same device', async (t) => {
  const f = clockedFixture();
  t.after(() => f.broker.close());
  await login(f);
  const identity = f.broker.snapshot().identity;
  const profile = f.platform.profile;
  const refresh = f.platform.refresh;
  const unavailable = () => {
    throw new PlatformError(503, 'common.unavailable');
  };
  f.platform.profile = unavailable;
  await f.broker.check();
  f.advance(120000);
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
  f.platform.refresh = (grant) => {
    assert.equal(grant, f.tokens.refresh_token);
    return unavailable();
  };
  for (let i = 0; i < 4; i++) await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.equal(f.saved.at(-1).tokens.refresh_token, f.tokens.refresh_token);
  f.platform.profile = profile;
  f.platform.refresh = refresh;
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.deepEqual(f.broker.snapshot().identity, identity);
  assert.equal(f.opened.length, 1);
});
test('keepalive transient failure counter resets on recovery and never delays explicit revocation', async () => {
  const f = fixture();
  await login(f);
  const originalProfile = f.platform.profile;
  f.platform.profile = async () => {
    throw new PlatformError(503, 'common.unavailable');
  };
  await f.broker.check();
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  // One healthy check resets the grace counter.
  f.platform.profile = originalProfile;
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.broker.linkHealth.state, 'healthy');
  // Explicit rejection revokes immediately even on the first failure.
  f.platform.profile = async () => {
    throw new PlatformError(403, 'iam.member_disabled');
  };
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'revoked');
  assert.equal(f.broker.snapshot().reason, 'member_disabled');
  await f.broker.close();
});
test('grace uses monotonic time, includes 119999ms, and starts afresh after recovery', async (t) => {
  const f = clockedFixture();
  t.after(() => f.broker.close());
  await login(f);
  const profile = f.platform.profile;
  const offline = async () => {
    throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
  };
  f.platform.profile = offline;
  await f.broker.check();
  f.advance(119999);
  // Wall-clock rollback must not extend the monotonic outage deadline.
  f.jumpWall(-60000);
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  f.platform.profile = profile;
  await f.broker.check();
  assert.equal(f.broker.linkHealth.state, 'healthy');
  assert.equal(f.broker.linkHealth.since, undefined);
  f.platform.profile = offline;
  await f.broker.check();
  f.advance(119999);
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  f.advance(1);
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
});

test('active grace never masks explicit rejection, expiry, logout, or forced refresh failure', async (t) => {
  for (const boundary of [
    'revoked',
    'wall expiry',
    'monotonic expiry',
    'logout',
    'forced refresh',
  ]) {
    await t.test(boundary, async (t) => {
      const f = clockedFixture();
      t.after(() => f.broker.close());
      await login(f);
      f.platform.profile = async () => {
        throw Object.assign(new Error('connection reset'), {
          code: 'ECONNRESET',
        });
      };
      await f.broker.check();
      f.advance(15000);
      assert.equal(f.broker.snapshot().state, 'authenticated');
      if (boundary === 'revoked') {
        f.platform.profile = async () => {
          throw new PlatformError(401, 'invalid_token');
        };
        await f.broker.check();
        assert.equal(f.broker.snapshot().state, 'revoked');
        assert.equal(f.broker.record.tokens, undefined);
      } else if (boundary === 'wall expiry') {
        f.jumpWall(f.broker.tokenUntil - f.broker.now());
        assert.equal(f.broker.snapshot().reason, 'expired');
      } else if (boundary === 'monotonic expiry') {
        f.broker.tokenMonoUntil = f.broker.mono();
        assert.equal(f.broker.snapshot().reason, 'expired');
      } else if (boundary === 'logout') {
        const logout = f.broker.logout();
        assert.equal(f.broker.snapshot().state, 'signed_out');
        await logout;
      } else {
        f.platform.refresh = async () => {
          throw Object.assign(new Error('connection reset'), {
            code: 'ECONNRESET',
          });
        };
        await f.broker.check(true);
        assert.equal(f.broker.snapshot().state, 'unreachable');
      }
      assert.throws(() => f.broker.guard(), /common.unauthenticated/);
    });
  }
});

test('ordinary refresh rotation persistence failure bypasses an active network grace', async (t) => {
  const f = clockedFixture();
  t.after(() => f.broker.close());
  await login(f);
  const profile = f.platform.profile;
  f.platform.profile = async () => {
    throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
  };
  await f.broker.check();
  f.advance(15000);
  f.platform.profile = profile;
  // Enter the normal refresh margin without expiring the existing credential.
  f.broker.tokenUntil = f.broker.now() + 90000;
  const next = { ...f.tokens, refresh_token: randomUUID() };
  f.platform.refresh = async () => next;
  const save = f.vault.save;
  f.vault.save = async () => {
    throw new Error('disk unavailable');
  };
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.equal(f.broker.uncommittedRotation, f.broker.record.tokens);
  assert.equal(f.broker.record.tokens.refresh_token, next.refresh_token);
  assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  f.vault.save = save;
  await f.broker.save();
});

test('post-rotation platform failure keeps only the successor grant and revalidates after restart without replay', async () => {
  const f = fixture();
  const tokens = () => ({
    ...f.tokens,
    access_token: randomUUID(),
    refresh_token: randomUUID(),
  });
  const second = tokens();
  const third = tokens();
  const refreshed = [];
  const profile = f.platform.profile;
  await login(f);
  f.platform.refresh = async (token) => {
    refreshed.push(token);
    if (token === f.tokens.refresh_token && refreshed.length === 1)
      return second;
    if (token === second.refresh_token) return third;
    throw new PlatformError(400, 'invalid_grant');
  };
  f.platform.profile = async () => {
    throw new PlatformError(403, 'common.unavailable');
  };
  await f.broker.check(true);
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.throws(() => f.broker.guard(), /common.unauthenticated/);
  assert.equal(f.saved.at(-1).manualLoginRequired, false);
  assert.equal(f.saved.at(-1).tokens.refresh_token, second.refresh_token);
  assert.equal(f.saved.at(-1).tokens.access_token, f.tokens.access_token);
  assert.equal(f.revoked.length, 0);
  await f.broker.close();

  const config = f.platform.config;
  f.platform.config = {
    ...config,
    issuer: 'https://example.com/different-issuer',
  };
  const restart = () =>
    new Broker({
      platform: f.platform,
      vault: f.vault,
      openBrowser: async () => {},
    }).initialize();
  const foreign = await restart();
  assert.equal(foreign.snapshot().state, 'signed_out');
  assert.equal(refreshed.length, 1);
  await foreign.close();

  f.platform.config = config;
  f.platform.profile = profile;
  const sameInstallation = await restart();
  assert.equal(sameInstallation.snapshot().state, 'authenticated');
  assert.deepEqual(refreshed, [f.tokens.refresh_token, second.refresh_token]);
  assert.equal(f.saved.at(-1).tokens.access_token, third.access_token);
  await sameInstallation.close();
});

test('rotation checkpoint write failure does not retry a spent grant', async () => {
  const f = fixture();
  await login(f);
  const second = { ...f.tokens, refresh_token: randomUUID() };
  const refreshed = [];
  f.platform.refresh = async (token) => {
    refreshed.push(token);
    return second;
  };
  const save = f.vault.save;
  f.vault.save = async () => {
    throw new Error('synthetic disk failure');
  };
  await f.broker.check(true);
  await f.broker.check(true);
  assert.deepEqual(refreshed, [f.tokens.refresh_token]);
  assert.equal(f.broker.snapshot().state, 'unreachable');
  f.vault.save = save;
  await f.broker.check(true);
  assert.deepEqual(refreshed, [f.tokens.refresh_token, second.refresh_token]);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  await f.broker.close();
});

test('an audience exchange checkpoints the shared grant before validation can fail', async () => {
  const f = fixture();
  await login(f);
  const next = {
    ...f.tokens,
    access_token: randomUUID(),
    refresh_token: randomUUID(),
  };
  f.platform.audience = async (
    refreshToken,
    _claims,
    _audience,
    _clientId,
    checkpoint,
  ) => {
    assert.equal(refreshToken, f.tokens.refresh_token);
    await checkpoint(next);
    throw new Error('synthetic JWKS outage');
  };
  await assert.rejects(
    f.broker.tokenFor('auriga.ai-gateway', f.broker.guard()),
    /JWKS outage/,
  );
  assert.equal(f.saved.at(-1).tokens.refresh_token, next.refresh_token);
  assert.equal(f.saved.at(-1).tokens.access_token, f.tokens.access_token);
  assert.equal(
    await f.broker.tokenFor('auriga', f.broker.guard()),
    f.tokens.access_token,
  );
  f.platform.refresh = async (refreshToken) => {
    assert.equal(refreshToken, next.refresh_token);
    return next;
  };
  await f.broker.check(true);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  await f.broker.close();
});

test('logout during rotation validation clears and revokes the checkpoint', async () => {
  const f = fixture();
  await login(f);
  const second = { ...f.tokens, refresh_token: randomUUID() };
  f.platform.refresh = async () => second;
  let entered, release;
  const verifying = new Promise((resolve) => {
    entered = resolve;
  });
  f.platform.profile = () => {
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const check = f.broker.check(true);
  await verifying;
  assert.equal(f.saved.at(-1).tokens.refresh_token, second.refresh_token);
  await f.broker.logout();
  release({ identity: f.identity });
  await check;
  await Promise.all([...f.broker.inflight]);
  assert.equal(f.broker.snapshot().state, 'signed_out');
  assert.equal(f.saved.at(-1).tokens, undefined);
  assert.equal(f.saved.at(-1).manualLoginRequired, true);
  assert.ok(f.revoked.includes(second.refresh_token));
  await f.broker.close();
});

test('informational department absence does not revoke; latest enterprise material is read each time and fenced on logout', async () => {
  const f = fixture();
  await login(f);
  const first = await f.broker.enterprise(),
    second = await f.broker.enterprise();
  assert.notEqual(first.token, second.token);
  let release;
  f.platform.enterprise = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = f.broker.enterprise();
  await f.broker.logout();
  release(second);
  await assert.rejects(pending);
  await f.broker.close();
});
test('command ids are idempotent, owner/content conflicts fail, snapshot discovery is read-only', async () => {
  const f = fixture();
  const cmd = command(f.broker, 'snapshot');
  assert.deepEqual(
    await f.broker.command(cmd, OWNER),
    await f.broker.command(cmd, OWNER),
  );
  await assert.rejects(
    f.broker.command({ ...cmd, action: 'logout' }, OWNER),
    /common.conflict/,
  );
  await assert.rejects(f.broker.command(cmd, OTHER), /common.conflict/);
  await assert.rejects(
    f.broker.command(
      {
        ...command(f.broker, 'logout'),
        shellEpoch: '00000000-0000-0000-0000-000000000000',
      },
      OWNER,
    ),
    /common.conflict/,
  );
  await f.broker.close();
});
test('expired monotonic credential cannot become usable by rolling wall clock back', async () => {
  const f = fixture();
  let mono = 0;
  f.broker.mono = () => mono;
  await login(f);
  const until = f.broker.tokenMonoUntil;
  f.broker.now = () => Date.now() - 86400000;
  mono = until;
  assert.equal(f.broker.snapshot().state, 'reauth_required');
  assert.throws(() => f.broker.guard());
  await f.broker.close();
});

test('prefilled authorization is bound to this grant and published only to its owner', async () => {
  const f = fixture();
  let release;
  f.broker.wait = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const own = [],
    foreign = [];
  const stop = f.broker.subscribe(command(f.broker, 'subscribe'), OWNER, (e) =>
    own.push(e.snapshot),
  );
  const stopOther = f.broker.subscribe(
    command(f.broker, 'subscribe'),
    OTHER,
    (e) => foreign.push(e.snapshot),
  );
  await f.broker.command(command(f.broker, 'open_login'), OWNER);
  await new Promise((resolve) => setImmediate(resolve));
  const display = f.broker.snapshot(OWNER).deviceAttempt;
  assert.equal(
    new URL(f.opened[0]).pathname,
    '/device/' + display.userCode.replaceAll('-', ''),
  );
  assert.equal(own.at(-1).deviceAttempt.userCode, display.userCode);
  assert.ok(foreign.every((s) => !s.deviceAttempt));
  stop();
  stopOther();
  release();
  await Promise.all([...f.broker.inflight]);
  assert.equal(f.broker.snapshot(OWNER).deviceAttempt, undefined);
  await f.broker.close();
});
test('platform rejection reports code and correlation without claiming network failure', async () => {
  const correlationId = '11111111-2222-4333-8444-555555555555';
  const f = fixture({
    begin: async () => {
      throw Object.assign(new PlatformError(401, 'invalid_client'), {
        correlationId,
      });
    },
  });
  await login(f);
  assert.equal(f.broker.state, 'signed_out');
  assert.equal(f.broker.snapshot().reason, 'platform_rejected');
  assert.deepEqual(f.broker.snapshot().loginError, {
    code: 'invalid_client',
    correlationId,
  });
  assert.ok(
    f.logs.some(
      (e) => e.code === 'invalid_client' && e.correlationId === correlationId,
    ),
  );
  f.broker.cancel();
  assert.equal(f.broker.snapshot().loginError, undefined);
  await f.broker.close();
});
test('device expiry and rejection are terminal while transport failure is offline', async () => {
  for (const [error, state, reason] of [
    [new PlatformError(400, 'expired_token'), 'reauth_required', 'expired'],
    [new PlatformError(400, 'access_denied'), 'signed_out', 'login_denied'],
    [new TypeError('fetch failed'), 'unreachable', 'offline'],
  ]) {
    const f = fixture({
      poll: async () => {
        throw error;
      },
    });
    await login(f);
    assert.equal(f.broker.state, state);
    assert.equal(f.broker.snapshot().reason, reason);
    await f.broker.close();
  }
});

test('complete URI must match origin, route and exact grant code without extra parameters', async () => {
  for (const uri of [
    'https://other.example.com/device?user_code=BCDF-GHJK',
    'https://example.com/device?user_code=BCDF-GHJK',
    'https://example.com/device?user_code=BCDF-GHJK&user_code=BCDF-GHJK',
    'https://example.com/device?user_code=BCDF-GHJK#bad',
    'https://example.com/other?user_code=BCDF-GHJK',
    'https://user@example.com/device?user_code=BCDF-GHJK',
  ]) {
    const f = fixture();
    const begin = f.platform.begin;
    f.platform.begin = async () => ({
      ...(await begin()),
      verification_uri_complete: uri,
    });
    await login(f);
    assert.deepEqual(f.opened, []);
    assert.equal(f.broker.record.tokens, undefined);
    await f.broker.close();
  }
});
test('a valid complete URI and manual login preserve prefill and require confirmation', async () => {
  const f = fixture();
  const begin = f.platform.begin;
  f.platform.begin = async () => {
    const grant = await begin();
    return {
      ...grant,
      verification_uri_complete:
        grant.verification_uri + '?user_code=' + grant.user_code,
    };
  };
  f.broker.record.manualLoginRequired = true;
  await login(f);
  assert.equal(new URL(f.opened[0]).searchParams.get('mode'), 'manual');
  assert.match(new URL(f.opened[0]).pathname, /^\/device\/[A-Z]{8}$/);
  await f.broker.close();
});

test('AggregateError and fetch TypeError keep authenticated during keepalive grace', async () => {
  for (const err of [
    Object.assign(new TypeError('fetch failed'), {
      cause: new AggregateError([
        Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      ]),
    }),
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('closed'), { code: 'UND_ERR_CLOSED' }),
    }),
    new TypeError('fetch failed'),
  ]) {
    const f = fixture();
    await login(f);
    assert.equal(f.broker.state, 'authenticated');
    f.platform.profile = async () => {
      throw err;
    };
    await f.broker.check();
    assert.equal(f.broker.state, 'authenticated');
    assert.equal(f.broker.linkHealth.state, 'degraded');
    await f.broker.close();
  }
});

test('subscribe pushes heartbeat snapshots every 10s well before the 30s lease expires', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture();
  await login(f);
  const pushed = [];
  const snap = f.broker.snapshot();
  const stop = f.broker.subscribe(
    {
      protocolVersion: 1,
      requestId: randomUUID(),
      shellEpoch: snap.shellEpoch,
      expectedRevision: snap.revision,
      action: 'subscribe',
    },
    'owner-1',
    (event) => pushed.push(event),
  );
  assert.equal(pushed.length, 1);
  t.mock.timers.tick(10000);
  assert.equal(pushed.length, 2);
  t.mock.timers.tick(10000);
  assert.equal(pushed.length, 3);
  stop();
  await f.broker.close();
});
