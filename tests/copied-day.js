/**
 * A day copied onto another date (2026-12-27, the owner: DAY-2026-002897 and DAY-2026-002919 were one day).
 * Run: node tests/copied-day.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function u(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
u('adm', 'admin'); u('bm', 'store_manager'); u('am', 'cluster_manager'); u('col', 'collector'); u('bm2', 'store_manager');
c.writeRow(S.CONFIG, { id: 'config', areaManagerBulkUploadEnabled: true });
c.writeRow(S.CLUSTERS, { id: 'A', name: 'A', clusterManagerUserId: 'am' });
c.writeRow(S.LOCATIONS, { id: 'L', name: 'L', city: 'R', clusterId: 'A', collectorUserId: 'col' });
c.writeRow(S.LOCATIONS, { id: 'L2', name: 'L2', city: 'R', clusterId: 'A', collectorUserId: 'col' });
c.writeRow(S.STORES, { id: 'S', name: 'S', locationId: 'L', storeManagerUserId: 'bm' });
c.writeRow(S.STORES, { id: 'S2', name: 'S2', locationId: 'L2', storeManagerUserId: 'bm2' });
['p1', 'p2', 'p3', 'p4'].forEach(function (p) { c.writeRow(S.PRODUCTS, { id: p, name: p, type: 'services', active: true }); });
c.resetExecMemo_();
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
c.setScriptProp_(c.TX_FLAG_, '1'); c.resetExecMemo_();
var tb = tok('bm'), ta = tok('am'), tAdm = tok('adm'), hour = 12;
c.riyadhHour_ = function () { return hour; };
var today = c.todayRiyadh_();
function day(n) { return new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
function lines(d, sid, list, src) { return list.map(function (x) { return { date: d, sourceType: 'store', sourceId: src || 'S', submissionId: sid, productId: x[0], qty: x[1], unitPrice: x[2], cashSales: x[1] * x[2] }; }); }
function save(rows, o) { c.resetExecMemo_(); return call(Object.assign({ action: 'importDailyEntries', token: tb, rows: rows }, o || {})); }
function err(r) { return r.error || ((r.results || []).filter(function (x) { return !x.ok; })[0] || {}).error || ''; }
function bad(r) { return (r.results || []).filter(function (x) { return !x.ok; })[0] || {}; }
var full = [['p1', 1750, 37], ['p2', 35, 37], ['p3', 2, 186]];

// the reported case: saved under today, handed over, then typed again under yesterday
var r = save(lines(today, 'a', full));
check(r.ok && r.created === 3, 'the first day goes in (' + err(r) + ')');
call({ action: 'createHandoff', token: tb, kind: 'location_to_cluster', locationId: 'L' });
r = save(lines(day(-1), 'b', full), { dryRun: true });
check(err(r) === 'day_copied', 'the preview refuses the copy (' + err(r) + ')');
check(bad(r).existingDate === today && !!bad(r).existingTxNo, 'it names the other day and its number');
r = save(lines(day(-1), 'b', full), { sameDayOk: true, nightOk: true });
check(err(r) === 'day_copied' && !r.created, 'no answer from the screen lets a copy through');
r = save(lines(day(-1), 'b', full.slice().reverse()));
check(err(r) === 'day_copied', 'the same lines in another order are the same day');
r = save(lines(today, 'a', full));
check(r.ok && r.already, 'the first form sent again is still "already saved" (' + err(r) + ')');
r = save(lines(day(-4), 'far', full));
check(r.ok && r.created === 3, 'four days apart is not held against it (' + err(r) + ')');

// the same total another way: asked once
var alt = [['p1', 1750, 37], ['p2', 45, 37], ['p3', 2, 1]];
r = save(lines(day(-1), 'c', alt));
check(err(r) === 'day_same_total', 'an equal total is asked about (' + err(r) + ')');
r = save(lines(day(-1), 'c', alt), { sameDayOk: true });
check(r.ok && r.created === 3, 'and goes in once answered (' + err(r) + ')');

// another branch may sell the same
var tb2 = tok('bm2');
r = save(lines(day(-1), 'd', full, 'S2'), { token: tb2 });
check(r.ok && r.created === 3, 'another branch is another day (' + err(r) + ')');

// a cancelled day holds nothing back: the way out of the mistake
var e2 = c.readSheet(S.ENTRIES).filter(function (e) { return e.submissionId === 'd'; });
call({ action: 'voidEntries', token: tb2, ids: e2.map(function (e) { return e.id; }), reason: 'wrong date' });
r = save(lines(day(-2), 'd2', full, 'S2'), { token: tb2 });
check(r.ok && r.created === 3, 'after the wrong day is cancelled the right one goes in (' + err(r) + ')');

// one amount, no products (createDailyEntry)
function one(d, sid, o) { c.resetExecMemo_(); return call(Object.assign({ action: 'createDailyEntry', token: tb2, date: d, sourceType: 'store', sourceId: 'S2', cashSales: 1406, submissionId: sid }, o || {})); }
check(one(today, 'o1').ok, 'a one-amount day goes in');
check(one(day(-1), 'o2').error === 'day_same_total', 'the same amount the day before is asked about');
check(one(day(-1), 'o2', { sameDayOk: true }).ok, 'and accepted when it is another day');

// after midnight
hour = 1;
r = one(today, 'n0', { sourceId: 'S', token: tb, cashSales: 77 });
check(r.error === 'night_date_confirm', 'after midnight, sales dated today are asked about (' + r.error + ')');
check(one(today, 'n1', { sourceId: 'S', token: tb, cashSales: 77, nightOk: true }).ok, 'and accepted when they are today\'s');
r = save(lines(day(-3), 'n2', [['p1', 3, 10]]));
check(r.ok && r.created === 1, 'the day that ended is not asked about (' + err(r) + ')');
hour = 6;
check(c.dayGuard_({}, [{ date: today, sourceType: 'store', sourceId: 'S', cashSales: 5, submissionId: 'z' }], { date: today, sourceType: 'store', sourceId: 'S', submissionId: 'z' }) === null, 'from six in the morning nothing is asked');
hour = 12;

// the area upload: a copy is refused, both in the preview and the save
function area(rows, dry) { c.resetExecMemo_(); return call({ action: 'bulkSubmitAreaBatch', token: ta, clusterId: 'A', dryRun: dry, rows: rows }); }
var up = lines(day(-3), undefined, full, 'S2');
check(err(area(up, true)) === 'invalid_rows' && bad(area(up, true)).error === 'day_copied', 'the area preview refuses the copy (' + bad(area(up, true)).error + ')');
check(!area(up, false).ok, 'and so does the save');
var ok2 = area(lines(day(-3), undefined, [['p1', 9, 37], ['p2', 8, 37], ['p3', 7, 37]], 'S2'), true);
check(ok2.ok, 'another day of sales uploads (' + (ok2.error || '') + ' ' + (bad(ok2).error || '') + ')');
var two = lines(day(-20), undefined, full, 'S2').concat(lines(day(-19), undefined, full, 'S2'));
check(bad(area(two, true)).error === 'day_copied', 'one file cannot carry the day twice either');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
