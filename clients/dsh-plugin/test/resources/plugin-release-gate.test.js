import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFileLedgerStore } from '../../src/network/host/store.js';
import { openPluginReleaseLedger } from '../../src/resources/plugin-release-gate.js';
import { catalogFixture } from './catalog-fixture.js';

async function release(f) {
  const roots = await f.roots();
  return {
    release: {
      protocol: 2,
      envelope: f.resource.envelope,
      rawManifest: f.raw.toString('utf8'),
      artifactBytes: { payload: f.archive.toString('base64') },
      expected: f.resource.identity,
      now: new Date().toISOString(),
    },
    trust: Object.fromEntries(
      [
        ['release', roots.releaseKeys],
        ['revocation', roots.revocationKeys],
      ].map(([kind, keys]) => [
        kind,
        [...keys].map(([kid, key]) => ({
          kid,
          publicKeySpkiBase64: key
            .export({ format: 'der', type: 'spki' })
            .toString('base64'),
        })),
      ]),
    ),
  };
}

test('catalog admission commits release 2 durably and rejects lower release and same-sequence aliases after reopening', async (t) => {
  const keys = {
    release: generateKeyPairSync('ed25519'),
    revocation: generateKeyPairSync('ed25519'),
    desktop: false,
    kind: 'plugin',
    nowMillis: Date.now(),
  };
  const f = catalogFixture(t, undefined, { ...keys, releaseSequence: 2 });
  const directory = join(f.home, 'release-ledger');
  const open = async (inherited = () => undefined) =>
    openPluginReleaseLedger(
      await createFileLedgerStore({ dir: directory }).open(),
      f.who.tenantId,
      f.packageId,
      inherited,
    );
  let gate = await open();
  t.after(() => gate.close());
  const checked = await release(f);
  await gate.check(checked.release, f.revoked, checked.trust);
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'ledger.json'), 'utf8')).watermarks
      .entries,
    [],
  );
  await gate.admit();
  await gate.close();
  gate = await open();
  const persisted = JSON.parse(
    readFileSync(join(directory, 'ledger.json'), 'utf8'),
  ).watermarks;
  assert.equal(persisted.entries[0].releaseSequence, 2);
  for (const config of [
    { releaseSequence: 1 },
    { releaseSequence: 2, versionId: '019a0000-0000-7000-8000-000000000005' },
  ]) {
    const other = catalogFixture(t, undefined, { ...keys, ...config });
    const lower = await release(other);
    await assert.rejects(
      gate.check(lower.release, other.revoked, lower.trust),
      config.releaseSequence === 1 ? /rollback/ : /watermark_alias/,
    );
    await assert.rejects(gate.admit(), { code: 'resource.signature_invalid' });
  }
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'ledger.json'), 'utf8')).watermarks,
    persisted,
  );
});

test('inherited Guardian high water rejects explicit catalog admission without modifying Guardian', async (t) => {
  const f = catalogFixture(t, undefined, {
    kind: 'plugin',
    desktop: false,
    releaseSequence: 2,
  });
  f.allow();
  const guardianFile = join(f.home, 'auriga/guardian/high-watermarks.json');
  const original = readFileSync(guardianFile);
  const gate = await openPluginReleaseLedger(
    await createFileLedgerStore({ dir: join(f.home, 'release-ledger') }).open(),
    f.who.tenantId,
    f.packageId,
    () => JSON.parse(readFileSync(guardianFile, 'utf8')),
  );
  t.after(() => gate.close());
  const checked = await release(f);
  await assert.rejects(
    gate.check(checked.release, f.revoked, checked.trust),
    /rollback/,
  );
  assert.deepEqual(readFileSync(guardianFile), original);
});

test('abandoned native installation does not advance high water and a newer persisted revocation cannot roll back', async (t) => {
  const keys = {
    release: generateKeyPairSync('ed25519'),
    revocation: generateKeyPairSync('ed25519'),
    desktop: false,
    kind: 'plugin',
    nowMillis: Date.now(),
  };
  const f = catalogFixture(t, undefined, {
    ...keys,
    releaseSequence: 2,
    revocationRevision: 2,
  });
  const directory = join(f.home, 'release-ledger');
  const open = async () =>
    openPluginReleaseLedger(
      await createFileLedgerStore({ dir: directory }).open(),
      f.who.tenantId,
      f.packageId,
      () => undefined,
    );
  let gate = await open();
  t.after(() => gate.close());
  const checked = await release(f);
  await gate.check(checked.release, f.revoked, checked.trust);
  await gate.close();
  gate = await open();
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'ledger.json'), 'utf8')).watermarks
      .entries,
    [],
  );
  const oldRelease = catalogFixture(t, undefined, {
    ...keys,
    releaseSequence: 1,
    revocationRevision: 2,
  });
  const lower = await release(oldRelease);
  await gate.check(lower.release, oldRelease.revoked, lower.trust);
  await gate.admit();
  const oldList = catalogFixture(t, undefined, {
    ...keys,
    releaseSequence: 1,
    revocationRevision: 1,
  });
  const old = await release(oldList);
  await assert.rejects(gate.check(old.release, oldList.revoked, old.trust), {
    code: 'resource.signature_invalid',
  });
  await assert.rejects(gate.admit(), { code: 'resource.signature_invalid' });
});
