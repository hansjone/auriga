import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  createConnectionDiagnostics,
  diagnosticId,
  shellReasons as reasons,
  shellStates as states,
} from './diagnostic-events.js';
import { diagnosticCode, localFailureDiagnostic } from './diagnostic.js';

const ZERO = '00000000-0000-0000-0000-000000000000';
const MAX_LEASE_TTL_MS = 30000;
const LEASE_TTL_CLOCK_SKEW_MS = 2000;
const LEASE_PROBE_LEAD_MS = 10000;
const LEASE_PROBE_TIMEOUT_MS = 5000;
const uuid = (/** @type {any} */ v) =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const fail = (
  code = 'common.unauthenticated',
  /** @type {{detail?:string,ttl_ms?:number,event_type?:string}} */ extra = {},
) => Object.assign(new Error(code), { code, ...extra });
const identity = (/** @type {any} */ s) => JSON.stringify(s?.identity ?? null);
const authority = (/** @type {any} */ snapshot) => {
  const who = snapshot?.identity;
  return who
    ? JSON.stringify([
        who.tenantId,
        who.memberId,
        who.deviceId,
        who.providerId,
        who.uacSessionBinding?.sourceSessionId,
        who.uacSessionBinding?.authGeneration,
      ])
    : '';
};

/** Consumes only an OS-authenticated C transport. It must never be mounted as
 * ordinary DSH HTTP or accept a browser-selected pipe, URL, identity or token.
 * Transport.send resolves one ShellAuthEvent; subscribe registers events and
 * disconnect atomically on that same authenticated connection.
 * @param {{transport:any,now?:()=>number,monotonic?:()=>number,
 * onChange?:(snapshot:any)=>void,onInvalidate?:(event:any)=>void,
 * diagnostics?:ReturnType<typeof createConnectionDiagnostics>,
 * onConnection?:(state:'connected'|'reconnected'|'disconnected')=>void}} options */
