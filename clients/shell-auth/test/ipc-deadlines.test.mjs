import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { startIpc } from '../ipc.mjs';

const windows = { skip: process.platform !== 'win32' };

// Keep helper replies under test control. No OS pipe, broker or login is needed.
function startFixture(t) {
  const helper = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill() {
      this.exitCode = 0;
      this.stdout.end();
      this.emit('exit', 0);
    },
  });
  const registrations = [];
  helper.stdin.on('data', (line) => {
    const { register } = JSON.parse(line);
    if (register) registrations.push(register);
  });
  let pipe;
  const spawn = t.mock.method(childProcess, 'spawn', (_, args) => {
    pipe = args[1];
    return helper;
  });
  syncBuiltinESMExports();
  try {
    const start = startIpc({ helper: 'fixture', business: { host: {} } });
    const reply = (message) =>
      helper.stdout.write(JSON.stringify(message) + '\n');
    return {
      start,
      registrations,
      listen: () => reply({ listening: pipe }),
      register: (pid) => reply({ registered: pid }),
    };
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
}

test(
  'Windows IPC releases handshake and registration timers on settlement',
  windows,
  async (t) => {
    const timerCount = () =>
      process.getActiveResourcesInfo().filter((type) => type === 'Timeout')
        .length;
    const before = timerCount();
    const server = startFixture(t);
    server.listen();
    const ipc = await server.start;
    t.after(() => ipc.close());
    assert.equal(timerCount(), before, 'helper is already listening');
    const child = { pid: 42 };
    const first = ipc.issueDescriptor(child);
    const second = ipc.issueDescriptor(child);
    assert.deepEqual(server.registrations, [child.pid]);
    server.register(child.pid);
    await Promise.all([first, second]);
    assert.equal(timerCount(), before, 'both waiters have been resolved');
    const interrupted = ipc.issueDescriptor(child);
    await ipc.close();
    await assert.rejects(interrupted, /shell IPC unavailable/);
    assert.equal(timerCount(), before, 'shutdown has rejected the last waiter');
  },
);

test(
  'Windows IPC still rejects missing helper replies after five seconds',
  windows,
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const silent = startFixture(t);
    const startup = assert.rejects(silent.start, /shell IPC timeout/);
    t.mock.timers.tick(5000);
    await startup;
    const server = startFixture(t);
    server.listen();
    const ipc = await server.start;
    t.after(() => ipc.close());
    const child = { pid: 42 };
    const timeout = assert.rejects(
      ipc.issueDescriptor(child),
      /controlled child registration timeout/,
    );
    t.mock.timers.tick(5000);
    await timeout;
    const retry = ipc.issueDescriptor(child);
    assert.deepEqual(server.registrations, [child.pid, child.pid]);
    t.mock.timers.tick(4999);
    server.register(child.pid);
    await retry;
  },
);
