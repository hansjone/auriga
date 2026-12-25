import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Broker } from '../broker.mjs';
import { fixture, command, OWNER, OTHER } from './fixtures.mjs';
import { redact } from '../diagnostics.mjs';

for (const jitter of [0, 0.999999])
  test(
    'local proof lease respects keepalive and outage backoff at jitter ' +
      jitter,
    async (t) => {
      t.mock.method(Math, 'random', () => jitter);
      const f = setup();
      t.after(() => f.broker.close());
      let elapsed = 0,
        profiles = 0,
        rotations = 0,
        down = false;
      const start = Date.now();
      f.broker.now = () => start + elapsed;
      f.broker.mono = () => elapsed;
      await f.publish();
      await f.broker.check();
      const { profile, verifyDevice } = f.platform;
      const successor = {
        ...f.tokens,
        access_token: randomUUID(),
        refresh_token: randomUUID(),
      };
      f.platform.verifyDevice = async (token, ...args) => {
        const claims = await verifyDevice(token, ...args);
        return token === successor.access_token
          ? { ...claims, exp: Math.floor(f.broker.now() / 1000) + 600 }
          : claims;
      };
      const unavailable = () => {
        throw Object.assign(new Error('offline'), { status: 503 });
      };
      f.platform.profile = async (...args) => {
        profiles++;
        return down ? unavailable() : profile(...args);
      };
      f.platform.refresh = async (grant) => {
        rotations++;
        assert.equal(grant, f.tokens.refresh_token);
        return down ? unavailable() : successor;
      };
      const renew = async () => {
        await f.publish();
        await Promise.all([...f.broker.inflight]);
        assert.equal(f.broker.liveLocalSource(OWNER), true);
      };
      for (elapsed = 5000; elapsed <= 180000; elapsed += 5000) {
        if (elapsed % 20000 === 0) await renew();
        if (elapsed % 15000 === 0) await f.broker.pollHealth();
      }
      assert.equal(profiles, 1);
      down = true;
      await f.broker.check();
      await renew();
      await f.broker.pollHealth();
      assert.equal(profiles, 2);
      elapsed += 120000;
      await f.broker.pollHealth();
      assert.equal(f.broker.state, 'unreachable');
      await f.broker.pollHealth();
      assert.equal(rotations, 1);
      await renew();
      await f.broker.pollHealth();
      assert.equal(rotations, 1);
      for (const cap of [15000, 30000, 60000, 120000, 120000]) {
        const deadline = f.broker.linkHealth.retryAt;
        assert.equal(deadline - elapsed, Math.floor(cap * (0.5 + jitter / 2)));
        const before = rotations;
        elapsed = deadline - 1;
        await renew();
        await f.broker.pollHealth();
        assert.equal(rotations, before);
        elapsed++;
        await f.broker.pollHealth();
        assert.equal(rotations, before + 1);
      }
      down = false;
      await f.broker.pollHealth(true);
      assert.equal(rotations, 7);
      assert.equal(f.broker.state, 'authenticated');
      assert.equal(
        f.broker.record.tokens.refresh_token,
        successor.refresh_token,
      );
      assert.ok(f.broker.tokenUntil > f.broker.now());
      assert.equal(f.broker.linkHealth.retryAt, undefined);
    },
  );

