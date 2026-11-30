import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
