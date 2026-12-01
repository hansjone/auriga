import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import {
  nativeProviderPatch,
  ensureNativeProvider,
  MODEL_CREDENTIAL_REF,
} from '../runtime/native-provider-config.mjs';

test('native route uses immutable release origin and preserves every personal provider', () => {
  const personal = {
    api: 'openai-completions',
    baseURL: 'https://personal.example/v1',
    models: [{ id: 'personal' }],
  };
  const entries = [
    {
      id: 'auriga-dsh',
      config: { connect: { platformOrigin: 'https://editable.invalid' } },
    },
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          personal,
          auriga: { baseURL: 'https://untrusted.invalid' },
        },
      },
    },
  ];
  const before = structuredClone(entries);
  const patch = nativeProviderPatch(entries, {
    platformOrigin: 'https://platform.example',
  });
  assert.deepEqual(patch.config.providers.personal, personal);
  assert.deepEqual(patch.config.providers.auriga, {
    displayName: 'Auriga',
    api: 'openai-completions',
    baseURL: 'https://platform.example/ai/v1',
    apiKeyEnv: MODEL_CREDENTIAL_REF,
    models: [{ id: 'auriga' }],
  });
  assert.deepEqual(entries, before);
  assert.doesNotMatch(
    JSON.stringify(patch),
    /editable|untrusted|apiKey"|contextWindow|maxTokens/,
  );
});

test('native route stays absent without a release binding and rejects unsafe roots', () => {
  const entries = [{ id: 'llm-pi-ai' }];
  assert.equal(nativeProviderPatch(entries), undefined);
  for (const platformOrigin of [
    'file:///tmp/a',
    'https://u:p@example.com',
    'https://example.com/path',
    'https://example.com?key=value',
    'https://example.com/#fragment',
  ])
    assert.throws(() => nativeProviderPatch(entries, { platformOrigin }));
  assert.throws(
    () => nativeProviderPatch([], { platformOrigin: 'https://example.com' }),
    /native llm-pi-ai/,
  );
});

test('native product default is below user selection in the shipped DSH composer', async (t) => {
  const anchor = process.env.AURIGA_DSH_PACKAGE;
  if (!anchor)
    return t.skip(
      'Set AURIGA_DSH_PACKAGE to a shipped app package.json for public composition verification',
    );
  const require = createRequire(anchor);
  const YAML = require('yaml');
  const { composeEntries } = await import(
    pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href
  );
  const patches = YAML.parse(
    await readFile(
      new URL('../../dsh-plugin/cordis.patch.yml', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(
    patches.filter((row) => row.id === 'agent-default-model').length,
    0,
    'package patch must not force auriga/auriga on unbound installs',
  );
  const defaults = [
    {
      id: 'agent-default-model',
      config: { provider: 'auriga', model: 'auriga' },
    },
  ];
  const base = [
    {
      insert: [
        {
          id: 'agent-default-model',
          name: 'native-default',
          config: { provider: 'deepseek-official', model: 'deepseek-flash' },
        },
      ],
    },
  ];
  const nativeBase = [
    {
      insert: [
        { id: 'llm-pi-ai', name: 'native-pi', config: { providers: {} } },
      ],
    },
  ];
  const nativeDefault = nativeProviderPatch(composeEntries([nativeBase]), {
    platformOrigin: 'https://platform.example',
  });
  const personalOverride = [
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          personal: {
            api: 'openai-completions',
            baseURL: 'https://personal.example/v1',
            models: [{ id: 'personal' }],
          },
          auriga: {
            api: 'openai-completions',
            baseURL: 'https://user-chosen.example/v1',
            models: [{ id: 'user-chosen' }],
          },
        },
      },
    },
  ];
  const editable = composeEntries([
    nativeBase,
    [nativeDefault],
    personalOverride,
  ]);
  assert.equal(
    editable[0].config.providers.personal.baseURL,
    'https://personal.example/v1',
  );
  assert.equal(
    editable[0].config.providers.auriga.baseURL,
    'https://user-chosen.example/v1',
  );
  const removed = composeEntries([
    nativeBase,
    [nativeDefault],
    [{ id: 'llm-pi-ai', config: { providers: {} } }],
  ]);
  // A native settings save replaces the entire dictionary. Desktop restores
  // the product route after this composition, not by overriding user routes.
  assert.deepEqual(removed[0].config.providers, {});
  // Persisting a normal user-layer patch, unlike a final overlay, leaves the
  // next native settings save authoritative in the actual shipped composer.
  let saved = structuredClone(removed[0].config);
  let revision = 0;
  const settings = {
    describe: () => [{ ns: 'llm-pi-ai', revision, value: saved }],
    mutate: async (_ns, ops, expected) => {
      assert.equal(expected, revision);
      saved.providers.auriga = ops[0].value;
      revision++;
    },
  };
  assert.equal(
    await ensureNativeProvider(settings, {
      platformOrigin: 'https://platform.example',
    }),
    'added',
  );
  const changed = structuredClone(saved);
  changed.providers.personal = {
    api: 'openai-completions',
    baseURL: 'https://new-personal.example/v1',
    models: [{ id: 'new' }],
  };
  const afterEdit = composeEntries([
    nativeBase,
    [nativeDefault],
    [{ id: 'llm-pi-ai', config: changed }],
  ]);
  assert.deepEqual(afterEdit[0].config, changed);
  const product = composeEntries([base, defaults]);
  assert.deepEqual(product[0].config, { provider: 'auriga', model: 'auriga' });
  const user = [
    {
      id: 'agent-default-model',
      config: { provider: 'personal', model: 'chosen' },
    },
  ];
  const finalOverlay = patches.filter(
    (row) => row.id !== 'agent-default-model',
  );
  const selected = composeEntries([base, defaults, user, finalOverlay]).find(
    (row) => row.id === 'agent-default-model',
  );
  assert.deepEqual(selected.config, { provider: 'personal', model: 'chosen' });
});

