import assert from 'node:assert/strict';

// Public 0.3 tool graph. No listener, profile or persistent Session is started.
export async function mountNativeTools(ctx, load) {
  for (const name of [
    'dsh-session-data-persisted',
    'dsh-session-projection',
    'dsh-system-prompt',
    'dsh-tools',
    'dsh-tool-registry-native',
  ]) {
    const module = await load(name);
    await ctx.plugin(module.default ?? module, {});
  }
}

export async function executeOne(
  tools,
  { callId, name, arguments: args, agent, signal },
) {
  const { results } = await tools.execute({
    calls: [
      { type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) },
    ],
    agent,
    signal,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].callId, callId);
  return results[0].result;
}
