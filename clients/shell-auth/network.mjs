import {
  existsSync,
  readFileSync,
  openSync,
  writeSync,
  fsyncSync,
  closeSync,
  renameSync,
  linkSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { contractFile, valid } from './schema.mjs';
import { boundedBody } from './platform.mjs';
import { safePath } from './vault.mjs';
const packaged = existsSync(
  new URL('./network-core.bundle.mjs', import.meta.url),
);
const loadCore = () =>
  import(packaged ? './network-core.bundle.mjs' : './network-core.mjs');
const fail = () =>
  Object.assign(new Error('network authority unavailable'), {
    code: 'common.forbidden',
  });
let validate;
function schema(file, name, value) {
  if (!validate) {
    const loader = createRequire(
      new URL(
        packaged ? './package.json' : '../dsh-plugin/package.json',
        import.meta.url,
      ),
    );
    const Ajv = loader(
        packaged ? './vendor-ajv.cjs' : 'ajv/dist/2020.js',
      ).default,
      ajv = new Ajv({ strict: false });
    ajv.addFormat('date-time', (s) => Number.isFinite(Date.parse(s)));
    for (const f of [
      'address',
      'envelope',
      'source-control',
      'protocol',
      'keyset',
      'auto-renewal-v2',
      'send',
    ]) {
      const object = JSON.parse(contractFile('network/' + f + '.schema.json'));
      ajv.addSchema(object);
    }
    validate = (f, n, v) =>
      ajv.getSchema(
        'https://auriga.example.com/contracts/network/' +
          f +
          '.schema.json#/$defs/' +
          n,
      )(v);
  }
  if (!validate(file, name, value)) throw fail();
  return value;
}
const wire = (value, parse, limit = 65536) => {
  if (typeof value !== 'string') throw fail();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== value) throw fail();
  return { bytes, value: parse(bytes) };
};
export class NetworkProxy {
  /** @param {any} broker @param {any} host @param {any} streams @param {{directory?:string,managedFileConnection?:boolean,config?:any,core?:any,fetcher?:typeof globalThis.fetch,resolveWsAgent?:(url:string,tlsOpts?:any)=>any}} options */
  constructor(
    broker,
    host,
    streams,
    {
      directory,
      managedFileConnection = false,
      config,
      core,
      fetcher = globalThis.fetch,
      resolveWsAgent,
    } = {},
  ) {
    this.broker = broker;
    this.host = host;
    this.streams = streams;
    this.directory = directory;
    this.managedFileConnection = managedFileConnection;
    this.config = config;
    this.core = core;
    this.fetcher = fetcher;
    this.resolveWsAgent = resolveWsAgent;
    this.links = new Map();
    this.trustStores = new Map();
    this.discovered = undefined;
    this.changed = () => {
      this.discovered = undefined;
      for (const link of this.links.values()) this.closeLink(link);
      this.links.clear();
      this.trustStores.clear();
    };
    broker.on('changed', this.changed);
  }
  async authority(owner, id) {
    const context = this.host.resolve(owner, id);
    return context.kind === 'tool'
      ? this.host.resolve(owner, context.parentExecutionContextId, 'session')
      : context;
  }
  check(record) {
    this.broker.assert(record.context);
    this.host.checkPeer(this.host.peers.get(record.owner));
    if (
      record.closed ||
      Date.now() >= record.until ||
      performance.now() >= record.deadline
    )
      throw fail();
  }
  async execute(definition, input, context, owner, signal) {
    const core = this.core ?? (await loadCore());
    if (definition.operation === 'network_configuration') {
      const installation = await this.discoverInstallation(
        core,
        context,
        signal,
      );
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          tenant: context.identity.tenantId,
          device: context.identity.deviceId,
          platformOrigin: this.broker.platform.config.platformOrigin,
          network: installation,
        },
      };
    }
    if (definition.operation === 'getPublicNetworkControl') {
      const raw = await this.readFixed(definition.route, context, signal, {
        anonymous: true,
        limit: core.jsonLimits.maxBytes,
      });
      core.structure('SignedRootControl', core.detach(raw));
      return { statusCode: 200, body: { wire: raw.toString('base64') } };
    }
    if (definition.operation === 'confirmNetworkControl') {
      const prepared = await this.installationTrust(core, context, signal);
      const receipt = core.detach(
        wire(input.receiptWire, core.parseStrictJson).bytes,
      );
      core.structure('InstallationReceipt', receipt);
      if (
        !prepared.trust
          .pendingControlReceipts()
          .some((saved) => core.equal(saved, receipt))
      )
        throw fail();
      const raw = await this.readFixed(definition.route, context, signal, {
        body: receipt,
      });
      // Reuse the exact binding checks used by normal control refresh.
      core.verifyControlReceiptRecord(receipt, raw);
      await prepared.trust.acknowledgeControlReceipt(receipt.package_id);
      return { statusCode: 200, body: { wire: raw.toString('base64') } };
    }
    if (definition.operation === 'network_open') {
      let registeredHere = false;
      this.host.checkPeer(this.host.peers.get(owner));
      let record = this.links.get(owner);
      if (!record) {
        if (!this.directory)
          throw new Error('trusted network installation required');
        record = {
          owner,
          context,
          core,
          closed: false,
          controller: new AbortController(),
          pending: new Map(),
          sources: new Map(),
          stoppedSources: new Set(),
          streams: new Set(),
          queue: Promise.resolve(),
          sequence: 0,
          queuedBytes: 0,
          queuedFrames: 0,
          submitting: 0,
        };
        this.links.set(owner, record);
        record.opening = this.open(record, signal);
        registeredHere = true;
      }
      await record.opening;
      signal.throwIfAborted();
      this.check(record);
      const registration = record.registration;
      if (
        !valid('ShellAuthNetworkRegistration', registration) ||
        registration.tenant !== context.identity.tenantId ||
        registration.device !== context.identity.deviceId ||
        registration.realm !== record.installation.realm ||
        BigInt(registration.realm) > 18446744073709551615n ||
        BigInt(registration.node) > 18446744073709551615n ||
        registration.systemAddress !==
          `aur1:${BigInt(registration.realm).toString(16)}.${BigInt(registration.node).toString(16)}.0`
      )
        throw fail();
      const created = registeredHere && registration.created;
      if (registeredHere)
        record.registration = { ...registration, created: false };
      const stream = this.streams.create(context, owner, () => {
        record.streams.delete(stream.id);
        if (!record.streams.size) this.closeLink(record);
      });
      stream.networkAlive = () => {
        try {
          this.check(record);
          return (
            this.links.get(owner) === record &&
            !!record.epoch &&
            record.streams.has(stream.id)
          );
        } catch {
          return false;
        }
      };
      record.streams.add(stream.id);
      return {
        statusCode: 200,
        body: {
          streamId: stream.id,
          registration: { ...registration, created },
          binding: {
            shellEpoch: context.epoch,
            revision: context.revision,
          },
        },
      };
    }
    if (definition.operation === 'network_send') {
      const stream = this.streams.get(input.streamId, owner),
        record = this.links.get(owner);
      if (!record || !record.streams.has(stream.id)) throw fail();
      this.check(record);
      const frame = wire(input.frameWire, core.parseStrictJson);
      schema('protocol', 'Upstream', frame.value);
      const sourceSessionRequired =
        frame.value.type === 'source_get' ||
        (frame.value.type === 'source_register' &&
          frame.value.mode === 'issue');
      if (sourceSessionRequired !== (input.executionContextId !== undefined))
        throw fail();
      const checkSource = () => {
        if (sourceSessionRequired)
          this.host.resolve(owner, input.executionContextId, 'session');
      };
      checkSource();
      for (const [key, value] of record.pending)
        if (value.until <= performance.now()) record.pending.delete(key);
      const previous = record.pending.get(frame.value.request_id);
      const digest = createHash('sha256').update(frame.bytes).digest('hex');
      if (
        previous
          ? !previous.retryable ||
            previous.attempt >= 5 ||
            previous.digest !== digest ||
            previous.executionId !== input.executionContextId
          : record.pending.size >= 128
      )
        throw fail();
      if (frame.value.type === 'ready') {
        if (record.ready && (!previous || record.epoch)) throw fail();
        record.ready = {
          requestId: frame.value.request_id,
          channelNonce: frame.value.channel_nonce,
          features: frame.value.features,
        };
      } else if (
        !record.ready ||
        !record.epoch ||
        (frame.value.type === 'execution_admit'
          ? frame.value.connection_epoch
          : frame.value.epoch) !== record.epoch
      )
        throw fail();
      if (frame.value.type === 'source_revoke') {
        const binding = frame.value.source_binding;
        if (
          record.stoppedSources.size >= 512 &&
          !record.stoppedSources.has(binding)
        ) {
          // The durable revoke queue resumes on the next connection. Keep
          // every stopped source fenced for the lifetime of its original link.
          this.closeLink(record);
          throw fail();
        }
        record.stoppedSources.add(binding);
        const source = record.sources.get(binding);
        if (source) source.state = 'stopped';
      }
      record.pending.set(frame.value.request_id, {
        until: previous?.until ?? performance.now() + 30000,
        digest,
        attempt: (previous?.attempt ?? 0) + 1,
        executionId: input.executionContextId,
        frame: frame.value,
      });
      signal.throwIfAborted();
      checkSource();
      await record.link.send(frame.bytes);
      this.check(record);
      signal.throwIfAborted();
      checkSource();
      return { statusCode: 200, body: { sequence: record.sequence++ } };
    }
    if (definition.operation === 'network_submit') {
      const execution = await this.authority(owner, input.executionContextId),
        record = this.links.get(owner);
      if (!record) throw fail();
      this.check(record);
      record.submitting++;
      try {
        const request = wire(input.requestWire, core.parseStrictJson);
        schema('send', 'SubmitRequest', request.value);
        const source = record.sources.get(request.value.source.source_binding);
        if (
          !source ||
          source.hostSessionId !== execution.hostSessionId ||
          source.expires <= Date.now() ||
          source.state !== 'active'
        )
          throw fail();
        const token = await this.broker.tokenFor(definition.audience, context);
        this.check(record);
        await this.authority(owner, input.executionContextId);
        if (source.expires <= Date.now() || source.state !== 'active')
          throw fail();
        signal.throwIfAborted();
        const response = await this.fetcher(
          new URL(
            '/api/ai/v1/network/submit',
            this.broker.platform.config.platformOrigin,
          ),
          {
            method: 'POST',
            redirect: 'error',
            credentials: 'omit',
            signal,
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: request.bytes,
          },
          context,
        );
        const raw = await boundedBody(response, 65536);
        this.check(record);
        await this.authority(owner, input.executionContextId);
        if (source.expires <= Date.now() || source.state !== 'active')
          throw fail();
        if (!response.ok) {
          const { code } = core.parseStrictJson(raw);
          if (
            [
              'network.target_unavailable',
              'network.contact_denied',
              'network.conflict',
              'network.overloaded',
              'network.quota_exceeded',
              'network.unauthorized',
              'network.protocol_error',
            ].includes(code)
          )
            throw Object.assign(new Error('network submit rejected'), {
              businessError: {
                code,
                upstreamStatus: response.status,
                retryable: code === 'network.overloaded',
              },
            });
          throw new Error('network submit unavailable');
        }
        schema('send', 'SendResult', core.parseStrictJson(raw));
        signal.throwIfAborted();
        return {
          statusCode: response.status,
          body: { resultWire: raw.toString('base64') },
        };
      } finally {
        record.submitting--;
      }
    }
    if (
      ['getNetworkKeys', 'getNetworkKeyAnnouncement'].includes(
        definition.operation,
      )
    ) {
      const record = this.links.get(owner);
      if (!record) throw fail();
      this.check(record);
      const raw = await this.readFixed(definition.route, context, signal, {
        limit: core.jsonLimits.maxBytes,
      });
      const value = core.detach(raw);
      if (definition.operation === 'getNetworkKeys') {
        schema('auto-renewal-v2', 'Publication', value);
        await record.trust.update(raw);
      } else {
        schema('auto-renewal-v2', 'SignedKeysetAnnouncementV2', value);
        await record.trust.announce(raw);
      }
      this.check(record);
      signal.throwIfAborted();
      return { statusCode: 200, body: { wire: raw.toString('base64') } };
    }
    throw fail();
  }
  async discoverInstallation(core, context, signal) {
    this.broker.assert(context);
    signal.throwIfAborted();
    const { platformOrigin } = this.broker.platform.config;
    const { tenantId, deviceId } = context.identity;
    if (new URL(platformOrigin).protocol !== 'https:' || !this.directory)
      throw fail();
    if (this.config) return this.config;
    const generation = JSON.stringify([
      context.epoch,
      context.revision,
      context.generation,
      tenantId,
      deviceId,
    ]);
    if (this.discovered?.generation === generation)
      return this.discovered.installation;
    const raw = await this.readFixed(
      '/api/iam/v1/network/config',
      context,
      signal,
      { limit: 8192, discovery: true },
    );
    const body = core.parseStrictJson(raw);
    if (
      !valid('ShellAuthOutput_network_configuration', {
        statusCode: 200,
        body,
      }) ||
      body.tenant !== tenantId ||
      body.device !== deviceId ||
      body.platformOrigin !== platformOrigin
    )
      throw fail();
    const installation = core.networkInstallation(body.network);
    if (
      installation.wssUrl !==
      platformOrigin.replace(/^https:/, 'wss:') + '/net/v1/ws'
    )
      throw fail();
    // A new device or a reinstall must not silently replace this site's approved pins.
    const partition = createHash('sha256')
      .update(JSON.stringify([platformOrigin, tenantId]))
      .digest('hex');
    const pin = safePath(
      join(this.directory, 'installation-' + partition + '.json'),
    );
    const serialized = JSON.stringify({
      ...installation,
      roots: [...installation.roots].sort((a, b) =>
        a.kid < b.kid ? -1 : a.kid > b.kid ? 1 : 0,
      ),
    });
    this.broker.assert(context);
    signal.throwIfAborted();
    if (!existsSync(pin)) {
      const temporary = pin + '.' + randomUUID() + '.tmp';
      const fd = openSync(temporary, 'wx', 0o600);
      try {
        try {
          writeSync(fd, serialized);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        try {
          linkSync(temporary, pin);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      } finally {
        unlinkSync(temporary);
      }
    }
    if (readFileSync(safePath(pin), 'utf8') !== serialized) throw fail();
    this.discovered = { generation, installation };
    return installation;
  }
  async installationTrust(core, context, signal, network) {
    if (!this.directory)
      throw new Error('trusted network installation required');
    network ??=
      this.config ?? (await this.discoverInstallation(core, context, signal));
    const installation = core.createControlInstallation({
      config: { ...this.broker.platform.config, network },
      directory: this.directory,
    });
    const provider = core.createDeviceProvider({
      fetcher: this.fetcher,
      config: {
        ...this.broker.platform.config,
        providerId: 'discover',
        network,
      },
      // Managed hosts already have a platform-assigned device. A missing
      // desktop vault must fail registration instead of changing its mode.
      registrationProof: this.managedFileConnection
        ? undefined
        : (scope) => {
            this.broker.assert(context);
            return this.broker.vault.networkRegistration(
              this.broker.platform.config.platformOrigin,
              this.broker.issuer(),
              scope,
            );
          },
      loadInstallation: (scope) => installation.prepare(scope),
      getDevice: async () => {
        this.broker.assert(context);
        return {
          accessToken: this.broker.record.tokens.access_token,
          claims: this.broker.claims,
        };
      },
    });
    const prepared = await provider.prepare({ signal });
    this.broker.assert(context);

    const file = safePath(join(this.directory, prepared.storageKey + '.json'));
    const cache = {
      load: async () =>
        existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined,
      commit: async (value) => {
        const temp = file + '.' + randomUUID() + '.tmp';
        try {
          const fd = openSync(temp, 'wx', 0o600);
          try {
            writeSync(fd, JSON.stringify(value));
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
          renameSync(temp, file);
        } finally {
          if (existsSync(temp)) unlinkSync(temp);
        }
      },
    };

    let openingTrust = this.trustStores.get(prepared.storageKey);
    if (!openingTrust) {
      openingTrust = core.openTrustStore({
        cache,
        roots: prepared.roots,
        realm: network.realm,
        tenant_id: context.identity.tenantId,
        identity_id: prepared.controlIdentity?.identity_id,
        migrationPermit: prepared.migrationPermit,
        requireAnnouncement: true,
        refresh: async () => {
          this.broker.assert(context);
          await prepared.refresh(await openingTrust, signal);
        },
      });
      this.trustStores.set(prepared.storageKey, openingTrust);
      openingTrust.catch(() => {
        if (this.trustStores.get(prepared.storageKey) === openingTrust)
          this.trustStores.delete(prepared.storageKey);
      });
    }
    const trust = await openingTrust;

    return { prepared, trust };
  }
  async open(record, signal) {
    try {
      record.installation =
        this.config ??
        (await this.discoverInstallation(record.core, record.context, signal));
      this.check(record);
      const { prepared, trust } = await this.installationTrust(
        record.core,
        record.context,
        signal,
        record.installation,
      );
      record.prepared = prepared;
      record.trust = trust;
      record.stopIsolation = trust.onIsolation(() => this.closeLink(record));
      record.storageKey = prepared.storageKey;
      await prepared.refresh(trust, signal);
      record.registration = await prepared.register(signal);
      this.check(record);
      const ticket = await prepared.getTicket(signal);
      this.check(record);
      record.until = ticket.expiresAtMs;
      record.link = new record.core.NatsLink({
        url: prepared.url,
        ...ticket.subjects,
        auth: ticket.auth,
        createSocket: record.core.createWsSocketFactory({
          origin: prepared.origin,
          resolveAgent: this.resolveWsAgent,
        }),
        onMessage: (bytes) => {
          if (record.closed) return;
          if (
            record.queuedBytes + bytes.length > 1048576 ||
            record.queuedFrames >= 128
          ) {
            this.closeLink(record);
            return;
          }
          record.queuedBytes += bytes.length;
          record.queuedFrames++;
          record.queue = record.queue
            .then(() => this.receive(record, Buffer.from(bytes)))
            .catch(() => this.closeLink(record))
            .finally(() => {
              record.queuedBytes -= bytes.length;
              record.queuedFrames--;
            });
        },
        onClosed: () => this.closeLink(record),
      });
      await record.link.open();
      this.check(record);
      this.scheduleRenewal(record);
    } catch (error) {
      this.closeLink(record);
      throw error;
    }
  }
  scheduleRenewal(record) {
    // Single owner: never admit two READY epochs in parallel. For a long
    // lease retire at an idle point near expiry, spread across the fleet.
    // Short leases (e.g. the remaining device lifetime) keep their deadline.
    const lifetime = Math.max(0, record.until - Date.now());
    const deadline = performance.now() + lifetime;
    record.deadline = deadline;
    const lead =
      lifetime > 120_000
        ? Math.min(30_000, lifetime * 0.05) * (0.5 + Math.random() / 2)
        : 0;
    const retire = () => {
      if (record.closed) return;
      const remaining = Math.min(
        record.until - Date.now(),
        deadline - performance.now(),
      );
      if (
        remaining > 0 &&
        (record.submitting ||
          record.queuedFrames ||
          [...record.pending.values()].some(
            (item) => !item.settled && item.until > performance.now(),
          ))
      ) {
        record.expiry = setTimeout(retire, Math.min(1000, remaining));
        record.expiry.unref();
        return;
      }
      this.closeLink(record);
    };
    record.expiry = setTimeout(retire, lifetime - lead);
    record.expiry.unref();
  }
  async readFixed(
    route,
    context,
    signal,
    { anonymous = false, body, limit = 65536, discovery = false } = {},
  ) {
    const token = anonymous
      ? undefined
      : await this.broker.tokenFor('auriga', context);
    this.broker.assert(context);
    const response = await this.fetcher(
      new URL(route, this.broker.platform.config.platformOrigin),
      {
        redirect: 'error',
        credentials: 'omit',
        signal,
        method: body ? 'POST' : 'GET',
        headers: {
          ...(anonymous ? {} : { Authorization: `Bearer ${token}` }),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      context,
    );
    const raw = await boundedBody(response, limit);
    this.broker.assert(context);
    if (!response.ok) {
      if (discovery && response.status === 403) throw fail();
      if (discovery && response.status === 404)
        throw Object.assign(new Error('network configuration unavailable'), {
          businessError: { code: 'common.not_found', retryable: true },
        });
      throw new Error('network keys unavailable');
    }
    return raw;
  }
  async receive(record, bytes) {
    this.check(record);
    if (bytes.length > 65536) throw fail();
    const frame = record.core.parseStrictJson(bytes);
    let protocolFrame = frame;
    const page = frame.type === 'fetch_result' ? frame.page : frame;
    if (
      page?.keyset_announcement &&
      (frame.type === 'fetch_result' ||
        ['head', 'ready_result'].includes(frame.type))
    ) {
      record.core.structure(
        'SignedKeysetAnnouncementV2',
        record.core.detach(page.keyset_announcement),
      );
      const base = { ...page };
      delete base.keyset_announcement;
      protocolFrame =
        frame.type === 'fetch_result' ? { ...frame, page: base } : base;
    }
    schema('protocol', 'Downstream', protocolFrame);
    const requestId =
      frame.type === 'fetch_result'
        ? frame.page.request_id
        : (frame.request_id ?? null);
    const pending = requestId && record.pending.get(requestId);
    if (
      requestId &&
      (!pending || pending.settled || pending.until <= performance.now())
    )
      throw fail();
    if (frame.type === 'ready_result') {
      if (
        requestId !== record.ready?.requestId ||
        frame.node_identity.realm !== record.registration.realm ||
        frame.node_identity.node !== record.registration.node ||
        frame.required_features.some(
          (feature) => !record.ready.features.includes(feature),
        )
      )
        throw fail();
      if (record.epoch) throw fail();
    }
    // Before READY only an authenticated overload refusal for this request
    // may be relayed. It cannot assign an epoch or grant any authority.
    const overload =
      frame.type === 'error' &&
      frame.scope === 'request' &&
      frame.code === 'network.overloaded' &&
      frame.retryable === true;
    const waiting = !record.epoch && frame.type !== 'ready_result';
    if (
      !record.ready ||
      (waiting && (!overload || requestId !== record.ready.requestId))
    )
      throw fail();
    const context = {
      realm: record.registration.realm,
      node: record.registration.node,
      nodeIncarnation:
        frame.type === 'ready_result'
          ? frame.node_identity.incarnation
          : waiting
            ? 'unbound'
            : record.incarnation,
      epoch:
        frame.type === 'ready_result'
          ? frame.epoch
          : waiting
            ? '0'
            : record.epoch,
      channelNonce: record.ready.channelNonce,
      requestId,
    };
    if (frame.type === 'fetch_result') {
      const page = await record.core.verifyFetchPage({
        header: frame.page,
        items: frame.items,
        trust: record.trust,
        context,
        maxBytes: pending?.frame.max_bytes,
      });
      if (page.rejections.length) throw fail();
    } else
      await record.core.verifyEnvelopeWithRefresh(frame, {
        trust: record.trust,
        context,
      });
    this.check(record);
    // Key refresh during verification can outlive the original request.
    if (
      requestId &&
      (pending !== record.pending.get(requestId) ||
        pending.settled ||
        pending.until <= performance.now())
    )
      throw fail();
    if (frame.type === 'ready_result') {
      record.epoch = frame.epoch;
      record.incarnation = frame.node_identity.incarnation;
    }
    if (frame.type === 'head' && frame.keyset_announcement) {
      await record.trust.announce(frame.keyset_announcement);
      await record.prepared.refresh(record.trust, record.controller.signal);
      this.check(record);
    }
    if (frame.type === 'source_get_result' && frame.source?.source_binding) {
      const request = record.pending.get(requestId);
      if (!request?.executionId) throw fail();
      const source = frame.source;
      let execution;
      try {
        execution = this.host.resolve(
          record.owner,
          request.executionId,
          'session',
        );
      } catch {
        // A late response for a retired conversation cannot grant sending.
        record.pending.delete(requestId);
        return;
      }
      const previous = record.sources.get(source.source_binding);
      if (previous && previous.hostSessionId !== execution.hostSessionId)
        throw fail();
      if (record.sources.size >= 512 && !previous) throw fail();
      if (
        previous?.revision &&
        BigInt(source.revision) < BigInt(previous.revision)
      )
        throw fail();
      const sent = request.frame,
        witness = sent.native_witness;
      if (
        sent.type !== 'source_get' ||
        sent.source_binding !== source.source_binding ||
        frame.witness_id !== witness.witness_id ||
        ['binding_id', 'binding_revision'].some(
          (k) => witness[k] !== source.native_binding[k],
        ) ||
        Object.keys(source.registration).some(
          (k) => source.registration[k] !== sent.registration[k],
        ) ||
        Date.parse(frame.observed_at) > Date.now() + 30000 ||
        Date.parse(frame.observed_at) < Date.now() - 30000
      )
        throw fail();
      const expires = Math.min(
        Date.parse(source.expires_at),
        Date.parse(frame.valid_until),
        Date.parse(witness.valid_until),
        Date.parse(frame.server_auth.not_after),
      );
      if (
        source.state === 'active' &&
        (!Number.isFinite(expires) ||
          expires <= Date.now() ||
          Date.parse(source.not_before) > Date.now() ||
          expires > Date.now() + 30000)
      )
        throw fail();
      // Mutation receipts never grant SEND authority. Only a fresh signed GET
      // observation of the named native binding can temporarily enable submit.
      record.sources.set(source.source_binding, {
        hostSessionId: execution.hostSessionId,
        expires,
        state: record.stoppedSources.has(source.source_binding)
          ? 'stopped'
          : source.state,
        revision: source.revision,
      });
    }
    if (frame.type === 'source_revoke_result') {
      const source = record.sources.get(frame.source_binding);
      if (source) source.state = 'stopped';
    }
    if (requestId) {
      pending.settled = true;
      // Only a verified request-scoped overload allows immediate same-key
      // retries. Keep the ordinary duplicate fence for all other replies.
      pending.retryable = overload;
    }
    for (const id of [...record.streams]) {
      const stream = this.streams.streams.get(id);
      if (stream && !stream.terminal) {
        this.streams.push(stream, bytes);
      }
    }
  }
  closeLink(record) {
    if (record.closed) return;
    record.closed = true;
    record.controller.abort();
    record.stopIsolation?.();
    clearTimeout(record.expiry);
    record.link?.close().catch(() => {});
    if (this.links.get(record.owner) === record)
      this.links.delete(record.owner);
    record.pending.clear();
    for (const id of record.streams) {
      const stream = this.streams.streams.get(id);
      if (stream) this.streams.end(stream, 'error', 'common.unavailable');
    }
    record.sources.clear();
    record.stoppedSources?.clear();
  }
  close() {
    this.changed();
    this.trustStores.clear();
    this.broker.off('changed', this.changed);
  }
}
