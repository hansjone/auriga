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
    const { groups } = await controller.modelCatalog();
    const group = groups.find((/** @type {any} */ g) =>
      g.models.some(
        (/** @type {any} */ m) => JSON.stringify([g.id, m.id]) === value,
      ),
    );
    if (!group) throw new Error('contact model unavailable');
    const [provider, model] = JSON.parse(value);
    if (!check()) {
      controller.agents.selectForNextRequest(agent, { provider, model });
      if (!check()) throw new Error('contact model unavailable');
    }
  }
  if (!(await host.flush(id))) throw new Error('contact model not persisted');
}