function setup() {
  const f = fixture();
  const requests = [];
  let fail,
    mfa = false,
    exchange = 0;
  const transactionId = randomUUID(),
    id = randomUUID();
  f.platform.config.nativeClientId = 'auriga-dsh-native';
  f.platform.loginSession =
    () =>
    async (path, options = {}) => {
      requests.push({ path, ...options });
      if (fail) throw fail;
      if (options.method === 'DELETE') return {};
      if (path.endsWith('/providers'))
        return {
          items: [
            {
              id: f.identity.providerId,
              connectorType: 'uac',
              displayName: { en: 'UAC' },
            },
          ],
        };
      if (path.endsWith('/challenges'))
        return {
          id,
          transactionId,
          state: 'verified',
          expiresAt: new Date(Date.now() + 120000).toISOString(),
          nativeDevice: {
            deviceCode: 'synthetic-code',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
          },
        };
      if (path.endsWith('/complete'))
        return {
          transactionId,
          state: mfa ? 'additional_step_required' : 'authenticated',
        };
      if (path.endsWith('/advance')) mfa = false;
      return {
        id: transactionId,
        status: mfa ? 'pending' : 'completed',
        step: mfa
          ? {
              type: 'form',
              formId: 'platform_totp',
              fields: [{ name: 'otp', kind: 'otp', required: true }],
            }
          : { type: 'complete', redirectTo: '/' },
      };
    };
  f.platform.nativePoll = async () => {
    exchange++;
    return { ...f.tokens, client_id: 'auriga-dsh-native' };
  };
  const credential = {
    generation: randomUUID(),
    empNo: '001Ab',
    token: 'synthetic-uac-secret',
  };
  const publish = (value = credential) => f.broker.localUac(value, OWNER);
  return {
    ...f,
    requests,
    credential,
    publish,
    fail(value) {
      fail = value;
    },
    mfa() {
      mfa = true;
    },
    exchanges: () => exchange,
  };
}

test('local proof silently establishes one PKCE device and repeated checks reuse refresh', async () => {
  const f = setup();
  await f.publish();
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.exchanges(), 1);
  const started = f.logs.find(
    (r) => r.stage === 'device_authorization' && r.phase === 'start',
  );
  const completed = f.logs.find(
    (r) => r.result === 'success' && r.correlationId === started?.correlationId,
  );
  assert.equal(started.attempt, 1);
  assert.ok(completed.durationMs >= 0);
  const creation = f.requests.find((r) => r.path.endsWith('/challenges'));
  assert.equal(creation.body.uacProof.empNo, '001Ab');
  assert.equal(creation.body.uacProof.token, f.credential.token);
  assert.match(creation.body.uacProof.nonce, /^[\w-]{43}$/);
  assert.match(creation.body.nativeConnect.codeChallenge, /^[\w-]{43}$/);
  for (let i = 0; i < 5; i++) {
    await f.publish();
    await f.broker.check();
  }
  assert.equal(f.exchanges(), 1);
  for (const value of [f.saved, f.logs, f.broker.snapshot(), f.opened])
    assert.ok(!JSON.stringify(value).includes(f.credential.token));
  await f.broker.close();
});

test('committed HTTPS migration drops old grants and automatically exchanges a local UAC proof', async (t) => {
  const f = setup();
  const to = f.broker.issuer();
  const from = 'http://127.0.0.1:8080';
  const oldTokens = {
    access_token: 'old-access',
    refresh_token: 'old-refresh',
  };
  await f.vault.save({
    tokensIssuer: from,
    tokens: oldTokens,
    revocations: ['old-revocation'],
    manualLoginRequired: false,
  });
  f.platform.refresh = async () => assert.fail('old refresh submitted');
  f.platform.revoke = async () => assert.fail('old revocation submitted');
  f.platform.profile = async (token) => {
    assert.equal(token, f.tokens.access_token);
    return { identity: f.identity };
  };
  const start = async () =>
    new Broker({
      platform: f.platform,
      vault: f.vault,
      platformMigration: { from, to },
    }).initialize();
  const first = await start();
  assert.deepEqual(await f.vault.load(), {
    tokensIssuer: to,
    revocations: [],
    manualLoginRequired: false,
  });
  await first.close();

  // A restart before the first local proof preserves the verified transition.
  const migrated = await start();
  t.after(() => migrated.close());
  await migrated.localUac(f.credential, OWNER);
  await migrated.check();
  assert.equal(migrated.snapshot().state, 'authenticated');
  assert.equal(f.exchanges(), 1);
  const proofs = f.requests.filter((r) => r.path.endsWith('/challenges'));
  assert.equal(proofs.length, 1);
  assert.equal(proofs[0].body.uacProof.token, f.credential.token);
});

