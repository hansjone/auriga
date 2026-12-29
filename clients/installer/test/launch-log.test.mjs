import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';
import fs, {
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  classifyLaunchError,
  createLaunchLogger,
  LAUNCH_LOG_MAX_BYTES,
  launchLogPath,
  readRecentLaunch,
} from '../runtime/launch-log.mjs';
import { superviseDsh } from '../runtime/desktop-supervision.mjs';
import { acquireOperationLock } from '../runtime/operation-lock.mjs';
import { tempBase } from './helpers.mjs';

function createKnownLaunchLogger(home) {
  return createLaunchLogger(home, { bootId: () => 'boot-a' });
}

function fixture(t) {
  const home = tempBase(t);
  return {
    home,
    log: createKnownLaunchLogger(home),
    file: launchLogPath(home),
  };
}

function replaceFs(t, name, replacement) {
  const original = fs[name];
  const mocked = t.mock.method(fs, name, (...args) =>
    replacement(original, ...args),
  );
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
}

async function launchAfterBriefContention(t, home, file) {
  const lock = join(dirname(file), '.desktop-launch.lock');
  // Hold the real operation lock in-process and release it right after the
  // first contended renameSync fails, avoiding Worker scheduling starvation on
  // busy CI runners while still exercising the real contention retry loop.
  const release = acquireOperationLock(lock, 0, { bestEffort: true });
  let contended = false;
  let released = false;
  try {
    replaceFs(t, 'renameSync', (rename, source, target) => {
      try {
        return rename(source, target);
      } catch (error) {
        if (target === lock && !contended) {
          contended = true;
          release();
          released = true;
        }
        throw error;
      }
    });
    const contender = createKnownLaunchLogger(home);
    assert.ok(contended);
    return contender;
  } finally {
    if (!released) release();
  }
}

test('launch JSONL uses fixed fields and rotates into one bounded backup', (t) => {
  const { log, file } = fixture(t);
  log.setVersion('1.8.2-rc.1');
  assert.equal(readRecentLaunch(file), null);
  const finish = log.start('singleton', 'version_lock');
  const original = readFileSync(file, 'utf8');
  const event = JSON.parse(original);
  assert.match(event.launch_id, /^[\da-f-]{36}$/);
  assert.equal(event.launch_seq, 1);
  assert.equal(event.boot_epoch, 1);
  assert.match(event.started_mono_ns, /^\d+$/);
  assert.equal(event.pid, process.pid);
  assert.equal(event.version, '1.8.2-rc.1');
  assert.equal(event.phase, 'start');
  assert.ok(Number.isSafeInteger(event.duration_ms) && event.duration_ms >= 0);
  assert.equal(new Date(event.ts).toISOString(), event.ts);
  assert.equal(new Date(event.started_at).toISOString(), event.started_at);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  }

  // Push the oldest event outside the tail window but leave a valid record at
  // the end of the full file, as on rotation during a real launch.
  const filled = '\n'.repeat(LAUNCH_LOG_MAX_BYTES - original.length) + original;
  writeFileSync(file, filled);
  finish('ok', {
    reason: 'token=SECRET',
    code: 'desktop.exfiltration',
    message: 'SECRET',
    signal: 'SECRET',
    version: 'SECRET',
  });
  assert.equal(statSync(file + '.1').size, LAUNCH_LOG_MAX_BYTES);
  assert.ok(statSync(file).size < LAUNCH_LOG_MAX_BYTES);
  const line = readFileSync(file, 'utf8');
  assert.equal(JSON.parse(line).phase, 'ok');
  assert.equal(JSON.parse(line).started_at, event.started_at);
  assert.equal(JSON.parse(line).launch_seq, event.launch_seq);
  assert.equal(JSON.parse(line).started_mono_ns, event.started_mono_ns);
  assert.equal(JSON.parse(line).boot_epoch, event.boot_epoch);
  assert.ok(!line.includes('SECRET') && !line.includes('exfiltration'));
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, event.launch_id);
  assert.equal(recent.orderUncertain, false);
  assert.equal(recent.orderUncertain, false);
  assert.deepEqual(
    recent.stages.map(({ phase }) => phase),
    ['start', 'ok'],
  );

  writeFileSync(file, ' '.repeat(LAUNCH_LOG_MAX_BYTES));
  finish('exit', { exit_code: 0 });
  assert.equal(readFileSync(file + '.1', 'utf8').at(-1), ' ');
  assert.equal(existsSync(file + '.2'), false);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).exit_code, 0);
});

test('retains both launch log segments when NTFS identities round to the same number', (t) => {
  const { log, file } = fixture(t);
  const finish = log.start('singleton', 'version_lock');
  const original = readFileSync(file, 'utf8');
  writeFileSync(
    file,
    '\n'.repeat(LAUNCH_LOG_MAX_BYTES - original.length) + original,
  );
  finish('ok');

  const firstInode = 1n << 55n;
  const identities = new Map([
    [file, firstInode],
    [file + '.1', firstInode + 1n],
  ]);
  const files = new Map();
  function setIdentity(stat, path) {
    const inode = identities.get(path);
    if (inode !== undefined && stat)
      stat.ino = typeof stat.ino === 'bigint' ? inode : Number(inode);
    return stat;
  }
  replaceFs(t, 'openSync', (open, path, ...args) => {
    const fd = open(path, ...args);
    files.set(fd, path);
    return fd;
  });
  replaceFs(t, 'fstatSync', (stat, fd, ...options) =>
    setIdentity(stat(fd, ...options), files.get(fd)),
  );
  replaceFs(t, 'lstatSync', (stat, path, ...options) =>
    setIdentity(stat(path, ...options), path),
  );

  assert.deepEqual(
    readRecentLaunch(file).stages.map(({ phase }) => phase),
    ['start', 'ok'],
  );
});

