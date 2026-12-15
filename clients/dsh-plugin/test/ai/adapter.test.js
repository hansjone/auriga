import { createBroker } from '../../src/local/broker.js';
import { brokerFixture } from '../broker-fixture.js';
import { responseBroker } from './response-broker.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { createAurigaAdapter } from '../../src/ai/index.js';
import { EVENT_LIMIT, TOTAL_LIMIT } from '../../src/ai/transport.js';
import { getEventListeners } from 'node:events';

// Transport tests only; real public API/registry/type checks live in public-api.test.js.
export const hostApi = {
  LlmAdapter: class {
    prepareCall() {}
    imageRequestPricing() {}
  },
  attributionHeaders: () => ({ 'user-agent': 'test-harness' }),
  resolveRetryPolicy: (policy) => policy,
  ToolCallId: (id) => id,
};
export const options = () => ({
  provider: 'auriga',
  model: 'team-model',
  maxTokens: 8,
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'private prompt' }] },
  ],
});
export const packet = (delta = {}, finish_reason = null, usage) => ({
  id: 'test-response',
  object: 'chat.completion.chunk',
  model: 'team-model',
  created: 1,
  choices: [{ index: 0, delta, finish_reason }],
  ...(usage ? { usage } : {}),
});
export const sse = (events, size = 7) => {
  const bytes = Buffer.from(
    events
      .map(
        (value) =>
          `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`,
      )
      .join(''),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += size)
          controller.enqueue(bytes.subarray(i, i + size));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
};
export const setup = (respond, extra = {}) => {
  const revoked = new AbortController();
  const broker = responseBroker(respond, {
    signal: revoked.signal,
    expiresAt: extra.expiresAt,
    before: extra.beforeCall,
  });
  return {
    revoked,
    broker,
    adapter: createAurigaAdapter({
      hostApi,
      apiBase: 'https://gateway.example.com',
      broker,
      modelLimits: { 'team-model': { maxOutputTokens: 32, tools: true } },
      ...extra,
    }),
  };
};
const collect = async (adapter, input = options()) =>
  Array.fromAsync(adapter.stream(input));

test('SSE: byte fragmentation UTF-8, usage, terminal ordering and transport whitelist', async () => {
  let posts = 0;
  const { adapter } = setup(async (operation, input) => {
    posts++;
    assert.equal(operation, 'createAiChatCompletionStream');
    assert.deepEqual(Object.keys(input), ['body']);
    assert.equal(input.body.n, undefined);
    assert.equal(input.headers, undefined);
    return sse(
      [
        packet({ content: '你好🌏' }),
        packet({}, 'stop', {
          prompt_tokens: 3,
          completion_tokens: 2,
          total_tokens: 5,
        }),
        '[DONE]',
      ],
      1,
    );
  });
  const chunks = await collect(adapter);
  assert.equal(chunks.find((c) => c.type === 'text-delta').text, '你好🌏');
  assert.equal(chunks.at(-2).type, 'usage');
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } });
  assert.equal(posts, 1);
});

test('SSE: missing DONE and in-stream AiError never report success', async () => {
  for (const events of [
    [packet({}, 'stop')],
    [
      packet({ content: 'partial' }),
      {
        error: {
          code: 'ai.stream_interrupted',
          message: 'private prompt test-only-token',
          type: 'gateway',
        },
        requestId: 'opaque',
      },
    ],
  ]) {
    const { adapter } = setup(async () => sse(events));
    const chunks = await collect(adapter);
    assert.equal(chunks.at(-1).reason.kind, 'error');
    assert.doesNotMatch(
      JSON.stringify(chunks.at(-1)),
      /private prompt|test-only-token/,
    );
  }
});

