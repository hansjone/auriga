import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import {
  deployment,
  publicKeys,
  authenticate,
  frames,
} from './cloud/channel.mjs';
import { grantID } from './cloud/supervisor.mjs';
import { installTaskIdentity, taskClient } from './cloud/task.mjs';

const instanceId = '019c8000-0000-7000-8000-000000000031';
const tenantId = '019c8000-0000-7000-8000-000000000001';
const route = 'ffffa701-0000-7000-8000-000000000032';
const member = '019c8000-0000-7000-8000-000000000043';
const session = '019c8000-0000-7000-8000-000000000051';
const challenge = 'a'.repeat(64);
const site = deployment({
  AURIGA_CLOUD_DEPLOYMENT_ID: 'b'.repeat(64),
  AURIGA_CLOUD_IMAGE_ID: 'sha256:' + 'c'.repeat(64),
  AURIGA_INSTANCE_ID: instanceId,
  AURIGA_TENANT_ID: tenantId,
});
test('independent DSH checks the platform proof for this connection, deployment and entry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'public-link-'));
  const file = join(dir, 'keys.json');
  t.after(() => {
    unlinkSync(file);
    rmdirSync(dir);
  });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const jwk = {
    ...publicKey.export({ format: 'jwk' }),
    kid: 'edge',
    alg: 'EdDSA',
    use: 'sig',
  };
  const write = (keys) => writeFileSync(file, JSON.stringify({ keys }));
  assert.deepEqual(publicKeys(file), []);
  for (const list of [
    [],
    [jwk, jwk],
    [{ ...jwk, d: 'never-allowed' }],
    [{ ...jwk, x: 'invalid' }],
  ]) {
    write(list);
    assert.deepEqual(publicKeys(file), []);
  }
  write([jwk]);
  const keys = publicKeys(file);
  assert.equal(keys.length, 1);
  const h = { alg: 'EdDSA', kid: jwk.kid, typ: 'auriga-id+jwt' };
  const c = {
    iss: 'auriga-edge',
    pv: 1,
    tid: tenantId,
    aud: 'cloud/' + instanceId + '/' + site.deploymentId,
    sub: member,
    sid: session,
    htm: 'LEASE',
    htu: '/' + challenge + '/' + route + '/2',
    mtyp: 'portal',
    iat: 500,
    exp: 560,
  };
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const proof = (overrides = {}, header = {}, key = privateKey) => {
    const body =
      encode({ ...h, ...header }) + '.' + encode({ ...c, ...overrides });
    return (
      body + '.' + sign(null, Buffer.from(body), key).toString('base64url')
    );
  };
  const portal = authenticate(proof(), site, challenge, keys, 501);
  assert.deepEqual(portal, {
    route,
    member,
    session,
    revision: '2',
    audience: 'portal',
    operation: 'LEASE',
  });
  const nonce = 'e'.repeat(64);
  const shared = authenticate(
    proof({ htm: 'SHARED' }),
    site,
    challenge,
    keys,
    501,
  );
  assert.deepEqual(shared, { ...portal, operation: 'SHARED' });
  const self = { htm: 'RESTART_SELF' };
  const all = {
    htm: 'RESTART_ALL',
    mtyp: 'admin',
    htu: '/' + challenge + '/' + route + '/0',
  };
  assert.deepEqual(authenticate(proof(self), site, challenge, keys, 501), {
    ...portal,
    operation: 'RESTART_SELF',
  });
  assert.deepEqual(authenticate(proof(all), site, challenge, keys, 501), {
    ...portal,
    operation: 'RESTART_ALL',
    audience: 'admin',
    revision: '0',
  });
  for (const bad of [
    { ...all, htm: self.htm },
    { htm: all.htm },
    { ...self, htu: c.htu + '/' + member },
    { ...all, htu: all.htu + '/' + member },
  ])
    assert.throws(() => authenticate(proof(bad), site, challenge, keys, 501));
  const control = {
    mtyp: 'admin',
    htm: 'PAUSE',
    htu: '/' + challenge + '/' + route + '/0/0',
  };
  for (const op of ['PAUSE', 'RESUME']) {
    const frame = authenticate(
      proof({ ...control, htm: op }),
      site,
      challenge,
      keys,
      501,
    );
    assert.equal(frame.accessRevision, 0);
    assert.equal(frame.audience, 'admin');
  }
  for (const bad of [
    { ...control, mtyp: 'portal', htu: c.htu + '/9' },
    { ...control, htm: 'SHARED', htu: control.htu.slice(0, -2) },
    { ...control, htm: 'PROXY' },
    { ...control, htu: c.htu + '/0' },
    { ...control, htu: control.htu + '1' },
    { ...control, htu: control.htu.slice(0, -1) + '9007199254740992' },
    { ...control, htu: control.htu.slice(0, -2) },
  ])
    assert.throws(() => authenticate(proof(bad), site, challenge, keys, 501));
  const catalog = {
    htm: 'CATALOG',
    htu: c.htu + '/' + nonce,
  };
  const approved = authenticate(proof(catalog), site, challenge, keys, 501);
  assert.deepEqual(approved, { ...portal, operation: 'CATALOG', nonce });
  assert.equal(grantID(approved), grantID(portal));
  const adminCatalog = authenticate(
    proof({
      ...catalog,
      mtyp: 'admin',
      htu: '/' + challenge + '/' + route + '/0/' + nonce,
    }),
    site,
    challenge,
    keys,
    501,
  );
  assert.equal(adminCatalog.audience, 'admin');
  assert.equal(adminCatalog.operation, 'CATALOG');
  assert.equal(adminCatalog.nonce, nonce);
  const netApproved = authenticate(
    proof({ ...catalog, htm: 'NETWORK' }),
    site,
    challenge,
    keys,
    501,
  );
  assert.equal(netApproved.operation, 'NETWORK');
  assert.equal(netApproved.nonce, nonce);
  for (const bad of [
    { htm: 'CATALOG' },
    {
      ...catalog,
      mtyp: 'admin',
      htu: '/' + challenge + '/' + route + '/1/' + nonce,
    },
    { ...catalog, htu: c.htu + '/broken' },
    { ...catalog, htu: catalog.htu + '/extra' },
    { ...catalog, htm: 'LEASE' },
    { ...catalog, htm: 'PROXY' },
  ]) {
    assert.throws(() => authenticate(proof(bad), site, challenge, keys, 501));
  }
  const admin = authenticate(
    proof({
      htm: 'PROXY',
      mtyp: 'admin',
      htu: '/' + challenge + '/' + route + '/0',
    }),
    site,
    challenge,
    keys,
    501,
  );
  assert.notEqual(grantID(admin), grantID(portal));
  assert.equal(grantID(portal), grantID({ ...portal, operation: 'PROXY' }));
  for (const delta of [
    { session: tenantId },
    { revision: '3' },
    { member: tenantId },
    { audience: 'admin' },
    { route: instanceId },
  ]) {
    assert.notEqual(grantID(portal), grantID({ ...portal, ...delta }));
  }
  for (const bad of [
    proof({ iss: 'edge' }),
    proof({ pv: 2 }),
    proof({ aud: instanceId }),
    proof({ tid: member }),
    proof({ sub: '../maintenance' }),
    proof({ sid: '' }),
    proof({ htm: 'GET' }),
    proof({ mtyp: 'admin' }),
    proof({ mtyp: 'system' }),
    proof({ exp: 501 }),
    proof({ exp: 561 }),
    proof({ iat: 507 }),
    proof({ htu: '/' + challenge + '/' + instanceId + '/2' }),
    proof({ htu: '/' + challenge + '/' + route + '/0' }),
    proof({ htu: '/' + challenge + '/' + route + '/02' }),
    proof({}, { alg: 'none' }),
    proof({}, { typ: 'JWT' }),
    proof({}, { kid: 'other' }),
    proof({}, {}, generateKeyPairSync('ed25519').privateKey),
    proof() + '.bad',
  ])
    assert.throws(
      () => authenticate(bad, site, challenge, keys, 501),
      /admission rejected/,
    );
  assert.throws(() => authenticate(proof(), site, 'd'.repeat(64), keys, 501));
  assert.throws(() =>
    authenticate(
      proof(),
      { ...site, deploymentId: 'd'.repeat(64) },
      challenge,
      keys,
      501,
    ),
  );
  assert.throws(() => deployment({}));
});

