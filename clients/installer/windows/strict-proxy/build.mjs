import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Match the existing desktop helper toolchain. The WDK driver is a separate,
// administrator-installed package, never compiled or loaded by the app.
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
