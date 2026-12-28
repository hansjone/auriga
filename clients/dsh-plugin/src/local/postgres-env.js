/**
 * Dynamic per-user embedded PostgreSQL environment contributor for DSH tasks
 * and plugins.
 *
 * Ensures every task/plugin sees AURIGA_PG_URL + standard libpq variables
 * (PGHOST, PGPORT, PGUSER, PGDATABASE) pointing at the current user's isolated
 * database (`u_<userId>`), never the default `postgres` system database.
 *
 * Note: Intentionally avoids importing `node:net` to respect the AUTH-K
 * direct-transport boundary in `clients/dsh-plugin/src/local/`. Database
 * provisioning delegates to bundled `psql` or the managed Desktop CLI.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_POSTGRES_HOST = '127.0.0.1';
export const DEFAULT_POSTGRES_USER = 'postgres';
export const LOCAL_FALLBACK_DB = 'u_local';
export const MAINTENANCE_DB = 'u_maintenance';
const PG_IDENTIFIER_MAX = 63;

/**
 * @typedef {{
 *   host: string,
 *   port: number,
 *   user: string,
 *   password: string,
 *   binDir: string,
 *   hasPgvector: boolean
 * }} PostgresEndpoint
 */

/** @param {unknown} userId */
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

/** @param {unknown} pluginId */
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
 * @param {{
 *   host?: string,
 *   port: number,
 *   user?: string,
 *   database?: string,
 *   password?: string
 * }} options
 */
export function buildPostgresUrl({
  host = DEFAULT_POSTGRES_HOST,
  port,
  user = DEFAULT_POSTGRES_USER,
  database = LOCAL_FALLBACK_DB,
  password = '',
}) {
  const auth = password
    ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}`
    : encodeURIComponent(user);
  return `postgresql://${auth}@${host}:${port}/${encodeURIComponent(database)}`;
}

/** @param {string} host */
function isLoopbackHost(host) {
  return (
    !host || host === '127.0.0.1' || host === 'localhost' || host === '::1'
  );
}

/**
 * Discover the active embedded PostgreSQL endpoint from process env or
 * `<DSH_HOME>/auriga/pg.json`.
 * When `DSH_HOME` contains a live `pg.json` and the caller has not overridden
 * to an external (non-loopback) host, prefer the live `pg.json` port/password
 * so self-healed restarts on a fallback port are picked up automatically.
 * @param {Record<string, string | undefined>} [env]
 * @returns {PostgresEndpoint | null}
 */
export function discoverPostgresEndpoint(env = process.env) {
  let host = env?.PGHOST || '';
  let port = Number.parseInt(env?.PGPORT ?? '', 10);
  let user = env?.PGUSER || DEFAULT_POSTGRES_USER;
  let password = env?.PGPASSWORD || '';
  let binDir = env?.AURIGA_PG_BIN || '';
  let hasPgvector = false;

  if (env?.AURIGA_PG_URL) {
    try {
      const parsed = new URL(env.AURIGA_PG_URL);
      if (!host) host = parsed.hostname || DEFAULT_POSTGRES_HOST;
      if (!Number.isInteger(port) || port <= 0) {
        port = Number.parseInt(parsed.port || '65432', 10);
      }
      if (!env?.PGUSER && parsed.username) {
        user = decodeURIComponent(parsed.username);
      }
      if (!password && parsed.password) {
        password = decodeURIComponent(parsed.password);
      }
    } catch {
      // Fall through to state file lookup.
    }
  }

  if (isLoopbackHost(host)) {
    const stateCandidates = [
      env?.AURIGA_PG_STATE || '',
      env?.DSH_HOME ? path.join(env.DSH_HOME, 'auriga', 'pg.json') : '',
      env?.AURIGA_CLOUD_MEMBER !== undefined ? '/home/dsh/pg.json' : '',
    ].filter(Boolean);

    for (const stateFile of stateCandidates) {
      if (existsSync(stateFile)) {
        try {
          const state = JSON.parse(readFileSync(stateFile, 'utf8'));
          if (Number.isInteger(state?.port) && state.port > 0) {
            host = state.host || DEFAULT_POSTGRES_HOST;
            port = state.port;
            if (!env?.PGUSER && state.user) user = state.user;
            if (typeof state.password === 'string' && state.password) {
              password = state.password;
            }
            if (!binDir && state.binDir) binDir = state.binDir;
            hasPgvector = Boolean(state.hasPgvector);
            break;
          }
        } catch {
          // Ignore malformed state file.
        }
      }
    }
    if (!password) {
      const secretCandidates = stateCandidates.map((stateFile) =>
        path.join(path.dirname(stateFile), 'pg.secret'),
      );
      for (const secretFile of secretCandidates) {
        if (existsSync(secretFile)) {
          try {
            const secret = readFileSync(secretFile, 'utf8').trim();
            if (secret) {
              password = secret;
              break;
            }
          } catch {
            // Ignore unreadable secret file.
          }
        }
      }
    }
  }

  if (!host || !Number.isInteger(port) || port <= 0) return null;
  return { host, port, user, password, binDir, hasPgvector };
}

