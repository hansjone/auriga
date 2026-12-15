import { Buffer } from 'node:buffer';
import { parseStrictJson } from '../trust/jcs.js';
import { encoding } from '../../generated/network/contract.js';

// A distinct, schema-defined status envelope fails closed on text-only peers.
// No string in an ordinary text message can opt it into remote execution.
const state = 'auriga_remote_v1';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const kinds = new Set([
  'request',
  'running',
  'cancel',
  'completed',
  'cancelled',
  'failed',
]);

/** @typedef {{kind:string,taskId:string,roundId:string,text?:string}} RemoteEvent */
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
