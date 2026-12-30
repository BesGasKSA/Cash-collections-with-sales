// Odoo sales against the cash app (2026-12-09, the owner: "Odoo sales branch wise daily vs the cash collection
// system daily ... variances city wise, branch wise, quantity and product wise").
//
// Step 1 (this file so far): the connection and the discovery.
// - The admin pastes the Odoo address, database, login and API key in Admin > Settings. They are kept in the
//   script property ODOO_CONN and no action ever returns the key (only "keySet").
// - Test asks Odoo for its version and signs in.
// - Discover reads what is needed to match Odoo to the app: the POS shops (pos.config) with a year of sales
//   each, the products sold, and which fields the POS sales analysis (report.pos.order) offers. The result,
//   with no secret in it, is kept in ODOO_DISCOVERY so the matching screen opens without asking Odoo again.
// - The admin matches each Odoo shop to a branch and each Odoo product to an app product (ODOO_MAP).
// Odoo is reached through its JSON-RPC endpoint (/jsonrpc), the same one every Odoo version from 8 to 19 serves.

var ODOO_TZ_ = 'Asia/Riyadh';

function odooProps_() { return PropertiesService.getScriptProperties(); }
function odooJson_(key) { try { var v = odooProps_().getProperty(key); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function odooConn_() { var c = odooJson_('ODOO_CONN'); return c && c.url && c.db && c.login && c.key ? c : null; }

// Only an https address with a real host name: never a bare IP or the machine itself.
function odooCleanUrl_(v) {
  var s = String(v || '').trim().replace(/\/+$/, '').replace(/\/(odoo|web)(\/.*)?$/i, '');
  var m = /^https:\/\/([a-z0-9.-]+)(:\d{2,5})?$/i.exec(s);
  if (!m) return null;
  var host = m[1].toLowerCase();
  if (host.indexOf('.') < 0 || /^[0-9.]+$/.test(host) || /(^|\.)localhost$/.test(host) || /\.(local|internal)$/.test(host)) return null;
  return 'https://' + host + (m[2] || '');
}

function odooAdminView_() {
  var c = odooJson_('ODOO_CONN') || {}, st = odooJson_('ODOO_STATE') || {};
  return { ok: true, url: c.url || '', db: c.db || '', login: c.login || '', keySet: !!c.key,
    version: st.version || null, testedAt: st.testedAt || null, testOk: st.testOk === true, testError: st.testError || null,
    discoveredAt: (odooJson_('ODOO_DISCOVERY') || {}).at || null };
}

function actionAdminGetOdooConfig_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  return odooAdminView_();
}

// A blank key keeps the saved one, so the address can be corrected without pasting the key again.
function actionAdminSetOdooConfig_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var d = req.data || {}, old = odooJson_('ODOO_CONN') || {};
  if (d.clear === true) {
    setScriptProp_('ODOO_CONN', ''); setScriptProp_('ODOO_STATE', '');
    logAudit_('odoo_config', user.id, 'cleared');
    return odooAdminView_();
  }
  var url = odooCleanUrl_(d.url);
  if (!url) return { ok: false, error: 'invalid_odoo_url' };
  var db = String(d.db || '').trim(), login = String(d.login || '').trim(), key = String(d.key || '').trim();
  if (!db || db.length > 120 || !/^[\w.-]+$/.test(db)) return { ok: false, error: 'invalid_odoo_db' };
  if (!login || login.length > 200) return { ok: false, error: 'invalid_odoo_login' };
  if (!key) key = old.key || '';
  if (!key || key.length > 400) return { ok: false, error: 'invalid_odoo_key' };
  setScriptProp_('ODOO_CONN', JSON.stringify({ url: url, db: db, login: login, key: key, savedAt: new Date().toISOString(), savedBy: user.id }));
  setScriptProp_('ODOO_STATE', '');
  logAudit_('odoo_config', user.id, url + ' ' + db + (d.key ? ' key' : ''));
  return odooAdminView_();
}

// One JSON-RPC call. Odoo's own error comes back as {error: {data: {message}}}: it is thrown with that message,
// never with the key (the request body is not part of any error text).
function odooRpc_(c, service, method, args) {
  var res = UrlFetchApp.fetch(c.url + '/jsonrpc', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service: service, method: method, args: args }, id: 1 })
  });
  var code = res.getResponseCode(), body;
  if (code === 404) throw new Error('odoo_no_jsonrpc');
  if (code >= 400) throw new Error('odoo_http_' + code);
  try { body = JSON.parse(res.getContentText()); } catch (e) { throw new Error('odoo_bad_answer'); }
  if (body.error) {
    var m = (body.error.data && (body.error.data.message || body.error.data.name)) || body.error.message || 'odoo_error';
    throw new Error('odoo: ' + String(m).slice(0, 300));
  }
  return body.result;
}
function odooLogin_(c) {
  var uid = odooRpc_(c, 'common', 'authenticate', [c.db, c.login, c.key, {}]);
  if (!uid) throw new Error('odoo_login_failed');
  return uid;
}
function odooKw_(c, uid, model, method, args, kwargs) {
  return odooRpc_(c, 'object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]);
}
// read_group by day in Riyadh time; Odoo 19 renamed the public call, so the newer one is tried when the old is gone
function odooGroup_(c, uid, model, domain, fields, groupby, ctx) {
  ctx = ctx || { tz: ODOO_TZ_ };
  try {
    return odooKw_(c, uid, model, 'read_group', [domain, fields, groupby], { lazy: false, context: ctx });
  } catch (e) {
    if (!/read_group|has no attribute|not.*(found|exist)/i.test(String(e && e.message))) throw e;
    var aggs = fields.filter(function (f) { return f.indexOf(':') > 0; }).map(function (f) { var p = f.split(':'); return p[0] + ':' + p[1]; }).concat(['__count']);
    return odooKw_(c, uid, model, 'formatted_read_group', [domain, groupby, aggs], { context: ctx });
  }
}
function odooErr_(e) {
  var m = String(e && e.message || e);
  if (/^odoo_/.test(m)) return m.split(' ')[0];
  return m.indexOf('odoo:') === 0 ? 'odoo_refused' : 'odoo_unreachable';
}

function actionAdminTestOdoo_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var st = { testedAt: new Date().toISOString() };
  try {
    var v = odooRpc_(c, 'common', 'version', []);
    st.version = v && (v.server_version || (v.server_version_info || []).slice(0, 2).join('.')) || null;
    odooLogin_(c);
    st.testOk = true;
  } catch (e) { st.testOk = false; st.testError = odooErr_(e); st.detail = String(e && e.message || '').slice(0, 300); }
  setScriptProp_('ODOO_STATE', JSON.stringify(st));
  logAudit_('odoo_test', user.id, st.testOk ? 'ok ' + (st.version || '') : st.testError);
  var out = odooAdminView_(); if (!st.testOk) out.detail = st.detail; return out;
}

// ---------- One day's cylinder refills per car (2026-12-27, the owner: "top 10 cars based on the POS config fetched from
// Odoo, the last ten, and the cars which sold less than 100 cylinder refill for this day") ----------
// The app's own days are typed per branch, so cars can only be read from Odoo. A car is an Odoo POS config
// (ideal.pos.config) with a plate number in its name; a store, a restaurant account or a smart machine has none. Each
// config posts its invoices on its own analytic account, which is how the lines are grouped (Odoo refuses to group lines
// by a field of their invoice; checked live on 2026-12-26: both give the same figures).
// A refill = an Odoo product matched (ODOO_MAP.products) to an app product that exchanges a cylinder. Delivery, dafoor,
// regulators and cylinders sold outright are not refills. Posted invoices less refunds, on the invoice's day.
// The branch is the store the config hangs under in Odoo, matched with the saved matches only, never by guessing a name.
function odooPlate_(name) {
  var n = String(name || '').replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); }).replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  var seg = n.split(/\/|\||\s-\s/).filter(function (s) { return /\d{3,}/.test(s); })[0];
  if (!seg) return null;
  var no = seg.match(/\d{3,}/)[0], lt = seg.replace(no, ' ').replace(/[^A-Za-z\u0621-\u064A]+/g, '');
  if (lt.length > 4) return { no: no, lt: '', label: seg.trim() };
  return { no: no, lt: lt, label: (lt ? (/[A-Za-z]/.test(lt) ? lt.toUpperCase() : lt.split('').join(' ')) + ' ' : '') + no };
}
// a plate in the reader's own letters: Odoo holds some in Latin (EXA 1234), some in Arabic (ا ص ع 1235). The official
// Saudi pairs, the Latin ones reading from the other end; a letter outside them leaves the plate as Odoo has it
var PLATE_AR_ = { A: 'أ', B: 'ب', J: 'ح', D: 'د', R: 'ر', S: 'س', X: 'ص', T: 'ط', E: 'ع', G: 'ق', K: 'ك', L: 'ل', Z: 'م', N: 'ن', H: 'ه', U: 'و', V: 'ى' };
function plateIn_(x, lang) {
  var lt = String(x.lt || ''); if (!lt) return x.plate;
  var latin = /[A-Za-z]/.test(lt), out;
  if (latin === (lang === 'en')) return latin ? x.plate : lt.replace(/[اإآ]/g, 'أ').split('').join(' ') + ' ' + x.no;
  if (latin) out = lt.toUpperCase().split('').map(function (c) { return PLATE_AR_[c]; });
  else {
    var back = {}; Object.keys(PLATE_AR_).forEach(function (k) { back[PLATE_AR_[k]] = k; });
    out = lt.replace(/[اإآ]/g, 'أ').replace(/ة/g, 'ه').replace(/ي/g, 'ى').split('').map(function (c) { return back[c]; });
  }
  for (var i = 0; i < out.length; i++) if (!out[i]) return x.plate;
  return out.reverse().join(latin ? ' ' : '') + ' ' + x.no;
}
function odooById_(rows) { var m = Object.create(null); (rows || []).forEach(function (r) { if (r && r.id) m[r.id] = r; }); return m; }
// {ok, cars: [{id, name, plate, no, lid, place, q}] largest first, idle: [...]}; {ok:false, off:true} when Odoo is not set up
function odooCarDay_(day) {
  var c = odooConn_(), map = odooJson_('ODOO_MAP') || {};
  if (!c || !map.products) return { ok: false, off: true };
  var prods = odooById_(readSheetRO_(SHEETS.PRODUCTS)), items = odooById_(readSheetRO_(SHEETS.STOCK_ITEMS));
  var ids = Object.keys(map.products).filter(function (k) {
    var p = prods[map.products[k]], si = p && items[p.stockItemId];
    return p && p.stockEffect === 'exchange' && si && si.kind === 'cylinder';
  }).map(Number);
  if (!ids.length) return { ok: false, off: true };
  var uid = odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]])[0];
  if (!uid || !odooOk_(uid)) return { ok: false, error: 'odoo_login_failed' };
  var ctx = { tz: ODOO_TZ_, lang: 'en_US', active_test: false };
  function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args, kwargs]]; }
  function g(mt) {
    return kw('account.move.line', 'read_group', [[['parent_state', '=', 'posted'], ['display_type', '=', 'product'], ['move_id.move_type', '=', mt], ['date', '=', day], ['product_id', 'in', ids]],
      ['quantity:sum'], ['analytic_account_id_main']], { lazy: false, context: ctx });
  }
  var r = odooBatch_(c, [kw('ideal.pos.config', 'search_read', [[]], { fields: ['name', 'active', 'parent_pos_id', 'analytic_account_id'], context: ctx }), g('out_invoice'), g('out_refund')]);
  for (var i = 0; i < r.length; i++) if (!odooOk_(r[i]) || !Array.isArray(r[i])) return { ok: false, error: 'odoo_refused', detail: r[i] && r[i].__err || '' };
  var qty = Object.create(null);
  [[r[1], 1], [r[2], -1]].forEach(function (x) { x[0].forEach(function (g0) { var a = g0.analytic_account_id_main; if (a) qty[a[0]] = (qty[a[0]] || 0) + x[1] * Number(g0.quantity || 0); }); });
  var conf = odooById_(r[0]), locs = odooById_(readSheetRO_(SHEETS.LOCATIONS)), AN = map.analytics || {};
  // one account, one config: a closed config that kept its store's account must never take the store's sales
  var owner = Object.create(null), twice = Object.create(null);
  r[0].forEach(function (p) { var a = p.active && p.analytic_account_id && p.analytic_account_id[0]; if (a) { if (owner[a]) twice[a] = 1; owner[a] = p.id; } });
  var sold = [], rest = [];
  r[0].forEach(function (p) {
    var pl = p.active ? odooPlate_(p.name) : null, a = p.analytic_account_id && p.analytic_account_id[0];
    if (!pl || !a || twice[a]) return;
    var par = p.parent_pos_id ? conf[p.parent_pos_id[0]] : null, pa = p.parent_pos_id ? par && par.analytic_account_id && par.analytic_account_id[0] : a;
    var lid = pa && AN[pa] && locs[AN[pa]] ? AN[pa] : null;
    var x = { id: p.id, name: p.name, plate: pl.label, no: pl.no, lt: pl.lt, lid: lid, place: lid ? locs[lid].name : p.parent_pos_id ? p.parent_pos_id[1] : '', q: Math.round((qty[a] || 0) * 100) / 100 };
    (x.q > 0.004 ? sold : rest).push(x);
  });
  sold.sort(function (a, b) { return b.q - a.q || (a.plate < b.plate ? -1 : 1); });
  // a car moved to another branch keeps its old config: it is not idle when its plate sold under the other one
  var out = Object.create(null); sold.forEach(function (x) { out[x.no] = 1; });
  return { ok: true, cars: sold, idle: rest.filter(function (x) { return !out[x.no]; }) };
}

// Several JSON-RPC calls in one round trip. On the server every outbound call replays the request once
// (core.js, at most 12 times), so the calls go in batches: sign-in, then everything else together.
// Each answer is the result, or {__err: message} for a call Odoo refused.
function odooBatch_(c, list) {
  var reqs = list.map(function (x, i) {
    return { url: c.url + '/jsonrpc', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service: x[0], method: x[1], args: x[2] }, id: i + 1 }) };
  });
  return UrlFetchApp.fetchAll(reqs).map(function (res) {
    var code = res.getResponseCode();
    if (code >= 400) return { __err: 'odoo_http_' + code };
    try {
      var b = JSON.parse(res.getContentText());
      if (b.error) return { __err: String((b.error.data && (b.error.data.message || b.error.data.name)) || b.error.message || 'odoo_error').slice(0, 200) };
      return b.result;
    } catch (e) { return { __err: 'odoo_bad_answer' }; }
  });
}
function odooOk_(r) { return !(r && typeof r === 'object' && !Array.isArray(r) && r.__err); }

