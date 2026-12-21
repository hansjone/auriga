/**
 * Dynamic per-user embedded PostgreSQL environment contributor for DSH tasks
 * and plugins.
 *
 * Ensures every task/plugin sees AURIGA_PG_URL + standard libpq variables
 * (PGHOST, PGPORT, PGUSER, PGDATABASE) pointing at the current user's isolated
 * database (`u_<userId>`), never the default `postgres` system database.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_POSTGRES_HOST = '127.0.0.1';
export const DEFAULT_POSTGRES_USER = 'postgres';
export const LOCAL_FALLBACK_DB = 'u_local';
export const MAINTENANCE_DB = 'u_maintenance';
const PG_IDENTIFIER_MAX = 63;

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

/**
 * Discover the active embedded PostgreSQL endpoint from process env or
 * `<DSH_HOME>/auriga/pg.json`.
 */
export function discoverPostgresEndpoint(env = process.env) {
  let host = env?.PGHOST || '';
  let port = Number.parseInt(env?.PGPORT ?? '', 10);
  let user = env?.PGUSER || DEFAULT_POSTGRES_USER;
  let password = env?.PGPASSWORD || '';
  let binDir = env?.AURIGA_PG_BIN || '';
  let hasPgvector = false;

  if ((!host || !Number.isInteger(port) || port <= 0) && env?.AURIGA_PG_URL) {
    try {
      const parsed = new URL(env.AURIGA_PG_URL);
      host = parsed.hostname || DEFAULT_POSTGRES_HOST;
      port = Number.parseInt(parsed.port || '5432', 10);
      if (parsed.username) user = decodeURIComponent(parsed.username);
      if (parsed.password) password = decodeURIComponent(parsed.password);
    } catch {
      // Fall through to state file lookup.
    }
  }

  if ((!host || !Number.isInteger(port) || port <= 0) && env?.DSH_HOME) {
    const stateFile = path.join(env.DSH_HOME, 'auriga', 'pg.json');
    if (existsSync(stateFile)) {
      try {
        const state = JSON.parse(readFileSync(stateFile, 'utf8'));
        if (Number.isInteger(state?.port) && state.port > 0) {
          host = state.host || DEFAULT_POSTGRES_HOST;
          port = state.port;
          user = state.user || DEFAULT_POSTGRES_USER;
          if (!binDir && state.binDir) binDir = state.binDir;
          hasPgvector = Boolean(state.hasPgvector);
        }
      } catch {
        // Ignore malformed state file.
      }
    }
  }

  if (!host || !Number.isInteger(port) || port <= 0) return null;
  return { host, port, user, password, binDir, hasPgvector };
}

export function pgSimpleQuery({
  host,
  port,
  user,
  password = '',
  database,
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
      () => done(new Error('PostgreSQL query timeout')),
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

/**
 * Ensure `u_<userId>` exists using native PostgreSQL wire protocol (no external
 * `psql` binary required).
 */
export async function ensureUserDatabaseViaPsql(
  endpoint,
  userId,
  { exec = execFileAsync, platform = process.platform } = {},
) {
  const dbName = userDatabaseName(userId);
  const runSql = async (database, sql) => {
    if ((exec !== execFileAsync || endpoint.password) && endpoint?.binDir) {
      const psql = path.join(
        endpoint.binDir,
        platform === 'win32' ? 'psql.exe' : 'psql',
      );
      if (existsSync(psql)) {
        const { stdout } = await exec(
          psql,
          [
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
            '-d',
            database,
            '-c',
            sql,
          ],
          {
            env: {
              ...process.env,
              ...(endpoint.password ? { PGPASSWORD: endpoint.password } : {}),
            },
            windowsHide: true,
            timeout: 10_000,
          },
        );
        return String(stdout ?? '').trim();
      }
    }
    const rows = await pgSimpleQuery({
      host: endpoint.host,
      port: endpoint.port,
      user: endpoint.user,
      password: endpoint.password || '',
      database,
      sql,
    });
    return rows
      .map((r) => r.join('|'))
      .join('\n')
      .trim();
  };

  const existing = await runSql(
    DEFAULT_POSTGRES_USER,
    `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
  );
  let created = false;
  if (existing !== '1') {
    await runSql(
      DEFAULT_POSTGRES_USER,
      `CREATE DATABASE "${dbName}" ENCODING 'UTF8';`,
    );
    created = true;
  }
  if (endpoint.hasPgvector) {
    try {
      await runSql(dbName, 'CREATE EXTENSION IF NOT EXISTS vector;');
    } catch {
      // Non-fatal if extension is not installed.
    }
  }
  return { database: dbName, created };
}

/**
 * Create a DSH `shellEnv` contributor that always points tasks/plugins to the
 * currently logged-in user's isolated PostgreSQL database (`u_<userId>`).
 */
export function createPluginPostgresEnvironment({
  env = process.env,
  getCurrentUserId = () => '',
  ensureDatabase = ensureUserDatabaseViaPsql,
} = {}) {
  const ensured = new Set();

  function ensureForUser(userId) {
    const endpoint = discoverPostgresEndpoint(env);
    if (!endpoint) return Promise.resolve(null);
    const effectiveUser =
      !userId && env?.AURIGA_CLOUD_MEMBER === '0' ? 'maintenance' : userId;
    const dbName = userDatabaseName(effectiveUser);
    const cacheKey = `${endpoint.host}:${endpoint.port}/${dbName}`;
    if (ensured.has(cacheKey))
      return Promise.resolve({ database: dbName, created: false });
    ensured.add(cacheKey);
    return Promise.resolve()
      .then(() => ensureDatabase(endpoint, effectiveUser))
      .catch((error) => {
        ensured.delete(cacheKey);
        throw error;
      });
  }

  function triggerEnsure(endpoint, userId) {
    ensureForUser(userId).catch(() => {
      // Allow retry on subsequent resolution if PG was temporarily busy.
    });
  }

  function resolveForUser(userId) {
    const endpoint = discoverPostgresEndpoint(env);
    if (!endpoint) return {};
    const effectiveUser =
      !userId && env?.AURIGA_CLOUD_MEMBER === '0' ? 'maintenance' : userId;
    const database = userDatabaseName(effectiveUser);
    triggerEnsure(endpoint, effectiveUser);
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
      PGDATABASE: {
        description: 'Current user isolated PostgreSQL database name.',
      },
    },
    resolve(execution) {
      if (execution?.signal?.aborted) return {};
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
