/* global AbortSignal */
import { bridgeMessage } from './native-controls.js';
/** @typedef {{status:'completed'|'failed'|'cancelled', text?:string,errorCode?:string}} RemoteOutcome */
/** @typedef {{sessionId:string,requestId:string,signal?:AbortSignal,onProgress?:(text:string)=>void}} WatchRequest */

/** @param {any} data @param {string} id */
function matches(data, id) {
  return data?.source?.kind === 'user' && data.source.rpcId === id;
}

/**
 * DSH adds these messages during step preparation, after inbox admission.
 * Never exempt claimed inbox items based on this metadata.
 * @param {any} message
 */
function isHostContext(message) {
  const source = message?.source;
  if (source?.kind === 'runtime-context') return true;
  if (source?.kind !== 'skill-catalog' && source?.kind !== 'time-context')
    return false;
  const blocks = message.content;
  if (
    !Array.isArray(blocks) ||
    blocks.length !== 1 ||
    blocks[0]?.type !== 'text' ||
    typeof blocks[0].text !== 'string'
  )
    return false;
  const keys = Object.keys(source).sort().join(',');
  if (source.kind === 'skill-catalog') {
    return (
      source.form === 'catalog' &&
      (keys === 'entries,form,kind' ||
        (keys === 'entries,form,kind,update' && source.update === true) ||
        (keys === 'entries,form,incomplete,kind' &&
          source.incomplete === true) ||
        (keys === 'entries,form,incomplete,kind,update' &&
          source.incomplete === true &&
          source.update === true)) &&
      Array.isArray(source.entries) &&
      source.entries.every(
        (/** @type {any} */ entry) =>
          typeof entry?.name === 'string' &&
          entry.name.length > 0 &&
          typeof entry.description === 'string' &&
          Object.keys(entry).sort().join(',') === 'description,name',
      )
    );
  }
  const sections = source.sections;
  return (
    keys === 'form,kind,sections' &&
    source.form === 'snapshot' &&
    Array.isArray(sections) &&
    sections.length === 1 &&
    sections[0]?.name === 'time-context' &&
    typeof sections[0].text === 'string' &&
    '<system-reminder>\n' + sections[0].text + '\n</system-reminder>' ===
      blocks[0].text &&
    Object.keys(sections[0]).sort().join(',') === 'name,text'
  );
}

/** Never relay exception strings, model identifiers, tool names or HTTP bodies.
 * @param {any} reason @returns {RemoteOutcome} */
function failure(reason) {
  const code = reason.error?.code;
  let errorCode = 'execution_failed';
  if (
    reason.kind === 'max-tokens' ||
    [
      'QUOTA',
      'ACCOUNT_QUOTA',
      'CONTEXT_WINDOW_EXCEEDED',
      'RATE_LIMIT',
    ].includes(code)
  )
    errorCode = 'model_limit';
  else if (reason.kind === 'blocked' || code === 'CONTENT_FILTER')
    errorCode = 'model_blocked';
  else if (code === 'MODEL_ROUTE_NOT_FOUND')
    errorCode = 'model_route_not_found';
  else if (
    ['NO_ADAPTER', 'MODEL_NOT_FOUND', 'MODEL_UNAVAILABLE'].includes(code)
  )
    errorCode = 'model_unavailable';
  else if (code === 'EMPTY_RESPONSE') errorCode = 'empty_result';
  else if (
    [
      'AUTH',
      'SERVER',
      'TRANSPORT',
      'INVALID_RESPONSE',
      'INVALID_CREDENTIAL',
    ].includes(code) ||
    Number.isInteger(reason.error?.status)
  )
    errorCode = 'model_request_failed';
  return { status: 'failed', errorCode };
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
  return text.trim()
    ? { status: 'completed', text }
    : { status: 'failed', errorCode: 'empty_result' };
}

/**
 * A queued prompt can fail during request preparation, before user/message.
 * Follow the durable inbox splice through its claim as well as its admission.
 * Only a relay explicitly bound to this request and turn may join it.
 * @param {any[]} events @param {string} requestId
 * @returns {{result?:RemoteOutcome, running?:boolean,turn?:number,admitted?:boolean,progress?:string}}
 */