/**
 * Ensure `u_<userId>` exists via bundled `psql` (when present) or via the
 * managed Desktop runtime CLI (`cli.mjs pg ensure`).
 * @param {PostgresEndpoint} endpoint
 * @param {string} userId
 * @param {{ exec?: any, platform?: string, env?: Record<string, string | undefined> }} [options]
 */
export async function ensureUserDatabaseViaPsql(
  endpoint,
  userId,
  { exec = execFileAsync, platform = process.platform, env = process.env } = {},
) {
  const dbName = userDatabaseName(userId);
  if (endpoint?.binDir) {
    const psql = path.join(
      endpoint.binDir,
      platform === 'win32' ? 'psql.exe' : 'psql',
    );
    if (existsSync(psql)) {
      const baseArgs = [
        '-h',
        endpoint.host,
        '-p',
        String(endpoint.port),
        '-U',
        endpoint.user,
        '-X',
        '-q',
        '-t',
        '-A',
        '-v',
        'ON_ERROR_STOP=1',
      ];
      const childEnv = {
        ...env,
        ...(endpoint.password ? { PGPASSWORD: endpoint.password } : {}),
      };
      const { stdout } = await exec(
        psql,
        [
          ...baseArgs,
          '-d',
          DEFAULT_POSTGRES_USER,
          '-c',
          `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
        ],
        { env: childEnv, windowsHide: true, timeout: 10_000 },
      );
      let created = false;
      if (String(stdout ?? '').trim() !== '1') {
        try {
          await exec(
            psql,
            [
              ...baseArgs,
              '-d',
              DEFAULT_POSTGRES_USER,
              '-c',
              `CREATE DATABASE "${dbName}" ENCODING 'UTF8';`,
            ],
            { env: childEnv, windowsHide: true, timeout: 10_000 },
          );
          created = true;
        } catch (error) {
          const msg =
            error instanceof Error ? error.message : String(error ?? '');
          if (!/already exists/i.test(msg)) {
            throw error;
          }
        }
      }
      if (endpoint.hasPgvector) {
        try {
          await exec(
            psql,
            [
              ...baseArgs,
              '-d',
              dbName,
              '-c',
              'CREATE EXTENSION IF NOT EXISTS vector;',
            ],
            { env: childEnv, windowsHide: true, timeout: 10_000 },
          );
        } catch {
          // Non-fatal if extension is not installed.
        }
      }
      return { database: dbName, created };
    }
  }

  // Fallback for ultra-lightweight Desktop runtimes without `psql`: delegate
  // to the managed installer CLI (`cli.mjs pg ensure`) which uses the native
  // wire protocol helper inside `clients/installer/runtime/postgres-runtime.mjs`.
  const runtimeEntry = env?.AURIGA_DESKTOP_RUNTIME;
  const desktopRoot = env?.AURIGA_DESKTOP_ROOT;
  if (runtimeEntry && desktopRoot) {
    const cli = path.join(path.dirname(runtimeEntry), 'cli.mjs');
    if (existsSync(cli)) {
      await exec(
        process.execPath,
        [cli, 'pg', 'ensure', '--root', desktopRoot, '--user', dbName],
        {
          env: {
            ...env,
            ...(endpoint?.password ? { PGPASSWORD: endpoint.password } : {}),
          },
          windowsHide: true,
          timeout: 15_000,
        },
      );
      return { database: dbName, created: true };
    }
  }
  return { database: dbName, created: false };
}

// The cloud supervisor provisions one database per worker. The main worker
// serves both maintenance and exclusive use. Its OWNER is an instance id,
// while a shared worker's OWNER is the member id. Desktop identity is dynamic.
/** @param {Record<string, string | undefined>} env */
function cloudDatabaseUser(env) {
  if (env?.AURIGA_CLOUD_MEMBER === '0') return 'maintenance';
  if (env?.AURIGA_CLOUD_MEMBER === '1')
    return (env.AURIGA_CLOUD_OWNER ?? '').trim();
  return null;
}

/** @type {(() => string) | null} */
let activeUserProvider = null;

/**
 * Register a live desktop user ID provider so in-process callers of
 * `getPluginPostgresConfig()` follow desktop account switches automatically.
 * @param {() => string} provider
 */
export function setActivePostgresUserProvider(provider) {
  activeUserProvider = provider;
  return () => {
    if (activeUserProvider === provider) activeUserProvider = null;
  };
}

/**
 * Create a DSH `shellEnv` contributor that always points tasks/plugins to the
 * currently logged-in user's isolated PostgreSQL database (`u_<userId>`).
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   getCurrentUserId?: () => string,
 *   ensureDatabase?: (endpoint: PostgresEndpoint, userId: string) => Promise<{ database: string, created: boolean }>
 * }} [options]
 */
export function createPluginPostgresEnvironment({
  env = process.env,
  getCurrentUserId = () => '',
  ensureDatabase = ensureUserDatabaseViaPsql,
} = {}) {
  /** @type {Set<string>} */
  const ensured = new Set();
  /** @type {Map<string, Promise<{ database: string, created: boolean }>>} */
  const inFlight = new Map();

  /** @param {string} userId */
  function ensureForUser(userId) {
    const endpoint = discoverPostgresEndpoint(env);
    if (!endpoint) return Promise.resolve(null);
    const worker = cloudDatabaseUser(env);
    if (worker === '') return Promise.resolve(null);
    const effectiveUser = worker ?? userId;
    const dbName = userDatabaseName(effectiveUser);
    const cacheKey = `${endpoint.host}:${endpoint.port}/${dbName}`;
    if (ensured.has(cacheKey))
      return Promise.resolve({ database: dbName, created: false });
    const pending = inFlight.get(cacheKey);
    if (pending) return pending;
    const promise = Promise.resolve()
      .then(() => ensureDatabase(endpoint, effectiveUser))
      .then((res) => {
        ensured.add(cacheKey);
        return res;
      })
      .finally(() => {
        inFlight.delete(cacheKey);
      });
    inFlight.set(cacheKey, promise);
    return promise;
  }

  /** @param {string} userId */
  function resolveForUser(userId) {
    const endpoint = discoverPostgresEndpoint(env);
    if (!endpoint) return {};
    const worker = cloudDatabaseUser(env);
    if (worker === '') return {};
    const effectiveUser = worker ?? userId;
    const database = userDatabaseName(effectiveUser);
    ensureForUser(effectiveUser).catch(() => {
      // Allow retry on subsequent resolution if PG was temporarily busy.
    });
    /** @type {Record<string, string>} */
    const out = {
      AURIGA_PG_URL: buildPostgresUrl({
        host: endpoint.host,
        port: endpoint.port,
        user: endpoint.user,
        password: endpoint.password,
        database,
      }),
      PGHOST: endpoint.host,
      PGPORT: String(endpoint.port),
      PGUSER: endpoint.user,
      PGDATABASE: database,
    };
    if (endpoint.password) out.PGPASSWORD = endpoint.password;
    if (endpoint.binDir) out.AURIGA_PG_BIN = endpoint.binDir;
    return out;
  }

  const contributor = {
    name: 'auriga-plugin-postgres',
    variables: {
      AURIGA_PG_URL: {
        description:
          'Embedded plugin PostgreSQL connection URL scoped to the current user database.',
      },
      AURIGA_PG_BIN: {
        description:
          'Bundled PostgreSQL client tools directory (psql, pg_dump).',
      },
      PGHOST: { description: 'Embedded plugin PostgreSQL host.' },
      PGPORT: { description: 'Embedded plugin PostgreSQL port.' },
      PGUSER: { description: 'Embedded plugin PostgreSQL user.' },
      PGPASSWORD: {
        description:
          'Embedded plugin PostgreSQL password; never print or persist.',
      },
      PGDATABASE: {
        description: 'Current user isolated PostgreSQL database name.',
      },
    },
    /** @param {any} execution */
    resolve(execution) {
      if (execution?.signal?.aborted) return {};
      const worker = cloudDatabaseUser(env);
      if (worker !== null) return resolveForUser(worker);
      let userId = '';
      try {
        userId = String(getCurrentUserId?.() ?? '').trim();
      } catch {
        userId = '';
      }
      if (!userId && env?.AURIGA_CLOUD_OWNER) {
        userId = String(env.AURIGA_CLOUD_OWNER).trim();
      }
      return resolveForUser(userId);
    },
  };

  return {
    contributor,
    resolveForUser,
    ensureForUser,
    userDatabaseName,
    pluginSchemaName,
  };
}

/**
 * Resolve ready-to-use PostgreSQL connection parameters for a plugin inside
 * the current user's isolated database, with `search_path` pre-bound to the
 * plugin's own schema (`<plugin_schema>,public`).
 *
 * Returns `null` if Auriga's embedded PostgreSQL is not active in `env`.
 *
 * @param {string} pluginId
 * @param {{ env?: Record<string, string | undefined>, userId?: string }} [options]
 */
export function getPluginPostgresConfig(
  pluginId,
  { env = process.env, userId } = {},
) {
  const endpoint = discoverPostgresEndpoint(env);
  if (!endpoint) return null;
  const schema = pluginSchemaName(pluginId);
  let database = '';
  const worker = cloudDatabaseUser(env);
  if (worker === '') return null;
  if (worker !== null) {
    database = userDatabaseName(worker);
  } else if (userId !== undefined && userId !== null && String(userId).trim()) {
    database = userDatabaseName(userId);
  } else if (env === process.env && activeUserProvider) {
    try {
      const liveUser = String(activeUserProvider() ?? '').trim();
      // Always honor live desktop auth state (empty string after logout => u_local)
      // so in-process plugins never fall back to a logged-out user's PGDATABASE.
      database = userDatabaseName(liveUser);
    } catch {
      // Ignore provider failure and fall back to env.
    }
  }
  if (
    !database &&
    env?.PGDATABASE &&
    env.PGDATABASE !== DEFAULT_POSTGRES_USER
  ) {
    database = env.PGDATABASE;
  } else if (!database && env?.AURIGA_PG_URL) {
    try {
      const parsed = new URL(env.AURIGA_PG_URL);
      const fromUrl = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
      if (fromUrl && fromUrl !== DEFAULT_POSTGRES_USER) database = fromUrl;
    } catch {
      // Fall back to userDatabaseName below.
    }
  }
  if (!database) {
    database = userDatabaseName(env?.AURIGA_CLOUD_OWNER || '');
  }
  const baseUrl = buildPostgresUrl({
    host: endpoint.host,
    port: endpoint.port,
    user: endpoint.user,
    password: endpoint.password,
    database,
  });
  const searchPathOption = `-c search_path=${schema},public`;
  const url = `${baseUrl}?options=${encodeURIComponent(searchPathOption)}`;
  return {
    url,
    baseUrl,
    host: endpoint.host,
    port: endpoint.port,
    user: endpoint.user,
    password: endpoint.password,
    database,
    schema,
    hasPgvector: endpoint.hasPgvector,
    createSchemaSql: `CREATE SCHEMA IF NOT EXISTS "${schema}";`,
    setSearchPathSql: `SET search_path TO "${schema}", public;`,
  };
}
