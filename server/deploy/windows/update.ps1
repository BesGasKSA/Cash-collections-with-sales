# Deploys the latest code from GitHub and restarts the API (about 5 seconds offline). Run as administrator.
$ErrorActionPreference = 'Stop'
$Root = 'C:\BestGas\api'
git -C $Root pull --ff-only
Push-Location $Root
node tools\build-edge-bundle.js
Push-Location server; npm ci --omit=dev; Pop-Location
Pop-Location
& "$Root\server\deploy\windows\start.ps1"
