/**
 * Best Gas Cash Collection & Approval System — core backend.
 * Sheet-as-database helpers, auth, and the doGet/doPost router.
 * See CLAUDE.md for the architecture this file follows.
 */

// Hierarchy: Location (parent) -> Store + Cars (children) -> POS machines
// (children of Store or Car), each POS linked to the employee/driver who
// carries it. See CLAUDE.md "Entity hierarchy" for the full picture.
var SHEETS = {
  USERS: 'users',
  LOCATIONS: 'locations',
  STORES: 'stores',
  CARS: 'cars',
  POS: 'pos_machines',
  CLUSTERS: 'clusters',
  // credit customers (auto-numbered CUS-0001…) and the city list pickers draw from
  CUSTOMERS: 'customers',
  CITIES: 'cities',
  // sales channels such as the Souq Gas app, with their own delivery fee and
  // driver commission per unit
  CHANNELS: 'channels',
  // photos of الموازنات, uploaded before the entry that uses them; one photo
  // serves one line, and only its uploader can use it
  ENTRY_PHOTOS: 'entry_photos',
  // English and Urdu for the Arabic names in master data, keyed by the Arabic
  // text itself: {src, en, ur, auto}. auto = Google Translate; a manager's
  // correction sets it false and is never overwritten.
  TRANSLATIONS: 'translations',
  // stock movements typed in by hand: opening, purchase, return, damage (Inventory.gs)
  INV_MOVES: 'inventory_moves',
  PURCHASE_DAYS: 'purchase_days',
  STOCK_COUNTS: 'stock_counts',
  // what a branch holds and counts (LPG Task 1b): cylinder items full and empty,
  // unit items in units; the products (sales items) name the item they move
  STOCK_ITEMS: 'stock_items',
  // Pure geography (Country[KSA, implicit]/City/Zone), independent of
  // Cluster — Cluster is an employee's management assignment (cluster
  // manager + collector) and can cut across zones; Zone is just a label
  // for filtering/reporting, no assignment of its own. See CLAUDE.md.
  ZONES: 'zones',
  PRODUCTS: 'products',
  ENTRIES: 'daily_entries',
  HANDOFFS: 'handoffs',
  CONFIG: 'config',
  AUDIT: 'audit',
  // Imported bank-statement rows for reconciliation (Reconciliation.gs) —
  // closes the loop between "the collector said they deposited it" and
  // "the bank actually shows it arrived".
  BANK_LINES: 'bank_statement_lines',
  // Operational risks and complaints (Risk.gs) — anyone can submit, only
  // company-wide roles can browse/resolve. See CLAUDE.md.
  RISK_ITEMS: 'risk_items',
  // Area-manager bulk uploads awaiting Deputy Operations Manager approval —
  // an explicit, toggleable exception to the normal chain. See CLAUDE.md.
  AREA_BULK_BATCHES: 'area_bulk_batches',
  // a date range of transactions taken out of every screen and report, and the
  // rows themselves, so a run can be put back as it was (2026-10-08, Admin.gs)
  ARCHIVE_RUNS: 'archive_runs',
  ARCHIVED_ROWS: 'archived_rows',
  // Master data for the two kinds of money that move at a source without
  // being a sale: cash collected for something else (an old credit sale
  // being paid off, a cylinder deposit, scrap) and cash paid out of the
  // takings (fuel, a repair). Both are picked from a list an admin keeps,
  // never typed free-hand, so the report can group them.
  INCOME_ITEMS: 'income_items',
  EXPENSE_ITEMS: 'expense_items',
  // Costing (Costing.gs): the catalogue of cost types, the monthly cost lines
  // of each car, store, branch, area, city and the company, and each product's
  // unit cost over time
  COST_TYPES: 'cost_types',
  COST_LINES: 'cost_lines',
  // a month's sales and cost of goods brought in from the ledger, for months the app has no day entries for (2026-12-02)
  HISTORY_SALES: 'history_sales',
  PRODUCT_COSTS: 'product_costs',
  // every change to a price, a cost, a delivery fee or a commission, old and new (2026-10-04)
  RATE_CHANGES: 'rate_changes',
  // customers (Customers.gs): payments by bank transfer, and the sales invoices and credit notes issued from the app
  CUSTOMER_PAYMENTS: 'customer_payments',
  SALES_INVOICES: 'sales_invoices',
  // the devices that receive push notifications, one row per browser or phone (Push.gs, 2026-10-26)
  PUSH_TOKENS: 'push_tokens',
  // quotations and supply contracts of credit customers (Contracts.gs, 2026-12-16)
  QUOTATIONS: 'quotations',
  CONTRACTS: 'contracts',
  CUSTOMER_COMPANIES: 'customer_companies',
  // imports of people, cars and devices, with what each record was before (BaseRecords.gs, 2026-12-27)
  BASE_BATCHES: 'base_batches',
  // transfers waiting for approval or for the receiving branch (BaseRecords.gs, 2027-01-02)
  TRANSFER_REQS: 'transfer_requests'
};

var IDLE_MS = 2 * 3600 * 1000;   // was 12h; the screens sign out after 10 idle minutes (security review 2026-10-04)
var IDLE_MS_WAS_12H = true;      // 12h idle session expiry
var HARD_MS = 7 * 24 * 3600 * 1000;  // 7 day hard cap
var LOCK_FAILS = 8;
var LOCK_WINDOW_SEC = 15 * 60;
var PW_ROUNDS = 120;

// ---------- Sheet-as-DB ----------

// ---------- Per-request memo ----------
// Every PropertiesService / CacheService / SpreadsheetApp call is a network
// round trip inside Google (tens of ms each). One request used to repeat
// the same ones many times -- e.g. login read the SECRET property 120 times
// while hashing, and every readSheet re-read its version property. This
// memo makes each of those happen at most once per request. It is reset at
// the start of every route_ call (and Apps Script starts every execution
// with fresh globals anyway).
var EXEC_ = null;
function exec_() {
  if (!EXEC_) EXEC_ = { props: null, ss: null, sheets: {}, rows: {} };
  return EXEC_;
}
function resetExecMemo_() { EXEC_ = null; }

// ---------- Area switching (2026-10-06) ----------
// An area manager may run more than one area, and works in one at a time, the
// way an ERP user switches company: the client sends the area it is in
// (activeAreaId) with every request, and for that request everything the
// manager sees and does is that area alone: branches, entries, handovers, held
// cash, reports, stock, bulk uploads, what is waiting. The narrowing lives in
// clusterManagerOwnsCluster_ (Collection.gs), which every area check goes
// through, and inActiveArea_ for handovers. An area that is not his is ignored;
// no area sent (an older client) means all of his areas, as before.
function managedAreas_(userId) {
  return readSheet(SHEETS.CLUSTERS).filter(function (c) { return c.clusterManagerUserId === userId; });
}
function setActiveArea_(user, areaId) {
  if (!user || user.role !== 'cluster_manager' || !areaId || typeof areaId !== 'string') return;
  if (!managedAreas_(user.id).some(function (c) { return c.id === areaId; })) return;
  exec_().activeArea = { userId: user.id, areaId: areaId };
}
function activeAreaOf_(userId) {
  var a = EXEC_ && EXEC_.activeArea;
  return a && a.userId === userId ? a.areaId : null;
}
// a handover belongs to the area the manager is working in (always true for anyone else)
function inActiveArea_(user, h) {
  var area = user && user.role === 'cluster_manager' ? activeAreaOf_(user.id) : null;
  return !area || clusterIdForHandoff_(h) === area;
}
// After waiting for the script lock, forget what this request read before:
// another execution may have written in the meantime, and a check made on
// those older reads (a duplicate name, the next number) would be wrong.
function freshenExec_() { var ex = exec_(); ex.props = null; ex.rows = {}; }

// The one script lock of this execution, counted here (2026-10-30). Google's hasLock
// speaks for one Lock object, so a new object asked by writeRow could not tell that the
// request already held the lock, and releasing that object could end the protection
// half-way through a check-then-write. Every lock in the app goes through this: inner
// holders only count, and the real lock is released once, by the outermost. Before it
// goes, the writes are flushed and the sheets written get a new version, so nobody can
// keep a copy read before those writes under the version they announced.
function scriptLock_() {
  var ex = exec_(), mine = false;
  function take() { ex.lockDepth = (ex.lockDepth || 0) + 1; mine = true; }
  return {
    waitLock: function (ms) {
      if (mine) return;
      if (!ex.lockDepth) { var real = LockService.getScriptLock(); real.waitLock(ms); ex.realLock = real; ex.dirty = {}; }
      take();
    },
    tryLock: function (ms) {
      if (mine) return true;
      if (!ex.lockDepth) { var real = LockService.getScriptLock(); if (!real.tryLock(ms)) return false; ex.realLock = real; ex.dirty = {}; }
      take();
      return true;
    },
    hasLock: function () { return !!ex.lockDepth; },
    releaseLock: function () {
      if (!mine) return;
      mine = false;
      ex.lockDepth--;
      if (ex.lockDepth) return;
      var dirty = Object.keys(ex.dirty || {}).filter(function (n) { return n !== SHEETS.AUDIT; });
      ex.dirty = null;
      try {
        if (dirty.length) { SpreadsheetApp.flush(); dirty.forEach(bumpVersion_); }
      } catch (e) { console.error('flush: ' + e); }
      var real = ex.realLock; ex.realLock = null;
      real.releaseLock();
    }
  };
}

function scriptProps_() {
  var ex = exec_();
  if (!ex.props) ex.props = PropertiesService.getScriptProperties().getProperties() || {};
  return ex.props;
}
function setScriptProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, value);
  scriptProps_()[key] = value;
}

// Works whether this script is bound to the Sheet (Extensions > Apps Script,
// getActiveSpreadsheet works directly) or standalone (script.google.com on
// its own — needs the Sheet's id in Script Properties as SHEET_ID). Try
// bound first since it needs no configuration.
function spreadsheet_() {
  var ex = exec_();
  if (ex.ss) return ex.ss;
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return (ex.ss = active);
  var id = scriptProps_().SHEET_ID;
  if (!id) throw new Error('Set a Script Property named SHEET_ID to this project\'s Google Sheet id (Project Settings > Script Properties) — this script is not bound to a Sheet.');
  return (ex.ss = SpreadsheetApp.openById(id));
}

function sheet_(name) {
  var ex = exec_();
  if (ex.sheets[name]) return ex.sheets[name];
  var ss = spreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(['id', 'data', 'updatedAt']);
    sh.setFrozenRows(1);
  }
  return (ex.sheets[name] = sh);
}

function verKey_(name) { return 'ver_' + name; }

function version_(name) {
  var v = scriptProps_()[verKey_(name)] || '0';
  // while a cacheable answer is worked out, every sheet it looks at is noted with the version it saw (2026-12-02)
  var ex = EXEC_;
  if (ex && ex.deps && !Object.prototype.hasOwnProperty.call(ex.deps, name)) ex.deps[name] = v;
  return v;
}

// A random value, not a counter: a counter read from a stale memo by two
// concurrent writers could land on the same number twice, leaving a cache
// entry that silently hides the second write. A fresh UUID always changes.
function bumpVersion_(name) {
  var v = Utilities.getUuid();
  setScriptProp_(verKey_(name), v);
  delete exec_().rows[name];
  if (exec_().dirty) exec_().dirty[name] = 1;
  return v;
}

// CacheService rejects any single value over 100KB, and the old code just
// skipped caching in that case -- so once a sheet like daily_entries grew
// past that size, every request re-read the whole sheet. Large values are
// now split across several keys and fetched back in one getAll call.
var CACHE_TTL_SEC = 1800;
var CACHE_CHUNK_CHARS = 30000; // <= 100KB even if every char is 3 UTF-8 bytes
// A big value goes in gzipped (2026-12-02, speed): the entries sheet was about 430 pieces of 30,000
// characters, read back on every request (0.6-1.6 s on live) and crowding the handovers out of the
// cache (read from the sheet itself, 1.3-2 s). Gzipped and base64ed it is about a tenth: a few dozen
// pieces. Anything that fails on the way back is a miss, and the sheet is read as before.
var CACHE_GZ_CHUNK_CHARS = 90000; // base64 is plain ASCII: one byte a character, under the 100KB cap
function cacheGetBig_(cache, key) {
  var head = cache.get(key);
  if (head === null || head === undefined) return null;
  if (head.indexOf('__gz__:') === 0) {
    try {
      var gn = Number(head.slice(7)), gkeys = [];
      for (var g = 0; g < gn; g++) gkeys.push(key + '#' + g);
      var gparts = cache.getAll(gkeys), b64 = [];
      for (var q = 0; q < gkeys.length; q++) { var pc = gparts[gkeys[q]]; if (pc === null || pc === undefined) return null; b64.push(pc); }
      var gz = Utilities.newBlob(Utilities.base64Decode(b64.join('')), 'application/x-gzip');
      return Utilities.ungzip(gz).getDataAsString('UTF-8');
    } catch (e) { return null; }
  }
  if (head.indexOf('__chunks__:') !== 0) return head;
  var n = Number(head.slice(11));
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(key + '#' + i);
  var parts = cache.getAll(keys);
  var out = '';
  for (var j = 0; j < keys.length; j++) {
    if (parts[keys[j]] === null || parts[keys[j]] === undefined) return null;
    out += parts[keys[j]];
  }
  return out;
}
function cachePutBig_(cache, key, str, ttl) {
  if (str.length <= CACHE_CHUNK_CHARS) { cache.put(key, str, ttl); return; }
  var b64 = null;
  try { b64 = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(str, 'application/json')).getBytes()); } catch (e) { b64 = null; }
  if (b64) {
    var gn = Math.ceil(b64.length / CACHE_GZ_CHUNK_CHARS), gchunks = {};
    for (var g = 0; g < gn; g++) gchunks[key + '#' + g] = b64.substr(g * CACHE_GZ_CHUNK_CHARS, CACHE_GZ_CHUNK_CHARS);
    cache.putAll(gchunks, ttl);
    cache.put(key, '__gz__:' + gn, ttl);
    return;
  }
  var n = Math.ceil(str.length / CACHE_CHUNK_CHARS);
  var chunks = {};
  for (var i = 0; i < n; i++) chunks[key + '#' + i] = str.substr(i * CACHE_CHUNK_CHARS, CACHE_CHUNK_CHARS);
  cache.putAll(chunks, ttl);
  cache.put(key, '__chunks__:' + n, ttl);
}

