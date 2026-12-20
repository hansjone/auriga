// CI only. Real cloud supervisor, socket handshake and worker lifecycle.
// Substitute the upstream web app only, so platform CI does not build a DSH release.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { supervise } from './cloud/supervisor.mjs';
import { apply } from './cloud/entry.mjs';

if (process.argv[2] === 'cloud') {
  await supervise((home, _patch, env) => {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    return spawn(process.execPath, [fileURLToPath(import.meta.url), 'client'], {
      cwd: home,
      detached: true,
      stdio: 'inherit',
      env: { ...process.env, HOME: home, ...env },
    });
  });
} else if (process.argv[2] === 'client') {
  startClient();
} else throw new Error('Expected cloud client mode');

function startClient() {
  const port = Number(process.env.AURIGA_CLOUD_PORT);
  const origin = 'http://127.0.0.1:' + port;
  const auth = 'dsh-auth-e2e=' + randomUUID();
  const launch = '/?token=' + randomUUID();
  const authenticated = (request) =>
    request.headers.cookie === auth && !request.headers.authorization;
  const server = createServer((request, response) => {
    if (request.url === launch) {
      response
        .writeHead(303, {
          location: '/',
          'set-cookie': auth + '; Path=/; HttpOnly',
        })
        .end();
      return;
    }
    if (!authenticated(request)) {
      response.writeHead(401).end();
      return;
    }
    const mode =
      process.env.AURIGA_CLOUD_SHARED === '1'
        ? 'shared'
        : process.env.AURIGA_CLOUD_MEMBER === '1'
          ? 'personal'
          : 'maintenance';
    const network =
      process.env.AURIGA_CLOUD_NETWORK_PAUSED === '1' ? 'paused' : 'enabled';
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        '<html><head></head><body data-mode="' +
          mode +
          '" data-network="' +
          network +
          '"><script type="module">window.__DSH_BOOT__ = {};</script></body></html>',
      );
  });
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const key = request.headers['sec-websocket-key'];
    if (!authenticated(request) || request.url !== '/ws' || !key)
      return socket.destroy();
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    );
    // The transport probe only sends masked, unfragmented pings.
    let data = Buffer.alloc(0);
    function ping(chunk) {
      data = Buffer.concat([data, chunk]);
      while (data.length >= 2) {
        const len = data[1] & 127;
        if (data[0] !== 0x89 || !(data[1] & 128) || len > 125)
          return socket.destroy();
        if (data.length < 6 + len) return;
        const reply = Buffer.from(data.subarray(6, 6 + len));
        for (let i = 0; i < len; i++) reply[i] ^= data[2 + (i % 4)];
        socket.write(Buffer.concat([Buffer.from([0x8a, len]), reply]));
        data = data.subarray(6 + len);
      }
    }
    socket.on('data', ping);
    ping(head);
  });
  server.listen(port, '127.0.0.1', () => {
    apply({
      webServer: { getOrigin: () => origin },
      emit: (_server, _event, _origin, entries) =>
        entries.push({ open: true, label: 'dsh web', url: origin + launch }),
      get() {},
      inject() {},
      effect() {},
    });
  });
}
