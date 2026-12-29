import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  install,
  readState,
  versionDir,
  rollback,
  recover,
  CrashError,
} from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';
import { transferLock } from '../runtime/update-state.mjs';

function layout(t) {
  const base = tempBase(t);
  const root = join(base, 'app');
  const dataHome = join(base, 'home');
  const versions = join(root, 'versions');
  const backups = join(dataHome, 'profile-backups/auriga');
  const make = (v) =>
    buildPayload(base, {
      name: String(v),
      pluginVersion: `1.0.${v}`,
      isolated: true,
    });
  const put = (payload, extra) =>
    install({ root, dataHome, payload: payload.dir, smoke() {}, ...extra });
  return { root, dataHome, versions, backups, make, put, base };
}

const retired = (dir) =>
  readdirSync(dir)
    .filter((name) => name.startsWith('.retired-'))
    .map((name) => join(dir, name));

test('committing an upgrade retires history without deleting it and keeps active, rollback, queued and staging directories', async (t) => {
  const { root, dataHome, versions, backups, make, put } = layout(t);
  const [a, b, c, queued] = [0, 1, 2, 3].map(make);
  put(a);
  put(b);
  const savedLog = versionDir(root, a.id) + '.runtime-logs';
  mkdirSync(savedLog);
  writeFileSync(join(savedLog, 'example.log'), 'old');
  const keep = [
    b.id,
    c.id,
    b.id + '.runtime-logs',
    queued.id,
    queued.id + '.runtime-logs',
    queued.id + '.staging',
    'unknown',
  ];
  for (const name of keep.slice(2)) mkdirSync(join(versions, name));
  mkdirSync(join(root, 'desktop-pending'));
  writeFileSync(
    join(root, 'desktop-pending/prepared.json'),
    JSON.stringify({ packageId: queued.id }),
  );
  const timings = [],
    steps = [];
  put(c, {
    onTiming: (info) => timings.push(info),
    progress: (stage) => steps.push(stage),
  });
  assert.ok(steps.indexOf('profile-backup') > steps.indexOf('verify'));
  assert.ok(steps.indexOf('profile') > steps.indexOf('profile-backup'));
  assert.equal(existsSync(join(root, 'txn.json')), false);
  assert.equal(readState(root).previous, b.id);
  assert.equal(existsSync(versionDir(root, a.id)), false);
  const moved = retired(versions);
  assert.equal(moved.length, 2);
  assert.ok(moved.some((dir) => existsSync(join(dir, 'manifest.json'))));
  assert.ok(moved.some((dir) => existsSync(join(dir, 'example.log'))));
  assert.ok(
    timings.some((x) => x.stage === 'profile-backup' && x.elapsedMs >= 0),
  );
  assert.ok(
    timings.some((x) => x.stage === 'commit-pointers' && x.elapsedMs >= 0),
  );
  assert.ok(
    timings.some((x) => x.stage === 'history-retire' && x.versions === 2),
  );
  const { pruneRetiredHistory } =
    await import('../runtime/install-history.mjs');
  const reports = [];
  await pruneRetiredHistory(root, dataHome, {
    onTiming: (x) => reports.push(x),
  });
  assert.deepEqual(retired(versions), []);
  assert.deepEqual(retired(backups), []);
  for (const name of keep) assert.ok(existsSync(join(versions, name)), name);
  assert.ok(
    reports.some(
      (x) => x.stage === 'history-prune' && x.removed === 2 && x.elapsedMs >= 0,
    ),
  );
  assert.equal(rollback({ root, smoke() {} }).current, b.id);
});

test('committed recovery retires only old completed profile snapshots and can resume interrupted cleanup', async (t) => {
  const { root, dataHome, versions, backups, make, put } = layout(t);
  const releases = [0, 1, 2, 3, 4].map(make);
  put(releases[0]);
  for (let i = 1; i <= 3; i++) {
    put(releases[i]);
    const previous = join(backups, releases[i - 1].id);
    utimesSync(previous, 100 + i, 100 + i);
  }
  mkdirSync(join(backups, 'manual'));
  mkdirSync(join(backups, 'other.partial'));
  const incomplete = join(backups, make(9).id);
  mkdirSync(incomplete);
  assert.throws(
    () =>
      put(releases[4], {
        fault(point) {
          if (point === 'after-current-txt') throw new CrashError('power loss');
        },
      }),
    CrashError,
  );
  assert.equal(recover(root), true);
  assert.equal(recover(root), false);
  assert.equal(retired(backups).length, 1);
  assert.equal(
    readFileSync(join(retired(backups)[0], '.complete'), 'utf8'),
    releases[0].id,
  );
  for (const v of releases.slice(1, 4))
    assert.ok(existsSync(join(backups, v.id, '.complete')));
  const { pruneRetiredHistory } =
    await import('../runtime/install-history.mjs');
  const cancelled = new AbortController();
  cancelled.abort();
  await pruneRetiredHistory(root, dataHome, { signal: cancelled.signal });
  assert.equal(retired(backups).length, 1);
  assert.equal(retired(versions).length, 3);
  await pruneRetiredHistory(root, dataHome);
  assert.deepEqual(retired(backups), []);
  assert.deepEqual(retired(versions), []);
  for (const path of [
    incomplete,
    join(backups, 'manual'),
    join(backups, 'other.partial'),
  ])
    assert.ok(existsSync(path));
});

