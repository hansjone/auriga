import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  nativeProviderPatch,
  ensureNativeProvider,
} from '../runtime/native-provider-config.mjs';

const anchor = process.env.AURIGA_DSH_PACKAGE;

test(
  'startup migration uses shipped SettingsForms mutate implementation, not a fabricated patch API',
  {
    skip: anchor
      ? false
      : 'Set AURIGA_DSH_PACKAGE to the shipped app/package.json',
  },
  async () => {
    const require = createRequire(anchor);
    const load = (name) => import(pathToFileURL(require.resolve(name)).href);
    const { SettingsForms } = await load('@deepseek-ai/dsh-settings');
    const native = await load('@deepseek-ai/dsh-llm-pi-ai');
    let raw = {
      providers: {
        personal: {
          api: 'openai-completions',
          baseURL: 'https://personal.invalid/v1',
          models: [{ id: 'personal' }],
        },
      },
    };
    const personal = structuredClone(raw.providers.personal);
    let revision = 0;
    const entry = {
      options: { id: 'llm-pi-ai' },
      fiber: { runtime: { Config: native.Config } },
    };
    // Only the persistence boundary is an in-memory fixture. Field operations,
    // schema validation and CAS are the actual installed SettingsForms code.
    const settings = Object.create(SettingsForms.prototype);
    settings.ownerContext = {
      configEditor: {
        entries: () => [entry],
        edit: async (_entry, change) => {
          raw = change(raw, {});
          revision++;
        },
      },
    };
    settings.describe = () => [{ ns: 'llm-pi-ai', revision, value: raw }];
    assert.equal(typeof settings.mutate, 'function');
    assert.equal(typeof settings.patch, 'undefined');
    assert.equal(
      await ensureNativeProvider(settings, {
        platformOrigin: 'https://platform.invalid',
      }),
      'added',
    );
    assert.deepEqual(raw.providers.personal, personal);
    assert.equal(raw.providers.auriga.apiKeyEnv, 'AURIGA_MODEL_API_KEY');
    assert.equal(
      raw.providers.auriga.baseURL,
      'https://platform.invalid/ai/v1',
    );
    assert.equal(
      await ensureNativeProvider(settings, {
        platformOrigin: 'https://platform.invalid',
      }),
      'present',
    );
    assert.equal(revision, 1);
  },
);
test(
  'startup migration persists through shipped ConfigEditor, native directory, edits and cold reload',
  {
    skip: anchor
      ? false
      : 'Set AURIGA_DSH_PACKAGE to the shipped app/package.json',
  },
  async () => {
    const require = createRequire(anchor);
    const load = (name) => import(pathToFileURL(require.resolve(name)).href);
    const { boot, readProfilePatches, PROFILE_PATCH_FILENAME } = await load(
      '@deepseek-ai/dsh-app-boot',
    );
    const { parse } = await load('yaml');
    const home = await mkdtemp(join(tmpdir(), 'auriga-native-profile-'));
    const dir = join(home, 'profile');
    const patchPath = join(dir, PROFILE_PATCH_FILENAME);
    const basePath = join(home, 'base.json');
    const personal = {
      api: 'openai-completions',
      baseURL: 'https://personal.invalid/v1',
      models: [{ id: 'personal' }],
    };
    const profile = {
      name: 'fixture',
      home,
      dir,
      patchPath,
      installAnchor: anchor,
      overlayPaths: [],
    };
    const entry = (id, name, config = {}) => ({
      insert: [{ id, name: pathToFileURL(require.resolve(name)).href, config }],
    });
    let ctx;
    let fetches = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetches++;
      throw new Error('Migration fixture must not use the network');
    };
    const start = () =>
      boot(
        'dsh',
        basePath,
        readProfilePatches('dsh', profile),
        (root) => {
          root.provide('profileContext', profile);
        },
        new URL('.', pathToFileURL(anchor)).href,
      );
    const persistedProviders = async () =>
      parse(await readFile(patchPath, 'utf8')).findLast(
        (row) => row.id === 'llm-pi-ai' && row.config,
      )?.config.providers;
    const assertDirectory = () => {
      const providers = ctx.llm.listConfigurableProviders();
      for (const id of ['personal', 'auriga']) {
        const row = providers.find((item) => item.provider === id);
        assert.ok(row, `${id} must be visible in the native Models directory`);
        assert.equal(row.declared, true);
        assert.deepEqual(row.settingsPath, ['providers', id]);
        assert.ok(ctx.llm.listProviders().some((item) => item.id === id));
      }
    };
    try {
      await mkdir(dir);
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'auriga-native-fixture',
          private: true,
          dsh: { profile: { bundles: [] } },
        }),
      );
      await writeFile(basePath, '[]\n');
      // Only launcher locations and the composition are fixture data: all mounted
      // services, Loader reconciliation, schema projection and disk writes are real.
      await writeFile(
        patchPath,
        JSON.stringify([
          entry('credentials', '@deepseek-ai/dsh-credentials-local', {
            path: join(home, '.credentials.yaml'),
            watch: false,
          }),
          entry('llm', '@deepseek-ai/dsh-llm'),
          entry('llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai', {
            providers: { personal },
          }),
          entry('config-editor', '@deepseek-ai/dsh-config-editor'),
          entry('settings', '@deepseek-ai/dsh-settings'),
        ]),
      );
      ctx = await start();
      assert.equal(
        ctx.settings.describe().find((row) => row.ns === 'llm-pi-ai').value
          .providers.auriga,
        undefined,
      );
      assert.equal(
        await ensureNativeProvider(ctx.settings, {
          platformOrigin: 'https://platform.invalid',
        }),
        'added',
      );
      const saved = await persistedProviders();
      assert.deepEqual(saved.personal, personal);
      assert.equal(saved.auriga.baseURL, 'https://platform.invalid/ai/v1');
      assert.equal(saved.auriga.apiKeyEnv, 'AURIGA_MODEL_API_KEY');
      assertDirectory();
      const before = await readFile(patchPath, 'utf8');
      assert.equal(
        await ensureNativeProvider(ctx.settings, {
          platformOrigin: 'https://platform.invalid',
        }),
        'present',
      );
      assert.equal(
        await readFile(patchPath, 'utf8'),
        before,
        'idempotent migration must not rewrite the profile',
      );

      const descriptor = ctx.settings
        .describe()
        .find((row) => row.ns === 'llm-pi-ai');
      await ctx.settings.mutate(
        'llm-pi-ai',
        [
          {
            op: 'set',
            path: ['providers', 'personal', 'baseURL'],
            value: 'https://edited.invalid/v1',
          },
        ],
        descriptor.revision,
      );
      assertDirectory();
      assert.deepEqual((await persistedProviders()).auriga, saved.auriga);
      assert.equal(
        (await persistedProviders()).personal.baseURL,
        'https://edited.invalid/v1',
      );
      await ctx.fiber.dispose();
      ctx = undefined;
      ctx = await start();
      assertDirectory();
      const reloaded = ctx.settings
        .describe()
        .find((row) => row.ns === 'llm-pi-ai').value.providers;
      assert.equal(reloaded.auriga.baseURL, saved.auriga.baseURL);
      assert.equal(reloaded.auriga.apiKeyEnv, saved.auriga.apiKeyEnv);
      assert.equal(reloaded.personal.baseURL, 'https://edited.invalid/v1');
      assert.deepEqual(
        reloaded.personal.models.map((row) => row.id),
        ['personal'],
      );
      assert.equal(
        await ensureNativeProvider(ctx.settings, {
          platformOrigin: 'https://platform.invalid',
        }),
        'present',
      );
      assert.equal(fetches, 0);
    } finally {
      try {
        await ctx?.fiber.dispose();
      } finally {
        globalThis.fetch = originalFetch;
        await rm(home, { recursive: true, force: true });
      }
    }
  },
);