test('HTTPS migration preserves preexisting hard gates and cannot reopen an uncertain exchange', async (t) => {
  const from = 'http://127.0.0.1:8080';
  for (const caseName of [
    'unverified address',
    'old hard gate',
    'lost exchange',
  ]) {
    await t.test(caseName, async (t) => {
      const f = setup();
      const to = f.broker.issuer();
      await f.vault.save({
        tokensIssuer: from,
        tokens: { access_token: 'old-access', refresh_token: 'old-refresh' },
        revocations: ['old-revocation'],
        manualLoginRequired: caseName === 'old hard gate',
      });
      f.platform.refresh = async () => assert.fail('old refresh submitted');
      f.platform.revoke = async () => assert.fail('old revocation submitted');
      const start = async () =>
        new Broker({
          platform: f.platform,
          vault: f.vault,
          platformMigration:
            caseName === 'unverified address' ? undefined : { from, to },
        }).initialize();
      const migrated = await start();
      t.after(() => migrated.close());
      let exchanges = 0;
      f.platform.nativePoll = async () => {
        exchanges++;
        throw new Error('exchange response lost');
      };
      await migrated.localUac(f.credential, OWNER);
      await migrated.check();
      assert.equal(exchanges, caseName === 'lost exchange' ? 1 : 0);
      assert.equal(migrated.record.manualLoginRequired, true);
      await migrated.close();
      const restarted = await start();
      t.after(() => restarted.close());
      const requests = f.requests.length;
      await restarted.localUac(
        { ...f.credential, generation: randomUUID() },
        OWNER,
      );
      await restarted.check();
      assert.equal(f.requests.length, requests);
      assert.equal(restarted.record.tokens, undefined);
      assert.deepEqual(restarted.record.revocations, []);
    });
  }
});

test('explicit proof retry revalidates a resident session without admitting another device', async (t) => {
  const f = setup();
  t.after(() => f.broker.close());
  await f.publish();
  await f.broker.check();
  f.broker.transition('unreachable', 'offline');
  let refreshes = 0;
  f.platform.refresh = async () => {
    refreshes++;
    return f.tokens;
  };
  const reply = await f.broker.command(
    command(f.broker, 'retry_local_uac'),
    OWNER,
  );
  assert.equal(reply.snapshot.state, 'authenticated');
  assert.equal(refreshes, 1);
  assert.equal(f.exchanges(), 1);
});

test('MFA remains an explicit shared inline step and background checks cannot bypass it', async () => {
  const f = setup();
  f.mfa();
  await f.publish();
  await f.broker.check();
  assert.equal(
    f.broker.snapshot(OWNER).inlineLogin.step.formId,
    'platform_totp',
  );
  assert.equal(f.broker.snapshot(OWNER).localUacProof, true);
  await assert.rejects(
    f.broker.command(command(f.broker, 'retry_local_uac'), OTHER),
    /common.conflict/,
  );
  const joined = await f.broker.command(
    command(f.broker, 'retry_local_uac'),
    OWNER,
  );
  assert.equal(joined.snapshot.inlineLogin.step.formId, 'platform_totp');
  for (let i = 0; i < 4; i++) {
    await f.publish();
    await f.broker.check();
  }
  assert.equal(f.exchanges(), 0);
  assert.equal(
    f.requests.filter((r) => r.path.endsWith('/challenges')).length,
    1,
  );
  await f.broker.command(
    {
      ...command(f.broker, 'inline_advance'),
      input: {
        operation: 'submit',
        formId: 'platform_totp',
        values: { otp: '123456' },
      },
    },
    OWNER,
  );
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.exchanges(), 1);
  await f.broker.close();
});

