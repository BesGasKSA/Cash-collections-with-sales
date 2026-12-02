# Links the server to the Apps Script bridge: a small window with two boxes (the bridge's web app
# address, and its BRIDGE_SECRET), saved into server\.env, then the API is restarted.
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-bridge.ps1
$ErrorActionPreference = 'Stop'
$f = 'C:\BestGas\api\server\.env'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Best Gas - link the bridge'; $form.Width = 600; $form.Height = 330; $form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.TopMost = $true
$font = New-Object System.Drawing.Font('Segoe UI', 10)
function Add-Label($text, $y) { $l = New-Object System.Windows.Forms.Label; $l.Text = $text; $l.Left = 20; $l.Top = $y; $l.Width = 550; $l.Height = 40; $l.Font = $font; $form.Controls.Add($l) }
function Add-Box($y, $hide) { $b = New-Object System.Windows.Forms.TextBox; $b.Left = 20; $b.Top = $y; $b.Width = 540; $b.Font = $font; $b.UseSystemPasswordChar = $hide; $form.Controls.Add($b); $b }
Add-Label '1. The bridge Web app URL (Deploy > Manage deployments; it ends with /exec). Ctrl+V:' 15
$url = Add-Box 57 $false
Add-Label '2. BRIDGE_SECRET from the bridge project (Project Settings > Script Properties). Ctrl+V:' 100
$sec = Add-Box 142 $true
$show = New-Object System.Windows.Forms.CheckBox; $show.Text = 'Show what I pasted'; $show.Left = 20; $show.Top = 180; $show.Width = 300; $show.Font = $font
$show.Add_CheckedChanged({ $sec.UseSystemPasswordChar = -not $show.Checked }); $form.Controls.Add($show)
$ok = New-Object System.Windows.Forms.Button; $ok.Text = 'Save and restart'; $ok.Left = 400; $ok.Top = 225; $ok.Width = 160; $ok.Height = 36; $ok.Font = $font
$ok.DialogResult = 'OK'; $form.AcceptButton = $ok; $form.Controls.Add($ok)
if ($form.ShowDialog() -ne 'OK') { Write-Host 'Cancelled: nothing saved.'; return }

$u = $url.Text.Trim(); $s = $sec.Text.Trim().Trim('"').Trim("'")
if ($u -notmatch '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$') { throw 'Box 1 must be the Web app URL: https://script.google.com/macros/s/.../exec (nothing saved).' }
if ($s.Length -lt 32 -or $s -match '\s') { throw ('Box 2 looks wrong ({0} characters): BRIDGE_SECRET is one long piece of text with no spaces (nothing saved).' -f $s.Length) }

# a quick check that the bridge answers and accepts the secret, before saving
try {
  $r = Invoke-RestMethod -Uri $u -Method Post -ContentType 'text/plain' -Body (@{ op = 'nope'; secret = $s } | ConvertTo-Json -Compress) -TimeoutSec 60
  if ($r.error -eq 'forbidden') { throw 'The bridge refused that BRIDGE_SECRET: copy it again from the bridge project (nothing saved).' }
  Write-Host 'The bridge answers and accepts the secret.' -ForegroundColor Green
} catch { if ($_.Exception.Message -like '*refused that*') { throw } else { Write-Host ('Could not reach the bridge yet: ' + $_.Exception.Message + ' (saving anyway)') -ForegroundColor Yellow } }

$lines = Get-Content $f
$out = New-Object System.Collections.Generic.List[string]
$done = @{ BRIDGE_URL = $false; BRIDGE_SECRET = $false }
foreach ($l in $lines) {
  $k = ($l -split '=', 2)[0].Trim()
  if ($done.ContainsKey($k)) {
    if (-not $done[$k]) { $out.Add("$k=" + $(if ($k -eq 'BRIDGE_URL') { $u } else { $s })); $done[$k] = $true }
    continue
  }
  $out.Add($l)
}
if (-not $done.BRIDGE_URL) { $out.Add("BRIDGE_URL=$u") }
if (-not $done.BRIDGE_SECRET) { $out.Add("BRIDGE_SECRET=$s") }
[IO.File]::WriteAllLines($f, $out, (New-Object Text.UTF8Encoding $false))
icacls $f /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:R' | Out-Null
Write-Host 'Saved the bridge address and secret.' -ForegroundColor Green
& "$PSScriptRoot\start.ps1"
