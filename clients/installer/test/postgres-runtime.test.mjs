import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_POSTGRES_HOST,
  DEFAULT_POSTGRES_PORT,
  DEFAULT_POSTGRES_USER,
  LOCAL_FALLBACK_DB,
  MAINTENANCE_DB,
  buildLightweightPostgresConfig,
  buildRedactedPostgresUrl,
  clearStalePostmasterPid,
  ensurePostgresInitialized,
  ensureUserDatabase,
  isWindowsElevated,
  postgresDataDir,
  stopPostgresRuntime,
  ensureWindowsElevatedDataDirAccess,
  findAvailablePort,
  hasLegacyTrustAuth,
  hardenLegacyTrustAuth,
  pgQueryWithMeta,
  pgSimpleQuery,
  pluginSchemaName,
  postgresEnvForUser,
  postgresPasswordPath,
  postgresStatePath,
  readPostgresState,
  resolvePostgresRuntime,
  restrictWindowsFileToCurrentUser,
  rotatePostgresLogIfNeeded,
  startPostgresRuntime,
  userDatabaseName,
  writePostgresState,
} from '../runtime/postgres-runtime.mjs';
import { trimPostgresDirectory } from '../scripts/postgres-runtime.mjs';
import { launchEnv, postgresCommand } from '../runtime/core.mjs';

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

test('buildLightweightPostgresConfig keeps footprint compact and uses port 65432', () => {
  assert.equal(DEFAULT_POSTGRES_PORT, 65432);
  const conf = buildLightweightPostgresConfig({ port: 65432 });
  assert.match(conf, /listen_addresses = '127\.0\.0\.1'/);
  assert.match(conf, /port = 65432/);
  assert.match(conf, /password_encryption = 'scram-sha-256'/);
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
        writeFileSync(
          path.join(dataDir, 'pg_hba.conf'),
          'host all all 127.0.0.1/32 scram-sha-256\n',
        );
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
    assert.ok(handle.info.password && handle.info.password.length >= 32);
    assert.equal(envVars.PGPASSWORD, handle.info.password);
    assert.equal(
      envVars.AURIGA_PG_URL,
      `postgresql://postgres:${handle.info.password}@127.0.0.1:${handle.info.port}/u_emp0042`,
    );
    assert.equal(existsSync(postgresPasswordPath(dataHome)), true);
    const initCall = calls.find((c) => c.cmd.startsWith('initdb'));
    assert.ok(initCall);
    assert.ok(initCall.args.includes('--auth=scram-sha-256'));
    const pwFlag = initCall.args.find((a) => a.startsWith('--pwfile='));
    assert.ok(pwFlag);
    assert.equal(existsSync(pwFlag.slice('--pwfile='.length)), false);

    // Ensure state file is written with password
    const saved = readPostgresState(dataHome);
    assert.equal(saved.port, handle.info.port);
    assert.equal(saved.password, handle.info.password);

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
      password: handle.info.password,
      database: 'u_cielevated',
      sql: 'SELECT current_database();',
    });
    assert.deepEqual(rows, [['u_cielevated']]);
  } finally {
    if (handle) await handle.stop();
    rmSync(dataHome, { recursive: true, force: true });
  }
});

