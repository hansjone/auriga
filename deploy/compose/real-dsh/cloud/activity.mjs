// A detached browser is not evidence that an agent or its shell has finished.
// Missing or reloading services leave the worker alive until the next sample.
const settled = new Set(['completed', 'killed', 'failed']);

export function clientIdle(ctx, toolsIdle) {
  try {
    if (!toolsIdle?.()) return false;
    const agents = ctx.get('agents').list();
    const jobs = ctx.get('jobs');
    const clear = (list) => list.every((job) => settled.has(job.status));
    return (
      clear(jobs.list()) &&
      agents.every(
        (agent) =>
          agent.status === 'idle' && agent.id && clear(jobs.list(agent.id)),
      )
    );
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
      if (now - since >= idleLimit) {
        since = undefined;
        expire();
      }
    },
  };
}
