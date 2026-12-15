/* global AbortSignal */
/** @typedef {{status:'completed'|'failed'|'cancelled', text?:string}} RemoteOutcome */
/** @typedef {{sessionId:string,requestId:string,signal?:AbortSignal}} WatchRequest */

/** @param {any} data @param {string} id */
function matches(data, id) {
  return data?.source?.kind === 'user' && data.source.rpcId === id;
}

/** @param {any} reply @returns {RemoteOutcome} */
function finalAnswer(reply) {
  const blocks = reply?.message?.content;
  if (
    !Array.isArray(blocks) ||
    reply.interrupted ||
    blocks.some((b) => b.type === 'tool-call')
  )
    return { status: 'failed' };
  const text = blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
  return text.trim() ? { status: 'completed', text } : { status: 'failed' };
}

/**
 * A queued prompt can fail during request preparation, before user/message.
 * Follow the durable inbox splice through its claim as well as its admission.
 * A second input in the same turn makes that reply unsafe to share.
 * @param {any[]} events @param {string} requestId
 * @returns {{result?:RemoteOutcome, running?:boolean}}
 */
function locate(events, requestId) {
  /** @type {Record<string, any[]>} */
  const queue = { 'next-turn': [], 'next-step': [] };
  let open, step, reply;
  let claimed = false,
    admitted = false,
    foreign = false;
  for (const { type, data } of events) {
    switch (type) {
      case 'turn/start':
        if (claimed || admitted) return { result: { status: 'failed' } };
        open = data.turn;
        foreign = false;
        step = reply = undefined;
        break;
      case 'agent/inbox/spliced': {
        const removed = queue[data.target].splice(
          data.start,
          data.removedCount ?? 0,
          ...data.inserted,
        );
        for (const message of removed) {
          if (matches(message, requestId)) {
            if (data.outcome === 'canceled')
              return { result: { status: 'cancelled' } };
            if (open === undefined) return { result: { status: 'failed' } };
            claimed = true;
          } else if (data.outcome !== 'canceled' && open !== undefined)
            foreign = true;
        }
        break;
      }
      case 'user/message':
        if (open === undefined || data.source?.kind === 'runtime-context')
          break;
        if (matches(data, requestId)) admitted = true;
        else foreign = true;
        break;
      case 'step/start':
        if (data.turn === open) {
          step = data.step;
          reply = undefined;
        }
        break;
      case 'assistant/message':
        if (admitted && data.turn === open && data.step === step) reply = data;
        break;
      case 'turn/end':
        if (claimed || admitted) {
          if (data.turn !== open || foreign)
            return { result: { status: 'failed' } };
          if (data.reason.kind === 'aborted')
            return { result: { status: 'cancelled' } };
          if (data.reason.kind === 'completed' && admitted)
            return { result: finalAnswer(reply) };
          return { result: { status: 'failed' } };
        }
        open = undefined;
    }
  }
  return { running: (claimed || admitted) && !foreign };
}

/** @param {any} ctx @param {AbortSignal} lifetime */
export function nativeTurns(ctx, lifetime) {
  /** @param {string} sessionId */
  function sessionFor(sessionId) {
    lifetime.throwIfAborted();
    if (
      !sessionId ||
      ctx.workspaceRegistry?.archivedSessionIds?.includes(sessionId)
    )
      throw new Error('network.local_registration_required');
    return ctx.sessions.get(sessionId);
  }

  /** @param {WatchRequest} request @param {any} session @param {AbortSignal} signal */
  async function inspect({ sessionId, requestId }, session, signal) {
    signal.throwIfAborted();
    const record = await ctx.sessionController.inspect(sessionId, signal);
    signal.throwIfAborted();
    if (
      !requestId ||
      record.meta?.id !== sessionId ||
      sessionFor(sessionId) !== session
    )
      throw new Error('network.outcome_unknown');
    const inherited = record.inheritedEventCount ?? 0;
    return locate(
      inherited ? record.events.slice(inherited) : record.events,
      requestId,
    );
  }

  /** Observe before inspecting. Re-read only on a possible terminal edge.
   * @param {WatchRequest} request @returns {Promise<RemoteOutcome>} */
  async function watch(request) {
    const { sessionId } = request;
    const session = sessionFor(sessionId);
    const signal = request.signal
      ? AbortSignal.any([lifetime, request.signal])
      : lifetime;
    signal.throwIfAborted();
    if (!session) {
      const { result } = await inspect(request, session, signal);
      if (result) return result;
      throw new Error('network.outcome_unknown');
    }
    /** @type {Array<()=>void>} */
    const cleanups = [];
    try {
      return await new Promise((resolve, reject) => {
        let dirty = false,
          reading = false;
        const closed = () => reject(new Error('network.outcome_unknown'));
        const abort = () => reject(signal.reason);
        const check = async () => {
          dirty = true;
          if (reading) return;
          reading = true;
          try {
            while (dirty) {
              dirty = false;
              const { result } = await inspect(request, session, signal);
              if (result) return resolve(result);
            }
          } catch (error) {
            reject(error);
          } finally {
            reading = false;
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        cleanups.push(() => signal.removeEventListener('abort', abort));
        cleanups.push(
          ctx.on('session/disposed', (/** @type {any} */ current) => {
            if (current === session) closed();
          }),
        );
        cleanups.push(
          ctx.on(
            'session/event',
            (/** @type {any} */ current, /** @type {any} */ event) => {
              if (
                current === session &&
                (event.type === 'turn/end' ||
                  (event.type === 'agent/inbox/spliced' &&
                    event.data.outcome === 'canceled'))
              )
                void check();
            },
          ),
        );
        void check();
      });
    } finally {
      for (const cleanup of cleanups) cleanup();
    }
  }

  /** Never cancel the driver for an unclaimed or stale request. The caller
   * still awaits watch() for the actual terminal state.
   * @param {WatchRequest} request @returns {Promise<boolean>} */
  async function interrupt(request) {
    const { sessionId, requestId } = request;
    const session = sessionFor(sessionId);
    const agent = ctx.agents.get(sessionId);
    if (!session || !agent || agent.session !== session || !requestId)
      return false;
    const pending = agent.inbox.nextTurn.find((/** @type {any} */ m) =>
      matches(m, requestId),
    );
    if (pending) return agent.inbox.remove(pending.id);
    const seq = session.seq;
    const { running } = await inspect(request, session, lifetime);
    if (
      !running ||
      !Number.isSafeInteger(seq) ||
      session.seq !== seq ||
      sessionFor(sessionId) !== session ||
      ctx.agents.get(sessionId) !== agent ||
      agent.session !== session ||
      agent.status !== 'running'
    )
      return false;
    agent.cancel({ kind: 'parent' }, { keepInbox: true });
    return true;
  }
  return { watch, interrupt };
}
