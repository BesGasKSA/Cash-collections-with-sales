/**
 * The same branch day entered the old way (everything on the store) and the new way (store and each car):
 * every report must give the same figures for the branch. Made-up data only. Run: node tests/branch-compare.js
 */
var harness = require('./stub-harness'), fs = require('fs'), path = require('path'), vm = require('vm'), pass = 0, fail = 0, table = [];
function check(c, l) { if (c) pass++; else { fail++; console.log('FAIL: ' + l); } }
function eq(a, b, l) { check(a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.006), l + ' (old ' + JSON.stringify(a) + ', new ' + JSON.stringify(b) + ')'); }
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
  w.photo = function () { return w.call({ action: 'uploadEntryPhoto', token: w.t.am, fileBase64: Buffer.from('x').toString('base64'), fileName: 'a.jpg', fileMime: 'image/jpeg' }).fileId; };
  return w;
}
var OLD = '2026-06-10', NEW = '2026-06-20', w = world('2026-06-15'), c = w.c, S = w.S;
c.writeRow(S.EXPENSE_ITEMS, { id: 'X', name: 'fuel', active: true });
c.writeRow(S.PRODUCTS, Object.assign({}, c.readSheet(S.PRODUCTS).filter(function (p) { return p.id === 'G'; })[0], { unitCost: 60 }));
c.writeRow(S.PRODUCTS, Object.assign({}, c.readSheet(S.PRODUCTS).filter(function (p) { return p.id === 'K'; })[0], { unitCost: 20 }));
// the opening stock: 60 full and 20 empty of the exchange cylinder, 50 of the unit item
c.writeRow(S.PRODUCTS, Object.assign({}, c.readSheet(S.PRODUCTS).filter(function (p) { return p.id === 'G'; })[0], { cylinder: true, emptyCost: 100 }));
c.resetExecMemo_();
[['G', 'full', 60], ['G', 'empty', 20], ['K', '', 50]].forEach(function (o) { var r = w.call({ action: 'addInventoryMove', token: w.t.adm, locationId: 'L1', productId: o[0], state: o[1] || undefined, kind: 'opening', qty: o[2], date: '2026-06-09' }); if (!r.ok) console.log('opening', o[0], r.error); });
c.resetExecMemo_();
function row(d, src, x) { return Object.assign({ date: d, sourceType: src[0] === 'S' ? 'store' : 'car', sourceId: src }, x); }
function sell(d, src, p, q, pr, x) { return row(d, src, Object.assign({ productId: p, qty: q, unitPrice: pr, cashSales: q * pr }, x || {})); }
function tail(d, where) { return [
  row(d, where.credit, { creditSales: 300, creditCustomerId: 'CU', creditItems: [{ productId: 'G', qty: 3, unitPrice: 100 }] }),
  row(d, 'SL1', { expenseAmount: 45.5, expenseItemId: 'X', expenseReason: 'fuel' })]; }
function card(d, src, pos, a, ref) { return row(d, src, { directDepositAmount: a, directDepositPosId: pos, directDepositRef: ref, directDepositPhotoId: w.photo() }); }
// old: the whole branch on the store, one line a product
var oldRows = [sell(OLD, 'SL1', 'G', 30, 100, { channelQtys: { SQ: 4 } }), sell(OLD, 'SL1', 'K', 9, 50)].concat(tail(OLD, { credit: 'SL1' }), [card(OLD, 'SL1', 'PS', 700, 'r1')]);
// new: the same units and money spread over the store and two cars
var newRows = [sell(NEW, 'SL1', 'G', 10, 100), sell(NEW, 'SL1', 'K', 4, 50), sell(NEW, 'C1', 'G', 12, 100, { channelQtys: { SQ: 4 } }), sell(NEW, 'C1', 'K', 5, 50), sell(NEW, 'C2', 'G', 8, 100)]
  .concat(tail(NEW, { credit: 'C2' }), [card(NEW, 'SL1', 'PS', 400, 'n1'), card(NEW, 'C1', 'P1', 300, 'n2')]);
