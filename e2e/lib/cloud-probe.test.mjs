import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { acceptProbe } from '../cloud/probe.mjs';
import { openWebSocket } from './ws-client.mjs';

test('an idle cloud socket still answers probes after a masked keepalive', async (t) => {
  const server = createServer();
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    t.after(() => socket.destroy());
    acceptProbe(request.headers['sec-websocket-key'], socket, head);
    socket.on('data', (data) => {
      if (data[0] === 0x8a) server.emit('keepalive');
    });
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const ws = await openWebSocket({
    hostname: '127.0.0.1',
    port: server.address().port,
    hostHeader: 'localhost',
    path: '/ws',
    headers: {},
    keepAliveMs: 80,
    timeoutMs: 3000,
  });
  t.after(() => ws.close());
  await ws.probe(3000);
  await once(server, 'keepalive', { signal: AbortSignal.timeout(3000) });
  assert.equal((await ws.probe(3000)).kind, 'ping-pong');
  assert.equal(ws.closedInfo(), null);
});

test('only masked, final Ping and Pong frames are valid in the fixture', () => {
  function attach(head) {
    const output = [];
    const peer = new EventEmitter();
    peer.destroy = () => output.push('closed');
    peer.write = (value) => output.push(value);
    acceptProbe('test', peer, head);
    output.shift(); // handshake
    return { output, peer };
  }
  const { output, peer } = attach(Buffer.from([0x8a, 0x81, 1]));
  peer.emit('data', Buffer.from([2, 3, 4, 6, 0x89, 0x81, 1, 2, 3, 4]));
  assert.deepEqual(output, []);
  peer.emit('data', Buffer.from([6]));
  assert.deepEqual(output, [Buffer.from([0x8a, 1, 7])]);
  for (const header of [
    [0x89, 0],
    [0x8a, 0],
    [0x09, 0x80],
    [0x81, 0x80],
    [0x8a, 0xfe],
  ]) {
    assert.deepEqual(attach(Buffer.from(header)).output, ['closed']);
  }
});
