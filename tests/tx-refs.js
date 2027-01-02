/**
 * Every transaction has a reference number (2027-01-02). Run: node tests/tx-refs.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label, got) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label + (got === undefined ? '' : ' -> ' + JSON.stringify(got).slice(0, 400))); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), T = c.todayRiyadh_(), Y = T.slice(0, 4);
function call(p) { c.resetExecMemo_(); try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
var U = function (n) { return '00000000-0000-4000-8000-' + ('000000000000' + n).slice(-12); };
[[1, 'adm', 'admin'], [2, 'am', 'cluster_manager'], [3, 'bm', 'store_manager'], [4, 'd1', 'driver'], [5, 'd2', 'driver'], [6, 'bm2', 'store_manager'], [7, 'col', 'collector']].forEach(function (x) { c.writeRow(S.USERS, { id: U(x[0]), name: x[1], email: x[1] + '@example.test', role: x[2], active: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt), phone: '0500000000' }); });
c.writeRow(S.CLUSTERS, { id: U(10), name: 'K', clusterManagerUserId: U(2) });
[[11, 3, 4], [12, 6, 5]].forEach(function (x, i) { c.writeRow(S.LOCATIONS, { id: U(x[0]), name: 'B' + i, city: 'City', clusterId: U(10), collectorUserId: U(7), active: true }); c.writeRow(S.STORES, { id: U(x[0] + 10), name: 'S' + i, locationId: U(x[0]), storeManagerUserId: U(x[1]), active: true }); });
c.writeRow(S.CARS, { id: U(31), code: 'CR-9001', label: 'car', locationId: U(11), driverUserId: U(4), active: true }); c.writeRow(S.CARS, { id: U(32), code: 'CR-9002', label: 'car2', locationId: U(12), driverUserId: U(5), active: true });
// saved before these types had numbers
c.writeRow(S.PURCHASE_DAYS, { id: U(41), locationId: U(11), date: Y + '-01-02', status: 'none', at: Y + '-01-02T10:00:00Z' });
c.writeRow(S.PURCHASE_DAYS, { id: U(42), locationId: U(11), date: Y + '-01-01', status: 'none', at: Y + '-01-01T10:00:00Z' });
c.setScriptProp_(c.TX_FLAG_, 'x');
var login = call({ action: 'login', email: 'adm@example.test', password: 'Bootstrap#1' }), a = login.token;
check(!!a, 'admin signs in', login);
c.resetExecMemo_(); c.runOneTimeMigrations_(); c.resetExecMemo_();
check(c.getById_(S.PURCHASE_DAYS, U(42)).txNo === 'PUD-' + Y + '-000001' && c.getById_(S.PURCHASE_DAYS, U(41)).txNo === 'PUD-' + Y + '-000002', 'older rows are numbered once, oldest first', c.readSheet(S.PURCHASE_DAYS));
c.runOneTimeMigrations_(); c.resetExecMemo_();
check(c.getById_(S.PURCHASE_DAYS, U(41)).txNo === 'PUD-' + Y + '-000002', 'a second run changes nothing');
var nr = c.writeRow(S.PURCHASE_DAYS, { locationId: U(12), date: T, status: 'none', at: new Date().toISOString() });
check(nr.txNo === 'PUD-' + Y + '-000003', 'a new one takes the next number', nr);
c.resetExecMemo_(); nr.reason = 'x'; var same = c.writeRow(S.PURCHASE_DAYS, nr); check(same.txNo === 'PUD-' + Y + '-000003', 'an edit keeps its number');
// each type that moves money or stock
Object.keys(c.TX_PREFIX_).forEach(function (n) { c.resetExecMemo_(); var r = c.writeRow(n, { date: T, createdAt: new Date().toISOString() }); check(new RegExp('^' + c.TX_PREFIX_[n] + '-' + Y + '-\\d{6}$').test(r.txNo || ''), n + ' gets a number', r.txNo); });
['car_to_location', 'location_to_cluster', 'cluster_to_collector', 'collector_to_collector', 'deposit'].forEach(function (k) { c.resetExecMemo_(); var r = c.writeRow(S.HANDOFFS, { kind: k, amount: 1, status: 'voided', createdAt: new Date().toISOString() }); check(/^[A-Z]{3}-\d{4}-\d{6}$/.test(r.txNo || ''), k + ' gets a number', r.txNo); });
// a transfer
var q = { action: 'transfer', token: a, kind: 'car', id: U(31), from: T, locationId: U(12), driverUserId: U(4) };
var used = c.scriptProps_()['TXSEQ_TRF_' + Y], p = call(Object.assign({}, q, { dryRun: true }));
check(p.ok && !p.blocks.length, 'the preview is clear', p); c.resetExecMemo_();
check(c.scriptProps_()['TXSEQ_TRF_' + Y] === used, 'a preview uses no number');
var s = call(Object.assign({}, q, { stamp: p.stamp, clientRef: 'transfer-ref-1', reason: 'needed there' }));
check(s.ok && new RegExp('^TRF-' + Y + '-\\d{6}$').test(s.ref), 'the transfer answers with its number', s);
c.resetExecMemo_(); var car = c.getById_(S.CARS, U(31)); check(car.trail[car.trail.length - 1].ref === s.ref, 'the car keeps it', car.trail);
var tr = call({ action: 'traceNumber', token: a, no: s.ref }); check(tr.ok && tr.live.length === 1 && tr.live[0].code === 'CR-9001' && tr.issued === true, 'the number finds the car', tr);
// the log speaks in numbers
c.logAudit_('test_day', U(1), U(41) + ' note'); var au = call({ action: 'listAudit', token: a, refs: true, limit: 50 });
check(au.ok && au.refs[U(41)] === 'PUD-' + Y + '-000002', 'the log knows what an id stands for', au.refs);
var f = call({ action: 'listAudit', token: a, text: 'PUD-' + Y + '-000002' }); check(f.ok && f.audit.length === 1 && f.audit[0].action === 'test_day', 'a number finds its own log rows', f);
check(call({ action: 'listAudit', token: a, text: s.ref }).audit.some(function (x) { return /^transfer_/.test(x.action); }), 'and the transfer\'s');
var un = call({ action: 'undoTransfer', token: a, tid: s.tid, reason: 'wrong car' }); check(un.ok, 'undo works', un);
check(call({ action: 'listAudit', token: a, text: s.ref }).audit.some(function (x) { return x.action === 'transfer_undo'; }), 'the undo names the same number');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
