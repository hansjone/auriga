import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CLOUD_MAINTENANCE_DB,
  DEFAULT_CLOUD_PG_HOST,
  DEFAULT_CLOUD_PG_PORT,
  buildCloudPostgresConfig,
  buildRedactedCloudPostgresUrl,
  cloudPgQueryWithMeta,
  cloudPostgresEnvForUser,
  cloudUserDatabaseName,
  ensureCloudUserDatabase,
  startCloudPostgres,
} from './cloud/postgres.mjs';
import {
  buildCloudToolEnv,
  parseCliArgs,
  resolveEndpoint,
  runCloudPgCli,
} from './cloud/pg-cli.mjs';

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

  const initCalls = [];
  const fakeExec = async (cmd, args) => {
    const base = path.basename(cmd);
    if (base === 'initdb') {
      initCalls.push(args);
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
    assert.equal(DEFAULT_CLOUD_PG_PORT, 65432);
    assert.equal(pg.owned, true);
    assert.ok(pg.info.password && pg.info.password.length >= 32);
    assert.equal(initCalls.length, 1);
    assert.ok(initCalls[0].includes('--auth=scram-sha-256'));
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
    assert.equal(envA.PGPASSWORD, pg.info.password);
    assert.ok(envA.AURIGA_PG_URL.includes(`:${pg.info.password}@`));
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

test('ensureCloudUserDatabase ignores concurrent duplicate database (42P04)', async () => {
  const res = await ensureCloudUserDatabase(
    '/fake/psql',
    {
      host: '127.0.0.1',
      port: 65432,
      user: 'postgres',
      password: 'pw',
      hasPgvector: false,
    },
    'member-race',
    {
      exec: async (_cmd, args) => {
        const sql = args[args.indexOf('-c') + 1];
        if (sql.includes('pg_database')) return { stdout: '\n', stderr: '' };
        const err = new Error('database "u_memberrace" already exists');
        err.pgCode = '42P04';
        throw err;
      },
    },
  );
  assert.deepEqual(res, { database: 'u_memberrace', created: false });
});

test('cloud config raises default max_connections to 60 and redacts status URLs', () => {
  const conf = buildCloudPostgresConfig({ port: 65432 });
  assert.match(conf, /port = 65432/);
  assert.match(conf, /max_connections = 60/);
  assert.match(conf, /password_encryption = 'scram-sha-256'/);
  assert.equal(
    buildRedactedCloudPostgresUrl(
      { host: '127.0.0.1', port: 65432, user: 'postgres', password: 'secret' },
      'member-1',
    ),
    'postgresql://postgres:***@127.0.0.1:65432/u_member1',
  );
});

test('cloud pg-cli prioritizes external sidecar over stale pg.json, excludes PGDATABASE=postgres, and sets LD_LIBRARY_PATH', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-cloud-pg-cli-'));
  const staleState = path.join(dir, 'pg.json');
  const pgRoot = path.join(dir, 'pg');
  mkdirSync(path.join(pgRoot, 'bin'), { recursive: true });
  mkdirSync(path.join(pgRoot, 'lib'), { recursive: true });
  writeFileSync(
    staleState,
    JSON.stringify({
      mode: 'embedded',
      host: '127.0.0.1',
      port: 65432,
      user: 'postgres',
      pid: 99999999,
    }),
  );
  try {
    // External sidecar overrides stale dead pg.json
    const ext = resolveEndpoint(
      {
        AURIGA_PG_STATE: staleState,
        AURIGA_CLOUD_PG_HOST: 'plugin-postgres',
        AURIGA_CLOUD_PG_PORT: '5432',
        AURIGA_CLOUD_PG_PASSWORD: 'ext-secret',
      },
      { checkAlive: () => false },
    );
    assert.equal(ext.running, true);
    assert.equal(ext.info.host, 'plugin-postgres');
    assert.equal(ext.info.password, 'ext-secret');

    // parseCliArgs ignores PGDATABASE=postgres
    const parsed = parseCliArgs(['status'], {
      PGDATABASE: 'postgres',
      AURIGA_CLOUD_OWNER: 'member-42',
    });
    assert.equal(parsed.user, 'member-42');

    // buildCloudToolEnv merges LD_LIBRARY_PATH for bundled tools
    const toolEnv = buildCloudToolEnv(
      { root: pgRoot, binDir: path.join(pgRoot, 'bin') },
      ext.info,
      'member-42',
      { PATH: '/usr/bin' },
    );
    assert.ok(toolEnv.LD_LIBRARY_PATH.includes(path.join(pgRoot, 'lib')));
    assert.equal(toolEnv.PGPASSWORD, 'ext-secret');

    // runCloudPgCli status outputs redacted URL
    const status = await runCloudPgCli(['status', '--user', 'member-42'], {
      env: {
        AURIGA_PG_STATE: staleState,
        AURIGA_CLOUD_PG_HOST: 'plugin-postgres',
        AURIGA_CLOUD_PG_PORT: '5432',
        AURIGA_CLOUD_PG_PASSWORD: 'ext-secret',
      },
      checkAlive: () => false,
    });
    assert.equal(status.json.running, true);
    assert.equal(
      status.json.url,
      'postgresql://postgres:***@plugin-postgres:5432/u_member42',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cloudPgQueryWithMeta enforces SCRAM-SHA-256 final verification and requireScram', async () => {
  const pgFrame = (typeChar, payload) => {
    const header = Buffer.alloc(5);
    header[0] = typeChar.charCodeAt(0);
    header.writeInt32BE(4 + payload.length, 1);
    return Buffer.concat([header, payload]);
  };
  const trustServer = createServer((socket) => {
    socket.once('data', () => {
      socket.write(
        Buffer.concat([
          pgFrame('R', Buffer.from([0, 0, 0, 0])),
          pgFrame('Z', Buffer.from('I')),
        ]),
      );
    });
  });
  await new Promise((r) => trustServer.listen(0, DEFAULT_CLOUD_PG_HOST, r));
  try {
    await assert.rejects(
      cloudPgQueryWithMeta({
        port: trustServer.address().port,
        password: 'pw',
        requireScram: true,
        database: 'u_maintenance',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /did not enforce SCRAM-SHA-256/,
    );
  } finally {
    await new Promise((r) => trustServer.close(r));
  }
});
