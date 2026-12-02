import test from 'node:test';
import { setImmediate } from 'node:timers';
import assert from 'node:assert/strict';
import { createShellClientTransport } from '../src/local/shell-client-transport.js';

test('missing shell stays unavailable; later recovery attaches to shell, never replays business or login', async () => {
  const calls = [],
    probes = [];
  let available = false,
    closed = 0;
  const ipc = createShellClientTransport(
    async (manual) => {
      probes.push(manual);
      return available ? {} : undefined;
    },
    async () => ({
      close() {
        closed++;
      },
      async call(c) {
        calls.push(c.action);
        return 'ok';
      },
    }),
  );
  await assert.rejects(ipc.call({ action: 'snapshot' }));
  await assert.rejects(ipc.call({ action: 'inline_login' }));
  available = true;
  ipc.reconnect(true);
  assert.deepEqual(
    await Promise.all([
      ipc.call({ action: 'snapshot' }),
      ipc.call({ action: 'snapshot' }),
    ]),
    ['ok', 'ok'],
  );
  assert.deepEqual(probes, [false, true]);
  assert.deepEqual(calls, ['snapshot', 'snapshot']);
  ipc.reconnect();
  assert.equal(closed, 1);
  await ipc.call({ action: 'snapshot' });
  assert.deepEqual(probes, [false, true, false]);
  ipc.close();
  await assert.rejects(ipc.call({ action: 'snapshot' }));
});

test('closing a plugin fences late channel creation without stopping the shell', async () => {
  let resolveOpen,
    closed = 0;
  const ipc = createShellClientTransport(
    async () => ({}),
    () =>
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
  );
  const read = ipc.call({ action: 'snapshot' });
  await new Promise((resolve) => setImmediate(resolve));
  ipc.close();
  resolveOpen({
    close() {
      closed++;
    },
  });
  await assert.rejects(read);
  assert.equal(closed, 1);
});
