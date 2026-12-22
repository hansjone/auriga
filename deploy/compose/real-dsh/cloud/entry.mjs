import { ensureModel } from './model.mjs';
import {
  chmodSync,
  lstatSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { checkLogin, clearStaleSocket } from './readiness.mjs';
import { frames, send } from './channel.mjs';
import { clientIdle, samplePeriod } from './activity.mjs';
import { installTaskIdentity, taskClient } from './task.mjs';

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
  const channel = process.env.AURIGA_CLOUD_CHANNEL;
  // DSH has captured its launch snapshot for credentials-local. Do not pass
  // the temporary key through process.env to tools launched later.
  if (channel) delete process.env.AURIGA_CLOUD_MODEL_KEY;
  const member = process.env.AURIGA_CLOUD_MEMBER === '1';
  const port = channel ? Number(process.env.AURIGA_CLOUD_PORT) : 7860;
  if (member && !channel) throw new Error('Missing cloud task channel');
  const origin = ctx.webServer.getOrigin();
  if (origin !== 'http://127.0.0.1:' + port)
    throw new Error('Unexpected DSH listener');
  let control, samples, toolsIdle;
  if (channel) {
    control = connect(channel);
    control.on('error', () => control.destroy());
    control.on('close', () => {
      if (!closed) process.kill(process.pid, 'SIGTERM');
    });
    let changes = Promise.resolve();
    const onControl = member
      ? undefined
      : (message) => {
          if (
            typeof message?.paused !== 'boolean' ||
            !Number.isSafeInteger(message.sequence)
          )
            throw new Error();
          const { paused, sequence } = message;
          changes = changes.then(async () => {
            process.env.AURIGA_CLOUD_NETWORK_PAUSED = paused ? '1' : '0';
            const pending = [];
            try {
              process.emit('auriga:cloud-network', paused, pending);
              await Promise.all(pending);
            } catch {
              process.env.AURIGA_CLOUD_NETWORK_PAUSED = '1';
              send(control, { failed: true, sequence });
              return;
            }
            send(control, { paused, sequence });
          });
          return changes;
        };
    const current = taskClient(control, { onControl });
    ctx.inject(['shellEnv', 'tools'], (child) => {
      toolsIdle = installTaskIdentity(child, current);
    });
  }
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
    clearInterval(samples);
    control?.destroy();
    relay.close();
    if (published && lstatSync(login, { throwIfNoEntry: false })?.isFile())
      unlinkSync(login);
  });
  // Wait for providers to register, outside the loader's own activation queue.
  Promise.resolve(ctx.get('loader')?.await())
    .then(async () => {
      if (closed) return;
      if (channel && process.env.AURIGA_CLOUD_NETWORK) {
        try {
          await ensureModel(
            ctx.get('settings'),
            Number(process.env.AURIGA_CLOUD_MODEL_PORT),
          );
        } catch {
          console.error('Auriga cloud model setup failed');
        }
        if (closed) return;
      }
      const entries = [];
      ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries);
      const entry = entries.find(
        (item) => item.open && item.label === 'dsh web',
      );
      if (!entry) throw new Error('Native DSH login unavailable');
      const cookie = await checkLogin(entry.url, fetch, port);
      if (closed) return;
      if (member) {
        send(control, { ready: true, cookie });
        if (process.env.AURIGA_CLOUD_SHARED === '1') {
          let sampling = false;
          samples = setInterval(async () => {
            if (sampling) return;
            sampling = true;
            try {
              const idle = await clientIdle(ctx, toolsIdle);
              if (!closed) send(control, { idle });
            } catch {
              clearInterval(samples);
            } finally {
              sampling = false;
            }
          }, samplePeriod);
          samples.unref();
        }
        return;
      }
      await clearStaleSocket(socket);
      if (closed) return;
      await new Promise((resolve, reject) => {
        relay.once('error', reject);
        relay.listen(socket, resolve);
      });
      if (closed) return;
      chmodSync(socket, 0o600);
      if (control) {
        send(control, { ready: true, cookie });
        return;
      }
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
