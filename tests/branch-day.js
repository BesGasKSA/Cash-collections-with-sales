/**
 * The area manager's branch day (2027): the store and every car of a branch in one save.
 * Made-up data only. Run: node tests/branch-day.js
 */
var harness = require('./stub-harness'), pass = 0, fail = 0;
function check(c, l) { if (c) pass++; else { fail++; console.log('FAIL: ' + l); } }
function eq(a, b, l) { check(a === b || (typeof a === 'number' && Math.abs(a - b) < 0.006), l + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }
function world(from) {
  var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), w = { c: c, S: S }, n = 0;
  w.call = function (p) { c.resetExecMemo_(); try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  function U(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
  [['adm', 'admin'], ['am', 'cluster_manager'], ['am2', 'cluster_manager'], ['col', 'collector'], ['sm', 'store_manager'], ['dr', 'driver'], ['dr2', 'driver'], ['dep', 'deputy_operations_manager'], ['bw', 'branch_worker']].forEach(function (x) { U(x[0], x[1]); });
  [['A1', 'am'], ['A2', 'am'], ['A3', 'am2']].forEach(function (a) { c.writeRow(S.CLUSTERS, { id: a[0], name: a[0], clusterManagerUserId: a[1] }); });
  [['L1', 'A1'], ['L2', 'A2'], ['L3', 'A3']].forEach(function (l) {
    c.writeRow(S.LOCATIONS, { id: l[0], name: l[0], city: 'X', clusterId: l[1], collectorUserId: 'col', active: true });
    c.writeRow(S.STORES, { id: 'S' + l[0], name: 'store ' + l[0], locationId: l[0], storeManagerUserId: 'sm', active: true });
  });
  [['C1', 'L1', 'dr'], ['C2', 'L1', 'dr2'], ['C9', 'L2', 'dr2']].forEach(function (k) { c.writeRow(S.CARS, { id: k[0], label: k[0], locationId: k[1], driverUserId: k[2], active: true }); });
  c.writeRow(S.POS, { id: 'P1', label: 'p1', ownerType: 'car', ownerId: 'C1', assignedUserId: 'dr', active: true });
  c.writeRow(S.POS, { id: 'PS', label: 'ps', ownerType: 'store', ownerId: 'SL1', assignedUserId: 'bw', active: true });
  c.writeRow(S.PRODUCTS, { id: 'G', name: 'gas', type: 'goods', unitPrice: 100, active: true });
  c.writeRow(S.PRODUCTS, { id: 'K', name: 'locked', type: 'goods', unitPrice: 50, priceLocked: true, active: true });
  c.writeRow(S.EXPENSE_ITEMS, { id: 'X', name: 'fuel', active: true });
  c.writeRow(S.CUSTOMERS, { id: 'CU', name: 'cust', code: 'CUS-1', active: true });
  c.writeRow(S.CHANNELS, { id: 'SQ', name: 'Souq Gas', active: true, deliveryFees: { G: 3 }, commissions: { G: 2 } });
  if (from !== null) c.writeRow(S.CONFIG, Object.assign({}, c.readSheet(S.CONFIG)[0] || { id: 'config' }, { branchDayFrom: from || '2026-01-01' }));
  c.PropertiesService.getScriptProperties().setProperty(c.TX_FLAG_, '1');
  c.resetExecMemo_();
  w.tok = function (u) { return w.call({ action: 'login', email: u + '@example.test', password: 'Bootstrap#1' }).token; };
  w.t = {}; ['adm', 'am', 'am2', 'col', 'sm', 'dr', 'dep', 'bw'].forEach(function (u) { w.t[u] = w.tok(u); });
  w.today = c.todayRiyadh_(); w.yest = c.yesterdayRiyadh_();
  w.row = function (src, x) { return Object.assign({ date: w.d || w.yest, sourceType: src[0] === 'S' ? 'store' : 'car', sourceId: src }, x); };
  w.sell = function (src, q, p) { return w.row(src, { productId: 'G', qty: q, unitPrice: p || 100, cashSales: q * (p || 100) }); };
  w.save = function (rows, x, t) { x = x || {}; var sid = x.sid || 'sub' + (++n); rows.forEach(function (r) { r.submissionId = sid; }); var p = Object.assign({ action: 'importDailyEntries', token: t || w.t.am, branchDay: true, locationId: 'L1', activeAreaId: '', rows: rows, sameDayOk: true, nightOk: true }, x); delete p.sid; var r = w.call(p); if (r.error === 'confirm_required' && !('confirmedNet' in x)) { p.confirmedNet = r.net; r = w.call(p); } r.sid = sid; return r; };
  w.live = function () { c.resetExecMemo_(); return c.readSheet(S.ENTRIES).filter(function (e) { return !e.voided; }); };
  // what was already typed on the old form when the page's first day was set (from that day it takes nothing)
  w.old = function (p) { var f = w.call({ action: 'listMeta', token: w.t.adm }).config.branchDayFrom; w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: '' } }); var r = w.call(p); w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: f } }); return r; };
  w.photo = function () { return w.call({ action: 'uploadEntryPhoto', token: w.t.am, fileBase64: Buffer.from('x').toString('base64'), fileName: 'a.jpg', fileMime: 'image/jpeg' }).fileId; };
  return w;
}
function rowErr(r) { return (r.results || []).filter(function (x) { return !x.ok; }).map(function (x) { return x.error; }).join(','); }

console.log('--- the switch ---');
(function () {
  var w = world(null), r = w.save([w.sell('SL1', 1)]);
  eq(r.error, 'feature_disabled', 'off by default');
  r = w.call({ action: 'importDailyEntries', token: w.t.am, rows: [Object.assign(w.sell('SL1', 1), { submissionId: 'o1' })] });
  eq(r.created, 1, 'and the old form works as before');
  eq(w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: 'soon' } }).error, 'invalid_date', 'the start day must be a date');
  check(w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: w.today } }).ok, 'an admin sets it');
  eq(w.save([w.sell('C1', 1)]).error, 'feature_disabled', 'a business day before the start stays on the old form');
  w.d = w.today;
  eq(w.save([w.sell('C1', 1)]).created, 1, 'the start day goes through the page');
  r = w.call({ action: 'importDailyEntries', token: w.t.am, rows: [Object.assign(w.sell('SL1', 1), { submissionId: 'o2' })] });
  eq(rowErr(r), 'use_branch_day', 'from then on the old form takes no area manager sales');
  eq(w.call(Object.assign({ action: 'createDailyEntry', token: w.t.am, submissionId: 'o3' }, w.sell('SL1', 1))).error, 'use_branch_day', 'nor one by one');
  check(w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: '' } }).ok, 'switched off again');
  eq(w.save([w.sell('C2', 1)]).error, 'feature_disabled', 'the page stops');
  r = w.call({ action: 'importDailyEntries', token: w.t.am, rows: [Object.assign(w.sell('SL1', 1), { submissionId: 'o4' })] });
  eq(rowErr(r), 'branch_day_split', 'but a day already entered by car is not doubled by a whole-branch total');
  eq(w.call({ action: 'listMeta', token: w.t.am }).config.branchDayFrom, '', 'the screen is told');
})();

console.log('--- a car day the area manager typed is his cash, not the driver\'s ---');
(function () {
  var w = world(); eq(w.save([w.sell('SL1', 2), w.sell('C1', 3)]).created, 2, 'the store and a car are entered');
  check(!w.call({ action: 'myPendingActions', token: w.t.dr }).items.some(function (i) { return i.kind === 'car_handover'; }), 'the driver is not asked to hand over cash he never had');
  eq(w.call({ action: 'createHandoff', token: w.t.dr, kind: 'car_to_location', carId: 'C1' }).ok, false, 'and could not');
  var e = w.live().filter(function (x) { return x.sourceId === 'C1'; })[0], j = w.call({ action: 'getJourney', token: w.t.am, entryId: e.id }).steps, last = j[j.length - 1];
  eq(last.k, 'open_area', 'the car line waits for the area manager'); eq(last.to, 'am', 'by name');
})();

