import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resourceHost } from '../../src/resources/host.js';
const file = join(tmpdir(), 'verified.tgz');

test('core install refuses before accessing manager; no lifecycle write methods exist', async () => {
  const host = resourceHost({
    get: () => assert.fail('must not access profile'),
  });
  await assert.rejects(host.install(file, 'auriga-dsh'), {
    code: 'resource.apply_failed',
  });
  assert.deepEqual(Object.keys(host).sort(), ['install', 'list', 'observe']);
});

test('native applied and restart-required outcomes are returned without activation writes', async () => {
  for (const application of ['applied', 'restart-required']) {
    const calls = [];
    const host = resourceHost({
      get: () => ({
        listBundles: async () => [],
        installBundle: async (spec, options) => {
          calls.push({ spec, options });
          return { target: 'example', application };
        },
      }),
    });
    assert.deepEqual(await host.install(file, 'example'), {
      restartRequired: application === 'restart-required',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].spec, 'file:' + file);
    assert.equal(Object.hasOwn(calls[0].options, 'enabled'), false);
    assert.deepEqual(calls[0].options.approvedBuilds, []);
  }
});

test('existing native or installation-provided bundle cannot be replaced', async () => {
  for (const installed of [true, false]) {
    const host = resourceHost({
      get: () => ({
        listBundles: async () => [{ name: 'example', installed }],
        installBundle: async () => assert.fail('replacement forbidden'),
      }),
    });
    await assert.rejects(host.install(file, 'example'), {
      code: 'resource.state_conflict',
    });
  }
});

test('shipped bundle is installed fact despite absent profile dependency; offered missing bundle allows install', async () => {
  const shipped = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: false,
          availability: 'installation',
          enabled: false,
          version: '1.0.0',
        },
      ],
    }),
  });
  assert.equal((await shipped.observe('example')).installed, true);
  await assert.rejects(shipped.install(file, 'example'), {
    code: 'resource.state_conflict',
  });
  let installs = 0;
  const offered = resourceHost({
    get: () => ({
      listBundles: async () => [
        {
          name: 'example',
          installed: false,
          availability: 'missing',
          enabled: false,
        },
      ],
      installBundle: async () => {
        installs++;
        return { target: 'example', application: 'applied' };
      },
    }),
  });
  await offered.install(file, 'example');
  assert.equal(installs, 1);
});
