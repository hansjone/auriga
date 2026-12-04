import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { assertLocalPath } from './host-lock.mjs';
import { systemTool } from './system-tools.mjs';
import { spawnWinHelper } from './win-helper.mjs';

// Explicit current-user SID avoids OWNER RIGHTS/default Administrators ownership.
// DELETE and WriteAttributes support Windows/libuv unlink during version cleanup.
// WriteData/AppendData deny file contents, directory entries and cache creation.
// Owners retain DACL control. Enabled SeRestorePrivilege with backup semantics
// can override write denies, including Node/libuv file opens on an elevated host.
// Package verification and launcher repair diagnostics cover those modified bytes.
const script = `
$ErrorActionPreference = 'Stop'
$path = $env:AURIGA_PYTHON_RUNTIME_DIRECTORY
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$propagate = [Security.AccessControl.PropagationFlags]::None
$allow = [Security.AccessControl.AccessControlType]::Allow
$system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($system, 'FullControl', $inherit, $propagate, $allow)))
if ($env:AURIGA_PYTHON_RUNTIME_MODE -eq 'create') {
  $acl.SetOwner($sid)
  if ([IO.Directory]::Exists($path)) { throw 'Python runtime directory already exists' }
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', $inherit, $propagate, $allow)))
  (New-Object IO.DirectoryInfo($path)).Create($acl)
} else {
  $dirInfo = New-Object IO.DirectoryInfo($path)
  $existingOwner = $dirInfo.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier])
  if (-not $existingOwner.Equals($sid)) { $acl.SetOwner($sid) }
  $rights = [Security.AccessControl.FileSystemRights]'ReadAndExecute, Delete, ChangePermissions, WriteAttributes'
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $rights, $inherit, $propagate, $allow)))
  $denyWrite = [Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes'
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $denyWrite, $inherit, $propagate, 'Deny')))
  try {
    $dirInfo.SetAccessControl($acl)
  } catch [UnauthorizedAccessException], [System.Security.AccessControl.PrivilegeNotHeldException] {
    $daclOnly = New-Object Security.AccessControl.DirectorySecurity
    $daclOnly.SetAccessRuleProtection($true, $false)
    $daclOnly.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($system, 'FullControl', $inherit, $propagate, $allow)))
    $daclOnly.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $rights, $inherit, $propagate, $allow)))
    $daclOnly.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $denyWrite, $inherit, $propagate, 'Deny')))
    $dirInfo.SetAccessControl($daclOnly)
  }
}
`;

function summarizeProtectionError(raw, maxLength = 240) {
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

function isNonFatalOwnershipOrAclError(detail) {
  return /(?:UnauthorizedAccessException|PrivilegeNotHeldException|Attempted to perform an unauthorized operation|not allowed to be the owner|Access is denied|拒绝访问|\bEPERM\b|\bEACCES\b|Administrators)/i.test(
    detail,
  );
}

function apply(directory, mode, ops = {}) {
  assertLocalPath(directory);
  const run =
    ops.run ??
    ((dir, opMode) =>
      spawnWinHelper(['protect-python', dir, opMode], { timeout: 120000 }) ??
      spawnSync(
        systemTool('WindowsPowerShell/v1.0/powershell'),
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          env: {
            ...process.env,
            AURIGA_PYTHON_RUNTIME_DIRECTORY: dir,
            AURIGA_PYTHON_RUNTIME_MODE: opMode,
          },
          windowsHide: true,
          encoding: 'utf8',
          timeout: 120000,
        },
      ));
  const warn = ops.warn ?? ((message) => console.warn(message));
  const result = run(directory, mode);
  if (result.status !== 0) {
    const detail = summarizeProtectionError(
      result.stderr ||
        result.error?.message ||
        result.stdout ||
        `exit ${result.status}`,
    );
    if (isNonFatalOwnershipOrAclError(detail)) {
      if (mode === 'create' && !existsSync(directory)) {
        mkdirSync(directory, { recursive: true });
        warn(
          `[auriga-installer] Python 运行时目录 ACL 初始化已降级为普通目录（属主/权限差异，不影响安装继续）：${directory}（${detail}）`,
        );
        return { degraded: true, detail };
      }
      if (mode === 'seal') {
        warn(
          `[auriga-installer] Python 运行时只读 ACL 加固已降级跳过（属主/权限差异，不影响安装继续）：${directory}（${detail}）`,
        );
        return { degraded: true, detail };
      }
    }
    throw Object.assign(
      new Error(
        `Python运行时只读保护失败（${detail}），请重新运行安装包修复。[desktop.python_runtime_protection_failed]`,
      ),
      {
        code: 'desktop.python_runtime_protection_failed',
        repair: 'reinstall',
        detail,
      },
    );
  }
  return { degraded: false };
}

function chmodTreeReadOnly(root) {
  assertLocalPath(root);
  const walk = (path) => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path, entry));
      // Owner needs directory write to unlink children during cleanup/rollback.
      // Files below stay read-only so contents cannot be rewritten in place.
      chmodSync(path, 0o755);
    } else if (info.isFile()) {
      const executable = (info.mode & 0o111) !== 0;
      chmodSync(path, executable ? 0o555 : 0o444);
    }
  };
  walk(root);
}

export function createPythonDirectory(version, ops = {}) {
  const directory = join(version, 'runtime/python');
  mkdirSync(dirname(directory), { recursive: true });
  if ((ops.platform ?? process.platform) === 'win32')
    return apply(directory, 'create', ops);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  return { degraded: false };
}

export function protectPythonDirectory(version, ops = {}) {
  const directory = join(version, 'runtime/python');
  if (!existsSync(directory)) return { degraded: false };
  const platform = ops.platform ?? process.platform;
  if (platform === 'win32') return apply(directory, 'seal', ops);
  if (platform === 'linux') chmodTreeReadOnly(directory);
  return { degraded: false };
}