test('launch sink refuses linked directories, logs and backups without touching targets', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  const outside = join(home, 'separate');
  mkdirSync(outside);
  mkdirSync(join(home, 'auriga'));
  symlinkSync(
    outside,
    dirname(file),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const log = createKnownLaunchLogger(home);
  assert.doesNotThrow(() => log.start('ntfs_check')('ok'));
  assert.deepEqual(readdirSync(outside), []);
  rmSync(dirname(file));
  mkdirSync(dirname(file), { mode: 0o700 });
  const active = createKnownLaunchLogger(home);

  const target = join(outside, 'untouched');
  writeFileSync(target, 'unchanged');
  for (const name of [file, file + '.1']) {
    // Windows can create hard links without Developer Mode or elevation.
    if (process.platform === 'win32') linkSync(target, name);
    else symlinkSync(target, name);
    assert.doesNotThrow(() => active.start('ntfs_check')('ok'));
    assert.equal(readRecentLaunch(file), null);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
    if (name !== file) assert.equal(existsSync(file), false);
    rmSync(name);
  }

  const counter = join(dirname(file), 'desktop-launch.seq');
  rmSync(counter);
  if (process.platform === 'win32') linkSync(target, counter);
  else symlinkSync(target, counter);
  createKnownLaunchLogger(home).start('ntfs_check')('ok');
  assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  assert.equal(readRecentLaunch(file), null);
});

test('diagnostic unlock never removes an owner from a substituted lock directory', (t) => {
  const home = tempBase(t);
  const lock = join(home, 'launch.lock');
  const unlock = acquireOperationLock(lock, 0, { bestEffort: true });
  const owner = readdirSync(lock)[0];
  renameSync(lock, lock + '.original');
  mkdirSync(lock);
  writeFileSync(join(lock, owner), 'replacement');
  assert.throws(unlock, /local path changed/);
  assert.equal(readFileSync(join(lock, owner), 'utf8'), 'replacement');
  assert.ok(existsSync(join(lock + '.original', owner)));
});

for (const releaseBeforeRead of [true, false]) {
  const timing = releaseBeforeRead
    ? 'before readdir'
    : 'before owner inspection';
  test(`launch retries when the owner releases the lock ${timing}`, (t) => {
    const home = tempBase(t);
    const file = launchLogPath(home);
    const directory = dirname(file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lock = join(directory, '.desktop-launch.lock');
    const release = acquireOperationLock(lock, 0, { bestEffort: true });
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed++);
    let released = false;
    replaceFs(t, 'readdirSync', (readDir, path, ...args) => {
      const releaseLock = path === lock && !released;
      if (releaseLock && releaseBeforeRead) {
        release();
        released = true;
      }
      const entries = readDir(path, ...args);
      if (releaseLock && !releaseBeforeRead) {
        assert.equal(entries.length, 1);
        release();
        released = true;
      }
      return entries;
    });

    try {
      createKnownLaunchLogger(home).start('launch_failed')('fail', {
        reason: 'lock_busy',
      });
      assert.ok(released);
      const recent = readRecentLaunch(file);
      assert.ok(recent);
      assert.equal(recent.stages[0].launch_seq, 1);
      assert.deepEqual(recent.lastFailure, {
        stage: 'launch_failed',
        reason: 'lock_busy',
      });
    } finally {
      if (!released) release();
    }
  });
}

test('diagnostic lock does not retry ENOENT while a replacement directory exists', (t) => {
  const lock = join(tempBase(t), 'launch.lock');
  const release = acquireOperationLock(lock, 0, { bestEffort: true });
  const replacement = join(lock, 'replacement');
  let released = false;
  try {
    assert.throws(
      () =>
        acquireOperationLock(lock, 0, {
          bestEffort: true,
          readdirSync() {
            release();
            released = true;
            mkdirSync(lock);
            writeFileSync(replacement, 'untouched');
            throw Object.assign(new Error('lock vanished during readdir'), {
              code: 'ENOENT',
            });
          },
        }),
      { code: 'ENOENT' },
    );
    assert.equal(readFileSync(replacement, 'utf8'), 'untouched');
  } finally {
    if (!released) release();
  }
});

