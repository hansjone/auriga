import { Buffer } from 'node:buffer';
import { parseStrictJson } from '../trust/jcs.js';
import { encoding } from '../../generated/network/contract.js';

// A distinct, schema-defined status envelope fails closed on text-only peers.
// No string in an ordinary text message can opt it into remote execution.
const state = 'auriga_remote_v1';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const controls = new Set([
  'progress',
  'profile',
  'question',
  'answer',
  'steer',
  'artifact',
]);
const reasons = new Map([
  ['model_route_not_found', '远端模型路由不存在（HTTP 404）。'],
  ['model_unavailable', '远端模型不可用。'],
  ['model_request_failed', '远端模型调用失败。'],
  ['model_blocked', '远端模型拦截了请求。'],
  ['model_limit', '远端模型已达使用上限。'],
  ['execution_failed', '远端执行失败，请检查会话和模型。'],
  ['empty_result', '远端没有可共享的最终答复。'],
  ['mixed_input', '远端轮次包含其他输入，无法共享答复。'],
  ['result_too_large', '远端答复超过消息上限，请交付附件。'],
]);
// Keep the original failed envelope readable to older receivers. Never
// forward native exception text or classify a successful reply as an error.
/** @param {string} code */
export function failureText(code) {
  return reasons.get(code) ?? '远端执行失败，请检查会话和模型。';
}
/** @param {string|undefined} text */
export function failureCode(text) {
  for (const [code, message] of reasons) if (message === text) return code;
  return 'execution_failed';
}
/** @param {unknown} text */
export function validControl(text) {
  return (
    typeof text === 'string' &&
    !!text.trim() &&
    text.length <= 1000 &&
    Buffer.byteLength(text) <= 2048
  );
}
/** @param {string} text */
export function profileValue(text) {
  const value = parseStrictJson(Buffer.from(text), {
    maxBytes: 2048,
    maxDepth: 2,
    maxNodes: 4,
  });
  if (
    !value ||
    Object.keys(value).sort().join(',') !== 'activeTasks,capabilities' ||
    typeof value.capabilities !== 'string' ||
    value.capabilities.length > 160 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.capabilities) ||
    !Number.isSafeInteger(value.activeTasks) ||
    value.activeTasks < 0 ||
    value.activeTasks > 100000
  )
    throw new Error('network.protocol_error');
  return { capabilities: value.capabilities, activeTasks: value.activeTasks };
}
const kinds = new Set([
  ...controls,
  'request',
  'running',
  'cancel',
  'completed',
  'cancelled',
  'failed',
]);

/** @typedef {{kind:string,taskId:string,roundId:string,text?:string,eventId?:string}} RemoteEvent */
/** @param {any} body @returns {RemoteEvent|null} */
export function decodeRemote(body) {
  if (
    body?.subtype !== 'status' ||
    body.state !== state ||
    body.revision !== '1' ||
    typeof body.text !== 'string' ||
    Object.keys(body).length !== 4 ||
    Buffer.byteLength(JSON.stringify(body)) > encoding.maxBodyBytes
  )
    return null;
  try {
    const e = parseStrictJson(Buffer.from(body.text));
    if (
      !e ||
      !kinds.has(e.kind) ||
      typeof e.taskId !== 'string' ||
      !uuid.test(e.taskId) ||
      typeof e.roundId !== 'string' ||
      !uuid.test(e.roundId)
    )
      return null;
    if (controls.has(e.kind)) {
      if (
        Object.keys(e).sort().join(',') !==
          'eventId,kind,roundId,taskId,text' ||
        typeof e.eventId !== 'string' ||
        !uuid.test(e.eventId) ||
        (e.kind === 'artifact'
          ? typeof e.text !== 'string' || !e.text.trim()
          : !validControl(e.text))
      )
        return null;
      if (e.kind === 'profile') profileValue(e.text);
      return e;
    }
    const text = ['request', 'completed', 'failed'].includes(e.kind);
    if (
      Object.keys(e).sort().join(',') !==
      (text ? 'kind,roundId,taskId,text' : 'kind,roundId,taskId')
    )
      return null;
    if (text && (typeof e.text !== 'string' || !e.text.trim())) return null;
    return e;
  } catch {
    return null;
  }
}
/** @param {RemoteEvent} event */
export function encodeRemote(event) {
  const body = {
    subtype: /** @type {const} */ ('status'),
    state,
    revision: '1',
    text: JSON.stringify(event),
  };
  if (!decodeRemote(body)) throw new Error('network.protocol_error');
  return body;
}
