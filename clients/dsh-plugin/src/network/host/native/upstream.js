import { incompatible } from './runtime.js';

/** Public Agent.Inbox contract, not the loop driver's implementation.
 * dsh-agent exports Inbox with readonly nextTurn/nextStep. History is read
 * separately through sessionQuery.readSession, never deprecated Session readers.
 * @param {Pick<import('./types.js').Agent, 'inbox'>} agent @param {string} requestId */
export function hasNativePromptRequest(agent, requestId) {
  if (
    !Array.isArray(agent?.inbox?.nextTurn) ||
    !Array.isArray(agent?.inbox?.nextStep)
  )
    throw incompatible();
  /** @param {{source?: {kind: string, rpcId?: string}}} message */
  const matches = (message) =>
    message?.source?.kind === 'user' && message.source.rpcId === requestId;
  return (
    agent.inbox.nextTurn.some(matches) || agent.inbox.nextStep.some(matches)
  );
}

/** DSH 0.3 routes by durable origin. A fork with a parent can be independent.
 * Also reject a child on a conflicting live session, even for a cold snapshot.
 * @param {import('./types.js').NativeContext} ctx
 * @param {import('./types.js').Header} header
 * @param {import('./types.js').Agent|undefined} agent */
export function isNativeSubagentOwned(ctx, header, agent) {
  if (header.origin === 'subagent') return true;
  if (!agent) return false;
  if (agent.id !== header.id || agent.session?.header?.id !== header.id)
    throw incompatible();
  return (
    agent.session.header.origin === 'subagent' ||
    ctx.agents.get(header.id)?.session?.header?.origin === 'subagent'
  );
}
