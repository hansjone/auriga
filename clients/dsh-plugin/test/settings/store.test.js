import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeOrigin,
  probe,
  createSettingsStore,
} from '../../src/settings/store.js';
import {
  createNetworkPreferences,
  cloudPreferenceOwner,
} from '../../src/settings/network-preferences.js';

test('network profile updates persist separately and reject stale saves or system address edits', async () => {
  const directory = await mkdtemp(
    join(tmpdir(), 'auriga-network-preferences-'),
  );
  try {
    const store = createNetworkPreferences(directory, () => 'owner');
    const original = await store.load();
    const { receiveMessages, ...old } = original.preferences;
    assert.equal(receiveMessages, false);
    await writeFile(
      join(directory, 'network-preferences.json'),
      JSON.stringify({
        revision: 'old',
        preferences: { ...old, acceptNewConversations: true },
      }),
    );
    const restored = await store.load();
    assert.equal(restored.preferences.receiveMessages, false);
    const first = await store.save({
      revision: restored.revision,
      receiveConsent: restored.receiveConsent,
      preferences: {
        ...restored.preferences,
        receiveMessages: true,
        displayName: ' 总部 ',
        preset: 'standard',
      },
    });
    assert.equal(first.preferences.displayName, '总部');
    assert.notEqual(first.revision, original.revision);
    await assert.rejects(
      store.save({
        revision: original.revision,
        preferences: original.preferences,
      }),
      /networkPreferencesConflict/,
    );
    await assert.rejects(
      store.save({
        revision: first.revision,
        preferences: { ...first.preferences, systemAddress: 'aur1:1.1.0' },
      }),
      /invalidSettings/,
    );
    assert.deepEqual(
      await createNetworkPreferences(directory, () => 'owner').load(),
      first,
    );
    const metadata = await store.save({
      revision: first.revision,
      preferences: { ...first.preferences, description: '简介' },
    });
    assert.equal(metadata.receiveRevision, first.receiveRevision);
    const closed = await store.save({
      revision: metadata.revision,
      preferences: { ...metadata.preferences, receiveMessages: false },
    });
    const reopened = await store.save({
      revision: closed.revision,
      receiveConsent: closed.receiveConsent,
      preferences: { ...closed.preferences, receiveMessages: true },
    });
    assert.notEqual(closed.receiveRevision, first.receiveRevision);
    assert.notEqual(reopened.receiveRevision, first.receiveRevision);
    assert.notEqual(reopened.receiveRevision, closed.receiveRevision);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('platform changes invalidate credentials before persistence and publish after persistence; failed invalidation preserves saved values', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-order-'));
  try {
    const store = await createSettingsStore(dir, 'https://old.example.com');
    const events = [];
    let reject = true;
    const unsubscribe = store.subscribe(
      async (next) => {
        assert.equal(
          (await createSettingsStore(dir)).snapshot().platformOrigin,
          next.platformOrigin,
        );
        events.push('applied');
      },
      async () => {
        assert.equal(
          store.snapshot().platformOrigin,
          'https://old.example.com',
        );
        events.push('invalidated');
        if (reject) throw new Error('tombstone failed');
      },
    );
    const next = {
      platformOrigin: 'https://new.example.com',
      deployment: 'local',
    };
    await assert.rejects(store.save(next), /tombstone failed/);
    assert.equal(store.snapshot().platformOrigin, 'https://old.example.com');
    reject = false;
    await store.save(next);
    assert.deepEqual(events, ['invalidated', 'invalidated', 'applied']);
    unsubscribe();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('settings accepts HTTPS and explicit local HTTP origins only', () => {
  for (const value of [
    'https://example.com',
    'http://localhost:3000',
    'http://[::1]',
  ])
    assert.equal(normalizeOrigin(value), new URL(value).origin);
  assert.equal(normalizeOrigin('http://10.0.0.1'), 'http://10.0.0.1'); // gitleaks:allow
  for (const value of [
    'http://example.com',
    'http://192.0.2.10',
    'ftp://example.com',
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com/?x=1',
    'https://example.com/#x',
    'http://10.example.com',
    'http://0x7f000001',
    'http://127.1',
    'http://[::ffff:127.0.0.1]',
  ])
    assert.throws(() => normalizeOrigin(value));
});

test('connection probe separates missing authentication from transport and HTTP errors', async () => {
  const origin = 'https://test.invalid';
  for (const [failure, expected] of [
    [{ code: 'common.unauthenticated' }, { reason: 'loginRequired' }],
    [
      { code: 'common.unauthenticated', status: 401 },
      { reason: 'http', status: 401 },
    ],
    [{ code: 'common.unavailable' }, { reason: 'network' }],
    [{ code: 'ECONNRESET' }, { reason: 'network' }],
    [{ name: 'TimeoutError' }, { reason: 'timeout' }],
  ]) {
    const fail = () => {
      throw Object.assign(new Error('private detail'), failure);
    };
    for (const connection of [
      { origin, probeProvider: fail },
      { origin, broker: { call: fail } },
    ]) {
      assert.deepEqual(await probe(origin, connection), {
        reachable: false,
        ...expected,
      });
    }
  }
});

test('connection probe uses only the fixed current-shell operation and classifies failures', async () => {
  const origin = 'https://example.com';
  let calls = 0;
  const connection = (work) => ({
    origin,
    broker: {
      call: async (operation, input) => {
        calls++;
        assert.equal(operation, 'provider_diagnostic');
        assert.deepEqual(input, {});
        return work();
      },
    },
  });
  assert.deepEqual(await probe(origin), {
    reachable: false,
    reason: 'unavailable',
  });
  assert.deepEqual(
    await probe(
      'https://other.example.com',
      connection(() => assert.fail('foreign installation')),
    ),
    { reachable: false, reason: 'unavailable' },
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await probe(
      origin,
      connection(() => ({ statusCode: 200, body: { available: true } })),
    ),
    { reachable: true },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => ({ statusCode: 200, body: { available: false } })),
    ),
    { reachable: true },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => ({ statusCode: 401 })),
    ),
    { reachable: false, reason: 'http', status: 401 },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => {
        throw Object.assign(new Error(), { status: 403 });
      }),
    ),
    { reachable: false, reason: 'http', status: 403 },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => {
        throw new Error('private');
      }),
    ),
    { reachable: false, reason: 'network' },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => ({ statusCode: 200, body: {} })),
    ),
    { reachable: false, reason: 'invalidPlatform' },
  );
  assert.deepEqual(
    await probe(
      origin,
      connection(() => {
        throw Object.assign(new Error(), { name: 'TimeoutError' });
      }),
    ),
    { reachable: false, reason: 'timeout' },
  );
});

