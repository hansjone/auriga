import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { requireValid } from './schema.mjs';
import { InlineLogin } from './inline-login.mjs';
import { storedDeviceIssuer } from './platform.mjs';

const ZERO = '00000000-0000-0000-0000-000000000000';
const IPC_HEARTBEAT_MS = 10000;
const KEEPALIVE_MS = 180000;
const DENIAL_PROBE_INTERVAL_MS = 15000;
const KEEPALIVE_TOKEN_MARGIN_MS = 120000;
const WAKE_SETTLE_MS = 2000;
const DEGRADED_RETRY_MS = 15000;
const transportFailureCodes = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_SOCKET_CLOSED',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_HTTP2_SESSION_ERROR',
  'UND_ERR_ABORTED',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_DESTROYED',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
]);

const deterministicTlsCodes = new Set([
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

const timeoutTransportCodes = new Set([
  'ETIMEDOUT',
  'TIMEOUT_ERR',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

function classifyRefreshFailure(error, step) {
  const queue = [error];
  const seen = new Set();
  let httpStatus;
  let code;
  let transportCode;
  let correlationId;
  let sawFetchFailure = false;
  let sawProxyHint = false;
  for (let i = 0; i < queue.length && seen.size < 16; i++) {
    const failure = queue[i];
    if (!failure || typeof failure !== 'object' || seen.has(failure)) continue;
    seen.add(failure);
    if (
      httpStatus === undefined &&
      Number.isInteger(failure.status) &&
      failure.status >= 100 &&
      failure.status <= 599
    )
      httpStatus = failure.status;
    if (
      !correlationId &&
      typeof failure.correlationId === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
        failure.correlationId,
      )
    )
      correlationId = failure.correlationId;
    if (typeof failure.code === 'string') {
      if (!code && /^[a-z][a-z0-9_.-]{0,127}$/.test(failure.code))
        code = failure.code;
      else if (!transportCode && /^[A-Z][A-Z0-9_]{1,63}$/.test(failure.code))
        transportCode = failure.code;
    }
    if (!transportCode) {
      if (failure.name === 'TimeoutError') transportCode = 'TIMEOUT_ERR';
      else if (failure.name === 'AbortError') transportCode = 'ABORT_ERR';
    }
    const msg = String(failure.message ?? '');
    if (failure instanceof TypeError && /fetch failed/i.test(msg))
      sawFetchFailure = true;
    if (/proxy/i.test(msg)) sawProxyHint = true;
    if (failure.cause) queue.push(failure.cause);
    if (Array.isArray(failure.errors)) {
      for (const nested of failure.errors) queue.push(nested);
    }
  }
  let failureKind = 'unknown';
  if (
    step === 'flush_rotation' ||
    step === 'checkpoint_rotation' ||
    step === 'save_vault'
  ) {
    failureKind = 'vault_error';
  } else if (httpStatus !== undefined) {
    failureKind = 'http_error';
  } else if (transportCode && timeoutTransportCodes.has(transportCode)) {
    failureKind = 'timeout';
  } else if (
    transportCode &&
    (deterministicTlsCodes.has(transportCode) ||
      /(?:CERT|TLS|SSL)/.test(transportCode))
  ) {
    failureKind = 'tls_error';
  } else if (transportCode === 'ERR_PROXY_CONNECTION_FAILED' || sawProxyHint) {
    failureKind = 'proxy_error';
  } else if (
    (transportCode && transportFailureCodes.has(transportCode)) ||
    sawFetchFailure
  ) {
    failureKind = 'network_error';
  } else if (step === 'validate_tokens') {
    failureKind = 'credential_invalid';
  }
  return { failureKind, httpStatus, code, transportCode, correlationId };
}

function transientHealthFailure(error) {
  // Fetch can wrap transport errors in cause chains or AggregateError.errors
  // (e.g. Node dual-stack IPv4/IPv6 Happy Eyeballs failures).
  const queue = [error];
  const seen = new Set();
  let matchedTransport = false;
  let matchedFetchTypeError = false;
  for (let i = 0; i < queue.length && seen.size < 16; i++) {
    const failure = queue[i];
    if (!failure || typeof failure !== 'object' || seen.has(failure)) continue;
    seen.add(failure);
    if (Number.isInteger(failure.status)) {
      const { status } = failure;
      return (
        status === 408 || status === 429 || (status >= 500 && status < 600)
      );
    }
    if (deterministicTlsCodes.has(failure.code)) return false;
    if (
      failure.name === 'AbortError' ||
      failure.name === 'TimeoutError' ||
      transportFailureCodes.has(failure.code)
    )
      matchedTransport = true;
    if (
      failure instanceof TypeError &&
      /fetch failed/i.test(String(failure.message ?? '')) &&
      !/redirect/i.test(String(failure.cause ?? ''))
    )
      matchedFetchTypeError = true;
    if (failure.cause) queue.push(failure.cause);
    if (Array.isArray(failure.errors)) {
      for (const nested of failure.errors) queue.push(nested);
    }
  }
  return matchedTransport || matchedFetchTypeError;
}
const conflict = () =>
  Object.assign(new Error('common.conflict'), {
    status: 409,
    code: 'common.conflict',
  });
const unavailable = () =>
  Object.assign(new Error('common.unavailable'), {
    code: 'common.unavailable',
  });
const reasonFor = (error) =>
  ({
    'iam.uac_revalidation_rejected': 'revalidation_rejected',
    'iam.uac_revalidation_unreachable': 'revalidation_unreachable',
    'iam.provider_disabled': 'source_disabled',
    'iam.member_disabled': 'member_disabled',
    'iam.admin_disabled': 'admin_disabled',
  })[error.code] ?? 'revalidation_rejected';

// A proxy or dependent endpoint can return a generic 4xx during an outage.
// Only a credential/lifecycle decision from the platform is terminal.
const credentialRejected = (error) =>
  [400, 401, 403].includes(error.status) &&
  (error.code === 'common.unauthenticated' ||
    [
      'invalid_grant',
      'invalid_token',
      'expired_token',
      'uac_revalidation_rejected',
      'uac_revalidation_unreachable',
      'provider_disabled',
      'member_disabled',
      'admin_disabled',
    ].includes(
      typeof error.code === 'string' ? error.code.replace(/^iam\./, '') : '',
    ));

const employeeKey = (value) =>
  value.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());

const clientErrors = new Set([
  'invalid_client',
  'unauthorized_client',
  'invalid_request',
  'unsupported_grant_type',
  'invalid_scope',
  'invalid_config',
]);
const retryableProofErrors = new Set([
  'iam.uac_proof_subject_required',
  'iam.uac_proof_rejected',
  'iam.uac_proof_provider_required',
  'clock_skew',
]);
const maxProofRetryMs = 300000;
const clockSkewThresholdMs = 25000;
function isClockSkewError(error, now, observedServerTime) {
  if (error?.code === 'clock_skew') return true;
  if (error?.code !== 'iam.login_tx_expired') return false;
  const serverTime = Number.isFinite(error.serverTime)
    ? error.serverTime
    : observedServerTime;
  return (
    Number.isFinite(serverTime) &&
    Math.abs(serverTime - now) > clockSkewThresholdMs
  );
}
function loginFailure(error, fallbackCorrelationId) {
  const code =
    typeof error.code === 'string' &&
    /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(error.code)
      ? error.code
      : 'common.unavailable';
  const correlationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
    error.correlationId ?? '',
  )
    ? error.correlationId
    : fallbackCorrelationId;
  const shortCode = code.replace(/^iam\./, '');
  if (
    [
      'expired_token',
      'login_tx_expired',
      'device_expired',
      'clock_skew',
    ].includes(shortCode) ||
    error?.name === 'TimeoutError'
  )
    return {
      state: 'reauth_required',
      reason: 'expired',
      error: {
        code: error?.name === 'TimeoutError' ? 'expired_token' : code,
        correlationId,
      },
    };
  if (clientErrors.has(shortCode))
    return {
      state: 'signed_out',
      reason: 'platform_rejected',
      error: { code, correlationId },
    };
  if (error.status >= 400 && error.status < 500)
    return {
      state: 'signed_out',
      reason: 'login_denied',
      error: { code, correlationId },
    };
  return {
    state: 'unreachable',
    reason: 'offline',
    error: { code, correlationId },
  };
}

export class Broker extends EventEmitter {
  constructor({
    platform,
    vault,
    openBrowser,
    platformMigration,
    siteLoginOnly = false,
    log = (event) => void event,
    now = Date.now,
    mono = () => performance.now(),
    wait = delay,
    keepaliveGraceMs = 120000,
  }) {
    super();
    this.platform = platform;
    this.vault = vault;
    this.openBrowser = openBrowser;
    this.platformMigration = platformMigration;
    this.siteLoginOnly = siteLoginOnly;
    this.log = (event) => {
      try {
        log(event);
      } catch {
        if (!this.logFailed) console.error('Auriga diagnostic log unavailable');
        this.logFailed = true;
      }
    };
    this.now = now;
    this.mono = mono;
    this.wait = wait;
    this.keepaliveGraceMs = Math.max(0, keepaliveGraceMs);
    this.linkHealth = { state: 'healthy' };
    this.linkGraceVersion = 0;
    this.lastHealthSuccessMono = undefined;
    this.epoch = randomUUID();
    this.revision = 0;
    this.authState = 'signed_out';
    this.generation = 0;
    this.cache = new Map();
    this.inflight = new Set();
    this.record = { manualLoginRequired: false, revocations: [] };
    this.committedRevocations = new Set();
    this.persistence = Promise.resolve();
    this.health = Promise.resolve();
  }
  save() {
    const value = structuredClone(this.record);
    this.persistencePending = true;
    const pending = this.persistence
      .catch(() => {})
      .then(async () => {
        await this.vault.save(value);
        this.committedRevocations = new Set(
          Array.isArray(value.revocations) ? value.revocations : [],
        );
        // A failed or newer queued snapshot must still be flushed.
        if (this.persistence === pending) this.persistencePending = false;
      });
    this.persistence = pending;
    return pending;
  }
  async initialize() {
    this.record = (await this.vault.load()) ?? this.record;
    if (!Array.isArray(this.record.revocations))
      throw new Error('invalid vault');
    const issuer = this.issuer();
    const savedIssuer =
      this.record.tokensIssuer ??
      storedDeviceIssuer(this.record.tokens?.access_token);
    const migrated = this.platformMigration?.to === issuer;
    if (
      (savedIssuer && savedIssuer !== issuer) ||
      (!savedIssuer && (this.record.tokens || this.record.revocations.length))
    ) {
      // Never submit a different installation's saved grants to this issuer.
      const resumeLocalProof =
        migrated &&
        savedIssuer === this.platformMigration.from &&
        this.record.tokens &&
        this.record.manualLoginRequired === false;
      this.record = { manualLoginRequired: !resumeLocalProof, revocations: [] };
      if (migrated) {
        // Bind the clean record before proof so a failed exchange or restart
        // cannot reapply the migration exception.
        this.record.tokensIssuer = issuer;
        if (!resumeLocalProof) this.record.allowAutomaticProof = false;
        await this.save();
      }
      return this;
    }
    if (typeof this.record.proofFailureGeneration === 'string') {
      // Older versions used this pre-exchange marker for both an upstream outage
      // and a rejected proof. Recheck once through the current trusted source.
      // Logout, revocation and uncertain exchanges never carry this marker.
      delete this.record.proofFailureGeneration;
      if (!this.record.rejectedProofGeneration)
        this.record.manualLoginRequired = false;
      await this.save();
    }
    if (
      this.record.allowAutomaticProof === undefined &&
      this.record.manualLoginRequired &&
      this.record.tokensIssuer === this.issuer() &&
      !this.record.tokens &&
      !this.record.proofEmployee &&
      !this.record.rejectedProofGeneration
    ) {
      // Older vaults cannot distinguish a logout from an ended web session
      // here. Allow a fresh UAC proof through full platform verification.
      this.record.allowAutomaticProof = true;
      await this.save();
    }
    for (const token of this.record.revocations)
      this.committedRevocations.add(token);
    if (this.record.tokens && !this.record.manualLoginRequired) {
      this.linkHealth = { state: 'unreachable' };
      this.reason = 'shell_restarted';
      await this.check();
    }
    await this.drainRevocations();
    return this;
  }
  issuer() {
    return this.platform.config.issuer ?? this.platform.config.platformOrigin;
  }
  identityKey(projection = this.projection) {
    const id = projection?.identity;
    if (!id) return '';
    return JSON.stringify([
      id.tenantId,
      id.memberId,
      id.deviceId,
      id.providerId,
      id.uacSessionBinding?.sourceSessionId ?? null,
      id.uacSessionBinding?.authGeneration ?? null,
    ]);
  }
  canSelfHeal() {
    if (this.closed) return false;
    if (this.record.tokens && !this.record.manualLoginRequired) return true;
    return Boolean(
      this.localSource &&
      this.liveLocalSource(this.localSource.owner) &&
      !this.record.manualLoginRequired,
    );
  }
  // The wire contract has one state. A degraded link still projects the
  // verified authority, while an unreachable link fences all platform work.
  get state() {
    return this.linkHealth.state === 'unreachable'
      ? 'unreachable'
      : this.authState;
  }
  advanceGeneration() {
    const generation = ++this.generation;
    this.denialProbe = undefined;
    this.wakeController?.abort();
    this.wakeController = undefined;
    return generation;
  }
  transition(state, reason, projection) {
    clearTimeout(this.linkGraceTimer);
    const previousIdentityKey =
      this.identityKey(this.projection) || this.lastAuthenticatedIdentityKey;
    const nextIdentityKey = this.identityKey(projection);
    const identity = projection?.identity ?? this.projection?.identity;
    if (state === 'authenticating' || !reason) this.loginError = undefined;
    if (state === 'unreachable') {
      this.linkHealth = { state: 'unreachable' };
    } else {
      this.authState = state;
      this.linkHealth = { state: 'healthy' };
      this.lastHealthSuccessMono =
        state === 'authenticated' ? this.mono() : undefined;
    }
    this.reason = reason;
    this.projection = projection;
    this.revision++;
    const generationChanged =
      this.lastAuthenticatedGeneration !== undefined &&
      this.generation !== this.lastAuthenticatedGeneration;
    const identityChanged = Boolean(
      previousIdentityKey &&
      nextIdentityKey &&
      previousIdentityKey !== nextIdentityKey,
    );
    const invalidated =
      ['signed_out', 'revoked'].includes(state) ||
      (state === 'reauth_required' && !this.canSelfHeal()) ||
      generationChanged ||
      identityChanged;
    if (invalidated) {
      this.modelKeyCache = undefined;
      this.lastAuthenticatedRevisions?.clear();
      this.currentAuthenticatedRevision = undefined;
      this.lastAuthenticatedIdentityKey = '';
      this.lastAuthenticatedGeneration = undefined;
    }
    if (state === 'authenticated' && nextIdentityKey) {
      this.lastAuthenticatedRevisions ??= new Map();
      if (
        this.lastAuthenticatedGeneration !== this.generation ||
        this.lastAuthenticatedIdentityKey !== nextIdentityKey
      ) {
        this.lastAuthenticatedRevisions.clear();
      }
      this.lastAuthenticatedGeneration = this.generation;
      this.lastAuthenticatedIdentityKey = nextIdentityKey;
      this.recordAuthenticatedRevision(this.revision);
    } else if (
      !invalidated &&
      ['unreachable', 'reauth_required'].includes(state) &&
      this.lastAuthenticatedGeneration === this.generation &&
      this.lastAuthenticatedIdentityKey
    ) {
      this.recordAuthenticatedRevision(this.revision);
    }
    const snapshot = this.snapshot();
    this.log({
      ...(identity
        ? { tenantId: identity.tenantId, providerId: identity.providerId }
        : {}),
      stage: 'shell_identity',
      phase: 'end',
      result: 'success',
      state,
      reason,
      correlationId: randomUUID(),
      revision: this.revision,
    });
    if (invalidated) this.emit('identity_invalidated', snapshot);
    this.emit('changed', snapshot);
  }
  snapshot(pageOwner) {
    this.expireLinkGrace();
    if (
      this.state === 'authenticated' &&
      (this.now() >= this.tokenUntil || this.mono() >= this.tokenMonoUntil)
    )
      this.transition('reauth_required', 'expired');
    let state = this.state,
      reason = this.reason;
    if (
      state === 'authenticated' &&
      (this.now() >= this.tokenUntil || this.mono() >= this.tokenMonoUntil)
    ) {
      state = 'reauth_required';
      reason = 'expired';
    }
    const expiry = Math.max(
      this.now(),
      Math.min(
        this.now() + 30000,
        state === 'authenticated' ? this.tokenUntil : Infinity,
      ),
    );
    const inlineLogin =
      state === 'authenticating' && this.attempt?.owner === pageOwner
        ? this.attempt.inline?.view()
        : undefined;
    const candidate = {
      protocolVersion: 1,
      shellEpoch: this.epoch,
      revision: this.revision,
      state,
      expiresAt: new Date(expiry).toISOString(),
      ...(reason ? { reason } : {}),
      ...(this.attempt?.proof &&
      (state === 'authenticating' ||
        (state === 'unreachable' && this.attempt.retryAt !== undefined))
        ? { localUacProof: true }
        : {}),
      ...(this.loginError ? { loginError: this.loginError } : {}),
      ...(inlineLogin
        ? { inlineLogin: requireValid('ShellAuthInlineView', inlineLogin) }
        : {}),
      ...(state === 'authenticated' && this.projection ? this.projection : {}),
      ...(state === 'authenticating' &&
      this.attempt?.display &&
      this.attempt.owner === pageOwner
        ? { deviceAttempt: this.attempt.display }
        : {}),
    };
    try {
      return requireValid('ShellAuthSnapshot', candidate);
    } catch (error) {
      this.log({
        stage: 'shell_identity',
        phase: 'end',
        state,
        result: 'failure',
        reason: 'snapshot_validation_failed',
        errorCode: error?.code ?? 'common.validation_failed',
      });
      throw error;
    }
  }
  guard(epoch = this.epoch, revision = this.revision) {
    if (this.closed || this.snapshot().state !== 'authenticated')
      throw Object.assign(new Error('common.unauthenticated'), {
        code: 'common.unauthenticated',
      });
    if (epoch !== this.epoch || revision !== this.revision) throw conflict();
    return {
      epoch,
      revision,
      generation: this.generation,
      claims: this.claims,
      identity: this.projection.identity,
    };
  }
  assert(context, { allowRevisionAdvance = false } = {}) {
    if (allowRevisionAdvance) {
      if (this.closed || this.snapshot().state !== 'authenticated')
        throw Object.assign(new Error('common.unauthenticated'), {
          code: 'common.unauthenticated',
        });
      if (
        context.epoch !== this.epoch ||
        context.generation !== this.generation ||
        this.identityKey() !== this.identityKey({ identity: context.identity })
      )
        throw conflict();
      return;
    }
    this.guard(context.epoch, context.revision);
    if (context.generation !== this.generation) throw conflict();
  }
  async command(command, owner, page = false) {
    requireValid(page ? 'ShellAuthPageCommand' : 'ShellAuthCommand', command);
    if (this.closed) throw unavailable();
    for (const [key, value] of this.cache)
      if (value.until <= this.mono()) this.cache.delete(key);
    const hash = createHash('sha256')
      .update(JSON.stringify(command))
      .digest('hex');
    const key = command.requestId,
      previous = this.cache.get(key);
    if (previous) {
      if (previous.hash !== hash || previous.owner !== owner) throw conflict();
      return previous.result;
    }
    const discovery =
      command.action === 'snapshot' &&
      command.shellEpoch === ZERO &&
      command.expectedRevision === 0;
    if (
      !discovery &&
      (command.shellEpoch !== this.epoch ||
        command.expectedRevision !== this.revision)
    )
      throw conflict();
    if (this.cache.size >= 512) throw unavailable();
    const result = this.execute(command, owner);
    this.cache.set(key, { hash, owner, until: this.mono() + 30000, result });
    return result;
  }
  async execute(command, owner) {
    if (command.action === 'reconnect') {
      // Revalidate only the resident session. Never initiate login/proof admission
      // from a Team failure, signed-out state, or an in-progress login. Refresh
      // uses the existing token lock and generation fence against concurrent logout.
      if (
        this.record.tokens &&
        !this.record.manualLoginRequired &&
        !this.attempt
      )
        await this.track(this.refreshTokens(true));
    } else if (command.action === 'retry_local_uac') {
      if (!this.liveLocalSource(owner)) throw conflict();
      // Join only this owner's proof attempt. checkProof preserves busy,
      // interactive input and server backoff gates.
      if (this.attempt && (!this.attempt.proof || this.attempt.owner !== owner))
        throw conflict();
      if (!this.attempt && this.record.tokens) {
        // A resident session can be offline without needing another admission.
        if (this.record.manualLoginRequired) throw conflict();
        await this.track(this.refreshTokens(true));
      } else {
        this.track(this.checkProof(true));
      }
    } else if (
      command.action === 'inline_login' ||
      command.action === 'inline_advance'
    ) {
      if (command.action === 'inline_login') {
        if (this.state === 'authenticated' || this.attempt) throw conflict();
        this.attempt = {
          owner,
          generation: this.advanceGeneration(),
          controller: new AbortController(),
          correlationId: randomUUID(),
        };
        this.attempt.inline = new InlineLogin(
          this.platform,
          this.attempt.controller.signal,
        );
        this.transition('authenticating');
      }
      const attempt = this.attempt;
      if (!attempt?.inline || attempt.owner !== owner || attempt.busy)
        throw conflict();
      attempt.busy = true;
      try {
        await this.track(this.runInline(attempt, command.input));
      } finally {
        attempt.busy = false;
      }
    } else if (command.action === 'open_login') {
      if (this.siteLoginOnly)
        throw Object.assign(
          new Error('Sign in from the Auriga Desktop login dialog'),
          {
            code: 'common.forbidden',
            status: 403,
          },
        );
      if (this.state === 'authenticated' || this.attempt) throw conflict();
      this.begin(owner);
    } else if (
      command.action === 'cancel_login' ||
      command.action === 'skip_login'
    ) {
      if (
        command.action === 'skip_login' &&
        !['signed_out', 'authenticating', 'unreachable'].includes(this.state)
      )
        throw conflict();
      if (this.attempt && this.attempt.owner !== owner) throw conflict();
      this.cancel();
    } else if (command.action === 'logout') await this.logout();
    return {
      protocolVersion: 1,
      requestId: command.requestId,
      type: 'snapshot',
      snapshot: this.snapshot(owner),
    };
  }
  pageCommand(command, owner) {
    return this.command(command, owner, true);
  }
  subscribe(command, owner, send) {
    requireValid('ShellAuthCommand', command);
    if (
      command.action !== 'subscribe' ||
      command.shellEpoch !== this.epoch ||
      command.expectedRevision !== this.revision
    )
      throw conflict();
    const publish = () => {
      try {
        send({
          protocolVersion: 1,
          requestId: command.requestId,
          type: 'changed',
          snapshot: this.snapshot(owner),
        });
      } catch {
        this.log({
          stage: 'shell_identity',
          phase: 'end',
          result: 'failure',
          code: 'common.unavailable',
          correlationId: randomUUID(),
        });
      }
    };
    this.on('changed', publish);
    publish(); // listener installed before initial projection
    const timer = setInterval(publish, IPC_HEARTBEAT_MS);
    timer.unref();
    return () => {
      clearInterval(timer);
      this.off('changed', publish);
    };
  }
  track(job) {
    this.inflight.add(job);
    job.finally(() => this.inflight.delete(job)).catch(() => {});
    return job;
  }
  begin(owner) {
    const attempt = {
      owner,
      generation: this.advanceGeneration(),
      controller: new AbortController(),
      correlationId: randomUUID(),
    };
    this.attempt = attempt;
    this.transition('authenticating');
    this.track(this.runLogin(attempt));
  }
  async localUac(credential, owner) {
    if (this.closed) throw unavailable();
    if (credential) requireValid('ShellAuthLocalUacCredential', credential);
    if (this.localSource && this.localSource.owner !== owner) throw conflict();
    const previous = this.localSource;
    const changed =
      !credential ||
      (previous &&
        (previous.until <= this.mono() ||
          previous.credential.generation !== credential.generation ||
          (!this.attempt?.exchangeStarted &&
            previous.credential.token !== credential.token) ||
          employeeKey(previous.credential.empNo) !==
            employeeKey(credential.empNo)));
    if (changed && this.attempt?.proof) {
      const attempt = this.attempt;
      this.attempt = undefined;
      this.advanceGeneration();
      attempt.controller.abort();
      this.track(attempt.inline.cancel());
      this.loginError = undefined;
      this.transition('signed_out', 'account_changed');
    }
    this.localSource = credential
      ? {
          owner,
          credential: structuredClone(credential),
          until: this.mono() + 30000,
        }
      : undefined;
    if (
      credential &&
      this.record.proofEmployee &&
      this.record.tokens &&
      employeeKey(this.record.proofEmployee) !== employeeKey(credential.empNo)
    ) {
      await this.logout({ allowAutomaticProof: false });
      this.transition('reauth_required', 'account_changed');
    }
    // Local proof renewals extend an IPC lease, not a platform credential.
    // A resident grant has one background scheduler (pollHealth), including
    // its outage backoff. Admission without a grant keeps the proof gates.
    if (credential && !this.record.tokens) this.track(this.check());
  }
  clearLocalUac(owner) {
    if (this.localSource?.owner === owner) return this.localUac(null, owner);
  }
  liveLocalSource(owner) {
    const source = this.localSource;
    return source && source.owner === owner && source.until > this.mono();
  }
  async checkProof(explicit = false) {
    const source = this.localSource;
    if (!source || !this.liveLocalSource(source.owner)) return;
    let attempt = this.attempt;
    if (!attempt) {
      const blockedGeneration = this.record.rejectedProofGeneration;
      if (
        this.record.tokens ||
        (!explicit &&
          this.record.manualLoginRequired &&
          !this.record.allowAutomaticProof &&
          (!blockedGeneration ||
            blockedGeneration === source.credential.generation))
      )
        return;
      attempt = {
        owner: source.owner,
        proof: source.credential,
        startedMono: this.mono(),
        generation: this.advanceGeneration(),
        controller: new AbortController(),
        correlationId: randomUUID(),
      };
      attempt.inline = new InlineLogin(
        this.platform,
        attempt.controller.signal,
      );
      this.attempt = attempt;
    }
    if (
      !attempt.proof ||
      attempt.busy ||
      attempt.waitingForInput ||
      (attempt.retryAt ?? 0) > this.mono()
    )
      return;
    attempt.busy = true;
    if (!attempt.failures) this.transition('authenticating');
    this.log({
      stage: 'device_authorization',
      phase: 'start',
      result: 'requested',
      chain: 'login',
      correlationId: attempt.correlationId,
      attempt: (attempt.failures ?? 0) + 1,
    });
    try {
      await this.runInline(attempt);
    } finally {
      attempt.busy = false;
    }
  }
  async runInline(attempt, input) {
    let tokens;
    try {
      if (input) await attempt.inline.advance(input);
      else if (attempt.proof)
        await attempt.inline.startProof(attempt.proof, this.now());
      else await attempt.inline.start();
      if (!this.current(attempt)) {
        await attempt.inline.cancel();
        return;
      }
      if (attempt.proof && attempt.inline.completed) {
        // The code is single-use. Persist the recovery gate BEFORE exchange so a lost
        // response or process crash cannot silently mint a second device on restart.
        this.record.manualLoginRequired = true;
        this.record.allowAutomaticProof = false;
        delete this.record.rejectedProofGeneration;
        await this.save();
        if (!this.current(attempt)) return;
        attempt.exchangeStarted = true;
      }
      tokens = await attempt.inline.tokens();
      if (!this.current(attempt)) {
        if (tokens) await this.queueRevoke(tokens);
        return;
      }
      if (!tokens) {
        if (attempt.proof) attempt.waitingForInput = true;
        this.transition('authenticating');
        return;
      }
      const verified = await this.validateTokens(tokens);
      if (!this.current(attempt)) {
        await this.queueRevoke(tokens);
        return;
      }
      if (
        attempt.proof &&
        verified.projection.identity.providerId !== attempt.inline.providerId
      )
        throw conflict();
      this.record.tokens = tokens;
      this.record.tokensIssuer = this.issuer();
      this.record.manualLoginRequired = false;
      delete this.record.allowAutomaticProof;
      delete this.record.rejectedProofGeneration;
      if (attempt.proof) this.record.proofEmployee = attempt.proof.empNo;
      else delete this.record.proofEmployee;
      await this.save();
      if (!this.current(attempt)) {
        if (this.record.tokens === tokens) delete this.record.tokens;
        await this.queueRevoke(tokens);
        return;
      }
      this.attempt = undefined;
      this.acceptVerified(verified);
      this.transition('authenticated', undefined, verified.projection);
      if (attempt.proof)
        this.log({
          stage: 'device_authorization',
          phase: 'end',
          result: 'success',
          chain: 'login',
          correlationId: attempt.correlationId,
          durationMs: Math.max(
            0,
            Math.floor(this.mono() - attempt.startedMono),
          ),
        });
    } catch (error) {
      if (this.record.tokens === tokens) delete this.record.tokens;
      if (tokens) await this.queueRevoke(tokens).catch(() => {});
      if (!this.current(attempt)) return;
      const clockSkew = isClockSkewError(
        error,
        this.now(),
        this.platform.observedServerTime?.(),
      );
      const effectiveError = clockSkew
        ? Object.assign(new Error('clock_skew'), {
            code: 'clock_skew',
            status: error.status,
            correlationId: error.correlationId,
          })
        : error;
      const beforeExchange =
        attempt.proof && !attempt.exchangeStarted && !input;
      const expiredTransaction =
        !clockSkew &&
        ['iam.login_tx_expired', 'expired_token'].includes(effectiveError.code);
      if (
        beforeExchange &&
        !clockSkew &&
        (expiredTransaction ||
          effectiveError.status === 429 ||
          !effectiveError.status ||
          effectiveError.status >= 500)
      ) {
        if (expiredTransaction) {
          // The server rejected the old login transaction before exchange. A new
          // cookie jar, nonce and PKCE verifier can safely start another one.
          await attempt.inline.cancel();
          if (!this.current(attempt)) return;
          attempt.inline = new InlineLogin(
            this.platform,
            attempt.controller.signal,
          );
        }
        attempt.failures = (attempt.failures ?? 0) + 1;
        attempt.retryAt =
          this.mono() +
          Math.min(
            maxProofRetryMs,
            5000 * 2 ** Math.min(attempt.failures - 1, 6),
          );
        const reason =
          effectiveError.status === 429 ? 'rate_limited' : 'offline';
        this.loginError = loginFailure(
          effectiveError,
          attempt.correlationId,
        ).error;
        if (this.state !== 'unreachable' || this.reason !== reason)
          this.transition('unreachable', reason);
        this.logLoginFailure(effectiveError, this.loginError);
        return;
      }
      if (attempt.proof) {
        const hardGate =
          this.record.manualLoginRequired &&
          !this.record.allowAutomaticProof &&
          !this.record.rejectedProofGeneration;
        this.record.manualLoginRequired = true;
        this.record.allowAutomaticProof = false;
        if (
          !hardGate &&
          beforeExchange &&
          retryableProofErrors.has(effectiveError.code)
        )
          this.record.rejectedProofGeneration = attempt.proof.generation;
        else delete this.record.rejectedProofGeneration;
        await this.save();
      }
      if (!this.current(attempt)) return;
      await attempt.inline.cancel();
      if (!this.current(attempt)) return;
      this.attempt = undefined;
      const failure = loginFailure(effectiveError, attempt.correlationId);
      if (attempt.proof) {
        failure.state = 'reauth_required';
        if (effectiveError.code === 'iam.provider_disabled')
          failure.reason = 'source_disabled';
        if (effectiveError.status === 429) failure.reason = 'rate_limited';
      }
      this.loginError = failure.error;
      this.transition(failure.state, failure.reason);
      this.logLoginFailure(effectiveError, failure.error);
    }
  }
  logLoginFailure(error, { code, correlationId }) {
    this.log({
      stage: 'device_authorization',
      phase: 'end',
      result: 'failure',
      code,
      correlationId,
      httpStatus: error.status,
    });
  }
  current(attempt) {
    return (
      !this.closed &&
      this.attempt === attempt &&
      attempt.generation === this.generation &&
      !attempt.controller.signal.aborted &&
      (!attempt.proof ||
        (this.localSource?.owner === attempt.owner &&
          this.localSource.until > this.mono() &&
          this.localSource.credential.generation === attempt.proof.generation &&
          employeeKey(this.localSource.credential.empNo) ===
            employeeKey(attempt.proof.empNo)))
    );
  }
  cancel() {
    const attempt = this.attempt;
    this.attempt = undefined;
    this.advanceGeneration();
    if (attempt?.proof) {
      this.record.manualLoginRequired = true;
      this.record.allowAutomaticProof = false;
      delete this.record.rejectedProofGeneration;
      this.track(this.save());
    }
    if (attempt?.inline) this.track(attempt.inline.cancel());
    attempt?.controller.abort();
    // RFC8628 has no pre-approval revocation endpoint: stop polling. IAM expires
    // the unused grant; a response already in flight is revoked below.
    this.loginError = undefined;
    this.transition('signed_out');
  }
  async queueRevoke(tokens, identity) {
    if (!tokens) return;
    this.record.tokensIssuer ??= this.issuer();
    const correlationId = randomUUID(),
      metadata = {
        correlationId,
        clientId: tokens.client_id ?? this.platform.config.clientId,
        ...(identity
          ? { tenantId: identity.tenantId, providerId: identity.providerId }
          : {}),
      };
    this.log({
      ...metadata,
      stage: 'session_revoke',
      phase: 'start',
      result: 'requested',
      chain: 'revocation',
    });
    this.record.revocationBindings ??= {};
    for (const token of [tokens.refresh_token, tokens.access_token])
      if (
        typeof token === 'string' &&
        token &&
        !this.record.revocations.includes(token)
      ) {
        this.record.revocations.push(token);
        this.record.revocationBindings[
          createHash('sha256').update(token).digest('hex')
        ] = metadata;
      }
    await this.save();
    this.log({
      ...metadata,
      stage: 'session_revoke',
      phase: 'end',
      result: 'committed',
      chain: 'revocation',
    });
    await this.drainRevocations();
  }
  async drainRevocations() {
    if (this.draining) {
      await this.draining;
      if (
        !this.closed &&
        this.record.revocations.some((t) => this.committedRevocations.has(t))
      ) {
        return this.drainRevocations();
      }
      return;
    }
    this.draining = (async () => {
      for (const token of [...this.record.revocations]
        .filter((t) => this.committedRevocations.has(t))
        .slice(0, 4)) {
        const hash = createHash('sha256').update(token).digest('hex'),
          metadata = this.record.revocationBindings?.[hash] ?? {
            correlationId: randomUUID(),
          };
        const started = this.mono();
        this.log({
          ...metadata,
          stage: 'session_revoke',
          phase: 'start',
          result: 'requested',
          chain: 'revocation',
          tokenHashPrefix: hash.slice(0, 12),
        });
        try {
          const result = await this.platform.revoke(token, metadata.clientId);
          this.record.revocations = this.record.revocations.filter(
            (t) => t !== token,
          );
          this.committedRevocations.delete(token);
          if (this.record.revocationBindings)
            delete this.record.revocationBindings[hash];
          try {
            await this.save();
          } catch (error) {
            if (!this.record.revocations.includes(token))
              this.record.revocations.push(token);
            this.committedRevocations.add(token);
            this.record.revocationBindings ??= {};
            this.record.revocationBindings[hash] = metadata;
            throw error;
          }
          this.log({
            ...metadata,
            correlationId: result?.correlationId ?? metadata.correlationId,
            stage: 'session_revoke',
            phase: 'end',
            result: 'propagated',
            chain: 'revocation',
            durationMs: Math.max(0, Math.floor(this.mono() - started)),
            tokenHashPrefix: hash.slice(0, 12),
          });
        } catch {
          this.log({
            ...metadata,
            stage: 'session_revoke',
            phase: 'end',
            result: 'failure',
            chain: 'revocation',
          });
          break;
        }
      }
    })();
    try {
      await this.draining;
    } finally {
      this.draining = undefined;
    }
  }
  async runLogin(attempt) {
    const signal = attempt.controller.signal;
    this.log({
      stage: 'device_authorization',
      phase: 'start',
      result: 'waiting',
      correlationId: attempt.correlationId,
    });
    let tokens;
    try {
      const grant = await this.platform.begin(signal);
      attempt.correlationId = grant.correlationId ?? attempt.correlationId;
      if (!this.current(attempt)) return;
      if (
        typeof grant.device_code !== 'string' ||
        grant.device_code.length > 16384 ||
        !grant.device_code ||
        typeof grant.user_code !== 'string' ||
        grant.user_code.length > 128 ||
        !Number.isSafeInteger(grant.expires_in) ||
        grant.expires_in < 1 ||
        grant.expires_in > 900
      )
        throw new Error('invalid device grant');
      const url = new URL(grant.verification_uri);
      if (
        // Same scheme as the trusted platform: HTTPS, or the confirmed IP binding.
        url.protocol !==
          new URL(this.platform.config.platformOrigin).protocol ||
        url.origin !== this.platform.config.platformOrigin ||
        url.pathname !== '/device' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Error('untrusted verification page');
      // Never trust a platform-supplied redirect without binding its public
      // user code to this exact grant. Legacy platforms can omit the complete URI.
      const complete = new URL(grant.verification_uri_complete ?? url.href);
      if (
        grant.verification_uri_complete !== undefined &&
        (complete.origin !== url.origin ||
          complete.pathname !== '/device' ||
          complete.username ||
          complete.password ||
          complete.hash ||
          [...complete.searchParams.keys()].join(',') !== 'user_code' ||
          complete.searchParams.get('user_code') !== grant.user_code)
      )
        throw new Error('untrusted complete verification page');
      const browserCode = grant.user_code.replaceAll('-', '').toUpperCase();
      if (!/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(browserCode))
        throw new Error('invalid device user code');
      complete.pathname = '/device/' + browserCode;
      complete.search = '';
      const until = this.mono() + grant.expires_in * 1000;
      let interval = Math.max(
        5,
        Number.isSafeInteger(grant.interval) ? grant.interval : 5,
      );
      if (interval > 60) throw new Error('invalid interval');
      attempt.display = requireValid('ShellAuthDeviceAttempt', {
        attemptId: randomUUID(),
        pageOwner: attempt.owner,
        userCode: grant.user_code,
        expiresAt: new Date(this.now() + grant.expires_in * 1000).toISOString(),
        verificationRequired: true,
      });
      this.transition('authenticating');
      if (this.record.manualLoginRequired)
        complete.searchParams.set('mode', 'manual');
      await this.openBrowser(complete.href);
      while (this.current(attempt) && this.mono() < until) {
        await this.wait(interval * 1000, undefined, { signal });
        if (!this.current(attempt) || this.mono() >= until) break;
        try {
          this.log({
            stage: 'device_poll',
            phase: 'start',
            result: 'waiting',
            chain: 'login',
            correlationId: randomUUID(),
            parentCorrelationId: attempt.correlationId,
          });
          tokens = await this.platform.poll(grant.device_code, signal);
          this.log({
            stage: 'device_poll',
            phase: 'end',
            result: 'success',
            correlationId: tokens.correlationId ?? attempt.correlationId,
            parentCorrelationId: attempt.correlationId,
          });
          break;
        } catch (error) {
          this.log({
            stage: 'device_poll',
            phase: 'end',
            result: ['authorization_pending', 'slow_down'].includes(error.code)
              ? 'waiting'
              : 'failure',
            correlationId: error.correlationId ?? randomUUID(),
            parentCorrelationId: attempt.correlationId,
          });
          if (error.code === 'authorization_pending') continue;
          if (error.code === 'slow_down') {
            interval = Math.min(60, interval + 5);
            continue;
          }
          throw error;
        }
      }
      if (!tokens) {
        if (this.current(attempt)) {
          this.attempt = undefined;
          this.transition('reauth_required', 'expired');
        }
        return;
      }
      if (!this.current(attempt)) {
        await this.queueRevoke(tokens);
        return;
      }
      const verified = await this.validateTokens(tokens);
      if (!this.current(attempt)) {
        await this.queueRevoke(tokens);
        return;
      }
      const old = this.record.tokens,
        oldIdentity = this.projection?.identity;
      this.record.tokens = tokens;
      this.record.tokensIssuer = this.issuer();
      this.record.manualLoginRequired = false;
      delete this.record.allowAutomaticProof;
      delete this.record.rejectedProofGeneration;
      await this.save();
      if (!this.current(attempt)) {
        await this.queueRevoke(tokens);
        return;
      }
      this.attempt = undefined;
      this.acceptVerified(verified);
      this.transition('authenticated', undefined, verified.projection);
      if (old) await this.queueRevoke(old, oldIdentity);
      this.log({
        stage: 'device_authorization',
        phase: 'end',
        result: 'success',
        correlationId: attempt.correlationId,
      });
    } catch (error) {
      if (this.record.tokens === tokens) delete this.record.tokens;
      if (tokens) await this.queueRevoke(tokens).catch(() => {});
      if (this.current(attempt)) {
        this.attempt = undefined;
        const failure = loginFailure(error, attempt.correlationId);
        this.loginError = failure.error;
        this.transition(failure.state, failure.reason);
      }
      this.log({
        stage: 'device_authorization',
        phase: 'end',
        result: signal.aborted ? 'cancelled' : 'failure',
        correlationId: this.loginError?.correlationId ?? attempt.correlationId,
        ...(this.loginError ? { code: this.loginError.code } : {}),
      });
    }
  }
  async validateTokens(tokens, expected) {
    if (
      tokens.token_type?.toLowerCase() !== 'bearer' ||
      tokens.scope !== 'auriga.connect' ||
      typeof tokens.refresh_token !== 'string' ||
      !tokens.refresh_token ||
      tokens.refresh_token.length > 16384
    )
      throw new Error('invalid token response');
    const claims = await this.platform.verifyDevice(
      tokens.access_token,
      expected,
    );
    const projection = await this.platform.profile(
      tokens.access_token,
      claims,
      tokens.client_id,
    );
    if (
      expected &&
      this.verifiedIdentityKey &&
      this.identityKey(projection) !== this.verifiedIdentityKey
    )
      throw Object.assign(new Error('source binding changed'), {
        status: 403,
        code: 'iam.provider_disabled',
      });
    const tokenUntil = Math.min(
      claims.exp * 1000,
      projection.expiresAt ? Date.parse(projection.expiresAt) : Infinity,
    );
    if (!Number.isFinite(tokenUntil) || tokenUntil <= this.now())
      throw unavailable();
    return {
      claims,
      tokenUntil,
      sourceUntil: projection.expiresAt
        ? Date.parse(projection.expiresAt)
        : tokenUntil,
      tokenMonoUntil: this.mono() + Math.max(0, tokenUntil - this.now()),
      projection: {
        identity: projection.identity,
        ...(projection.uacLoginInfo
          ? { uacLoginInfo: projection.uacLoginInfo }
          : {}),
      },
    };
  }
  acceptVerified(verified) {
    this.claims = verified.claims;
    this.verifiedIdentityKey = this.identityKey(verified.projection);
    this.tokenUntil = verified.tokenUntil;
    this.sourceUntil = verified.sourceUntil;
    this.tokenMonoUntil = verified.tokenMonoUntil;
    this.tokenLifetimeMs = Math.max(0, verified.tokenUntil - this.now());
  }
  notePlatformAlive(context) {
    // A response from a superseded identity or an expired session cannot
    // suppress its successor's health check or restore authority.
    // Even a public diagnostic may succeed while IAM is unavailable.
    if (this.denialProbe?.pending) return;
    try {
      this.assert(context, { allowRevisionAdvance: true });
    } catch {
      return;
    }
    this.markLinkHealthy();
  }
  recheckDeniedSession(context, token) {
    // A denied business operation is neither a keepalive nor proof of
    // revocation. Only the normal IAM check can invalidate the current grant.
    this.assert(context, { allowRevisionAdvance: true });
    if (token !== this.record.tokens?.access_token) return;
    const now = this.mono();
    this.denialProbe = {
      retryAt: this.denialProbe?.retryAt ?? 0,
      pending: true,
    };
    if (
      this.tokenRefreshing ||
      now < this.denialProbe.retryAt ||
      (this.linkHealth.state === 'degraded' && now < this.linkHealth.retryAt)
    )
      return;
    this.track(this.refreshTokens(false, context.generation));
  }
  markLinkHealthy() {
    clearTimeout(this.linkGraceTimer);
    this.linkHealth = { state: 'healthy' };
    this.lastHealthSuccessMono = this.mono();
  }
  expireLinkGrace() {
    const link = this.linkHealth;
    if (
      !this.closed &&
      link.state === 'degraded' &&
      this.mono() >= link.since + this.keepaliveGraceMs
    ) {
      this.linkGraceVersion++;
      this.transition('unreachable', 'offline');
      return true;
    }
    return false;
  }
  refreshMargin() {
    return Math.max(
      60000,
      Math.min(300000, Math.floor((this.tokenLifetimeMs ?? 0) * 0.2)),
    );
  }
  async pollHealth(wakeJump = false) {
    if (this.closed || this.expireLinkGrace()) return;
    if (wakeJump) {
      const generation = this.generation;
      const { signal } = (this.wakeController ??= new AbortController());
      // A resume may precede interface and route restoration. Revalidate
      // normally after a brief settle, retaining the existing network grace.
      try {
        await this.wait(
          WAKE_SETTLE_MS + Math.floor(Math.random() * 3000),
          undefined,
          { ref: false, signal },
        );
      } catch (error) {
        if (!signal.aborted) throw error;
        return;
      }
      if (generation !== this.generation || this.closed) return;
      return this.check();
    }
    const nowMono = this.mono();
    if (this.localSource?.until <= nowMono)
      await this.clearLocalUac(this.localSource.owner);
    const link = this.linkHealth;
    const tokenRemaining = Math.min(
      this.tokenUntil - this.now(),
      this.tokenMonoUntil - nowMono,
    );
    if (
      link.state === 'unreachable' &&
      this.record.tokens &&
      nowMono < link.retryAt
    )
      return;
    if (
      link.state === 'degraded' &&
      nowMono < link.retryAt &&
      tokenRemaining > 5000
    )
      return;
    const margin = Math.max(KEEPALIVE_TOKEN_MARGIN_MS, this.refreshMargin());
    if (this.denialProbe?.pending && nowMono >= this.denialProbe.retryAt)
      return this.check();
    if (
      link.state === 'healthy' &&
      this.authState === 'authenticated' &&
      nowMono - this.lastHealthSuccessMono < KEEPALIVE_MS &&
      tokenRemaining > margin &&
      !this.persistencePending &&
      !this.uncommittedRotation &&
      !this.record.revocations.length
    )
      return;
    return this.check();
  }
  degradeLink() {
    const nowMono = this.mono();
    const link = this.linkHealth;
    const since = link.since ?? nowMono;
    const graceDeadline = since + this.keepaliveGraceMs;
    if (nowMono >= graceDeadline) return false;
    const failures = (link.failures ?? 0) + 1;
    this.linkHealth = {
      state: 'degraded',
      since,
      failures,
      retryAt: Math.min(
        graceDeadline,
        nowMono + DEGRADED_RETRY_MS * 2 ** Math.min(failures - 1, 2),
      ),
    };
    if (link.state !== 'degraded') {
      const expire = () => {
        this.expireLinkGrace();
        if (!this.closed && this.linkHealth.state === 'degraded') {
          this.linkGraceTimer = setTimeout(
            expire,
            Math.max(1, graceDeadline - this.mono()),
          );
          this.linkGraceTimer.unref();
        }
      };
      this.linkGraceTimer = setTimeout(expire, this.keepaliveGraceMs);
      this.linkGraceTimer.unref();
    }
    this.log({
      stage: 'shell_identity_keepalive',
      phase: 'end',
      result: 'degraded',
      failures,
      correlationId: randomUUID(),
    });
    return true;
  }
  check(forceRefresh = false) {
    if (this.checking) {
      if (forceRefresh && !this.checkingForce) {
        return this.checking.finally(() => {}).then(() => this.check(true));
      }
      return this.checking;
    }
    this.checkingForce = forceRefresh;
    this.health = this.health
      .catch(() => {})
      .then(() => this.checkOnce(forceRefresh));
    this.checking = this.health.finally(() => {
      this.checking = undefined;
      this.checkingForce = false;
    });
    return this.checking;
  }
  recordAuthenticatedRevision(revision) {
    this.lastAuthenticatedRevisions ??= new Map();
    const now = this.mono();
    if (
      this.currentAuthenticatedRevision !== undefined &&
      this.currentAuthenticatedRevision !== revision &&
      this.lastAuthenticatedRevisions.has(this.currentAuthenticatedRevision)
    ) {
      this.lastAuthenticatedRevisions.set(
        this.currentAuthenticatedRevision,
        now + 60000,
      );
    }
    this.currentAuthenticatedRevision = revision;
    this.lastAuthenticatedRevisions.set(revision, Infinity);
    for (const [rev, until] of this.lastAuthenticatedRevisions) {
      if (rev !== revision && until <= now)
        this.lastAuthenticatedRevisions.delete(rev);
    }
    while (this.lastAuthenticatedRevisions.size > 32) {
      const oldest = [...this.lastAuthenticatedRevisions.keys()].find(
        (k) => k !== revision,
      );
      if (oldest === undefined) break;
      this.lastAuthenticatedRevisions.delete(oldest);
    }
  }
  hasAuthenticatedRevision(revision) {
    if (revision === this.currentAuthenticatedRevision) return true;
    const until = this.lastAuthenticatedRevisions?.get(revision);
    if (until === undefined) return false;
    if (until <= this.mono()) {
      this.lastAuthenticatedRevisions.delete(revision);
      return false;
    }
    return true;
  }
  async ensureAuthenticated({
    forceRefresh = false,
    timeoutMs = 8000,
    expectedRevision,
    expectedGeneration,
    expectedIdentityKey,
    rejectedAccessToken,
  } = {}) {
    this.expireLinkGrace();
    if (this.closed)
      throw Object.assign(new Error('common.unauthenticated'), {
        code: 'common.unauthenticated',
      });
    const anchorGeneration =
      expectedGeneration ?? this.lastAuthenticatedGeneration;
    const anchorIdentityKey =
      expectedIdentityKey ?? this.lastAuthenticatedIdentityKey;
    if (
      expectedRevision !== undefined &&
      !this.hasAuthenticatedRevision(expectedRevision)
    ) {
      throw conflict();
    }
    if (
      anchorGeneration === undefined ||
      !anchorIdentityKey ||
      this.generation !== anchorGeneration
    ) {
      throw Object.assign(new Error('common.unauthenticated'), {
        code: 'common.unauthenticated',
      });
    }
    const assertSameAnchor = () => {
      if (
        this.closed ||
        this.generation !== anchorGeneration ||
        this.identityKey() !== anchorIdentityKey
      ) {
        throw Object.assign(new Error('common.unauthenticated'), {
          code: 'common.unauthenticated',
        });
      }
    };
    const currentState = this.snapshot().state;
    // A late 401 for a previous access token must not rotate (or revoke) the
    // successor session. The identity/generation anchor above is still mandatory.
    if (
      forceRefresh &&
      rejectedAccessToken &&
      this.record.tokens?.access_token !== rejectedAccessToken &&
      currentState === 'authenticated'
    ) {
      assertSameAnchor();
      return this.guard();
    }
    const nearExpiry =
      !Number.isFinite(this.tokenUntil) ||
      this.tokenUntil - this.now() < 5000 ||
      this.mono() >= this.tokenMonoUntil - 5000;
    if (!forceRefresh && currentState === 'authenticated' && !nearExpiry) {
      assertSameAnchor();
      return this.guard();
    }
    if (!this.canSelfHeal()) {
      if (currentState === 'unreachable') throw unavailable();
      throw Object.assign(new Error('common.unauthenticated'), {
        code: 'common.unauthenticated',
      });
    }
    const deadline = this.mono() + Math.max(1000, timeoutMs);
    let timer;
    let onInvalidated;
    let onRefreshed;
    let refreshedResult;
    try {
      refreshedResult = await Promise.race([
        this.refreshTokens(forceRefresh, anchorGeneration),
        new Promise((resolve, reject) => {
          onInvalidated = () =>
            reject(
              Object.assign(new Error('common.unauthenticated'), {
                code: 'common.unauthenticated',
              }),
            );
          onRefreshed = (info) => {
            if (
              info?.generation === anchorGeneration &&
              (!forceRefresh || info?.rotated) &&
              this.state === 'authenticated' &&
              this.generation === anchorGeneration &&
              this.identityKey() === anchorIdentityKey
            ) {
              resolve(info);
            }
          };
          this.once('identity_invalidated', onInvalidated);
          this.on('auth_refreshed', onRefreshed);
          timer = setTimeout(
            () => reject(unavailable()),
            Math.max(1000, deadline - this.mono()),
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (onInvalidated) this.off('identity_invalidated', onInvalidated);
      if (onRefreshed) this.off('auth_refreshed', onRefreshed);
    }
    const after = this.snapshot().state;
    if (after === 'authenticated') {
      assertSameAnchor();
      if (
        forceRefresh &&
        (refreshedResult?.generation !== anchorGeneration ||
          !refreshedResult?.rotated)
      ) {
        throw Object.assign(new Error('common.unauthenticated'), {
          code: 'common.unauthenticated',
        });
      }
      return this.guard();
    }
    if (after === 'unreachable') throw unavailable();
    throw Object.assign(new Error('common.unauthenticated'), {
      code: 'common.unauthenticated',
    });
  }
  withTokenLock(work) {
    const prev = this.tokenQueue ?? Promise.resolve();
    const run = prev.catch(() => {}).then(work);
    this.tokenQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  async flushRotation() {
    const pending = this.uncommittedRotation;
    if (!pending || pending !== this.record.tokens) return;
    await this.save();
    if (this.uncommittedRotation === pending)
      this.uncommittedRotation = undefined;
  }
  async checkpointRotation(previous, next) {
    if (
      typeof next?.refresh_token !== 'string' ||
      !next.refresh_token ||
      next.refresh_token.length > 16384
    )
      throw unavailable();
    if (next.refresh_token === previous.refresh_token) return;
    // IAM has consumed the old grant. Preserve its successor before any
    // other request can fail, without storing the unchecked access token.
    this.record.tokens = { ...previous, refresh_token: next.refresh_token };
    this.record.tokensIssuer = this.issuer();
    this.uncommittedRotation = this.record.tokens;
    await this.flushRotation();
  }
  refreshTokens(forceRefresh = false, expectedGeneration = this.generation) {
    const targetGeneration = expectedGeneration;
    if (this.closed || this.generation !== targetGeneration) {
      return Promise.resolve({ rotated: false, generation: this.generation });
    }
    if (this.tokenRefreshing) {
      if (
        this.tokenRefreshingGeneration !== targetGeneration ||
        (forceRefresh && !this.tokenRefreshingForce)
      ) {
        return this.tokenRefreshing
          .finally(() => {})
          .then(() => this.refreshTokens(forceRefresh, targetGeneration));
      }
      return this.tokenRefreshing;
    }
    this.tokenRefreshingForce = forceRefresh;
    this.tokenRefreshingGeneration = targetGeneration;
    let toRevoke;
    const run = this.withTokenLock(async () => {
      this.expireLinkGrace();
      if (
        this.closed ||
        !this.record.tokens ||
        this.attempt ||
        this.generation !== targetGeneration
      )
        return { rotated: false, generation: this.generation };
      const generation = this.generation,
        old = this.record.tokens;
      // Only a successful IAM check started after a denial can clear it.
      // A newer denial replaces this object while this request is in flight.
      const denial = this.denialProbe;
      if (denial?.pending)
        denial.retryAt = this.mono() + DENIAL_PROBE_INTERVAL_MS;
      const linkGraceVersion = this.linkGraceVersion;
      const staleLinkProbe = () => {
        this.expireLinkGrace();
        return linkGraceVersion !== this.linkGraceVersion;
      };
      const linkAtStart = this.linkHealth;
      const startedMono = this.mono();
      let step = 'token_refresh';
      let next;
      let saveAttempted = false;
      try {
        if (this.uncommittedRotation === old) {
          step = 'flush_rotation';
          saveAttempted = true;
          await this.flushRotation();
          if (generation !== this.generation || this.closed)
            return { rotated: false, generation };
        }
        const refreshMargin = this.refreshMargin();
        const refresh =
          forceRefresh ||
          !this.claims ||
          this.tokenUntil - this.now() < refreshMargin ||
          this.mono() >= this.tokenMonoUntil - refreshMargin ||
          this.state === 'unreachable' ||
          this.state === 'reauth_required';
        step = 'token_refresh';
        next = refresh
          ? await this.platform.refresh(old.refresh_token, old.client_id)
          : old;
        const closingCurrentRecord = this.closed && this.record.tokens === old;
        if (generation !== this.generation && !closingCurrentRecord) {
          if (next !== old) toRevoke = next;
          return { rotated: false, generation };
        }
        if (next !== old) {
          step = 'checkpoint_rotation';
          saveAttempted = true;
          await this.checkpointRotation(old, next);
        }
        if (generation !== this.generation || this.closed) {
          if (next !== old && (!this.closed || !this.record.tokens))
            toRevoke = next;
          return { rotated: false, generation };
        }
        step = 'validate_tokens';
        const verified = await this.validateTokens(next, this.claims);
        // An unchanged credential deadline must not gain monotonic lifetime
        // when a no-rotation probe follows a backward wall-clock jump.
        if (!refresh && verified.tokenUntil <= this.tokenUntil)
          verified.tokenMonoUntil = Math.min(
            verified.tokenMonoUntil,
            this.tokenMonoUntil,
          );
        if (generation !== this.generation || this.closed) {
          if (next !== old && (!this.closed || !this.record.tokens))
            toRevoke = next;
          return { rotated: false, generation };
        }
        const issuer = this.issuer();
        // Validation above is mandatory even for a no-op health check. Only
        // skip persistence when no refresh or outstanding write needs durability.
        const needsSave =
          refresh ||
          next !== old ||
          this.record.tokensIssuer !== issuer ||
          this.persistencePending ||
          this.uncommittedRotation === this.record.tokens;
        this.record.tokens = next;
        this.record.tokensIssuer = issuer;
        if (needsSave) {
          step = 'save_vault';
          saveAttempted = true;
          await this.save();
        }
        if (generation !== this.generation || this.closed) {
          if (next !== old && (!this.closed || !this.record.tokens))
            toRevoke = next;
          return { rotated: false, generation };
        }
        // A verified response restores authenticated state even if the link grace
        // boundary elapsed while the network round-trip was in flight.
        this.acceptVerified(verified);
        if (denial) denial.pending = false;
        if (
          this.state !== 'authenticated' ||
          JSON.stringify(verified.projection) !==
            JSON.stringify(this.projection)
        ) {
          this.transition('authenticated', undefined, verified.projection);
        } else {
          this.markLinkHealthy();
        }
        const info = { rotated: refresh, generation };
        this.emit('auth_refreshed', info);
        return info;
      } catch (error) {
        if (generation !== this.generation || this.closed)
          return { rotated: false, generation };
        const classified = classifyRefreshFailure(error, step);
        this.log({
          stage: 'session_revalidate',
          phase: 'end',
          result: 'failure',
          chain: 'revalidation',
          refreshStep: step,
          failureKind: classified.failureKind,
          ...(classified.httpStatus !== undefined
            ? { httpStatus: classified.httpStatus }
            : {}),
          ...(classified.code ? { code: classified.code } : {}),
          ...(classified.transportCode
            ? { transportCode: classified.transportCode }
            : {}),
          durationMs: Math.max(0, Math.floor(this.mono() - startedMono)),
          correlationId: classified.correlationId ?? randomUUID(),
        });
        if (credentialRejected(error)) {
          this.advanceGeneration();
          delete this.record.tokens;
          this.record.manualLoginRequired = true;
          this.record.allowAutomaticProof = false;
          delete this.record.rejectedProofGeneration;
          this.transition('revoked', reasonFor(error));
          await this.save();
          toRevoke = next ?? old;
        } else {
          if (staleLinkProbe()) return { rotated: false, generation };
          const rotated = next !== undefined && next !== old;
          const tokenHealthy =
            Number.isFinite(this.tokenUntil) &&
            Number.isFinite(this.tokenMonoUntil) &&
            this.tokenUntil - this.now() > 5000 &&
            this.tokenMonoUntil - this.mono() > 5000;
          if (
            this.state === 'authenticated' &&
            !forceRefresh &&
            !rotated &&
            !saveAttempted &&
            tokenHealthy &&
            transientHealthFailure(error) &&
            ((this.linkHealth !== linkAtStart &&
              this.linkHealth.state === 'healthy') ||
              this.degradeLink())
          )
            return { rotated: false, generation };
          const failures =
            this.linkHealth.state === 'unreachable'
              ? (this.linkHealth.failures ?? 0) + 1
              : 1;
          this.transition('unreachable', 'offline');
          // Retain the grant for recovery, but avoid rotating credentials at
          // every polling tick throughout a prolonged platform outage.
          this.linkHealth.failures = failures;
          this.linkHealth.retryAt =
            this.mono() +
            Math.floor(
              DEGRADED_RETRY_MS *
                2 ** Math.min(failures - 1, 3) *
                (0.5 + Math.random() / 2),
            );
        }
        return { rotated: false, generation };
      }
    }).finally(() => {
      if (this.tokenRefreshing === run) {
        this.tokenRefreshing = undefined;
        this.tokenRefreshingForce = false;
        this.tokenRefreshingGeneration = undefined;
      }
      if (toRevoke) this.track(this.queueRevoke(toRevoke));
    });
    this.tokenRefreshing = run;
    return run;
  }
  async checkOnce(forceRefresh = false) {
    if (this.closed) return;
    // Let the next background check start recovery when this tick discovered
    // the expiry. Explicit refresh requests can still revalidate immediately.
    if (this.expireLinkGrace() && !forceRefresh) return;
    if (this.localSource && this.localSource.until <= this.mono())
      await this.clearLocalUac(this.localSource.owner);
    if (!this.record.tokens || this.attempt) {
      await this.checkProof();
      await this.drainRevocations();
      return;
    }
    await this.refreshTokens(forceRefresh);
    await this.drainRevocations();
  }
  async logout({ allowAutomaticProof = true } = {}) {
    const tokens = this.record.tokens,
      identity = this.projection?.identity;
    const preserveProofGate =
      !tokens &&
      this.record.manualLoginRequired &&
      !this.record.allowAutomaticProof;
    this.advanceGeneration();
    this.attempt?.controller.abort();
    if (this.attempt?.inline) this.track(this.attempt.inline.cancel());
    this.attempt = undefined;
    delete this.record.tokens;
    delete this.record.proofEmployee;
    this.record.manualLoginRequired = true;
    if (!allowAutomaticProof || !preserveProofGate) {
      this.record.allowAutomaticProof = allowAutomaticProof;
      delete this.record.rejectedProofGeneration;
    }
    this.loginError = undefined;
    this.transition('signed_out', 'user_logout'); // local stop before network
    await this.save();
    this.track(this.queueRevoke(tokens, identity));
  }
  async enterprise() {
    const context = this.guard();
    const result = await this.platform.enterprise(
      this.record.tokens.access_token,
    );
    this.assert(context);
    requireValid('ShellAuthAgentCredentials', {
      empNo: result.empNo,
      token: result.token,
      updatedAt: result.updatedAt,
    });
    return result;
  }
  async modelKey(context) {
    this.assert(context, { allowRevisionAdvance: true });
    const key = JSON.stringify([
      context.generation,
      this.identityKey({ identity: context.identity }),
    ]);
    const reusable = () =>
      this.modelKeyCache?.key === key &&
      this.modelKeyCache.until > this.mono() + 65000 &&
      Date.parse(this.modelKeyCache.expiresAt) > this.now() + 65000;
    if (reusable())
      return {
        apiKey: this.modelKeyCache.apiKey,
        expiresAt: this.modelKeyCache.expiresAt,
      };
    if (this.modelKeyPending?.key === key) return this.modelKeyPending.promise;
    const promise = (async () => {
      const apiKey = await this.tokenFor('auriga.ai-gateway', this.guard());
      const claims = await this.platform.verifyDevice(
        apiKey,
        context.claims,
        'auriga.ai-gateway',
      );
      this.assert(context, { allowRevisionAdvance: true });
      const remaining = claims.exp * 1000 - this.now();
      if (
        !Number.isSafeInteger(claims.exp) ||
        remaining <= 0 ||
        remaining > 259230000
      )
        throw unavailable();
      const expiresAt = new Date(claims.exp * 1000).toISOString();
      this.modelKeyCache = {
        key,
        apiKey,
        expiresAt,
        until: this.mono() + remaining,
      };
      return { apiKey, expiresAt };
    })();
    const pending = { key, promise };
    this.modelKeyPending = pending;
    try {
      return await promise;
    } finally {
      if (this.modelKeyPending === pending) this.modelKeyPending = undefined;
    }
  }
  async tokenFor(audience, context) {
    this.assert(context);
    if (audience === 'auriga') return this.record.tokens.access_token;
    return this.withTokenLock(async () => {
      this.assert(context);
      await this.flushRotation();
      this.assert(context);
      const previous = this.record.tokens;
      const checkpoint = async (result) => {
        const keepOnClose = this.closed && this.record.tokens === previous;
        if (context.generation !== this.generation && !keepOnClose) {
          this.track(this.queueRevoke(result));
          throw conflict();
        }
        await this.checkpointRotation(previous, result);
        // A concurrent logout drains the checkpoint too, while process close
        // preserves it for restart without accepting the audience token.
        if (context.generation !== this.generation || this.closed) {
          if (!this.closed || !this.record.tokens)
            this.track(this.queueRevoke(result));
          throw conflict();
        }
      };
      let checkpointed = false;
      const result = await this.platform.audience(
        previous.refresh_token,
        this.claims,
        audience,
        previous.client_id,
        async (tokens) => {
          await checkpoint(tokens);
          checkpointed = true;
        },
      );
      if (!checkpointed) await checkpoint(result);
      this.assert(context);
      return result.access_token;
    });
  }
  async close() {
    this.closed = true;
    clearTimeout(this.linkGraceTimer);
    this.modelKeyCache = undefined;
    this.localSource = undefined;
    this.advanceGeneration();
    this.attempt?.controller.abort();
    this.attempt = undefined;
    await Promise.allSettled([
      ...this.inflight,
      this.health,
      this.tokenQueue ?? Promise.resolve(),
    ]);
    await this.persistence;
    this.removeAllListeners();
  }
}
