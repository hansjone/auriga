#!/usr/bin/env node
/**
 * Zero-dependency companion CLI (`auriga-pg`) inside Cloud DSH containers:
 *   auriga-pg <status|url|ensure|schemas|sql|psql|dump|restore> [--user <id>] [args...]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CLOUD_PG_HOST,
  DEFAULT_CLOUD_PG_USER,
  buildRedactedCloudPostgresUrl,
  cloudPgQueryWithMeta,
  cloudPostgresEnvForUser,
  cloudUserDatabaseName,
  ensureCloudUserDatabase,
  resolveCloudPostgresBinaries,
  runtimeExecEnv,
} from './postgres.mjs';

function readState(stateFile) {
  if (!existsSync(stateFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (parsed && Number.isInteger(parsed.port) && parsed.port > 0) {
      return parsed;
    }
  } catch {
    // Ignore malformed state file.
  }
  return null;
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function isLoopbackHost(host) {
  return (
    !host || host === '127.0.0.1' || host === 'localhost' || host === '::1'
  );
}

function parseUrlEndpoint(rawUrl, env) {
  try {
    const parsed = new URL(rawUrl);
    return {
      host: parsed.hostname || DEFAULT_CLOUD_PG_HOST,
      port: Number.parseInt(parsed.port || '65432', 10),
      user: parsed.username
        ? decodeURIComponent(parsed.username)
        : DEFAULT_CLOUD_PG_USER,
      password: parsed.password
        ? decodeURIComponent(parsed.password)
        : env.PGPASSWORD || '',
      binDir: env.AURIGA_PG_BIN || '',
      hasPgvector: false,
    };
  } catch {
    return null;
  }
}

export function resolveEndpoint(
  env = process.env,
  { checkAlive = isAlive } = {},
) {
  // Align with startCloudPostgres: explicit external sidecar takes precedence over
  // any stale /home/dsh/pg.json left on the persistent volume.
  if (env.AURIGA_CLOUD_PG_HOST) {
    return {
      info: {
        mode: 'external',
        host: env.AURIGA_CLOUD_PG_HOST,
        port: Number.parseInt(env.AURIGA_CLOUD_PG_PORT || '5432', 10) || 5432,
        user: env.AURIGA_CLOUD_PG_USER || DEFAULT_CLOUD_PG_USER,
        password: env.AURIGA_CLOUD_PG_PASSWORD || '',
        binDir: env.AURIGA_PG_BIN || '',
        hasPgvector: env.AURIGA_CLOUD_PG_VECTOR === '1',
      },
      running: true,
    };
  }

  const urlInfo = env.AURIGA_PG_URL
    ? parseUrlEndpoint(env.AURIGA_PG_URL, env)
    : null;
  if (urlInfo && !isLoopbackHost(urlInfo.host)) {
    return { info: { mode: 'external', ...urlInfo }, running: true };
  }

  const stateFile = env.AURIGA_PG_STATE || '/home/dsh/pg.json';
  const state = readState(stateFile);
  if (state) {
    const running = state.mode === 'external' ? true : checkAlive(state.pid);
    if (running) return { info: state, running: true };
    if (urlInfo) return { info: urlInfo, running: true };
    return { info: state, running: false };
  }

  if (urlInfo) {
    return { info: urlInfo, running: true };
  }
  return { info: null, running: false };
}

export function parseCliArgs(argv, env = process.env) {
  let user = '';
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--user' && argv[i + 1] !== undefined) {
      user = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    } else {
      positional.push(argv[i]);
    }
  }
  const envDb =
    env.PGDATABASE && env.PGDATABASE !== DEFAULT_CLOUD_PG_USER
      ? env.PGDATABASE
      : '';
  return {
    action: positional[0] || 'status',
    user: user || envDb || env.AURIGA_CLOUD_OWNER || '',
    extraArgs: positional.slice(1),
  };
}

export function buildCloudToolEnv(runtime, info, user, baseEnv = process.env) {
  const execBase = runtime ? runtimeExecEnv(runtime, baseEnv) : { ...baseEnv };
  return {
    ...execBase,
    ...cloudPostgresEnvForUser(info, user),
  };
}

export async function runCloudPgCli(
  argv = process.argv.slice(2),
  { env = process.env, checkAlive = isAlive } = {},
) {
  const { action, user, extraArgs } = parseCliArgs(argv, env);
  const runtime = resolveCloudPostgresBinaries(env);
  const { info, running } = resolveEndpoint(env, { checkAlive });
  const dbName = cloudUserDatabaseName(user);

  if (action === 'status') {
    return {
      json: {
        bundled: Boolean(runtime),
        running,
        authenticated: Boolean(info?.password),
        host: info?.host ?? null,
        port: info?.port ?? null,
        user: info?.user ?? DEFAULT_CLOUD_PG_USER,
        pid: running ? (info?.pid ?? null) : null,
        database: dbName,
        url: running && info ? buildRedactedCloudPostgresUrl(info, user) : null,
      },
    };
  }

  if (!info || !running) {
    throw new Error('云端内置 PostgreSQL 未运行');
  }

  if (action === 'url') {
    await ensureCloudUserDatabase(runtime?.psql ?? null, info, user, { env });
    return {
      json: {
        database: dbName,
        running: true,
        url: cloudPostgresEnvForUser(info, user).AURIGA_PG_URL,
      },
    };
  }

  if (action === 'ensure') {
    const res = await ensureCloudUserDatabase(
      runtime?.psql ?? null,
      info,
      user,
      { env },
    );
    return {
      json: {
        ...res,
        url: buildRedactedCloudPostgresUrl(info, user),
      },
    };
  }

  if (action === 'schemas') {
    await ensureCloudUserDatabase(runtime?.psql ?? null, info, user, { env });
    const { rows } = await cloudPgQueryWithMeta({
      host: info.host,
      port: info.port,
      user: info.user,
      password: info.password || '',
      database: dbName,
      sql: "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' ORDER BY nspname;",
    });
    return {
      json: {
        database: dbName,
        schemas: rows.map((r) => r[0]).filter(Boolean),
      },
    };
  }

  if (action === 'sql') {
    const query = extraArgs.join(' ').trim();
    if (!query) throw new Error('pg sql requires a SQL query argument');
    await ensureCloudUserDatabase(runtime?.psql ?? null, info, user, { env });
    const { columns, rows } = await cloudPgQueryWithMeta({
      host: info.host,
      port: info.port,
      user: info.user,
      password: info.password || '',
      database: dbName,
      sql: query,
    });
    return { json: { database: dbName, columns, rows } };
  }

  if (action === 'psql' || action === 'dump' || action === 'restore') {
    await ensureCloudUserDatabase(runtime?.psql ?? null, info, user, { env });
    const binName =
      action === 'psql' ? 'psql' : action === 'dump' ? 'pg_dump' : 'pg_restore';
    const binDir = info.binDir || runtime?.binDir || '';
    const candidate = binDir ? path.join(binDir, binName) : '';
    const tool =
      candidate && existsSync(candidate)
        ? candidate
        : existsSync(`/usr/bin/${binName}`)
          ? `/usr/bin/${binName}`
          : null;
    if (!tool) throw new Error(`内置 PostgreSQL 缺少 ${binName} 工具`);
    const toolEnv = buildCloudToolEnv(runtime, info, user, env);
    const res = spawnSync(tool, extraArgs, { env: toolEnv, stdio: 'inherit' });
    return { exitCode: res.status ?? 1 };
  }

  throw new Error(`unknown pg action: ${action}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runCloudPgCli()
    .then((result) => {
      if (result.json !== undefined) console.log(JSON.stringify(result.json));
      else process.exitCode = result.exitCode ?? 0;
    })
    .catch((error) => {
      console.error(error?.message || String(error));
      process.exit(1);
    });
}
