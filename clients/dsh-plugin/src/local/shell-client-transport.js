/** A plugin only owns its IPC client, never the shell or its vault. Only
 * snapshot discovery opens a channel; business calls are never replayed.
 * @param {(manualRetry:boolean)=>Promise<any>} discover
 * @param {(descriptor:any)=>Promise<any>} open */
export function createShellClientTransport(discover, open) {
  let closed = false,
    generation = 0,
    manual = false;
  /** @type {any} */ let channel;
  /** @type {Promise<any>|undefined} */ let opening;
  const unavailable = () => new Error('shell IPC unavailable');
  const reset = () => {
    generation++;
    opening = undefined;
    const old = channel;
    channel = undefined;
    old?.close();
  };
  function connect() {
    if (closed) throw unavailable();
    if (channel) return channel;
    const gen = generation;
    if (!opening) {
      const retry = manual;
      manual = false;
      opening = (async () => {
        const descriptor = await discover(retry);
        if (!descriptor || closed || gen !== generation) throw unavailable();
        const next = await open(descriptor);
        if (closed || gen !== generation) {
          next.close();
          throw unavailable();
        }
        channel = next;
        return next;
      })().finally(() => {
        if (gen === generation) opening = undefined;
      });
    }
    return opening;
  }
  /** @param {string} method @param {any[]} args */
  async function invoke(method, args) {
    const snapshot = method === 'call' && args[0]?.action === 'snapshot';
    const ipc = snapshot ? await connect() : channel;
    if (!ipc || closed) throw unavailable();
    try {
      return await ipc[method](...args);
    } catch (error) {
      if (snapshot && ipc === channel) reset();
      throw error;
    }
  }
  return {
    reconnect: (manualRetry = false) => {
      manual = manualRetry === true;
      reset();
    },
    call: (/** @type {any} */ c) => invoke('call', [c]),
    subscribe: (/** @type {any} */ c, /** @type {any} */ fn) =>
      invoke('subscribe', [c, fn]),
    hostContext: (/** @type {any} */ c) => invoke('hostContext', [c]),
    enterprise: (/** @type {any} */ c) => invoke('enterprise', [c]),
    modelKey: (/** @type {any} */ c) => invoke('modelKey', [c]),
    streamCommand: (/** @type {any} */ c) => invoke('streamCommand', [c]),
    subscribeStream: (/** @type {any} */ c, /** @type {any} */ fn) =>
      invoke('subscribeStream', [c, fn]),
    close() {
      closed = true;
      reset();
    },
  };
}
