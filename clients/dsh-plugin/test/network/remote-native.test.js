import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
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
    sessionQuery: {
      async readSession() {
        return {
          session: { id: session.id },
          inheritedEventCount: 0,
          events: [...events],
        };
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
        const request = { ...spec, signal: controller.signal };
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
    assert.equal(spec.parent, h.agent);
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
  assert.deepEqual(await h.native.watch(request), {
    status: 'failed',
    errorCode: 'execution_failed',
  });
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
      {
        status: kind === 'aborted' ? 'cancelled' : 'failed',
        ...({
          error: { errorCode: 'execution_failed' },
          interrupted: { errorCode: 'execution_failed' },
          'max-tokens': { errorCode: 'model_limit' },
          blocked: { errorCode: 'model_blocked' },
          mixed: { errorCode: 'mixed_input' },
        }[kind] ?? {}),
      },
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

test('timeout settles only the parent wait and does not interrupt the worker', async () => {
  const h = host();
  const receipt = await h.native.start({
    ...activation,
    run: async () => ({ status: 'unknown' }),
    onInterrupt: () => assert.fail(),
  });
  const result = await receipt.result;
  assert.equal(result.stopReason, 'aborted');
  assert.match(result.output[0].text, /中断本地等待/);
});

test('hosted notice wakes the original live parent with local handles and no remote text', async () => {
  const h = host();
  delete h.ctx.subagents;
  const calls = [];
  h.agent.followup = (msg) => calls.push(['queued', msg]);
  h.agent.steer = (msg) => calls.push(['next-step', msg]);
  const notice = { ...activation, kind: 'question', text: 'REMOTE_BODY' };
  assert.equal(await h.native.notify(notice), true);
  h.agent.status = 'idle';
  assert.equal(await h.native.notify({ ...notice, kind: 'settled' }), true);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['next-step', 'queued'],
  );
  for (const [, msg] of calls) {
    assert.equal(msg.source.kind, 'auriga-remote-notice');
    assert.equal(msg.source.form, 'notice');
    assert.doesNotMatch(JSON.stringify(msg), /REMOTE_BODY/);
    assert.match(msg.content[0].text, /task-1.*round-1/);
  }
  assert.match(calls[0][1].content[0].text, /answer/);
  assert.equal(
    await h.native.notify({ ...notice, taskId: 'bad:handle' }),
    false,
  );
  await assert.rejects(
    h.native.notify({
      ...notice,
      current() {
        throw Error('revoked');
      },
    }),
    /revoked/,
  );
  assert.equal(
    await h.native.notify({
      ...notice,
      current() {
        h.ctx.workspaceRegistry.archivedSessionIds.push('parent');
      },
    }),
    false,
  );
  assert.equal(calls.length, 2);
});

test('catalog hides external children and revalidates direct continuable targets on control', async () => {
  const h = host();
  const calls = [];
  const child = {
    kind: 'child',
    id: 'local',
    label: '名称',
    parentId: 'parent',
    depth: 1,
    activity: 'running',
    mode: 'continuable',
  };
  let rows = [
    child,
    { ...child, id: 'one', mode: 'one-shot' },
    { ...child, id: 'sub', parentId: 'local', depth: 2 },
    { ...child, id: 'ex', mode: 'external' },
    { ...child, id: 'outside', parentId: 'other' },
    {
      id: 'invalid',
      kind: 'diagnostic',
      parentId: 'parent',
      reason: 'corrupt',
    },
  ];
  const api = h.ctx.subagents;
  Object.defineProperty(h.ctx, 'subagents', {
    configurable: true,
    get: () => new Proxy(api, {}),
  });
  api.listDescendants = async (id, signal) => {
    assert.equal(id, 'parent');
    signal.throwIfAborted();
    return rows;
  };
  api.sendMessage = async (...args) => {
    calls.push(args);
    return 'ok';
  };
  api.interrupt = (...args) => {
    calls.push(args);
  };
  const { native } = h;
  const list = await native.localAgents('parent');
  assert.deepEqual(
    list.map((r) => r.id),
    ['local', 'one', 'sub', 'invalid'],
  );
  assert.deepEqual(list[0], {
    id: 'local',
    name: '名称',
    status: 'running',
    canSteer: true,
    canCancel: true,
  });
  assert.equal(list[3].status, 'corrupt');
  const action = {
    sessionId: 'parent',
    agentId: 'local',
    action: 'localCancel',
  };
  for (const id of ['one', 'sub', 'ex', 'outside', 'invalid', 'parent']) {
    assert.equal(await native.localControl({ ...action, agentId: id }), false);
  }
  assert.equal(await native.localControl(action), true);
  assert.deepEqual(calls[0], ['local', { kind: 'ancestor', agent: h.agent }]);
  const send = { ...action, action: 'localSteer', text: '继续' };
  assert.equal(await native.localControl(send), true);
  assert.deepEqual(calls[1].slice(0, 3), [h.agent, 'local', [text('继续')]]);
  calls[1][3].signal.throwIfAborted();
  rows = [{ ...child, activity: 'inactive' }];
  assert.equal(await native.localControl(action), false);
  assert.equal(
    await native.localControl({
      ...send,
      current() {
        h.ctx.agents.get = () => ({ ...h.agent });
      },
    }),
    false,
  );
  h.ctx.agents.get = () => h.agent;
  rows = [];
  assert.equal(await native.localControl(send), false);
  assert.equal(calls.length, 2);
  delete h.ctx.subagents;
  assert.deepEqual(await native.localAgents('parent'), []);
});

test('progress emits only owned step numbers and fixed activity labels', async () => {
  const h = host();
  const progress = [];
  const result = h.native.watch({
    ...request,
    onProgress: (value) => {
      progress.push(value);
      throw Error('offline');
    },
  });
  h.begin(1, 'other');
  await tick();
  assert.equal(progress.length, 0);
  h.end(1);
  h.begin(2);
  await tick();
  h.answer(2, [
    text('private'),
    { type: 'tool-call', name: 'private tool', arguments: 'private' },
  ]);
  await tick();
  h.append('step/start', { turn: 2, step: 2 });
  await tick();
  h.answer(2, [text('ok')], 2);
  h.end(2);
  assert.deepEqual(await result, { status: 'completed', text: 'ok' });
  assert.deepEqual(progress, [
    '第 1 步 · 正在处理',
    '第 1 步 · 正在调用工具',
    '第 2 步 · 正在处理',
  ]);
  assert.deepEqual(h.emitter.eventNames(), []);
});

test('machine error codes are classified without exposing exception detail or guessing the cause of 404', async () => {
  for (const [code, status, errorCode] of [
    ['MODEL_ROUTE_NOT_FOUND', undefined, 'model_route_not_found'],
    ['MODEL_NOT_FOUND', undefined, 'model_unavailable'],
    ['SERVER', undefined, 'model_request_failed'],
    ['UNKNOWN', 404, 'model_request_failed'],
    ['QUOTA', undefined, 'model_limit'],
    ['EMPTY_RESPONSE', undefined, 'empty_result'],
    ['UNKNOWN', undefined, 'execution_failed'],
  ]) {
    const h = host();
    h.begin(1);
    h.append('turn/end', {
      turn: 1,
      reason: {
        kind: 'error',
        error: { code, status, message: 'private', requestId: 'private' },
      },
    });
    assert.deepEqual(await h.native.watch(request), {
      status: 'failed',
      errorCode,
    });
  }
});

function steeringHost() {
  const h = host();
  const pending = (h.agent.inbox.nextStep = []);
  h.agent.ctx = h.ctx;
  h.agent.inject = (message) => {
    h.append('agent/inbox/spliced', {
      target: 'next-step',
      start: pending.length,
      removedCount: 0,
      inserted: [message],
    });
    pending.push(message);
  };
  h.agent.inbox.remove = (id) => {
    const start = pending.findIndex((m) => m.id === id);
    if (start < 0) return false;
    pending.splice(start, 1);
    h.append('agent/inbox/spliced', {
      target: 'next-step',
      start,
      removedCount: 1,
      inserted: [],
      outcome: 'canceled',
    });
    return true;
  };
  h.claim = async (turn, extra = []) => {
    const messages = [...pending.splice(0), ...extra];
    h.append('agent/inbox/spliced', {
      target: 'next-step',
      start: 0,
      removedCount: messages.length,
      inserted: [],
    });
    const payload = {
      agent: h.agent,
      messages,
      turn,
      step: 2,
      signal: new AbortController().signal,
    };
    const next = h.emitter.listeners('agent/pre-step').reduceRight(
      (next, callback) => () => callback(payload, next),
      async () => ({ kind: 'enter', messages }),
    );
    return (await next()).messages;
  };
  return h;
}
test('running steering is admitted at the intended step with durable attribution only for that round', async () => {
  const h = steeringHost();
  assert.equal(await h.native.isCurrent(request), false);
  h.begin(1);
  assert.equal(await h.native.isCurrent(request), true);
  for (const value of ['第一条', '第二条'])
    assert.equal(await h.native.steer({ ...request, text: value }), true);
  assert.doesNotMatch(JSON.stringify(h.agent.inbox.nextStep), /第一条|第二条/);
  const messages = await h.claim(1);
  assert.match(messages[0].content[0].text, /第一条/);
  assert.match(messages[1].content[0].text, /第二条/);
  h.append('step/start', { turn: 1, step: 2 });
  for (const msg of messages) {
    assert.equal(msg.source.kind, 'auriga-remote-steer');
    assert.equal(msg.source.requestId, 'target');
    h.append('user/message', msg);
  }
  assert.equal(await h.native.isCurrent(request), true);
  h.answer(1, [text('verified')], 2);
  h.end(1);
  assert.equal(await h.native.isCurrent(request), false);
  assert.deepEqual(await h.native.watch(request), {
    status: 'completed',
    text: 'verified',
  });
  assert.deepEqual(h.emitter.eventNames(), []);
});
test('steering cannot cross turns, revocation, mixed inputs, disposal or a racing cancellation', async () => {
  for (const mode of [
    'turn',
    'revoked',
    'mixed',
    'disposed',
    'end',
    'race',
    'pending',
  ]) {
    const h = steeringHost();
    if (mode === 'pending') h.queue([input('target')]);
    else h.begin(1);
    let revoked = false;
    const pending = h.native.steer({
      ...request,
      text: 'private',
      current() {
        if (revoked) throw Error('stop');
      },
    });
    if (mode === 'race') {
      h.end(1);
      h.begin(2, 'other');
    }
    if (mode === 'race' || mode === 'pending') {
      assert.equal(await pending, false);
      continue;
    }
    assert.equal(await pending, true);
    if (mode === 'revoked') revoked = true;
    if (mode === 'disposed') h.native.dispose();
    if (mode === 'end') h.end(1, 'aborted');
    if (['disposed', 'end'].includes(mode)) {
      await tick();
      assert.deepEqual(h.agent.inbox.nextStep, []);
    } else {
      const messages = await h.claim(
        mode === 'turn' ? 2 : 1,
        mode === 'mixed' ? [input('other')] : [],
      );
      assert.doesNotMatch(JSON.stringify(messages), /private/);
    }
    assert.deepEqual(h.emitter.eventNames(), []);
  }
});

test('hosted wake queues its own isolated followup, never mixing in a busy worker', async () => {
  const h = host();
  let message;
  h.agent.followup = (m) => {
    message = m;
  };
  h.agent.steer = () => assert.fail();
  h.begin(1);
  assert.equal(
    await h.native.notify({ ...activation, kind: 'completed', queue: true }),
    true,
  );
  assert.equal(message.source.kind, 'auriga-remote-notice');
  h.append('user/message', message);
  h.answer(1, [text('mixed private')]);
  h.end(1);
  assert.deepEqual(await h.native.watch(request), {
    status: 'failed',
    errorCode: 'mixed_input',
  });
});

function hostContext() {
  const entry = { name: 'fixture', description: 'private catalog' };
  const reading = { name: 'time-context', text: 'private clock' };
  return [
    { source: { kind: 'runtime-context' } },
    {
      source: { kind: 'skill-catalog', form: 'catalog', entries: [entry] },
      content: [text('private catalog')],
    },
    {
      source: { kind: 'time-context', form: 'snapshot', sections: [reading] },
      content: [
        text('<system-reminder>\n' + reading.text + '\n</system-reminder>'),
      ],
    },
  ];
}
test('0.3 skill and time pre-step context preserve a single worker request and steering', async () => {
  const h = steeringHost();
  h.queue([input('target')]);
  h.append('turn/start', { turn: 1 });
  h.queue([], 1);
  h.append('step/start', { turn: 1, step: 1 });
  h.append('user/message', input('target'));
  for (const context of hostContext()) h.append('user/message', context);
  assert.equal(await h.native.isCurrent(request), true);
  assert.equal(await h.native.steer({ ...request, text: 'adjust' }), true);
  const contexts = hostContext();
  contexts[1].source.update = true;
  contexts[1].source.incomplete = true;
  contexts[1].source.entries = [];
  h.agent.ctx.on('agent/pre-step', async (_input, next) => {
    const decision = await next();
    return { ...decision, messages: [...decision.messages, ...contexts] };
  });
  const messages = await h.claim(1);
  assert.match(messages[0].content[0].text, /adjust/);
  h.append('step/start', { turn: 1, step: 2 });
  for (const msg of messages) h.append('user/message', msg);
  assert.equal(await h.native.isCurrent(request), true);
  h.answer(1, [text('ok')], 2);
  h.end(1);
  assert.deepEqual(await h.native.watch(request), {
    status: 'completed',
    text: 'ok',
  });
});
test('context allowlist never admits other inputs, malformed producer metadata or a queued catalog', async () => {
  const [, catalog, clock] = hostContext();
  for (const source of [
    { kind: 'user', rpcId: 'other' },
    { kind: 'other', form: 'snapshot' },
    { kind: 'agent-message', form: 'relay' },
    { ...catalog.source, form: 'notice' },
    { ...catalog.source, rpcId: 'other' },
    { ...catalog.source, entries: [{ name: 'invalid' }] },
    { ...clock.source, sections: [{ name: 'other', text: 'private clock' }] },
    { ...clock.source, form: 'relay' },
    { ...clock.source, senderSessionId: 'other' },
    {
      ...clock.source,
      sections: [{ name: 'time-context', text: 'mismatched' }],
    },
  ]) {
    const h = steeringHost();
    h.begin(1);
    h.append('user/message', { source, content: clock.content });
    assert.equal(await h.native.isCurrent(request), false);
    assert.equal(await h.native.steer({ ...request, text: 'adjust' }), false);
    h.answer(1, [text('private')]);
    h.end(1);
    assert.deepEqual(await h.native.watch(request), {
      status: 'failed',
      errorCode: 'mixed_input',
    });
  }
  const h = steeringHost();
  h.begin(1);
  h.agent.inject(catalog);
  await h.claim(1);
  assert.equal(await h.native.isCurrent(request), false);
});
test('仅授权的回送函数可填充原生结果，失效父会话不再读取数据', async () => {
  const h = host();
  const data = 'bounded delivery';
  const ok = await h.native.start({
    ...activation,
    run: async () => ({ status: 'completed', delivery: () => data }),
  });
  assert.equal((await ok.result).output[0].text, data);
  assert.doesNotMatch(
    JSON.stringify(h.activations[0].spec),
    /bounded delivery/,
  );
  let notify;
  h.agent.followup = (msg) => {
    notify = msg;
  };
  await h.native.notify({
    ...activation,
    queue: true,
    kind: 'completed',
    delivery: () => data,
  });
  assert.equal(notify.content[0].text, data);
  assert.doesNotMatch(JSON.stringify(notify.source), /bounded delivery/);
  let read = false;
  const gone = await h.native.start({
    ...activation,
    run: async () => {
      h.ctx.workspaceRegistry.archivedSessionIds.push('parent');
      return {
        status: 'completed',
        delivery: () => {
          read = true;
          return data;
        },
      };
    },
  });
  assert.equal((await gone.result).stopReason, 'aborted');
  assert.equal(read, false);
  h.native.dispose();
});
