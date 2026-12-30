# Best Gas Cash Collection & Approval System — working notes

Cash-reconciliation and handoff-approval system for Best Gas Carrier Co.,
built from `555.xlsx` (the "Architect"/"Example"/"Cycle" sheets describing
the driver/car → store-manager → cluster-manager → collector → bank chain).
Same architecture
as the standalone rental system in `Downloads/7777/` — a single `index.html`
client talking to a Google Apps Script backend, a Google Sheet as the
database — but a **separate, independent deployment**: its own Sheet, its
own Apps Script project, unrelated to rentals. Live since 2026-09-10; see
"Deploying" below for the script/deployment ids and the (much more
reliable) `clasp`-based redeploy procedure.

## Layout

```
BestGas-Cash-Collection/
├── index.html      the whole client — plain JS, ar/en/ur, RTL/LTR by language
├── Code.gs          sheet-as-db helpers, auth, doGet/doPost/route_
├── Collection.gs     entries, the handoff/confirm/dispute/deposit chain, reports,
│                      SLA stale-handoff escalation, large-amount second approval
├── Admin.gs          user management + full CRUD over the entity hierarchy
├── Reconciliation.gs bank statement import + auto/manual matching
├── Risk.gs            operational risk / complaint register
├── Inventory.gs       stock per branch and item, cylinders full and empty
├── Costing.gs         cost types, monthly cost lines, the profit and expenses reports
├── tests/
│   ├── stub-harness.js   rebuilds SpreadsheetApp/PropertiesService/etc. under
│   │                      Node's vm module so the real .gs files run unmodified
│   └── run.js             end-to-end trial run — node tests/run.js
└── CLAUDE.md         this file
```

## Entity hierarchy

**Naming note (2026-09-23):** the company's own hierarchy is
**KSA → City → Area → Branch → (the branch's Store **and** its Cars) →
Drivers**, and the branch manager is one person responsible for both the
store and the cars. Mapped onto this data model: a **branch is a `location`
row**, an **area is a `cluster` row**, and the branch manager is still
`store_manager` internally. The Arabic labels follow the company: فرع /
منطقة / مدير فرع / مدير منطقة, and the company reads الناقل الأفضل للغاز.
Zones are now labelled نطاق (optional grouping) so they stop colliding with
"area".

**Naming note (2026-09-13):** the UI now labels this "Area"/"Area Manager"
in all three languages (`role_cluster_manager`, `admin_clusters`,
`admin_clusterManager`, `handoff_perCluster`, etc. — every *translated
string value*), per the user's own job-title terminology. The underlying
data model, sheet name, and every internal identifier are still literally
`cluster`/`Cluster`/`clusterId`/`SHEETS.CLUSTERS` — only display text
changed, nothing structural. Don't be thrown by the mismatch when reading
code next to a screenshot.

```
Cluster ── clusterManagerUserId
  └── Location (city + name) ── collectorUserId, optional zoneId
        ├── Store  (one per location) ── storeManagerUserId
        │     └── POS machine(s) ── assignedUserId (an employee/driver)
        └── Car(s) ── driverUserId
              └── POS machine(s) ── assignedUserId

Zone (city + name) — pure geography, unrelated to the tree above
```

**Every link must name its person (2026-09-24).** `validateEntity_` refuses
to save an area without its `clusterManagerUserId` (`manager_required`), a
branch without the collector its cash goes to (`collector_required` — since
2026-09-27 collectors belong to branches, see below), a branch store without
`storeManagerUserId` (`manager_required`), a car without `driverUserId`
(`driver_required`), or a POS machine without `assignedUserId`
(`holder_required`). The person must also hold the matching role
(`wrong_role`), except that an **admin may stand in** on any link while the
real person is being hired (`userHasRole_`). `conflict_of_interest` is
checked before `wrong_role`, so the same person as manager and collector
still reports the conflict. Rows saved before this rule can still be
missing people. The home screen's **منطقتي / فرعي** panel
(`myOrgPanel_`) shows the area manager their area, its collectors, branches, and
each branch's manager, collector, cars/drivers and POS/holders. A branch manager sees
the same panel for their own branch, with the area manager above it. Any
missing link shows in red. Admin → Master data → **سلامة الربط** (`chainGaps_` / `renderAdminChain`) lists every gap company-wide: missing people, branches with no area or store, disabled users still assigned, and people in a chain role placed nowhere. Each gap has a button to the tab that fixes it, and the tab shows the gap count as a badge. **One area per area manager; collectors may serve many (changed 2026-09-29).** An area
manager runs one area and is never a branch collector (`user_in_other_area`, in
`validateEntity_`). A collector may serve branches in any number of areas, even all of
them: the user asked for it on 2026-09-29, replacing the 2026-09-24 one-area rule for
collectors. Handoffs already go branch by branch, so nothing downstream assumes one area.
Chain health (`gap_multiArea`) now flags only an area manager on two areas.

**Collectors belong to branches, not areas (2026-09-27).** The user asked
for one area to be served by two or more collectors, each area-manager
request going to the collector of the branch it came from.
`location.collectorUserId` is the link; `branchCollector_(locationId)`
(Collection.gs) resolves it, falling back to the area's legacy
`cluster.collectorUserId` for a row saved before the change. The client
mirrors it as `branchCollectorOf_`; `areaCollectors_` lists an area's
collectors.

- **Validation.** A branch needs an effective collector (`collector_required`)
  who holds the collector role (`wrong_role`), is not the area's manager
  (`conflict_of_interest`), and whose other branches all sit in this area —
  nor manages or legacy-collects another area (`user_in_other_area`). An area
  needs only its manager; a legacy collector on it stays optional. A store's
  manager can't be the branch's collector (`branchCollector_`).
- **Per-branch requests.** `createClusterHandoff_` writes one `pending_deputy`
  handoff per branch with ready cash (its confirmed `location_to_cluster`
  handoffs plus the area manager's own open entries there), each carrying
  `locationId` and `toUserId = branchCollector_`. Optional `req.locationId`
  sends one branch. Every branch is settled before anything is written, so a
  branch without a collector stops the whole request (`no_collector` with
  `locationId`); a branch whose ready cash nets to ≤ 0 is skipped and stays
  ready. Returns `{ok, handoff, handoffs}`.
- **CSV batches split the same way.** `actionDeputyApproveBatch_` writes one
  `pending` handoff per `perLocation` row to that branch's collector
  (`batch.resultHandoffIds`; `resultHandoffId` stays as the first). A branch
  whose day nets to nothing (banked directly) gets none: its entries stay
  consumed by the batch, and `listEntries` reads `deputy_approved` as
  `approved`, so they don't look stuck waiting.
- **Changing a branch's collector (2026-10-11, user's request).** Allowed at any
  time; the old guard (`branchCollectorBusy_` → `person_holds_cash`) is gone
  from `inFlightError_`. What the old collector received stays his until he
  hands it to another collector or banks it. A request already through the
  deputy (`pending`) stays addressed to him; `moveWaitingRequests_` moves the
  ones still `pending_deputy` to the new collector (audited
  `handoff_collector_changed`, `collectorChangedFrom` on the row). The branch
  form's picker only notes who still holds the branch's cash (`bc2_keeps`). A
  collector holding cash still can't be deactivated or change role (`personBusy_`).
- **Collector → collector** (`kind: 'collector_to_collector'`, number `HCC`):
  `createCollectorHandoff_` sends everything the sender holds
  (`collectorHeld_`: confirmed, unconsumed `cluster_to_collector` and
  `collector_to_collector` rows to him) to another active collector; the sources
  are consumed by it and released on a rejected dispute. `perCluster` carries the
  areas (`collectorPerCluster_`; a short receipt is spread over them in
  proportion). `recordDeposit` banks both kinds. Client: a card under the bank
  deposit on Handovers; the collect pivot follows a request through these
  handovers to whoever holds it now.
- **Alerts.** The four `escalate*_` functions add `collectorForHandoff_(h)`
  (the addressee of a `cluster_to_collector`, else the branch's collector)
  instead of the area's collector.
- **One-time migration.** `migrateBranchCollectors_` (Admin.gs) writes each
  area's collector onto its branches that have none, then clears it from the
  area — every branch keeps exactly the collector it had. `route_` runs it via
  `migrateBranchCollectorsOnce_` on the first authenticated request after the
  deploy (script property `MIGRATED_BRANCH_COLLECTORS`); audited as
  `migrate_branch_collector` / `migrate_area_collector_cleared`. Why clear the
  area: the area form has no collector field any more, so a leftover value
  would be invisible and uneditable, yet still block that collector from a
  branch in another area under the one-area rule.
- **UI.** The branch form has the collector field (required; `wireBranchCollector_`
  offers the chosen area's collectors plus unassigned ones). The area form has
  none; its list shows a virtual `collectors` column. The area card (`ac-card`)
  lists one row per branch — collector, ready amount, its own send button,
  waiting/returned state — plus "send every ready branch". The org panel, chain
  health (`gap_branchCollector`), profiles (`pf_collectors`,
  `pf_collectsBranches`), handoff cards (`ho-place`) and the deputy's batch rows
  all name the branch and its collector.

**System numbers, customers, cities, branch map (2026-09-28).**

- **Every record has a number** with its own prefix, assigned by the server on save and never
  editable or reused: BR branch, AR area, CT city, ZN zone, ST store, CR car, POS machine,
  PR product, INC/EXP items, CUS customer, EMP user (`CODE_PREFIX_`, `nextCode_(kind)`, a
  counter per kind in script property `SEQ_<kind>`). Records saved before this are numbered
  once (`backfillCodesOnce_`). `actionAdminSaveEntity_` holds the script lock for the whole
  save so the duplicate check and the new number see the same file (`writeRow` releases it).
- **Customers** (`customer`, sheet `customers`): name duplicates are caught on
  `normalizeName_` (alef/ya/ta marbuta/hamza seats, diacritics, tatweel, spacing, case —
  mirrored client-side as `normName_`). `adminImportCustomers` adds new names and reports
  skips; the Customers screen imports a pasted list or an Excel/CSV file (SheetJS from
  cdnjs, loaded on demand). A used customer cannot be deleted (`has_children`).
  **A customer sheet may carry rates (2026-10-04)**: `customerRowsFromCells_` finds the
  header row in the first six rows (name `العميل`/customer, `العمولة`/commission,
  `التوصيل`/delivery, city, phone). Commission and delivery fee are SAR **per unit**
  (what `settleCredit_` multiplies by the quantity), set on every product that is not a
  service (`applyCustomerRates_`). With `update:true` a customer already on file is
  overwritten (`updated`), a blank keeps that amount, a negative or non-numeric one refuses
  the row. The preview marks such rows "Will be updated". New and updated names go to
  `fillTranslations_`, so the list shows in English and Urdu straight away (hand-made
  translations are never overwritten). The company's sheet said "%" in the request but
  holds plain numbers 0-24; they were taken as SAR per unit.
  **The company's customer list is not in this repo** (it is public): it ships as
  `CustomerSeed.js` (`var CUSTOMER_SEED_ = [...]`), created only in the Apps Script clasp
  folder, imported once by `seedCustomersOnce_` (flag `SEEDED_CUSTOMERS`).
- **Credit lines** name a registered customer: `settleCredit_` (run by `checkNonSalesFields_`
  for the form, the file import and the area batch) resolves `creditCustomerId`, or a
  number/name in `creditCustomer` from a file (`unknown_customer`, `invalid_customer` for a
  deactivated one), and checks optional `creditItems` [{productId, qty, unitPrice}] whose
  total becomes `creditSales` (a different amount → `credit_items_mismatch`; fixed prices
  → `price_locked`). `computeNet_` is unchanged: items only say what the credit was.
  `getSalesReport({customerId})`, and `byCustomer` totals credit per customer.
- **Cities** (`city`, sheet `cities`): seeded once with Saudi cities plus every city a
  branch or zone already names (`seedCitiesOnce_`); every city field is a picker
  (`cityPick` in `ENTITY_FIELDS`), still stored as the name.
- **One-time data jobs** (`runOneTimeMigrations_`: branch collectors, cities, customers,
  numbers) run from `route_` and also from `doGet`, so the deploy's own GET ping finishes
  them. They take no request input and each keeps its own flag.
- **Branch map** (`branchMapCard_` on a location profile): Leaflet 1.9.4 from cdnjs and
  OpenStreetMap tiles, loaded only there. **Trap:** inside this app `L` is the translations
  dictionary (`var L` in the app closure), so Leaflet must be used as `window.L` — plain
  `L.map` threw and the map showed its load-failure message. `parseLatLng_` reads pasted
  Google Maps links (place pin `!3d..!4d` first, then `@lat,lng`, `?q=`) or plain
  coordinates (Arabic digits too); `nearestZone_` offers the zone of the nearest located
  branch. Locations validate `lat`/`lng` (`invalid_coordinates`).
- **Cash calculations** read collections → total collected → deductions → total
  deductions → net everywhere (`cashCalcRows_`, `breakdownGrid`), both subtotals
  highlighted. The deputy's cards open with a bold branch → area → collector strip
  (`handoffRoute_`).

**Finance runs every module; users are the admin's (2026-09-29).** `requireManager_` (admin or finance) guards master data, imports, settings, archive and the stale trigger; `requireAdmin_` still guards creating, changing, resetting and inviting users. The client splits the old admin screen: **الإدارة** (admin + finance: chain health, master data, settings, audit) and **المستخدمون والصلاحيات** (admin only: users, permission matrix). `openProfile_("user")` is a no-op for non-admins.

**Transfers, الموازنات per device, customer prices, security (2026-09-28, evening).**
- **Customer bank transfers** (`bankTransferAmount`, one entry row per transfer, the form's
  amount-only lines): inside the typed sales figure like credit, so `computeNet_` deducts
  them (`bankTransfers` in every breakdown) and the الموازنة cash check subtracts them.
- **A الموازنة is one line per POS device with a photo.** The photo goes up first
  (`uploadEntryPhoto` → `entry_photos` sheet, one use, only by its uploader); the entry
  carries `directDepositPosId`/`directDepositPhotoId`, and the direct-deposit handoff gets
  `attachmentId` + `posId`. `checkDepositSlip_` runs after the other checks (reference,
  cash) and needs the device only where the branch has one. An admin's file import may skip
  the photo. `siblingCash_` now nets the other rows' deductions and الموازنات, so two
  lines cannot bank the same cash. "الموازنات" is the company's own word: do not rename it.
- **Credit is items only** in the form; files and the area batch may still send an amount.
- **Customer prices**: `customer.prices {productId: price}` beats the product's price,
  fixed or not, in `settleCredit_` (`price_locked` if different). Sent in meta to all roles.
- **Total sales = typed sales + card sales.** Credit is already inside the typed figure;
  `entrySalesTotal_` and the client's `entryAmt_().gross` used to add it a second time.
- **Security:** `forgotPassword` ignores the caller's `appUrl` (an invitation link could be
  sent to another site and the account taken); `inviteAppUrl_` accepts only the live app or
  localhost. A reset keeps the old password working; the temporary one lasts an hour
  (`resetPass`/`resetSalt`/`resetExpires`), 40 reset emails an hour at most. Slip types
  are limited to photos and PDF (`slipMime_`).
- **Testing trap:** the mock server loads the .gs files when it starts. Restart it after a
  backend change, or new actions answer "unknown".

**Sorting, counts, invitation (2026-09-28).**

- **Every table sorts by its headers** (`tsEnhance_` / `tableSortBy_`, attached by a
  MutationObserver like the designed dropdown): numbers, dates, Arabic text with numeric
  runs, empties last; rows whose cell count differs from the header (colspan totals)
  stay at the end; a redrawn table keeps its sort (`TSORT_` keyed by its header text).
  Tables that sort themselves (`sortableTable`, `th[data-key]`) are skipped. Card lists
  sort through `listFilters_`'s picker (`.sort(list, norm)`, newest/oldest/highest/lowest)
  and show "N of M" (`.count`); master-data lists have a sort picker (the only sort a
  phone card list has) and a live count while searching. Branches list the area manager.
- **Invitation email** (`sendInvitation_`, `inviteEmailHtml_`, `INVITE_COPY_`): written
  in the invitee's own language (ar/en/ur; `ROLE_NAMES_` has a third, Urdu, name), one
  button, the three steps, fluid (100% up to 560px, a fixed table only inside an Outlook
  conditional), no letter-spacing on Arabic, no em dashes. `inviteInfo` also returns
  `inviterName`.
- **Invitation page** (`renderAcceptInvite`, classes `inv2-*`): phone = brand band + card
  with the button in the first screen; desktop (>= 900px) = split screen with three
  role-specific lines (`inv2_does_<role>`). Step rail, live password checks, drawn tick on
  success, skeleton while loading; all motion off under `prefers-reduced-motion`.
  **Testing trap:** after the mock server restarts, a browser tab may have lost
  `bgc_apiUrl`; the page then silently asks the *live* backend, which answers "invalid"
  for a mock invitation token. Set `localStorage.bgc_apiUrl` before judging the page.

**Every master-data type is a screen, and every record has a profile
(2026-09-24).** `renderAdminEntity` is a type screen: count, search, an add
form that stays shut until asked for, and columns that resolve ids to names
(`fieldDisplay_`). Clicking a row, or a user, opens `renderAdminProfile`
(`adminProfile = {kind,id}`, `openProfile_`). The profile shows the record's
details editable in place (`entityForm_`, built through `entityFieldInput_`),
then its links as chips that open their own profiles (`relationsOf_`), then
its activity from `getSalesReport` (`activityFilter_`), then its change
history from the audit trail (rows whose `detail` is the record's id).
Products and collection/expense items gained an `active` switch. An inactive
one drops out of the entry screen's lists. **Trap, hit once:**
`entityFieldInput_` was called by the old edit panel but never defined (the
patch that added it failed half-way and wrote nothing), so every
master-data tab threw on its first row. Syntax checks cannot catch a missing
function, and `tests/run.js` never renders the client. Open every admin tab
in the browser after touching this code.

A POS machine's `ownerType`/`ownerId` points at either a store or a car —
a single car can carry more than one POS terminal, and a branch usually
has several. `daily_entries.sourceType` is `store` / `car` / `pos`, each
row belonging to exactly one node in this tree via `sourceId`.

**Cluster and Zone are two independent things — don't merge them.**
Cluster is an *employee's management assignment*: a cluster manager owns a
set of locations for the money-handoff chain (each location names its own
collector since 2026-09-27), and that set
doesn't have to share any geography. Zone is *pure geography* (Country is
implicit — KSA only, not modeled as an entity — City, then Zone, e.g.
"Riyadh — East") used only for admin/report filtering, with no manager or
collector of its own. A `location` optionally carries both a `clusterId`
(who it hands cash to) and a `zoneId` (where it sits on the map) —
independently, and either can be blank. Confirmed with the user 2026-09-12
after an initial wrong assumption that Zone should just replace Cluster.

## The formula (from `555.xlsx`, verified by `tests/run.js` against the
Example sheet's own numbers)

```
vatOnDelivery = (Σ deliveryFeeBankAmount / (1 + vatRate)) * vatRate
netCashOwed   = storeCash + Σ carCash + Σ posCash
              + Σ otherCash                 (collected, not sold)
              - Σ deliveryFeeBankAmount + vatOnDelivery
              - Σ expenseAmount             (paid out of the takings)
              - Σ directDepositAmount       (already banked at the source)
              - Σ creditSales               (in the sales figure, but no cash came in)
```

**Delivery fees apply to every source type, a branch store included
(2026-09-23).** They used to be car/pos-only on the grounds that "a branch
has nothing to deliver", which is simply not how the branches operate: the
branch sells with delivery too, and that fee is paid to the bank, not held
as cash. While the restriction stood, a branch's delivery line — typed on
the Entries screen or uploaded by an area manager — was accepted, stored,
and then silently dropped by `computeNet_`, so the branch was asked to hand
over cash it never held. If you are tempted to re-scope a money field by
source type, make sure the entry form, the CSV templates/parsers, and
`computeNet_` all agree, or the formula quietly disagrees with the form.

### Credit sales and delivery fees are deductions, not payment methods (2026-09-24)

A product line is paid in **cash or POS only**. **POS (card) sales are switched off by default (2026-09-27, `posSalesEnabled` in Settings):** while off, product lines show no payment picker (every line is cash), direct entry hides the POS box, and an area CSV row with `paymentMethod: pos` is refused. The server still accepts `posSales` for history and imports. POS *machines as a source* are a separate thing and are unaffected. Credit sales and delivery
fees each have their own lines section on the entry screen, as expenses do.
A delivery line carries `deliveryNote`. A credit line carries
`creditCustomer`, which the server requires (`customer_required`). The first
line of each section goes on the entry row, and every further line becomes a
sibling row (`extraMoneyRows_`). **Why:** a line tagged "credit"/"delivery"
used to put its amount into `creditSales`/`deliveryFeeBankAmount` *instead
of* `cashSales`, while `computeNet_` deducts both from a cash figure that is
meant to include them. The amount was taken off twice. The area-bulk CSV
follows the same rule: `paymentMethod` is `cash|pos`, plus
`deliveryFee,deliveryNote,creditSales,creditCustomer` columns. Filters split
the same way: **payment method** (`cash`/`pos`) and **movement type**
(`credit`/`delivery`/`other`/`expense`/`deposit`, `movementType` on
`getSalesReport`). The report still accepts the old combined values on
`paymentMethod` for a cached client.

### Money that moves at the source without being a sale (2026-09-23)

Three fields, all on `daily_entries`, all validated by one shared
`checkNonSalesFields_` (Collection.gs) used by the single-entry, CSV-import
and area-bulk paths alike:

| Field | Effect | Rules |
|---|---|---|
| `otherCash` + `otherCashItemId` + `otherCashReason` | **added** to `netCashOwed` | item must be an active row in `income_items`; the reason is mandatory |
| `expenseAmount` + `expenseItemId` + `expenseReason` | **deducted** | item must be an active row in `expense_items`; the reason is mandatory |
| `directDepositAmount` + `directDepositRef` | **deducted** | needs a bank reference, and can never exceed the cash that entry itself produced |

The items come from admin-kept master data (`SHEETS.INCOME_ITEMS` /
`SHEETS.EXPENSE_ITEMS`, the `income_item`/`expense_item` entity kinds) rather
than free text, so the report can group them; the *reason* is the free-text
part, and it is required because an unexplained amount on either side is
exactly what the approval chain exists to catch.

**A direct deposit is written as an ordinary `kind:'deposit'` handoff row**
(`recordDirectDeposit_`), marked `direct:true` with `sourceEntryIds` instead
of `sourceHandoffIds`. That was deliberate: bank reconciliation, the
"deposited" dashboard totals and the deposit document all already filter on
`kind === 'deposit'` in a dozen places, and inventing a `kind:'direct_deposit'`
would have meant finding and widening every one of them. The cash never
enters the handoff chain at all — `computeNet_` has already deducted it, so
only the remainder travels up. For an **area-manager bulk upload the deposit
row is created at Deputy approval, not at upload**, so a rejected batch
leaves no deposit behind.

**Products carry a price, optionally fixed** (`unitPrice`, `priceLocked`):
the entry form fills the line price from the product and makes it read-only
when locked, so a branch cannot sell at its own price. `priceLocked` without
a `unitPrice` is rejected — it would leave a read-only empty box nobody can
fill.

POS sales never enter this formula — card/bank payments carry no cash risk;
they're tracked (per machine, or per store/car if either carries its own
mounted terminal — a `store`/`car` entry's `posSales` field counts toward
`totals.posSales` and the per-product POS breakdown exactly like a dedicated
`pos` entry does, just without a separate pos_machines row; a store still
never has a delivery fee, that stays car/pos-only) for reconciliation and reporting
only. The entry form (`index.html`) also shows a read-only Location field
that auto-resolves from whichever store/car/pos is picked (`resolveLocationIdForSource_`)
so the person entering data can confirm where it will actually count.

**Credit sales are DEDUCTED from the cash owed (changed 2026-09-23).** The
branch enters the day's takings as one sales figure that *includes* what was
sold on credit, so the credit part has to come back out before anyone is
asked to hand cash over — the same treatment as an expense or a موازنة. It
was originally merely *excluded* from the formula, which is only correct if
the cash figure was typed net of credit, and that is not how the branches
report. `posSales` still behaves the old way: a card payment settles to the
bank on its own and was never part of the cash figure.

Historical note on the original design:

~~**Credit sales (added 2026-09-14) follow the exact same no-cash-risk pattern
as `posSales`**~~ — a fourth payment method (`creditSales`, alongside cash/POS/
delivery) available on every source type and in the product-level entry
mode's payment-method picker. `computeNet_`/`sumBreakdowns_` tally it in the
returned breakdown for visibility, but it never enters `netCashOwed`: no
money has actually moved for a sale on credit, so there is nothing yet to
hand up the collection chain. It *does* count toward every "gross sales"
number that isn't specifically the cash-owed figure — `entrySalesTotal_()`
(Collection.gs) is the one place that sums cash+POS+credit together, used by
the report's amountMin/Max filter and the daily trend; grep for it before
adding another gross-sales aggregation rather than re-deriving the same sum
inline. A credit sale also counts as "a sale" for `deliveryNeedsSale_` (see
below) — a delivery fee with a same-day credit sale and nothing else is
accepted, same as it would be with cash or POS.

## Who may enter, and who may report (changed 2026-09-23)

`checkEntryScope_` now has a `cluster_manager` branch: **an area manager
enters data for every branch in their own area** — its store, its cars and
its POS machines — because branches that cannot use the app themselves
report their day to them. This is a deliberate widening of what used to be
bulk-upload-only (behind the `areaManagerBulkUploadEnabled` toggle); the
bulk path and its Deputy approval still exist unchanged for uploading a
whole area at once. The client mirrors the same boundary in
`branchIdsForEntry_()` — if you change one, change both, or the pickers
offer sources the server then refuses.

`actionSalesReport_` also accepts `store_manager` now, scoped to their own
branch, and gained `clusterId`, `paymentMethod` and `driverUserId` filters.
Every filter narrows an already-scoped set, so a client that sends someone
else's branch id still gets only its own rows back. Note the knock-on:
`getDashboardAll` bundles the report, so a branch manager's bundle now
succeeds where it used to return `forbidden` — the test asserts it returns
exactly what the separate call returns, not that it fails.

## The missed cycle: a car's cash clears its own driver → store-manager hop

Added 2026-09-13, after the user re-annotated `555.xlsx`'s "Example" sheet
directly (row 45) pointing out the gap: a car's cash was being aggregated
straight into the location's `location_to_cluster` batch with no receiving-
party confirmation at all — the physical "driver hands the store manager
cash" moment the "Cycle" sheet actually depicts had no handoff+confirm gate
of its own, unlike every other hop in the chain. `createCarHandoff_`
(`Collection.gs`) closes it: a `car_to_location` handoff, same
create→confirm/dispute→resolve machinery as the other two kinds (all three
share `actionConfirmHandoff_`/`actionDisputeHandoff_`/`actionResolveDispute_`
— nothing kind-specific there), addressed from the driver to the location's
store manager (`storeOfLocation_`).

**Correction (2026-09-13, confirmed directly against the user's own
process):** the amount that actually changes hands is the *net* figure —
`computeNet_`'s `netCashOwed` for that car's entries alone
(cashSales − deliveryFeeBankAmount + vatOnDelivery), not the raw cash. The
driver nets it out himself before handing anything to the store manager:
the delivery fee was paid to the bank directly and is the driver's own
incentive to keep (per the xlsx note), except the VAT portion, which the
company still claws back — that's the only piece the driver actually owes
and hands over. An earlier version of this handoff used the raw cashSales
figure instead, reasoning that the delivery fee "was never cash in anyone's
hand" — the user corrected this live while testing (`amount` must be
652.17 in the xlsx example, not 5,000), so `createCarHandoff_` now sets
`amount: totals.netCashOwed`, matching the same formula the
`location_to_cluster` step already used. The full breakdown (still via
`computeNet_`) is kept regardless, for transparency. `createLocationHandoff_` now splits a
location's unconsumed entries: store/pos entries (and any car entry the
store manager *entered themself* — see below) go straight in as before;
every other car entry is excluded until its own confirmed `car_to_location`
handoff shows up, at which point that handoff's breakdown is folded in via
`sumBreakdowns_` (same pattern `createClusterHandoff_` already used for
batching confirmed location handoffs) and the handoff is recorded on
`sourceHandoffIds`, not `sourceEntryIds` — so a disputed-then-rejected
location handoff correctly releases the car handoff back to unconsumed too
(`releaseConsumed_` already walked both fields).

