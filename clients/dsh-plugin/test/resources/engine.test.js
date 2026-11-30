import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, id } from './fixtures.js';
const input = {
  packageId: id(4),
  versionId: id(5),
  action: 'install',
  key: 'operation-1',
};

test('legacy explicit installation never adds enable and does not claim disabled native bundle applied', async (t) => {
  const f = await fixture(t);
  const result = await f.engine.apply(input);
  assert.deepEqual(f.hostCalls, ['install']);
  assert.equal(result.localVersion, '1.0.0');
  assert.equal(
    f.calls.some((c) => c.path.endsWith('/installation-reports')),
    false,
  );
  await f.engine.list();
  await f.engine.monitor();
  await f.reopen();
  await f.engine.list();
  assert.deepEqual(f.hostCalls, ['install']);
});

test('legacy install still verifies signatures before host installation or selection', async (t) => {
  const f = await fixture(t);
  f.invalidSignature();
  await assert.rejects(f.engine.apply(input), {
    code: 'resource.signature_invalid',
  });
  assert.deepEqual(f.hostCalls, []);
  assert.equal(
    f.calls.some(
      (c) => c.path.endsWith('/installations') && c.init.method === 'POST',
    ),
    false,
  );
});

test('legacy engine rejects lifecycle mutations before download', async (t) => {
  const f = await fixture(t);
  for (const action of ['enable', 'disable', 'remove'])
    await assert.rejects(f.engine.apply({ ...input, action }), {
      code: 'common.validation_failed',
    });
  assert.deepEqual(f.hostCalls, []);
});

test('legacy revocation and native removal are observed without disable/reinstall', async (t) => {
  const f = await fixture(t);
  await f.engine.apply(input);
  f.revocations.revision = 2;
  f.revocations.revokedKids = ['release'];
  f.host.observe = async () => ({ state: 'not_installed', installed: false });
  await f.engine.monitor();
  const value = await f.engine.list();
  assert.equal(value.items[0].localVersion, null);
  assert.equal(value.items[0].pluginObservation.state, 'not_installed');
  assert.deepEqual(f.hostCalls, ['install']);
});

test('legacy unknown observation is not converted to absent or applied', async (t) => {
  const f = await fixture(t);
  await f.engine.apply(input);
  f.host.observe = async () => ({ state: 'unknown' });
  const value = await f.engine.list();
  assert.equal(value.items[0].localEnabled, null);
  assert.equal(value.items[0].pluginObservation.state, 'unknown');
  assert.equal(
    f.calls.some((c) => c.path.endsWith('/installation-reports')),
    false,
  );
});