test('settings persist address and deployment across reopen, rejecting invalid writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-settings-'));
  try {
    const store = await createSettingsStore(dir);
    assert.equal(store.snapshot().deployment, 'cloud');
    await store.save({
      platformOrigin: 'https://example.com',
      deployment: 'local',
    });
    const reopened = await createSettingsStore(dir);
    assert.deepEqual(reopened.snapshot(), store.snapshot());
    await assert.rejects(
      store.save({ platformOrigin: 'http://example.com', deployment: 'local' }),
    );
    await assert.rejects(
      store.save({
        platformOrigin: 'https://example.com',
        deployment: 'other',
      }),
    );
    assert.equal(store.snapshot().deployment, 'local');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('旧版开启记录升级后须主动重开，授权绑定当前账号设备且不会被旧前端继承', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-remote-opt-in-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let owner = 'member-1-device-1';
  const store = createNetworkPreferences(dir, () => owner);
  const original = await store.load();
  const path = join(dir, 'network-preferences.json');
  const old = {
    revision: 'old',
    receiveRevision: 'was-enabled',
    preferences: {
      ...original.preferences,
      receiveMessages: true,
      workspace: 'project',
    },
  };
  await writeFile(path, JSON.stringify(old));
  const migrated = await store.load();
  assert.equal(migrated.preferences.receiveMessages, false);
  assert.equal(migrated.preferences.workspace, 'project');
  assert.notEqual(migrated.receiveRevision, 'was-enabled');
  await assert.rejects(
    store.save({ revision: old.revision, preferences: old.preferences }),
    /networkPreferencesConflict/,
  );
  const metadata = await store.save({
    revision: old.revision,
    preferences: { ...migrated.preferences, preset: 'preset' },
  });
  assert.equal(metadata.preferences.receiveMessages, false);
  const grant = {
    revision: metadata.revision,
    preferences: { ...metadata.preferences, receiveMessages: true },
    receiveConsent: metadata.receiveConsent,
  };
  owner = 'member-2-device-1';
  await assert.rejects(store.save(grant), /networkPreferencesConflict/);
  owner = undefined;
  await assert.rejects(store.save(grant), /networkPreferencesConflict/);
  owner = 'member-1-device-1';
  const saved = await store.save(grant);
  assert.ok(saved.consentSince > 0);
  assert.equal(saved.preferences.receiveMessages, true);
  assert.notEqual(saved.receiveRevision, old.receiveRevision);
  assert.deepEqual(await store.load(), saved);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(stored.preferences.receiveMessages, false);
  assert.equal(JSON.stringify(stored).includes(owner), false);
  await writeFile(
    path,
    JSON.stringify({ ...stored, receiveRevision: 'replayed' }),
  );
  assert.equal((await store.load()).preferences.receiveMessages, false);
  await writeFile(path, JSON.stringify(stored));
  for (owner of ['member-2-device-1', 'member-1-device-2', undefined]) {
    const other = await store.load();
    assert.equal(other.preferences.receiveMessages, false);
    assert.equal(other.consentSince, undefined);
  }
  owner = 'member-1-device-1';
  assert.equal((await store.load()).preferences.receiveMessages, true);
  stored.remoteAgent.version = 2;
  await writeFile(path, JSON.stringify(stored));
  assert.equal((await store.load()).preferences.receiveMessages, false);
});
test('desktop node preferences preserve an explicit legacy grant once, isolate other nodes and keep a later opt-out', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-stable-owner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = createNetworkPreferences(dir, () => 'original-device');
  const empty = await legacy.load();
  const first = await legacy.save(
    {
      revision: empty.revision,
      receiveConsent: empty.receiveConsent,
      preferences: {
        ...empty.preferences,
        capabilities: 'reports',
        receiveMessages: true,
      },
    },
    legacy.formRevision(empty),
  );
  const a = 'desktop-node-' + 'a'.repeat(64);
  const b = 'desktop-node-' + 'b'.repeat(64);
  let owner = a;
  const prefs = createNetworkPreferences(dir, () => owner);
  const oldFile = join(dir, 'network-preferences.json');
  const raw = await readFile(oldFile, 'utf8');
  await prefs.migrateDesktop('another-device');
  assert.equal(await readFile(oldFile, 'utf8'), raw);
  await prefs.migrateDesktop('original-device');
  assert.equal((await legacy.load()).preferences.receiveMessages, false);
  assert.equal((await legacy.load()).preferences.capabilities, '');
  assert.notEqual((await legacy.load()).revision, first.revision);
  const saved = await prefs.load();
  assert.equal(saved.preferences.receiveMessages, true);
  assert.equal(saved.preferences.capabilities, 'reports');
  assert.equal(saved.consentSince, first.consentSince);
  assert.equal(saved.receiveRevision, first.receiveRevision);
  assert.notEqual(saved.receiveConsent, first.receiveConsent);
  const stale = prefs.formRevision(saved);
  owner = b;
  await prefs.migrateDesktop('another-device');
  const fresh = await prefs.load();
  assert.equal(fresh.preferences.receiveMessages, false);
  assert.equal(fresh.preferences.capabilities, '');
  await assert.rejects(
    prefs.save(
      { revision: saved.revision, preferences: saved.preferences },
      stale,
    ),
    /networkPreferencesConflict/,
  );
  await prefs.save(
    {
      revision: fresh.revision,
      preferences: { ...fresh.preferences, capabilities: 'review' },
    },
    prefs.formRevision(fresh),
  );
  owner = a;
  assert.deepEqual(await prefs.load(), saved);
  await prefs.save(
    {
      revision: saved.revision,
      preferences: { ...saved.preferences, receiveMessages: false },
    },
    stale,
  );
  // Also clean up an older migration that left a live grant on disk.
  await writeFile(oldFile, raw);
  await prefs.migrateDesktop('original-device');
  assert.equal((await legacy.load()).preferences.receiveMessages, false);
  assert.equal((await prefs.load()).preferences.receiveMessages, false);
  await rm(join(dir, a + '.json'));
  await prefs.migrateDesktop('original-device');
  assert.equal((await prefs.load()).preferences.receiveMessages, false);
  assert.equal((await prefs.load()).preferences.capabilities, '');
  owner = undefined;
  assert.equal((await prefs.load()).receiveConsent, null);
  owner = b;
  assert.equal((await prefs.load()).preferences.capabilities, 'review');
});

