/**
 * Quantity purchased (Odoo receipts) against quantity sold (the app) (2026-12-09). A fake Odoo answers JSON-RPC;
 * no real address, database or key anywhere. Run: node tests/odoo-pvs.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }

var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), F = c._debug.urlFetch;
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
user('pAdm', 'admin'); user('pFin', 'finance'); user('pCol', 'collector'); user('pArea', 'cluster_manager');
c.writeRow(S.CLUSTERS, { id: 'pC1', name: 'Area One' });
c.writeRow(S.LOCATIONS, { id: 'pL1', name: 'Branch One', city: 'Riyadh', clusterId: 'pC1' });
c.writeRow(S.LOCATIONS, { id: 'pL2', name: 'Branch Two', city: 'Jeddah' });
c.writeRow(S.PRODUCTS, { id: 'pIron', name: 'Iron exchange', type: 'goods' });
c.writeRow(S.PRODUCTS, { id: 'pFib', name: 'Fiber exchange', type: 'goods' });
c.writeRow(S.PRODUCTS, { id: 'pDel', name: 'Delivery', type: 'services' });
c.resetExecMemo_();
var adm = tok('pAdm'), fin = tok('pFin'), col = tok('pCol'), area = tok('pArea');
check(call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30' }).error === 'odoo_not_set', 'pvs: nothing to ask before Odoo is set');
c._debug.scriptProps.ODOO_CONN = JSON.stringify({ url: 'https://odoo.example.com', db: 'acme', login: 'api@example.com', key: 'good-key' });
// warehouses 5 and 6 are both Branch One; 7 is Branch Two; 8 is not matched; Odoo products 119 and 300 are both Iron
c._debug.scriptProps.ODOO_MAP = JSON.stringify({ warehouses: { '5': 'pL1', '6': 'pL1', '7': 'pL2' }, products: { '119': 'pIron', '300': 'pIron', '121': 'pFib' } });

var LOCS = [{ id: 11, complete_name: 'WH5/Stock', warehouse_id: [5, 'Five'] }, { id: 12, complete_name: 'WH6/Stock', warehouse_id: [6, 'Six'] },
  { id: 13, complete_name: 'WH7/Stock', warehouse_id: [7, 'Seven'] }, { id: 14, complete_name: 'WH8/Stock', warehouse_id: [8, 'Musa Odd'] }, { id: 15, complete_name: 'Stock', warehouse_id: false }];
var seen = [];
function has(dom, f, op, v) { return dom.some(function (d) { return Array.isArray(d) && d[0] === f && d[1] === op && (v === undefined || JSON.stringify(d[2]) === JSON.stringify(v)); }); }
F.responder = function (url, o) {
  var b = JSON.parse(o.payload), p = b.params;
  function ok(r) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: r }) }; }
  if (p.service === 'common' && p.method === 'authenticate') return ok(p.args[2] === 'good-key' ? 7 : false);
  var model = p.args[3], m = p.args[4], args = p.args[5], kw = p.args[6] || {};
  if (model === 'stock.location' && m === 'search_read') return ok(LOCS);
  if (model === 'stock.move' && m === 'read_group') {
    var dom = args[0], gb = args[2]; seen.push(dom);
    var storable = has(dom, 'product_id.is_storable', '=', true), isRec = has(dom, 'location_id.usage', '=', 'supplier');
    if (!storable) return ok(isRec ? [{ product_id: [135, 'Water'], quantity: 89, __count: 3 }] : []);
    if (isRec) return ok([
      // the second Iron line was billed at 29 against an order price of 28.57: its stock value follows the bill
      { location_dest_id: [11, 'WH5/Stock'], product_id: [119, 'Gas Exchange Iron'], purchase_line_id: [501, 'x'], quantity: 600, value: 17142, __count: 3 },
      { location_dest_id: [11, 'WH5/Stock'], product_id: [119, 'Gas Exchange Iron'], purchase_line_id: [502, 'x'], quantity: 400, value: 11600, __count: 1 },
      { location_dest_id: [12, 'WH6/Stock'], product_id: [300, 'Iron old code'], purchase_line_id: [503, 'x'], quantity: 50, value: 1500, __count: 1 },
      { location_dest_id: [13, 'WH7/Stock'], product_id: [121, 'Gas Exchange Fiber'], purchase_line_id: [504, 'x'], quantity: 200, value: 5714, __count: 2 },
      { location_dest_id: [14, 'WH8/Stock'], product_id: [119, 'Gas Exchange Iron'], purchase_line_id: [505, 'x'], quantity: 300, value: 8571, __count: 1 },
      { location_dest_id: [15, 'Stock'], product_id: [999, 'Odd Valve'], purchase_line_id: false, quantity: 7, value: 70, __count: 1 }]);
    // a return is valued by Odoo at average cost; the amount takes its order line's price
    return ok([{ location_id: [11, 'WH5/Stock'], product_id: [119, 'Gas Exchange Iron'], purchase_line_id: [501, 'x'], quantity: 40, value: 1136.4, __count: 1 }]);
  }
  if (model === 'stock.move' && m === 'search_read') {
    var d2 = args[0], rec = has(d2, 'location_id.usage', '=', 'supplier'); seen.push(d2);
    if (rec) return ok([{ id: 1, date: '2026-11-01 20:59:59', reference: 'WH5/IN/1', origin: 'P001', quantity: 600, value: 17142, purchase_line_id: [501, 'x'], product_id: [119, 'Gas Exchange Iron'], location_id: [4, 'Vendors'], location_dest_id: [11, 'WH5/Stock'], picking_id: [70, 'WH5/IN/1'] },
      { id: 2, date: '2026-11-01 21:00:00', reference: 'WH5/IN/2', origin: 'P002', quantity: 400, value: 11600, purchase_line_id: [502, 'x'], product_id: [119, 'Gas Exchange Iron'], location_id: [4, 'Vendors'], location_dest_id: [11, 'WH5/Stock'], picking_id: [71, 'WH5/IN/2'] }]);
    return ok([{ id: 3, date: '2026-11-10 08:00:00', reference: 'WH5/RET/1', origin: 'Return of WH5/IN/1', quantity: 40, value: 1136.4, purchase_line_id: [501, 'x'], product_id: [119, 'Gas Exchange Iron'], location_id: [11, 'WH5/Stock'], location_dest_id: [4, 'Vendors'], picking_id: [72, 'WH5/RET/1'] }]);
  }
  if (model === 'purchase.order.line' && m === 'read') { var PR = { 501: 28.57, 502: 28.57, 503: 30, 504: 28.57, 505: 28.57 }; return ok(args[0].filter(function (id) { return PR[id]; }).map(function (id) { return { id: id, price_unit: PR[id], order_id: [1, 'P001'] }; })); }
  if (model === 'stock.picking' && m === 'read') return ok(args[0].map(function (id) { return { id: id, partner_id: [3, 'Gas Plant Co'] }; }));
  return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'x', data: { message: 'unknown ' + model + '.' + m } } }) };
};

// the app: Iron at Branch One 300 + 250 (card) = 550, credit is inside its line; a voided line, a line outside the
// period, a service, a product line with no qty and an amount-only day
c.writeRow(S.ENTRIES, { id: 'pe1', date: '2026-11-01', locationId: 'pL1', productId: 'pIron', qty: 300, cashSales: 3000, creditSales: 500, creditItems: [{ productId: 'pIron', qty: 50 }] });
c.writeRow(S.ENTRIES, { id: 'pe2', date: '2026-11-30', locationId: 'pL1', productId: 'pIron', qty: 250, posSales: 2500 });
c.writeRow(S.ENTRIES, { id: 'pe3', date: '2026-11-05', locationId: 'pL1', productId: 'pIron', qty: 99, cashSales: 990, voided: true });
c.writeRow(S.ENTRIES, { id: 'pe4', date: '2026-12-01', locationId: 'pL1', productId: 'pIron', qty: 77, cashSales: 770 });
c.writeRow(S.ENTRIES, { id: 'pe5', date: '2026-11-02', locationId: 'pL1', productId: 'pDel', qty: 10, cashSales: 100 });
c.writeRow(S.ENTRIES, { id: 'pe6', date: '2026-11-02', locationId: 'pL2', productId: 'pFib', cashSales: 400 });
c.writeRow(S.ENTRIES, { id: 'pe7', date: '2026-11-03', locationId: 'pL2', cashSales: 900 });
c.writeRow(S.ENTRIES, { id: 'pe8', date: '2026-11-03', locationId: 'pL2', productId: 'pFib', qty: 180, cashSales: 1800, batchId: 'bX', consumedBy: 'bX' });
c.resetExecMemo_();

console.log('--- who may open it ---');
check(call({ action: 'odooPurchVsSold', token: col, dateFrom: '2026-11-01', dateTo: '2026-11-30' }).error === 'forbidden', 'pvs: a collector cannot open it');
check(call({ action: 'odooPurchVsSold', token: area, dateFrom: '2026-11-01', dateTo: '2026-11-30' }).error === 'forbidden', 'pvs: an area manager cannot open it');
check(call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-30', dateTo: '2026-11-01' }).error === 'invalid_period', 'pvs: a reversed period is refused');
check(call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2025-01-01', dateTo: '2026-11-30' }).error === 'period_too_long', 'pvs: more than 400 days is refused');

console.log('--- the figures ---');
var r = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30' });
check(r.ok, 'pvs: answers (' + (r.error || '') + ' ' + (r.detail || '') + ')');
check(r.ok && r.utc.from === '2026-10-31 21:00:00' && r.utc.to === '2026-11-30 20:59:59', 'pvs: Riyadh days asked as UTC times (' + JSON.stringify(r.utc) + ')');
check(seen.length && seen.every(function (d) { return has(d, 'state', '=', 'done'); }), 'pvs: only done moves are asked for (cancelled and waiting orders never count)');
var b1 = r.ok && r.branches.filter(function (x) { return x.key === 'pL1'; })[0];
check(b1 && b1.purchased === 1050 && b1.returned === 40 && b1.net === 1010 && b1.sold === 550 && b1.diff === 460, 'pvs: two warehouses of one branch add up, the return comes off, sold 300 + 250 (' + JSON.stringify(b1) + ')');
var c1 = r.ok && r.cells.filter(function (x) { return x.b === 'pL1' && x.p === 'pIron'; })[0];
check(c1 && c1.net === 1010 && c1.sold === 550 && c1.receipts === 5 && c1.returns === 1, 'pvs: two Odoo products matched to one app product add up');
var b2 = r.ok && r.branches.filter(function (x) { return x.key === 'pL2'; })[0];
check(b2 && b2.net === 200 && b2.sold === 180 && b2.noQtyLines === 1 && b2.noQtyAmount === 400, 'pvs: a batch still with the deputy counts; a product line with no qty is apart, never 0 (' + JSON.stringify(b2) + ')');
check(r.ok && r.unmatchedBranches.length === 2 && r.unmatchedBranches.some(function (x) { return x.key === 'odoo:w8' && x.name === 'Musa Odd' && x.net === 300; }) && r.unmatchedBranches.some(function (x) { return x.key === 'odoo:l15' && x.net === 7; }),
  'pvs: an unmatched warehouse and a location with no warehouse keep their own lines (' + JSON.stringify(r.unmatchedBranches) + ')');
check(r.ok && r.unmatchedProducts.length === 1 && r.unmatchedProducts[0].name === 'Odd Valve', 'pvs: an unmatched product is listed, not dropped');
check(r.ok && r.T.net === 1517 && r.T.net === r.odooAll.net && r.odooAll.purchased === 1557 && r.odooAll.returned === 40, 'pvs: with no filter the table equals everything Odoo received (' + JSON.stringify(r.T) + ' / ' + JSON.stringify(r.odooAll) + ')');
check(r.ok && r.T.sold === 730 && r.app.amountOnlyLines === 1 && r.app.amountOnlyAmount === 900 && r.app.serviceLines === 1, 'pvs: sold 550 + 180; the service and the amount-only day are counted apart');
check(r.ok && r.nonStock.length === 1 && r.nonStock[0].name === 'Water' && r.nonStock[0].qty === 89, 'pvs: products Odoo keeps no stock of are listed apart');

console.log('--- amounts ---');
var a1 = r.ok && r.branches.filter(function (x) { return x.key === 'pL1'; })[0];
check(a1 && a1.purchasedAmount === 30070 && a1.returnedAmount === 1142.8 && a1.netAmount === 28927.2, 'pvs amounts: qty x the order line price, a return at its order price (' + JSON.stringify(a1 && [a1.purchasedAmount, a1.returnedAmount, a1.netAmount]) + ')');
check(a1 && a1.stockValue === 29105.6, 'pvs amounts: Odoo stock value kept beside it (bill price, return at average cost) (' + (a1 && a1.stockValue) + ')');
check(r.ok && r.odooAll.purchasedAmount === 44425 && r.odooAll.netAmount === 43282.2 && r.odooAll.noPo === 1 && r.T.netAmount === r.odooAll.netAmount, 'pvs amounts: a receipt with no order line takes its stock value and is counted; the table equals Odoo (' + JSON.stringify(r.odooAll) + ')');
check(r.ok && Math.abs(r.cells.reduce(function (s, x) { return s + x.netAmount; }, 0) - r.T.netAmount) < 0.005, 'pvs amounts: the cells add up to the total');
var ac = r.ok && r.cells.filter(function (x) { return x.b === 'pL1' && x.p === 'pIron'; })[0];
check(ac && ac.avgUnit === Math.round(ac.netAmount / ac.net * 10000) / 10000, 'pvs amounts: average price per unit');

console.log('--- variance cost ---');
c.writeRow(S.PRODUCTS, { id: 'pIron', name: 'Iron exchange', type: 'goods', unitCost: 20 });
c.resetExecMemo_();
var rv = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30' });
var cv = rv.ok && rv.cells.filter(function (x) { return x.b === 'pL1' && x.p === 'pIron'; })[0];
check(rv.costShown && cv && cv.unitCost === 20 && cv.varCost === 9200, 'pvs: variance cost = qty difference x unit cost (' + JSON.stringify(cv) + ')');
var fv = rv.ok && rv.cells.filter(function (x) { return x.p === 'pFib'; })[0];
check(fv && fv.unitCost == null && fv.varCost == null, 'pvs: a product with no unit cost has no variance cost, never 0');
var pv = rv.ok && rv.products.filter(function (x) { return x.key === 'pIron'; })[0];
check(pv && pv.varCost === 15200 && pv.unitCost === 20, 'pvs: the product adds its branches, the unmatched warehouse too (' + JSON.stringify(pv) + ')');
check(rv.T.varCost === 15200 && rv.T.varCostMissing === 2, 'pvs: the total adds what has a cost and counts what has none (' + rv.T.varCost + ' / ' + rv.T.varCostMissing + ')');
user('pOps', 'operations_manager'); c.resetExecMemo_();
var ro = call({ action: 'odooPurchVsSold', token: tok('pOps'), dateFrom: '2026-11-01', dateTo: '2026-11-30' });
check(ro.ok && ro.costShown === false && !ro.cells.some(function (x) { return 'unitCost' in x || 'varCost' in x; }) && !('varCost' in ro.T), 'pvs: a role that may not read costs gets no costs (' + (ro.error || '') + ')');
var sumCells = r.ok && r.cells.reduce(function (s, x) { return s + x.net; }, 0);
check(r.ok && Math.abs(sumCells - r.T.net) < 0.001, 'pvs: the cells add up to the total');

console.log('--- filters ---');
var rf = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', city: 'Riyadh' });
check(rf.ok && rf.branches.length === 1 && rf.T.net === 1010 && rf.T.sold === 550 && rf.hiddenByFilter.qty === 307, 'pvs: a city filter keeps its branches; unmatched Odoo places are named as left out (' + JSON.stringify(rf.hiddenByFilter) + ')');
var rp = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', productId: 'pFib' });
check(rp.ok && rp.T.net === 200 && rp.T.sold === 180 && rp.products.length === 1, 'pvs: the product filter narrows both sides');

console.log('--- drill-down ---');
var dl = call({ action: 'odooPurchVsSoldLines', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', b: 'pL1', p: 'pIron' });
check(dl.ok && dl.odoo.length === 3 && dl.odooNet === 960 && dl.appSold === 550 && dl.app.length === 2, 'pvs lines: receipts, the return and the app lines (' + JSON.stringify(dl.error || [dl.odooNet, dl.appSold]) + ')');
check(dl.ok && dl.odoo[0].day === '2026-11-01' && dl.odoo[1].day === '2026-11-02' && dl.odoo[0].vendor === 'Gas Plant Co' && dl.odoo[2].qty === -40, 'pvs lines: a UTC time is shown on its Riyadh day; the vendor is named; a return is negative');
check(dl.ok && dl.odoo[0].unitPrice === 28.57 && dl.odoo[0].amount === 17142 && dl.odoo[1].amount === 11428 && dl.odoo[1].stockValue === 11600 && dl.odoo[2].amount === -1142.8 && dl.odooAmount === 27427.2 && dl.odooStockValue === 27605.6,
  'pvs lines: each receipt carries its order price and amount, and the stock value beside it (' + JSON.stringify(dl.ok && [dl.odooAmount, dl.odooStockValue]) + ')');
var lastSeen = seen.filter(function (d) { return has(d, 'location_id.warehouse_id', 'in'); }).pop() || [];
check(has(lastSeen, 'location_id.warehouse_id', 'in', [5, 6]) && has(lastSeen, 'product_id', 'in', [119, 300]), 'pvs lines: asks Odoo for every warehouse and product matched to the cell');
var du = call({ action: 'odooPurchVsSoldLines', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', b: 'odoo:w8', p: 'pIron' });
check(du.ok && du.app.length === 0 && has(seen[seen.length - 1], 'location_id.warehouse_id', '=', 8), 'pvs lines: an unmatched warehouse drills into Odoo only');
check(call({ action: 'odooPurchVsSoldLines', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', b: '__proto__', p: 'pIron' }).error === 'invalid_input', 'pvs lines: a crafted key is refused');
check(call({ action: 'odooPurchVsSoldLines', token: col, dateFrom: '2026-11-01', dateTo: '2026-11-30', b: 'pL1', p: 'pIron' }).error === 'forbidden', 'pvs lines: a collector cannot drill');

console.log('--- a stock location that lost its warehouse ---');
(function () {
  var base = F.responder, sentDom = null;
  F.responder = function (url, o) { var p = JSON.parse(o.payload).params;
    if (p.args[3] === 'stock.warehouse') return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: [{ id: 7, name: 'Seven', lot_stock_id: [15, 'Stock'] }, { id: 5, name: 'Five', lot_stock_id: [11, 'WH5/Stock'] }] }) };
    if (p.args[3] === 'stock.location') return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: LOCS.map(function (l) { return Object.assign({}, l); }) }) };
    if (p.args[3] === 'stock.move' && p.args[4] === 'search_read') sentDom = sentDom || p.args[5][0];
    return base(url, o); };
  var z = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30' });
  var two = (z.branches || []).filter(function (b) { return b.key === 'pL2'; })[0];
  check(z.ok && two && two.purchased === 207 && !z.branches.some(function (b) { return b.key === 'odoo:l15'; }), 'pvs: a stock location with no warehouse goes to the warehouse that names it (' + JSON.stringify(z.error || two) + ')');
  check(z.ok && z.T.net === r.T.net, 'pvs: the total does not change');
  var dz = call({ action: 'odooPurchVsSoldLines', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30', b: 'pL2', p: 'pFib' });
  check(dz.ok && sentDom && has(sentDom, 'location_dest_id', 'in', [15, 11]) && sentDom.indexOf('|') >= 0, 'pvs lines: the drill asks the same locations');
  F.responder = base;
})();

console.log('--- last purchase invoice per city ---');
(function () {
  var asked = [];
  // order lines: 1,2 Branch One (Riyadh, two warehouses), 3 Branch Two (Jeddah), 4 unmatched warehouse, 5 no receipt yet, 6 old Riyadh bill
  var DEST = { 1: [11, 'WH5/Stock'], 2: [12, 'WH6/Stock'], 3: [13, 'WH7/Stock'], 4: [14, 'WH8/Stock'], 6: [11, 'WH5/Stock'] };
  function bl(mid, date, pl, pid, q, sub) { return { move_id: [mid, 'b' + mid], invoice_date: date, partner_id: [3, 'Gas Plant Co'], product_id: [pid, pid === 119 ? 'Gas Exchange Iron' : pid === 119.5 ? '' : 'Gas Exchange Fiber'], quantity: q, price_subtotal: sub, price_total: Math.round(sub * 115) / 100, purchase_line_id: pl ? [pl, 'x'] : false }; }
  F.responder = function (url, o) {
    var p = JSON.parse(o.payload).params; function ok(r) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: r }) }; }
    if (p.service === 'common') return ok(7);
    var model = p.args[3], m = p.args[4], args = p.args[5]; asked.push([model, m, args]);
    if (model === 'stock.location') return ok(LOCS);
    if (model === 'account.move.line') return ok([bl(90, '2026-11-25', 1, 119, 100, 2857), bl(90, '2026-11-25', 2, 300, 100, 3057), bl(89, '2026-11-20', 3, 121, 70, 2450), bl(88, '2026-11-19', 4, 119, 10, 400), bl(87, '2026-11-18', 5, 119, 10, 1), bl(86, '2026-11-17', false, 119, 10, 1), bl(80, '2026-11-01', 6, 119, 10, 999)]
      .concat([{ move_id: [91, 'b91'], invoice_date: '2026-11-28', partner_id: false, product_id: [999, 'Regulator for cylinder'], quantity: 1, price_subtotal: 5, price_total: 6, purchase_line_id: [1, 'x'] }]));
    if (model === 'stock.move' && m === 'read_group') return ok([{ location_dest_id: [11, 'a'], product_id: [119, 'Gas Exchange Iron'], date: '2026-11-28 22:00:00' }, { location_dest_id: [12, 'a'], product_id: [119, 'Gas Exchange Iron'], date: '2026-11-27 08:00:00' }]);
    if (model === 'stock.move') return has(args[0], 'purchase_line_id', 'in') ? ok(Object.keys(DEST).map(function (k) { return { purchase_line_id: [Number(k), 'x'], location_dest_id: DEST[k] }; }))
      : ok([{ date: '2026-11-28 22:00:00', origin: 'P9', product_id: [119, 'Gas Exchange Iron'], location_dest_id: [11, 'WH5/Stock'], quantity: 35, price_unit: 30 }, { date: '2026-11-27 08:00:00', origin: 'P8', product_id: [119, 'Gas Exchange Iron'], location_dest_id: [12, 'WH6/Stock'], quantity: 70, price_unit: 29 }]);
    if (model === 'account.move') return ok(args[0].map(function (id) { return { id: id, name: 'bill' + id, ref: 'S-' + id }; }));
    return ok([]);
  };
  ['pIron', 'pFib'].forEach(function (id) { var x = c.readSheet(S.PRODUCTS).filter(function (y) { return y.id === id; })[0]; c.writeRow(S.PRODUCTS, Object.assign({}, x, { stockEffect: 'exchange' })); });
  c.resetExecMemo_();
  check(call({ action: 'getOdooLastCosts', token: col, dateTo: '2026-11-30' }).error === 'forbidden', 'last cost: a collector cannot read it');
  check(call({ action: 'getOdooLastCosts', token: fin, dateTo: 'x' }).error === 'invalid_period', 'last cost: a bad date is refused');
  var q = call({ action: 'getOdooLastCosts', token: fin, dateTo: '2026-11-30' });
  function at(city, p) { return (q.rows || []).filter(function (x) { return x.city === city && x.p === p; })[0] || {}; }
  var ri = at('Riyadh', 'pIron'), jd = at('Jeddah', 'pFib'), um = at('', 'pIron');
  check(q.ok && ri.inv && ri.inv.no === 'bill90' && ri.inv.ref === 'S-90' && ri.inv.qty === 200 && ri.inv.unit === 29.57 && ri.inv.unitVat === 34.01, 'last cost: the latest invoice, its lines in the city added, before and with VAT (' + JSON.stringify(q.error || ri.inv) + ')');
  check(ri.rec && ri.rec.order === 'P9' && ri.rec.day === '2026-11-29' && ri.rec.unit === 30 && ri.rec.unitVat === 34.5, 'last cost: the last receipt on its Riyadh day, with the order price (' + JSON.stringify(ri.rec) + ')');
  check(jd.inv && jd.inv.unit === 35 && jd.inv.branches.join() === 'Branch Two', 'last cost: another city has its own invoice');
  check(um.inv && um.inv.no === 'bill88', 'last cost: an unmatched warehouse keeps its own line');
  check(q.noCity === 2, 'last cost: bills with no order line or no receipt are counted, not guessed (' + q.noCity + ')');
  check((q.rows || []).every(function (x) { return x.pName.indexOf('Regulator') < 0; }), 'last cost: a regulator is not a cylinder');
  var qf = call({ action: 'getOdooLastCosts', token: fin, dateTo: '2026-11-30', city: 'Jeddah' });
  check(qf.ok && qf.rows.length === 1 && qf.rows[0].city === 'Jeddah', 'last cost: the city filter applies');
  check(asked.every(function (x) { return ['search_read', 'read_group', 'read'].indexOf(x[1]) >= 0; }), 'last cost: Odoo is only read');
})();

console.log('--- Odoo refuses ---');
F.responder = function () { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: 7 }) }; };
F.responder = function (url, o) { var p = JSON.parse(o.payload).params; if (p.service === 'common') return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: 7 }) };
  return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'x', data: { message: 'Access denied' } } }) }; };
var re = call({ action: 'odooPurchVsSold', token: fin, dateFrom: '2026-11-01', dateTo: '2026-11-30' });
check(!re.ok && re.error === 'odoo_refused', 'pvs: an Odoo refusal is reported, never a partial table');
check(c.readSheet(S.AUDIT).every(function (a) { return String(a.detail || '').indexOf('good-key') < 0; }), 'pvs: the key never reaches the audit trail');

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
