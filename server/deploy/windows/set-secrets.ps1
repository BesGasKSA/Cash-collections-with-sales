# Opens a small window with two boxes (database password, SECRET), builds the Supabase address
# itself, writes server\.env correctly and starts the API. Double-click-safe: it asks for
# administrator rights by itself.
#   powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-secrets.ps1
$ErrorActionPreference = 'Stop'

# the Supabase project (Mumbai), from the dashboard: not secret
$ProjectRef = 'wmziaskuqyhuehsopyie'
$PoolerHost = 'aws-0-ap-south-1.pooler.supabase.com'
$f = 'C:\BestGas\api\server\.env'

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  return
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Best Gas - server settings'; $form.Width = 560; $form.Height = 330; $form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.TopMost = $true
$font = New-Object System.Drawing.Font('Segoe UI', 10)
function Add-Label($text, $y) { $l = New-Object System.Windows.Forms.Label; $l.Text = $text; $l.Left = 20; $l.Top = $y; $l.Width = 510; $l.Height = 40; $l.Font = $font; $form.Controls.Add($l) }
function Add-Box($y) { $b = New-Object System.Windows.Forms.TextBox; $b.Left = 20; $b.Top = $y; $b.Width = 500; $b.Font = $font; $b.UseSystemPasswordChar = $true; $form.Controls.Add($b); $b }
Add-Label "1. Supabase DATABASE PASSWORD of the Mumbai project ($ProjectRef). Paste with Ctrl+V:" 15
$pw = Add-Box 57
Add-Label '2. SECRET from the LIVE Apps Script (Project Settings > Script properties > SECRET). Paste with Ctrl+V:' 100
$sec = Add-Box 142
$show = New-Object System.Windows.Forms.CheckBox; $show.Text = 'Show what I pasted'; $show.Left = 20; $show.Top = 180; $show.Width = 300; $show.Font = $font
$show.Add_CheckedChanged({ $pw.UseSystemPasswordChar = -not $show.Checked; $sec.UseSystemPasswordChar = -not $show.Checked }); $form.Controls.Add($show)
$ok = New-Object System.Windows.Forms.Button; $ok.Text = 'Save and start'; $ok.Left = 360; $ok.Top = 225; $ok.Width = 160; $ok.Height = 36; $ok.Font = $font
$ok.DialogResult = 'OK'; $form.AcceptButton = $ok; $form.Controls.Add($ok)
if ($form.ShowDialog() -ne 'OK') { Write-Host 'Cancelled: nothing saved.'; return }

$password = $pw.Text.Trim()
$secret = $sec.Text.Trim().Trim('"').Trim("'")
if (-not $password) { throw 'The database password box was empty: nothing saved.' }
if ($password -match '^postgres|supabase\.com') { throw 'Box 1 needs only the database PASSWORD, not the whole address: nothing saved.' }
if ($secret -match '^postgres|^APP_SECRET') { throw 'Box 2 needs the SECRET from the live Apps Script, not the database address: nothing saved.' }
if ($secret.Length -lt 32 -or $secret -match '\s') { throw ('Box 2 looks wrong ({0} characters): the SECRET is one long piece of text with no spaces. Nothing saved.' -f $secret.Length) }

# the password is percent-encoded, so @ # / : and the like are safe inside the address
$db = 'postgresql://postgres.{0}:{1}@{2}:5432/postgres' -f $ProjectRef, [Uri]::EscapeDataString($password), $PoolerHost

$lines = if (Test-Path $f) { Get-Content $f } else { Get-Content 'C:\BestGas\api\server\.env.example' }
$out = New-Object System.Collections.Generic.List[string]
$done = @{ DATABASE_URL = $false; APP_SECRET = $false }
foreach ($l in $lines) {
  $k = ($l -split '=', 2)[0].Trim()
  if ($done.ContainsKey($k)) {
    if (-not $done[$k]) { $out.Add("$k=" + $(if ($k -eq 'DATABASE_URL') { $db } else { $secret })); $done[$k] = $true }
    continue
  }
  $out.Add($l)
}
if (-not $done.DATABASE_URL) { $out.Add("DATABASE_URL=$db") }
if (-not $done.APP_SECRET) { $out.Add("APP_SECRET=$secret") }
[IO.File]::WriteAllLines($f, $out, (New-Object Text.UTF8Encoding $false))
icacls $f /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:R' | Out-Null
Remove-Item 'C:\BestGas\api\server\.env.txt' -Force -ErrorAction SilentlyContinue   # a stray Notepad copy
Write-Host ('Saved: database address for {0} (Mumbai), SECRET ({1} characters).' -f $ProjectRef, $secret.Length) -ForegroundColor Green

& "$PSScriptRoot\start.ps1"
