import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  acquireHostLock,
  inspectHostLock,
  reclaimStaleHostLock,
} from '../runtime/host-lock.mjs';
import { tempBase } from './helpers.mjs';

/** @param {string} home @param {object} owner */
function plantOwner(home, owner) {
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify(owner) + '\n');
  return lockDir;
}

test('acquireHostLock auto-reclaims boot-changed, dead+expired E/C, and aged orphan dirs', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const bootB = '2026-12-06T01:00:00.0000000Z';
  const base = {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000e1',
    role: 'E',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: 1000,
    leaseDurationMillis: 30000,
  };

  plantOwner(home, base);
  const afterBoot = acquireHostLock(home, 'E', () => ({
    bootId: bootB,
    monotonicMillis: 5000,
  }));
  assert.equal(afterBoot.owner.role, 'E');
  assert.equal(afterBoot.owner.bootId, bootB);
  afterBoot.release();

  plantOwner(home, {
    ...base,
    lockId: '00000000-0000-4000-8000-0000000000e2',
    role: 'E',
  });
  const afterDeadE = acquireHostLock(home, 'E', () => ({
    bootId: bootA,
    monotonicMillis: 50000,
  }));
  assert.notEqual(afterDeadE.owner.lockId, base.lockId);
  afterDeadE.release();

  plantOwner(home, {
    ...base,
    lockId: '00000000-0000-4000-8000-0000000000c1',
    role: 'C',
  });
  const afterDeadC = acquireHostLock(home, 'E', () => ({
    bootId: bootA,
    monotonicMillis: 50000,
  }));
  assert.equal(afterDeadC.owner.role, 'E');
  afterDeadC.release();

  const orphan = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(orphan, { recursive: true });
  const aged = new Date(Date.now() - 61000);
  utimesSync(orphan, aged, aged);
  const afterOrphan = acquireHostLock(home, 'E', () => ({
    bootId: bootA,
    monotonicMillis: 1000,
  }));
  assert.ok(existsSync(join(orphan, 'owner.json')));
  assert.equal(
    JSON.parse(readFileSync(join(orphan, 'owner.json'), 'utf8')).role,
    'E',
  );
  afterOrphan.release();
});

test('reclaim clears durable owner tmp leftovers and refuses fresh mtime orphans', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, 'owner.json.00000000-0000-4000-8000-0000000000ff.tmp'),
    '{partial\n',
  );
  const aged = new Date(Date.now() - 61000);
  utimesSync(lockDir, aged, aged);
  const afterTmp = acquireHostLock(home, 'E', () => ({
    bootId: bootA,
    monotonicMillis: 1000,
  }));
  assert.ok(existsSync(join(lockDir, 'owner.json')));
  afterTmp.release();

  mkdirSync(lockDir, { recursive: true });
  assert.throws(
    () =>
      acquireHostLock(home, 'E', () => ({
        bootId: bootA,
        monotonicMillis: 1000,
      })),
    { code: 'EEXIST' },
  );
});

test('corrupt owner with illegal lease is treated as corrupt, not early-expired', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  plantOwner(home, {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000e9',
    role: 'E',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: 1000,
    leaseDurationMillis: 1,
  });
  const status = inspectHostLock(home, () => ({
    bootId: bootA,
    monotonicMillis: 1005,
  }));
  assert.equal(status.corrupt, true);
  assert.equal(status.stale, false);
});

test('unknown reclaim contents are restored intact and never destroyed', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  const ownerBody =
    JSON.stringify({
      schemaVersion: 1,
      lockId: '00000000-0000-4000-8000-0000000000e8',
      role: 'E',
      pid: 999999,
      processStartedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
      bootId: bootA,
      monotonicMillis: 1000,
      leaseDurationMillis: 30000,
    }) + '\n';
  const tmpName = 'owner.json.00000000-0000-4000-8000-0000000000aa.tmp';
  writeFileSync(join(lockDir, 'owner.json'), ownerBody);
  writeFileSync(join(lockDir, tmpName), '{partial\n');
  writeFileSync(join(lockDir, 'unexpected.bin'), 'x');
  mkdirSync(join(lockDir, 'nested.dir'));
  const aged = new Date(Date.now() - 61000);
  utimesSync(lockDir, aged, aged);
  assert.throws(
    () =>
      reclaimStaleHostLock(home, () => ({
        bootId: bootA,
        monotonicMillis: 50000,
      })),
    /unknown host lock reclaim contents/,
  );
  assert.equal(readFileSync(join(lockDir, 'owner.json'), 'utf8'), ownerBody);
  assert.equal(readFileSync(join(lockDir, tmpName), 'utf8'), '{partial\n');
  assert.equal(readFileSync(join(lockDir, 'unexpected.bin'), 'utf8'), 'x');
  assert.ok(existsSync(join(lockDir, 'nested.dir')));
});