// Where a request spends its time reading sheets (2026-12-02, speed): ROUTE_MS_.rs = {sheet: [calls, ms, source]}
function rsNote_(name, t0, src) { if (!ROUTE_MS_) return; var r = ROUTE_MS_.rs = ROUTE_MS_.rs || {}; var k = String(name).slice(0, 12), v = r[k] = r[k] || [0, 0, '']; v[0]++; v[1] += Date.now() - t0; if (src && v[2].indexOf(src) < 0) v[2] += src; }
function readSheet(name) {
  var t0 = Date.now();
  try { return readSheetInner_(name); } finally { rsNote_(name, t0, exec_().rsSrc); }
}
// Reads a cached sheet in either form: plain JSON, or the compact 'C1' form a short-lived build wrote (2026-12-03)
function rowsDecode_(str) {
  if (str.charCodeAt(0) !== 67 || str.charCodeAt(1) !== 49) return JSON.parse(str);
  var o = JSON.parse(str.slice(2)), keys = o.k, src = o.r, rows = new Array(src.length);
  for (var i = 0; i < src.length; i++) {
    var a = src[i], r = {};
    for (var j = 0; j < a.length; j += 2) r[keys[a[j]]] = a[j + 1];
    rows[i] = r;
  }
  return rows;
}

function readSheetInner_(name) {
  var ex = exec_(); ex.rsSrc = 'm';
  if (ex.deps && !Object.prototype.hasOwnProperty.call(ex.deps, name)) version_(name);
  // Memoized as a string and re-parsed per call, so callers still get their
  // own fresh objects exactly as before (several mutate what they read).
  if (ex.rows[name] !== undefined) return rowsDecode_(ex.rows[name]);

  var cacheKey = name + '@' + version_(name);
  var cache = CacheService.getScriptCache();
  var cached = null;
  try { cached = cacheGetBig_(cache, cacheKey); } catch (e) { cached = null; }
  if (cached) { ex.rows[name] = cached; ex.rsSrc = 'c'; return rowsDecode_(cached); }
  ex.rsSrc = 's';

  var sh = sheet_(name);
  var lastRow = sh.getLastRow();
  var rows = [];
  if (lastRow > 1) {
    var vals = sh.getRange(2, 1, lastRow - 1, 3).getValues();
    for (var i = 0; i < vals.length; i++) {
      var id = vals[i][0], data = vals[i][1], updatedAt = vals[i][2];
      if (!id) continue;
      var obj;
      try { obj = JSON.parse(data); } catch (e) { obj = {}; }
      obj.id = id;
      obj.updatedAt = updatedAt instanceof Date ? updatedAt.toISOString() : updatedAt;
      rows.push(obj);
    }
  }
  var str = JSON.stringify(rows);
  ex.rows[name] = str;
  try { cachePutBig_(cache, cacheKey, str, CACHE_TTL_SEC); } catch (e) { /* cache full or unavailable; the sheet read still stands */ }
  return rows;
}

// One parsed copy per request for code that only reads (2026-11-06, speed): readSheet hands every caller its
// own fresh parse because many change what they read; the entries sheet is ~10 MB, and a single stock check
// parsed it several times. A write to the sheet drops the copy (its memoized text changes).
function readSheetRO_(name) {
  var ex = exec_(); ex.ro = ex.ro || {};
  var hit = ex.ro[name];
  if (hit && ex.rows[name] !== undefined && ex.rows[name] === hit.src) return hit.rows;
  var rows = readSheet(name);
  ex.ro[name] = { src: ex.rows[name], rows: rows };
  return rows;
}
// Own top-level copies of rows read through readSheetRO_, for code that sets or deletes a row's fields
// (lockState, leanRows_): the request's shared parse stays as the sheet has it (2026-12-02, speed)
function copyRows_(rows) {
  return rows.map(function (r) { var o = {}; for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k)) o[k] = r[k]; return o; });
}
function findRow_(sh, id) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return -1;
  var idCol = sh.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < idCol.length; i++) {
    if (idCol[i][0] === id) return i + 2;
  }
  return -1;
}

function writeRow(name, obj) {
  // A caller that already holds the lock (a check-then-write that must stay
  // atomic) keeps it: writeRow only releases a lock it took itself.
  var lock = scriptLock_();
  var held = lock.hasLock();
  if (!held) lock.waitLock(30000);
  try {
    var sh = sheet_(name);
    // An id we just generated can't already exist, so skip scanning the whole
    // id column for it -- that scan grew with every audit-log entry ever
    // written, since logAudit_ always creates a new row.
    var isNew = !obj.id;
    if (isNew) obj.id = Utilities.getUuid();
    var now = new Date().toISOString();
    var toStore = {};
    for (var k in obj) { if (obj.hasOwnProperty(k)) toStore[k] = obj[k]; }
    toStore.updatedAt = now;
    var json = JSON.stringify(toStore);
    var rowIndex = isNew ? -1 : findRow_(sh, obj.id);
    // a copy read before this record was numbered never erases its number
    if (rowIndex > 0 && ((!toStore.code && isCodedSheet_(name)) || (!toStore.txNo && isTxSheet_(name)))) {
      try {
        var prev = JSON.parse(sh.getRange(rowIndex, 2, 1, 1).getValues()[0][0] || '{}');
        if (prev.code && !toStore.code) toStore.code = prev.code;
        if (prev.txNo && !toStore.txNo) { toStore.txNo = prev.txNo; if (prev.txLine) toStore.txLine = prev.txLine; }
        json = JSON.stringify(toStore);
      } catch (e) {}
    }
    if (rowIndex > 0 && name === SHEETS.USERS) {
      try {
        var prevU = JSON.parse(sh.getRange(rowIndex, 2, 1, 1).getValues()[0][0] || '{}');
        if (Number(prevU.tokenEpoch || 0) > Number(toStore.tokenEpoch || 0)) { toStore.tokenEpoch = prevU.tokenEpoch; obj.tokenEpoch = prevU.tokenEpoch; json = JSON.stringify(toStore); }
      } catch (e) {}
    }
    if (rowIndex > 0) {
      sh.getRange(rowIndex, 1, 1, 3).setValues([[obj.id, json, now]]);
    } else {
      // a numbered record that is no longer in its sheet was archived (2026-10-08): a
      // copy read before the archive must not bring it back half-linked
      if (!isNew && toStore.txNo && isTxSheet_(name)) throw new Error('record_archived');
      // a row new to the sheet (its id may have been made by the caller) gets its number
      if (!toStore.txNo) { txStamp_(name, toStore); if (toStore.txNo) { obj.txNo = toStore.txNo; if (toStore.txLine) obj.txLine = toStore.txLine; json = JSON.stringify(toStore); } }
      sh.appendRow([obj.id, json, now]);
    }
    bumpVersion_(name);
    return toStore;
  } finally {
    if (!held) lock.releaseLock();
  }
}

// Rows already in a sheet, written together: one read of the id column and one new
// version, however many rows (2026-10-30: rejecting an area batch read the whole sheet
// for each line, under the lock). A row no longer in the sheet goes through writeRow.
function writeRows_(name, rows) {
  if (!rows.length) return;
  var lock = scriptLock_(), held = lock.hasLock();
  if (!held) lock.waitLock(30000);
  try {
    var sh = sheet_(name), last = sh.getLastRow(), at = Object.create(null), now = new Date().toISOString();
    if (last > 1) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (v, i) { at[v[0]] = i + 2; });
    rows.forEach(function (obj) {
      if (!at[obj.id]) { writeRow(name, obj); return; }
      obj.updatedAt = now;
      sh.getRange(at[obj.id], 1, 1, 3).setValues([[obj.id, JSON.stringify(obj), now]]);
    });
    bumpVersion_(name);
  } finally { if (!held) lock.releaseLock(); }
}

// ---------- Transaction numbers (2026-10-06) ----------
// Every transaction, whatever its type, carries a number of its own that is
// never edited or reused: PREFIX-YEAR-NNNNNN, one counter per prefix per year
// (script property TXSEQ_<prefix>_<year>). The rows of one saved day share its
// number (DAY-2026-000123) and carry their line within it (txLine). A copy read
// before a row was numbered never erases its number. Rows saved before numbers
// existed are numbered once by txNumbersBackfill_ (from doGet, never inside a
// person's request), in the order they were written.
var TX_PREFIX_ = {
  daily_entries: 'DAY', area_bulk_batches: 'ABU', inventory_moves: 'STM', bank_statement_lines: 'BST',
  risk_items: 'RSK', cost_lines: 'CSL', product_costs: 'PCH', rate_changes: 'RCH', entry_photos: 'PHO',
  customer_payments: 'CPY', sales_invoices: 'INV', stock_counts: 'CNT',
  quotations: 'QT', contracts: 'CON',
  // an answer that no purchase came, an import of base records, an archive run (2027-01-02)
  purchase_days: 'PUD', base_batches: 'IMP', archive_runs: 'ARC', transfer_requests: 'TRF'
};
var TX_HANDOFF_PREFIX_ = { car_to_location: 'HCB', location_to_cluster: 'HBA', cluster_to_collector: 'HAC', collector_to_collector: 'HCC', deposit: 'DEP' };
var TX_FLAG_ = 'TX_NUMBERED_V1';
function txPrefixOf_(name, obj) {
  if (name === SHEETS.HANDOFFS) return TX_HANDOFF_PREFIX_[obj.kind] || 'HND';
  if (name === SHEETS.SALES_INVOICES && obj.kind === 'credit_note') return 'CRN';
  return hasOwn_(TX_PREFIX_, name) ? TX_PREFIX_[name] : null;
}
function txYearOf_(obj) {
  var d = String(obj.createdAt || obj.date || obj.updatedAt || '');
  return /^\d{4}/.test(d) ? d.slice(0, 4) : new Date().toISOString().slice(0, 4);
}
// the next number for a prefix and year; the caller holds the script lock
function txNext_(prefix, year) {
  var key = 'TXSEQ_' + prefix + '_' + year;
  var n = Number(PropertiesService.getScriptProperties().getProperty(key) || 0) + 1;
  setScriptProp_(key, String(n));
  var s = String(n); while (s.length < 6) s = '0' + s;
  return prefix + '-' + year + '-' + s;
}
// stamps a new row (writeRow and costAppendMany_ call it under the lock)
function txStamp_(name, obj) {
  if (obj.txNo || !scriptProps_()[TX_FLAG_]) return;
  var prefix = txPrefixOf_(name, obj); if (!prefix) return;
  if (name === SHEETS.ENTRIES && obj.submissionId) {
    var ex = exec_(); ex.txSub = ex.txSub || {};
    var mem = ex.txSub[obj.submissionId];
    if (!mem) {
      // a day's earlier rows saved in another request: its number and its last line
      var sib = readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === obj.submissionId && e.txNo; });
      mem = sib.length ? { no: sib[0].txNo, line: sib.reduce(function (a, e) { return Math.max(a, Number(e.txLine || 1)); }, 0) } : null;
    }
    if (!mem) mem = { no: txNext_(prefix, txYearOf_(obj)), line: 0 };
    mem.line++;
    ex.txSub[obj.submissionId] = mem;
    obj.txNo = mem.no; obj.txLine = mem.line;
    return;
  }
  obj.txNo = txNext_(prefix, txYearOf_(obj));
}
// The three record types numbered since 2027-01-02: what was saved before gets its number once, oldest first.
function txNumberLater_() {
  if (!scriptProps_()[TX_FLAG_]) return;
  runOnce_('TX_NUMBERED_V2', function () {
    var lock = scriptLock_(); lock.waitLock(30000);
    try {
      freshenExec_();
      [SHEETS.PURCHASE_DAYS, SHEETS.BASE_BATCHES, SHEETS.ARCHIVE_RUNS].forEach(function (name) {
        readSheet(name).filter(function (o) { return !o.txNo; }).sort(function (a, b) { return String(a.at || a.date || '').localeCompare(String(b.at || b.date || '')); })
          .forEach(function (o) { var x = Object.assign({}, o); x.txNo = txNext_(TX_PREFIX_[name], String(x.at || x.date || new Date().toISOString()).slice(0, 4)); writeRow(name, x); });
      });
    } finally { try { lock.releaseLock(); } catch (e) {} }
  });
}
// What the ids in some text stand for: each transaction's number, each record's code (the audit log shows them)
function refsOf_(texts) {
  var want = Object.create(null), out = {}, re = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, left = 0;
  texts.forEach(function (x) { (String(x || '').match(re) || []).forEach(function (id) { if (!want[id]) { want[id] = true; left++; } }); });
  if (!left) return out;
  var names = [SHEETS.ENTRIES, SHEETS.HANDOFFS].concat(Object.keys(TX_PREFIX_).filter(function (n) { return n !== SHEETS.ENTRIES; }), Object.keys(CODE_PREFIX_).map(codeSheet_));
  names.some(function (n) { readSheetRO_(n).forEach(function (o) { var no = o.txNo || o.code; if (no && want[o.id] && !hasOwn_(out, o.id)) { out[o.id] = no; left--; } }); return left <= 0; });
  return out;
}
// the ids behind a number typed in a search
function idsOfRef_(no) {
  var out = [];
  if (!/^[a-z]{2,4}-[0-9-]{3,}$/i.test(no)) return out;
  no = no.toUpperCase();
  [SHEETS.HANDOFFS].concat(Object.keys(TX_PREFIX_), Object.keys(CODE_PREFIX_).map(codeSheet_)).forEach(function (n) { readSheetRO_(n).forEach(function (o) { if (String(o.txNo || o.code || '').toUpperCase() === no) out.push(o.id); }); });
  return out;
}
function isTxSheet_(name) { return name === SHEETS.HANDOFFS || hasOwn_(TX_PREFIX_, name); }
// Numbers every transaction saved before numbers existed: one read and one write
// of each sheet's data column, in the order the rows were written, under the lock.
function txNumbersBackfill_() {
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    if (scriptProps_()[TX_FLAG_]) return 0;
    var done = 0, ctr = {};
    // counters in memory, saved once at the end: a property write per number took
    // 219 s on the live data (2026-10-06) and held the lock all that time
    var txNext_ = function (prefix, year) {
      var key = 'TXSEQ_' + prefix + '_' + year;
      if (!hasOwn_(ctr, key)) ctr[key] = Number(PropertiesService.getScriptProperties().getProperty(key) || 0);
      var s = String(++ctr[key]); while (s.length < 6) s = '0' + s;
      return prefix + '-' + year + '-' + s;
    };
    [SHEETS.ENTRIES, SHEETS.HANDOFFS].concat(Object.keys(TX_PREFIX_).filter(function (n) { return n !== SHEETS.ENTRIES; })).forEach(function (name) {
      var sh = sheet_(name), last = sh.getLastRow();
      if (last < 2) return;
      var rng = sh.getRange(2, 2, last - 1, 1), vals = rng.getValues(), subs = {}, changed = false;
      for (var i = 0; i < vals.length; i++) {
        var o; try { o = JSON.parse(vals[i][0] || '{}'); } catch (e) { continue; }
        if (!o || o.txNo) { if (o && o.txNo && o.submissionId) subs[o.submissionId] = subs[o.submissionId] || { no: o.txNo, line: Number(o.txLine || 1) }; continue; }
        var prefix = txPrefixOf_(name, o); if (!prefix) continue;
        if (name === SHEETS.ENTRIES && o.submissionId) {
          var m = subs[o.submissionId] || (subs[o.submissionId] = { no: txNext_(prefix, txYearOf_(o)), line: 0 });
          m.line++; o.txNo = m.no; o.txLine = m.line;
        } else o.txNo = txNext_(prefix, txYearOf_(o));
        vals[i][0] = JSON.stringify(o); changed = true; done++;
      }
      if (changed) { rng.setValues(vals); bumpVersion_(name); }
    });
    var setP = {}; Object.keys(ctr).forEach(function (k) { setP[k] = String(ctr[k]); });
    if (Object.keys(setP).length) { PropertiesService.getScriptProperties().setProperties(setP); Object.keys(setP).forEach(function (k) { scriptProps_()[k] = setP[k]; }); }
    setScriptProp_(TX_FLAG_, new Date().toISOString());
    logAudit_('tx_numbers_backfill', 'system', String(done));
    return done;
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

function deleteRow_(name, id) {
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    var sh = sheet_(name);
    var rowIndex = findRow_(sh, id);
    if (rowIndex > 0) sh.deleteRow(rowIndex);
    bumpVersion_(name);
  } finally {
    lock.releaseLock();
  }
}

