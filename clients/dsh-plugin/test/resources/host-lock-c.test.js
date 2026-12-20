import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  existsSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireHostLock,
  desktopHostBootId,
  durableJson,
} from '../../src/resources/host-lock.js';

/** @param {string} home @param {object} owner */
function plantOwner(home, owner) {
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify(owner) + '\n');
  return lockDir;
}

test('only the direct IPC child accepts the supervisor Windows boot sample', () => {
  const key = 'AURIGA_DESKTOP_HOST_BOOT_ID';
  const sample = '2026-12-02T11:34:38.7948100Z';
  const env = { [key]: sample, AURIGA_DESKTOP_AUTH_OWNER_PID: '42' };
  assert.equal(desktopHostBootId(env, 42, true), sample);
  assert.equal(desktopHostBootId(env, 42, false), undefined);
  assert.equal(desktopHostBootId(env, 43, true), undefined);
  assert.equal(
    desktopHostBootId({ ...env, [key]: 'invalid' }, 42, true),
    undefined,
  );
});
test('C only acquires a new directory and leaves incomplete, contended and expired locks for E', (t) => {
  const home = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-clock-c-')),
  );
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let mono = 1000;
  const time = () => ({
    bootId: '2026-11-12T00:00:00.000Z',
    monotonicMillis: mono,
  });
  const lock = acquireHostLock(home, 'C', time),
    path = join(home, 'auriga/guardian/host.lock.d');
  const owner = JSON.parse(readFileSync(join(path, 'owner.json'), 'utf8'));
  assert.equal(owner.role, 'C');
  assert.equal(owner.bootId, time().bootId);
  assert.equal(owner.monotonicMillis, mono);
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
  assert.equal(
    JSON.parse(readFileSync(join(path, 'owner.json'), 'utf8')).lockId,
    owner.lockId,
  );
  lock.release();
  mkdirSync(path);
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
  assert.ok(existsSync(path));
  rmdirSync(path);
  const expired = acquireHostLock(home, 'C', time);
  mono = 31001;
  assert.throws(() => expired.check(), /expired/);
  assert.throws(() => expired.release(), /expired/);
  assert.ok(existsSync(path));
});

test('acquireHostLock auto-reclaims boot-changed, dead+expired C, and aged orphan dirs', (t) => {
  const home = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-clock-c-reclaim-')),
  );
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const bootB = '2026-12-06T01:00:00.0000000Z';
  const baseOwner = {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000aa',
    role: 'C',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: 1000,
    leaseDurationMillis: 30000,
  };

  plantOwner(home, baseOwner);
  const afterBoot = acquireHostLock(home, 'C', () => ({
    bootId: bootB,
    monotonicMillis: 5000,
  }));
  assert.equal(afterBoot.owner.role, 'C');
  assert.equal(afterBoot.owner.bootId, bootB);
  afterBoot.release();

  plantOwner(home, {
    ...baseOwner,
    lockId: '00000000-0000-4000-8000-0000000000bb',
  });
  const afterDead = acquireHostLock(home, 'C', () => ({
    bootId: bootA,
    monotonicMillis: 50000,
  }));
  assert.notEqual(afterDead.owner.lockId, baseOwner.lockId);
  afterDead.release();

  const orphan = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(orphan, { recursive: true });
  const aged = new Date(Date.now() - 61000);
  utimesSync(orphan, aged, aged);
  const afterOrphan = acquireHostLock(home, 'C', () => ({
    bootId: bootA,
    monotonicMillis: 1000,
  }));
  assert.ok(existsSync(join(orphan, 'owner.json')));
  afterOrphan.release();
});

test('reclaim clears durable owner tmp leftovers on aged orphan dirs', (t) => {
  const home = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-clock-c-tmp-')),
  );
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const orphan = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(orphan, { recursive: true });
  writeFileSync(
    join(orphan, 'owner.json.00000000-0000-4000-8000-0000000000fe.tmp'),
    '{partial\n',
  );
  const aged = new Date(Date.now() - 61000);
  utimesSync(orphan, aged, aged);
  const lock = acquireHostLock(home, 'C', () => ({
    bootId: '2026-12-06T00:00:00.0000000Z',
    monotonicMillis: 1000,
  }));
  assert.ok(existsSync(join(orphan, 'owner.json')));
  lock.release();
});

test('acquireHostLock still refuses live, unexpired, fresh-orphan, and same-boot E locks', (t) => {
  const home = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-clock-c-refuse-')),
  );
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bootA = '2026-12-06T00:00:00.0000000Z';
  let mono = 1000;
  const time = () => ({ bootId: bootA, monotonicMillis: mono });

  const live = acquireHostLock(home, 'C', time);
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
  live.release();

  plantOwner(home, {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000cc',
    role: 'C',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: mono,
    leaseDurationMillis: 30000,
  });
  mono = 5000; // dead pid but lease still valid
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
  rmSync(join(home, 'auriga', 'guardian', 'host.lock.d'), {
    recursive: true,
    force: true,
  });

  const fresh = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(fresh, { recursive: true });
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
  rmdirSync(fresh);

  plantOwner(home, {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000dd',
    role: 'E',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: 1000,
    leaseDurationMillis: 30000,
  });
  mono = 50000;
  assert.throws(() => acquireHostLock(home, 'C', time), {
    code: 'EEXIST',
    hostLockOccupied: true,
  });
});

test('acquireHostLock cleans empty host.lock.d when owner persistence fails before landing', (t) => {
  const home = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-clock-c-cleanup-')),
  );
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(
    () =>
      acquireHostLock(home, 'C', () => ({
        bootId: /** @type {any} */ (cyclic),
        monotonicMillis: 1000,
      })),
    /lock owner persistence failed; empty lock directory cleaned/,
  );
  assert.equal(existsSync(lockDir), false);
  const lock = acquireHostLock(home, 'C', () => ({
    bootId: '2026-12-06T00:00:00.0000000Z',
    monotonicMillis: 1000,
  }));
  assert.ok(existsSync(join(lockDir, 'owner.json')));
  lock.release();
  assert.equal(existsSync(lockDir), false);
});

test(
  'Windows durably creates and replaces JSON with long Unicode paths',
  { skip: process.platform !== 'win32' },
  (t) => {
    const home = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'auriga-long-commit-')),
    );
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const parent = join(home, '中文 data', 'x'.repeat(100));
    mkdirSync(parent, { recursive: true });
    for (const length of [245, 300]) {
      const file = join(
        parent,
        '测' + 'a'.repeat(length - parent.length - 7) + '.json',
      );
      assert.equal(file.length, length);
      durableJson(file, { revision: 1 });
      durableJson(file, { revision: 2 });
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { revision: 2 });
    }
  },
);
