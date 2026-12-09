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

console.log('--- Odoo errors ---');
F.responder = function () { return { code: 503, body: 'down' }; };
var t3 = call({ action: 'adminTestOdoo', token: adm });
check(t3.ok && t3.testOk === false && t3.testError === 'odoo_http_503', 'odoo: a down server is reported, not thrown');
var cl = call({ action: 'adminSetOdooConfig', token: adm, data: { clear: true } });
check(cl.ok && cl.keySet === false && !c._debug.scriptProps.ODOO_CONN, 'odoo: the connection can be removed');

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
