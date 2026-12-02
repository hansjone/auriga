import {
  bindControlDescriptorRenegotiation,
  shellAuthFailureReason,
} from './shell-auth.mjs';
import { performance } from 'node:perf_hooks';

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
    nextManual = -Infinity;
  const stopped = () => closed || signal?.aborted || stopping();
  function unschedule() {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
  }
  function retry() {
    if (stopped() || timer !== undefined || failure !== 'unavailable') return;
    const ms = Math.min(60000, 1000 * 2 ** Math.min(failures++, 6));
    timer = schedule(() => {
      timer = undefined;
      void attempt();
    }, ms);
    timer?.unref?.();
  }
  function attempt() {
    if (work || auth || stopped() || (failure && failure !== 'unavailable'))
      return work;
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
        if (next) failures = 0;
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
      failure !== 'unavailable' ||
      work ||
      now() < nextManual
    )
      return work;
    nextManual = now() + 5000;
    return attempt();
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
    start: attempt,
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