// ---------- Safe object access ----------
// Defense-in-depth against prototype pollution: `for...in` merge loops over
// client-supplied JSON (req.data) must never let a key literally named
// __proto__/constructor/prototype reach a plain `obj[k] = ...` assignment.
// JSON.parse creates such a key as a genuine own property, so a bare
// hasOwnProperty(k) check on the *source* object does not exclude it — and
// `obj[k] = value` with k === '__proto__' invokes the real
// Object.prototype.__proto__ setter, reassigning obj's prototype rather than
// storing a field. Every merge loop over req.data in this app must go
// through safeOwnKeys_ instead of a bare hasOwnProperty check.
var UNSAFE_KEYS_ = { '__proto__': true, 'constructor': true, 'prototype': true };
function safeOwnKeys_(obj) {
  var out = [];
  for (var k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && !UNSAFE_KEYS_.hasOwnProperty(k)) out.push(k);
  }
  return out;
}
// For any object used as a lookup table keyed by client-supplied input
// (action names, entity kinds): a bare `table[key]` truthy-check lets a key
// like "__proto__"/"constructor"/"toString" resolve to an inherited
// Object.prototype member instead of correctly failing as "not found".
function hasOwn_(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// One index per sheet per request: a lookup used to re-parse the whole sheet each time.
// The caller gets its own copy, as it always did.
function getById_(name, id) {
  var ex = exec_(), ix = ex.idx && ex.idx[name];
  if (!ix || ix.src !== ex.rows[name]) {
    var rows = readSheet(name), map = Object.create(null);
    rows.forEach(function (r) { map[r.id] = r; });
    ix = { src: ex.rows[name], map: map };
    (ex.idx = ex.idx || {})[name] = ix;
  }
  var r = ix.map[id];
  return r && r.id === id ? JSON.parse(JSON.stringify(r)) : null;
}

function logAudit_(action, userId, detail) {
  writeRow(SHEETS.AUDIT, {
    action: action,
    userId: userId || null,
    detail: detail || null,
    at: new Date().toISOString()
  });
}

// ---------- Config ----------

// Read-only callers share one parsed copy per request (2026-12-02, speed: listEntries parsed the config
// sheet once per entry, 18,000 times a request on live). A caller that changes the settings uses
// configRW_(), its own copy, so a change it abandons never leaks into what others read.
function config_() { return configFrom_(readSheetRO_(SHEETS.CONFIG)); }
function configRW_() { return configFrom_(readSheet(SHEETS.CONFIG)); }
function configFrom_(rows) {
  var row = rows[0];
  if (!row) {
    row = writeRow(SHEETS.CONFIG, {
      vatRate: 0.15,
      senderName: 'Best Gas Collections',
      idleMs: IDLE_MS,
      hardMs: HARD_MS
    });
  }
  return row;
}

function vatRate_() {
  var c = config_();
  return typeof c.vatRate === 'number' ? c.vatRate : 0.15;
}
// The VAT rate a day is worked out at (2026-10-04): no change of rate rewrites a
// day already saved. A day saved from now on carries its own rate (vatRate);
// an older one takes the rate in force on its date, from the history a VAT
// change writes (config.vatHistory, oldest first: {rate, until} is the rate that
// stood up to and including that day).
function vatHistory_() { var h = config_().vatHistory; return Array.isArray(h) ? h : []; }
function vatRateOn_(date, hist) {
  hist = hist || vatHistory_();
  var d = String(date || '');
  if (d) for (var i = 0; i < hist.length; i++) if (d <= String(hist[i].until)) return Number(hist[i].rate);
  return vatRate_();
}
function entryVatRate_(e, hist) { return typeof e.vatRate === 'number' && isFinite(e.vatRate) ? e.vatRate : vatRateOn_(e.date, hist); }

// All system emails go through this one choke point. If MicrosoftMail.gs is
// deployed and its GRAPH_* script properties are set, mail goes out from the
// bestgas.sa Microsoft 365 mailbox; otherwise (or if Microsoft rejects the
// send) it falls back to MailApp, so an alert is never lost.
// `html` is optional; when given, clients that render HTML show it and the
// plain `body` is the fallback.
function sendMail_(to, subject, body, html, opts) {
  // accounts without email (drivers who sign in by iqama) simply get nothing
  to = String(to || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x.indexOf('@') > 0; });
  // a person whose emails an admin stopped gets none (the owner, 2026-11-05); their own invitation and
  // password mails still go (opts.always), or they could never get into their account
  if (!(opts && opts.always)) to = to.filter(function (x) { var u = userByEmail_(x); return !(u && u.noEmail === true); });
  to = to.join(',');
  if (!to) return 'none';
  // nobody waits for the lock while a message goes out
  if (exec_().inCashLock) { afterCashLock_(function () { sendMail_(to, subject, body, html, opts); }); return 'queued'; }
  if (typeof sendViaGraph_ === 'function') {
    var cfg = graphMailConfig_();
    if (cfg) {
      try {
        sendViaGraph_(cfg, to, subject, body, html);
        return 'graph';
      } catch (e) {
        console.error('Microsoft Graph send failed, falling back to MailApp: ' + e);
      }
    }
  }
  try {
    if (html) MailApp.sendEmail(to, subject, body, { htmlBody: html, name: config_().senderName || 'Best Gas Collections' });
    else MailApp.sendEmail(to, subject, body);
  } catch (eM) { mailNote_(false, eM); throw eM; }
  mailNote_(true);
  return 'mailapp';
}
// Email health (2026-10-27): every caller treats a mail failure as best-effort and swallows it, so a
// day over Google's sending limit was invisible. The last success and the last 20 failures (time and
// error text only, no address or content) are kept in a script property for Admin's mail check.
function mailNote_(ok, err) {
  try {
    var p = PropertiesService.getScriptProperties(), now = new Date().toISOString();
    if (ok) { p.setProperty('MAIL_LAST_OK', now); return; }
    var list = []; try { list = JSON.parse(p.getProperty('MAIL_FAILS') || '[]'); } catch (e) { list = []; }
    list.unshift({ at: now, err: String(err && err.message || err).slice(0, 200) });
    p.setProperty('MAIL_FAILS', JSON.stringify(list.slice(0, 20)));
  } catch (e) { /* the note never breaks a send */ }
}
function actionMailHealth_(req, user) {
  requireManager_(user);
  var p = PropertiesService.getScriptProperties(), quota = null, fails = [];
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = null; }
  try { fails = JSON.parse(p.getProperty('MAIL_FAILS') || '[]'); } catch (e) { fails = []; }
  return { ok: true, quota: quota, sender: (typeof graphMailConfig_ === 'function' && graphMailConfig_()) ? 'microsoft365' : 'gmail',
    lastOk: p.getProperty('MAIL_LAST_OK') || null, fails: fails };
}

// Hours a handoff can sit 'pending' before checkStaleHandoffs_ escalates it.
function staleThresholdHours_() {
  var c = config_();
  return typeof c.staleThresholdHours === 'number' ? c.staleThresholdHours : 24;
}

// Hours a CONFIRMED handoff can sit held (not yet consumed by the next
// step up the chain) before checkHeldTooLong_ escalates it — a separate,
// later-stage risk from staleThresholdHours_ above, so it gets its own
// configurable threshold. Default is longer than the pending threshold:
// a still-unconfirmed handoff is more urgent than cash someone is
// legitimately sitting on for a day while batching the next handoff.
function heldThresholdHours_() {
  var c = config_();
  return typeof c.heldThresholdHours === 'number' ? c.heldThresholdHours : 48;
}

// SAR amount above which a confirmed handoff also needs a second
// admin/finance sign-off (see actionConfirmHandoff_ / escalateLargeAmount_
// in Collection.gs). 0 = disabled — a live system shouldn't suddenly start
// flagging existing large handoffs just because this code shipped.
// Receipt controls (2026-12-06). receiptDiffLimit: SAR; a receipt that differs from the declared amount by more
// than this waits for admin or finance before it lands (0 = no approval needed, a reason is still asked).
// blindReceipt: the receiver does not see the declared amount of a handover waiting for him; he types what he
// counted and only then sees whether it matched. Both off by default, so nothing changes until Settings say so.
function receiptDiffLimit_() { var c = config_(); return typeof c.receiptDiffLimit === 'number' && c.receiptDiffLimit > 0 ? c.receiptDiffLimit : 0; }
function blindReceipt_() { return config_().blindReceipt === true; }
function secondApprovalThreshold_() {
  var c = config_();
  return typeof c.secondApprovalThreshold === 'number' ? c.secondApprovalThreshold : 0;
}

// Gates the entire area-manager bulk-upload -> Deputy Operations Manager
// approval path (Collection.gs: checkClusterBulkEntryScope_,
// actionBulkSubmitAreaBatch_, actionDeputyApproveBatch_/RejectBatch_). Off
// by default — this is a deliberate exception to the normal driver/store-
// manager chain and must never turn itself on for a cluster that hasn't
// asked for it. See CLAUDE.md.
// Whether the entry screen offers POS (card) sales at all. Off until the
// company starts taking card payments at the branches; the admin turns it on.
function posSalesEnabled_() {
  return config_().posSalesEnabled === true;
}

function areaManagerBulkUploadEnabled_() {
  var c = config_();
  return c.areaManagerBulkUploadEnabled === true;
}

// ---------- Crypto / auth ----------

function secret_() {
  var s = scriptProps_().SECRET;
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    setScriptProp_('SECRET', s);
  }
  return s;
}

function hmac_(payload, key) {
  var raw = Utilities.computeHmacSha256Signature(payload, key);
  return Utilities.base64EncodeWebSafe(raw);
}

// Sign-in tokens have their own key when TOKEN_SECRET is set (2026-12-02): changing it signs
// everybody out once and makes every older token worthless, while passwords, which are hashed
// with SECRET, keep working. Without it tokens are signed with SECRET, as before.
function tokenKey_() {
  var k = scriptProps_().TOKEN_SECRET;
  return k ? String(k) + '|token' : secret_();
}
function sign_(payload) {
  return hmac_(payload, tokenKey_());
}

function randomSalt_() {
  return Utilities.getUuid().replace(/-/g, '');
}

function hashPw_(pw, salt) {
  var h = pw + '|' + salt;
  var key = secret_() + salt; // same key every round -- fetched once, not 120 times
  for (var i = 0; i < PW_ROUNDS; i++) {
    h = hmac_(h, key);
  }
  return 'v1:' + h;
}

function verifyPw_(pw, salt, stored) {
  if (!stored) return false;
  return safeEq_(hashPw_(pw, salt), stored);
}
// compares in the same time however early two strings differ
function safeEq_(a, b) {
  a = String(a); b = String(b);
  var diff = a.length ^ b.length, n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function randomPassword_() {
  // about 120 bits from two UUIDs; Math.random was guessable (security review 2026-10-04)
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 16);
}

// ---------- Session tokens ----------
// uid|idle expiry|hard expiry|epoch. The epoch is the account's tokenEpoch when
// the token was made: a password change, a reset or an email change raises it,
// and every older token stops working (security review 2026-10-04). A token from
// before this has no epoch, read as 0, so nobody is signed out by the deploy.
function epochOf_(u) { return Number(u && u.tokenEpoch || 0); }
function bumpEpoch_(u) { u.tokenEpoch = epochOf_(u) + 1; }

