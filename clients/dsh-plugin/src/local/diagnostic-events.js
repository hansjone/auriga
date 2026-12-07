import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { logEvent } from '../observability/index.js';
import { diagnosticCode, diagnosticStatus } from './diagnostic.js';

export const shellStates = new Set([
  'signed_out',
  'authenticating',
  'authenticated',
  'unreachable',
  'reauth_required',
  'revoked',
]);
export const shellReasons = new Set([
  'user_action',
  'expired',
  'offline',
  'source_disabled',
  'account_changed',
  'shell_restarted',
  'revalidation_rejected',
  'revalidation_unreachable',
  'user_logout',
  'admin_disabled',
  'member_disabled',
  'platform_rejected',
  'login_denied',
  'rate_limited',
]);
export const handoffReasons = new Set([
  'exchange_completed',
  'exchange_failed',
  'followup_elapsed',
  'followup_cancelled',
]);

/** @param {unknown} value */
export function diagnosticId(value) {
  return typeof value === 'string' &&
    /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})$/i.test(
      value,
    )
    ? value
    : undefined;
}

/** @param {number} started */
export const elapsedMs = (started) =>
  Math.max(0, Math.round(performance.now() - started));

/** @typedef {{state?:string,reason?:string,code?:unknown,trace_id?:unknown,correlation_id?:unknown,duration_ms?:number}} EventFields */
/** @typedef {EventFields & {action?:string,status?:number,retryable?:boolean,backoff_ms?:number,from_state?:string,to_state?:string,auth_state?:string,from_connectivity?:string,connectivity?:string,detail?:string,ttl_ms?:number,event_type?:string}} LogFields */
/** @typedef {{ts:string,category:string,stage:string,state?:string,reason?:string,code?:string,trace_id?:string,correlation_id?:string,duration_ms?:number}} ConnectionEvent */

/** One owner runtime, with no references to IPC payloads or identities.
 * Callers provide fixed categories, stage, state and reason codes only. */
export function createConnectionDiagnostics({
  now = Date.now,
  monotonic = () => performance.now(),
} = {}) {
  /** @type {ConnectionEvent[]} */ const recent = [];
  /** @type {ConnectionEvent|null} */ let lastFailure = null;
  /** @type {Map<string,number>} */ const emitted = new Map();
  return {
    /** @param {'INFO'|'WARN'} level @param {string} category @param {string} stage
     * @param {LogFields} [fields] @param {number} [interval] */
    record(level, category, stage, fields = {}, interval = 0) {
      const {
        state,
        reason,
        duration_ms,
        action,
        retryable,
        backoff_ms,
        from_state,
        to_state,
        auth_state,
        from_connectivity,
        connectivity,
        detail,
        ttl_ms,
        event_type,
      } = fields;
      const safeToken = (/** @type {unknown} */ v) =>
        typeof v === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(v) ? v : undefined;
      const safeDetail = safeToken(detail);
      const safeEventType = safeToken(event_type);
      const safeTtlMs =
        typeof ttl_ms === 'number' && Number.isFinite(ttl_ms)
          ? Math.round(ttl_ms)
          : undefined;
      const code = diagnosticCode(fields.code);
      const trace_id = diagnosticId(fields.trace_id);
      const status = diagnosticStatus(fields.status);
      if (interval) {
        const key = JSON.stringify([
          stage,
          action,
          reason,
          code,
          status,
          retryable,
        ]);
        const time = monotonic();
        if (time - (emitted.get(key) ?? -Infinity) < interval) return;
        emitted.delete(key);
        emitted.set(key, time);
        const oldest = emitted.keys().next().value;
        if (emitted.size > 64 && oldest) emitted.delete(oldest);
      }
      const correlation_id =
        diagnosticId(fields.correlation_id) ??
        (level === 'WARN' && !trace_id ? randomUUID() : undefined);
      const summary = {
        category,
        stage,
        state,
        reason,
        code,
        trace_id,
        correlation_id,
        duration_ms,
      };
      const event = { ts: new Date(now()).toISOString(), ...summary };
      recent.unshift(event);
      if (recent.length > 20) recent.pop();
      if (level === 'WARN') lastFailure = event;
      logEvent(level, 'Cloud connection diagnostic', {
        ...summary,
        action,
        status,
        retryable,
        backoff_ms,
        from_state,
        to_state,
        auth_state,
        from_connectivity,
        connectivity,
        detail: safeDetail,
        ttl_ms: safeTtlMs,
        event_type: safeEventType,
      });
    },
    snapshot() {
      return {
        recentEvents: recent.map((event) => ({ ...event })),
        lastFailure: lastFailure && { ...lastFailure },
      };
    },
  };
}
