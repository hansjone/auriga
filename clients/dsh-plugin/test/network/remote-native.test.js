import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRemoteNative } from '../../src/network/remote/native.js';

const request = { sessionId: 'parent', requestId: 'target' };
const activation = { parentId: 'parent', taskId: 'task-1', roundId: 'round-1' };
const input = (id) => ({ id, source: { kind: 'user', rpcId: id } });
const text = (value) => ({ type: 'text', text: value });

function host() {
  const events = [];
  const emitter = new EventEmitter();
  const providers = new Map();
  const activations = [];
  const cancellations = [];
  const session = {
    id: 'parent',
    get seq() {
      return events.length;
    },
  };
  function append(type, data) {
    const event = { type, data };
    events.push(event);
    emitter.emit('session/event', session, event);
  }
  const agent = {
    id: session.id,
    session,
    status: 'running',
    inbox: { nextTurn: [] },
    cancel: (...args) => cancellations.push(args),
  };
  const ctx = {
    on(type, callback) {
      emitter.on(type, callback);
      return () => emitter.removeListener(type, callback);
    },
    agents: { get: (id) => (id === agent.id ? agent : undefined) },
    sessions: { get: (id) => (id === session.id ? session : undefined) },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionController: {
      async inspect() {
        return { meta: { id: session.id }, events: [...events] };
      },
    },
    subagents: {
      registerProvider(provider) {
        assert.equal(providers.has(provider.name), false);
        providers.set(provider.name, provider);
        return () => providers.delete(provider.name);
      },
      async startActivation(spec) {
        const controller = new AbortController();
        const provider = providers.get(spec.provider);
        const request = { ...spec.request, signal: controller.signal };
        const run = await provider.start(request);
        activations.push({ spec, request, provider, controller });
        return { childId: run.id, result: run.result, dispose: run.dispose };
      },
    },
  };
  function queue(inserted, removedCount = 0, outcome) {
    append('agent/inbox/spliced', {
      target: 'next-turn',
      start: 0,
      removedCount,
      inserted,
      outcome,
    });
  }
  function begin(turn, id = 'target') {
    append('turn/start', { turn });
    append('step/start', { turn, step: 1 });
    append('user/message', input(id));
  }
  function answer(turn, content, step = 1) {
    append('assistant/message', { turn, step, message: { content } });
  }
  function end(turn, kind = 'completed') {
    append('turn/end', { turn, reason: { kind } });
  }
  return {
    ctx,
    session,
    agent,
    providers,
    activations,
    cancellations,
    emitter,
    queue,
    begin,
    answer,
    append,
    end,
    native: createRemoteNative(ctx),
  };
}

test('each activation gets a local, one-use handle and all notices exclude remote output', async () => {
  const h = host();
  const run = async () => ({ status: 'completed', text: 'REMOTE_BODY' });
  const receipts = await Promise.all([
    h.native.start({ ...activation, run }),
    h.native.start({ ...activation, roundId: 'round-2', announce: false, run }),
  ]);
  assert.notEqual(receipts[0].childId, receipts[1].childId);
  assert.deepEqual(
    h.activations.map((a) => a.spec.delivery),
    ['parent', 'caller'],
  );
  assert.equal(h.providers.size, 1);
  for (const [index, { provider, spec, request }] of h.activations.entries()) {
    assert.equal(spec.request.parent, h.agent);
    assert.equal(provider.inheritsParentContext, false);
    assert.equal(provider.capabilities.outputSchema, false);
    await assert.rejects(provider.start(request), /network.unauthorized/);
    const result = await receipts[index].result;
    assert.equal(result.stopReason, 'completed');
    assert.match(result.output[0].text, new RegExp('round-' + (index + 1)));
    assert.doesNotMatch(JSON.stringify({ spec, result }), /REMOTE_BODY/);
  }
  h.native.dispose();
  h.native.dispose();
  assert.equal(h.providers.size, 0);
});

test('no call is released before DSH admission or to a replaced parent', async () => {
  const h = host();
  let calls = 0;
  const start = (extra = {}) =>
    h.native.start({
      ...activation,
      run: async () => {
        calls++;
        return { status: 'completed' };
      },
      ...extra,
    });
  await assert.rejects(
    start({ taskId: 'bad\nvalue' }),
    /network.protocol_error/,
  );
  await assert.rejects(
    start({ parentId: 'foreign' }),
    /network.local_registration_required/,
  );
  const admit = h.ctx.subagents.startActivation;
  h.ctx.subagents.startActivation = async (spec) => {
    const receipt = await admit(spec);
    await receipt.dispose();
    throw new Error('admission failed');
  };
  await assert.rejects(start(), /admission failed/);
  h.ctx.subagents.startActivation = async (spec) => {
    const receipt = await admit(spec);
    h.ctx.agents.get = () => ({ ...h.agent });
    return receipt;
  };
  await assert.rejects(start(), /network.unauthorized/);
  assert.equal(calls, 0);
});

test('interruption requests cancellation once and late results cannot replace it', async () => {
  const h = host();
  let stops = 0;
  const waiting = Promise.withResolvers();
  const receipt = await h.native.start({
    ...activation,
    run: () => waiting.promise,
    onInterrupt: async () => {
      stops++;
      throw new Error('remote failure');
    },
  });
  h.activations[0].controller.abort();
  await receipt.dispose();
  waiting.resolve({ status: 'completed', text: 'REMOTE_BODY' });
  const result = await receipt.result;
  assert.equal(stops, 1);
  assert.equal(result.stopReason, 'aborted');
  assert.doesNotMatch(JSON.stringify(result), /REMOTE_BODY|remote failure/);
});

