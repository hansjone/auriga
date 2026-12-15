/* global structuredClone */
import { setTimeout as delay } from 'node:timers/promises';
import { BeforeNetworkDispatch } from '../broker-port.js';
import { canonicalize, parseStrictJson } from '../trust/jcs.js';
import { isUint64String } from '../host/address.js';
import { createKeyedMutex } from '../host/keyed-mutex.js';

/** @param {import('../host/ledger.js').Ledger} ledger @param {string} epoch */
export async function saveProducerEpoch(ledger, epoch) {
  if (!isUint64String(epoch) || epoch === '0')
    throw new Error('invalid producer epoch');
  if (ledger.peek().durable) {
    if (ledger.peek().durable?.producerEpoch !== epoch)
      throw new Error('producer epoch changed');
    return;
  }
  await ledger.update((draft) => {
    draft.durable = {
      producerEpoch: epoch,
      submissions: {},
      receive: {},
      inbound: {},
      resumeCursor: '0',
    };
  });
}

/** @param {import('./types.js').Submission} saved @param {number} time */
export const activeSubmission = (saved, time) =>
  saved.result === null &&
  !saved.failure &&
  saved.recovery !== 'cancelled' &&
  saved.recovery !== 'manual' &&
  time < saved.expiresAt;

/** Same immutable request is the recovery query. No automatic replacement key.
 * @param {{ledger:import('../host/ledger.js').Ledger,submit:(request:import('../../generated/network/SubmitRequest.js').SubmitRequest,signal:AbortSignal,hostSessionId?:string)=>Promise<Uint8Array>,assertCurrent:()=>void,signal?:AbortSignal,now?:()=>number}} options */
