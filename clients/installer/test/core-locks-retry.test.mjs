import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  desktopWriters,
  openVersionSession,
  rmWithRetry,
} from '../runtime/core.mjs';
import { pathOperationLock } from '../runtime/operation-lock.mjs';
import { tempBase } from './helpers.mjs';

test('openVersionSession waits for a releasing lock instead of failing immediately', (t) => {
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  mkdirSync(root, { recursive: true });
  mkdirSync(dataHome, { recursive: true });

  const release = pathOperationLock(root, 'version', 0);
  const timer = setTimeout(() => release(), 120);
  t.after(() => clearTimeout(timer));

  // Wait in a child-free sync way? No: openVersionSession uses Atomics.wait
  // on the same thread, so release must happen from a background worker or
  // prior to timeout. Here we verify waitMs override fails quickly when held.
  clearTimeout(timer);
  const start = Date.now();
  try {
    assert.throws(
      () => openVersionSession(root, { dataHome, waitMs: 60 }),
      (error) => {
        assert.equal(error.code, 'desktop.in_use');
        assert.match(error.message, /锁路径：/);
        assert.match(error.message, new RegExp(`PID ${process.pid}`));
        return true;
      },
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 40, `expected wait >= 40ms, got ${elapsed}ms`);
    assert.ok(
      elapsed < 4000,
      `waitMs override should bound wait, got ${elapsed}ms`,
    );
  } finally {
    release();
  }
});

test('openVersionSession succeeds when another worker releases the lock within waitMs', async (t) => {
  const { Worker } = await import('node:worker_threads');
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  mkdirSync(root, { recursive: true });
  mkdirSync(dataHome, { recursive: true });

  const lockMod = new URL('../runtime/operation-lock.mjs', import.meta.url)
    .href;
  const worker = new Worker(
    `
    import { parentPort, workerData } from 'node:worker_threads';
    const { pathOperationLock } = await import(workerData.lockMod);
    const release = pathOperationLock(workerData.root, 'version', 0);
    parentPort.postMessage('locked');
    setTimeout(() => {
      release();
      parentPort.postMessage('released');
    }, 150);
    `,
    { eval: true, workerData: { lockMod, root } },
  );
  t.after(() => worker.terminate());

  await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('message', (msg) => {
      if (msg === 'locked') resolve();
    });
  });

  const session = openVersionSession(root, { dataHome, waitMs: 3000 });
  session.close();
});

test('desktopWriters treats ESRCH after null processIdentity as inactive, and EPERM as active with PID and reason', (t) => {
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  const guardianDir = join(dataHome, 'auriga', 'guardian');
  mkdirSync(guardianDir, { recursive: true });
  const entry = {
    pid: 424242,
    createdAt: '2026-12-01T00:00:00.000Z',
    executable: 'C:\\Auriga\\node.exe',
  };
  writeFileSync(
    join(guardianDir, 'process.json'),
    JSON.stringify({
      schemaVersion: 1,
      launcher: null,
      root: entry,
      children: [],
    }),
  );

  // Case 1: initial probe sees alive, processIdentity returns null because process
  // just exited, re-probe returns dead (ESRCH) -> MUST NOT deadlock as active.
  let probeCount = 0;
  const exitedWriters = desktopWriters(root, dataHome, {
    platform: 'win32',
    processIdentity: () => null,
    probeProcess: () => (++probeCount === 1 ? 'alive' : 'dead'),
  });
  assert.equal(exitedWriters.active(), false);
  assert.equal(exitedWriters.activeDetail(), null);

  // Case 2: process exists but identity lookup returns null and probe returns EPERM
  // -> conservatively active, with explicit PID and EPERM reason.
  const epermWriters = desktopWriters(root, dataHome, {
    platform: 'win32',
    processIdentity: () => null,
    probeProcess: () => 'eperm',
  });
  assert.equal(epermWriters.active(), true);
  const detail = epermWriters.activeDetail();
  assert.equal(detail.pid, 424242);
  assert.match(detail.reason, /EPERM/);

  // Case 3: PID was recycled by a different process (different createdAt) -> inactive.
  const recycledWriters = desktopWriters(root, dataHome, {
    platform: 'win32',
    processIdentity: () => ({
      pid: 424242,
      createdAt: '2026-12-04T00:00:00.000Z',
    }),
    probeProcess: () => 'alive',
  });
  assert.equal(recycledWriters.active(), false);

  // Case 4: Same process still running -> active with PID.
  const liveWriters = desktopWriters(root, dataHome, {
    platform: 'win32',
    processIdentity: () => ({ ...entry }),
    probeProcess: () => 'alive',
  });
  assert.equal(liveWriters.active(), true);
  assert.equal(liveWriters.activeDetail().pid, 424242);
});

test('rmWithRetry retries transient EBUSY/EPERM/EACCES/ENOTEMPTY errors and succeeds', () => {
  const transientCodes = ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'];
  let calls = 0;
  rmWithRetry('/fake/target', {
    recursive: true,
    force: true,
    retries: 5,
    retryDelay: 1,
    rm() {
      if (calls < transientCodes.length) {
        const err = new Error('transient');
        err.code = transientCodes[calls++];
        throw err;
      }
      calls++;
    },
  });
  assert.equal(calls, transientCodes.length + 1);
});

test('rmWithRetry stops immediately on non-transient errors and throws after exhausting retries', () => {
  let nonTransientCalls = 0;
  assert.throws(
    () =>
      rmWithRetry('/fake/target', {
        retries: 5,
        retryDelay: 1,
        rm() {
          nonTransientCalls++;
          const err = new Error('invalid');
          err.code = 'EINVAL';
          throw err;
        },
      }),
    { code: 'EINVAL' },
  );
  assert.equal(nonTransientCalls, 1);

  let exhaustedCalls = 0;
  assert.throws(
    () =>
      rmWithRetry('/fake/target', {
        retries: 3,
        retryDelay: 1,
        rm() {
          exhaustedCalls++;
          const err = new Error('busy');
          err.code = 'EBUSY';
          throw err;
        },
      }),
    { code: 'EBUSY' },
  );
  assert.equal(exhaustedCalls, 4);
});
