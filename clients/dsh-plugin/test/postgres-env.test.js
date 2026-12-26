import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createPluginPostgresEnvironment,
  discoverPostgresEndpoint,
  getPluginPostgresConfig,
  pluginSchemaName,
  userDatabaseName,
} from '../src/local/postgres-env.js';
import { installBundledSkill } from '../src/resources/bundled-skill.js';

test('plugin postgres env dynamically switches DB when desktop user changes', async () => {
  let currentUser = '';
  const ensured = [];
  const pgEnv = createPluginPostgresEnvironment({
    env: {
      PGHOST: '127.0.0.1',
      PGPORT: '15435',
      PGUSER: 'postgres',
      AURIGA_PG_BIN: '/opt/pg/bin',
    },
    getCurrentUserId: () => currentUser,
    ensureDatabase: async (_ep, userId) => {
      ensured.push(userDatabaseName(userId));
      return { database: userDatabaseName(userId), created: true };
    },
  });

  // 1. Unauthenticated fallback -> u_local
  const guest = pgEnv.contributor.resolve({});
  assert.equal(guest.PGDATABASE, 'u_local');
  assert.equal(
    guest.AURIGA_PG_URL,
    'postgresql://postgres@127.0.0.1:15435/u_local',
  );
  assert.equal(guest.AURIGA_PG_BIN, '/opt/pg/bin');

  // 2. Login as user A -> u_usera
  currentUser = 'user-A';
  const a1 = pgEnv.contributor.resolve({});
  const a2 = pgEnv.contributor.resolve({});
  assert.equal(a1.PGDATABASE, 'u_usera');
  assert.equal(
    a2.AURIGA_PG_URL,
    'postgresql://postgres@127.0.0.1:15435/u_usera',
  );

  // 3. Switch to user B -> u_userb
  currentUser = '009527';
  const b1 = pgEnv.contributor.resolve({});
  assert.equal(b1.PGDATABASE, 'u_009527');
  assert.equal(
    b1.AURIGA_PG_URL,
    'postgresql://postgres@127.0.0.1:15435/u_009527',
  );

  // Wait microtasks for background ensure calls
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(ensured, ['u_local', 'u_usera', 'u_009527']);
});

