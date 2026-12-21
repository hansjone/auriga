/**
 * Embedded lightweight PostgreSQL 17 runtime manager for Cloud DSH containers
 * (both dedicated and shared).
 *
 * Model:
 *   - 1 lightweight PG instance per container (~30-50 MB RAM), or an optional
 *     dedicated plugin-postgres sidecar via AURIGA_CLOUD_PG_HOST.
 *   - 1 isolated Database per member/user ID: `u_<memberId>` (maintenance
 *     worker uses `u_maintenance`, never writes to `postgres`).
 *   - Superuser (`postgres`) direct access for simplicity; plugins create
 *     their own Schemas inside the member's Database.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_CLOUD_PG_HOST = '127.0.0.1';
export const DEFAULT_CLOUD_PG_PORT = 15435;
export const DEFAULT_CLOUD_PG_USER = 'postgres';
export const CLOUD_MAINTENANCE_DB = 'u_maintenance';
export const CLOUD_LOCAL_DB = 'u_local';

const PG_IDENTIFIER_MAX = 63;

export function cloudUserDatabaseName(memberId) {
  if (memberId === null || memberId === undefined) return CLOUD_MAINTENANCE_DB;
  const raw = String(memberId).trim();
  if (!raw) return CLOUD_MAINTENANCE_DB;
  const lower = raw.toLowerCase();
  if (lower === 'maintenance' || lower === 'u_maintenance')
    return CLOUD_MAINTENANCE_DB;
  if (lower === 'local' || lower === 'u_local') return CLOUD_LOCAL_DB;
  if (/^u_[a-z0-9_]{1,61}$/.test(lower)) return lower;
  const compact = lower
    .replace(/-/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '');
  if (compact && compact.length <= PG_IDENTIFIER_MAX - 2) {
    return `u_${compact}`;
  }
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `u_${digest}`;
}

export function buildCloudPostgresUrl({
  host = DEFAULT_CLOUD_PG_HOST,
  port = DEFAULT_CLOUD_PG_PORT,
  user = DEFAULT_CLOUD_PG_USER,
  password = '',
  database = CLOUD_MAINTENANCE_DB,
} = {}) {
  const auth = password
    ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}`
    : encodeURIComponent(user);
  return `postgresql://${auth}@${host}:${port}/${encodeURIComponent(database)}`;
}

export function cloudPostgresEnvForUser(info, memberId) {
  if (!info || !info.port) return {};
  const host = info.host || DEFAULT_CLOUD_PG_HOST;
  const port = Number(info.port);
  const user = info.user || DEFAULT_CLOUD_PG_USER;
  const database = cloudUserDatabaseName(memberId);
  const out = {
    AURIGA_PG_URL: buildCloudPostgresUrl({
      host,
      port,
      user,
      password: info.password || '',
      database,
    }),
    PGHOST: host,
    PGPORT: String(port),
    PGUSER: user,
    PGDATABASE: database,
  };
  if (info.password) out.PGPASSWORD = info.password;
  if (info.binDir) out.AURIGA_PG_BIN = info.binDir;
  return out;
}

/**
 * Locate bundled PostgreSQL 17 binaries inside the cloud DSH container.
 */
export function resolveCloudPostgresBinaries(env = process.env) {
  const candidates = [
    env?.AURIGA_PG_RUNTIME,
    '/opt/auriga-tools/postgres',
    '/usr/lib/postgresql/17',
  ].filter(Boolean);

  for (const root of candidates) {
    const binDir = path.join(root, 'bin');
    const postgres = path.join(binDir, 'postgres');
    const initdb = path.join(binDir, 'initdb');
    const pgCtl = path.join(binDir, 'pg_ctl');
    const psql = path.join(binDir, 'psql');
    if (existsSync(postgres) && existsSync(initdb) && existsSync(pgCtl)) {
      const hasPgvector =
        existsSync(path.join(root, 'share', 'extension', 'vector.control')) ||
        existsSync(
          path.join(root, 'share', 'postgresql', 'extension', 'vector.control'),
        ) ||
        existsSync('/usr/share/postgresql/17/extension/vector.control');
      return {
        root,
        binDir,
        postgres,
        initdb,
        pgCtl,
        psql: existsSync(psql) ? psql : null,
        hasPgvector,
      };
    }
  }
  return null;
}

