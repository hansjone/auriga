import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  createNativePluginManager,
  formatNativeError,
} from '../../src/resources/native-plugin-manager.js';

const clientSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../src/client.js'),
  'utf8',
);

test('client.js keeps positional PluginManager writes (R1 #2)', () => {
  assert.match(clientSrc, /api\.setBundleEnabled\(name, enabled\)/);
  assert.match(clientSrc, /api\.setPluginEnabled\(entryId, enabled\)/);
  assert.match(clientSrc, /api\.removeBundle\(name\)/);
  assert.doesNotMatch(
    clientSrc,
    /api\.setBundleEnabled\(\{\s*name,\s*enabled\s*\}\)/,
  );
});

test('formatNativeError keeps structured ManagementError text', () => {
  assert.equal(
    formatNativeError({ code: 'incompatible-version', message: 'too old' }),
    'too old (incompatible-version)',
  );
  assert.equal(formatNativeError('plain'), 'plain');
  assert.equal(
    formatNativeError({ code: 'not-bundle' }, 'zh-CN'),
    '此包未声明为插件组合包。',
  );
  assert.equal(
    formatNativeError(
      { code: 'incompatible-version', diagnostic: '需使用 DSH 0.2.1' },
      'zh-CN',
    ),
    '此插件与当前 DSH 版本不兼容。 需使用 DSH 0.2.1',
  );
});

test('inspect throws when listBundles RPC fails (R1 #4)', async () => {
  const mgr = createNativePluginManager(() => ({
    listBundles: async () => ({
      ok: false,
      error: { code: 'unavailable', message: 'down' },
    }),
  }));
  await assert.rejects(() => mgr.inspect('@example/a'), /down/);
});

test('version diagnostics support DSH peers, multiple packages and incomplete reports', () => {
  const issue = {
    name: '@example/a',
    version: '1.0.1',
    runtimeVersion: '0.3.0-rc.3',
    requirements: { 'engines.dsh': '^0.3.0' },
  };
  const error = {
    code: 'incompatible-version',
    diagnostic: 'fallback',
    incompatible: [
      null,
      issue,
      { ...issue },
      {
        ...issue,
        name: 'plugin-b',
        requirements: {
          '@deepseek-ai/dsh': '>=0.3.0',
          '@deepseek-ai/dsh-llm': '~0.2.2',
          other: 'unrelated',
        },
      },
    ],
  };
  for (const locale of ['zh-CN', 'en']) {
    const text = formatNativeError(error, locale);
    assert.equal(text.match(/@example\/a@/g)?.length, 1);
    assert.match(
      text,
      /DSH 0\.3\.0-rc\.3.*@example\/a@1\.0\.1.*engines\.dsh \^0\.3\.0/,
    );
    assert.match(text, /plugin-b@1\.0\.1.*dsh >=0\.3\.0.*dsh-llm ~0\.2\.2/);
    assert.doesNotMatch(text, /unrelated|fallback/);
  }
  assert.match(formatNativeError({ ...error, incompatible: [{}] }), /fallback/);
});

test('inspect keeps declared components without live entryId (R1 #3)', async () => {
  const mgr = createNativePluginManager(() => ({
    listBundles: async (...args) => {
      assert.deepEqual(args, [{}]);
      return {
        ok: true,
        value: [
          {
            name: '@example/a',
            enabled: false,
            installed: true,
            error: { code: 'incompatible-version', message: 'too old' },
            rows: [
              { rowId: 'row-1', moduleName: '@example/a/main', enabled: false },
            ],
          },
        ],
      };
    },
    listPlugins: async () => ({ ok: true, value: [] }),
  }));
  const bundle = await mgr.inspect('@example/a');
  assert.equal(bundle.error, 'too old (incompatible-version)');
  assert.equal(bundle.components.length, 1);
  assert.equal(bundle.components[0].moduleName, '@example/a/main');
  assert.equal(bundle.components[0].entryId, undefined);
});

test('writes forward positional args and unwrap restart (R1 #2)', async () => {
  /** @type {unknown[]} */
  const calls = [];
  const mgr = createNativePluginManager(() => ({
    setBundleEnabled: async (...args) => {
      calls.push(['setBundleEnabled', args]);
      return { ok: true, value: { application: 'restart-required' } };
    },
    setPluginEnabled: async (...args) => {
      calls.push(['setPluginEnabled', args]);
      return { ok: true, value: { application: 'applied' } };
    },
    removeBundle: async (...args) => {
      calls.push(['removeBundle', args]);
      return { ok: true, value: { application: 'applied' } };
    },
  }));
  assert.deepEqual(await mgr.setBundleEnabled('@example/a', false), {
    restartRequired: true,
  });
  assert.deepEqual(await mgr.setPluginEnabled('entry-1', true), {
    restartRequired: false,
  });
  assert.deepEqual(await mgr.removeBundle('@example/a'), {
    restartRequired: false,
  });
  assert.deepEqual(calls, [
    ['setBundleEnabled', ['@example/a', false]],
    ['setPluginEnabled', ['entry-1', true]],
    ['removeBundle', ['@example/a']],
  ]);
});
