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
  DEFAULT_POSTGRES_HOST,
  DEFAULT_POSTGRES_USER,
  LOCAL_FALLBACK_DB,
  MAINTENANCE_DB,
  buildLightweightPostgresConfig,
  clearStalePostmasterPid,
  ensureWindowsElevatedDataDirAccess,
  findAvailablePort,
  pgSimpleQuery,
  pluginSchemaName,
  postgresEnvForUser,
  readPostgresState,
  resolvePostgresRuntime,
  startPostgresRuntime,
  userDatabaseName,
} from '../runtime/postgres-runtime.mjs';
import { trimPostgresDirectory } from '../scripts/postgres-runtime.mjs';
import { launchEnv } from '../runtime/core.mjs';

function makeFakePgRoot(baseDir, { withPgvector = true } = {}) {
  const root = path.join(baseDir, 'runtime', 'postgres');
  const binDir = path.join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const ext = process.platform === 'win32' ? '.exe' : '';
  for (const name of ['postgres', 'initdb', 'pg_ctl', 'psql', 'pg_dump']) {
    writeFileSync(path.join(binDir, name + ext), 'stub');
  }
  if (withPgvector) {
    const extDir = path.join(root, 'share', 'extension');
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      path.join(extDir, 'vector.control'),
      "default_version = '0.8.0'\n",
    );
  }
  return root;
}

test('userDatabaseName maps user IDs safely and never returns postgres', () => {
  assert.equal(userDatabaseName(''), LOCAL_FALLBACK_DB);
  assert.equal(userDatabaseName(null), LOCAL_FALLBACK_DB);
  assert.equal(userDatabaseName('maintenance'), MAINTENANCE_DB);
  assert.equal(
    userDatabaseName('9F8E7D6C-5B4A-3210-ABCD-1234567890EF'),
    'u_9f8e7d6c5b4a3210abcd1234567890ef',
  );
  assert.equal(userDatabaseName('001234'), 'u_001234');
  assert.equal(userDatabaseName('postgres'), 'u_postgres');
  const longName = userDatabaseName('a'.repeat(120));
  assert.ok(longName.startsWith('u_'));
  assert.ok(longName.length <= 63);
});

test('pluginSchemaName normalizes scoped and reserved plugin identifiers', () => {
  assert.equal(pluginSchemaName('dsh-memwiki'), 'dsh_memwiki');
  assert.equal(pluginSchemaName('@auriga/ops-cron'), 'auriga_ops_cron');
  assert.ok(pluginSchemaName('pg_catalog').startsWith('p_'));
  assert.ok(pluginSchemaName('public').startsWith('p_'));
  assert.ok(pluginSchemaName('123-tool').startsWith('p_'));
});

test('buildLightweightPostgresConfig keeps footprint compact', () => {
  const conf = buildLightweightPostgresConfig({ port: 15435 });
  assert.match(conf, /listen_addresses = '127\.0\.0\.1'/);
  assert.match(conf, /port = 15435/);
  assert.match(conf, /shared_buffers = 32MB/);
  assert.match(conf, /max_connections = 30/);
});