test(
  'shipped native OpenAI owns requests/tools, resolves rotated keys, and refuses a blocked key before fetch',
  {
    skip: anchor
      ? false
      : 'Set AURIGA_DSH_PACKAGE to the shipped app/package.json',
  },
  async () => {
    const require = createRequire(anchor);
    const load = async (name) =>
      import(pathToFileURL(require.resolve(name)).href);
    const { Context } = await load('@deepseek-ai/cordis');
    const { default: CredentialsLocal } = await load(
      '@deepseek-ai/dsh-credentials-local',
    );
    const { credentialRef } = await load('@deepseek-ai/dsh-credentials');
    const { LlmRuntime, createUserMessage } = await load(
      '@deepseek-ai/dsh-llm',
    );
    const native = await load('@deepseek-ai/dsh-llm-pi-ai');
    const home = await mkdtemp(join(tmpdir(), 'auriga-native-public-'));
    const ctx = new Context();
    const fibers = [];
    const requests = [];
    const originalFetch = globalThis.fetch;
    const ref = credentialRef('AURIGA_MODEL_API_KEY');
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push({
        url: request.url,
        authorization: request.headers.get('authorization'),
        body: await request.json(),
      });
      const event = (delta, finish_reason = null) => ({
        id: 'native-fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'auriga',
        choices: [{ index: 0, delta, finish_reason }],
      });
      const data = [
        event({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'lookup', arguments: '{"q":"ok"}' },
            },
          ],
        }),
        event({}, 'tool_calls'),
        {
          ...event({}),
          choices: [],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        },
        '[DONE]',
      ];
      return new Response(
        data
          .map(
            (x) => `data: ${typeof x === 'string' ? x : JSON.stringify(x)}\n\n`,
          )
          .join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    try {
      fibers.push(
        await ctx.plugin(CredentialsLocal, {
          path: join(home, '.credentials.yaml'),
          watch: false,
        }),
      );
      fibers.push(await ctx.plugin(LlmRuntime));
      fibers.push(
        await ctx.plugin(
          {
            name: 'auriga-native-public-probe',
            inject: native.inject,
            apply: native.apply,
          },
          native.Config(
            nativeProviderPatch(
              [
                {
                  id: 'llm-pi-ai',
                  config: {
                    providers: {
                      personal: {
                        api: 'openai-completions',
                        baseURL: 'https://personal.invalid/v1',
                        models: [{ id: 'personal' }],
                      },
                    },
                  },
                },
              ],
              { platformOrigin: 'https://platform.invalid' },
            ).config,
          ),
        ),
      );
      const directory = ctx.llm
        .listConfigurableProviders()
        .find((row) => row.provider === 'auriga');
      assert.ok(
        directory,
        'custom provider must be visible in native Models settings',
      );
      assert.equal(directory.declared, true);
      assert.deepEqual(directory.settingsPath, ['providers', 'auriga']);
      assert.ok(ctx.llm.listProviders().some((row) => row.id === 'auriga'));
      assert.deepEqual(
        await ctx.llm.listModels('auriga'),
        [],
        'native model selection requires a credential',
      );
      assert.equal(
        requests.length,
        0,
        'settings directory enumeration needs neither a key nor network',
      );
      const input = () => ({
        provider: 'auriga',
        model: 'auriga',
        messages: [
          createUserMessage({
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'fixture-only' }],
          }),
        ],
        tools: [
          {
            name: 'lookup',
            description: 'Fixture',
            parameters: {
              type: 'object',
              properties: { q: { type: 'string' } },
            },
          },
        ],
      });
      for (const key of ['fixture-first-key', 'fixture-rotated-key']) {
        await ctx.credentials.set(ref, key);
        assert.deepEqual(
          (await ctx.llm.listModels('auriga')).map((row) => row.id),
          ['auriga'],
        );
        const chunks = await Array.fromAsync(ctx.llm.stream(input()));
        assert.equal(chunks.at(-1).reason.kind, 'tool-calls');
        const tool = chunks.find(
          (x) => x.type === 'block-end' && x.block.type === 'tool-call',
        );
        assert.equal(tool.block.name, 'lookup');
        assert.equal(tool.block.arguments, '{"q":"ok"}');
        assert.equal(requests.at(-1).authorization, `Bearer ${key}`);
        assert.equal(
          requests.at(-1).url,
          'https://platform.invalid/ai/v1/chat/completions',
        );
        assert.equal(requests.at(-1).body.model, 'auriga');
      }
      assert.equal(requests.length, 2);
      await ctx.credentials.set(ref, '\u0001auriga-signed-out');
      const blocked = await Array.fromAsync(ctx.llm.stream(input()));
      assert.equal(blocked.at(-1).reason.failure.code, 'INVALID_CREDENTIAL');
      assert.equal(requests.length, 2);
    } finally {
      for (const fiber of fibers.reverse()) await fiber.dispose();
      globalThis.fetch = originalFetch;
      await rm(home, { recursive: true, force: true });
    }
  },
);
