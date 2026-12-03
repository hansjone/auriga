import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';

async function prepared(t) {
  const f = catalogFixture(t);
  const service = catalogService({ ...f, privateSkills: {}, host: {} });
  await service.apply({
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'activation-restart',
  });
  const g = join(f.home, 'auriga/guardian');
  Object.assign(f.state.guardian, {
    state: 'private_only',
    processStopped: true,
    viewCleared: true,
    newSessionRequired: true,
  });
  writeFileSync(join(g, 'state.json'), JSON.stringify(f.state));
  const ledger = JSON.parse(readFileSync(join(f.directory, 'ledger.json')));
  const dir = join(f.directory, 'transactions');
  const txPath = readdirSync(dir)
    .map((file) => join(dir, file))
    .find((p) => JSON.parse(readFileSync(p)).phase === 'prepared');
  const tx = JSON.parse(readFileSync(txPath));
  writeFileSync(
    txPath,
    JSON.stringify({
      ...tx,
      recordedAt: new Date(Date.now() - 600000).toISOString(),
    }),
  );
  const file = join(g, 'activation-restart.json');
  const intent = {
    schemaVersion: 1,
    state: 'pending',
    ...f.who,
    ledgerRevision: ledger.revision,
    selectionRevision: ledger.selectionRevision,
    generation: ledger.generation,
  };
  return { f, service, intent, file };
}

test('exact supervisor intent keeps a staged skill waiting past timeout; never grants a permit or reports restart as an installation state', async (t) => {
  const { f, service, intent, file } = await prepared(t);
  for (const state of ['pending', 'deferred']) {
    writeFileSync(file, JSON.stringify({ ...intent, state }));
    const list = await service.list();
    assert.equal(list.items[0].activationRestart, state);
    assert.equal(list.items[0].state, 'applying');
    assert.equal(list.pendingRestart, false);
    f.desktop.failGuardianWait(f.who, [f.getRow()]);
    assert.equal(f.desktop.read(f.who).installations[0].state, 'applying');
    assert.equal(existsSync(join(f.active, 'example/SKILL.md')), false);
  }
  // A real, independently issued permit is still needed to activate staged bytes.
  f.allow();
  const list = await service.list();
  assert.equal(list.items[0].activationRestart, undefined);
  assert.equal(existsSync(join(f.active, 'example/SKILL.md')), true);
});

test('stale or malformed user intent cannot mask a stranded prepared transaction', async (t) => {
  const { f, service, intent, file } = await prepared(t);
  for (const change of [
    { tenantId: f.who.ownerId },
    { ownerId: f.who.hostId },
    { hostId: f.who.ownerId },
    { ledgerRevision: intent.ledgerRevision + 1 },
    { selectionRevision: intent.selectionRevision + 1 },
    { generation: intent.generation + 1 },
    { state: 'consented' },
    { schemaVersion: 2 },
  ]) {
    writeFileSync(file, JSON.stringify({ ...intent, ...change }));
    assert.throws(() => f.desktop.awaitingGuardian(f.who, [f.getRow()]), {
      guardianWaitExpired: true,
    });
  }
  writeFileSync(file, '{');
  const list = await service.list();
  assert.equal(list.items[0].activationRestart, undefined);
  assert.equal(f.desktop.read(f.who).installations[0].state, 'failed');
});
