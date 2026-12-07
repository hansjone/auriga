import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { createFileLedgerStore } from '../../src/network/host/store.js';
import { openPluginReleaseLedger } from '../../src/resources/plugin-release-gate.js';

async function release(f) {
  const roots = await f.roots();
  const entries = (map) =>
    [...map].map(([kid, key]) => ({
      kid,
      publicKeySpkiBase64: key
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
    }));
  return {
    trust: {
      release: entries(roots.releaseKeys),
      revocation: entries(roots.revocationKeys),
    },
    release: {
      protocol: 2,
      envelope: f.resource.envelope,
      rawManifest: f.raw.toString('utf8'),
      artifactBytes: { [f.resource.artifacts[0].artifactId]: f.tarball },
      expected: f.resource.identity,
      now: new Date().toISOString(),
    },
  };
}

test('catalog admission records release metadata durably without blocking on expired envelopes or watermarks', async (t) => {
  const keys = {
    release: generateKeyPairSync('ed25519'),
    revocation: generateKeyPairSync('ed25519'),
    desktop: false,
    kind: 'plugin',
    nowMillis: Date.now() - 48 * 3600 * 1000,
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
  await gate.admit();
  await gate.close();
  gate = await open();
  const persisted = JSON.parse(
    readFileSync(join(directory, 'ledger.json'), 'utf8'),
  ).watermarks;
  assert.equal(persisted.entries[0].releaseSequence, 2);

  // Lower release sequences and expired envelopes are accepted for version tracking.
  const other = catalogFixture(t, undefined, { ...keys, releaseSequence: 1 });
  const lower = await release(other);
  await gate.check(lower.release, other.revoked, lower.trust);
  await gate.admit();
  assert.equal(
    JSON.parse(readFileSync(join(directory, 'ledger.json'), 'utf8')).watermarks
      .entries[0].releaseSequence,
    1,
  );
});

test('abandoned native installation does not persist watermarks before admit', async (t) => {
  const keys = {
    release: generateKeyPairSync('ed25519'),
    revocation: generateKeyPairSync('ed25519'),
    desktop: false,
    kind: 'plugin',
    nowMillis: Date.now(),
  };
  const f = catalogFixture(t, undefined, { ...keys, releaseSequence: 2 });
  const directory = join(f.home, 'release-ledger');
  const gate = await openPluginReleaseLedger(
    await createFileLedgerStore({ dir: directory }).open(),
    f.who.tenantId,
    f.packageId,
    () => undefined,
  );
  t.after(() => gate.close());
  const checked = await release(f);
  await gate.check(checked.release, f.revoked, checked.trust);
  assert.equal(existsSync(join(directory, 'ledger.json')), false);
});
