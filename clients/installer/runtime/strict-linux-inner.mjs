import { isMainThread } from 'node:worker_threads';
import { forwardBridge, listenBridge } from './strict-linux-relay.mjs';

// Node inherits --import in workers and some fork() targets. Only the first
// exec in a freshly isolated namespace owns the loopback listeners.
if (isMainThread && process.env.AURIGA_LINUX_BRIDGE) {
  const { proxy, inbound, outbound, port } = JSON.parse(
    process.env.AURIGA_LINUX_BRIDGE,
  );
  delete process.env.AURIGA_LINUX_BRIDGE;
  await listenBridge({ host: '127.0.0.1', port: proxy }, (socket) =>
    forwardBridge(socket, { path: outbound }),
  );
  await listenBridge({ path: inbound }, (socket) =>
    forwardBridge(socket, { host: '127.0.0.1', port }, { host: '::1', port }),
  );
}