test('desktop settings refuse offline forms and ignore unowned records', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-offline-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = createNetworkPreferences(dir);
  const empty = await legacy.load();
  const unowned = await legacy.save({
    revision: empty.revision,
    preferences: { ...empty.preferences, workspace: 'private' },
  });
  const raw = await readFile(join(dir, 'network-preferences.json'), 'utf8');
  let owner;
  const desktop = createNetworkPreferences(dir, () => owner, true);
  await assert.rejects(desktop.load(), /networkPreferencesUnavailable/);
  await assert.rejects(
    desktop.save({
      revision: unowned.revision,
      preferences: unowned.preferences,
    }),
    /networkPreferencesUnavailable/,
  );
  owner = 'desktop-node-' + 'a'.repeat(64);
  await desktop.migrateDesktop('another-device');
  const current = await desktop.load();
  assert.equal(current.preferences.workspace, '');
  const form = desktop.formRevision(current);
  owner = undefined;
  await assert.rejects(
    desktop.save(
      { revision: current.revision, preferences: current.preferences },
      form,
    ),
    /networkPreferencesUnavailable/,
  );
  assert.equal(
    await readFile(join(dir, 'network-preferences.json'), 'utf8'),
    raw,
  );
});

test('cloud receive consent follows only the same device and system address', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'auriga-cloud-prefs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let owner = cloudPreferenceOwner('device-a', 'address-a');
  const store = createNetworkPreferences(dir, () => owner, true);
  const old = await store.load();
  assert.equal(old.preferences.receiveMessages, false);
  await store.save({
    revision: old.revision,
    receiveConsent: old.receiveConsent,
    preferences: { ...old.preferences, receiveMessages: true },
  });
  owner = cloudPreferenceOwner('device-b', 'address-a');
  assert.equal((await store.load()).preferences.receiveMessages, false);
  owner = cloudPreferenceOwner('device-a', 'address-b');
  assert.equal((await store.load()).preferences.receiveMessages, false);
  owner = cloudPreferenceOwner('device-a', 'address-a');
  assert.equal((await store.load()).preferences.receiveMessages, true);
});
