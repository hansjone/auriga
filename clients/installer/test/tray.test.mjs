/** Real tray process against a stand-in launcher: single instance, open/login, clean exit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  compileHelper,
  compileLauncher,
  compileStub,
  compileTray,
  normalizeAssemblyVersion,
} from '../scripts/make-exe.mjs';
import { LAUNCH_FAILURE_CODES } from '../runtime/launch-log.mjs';
import { tempBase } from './helpers.mjs';

const windows = process.platform === 'win32';
const here = fileURLToPath(new URL('.', import.meta.url));
const icon = resolve(here, '../../../assets/brand/auriga-dsh.ico');

const CRLF = (file) => readFileSync(file, 'latin1').replace(/\r?\n/g, '\r\n');

test('launchers keep the exit line where older launchers resume after an update', () => {
  const launcher = CRLF(join(here, '../windows/launcher/auriga-desktop.cmd'));
  const rollback = CRLF(join(here, '../windows/launcher/rollback.cmd'));
  // cmd.exe re-reads a running batch file at its old byte offset. Released
  // 0.1.x launchers resume at byte 244 (auriga-desktop.cmd) and 195 (rollback.cmd).
  assert.equal(launcher.indexOf('exit /b %ERRORLEVEL%\r\n'), 244);
  assert.equal(launcher.slice(242, 244), '\r\n');
  assert.equal(rollback.indexOf('exit /b %ERRORLEVEL%\r\n'), 195);
  assert.equal(rollback.slice(193, 195), '\r\n');
  // Long-running commands finish on their own line and never re-read the file.
  for (const text of [launcher, rollback])
    for (const line of text.split('\r\n').filter((l) => /node\.exe/.test(l)))
      assert.match(line, /& call exit \/b %%ERRORLEVEL%%$/);
  assert.match(launcher, /start "" "%VER%\\auriga\\tray\\AurigaDesktop\.exe"/);
  assert.match(rollback, /rollback\.ps1".*& call exit \/b %%ERRORLEVEL%%/);
});

test(
  'setup stub and tray compile with the Windows C# compiler',
  { skip: !windows, timeout: 120000 },
  (t) => {
    const base = tempBase(t);
    compileStub(join(base, 'stub.exe'), icon);
    compileTray(join(base, 'tray', 'AurigaDesktop.exe'), icon);
    assert.ok(existsSync(join(base, 'stub.exe')));
    assert.ok(existsSync(join(base, 'tray', 'AurigaDesktop.exe')));
    const stubBytes = readFileSync(join(base, 'stub.exe'));
    const peOffset = stubBytes.readUInt32LE(0x3c);
    // IMAGE_SUBSYSTEM_WINDOWS_GUI (2): no console window flashes on interactive launch.
    assert.equal(stubBytes.readUInt16LE(peOffset + 0x5c), 2);
    assert.match(stubBytes.toString('utf8'), /level="asInvoker"/);
    assert.match(
      readFileSync(join(base, 'tray', 'AurigaDesktop.exe')).toString('utf8'),
      /level="asInvoker"/,
    );
    const shell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'SysWOW64',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const probeArgs = [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
      $ErrorActionPreference='Stop'
      $desktop=[Reflection.Assembly]::LoadFrom($env:AURIGA_TRAY_TEST_EXE).GetType('Desktop')
      $method=$desktop.GetMethod('LaunchFailureCode')
      $hint=$desktop.GetMethod('ProxyFailureHint')
      foreach ($code in $desktop.GetField('LaunchFailureCodes', 'Static, NonPublic').GetValue($null)) {
          if ($code -match 'strict_proxy_' -and -not $hint.Invoke($null, @($code))) { throw 'Missing proxy failure hint' }
          $method.Invoke($null, @("Auriga DSH 启动失败。[$code]"))
      }
      $method.Invoke($null, @('[unsafe_path]'))
      $method.Invoke($null, @('Auriga 已在运行，请先退出。'))
      $method.Invoke($null, @('desktop.python_runtime_modified：Python运行时校验失败（PRIVATE_PATH）。请退出客户端，重新运行同版本安装包修复受管运行时。'))
      foreach ($line in @('PRIVATE_RAW_STDERR', 'Private ACL details [desktop.lock_access_denied]', '[PRIVATE_CODE]', 'Auriga DSH 启动失败。[private_reason]')) {
          if ($null -eq $method.Invoke($null, @($line))) { 'dropped' }
      }
    `,
    ];
    const probeOpts = {
      env: {
        ...process.env,
        AURIGA_TRAY_TEST_EXE: join(base, 'tray', 'AurigaDesktop.exe'),
      },
      encoding: 'utf8',
      windowsHide: true,
      // CI hosts sometimes stall cold PowerShell reflection beyond 15s.
      timeout: 60000,
    };
    let result = spawnSync(shell, probeArgs, probeOpts);
    if (result.error?.code === 'ETIMEDOUT')
      result = spawnSync(shell, probeArgs, probeOpts);
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const lines = result.stdout.trim().split(/\r?\n/);
    assert.deepEqual(
      lines.slice(0, -7).sort(),
      [...LAUNCH_FAILURE_CODES].sort(),
    );
    assert.deepEqual(lines.slice(-7), [
      'unsafe_path',
      'desktop.in_use',
      'desktop.python_runtime_modified',
      'dropped',
      'dropped',
      'dropped',
      'dropped',
    ]);

    const originProbe = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Windows.Forms
        $type = [Reflection.Assembly]::LoadFrom($env:AURIGA_TRAY_TEST_EXE).GetType('TrayApp')
        $tray = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
        $flags = [Reflection.BindingFlags]'Instance, NonPublic'
        $root = Split-Path $env:AURIGA_TRAY_TEST_EXE
        $type.GetField('root', $flags).SetValue($tray, $root)
        $item = New-Object System.Windows.Forms.ToolStripMenuItem
        $type.GetField('originItem', $flags).SetValue($tray, $item)
        $binding = Join-Path $root 'desktop-origin.json'
        foreach ($scheme in @('http', 'https')) {
          $origin = $scheme + '://127.0.0.1:8443'
          @{ origin = $origin } | ConvertTo-Json -Compress | Set-Content -Encoding Ascii $binding
          $type.GetMethod('RefreshPlatformOrigin', $flags).Invoke($tray, @())
          $type.GetField('displayedOrigin', $flags).GetValue($tray)
          ($item.Enabled -and $item.Text.Contains($origin)).ToString()
        }
        `,
      ],
      probeOpts,
    );
    assert.equal(
      originProbe.status,
      0,
      originProbe.error?.message ?? originProbe.stderr,
    );
    assert.deepEqual(originProbe.stdout.trim().split(/\r?\n/), [
      'http://127.0.0.1:8443',
      'True',
      'https://127.0.0.1:8443',
      'True',
    ]);
  },
);

/** Named-object key shared by tray and setup. */
function key(root) {
  const normal = resolve(root).replace(/\\+$/, '').toLowerCase();
  return (
    'Local\\AurigaDesktop-' +
    createHash('sha256')
      .update(normal)
      .digest()
      .subarray(0, 8)
      .toString('hex')
      .toUpperCase()
  );
}

