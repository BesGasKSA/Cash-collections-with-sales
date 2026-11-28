/**
 * How much of a request is the .gs code itself? Times the heavy actions in Node, on the
 * unchanged backend (stub harness), with a synthetic company at about live volume:
 * 40 branches in 4 areas, ~10 MB of daily entries, a large audit sheet. Synthetic data
 * only (example.test). Run: node tests/supabase/bench-gs.js [entriesMB]
 *
 * It answers one question for the Supabase plan: once Apps Script's fixed overhead and the
 * Sheet reads are gone, does the JS left over fit "well under 0.5 s" and Edge Functions'
 * 2 s CPU limit?
 */
var harness = require('../stub-harness');
var TARGET_MB = Number(process.argv[2] || 10);
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e).slice(0, 300) }; } }
function must(p) { var r = call(p); if (!r || !r.ok) { console.log('FAILED', p.action, JSON.stringify(r).slice(0, 300)); process.exit(1); } return r; }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: 'User ' + id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
function tok(id) { return must({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }

var AREAS = 4, PER = 10, DAYS = 150;
['adm:admin', 'fin:finance', 'dep:deputy_operations_manager', 'col1:collector', 'col2:collector'].forEach(function (x) { var p = x.split(':'); user(p[0], p[1]); });
c.writeRow(S.PRODUCTS, { id: 'p12', name: 'Gas 12kg exchange', type: 'goods', unitPrice: 25, active: true, unitCost: 15 });
c.writeRow(S.PRODUCTS, { id: 'p48', name: 'Gas 48kg exchange', type: 'goods', unitPrice: 90, active: true, unitCost: 60 });
var stores = [];
for (var a = 0; a < AREAS; a++) {
  user('am' + a, 'cluster_manager');
  c.writeRow(S.CLUSTERS, { id: 'A' + a, name: 'Area ' + a, clusterManagerUserId: 'am' + a });
  for (var b = 0; b < PER; b++) {
    var L = 'L' + a + '_' + b;
    user('bm' + L, 'store_manager'); user('dr' + L, 'driver');
    c.writeRow(S.LOCATIONS, { id: L, name: 'Branch ' + L, city: a < 2 ? 'Riyadh' : 'Jeddah', clusterId: 'A' + a, collectorUserId: b % 2 ? 'col1' : 'col2', active: true, createdAt: '2026-01-01T00:00:00Z' });
    c.writeRow(S.STORES, { id: 'S' + L, name: 'Store ' + L, locationId: L, storeManagerUserId: 'bm' + L });
    c.writeRow(S.CARS, { id: 'C' + L, label: 'Car ' + L, locationId: L, driverUserId: 'dr' + L });
    c.writeRow(S.POS_MACHINES, { id: 'P' + L, label: 'POS ' + L, ownerType: 'car', ownerId: 'C' + L, assignedUserId: 'dr' + L });
    stores.push({ L: L, a: a });
  }
}
c.resetExecMemo_();
// a CacheService the bench can empty (cold runs)
var CACHE = {}; c.CacheService = { getScriptCache: function () { return { get: function (k) { return k in CACHE ? CACHE[k] : null; }, put: function (k, v) { CACHE[k] = String(v); }, getAll: function (ks) { var o = {}; ks.forEach(function (k) { if (k in CACHE) o[k] = CACHE[k]; }); return o; }, putAll: function (o) { for (var k in o) CACHE[k] = String(o[k]); }, remove: function (k) { delete CACHE[k]; }, removeAll: function (ks) { ks.forEach(function (k) { delete CACHE[k]; }); } }; } };

// one real day per branch through the real entry path (shape, numbers, txNo, audit rows)
var today = c.todayRiyadh_();
var tokens = {};
stores.forEach(function (s, i) {
  var t = tokens['bm' + s.L] = tok('bm' + s.L);
  must({ action: 'createDailyEntry', token: t, date: today, sourceType: 'store', sourceId: 'S' + s.L, submissionId: 'seed-' + i,
    lines: [{ productId: 'p12', qty: 40, unitPrice: 25, paymentMethod: 'cash' }, { productId: 'p48', qty: 5, unitPrice: 90, paymentMethod: 'cash' }],
    cashSales: 1450 });
});
var sheetRows = function (name) { var sh = c.SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); return sh ? sh._rows : []; };
var ent = sheetRows(S.ENTRIES);
var sample = ent.slice(1);
var avg = sample.reduce(function (n, r) { return n + r[1].length; }, 0) / Math.max(1, sample.length);
console.log('seeded', sample.length, 'real entries, avg row JSON', Math.round(avg), 'bytes');

// clone them back over DAYS days until ~TARGET_MB (open days: nothing handed over)
var want = Math.round(TARGET_MB * 1e6 / avg), made = 0, d0 = new Date(today + 'T00:00:00Z');
for (var day = 1; made < want && day <= 400; day++) {
  var date = new Date(d0.getTime() - day * 864e5).toISOString().slice(0, 10);
  for (var k = 0; k < sample.length && made < want; k++) {
    var o = JSON.parse(sample[k][1]); o.id = c.Utilities.getUuid(); o.date = date; o.submissionId = 'cl-' + day + '-' + k;
    o.txNo = 'DAY-2026-' + String(100000 + made); o.createdAt = date + 'T09:00:00.000Z';
    ent.push([o.id, JSON.stringify(o), o.createdAt]); made++;
  }
}
// a big audit sheet, as live
var aud = sheetRows(S.AUDIT);
for (var i = 0; i < 40000; i++) aud.push(['au' + i, JSON.stringify({ action: 'create_entry', userId: 'bmL0_0', detail: 'x' + i, at: '2026-10-01T00:00:00Z' }), '2026-10-01T00:00:00Z']);
c.bumpVersion_(S.ENTRIES); c.bumpVersion_(S.AUDIT);
var mb = ent.reduce(function (n, r) { return n + r[1].length; }, 0) / 1e6;
console.log('daily_entries rows', ent.length - 1, 'size', mb.toFixed(1), 'MB; audit rows', aud.length - 1);

var admT = tok('adm'), amT = tok('am0'), bmT = tokens['bmL0_0'];
var yday = c.yesterdayRiyadh_();
var cases = [
  ['bootstrap (admin)', { action: 'bootstrap', token: admT }],
  ['listMeta (area mgr)', { action: 'listMeta', token: amT }],
  ['myPendingActions (admin)', { action: 'myPendingActions', token: admT }],
  ['getDashboardAll (admin, yesterday)', { action: 'getDashboardAll', token: admT, dateFrom: yday, dateTo: yday }],
  ['getDashboardAll (admin, 30 days)', { action: 'getDashboardAll', token: admT, dateFrom: new Date(d0 - 30 * 864e5).toISOString().slice(0, 10), dateTo: today }],
  ['listEntries (admin)', { action: 'listEntries', token: admT }],
  ['listEntries (branch mgr)', { action: 'listEntries', token: bmT }],
  ['listHandoffs (admin)', { action: 'listHandoffs', token: admT }],
  ['getInventoryLive (admin)', { action: 'getInventoryLive', token: admT }],
  ['getSalesReport (admin, 30 d)', { action: 'getSalesReport', token: admT, dateFrom: new Date(d0 - 30 * 864e5).toISOString().slice(0, 10), dateTo: today }],
  ['getProfitReport (admin, month)', { action: 'getProfitReport', token: admT, dateFrom: new Date(d0 - 30 * 864e5).toISOString().slice(0, 10), dateTo: today }],
  ['missingEntryBranches (admin)', { action: 'missingEntryBranches', token: admT }]
];
function cpuMs(f) { if (global.gc) global.gc(); var h0 = process.memoryUsage().heapUsed, u = process.cpuUsage(), t = process.hrtime.bigint(); var r = f(); var w = Number(process.hrtime.bigint() - t) / 1e6, cu = process.cpuUsage(u); return { r: r, wall: w, cpu: (cu.user + cu.system) / 1000, heap: (process.memoryUsage().heapUsed - h0) / 1e6 }; }
function row(label, m, extra) { console.log((label + '                                        ').slice(0, 40), ('     ' + Math.round(m.wall)).slice(-6) + ' ms wall', ('     ' + Math.round(m.cpu)).slice(-6) + ' ms cpu', (m.r && m.r.ok === false ? ' FAIL ' + m.r.error : ''), extra || ''); }

console.log('\n-- cold: nothing cached (every sheet parsed from its rows, no answer cache) --');
cases.forEach(function (cs) {
  CACHE = {};
  c.resetExecMemo_();
  var m = cpuMs(function () { return call(JSON.parse(JSON.stringify(cs[1]))); });
  row(cs[0], m, (m.r && m.r.entries ? m.r.entries.length + ' entries, ' : '') + 'resp ' + (JSON.stringify(m.r).length / 1e3).toFixed(0) + ' kB');
});
console.log('\n-- warm: second call, sheet text and answers cached (what a warm server instance would hold) --');
cases.forEach(function (cs) {
  call(JSON.parse(JSON.stringify(cs[1])));
  var m = cpuMs(function () { return call(JSON.parse(JSON.stringify(cs[1]))); });
  row(cs[0], m);
});
console.log('\n-- a write: one new day for a branch (then its readers are cold again) --');
var w = cpuMs(function () { return call({ action: 'createDailyEntry', token: tokens['bmL1_1'], date: yday, sourceType: 'car', sourceId: 'CL1_1', submissionId: 'bench-w1',
  lines: [{ productId: 'p12', qty: 10, unitPrice: 25, paymentMethod: 'cash' }], cashSales: 250 }); });
row('createDailyEntry (car)', w);
console.log('\npeak RSS', (process.memoryUsage().rss / 1e6).toFixed(0), 'MB');
