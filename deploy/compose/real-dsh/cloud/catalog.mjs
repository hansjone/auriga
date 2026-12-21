import { randomBytes } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { send } from './channel.mjs';

// The member process has no platform credential or resource service address.
// Each local HTTP request needs a fresh signed reverse connection from the
// same Edge lease. Never multiplex a socket between members or requests.
export function catalogRelay(worker, path, fail) {
  const pending = new Map();
  const clients = new Set();
  const server = createServer({ pauseOnConnect: true }, (client) => {
    client.on('error', () => client.destroy());
    const grant = worker.member ? worker.grant : worker.activeCatalogGrant?.();
    if (!grant?.active || !grant.ready || clients.size >= 8)
      return client.destroy();
    const nonce = randomBytes(32).toString('hex');
    clients.add(client);
    grant.catalogStreams.add(client);
    const timeout = setTimeout(() => client.destroy(), 8000);
    pending.set(nonce, { client, grant, timeout });
    client.once('close', () => {
      clearTimeout(timeout);
      clients.delete(client);
      grant.catalogStreams.delete(client);
      pending.delete(nonce);
    });
    try {
      send(grant.socket, { catalog: nonce });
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
      const ownerMatch = worker.member
        ? grant === worker.grant
        : worker.hasCatalogGrant?.(grant);
      if (
        !item ||
        item.grant !== grant ||
        !ownerMatch ||
        !grant.active ||
        !grant.ready ||
        item.client.destroyed ||
        socket.destroyed
      )
        throw new Error('Catalog request no longer active');
      pending.delete(nonce);
      clearTimeout(item.timeout);
      const { client } = item;
      grant.catalogStreams.add(socket);
      client.once('close', () => socket.destroy());
      socket.once('close', () => {
        grant.catalogStreams.delete(socket);
        if (!socket.readableEnded) client.destroy();
      });
      send(socket, { ready: true });
      client.pipe(socket);
      socket.pipe(client);
    },
  };
}
