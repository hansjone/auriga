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
