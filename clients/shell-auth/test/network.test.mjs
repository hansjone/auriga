import { test } from 'node:test';
/* global Headers */
import assert from 'node:assert/strict';
import {
  randomUUID,
  randomBytes,
  createHash,
  sign,
  generateKeyPairSync,
} from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, login } from './fixtures.mjs';
import { BusinessProxy } from '../business.mjs';
import { Vault } from '../vault.mjs';
import { NetworkProxy } from '../network.mjs';
import { trustedConfig } from '../platform.mjs';
import * as core from '../network-core.mjs';
import {
  BUILTIN_DEFAULT_PROXY_CONFIG,
  createControlledFetch,
} from '../../installer/runtime/network-proxy.mjs';
import {
  SITE_TRUST_TYPE,
  verifySiteTrust,
} from '../../installer/runtime/platform-site-trust.mjs';
import { canonical } from '../../installer/runtime/release.mjs';
import { createWsSocketFactory } from '../../dsh-plugin/src/network/transport/ws-socket.js';
import { signingInput } from '../../dsh-plugin/src/network/trust/verifier.js';
import {
  natsBinary,
  skipNoServer,
} from '../../dsh-plugin/test/network/transport/support/env.js';
import { startNatsServer } from '../../dsh-plugin/test/network/transport/support/nats-server.js';
import { createTestPki } from '../../dsh-plugin/test/network/transport/support/pki.js';
import {
  publicationFixture,
  signedV2Keyset,
  signedV2Announcement,
  signedReadyResult,
  testRoots,
} from '../../dsh-plugin/test/network/trust/keyset-fixtures.js';

const until = (offset) =>
  new Date(Math.floor((Date.now() + offset) / 1000) * 1000)
    .toISOString()
    .replace('.000Z', 'Z');
const envelope = (broker) => ({
  protocolVersion: 1,
  requestId: randomUUID(),
  shellEpoch: broker.epoch,
  expectedRevision: broker.revision,
  expiresAt: until(25000),
});
const waitFor = async (condition) => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('network test deadline');
    await delay(5);
  }
};

test('a full source revoke fence retires the link so the outbox can retry', async () => {
  const owner = 'desktop-host';
  const stream = { id: 'network-stream' };
  const proxy = new NetworkProxy(
    { on() {}, assert() {} },
    { peers: new Map(), checkPeer() {} },
    { get: () => stream, streams: new Map() },
    { core },
  );
  let closed = false;
  const connection = {
    owner,
    pending: new Map(),
    streams: new Set([stream.id]),
    ready: {},
    epoch: '1',
    controller: new AbortController(),
    sources: new Map(),
    stoppedSources: new Set(Array.from({ length: 512 }, () => randomUUID())),
    link: {
      async send() {
        assert.fail('a source must stay fenced until reconnect');
      },
      async close() {
        closed = true;
      },
    },
  };
  proxy.links.set(owner, connection);
  const frameWire = Buffer.from(
    JSON.stringify({
      app_version: '1.0',
      type: 'source_revoke',
      request_id: randomUUID(),
      epoch: '1',
      boot_id: randomUUID(),
      source_binding: randomUUID(),
      operation_id: randomUUID(),
    }),
  ).toString('base64');
  await assert.rejects(
    () =>
      proxy.execute(
        { operation: 'network_send' },
        { streamId: stream.id, frameWire },
        undefined,
        owner,
        undefined,
      ),
    { code: 'common.forbidden' },
  );
  assert.equal(closed, true);
  assert.equal(proxy.links.has(owner), false);
  assert.equal(connection.controller.signal.aborted, true);
});