test('discoverPostgresEndpoint falls back to <DSH_HOME>/auriga/pg.json', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'auriga-pg-discover-'));
  try {
    mkdirSync(path.join(home, 'auriga'), { recursive: true });
    writeFileSync(
      path.join(home, 'auriga', 'pg.json'),
      JSON.stringify({
        host: '127.0.0.1',
        port: 15499,
        user: 'postgres',
        binDir: '/runtime/postgres/bin',
        hasPgvector: true,
      }),
    );
    const ep = discoverPostgresEndpoint({ DSH_HOME: home });
    assert.equal(ep.port, 15499);
    assert.equal(ep.hasPgvector, true);
    assert.equal(ep.binDir, '/runtime/postgres/bin');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('pluginSchemaName handles plugin names consistently', () => {
  assert.equal(pluginSchemaName('dsh-ops-cron'), 'dsh_ops_cron');
  assert.equal(pluginSchemaName('@team/my.plugin'), 'team_my_plugin');
  assert.ok(pluginSchemaName('information_schema').startsWith('p_'));
});

test('cloud maintenance worker keeps u_maintenance instead of falling back to u_local', () => {
  const pgEnv = createPluginPostgresEnvironment({
    env: {
      PGHOST: '127.0.0.1',
      PGPORT: '15435',
      PGUSER: 'postgres',
      AURIGA_CLOUD_MEMBER: '0',
    },
    getCurrentUserId: () => '',
    ensureDatabase: async () => ({ database: 'u_maintenance', created: false }),
  });
  const resolved = pgEnv.contributor.resolve({});
  assert.equal(resolved.PGDATABASE, 'u_maintenance');
  assert.equal(
    resolved.AURIGA_PG_URL,
    'postgresql://postgres@127.0.0.1:15435/u_maintenance',
  );
});

test('cloud maintenance and exclusive tasks keep the main worker database', async () => {
  const instance = '8be53d47-a670-4082-95a8-9395a980ee79';
  const env = {
    PGHOST: '127.0.0.1',
    PGPORT: '15435',
    PGDATABASE: 'u_maintenance',
    AURIGA_PG_URL: 'postgresql://postgres@127.0.0.1:15435/u_maintenance',
    AURIGA_CLOUD_MEMBER: '0',
    AURIGA_CLOUD_OWNER: instance,
  };
  const ensured = [];
  let identity = instance;
  const pg = createPluginPostgresEnvironment({
    env,
    getCurrentUserId: () => identity,
    ensureDatabase: async (_endpoint, id) => {
      ensured.push(id);
      return { database: userDatabaseName(id), created: false };
    },
  });
  assert.equal((await pg.ensureForUser(identity)).database, env.PGDATABASE);
  for (identity of [instance, '', 'exclusive-employee']) {
    const task = pg.contributor.resolve({});
    assert.equal(task.PGDATABASE, env.PGDATABASE);
    assert.equal(task.AURIGA_PG_URL, env.AURIGA_PG_URL);
    assert.equal(pg.resolveForUser(identity).PGDATABASE, env.PGDATABASE);
    assert.equal(
      getPluginPostgresConfig('demo', { env, userId: identity }).database,
      env.PGDATABASE,
    );
  }
  assert.deepEqual(ensured, ['maintenance']);
  assert.deepEqual(pg.contributor.resolve({ signal: { aborted: true } }), {});
});

test('cloud shared tasks follow their worker even when a local identity is present', async () => {
  const owner = 'f5466e3a-8109-45f9-a027-8756455cf8aa';
  const database = 'u_f5466e3a810945f9a0278756455cf8aa';
  const env = {
    PGHOST: '127.0.0.1',
    PGPORT: '15435',
    PGDATABASE: database,
    AURIGA_PG_URL: 'postgresql://postgres@127.0.0.1:15435/' + database,
    AURIGA_CLOUD_MEMBER: '1',
    AURIGA_CLOUD_OWNER: owner,
  };
  const ensured = [];
  const pg = createPluginPostgresEnvironment({
    env,
    getCurrentUserId: () => 'unrelated-local-user',
    ensureDatabase: async (_endpoint, id) => {
      ensured.push(id);
      return { database: userDatabaseName(id), created: false };
    },
  });
  assert.equal((await pg.ensureForUser('local')).database, database);
  assert.equal(pg.contributor.resolve({}).AURIGA_PG_URL, env.AURIGA_PG_URL);
  assert.equal(pg.resolveForUser('maintenance').PGDATABASE, database);
  assert.equal(
    getPluginPostgresConfig('demo', { env, userId: 'local' }).database,
    database,
  );
  assert.deepEqual(ensured, [owner]);
});

test('cloud member without an owner never selects a different database', async () => {
  const env = {
    PGHOST: '127.0.0.1',
    PGPORT: '15435',
    AURIGA_CLOUD_MEMBER: '1',
    AURIGA_CLOUD_OWNER: ' ',
  };
  let attempts = 0;
  const pg = createPluginPostgresEnvironment({
    env,
    getCurrentUserId: () => 'employee',
    ensureDatabase: async () => {
      attempts += 1;
    },
  });
  assert.equal(await pg.ensureForUser('employee'), null);
  assert.deepEqual(pg.contributor.resolve({}), {});
  assert.equal(getPluginPostgresConfig('demo', { env }), null);
  assert.equal(attempts, 0);
});

test('getPluginPostgresConfig returns search_path URL and schema SQL for plugins', () => {
  assert.equal(getPluginPostgresConfig('my-plugin', { env: {} }), null);
  const cfg = getPluginPostgresConfig('@team/my-plugin', {
    env: {
      AURIGA_PG_URL: 'postgresql://postgres@127.0.0.1:15435/u_009527',
    },
  });
  assert.ok(cfg);
  assert.equal(cfg.database, 'u_009527');
  assert.equal(cfg.schema, 'team_my_plugin');
  assert.equal(cfg.baseUrl, 'postgresql://postgres@127.0.0.1:15435/u_009527');
  assert.equal(
    cfg.url,
    'postgresql://postgres@127.0.0.1:15435/u_009527?options=-c%20search_path%3Dteam_my_plugin%2Cpublic',
  );
  assert.equal(
    cfg.createSchemaSql,
    'CREATE SCHEMA IF NOT EXISTS "team_my_plugin";',
  );
  assert.equal(
    cfg.setSearchPathSql,
    'SET search_path TO "team_my_plugin", public;',
  );
});

test('bundled auriga-plugin-postgres skill registers cleanly', () => {
  const registered = [];
  const fakeCtx = {
    inject(deps, cb) {
      assert.deepEqual(deps, ['skills']);
      cb({
        skills: {
          register(skill) {
            registered.push(skill);
          },
        },
      });
    },
  };
  installBundledSkill(fakeCtx, 'auriga-plugin-postgres');
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'auriga-plugin-postgres');
  assert.match(registered[0].content, /AURIGA_PG_URL/);
  assert.match(registered[0].content, /getPluginPostgresConfig/);
});
