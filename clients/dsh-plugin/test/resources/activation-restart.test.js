import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService, createResourceHandler } from './broker-fixture.js';

test('skill apply activates directly without waiting for guardian approval or activation-restart sidecars', async (t) => {
  const f = catalogFixture(t);
  const service = catalogService({ ...f, privateSkills: {}, host: {} });
  const g = join(f.home, 'auriga/guardian');
  Object.assign(f.state.guardian, {
    state: 'private_only',
    processStopped: true,
    viewCleared: true,
    newSessionRequired: true,
  });
  writeFileSync(join(g, 'state.json'), JSON.stringify(f.state));
  writeFileSync(join(g, 'activation-restart.json'), '{');

  await service.apply({
    packageId: f.packageId,
    versionId: f.versionId,
    action: 'install',
    revision: 0,
    key: 'activation-restart',
  });
  assert.equal(f.desktop.awaitingGuardian(f.who, [f.getRow()]), false);
  assert.equal(existsSync(join(f.active, 'example/SKILL.md')), true);
  const list = await service.list();
  assert.equal(list.items[0].activationRestart, undefined);
  assert.equal(list.items[0].state, 'pending_restart');
});

test('the desktop restart route binds the authenticated owner and waits for launcher acceptance', async (t) => {
  const f = catalogFixture(t);
  const requestId = '3cca4a41-1534-4df7-9148-3708b22e893b';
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
              requestId,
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
    calls.map(({ identity, decision, requestId: id }) => ({
      identity,
      decision,
      requestId: id,
    })),
    [
      { identity: f.who, decision: 'restart', requestId },
      { identity: f.who, decision: 'later', requestId },
    ],
  );
  assert.notEqual(calls[0].operationId, calls[1].operationId);
});
