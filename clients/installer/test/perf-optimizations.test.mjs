import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { compileHelper, makeExe } from '../scripts/make-exe.mjs';
import {
  verifyPackage,
  verifyPackageAsync,
  verifyPackageManifest,
} from '../runtime/verify.mjs';
import {
  readSetupEntry,
  readSetupManifest,
  unpackSetup,
} from '../runtime/setup-archive.mjs';
import { install, launchEnv, stageVersionDir } from '../runtime/core.mjs';
import { extractArchive } from '../runtime/update.mjs';
import { createControl } from '../runtime/tray-control.mjs';
import { superviseDsh } from '../runtime/desktop-supervision.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

const windows = process.platform === 'win32';

test('startup verification still checks every listed byte, including scoped modules and missing runtimes', async (t) => {
  const base = tempBase(t);
  const { dir, manifest } = buildPayload(base, {
    isolated: true,
    pythonContent: 'x'.repeat(512 * 1024),
  });
  const fast = () => verifyPackageAsync(dir, { trees: false });
  const file = join(dir, 'runtime/python/python.exe');
  assert.deepEqual(await fast(), manifest);
  for (const content of [
    'x'.repeat(512 * 1024 - 1),
    'x'.repeat(512 * 1024) + 'x',
    'x'.repeat(512 * 1024 - 1) + 'y',
  ]) {
    writeFileSync(file, content);
    await assert.rejects(fast, { code: 'desktop.python_runtime_modified' });
  }
  rmSync(file);
  await assert.rejects(fast, {
    code: 'desktop.python_runtime_modified',
    message: /listed file missing/,
  });
  writeFileSync(file, 'x'.repeat(512 * 1024));
  for (const extra of [
    'auriga/runtime',
    'upstream/app/node_modules/auriga-dsh',
    'upstream/app/node_modules/dsh-memwiki',
  ]) {
    const directory = join(dir, extra);
    mkdirSync(directory, { recursive: true });
    const unexpected = join(directory, 'not-listed.js');
    writeFileSync(unexpected, 'x');
    await assert.rejects(fast, /unlisted file in package/);
    rmSync(unexpected);
  }
  const pinned = join(dir, 'tools/pnpm/node_modules/pnpm/extra.js');
  writeFileSync(pinned, 'x');
  assert.equal((await fast()).id, manifest.id);
  await assert.rejects(
    () => verifyPackageAsync(dir),
    /distributed files differ/,
  );
});

test('verifyPackageAsync matches verifyPackage for valid and tampered payloads', async (t) => {
  const base = tempBase(t);
  const { dir: payload } = buildPayload(base, { pythonContent: 'py-bin' });
  const syncManifest = verifyPackage(payload);
  const asyncManifest = await verifyPackageAsync(payload);
  assert.deepEqual(asyncManifest, syncManifest);

  // Tamper a python runtime file and confirm error code parity.
  writeFileSync(join(payload, 'runtime/python/python.exe'), 'tampered');
  await assert.rejects(
    () => verifyPackageAsync(payload, { trees: false }),
    (err) => err?.code === 'desktop.python_runtime_modified',
  );
});

test(
  'readSetupManifest peeks manifest.json directly from AURZIP01 exe without full extract',
  { skip: !windows, timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const stageRoot = join(base, 'pkg-stage');
    mkdirSync(stageRoot, { recursive: true });
    const { dir: stagePayload } = buildPayload(stageRoot, {
      name: 'inner',
      pluginVersion: '2.3.4',
    });
    const properStage = join(base, 'proper-stage');
    mkdirSync(properStage, { recursive: true });
    const targetPayload = join(properStage, 'payload');
    execFileSync('cmd.exe', ['/c', 'move', stagePayload, targetPayload], {
      windowsHide: true,
    });
    assert.ok(existsSync(join(targetPayload, 'manifest.json')));

    const exe = join(base, 'setup.exe');
    makeExe({ stage: properStage, out: exe });
    const expected = JSON.parse(
      readFileSync(join(targetPayload, 'manifest.json'), 'utf8'),
    );
    const peeked = readSetupManifest(exe);
    assert.equal(peeked.id, expected.id);
    assert.equal(peeked.bundleVersion, '2.3.4');

    // Also verify extractArchive with hardlink reuse preserves identical inodes.
    const extractDir = join(base, 'extracted');
    const extractedPayload = extractArchive(exe, extractDir, {
      reuse: {
        sourceDir: targetPayload,
        subtrees: ['upstream/app/node_modules', 'upstream/node'],
      },
    });
    const srcStat = statSync(join(targetPayload, 'upstream/node/node.exe'), {
      bigint: true,
    });
    const dstStat = statSync(join(extractedPayload, 'upstream/node/node.exe'), {
      bigint: true,
    });
    assert.equal(dstStat.ino, srcStat.ino);
    assert.equal(verifyPackage(extractedPayload).id, expected.id);
  },
);