test('offline and rate-limited attempts back off, single-flight and recover without losing local identity', async () => {
  for (const status of [undefined, 429]) {
    const f = setup();
    let elapsed = 0;
    f.broker.mono = () => elapsed;
    f.fail(
      Object.assign(new Error('synthetic failure'), {
        status,
        code: status ? 'common.rate_limited' : 'common.unavailable',
      }),
    );
    await f.publish();
    await f.broker.check();
    assert.equal(
      f.broker.snapshot().reason,
      status ? 'rate_limited' : 'offline',
    );
    assert.equal(f.broker.snapshot(OWNER).localUacProof, true);
    const before = f.requests.length;
    await f.broker.command(command(f.broker, 'retry_local_uac'), OWNER);
    await Promise.all(Array.from({ length: 8 }, () => f.broker.check()));
    assert.equal(f.requests.length, before);
    assert.equal(f.broker.localSource.credential.empNo, '001Ab');
    f.fail(undefined);
    elapsed = 10000;
    await f.publish();
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'authenticated');
    assert.equal(f.exchanges(), 1);
    await f.broker.close();
  }
});

test('lost create response reuses nonce, PKCE verifier and the exact credential proof', async () => {
  const f = setup();
  let elapsed = 0,
    lost = true;
  f.broker.mono = () => elapsed;
  const loginSession = f.platform.loginSession;
  f.platform.loginSession = (...args) => {
    const request = loginSession(...args);
    return async (path, options) => {
      const result = await request(path, options);
      if (path.endsWith('/challenges') && lost) {
        lost = false;
        throw new Error('lost synthetic response');
      }
      return result;
    };
  };
  await f.publish();
  await f.broker.check();
  assert.equal(f.exchanges(), 0);
  elapsed = 10000;
  await f.publish();
  await f.broker.check();
  const creations = f.requests.filter((r) => r.path.endsWith('/challenges'));
  assert.equal(creations.length, 2);
  assert.deepEqual(creations[0].body, creations[1].body);
  assert.equal(f.exchanges(), 1);
  await f.broker.close();
});

test('permanent proof rejection and disabled provider require user action without retry storms', async () => {
  for (const code of [
    'iam.uac_proof_rejected',
    'iam.uac_proof_subject_required',
    'iam.provider_disabled',
  ]) {
    const f = setup();
    f.fail(Object.assign(new Error('denied'), { status: 403, code }));
    await f.publish();
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'reauth_required');
    assert.equal(f.broker.snapshot().loginError.code, code);
    assert.equal(f.broker.record.manualLoginRequired, true);
    const before = f.requests.length;
    f.fail(undefined);
    for (let i = 0; i < 3; i++) {
      await f.publish();
      await f.broker.check();
    }
    assert.equal(f.requests.length, before);
    assert.equal(f.exchanges(), 0);
    await f.broker.close();
  }
});

test('a newly authenticated local generation recovers from an earlier proof rejection', async () => {
  const f = setup();
  const correlationId = randomUUID();
  const code = 'iam.uac_proof_subject_required';
  f.fail(
    Object.assign(new Error('synthetic private detail'), {
      status: 403,
      code,
      correlationId,
    }),
  );
  await f.publish();
  await f.broker.check();
  assert.equal(f.saved.at(-1).rejectedProofGeneration, f.credential.generation);
  assert.deepEqual(f.broker.snapshot().loginError, { code, correlationId });
  const entry = f.logs.map(redact).find((event) => event.code === code);
  assert.equal(entry.httpStatus, 403);
  assert.equal(entry.correlationId, correlationId);
  assert.doesNotMatch(JSON.stringify(f.logs), /synthetic private detail/);
  f.fail(undefined);
  await f.publish({ ...f.credential, generation: randomUUID() });
  await f.broker.check();
  assert.equal(f.exchanges(), 1);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.broker.snapshot().loginError, undefined);
  assert.equal(f.saved.at(-1).rejectedProofGeneration, undefined);
  await f.broker.close();
});

