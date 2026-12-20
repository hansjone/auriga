import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import {
  awaitBrokerHandshake,
  brokerConnectFailureReason,
  reportBrokerConnect,
  requestControlDescriptor,
  resetDescriptorState,
  verifyBrokerPackage,
  writeBrokerInstallation,
} from '../src/local/broker-package.js';
import { packageBroker } from '../scripts/package-broker.mjs';
import { createShellClientTransport } from '../src/local/shell-client-transport.js';

test('broker connect failures collapse to fixed secret-free reasons', () => {
  assert.equal(
    brokerConnectFailureReason(new Error('broker digest mismatch')),
    'broker_package_invalid',
  );
  assert.equal(
    brokerConnectFailureReason(new Error('broker descriptor invalid')),
    'descriptor_invalid',
  );
  assert.equal(
    brokerConnectFailureReason(
      Object.assign(new Error('Cannot find module'), {
        code: 'ERR_MODULE_NOT_FOUND',
      }),
    ),
    'component_missing',
  );
  assert.equal(
    brokerConnectFailureReason(new Error('descriptor unavailable')),
    'descriptor_unavailable',
  );
  assert.equal(
    brokerConnectFailureReason(new Error('shell IPC unavailable')),
    'ipc_unavailable',
  );
  assert.equal(
    brokerConnectFailureReason(new Error('something unexpected with paths')),
    'broker_connect_failed',
  );
});

test('lazy launcher discover path reports descriptor_unavailable', async () => {
  const lines = [];
  const original = console.error;
  console.error = (...args) => {
    lines.push(String(args[0] ?? ''));
  };
  try {
    const ipc = createShellClientTransport(
      async () => {
        const next = undefined;
        if (!next) reportBrokerConnect('descriptor_unavailable');
        return next;
      },
      async () => {
        throw new Error('open should not run');
      },
    );
    await assert.rejects(
      () => ipc.call({ action: 'snapshot', requestId: 'req' }),
      /shell IPC unavailable/,
    );
  } finally {
    console.error = original;
  }
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).brokerConnect, 'descriptor_unavailable');
});