function issueToken_(uid, epoch) {
  var now = Date.now();
  var payload = uid + '|' + (now + IDLE_MS) + '|' + (now + HARD_MS) + '|' + Number(epoch || 0) + '|' + Utilities.getUuid().slice(0, 8);
  var sig = sign_(payload);
  return Utilities.base64EncodeWebSafe(payload) + '.' + sig;
}

function authToken_(token) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var payload;
  try {
    payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString();
  } catch (e) { return null; }
  if (!safeEq_(sign_(payload), parts[1])) return null;
  var bits = payload.split('|');
  var uid = bits[0], exp = Number(bits[1]), hardExp = Number(bits[2]), epoch = Number(bits[3] || 0);
  var now = Date.now();
  if (!uid || now > exp || now > hardExp) return null;
  return { uid: uid, hardExp: hardExp, epoch: epoch };
}

function renewToken_(uid, hardExp, epoch) {
  var now = Date.now();
  var payload = uid + '|' + (now + IDLE_MS) + '|' + hardExp + '|' + Number(epoch || 0) + '|' + Utilities.getUuid().slice(0, 8);   // every token unique
  var sig = sign_(payload);
  return Utilities.base64EncodeWebSafe(payload) + '.' + sig;
}

// ---------- Login lockout ----------

function checkLock_(login) {
  return !!CacheService.getScriptCache().get('lock_' + login);
}

function noteFail_(login) {
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + login;
  var n = Number(cache.get(key) || '0') + 1;
  cache.put(key, String(n), LOCK_WINDOW_SEC);
  if (n >= LOCK_FAILS) {
    cache.put('lock_' + login, '1', LOCK_WINDOW_SEC);
  }
}

function clearFail_(login) {
  var cache = CacheService.getScriptCache();
  cache.remove('fail_' + login);
  cache.remove('lock_' + login);
}

// ---------- User lookup ----------

function userByEmail_(email) {
  var rows = readSheet(SHEETS.USERS);
  var norm = String(email || '').trim().toLowerCase();
  // an account without email must never match a blank address
  if (!norm) return null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].email || '').trim().toLowerCase() === norm) return rows[i];
  }
  return null;
}

// Drivers without email sign in with their iqama (or passport) number
// (2026-09-29): Arabic digits become ASCII, spaces and dashes go, letters are
// capitals, so "ab 1234 567" and "١٢٣٤٥٦٧٨٩٠" match what the admin typed (made-up examples).
function normIqama_(v) {
  return String(v == null ? '' : v).replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); })
    .toUpperCase().replace(/[^0-9A-Z]/g, '');
}
// the key a sign-in's failed attempts count against: one per account, however
// the iqama number was typed
function loginKey_(login) {
  login = String(login || '').trim();
  return login.indexOf('@') >= 0 ? login.toLowerCase() : 'iq:' + normIqama_(login);
}
function userByIqama_(iq) {
  var norm = normIqama_(iq);
  if (!norm) return null;
  var rows = readSheet(SHEETS.USERS);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].iqamaId && normIqama_(rows[i].iqamaId) === norm) return rows[i];
  }
  return null;
}
// what the sign-in box holds: an email, or else an iqama number
function userByLogin_(login) {
  login = String(login || '').trim();
  if (!login) return null;
  return login.indexOf('@') >= 0 ? userByEmail_(login) : userByIqama_(login);
}

// The language a person sees (2026-09-30: English is the default). Accounts
// saved before carry "ar" only because Arabic used to be the default, so an
// account's language counts when someone chose it (languageChosen: picked in
// the app, or set by an admin) or when it is English or Urdu.
function userLang_(u) {
  var l = u && u.language;
  if (l === 'en' || l === 'ur') return l;
  return u && u.languageChosen && l === 'ar' ? 'ar' : 'en';
}
function publicUser_(u) {
  return {
    id: u.id, code: u.code || null, name: u.name, email: u.email, role: u.role,
    active: u.active !== false, language: userLang_(u),
    locationId: u.locationId || null, clusterId: u.clusterId || null, onLeave: u.onLeave === true,
    mustChangePw: !!u.mustChangePw, iqamaId: u.iqamaId || null, phone: u.phone || null, noEmail: u.noEmail === true,
    status: userStatus_(u), lastLoginAt: u.lastLoginAt || null, pushOn: u.pushOn !== false, twofaOn: u.tfaOn === true, twofaRequired: tfaRequired_(u),
    invitedAt: u.invitedAt || null, acceptedAt: u.acceptedAt || null,
    activatedAt: u.activatedAt || null, inviteExpiresAt: u.inviteExpiresAt || null
  };
}

// invited -> accepted (set a password through the link) -> active (signed
// in). Accounts from before invitations existed have no inviteStatus: they
// count as active once they've signed in, otherwise still 'invited'.
function userStatus_(u) {
  if (u.active === false) return 'disabled';
  if (u.inviteStatus === 'invited') {
    return (u.inviteExpiresAt && new Date(u.inviteExpiresAt).getTime() < Date.now()) ? 'invite_expired' : 'invited';
  }
  if (u.inviteStatus === 'accepted') return 'accepted';
  if (u.inviteStatus === 'active' || u.lastLoginAt) return 'active';
  return 'invited';
}

// ---------- Web app entry points ----------

function doGet(e) {
  // Meta's one-time webhook check (WhatsApp.gs, 2026-12-06): answers the challenge, nothing else
  if (e && e.parameter && e.parameter['hub.mode'] != null) return waVerifyGet_(e.parameter);
  // The clients' 4-minute warm-up ping must answer at once (outage 2026-12-03): each ping ran the jobs below,
  // took over a minute, and with every open device pinging, Google's 30 runs-at-once limit was full, so real
  // requests queued and the app hung. The jobs run only on an explicit ?jobs=1 (the one-time ones also run from route_).
  if (!e || !e.parameter || e.parameter.jobs !== '1') return json_({ ok: true, service: 'bestgas-cash-collection' });
  // The warm-up ping also runs the one-time data jobs, so they finish on the
  // deploy's own check rather than on a person's first tap.
  try { resetExecMemo_(); runOneTimeMigrations_(); }
  catch (err) { try { logAudit_('migration_failed', 'system', String(err && err.message || err)); } catch (e2) {} }
  // transactions saved before numbers existed get theirs once (one bulk pass per sheet)
  try { resetExecMemo_(); if (!scriptProps_()[TX_FLAG_]) txNumbersBackfill_(); }
  catch (err) { try { logAudit_('tx_numbers_failed', 'system', String(err && err.message || err)); } catch (e2) {} }
  // names still without their other languages, a slice per ping
  // at most one slice every 5 minutes, whoever pings (security review 2026-11-30): this address answers
  // anyone without a sign-in, and each slice calls Google Translate and reads the sheets
  var tr = null, trSkip = false;
  try { var trCache = CacheService.getScriptCache(); if (trCache.get('trStepRan')) trSkip = true; else trCache.put('trStepRan', '1', 300); } catch (eC) { /* no cache: run as before */ }
  if (!trSkip) try { resetExecMemo_(); tr = translationsCatchUpStep_(); }
  catch (err) { try { logAudit_('translations_catchup_failed', 'system', String(err && err.message || err)); } catch (e2) {} }
  return json_({ ok: true, service: 'bestgas-cash-collection', translations: tr });
}

function doPost(e) {
  // a WhatsApp webhook call: only the live server's /whatsapp route sets this (WhatsApp.gs checks Meta's signature)
  if (e && e.parameter && e.parameter.wa === '1') return waWebhook_(e);
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'bad_request' });
  }
  if (!req || typeof req !== 'object' || Array.isArray(req)) return json_({ ok: false, error: 'bad_request' });
  try {
    return json_(route_(req));
  } catch (err) {
    var msg = String(err && err.message || err);
    // an error code reaches the client; a raw exception is kept in the audit trail
    if (!/^[a-z_]+$/.test(msg)) { try { logAudit_('server_error', 'system', msg.slice(0, 500)); } catch (e2) {} msg = 'server_error'; }
    return json_({ ok: false, error: msg });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function requireAuth_(req) {
  var claim = authToken_(req.token);
  if (!claim) throw new Error('auth_required');
  var user = getById_(SHEETS.USERS, claim.uid);
  if (!user || user.active === false) throw new Error('auth_required');
  if (claim.epoch !== epochOf_(user)) throw new Error('auth_required');
  return { user: user, hardExp: claim.hardExp };
}

// ---------- Whole-response cache ----------
// The sheet cache already saves re-reading a sheet; this saves running the
// request at all. A read action's full JSON is kept under a key that carries
// every sheet's version, so ANY write anywhere invalidates every cached
// response without each action having to declare what it depends on. Short
// TTL as well, because a few of these responses embed "hours since" figures.
var CACHEABLE_READ_ACTIONS_ = {
  getDashboardAll: 1, getSalesReport: 1, listHandoffs: 1, listEntries: 1, listMeta: 1,
  listDashboard: 1, getDashboardComparison: 1, getHeldCashTrend: 1, getShortfallByEntrant: 1,
  listAudit: 1, getReconciliation: 1, listAreaBulkBatches: 1, listRiskItems: 1,
  listCosts: 1, getCostReport: 1, getProfitReport: 1, purchasePlan: 1
};
// 10 minutes (was 2, raised 2026-11-29 for speed): every key carries every sheet's version, so any write
// already makes a new key; only "hours since" figures in a cached answer can be up to 10 minutes old
var RESP_CACHE_TTL_SEC = 600;

function dataVersion_() {
  var parts = [];
  for (var k in SHEETS) {
    // no cached answer reads the push devices: registering one must not clear every cache (review 2026-10-26)
    if (SHEETS.hasOwnProperty(k) && k !== 'PUSH_TOKENS' && k !== 'AUDIT') parts.push(version_(SHEETS[k]));
  }
  return parts.join('.');
}

// A cached answer is keyed by the sheets it read (2026-12-02, speed): any write anywhere used to change every
// key (dataVersion_), so a list was worked out again after an unrelated save (a photo, a stock move, a push
// device). Each answer now notes the sheets it read and the version of each at that moment (version_ and
// readSheet note them in exec_().deps); it is filed under those versions, and the list of sheets an action
// reads is kept per action (rdeps_, it only grows). A lookup builds the key from the current versions of that
// list: a write to any of them after the answer was worked out gives another key, so a stale answer is never
// served. Costing, listMeta (shared with the sign-in) and the audit list keep the old global key.
var RESP_GLOBAL_KEY_ = { listMeta: 1, listAudit: 1, listCosts: 1, getCostReport: 1, getProfitReport: 1 };
var RESP_DEPS_SKIP_ = { push_tokens: 1, audit: 1 };   // never read by a cached answer, written all day
function respDepsKey_(action) { return 'rdeps2_' + action; }
function respDepsGet_(cache, action) {
  try { var s = cache.get(respDepsKey_(action)); var a = s ? JSON.parse(s) : null; return Array.isArray(a) && a.length ? a : null; } catch (e) { return null; }
}
function respSheetKey_(action, req, user, pairs) {
  var payload = {};
  safeOwnKeys_(req).forEach(function (k) { if (k !== 'token' && k !== 'action') payload[k] = req[k]; });
  var raw = user.id + '|' + action + '|' + JSON.stringify(payload) + '|' + pairs.join('.');
  return 'resps_' + hmac_(raw, secret_() + '|resps').slice(0, 96);
}

// CacheService keys cap at 250 characters, and a report request carries a
// whole filter object — so the key is a hash of it, not the thing itself.
function responseCacheKey_(action, req, user) {
  var payload = {};
  safeOwnKeys_(req).forEach(function (k) {
    if (k !== 'token' && k !== 'action') payload[k] = req[k];
  });
  var raw = user.id + '|' + action + '|' + JSON.stringify(payload) + '|' + dataVersion_() + (action === 'listAudit' ? '|' + version_(SHEETS.AUDIT) : '');
  return 'resp_' + hmac_(raw, secret_() + '|resp').slice(0, 96);
}

// Reference data rides back on a successful admin write. The sheets it
// reads are already in this execution's memo, so it costs almost nothing
// here and saves a whole round trip on the client.
// Reads what is still unconsumed and marks it consumed as one step, under the
// script lock and against a fresh read, so a double tap or two phones cannot
// hand the same cash over twice. writeRow keeps a lock its caller holds.
// Work queued with afterCashLock_ (alerts, emails) runs once the lock is released,
// and only when the locked work finished without throwing (2026-10-18).
// a preview only: true, not merely truthy, as every action reads it (2026-11-30)
function dryRun_(req) { return !!req && req.dryRun === true; }
function withCashLock_(fn) {
  // already inside: the outer call keeps the lock and sends the queued work
  if (exec_().inCashLock) return fn();
  var lock = scriptLock_();
  lock.waitLock(30000);
  var ex = exec_(), ok = false, res;
  ex.afterLock = []; ex.inCashLock = true;
  try { freshenExec_(); res = fn(); ok = true; }
  finally {
    ex.inCashLock = false;
    try { lock.releaseLock(); } catch (e) {}
    var queued = ex.afterLock || []; ex.afterLock = [];
    if (ok) queued.forEach(function (job) { try { job(); } catch (e) { console.error('after lock: ' + e); } });
  }
  return res;
}
function afterCashLock_(job) {
  var ex = exec_();
  if (ex.inCashLock) { (ex.afterLock = ex.afterLock || []).push(job); return; }
  try { job(); } catch (e) { console.error('after lock: ' + e); }
}

function withMeta_(result, req, user) {
  if (result && result.ok) {
    try { result.meta = actionMeta_(req, user); } catch (e) { /* the write still succeeded */ }
  }
  return result;
}

// Where a request's time goes (2026-11-06, speed): the server's own milliseconds per stage ride back as _ms.
var ROUTE_MS_ = null;
function msMark_(k) { if (ROUTE_MS_) ROUTE_MS_[k] = Date.now() - ROUTE_MS_.t0; }
// The cities Best Gas serves, for the bubbles on the sign-in page, so a new branch or a new city
// shows there by itself (the owner, 2026-12-03). Public (the page has no session yet), so it answers
// only what the page shows anyway: each city's name in ar/en/ur and its number of active branches.
// Kept for ten minutes in the script cache.
function actionSignInCities_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('signInCities');
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* rebuild */ } }
  var tr = Object.create(null);
  readSheet(SHEETS.TRANSLATIONS).forEach(function (r) { if (r && r.src) tr[String(r.src).trim()] = r; });
  var by = Object.create(null), order = [];
  readSheet(SHEETS.LOCATIONS).forEach(function (l) {
    if (!l || l.active === false) return;
    var c = String(l.city || '').trim();
    if (!c) return;
    if (!by[c]) { by[c] = 0; order.push(c); }
    by[c]++;
  });
  var cities = order.map(function (c) {
    var r = tr[c] || {};
    return { ar: c, en: String(r.en || c), ur: String(r.ur || c), n: by[c] };
  }).sort(function (a, b) { return b.n - a.n || (a.ar < b.ar ? -1 : 1); });
  var res = { ok: true, cities: cities, total: cities.reduce(function (s, c) { return s + c.n; }, 0) };
  try { cache.put('signInCities', JSON.stringify(res), 600); } catch (e) { /* no cache: fine */ }
  return res;
}