console.log('--- from the first day the old form takes nothing, from nobody ---');
(function () {
  var w = world(null); w.call({ action: 'adminSetConfig', token: w.t.adm, data: { areaManagerBulkUploadEnabled: true } });
  w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: w.today } });
  var k = 0, seen = { am: 1, adm: 1, sm: 1, dr: 1, bw: 1 }, money = { expenseAmount: 50, expenseItemId: 'X', expenseReason: 'fuel' };
  Object.keys(seen).forEach(function (u) {
    var src = u === 'dr' ? 'C1' : 'SL1', pos = u === 'bw' ? { sourceType: 'pos', sourceId: 'PS' } : {};
    [['sales', w.sell(src, 2)], ['money alone', w.row(src, money)]].forEach(function (x) {
      [w.today].forEach(function (d) {
        var row = Object.assign({}, x[1], pos, { date: d, submissionId: 'z' + (++k) });
        var one = w.call(Object.assign({ action: 'createDailyEntry', token: w.t[u] }, row)), file = w.call({ action: 'importDailyEntries', token: w.t[u], rows: [row] });
        check(!one.ok && ['use_branch_day', 'forbidden'].indexOf(one.error) >= 0, u + ' ' + x[0] + ' one by one is refused (' + one.error + ')');
        check(!file.created && ['use_branch_day', 'forbidden', ''].indexOf(rowErr(file) || file.error || '') >= 0, u + ' ' + x[0] + ' in a file is refused (' + (rowErr(file) || file.error) + ')');
      });
    });
  });
  ['am', 'adm', 'dr'].forEach(function (u) { eq(w.call(Object.assign({ action: 'createDailyEntry', token: w.t[u], submissionId: 'y' + (++k) }, w.row(u === 'dr' ? 'C1' : 'SL1', money), { date: w.today })).error, 'use_branch_day', u + ': the reason is the closed form, not a right'); });
  var b = w.call({ action: 'bulkSubmitAreaBatch', token: w.t.am, clusterId: 'A1', activeAreaId: '', rows: [Object.assign(w.sell('SL1', 2), { date: w.today })] });
  check(!b.ok && JSON.stringify(b).indexOf('use_branch_day') > 0, 'nor the area upload (' + b.error + ')');
  eq(w.live().length, 0, 'nothing of it is on file');
  eq(w.call(Object.assign({ action: 'createDailyEntry', token: w.t.am, submissionId: 'last' }, w.sell('SL1', 2), { date: w.yest })).ok, true, 'the day before the first one still goes in');
  eq(w.call(Object.assign({ action: 'createDailyEntry', token: w.t.am, submissionId: 'last2' }, w.row('SL1', money), { date: w.yest })).ok, true, 'with its late expense');
  w.d = w.today; eq(w.save([w.sell('C1', 1)]).created, 1, 'and the page takes the first day');
  eq(w.save([w.row('SL1', money)]).ok, true, 'and money that turned up later, on its own');
})();

console.log('--- trap 1: all of it or none of it ---');
(function () {
  var w = world(), rows = [w.sell('SL1', 2), w.sell('C1', 3), w.row('SL1', { expenseAmount: 10, expenseItemId: 'nope', expenseReason: 'x' })];
  var dry = w.save(rows, { sid: 'one', dryRun: true });
  eq(dry.error, 'branch_day_rejected', 'the preview names the bad line'); eq(dry.results[2].error, 'invalid_expense_item', 'and why');
  var r = w.save(rows, { sid: 'one' });
  eq(r.error, 'branch_day_rejected', 'one bad line refuses the day'); eq(w.live().length, 0, 'and nothing is on file');
  rows[2].expenseItemId = 'X';
  dry = w.save(rows, { sid: 'one', dryRun: true }); eq(w.live().length, 0, 'a preview writes nothing');
  r = w.save(rows, { sid: 'one' });
  eq(r.created, 3, 'corrected and sent again: every line is saved'); eq(r.breakdown.netCashOwed, 490, 'the figure'); eq(dry.breakdown.netCashOwed, 490, 'is the figure previewed');
  rows.push(w.sell('C2', 5));
  r = w.save(rows, { sid: 'one' });
  check(r.already === true && r.created === 0, 'the same form number again writes nothing'); eq(r.onFile.count, 3, 'and says what is on file'); eq(r.onFile.breakdown.netCashOwed, 490, 'so the screen can see its own change is not in it');
  eq(w.live().length, 3, 'three lines on file');
  eq(w.live().map(function (e) { return e.txNo; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).length, 1, 'one number for the branch day');
  check(/^DAY-/.test(w.live()[0].txNo || ''), 'and it is a day number (' + w.live()[0].txNo + ')');
  eq(w.save([w.row('SLX', { cashSales: 1 })], { locationId: 'L1' }).error, 'branch_day_rejected', 'an unknown store');
  var mixed = [w.sell('C2', 1)]; mixed[0].date = w.today; mixed.push(w.sell('C2', 1));
  eq(w.save(mixed).error, 'one_day_only', 'one day at a time');
})();

console.log('--- traps 2 and 3: nothing is counted twice ---');
(function () {
  var w = world(); w.save([w.sell('C1', 3)]);
  var r = w.old({ action: 'importDailyEntries', token: w.t.dr, rows: [Object.assign(w.sell('C1', 3), { sourceType: 'pos', sourceId: 'P1', submissionId: 'd1' })] });
  eq(rowErr(r), 'day_already_entered', 'the driver cannot add the same car on his device');
  eq(w.old(Object.assign({ action: 'createDailyEntry', token: w.t.dr, submissionId: 'd2' }, w.sell('C1', 3), { sourceType: 'pos', sourceId: 'P1' })).error, 'day_already_entered', 'nor one by one');
  eq(w.old(Object.assign({ action: 'createDailyEntry', token: w.t.dr }, w.sell('C1', 3))).error, 'day_already_entered', 'nor on the car itself, without a form number');
  eq(w.call(Object.assign({ action: 'createDailyEntry', token: w.t.sm, submissionId: 'd3' }, w.sell('SL1', 9))).ok, false, 'nor the branch manager a whole-branch total');
  eq(rowErr(w.save([w.sell('C1', 1)])), 'day_already_entered', 'nor the manager the car again');
  eq(w.save([w.sell('C2', 1)]).created, 1, 'a car left out goes in later');
  w = world();
  w.old({ action: 'importDailyEntries', token: w.t.dr, rows: [Object.assign(w.sell('C1', 3), { sourceType: 'pos', sourceId: 'P1', submissionId: 'd1' })] });
  eq(rowErr(w.save([w.sell('C1', 3)])), 'day_already_entered', 'and the manager cannot add a car its driver entered');
  w = world(null);
  var o = w.call({ action: 'importDailyEntries', token: w.t.am, rows: [Object.assign(w.sell('SL1', 9), { submissionId: 'o1' })] }); eq(o.created, 1, 'a whole branch day on the old form');
  w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayFrom: '2026-01-01' } });
  eq(rowErr(w.save([w.sell('C1', 3)])), 'branch_day_whole', 'takes no car on top');
  w = world();
  w.old(Object.assign({ action: 'createDailyEntry', token: w.t.bw, submissionId: 'b1' }, w.sell('SL1', 2), { sourceType: 'pos', sourceId: 'PS' }));
  eq(rowErr(w.save([w.sell('SL1', 2)])), 'day_already_entered', 'the store worker entered the store: not again');
  // handed over, still not twice
  w = world(); w.save([w.sell('C1', 3)]);
  w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' });
  eq(rowErr(w.save([w.sell('C1', 4)])), 'day_closed', 'a car handed over is closed');
  w.d = w.today; w.save([w.sell('C1', 3)]); w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' });
  eq(rowErr(w.save([w.sell('C1', 4)])), 'day_already_entered', 'today as well');
})();

