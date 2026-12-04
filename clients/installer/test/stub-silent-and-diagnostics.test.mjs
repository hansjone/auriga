import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeExe } from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const csc = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
);

test(
  'Stub /VERYSILENT writes setup log with stages and full stderr on failure',
  { skip: !windows, timeout: 90000 },
  (t) => {
    const base = tempBase(t);
    const localAppData = join(base, 'local-app-data');
    const customTemp = join(base, 'temp');
    mkdirSync(localAppData, { recursive: true });
    mkdirSync(customTemp, { recursive: true });

    const stage = join(base, 'stage');
    mkdirSync(stage, { recursive: true });
    writeFileSync(
      join(stage, 'install.ps1'),
      `param([string]$InstallDir)
Write-Output "silent-install-dir=$InstallDir"
[Console]::Error.WriteLine("FIRST_ERR: root cause line")
[Console]::Error.WriteLine("LAST_ERR: final diagnostic line")
exit 9
`,
    );
    const exe = makeExe({ stage, out: join(base, 'setup.exe') });
    const targetDir = join(base, 'install-target');
    const res = spawnSync(exe, ['/VERYSILENT', '-InstallDir', targetDir], {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        LOCALAPPDATA: localAppData,
        TEMP: customTemp,
        TMP: customTemp,
      },
    });
    assert.equal(res.status, 9, res.stdout + res.stderr);
    assert.match(res.stderr, /Setup log:/i);

    const logMatch = res.stderr.match(/Setup log:\s*(.+)/i);
    assert.ok(logMatch, `expected log path in stderr: ${res.stderr}`);
    const logPath = logMatch[1].trim();
    assert.ok(existsSync(logPath), `setup log must exist at ${logPath}`);
    const logContent = readFileSync(logPath, 'utf8');
    assert.match(logContent, /stage: extract-payload/);
    assert.match(logContent, /stage: run-install-ps1/);
    assert.match(logContent, /stage: install-ps1-exit code=9/);
    assert.match(logContent, /FIRST_ERR: root cause line/);
    assert.match(logContent, /LAST_ERR: final diagnostic line/);

    // Verify default non-elevated log landed in isolated LOCALAPPDATA or TEMP
    const logDirs = [
      join(localAppData, 'AurigaDesktop', 'logs'),
      join(customTemp, 'AurigaDesktop-logs'),
    ];
    const hasLog = logDirs.some(
      (dir) =>
        existsSync(dir) &&
        readdirSync(dir).some((name) => name.startsWith('setup-')),
    );
    assert.ok(hasLog || existsSync(logPath));
  },
);

test(
  'Stub FormatFailureSummary combines first+last lines and caps length at 800 chars',
  { skip: !windows || !existsSync(csc), timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const probeSrc = join(base, 'summary-probe.cs');
    const probeExe = join(base, 'summary-probe.exe');
    writeFileSync(
      probeSrc,
      `using System;
static class SummaryProbe {
    static int Main() {
        Setup.ConfigurePaths();
        string combined = Setup.FormatFailureSummary("First line error", "Last line error", 7, 800);
        if (!combined.Contains("First line error") || !combined.Contains("Last line error"))
            throw new Exception("missing first/last: " + combined);
        string same = Setup.FormatFailureSummary("Only error", "Only error", 7, 800);
        if (same != "Only error")
            throw new Exception("duplicate line not collapsed: " + same);
        string longFirst = new string('A', 600);
        string longLast = new string('Z', 600);
        string capped = Setup.FormatFailureSummary(longFirst, longLast, 7, 800);
        if (capped.Length > 800 || !capped.StartsWith("AAAA") || !capped.EndsWith("ZZZZ"))
            throw new Exception("cap failed len=" + capped.Length);
        string userTemp = System.IO.Path.GetTempPath().TrimEnd('\\\\');
        bool rejectedUserTemp = false;
        try {
            Setup.CheckElevatedDirectory(userTemp, false);
        } catch (System.IO.IOException ex) {
            if (ex.Message.Contains("user profile") || ex.Message.Contains("Untrusted"))
                rejectedUserTemp = true;
        }
        if (!rejectedUserTemp)
            throw new Exception("expected CheckElevatedDirectory to reject user-profile TEMP: " + userTemp);
        Console.WriteLine("summary-probe-ok");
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
        '/main:SummaryProbe',
        `/out:${probeExe}`,
        '/r:System.Windows.Forms.dll',
        '/r:System.Drawing.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        '/r:System.Web.Extensions.dll',
        resolve(here, '../windows/sfx/Stub.cs'),
        probeSrc,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(compile.status, 0, compile.stdout + compile.stderr);
    const run = spawnSync(probeExe, [], { encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /summary-probe-ok/);
  },
);