function route_(req) {
  resetExecMemo_();
  ROUTE_MS_ = { t0: Date.now() };
  var action = req.action;
  if (!action) throw new Error('missing_action');

  if (action === 'login') return actionLogin_(req);
  // the code step after a correct password on an account with two-factor sign-in (2026-12-10)
  if (action === 'loginTwoFactor') return actionLoginTwoFactor_(req);
  if (action === 'forgotPassword') return actionForgotPassword_(req);
  // invitation accept page -- the person has no account password yet
  if (action === 'inviteInfo') return actionInviteInfo_(req);
  if (action === 'acceptInvite') return actionAcceptInvite_(req);
  // the sign-in page's city bubbles: cities and active branch counts only, nothing else (the owner, 2026-12-03)
  if (action === 'signInCities') return actionSignInCities_();
  // the QR on a printed contract: number, parties, dates and state for the holder of its stamp (Contracts.gs)
  if (action === 'verifyContract') return actionVerifyContract_(req);

  // every other action requires a session
  var session = requireAuth_(req);
  var user = session.user;
  msMark_('auth');
  runOneTimeMigrations_();
  msMark_('mig');
  // the area an area manager is working in, for this request only (area switching, 2026-10-06)
  setActiveArea_(user, req.activeAreaId);
  var newToken = renewToken_(user.id, session.hardExp, epochOf_(user));
  // a temporary sign-in is changed before anything else (security review 2026-10-04)
  if (user.mustChangePw && ['whoami', 'bootstrap', 'changePassword', 'setLanguage', 'logout'].indexOf(action) < 0) return { ok: false, error: 'first_login_change', token: newToken };
  // admin and finance set up two-step sign-in before anything else (the owner, 2026-12-12): until then the session
  // reaches only the setup itself, and bootstrap answers without the company's reference data
  var tfaGate = tfaRequired_(user) && user.tfaOn !== true;
  if (tfaGate && TFA_GATE_ACTIONS_.indexOf(action) < 0) return { ok: false, error: 'twofa_setup_required', token: newToken };

  var handlers = {
    // self-service
    whoami: function () { return { user: publicUser_(user) }; },
    logout: function () { return actionLogout_(req, user); },
    // Reopening the app used to be whoami then listMeta: two round trips
    // before anything could render. One call returns both.
    bootstrap: function () { if (tfaGate) return { ok: true, user: publicUser_(user), meta: null }; var meta = actionMeta_(req, user); return { ok: true, user: publicUser_(user), meta: meta }; },
    setLanguage: function () { return actionSetLanguage_(req, user); },
    changePassword: function () { return actionChangePassword_(req, user); },
    // two-factor sign-in, each person's own (2026-12-10)
    twofaStatus: function () { return actionTwofaStatus_(req, user); },
    twofaSetupStart: function () { return actionTwofaSetupStart_(req, user); },
    twofaSetupConfirm: function () { return actionTwofaSetupConfirm_(req, user); },
    twofaDisable: function () { return actionTwofaDisable_(req, user); },
    twofaNewCodes: function () { return actionTwofaNewCodes_(req, user); },
    adminResetTwoFactor: function () { return withMeta_(actionAdminResetTwoFactor_(req, user), req, user); },
    // push notifications (Push.gs): a person's own devices only
    registerPushToken: function () { return actionRegisterPushToken_(req, user); },
    unregisterPushToken: function () { return actionUnregisterPushToken_(req, user); },
    setPushPref: function () { return actionSetPushPref_(req, user); },
    sendTestPush: function () { return actionSendTestPush_(req, user); },
    adminGetPushConfig: function () { return actionAdminGetPushConfig_(req, user); },
    adminGetOdooConfig: function () { return actionAdminGetOdooConfig_(req, user); },
    adminSetOdooConfig: function () { return actionAdminSetOdooConfig_(req, user); },
    adminTestOdoo: function () { return actionAdminTestOdoo_(req, user); },
    adminDiscoverOdoo: function () { return actionAdminDiscoverOdoo_(req, user); },
    adminGetOdooMap: function () { return actionAdminGetOdooMap_(req, user); },
    adminSaveOdooMap: function () { return actionAdminSaveOdooMap_(req, user); },
    odooVariance: function () { return actionOdooVariance_(req, user); },
    odooPurchVsSold: function () { return actionOdooPurchVsSold_(req, user); },
    odooPurchVsSoldLines: function () { return actionOdooPurchVsSoldLines_(req, user); },
    getOdooLastCosts: function () { return actionOdooLastCosts_(req, user); },
    getOdooStock: function () { return actionOdooStock_(req, user); },
    getOdooCounts: function () { return actionOdooCounts_(req, user); },
    listDepositsToConfirm: function () { return actionListDepositsToConfirm_(req, user); },
    confirmDeposit: function () { return withCashLock_(function () { return actionConfirmDeposit_(req, user); }); },
    adminSetPushConfig: function () { return withMeta_(actionAdminSetPushConfig_(req, user), req, user); },

    // reference data
    listDashboard: function () { return actionDashboard_(req, user); },
    myPendingActions: function () { return actionMyPendingActions_(req, user); },
    redFlags: function () { return actionRedFlags_(req, user); },
    getJourney: function () { return actionGetJourney_(req, user); },
    getDashboardAll: function () { return actionDashboardAll_(req, user); },
    listMeta: function () { return actionMeta_(req, user); },

    // entries
    voidEntries: function () { return withCashLock_(function () { return actionVoidEntries_(req, user); }); },
    adminVoidTransaction: function () { return withCashLock_(function () { return actionAdminVoidTransaction_(req, user); }); },
    adminCancelBanked: function () { return withCashLock_(function () { return actionAdminCancelBanked_(req, user); }); },
    deputyValidateHandoff: function () { var r = withCashLock_(function () { return actionDeputyValidateHandoff_(req, user); }); if (r && r.ok) r.wa = waNotifyCollector_(r.handoff); return r; },
    // several requests approved in one click (2026-10-31)
    deputyValidateMany: function () { var r = withCashLock_(function () { return actionDeputyValidateMany_(req, user); }); if (r && r.ok) { r.wa = (r.handoffs || []).map(waNotifyCollector_).filter(Boolean); delete r.handoffs; } return r; },
    deputyReturnHandoff: function () { return withCashLock_(function () { return actionDeputyReturnHandoff_(req, user); }); },
    createDailyEntry: function () { return withCashLock_(function () { return actionCreateEntry_(req, user); }); },
    // a preview (dryRun) writes nothing, so it takes no lock (2026-11-30, speed): it used to queue every save in the
    // company behind it, and the real save checks everything again under the lock
    importDailyEntries: function () { return dryRun_(req) ? actionImportEntries_(req, user) : withCashLock_(function () { return actionImportEntries_(req, user); }); },
    listEntries: function () { return actionListEntries_(req, user); },

    // handoffs
    createHandoff: function () { if (dryRun_(req)) return actionCreateHandoff_(req, user); var r = withCashLock_(function () { healLinks_(); return actionCreateHandoff_(req, user); }); if (r && r.ok && r.handoff && r.handoff.kind === 'collector_to_collector' && r.handoff.status === 'pending') r.wa = waNotifyCollector_(r.handoff); return r; },
    confirmHandoff: function () { return withCashLock_(function () { return actionConfirmHandoff_(req, user); }); },
    confirmHandoffMany: function () { return withCashLock_(function () { return actionConfirmHandoffMany_(req, user); }); },
    disputeHandoff: function () { return withCashLock_(function () { return actionDisputeHandoff_(req, user); }); },
    resolveDispute: function () { return withCashLock_(function () { return actionResolveDispute_(req, user); }); },
    recordDeposit: function () { return dryRun_(req) ? actionRecordDeposit_(req, user) : withCashLock_(function () { healLinks_(); return actionRecordDeposit_(req, user); }); },
    uploadEntryPhoto: function () { return actionUploadEntryPhoto_(req, user); },
    listHandoffs: function () { return actionListHandoffs_(req, user); },
    // the command palette: read-only, the screens' own scope (2026-10-19)
    globalSearch: function () { return actionGlobalSearch_(req, user); },
    collectionsData: function () { return actionCollectionsData_(req, user); },
    getNewspaper: function () { return actionGetNewspaper_(req, user); },
    getNewspaperCars: function () { return actionGetNewspaperCars_(req, user); },
    collectorLedger: function () { return actionCollectorLedger_(req, user); },
    collectionReports: function () { return actionCollectionReports_(req, user); },
    dataHealthCheck: function () { return actionDataHealthCheck_(req, user); },
    mailHealth: function () { return actionMailHealth_(req, user); },
    adminSendTestMail: function () { return actionAdminSendTestMail_(req, user); },
    adminSetWhatsApp: function () { return actionAdminSetWhatsApp_(req, user); },
    adminWhatsAppUse: function () { return actionAdminWhatsAppUse_(req, user); },
    adminTestWhatsApp: function () { return actionAdminTestWhatsApp_(req, user); },
    // daily report / reminder sent to the admin now, and a person's WhatsApp pairing code (2026-12-07)
    adminTestWhatsAppDaily: function () { return actionAdminTestWhatsAppDaily_(req, user); },
    waPairCode: function () { return actionWaPairCode_(req, user); },
    waPairStatus: function () { return actionWaPairCode_({ peek: true }, user); },
    addInventoryMove: function () { return actionAddInventoryMove_(req, user); },
    // a count is submitted and posts only once approved (2026-11-04); the old name submits too
    recordStockCount: function () { return actionStockCountSubmit_(req, user); },
    stockCountSubmit: function () { return actionStockCountSubmit_(req, user); },
    stockCountOpen: function () { return actionStockCountOpen_(req, user); },
    stockCountSave: function () { return actionStockCountSave_(req, user); },
    stockCountDecide: function () { return actionStockCountDecide_(req, user); },
    stockCountCancel: function () { return actionStockCountCancel_(req, user); },
    stockCountPreview: function () { return actionStockCountPreview_(req, user); },
    listStockCounts: function () { return actionListStockCounts_(req, user); },
    voidInventoryMove: function () { return actionVoidInventoryMove_(req, user); },
    purchaseDayStatus: function () { return actionPurchaseDayStatus_(req, user); },
    purchaseDayConfirm: function () { return actionPurchaseDayConfirm_(req, user); },
    replaceOpenings: function () { return actionReplaceOpenings_(req, user); },
    adminImportPurchases: function () { return actionAdminImportPurchases_(req, user); },
    getInventoryReport: function () { return invLeanShort_(actionInventoryReport_(req, user)); },
    firstDataDay: function () { return actionFirstDataDay_(); },
    getInventoryLive: function () { return actionInventoryLive_(req, user); },
    purchasePlan: function () { return actionPurchasePlan_(req, user); },
    setPlanSeason: function () { return actionSetPlanSeason_(req, user); },
    getStockLedger: function () { return actionStockLedger_(req, user); },
    recordCustomerPayment: function () { return actionRecordCustomerPayment_(req, user); },
    voidCustomerPayment: function () { return actionVoidCustomerPayment_(req, user); },
    listCustomerPayments: function () { return actionListCustomerPayments_(req, user); },
    getCustomerStatement: function () { return actionCustomerStatement_(req, user); },
    getCustomerBalances: function () { return actionCustomerBalances_(req, user); },
    getInvoiceCandidates: function () { return actionInvoiceCandidates_(req, user); },
    createInvoice: function () { return actionCreateInvoice_(req, user); },
    creditInvoice: function () { return actionCreditInvoice_(req, user); },
    listInvoices: function () { return actionListInvoices_(req, user); },
    // quotations and supply contracts (Contracts.gs)
    saveCustomerProfile: function () { return actionSaveCustomerProfile_(req, user); },
    // people, cars and devices from one sheet (BaseRecords.gs)
    baseRecordsPlan: function () { return actionBaseRecordsPlan_(req, user); },
    baseRecordsApply: function () { return withMeta_(actionBaseRecordsApply_(req, user), req, user); },
    baseRecordsUndo: function () { return withMeta_(actionBaseRecordsUndo_(req, user), req, user); },
    baseRecordsList: function () { return actionBaseRecordsList_(req, user); },
    suggestCustomerCompanies: function () { return actionSuggestCustomerCompanies_(req, user); },
    applyCustomerCompanies: function () { return withMeta_(actionApplyCustomerCompanies_(req, user), req, user); },
    saveCustomerCompany: function () { return withMeta_(actionSaveCustomerCompany_(req, user), req, user); },
    setCustomerBranches: function () { return withMeta_(actionSetCustomerBranches_(req, user), req, user); },
    deleteCustomerCompany: function () { return withMeta_(actionDeleteCustomerCompany_(req, user), req, user); },
    companyStatement: function () { return actionCompanyStatement_(req, user); },
    recordCompanyPayment: function () { return actionRecordCompanyPayment_(req, user); },
    voidCompanyPayment: function () { return actionVoidCompanyPayment_(req, user); },
    listQuotations: function () { return actionListQuotations_(req, user); },
    getQuotation: function () { return actionGetQuotation_(req, user); },
    saveQuotation: function () { return actionSaveQuotation_(req, user); },
    submitQuotation: function () { return actionSubmitQuotation_(req, user); },
    decideQuotation: function () { return actionDecideQuotation_(req, user); },
    acceptQuotation: function () { return actionAcceptQuotation_(req, user); },
    cancelQuotation: function () { return actionCancelQuotation_(req, user); },
    reviseQuotation: function () { return actionReviseQuotation_(req, user); },
    listContracts: function () { return actionListContracts_(req, user); },
    getContract: function () { return actionGetContract_(req, user); },
    createContract: function () { return actionCreateContract_(req, user); },
    saveContract: function () { return actionSaveContract_(req, user); },
    submitContract: function () { return actionSubmitContract_(req, user); },
    decideContract: function () { return actionDecideContract_(req, user); },
    amendContract: function () { return actionAmendContract_(req, user); },
    terminateContract: function () { return actionTerminateContract_(req, user); },
    cancelContract: function () { return actionCancelContract_(req, user); },
    uploadCompanySeal: function () { return actionUploadCompanySeal_(req, user); },
    getSealImage: function () { return actionGetSealImage_(req, user); },
    transferInventory: function () { return actionTransferInventory_(req, user); },
    carStockMove: function () { return actionCarStockMove_(req, user); },
    importInventoryDay: function () { return actionImportInventoryDay_(req, user); },
    inventorySetupProposal: function () { return actionInventorySetupProposal_(req, user); },
    inventorySetupPreview: function () { return actionInventorySetupPreview_(req, user); },
    applyInventorySetup: function () { return withMeta_(actionApplyInventorySetup_(req, user), req, user); },

    // costing and profitability (see Costing.gs)
    listCosts: function () { return actionListCosts_(req, user); },
    saveCostLine: function () { return actionSaveCostLine_(req, user); },
    changeCostLine: function () { return actionChangeCostLine_(req, user); },
    endCostLine: function () { return actionEndCostLine_(req, user); },
    voidCostLine: function () { return actionVoidCostLine_(req, user); },
    importCostLines: function () { return actionImportCostLines_(req, user); },
    importHistorySales: function () { return actionImportHistorySales_(req, user); },
    listHistorySales: function () { return actionListHistorySales_(req, user); },
    setProductCost: function () { return withMeta_(actionSetProductCost_(req, user), req, user); },
    setStockItemCost: function () { return withMeta_(actionSetStockItemCost_(req, user), req, user); },
    getRateHistory: function () { return actionGetRateHistory_(req, user); },
    getCostReport: function () { return actionCostReport_(req, user); },
    getProfitReport: function () { return actionProfitReport_(req, user); },

    // reporting
    getSalesReport: function () { var sr = actionSalesReport_(req, user); if (sr && sr.ok && Array.isArray(sr.entries)) leanRows_(sr.entries); return sr; },
    getShortfallByEntrant: function () { return actionShortfallByEntrant_(req, user); },
    getDashboardComparison: function () { return actionDashboardComparison_(req, user); },
    getHeldCashTrend: function () { return actionHeldCashTrend_(req, user); },
    listAudit: function () { return actionListAudit_(req, user); },
    getFile: function () { return actionGetFile_(req, user); },

    // bank reconciliation — admin/finance only, same authority split as
    // dispute resolution (see Reconciliation.gs)
    importBankStatement: function () { return withCashLock_(function () { return actionImportBankStatement_(req, user); }); },
    getReconciliation: function () { return actionReconciliationSummary_(req, user); },
    manualMatchReconciliation: function () { return withCashLock_(function () { return actionManualMatchReconciliation_(req, user); }); },
    unmatchReconciliation: function () { return withCashLock_(function () { return actionUnmatchReconciliation_(req, user); }); },

    // SLA escalation on stale (long-pending) handoffs, and a second
    // sign-off flag on large confirmed amounts (see Collection.gs)
    runStaleCheck: function () { return actionRunStaleCheck_(req, user); },
    branchDayStatus: function () { return actionBranchDayStatus_(req, user); },
    missingEntryBranches: function () { return actionMissingEntryBranches_(req, user); },
    runMissingEntriesCheck: function () { return actionRunMissingEntriesCheck_(req, user); },
    adminInstallStaleTrigger: function () { return actionAdminInstallStaleTrigger_(req, user); },
    approveReceiptDiff: function () { return withCashLock_(function () { return actionApproveReceiptDiff_(req, user); }); },
    acknowledgeSecondApproval: function () { return withCashLock_(function () { return actionAcknowledgeSecondApproval_(req, user); }); },
    adminCorrectReceipt: function () { return withCashLock_(function () { return actionAdminCorrectReceipt_(req, user); }); },

    // operational risk / complaint register (see Risk.gs)
    createRiskItem: function () { return actionCreateRiskItem_(req, user); },
    listRiskItems: function () { return actionListRiskItems_(req, user); },
    updateRiskItemStatus: function () { return actionUpdateRiskItemStatus_(req, user); },

    // area-manager bulk upload -> Deputy Operations Manager approval — a
    // toggleable exception to the normal driver/store-manager chain, see
    // CLAUDE.md and checkClusterBulkEntryScope_ (Collection.gs).
    bulkSubmitAreaBatch: function () { return dryRun_(req) ? actionBulkSubmitAreaBatch_(req, user) : withCashLock_(function () { return actionBulkSubmitAreaBatch_(req, user); }); },
    listAreaBulkBatches: function () { return actionListAreaBulkBatches_(req, user); },
    areaBulkBatchDetail: function () { return actionAreaBulkBatchDetail_(req, user); },
    areaBatchRows: function () { return actionAreaBatchRows_(req, user); },
    deputyApproveBatch: function () { var r = withCashLock_(function () { return actionDeputyApproveBatch_(req, user); }); if (r && r.ok && r.handoffs) r.wa = r.handoffs.map(waNotifyCollector_).filter(Boolean); return r; },
    deputyRejectBatch: function () { return withCashLock_(function () { return actionDeputyRejectBatch_(req, user); }); },

    // admin — users (special: password/invite logic)
    // withMeta_ appends the refreshed reference data to a successful write,
    // so the client never has to follow it with a listMeta round trip —
    // on Apps Script that second call costs as much as the write itself.
    adminCreateUser: function () { return withMeta_(actionAdminCreateUser_(req, user), req, user); },
    adminUpdateUser: function () { return withMeta_(actionAdminUpdateUser_(req, user), req, user); },
    adminResetPassword: function () { return withMeta_(actionAdminResetPassword_(req, user), req, user); },
    adminMoveCollectorRequests: function () { return dryRun_(req) ? actionAdminMoveCollectorRequests_(req, user) : withCashLock_(function () { return actionAdminMoveCollectorRequests_(req, user); }); },
    adminResendInvite: function () { return withMeta_(actionAdminResendInvite_(req, user), req, user); },
    adminImportUsers: function () { return withMeta_(actionAdminImportUsers_(req, user), req, user); },

    // admin — full control over the hierarchy: location -> store/car -> pos,
    // plus clusters. One generic save/delete pair per entity kind so every
    // level (including reassigning a POS device to a different driver) goes
    // through the same reviewed path.
    // the admin's transfer takes effect at once; anyone else's is a request (2027-01-02, the owner)
    transfer: function () { return user.role !== 'admin' ? (dryRun_(req) ? trqRequest_(req, user) : withCashLock_(function () { return trqRequest_(req, user); })) : dryRun_(req) ? actionTransfer_(req, user) : withMeta_(withCashLock_(function () { return actionTransfer_(req, user); }), req, user); },
    getAssistant: function () { return actionAssistantAsk_(req, user); },
    getDayTimeline: function () { return actionDayTimeline_(req, user); },
    listTransferRequests: function () { return actionListTransferRequests_(req, user); },
    transferDecide: function () { return dryRun_(req) ? actionTransferDecide_(req, user) : withMeta_(withCashLock_(function () { return actionTransferDecide_(req, user); }), req, user); },
    undoTransfer: function () { return withMeta_(withCashLock_(function () { return actionUndoTransfer_(req, user); }), req, user); },
    adminSaveEntity: function () { return withMeta_(actionAdminSaveEntity_(req, user), req, user); },
    adminDeleteEntity: function () { return withMeta_(actionAdminDeleteEntity_(req, user), req, user); },
    adminImportCustomers: function () { return withMeta_(actionAdminImportCustomers_(req, user), req, user); },
    adminImportEntities: function () { return withMeta_(actionAdminImportEntities_(req, user), req, user); },
    adminSetConfig: function () { return withMeta_(actionAdminSetConfig_(req, user), req, user); },
    // the permissions matrix, edited by the admin (2026-12-11, Admin.gs)
    adminGetPermissions: function () { return actionAdminGetPermissions_(req, user); },
    adminSetPermissions: function () { return withMeta_(actionAdminSetPermissions_(req, user), req, user); },
    adminGetUserPermissions: function () { return actionAdminGetUserPermissions_(req, user); },
    adminSetUserPermissions: function () { return withMeta_(actionAdminSetUserPermissions_(req, user), req, user); },
    adminSaveTranslation: function () { return withMeta_(actionAdminSaveTranslation_(req, user), req, user); },
    adminFillTranslations: function () { return withMeta_(actionAdminFillTranslations_(req, user), req, user); },
    // starts a fresh round of testing by archiving the movement tabs —
    // renames, never deletes (see Admin.gs)
    adminArchiveTransactions: function () { return actionAdminArchiveTransactions_(req, user); },
    // a date range, with its whole chain; previewed first, and reversible (2026-10-08)
    archiveRangePreview: function () { return actionArchiveRange_(req, user, true); },
    archiveRange: function () { return actionArchiveRange_(req, user, false); },
    archiveRestore: function () { return actionArchiveRestore_(req, user); },
    listArchiveRuns: function () { return actionListArchiveRuns_(req, user); },
    archiveBackupList: function () { return actionArchiveBackupList_(req, user); },
    archiveBackupPart: function () { return actionArchiveBackupPart_(req, user); },
    archivePurge: function () { return actionArchivePurge_(req, user); },
    traceNumber: function () { return actionTraceNumber_(req, user); }
  };

  if (!hasOwn_(handlers, action)) throw new Error('unknown_action');

  // a row of the admin's permissions table is checked before any cached answer is served
  permGateAction_(action, user);
  var cacheable = hasOwn_(CACHEABLE_READ_ACTIONS_, action);
  var respKey = null, cache = null, bySheet = null;
  if (cacheable && !hasOwn_(RESP_GLOBAL_KEY_, action)) {
    try {
      cache = CacheService.getScriptCache();
      var known = respDepsGet_(cache, action) || [], start = Object.create(null);
      known.forEach(function (n) { start[n] = version_(n); });
      if (known.length) {
        var hk = respSheetKey_(action, req, user, known.map(function (n) { return n + ':' + start[n]; }));
        msMark_('key');
        var hitS = cacheGetBig_(cache, hk);
        if (hitS) { var cs = JSON.parse(hitS); cs.token = newToken; msMark_('hit'); cs._ms = msOut_(); return cs; }
        msMark_('miss');
      }
      bySheet = { known: known, start: start };
      exec_().deps = Object.create(null);
    } catch (e) { bySheet = null; exec_().deps = null; }
    cacheable = false;
  }
  if (cacheable) {
    try {
      cache = CacheService.getScriptCache();
      respKey = responseCacheKey_(action, req, user);
      msMark_('key');
      var hit = cacheGetBig_(cache, respKey);
      if (hit) {
        var cached = JSON.parse(hit);
        cached.token = newToken;   // the session token is never cached
        msMark_('hit'); cached._ms = msOut_();
        return cached;
      }
      msMark_('miss');
    } catch (e) { respKey = null; }
  }

  // push notifications the action asks for are gathered and sent once it has returned (Push.gs)
  exec_().pushBatch = [];
  msMark_('pre');
  var result = handlers[action]();
  msMark_('act');
  if (bySheet) {
    var seen = exec_().deps || {}; exec_().deps = null;
    if (result && result.ok) {
      try {
        var names = Object.create(null);
        bySheet.known.forEach(function (n) { names[n] = 1; });
        Object.keys(seen).forEach(function (n) { if (!RESP_DEPS_SKIP_[n]) names[n] = 1; });
        var list = Object.keys(names).sort();
        var pairs = list.map(function (n) { return n + ':' + (Object.prototype.hasOwnProperty.call(seen, n) ? seen[n] : bySheet.start[n]); });
        if (list.length !== bySheet.known.length) cache.put(respDepsKey_(action), JSON.stringify(list), 21600);
        var tcS = {};
        safeOwnKeys_(result).forEach(function (k) { if (k !== 'token') tcS[k] = result[k]; });
        cachePutBig_(cache, respSheetKey_(action, req, user, pairs), JSON.stringify(tcS), RESP_CACHE_TTL_SEC);
      } catch (e) { /* the cache never fails a request */ }
    }
  }
  // an action that answered ok:false did not happen: nothing it queued goes out
  if (result && result.ok === false) exec_().pushBatch = null;
  else { try { pushFlush_(); } catch (e) { /* push is best-effort */ } }
  if (respKey && result && result.ok) {
    try {
      var toCache = {};
      safeOwnKeys_(result).forEach(function (k) { if (k !== 'token') toCache[k] = result[k]; });
      cachePutBig_(cache, respKey, JSON.stringify(toCache), RESP_CACHE_TTL_SEC);
    } catch (e) { /* oversized or unavailable cache must never fail a request */ }
  }
  // after the action: a changed sign-in raises the epoch, and this device keeps its session;
  // signing out hands back no session at all
  if (action === 'logout') delete result.token;
  else result.token = renewToken_(user.id, session.hardExp, epochOf_(user));
  msMark_('done'); if (result && typeof result === 'object') result._ms = msOut_();
  return result;
}
function msOut_() { var o = {}; if (ROUTE_MS_) Object.keys(ROUTE_MS_).forEach(function (k) { if (k !== 't0') o[k] = ROUTE_MS_[k]; }); return o; }

