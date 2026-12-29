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
import {
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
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
import { performance } from 'node:perf_hooks';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const POSTGRES_RUNTIME_DIR = 'runtime/postgres';
export const DEFAULT_POSTGRES_HOST = '127.0.0.1';
export const DEFAULT_POSTGRES_PORT = 65432;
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
 * Return a redacted PostgreSQL URL safe for status output, logs, and AI context.
 */
export function buildRedactedPostgresUrl(info, userId) {
  if (!info || !info.port) return null;
  const host = info.host || DEFAULT_POSTGRES_HOST;
  const port = Number(info.port);
  const user = info.user || DEFAULT_POSTGRES_USER;
  const database = userDatabaseName(userId);
  const auth = info.password
    ? `${encodeURIComponent(user)}:***`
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

export function postgresPasswordPath(dataHome) {
  return path.join(dataHome, 'auriga', 'pg.secret');
}

export function postgresDataDir(dataHome) {
  return path.join(dataHome, 'auriga', 'pgdata');
}

function writePrivateFileAtomic(
  targetPath,
  content,
  { secureFile = restrictWindowsFileToCurrentUser } = {},
) {
  mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const temp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  // Create empty temp file and tighten Windows ACL before writing secrets to avoid TOCTOU exposure.
  writeFileSync(temp, '', { mode: 0o600, flag: 'wx' });
  try {
    const secured = secureFile?.(temp);
    writeFileSync(temp, content, { mode: 0o600 });
    renameSync(temp, targetPath);
    return secured;
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      /* Preserve the original failure. */
    }
    throw error;
  }
}

/**
 * Read or generate a high-entropy password persisted with owner-only permissions
 * so local untrusted processes cannot connect to the embedded PG without credentials.
 */
export function ensurePostgresPassword(
  dataHome,
  dataDir,
  { secureFile = restrictWindowsFileToCurrentUser } = {},
) {
  const secretFile = dataHome
    ? postgresPasswordPath(dataHome)
    : path.join(path.dirname(dataDir), 'pg.secret');
  if (existsSync(secretFile)) {
    try {
      const existing = readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 16) {
        secureFile?.(secretFile);
        return existing;
      }
    } catch {
      // Fall through to regenerate.
    }
  }
  const password = randomBytes(32).toString('hex');
  writePrivateFileAtomic(secretFile, password + '\n', { secureFile });
  return password;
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

export function writePostgresState(
  dataHome,
  state,
  { secureFile = restrictWindowsFileToCurrentUser } = {},
) {
  const file = postgresStatePath(dataHome);
  writePrivateFileAtomic(file, JSON.stringify(state, null, 2) + '\n', {
    secureFile,
  });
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
    execFileSync('fltmc', [], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

let cachedWindowsUserSid = undefined;

function resolveWindowsUserSid(execSync = execFileSync) {
  if (execSync === execFileSync && cachedWindowsUserSid !== undefined) {
    return cachedWindowsUserSid;
  }
  try {
    const out = String(
      execSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5_000,
      }) ?? '',
    ).trim();
    const sidMatch = out.match(/S-1-[0-9-]+/);
    const sid = sidMatch ? sidMatch[0] : null;
    if (execSync === execFileSync) cachedWindowsUserSid = sid;
    return sid;
  } catch {
    if (execSync === execFileSync) cachedWindowsUserSid = null;
    return null;
  }
}

/**
 * On Windows, POSIX 0600 file modes do not restrict NTFS ACLs. Tighten secret
 * files (`pg.secret`, `pg.json`, temporary `pwfile`) to only the current user
 * SID + SYSTEM so other local accounts cannot read credentials and restricted
 * `initdb.exe` processes under elevated sessions retain explicit read access.
 */
export function restrictWindowsFileToCurrentUser(
  filePath,
  { platform = process.platform, execSync = execFileSync } = {},
) {
  if (platform !== 'win32' || !existsSync(filePath)) return false;
  const sid = resolveWindowsUserSid(execSync);
  if (!sid) return false;
  try {
    execSync(
      'icacls',
      [
        filePath,
        '/inheritance:r',
        '/grant:r',
        `*${sid}:F`,
        '*S-1-5-18:F',
        '/Q',
      ],
      {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 10_000,
      },
    );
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
    const sid = resolveWindowsUserSid(execSync);
    if (!sid) return false;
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

export const DEFAULT_LOG_ROTATE_BYTES = 5 * 1024 * 1024;

/**
 * Rotate `auriga-pg.log` before startup when it exceeds `maxBytes`, keeping at
 * most one `.1` backup so long-running hosts do not accumulate unbounded logs.
 */
export function rotatePostgresLogIfNeeded(
  logFile,
  maxBytes = DEFAULT_LOG_ROTATE_BYTES,
) {
  try {
    if (!existsSync(logFile)) return false;
    if (statSync(logFile).size <= maxBytes) return false;
    const backup = `${logFile}.1`;
    if (existsSync(backup)) unlinkSync(backup);
    renameSync(logFile, backup);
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
  maxConnections = 30,
  socketDir = '',
} = {}) {
  const safeMaxConn =
    Number.isInteger(maxConnections) &&
    maxConnections >= 10 &&
    maxConnections <= 500
      ? maxConnections
      : 30;
  const lines = [
    '# Managed by Auriga embedded plugin PostgreSQL runtime',
    `listen_addresses = '${host}'`,
    `port = ${port}`,
    `max_connections = ${safeMaxConn}`,
    'shared_buffers = 32MB',
    'work_mem = 4MB',
    'maintenance_work_mem = 16MB',
    'effective_cache_size = 64MB',
    'max_wal_size = 128MB',
    'min_wal_size = 32MB',
    'max_worker_processes = 4',
    'max_parallel_workers = 2',
    'max_parallel_workers_per_gather = 1',
    "password_encryption = 'scram-sha-256'",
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
 * Initialize `dataDir` idempotently with UTF-8 / C locale and SCRAM-SHA-256 auth.
 */
export async function ensurePostgresInitialized(
  runtime,
  dataDir,
  {
    env = process.env,
    exec = execFileAsync,
    password = '',
    secureFile = restrictWindowsFileToCurrentUser,
  } = {},
) {
  const versionFile = path.join(dataDir, 'PG_VERSION');
  if (existsSync(versionFile)) return false;
  mkdirSync(path.dirname(dataDir), { recursive: true, mode: 0o700 });
  const args = [
    '-D',
    dataDir,
    '-U',
    DEFAULT_POSTGRES_USER,
    '--encoding=UTF8',
    '--locale=C',
  ];
  let pwFile = null;
  if (password) {
    pwFile = path.join(
      path.dirname(dataDir),
      `.auriga-pg-initpw-${process.pid}-${Date.now()}`,
    );
    writeFileSync(pwFile, '', { mode: 0o600 });
    secureFile?.(pwFile);
    writeFileSync(pwFile, `${password}\n`, { mode: 0o600 });
    args.push('--auth=scram-sha-256', `--pwfile=${pwFile}`);
  } else {
    args.push('--auth=trust');
  }
  try {
    await exec(runtime.initdb, args, {
      env: runtimeExecEnv(runtime, env),
      windowsHide: true,
      timeout: 60_000,
    });
  } finally {
    if (pwFile) {
      try {
        if (existsSync(pwFile)) unlinkSync(pwFile);
      } catch {
        // Best-effort cleanup of temporary password file.
      }
    }
  }
  return true;
}

function splitHbaComment(line) {
  const idx = line.indexOf('#');
  if (idx < 0) return { code: line, comment: '' };
  return { code: line.slice(0, idx), comment: line.slice(idx) };
}

/**
 * Detect whether an existing pgdata directory still uses legacy `trust` auth in pg_hba.conf,
 * including rules that carry trailing inline `#` comments.
 */
function usesTrust(content) {
  return content.split(/\r?\n/).some((line) => {
    const { code } = splitHbaComment(line);
    return /\btrust$/.test(code.trim());
  });
}

function readAuthRules(dataDir, optional = false) {
  try {
    return readFileSync(path.join(dataDir, 'pg_hba.conf'), 'utf8');
  } catch (error) {
    if (optional && error.code === 'ENOENT') return '';
    throw migrationDiagnostic(error, 'read-hba');
  }
}

export function hasLegacyTrustAuth(dataDir) {
  return usesTrust(readAuthRules(dataDir, true));
}

// Keep the migration diagnostic useful without echoing SQL, local paths,
// server text or the generated password. Only known codes are loggable.
function migrationDiagnostic(error, stage) {
  const code = [
    'ECONNRESET',
    'ECONNREFUSED',
    'EPIPE',
    'ETIMEDOUT',
    'EACCES',
    'EPERM',
    'ENOENT',
    'EBUSY',
    'ENOSPC',
  ].includes(error?.code)
    ? error.code
    : ['28P01', '28000', '42501', '57P03'].includes(error?.pgCode)
      ? error.pgCode
      : 'failed';
  return Object.assign(new Error(`stage=${stage} code=${code}`), {
    migrationStage: stage,
    migrationCode: code,
  });
}

async function stopAfterMigrationFailure(
  runtime,
  dataDir,
  options,
  prefix,
  error,
) {
  const stopped = await stopPostgresRuntime(runtime, dataDir, options);
  const result = stopped ? '已停止实例' : '未能确认实例停止';
  const diagnostic = error?.migrationStage
    ? error
    : migrationDiagnostic(error, 'write-state');
  return Object.assign(
    new Error(`${prefix}，${result}（${diagnostic.message}）`),
    {
      migrationStage: diagnostic.migrationStage,
      migrationCode: diagnostic.migrationCode,
    },
  );
}

/**
 * Migrate a legacy `--auth=trust` pgdata directory in place to `scram-sha-256`
 * without losing user data: set the superuser password, rewrite pg_hba.conf,
 * reload PostgreSQL configuration, and verify password-authenticated login.
 */
export async function hardenLegacyTrustAuth(
  runtime,
  info,
  dataDir,
  password,
  {
    env = process.env,
    exec = execFileAsync,
    reloadRetries = 20,
    reloadIntervalMs = 100,
    platform = process.platform,
    logger,
  } = {},
) {
  if (!password) return false;
  // A running embedded instance must have readable rules. Distinguish a
  // verified non-legacy configuration from an unavailable one.
  const original = readAuthRules(dataDir);
  if (!usesTrust(original)) return false;
  let stage = 'set-password';
  const started = performance.now();
  let verified = false;
  try {
    const escaped = password.replace(/'/g, "''");
    await runPsql(runtime, {
      host: info.host,
      port: info.port,
      user: info.user,
      password: '',
      database: DEFAULT_POSTGRES_USER,
      sql: `ALTER USER "${DEFAULT_POSTGRES_USER}" WITH PASSWORD '${escaped}';`,
      env,
      exec,
    });
    stage = 'read-hba';
    if (readAuthRules(dataDir) !== original)
      throw new Error('authentication configuration changed during migration');
    stage = 'write-hba';
    const hbaPath = path.join(dataDir, 'pg_hba.conf');
    const hardened = original
      .split(/\r?\n/)
      .map((line) => {
        const { code, comment } = splitHbaComment(line);
        if (!code.trim()) return line;
        return code.replace(/\btrust(\s*)$/, 'scram-sha-256$1') + comment;
      })
      .join('\n');
    const temp = `${hbaPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, hardened, { mode: 0o600 });
    renameSync(temp, hbaPath);
    // PostgreSQL on Windows applies pg_hba.conf to the very next connection.
    // An extra unauthenticated reload connection would now fail before the
    // first SCRAM check. Unix needs the reload under the previous policy.
    // https://www.postgresql.org/docs/17/auth-pg-hba-conf.html
    if (platform !== 'win32') {
      stage = 'reload';
      await runPsql(runtime, {
        host: info.host,
        port: info.port,
        user: info.user,
        password: '',
        database: DEFAULT_POSTGRES_USER,
        sql: 'SELECT pg_reload_conf();',
        env,
        exec,
      });
    }
    stage = 'verify-scram';
    // `pg_reload_conf()` signals postmaster asynchronously; poll until the reloaded
    // server actually enforces SCRAM-SHA-256 and accepts the new password.
    const maxAttempts = Math.max(1, reloadRetries);
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        await runPsql(runtime, {
          host: info.host,
          port: info.port,
          user: info.user,
          password,
          requireScram: true,
          database: DEFAULT_POSTGRES_USER,
          sql: 'SELECT 1;',
          env,
          exec,
        });
        verified = true;
        return true;
      } catch (error) {
        lastError = error;
        if (attempt + 1 < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, reloadIntervalMs));
        }
      }
    }
    throw (
      lastError ?? new Error('SCRAM-SHA-256 verification failed after reload')
    );
  } catch (error) {
    throw migrationDiagnostic(error, stage);
  } finally {
    try {
      // stdout carries launcher events and CLI JSON.
      const line = `[auriga-pg] auth-migration stage=${stage} verified=${verified} elapsed_ms=${Math.round(performance.now() - started)}`;
      if (logger === console) console.error(line);
      else logger?.info?.(line);
    } catch {
      // Observability must not change startup or cleanup.
    }
  }
}

function xorBuffers(a, b) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = a[i] ^ b[i];
  }
  return out;
}

function parseScramAttributes(text) {
  const attrs = Object.create(null);
  for (const part of text.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      attrs[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return attrs;
}

/**
 * Minimal zero-dependency PostgreSQL Wire Protocol v3 Simple Query client
 * over local loopback. Supports trust, cleartext, and SCRAM-SHA-256 auth,
 * returning `{ columns, rows }` without requiring external `psql` binaries.
 */
export const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_SCRAM_ITERATIONS = 1_000_000;

export function pgQueryWithMeta({
  host = DEFAULT_POSTGRES_HOST,
  port,
  user = DEFAULT_POSTGRES_USER,
  password = '',
  database = DEFAULT_POSTGRES_USER,
  sql,
  timeoutMs = 10_000,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  requireScram = false,
}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port: Number(port) });
    let buf = Buffer.alloc(0);
    let bufOffset = 0;
    let totalBytes = 0;
    let sentQuery = false;
    let settled = false;
    let columns = [];
    const rows = [];
    let queryError = null;
    let scramState = null;

    const done = (err, result, { graceful = false } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceful) {
        socket.end(Buffer.from([0x58, 0, 0, 0, 4])); // 'X' Terminate
        socket.unref();
      } else {
        socket.destroy();
      }
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(
      () => done(new Error(`PostgreSQL query timeout after ${timeoutMs}ms`)),
      timeoutMs,
    );

    const writeMessage = (typeByte, body) => {
      const header = Buffer.alloc(5);
      header[0] = typeByte;
      header.writeInt32BE(4 + body.length, 1);
      socket.write(Buffer.concat([header, body]));
    };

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
      writeMessage(0x70, Buffer.from(`${password}\0`, 'utf8'));
    };

    const sendSaslInitial = (payload) => {
      const mechanisms = payload.toString('utf8').split('\0').filter(Boolean);
      if (!mechanisms.includes('SCRAM-SHA-256')) {
        done(
          new Error(
            `Unsupported PostgreSQL SASL mechanisms: ${mechanisms.join(', ')}`,
          ),
        );
        return;
      }
      const clientNonce = randomBytes(18).toString('base64');
      const clientFirstBare = `n=,r=${clientNonce}`;
      const clientFirstMessage = `n,,${clientFirstBare}`;
      scramState = {
        clientNonce,
        clientFirstBare,
        expectedServerSig: null,
        verified: false,
      };

      const mechBuf = Buffer.from('SCRAM-SHA-256\0', 'utf8');
      const msgBuf = Buffer.from(clientFirstMessage, 'utf8');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeInt32BE(msgBuf.length, 0);
      writeMessage(0x70, Buffer.concat([mechBuf, lenBuf, msgBuf]));
    };

    const sendSaslContinue = (payload) => {
      if (!scramState) {
        done(new Error('Unexpected PostgreSQL SASL continue frame'));
        return;
      }
      const serverFirst = payload.toString('utf8');
      const attrs = parseScramAttributes(serverFirst);
      const serverNonce = attrs.r ?? '';
      const saltB64 = attrs.s ?? '';
      const iterRaw = attrs.i ?? '';
      const iterations = /^[1-9]\d*$/.test(iterRaw)
        ? Number.parseInt(iterRaw, 10)
        : 0;
      if (
        !serverNonce.startsWith(scramState.clientNonce) ||
        serverNonce.length <= scramState.clientNonce.length ||
        !saltB64 ||
        !Number.isSafeInteger(iterations) ||
        iterations < 1 ||
        iterations > MAX_SCRAM_ITERATIONS
      ) {
        done(new Error('Invalid PostgreSQL SCRAM-SHA-256 server challenge'));
        return;
      }
      const salt = Buffer.from(saltB64, 'base64');
      const saltedPassword = pbkdf2Sync(
        Buffer.from(password, 'utf8'),
        salt,
        iterations,
        32,
        'sha256',
      );
      const clientKey = createHmac('sha256', saltedPassword)
        .update('Client Key')
        .digest();
      const storedKey = createHash('sha256').update(clientKey).digest();
      const clientFinalWithoutProof = `c=biws,r=${serverNonce}`;
      const authMessage = `${scramState.clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
      const clientSignature = createHmac('sha256', storedKey)
        .update(authMessage)
        .digest();
      const clientProof = xorBuffers(clientKey, clientSignature).toString(
        'base64',
      );
      const serverKey = createHmac('sha256', saltedPassword)
        .update('Server Key')
        .digest();
      scramState.expectedServerSig = createHmac('sha256', serverKey)
        .update(authMessage)
        .digest();

      const clientFinal = `${clientFinalWithoutProof},p=${clientProof}`;
      writeMessage(0x70, Buffer.from(clientFinal, 'utf8'));
    };

    const verifySaslFinal = (payload) => {
      if (!scramState?.expectedServerSig) {
        done(new Error('Unexpected PostgreSQL SASL final frame'));
        return false;
      }
      const attrs = parseScramAttributes(payload.toString('utf8'));
      const serverSig = Buffer.from(attrs.v ?? '', 'base64');
      if (
        serverSig.length !== scramState.expectedServerSig.length ||
        !timingSafeEqual(serverSig, scramState.expectedServerSig)
      ) {
        done(new Error('PostgreSQL SCRAM-SHA-256 server verification failed'));
        return false;
      }
      scramState.verified = true;
      return true;
    };

    const sendQuery = () => {
      writeMessage(0x51, Buffer.from(`${sql}\0`, 'utf8'));
    };

    socket.once('connect', sendStartup);
    // On Windows the server can send ErrorResponse just before a TCP reset.
    // Prefer its original SQLSTATE when it has already been received.
    socket.once('error', (err) => done(queryError ?? err));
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
      totalBytes += chunk.length;
      if (maxResponseBytes > 0 && totalBytes > maxResponseBytes) {
        done(
          new Error(
            `PostgreSQL response exceeded limit of ${maxResponseBytes} bytes`,
          ),
        );
        return;
      }
      if (bufOffset > 0) {
        buf = buf.subarray(bufOffset);
        bufOffset = 0;
      }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (!settled && buf.length - bufOffset >= 5) {
        const type = String.fromCharCode(buf[bufOffset]);
        const len = buf.readInt32BE(bufOffset + 1);
        if (len < 4) {
          done(new Error(`Invalid PostgreSQL frame length: ${len}`));
          return;
        }
        if (buf.length - bufOffset < 1 + len) break;
        const payload = buf.subarray(bufOffset + 5, bufOffset + 1 + len);
        bufOffset += 1 + len;

        if (type === 'E') {
          let msg = 'PostgreSQL error';
          let pgCode = '';
          let offset = 0;
          while (offset < payload.length && payload[offset] !== 0) {
            const code = String.fromCharCode(payload[offset]);
            const end = payload.indexOf(0, offset + 1);
            if (end < 0) break;
            const val = payload.subarray(offset + 1, end).toString('utf8');
            if (code === 'M') msg = val;
            else if (code === 'C') pgCode = val;
            offset = end + 1;
          }
          if (!queryError) {
            queryError = new Error(msg);
            if (pgCode) queryError.pgCode = pgCode;
          }
        } else if (type === 'R') {
          if (payload.length < 4) {
            done(new Error('Truncated PostgreSQL authentication frame'));
            return;
          }
          const authCode = payload.readInt32BE(0);
          if (authCode === 0) {
            if (scramState && !scramState.verified) {
              done(
                new Error(
                  'PostgreSQL server skipped SCRAM-SHA-256 final verification',
                ),
              );
              return;
            }
            if (requireScram && !scramState?.verified) {
              done(
                new Error(
                  'PostgreSQL server did not enforce SCRAM-SHA-256 authentication',
                ),
              );
              return;
            }
          } else if (authCode === 3) {
            if (requireScram) {
              done(
                new Error(
                  'PostgreSQL server requested cleartext auth instead of SCRAM-SHA-256',
                ),
              );
              return;
            }
            sendPassword();
          } else if (authCode === 10) {
            sendSaslInitial(payload.subarray(4));
          } else if (authCode === 11) {
            sendSaslContinue(payload.subarray(4));
          } else if (authCode === 12) {
            if (!verifySaslFinal(payload.subarray(4))) return;
          } else {
            done(new Error(`Unsupported PostgreSQL auth method: ${authCode}`));
            return;
          }
        } else if (type === 'T') {
          if (payload.length < 2) {
            done(new Error('Truncated PostgreSQL RowDescription header'));
            return;
          }
          const cols = payload.readInt16BE(0);
          const names = [];
          let offset = 2;
          for (let i = 0; i < cols; i += 1) {
            const end = payload.indexOf(0, offset);
            if (end < 0 || end + 19 > payload.length) {
              done(new Error('Truncated PostgreSQL RowDescription field'));
              return;
            }
            names.push(payload.subarray(offset, end).toString('utf8'));
            offset = end + 1 + 18;
          }
          columns = names;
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
            if (scramState && !scramState.verified) {
              done(
                new Error(
                  'PostgreSQL server skipped SCRAM-SHA-256 final verification',
                ),
              );
              return;
            }
            if (requireScram && !scramState?.verified) {
              done(
                new Error(
                  'PostgreSQL server did not enforce SCRAM-SHA-256 authentication',
                ),
              );
              return;
            }
            sentQuery = true;
            sendQuery();
          } else {
            if (queryError) done(queryError, null, { graceful: true });
            else done(null, { columns, rows }, { graceful: true });
            return;
          }
        }
      }
    });
  });
}

export async function pgSimpleQuery(options) {
  const { rows } = await pgQueryWithMeta(options);
  return rows;
}

async function runPsql(
  runtime,
  {
    host,
    port,
    user,
    password = '',
    requireScram = false,
    database,
    sql,
    env = process.env,
    exec = execFileAsync,
  },
) {
  if (runtime?.psql && exec !== execFileAsync) {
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
    requireScram,
    database,
    sql,
  });
  return rows
    .map((r) => r.join('|'))
    .join('\n')
    .trim();
}

function isDuplicateDatabaseError(error) {
  if (!error) return false;
  if (error.pgCode === '42P04') return true;
  return /database\s+"[^"]+"\s+already exists|already exists/i.test(
    String(error.message ?? ''),
  );
}