test('explicit retry repairs an old vault only for the live local credential owner', async () => {
  const f = setup();
  await f.vault.save({ manualLoginRequired: true, revocations: [] });
  await f.broker.initialize();
  await assert.rejects(
    f.broker.command(command(f.broker, 'retry_local_uac'), OWNER),
    /common.conflict/,
  );
  await f.publish();
  await f.broker.check();
  assert.equal(f.requests.length, 0);
  await assert.rejects(
    f.broker.command(command(f.broker, 'retry_local_uac'), OTHER),
    /common.conflict/,
  );
  const retry = command(f.broker, 'retry_local_uac');
  await assert.rejects(
    f.broker.pageCommand(retry, OWNER),
    /common.validation_failed/,
  );
  const response = await f.broker.command(retry, OWNER);
  assert.equal(response.snapshot.state, 'authenticating');
  await Promise.all(f.broker.inflight);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.exchanges(), 1);
  assert.deepEqual(await f.broker.command(retry, OWNER), response);
  assert.equal(f.exchanges(), 1);
  await f.broker.close();
});

test('a long transient proof outage backs off and recovers the same scanned identity without manual login', async () => {
  const f = setup();
  let elapsed = 0;
  f.broker.mono = () => elapsed;
  f.fail(
    Object.assign(new Error('limited'), {
      status: 429,
      code: 'iam.rate_limited',
    }),
  );
  for (let i = 0; i < 240; i++) {
    await f.publish();
    await f.broker.check();
    elapsed += 10000;
  }
  assert.ok(f.requests.length > 5 && f.requests.length < 20);
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.equal(f.broker.snapshot().reason, 'rate_limited');
  assert.equal(f.broker.record.manualLoginRequired, false);
  const revision = f.broker.revision;
  await f.publish();
  await f.broker.check();
  assert.equal(f.broker.revision, revision);
  f.fail(undefined);
  for (let i = 0; i < 32 && !f.exchanges(); i++) {
    elapsed += 10000;
    await f.publish();
    await f.broker.check();
  }
  assert.equal(f.exchanges(), 1);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  await f.broker.close();
});

test('a rotated local token supersedes an in-flight proof from the same scanned generation', async () => {
  const f = setup();
  const session = f.platform.loginSession;
  let started, release;
  const challenged = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.platform.loginSession = (...args) => {
    const request = session(...args);
    return async (path, options) => {
      if (
        path.endsWith('/challenges') &&
        options.body.uacProof.token === f.credential.token
      ) {
        started();
        await held;
      }
      return request(path, options);
    };
  };
  await f.publish();
  await challenged;
  const renewed = { ...f.credential, token: 'synthetic-renewed' };
  await f.publish(renewed);
  release();
  await f.broker.check();
  await f.broker.check();
  const proofs = f.requests
    .filter((r) => r.path.endsWith('/challenges'))
    .map((r) => r.body.uacProof.token);
  assert.deepEqual(proofs, [f.credential.token, renewed.token]);
  assert.equal(f.exchanges(), 1);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  await f.broker.close();
});

test('pre-exchange transaction expiry starts a new proof after backoff, without re-scanning', async () => {
  const f = setup();
  let elapsed = 0,
    stale = true;
  f.broker.mono = () => elapsed;
  const session = f.platform.loginSession;
  f.platform.loginSession = (...args) => {
    const request = session(...args);
    return async (path, options) => {
      if (path.endsWith('/complete') && stale) {
        stale = false;
        throw Object.assign(new Error('expired'), {
          status: 409,
          code: 'iam.login_tx_expired',
        });
      }
      return request(path, options);
    };
  };
  await f.publish();
  await f.broker.check();
  assert.equal(f.exchanges(), 0);
  elapsed += 10000;
  await f.publish();
  await f.broker.check();
  const bodies = f.requests
    .filter((r) => r.path.endsWith('/challenges'))
    .map((r) => r.body);
  assert.equal(bodies.length, 2);
  assert.notEqual(bodies[0].uacProof.nonce, bodies[1].uacProof.nonce);
  assert.notEqual(
    bodies[0].nativeConnect.codeChallenge,
    bodies[1].nativeConnect.codeChallenge,
  );
  assert.equal(f.exchanges(), 1);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  await f.broker.close();
});

