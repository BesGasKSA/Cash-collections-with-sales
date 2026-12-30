/**
 * The physical counts applied in Odoo, read back (2026-12-30). Odoo keeps only a count's difference, so the counted
 * figure is worked back from what is in hand now. A made-up Odoo keeps a small ledger; every name and figure is invented.
 * Run: node tests/odoo-counts.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), F = c._debug.urlFetch;
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
user('sFin', 'finance'); user('sOps', 'operations_manager'); user('sArea', 'cluster_manager'); user('sCol', 'collector'); user('sStore', 'store_manager');
c.writeRow(S.CLUSTERS, { id: 'sC1', name: 'Area One', clusterManagerUserId: 'sArea' });
c.writeRow(S.LOCATIONS, { id: 'sL1', name: 'Branch One', city: 'City A', clusterId: 'sC1' });
c.writeRow(S.LOCATIONS, { id: 'sL2', name: 'Branch Two', city: 'City B' });
c.writeRow(S.LOCATIONS, { id: 'sL3', name: 'Branch Three', city: 'City B' });
c.writeRow(S.STORES, { id: 'sS2', name: 'Store Two', locationId: 'sL2', storeManagerUserId: 'sStore' });
c.resetExecMemo_();
var fin = tok('sFin'), ops = tok('sOps'), area = tok('sArea'), col = tok('sCol'), store = tok('sStore');
function get(t, day) { c.resetExecMemo_(); return call({ action: 'getOdooCounts', token: t, day: day }); }
check(get(fin).error === 'odoo_not_set', 'nothing to ask before Odoo is set');
c._debug.scriptProps.ODOO_CONN = JSON.stringify({ url: 'https://odoo.example.com', db: 'acme', login: 'api@example.com', key: 'good-key' });
c._debug.scriptProps.ODOO_MAP = JSON.stringify({ warehouses: { '5': 'sL1', '6': 'sL2' }, products: {} });

var today = c.todayRiyadh_();
function dayAdd(n) { return new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
// a Riyadh day and time, as Odoo stores it (UTC)
function utc(day, hm) { return new Date(Date.parse(day + 'T' + hm + ':00Z') - 108e5).toISOString().slice(0, 19).replace('T', ' '); }
var D1 = dayAdd(-10), D2 = dayAdd(-3), D3 = dayAdd(-1);
var INV = 99, OUT = 98, LOCS = [{ id: 11, name: 'Stock', complete_name: 'W5/Stock', warehouse_id: [5, 'Five'], usage: 'internal' }, { id: 12, name: 'Car', complete_name: 'W5/Car 1234', warehouse_id: [5, 'Five'], usage: 'internal' },
  { id: 13, name: 'Stock', complete_name: 'W6/Stock', warehouse_id: [6, 'Six'], usage: 'internal' }, { id: 14, name: 'Transit', complete_name: 'Transit', warehouse_id: false, usage: 'transit' }];
var PR = { 119: 'Gas Exchange Iron', 123: 'Iron Cylinder', 300: 'Red Pipe' }, L = {}, id = 0;
// [date, from, to, product, qty, count?]
L = [];
function mv(date, from, to, p, q, inv, v) { L.push({ id: ++id, date: date, f: from, t: to, p: p, q: q, inv: !!inv, v: v || 0 }); }
function build() {
  L = []; id = 0;
  mv(utc(dayAdd(-20), '09:00'), OUT, 11, 119, 100); mv(utc(dayAdd(-20), '09:00'), OUT, 11, 123, 200); mv(utc(dayAdd(-20), '09:00'), OUT, 12, 119, 30); mv(utc(dayAdd(-20), '09:00'), OUT, 13, 119, 50); mv(utc(dayAdd(-20), '09:00'), OUT, 13, 123, 40); mv(utc(dayAdd(-20), '09:00'), OUT, 13, 300, 5); mv(utc(dayAdd(-20), '09:00'), OUT, 14, 119, 9);
  mv(utc(D1, '10:00'), 11, INV, 119, 5, true, 50);                     // D1: 95 counted
  mv(utc(D2, '01:30'), 11, OUT, 119, 15);                               // sold before the count: 80 held
  mv(utc(D2, '04:50'), 11, INV, 119, 8, true, 80);                      // 72 counted, 8 short
  mv(utc(D2, '04:50'), INV, 11, 123, 10, true, 500);                    // 210 counted, 10 over
  mv(utc(D2, '04:50'), INV, 13, 119, 0, true, 0);                       // 50 counted, matched
  mv(utc(D2, '04:50'), 13, INV, 123, 0, true, 0);                       // 40 counted: fewer than the gas
  mv(utc(D2, '04:50'), 11, 12, 119, 2);                                 // same second, after the count: not part of it
  mv(utc(D2, '12:00'), 11, OUT, 119, 20);
  mv(utc(D2, '13:00'), INV, 13, 300, 2, true, 6);                       // 7 counted, then corrected the same day
  mv(utc(D2, '14:00'), 13, OUT, 300, 1);
  mv(utc(D2, '15:00'), 13, INV, 300, 3, true, 9);                       // 3 counted at last
  mv(utc(D3, '09:00'), 13, OUT, 119, 11); mv(utc(D3, '10:00'), OUT, 13, 123, 4);
  mv(utc(D3, '23:30'), INV, 12, 119, 1, true, 10);                      // a late correction, one line
}
build();
function onHand() { var h = {}; L.forEach(function (m) { [[m.t, m.q], [m.f, -m.q]].forEach(function (z) { if (z[0] < 90) { var k = z[0] + '|' + m.p; h[k] = (h[k] || 0) + z[1]; } }); }); return h; }
var mode = {}, seen = [], reads = 0, pend = [];
function match(m, dom, line) {
  var i = 0, res = true;
  function one(t) { var f = t[0], o = t[1], v = t[2], x = f === 'date' ? m.date : f === 'state' ? 'done' : f === 'is_inventory' ? m.inv : f === 'location_id' ? m.f : f === 'location_dest_id' ? m.t : undefined;
    if (x === undefined) throw new Error('domain ' + f); return o === '=' ? x === v : o === '>=' ? x >= v : o === '<' ? x < v : o === 'in' ? v.indexOf(x) >= 0 : null; }
  while (i < dom.length) { if (dom[i] === '|') { var a = one(dom[i + 1]), b = one(dom[i + 2]); res = res && (a || b); i += 3; } else { res = res && one(dom[i]); i++; } }
  return res;
}
function nm(l) { var x = LOCS.filter(function (y) { return y.id === l; })[0]; return [l, x ? x.complete_name : 'Virtual']; }
F.responder = function (url, o) {
  if (mode.down) throw new Error('fetch failed');
  var p = JSON.parse(o.payload).params;
  function ok(r) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: r }) }; }
  function no(m) { return { code: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'x', data: { message: m } } }) }; }
  if (p.service === 'common') return ok(7);
  var model = p.args[3], m = p.args[4], a = p.args[5], k = p.args[6] || {}; seen.push(model + '.' + m);
  if (model === 'stock.location') return ok(LOCS);
  if (model === 'stock.warehouse') return ok([]);
  if (model === 'stock.quant') {
    if (k.fields.indexOf('inventory_quantity') >= 0) return ok(pend);
    reads++;
    // a sale lands while the report is being read
    if (mode.sell && reads === 2) mv(utc(today, '00:00'), 11, OUT, 119, 1);
    var h = onHand(); return ok(Object.keys(h).map(function (x, i) { var z = x.split('|').map(Number); return { id: i + 1, location_id: nm(z[0]), product_id: [z[1], PR[z[1]]], quantity: h[x] }; }));
  }
  if (model === 'stock.move') {
    if (k.fields.indexOf('value') >= 0 && mode.noValue) return no('You do not have enough rights to access the field "value"');
    return ok(L.filter(function (x) { return match(x, a[0]); }).map(function (x) { var r = { id: x.id, date: x.date, location_id: nm(x.f), location_dest_id: nm(x.t), product_id: [x.p, PR[x.p]], quantity: x.q, create_uid: [3, 'Counter'] }; if (k.fields.indexOf('value') >= 0) r.value = x.v; return r; }));
  }
  if (model === 'stock.move.line' && m === 'search_read') return ok(L.filter(function (x) { return match(x, a[0], true); }).map(function (x) { return { id: x.id, date: x.date, location_id: nm(x.f), location_dest_id: nm(x.t), product_id: [x.p, PR[x.p]], quantity_product_uom: x.q, move_id: [x.id, 'm'] }; }));
  if (model === 'stock.move.line' && m === 'read_group') { var f = a[2][0], g = {}; L.filter(function (x) { return match(x, a[0]); }).forEach(function (x) { var l = f === 'location_id' ? x.f : x.t, kk = l + '|' + x.p, y = g[kk] || (g[kk] = { product_id: [x.p, PR[x.p]], quantity_product_uom: 0 }); y[f] = nm(l); y.quantity_product_uom += x.q; }); return ok(Object.keys(g).map(function (x) { return g[x]; })); }
  if (model === 'product.product') return ok(a[0].map(function (i) { return { id: i, name: PR[i], uom_id: [1, 'Units'] }; }));
  return no('unknown ' + model);
};
function cell(r, l, p) { return (r.cells || []).filter(function (x) { return x.l === l && x.p === p; })[0] || {}; }

console.log('--- the count worked back ---');
var r = get(fin);
check(r.ok && r.day === D2, 'it opens on the newest real count, not on a later single correction (' + (r.error || r.day) + ' ' + (r.detail || '') + ')');
check(JSON.stringify((r.days || []).map(function (x) { return [x.d, x.n, x.b]; })) === JSON.stringify([[D3, 1, 1], [D2, 5, 2], [D1, 1, 1]]), 'every day with a count is listed, Riyadh days, a line corrected twice once (' + JSON.stringify(r.days) + ')');
var a = cell(r, 11, 119);
check(a.c === 72 && a.d === -8 && a.now === 50 && a.v === -80, 'counted 72 where Odoo held 80; what was sold after the count is not in it (' + JSON.stringify(a) + ')');
check(cell(r, 11, 123).c === 210 && cell(r, 11, 123).d === 10 && cell(r, 11, 123).v === 500, 'found more than Odoo held');
check(cell(r, 13, 119).c === 50 && cell(r, 13, 119).d === 0 && cell(r, 13, 119).now === 39, 'a line that matched is a counted line too');
var tw = cell(r, 13, 300);
check(tw.c === 3 && tw.d === -1 && tw.n === 2 && tw.v === -3, 'corrected twice in a day: the last figure stands, the difference is both (' + JSON.stringify(tw) + ')');
check(r.cells.length === 5 && r.by.join() === 'Counter' && r.busy === 0, 'only that day\'s lines, with who applied them');
check(r.flags.length === 1 && r.flags[0].b === 'sL2' && r.flags[0].gas === 50 && r.flags[0].body === 40 && r.flags[0].gap === 10, 'more gas counted than cylinders is said (' + JSON.stringify(r.flags) + ')');
check(r.uncounted.length === 1 && r.uncounted[0].l === 12 && r.uncounted[0].last === D3, 'a car holding stock and not counted that day is named with its own last count; stock on its way is not (' + JSON.stringify(r.uncounted) + ')');
check(r.missing.join() === 'Branch Three', 'a branch with no Odoo warehouse is named');
var r0 = get(fin, D1);
check(r0.cells.length === 1 && r0.cells[0].c === 95 && r0.cells[0].d === -5 && r0.cells[0].now === 50, 'an older count is worked back over the later ones (' + JSON.stringify(r0.cells) + ')');
check(cell(get(fin, D3), 12, 119).c === 33, 'a count just before midnight belongs to its Riyadh day');
var rn = get(fin, dayAdd(-5)); check(rn.ok && rn.cells.length === 0 && rn.days.length === 3, 'a day without a count is empty, with the days that have one');
check(get(fin, 'x').error === 'invalid_date', 'a wrong day is refused');
pend = [{ id: 1, location_id: [13, 'W6/Stock'], product_id: [123, 'Iron Cylinder'], quantity: 44, inventory_quantity: 41 }];
var rp = get(fin); check(rp.pending.length === 1 && rp.pending[0].c === 41 && rp.pending[0].q === 44 && rp.pending[0].b === 'sL2', 'a count entered and not applied is listed apart');
check(seen.every(function (x) { return /\.(search_read|read|read_group)$/.test(x); }), 'only reads are asked of Odoo');

console.log('--- a sale while it is read ---');
mode = { sell: true }; reads = 0; var rm = get(fin);
check(cell(rm, 11, 119).c === 72 && cell(rm, 11, 119).now === 49 && rm.busy === 0, 'the line is read again and the counted figure stays right (' + JSON.stringify(cell(rm, 11, 119)) + ')');
mode = {}; build();

console.log('--- who sees what ---');
var ro = get(ops); check(ro.ok && ro.costShown === false && !JSON.stringify(ro).match(/"v":/) && ro.cells.length === 5, 'no values for a role that may not read costs');
var ra = get(area);
check(ra.ok && ra.cells.length === 2 && ra.cells.every(function (x) { return x.b === 'sL1'; }) && ra.pending.length === 0 && ra.flags.length === 0 && ra.missing.length === 0 && !JSON.stringify(ra).match(/W6|Branch T|sL2|Red Pipe/), 'an area manager gets his own branches only (' + (ra.error || JSON.stringify(ra.places)) + ')');
var rs = get(store);
check(rs.ok && rs.cells.length === 3 && rs.cells.every(function (x) { return x.b === 'sL2'; }) && rs.uncounted.length === 0 && rs.days.length === 1 && !JSON.stringify(rs).match(/W5|Branch One|sL1/), 'a branch manager gets his own branch only, its own count days too (' + JSON.stringify(rs.days) + ')');
check(get(col).error === 'forbidden', 'a collector cannot open it');

console.log('--- Odoo refuses or is down ---');
mode = { noValue: true }; var rv = get(fin); check(rv.ok && rv.costShown === false && cell(rv, 11, 119).c === 72 && !('v' in cell(rv, 11, 119)), 'a value Odoo will not give is not shown, the quantities are');
mode = { down: true }; check(get(fin).error === 'odoo_unreachable', 'Odoo down is said plainly');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
