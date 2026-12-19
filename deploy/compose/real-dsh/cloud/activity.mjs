import { readFileSync, readdirSync } from 'node:fs';

// A detached browser is not evidence that an agent or its shell has finished.
// Missing or reloading services leave the worker alive until the next sample.
const settled = new Set(['completed', 'killed', 'failed']);

// PTYs and other subprocesses can outlive a tool call or a loaded session.
// Count a child of any native thread, including a shell in its own session.
function noChildren() {
  if (process.platform !== 'linux') return false;
  return readdirSync('/proc/self/task').every(
    (tid) =>
      !readFileSync('/proc/self/task/' + tid + '/children', 'utf8').trim(),
  );
}

// Pinned 0.3 host. A browser owner can exist without a warm Agent. The map
// keys cover retained history as well as a shell still being allocated.
function terminalsIdle(ctx, agents, ids) {
  const browser = ctx.get('terminalController');
  if (browser) {
    if (!(browser.owners instanceof Map)) return false;
    for (const [id, owner] of browser.owners) {
      if (!(owner.pending instanceof Map) || owner.pending.size) return false;
      ids.add(id);
      if (
        !browser
          .list(id)
          .every((row) => row.state === 'exited' || row.state === 'failed')
      )
        return false;
    }
  }
  const sources = new Set([ctx.get('terminals')]);
  for (const agent of agents) sources.add(agent.ctx?.get?.('terminals'));
  for (const model of sources) {
    if (!model) continue;
    if (
      !(model.pendingSpawns instanceof Map) ||
      model.pendingSpawns.size ||
      !(model.sessions instanceof Map)
    )
      return false;
    for (const record of model.sessions.values())
      if (record.session.status().kind !== 'exited') return false;
  }
  return true;
}

export async function clientIdle(ctx, toolsIdle) {
  try {
    if (!toolsIdle?.()) return false;
    const stored = await ctx.get('sessionPersistence').list();
    const ids = new Set(stored.map((row) => row.header.id));
    for (const session of ctx.get('sessions').list()) ids.add(session.id);
    const agents = ctx.get('agents').list();
    for (const agent of agents) {
      if (agent.status !== 'idle') return false;
      ids.add(agent.id);
    }
    const jobs = ctx.get('jobs');
    const clear = (list) => list.every((job) => settled.has(job.status));
    if (!clear(jobs.list()) || !terminalsIdle(ctx, agents, ids)) return false;
    for (const id of ids) if (!id || !clear(jobs.list(id))) return false;
    return toolsIdle() && noChildren();
  } catch {
    return false;
  }
}

export const samplePeriod = 15000;
export const idleLimit = 5 * 60000;

// A continuous quiet interval is required on both sides of the control
// connection. Do not count a suspended worker's missing heartbeats as idle.
export function idleCollector(expire) {
  let since, last;
  return {
    touch() {
      since = undefined;
    },
    sample(grant, idle, now = performance.now()) {
      if (
        !grant?.active ||
        !grant.ready ||
        !idle ||
        grant.requests.size ||
        grant.streams.size
      ) {
        since = undefined;
        return;
      }
      if (now - last > 2 * samplePeriod) since = undefined;
      last = now;
      since ??= now;
      // The marketplace polls even after the browser closes. Let any
      // current transfer finish, without renewing the user's idle window.
      if (now - since >= idleLimit && !grant.catalogStreams.size) {
        since = undefined;
        expire();
      }
    },
  };
}
