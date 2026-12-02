import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import {
  attachShellAuth,
  bindControlDescriptorRenegotiation,
  shellAttachFailureReason,
} from '../runtime/shell-auth.mjs';

function makeChild() {
  const child = new EventEmitter();
  child.pid = 43210;
  child.exitCode = null;
  child.signalCode = null;
  child.connected = true;
  child.sent = [];
  child.stdio = [
    null,
    null,
    null,
    {
      destroyed: false,
      writableEnded: false,
      destroy() {
        this.destroyed = true;
      },
    },
  ];
  child.send = (message, cb) => {
    child.sent.push(message);
    cb?.();
  };
  return child;
}

test('attachShellAuth retries transient registration timeout and succeeds', async () => {
  const child = makeChild();
  const logs = [];
  let calls = 0;
  const shellAuth = {
    async attach() {
      calls++;
      if (calls === 1) throw new Error('controlled child registration timeout');
    },
    async issueDescriptor() {
      return { protocolVersion: 1, pipe: 'auriga-shell-' + '1'.repeat(32) };
    },
  };
  const ok = await attachShellAuth(shellAuth, child, {
    maxAttempts: 3,
    retryDelayMs: 1,
    wait: async () => {},
    log: (line) => logs.push(line),
    preferControlIpc: false,
  });
  assert.equal(ok, true);
  assert.equal(calls, 2);
  assert.equal(child.stdio[3].destroyed, false);
  assert.match(logs[0], /registration_timeout/);
});

test('attachShellAuth destroys fd3 after exhausting retries and allows control IPC renegotiation', async () => {
  const child = makeChild();
  const logs = [];
  let issued = 0;
  const descriptor = {
    protocolVersion: 1,
    pipe: 'auriga-shell-' + 'b'.repeat(32),
    capability: 'B'.repeat(43),
    helperPath: 'C:\\auriga\\shell-helper.exe',
  };
  const shellAuth = {
    async attach() {
      throw new Error('shell channel write failed');
    },
    async issueDescriptor() {
      issued++;
      return descriptor;
    },
  };
  const ok = await attachShellAuth(shellAuth, child, {
    maxAttempts: 2,
    retryDelayMs: 1,
    wait: async () => {},
    log: (line) => logs.push(line),
    preferControlIpc: false,
  });
  assert.equal(ok, false);
  assert.equal(child.stdio[3].destroyed, true);
  assert.ok(logs.some((line) => line.includes('channel_write_failed')));

  const replyReceived = new Promise((resolve) => {
    const origSend = child.send;
    child.send = (message, cb) => {
      origSend(message, cb);
      resolve(message);
    };
  });
  child.emit('message', {
    aurigaDesktop: 'shell-descriptor-request',
    requestId: 'req-1',
  });
  const reply = await replyReceived;
  assert.equal(issued, 1);
  assert.deepEqual(reply, {
    aurigaDesktop: 'shell-descriptor',
    requestId: 'req-1',
    descriptor,
  });

  child.emit('exit');
});

test('dsh-shutdown.mjs still delivers SIGTERM after receiving unrelated control IPC messages', async () => {
  const shutdownUrl = new URL('../runtime/dsh-shutdown.mjs', import.meta.url)
    .href;
  const child = spawn(
    process.execPath,
    [
      '--import',
      shutdownUrl,
      '-e',
      "process.on('SIGTERM', () => { process.send({ gotSigterm: true }); process.exit(0); }); process.send({ ready: true }); setInterval(() => {}, 1000);",
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  const events = [];
  const exited = new Promise((resolve) =>
    child.once('exit', (code) => resolve(code)),
  );
  await new Promise((resolve) => {
    child.on('message', (msg) => {
      events.push(msg);
      if (msg?.ready) resolve();
    });
  });
  // Unrelated control IPC message must not consume the shutdown listener.
  child.send({ aurigaDesktop: 'shell-descriptor', requestId: 'r1' });
  child.send({ aurigaDesktop: 'stop' });
  const code = await exited;
  assert.equal(code, 0);
  assert.ok(events.some((e) => e?.gotSigterm === true));
});

test('shellAttachFailureReason classifies errors without leaking details', () => {
  assert.equal(
    shellAttachFailureReason(
      new Error('controlled child registration timeout'),
    ),
    'registration_timeout',
  );
  assert.equal(
    shellAttachFailureReason(new Error('shell IPC unavailable')),
    'ipc_unavailable',
  );
  assert.equal(
    shellAttachFailureReason(new Error('unexpected secret=xyz')),
    'attach_failed',
  );
  assert.equal(typeof bindControlDescriptorRenegotiation, 'function');
});