function signal(name) {
  return spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$h=$null; if([System.Threading.EventWaitHandle]::TryOpenExisting('${name}',[ref]$h)){ $h.Set() | Out-Null; 'set' } else { 'missing' }`,
    ],
    { encoding: 'utf8' },
  ).stdout.trim();
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await delay(100);
  }
  throw new Error('timed out');
}

test(
  'tray: single instance, DSH sign-in modal, open hand-off and clean stop of the launcher',
  { skip: !windows, timeout: 120000 },
  async (t) => {
    const base = tempBase(t);
    const root = join(base, 'install');
    const id = 'test-1';
    const version = join(root, 'versions', id);
    const tray = join(version, 'auriga', 'tray', 'AurigaDesktop.exe');
    compileTray(tray, icon);
    mkdirSync(join(version, 'upstream', 'node'), { recursive: true });
    mkdirSync(join(version, 'auriga', 'runtime'), { recursive: true });
    copyFileSync(
      process.execPath,
      join(version, 'upstream', 'node', 'node.exe'),
    );
    writeFileSync(join(root, '.auriga-desktop-install'), '{}');
    writeFileSync(join(root, 'current.txt'), id + '\n');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const oldIcon = join(bin, 'auriga.ico');
    const newIcon = join(
      bin,
      `auriga-icon-${createHash('sha256').update(readFileSync(icon)).digest('hex')}.ico`,
    );
    copyFileSync(icon, oldIcon);
    const target = join(bin, 'auriga-desktop.cmd');
    const targetExe = join(bin, 'AurigaDesktop.exe');
    const uninstall = join(bin, 'uninstall.cmd');
    writeFileSync(target, '@echo off');
    compileLauncher(targetExe, icon);
    writeFileSync(uninstall, '@echo off');
    const start = join(base, 'start');
    const desktop = join(base, 'desktop');
    mkdirSync(start);
    mkdirSync(desktop);
    const shortcuts = [
      join(start, 'Auriga DSH.lnk'),
      join(desktop, 'Auriga DSH.lnk'),
      join(start, '卸载 Auriga DSH.lnk'),
      join(desktop, 'Foreign.lnk'),
    ];
    const registryKey = `AurigaDesktop-tray-test-${process.pid}`;
    const registry = `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${registryKey}`;
    const shellEnv = {
      ...process.env,
      TEST_REGISTRY: registry,
      TEST_ROOT: root,
    };
    const runShell = (command) =>
      spawnSync('powershell.exe', ['-NoProfile', '-Command', command], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
        env: shellEnv,
      });
    t.after(() =>
      runShell(
        'Remove-Item -LiteralPath $env:TEST_REGISTRY -Recurse -Force -ErrorAction SilentlyContinue',
      ),
    );
    const helper = compileHelper(join(base, 'auriga-win-helper.exe'));
    const runHelper = (args) =>
      spawnSync(helper, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      });
    const targets = [target, target, uninstall, process.execPath];
    for (const [index, link] of shortcuts.entries()) {
      const created = runHelper([
        'shortcut-save',
        link,
        targets[index],
        root,
        'Fixture',
        oldIcon,
      ]);
      assert.equal(created.status, 0, created.stderr || String(created.error));
    }
    const setup = runShell(`$ErrorActionPreference = 'Stop'
New-Item -Path $env:TEST_REGISTRY -Force | Out-Null
Set-ItemProperty -LiteralPath $env:TEST_REGISTRY -Name InstallLocation -Value $env:TEST_ROOT`);
    assert.equal(setup.status, 0, setup.stderr);
    writeFileSync(
      join(root, 'shell.json'),
      JSON.stringify({ shortcuts, registryKey }),
    );
    const journal = join(base, 'journal.log');
    const opened = join(base, 'opened.log');
    const trayLog = join(base, 'home', 'logs', 'desktop-tray.log');
    const env = {
      ...process.env,
      AURIGA_TEST_OPEN_LOG: opened,
      AURIGA_START_MENU_DIR: start,
      AURIGA_DESKTOP_DIR: desktop,
    };
    // Stand-in for runtime/cli.mjs: status, and a launcher speaking the control protocol.
    writeFileSync(
      join(version, 'auriga', 'runtime', 'cli.mjs'),
      `import { appendFileSync } from 'node:fs';
const log = (s) => appendFileSync(${JSON.stringify(journal)}, s + '\\n');
const [command] = process.argv.slice(2);
if (command === 'status') {
  console.log(JSON.stringify({ version: '9.9.9', dataHome: ${JSON.stringify(join(base, 'home'))}, logs: ${JSON.stringify(join(base, 'home', 'logs'))}, platformOrigin: null, updatesConfigured: false, update: { enabled: true, available: null }, components: {} }));
} else if (command === 'launch') {
  log('launch ' + process.pid + ' ' + process.argv.slice(2).join(' '));
  console.log(${JSON.stringify('User path C:\\Users\\PRIVATE_STDOUT_PATH\\profile')});
  console.log('DSH ready at http://127.0.0.1:1/?source=PRIVATE_URL_QUERY&token=abcdefgh');
  console.log('@@auriga ' + JSON.stringify({ event: 'platform', state: 'signed_out', reason: 'PRIVATE_EVENT_REASON' }));
  console.error('Auriga DSH 启动失败。[unsafe_path]');
  console.error('PRIVATE_RAW_STDERR [ntfs_required]');
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => {
    buffer += c;
    const lines = buffer.split('\\n'); buffer = lines.pop();
    for (const l of lines) {
      const cmd = l.trim();
      log('command ' + cmd);
      if (cmd === 'login') console.log('@@auriga ' + JSON.stringify({ event: 'login', opened: true }));
      if (cmd === 'stop') { log('stopped'); process.exit(0); }
    }
  });
  process.stdin.on('end', () => { log('stdin-end'); process.exit(0); });
}
`,
    );
    const journalText = () =>
      existsSync(journal) ? readFileSync(journal, 'utf8') : '';
    const first = spawn(tray, [], { stdio: 'ignore', env });
    t.after(() => {
      if (alive(first.pid))
        spawnSync('taskkill', ['/PID', String(first.pid), '/T', '/F']);
    });
    const launchLine = await until(() =>
      journalText()
        .split('\n')
        .find((l) => l.startsWith('launch ')),
    );
    assert.match(launchLine, /--stdin-control -- --no-open --port 12721/);
    const launcherPid = Number(launchLine.split(' ')[1]);
    await until(() => {
      if (existsSync(shortcuts[2])) return false;
      const appLinks = shortcuts.slice(0, 2);
      const targetsMigrated = appLinks.every((path) => {
        const checked = runHelper(['shortcut-get', path]);
        assert.equal(
          checked.status,
          0,
          checked.stderr || String(checked.error),
        );
        return checked.stdout.trim() === targetExe;
      });
      if (!targetsMigrated) return false;
      const appIcons = appLinks.map((path) => {
        const checked = runHelper(['shortcut-get-icon', path]);
        assert.equal(
          checked.status,
          0,
          checked.stderr || String(checked.error),
        );
        return checked.stdout.trim();
      });
      const foreignIcon = runHelper(['shortcut-get-icon', shortcuts[3]]);
      assert.equal(
        foreignIcon.status,
        0,
        foreignIcon.stderr || String(foreignIcon.error),
      );
      assert.equal(
        foreignIcon.stdout.trim(),
        `${oldIcon},0`,
        'foreign shortcut must remain untouched',
      );
      return appIcons.every((location) => location === `${newIcon},0`);
    });
    const refreshedShell = JSON.parse(
      readFileSync(join(root, 'shell.json'), 'utf8'),
    );
    assert.equal(
      refreshedShell.shortcuts.some((s) => s.includes('卸载 Auriga DSH')),
      false,
      'legacy standalone uninstall shortcut must be removed from shell.json',
    );
    assert.deepEqual(readFileSync(newIcon), readFileSync(icon));
    // Startup opens DSH directly and never requests the loopback login page.
    await delay(500);
    assert.doesNotMatch(journalText(), /command login/);
    // A second start via bin\AurigaDesktop.exe forwards to the versioned tray and reopens DSH.
    const second = spawnSync(targetExe, [], { timeout: 20000, env });
    assert.equal(second.status, 0);
    await until(
      () =>
        existsSync(opened) &&
        readFileSync(opened, 'utf8').trim().split(/\r?\n/).filter(Boolean)
          .length >= 2,
      10000,
    );
    assert.doesNotMatch(journalText(), /command login/);
    assert.equal(
      journalText()
        .split('\n')
        .filter((l) => l.startsWith('launch ')).length,
      1,
      'second start must not create another launcher',
    );
    assert.equal(signal(key(root) + '-exit'), 'set');
    await until(() => !alive(first.pid), 30000);
    await until(() => !alive(launcherPid), 10000);
    assert.match(journalText(), /command stop\nstopped/);
    assert.equal(signal(key(root) + '-exit'), 'missing');
    // Both starts hand DSH to the browser, recorded instead of really opened.
    assert.match(
      readFileSync(opened, 'utf8'),
      /^http:\/\/127\.0\.0\.1:1\/\?source=PRIVATE_URL_QUERY&token=abcdefgh/m,
    );
    const logText = readFileSync(trayLog, 'utf8');
    assert.match(logText, /\[stdout\] launch_url_detected/);
    assert.match(logText, /\[stdout\] platform_event/);
    assert.match(logText, /\[stderr\] .*\[unsafe_path\]/);
    assert.match(logText, /\[stderr\] PRIVATE_RAW_STDERR \[ntfs_required\]/);
  },
);

test('normalizeAssemblyVersion produces valid 4-part numeric Win32 versions', () => {
  assert.equal(normalizeAssemblyVersion('0.2.0'), '0.2.0.0');
  assert.equal(normalizeAssemblyVersion('v1.4.2-rc.3+build.9'), '1.4.2.0');
  assert.equal(normalizeAssemblyVersion('2.5'), '2.5.0.0');
  assert.equal(normalizeAssemblyVersion(''), '0.2.0.0');
  assert.equal(normalizeAssemblyVersion(undefined), '0.2.0.0');
});

test(
  'compiled Windows EXEs carry PE version metadata and tray avoids Dropper-like patterns',
  { skip: !windows, timeout: 120000 },
  async (t) => {
    const base = tempBase(t);
    const stub = join(base, 'stub.exe');
    const tray = join(base, 'AurigaDesktop.exe');
    const launcherExe = join(base, 'bin', 'AurigaDesktop.exe');
    const helper = join(base, 'auriga-win-helper.exe');
    compileStub(stub, icon, { version: '0.2.7-beta.1' });
    compileTray(tray, icon, { version: '0.2.7-beta.1' });
    compileLauncher(launcherExe, icon, { version: '0.2.7-beta.1' });
    compileHelper(helper, { version: '0.2.7-beta.1' });
    const launcherBytes = readFileSync(launcherExe);
    const launcherPeOffset = launcherBytes.readUInt32LE(0x3c);
    assert.equal(launcherBytes.readUInt16LE(launcherPeOffset + 0x5c), 2);
    assert.match(launcherBytes.toString('utf8'), /level="asInvoker"/);

    // Verify PE FileVersionInfo metadata on all four compiled EXEs.
    const shell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'SysWOW64',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const metaProbe = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        $items = @($env:AURIGA_STUB, $env:AURIGA_TRAY, $env:AURIGA_LAUNCHER, $env:AURIGA_HELPER) | ForEach-Object {
          $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($_)
          @{
            file = [IO.Path]::GetFileName($_)
            product = $vi.ProductName
            company = $vi.CompanyName
            description = $vi.FileDescription
            copyright = $vi.LegalCopyright
            fileVersion = $vi.FileVersion
          }
        }
        $items | ConvertTo-Json -Compress
        `,
      ],
      {
        env: {
          ...process.env,
          AURIGA_STUB: stub,
          AURIGA_TRAY: tray,
          AURIGA_LAUNCHER: launcherExe,
          AURIGA_HELPER: helper,
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
      },
    );
    assert.equal(
      metaProbe.status,
      0,
      metaProbe.error?.message ?? metaProbe.stderr,
    );
    const meta = JSON.parse(metaProbe.stdout);
    assert.equal(meta.length, 4);
    for (const item of meta) {
      assert.equal(item.product, 'Auriga DSH');
      assert.equal(item.company, 'Auriga');
      assert.ok(item.description && item.description.length > 0);
      assert.match(item.copyright, /Auriga/);
      assert.equal(item.fileVersion, '0.2.7.0');
    }

    // Verify bin\AurigaDesktop.exe rejects unsafe current.txt and safely forwards
    // special characters (spaces, quotes, shell metacharacters) directly to node.exe
    // without invoking cmd.exe when no versioned tray exe exists.
    const launcherRoot = join(base, 'LauncherFallbackRoot');
    const launcherBin = join(launcherRoot, 'bin');
    const fallbackVer = join(launcherRoot, 'versions', '0.2.7');
    const fallbackNodeDir = join(fallbackVer, 'upstream', 'node');
    const fallbackRuntime = join(fallbackVer, 'auriga', 'runtime');
    mkdirSync(launcherBin, { recursive: true });
    mkdirSync(fallbackNodeDir, { recursive: true });
    mkdirSync(fallbackRuntime, { recursive: true });
    const installedLauncher = join(launcherBin, 'AurigaDesktop.exe');
    copyFileSync(launcherExe, installedLauncher);
    copyFileSync(process.execPath, join(fallbackNodeDir, 'node.exe'));
    const captureFile = join(base, 'launcher-args.json');
    writeFileSync(
      join(fallbackRuntime, 'cli.mjs'),
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(process.argv.slice(2)));
`,
    );
    writeFileSync(join(launcherRoot, 'current.txt'), '..\\escaped\n');
    const badVerRes = spawnSync(installedLauncher, [], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    assert.notEqual(badVerRes.status, 0);
    assert.equal(existsSync(captureFile), false);

    writeFileSync(join(launcherRoot, 'current.txt'), '\uFEFF 0.2.7 \r\n');
    const trickyArgs = [
      '--url=https://example.test/?a=1&b=2',
      'hello "quoted" & | ^ %TEMP% world',
    ];
    const fallbackRes = spawnSync(installedLauncher, trickyArgs, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    assert.equal(fallbackRes.status, 0, fallbackRes.stderr);
    await until(() => existsSync(captureFile), 10000);
    assert.deepEqual(JSON.parse(readFileSync(captureFile, 'utf8')), [
      'launch',
      '--root',
      launcherRoot,
      '--',
      ...trickyArgs,
    ]);

    // Verify Desktop.StartupCommand writes direct AurigaDesktop.exe /autostart
    // (never powershell.exe -ExecutionPolicy Bypass -WindowStyle Hidden) while
    // Desktop.OwnsStartup still recognizes legacy auriga-autostart.ps1 entries.
    const root = join(base, 'InstallRoot');
    const otherRoot = join(base, 'OtherRoot');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'current.txt'), '0.2.7\n');

    const startupProbe = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        $desktop = [Reflection.Assembly]::LoadFrom($env:AURIGA_TRAY).GetType('Desktop')
        $cmd = $desktop.GetMethod('StartupCommand').Invoke($null, @($env:AURIGA_ROOT))
        $legacy = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $env:AURIGA_ROOT 'bin\\auriga-autostart.ps1') + '"'
        $other = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $env:AURIGA_OTHER 'bin\\auriga-autostart.ps1') + '"'
        $owns = $desktop.GetMethod('OwnsStartup')
        @{
          cmd = $cmd
          ownsNew = $owns.Invoke($null, @($env:AURIGA_ROOT, $cmd))
          ownsLegacy = $owns.Invoke($null, @($env:AURIGA_ROOT, $legacy))
          ownsOther = $owns.Invoke($null, @($env:AURIGA_ROOT, $other))
        } | ConvertTo-Json -Compress
        `,
      ],
      {
        env: {
          ...process.env,
          AURIGA_TRAY: tray,
          AURIGA_ROOT: root,
          AURIGA_OTHER: otherRoot,
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
      },
    );
    assert.equal(
      startupProbe.status,
      0,
      startupProbe.error?.message ?? startupProbe.stderr,
    );
    const startup = JSON.parse(startupProbe.stdout);
    assert.equal(
      startup.cmd,
      `"${join(root, 'versions', '0.2.7', 'auriga', 'tray', 'AurigaDesktop.exe')}" /autostart`,
    );
    assert.doesNotMatch(startup.cmd, /powershell/i);
    assert.doesNotMatch(startup.cmd, /ExecutionPolicy/i);
    assert.equal(startup.ownsNew, true);
    assert.equal(startup.ownsLegacy, true);
    assert.equal(startup.ownsOther, false);

    // Verify Desktop.KillTree terminates both parent and child processes without taskkill.exe.
    const childPidFile = join(base, 'child-pid.txt');
    const parentProc = spawn(
      process.execPath,
      [
        '-e',
        `const { spawn } = require('node:child_process');
         const { writeFileSync } = require('node:fs');
         const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
         writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));
         setInterval(() => {}, 1000);`,
      ],
      { stdio: 'ignore' },
    );
    t.after(() => {
      if (alive(parentProc.pid))
        spawnSync('taskkill', ['/PID', String(parentProc.pid), '/T', '/F']);
    });
    const childPid = Number(
      await until(() =>
        existsSync(childPidFile)
          ? readFileSync(childPidFile, 'utf8').trim()
          : '',
      ),
    );
    assert.ok(alive(parentProc.pid));
    assert.ok(alive(childPid));

    const killProbe = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        $desktop = [Reflection.Assembly]::LoadFrom($env:AURIGA_TRAY).GetType('Desktop')
        $desktop.GetMethod('KillTree').Invoke($null, @([int]$env:AURIGA_TARGET_PID))
        `,
      ],
      {
        env: {
          ...process.env,
          AURIGA_TRAY: tray,
          AURIGA_TARGET_PID: String(parentProc.pid),
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      },
    );
    assert.equal(
      killProbe.status,
      0,
      killProbe.error?.message ?? killProbe.stderr,
    );
    await until(() => !alive(parentProc.pid) && !alive(childPid), 10000);
  },
);

const inverseIcon = resolve(here, '../../../assets/brand/auriga-dsh-white.ico');

test('black and white desktop icons use identical transparent E2.1 silhouettes', () => {
  const black = readFileSync(icon);
  const white = readFileSync(inverseIcon);
  assert.equal(white.readUInt16LE(4), 10);
  for (let i = 0; i < 10; i++) {
    const entry = 6 + i * 16;
    const dim = black[entry] || 256;
    const pixels = [black, white].map((file, index) => {
      assert.equal(file[entry], black[entry]);
      const offset = file.readUInt32LE(entry + 12);
      const length = file.readUInt32LE(entry + 8);
      if (dim === 256) {
        const name = index ? 'auriga-dsh-white.png' : 'auriga-dsh.png';
        assert.deepEqual(
          file.subarray(offset, offset + length),
          readFileSync(join(here, '../../../assets/brand', name)),
        );
        return;
      }
      assert.equal(file.readUInt32LE(offset), 40);
      const alpha = [];
      for (let p = offset + 40; p < offset + 40 + dim * dim * 4; p += 4) {
        alpha.push(file[p + 3]);
        if (file[p + 3] === 255) {
          for (let channel = 0; channel < 3; channel++)
            assert.equal(file[p + channel], index * 255);
        }
      }
      assert.ok(alpha.includes(255) && alpha.includes(0));
      assert.equal(alpha[0], 0);
      assert.equal(alpha.at(-1), 0);
      return alpha;
    });
    // Edge rounds premultiplied antialiased edges by at most one alpha unit
    // between the black and white masters. The PNG frame is checked above.
    if (dim < 256)
      assert.ok(
        pixels[0].every((alpha, k) => Math.abs(alpha - pixels[1][k]) <= 1),
      );
  }
});

test(
  'compiled wizard, notification area and shortcut cache select the white mark on dark backgrounds',
  { skip: !windows },
  (t) => {
    const root = tempBase(t);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    copyFileSync(icon, join(bin, 'auriga.ico'));
    const tray = compileTray(join(root, 'tray.exe'));
    const wizard = join(root, 'setup.exe');
    compileStub(wizard);
    const helper = compileHelper(join(root, 'auriga-win-helper.exe'));
    // Use only temporary links. A first upgrade by a legacy engine may need
    // the newly launched tray to repair Start without any registration.
    const menu = join(root, 'start');
    const desktop = join(root, 'desktop');
    mkdirSync(menu);
    mkdirSync(desktop);
    writeFileSync(join(bin, 'AurigaDesktop.exe'), 'fixture');
    writeFileSync(
      join(root, 'shell.json'),
      JSON.stringify({ registryKey: 'AurigaMissing-' + process.pid }),
    );
    const probe = spawnSync(
      join(
        process.env.SystemRoot,
        'SysWOW64/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        Add-Type -AssemblyName System.Windows.Forms
        function Test-WhiteImage($image) {
          if ($image.GetPixel(0,0).A -ne 0) { throw 'opaque background' }
          $ink = 0
          for ($y=0; $y -lt $image.Height; $y++) {
            for ($x=0; $x -lt $image.Width; $x++) {
              $c = $image.GetPixel($x,$y)
              if ($c.A -eq 255) {
                if ($c.R -ne 255 -or $c.G -ne 255 -or $c.B -ne 255) { throw 'wrong ink' }
                $ink++
              }
            }
          }
          if (!$ink) { throw 'empty mark' }
          $image.Dispose()
        }
        $tray = [Reflection.Assembly]::LoadFile($env:AURIGA_TRAY)
        $setup = [Reflection.Assembly]::LoadFile($env:AURIGA_WIZARD)
        $ic = $tray.GetType('Desktop').GetMethod('TrayIcon').Invoke($null,@($true))
        Test-WhiteImage $ic.ToBitmap()
        $ic.Dispose()
        Test-WhiteImage ($setup.GetType('Setup').GetMethod('LoadEmbeddedBitmap').Invoke($null,@(128,$true)))
        $flags = [Reflection.BindingFlags]::NonPublic -bor [Reflection.BindingFlags]::Static
        $pick = $tray.GetType('Auriga.Windows.DesktopShortcut').GetMethod('CacheIconForTheme',$flags)
        $root = [IO.Path]::GetDirectoryName($env:AURIGA_TRAY)
        $fallback = $pick.Invoke($null,@($root,$true))
        [IO.File]::Copy($env:AURIGA_INVERSE, [IO.Path]::Combine($root, 'bin/auriga-white.ico'))
        $black = $pick.Invoke($null,@($root,$false))
        $white = $pick.Invoke($null,@($root,$true))
        if ($fallback -ne $black -or $white -eq $black) { throw 'theme cache location' }
        $surfaceIcon = $setup.GetType('Setup').GetMethod('InstalledIcon',$flags)
        $personalize = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
        $keys = @{shell='SystemUsesLightTheme'; apps='AppsUseLightTheme'}
        foreach ($surface in $keys.Keys) {
          $expected = if ([Microsoft.Win32.Registry]::GetValue($personalize,$keys[$surface],1) -eq 0) { $white } else { $black }
          $actual = $surfaceIcon.Invoke($null,@($env:AURIGA_HELPER,$root,$surface))
          if ($expected -ne $actual) { throw "wrong icon for $surface" }
          if ($surface -eq 'shell') { $shellIcon = $expected }
        }
        $shortcut = $tray.GetType('Auriga.Windows.DesktopShortcut')
        $link = [IO.Path]::Combine($env:AURIGA_START_MENU_DIR, 'Auriga DSH.lnk')
        $exe = [IO.Path]::Combine($root,'bin/AurigaDesktop.exe')
        $shortcut.GetMethod('Save').Invoke($null,@($link,$exe,$root,'Fixture',$exe))
        $type = $tray.GetType('TrayApp')
        $app = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
        $instance = [Reflection.BindingFlags]'Instance, NonPublic'
        $type.GetField('root',$instance).SetValue($app,$root)
        $type.GetMethod('RefreshShellIntegration',$instance,$null,[Type[]]@(),$null).Invoke($app,@())
        $updated = $shortcut.GetMethod('GetIcon').Invoke($null,@($link))
        if ($updated -ne "$shellIcon,0") { throw "unregistered tray left Start at $updated" }
        [Console]::WriteLine([IO.Path]::GetFileName($black))
        [Console]::WriteLine([IO.Path]::GetFileName($white))
      `,
      ],
      {
        env: {
          ...process.env,
          AURIGA_TRAY: tray,
          AURIGA_WIZARD: wizard,
          AURIGA_HELPER: helper,
          AURIGA_INVERSE: inverseIcon,
          AURIGA_START_MENU_DIR: menu,
          AURIGA_DESKTOP_DIR: desktop,
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      },
    );
    assert.equal(probe.status, 0, probe.error?.message ?? probe.stderr);
    const names = probe.stdout.trim().split(/\r?\n/);
    for (const [index, path] of [icon, inverseIcon].entries()) {
      const expected = readFileSync(path);
      const hash = createHash('sha256').update(expected).digest('hex');
      assert.equal(names[index], `auriga-icon-${hash}.ico`);
      assert.deepEqual(readFileSync(join(bin, names[index])), expected);
    }
  },
);

