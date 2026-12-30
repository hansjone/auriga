# Installs or upgrades Auriga Desktop from this package.
# Setup normally runs as the signed-in user. Managed installs may explicitly
# supply a different writable root with -InstallDir or AURIGA_INSTALL_DIR.
param(
  [string]$InstallDir = $(if ($env:AURIGA_INSTALL_DIR) { $env:AURIGA_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\AurigaDesktop' }),
  [string]$DataHome = $(if ($env:AURIGA_DATA_HOME) { $env:AURIGA_DATA_HOME } else { Join-Path $env:LOCALAPPDATA 'AurigaDesktop\home' }),
  [string]$PlatformOrigin = $env:AURIGA_PLATFORM_ORIGIN,
  [string]$PlatformAccessMode,
  [string]$ConfirmPlatformOrigin,
  [string]$StartMenuDir = $(if ($env:AURIGA_START_MENU_DIR) { $env:AURIGA_START_MENU_DIR } else { Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs' }),
  [string]$DesktopDir = $env:AURIGA_DESKTOP_DIR,
  [string]$RegistryKey = $(if ($env:AURIGA_REGISTRY_KEY) { $env:AURIGA_REGISTRY_KEY } else { 'AurigaDesktop' }),
  [switch]$NoDesktopShortcut,
  [switch]$NoShortcuts,
  [switch]$Autostart,
  [switch]$NoAutostart,
  # Setup wizard: machine-readable steps on stdout, and cancellation by creating this file.
  [switch]$Progress,
  [switch]$MovePayload,
  [switch]$ArchiveVerified,
  [switch]$RecoverPluginProfile,
  [string]$Locale = $env:AURIGA_INSTALL_LOCALE,
  [string]$CancelFile
)
$ErrorActionPreference = 'Stop'
if ($RecoverPluginProfile) {
  if ($Locale -match '^en($|-)') { throw 'Setup stopped. Upgrades no longer disable business plugins. Remove the recovery option and try again. [desktop.plugin_recovery_removed]' }
  throw '安装已停止。此版本不支持通过升级停用业务插件。请移除恢复参数后重试。[desktop.plugin_recovery_removed]'
}
if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage') {
  try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
}
$BrandName = 'Auriga DSH'
$payload = Join-Path $PSScriptRoot 'payload'
. (Join-Path $payload 'auriga\launcher\shell-integration.ps1')
if (-not $DesktopDir) { $DesktopDir = Get-DesktopUserDesktopDir }
$payloadHelper = Join-Path $payload 'auriga\runtime\auriga-win-helper.exe'
if (-not $env:AURIGA_WIN_HELPER -and (Test-Path -LiteralPath $payloadHelper -PathType Leaf)) {
  $env:AURIGA_WIN_HELPER = $payloadHelper
}
function Resolve-ExistingDesktopInstall([string]$Key) {
  $uninstall = Join-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' $Key
  if (Test-Path -LiteralPath $uninstall) {
    $location = [string](Get-ItemProperty -LiteralPath $uninstall).InstallLocation
    if ($location -and (Test-Path -LiteralPath (Join-Path $location '.auriga-desktop-install'))) {
      return (Resolve-DesktopFullPath $location)
    }
  }
  if ($env:ProgramFiles) {
    $legacy = Join-Path $env:ProgramFiles 'Auriga DSH'
    if (Test-Path -LiteralPath (Join-Path $legacy '.auriga-desktop-install')) {
      return (Resolve-DesktopFullPath $legacy)
    }
  }
  return $null
}
# Without an explicit install root, keep a registered or previous Program Files
# installation instead of falling through to the new per-user default.
if (-not ($PSBoundParameters.Keys -contains 'InstallDir') -and -not $env:AURIGA_INSTALL_DIR) {
  $existingInstall = Resolve-ExistingDesktopInstall $RegistryKey
  if ($existingInstall) { $InstallDir = $existingInstall }
}
# A caller may hand us a path that still carries its own quotes (AURIGA_* variables written
# as "D:\X\", or a Windows command line where a trailing backslash escaped the closing quote
# and left it glued to the value). Strip quotes/whitespace and the trailing separator before
# the path APIs see it, otherwise GetFullPath throws ArgumentException ("路径中具有非法字符").
$InstallDir = Resolve-DesktopFullPath $InstallDir
if ($DataHome) { $DataHome = Resolve-DesktopFullPath $DataHome }
if ($StartMenuDir) { $StartMenuDir = Resolve-DesktopFullPath $StartMenuDir }
if ($DesktopDir) { $DesktopDir = Resolve-DesktopFullPath $DesktopDir }
$installArgs = @{}
foreach ($k in $PSBoundParameters.Keys) { $installArgs[$k] = $PSBoundParameters[$k] }
$postInstall = @{}
Invoke-DesktopShellChange {
$node = Join-Path $payload 'upstream\node\node.exe'
$cli = Join-Path $payload 'auriga\runtime\cli.mjs'
# An upgrade keeps the data directory of the existing installation.
$stateFile = Join-Path $InstallDir 'install.json'
$upgrading = Test-Path -LiteralPath $stateFile
$oldShell = $null
if ($upgrading) {
  $previousShell = Join-Path $InstallDir 'shell.json'
  if (Test-Path -LiteralPath $previousShell) {
    try {
      $oldShell = Get-Content -Raw -Encoding UTF8 -LiteralPath $previousShell | ConvertFrom-Json
    } catch {
      Write-Warning 'Could not read previous shell integration. Checking existing shortcuts by target.'
    }
  }
}
if ($upgrading -and -not ($installArgs.Keys -contains 'DataHome') -and -not $env:AURIGA_DATA_HOME) {
  $DataHome = (Get-Content -Raw -Encoding UTF8 -LiteralPath $stateFile | ConvertFrom-Json).dataHome
}
if ($oldShell -and -not ($installArgs.Keys -contains 'NoDesktopShortcut')) {
    $oldDesktop = @($oldShell.shortcuts | Where-Object {
      (Test-DesktopPath (Split-Path -Parent $_) $DesktopDir) -and
      (Test-Path -LiteralPath $_ -PathType Leaf) -and
      (Test-DesktopLauncherTarget (Get-DesktopShortcutTarget $_) $InstallDir)
    })
    $NoDesktopShortcut = $oldDesktop.Count -eq 0
}
$argList = @($cli, 'install', '--payload', $payload, '--root', $InstallDir, '--data-home', $DataHome)
if ($Progress) { $argList += '--progress' }
if ($MovePayload) { $argList += '--move-payload' }
if ($ArchiveVerified) { $argList += '--archive-verified' }
if ($CancelFile) { $argList += @('--cancel-file', $CancelFile) }
if ($PlatformOrigin) { $argList += @('--platform-origin', $PlatformOrigin) }
if ($PlatformAccessMode) { $argList += @('--platform-access-mode', $PlatformAccessMode) }
if ($ConfirmPlatformOrigin) { $argList += @('--confirm-platform-origin', $ConfirmPlatformOrigin) }
if ($Locale) { $argList += @('--locale', $Locale) }
& $node @argList
if ($LASTEXITCODE -eq 2 -and $CancelFile) { exit 2 }
if ($LASTEXITCODE -ne 0) { throw "install failed ($LASTEXITCODE)" }

# When installed elevated (e.g. into Program Files or a restricted drive), grant the
# installing user Modify rights on the install root and the kept data home (DACL only,
# without rewriting Owner) so the standard-privilege tray can persist settings, logs,
# in-app updates, and reuse profile files after a keep-data uninstall/reinstall.
# Inherited rules do not override the protected read-only ACL on versions\<id>\runtime\python.
# Node install already repairs data-home writability before smoke; this post-step covers the tray.
try {
  $installedStateForAcl = Get-Content -Raw -Encoding UTF8 -LiteralPath $stateFile | ConvertFrom-Json
  $aclHelper = Join-Path $InstallDir "versions\$($installedStateForAcl.current)\auriga\runtime\auriga-win-helper.exe"
  if (Test-Path -LiteralPath $aclHelper -PathType Leaf) {
    $env:AURIGA_WIN_HELPER = $aclHelper
    foreach ($path in @($InstallDir, $DataHome)) {
      if (-not (Test-Path -LiteralPath $path -PathType Container)) { continue }
      & $aclHelper 'grant-modify' $path 2>$null
      if ($LASTEXITCODE -ne 0) {
        Write-Warning "auriga-win-helper grant-modify returned $LASTEXITCODE for ${path}"
      }
    }
  } elseif (-not (Test-DesktopConstrainedLanguage)) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $isAdmin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($isAdmin) {
      $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
      $propagate = [Security.AccessControl.PropagationFlags]::None
      $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity.User, 'Modify', $inherit, $propagate, 'Allow')
      foreach ($path in @($InstallDir, $DataHome)) {
        if (-not (Test-Path -LiteralPath $path -PathType Container)) { continue }
        $dirItem = Get-Item -LiteralPath $path
        $acl = $dirItem.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
        $acl.AddAccessRule($rule)
        [IO.Directory]::SetAccessControl($path, $acl)
      }
    }
  }
} catch {
  Write-Warning "Failed to grant user maintenance permissions on ${InstallDir} / ${DataHome}: $_"
}

# Shell integration (best effort: the installation itself already succeeded).
try {
  $installedState = Get-Content -Raw -Encoding UTF8 -LiteralPath $stateFile | ConvertFrom-Json
  $installedVersionDir = Join-Path $InstallDir "versions\$($installedState.current)"
  $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $installedVersionDir 'manifest.json') | ConvertFrom-Json
  $bundledHelper = Join-Path $installedVersionDir 'auriga\runtime\auriga-win-helper.exe'
  if (Test-Path -LiteralPath $bundledHelper -PathType Leaf) { $env:AURIGA_WIN_HELPER = $bundledHelper }
  if ($upgrading) { $postInstall.helper = $bundledHelper }
  $ico = Get-DesktopShortcutIcon $InstallDir
  $launcher = Get-DesktopLauncherTarget $InstallDir
  $launcherTargets = @(
    (Join-Path $InstallDir 'bin\AurigaDesktop.exe'),
    (Join-Path $InstallDir 'bin\auriga-desktop.cmd')
  )
  $suffix = Get-DesktopRootSuffix $InstallDir
  $links = @()
  $removeTarget = Join-Path $InstallDir 'bin\uninstall.cmd'
  if ($oldShell) {
    foreach ($existingLink in @($oldShell.shortcuts)) {
      if (-not $existingLink -or -not ($existingLink -like '*.lnk') -or
          -not (Test-Path -LiteralPath $existingLink -PathType Leaf)) { continue }
      $target = Get-DesktopShortcutTarget $existingLink
      if (Test-DesktopLauncherTarget $target $InstallDir) {
        if ($links -notcontains $existingLink) { $links += $existingLink }
      } elseif (Test-DesktopPath $target $removeTarget) {
        # Remove legacy standalone Start menu uninstall shortcut; Windows exposes Uninstall
        # directly on the .exe Start menu entry via the Uninstall registry registration.
        Remove-Item -LiteralPath $existingLink -Force -ErrorAction SilentlyContinue
        if ((Test-Path -LiteralPath $existingLink -PathType Leaf) -and ($links -notcontains $existingLink)) {
          $links += $existingLink
        }
      }
    }
  }
  if (-not $NoShortcuts) {
    try {
      if (-not (Resolve-DesktopWinHelper)) { Initialize-DesktopShortcuts }
      $shortcutDirs = @($StartMenuDir)
      if (-not $NoDesktopShortcut -and $DesktopDir) { $shortcutDirs += $DesktopDir }
      foreach ($dir in $shortcutDirs) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $path = Find-DesktopShortcutPath $dir $BrandName $launcherTargets $suffix
        Save-DesktopShortcut $path $launcher $InstallDir $BrandName $ico
        $oldPath = Join-Path $dir 'Auriga Desktop.lnk'
        if (Test-Path -LiteralPath $oldPath) {
          if (Test-DesktopLauncherTarget (Get-DesktopShortcutTarget $oldPath) $InstallDir) { Remove-Item -LiteralPath $oldPath -Force }
        }
        if ($links -notcontains $path) { $links += $path }
      }
      # Clean up any legacy standalone Start menu uninstall shortcuts left by older versions.
      $removeLabel = Get-DesktopUninstallLabel $BrandName
      foreach ($legacyRemoveName in @("$removeLabel.lnk", "$removeLabel ($suffix).lnk")) {
        $legacyRemoveLink = Join-Path $StartMenuDir $legacyRemoveName
        if ((Test-Path -LiteralPath $legacyRemoveLink -PathType Leaf) -and
            (Test-DesktopPath (Get-DesktopShortcutTarget $legacyRemoveLink) $removeTarget)) {
          Remove-Item -LiteralPath $legacyRemoveLink -Force -ErrorAction SilentlyContinue
        }
      }
    } catch {
      Write-Warning "Shortcut creation failed (non-fatal; continuing registration): $_"
    }
  }
  try {
    if ($oldShell -and $oldShell.registryKey -match '^[A-Za-z0-9._-]{1,64}$') { $RegistryKey = $oldShell.registryKey }
    if ($RegistryKey -notmatch '^[A-Za-z0-9._-]{1,64}$') { throw 'Invalid Desktop registry key.' }
    $registered = Get-DesktopRegistrationLocation $RegistryKey
    if ($registered -and -not (Test-DesktopPath $registered.InstallLocation $InstallDir)) {
      $RegistryKey = "AurigaDesktop-$suffix"
      $registered = Get-DesktopRegistrationLocation $RegistryKey
      if ($registered -and -not (Test-DesktopPath $registered.InstallLocation $InstallDir)) {
        throw 'Desktop registry key already belongs to another install.'
      }
    }
    $uninstall = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $InstallDir 'bin\uninstall.ps1')`""
    $values = @{
      DisplayName = $BrandName
      DisplayVersion = $manifest.bundleVersion
      Publisher = 'Auriga'
      DisplayIcon = (Get-DesktopShortcutIcon $InstallDir -ForApps)
      InstallDate = (Get-Date -Format 'yyyyMMdd')
      InstallLocation = $InstallDir
      UninstallString = $uninstall
      QuietUninstallString = "$uninstall -Quiet"
    }
    # Apps & features size, in KiB, of the installed version (computed from manifest to avoid walking tens of thousands of files).
    [long]$bytes = 0
    if ($manifest.files) {
      foreach ($entry in $manifest.files) { $bytes += [long]$entry.size }
    }
    if ($manifest.size -and $manifest.size.afterTrim) {
      $bytes += [long]$manifest.size.afterTrim
    }
    if ($bytes -le 0) {
      if (Test-DesktopConstrainedLanguage) {
        $sum = (Get-ChildItem -LiteralPath $installedVersionDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
        if ($sum) { $bytes = [long]$sum }
      } else {
        foreach ($file in [IO.Directory]::EnumerateFiles($installedVersionDir, '*', 'AllDirectories')) { $bytes += ([IO.FileInfo]$file).Length }
      }
    }
    $values.EstimatedSize = [int]($bytes / 1024)
    $values.NoModify = 1
    $values.NoRepair = 1
    Set-DesktopRegistration $RegistryKey $values
    if ($Autostart) {
      $startupCmd = Get-DesktopStartupCommand $InstallDir
      if (Test-DesktopConstrainedLanguage) {
        $runPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
        if (-not (Test-Path -LiteralPath $runPath)) { New-Item -Path $runPath -Force | Out-Null }
        Set-ItemProperty -LiteralPath $runPath -Name $RegistryKey -Value $startupCmd
      } else {
        $runKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
        try { $runKey.SetValue($RegistryKey, $startupCmd, [Microsoft.Win32.RegistryValueKind]::String) }
        finally { $runKey.Dispose() }
      }
    } elseif ($NoAutostart) {
      if (Test-DesktopConstrainedLanguage) {
        $runPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
        if (Test-Path -LiteralPath $runPath) {
          $existingAuto = (Get-ItemProperty -LiteralPath $runPath -Name $RegistryKey -ErrorAction SilentlyContinue).$RegistryKey
          if ($existingAuto -and (Test-DesktopStartupCommand ([string]$existingAuto) $InstallDir)) {
            Remove-ItemProperty -LiteralPath $runPath -Name $RegistryKey -ErrorAction SilentlyContinue
          }
        }
      } else {
        $runKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run', $true)
        if ($runKey) {
          try {
            $existingAuto = $runKey.GetValue($RegistryKey, $null)
            if ($existingAuto -and (Test-DesktopStartupCommand ([string]$existingAuto) $InstallDir)) {
              $runKey.DeleteValue($RegistryKey, $false)
            }
          } finally { $runKey.Dispose() }
        }
      }
    }
  } finally {
    $shellJsonPath = Join-Path $InstallDir 'shell.json'
    $shellJsonContent = @{ shortcuts = $links; registryKey = $RegistryKey } | ConvertTo-Json
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
      try {
        Set-Content -LiteralPath $shellJsonPath -Value $shellJsonContent -Encoding UTF8
        break
      } catch {
        if ($attempt -ge 5) { throw }
        Start-Sleep -Milliseconds (150 * ($attempt + 1))
      }
    }
  }
} catch {
  Write-Warning "Shell integration failed (non-fatal; core install succeeded): $_"
}
Write-Host "Installed $BrandName to $InstallDir. Start with: $InstallDir\bin\auriga-desktop.cmd"
}

# During a scripted upgrade the parent holds the shell mutex across the Node
# transaction. Retry outside the lock for any links not recreated above.
if ($postInstall.helper -and (Test-Path -LiteralPath $postInstall.helper -PathType Leaf)) {
  $installExitCode = $LASTEXITCODE
  try {
    & $postInstall.helper shortcut-refresh $InstallDir $StartMenuDir $DesktopDir
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Shortcut refresh deferred until tray startup.' }
  } catch {
    Write-Warning 'Shortcut refresh deferred until tray startup.'
  } finally {
    $global:LASTEXITCODE = $installExitCode
  }
}