test('bounded control frames reject a second admission or oversized line', async () => {
  for (const input of ['{}\n{}\n', '{}\nGET', '{oops}\n', 'x'.repeat(65537)]) {
    const stream = new PassThrough();
    let called = false;
    frames(
      stream,
      () => {
        called = true;
      },
      true,
    );
    const closed = once(stream, 'close');
    stream.write(input);
    await closed;
    assert.equal(called, false);
  }
  const stream = new PassThrough();
  const ready = Promise.withResolvers();
  frames(stream, ready.resolve, true);
  stream.write('{"rea');
  stream.write('dy":true}\n');
  assert.deepEqual(await ready.promise, { ready: true });
  stream.destroy();
});

test('tool identity is fetched afresh and bound to the exact execution until completion', async () => {
  let contributor, run, close;
  const calls = [];
  const ctx = {
    shellEnv: {
      register(v) {
        contributor = v;
      },
    },
    on(event, fn) {
      assert.equal(event, 'tools/execute');
      run = fn;
    },
    effect(fn) {
      close = fn();
    },
  };
  installTaskIdentity(ctx, () => {
    const deferred = Promise.withResolvers();
    calls.push(deferred);
    return deferred.promise;
  });
  const empty = { DSH_AURIGA_ID: '', DSH_AURIGA_TOKEN: '' };
  const first = { token: {} },
    other = { token: Symbol('invocation') };
  const expiresAt = Date.now() + 5000;
  const row = (values) => ({ expiresAt, values });
  const expected = {
    DSH_AURIGA_ID: '0001',
    DSH_AURIGA_TOKEN: 'temporary-test-only',
  };
  const a = run(first, async () => {
    assert.deepEqual(contributor.resolve(first), expected);
    assert.deepEqual(contributor.resolve({ ...first }), empty);
    assert.deepEqual(contributor.resolve(other), empty);
  });
  await assert.rejects(
    run(first, () => {}),
    /unavailable/,
  );
  const b = run(other, () =>
    assert.deepEqual(contributor.resolve(other), empty),
  );
  calls[1].resolve(row(empty));
  await b;
  calls[0].resolve(row(expected));
  await a;
  assert.deepEqual(contributor.resolve(first), empty);
  const refreshed = run(first, () =>
    assert.deepEqual(contributor.resolve(first), empty),
  );
  calls[2].resolve(row(empty));
  await refreshed;
  const expired = run(first, () => assert.fail());
  calls[3].resolve({ expiresAt: 0, values: expected });
  await assert.rejects(expired, /unavailable/);
  const pending = run(first, () => assert.fail());
  close();
  calls[4].resolve(row(expected));
  await assert.rejects(pending, /unavailable/);
  assert.deepEqual(contributor.resolve(first), empty);
});

test('task replies can complete out of order and a disconnected lease rejects pending tools', async () => {
  const sent = [];
  const channel = new Duplex({
    read() {},
    write(chunk, _, done) {
      sent.push(JSON.parse(chunk));
      done();
    },
  });
  const request = taskClient(channel);
  const a = request(),
    b = request();
  const send = (i, state, data = {}) =>
    channel.push(
      JSON.stringify({
        ...sent[i],
        state,
        expiresAt: Date.now() + 6000,
        ...data,
      }) + '\n',
    );
  send(1, 'available', { empNo: '0002', token: 'mock' });
  send(0, 'absent');
  assert.equal((await b).values.DSH_AURIGA_ID, '0002');
  assert.equal((await a).values.DSH_AURIGA_TOKEN, '');
  const malformed = request();
  send(2, 'available', { empNo: '1', token: 'bad\nline' });
  await assert.rejects(malformed, /unavailable/);
  const lost = request();
  channel.destroy();
  await assert.rejects(lost, /unavailable/);
  await assert.rejects(request(), /unavailable/);
});
