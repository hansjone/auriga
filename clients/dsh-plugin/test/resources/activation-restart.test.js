import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService, createResourceHandler } from './broker-fixture.js';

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
    requestId: '3cca4a41-1534-4df7-9148-3708b22e893b',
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
    assert.equal(list.items[0].activationRestart, 'unavailable');
    assert.equal(list.items[0].activationRestartRequestId, undefined);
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

test('the desktop restart route binds the authenticated owner and waits for launcher acceptance', async (t) => {
  const { f, intent, file, service } = await prepared(t);
  const flag = 'AURIGA_DESKTOP_SKILL_RESTART';
  const oldFlag = process.env[flag];
  const descriptors = ['send', 'connected'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(process, key),
  ]);
  t.after(() => {
    if (oldFlag === undefined) delete process.env[flag];
    else process.env[flag] = oldFlag;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(process, key, descriptor);
      else delete process[key];
    }
  });
  process.env[flag] = '1';
  let accept = false;
  const calls = [];
  Object.defineProperties(process, {
    connected: { configurable: true, value: true },
    send: {
      configurable: true,
      value(message, _handle, _options, callback) {
        calls.push(message);
        callback(null);
        process.emit('message', {
          aurigaDesktop: 'skill-restart-result',
          operationId: message.operationId,
          accepted: accept,
        });
      },
    },
  });
  writeFileSync(file, JSON.stringify(intent));
  const row = (await service.list()).items[0];
  assert.equal(row.activationRestart, 'pending');
  assert.equal(row.activationRestartRequestId, intent.requestId);

  let nativeRejection;
  const handler = createResourceHandler({
    current: f.current,
    auth: { requestRejection: () => nativeRejection },
  });
  const post = async (headers = {}, body = {}) => {
    let status;
    await handler(
      {
        url: '/auriga/resources/catalog/skill-restart',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-auriga-catalog': '1',
          'sec-fetch-site': 'same-origin',
          ...headers,
        },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(
            JSON.stringify({
              requestId: intent.requestId,
              decision: 'restart',
              ...body,
            }),
          );
        },
      },
      {
        writeHead: (code) => {
          status = code;
        },
        end() {},
      },
    );
    return status;
  };
  nativeRejection = 403;
  assert.equal(await post(), 403);
  nativeRejection = undefined;
  assert.equal(await post({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await post({}, { identity: f.who }), 400);
  assert.equal(calls.length, 0);
  assert.equal(await post(), 409);
  accept = true;
  assert.equal(await post({}, { decision: 'later' }), 202);
  assert.deepEqual(
    calls.map(({ identity, decision, requestId }) => ({
      identity,
      decision,
      requestId,
    })),
    [
      { identity: f.who, decision: 'restart', requestId: intent.requestId },
      { identity: f.who, decision: 'later', requestId: intent.requestId },
    ],
  );
  assert.notEqual(calls[0].operationId, calls[1].operationId);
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
