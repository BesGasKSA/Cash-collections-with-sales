# Copies the live Google Sheet into Supabase (tools/import-live.mjs), using the settings in server\.env.
# First a check run that reads everything once and writes nothing (the copy is kept on this PC); then, only
# after you type IMPORT, exactly that copy is written: one transaction, every table checked, all or nothing.
# The live system is only read, never changed.
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\import.ps1
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}
$Root = 'C:\BestGas\api'
$logDir = "$Root\server\logs"
Set-Location $Root

Write-Host 'Step 1 of 2: reading the live Sheet through the bridge (nothing is written)...' -ForegroundColor Cyan
$ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 would stop on anything node writes to stderr
$copy = 'C:\BestGas\snapshot\import-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json'
New-Item -ItemType Directory -Force 'C:\BestGas\snapshot' | Out-Null
& node --no-warnings --env-file=server\.env tools\import-live.mjs --dry-run "--save=$copy" 2>&1 | Tee-Object -FilePath "$logDir\import-check.log" | ForEach-Object { "$_" } | Where-Object { $_ -notmatch 'MODULE_TYPELESS|Reparsing as ES|eliminate this warning|trace-warnings' }
if ($LASTEXITCODE -ne 0) { Write-Host 'The check run failed: nothing was written. Send Claude the red lines above.' -ForegroundColor Red; exit 1 }

Write-Host ''
# keys pressed while step 1 was reading must not answer this question
try { $Host.UI.RawUI.FlushInputBuffer() } catch { }
do { $answer = (Read-Host 'Step 2 of 2: type IMPORT and press Enter to copy all of this into Supabase (type NO to stop)').Trim() } while ($answer -eq '')
if ($answer -ne 'IMPORT') { Remove-Item $copy -ErrorAction SilentlyContinue; Write-Host 'Stopped: nothing was written.'; exit 0 }
& node --no-warnings --env-file=server\.env tools\import-live.mjs "--from=$copy" 2>&1 | Tee-Object -FilePath "$logDir\import.log" | ForEach-Object { "$_" } | Where-Object { $_ -notmatch 'MODULE_TYPELESS|Reparsing as ES|eliminate this warning|trace-warnings' }
if ($LASTEXITCODE -ne 0) { Write-Host 'The import stopped and changed nothing. Send Claude the red lines above.' -ForegroundColor Red; exit 1 }
Remove-Item $copy -ErrorAction SilentlyContinue   # the copy holds real data: not kept once imported
Write-Host 'Imported and checked. Restarting the server so it loads the data...' -ForegroundColor Green
& "$PSScriptRoot\start.ps1"
