# Saves a read-only snapshot of the live Sheet (through the bridge) for Claude's comparison check.
# Nothing is written anywhere else. The file stays on this PC, in C:\BestGas\snapshot, and is
# readable by the signed-in Windows user. Delete the folder when the check is finished.
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\snapshot.ps1
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-ForUser', "`"$who`""
  return
}
$forUser = if ($args.Count -ge 2 -and $args[0] -eq '-ForUser') { $args[1] } else { $env:USERNAME }
$dir = 'C:\BestGas\snapshot'
New-Item -ItemType Directory -Force $dir | Out-Null
icacls $dir /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' "${forUser}:(OI)(CI)RX" | Out-Null
$out = Join-Path $dir ('live-' + (Get-Date -Format 'yyyy-MM-dd-HHmm') + '.json')
Set-Location 'C:\BestGas\api'
$ErrorActionPreference = 'Continue'
& node --no-warnings --env-file=server\.env tools\import-live.mjs --dry-run "--save=$out" 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE -ne 0) { Write-Host 'The snapshot failed: send Claude the lines above.' -ForegroundColor Red; exit 1 }
Write-Host "Snapshot ready: $out" -ForegroundColor Green