// The reference data for a sign-in: the saved copy of listMeta for this person when nothing changed since (2026-11-11,
// speed), else worked out and saved the same way a listMeta answer is. A sign-in has no active area, as listMeta without one.
function loginMeta_(req, user, lms) {
  var cache = null, key = null;
  try {
    cache = CacheService.getScriptCache(); key = responseCacheKey_('listMeta', {}, user);
    var hit = cacheGetBig_(cache, key);
    if (hit) { lms.metaCache = 'hit'; return JSON.parse(hit); }
  } catch (e) { key = null; }
  var meta = actionMeta_(req, user);
  lms.metaCache = 'miss';
  if (key && meta && meta.ok) {
    try { var tc = {}; safeOwnKeys_(meta).forEach(function (k) { if (k !== 'token') tc[k] = meta[k]; }); cachePutBig_(cache, key, JSON.stringify(tc), RESP_CACHE_TTL_SEC); } catch (e) { /* the cache is a convenience */ }
  }
  return meta;
}
function actionLogin_(req) {
  var lt0 = Date.now(), lms = {};
  var login = String(req.email || '').trim();
  if (!login) throw new Error('missing_email');
  var lockKey = loginKey_(login);
  if (checkLock_(lockKey)) {
    return { ok: false, error: 'locked' };
  }
  var pw = String(req.password || '').trim();
  var user = userByLogin_(login);
  if (user && user.active !== false && user.inviteStatus === 'invited' && !user.pass) {
    // no password exists until the invitation is accepted
    noteFail_(lockKey);
    return { ok: false, error: 'invite_pending' };
  }
  // A temporary password from "forgot password" works alongside the real
  // one for an hour; whichever is used first ends it.
  var viaReset = !!(user && user.active !== false && user.resetPass && Number(user.resetExpires || 0) > Date.now() &&
    !verifyPw_(pw, user.salt, user.pass) && verifyPw_(pw, user.resetSalt, user.resetPass));
  if (!user) hashPw_(pw, randomSalt_());   // the same work either way, so the timing tells nothing
  if (!user || user.active === false || (!viaReset && !verifyPw_(pw, user.salt, user.pass))) {
    noteFail_(lockKey);
    return { ok: false, error: 'invalid_credentials' };
  }
  lms.verify = Date.now() - lt0;
  clearFail_(lockKey);
  // Two-factor sign-in (2026-12-10): the password alone gives no session. Nothing is written yet, not even a
  // temporary password's swap: that waits for the code (finishLogin_), or an emailed temporary password alone
  // would replace the real one and sign the owner out.
  if (user.tfaOn === true) {
    if (tfaLocked_(user.id)) return { ok: false, error: 'locked' };
    return { ok: false, error: 'twofa_required', challenge: tfaChallenge_(user, viaReset) };
  }
  return finishLogin_(req, user, viaReset, lt0, lms, '');
}

