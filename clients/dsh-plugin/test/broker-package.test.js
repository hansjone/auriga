import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import {
  requestControlDescriptor,
  resetDescriptorState,
  verifyBrokerPackage,
} from '../src/local/broker-package.js';
import { packageBroker } from '../scripts/package-broker.mjs';

async function artifact(t) {
  const root = await mkdtemp(join(tmpdir(), 'auriga-broker-package-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  await mkdir(join(source, 'windows'), { recursive: true });
  const files = [];
  for (const path of ['ipc.mjs', 'schema.mjs', 'windows/shell-helper.exe']) {
    const bytes = Buffer.from('artifact fixture only; never executed');
    await writeFile(join(source, path), bytes);
    files.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  await writeFile(
    join(source, 'broker-manifest.json'),
    JSON.stringify({ version: 1, files }),
  );
  return { root, source };
}
test('plugin packaging copies the identical C artifact and manifest', async (t) => {
  const { root, source } = await artifact(t),
    destination = join(root, 'package');
  const manifest = await packageBroker(source, destination);
  assert.deepEqual((await verifyBrokerPackage(destination)).manifest, manifest);
  assert.deepEqual(await packageBroker(source, destination), manifest);
});
test('modified or unlisted broker executable bytes are rejected', async (t) => {
  const { source } = await artifact(t);
  await writeFile(join(source, 'ipc.mjs'), 'modified');
  await assert.rejects(verifyBrokerPackage(source), /digest mismatch/);
});
test('manifest path traversal is rejected before importing any code', async (t) => {
  const { source } = await artifact(t);
  await writeFile(
    join(source, 'broker-manifest.json'),
    JSON.stringify({
      version: 1,
      files: [{ path: '../escape', sha256: '0'.repeat(64) }],
    }),
  );
  await assert.rejects(verifyBrokerPackage(source), /manifest invalid/);
});
test('unlisted executable and conflicting artifact versions are refused', async (t) => {
  const { root, source } = await artifact(t),
    destination = join(root, 'package');
  await packageBroker(source, destination);
  await writeFile(join(destination, 'extra.mjs'), 'extra');
  await assert.rejects(verifyBrokerPackage(destination), /unlisted/);
});
test('control IPC descriptor renegotiation retries and does not permanently cache failure', async (t) => {
  t.after(() => resetDescriptorState());
  resetDescriptorState();
  const bus = new EventEmitter();
  const channel = {
    connected: true,
    on: bus.on.bind(bus),
    off: bus.off.bind(bus),
    send(message, cb) {
      cb?.();
      if (message?.aurigaDesktop === 'shell-descriptor-request') {
        if (this.fail) {
          Promise.resolve().then(() =>
            bus.emit('message', {
              aurigaDesktop: 'shell-descriptor',
              requestId: message.requestId,
              error: 'registration_timeout',
            }),
          );
          return;
        }
        Promise.resolve().then(() =>
          bus.emit('message', {
            aurigaDesktop: 'shell-descriptor',
            requestId: message.requestId,
            descriptor: {
              protocolVersion: 1,
              pipe: 'auriga-shell-' + 'a'.repeat(32),
              capability: 'A'.repeat(43),
              helperPath: 'C:\\auriga\\shell-helper.exe',
            },
          }),
        );
      }
    },
    fail: true,
  };
  const first = await requestControlDescriptor({
    channel,
    attempts: 1,
    timeoutMs: 200,
  });
  assert.equal(first, undefined);

  channel.fail = false;
  const second = await requestControlDescriptor({
    channel,
    attempts: 2,
    timeoutMs: 200,
  });
  assert.equal(second?.pipe, 'auriga-shell-' + 'a'.repeat(32));
});
