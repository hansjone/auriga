import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { writeDescriptorChannel } from '../ipc-stream.mjs';

test('writeDescriptorChannel rejects on Writable EPIPE without unhandled error crash', async () => {
  const broken = new Writable({
    write(_chunk, _enc, cb) {
      cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    },
  });
  await assert.rejects(
    writeDescriptorChannel(broken, { protocolVersion: 1 }, 500),
    /EPIPE/,
  );
  // Wait a macrotask to confirm emitErrorNT was absorbed and does not crash.
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test('writeDescriptorChannel rejects on blocked stream timeout', async () => {
  const stalled = new Writable({
    write(_chunk, _enc, _cb) {
      // Intentionally never invoke callback.
    },
  });
  await assert.rejects(
    writeDescriptorChannel(stalled, { protocolVersion: 1 }, 50),
    /write timeout/,
  );
  stalled.destroy();
});

test('writeDescriptorChannel rejects if stream closes before write finishes', async () => {
  const closing = new Writable({
    write(_chunk, _enc, _cb) {
      queueMicrotask(() => closing.destroy());
    },
  });
  await assert.rejects(
    writeDescriptorChannel(closing, { protocolVersion: 1 }, 500),
    /closed before write completed/,
  );
});
