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
  return out.ok ? { ok: true, discovery: out, map: odooJson_('ODOO_MAP') || { shops: {}, products: {} } } : { ok: false, error: out.error, detail: out.detail };
}

// The matching screen: the last discovery and the saved matches.
function actionAdminGetOdooMap_(req, user) {
  if (!user || (user.role !== 'admin' && user.role !== 'finance')) return { ok: false, error: 'forbidden' };
  return { ok: true, discovery: odooJson_('ODOO_DISCOVERY'), map: odooJson_('ODOO_MAP') || { shops: {}, products: {} } };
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
  if (!merge(next.shops, d.shops, locs) || !merge(next.products, d.products, prods) || !merge(next.warehouses, d.warehouses, locs)) return { ok: false, error: 'invalid_input' };
  var save = { shops: Object.assign({}, next.shops), warehouses: Object.assign({}, next.warehouses), products: Object.assign({}, next.products), savedAt: new Date().toISOString(), savedBy: user.id };
  setScriptProp_('ODOO_MAP', JSON.stringify(save));
  logAudit_('odoo_map', user.id, Object.keys(save.warehouses).length + ' warehouses, ' + Object.keys(save.shops).length + ' shops, ' + Object.keys(save.products).length + ' products');
  return { ok: true, map: save };
}
