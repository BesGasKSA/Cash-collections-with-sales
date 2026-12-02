# Puts the API on the Oracle Cloud VM in one go, from the office PC where it already runs (2026-12-02).
#
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\deploy-vm.ps1
#
# It asks for three things: the VM's public IP, the private key file Oracle gave you when you made the VM,
# and (optional) the API's name such as cash-api.bestgas.sa. Without a name it uses <ip>.sslip.io, which
# needs no DNS record.
# Then it: installs Node, Caddy (HTTPS) and the app on the VM (server/deploy/setup.sh); copies THIS PC's
# server\.env to the VM over SSH, so no secret is typed or shown; starts the API; checks it over HTTPS.
# Nothing on this PC or in the live system is changed. Safe to run again.
$ErrorActionPreference = 'Stop'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}
$Root = 'C:\BestGas\api'
$envFile = "$Root\server\.env"
if (-not (Test-Path $envFile)) { throw "No $envFile on this PC: run install.ps1 and set-secrets.ps1 first." }
if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { throw 'The Windows SSH client is missing: Settings > System > Optional features > add "OpenSSH Client".' }

$ip = (Read-Host 'The VM public IP address (Oracle > Instances > your VM > Public IP)').Trim()
if ($ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw "That is not an IP address: $ip" }
$keyIn = (Read-Host 'The private key file you downloaded when making the VM (drag the file here)').Trim().Trim('"')
if (-not (Test-Path $keyIn)) { throw "No file at $keyIn" }
$name = (Read-Host 'The API name, e.g. cash-api.bestgas.sa (just press Enter to use the IP without a name)').Trim().ToLower()
if (-not $name) { $name = "$ip.sslip.io" }
if ($name -notmatch '^[a-z0-9.-]+$') { throw "That is not a host name: $name" }

# ssh refuses a key others can read: work on a private copy
$key = "$env:TEMP\bestgas-vm-key"
Copy-Item $keyIn $key -Force
icacls $key /inheritance:r /grant:r "${env:USERNAME}:R" 'SYSTEM:R' 'Administrators:R' | Out-Null
$ssh = @('-i', $key, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20')
$at = "ubuntu@$ip"

try {
  Write-Host 'Step 1 of 4: reaching the VM...' -ForegroundColor Cyan
  & ssh @ssh $at 'echo ok' ; if ($LASTEXITCODE -ne 0) { throw 'Could not sign in to the VM. Check the IP, the key file, and that port 22 is open.' }

  Write-Host 'Step 2 of 4: installing Node, Caddy and the app (a few minutes)...' -ForegroundColor Cyan
  # Linux line ends whatever git did on this PC
  $setup = Join-Path $env:TEMP 'bestgas-setup.sh'
  [IO.File]::WriteAllText($setup, ([IO.File]::ReadAllText("$Root\server\deploy\setup.sh") -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding($false)))
  & scp @ssh $setup "${at}:/tmp/setup.sh" ; if ($LASTEXITCODE -ne 0) { throw 'Copy failed.' }
  & ssh @ssh $at "bash /tmp/setup.sh $name" ; if ($LASTEXITCODE -ne 0) { throw 'The install on the VM failed: send Claude the lines above.' }

  Write-Host 'Step 3 of 4: copying the settings from this PC (not shown) and starting the API...' -ForegroundColor Cyan
  $tmp = "$env:TEMP\bestgas-vm-env"
  # the VM answers only through Caddy, so no HOST line; LF line ends for Linux
  $text = ((Get-Content $envFile) | Where-Object { $_ -notmatch '^\s*HOST\s*=' }) -join "`n"
  [IO.File]::WriteAllText($tmp, $text + "`n", (New-Object Text.UTF8Encoding($false)))
  try {
    & scp @ssh $tmp "${at}:/tmp/bestgas.env" ; if ($LASTEXITCODE -ne 0) { throw 'Copy failed.' }
  } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
  & ssh @ssh $at 'sudo install -o bestgas -g bestgas -m 600 /tmp/bestgas.env /opt/bestgas/app/server/.env && rm -f /tmp/bestgas.env && sudo systemctl enable bestgas-api && sudo systemctl restart bestgas-api && sudo systemctl reload caddy && sleep 3 && curl -fsS http://127.0.0.1:8080/health'
  if ($LASTEXITCODE -ne 0) { throw 'The API did not start on the VM: send Claude the lines above.' }

  Write-Host 'Step 4 of 4: checking HTTPS from outside (the certificate can take a minute)...' -ForegroundColor Cyan
  $ok = $false
  for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
    try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://$name/health"; $ok = $r.StatusCode -eq 200 } catch { Start-Sleep -Seconds 6 }
  }
  if (-not $ok) { throw "https://$name/health does not answer. Check that ports 80 and 443 are open in the VM's security list (Oracle > Networking)." }
  Write-Host ''
  Write-Host "Done. The new API is at  https://$name" -ForegroundColor Green
  Write-Host 'Tell Claude this address. Nothing has switched yet: the app still uses the old system.'
} finally { Remove-Item $key -Force -ErrorAction SilentlyContinue }
