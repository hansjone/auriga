/* global structuredClone */
import { randomUUID, createHash } from 'node:crypto';
import { encodeRemote } from './protocol.js';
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
    action: { type: 'string', enum: ['delegate', 'list', 'get', 'cancel'] },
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

/** @typedef {{sessionId:string,taskId:string,roundId:string,side:'parent'|'worker',target:string,thread?:string,status:string,created:number,updated:number,text?:string,requestId?:string,receiving?:string,call?:string,hash?:string,batch?:string,reported?:boolean,dispatched?:boolean,started?:boolean}} Row */
/** @typedef {{sessionId:string,requestId:string,from:string,thread?:string,event:import('./protocol.js').RemoteEvent,receiving?:string}} Delivery */
/** @param {Row} row */
const done = (row) => ['completed', 'cancelled', 'failed'].includes(row.status);
/** @param {string} code @returns {never} */
function fail(code) {
  throw new Error('network.' + code);
}
/** @param {Row} r */
function summary(r) {
  return {
    taskId: r.taskId,
    roundId: r.roundId,
    target: r.target,
    status: r.status,
    created: r.created,
    updated: r.updated,
    ...(r.batch ? { batch: r.batch } : {}),
  };
}

/** One controller per authorized mailbox. All state changes are serialized;
 * never hold this lock across a network call, a model turn or an interrupt.
 * @param {{read:()=>Promise<Row[]>,write:(rows:Row[])=>Promise<void>,send:(options:{sessionId:string,target:string,thread?:string,body:ReturnType<typeof encodeRemote>,callId:string,execution?:any,pin?:(target:string,thread?:string)=>Promise<void>})=>Promise<{target:string,thread?:string}>,current:()=>void,enabled:(sessionId:string,receiving?:string)=>Promise<boolean>,native:any,standalone?:boolean,ctx?:any,version?:()=>string|undefined,invoked?:(id:string)=>boolean,realm?:string,timeoutMs?:number}} options */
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
      const rows = structuredClone(await read());
      check();
      const result = fn(rows);
      if (save) await write(rows);
      check();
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
            return done(r) ? r : update(r, { status: 'unknown' });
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
  /** @param {Row} row @param {string} kind @param {any} [execution] */
  async function post(row, kind, execution) {
    check();
    const event = {
      kind,
      taskId: row.taskId,
      roundId: row.roundId,
      ...(kind === 'completed' || kind === 'failed' ? { text: row.text } : {}),
    };
    return send({
      sessionId: row.sessionId,
      target: row.target,
      thread: row.thread,
      callId: 'remote:' + row.roundId + ':' + kind,
      body: encodeRemote(event),
      execution,
    });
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
          .catch(() => {});
      const result = await native.watch({
        sessionId: row.sessionId,
        requestId: row.requestId,
        signal: stop.signal,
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
        status === 'completed'
          ? result.text
          : '远端执行失败，请检查会话和模型。';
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
          text = '远端没有可共享的最终答复或答复超过消息上限。';
        }
      }
      const final = await change((rows) => {
        const r = find(row, rows);
        return done(r)
          ? r
          : update(r, { status, ...(status === 'cancelled' ? {} : { text }) });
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
    const worker = e.kind === 'request' || e.kind === 'cancel';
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
          status: 'accepted',
          created: Date.now(),
          updated: Date.now(),
          ...(thread ? { thread } : {}),
          ...(receiving ? { receiving } : {}),
        };
        rows.push(entry);
        return entry;
      }
      if (!r || (version && r.receiving !== receiving))
        return fail('unauthorized');
      if (done(r)) return r;
      if (worker) return update(r, { status: 'stopping' });
      if (e.kind === 'running' && ['stopping', 'unknown'].includes(r.status))
        return r;
      return update(r, { status: e.kind, ...(e.text ? { text: e.text } : {}) });
    });
    if (!worker && done(row)) settle(row);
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
    const row = await change((rows) => {
      const v = find(r, rows);
      return done(v) ? v : update(v, { status: 'stopping' });
    });
    if (!done(row)) {
      if (row.side === 'worker')
        await native.interrupt({
          sessionId: row.sessionId,
          requestId: row.requestId,
        });
      else if (!row.target.endsWith('.0')) await post(row, 'cancel', execution);
    }
    return summary(row);
  }
  /** @param {Row} row @param {any} execution @param {string} text */
  async function dispatch(row, execution, text) {
    const pin = async (
      /** @type {string} */ target,
      /** @type {string|undefined} */ thread,
    ) => {
      await change((rows) => {
        const r = find(row, rows);
        if (version && version() !== r.receiving) fail('unauthorized');
        if (r.status === 'stopping' || done(r)) fail('conflict');
        update(r, { target, ...(thread ? { thread } : {}) });
      });
    };
    try {
      if (version && version() !== row.receiving) fail('unauthorized');
      const route = await send({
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
    } catch {
      return change((rows) => {
        const r = find(row, rows);
        if (r.status === 'stopping' && r.target.endsWith('.0'))
          return update(r, { status: 'cancelled' });
        return r.status === 'sending' ? update(r, { status: 'unknown' }) : r;
      });
    }
  }
  /** @param {any} input @param {any} execution @param {string} sessionId */
  async function execute(input, execution, sessionId) {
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
    if (await change((rows) => rows.some(activeWorker), false))
      fail('unauthorized');
    if (version && !grant) fail('unauthorized');
    const action = input.action ?? 'delegate';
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
      if (action === 'list')
        return {
          status: 'ok',
          tasks: [...new Map(list.map((r) => [r.taskId, summary(r)])).values()],
        };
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
      return fail('protocol_error');
    }
    const group = Array.isArray(input.tasks);
    if (
      group &&
      (input.tasks.length < 1 ||
        input.tasks.length > 8 ||
        input.body ||
        input.target ||
        input.taskId)
    )
      fail('protocol_error');
    /** @type {any[]} */
    const messages = (group ? input.tasks : [input]).map(
      (/** @type {any} */ m) => snapshotInput(m),
    );
    const call = execution?.callId;
    if (typeof call !== 'string' || !call || call.length > 512)
      fail('protocol_error');
    const hash = createHash('sha256')
      .update(canonicalize(messages))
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
      const list = messages.map((m) => {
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
        if (prior && !prior.dispatched) fail('outcome_unknown');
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
          ...(grant ? { receiving: grant } : {}),
          call,
          hash,
          ...(batch ? { batch } : {}),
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
      attached.add(first.batch ?? first.roundId);
      const start = async () => {
        const sent = await Promise.all(
          list.map((r, i) => dispatch(r, execution, messages[i].body.text)),
        );
        if (standalone) {
          for (const row of sent)
            if (!done(row) && row.status !== 'unknown')
              void wait(row).catch(() => {});
          return;
        }
        const results = await Promise.all(
          sent.map((r) => (done(r) || r.status === 'unknown' ? r : wait(r))),
        );
        return {
          status: results.every((r) => r.status === 'completed')
            ? 'completed'
            : results.every((r) => r.status === 'cancelled')
              ? 'cancelled'
              : 'failed',
        };
      };
      if (standalone) await start();
      else {
        try {
          const receipt = await native.start({
            parentId: sessionId,
            taskId: first.taskId,
            roundId: first.roundId,
            run: start,
            onInterrupt: async () => {
              await Promise.allSettled(list.map((r) => cancel(r)));
            },
          });
          void receipt?.result?.catch(() => {});
        } catch {
          await change((rows) => {
            for (const row of list) {
              const r = find(row, rows);
              if (r.status === 'sending')
                update(r, { status: 'failed', text: '无法创建远程子任务。' });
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
    if (
      !sessionId ||
      input?.sessionId !== sessionId ||
      !(
        (input.action === 'list' &&
          Object.keys(input).sort().join(',') === 'action,sessionId') ||
        (input.action === 'cancel' &&
          Object.keys(input).sort().join(',') ===
            'action,roundId,sessionId,taskId')
      )
    )
      fail('protocol_error');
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
    if (input.action === 'cancel') {
      const row = (await list()).find(
        (r) => r.taskId === input.taskId && r.roundId === input.roundId,
      );
      if (!row) return fail('unauthorized');
      await cancel(row);
    }
    return {
      tasks: (await list()).map((r) => ({
        ...summary(r),
        side: r.side,
        ...(r.side === 'parent' && r.text ? { text: r.text } : {}),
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
      if (standalone) {
        if (!done(row) && row.status !== 'unknown' && !waiters.has(row.roundId))
          void wait(row).catch(() => {});
        continue;
      }
      if (done(row) || attached.has(key) || row.status === 'unknown') continue;
      const members = rows.filter(
        (v) =>
          v.side === 'parent' &&
          v.sessionId === row.sessionId &&
          (v.batch ?? v.roundId) === key,
      );
      attached.add(key);
      try {
        const receipt = await native.start({
          parentId: row.sessionId,
          taskId: row.taskId,
          roundId: row.roundId,
          run: async () => {
            const results = await Promise.all(
              members.map((v) => (done(v) ? v : wait(v))),
            );
            return {
              status: results.every((v) => v.status === 'completed')
                ? 'completed'
                : 'failed',
            };
          },
          onInterrupt: () => Promise.allSettled(members.map((v) => cancel(v))),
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
