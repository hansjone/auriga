import test from 'node:test';
import { responseBroker } from './response-broker.js';
import assert from 'node:assert/strict';
import * as hostApi from '@deepseek-ai/dsh-llm';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createModelLifecycle } from '../../src/ai/installation.js';
const require = createRequire(
  createRequire(import.meta.url).resolve('@deepseek-ai/dsh-llm'),
);
const { Context } = await import(
  pathToFileURL(require.resolve('@deepseek-ai/cordis'))
);

test('production model lifecycle: generation needs no metadata or output limit, logout and removal', async () => {
  const ctx = new Context();
  const fiber = await ctx.plugin(hostApi.LlmRuntime);
  let acquired = 0;
  const models = createModelLifecycle({
    broker: responseBroker((operation, input) => {
      acquired++;
      assert.equal(operation, 'createAiChatCompletionStream');
      assert.equal(Object.hasOwn(input.body, 'max_tokens'), false);
      return new Response(
        `data: ${JSON.stringify({ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'auriga', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }),
    origin: 'https://portal.example.com',
  });
  try {
    const detach = await models.attach(ctx.llm);
    assert.deepEqual(ctx.llm.listProviders(), []);
    models.login();
    assert.deepEqual(ctx.llm.listProviders(), [
      { id: 'auriga', name: 'Auriga DSH' },
    ]);
    assert.equal(models.status.registered, true);
    assert.equal(models.status.state, 'model_directory_pending');
    assert.equal(models.status.authorized, false);
    const result = [];
    for await (const chunk of ctx.llm.stream({
      provider: 'auriga',
      model: 'auriga',
      messages: [
        hostApi.createUserMessage({
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'test' }],
        }),
      ],
    }))
      result.push(chunk);
    assert.equal(result.at(-1).reason.kind, 'stop');
    assert.equal(
      result.some((chunk) => chunk.type === 'usage'),
      false,
    );
    assert.equal(acquired, 1);
    models.logout();
    assert.deepEqual(ctx.llm.listProviders(), []);
    models.login();
    assert.equal(ctx.llm.listProviders().length, 1);
    detach();
    assert.deepEqual(ctx.llm.listProviders(), []);
    assert.equal(models.status.state, 'llm_unavailable');
    models.close();
    models.close();
  } finally {
    models.close();
    await fiber.dispose();
  }
});

test('Desktop discovery uses only the fixed broker route and projects known model capacities', async () => {
  const ctx = new Context();
  const fiber = await ctx.plugin(hostApi.LlmRuntime);
  let calls = 0;
  const models = createModelLifecycle({
    origin: 'https://portal.example.com',
    broker: responseBroker((operation, input) => {
      assert.equal(operation, 'listAiModels');
      assert.deepEqual(input, {});
      calls++;
      return Response.json({
        object: 'list',
        data: [
          { id: 'auriga', object: 'model', created: 0, owned_by: 'auriga' },
          {
            id: 'known',
            object: 'model',
            created: 0,
            owned_by: 'auriga',
            context_window: 128,
            max_output_tokens: 32,
          },
        ],
      });
    }),
  });
  const ns = 'auriga-desktop-models';
  const route = { provider: 'auriga' };
  try {
    const detach = await models.attach(ctx.llm);
    await assert.rejects(ctx.llm.discoverModels(ns, route), { code: 'AUTH' });
    models.login();
    await assert.rejects(
      ctx.llm.discoverModels(ns, {
        ...route,
        baseURL: 'https://other.example',
      }),
      { code: 'UNSUPPORTED_OPTION' },
    );
    assert.deepEqual(await ctx.llm.discoverModels(ns, route), [
      { id: 'auriga', name: 'auriga' },
      { id: 'known', name: 'known', contextWindow: 128, maxTokens: 32 },
    ]);
    models.logout();
    await assert.rejects(ctx.llm.discoverModels(ns, route), { code: 'AUTH' });
    detach();
    await assert.rejects(ctx.llm.discoverModels(ns, route), {
      code: 'NO_DISCOVERY',
    });
    assert.equal(calls, 1);
  } finally {
    models.close();
    await fiber.dispose();
  }
});

test('model lifecycle: missing public registration capability never disrupts Team/login', async () => {
  const models = createModelLifecycle({
    broker: responseBroker(() => {
      throw Error('unexpected business call');
    }),
    origin: 'https://portal.example.com',
  });
  await models.attach({});
  models.login();
  assert.equal(models.status.registered, false);
  assert.equal(models.status.state, 'llm_unavailable');
  models.close();
});

test('model lifecycle: catalog and generation admit only visible models with trusted capacity and tokenizer', async () => {
  const ctx = new Context();
  const fiber = await ctx.plugin(hostApi.LlmRuntime);
  const revoked = new AbortController();
  let visible = true,
    acquired = 0,
    posts = 0;
  const broker = responseBroker(
    async (operation, input) => {
      acquired++;
      if (operation === 'listAiModels')
        return Response.json(
          {
            object: 'list',
            data: visible
              ? [
                  {
                    id: 'trusted',
                    object: 'model',
                    created: 1,
                    owned_by: 'auriga',
                  },
                ]
              : [],
          },
          { signal: revoked.signal },
        );
      assert.equal(operation, 'createAiChatCompletionStream');
      assert.equal(input.body.model, 'trusted');
      posts++;
      return new Response(
        `data: ${JSON.stringify({ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'trusted', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
    { signal: revoked.signal },
  );
  const models = createModelLifecycle({
    broker,
    origin: 'https://portal.example.com',
    generation: {
      modelLimits: {
        trusted: {
          contextWindow: 128,
          maxOutputTokens: 32,
          defaultMaxTokens: 8,
        },
      },
      countInputTokens: () => 3,
    },
  });
  try {
    await models.attach(ctx.llm);
    models.login();
    assert.equal(models.status.available, false);
    assert.equal(models.status.directoryAvailable, false);
    assert.equal((await ctx.llm.listModels('auriga')).length, 1);
    assert.equal(models.status.directoryAvailable, true);
    assert.equal(models.status.authorized, true);
    assert.equal(models.status.available, true);
    const result = await Array.fromAsync(
      ctx.llm.stream({
        provider: 'auriga',
        model: 'trusted',
        messages: [
          hostApi.createUserMessage({
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'test' }],
          }),
        ],
      }),
    );
    assert.equal(result.at(-1).reason.kind, 'stop');
    assert.equal(posts, 1);
    visible = false;
    assert.deepEqual(await ctx.llm.listModels('auriga'), []);
    assert.equal(models.status.available, false);
    assert.equal(models.status.authorized, false);
    assert.equal(acquired, 3);
    visible = true;
    await ctx.llm.listModels('auriga');
    revoked.abort();
    assert.equal(models.status.directoryAvailable, false);
    assert.equal(models.status.available, false);
    models.logout();
    assert.equal(models.status.available, false);
  } finally {
    models.close();
    await fiber.dispose();
  }
});

for (const generation of [
  undefined,
  { modelLimits: { trusted: { maxOutputTokens: 32 } } },
  { modelLimits: { trusted: { contextWindow: 128, maxOutputTokens: 32 } } },
  {
    modelLimits: { trusted: { contextWindow: 128, maxOutputTokens: 32 } },
    countInputTokens: 'not-a-port',
  },
])
  test('model lifecycle: missing or partial metadata keeps generation available without tokenizer', async () => {
    const ctx = new Context();
    const fiber = await ctx.plugin(hostApi.LlmRuntime);
    let acquired = 0;
    const broker = responseBroker(async (operation, input) => {
      acquired++;
      if (operation === 'listAiModels')
        return Response.json({
          object: 'list',
          data: [
            { id: 'trusted', object: 'model', created: 1, owned_by: 'auriga' },
          ],
        });
      assert.equal(operation, 'createAiChatCompletionStream');
      assert.equal(input.body.max_tokens, 8);
      return new Response(
        `data: ${JSON.stringify({ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'trusted', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const models = createModelLifecycle({
      broker,
      origin: 'https://portal.example.com',
      generation,
    });
    try {
      await models.attach(ctx.llm);
      models.login();
      assert.equal((await ctx.llm.listModels('auriga')).length, 1);
      assert.equal(models.status.directoryAvailable, true);
      assert.equal(models.status.available, true);
      const result = await Array.fromAsync(
        ctx.llm.stream({
          provider: 'auriga',
          model: 'trusted',
          maxTokens: 8,
          messages: [
            hostApi.createUserMessage({
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'test' }],
            }),
          ],
        }),
      );
      assert.equal(result.at(-1).reason.kind, 'stop');
      assert.equal(
        result.some((chunk) => chunk.type === 'usage'),
        false,
      );
      assert.equal(acquired, 2);
    } finally {
      models.close();
      await fiber.dispose();
    }
  });
