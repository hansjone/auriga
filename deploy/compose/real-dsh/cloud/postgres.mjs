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
import { execFile, spawn } from 'node:child_process';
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
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_CLOUD_PG_HOST = '127.0.0.1';
export const DEFAULT_CLOUD_PG_PORT = 65432;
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

export function buildRedactedCloudPostgresUrl(info, memberId) {
  if (!info || !info.port) return null;
  const host = info.host || DEFAULT_CLOUD_PG_HOST;
  const port = Number(info.port);
  const user = info.user || DEFAULT_CLOUD_PG_USER;
  const database = cloudUserDatabaseName(memberId);
  const auth = info.password
    ? `${encodeURIComponent(user)}:***`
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

export function runtimeExecEnv(runtime, baseEnv = process.env) {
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

export const DEFAULT_CLOUD_LOG_ROTATE_BYTES = 5 * 1024 * 1024;

export function rotateCloudPostgresLogIfNeeded(
  logFile,
  maxBytes = DEFAULT_CLOUD_LOG_ROTATE_BYTES,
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

export function buildCloudPostgresConfig({
  host = DEFAULT_CLOUD_PG_HOST,
  port = DEFAULT_CLOUD_PG_PORT,
  maxConnections = 60,
} = {}) {
  const safeMaxConn =
    Number.isInteger(maxConnections) &&
    maxConnections >= 10 &&
    maxConnections <= 500
      ? maxConnections
      : 60;
  return (
    [
      '# Managed by Auriga cloud DSH embedded plugin PostgreSQL',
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
      "unix_socket_directories = '/tmp'",
    ].join('\n') + '\n'
  );
}

export function ensureCloudPostgresPassword(stateFile, dataDir) {
  const secretFile = stateFile
    ? path.join(path.dirname(stateFile), 'pg.secret')
    : path.join(path.dirname(dataDir), 'pg.secret');
  if (existsSync(secretFile)) {
    try {
      const existing = readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 16) return existing;
    } catch {
      // Regenerate below.
    }
  }
  const password = randomBytes(32).toString('hex');
  mkdirSync(path.dirname(secretFile), { recursive: true, mode: 0o700 });
  const temp = `${secretFile}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, password + '\n', { mode: 0o600 });
  renameSync(temp, secretFile);
  return password;
}

function splitCloudHbaComment(line) {
  const idx = line.indexOf('#');
  if (idx < 0) return { code: line, comment: '' };
  return { code: line.slice(0, idx), comment: line.slice(idx) };
}

export function hasLegacyCloudTrustAuth(dataDir) {
  const hbaPath = path.join(dataDir, 'pg_hba.conf');
  if (!existsSync(hbaPath)) return false;
  try {
    const content = readFileSync(hbaPath, 'utf8');
    return content.split(/\r?\n/).some((line) => {
      const { code } = splitCloudHbaComment(line);
      const trimmed = code.trim();
      return Boolean(trimmed && /\btrust$/.test(trimmed));
    });
  } catch {
    return false;
  }
}

export async function hardenLegacyCloudTrustAuth(
  psqlPath,
  info,
  dataDir,
  password,
  {
    env = process.env,
    exec = execFileAsync,
    reloadRetries = 20,
    reloadIntervalMs = 100,
  } = {},
) {
  if (!password || !hasLegacyCloudTrustAuth(dataDir)) return false;
  const escaped = password.replace(/'/g, "''");
  await runCloudPsql(psqlPath, {
    host: info.host,
    port: info.port,
    user: info.user,
    password: '',
    database: DEFAULT_CLOUD_PG_USER,
    sql: `ALTER USER "${DEFAULT_CLOUD_PG_USER}" WITH PASSWORD '${escaped}';`,
    env,
    exec,
  });
  const hbaPath = path.join(dataDir, 'pg_hba.conf');
  const original = readFileSync(hbaPath, 'utf8');
  const hardened = original
    .split(/\r?\n/)
    .map((line) => {
      const { code, comment } = splitCloudHbaComment(line);
      if (!code.trim()) return line;
      return code.replace(/\btrust(\s*)$/, 'scram-sha-256$1') + comment;
    })
    .join('\n');
  const temp = `${hbaPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, hardened, { mode: 0o600 });
  renameSync(temp, hbaPath);
  await runCloudPsql(psqlPath, {
    host: info.host,
    port: info.port,
    user: info.user,
    password: '',
    database: DEFAULT_CLOUD_PG_USER,
    sql: 'SELECT pg_reload_conf();',
    env,
    exec,
  });
  const maxAttempts = Math.max(1, reloadRetries);
  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await runCloudPsql(psqlPath, {
        host: info.host,
        port: info.port,
        user: info.user,
        password,
        requireScram: true,
        database: DEFAULT_CLOUD_PG_USER,
        sql: 'SELECT 1;',
        env,
        exec,
      });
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
    if (eq > 0) attrs[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return attrs;
}

export const DEFAULT_CLOUD_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_CLOUD_SCRAM_ITERATIONS = 1_000_000;

export function cloudPgQueryWithMeta({
  host = DEFAULT_CLOUD_PG_HOST,
  port,
  user = DEFAULT_CLOUD_PG_USER,
  password = '',
  database = DEFAULT_CLOUD_PG_USER,
  sql,
  timeoutMs = 10_000,
  maxResponseBytes = DEFAULT_CLOUD_MAX_RESPONSE_BYTES,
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
        socket.end(Buffer.from([0x58, 0, 0, 0, 4]));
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
            writeMessage(0x70, Buffer.from(`${password}\0`, 'utf8'));
          } else if (authCode === 10) {
            const mechanisms = payload
              .subarray(4)
              .toString('utf8')
              .split('\0')
              .filter(Boolean);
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
          } else if (authCode === 11) {
            if (!scramState) {
              done(new Error('Unexpected PostgreSQL SASL continue frame'));
              return;
            }
            const serverFirst = payload.subarray(4).toString('utf8');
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
              iterations > MAX_CLOUD_SCRAM_ITERATIONS
            ) {
              done(
                new Error('Invalid PostgreSQL SCRAM-SHA-256 server challenge'),
              );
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
            writeMessage(
              0x70,
              Buffer.from(
                `${clientFinalWithoutProof},p=${clientProof}`,
                'utf8',
              ),
            );
          } else if (authCode === 12) {
            if (!scramState?.expectedServerSig) {
              done(new Error('Unexpected PostgreSQL SASL final frame'));
              return;
            }
            const attrs = parseScramAttributes(
              payload.subarray(4).toString('utf8'),
            );
            const serverSig = Buffer.from(attrs.v ?? '', 'base64');
            if (
              serverSig.length !== scramState.expectedServerSig.length ||
              !timingSafeEqual(serverSig, scramState.expectedServerSig)
            ) {
              done(
                new Error(
                  'PostgreSQL SCRAM-SHA-256 server verification failed',
                ),
              );
              return;
            }
            scramState.verified = true;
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
            writeMessage(0x51, Buffer.from(`${sql}\0`, 'utf8'));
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

export async function cloudPgSimpleQuery(options) {
  const { rows } = await cloudPgQueryWithMeta(options);
  return rows;
}

async function runCloudPsql(
  psqlPath,
  {
    host,
    port,
    user,
    password = '',
    requireScram = false,
    database,
    sql,
    env,
    exec = execFileAsync,
  },
) {
  if (psqlPath && exec !== execFileAsync) {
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
    try {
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
    } catch (error) {
      if (!isDuplicateDatabaseError(error)) throw error;
    }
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
  const password = ensureCloudPostgresPassword(stateFile, dataDir);
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    mkdirSync(path.dirname(dataDir), { recursive: true, mode: 0o700 });
    const pwFile = path.join(
      path.dirname(dataDir),
      `.auriga-cloud-pg-initpw-${process.pid}-${Date.now()}`,
    );
    writeFileSync(pwFile, `${password}\n`, { mode: 0o600 });
    try {
      await exec(
        runtime.initdb,
        [
          '-D',
          dataDir,
          '-U',
          DEFAULT_CLOUD_PG_USER,
          '--encoding=UTF8',
          '--locale=C',
          '--auth=scram-sha-256',
          `--pwfile=${pwFile}`,
        ],
        { env: execEnv, timeout: 60_000 },
      );
    } finally {
      try {
        if (existsSync(pwFile)) unlinkSync(pwFile);
      } catch {
        // Best-effort cleanup of temporary password file.
      }
    }
  }

  clearStaleCloudPid(dataDir);
  const envPort = Number.parseInt(env?.AURIGA_PG_PORT ?? '', 10);
  const preferred =
    Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_CLOUD_PG_PORT;
  const port = await findCloudPort(preferred, DEFAULT_CLOUD_PG_HOST);
  const envMaxConn = Number.parseInt(env?.AURIGA_PG_MAX_CONNECTIONS ?? '', 10);

  writeFileSync(
    path.join(dataDir, 'postgresql.auto.conf'),
    buildCloudPostgresConfig({
      host: DEFAULT_CLOUD_PG_HOST,
      port,
      maxConnections: Number.isInteger(envMaxConn) ? envMaxConn : 60,
    }),
    { mode: 0o600 },
  );

  const logFile = path.join(dataDir, 'auriga-pg.log');
  rotateCloudPostgresLogIfNeeded(logFile);
  const startArgs = ['-D', dataDir, '-l', logFile, '-w', '-t', '20', 'start'];
  if (exec !== execFileAsync) {
    await exec(runtime.pgCtl, startArgs, { env: execEnv, timeout: 30_000 });
  } else {
    await new Promise((resolve, reject) => {
      const child = spawn(runtime.pgCtl, startArgs, {
        env: execEnv,
        stdio: 'ignore',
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
    mode: 'embedded',
    host: DEFAULT_CLOUD_PG_HOST,
    port,
    user: DEFAULT_CLOUD_PG_USER,
    password,
    pid,
    binDir: runtime.binDir,
    dataDir,
    hasPgvector: runtime.hasPgvector,
    startedAt: new Date().toISOString(),
  };

  if (hasLegacyCloudTrustAuth(dataDir)) {
    try {
      await hardenLegacyCloudTrustAuth(runtime.psql, info, dataDir, password, {
        env: execEnv,
        exec,
      });
    } catch (error) {
      try {
        await exec(
          runtime.pgCtl,
          ['-D', dataDir, '-m', 'fast', '-t', '10', 'stop'],
          {
            env: execEnv,
            timeout: 15_000,
          },
        );
      } catch {
        // Best-effort stop on failed auth migration.
      }
      throw new Error(
        `failed to migrate legacy trust auth to scram-sha-256; stopped unauthenticated instance: ${error.message}`,
      );
    }
  }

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
  let currentInfo = info;
  let healing = null;

  async function ensureRunning() {
    if (stopped) return currentInfo;
    if (currentInfo.pid && isPidAlive(currentInfo.pid)) return currentInfo;
    if (!healing) {
      healing = startCloudPostgres({
        env: { ...env, AURIGA_PG_PORT: String(currentInfo.port) },
        dataDir,
        stateFile,
        runtime,
        exec,
        logger,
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
    owned: true,
    get info() {
      return currentInfo;
    },
    ensureRunning,
    envFor: (memberId) => cloudPostgresEnvForUser(currentInfo, memberId),
    ensureUserDatabase: async (memberId) => {
      await ensureRunning();
      return ensureCloudUserDatabase(runtime.psql, currentInfo, memberId, {
        env: execEnv,
        exec,
      });
    },
    async stop() {
      if (stopped) return false;
      stopped = true;
      if (healing) {
        try {
          await healing;
        } catch {
          // Proceed to ensure no orphan postgres process remains.
        }
      }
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