test('auriga-dsh.ico embeds HiDPI tray frames as 32-bit DIBs plus 256px PNG', () => {
  const buf = readFileSync(icon);
  assert.equal(buf.readUInt16LE(0), 0);
  assert.equal(buf.readUInt16LE(2), 1);
  const count = buf.readUInt16LE(4);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const width = buf[off] || 256;
    const height = buf[off + 1] || 256;
    const bpp = buf.readUInt16LE(off + 6);
    const size = buf.readUInt32LE(off + 8);
    const imgOff = buf.readUInt32LE(off + 12);
    const isPng =
      buf.subarray(imgOff, imgOff + 4).toString('hex') === '89504e47';
    const dibHeaderSize = isPng ? null : buf.readUInt32LE(imgOff);
    frames.push({ width, height, bpp, size, isPng, dibHeaderSize });
  }
  assert.deepEqual(
    frames.map((f) => f.width),
    [16, 20, 24, 28, 32, 40, 48, 64, 128, 256],
  );
  for (const frame of frames) {
    assert.equal(frame.width, frame.height);
    assert.equal(frame.bpp, 32);
    if (frame.width === 256) {
      assert.equal(frame.isPng, true);
    } else {
      assert.equal(frame.isPng, false);
      assert.equal(frame.dibHeaderSize, 40);
    }
  }
});