function runtimeExecEnv(runtime, baseEnv = process.env) {
  const libDir = path.join(runtime.root, 'lib');
  const next = {
    ...baseEnv,
    LC_ALL: 'C',
    PATH: [runtime.binDir, baseEnv.PATH].filter(Boolean).join(':'),
  };
  if (existsSync(libDir)) {
    next.LD_LIBRARY_PATH = [libDir, baseEnv.LD_LIBRARY_PATH]
      .filter(Boolean)
      .join(':');
  }
  return next;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function clearStaleCloudPid(dataDir, checkAlive = isPidAlive) {
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (!existsSync(pidFile)) return false;
  try {
    const first = readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]?.trim();
    const pid = Number.parseInt(first ?? '', 10);
    if (!Number.isInteger(pid) || pid <= 0 || !checkAlive(pid)) {
      unlinkSync(pidFile);
      return true;
    }
  } catch {
    // Let pg_ctl report concrete failure.
  }
  return false;
}

export async function findCloudPort(
  preferredPort = DEFAULT_CLOUD_PG_PORT,
  host = DEFAULT_CLOUD_PG_HOST,
) {
  const probe = (port) =>
    new Promise((resolve, reject) => {
      const server = createServer();
      server.unref();
      server.once('error', reject);
      server.listen(port, host, () => {
        const addr = server.address();
        const bound = typeof addr === 'object' && addr ? addr.port : 0;
        server.close(() => resolve(bound));
      });
    });
  if (Number.isInteger(preferredPort) && preferredPort > 0) {
    try {
      return await probe(preferredPort);
    } catch {
      // Fall back to ephemeral port.
    }
  }
  return probe(0);
}

export function buildCloudPostgresConfig({
  host = DEFAULT_CLOUD_PG_HOST,
  port = DEFAULT_CLOUD_PG_PORT,
} = {}) {
  return (
    [
      '# Managed by Auriga cloud DSH embedded plugin PostgreSQL',
      `listen_addresses = '${host}'`,
      `port = ${port}`,
      'max_connections = 40',
      'shared_buffers = 32MB',
      'work_mem = 4MB',
      'maintenance_work_mem = 16MB',
      'effective_cache_size = 64MB',
      'max_wal_size = 128MB',
      'min_wal_size = 32MB',
      'max_worker_processes = 4',
      'max_parallel_workers = 2',
      'max_parallel_workers_per_gather = 1',
      'logging_collector = off',
      'log_min_messages = warning',
      "unix_socket_directories = '/tmp'",
    ].join('\n') + '\n'
  );
}

export function cloudPgSimpleQuery({
  host = DEFAULT_CLOUD_PG_HOST,
  port,
  user = DEFAULT_CLOUD_PG_USER,
  password = '',
  database = DEFAULT_CLOUD_PG_USER,
  sql,
  timeoutMs = 10_000,
}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port: Number(port) });
    let buf = Buffer.alloc(0);
    let sentQuery = false;
    let settled = false;
    const rows = [];
    let queryError = null;

    const done = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(
      () => done(new Error(`PostgreSQL query timeout after ${timeoutMs}ms`)),
      timeoutMs,
    );

    socket.once('connect', () => {
      const pairs = Buffer.concat([
        Buffer.from(`user\0${user}\0`),
        Buffer.from(`database\0${database}\0`),
        Buffer.from('\0'),
      ]);
      const header = Buffer.alloc(8);
      header.writeInt32BE(8 + pairs.length, 0);
      header.writeInt32BE(196608, 4);
      socket.write(Buffer.concat([header, pairs]));
    });
    socket.once('error', (err) => done(err));
    socket.once('end', () => {
      if (!settled) {
        done(
          queryError ?? new Error('PostgreSQL connection ended unexpectedly'),
        );
      }
    });
    socket.once('close', () => {
      if (!settled) {
        done(
          queryError ?? new Error('PostgreSQL connection closed unexpectedly'),
        );
      }
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 5) {
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (len < 4) {
          done(new Error(`Invalid PostgreSQL frame length: ${len}`));
          return;
        }
        if (buf.length < 1 + len) break;
        const payload = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === 'E') {
          let msg = 'PostgreSQL error';
          let offset = 0;
          while (offset < payload.length && payload[offset] !== 0) {
            const code = String.fromCharCode(payload[offset]);
            const end = payload.indexOf(0, offset + 1);
            if (end < 0) break;
            if (code === 'M')
              msg = payload.subarray(offset + 1, end).toString('utf8');
            offset = end + 1;
          }
          queryError = new Error(msg);
        } else if (type === 'R') {
          if (payload.length < 4) {
            done(new Error('Truncated PostgreSQL authentication frame'));
            return;
          }
          const authCode = payload.readInt32BE(0);
          if (authCode === 0) {
            // AuthenticationOk
          } else if (authCode === 3) {
            const body = Buffer.from(`${password}\0`, 'utf8');
            const header = Buffer.alloc(5);
            header[0] = 0x70;
            header.writeInt32BE(4 + body.length, 1);
            socket.write(Buffer.concat([header, body]));
          } else {
            done(new Error(`Unsupported PostgreSQL auth method: ${authCode}`));
            return;
          }
        } else if (type === 'D') {
          if (payload.length < 2) {
            done(new Error('Truncated PostgreSQL DataRow header'));
            return;
          }
          const cols = payload.readInt16BE(0);
          const row = [];
          let offset = 2;
          for (let i = 0; i < cols; i += 1) {
            if (offset + 4 > payload.length) {
              done(new Error('Truncated PostgreSQL DataRow column length'));
              return;
            }
            const colLen = payload.readInt32BE(offset);
            offset += 4;
            if (colLen < 0) row.push(null);
            else {
              if (offset + colLen > payload.length) {
                done(new Error('Truncated PostgreSQL DataRow column value'));
                return;
              }
              row.push(
                payload.subarray(offset, offset + colLen).toString('utf8'),
              );
              offset += colLen;
            }
          }
          rows.push(row);
        } else if (type === 'Z') {
          if (!sentQuery) {
            if (queryError) {
              done(queryError);
              return;
            }
            sentQuery = true;
            const body = Buffer.from(`${sql}\0`, 'utf8');
            const header = Buffer.alloc(5);
            header[0] = 0x51;
            header.writeInt32BE(4 + body.length, 1);
            socket.write(Buffer.concat([header, body]));
          } else {
            socket.end(Buffer.from([0x58, 0, 0, 0, 4]));
            if (queryError) done(queryError);
            else done(null, rows);
            return;
          }
        }
      }
    });
  });
}

