import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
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
import { tempBase } from './helpers.mjs';

function fixture(t) {
  const home = tempBase(t);
  const log = createLaunchLogger();
  log.setDataHome(home);
  return { home, log, file: launchLogPath(home) };
}

test('launch JSONL uses fixed fields and rotates into one bounded backup', (t) => {
  const { log, file } = fixture(t);
  log.setVersion('1.8.2-rc.1');
  assert.equal(readRecentLaunch(file), null);
  const finish = log.start('singleton', 'version_lock');
  const original = readFileSync(file, 'utf8');
  const event = JSON.parse(original);
  assert.match(event.launch_id, /^[\da-f-]{36}$/);
  assert.equal(event.pid, process.pid);
  assert.equal(event.version, '1.8.2-rc.1');
  assert.equal(event.phase, 'start');
  assert.ok(Number.isSafeInteger(event.duration_ms) && event.duration_ms >= 0);
  assert.equal(new Date(event.ts).toISOString(), event.ts);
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
  assert.ok(!line.includes('SECRET') && !line.includes('exfiltration'));
  const recent = readRecentLaunch(file);
  assert.equal(recent.launch_id, event.launch_id);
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

test('launch sink refuses linked directories, logs and backups without touching targets', (t) => {
  const { home, log, file } = fixture(t);
  const outside = join(home, 'separate');
  mkdirSync(outside);
  mkdirSync(join(home, 'auriga'));
  symlinkSync(
    outside,
    dirname(file),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.doesNotThrow(() => log.start('ntfs_check')('ok'));
  assert.equal(existsSync(join(outside, 'desktop-launch.jsonl')), false);
  rmSync(dirname(file));
  mkdirSync(dirname(file), { mode: 0o700 });

  const target = join(outside, 'untouched');
  writeFileSync(target, 'unchanged');
  for (const name of [file, file + '.1']) {
    // Windows can create hard links without Developer Mode or elevation.
    if (process.platform === 'win32') linkSync(target, name);
    else symlinkSync(target, name);
    assert.doesNotThrow(() => log.start('ntfs_check')('ok'));
    assert.equal(readRecentLaunch(file), null);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
    if (name !== file) assert.equal(existsSync(file), false);
    rmSync(name);
  }
});

test('diagnostic tail picks the newest attempt across interleaved launchers and filters disk contents', (t) => {
  const { home, log, file } = fixture(t);
  const first = log.start('singleton', 'version_lock');
  first('ok');
  const contender = createLaunchLogger();
  contender.setDataHome(home);
  contender.start('singleton', 'version_lock')('fail', {
    reason: 'instance_running',
    code: 'desktop.in_use',
  });
  const fail = readFileSync(file, 'utf8').trim().split('\n').at(-1);
  const record = JSON.parse(fail);
  first('exit');
  const tampered = JSON.stringify({
    ...record,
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