console.log('--- trap 4: every open line goes up one way only ---');
(function () {
  var w = world(), c = w.c;
  w.save([w.sell('SL1', 2), w.sell('C1', 3)]);
  w.old(Object.assign({ action: 'createDailyEntry', token: w.t.dr, submissionId: 'x1' }, w.sell('C1', 1), { date: w.today }));
  var open = w.live().map(function (e) { return e.id; }), took = {};
  function take(h) { (h && h.ok ? (h.handoffs || [h.handoff]) : []).forEach(function (x) { x.sourceEntryIds.forEach(function (i) { took[i] = (took[i] || 0) + 1; }); }); return h; }
  var hc = take(w.call({ action: 'createHandoff', token: w.t.dr, kind: 'car_to_location', carId: 'C1' }));
  eq(hc.ok && hc.handoff.amount, 100, 'the driver hands over only what he entered');
  eq(w.call({ action: 'createHandoff', token: w.t.sm, kind: 'location_to_cluster', locationId: 'L1' }).error, 'no_entries', 'the branch manager has none of it');
  var ha = take(w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }));
  eq(ha.ok && ha.handoffs[0].amount, 500, 'the area manager sends the store and the car');
  eq(ha.handoffs[0].status, 'pending_deputy', 'to the deputy first');
  check(open.every(function (i) { return took[i] === 1; }), 'every open line went up once');
})();

console.log('--- trap 5: a manager of several areas ---');
(function () {
  var w = world();
  eq(w.save([w.sell('SL2', 1)], { locationId: 'L2' }).created, 1, 'any of his branches, whichever area is chosen on the bar');
  eq(w.save([w.sell('SL3', 1)], { locationId: 'L3' }).error, 'forbidden', 'never another manager\'s');
  eq(w.save([w.sell('SL1', 1)], { locationId: 'L1' }, w.t.am2).error, 'forbidden', 'nor the other way');
  eq(rowErr(w.save([w.sell('SL1', 1), w.sell('C9', 1)])), 'one_branch_only', 'a car of another branch is refused');
  ['adm', 'sm', 'dr', 'col', 'dep', 'bw'].forEach(function (u) { eq(w.save([w.sell('C1', 1)], {}, w.t[u]).error, 'forbidden', u + ' cannot save a branch day'); });
})();

console.log('--- the branch\'s money is checked against the whole branch ---');
(function () {
  var w = world(), ph = w.photo();
  function dep(a) { return w.row('SL1', { directDepositAmount: a, directDepositRef: 'R1', directDepositPhotoId: ph }); }
  eq(rowErr(w.save([w.sell('SL1', 1), w.sell('C1', 5), dep(601)], { dryRun: true })), 'deposit_exceeds_cash', 'a deposit above the store and car cash');
  var r = w.save([w.sell('SL1', 1), w.sell('C1', 5), dep(400)]);
  eq(r.created, 3, 'a deposit above the store cash and below the branch\'s'); eq(r.breakdown.netCashOwed, 200, 'leaves the rest');
  w.d = w.today;
  function cr(q) { return w.row('SL1', { creditSales: q * 100, creditCustomerId: 'CU', creditItems: [{ productId: 'G', qty: q, unitPrice: 100 }] }); }
  eq(w.save([w.sell('SL1', 1), w.sell('C1', 5), cr(7)], { dryRun: true }).error, 'credit_over_lines', 'credit above the units sold');
  eq(w.save([cr(1)], { dryRun: true }).error, 'credit_over_lines', 'credit with nothing sold');
  r = w.save([w.sell('SL1', 1), w.sell('C1', 5), cr(3)]);
  eq(r.breakdown.netCashOwed, 300, 'credit across the store and the car');
  w = world();
  r = w.save([w.row('SL1', { noSales: true }), w.sell('C1', 5), Object.assign({}, { date: w.yest, sourceType: 'store', sourceId: 'SL1', creditSales: 200, creditCustomerId: 'CU', creditItems: [{ productId: 'G', qty: 2, unitPrice: 100 }] })]);
  eq(r.created, 3, 'a closed store still carries the branch\'s credit');
  w = world();
  r = w.save([w.sell('SL1', 1), w.row('SL1', { bankTransferAmount: 300, bankTransferKind: 'normal', bankTransferPhotoId: w.photo() })], { dryRun: true });
  eq((r.warnings || []).join(), 'transfers_over_sales,net_below_zero', 'transfers above the sales are said, not refused');
  var sq = w.sell('C1', 5); sq.channelQtys = { SQ: 2 };
  r = w.save([sq]); eq(r.breakdown.channelDeliveryFees, 6, 'Souq Gas delivery on a car'); eq(r.breakdown.channelCommissions, 4, 'and its commission'); eq(r.breakdown.netCashOwed, 502, 'and the net');
  sq = w.sell('C2', 1); sq.channelQtys = { SQ: 3 }; eq(rowErr(w.save([sq])), 'channel_qty_exceeds', 'never more than the line sold');
})();

console.log('--- named products, prices, no sales ---');
(function () {
  var w = world();
  eq(rowErr(w.save([w.row('C1', { cashSales: 500 })])), 'product_required', 'no total without a product');
  eq(rowErr(w.save([w.row('C1', { cashSales: 500, qty: 5, unitPrice: 100, productId: 'other' })])), 'invalid_product', 'nor a made-up one');
  eq(rowErr(w.save([w.row('C1', { cashSales: 490, qty: 5, unitPrice: 100, productId: 'G' })])), 'line_total_mismatch', 'the total is quantity x price');
  eq(rowErr(w.save([w.row('C1', { cashSales: 40, qty: 1, unitPrice: 40, productId: 'K' })])), 'price_locked', 'a fixed price stays fixed');
  eq(rowErr(w.save([w.row('C1', { cashSales: 40, unitPrice: 40, productId: 'G' })])), 'invalid_qty', 'a quantity is needed');
  eq(rowErr(w.save([w.row('C1', {})])), 'amount_required', 'an empty line');
  eq(rowErr(w.save([w.row('C1', { noSales: true }), w.sell('C1', 1)])), 'no_sales_and_sales,no_sales_and_sales', 'no sales and sales');
  eq(w.save([w.row('C1', { noSales: true })]).created, 1, 'no sales is an answer');
  eq(rowErr(w.save([w.sell('C1', 1)])), 'day_already_entered', 'which is corrected, not added to');
})();

console.log('--- progress, store by store and car by car ---');
(function () {
  var w = world();
  function st(t) { return w.call({ action: 'branchDayStatus', token: t || w.t.am, date: w.yest, activeAreaId: '' }); }
  function br(r, id) { return r.branches.filter(function (b) { return b.locationId === id; })[0]; }
  var r = st(); eq(r.branches.length, 2, 'his branches of both areas'); eq(br(r, 'L1').done, 0, 'nothing yet'); eq(br(r, 'L1').units.length, 3, 'a store and two cars');
  w.save([w.sell('SL1', 2), w.row('C1', { noSales: true })]);
  r = br(st(), 'L1'); eq(r.done, 2, 'two of three'); eq(r.mode, 'split', 'entered on the page'); eq(r.units.map(function (u) { return u.id + ':' + u.status; }).sort().join(), 'C1:none,C2:missing,SL1:entered', 'which is which');
  check(r.toSend, 'to be sent'); eq(r.net, 200, 'its net');
  w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' });
  r = br(st(), 'L1'); eq(r.submissions[0].handoff && r.submissions[0].handoff.status, 'pending_deputy', 'where it is'); check(!r.toSend, 'nothing left to send');
  eq(st(w.t.dep).branches.length, 3, 'the deputy sees every branch'); eq(st(w.t.dr).error, 'forbidden', 'a driver none'); eq(st(w.t.sm).error, 'forbidden', 'a branch manager none');
  eq(w.call({ action: 'branchDayStatus', token: w.t.am, date: '2099-01-01' }).error, 'future_date', 'not the future');
})();

