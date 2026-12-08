import {
  bindControlDescriptorRenegotiation,
  shellAuthFailureReason,
} from './shell-auth.mjs';
import { performance } from 'node:perf_hooks';

const ACL_RETRY_DELAYS_MS = [2000, 4000, 8000, 16000, 30000];
const NON_RETRYABLE_MANUAL_FAILURES = new Set([
  'not_configured',
  'origin_rejected',
  'component_missing',
  'helper_missing',
  'reparse_rejected',
  'vault_invalid',
  'shutdown_failed',
]);

// One writer for this launcher's vault. Never look up a child by PID: requests
// and replies travel on the private IPC channel of the actual spawned process.
export function createShellAuthOwner({
  start,
  signal,
  stopping = () => false,
  schedule = setTimeout,
  cancel = clearTimeout,
  now = () => performance.now(),
}) {
  let auth, failure, work, timer, unbind, closing;
  let closed = false,
    failures = 0,
    aclRetries = 0,
    nextManual = -Infinity;
  const stopped = () => closed || signal?.aborted || stopping();
  const canAutoRetry = () =>
    failure === 'unavailable' ||
    (failure === 'acl_failed' && aclRetries < ACL_RETRY_DELAYS_MS.length);
  const canManualRetry = () =>
    !!failure && !NON_RETRYABLE_MANUAL_FAILURES.has(failure);
  function unschedule() {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
  }
  function retry() {
    if (stopped() || timer !== undefined || !canAutoRetry()) return;
    const ms =
      failure === 'acl_failed'
        ? ACL_RETRY_DELAYS_MS[aclRetries++]
        : Math.min(60000, 1000 * 2 ** Math.min(failures++, 6));
    timer = schedule(() => {
      timer = undefined;
      void attempt(true);
    }, ms);
    timer?.unref?.();
  }
  function attempt(fromRetry = false) {
    if (work || auth || stopped()) return work;
    if (failure && !fromRetry && !canAutoRetry()) return work;
    unschedule();
    work = Promise.resolve()
      .then(async () => {
        if (stopped()) return;
        let reason = 'unavailable',
          next;
        try {
          next = await start((value) => {
            reason = value;
          });
        } catch (error) {
          reason = shellAuthFailureReason(error);
        }
        if (stopped()) {
          await next?.close();
          return;
        }
        auth = next;
        failure = next ? undefined : reason;
        if (next) {
          failures = 0;
          aclRetries = 0;
        }
      })
      .catch(() => {
        failure = 'shutdown_failed';
      })
      .finally(() => {
        work = undefined;
        retry();
      });
    return work;
  }
  function requestRetry() {
    if (
      stopped() ||
      auth ||
      !canManualRetry() ||
      work ||
      now() < nextManual
    )
      return work;
    nextManual = now() + 5000;
    return attempt(true);
  }
  function retire(broken) {
    if (stopped() || auth !== broken || work) return;
    auth = undefined;
    failure = 'unavailable';
    // If closing the old writer fails, do not risk running two writers.
    work = Promise.resolve()
      .then(() => broken.close())
      .catch(() => {
        failure = 'shutdown_failed';
      })
      .finally(() => {
        work = undefined;
        retry();
      });
  }
  return {
    start: () => attempt(false),
    requestRetry,
    get auth() {
      return auth;
    },
    get failure() {
      return failure;
    },
    attach(child) {
      unbind?.();
      if (stopped()) return;
      unbind = bindControlDescriptorRenegotiation(() => auth, child, {
        active: () => !stopped(),
        onUnavailable: retire,
        requestRetry,
      });
    },
    close() {
      if (closing) return closing;
      closed = true;
      unschedule();
      unbind?.();
      closing = Promise.resolve(work).then(async () => {
        const current = auth;
        auth = undefined;
        await current?.close();
      });
      return closing;
    },
  };
}
