import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installPostgres,
  stagePostgres,
  verifyArchive,
} from './postgres-input.mjs';
import {
  commonInputs,
  withRealDshContext,
} from '../scripts/real-dsh-context.mjs';
const recipe = dirname(fileURLToPath(import.meta.url));
const data = Buffer.from('offline-test-input');
const pin = {
  version: '17.5.0',
  bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'auriga-cloud-pg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'pg.tgz'),
    target = join(root, 'tooling/postgres.tgz');
  mkdirSync(dirname(target));
  writeFileSync(file, data);
  return { root, file, target };
}
test('explicitly requested offline archive must match the source pin and the staged bytes', (t) => {
  const { file, target } = fixture(t);
  stagePostgres(file, pin, target);
  assert.deepEqual(readFileSync(target), data);
  verifyArchive(target, pin);
  assert.throws(() => stagePostgres(file, pin, target), /EEXIST/);
  writeFileSync(target, Buffer.alloc(data.length));
  assert.throws(() => verifyArchive(target, pin), /digest/);
});
test('an absent input is optional but invalid explicit inputs never downgrade to an empty build', (t) => {
  const { file, target } = fixture(t);
  stagePostgres(undefined, pin, target);
  assert.equal(existsSync(target), false);
  for (const value of ['', 'relative-path', dirname(file), file + '.missing']) {
    assert.throws(() => stagePostgres(value, pin, target));
  }
  for (const invalid of [
    { ...pin, version: '16.5.0' },
    { ...pin, bytes: pin.bytes + 1 },
    { ...pin, bytes: 0 },
    { ...pin, sha256: '0'.repeat(64) },
    { ...pin, sha256: null },
  ]) {
    assert.throws(() => stagePostgres(file, invalid, target), /PostgreSQL/);
  }
  assert.equal(existsSync(target), false);
});
test('a linked input directory cannot supply the archive', (t) => {
  const { root, file, target } = fixture(t);
  const folder = join(root, 'inputs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'pg.tgz'), readFileSync(file));
  const alias = join(root, 'alias');
  symlinkSync(folder, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(
    () => stagePostgres(join(alias, 'pg.tgz'), pin, target),
    /link/,
  );
  assert.equal(existsSync(target), false);
});
test('plugin-only rebuilds refuse a requested runtime change before any build callback', async (t) => {
  const { file } = fixture(t);
  const name = 'AURIGA_REAL_DSH_POSTGRES_ARCHIVE';
  const old = process.env[name];
  process.env[name] = file;
  t.after(() => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  });
  let calls = 0;
  await assert.rejects(
    withRealDshContext(
      join(recipe, '../../..'),
      ['deploy/compose/real-dsh/Dockerfile.incremental'],
      () => {
        calls++;
      },
    ),
    /full build/,
  );
  assert.equal(calls, 0);
});
test('a rejected PostgreSQL archive stops a full build before Docker', async (t) => {
  const { file } = fixture(t);
  const name = 'AURIGA_REAL_DSH_POSTGRES_ARCHIVE';
  const old = process.env[name];
  process.env[name] = file;
  t.after(() => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  });
  let calls = 0;
  await assert.rejects(
    withRealDshContext(
      join(recipe, '../../..'),
      ['deploy/compose/real-dsh/Dockerfile', ...commonInputs],
      () => {
        calls++;
      },
    ),
    /PostgreSQL archive type or size mismatch/,
  );
  assert.equal(calls, 0);
});

test('installer skips only absent input and checks bytes before creating tools', (t) => {
  const { file, root } = fixture(t);
  const pinPath = join(root, 'pin.json');
  const out = join(root, 'postgres');
  installPostgres(file + '.missing', pinPath, out);
  assert.equal(existsSync(out), false);
  writeFileSync(pinPath, JSON.stringify({ ...pin, sha256: '0'.repeat(64) }));
  assert.throws(() => installPostgres(file, pinPath, out), /digest mismatch/);
  assert.equal(existsSync(out), false);
});

test(
  'Linux installer verifies all three executables before writing the marker',
  { skip: process.platform !== 'linux' },
  (t) => {
    const { file, root } = fixture(t);
    const pinPath = join(root, 'pin.json');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const mismatch of ['postgres', 'pg_ctl', 'initdb', null]) {
      const out = join(root, 'installed-' + (mismatch ?? 'matching'));
      const marker = join(out, 'auriga-postgres.json');
      for (const tool of ['postgres', 'pg_ctl', 'initdb']) {
        const version = mismatch === tool ? '17.4' : '17.5';
        writeFileSync(
          join(bin, tool),
          '#!/bin/sh\ntest "$1" = --version || exit 1\necho PostgreSQL ' +
            version +
            '\n',
          { mode: 0o755 },
        );
      }
      execFileSync('tar', ['-czf', file, '-C', root, 'bin']);
      const archive = readFileSync(file);
      const sha256 = createHash('sha256').update(archive).digest('hex');
      writeFileSync(
        pinPath,
        JSON.stringify({ ...pin, bytes: archive.length, sha256 }),
      );
      if (mismatch) {
        assert.throws(
          () => installPostgres(file, pinPath, out),
          /version differs/,
        );
        assert.equal(existsSync(marker), false);
      } else {
        installPostgres(file, pinPath, out);
        assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), {
          version: pin.version,
          sha256,
          pgvector: false,
        });
      }
    }
  },
);

test('production recipe installs inside offline tooling and records the extracted files', () => {
  const docker = readFileSync(join(recipe, 'Dockerfile'), 'utf8');
  const tooling = docker
    .split('AS runtime-tooling')[1]
    .split('FROM toolchain AS client')[0];
  assert.match(
    tooling,
    /--network=none --mount=type=bind,source=runtime-tooling,/,
  );
  assert.match(tooling, /postgres-input\.mjs install/);
  assert.match(tooling, /clients\/installer\/locks\/postgres-linux-x64\.json/);
  assert.doesNotMatch(tooling, /curl|wget|https?:\/\//);
  assert.match(
    readFileSync(join(recipe, 'build.mjs'), 'utf8'),
    /walk\('\/opt\/auriga-tools'\)/,
  );
});