// The rest of a sign-in once every check has passed: a temporary password takes over, the account turns
// active, and the session token is issued with the reference data.
function finishLogin_(req, user, viaReset, lt0, lms, how) {
  if (viaReset) {
    user.salt = user.resetSalt;
    user.pass = user.resetPass;
    user.mustChangePw = true;
    bumpEpoch_(user);   // whoever else was signed in is not any more
  }
  var hadReset = !!user.resetPass, wasNew = user.inviteStatus !== 'active';
  delete user.resetPass; delete user.resetSalt; delete user.resetExpires;
  if (user.inviteStatus !== 'active') {
    user.inviteStatus = 'active';
    if (!user.activatedAt) user.activatedAt = new Date().toISOString();
  }
  // The value on file is *before* this login overwrites it, i.e. the
  // previous session's login time — that's the one worth showing back to
  // the user ("last login: ..."), not the one that's happening right now.
  var previousLoginAt = user.lastLoginAt || null;
  // at most once an hour: every write to the users clears every cached report, for everyone
  if (viaReset || hadReset || wasNew || !previousLoginAt || Date.now() - new Date(previousLoginAt).getTime() > 3600000) {
    user.lastLoginAt = new Date().toISOString();
    writeRow(SHEETS.USERS, user);
  }
  lms.write = Date.now() - lt0;
  var token = issueToken_(user.id, epochOf_(user));
  // Reference data rides along with the login reply, so the client can
  // render straight away instead of making a second round trip for listMeta.
  var meta = (tfaRequired_(user) && user.tfaOn !== true) ? null : loginMeta_(req, user, lms);
  lms.meta = Date.now() - lt0;
  // the sign-in's own timings stay on the audit trail, so a slow one can be read afterwards
  logAudit_('login', user.id, (how ? how + '; ' : '') + 'ms verify ' + lms.verify + ', write ' + lms.write + ', data ' + lms.meta + ' (' + lms.metaCache + ')');
  lms.total = Date.now() - lt0;
  return { ok: true, token: token, user: publicUser_(user), previousLoginAt: previousLoginAt, meta: meta, _ms: lms };
}

// Self-service password reset — no session required, since a locked-out user
// has no session. Always returns { ok:true } whether or not the email has an
// account, so this can't be used to enumerate registered addresses.
//
// Throttling is a short per-email cooldown (30s), separate from the login
// brute-force lockout (checkLock_/noteFail_, 8 strikes/15min) — reusing that
// mechanism here backfired: a nervous user clicking "send" a few times while
// waiting for the email locked themselves out for 15 minutes, silently, with
// the UI still showing "check your email" every time. `throttled: true`
// lets the client say "you already asked, wait a bit" instead of repeating
// the success message — it still never reveals whether the account exists.
function actionForgotPassword_(req) {
  var login = String(req.email || '').trim();
  if (!login) return { ok: true };
  // an iqama sign-in has no mailbox: the admin gives a new password
  if (login.indexOf('@') < 0) return { ok: true, askAdmin: true };
  var cache = CacheService.getScriptCache();
  var throttleKey = 'fpwait_' + login.toLowerCase();
  if (cache.get(throttleKey)) return { ok: true, throttled: true };
  cache.put(throttleKey, '1', 30);
  // Anyone can call this, so it has a ceiling of its own: cycling through
  // staff addresses must not use up the day's email quota.
  var user = userByEmail_(login);
  if (!user || user.active === false) return { ok: true };
  // the ceiling counts real accounts only, so a flood of made-up addresses
  // cannot block everyone's recovery (security review 2026-10-04)
  var hourKey = 'fp_hour_' + Math.floor(Date.now() / 3600000);
  var sentThisHour = Number(cache.get(hourKey) || 0);
  if (sentThisHour >= 40) return { ok: true, throttled: true };
  cache.put(hourKey, String(sentThisHour + 1), 3600);
  if (user && user.active !== false && user.inviteStatus === 'invited') {
    // never accepted: send the invitation again rather than a temp password.
    // The link always points at the live app: this path needs no sign-in, so
    // a caller-supplied address could send the fresh token anywhere.
    var inviteToken = issueInvite_(user, null);
    writeRow(SHEETS.USERS, user);
    sendInvitation_(user, inviteToken, null, DEFAULT_APP_URL);
    logAudit_('forgot_password_reinvite', user.id, user.id);
  } else if (user && user.active !== false) {
    // The current password keeps working: a stranger asking for a reset
    // must not lock the person out. The temporary one lasts an hour.
    var temp = randomPassword_();
    var salt = randomSalt_();
    user.resetSalt = salt;
    user.resetPass = hashPw_(temp, salt);
    user.resetExpires = Date.now() + 3600000;
    writeRow(SHEETS.USERS, user);
    sendInvite_(user, temp);
    logAudit_('forgot_password_reset', user.id, user.id);
  }
  return { ok: true };
}

// Sign out everywhere (owner's choice, 2026-11-12): the account's epoch rises, so every token
// it ever issued (this device, a phone, a copied one) stops working at once. The row is read
// fresh under the lock so an admin's change a moment earlier is never written back over.
function actionLogout_(req, user) {
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var u = getById_(SHEETS.USERS, user.id);
    if (!u) return { ok: true };
    bumpEpoch_(u);
    writeRow(SHEETS.USERS, u);
    // every device of the person stops getting notifications (a lost phone's lock screen included);
    // a device signing in again registers its key afresh
    var nowIso = new Date().toISOString();
    readSheet(SHEETS.PUSH_TOKENS).forEach(function (p) {
      if (p.userId === user.id && p.active === true) { p.active = false; p.deactivatedAt = nowIso; p.deactivatedReason = 'logout_all'; writeRow(SHEETS.PUSH_TOKENS, p); }
    });
    logAudit_('logout_all', user.id, null);
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function actionSetLanguage_(req, user) {
  user.language = req.language === 'ar' || req.language === 'ur' ? req.language : 'en';
  user.languageChosen = true;
  writeRow(SHEETS.USERS, user);
  return { ok: true };
}

function actionChangePassword_(req, user) {
  if (req.newPassword != null) req.newPassword = String(req.newPassword).trim();
  if (req.currentPassword != null) req.currentPassword = String(req.currentPassword).trim();
  if (!req.newPassword || String(req.newPassword).length < 8) {
    return { ok: false, error: 'weak_password' };
  }
  if (!user.mustChangePw && !verifyPw_(req.currentPassword, user.salt, user.pass)) {
    return { ok: false, error: 'wrong_current_password' };
  }
  var salt = randomSalt_();
  user.salt = salt;
  user.pass = hashPw_(req.newPassword, salt);
  user.mustChangePw = false;
  bumpEpoch_(user);   // every other sign-in ends; this device gets a fresh token
  writeRow(SHEETS.USERS, user);
  logAudit_('change_password', user.id, null);
  return { ok: true };
}

// ---------- Two-factor sign-in (2026-12-10, the owner) ----------
// Optional per person, turned on from My account. An authenticator app (Google or Microsoft Authenticator)
// makes a 6-digit code every 30 seconds from a shared key (TOTP, RFC 6238, HMAC-SHA1, one step either side
// accepted). After a correct password such an account gets no session, only a signed 5-minute challenge;
// loginTwoFactor {challenge, code} trades it for the token. Ten one-time recovery codes stand in for a lost
// phone; an admin can also switch it off for someone (audited). The key is kept encrypted on the user row
// (tfaSecret) and is never sent again after setup; recovery codes are kept only as keyed hashes.
// SHA-1 is written out here because the Node runtimes' Utilities offer only HMAC-SHA256.
var TFA_STEP_SEC_ = 30, TFA_DIGITS_ = 6, TFA_WINDOW_ = 1, TFA_CHALLENGE_MS_ = 5 * 60 * 1000;
var TFA_FAILS_ = 5, TFA_LOCK_SEC_ = 15 * 60, TFA_SETUP_MS_ = 15 * 60 * 1000, TFA_CODES_N_ = 10;
var TFA_ISSUER_ = 'Best Gas';
var TFA_RC_ABC_ = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function sha1Bytes_(bytes) {
  var msg = bytes.map(function (b) { return b & 255; }), ml = msg.length, i;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  var hi = Math.floor(ml / 0x20000000), lo = (ml * 8) >>> 0;
  msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  var h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0, w = new Array(80);
  for (var off = 0; off < msg.length; off += 64) {
    for (i = 0; i < 16; i++) w[i] = (msg[off + 4 * i] << 24) | (msg[off + 4 * i + 1] << 16) | (msg[off + 4 * i + 2] << 8) | msg[off + 4 * i + 3];
    for (i = 16; i < 80; i++) { var x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
    var a = h0, b = h1, c = h2, d = h3, e = h4;
    for (i = 0; i < 80; i++) {
      var f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      var t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  var out = [];
  [h0, h1, h2, h3, h4].forEach(function (h) { out.push((h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255); });
  return out;
}
function hmacSha1Bytes_(key, msg) {
  key = key.map(function (b) { return b & 255; });
  if (key.length > 64) key = sha1Bytes_(key);
  while (key.length < 64) key.push(0);
  var ip = [], op = [];
  for (var i = 0; i < 64; i++) { ip.push(key[i] ^ 0x36); op.push(key[i] ^ 0x5c); }
  return sha1Bytes_(op.concat(sha1Bytes_(ip.concat(msg.map(function (b) { return b & 255; })))));
}
// HOTP (RFC 4226) for a counter: the counter's 8 bytes built without 32-bit operators, so a step past 2^31 is right
function hotp_(keyBytes, counter, digits) {
  var hi = Math.floor(counter / 4294967296), lo = counter - hi * 4294967296, msg = [];
  [hi, lo].forEach(function (n) { msg.push(Math.floor(n / 16777216) & 255, Math.floor(n / 65536) & 255, Math.floor(n / 256) & 255, n & 255); });
  var h = hmacSha1Bytes_(keyBytes, msg), o = h[19] & 15;
  var bin = ((h[o] & 0x7f) * 16777216) + (h[o + 1] << 16) + (h[o + 2] << 8) + h[o + 3];
  var s = String(bin % Math.pow(10, digits || TFA_DIGITS_));
  while (s.length < (digits || TFA_DIGITS_)) s = '0' + s;
  return s;
}
// TOTP (RFC 6238) at a time in seconds
function totp_(keyBytes, timeSec, digits) { return hotp_(keyBytes, Math.floor(timeSec / TFA_STEP_SEC_), digits); }

var B32_ABC_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode_(bytes) {
  var out = '', bits = 0, val = 0;
  bytes.forEach(function (b) { val = (val << 8) | (b & 255); bits += 8; while (bits >= 5) { out += B32_ABC_.charAt((val >>> (bits - 5)) & 31); bits -= 5; } val &= (1 << bits) - 1; });
  if (bits > 0) out += B32_ABC_.charAt((val << (5 - bits)) & 31);
  return out;
}
function base32Decode_(str) {
  var s = String(str || '').toUpperCase().replace(/[\s=-]/g, ''), out = [], bits = 0, val = 0;
  for (var i = 0; i < s.length; i++) {
    var n = B32_ABC_.indexOf(s.charAt(i));
    if (n < 0) return null;
    val = (val << 5) | n; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; val &= (1 << bits) - 1; }
  }
  return out;
}
// n random bytes (n <= 32): UUID randomness through an HMAC, as the passwords are made
function randomBytes_(n) {
  return Utilities.computeHmacSha256Signature(Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid(), Utilities.getUuid())
    .slice(0, n).map(function (b) { return b & 255; });
}
// the key on the row is XORed with a stream only the server can make (SECRET and the person's id)
function tfaSeal_(uid, bytes) {
  var ks = Utilities.computeHmacSha256Signature('tfa|' + uid, secret_() + '|tfakey');
  return 'e1:' + Utilities.base64EncodeWebSafe(bytes.map(function (b, i) { return (b ^ ks[i]) & 255; }));
}
function tfaOpen_(uid, sealed) {
  if (!sealed || String(sealed).indexOf('e1:') !== 0) return null;
  var ks = Utilities.computeHmacSha256Signature('tfa|' + uid, secret_() + '|tfakey');
  return Utilities.base64DecodeWebSafe(String(sealed).slice(3)).map(function (b, i) { return (b ^ ks[i]) & 255; });
}
// what a person typed: Arabic and Persian digits become ASCII, spaces and dashes go, letters are capitals
function tfaNorm_(code) {
  return String(code == null ? '' : code).replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); })
    .toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 40);
}
// the step a code belongs to within the window, or -1; a step already used is refused (replay)
function tfaMatchStep_(uid, keyBytes, code) {
  if (!keyBytes || !/^\d{6}$/.test(code)) return -1;
  var now = Math.floor(Date.now() / 1000), step = Math.floor(now / TFA_STEP_SEC_), hit = -1;
  for (var d = -TFA_WINDOW_; d <= TFA_WINDOW_; d++) {
    if (safeEq_(hotp_(keyBytes, step + d, TFA_DIGITS_), code) && hit < 0) hit = step + d;
  }
  if (hit < 0) return -1;
  var used = uid ? Number(CacheService.getScriptCache().get('tfastep_' + uid) || -1) : -1;
  return hit > used ? hit : -1;
}
function tfaNoteStep_(uid, step) { if (step >= 0) CacheService.getScriptCache().put('tfastep_' + uid, String(step), 300); }