test('SSE: tools map name/arguments increments and close only complete calls', async () => {
  const { adapter } = setup(async () =>
    sse([
      packet({
        tool_calls: [
          {
            index: 0,
            id: 'call-1',
            type: 'function',
            function: { name: 'look', arguments: '{"q":' },
          },
        ],
      }),
      packet({
        tool_calls: [{ index: 0, function: { name: 'up', arguments: '1}' } }],
      }),
      packet({}, 'tool_calls'),
      '[DONE]',
    ]),
  );
  const chunks = await collect(adapter);
  assert.deepEqual(chunks.find((c) => c.type === 'block-end').block, {
    type: 'tool-call',
    id: 'call-1',
    name: 'lookup',
    arguments: '{"q":1}',
  });
  assert.deepEqual(
    chunks.filter((c) => c.type === 'tool-call-delta').map((c) => c.name),
    ['look', 'lookup'],
  );
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls');
});

test('HTTP: 401, exceptions and transport failures are sanitized and never retried', async () => {
  for (const status of [401, 429, 503]) {
    let posts = 0;
    const { adapter } = setup(async () => {
      posts++;
      return new Response('private prompt test-only-token', { status });
    });
    const chunks = await collect(adapter);
    assert.equal(posts, 1);
    assert.equal(chunks.at(-1).reason.kind, 'error');
    assert.doesNotMatch(
      JSON.stringify(chunks),
      /private prompt|test-only-token/,
    );
    assert.equal(adapter.providerRetryPolicy('auriga').maxRetries, 0);
  }
});

