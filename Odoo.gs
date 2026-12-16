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
  var save = { shops: Object.assign({}, next.shops), warehouses: Object.assign({}, next.warehouses), analytics: Object.assign({}, next.analytics), products: Object.assign({}, next.products), savedAt: new Date().toISOString(), savedBy: user.id };
  setScriptProp_('ODOO_MAP', JSON.stringify(save));
  logAudit_('odoo_map', user.id, Object.keys(save.analytics).length + ' analytic accounts, ' + Object.keys(save.warehouses).length + ' warehouses, ' + Object.keys(save.shops).length + ' shops, ' + Object.keys(save.products).length + ' products');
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
  if (!user || ODOO_VAR_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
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
  return { ok: true, live: true, at: new Date().toISOString(), from: from, to: to, byMonth: byMonth, odooRef: odooRef,
    T: fin(T), cities: cities, branches: branches, products: products, days: days, cells: cells, branchDays: bdays,
    flags: flags.slice(0, 300), flagCount: flags.length,
    unmatched: Object.keys(unAn).map(function (k) { return { id: Number(k), name: unAn[k] }; }) };
}