console.log('--- corrections and cancelling ---');
(function () {
  var w = world(), ph = w.photo(), dep = function () { return w.row('SL1', { directDepositAmount: 100, directDepositRef: 'R1', directDepositPhotoId: ph }); };
  var a = w.save([w.sell('SL1', 2), w.sell('C1', 3), dep()]);
  var fix = [w.sell('SL1', 2), w.sell('C1', 4), dep()];
  eq(w.save(fix, { replaces: a.sid }).error, 'reason_required', 'a correction says why');
  var bad = [w.sell('SL1', 2), w.row('C1', { cashSales: 5 })];
  eq(w.save(bad, { replaces: a.sid, reason: 'x' }).error, 'branch_day_rejected', 'a bad correction is refused'); eq(w.live().length, 3, 'and the day stays as it was');
  var dry = w.save(fix, { replaces: a.sid, reason: 'one more', dryRun: true, sid: 'fix' }); check(dry.ok, 'previewed (' + (dry.error || rowErr(dry) || 'ok') + ')'); eq(w.live().filter(function (e) { return e.submissionId === a.sid; }).length, 3, 'nothing cancelled by a preview');
  var b = w.save(fix, { replaces: a.sid, reason: 'one more', sid: 'fix' });
  eq(b.created, 3, 'the corrected day is saved'); eq(w.live().length, 3, 'in place of the old one'); eq(b.breakdown.netCashOwed, 500, 'with the new figure');
  var all = w.c.readSheet(w.S.ENTRIES); eq(all.length, 6, 'the old lines stay on file'); eq(all.filter(function (e) { return e.voided; })[0].voidReason, 'one more', 'cancelled with the reason');
  check(!!w.live()[0].correctedFrom, 'the new one says what it corrects');
  eq(w.c.readSheet(w.S.HANDOFFS).filter(function (h) { return h.kind === 'deposit' && h.status !== 'voided'; }).length, 1, 'one deposit, not two');
  check(w.save(fix, { replaces: a.sid, reason: 'one more', sid: 'fix' }).already, 'sent twice, saved once');
  w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' });
  eq(w.save([w.sell('C1', 9)], { replaces: 'fix', reason: 'late' }).error, 'entry_locked', 'sent up: locked');
  var h = w.c.readSheet(w.S.HANDOFFS).filter(function (x) { return x.kind === 'cluster_to_collector'; })[0];
  check(w.call({ action: 'deputyReturnHandoff', token: w.t.dep, id: h.id, handoffId: h.id, reason: 'check C1' }).ok, 'the deputy returns it');
  var stb = w.call({ action: 'branchDayStatus', token: w.t.am, date: w.yest, activeAreaId: '' }).branches.filter(function (b) { return b.locationId === 'L1'; })[0];
  eq(stb.returned && stb.returned.reason, 'check C1', 'the page says why it came back');
  b = w.save([w.sell('SL1', 2), w.sell('C1', 5)], { replaces: 'fix', reason: 'deputy' }); eq(b.created, 2, 'and it can be corrected (' + (b.error || rowErr(b) || 'ok') + ')');
  var again = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', resubmitOf: h.id, correctionNote: 'deputy', activeAreaId: '' });
  eq(again.ok && again.handoffs[0].revision, 2, 'sent again as version 2 (' + (again.error || 'ok') + ')'); eq(again.handoffs[0].amount, 700, 'with the corrected figure');
  stb = w.call({ action: 'branchDayStatus', token: w.t.am, date: w.yest, activeAreaId: '' }).branches.filter(function (b) { return b.locationId === 'L1'; })[0]; check(!stb.returned, 'no longer returned');
  w.call({ action: 'deputyReturnHandoff', token: w.t.dep, id: again.handoffs[0].id, handoffId: again.handoffs[0].id, reason: 'x' });
  var ids = w.live().map(function (e) { return e.id; });
  eq(w.call({ action: 'voidEntries', token: w.t.am, ids: ids, reason: 'wrong day', activeAreaId: '' }).voided, 2, 'or cancelled whole');
  eq(w.save([w.sell('C1', 1)]).created, 1, 'and entered again');
})();

console.log('--- trap 6: a car that moves keeps its past ---');
(function () {
  var w = world(), c = w.c; w.save([w.sell('SL1', 1), w.sell('C1', 5)]);
  function gross() { var r = w.call({ action: 'getProfitReport', token: w.t.adm, dateFrom: w.yest, dateTo: w.today }), o = {}; (r.nodes || []).forEach(function (n) { if (n.level === 'location') o[n.locationId] = n.T.gross; if (n.level === 'unit' && n.unitId === 'C1' && n.T.gross) o['C1@' + n.locationId] = n.T.gross; if (n.level === 'company') o.all = n.T.gross; }); return o; }
  var a = gross(); eq(a.L1, 600, 'before the move');
  var car = c.getById_(w.S.CARS, 'C1'); car.locationId = 'L2'; c.writeRow(w.S.CARS, car); w.d = w.today; w.save([w.sell('C1', 2)], { locationId: 'L2' });
  a = gross(); eq(a.L1, 600, 'the old branch keeps its days'); eq(a.L2, 200, 'the new branch has the new ones'); eq(a['C1@L1'], 500, 'the car under the old'); eq(a['C1@L2'], 200, 'and under the new'); eq(a.all, 800, 'the company is the sum');
})();

console.log('--- the request and the missing list name stores and cars ---');
(function () {
  var w = world(); w.save([w.sell('SL1', 2), w.row('C1', { noSales: true })]);
  var m = w.call({ action: 'missingEntryBranches', token: w.t.am, date: w.yest, activeAreaId: '' }); eq(m.partial.length, 1, 'one branch partly entered'); eq(m.partial[0].missing.map(function (u) { return u.id; }).join(), 'C2', 'and which car');
  eq(w.call({ action: 'missingEntryBranches', token: w.t.am2, date: w.yest, activeAreaId: '' }).partial.length, 0, 'not another manager\'s');
  var mail = w.c.missingEntriesMail_(w.yest, [], 'x', m.partial); eq(/Stores and cars not entered/.test(mail.html) && /not entered\n/.test(mail.text), true, 'the 07:00 mail lists it too'); eq(w.c.missingEntriesMail_(w.yest, [], 'x').html.indexOf('not entered</h3>'), -1, 'and says nothing when nothing is left out');
  w.save([w.sell('C2', 3)]); eq(w.call({ action: 'missingEntryBranches', token: w.t.dep, date: w.yest }).partial.length, 0, 'then none');
  var h = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }).handoffs[0];
  eq(h.perLocation[0].units.map(function (u) { return u.id + ':' + (u.none ? 'none' : u.sales); }).join(), 'SL1:200,C1:none,C2:300', 'the request says what each sold');
  eq((w.call({ action: 'listHandoffs', token: w.t.dep }).handoffs.filter(function (x) { return x.id === h.id; })[0].perLocation[0].units || []).length, 3, 'and the deputy\'s list carries it');
})();