// What the matching needs, read from Odoo: in which companies (Odoo branches), POS shops, warehouses and stock
// locations the year's sales sit, and the products sold.
function actionAdminDiscoverOdoo_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var to = Utilities.formatDate(new Date(), ODOO_TZ_, 'yyyy-MM-dd');
  var from = Utilities.formatDate(new Date(Date.now() - 365 * 86400000), ODOO_TZ_, 'yyyy-MM-dd');
  var since = from + ' 00:00:00';
  var out = { at: new Date().toISOString(), from: from, to: to, sources: {} };
  try {
    var r1 = odooBatch_(c, [['common', 'version', []], ['common', 'authenticate', [c.db, c.login, c.key, {}]]]);
    out.version = r1[0] && r1[0].server_version || null;
    var uid = r1[1];
    if (!uid || !odooOk_(uid)) throw new Error('odoo_login_failed');
    function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]]; }
    var me = odooBatch_(c, [kw('res.users', 'read', [[uid]], { fields: ['company_ids'] })])[0];
    var cids = odooOk_(me) && me[0] ? me[0].company_ids || [] : [];
    var ctx = { tz: ODOO_TZ_, active_test: false, allowed_company_ids: cids };
    var invDom = [['move_type', 'in', ['out_invoice', 'out_refund']], ['state', '=', 'posted'], ['invoice_date', '>=', from]];
    var soDom = [['date_order', '>=', since], ['state', '=', 'sale']];
    var posDom = [['date_order', '>=', since], ['state', 'in', ['paid', 'done', 'invoiced']]];
    // a sale leaves stock from the branch's location to a customer: done moves, by source location
    var mvDom = [['state', '=', 'done'], ['date', '>=', since], ['location_dest_id.usage', '=', 'customer']];
    var d30 = Utilities.formatDate(new Date(Date.now() - 30 * 86400000), ODOO_TZ_, 'yyyy-MM-dd');
    var inv30 = [['move_type', 'in', ['out_invoice', 'out_refund']], ['state', '=', 'posted'], ['invoice_date', '>=', d30]];
    var aml30 = [['move_id.move_type', 'in', ['out_invoice', 'out_refund']], ['parent_state', '=', 'posted'], ['date', '>=', d30], ['display_type', '=', 'product']];
    function g(model, dom, field, aggs) { return kw(model, 'read_group', [dom, aggs, [field]], { lazy: false, context: ctx }); }
    var names = ['companies', 'shops', 'warehouses', 'locations', 'posOrders', 'saleOrders', 'invoices',
      'posByCompany', 'posByShop', 'posLinesByProduct', 'soByCompany', 'soByWarehouse', 'soByTeam',
      'invByCompany', 'invByJournal', 'invByTeam', 'movesByLocation', 'movesByProduct', 'reportFields', 'amFields', 'amlFields', 'mvFields', 'sampleInv', 'byUser', 'byLocText', 'byAnalytic', 'byVehicle'];
    var calls = [
      kw('res.company', 'read', [cids], { fields: ['name', 'parent_id'], context: ctx }),
      kw('pos.config', 'search_read', [[]], { fields: ['id', 'name', 'company_id', 'active'], context: ctx }),
      kw('stock.warehouse', 'search_read', [[]], { fields: ['id', 'name', 'code', 'company_id', 'lot_stock_id'], context: ctx }),
      kw('stock.location', 'search_read', [[['usage', '=', 'internal']]], { fields: ['id', 'warehouse_id'], limit: 3000, context: ctx }),
      kw('pos.order', 'search_count', [posDom], { context: ctx }),
      kw('sale.order', 'search_count', [soDom], { context: ctx }),
      kw('account.move', 'search_count', [invDom], { context: ctx }),
      g('pos.order', posDom, 'company_id', ['amount_total:sum']),
      g('pos.order', posDom, 'config_id', ['amount_total:sum']),
      g('pos.order.line', [['order_id.date_order', '>=', since], ['order_id.state', 'in', ['paid', 'done', 'invoiced']]], 'product_id', ['qty:sum', 'price_subtotal_incl:sum']),
      g('sale.order', soDom, 'company_id', ['amount_total:sum']),
      g('sale.order', soDom, 'warehouse_id', ['amount_total:sum']),
      g('sale.order', soDom, 'team_id', ['amount_total:sum']),
      g('account.move', invDom, 'company_id', ['amount_total_signed:sum']),
      g('account.move', invDom, 'journal_id', ['amount_total_signed:sum']),
      g('account.move', invDom, 'team_id', ['amount_total_signed:sum']),
      g('stock.move', mvDom, 'location_id', ['product_uom_qty:sum']),
      g('stock.move', mvDom, 'product_id', ['product_uom_qty:sum']),
      kw('report.pos.order', 'fields_get', [['date', 'config_id', 'product_id', 'product_qty', 'price_total', 'state']], { attributes: ['type'] }),
      kw('account.move', 'fields_get', [], { attributes: ['type', 'relation', 'string', 'store'] }),
      kw('account.move.line', 'fields_get', [], { attributes: ['type', 'relation', 'string', 'store'] }),
      kw('stock.move', 'fields_get', [], { attributes: ['type', 'relation', 'string', 'store'] }),
      kw('account.move', 'search_read', [invDom], { fields: ['name', 'invoice_date', 'invoice_origin', 'ref', 'partner_id', 'team_id', 'journal_id', 'amount_total', 'invoice_user_id'], limit: 3, order: 'id desc', context: ctx }),
      // which of the invoice's fields splits the last 30 days by branch: the cashier user, the Location text,
      // the line's primary analytic account, the line's vehicle
      g('account.move', inv30, 'invoice_user_id', ['amount_total_signed:sum']),
      g('account.move', inv30, 'x_studio_location', ['amount_total_signed:sum']),
      g('account.move.line', aml30, 'analytic_account_id_main', ['price_total:sum', 'quantity:sum']),
      g('account.move.line', aml30, 'vehicle_id', ['price_total:sum', 'quantity:sum'])
    ];
    var res = odooBatch_(c, calls), R = {};
    names.forEach(function (n, i) { R[n] = res[i]; });
    function rows(r, field, amt) {
      if (!odooOk_(r)) return { error: r.__err };
      return (r || []).map(function (x) {
        var k = x[field], a = amt.reduce(function (s, f) { return s || Number(x[f] || x[f + ':sum'] || 0); }, 0);
        return { id: Array.isArray(k) ? k[0] : k, name: Array.isArray(k) ? k[1] : String(k), n: x.__count, amount: Math.round(a * 100) / 100 };
      }).sort(function (p, q) { return q.amount - p.amount; }).slice(0, 200);
    }
    out.companies = odooOk_(R.companies) ? (R.companies || []).map(function (x) { return { id: x.id, name: x.name, parent: x.parent_id ? x.parent_id[0] : null }; }) : [];
    out.warehouses = odooOk_(R.warehouses) ? (R.warehouses || []).map(function (w) { return { id: w.id, name: w.name, code: w.code, company: w.company_id && w.company_id[1] || '', stockLocation: w.lot_stock_id && w.lot_stock_id[0] }; }) : [];
    out.locationsCount = odooOk_(R.locations) ? (R.locations || []).length : 0;
    var locWh = {};
    (odooOk_(R.locations) ? R.locations || [] : []).forEach(function (l) { if (l.warehouse_id) locWh[l.id] = l.warehouse_id[0]; });
    var whQty = {};
    (odooOk_(R.movesByLocation) ? R.movesByLocation || [] : []).forEach(function (g) {
      var lid = g.location_id && g.location_id[0], wh = locWh[lid];
      if (!wh) out.warehouses.forEach(function (w) { if (w.stockLocation === lid) wh = w.id; });
      if (wh) whQty[wh] = (whQty[wh] || 0) + Number(g.product_uom_qty || 0);
    });
    out.warehouses.forEach(function (w) { w.qty = Math.round((whQty[w.id] || 0) * 100) / 100; });
    ['posOrders', 'saleOrders', 'invoices'].forEach(function (k) { out.sources[k] = odooOk_(R[k]) ? R[k] : 'err: ' + R[k].__err; });
    out.sources.posByCompany = rows(R.posByCompany, 'company_id', ['amount_total']);
    out.sources.soByCompany = rows(R.soByCompany, 'company_id', ['amount_total']);
    out.sources.soByWarehouse = rows(R.soByWarehouse, 'warehouse_id', ['amount_total']);
    out.sources.soByTeam = rows(R.soByTeam, 'team_id', ['amount_total']);
    out.sources.invByCompany = rows(R.invByCompany, 'company_id', ['amount_total_signed']);
    out.sources.invByJournal = rows(R.invByJournal, 'journal_id', ['amount_total_signed']);
    out.sources.invByTeam = rows(R.invByTeam, 'team_id', ['amount_total_signed']);
    out.sources.movesByLocation = rows(R.movesByLocation, 'location_id', ['product_uom_qty']);
    out.reportFields = odooOk_(R.reportFields) ? Object.keys(R.reportFields || {}) : [];
    // the fields that could carry the branch: links to a warehouse, a location, an analytic account, a POS,
    // a sales team or a user, plus every custom (x_) field; stored ones only
    function linkFields(fg) {
      if (!odooOk_(fg)) return { error: fg.__err };
      var rel = ['stock.warehouse', 'stock.location', 'account.analytic.account', 'pos.config', 'pos.session', 'crm.team', 'res.users', 'stock.picking', 'stock.picking.type', 'sale.order', 'res.company', 'hr.employee', 'fleet.vehicle'];
      return Object.keys(fg || {}).filter(function (k) { var f = fg[k]; return f.store !== false && ((f.relation && rel.indexOf(f.relation) >= 0) || /^x_/.test(k) || /analytic/.test(k)); })
        .map(function (k) { var f = fg[k]; return k + ':' + f.type + (f.relation ? '>' + f.relation : '') + ' (' + f.string + ')'; });
    }
    out.probe = { invoice: linkFields(R.amFields), invoiceLine: linkFields(R.amlFields), stockMove: linkFields(R.mvFields),
      byUser: rows(R.byUser, 'invoice_user_id', ['amount_total_signed']),
      byLocationText: rows(R.byLocText, 'x_studio_location', ['amount_total_signed']),
      byAnalytic: rows(R.byAnalytic, 'analytic_account_id_main', ['price_total']),
      byVehicle: rows(R.byVehicle, 'vehicle_id', ['price_total']),
      sample: odooOk_(R.sampleInv) ? (R.sampleInv || []).map(function (x) { return { name: x.name, date: x.invoice_date, origin: x.invoice_origin, ref: x.ref, team: x.team_id && x.team_id[1], journal: x.journal_id && x.journal_id[1], user: x.invoice_user_id && x.invoice_user_id[1], amount: x.amount_total }; }) : R.sampleInv };
    out.missing = ['date', 'config_id', 'product_id', 'product_qty', 'price_total', 'state'].filter(function (f) { return out.reportFields.indexOf(f) < 0; });
    // the shops to match: POS shops with their year of sales
    var posShop = rows(R.posByShop, 'config_id', ['amount_total']), byShop = {};
    (Array.isArray(posShop) ? posShop : []).forEach(function (x) { byShop[x.id] = x; });
    out.shops = (odooOk_(R.shops) ? R.shops || [] : []).map(function (s) {
      var x = byShop[s.id] || {};
      return { id: s.id, name: s.name, company: s.company_id && s.company_id[1] || '', active: s.active !== false, amount: x.amount || 0, qty: 0, lines: x.n || 0 };
    });
    var pl = odooOk_(R.posLinesByProduct) ? R.posLinesByProduct || [] : [];
    var mp = odooOk_(R.movesByProduct) ? R.movesByProduct || [] : [];
    var prodMap = {};
    pl.forEach(function (x) { if (x.product_id) prodMap[x.product_id[0]] = { id: x.product_id[0], name: x.product_id[1], qty: Number(x.qty || 0), amount: Math.round(Number(x.price_subtotal_incl || 0) * 100) / 100 }; });
    mp.forEach(function (x) { if (x.product_id && !prodMap[x.product_id[0]]) prodMap[x.product_id[0]] = { id: x.product_id[0], name: x.product_id[1], qty: Number(x.product_uom_qty || 0), amount: 0 }; });
    out.products = Object.keys(prodMap).map(function (k) { return prodMap[k]; }).sort(function (p, q) { return (q.amount - p.amount) || (q.qty - p.qty); }).slice(0, 600);
    out.ok = true;
  } catch (e) { out.ok = false; out.error = odooErr_(e); out.detail = String(e && e.message || '').slice(0, 300); }
  setScriptProp_('ODOO_DISCOVERY', JSON.stringify(out));
  logAudit_('odoo_discover', user.id, out.ok ? (out.shops || []).length + ' shops, ' + (out.products || []).length + ' products, ' + (out.warehouses || []).length + ' warehouses' : out.error);
  var map0 = odooJson_('ODOO_MAP') || { shops: {}, products: {} };
  return out.ok ? { ok: true, discovery: out, map: map0, analyticGuess: odooAnalyticGuesses_(out, map0) } : { ok: false, error: out.error, detail: out.detail };
}

// The matching screen: the last discovery and the saved matches.
function actionAdminGetOdooMap_(req, user) {
  if (!user || (user.role !== 'admin' && user.role !== 'finance')) return { ok: false, error: 'forbidden' };
  var disc = odooJson_('ODOO_DISCOVERY'), map = odooJson_('ODOO_MAP') || { shops: {}, products: {} };
  return { ok: true, discovery: disc, map: map, analyticGuess: odooAnalyticGuesses_(disc, map) };
}

// {shops: {odooShopId: locationId | ''}, products: {odooProductId: productId | ''}}; each id must exist in the app.
function actionAdminSaveOdooMap_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var d = req.data || {}, cur = odooJson_('ODOO_MAP') || { shops: {}, products: {} };
  var locs = Object.create(null), prods = Object.create(null);
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { locs[l.id] = 1; });
  readSheet(SHEETS.PRODUCTS).forEach(function (p) { prods[p.id] = 1; });
  function merge(target, src, valid) {
    if (!src || typeof src !== 'object') return true;
    var keys = safeOwnKeys_(src);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], v = src[k];
      if (!/^\d{1,9}$/.test(k)) return false;
      if (v === '' || v == null) { delete target[k]; continue; }
      if (typeof v !== 'string' || !valid[v]) return false;
      target[k] = v;
    }
    return true;
  }
  var next = { shops: Object.assign(Object.create(null), cur.shops || {}), products: Object.assign(Object.create(null), cur.products || {}) };
  next.warehouses = Object.assign(Object.create(null), cur.warehouses || {});
  next.analytics = Object.assign(Object.create(null), cur.analytics || {});
  if (!merge(next.shops, d.shops, locs) || !merge(next.products, d.products, prods) || !merge(next.warehouses, d.warehouses, locs) || !merge(next.analytics, d.analytics, locs)) return { ok: false, error: 'invalid_input' };
  // the type (car, store or other) worked out by the app can be corrected by hand (2026-12-23, the owner); '' goes back to the name
  var kinds = {}, KT = ['analytics', 'warehouses', 'shops'], KV = Object.assign(Object.create(null), { car: 1, store: 1, other: 1 }), dk = d.kinds || {};
  for (var ki = 0; ki < KT.length; ki++) {
    var kt = KT[ki], tgt = Object.assign(Object.create(null), (cur.kinds || {})[kt] || {});
    if (!merge(tgt, hasOwn_(dk, kt) ? dk[kt] : null, KV)) return { ok: false, error: 'invalid_input' };
    kinds[kt] = Object.assign({}, tgt);
  }
  var save = { kinds: kinds, shops: Object.assign({}, next.shops), warehouses: Object.assign({}, next.warehouses), analytics: Object.assign({}, next.analytics), products: Object.assign({}, next.products), savedAt: new Date().toISOString(), savedBy: user.id };
  setScriptProp_('ODOO_MAP', JSON.stringify(save));
  logAudit_('odoo_map', user.id, Object.keys(save.analytics).length + ' analytic accounts, ' + Object.keys(save.warehouses).length + ' warehouses, ' + Object.keys(save.shops).length + ' shops, ' + Object.keys(save.products).length + ' products' + (d.kinds ? '; type set: ' + JSON.stringify(d.kinds).slice(0, 300) : ''));
  return { ok: true, map: save };
}

