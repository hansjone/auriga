import { randomBytes } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { send } from './channel.mjs';

// Cloud 1+N message network relay (ADR 0026):
// Each local HTTP or WebSocket-upgrade connection on network.sock triggers a
// fresh signed reverse NETWORK connection from Edge on the active grant.
export function networkRelay(worker, path, fail) {
  const pending = new Map();
  const clients = new Set();
  const server = createServer({ pauseOnConnect: true }, (client) => {
    client.on('error', () => client.destroy());
    const grant = worker.grant;
    if (!grant?.active || !grant.ready || !grant.network || clients.size >= 8)
      return client.destroy();
    const nonce = randomBytes(32).toString('hex');
    clients.add(client);
    grant.networkStreams.add(client);
    const timeout = setTimeout(() => client.destroy(), 8000);
    pending.set(nonce, { client, grant, timeout });
    client.once('close', () => {
      clearTimeout(timeout);
      clients.delete(client);
      grant.networkStreams.delete(client);
      pending.delete(nonce);
    });
    try {
      send(grant.socket, { network: nonce });
    } catch {
      client.destroy();
    }
  });
  return {
    async listen() {
      server.listen(path);
      await once(server, 'listening');
      server.on('error', fail);
      chmodSync(path, 0o600);
    },
    close() {
      server.close();
      for (const client of clients) client.destroy();
    },
    attach(nonce, grant, socket) {
      const item = pending.get(nonce);
      if (
        !item ||
        item.grant !== grant ||
        grant !== worker.grant ||
        !grant.network ||
        !grant.active ||
        !grant.ready ||
        item.client.destroyed ||
        socket.destroyed
      )
        throw new Error('Network request no longer active');
      pending.delete(nonce);
      clearTimeout(item.timeout);
      const { client } = item;
      grant.networkStreams.add(socket);
      client.once('close', () => socket.destroy());
      socket.once('close', () => {
        grant.networkStreams.delete(socket);
        if (!socket.readableEnded) client.destroy();
      });
      send(socket, { ready: true });
      client.pipe(socket);
      socket.pipe(client);
    },
  };
}
