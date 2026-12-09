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

// What the matching needs, read from Odoo once: shops with a year of sales, the products sold, and the fields.
function actionAdminDiscoverOdoo_(req, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var c = odooConn_();
  if (!c) return { ok: false, error: 'odoo_not_set' };
  var to = Utilities.formatDate(new Date(), ODOO_TZ_, 'yyyy-MM-dd');
  var from = Utilities.formatDate(new Date(Date.now() - 365 * 86400000), ODOO_TZ_, 'yyyy-MM-dd');
  var out = { at: new Date().toISOString(), from: from, to: to };
  try {
    var uid = odooLogin_(c);
    var v = odooRpc_(c, 'common', 'version', []);
    out.version = v && v.server_version || null;
    var want = ['date', 'config_id', 'product_id', 'product_qty', 'price_total', 'price_sub_total', 'state', 'session_id', 'company_id', 'nbr_lines'];
    var fg = odooKw_(c, uid, 'report.pos.order', 'fields_get', [want], { attributes: ['string', 'type'] }) || {};
    out.reportFields = Object.keys(fg);
    out.missing = want.filter(function (f) { return !fg[f]; });
    // every company the API user may see, or a multi-company Odoo answers for the default company only
    var me = (odooKw_(c, uid, 'res.users', 'read', [[uid]], { fields: ['company_ids', 'company_id'] }) || [])[0] || {};
    var cids = me.company_ids || [];
    var ctx = { tz: ODOO_TZ_, active_test: false, allowed_company_ids: cids };
    out.companies = cids.length ? (odooKw_(c, uid, 'res.company', 'read', [cids], { fields: ['name', 'parent_id'], context: ctx }) || []).map(function (x) { return { id: x.id, name: x.name, parent: x.parent_id ? x.parent_id[0] : null }; }) : [];
    var shops = odooKw_(c, uid, 'pos.config', 'search_read', [[]], { fields: ['id', 'name', 'company_id', 'active'], context: ctx }) || [];
    // where the year's sales actually are, if not in POS: orders, sales orders and customer invoices, with the
    // fields that could tell a branch apart (journal, sales team, warehouse, company, analytic)
    out.sources = {};
    function cnt(model, dom) { try { return odooKw_(c, uid, model, 'search_count', [dom], { context: ctx }); } catch (e) { return 'err: ' + String(e && e.message || '').slice(0, 120); } }
    function grp(model, dom, field, amt) {
      try {
        var r = odooKw_(c, uid, model, 'read_group', [dom, [amt + ':sum'], [field]], { lazy: false, context: ctx }) || [];
        return r.map(function (g) { var k = g[field]; return { id: Array.isArray(k) ? k[0] : k, name: Array.isArray(k) ? k[1] : String(k), n: g.__count, amount: Math.round(Number(g[amt] || 0) * 100) / 100 }; })
          .sort(function (x, y) { return y.amount - x.amount; }).slice(0, 80);
      } catch (e) { return 'err: ' + String(e && e.message || '').slice(0, 120); }
    }
    var since = from + ' 00:00:00';
    out.sources.posOrders = cnt('pos.order', [['date_order', '>=', since]]);
    out.sources.saleOrders = cnt('sale.order', [['date_order', '>=', since], ['state', '=', 'sale']]);
    var invDom = [['move_type', 'in', ['out_invoice', 'out_refund']], ['state', '=', 'posted'], ['invoice_date', '>=', from]];
    out.sources.invoices = cnt('account.move', invDom);
    out.sources.invByJournal = grp('account.move', invDom, 'journal_id', 'amount_total_signed');
    out.sources.invByTeam = grp('account.move', invDom, 'team_id', 'amount_total_signed');
    out.sources.invByCompany = grp('account.move', invDom, 'company_id', 'amount_total_signed');
    out.sources.soByWarehouse = grp('sale.order', [['date_order', '>=', since], ['state', '=', 'sale']], 'warehouse_id', 'amount_total');
    out.sources.soByCompany = grp('sale.order', [['date_order', '>=', since], ['state', '=', 'sale']], 'company_id', 'amount_total');
    out.sources.posByCompany = grp('pos.order', [['date_order', '>=', since]], 'company_id', 'amount_total');
    out.sources.soByTeam = grp('sale.order', [['date_order', '>=', since], ['state', '=', 'sale']], 'team_id', 'amount_total');
    var dom = [['date', '>=', from + ' 00:00:00']];
    if (fg.state) dom.push(['state', 'in', ['paid', 'done', 'invoiced']]);
    var amt = fg.price_total ? 'price_total:sum' : 'price_sub_total:sum';
    var byShop = odooGroup_(c, uid, 'report.pos.order', dom, [amt, 'product_qty:sum'], ['config_id'], ctx) || [];
    var sm = {};
    byShop.forEach(function (g) { var k = g.config_id && g.config_id[0]; if (k) sm[k] = g; });
    out.shops = shops.map(function (s) {
      var g = sm[s.id] || {};
      return { id: s.id, name: s.name, company: s.company_id && s.company_id[1] || '', active: s.active !== false,
        amount: Math.round(Number(g.price_total || g.price_sub_total || g['price_total:sum'] || 0) * 100) / 100,
        qty: Number(g.product_qty || g['product_qty:sum'] || 0), lines: Number(g.__count || g.config_id_count || 0) };
    });
    var byProd = odooGroup_(c, uid, 'report.pos.order', dom, [amt, 'product_qty:sum'], ['product_id'], ctx) || [];
    out.products = byProd.filter(function (g) { return g.product_id; }).map(function (g) {
      return { id: g.product_id[0], name: g.product_id[1], qty: Number(g.product_qty || g['product_qty:sum'] || 0),
        amount: Math.round(Number(g.price_total || g.price_sub_total || g['price_total:sum'] || 0) * 100) / 100 };
    }).sort(function (a, b) { return b.amount - a.amount; }).slice(0, 600);
    out.ok = true;
  } catch (e) { out.ok = false; out.error = odooErr_(e); out.detail = String(e && e.message || '').slice(0, 300); }
  setScriptProp_('ODOO_DISCOVERY', JSON.stringify(out));
  logAudit_('odoo_discover', user.id, out.ok ? (out.shops || []).length + ' shops, ' + (out.products || []).length + ' products' : out.error);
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
  if (!merge(next.shops, d.shops, locs) || !merge(next.products, d.products, prods)) return { ok: false, error: 'invalid_input' };
  var save = { shops: Object.assign({}, next.shops), products: Object.assign({}, next.products), savedAt: new Date().toISOString(), savedBy: user.id };
  setScriptProp_('ODOO_MAP', JSON.stringify(save));
  logAudit_('odoo_map', user.id, Object.keys(save.shops).length + ' shops, ' + Object.keys(save.products).length + ' products');
  return { ok: true, map: save };
}