test('malformed pending metadata does not discard a prepared version and a stop can interrupt an active cleanup', async (t) => {
  const { root, dataHome, versions, make, put } = layout(t);
  const [a, b, c, d] = [0, 1, 2, 3].map(make);
  put(a);
  put(b);
  mkdirSync(join(root, 'desktop-pending'));
  const pending = join(root, 'desktop-pending/prepared.json');
  writeFileSync(pending, '{');
  put(c);
  assert.ok(existsSync(versionDir(root, a.id)));
  assert.deepEqual(retired(versions), []);
  rmSync(pending);
  put(d);
  const moved = retired(versions);
  assert.equal(moved.length, 2);
  const { pruneRetiredHistory } =
    await import('../runtime/install-history.mjs');
  const controller = new AbortController();
  const reports = [];
  const pruning = pruneRetiredHistory(root, dataHome, {
    signal: controller.signal,
    onTiming: (x) => reports.push(x),
  });
  controller.abort();
  await pruning;
  assert.ok(reports.some((x) => x.interrupted));
  assert.deepEqual(retired(versions), moved);
  await pruneRetiredHistory(root, dataHome);
  assert.deepEqual(retired(versions), []);
});

test('startup recovery commits while a transfer owns an unpublished prepared version', (t) => {
  const { root, versions, make, put } = layout(t);
  const [a, b, c, pending] = [0, 1, 2, 3].map(make);
  put(a);
  put(b);
  assert.throws(
    () =>
      put(c, {
        fault(point) {
          if (point === 'after-current-txt') throw new CrashError('power loss');
        },
      }),
    CrashError,
  );
  const release = transferLock(root);
  try {
    // stageVersionDir has published the verified directory, but the tray is
    // still doing its smoke check before publishing prepared.json.
    const target = versionDir(root, pending.id);
    renameSync(pending.dir, target);
    assert.equal(recover(root), true);
    assert.equal(recover(root), false);
    assert.equal(readState(root).current, c.id);
    assert.equal(readState(root).previous, b.id);
    assert.equal(existsSync(join(root, 'txn.json')), false);
    assert.ok(existsSync(join(target, 'manifest.json')));
    assert.deepEqual(retired(versions), []);
    assert.throws(() => transferLock(root), { code: 'desktop.in_use' });
    mkdirSync(join(root, 'desktop-pending'));
    writeFileSync(
      join(root, 'desktop-pending/prepared.json'),
      JSON.stringify({ packageId: pending.id }),
    );
  } finally {
    release();
  }
  put(make(4));
  assert.ok(existsSync(join(versionDir(root, pending.id), 'manifest.json')));
  assert.equal(retired(versions).length, 2);
});

test('interrupting cleanup after one file is removed keeps the remaining history resumable', async (t) => {
  const { root, dataHome, versions, make, put } = layout(t);
  const a = make(0),
    b = make(1),
    c = make(2);
  put(a);
  put(b);
  put(c);
  const [dir] = retired(versions);
  const files = ['00.old', '01.old', '02.old'].map((name) => join(dir, name));
  for (const file of files) writeFileSync(file, 'old');
  const { pruneRetiredHistory } =
    await import('../runtime/install-history.mjs');
  const reports = [];
  // Observe actual filesystem changes, independent of directory order, clocks
  // and how fast the filesystem happens to complete the pending operation.
  const signal = {
    get aborted() {
      return files.some((file) => !existsSync(file));
    },
  };
  await pruneRetiredHistory(root, dataHome, {
    signal,
    onTiming: (r) => reports.push(r),
  });
  assert.equal(files.filter(existsSync).length, 2);
  assert.ok(reports.some((r) => r.interrupted && r.removed === 0));
  await pruneRetiredHistory(root, dataHome);
  assert.deepEqual(retired(versions), []);
  for (const release of [b, c])
    assert.ok(existsSync(join(versionDir(root, release.id), 'manifest.json')));
});

test('history cleanup refuses redirected locations and never descends into links', async (t) => {
  const { root, dataHome, base, versions, backups, put, make } = layout(t);
  const [a, b, c] = [0, 1, 2].map(make);
  put(a);
  put(b);
  put(c);
  const outside = join(base, 'outside');
  mkdirSync(outside);
  const keep = join(outside, 'user.txt');
  writeFileSync(keep, 'keep');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, join(retired(versions)[0], 'link'), type);
  const reserved = '.retired-c25b310b-2938-43e6-936a-d98b5d02e394';
  symlinkSync(outside, join(versions, reserved), type);
  const original = backups + '.orig';
  renameSync(backups, original);
  symlinkSync(outside, backups, type);
  mkdirSync(join(outside, reserved));
  writeFileSync(join(outside, reserved, 'user'), 'keep');
  const { pruneRetiredHistory } =
    await import('../runtime/install-history.mjs');
  await pruneRetiredHistory(root, dataHome);
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  assert.equal(readFileSync(join(outside, reserved, 'user'), 'utf8'), 'keep');
  assert.equal(existsSync(join(versions, reserved)), true);
  rmSync(backups);
  renameSync(original, backups);
});
