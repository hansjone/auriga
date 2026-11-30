import test from 'node:test';
import assert from 'node:assert/strict';
import { responseState } from '../../src/ai/response.js';
import { createAurigaAdapter } from '../../src/ai/index.js';
import { responseBroker } from './response-broker.js';
import { buildRequest } from '../../src/ai/request.js';

const packet = (delta, finish_reason = null) => ({
  id: 'reply',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'auriga',
  system_fingerprint: null,
  service_tier: 'default',
  choices: [{ index: 0, delta, finish_reason, logprobs: null }],
});
const usage = {
  prompt_tokens: 2,
  completion_tokens: 3,
  total_tokens: 5,
  prompt_tokens_details: { cached_tokens: 1 },
  completion_tokens_details: { reasoning_tokens: 2 },
};

test('response: known SSE extensions preserve reasoning separately and exact aggregate usage', () => {
  const state = responseState({}, 'auriga');
  const chunks = [
    ...state.accept(
      packet({ role: 'assistant', reasoning_content: 'think', content: null }),
    ),
    ...state.accept(
      packet({ reasoning_content: ' more', content: 'answer', refusal: null }),
    ),
    ...state.accept(packet({}, 'stop')),
    ...state.accept({ ...packet({}), choices: [], usage }),
    ...state.complete(),
  ];
  assert.deepEqual(
    chunks.filter((x) => x.type === 'block-end').map((x) => x.block),
    [
      { type: 'reasoning', text: 'think more' },
      { type: 'text', text: 'answer' },
    ],
  );
  assert.deepEqual(chunks.find((x) => x.type === 'usage').usage, {
    inputTokens: 2,
    outputTokens: 3,
    totalTokens: 5,
  });
  assert.equal(chunks.at(-1).reason.kind, 'stop');
});

test('response: JSON uses identical extension handling without fabricating accounting', () => {
  const state = responseState({}, 'auriga');
  const event = packet(
    { role: 'assistant', content: 'answer', reasoning_content: 'think' },
    'stop',
  );
  const chunks = [
    ...state.json({
      ...event,
      object: 'chat.completion',
      usage,
      choices: [
        {
          index: 0,
          message: event.choices[0].delta,
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
    }),
    ...state.complete(),
  ];
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  assert.equal(chunks.filter((x) => x.type === 'reasoning-delta').length, 1);
});

test('response: nullable OpenAI stream fields and omitted nonterminal finish are accepted', () => {
  const state = responseState({}, 'auriga');
  const first = packet({
    role: 'assistant',
    content: 'answer',
    tool_calls: null,
  });
  delete first.choices[0].finish_reason;
  first.usage = null;
  state.accept(first);
  state.accept(packet({}, 'stop'));
  assert.equal(state.complete().at(-1).reason.kind, 'stop');
});

test('request: assistant reasoning remains non-wire on subsequent turns', () => {
  const body = buildRequest(
    {
      provider: 'auriga',
      model: 'auriga',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'private reasoning' },
            { type: 'text', text: 'answer' },
          ],
        },
        { role: 'user', content: [{ type: 'text', text: 'next' }] },
      ],
    },
    {},
    true,
  );
  assert.deepEqual(body.messages, [
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'next' },
  ]);
  assert.doesNotMatch(JSON.stringify(body), /private reasoning/);
});

test('response: refusal is not reported as a successful empty answer', () => {
  const state = responseState({}, 'auriga');
  state.accept(
    packet(
      { role: 'assistant', refusal: 'not allowed', content: null },
      'stop',
    ),
  );
  assert.equal(state.complete().at(-1).reason.failure.code, 'CONTENT_FILTER');
});

test('response: unknown fields fail closed with a fixed location, never field names or values', () => {
  assert.throws(
    () =>
      responseState({}, 'auriga').accept(
        packet({ private_field: 'private-value' }),
      ),
    (e) =>
      e.code === 'INVALID_RESPONSE' &&
      e.location === 'delta' &&
      !/private/.test(JSON.stringify(e)),
  );
});

test('adapter: diagnostics distinguish response failures from unsupported caller options without values', async () => {
  const hostApi = {
    LlmAdapter: class {
      prepareCall() {}
      imageRequestPricing() {}
    },
    attributionHeaders: () => ({}),
    resolveRetryPolicy: (x) => x,
    ToolCallId: (x) => x,
  };
  const diagnostics = [];
  const adapter = createAurigaAdapter({
    hostApi,
    apiBase: 'https://example.com',
    onDiagnostic: (x) => diagnostics.push(x),
    broker: responseBroker(
      async () =>
        new Response(
          `data: ${JSON.stringify(packet({ private_field: 'secret-answer' }))}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    ),
  });
  const input = {
    provider: 'auriga',
    model: 'auriga',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'secret-prompt' }] },
    ],
  };
  const chunks = await Array.fromAsync(adapter.stream(input));
  assert.equal(chunks.at(-1).reason.failure.code, 'INVALID_RESPONSE');
  assert.deepEqual(diagnostics, [
    { code: 'INVALID_RESPONSE', stage: 'response', location: 'delta' },
  ]);
  await Array.fromAsync(
    adapter.stream({ ...input, private_option: 'secret-option' }),
  );
  assert.deepEqual(diagnostics.at(-1), {
    code: 'UNSUPPORTED_OPTION',
    stage: 'request',
  });
  assert.doesNotMatch(JSON.stringify(diagnostics), /secret|private/);
  adapter.dispose();
});
