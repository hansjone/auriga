/* global Headers */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { createPlatform, trustedConfig } from '../platform.mjs';

test('safe reads retry once but writes, auth rejection and cancellation never replay', async () => {
  for (const method of ['GET', 'POST']) {
    let calls = 0;
    const platform = createPlatform(
      trustedConfig({ platformOrigin: 'https://example.com' }),
      async () => {
        calls++;
        return calls === 1
          ? Response.json({}, { status: 503 })
          : Response.json({ ok: true });
      },
    );
    if (method === 'GET')
      assert.equal((await platform.request('/read', { method })).ok, true);
    else
      await assert.rejects(platform.request('/write', { method }), {
        status: 503,
      });
    assert.equal(calls, method === 'GET' ? 2 : 1);
  }
  let calls = 0;
  const platform = createPlatform(
    trustedConfig({ platformOrigin: 'https://example.com' }),
    async () => {
      calls++;
      return Response.json({}, { status: 401 });
    },
  );
  await assert.rejects(platform.request('/read'), { status: 401 });
  await assert.rejects(
    platform.request('/read', { signal: AbortSignal.abort() }),
  );
  assert.equal(calls, 1);
  let failures = 0;
  const offline = createPlatform(
    trustedConfig({ platformOrigin: 'https://example.com' }),
    async () => {
      failures++;
      throw new TypeError('fetch failed');
    },
  );
  await assert.rejects(offline.request('/read'));
  assert.equal(failures, 2);
  let redirects = 0;
  const redirected = createPlatform(
    trustedConfig({ platformOrigin: 'https://example.com' }),
    async () => {
      redirects++;
      throw Object.assign(new TypeError('fetch failed'), {
        cause: new Error('unexpected redirect'),
      });
    },
  );
  await assert.rejects(redirected.request('/read'));
  assert.equal(redirects, 1);
});

test('standard and native clients coexist and each token operation retains its client', async () => {
  const forms = [];
  const config = trustedConfig({ platformOrigin: 'https://example.com' });
  const platform = createPlatform(config, async (url, options) => {
    forms.push(new URLSearchParams(options.body));
    return Response.json({ access_token: 'test', refresh_token: 'refresh' });
  });
  await platform.begin();
  await platform.poll('standard-code');
  const native = await platform.nativePoll('native-code', 'v'.repeat(43));
  assert.equal(native.client_id, 'auriga-dsh-native');
  const refreshed = await platform.refresh(
    native.refresh_token,
    native.client_id,
  );
  assert.equal(refreshed.client_id, native.client_id);
  await platform.revoke('native-token', native.client_id);
  await platform.refresh('legacy-refresh');
  await platform.revoke('legacy-token');
  let checkpointed;
  await assert.rejects(
    platform.audience(
      'native-refresh',
      {},
      'auriga.ai-gateway',
      native.client_id,
      async (result) => {
        checkpointed = result.refresh_token;
      },
    ),
  );
  assert.equal(checkpointed, 'refresh');
  assert.deepEqual(
    forms.map((form) => form.get('client_id')),
    [
      'auriga-dsh',
      'auriga-dsh',
      'auriga-dsh-native',
      'auriga-dsh-native',
      'auriga-dsh-native',
      'auriga-dsh',
      'auriga-dsh',
      'auriga-dsh-native',
    ],
  );
  assert.equal(forms.at(-1).get('resource'), 'urn:auriga:ai-gateway');
  assert.throws(() =>
    trustedConfig({
      platformOrigin: 'https://example.com',
      nativeClientId: 'auriga-dsh',
    }),
  );
});

