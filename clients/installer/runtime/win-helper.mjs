/**
 * Thin wrapper around the bundled native Win32 helper (`auriga-win-helper.exe`).
 * Falls back cleanly to null when the helper binary is unavailable (e.g. non-Windows
 * or lightweight unit-test fixtures that do not compile C# helpers).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
let relocatedHelperPath = null;

export function setWinHelperPath(path) {
  relocatedHelperPath = path || null;
}

/**
 * Only relocate the helper pointer when this running module itself lived inside
 * `fromDir` (i.e. setup running out of the unpacked payload that was moved).
 * Long-lived processes (e.g. in-app update prestage running from an installed
 * version) never live inside `payload` and must not pollute global state.
 */
export function relocateWinHelperIfInside(fromDir, toDir) {
  if (!fromDir || !toDir) return false;
  const rel = relative(resolve(fromDir), resolve(here));
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  relocatedHelperPath = join(resolve(toDir), rel, 'auriga-win-helper.exe');
  return true;
}

export function winHelperPath() {
  if (process.platform !== 'win32') return null;
  const bundled = join(here, 'auriga-win-helper.exe');
  if (existsSync(bundled)) return bundled;
  if (relocatedHelperPath && existsSync(relocatedHelperPath)) {
    return relocatedHelperPath;
  }
  return null;
}

// Log only process metadata: the probe's arguments and output can contain
// local paths and process command lines (including credentials).
export function runStartupProbe(helper, args, options, run = spawnSync) {
  const { error, pid, status, signal, stdout } = run(helper, args, {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!error && status === 0 && !signal) return stdout;
  const childPid = Number.isInteger(pid) && pid > 0 ? pid : null;
  const outcome =
    error?.code === 'ETIMEDOUT'
      ? 'timeout'
      : error
        ? childPid
          ? 'execution-error'
          : 'spawn-failed'
        : signal
          ? 'signaled'
          : 'exited';
  const fields = [`outcome=${outcome}`, `pid=${childPid ?? 'unavailable'}`];
  if (error?.code) fields.push(`code=${error.code}`);
  if (outcome === 'timeout') fields.push(`timeoutMs=${options.timeout}`);
  if (Number.isInteger(status)) {
    const hex = (status >>> 0).toString(16).toUpperCase().padStart(8, '0');
    fields.push(`exit=${status}`, `exitHex=0x${hex}`);
  }
  if (signal) fields.push(`signal=${signal}`);
  throw new Error(`auriga-win-helper.exe startup-probe: ${fields.join(' ')}`);
}

export function execWinHelper(args, { timeout = 15000 } = {}) {
  const helper = winHelperPath();
  if (!helper) return null;
  const options = {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  return args[0] === 'startup-probe'
    ? runStartupProbe(helper, args, options)
    : execFileSync(helper, args, options);
}

export function spawnWinHelper(args, { timeout = 60000 } = {}) {
  const helper = winHelperPath();
  if (!helper) return null;
  return spawnSync(helper, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runZipHelper(subcommand, args, options = {}) {
  const helper = options.helper ?? winHelperPath();
  if (!helper) {
    const err = new Error(
      `auriga-win-helper.exe ${subcommand}: helper unavailable`,
    );
    err.code = 'ENOENT';
    err.stderr = 'auriga-win-helper.exe unavailable';
    throw err;
  }
  const run = options.run ?? spawnSync;
  const timeout =
    options.timeout ?? (subcommand === 'extract-zip' ? 300000 : 60000);
  const result = run(helper, [subcommand, ...args], {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = (result.stderr ?? '').trim();
  if (result.error || result.status !== 0 || result.signal) {
    const code = result.error?.code ?? result.status ?? result.signal ?? 1;
    const detail = stderr || result.error?.message || `exit ${code}`;
    const err = new Error(
      `auriga-win-helper.exe ${subcommand} failed: ${detail}`,
    );
    err.code = code;
    err.stderr = stderr || (result.error?.message ?? '');
    throw err;
  }
  return result.stdout ?? '';
}

export function listZipEntriesViaHelper(zipPath, options = {}) {
  const stdout = runZipHelper('list-zip', [zipPath], options);
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (cause) {
    const err = new Error(
      `auriga-win-helper.exe list-zip returned invalid JSON: ${cause.message}`,
    );
    err.code = 'EPROTO';
    err.stderr = stdout.slice(0, 512);
    throw err;
  }
  if (!Array.isArray(parsed)) {
    const err = new Error(
      'auriga-win-helper.exe list-zip did not return an array',
    );
    err.code = 'EPROTO';
    err.stderr = stdout.slice(0, 512);
    throw err;
  }
  return parsed;
}

function normalizeExcludePrefix(value) {
  let prefix = String(value ?? '')
    .trim()
    .replace(/\\/g, '/');
  while (prefix.startsWith('./')) prefix = prefix.slice(2);
  prefix = prefix.replace(/^\/+|\/+$/g, '');
  return prefix;
}

export function extractZipViaHelper(zipPath, destDir, options = {}) {
  const excludeArgs = [];
  const rawExclude = Array.isArray(options.exclude) ? options.exclude : [];
  for (const item of rawExclude) {
    const prefix = normalizeExcludePrefix(item);
    if (!prefix) continue;
    excludeArgs.push('--exclude', prefix);
  }
  runZipHelper('extract-zip', [zipPath, destDir, ...excludeArgs], options);
}
