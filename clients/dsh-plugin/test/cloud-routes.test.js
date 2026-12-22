import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import { createCloudRoutes } from '../src/local/cloud-routes.js';

test('cloud status and messaging use only the active admitted worker, independent of desktop login', async () => {
  let denied,
    origin = true;
  const network = {
    status: {
      connected: true,
      messagingState: 'ready',
      systemAddress: 'example',
    },
    messagingUI: () => ({
      snapshot: () => ({ unread: 2 }),
      setReceive: (input) => input,
    }),
  };
  let worker = network;
  const handler = createCloudRoutes(
    {
      nativeAuth: { requestRejection: () => denied },
      sameOrigin: () => origin,
    },
    () => worker,
  );
  async function call(path, csrf, body) {
    const req = Object.assign(
      Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
      {
        url: '/auriga/shell/' + path,
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'x-auriga-csrf': csrf },
      },
    );
    const reply = { status: 0, body: null };
    await handler(req, {
      writeHead(code) {
        reply.status = code;
      },
      end(content) {
        reply.body = JSON.parse(content);
      },
    });
    return reply;
  }
  const { body } = await call('status');
  assert.equal(body.loggedIn, false);
  assert.deepEqual(body.network, network.status);
  assert.ok(body.csrf);
  assert.equal((await call('messaging/snapshot')).body.unread, 2);
  const input = { local: '1', enabled: true };
  assert.equal((await call('messaging/receive', 'bad', input)).status, 403);
  assert.deepEqual(
    (await call('messaging/receive', body.csrf, input)).body,
    input,
  );
  assert.equal((await call('command', body.csrf, {})).status, 404);
  assert.equal((await call('mail/snapshot')).status, 404);
  denied = 401;
  assert.equal((await call('status')).status, 401);
  denied = undefined;
  origin = false;
  assert.equal((await call('messaging/receive', body.csrf, input)).status, 403);
  origin = true;
  worker = { ...network };
  assert.equal((await call('messaging/receive', body.csrf, input)).status, 403);
  const next = (await call('status')).body;
  assert.notEqual(next.cloudGeneration, body.cloudGeneration);
  assert.notEqual(next.csrf, body.csrf);
  worker.status = { ...network.status, systemAddress: 'other' };
  assert.equal((await call('messaging/receive', next.csrf, input)).status, 403);
  worker = undefined;
  assert.equal((await call('messaging/snapshot')).status, 401);
});