test('JSON: visible text, tool calls, authoritative usage and length finish', async () => {
  const { adapter } = setup(
    async () =>
      new Response(
        JSON.stringify({
          id: 'response',
          object: 'chat.completion',
          model: 'team-model',
          created: 1,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'result' },
              finish_reason: 'length',
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 4, total_tokens: 4 },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    { responseMode: 'json' },
  );
  const chunks = await collect(adapter);
  assert.deepEqual(chunks.at(-2), {
    type: 'usage',
    usage: { inputTokens: 0, outputTokens: 4, totalTokens: 4 },
  });
  assert.equal(chunks.at(-1).reason.kind, 'max-tokens');
});

test('catalog: only authorized ids, no invented capacities, costs or quotas', async () => {
  let gets = 0;
  const { adapter } = setup(async (operation, input) => {
    gets++;
    assert.equal(operation, 'listAiModels');
    assert.deepEqual(input, {});
    return new Response(
      JSON.stringify({
        object: 'list',
        data: [
          { id: 'team-model', object: 'model', created: 1, owned_by: 'auriga' },
        ],
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  assert.deepEqual(await adapter.listModels('auriga'), [
    { provider: 'auriga', id: 'team-model', name: 'team-model' },
  ]);
  assert.deepEqual(await adapter.resolveModel('auriga', 'unknown'), {
    provider: 'auriga',
    id: 'unknown',
    name: 'unknown',
  });
  assert.equal(gets, 1);
  assert.throws(() => adapter.providerInfo('other'), { code: 'NO_ADAPTER' });
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    adapter.resolveModel('auriga', 'team-model', aborted.signal),
    { code: 'ABORTED' },
  );
});

test('missing, signed out, revoked and expired shell authority reject before fixed business calls', async () => {
  let posts = 0;
  for (const snapshot of [
    undefined,
    { state: 'signed_out' },
    { state: 'revoked' },
    {
      state: 'authenticated',
      expiresAt: new Date(Date.now() - 1).toISOString(),
    },
  ]) {
    const broker = responseBroker(
      async () => {
        posts++;
        throw Error('must not call');
      },
      { expiresAt: Date.now() - 1 },
    );
    broker.state.current = () => snapshot;
    const { adapter } = setup(async () => assert.fail('unexpected peer'), {
      broker,
    });
    assert.equal((await collect(adapter)).at(-1).reason.failure.code, 'AUTH');
    await assert.rejects(adapter.listModels('auriga'));
    adapter.dispose();
  }
  const { adapter } = setup(async () => {
    posts++;
    throw Error('must not call');
  });
  assert.equal(
    (
      await collect(adapter, { ...options(), url: 'https://other.example.com' })
    ).at(-1).reason.kind,
    'error',
  );
  assert.equal(posts, 0);
  adapter.dispose();
  assert.throws(() => createAurigaAdapter({}), { code: 'NO_ADAPTER' });
  for (const apiBase of [
    'https://example.com/ai/v1',
    'https://user:pass@example.com',
    'https://example.com/?x=1',
    'file:///etc/passwd',
  ])
    assert.throws(() => setup(async () => {}, { apiBase }), {
      code: 'NO_ADAPTER',
    });
});

test('cancel/revoke/dispose: stalled read is interrupted and body cancelled once', async () => {
  for (const kind of ['caller', 'revocation', 'dispose', 'consumer']) {
    let cancelled = 0,
      posts = 0;
    const caller = new AbortController();
    const { adapter, revoked } = setup(async () => {
      posts++;

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              Buffer.from(
                `data: ${JSON.stringify(packet({ content: 'partial' }))}\n\n`,
              ),
            );
          },
          cancel() {
            cancelled++;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const stream = adapter.stream({ ...options(), signal: caller.signal });
    assert.equal((await stream.next()).value.type, 'block-start');
    assert.equal((await stream.next()).value.type, 'text-delta');
    if (kind === 'consumer') {
      await stream.return();
    } else {
      const pending = stream.next();
      if (kind === 'caller') caller.abort();
      else if (kind === 'revocation') revoked.abort();
      else adapter.dispose();
      const terminal = (await pending).value;
      assert.equal(
        terminal.reason.kind,
        kind === 'revocation' ? 'error' : 'aborted',
      );
      assert.equal((await stream.next()).done, true);
    }
    assert.equal(cancelled, 1);
    assert.equal(posts, 1);
  }
});

test('snapshot expiry cancels a paused stream without reporting success', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  let cancelled = 0;
  const { adapter } = setup(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              Buffer.from(
                'data: ' +
                  JSON.stringify(packet({ content: 'partial' })) +
                  '\n\n',
              ),
            );
          },
          cancel() {
            cancelled++;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    { expiresAt: 100100 },
  );
  const stream = adapter.stream(options());
  await stream.next();
  t.mock.timers.tick(101);
  assert.equal((await stream.next()).value.reason.failure.code, 'AUTH');
  assert.equal(cancelled, 1);
  await stream.return();
  adapter.dispose();
});

test('cancel: broker/fetch that ignore signal settle promptly; late body is closed', async () => {
  for (const stage of ['broker', 'fetch']) {
    const caller = new AbortController();
    let entered, release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const stalled = new Promise((resolve) => {
      release = resolve;
    });
    let cancelled = 0;
    const bodyCancelled = Promise.withResolvers();
    const { adapter } = setup(
      async () => {
        entered();
        return stalled;
      },
      stage === 'broker'
        ? {
            beforeCall: async () => {
              entered();
              return stalled;
            },
          }
        : {},
    );
    const stream = adapter.stream({ ...options(), signal: caller.signal });
    const pending = stream.next();
    await started;
    caller.abort();
    assert.equal((await pending).value.reason.kind, 'aborted');
    await stream.next();
    if (stage === 'fetch') {
      release(
        new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
              bodyCancelled.resolve();
            },
          }),
        ),
      );
      await bodyCancelled.promise;
      assert.equal(cancelled, 1);
    } else release(null);
  }
});

