# Deploys the latest code from GitHub and restarts the API (about 5 seconds offline). It asks for administrator rights by itself.
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # not an administrator window: open one (Windows asks to allow it) and run this there
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}
$Root = 'C:\BestGas\api'
git -c safe.directory=C:/BestGas/api -C $Root pull --ff-only   # the folder belongs to the user, not the administrator
Push-Location $Root
node tools\build-edge-bundle.js
Push-Location server; npm ci --omit=dev; Pop-Location
Pop-Location
& "$Root\server\deploy\windows\start.ps1"