test('login jar retains only the transaction binding cookie', async () => {
  const requests = [];
  const platform = createPlatform(
    trustedConfig({ platformOrigin: 'https://example.com' }),
    async (url, options) => {
      requests.push(options);
      const headers = new Headers();
      for (const cookie of [
        '__Host-auriga_portal_login_tx=bound',
        '__Host-auriga_session=private',
        'auriga_csrf=private',
        'foreign=private',
      ])
        headers.append('set-cookie', cookie + '; Path=/; Secure');
      return Response.json({}, { headers });
    },
  );
  const session = platform.loginSession();
  await session('/api/iam/v1/login/providers');
  await session('/api/iam/v1/login/providers');
  assert.equal(
    requests[1].headers.Cookie,
    '__Host-auriga_portal_login_tx=bound',
  );
});
test('device credentials require real signature, exact issuer/audience and device-only identity', async () => {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
    config = trustedConfig({ platformOrigin: 'https://example.com' });
  const jwk = {
    ...keys.publicKey.export({ format: 'jwk' }),
    kid: 'test',
    alg: 'ES256',
    use: 'sig',
  };
  const claims = {
    iss: config.issuer,
    aud: 'auriga',
    ptyp: 'device',
    ctx: 'device',
    scope: 'auriga.connect',
    tid: randomUUID(),
    sub: randomUUID(),
    did: randomUUID(),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
  };
  const token = (value) => {
    const body = [
      Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'test' })).toString(
        'base64url',
      ),
      Buffer.from(JSON.stringify(value)).toString('base64url'),
    ].join('.');
    return (
      body +
      '.' +
      sign('sha256', Buffer.from(body), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url')
    );
  };
  const platform = createPlatform(config, async (url, options) => {
    assert.equal(url, 'https://example.com/oauth2/jwks');
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({ keys: [jwk] }));
  });
  assert.deepEqual(await platform.verifyDevice(token(claims)), claims);
  const unavailableKeys = createPlatform(config, async () =>
    Response.json({ code: 'common.unauthenticated' }, { status: 401 }),
  );
  await assert.rejects(unavailableKeys.verifyDevice(token(claims)), (error) => {
    assert.equal(error.message, 'signing keys unavailable');
    assert.equal(error.status, undefined);
    return true;
  });
  for (const invalid of [
    { ...claims, aud: 'auriga.ai-gateway' },
    { ...claims, iss: 'https://other.example.com' },
    { ...claims, ctx: 'admin' },
    { ...claims, exp: 1 },
  ])
    await assert.rejects(
      platform.verifyDevice(token(invalid)),
      /invalid credential/,
    );
  const altered = token(claims).split('.');
  altered[2] = Buffer.alloc(64).toString('base64url');
  await assert.rejects(platform.verifyDevice(altered.join('.')), /signature/);
  await assert.rejects(
    platform.verifyDevice(token(claims), { ...claims, did: randomUUID() }),
    /identity changed/,
  );
});
test('OAuth requests never forward browser state; redirect and arbitrary route are rejected', async () => {
  const config = trustedConfig({ platformOrigin: 'https://example.com' }),
    seen = [];
  const platform = createPlatform(config, async (url, options) => {
    seen.push([url, options]);
    return new Response('{}');
  });
  await platform.begin();
  assert.match(seen[0][1].body, /client_id=auriga-dsh/);
  assert.equal(seen[0][1].headers.Cookie, undefined);
  assert.equal(seen[0][1].credentials, 'omit');
  await assert.rejects(
    platform.request('https://elsewhere.example.com/'),
    /route/,
  );
  assert.throws(
    () => trustedConfig({ platformOrigin: 'http://example.com' }),
    /HTTPS/,
  );
});

test('HTTP is trusted only for the installer-confirmed private IP binding', () => {
  const ip = (platformOrigin, extra = {}) =>
    trustedConfig({
      platformOrigin,
      accessMode: 'ip',
      confirmedOrigin: platformOrigin,
      ...extra,
    });
  for (const origin of [
    'http://192.168.2.10:8080', // gitleaks:allow
    'http://10.1.2.3', // gitleaks:allow
    'http://172.16.0.9:8080', // gitleaks:allow
    'http://127.0.0.1:9000',
    'http://[::1]:8080',
    'http://[fd00::1]:8080',
  ]) {
    const config = ip(origin);
    assert.equal(config.platformOrigin, origin);
    assert.equal(config.issuer, origin);
  }
  for (const origin of [
    'http://example.com',
    'http://localhost:8080',
    'http://203.0.113.10:8080',
    'http://172.32.0.1:8080', // gitleaks:allow
    'http://3232236042:8080',
    'http://0x7f.0.0.1:8080',
    'http://[::ffff:192.168.2.10]:8080', // gitleaks:allow
    'http://192.168.2.10:8080/', // gitleaks:allow
    'http://192.168.2.10:8080/portal', // gitleaks:allow
    'http://user@192.168.2.10:8080', // gitleaks:allow
  ])
    assert.throws(() => ip(origin), /HTTPS/, origin);
  const lan = 'http://192.168.2.10:8080'; // gitleaks:allow
  assert.throws(() => trustedConfig({ platformOrigin: lan }), /HTTPS/);
  assert.throws(
    () => ip(lan, { accessMode: undefined }),
    /HTTPS/,
    'IP mode is required',
  );
  assert.throws(
    () => ip(lan, { confirmedOrigin: 'http://192.168.2.11:8080' }), // gitleaks:allow
    /HTTPS/,
    'confirmation must match exactly',
  );
  assert.throws(
    () => ip(lan, { issuer: 'http://192.168.2.11:8080' }), // gitleaks:allow
    /issuer/,
  );
});

