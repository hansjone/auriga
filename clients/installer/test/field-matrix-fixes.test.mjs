import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  relocateWinHelperIfInside,
  setWinHelperPath,
  winHelperPath,
} from '../runtime/win-helper.mjs';
import { tempBase } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const csc = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
);

test('setWinHelperPath registers and clears relocated helper path cleanly', (t) => {
  const base = tempBase(t);
  const fakeHelper = join(base, 'auriga-win-helper.exe');
  writeFileSync(fakeHelper, 'stub');
  t.after(() => setWinHelperPath(null));

  setWinHelperPath(fakeHelper);
  // In source checkout the sibling binary does not exist, so on Windows
  // winHelperPath() must fall back to the relocated path.
  const resolved = winHelperPath();
  if (windows) {
    assert.ok(resolved && existsSync(resolved));
  } else {
    assert.equal(resolved, null);
  }
  setWinHelperPath(null);
  // After clearing, winHelperPath() must not keep pointing at the temporary fake helper.
  assert.notEqual(winHelperPath(), fakeHelper);

  // relocateWinHelperIfInside must NOT pollute global state when fromDir does not contain runtime/
  assert.equal(relocateWinHelperIfInside(base, join(base, 'dest')), false);
  assert.notEqual(winHelperPath(), fakeHelper);
});

test(
  'Stub SanitizePathArgument strips wrapping quotes and trailing separators while preserving drive roots',
  { skip: !windows || !existsSync(csc), timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const probeSrc = join(base, 'sanitize-probe.cs');
    const probeExe = join(base, 'sanitize-probe.exe');
    writeFileSync(
      probeSrc,
      `using System;
using System.IO;
static class SanitizeProbe {
    static void Check(string input, string expected) {
        string actual = Setup.SanitizePathArgument(input);
        if (!string.Equals(actual, expected, StringComparison.Ordinal))
            throw new Exception("Mismatch for [" + input + "]: got [" + actual + "], expected [" + expected + "]");
    }
    static int Main() {
        Setup.ConfigurePaths();
        Check("\\"C:\\\\Temp\\\\Auriga Root\\\\\\"", "C:\\\\Temp\\\\Auriga Root");
        Check("'D:\\\\Data Dir/'", "D:\\\\Data Dir");
        Check("C:\\\\", "C:\\\\");
        Check("  \\"X:\\\\\\"  ", "X:\\\\");
        Check("\\\\\\\\server\\\\share\\\\", "\\\\\\\\server\\\\share\\\\");

        // CanRunNativeInstall must stay false for mock stages without bundled node.exe + cli.mjs
        string emptyPkg = Path.Combine(Path.GetTempPath(), "auriga-native-probe-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(emptyPkg);
        try {
            if (Setup.CanRunNativeInstall(emptyPkg))
                throw new Exception("Expected CanRunNativeInstall=false for empty pkg");
            string nodeDir = Path.Combine(emptyPkg, "payload", "upstream", "node");
            string runtimeDir = Path.Combine(emptyPkg, "payload", "auriga", "runtime");
            Directory.CreateDirectory(nodeDir);
            Directory.CreateDirectory(runtimeDir);
            File.WriteAllText(Path.Combine(nodeDir, "node.exe"), "");
            File.WriteAllText(Path.Combine(runtimeDir, "cli.mjs"), "");
            if (!Setup.CanRunNativeInstall(emptyPkg))
                throw new Exception("Expected CanRunNativeInstall=true when node.exe and cli.mjs exist");
        } finally {
            Directory.Delete(emptyPkg, true);
        }
        Console.WriteLine("sanitize-probe-ok");
        return 0;
    }
}
`,
    );
    const compile = spawnSync(
      csc,
      [
        '/nologo',
        '/codepage:65001',
        '/target:exe',
        '/main:SanitizeProbe',
        `/out:${probeExe}`,
        '/r:System.Windows.Forms.dll',
        '/r:System.Drawing.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        '/r:System.Web.Extensions.dll',
        resolve(here, '../windows/sfx/Stub.cs'),
        probeSrc,
      ],
      { encoding: 'utf8', timeout: 45000 },
    );
    assert.equal(compile.status, 0, compile.stdout + compile.stderr);
    const run = spawnSync(probeExe, [], { encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /sanitize-probe-ok/);
  },
);

test('uninstall.ps1 avoids ConstrainedLanguageMode-blocked .NET calls and reuses bundled win-helper', () => {
  const ps1 = readFileSync(
    resolve(here, '../windows/launcher/uninstall.ps1'),
    'utf8',
  );
  assert.match(ps1, /auriga-win-helper\.exe/);
  assert.match(ps1, /New-Guid/);
  assert.match(
    ps1,
    /if \(\$shellInfo\.shortcuts -and -not \(Resolve-DesktopWinHelper\)\)/,
  );
});
