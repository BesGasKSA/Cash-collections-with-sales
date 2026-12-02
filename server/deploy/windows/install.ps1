# Best Gas cash collection API on an office Windows PC (the free host, 2026-12-02).
#
# Run ONCE in PowerShell opened with "Run as administrator":
#   powershell -ExecutionPolicy Bypass -File install.ps1
#
# What it does:
#   1. copies the app to C:\BestGas\api (branch supabase-backend from GitHub) and installs it;
#   2. creates C:\BestGas\api\server\.env from the template, readable only by administrators and SYSTEM;
#   3. registers a Windows scheduled task "BestGas API" that starts at boot (no one needs to sign in),
#      runs as SYSTEM and restarts by itself every minute if it stops;
#   4. stops the PC from sleeping or hibernating while on mains power.
# It does not start the API: fill in .env first, then run start.ps1.
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Open PowerShell with "Run as administrator" and run this again.' }

$Root = 'C:\BestGas\api'
$Repo = 'https://github.com/BesGasKSA/Cash-collections-with-sales.git'

# --- tools ---
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js is missing: install the LTS version from https://nodejs.org, then run this again.' }
$major = [int]((& node --version).TrimStart('v').Split('.')[0])
if ($major -lt 22) { throw "Node.js $major is too old: install the LTS version (22 or later) from https://nodejs.org." }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'Git is missing: install it from https://git-scm.com/download/win, then run this again.' }

# --- the app ---
New-Item -ItemType Directory -Force 'C:\BestGas' | Out-Null
if (-not (Test-Path "$Root\.git")) { git clone --branch supabase-backend $Repo $Root }
else { git -c safe.directory=C:/BestGas/api -C $Root pull --ff-only }
Push-Location $Root
node tools\build-edge-bundle.js
Push-Location server; npm ci --omit=dev; Pop-Location
Pop-Location
New-Item -ItemType Directory -Force "$Root\server\logs" | Out-Null

# --- the secrets file: administrators and SYSTEM only ---
$envFile = "$Root\server\.env"
if (-not (Test-Path $envFile)) { Copy-Item "$Root\server\.env.example" $envFile }
icacls $envFile /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:R' | Out-Null

# --- the runner: node with the .env, its output appended to a log that is rotated at 20 MB ---
$run = @"
@echo off
cd /d $Root\server
set TZ=UTC
for %%F in (logs\api.log) do if %%~zF GTR 20000000 move /y logs\api.log logs\api.old.log >nul
"$node" --env-file=.env server.mjs >> logs\api.log 2>&1
"@
Set-Content -Path "$Root\server\run.cmd" -Value $run -Encoding ASCII

# --- the scheduled task: at boot, as SYSTEM, restarted every minute if it stops ---
$action   = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/c `"$Root\server\run.cmd`""
$trigger  = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 9999 -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$who      = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'BestGas API' -Action $action -Trigger $trigger -Settings $settings -Principal $who -Force | Out-Null

# a second trigger checks every 5 minutes, so a crash that the restart rule misses is picked up too
$t = Get-ScheduledTask -TaskName 'BestGas API'
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$t.Triggers += $repeat
Set-ScheduledTask -InputObject $t | Out-Null

# --- never sleep on mains power ---
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

Write-Host ''
Write-Host 'Installed. Next:' -ForegroundColor Green
Write-Host "  1. notepad $envFile   (fill in the values, save)"
Write-Host "  2. powershell -ExecutionPolicy Bypass -File $Root\server\deploy\windows\start.ps1"
