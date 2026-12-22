/**
 * Embedded lightweight PostgreSQL 17 runtime manager for Auriga plugins.
 *
 * Unified model across Desktop, Cloud Dedicated, and Cloud Shared:
 *   - 1 lightweight PG instance per host/container (~30-50 MB RAM)
 *   - 1 isolated Database per user ID: `u_<userId>` (never writes to `postgres`)
 *   - Plugins create their own Schemas inside the user's Database
 *   - Superuser (`postgres`) direct access over 127.0.0.1 for simplicity
 */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const POSTGRES_RUNTIME_DIR = 'runtime/postgres';
export const DEFAULT_POSTGRES_HOST = '127.0.0.1';
export const DEFAULT_POSTGRES_PORT = 15435;
export const DEFAULT_POSTGRES_USER = 'postgres';
export const LOCAL_FALLBACK_DB = 'u_local';
export const MAINTENANCE_DB = 'u_maintenance';

const PG_IDENTIFIER_MAX = 63;

function binName(name, platform = process.platform) {
  return platform === 'win32' ? `${name}.exe` : name;
}

/**
 * Map a user/member ID to a safe PostgreSQL database name (`u_<normalized>`).
 * Never returns the default `postgres` maintenance database.
 */
export function userDatabaseName(userId) {
  if (userId === null || userId === undefined) return LOCAL_FALLBACK_DB;
  const raw = String(userId).trim();
  if (!raw) return LOCAL_FALLBACK_DB;
  const lower = raw.toLowerCase();
  if (lower === 'local' || lower === 'u_local') return LOCAL_FALLBACK_DB;
  if (lower === 'maintenance' || lower === 'u_maintenance')
    return MAINTENANCE_DB;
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

/**
 * Map a plugin ID to a safe PostgreSQL schema name inside the user's database.
 */
export function pluginSchemaName(pluginId) {
  const raw = String(pluginId ?? '')
    .trim()
    .toLowerCase();
  if (!raw) throw new Error('pluginId is required');
  const cleaned = raw
    .replace(/^@/, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (
    !cleaned ||
    cleaned.startsWith('pg_') ||
    cleaned === 'public' ||
    cleaned === 'information_schema'
  ) {
    const digest = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return `p_${digest}`;
  }
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `p_${cleaned}`;
  if (prefixed.length <= PG_IDENTIFIER_MAX) return prefixed;
  const suffix = createHash('sha256').update(raw).digest('hex').slice(0, 8);
  return `${prefixed.slice(0, PG_IDENTIFIER_MAX - 9)}_${suffix}`;
}

/**
 * Build a standard PostgreSQL connection URL for a user's database.
 */
export function buildPostgresUrl({
  host = DEFAULT_POSTGRES_HOST,
  port = DEFAULT_POSTGRES_PORT,
  user = DEFAULT_POSTGRES_USER,
  database = LOCAL_FALLBACK_DB,
  password = '',
} = {}) {
  const auth = password
    ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}`
    : encodeURIComponent(user);
  return `postgresql://${auth}@${host}:${port}/${encodeURIComponent(database)}`;
}

/**
 * Build the complete set of Auriga + standard libpq environment variables
 * pointing directly at the given user's database.
 */
export function postgresEnvForUser(info, userId) {
  if (!info || !info.port) return {};
  const host = info.host || DEFAULT_POSTGRES_HOST;
  const port = Number(info.port);
  const user = info.user || DEFAULT_POSTGRES_USER;
  const database = userDatabaseName(userId);
  const env = {
    AURIGA_PG_URL: buildPostgresUrl({
      host,
      port,
      user,
      database,
      password: info.password || '',
    }),
    PGHOST: host,
    PGPORT: String(port),
    PGUSER: user,
    PGDATABASE: database,
  };
  if (info.password) env.PGPASSWORD = info.password;
  if (info.binDir) env.AURIGA_PG_BIN = info.binDir;
  return env;
}

/**
 * Locate the bundled (or overridden) PostgreSQL 17 runtime binaries.
 * Returns null if no bundled PostgreSQL runtime is present.
 */
export function resolvePostgresRuntime(
  installDir,
  { env = process.env, platform = process.platform } = {},
) {
  const candidates = [
    env?.AURIGA_PG_RUNTIME,
    installDir ? path.join(installDir, POSTGRES_RUNTIME_DIR) : null,
  ].filter(Boolean);

  for (const root of candidates) {
    const binDir = path.join(root, 'bin');
    const postgres = path.join(binDir, binName('postgres', platform));
    const initdb = path.join(binDir, binName('initdb', platform));
    const pgCtl = path.join(binDir, binName('pg_ctl', platform));
    const psql = path.join(binDir, binName('psql', platform));
    const pgDump = path.join(binDir, binName('pg_dump', platform));
    const pgRestore = path.join(binDir, binName('pg_restore', platform));
    if (existsSync(postgres) && existsSync(initdb) && existsSync(pgCtl)) {
      const hasPgvector =
        existsSync(path.join(root, 'share', 'extension', 'vector.control')) ||
        existsSync(
          path.join(root, 'share', 'postgresql', 'extension', 'vector.control'),
        );
      return {
        root,
        binDir,
        postgres,
        initdb,
        pgCtl,
        psql: existsSync(psql) ? psql : null,
        pgDump: existsSync(pgDump) ? pgDump : null,
        pgRestore: existsSync(pgRestore) ? pgRestore : null,
        hasPgvector,
      };
    }
  }
  return null;
}

export function postgresStatePath(dataHome) {
  return path.join(dataHome, 'auriga', 'pg.json');
}

export function postgresDataDir(dataHome) {
  return path.join(dataHome, 'auriga', 'pgdata');
}

export function readPostgresState(dataHome) {
  const file = postgresStatePath(dataHome);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0
    )
      return parsed;
  } catch {
    // Ignore malformed state files; caller will re-probe or re-start.
  }
  return null;
}

