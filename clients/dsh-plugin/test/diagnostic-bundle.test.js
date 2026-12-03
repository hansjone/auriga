import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDiagnosticBundle,
  diagnosticDirectories,
} from '../src/observability/bundle.js';

function unzip(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(directory + zip.readUInt32LE(end + 12), end);
  const count = zip.readUInt16LE(end + 10);
  assert.equal(zip.readUInt16LE(end + 8), count);
  const entries = new Map();
  let offset = directory;
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const local = zip.readUInt32LE(offset + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt16LE(local + 8), 0);
    const nameLength = zip.readUInt16LE(offset + 28);
    const filename = zip.toString(
      'ascii',
      offset + 46,
      offset + 46 + nameLength,
    );
    assert.equal(
      zip.toString('ascii', local + 30, local + 30 + nameLength),
      filename,
    );
    assert.equal(zip.readUInt16LE(local + 26), nameLength);
    const size = zip.readUInt32LE(offset + 24);
    assert.equal(size, zip.readUInt32LE(local + 22));
    assert.equal(size, zip.readUInt32LE(offset + 20));
    const body = zip.subarray(
      local + 30 + nameLength,
      local + 30 + nameLength + size,
    );
    assert.equal(crc32(body), zip.readUInt32LE(local + 14));
    assert.equal(crc32(body), zip.readUInt32LE(offset + 16));
    assert.ok(!entries.has(filename));
    entries.set(filename, body);
    offset += 46 + nameLength;
  }
  assert.equal(offset, end);
  return entries;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'auriga-diag-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const desktopRoot = join(root, 'installed');
  const dirs = diagnosticDirectories({
    plugin: join(root, 'plugin'),
    dataHome: join(root, 'home'),
    desktopRoot,
  });
  await Promise.all(
    [dirs.plugin, dirs.desktop, dirs.desktopRoot].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  return { root, dirs };
}

test('bundle archives bounded tails and rotations for multiple sources with valid ZIP and manifest hashes', async (t) => {
  const { dirs } = await fixture(t);
  const secrets = [
    'hidden-password',
    'hidden-bearer',
    'hidden-cookie',
    'hidden-token',
    'hidden-key',
    'hidden-query',
    'hidden-upstream',
    'hidden-stack',
    'eyJhbGciOiJIUzI1NiJ9.fixture.signature',
  ];
  const record =
    JSON.stringify({
      message: `tail marker ${secrets[8]} Bearer ${secrets[1]}\nCookie: sid=${secrets[2]}\n-----BEGIN PRIVATE KEY-----\n${secrets[4]}\n-----END PRIVATE KEY-----`,
      password: secrets[0],
      accessToken: secrets[3],
      detail: `https://test.invalid/path?arg=${secrets[5]}`,
      responseBody: { raw: secrets[6] },
      stack: secrets[7],
    }) + '\n';
  const filler = JSON.stringify({ message: 'x'.repeat(10000) }) + '\n';
  await Promise.all([
    writeFile(
      join(dirs.plugin, 'auriga-dsh-0.jsonl'),
      '{"message":"old-marker"}\n' + filler.repeat(220) + record,
    ),
    writeFile(
      join(dirs.plugin, 'auriga-dsh-0.jsonl.1'),
      '{"message":"rotated-plugin"}\n',
    ),
    writeFile(
      join(dirs.desktop, 'desktop-launch.jsonl'),
      '{"message":"desktop-started"}\n',
    ),
    writeFile(
      join(dirs.desktopRoot, 'desktop-update.log.1'),
      '{"phase":"prepare-failed"}\n',
    ),
    writeFile(
      join(dirs.desktop, 'auriga-shell-auth.jsonl'),
      '{"stage":"token_verify","credential":"hidden-token","result":"success"}\n',
    ),
  ]);
  const bundle = await createDiagnosticBundle({
    directories: dirs,
    snapshot: { authState: 'authenticated', recentEvents: [] },
  });
  assert.ok(bundle.zip.length < 10 * 1024 * 1024);
  const files = unzip(bundle.zip);
  const manifest = JSON.parse(files.get('manifest.json'));
  assert.equal(manifest.bundleId, bundle.bundleId);
  assert.deepEqual(manifest.missingSources, []);
  assert.equal(
    manifest.sources.find((source) => source.source === 'plugin-logs').status,
    'truncated',
  );
  for (const { name, sha256, bytes } of manifest.files) {
    assert.equal(
      sha256,
      createHash('sha256').update(files.get(name)).digest('hex'),
    );
    assert.equal(bytes, files.get(name).length);
    assert.ok(bytes <= 2 * 1024 * 1024);
  }
  const plugin = files.get('plugin-logs/auriga-dsh-0.jsonl').toString();
  assert.match(plugin, /tail marker/);
  assert.doesNotMatch(plugin, /old-marker/);
  plugin
    .trim()
    .split('\n')
    .forEach((line) => JSON.parse(line));
  for (const [name, content] of [
    ['plugin-logs/auriga-dsh-0.jsonl.1', 'rotated-plugin'],
    ['desktop-launch.jsonl', 'desktop-started'],
    ['desktop-update.log.1', 'prepare-failed'],
    ['uac-steps/auriga-shell-auth.jsonl', 'token_verify'],
  ])
    assert.ok(files.get(name).toString().includes(content));
  assert.ok(secrets.every((secret) => !bundle.zip.includes(secret)));
  const snapshot = JSON.parse(files.get('diagnostics-snapshot.json'));
  assert.equal(snapshot.authState, 'authenticated');
  assert.deepEqual(snapshot.logDirectory, {
    plugin: dirs.plugin,
    desktop: dirs.desktop,
  });
  assert.deepEqual(snapshot.sources, manifest.sources);
});

test('bundle omits incomplete records and reports absent and linked sources', async (t) => {
  const { root, dirs } = await fixture(t);
  const outside = join(root, 'not-logs');
  await mkdir(outside);
  await writeFile(
    join(outside, 'steps.jsonl'),
    '{"message":"private-linked-data"}\n',
  );
  await symlink(outside, join(dirs.desktop, 'uac-steps'), 'junction');
  try {
    await symlink(
      join(outside, 'steps.jsonl'),
      join(dirs.desktop, 'desktop-launch.jsonl'),
      'file',
    );
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !['EPERM', 'EACCES'].includes(error.code)
    )
      throw error;
  }
  await writeFile(
    join(dirs.plugin, 'auriga-dsh-1.jsonl'),
    '{"stage":"good"}\n{"password":"truncated-private',
  );
  const files = unzip(
    (await createDiagnosticBundle({ directories: dirs, snapshot: {} })).zip,
  );
  const manifest = JSON.parse(files.get('manifest.json'));
  assert.deepEqual(manifest.missingSources, [
    'desktop-launch',
    'desktop-update',
    'uac-steps',
  ]);
  assert.equal(
    manifest.sources.find((row) => row.source === 'uac-steps').status,
    'rejected',
  );
  assert.equal(
    manifest.sources.find((row) => row.source === 'desktop-update').status,
    'missing',
  );
  assert.equal(
    files.get('plugin-logs/auriga-dsh-1.jsonl').toString(),
    '{"stage":"good"}\n',
  );
  assert.equal(files.has('desktop-launch.jsonl'), false);
  assert.ok(
    [...files.values()].every(
      (entry) =>
        !entry.includes('private-linked-data') &&
        !entry.includes('truncated-private'),
    ),
  );
});
