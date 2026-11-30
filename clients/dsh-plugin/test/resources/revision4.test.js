import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, id, tarball } from './fixtures.js';
import { validateArchive } from '../../src/resources/archive.js';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
const input = {
  packageId: id(4),
  versionId: id(5),
  action: 'install',
  key: 'first',
};

for (const restartRequired of [false, true])
  test(`legacy explicit install commits high water before returning (restart=${restartRequired})`, async (t) => {
    const f = await fixture(t);
    f.upgrade();
    const install = f.host.install;
    f.host.install = async (...args) => {
      await install(...args);
      return { restartRequired };
    };
    await f.engine.apply({ ...input, versionId: id(6) });
    await f.host.remove();
    await f.reopen();
    f.hostCalls.length = 0;
    await assert.rejects(f.engine.apply({ ...input, key: 'lower-release' }), {
      code: 'resource.signature_invalid',
    });
    assert.deepEqual(f.hostCalls, []);
  });

test('failed native installation does not commit the newer release high water', async (t) => {
  const f = await fixture(t);
  f.upgrade();
  const install = f.host.install;
  f.host.install = async () => {
    throw new Error('native install failed');
  };
  await assert.rejects(
    f.engine.apply({ ...input, versionId: id(6) }),
    /native install failed/,
  );
  f.host.install = install;
  await f.reopen();
  await f.engine.apply({ ...input, key: 'old-release' });
  assert.equal((await f.host.observe(f.pack.name)).version, '1.0.0');
  assert.deepEqual(f.hostCalls, ['install']);
});

test('successful slow native installation commits the release verified before expiry', async (t) => {
  const f = await fixture(t);
  f.upgrade();
  const install = f.host.install;
  f.host.install = async (...args) => {
    const result = await install(...args);
    f.advance(7200000);
    return result;
  };
  await f.engine.apply({ ...input, versionId: id(6) });
  const state = JSON.parse(
    await readFile(
      join(f.directory, id(1), id(2), id(3), 'release/ledger.json'),
      'utf8',
    ),
  );
  assert.equal(state.rows[id(1) + '/' + id(4)].releaseSequence, 2);
});
test('monitor does not renew tickets or mutate native plugins before expiry', async (t) => {
  const f = await fixture(t);
  await f.engine.apply(input);
  f.advance(3300000);
  f.renew();
  await f.engine.monitor();
  assert.equal((await f.engine.list()).items[0].renewalState, 'current');
  assert.equal(
    f.calls.filter((c) => c.path.endsWith('/download-tickets')).length,
    1,
  );
  assert.deepEqual(f.hostCalls, ['install']);
});
test('offline monitoring preserves native L1 state beyond expiry and rejects lifecycle operations', async (t) => {
  const f = await fixture(t);
  f.pack.level = 'l1';
  await f.engine.apply(input);
  f.advance(7200000);
  f.offline();
  await assert.rejects(f.engine.monitor(), /offline/);
  const result = await f.engine.list();
  assert.equal(result.items[0].localEnabled, false);
  assert.equal(f.hostCalls.includes('disable'), false);
  assert.equal(f.hostCalls.includes('stop'), false);
  for (const action of ['enable', 'disable', 'remove'])
    await assert.rejects(f.engine.apply({ ...input, action, key: 'new' }), {
      code: 'common.validation_failed',
    });
  assert.deepEqual(f.hostCalls, ['install']);
});
test('renewal denial cannot trigger native disable or another download ticket', async (t) => {
  const f = await fixture(t);
  f.pack.level = 'l1';
  await f.engine.apply(input);
  f.advance(3300000);
  f.denyRenewal();
  await f.engine.monitor();
  assert.deepEqual(f.hostCalls, ['install']);
  assert.equal(
    f.calls.filter((c) => c.path.endsWith('/download-tickets')).length,
    1,
  );
});
for (const scenario of ['logout', 'switchMember'])
  test(
    'persisted L4 native state survives ' +
      scenario +
      ' and restart with no usable original credential',
    async (t) => {
      const f = await fixture(t);
      f.pack.level = 'l4';
      f.pack.visibility = 'private';
      await f.engine.apply(input);
      await f[scenario]();
      await f.reopen();
      await f.engine.monitor();
      assert.deepEqual(f.hostCalls, ['install']);
      await assert.rejects(f.engine.list(), { code: 'common.unauthenticated' });
    },
  );
test('revocation and logout never disable native plugins after reopen', async (t) => {
  const f = await fixture(t);
  await f.engine.apply(input);
  f.revocations.revision = 2;
  f.revocations.revokedKids = ['release'];
  await f.engine.monitor();
  await f.host.enable(f.pack.name, true);
  f.hostCalls.length = 0;
  await f.logout();
  await f.reopen();
  await f.engine.monitor();
  assert.deepEqual(f.hostCalls, []);
  assert.equal((await f.host.observe(f.pack.name)).enabled, true);
});
for (const enabled of [false, true])
  test(`reinstall of native installed bundle (enabled=${enabled}) is rejected without upgrade or rollback`, async (t) => {
    const f = await fixture(t);
    await f.engine.apply(input);
    if (enabled) await f.host.enable(f.pack.name, true);
    f.hostCalls.length = 0;
    f.upgrade();
    await assert.rejects(
      f.engine.apply({ ...input, versionId: id(6), key: 'upgrade' }),
      { code: 'resource.state_conflict' },
    );
    assert.equal((await f.host.observe(f.pack.name)).version, '1.0.0');
    assert.equal((await f.host.observe(f.pack.name)).enabled, enabled);
    await f.reopen();
    await f.engine.monitor();
    assert.deepEqual(f.hostCalls, []);
    assert.equal((await f.host.observe(f.pack.name)).enabled, enabled);
  });
test('archive layout matches npm stripping and folds case and Unicode before duplicate detection', async () => {
  const manifest = {
    name: 'example',
    version: '1.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  };
  for (const extra of [
    { 'outside.js': 'x' },
    { 'package/File.js': 'x', 'package/file.js': 'y' },
    { 'package/\u03c2.js': 'x', 'package/\u03a3.js': 'y' },
    { 'package/caf\u00e9.js': 'x', 'package/cafe\u0301.js': 'y' },
  ])
    await assert.rejects(async () =>
      validateArchive(tarball(manifest, extra), manifest),
    );
  const data = gunzipSync(tarball(manifest));
  // A valid rootless tar must also be refused rather than interpreted as npm layout.
  for (let off = 0; off + 512 < data.length;) {
    const h = data.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(
      h.subarray(124, 136).toString().replace(/\0/g, '').trim(),
      8,
    );
    const path = h.subarray(0, 100).toString().split('\0')[0].slice(8);
    h.fill(0, 0, 100);
    h.write(path);
    h.fill(32, 148, 156);
    h.write(
      h
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, '0') + '\0 ',
      148,
    );
    off += 512 + Math.ceil(size / 512) * 512;
  }
  await assert.rejects(async () => validateArchive(gzipSync(data), manifest));
});