test('launch retries while the lock release is paused after unlinking its owner', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, '.desktop-launch.lock');
  const release = acquireOperationLock(lock, 0, { bestEffort: true });
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed++);
  let finishRelease;
  let retried = false;
  replaceFs(t, 'rmdirSync', (remove, path, ...args) => {
    if (path === lock && !finishRelease) {
      finishRelease = () => remove(path, ...args);
      return;
    }
    return remove(path, ...args);
  });
  replaceFs(t, 'readdirSync', (readDir, path, ...args) => {
    const entries = readDir(path, ...args);
    if (path === lock && !finishRelease) release();
    return entries;
  });
  const wait = Atomics.wait;
  t.mock.method(Atomics, 'wait', (...args) => {
    if (finishRelease && !retried) {
      assert.deepEqual(readdirSync(lock), []);
      finishRelease();
      retried = true;
      return 'timed-out';
    }
    return wait(...args);
  });

  createKnownLaunchLogger(home).start('launch_failed')('fail', {
    reason: 'lock_busy',
  });
  assert.ok(retried);
  assert.deepEqual(readRecentLaunch(file)?.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

for (const bestEffort of [false, true]) {
  test(`operation lock cleans up after a partial owner write (bestEffort=${bestEffort})`, (t) => {
    const home = tempBase(t);
    const lock = join(home, 'launch.lock');
    let failNextWrite = true;
    replaceFs(t, 'writeFileSync', (write, fd, data, ...options) => {
      if (failNextWrite && typeof fd === 'number') {
        failNextWrite = false;
        write(fd, data.slice(0, 3), ...options);
        throw Object.assign(new Error('forced partial owner write'), {
          code: 'ENOSPC',
        });
      }
      return write(fd, data, ...options);
    });
    assert.throws(() => acquireOperationLock(lock, 0, { bestEffort }), {
      code: 'ENOSPC',
    });
    assert.deepEqual(readdirSync(home), []);
    const unlock = acquireOperationLock(lock, 0, { bestEffort });
    unlock();
    assert.deepEqual(readdirSync(home), []);
  });
}

test('diagnostic tail picks the newest attempt across interleaved launchers and filters disk contents', (t) => {
  const { home, log, file } = fixture(t);
  const first = log.start('singleton', 'version_lock');
  first('ok');
  const contender = createKnownLaunchLogger(home);
  contender.start('singleton', 'version_lock')('fail', {
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  const fail = readFileSync(file, 'utf8').trim().split('\n').at(-1);
  const record = JSON.parse(fail);
  first('exit');
  const tampered = JSON.stringify({
    ...record,
    started_at: 'PRIVATE_START',
    launch_seq: 'PRIVATE_SEQ',
    boot_epoch: 'PRIVATE_EPOCH',
    started_mono_ns: 'PRIVATE_MONO',
    reason: 'SECRET',
    code: 'desktop.SECRET',
    url: 'http://SECRET',
    token: 'SECRET',
  });
  writeFileSync(
    file,
    `${readFileSync(file, 'utf8')}${tampered}\n{"truncated":`,
  );
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, record.launch_id);
  assert.equal(recent.stages.length, 3);
  assert.equal(recent.lastFailure.stage, 'singleton');
  assert.ok(!JSON.stringify(recent).includes('SECRET'));
  assert.equal(recent.stages.at(-1).started_at, undefined);
  assert.equal(recent.stages.at(-1).launch_seq, undefined);
  assert.equal(recent.stages.at(-1).boot_epoch, undefined);
  assert.equal(recent.stages.at(-1).started_mono_ns, undefined);
});

for (const olderBootId of ['boot-a', null]) {
  const scenario = olderBootId
    ? 'with both boot IDs known'
    : 'with a boot ID timeout and wall clock rollback';
  test(`a newer contender outranks an earlier initializer when it gets the lock first ${scenario}`, (t) => {
    const startedAtMs = Date.parse('2026-12-04T00:00:00.000Z');
    t.mock.timers.enable({ apis: ['Date'], now: startedAtMs });
    const home = tempBase(t);
    const file = launchLogPath(home);
    const directory = dirname(file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lock = join(directory, '.desktop-launch.lock');
    const release = acquireOperationLock(lock, 0, { bestEffort: true });
    const bootId = () => 'boot-a';
    const wait = Atomics.wait;
    // The injected contender runs synchronously during the first wait, including its disk writes.
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed++);
    let sampledOlder = false;
    let newer;
    let released = false;
    t.mock.method(Atomics, 'wait', (...args) => {
      if (!released) {
        assert.ok(
          sampledOlder,
          'sample the first start before waiting for the lock',
        );
        release();
        released = true;
        t.mock.timers.setTime(startedAtMs - 1);
        createLaunchLogger(home, { bootId, monotonicNs: () => 2000n }).start(
          'singleton',
          'version_lock',
        )('fail', { reason: 'instance_running', code: 'desktop.in_use' });
        newer = JSON.parse(
          readFileSync(file, 'utf8').trim().split('\n').at(-1),
        );
        return 'timed-out';
      }
      return wait(...args);
    });
    try {
      const earlier = createLaunchLogger(home, {
        bootId: () => olderBootId,
        monotonicNs: () => {
          sampledOlder = true;
          return 1000n;
        },
      });
      earlier.start('singleton', 'version_lock')('ok');
      const older = JSON.parse(
        readFileSync(file, 'utf8').trim().split('\n').at(-1),
      );
      assert.equal(newer.launch_seq, 1);
      assert.equal(older.launch_seq, olderBootId ? 2 : undefined);
      assert.equal(newer.boot_epoch, 1);
      assert.equal(older.boot_epoch, olderBootId ? 1 : undefined);
      assert.ok(older.started_at > newer.started_at);
      assert.deepEqual(
        JSON.parse(readFileSync(join(directory, 'desktop-launch.seq'), 'utf8')),
        {
          seq: olderBootId ? 2 : 1,
          bootId: 'boot-a',
          epoch: 1,
        },
      );
      assert.equal(newer.started_mono_ns, '2000');
      assert.equal(older.started_mono_ns, '1000');
      const recent = readRecentLaunch(file);
      assert.equal(recent.launch_id, newer.launch_id);
      assert.equal(recent.orderUncertain, olderBootId === null);
      assert.deepEqual(recent.lastFailure, {
        stage: 'singleton',
        reason: 'instance_running',
        code: 'desktop.in_use',
      });
    } finally {
      if (!released) release();
    }
  });
}

test('an unknown boot writes events without creating the counter before the first known boot', (t) => {
  const startedAtMs = Date.parse('2026-12-04T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: startedAtMs });
  const home = tempBase(t);
  const file = launchLogPath(home);
  const counter = join(dirname(file), 'desktop-launch.seq');
  const earlier = createLaunchLogger(home, {
    bootId: () => null,
    monotonicNs: () => 1000n,
  });
  earlier.start('singleton', 'version_lock')('ok');
  assert.equal(existsSync(counter), false);
  const earlySummary = readRecentLaunch(file);
  assert.equal(earlySummary.orderUncertain, true);
  assert.equal(earlySummary.stages[0].boot_epoch, undefined);
  assert.equal(earlySummary.stages[0].started_mono_ns, '1000');

  t.mock.timers.setTime(startedAtMs + 1);
  createLaunchLogger(home, {
    bootId: () => 'boot-a',
    monotonicNs: () => 2000n,
  }).start('singleton', 'version_lock')('fail', {
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  const newer = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  earlier.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.equal(newer.boot_epoch, 1);
  assert.deepEqual(JSON.parse(readFileSync(counter, 'utf8')), {
    seq: 1,
    bootId: 'boot-a',
    epoch: 1,
  });
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, newer.launch_id);
  assert.equal(recent.orderUncertain, true);
  assert.deepEqual(recent.lastFailure, {
    stage: 'singleton',
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
});

test('a new boot advances the epoch even after the monotonic clock resets', (t) => {
  const startedAtMs = Date.parse('2026-12-04T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: startedAtMs });
  const home = tempBase(t);
  const file = launchLogPath(home);
  const beforeReboot = createLaunchLogger(home, {
    bootId: () => 'boot-a',
    monotonicNs: () => 1000n,
  });
  beforeReboot.start('singleton', 'version_lock')('ok');
  const older = readRecentLaunch(file).stages[0];
  t.mock.timers.setTime(startedAtMs + 1000);
  createLaunchLogger(home, {
    bootId: () => 'boot-b',
    monotonicNs: () => 500n,
  }).start('launch_failed')('fail', { reason: 'lock_busy' });
  const newer = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  beforeReboot.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.equal(newer.started_mono_ns, '500');
  assert.equal(newer.boot_epoch, older.boot_epoch + 1);
  const counter = JSON.parse(
    readFileSync(join(dirname(file), 'desktop-launch.seq'), 'utf8'),
  );
  assert.deepEqual(counter, {
    seq: newer.launch_seq,
    bootId: 'boot-b',
    epoch: newer.boot_epoch,
  });
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, newer.launch_id);
  assert.equal(recent.orderUncertain, false);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

test('a reboot with wall clock rollback and boot ID timeout preserves the new failure', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  const counter = join(dirname(file), 'desktop-launch.seq');
  const startedAtMs = Date.parse('2026-12-04T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: startedAtMs });
  const beforeReboot = createLaunchLogger(home, {
    bootId: () => 'boot-a',
    monotonicNs: () => 100000n,
  });
  beforeReboot.start('singleton', 'version_lock')('ok');
  const saved = readFileSync(counter, 'utf8');

  t.mock.timers.setTime(startedAtMs - 1000);
  createLaunchLogger(home, {
    bootId: () => null,
    monotonicNs: () => 1000n,
  }).start('launch_failed')('fail', { reason: 'lock_busy' });
  const afterReboot = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  createLaunchLogger(home, {
    bootId: () => null,
    monotonicNs: () => 1500n,
  }).start(
    'singleton',
    'version_lock',
  )('ok');
  assert.equal(afterReboot.boot_epoch, undefined);
  assert.equal(afterReboot.launch_seq, undefined);
  assert.equal(afterReboot.started_mono_ns, '1000');
  assert.equal(
    afterReboot.started_at,
    new Date(startedAtMs - 1000).toISOString(),
  );
  assert.equal(readFileSync(counter, 'utf8'), saved);
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, afterReboot.launch_id);
  assert.equal(recent.orderUncertain, true);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });

  t.mock.timers.setTime(startedAtMs - 500);
  createLaunchLogger(home, {
    bootId: () => 'boot-b',
    monotonicNs: () => 2000n,
  }).start('launch_failed')('fail', { reason: 'unexpected_failure' });
  assert.deepEqual(JSON.parse(readFileSync(counter, 'utf8')), {
    seq: 2,
    bootId: 'boot-b',
    epoch: 2,
  });
  assert.deepEqual(readRecentLaunch(file)?.lastFailure, {
    stage: 'launch_failed',
    reason: 'unexpected_failure',
  });
});

test('diagnosis compares failure writes when older attempts append later successes', (t) => {
  const { home, log: olderCertain, file } = fixture(t);
  olderCertain.start('launch_failed')('fail', { reason: 'unexpected_failure' });
  const olderUncertain = createLaunchLogger(home, { bootId: () => null });
  olderUncertain.start('launch_failed')('fail', {
    reason: 'unexpected_failure',
  });
  createLaunchLogger(home, { bootId: () => null }).start('launch_failed')(
    'fail',
    {
      reason: 'lock_busy',
    },
  );
  const newestFailure = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  const expected = {
    launch_id: newestFailure.launch_id,
    stages: [newestFailure],
    orderUncertain: true,
    lastFailure: { stage: 'launch_failed', reason: 'lock_busy' },
  };

  olderCertain.start('dsh_spawn')('ok');
  assert.deepEqual(readRecentLaunch(file), expected);
  olderUncertain.start('dsh_spawn')('ok');
  assert.deepEqual(readRecentLaunch(file), expected);
});

test('a confirmed success supersedes older failures when boot order is uncertain', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  const failUncertain = createLaunchLogger(home, { bootId: () => null }).start(
    'launch_failed',
  );
  const uncertainFailure = { reason: 'instance_running' };
  failUncertain('fail', uncertainFailure);
  const failCertain = createKnownLaunchLogger(home).start('pending_update');
  const certainFailure = { reason: 'update_failed' };
  failCertain('fail', certainFailure);
  const completeCertain =
    createKnownLaunchLogger(home).start('launch_complete');
  completeCertain('ok');
  const success = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  const expectedSuccess = {
    launch_id: success.launch_id,
    stages: [success],
    lastFailure: null,
    orderUncertain: true,
  };
  assert.deepEqual(readRecentLaunch(file), expectedSuccess);

  failUncertain('fail', uncertainFailure);
  assert.deepEqual(readRecentLaunch(file)?.lastFailure, {
    stage: 'launch_failed',
    reason: 'instance_running',
  });

  // A later confirmed failure must also bound the fallback, even if it belongs
  // to an attempt older than the latest confirmed success.
  failCertain('fail', certainFailure);
  assert.deepEqual(readRecentLaunch(file), expectedSuccess);

  failUncertain('fail', uncertainFailure);
  completeCertain('ok');
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, success.launch_id);
  assert.equal(recent.lastFailure, null);
  assert.equal(recent.orderUncertain, true);
});

test('an uncompleted confirmed launch leaves an earlier uncertain failure visible', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  createLaunchLogger(home, { bootId: () => null }).start('launch_failed')(
    'fail',
    { reason: 'instance_running' },
  );
  const failed = JSON.parse(readFileSync(file, 'utf8'));

  createKnownLaunchLogger(home).start('singleton', 'version_lock');

  assert.deepEqual(readRecentLaunch(file), {
    launch_id: failed.launch_id,
    stages: [failed],
    lastFailure: { stage: 'launch_failed', reason: 'instance_running' },
    orderUncertain: true,
  });
});

test('a confirmed completion still supersedes an older uncertain failure after another launch starts', (t) => {
  const home = tempBase(t);
  const file = launchLogPath(home);
  createLaunchLogger(home, { bootId: () => null }).start('launch_failed')(
    'fail',
    { reason: 'instance_running' },
  );
  createKnownLaunchLogger(home).start('launch_complete')('ok');
  createKnownLaunchLogger(home).start('singleton', 'version_lock');
  const latestStart = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );

  assert.deepEqual(readRecentLaunch(file), {
    launch_id: latestStart.launch_id,
    stages: [latestStart],
    lastFailure: null,
    orderUncertain: true,
  });
});

test('a completed launch supersedes an uncertain failure and retains its recovered stage failure', (t) => {
  const { home, log, file } = fixture(t);
  log.start('pending_update')('fail', { reason: 'update_failed' });
  const stageFailure = { stage: 'pending_update', reason: 'update_failed' };
  const confirmedId = readRecentLaunch(file).launch_id;
  const failUncertain = createLaunchLogger(home, { bootId: () => null }).start(
    'launch_failed',
  );
  const uncertainFailure = {
    stage: 'launch_failed',
    reason: 'instance_running',
  };
  failUncertain('fail', { reason: uncertainFailure.reason });
  assert.deepEqual(readRecentLaunch(file)?.lastFailure, uncertainFailure);

  log.start('launch_complete')('ok');
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, confirmedId);
  assert.equal(recent.orderUncertain, true);
  assert.deepEqual(recent.lastFailure, stageFailure);

  failUncertain('fail', { reason: uncertainFailure.reason });
  log.start('dsh_spawn')('ok');
  assert.deepEqual(readRecentLaunch(file)?.lastFailure, uncertainFailure);
});