/**
 * Ensure the user's isolated database (`u_<userId>`) exists and enable
 * `pgvector` when bundled. Safe under concurrent callers (ignores 42P04).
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
    password: info.password || '',
    database: DEFAULT_POSTGRES_USER,
    sql: `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
    env,
    exec,
  });
  let created = false;
  if (existing !== '1') {
    try {
      await runPsql(runtime, {
        host: info.host,
        port: info.port,
        user: info.user,
        password: info.password || '',
        database: DEFAULT_POSTGRES_USER,
        sql: `CREATE DATABASE "${dbName}" ENCODING 'UTF8';`,
        env,
        exec,
      });
      created = true;
    } catch (error) {
      if (!isDuplicateDatabaseError(error)) throw error;
    }
  }
  if (runtime.hasPgvector) {
    try {
      await runPsql(runtime, {
        host: info.host,
        port: info.port,
        user: info.user,
        password: info.password || '',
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
    password: info.password || '',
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
    password: info.password || '',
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

  const secureFile =
    exec === execFileAsync ? restrictWindowsFileToCurrentUser : () => false;
  const password = ensurePostgresPassword(dataHome, dataDir, { secureFile });

  // Reuse an already running instance in the same dataHome if healthy.
  const existingState = dataHome ? readPostgresState(dataHome) : null;
  if (existingState && isProcessAlive(existingState.pid)) {
    const reusedInfo = {
      ...existingState,
      schemaVersion: 2,
      password: existingState.password || password,
    };
    try {
      const migrated = await hardenLegacyTrustAuth(
        runtime,
        reusedInfo,
        dataDir,
        password,
        { env, exec, logger },
      );
      if (migrated) reusedInfo.password = password;
      if (dataHome && (migrated || !existingState.password))
        writePostgresState(dataHome, reusedInfo, { secureFile });
    } catch (error) {
      throw await stopAfterMigrationFailure(
        runtime,
        dataDir,
        { dataHome, env, exec },
        '升级运行中旧版免密实例为 scram-sha-256 失败',
        error,
      );
    }
    try {
      await ensureUserDatabase(runtime, reusedInfo, initialUserId, {
        env,
        exec,
      });
      return createHandle(
        runtime,
        reusedInfo,
        dataDir,
        dataHome,
        env,
        exec,
        false,
        {
          installDir,
          preferredPort,
          host,
          checkElevated,
          prepareElevatedDir,
          logger,
        },
      );
    } catch {
      // Stale state; proceed to clean start.
    }
  }

  await ensurePostgresInitialized(runtime, dataDir, {
    env,
    exec,
    password,
    secureFile,
  });
  clearStalePostmasterPid(dataDir);

  const envPort = Number.parseInt(env?.AURIGA_PG_PORT ?? '', 10);
  const requestedPort =
    Number.isInteger(preferredPort) && preferredPort > 0
      ? preferredPort
      : Number.isInteger(envPort) && envPort > 0
        ? envPort
        : DEFAULT_POSTGRES_PORT;
  const port = await findAvailablePort(requestedPort, host);
  const envMaxConn = Number.parseInt(env?.AURIGA_PG_MAX_CONNECTIONS ?? '', 10);

  const confPath = path.join(dataDir, 'postgresql.auto.conf');
  writeFileSync(
    confPath,
    buildLightweightPostgresConfig({
      host,
      port,
      maxConnections: Number.isInteger(envMaxConn) ? envMaxConn : 30,
    }),
    { mode: 0o600 },
  );

  const logFile = path.join(dataDir, 'auriga-pg.log');
  rotatePostgresLogIfNeeded(logFile);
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
    schemaVersion: 2,
    host,
    port,
    user: DEFAULT_POSTGRES_USER,
    password,
    pid,
    binDir: runtime.binDir,
    dataDir,
    hasPgvector: runtime.hasPgvector,
    startedAt: new Date().toISOString(),
  };

  try {
    await hardenLegacyTrustAuth(runtime, info, dataDir, password, {
      env,
      exec,
      logger,
    });
    // Return ownership only after durable state exists. A blocked rename
    // must not leave a running database with no state file or owner handle.
    if (dataHome) writePostgresState(dataHome, info, { secureFile });
  } catch (error) {
    throw await stopAfterMigrationFailure(
      runtime,
      dataDir,
      { dataHome, env, exec },
      error?.migrationStage
        ? '升级旧版免密认证为 scram-sha-256 失败'
        : '写入内置数据库运行状态失败',
      error,
    );
  }

  try {
    await ensureUserDatabase(runtime, info, initialUserId, { env, exec });
  } catch (error) {
    logger?.warn?.(
      `[auriga-pg] 初始化用户库失败 (${userDatabaseName(initialUserId)}): ${error.message}`,
    );
  }

  return createHandle(runtime, info, dataDir, dataHome, env, exec, true, {
    installDir,
    preferredPort: port,
    host,
    checkElevated,
    prepareElevatedDir,
    logger,
  });
}

function createHandle(
  runtime,
  info,
  dataDir,
  dataHome,
  env,
  exec,
  owned,
  restartOpts = {},
) {
  let stopped = false;
  let currentInfo = info;
  let healing = null;

  async function ensureRunning() {
    if (stopped) return currentInfo;
    if (currentInfo.pid && isProcessAlive(currentInfo.pid)) return currentInfo;
    if (!healing) {
      healing = startPostgresRuntime({
        ...restartOpts,
        dataHome,
        dataDir,
        preferredPort: currentInfo.port,
        env,
        runtime,
        exec,
      })
        .then(async (restarted) => {
          if (stopped) {
            await restarted?.stop?.();
            return currentInfo;
          }
          if (restarted?.info) {
            currentInfo = restarted.info;
            Object.assign(info, restarted.info);
          }
          return currentInfo;
        })
        .finally(() => {
          healing = null;
        });
    }
    return healing;
  }

  return {
    owned,
    runtime,
    get info() {
      return currentInfo;
    },
    ensureRunning,
    envFor(userId) {
      return postgresEnvForUser(currentInfo, userId);
    },
    async ensureUserDatabase(userId) {
      await ensureRunning();
      return ensureUserDatabase(runtime, currentInfo, userId, { env, exec });
    },
    async ensurePluginSchema(userId, pluginId) {
      await ensureRunning();
      return ensurePluginSchema(runtime, currentInfo, userId, pluginId, {
        env,
        exec,
      });
    },
    async listPluginSchemas(userId) {
      await ensureRunning();
      return listPluginSchemas(runtime, currentInfo, userId, { env, exec });
    },
    async stop() {
      if (stopped || !owned) return false;
      stopped = true;
      if (healing) {
        try {
          await healing;
        } catch {
          // Proceed to ensure no orphan postgres process remains.
        }
      }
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
