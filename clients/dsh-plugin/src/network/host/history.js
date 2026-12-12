/* global structuredClone */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CODES, HostSeamError } from './errors.js';
import { checkDurable } from '../durable/state.js';

/** @typedef {import('../durable/types.js').Submission} Submission
 * @typedef {import('./ledger.js').LedgerState} LedgerState
 * @typedef {{refs:string[],refsDigest:string,files:Map<string,string>}} Archive
 */
const size = 128;
/** @param {string} data */
const hash = (data) => createHash('sha256').update(data).digest('hex');
/** @returns {never} */
const corrupt = () => {
  throw new HostSeamError(
    CODES.ledgerUnavailable,
    'invalid submission history',
  );
};
/** @param {Submission} saved */
const complete = (saved) =>
  saved?.request?.kind === 'message' &&
  typeof saved.result === 'string' &&
  saved.result.length > 0;

// Use a distinct on-disk envelope so an older client cannot ignore the
// idempotency witnesses and replay an operation. Keep the inner source version.
/** @param {import('./store.js').LedgerStoreHandle} handle */
export async function readHistory(handle) {
  const raw = /** @type {any} */ (await handle.load());
  const byKey = /** @type {Map<string,Submission>} */ (new Map());
  const byCall = /** @type {Map<string,Submission>} */ (new Map());
  let refs = /** @type {string[]} */ ([]);
  /** @param {string} key @param {Submission} saved */
  function remember(key, saved) {
    if (byKey.has(key) || (saved.operation && byCall.has(saved.operation)))
      corrupt();
    byKey.set(key, saved);
    if (saved.operation) byCall.set(saved.operation, saved);
  }
  const state = raw?.version === 4 ? raw.state : raw;
  if (raw?.version === 4) {
    if (
      !state?.durable?.submissions ||
      !Array.isArray(raw.refs) ||
      !raw.refs.length ||
      raw.refsDigest !== hash(JSON.stringify(raw.refs)) ||
      !handle.loadHistory
    )
      return corrupt();
    refs = raw.refs;
    for (const ref of refs) {
      if (typeof ref !== 'string' || !/^[a-f0-9]{64}$/.test(ref))
        return corrupt();
      try {
        const data = await handle.loadHistory(ref);
        if (hash(data) !== ref) return corrupt();
        const block = JSON.parse(data);
        if (
          !isDeepStrictEqual(block.identity, state.identity) ||
          block.epoch !== state.durable.producerEpoch ||
          Object.keys(block.submissions).length !== size
        )
          return corrupt();
        checkDurable({
          ...state,
          durable: {
            producerEpoch: block.epoch,
            submissions: block.submissions,
            receive: {},
            inbound: {},
            resumeCursor: '0',
          },
        });
        for (const key of Object.keys(block.submissions)) {
          const saved = block.submissions[key];
          if (!complete(saved)) return corrupt();
          remember(key, saved);
        }
      } catch {
        return corrupt();
      }
    }
  }
  /** @param {LedgerState} draft */
  function validate(draft) {
    for (const [key, saved] of Object.entries(
      draft?.durable?.submissions ?? {},
    )) {
      if (
        byKey.has(key) ||
        (saved.operation &&
          saved.request.kind === 'message' &&
          byCall.has(saved.operation))
      )
        corrupt();
    }
  }
  if (refs.length) validate(state);
  return {
    state,
    /** @param {string} key */
    byKey: (key) => structuredClone(byKey.get(key)),
    /** @param {string} op */
    byCall: (op) => structuredClone(byCall.get(op)),
    /** @param {LedgerState} copy */
    expand(copy) {
      if (copy.durable)
        for (const [key, saved] of byKey)
          copy.durable.submissions[key] = structuredClone(saved);
      return copy;
    },
    /** @param {LedgerState} draft */
    async commit(draft) {
      if (!handle.loadHistory || !draft.durable) {
        await handle.commit(draft);
        return;
      }
      validate(draft);
      const records = draft.durable.submissions;
      const done = Object.entries(records).filter(([, saved]) =>
        complete(saved),
      );
      const files = /** @type {Map<string,string>} */ (new Map());
      const operations = new Set();
      const end = done.length - (done.length % size);
      for (let i = 0; i < end; i += size) {
        const entries = done.slice(i, i + size);
        const data = JSON.stringify({
          identity: draft.identity,
          epoch: draft.durable.producerEpoch,
          submissions: Object.fromEntries(entries),
        });
        files.set(hash(data), data);
        for (const [key, saved] of entries) {
          if (saved.operation) {
            if (operations.has(saved.operation)) return corrupt();
            operations.add(saved.operation);
          }
          delete records[key];
        }
      }
      const next = refs.concat([...files.keys()]);
      await handle.commit(
        draft,
        next.length
          ? { refs: next, refsDigest: hash(JSON.stringify(next)), files }
          : undefined,
      );
      // The outer writer publishes both indexes and the revision in the
      // same turn, only after the caller's final fence has succeeded.
      return () => {
        refs = next;
        for (const [key, saved] of done.slice(0, end))
          remember(key, structuredClone(saved));
      };
    },
  };
}
