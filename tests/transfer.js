/**
 * Transfers (2027-01-02): a car, its driver and its machines move from a date; every earlier day stays where it was.
 * Run: node tests/transfer.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label, got) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label + (got === undefined ? '' : ' -> ' + JSON.stringify(got).slice(0, 400))); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), T = c.todayRiyadh_(), D = function (n) { return c.costDateAdd_(T, n); };
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function w(s, o) { c.writeRow(S[s], o); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
function get(s, id) { c.resetExecMemo_(); return c.getById_(S[s], id); }
['adm:admin', 'fin:finance', 'am1:cluster_manager', 'am2:cluster_manager', 'bmA:store_manager', 'bmB:store_manager', 'col:collector', 'd1:driver', 'd2:driver', 'd3:driver', 'd4:driver'].forEach(function (x) { var p = x.split(':'); w('USERS', { id: p[0], name: p[0], email: p[0] + '@example.test', role: p[1], active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt), mustChangePw: false, locationId: p[0] === 'd1' ? 'A' : undefined }); });
w('CLUSTERS', { id: 'K1', name: 'Area 1', clusterManagerUserId: 'am1' }); w('CLUSTERS', { id: 'K2', name: 'Area 2', clusterManagerUserId: 'am2' });
[['A', 'K1'], ['B', 'K2'], ['Z', 'K2']].forEach(function (x) { w('LOCATIONS', { id: x[0], name: 'Branch ' + x[0], city: 'City', clusterId: x[1], collectorUserId: 'col', active: x[0] !== 'Z', createdAt: '2026-01-01T00:00:00Z' }); });
w('STORES', { id: 'sA', name: 'SA', locationId: 'A', storeManagerUserId: 'bmA', active: true }); w('STORES', { id: 'sB', name: 'SB', locationId: 'B', storeManagerUserId: 'bmB', active: true });
function car(id, l, d, code) { w('CARS', { id: id, code: code, label: id, locationId: l, driverUserId: d, active: true, createdAt: '2026-01-01T00:00:00Z' }); }
car('c1', 'A', 'd1', 'CR-1'); car('c2', 'A', 'd2', 'CR-2'); car('c3', 'B', 'd3', 'CR-3');
[['p1', 'c1', 'd1'], ['p1b', 'c1', 'd4'], ['p3', 'c3', 'd3']].forEach(function (x) { w('POS', { id: x[0], code: x[0], label: x[0], posId: x[0], ownerType: 'car', ownerId: x[1], assignedUserId: x[2], active: true }); });
w('PRODUCTS', { id: 'pr', name: 'Gas', type: 'goods', unitPrice: 20, active: true });
call({ action: 'adminSetConfig', token: tok('adm'), key: 'branchDayFrom', value: D(-20) }); var cfg = c.config_(); if (!c.branchDayFrom_()) { c.setConfig_ ? c.setConfig_('branchDayFrom', D(-20)) : null; }
c.resetExecMemo_(); if (!c.branchDayFrom_()) { c.branchDayFrom_ = function () { return D(-20); }; }
var n = 0;
function entry(date, type, id, loc, o) { n++; var e = { id: 'e' + n, date: date, sourceType: type, sourceId: id, locationId: loc, cashSales: 100, productId: 'pr', qty: 5, unitPrice: 20, branchDay: true, enteredBy: loc === 'A' ? 'am1' : 'am2', consumedBy: 'h', creditFeeRule: 2, vatRate: 0.15, submissionId: 's' + date + loc, createdAt: date + 'T20:00:00Z' }; Object.keys(o || {}).forEach(function (k) { e[k] = o[k]; }); w('ENTRIES', e); return c.getById_(S.ENTRIES, e.id); }
entry(D(-5), 'car', 'c1', 'A'); entry(D(-5), 'store', 'sA', 'A'); entry(D(-5), 'car', 'c2', 'A');
entry(D(-1), 'store', 'sA', 'A'); entry(D(-1), 'car', 'c2', 'A'); entry(D(-1), 'store', 'sB', 'B'); entry(D(-1), 'car', 'c3', 'B');
var a = tok('adm');
function tr(o) { o.action = 'transfer'; o.token = o.token || a; c.resetExecMemo_(); return call(o); }
function go(o) { var p = tr(Object.assign({}, o, { dryRun: true })); if (!p.ok) return p; if (p.blocks.length) return { ok: false, blocks: p.blocks, error: p.blocks[0].error }; return tr(Object.assign({ stamp: p.stamp, clientRef: 'ref-' + (++n) + '-xxxx', reason: 'test' }, o)); }
function part(d) { c.resetExecMemo_(); return c.branchDayPartial_(d).map(function (x) { return x.locationId; }); }
function units(d, l) { c.resetExecMemo_(); var r = c.actionBranchDayStatus_({ date: d }, { id: 'adm', role: 'admin' }); return r.branches.filter(function (b) { return b.locationId === l; })[0].units.map(function (u) { return u.id + ':' + u.status; }).sort(); }
var size = function () { return ['CARS', 'POS', 'USERS', 'ENTRIES'].map(function (s) { return JSON.stringify(c.readSheet(S[s])); }).join(''); };

console.log('--- who a past day waits for ---');
(function () {
  var d = D(-4); function b(l) { c.resetExecMemo_(); return c.actionBranchDayStatus_({ date: d }, { id: 'adm', role: 'admin' }).branches.filter(function (x) { return x.locationId === l; })[0]; }
  w('CARS', { id: 'nw', code: 'CR-9', label: 'nw', locationId: 'A', driverUserId: 'd4', active: true, createdAt: T + 'T08:00:00Z' });
  check(b('A').units.filter(function (z) { return z.later; }).map(function (z) { return z.id; }).join() === 'nw', 'a day not entered yet does not wait for it either');
  entry(d, 'store', 'sA', 'A'); entry(d, 'car', 'c1', 'A'); entry(d, 'store', 'sB', 'B'); entry(d, 'car', 'c3', 'B');
  var x = b('A'), u = x.units.filter(function (z) { return z.id === 'nw'; })[0];
  check(u && u.later === true && u.status === 'missing' && x.done === x.units.length - 1, 'a car added later is open but not waited for; c2 still is', x);
  entry(d, 'car', 'c2', 'B'); x = b('A'); check(!x.units.some(function (z) { return z.id === 'c2'; }) && x.done === x.units.length, 'a car entered at another branch that day is not missing here', x);
  check(b('B').units.some(function (z) { return z.id === 'c2' && z.status === 'entered'; }), 'and shows where it was entered');
  entry(d, 'car', 'nw', 'A'); u = b('A').units.filter(function (z) { return z.id === 'nw'; })[0]; check(u.status === 'entered' && !u.later, 'its late sales count like any other', u);
  check(c.branchDayPartial_(d).length === 0, 'the morning list agrees');
  c.readSheet(S.ENTRIES).filter(function (e) { return e.date === d; }).forEach(function (e) { w('ENTRIES', Object.assign({}, e, { voided: true })); }); w('CARS', { id: 'nw', code: 'CR-9', label: 'nw', locationId: 'Z', driverUserId: '', active: false });
})();

console.log('--- the preview writes nothing ---');
check(part(D(-1)).join() === 'A', 'yesterday: branch A still waits for c1', part(D(-1)));
var before = size(), pv = tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', dryRun: true }); c.resetExecMemo_();
check(pv.ok && pv.dryRun && size() === before, 'a preview writes nothing', pv);
check(pv.changes.length === 2 && pv.changes[0].after.locationId === 'B' && pv.changes[1].id === 'p1b' && pv.changes[1].after.assignedUserId === 'd1', 'the preview names the car and the machine carried by someone else', pv.changes);
check(pv.notes.some(function (x) { return x.k === 'not_entered' && x.date === D(-1) && x.locationId === 'A'; }), 'it says which day is not entered and whose it stays', pv.notes);
check(tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', clientRef: 'abcdefgh' }).error === 'reason_required', 'a reason is needed');
check(tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', clientRef: 'abcdefgh', reason: 'x' }).error === 'changed_since', 'nothing is written without the preview it confirms');
check(tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', dryRun: true, token: tok('am2') }).error === 'forbidden', 'an area manager cannot ask for a car of another area');
check(tr({ kind: 'car', id: 'c1', from: D(2), locationId: 'B', dryRun: true }).error === 'transfer_future', 'not further than tomorrow');
check(tr({ kind: 'car', id: 'c1', from: T, locationId: 'Z', dryRun: true }).error === 'branch_inactive', 'not to an inactive branch');
check(tr({ kind: 'car', id: 'c1', from: T, dryRun: true }).changes.length === 1, 'the same branch and driver: only the machine in the wrong name');
check(tr({ kind: 'car', id: 'c2', from: T, dryRun: true }).error === 'nothing_changed', 'nothing to change is said');
check(tr({ kind: 'car', id: 'c1', from: D(-6), locationId: 'B', dryRun: true }).blocks.some(function (b) { return b.error === 'transfer_day_entered' && b.days[0].date === D(-5); }), 'a date before an entered day is refused, with the day');

console.log('--- the car moves, its past stays ---');
var m = tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', stamp: pv.stamp, clientRef: 'move-one-1', reason: 'needed there' });
check(m.ok && get('CARS', 'c1').locationId === 'B' && get('USERS', 'd1').locationId === 'B' && get('POS', 'p1b').assignedUserId === 'd1', 'the car, its driver and its machine moved', m);
check(tr({ kind: 'car', id: 'c1', from: T, locationId: 'B', stamp: pv.stamp, clientRef: 'move-one-1', reason: 'needed there' }).already === true && get('CARS', 'c1').trail.length === 2, 'sent twice, saved once');
check(part(D(-1)).join() === 'A', 'yesterday still waits at branch A, not at B', part(D(-1)));
check(units(D(-1), 'A').indexOf('c1:missing') >= 0 && units(D(-1), 'B').join() === 'c3:entered,sB:entered', 'the day page shows it at A for yesterday', units(D(-1), 'B'));
check(units(T, 'B').indexOf('c1:missing') >= 0 && units(T, 'A').join() === 'c2:missing,sA:missing', 'and at B from today', units(T, 'A'));
check(c.resolveSourceLocation_('car', 'c1', D(-1)) === 'A' && c.resolveSourceLocation_('car', 'c1', T) === 'B' && c.resolveSourceLocation_('car', 'c1') === 'B' && c.resolveSourceLocation_('pos', 'p1', D(-1)) === 'A', 'a day finds its own branch');
var am1 = get('USERS', 'am1'), am2 = get('USERS', 'am2');
check(c.checkEntryScope_(am1, 'car', 'c1', D(-1)).ok && !c.checkEntryScope_(am1, 'car', 'c1', T).ok && !c.checkEntryScope_(am2, 'car', 'c1', D(-1)).ok && c.checkEntryScope_(am2, 'car', 'c1', T).ok, 'each area manager enters only his own days');
function day(token, loc, date, rows, extra) { var sid = 'bd' + (++n); return call(Object.assign({ action: 'importDailyEntries', token: token, branchDay: true, locationId: loc, dryRun: true, rows: rows.map(function (r) { return Object.assign({ date: date, submissionId: sid }, r); }) }, extra || {})); }
var ln = { sourceType: 'car', sourceId: 'c1', productId: 'pr', qty: 2, unitPrice: 20, cashSales: 40 }, r1 = day(tok('am1'), 'A', D(-1), [ln]), r2 = day(tok('am2'), 'B', D(-1), [ln]);
check(r1.ok && (r1.results || []).every(function (x) { return x.ok; }), 'area manager 1 can still enter yesterday for the car at A', r1);
check(!r2.ok || (r2.results || []).some(function (x) { return !x.ok; }), 'area manager 2 cannot book yesterday to B', r2);

console.log('--- reports ---');
function sales(d) { c.resetExecMemo_(); return c.actionSalesReport_({ dateFrom: D(-10), dateTo: T, driverUserId: d }, get('USERS', 'adm')).entries.map(function (e) { return e.id; }); }
var g = go({ kind: 'car', id: 'c1', from: T, driverUserId: 'd4' });
check(g.ok && get('POS', 'p1').assignedUserId === 'd4' && get('POS', 'p1b').assignedUserId === 'd4', 'a new driver takes both machines', g);
check(sales('d1').join() === 'e1' && sales('d4').length === 0, 'the old sale stays with the driver who made it', [sales('d1'), sales('d4')]);
w('COST_TYPES', { id: 'ty', name: 'Fuel', group: 'vehicle', nature: 'fixed', active: true });
var mon = D(-40).slice(0, 7), dim = c.costDaysIn_(mon); w('COST_LINES', { id: 'cl', centreType: 'car', centreId: 'c1', typeId: 'ty', amount: 310, fromMonth: mon, toMonth: mon, oneOff: true });
c.resetExecMemo_(); var place = function (cars, from) { var x = get('CARS', 'c1'), keep = x.trail; var cr = JSON.parse(JSON.stringify(x)); cr.trail = from; c.writeRow(S.CARS, cr); c.resetExecMemo_(); var sh = c.carShares_(c.getById_(S.CARS, 'c1'), mon + '-01', dim); cr.trail = keep; c.writeRow(S.CARS, cr); return sh; };
var sh = c.carShares_(get('CARS', 'c1'), mon + '-01', dim); check(sh && Math.abs(sh.A - 1) < 1e-9 && !sh.B, 'the cost of a month before the move belongs to A', sh);
var sh2 = place(null, [{ from: '', locationId: 'A' }, { from: mon + '-11', locationId: 'B' }]); check(Math.abs(sh2.A - 10 / dim) < 1e-9 && Math.abs(sh2.A + sh2.B - 1) < 1e-9, 'a move inside a month shares it by days', sh2);
// the same month with a move on its 11th: the car's cost splits 10 days to A and the rest to B, by day and by month
(function () {
  var x = JSON.parse(JSON.stringify(get('CARS', 'c1'))), keep = x.trail, now = x.locationId; x.trail = [{ from: '', locationId: 'A', driverUserId: 'd1' }, { from: mon + '-11', locationId: 'B', driverUserId: 'd1' }]; x.locationId = 'B'; c.writeRow(S.CARS, x);
  ['day', 'month'].forEach(function (bk) {
    c.resetExecMemo_(); var r = c.profitCompute_(mon + '-01', mon + '-' + dim, 'sales', true, bk, {}), by = {}, tot = 0;
    r.nodes.filter(function (u) { return /^car:/.test(u.key) && u.T.fixed; }).forEach(function (u) { by[u.key] = u.T.fixed; tot += u.T.fixed; });
    check(Math.abs(tot - 310) < 0.02 && Object.keys(by).length === 2 && Math.abs(by['car:c1@A'] - 3100 / dim) < 0.02, 'profit by ' + bk + ': ten days of the cost stay with A, nothing lost', by);
    var la = r.nodes.filter(function (u) { return u.key === 'location:A'; })[0]; check(la && Math.abs(la.T.fixed - 3100 / dim) < 0.02, 'branch A carries its ten days', la && la.T.fixed);
  });
  c.resetExecMemo_(); var q = call({ action: 'getCostReport', token: a, monthFrom: mon, monthTo: mon }); if (q.ok) { var qs = q.rows.filter(function (z) { return z.lineId === 'cl'; }); check(qs.length === 2 && Math.abs(qs[0].total + qs[1].total - 310) < 0.011, 'the expenses report splits it the same way', qs); }
  x.trail = keep; x.locationId = now; c.writeRow(S.CARS, x);
})();
c.resetExecMemo_(); var cr = call({ action: 'getCostReport', token: a, monthFrom: mon, monthTo: mon }); if (cr.ok) { var rows = cr.rows.filter(function (x) { return x.lineId === 'cl'; }); check(rows.length === 1 && rows[0].locationId === 'A' && rows[0].total === 310 && !('at' in rows[0]), 'the expenses report keeps it at A', rows); } else check(cr.error === 'before_books', 'cost report', cr);

console.log('--- swap, machines, open cash ---');
var s0 = tr({ kind: 'car', id: 'c2', from: T, driverUserId: 'd3', dryRun: true });
check(s0.error === 'driver_on_other_car' && s0.cars[0].id === 'c3' && s0.canSwap, 'a driver on another car is asked about', s0);
var s1 = go({ kind: 'car', id: 'c2', from: T, driverUserId: 'd3', other: 'swap' });
check(s1.ok && get('CARS', 'c2').driverUserId === 'd3' && get('CARS', 'c3').driverUserId === 'd2' && get('POS', 'p3').assignedUserId === 'd2', 'two drivers change cars in one step', s1);
check(sales('d3').join() === 'e7' && sales('d2').length === 2, 'each keeps his own past sales', [sales('d3'), sales('d2')]);
var k = go({ kind: 'car', id: 'c2', from: T, driverUserId: 'd4', other: 'keep' }); check(k.ok && get('CARS', 'c1').driverUserId === 'd4', 'or a driver may stay on both cars', k);
var q = go({ kind: 'pos', id: 'p3', from: T, ownerType: 'store', ownerId: 'sA' });
check(q.ok && get('POS', 'p3').ownerId === 'sA' && get('POS', 'p3').assignedUserId === 'bmA' && c.resolveSourceLocation_('pos', 'p3', D(-1)) === 'B' && c.resolveSourceLocation_('pos', 'p3', T) === 'A', 'a machine moves alone and its past days stay', q);
var used = entry(T, 'car', 'c1', 'B', { directDepositAmount: 50, directDepositPosId: 'p1' });
check(tr({ kind: 'pos', id: 'p1', from: T, ownerType: 'store', ownerId: 'sB', dryRun: true }).blocks.some(function (b) { return b.error === 'transfer_day_entered'; }), 'a machine used for a deposit that day cannot leave before the next');
check(!tr({ kind: 'pos', id: 'p1', from: D(1), ownerType: 'store', ownerId: 'sB', dryRun: true }).blocks.length, 'it can from tomorrow');
var tm = go({ kind: 'car', id: 'c1', from: D(1), locationId: 'A' });
check(tm.ok && units(T, 'B').indexOf('c1:entered') >= 0 && units(T, 'A').indexOf('c1:missing') < 0 && units(T, 'A').indexOf('c1:entered') < 0, 'a transfer from tomorrow leaves today where it is', [tm, units(T, 'A')]);
var op = entry(T, 'car', 'c3', 'B', { consumedBy: null }), ob = tr({ kind: 'car', id: 'c3', from: D(1), locationId: 'A', dryRun: true }).blocks;
check(ob.some(function (b) { return b.error === 'cash_in_flight' && b.open[0].date === T && b.open[0].txNo === (op.txNo || ''); }), 'open cash is refused, naming the day and its number', ob);

console.log('--- undo ---');
var last = get('CARS', 'c1').trail.slice(-1)[0].tid, u0 = call({ action: 'undoTransfer', token: a, tid: last }); check(u0.error === 'reason_required', 'undo needs a reason');
check(call({ action: 'undoTransfer', token: a, tid: 'move-one-1', reason: 'x' }).error === 'transfer_later', 'an older transfer is not undone over a later one');
var u1 = call({ action: 'undoTransfer', token: a, tid: last, reason: 'mistake' }); check(u1.ok && get('CARS', 'c1').locationId === 'B' && units(T, 'B').indexOf('c1:entered') >= 0, 'the last one is', u1);
var sw = get('POS', 'p3').trail.slice(-1)[0].tid; check(call({ action: 'undoTransfer', token: a, tid: sw, reason: 'mistake' }).ok && get('POS', 'p3').ownerId === 'c3', 'a machine goes back');

console.log('--- the date of a move corrected; the form keeps history ---');
car('c9', 'A', 'd1', 'CR-9'); call({ action: 'adminSaveEntity', token: a, kind: 'car', id: 'c9', data: { locationId: 'B' } });
check(get('CARS', 'c9').trail.slice(-1)[0].from === T, 'a change on the form is dated today');
entry(D(-2), 'car', 'c9', 'B'); var fx = go({ kind: 'car', id: 'c9', from: D(-2), locationId: 'B' });
check(fx.ok && get('CARS', 'c9').trail.slice(-1)[0].from === D(-2) && c.resolveSourceLocation_('car', 'c9', D(-2)) === 'B' && c.resolveSourceLocation_('car', 'c9', D(-3)) === 'A', 'its date can be put right', fx);
call({ action: 'adminSaveEntity', token: a, kind: 'pos', id: 'p3', data: { ownerType: 'store', ownerId: 'sB', trail: [] } }); check(get('POS', 'p3').trail.length >= 2 && c.trailAt_(get('POS', 'p3'), D(-3)).ownerId === 'c3', 'a machine changed on its form keeps its history too', get('POS', 'p3').trail);
check(c.resolveSourceLocation_('store', 'sA', D(-3)) === 'A', 'a store is where it is');
// a day already on file at the new branch before the move was dated (the live case): it is corrected where it is
w('CARS', { id: 'cx', code: 'CR-X', label: 'cx', locationId: 'B', driverUserId: 'd1', active: true, createdAt: '2026-01-01T00:00:00Z', trail: [{ from: '', locationId: 'A', driverUserId: 'd1' }, { from: T, locationId: 'B', driverUserId: 'd1' }] });
entry(D(-3), 'car', 'cx', 'B', { consumedBy: null, submissionId: 'sidx', createdAt: new Date().toISOString() }); c.resetExecMemo_();
var lx = { sourceType: 'car', sourceId: 'cx', productId: 'pr', qty: 3, unitPrice: 20, cashSales: 60 }, rx = day(tok('am2'), 'B', D(-3), [lx], { replaces: 'sidx', reason: 'count' }), ry = day(tok('am2'), 'B', D(-4), [lx]);
check(rx.ok && (rx.results || []).every(function (x) { return x.ok; }), 'a day on file at a branch is corrected there', rx);
check(!ry.ok || (ry.results || []).some(function (x) { return !x.ok; }), 'a new day before the move is not booked there', ry);
var lm = call({ action: 'listMeta', token: tok('am2') }), lc = lm.cars.filter(function (x) { return x.id === 'c2'; })[0] || lm.cars.filter(function (x) { return x.trail; })[0];
check(lc && lc.trail.length > 1 && !lc.trail.some(function (x) { return x.reason || x.was || x.tid || x.holderIqama; }), 'others read where a car was, not the reasons or ID numbers', lc);
console.log('--- the day decides who may enter and whose cash it is ---');
['dA', 'dB'].forEach(function (x) { w('USERS', { id: x, name: x, email: x + '@example.test', role: 'driver', active: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); });
car('cf', 'A', 'dA', 'CR-F'); w('POS', { id: 'pf', code: 'pf', label: 'pf', posId: 'pf', ownerType: 'car', ownerId: 'cf', assignedUserId: 'dA', active: true, createdAt: '2026-01-01T00:00:00Z' });
var uA = { id: 'dA', role: 'driver' }, uB = { id: 'dB', role: 'driver' };
var tf = go({ kind: 'car', id: 'cf', from: D(1), driverUserId: 'dB', locationId: 'B' }); check(tf.ok, 'a transfer from tomorrow saves', tf);
c.resetExecMemo_(); check(c.checkEntryScope_(uA, 'car', 'cf', T).ok && c.checkEntryScope_(uA, 'car', 'cf', T).locationId === 'A', 'today stays with today\'s driver, at the old branch');
check(!c.checkEntryScope_(uB, 'car', 'cf', T).ok, 'tomorrow\'s driver cannot enter today');
check(!c.checkEntryScope_(uA, 'pos', 'pf', D(1)).ok && c.checkEntryScope_(uB, 'pos', 'pf', D(1)).ok && c.checkEntryScope_(uA, 'pos', 'pf', T).ok, 'the machine follows the same days');
car('cg', 'A', 'dA', 'CR-G'); var tg = go({ kind: 'car', id: 'cg', from: T, driverUserId: 'dB', locationId: 'B', other: 'keep' }); check(tg.ok, 'moved today', tg);
entry(D(-1), 'car', 'cg', 'A', { branchDay: false, consumedBy: null, enteredBy: 'dA', createdAt: new Date().toISOString() }); entry(T, 'car', 'cg', 'B', { branchDay: false, consumedBy: null, enteredBy: 'dB', createdAt: new Date().toISOString() });
c.resetExecMemo_(); var hB = c.createCarHandoff_({ carId: 'cg', dryRun: false }, uB), hA = (c.resetExecMemo_(), c.createCarHandoff_({ carId: 'cg' }, uA));
function H(h) { return h && (h.handoff || h); }
check(hA.ok && H(hA).locationId === 'A' && H(hA).toUserId === 'bmA' && H(hA).sourceEntryIds.length === 1, 'yesterday\'s cash goes from the old driver to the old branch', hA);
check(hB.ok && H(hB).locationId === 'B' && H(hB).toUserId === 'bmB' && H(hB).fromUserId === 'dB' && H(hB).sourceEntryIds.length === 1, 'today\'s cash goes from the new driver to the new branch', hB);
c.resetExecMemo_(); check(c.createCarHandoff_({ carId: 'cg' }, uA).error === 'forbidden', 'nothing left: the old driver has no business with the car');
car('ck', 'A', 'dA', 'CR-K'); entry(D(-2), 'car', 'ck', 'A', { consumedBy: 'x' }); var pk = tr({ kind: 'car', id: 'ck', from: D(-3), driverUserId: 'dB', other: 'keep', dryRun: true });
check(pk.ok && pk.notes.some(function (x) { return x.k === 'driver_days' && x.days.join() === D(-2); }), 'a past start says which entered days go to the new driver', pk.notes);
console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