test('timeouts: first byte read closes without POST replay', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const { adapter } = setup(async () => {
    entered();
    return new Response(new ReadableStream({}), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const stream = adapter.stream(options());
  const pending = stream.next();
  await started;
  // Advance microtasks until the read begins, without a wall-clock wait.
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.mock.timers.tick(30001);
  assert.equal((await pending).value.reason.failure.code, 'TIMEOUT');
  await stream.next();
});

test('SSE: malformed, extra choices, incomplete tools, inconsistent usage and provider exceptions fail closed', async () => {
  const invalid = [
    ['{bad json', '[DONE]'],
    [packet({ content: 'x' }), '[DONE]'],
    [
      {
        ...packet({}, 'stop'),
        choices: [packet().choices[0], packet().choices[0]],
      },
      '[DONE]',
    ],
    [
      packet(
        {
          tool_calls: [{ index: 0, function: { name: 'x', arguments: '{}' } }],
        },
        'tool_calls',
      ),
      '[DONE]',
    ],
    [
      packet(
        {
          tool_calls: [
            { index: 0, id: 'call', function: { name: 'x', arguments: '{' } },
          ],
        },
        'tool_calls',
      ),
      '[DONE]',
    ],
    [
      packet({ content: 'x' }, 'stop', {
        prompt_tokens: 1,
        completion_tokens: 1,
        total_tokens: 3,
      }),
      '[DONE]',
    ],
    [packet({ content: 'x', reasoning_content: 42 }, 'stop'), '[DONE]'],
    [packet({}, 'unknown-finish'), '[DONE]'],
    [{ ...packet({}, 'stop'), model: 'wrong' }, '[DONE]'],
  ];
  for (const events of invalid) {
    const { adapter } = setup(async () => sse(events, 13));
    const chunks = await collect(adapter);
    assert.equal(chunks.at(-1).reason.kind, 'error');
    assert.equal(chunks.filter((chunk) => chunk.type === 'finish').length, 1);
  }
  const { adapter } = setup(async () => {
    throw new Error('test-only-token private prompt');
  });
  assert.doesNotMatch(
    JSON.stringify(await collect(adapter)),
    /test-only-token|private prompt/,
  );
});

test('SSE: invalid UTF-8, unterminated DONE, disconnect and response content-type cancel body', async () => {
  for (const body of [
    Buffer.from([100, 97, 116, 97, 58, 32, 0xff, 10, 10]),
    Buffer.from(`data: ${JSON.stringify(packet({}, 'stop'))}\n\ndata: [DONE]`),
    new ReadableStream({
      start(controller) {
        controller.error(new Error('private upstream'));
      },
    }),
  ]) {
    const { adapter } = setup(
      async () =>
        new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    assert.equal((await collect(adapter)).at(-1).reason.kind, 'error');
  }
  let cancelled = 0;
  const { adapter } = setup(
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled++;
          },
        }),
        { headers: { 'content-type': 'text/html' } },
      ),
  );
  assert.equal((await collect(adapter)).at(-1).reason.kind, 'error');
  assert.equal(cancelled, 1);
});