export function writePostgresState(dataHome, state) {
  const file = postgresStatePath(dataHome);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, file);
}

export function removePostgresState(dataHome) {
  const file = postgresStatePath(dataHome);
  try {
    if (existsSync(file)) unlinkSync(file);
  } catch {
    // Best-effort cleanup.
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Remove a stale postmaster.pid left behind by a power loss or hard crash
 * when the recorded PID is no longer running.
 */
export function clearStalePostmasterPid(
  dataDir,
  { checkAlive = isProcessAlive } = {},
) {
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (!existsSync(pidFile)) return false;
  try {
    const firstLine = readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]?.trim();
    const pid = Number.parseInt(firstLine ?? '', 10);
    if (!Number.isInteger(pid) || pid <= 0 || !checkAlive(pid)) {
      unlinkSync(pidFile);
      return true;
    }
  } catch {
    // If unreadable, let pg_ctl report the concrete error.
  }
  return false;
}

/**
 * Detect whether the current Windows process has Administrator privileges.
 */
export function isWindowsElevated(platform = process.platform) {
  if (platform !== 'win32') return false;
  try {
    execFileSync('fltmc', [], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * When running elevated on Windows (e.g., UAC disabled / EnableLUA=0),
 * PostgreSQL's `initdb.exe` and `pg_ctl.exe` automatically drop privileges via
 * `CreateRestrictedToken` (disabling the Administrators group SID). Ensure the
 * current user's own SID has explicit Full Control on `dataDir` (and read/exec
 * traversal on its parent) so the restricted child process can initialize and
 * write `pgdata` without hitting Access Denied.
 */
export function ensureWindowsElevatedDataDirAccess(
  dataDir,
  { platform = process.platform, execSync = execFileSync } = {},
) {
  if (platform !== 'win32') return false;
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const out = String(
      execSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5_000,
      }) ?? '',
    ).trim();
    const sidMatch = out.match(/S-1-[0-9-]+/);
    if (!sidMatch) return false;
    const sid = sidMatch[0];
    execSync('icacls', [dataDir, '/grant', `*${sid}:(OI)(CI)F`, '/T', '/Q'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 15_000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Try to bind `preferredPort` on `host`; if already taken, fall back to an
 * OS-assigned ephemeral free port.
 */
export async function findAvailablePort(
  preferredPort = DEFAULT_POSTGRES_PORT,
  host = DEFAULT_POSTGRES_HOST,
) {
  const probe = (port) =>
    new Promise((resolve, reject) => {
      const server = createServer();
      server.unref();
      server.once('error', reject);
      server.listen(port, host, () => {
        const address = server.address();
        const bound = typeof address === 'object' && address ? address.port : 0;
        server.close(() => resolve(bound));
      });
    });

  if (Number.isInteger(preferredPort) && preferredPort > 0) {
    try {
      return await probe(preferredPort);
    } catch {
      // Preferred port in use; fall back to an ephemeral port.
    }
  }
  return probe(0);
}

/**
 * Lightweight postgresql.conf tuned for ~30-50 MB resident memory.
 */
export function buildLightweightPostgresConfig({
  host = DEFAULT_POSTGRES_HOST,
  port = DEFAULT_POSTGRES_PORT,
  socketDir = '',
} = {}) {
  const lines = [
    '# Managed by Auriga embedded plugin PostgreSQL runtime',
    `listen_addresses = '${host}'`,
    `port = ${port}`,
    'max_connections = 30',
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
  ];
  if (socketDir) {
    lines.push(`unix_socket_directories = '${socketDir.replace(/'/g, "''")}'`);
  } else {
    lines.push("unix_socket_directories = ''");
  }
  return lines.join('\n') + '\n';
}

export function runtimeExecEnv(runtime, baseEnv = process.env) {
  const pathKey =
    Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const libDir = path.join(runtime.root, 'lib');
  const next = {
    ...baseEnv,
    LC_ALL: 'C',
    [pathKey]: [runtime.binDir, baseEnv[pathKey]]
      .filter(Boolean)
      .join(path.delimiter),
  };
  if (process.platform === 'linux' && existsSync(libDir)) {
    next.LD_LIBRARY_PATH = [libDir, baseEnv.LD_LIBRARY_PATH]
      .filter(Boolean)
      .join(':');
  }
  return next;
}

/**
 * Initialize `dataDir` idempotently with UTF-8 / C locale and local trust auth.
 */
export async function ensurePostgresInitialized(
  runtime,
  dataDir,
  { env = process.env, exec = execFileAsync } = {},
) {
  const versionFile = path.join(dataDir, 'PG_VERSION');
  if (existsSync(versionFile)) return false;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  await exec(
    runtime.initdb,
    [
      '-D',
      dataDir,
      '-U',
      DEFAULT_POSTGRES_USER,
      '--encoding=UTF8',
      '--locale=C',
      '--auth=trust',
    ],
    {
      env: runtimeExecEnv(runtime, env),
      windowsHide: true,
      timeout: 60_000,
    },
  );
  return true;
}

/**
 * Minimal zero-dependency PostgreSQL Wire Protocol v3 Simple Query client
 * over local loopback (trust auth). Avoids requiring external `psql` binaries
 * in ultra-lightweight (~22-29 MB) trimmed PostgreSQL runtimes.
 */
export function pgSimpleQuery({
  host = DEFAULT_POSTGRES_HOST,
  port,
  user = DEFAULT_POSTGRES_USER,
  password = '',
  database = DEFAULT_POSTGRES_USER,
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

    const sendStartup = () => {
      const pairs = Buffer.concat([
        Buffer.from(`user\0${user}\0`),
        Buffer.from(`database\0${database}\0`),
        Buffer.from('\0'),
      ]);
      const header = Buffer.alloc(8);
      header.writeInt32BE(8 + pairs.length, 0);
      header.writeInt32BE(196608, 4); // Protocol 3.0
      socket.write(Buffer.concat([header, pairs]));
    };

    const sendPassword = () => {
      const body = Buffer.from(`${password}\0`, 'utf8');
      const header = Buffer.alloc(5);
      header[0] = 0x70; // 'p'
      header.writeInt32BE(4 + body.length, 1);
      socket.write(Buffer.concat([header, body]));
    };

    const sendQuery = () => {
      const body = Buffer.from(`${sql}\0`, 'utf8');
      const header = Buffer.alloc(5);
      header[0] = 0x51; // 'Q'
      header.writeInt32BE(4 + body.length, 1);
      socket.write(Buffer.concat([header, body]));
    };

    socket.once('connect', sendStartup);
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
            if (code === 'M') {
              msg = payload.subarray(offset + 1, end).toString('utf8');
            }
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
            sendPassword();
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
            if (colLen < 0) {
              row.push(null);
            } else {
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
            sendQuery();
          } else {
            const term = Buffer.from([0x58, 0, 0, 0, 4]); // 'X'
            socket.end(term);
            if (queryError) done(queryError);
            else done(null, rows);
            return;
          }
        }
      }
    });
  });
}

