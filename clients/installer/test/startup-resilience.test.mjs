import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNTFS, ProcessTree } from '../runtime/process-tree.mjs';
import { createShellAuthOwner } from '../runtime/shell-auth-owner.mjs';
import { startShellAuth } from '../runtime/shell-auth.mjs';
import {
  classifyLaunchError,
  createLaunchLogger,
  launchLogPath,
} from '../runtime/launch-log.mjs';

test('assertNTFS retries transient helper failures and succeeds on 3rd attempt', () => {
  let calls = 0;
  const sleeps = [];
  assertNTFS('C:\\AurigaData', {
    platform: 'win32',
    realPath: (p) => p,
    retryDelays: [10, 20],
    sleep: (ms) => sleeps.push(ms),
    execHelper: () => {
      calls++;
      if (calls === 1)
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      if (calls === 2) throw Object.assign(new Error('exit 1'), { status: 1 });
      return JSON.stringify({ type: 3, fs: 'NTFS', reparse: false });
    },
    runPs: () => {
      throw new Error('PowerShell fallback should not be called');
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 20]);
});

test('assertNTFS falls back to PowerShell after 3 transient helper failures', () => {
  let helperCalls = 0;
  let psCalls = 0;
  assertNTFS('C:\\AurigaData', {
    platform: 'win32',
    realPath: (p) => p,
    retryDelays: [0, 0],
    sleep: () => {},
    targetExists: () => false,
    execHelper: () => {
      helperCalls++;
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    },
    runPs: () => {
      psCalls++;
      return JSON.stringify({ type: 3, fs: 'NTFS' });
    },
  });
  assert.equal(helperCalls, 3);
  assert.equal(psCalls, 1);
});

test('assertNTFS rejects definitive non-NTFS immediately without retry or PowerShell fallback', () => {
  let helperCalls = 0;
  assert.throws(
    () =>
      assertNTFS('D:\\AurigaData', {
        platform: 'win32',
        realPath: (p) => p,
        retryDelays: [10, 20],
        sleep: () => {
          throw new Error('must not sleep on definitive NTFS rejection');
        },
        execHelper: () => {
          helperCalls++;
          return JSON.stringify({ type: 3, fs: 'exFAT', reparse: false });
        },
        runPs: () => {
          throw new Error('must not fall back to PowerShell');
        },
      }),
    /only local fixed NTFS volumes are supported/,
  );
  assert.equal(helperCalls, 1);
});

test('assertNTFS propagates helper error code and detail when fallback also fails', () => {
  let caught;
  try {
    assertNTFS('C:\\AurigaData', {
      platform: 'win32',
      realPath: (p) => p,
      retryDelays: [0, 0],
      sleep: () => {},
      execHelper: () => {
        throw Object.assign(new Error('helper locked'), {
          code: 'EBUSY',
          status: 32,
        });
      },
      runPs: () => {
        throw new Error('ps failed');
      },
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught);
  const classified = classifyLaunchError(caught, 'ntfs_check');
  assert.equal(classified.reason, 'file_busy');
  assert.equal(classified.code, 'EBUSY');
  assert.equal(classified.detail, 'code:EBUSY|exit:32');
});

test('createShellAuthOwner retries acl_failed with bounded backoff and recovers', async () => {
  const scheduled = [];
  let attempts = 0;
  const fakeAuth = { close: async () => {} };
  const owner = createShellAuthOwner({
    start: async (onFailure) => {
      attempts++;
      if (attempts <= 2) {
        onFailure('acl_failed');
        return undefined;
      }
      return fakeAuth;
    },
    schedule: (fn, ms) => {
      const entry = { fn, ms };
      scheduled.push(entry);
      return entry;
    },
    cancel: () => {},
    now: () => 10000,
  });

  await owner.start();
  assert.equal(owner.failure, 'acl_failed');
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 2000);

  scheduled[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(owner.failure, 'acl_failed');
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].ms, 4000);

  scheduled[1].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(owner.auth, fakeAuth);
  assert.equal(owner.failure, undefined);
  await owner.close();
});

test('createShellAuthOwner stops auto-retrying acl_failed after 5 attempts but allows manual retry', async () => {
  const scheduled = [];
  let attempts = 0;
  let clock = 10000;
  const owner = createShellAuthOwner({
    start: async (onFailure) => {
      attempts++;
      onFailure('acl_failed');
      return undefined;
    },
    schedule: (fn, ms) => {
      const entry = { fn, ms };
      scheduled.push(entry);
      return entry;
    },
    cancel: () => {},
    now: () => clock,
  });

  await owner.start();
  for (let i = 0; i < 5; i++) {
    assert.equal(scheduled.length, i + 1);
    scheduled[i].fn();
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual(
    scheduled.map((s) => s.ms),
    [2000, 4000, 8000, 16000, 30000],
  );
  assert.equal(attempts, 6);
  // No 6th automatic retry scheduled, but manual retry is still permitted.
  clock += 10000;
  await owner.requestRetry();
  assert.equal(attempts, 7);
  await owner.close();
});

test('startShellAuth retries transient EBUSY and logs detailed failure fields to desktop-launch.jsonl', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'auriga-shell-auth-resilience-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = createLaunchLogger(home, { bootId: () => 'boot-test-1' });

  let retryCalls = 0;
  const okAuth = { close: async () => {} };
  const recovered = await startShellAuth({
    root: home,
    dataHome: home,
    dir: home,
    log,
    retryDelays: [0, 0],
    startDesktopAuthImpl: async () => {
      retryCalls++;
      if (retryCalls < 3)
        throw Object.assign(new Error('helper locked'), { code: 'EBUSY' });
      return okAuth;
    },
  });
  assert.equal(recovered, okAuth);
  assert.equal(retryCalls, 3);

  let reportedFailure;
  const failed = await startShellAuth({
    root: home,
    dataHome: home,
    dir: home,
    log,
    retryDelays: [0],
    onFailure: (f) => {
      reportedFailure = f;
    },
    startDesktopAuthImpl: async () => {
      throw Object.assign(new Error('secure failed (secure:acl_busy)'), {
        aurigaStartupStage: 'vault',
      });
    },
  });
  assert.equal(failed, undefined);
  assert.equal(reportedFailure, 'acl_failed');

  const lines = readFileSync(launchLogPath(home), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const failRecord = lines.find(
    (entry) => entry.stage === 'shell_auth_start' && entry.phase === 'fail',
  );
  assert.ok(failRecord);
  assert.equal(failRecord.startup_stage, 'vault');
  assert.equal(failRecord.auth_failure, 'acl_failed');
  assert.equal(failRecord.detail, 'secure:acl_busy');
});

function stoppingTree(t, inventory) {
  const home = mkdtempSync(join(tmpdir(), 'auriga-stop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = { pid: 4321, parent: 1, createdAt: '2026-12-01T00:00:00.000Z' };
  const tree = new ProcessTree(home, () => inventory(root));
  tree.record.root = root;
  const waits = [],
    signals = [];
  const options = {
    platform: 'win32',
    run(command, args) {
      assert.equal(command, 'taskkill.exe');
      signals.push(args[1]);
      return { status: 0 };
    },
    wait(ms) {
      waits.push(ms);
    },
  };
  return { tree, root, options, waits, signals };
}

for (const status of [0, 1]) {
  test(`Windows exit confirmation tolerates a retiring PID after taskkill status ${status}, without killing it twice`, async (t) => {
    let i = 0;
    const { tree, options, waits, signals } = stoppingTree(t, (root) =>
      ++i <= 3 ? [root] : [],
    );
    const kill = options.run;
    options.run = (...args) => ({ ...kill(...args), status });
    await tree.stopTree(options);
    assert.deepEqual(signals, ['4321']);
    assert.deepEqual(waits, [50]);
    assert.equal(tree.record.root, null);
    assert.deepEqual(tree.record.children, []);
  });
  test(`Windows stop remains closed for a live writer after taskkill status ${status}`, async (t) => {
    const { tree, root, options, waits, signals } = stoppingTree(t, (root) => [
      root,
    ]);
    const kill = options.run;
    options.run = (...args) => ({ ...kill(...args), status });
    await assert.rejects(
      tree.stopTree(options),
      status
        ? /owned process tree stop failed/
        : /owned processes remain alive/,
    );
    assert.deepEqual(signals, ['4321']);
    assert.equal(waits.length, 4);
    assert.ok(waits.reduce((a, b) => a + b) <= 1000);
    assert.deepEqual(tree.record.root, root);
  });
}
for (const status of [0, 1]) {
  test(`Windows stop tracks descendants first seen during confirmation after taskkill status ${status}`, async (t) => {
    let n = 0;
    const child = {
      pid: 5555,
      parent: 4321,
      createdAt: '2026-12-01T00:00:01.000Z',
    };
    const grandchild = {
      pid: 6666,
      parent: 5555,
      createdAt: '2026-12-01T00:00:02.000Z',
    };
    const { tree, options, signals } = stoppingTree(t, (root) => {
      n++;
      if (n <= 2) return [root];
      if (n === 3) return [root, child];
      if (n === 4) return [child, grandchild];
      return [grandchild];
    });
    const kill = options.run;
    options.run = (...args) => ({ ...kill(...args), status });
    await assert.rejects(
      tree.stopTree(options),
      /owned processes remain alive/,
    );
    assert.deepEqual(signals, ['4321']);
    assert.ok(tree.stoppedWriters.some((p) => p.pid === child.pid));
    assert.ok(tree.record.children.some((p) => p.pid === grandchild.pid));
    const record = JSON.parse(readFileSync(tree.file, 'utf8'));
    assert.ok(record.children.some((p) => p.pid === grandchild.pid));
    assert.equal(await tree.isStopped(), false);
  });
}
test('Windows stop retains a child appearing just before taskkill and accepts its eventual exit', async (t) => {
  let n = 0;
  const child = {
    pid: 5555,
    parent: 4321,
    createdAt: '2026-12-01T00:00:01.000Z',
  };
  const { tree, options, signals, waits } = stoppingTree(t, (root) => {
    if (++n === 1) return [root];
    if (n === 2) return [root, child];
    if (n === 3) return [child];
    return [];
  });
  await tree.stopTree(options);
  assert.deepEqual(signals, ['4321']);
  assert.deepEqual(waits, [50]);
  assert.ok(tree.stoppedWriters.some((p) => p.pid === child.pid));
});
for (const kind of ['tracked', 'child']) {
  test(`Windows stop cannot prove that an unreadable ${kind} process exited`, async (t) => {
    let n = 0;
    const { tree, root, options, signals } = stoppingTree(t, (root) => {
      if (++n <= 2) return [root];
      const missing = {
        pid: kind === 'tracked' ? root.pid : 5555,
        parent: kind === 'tracked' ? 1 : root.pid,
        createdAt: null,
      };
      return kind === 'tracked' ? [missing] : [root, missing];
    });
    await assert.rejects(
      tree.stopTree(options),
      /managed process identity unavailable/,
    );
    assert.deepEqual(signals, ['4321']);
    assert.deepEqual(tree.record.root, root);
  });
}
test('Windows stop ignores unrelated restricted processes and older children of a recycled PID', async (t) => {
  let n = 0;
  const { tree, options, signals } = stoppingTree(t, (root) => [
    { pid: 4, parent: 0, createdAt: null },
    { pid: 123, parent: root.pid, createdAt: '2025-01-01T00:00:00.000Z' },
    ...(++n <= 2 ? [root] : []),
  ]);
  await tree.stopTree(options);
  assert.deepEqual(signals, ['4321']);
  assert.equal(tree.record.root, null);
});

test('Windows stop does not signal a reused PID, or add a wait to the clean path', async (t) => {
  let reads = 0;
  const { tree, options, signals, waits } = stoppingTree(t, (root) => [
    ++reads === 1 ? root : { ...root, createdAt: '2026-12-01T00:05:00.000Z' },
  ]);
  await tree.stopTree(options);
  assert.deepEqual(signals, []);
  assert.deepEqual(waits, []);
  assert.equal(tree.record.root, null);
});
test('Windows stop preserves the process journal when the confirmation inventory fails', async (t) => {
  let reads = 0;
  const { tree, root, options, signals, waits } = stoppingTree(t, (root) => {
    if (++reads === 4) throw new Error('inventory unavailable');
    return [root];
  });
  await assert.rejects(tree.stopTree(options), /inventory unavailable/);
  assert.deepEqual(signals, ['4321']);
  assert.deepEqual(waits, [50]);
  assert.deepEqual(tree.record.root, root);
});

test('ProcessTree.reapOrphanDsh terminates only orphan bundled DSH node under the same root', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'auriga-reap-orphan-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const killed = [];
  const tree = new ProcessTree(home, () => [
    {
      pid: process.pid,
      parent: 100,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine:
        'node.exe C:\\AurigaApp\\versions\\v2\\auriga\\runtime\\desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 4001,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v1\\upstream\\node\\node.exe',
      commandLine:
        'C:\\AurigaApp\\versions\\v1\\upstream\\node\\node.exe C:\\AurigaApp\\versions\\v1\\auriga\\runtime\\desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 4002,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\OtherInstall\\versions\\v1\\upstream\\node\\node.exe',
      commandLine:
        'C:\\OtherInstall\\versions\\v1\\upstream\\node\\node.exe desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 4003,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine:
        'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe some-helper.mjs',
    },
    {
      pid: 4004,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      // Bare --profile must not be treated as DSH identity.
      commandLine:
        'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe helper.mjs --profile cpu',
    },
    {
      pid: 4005,
      parent: 7777, // live parent outside launcher tree
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine: '', // unavailable cmdline + live parent → leave alone
    },
    {
      pid: 7777,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\Windows\\System32\\svchost.exe',
    },
    {
      pid: 4006,
      parent: 9999, // parent missing from list → true orphan
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v1\\upstream\\node\\node.exe',
      commandLine: '',
    },
    {
      pid: 4007,
      parent: process.pid, // launcher child / grandchild path
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine:
        'node.exe C:\\AurigaApp\\versions\\v2\\auriga\\runtime\\desktop-dsh.mjs --profile auriga',
    },
  ]);
  const count = await tree.reapOrphanDsh('C:\\AurigaApp', {
    platform: 'win32',
    kill: async (proc) => {
      killed.push(proc.pid);
    },
  });
  assert.equal(count, 2);
  assert.deepEqual(
    killed.sort((a, b) => a - b),
    [4001, 4006],
  );
});

test('assertNTFS rejects definitive reparse point immediately without retry or PowerShell fallback', () => {
  let helperCalls = 0;
  assert.throws(
    () =>
      assertNTFS('C:\\AurigaData', {
        platform: 'win32',
        realPath: (p) => p,
        retryDelays: [10, 20],
        sleep: () => {
          throw new Error('must not sleep on definitive reparse rejection');
        },
        execHelper: () => {
          helperCalls++;
          return JSON.stringify({
            type: 3,
            fs: 'NTFS',
            reparse: true,
            reparsePath: 'C:\\AurigaData',
          });
        },
        runPs: () => {
          throw new Error('must not fall back to PowerShell');
        },
      }),
    /reparse point rejected/,
  );
  assert.equal(helperCalls, 1);
});

test('startShellAuth does not retry permanent reparse errors even when paired with EPERM', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'auriga-shell-auth-reparse-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let calls = 0;
  let failure;
  const result = await startShellAuth({
    root: home,
    dataHome: home,
    dir: home,
    retryDelays: [0, 0],
    onFailure: (f) => {
      failure = f;
    },
    startDesktopAuthImpl: async () => {
      calls++;
      throw Object.assign(new Error('secure:reparse path rejected'), {
        code: 'EPERM',
      });
    },
  });
  assert.equal(result, undefined);
  assert.equal(failure, 'reparse_rejected');
  assert.equal(calls, 1);
});

test('ProcessTree.reapOrphanDsh excludes ancestor processes and tracked root process', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'auriga-reap-exclude-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const killed = [];
  const tree = new ProcessTree(home, () => [
    {
      pid: 100,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v1\\upstream\\node\\node.exe',
      commandLine: 'node.exe desktop-dsh.mjs --profile auriga',
    },
    {
      pid: process.pid,
      parent: 100,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine: 'node.exe desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 5001,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine: 'node.exe desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 5002,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v1\\upstream\\node\\node.exe',
      commandLine: 'node.exe desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 5003,
      parent: process.pid,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: 'C:\\AurigaApp\\versions\\v2\\upstream\\node\\node.exe',
      commandLine: 'node.exe helper-not-dsh.mjs',
    },
  ]);
  tree.record.root = {
    pid: 5001,
    createdAt: '2026-12-08T00:00:00.000Z',
  };
  tree.record.children = [{ pid: 5003, createdAt: '2026-12-08T00:00:00.000Z' }];
  const count = await tree.reapOrphanDsh('C:\\AurigaApp', {
    platform: 'win32',
    kill: async (proc) => {
      killed.push(proc.pid);
    },
  });
  assert.equal(count, 1);
  assert.deepEqual(killed, [5002]);
});

test('ProcessTree.reapOrphanDsh matches Linux bundled node path and cmdline markers', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'auriga-reap-linux-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const killed = [];
  const tree = new ProcessTree(home, () => [
    {
      pid: process.pid,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: '/opt/auriga/versions/v1/upstream/node/bin/node',
      commandLine:
        'node /opt/auriga/versions/v1/auriga/runtime/desktop-dsh.mjs --profile auriga',
    },
    {
      pid: 6001,
      parent: 1,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: '/opt/auriga/versions/v1/upstream/node/bin/node',
      commandLine:
        'node /opt/auriga/versions/v1/auriga/runtime/dsh-shutdown.mjs',
    },
    {
      pid: 6002,
      parent: process.pid,
      createdAt: '2026-12-08T00:00:00.000Z',
      executable: '/opt/auriga/versions/v1/upstream/node/bin/node',
      commandLine: '', // unavailable cmdline + launcher parent → must not kill
    },
  ]);
  const count = await tree.reapOrphanDsh('/opt/auriga', {
    platform: 'linux',
    kill: async (proc) => {
      killed.push(proc.pid);
    },
  });
  assert.equal(count, 1);
  assert.deepEqual(killed, [6001]);
});
