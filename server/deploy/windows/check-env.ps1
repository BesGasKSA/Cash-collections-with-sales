# Shows which settings in server\.env are filled in, WITHOUT showing any value.
# Run as administrator:  powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\check-env.ps1
$f = 'C:\BestGas\api\server\.env'
$bytes = [IO.File]::ReadAllBytes($f)
$enc = if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { 'UTF-16 (WRONG: save it as UTF-8)' } elseif ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF) { 'UTF-8 with BOM (fine)' } else { 'UTF-8 (fine)' }
Write-Host "Encoding: $enc"
$seen = @{}
$n = 0
foreach ($line in (Get-Content $f)) {
  $n++
  $t = $line.Trim()
  if (-not $t -or $t.StartsWith('#')) { continue }
  $i = $t.IndexOf('=')
  if ($i -lt 1) { Write-Host "line ${n}: not KEY=value" -ForegroundColor Red; continue }
  $k = $t.Substring(0, $i)
  $v = $t.Substring($i + 1)
  $note = @()
  if ($k -ne $k.Trim()) { $note += 'space before =' }
  if ($v -ne $v.Trim()) { $note += 'space after =' }
  if ($v -match '^["'']') { $note += 'starts with a quote' }
  if ($v -match '\[YOUR-PASSWORD\]') { $note += 'still has [YOUR-PASSWORD]' }
  if ($seen.ContainsKey($k.Trim())) { $note += 'DUPLICATE: an earlier line has this key, the LAST one counts' }
  $seen[$k.Trim()] = $true
  $state = if ($v.Trim().Length -gt 0) { "set ($($v.Trim().Length) characters)" } else { 'EMPTY' }
  $color = if ($state -eq 'EMPTY' -or $note.Count) { 'Yellow' } else { 'Green' }
  Write-Host ("line {0,2}: {1,-20} {2} {3}" -f $n, $k.Trim(), $state, ($note -join '; ')) -ForegroundColor $color
}
foreach ($k in 'DATABASE_URL', 'APP_SECRET') { if (-not $seen.ContainsKey($k)) { Write-Host "$k : no line at all" -ForegroundColor Red } }