test('an older generation-scoped retry gate is rechecked, while proven denials remain gated after restart', async () => {
  const f = setup();
  await f.vault.save({
    manualLoginRequired: true,
    proofFailureGeneration: f.credential.generation,
    revocations: [],
  });
  await f.broker.initialize();
  f.fail(
    Object.assign(new Error('proof denied'), {
      status: 401,
      code: 'iam.uac_proof_rejected',
    }),
  );
  await f.publish();
  await f.broker.check();
  assert.equal(f.requests.length, 1);
  assert.equal(f.broker.snapshot().state, 'reauth_required');
  await f.broker.close();
  const { Broker } = await import('../broker.mjs');
  const next = await new Broker({
    platform: f.platform,
    vault: f.vault,
    openBrowser: async () => {},
  }).initialize();
  f.fail(undefined);
  await next.localUac(f.credential, OWNER);
  await next.check();
  assert.equal(f.requests.length, 1);
  assert.equal(f.exchanges(), 0);
  await next.close();
});

test('lost single-use exchange response persists a recovery gate across broker restarts', async () => {
  const f = setup();
  f.platform.nativePoll = async () => {
    assert.equal(f.saved.at(-1).manualLoginRequired, true);
    throw new Error('lost synthetic token response');
  };
  await f.publish();
  await f.broker.check();
  assert.equal(f.broker.record.manualLoginRequired, true);
  assert.equal(f.broker.snapshot().state, 'reauth_required');
  const { Broker } = await import('../broker.mjs');
  const next = await new Broker({
    platform: f.platform,
    vault: f.vault,
    openBrowser: async () => {},
  }).initialize();
  const before = f.requests.length;
  await next.localUac(f.credential, OWNER);
  await next.check();
  assert.equal(f.requests.length, before);
  assert.equal(next.record.tokens, undefined);
  await f.broker.close();
  await next.close();
});

test('current local login automatically reconnects after logout, including an older vault', async () => {
  for (const legacy of [false, true]) {
    const f = setup();
    await f.publish();
    await f.broker.check();
    await f.publish(null);
    await f.broker.logout();
    await f.broker.close();
    if (legacy) {
      const record = await f.vault.load();
      delete record.allowAutomaticProof;
      await f.vault.save(record);
    }
    const { Broker } = await import('../broker.mjs');
    const restarted = await new Broker({
      platform: f.platform,
      vault: f.vault,
      openBrowser: async () => {},
    }).initialize();
    try {
      await restarted.check();
      assert.equal(restarted.snapshot().state, 'signed_out');
      assert.equal(f.exchanges(), 1);
      // A locally verified restore or SSO session uses the same proof path.
      await restarted.localUac(f.credential, OWNER);
      await restarted.check();
      assert.equal(restarted.snapshot().state, 'authenticated');
      assert.equal(f.exchanges(), 2);
    } finally {
      await restarted.close();
    }
  }
});

test('remote revocation cannot silently recreate a device', async () => {
  const f = setup();
  try {
    await f.publish();
    await f.broker.check();
    f.platform.profile = async () => {
      throw Object.assign(new Error('revoked'), {
        status: 401,
        code: 'iam.invalid_token',
      });
    };
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'revoked');
    // A UI with an older signed-in snapshot can still send logout.
    await f.broker.command(
      {
        protocolVersion: 1,
        requestId: randomUUID(),
        shellEpoch: f.broker.epoch,
        expectedRevision: f.broker.revision,
        action: 'logout',
      },
      OWNER,
    );
    for (let i = 0; i < 4; i++) {
      await f.publish({ ...f.credential, generation: randomUUID() });
      await f.broker.check();
    }
    assert.equal(f.exchanges(), 1);
    assert.equal(f.broker.record.manualLoginRequired, true);
    assert.equal(f.broker.record.tokens, undefined);
  } finally {
    await f.broker.close();
  }
});