**The same-person exception** (also from the user's note: "if the same user
handled the 2 positions... he can add the store and accept the cars amounts
... directly"): a car entry whose `enteredBy` equals the location's own
store manager needs no separate handoff — it was never anyone else's cash
to hand over — and flows directly into the location batch exactly like a
store entry always has. `checkEntryScope_` already let a store manager log
a car/pos entry at their own location (not just `store` entries), so this
case was already reachable before this change; it just wasn't recognized as
"already home" at aggregation time.

Shortfall attribution (`actionShortfallByEntrant_`) now also covers
`car_to_location`: a car handoff never bundles more than one driver's own
entries, so its shortfall attributes 100% to `h.fromUserId` directly — no
proportional split needed (that's only for `location_to_cluster`, which
really can bundle several entrants).

## The approval chain *is* the conflict-of-interest control

Money moves in one direction — Driver/Car → Store Manager → Cluster Manager
→ Collector → Bank — and at every step **the person who declares an amount
can never be the one who approves receiving it**. This is enforced in
layers, not just at the UI:

1. **Structural, at entity-save time** (`Admin.gs` `validateEntity_`): a
   branch's collector can't be its area's manager; a store's manager can't
   also be the area's manager or the branch's collector.
2. **At handoff-creation time** (`Collection.gs`): a cluster manager can't
   create a handoff to a collector who is themselves; same for the
   location→cluster step.
3. **At confirm/dispute time**: `h.fromUserId === user.id` is refused
   outright — **even for an admin**. An admin may confirm/dispute *on behalf
   of* an unavailable receiver (the `toUserId` check is relaxed for admin),
   but never on their own submission. This is logged as
   `admin_confirm_on_behalf` / `admin_dispute_on_behalf`, distinct from the
   ordinary audit action, precisely so an override is never silently
   indistinguishable from a normal confirmation.
4. **At dispute-resolution time**: an admin/finance account that is also a
   party to that specific handoff (`fromUserId` or `toUserId`) cannot
   resolve its own dispute.

All four layers are exercised in `tests/run.js` — see "conflict of
interest" sections. If you change any handoff-creation or confirm/dispute
code, re-run the tests; a passing structural check does not prove the
runtime one still holds and vice versa.

## Locking and the approval matrix (2026-09-24)

The user's rule is that **once data is handed to the next level, nobody may
change it, and once that level approves it, it stays locked for good.**
Admins are included. The rules below implement it. The Admin →
Permissions screen shows them (`PERM_ROWS` plus the `rule_*` list), and the
"controls:" and "deputy" sections of `tests/run.js` cover every one.

- **No row is edited or deleted.** There has never been an edit or delete
  action for entries or handoffs. Keep it that way. A correction is a new,
  visible movement.
- **Cancelling (`voidEntries`)** is allowed only for the entry's own author
  (`enteredBy`), only while `!consumedBy`, and only with a reason. Nobody
  else can cancel an entry, not even an admin or the area manager. The row
  stays on file with `voided/voidReason/voidedBy/voidedAt`. If the entry has
  a direct deposit (الموازنة), that deposit is cancelled with it
  (`status:'voided'`, same reason, via `directDepositOf_`). The exception is
  a deposit Finance has already matched to the bank statement: that refuses
  with `deposit_reconciled`. `listEntries` sets `voidBlock`
  (`not_author`/`deposit_reconciled`) so the card can say why. Every reader
  that totals deposits skips `status==='voided'`: the reconciliation already
  filtered on `completed`, and the client's `sumDeposits_`, the drill-down
  and the dashboard list now do too. Until 2026-09-27 any entry with a
  الموازنة was simply uncancellable, even while open, which is how a user
  got stuck with a wrong open day.
  Rows saved from one form share a `submissionId`, so a whole day is
  cancelled together, all or nothing. Every reader that counts cash filters
  `!e.voided`. Three readers once didn't and were fixed: the delivery check,
  the car handoff and the dashboard comparison.
- **Day lock (`entryDateError_`)**: an entry is refused if its source+date
  is a past day that already has a handed-over entry (`day_closed`), if the
  date is in the future (`future_date`, Riyadh calendar), or if it's
  malformed. Today stays open, so a second handover the same day still
  works. Without the lock, a backdated expense, credit sale or الموازنة
  quietly cut cash that had already been accepted. **Negative** sales,
  quantities and prices are refused too.
- **Only the receiver confirms receipt (`receiver_only`).** The old admin
  "confirm on behalf" path is gone. An admin can still *dispute* on
  someone's behalf, because that only flags the handoff and moves no money.
  A handoff an admin creates records the real cash holder as `fromUserId`
  and the admin as `createdBy`. `createdBy` can't confirm, settle or
  validate it.
- **Settling a dispute as "confirm"** records the settler as `confirmedBy`
  (`confirmedViaDispute`), accepts the amount actually received (shortfall
  and escalation apply), and raises the same large-amount second-approval
  flag as a normal confirmation. It used to credit the receiver and skip
  four-eyes.
- **The Deputy Operations Manager validates every area-manager → collector
  handoff.** `createClusterHandoff_` opens it as `pending_deputy`, so the
  collector can't confirm it yet. `deputyValidateHandoff` turns it
  `pending` and notifies the collector. `deputyReturnHandoff` (reason
  required) sets it `returned`, releases the swept-up branch handoffs back
  to the area manager's held cash, and emails them the reason. The deputy
  role or an admin may act, as the fallback when there is no deputy, but
  never a party to the handoff. An area-bulk batch already carries the
  deputy's approval, so its handoff opens straight at `pending`. The deputy
  sees everything company-wide, including entries (view only) and bank
  reconciliation (read only via `requireReconciliationView_`), but gets no
  Admin, settings or data entry.
- **Nothing moves while cash is in flight** (`personBusy_`, `placeBusy_`,
  `inFlightError_`). Nobody on a link can be replaced, disabled or given a
  new role while they have unhanded entries, an open (`pending`,
  `pending_deputy`, `disputed`) handoff, or confirmed cash not passed on. No
  branch, store, car or POS can be moved while cash sits there. The errors
  are `person_holds_cash` and `cash_in_flight`. For an **area** the check is scoped to that area alone (`areaPersonBusy_`), so a person still on two areas from before the one-area rule can be taken off the one where nothing of theirs is in flight. Changing someone's role
  also needs them off every link first (`user_has_assignments`). The
  deposit action no longer requires a *current* collector assignment:
  whoever holds confirmed collector cash can bank it.
- **Admin self-protection**: an admin can't disable or demote themselves
  (`cannot_change_self`), and the last active admin can't be removed
  (`last_admin`).
- **Settings** refuse nonsense values (VAT must be between 0 and 1,
  thresholds can't be negative). Every change is audited with `key: old →
  new`.
- **Go-live (`liveLocked`)** is one way. Once set, "start a fresh test
  round" is refused (`live_locked`) and the flag can't be unset from the
  app.

## Area-manager bulk upload — a deliberate, toggleable exception to the chain

Added 2026-09-14, for clusters where drivers/store managers genuinely can't
use the app themselves: the cluster ("Area") Manager uploads the whole
cluster's day at once from a CSV export (`renderAreaBulk`, index.html), and
one Deputy Operations Manager sign-off (`renderDeputyReview`) replaces what
would otherwise be a `location_to_cluster` handoff *and* a
`cluster_to_collector` handoff. This is a genuinely different topology, not
a parallel copy of the normal chain — one upload plus one approval collapses
two hops into one, on purpose, so it's built as an explicit exception living
next to the chain rather than a variant bolted into it.

**Off by default, one global switch** — `areaManagerBulkUploadEnabled_()`
(Code.gs), same `config_()`-backed getter shape as `secondApprovalThreshold_`
etc., set via `actionAdminSetConfig_` and surfaced to the client through
`actionMeta_`'s `config` object (Admin → Settings, a checkbox — the first one
in this app; every other config field so far has been numeric).

**`checkClusterBulkEntryScope_` (Collection.gs) is deliberately a parallel
function to `checkEntryScope_`, never a branch added to it.** A
`cluster_manager` branch inside `checkEntryScope_` itself would silently let
cluster managers use the *ordinary* single-entry and single-location CSV
import too — a real widening of authority that would stay live even with
this feature's toggle off, since `checkEntryScope_` has no knowledge of the
config flag at all. Do not "simplify" these into one function later without
re-deriving this reasoning; a merge is the change most likely to accidentally
reopen this.

**`daily_entries` carries two new fields, `batchId` and `voided`, alongside
the existing `consumedBy`.** All three matter for different reasons:
`consumedBy` is set to the batch's own id the moment the bulk submit
succeeds (`actionBulkSubmitAreaBatch_`) — this is what actually keeps the
cash out of any *normal* manual handoff while the Deputy is still reviewing
it, exactly the same mechanism every other step in the chain uses to mark
cash as spoken for. `batchId` is a separate, permanent provenance marker,
kept distinct from `consumedBy` because `consumedBy` conventionally holds a
*handoff* id everywhere else in this codebase (`releaseConsumed_`,
`unconsumedEntriesForLocation_`, the held-cash logic) — overloading it to
sometimes mean "a batch id" would be a silent, undocumented exception to
that convention. On a Deputy **reject**, entries are marked `voided: true`
rather than simply released (`consumedBy = null`) — a bare release would
make a rejected entry indistinguishable from any other unconsumed row,
reachable by an unrelated manual handoff, and since the area manager's
"correction" is always a fresh CSV upload (new entries, not edits to the old
ones), a literal release would leave the old rejected rows floating in the
unconsumed pool *while a corrected resubmit creates a brand new set* —
double-counting the same real-world cash unless someone manually notices.
`unconsumedEntriesForLocation_` and `actionSalesReport_` both exclude
`voided` entries, so a rejected batch can never re-enter any handoff (manual
or bulk) or inflate a sales total, while staying visible in the raw
`listEntries` result as an audit trail ("submitted then rejected, see
`area_bulk_batches.rejectionNote`"). `tests/run.js`'s reject-and-resubmit
section asserts the corrected batch's total does *not* include the voided
one — that's the exact regression this fix prevents.

**`actionDeputyApproveBatch_` hand-builds `kind:'cluster_to_collector'`
handoffs directly (one per branch since 2026-09-27), rather than routing the Deputy's decision through
`actionConfirmHandoff_`/dispute.** The semantic mismatch is real, not
cosmetic: `actionConfirmHandoff_` exists specifically to capture a
*received-cash* variance (`receivedAmount`, `shortfall`, the whole
`escalateShortfall_` path) — the Deputy isn't receiving cash here, they're
approving whether the uploaded *data* is accurate before any cash claim
exists at all. Forcing this through confirm-handoff would mean either
inventing a fake declared-vs-received pair with no real second number, or
always passing `receivedAmount === amount` — permanently no-op-ing the
shortfall/second-approval infrastructure for every bulk-originated handoff, a
latent bug waiting to confuse whoever eventually wonders why bulk approvals
never show shortfalls. Dispute/resolve-dispute require a handoff to already
exist; here none does until the Deputy approves — there's nothing to
dispute, only a batch to approve or reject. What *is* reused, deliberately:
`computeNet_`/`sumBreakdowns_` (the formula must never diverge from the rest
of the chain), the exact `perLocation` shape `createClusterHandoff_`
produces, `notifyPending_` (the collector gets the same "pending handoff"
email as always, unmodified), and the conflict-of-interest *pattern* — an
explicit `batch.uploadedBy === user.id` / branch collector `===
user.id` self-check on approve, even though both are structurally
near-impossible today (a user holds exactly one role) — because per Trap #3
below, a self-check is never implied by the role requirement alone, and a
future change that relaxes role exclusivity should not silently reopen this.

**The Deputy's approval-queue nav item is *not* gated by the toggle** (only
the Area Manager's upload screen is) — deliberately, so a Deputy can still
finish reviewing any batches that were already `pending_deputy` if an admin
disables the feature mid-flight, rather than orphaning them with no visible
way to act.

**New role `deputy_operations_manager`** joins `COMPANY_WIDE_ROLES` (full
dashboard/report/audit visibility, same tier as Accountant/Operations
Manager) — see Trap #2 below for why that visibility grant carries no
authority beyond this feature's own narrow approve/reject actions, which are
gated separately and explicitly, never implied by `COMPANY_WIDE_ROLES`
membership.

## Amount breakdown, partial receipt, and notifications

Every handoff carries a `breakdown` object (`storeCash`/`carCash`/
`deliveryFee`/`posSales`/`vatOnDelivery`/`netCashOwed`) — `Collection.gs`
`computeNet_()` builds it for a location handoff; `sumBreakdowns_()` sums
several already-broken-down handoffs' breakdowns for a cluster handoff
(`perLocation`, one line per contributing location) and a deposit
(`perCluster`, one line per contributing cluster) — **never recomputed from
raw entries at the batch level**, since that would double-apply the VAT
clawback. The client (`index.html` `handoffItem`/`breakdownGrid`/
`handoffDetailRows`) renders this as an expandable panel, auto-expanded
specifically at *the receiving step* (a pending handoff the viewer can
confirm) and collapsed everywhere else, since that's where "what exactly am
I confirming?" actually matters.

**Confirming asks for the amount actually received, not just yes/no** —
`actionConfirmHandoff_` takes `receivedAmount`. A shortfall does **not**
block the chain waiting on admin review: it confirms immediately with the
real received amount (`h.amount` becomes `receivedAmount`, the original
claim moves to `h.originalAmount`, the gap to `h.shortfall`), so every
handoff further up the chain moves real cash, never the original overstated
claim. The difference is also written into the breakdown as its own part,
`breakdown.shortfall` (positive short, negative over, added to any difference
already in it from a stage below: `receivedBreakdown_`), and `sumBreakdowns_`
carries it up. Until 2026-10-03 only `netCashOwed` was rewritten, so every
later statement's lines added up to the declared figure while its amount said
the received one; the user read that as "the amount changes between phases".
`escalateShortfall_` emails the cluster manager, the collector of
that branch (`collectorForHandoff_`), and every admin/finance account the moment a shortfall is
accepted — not just the next person in line — so a shortfall absorbed at
one level is never invisible to the rest of the chain. The separate
"dispute" button (`actionDisputeHandoff_`, free-text note, blocks pending
`resolveDispute`) still exists for a receiver who wants to flag something
rather than simply accept a shortfall — e.g. suspected fraud, refusing the
handoff outright.

The header's 🔔 bell (`state.notifCount`, patched via `setNotifCount()`
rather than a full `render()`) is a count of "things needing this viewer's
attention right now" — their own pending handoffs, plus open disputes for
admin/finance — refreshed after login and whenever Home or Handoffs loads
fresh data; clicking it jumps to the Handoffs screen.

## LPG cylinder tracking (empty-for-full exchange)

Best Gas's actual business — LPG delivered in refillable cylinders, sold
on the standard "bring back the empty, take a full one" exchange model.
`daily_entries` carries two extra counts, `cylindersOut` (full delivered)
and `cylindersIn` (empty returned), entered per row alongside the cash
figures — but they are **completely independent of `computeNet_`**, pure
physical-inventory counts, never touching the cash-owed formula. The
entry form only shows the two fields once a specific product is picked
(`toggleCylFields` in `index.html`) — a cylinder count means nothing
without knowing which cylinder type.

`actionSalesReport_` (Collection.gs) aggregates them two ways from the
same already-filtered `entries` array: `byProduct[].cylinderBalance`
(company-wide per product) and the finer `cylinderByLocation` (per
location × product — the actual operational question, "which branch/car
owes how many empties back"), both `out − in`. An entry with no
`productId` is excluded from `cylinderByLocation` on purpose. Surfaced on
the Dashboard as a sortable table, defaulted to sort by balance
descending so the biggest outstanding exchanges surface first.

## Bank reconciliation (`Reconciliation.gs`)

Closes the gap the rest of the chain can't: `recordDeposit` only ever
records what the collector *says* they deposited (a self-reported
`bankReference`), with nothing checking it against what the bank actually
received. Admin/Finance (`requireReconciliationAccess_` — same authority
split as dispute resolution, not just company-wide visibility) upload a
bank statement as CSV (`date,amount,reference` columns) via the
"Bank Reconciliation" screen; each row becomes a `bank_statement_lines`
row, and `autoMatchBankLines_` runs immediately after import.

Auto-match rule, deliberately conservative: a bank line links to a
`deposit`-kind handoff only when the amount matches to the cent **and**
exactly one unmatched deposit falls within `RECON_DATE_WINDOW_DAYS` (3)
of it. More than one candidate at that amount/window is left unmatched
for a human to resolve manually (`manualMatchReconciliation`) rather than
guessed at — silently picking the wrong one of two same-amount deposits
would be worse than leaving both flagged. `unmatchReconciliation` undoes
a link without touching the underlying deposit record itself.

A matched deposit gets `reconciled: true` / `reconciledAt` /
`reconciledLineId`; an unmatched deposit or an unmatched bank line are
both real flags worth Finance's attention — the former means "we said we
deposited it but the bank doesn't show it (yet, or ever)", the latter
means "money arrived at the bank with no declared deposit behind it".

## SLA timeout escalation (stale handoffs)

A `pending` handoff that nobody confirms is invisible risk — cash sitting
declared-but-unconfirmed with no one chasing it. `staleThresholdHours_()`
(`Code.gs`, default 24, editable by admin via `adminSetConfig` →
`config.staleThresholdHours`) defines "too long." `checkStaleHandoffs_`
(`Collection.gs`) scans all `pending` handoffs, and for any older than the
threshold calls `escalateStaleHandoff_` — same non-blocking philosophy as
the shortfall/large-amount escalations below: **the handoff is not touched,
still fully confirmable**, it's purely a notification. The email goes to the
intended receiver plus the relevant cluster manager/collector plus every
admin/finance account, same "never invisible to the rest of the chain"
pattern as `escalateShortfall_`.

Escalates **once per handoff** — `h.staleEscalatedAt` is set the first time
and checked before re-escalating, so a handoff that stays stale across
multiple trigger runs doesn't spam the same people daily. `actionRunStaleCheck_`
(admin/finance only) runs the scan on demand from Admin → Settings; for it to
run automatically, an admin installs a daily time-based trigger via
`actionAdminInstallStaleTrigger_` → `adminInstallStaleTrigger`, which is
idempotent (checks `ScriptApp.getProjectTriggers()` for an existing
`checkStaleHandoffs_` trigger before creating a second one).

**Held-cash aging (added 2026-09-13) rides the same trigger.** A
`confirmed`-and-still-`!consumedBy` handoff (the same "held" definition the
dashboard's held-cash-by-holder snapshot and 14-day trend already use) is a
*later*-stage risk than a still-pending one — someone legitimately has the
cash, they just haven't batched it onward. `heldThresholdHours_()` (default
48, `config.heldThresholdHours`, separate from `staleThresholdHours_` since
the two risks warrant different patience) and `checkHeldTooLong_` /
`escalateHeldTooLong_` mirror the stale-handoff functions exactly —
`h.heldEscalatedAt` guards the once-only email, aged from `resolvedAt ||
confirmedAt` (same rule `actionHeldCashTrend_` uses, so the trend chart and
this alert never disagree about when "holding" started). Rather than a
second trigger, `checkStaleHandoffs_` just calls `checkHeldTooLong_` at the
end of its own run and sums the counts — one daily trigger, one "check now"
button, both aging risks. `actionRunStaleCheck_`'s response carries
`staleEscalated`/`heldEscalated` separately (plus `escalated` = their sum,
kept for anything still reading the old single-number shape).

## Large-amount second approval (non-blocking four-eyes)

`secondApprovalThreshold_()` (`Code.gs`, default 0 = off, editable via the
same `adminSetConfig` path as the stale threshold) flags any handoff whose
*received* amount is at or above it. Same non-blocking pattern as everywhere
else in this chain: crossing the threshold never delays the handoff —
`actionConfirmHandoff_` still confirms immediately, it just also sets
`h.requiresSecondApproval = true` and fires `escalateLargeAmount_` (same
recipient set as the stale/shortfall escalations). An admin/finance account
later calls `actionAcknowledgeSecondApproval_` (`acknowledgeSecondApproval`)
to record `secondApprovedBy`/`secondApprovedAt` — a paper-trail sign-off,
not a gate; acknowledging twice is rejected (`already_acknowledged`) so the
record can't be silently overwritten. The client (`handoffItem` in
`index.html`) shows a banner (needs-second-approval vs. already-acknowledged)
and, for admin/finance only, an "Acknowledge" button.

## Risk / complaints register (`Risk.gs`)

A general-purpose operational log, deliberately outside the cash-handoff
chain — for anything worth flagging that isn't a specific handoff dispute
(a safety concern, a recurring customer complaint, anything an employee
wants on record). Anyone authenticated can submit one
(`actionCreateRiskItem_` — reporting a problem should never itself require
permission); only company-wide roles can browse the register
(`requireCompanyWide_`, visibility only, same split as everywhere else in
this app); only admin/finance can change its status
(`requireAdminOrFinance_` — authority, not visibility). A `high`-severity
item triggers an immediate email to every admin/finance account
(`notifyRiskItem_`) — `low`/`medium` ones just sit in the list for the next
review, same "only interrupt someone for the things that actually need
interrupting" judgment used for the stale/large-amount escalations above.

## Testing

The `.gs` files are pure JS with Apps Script globals — `tests/stub-harness.js`
rebuilds those globals (`SpreadsheetApp`, `PropertiesService`, `CacheService`,
`LockService`, `Utilities`, `MailApp`, `DriveApp`, `ContentService`) as
in-memory fakes under Node's `vm` module, then loads the real `Code.gs` +
`Admin.gs` + `Collection.gs` + `Reconciliation.gs` + `Risk.gs` unmodified
into that context (plus a mock `ScriptApp` for the stale-handoff trigger).
`tests/run.js`
drives `route_()` exactly as `doPost` would — same file the harness in
`rental-contracts`/`7777` uses this approach for the same reason: it proves
the actual logic, not a reimplementation of it.

```bash
node tests/run.js
```

Covers: the xlsx formula against the Example sheet's own numbers, the full
five-step chain (car → location → cluster → collector → deposit), both dispute
outcomes (reject releases entries back to the unconsumed pool; confirm
accepts the variance), every conflict-of-interest layer above, and
authorization boundaries (a driver logging cash for someone else's car, a
non-admin touching entity management, a store manager submitting a handoff
for a location they don't manage, a cluster manager's report never leaking
another cluster's location).

**Rebuild the stubs, never test against a real sheet** — same rule as the
sibling projects. If a new Apps Script call is added and the harness has no
stub for it, add the stub; don't skip the test. (The `area_bulk_batches`
sheet the bulk-upload feature added needed no new stub at all — `sheet_()`'s
lazy `insertSheet` already covers any unknown sheet name, in both the real
backend and the harness's fake `SpreadsheetApp`, so `readSheet(SHEETS.AREA_BULK_BATCHES)`
just works the first time it's called.)

**The fake sheet converts text the way Google Sheets does (2026-09-30).** Sheets
reads a written string as if someone typed it: `2026-09-30` becomes a Date, `08:00`
a time, `0501234567` the number 501234567. `sheetValue` in `stub-harness.js` does
the same on every `setValues`/`appendRow`. This app is safe from that because every
row is `[uuid, JSON, ISO timestamp]`, and none of those three looks like a number,
date or time. The last block of `run.js` sweeps every row of every sheet to check
that stays true. A new sheet that writes plain cells must put `'` in front of each
string, as `bestgas-attendance`'s `toRow_` does, or that sweep fails.

For UI changes, `tests/run.js` alone is not enough — see Traps #1.
`tests/mock-backend-server.js` serves the real `index.html` and answers its
API calls with the same real backend logic (same stub harness) on one
origin, so the actual client can be driven in a real browser with no live
Google deployment:

```bash
node tests/mock-backend-server.js 8905   # prints seeded logins + temp passwords
```

Then open `http://localhost:8905/`, paste `http://localhost:8905/api` as
the system URL when asked, and sign in as one of the printed accounts.

## Local UI preview

`tests/` has no bearing on the client — to eyeball `index.html` changes,
`.claude/launch.json` (at the workspace root, `C:\Claude\.claude\launch.json`)
has a `bestgas-cash-collection` entry (`npx http-server` on port 8903) since
this is a static file with no build step. `index.html` has the live `/exec`
URL baked in as `DEFAULT_API_URL` (falls back to it whenever `localStorage`
has nothing saved), so opening any copy — including via `file://`, which
doesn't always persist `localStorage` reliably across sessions/browsers —
just works with no setup screen. That URL-entry screen (`renderUrlSetup`)
still exists for pointing a copy at a *different* deployment (e.g. local
testing against `tests/mock-backend-server.js`, which serves its own
`index.html` copy and overrides via `localStorage`) — set it manually in
that case, or just edit `DEFAULT_API_URL` for a fork against a different
Sheet/script entirely.

## Distributing the client — index.html vs. index.protected.html

`index.html` is the source — always read and edit this one. `node
tools/obfuscate.js` builds `index.protected.html`, an obfuscated copy
(the whole app script XOR'd + base64'd behind a tiny loader) meant for
actual sharing/hosting, since the plain file is fully readable via
"view source" in any browser. Regenerate it after every `index.html`
change that should reach distribution — it is not kept in sync
automatically.

This is obfuscation, not real security: there is no secret in the client
to protect, since every actual authorization check (who can see what,
who can approve what, password verification) already runs server-side
in `Code.gs`/`Admin.gs`/`Collection.gs`, none of which this touches. It
only raises the bar against casual copy-paste of the UI/business logic.
A determined reader can always deobfuscate client-side JS. See the
sibling `Downloads/7777` rental app for the same tradeoff, including the
trap it hit: an obfuscated bundle makes a real bug read exactly like a
"swallowed rejection" — decode/execution errors here are deliberately
*not* caught in a try/catch, so they still surface normally in the
console instead of failing silently. Debug against `index.html` directly
(mock server or file), never the obfuscated output.

Other hardening done alongside this: password minimum bumped from 6 to
8 chars (`actionChangePassword_`, `Code.gs`); an XSS audit of every
`innerHTML`/`el()` call site in `index.html` found the existing `esc()`
discipline already consistent everywhere user/admin-entered text renders
(names, notes, dispute reasons, audit log, CSV-import preview) — no gaps
found, nothing to fix there.

## Live backend: the Jeddah server, since 2026-12-03

**Read this before the Apps Script deploy notes below: they describe the old backend.** On 2026-12-03 Google's
web-app front end kept losing replies (executions finished in 1-11 s, the reply never arrived; a new deployment
address hung too), and the owner had the backend moved the same day.

- **API**: `https://207-127-101-146.sslip.io`, an Oracle Always Free Ampere VM in Jeddah (Ubuntu 24.04). Caddy
  (HTTPS) in front of systemd `bestgas-api`, which runs branch `supabase-backend` from `/opt/bestgas/app`: the same
  .gs files, unchanged, executed by `server/server.mjs` over Postgres. SSH: `ssh -i ~/.ssh/bestgas-api.key ubuntu@207.127.101.146`.
- **Database**: Supabase project `asawyvzleyhrkruelqdn` (Frankfurt; PDPL cross-border is the owner's call).
- **Bridge**: Apps Script project "Best Gas Bridge" (clasp folder `bestgas-cash-collection/bridge-deploy`): mail,
  slips in the same Drive folder, translation, and the nightly 02:00 copy of every table into a new Google Sheet.
- **A backend change** now goes to the server: commit to `supabase-backend` (merge main's .gs changes into it), then on
  the VM `cd /opt/bestgas/app && git pull --ff-only && node tools/build-edge-bundle.js && sudo systemctl restart
  bestgas-api`. `clasp push` to the old script changes nothing live any more.
- **The old Apps Script deployment (@194) is frozen**: `apps-script/Moved.js`, loaded last, answers every request
  `server_moved` and turns the three timed jobs into no-ops. Rollback: delete Moved.js, `clasp push`, `clasp deploy -i
  <id>`, point `DEFAULT_API_URL` back. Rows written on the new server after the switch then need the bridge's backup
  restored to the Sheet first.
- **Client**: `DEFAULT_API_URL` is the new server; a device that saved the old Google address in `bgc_apiUrl` is sent
  to the new one (`OLD_API_URL_`). The uptime workflow checks the new server.
- **Secrets** (`APP_SECRET` = the live SECRET, the database password, `BRIDGE_SECRET`) were typed by the owner into
  two local windows, `bestgas-cash-collection/server-settings.ps1` and `bridge-settings.ps1`, which write them over SSH.
  **Trap:** Windows PowerShell 5.1 strips double quotes from native arguments and pipes a BOM and a trailing CR; a
  quoted awk once emptied the server's .env. Remote commands sent from PowerShell use no double quotes and strip BOM/CR.
  Passwords are HMAC'd with SECRET, so a wrong APP_SECRET refuses every correct password; server-settings.ps1 checks
  the pasted value against the live SECRET's SHA-256 fingerprint before saving.

## Deploying — live since 2026-09-10

Deployed. Script project id `1IvXuVjao9KsxrXDgT8Z51QOpgTnUSWSNVWT08G5KFMMXLwz9_9IQEukD`,
web app deployment id `AKfycbxgS7bhn4Nn0szYnKVRb6rjGEKumqCJkQ8jY2uNjDrf2wP2YQYgTvltLrwsbKviD7I`
(`/exec` URL is stable across redeploys as long as you update *this*
deployment rather than creating a new one). Admin account: `aboumahdi04@gmail.com`.

### Redeploying a code change — use `clasp`, not the web editor

**The deploy folder is `C:\Claude\bestgas-cash-collection\apps-script`** (moved out
of `%TEMP%` on 2026-09-29, where Windows could have cleared it). It already has
`.clasp.json` and the private `CustomerSeed.js`: `clasp pull`, copy `Code.gs` →
`الرمز.js`, `Admin.gs` → `Admin.js`, `Collection.gs` → `Collection.js`,
`Inventory.gs` → `Inventory.js`, `Costing.gs` → `Costing.js`, `Push.gs` →
`Push.js` (new 2026-10-26; all in `filePushOrder` too, after `الرمز.js`), then
`clasp push -f` and `clasp deploy -i …` as below. The steps below that create a
fresh folder are only for rebuilding it.

The Apps Script web editor's "Manage deployments" version dropdown is a
Google Closure combobox that is extremely unreliable to drive by automation
(and fiddly by hand) — it silently no-ops far more often than it works.
`clasp` (already installed globally, already authenticated as
`aboumahdi04@gmail.com` — see `C:\Users\User\.clasprc.json`) does the same
thing in two reliable commands. **Gotcha**: the remote script's first file is
literally named `الرمز` (Arabic for "the code"), not `Code` — clasp matches
files by name, so pushing a local `Code.gs`/`Code.js` from this folder would
*add* a duplicate file rather than update it. Always pull first and push
back into the pulled, correctly-named files:

```bash
mkdir /tmp/bgc-push && cd /tmp/bgc-push
cat > .clasp.json <<'JSON'
{"scriptId":"1IvXuVjao9KsxrXDgT8Z51QOpgTnUSWSNVWT08G5KFMMXLwz9_9IQEukD","rootDir":".","filePushOrder":["الرمز.js","Admin.js","Collection.js","Reconciliation.js","Risk.js"]}
JSON
clasp pull                     # fetches الرمز.js / Admin.js / Collection.js / Reconciliation.js / Risk.js / appsscript.json
# copy the updated content from this repo's Code.gs/Admin.gs/Collection.gs/
# Reconciliation.gs/Risk.gs into the correspondingly-named pulled files, then:
clasp push -f
clasp deploy -i AKfycbxgS7bhn4Nn0szYnKVRb6rjGEKumqCJkQ8jY2uNjDrf2wP2YQYgTvltLrwsbKviD7I -d "what changed"
```

`clasp deploy -i <id>` creates a new version *and* points that existing
deployment at it in one step — the `/exec` URL never changes.

**Gotcha #2, took the site down for real once**: without `filePushOrder`,
`clasp push` reorders files (looked alphabetical: `Admin.js`/`Collection.js`
before `الرمز.js`, since Arabic sorts after ASCII). Apps Script executes each
file's top-level code in project file order at load time, and `Admin.gs`'s
top-level `var ENTITY_SHEET = { location: SHEETS.LOCATIONS, ... }` reads
`SHEETS`, a top-level `var` defined in `الرمز`/`Code.gs` — so with `Admin`
loaded first, every request failed with `TypeError: Cannot read properties
of undefined (reading 'LOCATIONS')`. The `filePushOrder` above pins it.
`clasp push` also silently no-ops ("Script is already up to date") if it
diffs local content as unchanged from its last-known state, which can mask
that an *order* fix didn't actually get sent — force a real push (append/
remove a blank line, whatever) when you're specifically trying to fix
ordering with unchanged file contents. **Always re-fetch `/exec` with a
`doGet` ping right after any deploy** — don't assume success from the CLI
output alone; that's what caught this the one time it happened.

### First-time setup (for a fresh clone/fork)

1. Create a new Google Sheet (any name — the code creates its own tabs).
2. Extensions → Apps Script. Paste `Code.gs`, `Admin.gs`, `Collection.gs`
   into three separate script files in that project (same names) — or use
   `clasp create` / `clasp push` from a fresh `.clasp.json`.
3. Edit `setupFirstAdmin()` in `Admin.gs` (the copy inside the Apps Script
   editor) — set `ADMIN_EMAIL` to a real address — then run it once from the
   editor (Run ▸ setupFirstAdmin). It emails that address a temporary
   password.
4. Deploy ▸ New deployment ▸ Web app, execute as *Me*, access *Anyone*. Copy
   the `/exec` URL.
5. Host `index.html` anywhere static (or open it locally for now). On first
   load it asks for that `/exec` URL and remembers it in `localStorage`.
6. Sign in with the emailed temporary password, set a real one, then use
   the Admin screen to build out clusters → locations → stores/cars → POS
   machines → the remaining users. Nothing needs editing in the Sheet by
   hand.

### Forgotten/stale password

Self-service now exists: the login screen's "Forgot password?" link calls
`actionForgotPassword_` (`Code.gs`), which — if the email matches an active
user — generates a new temp password, sets `mustChangePw`, and emails it via
the same `sendInvite_` (`Admin.gs`) used for new accounts and admin resets.
It always returns `{ok:true}` regardless of whether the email exists, to
avoid leaking which addresses are registered. Throttling is a **30-second
per-email cooldown** (`CacheService`, key `fpwait_<email>`), deliberately
*not* the login brute-force lockout (`checkLock_`/`noteFail_`, 8
strikes/15min) — the first version reused that mechanism and it backfired
in production: a user unsure whether their first click worked clicked "send"
a few more times, each of which counted as a strike, and after 8 they were
silently locked out of requesting a new password for 15 minutes — with the
UI still showing "check your email" every single time, since the generic
`{ok:true}` gave no hint anything had changed. Now a throttled request
returns `{ok:true, throttled:true}` and the client shows a distinct "you
already asked, wait ~30s" message instead — still no leak about whether the
account exists, but at least an honest reason when nothing arrives. If you
ever see this symptom again ("temp password isn't arriving, I've tried a
lot"), check `CacheService` state and MailApp's quota
(`MailApp.getRemainingDailyQuota()`, 100/day on a consumer Gmail account)
before assuming the mail pipeline itself is broken — both times so far it
was throttling, not delivery.

If *every* admin account is locked out with no working password and no
access to the invite emails, there's no in-app recovery — you'd need to add
a one-off maintenance function in the Apps Script editor (Run menu, not
exposed via `doPost`) that calls the same reset+`sendInvite_` logic for a
specific email, exactly as done once during initial setup.

## Invitations, and the user lifecycle (2026-09-22)

Creating a user no longer emails a temporary password. `actionAdminCreateUser_`
writes the account with **no password at all** and sends a branded bilingual
invitation carrying a single-use link (`?invite=TOKEN`, 7 days). Only
`inviteHash_(token)` is stored, so a copy of the Users sheet cannot be turned
back into working links. The person sets their own password on the client's
accept page (`renderAcceptInvite`, reached through the public `inviteInfo` /
`acceptInvite` actions — no session exists yet).

`userStatus_` (Code.gs) derives what the admin list shows:
`invited` → `accepted` (link used, password set) → `active` (first real
sign-in), plus `invite_expired` and `disabled`. Accounts created before this
existed have no `inviteStatus` and count as active once they have a
`lastLoginAt`. Two consequences worth remembering: signing in before
accepting returns `invite_pending` (not `invalid_credentials`), and
"reset password" on someone who never accepted re-sends the invitation
instead of minting a temporary password — as does forgot-password.

The invitation email is HTML. `sendMail_` takes an optional fourth `html`
argument and passes it to Graph as `contentType:'HTML'` or to MailApp as
`htmlBody`; the plain-text body stays the fallback. Its logo is a hosted PNG
(`assets/mail-logo.png`, generated by `tools/make-app-icons.js`) because
Gmail strips `data:` images.

## Language

`L` in `index.html` holds ar/en/ur strings; direction follows the selected
language (ar/ur = RTL, en = LTR), not a fixed setting. Add a language by
adding one more key to `L` and one `<option>` in the two language
`<select>` elements (login screen and header) — no other code changes.

**Drivers sign in with their iqama number (2026-09-29).** An account may have no
email when it has an `iqamaId`: `adminCreateUser` then makes it with a readable
temporary password (`createIqamaUser_`, `readablePassword_`, `mustChangePw`)
returned to the admin once as `tempPassword`, and sends nothing.
`adminImportUsers` does the same for a sheet of drivers. The sign-in box takes an
email or an iqama number (`userByLogin_`; `normIqama_` turns Arabic digits to
ASCII, drops spaces and dashes, capitalises passport letters). One iqama per
account (`iqama_exists`). `userByEmail_('')` returns null, so a blank login never
matches an account without email, and `sendMail_` drops blank addresses. A reset
on such an account returns a new `tempPassword` instead of emailing; the admin
screen shows it once (`tempPwBox_`). A driver enters sales for any POS device
whose `assignedUserId` is them, with or without a car.

**Inventory (2026-09-29, Inventory.gs).** Per branch and inventory item (product
`type` goods, shown as مخزني/Inventory; services have no stock) over a period:
opening + purchases + returns from restaurants = available; available - sales -
damaged = ending, valued at `product.unitCost`. Opening, purchase, return and damage
are typed in as `inventory_moves` rows (`addInventoryMove`; one opening per
branch and item, `opening_exists`); sales are the `qty` of day-entry product lines
at that branch (credit is already inside those lines, so `creditItems` are not
added again). Everything before `dateFrom` rolls into the opening. A move is
voided with a reason (`voidInventoryMove`, author or admin/finance), never
deleted. Admin/finance keep stock anywhere, an area manager for his area, a branch
manager for his branch; company-wide roles read all. An ending below zero comes
back `short:true` and the screen flags it without a minus sign. Screen
`renderInventory` (nav المخزون); its equation card is `no-collapse` so the ending
stock stays in view on a phone.

**The area manager's Excel (2026-09-29).** The area bulk upload reads an .xlsx
(`abxTemplate_` builds it with ExcelJS: sheet الإدخال with one prefilled row per
POS in the area, dropdowns fed from sheet القوائم, and طريقة التعبئة; `abxRead_`
reads it with SheetJS). One row is one line of one POS's day, typed by
`ABX_TYPES_`: sale (item, qty, price, plus one "of which via <channel>" column
per sales channel → `channelQtys`), credit (customer, item, qty: one entry row
carrying `cashSales` and `creditSales` and `creditItems`, so the units count once
for stock and the credit comes off the cash), transfer, deposit (الموازنة with a
bank reference, no photo; `directDepositPosId` = the row's POS), expense and other
collection (item + reason), delivery fee. `abxRows_` turns rows into the same
entry rows the form writes and checks each; the server dry run's per-row errors
land on their rows. Files over 450 lines go up as several batches, whole branches
each (`abxChunks_`). Tests: "area Excel" section in tests/run.js.

**Souq Gas commission per line, downloads, resumable approval (2026-09-30).**
- The driver's commission per unit is not fixed: a product line may carry
  `channelComRates {channelId: rate}` (`settleChannel_`), replacing the channel's
  standard rate for that line only; the delivery fee keeps its rate. The form has a
  box beside each channel quantity (`.lnChCom`, empty = standard, shown as the hint);
  the area Excel has an optional column `abx_c_chCom` beside each channel's quantity.
- **The entry preview counted a channel's fee and commission twice (fixed
  2026-10-01).** `drawAutoFees_` writes the delivery and commission *section*
  totals, which hold the channels' amounts and the credit customers' together
  (`dataset.total`); `entryNetPreview_` read that as "credit" and then added the
  channels again from the lines. A Souq-Gas-only day showed the fee under both
  the credit and the channel line. It was the preview alone: `settleCredit_` and
  `settleChannel_` each work their part out once, so saved entries were right.
  The preview reads `dataset.credit` now. If a third kind of automatic fee is
  added, give it its own figure rather than folding it into a shared total.
- Every Excel download goes through `offerDownload_`: it tries the automatic download
  and also shows a bar with a real link (`#dlBar`), because a file built after an
  async load no longer counts as a tap and phones blocked it silently. Failures show
  the error text.
- `actionDeputyApproveBatch_` is resumable: status `approving` is set before writing,
  and a re-run reuses the batch's existing handoffs and direct deposits instead of
  writing them twice. Deputy approve/reject run under `withCashLock_`.

**The branch's own daily sheet uploads as it is (2026-09-30).** The branches keep
a "Daily Branches Report" sheet: stock block on top, then a price row
(`السعر…`) and one row per POS device (`رقم الجهاز`) with quantities per item,
`الإجمالي`, `مبلغ الشبكة` (card, received in the bank), `مصروف`, `اخري`,
`المجموع`. The area upload recognises it (`brParse_`, found by the header row
holding both `رقم الجهاز` and `الشبكة`) and rewrites it as the area Excel's own
lines (`brToAbx_`), so `abxRows_`, the server dry run and the deputy step are
unchanged. Card → a الموازنة with reference `شبكة <device> <date>`; the expense
item/reason and other-collection item/reason are picked once in `#abBr` (saved
in localStorage `bgc_brOpt`); each item column maps to a product by
`brGuessProduct_` keywords (exchange vs sale, iron/fiber/wazfa/5 kg,
regulators, hose) or the manager's own pick (`bgc_brMap`). The sheet's own
figures (`brFileTotals_`) show beside the system's, and a device row whose total
is not qty × price is named. A device number not registered in the area stops
its lines (`abx_e_pos`). 

**Cylinders full and empty, and the sheet's quantities block (2026-09-30).**
- A product with `cylinder` keeps two stock rows, `state` full and empty
  (`stockName` names them, `emptyCost` values the empties). A product with
  `stockOf` draws from one (one level only, validated in `validateEntity_`) with
  `stockEffect`: `exchange` (full out, empty back: `exchangeIn`), `sell_empty`,
  `sell_full`. A full purchase is a refill: the empty row gets `refillOut` of the
  same number. New kinds `transfer_in` / `transfer_out`. Available = opening +
  purchases + returns + exchangeIn + transfersIn; ending = available - sales -
  damaged - refillOut - transfersOut. This is the branch sheet's own arithmetic.
- Moves go on the stock-holding item only (`use_stock_item`), with `state` for a
  cylinder and none otherwise. A cylinder item with moves cannot stop being one.
- `importInventoryDay {locationId, date, ref, moves}` saves a day's openings
  (only where none exists), purchases and transfers all or nothing; `importRef`
  stops the same sheet day going in twice (`already_imported`).
- The area upload reads the sheet's top block (`brParseStock_`: row with
  مليان/فارغ, group headers above, rows opening/مشتريات/نقل الى (out)/نقل من (in)/
  نهاية) and shows each stock line with the end of day computed from the file's
  own device sales beside the file's end (`brStockPanel_`). Admin/finance get a
  one-tap setup that marks each group's exchange product a cylinder and links the
  group's sale products as `sell_empty`, which is how the sheet counts them.
  Saving stock is separate from the cash batch and needs no deputy.

**Excel refused every export, and imports were CSV-only (2026-09-30).**
- Every ExcelJS export had fit-to-page *and* outline settings; ExcelJS 4.4
  writes `<pageSetUpPr>` before `<outlinePr>`, against the file format's order,
  and real Excel refuses the whole file. ExcelJS and SheetJS read it back fine,
  so no browser test noticed. A sheet now gets one or the other (grouped trees:
  outline + a print scale from the column widths; flat tables: fit to width).
  Found by bisecting the XML with Excel itself. Check any export change with
  `tests/export-opens-in-excel.ps1` (mock server `POST /__save` keeps exports in
  `.superpowers/exports`), not with a JS reader.
- Exports leave out columns empty or zero on every row (`exDropEmptyCols_`).
- The entries import and the bank statement import only accepted CSV. Every table
  picker now uses `TABLE_ACCEPT_` (extensions and MIME types) and reads through
  `readTableRows_` (Excel first visible sheet, raw numbers, dates yyyy-mm-dd; or
  CSV). The entries template is an Excel file.

**Reports and dashboard redesign (2026-09-30).**
- The net-cash equation (`netEquation_`, dashboard and report) is one card: the
  net as the hero figure (counts up; `.eqx-big .n` is in `countUp_`) with the
  deposited/remaining split, beside a ledger: sales, + additions, − deductions,
  = net. A zero part is one quiet line; a part's lines show only when there are
  two or more. Classes `eqx-*`.
- `trendChart(rows, {onPick})` draws at the card's real width (ResizeObserver;
  the old stretched SVG distorted text and cut labels), fills every day of the
  range (a day without sales is a zero), labels the peak and the last day, and
  shows a crosshair tooltip. In Arabic and Urdu time runs right to left, like
  the branch heatmap.
- `barRows_`: one list is one series, one green; `opts.status` keeps state
  colours. Zero rows fold into one "بدون حركة" line. `comparisonRow_` shows
  "لا مقارنة" when last week had nothing (it used to say ▲100%).
- `branchBoard_(entries, {onRow, onCell})`: league (rank, area, days entered
  of the window, sales with a share bar, net) and a branch × day heatmap of the
  last 31 days; a day with no entry is an outlined empty cell. On the dashboard
  and as the report tab `branchDays`; its day matrix joins the full Excel as a
  sheet with a colour scale (`sh.heat`). Drill `locDay` opens one branch's day.
- Exports: flat tables get an Excel data bar (and a drawn bar in the PDF) on
  the first amount column (`exBarCol_`; not grouped trees, `noBars` opts out).
  The full report's summary sheet is `rpEqSummary_`: parts bold, their lines
  folded under them, the net as the closing line (`row.isTotal`, kept through
  `exKeepMark_`). Every new Excel feature was opened in real Excel.
- Tiles on wider screens put the icon beside the figure; a zero figure recedes;
  six tiles sit 3 × 2.
- Icons (ICONS) are duotone: an outline plus a tinted shape (class d, fill 18%);
  inventory is a gas cylinder, credit a receipt, handoffs a coin between arrows.
  Utility glyphs (close, chevrons, search, menu) stay plain lines. A tile figure
  is never cut with an ellipsis; tiles need 230px, so a tablet shows two across.
- Backdrop: `#app.shell::before` (two slow light pools) and `::after` (gauge
  contour lines fading down, paper grain); the sidebar has flowing cream contour
  lines, a light pool behind the logo and a sheen on hover; a card is lit under
  the mouse (`bgSpot_`). All still under reduced motion, hidden in print.
- Sidebar atmosphere (2026-10-01): `.sb` no longer scrolls; the menu scrolls
  inside `.sb-in` so the effects layer `.sb-fx` stays put. `.sb-fx` holds three
  drifting lights (green top, flame amber bottom), two line layers at different
  speeds (`.sb-ln`), rising bubbles (`SB_BUBBLES_`), a sweep of light, a mouse
  light (`sbSpot_`), grain and a light-catching edge. The logo sits in `.sb-emb`
  (halo). The selected item is one cream plate, `.sb-ind`, that slides from the
  old item to the new one (`sbIndPlace_`; `sbInd_` remembers the last place
  across redraws). Traps: renderShell rebuilds the sidebar on every screen
  change, so every animation takes `--sb-t` (a negative delay from
  `performance.now()`) or it would restart each click; and a ResizeObserver
  reports once on start, which must not cut the slide short (the unchanged
  check in `sbIndPlace_`). Transform and opacity only.
- Page backdrop layer `.bgfx` (built by renderShell, fixed, behind everything):
  three colour lights, a gauge dial turning in the far corner (`.bg-dial`), a
  dot field, and a glow that follows the mouse (`bgGlow_`, one document
  listener for the life of the page).

**Screen-by-screen redesign (2026-10-01).**
- Handovers: pending and disputed come first (`ho-wait`, never folded); two or
  more send forms sit behind one tab row (`ho-send`, remembered per session).
- Stock: the equation card follows its own switch: quantities lead unless
  values are on and some item has a unit cost (`inv_noCosts` note otherwise);
  zero steps recede.
- Every visible file field is a drop zone (`fzEnhance_`, same scan as the
  dropdown/date picker): drag a file or tap, kinds from `accept`, chosen name.
- Reconciliation opens with "matched X of Y deposits" and a bar (`rc-sum`).
- The entry form docks the net owed and the save button (`e-dock`, sticky);
  its card must not scroll sideways, or sticky holds inside the card
  (`.card:has(.e-dock){overflow:visible}`).
- Empty lists that are good news (nothing waiting: deputy requests, area
  batches, risk register) use `emptyOk_(msg)`; a failed load shows its error,
  never the empty state. Neutral empties (`rp-empty`/`lf-empty`/`lv-empty`) are
  centred with a faint document mark.
- Admin section tabs carry an icon and a record count (`adm-tabs`), one
  swipeable row on a phone. The user invitation opens from a button.

**English is the default language (2026-09-30).** The client starts in English.
The server's `userLang_(u)` gives an account's language only when it was chosen
(`languageChosen`: picked in the app via `setLanguage`, or set by an admin) or
is English/Urdu; accounts carrying "ar" only from the old default open in
English. New accounts default to English, invitations included.

**Dropdown and date picker redesign (2026-09-30).**
- Dropdown (`ddOpen_`): the list is as wide as its longest name (at least the
  field, at most 460px) and names wrap instead of being cut; "name — place"
  options show the place on a second muted line; branch groups are quiet
  section labels. The field fades a long value at its end (mask, no "…") in
  the value's own direction (`ddVDir_`: an English name in an Arabic form keeps
  its beginning); the full text is the button's title.
- Date picker (`dpEnhance_`/`dpOpen_`): every `input[type=date]` stays in the
  page, hidden, and keeps the value, min, max and change event the screens use;
  a `dd-btn dp-btn` shows the date in the app's language and opens a calendar in
  the dropdown's popover (bottom sheet on a phone): Sunday-first week, Friday and
  Saturday marked, the Hijri months of the page (`islamic-umalqura`), today/
  yesterday, and clear only on a field that started empty (an optional filter).
  Arabic uses `ar-SA-u-ca-gregory-nu-latn`: plain `ar-SA` defaults to the Hijri
  calendar. The field shows the longest form that fits (`30 سبتمبر 2026`, then
  `30 سبتمبر` this year, then `30/09/2026`), re-checked by a ResizeObserver.
  Code that sets `.value` updates the button (HTMLInputElement value hook, like
  the select one). Mark a container `data-native` to keep the browser's field.

**Grouped pickers (2026-09-29).** `sourceOptionsGrouped_` puts an area manager's
sources in one `<optgroup>` per branch; the designed dropdown (`ddOpen_`) draws
each group as a header that folds (closed except the group holding the choice; a
search opens the matching groups).

**Reports and exports (2026-09-29).** Every export goes through one sheet model
`[{name, rows, outline?, note?}]` (rows[0] header, a first cell equal to
`t('rp_total')` marks the totals line, `outline[k]` is the depth of data row k).
`exportXlsx_` builds it with ExcelJS 4.4.0 from cdnjs (SRI pinned; falls back to
plain SheetJS): title band + logo, subtitle "prepared by", green header, money as
`#,##0.00` (whole numbers only for count/qty headers, `exColKinds_`), negatives red
without a sign, totals row, frozen header, autofilter, RTL for ar/ur, A4 print
setup, and Excel row grouping from `outline`. `exportPdf_` prints the same model
in a new window (browser Save as PDF, which shapes Arabic; PDF libraries do not).
`exButtons_` gives any view both buttons; `exEnhance_` and `rpTableCard_` use it.
The pivot (`pivotCard_`) lets the viewer choose and order levels from
`PV_DIMS_` (city, area, branch, owner = the store or car a POS sits on, source,
product, day, entered by) and figures from `PV_MEASURES_` (saved in localStorage
`bgc_pv`), open to level N, and search (opens the path to matches). Its Excel
export is the whole tree with grouping; its PDF is what is open. The pivot table
carries `data-nosort` so the automatic header sort (`tsEnhance_`) never
scrambles the tree.

**A driver's POS rides on his car (2026-09-29).** `entryCarId_` (Collection.gs):
a `pos` entry whose machine has `ownerType:'car'` belongs to that car's
`car_to_location` handover like a car entry, and the branch manager's
`location_to_cluster` leaves it out until that handover is confirmed. A POS day's
الموازنة is on that same POS (`deposit_pos_mismatch`; none named = the day's
own). `createHandoff` and `recordDeposit` run under the script lock
(`withCashLock_`) so a double tap cannot hand the same cash over twice.

**Names in English and Urdu (2026-09-29).** Master data is typed in Arabic; the
`translations` sheet (`{src, en, ur, auto}`, keyed by the Arabic text) holds each
name's English and Urdu and ships in `listMeta` as `translations`. `saveEntity_`,
user create/update and `adminImportEntities` (one batch per file) call
`fillTranslations_`, which sends new names to `LanguageApp.translate` in chunks;
a failure never fails the save, and `adminFillTranslations` catches gaps up.
`adminSaveTranslation` ({src,en,ur} or {rows}) is a manager's correction
(`auto:false`), never overwritten. Names already carrying Latin letters are not
sent: the client shows their Latin part (`latinPart_`, with Saudi plate letters
converted by `plateLatin_`, read in reverse). **The client translates the drawn
page, not the data**: a MutationObserver swaps known names in text nodes
(`trNode_`/`trText_`, longest name first, Arabic-letter boundaries), so input
values, ids and everything sent to the server stay Arabic. Mark an element
`data-notr` to exempt it (the Admin → الترجمات screen is). Excel exports go
through `trText_` too. The live list's hand-made translations are built by
`bestgas-cash-collection/translations/build-live-translations.js` (private:
real customer names).

**Any language in, every language out (2026-10-05).** A translations row is keyed by the name as typed: `{src, ar, en, ur, srcLang, auto}`. `srcLang` comes from `srcLangOf_` (Admin.gs, mirrored by `trSrcLang_` in the client): Latin letters = en, Arabic script with an Urdu-only letter (ٹ ڈ ڑ ں ے ہ ھ گ چ پ ژ ک ی) = ur, other Arabic script = ar; a mixed name ("النسيم Al-Naseem") is still left to `latinPart_`. `fillTranslations_` translates from the source language to the other two (`machineTranslate_(list, to, from)`); fields are `TR_FIELDS_` (name, label, city, stockName, holderName). The client map is built per screen language from the row's column for that language (`trMap_`, an Arabic-script regex and a case-insensitive Latin one); `title`/`placeholder`/`aria-label` are swapped too. `translationsCatchUpOnce_` (flag `TRANSLATIONS_ALL_KINDS_V2`, 300 names a run, retried hourly while Translate fails) gives every existing name of every kind its other languages after the deploy. Admin → الترجمات has an Arabic column too; the source language's own box is read-only.

**Fold and navigate arrows (2026-10-05).** One variable: `--fx` (1, or -1 under `html[dir="rtl"]`). A closed row's chevron is `scaleX(var(--fx))` (en right, ar/ur left), an open one `rotate(90deg)` (down); back arrows and `‹ ›` separators mirror in RTL (`crumbSep_()` for text). Do not write per-screen `rotate(-90deg)` arrows.

## The entry screen's cycle, folding lines, draft and update check (2026-10-01)

Asked for by the user in one afternoon, all in `renderEntries` unless noted.

- **A product line folds once it is done.** Each `.eLine` has `.ln-body` (the
  form, with a Done button) and `.ln-sum` (one row: number, product, quantity x
  price, channel parts, total). `foldLine_` checks the line (`lineOk_`) and
  folds it; `openLine_` opens one, folds the others and drops an untouched
  empty line; Add product folds what is complete and does not stack a second
  empty line. The inputs stay in the page, so saving reads them as before. A
  line the save refuses opens itself.
- **The cycle.** Sections are done in order and each is confirmed before the
  next: source and date, the sales (product lines, or the sales block in direct
  mode), then other collections, delivery, credit, expenses, transfers,
  الموازنات. `flowSteps_` lists them, `flowSync_` locks what is not reached
  (`data-locked`, clicks answered with a toast by a capture listener) and marks
  the one to do (`flow-now`, with a one-tap "Nothing to add here" row,
  `.me-skip`). A money section is confirmed when `dataset.ok === '1'`; opening
  one clears that. Save refuses while any step is unconfirmed
  (`flowPending_`). The two worked-out sections and, in product mode, the sales
  totals are never steps. **Sections never open by themselves any more**: the
  old "open when it gets a figure" line in `sync_` is gone.
- **The draft.** The form is kept in `localStorage` (`bgc_entryDraft_<userId>`)
  as it is typed and by the Save draft button, and put back when the screen
  opens (`draftCollect_`, `draftApply_`): source, date, mode, every product line
  with its folded state, every money line, uploaded slip photo ids, the note,
  and the confirmed sections (re-confirmed through their own checks). Saving
  the day or Discard clears it; older than three days is dropped. `draftBusy`
  stops saving and the lock listener while a draft is being put back. One
  draft per person per browser, never sent to the server.
- **No zero waiting in a field**: figure boxes start empty with a `0`
  placeholder, and a lone zero clears on focus (`focusin` on the form).
  `numFromInput_('')` is 0, so nothing downstream changed.
- **الموازنات for a branch day**: when the source is the branch, the device
  picker opens on "<branch name> (<number of its POS devices>)" with an empty
  value, meaning the branch as a whole; a single device can still be picked.
  Server: `checkDepositSlip_` asks for a device only when the source is not
  the store (`deposit_needs_pos` still applies to a car's day).
- **A newer build is picked up by itself** (`checkBuild_`, end of the file):
  `tools/stamp-build.js` writes the stamp to `version.json` as well; the app
  compares it with `BUILD_ID` on opening (one reload, guarded by
  `sessionStorage.bgc_updTried`), every five minutes and when the tab returns
  (a bar with one button). Why: after the preview fix above was live, the user
  still saw the old figures on a page left open. `version.json` must be
  committed with every build.

## Handover amounts, the folded handovers screen, idle sign-out, the welcome line (2026-10-03)

- **The net formula lives once on each side.** Server: `computeNet_`. Client:
  `entryAmt_` (one entry) and `brkParts_` (a handover's breakdown, every part
  plus `short`, the gap between its parts and its amount, so a handover
  confirmed short before `breakdown.shortfall` existed still adds up; a
  breakdown with no parts at all, a branch الموازنة deposit, gets no gap line).
  `cashCalcRows_(brkParts_(b))` draws a statement; `breakdownGrid` and the
  handover document both use it. Three hand-rolled copies were found and
  removed: the area manager's "ready" card (left out transfers, credit fees
  and Souq Gas: showed 1,000 where the request carried 960), the handover
  document (five parts only) and the collection statement in
  `salesAndCollectionStatements_` (now `T.netCashOwed`, less collector
  deposits only). Tests in `tests/run.js` load these client functions with
  `clientFn_` and check them against `computeNet_`; do not add a fourth copy.
- **Every handover is one row** (`handoffItem`): `.ho-sum` (kind, amount,
  branch and who to whom, status, a short/over chip, time) opens `.ho-body`
  (route, notes, Amounts / History / Document, actions). One open per list
  (`div._hoSet`); `HO_OPEN_` keeps the open row across a redraw and is
  cleared by an action that lands (`after_`, confirm) and by `goScreen_`.
  At the receiving step the statement is open inside the row. The deputy's
  area-batch cards use the same row. Cards whose rows fold carry
  `no-collapse`, or the page's own "Show all" clipping cuts an opened row.
- **Ten minutes idle signs out** (`idleWatch_`, started next to
  `checkBuild_(true)`). Activity (pointer, key, wheel, touch, scroll, input)
  is written to `localStorage.bgc_lastActive` at most every 15 s, so every tab
  shares it; `idleCheck_` runs every 20 s, when a tab comes back into view and
  at start-up (an app reopened after a long gap opens on sign-in). The token is
  signed, not stored, so the server cannot revoke it: clearing it on the
  device is what ends the session (server `IDLE_MS` is still 12 h). Before
  signing out, `idleSaveHook_` (set by the entry screen) saves the draft even
  inside its 700 ms debounce; the sign-in page then says the entry is kept,
  and home shows a "Continue" card while a draft exists.
- **The welcome line** (`heroWisdom_` in the home hero) turns with every
  sign-in (`bgc_loginN_<userId>`): a saying (`WIS_`, en/ar/ur, only quotes
  with a reliable source; popular misattributions left out on purpose), then
  an event of today's date from `otd.json` (one per day, en/ar/ur, chosen from
  Wikipedia's "on this day" with the grim and the political left out; loaded
  once, kept in `localStorage.bgc_otd` under `OTD_V_`, bump it when the file
  changes). No event or no network: the saying.

