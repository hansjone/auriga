import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempBase } from './helpers.mjs';

const source = readFileSync(
  new URL('../windows/sfx/Stub.cs', import.meta.url),
  'utf8',
);
function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return source.slice(first, last);
}
// Source-order checks supplement the compiled pure/readonly probes. They never
// execute setup, create staging, touch registry entries or stop the real tray.
test('silent integrity guard precedes install resolution, staging and payload', () => {
  const body = section(
    'static int Install(string[] args)',
    'static readonly SecurityIdentifier AdministratorsSid',
  );
  const guard = body.indexOf(
    'RequireInstallIntegrity(GetProcessIntegrityLevel);',
  );
  assert.ok(guard >= 0);
  for (const operation of [
    'ResolveSilentInstallDir(args)',
    'CreateStagingDirectory(',
    'OpenPayload(',
  ]) {
    assert.ok(body.indexOf(operation) > guard, operation);
  }
});
test('wizard integrity guard precedes logs and old-client shutdown', () => {
  const body = section(
    'void StartInstall()',
    'cancelFile = Path.Combine(temp, "decision");',
  );
  const guard = body.indexOf(
    'Setup.RequireInstallIntegrity(Setup.GetProcessIntegrityLevel);',
  );
  assert.ok(guard >= 0);
  for (const operation of [
    'Setup.OpenSetupLog(',
    'Setup.PrepareUpgrade(',
    'StopExistingForUpgrade',
  ]) {
    assert.ok(body.indexOf(operation) > guard, operation);
  }
  assert.match(
    body,
    /catch \(Exception error\) \{ Fail\(error.Message\); return; \}/,
  );
});
test('token query uses integrity class 25 and read-only process access', () => {
  assert.match(source, /const int TokenIntegrityLevel = 25;/);
  assert.match(source, /const uint TokenQuery = 0x0008;/);
  const body = section(
    'public static int GetProcessIntegrityLevel()',
    'internal static void RequireInstallIntegrity',
  );
  assert.match(body, /OpenProcessToken\(GetCurrentProcess\(\), TokenQuery/);
  assert.match(body, /finally/);
  assert.match(body, /Marshal.FreeHGlobal\(buffer\)/);
  assert.match(body, /CloseHandle\(token\)/);
  assert.doesNotMatch(
    body,
    /SetTokenInformation|SetNamedSecurityInfo|CreateProcess|Set-Acl|icacls/,
  );
});

test('retired plugin recovery stops before setup and leaves no wizard toggle', () => {
  const body = section(
    'static int Start(string[] args)',
    'public static Slice OpenPayload',
  );
  const filter = body.indexOf('args = FilterRetiredRecoveryArgs(args);');
  const guard = body.indexOf('if (args == null)');
  assert.ok(filter >= 0 && guard > filter);
  const stop = body.indexOf('return 1;', guard);
  assert.ok(guard >= 0 && stop > guard);
  for (const op of [
    'new LanguagePickerDialog(',
    'new Wizard(',
    'return Install(args)',
  ]) {
    assert.ok(body.indexOf(op) > stop, op);
  }
  assert.match(body.slice(guard, stop), /desktop\.plugin_recovery_removed/);
  assert.doesNotMatch(
    source,
    /recoverPluginsBox|备份业务插件并离线恢复启动|offline recovery start|cliArgs\.Add\("--recover-plugin-profile"\)/i,
  );
  const ps = readFileSync(
    new URL('../windows/install.ps1', import.meta.url),
    'utf8',
  );
  const reject = ps.indexOf('desktop.plugin_recovery_removed');
  assert.ok(
    reject > ps.indexOf('if ($RecoverPluginProfile)') &&
      ps.indexOf('if ($RecoverPluginProfile)') > 0,
  );
  assert.ok(ps.indexOf('$payload = Join-Path') > reject);
  assert.doesNotMatch(ps, /--recover-plugin-profile/);
});

test('legacy recovery CLI fails before reading payload or creating a profile', (t) => {
  const base = tempBase(t);
  const root = join(base, 'root');
  const home = join(base, 'data');
  const payload = join(base, 'payload');
  mkdirSync(join(payload, 'auriga'), { recursive: true });
  writeFileSync(join(payload, 'auriga', 'defaults.json'), '{broken');
  const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
  for (const [flags, removed] of [
    [['--recover-plugin-profile'], true],
    [['--recover-plugin-profile=true'], true],
    [['--RECOVER-PLUGIN-PROFILE:$TRUE'], true],
    [['--recover-plugin-profile', '--progress'], true],
    [['--recover-plugin-profile='], true],
    [
      ['--recover-plugin-profile', 'true', '--recover-plugin-profile', 'false'],
      true,
    ],
    [
      ['--recover-plugin-profile', '0', '--recover-plugin-profile', 'true'],
      true,
    ],
    [['--recover-plugin-profile', '0'], false],
    [['--RECOVER-PLUGIN-PROFILE:$FALSE', '--recover-plugin-profile=0'], false],
    [['--recover-plugin-profile-extra'], false],
    [['--recover-plugin-profile', 'false'], false],
    [['--recover-plugin-profile=0'], false],
    [['--', '--recover-plugin-profile'], false],
    [[], false],
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        cli,
        'install',
        '--root',
        root,
        '--data-home',
        home,
        '--payload',
        payload,
        ...flags,
      ],
      { encoding: 'utf8', timeout: 10000, windowsHide: true },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1, flags.join(' '));
    if (removed)
      assert.match(result.stderr, /desktop\.plugin_recovery_removed/);
    else assert.match(result.stderr, /JSON/);
    assert.equal(existsSync(root), false);
    assert.equal(existsSync(home), false);
  }
});
