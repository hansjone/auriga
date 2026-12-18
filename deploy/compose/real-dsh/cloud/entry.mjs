import {
  chmodSync,
  lstatSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { checkLogin, clearStaleSocket } from './readiness.mjs';

// The CLI only mounts this directory inside a root-private deployment root.
// Preserve native Host, Origin, cookies and WebSocket checks byte-for-byte.
export const name = 'auriga-cloud-entry';
export const inject = [
  'webServer',
  'webApp',
  'connection',
  'workspaceController',
];
const socket = '/run/auriga/cloud/entry.sock';
const login = '/tmp/auriga-maintenance.url';

export function apply(ctx) {
  const origin = ctx.webServer.getOrigin();
  if (origin !== 'http://127.0.0.1:7860')
    throw new Error('Unexpected DSH listener');
  const relay = createServer((client) => {
    const target = connect({ host: '127.0.0.1', port: 7860 });
    const close = () => {
      client.destroy();
      target.destroy();
    };
    client.on('error', close).on('close', close);
    target.on('error', close).on('close', close);
    target.pipe(client).pipe(target);
  });
  let closed = false;
  let published = false;
  ctx.effect(() => () => {
    closed = true;
    relay.close();
    if (published && lstatSync(login, { throwIfNoEntry: false })?.isFile())
      unlinkSync(login);
  });
  // Wait for providers to register, outside the loader's own activation queue.
  Promise.resolve(ctx.get('loader')?.await())
    .then(async () => {
      if (closed) return;
      const entries = [];
      ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries);
      const entry = entries.find(
        (item) => item.open && item.label === 'dsh web',
      );
      if (!entry) throw new Error('Native DSH login unavailable');
      await checkLogin(entry.url);
      if (closed) return;
      await clearStaleSocket(socket);
      if (closed) return;
      await new Promise((resolve, reject) => {
        relay.once('error', reject);
        relay.listen(socket, resolve);
      });
      if (closed) return;
      chmodSync(socket, 0o600);
      // Native plugins run with this same operator identity. The URL lives
      // only on private tmpfs, including across a native process reload.
      const tmp = login + '.' + crypto.randomUUID();
      writeFileSync(tmp, entry.url, { flag: 'wx', mode: 0o600 });
      renameSync(tmp, login);
      published = true;
      console.log('Auriga Linux DSH ready on private socket');
    })
    .catch(() => {
      if (closed) return;
      console.error('Auriga Linux DSH could not open private entry');
      process.exitCode = 1;
      process.kill(process.pid, 'SIGTERM');
    });
}