test('SSE: event and total byte budgets are bounded; unknown usage is omitted', async () => {
  for (const raw of [
    `:${'x'.repeat(EVENT_LIMIT)}\n\n`,
    `:${'x'.repeat(EVENT_LIMIT - 4)}\r\n\r\n`,
    Array.from(
      { length: Math.ceil(TOTAL_LIMIT / 131072) + 1 },
      () => `:${'x'.repeat(131068)}\n\n`,
    ).join(''),
  ]) {
    const { adapter } = setup(
      async () =>
        new Response(
          Buffer.from(
            `${raw}data: ${JSON.stringify(packet({}, 'stop'))}\n\ndata: [DONE]\n\n`,
          ),
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
    );
    assert.equal((await collect(adapter)).at(-1).reason.kind, 'error');
  }
  const raw = `:${'x'.repeat(EVENT_LIMIT - 5)}\r\n\r\ndata: ${JSON.stringify(packet({ content: 'ok' }, 'stop'))}\r\n\r\ndata: [DONE]\r\n\r\n`;
  const { adapter } = setup(
    async () =>
      new Response(raw, { headers: { 'content-type': 'text/event-stream' } }),
  );
  const chunks = await collect(adapter);
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  assert.equal(
    chunks.some((c) => c.type === 'usage'),
    false,
  );
});

test('SSE: CR-only, multiline data and LF boundary fragmentation', async () => {
  const raw = `data: ${JSON.stringify(packet({ content: '你好' }, 'stop')).replace(',"object"', ',\rdata: "object"')}\r\rdata: [DONE]\r\r`;
  const { adapter } = setup(
    async () =>
      new Response(raw, { headers: { 'content-type': 'text/event-stream' } }),
  );
  assert.equal((await collect(adapter)).at(-1).reason.kind, 'stop');
});

test('JSON: function tool result, malformed response and missing usage', async () => {
  const result = {
    id: 'response',
    object: 'chat.completion',
    model: 'team-model',
    created: 1,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'lookup', arguments: '{}' },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  };
  const { adapter } = setup(
    async () =>
      new Response(JSON.stringify(result), {
        headers: { 'content-type': 'application/json' },
      }),
    { responseMode: 'json' },
  );
  const chunks = await collect(adapter);
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls');
  assert.equal(
    chunks.find((chunk) => chunk.type === 'block-end').block.name,
    'lookup',
  );
  for (const body of [
    { ...result, usage: undefined },
    { ...result, choices: [] },
    { ...result, unknown: true },
    {
      ...result,
      choices: [
        {
          ...result.choices[0],
          message: {
            ...result.choices[0].message,
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'lookup', arguments: '{' },
              },
            ],
          },
        },
      ],
    },
  ]) {
    const { adapter: invalid } = setup(
      async () =>
        new Response(JSON.stringify(body), {
          headers: { 'content-type': 'application/json' },
        }),
      { responseMode: 'json' },
    );
    assert.equal((await collect(invalid)).at(-1).reason.kind, 'error');
  }
});

test('failure/finish: close body and remove abort listeners before terminal is observed', async () => {
  for (const bad of [false, true]) {
    let cancelled = 0;
    const caller = new AbortController();
    const { adapter, revoked } = setup(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                Buffer.from(
                  bad
                    ? 'data: {broken}\n\n'
                    : `data: ${JSON.stringify(packet({}, 'stop'))}\n\ndata: [DONE]\n\n`,
                ),
              );
            },
            cancel() {
              cancelled++;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const stream = adapter.stream({ ...options(), signal: caller.signal });
    const terminal = (await stream.next()).value;
    assert.equal(terminal.type, 'finish');
    assert.equal(terminal.reason.kind, bad ? 'error' : 'stop');
    assert.equal(cancelled, 1);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    assert.equal(
      getEventListeners(revoked.signal, 'abort').length,
      1,
      'one adapter lifetime subscription remains',
    );
    adapter.dispose();
    assert.equal(getEventListeners(revoked.signal, 'abort').length, 0);
    await stream.return();
  }
});

test('snapshot wall clock expiry fences buffered chunks before a delayed timer callback', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { adapter } = setup(
    async () => sse([packet({ content: 'hello' }, 'stop'), '[DONE]']),
    { expiresAt: 100100 },
  );
  const stream = adapter.stream(options());
  await stream.next();
  t.mock.timers.setTime(100101);
  assert.equal((await stream.next()).value.reason.failure.code, 'AUTH');
  await stream.return();
  adapter.dispose();
});