oldRows.forEach(function (r) { r.submissionId = 'old1'; });
function hand() { var r = w.call({ action: 'createHandoff', token: w.t.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' }); if (!r.ok) { console.log('handover', r.error); return {}; } return r.handoffs[0]; }
var a = w.call({ action: 'importDailyEntries', token: w.t.am, rows: oldRows, sameDayOk: true, nightOk: true }), h0 = hand(), b = w.save(newRows), h1 = hand();
eq(a.created, oldRows.length, 'the old day is saved'); eq(b.created, newRows.length, 'the new day is saved' + JSON.stringify(b.results || b.error || ''));
if (a.created !== oldRows.length) console.log(JSON.stringify(a));
function two(what, o, n) { table.push([what, o, n]); eq(o, n, what); }
function both(p, f) { return [OLD, NEW].map(function (d) { var r = w.call(Object.assign({ token: w.t.adm, dateFrom: d, dateTo: d }, p)); if (!r.ok) console.log(p.action, r.error); return f ? f(r) : r; }); }

console.log('--- sales report ---');
['adm', 'am', 'dep'].forEach(function (u) {
  var r = [OLD, NEW].map(function (d) { return w.call({ action: 'getSalesReport', token: w.t[u], dateFrom: d, dateTo: d, locationId: 'L1' }); });
  eq(r[0].byLocation.length, 1, u + ': one branch row'); eq(r[1].byLocation.length, 1, u + ': still one branch row');
  var x = r[0].byLocation[0].totals, y = r[1].byLocation[0].totals;
  Object.keys(x).forEach(function (k) { if (typeof x[k] === 'number' && !/^(store|car|pos)Cash$/.test(k)) { if (u === 'adm') two('sales report, ' + k, x[k], y[k]); else eq(x[k], y[k], u + ' ' + k); } });
  eq(x.storeCash + x.carCash + x.posCash, y.storeCash + y.carCash + y.posCash, u + ': store and cars together');
  r[0].byProduct.filter(function (p) { return p.productId; }).forEach(function (p) { var q = r[1].byProduct.filter(function (z) { return z.productId === p.productId; })[0] || {}; if (u === 'adm') { two('units of ' + p.name, p.units, q.units); two('sales of ' + p.name, p.total, q.total); } else eq(p.units, q.units, u + ' units'); });
  ['creditSales', 'qty', 'count'].forEach(function (k) { eq(r[0].byCustomer[0][k], r[1].byCustomer[0][k], u + ': customer ' + k); });
  eq(r[0].byDate[0].total, r[1].byDate[0].total, u + ': the day on the chart');
  ['gross', 'net', 'deposited', 'notHanded', 'direct', 'card'].forEach(function (k) { if (r[0].cohort && typeof r[0].cohort[k] === 'number') eq(r[0].cohort[k], r[1].cohort[k], u + ': key figure ' + k); });
});
console.log('--- dashboard, its comparison, profit ---');
var cmp = w.call({ action: 'dashboardComparison', token: w.t.adm, dateFrom: NEW, dateTo: NEW });
if (cmp.error) cmp = c.actionDashboardComparison_({ dateFrom: '2026-06-16', dateTo: '2026-06-25' }, { id: 'adm', role: 'admin' });
if (cmp.period.previous.from <= OLD && cmp.period.previous.to >= OLD) { two('dashboard comparison, sales', cmp.previous.gross, cmp.current.gross); two('dashboard comparison, net cash', cmp.previous.netCashOwed, cmp.current.netCashOwed); } else {
  cmp = c.actionDashboardComparison_({ dateFrom: '2026-06-16', dateTo: '2026-06-25' }, { id: 'adm', role: 'admin' }); two('dashboard comparison, sales', cmp.previous.gross, cmp.current.gross); two('dashboard comparison, net cash', cmp.previous.netCashOwed, cmp.current.netCashOwed); }
var pr = both({ action: 'getProfitReport', basis: 'sales' }), N = pr.map(function (r) { return (r.nodes || []).filter(function (n) { return n.key === 'location:L1' || n.id === 'location:L1' || /location:L1$/.test(n.key || n.id || ''); })[0]; });
check(N[0] && N[1], 'profit: the branch is on both');
if (N[0] && N[1]) Object.keys(N[0].T).forEach(function (k) { if (typeof N[0].T[k] === 'number' && !/^(est|store|car|pos)/.test(k)) two('profit, ' + k, N[0].T[k], N[1].T[k]); });
console.log('--- profit with costs, shared three ways ---');
c.writeRow(S.COST_TYPES, { id: 'T1', name: 'rent', group: 'premises', nature: 'fixed', active: true });
[['car', 'C1', 900], ['car', 'C2', 600], ['store', 'SL1', 1200], ['location', 'L1', 1500], ['company', 'company', 9000]].forEach(function (l, i) { c.writeRow(S.COST_LINES, { id: 'cl' + i, centreType: l[0], centreId: l[1], typeId: 'T1', amount: l[2], fromMonth: '2026-06', toMonth: null }); });
c.resetExecMemo_();
['sales', 'qty', 'equal'].forEach(function (bs) { var q = both({ action: 'getProfitReport', basis: bs }).map(function (r) { return r.nodes.filter(function (n) { return n.key === 'location:L1'; })[0].T; });
  check(q[0].fixed > 0 && q[0].ovhLocation > 0 && q[0].ovhCompany > 0, bs + ': costs are really there'); ['fixed', 'ovhLocation', 'ovhCompany', 'ovh', 'profit'].forEach(function (k) { two('profit shared by ' + bs + ', ' + k, q[0][k], q[1][k]); }); });
console.log('--- purchased against sold ---');
(function () { var P = {}; c.readSheet(S.PRODUCTS).forEach(function (p) { P[p.id] = p; }); var sum = function (d) { var m = {}; c.readSheet(S.ENTRIES).forEach(function (e) { if (e.voided || e.locationId !== 'L1') return; var s = c.pvsSaleOf_(e, d, d, P); if (s && s.ok === 'qty') m[e.productId] = (m[e.productId] || 0) + s.q; }); return m; }, o = sum(OLD), n = sum(NEW); check(Object.keys(o).length > 0, 'units are really there'); Object.keys(Object.assign({}, o, n)).forEach(function (k) { two('purchased vs sold, units of ' + k, o[k], n[k]); }); })();
console.log('--- collections ---');
two('request to the collector', h0.amount, h1.amount); eq(h0.handoffDate, OLD, 'old request day'); eq(h1.handoffDate, NEW, 'new request day');
['collectionsData', 'getCollectionReports', 'collectionReports'].forEach(function (act) { var r = w.call({ action: act, token: w.t.adm }); if (!r.ok || !r.requests) return; var o = r.requests.filter(function (q) { return q.id === h0.id; })[0], n = r.requests.filter(function (q) { return q.id === h1.id; })[0];
  check(o && n, act + ': both requests listed'); if (!o || !n) return; eq(o.amount, n.amount, act + ' amount'); eq(o.locationId, n.locationId, act + ' branch'); if (o.rp && o.rp.mix) Object.keys(o.rp.mix).forEach(function (k) { two('collection report, ' + k, o.rp.mix[k], n.rp.mix[k]); }); });
console.log('--- stock ---');
var inv = both({ action: 'getInventoryReport', locationId: 'L1' });
(inv[0].rows || []).forEach(function (r) { var q = (inv[1].rows || []).filter(function (z) { return z.productId === r.productId && z.state === r.state && z.locationId === r.locationId; })[0] || {}; ['sales', 'exchangeIn'].forEach(function (k) { if (r[k] != null) two('stock, ' + k + ' of ' + r.productId + (r.state ? ' ' + r.state : ''), r[k], q[k]); }); });
console.log('--- WhatsApp and the newspaper ---');
var U = { id: 'adm', role: 'admin', name: 'adm', active: true };
var wa = [OLD, NEW].map(function (d) { c.resetExecMemo_(); return c.waSalesRange_(U, d, d, { name: 'L1', locationId: 'L1' }); });
check(inv[0].rows.some(function (r) { return r.sales > 0; }), 'the stock really moved');
check(wa[0] && wa[1], 'the chatbot has both days');
if (wa[0] && wa[1]) { ['gross', 'full', 'lessT', 'plusT', 'toCollect', 'dep', 'credit', 'net'].forEach(function (k) { if (wa[0][k] != null) two('newspaper and WhatsApp, ' + k, wa[0][k], wa[1][k]); });
  eq(JSON.stringify((wa[0].products || []).map(function (p) { return [p.name, p.units]; }).sort()), JSON.stringify((wa[1].products || []).map(function (p) { return [p.name, p.units]; }).sort()), 'chatbot products');
  eq(JSON.stringify(wa[0].branches), JSON.stringify(wa[1].branches), 'chatbot branches'); }
console.log('--- the Comparison screen itself ---');
var file = process.env.DE27_CLIENT || [path.join(__dirname, '..', 'index.html'), path.join(__dirname, '..', '..', 'app-de27-cl', 'index.html')].filter(function (f) { return fs.existsSync(f) && fs.readFileSync(f, 'utf8').indexOf('function adyParts_(') >= 0; })[0];
if (!file) console.log('(no page beside the server: skipped)'); else {
  var src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  var fn = function (n) { var i = src.indexOf('\nfunction ' + n + '('); if (i < 0) throw new Error('missing ' + n); i++; var nl = src.indexOf('\n', i), one = src.slice(i, nl); if (/\}\s*$/.test(one)) { try { new vm.Script(one); return one; } catch (e) {} } return src.slice(i, src.indexOf('\n}', i) + 2); };
  var vr = function (n) { var i = src.indexOf('\nvar ' + n + ' ='); var j = src.indexOf(';\n', i); return src.slice(i, j + 2); };
  var meta = w.call({ action: 'listMeta', token: w.t.adm }), box = vm.createContext({ state: { meta: meta, lang: 'en', user: { role: 'admin' } }, console: console, Math: Math, t: function (k) { return k; } });
  ['byId', 'vatRateClient_', 'vatRateFor_', 'entryAmt_'].forEach(function (n) { vm.runInContext(fn(n), box); });
  ['EQ_PARTS_', 'CMP_M_'].forEach(function (n) { vm.runInContext(vr(n), box); });
  ['cmpCompute_', 'cmpProducts_'].forEach(function (n) { vm.runInContext(fn(n), box); });
  var ents = w.call({ action: 'getSalesReport', token: w.t.adm }).entries; box.ents = ents;
  var R = vm.runInContext("cmpCompute_(ents, [], [{from:'" + NEW + "',to:'" + NEW + "',k:0},{from:'" + OLD + "',to:'" + OLD + "',k:1}], { keyOf: function(e){ return e.locationId; } })", box);
  var n0 = R[0].G.L1, o0 = R[1].G.L1; ['sales', 'card', 'direct', 'other', 'additions', 'net'].forEach(function (k) { two('Comparison screen, ' + k, o0[k], n0[k]); });
  Object.keys(o0.parts).forEach(function (k) { eq(o0.parts[k], n0.parts[k], 'Comparison part ' + k); });
}
console.log('\n' + table.map(function (r) { return r[0] + ' | ' + r[1] + ' | ' + r[2]; }).join('\n'));
console.log(pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
