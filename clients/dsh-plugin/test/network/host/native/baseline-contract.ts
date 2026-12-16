// Compile-only consumer of public package exports; no internal paths.
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type {
  SessionId,
  Session,
  SessionHeader,
} from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import type {} from '@deepseek-ai/dsh-api-settings-controller';
import type {} from '@deepseek-ai/dsh-subagent';
import type {} from '@deepseek-ai/dsh-session-query';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import type {} from '@deepseek-ai/dsh-session-persistence';
import type {} from '@deepseek-ai/dsh-session-projection';
import type {} from '@deepseek-ai/dsh-workspace';

declare const ctx: Context;
declare const id: SessionId;
declare const session: Session;
declare const agent: Agent;
declare const request: Parameters<typeof ctx.sessionController.prompt>[0];

// Adapter-selected API shapes must remain assignable from the public host API.
const checked: [
  Promise<{
    inheritedEventCount: number;
    session: { id: string; cwd?: string };
    events: readonly unknown[];
  }>,
  Promise<
    { agent: Agent; error?: undefined } | { agent?: undefined; error: unknown }
  >,
  Promise<{ sessionId: string; agentPreset?: string }>,
  Promise<{ accepted: true }>,
  Promise<boolean>,
  Promise<void>,
  symbol,
  Promise<{ header: { id: string } } | undefined>,
  Session | undefined,
  Agent | undefined,
  boolean,
  readonly string[],
  Promise<{ id: string; broken?: unknown }>,
  string | null | undefined,
  readonly { source?: { kind: string; rpcId?: string } }[],
  readonly { source?: { kind: string; rpcId?: string } }[],
] = [
  ctx.sessionQuery.readSession(id),
  ctx.sessionController.resolveAgent(id),
  ctx.sessionController.create({
    sessionId: id,
    cwd: '/work/project',
    agentPreset: 'standard',
  }),
  ctx.sessionController.prompt(request, new AbortController().signal),
  ctx.sessions.flush(session),
  ctx.sessionPersistence.flush(),
  ctx.sessionPersistence.identity,
  ctx.sessionPersistence.stat(id),
  ctx.sessions.get(id),
  ctx.agents.get(id),
  agent.session.header.origin === 'subagent',
  ctx.workspaceRegistry.archivedSessionIds,
  ctx.agentPresets.resolve(undefined),
  ctx.sessionProjections.getProjections(session, ['agentPreset']).values
    .agentPreset,
  agent.inbox.nextTurn,
  agent.inbox.nextStep,
];

async function coldInbox() {
  const projection = await ctx.sessionController.projections(
    { sessionId: id },
    new AbortController().signal,
  );
  return projection?.values.inbox?.['next-turn'];
}
async function persistedPrefix() {
  const reader = await ctx.sessionPersistence.open(id, 'read');
  try {
    const prefix: readonly unknown[] = (await reader.read()).events;
    return { id: reader.header.id, cwd: reader.header.cwd, prefix };
  } finally {
    await reader.close();
  }
}
void checked;
void coldInbox;
void persistedPrefix;

// Origin is a coarse product category; parentSession only records fork lineage.
async function inspectedOrigin() {
  const inspected = await ctx.sessionQuery.readSession(id);
  const header: SessionHeader = inspected.session;
  const origin: 'subagent' | 'side' | 'rewind' | undefined = header.origin;
  const parent: string | undefined = header.parentSession;
  return { origin, parent };
}
void inspectedOrigin;
void ctx.modelController.catalog();
agent.model.select({ model: 'm', provider: 'p' });
void ctx.subagents.startActivation({
  parent: agent,
  prompt: [{ type: 'text', text: 'task' }],
  provider: 'test',
  label: 'task',
  delivery: 'caller',
  signal: new AbortController().signal,
});
ctx.subagents.interrupt(id, { kind: 'ancestor', agent });
void ctx.subagents.sendMessage(agent, id, [{ type: 'text', text: 'message' }], {
  signal: new AbortController().signal,
});

// The join boundary consumes the native execution Agent; no session selector.
const joinTool: ToolDefinition = {
  name: 'auriga_network_join',
  description: 'Register the current session address',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: {
      type: 'object',
      properties: { status: { type: 'string' } },
      required: ['status'],
      additionalProperties: false,
    },
    render: (_input, value) => [{ type: 'text', text: JSON.stringify(value) }],
  },
  async execute(_input, exec) {
    const native: Session | undefined = exec.agent?.session;
    void native;
    return { status: 'unavailable' };
  },
};
const unregisterJoin: () => void = ctx.tools.register(joinTool);
void unregisterJoin;
