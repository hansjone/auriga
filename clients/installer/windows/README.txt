Auriga DSH installer (test build, unsigned)

Single-file: run AurigaDSH-Setup-<version>.exe. Zip: unpack, run install.cmd.
Options (zip): install.cmd [-InstallDir <dir>] [-DataHome <dir>] [-PlatformOrigin <https://...>] [-NoDesktopShortcut] [-NoShortcuts] [-Autostart|-NoAutostart]
  Default install dir: %LOCALAPPDATA%\Programs\AurigaDesktop (new installs)
  Default data home  : %LOCALAPPDATA%\AurigaDesktop\home (separate from any existing ~/.dsh)
Silent and wizard upgrades without -InstallDir first reuse a registered install or the previous %ProgramFiles%\Auriga DSH default, then fall back to the per-user directory.
Single-file setup runs as the current user by default. Select a writable local folder or keep the original installation folder when upgrading. System-protected installations need explicit maintenance by your administrator. Embedded Python runtime remains write-protected.
Installs Start menu and optional desktop shortcuts, optional autostart, and an Apps & features entry.
Run a newer package to upgrade; <InstallDir>\bin\rollback.cmd goes back one version.
Remove: Apps & features, or powershell -File <InstallDir>\bin\uninstall.ps1 [-PurgeData]
Based on the open-source DSH (MIT); see licenses\NOTICE.txt inside the package.