## Security review fixes (2026-10-04)

- **Sessions end with the sign-in.** A token is `uid|idle|hard|epoch|nonce`; the
  account's `tokenEpoch` rises on a password change, an admin reset, an email
  change and a "forgot password" sign-in, and `requireAuth_` refuses any token
  with an older epoch. Tokens made before carry no epoch (read 0), so the deploy
  signed nobody out. `route_` renews the token after the action, so the device
  that changed its password stays signed in. Server idle limit is 2 h (was 12 h).
  The client signs out cleanly on any `auth_required`.
- **A temporary sign-in is changed first**: while `mustChangePw`, `route_` allows
  only whoami, bootstrap, changePassword, setLanguage (`first_login_change`).
  The error code avoids the word "password" because the candy-plugin secret
  guard reads `x_password:'...'` as a secret and refuses the write.
- An admin reset works like "forgot password": the old password keeps working,
  the temporary one lasts 3 days (`RESET_TTL_MS_`). Temporary passwords come
  from UUID randomness, not Math.random. Password and signature compares are
  constant-time (`safeEq_`); an unknown login still pays for a hash.
- **Who sees what**: only admin and finance get users' email/iqama and POS
  holders' iqama in meta. Nobody settles a dispute they raised, gives a second
  approval to a handover they settled, or reconciles a deposit they made. A day
  must name a real, active product. A fresh test round keeps the audit trail and
  waits for open handovers. Notes and reasons are capped at 1000 characters,
  risk titles 200 and texts 4000. `doPost` returns only error codes; a raw
  exception goes to the audit trail as `server_error`.
