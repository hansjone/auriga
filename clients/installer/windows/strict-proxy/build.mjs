import { unavailable, windowsLaunch } from './strict-windows-launch.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// This source-only harness builds the V2 helper for tests and the isolated VM.
// Desktop builds do not compile or distribute any of these components.
export function compileWindowsGuard(output) {
  const compiler = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
  );
  mkdirSync(dirname(output), { recursive: true });
  const run = spawnSync(
    compiler,
    [
      '/nologo',
      '/codepage:65001',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/warnaserror+',
      '/out:' + output,
      fileURLToPath(new URL('./Probe.cs', import.meta.url)),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error('Windows guard build failed: ' + run.stdout + run.stderr);
  return output;
}

// The V2 launcher belongs to the isolated validation harness only.
// Do not distribute this source module in the desktop runtime.
// The probe only queries the installed system component. It never elevates,
// installs a service, changes host firewall settings or accepts a provider path.
export function probeWindowsCandidate({ dir }) {
  if (process.platform !== 'win32' || !dir) return false;
  try {
    const run = spawnSync(
      join(dir, 'auriga/runtime/auriga-strict-guard.exe'),
      ['probe-v2'],
      {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 128,
        encoding: 'utf8',
        env: { SystemRoot: process.env.SystemRoot },
      },
    );
    return (
      !run.error && run.status === 0 && run.stdout === 'AurigaStrictProxyV2'
    );
  } catch {
    return false;
  }
}

export function prepareWindowsCandidate({ dir, localProxy, port }) {
  if (!probeWindowsCandidate({ dir })) throw unavailable();
  return windowsLaunch(localProxy, port);
}
