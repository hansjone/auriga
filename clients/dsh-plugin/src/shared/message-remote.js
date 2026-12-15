import { createHash } from 'node:crypto';
import { formatAddress, parseAddressText } from '../network/host/address.js';
import { createRemoteManager } from '../network/remote/manager.js';
import { createRemoteNative } from '../network/remote/native.js';
import { decodeRemote } from '../network/remote/protocol.js';
import { executionSession } from './task-context.js';
import { fail } from './protocol.js';

/** A stable original v2 idempotency key from the public Host call identity.
 * @param {string} sessionId @param {string} callId */
function messageId(sessionId, callId) {
  if (typeof callId !== 'string' || !callId || callId.length > 512) fail();
  const bytes = createHash('sha256')
    .update('Auriga.SharedMessage.Tool.v1\0' + sessionId + '\0' + callId)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Each receiver and grant owns a private projection. A shared member never
 * gets a raw inbox handle, a retained tool capability or a native subagent.
 * @param {any} ctx
 * @param {{scope:any,ledger:any,assertCurrent:()=>void,isEnabled:()=>boolean,getRevision:()=>string|undefined}} options */
export function createMemberRemote(
  ctx,
  { scope, ledger, assertCurrent, isEnabled, getRevision },
) {
  const {
    registration: { local },
    binding: { sessionId },
    connection: { realm },
  } = scope.context;
  const agent = ctx.agents.get(sessionId);
  const senders = new WeakMap();
  const version = () => {
    const state = ledger.peek();
    const setting = state.durable.receive[local];
    return isEnabled() &&
      getRevision() &&
      setting?.enabled === true &&
      !setting.pending &&
      state.bindings[local].receiveMode === 'thread_messages'
      ? setting.version
      : undefined;
  };
  /** @typedef {ReturnType<typeof createRemoteManager>} Manager */
  /** @typedef {{revision:string,grant:string,revoking:boolean,manager:Manager}} Slot */
  /** @type {Slot|undefined} */
  let active;
  function get() {
    assertCurrent();
    const revision = getRevision(),
      grant = version();
    if (!revision || !grant) throw new Error('shared.revoked');
    if (active?.revision === revision && active.grant === grant)
      return active.manager;
    active?.manager.dispose();
    const slot = /** @type {Slot} */ ({ revision, grant, revoking: false });
    const current = () => {
      if (active !== slot || executionSession(ctx, { agent }) !== sessionId)
        fail('shared.revoked');
      if (slot.revoking) return;
      assertCurrent();
      if (getRevision() !== revision || version() !== grant)
        fail('shared.revoked');
    };
    const canSend = () => {
      current();
      if (slot.revoking) fail('shared.revoked');
    };
    const manager = createRemoteManager({
      ctx,
      current,
      standalone: true,
      native: createRemoteNative(ctx),
      enabled: async (id, receiving) =>
        id === sessionId &&
        revision === getRevision() &&
        version() === grant &&
        (receiving === undefined || receiving === grant),
      read: async () => ledger.readRemote(revision, current),
      write: async (rows) => ledger.writeRemote(revision, rows, current),
      async send({ sessionId: id, target, callId, body, execution }) {
        canSend();
        if (id !== sessionId || !decodeRemote(body))
          fail('common.validation_failed');
        const address = parseAddressText(target, realm);
        if (address.node === '0' || address.local === '0')
          fail('common.validation_failed');
        const request = {
          messageId: messageId(sessionId, callId),
          target: { realm, node: address.node, local: address.local },
          body,
        };
        let result;
        if (execution) {
          const send = senders.get(execution);
          if (!send || execution.agent !== agent || execution.signal?.aborted)
            fail();
          result = await send(sessionId, request, execution.signal, execution);
        } else {
          result = await scope.sendEvent(request, canSend);
        }
        current();
        if (result?.status !== 'platform_stored') fail('common.unavailable');
        return { target: formatAddress(address) };
      },
    });
    slot.manager = manager;
    active = slot;
    return manager;
  }
  return {
    version,
    /** @param {any} input */
    async panel(input) {
      if (input?.sessionId !== sessionId) fail('shared.binding_mismatch');
      const manager = get();
      const result = await manager.panel(sessionId, input);
      if (manager !== get()) fail('shared.binding_mismatch');
      return result;
    },
    accept: (/** @type {Parameters<Manager['accept']>[0]} */ input) =>
      get().accept(input),
    started: (/** @type {Parameters<Manager['started']>[0]} */ input) =>
      get().started(input),
    resume: () => (version() ? get().resume() : undefined),
    /** @param {any} input @param {any} execution @param {(...args:any[])=>Promise<any>} send */
    async execute(input, execution, send) {
      if (
        execution.agent !== agent ||
        executionSession(ctx, execution) !== sessionId ||
        senders.has(execution)
      )
        fail();
      senders.set(execution, send);
      try {
        const manager = get();
        const result = await manager.execute(input, execution, sessionId);
        if (manager !== get()) fail('shared.binding_mismatch');
        return result;
      } finally {
        senders.delete(execution);
      }
    },
    async revoke() {
      const old = active;
      if (!old) return;
      old.revoking = true;
      try {
        await old.manager.revoke();
      } finally {
        old.manager.dispose();
        if (active === old) active = undefined;
      }
    },
    dispose() {
      active?.manager.dispose();
      active = undefined;
    },
  };
}

/** Called only after the browser carrier bound this user to sessionId.
 * @param {{remoteFor:(id:string)=>Promise<ReturnType<typeof createMemberRemote>>}} messaging
 * @param {string} sessionId @param {any} input */
export async function remoteTasks(messaging, sessionId, input) {
  if (!messaging?.remoteFor || input?.sessionId !== sessionId)
    fail('shared.binding_mismatch');
  const keys = Object.keys(input).sort().join(',');
  if (
    !(input.action === 'list' && keys === 'action,sessionId') &&
    !(
      input.action === 'cancel' &&
      keys === 'action,roundId,sessionId,taskId' &&
      typeof input.roundId === 'string' &&
      !!input.roundId &&
      typeof input.taskId === 'string' &&
      !!input.taskId
    )
  )
    fail('common.validation_failed');
  const remote = await messaging.remoteFor(sessionId);
  const result = await remote.panel(input);
  if ((await messaging.remoteFor(sessionId)) !== remote)
    fail('shared.binding_mismatch');
  return result;
}