// ---------------------------------------------------------------------------------------------------------------
// The variance engine (2026-12-09, the owner: "the best and smartest engine for the variances ... live linked so I
// can search whatever dates based on the filter pane").
//
// Live: nothing is copied. Each request asks Odoo for the period's posted customer invoice lines, grouped inside
// Odoo by branch (the line's primary analytic account) and product, and by branch and day (by month past 92 days),
// invoices and refunds apart so a refund comes off. Four grouped calls, one round trip. The app side is the same
// gross the Sales report shows (cash + card, credit inside), with quantities from product lines; a day typed as an
// amount only has no quantity ("—", never 0). Every Odoo branch or product not matched stays on its own line, so
// the totals always equal Odoo's own.
//
// Branch key: the analytic account. It is matched to an app branch by ODOO_MAP.analytics when saved, else by name
// (the analytic, or the Odoo warehouse of the same name that the admin matched).

var ODOO_VAR_ROLES_ = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'];

// Words of a name, for matching: normalized, letters and digits apart ("qassim2" is qassim + 2), Arabic "ال" taken off
// ("الاجياد" and "اجياد" are one word), Latin "al" dropped. Numbers are kept apart: "العارض 2" is not "العارض".
function odooWords_(s) {
  var t = normalizeName_(String(s || '')).replace(/([0-9])([^0-9\s])/g, '$1 $2').replace(/([^0-9\s])([0-9])/g, '$1 $2');
  var words = [], nums = [];
  t.split(/[^a-z0-9؀-ۿ]+/i).forEach(function (w) {
    if (!w) return;
    if (/^[0-9]+$/.test(w)) { nums.push(String(Number(w))); return; }
    if (/^ال./.test(w) && w.length > 4) w = w.slice(2);
    if (w.length >= 3 && words.indexOf(w) < 0) words.push(w);
  });
  return { words: words, nums: nums };
}
function odooTokens_(s) { return odooWords_(s).words; }
// The words that say where, not which branch: every city name (Makkah's two branches share "مكة"), and "حي".
function odooCityWords_(locs) {
  var set = Object.create(null); set['حي'] = 1; set['branch'] = 1; set['فرع'] = 1;
  var names = []; locs.forEach(function (l) { if (l.city) names.push(l.city); });
  try { readSheet(SHEETS.CITIES).forEach(function (c) { if (c && c.name) names.push(c.name); }); } catch (e) {}
  names.forEach(function (n) { odooWords_(n).words.forEach(function (w) { set[w] = 1; }); });
  return set;
}
// The app branch an Odoo analytic account stands for, when nobody matched it by hand (2026-12-10, the owner saw
// العكيشية's sales counted on الاجياد and العارض 1's on العارض2). Every matched warehouse and every branch name is a
// candidate. A candidate scores the words it shares with the account, city words left out, and only if both carry
// the same number (none counts as 1, so "Al-Ared" is العارض 1 and "Al-Ared 2" is العارض2). The best branch wins only
// when no other branch scores as much; otherwise nothing, and the account stays on its own line for the admin to match.
function odooGuessBranch_(aname, locs, map, disc, cityWords) {
  var cw = cityWords || odooCityWords_(locs), A = odooWords_(aname);
  var aw = A.words.filter(function (w) { return !cw[w]; }), an = A.nums.length ? A.nums.slice().sort().join(',') : '1';
  if (!aw.length) return null;
  var cands = [];
  ((disc && disc.warehouses) || []).forEach(function (w) { var lid = map.warehouses && map.warehouses[w.id]; if (lid) cands.push({ lid: lid, W: odooWords_(w.name) }); });
  function numOf(W) { return W.nums.length ? W.nums.slice().sort().join(',') : '1'; }
  locs.forEach(function (l) { if (l.active !== false) cands.push({ lid: l.id, W: odooWords_(l.name) }); });
  cands = cands.filter(function (c) { return numOf(c.W) === an; });
  // among the names with the same number, a word shared by two branches ("Arar" on three warehouses) says nothing
  var owners = Object.create(null);
  cands.forEach(function (c) { c.W.words.forEach(function (w) { var o = owners[w] || (owners[w] = Object.create(null)); o[c.lid] = 1; }); });
  function telling(w) { return !cw[w] && owners[w] && Object.keys(owners[w]).length === 1; }
  var best = Object.create(null);
  cands.forEach(function (c) {
    var sc = c.W.words.filter(function (w) { return telling(w) && aw.indexOf(w) >= 0; }).length;
    if (sc && (!best[c.lid] || sc > best[c.lid])) best[c.lid] = sc;
  });
  var top = null, topS = 0, tie = false;
  Object.keys(best).forEach(function (lid) { var sc = best[lid]; if (sc > topS) { top = lid; topS = sc; tie = false; } else if (sc === topS) tie = true; });
  return top && !tie ? top : null;
}
// Saved match first (an empty one means "no branch"), then the guess.
function odooAnalyticBranch_(aid, aname, map, locs, disc, cityWords) {
  if (map.analytics && map.analytics[aid] !== undefined) return map.analytics[aid] || null;
  return odooGuessBranch_(aname, locs, map, disc, cityWords);
}
// The guesses for every analytic account the discovery saw, for the matching screen.
function odooAnalyticGuesses_(disc, map) {
  var out = {}, rows = disc && disc.probe && Array.isArray(disc.probe.byAnalytic) ? disc.probe.byAnalytic : [];
  if (!rows.length) return out;
  var locs = readSheet(SHEETS.LOCATIONS), cw = odooCityWords_(locs);
  rows.forEach(function (a) { if (a && a.id != null) { var g = odooGuessBranch_(a.name, locs, map || {}, disc, cw); if (g) out[a.id] = g; } });
  return out;
}

function odooDayOf_(g, key) {
  var r = g.__range && (g.__range[key] || g.__range.date);
  if (r && r.from) return String(r.from).slice(0, 10);
  return null;
}