console.log('--- the full cycle: store and cars, deputy, collector, bank ---');
(function () {
  var w = world(), ph = w.photo(), sq = w.sell('C1', 5); sq.channelQtys = { SQ: 2 };
  var r = w.save([w.sell('SL1', 4), sq, w.sell('C2', 3), w.row('SL1', { expenseAmount: 50, expenseItemId: 'X', expenseReason: 'oil' }), w.row('SL1', { directDepositAmount: 500, directDepositRef: 'R1', directDepositPhotoId: ph })]);
  eq(r.breakdown.netCashOwed, 652, '1,200 + 6 - 4 - 50 - 500');
  var h = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }).handoffs[0]; eq(h.amount, 652, 'the request');
  check(w.call({ action: 'deputyValidateHandoff', token: w.t.dep, id: h.id, handoffId: h.id }).ok, 'the deputy');
  check(w.call({ action: 'confirmHandoff', token: w.t.col, id: h.id, handoffId: h.id, receivedAmount: 652 }).ok, 'the collector');
  var up = w.call({ action: 'uploadEntryPhoto', token: w.t.col, fileBase64: Buffer.from('y').toString('base64'), fileName: 'b.jpg', fileMime: 'image/jpeg' }).fileId;
  var d = w.call({ action: 'recordDeposit', token: w.t.col, bankReference: 'B1', depositAmount: 652, attachmentId: up, depositDate: w.today, bankDate: w.today });
  check(d.ok, 'the bank (' + (d.error || 'ok') + ')');
  var rep = w.call({ action: 'getSalesReport', token: w.t.adm, dateFrom: w.yest, dateTo: w.yest });
  eq(rep.totals && rep.totals.netCashOwed, 652, 'the report agrees');
  eq(w.call({ action: 'missingEntryBranches', token: w.t.am, date: w.yest, activeAreaId: '' }).branches.map(function (b) { return b.locationId; }).join(), 'L2', 'and the branch is no longer missing');
})();
console.log('--- every car its own الموازنة, with the receipt of its machine ---');
(function () {
  var w = world(), n = 0;
  function dep(src, a, pos, x) { return w.row(src, Object.assign({ directDepositAmount: a, directDepositRef: 'T' + (++n), directDepositPosId: pos, directDepositPhotoId: w.photo() }, x)); }
  function see(u, f) { return w.call({ action: 'getFile', token: w.t[u], fileId: f }); }
  var c1 = dep('C1', 300, 'P1'), s1 = dep('SL1', 150, 'PS');
  check(see('am', c1.directDepositPhotoId).ok, 'the uploader looks at the photo before saving'); eq(see('dep', c1.directDepositPhotoId).error, 'forbidden', 'nobody else does yet');
  eq(rowErr(w.save([w.sell('C1', 5), dep('C1', 300, 'PS')])), 'deposit_pos_mismatch', 'not on another car\'s machine');
  eq(rowErr(w.save([w.sell('C1', 5), dep('C1', 300, 'nope')])), 'deposit_pos_mismatch', 'nor on one that is not there');
  eq(rowErr(w.save([w.sell('C1', 5), dep('C1', 300, 'P1', { directDepositPhotoId: '' })])), 'deposit_needs_photo', 'never without its receipt');
  eq(rowErr(w.save([w.sell('C1', 5), dep('C1', 300, '')])), 'deposit_needs_pos', 'nor without its machine');
  var ph = w.photo(); check(w.save([w.sell('C1', 5), dep('C1', 100, 'P1', { directDepositPhotoId: ph }), dep('SL1', 100, 'PS', { directDepositPhotoId: ph })], { dryRun: true }).ok, 'one attachment may cover the whole branch');
  eq(rowErr(w.save([w.sell('C1', 5), dep('C1', 300, 'P1'), dep('SL1', 201, 'PS')])).indexOf('deposit_exceeds_cash') >= 0, true, 'together never above the branch\'s cash');
  check(w.save([w.sell('C2', 1), dep('C2', 50, 'P1')], { dryRun: true }).ok, 'a car with no machine on file may use one of the branch\'s');
  eq(w.live().length, 0, 'nothing written so far');
  var rows = [w.sell('SL1', 4), w.sell('C1', 5), w.sell('C2', 3), c1, dep('C1', 120, 'P1'), s1], dry = w.save(rows, { sid: 'x', dryRun: true }), r = w.save(rows, { sid: 'x' });
  eq(dry.breakdown.netCashOwed, 630, 'previewed: 1,200 less 570'); eq(r.breakdown.netCashOwed, 630, 'saved the same'); eq(r.breakdown.directDeposit, 570, 'the الموازنات');
  var ds = w.c.readSheet(w.S.HANDOFFS).filter(function (h) { return h.kind === 'deposit'; }); eq(ds.length, 3, 'one bank deposit for each receipt'); eq(ds.map(function (d) { return d.posId; }).sort().join(), 'P1,P1,PS', 'on its own machine');
  check(see('dep', c1.directDepositPhotoId).ok, 'the deputy opens the receipt'); eq(see('am2', c1.directDepositPhotoId).error, 'forbidden', 'another area manager does not'); eq(see('dr', c1.directDepositPhotoId).error, 'forbidden', 'nor a driver'); eq(see('col', c1.directDepositPhotoId).error, 'forbidden', 'nor the collector before it is theirs');
  var h = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }).handoffs[0]; eq(h.amount, 630, 'the request asks for the cash that is left');
  var u = h.perLocation[0].units; eq(u.map(function (x) { return x.id + ':' + (x.card || 0) + ':' + (x.rc || []).length; }).join(), 'SL1:150:1,C1:420:2,C2:0:0', 'and carries each الموازنة with its receipts');
  eq(see('col', c1.directDepositPhotoId).error, 'forbidden', 'not while the deputy has it');
  w.call({ action: 'deputyValidateHandoff', token: w.t.dep, id: h.id, handoffId: h.id }); check(see('col', c1.directDepositPhotoId).ok, 'the collector sees it with the request');
  check(w.call({ action: 'confirmHandoff', token: w.t.col, id: h.id, handoffId: h.id, receivedAmount: 630 }).ok, 'and receives the cash');
  eq(see('adm', { x: 1 }).error, 'forbidden', 'only a real file id');
  var rep = w.call({ action: 'getSalesReport', token: w.t.adm, dateFrom: w.yest, dateTo: w.yest }); eq(rep.totals.netCashOwed, 630, 'the report agrees');

  // one attachment for the branch: every machine's amount on it, that one day only
  (function () {
    var w = world(), ph = w.photo(); function on(src, a, pos) { return w.row(src, { directDepositAmount: a, directDepositRef: 'POS', directDepositPosId: pos, directDepositPhotoId: ph }); }
    var a = w.save([w.sell('SL1', 4), w.sell('C1', 5), on('SL1', 150, 'PS'), on('C1', 300, 'P1')], { sid: 'one' }); eq(a.ok && a.breakdown.netCashOwed, 450, 'two machines on one attachment (' + (a.error || rowErr(a) || 'ok') + ')');
    var ds = function () { return w.c.readSheet(w.S.HANDOFFS).filter(function (h) { return h.kind === 'deposit' && h.status !== 'voided'; }); };
    eq(ds().map(function (d) { return d.posId + ':' + d.amount + ':' + (d.attachmentId === ph); }).sort().join(), 'P1:300:true,PS:150:true', 'each on its own machine, each showing it');
    eq(rowErr(w.save([w.sell('C2', 3), w.row('C2', { directDepositAmount: 10, directDepositRef: 'x', directDepositPosId: 'P1', directDepositPhotoId: ph })])), 'invalid_photo', 'a second save needs its own');
    var b = w.save([w.sell('SL1', 4), w.sell('C1', 5), on('SL1', 160, 'PS'), on('C1', 300, 'P1')], { sid: 'two', replaces: 'one', reason: 'amount' }); eq(b.ok && b.breakdown.netCashOwed, 440, 'a correction keeps it (' + (b.error || rowErr(b) || 'ok') + ')'); eq(ds().length, 2, 'and replaces the amounts');
    w.d = w.today; eq(rowErr(w.save([w.sell('C1', 5), w.row('C1', { directDepositAmount: 10, directDepositRef: 'x', directDepositPosId: 'P1', directDepositPhotoId: ph })])), 'invalid_photo', 'never on another day'); w.d = w.yest;
    var ids = w.live().map(function (e) { return e.id; }); eq(w.call({ action: 'voidEntries', token: w.t.am, ids: ids, reason: 'x', activeAreaId: '' }).voided, 4, 'the day cancelled'); eq(ds().length, 0, 'takes both amounts with it');
    eq(w.save([w.sell('C1', 5), on('C1', 100, 'P1')]).ok, true, 'and the attachment is free for the day entered again');
  })();

  // a bank transfer names whose it is and carries its bank receipt
  (function () {
    var w = world(), ph = w.photo(), ph2 = w.photo(); function tr(x) { return w.row('SL1', Object.assign({ bankTransferAmount: 40, bankTransferKind: 'normal', bankTransferPhotoId: ph }, x)); }
    function dry(x) { return w.save([w.sell('SL1', 5), tr(x)], { dryRun: true }); }
    eq(rowErr(dry({ bankTransferKind: null })), 'invalid_transfer_kind', 'a transfer without its kind of customer');
    eq(rowErr(dry({ bankTransferPhotoId: null })), 'transfer_needs_photo', 'nor without its receipt'); eq(rowErr(dry({ bankTransferPhotoId: 'nope' })), 'invalid_photo', 'a receipt that was never uploaded');
    eq(dry({ bankTransferPhotoId: { $: 1 } }).ok, false, 'nor a crafted one');
    eq(dry({}).ok, true, 'a normal customer'); var s = dry({ bankTransferKind: 'channel', bankTransferChannelId: 'SQ' }); eq(s.ok && s.breakdown.netCashOwed, 460, 'a Souq Gas customer, taken off just the same');
    eq(rowErr(w.save([w.sell('SL1', 5), tr({}), tr({ bankTransferAmount: 5 })], { dryRun: true })).split(',')[0], 'transfer_photo_twice', 'one receipt is one transfer');
    eq(rowErr(w.save([w.sell('SL1', 5), tr({}), w.row('SL1', { directDepositAmount: 10, directDepositRef: 'x', directDepositPosId: 'PS', directDepositPhotoId: ph })], { dryRun: true })).split(',')[0], 'transfer_photo_twice', 'nor a transfer and a POS budget');
    var day = [w.sell('SL1', 5), tr({ bankTransferRef: 'FT123', bankTransferCheck: { status: 'match', readAmount: 40, evil: 'x' } }), tr({ bankTransferKind: 'channel', bankTransferChannelId: 'SQ', bankTransferAmount: 60, bankTransferPhotoId: ph2 })];
    var a = w.save(day, { sid: 'one' }); eq(a.ok && a.breakdown.netCashOwed, 400, 'both transfers off the cash');
    var e = w.live().filter(function (x) { return x.bankTransferPhotoId === ph; })[0]; eq(e.bankTransferRef + e.bankTransferCheck.status + (e.bankTransferCheck.evil || ''), 'FT123match', 'the reference and what was read are kept');
    function file(t, f) { return w.call({ action: 'getFile', token: w.t[t], fileId: f || ph }).ok === true; }
    eq([file('am'), file('dep'), file('col'), file('dr'), file('am2')].join(), 'true,true,false,false,false', 'who opens it before it is handed over');
    var b = w.save(day, { sid: 'two', replaces: 'one', reason: 'x' }); eq(b.ok, true, 'a correction keeps the receipts (' + (b.error || rowErr(b) || 'ok') + ')');
    var h = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }).handoff, u = h.units || h.perLocation[0].units;
    eq((u.filter(function (x) { return x.type === 'store'; })[0].tr || []).map(function (x) { return x.k + x.a + (x.f ? 'f' : ''); }).join(), 'normal40f,channel60f', 'they travel with the request');
    eq(file('col'), false, 'the collector not before the deputy'); w.call({ action: 'deputyValidateHandoff', token: w.t.dep, id: h.id, handoffId: h.id }); eq([file('col'), file('col', ph2)].join(), 'true,true', 'and then yes');
    w.d = w.today; eq(rowErr(w.save([w.sell('SL1', 5), tr({})])), 'invalid_photo', 'never again on another day');
  })();

  // corrected: the same receipts stay with the corrected day, and are not counted twice
  w.d = w.today; var p1 = dep('C1', 200, 'P1'); eq(w.save([w.sell('C1', 5), p1], { sid: 'y' }).created, 2, 'another day');
  p1.directDepositAmount = 250; var fx = w.save([w.sell('C1', 5), p1], { sid: 'y2', replaces: 'y', reason: 'amount' }); eq(fx.ok && fx.breakdown.netCashOwed, 250, 'corrected on the same receipt (' + (fx.error || rowErr(fx) || 'ok') + ')');
  eq(w.c.readSheet(w.S.HANDOFFS).filter(function (x) { return x.kind === 'deposit' && x.status !== 'voided' && x.entryDate === w.today; }).map(function (x) { return x.amount; }).join(), '250', 'one live deposit');
})();
console.log('--- the branch manager on the same page ---');
(function () {
  // a manager of their own for each branch, as it must be before the switch is turned on
  function own(w, on) {
    var c = w.c, S = w.S, salt = c.randomSalt_();
    ['bm1', 'bm2'].forEach(function (id) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: 'store_manager', active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); });
    c.writeRow(S.STORES, Object.assign(c.getById_(S.STORES, 'SL1'), { storeManagerUserId: 'bm1' })); c.writeRow(S.STORES, Object.assign(c.getById_(S.STORES, 'SL2'), { storeManagerUserId: 'bm2' }));
    w.t.bm1 = w.tok('bm1'); w.t.bm2 = w.tok('bm2');
    if (on !== false) w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayStores: true } });
    return w;
  }
  function st(w, u, d) { return w.call({ action: 'branchDayStatus', token: w.t[u], date: d || w.yest, activeAreaId: '' }); }
  function up(w) { return w.call({ action: 'createHandoff', token: w.t.bm1, kind: 'location_to_cluster', locationId: 'L1' }); }
  function send(w) { return w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }); }
  var w = own(world(), false);
  eq(w.save([w.sell('C1', 1)], {}, w.t.bm1).error, 'forbidden', 'off by default: the page is not theirs'); eq(st(w, 'bm1').error, 'forbidden', 'nor its list');
  eq(w.call({ action: 'importDailyEntries', token: w.t.bm1, rows: [Object.assign(w.sell('SL1', 1), { submissionId: 'b0' })] }).created, 0, 'and the old form is closed to them too');
  eq(w.call({ action: 'listMeta', token: w.t.bm1 }).config.branchDayStores, false, 'the screen is told it is off');
  eq(w.call({ action: 'adminSetConfig', token: w.t.am, data: { branchDayStores: true } }).ok, false, 'only head office turns it on');
  w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayStores: 'yes' } }); eq(w.call({ action: 'listMeta', token: w.t.bm1 }).config.branchDayStores, false, 'and only a plain yes does');
  w = own(world(null)); eq(w.save([w.sell('C1', 1)], {}, w.t.bm1).error, 'feature_disabled', 'without a first day the switch alone opens nothing');

  w = own(world());
  eq(w.call({ action: 'listMeta', token: w.t.bm1 }).config.branchDayStores, true, 'switched on');
  var r = st(w, 'bm1'); eq(r.branches.map(function (b) { return b.locationId; }).join(), 'L1', 'they see their own branch only'); eq(r.branches[0].units.length, 3, 'with its store and every car');
  eq(w.save([w.sell('SL2', 1)], { locationId: 'L2' }, w.t.bm1).error, 'forbidden', 'another branch is refused, in the same manager\'s areas too');
  eq(w.save([w.sell('SL1', 1)], { locationId: 'L1' }, w.t.bm2).error, 'forbidden', 'and the other way');
  eq(rowErr(w.save([w.sell('SL1', 1), w.sell('C9', 1)], {}, w.t.bm1)), 'forbidden', 'a car of another branch refuses the day'); eq(w.live().length, 0, 'a car of another branch refuses the whole day');
  eq(rowErr(w.call({ action: 'importDailyEntries', token: w.t.bm1, rows: [Object.assign(w.sell('SL1', 9), { submissionId: 'b1' })] })), 'use_branch_day', 'a whole-branch total on the old form is sent to the page');
  ['adm', 'dr', 'col', 'dep', 'bw'].forEach(function (u) { eq(w.save([w.sell('C1', 1)], {}, w.t[u]).error, 'forbidden', u + ' still cannot'); });

  // the whole way up: branch manager, area manager, deputy
  var rows = [w.sell('SL1', 2), w.sell('C1', 3), w.sell('C2', 4), w.row('SL1', { expenseAmount: 50, expenseItemId: 'X', expenseReason: 'fuel' })];
  var dry = w.save(rows, { sid: 'bd', dryRun: true }, w.t.bm1); eq(dry.breakdown.netCashOwed, 850, 'previewed'); eq(w.live().length, 0, 'nothing written yet');
  eq(w.save(rows, { sid: 'bd' }, w.t.bm1).created, 4, 'saved in one go'); check(w.save(rows, { sid: 'bd' }, w.t.bm1).already === true, 'sent twice, saved once');
  var b = st(w, 'bm1').branches[0]; eq(b.done, 3, 'all three entered'); check(b.toSend, 'theirs to send'); check(b.submissions[0].mine, 'theirs to correct');
  b = st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0]; eq(b.done, 3, 'the area manager sees it entered'); check(!b.toSend && !b.submissions[0].mine && b.submissions[0].by === 'bm1', 'by the branch, not theirs to send or change');
  eq(rowErr(w.save([w.sell('C1', 3)])), 'day_already_entered', 'and cannot enter a car a second time');
  eq(w.save([w.sell('C1', 9)], { replaces: 'bd', reason: 'x' }).error, 'not_your_entry', 'nor correct their day');
  var todo = w.call({ action: 'myPendingActions', token: w.t.bm1 }).items.filter(function (i) { return i.kind === 'send_ready'; })[0]; eq(todo && todo.amount, 850, 'their reminder counts the cars');
  eq(send(w).ok, false, 'the area manager has nothing to send before receiving it');
  var pv = w.call({ action: 'createHandoff', token: w.t.bm1, kind: 'location_to_cluster', locationId: 'L1', dryRun: true }); eq(pv.amount, 850, 'the send window shows what will go');
  var rcp = w.call({ action: 'uploadEntryPhoto', token: w.t.bm1, fileBase64: 'eA==', fileName: 'a.jpg', fileMime: 'image/jpeg' }); check(rcp.ok, 'a branch manager uploads a receipt');
  var h = up(w); eq(h.ok && h.handoff.amount, 850, 'sent to the area manager: store, cars, less the expense'); eq(h.handoff.toUserId, 'am', 'the right one'); eq(h.handoff.sourceEntryIds.length, 4, 'every line');
  eq(up(w).error, 'no_entries', 'never twice');
  b = st(w, 'bm1').branches[0]; eq(b.submissions[0].handoff.kind + ' ' + b.submissions[0].handoff.status, 'location_to_cluster pending', 'the page can say where it is'); check(!b.toSend && !b.submissions[0].open, 'and it is locked');
  eq(w.save([w.sell('C1', 9)], { replaces: 'bd', reason: 'x' }, w.t.bm1).error, 'entry_locked', 'no change after sending');
  check(w.call({ action: 'confirmHandoff', token: w.t.am, id: h.handoff.id, handoffId: h.handoff.id, receivedAmount: 850, activeAreaId: '' }).ok, 'received');
  b = st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0]; check(b.toSend && !b.submissions[0].handoff.next, 'and the page offers to send it on');
  var a = send(w); eq(a.ok && a.handoffs[0].amount, 850, 'and sent on');
  b = st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0]; check(!b.toSend, 'once'); eq(b.submissions[0].handoff.next, 'pending_deputy', 'the page follows it to the deputy'); check(!st(w, 'bm1').branches[0].toSend, 'the branch has nothing more to do'); eq(a.handoffs[0].status, 'pending_deputy', 'to the deputy');
  eq((a.handoffs[0].perLocation[0].units || []).map(function (u) { return u.id + u.qty; }).join(), 'SL12,C13,C24', 'who reads every store and car on it');

  // returned by the deputy: the area manager reads why, and sends it as the next version, never as a new request
  check(w.call({ action: 'deputyReturnHandoff', token: w.t.dep, id: a.handoffs[0].id, handoffId: a.handoffs[0].id, reason: 'check C1' }).ok, 'returned');
  b = st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0];
  eq(b.returned && b.returned.reason, 'check C1', 'the page says why'); eq(b.returned && b.returned.own, false, 'and that the branch entered it'); check(b.toSend, 'theirs to send again');
  check(!st(w, 'bm1').branches[0].returned, 'the branch manager is not asked to resend it');
  eq(w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '', resubmitOf: a.handoffs[0].id }).error, 'note_required', 'not without a note');
  var a2 = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '', resubmitOf: a.handoffs[0].id, correctionNote: 'counted again' });
  eq(a2.ok && a2.handoffs[0].revision + ' ' + a2.handoffs[0].amount, '2 850', 'version 2, the same cash once (' + (a2.error || 'ok') + ')'); check(!st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0].returned, 'no longer returned');

  // received 10 short: the send window shows the cash that really goes, and the page says so
  w = own(world()); w.save([w.sell('SL1', 2), w.sell('C1', 3)], {}, w.t.bm1); h = up(w);
  var cf = w.call({ action: 'confirmHandoff', token: w.t.am, id: h.handoff.id, handoffId: h.handoff.id, receivedAmount: 490, diffReason: 'missing_cash', diffNote: 'x', activeAreaId: '' }); check(cf.ok, 'received short (' + (cf.error || 'ok') + ')');
  b = st(w, 'am').branches.filter(function (x) { return x.locationId === 'L1'; })[0]; eq(b.net + ' ' + b.submissions[0].handoff.short, '500 10', 'the day keeps its figure, the difference beside it');
  pv = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', activeAreaId: '', dryRun: true }); eq(pv.previews[0].amount, 490, 'the send window: 490, not 500');
  eq(send(w).handoffs[0].amount, 490, 'and that is what is sent');

  // a branch day copied onto another date (the owner's rule of 27 Dec, on the whole branch)
  w = world(); var hour = 12; w.c.riyadhHour_ = function () { return hour; }; var d1 = w.yest, d0 = w.today, no = { sameDayOk: false, nightOk: false };
  function lines(q) { return [w.sell('SL1', 2), w.sell('C1', q || 3), w.sell('C2', 4)]; }
  check(w.save(lines(), Object.assign({ sid: 'cp1' }, no)).ok, 'the day under one date');
  w.d = d0; var cp = w.save(lines(), Object.assign({ dryRun: true }, no)); eq(cp.error + ' ' + cp.existingDate, 'day_copied ' + d1, 'the same store and cars under the next date: refused');
  eq(w.save(lines(), { sameDayOk: true, nightOk: true }).error, 'day_copied', 'whatever was answered');
  cp = w.save([w.sell('SL1', 3), w.sell('C1', 2), w.sell('C2', 4)], no); eq(cp.error, 'day_same_total', 'the same total, sold otherwise: asked');
  check(w.save(lines(5), Object.assign({ dryRun: true }, no)).ok, 'another total: no question'); eq(w.save([w.sell('SL1', 11), w.sell('C1', -2)], Object.assign({ dryRun: true }, no)).error, 'branch_day_rejected', 'a wrong line is said first');
  hour = 2; eq(w.save(lines(5), Object.assign({ dryRun: true }, no)).error, 'night_date_confirm', 'today chosen at two in the morning: asked'); hour = 12;
  check(w.save([w.sell('SL1', 3), w.sell('C1', 2), w.sell('C2', 4)], { sameDayOk: true }).ok, 'and saved once answered');
  w.d = d1; check(w.save(lines(), Object.assign({ replaces: 'cp1', reason: 'again' }, no)).error === 'day_same_total', 'a correction is asked too, not refused for being itself');

  // both of them on one day: every line goes up once
  w = own(world());
  w.save([w.sell('C1', 3)], {}, w.t.bm1); eq(w.save([w.sell('SL1', 2), w.sell('C2', 1)]).created, 2, 'the area manager fills in what the branch left out');
  w.old(Object.assign({ action: 'createDailyEntry', token: w.t.dr, submissionId: 'x1' }, w.sell('C1', 1), { date: w.today }));
  var open = w.live().map(function (e) { return e.id; }), took = {}; function take(x) { (x && x.ok ? x.handoffs || [x.handoff] : []).forEach(function (q) { q.sourceEntryIds.forEach(function (i) { took[i] = (took[i] || 0) + 1; }); }); return x; }
  eq(take(up(w)).handoff.amount, 300, 'the branch sends its car'); eq(take(send(w)).handoffs[0].amount, 300, 'the area manager the rest'); eq(take(w.call({ action: 'createHandoff', token: w.t.dr, kind: 'car_to_location', carId: 'C1' })).handoff.amount, 100, 'the driver their own');
  check(open.length === 4 && open.every(function (i) { return took[i] === 1; }), 'every open line went up exactly once');

  // corrected and cancelled before sending
  w = own(world()); w.save([w.sell('SL1', 2), w.sell('C1', 3)], { sid: 'one' }, w.t.bm1);
  eq(w.save([w.sell('SL1', 2), w.sell('C1', 5)], { sid: 'two', replaces: 'one' }, w.t.bm1).error, 'reason_required', 'a correction says why');
  eq(w.save([w.sell('SL1', 2), w.sell('C1', 5)], { sid: 'two', replaces: 'one', reason: 'typo' }, w.t.bm1).created, 2, 'then replaces the day'); eq(w.live().reduce(function (s, e) { return s + e.cashSales; }, 0), 700, 'one version counts');
  check(w.call({ action: 'voidEntries', token: w.t.bm1, ids: w.live().map(function (e) { return e.id; }), reason: 'wrong day' }).ok, 'cancelled'); eq(up(w).error, 'no_entries', 'nothing left to send');
  // switched off again: what is saved still goes up
  w = own(world()); w.save([w.sell('C1', 3)], {}, w.t.bm1); w.call({ action: 'adminSetConfig', token: w.t.adm, data: { branchDayStores: false } }); eq(up(w).ok && up(w).error, 'no_entries', 'switched off, a saved day is still handed over once');
})();

