import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { parseStrictJson } from '../trust/jcs.js';

// Only explicitly supplied bytes cross the network. Never open a path or URL
// from a tool call or render untrusted bytes in the application origin.
const limit = 512 * 1024;
const block = 10 * 1024; // base64 characters; leaves room for the envelope
const entries = 8;
const digest = /^[a-f0-9]{64}$/;
const unsafe =
  /[\p{C}<>:"/\\|?*]|[. ]$|^\s|^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;
const suffix =
  /\.(?:txt|md|csv|tsv|json|log|patch|diff|png|jpg|jpeg|webp|pdf|zip|xlsx|docx|pptx|gz|tar|tgz|bin)$/i;
/** @param {string} [code] @returns {never} */
function invalid(code = 'protocol_error') {
  throw new Error('network.' + code);
}
/** @param {unknown} value @returns {value is string} */
function validName(value) {
  return (
    typeof value === 'string' &&
    value.length <= 120 &&
    !value.startsWith('.') &&
    value === value.normalize('NFC') &&
    !unsafe.test(value) &&
    suffix.test(value)
  );
}
/** @param {Buffer|string} value */
const hash = (value) => createHash('sha256').update(value).digest('hex');
/** @param {string} name @param {string} sha256 */
const key = (name, sha256) => hash(name + '\0' + sha256);
/** @param {number} size */
const encodedSize = (size) => Math.ceil(size / 3) * 4;
/** @param {unknown} input */
export function attachmentInput(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== 3
  )
    invalid();
  const fields = Object.getOwnPropertyDescriptors(input);
  const value = /** @param {string} k */ (k) =>
    Object.hasOwn(fields, k) && fields[k].enumerable
      ? fields[k].value
      : undefined;
  const name = value('name'),
    data = value('data'),
    text = value('text');
  if (value('action') !== 'attach' || !validName(name)) invalid();
  if (
    typeof text === 'string' &&
    text &&
    Buffer.byteLength(text) <= limit &&
    !/\p{Cs}/u.test(text)
  )
    return { action: 'attach', name, text };
  if (
    typeof data === 'string' &&
    data &&
    data.length <= encodedSize(limit) &&
    Buffer.from(data, 'base64').toString('base64') === data &&
    Buffer.byteLength(data, 'base64') <= limit
  )
    return { action: 'attach', name, data };
  return invalid('invalid_attachment');
}
/** @typedef {{id:string,size:number}} Reservation */
/** @param {Reservation[]} items @param {number} size */
function checkQuota(items, size) {
  if (
    items.length >= entries ||
    items.reduce((n, x) => n + x.size, size) > limit
  )
    invalid('quota_exceeded');
}
/** Called in the sending ledger transaction, before any frame is sent.
 * A failed send may have delivered some frames. Keep its reservation so a
 * retry of that content is free but a different file cannot oversubscribe.
 * @param {{reservedArtifacts?:Reservation[]}} row @param {Reservation} file */
export function reserveArtifact(row, { id, size }) {
  const items = (row.reservedArtifacts ??= []);
  const previous = items.find((x) => x.id === id);
  if (previous) {
    if (previous.size !== size) invalid();
    return;
  }
  checkQuota(items, size);
  items.push({ id, size });
}
/** @param {unknown} input @param {(eventId:string,text:string)=>Promise<unknown>} emit
 * @param {(file:Reservation)=>Promise<void>} [reserve] */
export async function publishArtifact(input, emit, reserve) {
  const { name, text, data } = attachmentInput(input);
  const bytes =
    text === undefined
      ? Buffer.from(/** @type {string} */ (data), 'base64')
      : Buffer.from(text);
  const sha256 = hash(bytes);
  const meta = { id: key(name, sha256), name, size: bytes.length, sha256 };
  await reserve?.(meta);
  const encoded = bytes.toString('base64');
  for (let offset = 0; offset < encoded.length; offset += block) {
    await emit(
      randomUUID(),
      JSON.stringify({
        ...meta,
        index: offset / block,
        data: encoded.slice(offset, offset + block),
      }),
    );
  }
  return meta;
}
/** @typedef {{id:string,name:string,size:number,sha256:string,parts:Record<string,string>,complete?:boolean}} Entry */
/** @param {any} row @returns {Entry[]} */
const files = (row) => row.attachments ?? [];
/** @param {Entry} item */
function verify(item) {
  const count = Math.ceil(encodedSize(item.size) / block);
  const data = Array.from({ length: count }, (_, i) => item.parts[i]).join('');
  if (
    data.length !== encodedSize(item.size) ||
    hash(Buffer.from(data, 'base64')) !== item.sha256
  )
    invalid();
  return data;
}
/** Accept only after the manager checks the peer, grant, session and round.
 * @param {any} row @param {{text?:string}} event */
export function receiveArtifact(row, event) {
  if (typeof event.text !== 'string' || event.text.length > 16384) invalid();
  const part = parseStrictJson(Buffer.from(event.text), {
    maxBytes: 16384,
    maxDepth: 2,
    maxNodes: 10,
  });
  if (
    !part ||
    Object.keys(part).sort().join(',') !== 'data,id,index,name,sha256,size'
  )
    invalid();
  const { id, name, size, sha256, index, data } = part;
  if (
    !validName(name) ||
    typeof sha256 !== 'string' ||
    !digest.test(sha256) ||
    id !== key(name, sha256) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= Math.ceil(encodedSize(size) / block) ||
    typeof data !== 'string' ||
    data.length !== Math.min(block, encodedSize(size) - index * block) ||
    Buffer.from(data, 'base64').toString('base64') !== data ||
    Buffer.byteLength(data, 'base64') !==
      Math.min((3 * block) / 4, size - (index * 3 * block) / 4)
  )
    invalid();
  const items = files(row);
  let item = items.find((x) => x.id === id);
  if (!item) {
    checkQuota(items, size);
    item = { id, name, size, sha256, parts: {} };
    items.push(item);
    row.attachments = items;
  }
  if (
    item.size !== size ||
    (Object.hasOwn(item.parts, index) && item.parts[index] !== data)
  )
    invalid();
  item.parts[index] = data;
  if (Object.keys(item.parts).length === Math.ceil(encodedSize(size) / block)) {
    verify(item);
    item.complete = true;
  }
}
/** @param {any} row */
export function artifactList(row) {
  return files(row)
    .filter((x) => x.complete)
    .map(({ id, name, size, sha256 }) => ({ id, name, size, sha256 }));
}
/** @param {any} row @param {unknown} artifactId */
export function downloadArtifact(row, artifactId) {
  const item = files(row).find((x) => x.complete && x.id === artifactId);
  if (!item || !validName(item.name) || key(item.name, item.sha256) !== item.id)
    invalid('unauthorized');
  return { name: item.name, data: verify(item) };
}
