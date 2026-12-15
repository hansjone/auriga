import { randomUUID } from 'node:crypto';

/** DSH UserMessage has a producer-owned source. Keep this bridge independent
 * of optional SDK imports in hosted profiles. Never impersonate a user.
 * @param {string} text @param {Record<string,unknown>} source */
export function bridgeMessage(text, source) {
  return Object.freeze({
    role: 'user',
    id: randomUUID(),
    source: Object.freeze(source),
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
  });
}

/** @typedef {{id:string,name:string,status:string,canSteer:boolean,canCancel:boolean}} LocalEntry */
/** @typedef {{sessionId:string,agentId:string,action:'localSteer'|'localCancel',text?:string,current?:()=>void}} Control */
/** @typedef {{parentId:string,taskId:string,roundId:string,kind:'completed'|'settled'|'question',queue?:boolean,current?:()=>void}} Notice */

/** @param {any} ctx @param {AbortSignal} lifetime @param {(id:string)=>boolean} isHandle */
export function nativeControls(ctx, lifetime, isHandle) {
  /** @param {string} id */
  function live(id) {
    lifetime.throwIfAborted();
    if (!id || ctx.workspaceRegistry?.archivedSessionIds?.includes(id)) return;
    const agent = ctx.agents.get(id);
    if (
      agent?.id === id &&
      agent.session?.id === id &&
      ctx.sessions.get(id) === agent.session
    )
      return agent;
  }

  /** No remote body, title, error or question enters a notification.
   * The manager retains the durable per-round notification claim.
   * @param {Notice} notice */
  async function notify({
    parentId,
    taskId,
    roundId,
    kind,
    current,
    queue = false,
  }) {
    if (
      !isHandle(taskId) ||
      !isHandle(roundId) ||
      !['completed', 'question', 'settled'].includes(kind)
    )
      return false;
    const parent = live(parentId);
    if (!parent) return false;
    const summary =
      kind === 'question'
        ? 'Auriga 远程任务需要补充信息'
        : 'Auriga 远程任务已有结果';
    const message = bridgeMessage(
      summary +
        '。任务 ' +
        taskId +
        '，轮次 ' +
        roundId +
        '。请用 auriga_send_message 的 get 查询该轮。' +
        (kind === 'question' ? '需要回复时使用 answer。' : ''),
      { kind: 'auriga-remote-notice', form: 'notice', summary },
    );
    current?.();
    if (live(parentId) !== parent) return false;
    // Hosted sessions can also be active workers. Queue the notice as
    // its own turn so a busy recipient never mixes it into a delegated reply.
    const send =
      parent.status === 'idle' || (queue && parent.status === 'running')
        ? parent.followup
        : parent.status === 'running'
          ? parent.steer
          : undefined;
    if (typeof send !== 'function') return false;
    send.call(parent, message);
    return true;
  }

  /** Observe the caller's catalog only. External children have separate rows
   * in the remote task ledger. No listing should wake any child.
   * @param {string} sessionId @returns {Promise<LocalEntry[]>} */
  async function localAgents(sessionId) {
    const parent = live(sessionId);
    // Cordis may return a fresh service proxy on each lookup. The injected
    // context's lifetime, not proxy object identity, fences a service change.
    let rows, api;
    try {
      api = ctx.subagents;
      if (!parent || typeof api?.listDescendants !== 'function') return [];
      rows = await api.listDescendants(sessionId, lifetime);
    } catch {
      return [];
    }
    if (live(sessionId) !== parent || !Array.isArray(rows)) return [];
    /** @type {LocalEntry[]} */
    const result = [];
    const visible = new Set([sessionId]);
    for (const row of rows) {
      if (
        !row ||
        typeof row.id !== 'string' ||
        !row.id ||
        visible.has(row.id) ||
        !visible.has(row.parentId) ||
        ctx.workspaceRegistry?.archivedSessionIds?.includes(row.id)
      )
        continue;
      const diagnostic = row.kind === 'diagnostic';
      if (
        !diagnostic &&
        (row.kind !== 'child' ||
          !['continuable', 'one-shot'].includes(row.mode))
      )
        continue;
      visible.add(row.id);
      const direct =
        !diagnostic &&
        row.mode === 'continuable' &&
        row.parentId === sessionId &&
        row.depth === 1;
      const status = diagnostic
        ? ['unsupported', 'corrupt'].includes(row.reason)
          ? row.reason
          : 'unavailable'
        : row.activity === 'running' &&
            ctx.agents.get(row.id)?.status !== 'idle'
          ? 'running'
          : 'inactive';
      result.push({
        id: row.id,
        name:
          !diagnostic && typeof row.label === 'string' && row.label.trim()
            ? row.label.trim().slice(0, 160)
            : row.id,
        status,
        canSteer: direct && typeof api.prompt === 'function',
        canCancel:
          direct &&
          status === 'running' &&
          typeof api.interruptByParent === 'function',
      });
    }
    return result;
  }

  /** Re-read the parent catalog for each action. The native control surface
   * independently validates the catalog and live parent relationship.
   * @param {Control} control */
  async function localControl({ sessionId, agentId, action, text, current }) {
    const parent = live(sessionId);
    if (!parent || !agentId || agentId === sessionId) return false;
    const api = ctx.subagents;
    const child = (await localAgents(sessionId)).find(
      (entry) => entry.id === agentId,
    );
    current?.();
    if (
      !child ||
      live(sessionId) !== parent ||
      ctx.workspaceRegistry?.archivedSessionIds?.includes(agentId)
    )
      return false;
    if (action === 'localCancel' && child.canCancel && text === undefined) {
      return (
        api.interruptByParent(agentId, sessionId, 'continuable')?.accepted ===
        true
      );
    }
    if (
      action !== 'localSteer' ||
      !child.canSteer ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 8192
    )
      return false;
    const receipt = await api.prompt(
      {
        parentSessionId: sessionId,
        childSessionId: agentId,
        mode: 'continuable',
        requestId: randomUUID(),
        delivery: 'steer',
        content: [{ type: 'text', text }],
      },
      lifetime,
    );
    return !!receipt?.messageId;
  }
  return { localAgents, localControl, notify };
}
