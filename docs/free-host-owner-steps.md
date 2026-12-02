# The free setup with no card: two computers, one address (2026-12-02)

**Why.** Every cloud server that is free and reliable (Oracle, Google, Azure, AWS, Fly) asks for a card.
The card-free ones sleep, cap traffic or forbid production use (Render, Hugging Face, Railway), or cannot
hold the company's data in memory (Supabase Edge Functions: 256 MB and very little CPU per request).
One office PC alone is not acceptable: a power cut, a lost line or a Windows update would stop everyone.

**The answer: the same API on two computers in two different places, behind one Cloudflare address.**
Cloudflare Tunnel (free, no card) lets the same tunnel run on several computers at once and sends each
request to one that is up. If one computer is off, the other answers, with no change in the app and no
one noticing. Both use the same Supabase database. The server was built for this: every write takes the
database's lock and re-reads the latest data first, so two servers can never act on an old copy.

```
phones / browsers --HTTPS--> cash-api.bestgas.sa (Cloudflare, free)
                                 |-- tunnel --> office PC        (C:\BestGas\api)
                                 |-- tunnel --> second computer  (another site: a branch, or a home)
                                                  both --> Supabase (Mumbai)
```

## What you need

1. **A second Windows computer that stays on**, in a different place from the office PC (other power, other
   internet line): a branch office PC, or a home PC. Windows 10/11, 8 GB memory is plenty.
2. **The bestgas.sa domain on Cloudflare** (free). Today its DNS is at DreamHost. Whoever manages it
   adds the site to a free Cloudflare account; Cloudflare copies every existing record (website, email,
   contracts.bestgas.sa) and then shows two nameservers to put in place of DreamHost's at the registrar.
   The website and email keep working, but have that person check the copied list before switching.

## Your steps

### A. Cloudflare (15 min, once)
1. Sign up at <https://dash.cloudflare.com/sign-up> (free plan, no card) and add `bestgas.sa` as above.
2. Zero Trust > Networks > **Tunnels** > **Create a tunnel** > Cloudflared > name it `bestgas-api`.
3. Choose **Windows**. Leave the page open: it shows an install command (you copy it in step B).
4. **Public hostname**: subdomain `cash-api`, domain `bestgas.sa`, type **HTTP**, URL `localhost:8080`. Save.

### B. On the office PC (5 min)
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\update.ps1
```
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-tunnel.ps1
```
When it asks, copy the install command from the Cloudflare page (Ctrl+C) and press Enter. The token is
taken from the clipboard and never shown. Then type `cash-api.bestgas.sa`.

### C. On the second computer (20 min)
Install Node.js LTS (<https://nodejs.org>) and Git (<https://git-scm.com/download/win>), then run, each in
turn (each asks for administrator rights by itself):
```powershell
irm https://raw.githubusercontent.com/BesGasKSA/Cash-collections-with-sales/supabase-backend/server/deploy/windows/install.ps1 -OutFile $env:TEMP\install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\install.ps1
```
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-secrets.ps1
```
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-bridge.ps1
```
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\set-tunnel.ps1
```
For set-tunnel, copy the **same** install command from the same Cloudflare tunnel page. Cloudflare then
shows two connectors on that tunnel: that is the failover working.

### D. The copy of the live data (on the office PC, 5 min)
```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\import.ps1
```
It reads everything first and writes nothing; type `IMPORT` when it asks. The live system is only read.

### E. Tell me
Send me "done" and the address. I then check every screen against the live system and time them, and ask
you before the switch. Until you say yes, the app keeps using the old system, which stays as the way back.

## Keeping both computers healthy
- Set each to never sleep (install.ps1 does this) and plug both into a UPS if you have one.
- Windows Update: give the two computers different "active hours", so they never restart at the same time.
- Cloudflare > Tunnels shows both connectors; if one is missing for more than a day, restart that computer.