test(
  'Desktop uses signed site TLS for network control and reaches READY over real NATS/WSS',
  { skip: skipNoServer, timeout: 30000 },
  async (t) => {
    const server = await startNatsServer({ binary: natsBinary });
    t.after(() => server.close());
    const directory = mkdtempSync(join(tmpdir(), 'auriga-network-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const f = fixture();
    const vault = new Vault(directory, undefined, { alreadySecured: true });
    vault.crypt = (_mode, bytes) => bytes;
    f.broker.vault.networkRegistration = vault.networkRegistration.bind(vault);
    await login(f);
    const publication = publicationFixture(),
      ticket = randomBytes(32).toString('base64url');
    // The production provider verifies these ticket-derived subjects itself.
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = 0,
      accumulator = 0,
      ingress = '';
    for (const byte of createHash('sha256')
      .update(ticket, 'ascii')
      .digest()
      .subarray(0, 16)) {
      accumulator = (accumulator << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        ingress += alphabet[(accumulator >>> bits) & 31];
      }
    }
    if (bits) ingress += alphabet[(accumulator << (5 - bits)) & 31];
    const shard =
      alphabet[createHash('sha256').update(ingress).digest()[0] & 31];
    const upSubject = `auriga.net.up.${shard}.${ingress}`,
      downSubject = `auriga.net.down.${ingress}`,
      replyPrefix = `auriga.net.reply.${ingress}`;
    const identity = {
      tenant: f.claims.tid,
      device: f.claims.did,
      realm: '2',
      node: '64',
      systemAddress: 'aur1:2.40.0',
    };
    const { keyPem: key, certPem: cert, rootPem } = createTestPki();
    let origin, advertised, controlFailure, rejection;
    const keyWire = JSON.stringify(
        signedV2Keyset(publication.payload, f.claims.tid),
      ),
      announcementWire = JSON.stringify(
        signedV2Announcement(publication.payload, {}, f.claims.tid),
      );
    let registered = 0,
      submitted = 0;
    const controlResponse = (path, headers) => {
      assert.equal(headers.cookie, undefined);
      if (
        !['/api/iam/v1/network/config', '/api/ai/v1/network/submit'].includes(
          path,
        )
      )
        assert.match(headers.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
      if (path.endsWith('/bootstrap/controls')) {
        assert.equal(headers.authorization, undefined);
        return Response.json(
          signedV2Keyset(publication.payload, f.claims.tid).control,
        );
      }
      assert.ok(
        [f.tokens.access_token].some(
          (value) => headers.authorization === 'Bearer ' + value,
        ),
      );
      if (path === '/api/iam/v1/network/config')
        return Response.json({
          schemaVersion: 1,
          tenant: identity.tenant,
          device: identity.device,
          platformOrigin: origin,
          network: {
            realm: identity.realm,
            wssUrl: advertised,
            roots: testRoots,
          },
        });
      if (path.endsWith('/keys/announcement'))
        return new Response(announcementWire);
      if (path.endsWith('/keys')) return new Response(keyWire);
      if (path.endsWith('/register')) {
        registered++;
        return Response.json({ ...identity, created: true });
      }
      if (path.endsWith('/tickets'))
        return Response.json({
          identity,
          ticket,
          serverAudience: 'test',
          expiresAt: until(25000),
          connectionExpiresAt: until(300000),
          ingress,
          upSubject,
          downSubject,
          replyPrefix,
          protocolVersion: 1,
        });
      if (path.endsWith('/submit')) {
        submitted++;
        if (rejection)
          return Response.json(
            { code: rejection.code, detail: 'private server diagnostic' },
            { status: rejection.status },
          );
        return Response.json({
          status: 'platform_stored',
          from: {
            realm: '2',
            node: '64',
            local: '1',
            type: 'session',
            version: 1,
          },
          to: {
            realm: '2',
            node: '65',
            local: '1',
            type: 'session',
            version: 1,
          },
          message_id: randomUUID(),
          thread_id: randomUUID(),
          message_class: 'unicast',
          expires_at: until(60000),
        });
      }
      throw new Error('unexpected control route');
    };
    const controlServer = createServer({ key, cert }, async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const size = body.length;
        if (req.url.endsWith('/register')) {
          assert.deepEqual(JSON.parse(body.toString()), {
            installation: vault.networkRegistration(origin, f.broker.issuer(), {
              tenant: f.claims.tid,
              owner: f.claims.sub,
              endpoint: f.claims.did,
            }),
          });
        }
        if (req.method === 'GET') assert.equal(size, 0);
        const response = controlResponse(req.url, req.headers);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        controlFailure = error;
        res.writeHead(500).end();
      }
    });
    const listen = async (server) => {
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      t.after(() => {
        server.closeAllConnections();
        return new Promise((done) => server.close(done));
      });
      return 'https://127.0.0.1:' + server.address().port;
    };
    origin = await listen(controlServer);
    advertised = origin.replace('https:', 'wss:') + '/net/v1/ws';
    f.platform.config = trustedConfig({ platformOrigin: origin });
    const release = generateKeyPairSync('ed25519');
    const policy = {
      type: SITE_TRUST_TYPE,
      origin,
      roots: [rootPem],
      version: '1.0.0',
    };
    const trust = verifySiteTrust(
      {
        ...policy,
        signature: sign(
          null,
          Buffer.from(canonical(policy)),
          release.privateKey,
        ).toString('base64url'),
      },
      { publicKey: release.publicKey, version: policy.version },
    );
    const getProxy = () => BUILTIN_DEFAULT_PROXY_CONFIG;
    const controlFetch = createControlledFetch(getProxy, {}, trust);
    const publicControl = '/api/collab/v2/network/bootstrap/controls';
    await assert.rejects(
      createControlledFetch(getProxy)(origin + publicControl),
      {
        code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      },
    );
    const otherOrigin = await listen(createServer({ key, cert }));
    await assert.rejects(controlFetch(otherOrigin + publicControl), {
      code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    });
    const networkCore = {
      ...core,
      createWsSocketFactory(options) {
        assert.equal(options.origin, origin);
        return createWsSocketFactory({ ...options, ca: server.rootPem });
      },
      NatsLink: class extends core.NatsLink {
        constructor(options) {
          assert.equal(options.url, advertised);
          // Route the approved public URL to the real local WSS test broker.
          super({ ...options, url: server.url });
        }
      },
    };
    f.platform.audience = async () => {
      assert.fail('network operations use the existing device token');
    };
    const proxy = new BusinessProxy(f.broker, controlFetch, undefined, {
      networkDirectory: directory,
      networkCore,
    });
    t.after(async () => {
      proxy.close();
      await f.broker.close();
    });
    const peer = proxy.host.connect({
      verified: true,
      connectionId: randomUUID(),
      sid: randomUUID(),
      processStart: String(Date.now()),
      role: 'plugin-backend',
    });
    const register = async (hostSessionId) =>
      (
        await proxy.host.command(
          {
            ...envelope(f.broker),
            action: 'register',
            context: {
              kind: 'session',
              hostSessionId,
              expiresAt: until(300000),
            },
          },
          peer,
        )
      ).context.executionContextId;
    const executionContextId = await register('first-session');
    const call = (operation, input) =>
      proxy.call(
        { ...envelope(f.broker), call: { operation, input } },
        peer.id,
      );
    const events = [],
      outbound = [];
    const serverLink = new core.NatsLink({
      url: server.url,
      upSubject: downSubject,
      downSubject: upSubject,
      inboxPrefix: replyPrefix + '.server',
      auth: { token: randomUUID() },
      createSocket: createWsSocketFactory({ ca: server.rootPem }),
      onMessage: (bytes) =>
        outbound.push(JSON.parse(Buffer.from(bytes).toString('utf8'))),
    });
    t.after(() => serverLink.close());
    await serverLink.open();
    let failure;
    const originalExecute = proxy.network.execute.bind(proxy.network);
    proxy.network.execute = async (...args) => {
      try {
        return await originalExecute(...args);
      } catch (error) {
        failure = error;
        throw error;
      }
    };
    const openMessage = {
      ...envelope(f.broker),
      call: { operation: 'network_open', input: {} },
    };
    const opened = await Promise.all([
      proxy.call(openMessage, peer.id),
      call('network_open', {}),
    ]);
    for (const result of opened) {
      assert.ok(
        result.output,
        controlFailure?.stack ?? failure?.stack ?? JSON.stringify(result.error),
      );
      assert.deepEqual(
        { ...result.output.body.registration, created: false },
        { ...identity, created: false },
      );
      assert.deepEqual(result.output.body.binding, {
        shellEpoch: f.broker.epoch,
        revision: f.broker.revision,
      });
    }
    assert.equal(
      opened.filter((result) => result.output.body.registration.created).length,
      1,
    );
    assert.equal(
      (await proxy.call(openMessage, peer.id)).output.body.registration.created,
      false,
    );
    assert.equal(
      (await call('network_open', {})).output.body.registration.created,
      false,
    );
    assert.equal(
      registered,
      1,
      'concurrent opens share one authenticated link',
    );
    assert.ok(readdirSync(directory).some((file) => file.endsWith('.json')));
    const streamId = opened[0].output.body.streamId;
    const subscription = {
      streamId,
      shellEpoch: f.broker.epoch,
      expectedRevision: f.broker.revision,
    };
    proxy.streams.subscribe(subscription, peer.id, (event) =>
      events.push(event),
    );
    const credited = proxy.streams.command(
      { ...subscription, action: 'credit', creditBytes: 1048576 },
      peer.id,
    );
    const send = (frame, sourceContext) =>
      call('network_send', {
        streamId,
        frameWire: Buffer.from(JSON.stringify(frame)).toString('base64'),
        ...(sourceContext ? { executionContextId: sourceContext } : {}),
      });
    const ready = {
      app_version: '1.0',
      type: 'ready',
      request_id: randomUUID(),
      channel_nonce: randomUUID(),
      boot_id: randomUUID(),
      features: [],
      adapter_capabilities: [],
      resume_cursor: '0',
      local_high_water: '0',
      registration_revision: '0',
      receipt_checkpoint: {
        checkpoint_seq: '0',
        checkpoint_revision: '0',
        summary_digest:
          'sha256:' + createHash('sha256').update('').digest('hex'),
      },
      keyset_version: '5',
      pending_registration: null,
    };
    assert.ok((await send(ready)).output);
    await waitFor(() => outbound.length === 1);
    const rawReady = Buffer.from(
      JSON.stringify(signedReadyResult(publication, ready)),
    );
    await serverLink.send(rawReady);
    await credited;
    assert.deepEqual(Buffer.from(events[0].data, 'base64'), rawReady);
    assert.equal((await send(ready)).error.code, 'common.forbidden');
    const recipient = randomUUID();
    const admit = {
      app_version: '1.0',
      type: 'execution_admit',
      request_id: randomUUID(),
      boot_id: ready.boot_id,
      connection_epoch: '1',
      recipient_id: recipient,
      host_request_id: recipient,
      attempt_id: randomUUID(),
      target: {
        version: 1,
        realm: '2',
        node: '64',
        local: '1',
        type: 'session',
      },
    };
    assert.equal(
      (await send({ ...admit, connection_epoch: '2' })).error.code,
      'common.forbidden',
    );
    assert.ok((await send(admit)).output, failure?.stack);
    await waitFor(() =>
      outbound.some((frame) => frame.request_id === admit.request_id),
    );
    const sourceBinding = randomUUID();
    const registration = {
      registration_id: randomUUID(),
      allocation_op_id: randomUUID(),
      allocation_fingerprint:
        'sha256:' + createHash('sha256').update(randomBytes(16)).digest('hex'),
      registration_revision: '1',
      local: '1',
      address_type: 'session',
    };
    const witness = {
      witness_id: randomUUID(),
      binding_id: randomUUID(),
      binding_revision: '1',
      observed_at: until(-1000),
      valid_until: until(25000),
    };
    const source = {
      source_binding: sourceBinding,
      registration,
      scope: 'durable_unicast_send',
      revision: '1',
      state: 'active',
      not_before: until(-1000),
      expires_at: until(60000),
      predecessor_binding: '',
      native_binding: {
        binding_id: witness.binding_id,
        binding_revision: witness.binding_revision,
      },
    };
    const seal = (value, request) => {
      value.server_auth = {
        ...signedReadyResult(publication, ready).server_auth,
        request_id: request.request_id,
      };
      value.server_auth.signature = sign(
        null,
        signingInput(value),
        publication.pair.privateKey,
      ).toString('base64url');
      return Buffer.from(JSON.stringify(value));
    };
    const requestWire = Buffer.from(
      JSON.stringify({
        kind: 'message',
        intent: 'information',
        to: { realm: '2', node: '65', local: '1', type: 'session', version: 1 },
        durability: 'durable',
        body: { subtype: 'text', text: 'test' },
        source: { source_binding: sourceBinding },
        idempotency: { producer_epoch: '1', key: randomUUID() },
      }),
    ).toString('base64');
    assert.equal(
      (await call('network_submit', { executionContextId, requestWire })).error
        .code,
      'common.forbidden',
    );
    const get = {
      app_version: '1.0',
      type: 'source_get',
      request_id: randomUUID(),
      epoch: '1',
      boot_id: ready.boot_id,
      source_binding: sourceBinding,
      registration,
      native_witness: witness,
    };
    assert.equal((await send(get)).error.code, 'common.forbidden');
    assert.ok((await send(get, executionContextId)).output, failure?.stack);
    await serverLink.send(
      seal(
        {
          app_version: '1.0',
          type: 'source_get_result',
          request_id: get.request_id,
          source,
          policy_revision: '1',
          observed_at: until(-500),
          valid_until: until(20000),
          witness_id: witness.witness_id,
        },
        get,
      ),
    );
    await waitFor(() => events.filter((e) => e.type === 'data').length === 2);
    const sent = await call('network_submit', {
      executionContextId,
      requestWire,
    });
    assert.ok(sent.output, JSON.stringify(sent.error));
    assert.equal(submitted, 1);
    for (const [status, code, retryable] of [
      [401, 'network.unauthorized', false],
      [409, 'network.conflict', false],
      [429, 'network.overloaded', true],
    ]) {
      rejection = { status, code };
      const result = await call('network_submit', {
        executionContextId,
        requestWire,
      });
      assert.deepEqual(result.error, {
        code,
        upstreamStatus: status,
        retryable,
      });
    }
    rejection = undefined;
    const other = await register('other-session');
    assert.equal(
      (await call('network_submit', { executionContextId: other, requestWire }))
        .error.code,
      'common.forbidden',
    );
    assert.ok(
      (
        await send({
          app_version: '1.0',
          type: 'source_revoke',
          request_id: randomUUID(),
          epoch: '1',
          boot_id: ready.boot_id,
          source_binding: sourceBinding,
          operation_id: randomUUID(),
        })
      ).output,
    );
    assert.equal(
      (await call('network_submit', { executionContextId, requestWire })).error
        .code,
      'common.forbidden',
    );
    const lateGet = { ...get, request_id: randomUUID() };
    assert.ok((await send(lateGet, executionContextId)).output);
    await serverLink.send(
      seal(
        {
          app_version: '1.0',
          type: 'source_get_result',
          request_id: lateGet.request_id,
          source,
          policy_revision: '1',
          observed_at: until(-500),
          valid_until: until(20000),
          witness_id: witness.witness_id,
        },
        lateGet,
      ),
    );
    await waitFor(
      () => events.filter((event) => event.type === 'data').length === 3,
    );
    assert.equal(
      (await call('network_submit', { executionContextId, requestWire })).error
        .code,
      'common.forbidden',
    );
    const head = seal(
      {
        app_version: '1.0',
        type: 'head',
        epoch: '1',
        head_seq: '0',
        keyset_announcement: JSON.parse(announcementWire),
      },
      { request_id: null },
    );
    await serverLink.send(head);
    await waitFor(
      () => events.filter((event) => event.type === 'data').length === 4,
    );
    assert.deepEqual(
      Buffer.from(
        events.filter((event) => event.type === 'data').at(-1).data,
        'base64',
      ),
      head,
    );
    // A changed authenticated frame must never reach D, and tears down the link.
    const tampered = JSON.parse(rawReady.toString());
    tampered.head_seq = '9';
    await serverLink.send(Buffer.from(JSON.stringify(tampered)));
    await waitFor(() => events.some((event) => event.type === 'error'));
    assert.equal(events.filter((event) => event.type === 'data').length, 4);
    assert.equal(proxy.network.links.size, 0);
  },
);

test('public control and durable receipt operations work without a NATS link and preserve exact permissions', async (t) => {
  const { fixture: trustFixture } =
    await import('../../dsh-plugin/test/network/trust/v2-cache-fixture.js');
  const { openV2TrustStore } =
    await import('../../dsh-plugin/src/network/trust/v2-store.js');
  const { digest, jcs } =
    await import('../../dsh-plugin/src/network/trust/v2.js');
  const { contractFile } = await import('../schema.mjs');
  const ops = JSON.parse(
    contractFile('plugin/shell-business-operations.json'),
  ).operations;
  const publicOp = ops.find((o) => o.operation === 'getPublicNetworkControl');
  const receiptOp = ops.find((o) => o.operation === 'confirmNetworkControl');
  assert.equal(publicOp.authentication, 'none');
  assert.equal(publicOp.permission, null);
  assert.equal(receiptOp.permission, 'collab.msgnet.control.install');
  assert.equal(receiptOp.method, 'post');
  const f = fixture();
  await login(f);
  f.platform.audience = async () => f.tokens;
  const v = trustFixture(),
    trust = await openV2TrustStore(v.options);
  const key = generateKeyPairSync('ed25519');
  const control = v.control(3),
    pack = {
      package_id: 'desktop-control',
      tenant_id: 'synthetic-tenant',
      realm: '1',
      target_id: 'desktop-target',
      challenge: randomBytes(32).toString('base64url'),
      control,
      control_digest: digest(control),
    };
  const receipt = await trust.importControlPackage(pack, {
    target_id: pack.target_id,
    identity_id: 'desktop-installation',
    sign: async (bytes) => ({
      kid: 'desktop-installation',
      alg: 'Ed25519',
      signature: sign(null, bytes, key.privateKey).toString('base64url'),
    }),
  });
  let wrong = true,
    reads = 0,
    posts = 0;
  const proxy = new BusinessProxy(
    f.broker,
    async (url, options) => {
      if (new URL(url).pathname === publicOp.route) {
        reads++;
        assert.equal(new Headers(options.headers).get('authorization'), null);
        return Response.json(control);
      }
      assert.equal(new URL(url).pathname, receiptOp.route);
      posts++;
      assert.equal(options.method, 'POST');
      assert.ok(new Headers(options.headers).get('authorization'));
      const body = JSON.parse(options.body);
      assert.equal(jcs(body), jcs(receipt));
      return Response.json({
        tenant_id: receipt.tenant_id,
        realm: receipt.realm,
        target_id: receipt.target_id,
        challenge: wrong ? 'wrong-challenge' : receipt.challenge,
        control_digest: receipt.control_digest,
        minimum_control_revision: receipt.control_revision,
        state: 'confirmed',
        identity_compromised: false,
        new_chain_ready: false,
      });
    },
    undefined,
    { networkCore: core },
  );
  t.after(async () => {
    proxy.close();
    await f.broker.close();
  });
  proxy.network.installationTrust = async () => ({ trust });
  const context = f.broker.guard(f.broker.epoch, f.broker.revision);
  await proxy.network.execute(
    publicOp,
    {},
    context,
    'owner',
    new AbortController().signal,
  );
  assert.equal(reads, 1);
  assert.equal(proxy.network.links.size, 0);
  const input = { receiptWire: Buffer.from(jcs(receipt)).toString('base64') };
  await assert.rejects(
    proxy.network.execute(
      receiptOp,
      input,
      context,
      'owner',
      new AbortController().signal,
    ),
  );
  assert.equal(trust.pendingControlReceipts().length, 1);
  wrong = false;
  await proxy.network.execute(
    receiptOp,
    input,
    context,
    'owner',
    new AbortController().signal,
  );
  assert.equal(trust.pendingControlReceipts().length, 0);
  assert.equal(posts, 2);
  await assert.rejects(
    proxy.network.execute(
      receiptOp,
      input,
      context,
      'owner',
      new AbortController().signal,
    ),
  );
  assert.equal(posts, 2);
});

test('fixed network discovery rejects other identities and keeps its first pins across broker restarts', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'auriga-network-config-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = fixture();
  await login(f);
  t.after(() => f.broker.close());
  const origin = f.platform.config.platformOrigin;
  let response = {
    schemaVersion: 1,
    tenant: f.claims.tid,
    device: f.claims.did,
    platformOrigin: origin,
    network: {
      realm: '2',
      roots: testRoots,
      wssUrl: origin.replace(/^https:/, 'wss:') + '/net/v1/ws',
    },
  };
  f.platform.audience = async () => f.tokens;
  const fetcher = async (url, init) => {
    assert.equal(String(url), origin + '/api/iam/v1/network/config');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.Authorization, 'Bearer ' + f.tokens.access_token);
    return Response.json(response);
  };
  const open = () =>
    new BusinessProxy(f.broker, fetcher, undefined, {
      networkDirectory: directory,
      networkCore: core,
    });
  const discover = (proxy) =>
    proxy.call(
      {
        ...envelope(f.broker),
        call: { operation: 'network_configuration', input: {} },
      },
      'test-peer',
    );
  const before = open();
  t.after(() => before.close());
  const accepted = response;
  response = { ...accepted, tenant: randomUUID() };
  assert.equal((await discover(before)).error.code, 'common.forbidden');
  assert.deepEqual(readdirSync(directory), []);
  response = {
    ...accepted,
    network: {
      ...accepted.network,
      wssUrl: 'wss://other.example.com/net/v1/ws',
    },
  };
  assert.equal((await discover(before)).error.code, 'common.forbidden');
  response = accepted;
  assert.deepEqual((await discover(before)).output.body, accepted);
  before.close();

  const after = open();
  t.after(() => after.close());
  const otherRoot = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64url');
  response = {
    ...accepted,
    network: {
      ...accepted.network,
      roots: [{ kid: 'next', public_key_spki: otherRoot }],
    },
  };
  assert.equal((await discover(after)).error.code, 'common.forbidden');
  response = accepted;
  assert.deepEqual((await discover(after)).output.body, accepted);
});
