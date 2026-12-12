import { createConnection, createServer } from 'node:net';

/** Fixed endpoints only. Never read an address from a stream crossing namespaces. */
export async function listenBridge(address, onSocket) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    onSocket(socket);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  server.unref();
  const disconnect = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    disconnect,
    close() {
      return new Promise((resolve) => {
        server.close(resolve);
        disconnect();
      });
    },
  };
}

/** Forward the browser stream or the local HTTP proxy, including upgrades. */
export function forwardBridge(socket, address, fallback) {
  const next = createConnection(address);
  const stop = () => next.destroy();
  socket.once('close', stop);
  next.once('error', (error) => {
    if (fallback && !socket.destroyed && error.code === 'ECONNREFUSED') {
      socket.off('close', stop);
      forwardBridge(socket, fallback);
    } else socket.destroy();
  });
  next.once('connect', () => {
    next.once('close', () => socket.destroy());
    socket.pipe(next).pipe(socket);
  });
}