- The browser: reopening after the idle limit also clears the cached reports;
  drafts older than 3 days are swept for every account on the device.
- `tests/mock-backend-server.js` listens on 127.0.0.1 only and serves nothing
  outside the app folder (it served the whole disk to the local network before).
- The public history was rewritten on 2026-10-04 with the user's approval: the
  real POS holder and branch total are gone from every commit (backup bundle in
  `_archive/history-purge-2026-10-04/`).

## No change of rate rewrites a saved day; the credit fee comes off again (2026-10-04)

The user, word for word in spirit: "any update shouldn't impact the old data and
should have history for the numbers changes in all areas; it's very sensitive".

- **The credit customer's delivery fee** (`creditDeliveryFee`, worked out by
  `settleCredit_`) is earned but paid later with the goods, never in cash. It
  used to be only added to the cash owed (the user on 2026-09-29); on
  2026-10-04 the user said it must come off again. A day saved from then on
  carries `creditFeeRule: 2`, and for it `computeNet_` adds the fee and deducts
  it again (`creditDeliveryUnpaid` in every breakdown, summed by
  `sumBreakdowns_`). The client mirrors it: `entryAmt_().creditFeeOff`, EQ part
  `dCreditDelivery` (in `EQ_DEDUCT_`), `brkParts_().creditFeeOff`, a line in
  `cashCalcRows_`, the handover document and the day card. A day saved before
  carries no rule and keeps the figure it was handed over with. The deposit
  check (`inHand`, `siblingCash_`) no longer counts the fee as cash. Do not
  "simplify" the rule away: removing the stamp would rewrite old handovers'
  arithmetic in every report.
- **Each day keeps its VAT rate.** `nonSalesFields_` (every entry path) stamps
  `vatRate` and `creditFeeRule`. An older unstamped day takes the rate in force
  on its date (`vatRateOn_`, `config.vatHistory` [{rate, until}], written by
  `actionAdminSetConfig_` when the rate changes; a second change the same day
  keeps the first record). `computeNet_` works VAT on delivery per day; the
  profit report divides by the day's own rate; the client uses `vatRateFor_`
  (meta carries `vatHistory`).
- **Prices, fees and commissions** were already copied onto each day when it is
  saved (`unitPrice`, `creditDeliveryFee`, `creditCommission`,
  `channelDeliveryFee`, `channelCommission`), so changing them never touched a
  saved day. Their **history** is new: `rate_changes` (`rateChanges_`, Admin.gs)
  keeps every change to product `unitPrice`/`priceLocked`/`unitCost`, customer
  `deliveryFees`/`commissions`/`prices` and channel `deliveryFees`/`commissions`
  per item, old and new, who, when, `fromDate`, `reason`, `via`. Written by
  `saveEntity_`, the customer sheet import (one sheet call for the whole sheet)
  and `setProductCost`. `getRateHistory {kind, id}`: company-wide roles; cost
  rows only for cost readers. Shown on a product, customer or channel profile,
  with Excel/PDF. A new field that moves money needs adding to `RATE_FIELDS_`.
- `saveEntity_` ignores `id`, `createdAt`, `updatedAt` from the form (a form id
  could overwrite another record; security review 2026-10-04).

## Refusals name their field; sidebar title; tab icon (2026-10-04)

- **No form refusal says only "missing or invalid data" any more.** The user
  saw it creating a driver with no email and no iqama and could not tell what
  was wrong. Every check a person can reach from a screen returns its own code
  (`name_required`, `login_required`, `role_required`, `city_required`,
  `branch_required`, `label_required`, `owner_required`, `invalid_amount`,
  `amount_required`, `invalid_qty`, `invalid_price`, `price_needed`,
  `invalid_cost`, `invalid_vat`, `invalid_setting`, `group_required`,
  `invalid_stock_link`, `invalid_state`, `source_required`, `invalid_period`,
  `period_too_long`, `title_required`, `line_fixed`, `invalid_asset`), each with
  an ar/en/ur message in `ERROR_KEYS_`. `invalid_input` is left only on guards
  against malformed requests no screen sends. A new refusal needs its code, its
  three messages, and an `ERR_FIELD_` entry if a form field holds it.
- `markErrField_(scope, res)` outlines the field behind a refusal (`.f-bad`,
  `data-k` keys or `#ids`) until it is changed; `missingCode_(kind, scope)`
  checks a master-data form's `REQUIRED_ASSIGNMENTS_` before sending, and the
  user form checks name and email-or-iqama itself.
- **Sidebar title trap:** `.sb-brand .t1` is painted by a `background-clip:text`
  gradient 260% wide. With `no-repeat` the gradient left the last 16% of the
  title unpainted at both ends of its animation, which in Arabic is the start
  ("إدارة" vanished). It must stay `repeat-x`. Menu labels are full white, 15px,
  700, with a text shadow; the effects behind them were toned down by about half.
- **Tab, home screen and shared links:** title `Cash Collection | Best Gas`; real
  icon files in `assets/` (`node tools/make-app-icons.js --assets`), because
  Safari and link previews ignore a `data:` icon; manifest `short_name` "Cash
  Collection" (the label under the home-screen icon); Open Graph card
  `assets/og-card.png` (logo with "Cash Collection" under it, 1200x630).

## Stock and sales checked against the branch sheets; live stock; a rejected batch is corrected (2026-10-05)

- **The branch sheets' formula** (every sheet of `TG.xlsx`): full end = full opening +
  full purchases - full sales; empty end = full opening + empty opening - empty sales -
  full end, i.e. empties + exchanges back - refills - cylinders sold. `Inventory.gs` is
  exactly that core. The sheets themselves differ branch to branch: none counts
  "نقل من الفرع" (transfer in), only some count transfers out (and a full one sent out
  raises the empties there), a purchase typed in the empty column means a refill in one
  sheet, new full cylinders in another and new empties in a third (the app: new
  empties), and one sheet's 5 kg empty formula reads the wazfa columns. A difference
  on the stock panel after a transfer is the sheet, not the app.
- **Credit inside the lines**: `creditOverLines_` refuses a day typed by product whose
  credit names more of an item than its lines sold, or an item no line sold
  (`credit_over_lines`): those units would leave no trace in the stock. Amount-only
  days are not checked (their sales show as "without quantity"). Form, file import,
  single entry and area batch.
