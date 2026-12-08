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

test('extractZipViaHelper forwards --exclude prefixes to the helper argv', () => {
  let captured;
  extractZipViaHelper('pkg.zip', 'out-dir', {
    helper: 'fake-helper.exe',
    exclude: [
      'payload/runtime/python',
      'payload\\upstream\\node',
      '  ./payload/runtime/python/  ',
      '',
      '   ',
    ],
    run: (helper, args) => {
      captured = { helper, args };
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(captured.helper, 'fake-helper.exe');
  assert.deepEqual(captured.args, [
    'extract-zip',
    'pkg.zip',
    'out-dir',
    '--exclude',
    'payload/runtime/python',
    '--exclude',
    'payload/upstream/node',
    '--exclude',
    'payload/runtime/python',
  ]);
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

    // 3. --exclude skips reused trees; parallel path (>50 files) + long path still work
    const excludeZip = join(base, 'exclude-parallel.zip');
    const excludeEntries = [
      { name: 'payload/app/main.js', content: 'app-main' },
      { name: 'payload/runtime/python/', content: null },
      {
        name: 'payload/runtime/python/bin/python.exe',
        content: 'should-skip-python',
      },
      // Equivalent paths that must still match exclude after GetFullPath collapse
      {
        name: 'payload/runtime/./python/lib/sitecustomize.py',
        content: 'should-skip-dot-segment',
      },
      {
        name: 'payload//runtime/python/lib/extra.py',
        content: 'should-skip-double-slash',
      },
      { name: 'payload/upstream/node/', content: null },
      {
        name: 'payload/upstream/node/node.exe',
        content: 'should-skip-node',
      },
      { name: 'payload/keep/data.txt', content: 'keep-me' },
      // Adjacent prefix must NOT be excluded
      {
        name: 'payload/runtime/pythonX/keep.txt',
        content: 'adjacent-keep',
      },
      { name: longRel, content: 'long-path-exclude-ok' },
    ];
    for (let i = 0; i < 55; i++) {
      excludeEntries.push({
        name: `payload/bulk/file-${String(i).padStart(3, '0')}.txt`,
        content: `bulk-${i}`,
      });
    }
    // Duplicate target via ./ — last archive entry must win under parallel extract
    excludeEntries.push(
      { name: 'payload/dup/target.txt', content: 'first-dup' },
      { name: 'payload/dup/./target.txt', content: 'last-dup-wins' },
    );
    createZipViaDotNet(excludeZip, excludeEntries);
    const excludeDest = join(base, 'exclude-dest');
    extractZipViaHelper(excludeZip, excludeDest, {
      helper,
      exclude: ['payload/runtime/python', 'payload/upstream/node'],
    });
    assert.equal(
      readFileSync(join(excludeDest, 'payload', 'app', 'main.js'), 'utf8'),
      'app-main',
    );
    assert.equal(
      readFileSync(join(excludeDest, 'payload', 'keep', 'data.txt'), 'utf8'),
      'keep-me',
    );
    assert.equal(
      readFileSync(
        join(excludeDest, 'payload', 'bulk', 'file-000.txt'),
        'utf8',
      ),
      'bulk-0',
    );
    assert.equal(
      readFileSync(
        join(excludeDest, 'payload', 'bulk', 'file-054.txt'),
        'utf8',
      ),
      'bulk-54',
    );
    assert.equal(
      readFileSync(
        `\\\\?\\${join(excludeDest, ...longRel.split('/'))}`,
        'utf8',
      ),
      'long-path-exclude-ok',
    );
    assert.equal(
      readFileSync(
        join(excludeDest, 'payload', 'runtime', 'pythonX', 'keep.txt'),
        'utf8',
      ),
      'adjacent-keep',
    );
    assert.equal(
      readFileSync(join(excludeDest, 'payload', 'dup', 'target.txt'), 'utf8'),
      'last-dup-wins',
    );
    assert.equal(
      existsSync(join(excludeDest, 'payload', 'runtime', 'python')),
      false,
    );
    assert.equal(
      existsSync(join(excludeDest, 'payload', 'upstream', 'node')),
      false,
    );

    // ZipSlip still rejected when --exclude is also supplied
    assert.throws(
      () =>
        extractZipViaHelper(slipZip, join(base, 'slip-exclude-dest'), {
          helper,
          exclude: ['ok.txt'],
        }),
      (err) => err.code === 1 && /ZipSlip|unsafe/i.test(err.stderr),
    );
    assert.equal(existsSync(escapedPath), false);

    // ZipSlip under an excluded prefix must still be rejected before any write
    const slipUnderExcludeZip = join(base, 'slip-under-exclude.zip');
    const slipUnderEscaped = join(base, 'escaped-under-exclude.txt');
    createZipViaDotNet(slipUnderExcludeZip, [
      { name: 'payload/app/ok.txt', content: 'ok' },
      {
        name: 'payload/runtime/python/../../../../escaped-under-exclude.txt',
        content: 'pwned',
      },
    ]);
    assert.throws(
      () =>
        extractZipViaHelper(
          slipUnderExcludeZip,
          join(base, 'slip-under-dest'),
          {
            helper,
            exclude: ['payload/runtime/python'],
          },
        ),
      (err) => err.code === 1 && /ZipSlip|unsafe/i.test(err.stderr),
    );
    assert.equal(existsSync(slipUnderEscaped), false);
    assert.equal(
      existsSync(join(base, 'slip-under-dest', 'payload', 'app', 'ok.txt')),
      false,
    );

    // 4. ntfs-check: rejects UNC, allows local fixed ancestor junction, flags leaf junction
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

    // 5. protect-python with long path (>260 chars)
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
