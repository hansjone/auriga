/**
 * Kept user data after uninstall must stay reusable on the next install.
 * Upstream dump-config always rewrites profiles/<name>/cordis.yml; Windows
 * read-only attributes and elevated-install DACLs commonly leave that file
 * unwritable and turn a keep-data reinstall into a smoke failure.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertLocalPath } from './host-lock.mjs';
import { systemTool } from './system-tools.mjs';
import { spawnWinHelper } from './win-helper.mjs';

const PROFILE = 'auriga';

const PROFILE_REWRITE_FILES = [
  'cordis.yml',
  'cordis.patch.yml',
  'package.json',
];

const grantScript = `
$ErrorActionPreference = 'Stop'
$path = $env:AURIGA_DATA_HOME_PATH
if (-not [IO.Directory]::Exists($path)) { return }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$dirItem = Get-Item -LiteralPath $path
$acl = $dirItem.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$propagate = [Security.AccessControl.PropagationFlags]::None
$rule = New-Object Security.AccessControl.FileSystemAccessRule(
  $identity.User, 'Modify', $inherit, $propagate, 'Allow')
$acl.AddAccessRule($rule)
[IO.Directory]::SetAccessControl($path, $acl)
`;

function clearReadOnly(file) {
  if (!existsSync(file)) return;
  try {
    // On Windows this clears FILE_ATTRIBUTE_READONLY; elsewhere it widens mode.
    chmodSync(file, 0o666);
  } catch {
    /* Probe below reports a durable failure. */
  }
  if (process.platform === 'win32') {
    // Node open('w') on Windows also fails with EPERM when FILE_ATTRIBUTE_HIDDEN
    // or FILE_ATTRIBUTE_SYSTEM is set; clear them best-effort via attrib.exe.
    try {
      spawnSync(systemTool('attrib'), ['-R', '-H', '-S', file], {
        windowsHide: true,
        timeout: 10000,
      });
    } catch {
      /* Probe below reports a durable failure. */
    }
  }
}

export function summarizeFailure(raw, maxLength = 240) {
  const text = String(raw ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(
      /\b(token|password|passwd|secret|api[_-]?key)\s*[:=]\s*\S+/gi,
      '$1=REDACTED',
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 REDACTED')
    .trim();
  if (!text) return 'unknown error';
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

function grantCurrentUserModify(directory, ops = {}) {
  const runGrant =
    ops.grant ??
    ((dir) =>
      spawnWinHelper(['grant-modify', dir], { timeout: 60000 }) ??
      spawnSync(
        systemTool('WindowsPowerShell/v1.0/powershell'),
        ['-NoProfile', '-NonInteractive', '-Command', grantScript],
        {
          env: { ...process.env, AURIGA_DATA_HOME_PATH: dir },
          windowsHide: true,
          encoding: 'utf8',
          timeout: 60000,
        },
      ));
  const result = runGrant(directory);
  if (result.status !== 0) {
    const rawDetail =
      result.error?.message ||
      result.stderr ||
      result.stdout ||
      `exit ${result.status}`;
    const detail = summarizeFailure(rawDetail);
    throw Object.assign(
      new Error(
        `无法修复用户数据目录写权限（${detail}），请关闭占用程序后重试，或检查杀软/受控文件夹访问。[desktop.data_home_access_denied]`,
      ),
      {
        code: 'desktop.data_home_access_denied',
        cause: result.error || new Error(result.stderr || 'grant failed'),
      },
    );
  }
}

function probeRewrite(file, ops = {}) {
  const openFile = ops.open ?? openSync;
  mkdirSync(dirname(file), { recursive: true });
  assertLocalPath(file);
  clearReadOnly(file);
  const existed = existsSync(file);
  // Prefer opening for write like upstream writeFileSync(cordis.yml).
  let fd;
  try {
    fd = openFile(file, existed ? 'r+' : 'wx');
    if (!existed) writeFileSync(fd, '# auriga desktop writability probe\n');
  } catch (error) {
    const detail = summarizeFailure(
      [error?.code, error?.message].filter(Boolean).join(': '),
    );
    throw Object.assign(
      new Error(
        `保留的用户数据目录无法写入（${detail}）。请关闭占用该目录的程序后重试；若仍失败，检查杀软或受控文件夹访问。[desktop.data_home_not_writable]`,
      ),
      {
        code: 'desktop.data_home_not_writable',
        cause: error,
      },
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (!existed) {
    try {
      unlinkSync(file);
    } catch {
      /* Leave the probe file if cleanup races; install will rewrite it. */
    }
  }
}

/**
 * Make a previously kept data home usable before profile seed / smoke.
 * Probe effective access before any ACL repair. Modify includes ordinary
 * writes but not the permission to change an administrator-owned ACL.
 */
export function ensureDataHomeWritable(dataHome, ops = {}) {
  dataHome = resolve(dataHome);
  assertLocalPath(dataHome);
  if (!existsSync(dataHome)) return { repaired: false };

  const profile = join(dataHome, 'profiles', PROFILE);
  const hadProfile = existsSync(profile);
  // Fresh installs must not create profile directories here: first-install cancel
  // and failure cleanup expect an empty or wholly owned data home.
  // Reject junctions/reparse points before any chmod or ACL mutation so a
  // linked profile cannot clear read-only bits on an outside target.
  const candidates = hadProfile
    ? [
        ...PROFILE_REWRITE_FILES.map((name) => join(profile, name)),
        join(dataHome, 'cordis.patch.yml'),
      ]
    : [];
  if (hadProfile) {
    assertLocalPath(profile);
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      assertLocalPath(file);
      clearReadOnly(file);
    }
  }

  const checkAccess = () => {
    probeRewrite(join(dataHome, `auriga-write-probe-${randomUUID()}`), ops);
    if (hadProfile) probeRewrite(join(profile, 'cordis.yml'), ops);
  };
  try {
    checkAccess();
    return { repaired: true };
  } catch (error) {
    if (
      (ops.platform ?? process.platform) !== 'win32' ||
      error.code !== 'desktop.data_home_not_writable'
    )
      throw error;
    // Preserve the existing repair path for a genuinely inaccessible kept
    // home, but never require WRITE_DAC to use a healthy one.
    grantCurrentUserModify(dataHome, ops);
    checkAccess();
    return { repaired: true };
  }
}