function actionOdooVariance_(req, user) {
  if (!can_(user, 'odoo_var')) return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var from = String(req.dateFrom || ''), to = String(req.dateTo || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return { ok: false, error: 'invalid_period' };
  var span = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (span > 400) return { ok: false, error: 'period_too_long' };
  var byMonth = span > 92, dkey = byMonth ? 'date:month' : 'date:day';
  var map = odooJson_('ODOO_MAP') || {}, disc = odooJson_('ODOO_DISCOVERY') || {};
  var locs = readSheet(SHEETS.LOCATIONS), locBy = Object.create(null), clusters = Object.create(null);
  locs.forEach(function (l) { locBy[l.id] = l; });
  readSheet(SHEETS.CLUSTERS).forEach(function (x) { clusters[x.id] = x; });
  var prods = Object.create(null); readSheet(SHEETS.PRODUCTS).forEach(function (p) { prods[p.id] = p; });
  // the filter: city, area, branch, product (an app product id)
  function inScope(lid) {
    var l = locBy[lid]; if (!l) return !req.city && !req.clusterId && !req.locationId;
    if (req.locationId && l.id !== req.locationId) return false;
    if (req.clusterId && l.clusterId !== req.clusterId) return false;
    if (req.city && l.city !== req.city) return false;
    return true;
  }
  // ---- Odoo, live ----
  var r1 = odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]]);
  var uid = r1[0]; if (!uid || !odooOk_(uid)) return { ok: false, error: 'odoo_login_failed' };
  var ctx = { tz: ODOO_TZ_, lang: 'en_US' };
  function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]]; }
  function dom(mt) { return [['parent_state', '=', 'posted'], ['display_type', '=', 'product'], ['move_id.move_type', '=', mt], ['date', '>=', from], ['date', '<=', to]]; }
  function g(mt, gb) { return kw('account.move.line', 'read_group', [dom(mt), ['price_total:sum', 'quantity:sum'], gb], { lazy: false, context: ctx }); }
  var res = odooBatch_(c, [g('out_invoice', ['analytic_account_id_main', 'product_id']), g('out_refund', ['analytic_account_id_main', 'product_id']),
    g('out_invoice', ['analytic_account_id_main', dkey]), g('out_refund', ['analytic_account_id_main', dkey])]);
  for (var i = 0; i < res.length; i++) if (!odooOk_(res[i])) return { ok: false, error: 'odoo_refused', detail: res[i].__err };
  // the customer and journal each branch's Odoo invoices use most, to prefill the drafts the export writes (read only;
  // a refusal leaves them blank for the user to fill)
  var useG = null;
  try {
    var dg = function (gb) { return kw('account.move.line', 'read_group', [dom('out_invoice'), ['price_total:sum'], gb], { lazy: false, context: ctx }); };
    useG = odooBatch_(c, [dg(['analytic_account_id_main', 'partner_id']), dg(['analytic_account_id_main', 'journal_id'])]);
    if (!odooOk_(useG[0]) || !odooOk_(useG[1])) useG = null;
  } catch (eU) { if (eU && eU.replay) throw eU; useG = null; }
  var odooTotal = { amount: 0, qty: 0 };
  // cells: key branchKey|productKey and branchKey|day
  var BP = Object.create(null), BD = Object.create(null), names = Object.create(null), anMatch = Object.create(null), unAn = Object.create(null), fromAn = Object.create(null), cityW = odooCityWords_(locs);
  // the Odoo records behind each line, so the export can write drafts Odoo takes as they are (2026-12-16, the owner)
  var anRef = Object.create(null), pRef = Object.create(null);
  function branchKey(an) {
    if (!an) return 'odoo:none';
    var aid = an[0];
    if (!(aid in anMatch)) anMatch[aid] = odooAnalyticBranch_(String(aid), an[1], map, locs, disc, cityW);
    var lid = anMatch[aid];
    if (lid) { var fl = fromAn[lid] || (fromAn[lid] = []); if (fl.indexOf(an[1]) < 0) fl.push(an[1]); var fi = anRef[lid] || (anRef[lid] = []); if (!fi.some(function (x) { return x[0] === aid; })) fi.push([aid, an[1]]); }
    if (!lid) { unAn[aid] = an[1]; names['odoo:a' + aid] = an[1]; return 'odoo:a' + aid; }
    return lid;
  }
  function prodKey(p) {
    if (!p) return 'odoo:p0';
    var pid = map.products && map.products[p[0]];
    if (pid) { if (!pRef[pid]) pRef[pid] = [p[0], p[1]]; return pid; }
    names['odoo:p' + p[0]] = p[1]; return 'odoo:p' + p[0];
  }
  function add(M, k, sign, amt, qty, side) {
    var x = M[k] || (M[k] = { oA: 0, oQ: 0, aA: 0, aQ: 0, aNoQ: 0 });
    if (side === 'o') { x.oA += sign * amt; x.oQ += sign * qty; } else { x.aA += amt; if (qty == null) x.aNoQ += amt; else x.aQ += qty; }
  }
  [[res[0], 1], [res[1], -1]].forEach(function (pair) {
    (pair[0] || []).forEach(function (row) {
      var bk = branchKey(row.analytic_account_id_main), pk = prodKey(row.product_id);
      if (!inScope(bk) || (req.productId && pk !== req.productId)) return;
      var a = Number(row.price_total || 0), q = Number(row.quantity || 0);
      add(BP, bk + '|' + pk, pair[1], a, q, 'o');
      odooTotal.amount += pair[1] * a; odooTotal.qty += pair[1] * q;
    });
  });
  if (!req.productId) [[res[2], 1], [res[3], -1]].forEach(function (pair) {
    (pair[0] || []).forEach(function (row) {
      var bk = branchKey(row.analytic_account_id_main), d = odooDayOf_(row, dkey);
      if (!d || !inScope(bk)) return;
      add(BD, bk + '|' + (byMonth ? d.slice(0, 7) : d), pair[1], Number(row.price_total || 0), Number(row.quantity || 0), 'o');
    });
  });
  // ---- the app, same period and filter ----
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (!e || e.voided || !e.date || e.date < from || e.date > to) return;
    var lid = e.locationId; if (!lid || !inScope(lid)) return;
    var amt = entrySalesTotal_(e); if (!amt) return;
    var pk = e.productId || 'app:none';
    if (req.productId && pk !== req.productId) return;
    var q = e.productId && e.qty != null && e.qty !== '' ? Number(e.qty) : null;
    add(BP, lid + '|' + pk, 1, amt, q, 'a');
    if (!req.productId) add(BD, lid + '|' + (byMonth ? e.date.slice(0, 7) : e.date), 1, amt, q, 'a');
  });
  // ---- roll up ----
  function r2(v) { return Math.round(v * 100) / 100; }
  function fin(x) { var o = { odoo: r2(x.oA), app: r2(x.aA), diff: r2(x.aA - x.oA), odooQty: r2(x.oQ), appQty: r2(x.aQ), qtyDiff: r2(x.aQ - x.oQ), appNoQty: r2(x.aNoQ) };
    o.pct = Math.abs(o.odoo) > 0.005 ? Math.round(o.diff / o.odoo * 1000) / 10 : null; return o; }
  function sumInto(acc, x) { acc.oA += x.oA; acc.oQ += x.oQ; acc.aA += x.aA; acc.aQ += x.aQ; acc.aNoQ += x.aNoQ; }
  var byB = Object.create(null), byP = Object.create(null), byD = Object.create(null), byCity = Object.create(null), T = { oA: 0, oQ: 0, aA: 0, aQ: 0, aNoQ: 0 };
  function z() { return { oA: 0, oQ: 0, aA: 0, aQ: 0, aNoQ: 0 }; }
  Object.keys(BP).forEach(function (k) {
    var p = k.split('|'), x = BP[k];
    sumInto(byB[p[0]] || (byB[p[0]] = z()), x); sumInto(byP[p[1]] || (byP[p[1]] = z()), x); sumInto(T, x);
    var city = locBy[p[0]] ? locBy[p[0]].city || '' : '';
    sumInto(byCity[city] || (byCity[city] = z()), x);
  });
  Object.keys(BD).forEach(function (k) { var p = k.split('|'); sumInto(byD[p[1]] || (byD[p[1]] = z()), BD[k]); });
  function nameOfB(k) { return locBy[k] ? locBy[k].name : names[k] || (k === 'odoo:none' ? '—' : k); }
  function nameOfP(k) { return prods[k] ? prods[k].name : names[k] || (k === 'app:none' ? '' : k === 'odoo:p0' ? '—' : k); }
  var branches = Object.keys(byB).map(function (k) {
    var o = fin(byB[k]), l = locBy[k];
    o.key = k; o.name = nameOfB(k); o.city = l ? l.city || '' : ''; o.clusterId = l ? l.clusterId || null : null;
    o.clusterName = l && clusters[l.clusterId] ? clusters[l.clusterId].name : ''; o.matched = !!l; o.odooNames = fromAn[k] || []; return o;
  }).sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff); });
  var products = Object.keys(byP).map(function (k) { var o = fin(byP[k]); o.key = k; o.name = nameOfP(k); o.matched = !!prods[k]; o.noProduct = k === 'app:none'; return o; })
    .sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff); });
  var cities = Object.keys(byCity).map(function (k) { var o = fin(byCity[k]); o.key = k; o.name = k; return o; }).sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff); });
  var days = Object.keys(byD).sort().map(function (k) { var o = fin(byD[k]); o.key = k; return o; });
  var cells = Object.keys(BP).map(function (k) { var p = k.split('|'), o = fin(BP[k]); o.b = p[0]; o.p = p[1]; return o; });
  var bdays = Object.keys(BD).map(function (k) { var p = k.split('|'), o = fin(BD[k]); o.b = p[0]; o.d = p[1]; return o; });
  // ---- flags: what most needs a look, largest first ----
  var flags = [];
  bdays.forEach(function (x) {
    if (x.odoo > 0.5 && Math.abs(x.app) < 0.005) flags.push({ kind: 'missing_app', b: x.b, d: x.d, amount: x.odoo });
    else if (x.app > 0.5 && Math.abs(x.odoo) < 0.005) flags.push({ kind: 'missing_odoo', b: x.b, d: x.d, amount: x.app });
    else if (Math.abs(x.diff) >= Math.max(100, Math.abs(x.odoo) * 0.05)) flags.push({ kind: 'big_diff', b: x.b, d: x.d, amount: x.diff, odoo: x.odoo, app: x.app });
  });
  cells.forEach(function (x) {
    if (x.p.indexOf('odoo:') === 0 || x.p === 'app:none' || x.appNoQty) return;
    if (Math.abs(x.qtyDiff) < 0.5 && Math.abs(x.diff) >= 1 && x.odooQty > 0) flags.push({ kind: 'price_diff', b: x.b, p: x.p, amount: x.diff, qty: x.odooQty });
  });
  // a branch off on most of its days is a pattern, not a slip
  var offDays = Object.create(null), allDays = Object.create(null);
  bdays.forEach(function (x) { allDays[x.b] = (allDays[x.b] || 0) + 1; if (Math.abs(x.diff) >= Math.max(50, Math.abs(x.odoo) * 0.03)) offDays[x.b] = (offDays[x.b] || 0) + 1; });
  Object.keys(allDays).forEach(function (b) { if (allDays[b] >= 5 && (offDays[b] || 0) / allDays[b] >= 0.6) flags.push({ kind: 'repeat', b: b, days: offDays[b], of: allDays[b], amount: r2(byB[b].aA - byB[b].oA) }); });
  flags.forEach(function (f) { f.bName = nameOfB(f.b); if (f.p) f.pName = nameOfP(f.p); f.amount = r2(f.amount); });
  flags.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
  // a branch or product with no Odoo line in the period: its saved match, named from the last discovery
  var dProd = Object.create(null), dAn = Object.create(null);
  ((disc && disc.products) || []).forEach(function (x) { if (x && x.id != null) dProd[x.id] = x.name; });
  ((disc && disc.probe && Array.isArray(disc.probe.byAnalytic) && disc.probe.byAnalytic) || []).forEach(function (x) { if (x && x.id != null) dAn[x.id] = x.name; });
  Object.keys(map.products || {}).forEach(function (oid) { var pid = map.products[oid]; if (pid && !pRef[pid] && byP[pid]) pRef[pid] = [Number(oid), dProd[oid] || '']; });
  Object.keys(map.analytics || {}).forEach(function (aid) { var lid = map.analytics[aid]; if (lid && !anRef[lid] && byB[lid]) anRef[lid] = [[Number(aid), dAn[aid] || '']]; });
  var odooRef = { products: {}, branches: {}, use: {} };
  // most-used customer and journal per branch key, and over every branch ('*')
  if (useG) [['partner', useG[0], 'partner_id'], ['journal', useG[1], 'journal_id']].forEach(function (u) {
    var best = Object.create(null);
    (u[1] || []).forEach(function (row) {
      var v = row[u[2]]; if (!v) return;
      var n = Number(row.__count || row[u[2] + '_count'] || 0) || 1;
      [branchKey(row.analytic_account_id_main), '*'].forEach(function (bk) {
        var m = best[bk] || (best[bk] = Object.create(null)), x = m[v[0]] || (m[v[0]] = { id: v[0], name: v[1], n: 0 });
        x.n += n;
      });
    });
    Object.keys(best).forEach(function (bk) {
      var top = null; Object.keys(best[bk]).forEach(function (id) { var x = best[bk][id]; if (!top || x.n > top.n) top = x; });
      if (top) (odooRef.use[bk] || (odooRef.use[bk] = {}))[u[0]] = { id: top.id, name: top.name };
    });
  });
  Object.keys(pRef).forEach(function (k) { odooRef.products[k] = { id: pRef[k][0], name: pRef[k][1] }; });
  Object.keys(names).forEach(function (k) { var m = /^odoo:p(\d+)$/.exec(k); if (m) odooRef.products[k] = { id: Number(m[1]), name: names[k] }; });
  Object.keys(anRef).forEach(function (k) { odooRef.branches[k] = anRef[k].map(function (x) { return { id: x[0], name: x[1] }; }); });
  Object.keys(unAn).forEach(function (aid) { odooRef.branches['odoo:a' + aid] = [{ id: Number(aid), name: unAn[aid] }]; });
  // variance cost (2026-12-16, the owner): the quantity difference at the app's unit cost on the period's last day
  // (costOfProduct_, the profit report's rule); only for a cost reader, and only for products in the app
  var costShown = costCanRead_(user);
  if (costShown) {
    var cHist = costHistory_(), cItems = stockItemsById_(), uc = Object.create(null);
    cells.forEach(function (x) {
      var pr = prods[x.p];
      if (!pr || pr.type === 'services') return;
      if (!(x.p in uc)) { var v = 0; try { v = Number(costOfProduct_(pr, to, cHist, prods, cItems)) || 0; } catch (eC) { v = 0; } uc[x.p] = v > 0 ? v : null; }
      if (uc[x.p] == null) return;
      x.unitCost = uc[x.p]; x.varCost = Math.round((Number(x.qtyDiff) || 0) * uc[x.p] * 100) / 100;
    });
  }
  return { ok: true, live: true, at: new Date().toISOString(), from: from, to: to, byMonth: byMonth, odooRef: odooRef, costShown: costShown,
    T: fin(T), cities: cities, branches: branches, products: products, days: days, cells: cells, branchDays: bdays,
    flags: flags.slice(0, 300), flagCount: flags.length,
    unmatched: Object.keys(unAn).map(function (k) { return { id: Number(k), name: unAn[k] }; }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Quantity purchased (Odoo) against quantity sold (the app) (2026-12-09, the owner: "quantity purchased vs quantity
// sold ... very very sensitive, every number must be checked").
//
// Purchased = what physically arrived from vendors: Odoo stock moves in state done, from a vendor location
// (usage supplier) into a branch's internal location, quantity done (every such product is counted in Units).
// Checked live on 2026-12-09: every receipt of Nov 2026 came from a purchase order line, none from a cancelled order.
//   - Returns to vendors: done moves from an internal location back to a vendor location, taken off on the branch
//     they left from.
//   - Cancelled, draft and waiting orders: never counted (they have no done move). A receipt not yet validated is
//     not counted either; a receipt counts on the Riyadh day it was validated.
//   - Vendor bills are not the source: a bill can come before or after the goods and carries no branch.
// Branch: the receipt's location -> its Odoo warehouse -> the app branch saved in ODOO_MAP.warehouses. No guessing
// by name: a warehouse not matched, or a location with no warehouse, keeps its own line.
// Product: ODOO_MAP.products. An Odoo product not matched keeps its own line. Products Odoo does not keep in stock
// (water, fuel, licences...) are listed apart, never in the table.
// Sold = the day-entry product lines' qty, not cancelled, dated in the period (an area batch still with the deputy
// counts, a rejected one is cancelled), as the Inventory report counts sales: credit is inside the lines and is not
// added again. Service products (no stock) are left out. A product line with no quantity, and a day typed as an
// amount only, have no quantity: they are counted apart, never as 0.

var PVS_MAX_DAYS_ = 400;

function pvsUtcBounds_(from, to) {
  // Riyadh is UTC+3 all year: the Riyadh day D runs from D-1 21:00:00 to D 20:59:59 UTC
  var f = new Date(Date.parse(from + 'T00:00:00Z') - 3 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  var t = new Date(Date.parse(to + 'T00:00:00Z') + 21 * 3600000 - 1000).toISOString().replace('T', ' ').slice(0, 19);
  return { from: f, to: t };
}
function pvsRiyadhDay_(utc) {
  var ms = Date.parse(String(utc || '').replace(' ', 'T') + 'Z');
  return isFinite(ms) ? new Date(ms + 3 * 3600000).toISOString().slice(0, 10) : '';
}
function pvsPeriod_(req) {
  var from = String(req.dateFrom || ''), to = String(req.dateTo || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to || !isFinite(Date.parse(from)) || !isFinite(Date.parse(to))) return { error: 'invalid_period' };
  if (Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 > PVS_MAX_DAYS_) return { error: 'period_too_long' };
  return { from: from, to: to };
}
// The Odoo side of a period: receipts and returns, each split into stock-kept and other products
function pvsDomains_(b, storable) {
  var d = [['state', '=', 'done'], ['date', '>=', b.from], ['date', '<=', b.to], ['product_id.is_storable', '=', storable]];
  return {
    rec: d.concat([['location_id.usage', '=', 'supplier'], ['location_dest_id.usage', '=', 'internal']]),
    ret: d.concat([['location_id.usage', '=', 'internal'], ['location_dest_id.usage', '=', 'supplier']])
  };
}
// read_group in one round trip; an Odoo that dropped it gets formatted_read_group in a second
function pvsGroups_(c, uid, specs, ctx) {
  function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]]; }
  var res = odooBatch_(c, specs.map(function (s) {
    return s.read ? kw(s.model, 'search_read', [s.dom], { fields: s.fields, limit: s.limit || 5000, context: ctx })
      : kw(s.model, 'read_group', [s.dom, s.agg || ['quantity:sum'], s.gb], { lazy: false, context: ctx });
  }));
  var redo = [];
  res.forEach(function (r, i) { if (!odooOk_(r) && !specs[i].read && /read_group|has no attribute|not.*(found|exist)|deprecat/i.test(r.__err)) redo.push(i); });
  if (redo.length) {
    var res2 = odooBatch_(c, redo.map(function (i) { var s = specs[i]; return kw(s.model, 'formatted_read_group', [s.dom, s.gb, s.agg || ['quantity:sum']], { context: ctx }); }));
    redo.forEach(function (i, j) { res[i] = res2[j]; });
  }
  return res;
}
function pvsQty_(row) { return Number(row.quantity != null ? row.quantity : row['quantity:sum'] || 0); }
function pvsVal_(row) { return Number(row.value != null ? row.value : row['value:sum'] || 0); }
// Purchase amounts (2026-12-21, the owner): quantity x the purchase order line's untaxed unit price. Every line is SAR,
// in units, with no discount (checked live), so this is the order line's own subtotal. Odoo's stock value (value) can
// differ when the vendor bill's price differs from the order: kept beside it as a check. A receipt with no order line
// takes its stock value and is counted (noPo).
function pvsPoPrices_(c, uid, ctx, ids) {
  function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]]; }
  var out = Object.create(null), jobs = [];
  for (var n = 0; n < ids.length; n += 2000) jobs.push(kw('purchase.order.line', 'read', [ids.slice(n, n + 2000)], { fields: ['price_unit', 'order_id'], context: ctx }));
  var res = jobs.length ? odooBatch_(c, jobs) : [];
  for (var i = 0; i < res.length; i++) { if (!odooOk_(res[i])) return { __err: res[i].__err }; res[i].forEach(function (x) { out[x.id] = x; }); }
  return out;
}
function pvsR2_(v) { return Math.round(v * 100) / 100; }

// A warehouse's own stock location whose parent was cleared in Odoo reports no warehouse (Hafr Al-Atsh, "Stock",
// 2026-12-20: its receipts showed under no branch). The warehouse still names it as its stock location
// (lot_stock_id), so that link is read: Odoo's own record, not a guess. No answer: the places stay as they are.
function pvsLinkStock_(oloc, whs) {
  if (!Array.isArray(whs)) return;
  whs.forEach(function (w) { var l = w.lot_stock_id && oloc[w.lot_stock_id[0]]; if (l && !l.warehouse_id) l.warehouse_id = [w.id, w.name]; });
}
// the app branch an Odoo location belongs to, by its warehouse's saved match only
function pvsPlaceOf_(loc, map, locBy) {
  if (!loc) return { key: 'odoo:l?', name: '?' };
  var wh = loc.warehouse_id;
  if (wh) {
    var lid = map.warehouses && map.warehouses[wh[0]];
    if (lid && locBy[lid]) return { key: lid, wh: wh[0] };
    return { key: 'odoo:w' + wh[0], name: wh[1], wh: wh[0] };
  }
  return { key: 'odoo:l' + loc.id, name: loc.complete_name || String(loc.id) };
}

function pvsAppCtx_(req) {
  var locs = readSheet(SHEETS.LOCATIONS), locBy = Object.create(null), clusters = Object.create(null), prods = Object.create(null);
  locs.forEach(function (l) { locBy[l.id] = l; });
  readSheet(SHEETS.CLUSTERS).forEach(function (x) { clusters[x.id] = x; });
  readSheet(SHEETS.PRODUCTS).forEach(function (p) { prods[p.id] = p; });
  function inScope(lid) {
    var l = locBy[lid]; if (!l) return !req.city && !req.clusterId && !req.locationId;
    if (req.locationId && l.id !== req.locationId) return false;
    if (req.clusterId && l.clusterId !== req.clusterId) return false;
    if (req.city && l.city !== req.city) return false;
    return true;
  }
  return { locBy: locBy, clusters: clusters, prods: prods, inScope: inScope, filtered: !!(req.city || req.clusterId || req.locationId) };
}
// one sold line: {ok:'qty', q} | {ok:'noqty', amt} | {ok:'service'} | null when the line is not a sale in the period
function pvsSaleOf_(e, from, to, prods) {
  if (!e || e.voided || !e.date || e.date < from || e.date > to || !e.locationId) return null;
  if (!e.productId) { var a0 = Number(e.cashSales || 0) + Number(e.posSales || 0); return a0 > 0 ? { ok: 'amountOnly', amt: a0 } : null; }
  var p = prods[e.productId];
  if (p && p.type === 'services') return { ok: 'service' };
  var q = Number(e.qty || 0);
  if (q > 0) return { ok: 'qty', q: q };
  var a = Number(e.cashSales || 0) + Number(e.posSales || 0);
  return a > 0 ? { ok: 'noqty', amt: a } : null;
}

