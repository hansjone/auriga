import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  acquireOperationLock,
  pathOperationLock,
} from '../runtime/operation-lock.mjs';
import { tempBase } from './helpers.mjs';

test(
  'Windows: a lock released during scandir still requires atomic acquisition',
  {
    skip: process.platform !== 'win32',
  },
  (t) => {
    const lock = join(tempBase(t), 'releasing.lock');
    mkdirSync(lock);
    const marker = join(lock, 'held');
    writeFileSync(marker, 'other worker');
    let publishedAfterRelease = false;
    let released = false;
    const release = acquireOperationLock(lock, 1000, {
      renameSync(from, to) {
        renameSync(from, to);
        publishedAfterRelease = released;
      },
      readdirSync(path) {
        assert.equal(path, lock);
        assert.equal(released, false);
        unlinkSync(marker);
        rmdirSync(lock);
        released = true;
        throw Object.assign(new Error('delete pending'), { code: 'EPERM' });
      },
    });
    try {
      assert.equal(publishedAfterRelease, true);
      assert.equal(readdirSync(lock).length, 1);
    } finally {
      release();
    }
  },
);

test('scandir denial never authorizes deleting a lock or overriding a zero wait', (t) => {
  const base = tempBase(t);
  const lock = join(base, 'other.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'held'), 'other worker');
  const denied = Object.assign(new Error('scandir denied'), { code: 'EPERM' });
  for (const { waitMs, bestEffort } of [
    { waitMs: 0 },
    { waitMs: 60 },
    { waitMs: 60, bestEffort: true },
  ]) {
    let calls = 0;
    assert.throws(
      () =>
        acquireOperationLock(lock, waitMs, {
          bestEffort,
          readdirSync() {
            calls++;
            throw denied;
          },
        }),
      (error) => error === denied,
    );
    if (!waitMs || bestEffort || process.platform !== 'win32')
      assert.equal(calls, 1);
    assert.deepEqual(readdirSync(lock), ['held']);
    assert.deepEqual(readdirSync(base), ['other.lock']);
  }
});

test('acquireOperationLock timeout error includes lock path and holder PID', (t) => {
  const base = tempBase(t);
  const lock = join(base, 'test-timeout.lock');
  const release = acquireOperationLock(lock, 0);
  try {
    assert.throws(
      () => acquireOperationLock(lock, 30),
      (error) => {
        assert.equal(error.code, 'desktop.in_use');
        assert.equal(error.lockPath, lock);
        assert.equal(error.holderPid, process.pid);
        assert.ok(
          error.message.includes(lock),
          `expected lock path in message: ${error.message}`,
        );
        assert.match(error.message, new RegExp(`PID ${process.pid}`));
        return true;
      },
    );
  } finally {
    release();
  }
});

test('pathOperationLock timeout on active legacy dot-prefixed lock includes legacy lock path and holder PID', (t) => {
  const base = tempBase(t);
  const target = resolve(join(base, 'install-root'));
  mkdirSync(target, { recursive: true });
  const key = process.platform === 'win32' ? target.toLowerCase() : target;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
  const local = process.platform === 'win32' && process.env.LOCALAPPDATA;
  const directory = local ? join(local, 'AurigaDesktop', 'locks') : base;
  const legacyLock = join(directory, `.auriga-desktop-version-${hash}.lock`);
  mkdirSync(legacyLock, { recursive: true });
  const ownerFile = join(
    legacyLock,
    `${process.pid}-00000000-0000-4000-8000-000000000000`,
  );
  writeFileSync(ownerFile, JSON.stringify({ pid: process.pid }));
  t.after(() => {
    try {
      rmSync(legacyLock, { recursive: true, force: true });
    } catch {
      /* ignore cleanup */
    }
  });

  assert.throws(
    () => pathOperationLock(target, 'version', 30),
    (error) => {
      assert.equal(error.code, 'desktop.in_use');
      assert.equal(error.lockPath, legacyLock);
      assert.equal(error.holderPid, process.pid);
      assert.ok(error.message.includes(legacyLock));
      assert.match(error.message, new RegExp(`PID ${process.pid}`));
      return true;
    },
  );
});

test('a local holder blocks re-entry before preparing another claim, then releases normally', (t) => {
  const lock = join(tempBase(t), 'self.lock');
  const release = acquireOperationLock(lock, 0);
  let prepares = 0;
  try {
    assert.throws(
      () =>
        acquireOperationLock(lock, 30, {
          mkdirSync(...args) {
            prepares++;
            return mkdirSync(...args);
          },
        }),
      { code: 'desktop.in_use', holderPid: process.pid },
    );
    assert.equal(prepares, 0);
  } finally {
    release();
  }
  const next = acquireOperationLock(lock, 0);
  next();
});