test('local lease loss, logout and account switch fence a late token response', async () => {
  for (const change of ['lease', 'logout', 'account']) {
    const f = setup();
    let resolve, entered;
    const started = new Promise((r) => {
      entered = r;
    });
    const response = new Promise((r) => {
      resolve = r;
    });
    f.platform.nativePoll = async () => {
      entered();
      return response;
    };
    await f.publish();
    const running = f.broker.check();
    await started;
    if (change === 'logout') await f.broker.logout();
    else
      await f.publish(
        change === 'account'
          ? { ...f.credential, generation: randomUUID(), empNo: '002Cd' }
          : null,
      );
    resolve(f.tokens);
    await running;
    assert.equal(f.broker.record.tokens, undefined);
    assert.notEqual(f.broker.snapshot().state, 'authenticated');
    assert.ok(f.revoked.includes(f.tokens.refresh_token));
    await f.broker.close();
  }
});

test('a local account switch after association clears the former platform identity', async () => {
  const f = setup();
  await f.publish();
  await f.broker.check();
  await f.publish({
    ...f.credential,
    generation: randomUUID(),
    empNo: '002Cd',
  });
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'reauth_required');
  assert.equal(f.broker.snapshot().reason, 'account_changed');
  assert.equal(f.broker.snapshot().identity, undefined);
  assert.equal(f.exchanges(), 1);
  await f.broker.close();
});

test('three offline recovery cycles preserve one device and use the existing refresh lineage', async () => {
  const f = setup();
  let mono = 0;
  f.broker.mono = () => mono;
  await f.publish();
  await f.broker.check();
  const profile = f.platform.profile;
  let refreshes = 0;
  f.platform.refresh = async () => {
    refreshes++;
    return { ...f.tokens, client_id: 'auriga-dsh-native' };
  };
  for (let i = 0; i < 3; i++) {
    f.platform.profile = async () => {
      throw Object.assign(new Error('offline'), { status: 503 });
    };
    await f.broker.check();
    mono += 119999;
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'authenticated');
    mono++;
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'unreachable');
    f.platform.profile = profile;
    await f.broker.check();
    assert.equal(f.broker.snapshot().state, 'authenticated');
  }
  assert.equal(refreshes, 3);
  assert.equal(f.exchanges(), 1);
  assert.equal(
    f.requests.filter((r) => r.path.endsWith('/challenges')).length,
    1,
  );
  await f.broker.close();
});

test('proof IPC requires a live OS backend peer, current epoch and increasing sequence', async () => {
  const { HostChannel } = await import('../host.mjs');
  const { valid } = await import('../schema.mjs');
  const f = setup();
  f.mfa();
  const host = new HostChannel(f.broker);
  const peer = host.connect({
    verified: true,
    connectionId: randomUUID(),
    sid: 'synthetic-sid',
    processStart: '1',
    role: 'plugin-backend',
  });
  const message = {
    protocolVersion: 1,
    requestId: randomUUID(),
    shellEpoch: f.broker.epoch,
    sequence: 1,
    expiresAt: new Date(Date.now() + 25000).toISOString(),
    credential: f.credential,
  };
  assert.equal(valid('ShellAuthCommand', message), false);
  assert.equal(valid('ShellAuthPageCommand', message), false);
  await assert.rejects(host.localUac(message, { ...peer }), /peer_not_allowed/);
  await assert.rejects(
    host.localUac({ ...message, shellEpoch: randomUUID() }, peer),
    /stale_identity/,
  );
  await host.localUac(message, peer);
  await f.broker.check();
  await assert.rejects(host.localUac(message, peer), /stale_identity/);
  host.disconnect(peer);
  await f.broker.check();
  assert.equal(f.broker.localSource, undefined);
  assert.equal(f.broker.attempt, undefined);
  await assert.rejects(
    host.localUac({ ...message, sequence: 2 }, peer),
    /peer_not_allowed/,
  );
  host.close();
  await f.broker.close();
});