// the app's unit cost of a product on a day (the profit report's own rule), null when it has none
function pvsCostOf_(prods, day) {
  var hist = null, byIdP = null, items = null, memo = Object.create(null);
  return function (pk) {
    if (pk in memo) return memo[pk];
    var pr = prods[pk], v = null;
    if (pr) {
      if (!hist) { hist = costHistory_(); byIdP = Object.create(null); readSheet(SHEETS.PRODUCTS).forEach(function (x) { byIdP[x.id] = x; }); items = stockItemsById_(); }
      try { v = Number(costOfProduct_(byIdP[pk] || pr, day, hist, byIdP, items)) || 0; } catch (eC) { v = 0; }
      if (!(v > 0)) v = null;
    }
    return (memo[pk] = v);
  };
}

// ---- Cost per cylinder per city, from the last vendor invoice (2026-12-20, the owner) ----
// For each city and cylinder product: the latest posted vendor bill dated on or before the period's last day whose
// goods were received in that city. A bill carries no branch: each bill line names its purchase order line, the order
// line's done receipt names the Odoo location, and its warehouse is the app branch (ODOO_MAP, as in this report).
// Unit cost = the invoice's amount for that product in that city / its quantity, before and with VAT (the line's own
// price_subtotal and price_total). Beside it: the last receipt with its order price, because most receipts are billed
// weeks later; and the unit cost saved in the app. Nothing is guessed: a bill with no order line has no city, so it
// is left out and counted (noCity).
var PVS_COST_DAYS_ = 180, PVS_COST_MAX_ = 12000;

function pvsIsCylinder_(pr, name) {
  if (pr) return !!pr.cylinder || ['exchange', 'sell_empty', 'sell_full'].indexOf(pr.stockEffect) >= 0 || /^\s*[اأإآ]ستبدال|فارغ/.test(String(pr.name || ''));
  return /exchange|cylinder/i.test(String(name || '')) && !/regulator/i.test(String(name || ''));
}

// named get...: the server runs it in a read transaction, so a slow Odoo never holds the save lock
function actionOdooLastCosts_(req, user) {
  if (!can_(user, 'odoo_pvs') || !costCanRead_(user)) return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var to = String(req.dateTo || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !isFinite(Date.parse(to))) return { ok: false, error: 'invalid_period' };
  var from = new Date(Date.parse(to) - PVS_COST_DAYS_ * 86400000).toISOString().slice(0, 10), B = pvsUtcBounds_(from, to);
  var map = odooJson_('ODOO_MAP') || {}, A = pvsAppCtx_(req);
  var uid = odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]])[0];
  if (!uid || !odooOk_(uid)) return { ok: false, error: 'odoo_login_failed' };
  var ctx = { tz: ODOO_TZ_, lang: 'en_US', active_test: false };
  function kw(model, method, args, kwargs) { kwargs.context = ctx; return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args, kwargs]]; }
  var recDom = [['state', '=', 'done'], ['location_id.usage', '=', 'supplier'], ['location_dest_id.usage', '=', 'internal'], ['product_id.is_storable', '=', true]];
  var lastDom = recDom.concat([['date', '>=', B.from], ['date', '<=', B.to]]);
  var billDom = [['move_id.move_type', '=', 'in_invoice'], ['parent_state', '=', 'posted'], ['product_id.is_storable', '=', true], ['quantity', '>', 0],
    ['invoice_date', '>=', from], ['invoice_date', '<=', to]];
  var r1 = odooBatch_(c, [
    kw('stock.location', 'search_read', [[['usage', '=', 'internal']]], { fields: ['id', 'complete_name', 'warehouse_id'], limit: 20000 }),
    kw('account.move.line', 'search_read', [billDom], { fields: ['move_id', 'invoice_date', 'partner_id', 'product_id', 'quantity', 'price_subtotal', 'price_total', 'purchase_line_id'], order: 'invoice_date desc, id desc', limit: PVS_COST_MAX_ + 1 }),
    kw('stock.move', 'read_group', [lastDom, ['date:max'], ['location_dest_id', 'product_id']], { lazy: false }),
    kw('stock.warehouse', 'search_read', [[]], { fields: ['id', 'name', 'lot_stock_id'] })
  ]);
  if (!odooOk_(r1[2]) && /read_group|has no attribute|not.*(found|exist)|deprecat/i.test(r1[2].__err))
    r1[2] = odooBatch_(c, [kw('stock.move', 'formatted_read_group', [lastDom, ['location_dest_id', 'product_id'], ['date:max']], {})])[0];
  for (var i = 0; i < 3; i++) if (!odooOk_(r1[i])) return { ok: false, error: 'odoo_refused', detail: r1[i].__err };
  var oloc = Object.create(null); r1[0].forEach(function (l) { oloc[l.id] = l; });
  pvsLinkStock_(oloc, r1[3]);
  var pnames = Object.create(null);
  function prodOf(p) {   // the app product, or the Odoo one when not matched; null when it is not a cylinder
    if (!p) return null;
    var id = map.products && map.products[p[0]], pr = id && A.prods[id] ? A.prods[id] : null;
    if (!pvsIsCylinder_(pr, p[1])) return null;
    var k = pr ? pr.id : 'odoo:p' + p[0]; pnames[k] = pr ? pr.name : p[1]; return k;
  }
  function placeOf(lf) { var pl = pvsPlaceOf_(lf && oloc[lf[0]] ? oloc[lf[0]] : (lf ? { id: lf[0], complete_name: lf[1] } : null), map, A.locBy); return A.inScope(pl.key) ? pl : null; }
  function cityOf(pl) { return A.locBy[pl.key] ? A.locBy[pl.key].city || '' : ''; }
  var bills = r1[1].slice(0, PVS_COST_MAX_).filter(function (x) { return prodOf(x.product_id); });
  var plIds = Object.create(null), noCity = 0; bills.forEach(function (x) { if (x.purchase_line_id) plIds[x.purchase_line_id[0]] = 1; else noCity++; });
  var maxDates = Object.create(null); r1[2].forEach(function (g) { var d = g.date || g['date:max']; if (d && prodOf(g.product_id) && placeOf(g.location_dest_id)) maxDates[String(d).slice(0, 19)] = 1; });
  var ids = Object.keys(plIds).map(Number), jobs = [];
  for (var n = 0; n < ids.length; n += 1500) jobs.push(kw('stock.move', 'search_read', [recDom.concat([['purchase_line_id', 'in', ids.slice(n, n + 1500)]])], { fields: ['purchase_line_id', 'location_dest_id'], limit: 20000 }));
  var nPl = jobs.length, dates = Object.keys(maxDates);
  if (dates.length) jobs.push(kw('stock.move', 'search_read', [recDom.concat([['date', 'in', dates]])], { fields: ['date', 'origin', 'product_id', 'location_dest_id', 'quantity', 'price_unit'], order: 'date desc, id desc', limit: 20000 }));
  var r2 = jobs.length ? odooBatch_(c, jobs) : [];
  for (i = 0; i < r2.length; i++) if (!odooOk_(r2[i])) return { ok: false, error: 'odoo_refused', detail: r2[i].__err };
  // purchase order line -> the places its goods arrived at
  var dest = Object.create(null);
  r2.slice(0, nPl).forEach(function (list) { list.forEach(function (m) { var k = m.purchase_line_id[0], d = dest[k] || (dest[k] = Object.create(null)); if (m.location_dest_id) d[m.location_dest_id[0]] = m.location_dest_id; }); });
  var R = Object.create(null);
  function slot(city, p) { var k = JSON.stringify([city, p]); return R[k] || (R[k] = { city: city, p: p, inv: null, rec: null }); }
  bills.forEach(function (x) {
    if (!x.purchase_line_id) return;
    var d = dest[x.purchase_line_id[0]], pk = prodOf(x.product_id), cities = Object.create(null);
    if (!d) { noCity++; return; }   // billed before its goods arrived
    Object.keys(d).forEach(function (l) { var pl = placeOf(d[l]); if (pl) (cities[cityOf(pl)] || (cities[cityOf(pl)] = Object.create(null)))[A.locBy[pl.key] ? A.locBy[pl.key].name : pl.name || pl.key] = 1; });
    Object.keys(cities).forEach(function (ct) {
      var s = slot(ct, pk), v = s.inv, mid = x.move_id[0];
      if (v && v.id !== mid && (v.date > x.invoice_date || (v.date === x.invoice_date && v.id > mid))) return;
      if (!v || v.id !== mid) v = s.inv = { id: mid, no: '', ref: '', date: x.invoice_date, vendor: x.partner_id ? x.partner_id[1] : '', qty: 0, sub: 0, tot: 0, branches: Object.create(null) };
      v.qty += Number(x.quantity); v.sub += Number(x.price_subtotal || 0); v.tot += Number(x.price_total || 0);
      Object.keys(cities[ct]).forEach(function (b) { v.branches[b] = 1; });
    });
  });
  var VAT = Number(vatRate_()) || 0;
  (r2[nPl] || []).forEach(function (m) {
    var pk = prodOf(m.product_id), pl = pk && placeOf(m.location_dest_id); if (!pl) return;
    var s = slot(cityOf(pl), pk); if (s.rec && s.rec.at >= m.date) return;
    s.rec = { at: m.date, day: pvsRiyadhDay_(m.date), order: m.origin || '', qty: Number(m.quantity || 0), unit: Math.round(Number(m.price_unit || 0) * 100) / 100,
      unitVat: Math.round(Number(m.price_unit || 0) * (1 + VAT) * 100) / 100, branch: A.locBy[pl.key] ? A.locBy[pl.key].name : pl.name || pl.key };
  });
  var costOf = pvsCostOf_(A.prods, to), mids = Object.create(null);
  var rows = Object.keys(R).map(function (k) { return R[k]; }).filter(function (x) { return !req.productId || x.p === req.productId; });
  rows.forEach(function (x) { if (x.inv) mids[x.inv.id] = 1; });
  var heads = Object.create(null), midl = Object.keys(mids).map(Number);
  if (midl.length) {
    var h = odooBatch_(c, [kw('account.move', 'read', [midl], { fields: ['name', 'ref'] })])[0];
    if (!odooOk_(h)) return { ok: false, error: 'odoo_refused', detail: h.__err };
    h.forEach(function (x) { heads[x.id] = x; });
  }
  function r2d(v) { return Math.round(v * 100) / 100; }
  rows = rows.map(function (x) {
    var v = x.inv, o = { city: x.city, p: x.p, pName: pnames[x.p] || x.p, appCost: costOf(x.p), inv: null, rec: x.rec };
    if (v) { var hd = heads[v.id] || {}; o.inv = { no: hd.name || '', ref: hd.ref || '', date: v.date, vendor: v.vendor, qty: Math.round(v.qty * 1000) / 1000, unit: r2d(v.sub / v.qty), unitVat: r2d(v.tot / v.qty), amountVat: r2d(v.tot), branches: Object.keys(v.branches) }; }
    return o;
  }).sort(function (a, b) { return (a.city === '') - (b.city === '') || String(a.city).localeCompare(String(b.city)) || String(a.pName).localeCompare(String(b.pName)); });
  return { ok: true, live: true, at: new Date().toISOString(), to: to, since: from, rows: rows, noCity: noCity, cut: r1[1].length > PVS_COST_MAX_ };
}