test('gate serializes concurrent reclaim/acquire on an aged orphan', async (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  const aged = new Date(Date.now() - 61000);
  utimesSync(lockDir, aged, aged);
  const time = () => ({ bootId: bootA, monotonicMillis: 1000 });
  const results = await Promise.allSettled([
    Promise.resolve().then(() => acquireHostLock(home, 'E', time)),
    Promise.resolve().then(() => acquireHostLock(home, 'E', time)),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const fail = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(fail.length, 1);
  assert.equal(fail[0].reason?.code, 'EEXIST');
  ok[0].value.release();
});

test('truncated or invalid gate holders stay occupied on the acquire path', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const guardian = join(home, 'auriga', 'guardian');
  mkdirSync(guardian, { recursive: true });
  const aged = new Date(Date.now() - 61000);
  const lockDir = join(guardian, 'host.lock.d');
  mkdirSync(lockDir);
  utimesSync(lockDir, aged, aged);

  for (const body of [
    '',
    'not-a-uuid\n1\n',
    // Valid UUID + PID digits but missing the required trailing newline.
    '00000000-0000-4000-8000-0000000000aa\n999999999',
    '00000000-0000-4000-8000-0000000000aa\n999999999\nextra\n',
  ]) {
    const gate = join(guardian, 'host.lock.gate.d');
    mkdirSync(gate);
    writeFileSync(join(gate, 'holder'), body);
    utimesSync(gate, aged, aged);
    utimesSync(join(gate, 'holder'), aged, aged);
    assert.throws(
      () =>
        acquireHostLock(home, 'E', () => ({
          bootId: bootA,
          monotonicMillis: 1000,
        })),
      { code: 'EEXIST' },
    );
    assert.equal(readFileSync(join(gate, 'holder'), 'utf8'), body);
    rmSync(gate, { recursive: true, force: true });
  }
});

test('empty aged gate is left alone so mkdir/write holder cannot be cleared mid-create', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const gate = join(home, 'auriga', 'guardian', 'host.lock.gate.d');
  mkdirSync(join(home, 'auriga', 'guardian'), { recursive: true });
  mkdirSync(gate);
  const aged = new Date(Date.now() - 61000);
  utimesSync(gate, aged, aged);
  // A reclaimable orphan would succeed if the empty gate were wiped.
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir);
  utimesSync(lockDir, aged, aged);
  assert.throws(
    () =>
      acquireHostLock(home, 'E', () => ({
        bootId: bootA,
        monotonicMillis: 1000,
      })),
    { code: 'EEXIST' },
  );
  assert.ok(existsSync(gate));
  assert.equal(readdirSync(gate).length, 0);
  assert.ok(existsSync(lockDir));
});

test('child processes: only one acquires after reclaiming aged orphan', async (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  const lockDir = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(lockDir, { recursive: true });
  const aged = new Date(Date.now() - 61000);
  utimesSync(lockDir, aged, aged);
  // Abandoned gate leftover (dead pid) cleared in place under reclaiming marker.
  const gate = join(home, 'auriga', 'guardian', 'host.lock.gate.d');
  mkdirSync(gate, { recursive: true });
  writeFileSync(
    join(gate, 'holder'),
    '00000000-0000-4000-8000-00000000dead\n999999999\n',
  );
  utimesSync(gate, aged, aged);
  utimesSync(join(gate, 'holder'), aged, aged);

  const lockModule = new URL('../runtime/host-lock.mjs', import.meta.url).href;
  const run = () =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
          import { acquireHostLock } from ${JSON.stringify(lockModule)};
          const time = () => ({ bootId: ${JSON.stringify(bootA)}, monotonicMillis: 1000 });
          try {
            const lock = acquireHostLock(${JSON.stringify(home)}, 'E', time);
            process.stdout.write('OK:' + lock.owner.lockId);
            await new Promise((r) => setTimeout(r, 1500));
            lock.release();
            process.exit(0);
          } catch (e) {
            process.stdout.write('ERR:' + (e && e.code));
            process.exit(1);
          }
          `,
        ],
        { windowsHide: true },
      );
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += String(chunk);
      });
      child.stderr.on('data', () => {});
      child.on('close', (code) => resolve({ code, out }));
    });
  const [a, b] = await Promise.all([run(), run()]);
  const oks = [a, b].filter((r) => r.out.startsWith('OK:') && r.code === 0);
  const errs = [a, b].filter((r) => r.out.startsWith('ERR:') && r.code === 1);
  assert.equal(oks.length, 1, JSON.stringify([a, b]));
  assert.equal(errs.length, 1, JSON.stringify([a, b]));
  assert.match(errs[0].out, /^ERR:EEXIST/);
  assert.equal(
    existsSync(join(home, 'auriga', 'guardian', 'host.lock.d')),
    false,
  );
  assert.equal(
    existsSync(join(home, 'auriga', 'guardian', 'host.lock.gate.d')),
    false,
  );
});

test('acquireHostLock still refuses live, unexpired, and fresh orphan dirs', (t) => {
  const home = tempBase(t);
  const bootA = '2026-12-06T00:00:00.0000000Z';
  let mono = 1000;
  const time = () => ({ bootId: bootA, monotonicMillis: mono });

  const live = acquireHostLock(home, 'E', time);
  assert.throws(() => acquireHostLock(home, 'E', time), { code: 'EEXIST' });
  live.release();

  plantOwner(home, {
    schemaVersion: 1,
    lockId: '00000000-0000-4000-8000-0000000000e3',
    role: 'E',
    pid: 999999,
    processStartedAt: '2026-12-06T00:00:00.000Z',
    createdAt: '2026-12-06T00:00:00.000Z',
    bootId: bootA,
    monotonicMillis: mono,
    leaseDurationMillis: 30000,
  });
  mono = 5000; // dead pid but lease still valid
  assert.throws(() => acquireHostLock(home, 'E', time), { code: 'EEXIST' });
  rmSync(join(home, 'auriga', 'guardian', 'host.lock.d'), {
    recursive: true,
    force: true,
  });

  const fresh = join(home, 'auriga', 'guardian', 'host.lock.d');
  mkdirSync(fresh, { recursive: true });
  assert.throws(() => acquireHostLock(home, 'E', time), { code: 'EEXIST' });
  assert.ok(existsSync(fresh));
  rmdirSync(fresh);
});
