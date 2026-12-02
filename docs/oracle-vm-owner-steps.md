# Putting the new API on the Oracle server: your steps (about 30 minutes)

**Why Oracle and not the office PC (decided 2026-12-02).** The office PC goes down with a power cut, a lost
internet line or a Windows update restart, and then nobody can enter or hand over cash. An Oracle data
centre in Jeddah does not, is close to every branch, and costs nothing. The office PC keeps its copy as
a spare and is where the import and the checks run.

Only you can do steps 1 to 3: they need your sign-up, a card for verification and a download. Never send
me passwords, keys or the card. Step 4 is one script that does the rest.

## 1. Oracle Cloud account (10 min)

1. Go to <https://signup.cloud.oracle.com> and choose **Start for free**.
2. **Home region: Saudi Arabia West (Jeddah).** This matters: the free server can only be made in the home
   region, and the home region can never be changed afterwards.
3. A card is asked for to verify you. Oracle does not charge it for Always Free resources. Do **not**
   click "Upgrade to Pay As You Go".

## 2. The server (10 min)

In the Oracle console: **Compute > Instances > Create instance**.

| Field | Choose |
|---|---|
| Name | `bestgas-api` |
| Image | **Canonical Ubuntu 24.04** |
| Shape | **Ampere > VM.Standard.A1.Flex**, 1 OCPU, 6 GB memory (shows "Always Free-eligible") |
| If it says "Out of capacity" | Use **AMD > VM.Standard.E2.1.Micro** instead (also free; the script adds memory for it) |
| Networking | Leave the defaults; make sure **Assign a public IPv4 address** is on |
| SSH keys | **Generate a key pair for me**, then **Save private key**. Keep that file safe on the office PC. |

Click **Create**. When it shows *Running*, copy its **Public IP address**.

Open the web ports: on the instance page click the **Subnet** link > the **Default Security List** >
**Add Ingress Rules**, add two rules, each with Source CIDR `0.0.0.0/0`, IP protocol TCP:
destination port `80`, then destination port `443`.

## 3. A name for the API (optional, 5 min)

Recommended: in whoever manages `bestgas.sa` DNS (the same place `contracts.bestgas.sa` was made), add an
**A record**: name `cash-api`, value = the server's public IP.

If you skip it, the script uses a free name built from the IP (`<ip>.sslip.io`). That works at once, but a
company name is better for the long run; it can be added later.

## 4. Run one script on the office PC (5–10 min)

On the office PC open PowerShell and run:

```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\update.ps1
```

```powershell
powershell -ExecutionPolicy Bypass -File C:\BestGas\api\server\deploy\windows\deploy-vm.ps1
```

It asks for the public IP, the key file (drag it into the window) and the name from step 3 (or press Enter).
It installs everything on the server, copies the settings from the office PC without showing them, starts
the API and checks it over HTTPS. At the end it prints the address. **Send me that address.**

## What happens after (my part, then one yes from you)

1. I check the server answers the same as the live system on your real data (a fresh copy from
   `snapshot.ps1`), and time every screen against the old system.
2. You run `import.ps1` once more on the day of the switch, so the new database has the latest entries.
3. I ask you before the switch. The switch is one change in the app: it points at the new address. Every
   phone picks it up on its own; nobody is signed out and every password keeps working.
4. In the bridge Apps Script project, set the Script Property `SERVER_URL` to the new address (for the
   nightly backup).

**The way back**, at any moment: the old Apps Script system stays exactly as it is. Pointing the app back at
it takes one minute.