function actionOdooPurchVsSold_(req, user) {
  if (!can_(user, 'odoo_pvs')) return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var per = pvsPeriod_(req); if (per.error) return { ok: false, error: per.error };
  var from = per.from, to = per.to, bounds = pvsUtcBounds_(from, to);
  var map = odooJson_('ODOO_MAP') || {}, A = pvsAppCtx_(req);
  var r1 = odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]]);
  var uid = r1[0]; if (!uid || !odooOk_(uid)) return { ok: false, error: 'odoo_login_failed' };
  var ctx = { tz: ODOO_TZ_, lang: 'en_US', active_test: false };
  var S = pvsDomains_(bounds, true), N = pvsDomains_(bounds, false);
  var res = pvsGroups_(c, uid, [
    { model: 'stock.move', dom: S.rec, gb: ['location_dest_id', 'product_id', 'purchase_line_id'], agg: ['quantity:sum', 'value:sum'] },
    { model: 'stock.move', dom: S.ret, gb: ['location_id', 'product_id', 'purchase_line_id'], agg: ['quantity:sum', 'value:sum'] },
    { model: 'stock.move', dom: N.rec, gb: ['product_id'] },
    { model: 'stock.move', dom: N.ret, gb: ['product_id'] },
    { model: 'stock.location', read: true, dom: [['usage', '=', 'internal']], fields: ['id', 'complete_name', 'warehouse_id'], limit: 20000 },
    { model: 'stock.warehouse', read: true, dom: [], fields: ['id', 'name', 'lot_stock_id'] }
  ], ctx);
  for (var i = 0; i < 5; i++) if (!odooOk_(res[i])) return { ok: false, error: 'odoo_refused', detail: res[i].__err };
  var oloc = Object.create(null); (res[4] || []).forEach(function (l) { oloc[l.id] = l; });
  var plSeen = Object.create(null); (res[0] || []).concat(res[1] || []).forEach(function (row) { if (row.purchase_line_id) plSeen[row.purchase_line_id[0]] = 1; });
  var PO = pvsPoPrices_(c, uid, ctx, Object.keys(plSeen).map(Number));
  if (PO.__err) return { ok: false, error: 'odoo_refused', detail: PO.__err };
  pvsLinkStock_(oloc, res[5]);
  var names = Object.create(null), C = Object.create(null);
  function cell(b, p) { var k = b + '|' + p; return C[k] || (C[k] = { b: b, p: p, rec: 0, ret: 0, recMoves: 0, retMoves: 0, sold: 0, soldLines: 0, noQtyLines: 0, noQtyAmount: 0, recAmt: 0, retAmt: 0, recVal: 0, retVal: 0, noPo: 0 }); }
  function prodKey(p) {
    if (!p) return 'odoo:p0';
    var pid = map.products && map.products[p[0]];
    if (pid && A.prods[pid]) return pid;
    names['odoo:p' + p[0]] = p[1]; return 'odoo:p' + p[0];
  }
  var odooT = { rec: 0, ret: 0, recAmt: 0, retAmt: 0, recVal: 0, retVal: 0, noPo: 0 }, hidden = { qty: 0, amount: 0, places: Object.create(null) };
  [[res[0], 'location_dest_id', 'rec'], [res[1], 'location_id', 'ret']].forEach(function (g) {
    (g[0] || []).forEach(function (row) {
      var q = pvsQty_(row), lf = row[g[1]], val = pvsVal_(row), pl0 = row.purchase_line_id && PO[row.purchase_line_id[0]];
      var amt = pl0 ? pvsR2_(q * Number(pl0.price_unit || 0)) : pvsR2_(val), np = pl0 ? 0 : Number(row.__count || 1);
      odooT[g[2]] += q; odooT[g[2] + 'Amt'] += amt; odooT[g[2] + 'Val'] += val; odooT.noPo += np;
      var pl = pvsPlaceOf_(lf && oloc[lf[0]] ? oloc[lf[0]] : (lf ? { id: lf[0], complete_name: lf[1] } : null), map, A.locBy);
      if (pl.name) names[pl.key] = pl.name;
      var pk = prodKey(row.product_id);
      if (!A.inScope(pl.key)) { if (!A.locBy[pl.key]) { hidden.qty += (g[2] === 'rec' ? q : -q); hidden.amount += (g[2] === 'rec' ? amt : -amt); hidden.places[pl.key] = pl.name; } return; }
      if (req.productId && pk !== req.productId) return;
      var x = cell(pl.key, pk);
      x[g[2]] += q; x[g[2] === 'rec' ? 'recMoves' : 'retMoves'] += Number(row.__count || 0);
      x[g[2] + 'Amt'] += amt; x[g[2] + 'Val'] += val; x.noPo += np;
    });
  });
  // products Odoo does not keep in stock: listed apart
  var nonStock = Object.create(null);
  [[res[2], 1], [res[3], -1]].forEach(function (g) {
    (g[0] || []).forEach(function (row) {
      var p = row.product_id; if (!p) return;
      var x = nonStock[p[0]] || (nonStock[p[0]] = { id: p[0], name: p[1], qty: 0 });
      x.qty += g[1] * pvsQty_(row);
    });
  });
  // ---- the app ----
  var appT = { sold: 0, lines: 0, noQtyLines: 0, noQtyAmount: 0, amountOnlyLines: 0, amountOnlyAmount: 0, serviceLines: 0 };
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    var s = pvsSaleOf_(e, from, to, A.prods); if (!s || !A.inScope(e.locationId)) return;
    if (s.ok === 'amountOnly') { if (!req.productId) { appT.amountOnlyLines++; appT.amountOnlyAmount += s.amt; } return; }
    if (req.productId && e.productId !== req.productId) return;
    if (s.ok === 'service') { appT.serviceLines++; return; }
    var x = cell(e.locationId, e.productId);
    if (s.ok === 'qty') { x.sold += s.q; x.soldLines++; appT.sold += s.q; appT.lines++; }
    else { x.noQtyLines++; x.noQtyAmount += s.amt; appT.noQtyLines++; appT.noQtyAmount += s.amt; }
  });
  // ---- roll up ----
  function r3(v) { return Math.round(v * 1000) / 1000; }
  function z() { return { rec: 0, ret: 0, recMoves: 0, retMoves: 0, sold: 0, soldLines: 0, noQtyLines: 0, noQtyAmount: 0, recAmt: 0, retAmt: 0, recVal: 0, retVal: 0, noPo: 0 }; }
  function add(acc, x) { ['rec', 'ret', 'recMoves', 'retMoves', 'sold', 'soldLines', 'noQtyLines', 'noQtyAmount', 'recAmt', 'retAmt', 'recVal', 'retVal', 'noPo'].forEach(function (f) { acc[f] += x[f]; }); return acc; }
  function fin(x) {
    var o = { purchased: r3(x.rec), returned: r3(x.ret), net: r3(x.rec - x.ret), sold: r3(x.sold), receipts: x.recMoves, returns: x.retMoves, soldLines: x.soldLines,
      noQtyLines: x.noQtyLines, noQtyAmount: Math.round(x.noQtyAmount * 100) / 100 };
    o.purchasedAmount = pvsR2_(x.recAmt); o.returnedAmount = pvsR2_(x.retAmt); o.netAmount = pvsR2_(x.recAmt - x.retAmt);
    o.stockValue = pvsR2_(x.recVal - x.retVal); o.noPo = x.noPo; o.avgUnit = Math.abs(o.net) > 0.0005 ? Math.round(o.netAmount / o.net * 10000) / 10000 : null;
    o.diff = r3(o.net - o.sold); o.pct = Math.abs(o.net) > 0.0005 ? Math.round(o.diff / o.net * 1000) / 10 : null; return o;
  }
  var byB = Object.create(null), byP = Object.create(null), byCity = Object.create(null), T = z();
  var cells = Object.keys(C).map(function (k) {
    var x = C[k]; add(byB[x.b] || (byB[x.b] = z()), x); add(byP[x.p] || (byP[x.p] = z()), x); add(T, x);
    var city = A.locBy[x.b] ? A.locBy[x.b].city || '' : ''; add(byCity[city] || (byCity[city] = z()), x);
    var o = fin(x); o.b = x.b; o.p = x.p; return o;
  });
  function bName(k) { return A.locBy[k] ? A.locBy[k].name : names[k] || k; }
  function pName(k) { return A.prods[k] ? A.prods[k].name : names[k] || (k === 'odoo:p0' ? '—' : k); }
  var branches = Object.keys(byB).map(function (k) {
    var o = fin(byB[k]), l = A.locBy[k];
    o.key = k; o.name = bName(k); o.matched = !!l; o.city = l ? l.city || '' : ''; o.clusterName = l && A.clusters[l.clusterId] ? A.clusters[l.clusterId].name : '';
    return o;
  }).sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff) || String(a.name).localeCompare(String(b.name)); });
  var products = Object.keys(byP).map(function (k) { var o = fin(byP[k]); o.key = k; o.name = pName(k); o.matched = !!A.prods[k]; return o; })
    .sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff) || String(a.name).localeCompare(String(b.name)); });
  var cities = Object.keys(byCity).map(function (k) { var o = fin(byCity[k]); o.key = k; o.name = k; return o; }).sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff); });
  cells.forEach(function (o) { o.bName = bName(o.b); o.pName = pName(o.p); });
  // variance cost (2026-12-16, the owner): the quantity difference at the app's unit cost on the period's
  // last day (costOfProduct_, the profit report's own rule). Unit costs carry salaries' neighbours, so only
  // a cost reader gets them; a product with no cost, or not matched to the app, has none (counted apart).
  var showCost = costCanRead_(user), costOf = pvsCostOf_(A.prods, to);
  function vcAdd(acc, o) {
    if (Math.abs(o.diff) < 0.0005) return;
    if (o.unitCost == null) { acc.varCostMissing = (acc.varCostMissing || 0) + 1; return; }
    acc.varCost = Math.round(((acc.varCost || 0) + o.varCost) * 100) / 100;
  }
  if (showCost) {
    var vB = Object.create(null), vP = Object.create(null), vC = Object.create(null), vT = {};
    cells.forEach(function (o) {
      o.unitCost = costOf(o.p);
      o.varCost = o.unitCost == null ? null : Math.round(o.diff * o.unitCost * 100) / 100;
      var city = A.locBy[o.b] ? A.locBy[o.b].city || '' : '';
      [vB[o.b] || (vB[o.b] = {}), vP[o.p] || (vP[o.p] = {}), vC[city] || (vC[city] = {}), vT].forEach(function (acc) { vcAdd(acc, o); });
    });
    function put(o, acc) { acc = acc || {}; o.varCost = acc.varCost || 0; o.varCostMissing = acc.varCostMissing || 0; }
    branches.forEach(function (o) { put(o, vB[o.key]); });
    products.forEach(function (o) { put(o, vP[o.key]); o.unitCost = costOf(o.key); });
    cities.forEach(function (o) { put(o, vC[o.key]); });
  }
  var out = fin(T);
  if (showCost) { out.varCost = vT.varCost || 0; out.varCostMissing = vT.varCostMissing || 0; }
  out.noQtyLines = appT.noQtyLines; out.noQtyAmount = Math.round(appT.noQtyAmount * 100) / 100;
  return { ok: true, live: true, at: new Date().toISOString(), from: from, to: to, utc: bounds, costShown: showCost,
    T: out, cities: cities, branches: branches, products: products, cells: cells,
    // everything Odoo received in the period, whatever the filter: the check that nothing was dropped
    odooAll: { purchased: r3(odooT.rec), returned: r3(odooT.ret), net: r3(odooT.rec - odooT.ret), purchasedAmount: pvsR2_(odooT.recAmt), returnedAmount: pvsR2_(odooT.retAmt),
      netAmount: pvsR2_(odooT.recAmt - odooT.retAmt), stockValue: pvsR2_(odooT.recVal - odooT.retVal), noPo: odooT.noPo },
    hiddenByFilter: A.filtered ? { qty: r3(hidden.qty), amount: pvsR2_(hidden.amount), places: Object.keys(hidden.places).map(function (k) { return { key: k, name: hidden.places[k] }; }) } : null,
    unmatchedBranches: branches.filter(function (b) { return !b.matched; }).map(function (b) { return { key: b.key, name: b.name, net: b.net }; }),
    unmatchedProducts: products.filter(function (p) { return !p.matched; }).map(function (p) { return { key: p.key, name: p.name, net: p.net }; }),
    nonStock: Object.keys(nonStock).map(function (k) { var x = nonStock[k]; x.qty = r3(x.qty); return x; }).filter(function (x) { return x.qty; }).sort(function (a, b) { return b.qty - a.qty; }),
    app: { amountOnlyLines: appT.amountOnlyLines, amountOnlyAmount: Math.round(appT.amountOnlyAmount * 100) / 100, serviceLines: appT.serviceLines } };
}

// The lines behind one cell (branch key, product key): every Odoo receipt and return, and every app sale line.
function actionOdooPurchVsSoldLines_(req, user) {
  if (!can_(user, 'odoo_pvs')) return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var per = pvsPeriod_(req); if (per.error) return { ok: false, error: per.error };
  var from = per.from, to = per.to, bounds = pvsUtcBounds_(from, to);
  var b = String(req.b || ''), p = String(req.p || '');
  if (!b || !p || b.length > 80 || p.length > 80) return { ok: false, error: 'invalid_input' };
  var map = odooJson_('ODOO_MAP') || {}, A = pvsAppCtx_({});
  // the Odoo places of the branch key, and the Odoo products of the product key
  var locDom, m, whIds = [];
  if (A.locBy[b]) {
    var whs = safeOwnKeys_(map.warehouses || {}).filter(function (w) { return map.warehouses[w] === b; }).map(Number);
    whIds = whs; locDom = whs.length ? ['warehouse_id', 'in', whs] : null;
  } else if ((m = /^odoo:w(\d{1,9})$/.exec(b))) { whIds = [Number(m[1])]; locDom = ['warehouse_id', '=', Number(m[1])]; }
  else if ((m = /^odoo:l(\d{1,9})$/.exec(b))) locDom = ['id', '=', Number(m[1])];
  else return { ok: false, error: 'invalid_input' };
  var pids;
  if (A.prods[p]) pids = safeOwnKeys_(map.products || {}).filter(function (k) { return map.products[k] === p; }).map(Number);
  else if ((m = /^odoo:p(\d{1,9})$/.exec(p))) pids = [Number(m[1])];
  else return { ok: false, error: 'invalid_input' };
  var odoo = [];
  if (locDom && pids.length) {
    var r1 = odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]]);
    var uid = r1[0]; if (!uid || !odooOk_(uid)) return { ok: false, error: 'odoo_login_failed' };
    var ctx = { tz: ODOO_TZ_, lang: 'en_US', active_test: false };
    function kw(model, method, args, kwargs) { return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args || [], kwargs || {}]]; }
    var base = [['state', '=', 'done'], ['date', '>=', bounds.from], ['date', '<=', bounds.to], ['product_id', 'in', pids], ['product_id.is_storable', '=', true]];
    var F = ['date', 'reference', 'origin', 'quantity', 'value', 'product_id', 'location_id', 'location_dest_id', 'picking_id', 'purchase_line_id'];
    var dl = locDom.slice(); dl[0] = 'location_dest_id.' + dl[0];
    var sl = locDom.slice(); sl[0] = 'location_id.' + sl[0];
    // and the warehouses' own stock locations, linked or not (pvsLinkStock_)
    var lots = [];
    if (whIds.length) {
      var lw = odooBatch_(c, [kw('stock.warehouse', 'search_read', [[['id', 'in', whIds]]], { fields: ['lot_stock_id'], context: ctx })])[0];
      if (Array.isArray(lw)) lw.forEach(function (w) { if (w.lot_stock_id) lots.push(w.lot_stock_id[0]); });
    }
    dl = lots.length ? ['|', dl, ['location_dest_id', 'in', lots]] : [dl];
    sl = lots.length ? ['|', sl, ['location_id', 'in', lots]] : [sl];
    var res = odooBatch_(c, [
      kw('stock.move', 'search_read', [base.concat([['location_id.usage', '=', 'supplier'], ['location_dest_id.usage', '=', 'internal']], dl)], { fields: F, order: 'date asc, id asc', limit: 5001, context: ctx }),
      kw('stock.move', 'search_read', [base.concat([['location_id.usage', '=', 'internal'], ['location_dest_id.usage', '=', 'supplier']], sl)], { fields: F, order: 'date asc, id asc', limit: 5001, context: ctx })
    ]);
    for (var i = 0; i < res.length; i++) if (!odooOk_(res[i])) return { ok: false, error: 'odoo_refused', detail: res[i].__err };
    if (res[0].length > 5000 || res[1].length > 5000) return { ok: false, error: 'too_many_lines' };
    var plIds = Object.create(null); res[0].concat(res[1]).forEach(function (x) { if (x.purchase_line_id) plIds[x.purchase_line_id[0]] = 1; });
    var PO = pvsPoPrices_(c, uid, ctx, Object.keys(plIds).map(Number));
    if (PO.__err) return { ok: false, error: 'odoo_refused', detail: PO.__err };
    // the vendor on each receipt, from its transfer
    var pk = Object.create(null); res[0].concat(res[1]).forEach(function (x) { if (x.picking_id) pk[x.picking_id[0]] = 1; });
    var partner = Object.create(null), pkIds = Object.keys(pk).map(Number);
    if (pkIds.length) {
      var pr = odooBatch_(c, [kw('stock.picking', 'read', [pkIds], { fields: ['partner_id'], context: ctx })])[0];
      if (odooOk_(pr)) (pr || []).forEach(function (x) { partner[x.id] = x.partner_id ? x.partner_id[1] : ''; });
    }
    [[res[0], 1], [res[1], -1]].forEach(function (g) {
      g[0].forEach(function (x) {
        var po = x.purchase_line_id && PO[x.purchase_line_id[0]], q = Number(x.quantity || 0);
        odoo.push({ id: x.id, day: pvsRiyadhDay_(x.date), at: x.date, kind: g[1] > 0 ? 'receipt' : 'return', qty: Math.round(g[1] * q * 1000) / 1000,
          unitPrice: po ? Number(po.price_unit || 0) : null, amount: g[1] * (po ? pvsR2_(q * Number(po.price_unit || 0)) : pvsR2_(Number(x.value || 0))),
          stockValue: g[1] * pvsR2_(Number(x.value || 0)), noPo: !po,
          ref: x.reference || '', order: x.origin || '', vendor: x.picking_id ? partner[x.picking_id[0]] || '' : '', product: x.product_id ? x.product_id[1] : '',
          place: (g[1] > 0 ? x.location_dest_id : x.location_id || [])[1] || '' });
      });
    });
  }
  var app = [];
  if (A.locBy[b] && A.prods[p]) {
    readSheet(SHEETS.ENTRIES).forEach(function (e) {
      if (e.locationId !== b || e.productId !== p) return;
      var s = pvsSaleOf_(e, from, to, A.prods); if (!s || s.ok === 'service') return;
      app.push({ id: e.id, day: e.date, txNo: e.txNo || '', sourceType: e.sourceType || '', sourceId: e.sourceId || '', qty: s.ok === 'qty' ? s.q : null,
        amount: Math.round((Number(e.cashSales || 0) + Number(e.posSales || 0)) * 100) / 100, batch: !!e.batchId });
    });
    app.sort(function (x, y) { return x.day < y.day ? -1 : x.day > y.day ? 1 : String(x.txNo).localeCompare(String(y.txNo)); });
  }
  return { ok: true, from: from, to: to, b: b, p: p, odoo: odoo, app: app,
    odooNet: Math.round(odoo.reduce(function (s, x) { return s + x.qty; }, 0) * 1000) / 1000,
    odooAmount: pvsR2_(odoo.reduce(function (s, x) { return s + x.amount; }, 0)), odooStockValue: pvsR2_(odoo.reduce(function (s, x) { return s + x.stockValue; }, 0)),
    appSold: Math.round(app.reduce(function (s, x) { return s + (x.qty || 0); }, 0) * 1000) / 1000 };
}

