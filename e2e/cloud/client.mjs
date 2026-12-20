// CI only. Real cloud supervisor, socket handshake and worker lifecycle.
// Substitute the upstream web app only, so platform CI does not build a DSH release.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { supervise } from './cloud/supervisor.mjs';
import { apply } from './cloud/entry.mjs';
import { acceptProbe } from './probe.mjs';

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
    acceptProbe(key, socket, head);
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
