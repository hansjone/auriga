// Auriga supplies credentials only. DSH's packaged llm-pi-ai owns the provider,
// model settings, OpenAI requests, streaming, reasoning and tool-call handling.
import { performance } from 'node:perf_hooks';
import { setTimeout, clearTimeout } from 'node:timers';
import { logEvent } from '../observability/index.js';

export const MODEL_KEY_REF = 'AURIGA_MODEL_API_KEY';
// Native assertUsableApiKey rejects this locally, without stale env fallback.
export const MODEL_KEY_BLOCKED = '\u0001auriga-signed-out';
const owners = new WeakMap();
const queues = new WeakMap();
const TTL = 3 * 24 * 60 * 60 * 1000;

/** Desktop defers publishing until ensureNativeProvider confirms the product
 * route matches the install binding. Default armed so non-Desktop compositions
 * and unit tests keep their existing attach → refresh behavior.
 * @type {boolean}
 */
let nativeModelRouteArmed = true;
/** Desktop must confirm the refusal marker was written before arming.
 * Non-Desktop compositions leave this true.
 * @type {boolean}
 */
let nativeModelRouteSealConfirmed = true;
/** @type {Set<() => void>} */
const routeArmListeners = new Set();
/** Credentials objects whose resolve() is sealed to the refusal marker.
 * @type {WeakMap<object, () => void>}
 */
const resolveSeals = new WeakMap();

/** Keep usable model keys unpublished until armNativeModelRoute(). */
export function deferNativeModelRoute() {
  nativeModelRouteArmed = false;
  nativeModelRouteSealConfirmed = false;
}

/** Seal credentials.resolve for AURIGA_MODEL_API_KEY to the refusal marker.
 * Covers leftover durable values from an abnormal exit before attach refreshes.
 * @param {any} credentials
 */
export function sealNativeModelCredentialReads(credentials) {
  if (!credentials || typeof credentials.resolve !== 'function') return;
  if (resolveSeals.has(credentials)) return;
  const original = credentials.resolve.bind(credentials);
  /** @param {string} ref */
  const sealed = async (ref) => {
    if (ref === MODEL_KEY_REF && !nativeModelRouteArmed)
      return { value: MODEL_KEY_BLOCKED };
    return original(ref);
  };
  credentials.resolve = sealed;
  resolveSeals.set(credentials, () => {
    if (credentials.resolve === sealed) credentials.resolve = original;
  });
}

/** @param {any} credentials */
function unsealNativeModelCredentialReads(credentials) {
  const restore = resolveSeals.get(credentials);
  if (!restore) return;
  restore();
  resolveSeals.delete(credentials);
}

/** Record that the durable refusal marker was written successfully. */
export function confirmNativeModelRouteSeal() {
  nativeModelRouteSealConfirmed = true;
}

/** Allow publishing only after the product route matches and the seal wrote. */
export function armNativeModelRoute() {
  if (nativeModelRouteArmed) return;
  if (!nativeModelRouteSealConfirmed) return;
  nativeModelRouteArmed = true;
  for (const listener of [...routeArmListeners]) listener();
}

export function isNativeModelRouteArmed() {
  return nativeModelRouteArmed;
}

export function isNativeModelRouteSealConfirmed() {
  return nativeModelRouteSealConfirmed;
}

