/** Read-only Windows mandatory-label release gate (not an ACL repair). */
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { clientPlatform } from './platform.mjs';
import { spawnReleaseHelper } from './helper-exec.mjs';

export function readMandatoryLabels(
  path,
  { spawn = spawnSync, env = process.env } = {},
) {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
  if (!systemRoot)
    throw new Error('Cannot query Windows integrity: SystemRoot is missing');
  const result = spawnReleaseHelper(
    'windows-integrity.ps1',
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive'],
    [],
    {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: { ...env, AURIGA_INTEGRITY_QUERY_PATH: resolve(path) },
    },
    { spawn },
  );
  if (result.error || result.signal || result.status !== 0) {
    const detail =
      result.error?.message ||
      result.stderr?.trim() ||
      (result.signal ? `signal=${result.signal}` : `exit=${result.status}`);
    throw new Error(
      `Cannot query Windows integrity for ${path}: ${detail}. ` +
        'Integrity is unverified; build refused. Check script trust/execution policy with the environment maintainer; no policy or ACL was changed.',
    );
  }
  let report;
  try {
    report = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Invalid Windows integrity response for ${path}`);
  }
  if (
    report?.schema !== 1 ||
    !Array.isArray(report.labels) ||
    report.labels.some(
      (label) =>
        !Number.isInteger(label?.rid) ||
        label.rid < 0 ||
        label.rid > 0xffffffff ||
        !Number.isInteger(label.flags) ||
        label.flags < 0 ||
        label.flags > 255,
    )
  )
    throw new Error(`Invalid Windows integrity labels for ${path}`);
  return report.labels;
}

export function assertSafeMandatoryLabels(
  labels,
  path,
  { directory = false } = {},
) {
  // Below Medium includes Low (0x1000) and Untrusted (0); inherited ACEs
  // are as dangerous as explicit ones. Preflight examines propagation flags.
  if (
    labels.some(
      ({ rid, flags }) => rid < 0x2000 && (!directory || (flags & 3) !== 0),
    )
  )
    throw new Error(
      `Unsafe Low/Untrusted mandatory integrity label on ${path}${directory ? ' (inheritable by build output)' : ''}; build refused. No ACL was changed; package is not usable.`,
    );
}

export function nearestExistingDirectory(path, stat = statSync) {
  let current = resolve(path);
  for (;;) {
    try {
      if (!stat(current).isDirectory())
        throw new Error(`Output ancestor is not a directory: ${current}`);
      return current;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error; // Access errors must not be treated as missing.
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

export function checkWindowsBuildIntegrity(
  path,
  {
    target,
    directory = false,
    platform = process.platform,
    readLabels = readMandatoryLabels,
    stat = statSync,
  } = {},
) {
  if (clientPlatform(target).target !== 'win-x64') return;
  if (platform !== 'win32')
    throw new Error('Windows build integrity requires a Windows host');
  const checked = directory
    ? nearestExistingDirectory(path, stat)
    : resolve(path);
  if (!directory && !stat(checked).isFile())
    throw new Error(`Missing executable: ${checked}`);
  assertSafeMandatoryLabels(readLabels(checked), checked, { directory });
}