test('byte budgets: fragmented oversized event and cumulative bounded events fail and cancel', async () => {
  for (const type of ['event', 'total']) {
    let cancelled = 0,
      generated = 0;
    const block =
      type === 'event'
        ? `:${'x'.repeat(131070)}`
        : `:${'x'.repeat(131068)}\n\n`;
    const { adapter } = setup(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              generated++;
              controller.enqueue(Buffer.from(block));
            },
            cancel() {
              cancelled++;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    assert.equal((await collect(adapter)).at(-1).reason.kind, 'error');
    assert.equal(cancelled, 1);
    assert.ok(generated <= (type === 'event' ? 4 : 67));
  }
});

test('invalid broker redirect and foreign URL outputs fail producer validation before a stream opens', async (t) => {
  for (const output of [
    {
      statusCode: 302,
      headers: { location: 'https://other.example.com' },
      body: {},
    },
    { statusCode: 200, url: 'https://other.example.com', body: {} },
  ]) {
    const connection = brokerFixture(),
      original = connection.ipc.call.bind(connection.ipc);
    let calls = 0;
    connection.ipc.call = async (message) => {
      if (!message.call) return original(message);
      calls++;
      return {
        requestId: message.requestId,
        operation: message.call.operation,
        output,
      };
    };
    const broker = await createBroker(connection);
    t.after(() => broker.close());
    const { adapter } = setup(() => assert.fail('no direct peer'), { broker });
    assert.equal((await collect(adapter)).at(-1).reason.kind, 'error');
    assert.equal(calls, 1);
    adapter.dispose();
  }
});

test('each generation uses one fixed operation and never passes credentials or headers', async () => {
  const calls = [];
  const { adapter } = setup(async (operation, input) => {
    calls.push({ operation, input });
    return sse([packet({}, 'stop'), '[DONE]']);
  });
  for (let i = 0; i < 2; i++)
    assert.equal((await collect(adapter)).at(-1).reason.kind, 'stop');
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      (c) =>
        c.operation === 'createAiChatCompletionStream' &&
        Object.keys(c.input).join(',') === 'body',
    ),
  );
  assert.equal(JSON.stringify(calls).includes('authorization'), false);
  adapter.dispose();
});

test('tool history: projected requests submit once while raw developer/content/call id violations submit zero', async () => {
  const bodies = [];
  const { adapter } = setup(async (_operation, input) => {
    bodies.push(input.body);
    return sse([packet({}, 'stop'), '[DONE]']);
  });
  const input = {
    ...options(),
    tools: [
      { name: 'lookup', description: 'Find', parameters: { type: 'object' } },
    ],
    toolHistory: {
      tools: [],
      updates: [{ messageId: 'added', additions: [] }],
    },
  };
  assert.equal((await collect(adapter, input)).at(-1).reason.kind, 'stop');
  assert.equal(bodies.length, 1);
  assert.equal('toolHistory' in bodies[0], false);
  for (const extra of [
    {
      messages: [
        {
          role: 'developer',
          content: [{ type: 'tool-addition', toolName: 'lookup' }],
        },
      ],
    },
    {
      messages: [
        { role: 'user', content: [{ type: 'image', attachment: {} }] },
      ],
    },
    {
      messages: [
        {
          role: 'user',
          content: [{ type: 'tool-removal', toolName: 'lookup' }],
        },
      ],
    },
    {
      messages: [
        {
          role: 'tool',
          toolCallId: 'missing',
          source: { kind: 'tool', callId: 'missing' },
          content: [{ type: 'text', text: 'found' }],
        },
      ],
    },
    { stream_options: {} },
    { tools: [{ ...input.tools[0], deferLoading: true }] },
  ]) {
    const terminal = (await collect(adapter, { ...input, ...extra })).at(-1);
    assert.equal(terminal.reason.failure.code, 'UNSUPPORTED_OPTION');
    assert.equal(
      bodies.length,
      1,
      'rejected direct inputs must not submit a POST',
    );
  }
});

test('timeouts: broker, fetch, idle and total deadlines interrupt without replay', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  for (const stage of ['broker', 'fetch', 'idle', 'total']) {
    let entered,
      posts = 0,
      cancelled = 0;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const never = new Promise(() => {});
    const { adapter } = setup(
      async () => {
        posts++;
        entered();
        if (stage === 'fetch') return never;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                Buffer.from(
                  `data: ${JSON.stringify(packet({ content: 'partial' }))}\n\n`,
                ),
              );
            },
            cancel() {
              cancelled++;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
      {
        beforeCall: async () => {
          if (stage === 'broker') {
            entered();
            return never;
          }
          return;
        },
      },
    );
    const stream = adapter.stream(options());
    let pending;
    if (stage === 'idle' || stage === 'total') {
      await stream.next();
      await stream.next();
      pending = stream.next();
    } else pending = stream.next();
    await started;
    for (let i = 0; i < 8; i++) await Promise.resolve();
    if (stage === 'total') t.mock.timers.setTime(Date.now() + 300001);
    t.mock.timers.tick(stage === 'total' ? 300001 : 30001);
    assert.equal((await pending).value.reason.failure.code, 'TIMEOUT');
    assert.equal(posts, stage === 'broker' ? 0 : 1);
    if (stage === 'idle' || stage === 'total') assert.equal(cancelled, 1);
    await stream.return();
  }
});