export function createShellState(options) {
  const now = options.now ?? Date.now;
  const mono = options.monotonic ?? (() => performance.now());
  const diagnostics =
    options.diagnostics ??
    createConnectionDiagnostics({ now, monotonic: mono });
  let connected = false,
    everConnected = false;
  /** @type {{state?:string,connectivity:string,reason?:string,code?:string,correlation_id?:string}} */
  let observed = { connectivity: 'unavailable' };
  /** @type {number|undefined} */ let wakeAt;
  /** @param {any} next */
  function observe(next) {
    const state = states.has(next?.state) ? next.state : undefined;
    const connectivity = !state
      ? 'unavailable'
      : state === 'unreachable'
        ? 'unreachable'
        : 'reachable';
    const code = diagnosticCode(next?.loginError?.code);
    const correlation_id = diagnosticId(next?.loginError?.correlationId);
    const reason = reasons.has(next?.reason)
      ? next.reason
      : state === 'unreachable'
        ? 'unreachable'
        : correlation_id
          ? 'login_failed'
          : undefined;
    if (
      state === observed.state &&
      connectivity === observed.connectivity &&
      reason === observed.reason &&
      code === observed.code &&
      correlation_id === observed.correlation_id
    )
      return;
    diagnostics.record(
      state === 'unreachable' || correlation_id || reason === 'expired'
        ? 'WARN'
        : 'INFO',
      'shell',
      'shell_state',
      {
        from_state: observed.state,
        to_state: state ?? 'unavailable',
        state: state ?? 'unavailable',
        auth_state: state,
        from_connectivity: observed.connectivity,
        connectivity,
        reason,
        code,
        correlation_id,
      },
    );
    observed = { state, connectivity, reason, code, correlation_id };
  }
  /** @param {'wake_recovered'|'lease_expired'|'ipc_disconnected'} reason */
  function finishWake(reason) {
    if (wakeAt === undefined) return;
    diagnostics.record(
      reason === 'wake_recovered' ? 'INFO' : 'WARN',
      'shell',
      'wake_grace',
      {
        reason,
        state: reason === 'wake_recovered' ? 'recovered' : 'unavailable',
        duration_ms: Math.max(0, Math.round(now() - wakeAt)),
      },
    );
    wakeAt = undefined;
  }
  /** @type {any} */ let snapshot;
  let until = 0,
    deadline = 0,
    generation = 0,
    closed = false,
    floor = 0;
  /** @type {any} */ let recoveryTimer;
  /** @type {Promise<void>|undefined} */ let connecting;
  let failures = 0,
    started = false,
    stopped = false;
  let stoppedForLogout = false;
  let logoutInFlight = false;
  /** @type {{epoch:string,revision:number,identity:string|undefined,authority:string,dispatched:boolean}|undefined} */
  let pendingLogout;
  let resumePendingLogout = false;
  let lastConnectWarnKey = '',
    connectWarnStreak = 0;
  function connectWarnThrottleMs(/** @type {string} */ key) {
    if (key === lastConnectWarnKey) {
      connectWarnStreak++;
    } else {
      lastConnectWarnKey = key;
      connectWarnStreak = 1;
    }
    return connectWarnStreak > 3 ? 300000 : 30000;
  }
  function recover() {
    if (closed || stopped || !started || recoveryTimer) return;
    recoveryTimer = setTimeout(
      () => {
        recoveryTimer = undefined;
        void connect();
      },
      Math.min(60000, 250 * 2 ** Math.min(failures++, 8)),
    );
    recoveryTimer.unref?.();
  }
  /** @type {any} */ let timer;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let probeTimer;
  /** @type {any} */ let unsubscribe;
  /** @type {string|undefined} */ let epoch;
  let lastRevision = -1,
    lastExpiry = 0,
    connection = 0,
    readyConnection = -1;
  /** @type {string|null} */ let authorizationKey = null;
  let authorizationIdentity = '';
  /** @type {string|undefined} */ let lastState;
  /** @type {string|undefined} */ let lastIdentity;
  let lastAuthority = '';
  const retiredEpochs = new Set();
  /** @type {string|undefined} */ let subscription;
  /** @type {Set<()=>void>} */ const invalidations = new Set();
  /** @type {Map<string,{revision:number,interrupted:boolean,owner?:string}>} */
  const loginCommands = new Map();
  /** @type {Set<()=>void>} */ const readyListeners = new Set();
  /** @type {Set<(state:string, previous:string|undefined)=>void>} */ const transitionListeners =
    new Set();
  const notifyInvalidation = (/** @type {any} */ event) => {
    for (const callback of invalidations) callback();
    options.onInvalidate?.(event);
  };
  function invalidate() {
    for (const pending of loginCommands.values()) pending.interrupted = true;
    generation++;
    clearTimeout(timer);
    clearTimeout(probeTimer);
    probeTimer = undefined;
    snapshot = undefined;
    // Keep the last accepted deadline for rediscovery in the same epoch.
    // Loss of the IPC lease fences operations, not an already-issued model key.
    // Explicit logout/close clears authorizationKey before reaching this path.
    notifyInvalidation({
      kind: 'unavailable',
      authorization: authorizationKey,
    });
  }
  function loseConnection() {
    finishWake('ipc_disconnected');
    if (connected) options.onConnection?.('disconnected');
    else
      diagnostics.record(
        'WARN',
        'broker',
        'ipc_connect',
        { state: 'unavailable', reason: 'ipc_disconnected' },
        connectWarnThrottleMs('ipc_disconnected||'),
      );
    connected = false;
    connection++;
    unsubscribe?.();
    subscription = undefined;
    invalidate();
    observe(undefined);
    recover();
  }
  const leaseRemaining = () => Math.min(until - now(), deadline - mono());
  function current() {
    if (snapshot && leaseRemaining() <= 0) {
      finishWake('lease_expired');
      diagnostics.record(
        'WARN',
        'shell',
        'ipc_lease',
        { reason: 'lease_expired', state: 'unavailable' },
        30000,
      );
      invalidate();
      observe(undefined);
      recover();
    }
    return snapshot ? JSON.parse(JSON.stringify(snapshot)) : undefined;
  }
  function accept(/** @type {any} */ value, discover = false, probing = false) {
    const expiry = Date.parse(value?.expiresAt);
    const ttl = expiry - now();
    if (
      closed ||
      value?.protocolVersion !== 1 ||
      !uuid(value.shellEpoch) ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0 ||
      !states.has(value.state) ||
      typeof value.expiresAt !== 'string' ||
      !Number.isFinite(expiry)
    )
      throw fail('common.validation_failed', {
        detail: closed ? 'closed' : 'invalid_envelope',
      });
    // Callers correlate events to the active IPC connection and request.
    // A newer denial of the same authority still fences it after lease expiry.
    const expiredDenial =
      ttl <= 0 &&
      value.shellEpoch === epoch &&
      value.revision > lastRevision &&
      ['signed_out', 'revoked', 'reauth_required'].includes(value.state);
    if (
      !(ttl > 0 && ttl <= MAX_LEASE_TTL_MS + LEASE_TTL_CLOCK_SKEW_MS) &&
      !expiredDenial
    )
      throw fail('common.validation_failed', {
        detail: ttl <= 0 ? 'ttl_expired' : 'ttl_future',
        ttl_ms: Math.round(ttl),
      });
    if (
      value.state === 'authenticated' &&
      (!value.identity ||
        !['tenantId', 'memberId', 'deviceId', 'providerId'].every((key) =>
          uuid(value.identity[key]),
        ))
    )
      throw fail('common.validation_failed', { detail: 'invalid_identity' });
    if (
      ['signed_out', 'authenticating', 'revoked'].includes(value.state) &&
      value.identity
    )
      throw fail('common.validation_failed', { detail: 'unexpected_identity' });
    if (value.state !== 'authenticated' && value.uacLoginInfo)
      throw fail('common.validation_failed', {
        detail: 'unexpected_uac_login_info',
      });
    if (!discover && epoch && value.shellEpoch !== epoch) {
      if (probing) {
        // Only a correlated snapshot reply can signal a new epoch here.
        // Retire the old authority before discovery on a new connection.
        if (retiredEpochs.has(value.shellEpoch)) throw fail('common.conflict');
        retiredEpochs.add(epoch);
        authorizationKey = null;
        loseConnection();
      }
      return;
    }
    if (!discover && value.revision < Math.max(lastRevision, floor)) return;
    if (
      !discover &&
      !snapshot &&
      value.revision <= lastRevision &&
      expiry <= lastExpiry
    )
      return;
    if (snapshot && value.shellEpoch !== snapshot.shellEpoch && !discover)
      return;
    if (snapshot && value.shellEpoch === snapshot.shellEpoch) {
      if (value.revision < Math.max(snapshot.revision, floor)) return;
      if (
        value.revision === snapshot.revision &&
        (value.state !== snapshot.state ||
          identity(value) !== identity(snapshot))
      )
        throw fail('common.conflict');
      if (
        value.revision === snapshot.revision &&
        (expiry < until || (probing && expiry === until))
      )
        return;
    }
    if (value.revision < floor && !discover) return;
    if (retiredEpochs.has(value.shellEpoch)) throw fail('common.conflict');
    if (pendingLogout && !['signed_out', 'revoked'].includes(value.state))
      return;
    if (
      epoch === value.shellEpoch &&
      value.revision === lastRevision &&
      (lastState !== value.state || lastIdentity !== identity(value))
    )
      throw fail('common.conflict');
    const receivedDeadline = mono() + Math.min(ttl, MAX_LEASE_TTL_MS);
    const nextDeadline =
      epoch === value.shellEpoch && expiry <= lastExpiry
        ? Math.min(deadline, receivedDeadline)
        : receivedDeadline;
    const epochChanged = !!epoch && epoch !== value.shellEpoch;
    if (epochChanged) {
      if (epoch) retiredEpochs.add(epoch);
      authorizationKey = null;
    }
    epoch = value.shellEpoch;
    lastState = value.state;
    lastIdentity = identity(value);
    lastAuthority = authority(value);
    lastRevision = value.revision;
    lastExpiry = expiry;
    if (pendingLogout) {
      floor = lastRevision;
      pendingLogout = undefined;
      resumePendingLogout = false;
    }
    for (const pending of loginCommands.values()) {
      if (value.revision <= pending.revision) continue;
      if (!['authenticating', 'authenticated'].includes(value.state))
        pending.interrupted = true;
      if (value.state === 'authenticated') {
        const owner = identity(value);
        if (pending.owner && pending.owner !== owner)
          pending.interrupted = true;
        pending.owner = owner;
      }
    }
    const previousState = snapshot?.state;
    const changed =
      !snapshot ||
      snapshot.shellEpoch !== value.shellEpoch ||
      snapshot.revision !== value.revision ||
      identity(snapshot) !== identity(value);
    const previousAuthorization = authorizationKey;
    if (value.state === 'authenticated') {
      const key = `${value.shellEpoch}:${lastAuthority}`;
      if (!authorizationKey || key !== authorizationIdentity)
        authorizationKey = randomUUID();
      authorizationIdentity = key;
    } else if (value.state !== 'unreachable') {
      authorizationKey = null;
    }
    if (changed) {
      generation++;
      // The current snapshot is deliberately still the old one during fencing.
      // Supply the new non-secret authority explicitly; consumers must not infer
      // the transition from current() here.
      notifyInvalidation({
        kind: 'transition',
        state: value.state,
        previousAuthorization,
        authorization: authorizationKey,
        epochChanged,
      });
    }
    // Projection intentionally drops unknown fields, including accidentally
    // supplied credentials; consumers permit future response extensions.
    snapshot = {
      protocolVersion: 1,
      shellEpoch: value.shellEpoch,
      revision: value.revision,
      state: value.state,
      expiresAt: value.expiresAt,
    };
    if (value.identity) {
      snapshot.identity = {};
      for (const key of [
        'tenantId',
        'memberId',
        'deviceId',
        'providerId',
        'empNo',
        'displayName',
      ])
        if (typeof value.identity[key] === 'string')
          snapshot.identity[key] = value.identity[key];
    }
    if (value.identity?.uacSessionBinding)
      snapshot.identity.uacSessionBinding = JSON.parse(
        JSON.stringify(value.identity.uacSessionBinding),
      );
    if (
      ['authenticating', 'unreachable'].includes(value.state) &&
      value.localUacProof === true
    )
      snapshot.localUacProof = true;
    if (reasons.has(value.reason)) snapshot.reason = value.reason;
    if (
      value.loginError &&
      /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(value.loginError.code) &&
      uuid(value.loginError.correlationId)
    )
      snapshot.loginError = {
        code: value.loginError.code,
        correlationId: value.loginError.correlationId,
      };
    const attempt = value.deviceAttempt;
    if (
      value.state === 'authenticating' &&
      attempt &&
      uuid(attempt.attemptId) &&
      uuid(attempt.pageOwner) &&
      /^[BCDFGHJKLMNPQRSTVWXZ]{4}-?[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(
        attempt.userCode,
      ) &&
      Date.parse(attempt.expiresAt) > now() &&
      attempt.verificationRequired === true
    )
      snapshot.deviceAttempt = {
        attemptId: attempt.attemptId,
        pageOwner: attempt.pageOwner,
        userCode: attempt.userCode,
        expiresAt: attempt.expiresAt,
        verificationRequired: true,
      };
    if (value.state === 'authenticating' && value.inlineLogin)
      snapshot.inlineLogin = JSON.parse(JSON.stringify(value.inlineLogin));
    const info = value.uacLoginInfo;
    if (
      info?.purpose === 'login_info' &&
      ['pending', 'available', 'unavailable'].includes(info.status)
    ) {
      snapshot.uacLoginInfo = { purpose: 'login_info', status: info.status };
      if (
        info.status === 'available' &&
        typeof info.department === 'string' &&
        Number.isFinite(Date.parse(info.updatedAt))
      )
        Object.assign(snapshot.uacLoginInfo, {
          department: info.department,
          updatedAt: info.updatedAt,
        });
    }
    until = expiry;
    deadline = nextDeadline;
    clearTimeout(timer);
    timer = setTimeout(expireLease, Math.max(1, leaseRemaining()));
    timer.unref();
    scheduleLeaseProbe();
    // Apply an authoritative transition even if its lease has already ended.
    // current() fences the expired snapshot before any consumer can use it.
    const active = current();
    if (active) {
      observe(active);
      if (expiry > lastObservedExpiry) finishWake('wake_recovered');
      lastObservedExpiry = expiry;
    }
    options.onChange?.(active);
    if (active && active.state !== previousState)
      for (const listener of transitionListeners)
        listener(active.state, previousState);
  }
  let lastObservedExpiry = 0;
  function scheduleLeaseProbe() {
    clearTimeout(probeTimer);
    probeTimer = undefined;
    const remaining = leaseRemaining();
    if (
      !snapshot ||
      stopped ||
      readyConnection !== connection ||
      remaining <= 0
    )
      return;
    const delay =
      remaining > LEASE_PROBE_LEAD_MS
        ? remaining - LEASE_PROBE_LEAD_MS
        : Math.floor(remaining / 2);
    const wallDue = now() + delay,
      monoDue = mono() + delay;
    probeTimer = setTimeout(() => {
      const late = Math.max(now() - wallDue, mono() - monoDue);
      if (late >= LEASE_PROBE_TIMEOUT_MS && wakeAt === undefined) {
        wakeAt = now();
        diagnostics.record('INFO', 'shell', 'wake_grace', {
          state: 'checking',
          reason: 'wake_detected',
          duration_ms: Math.round(late),
        });
      }
      probeLease();
    }, delay);
    probeTimer.unref?.();
  }
  function expireLease() {
    if (!current()) return;
    timer = setTimeout(expireLease, Math.max(1, leaseRemaining()));
    timer.unref();
  }
  function probeLease(retries = 1) {
    if (stopped || readyConnection !== connection || !current()) return;
    const leased = snapshot;
    // A read-only discovery envelope works even when a missed push advanced
    // the revision. Apply the reply against our existing epoch/revision fence.
    const command = envelope('snapshot', true);
    const remaining = leaseRemaining();
    if (remaining <= 0) return;
    const finish = () => {
      if (probeTimer !== timeout) return false;
      clearTimeout(timeout);
      probeTimer = undefined;
      return !!current();
    };
    const retry = () => {
      if (retries) probeLease(retries - 1);
    };
    const timeout = setTimeout(
      () => {
        if (finish()) retry();
      },
      Math.min(LEASE_PROBE_TIMEOUT_MS, remaining),
    );
    probeTimer = timeout;
    timeout.unref?.();
    void Promise.resolve()
      .then(() => {
        if (probeTimer === timeout && current())
          return options.transport.send(command);
      })
      .then(
        (event) => {
          if (!finish()) return;
          try {
            if (event?.requestId !== command.requestId)
              throw fail('common.validation_failed');
            if (event.type === 'error') return retry();
            if (event.type !== 'snapshot')
              throw fail('common.validation_failed');
            accept(event.snapshot, false, true);
            if (snapshot === leased) retry();
          } catch {
            loseConnection();
          }
        },
        () => {
          if (finish()) retry();
        },
      );
  }
  function envelope(/** @type {string} */ action, discover = false) {
    const s = current();
    if (!discover && !s) throw fail('common.unavailable');
    return {
      protocolVersion: 1,
      requestId: randomUUID(),
      shellEpoch: discover ? ZERO : s.shellEpoch,
      expectedRevision: discover ? 0 : s.revision,
      action,
    };
  }
  // C publishes a transition before replying to its command. That push still
  // fences all old work, but an identical acknowledgment must not fail merely
  // because the transition has already arrived. Never reapply the reply or
  // extend a lease from it after a push, disconnect, or superseding transition.
  function acknowledgesPush(
    /** @type {any} */ event,
    /** @type {any} */ command,
  ) {
    const active = current(),
      reply = event?.snapshot;
    const progress = loginCommands.get(command.requestId);
    if (
      active &&
      progress &&
      !progress.interrupted &&
      event.requestId === command.requestId &&
      ['snapshot', 'changed'].includes(event.type) &&
      reply?.shellEpoch === command.shellEpoch &&
      reply.shellEpoch === active.shellEpoch &&
      reply.revision > command.expectedRevision &&
      reply.revision <= active.revision &&
      reply.state === 'authenticating' &&
      ['authenticating', 'authenticated'].includes(active.state)
    )
      return true;
    return (
      !!active &&
      ['snapshot', 'changed'].includes(event?.type) &&
      event.requestId === command.requestId &&
      reply?.shellEpoch === command.shellEpoch &&
      reply.shellEpoch === active.shellEpoch &&
      reply.revision === active.revision &&
      reply.revision > command.expectedRevision &&
      reply.state === active.state &&
      identity(reply) === identity(active) &&
      (reasons.has(reply.reason) ? reply.reason : undefined) ===
        active.reason &&
      JSON.stringify(reply.uacLoginInfo) === JSON.stringify(active.uacLoginInfo)
    );
  }
  async function receive(/** @type {any} */ command, discover = false) {
    const g = generation,
      c = connection;
    const event = await options.transport.send(command);
    if (closed || c !== connection) throw fail('common.conflict');
    if (!discover && generation !== g) {
      if (acknowledgesPush(event, command)) return event;
      throw fail('common.conflict');
    }
    if (event?.requestId !== command.requestId)
      throw fail('common.validation_failed', { detail: 'request_id_mismatch' });
    if (event.type === 'snapshot' || event.type === 'changed')
      accept(event.snapshot, discover);
    else if (event.type !== 'ack') throw fail('common.unavailable');
    return event;
  }
  async function connectOnce(manualRetry = false) {
    const c = ++connection;
    unsubscribe?.();
    subscription = undefined;
    invalidate();

    if (closed || !options.transport) return;
    const g = generation;
    try {
      if (started || manualRetry)
        await options.transport.reconnect?.(manualRetry);
      started = true;
      const command = envelope('snapshot', true);
      const event = await options.transport.send(command);
      if (closed || g !== generation || c !== connection) return;
      if (event?.requestId !== command.requestId || event.type !== 'snapshot')
        throw fail('common.validation_failed', {
          detail:
            event?.requestId !== command.requestId
              ? 'request_id_mismatch'
              : 'unexpected_event_type',
          event_type: typeof event?.type === 'string' ? event.type : undefined,
        });
      let discovered = event.snapshot;
      const logout = pendingLogout;
      if (logout) {
        // A lost logout cannot be resolved by publishing the old authorization
        // while the current local proof is still waiting for this connection.
        if (!['signed_out', 'revoked'].includes(discovered?.state)) {
          if (!resumePendingLogout) throw fail('common.conflict');
          const sameRevision =
            discovered?.shellEpoch === logout.epoch &&
            discovered?.revision === logout.revision &&
            identity(discovered) === logout.identity;
          const sameAuthority =
            !!logout.authority && authority(discovered) === logout.authority;
          if (!sameRevision && !sameAuthority) throw fail('common.conflict');
          const replay = {
            ...command,
            requestId: randomUUID(),
            shellEpoch: discovered.shellEpoch,
            expectedRevision: discovered.revision,
            action: 'logout',
          };
          const reply = await options.transport.send(replay);
          if (closed || g !== generation || c !== connection) return;
          if (
            reply?.requestId !== replay.requestId ||
            !['snapshot', 'changed'].includes(reply.type) ||
            reply.snapshot?.shellEpoch !== replay.shellEpoch ||
            reply.snapshot?.revision <= replay.expectedRevision ||
            reply.snapshot?.state !== 'signed_out'
          )
            throw fail('common.conflict');
          discovered = reply.snapshot;
        }
      }
      // Discovery may learn a new shell epoch, but never roll back this epoch.
      if (
        discovered?.shellEpoch === epoch &&
        discovered.revision <
          (logout ? lastRevision : Math.max(lastRevision, floor))
      )
        throw fail('common.conflict');
      if (discovered?.shellEpoch !== epoch) floor = 0;
      accept(discovered, true);
      const subscribe = envelope('subscribe');
      subscription = subscribe.requestId;
      unsubscribe = options.transport.subscribe(
        (/** @type {any} */ e) => {
          if (closed || c !== connection || e?.requestId !== subscription)
            return;
          try {
            if (e.type === 'snapshot' || e.type === 'changed')
              accept(e.snapshot);
            else if (e.type === 'error') {
              diagnostics.record(
                'WARN',
                'broker',
                'ipc_subscribe',
                {
                  state: 'unavailable',
                  reason: 'platform',
                  code: e.code ?? 'common.unavailable',
                  detail: 'subscription_error_event',
                  event_type: e.type,
                },
                30000,
              );
              invalidate();
              recover();
            }
          } catch (error) {
            const { category, code } = localFailureDiagnostic(error);
            const err = /** @type {any} */ (error);
            diagnostics.record(
              'WARN',
              'broker',
              'ipc_subscribe',
              {
                state: 'unavailable',
                reason: category,
                code,
                detail: err?.detail,
                ttl_ms: err?.ttl_ms,
                event_type: typeof e?.type === 'string' ? e.type : undefined,
              },
              30000,
            );
            invalidate();
            recover();
          }
        },
        () => {
          if (c !== connection) return;
          loseConnection();
        },
      );
      await receive(subscribe);
      failures = 0;
      lastConnectWarnKey = '';
      connectWarnStreak = 0;
      if (!closed && c === connection && current()) {
        readyConnection = c;
        if (!connected)
          options.onConnection?.(everConnected ? 'reconnected' : 'connected');
        connected = everConnected = true;
        scheduleLeaseProbe();
        for (const listener of readyListeners) listener();
      }
    } catch (error) {
      if (c === connection && !closed) {
        const { category, code } = localFailureDiagnostic(error);
        const err = /** @type {any} */ (error);
        diagnostics.record(
          'WARN',
          'broker',
          'ipc_connect',
          {
            reason: category,
            code,
            state: 'unavailable',
            detail: err?.detail,
            ttl_ms: err?.ttl_ms,
            event_type: err?.event_type,
          },
          connectWarnThrottleMs(
            `${category}|${code ?? ''}|${err?.detail ?? ''}`,
          ),
        );
        if (connected) options.onConnection?.('disconnected');
        connected = false;
        invalidate();
        observe(undefined);
        recover();
      }
    }
  }

  function connect(manualRetry = false) {
    if (closed) return Promise.resolve();
    // An explicit reconnect can supersede an offline logout that was never
    // dispatched. A command that may have reached the peer must be resolved.
    if (
      manualRetry &&
      pendingLogout?.dispatched === false &&
      !resumePendingLogout
    )
      pendingLogout = undefined;
    stopped = false;
    stoppedForLogout = false;
    if (connecting) return connecting;
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    const work = connectOnce(manualRetry);
    connecting = work;
    void work.finally(() => {
      if (connecting === work) connecting = undefined;
    });
    return work;
  }
  return {
    current,
    ipcReady: () => readyConnection === connection && !!current(),
    subscribeReady(/** @type {()=>void} */ listener) {
      readyListeners.add(listener);
      return () => readyListeners.delete(listener);
    },
    subscribeTransition(
      /** @type {(state:string, previous:string|undefined)=>void} */ listener,
    ) {
      transitionListeners.add(listener);
      return () => transitionListeners.delete(listener);
    },
    authorization: () => authorizationKey,
    subscribeInvalidation(/** @type {()=>void} */ callback) {
      invalidations.add(callback);
      return () => {
        invalidations.delete(callback);
      };
    },
    connect,
    // Only a current local UAC proof can resume discovery after logout.
    recoverConnection(forLocalUac = false) {
      const resumeAfterLogout =
        forLocalUac && (stoppedForLogout || !!pendingLogout) && !logoutInFlight;
      if (closed || (stopped && !resumeAfterLogout)) return Promise.resolve();
      if (resumeAfterLogout && pendingLogout) resumePendingLogout = true;
      return connect();
    },
    async command(
      /** @type {string} */ action,
      /** @type {any} */ input = undefined,
    ) {
      if (
        ![
          'open_login',
          'inline_login',
          'inline_advance',
          'cancel_login',
          'logout',
          'retry_local_uac',
          'reconnect',
        ].includes(action)
      )
        throw fail('common.validation_failed');
      if (action === 'logout') {
        stoppedForLogout = true;
        if (epoch)
          pendingLogout = {
            epoch,
            revision: lastRevision,
            identity: lastIdentity,
            authority: lastAuthority,
            dispatched: pendingLogout?.dispatched ?? false,
          };
      }
      if (action === 'logout' && !current()) {
        authorizationKey = null;
        stopped = true;
        clearTimeout(recoveryTimer);
        connection++;
        unsubscribe?.();
        subscription = undefined;
        invalidate();
        throw fail('common.unavailable');
      }
      const command = { ...envelope(action), ...(input ? { input } : {}) };
      if (
        ['open_login', 'inline_login', 'retry_local_uac', 'reconnect'].includes(
          action,
        )
      ) {
        stopped = false;
        stoppedForLogout = false;
      }
      if (action === 'logout') {
        stopped = true;
        clearTimeout(recoveryTimer);
        authorizationKey = null;
        floor = command.expectedRevision + 1;
        invalidate();
        // Keep the request's original epoch/revision; do not discover another
        // identity while the logout command is in flight.
        const g = generation,
          c = connection;
        if (pendingLogout) pendingLogout.dispatched = true;
        logoutInFlight = true;
        const event = await options.transport.send(command).finally(() => {
          logoutInFlight = false;
        });
        if (
          !closed &&
          c === connection &&
          g !== generation &&
          acknowledgesPush(event, command)
        )
          return;
        if (
          closed ||
          c !== connection ||
          g !== generation ||
          event?.requestId !== command.requestId
        )
          throw fail('common.conflict');
        if (['snapshot', 'changed'].includes(event.type))
          accept(event.snapshot);
        return;
      }
      if (['open_login', 'inline_login', 'retry_local_uac'].includes(action))
        loginCommands.set(command.requestId, {
          revision: command.expectedRevision,
          interrupted: false,
        });
      try {
        await receive(command);
      } finally {
        loginCommands.delete(command.requestId);
      }
    },
    /** Capture a generation before any asynchronous platform operation.
     * Calling check before effects and before publishing rejects late results. */
    fence() {
      const s = current(),
        g = generation;
      if (s?.state !== 'authenticated') throw fail();
      return () => {
        if (g !== generation || current()?.state !== 'authenticated')
          throw fail();
      };
    },
    disconnect() {
      connected = false;
      wakeAt = undefined;
      stopped = true;
      stoppedForLogout = false;
      pendingLogout = undefined;
      resumePendingLogout = false;
      clearTimeout(recoveryTimer);
      connection++;
      unsubscribe?.();
      subscription = undefined;
      invalidate();
    },
    close() {
      wakeAt = undefined;
      clearTimeout(recoveryTimer);
      authorizationKey = null;
      connection++;
      closed = true;
      unsubscribe?.();
      subscription = undefined;
      invalidate();
    },
  };
}
