import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resourceFixture, id } from './resource-fixture.mjs';
import { tempBase } from './helpers.mjs';
import { Supervisor } from '../runtime/supervisor.mjs';
import { resourcePluginControl } from '../runtime/resource-plugins.mjs';
import { durableJson } from '../runtime/host-lock.mjs';

for (const event of [
  'revoked',
  'identity_changed',
  'lease_expired',
  'pending_isolation',
]) {
  test(`plugin-only ${event} never stops DSH or changes local plugin inputs`, async (t) => {
    const f = resourceFixture(tempBase(t), Date.now(), 3600000, true);
    const profileFile = join(f.home, 'profiles/auriga/package.json');
    mkdirSync(join(profileFile, '..'), { recursive: true });
    const original = JSON.stringify({
      dependencies: { '@example/catalog-plugin': 'file:verified.tgz' },
    });
    writeFileSync(profileFile, original);
    let stops = 0;
    const control = resourcePluginControl({
      home: f.home,
      trust: f.trust,
      profileFile,
      remove: () => {
        throw new Error('must not remove');
      },
    });
    const supervisor = new Supervisor(
      f.home,
      {
        record: { launcher: null, root: null, children: [] },
        isStopped: async () => true,
        stopTree: async () => {
          stops++;
        },
      },
      f.trust,
      { ...control, time: () => ({ bootId: id(9), monotonicMillis: 1000 }) },
    );
    await supervisor.prepare();
    assert.equal(supervisor.guardian.read(), null);
    if (event === 'revoked') {
      f.cache(
        JSON.stringify(
          f.revocations(2, [
            {
              packageId: id(2),
              versionId: id(4),
              digest: f.ref.identity.manifestDigest,
            },
          ]),
        ),
      );
    } else if (event === 'identity_changed') {
      supervisor.shellSnapshot = () => ({ state: 'revoked' });
    } else if (event === 'lease_expired') {
      supervisor.now = () => Date.now() + 7200000;
    } else {
      // Simulate legacy state without requiring old plugin authorization to be replayed.
      const legacy = {
        guardian: { state: 'isolating' },
        pendingIsolation: { phase: 'rename_pending' },
        lastDisableReceiptId: id(12),
      };
      supervisor.guardian.read = () => legacy;
      await supervisor.prepare();
      assert.equal(legacy.pendingIsolation.phase, 'rename_pending');
    }
    await supervisor.reconcile();
    await control.clearPlugins();
    assert.equal(stops, 0);
    assert.equal(readFileSync(profileFile, 'utf8'), original);
    assert.equal(control.pluginsCleared(), false);
  });
}

test('mixed ledger ignores invalid plugin authorization while verifying shared skills', async (t) => {
  const f = resourceFixture(tempBase(t));
  const plugin = globalThis.structuredClone(f.ledger.installations[0]);
  plugin.resource.identity.kind = 'plugin';
  plugin.resource.identity.packageId = id(20);
  plugin.resource.envelope.signature.value = 'A'.repeat(86);
  plugin.resource.lease.expiresAt = '2000-01-01T00:00:00.000Z';
  f.ledger.installations.push(plugin);
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  let stops = 0;
  const supervisor = new Supervisor(
    f.home,
    {
      record: { launcher: null, root: null, children: [] },
      isStopped: async () => true,
      stopTree: async () => {
        stops++;
      },
    },
    f.trust,
    { time: () => ({ bootId: id(9), monotonicMillis: 1000 }) },
  );
  await supervisor.prepare();
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert.equal(supervisor.marks().entries.length, 1);
  await supervisor.reconcile(true);
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert.equal(stops, 0);
});

test('tampered cleanup metadata cannot trigger a legacy plugin mutation', async (t) => {
  const f = resourceFixture(tempBase(t), Date.now(), 3600000, true);
  const profileFile = join(f.home, 'profiles/auriga/package.json');
  mkdirSync(join(profileFile, '..'), { recursive: true });
  writeFileSync(
    profileFile,
    JSON.stringify({
      dependencies: { '@example/catalog-plugin': 'file:verified.tgz' },
    }),
  );
  f.ref.envelope.signature.value = 'A'.repeat(86);
  durableJson(join(f.directory, 'ledger.json'), f.ledger);
  const control = resourcePluginControl({
    home: f.home,
    profileFile,
    trust: f.trust,
    remove: () => {
      throw new Error('must not remove');
    },
  });
  assert.throws(() => control.pluginsCleared(), /plugin manifest binding/);
  await control.clearPlugins();
});
