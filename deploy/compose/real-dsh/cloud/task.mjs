import { randomBytes } from 'node:crypto';
import { frames, send } from './channel.mjs';

const empty = Object.freeze({ DSH_AURIGA_ID: '', DSH_AURIGA_TOKEN: '' });
const rejected = () => new Error('Cloud task identity unavailable');
const safe = (v) =>
  typeof v === 'string' && v.length > 0 && !/[\x00\r\n]/.test(v);

// Only the platform browser session authorizing this worker can supply its
// task credentials. Don't put them in the worker environment or user profile.
export function taskClient(socket, { onControl } = {}) {
  const pending = new Map();
  const rejectAll = () => {
    for (const { fail } of pending.values()) fail();
  };
  socket.once('close', rejectAll);
  frames(socket, (message) => {
    if (message?.request === undefined && onControl) return onControl(message);
    const job = pending.get(message?.request);
    if (!job) throw rejected();
    const { state, expiresAt, empNo, token } = message;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())
      return job.fail();
    if (state === 'absent' && empNo === undefined && token === undefined)
      return job.complete({ values: empty, expiresAt });
    if (state !== 'available' || !safe(empNo) || !safe(token))
      return job.fail();
    job.complete({
      values: { DSH_AURIGA_ID: empNo, DSH_AURIGA_TOKEN: token },
      expiresAt,
    });
  });
  return () =>
    new Promise((resolve, reject) => {
      if (pending.size >= 64 || socket.destroyed) return reject(rejected());
      const request = randomBytes(32).toString('hex');
      const finish = () => {
        pending.delete(request);
        clearTimeout(timer);
      };
      const fail = () => {
        finish();
        reject(rejected());
      };
      const timer = setTimeout(fail, 12000);
      pending.set(request, {
        fail,
        complete(value) {
          finish();
          resolve(value);
        },
      });
      try {
        send(socket, { request });
      } catch {
        fail();
      }
    });
}

// The native shell registry resolves synchronously, after tools/execute.
// Associate the answer with the opaque native invocation, never just a tab.
export function installTaskIdentity(ctx, fetchCurrent) {
  const active = new Map();
  let closed = false;
  const remove = ctx.shellEnv.register({
    name: 'auriga-cloud-current-task',
    variables: {
      DSH_AURIGA_ID: { description: 'Current portal employee ID.' },
      DSH_AURIGA_TOKEN: {
        description: 'Current tool credential. Never log or persist it.',
      },
    },
    resolve(execution) {
      const row = active.get(execution?.token);
      if (
        !row ||
        closed ||
        row.execution !== execution ||
        execution.signal?.aborted ||
        row.expiresAt <= Date.now()
      )
        return { ...empty };
      return { ...row.values };
    },
  });
  const detach = ctx.on('tools/execute', async (execution, next) => {
    const key = execution?.token;
    if (
      closed ||
      !key ||
      !['object', 'symbol'].includes(typeof key) ||
      execution.signal?.aborted ||
      active.has(key)
    )
      throw rejected();
    active.set(key, null);
    try {
      const result = await fetchCurrent();
      if (closed || execution.signal?.aborted || result.expiresAt <= Date.now())
        throw rejected();
      active.set(key, { execution, ...result });
      return await next();
    } finally {
      active.delete(key);
    }
  });
  ctx.effect(() => () => {
    closed = true;
    active.clear();
    remove?.();
    detach?.();
  });
  return () => !closed && active.size === 0;
}