test('tray stop signal wakes superviseDsh immediately instead of waiting full poll interval', async () => {
  const input = new PassThrough();
  const control = createControl({ input, write: () => {} });
  let stopSent = false;
  const child = new EventEmitter();
  child.pid = 0;
  child.connected = true;
  child.send = (msg, cb) => {
    if (msg?.aurigaDesktop === 'stop') {
      stopSent = true;
      setTimeout(() => child.emit('exit', 0), 0);
    }
    cb?.();
  };

  const startedAt = Date.now();
  setTimeout(() => {
    input.write('stop\n');
  }, 40);

  const code = await superviseDsh({
    start: () => child,
    stopRequested: () => control.requested,
    stopSignal: control.signal,
    tree: {
      attach() {},
      refresh() {
        return [];
      },
      async stopTree() {},
    },
    supervisor: {
      async reconcile() {
        return {};
      },
    },
    session: { child() {} },
    notify() {},
  });

  const elapsed = Date.now() - startedAt;
  assert.equal(code, 0);
  assert.equal(stopSent, true);
  assert.ok(
    elapsed < 600,
    `expected fast stop wake-up (<600ms), got ${elapsed}ms`,
  );
});

test(
  'native inventory rejects an interrupted snapshot and keeps unreadable PIDs',
  { skip: !windows, timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const helper = readFileSync(
      new URL('../windows/helper/WinHelper.cs', import.meta.url),
      'utf8',
    ).replaceAll('\r\n', '\n');
    const query = helper.slice(
      helper.indexOf(
        '    static List<Dictionary<string, object>> QueryProcList(',
      ),
      helper.indexOf('    static int ProcList('),
    );
    const endCode = helper.match(/const int ERROR_NO_MORE_FILES = \d+;/)?.[0];
    assert.match(query, /Process32NextW/);
    assert.ok(endCode);
    const source = join(base, 'ProcessInventory.cs'),
      exe = join(base, 'ProcessInventory.exe');
    // Compile the shipping enumeration loop with deterministic Win32 results.
    writeFileSync(
      source,
      `
using System;
using System.Collections.Generic;
static class Inventory {
    ${endCode}
    const int TH32CS_SNAPPROCESS = 2;
    static int mode;
    struct PROCESSENTRY32W { public uint dwSize, th32ProcessID, th32ParentProcessID; }
    static class Marshal {
        public static int SizeOf(Type type) { return 1; }
        public static int GetLastWin32Error() { return mode == 1 ? 5 : 18; }
    }
    static IntPtr CreateToolhelp32Snapshot(int flag, int pid) { return new IntPtr(1); }
    static bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32W entry) {
        entry.th32ProcessID=300;
        entry.th32ParentProcessID=200;
        return mode != 0;
    }
    static bool Process32NextW(IntPtr snap, ref PROCESSENTRY32W entry) { return false; }
    static bool QueryProcessDetails(uint pid, out string created, out string exe) {
        created = null; exe = null; return false;
    }
    static void CloseHandle(IntPtr snap) {}
    ${query}
    public static int Main() {
        for(mode=0;mode<2;mode++) {
            try { QueryProcList(); return 1; }
            catch(InvalidOperationException) {}
        }
        var list=QueryProcList();
        return list.Count==1 && (int)list[0]["pid"]==300 && (int)list[0]["parent"]==200 && list[0]["createdAt"]==null ? 0:2;
    }
}`,
    );
    const csc = join(
      process.env.WINDIR || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    execFileSync(csc, ['/nologo', '/out:' + exe, source], {
      windowsHide: true,
      timeout: 30000,
    });
    execFileSync(exe, [], { windowsHide: true, timeout: 10000 });
  },
);

test(
  'native WinHelper compiles and executes ntfs-check, boot-id, proc-info and startup-probe',
  { skip: !windows, timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const helper = compileHelper(join(base, 'auriga-win-helper.exe'));
    assert.ok(existsSync(helper));

    const bootId = execFileSync(helper, ['boot-id'], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    assert.match(bootId, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/);

    const ntfs = JSON.parse(
      execFileSync(helper, ['ntfs-check', base], {
        encoding: 'utf8',
        windowsHide: true,
      }),
    );
    assert.equal(ntfs.type, 3);
    assert.equal(ntfs.fs, 'NTFS');
    assert.equal(ntfs.reparse, false);

    const selfInfo = JSON.parse(
      execFileSync(helper, ['proc-info', String(process.pid)], {
        encoding: 'utf8',
        windowsHide: true,
      }),
    );
    assert.equal(selfInfo.pid, process.pid);
    assert.match(
      selfInfo.createdAt,
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}0Z$/,
    );

    const probe = JSON.parse(
      execFileSync(helper, ['startup-probe', base], {
        encoding: 'utf8',
        windowsHide: true,
      }),
    );
    assert.equal(probe.bootId, bootId);
    assert.equal(probe.ntfs.fs, 'NTFS');
    assert.ok(
      Array.isArray(probe.processes) &&
        probe.processes.some((p) => p.pid === process.pid),
    );

    const list = JSON.parse(
      execFileSync(helper, ['proc-list'], {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      }),
    );
    assert.ok(Array.isArray(list) && list.some((p) => p.pid === process.pid));

    const pyDir = join(base, 'py-protected');
    execFileSync(helper, ['protect-python', pyDir, 'create'], {
      windowsHide: true,
    });
    assert.ok(existsSync(pyDir));
    execFileSync(helper, ['protect-python', pyDir, 'seal'], {
      windowsHide: true,
    });

    const dataDir = join(base, 'data-grant');
    mkdirSync(dataDir, { recursive: true });
    execFileSync(helper, ['grant-modify', dataDir], { windowsHide: true });

    const lnkPath = join(base, 'Auriga Test.lnk');
    const targetPath = join(base, 'auriga-desktop.cmd');
    writeFileSync(targetPath, '@echo off\r\n');
    execFileSync(
      helper,
      ['shortcut-save', lnkPath, targetPath, base, 'Auriga DSH', ''],
      { windowsHide: true },
    );
    assert.ok(existsSync(lnkPath));
    const readTarget = execFileSync(helper, ['shortcut-get', lnkPath], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    assert.equal(readTarget.toLowerCase(), targetPath.toLowerCase());
  },
);

test('movePayload restores staging back to payload on failure and succeeds on clean install', (t) => {
  const base = tempBase(t);
  const root = join(base, 'root');
  const dataHome = join(base, 'data');
  const { dir: badPayload } = buildPayload(base, { name: 'bad' });
  // Corrupt a file so verifyPackage(staging) fails after whole-dir rename.
  writeFileSync(join(badPayload, 'auriga/runtime/core.mjs'), 'corrupted');
  assert.throws(() =>
    install({
      payload: badPayload,
      root,
      dataHome,
      movePayload: true,
      smoke: () => {},
    }),
  );
  // Source payload must be restored so a retry or diagnostic still sees it.
  assert.ok(existsSync(join(badPayload, 'manifest.json')));

  const { dir: goodPayload, manifest } = buildPayload(base, { name: 'good' });
  const res = install({
    payload: goodPayload,
    root,
    dataHome,
    movePayload: true,
    smoke: () => {},
  });
  assert.equal(res.id, manifest.id);
  assert.ok(existsSync(join(root, 'versions', manifest.id, 'manifest.json')));
});

test('readSetupEntry rejects malformed or out-of-bounds ZIP payloads', (t) => {
  const base = tempBase(t);
  const malformed = join(base, 'bad.exe');
  // Fake MZ header + garbage ZIP bytes + valid AURZIP01 trailer
  const zipBody = Buffer.alloc(64, 0);
  // Put an EOCD signature with bogus cdOffset > length
  zipBody.writeUInt32LE(0x06054b50, 42);
  zipBody.writeUInt32LE(100, 42 + 12);
  zipBody.writeUInt32LE(9999, 42 + 16);
  const trailer = Buffer.alloc(16);
  trailer.write('AURZIP01', 0, 'ascii');
  trailer.writeBigInt64LE(BigInt(zipBody.length), 8);
  writeFileSync(
    malformed,
    Buffer.concat([Buffer.from('MZstub'), zipBody, trailer]),
  );
  assert.throws(
    () => readSetupEntry(malformed, 'payload/manifest.json'),
    /invalid setup zip directory bounds/,
  );
});

test('verifyPackageManifest validates manifest metadata and archiveVerified install skips full rehash', (t) => {
  const base = tempBase(t);
  const { dir: payload, manifest } = buildPayload(base, {
    name: 'fast',
    pythonContent: 'py-bin',
  });
  const checked = verifyPackageManifest(payload);
  assert.equal(checked.id, manifest.id);

  // Tampering manifest.id must fail closed even in lightweight mode.
  const badDir = join(base, 'bad-manifest');
  const { dir: badPayload } = buildPayload(badDir, { name: 'bad-id' });
  const raw = JSON.parse(
    readFileSync(join(badPayload, 'manifest.json'), 'utf8'),
  );
  raw.id = '0.0.0-dsh0.0.0-000000000000';
  writeFileSync(join(badPayload, 'manifest.json'), JSON.stringify(raw));
  assert.throws(() => verifyPackageManifest(badPayload), /component digest/);

  // archiveVerified + movePayload with runtime/python installs cleanly.
  const root = join(base, 'root');
  const dataHome = join(base, 'data');
  const res = install({
    payload,
    root,
    dataHome,
    movePayload: true,
    archiveVerified: true,
    smoke: () => {},
  });
  assert.equal(res.id, manifest.id);
  assert.ok(
    existsSync(
      join(root, 'versions', manifest.id, 'runtime/python/python.exe'),
    ),
  );
});

test('launchEnv with prepareUserPython=false skips creating temporary python-user venv', (t) => {
  const base = tempBase(t);
  const { dir: payload } = buildPayload(base, { pythonContent: 'py-bin' });
  const smokeHome = join(base, 'smoke-home');
  mkdirSync(smokeHome, { recursive: true });
  const env = launchEnv(payload, smokeHome, process.env, {
    prepareUserPython: false,
  });
  assert.equal(env.DSH_HOME, smokeHome);
  assert.equal(env.PIP_CONFIG_FILE, undefined);
  assert.equal(existsSync(join(smokeHome, 'python-user')), false);
});

test(
  'AURZIP02 whole-archive SHA-256 verifies clean parallel extract and rejects tampered exe',
  { skip: !windows, timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const stage = join(base, 'stage');
    mkdirSync(join(stage, 'files'), { recursive: true });
    // Create >64 files to exercise Stub.cs ExtractParallel worker threads.
    for (let i = 0; i < 80; i++) {
      writeFileSync(join(stage, 'files', `f-${i}.txt`), `payload-${i}\n`);
    }
    writeFileSync(
      join(stage, 'install.ps1'),
      `param([switch]$MovePayload, [switch]$ArchiveVerified)
$count = (Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'files') -File).Count
Write-Output ("count=$count move=$MovePayload verified=$ArchiveVerified")
`,
    );
    const exe = makeExe({ stage, out: join(base, 'setup.exe') });
    const rawExe = readFileSync(exe);
    assert.equal(
      rawExe.toString('ascii', rawExe.length - 16, rawExe.length - 8),
      'AURZIP02',
    );

    // Clean silent run verifies whole-archive SHA-256, extracts in parallel and passes flags.
    const ok = execFileSync(exe, ['/VERYSILENT'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.match(ok, /count=80 move=True verified=True/);

    // Unpack verifies SHA-256 cleanly.
    const outZip = join(base, 'ok.zip');
    unpackSetup(exe, outZip);
    assert.ok(existsSync(outZip));

    // Flip 1 byte in the embedded ZIP payload; both unpackSetup and exe must reject it.
    const tampered = Buffer.from(rawExe);
    const zipLen = Number(tampered.readBigInt64LE(tampered.length - 8));
    const zipStart = tampered.length - 48 - zipLen;
    tampered[zipStart + Math.floor(zipLen / 2)] ^= 0xff;
    const badExe = join(base, 'tampered.exe');
    writeFileSync(badExe, tampered);

    assert.throws(
      () => unpackSetup(badExe, join(base, 'bad.zip')),
      /SHA-256 mismatch/,
    );
    assert.throws(() =>
      execFileSync(badExe, ['/VERYSILENT'], {
        encoding: 'utf8',
        windowsHide: true,
      }),
    );
  },
);

test('stageVersionDir still fully verifies an already-present target dir even when archiveVerified=true', async (t) => {
  const base = tempBase(t);
  const root = join(base, 'root');
  const dataHome = join(base, 'data');
  const { dir: v1, manifest } = buildPayload(base, { name: 'v1' });
  install({
    payload: v1,
    root,
    dataHome,
    smoke: () => {},
  });
  const target = join(root, 'versions', manifest.id);
  const coreFile = join(target, 'auriga/runtime/core.mjs');
  const expectedContent = readFileSync(coreFile, 'utf8');
  // Corrupt a file inside the pre-existing target directory while keeping manifest.json intact.
  writeFileSync(coreFile, 'corrupted-on-disk');

  const { dir: freshPayload } = buildPayload(base, { name: 'v1-fresh' });
  await stageVersionDir({
    root,
    payload: freshPayload,
    id: manifest.id,
    archiveVerified: true,
  });
  assert.equal(readFileSync(coreFile, 'utf8'), expectedContent);
});

test(
  'shell-integration.ps1 handles empty icon, UTF-8 Chinese paths via WinHelper, and Add-Type fallback on helper failure',
  { skip: !windows, timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const helper = compileHelper(join(base, 'auriga-win-helper.exe'));
    const cnDir = join(base, '中文安装目录');
    mkdirSync(cnDir, { recursive: true });
    const targetPath = join(cnDir, 'auriga-desktop.cmd');
    writeFileSync(targetPath, '@echo off\r\n');
    const lnk1 = join(cnDir, '测试快捷方式.lnk');
    const lnk2 = join(cnDir, '回退快捷方式.lnk');
    const failHelper = join(base, 'fail-helper.cmd');
    writeFileSync(failHelper, '@exit /b 9\r\n');

    const shellScript = fileURLToPath(
      new URL('../windows/launcher/shell-integration.ps1', import.meta.url),
    );
    const psExe = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    );

    // 1. WinHelper path with empty $Icon and Chinese target path under default PS 5.1 encoding.
    const psHelper = `
$ErrorActionPreference = 'Stop'
. $env:TEST_SHELL_SCRIPT
Save-DesktopShortcut $env:TEST_LNK1 $env:TEST_TARGET $env:TEST_DIR 'Auriga DSH' ''
$got = Get-DesktopShortcutTarget $env:TEST_LNK1
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Output $got
`;
    const out1 = execFileSync(
      psExe,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psHelper],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          AURIGA_WIN_HELPER: helper,
          TEST_SHELL_SCRIPT: shellScript,
          TEST_LNK1: lnk1,
          TEST_TARGET: targetPath,
          TEST_DIR: cnDir,
        },
      },
    ).trim();
    assert.equal(out1.toLowerCase(), targetPath.toLowerCase());

    // 2. Failing helper must cleanly fall back to Add-Type DesktopShortcut.cs.
    const psFallback = `
$ErrorActionPreference = 'Stop'
. $env:TEST_SHELL_SCRIPT
Save-DesktopShortcut $env:TEST_LNK2 $env:TEST_TARGET $env:TEST_DIR 'Auriga DSH' ''
$got = Get-DesktopShortcutTarget $env:TEST_LNK2
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Output $got
`;
    const out2 = execFileSync(
      psExe,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psFallback],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          AURIGA_WIN_HELPER: failHelper,
          TEST_SHELL_SCRIPT: shellScript,
          TEST_LNK2: lnk2,
          TEST_TARGET: targetPath,
          TEST_DIR: cnDir,
        },
      },
    ).trim();
    assert.equal(out2.toLowerCase(), targetPath.toLowerCase());
  },
);