test('hosts without local proof capability reject publication and release peers normally', async () => {
  const { HostChannel } = await import('../host.mjs');
  const authority = new EventEmitter();
  const host = new HostChannel(authority);
  const connect = () =>
    host.connect({
      verified: true,
      connectionId: randomUUID(),
      sid: 'synthetic-managed-sid',
      processStart: '1',
      role: 'plugin-backend',
    });
  const peer = connect();
  await assert.rejects(host.localUac({}, peer), /peer_not_allowed/);
  assert.doesNotThrow(() => host.disconnect(peer));
  connect();
  assert.doesNotThrow(() => host.close());
  assert.equal(authority.listenerCount('changed'), 0);
});

test('clock skew on login_tx_expired reports clock_skew instead of unreachable offline backoff and recovers on explicit retry', async () => {
  const f = setup();
  let skewMs = 205000;
  let elapsed = 0;
  f.broker.mono = () => elapsed;
  const baseNow = Date.now();
  f.broker.now = () => baseNow;
  const session = f.platform.loginSession;
  f.platform.loginSession = (...args) => {
    const request = session(...args);
    return async (path, options) => {
      if (path.endsWith('/challenges') && skewMs > 25000) {
        throw Object.assign(new Error('expired'), {
          status: 409,
          code: 'iam.login_tx_expired',
          serverTime: baseNow + skewMs,
        });
      }
      return request(path, options);
    };
  };
  await f.publish();
  await f.broker.check();
  const snap = f.broker.snapshot();
  assert.equal(snap.state, 'reauth_required');
  assert.equal(snap.reason, 'expired');
  assert.equal(snap.loginError?.code, 'clock_skew');
  assert.equal(f.broker.attempt, undefined);
  assert.equal(f.exchanges(), 0);

  // Background check does not loop in unreachable backoff while clock is still skewed.
  elapsed += 60000;
  await f.broker.check();
  assert.equal(
    f.requests.filter((r) => r.path.endsWith('/challenges')).length,
    0,
  );

  // After syncing system time, explicit retry succeeds without re-scanning.
  skewMs = 0;
  await f.publish();
  await f.broker.checkProof(true);
  assert.equal(f.exchanges(), 1);
  assert.equal(f.broker.snapshot().state, 'authenticated');
  assert.equal(f.broker.snapshot().loginError, undefined);
  await f.broker.close();
});

test('clock skew detected via platform.observedServerTime when 409 omits Date header', async () => {
  const f = setup();
  const baseNow = Date.now();
  f.broker.now = () => baseNow;
  f.platform.observedServerTime = () => baseNow - 60000;
  const session = f.platform.loginSession;
  f.platform.loginSession = (...args) => {
    const request = session(...args);
    return async (path, options) => {
      if (path.endsWith('/challenges')) {
        throw Object.assign(new Error('expired'), {
          status: 409,
          code: 'iam.login_tx_expired',
        });
      }
      return request(path, options);
    };
  };
  await f.publish();
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'reauth_required');
  assert.equal(f.broker.snapshot().reason, 'expired');
  assert.equal(f.broker.snapshot().loginError?.code, 'clock_skew');
  await f.broker.close();
});

test('login_tx_expired with small clock drift (<= 25s) keeps unreachable offline backoff', async () => {
  const f = setup();
  const baseNow = Date.now();
  f.broker.now = () => baseNow;
  const session = f.platform.loginSession;
  f.platform.loginSession = (...args) => {
    const request = session(...args);
    return async (path, options) => {
      if (path.endsWith('/challenges')) {
        throw Object.assign(new Error('expired'), {
          status: 409,
          code: 'iam.login_tx_expired',
          serverTime: baseNow + 10000,
        });
      }
      return request(path, options);
    };
  };
  await f.publish();
  await f.broker.check();
  assert.equal(f.broker.snapshot().state, 'unreachable');
  assert.equal(f.broker.snapshot().reason, 'offline');
  assert.equal(f.broker.snapshot().loginError?.code, 'iam.login_tx_expired');
  await f.broker.close();
});
