import { logEvent } from '../observability/index.js';
import { performance } from 'node:perf_hooks';
import { openNetworkRuntime, isRevocationError } from './runtime.js';
import { networkIsolation } from './isolation.js';
import { isDeviceRevocationError } from './device-provider.js';
import {
  createDiagnosticLog,
  createAttemptDiagnostics,
} from './diagnostics.js';

const cloudStages = new Map([
  ['identity_prepare', 'configuration'],
  ['register_http', 'registration'],
  ['trust_refresh', 'trust'],
  ['bootstrap_controls_http', 'controls'],
  ['bootstrap_controls_validate', 'controls'],
  ['keys_http', 'keys'],
  ['keys_validate', 'keys'],
  ['keys_announcement_http', 'announcement'],
  ['keys_announcement_validate', 'announcement'],
  ['trust_open', 'trust'],
  ['trust_load', 'trust'],
  ['ticket_http', 'ticket'],
  ['wss_connect', 'transport'],
  ['bootstrap_ready', 'handshake'],
  ['normal_ready', 'handshake'],
]);

/** Provider lifetime and login lifetime are independent. Late register/prepare
 * responses cannot resurrect an old login or a disposed native provider.
 * @param {{directory:string,ctx:any,installation?:import('./runtime-types.js').NetworkInstallation,offlineControl?:{importPackage(input:any):Promise<any>},defaultProvider?:import('./runtime-types.js').DeviceNetworkProvider,getAccess:()=>Promise<string>,authorizeLocal:(context:unknown)=>Promise<boolean>,acceptsNewConversations?:import('./runtime-types.js').FullRuntimeOptions['acceptsNewConversations'],networkPreferences?:import('./runtime-types.js').FullRuntimeOptions['networkPreferences'],open?:typeof openNetworkRuntime,onRevoked?:()=>void,backoff?:{baseMs:number,maxMs:number},random?:()=>number}} options */