test('startup migration patches only missing Auriga with CAS and preserves subsequent personal edits', async () => {
  for (const providers of [{}, { personal: { models: [{ id: 'before' }] } }]) {
    const value = { providers: structuredClone(providers) };
    let revision = 7;
    const writes = [];
    const settings = {
      describe: () => [{ ns: 'llm-pi-ai', value, revision }],
      async mutate(ns, ops, expected) {
        assert.equal(ns, 'llm-pi-ai');
        assert.equal(expected, revision);
        for (const op of ops)
          value.providers[op.path[1]] = structuredClone(op.value);
        revision++;
        writes.push(ops);
      },
    };
    assert.equal(
      await ensureNativeProvider(settings, {
        platformOrigin: 'https://platform.example',
      }),
      'added',
    );
    assert.deepEqual(
      writes[0].map((op) => op.path),
      [['providers', 'auriga']],
    );
    assert.equal(value.providers.auriga.apiKeyEnv, MODEL_CREDENTIAL_REF);
    if (providers.personal)
      assert.deepEqual(value.providers.personal, providers.personal);
    await settings.mutate(
      'llm-pi-ai',
      [
        {
          op: 'set',
          path: ['providers', 'personal'],
          value: { models: [{ id: 'after' }] },
        },
      ],
      revision,
    );
    assert.equal(value.providers.personal.models[0].id, 'after');
    assert.equal(
      await ensureNativeProvider(settings, {
        platformOrigin: 'https://platform.example',
      }),
      'present',
    );
    // add + personal mutate
    assert.equal(writes.length, 2);
    assert.equal(
      await ensureNativeProvider(settings, {
        platformOrigin: 'https://rebound.example',
      }),
      'updated',
    );
    assert.equal(
      value.providers.auriga.baseURL,
      'https://rebound.example/ai/v1',
    );
    assert.equal(value.providers.auriga.apiKeyEnv, MODEL_CREDENTIAL_REF);
    // Rebind must leave subsequent personal edits untouched.
    if (providers.personal)
      assert.deepEqual(value.providers.personal, {
        models: [{ id: 'after' }],
      });
    assert.equal(writes.length, 3);
  }
});