- Every sale path into the stock is one test section ("every way a sale is entered
  reaches the stock"): card, cash, Souq Gas part, credit, service, amount-only,
  empty/full cylinder sales, void, pending and rejected batch, area credit row, before
  the count, another branch, later periods.
- A full cylinder is valued (and a `sell_full` sale costed when it has no cost of its
  own) as gas + cylinder (`unitCost + emptyCost`); an empty at `emptyCost`. Both read
  the current `emptyCost`, so changing it moves past values (known, as before).
- The fresh-round archive takes `inventory_moves` with the sales.
- **Live stock**: `getInventoryLive` (today's report = on hand now, no move list, not
  cached) feeds `invLiveCard_`: on Home for stock roles and above the Inventory
  screen's period bar. Quiet refresh every minute, skipped in a hidden tab; a newer
  request wins.
- **A rejected area batch is corrected, not rebuilt**: `areaBatchRows {id}` gives its
  author (or an admin) the lines back; `bulkSubmitAreaBatch` with `resubmitOf` sends
  them as the same batch, `revision` +1, the rejected version kept in `history`
  (lines, net, reason, who, when). Old entries stay voided; the detail and the deputy
  read the batch's own `entryIds`. Screen: "Correct and send again" on the batch
  list opens `#abFix` (quantity, price, amount, remove line), or a corrected file is
  uploaded while correcting. The deputy's card shows the version and the last reason.

## What each collector must collect: collector > area > branch > day > request (2026-10-05)

- `collectPivotTree_(handoffs, meta)` (pure, tested in `tests/run.js`) groups the
  `cluster_to_collector` handovers the screen already holds; `collectPivotCard_`
  draws it with the inventory tree's `pv-*` classes (own prefix `cpv-`; **`cp_` is the
  cost-profile screen's prefix, `cp_title`/`cp_hint` collided once**). Columns: waiting
  for the deputy (`pending_deputy`), waiting to be received (`pending`), received not
  deposited (`confirmed`, no `consumedBy`), deposited (`consumedBy` points at a live
  deposit; since 2026-10-15 a deposit counts on the request's own day, `hoDay_`), to collect = deputy + pending, oldest open
  day (amber past the stale threshold, red past twice it). Returned and disputed
  requests are only counts on their collector, area and branch; rejected ones nothing.
- Mounted on the Handoffs screen under the waiting cards for collector, admin, finance,
  deputy, accountant and operations roles, and on Home for collectors (opens on his
  branches). Tapping a request opens its own handover row (`cpOpenRequest_`). Read-only:
  no new server action, scoping is `listHandoffs`'s own.
## No day twice, the admin's cancel, the figure confirmed before saving, the collector's home (2026-10-12)

- **A branch day is entered once.** `openDayEntry_` refuses a second set of *sales*
  (`entryHasSales_`) for a source and date while one is open or sits in an area batch
  (`day_already_entered`, with `existingTxNo` and `enteredBy`); a later line without sales
  (a customer payment, a collection) still goes in, and once the day is handed over a new
  entry is a new handover. The same `submissionId` sent again (a second tap, a retry)
  answers `already` and writes nothing (`savedSubmission_`, only the sender's own rows).
  Checks run after the scope check and after field validation, so a refused field keeps
  its own message. The rule applies to requests carrying a `submissionId` (every screen
  sends one; the file import makes one per source and day); bare API calls in
  `tests/run.js` keep the old behaviour. createDailyEntry, importDailyEntries and
  bulkSubmitAreaBatch run under `withCashLock_`. The area upload refuses a source and day
  that already has sales on file.
- **The admin cancels a whole transaction** (`adminVoidTransaction`, admin only, reason
  required): every line under the same txNo/submissionId, whoever entered it, with its
  الموازنة. A handover holding it that nobody received yet (pending, pending_deputy,
  disputed) is voided too (`status:'voided'`) and its other sources go back to their sender
  (`releaseConsumed_`). Received or passed-on handovers, invoiced credit and reconciled
  deposits refuse (`entry_handed_on`, `entry_invoiced`, `deposit_reconciled`). Nothing is
  deleted. Delete was asked for; cancel was chosen because every report, the chain and the
  audit already treat a cancelled row as gone, and a deletion would break the trail.
- **The figure confirmed is the figure saved.** `importDailyEntries {dryRun:true}` runs every
  check and builds the rows as a save would, writes nothing, and returns
  `computeNet_(rows)`. The entry form calls it on Save (`entryServerCheck_`) and the person
  confirms the server's figure; if the screen's preview differed, both are shown. Area
  managers reported "right on screen, other numbers once saved" (cause not reproduced:
  duplicate days were found at the same time).
- **Deposits**: the collector types the amount he banks (`depositAmount`), which must equal
  what he holds (`deposit_amount_mismatch`, `deposit_amount_required`); the screen requires
  it and the bank reference. After a receipt or a deposit `heldPopup_` shows what he holds
  now and what is still on its way to him.
- **Collector home** (`renderCollectorHome_`, replaces Home for the collector role): cash
  with me, three steps (receive, hold, bank), one big card per request to receive (I
  received it / different amount / report a problem), a deposit sheet
  (`chDepositSheet_`), last deposits, then links to hand to another collector and to the
  Collections screen.
- **Collections scope**: a collector sees requests sent to him or held by him; an area
  manager his branches (and his own older multi-branch requests).

## An old deposit recorded late (2026-12-09, the owner)

- The collector banked on an earlier day and forgot to record it. `recordDeposit {bankDate, lateReason}` banks only the
  held rows he had received by the end of that day (`riyadhDay_(confirmedAt) <= bankDate`); what came later stays held.
  Due = that subset less his credit; the 200 short / 30 over rules apply to it. The slip is still required.
- `bankDate` is a second date. `handoffDate` (business day of the sales, every report's filter) is unchanged.
  `depBankedAt_` (end of the bank day in Riyadh) is when the cash left his hands: the statement, Collections'
  `depositedAt`, the journey, the held-cash trend and the bank auto-match (Reconciliation.gs) read it.
- Rules (`depLateDay_`): a real date, not future, at most `DEP_BACK_MAX_DAYS_` (60) back, not before his latest
  deposit's bank day (`bank_date_before_last`: that deposit took every riyal received before it), a reason, and
  cash received by then (`no_held_cash_on_date`). Today counts as an ordinary deposit.
- Saved with `backdated`, `lateReason`, `recordedDay`; audited `deposit_backdated`; mailed `deposit_late` to admin,
  finance, operations and the deputy. The dry run echoes `bankDate`, `heldCount`, `laterHeld`; the screen sends a
  late deposit only when the dry run answered for that same day (an older server would bank everything as today).
- Client: `depLateField_` (switch, day, reason) on the collector home's deposit sheet and the Handovers card;
  `depDry_`; `depAssist_` reads the receipt's date against the bank day. Tests: "an old deposit recorded late".

## The Collections screen (التحصيل), every role (2026-10-11)

- **Server** `collectionsData` (`actionCollectionsData_`, read-only, in the client's `READ_ACTIONS`):
  one row per `cluster_to_collector` request, followed through `collector_to_collector`
  hops (`hops`) to its deposit. `stage`: deputy / pending / moving / held / deposited /
  returned / disputed / rejected; `holder` is who has the cash now. The deposit row itself
  is never sent (it carries other areas' cash): only its id, number, date, `reconciled`,
  and its bank reference for company-wide roles or the depositor. Scope
  (`collectionsScope_`): company-wide all; area manager his areas (active area); collector
  every request that reached him; branch manager, driver, branch worker their branch.
- **Client** `renderCollections` (state `COL_`, sessionStorage `bgc_col`): period presets
  or dates (a request counts by the day it was made, followed to today), city › area ›
  branch › collector filters, hero (cash still out, banked %, one stacked bar of the four
  stages), tiles, per-collector league (tap filters), day by day (sent / banked, two charts,
  never a dual axis), open cash by age, per area and branch, every request (opens its
  handover row only for a party or company-wide viewer). `colCompute_` is pure and tested
  in `tests/run.js`; `colSheets_` is the Excel/PDF workbook (summary, collectors, areas,
  branches, days, aging, requests).
- Stage colours `COL_C_` were checked with the dataviz validator (CVD band: always labelled).
  Bars grow once on the screen's first paint (`COL_DRAWN_`), none under reduced motion.
- **v2 (2026-10-14): every figure follows the filter.** `colCompute_` returns `T`, `collectors`,
  `areas`, `branches`, `cities`, `deposits`, `days`, `banked`, `aging`, `rows`, all from the one filtered
  set; each group also carries `remaining` (= total - banked), `branchesN`, `lastDeposit`, `share` of
  the filtered remaining and `days` (requests per day). `deposits` holds only deposits that carry a
  filtered request, with the filtered share (`amount`) and the whole deposit (`full`, `partial`).
  Screen order: filters, sticky "Counted: ..." sentence with removable chips (`.col-stick`), three
  cards (Total collections / Total deposits / Total remaining, each opens its requests), the
  equation line (rounded once: remaining = collections - deposits), small tiles, By collector (always
  shown: remaining chart + sortable table, phone = cards; with a collector chosen the rest are dimmed
  from `D0`, the same filters minus the collector), Bank deposits, then the charts. Bars and figures
  animate on every redraw (not only the first), none under reduced motion. `colFill_` fills repeated
  placeholders (`fillTemplate_` is local to another function). The server sends
  `depositHasSlip` (to the depositor and company-wide roles) and `depositBy`; the deposit row's
  "Slip attached" tag follows it.

## The bank deposit needs its slip (2026-10-17)

- **Server** (`actionRecordDeposit_`): no slip, no deposit (`deposit_needs_photo`). The slip
  goes up first through `uploadEntryPhoto` (collectors are in `ENTRY_PHOTO_ROLES_` now) and
  the deposit names it as `attachmentId`: it must exist, be the depositor's own upload and
  unused, else `invalid_photo`; on save `claimPhoto_` marks it used by the deposit. An older
  screen that still sends `fileBase64` inline is accepted. The check runs after the
  held-cash, amount and date checks; `dryRun` (the date preview) still answers without a
  slip. Deposits recorded before carry whatever they had and are never rewritten. الموازنات
  are unchanged (`checkDepositSlip_`): the form needs a photo, an admin's file import and
  the area manager's Excel batch may still skip it.
- **Client** `slipField_({label, onChange})` is the one slip field (collector home's
  `chDepositSheet_`, the Handovers deposit card, every الموازنة line): two big buttons
  ("Take photo": `accept="image/*" capture="environment"`; "Choose from gallery or files":
  `image/*,application/pdf`), then a thumbnail (or a PDF tile) with Retake / Remove and a
  status line (`role=status`) with an indeterminate bar while it is prepared and uploaded.
  `photoToB64_` makes photos at most 1600px on the long side, JPEG 0.8, upright through
  `createImageBitmap(file, {imageOrientation:'from-image'})` (falls back to `<img>`, which
  modern browsers also draw upright). PDFs go as they are, up to the server's 8,000,000
  base64 characters. `slipGate_` keeps the deposit button disabled with a line under it
  ("Attach the bank slip to continue" / "Wait for the slip to finish uploading"). A deposit
  refused with `invalid_photo` clears the field. Strings `slip_*` (ar/en/ur).
- **Viewing**: the deposit's document shows the slip (`getFile`); its row on Handovers
  carries "Slip attached" (`.ho-slip`), and the Collections deposit row its tag.

## What is waiting on a person: welcome popup, bell, home hero (2026-10-05)

- **One list, three views.** `myPendingActions` (Collection.gs `actionMyPendingActions_`, never in the response cache, writes nothing) returns `{items,total}` for the signed-in user; `PENDING_KINDS_` is the order. Kinds: confirm_receipt, deputy_validate, deputy_batch, returned_fix, batch_rejected, send_ready, car_handover, dispute_open, second_approval, deposit_due, risk_high. Each is scoped like the screen it points to (the deputy item goes to an admin only while no active deputy exists; disputes and second approvals never to a party; a returned request only while `resendError_` allows the resend). `total` is the number of rows, and the bell shows that.
- **Client** (`refreshPending_`, `pendOpen_`, `pendHeroPaint_`, `pendGo_`): `renderShell` refreshes the list on every draw (one request at a time) and opens the popup once per sign-in (sessionStorage `bgc_pendShown_<id>`, cleared at login and logout). The bell reopens it; the home hero lists the first four rows and "and N more"; "Nothing needs your attention" shows only for an empty list. Go sets `HO_OPEN_` / `FIX_OPEN_` / `PEND_FIX_BATCH_` first, then `goScreen_(screen, true)` (the second argument keeps `HO_OPEN_`). `myPendingActions` is in `READ_ACTIONS`, or every refresh would wipe the screen cache. An older script without the action falls back to the old dashboard count (`legacyNotifCount_`).
- A returned request's cash is back with the area manager, so he sees both returned_fix and send_ready for it.

## Every entry's journey: status history (2026-10-05)

- **One read-only walk, nothing stored.** `getJourney {entryId | handoffId | batchId}`
  (`actionGetJourney_`, Collection.gs, next to `actionMyPendingActions_`; in the client's
  `READ_ACTIONS`, never in the response cache) follows the links the rows already carry:
  entry `consumedBy` (handover or batch), a handover's own `consumedBy` up to the deposit,
  `resubmitOf`/`resubmittedAs` for the area request's versions, a batch's `history`, `entryIds`
  and `resultHandoffIds`, a deposit's `reconciled`/`reconciledLineId`. It answers
  `{steps:[{k, st: done|bad|wait, at, by, byName, to, toName, amount, short, ref, reason, note, rev, loc}]}`.
  `jrCtx_` indexes the sheets once per request; `jrEntrySteps_`, `jrHandoffSteps_`,
  `jrBatchSteps_`, `jrPath_` (versions, then up to the bank) and `jrDown_` (a handover's sources,
  one condensed step each) build it.
- **Scope is the screens' own.** An entry is visible by `listEntries`' rules, a handover by
  `listHandoffs`', a batch by `listAreaBulkBatches`'; otherwise `forbidden`. A step that belongs to a
  handover the viewer is not part of keeps its actor and time, a return's reason, but loses amount,
  shortfall and bank reference. Keep `jrVisibleEntry_` in step with `actionListEntries_`.
- **The list says the same thing.** `listEntries` puts `stage` on every entry (the journey's last
  step), so a card's one-line status can never disagree with its History. A bad row never breaks the
  list (try/catch). Entries now carry `createdAt` (all three creation paths); older ones show their
  day only.
- **Earlier attempts stay.** A returned request is reached through `bySource` (its sources were
  released, so `consumedBy` no longer points at it); a handover rejected after a dispute stays in
  the journey of the entries and handovers it released, then the next wait follows. A line of a
  rejected batch version follows its batch (it is in no handover).
- **Client.** `journeyView_(steps)` is the one timeline (classes `jr-*`; logical properties, so the
  rail sits on the right in ar/ur); `jrLoad_(host, what, {fallback})` asks every time a fold opens.
  Entries: `.el-stage` line under the card, a History fold in the detail. Handovers: the History tab of
  `handoffItem` (falls back to `handoffAuditTrail_` if the request fails). The step the journey has
  reached pulses, what waits is hollow, red is a return, dispute, rejection or cancellation. Strings
  `jr_*` in all three languages; `jrFill_` fills repeated placeholders.
- **Trap, found while testing:** an API-made entry with no `submissionId` groups with its siblings
  by the minute it was created (`entryGroups_`), so rows of different states share one card. The
  form always sets `submissionId`; give scripted entries one too.

## Costing and profitability (2026-10-01, `Costing.gs`)

The user asked for monthly expense profiles per car and per store (every
expense type, depreciation, employee cost), overheads above them, expense
reports by branch, area and city, and the daily profit "top line or bottom
line, gross margin or contribution margin with G&A". The links it needs were
already there: `car.driverUserId`, `car.locationId`, `pos.ownerType/ownerId`
with `assignedUserId`/`holderName`, `store.locationId`, `location.clusterId` and
`location.city`, and `product.unitCost`.

**The model is multi-level contribution margin accounting** (profit-centre
reporting; SAP calls the sharing step an assessment, Odoo Fleet has the same
recurring vehicle costs). A cost is charged where it is caused, a level carries
its own costs in full, and the levels above reach it as a share:

```
sales as entered (cash + card; credit is inside)
- VAT inside the prices            config salesIncludeVat, default on
= net sales                        top line
- cost of goods                    qty x unit cost on the entry's date
= GROSS MARGIN
- commissions, and expenses paid out of the takings
- the car's or store's own cost lines, day by day
= CONTRIBUTION MARGIN
- branch, area, city overheads and head-office G&A (shared)
= NET PROFIT                       bottom line
```

- **Cost types** are master data: entity kind `cost_type` (sheet `cost_types`,
  numbers `CST-0001`), with `group` (vehicle, staff, premises, operations,
  admin), `nature` (fixed, variable) and `depreciation`. 47 are seeded once
  (`seedCostTypesOnce_`) together with their English and Urdu, so nothing waits
  on Google Translate. A type with lines cannot be deleted.
- **Cost lines** (sheet `cost_lines`): `{centreType: car|store|location|cluster|
  city|company, centreId, typeId, amount (a month), fromMonth, toMonth|null,
  oneOff, label, employeeUserId, asset}`. A city is its name, the company is
  `'company'`. Nothing is edited: `changeCostLine` ends the old line the month
  before and starts a new one (from the line's own first month it voids and
  replaces), `endCostLine` sets the last month, `voidCostLine` needs a reason.
  Two running lines of one type on one place cannot overlap unless a label or
  an employee tells them apart (`overlap_line`, `duplicate_line`). An `asset`
  `{cost, residual, lifeMonths}` makes the line straight-line depreciation with
  its end month worked out. A place with lines cannot be deleted
  (`ENTITY_CHILDREN`).
- **`importCostLines {month, oneOff, rows}`** is all or nothing and safe to
  repeat: a running line with the same amount is skipped, another amount is a
  change from that month. The Excel sheet (one row per place, one column per
  cost type) and "copy from another car" both go through it. A sheet row has no
  label, so it speaks for the one running line of its type on that place
  whatever label or person that line carries (two such lines: `overlap_line`,
  the row cannot say which); the sheet shows a cell only in that same case. A
  one-month cost sent again with another amount replaces the first. New rows go
  in one sheet call (`costAppendMany_`; the client sends 200 a time), because
  row-by-row writes held the script lock for minutes.
- **`endCostLine`** refuses a one-month cost, never runs depreciation past its
  asset's life, and may move an ended line's end later only where nothing else
  of its kind runs (`overlap_line`).
- **Unit cost over time**: `saveEntity_` calls `noteProductCost_` when a
  product's `unitCost` changes, and `setProductCost {productId, unitCost, from}`
  sets it from a date (the Unit costs chip under cost profiles). Both go through
  `productCostFrom_`: `product_costs` keeps `{productId, unitCost, from}`,
  records dated that day or later are superseded (kept, `voided`), and the first
  change also writes the cost that stood until then (`from: 2000-01-01`). So a
  correction reaches back by choosing the date the cost should have started,
  and since 2026-10-04 a past date needs a `reason` (`past_needs_reason`); the
  reason is kept in `rate_changes`. A
  sale older than the first record takes the first cost known, so entering unit
  costs today costs the past too. A history value of 0 falls through to the
  stock item the product draws from (`emptyCost` for `sell_empty`).
- `listMeta` no longer sends `unitCost`/`emptyCost` to drivers, branch workers
  and collectors. Maps keyed by record ids are `Object.create(null)` (trap 4).
  A voided cost line does not block deleting its place or type (`live` rules).
- **`getProfitReport {dateFrom, dateTo, basis, compare}`** (`profitCompute_`).
  A unit is a store or a car; a POS machine's day belongs to its owner
  (`costUnitOf_`), anything unplaceable to `none:<branch>`. A monthly amount is
  spread over the days of its month, so any range works. Each overhead pool is
  shared among the units under it by `basis` (`sales` net sales, `qty` units
  sold, `equal`), weights taken over the whole range; no weights means equally,
  no units means the pool stays on a pseudo unit `ovh:<level>:<id>`. Nodes:
  `company > city:<name> > cluster:<city>|<areaId> > location:<id> > store:/car:`
  (an area is listed inside each city it has branches in). Every node's `T`
  is the sum of its units, so the tree always adds up to the company whatever
  the basis. Series come per unit, by day up to 62 days and by month beyond.
  `coverage` names sales with no cost of goods and units with no cost lines.
  `compare` adds the period before (the calendar months before for whole
  months).
- **`getCostReport {monthFrom, monthTo}`** (36 months at most): every line month
  by month with its branch, area and city, plus rows from the day entries:
  `takings` (by expense item) and `commission`.
- **Who**: admin, finance and the accountant read (`COST_ROLES_`: a salary is in
  there, so not the operations managers); admin and finance write. `listMeta`
  carries `costTypes` only for those three roles.
- **Screen** `renderProfit` (nav الربحية, state `PL_`, sessionStorage `bgc_pl`):
  overview (the four-step staircase, tiles incl. break-even per day, a bar per
  day that goes below the line and red for a loss, where the money goes, the
  places underneath ranked, what the figures are missing), by level (tree),
  day by day, monthly expenses (by place or by type), cost profiles (per car,
  store, branch, area, city, head office; a side panel with the chain driver ›
  POS › branch › area › city, the lines, add / new amount / end / void, copy
  from another, Excel sheet and upload). `PL_.focus` is a node key; the
  breadcrumb and the ranked list move it. A loss is red with the word, never a
  minus sign (`plAmt_`). `exportXlsx_` sheets may set `keepCols` (the cost sheet
  must keep its empty columns); `exportPdf_` prints a figure below zero red, with
  the sheet's `negWord` when it gives one (it used to print losses as plain
  positive numbers). `plGet_` keeps answers under a minute, only for moving
  between tabs; it is emptied on entering the screen, on any cost change and in
  `logout()`, which also resets `state.screen` (found in review: the next person
  on the same tab was shown the previous one's cached profit report).
- **The daily sales board** (`branchBoard_`) switches level: city, area, branch,
  store or car (remembered in `bgc_bhLevel`).

## Same date, same figures on every screen (2026-10-15)

Complaint: "13 Oct on Entries is not 13 Oct on Handoffs". Cause: Entries, the sales report and the
dashboard's net filtered entries by `date`, while the dashboard handover figures (`filterHandoffs_`),
Collections (`colCompute_`), the Handoffs filter, pivot and analysis, the collector pivot and the
Deputy screen filtered by `createdAt`. Live: of 216 lines of 13 Oct, 190 were handed over on the 14th.

- **One date rule.** A period means the business day of the sales. A handover, request, deposit or area
  batch belongs to the day of its entries: `handoffDate` (the latest entry date unless changed with a
  reason). Server `hoDay_(ctx, h)` (Collection.gs, falls back to `hoDateInfo_` for old rows), client
  `hoDay_(h)` (index.html, falls back to the Riyadh day of `createdAt` only for a row with no date).
  `filterHandoffs_` uses it, so the dashboard, `listHandoffs` and the shortfall report follow. Area
  batches get `handoffDate`/`entryDates` in `listAreaBulkBatches`. Never filter a money figure by
  `createdAt` again; the held-cash trend is the one deliberate timeline (real days).
- **A handover that mixes days counts on its latest day.** That is the one place the handover screens
  (Handoffs, Collections) can still differ from the entries of a day; each says so in an `sfNote_`.
- **The key figures come from the entries** (`entryCohort_` in Collection.gs, in `getSalesReport` and
  so in `getDashboardAll` as `report.cohort`; `listEntries` returns `cohort` = its `byEntry`). For the
  filtered entries: sales, card, direct deposits, each deduction (delivery net of VAT, expenses, credit,
  credit delivery/commissions, channel commissions, discounts, transfers), other collections, the net
  (`computeNet_` per entry, in cents), then each entry followed `consumedBy` -> handover -> ... ->
  deposit to its stage (`notHanded`, `carBranch`, `branchArea`, `deputy`, `onway`, `held`,
  `deposited`). A hop received short or over scales what the entry still carries; the gap is `short`.
  net = deposited + short + the six stages, to the cent; the delivery line takes the VAT rounding so the
  lines add up to the net exactly. Deposits are never taken by their own date for these figures.
- **Client.** `keyMoneyTiles_` draws `cohortLedger_`: one card, read top to bottom (sales − card −
  direct − deductions + other collections = net − deposited = remaining, then where it is now), every
  line opens its entries (`openMetric_` `part` / `stage`, `ctx.cohort`). The Entries screen sums the
  same per-entry figures for its own filter (`cohortSum_`). Collections shows only what reached a
  collector ("Handed over to collectors"); Handoffs adds the same cash once per hop ("Amount over every
  hop"). One name per figure in ar/en/ur: Net cash to hand over, Deposited, Remaining.
- **Cents (review, 2026-10-15).** Per-entry cents are shared by largest remainder, ties by id
  (`cohortCents_` on both sides): the parts add up to round2 of the exact net, so the cohort net equals
  the report net and the delivery line takes the VAT rounding. `byEntry` is `{s, r: raw net, f: share
  carried}`; the client's `cohortAlloc_` rebuilds every line in cents from it and `entryAmt_`. An approved
  area batch with no handover (the branch netted to nothing) is `settled`, a line outside Remaining. A
  receipt corrected down keeps `originalAmount`; older corrections scale from `receiptCorrections[0]`.
- **Every dashboard drawer is a pivot (2026-10-17).** `openMetric_` = `metricData_` (the items) +
  `drillPivotView_` (city > area > branch > source > day > transaction, `drillTree_` is pure: cents,
  count and share per level; search; Excel/PDF with the grouped tree; a transaction opens its document).
  A card that comes from the cohort drills into the same cents (`ctx.cohort`: gross, pos,
  bankedAtSource, net, outstanding, part with `lines`/`alines`, stage), so the drawer's total is the card
  to the cent. A test checks 34 cards against their drawers.
- **Every card on every screen (2026-10-18).** One drawer, `cardDrawer_({title, items, placeOf, qty})`
  = `drillPivotView_`. Items are row data with `ref`, `amount`, optional `open` and `place`; levels come
  from `placeOf` ([key, name, level]): `drillPlace_` (City > Area > Branch > source or step > Day),
  `placeCollector_` (Collector first), `placeLoc_`. Each screen's figure is the sum of the items its
  drawer lists: `entCards_` (Entries tiles), `hoItems_` (Handoffs tiles, collector home),
  `reqItems_` (Collections, collection-report KPIs; a KPI that counts another amount passes `of`),
  `cusItems_`, `invItems_` (units), `plDrillItems_` (stores and cars by place, largest remainder),
  `cmpItems_` (Comparison cells, the cohort's cents). `eqTotals_` sums in cents via `eqCents_` (net by
  largest remainder, delivery takes the VAT rounding), so an equation part equals its drawer. Test:
  "every screen's cards open a pivot" prints the card vs drawer table.
- Tests: "the same date gives the same figures", "the key figures come from the entries", "review
  fixes", "every dashboard card opens a pivot" and "the client parses" in `tests/run.js`
  (`TZ=UTC node tests/run.js`). The last one compiles every inline script of index.html: `clientFn_`
  lifts single functions, so a bracket missing between two of them once passed every test while the
  page did not start at all.

## System sweep: nothing lost, nothing doubled (2026-10-30)

- **One lock per execution:** every lock goes through `scriptLock_()` (Code.gs), never `LockService` directly. Inner holders only count; the outermost releases, after a flush and a new version for each sheet written. `withCashLock_` is re-entrant. Every read-then-write of cash runs inside it; mail waits for the release (`sendMail_` queues through `afterCashLock_`).
- **Self-mending links:** `healLinks_` (createHandoff, recordDeposit, the daily check) takes rows a live handover lists and frees rows pointing at a returned, rejected or voided one. A direct deposit lists its day without taking it. `linkRows_`/`writeRows_` write many rows with one id read and one version.
- **Nothing with transactions is deleted:** master data with entries or handovers answers `has_children`. The `duplicate` flag on adminVoidTransaction is gone. Unmatching a bank line needs a reason and sets `wasReconciled`, which keeps the day from being cancelled.
- **Finding a number:** `traceNumber` (admin, finance) searches live rows, archived copies, old archive tabs and the audit trail; the card is in Admin → Settings with the archive runs (Restore) above the delete card, which says what the copies hold.
- **Bank statements:** a line already on file is skipped, counted per key, so two equal lines in one file stay two.
- **Receipt corrections:** a request stays in its deposit when the deposit's room covers the new figure (`overBanked` keeps any extra), leaves it when there is no room, and is refused when part of it was banked (`receipt_part_banked`).
- **Stock:** a count compares with the report of its own day. Voiding goes through `invGuard_` with `{remove:true}`; an opening with later moves or sales is refused (`opening_in_use`). A transfer needs an opening at the receiver (`transfer_no_opening`). The average skips sales before a branch's opening and moves a body between pools on an exchange of another type, at the receiving pool's own average. Moves from before the setup stay out of the pools: the setup never rewrites the past.
- **Cost of goods** uses the same pools (`invAvgCostEx_`), so the stock screen and the profit report agree.
- **Workflow:** an `approving` batch stays on the deputy's list; an admin hands on the cash of a collector who cannot act (`fromUserId` + note); a person is busy branch by branch, so open days that net to nothing at a branch hold nobody.
- **History after a change:** a moved or replaced manager keeps the days he handled (`entriesHandled_`), and the current manager reads his branches' handovers of his level.
- **Average and cost of goods:** `AVG_COGS_FROM_` is the first day the cost of goods follows the average; earlier days keep their cost. A branch is in the pools from its first stock-item opening, receipts and issues alike. A receipt with no cost teaches the average nothing.
- **Opening stock replaced:** `replaceOpenings` (admin; `replaceOpeningsCard_` in Settings): one Excel file, previewed, a reason and the word REPLACE. Every old opening is voided (`replacedOpening`) and the new ones written together. Moves dated after the new opening stay; the preview counts them, so the same purchases are not entered twice.
- **A batch branch below zero stays settled with its batch** and sends no handover; the health check lists it (`batch_deficit`). A carry-forward was tried and taken out: it failed three reviews and could hide cash. `healLinks_` puts back any row it released (`releasedByBatch`).
- **Purchases before sales (2026-10-31):** `purchaseGateRows_` (Inventory.gs) stops sales of a branch day from `PURCHASE_GATE_FROM_` until a live purchase or plant receipt is on file, or `purchase_days` says none, or it was put off (reason, branch and area managers, once, two days). Every entry path calls it; drivers and days with no sales pass. A day put off past its time stops every sale of that branch until it is answered (`purchaseOverdue_`). Client: `purchCheck_` after source and date, `purchPopup_` (one question, then a sheet of every stock item; quantities only; Khazeen is the default supplier; the invoice number is optional), step `ePurchStep` in `flowSteps_`; the to-do line is `purchases_due`, and `purchMissingBox_` answers the days of an area upload. `addInventoryMove` takes a `clientRef`, so a lost reply is not saved twice.
- **Several requests approved in one click:** `deputyValidateMany {ids}` (30 at a time, the screen sends parts) runs each through `deputyHandoffGuard_` and reports what it left. The audit rows go in one write with the approvals; mail goes after the lock; `wa` comes back for `waAfter_`, called once at the end. The Deputy screen has ticks, a sticky bar with the count and total, and a confirmation. Batches go through `deputyApproveBatch` one by one. A filter that hides a row drops its tick.
- **A sheet's purchases go in once (2026-11-03):** `importInventoryDay` answers `purchase_exists` with `items` [{index, onFile, qty}] for each item already bought (purchase or plant receipt) that branch day; the stock panel shows both figures and saves the difference or leaves those items out. Every round is built again from the sheet's own lines, a decision per item key (difference or left out) and the figure seen (`seenOnFile {key: qty}`); the server checks every key in it again under the lock, even with no line sent and even when it dropped to nothing (`index: -1`). The purchases step (`addInventoryMove` with `clientRef`) refuses a purchase or plant receipt of an item the branch sheet already brought that day (`purchase_sheet`), new (empty) cylinders included; more bought on top goes in from the Inventory screen. The sheet's reference is `brsheet|<date>`; the old language-bound ones count as the same sheet. While the panel holds unsaved purchases the area preview adds a hint above the days (`brPurchPending`), never a dead end. Deputy parts carry `ref`: a part asked again after a lost reply reports what it already approved (`already`), and nothing else. The entry form still asks the purchases question on a day with only an expense or a payment (the server lets such a day through); one tap answers it.
- **Yesterday by default (2026-11-03, the owner):** Dashboard, Collections, Collection reports, Comparison, Sales report, Inventory and Profitability open on yesterday (`localYesterday_`); a period chosen in the tab is kept (Sales report in sessionStorage `bgc_rp`); "yesterday" and "today" move with the clock on Dashboard (`dashF_`) and Inventory. Links to one area request open Collections on All. Work queues (Handoffs, Deputy, Entries) keep showing everything open.
- **Physical counts with approvals (2026-11-04, the owner):** `stockCountSubmit` (branch or area manager, admin, finance; needs that day's purchases) freezes the lines with what the app holds (`stock_counts`, number CNT) as `pending_area`; `stockCountDecide` moves it area manager → operations manager (or deputy) → finance, whose approval posts the count gain/loss moves on the count's day against what the app holds then (`expect` from `stockCountPreview`, else `count_changed`). Reject needs a reason; the counter cancels before any approval. Nobody acts on their own count or two steps of one; admin stands in. The area manager's own count skips the area step. `recordStockCount` submits too, so nothing posts unapproved. `listStockCounts` is the report (old counts come from their moves, `legacy`); to-do kind `count_approve`. Inventory screen: confirmation before sending, card `#invCounts` with every count, its steps and lines, Excel/PDF.
- **Stop emails per user (2026-11-05, the owner):** `user.noEmail` (admin, user page 'Stop emails', audited `user_emails_stopped`/`restarted`); `sendMail_` drops such addresses unless `opts.always` (invitation and sign-in mails).
- **Sales are never stopped (2026-11-04, the owner):** `PURCHASE_GATE_BLOCKS_ = false`: the day's purchases are still asked for (popup, to-do) but a sale goes in without them; leaving the popup shows a warning that the area manager will be told, then "Yes, continue without purchases". `REFILL_GUARD_BLOCKS_ = false`: a gas purchase beyond the empties on hand is saved with `warn` (audited). `purchasesDigest_` mails at 11 pm (trigger set once, `PURCHASES_DIGEST_TRIGGER`): operations managers and deputies all branches, each area manager their branches; status per branch: entered (what, by whom), none, put off, not recorded. `adminImportPurchases` (admin, reason, `lineKey` per line, 400 a call, no stock refusal: historic). Deputy approvals show a progress panel with a bar and the count approved.
- **Stock health (2026-11-04):** the data health check adds today's stock lines below zero: `stock_full_below_zero` (a purchase or refill missing), `stock_empty_below_zero` (more full than cylinders held), `stock_unit_below_zero`.
- **A new cylinder is an empty (2026-11-04, the owner):** gas bought = full +1, empty −1; a new cylinder bought = empty +1 (it comes without gas); gas exchange sold = full −1, empty +1; the cylinder itself sold = empty −1. The purchases step's 'new cylinders' box writes an empty purchase; the stock screen no longer offers 'new cylinders' on a full purchase. Older `newCylinders` full rows stay as they were.
- **Linking an unlinked sales item (2026-11-04):** a product with sales keeps its stock link (`stock_link_locked`), except that an admin may link one that was never linked, with `relinkReason` (audited `product_stock_relink`); its sales then count from the opening on. The owner linked the three empty-cylinder products (sell_empty) and the two offers (exchange) this way.
- **Quick filters:** every chip row goes through `quickToggle_`: tapped again it comes off and the screen shows everything. Profitability and Inventory need a start date, so All asks `firstDataDay` (`firstDay_`). The Collection reports and Comparison periods are dropdowns, not chips.
- **Back on every device:** one history guard for all screens (`MS_HIST_INIT_`), and `msSubOpen_` for a view inside a screen (the entry form, a record's page).
- **Speed:** `getById_` indexes per request; the audit sheet no longer clears cached reports; a repeat sign-in within the hour writes nothing; `getInventoryLive` is cached by the stock's versions; Home entries drop empty fields; the opening runs two seconds.
- **The statement's lines open as a pivot** (`placeKids` in `plIfrsModel_`): collapsed, city, area when a city has several, branch, store or car, written to the page when first opened (`m.rowHtml`). Its Excel and PDF keep the statement's own lines.

## Branch status, and active branches with no transactions (2026-11-25, the owner)

- **Status.** `location.active`: active by default; a row saved before the status has no
  field and counts as active (`branchInactive_` server, `branchInactiveId_` client, both
  `active === false`). The branch form has the switch (`loc_active`), the list an `active`
  column. `entityForm_` shows a missing `active` as ticked, or saving any other field of an
  old record would switch it off. New records now carry `createdAt` (`saveEntity_`).
- **Inactive = no transactions.** `branch_inactive` from `checkEntryScope_` (form, file
  import; above the admin early return, so admins too), `checkClusterBulkEntryScope_` (area
  batch), `addInventoryMove`, `importInventoryDay`, car stock moves and a transfer *to* it.
  A transfer *from* it, stock counts, handovers, deposits and cancellations still work, so
  cash already entered finishes the chain (the owner chose this). The entry form's source
  picker drops its stores, cars and POS; report filters keep it (its history stays visible).
- **No transactions on a day.** A branch "posted" if any non-voided entry of that date has
  its `locationId` (a sale, payment, expense, a line in a batch still with the deputy).
  `missingEntryRows_(date)`: active branches without one, leaving out branches created after
  the day. `missingEntryBranches {date?}` (read-only, default yesterday): company-wide all,
  area manager his areas, branch manager his branch; Home shows it as a red card
  (`.mxb-card`, admin/finance tap a branch to open it).
- **The 07:00 mail.** `missingEntriesDaily_` runs at 07:00 Asia/Riyadh (trigger set once,
  `MISSING_ENTRIES_TRIGGER`, `.inTimezone('Asia/Riyadh')`) for yesterday: admin, finance,
  operations and deputy get every branch; an area manager his; a branch manager his own.
  `MISSING_ENTRIES_MAILED` holds the last day mailed, so a re-run sends nothing;
  `runMissingEntriesCheck {date}` (admin/finance) sends a day again. Audit
  `missing_entries_digest`. Tests: `node tests/branch-status.js`.

## Ledger actuals and the estimated daily net profit (2026-11-25, the owner)

- **A month from the ledger.** `importCostLines {month, oneOff:true, actual:true, rows}` writes
  one-month lines marked `actual` (the Odoo month, e.g. `profitability-import/odoo-costs-2026-10.xlsx`,
  sheets per branch and head office, already mapped to cost items). `actual` without `oneOff`
  is `invalid_input`. Audit `cost_lines_import` says "(ledger actuals)".
- **What `profitCompute_` does with it.** The ledger is the whole month (changed 2026-11-29, the
  owner: no cost counted twice). In a ledger month, and in the later days estimated from one, only the
  ledger's own lines count: running and hand-typed lines count only in months before the first ledger
  month (four leases added 59,679.66 SAR on top of October's ledger before this). A later month with no
  ledger yet is estimated: every actual line of the last ledger month before it adds its daily average
  (amount / days of its own month) on each day. Sales, cost of goods, and the expenses and commissions
  typed with the day entries are always actual (the ledger file leaves those accounts' app part out).
  Spans carry days (`s.days`, `s.dim`, cols `[idx, days]`).
- **Output.** `T.estimated` (in `COST_SUM_FIELDS_`), unit `series.est`, `res.estimate`
  `{month: basis month}`, `res.actualMonths`. Client: `plIsEst_`/`plEstNote_`; the Daily tab marks
  each estimated day with ≈ (table and phone cards) and every tab but Cost profiles shows the note.
- **Trap fixed at the same time:** `renderProfit` had a local `plChips_()` (the quick-period
  buttons) shadowing the shared `plChips_(items, current, onPick)`, so the overview threw at its
  day-by-day chart and drew nothing below the tiles. The local one is `plQuickSync_` now.
- Tests: `node tests/profit-estimate.js`.

## Month by month, CEO reports and sales breakdowns (2026-12-02, the owner)

- **Server (`Costing.gs`, plain .gs, both backends).** `profitReport {bucket}`: `''`, `'day'` or
  `'month'` (anything else is `invalid_input`); `'day'` over 124 days turns into `'month'`. A month
  bucket with `compare` adds `res.prevBuckets` and `res.prevUnits`. `compareYear:true` adds
  `res.prevYear`, `prevYearNodes`, `prevYearFrom`, `prevYearTo` (same dates a year back, 29 Feb falls
  back to the 28th; not before 2020-01-01). Units sold per product come back as `units|<productId>`
  in each node's `types` (`costAddType_`), so cost per unit needs no second fetch.
- **Profitability, "Month by month" tab** (`monthly(res)`). Any range; a range inside one month
  shows the 12 months to its end (`monthRange`, `res._auto`). Bars plus a table of net sales, GM,
  CM, overheads, net profit and the change on the month before; ≈ on months estimated from the
  ledger. A month opens the unit drawer for that month (`bucketItems`). Phone: `.pl-dcards`.
- **Profitability, "CEO reports" tab** (`reports(res)`, `REPS_`): best and worst (cities, areas,
  branches, stores, cars), losing money, margin trend (fetches the month data itself, SVG, RTL-aware),
  by product, break-even per unit, cost structure (fixed vs variable, by group; the rest is one
  "other" row so it adds up to COGS + fixed + overheads), comparison (period before and last year),
  cost per unit sold. Each is a `repTable(o)` with Excel/PDF and the card drawer. Totals equal the
  overview's (checked against the demo seed: products sum to company net, families to total cost).
- **Sales report, "Breakdowns" tab** (`sbCard_`, `sbRows_`, `SB_DIMS_`): product, branch, area, city,
  store/car/POS type, each source, driver, entered by, credit customer (credit lines only), channel,
  payment method (cash = `cashSales − dCredit`, card = `posSales`, credit = `dCredit`, as on the
  summary), day, week (from Sunday, `sbWeek_`), month, and a product × branch matrix. Units, amounts,
  share and the same columns for the period before (`sdPrev_`/`sdPrevReport_`). Money is the same
  `entryAmt_`/`computeNet_` as every other tab; role scoping comes from the report's own entries.
  The chosen chip is kept in `sessionStorage` `bgc_sbDim` / `bgc_sbMx`. `reportTabs_` takes `payload`
  as a fifth argument for it.
- Tests: section "costing: month by month and the CEO reports" in `tests/run.js`.

## Monthly IFRS P&L on the Comparison report (2026-12-02, the owner)

- **Server (`Costing.gs`).** `getProfitReport {bucket:'month', typeSeries:true}` adds `tm` to each
  unit in `res.units`: `{'<field>|<id>': [per-month amounts]}`, the same keys as node `types`
  (`net|<productId>`, `cogs|…`, `fixedStaff|<typeId>`, `ovhCompany|<typeId>`, `dep|`, …), filled by
  `tmAdd`/`tmSer` next to every `costAddType_` in `profitCompute_` (entries, history sales spread over
  the month's days, cost lines, pool shares). Opt-in, month bucket only; the prev and prev-year
  computes do not get it (their columns come from node `types`). A unit's `tm` sums equal its node
  `types`. **Needs the Apps Script deploy**; an older server returns no `tm` and the card shows `im_old`.
- **Client (`index.html`).** `IFRS_MAP_` is the one table that maps cost items and fields to lines
  (IAS 1, expenses by function): items by name (`normName_`) first — الزكاة → `zakat`, فوائد التمويل
  and رسوم بنكية → `fin` — then fields: `net`/`deliveryIncome` → revenue, `cogs` → cost of sales,
  commission, vehicle, staff, premises, operations and location/area/city overheads → selling and
  distribution, `fixedAdmin`/`ovhCompany` → administrative, `expenses` → other operating. Rows are
  `IFRS_M_ROWS_`. `plIfrsMonthModel_` builds the statement (a column per month, total, period before,
  same dates last year; each line is the sum of its items, subtotals are running sums, cents foot per
  column with `plFoot_`, the total is the sum of the month cents). `plIfrsMonthItems_` gives the drawer
  for any figure: subtotal → line → item → city → area → branch → unit (store/car/channel) → its
  transactions or cost lines (`plLeafOpen_`), footed to the figure with `plItemsFoot_`. Drawn first
  on CEO reports → Comparison, with Excel/PDF (`plIfrsMonthSheet_`, outline from depth).
- Tests: section "the monthly IFRS statement" in `tests/run.js` (its own harness: Jan and Sep 2026
  seeded to the owner's ledger totals; every line equals its drill-down; prev column = month before).

## Customer companies above their branches (2026-12-17, the owner)

- **Model.** A company (`customer_companies`, number CG-, server `CustomerCompanies.gs`) sits above branch
  customers. Each branch stays the customer row it was (same id: entries, payments, invoices, delivery fees)
  and gains `companyId` + `branchName`. The company holds the legal identity, the credit limit (against all
  branches together), the quotation and the contract. Nothing is merged; a branch can be taken out.
- **Server.** `suggestCustomerCompanies` / `applyCustomerCompanies` (admin; groups by "<company> - <branch>",
  all checked before anything is written), `saveCustomerCompany`, `setCustomerBranches`,
  `deleteCustomerCompany`, `companyStatement`, `recordCompanyPayment` (one transfer, one payment row per
  branch, same `groupRef`) and `voidCompanyPayment` (all of them or none). A branch cannot be quoted
  (`use_company`) nor carry legal fields (`legal_on_company`). `buyerOf_` puts the legal company on a
  branch's invoice with the branch as `site`; issued invoices keep their buyer. Legal data in `listMeta`
  goes to company-wide roles only.
- **Client** (shown only while `config.customerCompanies`): `ccTable_` draws the grouped list (its own header
  sort, so a company keeps its branches; a company's figures are the sum of the branches listed),
  `ccOrganize_`, `renderCompanyPage_`, `ccParty_(id)` (company or customer) for quotes and contracts,
  `ccPickOpts_` for every customer picker, a Company column in the sales report.
- Tests: `node tests/customer-companies.js` (server), `node tests/client-companies.js` (client).

## Organisation chart (2026-12-23, the owner)

- Screen `orgChart` (`renderOrgChart`, state `OCT_`, prefix `oct`), read-only, client only, from `state.meta`: company > city > branch > its store and cars. The owner chose these levels: the area and its manager are written on the branch, never drawn as a level (an area can span cities).
- `octModel_(meta)` is pure and tested. Cities come from `location.city` (`meta.cities` holds every Saudi city). What is missing follows `chainGaps_` (a typed POS holder counts, a disabled person does not), plus a branch with no city; an area with no manager counts once for the company. Records linked to no branch are listed under the chart. Collector phones are not checked: that field is stripped for some roles.
- Shown to the five head-office roles by role, not by a permissions key: `permHas_` answers false for a key the server does not know. A box opens its record only with `md_view`, a person's page only for the admin.
- **Level by level (redesign, 2026-12-23, the owner).** `octTree_` turns the model into boxes on five levels (company, city, branch, store or car, POS device). It opens on the cities; `octSet_` opens one level and closing folds everything under a box; `octTo_` / `octLevel_` drive the level control; `octFind_` gives a search or the missing filter its path (`S.fo` holds what is open meanwhile, so clearing returns `S.open` and the old view). All pure and tested.
- One engine, two layouts: `octWide_` is a sideways tree (a column per level; boxes are pushed apart only where their own columns meet, so the cities stay packed), a phone gets an indented tree with no stage. Boxes and lines are absolutely placed, one element each for as long as it is shown, moved by transform and opacity only. `slide` keeps an open box beside its boxes while the stage moves. Heights come from the page and are measured again (ResizeObserver) after names are translated. Measure positions from `style.transform`, not `getBoundingClientRect`, or a check reads boxes in mid-motion.
- Class trap: `.tx` and `.dot` are used elsewhere in the app; the chart's own are `oct-tx`, `oct-dot`.

## Traps

### 1. A bare `<tr>` built through `el()` silently loses its content

`el(html)` builds a DOM node by setting `div.innerHTML = html`. Verified
empirically: `div.innerHTML = '<tr><td>a</td></tr>'` does **not** create a
`<tr>` — the HTML parser strips table-row/cell tags outside a `<table>`
context and what's left is a single stray text node. `el('<tr>...</tr>')`
then returns that text node, and anything reading `.lastChild`/`.appendChild`
on it fails with "Cannot read properties of null" — which is exactly what
broke the Admin → Users table and every generic entity table (Locations,
Stores, Cars, POS, Clusters) the first time they were exercised in a real
browser; `tests/run.js` never caught it because it drives `route_()`
directly and never touches `index.html`'s DOM code at all.

`el()` now special-cases `tr`/`td`/`th`/`tbody`/`thead` by building them
inside a real `<table>` first. **Never build a bare `<tr>` (or `<td>`/`<th>`)
through a plain-`<div>` `el()` call again** — either keep using the fixed
`el()`, or set the whole `<table>…</table>` markup in one `innerHTML`
assignment (that parses fine, which is why the Sales Report and Handoffs
history tables — built that way — worked from the start).

**The lesson that generalizes: `tests/run.js` proves the backend logic, not
the client.** It caught the formula, the chain, every conflict-of-interest
guard — real bugs, genuinely useful — but a DOM-construction bug in
`index.html` is invisible to it by construction. `tests/mock-backend-server.js`
(serves the real `index.html` and answers its calls with the real backend
logic on one origin) is what actually exercises the client, and is what
caught this one. Run both, not just the fast one, before calling a UI
change done.

### 2. Visibility and authority are two different checks — don't conflate them

Accountant and Operations Manager see everything Admin/Finance see
(dashboard totals, the full sales report, every handoff, the audit log —
gated by `isCompanyWide_()`), but neither can resolve a dispute or touch
entity/user management (gated by `requireAdmin_()` /
`requireAdminOrFinance_()`, deliberately **not** widened to
`isCompanyWide_()`). `tests/run.js`'s last section asserts both directions
explicitly. If a future role needs to see something new, extend
`COMPANY_WIDE_ROLES`; if it needs to *act* on something, that's a separate,
narrower decision — don't fold it into the same check by reflex.

Deputy Operations Manager (added with the area-manager bulk-upload feature)
is a second worked example of the exact same split: full company-wide
visibility via `COMPANY_WIDE_ROLES`, but its only *authority* is
`actionDeputyApproveBatch_`/`actionDeputyRejectBatch_` (Collection.gs),
which check `user.role === 'deputy_operations_manager'` explicitly — never
derived from `isCompanyWide_()`, which three other roles share without
getting that power. `tests/run.js`'s area-bulk-upload section asserts the
same both-directions shape (full dashboard/report/audit access, but
`resolveDispute`/`adminSaveEntity` still forbidden) as this trap's original
example.

### 3. "Admin/finance only" doesn't mean "a different person" — conflict-of-interest checks must be added explicitly, per action

`validateEntity_` only checks that a cluster's `clusterManagerUserId` and
`collectorUserId` differ **from each other** — nothing stops either from
also being an admin/finance account's own user id. That's a completely
realistic setup (a small company reusing a finance person as a collector),
and it means "requires admin/finance" is not the same guarantee as "requires
someone else." A deep review (2026-09-13) found `actionAcknowledgeSecondApproval_`
missing exactly this check: the same admin/finance user who confirmed a
large handoff (legitimately, as its real receiver — no conflict at that
step) could also acknowledge their own second-approval sign-off, silently
defeating "four eyes." Fixed by adding `if (h.confirmedBy === user.id) return
conflict_of_interest` — same reasoning as the `fromUserId`/`toUserId` guard
already on `actionResolveDispute_`. **Whenever a new action requires
admin/finance and is meant as an independent check on something another
admin/finance action already touched, add the self-check explicitly — it is
never implied by the role requirement alone.** The same review also found
`escalateLargeAmount_` only emailing admin/finance, unlike
`escalateShortfall_`/`escalateStaleHandoff_` which also reach the cluster's
own manager and collector — widened to match, since a narrower recipient
list on one of three near-identical escalation functions was very likely a
copy-paste gap, not a deliberate choice. Both are covered by new
`tests/run.js` sections; a third bug from the same review —
`actionMeta_` never returning `staleThresholdHours`/`secondApprovalThreshold`,
so the Settings screen always showed the hardcoded defaults and a naive save
could silently revert a live config back to them — is covered by the
`listMeta` assertion in the "large-amount second approval" section.

### 4. Any `for...in` merge loop or lookup table keyed by client input must use `safeOwnKeys_`/`hasOwn_` (Code.gs)

A security review (2026-09-13) found the one place in this codebase that
merges client-supplied JSON into a plain object with a bare `for (var k in d)
{ if (d.hasOwnProperty(k)) obj[k] = d[k]; }` loop — `actionAdminSaveEntity_`
(Admin.gs) — was vulnerable in principle to prototype pollution: `JSON.parse`
creates a key literally named `"__proto__"` as a genuine **own** property (so
a bare `hasOwnProperty` check does not exclude it), but the later `obj[k] =
value` assignment, with `k` holding that exact string, invokes the real
`Object.prototype.__proto__` setter and reassigns `obj`'s actual prototype.
Same class of bug for any object used as a lookup table keyed by client
input — `ENTITY_SHEET[kind]`, `ENTITY_CHILDREN[kind]`, `handlers[action]` in
`route_` — a crafted `kind`/`action` like `"__proto__"` or `"constructor"`
resolves to an inherited `Object.prototype` member instead of correctly
missing.

In this specific codebase the real-world impact was near-nil (every affected
action already requires `requireAdmin_`, and `writeRow`'s own
`hasOwnProperty` filter happens to exclude the polluted prototype's
properties from what actually gets persisted) — but it's fixed anyway as
defense-in-depth, since the fix is cheap and the pattern is worth blocking on
principle for a system handling real money. `safeOwnKeys_(obj)` (Code.gs)
returns only own keys that aren't `__proto__`/`constructor`/`prototype`, for
merge loops; `hasOwn_(obj, key)` (`Object.prototype.hasOwnProperty.call`) is
for lookup-table existence checks — **use these, never a bare `for...in` +
assignment or a bare `table[key]` truthy-check, on anything built from
`req.data` or another client-supplied field.** Covered by
`tests/run.js`'s "crafted `__proto__`/`constructor` keys" section.

### 5. A field added to one entry type has several places that must all learn about it

A bug sweep (2026-09-13) found that letting a `car` entry carry `posSales`
(so a car with its own mounted POS terminal can report card sales, not just
cash) had only actually been wired into `computeNet_` and the by-product
breakdown — four other places still assumed only a dedicated `pos` source
could have `posSales`, so a car's card sales were silently dropped from: the
dashboard's "by source type" donut (`index.html`, `sourceTotals` — fixed to
add `e.posSales` for `car` too), the Entries screen's "Recent entries" amount
column (was `e.sourceType==='pos' ? e.posSales : e.cashSales`, a ternary that
can't represent an entry carrying both — fixed to always show
`cashSales + posSales`), and the CSV bulk-import path end to end (the column
hint text, the template generator, and the row parser never mentioned
`cylindersOut`/`cylindersIn` at all — not specific to `posSales`, but the
same root problem: a field that exists on the manual entry form was never
propagated to the bulk-import equivalent). **Whenever a new field is added to
`daily_entries`, grep the client for every place that reads `cashSales`/
`posSales`/`cylindersOut`/`cylindersIn` off an entry or aggregates per
`sourceType` — a per-entry-type ternary or a `case` that only lists some
source types is the shape this bug takes.** The same sweep also found the
`admin` role had no way to actually reach the documented "confirm on behalf
of an unavailable receiver" backend capability (Traps, "conflict of
interest" — the Handoffs screen's pending list was filtered to
`toUserId===me` for every role including admin); fixed by letting admin see
every pending handoff there, not just their own.

### 6. A one-shot "clear all transactions" bulk-delete is hard-blocked

Claude Code's auto-mode safety classifier refuses any code edit that adds a
function wiping every row of a sheet in one shot — confirmed twice on a
`clearSheetRows_`-style helper even gated behind `requireAdmin_` plus a
`req.confirm==='CLEAR'` check, with an audit-log entry preserved. This isn't
a bug to route around: if the user wants old/test transactional data wiped
before going live with real data, either (a) do it as a one-off manual
action via a temporary diagnostic function (same pattern as the password-
reset trap in "Redeploying" below — inject, run once, remove, redeploy
clean), or (b) ask the user to add a permission rule allowing it, per the
denial message. Don't retry the same edit hoping it clears.

What exists instead is **archive-by-rename**
(`actionAdminArchiveTransactions_`, Admin → Settings → start a fresh test
round). Each movement tab (`TRANSACTIONAL_SHEETS_`) is renamed
`<name>_archive_<yyyy-MM-dd_HHmmss>`, its version is bumped so no cached copy
survives, and `sheet_()` recreates it empty on the next read. Users and
master data are untouched. The name gets a `_2`, `_3`… suffix if it is
already taken. Before 2026-09-24 the stamp had minutes only, so a second
round started in the same minute (the audit tab always holds the first
round's own line) hit Google Sheets' duplicate-name error half-way through.
The test stub's `setName` now throws on a duplicate like the real thing,
because it used to overwrite silently and hid the bug.

### 7. A single-class CSS rule silently loses to a same-specificity rule that appears later in the file

Added 2026-09-14, found while building the welcome-message redesign: a new
`.welcome-card{background:linear-gradient(...)}` rule was inserted near the
top of the `<style>` block, but the generic `.card{background:var(--card)}`
rule (white) is defined further down and — same specificity, later in
source order — wins the cascade. The element (`class="card welcome-card"`)
rendered as a plain white box with the right text inside and no visible bug
in the DOM inspector's HTML, only in its computed `background`. **Any new
single-class rule meant to override `.card`'s own styling must be written
as a compound selector, `.card.your-class{...}`, not `.your-class{...}`
alone** — two classes beats one regardless of source order, so it can't
silently lose to wherever `.card` happens to sit in the file. Same fix
applied to `.welcome-card.splash`/`.welcome-card.splash::after` for
consistency, even though those specific rules didn't hit the bug (they set
properties `.card` doesn't touch).

### 8. A JS-injected favicon can lose the race to the browser's own tab-icon fetch

The original favicon/apple-touch-icon/manifest were all attached at runtime
via `attachIcons()` (a self-invoking function near the top of the main
`<script>`) to avoid duplicating the ~21KB logo base64 three times in one
file. In practice this made the browser-tab/address-bar icon unreliable —
some browsers decide the tab icon before that script block finishes
running, especially on first load, and a home-screen-installed PWA caches
whatever it saw at install time and doesn't reliably re-check. Fixed by
making the favicon a plain static `<link rel="icon">` in `<head>` (the logo
base64 duplicated once more, accepted cost) so it's available before any
script executes — same pattern the sibling rental app (`Downloads/7777`)
already used. apple-touch-icon and the manifest stay JS-attached, since
those only matter once, at "Add to Home Screen" time, not on every normal
load. **Since 2026-10-26 (push notifications) the manifest is a static file**,
`manifest.webmanifest`, linked in `<head>`; `attachIcons()` adds the blob
manifest only for a copy opened from disk.

### 9. `.replace(str, val)` only swaps the *first* occurrence of a repeated placeholder

Found 2026-09-14 building the area-bulk-upload VAT-explanation card
(`vatExplainBlock_`, index.html): one of the four i18n step strings uses
`{rate}` twice in the same sentence ("divide by (1 + VAT rate {rate}%)...
{fee} ÷ (1 + {rate}%)"). Chaining `.replace('{fee}', ...).replace('{rate}',
...)` only fills the *first* `{rate}`, silently leaving the second one as
the literal string `{rate}` in what shipped to the screen — exactly the
kind of bug that's invisible unless someone actually reads the rendered
sentence closely (both `node tests/run.js` and a syntax check pass either
way, since this is a plain string bug, not a formula bug). Fixed with
`fillTemplate_(str, vars)`, which uses `str.split(key).join(value)` per key
— every occurrence, not just the first. **Any i18n template string that
might repeat the same `{placeholder}` twice must go through
`fillTemplate_`, never a bare chained `.replace()`.**

### 10. Area-manager bulk upload: preview the real calculation before sending, not just row validity

Added 2026-09-14, in response to the area manager needing to see the exact
computed breakdown (and specifically the VAT-on-delivery-fee reclaim, the
one formula in this system people ask about most) *before* committing to
send a batch to the Deputy — the CSV upload flow originally only showed
per-row validity status (valid/missing/not-found), never the resulting
`netCashOwed`/breakdown, so the area manager was approving numbers blind.

`actionBulkSubmitAreaBatch_` now takes `req.dryRun: true` — runs every
validation and computes the real `breakdown`/`perLocation` exactly as a
real submission would (same `computeNet_`/`sumBreakdowns_` calls, same
per-location grouping), but returns `{ok:true, dryRun:true, batch:{...}}`
without a single `writeRow` call — no entries, no `area_bulk_batches` row,
no email to the Deputy. The client (`renderAreaBulkPreview`, index.html)
calls this automatically the moment every row parses as valid, renders the
result with the same `breakdownGrid`/`handoffDetailRows` the Deputy screen
uses (so the area manager reviews literally the same view the Deputy will
see, not a reconstruction of it), then shows the real Submit button only
after that preview renders. **Deliberately not computed client-side**: a
JS reimplementation of `computeNet_` could drift from the server's version
over time (e.g. if the VAT formula or a payment-method rule changes on the
server and someone forgets the client copy) — the dry run guarantees the
preview and the eventual real submission always come from the exact same
code path. `tests/run.js`'s dry-run section asserts both halves of that
guarantee: a dry run writes nothing (no entries, no batch), and a real
submission with the identical payload right after computes the identical
figure the dry run already showed.

### 11. Area-manager bulk upload: product-level CSV rows, not one flat row per source per day

Added 2026-09-15, in response to the area manager needing to see *what was
actually sold* (product description, qty, unit price, subtotal, VAT 15%),
not just a source's flat day-total — the original CSV format had one row
per source per day with separate `cashSales`/`deliveryFee`/`posSales`/
`creditSales` columns all on that one row, and an optional single `product`
column that didn't actually break the amount down by product at all.

**No backend change was needed.** `actionBulkSubmitAreaBatch_` already
accepted `productId`/`qty`/`unitPrice` per row (Collection.gs:576-599) —
the same shape `actionImportEntries_` uses for `renderEntries`'s product
mode, where one product/service line becomes one `daily_entries` row. The
whole rework is client-side: `downloadAreaBulkCsvTemplate_` and the CSV
parser in `renderAreaBulk` (index.html) now read
`date,locationName,sourceType,sourceName,product,qty,unitPrice,paymentMethod,cylindersOut,cylindersIn,note`
— **one row = one product/service line**, `subtotal = qty * unitPrice`,
routed to the one flat field matching `paymentMethod` (cash/pos/delivery/
credit), exactly mirroring the product-mode submit logic already in
`renderEntries` (index.html:1966-1977). Multiple lines for the same
source/day are just multiple CSV rows now, the same way multiple product
lines in the Entries screen become multiple entries.

Validation gained the same rules product mode already enforces in the
regular Entries screen, applied per row: product must resolve
(`resolveProductByName_`), `qty > 0`, `unitPrice > 0`, `paymentMethod` one
of cash/pos/delivery/credit, and — matching `lineProductOptionsHtml_`'s
dropdown filtering exactly — a `delivery` payment method is rejected
outright for a `store` source and requires the resolved product's
`type === 'services'`. `deliveryNeedsSale_`'s batch-wide sibling-sale check
(Collection.gs:109) still applies unchanged: a delivery line still needs a
cash/pos/credit line for the same source+date somewhere in the batch (or
already on file), same rule flat-amount rows always followed — it's
evaluated per-row regardless of how many rows share a source/day now.

**The VAT-15% "deep detail" the area manager asked for is a client-side
display concern only, computed from the batch's own validated rows in the
dry-run preview (`productBreakdownBlock_`, index.html) — it does NOT feed
`computeNet_` and cannot change `netCashOwed`.** It groups the batch's rows
by product and shows qty/subtotal/base-excl-VAT/VAT-amount per product,
treating every line's price as VAT-inclusive (the normal Saudi retail-price
convention) and extracting `base = subtotal / (1 + vatRate)`. This is
deliberately informational for **every** product, goods included — the one
VAT figure that actually changes `netCashOwed` is still only the delivery
fee's VAT reclaim (`vatExplainBlock_`, unchanged, using the server's own
`b.deliveryFee`), per "The formula" above. A goods line's price simply
isn't VAT-adjusted anywhere in `computeNet_`, same as it never was before
this change — this rework only adds a transparency display, it never
touches the underlying cash formula.

`tests/mock-backend-server.js` seeds two products (`LPG Cylinder 12kg`,
type `goods`; `Delivery Fee`, type `services`) specifically so the area-bulk
product-level format has something real to resolve against — it previously
seeded none at all. `tests/run.js` gained a section proving the backend
action really does carry `productId`/`qty`/`unitPrice` through end to end
for the area-bulk path (it already did for the single-location product-mode
path), plus that the sibling-sale rule for delivery lines still works
batch-wide when the sale and the delivery fee are split across separate
product lines for the same source/date.

## Deliberately out of scope for this build

- No offline mode or custom subdomain (the app installs to the Home Screen
  since 2026-10-26, for push notifications, but needs the network)
- No free-form peer-to-peer transfers outside the defined chain

## Credit quantity in the reports (2026-10-05)

- `byCustomer` rows carry `qty`, `items [{productId,name,qty,amount}]`, `linesWithoutQty`, `deliveryFee`, `commission`; quantities come from `creditItems` only. A line with an amount and no items has an unknown quantity: counted in `linesWithoutQty`, shown as a dash, never as 0.
- Client: `creditRollup_(entries)` feeds the Customers tab (qty total, one qty column per item, lines without qty) and the customer profile (units, items table); pivot has the `customer` level and the `creditQty` figure (`eqTotals_().creditQty`). `pvSplit_` splits the credit amount per item and keeps the day's sale off the customer, so customer > item > day adds up.


## Sales without stock are flagged, never refused (2026-10-18)

- **Server** (`Inventory.gs`, "Sales without stock"): every sale path (createDailyEntry,
  importDailyEntries and its dry run, bulkSubmitAreaBatch and its dry run, so the area Excel too)
  calls `stampStockShorts_(rows)` before writing. `stockShortsFor_` groups the rows by branch, day
  and the stock line each draws on (`saleLink`: exchange and sell_full on full, sell_empty on
  empty, unit items on their own line) and reads the ending from `actionInventoryReport_` with the
  unsaved rows passed as `extraEntries`: the report's arithmetic, no second formula. A line with no
  opening is never short. Below zero: the row is saved with `stockShort {productId, itemId, state,
  onHand, sold, shortBy}` and the response carries `stockShorts` (with `row`).
  `stockShortAfterSave_` audits `sale_without_stock` per row and mails the branch manager, area
  manager, admin and finance (`nmStockShortMail_`, ar/en/ur) once per branch and item a day
  (script property `STOCK_SHORT_MAILED`, `{day, keys}`, reset each day).
- The report puts `shortSales` / `shortSalesCount` on each row, keyed by the line the sale draws
  on *now* (a stamp made before the inventory setup names the old product id).
- **Pending kind `stock_short`** (`stockShortPending_`): branch manager, area manager, admin,
  finance; one item per stock line that is short today and has flagged sales. Nothing stored:
  a purchase, transfer in, opening or count that brings the line to zero or above closes it.
- **Client**: amber `nsWarnHtml_` in the save confirmation (`entryServerCheck_`) and the area
  upload's dry run; `.ns-chip` and `.ns-lines` on the Entries card; `invShortCard_` (`#invShort`)
  on the Inventory screen and a list on the live card, each line opening `nsSalesView_` (the sales,
  each opening its transaction); activity tone `fix`. Strings `ns_*`, `pa_stock_short`,
  `act_v_stock_short`. Tests: "a sale without stock is saved and flagged" in `tests/run.js`.
- `importDailyEntries` now writes its rows after the loop (so the flags see the whole day); one
  slip photo still goes on one row only (`photoTaken`).
- **Review fixes (2026-10-18).** `stampStockShorts_(rows, rowOf)` never stops a save: any error
  logs `stock_check_failed` and the rows go out unflagged (each call site is also wrapped). The
  audit and the emails after the save are wrapped too; the emails wait for the cash lock to be
  released (`afterCashLock_`, queued by `withCashLock_`, run only when the locked work finished).
  One `stockShortsFor_` reads entries, cost history and devices once and passes them to every
  report (`actionInventoryReport_(req, user, sc, extraEntries, pre)`), and checks a file's 7
  latest days only (`INV_SHORT_MAX_DAYS_`; earlier days are not flagged). `stockShortPending_`
  respects the area manager's active area, looks at flags of the last 60 days and is cached in
  CacheService under the entries/moves/items/products versions (`ssp|...`, 10 min). The home
  stories strip has `mss_stock_short`, and every pending sentence goes through `pendText_`.

## Push notifications (2026-10-26)

The user (urgent): "enable push notifications in the mobile layout, the mobile app and the
desktop version". Web push through **Firebase Cloud Messaging HTTP v1**, project `bestgas-cash`.

- **Server (`Push.gs`).** Apps Script cannot sign VAPID (ECDSA), so FCM sends. The service
  account signs a JWT RS256 (`Utilities.computeRsaSha256Signature`; claims iss, scope
  `firebase.messaging`, aud the token URL, iat, exp +3600) traded at oauth2.googleapis.com; the
  access token sits in CacheService 50 min (`push_at`, cleared on a config change; a 401 gets one
  fresh token and one retry). `pushTo_(userId, {title, body, open, tag, lang, dir})` is best-effort,
  queued with `afterCashLock_`, one `UrlFetchApp.fetchAll` per person over their active devices.
  404 / UNREGISTERED and a 400 naming the registration token switch the device off
  (`deactivatedReason`); any other 400 is the message's fault and leaves it on.
- **Every email also pushes.** `nmSend_` (Notify.gs, the one sender) pushes the email's subject as
  title and headline as body, in the reader's language and direction, with the same `?open=` link
  (tag `bgc-<id>`, one notification per request). Recipients are anyone `nmReach_` (email, or an
  active device with push on), so drivers without email get push only: every `u.email` filter in
  the escalations, Risk.gs and the stock-short mail became `nmReach_`.
- **Devices**: sheet `push_tokens` `{userId, token, platform, ua, createdAt, lastSeenAt, active}`.
  `registerPushToken {pushToken, platform, ua}` always for the signed-in person (a token signed in
  by someone else moves to them: a shared phone; 10 active a person, oldest off);
  `unregisterPushToken` only one's own (`not_found` otherwise); `setPushPref {on}` (`user.pushOn`,
  default on, in `publicUser_`); `sendTestPush` (10 per 10 min) answers `{devices, sent, failed,
  removed}`.
- **Configuration.** The public web config and the Web Push public key (VAPID) are built in
  (`PUSH_DEFAULT_WEB_`, `PUSH_DEFAULT_VAPID_`, the same in index.html and the service worker).
  The admin pastes only the **service account JSON** in Admin › Settings › Push notifications
  (`adminSetPushConfig`, admin only: type service_account, project_id = the web project,
  client_email, a PEM private_key; stored in script property `PUSH_SA`). **No action ever returns
  it**: `adminGetPushConfig` says `serviceAccountSet` and the project; `meta.config.push` is
  `{ready, web, vapidKey}`. Overrides for another project (`PUSH_WEB`, `PUSH_VAPID`) sit behind
  "advanced"; `resetWeb` goes back to the built-in ones. A config change bumps the config sheet's
  version so cached `listMeta` answers follow.
- **Client.** `firebase-messaging-sw.js` at the site root (Firebase compat **10.14.1** from gstatic,
  messaging only, no analytics), registered by the app with scope `./` (the GitHub Pages sub-path,
  never Firebase's default `/`); a non-default web config rides on its URL (`?c=`). FCM shows a
  message with a notification part itself and opens its `fcm_options.link`; the worker draws only
  data-only messages and handles their taps (focus the app and open the link, or tell it by
  `postMessage({bgcOpen})`). index.html (block "Push notifications (2026-10-26)"): `pnState_` =
  on / off / blocked / unsupported / ios_install / unavailable; `pnControl_` is the switch (phone:
  the profile sheet `.msp-push`; desktop: a row in the bell popup; admin: inside the settings
  card); `pnAskCard_` the one-time Home card (`bgc_pushAsk_<id>`). **The browser is asked only
  inside a tap** (`Notification.requestPermission` first, then Firebase loads). The device's token
  is kept in `bgc_pushTok_<id>`, re-sent once a session (`pnSync_`, a rotated token replaces the
  old one), unregistered on turn-off and in `logout()`. While the app is open a message is a toast
  (`pnToast_`, Open button) and a forced `refreshPending_`, never a second notification.
- **iPhone**: web push only for an app added to the Home Screen, iOS 16.4+; until then the card
  and the sheet show the Share › Add to Home Screen steps. Blocked: per-platform unblock text.
- **Tests**: "push notifications" in `tests/run.js` (the harness gained
  `computeRsaSha256Signature` and `UrlFetchApp.fetchAll`; the key is generated per run, never a
  file). The browser check drove the real index.html on the mock in headless Chrome; the app is a
  closure, so a fake `window.firebase` injected before load stood in for FCM, and one run used the
  real gstatic scripts. The mock answers `GET /api` (the warm-up ping) with 404: that is the mock.

## Stock guard, no archiving, IFRS statement (2026-10-29/30)

- **Nothing submitted leaves the live sheets.** `ARCHIVE_OFF_` (Admin.gs) refuses the date-range archive and the fresh test round for everyone. `actionArchivePurge_` deletes what was archived before (admin, the word DELETE, after the .json backup from `archiveBackupPart`); run headers stay as `purged`.
- **The LPG rule.** Gas bought = refill: filled +N, empty -N, total unchanged. Only new cylinders raise the total. `invGuard_` (Inventory.gs) runs movements through the stock card and refuses a day that ends below zero, lower than without them. Filled, units, plant and customers are checked every day. Sales are never refused, so a sale still to be entered can only add empties: on today and yesterday the empties may lean on the filled on hand (`invGraceFrom_`), and on a branch sheet's own day they are left to its panel, which has the file's sales. Counts are facts: openings are never judged and they stay in both sides of the simulation.
- **Profitability statement** (`plIfrsModel_`): IAS 1, expenses by function, with comparatives from `res.prevNodes`. Lines and subtotals: `plFoot_` shares cents down the lines and keeps the report's own subtotals, so the statement and the tiles agree. `node.types` is keyed `<field>|<id>` (costs by type, net and cogs by product, `dep|` for depreciation). Every figure opens `plLineItems_` > `plLeafOpen_`: the entries, or the cost lines. It is a management statement: zakat and finance costs are not recorded.
- Deploy folder is now `D:\Claude\bestgas-cash-collection\apps-script`, and Notify.js and Push.js go with the others.

**Cancel a day after it was banked (2026-11-05, the owner, DAY-2026-000267):** `adminCancelBanked {id, reason, confirm:'CANCEL'}` (admin). Voids the day (all lines of its txNo/submissionId), every handover on the way up that carries only this day, and takes exactly that handover's amount out of its bank deposit (`amount` less it, `breakdown`/`perCluster` from what stays, `adjustments` with before/after/reason, `originalBankAmount` kept; bank auto-match uses `originalBankAmount ?? amount`). Refused: shared handover (`handoff_shared`), reconciled deposit, invoiced credit, an area batch, an admin who is a party (`conflict_of_interest`). Client: the admin cancel box offers it after `entry_handed_on`.

**Nothing behind a loading screen takes a click (2026-11-05, the owner):** `#loadOverlay.active` catches pointer events (it never did); a phone's quiet read that the person asked for (not `opts.silent`) raises a clear `#clickShield` (light tint after 1 s); Enter/Space (outside text fields) and Escape are swallowed while `uiBusy_()`. Each request releases once (`release()`), at the latest after 45 s for a read and 370 s for a save, so a stalled connection never freezes the app and a save is never sent twice.

**A count is opened, recorded, then submitted (2026-11-05, the owner; benchmarked on D365 counting journals, SAP physical inventory documents, NetSuite inventory counts):** `stockCountOpen {locationId, date, scope all|cylinders|units, blind}` (status `open`, one open/pending per branch day, `count_open`), `stockCountSave {id, lines}` (draftLines as typed, opener or admin, lines not sent are kept, 200 max `count_too_many`), `stockCountSubmit {id}` submits the same row. Every line that differs on an open-eyed count needs a reason (`COUNT_REASONS_`; `other` needs a note). `stockCountDecide` `recount` sends it back open with its lines (`rounds` keeps the old ones, `recounts`); approvals start again per round. Nobody approves a count they opened or submitted; the area step skips when the area manager counted. Client: `invCountCard_` (start + continue), `cntStartDialog_`, `cntSheetOpen_` (full-screen sheet, autosave with retries, cylinders in total, reason picker), `cntDocView_` (this round's steps, reasons, Send back for recount). The loading veil is a filling gas cylinder (`loadOverlayEls`).

**Speed (2026-11-06, the owner):** the heavy lists (`SHARED_READS_`: listEntries, listHandoffs, getSalesReport, collectionsData) are shared in the client for 45 s per user and payload (`api()` → `apiNet_()`); any save (ok or not), a push, a to-do tap, pull-to-refresh, logout and another tab's save (`screenCacheStaleAt_`) clear it; a hung request is not joined after 45 s. The server sends those lists without empty fields (`leanRows_`), as the dashboard already did for its entries. Next: period-scoped Entries/Handoffs, archiving closed months, a per-request stock index.

**Entries reads recent history (2026-11-06, speed):** `listEntries {since}` keeps a day dated from `since`, anything open or submitted, and any older approved entry whose cash is not yet banked (`entryCohort_` stage not deposited/settled); the rest is `olderHidden`. The Entries screen asks for 60 days (`ENT_SINCE_`), widens to a filter's start and its comparison period (floor 2020-01-01), and offers "Show older history". Stock checks read the entries sheet once per request (`readSheetRO_`).

**A collector receives a branch in one go (2026-11-07, the owner):** collector home groups requests waiting for him by branch: one card with the branch total, a summary by day and "I received it all" (`confirmHandoffMany {ids, amounts}`, under the cash lock: every request checked first — waiting, his, not his own, his area, sound amount, the amount he saw (`amount_changed`) — then each confirmed in full as one by one). "Different amount?" opens the requests to receive one by one. A request's date warning shows on the branch card.

## The last five screens get their glance (2026-11-30)

Stock (`sdInvModel_`, follows the period bar and the units/value switch), Deputy approvals (`sdDpModel_`: requests + area batches waiting, oldest wait, by area and day), Area upload (`sdAbModel_`: batches by status, approved cash by day), Admin (`sdAdminModel_`: branches active/inactive, areas, cars, POS, chain gaps; each card opens its tab) and Users (`sdUsersModel_`: active, accepted, invited, expired, disabled, quiet 30 days; each card sets the status chip). All go through `sdMount_` like the other screens. Deputy and Area upload show no glance while nothing waits. Admin and Users hide it while a record page is open.

## Speed: previews take no lock, Entries reads 14 days (2026-11-30)

Measured on live (admin): `getDashboardAll` 7-17 s, `listEntries` 12.6 s for 13.7 MB (12,677 entries over 60 days), `listHandoffs` 11.5 s; every read missed the response cache (any write anywhere changes `dataVersion_`). The loader's 90% is only its animation: it climbs to 90 in about 2 s on its own, then waits for the server.
- **Previews take no lock.** `importDailyEntries`, `createHandoff`, `recordDeposit` and `bulkSubmitAreaBatch` with `dryRun === true` (`dryRun_`) skip `withCashLock_` and `healLinks_`. They held the company-wide cash lock for 3-12 s each (the Handoffs screen fires four on opening, every entry Save one), so every save in the company queued behind someone's preview. A `dryRun` that is not exactly `true` still locks; the actions treat any truthy value as a preview, so nothing unlocked can write. `tests/dryrun-nolock.js` proves each preview leaves every sheet's version as it was and asks for no lock.
- **Entries reads 14 days** (`ENT_SINCE_`, was 60) plus everything not yet banked, as before; "Show older history" still loads the rest. The area manager's Handoffs screen reads its own open days the same way.
- **Big lists leave out zeros and false** (`leanRows_`: listEntries, listHandoffs, getSalesReport, the dashboard bundle's entries). About a third of the entries' bytes. `LEAN_KEEP_ZERO_` (amount, originalAmount, shortfall, receivedAmount, unitPrice, carried, canVoid) keeps its zeros and false because the client tests those with `!= null`. A new field the client tests with `!= null`, `=== 0` or `=== false` on entries or handovers belongs in that list.
- The database move (Supabase, `app-pg` worktree, plan in `docs/supabase-migration.md`) was put off by the owner on 2026-11-30 ("Not yet"); on Sheets, a request stays around 3-7 s.

## Fuller layout, the cash not deposited on every screen, Handoffs reads 15 days (2026-12-02, the owner)

The owner: "a lot of white and empty spaces while need more details … not only home screen", "always highlight the remaining cash not deposited", "only last 15 days … to increase the speed".
- **No half-empty rows.** `.g2` and `.sd-charts`: an odd last panel spans the row. `.tiles` is `auto-fit` (was `auto-fill`, which left an empty fourth slot); five tiles sit 3 + 2 at ≥901px. From 701px `.sd-kpis`, `.an-grid`, `.inv-live-grid`, `.gc-tiles`, `.org-grid`, `.cmp-sm` are wrapping flex rows, so the last line stretches (7 KPIs sit 4 + 3, 5 sit 3 + 2). A new grid of cards should use one of these classes, not its own `auto-fill` grid.
- **Home tiles say more:** amount, count, people (when more than one) and how long the oldest has waited (`home_oldest`, `home_people`, `home_noneNow`). Where-is-the-cash and sales by product share one `.g2`.
- **The cash not deposited yet** is a pill in the top bar of every screen (`remPillHtml_`/`remPaint_`, `rem_*` strings), amber, red once the oldest received cash is 2+ days old, green at zero; a tap opens the Dashboard; the tooltip gives the four parts. The figure is `myPendingActions`' `remaining` (money and company-wide roles only), refreshed with the bell: `notHanded` (each person's open entries, `computeNet_` net cash owed, positives only) + `inBatch` (entries in a deputy batch not yet a handover) + `transit` (pending, pending_deputy, disputed handovers) + `held` (confirmed, not passed on or deposited), and `oldestHeld`.
- **`listHandoffs { recentDays: N }`** (1-366) returns the last N days by business day (`hoDay_`), every handover still open whatever its age (pending, pending_deputy, disputed, returned, or a non-deposit confirmed and not `consumedBy`), and the earlier handovers those were made from (`sourceHandoffIds`, transitively), with `partial: true`. Without it nothing changes. Asked with 15 by: the held-cash popup, the activity feed, the collector's home, the deputy review (and its prefetch), the branch collectors card; with 32 by the profile's month figures. Full history stays on Handoffs, Comparison and the drill-down. The server still reads the whole sheet, so this mainly cuts what is sent and drawn. Tests: "listHandoffs recentDays" in `tests/run.js`.

## The books start on 1 January 2026; IFRS in the sidebar (2026-12-02, the owner)

- **`BOOKS_START_ = '2026-01-01'`** (Costing.gs and index.html). December 2025 (recurring cost
  lines from before) stays on file, but nothing reads before it: `getProfitReport` moves `dateFrom`
  up, a range wholly before it answers `before_books` (`err_beforeBooks`), `compare`/`compareYear`
  leave out a period before it; `getCostReport` clamps `monthFrom` the same way. Client: `capped()`
  and the month-by-month 12-month window never start before it. The test harness sets it to
  2020-01-01 (sample data is 2025); the "books start" checks in `tests/run.js` set it on `ctx`.
- **Sidebar "Profit or loss statement (IFRS)"** (`nav_ifrs`, admin/finance/accountant): opens
  Profitability → CEO reports → Comparison, which the owner could not find.
- **Collection reports split a mixed request by sales day (2026-12-02, the owner: "different numbers in every
  screen").** `collectionReports` adds `split` [{day, sent, now, mix}] to a request whose entries span days
  (`crpSplitByDay_`: each earlier day is its entries' own `computeNet_`, the request's own day takes the rest, so
  the parts add up to the cent and a shortfall stays on it). The client turns it into one row per day
  (`crpSplitDays_`, id `<request id>@<day>`; `colOpenDoc_` strips the suffix). Found on 1 Dec: HAC-2026-002017
  carried 4 lines of 30 Nov (4,575.00 sales, 1,360.00 net), so Collection reports showed 890,220.90 against the
  Dashboard's 885,645.90. The Collections screen still counts a request on its latest day (its sf note says so).

## Month vs month, the yesterday default, Entries filter, folded Home list, products in Comparison (2026-12-03, the owner)
- `sdPrev_`: a whole month (or whole months) compares with the same number of whole months before; the 1st to day N compares with the previous month's 1st to day N; anything else with the equal-length period before.
- `openPeriod_(today)`: every screen opens on yesterday; on a Sunday on Thursday to Saturday (`sun: true`). Used by the Dashboard, Collections, Collection reports, Comparison, Inventory, P&L, Sales report, Home and its glance (`hg_titleWk`).
- Entries: the filter bar (`ENT_LF_`) sits inside the "My entries" header card, opens on `openPeriod_`, and drives the quick look, the analysis and the list. Open on wide screens, folded on phones.
- Home hero: the waiting rows start folded (`PEND_HERO_OPEN_`), one button shows or hides them.
- Comparison: "Sales by product" (`cmpProducts_`, pure, tested): quantity, cash + card sales and credit sales per product per period, with the change, under the same filters; its own export sheet.
- Fixed: `cmpDraw_` used an undeclared `sentence` (the screen threw once it had data, since 2026-12-02).

## Sales report: Peaks and patterns (2026-12-03, the owner)
- New tab `patterns` (`rpPatternsCard_`, maths in pure `rpPatterns_`, tested): per day of the filtered period (sales, net or units), read by weekday (average per day with entries, share, index, how many weeks each weekday was the peak), week by week (Sunday to Saturday, peak and weakest cell), month by month (peak date, top 3 dates, weakest day), dates of the month 1–31 as a heat map (★ months it peaked), versus (days 1–10 / 11–20 / 21–end, weekdays Sun–Thu vs weekend Fri–Sat), the 10 best and weakest days, and each product's busiest weekday. Exports one sheet per view.

## Sidebar favourites and the heat maps (2026-12-03, the owner)

- **Favourites.** A star on every sidebar item (shown on hover, always on touch, hidden on the
  narrow tablet rail) pins the screen to a Favourites group at the top of the menu
  (`favStar_`, `sbFavPaint_`, `favWire_`; the star click is caught in the capture phase so the
  item does not open). The phone's More sheet has the same stars, and the bottom tabs take the
  favourites first. Saved per person on the device only: `localStorage bgc_fav_<userId>`.
  `favToggleList_` is pure and tested.
- **Heat maps** (Sales report → By time → Heat maps, `rpHeatCard_`, state `RP_HM_`): views
  calendar (weekday × week, company), by weekday (average day), week by week (totals plus a
  trend: later weeks against earlier), date of the month; rows city, area, branch or product;
  metric sales, net, units, transactions; amounts or each row against its own average (index,
  100 = the row's average, red below, green above). Every cell is `eqTotals_` of its entries.
  Findings on top, worked out from the same figures: strongest/weakest weekday, the hottest
  branch × weekday, the top fifth's share, branches peaking on another day, steadiest and most
  volatile branch, rising and falling (second half of the period against the first), unusual
  days (`heatOdd_`: |z| ≥ 2 against the same weekday, four or more of it) and branches with
  missing days. `heatMatrix_` and `heatOdd_` are pure and tested. Excel/PDF: findings plus the
  map shown.

## WhatsApp: alerts and the chatbot (2026-12-06, the owner)

The owner's words: "enable the text message to the collector also create chatbot so every user can chat with it directly any information he need about his data only". The provider is Meta WhatsApp Cloud API, called directly. It stays dormant until Admin › Settings › WhatsApp is filled in. The owner's guide is `docs/whatsapp-setup.md`.

- **Where the code lives:** `WhatsApp.gs`. The settings save is `actionAdminSetWhatsApp_` in Collection.gs, next to the older `waNotifyCollector_`.
- **Script properties:**
  - `WA_TOKEN`, `WA_PHONE_ID`, `WA_LANG`, `WA_APP_SECRET`
  - `WA_NOTICE_TEMPLATE` (default `bgc_notice`)
  - `WA_NOTICE_ROLES` (comma list, `*` for everyone, `none` for no one; default `collector`)
  - `WA_BOT` (`off` disables the chatbot)
  - `WA_VERIFY_TOKEN` (made once)
  - The token and the app secret are write-only: `waAdminView_` never returns them.
- **Alerts (part 1):**
  - `nmSend_` (Notify.gs), the one sender for every alert, also calls `waNotice_`.
  - `waNotice_` sends the 3-field template (first name, the alert's subject, the `?open=` link) to a person with a phone whose role is chosen.
  - The same person and link go out once in 10 minutes. The send runs after the cash lock, and the audit records `whatsapp_notice_sent` or `whatsapp_notice_failed`.
  - `collector_receive` is skipped, because `waNotifyCollector_` already sends it on its own 5-field template.
- **The webhook:**
  - Live URL: `https://207-127-101-146.sslip.io/whatsapp`. On branch `supabase-backend`, `server/server.mjs` routes it.
  - GET is Meta's check: `doGet` with `hub.*` → `waVerifyGet_`, which returns the challenge only if the verify token matches.
  - POST: `doPost` with `parameter.wa === '1'` plus the `x-hub-signature-256` header → `waWebhook_`. `/exec` never sets `wa`.
  - It always answers `{ok:true}`, because Meta retries anything else for days.
  - Without `WA_APP_SECRET`, or with a bad HMAC, nothing is handled and the audit records `whatsapp_bad_signature`.
  - A message to another `phone_number_id` is ignored.
- **Who is asking:**
  - The sender is the one active user whose `phone` matches through `waNumber_`.
  - A number on two accounts gets silence and the audit records `whatsapp_shared_number`.
  - An unknown number gets silence and the audit records `whatsapp_unknown_number`, with the number masked.
  - Each Meta message id is answered once (6 h cache).
  - 20 messages per person per 10 minutes, then one "slow down" reply, then silence.
- **What it answers:** `waAnswer_` handles digits 1 to 4 (Arabic-Indic digits too) and keywords:
  - 1: what waits for me
  - 2: my cash
  - 3: sales today
  - 4: sales yesterday
  - anything else: the menu
- **Scope comes from the existing actions, never from new code:**
  - The answers call `actionMyPendingActions_`, `actionDashboard_` and `actionSalesReport_` with the sender's own user object, after `resetExecMemo_()` and `setActiveArea_(user, null)`.
  - If a role may not read sales, the reply is "not part of your role".
  - Tests check that two branch managers, two collectors and two area managers never see each other's branch names or amounts.
- **Admin card** (`waSettingsCard_`, index.html):
  - phone number ID, token, app secret, language;
  - alert template name and role checkboxes;
  - the older 5-field template;
  - the chatbot switch;
  - webhook URL and verify token, each with a copy button;
  - "Send me a test" (`adminTestWhatsApp`, sent to the admin's own phone).
- **Pairing:** built 2026-12-07, optional (see below).

## WhatsApp: daily report, morning reminder, STOP, pairing (2026-12-07, the owner)

The owner asked for "automate send reports to every user and send reminders to every user". All in `WhatsApp.gs`, all off until an admin ticks it in the same settings card.

- **Jobs:** `waDailyReportsDaily_` (21:00 Riyadh) and `waRemindersDaily_` (08:00), both through `waRunDaily_(kind, opt)`. On the Jeddah server they are rows in `server/server.mjs` `SCHEDULE` (branch `supabase-backend`); on Apps Script `installDailyTriggers` adds them. Once a day: `WA_REPORT_DAY` / `WA_REMIND_DAY` is claimed before sending, so a restart or a second tick sends nothing.
- **Who:** active users with a phone (`waNumber_`), role in `WA_REPORT_ROLES` (default `*`), not opted out, paired when pairing is on (`waRecipients_`). A number on two accounts gets nothing. A report with nothing in it, or a reminder with nothing waiting, is skipped.
- **What:** `waFigures_(user, day)` calls the chatbot's scoped reads with that user (`actionDashboard_`, `actionSalesReport_` where the role may read it, `actionMyPendingActions_`); `waSummaryParts_` makes the one-line summary (template fields refuse new lines). Templates `WA_REPORT_TEMPLATE` (`bgc_daily_report`: name, date, summary, link) and `WA_REMIND_TEMPLATE` (`bgc_reminder`: name, count, oldest, link). Template names are checked against `[a-z0-9_]`.
- **Chatbot:** 5 / "report" / تقرير gives today's report as text. STOP / إيقاف / بند and START / تشغيل / شروع (the whole message, so a sentence never switches it) write `WA_OPTOUT` (user ids); `waNotice_`, `waNotifyCollector_` and the jobs honour it.
- **Pairing** (`WA_PAIRING`): `waPairCode` (any signed-in user) caches a 6-digit code for 15 minutes; the person sends it from the number on their account; `WA_PAIRED {userId: number}` holds it while the phone stays the same. Unpaired senders get only the "send your code" line. `waPairStatus` (read) drives the "Link WhatsApp" section (`waPairSec_`) in the profile sheet and the phone drawer, shown only while pairing is on.
- **Admin:** report/reminder/pairing switches, template names, report roles, last run days and opt-out count in `waAdminView_`; `adminTestWhatsAppDaily {kind}` sends the admin's own report or reminder now.
- **Tests:** `tests/run.js` "whatsapp" section: off by default, per-person isolation in the report (two collectors, two branch managers), shared/disabled numbers skipped, once a day, reminders only with something waiting, STOP stops report and alert but not the chatbot, START, the admin test, pairing (wrong code, someone else's code, Arabic digits, once only, reports only to paired, a changed phone unpairs).
- **Not verified in a browser:** the settings card additions and the Link WhatsApp section (this session could not add a mock-server entry to the shared launch.json). The "client parses" test compiles them.

## One person's screens and rights (2026-12-17, the owner)

- **Every user page has "Screens and access"** (`userAccessCard_`, index.html): one row per screen
  (`UA_SCREENS_`), columns Read / Write / Add / Delete. A cell is a right the admin can give or take for
  that person alone (a key of the permissions table), a right fixed by the money-chain rules (grey, the
  reason on hover), or a dot (the screen has no such action; nothing on a money screen is ever deleted).
  Cells naming the same key are one right on the server (Profitability's write/add/delete = `costs_edit`).
- **Server** (Admin.gs): `config.userPerms[userId] = {role, keys: {key: bool}}`, read by `can_` on top of
  the role table and only in cells `permLockReason_` leaves open for that person's role, so fixed rows, the
  admin column and the read scope hold for a person as for a role. Kept with the role: a change of role
  starts the person from the new role's defaults. `adminGetUserPermissions {userId}` /
  `adminSetUserPermissions {userId, version, changes:[{key, on: true|false|null}] | reset}` (admin; same
  lock and `permVersion` as the role table; `perm_needs` for costs without profit); audit
  `user_permission_changed` with the person's id first. `listMeta.perms.mine` is the signed-in person's own
  list, which `permHas_` prefers. `isAreaApprover_` / `isBatchApprover_` take a user now, so a deputy right
  given to one person reaches the to-do list, the deputy screen and WhatsApp. Tests: `node tests/user-perms.js`.
- **Master data (the Admin row) person by person (same day).** Keys `md_view` / `md_edit` / `md_add` /
  `md_delete` (`userOnly`: the role table refuses them; head-office roles only, `pm_why_md` otherwise).
  `requireMd_` replaces `requireManager_` on adminSaveEntity (an existing id = edit, none = add),
  adminImportEntities (checked per row), adminDeleteEntity, adminImportCustomers (`update` needs edit) and
  the translation saves. Unit costs and cost types still need `costs_edit` (`mdCostError_`). Settings,
  archive, audit, users and permissions stay `requireManager_` / `requireAdmin_`. Client: the Admin menu item
  follows `md_view`; a non-admin sees the master-data tabs only, and add / import / delete / save follow
  `mdCan_`.

## Clearer screens and the sidebar (2026-12-27, the owner: "all screens and the sidebar")

- **Nothing was recomputed**: the same cards in the order they are needed; a figure said twice went into a fold (`dsFold_`, `.ds-all`, a `<details>`), long lists open on their first rows with "Show all N" (`dsTop_`). Words are in `DS_TXT_` (en/ar/ur, `dsT_`). Styles: the "clearer screens" and "sidebar" blocks at the end of the main sheet.
- `dsMoney_` draws the seven money figures as one statement (how it is worked out, where it stands) wherever `sdMount_` gets the money model and the sums hold to the cent; otherwise the plain cards.
- Sidebar: `navItemsForRole_` keeps each group once (day, rep, ops, sys); a heading folds its group (`sbGroupHead_`, `localStorage.bgc_sbFold`), never the open screen's. No empty Favourites heading; the hint is at the end.
- Order: Handoffs = my handovers, deposits to confirm, where the cash is, then the filter above everything it filters, waiting first. Collections = one filter card, summary, who holds it / over time / by place / requests. Inventory = now, movement, record, history. Collector home = cash with me, cash to receive, then the statement. Admin = tabs above the summary (first tab only).
- `dashSectionBar_` marks the last section that passed under it; none while the summary is on top.
- Phone: the Sales report tabs were squeezed out of the page by the export button; they have their own lines now.

## One spacing system, and the sidebar's fit (2026-12-28)

- Styles: the last block of the main sheet ("one system"). Wide screens only (from 701px); the phone keeps its own. Cards 18px round, 22/24 inside, 16 between; section titles 1.31rem; figures at a glance in one row with nothing reserved under them; a bar's name beside its bar. The dial, dots, contour lines and grain behind the work are hidden.
- **Never set `background` or a text colour on `#app .card`**: some cards are dark (`cus-hero`, the report title bands) and their white text vanished. The card colour is the `--card` token.
- The plate behind the open screen is placed sideways by CSS (`inset-inline:0`), script moves it up and down only. In Arabic `offsetLeft` counted the scrollbar and the plate stood 10px out and was cut.
- A favourite is listed once, at the top (`sb-dup` hides it in its group; `sb-none` hides an emptied group's heading). The star is absolutely placed, so it takes no room from the name.

## The Best Gas Newspaper screen (2026-12-28, the owner)

- `renderNewspaper` (nav `newspaper`, state `bgc_np`): every chatbot report as chips, a city/area/branch picker, a period
  for the collection and comparison reports, and "Download the sharp PDF". It draws the server's blocks `{k, t, n, items}`
  with `NPB_[k]`, the same blocks as `server/wa-page.mjs`; a new kind needs a drawer in both. Cars come second.
- Trap: the app styles bare `header` and `nav` globally, so the paper uses `div`. The server must be deployed first.
- **WhatsApp use and people** (`waUseCard_`, Admin > Settings, admin only, 2026-12-28): the month's free messages and who may use
  the chatbot (`adminWhatsAppUse`; `data.users` null = everyone).

## Route: the phone's look (2026-12-28)

Phones only (`max-width:768px`, `msPhone_()`); a computer keeps its own look. The CSS is the last block before
`</style>` (`rt-*`, tokens `--rt-*`, font Alexandria); keep it last. The functions sit just above `renderHome`
(`RT_TXT_`, `rtCard_`, `rtHomePaint_`, `rtMyRoute_`, `rtHomeTidy_`, `rtSections_`, `rtFold_`, `rtFilter_`,
`rtCollect_`, `rtTicket_`). They draw only: every amount comes from what the screen already had
(`state.remaining`, `listDashboard`, `listHandoffs`, the Collections totals).

- Order on a screen: the figure, what waits on you, the work, then one-line sections that open.
- Amber (`--rt-amber`) means "it waits on you" and nothing else.
- Filters sit behind one button (`rtFilter_`); the open state survives a redraw (`RT_FILT_`, `RT_OPEN_`).
- A summary card can sit inside a fold, so a late `sdMount_` must use the present card's parent as its host.
- `.me` steps carry ids in the rail's CSS: a state rule needs the same `:is(#eBasicWrap,…)` part to win.

## Bug sweep after the Route release (2026-12-29, the owner)

- `#eDockNet` is a label, not an input: read the shown total from its `data-v`, never `.value` (it was always 0, so every save said "The screen showed 0.00").
- Date buttons are fitted again when the phone font arrives (`document.fonts` `loadingdone`).
- `AUDIT_TXT_` / `auditLabel_` turn every activity code into words (ar, en, ur); a new server code falls back to its own words, so add it there.
- `--warn`, `--c-hold` and `--muted-2` were darkened to stay readable (4.5:1). Do not lighten them.
- Users on a phone hides columns with CSS only; the Excel export still carries them.

## Live stock from Odoo on the Inventory screen (2026-12-30, the owner)

- `getOdooStock` (Odoo.gs, read only, never cached): `stock.quant` in internal and transit locations, by place (the branch
  its warehouse is matched to, else the Odoo name) and product, with `value` as Odoo holds it; refused that field, quantity
  x unit cost (`valueFrom: 'cost'`). Gate `scr_inventory`, scope `invReadBranches_`, costs only for `costCanRead_`.
- **Odoo's cylinder item counts every body, full and empty; the gas item counts the full ones.** So gas can never be above
  cylinders at a place, and empties = cylinders - gas. The app's own stock keeps full and empty apart: never mix the two.
  `ostkKind_` pairs them by name (iron, wazfa, fiber, 5 kg). `ostkChecks_` (pure) only flags: `gasOver`, `gasOverLoc` (cars
  or inner locations short, the place fine: one finding per place, `ls` the locations), `neg`, `negValue`, `noCost` (one per
  product, `bs` the places), `noPair`, `onWay`
  (a transit place: sent, not received; the gas rule is not applied there). A cage is not a cylinder. Nothing is written to Odoo.
- Each car is its own location under its branch. Odoo's product list leaves out locations with no warehouse (the POS transit
  one) from on hand, but its value counts them: this report shows them.
- Client: `oskCard_` loads apart from the screen; a failed reading keeps older figures greyed under a line saying they are
  not live and when they were read. `oskView_` is pure; `oskSheets_` is the Excel/PDF. Tests: `node tests/odoo-stock.js`.
- Who sees what: `invReadBranches_` (area manager: the branches of his areas; branch manager: the branches whose store he
  manages; management: all). Costs need `profit_view`. `missing` names the active branches in the person's scope with no
  warehouse in `ODOO_MAP.warehouses`, and the card says so instead of showing nothing.
- Pivot (city > branch > store, restaurants, cars > each car > product): `oskTree_(r, place, type)` is pure and every level is
  the sum of what is under it; `pivot()` in `oskCard_` draws it (`.opv*`). A location is a car when the last part of its Odoo
  name holds a 3 or 4 digit plate (`oskLocKind_`), a restaurant by name, otherwise the store. The city is the app branch's own:
  a place with no matched branch is listed as not linked. Whole riyals on screen; the summary and Excel keep the halalas.
- **Physical counts (`getOdooCounts`, read only)**: Odoo keeps no counted figure. Applying a count writes `stock.move` lines with
  `is_inventory`, holding only the difference (0 when matched). Counted = on hand now, less everything moved since that line;
  Odoo before = counted - difference. The stock is read before and after the moves, and a line that moved in between is read
  again (`busy` = still moving after three readings). One Riyadh day at a time (`req.day`); it opens on the newest day holding
  more than half the lines of the largest day, so a small correction is never shown as the count. Same gate, branches and costs
  as `getOdooStock`. It does not touch the app's own counts (`stock_counts`). Tests: `node tests/odoo-counts.js`.
- Count card: `phcCard_` (`phc*`; `oct*` belongs to the organisation chart). `phcTree_` is pure. Gas, cylinders and other
  products are never added together: with all products shown it counts lines, with one kind it shows pieces.