test('clearStalePostmasterPid removes dead PID file and keeps live PID file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-pid-'));
  try {
    const pidFile = path.join(dir, 'postmaster.pid');
    writeFileSync(pidFile, '999999\n/tmp/pgdata\n');
    assert.equal(
      clearStalePostmasterPid(dir, { checkAlive: () => false }),
      true,
    );
    assert.equal(existsSync(pidFile), false);

    writeFileSync(pidFile, `${process.pid}\n/tmp/pgdata\n`);
    assert.equal(
      clearStalePostmasterPid(dir, { checkAlive: () => true }),
      false,
    );
    assert.equal(existsSync(pidFile), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('findAvailablePort falls back to an ephemeral port when preferred is busy', async () => {
  const blocker = createServer();
  await new Promise((resolve) =>
    blocker.listen(0, DEFAULT_POSTGRES_HOST, resolve),
  );
  const busyPort = blocker.address().port;
  try {
    const chosen = await findAvailablePort(busyPort, DEFAULT_POSTGRES_HOST);
    assert.notEqual(chosen, busyPort);
    assert.ok(chosen > 0);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('startPostgresRuntime manages initdb, user DB, pgvector, plugin schema, and stop', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-life-'));
  const dataHome = path.join(dir, 'home');
  makeFakePgRoot(dir, { withPgvector: true });
  try {
    const runtime = resolvePostgresRuntime(dir, { env: {} });
    assert.ok(runtime);
    assert.equal(runtime.hasPgvector, true);

    const calls = [];
    const databases = new Set(['postgres']);
    const schemas = new Map();

    const fakeExec = async (cmd, args) => {
      calls.push({ cmd: path.basename(cmd), args });
      const base = path.basename(cmd).replace(/\.exe$/i, '');
      if (base === 'initdb') {
        const dIdx = args.indexOf('-D');
        const dataDir = args[dIdx + 1];
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
        return { stdout: '', stderr: '' };
      }
      if (base === 'pg_ctl') {
        const dIdx = args.indexOf('-D');
        const dataDir = args[dIdx + 1];
        if (args.includes('start')) {
          writeFileSync(
            path.join(dataDir, 'postmaster.pid'),
            `${process.pid}\n`,
          );
        } else if (args.includes('stop')) {
          const pidFile = path.join(dataDir, 'postmaster.pid');
          if (existsSync(pidFile)) rmSync(pidFile);
        }
        return { stdout: '', stderr: '' };
      }
      if (base === 'psql') {
        const dIdx = args.indexOf('-d');
        const cIdx = args.indexOf('-c');
        const db = args[dIdx + 1];
        const sql = args[cIdx + 1];
        const checkMatch = sql.match(/datname = '([^']+)'/);
        if (checkMatch) {
          return {
            stdout: databases.has(checkMatch[1]) ? '1\n' : '\n',
            stderr: '',
          };
        }
        const createDbMatch = sql.match(/CREATE DATABASE "([^"]+)"/);
        if (createDbMatch) {
          databases.add(createDbMatch[1]);
          schemas.set(createDbMatch[1], new Set(['public']));
          return { stdout: '', stderr: '' };
        }
        const createSchemaMatch = sql.match(
          /CREATE SCHEMA IF NOT EXISTS "([^"]+)"/,
        );
        if (createSchemaMatch) {
          if (!schemas.has(db)) schemas.set(db, new Set(['public']));
          schemas.get(db).add(createSchemaMatch[1]);
          return { stdout: '', stderr: '' };
        }
        if (sql.includes('FROM pg_namespace')) {
          const list = [...(schemas.get(db) ?? ['public'])].sort().join('\n');
          return { stdout: list + '\n', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    let preparedElevated = null;
    const handle = await startPostgresRuntime({
      installDir: dir,
      dataHome,
      initialUserId: 'emp-0042',
      env: {},
      exec: fakeExec,
      checkElevated: () => true,
      prepareElevatedDir: (targetDir) => {
        preparedElevated = targetDir;
        return true;
      },
    });
    assert.ok(handle);
    assert.equal(preparedElevated, path.join(dataHome, 'auriga', 'pgdata'));
    assert.equal(handle.owned, true);
    assert.ok(databases.has('u_emp0042'));
    assert.ok(
      calls.some(
        (c) =>
          c.cmd.startsWith('psql') &&
          c.args.includes('CREATE EXTENSION IF NOT EXISTS vector;'),
      ),
    );

    const envVars = handle.envFor('emp-0042');
    assert.equal(envVars.PGUSER, DEFAULT_POSTGRES_USER);
    assert.equal(envVars.PGDATABASE, 'u_emp0042');
    assert.equal(
      envVars.AURIGA_PG_URL,
      `postgresql://postgres@127.0.0.1:${handle.info.port}/u_emp0042`,
    );

    // Ensure state file is written
    const saved = readPostgresState(dataHome);
    assert.equal(saved.port, handle.info.port);

    // Ensure plugin schema creation & listing work
    await handle.ensurePluginSchema('emp-0042', 'dsh-memwiki');
    const listed = await handle.listPluginSchemas('emp-0042');
    assert.deepEqual(listed, ['dsh_memwiki', 'public']);

    // Verify launchEnv injects PG vars and prepends postgres/bin to PATH
    const dshEnv = launchEnv(
      dir,
      dataHome,
      { PATH: '' },
      {
        prepareUserPython: false,
        postgres: handle,
        postgresUserId: 'emp-0042',
      },
    );
    assert.equal(dshEnv.PGDATABASE, 'u_emp0042');
    assert.equal(dshEnv.AURIGA_PG_URL, envVars.AURIGA_PG_URL);
    assert.ok(dshEnv.PATH.includes(handle.info.binDir));

    // Stop gracefully removes state file
    const stopped = await handle.stop();
    assert.equal(stopped, true);
    assert.equal(readPostgresState(dataHome), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('trimPostgresDirectory removes non-essential doc/include/pgAdmin directories', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-trim-test-'));
  try {
    mkdirSync(path.join(dir, 'bin'), { recursive: true });
    mkdirSync(path.join(dir, 'doc'), { recursive: true });
    mkdirSync(path.join(dir, 'include'), { recursive: true });
    mkdirSync(path.join(dir, 'pgAdmin 4'), { recursive: true });
    writeFileSync(path.join(dir, 'bin', 'postgres'), 'bin');
    writeFileSync(path.join(dir, 'doc', 'index.html'), 'doc');
    trimPostgresDirectory(dir);
    assert.equal(existsSync(path.join(dir, 'bin', 'postgres')), true);
    assert.equal(existsSync(path.join(dir, 'doc')), false);
    assert.equal(existsSync(path.join(dir, 'include')), false);
    assert.equal(existsSync(path.join(dir, 'pgAdmin 4')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('postgresEnvForUser returns empty object when info is missing', () => {
  assert.deepEqual(postgresEnvForUser(null, 'u1'), {});
});

test('ensureWindowsElevatedDataDirAccess grants current user SID Full Control on pgdata', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-acl-'));
  const pgdata = path.join(dir, 'pgdata');
  const calls = [];
  try {
    const ok = ensureWindowsElevatedDataDirAccess(pgdata, {
      platform: 'win32',
      execSync: (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === 'whoami') {
          return '"WORKSTATION\\Administrator","S-1-5-21-111-222-333-500"\r\n';
        }
        return '';
      },
    });
    assert.equal(ok, true);
    assert.equal(existsSync(pgdata), true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].cmd, 'icacls');
    assert.deepEqual(calls[1].args, [
      pgdata,
      '/grant',
      '*S-1-5-21-111-222-333-500:(OI)(CI)F',
      '/T',
      '/Q',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real bundled PostgreSQL starts cleanly even under elevated Windows runner', async (t) => {
  const pgRuntime = process.env.AURIGA_TEST_PG_RUNTIME;
  if (!pgRuntime) {
    t.skip('AURIGA_TEST_PG_RUNTIME not set');
    return;
  }
  const dataHome = mkdtempSync(path.join(tmpdir(), 'auriga-pg-real-ci-'));
  let handle = null;
  try {
    handle = await startPostgresRuntime({
      dataHome,
      initialUserId: 'ci-elevated',
      env: { ...process.env, AURIGA_PG_RUNTIME: pgRuntime },
    });
    assert.ok(handle, 'bundled PostgreSQL must start under current session');
    const rows = await pgSimpleQuery({
      host: handle.info.host,
      port: handle.info.port,
      user: handle.info.user,
      database: 'u_cielevated',
      sql: 'SELECT current_database();',
    });
    assert.deepEqual(rows, [['u_cielevated']]);
  } finally {
    if (handle) await handle.stop();
    rmSync(dataHome, { recursive: true, force: true });
  }
});

test('pluginSchemaName blocks information_schema as well as pg_ and public', () => {
  assert.ok(pluginSchemaName('information_schema').startsWith('p_'));
});

function pgFrame(typeChar, payload) {
  const header = Buffer.alloc(5);
  header[0] = typeChar.charCodeAt(0);
  header.writeInt32BE(4 + payload.length, 1);
  return Buffer.concat([header, payload]);
}

test('pgSimpleQuery handles startup FATAL disconnect, malformed frames, and cleartext auth over real TCP', async () => {
  // 1. Startup FATAL immediately followed by socket close must reject fast with server error
  const fatalServer = createServer((socket) => {
    socket.once('data', () => {
      const errPayload = Buffer.from('SFATAL\0Mdatabase does not exist\0\0');
      socket.end(pgFrame('E', errPayload));
    });
  });
  await new Promise((r) => fatalServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgSimpleQuery({
        port: fatalServer.address().port,
        database: 'u_missing',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /database does not exist/,
    );
  } finally {
    await new Promise((r) => fatalServer.close(r));
  }

  // 2. Malformed frame length (< 4) must reject immediately without infinite loop
  const badFrameServer = createServer((socket) => {
    socket.once('data', () => {
      const bad = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x00]); // len = 0
      socket.write(bad);
    });
  });
  await new Promise((r) => badFrameServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgSimpleQuery({
        port: badFrameServer.address().port,
        database: 'postgres',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /Invalid PostgreSQL frame length/,
    );
  } finally {
    await new Promise((r) => badFrameServer.close(r));
  }

  // 3. Cleartext password auth + fragmented DataRow response
  const authServer = createServer((socket) => {
    let stage = 0;
    socket.on('data', (chunk) => {
      if (stage === 0) {
        stage = 1;
        const authCleartext = Buffer.alloc(4);
        authCleartext.writeInt32BE(3, 0);
        socket.write(pgFrame('R', authCleartext));
      } else if (stage === 1 && chunk[0] === 0x70) {
        stage = 2;
        const authOk = Buffer.alloc(4);
        authOk.writeInt32BE(0, 0);
        socket.write(
          Buffer.concat([pgFrame('R', authOk), pgFrame('Z', Buffer.from('I'))]),
        );
      } else if (stage === 2 && chunk[0] === 0x51) {
        const val = Buffer.from('ok-val');
        const rowPayload = Buffer.alloc(2 + 4 + val.length);
        rowPayload.writeInt16BE(1, 0);
        rowPayload.writeInt32BE(val.length, 2);
        val.copy(rowPayload, 6);
        const full = Buffer.concat([
          pgFrame('D', rowPayload),
          pgFrame('Z', Buffer.from('I')),
        ]);
        // Send fragmented across two chunks
        socket.write(full.subarray(0, 4));
        setTimeout(() => socket.write(full.subarray(4)), 5);
      }
    });
  });
  await new Promise((r) => authServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    const rows = await pgSimpleQuery({
      port: authServer.address().port,
      password: 'secret',
      database: 'u_test',
      sql: 'SELECT 1;',
      timeoutMs: 3000,
    });
    assert.deepEqual(rows, [['ok-val']]);
  } finally {
    await new Promise((r) => authServer.close(r));
  }
});
