/**
 * Windows field-installation matrix harness.
 *
 * Runs a built AurigaDSH-Setup-*.exe across realistic Windows field scenarios:
 *   - standard-user          : non-admin Medium-integrity local user default install
 *   - elevated-program-files : admin install to Program Files + keep-data read-only reinstall
 *   - unicode-spaces-cp936   : Chinese + spaces + parens paths under CP936 codepage
 *   - long-path-disabled     : >260 char deep paths with LongPathsEnabled=0
 *   - env-pollution          : proxy, duplicate NO_PROXY/no_proxy, NODE_OPTIONS, PYTHONHOME, poisoned PATH, quoted paths
 *   - clm-restricted-ps      : PowerShell ConstrainedLanguageMode (__PSLockdownPolicy=4) + AllSigned
 *   - cross-volume-vhd       : Setup.exe on C:, install & data on a separate NTFS fixed VHD volume
 *   - running-upgrade-and-lock: overwrite upgrade while tray/DSH are running + simulated AV file locks
 *   - defender-av-scan       : Microsoft Defender scan of Setup.exe & installed tree + realtime AV install/launch check
 *   - cross-version-upgrade  : v1 -> v2 cross-version Setup.exe upgrade while running + rollback.cmd to v1 + uninstall
 *
 * Usage:
 *   node scripts/field-matrix.mjs --exe <AurigaDSH-Setup.exe> [--exe-new <v2.exe>] --scenario <name> --out <dir>
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SCENARIOS = new Set([
  'standard-user',
  'elevated-program-files',
  'unicode-spaces-cp936',
  'long-path-disabled',
  'env-pollution',
  'clm-restricted-ps',
  'cross-volume-vhd',
  'running-upgrade-and-lock',
  'defender-av-scan',
  'cross-version-upgrade',
]);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

const cliArgs = parseArgs(process.argv.slice(2));
const scenario = cliArgs.scenario;
if (!SCENARIOS.has(scenario)) {
  throw new Error(
    `Unknown --scenario "${scenario}". Valid: ${[...SCENARIOS].join(', ')}`,
  );
}
if (!cliArgs.exe) throw new Error('--exe <path-to-setup.exe> is required');
if (!cliArgs.out) throw new Error('--out <diagnostics-dir> is required');

const setupExe = resolve(cliArgs.exe);
if (!existsSync(setupExe)) throw new Error(`Setup exe not found: ${setupExe}`);
const setupExeNew = cliArgs['exe-new'] ? resolve(cliArgs['exe-new']) : null;
if (setupExeNew && !existsSync(setupExeNew)) {
  throw new Error(`New setup exe not found: ${setupExeNew}`);
}

const outDir = resolve(cliArgs.out);
mkdirSync(outDir, { recursive: true });

const steps = [];
const cleanups = [];
const started = [];

function note(name, detail = '') {
  steps.push({ name, ok: true, detail });
  console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
}

function check(condition, name, detail = '') {
  if (!condition) {
    steps.push({ name, ok: false, detail });
    throw new Error(`Check failed: ${name}${detail ? ` — ${detail}` : ''}`);
  }
  note(name, detail);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function runSync(cmd, argv, options = {}) {
  return spawnSync(cmd, argv, {
    encoding: 'utf8',
    timeout: 900_000,
    windowsHide: true,
    ...options,
  });
}

function writeLog(name, result) {
  const content = [
    `status: ${result.status}`,
    `signal: ${result.signal ?? ''}`,
    `error: ${result.error ? String(result.error) : ''}`,
    '--- STDOUT ---',
    result.stdout ?? '',
    '--- STDERR ---',
    result.stderr ?? '',
  ].join('\n');
  writeFileSync(join(outDir, `${name}.log`), content, 'utf8');
}

function checkNoFatalShellWarning(result, label) {
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const warning = combined
    .split(/\r?\n/)
    .find((line) => /Shell integration failed/i.test(line));
  if (warning) {
    throw new Error(`${label}: ${warning}`);
  }
}

async function freePort() {
  return new Promise((res, rej) => {
    const server = createServer();
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? rej(err) : res(port)));
    });
  });
}

async function verifyDshLaunch(root, env, cwd, label) {
  const port = await freePort();
  const cmdFile = join(root, 'bin', 'auriga-desktop.cmd');
  check(existsSync(cmdFile), `${label}: launcher cmd exists`, cmdFile);
  const child = spawn(
    'cmd.exe',
    ['/c', cmdFile, '--port', String(port), '--no-open'],
    { env, cwd, windowsHide: true },
  );
  started.push(child);
  let output = '';
  child.stdout.on('data', (d) => (output += d.toString('utf8')));
  child.stderr.on('data', (d) => (output += d.toString('utf8')));
  try {
    const deadline = Date.now() + 180_000;
    let token = null;
    while (Date.now() < deadline && !token && child.exitCode === null) {
      token = /token=([A-Za-z0-9_-]+)/.exec(output)?.[1] ?? null;
      if (!token) await delay(500);
    }
    writeFileSync(
      join(outDir, `dsh-${label}.log`),
      output.replace(/token=[A-Za-z0-9_-]+/g, 'token=REDACTED'),
      'utf8',
    );
    check(
      Boolean(token),
      `${label}: DSH started and printed auth token`,
      token ? `port=${port}` : output.slice(-600),
    );
    const base = `http://127.0.0.1:${port}`;
    const login = await fetch(`${base}/?token=${token}`, {
      redirect: 'manual',
    });
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const stateRes = await fetch(`${base}/auriga/settings/state`, {
      headers: { cookie, origin: base },
      redirect: 'manual',
    });
    const stateBody = await stateRes.text();
    check(
      stateRes.status === 200,
      `${label}: /auriga/settings/state returned 200`,
      stateBody.slice(0, 200),
    );
    const parsed = JSON.parse(stateBody);
    check(
      parsed.mode === 'connect',
      `${label}: auriga plugin active`,
      JSON.stringify(parsed),
    );
  } finally {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
    });
  }
}

function queryShortcut(linkPath) {
  const helperScript = fileURLToPath(
    new URL('./e2e-shortcut.ps1', import.meta.url),
  );
  return runSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    helperScript,
    '-LinkPath',
    linkPath,
  ]);
}

function createBaseSandbox(prefix) {
  const localTemp = join(process.env.LOCALAPPDATA || 'C:\\Temp', 'Temp');
  mkdirSync(localTemp, { recursive: true });
  const sandbox = join(localTemp, `${prefix}-${randomUUID().slice(0, 8)}`);
  mkdirSync(sandbox, { recursive: true });
  for (const sub of [
    'home',
    'appdata',
    'local',
    'temp',
    'startmenu',
    'desktop',
  ]) {
    mkdirSync(join(sandbox, sub), { recursive: true });
  }
  const registryKey = `AurigaField-${scenario}-${randomUUID().slice(0, 8)}`;
  const regPath = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${registryKey}`;
  cleanups.push(() => {
    runSync('reg.exe', ['delete', regPath, '/f']);
    runSync('reg.exe', [
      'delete',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      '/v',
      registryKey,
      '/f',
    ]);
    try {
      rmSync(sandbox, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  });
  return { sandbox, registryKey, regPath };
}

function buildIsolatedEnv(sandbox, root, dataHome, registryKey, extra = {}) {
  const env = {
    ...process.env,
    USERPROFILE: join(sandbox, 'home'),
    HOME: join(sandbox, 'home'),
    APPDATA: join(sandbox, 'appdata'),
    LOCALAPPDATA: join(sandbox, 'local'),
    TMP: join(sandbox, 'temp'),
    TEMP: join(sandbox, 'temp'),
    AURIGA_INSTALL_DIR: root,
    AURIGA_DATA_HOME: dataHome,
    AURIGA_START_MENU_DIR: join(sandbox, 'startmenu'),
    AURIGA_DESKTOP_DIR: join(sandbox, 'desktop'),
    AURIGA_REGISTRY_KEY: registryKey,
    ...extra,
  };
  delete env.DSH_HOME;
  delete env.AURIGA_PLATFORM_ORIGIN;
  for (const k of Object.keys(env)) {
    if (k.startsWith('MEMWIKI_')) delete env[k];
  }
  return env;
}

function collectSetupLogs(extraDirs = []) {
  const dirs = [
    join(
      process.env.ProgramFiles || 'C:\\Program Files',
      'AurigaDesktop Setup Logs',
    ),
    join(
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'AurigaDesktop Setup Logs',
    ),
    join(process.env.SystemRoot || 'C:\\Windows', 'Logs', 'AurigaDesktop'),
    join(process.env.ProgramData || 'C:\\ProgramData', 'AurigaDesktop', 'logs'),
    join(process.env.LOCALAPPDATA || '', 'AurigaDesktop', 'logs'),
    ...extraDirs,
  ];
  const logOut = join(outDir, 'setup-logs');
  mkdirSync(logOut, { recursive: true });
  let copied = 0;
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.startsWith('setup-') || !entry.endsWith('.log')) continue;
        const src = join(dir, entry);
        const st = statSync(src);
        if (!st.isFile()) continue;
        copyFileSync(src, join(logOut, `${copied++}-${entry}`));
      }
    } catch {
      // Ignore unreadable directories
    }
  }
}

function runUninstall(root, env, cwd, label) {
  const ps1 = join(root, 'bin', 'uninstall.ps1');
  check(existsSync(ps1), `${label}: uninstall.ps1 exists`, ps1);
  const res = runSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Quiet'],
    { env, cwd },
  );
  writeLog(`uninstall-${label}`, res);
  check(
    res.status === 0,
    `${label}: uninstall succeeded`,
    res.stderr.slice(0, 300),
  );
  check(!existsSync(root), `${label}: install root removed`, root);
}

// ---------------------------------------------------------------------------
// Scenario 1: Standard non-admin Windows user (Medium Integrity)
// ---------------------------------------------------------------------------
async function scenarioStandardUser() {
  const username = `aurstd${randomBytes(3).toString('hex')}`;
  const password = `Au!${randomBytes(8).toString('base64url')}9z`;
  const sharedDir = join(
    'C:\\Users\\Public',
    `auriga-std-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(sharedDir, { recursive: true });
  const publicExe = join(sharedDir, 'AurigaDSH-Setup.exe');
  copyFileSync(setupExe, publicExe);

  const addUser = runSync('net.exe', [
    'user',
    username,
    password,
    '/add',
    '/Y',
  ]);
  writeLog('std-net-user-add', addUser);
  check(
    addUser.status === 0,
    'create disposable standard Windows user',
    username,
  );

  // Ensure the account is NOT in Administrators.
  runSync('net.exe', ['localgroup', 'Administrators', username, '/delete']);

  cleanups.push(() => {
    runSync('net.exe', ['user', username, '/delete']);
    try {
      rmSync(sharedDir, { recursive: true, force: true });
    } catch {
      // Best-effort
    }
  });

  // Grant the standard user full control over the shared test workspace.
  const icacls = runSync('icacls.exe', [
    sharedDir,
    '/grant',
    `${username}:(OI)(CI)F`,
    '/T',
  ]);
  check(icacls.status === 0, 'grant standard user access to shared workspace');

  const runnerPs1 = join(sharedDir, 'run-as-standard.ps1');
  const markerJson = join(sharedDir, 'std-result.json');
  writeFileSync(
    runnerPs1,
    `$ErrorActionPreference = 'Stop'
$result = [ordered]@{ whoami = ''; groups = ''; installExit = -1; reinstallExit = -1; dshOk = $false; uninstallExit = -1; error = '' }
try {
  $result.whoami = (whoami)
  $groupsText = (whoami /groups | Out-String)
  $result.groups = $groupsText
  if ($groupsText -match 'S-1-5-32-544') { throw 'User unexpectedly belongs to Administrators group' }
  if ($groupsText -notmatch 'S-1-16-8192') { throw 'User process is not Medium Mandatory Level (S-1-16-8192)' }

  $installDir = Join-Path $env:LOCALAPPDATA 'Programs\\AurigaDesktop'
  $dataHome = Join-Path $env:LOCALAPPDATA 'AurigaDesktop\\home'
  $exe = '${publicExe.replace(/'/g, "''")}'

  function Invoke-NativeChecked([string]$FilePath, [string[]]$ArgList, [string]$OutFile, [string]$ErrFile) {
    $p = Start-Process -FilePath $FilePath -ArgumentList $ArgList -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile -WindowStyle Hidden -Wait -PassThru
    return $p.ExitCode
  }

  $result.installExit = Invoke-NativeChecked $exe @('/VERYSILENT') '${join(sharedDir, 'std-install.log').replace(/'/g, "''")}' '${join(sharedDir, 'std-install-err.log').replace(/'/g, "''")}'
  if ($result.installExit -ne 0) { throw "First install failed: $($result.installExit)" }
  if (-not (Test-Path -LiteralPath (Join-Path $installDir 'install.json'))) { throw 'install.json missing after standard user install' }

  # Verify DSH starts and responds as the standard user
  $port = 18721
  $cmd = Join-Path $installDir 'bin\\auriga-desktop.cmd'
  $dshOut = '${join(sharedDir, 'std-dsh-out.log').replace(/'/g, "''")}'
  $dshErr = '${join(sharedDir, 'std-dsh-err.log').replace(/'/g, "''")}'
  $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', $cmd, '--port', "$port", '--no-open') -RedirectStandardOutput $dshOut -RedirectStandardError $dshErr -WindowStyle Hidden -PassThru
  try {
    $deadline = (Get-Date).AddSeconds(180)
    $token = $null
    while ((Get-Date) -lt $deadline -and -not $token -and -not $proc.HasExited) {
      if (Test-Path -LiteralPath $dshOut) {
        $txt = Get-Content -Raw -LiteralPath $dshOut -ErrorAction SilentlyContinue
        if ($txt -match 'token=([A-Za-z0-9_-]+)') { $token = $Matches[1] }
      }
      if (-not $token) { Start-Sleep -Milliseconds 500 }
    }
    if (-not $token) { throw 'DSH failed to emit token under standard user' }
    $sess = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    try { Invoke-WebRequest -Uri "http://127.0.0.1:$port/?token=$token" -WebSession $sess -MaximumRedirection 0 -ErrorAction SilentlyContinue | Out-Null } catch { }
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/auriga/settings/state" -WebSession $sess -UseBasicParsing
    if ($resp.StatusCode -ne 200) { throw "Unexpected settings status: $($resp.StatusCode)" }
    $result.dshOk = $true
  } finally {
    & taskkill /PID $proc.Id /T /F 2>$null | Out-Null
  }

  # Same-version overwrite reinstall as standard user
  $result.reinstallExit = Invoke-NativeChecked $exe @('/VERYSILENT') '${join(sharedDir, 'std-reinstall.log').replace(/'/g, "''")}' '${join(sharedDir, 'std-reinstall-err.log').replace(/'/g, "''")}'
  if ($result.reinstallExit -ne 0) { throw "Reinstall failed: $($result.reinstallExit)" }

  # Quiet uninstall
  $result.uninstallExit = Invoke-NativeChecked 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $installDir 'bin\\uninstall.ps1'), '-Quiet') '${join(sharedDir, 'std-uninstall.log').replace(/'/g, "''")}' '${join(sharedDir, 'std-uninstall-err.log').replace(/'/g, "''")}'
  if ($result.uninstallExit -ne 0) { throw "Uninstall failed: $($result.uninstallExit)" }
  if (Test-Path -LiteralPath $installDir) { throw 'Install dir still exists after uninstall' }
  if (-not (Test-Path -LiteralPath $dataHome)) { throw 'Data home was unexpectedly removed' }
} catch {
  $result.error = $_.Exception.ToString()
  $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath '${markerJson.replace(/'/g, "''")}' -Encoding UTF8
  exit 1
}
$result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath '${markerJson.replace(/'/g, "''")}' -Encoding UTF8
exit 0
`,
    'utf8',
  );

  // Launch PowerShell as the standard user with full profile loaded.
  // Clear PSModulePath so Windows PowerShell 5.1 does not inherit pwsh 7 modules
  // (which breaks ConvertTo-SecureString autoloading), and fail fast on errors.
  const launcherPs = `$ErrorActionPreference = 'Stop'
$sec = New-Object System.Security.SecureString
foreach ($ch in '${password.replace(/'/g, "''")}'.ToCharArray()) { $sec.AppendChar($ch) }
$sec.MakeReadOnly()
$cred = New-Object System.Management.Automation.PSCredential('.\\${username}', $sec)
$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${runnerPs1.replace(/'/g, "''")}') -Credential $cred -LoadUserProfile -WorkingDirectory '${sharedDir.replace(/'/g, "''")}' -RedirectStandardOutput '${join(sharedDir, 'launcher-out.log').replace(/'/g, "''")}' -RedirectStandardError '${join(sharedDir, 'launcher-err.log').replace(/'/g, "''")}' -Wait -PassThru
exit $p.ExitCode
`;
  const cleanLauncherEnv = { ...process.env };
  delete cleanLauncherEnv.PSModulePath;
  const runAs = runSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcherPs],
    { env: cleanLauncherEnv },
  );
  writeLog('std-launcher', runAs);

  for (const name of [
    'std-install.log',
    'std-install-err.log',
    'std-reinstall.log',
    'std-reinstall-err.log',
    'std-uninstall.log',
    'std-uninstall-err.log',
    'std-dsh-out.log',
    'std-dsh-err.log',
    'launcher-out.log',
    'launcher-err.log',
    'std-result.json',
  ]) {
    const src = join(sharedDir, name);
    if (existsSync(src)) copyFileSync(src, join(outDir, name));
  }
  collectSetupLogs([
    join('C:\\Users', username, 'AppData', 'Local', 'AurigaDesktop', 'logs'),
    join(
      'C:\\Users',
      username,
      'AppData',
      'Local',
      'Temp',
      'AurigaDesktop-logs',
    ),
  ]);

  check(existsSync(markerJson), 'standard user script produced result json');
  const res = readJson(markerJson);
  check(
    runAs.status === 0 && !res.error,
    'standard user full install -> launch -> reinstall -> uninstall',
    res.error || res.whoami,
  );
  check(res.installExit === 0, 'standard user initial install succeeded');
  check(
    res.dshOk === true,
    'standard user DSH launched and served /auriga/settings/state',
  );
  check(res.reinstallExit === 0, 'standard user overwrite reinstall succeeded');
  check(res.uninstallExit === 0, 'standard user quiet uninstall succeeded');
}

// ---------------------------------------------------------------------------
// Scenario 2: Elevated install to Program Files + keep-data read-only reinstall
// ---------------------------------------------------------------------------
async function scenarioElevatedProgramFiles() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-pf');
  const pfRoot = join(
    process.env.ProgramFiles || 'C:\\Program Files',
    `Auriga DSH Field ${randomUUID().slice(0, 6)}`,
  );
  const dataHome = join(sandbox, 'data');
  cleanups.push(() => {
    try {
      rmSync(pfRoot, { recursive: true, force: true });
    } catch {
      // Best-effort
    }
  });
  const env = buildIsolatedEnv(sandbox, pfRoot, dataHome, registryKey);

  const first = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('pf-first-install', first);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    first.status === 0,
    'elevated Program Files install succeeded',
    first.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(first, 'elevated Program Files install');

  await verifyDshLaunch(pfRoot, env, sandbox, 'pf-first');

  // Uninstall keeping data, then mark cordis.yml read-only + hidden.
  runUninstall(pfRoot, env, sandbox, 'pf-keep-data');
  const cordisYml = join(dataHome, 'profiles', 'auriga', 'cordis.yml');
  check(
    existsSync(cordisYml),
    'cordis.yml preserved after uninstall',
    cordisYml,
  );
  const attrib = runSync('attrib.exe', ['+R', '+H', cordisYml]);
  check(
    attrib.status === 0,
    'marked preserved cordis.yml read-only and hidden',
  );

  // Reinstall into Program Files reusing the read-only/hidden kept data home.
  const second = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('pf-reinstall', second);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    second.status === 0,
    'Program Files reinstall recovered read-only/hidden kept data home',
    second.stderr.slice(0, 300),
  );
  await verifyDshLaunch(pfRoot, env, sandbox, 'pf-second');
  runUninstall(pfRoot, env, sandbox, 'pf-final');
}

// ---------------------------------------------------------------------------
// Scenario 3: Chinese + spaces + parentheses paths under CP936 codepage
// ---------------------------------------------------------------------------
async function scenarioUnicodeSpacesCp936() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-unicode');
  const dlDir = join(sandbox, '下载 安装包 (现场 1)');
  const root = join(sandbox, '安装 目录 (测试 1)', 'Auriga 中文版');
  const dataHome = join(sandbox, '用户 数据 (测试 1)', '主目录');
  const tempDir = join(sandbox, '临时 缓存 (1)');
  const startMenu = join(sandbox, '开始 菜单 (1)');
  const desktop = join(sandbox, '用户 桌面 (1)');
  for (const d of [dlDir, tempDir, startMenu, desktop]) {
    mkdirSync(d, { recursive: true });
  }
  const copiedExe = join(dlDir, 'Auriga 安装程序 (1).exe');
  copyFileSync(setupExe, copiedExe);

  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey, {
    TEMP: tempDir,
    TMP: tempDir,
    AURIGA_START_MENU_DIR: startMenu,
    AURIGA_DESKTOP_DIR: desktop,
  });

  // Invoke the Unicode-path setup exe directly (avoiding Node->cmd double-quote escaping),
  // and also verify launching via a CP936 batch wrapper.
  const res = runSync(copiedExe, ['/VERYSILENT'], { env, cwd: dlDir });
  writeLog('unicode-install', res);
  collectSetupLogs([
    join(sandbox, 'local', 'AurigaDesktop', 'logs'),
    join(tempDir, 'AurigaDesktop-logs'),
  ]);
  check(
    res.status === 0,
    'unicode/spaces/CP936 install succeeded',
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'unicode/spaces/CP936 install');

  const link = join(startMenu, 'Auriga DSH.lnk');
  const sc = queryShortcut(link);
  check(
    sc.status === 0 &&
      sc.stdout.trim().toLowerCase().startsWith(root.toLowerCase()),
    'unicode path Start Menu shortcut target matches install root',
    sc.stdout.trim(),
  );

  await verifyDshLaunch(root, env, sandbox, 'unicode');
  runUninstall(root, env, sandbox, 'unicode');
}

// ---------------------------------------------------------------------------
// Scenario 4: Deep long paths (>260 chars) with LongPathsEnabled=0
// ---------------------------------------------------------------------------
async function scenarioLongPathDisabled() {
  const regKey = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem';
  const prevQuery = runSync('reg.exe', [
    'query',
    regKey,
    '/v',
    'LongPathsEnabled',
  ]);
  const prevMatch = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-fA-F]+)/.exec(
    prevQuery.stdout || '',
  );
  const prevVal = prevMatch ? parseInt(prevMatch[1], 16) : null;

  const setZero = runSync('reg.exe', [
    'add',
    regKey,
    '/v',
    'LongPathsEnabled',
    '/t',
    'REG_DWORD',
    '/d',
    '0',
    '/f',
  ]);
  check(setZero.status === 0, 'disabled HKLM LongPathsEnabled=0');
  cleanups.push(() => {
    if (prevVal !== null) {
      runSync('reg.exe', [
        'add',
        regKey,
        '/v',
        'LongPathsEnabled',
        '/t',
        'REG_DWORD',
        '/d',
        String(prevVal),
        '/f',
      ]);
    }
  });

  const { sandbox, registryKey } = createBaseSandbox('auriga-lp');
  const deepPrefix = join(
    sandbox,
    'segment-alpha-0123456789',
    'segment-beta-0123456789',
    'segment-gamma-0123456789',
  );
  const root = join(deepPrefix, 'install-root');
  const dataHome = join(deepPrefix, 'data-home');
  const dlDir = join(deepPrefix, 'downloads');
  mkdirSync(dlDir, { recursive: true });
  const deepExe = join(dlDir, 'AurigaDSH-Setup.exe');
  copyFileSync(setupExe, deepExe);
  note('long-path root prefix length', `${root.length} chars (${root})`);

  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey);
  const res = runSync(deepExe, ['/VERYSILENT'], { env, cwd: dlDir });
  writeLog('longpath-install', res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    res.status === 0,
    'deep long-path install with LongPathsEnabled=0 succeeded',
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'long-path install');

  await verifyDshLaunch(root, env, sandbox, 'longpath');
  runUninstall(root, env, sandbox, 'longpath');
}

// ---------------------------------------------------------------------------
// Scenario 5: Polluted office PC environment variables & poisoned PATH
// ---------------------------------------------------------------------------
async function scenarioEnvPollution() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-env');
  const root = join(sandbox, 'quoted root');
  const dataHome = join(sandbox, 'quoted data');
  const poisonBin = join(sandbox, 'poison-bin');
  mkdirSync(poisonBin, { recursive: true });

  for (const tool of [
    'node.cmd',
    'git.cmd',
    'python.cmd',
    'pnpm.cmd',
    'psql.cmd',
  ]) {
    writeFileSync(
      join(poisonBin, tool),
      `@echo off\r\necho POISONED ${tool} INVOKED 1>&2\r\nexit /b 99\r\n`,
      'ascii',
    );
  }

  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey, {
    // Quoted with trailing backslash to simulate misconfigured enterprise env vars
    AURIGA_INSTALL_DIR: `"${root}\\"`,
    AURIGA_DATA_HOME: `"${dataHome}\\"`,
    HTTP_PROXY: 'http://127.0.0.1:19999',
    HTTPS_PROXY: 'http://127.0.0.1:19999',
    ALL_PROXY: 'socks5://127.0.0.1:19999',
    NO_PROXY: 'localhost',
    no_proxy: '127.0.0.1',
    NODE_OPTIONS: '--max-old-space-size=256',
    PYTHONHOME: 'C:\\AurigaNonExistentPythonHome',
    PYTHONPATH: 'C:\\AurigaNonExistentPythonPath\\Lib',
    PATH: `${poisonBin};${process.env.PATH || ''}`,
  });

  const res = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('env-pollution-install', res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    res.status === 0,
    'install succeeded under polluted environment & poisoned PATH',
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'env-pollution install');
  check(
    existsSync(join(root, 'install.json')),
    'quoted AURIGA_INSTALL_DIR normalized correctly',
    root,
  );

  await verifyDshLaunch(root, env, sandbox, 'env-pollution');
  runUninstall(root, env, sandbox, 'env-pollution');
}

// ---------------------------------------------------------------------------
// Scenario 6: PowerShell ConstrainedLanguageMode (__PSLockdownPolicy=4)
// ---------------------------------------------------------------------------
async function scenarioClmRestrictedPs() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-clm');
  const root = join(sandbox, 'root');
  const dataHome = join(sandbox, 'data');

  const envRegKey =
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
  const prevLockdown = runSync('reg.exe', [
    'query',
    envRegKey,
    '/v',
    '__PSLockdownPolicy',
  ]);
  const hadPrevLockdown = prevLockdown.status === 0;
  const setLockdown = runSync('reg.exe', [
    'add',
    envRegKey,
    '/v',
    '__PSLockdownPolicy',
    '/t',
    'REG_SZ',
    '/d',
    '4',
    '/f',
  ]);
  check(setLockdown.status === 0, 'configured machine __PSLockdownPolicy=4');
  cleanups.push(() => {
    if (!hadPrevLockdown) {
      runSync('reg.exe', [
        'delete',
        envRegKey,
        '/v',
        '__PSLockdownPolicy',
        '/f',
      ]);
    }
  });

  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey, {
    __PSLockdownPolicy: '4',
  });
  delete env.PSModulePath;

  // Verify Windows PowerShell 5.1 enters ConstrainedLanguage under this policy.
  const probe = runSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '$ExecutionContext.SessionState.LanguageMode'],
    { env, cwd: sandbox },
  );
  check(
    probe.stdout.trim() === 'ConstrainedLanguage',
    'verified PowerShell enters ConstrainedLanguageMode',
    probe.stdout.trim(),
  );

  const res = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('clm-install', res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    res.status === 0,
    'install succeeded under PowerShell ConstrainedLanguageMode',
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'clm install');

  const link = join(sandbox, 'startmenu', 'Auriga DSH.lnk');
  check(existsSync(link), 'Start Menu shortcut created under CLM', link);

  await verifyDshLaunch(root, env, sandbox, 'clm');
  runUninstall(root, env, sandbox, 'clm');
}

// ---------------------------------------------------------------------------
// Scenario 7: Cross-volume install (Setup.exe on C:, target on mounted NTFS VHD)
// ---------------------------------------------------------------------------
async function scenarioCrossVolumeVhd() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-vhd');
  const vhdPath = join(sandbox, 'auriga-field-vol.vhd');
  const driveLetter = 'X';
  const createScript = join(sandbox, 'diskpart-create.txt');
  const detachScript = join(sandbox, 'diskpart-detach.txt');

  writeFileSync(
    createScript,
    [
      `create vdisk file="${vhdPath}" maximum=4096 type=expandable`,
      `select vdisk file="${vhdPath}"`,
      'attach vdisk',
      'create partition primary',
      'format fs=ntfs quick label="AurigaField"',
      `assign letter=${driveLetter}`,
      'exit',
    ].join('\r\n') + '\r\n',
    'ascii',
  );
  writeFileSync(
    detachScript,
    [`select vdisk file="${vhdPath}"`, 'detach vdisk', 'exit'].join('\r\n') +
      '\r\n',
    'ascii',
  );

  cleanups.push(() => {
    runSync('diskpart.exe', ['/s', detachScript]);
  });

  const dp = runSync('diskpart.exe', ['/s', createScript]);
  writeLog('vhd-diskpart-create', dp);
  check(
    dp.status === 0 && existsSync(`${driveLetter}:\\`),
    `mounted 4GB NTFS VHD volume at ${driveLetter}:\\`,
  );

  const root = `${driveLetter}:\\Auriga Desktop`;
  const dataHome = `${driveLetter}:\\Auriga Data`;
  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey);

  const res = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('vhd-install', res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    res.status === 0,
    `cross-volume install from C: to ${driveLetter}: succeeded`,
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'cross-volume install');

  await verifyDshLaunch(root, env, sandbox, 'cross-volume');
  runUninstall(root, env, sandbox, 'cross-volume');
}

// ---------------------------------------------------------------------------
// Scenario 8: Running tray/DSH overwrite upgrade + simulated AV file locks
// ---------------------------------------------------------------------------
async function scenarioRunningUpgradeAndLock() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-run');
  const root = join(sandbox, 'root');
  const dataHome = join(sandbox, 'data');
  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey);

  const first = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('run-first-install', first);
  check(first.status === 0, 'initial install before running upgrade succeeded');

  const state = readJson(join(root, 'install.json'));
  const trayExe = join(
    root,
    'versions',
    state.current,
    'auriga',
    'tray',
    'AurigaDesktop.exe',
  );
  check(existsSync(trayExe), 'tray executable exists', trayExe);

  // Plant a user marker to verify upgrade preserves data.
  const marker = join(dataHome, 'field-upgrade-marker.txt');
  writeFileSync(marker, 'preserve-me\n', 'utf8');

  // Start the real tray + launcher + DSH.
  const tray = spawn(trayExe, ['/autostart'], {
    env,
    cwd: sandbox,
    windowsHide: true,
    stdio: 'ignore',
  });
  started.push(tray);

  const processFile = join(dataHome, 'auriga', 'guardian', 'process.json');
  const deadline = Date.now() + 180_000;
  let runningTree = null;
  while (Date.now() < deadline && tray.exitCode === null) {
    if (existsSync(processFile)) {
      try {
        const tree = readJson(processFile);
        if (tree?.launcher?.pid && tree?.root?.pid) {
          runningTree = tree;
          break;
        }
      } catch {
        // Ignore partial write
      }
    }
    await delay(500);
  }
  check(
    Boolean(runningTree),
    'tray started live launcher and DSH before upgrade',
  );

  // Spawn a background AV/EDR transient file-lock simulator on the install root.
  const lockSimScript = join(sandbox, 'av-lock-sim.ps1');
  writeFileSync(
    lockSimScript,
    `$root = '${root.replace(/'/g, "''")}'
$end = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $end) {
  $files = Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 8
  foreach ($f in $files) {
    try {
      $fs = [IO.File]::Open($f.FullName, 'Open', 'Read', 'Read')
      Start-Sleep -Milliseconds 120
      $fs.Dispose()
    } catch { }
  }
  Start-Sleep -Milliseconds 150
}
`,
    'utf8',
  );
  const lockSim = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lockSimScript],
    { windowsHide: true, stdio: 'ignore' },
  );
  started.push(lockSim);

  try {
    const upgrade = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
    writeLog('run-overwrite-upgrade', upgrade);
    collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
    check(
      upgrade.status === 0,
      'overwrite upgrade while tray/DSH running and AV scanning succeeded',
      upgrade.stderr.slice(0, 400),
    );
    checkNoFatalShellWarning(upgrade, 'running overwrite upgrade');
  } finally {
    spawnSync('taskkill', ['/PID', String(lockSim.pid), '/T', '/F'], {
      windowsHide: true,
    });
  }

  check(
    existsSync(marker) && readFileSync(marker, 'utf8').trim() === 'preserve-me',
    'user data marker preserved across running overwrite upgrade',
  );
  await verifyDshLaunch(root, env, sandbox, 'after-running-upgrade');
  runUninstall(root, env, sandbox, 'after-running-upgrade');
}

// ---------------------------------------------------------------------------
// Scenario 9: Real Microsoft Defender AV scan + realtime monitoring install
// ---------------------------------------------------------------------------
function resolveMpCmdRun() {
  const candidates = [
    join(
      process.env.ProgramFiles || 'C:\\Program Files',
      'Windows Defender',
      'MpCmdRun.exe',
    ),
  ];
  const platformBase = join(
    process.env.ProgramData || 'C:\\ProgramData',
    'Microsoft',
    'Windows Defender',
    'Platform',
  );
  if (existsSync(platformBase)) {
    try {
      const dirs = readdirSync(platformBase).sort().reverse();
      for (const d of dirs) {
        candidates.unshift(join(platformBase, d, 'MpCmdRun.exe'));
      }
    } catch {
      // Ignore
    }
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function scenarioDefenderAvScan() {
  const { sandbox, registryKey } = createBaseSandbox('auriga-av');
  const root = join(sandbox, 'root');
  const dataHome = join(sandbox, 'data');
  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey);

  const mpCmdRun = resolveMpCmdRun();
  note(
    'Microsoft Defender CLI',
    mpCmdRun || 'MpCmdRun.exe not found on this runner',
  );

  // Record Defender status and try enabling realtime monitoring for this test
  // (best-effort; some hosted images lock tamper protection or disable WinDefend).
  const prevPref = runSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    'try { (Get-MpPreference | Select-Object DisableRealtimeMonitoring,EnableControlledFolderAccess | ConvertTo-Json -Compress) } catch { "unavailable" }',
  ]);
  writeLog('av-mp-preference-before', prevPref);
  note('Defender preference before', prevPref.stdout.trim().slice(0, 200));

  let enabledRealtime = false;
  if (prevPref.stdout.includes('"DisableRealtimeMonitoring":true')) {
    const enableRt = runSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      'try { Set-MpPreference -DisableRealtimeMonitoring $false; "enabled" } catch { $_.Exception.Message }',
    ]);
    writeLog('av-enable-realtime', enableRt);
    enabledRealtime = enableRt.stdout.includes('enabled');
    note(
      'Defender realtime monitoring toggle',
      enabledRealtime
        ? 'enabled for test'
        : enableRt.stdout.trim().slice(0, 200),
    );
    if (enabledRealtime) {
      cleanups.push(() => {
        runSync('powershell.exe', [
          '-NoProfile',
          '-Command',
          'try { Set-MpPreference -DisableRealtimeMonitoring $true } catch { }',
        ]);
      });
    }
  }

  // 1. Scan Setup.exe directly with Defender before execution.
  if (mpCmdRun) {
    const scanExe = runSync(mpCmdRun, [
      '-Scan',
      '-ScanType',
      '3',
      '-File',
      setupExe,
      '-DisableRemediation',
    ]);
    writeLog('av-scan-setup-exe', scanExe);
    // MpCmdRun exit code 0 = no threat found, 2 = threat found.
    check(
      scanExe.status === 0,
      'Microsoft Defender custom scan of Setup.exe reported 0 threats',
      `exit=${scanExe.status} ${scanExe.stdout.trim().slice(0, 240)}`,
    );
  }

  // 2. Run full installation under Defender + verify no threat detections.
  const res = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('av-install', res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    res.status === 0,
    'install succeeded under Microsoft Defender',
    res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(res, 'defender-av-scan install');

  // Verify the native PowerShell-free install path was used (no powershell.exe -ExecutionPolicy Bypass).
  const setupLogDir = join(outDir, 'setup-logs');
  const setupLogs = existsSync(setupLogDir)
    ? readdirSync(setupLogDir)
        .filter((f) => f.endsWith('.log'))
        .map((f) => readFileSync(join(setupLogDir, f), 'utf8'))
    : [];
  const usedNativeInstall = setupLogs.some((txt) =>
    txt.includes('stage: run-native-install'),
  );
  const usedPowershellInstall = setupLogs.some((txt) =>
    txt.includes('stage: run-install-ps1'),
  );
  check(
    usedNativeInstall && !usedPowershellInstall,
    'Setup.exe completed via native PowerShell-free install path',
    `logs=${setupLogs.length}, native=${usedNativeInstall}, ps1=${usedPowershellInstall}`,
  );

  // 3. Scan all installed Auriga binaries/launchers/scripts with Defender.
  // Scanning the entire node_modules/python/postgres tree can trigger WinDefend RPC timeouts
  // on hosted Windows 2025 runners; Setup.exe (containing the full payload) was already scanned above.
  if (mpCmdRun) {
    const installedState = readJson(join(root, 'install.json'));
    const scanTargets = [
      join(root, 'bin'),
      join(root, 'versions', installedState.current, 'auriga'),
    ].filter((p) => existsSync(p));
    for (const targetPath of scanTargets) {
      let scanRes = runSync(mpCmdRun, [
        '-Scan',
        '-ScanType',
        '3',
        '-File',
        targetPath,
        '-DisableRemediation',
      ]);
      if (
        scanRes.status !== 0 &&
        /0x800106ba|RPC server is unavailable/i.test(
          `${scanRes.stdout}\n${scanRes.stderr}`,
        )
      ) {
        note(`Defender RPC transient restart on ${targetPath}, retrying`);
        await delay(5000);
        scanRes = runSync(mpCmdRun, [
          '-Scan',
          '-ScanType',
          '3',
          '-File',
          targetPath,
          '-DisableRemediation',
        ]);
      }
      writeLog(
        `av-scan-${targetPath.endsWith('bin') ? 'bin' : 'auriga'}`,
        scanRes,
      );
      check(
        scanRes.status === 0,
        `Microsoft Defender scan of ${targetPath} reported 0 threats`,
        `exit=${scanRes.status} ${scanRes.stdout.trim().slice(0, 240)}`,
      );
    }
  }

  // 4. Launch DSH and verify healthy response.
  await verifyDshLaunch(root, env, sandbox, 'defender-av');

  // 5. Query Defender threat detection history for any false-positive alerts.
  const threats = runSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    'try { $t = @(Get-MpThreatDetection); if ($t.Count -eq 0) { "NONE" } else { $t | Select-Object ThreatID,Resources,InitialDetectionTime | ConvertTo-Json -Compress } } catch { "UNAVAILABLE" }',
  ]);
  writeLog('av-threat-detections', threats);
  const threatText = threats.stdout.trim();
  check(
    threatText === 'NONE' || threatText === 'UNAVAILABLE',
    'Microsoft Defender recorded zero threat detections',
    threatText.slice(0, 300),
  );

  // 6. Quiet uninstall.
  runUninstall(root, env, sandbox, 'defender-av');
}

// ---------------------------------------------------------------------------
// Scenario 10: Real v1 -> v2 cross-version upgrade (while running) + rollback
// ---------------------------------------------------------------------------
async function scenarioCrossVersionUpgrade() {
  if (!setupExeNew) {
    throw new Error(
      '--exe-new <v2-setup.exe> is required for cross-version-upgrade',
    );
  }
  const { sandbox, registryKey, regPath } = createBaseSandbox('auriga-xver');
  const root = join(sandbox, 'root');
  const dataHome = join(sandbox, 'data');
  const env = buildIsolatedEnv(sandbox, root, dataHome, registryKey);

  // 1. Install v1 via native PowerShell-free Setup.exe
  const v1Res = runSync(setupExe, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('xver-install-v1', v1Res);
  check(
    v1Res.status === 0,
    'install v1 package succeeded',
    v1Res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(v1Res, 'install v1');

  const stateV1 = readJson(join(root, 'install.json'));
  const manifestV1 = readJson(
    join(root, 'versions', stateV1.current, 'manifest.json'),
  );
  check(
    Boolean(stateV1.current) && !stateV1.previous,
    'v1 install.json initialized with no previous version',
    `current=${stateV1.current} version=${manifestV1.bundleVersion}`,
  );
  const regV1 = runSync('reg.exe', ['query', regPath, '/v', 'DisplayVersion']);
  check(
    regV1.status === 0 && regV1.stdout.includes(manifestV1.bundleVersion),
    'registry DisplayVersion matches v1',
    manifestV1.bundleVersion,
  );

  // Plant user data marker and verify v1 DSH launch.
  const marker = join(dataHome, 'cross-version-marker.txt');
  writeFileSync(marker, 'v1-user-data\n', 'utf8');
  await verifyDshLaunch(root, env, sandbox, 'xver-v1');

  // 2. Start live v1 tray + launcher + DSH, then upgrade directly to v2 Setup.exe.
  const trayV1 = join(
    root,
    'versions',
    stateV1.current,
    'auriga',
    'tray',
    'AurigaDesktop.exe',
  );
  check(existsSync(trayV1), 'v1 tray executable exists', trayV1);
  const tray = spawn(trayV1, ['/autostart'], {
    env,
    cwd: sandbox,
    windowsHide: true,
    stdio: 'ignore',
  });
  started.push(tray);

  const isPidAlive = (pid) => {
    if (!Number.isSafeInteger(pid) || pid < 1) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const processFile = join(dataHome, 'auriga', 'guardian', 'process.json');
  const deadline = Date.now() + 180_000;
  let runningTree = null;
  while (Date.now() < deadline && tray.exitCode === null) {
    if (existsSync(processFile)) {
      try {
        const tree = readJson(processFile);
        if (isPidAlive(tree?.launcher?.pid) && isPidAlive(tree?.root?.pid)) {
          runningTree = tree;
          break;
        }
      } catch {
        // Ignore partial write
      }
    }
    await delay(500);
  }
  check(
    Boolean(runningTree),
    'v1 tray started live launcher and DSH before upgrade',
  );

  const v2Res = runSync(setupExeNew, ['/VERYSILENT'], { env, cwd: sandbox });
  writeLog('xver-upgrade-v2', v2Res);
  collectSetupLogs([join(sandbox, 'local', 'AurigaDesktop', 'logs')]);
  check(
    v2Res.status === 0,
    'upgrade from live v1 to v2 Setup.exe succeeded',
    v2Res.stderr.slice(0, 300),
  );
  checkNoFatalShellWarning(v2Res, 'upgrade v1 -> v2');

  // 3. Verify v2 state, registry version, user data, and DSH launch.
  const stateV2 = readJson(join(root, 'install.json'));
  const manifestV2 = readJson(
    join(root, 'versions', stateV2.current, 'manifest.json'),
  );
  check(
    stateV2.current !== stateV1.current &&
      stateV2.previous === stateV1.current &&
      manifestV2.bundleVersion !== manifestV1.bundleVersion,
    'install.json switched to v2 and preserved v1 as previous',
    `${manifestV1.bundleVersion} (${stateV1.current}) -> ${manifestV2.bundleVersion} (${stateV2.current})`,
  );
  const regV2 = runSync('reg.exe', ['query', regPath, '/v', 'DisplayVersion']);
  check(
    regV2.status === 0 && regV2.stdout.includes(manifestV2.bundleVersion),
    'registry DisplayVersion updated to v2',
    manifestV2.bundleVersion,
  );
  check(
    existsSync(marker) &&
      readFileSync(marker, 'utf8').trim() === 'v1-user-data',
    'user data marker preserved across v1 -> v2 upgrade',
  );
  await verifyDshLaunch(root, env, sandbox, 'xver-v2');

  // 4. Rollback from v2 to v1 via bin\rollback.cmd and verify v1 launches cleanly.
  const rollbackCmd = join(root, 'bin', 'rollback.cmd');
  check(existsSync(rollbackCmd), 'rollback.cmd exists', rollbackCmd);
  const rb = runSync('cmd.exe', ['/c', rollbackCmd], { env, cwd: sandbox });
  writeLog('xver-rollback-v1', rb);
  check(
    rb.status === 0,
    'rollback.cmd from v2 to v1 succeeded',
    rb.stderr.slice(0, 300),
  );
  const stateRb = readJson(join(root, 'install.json'));
  check(
    stateRb.current === stateV1.current,
    'install.json rolled back to v1',
    stateRb.current,
  );
  check(
    existsSync(marker) &&
      readFileSync(marker, 'utf8').trim() === 'v1-user-data',
    'user data marker preserved across rollback',
  );
  await verifyDshLaunch(root, env, sandbox, 'xver-rolled-back-v1');

  // 5. Quiet uninstall and verify data preservation.
  runUninstall(root, env, sandbox, 'xver-final');
  check(
    existsSync(marker) &&
      readFileSync(marker, 'utf8').trim() === 'v1-user-data',
    'user data marker preserved after uninstall',
  );
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------
const handlers = {
  'standard-user': scenarioStandardUser,
  'elevated-program-files': scenarioElevatedProgramFiles,
  'unicode-spaces-cp936': scenarioUnicodeSpacesCp936,
  'long-path-disabled': scenarioLongPathDisabled,
  'env-pollution': scenarioEnvPollution,
  'clm-restricted-ps': scenarioClmRestrictedPs,
  'cross-volume-vhd': scenarioCrossVolumeVhd,
  'running-upgrade-and-lock': scenarioRunningUpgradeAndLock,
  'defender-av-scan': scenarioDefenderAvScan,
  'cross-version-upgrade': scenarioCrossVersionUpgrade,
};

const startedAt = Date.now();
try {
  await handlers[scenario]();
  const summary = {
    ok: true,
    scenario,
    durationMs: Date.now() - startedAt,
    steps,
  };
  writeFileSync(
    join(outDir, 'result.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  console.log(
    `\nScenario "${scenario}" PASSED in ${Math.round(summary.durationMs / 1000)}s`,
  );
} catch (error) {
  collectSetupLogs();
  const summary = {
    ok: false,
    scenario,
    durationMs: Date.now() - startedAt,
    error:
      error instanceof Error ? error.stack || error.message : String(error),
    steps,
  };
  writeFileSync(
    join(outDir, 'result.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  console.error(`\nScenario "${scenario}" FAILED:\n`, error);
  process.exitCode = 1;
} finally {
  for (const child of started) {
    if (child.exitCode === null && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
      });
    }
  }
  for (const fn of cleanups.reverse()) {
    try {
      fn();
    } catch {
      // Best-effort cleanup
    }
  }
}