function tfaRcHash_(uid, norm) { return 'r1:' + hmac_(uid + '|' + norm, secret_() + '|tfarc'); }
function tfaNewCodes_(uid) {
  var shown = [], hashes = [];
  for (var i = 0; i < TFA_CODES_N_; i++) {
    var b = randomBytes_(10), s = '';
    b.forEach(function (x) { s += TFA_RC_ABC_.charAt(x % TFA_RC_ABC_.length); });
    shown.push(s.slice(0, 5) + '-' + s.slice(5));
    hashes.push(tfaRcHash_(uid, s));
  }
  return { shown: shown, hashes: hashes };
}
// the index of a matching recovery code, or -1; every stored code is compared, with no early exit
function tfaRcIndex_(u, norm) {
  if (!/^[A-Z0-9]{10}$/.test(norm)) return -1;
  var h = tfaRcHash_(u.id, norm), hit = -1;
  (Array.isArray(u.tfaCodes) ? u.tfaCodes : []).forEach(function (c, i) { if (safeEq_(c, h) && hit < 0) hit = i; });
  return hit;
}

// failed codes, wrong passwords on the 2FA screens: five in 15 minutes lock that person's code step
function tfaLocked_(uid) { return !!CacheService.getScriptCache().get('tfalock_' + uid); }
function tfaFail_(uid) {
  var cache = CacheService.getScriptCache(), n = Number(cache.get('tfafail_' + uid) || 0) + 1;
  cache.put('tfafail_' + uid, String(n), TFA_LOCK_SEC_);
  logAudit_('twofa_failed', uid, null);
  if (n >= TFA_FAILS_) { cache.put('tfalock_' + uid, '1', TFA_LOCK_SEC_); logAudit_('twofa_locked', uid, null); }
}
function tfaClearFails_(uid) { var cache = CacheService.getScriptCache(); cache.remove('tfafail_' + uid); cache.remove('tfalock_' + uid); }

// a signed challenge with its own key and prefix: authToken_ can never read one as a session
function tfaChallenge_(u, viaReset) {
  var payload = 'tfa2|' + u.id + '|' + (Date.now() + TFA_CHALLENGE_MS_) + '|' + epochOf_(u) + '|' + (viaReset ? 1 : 0) + '|' + Utilities.getUuid().slice(0, 8);
  return Utilities.base64EncodeWebSafe(payload) + '.' + hmac_(payload, tokenKey_() + '|2fa');
}
function tfaReadChallenge_(ch) {
  if (!ch || typeof ch !== 'string') return null;
  var parts = ch.split('.');
  if (parts.length !== 2) return null;
  var payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); } catch (e) { return null; }
  if (!safeEq_(hmac_(payload, tokenKey_() + '|2fa'), parts[1])) return null;
  var b = payload.split('|');
  if (b[0] !== 'tfa2' || !b[1] || Date.now() > Number(b[2])) return null;
  return { uid: b[1], epoch: Number(b[3] || 0), viaReset: b[4] === '1' };
}

function actionLoginTwoFactor_(req) {
  var lt0 = Date.now(), lms = {};
  var c = tfaReadChallenge_(req.challenge);
  if (!c) return { ok: false, error: 'twofa_expired' };
  // one password sign-in gives one session: a used challenge is spent
  var once = 'tfaused_' + String(hmac_(String(req.challenge), 'once')).slice(0, 40), oc = CacheService.getScriptCache();
  if (oc.get(once)) return { ok: false, error: 'twofa_expired' };
  var lock = scriptLock_();
  lock.waitLock(30000);
  var how = '', user = null, viaReset = false;
  try {
    freshenExec_();
    user = getById_(SHEETS.USERS, c.uid);
    if (!user || user.active === false || user.tfaOn !== true || epochOf_(user) !== c.epoch) return { ok: false, error: 'twofa_expired' };
    // the temporary password the challenge was made with must still be the live one
    viaReset = c.viaReset && !!user.resetPass && Number(user.resetExpires || 0) > Date.now();
    if (c.viaReset && !viaReset) return { ok: false, error: 'twofa_expired' };
    if (tfaLocked_(user.id)) return { ok: false, error: 'locked' };
    var code = tfaNorm_(req.code);
    var step = tfaMatchStep_(user.id, tfaOpen_(user.id, user.tfaSecret), code);
    if (step >= 0) { if (oc.get(once)) return { ok: false, error: 'twofa_expired' }; tfaNoteStep_(user.id, step); how = 'twofa'; oc.put(once, '1', 1800); }
    else {
      var ri = tfaRcIndex_(user, code);
      if (ri < 0) { tfaFail_(user.id); return { ok: false, error: 'twofa_invalid_code' }; }
      user.tfaCodes = user.tfaCodes.filter(function (x, i) { return i !== ri; });
      writeRow(SHEETS.USERS, user);
      logAudit_('twofa_recovery_used', user.id, String(user.tfaCodes.length));
      how = 'recovery';
      oc.put(once, '1', 1800);
    }
    tfaClearFails_(user.id);
  } finally { lock.releaseLock(); }
  lms.verify = Date.now() - lt0;
  var res = finishLogin_(req, user, viaReset, lt0, lms, how);
  if (how === 'recovery') res.recoveryLeft = user.tfaCodes.length;
  return res;
}

function tfaStatusOf_(u) {
  return { required: tfaRequired_(u), on: u.tfaOn === true, since: u.tfaOn === true ? (u.tfaAt || null) : null, recoveryLeft: u.tfaOn === true ? (Array.isArray(u.tfaCodes) ? u.tfaCodes.length : 0) : 0 };
}
function actionTwofaStatus_(req, user) { var s = tfaStatusOf_(user); s.ok = true; return s; }

// the current password is asked first, so a session left open cannot turn it on and lock its owner out
function tfaPasswordOk_(req, user) {
  if (tfaLocked_(user.id)) return 'locked';
  if (!verifyPw_(String(req.currentPassword == null ? '' : req.currentPassword).trim(), user.salt, user.pass)) { tfaFail_(user.id); return 'wrong_current_password'; }
  return '';
}
function actionTwofaSetupStart_(req, user) {
  if (user.tfaOn === true) return { ok: false, error: 'twofa_already_on' };
  var bad = tfaPasswordOk_(req, user);
  if (bad) return { ok: false, error: bad };
  var key = randomBytes_(20);
  user.tfaPending = tfaSeal_(user.id, key);
  user.tfaPendingExp = Date.now() + TFA_SETUP_MS_;
  writeRow(SHEETS.USERS, user);
  logAudit_('twofa_setup_started', user.id, null);
  var b32 = base32Encode_(key), label = String(user.email || user.name || user.code || 'user').trim();
  var uri = 'otpauth://totp/' + encodeURIComponent(TFA_ISSUER_ + ':' + label) + '?secret=' + b32 + '&issuer=' + encodeURIComponent(TFA_ISSUER_) + '&algorithm=SHA1&digits=6&period=30';
  return { ok: true, key: b32, uri: uri, account: label, issuer: TFA_ISSUER_ };
}
function actionTwofaSetupConfirm_(req, user) {
  if (user.tfaOn === true) return { ok: false, error: 'twofa_already_on' };
  if (!user.tfaPending || Number(user.tfaPendingExp || 0) < Date.now()) return { ok: false, error: 'twofa_setup_expired' };
  if (tfaLocked_(user.id)) return { ok: false, error: 'locked' };
  var key = tfaOpen_(user.id, user.tfaPending), step = tfaMatchStep_(user.id, key, tfaNorm_(req.code));
  if (step < 0) { tfaFail_(user.id); return { ok: false, error: 'twofa_invalid_code' }; }
  tfaNoteStep_(user.id, step);
  tfaClearFails_(user.id);
  var codes = tfaNewCodes_(user.id);
  user.tfaSecret = tfaSeal_(user.id, key);
  user.tfaOn = true; user.tfaAt = new Date().toISOString(); user.tfaCodes = codes.hashes;
  delete user.tfaPending; delete user.tfaPendingExp;
  bumpEpoch_(user);   // every other device signs in again, with a code; this one gets a fresh token
  writeRow(SHEETS.USERS, user);
  logAudit_('twofa_enabled', user.id, null);
  var s = tfaStatusOf_(user); s.ok = true; s.recoveryCodes = codes.shown;
  return s;
}
// turning it off or making new recovery codes: the password and a code (authenticator or recovery)
function tfaPasswordAndCode_(req, user) {
  if (user.tfaOn !== true) return 'twofa_not_on';
  var bad = tfaPasswordOk_(req, user);
  if (bad) return bad;
  var code = tfaNorm_(req.code), step = tfaMatchStep_(user.id, tfaOpen_(user.id, user.tfaSecret), code);
  if (step >= 0) { tfaNoteStep_(user.id, step); tfaClearFails_(user.id); return ''; }
  if (tfaRcIndex_(user, code) >= 0) { tfaClearFails_(user.id); return ''; }
  tfaFail_(user.id);
  return 'twofa_invalid_code';
}
function tfaClear_(u) {
  delete u.tfaOn; delete u.tfaSecret; delete u.tfaAt; delete u.tfaCodes; delete u.tfaPending; delete u.tfaPendingExp;
}
function actionTwofaDisable_(req, user) {
  if (tfaRequired_(user)) return { ok: false, error: 'twofa_required_role' };
  var bad = tfaPasswordAndCode_(req, user);
  if (bad) return { ok: false, error: bad };
  tfaClear_(user);
  writeRow(SHEETS.USERS, user);
  logAudit_('twofa_disabled', user.id, null);
  var s = tfaStatusOf_(user); s.ok = true; return s;
}
function actionTwofaNewCodes_(req, user) {
  var bad = tfaPasswordAndCode_(req, user);
  if (bad) return { ok: false, error: bad };
  var codes = tfaNewCodes_(user.id);
  user.tfaCodes = codes.hashes;
  writeRow(SHEETS.USERS, user);
  logAudit_('twofa_new_codes', user.id, null);
  var s = tfaStatusOf_(user); s.ok = true; s.recoveryCodes = codes.shown; return s;
}
// a lost phone: an admin switches it off for someone else (never for themself), and their sessions end
function actionAdminResetTwoFactor_(req, user) {
  requireAdmin_(user);
  var target = getById_(SHEETS.USERS, req.id);
  if (!target) return { ok: false, error: 'not_found' };
  if (target.id === user.id) return { ok: false, error: 'cannot_change_self' };
  if (target.role === 'admin') return { ok: false, error: 'admin_protected' };
  if (target.tfaOn !== true && !target.tfaPending) return { ok: false, error: 'twofa_not_on' };
  tfaClear_(target);
  bumpEpoch_(target);
  writeRow(SHEETS.USERS, target);
  tfaClearFails_(target.id);
  logAudit_('admin_twofa_reset', user.id, target.id);
  return { ok: true, user: publicUser_(target) };
}

// Roles that must use two-step sign-in (the owner, 2026-12-12). Kept here, not in Admin.gs, so a role
// change needs nothing else: the next request of a newly made admin or finance user is gated.
var TFA_REQUIRED_ROLES_ = ['admin', 'finance'];
var TFA_GATE_ACTIONS_ = ['whoami', 'bootstrap', 'setLanguage', 'logout', 'changePassword', 'twofaStatus', 'twofaSetupStart', 'twofaSetupConfirm'];
function tfaRequired_(u) { return !!u && TFA_REQUIRED_ROLES_.indexOf(u.role) >= 0; }