// ---------- The stock in Odoo now, by place and product, and what cannot be right (2026-12-30, the owner) ----------
// Read when asked, never kept: quantities in hand (stock.quant, the source of Odoo's own stock report), Odoo's own
// value of them, and the unit cost. Nothing is written to Odoo and nothing is corrected here.
// Odoo's "iron cylinder" product counts every iron cylinder, full and empty; the "gas exchange iron" product counts
// the gas in the full ones. So gas can never be more than cylinders at a place, and empties = cylinders - gas.
var OSTK_MAX_ = 20000;
var OSTK_USAGE_ = ['internal', 'transit'];

// what a product is, by its name in Odoo or the app: {g: iron|wazfa|fiber|fiber5|null, r: 'gas'|'body'}; null = not a cylinder product
function ostkKind_(names) {
  var n = names.filter(Boolean);
  function has(words) { return n.some(function (x) { return invNameHas_(x, words); }); }
  function word(words) { return n.some(function (x) { return invNameWord_(x, words); }); }
  // a cage carries cylinders, it is not one
  if (has(['منظم', 'regulator', 'توصيل', 'delivery', 'cage', 'قفص', 'اقفاص']) || word(['لي', 'pipe', 'hose', 'valve', 'خرطوم'])) return null;
  var g = null; n.some(function (x) { g = invGroupOf_(x); return !!g; });
  var gas = has(['استبدال', 'تبديل', 'exchange', 'swap', 'refill', 'تعبئه']);
  var body = !gas && (has(['اسطوانه', 'cylinder']) || (!!g && (has(['فارغ']) || word(['empty', 'body']))));
  if (!gas && !body) return null;
  return { g: g ? g.key : null, r: gas ? 'gas' : 'body' };
}

// The checks, on plain figures (tested apart from Odoo).
// way: {place: 1} for stock on its way between places: sent, not received yet, so the gas rule does not apply to it.
// cells: [{b: place, l: Odoo location id, p: product id, q, v}]; prods: {id: {kind, std}}; costs: whether amounts may be shown.
function ostkChecks_(cells, prods, costs, way) {
  var E = 0.0005, out = [], at = Object.create(null), groups = Object.create(null), lone = Object.create(null);
  function r3(v) { return Math.round(v * 1000) / 1000; }
  Object.keys(prods).forEach(function (p) { var k = prods[p].kind; if (k && k.g) (groups[k.g] || (groups[k.g] = { gas: [], body: [] }))[k.r].push(Number(p)); });
  // gas with no cylinder product to hold it, or a cylinder product with no known type: no rule can be checked
  Object.keys(prods).forEach(function (p) { var k = prods[p].kind; if (k && (!k.g || (k.r === 'gas' && !groups[k.g].body.length))) lone[p] = 1; });
  function add(key, c) { var a = at[key] || (at[key] = { b: c.b, l: null, q: Object.create(null), v: Object.create(null) }); a.q[c.p] = (a.q[c.p] || 0) + c.q; a.v[c.p] = (a.v[c.p] || 0) + (c.v || 0); return a; }
  var locsOf = Object.create(null);
  cells.forEach(function (c) { add('b|' + c.b, c); add('l|' + c.b + '|' + c.l, c).l = c.l; (locsOf[c.b] || (locsOf[c.b] = Object.create(null)))[c.l] = 1; });
  function pair(a, g) {
    var G = groups[g], gas = 0, body = 0;
    G.gas.forEach(function (p) { gas += a.q[p] || 0; }); G.body.forEach(function (p) { body += a.q[p] || 0; });
    return { gas: r3(gas), body: r3(body), gap: r3(gas - body) };
  }
  function over(x) { return x.gas > E && x.gap > E; }
  // cars and inner locations holding gas with too few cylinders: one finding for the place, not one for each car
  var inner = Object.create(null), bare = Object.create(null);
  Object.keys(at).forEach(function (key) {
    var a = at[key], place = a.l == null, many = Object.keys(locsOf[a.b]).length > 1;
    var onWay = !!(way && way[a.b]);
    if (!onWay) Object.keys(groups).forEach(function (g) {
      if (!groups[g].gas.length || !groups[g].body.length) return;
      var x = pair(a, g);
      if (!over(x)) return;
      // one location short while the place as a whole is fine: a move between its own locations is missing
      if (!place && (!many || over(pair(at['b|' + a.b], g)))) return;
      if (place) { out.push({ k: 'gasOver', b: a.b, l: null, g: g, gasP: groups[g].gas.filter(function (p) { return Math.abs(a.q[p] || 0) > E; }), bodyP: groups[g].body, gas: x.gas, body: x.body, gap: x.gap }); return; }
      var ik = a.b + '|' + g, I = inner[ik] || (inner[ik] = { k: 'gasOverLoc', b: a.b, l: null, ls: [], g: g, gasP: groups[g].gas, bodyP: groups[g].body, gas: 0, body: 0, gap: 0 });
      I.ls.push([a.l, x.gap]); I.gas = r3(I.gas + x.gas); I.body = r3(I.body + x.body); I.gap = r3(I.gap + x.gap);
    });
    Object.keys(a.q).forEach(function (p) {
      var q = r3(a.q[p]), v = pvsR2_(a.v[p] || 0);
      if (!place) { if (q < -E) out.push({ k: 'neg', b: a.b, l: a.l, p: Number(p), q: q, gap: -q }); return; }
      if (onWay && q > E) out.push({ k: 'onWay', b: a.b, l: null, p: Number(p), q: q, gap: q });
      if (costs && q > E && Math.abs(v) < 0.005 && !(prods[p].std > 0)) (bare[p] || (bare[p] = Object.create(null)))[a.b] = q;
      if (costs && q > -E && v < -0.005) out.push({ k: 'negValue', b: a.b, l: null, p: Number(p), q: q, v: v, gap: -v });
      if (!onWay && lone[p] && Math.abs(q) > E) out.push({ k: 'noPair', b: a.b, l: null, p: Number(p), q: q, gap: Math.abs(q) });
    });
  });
  Object.keys(inner).forEach(function (k) { var I = inner[k]; I.ls = I.ls.sort(function (x, y) { return y[1] - x[1]; }).map(function (x) { return x[0]; }); out.push(I); });
  // a missing cost belongs to the product, so it is said once, with the quantity at each place
  Object.keys(bare).forEach(function (p) { var bs = bare[p], ks = Object.keys(bs), q = r3(ks.reduce(function (s, b) { return s + bs[b]; }, 0)); out.push({ k: 'noCost', b: ks.length === 1 ? ks[0] : null, bs: bs, l: null, p: Number(p), q: q, gap: q }); });
  var ORDER = ['gasOver', 'neg', 'onWay', 'gasOverLoc', 'negValue', 'noCost', 'noPair'];
  return out.sort(function (a, b) { return ORDER.indexOf(a.k) - ORDER.indexOf(b.k) || b.gap - a.gap; });
}

// named get...: a slow Odoo is then read in a read-only transaction and never holds the save lock
function actionOdooStock_(req, user) {
  if (!can_(user, 'scr_inventory')) return { ok: false, error: 'forbidden' };
  var mine = invReadBranches_(user);
  if (mine === false) return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  try { return ostkRead_(c, mine, costCanRead_(user)); }
  catch (e) {
    if (e && e.replay) throw e;   // the server is fetching: the request runs again with the answer
    var code = odooErr_(e);
    // an address that answers but not as Odoo (down, being updated) is unreachable to the person reading
    if (/^odoo_(http_|bad_answer|no_jsonrpc)/.test(code)) code = 'odoo_unreachable';
    var o = { ok: false, error: code };
    if (code === 'odoo_refused') o.detail = String(e.message).replace(/^odoo: /, '');
    return o;
  }
}
function ostkRead_(c, mine, costs) {
  function must(r) { if (!odooOk_(r)) throw new Error(/^odoo_/.test(r.__err) ? r.__err : 'odoo: ' + r.__err); return r; }
  var map = odooJson_('ODOO_MAP') || {}, A = pvsAppCtx_({});
  var uid = must(odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]])[0]);
  if (!uid) throw new Error('odoo_login_failed');
  function kw(model, method, args, kwargs, cid) {
    kwargs.context = { tz: ODOO_TZ_, lang: 'en_US', active_test: false }; if (cid) kwargs.context.allowed_company_ids = [cid];
    return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args, kwargs]];
  }
  var QF = ['location_id', 'product_id', 'quantity', 'company_id'];
  function quants(fields) { return kw('stock.quant', 'search_read', [[['location_id.usage', 'in', OSTK_USAGE_]]], { fields: fields, limit: OSTK_MAX_ + 1, order: 'id' }); }
  var r1 = odooBatch_(c, [
    quants(costs ? QF.concat(['value']) : QF),
    kw('stock.location', 'search_read', [[['usage', 'in', OSTK_USAGE_]]], { fields: ['id', 'name', 'complete_name', 'warehouse_id', 'usage'], limit: OSTK_MAX_ }),
    kw('stock.warehouse', 'search_read', [[]], { fields: ['id', 'name', 'lot_stock_id'] })
  ]);
  // some Odoo users may not read a stock value: then it is worked out from the unit cost
  var odooValue = costs;
  if (costs && !odooOk_(r1[0]) && /value|access|allowed|right|group/i.test(r1[0].__err)) { odooValue = false; r1[0] = odooBatch_(c, [quants(QF)])[0]; }
  var qs = must(r1[0]), oloc = odooById_(must(r1[1]));
  if (qs.length > OSTK_MAX_) return { ok: false, error: 'odoo_too_many' };   // never a total that misses lines
  pvsLinkStock_(oloc, must(r1[2]));
  var at = new Date().toISOString();

  // the products, and their unit cost in each company that holds them
  var ids = Object.create(null), cids = Object.create(null);
  qs.forEach(function (q) { ids[q.product_id[0]] = 1; if (q.company_id) cids[q.company_id[0]] = 1; });
  var idl = Object.keys(ids).map(Number), cl = Object.keys(cids).map(Number), info = Object.create(null), std = Object.create(null);
  if (idl.length) {
    var r2 = odooBatch_(c, [kw('product.product', 'read', [idl], { fields: ['name', 'default_code', 'uom_id'] })].concat(
      costs ? cl.map(function (cid) { return kw('product.product', 'read', [idl], { fields: ['standard_price'] }, cid); }) : []));
    info = odooById_(must(r2[0]));
    r2.slice(1).forEach(function (rows, i) { must(rows).forEach(function (p) { std[cl[i] + '|' + p.id] = Number(p.standard_price) || 0; }); });
  }

  var places = Object.create(null), locs = Object.create(null), cell = Object.create(null), prods = Object.create(null), used = Object.create(null);
  qs.forEach(function (q) {
    var lf = q.location_id, L = oloc[lf[0]] || { id: lf[0], complete_name: lf[1] }, pl = pvsPlaceOf_(L, map, A.locBy);
    var app = A.locBy[pl.key], p = q.product_id[0], qty = Number(q.quantity) || 0;
    var s = costs ? std[(q.company_id ? q.company_id[0] : cl[0]) + '|' + p] || 0 : 0;
    if (!prods[p]) {
      var o = info[p] || {}, aid = map.products && map.products[p], ap = aid && A.prods[aid], nm = o.name || q.product_id[1];
      prods[p] = { id: p, name: nm, code: o.default_code || '', uom: o.uom_id ? o.uom_id[1] : '', app: ap ? ap.name : '', kind: ostkKind_([nm]) || ostkKind_([ap && ap.name]), std: 0 };
    }
    if (s > prods[p].std) prods[p].std = s;
    // every product is known before the scope: gas at a branch that holds no cylinder row at all is still caught
    if (mine && mine.indexOf(pl.key) < 0) return;
    used[p] = 1;
    if (!places[pl.key]) places[pl.key] = { key: pl.key, name: app ? app.name : pl.name, city: app ? app.city || '' : '', matched: !!app, transit: L.usage === 'transit' || (!L.warehouse_id && /transit|عبور/i.test(L.complete_name || '')) };
    locs[L.id] = L.complete_name || L.name || String(L.id);
    var k = pl.key + '|' + L.id + '|' + p, x = cell[k] || (cell[k] = { b: pl.key, l: L.id, p: p, q: 0, v: 0 });
    x.q += qty; if (costs) x.v += odooValue ? Number(q.value) || 0 : qty * s;
  });
  var cells = Object.keys(cell).map(function (k) { var x = cell[k]; x.q = Math.round(x.q * 1000) / 1000; x.v = pvsR2_(x.v); return x; })
    .filter(function (x) { return x.q || x.v; });
  var way = Object.create(null); Object.keys(places).forEach(function (k) { if (places[k].transit) way[k] = 1; });
  var flags = ostkChecks_(cells, prods, costs, way), T = { q: 0, v: 0 };
  cells.forEach(function (x) { T.q += x.q; T.v += x.v; if (!costs) delete x.v; });
  var pl2 = Object.keys(used).map(function (p) { var x = prods[p]; if (!costs) delete x.std; return x; });
  var out = { ok: true, live: true, at: at, costShown: costs, places: Object.keys(places).map(function (k) { return places[k]; }), locs: locs, products: pl2, cells: cells, flags: flags, T: { q: Math.round(T.q * 1000) / 1000 } };
  // a branch with no Odoo warehouse matched to it has no stock to show: said by name, never left as a blank report
  var has = Object.create(null); Object.keys(map.warehouses || {}).forEach(function (w) { has[map.warehouses[w]] = 1; });
  out.missing = Object.keys(A.locBy).filter(function (id) { return A.locBy[id].active !== false && !has[id] && (!mine || mine.indexOf(id) >= 0); }).map(function (id) { return A.locBy[id].name; });
  if (costs) { out.T.v = pvsR2_(T.v); out.valueFrom = odooValue ? 'odoo' : 'cost'; }
  return out;
}

