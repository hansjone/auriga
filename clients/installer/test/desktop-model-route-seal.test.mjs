import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject } from '../runtime/desktop-model-route-seal.mjs';

for (const key of ['fixture-existing-key', undefined]) {
  test(`Desktop compatibility seal preserves ${key ? 'existing' : 'missing'} credentials and resolution`, async () => {
    const calls = [];
    const resolve = async () => ({ value: key });
    const credentials = {
      resolve,
      set: async (...args) => calls.push(['set', ...args]),
      unset: async (...args) => calls.push(['unset', ...args]),
    };
    assert.deepEqual(inject, ['credentials']);
    await apply(
      { credentials },
      { credentialsModule: 'invalid:must-not-import' },
    );
    assert.equal(credentials.resolve, resolve);
    assert.deepEqual(await credentials.resolve('AURIGA_MODEL_API_KEY'), {
      value: key,
    });
    assert.deepEqual(calls, []);
  });
}

test('Desktop compatibility seal does not require writable credentials', async () => {
  await apply({ credentials: Object.freeze({}) });
  await apply();
});