export function createNetworkLifecycle(options) {
  const installation = options.installation;
  const random = options.random ?? Math.random;
  let authenticated = false;
  let disposed = false;
  const cloud =
    process.platform === 'linux' && !!process.env.AURIGA_CLOUD_CHANNEL;
  const shared = cloud && process.env.AURIGA_CLOUD_SHARED === '1';
  const maintenance =
    cloud && process.env.AURIGA_CLOUD_MEMBER === '0' && !shared;
  let paused = cloud && process.env.AURIGA_CLOUD_NETWORK_PAUSED === '1';
  let generation = 0;
  /** @type {import('./runtime-types.js').NetworkProvider|undefined} */
  let provider = options.defaultProvider;
  let attachment = 0;
  /** @type {Awaited<ReturnType<typeof openNetworkRuntime>>|undefined} */
  let runtime;
  /** @type {AbortController|undefined} */
  let controller;
  let tail = Promise.resolve();
  let cleanup = Promise.resolve();
  let stopFailed = false;
  /** @type {Set<Promise<void>>} */
  const attempts = new Set();
  const stop = async (/** @type {typeof runtime} */ candidate) => {
    try {
      await candidate?.close();
    } catch (error) {
      stopFailed = true;
      throw error;
    }
  };
  let controlImporting = false;
  let controlQueue = Promise.resolve();
  let phase = paused ? 'stopped' : provider ? 'idle' : 'unconfigured';
  let reason = 'stopped';
  // Cloud status exports only a fixed explanation. Never return diagnostic
  // records, HTTP bodies, IDs, transport errors or headers to the browser.
  let cloudIssue = '';
  function retire() {
    generation++;
    controller?.abort();
    controller = undefined;
    const previous = runtime;
    runtime = undefined;
    const stopping = previous && stop(previous);
    // An uncooperative pending prepare owns no connection. Do not let its late
    // response block logout or a new login; valid() will retire its candidate.
    cleanup = Promise.allSettled([cleanup, stopping]).then(() => {});
    tail = cleanup;
  }
  function begin() {
    cloudIssue = '';
    retire();
    if (controlImporting || disposed || paused || !authenticated || !provider) {
      phase =
        disposed || paused ? 'stopped' : provider ? 'idle' : 'unconfigured';
      return;
    }
    const expected = generation;
    const currentProvider = provider;
    const abort = new AbortController();
    controller = abort;
    phase = 'connecting';
    const valid = () =>
      !disposed &&
      !paused &&
      authenticated &&
      expected === generation &&
      !abort.signal.aborted;
    const log = createDiagnosticLog(options.ctx, expected);
    /** @param {Record<string,any>} event */
    const emit = (event) => {
      if (cloud && valid() && !event.cancelled) {
        if (event.event === 'ready') cloudIssue = '';
        if (event.event === 'failure') {
          const { phase: stage, code, http_status: status } = event;
          if (code === 'ledger_missing' || code === 'ledger_locked')
            cloudIssue = code;
          else if (status === 401 || status === 403) cloudIssue = 'denied';
          else cloudIssue = cloudStages.get(stage) ?? '';
        }
      }
      log(event);
    };
    tail = tail.then(async () => {
      let attempt = 0;
      while (valid()) {
        const diagnostics = createAttemptDiagnostics({
          emit,
          valid,
          onCloudReady: cloud
            ? () => {
                cloudIssue = '';
              }
            : undefined,
          attempt,
          generation: expected,
          signal: abort.signal,
        });
        let failure = diagnostics.scope('identity_prepare');
        let preparing = false;
        let candidate;
        // Provider resources belong to this one attempt, including failures
        // after opening the shell stream but before a runtime is installed.
        const attemptController = new AbortController();
        let ended = false;
        let closeReason = 'stopped';
        /** @type {()=>void} */
        let notifyClosed = () => {};
        const endedPromise = new Promise((resolve) => {
          notifyClosed = () => {
            ended = true;
            attemptController.abort();
            abort.signal.removeEventListener('abort', notifyClosed);
            resolve(undefined);
          };
        });
        abort.signal.addEventListener('abort', notifyClosed, { once: true });
        try {
          const accessToken = await options.getAccess();
          if (!valid()) return;
          preparing = true;
          const prepared = await currentProvider.prepare({
            accessToken,
            signal: attemptController.signal,
            installation,
            ...(currentProvider.kind === 'device-connection'
              ? { diagnostics }
              : {}),
          });
          if (!valid()) return;
          preparing = false;
          if (cloudIssue === 'grant_pending') cloudIssue = '';
          const input = {
            diagnostics,
            directory: options.directory,
            ctx: options.ctx,
            getAccess: options.getAccess,
            authorizeLocal: options.authorizeLocal,
            acceptsNewConversations: options.acceptsNewConversations,
            networkPreferences: options.networkPreferences,
            onClosed(/** @type {string} */ why) {
              if (ended) return;
              closeReason = why;
              if (valid()) {
                runtime = undefined;
                phase = 'unavailable';
                reason = why === 'forbidden' ? 'forbidden' : 'unavailable';
              }
              notifyClosed();
            },
            onRevoked: () => {
              if (valid()) {
                options.onRevoked?.();
                authenticated = false;
                begin();
              }
            },
          };
          failure = diagnostics.scope('runtime_open');
          candidate = await (options.open ?? openNetworkRuntime)(
            currentProvider.kind === 'device-connection'
              ? {
                  ...input,
                  kind: 'device-connection',
                  signal: attemptController.signal,
                  transportFactory:
                    /** @type {import('./runtime-types.js').PreparedConnection} */ (
                      prepared
                    ).transportFactory,
                  prepared:
                    /** @type {import('./runtime-types.js').PreparedConnection} */ (
                      prepared
                    ),
                }
              : {
                  ...input,
                  prepared:
                    /** @type {import('./runtime-types.js').PreparedNetwork} */ (
                      prepared
                    ),
                  ports: currentProvider.ports,
                },
          );
          if (!valid()) {
            await stop(candidate);
            return;
          }
          runtime = candidate;
          await Promise.race([
            candidate.start(),
            endedPromise.then(() => {
              throw new Error(
                'network runtime closed during start: ' + closeReason,
              );
            }),
          ]);
          if (!valid()) {
            await stop(candidate);
            return;
          }
          if (!ended) phase = 'running';
          // A healthy generation ending (including a planned ticket rotation)
          // must not inherit old penalties. A flapping READY still backs off.
          const readyAt = performance.now();
          await endedPromise;
          if (!valid()) return;
          if (performance.now() - readyAt >= 10_000) attempt = 0;
          throw new Error('network runtime closed: ' + closeReason);
        } catch (error) {
          abort.signal.removeEventListener('abort', notifyClosed);
          if (!valid()) return;
          const cause = /** @type {any} */ (error);
          const waiting =
            cloud &&
            currentProvider.kind === 'device-connection' &&
            preparing &&
            cause?.status === 503 &&
            cause.code === 'cloud.grant_pending';
          if (waiting) {
            if (cloudIssue !== 'grant_pending')
              logEvent('INFO', 'Cloud network waiting for access grant', {});
            cloudIssue = 'grant_pending';
          } else failure.fail(error);
          await stop(candidate);
          attemptController.abort();
          if (!valid()) return;
          if (
            (currentProvider.kind === 'device-connection'
              ? isDeviceRevocationError
              : isRevocationError)(error)
          ) {
            options.onRevoked?.();
            authenticated = false;
            begin();
            return;
          }
          runtime = undefined;
          phase = waiting ? 'connecting' : 'unavailable';
          if (
            /** @type {any} */ (error)?.status === 403 ||
            /** @type {any} */ (error)?.code === 'common.forbidden'
          )
            reason = 'forbidden';
          else if (/** @type {any} */ (error)?.code === 'common.not_found') {
            phase = 'unconfigured';
            reason = 'unconfigured';
          } else if (!ended) reason = 'unavailable';
          // Initial register/prepare uses the same bounded exponential retry
          // principle as transport ticket refresh. No synchronous retry loop.
          await new Promise((resolve) => {
            const wake = () => {
              clearTimeout(timer);
              abort.signal.removeEventListener('abort', wake);
              resolve(undefined);
            };
            const limit = Math.min(
              options.backoff?.maxMs ?? 30000,
              (options.backoff?.baseMs ?? 500) * 2 ** Math.min(attempt++, 6),
            );
            const delay = Math.max(1, Math.floor(limit * (0.5 + random() / 2)));
            const timer = setTimeout(wake, delay);
            timer.unref?.();
            abort.signal.addEventListener('abort', wake, { once: true });
            if (abort.signal.aborted) wake();
          });
        }
      }
    });
    if (maintenance) {
      const attempt = tail;
      attempts.add(attempt);
      const clear = () => attempts.delete(attempt);
      void attempt.then(clear, clear);
    }
  }
  // Only the image-owned maintenance channel receives this event. Stop every
  // live profile before acknowledging the change to the supervisor. A member
  // cannot re-enable messaging by logging in or by attaching another provider.
  function changeMessaging(
    /** @type {boolean} */ value,
    /** @type {Promise<unknown>[]} */ pending,
  ) {
    if (typeof value !== 'boolean' || !Array.isArray(pending) || disposed)
      return;
    paused = value;
    for (const source of new Set([options.defaultProvider, provider])) {
      if (source?.kind === 'device-connection' && source.setPaused)
        pending.push(source.setPaused(value));
    }
    begin();
    pending.push(
      Promise.all([cleanup, controlQueue, ...(value ? attempts : [])]).then(
        () => {
          if (stopFailed) throw new Error('Network stop unconfirmed');
        },
      ),
    );
  }
  if (maintenance) process.on('auriga:cloud-network', changeMessaging);
  return {
    /** Native owner settings may import a public package while signed out or
     * isolated. Suspend the sole cache writer before opening the offline store.
     * @param {any} input */
    importControlOffline(input) {
      const operation = controlQueue.then(async () => {
        if (disposed || paused || !options.offlineControl)
          throw new Error('control import unavailable');
        controlImporting = true;
        retire();
        await cleanup;
        try {
          return await options.offlineControl.importPackage(input);
        } finally {
          controlImporting = false;
          begin();
        }
      });
      controlQueue = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
    /** Cordis-owned trusted provider; not a serialized plugin configuration.
     * @param {import('./runtime-types.js').NetworkProvider} value */
    attach(value) {
      if (disposed) throw new Error('network lifecycle closed');
      provider = value;
      const token = ++attachment;
      begin();
      return () => {
        if (provider === value && token === attachment) {
          provider = options.defaultProvider;
          begin();
        }
      };
    },
    login() {
      if (!authenticated && !disposed) {
        authenticated = true;
        begin();
      }
    },
    logout() {
      authenticated = false;
      begin();
    },
    get preferenceOwner() {
      return authenticated &&
        !disposed &&
        runtime &&
        'preferenceOwner' in runtime &&
        runtime.status.connected
        ? runtime.preferenceOwner
        : undefined;
    },
    get status() {
      const current = runtime?.status ?? {
        available: !!provider && !paused,
        isolation: networkIsolation,
        connected: false,
        state: phase,
        reason,
      };
      return cloudIssue && !current.connected
        ? { ...current, cloudIssue }
        : current;
    },
    get consentAvailable() {
      return !disposed && authenticated && runtime?.consentAvailable === true;
    },
    consentUI(/** @type {unknown} */ context) {
      if (!runtime || !authenticated || disposed)
        throw new Error('network consent unavailable');
      return runtime.consentUI(context);
    },
    messagingUI(/** @type {unknown} */ context) {
      if (!runtime || !authenticated || disposed || !('messagingUI' in runtime))
        throw new Error('messaging unavailable');
      return runtime.messagingUI(context);
    },
    /** @param {unknown} input @param {unknown} context */
    importControlPackage(input, context) {
      if (!runtime || !authenticated || disposed)
        throw new Error('network control import unavailable');
      return runtime.importControlPackage(input, context);
    },
    async close() {
      if (maintenance) process.off('auriga:cloud-network', changeMessaging);
      disposed = true;
      authenticated = false;
      begin();
      await tail;
      await controlQueue;
    },
  };
}
