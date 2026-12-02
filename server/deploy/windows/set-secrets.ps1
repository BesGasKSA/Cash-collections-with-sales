# Asks for the two secrets (hidden while typed or pasted), writes them into server\.env correctly,
# then starts the API. Run as administrator:
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-secrets.ps1
$ErrorActionPreference = 'Stop'
$f = 'C:\BestGas\api\server\.env'

function Read-Secret($prompt) {
  $s = Read-Host -Prompt $prompt -AsSecureString
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)).Trim().Trim('"').Trim("'") }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

Write-Host 'Paste with a right-click (or Ctrl+V), then press Enter. Nothing shows while you paste: that is normal.' -ForegroundColor Cyan
$db = Read-Secret 'Supabase Session pooler address (starts with postgresql://)'
if ($db -notmatch '^postgres(ql)?://[^:]+:[^@]+@[^/]+:\d+/\w+') { throw 'That does not look like the Session pooler address: postgresql://postgres.xxxx:PASSWORD@aws-....pooler.supabase.com:5432/postgres' }
if ($db -match '\[YOUR-PASSWORD\]') { throw 'Replace [YOUR-PASSWORD] (with the brackets) by the database password first.' }
$sec = Read-Secret 'SECRET from the live Apps Script (Project Settings > Script properties > SECRET)'
if ($sec.Length -lt 32 -or $sec -match '\s') { throw 'That SECRET looks wrong: it is one long piece of text, usually 64 or more characters, with no spaces.' }

# keep every other line, replace (or add) exactly one line for each key
$lines = if (Test-Path $f) { Get-Content $f } else { Get-Content 'C:\BestGas\api\server\.env.example' }
$out = New-Object System.Collections.Generic.List[string]
$done = @{ DATABASE_URL = $false; APP_SECRET = $false }
foreach ($l in $lines) {
  $k = ($l -split '=', 2)[0].Trim()
  if ($done.ContainsKey($k)) {
    if (-not $done[$k]) { $out.Add("$k=" + $(if ($k -eq 'DATABASE_URL') { $db } else { $sec })); $done[$k] = $true }
    continue   # a second line for the same key is dropped
  }
  $out.Add($l)
}
if (-not $done.DATABASE_URL) { $out.Add("DATABASE_URL=$db") }
if (-not $done.APP_SECRET) { $out.Add("APP_SECRET=$sec") }
[IO.File]::WriteAllLines($f, $out, (New-Object Text.UTF8Encoding $false))
icacls $f /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:R' | Out-Null
Write-Host ("Saved: DATABASE_URL ({0} characters), APP_SECRET ({1} characters)." -f $db.Length, $sec.Length) -ForegroundColor Green

& "$PSScriptRoot\start.ps1"
