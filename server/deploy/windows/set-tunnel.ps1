# Gives the API on this office PC a public HTTPS address through a Cloudflare Tunnel (free, no card, 2026-12-02).
#
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-tunnel.ps1
#
# Before running it, in the Cloudflare dashboard (Zero Trust > Networks > Tunnels): create a tunnel, choose
# Windows, and COPY the install command it shows (it contains the tunnel token). Add a public hostname such as
# cash-api.<your domain> pointing to  HTTP  localhost:8080.
# This script then: installs cloudflared (Cloudflare's own program) if missing; takes the token from the
# clipboard (never shown or saved in a file by this script); installs the tunnel as a Windows service that
# starts with the PC; checks the address over HTTPS. Nothing in the live system is changed. Safe to run again.
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}

function Find-Cloudflared {
  $c = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe")) { if (Test-Path $p) { return $p } }
  return $null
}

Write-Host 'Step 1 of 4: cloudflared...' -ForegroundColor Cyan
$cf = Find-Cloudflared
if (-not $cf) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements --silent
  } else {
    # Cloudflare's official installer, from Cloudflare's own GitHub releases
    $msi = Join-Path $env:TEMP 'cloudflared-windows-amd64.msi'
    Invoke-WebRequest -UseBasicParsing 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.msi' -OutFile $msi
    Start-Process msiexec.exe -Wait -ArgumentList '/i', "`"$msi`"", '/quiet'
    Remove-Item $msi -ErrorAction SilentlyContinue
  }
  $cf = Find-Cloudflared
  if (-not $cf) { throw 'cloudflared did not install. Install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ and run this again.' }
}
Write-Host "  $cf"

Write-Host 'Step 2 of 4: the API on this PC...' -ForegroundColor Cyan
try { $h = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 'http://127.0.0.1:8080/health'; Write-Host "  answers: $($h.Content)" }
catch { throw 'The API on this PC does not answer on port 8080. Run start.ps1 first.' }

Write-Host 'Step 3 of 4: the tunnel token...' -ForegroundColor Cyan
Read-Host 'Copy the install command from the Cloudflare page (Ctrl+C), then press Enter here'
Add-Type -AssemblyName System.Windows.Forms
$clip = [System.Windows.Forms.Clipboard]::GetText()
# the command looks like: cloudflared.exe service install eyJhIjoi...  ; the token alone is also accepted
$m = [regex]::Match($clip, 'eyJ[A-Za-z0-9_\-=]{40,}')
if (-not $m.Success) { throw 'The clipboard has no tunnel token. Copy the whole install command from the Cloudflare tunnel page and run this again.' }
$token = $m.Value
[System.Windows.Forms.Clipboard]::Clear()
$svc = Get-Service cloudflared -ErrorAction SilentlyContinue
if ($svc) {
  # an older tunnel service: replace it with this token
  & $cf service uninstall 2>&1 | Out-Null
  Start-Sleep -Seconds 2
}
& $cf service install $token 2>&1 | ForEach-Object { "$_" -replace 'eyJ[A-Za-z0-9_\-=]+', '<token>' }
$token = $null
Start-Sleep -Seconds 3
$svc = Get-Service cloudflared -ErrorAction SilentlyContinue
if (-not $svc) { throw 'The tunnel service was not created: send Claude the lines above.' }
if ($svc.Status -ne 'Running') { Start-Service cloudflared }
Set-Service cloudflared -StartupType Automatic
Write-Host '  the tunnel service is running and starts with the PC'

Write-Host 'Step 4 of 4: checking the public address...' -ForegroundColor Cyan
$name = (Read-Host 'The public hostname you set in Cloudflare (e.g. cash-api.yourdomain.com)').Trim().ToLower() -replace '^https?://', '' -replace '/.*$', ''
$ok = $false
for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://$name/health"; $ok = $r.StatusCode -eq 200 } catch { Start-Sleep -Seconds 6 }
}
if (-not $ok) { throw "https://$name/health does not answer. In Cloudflare check the public hostname: service type HTTP, URL localhost:8080." }
Write-Host ''
Write-Host "Done. The new API is at  https://$name" -ForegroundColor Green
Write-Host 'Send Claude this address. Nothing has switched yet: the app still uses the old system.'