/** @param {{broker:any,now?:()=>number,monotonicNow?:()=>number,setTimer?:typeof setTimeout,clearTimer?:typeof clearTimeout}} options */
export function createNativeModelLifecycle({
  broker,
  now = Date.now,
  monotonicNow = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  /** @type {any} */ let service;
  let signedIn = false;
  let closed = false;
  /** @type {string|undefined} */ let authority;
  let generation = 0;
  let binding = 0;
  let suspended = false;
  let requestGeneration = 0;
  let revision = 0;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let refreshTimer;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let expiryTimer;
  /** @type {(()=>void)|undefined} */ let cancelRequest;
  let installedKey = MODEL_KEY_BLOCKED;
  let expiresAt = 0;
  let expiresMono = 0;
  let state = 'credentials_unavailable';
  /** @type {Promise<void>|undefined} */ let inflight;
  const owner = {};
  const valid = () => expiresAt > now() && expiresMono > monotonicNow();
  const cancelTimers = () => {
    clearTimer(refreshTimer);
    clearTimer(expiryTimer);
    refreshTimer = expiryTimer = undefined;
  };
  const invalidate = () => {
    generation++;
    revision++;
    cancelTimers();
    cancelRequest?.();
    cancelRequest = undefined;
    inflight = undefined;
    expiresAt = expiresMono = 0;
    installedKey = MODEL_KEY_BLOCKED;
  };
  /** @param {any} target @param {()=>Promise<void>} write */
  const enqueue = (target, write) => {
    const previous = queues.get(target) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(write);
    queues.set(target, next);
    return next;
  };
  const unset = (target = service, permitted = () => true) => {
    if (!target) return Promise.resolve();
    return enqueue(target, async () => {
      if (owners.get(target) === owner && permitted())
        await target.set(MODEL_KEY_REF, MODEL_KEY_BLOCKED);
    });
  };
  const safeFailure = () => {
    logEvent('WARN', 'Native model credential synchronization failed', {
      stage: 'model_key',
      code: 'CREDENTIAL_UNAVAILABLE',
    });
  };
  /** @param {number} delay @param {()=>void} work */
  const schedule = (delay, work) => {
    const timer = setTimer(work, Math.min(2147483647, Math.max(1, delay)));
    timer.unref?.();
    return timer;
  };
  /** True while the current inflight refresh is only writing the refusal marker. */
  let inflightWasDeferred = false;
  /** @returns {Promise<void>} */
  const refresh = () => {
    if (closed || suspended || !signedIn || !service) return Promise.resolve();
    if (inflight) {
      // Only the deferred→armed transition needs a follow-up publish. Ordinary
      // concurrent refresh callers must keep sharing the same in-flight work.
      if (nativeModelRouteArmed && inflightWasDeferred) {
        const pending = inflight;
        return pending.then(
          async () => {
            if (!closed && signedIn && service && nativeModelRouteArmed)
              await refresh();
          },
          async () => {
            if (!closed && signedIn && service && nativeModelRouteArmed)
              await refresh();
          },
        );
      }
      return inflight;
    }
    clearTimer(refreshTimer);
    refreshTimer = undefined;
    inflightWasDeferred = !nativeModelRouteArmed;
    const target = service;
    const epoch = generation;
    const requestEpoch = requestGeneration;
    const bound = () =>
      !closed &&
      signedIn &&
      generation === epoch &&
      service === target &&
      owners.get(target) === owner;
    const current = () =>
      bound() && !suspended && requestGeneration === requestEpoch;
    const work = (async () => {
      try {
        if (!nativeModelRouteArmed) {
          // Hold the refusal marker until Desktop confirms providers.auriga
          // matches the install binding. Do not fetch or publish a usable key.
          state = 'credential_unavailable';
          await unset(target, current).catch(safeFailure);
          return;
        }
        const wallStart = now();
        const monoStart = monotonicNow();
        /** @type {ReturnType<typeof setTimeout>|undefined} */ let deadline;
        /** @type {(()=>void)|undefined} */ let cancel;
        const key = await Promise.race([
          Promise.resolve().then(() =>
            current() ? broker.modelKey() : undefined,
          ),
          new Promise((_, reject) => {
            cancel = () => reject(new Error('model credential cancelled'));
            cancelRequest = cancel;
            deadline = schedule(30000, () =>
              reject(new Error('model credential timeout')),
            );
          }),
        ]).finally(() => {
          clearTimer(deadline);
          if (cancelRequest === cancel) cancelRequest = undefined;
        });
        if (!current()) return;
        if (!nativeModelRouteArmed) {
          state = 'credential_unavailable';
          await unset(target, current).catch(safeFailure);
          return;
        }
        const expiry = Date.parse(key?.expiresAt);
        // Anchor to the request's wall/monotonic pair, not a potentially rolled
        // back wall clock at response time. Never extend an issued credential.
        const monoExpiry = Math.min(
          monoStart + expiry - wallStart,
          monotonicNow() + expiry - now(),
        );
        const usable = () => expiry > now() && monoExpiry > monotonicNow();
        if (
          typeof key?.apiKey !== 'string' ||
          key.apiKey.length === 0 ||
          key.apiKey.length > 16384 ||
          !Number.isFinite(expiry) ||
          expiry > wallStart + TTL + 30000 ||
          !usable()
        )
          throw new Error('invalid model credential');
        await enqueue(target, async () => {
          if (!current()) return;
          if (!usable())
            throw new Error('model credential expired before write');
          await target.set(MODEL_KEY_REF, key.apiKey);
          if (!current() && owners.get(target) === owner) {
            await target.set(
              MODEL_KEY_REF,
              bound() && valid() ? installedKey : MODEL_KEY_BLOCKED,
            );
          } else if (current() && usable()) {
            // Commit the revision inside the write queue, before a queued
            // expiry tombstone can run against this replacement credential.
            installedKey = key.apiKey;
            expiresAt = expiry;
            expiresMono = monoExpiry;
            revision++;
          }
        });
        if (!current()) return;
        if (!usable()) {
          expiresAt = expiresMono = 0;
          await unset(target, current);
          throw new Error('model credential expired during write');
        }
        const installed = revision;
        state = 'model_ready';
        cancelTimers();
        const remaining = () =>
          Math.min(expiry - now(), monoExpiry - monotonicNow());
        const expire = () => {
          if (!bound() || revision !== installed) return;
          if (remaining() > 0) {
            expiryTimer = schedule(remaining(), expire);
            return;
          }
          expiresAt = expiresMono = 0;
          state = 'credential_expired';
          void unset(target, () => bound() && revision === installed).catch(
            safeFailure,
          );
        };
        expiryTimer = schedule(remaining(), expire);
        refreshTimer = schedule(Math.max(1000, remaining() - 60000), () => {
          if (current() && revision === installed) void refresh();
        });
      } catch {
        if (!current()) return;
        state = valid()
          ? 'credential_refresh_pending'
          : 'credential_unavailable';
        if (!valid()) await unset(target, current).catch(safeFailure);
        if (!current()) return;
        safeFailure();
        clearTimer(refreshTimer);
        refreshTimer = schedule(30000, () => {
          if (current()) void refresh();
        });
      }
    })();
    inflight = work;
    const settled = () => {
      if (inflight === work) inflight = undefined;
    };
    void work.then(settled, () => {
      settled();
      safeFailure();
    });
    return work;
  };
  const onRouteArmed = () => {
    if (service) unsealNativeModelCredentialReads(service);
    if (!closed && signedIn && service) void refresh();
  };
  routeArmListeners.add(onRouteArmed);
  const logout = () => {
    signedIn = false;
    authority = undefined;
    invalidate();
    state = closed ? 'closed' : 'sign_in_required';
    return unset().catch(safeFailure);
  };
  return {
    async attach(/** @type {any} */ credentials) {
      if (closed) return () => {};
      const old = service;
      const attached = ++binding;
      invalidate();
      service = credentials;
      if (old && old !== credentials) {
        unsealNativeModelCredentialReads(old);
        await unset(old).catch(safeFailure);
      }
      if (binding !== attached || closed) return () => {};
      if (
        typeof credentials?.set !== 'function' ||
        typeof credentials?.unset !== 'function'
      ) {
        service = undefined;
        state = 'credentials_unavailable';
        return () => {};
      }
      owners.set(credentials, owner);
      // Seal resolve before the durable value can be read for a model call,
      // then write the refusal marker. Publishing waits for armNativeModelRoute.
      if (!nativeModelRouteArmed) sealNativeModelCredentialReads(credentials);
      await unset(credentials);
      if (binding !== attached || closed || service !== credentials)
        return () => {};
      state = 'sign_in_required';
      await refresh();
      return () => {
        if (binding !== attached || service !== credentials) return;
        binding++;
        invalidate();
        service = undefined;
        state = 'credentials_unavailable';
        unsealNativeModelCredentialReads(credentials);
        return unset(credentials).catch(safeFailure);
      };
    },
    // Compatibility for callers without an authority source. Runtime uses
    // syncAuthority with its opaque, verified authorization scope, never tokens.
    login() {
      if (closed) return;
      signedIn = true;
      suspended = false;
      if (
        valid() &&
        Math.min(expiresAt - now(), expiresMono - monotonicNow()) > 60000
      ) {
        state = 'model_ready';
        return;
      }
      void refresh();
    },
    syncAuthority(/** @type {string|null|undefined} */ identity) {
      if (closed) return Promise.resolve();
      if (typeof identity !== 'string' || !identity) return logout();
      const resuming = suspended;
      suspended = false;
      if (signedIn && authority === identity) {
        if (valid() && !resuming) return Promise.resolve();
        return refresh();
      }
      invalidate();
      authority = identity;
      signedIn = true;
      state = 'credential_unavailable';
      // Queue the fence before any replacement write. Old requests cannot
      // publish, and an already-running write is followed by this tombstone.
      const cleared = unset().catch(safeFailure);
      return Promise.all([cleared, refresh()]).then(() => {});
    },
    suspend() {
      if (closed || suspended) return;
      suspended = true;
      requestGeneration++;
      clearTimer(refreshTimer);
      refreshTimer = undefined;
      cancelRequest?.();
      cancelRequest = undefined;
      inflight = undefined;
      // Keep the binding/expiry revision: expiry must still clear retained keys.
      state = valid() ? 'credential_refresh_pending' : 'credential_unavailable';
    },
    logout,
    close() {
      closed = true;
      binding++;
      routeArmListeners.delete(onRouteArmed);
      return logout();
    },
    get status() {
      const available =
        !closed && signedIn && owners.get(service) === owner && valid();
      return {
        registered: !!service,
        directoryAvailable: !!service,
        authorized: available,
        available,
        state,
      };
    },
  };
}