test(
  'compiled AurigaDesktop.exe extracts exact HiDPI tray icons via LoadImage',
  { skip: process.platform !== 'win32' },
  (t) => {
    const base = tempBase(t, 'auriga-tray-icon-');
    const tray = compileTray(join(base, 'AurigaDesktop.exe'), icon);
    const probe = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TrayIconTestNative {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr LoadLibraryEx(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32.dll")]
    public static extern bool FreeLibrary(IntPtr hModule);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr LoadImage(IntPtr hInst, IntPtr lpszName, uint uType, int cx, int cy, uint fuLoad);
    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr hIcon);
}
"@
        $hMod = [TrayIconTestNative]::LoadLibraryEx($env:AURIGA_TRAY, [IntPtr]::Zero, 2)
        if ($hMod -eq [IntPtr]::Zero) { throw 'LoadLibraryEx failed' }
        try {
          $results = @()
          foreach ($sz in @(16, 20, 24, 28, 32, 40, 48)) {
            $h = [TrayIconTestNative]::LoadImage($hMod, [IntPtr]32512, 1, $sz, $sz, 0)
            if ($h -eq [IntPtr]::Zero) { throw "LoadImage failed for $sz" }
            try {
              $ic = [System.Drawing.Icon]::FromHandle($h)
              $bmp = $ic.ToBitmap()
              $results += [ordered]@{ req = $sz; w = $bmp.Width; h = $bmp.Height; fmt = $bmp.PixelFormat.ToString() }
              $bmp.Dispose()
              $ic.Dispose()
            } finally {
              [void][TrayIconTestNative]::DestroyIcon($h)
            }
          }
          $results | ConvertTo-Json -Compress
        } finally {
          [void][TrayIconTestNative]::FreeLibrary($hMod)
        }
        `,
      ],
      {
        env: { ...process.env, AURIGA_TRAY: tray },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      },
    );
    assert.equal(probe.status, 0, probe.error?.message ?? probe.stderr);
    const items = JSON.parse(probe.stdout);
    assert.deepEqual(
      items.map((x) => [x.req, x.w, x.h, x.fmt]),
      [16, 20, 24, 28, 32, 40, 48].map((sz) => [sz, sz, sz, 'Format32bppArgb']),
    );
  },
);
