import { randomUUID } from 'node:crypto';

// Each capability owns its own clock. A cursor conveys no content or authority.
// Waiters observe committed ledger writes only, and the caller rechecks its
// registration and receive grant after the wait.
export function createLiveTasks() {
  /** @typedef {{revision:string,waiters:Set<()=>void>}} State */
  /** @type {Map<object, Map<string,State>>} */
  const clocks = new Map();
  let disposed = false;
  let count = 0;
  /** @param {string} sessionId @param {object} manager */
  function clock(sessionId, manager) {
    if (disposed) throw new Error('network.unauthorized');
    let sessions = clocks.get(manager);
    if (!sessions) clocks.set(manager, (sessions = new Map()));
    let state = sessions.get(sessionId);
    if (!state) {
      if (sessions.size >= 512) {
        const idle = [...sessions].find(([, entry]) => !entry.waiters.size);
        if (!idle) throw new Error('network.overloaded');
        sessions.delete(idle[0]);
      }
      sessions.set(
        sessionId,
        (state = { revision: randomUUID(), waiters: new Set() }),
      );
    }
    return state;
  }
  return {
    /** @param {string} sessionId @param {object} manager */
    notifyRemote(sessionId, manager) {
      const state = clocks.get(manager)?.get(sessionId);
      if (!state) return;
      state.revision = randomUUID();
      for (const wake of [...state.waiters]) wake();
    },
    /** @param {string} sessionId @param {object} manager @param {any} input @param {AbortSignal} [signal] */
    async watch(sessionId, manager, input, signal) {
      if (
        !sessionId ||
        input?.sessionId !== sessionId ||
        input.action !== 'watch' ||
        Object.keys(input).some(
          (k) => !['action', 'sessionId', 'after'].includes(k),
        ) ||
        (input.after !== undefined &&
          (typeof input.after !== 'string' ||
            !/^[a-f0-9-]{36}$/.test(input.after)))
      )
        throw new Error('network.protocol_error');
      signal?.throwIfAborted();
      const state = clock(sessionId, manager);
      if (state.revision === input.after) {
        if (count >= 128 || state.waiters.size >= 8)
          throw new Error('network.overloaded');
        await new Promise((resolve) => {
          const wake = () => {
            if (!state.waiters.delete(wake)) return;
            count--;
            clearTimeout(timer);
            signal?.removeEventListener('abort', wake);
            resolve(undefined);
          };
          const timer = setTimeout(wake, 20000);
          timer.unref?.();
          state.waiters.add(wake);
          count++;
          signal?.addEventListener('abort', wake, { once: true });
        });
      }
      signal?.throwIfAborted();
      if (disposed) throw new Error('network.unauthorized');
      return { revision: state.revision };
    },
    dispose() {
      disposed = true;
      for (const sessions of clocks.values())
        for (const state of sessions.values())
          for (const wake of [...state.waiters]) wake();
      clocks.clear();
    },
  };
}