test('provider failures are sanitized and adapter disposal does not cancel remote work', async () => {
  const h = host();
  const failed = await h.native.start({
    ...activation,
    run: async () => {
      throw new Error('REMOTE_BODY');
    },
  });
  const result = await failed.result;
  assert.equal(result.stopReason, 'error');
  assert.doesNotMatch(JSON.stringify(result), /REMOTE_BODY/);
  let stops = 0;
  const active = await h.native.start({
    ...activation,
    run: () => new Promise(() => {}),
    onInterrupt: () => stops++,
  });
  h.native.dispose();
  assert.equal((await active.result).stopReason, 'aborted');
  assert.equal(stops, 0);
  await assert.rejects(h.native.start(activation), { name: 'AbortError' });
});

test('watch observes a concurrent terminal append and shares only the final text of the owned turn', async () => {
  const h = host();
  delete h.ctx.subagents;
  h.begin(1, 'other');
  h.answer(1, [text('previous')]);
  h.end(1);
  const watched = h.native.watch(request);
  h.queue([input('target')]);
  h.append('turn/start', { turn: 2 });
  h.queue([], 1);
  h.append('step/start', { turn: 2, step: 1 });
  h.append('user/message', input('target'));
  h.append('user/message', { source: { kind: 'runtime-context' } });
  h.answer(2, [text('progress'), { type: 'tool-call' }]);
  h.append('step/start', { turn: 2, step: 2 });
  h.answer(
    2,
    [{ type: 'thinking', text: 'hidden' }, text('final'), text('ok')],
    2,
  );
  h.end(2);
  h.begin(3, 'somebody-else');
  h.answer(3, [text('private')]);
  h.end(3);
  const expected = { status: 'completed', text: 'final\nok' };
  assert.deepEqual(await watched, expected);
  assert.equal(h.emitter.eventNames().length, 0);
  h.ctx.sessions.get = () => undefined;
  assert.deepEqual(await h.native.watch(request), expected);
  await assert.rejects(
    h.native.watch({ ...request, requestId: 'missing' }),
    /network.outcome_unknown/,
  );
});

test('a claimed prompt whose model fails before user/message ends in failure', async () => {
  const h = host();
  h.queue([input('target')]);
  h.append('turn/start', { turn: 1 });
  h.queue([], 1);
  h.end(1, 'error');
  assert.deepEqual(await h.native.watch(request), { status: 'failed' });
});

test('mixed, partial or unsuccessful turns never share output', async () => {
  for (const kind of [
    'aborted',
    'error',
    'interrupted',
    'max-tokens',
    'blocked',
    'mixed',
    'tools',
    'empty',
  ]) {
    const h = host();
    h.begin(1);
    h.answer(1, [text('partial')]);
    if (kind === 'mixed') h.append('user/message', input('another'));
    if (kind === 'tools') h.answer(1, [text('draft'), { type: 'tool-call' }]);
    if (kind === 'empty') h.append('step/start', { turn: 1, step: 2 });
    h.end(1, ['mixed', 'tools', 'empty'].includes(kind) ? 'completed' : kind);
    assert.deepEqual(
      await h.native.watch(request),
      { status: kind === 'aborted' ? 'cancelled' : 'failed' },
      kind,
    );
  }
});

test('only the exact pending item is removed, with terminal evidence in the durable log', async () => {
  const h = host();
  h.begin(1, 'other');
  h.agent.inbox.nextTurn = [input('target')];
  h.agent.inbox.remove = (id) => {
    assert.equal(id, 'target');
    h.queue([], 1, 'canceled');
    return true;
  };
  h.queue(h.agent.inbox.nextTurn);
  const watched = h.native.watch(request);
  assert.equal(await h.native.interrupt(request), true);
  assert.deepEqual(await watched, { status: 'cancelled' });
  assert.deepEqual(h.cancellations, []);
});

test('interrupt fences the exact in-flight turn and preserves the remaining queue', async () => {
  const h = host();
  h.begin(1);
  assert.equal(await h.native.interrupt(request), true);
  assert.deepEqual(h.cancellations, [
    [{ kind: 'parent' }, { keepInbox: true }],
  ]);
  const racing = h.native.interrupt(request);
  h.end(1);
  h.begin(2, 'other');
  assert.equal(await racing, false);
  assert.equal(await h.native.interrupt(request), false);
  assert.equal(h.cancellations.length, 1);
});

test('mixed requests cannot be interrupted on behalf of one sender', async () => {
  const h = host();
  h.begin(1);
  h.append('user/message', input('other'));
  assert.equal(await h.native.interrupt(request), false);
  assert.deepEqual(h.cancellations, []);
});

test('watch leaves no listeners on abortion, disposal, archival or session replacement', async () => {
  for (const action of ['abort', 'dispose', 'archive', 'replace', 'detach']) {
    const h = host();
    const controller = new AbortController();
    const watched = h.native.watch({ ...request, signal: controller.signal });
    if (action === 'abort') controller.abort();
    if (action === 'dispose') h.native.dispose();
    if (action === 'archive')
      h.ctx.workspaceRegistry.archivedSessionIds.push('parent');
    if (action === 'replace') h.ctx.sessions.get = () => ({ ...h.session });
    if (action === 'detach') h.emitter.emit('session/disposed', h.session);
    await assert.rejects(watched);
    assert.deepEqual(h.emitter.eventNames(), []);
    assert.deepEqual(h.cancellations, []);
  }
});
