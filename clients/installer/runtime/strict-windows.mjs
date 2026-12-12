import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { unavailable, windowsLaunch } from './strict-windows-launch.mjs';

// The probe only queries the installed system component. It never elevates,
// installs a service, changes host firewall settings or accepts a provider path.
export function probeWindowsGuard({ dir }) {
  if (process.platform !== 'win32' || !dir) return false;
  try {
    const run = spawnSync(
      join(dir, 'auriga/runtime/auriga-strict-guard.exe'),
      ['probe-v1'],
      {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 128,
        encoding: 'utf8',
        env: { SystemRoot: process.env.SystemRoot },
      },
    );
    return (
      !run.error && run.status === 0 && run.stdout === 'AurigaStrictProxyV1'
    );
  } catch {
    return false;
  }
}

export function prepareWindowsGuard({ dir, localProxy }) {
  if (!probeWindowsGuard({ dir })) throw unavailable();
  return windowsLaunch(localProxy);
}
