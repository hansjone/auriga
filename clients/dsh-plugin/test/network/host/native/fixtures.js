// Contract fixture, not an OS isolation or installed-host compatibility proof.
export function fixture() {
  const stored = new Map();
  const coldInbox = new Map();
  const agents = new Map();
  const sessions = new Map();
  const presets = new Map();
  const calls = [];
  const archivedSessionIds = [];
  const state = {
    available: true,
    durable: true,
    flush: true,
    flushError: false,
  };
  function attach(id) {
    const record = stored.get(id);
    const session = {
      id,
      header: record.meta,
    };
    const agent = { id, session, inbox: { nextTurn: [], nextStep: [] } };
    sessions.set(id, session);
    if (!presets.has(id)) presets.set(id, record.meta.agentPreset);
    agents.set(id, agent);
    return agent;
  }
  function seed(id = 'session-a', meta = {}) {
    stored.set(id, {
      meta: { id, cwd: '/work/project', ...meta },
      events: [],
    });
  }
  const ctx = {
    agents: { get: (id) => agents.get(id) },
    sessionProjections: {
      getProjections: (session) => ({
        values: { agentPreset: presets.get(session.id) },
      }),
    },
    sessions: {
      get: (id) => sessions.get(id),
      async flush(session) {
        calls.push(['flush', session.id]);
        if (state.flushError) throw new Error('private path');
        return state.flush;
      },
    },
    workspaceRegistry: { archivedSessionIds },
    agentPresets: {
      async resolve(id) {
        calls.push(['preset', id]);
        if (id === 'missing') throw new Error('missing');
        return {
          id: id ?? 'standard',
          broken: id === 'broken' ? 'bad preset' : undefined,
        };
      },
    },
    sessionPersistence: {
      async open(id) {
        const record = stored.get(id);
        return {
          header: record.meta,
          read: async () => ({ events: record.events }),
          close: async () => {},
        };
      },
      identity: Symbol('persistence'),
      async flush() {
        calls.push(['persistence-flush']);
        if (state.flushError) throw new Error('private');
      },
      async stat(id) {
        const record = stored.get(id);
        return record && { header: record.meta };
      },
    },
    sessionQuery: {
      async readSession(id) {
        calls.push(['inspect', id]);
        if (!stored.has(id))
          throw Object.assign(new Error(), {
            code: 'SESSION_QUERY_SESSION_NOT_FOUND',
          });
        const { meta, events, inheritedEventCount = 0 } = stored.get(id);
        return { session: meta, events, inheritedEventCount };
      },
    },
    sessionController: {
      async projections({ sessionId }) {
        return {
          asOfSeq: 0,
          values: {
            inbox: coldInbox.get(sessionId) ?? {
              'next-turn': [],
              'next-step': [],
            },
          },
        };
      },
      async resolveAgent(id) {
        calls.push(['resume', id]);
        return { agent: agents.get(id) ?? attach(id) };
      },
      async create(input) {
        calls.push(['create', input]);
        seed(input.sessionId, {
          cwd: input.cwd,
          agentPreset: input.agentPreset,
        });
        attach(input.sessionId);
        return { sessionId: input.sessionId, agentPreset: input.agentPreset };
      },
      async prompt(input, signal) {
        calls.push(['prompt', input, signal]);
        if (!agents.has(input.sessionId)) attach(input.sessionId);
        agents.get(input.sessionId).inbox.nextTurn.push({
          source: { kind: 'user', rpcId: input.requestId },
        });
        return { accepted: true };
      },
    },
  };
  const security = {
    async assertReady() {
      if (!state.available) throw new Error('unavailable');
    },
    async assertDurableProvider(provider, id) {
      if (
        !state.durable ||
        provider !== ctx.sessionPersistence ||
        !stored.has(id)
      )
        throw new Error('not durable');
    },
  };
  seed();
  return {
    ctx,
    security,
    state,
    calls,
    stored,
    coldInbox,
    agents,
    sessions,
    presets,
    attach,
    seed,
    archivedSessionIds,
  };
}