async function runPsql(
  runtime,
  {
    host,
    port,
    user,
    password = '',
    database,
    sql,
    env = process.env,
    exec = execFileAsync,
  },
) {
  if (runtime?.psql && (exec !== execFileAsync || password)) {
    const { stdout } = await exec(
      runtime.psql,
      [
        '-h',
        host || DEFAULT_POSTGRES_HOST,
        '-p',
        String(port),
        '-U',
        user || DEFAULT_POSTGRES_USER,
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
          ...runtimeExecEnv(runtime, env),
          ...(password ? { PGPASSWORD: password } : {}),
        },
        windowsHide: true,
        timeout: 15_000,
      },
    );
    return String(stdout ?? '').trim();
  }
  const rows = await pgSimpleQuery({
    host: host || DEFAULT_POSTGRES_HOST,
    port,
    user: user || DEFAULT_POSTGRES_USER,
    password,
    database,
    sql,
  });
  return rows
    .map((r) => r.join('|'))
    .join('\n')
    .trim();
}

/**
 * Ensure the user's isolated database (`u_<userId>`) exists and enable
 * `pgvector` when bundled.
 */
export async function ensureUserDatabase(
  runtime,
  info,
  userId,
  { env = process.env, exec = execFileAsync } = {},
) {
  const dbName = userDatabaseName(userId);
  const existing = await runPsql(runtime, {
    host: info.host,
    port: info.port,
    user: info.user,
    database: DEFAULT_POSTGRES_USER,
    sql: `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
    env,
    exec,
  });
  let created = false;
  if (existing !== '1') {
    await runPsql(runtime, {
      host: info.host,
      port: info.port,
      user: info.user,
      database: DEFAULT_POSTGRES_USER,
      sql: `CREATE DATABASE "${dbName}" ENCODING 'UTF8';`,
      env,
      exec,
    });
    created = true;
  }
  if (runtime.hasPgvector) {
    try {
      await runPsql(runtime, {
        host: info.host,
        port: info.port,
        user: info.user,
        database: dbName,
        sql: 'CREATE EXTENSION IF NOT EXISTS vector;',
        env,
        exec,
      });
    } catch {
      // Non-fatal if extension binary is unavailable on this platform.
    }
  }
  return { database: dbName, created };
}

/**
 * Ensure a plugin-level schema exists inside the user's database.
 */
export async function ensurePluginSchema(
  runtime,
  info,
  userId,
  pluginId,
  { env = process.env, exec = execFileAsync } = {},
) {
  const dbName = userDatabaseName(userId);
  const schema = pluginSchemaName(pluginId);
  await runPsql(runtime, {
    host: info.host,
    port: info.port,
    user: info.user,
    database: dbName,
    sql: `CREATE SCHEMA IF NOT EXISTS "${schema}";`,
    env,
    exec,
  });
  return { database: dbName, schema };
}

/**
 * List user-created (plugin) schemas in the user's database.
 */
export async function listPluginSchemas(
  runtime,
  info,
  userId,
  { env = process.env, exec = execFileAsync } = {},
) {
  const dbName = userDatabaseName(userId);
  const out = await runPsql(runtime, {
    host: info.host,
    port: info.port,
    user: info.user,
    database: dbName,
    sql: "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' ORDER BY nspname;",
    env,
    exec,
  });
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
}

/**
 * Gracefully stop the managed PostgreSQL instance.
 */
export async function stopPostgresRuntime(
  runtime,
  dataDir,
  { dataHome, env = process.env, exec = execFileAsync, timeoutSec = 10 } = {},
) {
  if (!runtime || !existsSync(path.join(dataDir, 'postmaster.pid'))) {
    if (dataHome) removePostgresState(dataHome);
    return false;
  }
  try {
    await exec(
      runtime.pgCtl,
      ['-D', dataDir, '-m', 'fast', '-t', String(timeoutSec), 'stop'],
      {
        env: runtimeExecEnv(runtime, env),
        windowsHide: true,
        timeout: (timeoutSec + 5) * 1000,
      },
    );
    return true;
  } catch {
    return false;
  } finally {
    if (dataHome) removePostgresState(dataHome);
  }
}

/**
 * Best-effort synchronous stop used before rollback/uninstall so an orphan
 * `postgres.exe` does not hold file locks inside `versions/<id>/runtime/postgres`.
 */
export function stopPostgresRuntimeSync(
  installDir,
  dataHome,
  { env = process.env, timeoutSec = 10 } = {},
) {
  if (!dataHome) return false;
  const dataDir = postgresDataDir(dataHome);
  const runtime = resolvePostgresRuntime(installDir, { env });
  if (!runtime || !existsSync(path.join(dataDir, 'postmaster.pid'))) {
    removePostgresState(dataHome);
    return false;
  }
  try {
    const res = spawnSync(
      runtime.pgCtl,
      ['-D', dataDir, '-m', 'fast', '-t', String(timeoutSec), 'stop'],
      {
        env: runtimeExecEnv(runtime, env),
        stdio: 'ignore',
        windowsHide: true,
        timeout: (timeoutSec + 5) * 1000,
      },
    );
    return res.status === 0;
  } catch {
    return false;
  } finally {
    removePostgresState(dataHome);
  }
}

/**
 * Start (or reuse an already healthy) embedded lightweight PostgreSQL instance.
 * On elevated Windows sessions (including UAC disabled / EnableLUA=0), grants
 * explicit current-user SID permissions on `dataDir` and relies on PostgreSQL's
 * built-in `CreateRestrictedToken` privilege dropping inside `initdb`/`pg_ctl`.
 */
export async function startPostgresRuntime({
  installDir,
  dataHome,
  dataDir = dataHome ? postgresDataDir(dataHome) : undefined,
  preferredPort,
  host = DEFAULT_POSTGRES_HOST,
  initialUserId = LOCAL_FALLBACK_DB,
  env = process.env,
  runtime = resolvePostgresRuntime(installDir, { env }),
  exec = execFileAsync,
  checkElevated = isWindowsElevated,
  prepareElevatedDir = ensureWindowsElevatedDataDirAccess,
  logger = console,
} = {}) {
  if (!runtime) return null;
  if (!dataDir) throw new Error('dataDir or dataHome is required');
  if (checkElevated()) {
    prepareElevatedDir(dataDir);
  }

  // Reuse an already running instance in the same dataHome if healthy.
  const existingState = dataHome ? readPostgresState(dataHome) : null;
  if (existingState && isProcessAlive(existingState.pid)) {
    try {
      await ensureUserDatabase(runtime, existingState, initialUserId, {
        env,
        exec,
      });
      return createHandle(
        runtime,
        existingState,
        dataDir,
        dataHome,
        env,
        exec,
        false,
      );
    } catch {
      // Stale state; proceed to clean start.
    }
  }

  await ensurePostgresInitialized(runtime, dataDir, { env, exec });
  clearStalePostmasterPid(dataDir);

  const envPort = Number.parseInt(env?.AURIGA_PG_PORT ?? '', 10);
  const requestedPort =
    Number.isInteger(preferredPort) && preferredPort > 0
      ? preferredPort
      : Number.isInteger(envPort) && envPort > 0
        ? envPort
        : DEFAULT_POSTGRES_PORT;
  const port = await findAvailablePort(requestedPort, host);

  const confPath = path.join(dataDir, 'postgresql.auto.conf');
  writeFileSync(confPath, buildLightweightPostgresConfig({ host, port }), {
    mode: 0o600,
  });

  const logFile = path.join(dataDir, 'auriga-pg.log');
  const startArgs = ['-D', dataDir, '-l', logFile, '-w', '-t', '20', 'start'];
  if (exec !== execFileAsync) {
    await exec(runtime.pgCtl, startArgs, {
      env: runtimeExecEnv(runtime, env),
      windowsHide: true,
      timeout: 30_000,
    });
  } else {
    // Use stdio: 'ignore' so postgres.exe never inherits stdout/stderr pipes
    // from pg_ctl (which would otherwise hang execFile until timeout on Windows).
    await new Promise((resolve, reject) => {
      const child = spawn(runtime.pgCtl, startArgs, {
        env: runtimeExecEnv(runtime, env),
        stdio: 'ignore',
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('pg_ctl start timed out after 30s'));
      }, 30_000);
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else
          reject(
            new Error(
              `pg_ctl start failed (code=${code ?? 'null'}, signal=${signal ?? 'none'})`,
            ),
          );
      });
    });
  }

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
    host,
    port,
    user: DEFAULT_POSTGRES_USER,
    pid,
    binDir: runtime.binDir,
    dataDir,
    hasPgvector: runtime.hasPgvector,
    startedAt: new Date().toISOString(),
  };

  if (dataHome) writePostgresState(dataHome, info);

  try {
    await ensureUserDatabase(runtime, info, initialUserId, { env, exec });
  } catch (error) {
    logger?.warn?.(
      `[auriga-pg] 初始化用户库失败 (${userDatabaseName(initialUserId)}): ${error.message}`,
    );
  }

  return createHandle(runtime, info, dataDir, dataHome, env, exec, true);
}

function createHandle(runtime, info, dataDir, dataHome, env, exec, owned) {
  let stopped = false;
  return {
    owned,
    runtime,
    info,
    envFor(userId) {
      return postgresEnvForUser(info, userId);
    },
    ensureUserDatabase(userId) {
      return ensureUserDatabase(runtime, info, userId, { env, exec });
    },
    ensurePluginSchema(userId, pluginId) {
      return ensurePluginSchema(runtime, info, userId, pluginId, { env, exec });
    },
    listPluginSchemas(userId) {
      return listPluginSchemas(runtime, info, userId, { env, exec });
    },
    async stop() {
      if (stopped || !owned) return false;
      stopped = true;
      return stopPostgresRuntime(runtime, dataDir, { dataHome, env, exec });
    },
  };
}

/**
 * Inspect whether a directory has a valid trimmed PostgreSQL runtime layout.
 */
export function verifyPostgresRuntimeDir(root, platform = process.platform) {
  const required = [
    path.join('bin', binName('postgres', platform)),
    path.join('bin', binName('initdb', platform)),
    path.join('bin', binName('pg_ctl', platform)),
  ];
  for (const rel of required) {
    const full = path.join(root, rel);
    if (!existsSync(full) || !statSync(full).isFile()) {
      throw new Error(`PostgreSQL runtime missing ${rel}`);
    }
  }
  return true;
}
