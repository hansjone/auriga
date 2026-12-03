import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { startIpc, connectIpc } from '../ipc.mjs';
import { fixture, command } from './fixtures.mjs';

test(
  'linux unix IPC registers controlled child and answers snapshot',
  { skip: process.platform !== 'linux', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-unix-ipc-'));
    const f = fixture();
    const ipc = await startIpc({
      broker: f.broker,
      business: {
        call: async () => {
          throw new Error('unexpected business call');
        },
      },
      directory,
    });
    t.after(async () => {
      await ipc.close();
      await f.broker.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const channel = new PassThrough();
    await ipc.attach({
      pid: process.pid,
      stdio: [null, null, null, channel],
    });
    const line = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(
        () => reject(new Error('descriptor timeout')),
        3000,
      );
      channel.on('data', (chunk) => {
        buf += chunk;
        if (buf.includes('\n')) {
          clearTimeout(timer);
          resolve(buf.split('\n')[0]);
        }
      });
      channel.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const descriptor = JSON.parse(line);
    assert.equal(descriptor.transport, 'unix');
    assert.equal(descriptor.protocolVersion, 1);
    assert.match(descriptor.pipe, /\.sock$/);
    const client = connectIpc(descriptor);
    t.after(() => client.close());
    const result = await client.call({
      ...command(f.broker, 'snapshot'),
      shellEpoch: '00000000-0000-0000-0000-000000000000',
      requestId: randomUUID(),
    });
    assert.equal(result.snapshot.state, 'signed_out');
  },
);

test(
  'linux unix IPC reports capability mismatch instead of silent close',
  { skip: process.platform !== 'linux', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-unix-reject-'));
    const rejects = [];
    const f = fixture();
    const ipc = await startIpc({
      broker: f.broker,
      business: {},
      directory,
      onReject: (reason) => rejects.push(reason),
    });
    t.after(async () => {
      await ipc.close();
      await f.broker.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const descriptor = await ipc.issueDescriptor({ pid: process.pid });
    const socket = createConnection({ path: descriptor.pipe });
    t.after(() => {
      socket.destroy();
    });
    await once(socket, 'connect');
    socket.write(
      JSON.stringify({
        capability: 'A'.repeat(43),
        pid: process.pid,
      }) + '\n',
    );
    await once(socket, 'close');
    assert.deepEqual(rejects, ['capability_mismatch']);
  },
);

test(
  'linux unix IPC client reports missing endpoint without crashing',
  { skip: process.platform !== 'linux', timeout: 15000 },
  async () => {
    const { connectIpc } = await import('../ipc.mjs');
    const client = connectIpc({
      protocolVersion: 1,
      transport: 'unix',
      pipe:
        '/tmp/auriga-shell-auth-missing/auriga-shell-' +
        'a'.repeat(32) +
        '.sock',
      capability: 'A'.repeat(43),
      helperPath: null,
    });
    await assert.rejects(() => client.whenReady(), /shell IPC disconnected/);
    client.close();
  },
);

test(
  'linux unix IPC accepts a distinct controlled child process',
  { skip: process.platform !== 'linux', timeout: 20000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-unix-child-'));
    const f = fixture();
    const ipc = await startIpc({
      broker: f.broker,
      business: {},
      directory,
    });
    t.after(async () => {
      await ipc.close();
      await f.broker.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
          const { createConnection } = require('node:net');
          const { createInterface } = require('node:readline');
          process.on('message', (descriptor) => {
            const socket = createConnection({ path: descriptor.pipe });
            const lines = createInterface({ input: socket });
            lines.once('line', (line) => {
              const event = JSON.parse(line);
              process.send(event.ready === true ? 'ready' : 'failed');
              socket.end();
            });
            socket.write(JSON.stringify({
              capability: descriptor.capability,
              pid: process.pid,
            }) + '\\n');
          });
          process.send('waiting');
        `,
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode == null) child.kill();
    });
    const [boot] = await once(child, 'message');
    assert.equal(boot, 'waiting');
    const descriptor = await ipc.issueDescriptor(child);
    child.send(descriptor);
    const [result] = await once(child, 'message');
    assert.equal(result, 'ready');
  },
);