console.log('--- two steps: submit, then confirm ---');
(function () {
  var w = world('2026-01-01'), n0 = function () { return w.c.readSheet(w.S.ENTRIES).filter(function (e) { return !e.voided; }).length; };
  var day = function () { return [w.sell('SL1', 4), w.sell('C1', 3)]; }, base = n0();
  var r = w.save(day(), { confirmedNet: null }); eq(r.error, 'confirm_required', 'not confirmed: refused'); eq(n0(), base, 'and nothing saved');
  eq(w.save(day(), { confirmedNet: '' }).error, 'confirm_required', 'an empty confirmation is none'); eq(w.save(day(), { confirmedNet: 'x' }).error, 'confirm_required', 'nor is a word');
  r = w.save(day(), { confirmedNet: 699.98 }); eq(r.error, 'confirm_changed', 'another figure: refused'); eq(n0(), base, 'and nothing saved');
  r = w.save(day(), { confirmedNet: 700, sid: 'two1' }); check(r.ok, 'the figure confirmed is saved ' + (r.error || '')); var e0 = w.c.readSheet(w.S.ENTRIES).filter(function (e) { return e.submissionId === 'two1'; });
  eq(e0.filter(function (e) { return e.confirmedNet === 700 && e.confirmedAt; }).length, 1, 'the confirmation is kept with the day'); eq(n0(), base + 2, 'both lines are in');
  r = w.save(day(), { confirmedNet: 700, sid: 'two1' }); check(r.ok && r.already, 'the same save sent again is not a second day'); eq(n0(), base + 2, 'still two lines');
  r = w.save([w.sell('SL1', 5), w.sell('C1', 3)], { replaces: 'two1', reason: 'count', confirmedNet: 1 }); eq(r.error, 'confirm_changed', 'a correction is confirmed too'); eq(n0(), base + 2, 'and the first day still stands');
  r = w.save([w.sell('SL1', 5), w.sell('C1', 3)], { replaces: 'two1', reason: 'count', confirmedNet: 800 }); check(r.ok, 'the correction, confirmed ' + (r.error || '')); eq(n0(), base + 2, 'takes the place of the first');
  r = w.save([w.sell('C2', 9)], { dryRun: true, confirmedNet: null }); check(r.ok && r.dryRun, 'looking at the figures needs no confirmation');
})();

