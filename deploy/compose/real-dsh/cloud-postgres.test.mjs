import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CLOUD_MAINTENANCE_DB,
  cloudPostgresEnvForUser,
  cloudUserDatabaseName,
  startCloudPostgres,
} from './cloud/postgres.mjs';

test('cloudUserDatabaseName isolates members and maintenance never touching postgres', () => {
  assert.equal(cloudUserDatabaseName(''), CLOUD_MAINTENANCE_DB);
  assert.equal(cloudUserDatabaseName(null), CLOUD_MAINTENANCE_DB);
  assert.equal(
    cloudUserDatabaseName('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    'u_aaaaaaaabbbbccccddddeeeeeeeeeeee',
  );
  assert.equal(
    cloudUserDatabaseName('11111111-2222-3333-4444-555555555555'),
    'u_11111111222233334444555555555555',
  );
});

test('startCloudPostgres runs 1 shared instance and creates isolated databases per member', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-cloud-pg-'));
  const pgRoot = path.join(dir, 'pg');
  const binDir = path.join(pgRoot, 'bin');
  const extDir = path.join(pgRoot, 'share', 'extension');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(extDir, { recursive: true });
  for (const name of ['postgres', 'initdb', 'pg_ctl', 'psql']) {
    writeFileSync(path.join(binDir, name), 'stub');
  }
  writeFileSync(
    path.join(extDir, 'vector.control'),
    "default_version = '0.8.0'\n",
  );

  const dataDir = path.join(dir, 'pgdata');
  const stateFile = path.join(dir, 'pg.json');
  const databases = new Set(['postgres']);
  const vectorEnabled = new Set();

  const fakeExec = async (cmd, args) => {
    const base = path.basename(cmd);
    if (base === 'initdb') {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
      return { stdout: '', stderr: '' };
    }
    if (base === 'pg_ctl') {
      if (args.includes('start')) {
        writeFileSync(path.join(dataDir, 'postmaster.pid'), `${process.pid}\n`);
      } else if (args.includes('stop')) {
        const pidFile = path.join(dataDir, 'postmaster.pid');
        if (existsSync(pidFile)) rmSync(pidFile);
      }
      return { stdout: '', stderr: '' };
    }
    if (base === 'psql') {
      const db = args[args.indexOf('-d') + 1];
      const sql = args[args.indexOf('-c') + 1];
      const check = sql.match(/datname = '([^']+)'/);
      if (check)
        return { stdout: databases.has(check[1]) ? '1\n' : '\n', stderr: '' };
      const created = sql.match(/CREATE DATABASE "([^"]+)"/);
      if (created) {
        databases.add(created[1]);
        return { stdout: '', stderr: '' };
      }
      if (sql.includes('CREATE EXTENSION IF NOT EXISTS vector')) {
        vectorEnabled.add(db);
      }
      return { stdout: '', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };

  try {
    const pg = await startCloudPostgres({
      env: { AURIGA_PG_RUNTIME: pgRoot },
      dataDir,
      stateFile,
      exec: fakeExec,
    });
    assert.ok(pg);
    assert.equal(pg.owned, true);
    assert.ok(databases.has('u_maintenance'));
    assert.ok(vectorEnabled.has('u_maintenance'));

    // Two members in the same shared cloud container get isolated DBs
    const memberA = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const memberB = '11111111-2222-3333-4444-555555555555';
    await pg.ensureUserDatabase(memberA);
    await pg.ensureUserDatabase(memberB);

    const envA = pg.envFor(memberA);
    const envB = pg.envFor(memberB);
    assert.equal(envA.PGDATABASE, 'u_aaaaaaaabbbbccccddddeeeeeeeeeeee');
    assert.equal(envB.PGDATABASE, 'u_11111111222233334444555555555555');
    assert.equal(envA.PGPORT, envB.PGPORT);
    assert.notEqual(envA.AURIGA_PG_URL, envB.AURIGA_PG_URL);
    assert.ok(vectorEnabled.has(envA.PGDATABASE));
    assert.ok(vectorEnabled.has(envB.PGDATABASE));

    const stopped = await pg.stop();
    assert.equal(stopped, true);
    assert.equal(existsSync(stateFile), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startCloudPostgres supports external dedicated plugin-postgres sidecar', async () => {
  const pg = await startCloudPostgres({
    env: {
      AURIGA_CLOUD_PG_HOST: 'plugin-postgres',
      AURIGA_CLOUD_PG_PORT: '5432',
      AURIGA_CLOUD_PG_USER: 'postgres',
    },
    runtime: null,
  });
  assert.ok(pg);
  assert.equal(pg.owned, false);
  const env = cloudPostgresEnvForUser(pg.info, 'member-1');
  assert.equal(
    env.AURIGA_PG_URL,
    'postgresql://postgres@plugin-postgres:5432/u_member1',
  );
  assert.equal(await pg.stop(), false);
});