test('startup migration retries bounded CAS conflicts then accepts a matching product route', async () => {
  let reads = 0,
    writes = 0;
  const route = {
    displayName: 'Auriga',
    api: 'openai-completions',
    baseURL: 'https://platform.example/ai/v1',
    apiKeyEnv: MODEL_CREDENTIAL_REF,
    models: [{ id: 'chosen' }],
  };
  const settings = {
    describe: () => [
      {
        ns: 'llm-pi-ai',
        revision: ++reads,
        value: { providers: reads > 1 ? { auriga: route } : {} },
      },
    ],
    mutate: async () => {
      writes++;
      const error = new Error('private');
      error.name = 'SettingsConflictError';
      throw error;
    },
  };
  assert.equal(
    await ensureNativeProvider(settings, {
      platformOrigin: 'https://platform.example',
    }),
    'present',
  );
  assert.equal(writes, 1);
  reads = writes = 0;
  settings.describe = () => [
    { ns: 'llm-pi-ai', revision: ++reads, value: { providers: {} } },
  ];
  assert.equal(
    await ensureNativeProvider(settings, {
      platformOrigin: 'https://platform.example',
    }),
    'unavailable',
  );
  assert.equal(writes, 3);
  assert.equal(
    await ensureNativeProvider(undefined, {
      platformOrigin: 'https://platform.example',
    }),
    'unavailable',
  );
  assert.equal(await ensureNativeProvider(settings), 'unbound');
});

test('Desktop check mode never invokes the migration and no final provider overlay exists', async () => {
  const source = await readFile(
    new URL('../runtime/desktop-dsh.mjs', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /if \(mode !== 'check'\) \{\s*const modelSetup = await ensureNativeProvider/,
  );
  assert.match(source, /AURIGA_DESKTOP_ROOT/);
  assert.match(source, /desktop-origin\.json/);
  assert.match(source, /modelDefaults/);
  assert.match(source, /deferNativeModelRoute/);
  assert.match(source, /armNativeModelRoute/);
  assert.match(source, /confirmNativeModelRouteSeal/);
  assert.match(source, /auriga-model-route-seal/);
  assert.doesNotMatch(source, /MODEL_KEY_BLOCKED|credentials\.set/);
  assert.match(
    source,
    /confirmNativeModelRouteSeal\(\);\s*armNativeModelRoute\(\);/,
    'route readiness unlocks new-key publication without a credential write',
  );
  assert.match(source, /const platformOrigin = bindingOrigin \|\| ''/);
  assert.doesNotMatch(
    source,
    /bindingOrigin \|\| defaults\.platformOrigin/,
    'packaged defaults must not seed model route without install binding',
  );
  assert.doesNotMatch(
    source,
    /overlayPatches\.push\((?:nativeModels|missingModels)\)/,
  );
  assert.doesNotMatch(
    source,
    /nativeProviderPatch|patches: \[nativeModels\]/,
    'startup must not mistake a transient default for a durable provider',
  );
});

test('migration refuses non-CAS failures without leaking errors or retrying', async () => {
  let writes = 0;
  assert.equal(
    await ensureNativeProvider(
      {
        describe: () => [
          { ns: 'llm-pi-ai', revision: 1, value: { providers: {} } },
        ],
        mutate: async () => {
          writes++;
          throw new Error('fixture-private-value');
        },
      },
      { platformOrigin: 'https://platform.example' },
    ),
    'unavailable',
  );
  assert.equal(writes, 1);
});

test('native route is deterministic and carries references not credentials', () => {
  const entries = [{ id: 'llm-pi-ai', config: { providers: {} } }];
  const first = nativeProviderPatch(entries, {
    platformOrigin: 'http://192.0.2.1:8080',
  });
  const next = nativeProviderPatch([first], {
    platformOrigin: 'http://192.0.2.1:8080',
  });
  assert.deepEqual(first, next);
  assert.equal(first.config.providers.auriga.apiKeyEnv, 'AURIGA_MODEL_API_KEY');
});