console.log('--- a day entered late is not named as missing ---');
(function () {
  var w = world('2026-01-01'), c = w.c, y = c.yesterdayRiyadh_(), miss = function () { c.resetExecMemo_(); return c.missingEntryRows_(y).some(function (r) { return r.locationId === 'L1'; }); };
  w.d = y; check(miss(), 'nothing entered yesterday: named'); check(miss(), 'and kept');
  var s = w.save([w.sell('SL1', 4), w.sell('C1', 3)]); check(s.ok, 'entered the next morning ' + (s.error || '')); check(!miss(), 'no longer named, at once');
  var ids = c.readSheet(w.S.ENTRIES).filter(function (e) { return e.submissionId === s.sid; }).map(function (e) { return e.id; });
  var v = w.call({ action: 'voidEntries', token: w.t.am, ids: ids, reason: 'x' }); check(v.ok, 'cancelled ' + (v.error || '')); check(miss(), 'cancelled: named again');
})();

console.log('--- a receipt that reads another amount: how much is said ---');
(function () {
  var w = world(), c = w.c, g = function (a, r, st) { return c.receiptGap_({ amount: a, receiptCheck: r === undefined ? null : { status: st || 'mismatch', readAmount: r } }); };
  eq(g(43690, 47485), 3795, 'the receipt is higher'); eq(g(47485, 43690), -3795, 'and lower'); eq(g(100.1, 100.2), 0.1, 'to the cent'); eq(g(100, 100), null, 'the same amount: none'); eq(g(100, null, 'unread'), null, 'nothing read: none, never a guess'); eq(g(100), null, 'no check'); eq(g(100, 90, 'skipped'), null, 'a skipped check');
  var dg = { kind: 'deposit', status: 'completed', fromUserId: 'col', amount: 43690, txNo: 'DEP-T', createdAt: new Date().toISOString(), receiptFlag: true, receiptCheck: { status: 'mismatch', readAmount: 47485, amountOk: false, referenceOk: true }, acct: { status: 'pending', userIds: [] } };
  var sent = null, old = c.sendMail_; c.sendMail_ = function (to, sub, text, html) { sent = text + (typeof html === 'string' ? html : JSON.stringify(html || '')); }; c.nmHandoffMail_({ id: 'adm', role: 'admin', email: 'a@x.test', active: true, language: 'en', languageChosen: true }, 'receipt_mismatch', dg, { by: 'col' }); c.sendMail_ = old;
  check(!sent || /47,485/.test(sent) && /3,795/.test(sent), 'the email says both amounts and the difference'); check(!!sent, 'the email was made');
})();

console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