test('diagnosis follows persisted launch order after the wall clock rolls back', (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-12-04T01:00:00.000Z'),
  });
  const { home, log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const first = readRecentLaunch(file).stages[0];

  t.mock.timers.setTime(Date.parse('2026-12-04T00:00:00.000Z'));
  const contender = createKnownLaunchLogger(home);
  contender.start('singleton', 'version_lock')('fail', {
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  const failed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  log.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.ok(failed.started_at < first.started_at);
  assert.equal(failed.launch_seq, first.launch_seq + 1);
  const rows = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  for (const row of rows) {
    const attempt = row.launch_id === first.launch_id ? first : failed;
    assert.equal(row.launch_seq, attempt.launch_seq);
  }
  assert.equal(rows.at(-1).launch_id, first.launch_id);
  assert.equal(rows.at(-1).reason, 'dsh_restart');
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, failed.launch_id);
  assert.equal(recent.orderUncertain, false);
  assert.deepEqual(recent.lastFailure, {
    stage: 'singleton',
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
});

test('same-millisecond launches keep sequence order when the older start leaves the tail', (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-12-04T00:00:00.000Z'),
  });
  const { home, log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const old = readRecentLaunch(file).stages[0];
  fs.appendFileSync(file, '\n'.repeat(LAUNCH_LOG_MAX_BYTES / 2));
  assert.equal(readRecentLaunch(file), null);

  const contender = createKnownLaunchLogger(home);
  contender.start('launch_failed')('fail', { reason: 'lock_busy' });
  const failed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  log.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.equal(failed.started_at, old.started_at);
  assert.equal(failed.launch_seq, old.launch_seq + 1);
  const recent = readRecentLaunch(file);
  assert.deepEqual(recent.stages, [failed]);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

test('a launch that exhausts the lock wait stays silent after the lock is released', (t) => {
  const start = Date.parse('2026-12-04T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const home = tempBase(t);
  const file = launchLogPath(home);
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const release = acquireOperationLock(
    join(directory, '.desktop-launch.lock'),
    0,
    { bestEffort: true },
  );
  let older, finish;
  try {
    older = createKnownLaunchLogger(home);
    finish = older.start('singleton', 'version_lock');
    assert.deepEqual(readdirSync(directory), ['.desktop-launch.lock']);
  } finally {
    release();
  }

  t.mock.timers.setTime(start + 1);
  createKnownLaunchLogger(home).start('launch_failed')('fail', {
    reason: 'lock_busy',
  });
  const failed = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(failed.launch_seq, 1);
  older.setDataHome(home);
  finish('ok');
  older.start('launch_failed')('fail', { reason: 'lock_busy' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), failed);
  assert.equal(
    JSON.parse(readFileSync(join(directory, 'desktop-launch.seq'), 'utf8')).seq,
    1,
  );
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, failed.launch_id);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

test('a briefly contended launch gets the next sequence after a clock rollback', async (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-12-04T01:00:00.000Z'),
  });
  const { home, log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const older = readRecentLaunch(file).stages[0];

  t.mock.timers.setTime(Date.parse('2026-12-04T00:00:00.000Z'));
  const contender = await launchAfterBriefContention(t, home, file);
  contender.start('singleton', 'version_lock')('fail', {
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  const failed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  log.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.ok(failed.started_at < older.started_at);
  assert.equal(failed.launch_seq, older.launch_seq + 1);
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, failed.launch_id);
  assert.equal(recent.orderUncertain, false);
  assert.deepEqual(recent.lastFailure, {
    stage: 'singleton',
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
});

test('a briefly contended same-millisecond launch wins after the older start leaves the tail', async (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-12-04T00:00:00.000Z'),
  });
  const { home, log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const older = readRecentLaunch(file).stages[0];
  fs.appendFileSync(file, '\n'.repeat(LAUNCH_LOG_MAX_BYTES / 2));
  assert.equal(readRecentLaunch(file), null);

  const contender = await launchAfterBriefContention(t, home, file);
  contender.start('launch_failed')('fail', { reason: 'lock_busy' });
  const failed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  log.start('dsh_exit')('exit', { reason: 'dsh_restart' });

  assert.equal(failed.started_at, older.started_at);
  assert.equal(failed.launch_seq, older.launch_seq + 1);
  const recent = readRecentLaunch(file);
  assert.deepEqual(recent.stages, [failed]);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

test('launch attempts select the same failure in all six visible orders with or without legacy rows', (t) => {
  const { log, file } = fixture(t);
  log.start('singleton', 'version_lock');
  const first = JSON.parse(readFileSync(file, 'utf8'));
  const olderTime = '2026-12-04T02:00:00.000Z';
  const newerTime = '2026-12-04T00:00:00.000Z';
  const middleTime = '2026-12-04T01:00:00.000Z';
  const older = {
    ...first,
    launch_seq: 3,
    started_mono_ns: '1000',
    ts: olderTime,
    started_at: olderTime,
  };
  const newer = {
    ...first,
    launch_id: 'f951db43-1541-493d-97c4-9494adcbc877',
    launch_seq: 1,
    started_mono_ns: '3000',
    ts: newerTime,
    started_at: newerTime,
    phase: 'fail',
    reason: 'instance_running',
    code: 'desktop.in_use',
  };
  const middle = {
    ...first,
    launch_id: 'baf6286b-655c-4c92-8ba0-9275d1c1247e',
    launch_seq: 2,
    started_mono_ns: '2000',
    ts: middleTime,
    started_at: middleTime,
  };
  const legacy = { ...middle };
  delete legacy.launch_seq;
  delete legacy.boot_epoch;
  delete legacy.started_mono_ns;
  const expected = {
    launch_id: newer.launch_id,
    stages: [newer],
    lastFailure: {
      stage: 'singleton',
      reason: 'instance_running',
      code: 'desktop.in_use',
    },
  };
  for (const third of [middle, legacy]) {
    for (const order of [
      [older, newer, third],
      [older, third, newer],
      [newer, older, third],
      [newer, third, older],
      [third, older, newer],
      [third, newer, older],
    ]) {
      writeFileSync(
        file,
        order.map((row) => JSON.stringify(row) + '\n').join(''),
      );
      assert.deepEqual(readRecentLaunch(file), {
        ...expected,
        orderUncertain: third === legacy,
      });
    }
  }
});

test('the launch sequence breaks a tie between identical epoch and monotonic time', (t) => {
  const { log, file } = fixture(t);
  log.start('launch_failed')('fail', { reason: 'lock_busy' });
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const earlier = {
    ...record,
    launch_id: 'f951db43-1541-493d-97c4-9494adcbc877',
    launch_seq: 1,
  };
  const later = {
    ...record,
    launch_id: 'baf6286b-655c-4c92-8ba0-9275d1c1247e',
    launch_seq: 2,
  };
  for (const order of [
    [earlier, later],
    [later, earlier],
  ]) {
    writeFileSync(
      file,
      order.map((row) => JSON.stringify(row) + '\n').join(''),
    );
    const recent = readRecentLaunch(file);
    assert.equal(recent.orderUncertain, false);
    assert.deepEqual(recent.stages, [later]);
  }
});

test('the counter survives two rotations that evict a paused launcher', (t) => {
  const { home, log, file } = fixture(t);
  const oldFinish = log.start('dsh_exit');
  const pausedFinish = createKnownLaunchLogger(home).start('dsh_supervise');
  const [older, paused] = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(older.launch_seq, 1);
  assert.equal(paused.launch_seq, 2);
  for (let round = 0; round < 2; round++) {
    fs.appendFileSync(
      file,
      '\n'.repeat(LAUNCH_LOG_MAX_BYTES - statSync(file).size),
    );
    oldFinish('exit', { reason: 'dsh_restart' });
  }
  for (const path of [file, `${file}.1`])
    assert.ok(!readFileSync(path, 'utf8').includes(paused.launch_id));
  assert.equal(
    JSON.parse(readFileSync(join(dirname(file), 'desktop-launch.seq'), 'utf8'))
      .seq,
    2,
  );

  createKnownLaunchLogger(home).start('launch_failed')('fail', {
    reason: 'lock_busy',
  });
  const failed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  assert.equal(failed.launch_seq, 3);
  pausedFinish('ok');
  const resumed = JSON.parse(
    readFileSync(file, 'utf8').trim().split('\n').at(-1),
  );
  assert.equal(resumed.launch_id, paused.launch_id);
  assert.equal(resumed.launch_seq, 2);
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, failed.launch_id);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'lock_busy',
  });
});

test('a running older attempt with an expired start record cannot hide a newer failure', (t) => {
  const { log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const first = JSON.parse(readFileSync(file, 'utf8').split('\n')[0]);
  delete first.launch_seq;
  delete first.boot_epoch;
  delete first.started_mono_ns;
  const old = {
    ...first,
    ts: '2026-12-04T00:00:00.000Z',
    started_at: '2026-12-04T00:00:00.000Z',
  };
  const fresh = {
    ...old,
    launch_id: 'f951db43-1541-493d-97c4-9494adcbc877',
    ts: '2026-12-04T00:01:01.000Z',
    started_at: '2026-12-04T00:01:00.000Z',
    phase: 'fail',
    reason: 'instance_running',
    code: 'desktop.in_use',
  };
  const restart = {
    ...old,
    ts: '2026-12-04T00:02:00.000Z',
    stage: 'dsh_exit',
    phase: 'exit',
    reason: 'dsh_restart',
  };
  writeFileSync(
    file,
    [
      JSON.stringify(old),
      '\n'.repeat(LAUNCH_LOG_MAX_BYTES / 2),
      JSON.stringify(fresh),
      JSON.stringify(restart),
      '',
    ].join('\n'),
  );
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, fresh.launch_id);
  assert.deepEqual(recent.lastFailure, {
    stage: 'singleton',
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  assert.deepEqual(recent.stages, [fresh]);
});

test('startup diagnosis still orders records from launchers without started_at', (t) => {
  const { log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const first = JSON.parse(readFileSync(file, 'utf8').split('\n')[0]);
  delete first.started_at;
  delete first.launch_seq;
  delete first.boot_epoch;
  delete first.started_mono_ns;
  const current = {
    ...first,
    launch_id: 'f951db43-1541-493d-97c4-9494adcbc877',
    ts: '2026-12-04T00:01:00.000Z',
    phase: 'fail',
    reason: 'lock_busy',
  };
  first.ts = '2026-12-04T00:00:00.000Z';
  const late = { ...first, ts: '2026-12-04T00:02:00.000Z', phase: 'ok' };
  writeFileSync(
    file,
    [first, current, late].map((entry) => JSON.stringify(entry)).join('\n') +
      '\n',
  );
  const recent = readRecentLaunch(file);
  assert.deepEqual(recent.stages, [current]);
  assert.equal(recent.orderUncertain, false);
});

test('a newer attempt without its lock start is recovered from the active log', (t) => {
  const { home, log, file } = fixture(t);
  log.start('singleton', 'version_lock')('ok');
  const old = readRecentLaunch(file).launch_id;
  renameSync(file, file + '.1');
  writeFileSync(join(dirname(file), 'desktop-launch.seq'), 'damaged\n');
  const newer = createKnownLaunchLogger(home);
  newer.start('launch_failed')('fail', { reason: 'unexpected_failure' });
  const recent = readRecentLaunch(file);
  assert.notEqual(recent.launch_id, old);
  assert.equal(recent.stages[0].launch_seq, 2);
  assert.deepEqual(recent.lastFailure, {
    stage: 'launch_failed',
    reason: 'unexpected_failure',
  });
});

for (const missing of [true, false]) {
  test(`startup diagnosis rereads after a rotation with ${missing ? 'a missing' : 'a replaced'} active file`, (t) => {
    const { log, file } = fixture(t);
    log.start('singleton', 'version_lock')('ok');
    const old = readRecentLaunch(file).launch_id;
    const next = {
      ...JSON.parse(readFileSync(file, 'utf8').split('\n')[0]),
      launch_id: 'f951db43-1541-493d-97c4-9494adcbc877',
      launch_seq: 2,
      stage: 'launch_failed',
      phase: 'fail',
      reason: 'unexpected_failure',
    };
    let rotated = false;
    replaceFs(t, 'openSync', (open, path, flags, ...args) => {
      if (
        !rotated &&
        path === file &&
        typeof flags === 'number' &&
        !(flags & (constants.O_WRONLY | constants.O_RDWR))
      ) {
        rotated = true;
        renameSync(file, file + '.1');
        writeFileSync(file, JSON.stringify(next) + '\n', { mode: 0o600 });
        if (missing)
          throw Object.assign(new Error('rotation gap'), { code: 'ENOENT' });
      }
      return open(path, flags, ...args);
    });
    const recent = readRecentLaunch(file);
    assert.equal(rotated, true);
    assert.equal(recent.launch_id, next.launch_id);
    assert.notEqual(recent.launch_id, old);
    assert.equal(recent.stages.length, 1);
  });
}

test('append completes short writes and separates a previously interrupted line', (t) => {
  const { log, file } = fixture(t);
  const finish = log.start('singleton', 'version_lock');
  fs.appendFileSync(file, '{"interrupted":');
  let shortWrites = 0;
  replaceFs(t, 'writeSync', (write, fd, bytes, offset, length, position) => {
    if (!Buffer.isBuffer(bytes) || length <= 9)
      return write(fd, bytes, offset, length, position);
    shortWrites++;
    return write(fd, bytes, offset, 9, position);
  });
  finish('fail', { reason: 'instance_running', code: 'desktop.in_use' });
  assert.ok(shortWrites > 1);
  const lines = readFileSync(file, 'utf8').split('\n');
  assert.equal(lines[1], '{"interrupted":');
  assert.equal(JSON.parse(lines[2]).code, 'desktop.in_use');
  assert.deepEqual(
    readRecentLaunch(file).stages.map(({ phase }) => phase),
    ['start', 'fail'],
  );
});

test('launch error classification only returns known constants and never reads cause or getters', () => {
  for (const [code, stage, reason] of [
    ['EACCES', 'singleton', 'permission_denied'],
    ['EPERM', 'ntfs_check', 'permission_denied'],
    ['EBUSY', 'pending_update', 'file_busy'],
    ['ENOENT', 'dsh_spawn', 'file_missing'],
    ['ECONNREFUSED', 'shell_auth_start', 'connection_refused'],
    ['ETIMEDOUT', 'dsh_spawn', 'dsh_start_timeout'],
  ])
    assert.deepEqual(classifyLaunchError({ code }, stage), { reason, code });
  assert.deepEqual(
    classifyLaunchError(
      new Error('only local fixed NTFS volumes are supported'),
    ),
    { reason: 'ntfs_required' },
  );
  assert.deepEqual(classifyLaunchError(new Error('invalid guardian state')), {
    reason: 'guardian_state_invalid',
  });
  assert.deepEqual(
    classifyLaunchError(new Error('ambiguous isolation recovery')),
    { reason: 'guardian_isolation_failed' },
  );
  let read = false;
  const unknown = {
    code: 'desktop.token',
    message: 'https://example.invalid/?token=SECRET',
    get cause() {
      read = true;
      return 'SECRET';
    },
  };
  assert.deepEqual(classifyLaunchError(unknown), {
    reason: 'unexpected_failure',
  });
  assert.equal(read, false);
});

test('a clean DSH exit followed by failed cleanup does not approve an update and records the failure separately', async (t) => {
  const { log, file } = fixture(t);
  let stopping = false;
  const child = Object.assign(new EventEmitter(), {
    pid: 1234,
    connected: true,
    send() {
      child.emit('exit', 0, null);
    },
  });
  await assert.rejects(
    superviseDsh({
      start: () => child,
      tree: {
        attach() {},
        refresh() {},
        async stopTree() {
          throw new Error('owned processes remain alive');
        },
      },
      session: { child() {} },
      stopRequested: () => stopping,
      updatePending: () => true,
      poll: async () => {
        stopping = true;
      },
      log,
    }),
    /owned processes remain alive/,
  );
  const { stages } = readRecentLaunch(file);
  assert.ok(
    stages.some(
      (r) =>
        r.stage === 'dsh_exit' &&
        r.phase === 'exit' &&
        r.exit_code === 0 &&
        r.reason === 'stop_requested',
    ),
  );
  assert.ok(
    stages.some(
      (r) =>
        r.stage === 'dsh_cleanup' &&
        r.phase === 'fail' &&
        r.reason === 'guardian_writers_alive' &&
        r.duration_ms >= 0,
    ),
  );
  assert.deepEqual(
    classifyLaunchError(
      new Error('owned process tree stop failed'),
      'dsh_supervise',
    ),
    { reason: 'guardian_writers_alive' },
  );
  for (const message of [
    'managed process identity unavailable',
    'incomplete Windows process inventory',
  ]) {
    assert.deepEqual(classifyLaunchError(new Error(message), 'dsh_cleanup'), {
      reason: 'guardian_process_probe_failed',
    });
  }
  assert.deepEqual(
    classifyLaunchError(new Error('private-path-and-token'), 'dsh_cleanup'),
    { reason: 'dsh_supervision_failed' },
  );
});

test('supervision records a planned isolation restart and an unexpected signal distinctly', async (t) => {
  const { log, file } = fixture(t);
  let child;
  let starts = 0;
  let restarts = 0;
  const status = await superviseDsh({
    start() {
      child = new EventEmitter();
      child.pid = process.pid;
      if (++starts === 2)
        setImmediate(() => child.emit('exit', null, 'SIGTERM'));
      return child;
    },
    tree: { attach() {}, refresh() {}, async stopTree() {} },
    supervisor: {
      async reconcile() {
        child.emit('exit', null, 'SIGTERM');
        return { restart: true, privateOnly: true };
      },
    },
    session: { child() {} },
    notify: () => restarts++,
    log,
    poll: async () => {},
  });
  assert.equal(status, 1);
  assert.equal(restarts, 1);
  const { stages } = readRecentLaunch(file);
  const exits = stages.filter(
    ({ stage, phase }) => stage === 'dsh_exit' && phase !== 'start',
  );
  assert.deepEqual(
    exits.map(({ phase, reason, signal, exit_code }) => [
      phase,
      reason,
      signal,
      exit_code,
    ]),
    [
      ['exit', 'dsh_isolation_restart', 'SIGTERM', undefined],
      ['fail', 'dsh_signaled', 'SIGTERM', undefined],
    ],
  );
});
