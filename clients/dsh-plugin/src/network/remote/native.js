import { randomUUID } from 'node:crypto';
import { nativeControls } from './native-controls.js';
import { nativeTurns } from './native-turns.js';

/** @typedef {import('./native-turns.js').RemoteOutcome} RemoteOutcome */
/** @typedef {{parentId:string, taskId:string, roundId:string, run:()=>Promise<(RemoteOutcome|{status:'unknown'}) & {delivery?:()=>string}>, onInterrupt?:()=>unknown, announce?:boolean}} Activation */
/** @typedef {{childId:string,result:Promise<unknown>,dispose:()=>Promise<void>}} Receipt */
/** @typedef {{stopReason:'completed'|'aborted'|'error',output:Array<{type:'text',text:string}>}} Settlement */

/** @param {string} id */
const isHandle = (id) =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

/**
 * The external provider is private to this bridge's lifetime. A provider call
 * alone grants no dispatch authority. Only start() can release one operation
 * after DSH has admitted it, and only an opaque local reference starts a DSH activation.
 * @param {any} ctx
 */
export function createRemoteNative(ctx) {
  const lifetime = new AbortController();
  const name = 'auriga-remote-' + randomUUID();
  /** @type {Set<()=>void>} */
  const active = new Set();
  /** @type {WeakMap<object,{parent:any,bind:(signal:AbortSignal)=>unknown}>} */
  const pending = new WeakMap();
  /** @type {(()=>void)|undefined} */
  let unregister;
  function ensureProvider() {
    if (unregister) return;
    unregister = ctx.subagents.registerProvider({
      name,
      capabilities: {
        agentOptions: false,
        agentPreset: false,
        outputSchema: false,
        depthLimit: false,
      },
      inheritsParentContext: false,
      async start(/** @type {any} */ { parent, prompt, signal }) {
        const entry = pending.get(prompt);
        if (!entry || parent !== entry.parent)
          throw new Error('network.unauthorized');
        pending.delete(prompt);
        return entry.bind(signal);
      },
    });
  }

  /** @param {Activation} activation @returns {Promise<Receipt>} */
  async function start({
    parentId,
    taskId,
    roundId,
    run,
    onInterrupt,
    announce = true,
  }) {
    lifetime.signal.throwIfAborted();
    if (!isHandle(taskId) || !isHandle(roundId))
      throw new Error('network.protocol_error');
    const parent = ctx.agents.get(parentId);
    const current = () =>
      parent &&
      parent.id === parentId &&
      ctx.agents.get(parentId) === parent &&
      ctx.sessions.get(parentId) === parent.session &&
      !ctx.workspaceRegistry?.archivedSessionIds?.includes(parentId);
    if (
      !current() ||
      !ctx.subagents?.registerProvider ||
      !ctx.subagents?.startActivation
    )
      throw new Error('network.local_registration_required');
    ensureProvider();
    const label = 'Auriga 远程任务 ' + taskId;
    const ref =
      label +
      '，轮次 ' +
      roundId +
      '。请用 auriga_send_message 查询该轮状态及结果。';
    const prompt = [{ type: 'text', text: ref }];
    let admitted = false,
      closed = false;
    /** @type {((status: Settlement['stopReason'], message?:string)=>void)|undefined} */
    let finish;
    pending.set(prompt, {
      parent,
      bind(signal) {
        signal.throwIfAborted();
        lifetime.signal.throwIfAborted();
        const interrupt = () => {
          if (closed) return;
          if (admitted && !lifetime.signal.aborted) {
            void Promise.resolve()
              .then(() => onInterrupt?.())
              .catch(() => {});
          }
          finish?.('aborted');
        };
        /** @type {Promise<Settlement>} */
        const result = new Promise((resolve) => {
          finish = (stopReason, message) => {
            if (closed) return;
            closed = true;
            signal.removeEventListener('abort', interrupt);
            active.delete(interrupt);
            const text =
              message ??
              (stopReason === 'aborted'
                ? '已中断本地等待，远端是否停止以查询结果为准。' + ref
                : ref);
            resolve({ stopReason, output: [{ type: 'text', text }] });
          };
        });
        active.add(interrupt);
        signal.addEventListener('abort', interrupt, { once: true });
        return {
          id: randomUUID(),
          result,
          async dispose() {
            interrupt();
          },
        };
      },
    });
    try {
      /** @type {Receipt} */
      const receipt = await ctx.subagents.startActivation({
        provider: name,
        label,
        parent,
        prompt,
        delivery: announce ? 'parent' : 'caller',
        signal: lifetime.signal,
      });
      if (!finish || closed || lifetime.signal.aborted || !current()) {
        await receipt.dispose();
        throw new Error('network.unauthorized');
      }
      admitted = true;
      void Promise.resolve()
        .then(async () => {
          if (closed || !current()) return finish?.('aborted');
          const result = await run();
          if (closed || !current() || lifetime.signal.aborted)
            return finish?.('aborted');
          finish?.(
            result.status === 'completed'
              ? 'completed'
              : result.status === 'cancelled' || result.status === 'unknown'
                ? 'aborted'
                : 'error',
            announce ? result.delivery?.() : undefined,
          );
        })
        .catch(() => finish?.('error'));
      return receipt;
    } catch (error) {
      finish?.('error');
      throw error;
    } finally {
      pending.delete(prompt);
    }
  }

  return {
    start,
    ...nativeTurns(ctx, lifetime.signal),
    ...nativeControls(ctx, lifetime.signal, isHandle),
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      for (const stop of active) stop();
      unregister?.();
    },
  };
}
