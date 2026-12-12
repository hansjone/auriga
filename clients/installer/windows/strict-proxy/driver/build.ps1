[CmdletBinding()]
param(
  [string]$SdkRoot = (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10'),
  [string]$WdkRoot,
  [string]$KitVersion = '10.0.26100.0',
  [string]$MsvcRoot,
  [string]$Output = (Join-Path $PSScriptRoot '..\..\..\target\strict-windows')
)
$ErrorActionPreference = 'Stop'
if (!$WdkRoot) { $WdkRoot = $SdkRoot }
if (!$MsvcRoot) {
  $vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
  $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$vs) { throw 'MSVC x64 compiler not found' }
  $MsvcRoot = Get-ChildItem -Path (Join-Path $vs 'VC\Tools\MSVC') -Directory |
    Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
}
$cc = Join-Path $MsvcRoot 'bin\Hostx64\x64\cl.exe'
$linker = Join-Path $MsvcRoot 'bin\Hostx64\x64\link.exe'
$km = Join-Path $WdkRoot "Include\$KitVersion\km"
$kmLib = Join-Path $WdkRoot "Lib\$KitVersion\km\x64"
$inc = Join-Path $SdkRoot "Include\$KitVersion"
$lib = Join-Path $SdkRoot "Lib\$KitVersion"
$Output = (New-Item -ItemType Directory -Path $Output -Force).FullName
function Assert-BuildSuccess {
  if ($LASTEXITCODE -ne 0) { throw "Windows guard build failed ($LASTEXITCODE)" }
}
# The policy test deliberately links only ordinary user-mode libraries.
& $cc /nologo /W4 /WX /utf-8 /MT "/I$MsvcRoot\include" "/I$inc\ucrt" "/Fo$Output\policy-test.obj" `
  "/Fe$Output\policy-test.exe" "$PSScriptRoot\policy-test.c" /link `
  "/LIBPATH:$MsvcRoot\lib\x64" "/LIBPATH:$lib\ucrt\x64" "/LIBPATH:$lib\um\x64"
Assert-BuildSuccess
& "$Output\policy-test.exe"
Assert-BuildSuccess
# Only produce the unsigned x64 build. Signing and privileged deployment are
# separate release operations. Never load an experimental driver here.
& $cc /nologo /c /kernel /W4 /WX /utf-8 /O2 /GS /guard:cf /Zp8 /Zl /Gz /Oi `
  /DNDIS60=1 /D_AMD64_ /DAMD64 /D_WIN64 /D_WIN32_WINNT=0x0A00 /DNTDDI_VERSION=0x0A000008 `
  "/I$km" "/I$km\crt" "/I$inc\shared" "/I$MsvcRoot\include" `
  "/Fo$Output\guard.obj" "$PSScriptRoot\guard.c"
Assert-BuildSuccess
& $linker /nologo /WX /kernel /machine:x64 /driver /subsystem:native /entry:GsDriverEntry `
  /nodefaultlib /nxcompat /dynamicbase /guard:cf /integritycheck /opt:ref /opt:icf `
  "/out:$Output\AurigaStrictProxyV2.sys" "/LIBPATH:$kmLib" "$Output\guard.obj" `
  ntoskrnl.lib hal.lib fwpkclnt.lib wdmsec.lib bufferoverflowfastfailk.lib
Assert-BuildSuccess
Get-FileHash -LiteralPath "$Output\AurigaStrictProxyV2.sys" -Algorithm SHA256
