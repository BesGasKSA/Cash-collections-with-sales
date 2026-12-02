# Starts (or restarts) the API and checks that it answers. Run as administrator.
$ErrorActionPreference = 'Stop'
Stop-ScheduledTask -TaskName 'BestGas API' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-ScheduledTask -TaskName 'BestGas API'
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  try { $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/health' -TimeoutSec 3; if ($h.ok) { Write-Host "API running (code $($h.gs))" -ForegroundColor Green; exit 0 } } catch { }
}
Write-Host 'The API did not answer. The last lines of its log:' -ForegroundColor Red
Get-Content 'C:\BestGas\api\server\logs\api.log' -Tail 30
exit 1
