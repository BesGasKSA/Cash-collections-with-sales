# Takes the two secrets from the clipboard (one at a time), writes them into server\.env correctly,
# then starts the API. Run as administrator:
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-secrets.ps1
$ErrorActionPreference = 'Stop'
$f = 'C:\BestGas\api\server\.env'

# Each value is taken from the clipboard: copy it, then press Enter here. Typing or pasting into a
# hidden prompt in the Command Prompt window loses characters, so nothing is pasted into this window.
function Read-FromClipboard($what) {
  Write-Host ''
  Write-Host "Copy the $what, then come back here and press Enter." -ForegroundColor Cyan
  [void](Read-Host -Prompt 'Press Enter when it is copied')
  $v = (Get-Clipboard -Raw)
  if ($null -eq $v) { $v = '' }
  return $v.Trim().Trim('"').Trim("'")
}

$db = Read-FromClipboard 'Supabase Session pooler address (with your password in place of [YOUR-...PASSWORD])'
if ($db -match '\[YOUR[-A-Z]*PASSWORD\]') { Set-Clipboard -Value ' '; throw 'The address still has [YOUR-...PASSWORD] in it: put the database password there (without the brackets), copy the whole line again, and run this again.' }
if ($db -notmatch '^postgres(ql)?://[^:/]+:[^@]+@[^/]+\.pooler\.supabase\.com:5432/\w+$') { Set-Clipboard -Value ' '; throw ('That does not look like the Session pooler address (copied {0} characters). It must look like postgresql://postgres.xxxx:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres' -f $db.Length) }
Write-Host ("  got the address ({0} characters)" -f $db.Length) -ForegroundColor Green

$sec = Read-FromClipboard 'SECRET value from the live Apps Script (Project Settings > Script properties > SECRET)'
if ($sec -match '^postgres') { Set-Clipboard -Value ' '; throw 'That is the database address again, not the SECRET. Copy the SECRET value from the live Apps Script and run this again.' }
if ($sec.Length -lt 32 -or $sec -match '\s') { Set-Clipboard -Value ' '; throw ('That SECRET looks wrong (copied {0} characters): it is one long piece of text, usually 64 or more characters, with no spaces.' -f $sec.Length) }
Write-Host ("  got the SECRET ({0} characters)" -f $sec.Length) -ForegroundColor Green
Set-Clipboard -Value ' '   # nothing secret is left on the clipboard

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