test('lazy launcher open path reports handshake failures', async () => {
  const lines = [];
  const original = console.error;
  console.error = (...args) => {
    lines.push(String(args[0] ?? ''));
  };
  try {
    // Mirror the production launcherOwned open wrapper: discover succeeds,
    // connect returns a client whose whenReady rejects after handshake.
    const ipc = createShellClientTransport(
      async () => ({
        protocolVersion: 1,
        pipe: '/tmp/auriga-shell-' + 'a'.repeat(32) + '.sock',
        capability: 'A'.repeat(43),
        transport: 'unix',
        helperPath: null,
      }),
      async () => {
        let client;
        try {
          client = {
            whenReady: async () => {
              throw new Error('shell IPC disconnected');
            },
            close() {},
          };
          return await awaitBrokerHandshake(client);
        } catch (error) {
          reportBrokerConnect(brokerConnectFailureReason(error));
          try {
            client?.close?.();
          } catch {
            /* best effort */
          }
          throw error;
        }
      },
    );
    await assert.rejects(
      () => ipc.call({ action: 'snapshot', requestId: 'req' }),
      /shell IPC disconnected/,
    );
  } finally {
    console.error = original;
  }
  assert.equal(lines.length, 1);
  const event = JSON.parse(lines[0]);
  assert.equal(event.brokerConnect, 'ipc_unavailable');
  assert.equal(event.service, 'dsh-plugin');
});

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
test('retired target selectors are rejected before any artifact access', async () => {
  await assert.rejects(
    verifyBrokerPackage('not-a-directory', 'managed-linux'),
    /broker target/,
  );
});
test('desktop packaging refuses a retired host manifest', async (t) => {
  const { source } = await artifact(t);
  const file = join(source, 'broker-manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(
    file,
    JSON.stringify({ ...manifest, target: 'managed-linux' }),
  );
  await assert.rejects(verifyBrokerPackage(source), /manifest invalid/);
});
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
test('all broker metadata is validated before reading listed files', async (t) => {
  const { source } = await artifact(t);
  const missing = { path: 'missing.mjs', sha256: '0'.repeat(64) };
  for (const invalid of [missing, null, { path: 'schema.mjs', sha256: [] }]) {
    await writeFile(
      join(source, 'broker-manifest.json'),
      JSON.stringify({ version: 1, files: [missing, invalid] }),
    );
    await assert.rejects(verifyBrokerPackage(source), {
      message: 'broker manifest invalid',
    });
  }
});
test('broker file batches retain digest and manifest-walk error precedence', async (t) => {
  const { root, source } = await artifact(t);
  const manifestPath = join(source, 'broker-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const sha256 = createHash('sha256').update('extra entry').digest('hex');
  for (let i = 0; i < 10; i++) {
    const path = 'file-' + i;
    await writeFile(join(source, path), 'extra entry');
    manifest.files.push({ path, sha256 });
  }
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(source, 'file-9'), 'altered entry');
  await writeFile(join(source, 'unexpected'), 'unlisted entry');
  await assert.rejects(verifyBrokerPackage(source), {
    message: 'broker digest mismatch',
  });
  await writeFile(join(source, 'file-9'), 'extra entry');
  await assert.rejects(verifyBrokerPackage(source), {
    message: 'broker unlisted file rejected',
  });
  await rm(join(source, 'unexpected'));
  const outside = join(root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'file'), 'extra entry');
  await symlink(outside, join(source, 'linked'), 'junction');
  manifest.files.push({ path: 'linked/file', sha256 });
  await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(verifyBrokerPackage(source), {
    message: 'broker linked path rejected',
  });
  await rm(join(source, 'linked'));
  manifest.files.pop();
  await writeFile(manifestPath, JSON.stringify(manifest));
  const verified = await verifyBrokerPackage(source);
  assert.strictEqual(await verifyBrokerPackage(source), verified);
  await rm(join(source, 'ipc.mjs'));
  manifest.files = manifest.files.filter(({ path }) => path !== 'ipc.mjs');
  await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(verifyBrokerPackage(source), {
    message: 'broker incomplete',
  });
});
test('unlisted executable and conflicting artifact versions are refused', async (t) => {
  const { root, source } = await artifact(t),
    destination = join(root, 'package');
  await packageBroker(source, destination);
  await writeFile(join(destination, 'extra.mjs'), 'extra');
  await assert.rejects(verifyBrokerPackage(destination), /unlisted/);
});
test('independent restart preserves an installation-level raw-token opt-out', async (t) => {
  const { root } = await artifact(t),
    installation = join(root, 'installation');
  const config = { platformOrigin: 'https://platform.example.com' };
  await writeBrokerInstallation(installation, config);
  const file = join(installation, 'desktop-origin.json');
  await writeFile(
    file,
    JSON.stringify({
      origin: config.platformOrigin,
      allowRawAgentToken: false,
    }),
  );
  await writeBrokerInstallation(installation, config);
  assert.equal(
    JSON.parse(await readFile(file, 'utf8')).allowRawAgentToken,
    false,
  );
});
test('invalid stored raw-token policy is not replaced with an enabled default', async (t) => {
  const { root } = await artifact(t),
    installation = join(root, 'installation');
  await mkdir(installation);
  const file = join(installation, 'desktop-origin.json'),
    prior = JSON.stringify({ allowRawAgentToken: 'false' });
  await writeFile(file, prior);
  await assert.rejects(
    writeBrokerInstallation(installation, {
      platformOrigin: 'https://platform.example.com',
    }),
    /installation invalid/,
  );
  assert.equal(await readFile(file, 'utf8'), prior);
});
test('fallback installation preserves confirmed HTTP/IP binding from desktop root or config', async (t) => {
  const { root } = await artifact(t),
    installation = join(root, 'installation'),
    desktopRoot = join(root, 'desktop-root');
  await mkdir(desktopRoot);
  const origin = 'http://192.168.10.20:8080';
  await writeFile(
    join(desktopRoot, 'desktop-origin.json'),
    JSON.stringify({ origin, accessMode: 'ip', confirmedOrigin: origin }),
  );
  await writeBrokerInstallation(
    installation,
    { platformOrigin: origin },
    { desktopRoot },
  );
  const written = JSON.parse(
    await readFile(join(installation, 'desktop-origin.json'), 'utf8'),
  );
  assert.equal(written.origin, origin);
  assert.equal(written.accessMode, 'ip');
  assert.equal(written.confirmedOrigin, origin);

  // A different origin must not inherit another origin's IP confirmation.
  const otherOrigin = 'http://192.168.10.99:8080';
  await writeBrokerInstallation(
    installation,
    { platformOrigin: otherOrigin },
    { desktopRoot },
  );
  const otherWritten = JSON.parse(
    await readFile(join(installation, 'desktop-origin.json'), 'utf8'),
  );
  assert.equal(otherWritten.accessMode, undefined);
  assert.equal(otherWritten.confirmedOrigin, undefined);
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