async function runCloudPsql(
  psqlPath,
  { host, port, user, password = '', database, sql, env, exec = execFileAsync },
) {
  if (psqlPath && (exec !== execFileAsync || password)) {
    const { stdout } = await exec(
      psqlPath,
      [
        '-h',
        host,
        '-p',
        String(port),
        '-U',
        user,
        '-d',
        database,
        '-X',
        '-q',
        '-t',
        '-A',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        sql,
      ],
      {
        env: {
          ...env,
          ...(password ? { PGPASSWORD: password } : {}),
        },
        timeout: 15_000,
      },
    );
    return String(stdout ?? '').trim();
  }
  const rows = await cloudPgSimpleQuery({
    host,
    port,
    user,
    password,
    database,
    sql,
  });
  return rows
    .map((r) => r.join('|'))
    .join('\n')
    .trim();
}

export async function ensureCloudUserDatabase(
  psqlPath,
  info,
  memberId,
  { env = process.env, exec = execFileAsync } = {},
) {
  const dbName = cloudUserDatabaseName(memberId);
  const exists = await runCloudPsql(psqlPath, {
    host: info.host,
    port: info.port,
    user: info.user,
    password: info.password,
    database: DEFAULT_CLOUD_PG_USER,
    sql: `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
    env,
    exec,
  });
  let created = false;
  if (exists !== '1') {
    await runCloudPsql(psqlPath, {
      host: info.host,
      port: info.port,
      user: info.user,
      password: info.password,
      database: DEFAULT_CLOUD_PG_USER,
      sql: `CREATE DATABASE "${dbName}" ENCODING 'UTF8';`,
      env,
      exec,
    });
    created = true;
  }
  if (info.hasPgvector) {
    try {
      await runCloudPsql(psqlPath, {
        host: info.host,
        port: info.port,
        user: info.user,
        password: info.password,
        database: dbName,
        sql: 'CREATE EXTENSION IF NOT EXISTS vector;',
        env,
        exec,
      });
    } catch {
      // Non-fatal if extension binary is unavailable.
    }
  }
  return { database: dbName, created };
}

/**
 * Start the shared in-container lightweight PG 17 instance (or bind to an
 * external plugin-postgres sidecar if AURIGA_CLOUD_PG_HOST is set).
 * Returns null when neither is present so existing images keep working cleanly.
 */
export async function startCloudPostgres({
  env = process.env,
  dataDir = env?.AURIGA_PG_DATA || '/home/dsh/pgdata',
  stateFile = env?.AURIGA_PG_STATE || '/home/dsh/pg.json',
  runtime = resolveCloudPostgresBinaries(env),
  exec = execFileAsync,
  logger = console,
} = {}) {
  // Option A: External dedicated plugin-postgres sidecar container.
  if (env?.AURIGA_CLOUD_PG_HOST) {
    const info = {
      schemaVersion: 1,
      mode: 'external',
      host: env.AURIGA_CLOUD_PG_HOST,
      port: Number.parseInt(env.AURIGA_CLOUD_PG_PORT || '5432', 10) || 5432,
      user: env.AURIGA_CLOUD_PG_USER || DEFAULT_CLOUD_PG_USER,
      password: env.AURIGA_CLOUD_PG_PASSWORD || '',
      binDir: runtime?.binDir || '',
      hasPgvector: Boolean(
        runtime?.hasPgvector || env.AURIGA_CLOUD_PG_VECTOR === '1',
      ),
    };
    const psqlPath =
      runtime?.psql || (existsSync('/usr/bin/psql') ? '/usr/bin/psql' : null);
    return {
      owned: false,
      info,
      envFor: (memberId) => cloudPostgresEnvForUser(info, memberId),
      ensureUserDatabase: (memberId) =>
        ensureCloudUserDatabase(psqlPath, info, memberId, { env, exec }),
      async stop() {
        return false;
      },
    };
  }

  // Option B: Bundled lightweight PG 17 inside the cloud DSH container.
  if (!runtime) return null;

  const execEnv = runtimeExecEnv(runtime, env);
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    await exec(
      runtime.initdb,
      [
        '-D',
        dataDir,
        '-U',
        DEFAULT_CLOUD_PG_USER,
        '--encoding=UTF8',
        '--locale=C',
        '--auth=trust',
      ],
      { env: execEnv, timeout: 60_000 },
    );
  }

  clearStaleCloudPid(dataDir);
  const envPort = Number.parseInt(env?.AURIGA_PG_PORT ?? '', 10);
  const preferred =
    Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_CLOUD_PG_PORT;
  const port = await findCloudPort(preferred, DEFAULT_CLOUD_PG_HOST);

  writeFileSync(
    path.join(dataDir, 'postgresql.auto.conf'),
    buildCloudPostgresConfig({ host: DEFAULT_CLOUD_PG_HOST, port }),
    { mode: 0o600 },
  );

  const logFile = path.join(dataDir, 'auriga-pg.log');
  await exec(
    runtime.pgCtl,
    ['-D', dataDir, '-l', logFile, '-w', '-t', '20', 'start'],
    { env: execEnv, timeout: 30_000 },
  );

  let pid = 0;
  try {
    const first = readFileSync(path.join(dataDir, 'postmaster.pid'), 'utf8')
      .split(/\r?\n/)[0]
      ?.trim();
    pid = Number.parseInt(first ?? '0', 10) || 0;
  } catch {
    pid = 0;
  }

  const info = {
    schemaVersion: 1,
    mode: 'embedded',
    host: DEFAULT_CLOUD_PG_HOST,
    port,
    user: DEFAULT_CLOUD_PG_USER,
    pid,
    binDir: runtime.binDir,
    dataDir,
    hasPgvector: runtime.hasPgvector,
    startedAt: new Date().toISOString(),
  };

  try {
    mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    const temp = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(info, null, 2) + '\n', { mode: 0o600 });
    renameSync(temp, stateFile);
  } catch {
    // Non-fatal if state path is read-only.
  }

  try {
    await ensureCloudUserDatabase(runtime.psql, info, 'maintenance', {
      env: execEnv,
      exec,
    });
  } catch (error) {
    logger?.warn?.(
      `[auriga-cloud-pg] failed to ensure maintenance database: ${error.message}`,
    );
  }

  let stopped = false;
  return {
    owned: true,
    info,
    envFor: (memberId) => cloudPostgresEnvForUser(info, memberId),
    ensureUserDatabase: (memberId) =>
      ensureCloudUserDatabase(runtime.psql, info, memberId, {
        env: execEnv,
        exec,
      }),
    async stop() {
      if (stopped) return false;
      stopped = true;
      try {
        await exec(
          runtime.pgCtl,
          ['-D', dataDir, '-m', 'fast', '-t', '10', 'stop'],
          { env: execEnv, timeout: 15_000 },
        );
        return true;
      } catch {
        return false;
      } finally {
        try {
          if (existsSync(stateFile)) unlinkSync(stateFile);
        } catch {
          // Best-effort cleanup of state file on stop.
        }
      }
    },
  };
}
