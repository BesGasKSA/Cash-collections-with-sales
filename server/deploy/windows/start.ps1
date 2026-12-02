# Starts (or restarts) the API, then checks that it answers AND reaches the database. It asks for administrator rights by itself.
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # not an administrator window: open one (Windows asks to allow it) and run this there
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}
$log = 'C:\BestGas\api\server\logs\api.log'
Stop-ScheduledTask -TaskName 'BestGas API' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$mark = if (Test-Path $log) { (Get-Item $log).Length } else { 0 }
Start-ScheduledTask -TaskName 'BestGas API'
function Show-NewLog {
  if (-not (Test-Path $log)) { return }
  $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite'); $fs.Seek([Math]::Min($mark, $fs.Length), 'Begin') | Out-Null
  $txt = (New-Object IO.StreamReader($fs)).ReadToEnd(); $fs.Close()
  $txt -split "`n" | Where-Object { $_ -and $_ -notmatch 'MODULE_TYPELESS|Reparsing as ES|eliminate this warning|trace-warnings' } | Select-Object -Last 15 | ForEach-Object { Write-Host "  $_" }
}
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  try { $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/health' -TimeoutSec 3 } catch { continue }
  if ($h.ok) {
    # the warm-up ping reads the database: a wrong password or address shows here
    try {
      $p = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/' -TimeoutSec 60
      if ($p.ok) { Write-Host 'API running and connected to the database.' -ForegroundColor Green; exit 0 }
    } catch { }
    Write-Host 'The API started but could not use the database (wrong password or address?). Its log:' -ForegroundColor Red
    Show-NewLog; exit 1
  }
}
Write-Host 'The API did not start. Its log:' -ForegroundColor Red
Show-NewLog
exit 1
