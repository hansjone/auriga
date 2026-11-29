import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectIpc } from '../ipc.mjs';

test('IPC replacement rejects old work and never replays calls or subscriptions', async (t) => {
  const pipe =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\auriga-test-${randomUUID()}`
      : join(tmpdir(), `auriga-test-${randomUUID()}.sock`);
  const sockets = new Set();
  const requests = [];
  let connections = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    connections++;
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    createInterface({ input: socket }).on('line', (line) => {
      const value = JSON.parse(line);
      if (value.capability) socket.write('{"ready":true}\n');
      else {
        requests.push(value);
        if (value.action === 'snapshot')
          socket.write(
            JSON.stringify({ requestId: value.requestId, type: 'snapshot' }) +
              '\n',
          );
      }
    });
  });
  await new Promise((resolve) => server.listen(pipe, resolve));
  const ipc = connectIpc({ transport: 'unix', pipe, capability: 'test-only' });
  t.after(async () => {
    ipc.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  await ipc.call({ requestId: randomUUID(), action: 'snapshot' });
  let disconnected = 0;
  await ipc.subscribe(
    { requestId: randomUUID(), action: 'subscribe' },
    (value) => {
      if (value === null) disconnected++;
    },
  );
  const pending = ipc.call({
    requestId: randomUUID(),
    call: { operation: 'mutation' },
  });
  const rejected = assert.rejects(pending, /disconnected/);
  // Let call enter the old transport before replacing it.
  await new Promise((resolve) => setImmediate(resolve));
  ipc.reconnect();
  await rejected;
  await ipc.call({ requestId: randomUUID(), action: 'snapshot' });
  assert.equal(connections, 2);
  assert.equal(disconnected, 1);
  assert.ok(requests.filter((value) => value.call).length <= 1);
  assert.ok(
    requests.filter((value) => value.action === 'subscribe').length <= 1,
  );
  ipc.close();
  assert.throws(() => ipc.reconnect(), /disconnected/);
});