for (const mode of ['json', 'sse'])
  test(`content_filter: ${mode} keeps validation and never fabricates unknown usage`, async () => {
    const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
    for (const scenario of [
      'unknown',
      'bad-usage',
      'unknown-finish',
      'bad-tool',
      'valid-tool',
      ...(mode === 'sse' ? ['no-done', 'truncated-done'] : []),
    ]) {
      let posts = 0,
        tokens = 0;
      const tool = {
        id: 'call',
        type: 'function',
        function: {
          name: 'lookup',
          arguments: scenario === 'bad-tool' ? '{' : '{}',
        },
      };
      const message = {
        role: 'assistant',
        content: null,
        ...(['bad-tool', 'valid-tool'].includes(scenario)
          ? { tool_calls: [tool] }
          : {}),
      };
      const reason =
        scenario === 'unknown-finish' ? 'unknown' : 'content_filter';
      const value =
        scenario === 'unknown'
          ? undefined
          : scenario === 'bad-usage'
            ? { ...usage, total_tokens: 6 }
            : usage;
      const { adapter } = setup(
        async () => {
          posts++;
          if (mode === 'json')
            return Response.json({
              id: 'filtered',
              object: 'chat.completion',
              created: 1,
              model: 'team-model',
              choices: [{ index: 0, message, finish_reason: reason }],
              ...(value ? { usage: value } : {}),
            });
          const delta = {
            ...message,
            ...(message.tool_calls
              ? { tool_calls: [{ index: 0, ...tool }] }
              : {}),
          };
          const events = [packet(delta, reason, value)];
          if (scenario !== 'no-done') events.push('[DONE]');
          if (scenario === 'truncated-done')
            return new Response(
              `data: ${JSON.stringify(events[0])}\n\ndata: [DONE]`,
              { headers: { 'content-type': 'text/event-stream' } },
            );
          return sse(events);
        },
        {
          responseMode: mode,
          beforeCall: async () => {
            tokens++;
            return;
          },
        },
      );
      const chunks = await collect(adapter);
      const filtered =
        scenario === 'valid-tool' || (scenario === 'unknown' && mode === 'sse');
      assert.equal(
        chunks.at(-1).reason.failure.code,
        filtered ? 'CONTENT_FILTER' : 'INVALID_RESPONSE',
        scenario,
      );
      assert.equal(
        chunks.filter((c) => c.type === 'usage').length,
        scenario === 'valid-tool' ? 1 : 0,
        scenario,
      );
      assert.equal(chunks.filter((c) => c.type === 'finish').length, 1);
      assert.equal(posts, 1);
      assert.equal(tokens, 1);
      adapter.dispose();
    }
  });

test('only inference 404 becomes MODEL_ROUTE_NOT_FOUND and no service details are shared', async () => {
  for (const responseMode of ['json', 'sse']) {
    for (const direct of [true, false]) {
      const { adapter } = setup(
        () => {
          if (direct) return new Response('private upstream', { status: 404 });
          throw Object.assign(Error('private upstream'), { status: 404 });
        },
        { responseMode },
      );
      const chunks = await collect(adapter);
      assert.equal(chunks.at(-1).reason.failure.code, 'MODEL_ROUTE_NOT_FOUND');
      assert.doesNotMatch(JSON.stringify(chunks), /private/);
      await assert.rejects(
        adapter.listModels('auriga'),
        (error) => error.code !== 'MODEL_ROUTE_NOT_FOUND',
      );
      adapter.dispose();
    }
  }
});
