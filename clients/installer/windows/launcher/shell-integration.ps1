# Shared shell integration rules. Functions are side-effect-free until called.

function Test-DesktopConstrainedLanguage {
  return ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage')
}

function Get-DesktopSystemDirectory {
  if (-not (Test-DesktopConstrainedLanguage)) {
    try { return [Environment]::SystemDirectory } catch { }
  }
  if ($env:SystemRoot) { return (Join-Path $env:SystemRoot 'System32') }
  return 'C:\Windows\System32'
}

function Get-DesktopUserDesktopDir {
  if (-not (Test-DesktopConstrainedLanguage)) {
    try {
      $d = [Environment]::GetFolderPath('Desktop')
      if ($d) { return $d }
    } catch { }
  }
  try {
    $shellFolders = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders'
    if (Test-Path -LiteralPath $shellFolders) {
      $val = (Get-ItemProperty -LiteralPath $shellFolders -Name Desktop -ErrorAction SilentlyContinue).Desktop
      if ($val) { return [string]$val }
    }
  } catch { }
  if ($env:USERPROFILE) { return (Join-Path $env:USERPROFILE 'Desktop') }
  return ''
}

function Resolve-DesktopFullPath([string]$Path) {
  $clean = Format-DesktopPath $Path
  if (-not $clean) { return $clean }
  if (-not (Test-DesktopConstrainedLanguage)) {
    $full = [IO.Path]::GetFullPath($clean)
    if ($full -ne [IO.Path]::GetPathRoot($full)) { return $full.TrimEnd('\') }
    return $full
  }
  $normalized = $clean.Replace('/', '\')
  if ($normalized -match '^[A-Za-z]:\\?$' -or $normalized -match '^\\\\[^\\]+\\[^\\]+\\?$') {
    if ($normalized -match '^[A-Za-z]:$') { return ($normalized + '\') }
    return $normalized
  }
  if ($normalized -notmatch '^[A-Za-z]:\\' -and -not $normalized.StartsWith('\\')) {
    $normalized = Join-Path (Get-Location).ProviderPath $normalized
  }
  return $normalized.TrimEnd('\')
}

# Normalizes a path that arrived from outside the process: environment variables, command
# lines and dialogs can carry wrapping quotes and a trailing separator. Both make the .NET
# path APIs throw ArgumentException, so strip them before use. Keeps a drive/UNC root intact.
function Format-DesktopPath([string]$Path) {
  if (-not $Path) { return $Path }
  $value = $Path.Trim()
  while ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[-1] -eq '"') -or ($value[0] -eq "'" -and $value[-1] -eq "'"))) {
    $value = $value.Substring(1, $value.Length - 2).Trim()
  }
  $value = $value.Trim('"').Trim("'").Trim()
  if (-not $value) { return $value }
  # Only strip separators that are not the root itself (C:\ and \\server\share stay whole).
  if ($value -match '^[A-Za-z]:[\\/]?$' -or $value -match '^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$') {
    return $value
  }
  return $value.TrimEnd('\', '/')
}

function Test-DesktopPath([string]$First, [string]$Second) {
  if (-not $First -or -not $Second) { return $false }
  try {
    if (-not (Test-DesktopConstrainedLanguage)) {
      if (-not [IO.Path]::IsPathRooted($First) -or -not [IO.Path]::IsPathRooted($Second)) { return $false }
      return [IO.Path]::GetFullPath($First).TrimEnd('\') -eq [IO.Path]::GetFullPath($Second).TrimEnd('\')
    }
    $a = Format-DesktopPath $First
    $b = Format-DesktopPath $Second
    if (($a -notmatch '^[A-Za-z]:\\' -and -not $a.StartsWith('\\')) -or
        ($b -notmatch '^[A-Za-z]:\\' -and -not $b.StartsWith('\\'))) { return $false }
    return ($a.Replace('/', '\').TrimEnd('\') -eq $b.Replace('/', '\').TrimEnd('\'))
  } catch { return $false }
}

function Get-DesktopStartupCommand([string]$Root) {
  $currentFile = Join-Path $Root 'current.txt'
  if (Test-Path -LiteralPath $currentFile -PathType Leaf) {
    $ver = (Get-Content -LiteralPath $currentFile -TotalCount 1 -ErrorAction SilentlyContinue)
    if ($ver) { $ver = $ver.Trim() }
    if ($ver -and $ver -match '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$') {
      $tray = Join-Path $Root ("versions\$ver\auriga\tray\AurigaDesktop.exe")
      if (Test-Path -LiteralPath $tray -PathType Leaf) {
        return ('"{0}" /autostart' -f $tray)
      }
    }
  }
  $ps = Join-Path (Get-DesktopSystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
  $entry = Join-Path $Root 'bin\auriga-autostart.ps1'
  return ('"{0}" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}"' -f $ps, $entry)
}

function Test-DesktopStartupCommand([string]$Command, [string]$Root) {
  if (-not $Command -or -not $Root) { return $false }
  if ($Command -eq (Get-DesktopStartupCommand $Root)) { return $true }
  $canonical = (Resolve-DesktopFullPath $Root).TrimEnd('\')
  $legacyScript = [regex]::Escape((Join-Path $canonical 'bin\auriga-autostart.ps1'))
  if ($Command.Trim() -match ('^"[^"]*powershell\.exe"\s+.*"' + $legacyScript + '"$')) { return $true }
  if ($Command -notmatch '^"([^"]+)" /autostart$') { return $false }
  $target = $Matches[1]
  $versions = [regex]::Escape((Join-Path $canonical 'versions').TrimEnd('\'))
  return $target -match ('^' + $versions + '\\[A-Za-z0-9._-]+\\auriga\\tray\\AurigaDesktop\.exe$')
}

function Get-DesktopRootSuffix([string]$Root) {
  $canonical = (Resolve-DesktopFullPath $Root).TrimEnd('\').ToLowerInvariant()
  if (-not (Test-DesktopConstrainedLanguage)) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($canonical)),0,8).Replace('-','')
    } finally { $hash.Dispose() }
  }
  # CLM-safe deterministic 16-hex fallback when System.Security.Cryptography.SHA256 is blocked.
  [uint32]$h1 = 2166136261
  [uint32]$h2 = 33554467
  foreach ($ch in $canonical.ToCharArray()) {
    [uint32]$code = [int]$ch
    $h1 = [uint32](((([uint64]($h1 -bxor $code)) * 16777619) % 4294967296))
    $h2 = [uint32](((([uint64]($h2 -bxor ($code + 31))) * 16777619) % 4294967296))
  }
  return ($h1.ToString('X8') + $h2.ToString('X8'))
}

function Resolve-DesktopWinHelper {
  if ($env:AURIGA_WIN_HELPER -and (Test-Path -LiteralPath $env:AURIGA_WIN_HELPER -PathType Leaf)) {
    return $env:AURIGA_WIN_HELPER
  }
  $sibling = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\auriga-win-helper.exe'
  if (Test-Path -LiteralPath $sibling -PathType Leaf) { return $sibling }
  return $null
}

function Import-DesktopShortcutType {
  if (-not ('Auriga.Windows.DesktopShortcut' -as [type])) {
    Add-Type -LiteralPath (Join-Path $PSScriptRoot 'DesktopShortcut.cs')
  }
}

function Initialize-DesktopShortcuts {
  Import-DesktopShortcutType
}

function Get-DesktopShortcutIcon([string]$Root, [switch]$ForApps) {
  $helper = Resolve-DesktopWinHelper
  if ($helper) {
    try {
      # The helper emits only a basename, so non-ASCII install paths also work under CLM.
      $surface = if ($ForApps) { 'apps' } else { 'shell' }
      $name = & $helper 'shortcut-icon' $Root $surface 2>$null
      if ($LASTEXITCODE -eq 0 -and $name -match '^auriga(-icon-[0-9a-f]{64})?\.ico$') {
        $ico = Join-Path $Root "bin\$name"
        if ($name -eq 'auriga.ico' -and (Test-Path -LiteralPath $ico -PathType Leaf)) {
          Write-Warning 'Could not cache the current shortcut icon. Using the existing icon path.'
        }
        return $ico
      }
    } catch { }
  }
  if (-not (Test-DesktopConstrainedLanguage)) {
    try {
      Import-DesktopShortcutType
      $ico = if ($ForApps) {
        [Auriga.Windows.DesktopShortcut]::CacheAppIcon($Root)
      } else {
        [Auriga.Windows.DesktopShortcut]::CacheIcon($Root)
      }
      if ((Split-Path -Leaf $ico) -eq 'auriga.ico' -and (Test-Path -LiteralPath $ico -PathType Leaf)) {
        Write-Warning 'Could not cache the current shortcut icon. Using the existing icon path.'
      }
      return $ico
    } catch { }
  }
  Write-Warning 'Could not cache the current shortcut icon. Using the existing icon path.'
  return (Join-Path $Root 'bin\auriga.ico')
}

function Get-DesktopUninstallLabel([string]$Name) {
  return ([char]0x5378 + [char]0x8f7d + ' ' + $Name)
}

function Get-DesktopLauncherTarget([string]$Root) {
  $exe = Join-Path $Root 'bin\AurigaDesktop.exe'
  if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe }
  return (Join-Path $Root 'bin\auriga-desktop.cmd')
}

function Test-DesktopLauncherTarget([string]$Target, [string]$Root) {
  if (-not $Target -or -not $Root) { return $false }
  return (Test-DesktopPath $Target (Join-Path $Root 'bin\AurigaDesktop.exe')) -or
         (Test-DesktopPath $Target (Join-Path $Root 'bin\auriga-desktop.cmd'))
}

function Get-DesktopShortcutTarget([string]$Path) {
  $helper = Resolve-DesktopWinHelper
  if ($helper) {
    $prevEncoding = $null
    $canSetEncoding = -not (Test-DesktopConstrainedLanguage)
    if ($canSetEncoding) {
      try { $prevEncoding = [Console]::OutputEncoding } catch { $canSetEncoding = $false }
    }
    try {
      if ($canSetEncoding) { [Console]::OutputEncoding = [Text.Encoding]::UTF8 }
      $out = & $helper 'shortcut-get' $Path 2>$null
      if ($LASTEXITCODE -eq 0) {
        return ([string]($out -join "`n")).Trim()
      }
    } catch {
      # Fall through to Add-Type fallback below.
    } finally {
      if ($canSetEncoding -and $prevEncoding) {
        try { [Console]::OutputEncoding = $prevEncoding } catch { }
      }
    }
  }
  if (Test-DesktopConstrainedLanguage) {
    Write-Warning "Skipping shortcut target read under ConstrainedLanguageMode without auriga-win-helper.exe: $Path"
    return ''
  }
  Import-DesktopShortcutType
  return [Auriga.Windows.DesktopShortcut]::GetTarget($Path)
}

function Save-DesktopShortcut([string]$Path, [string]$Target, [string]$Directory, [string]$Description, [string]$Icon) {
  $helper = Resolve-DesktopWinHelper
  if ($helper) {
    try {
      $helperArgs = @('shortcut-save', $Path, $Target, $Directory, $Description)
      if ($Icon) { $helperArgs += $Icon }
      & $helper @helperArgs 2>$null
      if ($LASTEXITCODE -eq 0) { return }
    } catch {
      # Fall through to Add-Type fallback below.
    }
  }
  if (Test-DesktopConstrainedLanguage) {
    throw "Cannot create shortcut under ConstrainedLanguageMode without auriga-win-helper.exe: $Path"
  }
  Import-DesktopShortcutType
  [Auriga.Windows.DesktopShortcut]::Save($Path, $Target, $Directory, $Description, $Icon)
}

function Find-DesktopShortcutPath([string]$Directory, [string]$Label, [string[]]$Targets, [string]$Suffix) {
  $available = $null
  foreach ($name in @("$Label.lnk", "$Label ($Suffix).lnk")) {
    $path = Join-Path $Directory $name
    if (-not (Test-Path -LiteralPath $path)) {
      if (-not $available) { $available = $path }
      continue
    }
    if (Test-Path -LiteralPath $path -PathType Leaf) {
      $existingTarget = Get-DesktopShortcutTarget $path
      foreach ($t in $Targets) {
        if ($t -and (Test-DesktopPath $existingTarget $t)) { return $path }
      }
    }
  }
  if ($available) { return $available }
  throw "Desktop shortcut name already in use: $Label"
}

function Remove-DesktopOwnedShortcuts([string]$Root, [string[]]$Shortcuts) {
  $launcherExe = Join-Path $Root 'bin\AurigaDesktop.exe'
  $launcher = Join-Path $Root 'bin\auriga-desktop.cmd'
  $uninstaller = Join-Path $Root 'bin\uninstall.cmd'
  foreach ($link in $Shortcuts) {
    if (-not $link -or -not $link.EndsWith('.lnk', [StringComparison]::OrdinalIgnoreCase) -or
        -not (Test-Path -LiteralPath $link -PathType Leaf)) { continue }
    $target = Get-DesktopShortcutTarget $link
    if ((Test-DesktopPath $target $launcherExe) -or (Test-DesktopPath $target $launcher) -or (Test-DesktopPath $target $uninstaller)) {
      Remove-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
    }
  }
}

# Use the native user hive API (or HKCU: provider under CLM). A clean Windows user may have no Uninstall key.
# Opening or creating the exact leaf does not replace existing values.
function Get-DesktopRegistrationLocation([string]$Name) {
  if (Test-DesktopConstrainedLanguage) {
    $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name"
    if (Test-Path -LiteralPath $regPath) {
      $props = Get-ItemProperty -LiteralPath $regPath -ErrorAction SilentlyContinue
      return @{ InstallLocation = $props.InstallLocation }
    }
    return $null
  }
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name")
  if ($key) {
    try { return @{ InstallLocation = $key.GetValue('InstallLocation') } }
    finally { $key.Dispose() }
  }
}

function Set-DesktopRegistration([string]$Name, [hashtable]$Values) {
  if (Test-DesktopConstrainedLanguage) {
    $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name"
    if (-not (Test-Path -LiteralPath $regPath)) {
      New-Item -Path $regPath -Force | Out-Null
    }
    foreach ($property in $Values.Keys) {
      Set-ItemProperty -LiteralPath $regPath -Name $property -Value $Values[$property]
    }
    return
  }
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name")
  try {
    foreach ($property in $Values.Keys) { $key.SetValue($property, $Values[$property]) }
  } finally { $key.Dispose() }
}

function Invoke-DesktopShellChange([ScriptBlock]$Action) {
  if (Test-DesktopConstrainedLanguage) {
    # Mutex / WindowsIdentity constructors are blocked under PowerShell CLM;
    # run the action directly so core installation is never blocked by CLM.
    & $Action
    return
  }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $mutex = [Threading.Mutex]::new($false, "Global\AurigaDesktop-ShellIntegration-$sid")
  $held = $false
  try {
    try { $held = $mutex.WaitOne(15000) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { throw 'Desktop shell integration is busy.' }
    & $Action
  } finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
  }
}