test('K2 device projection uses authoritative member and source; AI claims keep the same source and restricted permissions', async () => {
  const config = trustedConfig({ platformOrigin: 'https://example.com' });
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = {
    ...keys.publicKey.export({ format: 'jwk' }),
    kid: randomUUID(),
    alg: 'ES256',
    use: 'sig',
  };
  const source = {
    sourceSessionId: randomUUID(),
    providerId: randomUUID(),
    authGeneration: 2,
  };
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: config.issuer,
    sub: randomUUID(),
    tid: randomUUID(),
    did: randomUUID(),
    ptyp: 'device',
    ctx: 'device',
    scope: 'auriga.connect',
    iat: now,
    exp: now + 240,
    aud: 'auriga.ai-gateway',
    jti: randomUUID(),
    mtyp: 'member',
    perms: ['auriga.connect.models.invoke'],
    uacSessionBinding: source,
  };
  const projection = {
    accountId: claims.sub,
    tenantId: claims.tid,
    memberId: randomUUID(),
    deviceId: claims.did,
    providerId: source.providerId,
    clientId: config.clientId,
    authorizationMode: 'standard_device',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    uacSessionBinding: {
      authGeneration: source.authGeneration,
      providerId: source.providerId,
      sourceSessionId: source.sourceSessionId,
    },
  };
  const correlationId = randomUUID();
  const platform = createPlatform(config, async (url) => {
    if (url.endsWith('/oauth2/jwks')) return Response.json({ keys: [jwk] });
    assert.equal(url, 'https://example.com/api/iam/v1/me/device-session');
    return Response.json(projection, {
      headers: { 'X-Auriga-Correlation-Id': correlationId },
    });
  });
  const token = (value) => {
    const body = [
      Buffer.from(
        JSON.stringify({ alg: 'ES256', kid: jwk.kid, typ: 'at+jwt' }),
      ).toString('base64url'),
      Buffer.from(JSON.stringify(value)).toString('base64url'),
    ].join('.');
    return (
      body +
      '.' +
      sign('sha256', Buffer.from(body), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url')
    );
  };
  const verified = await platform.verifyDevice(
    token(claims),
    claims,
    'auriga.ai-gateway',
  );
  assert.equal(
    verified.uacSessionBinding.sourceSessionId,
    source.sourceSessionId,
  );
  for (const invalid of [
    { ...claims, perms: ['iam.providers.write'] },
    { ...claims, exp: now + 259201 },
    { ...claims, sid: randomUUID() },
    { ...claims, uacSessionBinding: { ...source, authGeneration: 3 } },
  ])
    await assert.rejects(
      platform.verifyDevice(token(invalid), claims, 'auriga.ai-gateway'),
    );
  const result = await platform.profile(randomUUID(), claims);
  assert.equal(result.identity.memberId, projection.memberId);
  assert.notEqual(result.identity.memberId, claims.sub);
  assert.equal(
    (await platform.request('/api/iam/v1/me/device-session')).correlationId,
    correlationId,
  );
  projection.uacSessionBinding.authGeneration++;
  await assert.rejects(
    platform.profile(randomUUID(), claims),
    /identity mismatch/,
  );
});

test('platform 4xx retains status and correlation for JSON and non-JSON errors', async () => {
  const correlationId = randomUUID();
  for (const body of [
    JSON.stringify({ error: 'invalid_client' }),
    '<html>rejected</html>',
  ]) {
    const platform = createPlatform(
      trustedConfig({ platformOrigin: 'https://example.com' }),
      async () =>
        new Response(body, {
          status: 401,
          headers: { 'x-auriga-correlation-id': correlationId },
        }),
    );
    await assert.rejects(
      platform.begin(),
      (error) =>
        error.status === 401 &&
        error.correlationId === correlationId &&
        error.code ===
          (body.startsWith('{') ? 'invalid_client' : 'common.unavailable'),
    );
  }
});