function locate(events, requestId) {
  /** @type {Record<string, any[]>} */
  const queue = { 'next-turn': [], 'next-step': [] };
  /** @type {number | undefined} */
  let open;
  let step, reply;
  let activity = '';
  const ownSteer = (/** @type {any} */ message) =>
    admitted &&
    message?.source?.kind === 'auriga-remote-steer' &&
    message.source.requestId === requestId &&
    message.source.turn === open;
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
          } else if (
            !ownSteer(message) &&
            data.outcome !== 'canceled' &&
            open !== undefined
          )
            foreign = true;
        }
        break;
      }
      case 'user/message':
        if (open === undefined || isHostContext(data)) break;
        if (matches(data, requestId)) admitted = true;
        else if (!ownSteer(data)) foreign = true;
        break;
      case 'step/start':
        if (data.turn === open) {
          step = data.step;
          activity = '';
          reply = undefined;
        }
        break;
      case 'assistant/message':
        if (admitted && data.turn === open && data.step === step) {
          reply = data;
          if (
            Array.isArray(data.message?.content) &&
            data.message.content.some(
              (/** @type {any} */ b) => b.type === 'tool-call',
            )
          )
            activity = '正在调用工具';
        }
        break;
      case 'turn/end':
        if (claimed || admitted) {
          if (data.turn !== open || foreign)
            return { result: { status: 'failed', errorCode: 'mixed_input' } };
          if (data.reason.kind === 'aborted')
            return { result: { status: 'cancelled' } };
          if (data.reason.kind === 'completed' && admitted)
            return { result: finalAnswer(reply) };
          return { result: failure(data.reason) };
        }
        open = undefined;
    }
  }
  const running = (claimed || admitted) && !foreign;
  const progress =
    running && admitted && Number.isSafeInteger(step) && step > 0
      ? '第 ' + step + ' 步 · ' + (activity || '正在处理')
      : undefined;
  return { running, admitted, turn: open, progress };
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
    const record = await ctx.sessionQuery.readSession(sessionId);
    signal.throwIfAborted();
    if (
      !requestId ||
      record.session?.id !== sessionId ||
      sessionFor(sessionId) !== session
    )
      throw new Error('network.outcome_unknown');
    const inherited = record.inheritedEventCount;
    if (
      !Array.isArray(record.events) ||
      !Number.isSafeInteger(inherited) ||
      inherited < 0 ||
      inherited > record.events.length
    )
      throw new Error('network.outcome_unknown');
    return locate(
      inherited ? record.events.slice(inherited) : record.events,
      requestId,
    );
  }

  /** Observe before inspecting. Refresh on terminal edges and, only with
   * a progress sink, on durable steps. Never read a streaming token.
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
        let lastProgress = '';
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
              const { result, progress } = await inspect(
                request,
                session,
                signal,
              );
              if (result) return resolve(result);
              if (
                progress &&
                lastProgress !== progress &&
                !dirty &&
                request.onProgress
              ) {
                lastProgress = progress;
                try {
                  void Promise.resolve(request.onProgress(progress)).catch(
                    () => {},
                  );
                } catch {
                  // An optional update must not stop terminal reconciliation.
                }
              }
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
                  (!!request.onProgress &&
                    [
                      'user/message',
                      'step/start',
                      'assistant/message',
                    ].includes(event.type)) ||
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

  /** Own the current turn, not merely a pending queue item. Keep validation
   * and the operation on one synchronous continuation after the inspection.
   * @param {WatchRequest} request
   * @param {(agent:any,turn:number)=>boolean} apply */
  async function during(request, apply) {
    const { sessionId, requestId } = request;
    const session = sessionFor(sessionId);
    const agent = ctx.agents.get(sessionId);
    if (
      !session ||
      !agent ||
      agent.session !== session ||
      !requestId ||
      agent.status !== 'running'
    )
      return false;
    const seq = session.seq;
    const { running, admitted, turn } = await inspect(
      request,
      session,
      lifetime,
    );
    if (
      !running ||
      !admitted ||
      typeof turn !== 'number' ||
      !Number.isSafeInteger(turn) ||
      !Number.isSafeInteger(seq) ||
      session.seq !== seq ||
      sessionFor(sessionId) !== session ||
      ctx.agents.get(sessionId) !== agent ||
      agent.status !== 'running'
    )
      return false;
    return apply(agent, turn);
  }
  /** @param {WatchRequest} request */
  async function isCurrent(request) {
    return during(request, () => true);
  }

  /** A waking steer may be redirected to a different turn on cancellation.
   * Instead inject a neutral marker and materialize the relay only in the
   * exact next-step claim. Never put remote text into a parked inbox.
   * @param {WatchRequest & {text:string,current?:()=>void}} request */
  async function steer(request) {
    const { sessionId, requestId, text, current } = request;
    if (typeof text !== 'string' || !text.trim() || text.length > 8192)
      return false;
    return during(request, (agent, turn) => {
      current?.();
      if (
        typeof agent.inject !== 'function' ||
        typeof agent.ctx?.on !== 'function'
      )
        return false;
      const source = {
        kind: 'auriga-remote-steer',
        form: 'relay',
        requestId,
        turn,
      };
      const marker = bridgeMessage(
        '[Auriga 远程补充指令占位，若显示此提示请忽略。]',
        source,
      );
      const session = agent.session;
      /** @type {Array<()=>void>} */
      const cleanup = [];
      const stop = () => {
        for (const off of cleanup.splice(0)) off();
      };
      const retire = () => {
        stop();
        // Session observers cannot append synchronously during publication.
        void Promise.resolve()
          .then(() => {
            if (
              agent.inbox.nextStep.some(
                (/** @type {any} */ item) => item.id === marker.id,
              )
            )
              agent.inbox.remove(marker.id);
          })
          .catch(() => {});
      };
      try {
        lifetime.addEventListener('abort', retire, { once: true });
        cleanup.push(() => lifetime.removeEventListener('abort', retire));
        cleanup.push(
          ctx.on('session/disposed', (/** @type {any} */ value) => {
            if (value === session) stop();
          }),
        );
        cleanup.push(
          ctx.on(
            'session/event',
            (/** @type {any} */ value, /** @type {any} */ event) => {
              if (value === session && event.type === 'turn/end') retire();
            },
          ),
        );
        cleanup.push(
          agent.ctx.on(
            'agent/pre-step',
            async (/** @type {any} */ input, /** @type {any} */ next) => {
              const decision = await next();
              if (
                input.agent !== agent ||
                !input.messages.some(
                  (/** @type {any} */ m) => m.id === marker.id,
                )
              )
                return decision;
              stop();
              if (decision.kind !== 'enter') return decision;
              let accept = false;
              try {
                current?.();
                accept =
                  input.turn === turn &&
                  !input.signal.aborted &&
                  sessionFor(sessionId) === session &&
                  ctx.agents.get(sessionId) === agent &&
                  agent.status === 'running' &&
                  input.messages.every(
                    (/** @type {any} */ m) =>
                      m.source?.kind === source.kind &&
                      m.source.requestId === requestId &&
                      m.source.turn === turn,
                  ) &&
                  decision.messages.every(
                    (/** @type {any} */ m) =>
                      isHostContext(m) ||
                      (m.source?.kind === source.kind &&
                        m.source.requestId === requestId &&
                        m.source.turn === turn),
                  );
              } catch {
                /* A revoked, disposed or replaced turn cannot claim text. */
              }
              const messages = decision.messages.flatMap(
                (/** @type {any} */ m) =>
                  m.id !== marker.id
                    ? [m]
                    : accept
                      ? [
                          Object.freeze({
                            ...marker,
                            content: bridgeMessage(
                              '[Auriga 远程委派补充，权限不变]\n' + text,
                              source,
                            ).content,
                          }),
                        ]
                      : [],
              );
              return { ...decision, messages };
            },
          ),
        );
        agent.inject(marker);
        return true;
      } catch (error) {
        retire();
        throw error;
      }
    });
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
  return { watch, interrupt, steer, isCurrent };
}