export function createDurableOutbox({
  ledger,
  submit,
  assertCurrent,
  signal,
  now = Date.now,
}) {
  const locks = createKeyedMutex();
  const current = () => {
    signal?.throwIfAborted();
    assertCurrent();
    ledger.assertAvailable();
  };
  /** @param {import('../../generated/network/SubmitRequest.js').SubmitRequest} request @param {string} bindingId @param {AbortSignal} [execution] @param {()=>void} [beforeSend] @param {{operation:string,inputDigest:string}} [intent] @param {boolean} [background] */
  async function send(
    request,
    bindingId,
    execution,
    beforeSend = () => {},
    intent,
    background = false,
  ) {
    // Snapshot before the first await: a caller cannot mutate a saved request.
    const original = structuredClone(request);
    if (original.lookup_only !== undefined)
      throw new Error('network.protocol_error');
    const key = canonicalize([
      original.source.source_binding,
      original.idempotency.producer_epoch,
      original.idempotency.key,
    ]);
    return locks.run(key, async () => {
      current();
      execution?.throwIfAborted();
      beforeSend();
      const state = ledger.peek().durable;
      if (!state || original.idempotency.producer_epoch !== state.producerEpoch)
        throw new Error('producer epoch unavailable');
      const existing =
        state.submissions[key] ?? ledger.archivedSubmission?.(key);
      // A queued recovery may have observed an earlier, in-flight snapshot.
      // Re-admission of a manual retry must only happen on an explicit call.
      if (background && (!existing || !activeSubmission(existing, now())))
        return;
      if (
        existing &&
        (canonicalize(existing.request) !== canonicalize(original) ||
          existing.bindingId !== bindingId ||
          (intent &&
            (existing.operation !== intent.operation ||
              existing.inputDigest !== intent.inputDigest)))
      )
        throw new Error('network.conflict');
      if (existing?.recovery === 'cancelled')
        throw new Error('network.expired');
      if (existing?.result)
        return parseStrictJson(Buffer.from(existing.result));
      if (existing?.failure)
        throw Object.assign(new Error(existing.failure), {
          code: existing.failure,
        });
      const binding = Object.values(ledger.peek().bindings).find(
        (value) => value.bindingId === bindingId,
      );
      /** @type {import('./types.js').Submission} */
      const saved = existing ?? {
        ...intent,
        recovery: 'lookup',
        request: original,
        bindingId,
        sourceSnapshot: binding
          ? {
              binding: structuredClone(binding),
              registration: structuredClone(
                ledger.peek().locals[binding.local],
              ),
              bindingRevision:
                ledger.peek().sourceControl?.entries[binding.local]
                  ?.bindingRevision ?? null,
            }
          : null,
        expiresAt:
          original.kind === 'first_contact' && original.response_deadline
            ? Date.parse(original.response_deadline)
            : now() + (original.ttl ?? 86400) * 1000,
        result: null,
      };
      const manual = existing?.recovery === 'manual';
      if (manual && now() >= saved.expiresAt)
        throw new Error('network.expired');
      if (!existing || manual) {
        await ledger.update((draft) => {
          if (!draft.durable) throw new Error('producer epoch unavailable');
          execution?.throwIfAborted();
          beforeSend();
          const records = draft.durable.submissions;
          if (manual ? records[key]?.recovery !== 'manual' : records[key])
            throw new Error('network.conflict');
          const time = now();
          if (
            Object.values(records).filter((v) => activeSubmission(v, time))
              .length >= 128
          )
            throw Object.assign(new Error('network.overloaded'), {
              code: 'network.overloaded',
              retryable: true,
            });
          records[key] = manual ? { ...saved, recovery: 'lookup' } : saved;
          if (intent && draft.durable.routes)
            delete draft.durable.routes[intent.operation];
        }, current);
      }
      try {
        current();
        execution?.throwIfAborted();
        beforeSend();
      } catch (error) {
        // Only a never-dispatched original can be cancelled with certainty.
        // Even a crash before this commit leaves a lookup-only record.
        if (!existing || manual)
          await ledger.update((draft) => {
            if (draft.durable)
              draft.durable.submissions[key].recovery = 'cancelled';
          });
        throw error;
      }
      if (
        existing &&
        original.kind === 'first_contact' &&
        saved.recovery === 'lookup'
      )
        throw new Error('network.contact_pending');
      const remaining = saved.expiresAt - now();
      const lookup =
        !!existing &&
        (remaining <= 0 || saved.recovery === 'lookup') &&
        original.kind === 'message';
      if (!lookup && remaining <= 0)
        throw new Error('network.outcome_unknown: original submission expired');
      const abort = new AbortController();
      const timer = setTimeout(
        () => abort.abort(),
        lookup ? 15000 : Math.min(15000, remaining),
      );
      const stop = () => abort.abort();
      signal?.addEventListener('abort', stop, { once: true });
      execution?.addEventListener('abort', stop, { once: true });
      try {
        current();
        execution?.throwIfAborted();
        // The other endpoint may hold a short-lived reservation on this
        // thread. Only a confirmed rejection of a fresh, non-task frame
        // allows another attempt, with exactly the original producer key.
        const control =
          !existing &&
          !background &&
          !lookup &&
          original.kind === 'message' &&
          original.intent === 'information' &&
          original.thread_id &&
          original.body.state === 'auriga_remote_v1';
        let bytes;
        for (let attempt = 0; ; attempt++) {
          try {
            bytes = await submit(
              structuredClone(
                lookup
                  ? { ...saved.request, lookup_only: true }
                  : saved.request,
              ),
              abort.signal,
              binding?.hostSessionId,
            );
            break;
          } catch (error) {
            if (
              !control ||
              attempt >= 2 ||
              /** @type {{code?:string}|null} */ (error)?.code !==
                'network.conflict'
            )
              throw error;
            await delay(attempt ? 650 : 250, undefined, {
              signal: abort.signal,
            });
            current();
            execution?.throwIfAborted();
            abort.signal.throwIfAborted();
            if (now() >= saved.expiresAt) throw error;
            beforeSend();
          }
        }
        current();
        execution?.throwIfAborted();
        abort.signal.throwIfAborted();
        const result = parseStrictJson(bytes);
        if (
          !['platform_stored', 'request_submitted', 'contact_pending'].includes(
            result?.status,
          )
        )
          throw new Error('invalid SendResult');
        await ledger.update((draft) => {
          if (!draft.durable) throw new Error('producer epoch unavailable');
          draft.durable.submissions[key].result =
            Buffer.from(bytes).toString('utf8');
        }, current);
        return result;
      } catch (error) {
        if (lookup)
          throw new Error('network.outcome_unknown: no confirmed result');
        const code = /** @type {{code?:string}|null} */ (error)?.code;
        if (
          code &&
          [
            'network.target_unavailable',
            'network.contact_denied',
            'network.conflict',
            'network.quota_exceeded',
            'network.protocol_error',
            'network.unauthorized',
          ].includes(code)
        ) {
          await ledger.update((draft) => {
            if (!draft.durable) throw new Error('producer epoch unavailable');
            draft.durable.submissions[key].failure = code;
          }, current);
        } else if (
          error instanceof BeforeNetworkDispatch &&
          (!existing || manual) &&
          !signal?.aborted
        ) {
          // No IPC was attempted. Only a fresh, explicit retry can re-admit this
          // operation. It consumes no pending slot and reconnect never dispatches it.
          await ledger.update((draft) => {
            if (draft.durable)
              draft.durable.submissions[key].recovery = execution?.aborted
                ? 'cancelled'
                : 'manual';
          }, current);
          if (
            execution?.aborted &&
            ledger.peek().durable?.submissions[key].recovery === 'manual'
          ) {
            await ledger.update((draft) => {
              if (draft.durable)
                draft.durable.submissions[key].recovery = 'cancelled';
            }, current);
          }
        } else if (!execution && !signal?.aborted) {
          // An interrupted invocation may only look up an outcome. Transport
          // failures keep the original key for the bounded retry window.
          await ledger.update((draft) => {
            if (draft.durable)
              draft.durable.submissions[key].recovery = 'retry';
          }, current);
        }
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        execution?.removeEventListener('abort', stop);
      }
    });
  }
  return {
    send,
    async recover() {
      for (const saved of Object.values(
        ledger.peek().durable?.submissions ?? {},
      )) {
        current();
        if (
          saved.request.kind !== 'first_contact' &&
          activeSubmission(saved, now())
        )
          await send(
            saved.request,
            saved.bindingId,
            undefined,
            undefined,
            undefined,
            true,
          ).catch(() => current());
      }
    },
  };
}
