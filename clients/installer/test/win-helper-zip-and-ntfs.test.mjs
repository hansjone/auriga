import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  extractZipViaHelper,
  listZipEntriesViaHelper,
} from '../runtime/win-helper.mjs';
import { compileHelper } from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

const windows = process.platform === 'win32';

function createZipViaDotNet(zipPath, entries) {
  const script = `
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = $env:TEST_ZIP_PATH
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$fs = [IO.File]::Open($zipPath, [IO.FileMode]::Create)
$archive = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  $items = $env:TEST_ZIP_ENTRIES | ConvertFrom-Json
  foreach ($item in $items) {
    $entry = $archive.CreateEntry($item.name)
    if ($null -ne $item.content) {
      $writer = New-Object IO.StreamWriter($entry.Open(), (New-Object Text.UTF8Encoding($false)))
      try { $writer.Write([string]$item.content) } finally { $writer.Dispose() }
    }
  }
} finally {
  $archive.Dispose()
  $fs.Dispose()
}
`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        TEST_ZIP_PATH: zipPath,
        TEST_ZIP_ENTRIES: JSON.stringify(entries),
      },
    },
  );
  assert.equal(res.status, 0, res.stdout + res.stderr);
}

test('listZipEntriesViaHelper and extractZipViaHelper throw structured errors when helper fails', () => {
  assert.throws(
    () =>
      listZipEntriesViaHelper('missing.zip', {
        helper: 'fake-helper.exe',
        run: () => ({ status: 1, stdout: '', stderr: 'zip not found\n' }),
      }),
    (err) => err.code === 1 && err.stderr === 'zip not found',
  );
  assert.throws(
    () =>
      extractZipViaHelper('bad.zip', 'dest', {
        helper: 'fake-helper.exe',
        run: () => ({
          status: 1,
          stdout: '',
          stderr: 'extract-zip failed at entry "../evil": unsafe zip entry\n',
        }),
      }),
    (err) => err.code === 1 && err.stderr.includes('../evil'),
  );
  assert.throws(
    () =>
      listZipEntriesViaHelper('bad-json.zip', {
        helper: 'fake-helper.exe',
        run: () => ({ status: 0, stdout: 'not-json', stderr: '' }),
      }),
    (err) => err.code === 'EPROTO',
  );
});

test(
  'WinHelper list-zip, extract-zip (long paths + ZipSlip), protect-python long path, and ntfs-check',
  { skip: !windows, timeout: 90000 },
  (t) => {
    const base = tempBase(t);
    const helper = compileHelper(join(base, 'auriga-win-helper.exe'));

    // 1. list-zip & extract-zip with nested & long path (>260 chars)
    const goodZip = join(base, 'good.zip');
    const longRel = [
      'deep',
      ...Array(8).fill('segment-with-long-directory-name'),
      'file.txt',
    ].join('/');
    createZipViaDotNet(goodZip, [
      { name: 'top\\nested\\hello.txt', content: 'hello-world' },
      { name: 'dir-only/', content: null },
      { name: longRel, content: 'long-path-ok' },
    ]);

    const entries = listZipEntriesViaHelper(goodZip, { helper });
    assert.deepEqual(entries, ['top/nested/hello.txt', 'dir-only/', longRel]);

    const dest = join(base, 'extracted');
    extractZipViaHelper(goodZip, dest, { helper });
    assert.equal(
      readFileSync(join(dest, 'top', 'nested', 'hello.txt'), 'utf8'),
      'hello-world',
    );
    const longTarget = `\\\\?\\${join(dest, ...longRel.split('/'))}`;
    assert.ok(
      longTarget.length > 260,
      `expected >260 chars, got ${longTarget.length}`,
    );
    assert.equal(readFileSync(longTarget, 'utf8'), 'long-path-ok');

    // 2. ZipSlip rejection (no file written outside dest)
    const slipZip = join(base, 'slip.zip');
    const escapedPath = join(base, 'escaped-secret.txt');
    createZipViaDotNet(slipZip, [
      { name: 'ok.txt', content: 'ok' },
      { name: '../escaped-secret.txt', content: 'pwned' },
    ]);
    const slipDest = join(base, 'slip-dest');
    assert.throws(
      () => extractZipViaHelper(slipZip, slipDest, { helper }),
      (err) => err.code === 1 && /ZipSlip|unsafe/i.test(err.stderr),
    );
    assert.equal(existsSync(escapedPath), false);
    assert.equal(existsSync(join(slipDest, 'ok.txt')), false);

    // 3. ntfs-check: rejects UNC, allows local fixed ancestor junction, flags leaf junction
    const uncRes = spawnSync(
      helper,
      ['ntfs-check', '\\\\server\\share\\folder'],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.notEqual(uncRes.status, 0);

    const realDir = join(base, 'real-dir');
    const childDir = join(realDir, 'sub');
    mkdirSync(childDir, { recursive: true });
    const junction = join(base, 'ancestor-junction');
    const mk = spawnSync('cmd.exe', ['/c', 'mklink', '/J', junction, realDir], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (mk.status === 0) {
      // Child inside a local fixed ancestor junction should not be falsely rejected.
      const childCheck = JSON.parse(
        execFileSync(helper, ['ntfs-check', join(junction, 'sub')], {
          encoding: 'utf8',
          windowsHide: true,
        }),
      );
      assert.equal(childCheck.type, 3);
      assert.equal(childCheck.reparse, false);
      assert.ok(childCheck.ancestorReparsePath);

      // Leaf junction itself (non-system dir) is still flagged as reparse.
      const leafCheck = JSON.parse(
        execFileSync(helper, ['ntfs-check', junction], {
          encoding: 'utf8',
          windowsHide: true,
        }),
      );
      assert.equal(leafCheck.reparse, true);
    }

    // 4. protect-python with long path (>260 chars)
    const deepPyParent = join(
      base,
      ...Array(7).fill('python-long-path-container-dir'),
    );
    mkdirSync(`\\\\?\\${deepPyParent}`, { recursive: true });
    const deepPyDir = join(deepPyParent, 'python');
    assert.ok(deepPyDir.length > 260);
    execFileSync(helper, ['protect-python', deepPyDir, 'create'], {
      windowsHide: true,
    });
    assert.ok(existsSync(`\\\\?\\${deepPyDir}`));
    execFileSync(helper, ['protect-python', deepPyDir, 'seal'], {
      windowsHide: true,
    });
  },
);
