import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { closeSync, existsSync, openSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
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
  'Windows setup and pre-stage recover after a real child handle closes',
  {
    skip: process.platform !== 'win32',
  },
  (t) => {
    const base = tempBase(t);
    const root = join(base, 'app'),
      dataHome = join(base, 'data');
    const setup = { root, dataHome, smoke() {} };
    for (const mode of ['first', 'cancel', 'upgrade', 'prestage']) {
      const payload = buildPayload(base, {
        name: mode,
        pluginVersion: mode === 'first' ? '1.0.0' : '2.0.0',
      });
      const previous = readState(root)?.current;
      const target = join(root, 'versions', payload.id);
      const staging = target + (mode === 'prestage' ? '.staging' : '.partial');
      let handle,
        cancelled = false,
        detail;
      const options = {
        ...setup,
        payload: payload.dir,
        id: payload.id,
        cancelled: () => cancelled,
        onRename: (entry) => {
          detail = entry;
        },
        progress(stage) {
          if (stage === 'verify-copy')
            handle = openSync(join(staging, 'manifest.json'), 'r');
          if (stage === 'wait-files') {
            closeSync(handle);
            handle = undefined;
            cancelled = mode === 'cancel';
          }
        },
      };
      try {
        if (mode === 'prestage') {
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
            assert.equal(stageVersionDir(options), target);
          } finally {
            mock.mock.restore();
            syncBuiltinESMExports();
          }
        } else if (mode === 'cancel') {
          assert.throws(() => install(options), CancelledError);
        } else install(options);
      } finally {
        if (handle !== undefined) closeSync(handle);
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
