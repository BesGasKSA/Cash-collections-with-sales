# Moving the backend from Apps Script + Sheets to Supabase

Status: **LIVE since 2026-12-03 ~12:56 UTC** (owner: "do it now", after Google's web-app front end kept losing replies).
- API: https://207-127-101-146.sslip.io, Oracle Always Free Ampere VM in Jeddah (2 OCPU / 12 GB, Ubuntu 24.04), Caddy +
  systemd `bestgas-api` running this branch from /opt/bestgas/app. HTTPS name from sslip.io (no DNS needed).
- DB: Supabase `asawyvzleyhrkruelqdn` (Frankfurt), session pooler aws-1-eu-central-1. Bridge: Apps Script "Best Gas Bridge".
- Cut-over: old deployment @194 refuses everything (Moved.js loaded last also no-ops the three timed jobs), then two
  imports a few minutes apart were identical (36 tables, row count + md5 each), every TXSEQ/SEQ counter equal to the
  highest number in the data; MAIL_OFF/CRON_OFF set to 0; client DEFAULT_API_URL switched (a saved old URL is ignored).
- Rollback: remove Moved.js from the live script, clasp push + deploy, point DEFAULT_API_URL back (data written on
  the new server since then would need the bridge backup restored to the Sheet first: restoreBackupToSheet_).
- Settings went in through two owner-run windows (server-settings.ps1, bridge-settings.ps1, kept outside the repo):
  Windows PowerShell 5.1 strips double quotes from native arguments and pipes a BOM and CRLF, which once emptied .env.

Earlier status (2026-12-02): parked; kept for the record:
Status: **parked, 2026-12-02. The owner chose to stay on Apps Script and make it faster.** No card (so no Oracle),
no second computer, and one office PC alone was refused as a single point of failure. Supabase Edge Functions alone were
tested on the live data (35 MB): a restarted function needs 0.5-4 s of CPU to reload it (limit 2 s, maybe 0.2 s) and
getProfitReport hit replay_limit with loadAllOnMiss off, so not trusted. Everything below stays ready: all tests pass and
live-compare on the 2026-12-02 14:57 snapshot gave 2942/2942 identical. To resume: a ~5 USD/month server (needs a card)
or Oracle Always Free with a company card; merge main, run import.ps1, set DEFAULT_API_URL.

## The free setup (2026-12-02, replaces "Owner decisions" and the costs below)

```
index.html (GitHub Pages)  --HTTPS-->  Oracle VM, Jeddah: Caddy (free certificate) -> server/server.mjs
                                          |  the 11 .gs files, unchanged, in memory
                                          v
                                       Supabase Free: Postgres (all tables, ~15 MB of 500 MB)
                                          ^
Apps Script "bridge" (bridge/Bridge.gs) --+-- mail (MailApp), slips (the same Drive folder),
                                              Google Translate, nightly backup into a Google Sheet
```

| Free limit | What we use | Why it holds |
|---|---|---|
| Supabase 500 MB database | ~15 MB | years of room |
| Supabase 1 GB file storage | 0 | slips stay in Google Drive |
| Supabase 5 GB/month egress | a few MB a day | the server keeps the tables in memory and reads only changed rows; answers to phones leave from Oracle, not Supabase |
| Supabase pauses after 7 idle days | used daily, plus the nightly backup | never idle |
| Supabase Free has no backups | the nightly Google Sheet copy, 7 days kept, each checked | |
| Oracle Always Free VM | one small VM | Oracle may reclaim an Always Free VM idle for 7 days; this one is busy every day |

**What was built (branch `supabase-backend`):**
- `server/server.mjs`: the API. Same request contract as `/exec`; runs `doPost`, `doGet` and the 07:00 / 23:00 / 06:00
  jobs through the engine; gzip; CORS for the app's origins only.
- `bridge/Bridge.gs`: mail, slips (new ones in the same Drive folder; old ones read by their Drive id), translation,
  the nightly backup (`nightlyBackup`, 02:00 Riyadh: every table into a new Sheet, rows + SHA-256 checked twice,
  email on any problem, 7 kept) and `restoreBackupToSheet_` (the way back to the old backend).
- `tools/import-live.mjs`: the move. Reads the live Sheet through the bridge, writes it in one transaction, checks
  every table's rows and md5 inside Postgres; one mismatch rolls back everything. Safe to run again.
- `server/deploy/`: VM setup script, systemd service, Caddyfile (HTTPS), update script.
- Tests: `tests/run-supabase.js` (all 3906 checks of `tests/run.js` on Postgres), `tests/server-smoke.mjs` (real HTTP,
  27 checks), `tests/import-fidelity.mjs` (the test company moved, then 10 roles x 14 screens answer identically).

**Bugs the move found and fixed in the engine:** row order sorted as text (row 100 before 74); a table the code rewrites
in a new order kept the old order in Postgres; a failing push could fail its action; login ran out of replays.

### What the owner does (I cannot sign up or handle secrets)

1. **Supabase**: create a free account and a project (region nearest Saudi Arabia, e.g. Frankfurt or Mumbai). Run
   `supabase/migrations/*.sql` in its SQL editor. Copy the *Session pooler* connection string. Note: the data then
   sits outside KSA; PDPL cross-border is the owner's call.
2. **Oracle Cloud**: create an Always Free account (a card is asked for verification, nothing is charged), make an
   Ampere A1 Ubuntu 24.04 VM in **Jeddah**, open ports 80/443 in its security list.
3. **A name for the API**: add a DNS record such as `cash-api.bestgas.sa` -> the VM's public IP.
4. On the VM: `bash setup.sh cash-api.bestgas.sa`, then fill `server/.env` (template: `server/.env.example`):
   - `DATABASE_URL`
   - `APP_SECRET`, copied from the live Script Property `SECRET`, so nobody is signed out and every password works
   - `BRIDGE_URL` and `BRIDGE_SECRET`
   - `MAIL_OFF=1`, `CRON_OFF=1` for the parallel run
5. **Bridge**: a new Apps Script project under the account that owns the live Sheet. Paste `bridge/Bridge.gs` and
   `appsscript.json`, set its Script Properties: `SERVER_URL`, `DEPOSITS_FOLDER_ID` (from the live project),
   `LIVE_SHEET_ID`, `BACKUP_ALERT_EMAIL`. Run `setup()` once, then deploy it as a web app (execute as me, anyone).
6. **Properties**: paste `bridge/live-export-props.gs` into the live project, run `exportPropsForMove` once, delete
   the file, and put the logged id in the bridge's `PROPS_FILE_ID`.
7. Tell me when that is done. I run `tools/import-live.mjs --dry-run`, then the import, then compare live and new
   answers. The first check: signing in with real passwords on the moved data.

### The rest of the plan

Phases A (parallel run, nightly re-import and comparison), B (cut-over in a short freeze) and the rollback (now:
`restoreBackupToSheet_` from the latest nightly copy, and `DEFAULT_API_URL` back) are as below. The client change
(`DEFAULT_API_URL`, and a per-user switch for the parallel run) is not made yet: it is the cut-over itself.

---

*The original plan (2026-11-29) follows; its costs and host choice are replaced by the section above.*

This replaces `docs/superpowers/plans/2026-11-09-supabase-migration.md` on the old `supabase-port`
branch. That plan's phases still hold, but this one adds measurements and a cheaper rollback.

## The goal, and what is slow today

The target is **well under 0.5 s per request, from tap to answer.** Today a request takes 2 to 5.5 s.
About 2 s of that is Apps Script's fixed cost of starting a request; the rest is reading whole sheets.

### The business code itself is fast (measured 2026-11-29)

`tests/supabase/bench-gs.js` runs the unchanged `.gs` files in Node with a synthetic company at about
live size:

- 40 branches in 4 areas;
- 8,700 day entries (10.3 MB of JSON);
- 40,000 audit rows.

| Action | Nothing cached | Warm |
|---|---|---|
| bootstrap, listMeta | 1 ms | 1 ms |
| myPendingActions | 39 ms | 0 ms |
| getDashboardAll, one day / 30 days | 47 / 62 ms | 0 / 2 ms |
| listEntries, admin (8,722 rows, a 7.5 MB answer) | 187 ms | 13 ms |
| listEntries, branch manager | 56 ms | 1 ms |
| getSalesReport, 30 days | 52 ms | 2 ms |
| getProfitReport, a month | 43 ms | 1 ms |
| getInventoryLive, missingEntryBranches | 36 ms | 0 ms |
| createDailyEntry | 32 ms | — |

Peak memory for the whole process was 227 MB. The synthetic data has no handovers or stock moves, so
`collectionsData`, the cohort figures and the stock card are not measured yet. The slice measures them
against a copy of the live data.

**What this means:** once Apps Script and the Sheets are gone, the code left over costs tens of
milliseconds. A rewrite of the 13,000 lines of business logic into SQL is therefore **not needed** to
reach the target. Only the storage and the host have to change. That is the central decision of this plan.

## Architecture: keep the `.gs` code and swap what it runs on

The earlier session already built most of this. Its files were sitting uncommitted in a worktree whose
git link was broken; they are now on branch `supabase-backend` (commit `dec7aa6`).

```
index.html (GitHub Pages, unchanged except DEFAULT_API_URL)
   │  POST text/plain {action, token, ...}   the same contract as today
   ▼
api server: engine/core.js + _gen/gs-bundle.js (the 11 .gs files, unmodified)
   │  SpreadsheetApp, PropertiesService, CacheService, LockService... rebuilt over Postgres
   ▼
Supabase Postgres, schema app (not exposed to the Data API, RLS on, no grants to anon)
```

- **Storage.** Every sheet becomes a table `app.<sheet>` with rows `(seq, id, raw JSON, updated_text, rev)`,
  the same three cells the Sheet holds. Script Properties go in `app.settings`, and the shared part of
  CacheService (lockouts, throttles) in `app.kv_cache`. Transaction counters live in `app.tx_counters`
  and only go up. Drive files go to a private Storage bucket.
- **How a request runs** (`core.js`). The `.gs` code is synchronous and Postgres is not, so a request
  runs against an in-memory copy of the tables it needs. Each table has a revision number, so a warm
  server catches up by fetching only the rows changed since its copy.
  - If the code reaches for something not in memory, the attempt is thrown away, the missing piece is
    fetched, and the action runs again. It learns per action which tables to preload, so this happens
    about once per action per server.
  - Writes are buffered and saved in one transaction, under one advisory lock (the old global
    LockService lock). Mail and push go out only after the commit.
- **What is unchanged.** Every rule, check and number in the `.gs` files, including the
  conflict-of-interest layers, the locking matrix and the formula. `tests/run.js` runs unchanged against
  it (`tests/run-supabase.js`), and so do the SQL-hygiene and lock-down checks.

### The host: Edge Function or a small server (owner's choice)

The engine is fastest when one process stays warm and keeps its copy of the tables.

| | Supabase Edge Function | Small always-on Node server near the database |
|---|---|---|
| Warm request | ~20–80 ms | ~10–50 ms |
| Cold start | Loads ~15 MB of tables from Postgres plus a 0.9 MB bundle: est. 0.5–1.5 s, and it happens often (instances recycle within 150–400 s) | Once per deploy |
| Limits | 2 s CPU and 256 MB per request. The bench's 227 MB peak is too close for comfort as the data grows. | None that matter at this size |
| Runs where | Near the *caller* by default. It must be pinned to the database's region (`x-region`), or every query crosses continents. | Pinned to the database's region |
| Cost | Included in Supabase Pro | About 5–10 USD a month (Fly.io, Railway or Render) |
| Ops | Nothing to run | One more service to watch |

**Recommendation: a small Node server in the same region as the database, with Supabase for Postgres
and Storage.** The engine already runs on Node (that is how its tests run), so this is the least work.
It also hits the target on every request, not only on warm ones.

The Edge Function stays possible on the same code. The slice will measure its cold start, and if it
comes in under ~0.5 s, the Edge Function is a fine choice with nothing extra to run.

The heaviest answers are a separate issue on either host. `listEntries` for admin is 7.5 MB, and on a
phone network that transfer is slower than any server. Gzip, which neither host gets from Apps Script,
cuts it about 8×. It would also be worth paging that one list later.

## The same request and response contract

- **One URL, POST, `text/plain` JSON body.** That is a CORS "simple request", so there is no preflight.
  The server answers `Access-Control-Allow-Origin` only for `https://besgasksa.github.io`, the Android
  app's origin and localhost. A GET answers the warm-up ping, as `doGet` does now: it runs the one-time
  data jobs and returns `{ok:true, service}`.
- **The body is `route_(req)`'s return value**, byte-for-byte the same shape, including `token` renewal
  and `_ms`. Raw exceptions become error codes, as `doPost` does now.
- **Edge only:** Supabase's JWT check must be turned off (`verify_jwt = false`). The app signs its own
  tokens.
- **The client change** is `DEFAULT_API_URL`, plus the per-user switch used during the parallel run
  (below).

## Sign-in and tokens

Tokens (`uid|idle|hard|epoch|nonce`, HMAC-signed) and password hashes both depend on the script
property `SECRET`.

- **The owner copies `SECRET` from Script Properties into the new server's secret store** (Supabase
  secrets or the host's environment), never into chat or the repo. With the same secret:
  - every signed-in device stays signed in across the cut-over;
  - every password keeps working, with no reset emails.
- `GRAPH_CLIENT_SECRET` (and the push service account, already in `PUSH_SA`) travel the same way. The
  migration's `app.settings` table refuses the two secret keys by a check constraint.
- Supabase Auth is not used now. MFA for admin and finance can come later, as its own change.

## Outside services

| Apps Script service | Replacement |
|---|---|
| MailApp | **Microsoft Graph over HTTPS** (`MicrosoftMail.gs` already does it, `graphMailConfig_`). SMTP relay is out: Edge blocks ports 25 and 587, and Graph is already wired. Without Graph configured: Resend. |
| DriveApp (slips, photos) | Supabase Storage, private bucket `deposit-slips`, 10 MB limit, signed download only through `getFile`. The existing Drive files are copied once. |
| UrlFetchApp (Graph, FCM, OAuth) | `fetch`, run between attempts and memoised. `core.js` already does this. |
| RSA signing for FCM push | `node:crypto` `createSign` (Node, and Deno's node compatibility) |
| LanguageApp (auto translation of new names) | Google Cloud Translation API with a key, or turned off and typed by hand in Admin › Translations. The stored translations all move over. |
| ScriptApp triggers | `pg_cron` calling the server (below) |
| CacheService, PropertiesService, LockService | Already rebuilt in `core.js` (memory, `app.settings`, `app.kv_cache`, the advisory lock) |
| `Utilities.formatDate` / time zone | `core.js` formats with `Intl` in Asia/Riyadh. The server runs in UTC. Only 3 local-time `Date` calls exist in the `.gs` files; all were checked and are harmless (two print the year in mail footers, one is UTC-based day arithmetic). |

## Scheduled jobs

`pg_cron` uses UTC; Riyadh is UTC+3 with no daylight saving.

| Job | Today | pg_cron (UTC) |
|---|---|---|
| Missing entries mail (`missingEntriesDaily_`) | 07:00 Riyadh | `0 4 * * *` |
| Purchases digest (`purchasesDigestDaily_`) | 23:00 Riyadh | `0 20 * * *` |
| Stale-handover and held-cash check (`checkStaleHandoffs_`) | 06:00 in the script's zone | `0 3 * * *` |
| What `doGet` does today: one-time data jobs, numbering backfill, a slice of the translations catch-up | On every deploy ping and GET | Hourly `0 * * * *`, plus once after each deploy |

Each job calls the server with a cron secret through `pg_net`. The `.gs` functions already protect
against double sending (`MISSING_ENTRIES_MAILED`, the once-only flags), and those flags move with the
data.

**During the parallel run only one side sends mail, push or WhatsApp: Apps Script.** The new server
runs with a `MAIL_OFF` switch that logs instead of sending, and its cron jobs stay off until cut-over.

## Moving the data

1. **Export.** An admin-only action `adminExportAll` (Code.gs) streams every sheet as `[id, data, updatedAt]`
   in sheet order, in parts of about 5 MB, plus the Script Properties except the two secrets. Today's
   archive backup (`archiveBackupPart`) already works this way.
   - The export lands in a folder outside the repo, because it holds real customers, iqama numbers and
     emails.
   - The alternative is reading the Sheet with the Sheets API from a local script, which needs no new
     action but needs a Google OAuth client.
2. **Import.** `tools/import-sheet-export.js` loads it into Postgres in one transaction per table, keeping
   row order (`seq`). It then checks that the row count and a SHA-256 of the `id|data` text match the
   export, table by table.
3. **Files.** A one-off job copies each slip and photo from Drive into Storage under the same file id, so
   `getFile` keeps working for old records.
4. **Repeatable.** The whole thing takes minutes and can be run as often as needed: for the slice, every
   night of the parallel run, and finally at cut-over.

## Parallel run, cut-over, rollback

**Phase A: shadow, read-only (one to two weeks).** Live stays on Apps Script.

- Every night the export is imported into Supabase.
- A comparison script replays a sample of the day's read requests against both backends and diffs the
  answers, ignoring `token` and `_ms`. Any difference blocks the cut-over until it is explained.
- Nobody uses the new backend for real yet, so nothing can drift.

**Phase B: cut-over, in a short freeze (Friday night, about 30 minutes).**

1. Turn on a maintenance flag in Apps Script: every write answers `maintenance`, and reads still work.
2. Run the final export, the import and the checksums.
3. Copy `SECRET` and `GRAPH_CLIENT_SECRET` into the new server, and turn on `pg_cron` and real mail.
4. Point `DEFAULT_API_URL` at the new server and push the build. Open clients pick it up by themselves
   (`checkBuild_`).
5. Sign in as admin, run the smoke list (bootstrap, an entry, a handover, a deposit, a report), then lift
   the freeze.

**Rollback.** Postgres rows have exactly the Sheet's shape, so going back is one script:

- `tools/export-to-sheet` writes the rows back into the Sheet and turns off the maintenance flag;
- `DEFAULT_API_URL` goes back to the old URL.

This works for the first weeks, and nothing that was entered is lost. Apps Script stays deployed and
frozen for 30 days, then is retired.

**Not recommended: the old plan's "mirror every write back to Sheets".** It means building and debugging
a second write path into the system that handles the money, for a safety net the reverse export
already gives.

## Owner decisions

1. **Host:** a small Node server (recommended) or Supabase Edge Function. This can be decided after the
   slice's timings.
2. **Supabase project.** Neither project from the earlier attempt is in the connected account. A new one
   is needed, in the region nearest Riyadh that Supabase offers at creation.
   - Plan: Free for the slice and the shadow phase, **Pro (25 USD a month, daily backups, no pausing)
     before cut-over**.
   - The existing projects ("BASMA" and an inactive one) are not touched.
   - PDPL cross-border confirmation stays with the owner.
3. **Translation:** a Google Cloud Translation key, or by hand.
4. **Mail:** confirm that Graph is the live sender today (Admin › Settings › mail health).

## Effort, honestly

| Work | Estimate |
|---|---|
| Bring the engine up to today's `.gs`; get `run-supabase.js` green (failures unknown until it is run) | 2–4 days |
| Server entry point: HTTP, CORS, Postgres pool, Storage, mail, fetch, cron endpoint | 2–3 days |
| Export action, import, checksums, Drive copy, reverse export | 2–3 days |
| Shadow comparison script, then the shadow run itself | 1–2 days of work, plus 1–2 weeks elapsed |
| Cut-over and the first week of watching | 1–2 days |
| **Total** | **about 2–3 weeks of work, 4–5 weeks elapsed** |

The biggest unknown is how far `run-supabase.js` is from green on today's code. The engine was built
against the `.gs` files of 9 November, and 34 commits have landed since. The other session changes the
backend daily, so the cut-over week needs a short freeze on backend changes.

## The first slice (this session)

Local only, nothing deployed, synthetic data unless the owner supplies an export:

- PGlite (in-process Postgres) plus the migration;
- the engine with today's bundle;
- a small HTTP entry point;
- `login`, `bootstrap`, `listMeta`, `myPendingActions` and `getDashboardAll`, timed cold and warm;
- the same entry point run once under Deno, to prove Edge compatibility.
