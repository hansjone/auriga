/* global structuredClone */
import { randomUUID, createHash } from 'node:crypto';
import {
  encodeRemote,
  failureText,
  failureCode,
  profileValue,
  validControl,
} from './protocol.js';
import {
  panelShape,
  title,
  remember,
  exact,
  controlId,
  appendProgress,
  onParentEvent,
  deliveryError,
  clearQuestion,
} from './controls.js';
import {
  artifactList,
  downloadArtifact,
  publishArtifact,
  reserveArtifact,
} from './artifacts.js';
import { deliveryText, invalidate, panelSummary } from './delivery.js';
import { workflowPlan, workflowReply } from '../tools/agent-workflow.js';
import { canonicalize } from '../trust/jcs.js';
import { parseAddressText } from '../host/address.js';
import { snapshotInput } from '../tools/json-input.js';

const id = { type: 'string' };
const message = {
  target: id,
  taskId: id,
  body: {
    type: 'object',
    properties: { subtype: { type: 'string', enum: ['text'] }, text: id },
    required: ['subtype', 'text'],
    additionalProperties: false,
  },
};
export const remoteParameters = {
  type: 'object',
  properties: {
    ...message,
    thread: id,
    newConversation: { type: 'boolean' },
    roundId: id,
    action: {
      type: 'string',
      enum: [
        'delegate',
        'list',
        'get',
        'cancel',
        'steer',
        'answer',
        'progress',
        'ask',
        'attach',
        'download',
      ],
    },
    text: id,
    name: id,
    data: id,
    artifactId: id,
    questionId: id,
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        properties: message,
        required: ['body'],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

/** @typedef {{sessionId:string,taskId:string,roundId:string,side:'parent'|'worker',target:string,thread?:string,status:string,created:number,updated:number,text?:string,requestId?:string,receiving?:string,call?:string,hash?:string,planId?:string,stepKey?:string,batch?:string,reported?:boolean,dispatched?:boolean,started?:boolean, title?:string, requestText?:string, replies?:{id:string,question?:string,text:string,operation?:string}[], progress?:string[], question?:string, questionId?:string, questionNotified?:boolean, errorCode?:string, controls?:string[], wake?:boolean,reservedArtifacts?:{id:string,size:number}[],profile?:{capabilities:string,activeTasks:number,observedAt:number}}} Row */
/** @typedef {{sessionId:string,requestId:string,from:string,thread?:string,event:import('./protocol.js').RemoteEvent,receiving?:string}} Delivery */
/** @param {Row} row */
const done = (row) => ['completed', 'cancelled', 'failed'].includes(row.status);
/** @param {string} code @returns {never} */
function fail(code) {
  throw new Error('network.' + code);
}
/** @param {Row} r */
function summary(r) {
  const artifacts = artifactList(r);
  return {
    taskId: r.taskId,
    roundId: r.roundId,
    target: r.target,
    status: r.status,
    created: r.created,
    updated: r.updated,
    ...(r.title ? { title: r.title } : {}),
    ...(r.progress?.length ? { progress: r.progress } : {}),
    ...(r.questionId ? { question: r.question, questionId: r.questionId } : {}),
    ...(r.errorCode ? { errorCode: r.errorCode } : {}),
    ...(artifacts.length ? { artifacts } : {}),
    ...(r.batch ? { batch: r.batch } : {}),
    ...(r.planId ? { planId: r.planId, stepKey: r.stepKey } : {}),
  };
}

/** One controller per authorized mailbox. All state changes are serialized;
 * never hold this lock across a network call, a model turn or an interrupt.
 * @param {{read:()=>Promise<Row[]>,write:(rows:Row[])=>Promise<void>,send:(options:{sessionId:string,target:string,thread?:string,body:ReturnType<typeof encodeRemote>,callId:string,execution?:any,continuation?:boolean,pin?:(target:string,thread?:string)=>Promise<void>})=>Promise<{target:string,thread?:string}>,current:()=>void,enabled:(sessionId:string,receiving?:string)=>Promise<boolean>,native:any,standalone?:boolean,ctx?:any,version?:()=>string|undefined,invoked?:(id:string)=>boolean,realm?:string,timeoutMs?:number,onChange?:(sessionId:string)=>void,profile?:()=>Promise<string>}} options */
export function createRemoteManager({
  read,
  write,
  send,
  current,
  enabled,
  native,
  standalone = false,
  version,
  invoked,
  realm,
  timeoutMs = 1800000,
  profile,
  onChange,
}) {
  const stop = new AbortController();
  const check = () => {
    stop.signal.throwIfAborted();
    current();
  };
  let tail = Promise.resolve();
  /** @template T @param {(rows:Row[])=>T} fn @param {boolean} [save] */
  function change(fn, save = true) {
    const next = tail.then(async () => {
      check();
      const previous = await read();
      const rows = structuredClone(previous);
      check();
      const result = fn(rows);
      if (save) await write(rows);
      check();
      if (save && onChange) invalidate(previous, rows, onChange);
      return result;
    });
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  /** @param {Row} row @param {Partial<Row>} patch */
  function update(row, patch) {
    Object.assign(row, patch, { updated: Date.now() });
    return row;
  }
  /** @param {Row} row @param {Row[]} rows */
  function find(row, rows) {
    return (
      rows.find(
        (v) =>
          v.side === row.side &&
          v.sessionId === row.sessionId &&
          v.roundId === row.roundId &&
          v.taskId === row.taskId,
      ) ?? fail('conflict')
    );
  }
  /** @type {Map<string,(value:Row)=>void>} */
  const waiters = new Map();
  /** @type {Set<string>} */
  const attached = new Set();
  /** @type {Set<string>} */ const interrupted = new Set();
  /** @type {Set<string>} */ const notices = new Set();
  /** @type {Map<string,(value?:string)=>void>} */ const questions = new Map();
  /** @param {Row} row */
  function guard(row) {
    check();
    if (version && (!row.receiving || version() !== row.receiving))
      fail('unauthorized');
  }
  /** @param {Row} row */
  async function authorize(row) {
    if (!(await enabled(row.sessionId, row.receiving))) fail('unauthorized');
    guard(row);
  }
  /** @param {Row} row @param {Row[]} rows */
  function groupOf(row, rows) {
    return rows.filter(
      (v) =>
        v.side === 'parent' &&
        v.sessionId === row.sessionId &&
        v.receiving === row.receiving &&
        (v.batch ?? v.roundId) === (row.batch ?? row.roundId),
    );
  }
  /** Hosted sessions have no native activation. After a desktop wait times
   * out, this same path delivers the eventual terminal result. The durable
   * wake marker is cleared after acceptance, once per batch, never per row.
   * @param {Row} row @param {boolean} [ask] */
  async function notify(row, ask = false) {
    if (!native.notify || row.side !== 'parent') return;
    const batch = row.batch ?? row.roundId;
    const key = ask ? row.roundId + ':' + row.questionId : batch;
    if (!ask && attached.has(batch)) return;
    const members = await change((rows) => {
      const items = ask ? [find(row, rows)] : groupOf(row, rows);
      if (notices.has(key) || (!ask && !items.every(done))) return;
      notices.add(key);
      return items;
    }, false);
    if (!members) return;
    try {
      const first = members[0];
      if (!first) return;
      if (ask) {
        if (
          !first.questionId ||
          first.questionId !== row.questionId ||
          first.questionNotified
        )
          return;
      } else if (
        !members.every(done) ||
        !members.some((r) => r.wake) ||
        attached.has(batch)
      )
        return;
      await authorize(first);
      if (
        ask &&
        !(await change(
          (rows) => find(first, rows).questionId === first.questionId,
          false,
        ))
      )
        return;
      guard(first);
      const accepted = await native.notify({
        delivery: () => {
          guard(first);
          return deliveryText(members, ask);
        },
        parentId: first.sessionId,
        queue: standalone,
        taskId: first.taskId,
        roundId: first.roundId,
        current: () => guard(first),
        kind: ask
          ? 'question'
          : members.every((r) => r.status === 'completed')
            ? 'completed'
            : 'settled',
      });
      if (!accepted) return;
      await change((rows) => {
        if (ask) {
          const saved = find(first, rows);
          if (saved.questionId === first.questionId)
            saved.questionNotified = true;
        } else for (const member of members) delete find(member, rows).wake;
      });
    } finally {
      notices.delete(key);
    }
  }
  /** @param {Row[]} sent */
  async function conclude(sent) {
    const first = sent[0];
    const batch = first.batch ?? first.roundId;
    try {
      await Promise.all(
        sent.map((r) => (done(r) || r.status === 'unknown' ? r : wait(r))),
      );
      await authorize(first);
      // Recheck the entire group atomically. Some rows can settle while
      // waiting for another member past its original deadline.
      return await change((rows) => {
        const members = groupOf(first, rows);
        if (!members.every(done) || interrupted.has(batch))
          return { status: 'unknown' };
        guard(first);
        for (const member of members) delete member.wake;
        return {
          delivery: () => {
            guard(first);
            return deliveryText(members, false);
          },
          status: members.every((r) => r.status === 'completed')
            ? 'completed'
            : members.every((r) => r.status === 'cancelled')
              ? 'cancelled'
              : 'failed',
        };
      });
    } finally {
      attached.delete(batch);
      interrupted.delete(batch);
      void notify(first).catch(() => {});
    }
  }
  /** @param {Row[]} members */
  async function interruptGroup(members) {
    const first = members[0];
    interrupted.add(first.batch ?? first.roundId);
    await Promise.allSettled(members.map((r) => cancel(r)));
    void notify(first).catch(() => {});
  }
  /** @type {Set<string>} */ const watches = new Set();
  /** @type {Set<string>} */ const returning = new Set();
  /** @param {Row} row */
  function settle(row) {
    waiters.get(row.roundId)?.(row);
  }
  /** @param {Row} row */
  async function wait(row) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          void change((rows) => {
            const r = find(row, rows);
            return done(r)
              ? r
              : update(r, {
                  status: 'unknown',
                  errorCode: 'network.outcome_unknown',
                });
          }).then(finish, () => finish({ ...row, status: 'unknown' }));
        },
        Math.max(1, row.created + timeoutMs - Date.now()),
      );
      timer.unref?.();
      /** @param {Row} value */
      function finish(value) {
        clearTimeout(timer);
        waiters.delete(row.roundId);
        stop.signal.removeEventListener('abort', abort);
        resolve(value);
      }
      const abort = () => finish({ ...row, status: 'unknown' });
      stop.signal.addEventListener('abort', abort, { once: true });
      waiters.set(row.roundId, finish);
      change((rows) => find(row, rows), false).then(
        (r) => {
          if (done(r)) finish(r);
        },
        (err) => {
          reject(err);
          abort();
        },
      );
    });
  }
  // The mailbox allocates sequence numbers per thread. A first contact has
  // no such key until pin(), so acquire its turn before exposing the binding.
  // Release in finally, independently of the receipt; never replay a send.
  /** @type {Map<string,Promise<void>>} */
  const outbound = new Map();
  // Only this live queue proves a request has not reached its mailbox.
  // A persisted 'sending' row alone is ambiguous after a restart.
  /** @type {Set<string>} */
  const queuedRequests = new Set();
  // A request that left the queue can still fail before pin() or outbox
  // handoff. Its settlement includes the ledger write, not just send().
  /** @type {Map<string,Promise<Row>>} */
  const dispatches = new Map();
  /** @param {Row} row @param {string} kind @param {Parameters<typeof send>[0]} frame
   * @param {string} [eventId] */
  async function transmit(row, kind, frame, eventId) {
    /** @type {string|undefined} */
    let held;
    /** @type {()=>void} */
    let release = () => {};
    const turn = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    /** @param {string} thread */
    async function acquire(thread) {
      held = thread;
      const previous = outbound.get(thread);
      outbound.set(thread, turn);
      if (!previous) return;
      await previous;
      await authorize(row);
      frame.execution?.signal?.throwIfAborted();
      if (eventId) {
        const active = await change((rows) => find(row, rows), false);
        if (
          done(active) ||
          active.status === 'stopping' ||
          (kind === 'answer' && active.questionId !== eventId)
        )
          throw Object.assign(new Error('network.conflict'), {
            beforeOutbox: true,
          });
      }
    }
    try {
      if (row.thread) await acquire(row.thread);
      if (kind === 'request') {
        // Dequeue and check cancellation in one ledger turn. During send
        // preparation cancel() must wait for the actual handoff outcome.
        const active = await change((rows) => {
          queuedRequests.delete(row.roundId);
          return find(row, rows);
        }, false);
        if (done(active) || active.status === 'stopping')
          throw Object.assign(new Error('network.conflict'), {
            beforeOutbox: true,
          });
      }
      const pin = frame.pin;
      if (pin)
        frame.pin = async (target, thread) => {
          if (thread && !held) await acquire(thread);
          guard(row);
          await pin(target, thread);
        };
      guard(row);
      return await send(frame);
    } finally {
      if (kind === 'request') queuedRequests.delete(row.roundId);
      if (held && outbound.get(held) === turn) outbound.delete(held);
      release();
    }
  }
  /** @param {Row} row @param {string} kind @param {any} [execution] */
  async function post(row, kind, execution) {
    check();
    const event = {
      kind,
      taskId: row.taskId,
      roundId: row.roundId,
      ...(kind === 'completed' || kind === 'failed' ? { text: row.text } : {}),
    };
    return transmit(row, kind, {
      sessionId: row.sessionId,
      target: row.target,
      thread: row.thread,
      callId: 'remote:' + row.roundId + ':' + kind,
      body: encodeRemote(event),
      execution,
    });
  }
  /** Controls never enter a new model turn. Only the original worker and
   * its parent may exchange them, within the original authorization.
   * @param {Row} row @param {string} kind @param {string} eventId @param {string} text @param {any} [execution] */
  async function control(row, kind, eventId, text, execution) {
    execution?.signal?.throwIfAborted();
    const active = await change((rows) => find(row, rows), false);
    if (done(active) || active.status === 'stopping') fail('conflict');
    if (kind === 'answer' && active.questionId !== eventId) fail('conflict');
    await authorize(active);
    return transmit(
      row,
      kind,
      {
        sessionId: row.sessionId,
        target: row.target,
        thread: row.thread,
        execution,
        callId: 'remote:' + row.roundId + ':' + kind + ':' + eventId,
        body: encodeRemote({
          taskId: row.taskId,
          roundId: row.roundId,
          kind,
          eventId,
          text,
        }),
      },
      eventId,
    );
  }
  /** @param {Row} row @param {any} input @param {any} [execution] */
  async function direct(row, input, execution) {
    if (row.side !== 'parent' || input.roundId !== row.roundId)
      fail('unauthorized');
    await authorize(row);
    if (input.action === 'download')
      return downloadArtifact(row, input.artifactId);
    const answering = input.action === 'answer';
    if (!validControl(input.text)) fail('protocol_error');
    if (
      answering
        ? !row.questionId || row.questionId !== input.questionId
        : row.status !== 'running'
    )
      fail('conflict');
    const operation = execution?.callId
      ? controlId(row, 'reply', execution)
      : undefined;
    const eventId = answering
      ? input.questionId
      : controlId(row, input.action, execution);
    await control(row, input.action, eventId, input.text, execution);
    // Keep panel history out of the tool summary and native notification.
    await change((rows) => {
      const r = find(row, rows);
      const replies = (r.replies ??= []);
      if (!replies.some((entry) => entry.id === eventId)) {
        replies.push({
          id: eventId,
          ...(operation ? { operation } : {}),
          ...(answering ? { question: row.question } : {}),
          text: input.text,
        });
        if (replies.length > 256) replies.shift();
      }
      if (answering && r.questionId === input.questionId) clearQuestion(r);
    });
    return { status: 'submitted', taskId: row.taskId, roundId: row.roundId };
  }
  /** @param {Row} row @param {string} text @param {any} [execution] */
  async function progress(row, text, execution) {
    if (!validControl(text)) fail('protocol_error');
    const eventId = controlId(row, 'progress', execution);
    const publish = await change((rows) => {
      const current = find(row, rows);
      if (current.status !== 'running' || !remember(current, eventId))
        return false;
      if (!execution && current.progress?.at(-1) === text) return false;
      appendProgress(current, text);
      return true;
    });
    if (publish) await control(row, 'progress', eventId, text, execution);
    return { status: 'submitted' };
  }
  /** @param {Row} row @param {string} text @param {any} execution */
  async function ask(row, text, execution) {
    const eventId = controlId(row, 'question', execution);
    await change((rows) => {
      const current = find(row, rows);
      if (
        current.status !== 'running' ||
        current.questionId ||
        !remember(current, eventId)
      )
        fail('conflict');
      update(current, { questionId: eventId, question: text });
    });
    /** @type {Promise<string|undefined>} */
    const response = new Promise((resolve) => questions.set(eventId, resolve));
    const abort = () => questions.get(eventId)?.();
    const timer = setTimeout(abort, timeoutMs);
    timer.unref?.();
    stop.signal.addEventListener('abort', abort, { once: true });
    execution.signal?.addEventListener('abort', abort, { once: true });
    try {
      await control(row, 'question', eventId, text, execution);
      const answer = await response;
      execution.signal?.throwIfAborted();
      await authorize(row);
      if (!answer) return { status: 'unanswered' };
      return { status: 'answered', text: answer };
    } finally {
      clearTimeout(timer);
      questions.delete(eventId);
      stop.signal.removeEventListener('abort', abort);
      execution.signal?.removeEventListener('abort', abort);
      if (!stop.signal.aborted)
        await change((rows) => {
          const r = find(row, rows);
          if (r.questionId === eventId) clearQuestion(r);
        });
    }
  }
  /** @param {Row[]} workers @param {any} input @param {any} execution */
  async function share(workers, input, execution) {
    // A queued follow-up also has a running transport row. Only the native
    // session can identify which request owns the current model input.
    let matched;
    for (const candidate of workers) {
      guard(candidate);
      if (
        candidate.status !== 'running' ||
        !candidate.started ||
        !candidate.requestId
      )
        continue;
      if (
        await native.isCurrent?.({
          sessionId: candidate.sessionId,
          requestId: candidate.requestId,
        })
      ) {
        if (matched) fail('unauthorized');
        matched = candidate;
      }
    }
    const row = matched;
    if (!row) fail('unauthorized');
    await authorize(row);
    if (input.action === 'attach') {
      if (
        !exact(input, 'action,data,name') &&
        !exact(input, 'action,name,text')
      )
        fail('protocol_error');
      return publishArtifact(
        input,
        async (/** @type {string} */ eventId, /** @type {string} */ text) => {
          await control(row, 'artifact', eventId, text, execution);
        },
        (file) =>
          change((rows) => {
            const current = find(row, rows);
            guard(current);
            if (current.status !== 'running') fail('conflict');
            reserveArtifact(current, file);
          }),
      );
    }
    if (!exact(input, 'action,text') || !validControl(input.text))
      fail('protocol_error');
    return input.action === 'ask'
      ? ask(row, input.text, execution)
      : progress(row, input.text, execution);
  }
  /** @param {Row} row */
  function endQuestion(row) {
    if (row.side === 'worker' && row.questionId)
      questions.get(row.questionId)?.();
    clearQuestion(row);
  }
  /** Only a known failure before outbox handoff can be retried live. Keep
   * the stable operation id and let the durable layer own uncertain sends.
   * @param {Row} row @param {number} [attempt] */
  async function report(row, attempt = 0) {
    if (returning.has(row.requestId ?? '') || row.reported || !done(row))
      return;
    returning.add(row.requestId ?? '');
    try {
      if (!(await enabled(row.sessionId, row.receiving))) return;
      if (attempt && (await change((rows) => find(row, rows).reported, false)))
        return;
      try {
        await post(row, row.status);
      } catch (error) {
        if (
          /** @type {any} */ (error)?.beforeOutbox &&
          !stop.signal.aborted &&
          attempt < 5
        ) {
          const timer = setTimeout(
            () => {
              stop.signal.removeEventListener('abort', clear);
              void report(row, attempt + 1).catch(() => {});
            },
            2000 * 2 ** attempt,
          );
          timer.unref?.();
          const clear = () => clearTimeout(timer);
          stop.signal.addEventListener('abort', clear, { once: true });
        }
        return;
      }
      await change((rows) => update(find(row, rows), { reported: true }));
    } finally {
      returning.delete(row.requestId ?? '');
    }
  }
  /** @param {Row} row */
  function claimed(row) {
    return row.started === true || !!invoked?.(row.requestId ?? '');
  }
  /** @param {Row} row */
  async function sendProfile(row) {
    if (!profile) return;
    await authorize(row);
    const capabilities = await profile();
    const activeTasks = await change(
      (rows) =>
        rows.filter(
          (v) =>
            v.side === 'worker' &&
            v.status === 'running' &&
            v.receiving === row.receiving,
        ).length,
      false,
    );
    await control(
      row,
      'profile',
      randomUUID(),
      JSON.stringify({ capabilities, activeTasks }),
    );
  }
  /** @param {Row} row */
  async function watch(row) {
    if (!row.requestId || watches.has(row.requestId)) return;
    watches.add(row.requestId);
    try {
      const stale = () => version && row.receiving !== version();
      const allowed = !stale() && (await enabled(row.sessionId, row.receiving));
      check();
      const localOnly = stale();
      if (!allowed && !localOnly) return;
      // A revoked worker can outlive its connection. Only inspect its own
      // native outcome, never interrupt again or return data on a new grant.
      if (!localOnly && row.status === 'stopping')
        await native.interrupt({
          sessionId: row.sessionId,
          requestId: row.requestId,
        });
      else if (!localOnly && !row.dispatched)
        void post(row, 'running')
          .then(() =>
            change((rows) => update(find(row, rows), { dispatched: true })),
          )
          .then(() => sendProfile(row))
          .catch(() => {});
      const result = await native.watch({
        sessionId: row.sessionId,
        requestId: row.requestId,
        signal: stop.signal,
        ...(!localOnly
          ? {
              onProgress: (/** @type {string} */ text) => {
                void progress(row, text).catch(() => {});
              },
            }
          : {}),
      });
      check();
      const terminal = ['completed', 'failed', 'cancelled'].includes(
        result?.status,
      );
      if (localOnly || stale()) {
        if (terminal)
          await change((rows) => {
            const r = find(row, rows);
            if (!done(r)) update(r, { status: result.status, reported: true });
          });
        return;
      }
      let status = terminal ? result.status : 'failed';
      let text =
        status === 'completed' ? result.text : failureText(result?.errorCode);
      if (status === 'completed') {
        try {
          encodeRemote({
            taskId: row.taskId,
            roundId: row.roundId,
            kind: status,
            text,
          });
        } catch {
          status = 'failed';
          text = failureText(
            text?.trim?.() ? 'result_too_large' : 'empty_result',
          );
        }
      }
      const final = await change((rows) => {
        const r = find(row, rows);
        endQuestion(r);
        return done(r)
          ? r
          : update(r, {
              status,
              ...(status === 'failed' ? { errorCode: failureCode(text) } : {}),
              ...(status === 'cancelled' ? {} : { text }),
            });
      });
      await report(final);
    } finally {
      watches.delete(row.requestId);
    }
  }
  /** @param {Delivery} input */
  async function accept({
    sessionId,
    requestId,
    from,
    thread,
    event: e,
    receiving,
  }) {
    const worker = ['request', 'cancel', 'steer', 'answer'].includes(e.kind);
    let steer = false;
    /** @type {string|undefined} */
    let answerId;
    if (e.kind === 'request' && !(await enabled(sessionId, receiving)))
      fail('unauthorized');
    const row = await change((rows) => {
      const side = worker ? 'worker' : 'parent';
      const task = rows.filter(
        (r) =>
          r.sessionId === sessionId && r.taskId === e.taskId && r.side === side,
      );
      if (task.some((r) => r.target !== from)) fail('unauthorized');
      const r = task.find((v) => v.roundId === e.roundId);
      if (e.kind === 'request') {
        // Session addresses never allow another task to inherit this context.
        if (
          rows.some(
            (v) =>
              v.side === 'worker' &&
              v.sessionId === sessionId &&
              v.taskId !== e.taskId,
          )
        )
          fail('conflict');
        if (r) {
          if (r.requestId !== requestId || r.receiving !== receiving)
            fail('conflict');
          return r;
        }
        if (
          rows.some((v) => v.roundId === e.roundId) ||
          task.some((v) => v.receiving !== receiving)
        )
          fail('conflict');
        /** @type {Row} */
        const entry = {
          sessionId,
          taskId: e.taskId,
          roundId: e.roundId,
          side,
          target: from,
          requestId,
          title: title(e.text ?? ''),
          status: 'accepted',
          created: Date.now(),
          updated: Date.now(),
          ...(thread ? { thread } : {}),
          ...(receiving ? { receiving } : {}),
        };
        rows.push(entry);
        return entry;
      }
      if (
        !r ||
        (version &&
          (!receiving || r.receiving !== receiving || version() !== receiving))
      )
        return fail('unauthorized');
      if (e.kind === 'profile') {
        if (!r.profile && (!done(r) || r.dispatched))
          r.profile = { ...profileValue(e.text ?? ''), observedAt: Date.now() };
        return r;
      }
      if (done(r)) {
        // Chunks from an already-published artifact can arrive after the final
        // result. Reassemble on the original grant; do not reopen or re-notify.
        if (!worker && e.kind === 'artifact' && r.dispatched)
          onParentEvent(r, e);
        return r;
      }
      if (worker) {
        if (e.kind === 'cancel') {
          endQuestion(r);
          return update(r, { status: 'stopping' });
        }
        if (r.status !== 'running' || !r.requestId || !e.eventId) return r;
        if (e.kind === 'answer') {
          if (r.questionId === e.eventId) {
            answerId = r.questionId;
            clearQuestion(r);
          }
        } else if (remember(r, e.eventId)) steer = true;
        return r;
      }
      onParentEvent(r, e);
      return update(r, {});
    });
    if (!worker) {
      if (e.kind === 'profile') return;
      if (done(row)) {
        settle(row);
        if (row.wake) void notify(row).catch(() => {});
      } else if (e.kind === 'question' && row.questionId === e.eventId)
        void notify(row, true).catch(() => {});
      return;
    }
    if (answerId) questions.get(answerId)?.(e.text);
    if (steer) {
      await authorize(row);
      const applied = await native.steer?.({
        sessionId,
        requestId: row.requestId,
        text: e.text,
        current: () => guard(row),
      });
      if (!applied)
        void progress(row, '补充指令未应用，请在本轮结束后追问。').catch(
          () => {},
        );
    }
    if (e.kind === 'cancel' && !done(row))
      await native.interrupt({ sessionId, requestId: row.requestId });
  }
  /** @param {Delivery} input */
  async function started({ sessionId, requestId }) {
    const row = await change((rows) => {
      const r =
        rows.find(
          (v) =>
            v.side === 'worker' &&
            v.sessionId === sessionId &&
            v.requestId === requestId,
        ) ?? fail('conflict');
      r.started = true;
      return r.status === 'accepted' ? update(r, { status: 'running' }) : r;
    });
    if (!done(row)) void watch(row).catch(() => {});
  }
  /** @param {Row} r @param {any} [execution] */
  async function cancel(r, execution) {
    let row = await change((rows) => {
      const v = find(r, rows);
      if (done(v)) return v;
      if (v.side === 'parent') {
        guard(v);
        if (
          v.status === 'sending' &&
          !v.dispatched &&
          queuedRequests.delete(v.roundId)
        )
          return update(v, { status: 'cancelled' });
        // An inconclusive first contact has no authenticated session to
        // cancel. Do not lock the row into a permanent stopping state.
        if (!dispatches.has(v.roundId) && v.target.endsWith('.0'))
          fail('outcome_unknown');
      } else endQuestion(v);
      return update(v, { status: 'stopping' });
    });
    if (!done(row)) {
      if (row.side === 'worker')
        await native.interrupt({
          sessionId: row.sessionId,
          requestId: row.requestId,
        });
      else {
        // Never wait for dispatch inside change() or a thread queue: pin()
        // needs the ledger and the request may still own the thread.
        const pending = dispatches.get(row.roundId);
        if (pending) await pending;
        row = await change((rows) => find(r, rows), false);
        if (done(row) || row.target.endsWith('.0')) return summary(row);
        guard(row);
        try {
          await post(row, 'cancel', execution);
        } catch (error) {
          // Leave a failed cancellation actionable without claiming that
          // the remote work stopped or overwriting a concurrent result.
          await change((rows) => {
            const current = find(row, rows);
            if (current.status === 'stopping')
              update(current, {
                status: 'unknown',
                errorCode: 'network.outcome_unknown',
              });
          });
          throw error;
        }
      }
    }
    return summary(row);
  }
  /** @param {Row} row @param {any} execution @param {string} text */
  async function submit(row, execution, text, continuation = false) {
    const pending = dispatch(row, execution, text, continuation);
    dispatches.set(row.roundId, pending);
    try {
      return await pending;
    } finally {
      dispatches.delete(row.roundId);
    }
  }
  /** @param {Row} row @param {any} execution @param {string} text */
  async function dispatch(row, execution, text, continuation = false) {
    let pinRefused = false;
    const pin = async (
      /** @type {string} */ target,
      /** @type {string|undefined} */ thread,
    ) => {
      await change((rows) => {
        const r = find(row, rows);
        if (version && version() !== r.receiving) fail('unauthorized');
        if (r.status === 'stopping' || done(r)) {
          pinRefused = true;
          fail('conflict');
        }
        update(r, { target, ...(thread ? { thread } : {}) });
      });
    };
    try {
      if (version && version() !== row.receiving) fail('unauthorized');
      const route = await transmit(row, 'request', {
        sessionId: row.sessionId,
        target: row.target,
        thread: row.thread,
        callId: 'remote:' + row.roundId + ':request',
        body: encodeRemote({
          kind: 'request',
          taskId: row.taskId,
          roundId: row.roundId,
          text,
        }),
        execution,
        ...(continuation ? { continuation: true } : {}),
        pin,
      });
      return await change((rows) => {
        const r = find(row, rows);
        return update(r, {
          target: route.target,
          ...(route.thread ? { thread: route.thread } : {}),
          dispatched: true,
          ...(r.status === 'sending' ? { status: 'waiting' } : {}),
        });
      });
    } catch (error) {
      return change((rows) => {
        const r = find(row, rows);
        if (r.status === 'stopping' && !r.dispatched) {
          if (pinRefused || /** @type {any} */ (error)?.beforeOutbox === true)
            return update(r, { status: 'cancelled' });
          if (r.target.endsWith('.0'))
            return update(r, {
              status: 'unknown',
              errorCode: 'network.outcome_unknown',
            });
        }
        return r.status === 'sending' ? update(r, deliveryError(error)) : r;
      });
    }
  }
  /** @param {any} input @param {any} execution @param {string} sessionId
   * @param {Row} [continuation] Completed round selected by the authenticated panel. */
  async function execute(input, execution, sessionId, continuation) {
    check();
    if (!sessionId || !input || typeof input !== 'object')
      fail('protocol_error');
    const grant = version?.();
    /** @param {Row} r */
    const activeWorker = (r) =>
      r.sessionId === sessionId &&
      r.side === 'worker' &&
      !done(r) &&
      (!version || r.receiving === grant || claimed(r));
    if (version && !grant) fail('unauthorized');
    const action = input.action ?? 'delegate';
    const workers = await change((rows) => rows.filter(activeWorker), false);
    if (['ask', 'progress', 'attach'].includes(action))
      return share(workers, input, execution);
    if (workers.length) fail('unauthorized');
    if (action !== 'delegate') {
      const { taskId, roundId } = input;
      const list = await change(
        (rows) =>
          rows.filter(
            (r) =>
              r.side === 'parent' &&
              r.sessionId === sessionId &&
              (!version || r.receiving === grant) &&
              (!taskId || r.taskId === taskId) &&
              (!roundId || r.roundId === roundId),
          ),
        false,
      );
      if (action === 'list') {
        // Keep the same task identity as panelSummary, including when the
        // first round had no title. Only status and controls follow the latest round.
        /** @type {Map<string, Row>} */
        const tasks = new Map();
        for (const row of list) {
          const first = tasks.get(row.taskId);
          tasks.set(row.taskId, first ? { ...row, title: first.title } : row);
        }
        // A replay must retain its first meaning even when the question has
        // cleared, or the remote task has since started another round.
        if (input[workflowReply] && execution?.callId) {
          const request = input[workflowReply];
          for (const row of list) {
            const operation = row.replies?.length
              ? controlId(row, 'reply', execution)
              : undefined;
            const reply = operation
              ? row.replies?.find((x) => x.operation === operation)
              : undefined;
            if (!reply && row.call !== execution.callId) continue;
            if (
              (reply?.text ?? row.requestText) !== request.text ||
              !(
                row.taskId === request.ref ||
                tasks.get(row.taskId)?.title === request.ref ||
                (/^@[a-f0-9]{8,32}$/.test(request.ref) &&
                  row.taskId
                    .replaceAll('-', '')
                    .startsWith(request.ref.slice(1)))
              ) ||
              (reply && request.roundId && request.roundId !== row.roundId)
            )
              fail('conflict');
            return reply
              ? {
                  status: 'submitted',
                  taskId: row.taskId,
                  roundId: row.roundId,
                }
              : summary({ ...row, title: tasks.get(row.taskId)?.title });
          }
        }
        return { status: 'ok', tasks: [...tasks.values()].map(summary) };
      }
      const latest = list.at(-1);
      if (!taskId || !latest) return fail('unauthorized');
      if (action === 'get')
        return {
          ...summary(latest),
          ...(latest.text ? { text: latest.text } : {}),
          rounds: list.map(summary),
          ...(latest.batch
            ? {
                tasks: await change(
                  (rows) =>
                    rows
                      .filter(
                        (r) =>
                          r.sessionId === sessionId &&
                          r.side === 'parent' &&
                          r.batch === latest.batch &&
                          r.receiving === latest.receiving,
                      )
                      .map((r) => ({
                        ...summary(r),
                        ...(r.text ? { text: r.text } : {}),
                      })),
                  false,
                ),
              }
            : {}),
        };
      if (action === 'cancel') return cancel(latest, execution);
      if (['steer', 'answer', 'download'].includes(action))
        return direct(latest, input, execution);
      return fail('protocol_error');
    }
    const group = Array.isArray(input.tasks);
    if (
      group &&
      (input.tasks.length < 1 ||
        input.tasks.length > 8 ||
        input.body ||
        input.target ||
        input.taskId ||
        input.expectedRoundId !== undefined)
    )
      fail('protocol_error');
    /** @type {any[]} */
    const messages = (group ? input.tasks : [input]).map(
      (/** @type {any} */ m) => snapshotInput(m),
    );
    const plan = group && input[workflowPlan];
    const call = continuation ? randomUUID() : execution?.callId;
    if (typeof call !== 'string' || !call || call.length > 512)
      fail('protocol_error');
    const hash = createHash('sha256')
      .update(canonicalize(plan ? { messages, plan } : messages))
      .digest('hex');
    const batch = group ? randomUUID() : undefined;
    const prepared = await change((rows) => {
      const previous = rows.filter(
        (r) =>
          r.side === 'parent' && r.sessionId === sessionId && r.call === call,
      );
      if (previous.length) {
        if (version && previous[0].receiving !== grant) fail('unauthorized');
        if (previous[0].hash !== hash || !!previous[0].batch !== group)
          fail('conflict');
        return { replay: true, list: previous };
      }
      // A remotely initiated turn may answer only through the host. Do not
      // recursively fan it out to another organization member or its ancestors.
      if (rows.some(activeWorker)) fail('unauthorized');
      const list = messages.map((m, i) => {
        // Check and reserve steps under the same ledger lock as call replay.
        if (
          plan &&
          rows.some(
            (r) =>
              r.side === 'parent' &&
              r.sessionId === sessionId &&
              (!version || r.receiving === grant) &&
              r.planId === plan.id &&
              r.stepKey === plan.keys[i],
          )
        )
          fail('conflict');
        if (
          !m ||
          m.body?.subtype !== 'text' ||
          typeof m.body.text !== 'string' ||
          !m.body.text.trim() ||
          Object.keys(m.body).length !== 2 ||
          Object.keys(m).some(
            (k) =>
              ![
                'target',
                'taskId',
                'expectedRoundId',
                'body',
                'thread',
                'newConversation',
                'action',
              ].includes(k),
          )
        )
          fail('protocol_error');
        const prior = m.taskId
          ? [...rows]
              .reverse()
              .find(
                (r) =>
                  r.side === 'parent' &&
                  r.sessionId === sessionId &&
                  r.taskId === m.taskId,
              )
          : undefined;
        if (
          m.taskId &&
          (!prior ||
            (version && prior.receiving !== grant) ||
            m.newConversation ||
            (m.target && m.target !== prior.target) ||
            (m.thread && m.thread !== prior.thread))
        )
          fail('unauthorized');
        if (
          m.expectedRoundId !== undefined &&
          (group ||
            !prior ||
            prior.roundId !== m.expectedRoundId ||
            prior.status !== 'completed')
        )
          fail('conflict');
        // Compare and append in the same ledger turn. A second click, even
        // from another window, must not fork a newer or still-running round.
        if (continuation) {
          guard(continuation);
          if (
            prior?.roundId !== continuation.roundId ||
            prior.status !== 'completed'
          )
            fail('conflict');
        }
        if (prior && !prior.dispatched) {
          if (!done(prior)) fail('outcome_unknown');
          // A known pre-handoff failure has no new conversation. The owner
          // may explicitly continue an already confirmed earlier round.
          if (
            !rows.some(
              (r) =>
                r.side === 'parent' &&
                r.sessionId === sessionId &&
                r.taskId === prior.taskId &&
                r.receiving === prior.receiving &&
                r.target === prior.target &&
                r.thread === prior.thread &&
                r.dispatched,
            )
          )
            fail('target_unavailable');
        }
        const target = prior?.target ?? m.target;
        const thread = prior?.thread ?? m.thread;
        if (
          typeof target !== 'string' ||
          !target ||
          (thread !== undefined && typeof thread !== 'string')
        )
          fail('protocol_error');
        const address = parseAddressText(target, realm);
        if (
          address.node === '0' ||
          (address.local === '0' && thread !== undefined)
        )
          fail('protocol_error');
        /** @type {Row} */
        const row = {
          side: 'parent',
          sessionId,
          target,
          taskId: prior?.taskId ?? randomUUID(),
          roundId: randomUUID(),
          created: Date.now(),
          updated: Date.now(),
          status: 'sending',
          title: title(m.body.text),
          requestText: m.body.text,
          wake: true,
          ...(grant ? { receiving: grant } : {}),
          call,
          hash,
          ...(batch ? { batch } : {}),
          ...(plan ? { planId: plan.id, stepKey: plan.keys[i] } : {}),
          ...(thread ? { thread } : {}),
        };
        encodeRemote({
          kind: 'request',
          taskId: row.taskId,
          roundId: row.roundId,
          text: m.body.text,
        });
        rows.push(row);
        return row;
      });
      return { replay: false, list };
    });
    const list = prepared.list;
    if (!prepared.replay) {
      const first = list[0];
      for (const row of list) queuedRequests.add(row.roundId);
      if (!standalone) attached.add(first.batch ?? first.roundId);
      const start = async () => {
        const sent = await Promise.all(
          list.map((r, i) =>
            submit(r, execution, messages[i].body.text, !!continuation),
          ),
        );
        if (standalone) {
          for (const row of sent)
            if (!done(row) && row.status !== 'unknown')
              void wait(row).catch(() => {});
          void notify(first).catch(() => {});
          return;
        }
        return conclude(sent);
      };
      if (standalone) await start();
      else {
        try {
          const receipt = await native.start({
            parentId: sessionId,
            taskId: first.taskId,
            roundId: first.roundId,
            run: start,
            onInterrupt: () => interruptGroup(list),
          });
          void receipt?.result?.catch(() => {});
        } catch {
          attached.delete(first.batch ?? first.roundId);
          for (const row of list) queuedRequests.delete(row.roundId);
          await change((rows) => {
            for (const row of list) {
              const r = find(row, rows);
              if (r.status === 'sending') {
                delete r.wake;
                update(r, {
                  status: 'failed',
                  errorCode: 'network.local_registration_required',
                  text: '无法创建远程子任务。',
                });
              }
            }
          });
        }
      }
    }
    const result = await change(
      (rows) => list.map((row) => summary(find(row, rows))),
      false,
    );
    return group ? { status: 'submitted', tasks: result } : result[0];
  }
  /** Called by the authenticated UI, never by the model.
   * @param {string} sessionId @param {any} input */
  async function panel(sessionId, input) {
    if (!sessionId || input?.sessionId !== sessionId || !panelShape(input))
      fail('protocol_error');
    const grant = version?.();
    if (version && !grant) fail('unauthorized');
    const current = () => {
      check();
      if (version && grant !== version()) fail('unauthorized');
    };
    const list = () =>
      change(
        (rows) =>
          rows.filter(
            (r) =>
              r.sessionId === sessionId &&
              (!version || r.receiving === version()),
          ),
        false,
      );
    if (input.action === 'summary') {
      const rows = await list();
      current();
      return { tasks: panelSummary(rows) };
    }
    const detail = input.action === 'detail';
    if (['localSteer', 'localCancel'].includes(input.action)) {
      if (
        standalone ||
        typeof input.agentId !== 'string' ||
        !input.agentId ||
        !(await native.localControl?.({ ...input, current }))
      )
        fail('unauthorized');
    } else if (!detail && input.action !== 'list') {
      const row = (await list()).find(
        (r) => r.taskId === input.taskId && r.roundId === input.roundId,
      );
      if (!row) return fail('unauthorized');
      if (input.action === 'continue') {
        if (row.side !== 'parent') return fail('unauthorized');
        const message = {
          taskId: row.taskId,
          body: { subtype: 'text', text: input.text },
        };
        await authorize(row);
        await execute(message, undefined, sessionId, row);
      } else if (input.action === 'cancel') await cancel(row);
      else {
        const result = await direct(row, input);
        if (input.action === 'download') return result;
      }
    }
    const localAgents =
      standalone || detail ? undefined : await native.localAgents?.(sessionId);
    const visible = await list();
    current();
    const rows = detail
      ? visible.filter(
          (r) => r.taskId === input.taskId && r.side === input.side,
        )
      : visible;
    return {
      ...(localAgents ? { localAgents } : {}),
      tasks: rows.map((r) => ({
        ...summary(r),
        side: r.side,
        ...(r.side === 'parent' && r.text ? { text: r.text } : {}),
        ...(r.side === 'parent' && r.requestText
          ? { requestText: r.requestText }
          : {}),
        ...(r.side === 'parent' && r.replies
          ? {
              replies: r.replies.map(({ id, text, question }) => ({
                id,
                text,
                ...(question ? { question } : {}),
              })),
            }
          : {}),
      })),
    };
  }
  async function resume() {
    const rows = await change(
      (rows) =>
        rows.filter(
          (r) =>
            !version ||
            r.receiving === version() ||
            (r.side === 'worker' && !done(r) && claimed(r)),
        ),
      false,
    );
    for (const row of rows) {
      if (row.side === 'worker') {
        if (version && row.receiving !== version()) {
          if (!done(row) && claimed(row)) void watch(row).catch(() => {});
          continue;
        }
        if (!row.reported && row.status !== 'accepted')
          void (done(row) ? report(row) : watch(row)).catch(() => {});
        continue;
      }
      // A new transport lifetime reattaches only waiting parents. Do not
      // replay a prompt or submission when its delivery outcome is unclear.
      const key = row.batch ?? row.roundId;
      if (row.questionId && !row.questionNotified)
        void notify(row, true).catch(() => {});
      if (done(row) && row.wake) void notify(row).catch(() => {});
      if (
        done(row) ||
        attached.has(key) ||
        row.status === 'unknown' ||
        waiters.has(row.roundId)
      )
        continue;
      const members = standalone ? [] : groupOf(row, rows);
      // An unknown sibling precludes an aggregate native activation. Keep
      // independent deadlines for all remaining rows, even after a sibling's
      // late completion and another resume. notify() still owns one batch.
      if (
        standalone ||
        members.some((r) => r.status === 'unknown' || waiters.has(r.roundId))
      ) {
        void wait(row).catch(() => {});
        continue;
      }
      attached.add(key);
      try {
        const receipt = await native.start({
          parentId: row.sessionId,
          taskId: row.taskId,
          roundId: row.roundId,
          run: () => conclude(members),
          onInterrupt: () => interruptGroup(members),
        });
        void receipt?.result?.catch(() => {});
      } catch {
        attached.delete(key);
      }
    }
  }
  async function revoke() {
    // An accept record precedes the last receive fence. Only an unclaimed
    // request with no durable invocation witness can be retired immediately.
    // A failed interrupt never proves a running worker has stopped.
    const rows = await change((rows) =>
      rows.filter((r) => {
        if (r.side !== 'worker' || done(r)) return false;
        if (r.status === 'accepted' && !claimed(r)) {
          update(r, { status: 'cancelled', reported: true });
          return false;
        }
        return true;
      }),
    );
    await Promise.allSettled(rows.map((r) => cancel(r)));
  }
  return {
    parameters: remoteParameters,
    panel,
    accept,
    started,
    execute,
    resume,
    revoke,
    dispose() {
      stop.abort();
      native.dispose?.();
    },
  };
}
