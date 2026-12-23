/**
 * Odoo connection, discovery and matching (2026-12-09). A fake Odoo answers JSON-RPC; no real address,
 * database or key anywhere. Run: node tests/odoo.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }

var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), F = c._debug.urlFetch;
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
user('oAdm', 'admin'); user('oFin', 'finance'); user('oCol', 'collector');
c.writeRow(S.LOCATIONS, { id: 'oL1', name: 'Branch One', city: 'Riyadh' });
c.writeRow(S.PRODUCTS, { id: 'oP1', name: 'Gas 11kg', type: 'goods' });
c.resetExecMemo_();
var adm = tok('oAdm'), fin = tok('oFin'), col = tok('oCol');

var calls = [];
F.responder = function (url, o) {
  var b = JSON.parse(o.payload), p = b.params; calls.push({ url: url, p: p });
  function ok(r) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: r }) }; }
  if (p.service === 'common' && p.method === 'version') return ok({ server_version: '17.0' });
  if (p.service === 'common' && p.method === 'authenticate') return ok(p.args[2] === 'good-key' ? 7 : false);
  var model = p.args[3], m = p.args[4], kw = p.args[6] || {};
  if (model === 'res.users' && m === 'read') return ok([{ id: 7, company_ids: [1, 2], company_id: [1, 'Co'] }]);
  if (model === 'res.company' && m === 'read') return ok([{ id: 1, name: 'Co' }, { id: 2, name: 'Co Two' }]);
  if (m === 'search_count') return ok(5);
  if (model === 'report.pos.order' && m === 'fields_get') return ok({ date: {}, config_id: {}, product_id: {}, product_qty: {}, price_total: {}, state: {} });
  if (model === 'pos.config' && m === 'search_read') return ok([{ id: 3, name: 'Shop A', company_id: [1, 'Co'], active: true }, { id: 4, name: 'Shop B', company_id: [1, 'Co'], active: false }]);
  if (model === 'account.move.line' && m === 'read_group' && p.args[5][0].some(function (d) { return d[0] === 'move_id.move_type'; })) {
    var dm = p.args[5][0], gb2 = p.args[5][2], mt = dm.filter(function (d) { return d[0] === 'move_id.move_type'; })[0][2];
    var A = [11, 'Branch One Riyadh'], X = [12, 'Mystery Site'];
    if (gb2[1] === 'partner_id' || gb2[1] === 'journal_id') {
      var top = gb2[1] === 'partner_id' ? [7, 'Cash Customer'] : [3, 'Sales'], low = gb2[1] === 'partner_id' ? [8, 'Other Co'] : [4, 'Misc'];
      var r1 = { analytic_account_id_main: A, __count: 9 }, r2 = { analytic_account_id_main: A, __count: 2 }, r3 = { analytic_account_id_main: X, __count: 5 };
      r1[gb2[1]] = top; r2[gb2[1]] = low; r3[gb2[1]] = low;
      return ok([r1, r2, r3]);
    }
    if (gb2[1] === 'product_id') return ok(mt === 'out_invoice'
      ? [{ analytic_account_id_main: A, product_id: [9, 'Gas Refill'], price_total: 1000, quantity: 50 }, { analytic_account_id_main: X, product_id: [9, 'Gas Refill'], price_total: 300, quantity: 15 }, { analytic_account_id_main: A, product_id: [77, 'Odd Item'], price_total: 40, quantity: 2 }]
      : [{ analytic_account_id_main: A, product_id: [9, 'Gas Refill'], price_total: 100, quantity: 5 }]);
    return ok(mt === 'out_invoice'
      ? [{ analytic_account_id_main: A, 'date:day': '01 Dec 2026', __range: { 'date:day': { from: '2026-12-01', to: '2026-12-02' } }, price_total: 600, quantity: 30 },
         { analytic_account_id_main: A, 'date:day': '02 Dec 2026', __range: { 'date:day': { from: '2026-12-02', to: '2026-12-03' } }, price_total: 440, quantity: 22 },
         { analytic_account_id_main: X, 'date:day': '02 Dec 2026', __range: { 'date:day': { from: '2026-12-02', to: '2026-12-03' } }, price_total: 300, quantity: 15 }]
      : [{ analytic_account_id_main: A, 'date:day': '02 Dec 2026', __range: { 'date:day': { from: '2026-12-02', to: '2026-12-03' } }, price_total: 100, quantity: 5 }]);
  }
  if (m === 'read_group') {
    check(kw.context && kw.context.tz === 'Asia/Riyadh' && String(kw.context.allowed_company_ids) === '1,2', 'odoo: grouping asks for Riyadh days in every company');
    var gb = p.args[5][2][0], row = { amount_total: 1234.5, price_subtotal_incl: 1234.5, amount_total_signed: 1234.5, qty: 40, product_uom_qty: 40, __count: 12 };
    row[gb] = gb === 'config_id' ? [3, 'Shop A'] : gb === 'product_id' ? [9, 'Gas Refill'] : [1, 'Group'];
    return ok([row]);
  }
  if (model === 'stock.warehouse') return ok([{ id: 5, name: 'WH Riyadh', code: 'RYD', company_id: [2, 'Co Two'], lot_stock_id: [11, 'RYD/Stock'] }]);
  if (model === 'stock.location') return ok([{ id: 11, complete_name: 'RYD/Stock' }]);
  return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'Odoo Server Error', data: { message: 'unknown ' + model + '.' + m } } }) };
};

console.log('--- who may set it ---');
check(call({ action: 'adminSetOdooConfig', token: fin, data: { url: 'https://x.example.com', db: 'd', login: 'l', key: 'k' } }).error === 'forbidden', 'odoo: finance cannot set the connection');
check(call({ action: 'adminGetOdooConfig', token: col }).error === 'forbidden', 'odoo: a collector cannot read it');
check(call({ action: 'adminTestOdoo', token: adm }).error === 'odoo_not_set', 'odoo: nothing to test before it is set');

console.log('--- address checks ---');
['http://odoo.example.com', 'https://10.0.0.5', 'https://localhost', 'https://odoo', 'ftp://odoo.example.com', 'https://a.internal'].forEach(function (u) {
  check(call({ action: 'adminSetOdooConfig', token: adm, data: { url: u, db: 'd', login: 'l', key: 'k' } }).error === 'invalid_odoo_url', 'odoo: refuses ' + u);
});
check(call({ action: 'adminSetOdooConfig', token: adm, data: { url: 'https://odoo.example.com', db: 'bad db!', login: 'l', key: 'k' } }).error === 'invalid_odoo_db', 'odoo: refuses a malformed database name');
check(call({ action: 'adminSetOdooConfig', token: adm, data: { url: 'https://odoo.example.com', db: 'd', login: 'l' } }).error === 'invalid_odoo_key', 'odoo: a first save needs the key');

console.log('--- saved, never returned ---');
var s1 = call({ action: 'adminSetOdooConfig', token: adm, data: { url: 'https://odoo.example.com/odoo/action-1', db: 'acme-prod', login: 'api@example.com', key: 'bad-key' } });
check(s1.ok && s1.url === 'https://odoo.example.com' && s1.keySet === true && JSON.stringify(s1).indexOf('bad-key') < 0, 'odoo: saved with a clean address, the key never comes back');
var t1 = call({ action: 'adminTestOdoo', token: adm });
check(t1.ok && t1.testOk === false && t1.testError === 'odoo_login_failed' && t1.version === '17.0', 'odoo: a wrong key fails the test, the version is still read (' + t1.testError + ')');
var s2 = call({ action: 'adminSetOdooConfig', token: adm, data: { url: 'https://odoo.example.com', db: 'acme-prod', login: 'api@example.com', key: 'good-key' } });
var s3 = call({ action: 'adminSetOdooConfig', token: adm, data: { url: 'https://odoo.example.com', db: 'acme-prod', login: 'api@example.com', key: '' } });
check(s2.ok && s3.ok && JSON.parse(c._debug.scriptProps.ODOO_CONN).key === 'good-key', 'odoo: a blank key keeps the saved one');
var t2 = call({ action: 'adminTestOdoo', token: adm });
check(t2.ok && t2.testOk === true, 'odoo: the right key passes the test');
check(c.readSheet(S.AUDIT).every(function (a) { return String(a.detail || '').indexOf('good-key') < 0; }), 'odoo: the key is never written to the audit trail');

console.log('--- discovery and matching ---');
var dv = call({ action: 'adminDiscoverOdoo', token: adm });
check(dv.ok && dv.discovery.shops.length === 2 && dv.discovery.shops[0].amount === 1234.5 && dv.discovery.shops[0].lines === 12 && dv.discovery.shops[1].amount === 0,
  'odoo: shops come with a year of sales (' + (dv.error || '') + ' ' + (dv.detail || '') + ')');
check(dv.ok && dv.discovery.products[0].name === 'Gas Refill' && dv.discovery.missing.length === 0 && dv.discovery.warehouses.length === 1 && dv.discovery.sources.movesByLocation[0].amount === 40 && dv.discovery.companies.length === 2 && dv.discovery.sources.invoices === 5, 'odoo: products sold, and the missing report fields named');
check(JSON.stringify(dv).indexOf('good-key') < 0, 'odoo: discovery carries no key');
check(call({ action: 'adminGetOdooMap', token: fin }).discovery.shops.length === 2, 'odoo: finance reads the matching screen');
check(call({ action: 'adminSaveOdooMap', token: adm, data: { shops: { '3': 'nope' } } }).error === 'invalid_input', 'odoo: a branch that does not exist is refused');
var crafted = call({ action: 'adminSaveOdooMap', token: adm, data: { shops: JSON.parse('{"__proto__":"oL1","constructor":"oL1"}') } });
check(!crafted.ok || (Object.keys(crafted.map.shops).length === 0 && Object.getPrototypeOf(crafted.map.shops) === Object.prototype), 'odoo: a crafted key is never stored');
var mp = call({ action: 'adminSaveOdooMap', token: adm, data: { shops: { '3': 'oL1' }, products: { '9': 'oP1' } } });
check(mp.ok && mp.map.shops['3'] === 'oL1' && mp.map.products['9'] === 'oP1', 'odoo: shop and product matched');
var mw = call({ action: 'adminSaveOdooMap', token: adm, data: { warehouses: { '5': 'oL1' } } });
check(mw.ok && mw.map.warehouses['5'] === 'oL1' && mw.map.shops['3'] === 'oL1', 'odoo: an Odoo warehouse is matched to a branch, the shop match stays');
check(dv.ok && dv.discovery.probe && dv.discovery.probe.invoice, 'odoo: discovery says which invoice fields could carry the branch');
var mp2 = call({ action: 'adminSaveOdooMap', token: adm, data: { shops: { '3': '' } } });
check(mp2.ok && !mp2.map.shops['3'] && mp2.map.products['9'] === 'oP1', 'odoo: a match is taken off, the others stay');
check(call({ action: 'adminSaveOdooMap', token: fin, data: { shops: { '3': 'oL1' } } }).error === 'forbidden', 'odoo: finance cannot change the matching');

console.log('--- the variance engine ---');
c.writeRow(S.ENTRIES, { id: 'oe1', date: '2026-12-01', locationId: 'oL1', sourceType: 'store', sourceId: 's', productId: 'oP1', qty: 30, cashSales: 600 });
c.writeRow(S.ENTRIES, { id: 'oe2', date: '2026-12-02', locationId: 'oL1', sourceType: 'store', sourceId: 's', productId: 'oP1', qty: 10, cashSales: 200, posSales: 50 });
c.writeRow(S.ENTRIES, { id: 'oe3', date: '2026-12-02', locationId: 'oL1', sourceType: 'store', sourceId: 's', cashSales: 70 });
c.writeRow(S.ENTRIES, { id: 'oe4', date: '2026-12-02', locationId: 'oL1', sourceType: 'store', sourceId: 's', productId: 'oP1', qty: 9, cashSales: 999, voided: true });
c.resetExecMemo_();
check(call({ action: 'odooVariance', token: col, dateFrom: '2026-12-01', dateTo: '2026-12-02' }).error === 'forbidden', 'variance: a collector cannot open it');
check(call({ action: 'odooVariance', token: fin, dateFrom: '2026-12-05', dateTo: '2026-12-01' }).error === 'invalid_period', 'variance: a reversed period is refused');
var v = call({ action: 'odooVariance', token: fin, dateFrom: '2026-12-01', dateTo: '2026-12-02' });
check(v.ok && v.T.odoo === 1240 && v.T.app === 920 && v.T.diff === -320, 'variance: Odoo 1,000 + 300 + 40 - 100 refund = 1,240; app 600 + 250 + 70 = 920, voided left out (' + JSON.stringify(v.T || v) + ')');
var R = v.ok && v.odooRef;
check(R && R.use.oL1 && R.use.oL1.partner.id === 7 && R.use.oL1.journal.id === 3 && R.use['*'].partner.id === 7, 'variance: each branch carries the customer and journal its Odoo invoices use most (' + JSON.stringify(R && R.use) + ')');
check(R && R.products.oP1 && R.products.oP1.id === 9 && R.branches.oL1 && R.branches.oL1[0].id === 11, 'variance: the Odoo product and analytic account behind each line come back for the drafts');
var b1 = v.ok && v.branches.filter(function (x) { return x.key === 'oL1'; })[0], bx = v.ok && v.branches.filter(function (x) { return !x.matched; })[0];
check(b1 && b1.odoo === 940 && b1.app === 920 && b1.diff === -20, 'variance: the analytic account matched its branch by name (' + JSON.stringify(b1) + ')');
check(bx && bx.name === 'Mystery Site' && bx.odoo === 300 && v.unmatched.length === 1, 'variance: an Odoo branch with no match keeps its own line, so the totals add up');
var p1 = v.ok && v.products.filter(function (x) { return x.key === 'oP1'; })[0];
check(p1 && p1.odooQty === 60 && p1.appQty === 40 && p1.odoo === 1200 && p1.app === 850, 'variance: quantity by product, refund taken off (' + JSON.stringify(p1) + ')');
check(v.ok && v.products.some(function (x) { return x.noProduct && x.app === 70 && x.appNoQty === 70; }), 'variance: an amount-only day has no quantity, and says so');
var d2 = v.ok && v.days.filter(function (x) { return x.key === '2026-12-02'; })[0];
check(d2 && d2.odoo === 640 && d2.app === 320, 'variance: by day in Riyadh days (' + JSON.stringify(d2) + ')');
check(v.ok && v.flags.some(function (f) { return f.kind === 'missing_app' && f.bName === 'Mystery Site'; }), 'variance: Odoo sales with nothing in the app are flagged');
check(v.ok && v.costShown === true && !v.cells.some(function (x) { return 'varCost' in x; }), 'variance: no unit cost in the app, no variance cost (never 0)');
c.writeRow(S.PRODUCTS, { id: 'oP1', name: 'Gas 11kg', type: 'goods', unitCost: 15 }); c.resetExecMemo_();
var vc = call({ action: 'odooVariance', token: fin, dateFrom: '2026-12-01', dateTo: '2026-12-02' });
var cc = vc.ok && vc.cells.filter(function (x) { return x.b === 'oL1' && x.p === 'oP1'; })[0];
check(cc && cc.unitCost === 15 && cc.varCost === Math.round(cc.qtyDiff * 15 * 100) / 100 && cc.varCost !== 0, 'variance: variance cost = qty difference x unit cost (' + JSON.stringify(cc) + ')');
user('oOps', 'operations_manager'); c.resetExecMemo_();
var vo = call({ action: 'odooVariance', token: tok('oOps'), dateFrom: '2026-12-01', dateTo: '2026-12-02' });
check(vo.ok && vo.costShown === false && !vo.cells.some(function (x) { return 'unitCost' in x; }), 'variance: a role that may not read costs gets none (' + (vo.error || '') + ')');
var vp = call({ action: 'odooVariance', token: fin, dateFrom: '2026-12-01', dateTo: '2026-12-02', locationId: 'oL1' });
check(vp.ok && vp.T.odoo === 940 && vp.branches.length === 1, 'variance: the branch filter narrows both sides');
var kd = call({ action: 'adminSaveOdooMap', token: adm, data: { kinds: { analytics: { '12': 'car' }, shops: { '3': 'store' } } } });
check(kd.ok && kd.map.kinds.analytics['12'] === 'car' && kd.map.kinds.shops['3'] === 'store' && kd.map.products['9'] === 'oP1', 'odoo type: saved by hand, the matches stay');
check(call({ action: 'adminSaveOdooMap', token: adm, data: { kinds: { analytics: { '12': 'truck' } } } }).error === 'invalid_input', 'odoo type: only car, store or other');
check(call({ action: 'adminSaveOdooMap', token: adm, data: { kinds: { warehouses: { '5': 'other' } } } }).map.kinds.warehouses['5'] === 'other', 'odoo type: other is allowed');
check(call({ action: 'adminSaveOdooMap', token: fin, data: { kinds: { analytics: { '12': 'car' } } } }).error === 'forbidden', 'odoo type: finance cannot change it');
var vm = call({ action: 'adminSaveOdooMap', token: adm, data: { analytics: { '12': 'oL1' } } });
check(vm.ok && vm.map.kinds.analytics['12'] === 'car', 'odoo type: saving matches keeps it');
var kd2 = call({ action: 'adminSaveOdooMap', token: adm, data: { kinds: { analytics: { '12': '' } } } });
check(kd2.ok && !('12' in kd2.map.kinds.analytics) && kd2.map.kinds.shops['3'] === 'store' && call({ action: 'adminGetOdooMap', token: fin }).map.kinds.shops['3'] === 'store', 'odoo type: cleared goes back to the name, the others stay');
var v2 = call({ action: 'odooVariance', token: fin, dateFrom: '2026-12-01', dateTo: '2026-12-02' });
check(vm.ok && v2.ok && v2.unmatched.length === 0 && v2.branches.filter(function (x) { return x.key === 'oL1'; })[0].odoo === 1240, 'variance: a saved analytic match is used');

console.log('--- matching an Odoo analytic account to its branch (2026-12-10) ---');
(function () {
  // made-up names with the three traps the live data hit: two branches of one city sharing the city word, numbered
  // twins (the plain name is number 1), and a Latin area word on several warehouses
  [['gL1', 'الهدى', 'مدينة النور'], ['gL2', 'الوفاء', 'مدينة النور'], ['gL3', 'الصفا 1', 'الواحة'], ['gL4', 'الصفا2', 'الواحة'],
   ['gL5', 'الندى', 'السهل'], ['gL6', 'الربيع', 'السهل']].forEach(function (x) { c.writeRow(S.LOCATIONS, { id: x[0], name: x[1], city: x[2] }); });
  c.resetExecMemo_();
  var locs = c.readSheet(S.LOCATIONS);
  var disc = { warehouses: [{ id: 1, name: 'الهدى النور' }, { id: 2, name: 'الصفا 2 Al-Safa' }, { id: 3, name: 'Sahl – Al Nada' }, { id: 4, name: 'Sahl – Rabee' }] };
  var map = { warehouses: { 1: 'gL1', 2: 'gL4', 3: 'gL5', 4: 'gL6' } };
  function g(n) { return c.odooGuessBranch_(n, locs, map, disc); }
  check(g('Noor - Huda / مدينة النور - الهدى') === 'gL1', 'odoo match: the city word does not decide (الهدى)');
  check(g('Noor - Wafa / مدينة النور - الوفاء') === 'gL2', 'odoo match: a branch of the same city is not pulled to its neighbour');
  check(g('Al-Safa (الصفا)') === 'gL3', 'odoo match: a name without a number is number 1');
  check(g('AL-Safa 2(الصفا)') === 'gL4', 'odoo match: number 2 goes to the second branch');
  check(g('(Nada-Sahl) الندى') === 'gL5', 'odoo match: a word on several warehouses does not decide');
  check(g('Sahl Market') === null, 'odoo match: only a shared word: no branch rather than a wrong one');
  check(c.odooAnalyticBranch_('5', 'Al-Safa (الصفا)', { analytics: { '5': 'gL4' }, warehouses: map.warehouses }, locs, disc) === 'gL4', 'odoo match: a saved match wins');
  check(c.odooAnalyticBranch_('5', 'Al-Safa (الصفا)', { analytics: { '5': '' }, warehouses: map.warehouses }, locs, disc) === null, 'odoo match: a saved "no branch" stays none');
  var sv = call({ action: 'adminSaveOdooMap', token: adm, data: { analytics: { '201': 'gL2' } } });
  check(sv.ok && sv.map.analytics['201'] === 'gL2', 'odoo match: the admin saves an analytic account match');
  var gm = call({ action: 'adminGetOdooMap', token: adm });
  check(gm.ok && gm.analyticGuess && typeof gm.analyticGuess === 'object', 'odoo match: the matching screen gets the guesses');
})();

console.log('--- Odoo errors ---');
F.responder = function () { return { code: 503, body: 'down' }; };
var t3 = call({ action: 'adminTestOdoo', token: adm });
check(t3.ok && t3.testOk === false && t3.testError === 'odoo_http_503', 'odoo: a down server is reported, not thrown');
var cl = call({ action: 'adminSetOdooConfig', token: adm, data: { clear: true } });
check(cl.ok && cl.keySet === false && !c._debug.scriptProps.ODOO_CONN, 'odoo: the connection can be removed');

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
