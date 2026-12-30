/**
 * The live stock report read from Odoo, and the checks on it (2026-12-30). A fake Odoo answers JSON-RPC; every
 * name, address and figure here is made up. Run: node tests/odoo-stock.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }

var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), F = c._debug.urlFetch;
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
user('sFin', 'finance'); user('sOps', 'operations_manager'); user('sArea', 'cluster_manager'); user('sCol', 'collector'); user('sStore', 'store_manager'); user('sStore3', 'store_manager');
c.writeRow(S.CLUSTERS, { id: 'sC1', name: 'Area One', clusterManagerUserId: 'sArea' });
c.writeRow(S.LOCATIONS, { id: 'sL1', name: 'Branch One', city: 'City A', clusterId: 'sC1' });
c.writeRow(S.LOCATIONS, { id: 'sL2', name: 'Branch Two', city: 'City B' });
c.writeRow(S.LOCATIONS, { id: 'sL3', name: 'Branch Three', city: 'City B' }); c.writeRow(S.LOCATIONS, { id: 'sL4', name: 'Closed', city: 'City B', active: false });
c.writeRow(S.STORES, { id: 'sS2', name: 'Store Two', locationId: 'sL2', storeManagerUserId: 'sStore' }); c.writeRow(S.STORES, { id: 'sS3', name: 'Store Three', locationId: 'sL3', storeManagerUserId: 'sStore3' });
c.resetExecMemo_();
var fin = tok('sFin'), ops = tok('sOps'), area = tok('sArea'), col = tok('sCol');
function get(t) { c.resetExecMemo_(); return call({ action: 'getOdooStock', token: t }); }
check(get(fin).error === 'odoo_not_set', 'nothing to ask before Odoo is set');
c._debug.scriptProps.ODOO_CONN = JSON.stringify({ url: 'https://odoo.example.com', db: 'acme', login: 'api@example.com', key: 'good-key' });
c._debug.scriptProps.ODOO_MAP = JSON.stringify({ warehouses: { '5': 'sL1', '6': 'sL2' }, products: {} });

console.log('--- the checks on plain figures ---');
var P = { 1: { kind: { g: 'iron', r: 'gas' }, std: 10 }, 2: { kind: { g: 'iron', r: 'body' }, std: 50 }, 3: { kind: null, std: 0 } };
function chk(gas, body, costs) { return c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: gas, v: gas * 10 }, { b: 'x', l: 1, p: 2, q: body, v: body * 50 }], P, costs !== false); }
var up = chk(120, 100);
check(up.length === 1 && up[0].k === 'gasOver' && up[0].gas === 120 && up[0].body === 100 && up[0].gap === 20 && up[0].b === 'x' && up[0].g === 'iron', 'gas above cylinders is flagged with both figures and the gap (' + JSON.stringify(up) + ')');
check(chk(100, 100).length === 0, 'gas equal to cylinders is right (every cylinder is full)');
check(chk(80, 100).length === 0, 'gas below cylinders is right (the rest are empty)');
check(chk(100.0001, 100).length === 0, 'a rounding crumb is not a flag');
check(chk(5, 0)[0].k === 'gasOver' && chk(5, 0)[0].gap === 5, 'gas with no cylinder at all is flagged');
var bn = chk(5, -3);
check(bn.length === 2 && bn[0].gap === 8 && bn[1].k === 'neg' && bn[1].q === -3, 'cylinders below zero: the gap counts from there, and the negative is its own flag (' + JSON.stringify(bn) + ')');
check(chk(-5, -2).every(function (x) { return x.k === 'neg'; }) && chk(-5, -2).length === 2, 'gas below zero is only a negative');
var two = c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: 30, v: 300 }, { b: 'x', l: 2, p: 2, q: 40, v: 2000 }], P, true);
check(two.length === 1 && two[0].k === 'gasOverLoc' && two[0].ls.join() === '1' && two[0].gap === 30, 'the place is right as a whole, one of its locations is not: said apart (' + JSON.stringify(two) + ')');
var cars = c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: 30, v: 300 }, { b: 'x', l: 3, p: 1, q: 45, v: 450 }, { b: 'x', l: 2, p: 2, q: 90, v: 4500 }], P, true);
check(cars.length === 1 && cars[0].ls.join() === '3,1' && cars[0].gap === 75 && cars[0].gas === 75 && cars[0].body === 0, 'several cars short at one place are one finding, the largest first (' + JSON.stringify(cars) + ')');
var nc = c.ostkChecks_([{ b: 'x', l: 1, p: 3, q: 4, v: 0 }, { b: 'y', l: 2, p: 3, q: 6, v: 0 }], P, true);
check(nc.length === 1 && nc[0].b === null && nc[0].q === 10 && nc[0].bs.x === 4 && nc[0].bs.y === 6, 'a product with no cost is said once, with each place (' + JSON.stringify(nc) + ')');
var way = c.ostkChecks_([{ b: 't', l: 1, p: 1, q: 30, v: 300 }, { b: 't', l: 1, p: 2, q: -2, v: -100 }], P, true, { t: 1 });
check(way.map(function (x) { return x.k + x.p; }).join() === 'neg2,onWay1', 'stock on its way is said as not received yet, never as gas above cylinders (' + JSON.stringify(way) + ')');
var both = c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: 50, v: 500 }, { b: 'x', l: 2, p: 2, q: 40, v: 2000 }], P, true);
check(both.length === 1 && both[0].k === 'gasOver', 'a place already flagged is not flagged again for each location');
var sep = c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: 50, v: 500 }, { b: 'y', l: 2, p: 2, q: 90, v: 4500 }], P, true);
check(sep.length === 1 && sep[0].b === 'x', 'cylinders at another place do not cover this one');
check(c.ostkChecks_([{ b: 'x', l: 1, p: 3, q: 4, v: 0 }], P, true)[0].k === 'noCost' && c.ostkChecks_([{ b: 'x', l: 1, p: 3, q: 4, v: 0 }], P, false).length === 0, 'stock with no cost is flagged, never to a person who may not see costs');
check(c.ostkChecks_([{ b: 'x', l: 1, p: 1, q: 4, v: -7 }], { 1: { kind: null, std: 2 } }, true)[0].k === 'negValue', 'a value below zero is flagged');
var lone = c.ostkChecks_([{ b: 'x', l: 1, p: 9, q: 4, v: 8 }], { 9: { kind: { g: 'fiber', r: 'gas' }, std: 2 } }, true);
check(lone.length === 1 && lone[0].k === 'noPair', 'gas whose cylinder product does not exist is flagged as paired with nothing');

console.log('--- what a product is ---');
function kind(n) { var k = c.ostkKind_([n]); return k ? k.g + ':' + k.r : null; }
[['Gas Exchange Iron', 'iron:gas'], ['Iron Cylinder', 'iron:body'], ['Gas Exchange Wazfa', 'wazfa:gas'], ['Cylinder & Wazfa', 'wazfa:body'], ['Gas Exchange Fiber', 'fiber:gas'],
  ['Fiber Cylinder', 'fiber:body'], ['Exchange 5kg Fiber', 'fiber5:gas'], ['Fiber Cylinder 5 kg', 'fiber5:body'], ['استبدال غاز حديد', 'iron:gas'], ['أسطوانة حديد', 'iron:body'], ['أسطوانة فايبر فارغة', 'fiber:body'],
  ['Iron cylinder cages', null], ['5 KG fiber cylinder cages', null], ['قفص أسطوانات حديد', null], ['Red Pipe', null], ['Regulator Fiber', null], ['Regulator for iron cylinder', null], ['Water', null], ['Cylinder', 'null:body']].forEach(function (x) { check(kind(x[0]) === x[1], 'kind of "' + x[0] + '" is ' + x[1] + ' (' + kind(x[0]) + ')'); });

console.log('--- the report ---');
var LOCS = [{ id: 11, name: 'Stock', complete_name: 'W5/Stock', warehouse_id: [5, 'Five'], usage: 'internal' }, { id: 12, name: 'Car', complete_name: 'W5/Car 1', warehouse_id: [5, 'Five'], usage: 'internal' },
  { id: 13, name: 'Stock', complete_name: 'W6/Stock', warehouse_id: [6, 'Six'], usage: 'internal' }, { id: 14, name: 'Stock', complete_name: 'Stock', warehouse_id: false, usage: 'internal' }, { id: 15, name: 'Transit', complete_name: 'Transit', warehouse_id: false, usage: 'transit' }];
var PR = { 119: ['Gas Exchange Iron', 10], 123: ['Iron Cylinder', 50], 121: ['Gas Exchange Fiber', 12], 200: ['Fiber Cylinder', 80], 300: ['Odd Valve', 0] };
var Q = [[1, 11, 119, 60], [2, 12, 119, 20], [3, 11, 123, 100], [4, 13, 121, 30], [5, 13, 123, 5], [6, 14, 119, 7], [7, 14, 123, 7], [8, 11, 300, 3], [9, 13, 300, -2], [10, 11, 119, 5], [11, 13, 200, 0], [12, 15, 123, 4]];
var mode = {}, seen = [];
F.responder = function (url, o) {
  if (mode.down) throw new Error('fetch failed');
  if (mode.http) return { code: 502, body: '<html>' };
  var p = JSON.parse(o.payload).params;
  function ok(r) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: r }) }; }
  function no(m) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'x', data: { message: m } } }) }; }
  if (p.service === 'common') return ok(mode.badLogin ? false : 7);
  var model = p.args[3], m = p.args[4], args = p.args[5], k = p.args[6] || {}; seen.push(model + '.' + m);
  if (model === 'stock.location') return ok(LOCS);
  if (model === 'stock.warehouse') return ok([{ id: 5, name: 'Five', lot_stock_id: [11, 'x'] }, { id: 6, name: 'Six', lot_stock_id: [13, 'x'] }, { id: 8, name: 'Eight', lot_stock_id: [14, 'x'] }]);
  if (model === 'stock.quant') {
    if (mode.refused) return no('You are not allowed to access Quants');
    var val = k.fields.indexOf('value') >= 0;
    if (val && mode.noValue) return no('You do not have enough rights to access the field "value"');
    return ok(Q.map(function (q) { var L = LOCS.filter(function (l) { return l.id === q[1]; })[0], r = { id: q[0], location_id: [q[1], L.complete_name], product_id: [q[2], PR[q[2]][0]], quantity: q[3], company_id: [1, 'Co'] }; if (val) r.value = q[3] * PR[q[2]][1]; return r; }));
  }
  if (model === 'product.product') return ok(args[0].map(function (id) { return k.fields.indexOf('standard_price') >= 0 ? { id: id, standard_price: PR[id][1] } : { id: id, name: PR[id][0], default_code: 'C' + id, uom_id: [1, 'Units'] }; }));
  return no('unknown ' + model);
};
var r = get(fin);
check(r.ok && r.live && Math.abs(Date.now() - Date.parse(r.at)) < 60000, 'answers with the time it was read (' + (r.error || '') + ' ' + (r.detail || '') + ')');
var sumQ = Q.reduce(function (s, q) { return s + q[3]; }, 0), sumV = Q.reduce(function (s, q) { return s + q[3] * PR[q[2]][1]; }, 0);
check(r.ok && r.T.q === sumQ && r.T.v === sumV && r.valueFrom === 'odoo', 'the total is every stock line of Odoo (' + JSON.stringify(r.T) + ' / ' + sumQ + ' ' + sumV + ')');
check(r.ok && r.cells.reduce(function (s, x) { return s + x.q; }, 0) === sumQ && r.cells.reduce(function (s, x) { return s + x.v; }, 0) === sumV, 'the cells add up to the total');
var g1 = r.ok && r.cells.filter(function (x) { return x.b === 'sL1' && x.l === 11 && x.p === 119; })[0];
check(g1 && g1.q === 65 && g1.v === 650, 'two stock lines of one product in one location add up');
var pl = {}; (r.places || []).forEach(function (x) { pl[x.key] = x; });
check(pl.sL1 && pl.sL1.matched && pl.sL1.name === 'Branch One' && pl['odoo:w8'] && pl['odoo:w8'].name === 'Eight' && !pl['odoo:w8'].matched && pl['odoo:l15'].transit, 'places: the app branch, an unmatched warehouse under its Odoo name, goods on the way (' + JSON.stringify(Object.keys(pl)) + ')');
var K = (r.flags || []).map(function (x) { return x.k + '|' + x.b + '|' + (x.g || x.p); });
check(K.indexOf('gasOver|sL2|fiber') >= 0 && K.indexOf('gasOver|sL1|iron') < 0 && K.indexOf('neg|sL2|300') >= 0 && K.indexOf('noCost|sL1|300') >= 0 && K.indexOf('gasOverLoc|sL1|iron') >= 0 && K.indexOf('gasOver|odoo:w8|iron') < 0 && K.indexOf('onWay|odoo:l15|123') >= 0 && K.length === 5, 'the findings are exactly the wrong ones (' + JSON.stringify(K) + ')');
check(seen.every(function (x) { return /\.(search_read|read)$/.test(x); }), 'only reads are asked of Odoo (' + seen.filter(function (x, i) { return seen.indexOf(x) === i; }).join(', ') + ')');

console.log('--- who sees what ---');
var ro = get(ops);
check(ro.ok && ro.costShown === false && !('v' in ro.T) && !JSON.stringify(ro).match(/"(v|std)":/) && !ro.flags.some(function (x) { return x.k === 'noCost' || x.k === 'negValue'; }) && ro.T.q === sumQ, 'a role that may not read costs gets quantities only');
var ra = get(area);
check(ra.ok && ra.places.length === 1 && ra.places[0].key === 'sL1' && ra.cells.every(function (x) { return x.b === 'sL1'; }) && ra.flags.every(function (x) { return x.b === 'sL1'; }) && ra.T.q === 188 && ra.products.length === 3 && !JSON.stringify(ra).match(/W6|Eight|Fiber/), 'an area manager sees his own branches only (' + (ra.error || JSON.stringify(ra.T)) + ')');
check(ra.missing.length === 0 && ro.missing.join() === 'Branch Three', 'a branch with no Odoo warehouse is named to management; a closed one is not (' + JSON.stringify(ro.missing) + ')');
var rs = get(tok('sStore'));
check(rs.ok && rs.places.length === 1 && rs.places[0].key === 'sL2' && rs.cells.length > 0 && rs.cells.every(function (x) { return x.b === 'sL2'; }) && rs.flags.every(function (x) { return x.b === 'sL2'; }) && rs.costShown === false && !JSON.stringify(rs).match(/"(v|std)":|Branch One|W5/) && rs.missing.length === 0, 'a branch manager sees his own branch only, no costs (' + JSON.stringify(rs.places) + ')');
var rz = get(tok('sStore3'));
check(rz.ok && rz.cells.length === 0 && rz.places.length === 0 && rz.products.length === 0 && rz.T.q === 0 && rz.missing.join() === 'Branch Three', 'a branch manager whose branch is not matched is told so, with nothing of the others');
var lk = call({ action: 'getOdooStock', token: tok('sStore'), locationId: 'sL1', city: 'City A' });
check(lk.places.length === 1 && lk.places[0].key === 'sL2', 'asking for another branch by hand changes nothing');
check(get(col).error === 'forbidden', 'a collector cannot open it');
var keep = Q; Q = [[1, 11, 119, 6], [2, 13, 123, 100]];
var rb = get(area);
check(rb.ok && rb.flags.length === 1 && rb.flags[0].k === 'gasOver' && rb.flags[0].body === 0, 'a branch with gas and no cylinder line at all is caught for its own manager too (' + JSON.stringify(rb.flags) + ')');
Q = keep;

console.log('--- Odoo refuses, is down, or is slow ---');
mode = { noValue: true }; var rv = get(fin);
check(rv.ok && rv.valueFrom === 'cost' && rv.T.v === sumV, 'a stock value Odoo will not give is worked out from the unit cost, and said so (' + (rv.error || JSON.stringify(rv.T)) + ')');
mode = { refused: true }; var rr = get(fin); check(rr.error === 'odoo_refused' && /Quants/.test(rr.detail), 'a refusal carries Odoo\'s own words (' + JSON.stringify(rr) + ')');
mode = { down: true }; var rd = get(fin); check(rd.ok === false && rd.error === 'odoo_unreachable' && !rd.cells, 'Odoo down: said plainly, no figures (' + rd.error + ')');
mode = { http: true }; check(get(fin).error === 'odoo_unreachable', 'a gateway page is Odoo down too');
mode = { badLogin: true }; check(get(fin).error === 'odoo_login_failed', 'a wrong key is said as such');
mode = {}; Q = []; var re = get(fin); check(re.ok && re.cells.length === 0 && re.T.q === 0 && re.flags.length === 0, 'an empty Odoo is an empty report');
check(!JSON.stringify([rr, rd, re]).match(/good-key|api@example/), 'the key and login are never in an answer');

console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
