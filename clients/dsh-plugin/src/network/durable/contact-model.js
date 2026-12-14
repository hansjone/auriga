/** Legacy free text never selected a model. Resolve before assignment so
 * a removed model cannot leave a bound contact waiting for a receipt.
 * @param {any} ctx @param {string|undefined} value */
export async function resolveContactModel(ctx, value) {
  if (!value) return;
  let timer;
  try {
    const pair = JSON.parse(value);
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !pair.every((v) => typeof v === 'string' && v.trim()) ||
      JSON.stringify(pair) !== value
    )
      return;
    const controller = ctx.sessionController;
    if (typeof controller.agents?.selectForNextRequest !== 'function') return;
    const { groups } = await Promise.race([
      controller.modelCatalog(),
      new Promise((_, reject) => {
        timer = setTimeout(reject, 4000);
      }),
    ]);
    if (
      groups.some(
        (/** @type {any} */ g) =>
          g.id === pair[0] &&
          g.models.some((/** @type {any} */ m) => m.id === pair[1]),
      )
    )
      return value;
  } catch {
    // Missing directory or a legacy text value uses the host default.
  } finally {
    clearTimeout(timer);
  }
}

/** rc.3 sessionController.selectModel also saves a process-wide default.
 * Use its session-only operation, never the global setter. A replay must
 * preserve a subsequent manual switch or an already started conversation.
 * @param {any} ctx @param {any} host @param {any} binding @param {string} value @param {()=>void} current */
export async function applyContactModel(ctx, host, binding, value, current) {
  const id = binding.hostSessionId;
  const controller = ctx.sessionController;
  const { agent, error } = await controller.resolveAgent(id);
  if (error || !agent) throw new Error('contact agent unavailable');
  const check = () => {
    current();
    if (
      agent.id !== id ||
      ctx.agents.get(id) !== agent ||
      ctx.sessions.get(id) !== agent.session ||
      agent.session.header.cwd !== binding.cwd ||
      ctx.workspaceRegistry.archivedSessionIds.includes(id)
    )
      throw new Error('contact session unavailable');
    const state = ctx.sessionProjections.stateOf(
      agent.session,
      'modelSelection',
    );
    if (!state) throw new Error('contact model unavailable');
    return state.pending || state.lastUsed;
  };
  if (!check()) {
    const [provider, model] = JSON.parse(value);
    controller.agents.selectForNextRequest(agent, { provider, model });
    if (!check()) throw new Error('contact model unavailable');
  }
  if (!(await host.flush(id))) throw new Error('contact model not persisted');
}
