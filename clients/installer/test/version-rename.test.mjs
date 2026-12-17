import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { closeSync, existsSync, openSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import {
  CancelledError,
  install,
  readState,
  renameVersionDirectory,
  stageVersionDir,
} from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

const denied = (code) => Object.assign(new Error('locked'), { code });

test('version rename tolerates a long scan, reports once and never logs paths', () => {
  let ms = 0;
  let calls = 0;
  const steps = [],
    logs = [];
  renameVersionDirectory('private.partial', 'private', {
    platform: 'win32',
    now: () => ms,
    sleep: (delay) => {
      ms += delay;
    },
    progress: (stage) => steps.push(stage),
    onRename: (entry) => logs.push(entry),
    rename() {
      calls++;
      if (ms < 4500) throw denied(['EPERM', 'EBUSY', 'EACCES'][calls % 3]);
    },
  });
  assert.deepEqual(steps, ['wait-files']);
  assert.ok(calls > 16 && ms >= 4500 && ms < 4750);
  assert.deepEqual(logs, [
    {
      retries: calls - 1,
      elapsedMs: ms,
      outcome: 'succeeded',
      lastCode: ['EPERM', 'EBUSY', 'EACCES'][(calls - 1) % 3],
    },
  ]);
});

test('persistent denial waits at most 30 seconds and keeps the original error', () => {
  for (const code of ['EPERM', 'ENOENT']) {
    const failure = denied(code);
    let ms = 0,
      calls = 0,
      detail;
    assert.throws(
      () =>
        renameVersionDirectory('a', 'b', {
          platform: 'win32',
          now: () => ms,
          sleep(delay) {
            assert.ok(delay > 0 && delay <= 250);
            ms += delay;
          },
          rename() {
            calls++;
            throw failure;
          },
          onRename(entry) {
            detail = entry;
            throw new Error('unavailable log');
          },
        }),
      (error) => error === failure,
    );
    assert.equal(ms, code === 'EPERM' ? 30000 : 0);
    assert.deepEqual(detail, {
      retries: calls - 1,
      elapsedMs: ms,
      outcome: 'failed',
      lastCode: code,
    });
  }
});

test(
  'Windows staging yields to status checks on timeout and keeps the old version',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const base = tempBase(t);
    const root = join(base, 'app');
    const old = buildPayload(base, { name: 'old' });
    install({
      root,
      dataHome: join(base, 'home'),
      payload: old.dir,
      smoke() {},
    });
    const next = buildPayload(base, { name: 'new', pluginVersion: '2.0.0' });
    const target = join(root, 'versions', next.id);
    let offset = 0,
      currentDuringWait,
      detail;
    const clock = performance.now.bind(performance);
    const time = t.mock.method(performance, 'now', () => clock() + offset);
    const original = fs.renameSync;
    const mock = t.mock.method(fs, 'renameSync', (from, to) => {
      if (from === target + '.staging') {
        offset += 15000;
        throw denied('EPERM');
      }
      return original(from, to);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        stageVersionDir({
          root,
          payload: next.dir,
          id: next.id,
          progress() {
            setTimeout(() => {
              currentDuringWait = readState(root).current;
            }, 10);
          },
          onRename(entry) {
            detail = entry;
          },
        }),
        { code: 'EPERM' },
      );
    } finally {
      mock.mock.restore();
      time.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(currentDuringWait, old.id);
    assert.equal(readState(root).current, old.id);
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(target + '.staging'), false);
    assert.equal(detail.outcome, 'failed');
    assert.ok(detail.elapsedMs >= 30000);
  },
);

test(
  'Windows setup and pre-stage recover after a real child handle closes',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const base = tempBase(t);
    const root = join(base, 'app'),
      dataHome = join(base, 'data');
    const setup = { root, dataHome, smoke() {} };
    for (const mode of ['first', 'cancel', 'upgrade', 'stop', 'prestage']) {
      const payload = buildPayload(base, {
        name: mode,
        pluginVersion: mode === 'first' ? '1.0.0' : '2.0.0',
      });
      const previous = readState(root)?.current;
      const target = join(root, 'versions', payload.id);
      const preparing = mode === 'prestage' || mode === 'stop';
      const staging = target + (preparing ? '.staging' : '.partial');
      const controller = new AbortController();
      let heartbeat = false;
      let handle,
        cancelled = false,
        detail;
      const options = {
        ...setup,
        payload: payload.dir,
        id: payload.id,
        signal: controller.signal,
        cancelled: () => cancelled,
        onRename: (entry) => {
          detail = entry;
        },
        progress(stage) {
          if (stage === 'verify-copy')
            handle = openSync(join(staging, 'manifest.json'), 'r');
          if (stage === 'wait-files') {
            if (preparing) {
              setTimeout(() => {
                heartbeat = true;
                if (handle !== undefined) closeSync(handle);
                handle = undefined;
                if (mode === 'stop') controller.abort();
              }, 10);
              return;
            }
            closeSync(handle);
            handle = undefined;
            cancelled = mode === 'cancel';
          }
        },
      };
      try {
        if (preparing) {
          // Holding the payload would prevent moving it into staging. Use a
          // rename hook to open the copied file just before publication.
          const original = fs.renameSync;
          const mock = t.mock.method(fs, 'renameSync', (from, to) => {
            if (from === staging && handle === undefined && !opened) {
              handle = openSync(join(staging, 'manifest.json'), 'r');
              opened = true;
            }
            return original(from, to);
          });
          let opened = false;
          syncBuiltinESMExports();
          try {
            if (mode === 'stop') {
              await assert.rejects(stageVersionDir(options), CancelledError);
              cancelled = true;
            } else assert.equal(await stageVersionDir(options), target);
            assert.equal(heartbeat, true);
          } finally {
            mock.mock.restore();
            syncBuiltinESMExports();
          }
        } else if (mode === 'cancel') {
          assert.throws(() => install(options), CancelledError);
        } else install(options);
      } finally {
        if (handle !== undefined) closeSync(handle);
        handle = undefined;
      }
      assert.equal(detail.outcome, cancelled ? 'cancelled' : 'succeeded');
      assert.equal(existsSync(staging), false);
      assert.equal(existsSync(target), !cancelled);
      assert.equal(
        readState(root).current,
        cancelled || mode === 'prestage' ? previous : payload.id,
      );
    }
  },
);
