import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeExe } from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const csc = join(windows, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');

test(
  'Windows SFX staging probe and silent existing-root resolve run automatically',
  { skip: process.platform !== 'win32' || !existsSync(csc), timeout: 120000 },
  (t) => {
    const base = tempBase(t);
    const probe = join(base, 'staging-probe.exe');
    const compile = spawnSync(
      csc,
      [
        '/nologo',
        '/codepage:65001',
        '/target:exe',
        '/main:SfxStagingProbe',
        `/out:${probe}`,
        '/r:System.Windows.Forms.dll',
        '/r:System.Drawing.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        '/r:System.Web.Extensions.dll',
        resolve(here, '../windows/sfx/Stub.cs'),
        join(here, 'windows-sfx-staging-probe.cs'),
      ],
      { encoding: 'utf8' },
    );
    assert.equal(compile.status, 0, compile.stdout + compile.stderr);
    const run = spawnSync(probe, [], { encoding: 'utf8', timeout: 60000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /staging probe passed/);
  },
);

test(
  'silent setup upgrades a registered Program Files-style install without -InstallDir',
  { skip: process.platform !== 'win32', timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const registryKey = `AurigaSilentUpgrade-${Date.now()}`;
    const existingRoot = join(base, 'ProgramFilesStyle', 'Auriga DSH');
    const customData = join(base, 'custom-data-home');
    mkdirSync(existingRoot, { recursive: true });
    mkdirSync(customData, { recursive: true });
    writeFileSync(join(existingRoot, '.auriga-desktop-install'), 'fixture\n');
    writeFileSync(
      join(existingRoot, 'install.json'),
      JSON.stringify({ dataHome: customData, current: '1.0.0' }),
    );
    const uninstall = `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${registryKey}`;
    const reg = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `New-Item -Force -Path '${uninstall.replace(/'/g, "''")}' | Out-Null; ` +
          `Set-ItemProperty -LiteralPath '${uninstall.replace(/'/g, "''")}' -Name InstallLocation -Value '${existingRoot.replace(/'/g, "''")}'; ` +
          `Set-ItemProperty -LiteralPath '${uninstall.replace(/'/g, "''")}' -Name DisplayVersion -Value '1.0.0'`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(reg.status, 0, reg.stdout + reg.stderr);
    t.after(() => {
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Remove-Item -LiteralPath '${uninstall.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`,
        ],
        { encoding: 'utf8' },
      );
    });

    const stage = join(base, 'stage');
    mkdirSync(stage);
    const seen = join(base, 'seen-install-dir.txt');
    writeFileSync(
      join(stage, 'install.ps1'),
      `param([string]$InstallDir, [string]$DataHome)
if ($args -match '^(-RecoverPluginProfile|--recover-plugin-profile|false$|0$)') { throw 'Retired option reached PowerShell' }
[IO.File]::WriteAllText($env:AURIGA_TEST_SEEN_INSTALL, $InstallDir)
`,
    );
    const exe = makeExe({ stage, out: join(base, 'setup.exe') });
    const run = (...flags) =>
      spawnSync(exe, ['/VERYSILENT', ...flags], {
        encoding: 'utf8',
        timeout: 30000,
        env: {
          ...process.env,
          AURIGA_REGISTRY_KEY: registryKey,
          AURIGA_TEST_SEEN_INSTALL: seen,
        },
      });
    writeFileSync(seen, 'not called');
    const blocked = run('--recover-plugin-profile', 'true');
    assert.ifError(blocked.error);
    assert.equal(blocked.status, 1);
    assert.equal(readFileSync(seen, 'utf8'), 'not called');
    for (const flags of [
      [],
      [
        '--recover-plugin-profile',
        'false',
        '-RecoverPluginProfile:$false',
        '--recover-plugin-profile=0',
      ],
    ]) {
      writeFileSync(seen, 'not called');
      const result = run(...flags);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        readFileSync(seen, 'utf8').trim().toLowerCase(),
        existingRoot.toLowerCase(),
      );
    }
  },
);