test('verifyDevice caches JWKS by kid and refreshes on unknown kid', async () => {
  const config = trustedConfig({ platformOrigin: 'https://example.com' });
  const keyA = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyB = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwkA = {
    ...keyA.publicKey.export({ format: 'jwk' }),
    kid: randomUUID(),
    alg: 'ES256',
    use: 'sig',
  };
  const jwkB = {
    ...keyB.publicKey.export({ format: 'jwk' }),
    kid: randomUUID(),
    alg: 'ES256',
    use: 'sig',
  };
  let jwksCalls = 0;
  const platform = createPlatform(config, async (url) => {
    assert.ok(url.endsWith('/oauth2/jwks'));
    jwksCalls++;
    return Response.json({ keys: jwksCalls === 1 ? [jwkA] : [jwkA, jwkB] });
  });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: config.issuer,
    aud: 'auriga',
    ptyp: 'device',
    ctx: 'device',
    scope: 'auriga.connect',
    sub: randomUUID(),
    tid: randomUUID(),
    did: randomUUID(),
    iat: now,
    exp: now + 300,
  };
  const mint = (privateKey, kid) => {
    const body = [
      Buffer.from(JSON.stringify({ alg: 'ES256', kid })).toString('base64url'),
      Buffer.from(JSON.stringify(claims)).toString('base64url'),
    ].join('.');
    return (
      body +
      '.' +
      sign('sha256', Buffer.from(body), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url')
    );
  };
  await platform.verifyDevice(mint(keyA.privateKey, jwkA.kid));
  await platform.verifyDevice(mint(keyA.privateKey, jwkA.kid));
  assert.equal(jwksCalls, 1);
  await platform.verifyDevice(mint(keyB.privateKey, jwkB.kid));
  assert.equal(jwksCalls, 2);
});

test('HTTP Date header records server clock and verifyDevice classifies future iat as clock_skew', async () => {
  const config = trustedConfig({ platformOrigin: 'https://example.com' });
  const serverNow = Date.now() + 205000;
  const serverDate = new Date(serverNow).toUTCString();
  const platform = createPlatform(config, async () =>
    Response.json(
      { code: 'iam.login_tx_expired' },
      { status: 409, headers: { Date: serverDate } },
    ),
  );
  await assert.rejects(
    platform.request('/api/iam/v1/login/uac/challenges', {
      method: 'POST',
      body: {},
    }),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, 'iam.login_tx_expired');
      assert.equal(error.serverTime, Date.parse(serverDate));
      return true;
    },
  );
  const observed = platform.observedServerTime();
  assert.ok(
    Number.isFinite(observed) &&
      Math.abs(observed - Date.parse(serverDate)) < 2000,
  );

  const now = Math.floor(Date.now() / 1000);
  const futureBody = [
    Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'kid-1' })).toString(
      'base64url',
    ),
    Buffer.from(
      JSON.stringify({
        iss: config.issuer,
        aud: 'auriga',
        ptyp: 'device',
        ctx: 'device',
        scope: 'auriga.connect',
        sub: randomUUID(),
        tid: randomUUID(),
        did: randomUUID(),
        iat: now + 205,
        exp: now + 505,
      }),
    ).toString('base64url'),
  ].join('.');
  await assert.rejects(platform.verifyDevice(`${futureBody}.AAAA`), (error) => {
    assert.equal(error.code, 'clock_skew');
    return true;
  });

  // Expired tokens (exp <= now) must not be misclassified as clock_skew.
  const expiredBody = [
    Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'kid-1' })).toString(
      'base64url',
    ),
    Buffer.from(
      JSON.stringify({
        iss: config.issuer,
        aud: 'auriga',
        ptyp: 'device',
        ctx: 'device',
        scope: 'auriga.connect',
        sub: randomUUID(),
        tid: randomUUID(),
        did: randomUUID(),
        iat: now - 600,
        exp: now - 60,
      }),
    ).toString('base64url'),
  ].join('.');
  await assert.rejects(
    platform.verifyDevice(`${expiredBody}.AAAA`),
    (error) => {
      assert.match(error.message, /invalid credential/);
      assert.equal(error.code, undefined);
      return true;
    },
  );

  // Implausible Date headers (e.g. epoch 0) must be ignored.
  const epochPlatform = createPlatform(config, async () =>
    Response.json(
      { code: 'iam.login_tx_expired' },
      { status: 409, headers: { Date: 'Thu, 01 Jan 1970 00:00:00 GMT' } },
    ),
  );
  await assert.rejects(
    epochPlatform.request('/api/iam/v1/login/uac/challenges', {
      method: 'POST',
      body: {},
    }),
    (error) => {
      assert.equal(error.serverTime, undefined);
      return true;
    },
  );
  assert.equal(epochPlatform.observedServerTime(), undefined);
});