test('real Windows bundled PostgreSQL accepts the first SCRAM connection after an in-place upgrade and a restart', async (t) => {
  const pgRuntime = process.env.AURIGA_TEST_PG_RUNTIME;
  if (process.platform !== 'win32' || !pgRuntime) {
    t.skip('Windows with AURIGA_TEST_PG_RUNTIME required');
    return;
  }
  const dataHome = mkdtempSync(path.join(tmpdir(), 'auriga-pg-legacy-ci-'));
  const dataDir = postgresDataDir(dataHome);
  const env = { ...process.env, AURIGA_PG_RUNTIME: pgRuntime };
  const runtime = resolvePostgresRuntime(null, { env });
  assert.ok(runtime);
  let handle;
  const options = {
    dataHome,
    env,
    runtime,
    initialUserId: 'ci-migrate',
    preferredPort: 32000 + Math.floor(Math.random() * 10000),
  };
  const query = (sql) =>
    pgSimpleQuery({
      host: handle.info.host,
      port: handle.info.port,
      user: handle.info.user,
      database: 'u_cimigrate',
      password: handle.info.password,
      requireScram: true,
      sql,
    });
  try {
    if (isWindowsElevated()) ensureWindowsElevatedDataDirAccess(dataDir);
    // Construct only a fresh legacy fixture. Production always sets a password.
    await ensurePostgresInitialized(runtime, dataDir, { env });
    assert.ok(hasLegacyTrustAuth(dataDir));
    const control = path.join(dataDir, 'global', 'pg_control');
    const systemId = () => readFileSync(control).subarray(0, 8).toString('hex');
    const previousId = systemId();
    handle = await startPostgresRuntime(options);
    assert.ok(handle?.owned);
    assert.equal(hasLegacyTrustAuth(dataDir), false);
    assert.equal(systemId(), previousId);
    await query('CREATE TABLE preserved (id INTEGER);');
    await query('INSERT INTO preserved VALUES (29);');
    assert.equal(await handle.stop(), true);
    handle = await startPostgresRuntime(options);
    assert.equal(systemId(), previousId);
    assert.deepEqual(await query('SELECT id FROM preserved;'), [['29']]);
  } finally {
    if (handle) await handle.stop();
    const pidFile = path.join(dataDir, 'postmaster.pid');
    if (existsSync(pidFile))
      await stopPostgresRuntime(runtime, dataDir, { dataHome, env });
    assert.equal(existsSync(pidFile), false);
    rmSync(dataHome, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('legacy auth migration reports an unconfirmed stop without echoing SQL or credentials', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-stop-unconfirmed-'));
  const dataHome = path.join(dir, 'home'),
    dataDir = postgresDataDir(dataHome);
  makeFakePgRoot(dir, { withPgvector: false });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
  writeFileSync(
    path.join(dataDir, 'pg_hba.conf'),
    'host all all 127.0.0.1/32 trust\n',
  );
  let stops = 0;
  const exec = async (cmd, args) => {
    const base = path.basename(cmd).replace(/\.exe$/i, '');
    if (base === 'pg_ctl' && args.includes('start'))
      writeFileSync(path.join(dataDir, 'postmaster.pid'), process.pid + '\n');
    if (base === 'pg_ctl' && args.includes('stop')) {
      stops++;
      throw new Error('failure to stop');
    }
    if (base === 'psql')
      throw Object.assign(new Error('private detail ' + args.at(-1)), {
        code: 'ECONNRESET',
      });
    return { stdout: '', stderr: '' };
  };
  try {
    await assert.rejects(
      startPostgresRuntime({
        installDir: dir,
        dataHome,
        env: {},
        exec,
        checkElevated: () => false,
      }),
      (error) => {
        assert.match(error.message, /未能确认.*停止/);
        assert.doesNotMatch(
          error.message,
          /已停止实例|private detail|ALTER USER|PASSWORD/,
        );
        assert.equal(error.migrationStage, 'set-password');
        assert.equal(error.migrationCode, 'ECONNRESET');
        return true;
      },
    );
    assert.equal(stops, 1);
    assert.equal(readPostgresState(dataHome), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

test('pgQueryWithMeta completes SCRAM-SHA-256 handshake and parses RowDescription column names', async () => {
  const testPass = randomBytes(16).toString('hex');
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(
    Buffer.from(testPass),
    salt,
    iterations,
    32,
    'sha256',
  );
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();

  const scramServer = createServer((socket) => {
    let stage = 0;
    let clientFirstBare = '';
    let serverFirst = '';
    socket.on('data', (chunk) => {
      if (stage === 0) {
        stage = 1;
        const payload = Buffer.concat([
          Buffer.from([0, 0, 0, 10]),
          Buffer.from('SCRAM-SHA-256\0\0'),
        ]);
        socket.write(pgFrame('R', payload));
      } else if (stage === 1 && chunk[0] === 0x70) {
        stage = 2;
        const body = chunk.subarray(5);
        const nul = body.indexOf(0);
        const msgLen = body.readInt32BE(nul + 1);
        const clientFirst = body
          .subarray(nul + 5, nul + 5 + msgLen)
          .toString('utf8');
        clientFirstBare = clientFirst.replace(/^n,,/, '');
        const cNonce = clientFirstBare.split('r=')[1];
        serverFirst = `r=${cNonce}srv999,s=${salt.toString('base64')},i=${iterations}`;
        const payload = Buffer.concat([
          Buffer.from([0, 0, 0, 11]),
          Buffer.from(serverFirst, 'utf8'),
        ]);
        socket.write(pgFrame('R', payload));
      } else if (stage === 2 && chunk[0] === 0x70) {
        stage = 3;
        const clientFinal = chunk.subarray(5).toString('utf8');
        const withoutProof = clientFinal.split(',p=')[0];
        const proofB64 = clientFinal.split(',p=')[1];
        const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`;
        const expectedClientSig = createHmac('sha256', storedKey)
          .update(authMessage)
          .digest();
        const proof = Buffer.from(proofB64, 'base64');
        const recoveredClientKey = Buffer.alloc(proof.length);
        for (let i = 0; i < proof.length; i += 1) {
          recoveredClientKey[i] = proof[i] ^ expectedClientSig[i];
        }
        assert.deepEqual(
          createHash('sha256').update(recoveredClientKey).digest(),
          storedKey,
        );
        const serverSig = createHmac('sha256', serverKey)
          .update(authMessage)
          .digest()
          .toString('base64');
        const saslFinal = Buffer.concat([
          Buffer.from([0, 0, 0, 12]),
          Buffer.from(`v=${serverSig}`, 'utf8'),
        ]);
        const authOk = Buffer.from([0, 0, 0, 0]);
        socket.write(
          Buffer.concat([
            pgFrame('R', saslFinal),
            pgFrame('R', authOk),
            pgFrame('Z', Buffer.from('I')),
          ]),
        );
      } else if (stage === 3 && chunk[0] === 0x51) {
        const colName = Buffer.from('db_name\0');
        const meta = Buffer.alloc(18);
        const rowDesc = Buffer.concat([Buffer.from([0, 1]), colName, meta]);
        const val = Buffer.from('u_local');
        const rowData = Buffer.alloc(2 + 4 + val.length);
        rowData.writeInt16BE(1, 0);
        rowData.writeInt32BE(val.length, 2);
        val.copy(rowData, 6);
        socket.write(
          Buffer.concat([
            pgFrame('T', rowDesc),
            pgFrame('D', rowData),
            pgFrame('Z', Buffer.from('I')),
          ]),
        );
      }
    });
  });

  await new Promise((r) => scramServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    const res = await pgQueryWithMeta({
      port: scramServer.address().port,
      password: testPass,
      database: 'u_local',
      sql: 'SELECT current_database() AS db_name;',
      timeoutMs: 3000,
    });
    assert.deepEqual(res, {
      columns: ['db_name'],
      rows: [['u_local']],
    });
  } finally {
    await new Promise((r) => scramServer.close(r));
  }
});

for (const platform of ['win32', 'linux']) {
  test(`legacy auth on ${platform} demands a separate password verification and never restores trust after failure`, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-check-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const hba = path.join(dir, 'pg_hba.conf');
    writeFileSync(hba, 'host all all 127.0.0.1/32 trust\n');
    const sqlCalls = [],
      logs = [];
    const exec = async (_cmd, args, options) => {
      const sql = args[args.indexOf('-c') + 1];
      if (sql.startsWith('ALTER USER')) sqlCalls.push('set');
      else if (sql.includes('pg_reload_conf')) sqlCalls.push('reload');
      else if (sql === 'SELECT 1;') {
        assert.equal(options.env.PGPASSWORD, 'fixture');
        sqlCalls.push('verify');
        throw Object.assign(new Error('never print fixture'), {
          pgCode: '28P01',
        });
      }
      return { stdout: '', stderr: '' };
    };
    await assert.rejects(
      hardenLegacyTrustAuth(
        { root: dir, psql: 'psql', binDir: dir },
        { host: '127.0.0.1', port: 65432, user: 'postgres' },
        dir,
        'fixture',
        {
          platform,
          env: {},
          exec,
          reloadRetries: 1,
          logger: { info: (line) => logs.push(line) },
        },
      ),
      { migrationStage: 'verify-scram', migrationCode: '28P01' },
    );
    assert.deepEqual(
      sqlCalls,
      platform === 'win32' ? ['set', 'verify'] : ['set', 'reload', 'verify'],
    );
    assert.equal(hasLegacyTrustAuth(dir), false);
    assert.match(
      logs.join(''),
      /stage=verify-scram verified=false elapsed_ms=\d+/,
    );
    assert.doesNotMatch(logs.join(''), /fixture|ALTER USER/);
  });
}

for (const fault of ['write-state', 'hba-unreadable', 'hba-changed']) {
  test(`cold legacy migration stops safely on ${fault} and keeps the original data`, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-handoff-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const dataHome = path.join(dir, 'home'),
      dataDir = postgresDataDir(dataHome);
    const state = postgresStatePath(dataHome),
      hba = path.join(dataDir, 'pg_hba.conf');
    makeFakePgRoot(dir, { withPgvector: false });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
    writeFileSync(path.join(dataDir, 'data.sample'), 'preserve');
    if (fault === 'hba-unreadable') mkdirSync(hba);
    else writeFileSync(hba, 'host all all 127.0.0.1/32 trust\n');
    let stops = 0,
      checks = 0;
    const exec = async (cmd, args) => {
      const base = path.basename(cmd).replace(/\.exe$/i, '');
      if (base === 'pg_ctl' && args.includes('start'))
        writeFileSync(path.join(dataDir, 'postmaster.pid'), process.pid + '\n');
      if (base === 'pg_ctl' && args.includes('stop')) {
        stops++;
        rmSync(path.join(dataDir, 'postmaster.pid'));
      }
      if (base === 'psql') {
        const sql = args[args.indexOf('-c') + 1];
        if (fault === 'hba-changed' && sql.startsWith('ALTER USER'))
          writeFileSync(hba, '# other config\n');
        if (sql === 'SELECT 1;') {
          checks++;
          if (fault === 'write-state') mkdirSync(state);
        }
        if (sql.includes('pg_database')) return { stdout: '1\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };
    const start = () =>
      startPostgresRuntime({
        installDir: dir,
        dataHome,
        env: {},
        exec,
        checkElevated: () => false,
      });
    await assert.rejects(start(), (error) => {
      assert.equal(
        error.migrationStage,
        fault === 'write-state' ? 'write-state' : 'read-hba',
      );
      assert.match(error.message, /已停止实例/);
      assert.doesNotMatch(
        error.message,
        /pg\.json|pg_hba|PASSWORD|[0-9a-f]{64}/,
      );
      return true;
    });
    assert.equal(stops, 1);
    assert.equal(checks, fault === 'write-state' ? 1 : 0);
    assert.equal(
      readFileSync(path.join(dataDir, 'data.sample'), 'utf8'),
      'preserve',
    );
    assert.equal(readPostgresState(dataHome), null);
    if (fault === 'write-state') {
      assert.equal(hasLegacyTrustAuth(dataDir), false);
      assert.ok(
        !readdirSync(path.dirname(state)).some(
          (file) => file.startsWith('pg.json.') && file.endsWith('.tmp'),
        ),
      );
      const secret = readFileSync(
        postgresPasswordPath(dataHome),
        'utf8',
      ).trim();
      rmSync(state, { recursive: true });
      const handle = await start();
      assert.ok(handle);
      assert.equal(readPostgresState(dataHome).password, secret);
      await handle.stop();
      assert.equal(stops, 2);
    }
  });
}

test('startPostgresRuntime migrates legacy trust pg_hba.conf to scram-sha-256 in place', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-migrate-'));
  const dataHome = path.join(dir, 'home');
  const dataDir = path.join(dataHome, 'auriga', 'pgdata');
  makeFakePgRoot(dir, { withPgvector: false });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
  writeFileSync(
    path.join(dataDir, 'pg_hba.conf'),
    '# legacy config\nhost all all 127.0.0.1/32 trust # inline comment\n',
  );
  const sqlCalls = [];
  const fakeExec = async (cmd, args) => {
    const base = path.basename(cmd).replace(/\.exe$/i, '');
    if (base === 'pg_ctl' && args.includes('start')) {
      writeFileSync(path.join(dataDir, 'postmaster.pid'), `${process.pid}\n`);
    } else if (base === 'psql') {
      const sql = args[args.indexOf('-c') + 1];
      sqlCalls.push(sql);
      if (sql.includes('pg_database')) return { stdout: '1\n', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
  try {
    assert.equal(hasLegacyTrustAuth(dataDir), true);
    const handle = await startPostgresRuntime({
      installDir: dir,
      dataHome,
      env: {},
      exec: fakeExec,
      checkElevated: () => false,
    });
    assert.ok(handle);
    assert.equal(hasLegacyTrustAuth(dataDir), false);
    const updatedHba = readFileSync(path.join(dataDir, 'pg_hba.conf'), 'utf8');
    assert.match(updatedHba, /127\.0\.0\.1\/32 scram-sha-256 # inline comment/);
    assert.ok(
      sqlCalls.some((s) => s.startsWith('ALTER USER "postgres" WITH PASSWORD')),
    );
    assert.equal(
      sqlCalls.includes('SELECT pg_reload_conf();'),
      process.platform !== 'win32',
    );
    assert.equal(sqlCalls.filter((s) => s === 'SELECT 1;').length, 1);
    assert.ok(sqlCalls.includes('SELECT 1;'));
    await handle.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureUserDatabase ignores concurrent duplicate database (42P04) error', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-dup-'));
  makeFakePgRoot(dir, { withPgvector: false });
  const runtime = resolvePostgresRuntime(dir, { env: {} });
  try {
    const res = await ensureUserDatabase(
      runtime,
      { host: '127.0.0.1', port: 65432, user: 'postgres', password: 'pw' },
      'race-user',
      {
        exec: async (_cmd, args) => {
          const sql = args[args.indexOf('-c') + 1];
          if (sql.includes('pg_database')) return { stdout: '\n', stderr: '' };
          const err = new Error('database "u_raceuser" already exists');
          err.pgCode = '42P04';
          throw err;
        },
      },
    );
    assert.deepEqual(res, { database: 'u_raceuser', created: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildRedactedPostgresUrl masks credentials while keeping host, port, and database', () => {
  assert.equal(
    buildRedactedPostgresUrl(
      { host: '127.0.0.1', port: 65432, user: 'postgres', password: 'secret' },
      '009527',
    ),
    'postgresql://postgres:***@127.0.0.1:65432/u_009527',
  );
  assert.equal(
    buildRedactedPostgresUrl(
      { host: '127.0.0.1', port: 65432, user: 'postgres', password: '' },
      '009527',
    ),
    'postgresql://postgres@127.0.0.1:65432/u_009527',
  );
});

test('restrictWindowsFileToCurrentUser tightens NTFS ACL to current user SID and SYSTEM', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-sec-'));
  const secretFile = path.join(dir, 'pg.secret');
  writeFileSync(secretFile, 'abc\n');
  const calls = [];
  try {
    const ok = restrictWindowsFileToCurrentUser(secretFile, {
      platform: 'win32',
      execSync: (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === 'whoami') {
          return '"HOST\\Dev","S-1-5-21-1-2-3-1001"\r\n';
        }
        return '';
      },
    });
    assert.equal(ok, true);
    assert.equal(calls[1].cmd, 'icacls');
    assert.deepEqual(calls[1].args, [
      secretFile,
      '/inheritance:r',
      '/grant:r',
      '*S-1-5-21-1-2-3-1001:F',
      '*S-1-5-18:F',
      '/Q',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rotatePostgresLogIfNeeded rotates oversized log to .1 backup', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-rot-'));
  const logFile = path.join(dir, 'auriga-pg.log');
  try {
    writeFileSync(logFile, 'x'.repeat(200));
    assert.equal(rotatePostgresLogIfNeeded(logFile, 1024), false);
    assert.equal(rotatePostgresLogIfNeeded(logFile, 100), true);
    assert.equal(existsSync(logFile), false);
    assert.equal(existsSync(`${logFile}.1`), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pgQueryWithMeta preserves first server error and enforces maxResponseBytes', async () => {
  const oversizedServer = createServer((socket) => {
    socket.once('data', () => {
      const authOk = Buffer.from([0, 0, 0, 0]);
      socket.write(
        Buffer.concat([pgFrame('R', authOk), pgFrame('Z', Buffer.from('I'))]),
      );
      socket.once('data', () => {
        const big = Buffer.alloc(4096, 0x41);
        const rowData = Buffer.alloc(2 + 4 + big.length);
        rowData.writeInt16BE(1, 0);
        rowData.writeInt32BE(big.length, 2);
        big.copy(rowData, 6);
        socket.write(
          Buffer.concat([
            pgFrame('D', rowData),
            pgFrame('Z', Buffer.from('I')),
          ]),
        );
      });
    });
  });
  await new Promise((r) => oversizedServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgQueryWithMeta({
        port: oversizedServer.address().port,
        database: 'u_local',
        sql: 'SELECT 1;',
        maxResponseBytes: 512,
        timeoutMs: 3000,
      }),
      /exceeded limit/,
    );
  } finally {
    await new Promise((r) => oversizedServer.close(r));
  }
});

test('pgQueryWithMeta rejects skipped SCRAM final verification, bad nonce/iterations, and trust under requireScram', async () => {
  // 1. Server starts SASL (10) then skips SASLFinal (12) and sends AuthOk (0) + ReadyForQuery ('Z')
  const skipFinalServer = createServer((socket) => {
    let stage = 0;
    socket.on('data', () => {
      if (stage === 0) {
        stage = 1;
        socket.write(
          pgFrame(
            'R',
            Buffer.concat([
              Buffer.from([0, 0, 0, 10]),
              Buffer.from('SCRAM-SHA-256\0\0'),
            ]),
          ),
        );
      } else if (stage === 1) {
        stage = 2;
        socket.write(
          Buffer.concat([
            pgFrame('R', Buffer.from([0, 0, 0, 0])),
            pgFrame('Z', Buffer.from('I')),
          ]),
        );
      }
    });
  });
  await new Promise((r) => skipFinalServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgQueryWithMeta({
        port: skipFinalServer.address().port,
        password: 'pw',
        database: 'u_local',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /skipped SCRAM-SHA-256 final verification/,
    );
  } finally {
    await new Promise((r) => skipFinalServer.close(r));
  }

  // 2. Server returns trust AuthOk (0) when requireScram=true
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
  await new Promise((r) => trustServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgQueryWithMeta({
        port: trustServer.address().port,
        password: 'pw',
        requireScram: true,
        database: 'u_local',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /did not enforce SCRAM-SHA-256/,
    );
  } finally {
    await new Promise((r) => trustServer.close(r));
  }

  // 3. Server sends excessive iterations (DoS guard) in SASLContinue (11)
  const highIterServer = createServer((socket) => {
    let stage = 0;
    socket.on('data', (chunk) => {
      if (stage === 0) {
        stage = 1;
        socket.write(
          pgFrame(
            'R',
            Buffer.concat([
              Buffer.from([0, 0, 0, 10]),
              Buffer.from('SCRAM-SHA-256\0\0'),
            ]),
          ),
        );
      } else if (stage === 1 && chunk[0] === 0x70) {
        stage = 2;
        const body = chunk.subarray(5);
        const nul = body.indexOf(0);
        const msgLen = body.readInt32BE(nul + 1);
        const clientFirst = body
          .subarray(nul + 5, nul + 5 + msgLen)
          .toString('utf8');
        const cNonce = clientFirst.split('r=')[1];
        const serverFirst = `r=${cNonce}extra,s=MTIzNA==,i=9999999`;
        socket.write(
          pgFrame(
            'R',
            Buffer.concat([
              Buffer.from([0, 0, 0, 11]),
              Buffer.from(serverFirst, 'utf8'),
            ]),
          ),
        );
      }
    });
  });
  await new Promise((r) => highIterServer.listen(0, DEFAULT_POSTGRES_HOST, r));
  try {
    await assert.rejects(
      pgQueryWithMeta({
        port: highIterServer.address().port,
        password: 'pw',
        database: 'u_local',
        sql: 'SELECT 1;',
        timeoutMs: 3000,
      }),
      /Invalid PostgreSQL SCRAM-SHA-256 server challenge/,
    );
  } finally {
    await new Promise((r) => highIterServer.close(r));
  }
});

test('startPostgresRuntime hardens reused legacy trust instance and fails closed when hardening fails', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-reuse-harden-'));
  const dataHome = path.join(dir, 'home');
  const dataDir = path.join(dataHome, 'auriga', 'pgdata');
  makeFakePgRoot(dir, { withPgvector: false });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
  writeFileSync(
    path.join(dataDir, 'pg_hba.conf'),
    'host all all 127.0.0.1/32 trust\n',
  );
  writeFileSync(path.join(dataDir, 'postmaster.pid'), `${process.pid}\n`);
  writePostgresState(
    dataHome,
    {
      schemaVersion: 1,
      host: '127.0.0.1',
      port: 65432,
      user: 'postgres',
      pid: process.pid,
      binDir: path.join(dir, 'runtime', 'postgres', 'bin'),
      dataDir,
    },
    { secureFile: () => false },
  );

  let stopCalled = false;
  const failingExec = async (cmd, args) => {
    const base = path.basename(cmd).replace(/\.exe$/i, '');
    if (base === 'pg_ctl' && args.includes('stop')) {
      stopCalled = true;
      return { stdout: '', stderr: '' };
    }
    if (base === 'psql') {
      const sql = args[args.indexOf('-c') + 1];
      if (sql.startsWith('ALTER USER')) throw new Error('alter failed');
    }
    return { stdout: '', stderr: '' };
  };

  try {
    await assert.rejects(
      startPostgresRuntime({
        installDir: dir,
        dataHome,
        env: {},
        exec: failingExec,
        checkElevated: () => false,
      }),
      /升级运行中旧版免密实例为 scram-sha-256 失败/,
    );
    assert.equal(stopCalled, true);

    // Now succeed on reuse and verify pg.json gets updated with password
    writePostgresState(
      dataHome,
      {
        schemaVersion: 1,
        host: '127.0.0.1',
        port: 65432,
        user: 'postgres',
        pid: process.pid,
        binDir: path.join(dir, 'runtime', 'postgres', 'bin'),
        dataDir,
      },
      { secureFile: () => false },
    );
    const okExec = async (cmd, args) => {
      const base = path.basename(cmd).replace(/\.exe$/i, '');
      if (base === 'psql') {
        const sql = args[args.indexOf('-c') + 1];
        if (sql.includes('pg_database')) return { stdout: '1\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };
    const handle = await startPostgresRuntime({
      installDir: dir,
      dataHome,
      env: {},
      exec: okExec,
      checkElevated: () => false,
    });
    assert.ok(handle);
    assert.equal(hasLegacyTrustAuth(dataDir), false);
    const saved = readPostgresState(dataHome);
    assert.ok(saved?.password && saved.password.length >= 32);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stop waits for in-flight healing and prevents orphan postgres instances', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auriga-pg-heal-race-'));
  const dataHome = path.join(dir, 'home');
  const dataDir = path.join(dataHome, 'auriga', 'pgdata');
  makeFakePgRoot(dir, { withPgvector: false });

  let startCount = 0;
  let stopCount = 0;
  let releaseSecondStart;
  const secondStartEntered = new Promise((r) => {
    releaseSecondStart = r;
  });
  let unblockSecondStart;
  const secondStartGate = new Promise((r) => {
    unblockSecondStart = r;
  });

  const fakeExec = async (cmd, args) => {
    const base = path.basename(cmd).replace(/\.exe$/i, '');
    if (base === 'initdb') {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n');
      writeFileSync(
        path.join(dataDir, 'pg_hba.conf'),
        'host all all 127.0.0.1/32 scram-sha-256\n',
      );
      return { stdout: '', stderr: '' };
    }
    if (base === 'pg_ctl' && args.includes('start')) {
      startCount += 1;
      if (startCount === 2) {
        releaseSecondStart();
        await secondStartGate;
      }
      writeFileSync(path.join(dataDir, 'postmaster.pid'), `${process.pid}\n`);
      return { stdout: '', stderr: '' };
    }
    if (base === 'pg_ctl' && args.includes('stop')) {
      stopCount += 1;
      const pidFile = path.join(dataDir, 'postmaster.pid');
      if (existsSync(pidFile)) rmSync(pidFile);
      return { stdout: '', stderr: '' };
    }
    if (base === 'psql') {
      const sql = args[args.indexOf('-c') + 1];
      if (sql.includes('pg_database')) return { stdout: '1\n', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };

  try {
    const handle = await startPostgresRuntime({
      installDir: dir,
      dataHome,
      env: {},
      exec: fakeExec,
      checkElevated: () => false,
    });
    // Simulate unexpected PG crash (both in-memory handle and on-disk pg.json have dead PID)
    handle.info.pid = 99999999;
    writePostgresState(
      dataHome,
      { ...handle.info, pid: 99999999 },
      { secureFile: () => false },
    );
    const healPromise = handle.ensureRunning();
    await secondStartEntered;

    // Concurrent stop while healing is still starting pg_ctl
    const stopPromise = handle.stop();
    unblockSecondStart();
    await Promise.all([healPromise, stopPromise]);

    assert.ok(stopCount >= 1);
    assert.equal(existsSync(path.join(dataDir, 'postmaster.pid')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('postgresCommand status respects env.PGDATABASE when --user is omitted and ignores postgres', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'auriga-pg-cmd-'));
  const dataHome = path.join(root, 'data');
  const verDir = path.join(root, 'versions', 'v1');
  makeFakePgRoot(verDir, { withPgvector: false });
  writeFileSync(
    path.join(root, 'install.json'),
    JSON.stringify({ current: 'v1', dataHome }),
  );
  try {
    const fromEnv = await postgresCommand(root, 'status', {
      env: { PGDATABASE: 'u_009527' },
    });
    assert.equal(fromEnv.database, 'u_009527');
    const ignoredDefault = await postgresCommand(root, 'status', {
      env: { PGDATABASE: 'postgres' },
    });
    assert.equal(ignoredDefault.database, LOCAL_FALLBACK_DB);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