// ---------- The physical counts applied in Odoo (2026-12-30, the owner) ----------
// Odoo keeps no counted figure: applying a count writes one move per line (`is_inventory`) holding only the difference,
// 0 when the line matched. The counted figure is the stock right after that move, so it is worked back exactly: what is
// in hand now, less everything that moved since. Read when asked, never kept; nothing is written to Odoo or to the app's stock.
var OCNT_DAYS_ = 184;       // how far back the list of count days goes
var OCNT_LINES_ = 40000;    // one day's stock lines at most (a busy day has about 9,000)
function ocntDay_(utc) { return new Date(Date.parse(String(utc).replace(' ', 'T') + 'Z') + 108e5).toISOString().slice(0, 10); }   // Riyadh is UTC+3 all year
function ocntUtc_(day, add) { return new Date(Date.parse(day + 'T00:00:00Z') - 108e5 + (add || 0) * 864e5).toISOString().slice(0, 19).replace('T', ' '); }
function actionOdooCounts_(req, user) {
  if (!can_(user, 'scr_inventory')) return { ok: false, error: 'forbidden' };
  var mine = invReadBranches_(user);
  if (mine === false) return { ok: false, error: 'forbidden' };
  var day = req.day ? String(req.day) : '';
  if (day && !invDateOk_(day)) return { ok: false, error: 'invalid_date' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  try { return ocntRead_(c, mine, costCanRead_(user), day); }
  catch (e) {
    if (e && e.replay) throw e;
    var code = odooErr_(e);
    if (/^odoo_(http_|bad_answer|no_jsonrpc)/.test(code)) code = 'odoo_unreachable';
    var o = { ok: false, error: code };
    if (code === 'odoo_refused') o.detail = String(e.message).replace(/^odoo: /, '');
    return o;
  }
}
function ocntRead_(c, mine, costs, day) {
  function must(r) { if (!odooOk_(r)) throw new Error(/^odoo_/.test(r.__err) ? r.__err : 'odoo: ' + r.__err); return r; }
  function r3(v) { return Math.round(v * 1000) / 1000; }
  var map = odooJson_('ODOO_MAP') || {}, A = pvsAppCtx_({});
  var uid = must(odooBatch_(c, [['common', 'authenticate', [c.db, c.login, c.key, {}]]])[0]);
  if (!uid) throw new Error('odoo_login_failed');
  function kw(model, method, args, kwargs) {
    kwargs.context = { tz: ODOO_TZ_, lang: 'en_US', active_test: false };
    return ['object', 'execute_kw', [c.db, uid, c.key, model, method, args, kwargs]];
  }
  var today = todayRiyadh_(), from = ocntUtc_(today, -OCNT_DAYS_);
  if (day && ocntUtc_(day) < from) from = ocntUtc_(day);
  var DONE = [['is_inventory', '=', true], ['state', '=', 'done']];
  function quants() { return kw('stock.quant', 'search_read', [[['location_id.usage', 'in', OSTK_USAGE_]]], { fields: ['location_id', 'product_id', 'quantity'], limit: OSTK_MAX_ + 1, order: 'id' }); }
  var r1 = odooBatch_(c, [
    quants(),
    kw('stock.location', 'search_read', [[['usage', 'in', OSTK_USAGE_]]], { fields: ['id', 'name', 'complete_name', 'warehouse_id', 'usage'], limit: OSTK_MAX_ }),
    kw('stock.warehouse', 'search_read', [[]], { fields: ['id', 'name', 'lot_stock_id'] }),
    kw('stock.move', 'search_read', [DONE.concat([['date', '>=', from]])], { fields: ['date', 'product_id', 'location_id', 'location_dest_id'], limit: OCNT_LINES_ + 1, order: 'date' }),
    kw('stock.quant', 'search_read', [[['location_id.usage', 'in', OSTK_USAGE_], ['inventory_quantity_set', '=', true]]], { fields: ['location_id', 'product_id', 'quantity', 'inventory_quantity'], limit: 2000 })
  ]);
  var qs = must(r1[0]), oloc = odooById_(must(r1[1])), head = must(r1[3]);
  if (qs.length > OSTK_MAX_ || head.length > OCNT_LINES_) return { ok: false, error: 'odoo_too_many' };
  pvsLinkStock_(oloc, must(r1[2]));
  var at = new Date().toISOString(), places = Object.create(null), locs = Object.create(null), P = Object.create(null);

  // where a location belongs, or null when it is not this person's
  function place(id) {
    if (id in P) return P[id];
    var L = oloc[id]; if (!L) return P[id] = null;
    var pl = pvsPlaceOf_(L, map, A.locBy);
    return P[id] = mine && mine.indexOf(pl.key) < 0 ? null : pl;
  }
  function use(id) {
    var pl = place(id), L = oloc[id], app = A.locBy[pl.key];
    if (!places[pl.key]) places[pl.key] = { key: pl.key, name: app ? app.name : pl.name, city: app ? app.city || '' : '', matched: !!app, transit: L.usage === 'transit' || (!L.warehouse_id && /transit|عبور/i.test(L.complete_name || '')) };
    locs[id] = L.complete_name || L.name || String(id);
    return pl.key;
  }
  // a count's own side of the move: into the location (found more) or out of it (found less)
  function side(m) { return oloc[m.location_dest_id[0]] ? { l: m.location_dest_id[0], s: 1 } : { l: m.location_id[0], s: -1 }; }

  // the days with a count, and when each location was last counted
  var days = Object.create(null), last = Object.create(null);
  head.forEach(function (m) {
    var x = side(m), pl = place(x.l); if (!pl) return;
    var d = ocntDay_(m.date), D = days[d] || (days[d] = { d: d, n: 0, k: Object.create(null), b: Object.create(null) }), k = x.l + '|' + m.product_id[0];
    if (!D.k[k]) { D.k[k] = 1; D.n++; }   // a line corrected twice is still one line
    D.b[pl.key] = 1; if (!last[x.l] || last[x.l] < d) last[x.l] = d;
  });
  var list = Object.keys(days).sort().reverse().map(function (d) { return { d: d, n: days[d].n, b: Object.keys(days[d].b).length }; });
  // opened on the newest real count: a day with two corrections is not one
  var top = list.reduce(function (s, x) { return Math.max(s, x.n); }, 0);
  if (!day) day = (list.filter(function (x) { return x.n * 2 > top; })[0] || { d: '' }).d;
  var out = { ok: true, live: true, at: at, day: day, days: list, costShown: costs, places: [], locs: locs, products: [], cells: [], pending: [], uncounted: [], by: [], flags: [] };
  var has = Object.create(null); Object.keys(map.warehouses || {}).forEach(function (w) { has[map.warehouses[w]] = 1; });
  out.missing = Object.keys(A.locBy).filter(function (id) { return A.locBy[id].active !== false && !has[id] && (!mine || mine.indexOf(id) >= 0); }).map(function (id) { return A.locBy[id].name; });

  var cell = Object.create(null), want = Object.create(null), names = Object.create(null);
  if (day && days[day]) {
    var s = ocntUtc_(day), e = ocntUtc_(day, 1), F = ['date', 'product_id', 'location_id', 'location_dest_id', 'quantity', 'create_uid'];
    var dom = DONE.concat([['date', '>=', s], ['date', '<', e]]);
    function moves(fields) { return kw('stock.move', 'search_read', [dom], { fields: fields, limit: OCNT_LINES_ + 1, order: 'date, id' }); }
    // some Odoo users may not read a move's value: then no value is shown, never a guess
    var mv = odooBatch_(c, [moves(costs ? F.concat(['value']) : F)])[0];
    if (costs && !odooOk_(mv) && /value|access|allowed|right|group/i.test(mv.__err)) { costs = out.costShown = false; mv = odooBatch_(c, [moves(F)])[0]; }
    must(mv);
    var who = Object.create(null);
    mv.forEach(function (m) {
      var x = side(m), pl = place(x.l); if (!pl) return;
      var p = m.product_id[0], k = x.l + '|' + p, y = cell[k];
      names[p] = m.product_id[1];
      if (!y) y = cell[k] = { b: use(x.l), l: x.l, p: p, c: 0, d: 0, now: 0, n: 0, t: '', u: 0, id: 0, v: 0 };
      // a line corrected again the same day: the last figure stands, the difference is all of them together
      y.n++; y.d += x.s * (Number(m.quantity) || 0); y.t = m.date; y.id = m.id;
      if (costs) y.v += x.s * Math.abs(Number(m.value) || 0);
      var w = m.create_uid ? m.create_uid[1] : ''; if (!(w in who)) { who[w] = out.by.length; out.by.push(w); } y.u = who[w];
    });
    var ks = Object.keys(cell), lids = Object.create(null), first = e;
    ks.forEach(function (k) { lids[cell[k].l] = 1; if (cell[k].t < first) first = cell[k].t; });
    lids = Object.keys(lids).map(Number);
    var LF = ['date', 'location_id', 'location_dest_id', 'product_id', 'quantity_product_uom', 'move_id'];
    function onHand(rows) { var h = Object.create(null); rows.forEach(function (q) { var k = q.location_id[0] + '|' + q.product_id[0]; h[k] = (h[k] || 0) + (Number(q.quantity) || 0); }); return h; }
    function after(f) { return kw('stock.move.line', 'read_group', [[['state', '=', 'done'], ['date', '>=', e], [f, 'in', lids]], ['quantity_product_uom:sum'], [f, 'product_id']], { lazy: false }); }
    // sales go on while this is read: a line whose stock moved between the two readings is read again
    var h0 = onHand(qs), todo = ks;
    for (var turn = 0; turn < 3 && todo.length; turn++) {
      var jobs = [kw('stock.move.line', 'search_read', [[['state', '=', 'done'], ['date', '>=', first], ['date', '<', e], '|', ['location_id', 'in', lids], ['location_dest_id', 'in', lids]]], { fields: LF, limit: OCNT_LINES_ + 1, order: 'id' })];
      if (day < today) jobs.push(after('location_dest_id'), after('location_id'));
      var r2 = odooBatch_(c, jobs), h1 = onHand(must(odooBatch_(c, [quants()])[0])), since = Object.create(null);
      if (must(r2[0]).length > OCNT_LINES_) return { ok: false, error: 'odoo_too_many' };
      function add(l, p, q) { var k = l + '|' + p; if (cell[k]) since[k] = (since[k] || 0) + q; }
      r2[0].forEach(function (x) {
        var q = Number(x.quantity_product_uom) || 0;
        [[x.location_dest_id, q], [x.location_id, -q]].forEach(function (z) {
          var y = cell[z[0][0] + '|' + x.product_id[0]];
          if (y && (x.date > y.t || (x.date === y.t && x.move_id && x.move_id[0] > y.id))) add(z[0][0], x.product_id[0], z[1]);
        });
      });
      if (r2[1]) must(r2[1]).forEach(function (g) { add(g.location_dest_id[0], g.product_id[0], Number(g.quantity_product_uom) || 0); });
      if (r2[2]) must(r2[2]).forEach(function (g) { add(g.location_id[0], g.product_id[0], -(Number(g.quantity_product_uom) || 0)); });
      todo.forEach(function (k) { cell[k].now = r3(h1[k] || 0); cell[k].c = r3((h1[k] || 0) - (since[k] || 0)); });
      todo = todo.filter(function (k) { return Math.abs((h0[k] || 0) - (h1[k] || 0)) > 0.0005; });
      h0 = h1;
    }
    out.busy = todo.length;   // still selling after three readings: these may be off by the last sale
    out.cells = ks.map(function (k) { var y = cell[k]; y.d = r3(y.d); y.v = pvsR2_(y.v); if (!costs) delete y.v; delete y.id; y.t = y.t.replace(' ', 'T') + 'Z'; want[y.p] = 1; return y; });
  }
  // a location holding stock that this day's count passed over
  var held = Object.create(null), done = Object.create(null); out.cells.forEach(function (y) { done[y.l] = 1; });
  qs.forEach(function (q) { var l = q.location_id[0]; if (Math.abs(Number(q.quantity) || 0) > 0.0005 && !done[l] && place(l)) held[l] = (held[l] || 0) + 1; });
  // (stock on its way between places is not counted on a shelf)
  if (day) out.uncounted = Object.keys(held).filter(function (l) { var L = oloc[l]; return L.usage !== 'transit' && (L.warehouse_id || !/transit|عبور/i.test(L.complete_name || '')); }).map(function (l) { return { b: use(l), l: Number(l), n: held[l], last: last[l] || '' }; });
  // counted in Odoo and not applied: it has not changed the stock yet
  must(r1[4]).forEach(function (q) {
    var l = q.location_id[0], p = q.product_id[0]; if (!place(l)) return;
    names[p] = q.product_id[1]; want[p] = 1;
    out.pending.push({ b: use(l), l: l, p: p, c: r3(Number(q.inventory_quantity) || 0), q: r3(Number(q.quantity) || 0) });
  });
  var ids = Object.keys(want).map(Number), info = ids.length ? odooById_(must(odooBatch_(c, [kw('product.product', 'read', [ids], { fields: ['name', 'uom_id'] })])[0])) : {}, prods = Object.create(null);
  out.products = ids.map(function (p) {
    var o = info[p] || {}, ap = map.products && A.prods[map.products[p]], nm = o.name || names[p];
    return prods[p] = { id: p, name: nm, uom: o.uom_id ? o.uom_id[1] : '', app: ap ? ap.name : '', kind: ostkKind_([nm]) || ostkKind_([ap && ap.name]) };
  });
  out.places = Object.keys(places).map(function (k) { return places[k]; });
  // the count itself cannot be right when it found more gas than cylinders; asked only where both were counted
  var way = Object.create(null), seen = Object.create(null); out.places.forEach(function (x) { if (x.transit) way[x.key] = 1; });
  out.cells.forEach(function (y) { var k = prods[y.p].kind; if (k && k.g) seen[y.b + '|' + k.g + '|' + k.r] = 1; });
  out.flags = ostkChecks_(out.cells.map(function (y) { return { b: y.b, l: y.l, p: y.p, q: y.c }; }), prods, false, way)
    .filter(function (f) { return f.k === 'gasOver' && seen[f.b + '|' + f.g + '|body']; }).map(function (f) { return { b: f.b, g: f.g, gas: f.gas, body: f.body, gap: f.gap }; });
  return out;
}
