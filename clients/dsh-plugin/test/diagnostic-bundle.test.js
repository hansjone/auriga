import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { unzip } from './diagnostic-zip-fixture.js';
import fs, {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDiagnosticBundle,
  diagnosticDirectories,
} from '../src/observability/bundle.js';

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

test('bundle archives a tray startup failure on the first line after a UTF-8 BOM', async (t) => {
  const { dirs } = await fixture(t);
  await writeFile(
    join(dirs.desktop, 'desktop-tray.log'),
    '\uFEFF2026-12-04 09:01:00 launcher start failed: hidden-launch-details\r\n',
  );
  const { zip } = await createDiagnosticBundle({
    directories: dirs,
    snapshot: {},
  });
  const files = unzip(zip);
  assert.deepEqual(JSON.parse(files.get('desktop-tray.log')), {
    ts: '2026-12-04 09:01:00',
    level: 'WARN',
    event: 'launcher_error',
    reason: 'start_failed',
    raw: 'launcher start failed: hidden-launch-details',
  });
  assert.equal(zip.includes('hidden-launch-details'), true);
});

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
    'k4BzT9P4YWL6Q7',
    'hidden-relative-credential',
    'hidden-opaque-payload',
  ];
  const record =
    JSON.stringify({
      message: `tail marker ${secrets[8]} Bearer ${secrets[1]}\nCookie: sid=${secrets[2]}\n-----BEGIN PRIVATE KEY-----\n${secrets[4]}\n-----END PRIVATE KEY-----`,
      ts: '2026-12-04T08:30:00.000Z',
      stage: 'ipc_business',
      state: 'unavailable',
      action: secrets[9],
      reason: '/api/check?auth=' + secrets[10],
      phase: { response: { data: secrets[11] } },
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
      '{"stage":"broker_ready"}\n' + filler.repeat(220) + record,
    ),
    writeFile(
      join(dirs.plugin, 'auriga-dsh-0.jsonl.1'),
      '{"message":"Cloud connection diagnostic","stage":"ipc_connection"}\n',
    ),
    writeFile(
      join(dirs.desktop, 'desktop-launch.jsonl'),
      '{"event":"launcher_started"}\n',
    ),
    writeFile(
      join(dirs.desktop, 'desktop-tray.log'),
      '2026-12-04 09:01:00 launcher start failed: C:\\Users\\secret-tray\\launcher.exe\n' +
        '2026-12-04 09:01:01 [stderr] Bearer hidden-tray-token\n' +
        '2026-12-04 09:01:02 http://127.0.0.1:12721/?token=hidden-tray-url\n',
    ),
    writeFile(
      join(dirs.desktop, 'desktop-tray.log.1'),
      '2026-12-04 08:59:00 launcher exited 37\n',
    ),
    writeFile(
      join(dirs.desktop, 'desktop-tray.log.old'),
      '2026-12-04 08:00:00 platform authenticated hidden-platform-reason\n',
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
  const pluginLines = files
    .get('plugin-logs/auriga-dsh-0.jsonl')
    .toString()
    .trim()
    .split('\n')
    .map(JSON.parse);
  const lastPluginRecord = pluginLines.at(-1);
  assert.equal(lastPluginRecord.ts, '2026-12-04T08:30:00.000Z');
  assert.equal(lastPluginRecord.stage, 'ipc_business');
  assert.equal(lastPluginRecord.state, 'unavailable');
  assert.equal(lastPluginRecord.stack, secrets[7]);
  for (const [name, content] of [
    ['plugin-logs/auriga-dsh-0.jsonl.1', 'ipc_connection'],
    ['desktop-launch.jsonl', 'launcher_started'],
    ['desktop-update.log.1', 'prepare-failed'],
    ['uac-steps/auriga-shell-auth.jsonl', 'token_verify'],
  ])
    assert.ok(files.get(name).toString().includes(content));
  const parseTray = (name) =>
    files.get(name).toString().trim().split('\n').map(JSON.parse);
  assert.deepEqual(parseTray('desktop-tray.log'), [
    {
      ts: '2026-12-04 09:01:00',
      level: 'WARN',
      event: 'launcher_error',
      reason: 'start_failed',
      raw: 'launcher start failed: C:\\Users\\secret-tray\\launcher.exe',
    },
    {
      ts: '2026-12-04 09:01:01',
      level: 'WARN',
      event: 'launcher_error',
      reason: 'stderr',
      raw: '[stderr] Bearer hidden-tray-token',
    },
    {
      ts: '2026-12-04 09:01:02',
      level: 'INFO',
      event: 'launcher_started',
      raw: 'http://127.0.0.1:12721/?token=hidden-tray-url',
    },
  ]);
  assert.deepEqual(parseTray('desktop-tray.log.1'), [
    {
      ts: '2026-12-04 08:59:00',
      level: 'WARN',
      event: 'launcher_exited',
      exit_code: 37,
      raw: 'launcher exited 37',
    },
  ]);
  assert.deepEqual(parseTray('desktop-tray.log.old'), [
    {
      ts: '2026-12-04 08:00:00',
      event: 'platform',
      state: 'authenticated',
      raw: 'platform authenticated hidden-platform-reason',
    },
  ]);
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
    '{"stage":"ipc_connection"}\n{"password":"truncated-private',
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
    '{"stage":"ipc_connection"}\n',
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

test('bundle rejects a different regular file substituted during the open', async (t) => {
  const { dirs } = await fixture(t);
  const target = join(dirs.plugin, 'auriga-dsh-0.jsonl');
  const substitute = join(dirs.plugin, 'substitute');
  await writeFile(target, '{"stage":"ipc_connection"}\n');
  await writeFile(substitute, '{"stage":"provider_diagnostic"}\n');
  const original = fs.open;
  let swapped = false;
  t.mock.method(fs, 'open', async (path, ...args) => {
    if (path === target && !swapped) {
      swapped = true;
      await rename(target, join(dirs.plugin, 'previous'));
      await rename(substitute, target);
    }
    return original(path, ...args);
  });
  syncBuiltinESMExports();
  let bundle;
  try {
    bundle = await createDiagnosticBundle({ directories: dirs, snapshot: {} });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(swapped, true);
  const files = unzip(bundle.zip);
  assert.equal(files.has('plugin-logs/auriga-dsh-0.jsonl'), false);
  const source = JSON.parse(files.get('manifest.json')).sources.find(
    ({ source }) => source === 'plugin-logs',
  );
  assert.equal(source.status, 'rejected');
});
