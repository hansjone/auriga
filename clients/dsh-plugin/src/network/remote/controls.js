import { createHash, randomUUID } from 'node:crypto';
import { receiveArtifact } from './artifacts.js';
import { failureCode, validControl } from './protocol.js';

/** @typedef {import('./manager.js').Row} Row */
/** @typedef {import('./protocol.js').RemoteEvent} RemoteEvent */

/** @param {string} text */
export function title(text) {
  // Context and inline file excerpts follow the task on separate lines.
  const first = text.trim().split(/[\r\n\u0085\u2028\u2029]/u, 1)[0];
  return Array.from(first.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim())
    .slice(0, 72)
    .join('');
}

/** Stable across retries of a tool call. A new panel gesture has no call id.
 * @param {Row} row @param {string} kind @param {any} execution */
export function controlId(row, kind, execution) {
  if (!execution) return randomUUID();
  const id = execution.callId;
  if (typeof id !== 'string' || !id || id.length > 512)
    throw new Error('network.protocol_error');
  const hash = createHash('sha256')
    .update(JSON.stringify([row.roundId, kind, id]))
    .digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

/** @param {any} value @param {string} fields */
export function exact(value, fields) {
  return Object.keys(value).sort().join(',') === fields;
}

/** @param {any} input */
export function panelShape(input) {
  switch (input.action) {
    case 'detail':
      return (
        exact(input, 'action,sessionId,side,taskId') &&
        typeof input.taskId === 'string' &&
        !!input.taskId &&
        ['parent', 'worker'].includes(input.side)
      );
    case 'summary':
    case 'list':
      return exact(input, 'action,sessionId');
    case 'cancel':
      return exact(input, 'action,roundId,sessionId,taskId');
    case 'download':
      return exact(input, 'action,artifactId,roundId,sessionId,taskId');
    case 'continue':
      return (
        exact(input, 'action,roundId,sessionId,taskId,text') &&
        validControl(input.text)
      );
    case 'steer':
      return exact(input, 'action,roundId,sessionId,taskId,text');
    case 'answer':
      return exact(input, 'action,questionId,roundId,sessionId,taskId,text');
    case 'localSteer':
      return (
        exact(input, 'action,agentId,sessionId,text') &&
        validControl(input.text)
      );
    case 'localCancel':
      return exact(input, 'action,agentId,sessionId');
    default:
      return false;
  }
}

/** @param {Row} row */
export function clearQuestion(row) {
  delete row.question;
  delete row.questionId;
  delete row.questionNotified;
}

/** A bounded set per turn. Once full, new input is declined rather than
 * forgetting an earlier steering id and executing that input again.
 * @param {Row} row @param {string} eventId */
export function remember(row, eventId) {
  const ids = (row.controls ??= []);
  if (ids.includes(eventId) || ids.length >= 256) return false;
  ids.push(eventId);
  return true;
}

/** @param {Row} row @param {string} text */
export function appendProgress(row, text) {
  const history = (row.progress ??= []);
  if (history.at(-1) === text) return;
  history.push(text);
  if (history.length > 20) history.shift();
}

/** Apply a verified message addressed to an existing parent row.
 * @param {Row} r @param {RemoteEvent} event */
export function onParentEvent(r, event) {
  // The authenticated worker is stronger evidence of delivery than an
  // ambiguous send receipt. Keep a timed-out wait closed until a final result.
  r.dispatched = true;
  const { kind, eventId, text } = event;
  if (kind === 'artifact') {
    receiveArtifact(r, event);
    return;
  }
  if (kind === 'progress' || kind === 'question') {
    if (r.status === 'stopping' || !eventId || !text || !remember(r, eventId))
      return;
    if (kind === 'question') {
      // The next worker question may overtake the local send receipt
      // for the previous answer. Late replays are filtered by event id.
      clearQuestion(r);
      r.question = text;
      r.questionId = eventId;
    } else appendProgress(r, text);
    if (r.status !== 'unknown') r.status = 'running';
    return;
  }
  if (kind === 'running' && ['unknown', 'stopping'].includes(r.status)) return;
  if (kind !== 'running') clearQuestion(r);
  r.status = kind;
  delete r.errorCode;
  if (kind === 'failed') r.errorCode = failureCode(text);
  if (text) r.text = text;
}

const known = new Set([
  'network.contact_denied',
  'network.target_unavailable',
  'network.contact_pending',
  'network.unauthorized',
  'network.local_registration_required',
  'network.protocol_error',
  'network.conflict',
  'network.overloaded',
  'network.quota_exceeded',
]);
/** Errors after handoff may hide an executed request. Never infer failure
 * from the exception text alone, or copy arbitrary error data into results.
 * @param {any} error @returns {Partial<Row>} */
export function deliveryError(error) {
  if (error?.beforeOutbox !== true)
    return { status: 'unknown', errorCode: 'network.outcome_unknown' };
  const reason = error.code ?? error.message;
  return {
    status: 'failed',
    errorCode: known.has(reason) ? reason : 'submission_failed',
    text: '委派未提交，请检查目标、授权和网络状态。',
  };
}
