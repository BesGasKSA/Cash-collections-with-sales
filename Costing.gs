// ---------- Costing and profitability (2026-10-01) ----------
// What each car and each store costs a month, what the branch, the area, the
// city and the head office cost on top, and from those and the day entries:
// the profit of any day or period, from the top line to the bottom line.
//
//   sales as entered                       (cash + card; credit is inside)
//   - VAT inside the prices                (setting salesIncludeVat)
//   = net sales                            top line
//   - cost of goods (qty x unit cost)
//   = GROSS MARGIN
//   - commissions and what was paid out of the takings
//   - the car's or the store's own monthly costs, day by day
//   = CONTRIBUTION MARGIN                  what the car or store itself earns
//   - branch, area, city overheads and head-office G&A
//   = NET PROFIT                           bottom line
//
// This is multi-level contribution margin accounting (profit-centre
// reporting): a cost is charged where it is caused. A car's depreciation,
// insurance and driver are the car's; the branch manager is the branch's;
// G&A is the company's. A level only ever carries its own costs in full; the
// costs of the levels above reach it as a share (by sales, by units sold, or
// equally), so the bottom line can be read at any level and still adds up.
//
// A cost is a monthly amount that runs from a month to a month (or open
// ended). Nothing is edited: a new amount ends the old line the month before
// and starts a new one, and a wrong line is voided with a reason. A day
// carries a month's cost divided by the days of that month.
var COST_GROUPS_ = ['vehicle', 'staff', 'premises', 'operations', 'admin'];
var COST_CENTRES_ = ['car', 'store', 'location', 'cluster', 'city', 'company', 'channel'];
var COST_BASES_ = ['sales', 'qty', 'equal'];
var COST_ROLES_ = ['admin', 'finance', 'accountant'];
var COST_MAX_AMOUNT_ = 100000000;
var COST_GROUP_FIELD_ = { vehicle: 'fixedVehicle', staff: 'fixedStaff', premises: 'fixedPremises', operations: 'fixedOperations', admin: 'fixedAdmin' };
var COST_LEVEL_FIELD_ = { location: 'ovhLocation', cluster: 'ovhCluster', city: 'ovhCity', company: 'ovhCompany' };

// Costs and profit are read by the admin, finance and the accountant; a
// salary is in there. Only admin and finance write (requireManager_).
function costCanRead_(user) { return can_(user, 'profit_view'); }
function requireCostRead_(user) { if (!costCanRead_(user)) throw new Error('forbidden'); }
// prices as typed at the branches hold VAT unless the setting says otherwise
function salesIncludeVat_() { return config_().salesIncludeVat !== false; }
// A unit cost is typed with VAT (the user, 2026-10-06): cost of goods and stock
// values take it out at the rate of the day, since input VAT is recovered.
// On by default; Settings can say costs are typed before VAT.
function costIncludesVat_() { return config_().costIncludeVat !== false; }
function costExVat_(v, date, hist) { v = Number(v || 0); return costIncludesVat_() ? v / (1 + vatRateOn_(date, hist)) : v; }

// ---------- months and days ----------
function costMonthOk_(m) {
  m = String(m == null ? '' : m);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m >= '2020-01' && m <= '2099-12';
}
function costMonthIndex_(m) { return Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1; }
function costMonthOf_(i) { var mo = i % 12 + 1; return Math.floor(i / 12) + '-' + (mo < 10 ? '0' : '') + mo; }
function costDaysIn_(m) { return new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate(); }
function costDateAdd_(d, n) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function costDaysBetween_(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000) + 1; }
function costR4_(n) { return Math.round(n * 10000) / 10000; }
// an amount typed as a number or plain digits, positive, not absurd
function costAmount_(v) {
  if (typeof v !== 'number' && !(typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v))) return null;
  var a = Math.round(Number(v) * 100) / 100;
  return isFinite(a) && a > 0 && a <= COST_MAX_AMOUNT_ ? a : null;
}

// Many new rows in one sheet call instead of one call each: a sheet of 400
// costs took minutes row by row, with every other writer waiting on the lock.
// The caller holds the script lock.
function costAppendMany_(name, rows) {
  if (!rows.length) return [];
  var sh = sheet_(name), now = new Date().toISOString(), vals = [], out = [];
  // transaction numbers come from a counter: take the lock unless the caller holds it
  var lock = scriptLock_(), held = lock.hasLock ? lock.hasLock() : false;
  if (!held) lock.waitLock(30000);
  try {
  rows.forEach(function (obj) {
    var toStore = {};
    safeOwnKeys_(obj).forEach(function (k) { toStore[k] = obj[k]; });
    if (!toStore.id) toStore.id = Utilities.getUuid();
    txStamp_(name, toStore);
    toStore.updatedAt = now;
    vals.push([toStore.id, JSON.stringify(toStore), now]);
    out.push(toStore);
  });
  var first = sh.getLastRow() + 1;
  // a real sheet has a fixed grid: make room before writing past its end
  if (sh.getMaxRows && first + vals.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), first + vals.length - 1 - sh.getMaxRows());
  sh.getRange(first, 1, vals.length, 3).setValues(vals);
  bumpVersion_(name);
  return out;
  } finally { if (!held) { try { lock.releaseLock(); } catch (e) {} } }
}

// ---------- cost types: the catalogue (entity kind cost_type) ----------
// [Arabic name, group, nature, English, Urdu, depreciation]
var COST_TYPE_SEED_ = [
  ['استهلاك المركبة', 'vehicle', 'fixed', 'Vehicle depreciation', 'گاڑی کی فرسودگی', true],
  ['إيجار أو تمويل المركبة', 'vehicle', 'fixed', 'Vehicle lease or financing', 'گاڑی کا کرایہ یا فنانسنگ'],
  ['تأمين المركبة', 'vehicle', 'fixed', 'Vehicle insurance', 'گاڑی کا بیمہ'],
  ['الاستمارة ورخصة السير', 'vehicle', 'fixed', 'Vehicle registration (Istimara)', 'گاڑی کی رجسٹریشن'],
  ['الفحص الدوري', 'vehicle', 'fixed', 'Periodic inspection', 'گاڑی کا معائنہ'],
  ['بطاقة التشغيل', 'vehicle', 'fixed', 'Operating card', 'آپریٹنگ کارڈ'],
  ['وقود', 'vehicle', 'variable', 'Fuel', 'ایندھن'],
  ['صيانة وإصلاح المركبة', 'vehicle', 'variable', 'Vehicle maintenance and repairs', 'گاڑی کی مرمت'],
  ['إطارات', 'vehicle', 'variable', 'Tyres', 'ٹائر'],
  ['زيوت وفلاتر', 'vehicle', 'variable', 'Oil and filters', 'تیل اور فلٹر'],
  ['تتبع المركبات', 'vehicle', 'fixed', 'Vehicle tracking', 'گاڑی کی ٹریکنگ'],
  ['مخالفات مرورية', 'vehicle', 'variable', 'Traffic fines', 'ٹریفک جرمانے'],
  ['غسيل ونظافة المركبة', 'vehicle', 'variable', 'Vehicle washing', 'گاڑی کی دھلائی'],
  ['راتب أساسي', 'staff', 'fixed', 'Basic salary', 'بنیادی تنخواہ'],
  ['بدل سكن', 'staff', 'fixed', 'Housing allowance', 'رہائش الاؤنس'],
  ['بدل نقل', 'staff', 'fixed', 'Transport allowance', 'ٹرانسپورٹ الاؤنس'],
  ['بدلات أخرى', 'staff', 'fixed', 'Other allowances', 'دیگر الاؤنسز'],
  ['عمل إضافي', 'staff', 'variable', 'Overtime', 'اوور ٹائم'],
  ['حوافز وعمولات', 'staff', 'variable', 'Incentives and commissions', 'مراعات اور کمیشن'],
  ['التأمينات الاجتماعية', 'staff', 'fixed', 'Social insurance (GOSI)', 'سوشل انشورنس'],
  ['تأمين طبي', 'staff', 'fixed', 'Medical insurance', 'طبی بیمہ'],
  ['الإقامة ورخصة العمل', 'staff', 'fixed', 'Iqama and work permit', 'اقامہ اور ورک پرمٹ'],
  ['مكافأة نهاية الخدمة', 'staff', 'fixed', 'End of service benefit', 'اختتام ملازمت کا معاوضہ'],
  ['إجازات وتذاكر سفر', 'staff', 'fixed', 'Vacation and air tickets', 'چھٹیاں اور سفری ٹکٹ'],
  ['سكن العمال', 'staff', 'fixed', 'Staff accommodation', 'عملے کی رہائش'],
  ['زي موحد ومعدات سلامة', 'staff', 'variable', 'Uniforms and safety gear', 'یونیفارم اور حفاظتی سامان'],
  ['إيجار المحل', 'premises', 'fixed', 'Shop rent', 'دکان کا کرایہ'],
  ['كهرباء', 'premises', 'variable', 'Electricity', 'بجلی'],
  ['مياه', 'premises', 'variable', 'Water', 'پانی'],
  ['اتصالات وإنترنت', 'premises', 'fixed', 'Telecom and internet', 'ٹیلی کام اور انٹرنیٹ'],
  ['رخصة البلدية', 'premises', 'fixed', 'Municipality licence', 'بلدیہ لائسنس'],
  ['رخصة الدفاع المدني', 'premises', 'fixed', 'Civil defence licence', 'سول ڈیفنس لائسنس'],
  ['صيانة المبنى', 'premises', 'variable', 'Building maintenance', 'عمارت کی مرمت'],
  ['نظافة وحراسة', 'premises', 'fixed', 'Cleaning and security', 'صفائی اور سیکیورٹی'],
  ['تأمين المحل', 'premises', 'fixed', 'Premises insurance', 'دکان کا بیمہ'],
  ['استهلاك تجهيزات المحل', 'premises', 'fixed', 'Depreciation of shop fittings', 'دکان کے سامان کی فرسودگی', true],
  ['رسوم أجهزة نقاط البيع', 'operations', 'fixed', 'POS device fees', 'پی او ایس مشین فیس'],
  ['رسوم بنكية', 'operations', 'variable', 'Bank charges', 'بینک چارجز'],
  ['مطبوعات وقرطاسية', 'operations', 'variable', 'Printing and stationery', 'چھپائی اور اسٹیشنری'],
  ['مصاريف تشغيلية أخرى', 'operations', 'variable', 'Other operating costs', 'دیگر آپریٹنگ اخراجات'],
  ['رواتب الإدارة العامة', 'admin', 'fixed', 'Head office salaries', 'ہیڈ آفس تنخواہیں'],
  ['إيجار المكتب الرئيسي', 'admin', 'fixed', 'Head office rent', 'ہیڈ آفس کا کرایہ'],
  ['أنظمة وبرامج', 'admin', 'fixed', 'Software and systems', 'سافٹ ویئر اور سسٹمز'],
  ['أتعاب مهنية وقانونية', 'admin', 'fixed', 'Professional and legal fees', 'پیشہ ورانہ اور قانونی فیس'],
  ['رسوم حكومية وتراخيص', 'admin', 'fixed', 'Government fees and licences', 'سرکاری فیس اور لائسنس'],
  ['تسويق وإعلان', 'admin', 'variable', 'Marketing and advertising', 'مارکیٹنگ اور اشتہارات'],
  ['مصاريف إدارية أخرى', 'admin', 'variable', 'Other general and administrative costs', 'دیگر انتظامی اخراجات']
];
// The starting catalogue, written once. A name already there is left alone,
// and the English and Urdu come with it so nothing waits on a translation.
// Cost items the Odoo chart of accounts has and the first catalogue did not (owner, 2026-11-13:
// "if needed add some expenses GL to the system"), so every GL that moves net profit has a home.
// Written once like the first set; a name already there is left alone.
var COST_TYPE_SEED_V2_ = [
  ['فوائد التمويل', 'admin', 'fixed', 'Finance costs (loan interest)', 'قرض پر سود'],
  ['الزكاة', 'admin', 'fixed', 'Zakat', 'زکوٰۃ'],
  ['استهلاك وإطفاء الإدارة', 'admin', 'fixed', 'Head office depreciation and amortisation', 'ہیڈ آفس کی فرسودگی اور اطفاء', true],
  ['مخصصات', 'admin', 'variable', 'Provisions', 'پروویژنز'],
  ['سفر عمل وضيافة', 'admin', 'variable', 'Business travel and hospitality', 'کاروباری سفر اور مہمان نوازی'],
  ['إيجار معدات', 'operations', 'fixed', 'Equipment rent', 'آلات کا کرایہ'],
  ['مصاريف الشحن والنقل', 'operations', 'variable', 'Shipping and freight', 'شپنگ اور مال برداری'],
  ['مياه وكهرباء', 'premises', 'variable', 'Water and electricity', 'پانی اور بجلی']
];
function seedCostTypes_(list) {
  list = list || COST_TYPE_SEED_;
  var n = 0;
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var have = Object.create(null), seq = Number(PropertiesService.getScriptProperties().getProperty('SEQ_cost_type') || 0);
    readSheet(SHEETS.COST_TYPES).forEach(function (r) {
      have[normalizeName_(r.name)] = true;
      var m = /^CST-(\d+)$/.exec(String(r.code || ''));
      if (m && Number(m[1]) > seq) seq = Number(m[1]);
    });
    var idx = translationIndex_(), types = [], words = [];
    list.forEach(function (s) {
      if (have[normalizeName_(s[0])]) return;
      seq++;
      var code = String(seq); while (code.length < 4) code = '0' + code;
      var row = { id: Utilities.getUuid(), active: true, name: s[0], group: s[1], nature: s[2], code: 'CST-' + code };
      if (s[5]) row.depreciation = true;
      types.push(row);
      if (!hasOwn_(idx, s[0])) words.push({ src: s[0], en: s[3], ur: s[4], auto: false });
      n++;
    });
    if (types.length) { costAppendMany_(SHEETS.COST_TYPES, types); setScriptProp_('SEQ_cost_type', String(seq)); }
    costAppendMany_(SHEETS.TRANSLATIONS, words);
  } finally { try { lock.releaseLock(); } catch (e) {} }
  return n;
}
function seedCostTypesOnce_() { runOnce_('SEEDED_COST_TYPES', function () { return seedCostTypes_(COST_TYPE_SEED_); }); runOnce_('SEEDED_COST_TYPES_V2', function () { return seedCostTypes_(COST_TYPE_SEED_V2_); }); }

// ---------- a product's unit cost over time ----------
// saveEntity_ calls this when a product's unit cost changes: the sales made
// before today keep the cost they were sold at. The first change also writes
// the cost that stood until then.
function noteProductCost_(saved, before, userId) {
  if (before == null) return;                       // a new product: its cost is simply its cost
  var now = Number(saved.unitCost || 0), was = Number(before || 0);
  if (was === now) return;
  productCostFrom_(saved.id, was, now, todayRiyadh_(), userId);
}
// The cost from a date on. Records dated that day or later are superseded
// (kept, marked voided), so a correction can reach back and a second change
// on one day replaces the first; the first change of all also writes the
// cost that stood until then.
function productCostFrom_(productId, was, now, from, userId) {
  var at = new Date().toISOString(), kept = 0;
  readSheet(SHEETS.PRODUCT_COSTS).forEach(function (r) {
    if (r.productId !== productId || r.voided) return;
    if (String(r.from) >= from) { r.voided = true; r.voidedAt = at; r.voidedBy = userId; writeRow(SHEETS.PRODUCT_COSTS, r); }
    else kept++;
  });
  if (!kept && was > 0 && from > '2000-01-01') writeRow(SHEETS.PRODUCT_COSTS, { productId: productId, unitCost: was, from: '2000-01-01', at: at, by: userId });
  writeRow(SHEETS.PRODUCT_COSTS, { productId: productId, unitCost: now, from: from, at: at, by: userId });
}
// A unit cost that applies from a date (today, or earlier to correct what
// was typed wrong). It becomes the product's cost; the sales before that
// date keep the cost that stood then.
function actionSetProductCost_(req, user) {
  requireManager_(user);
  var from = String(req.from == null ? '' : req.from), cost = Number(req.unitCost);
  if (typeof req.unitCost !== 'number' && !(typeof req.unitCost === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(req.unitCost))) return { ok: false, error: 'invalid_cost' };
  if (!isFinite(cost) || cost < 0 || cost > COST_MAX_AMOUNT_) return { ok: false, error: 'invalid_cost' };
  if (!invDateOk_(from)) return { ok: false, error: 'invalid_date' };
  if (from > todayRiyadh_()) return { ok: false, error: 'future_date' };
  // a cost applies from today on; reaching back re-costs sales already made, so
  // it is a correction and must say why (the user, 2026-10-04)
  var reason = String(req.reason || '').trim().slice(0, 300);
  if (from < todayRiyadh_() && !reason) return { ok: false, error: 'past_needs_reason' };
  cost = Math.round(cost * 10000) / 10000;
  return costLocked_(function () {
    var p = getById_(SHEETS.PRODUCTS, req.productId);
    if (!p) return { ok: false, error: 'not_found' };
    if (p.type === 'services') return { ok: false, error: 'not_inventory' };
    var was = Number(p.unitCost || 0), pBefore = JSON.parse(JSON.stringify(p));
    productCostFrom_(p.id, was, cost, from, user.id);
    p.unitCost = cost;
    p = writeRow(SHEETS.PRODUCTS, p);
    rateChanges_('product', pBefore, p, user.id, { fromDate: from, reason: reason, via: 'set_cost' });
    logAudit_('product_cost_set', user.id, p.id + ' ' + cost + ' ' + from + (reason ? ' (' + reason + ')' : ''));
    return { ok: true, product: p, history: readSheet(SHEETS.PRODUCT_COSTS).filter(function (r) { return r.productId === p.id && !r.voided; }) };
  });
}
function costHistory_() {
  var h = Object.create(null);     // keyed by record ids: never a plain object (CLAUDE.md trap 4)
  readSheet(SHEETS.PRODUCT_COSTS).forEach(function (r) { if (!r.voided) (h[r.productId] = h[r.productId] || []).push(r); });
  Object.keys(h).forEach(function (k) {
    h[k].sort(function (a, b) { return String(a.from).localeCompare(String(b.from)) || String(a.at).localeCompare(String(b.at)); });
  });
  return h;
}
// ---------- an inventory item's costs over time (LPG Task 1b, 2026-10-05) ----------
// A cylinder item has a gas cost (filling one) and a cylinder cost (the empty
// body); a unit item a unit cost. Each is dated in product_costs under
// `stk:<id>#gas|cyl|unit`, so a change never re-costs a day already sold.
var STK_COST_FIELDS_ = { gasCost: 'gas', cylinderCost: 'cyl', unitCost: 'unit' };
function stockCostKey_(id, field) { return 'stk:' + id + '#' + STK_COST_FIELDS_[field]; }
function stockItemsById_() { var m = Object.create(null); readSheet(SHEETS.STOCK_ITEMS).forEach(function (s) { m[s.id] = s; }); return m; }
// one cost of an item on a day: the record in force (known), else the first
// record (a day older than every record), else the item's own figure
function stockItemCostOn_(it, field, date, hist) {
  hist = hist || costHistory_();
  var list = hist[stockCostKey_(it.id, field)];
  if (list && list.length) {
    var v = null;
    for (var i = 0; i < list.length; i++) if (String(list[i].from) <= date) v = Number(list[i].unitCost || 0);
    if (v != null) return { v: v, known: true };
    return { v: Number(list[0].unitCost || 0), known: false };
  }
  return { v: Number(it[field] || 0), known: false };
}
// A cost from a date on: records dated that day or later are superseded (kept,
// voided). The first change also writes the cost that stood until then: since
// the item was created, or for an item made by the setup, since the setup day
// (the days before it keep the sales items' own cost history).
function stockItemCostFrom_(it, field, was, now, from, userId) {
  var key = stockCostKey_(it.id, field), at = new Date().toISOString(), kept = 0;
  readSheet(SHEETS.PRODUCT_COSTS).forEach(function (r) {
    if (r.productId !== key || r.voided) return;
    if (String(r.from) >= from) { r.voided = true; r.voidedAt = at; r.voidedBy = userId; writeRow(SHEETS.PRODUCT_COSTS, r); }
    else kept++;
  });
  var wasFrom = it.fromSetup && it.since ? String(it.since) : '2000-01-01';
  if (!kept && wasFrom < from && (was > 0 || it.fromSetup)) writeRow(SHEETS.PRODUCT_COSTS, { productId: key, stockItemId: it.id, field: field, unitCost: was, from: wasFrom, at: at, by: userId });
  writeRow(SHEETS.PRODUCT_COSTS, { productId: key, stockItemId: it.id, field: field, unitCost: now, from: from, at: at, by: userId });
}
// saveEntity_ calls this when an item's costs change: from today on
function noteStockItemCost_(saved, before, userId) {
  if (!before) return;
  Object.keys(STK_COST_FIELDS_).forEach(function (f) {
    var was = Number(before[f] || 0), now = Number(saved[f] || 0);
    if (was !== now) stockItemCostFrom_(saved, f, was, now, todayRiyadh_(), userId);
  });
}
// A cost of an inventory item from a date (a past date corrects, with a reason)
function actionSetStockItemCost_(req, user) {
  requireManager_(user);
  var field = String(req.field || ''), from = String(req.from == null ? '' : req.from), cost = Number(req.cost);
  if (!hasOwn_(STK_COST_FIELDS_, field)) return { ok: false, error: 'invalid_cost' };
  if (typeof req.cost !== 'number' && !(typeof req.cost === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(req.cost))) return { ok: false, error: 'invalid_cost' };
  if (!isFinite(cost) || cost < 0 || cost > COST_MAX_AMOUNT_) return { ok: false, error: 'invalid_cost' };
  if (!invDateOk_(from)) return { ok: false, error: 'invalid_date' };
  if (from > todayRiyadh_()) return { ok: false, error: 'future_date' };
  var reason = String(req.reason || '').trim().slice(0, 300);
  if (from < todayRiyadh_() && !reason) return { ok: false, error: 'past_needs_reason' };
  cost = Math.round(cost * 10000) / 10000;
  return costLocked_(function () {
    var it = getById_(SHEETS.STOCK_ITEMS, req.stockItemId);
    if (!it) return { ok: false, error: 'not_found' };
    if ((it.kind === 'cylinder') !== (field !== 'unitCost')) return { ok: false, error: 'invalid_cost' };
    var before = JSON.parse(JSON.stringify(it));
    stockItemCostFrom_(it, field, Number(it[field] || 0), cost, from, user.id);
    it[field] = cost;
    it = writeRow(SHEETS.STOCK_ITEMS, it);
    rateChanges_('stock_item', before, it, user.id, { fromDate: from, reason: reason, via: 'set_cost' });
    logAudit_('stock_item_cost_set', user.id, it.id + ' ' + field + ' ' + cost + ' ' + from + (reason ? ' (' + reason + ')' : ''));
    var keys = Object.keys(STK_COST_FIELDS_).map(function (f) { return stockCostKey_(it.id, f); });
    return { ok: true, stockItem: it, history: readSheet(SHEETS.PRODUCT_COSTS).filter(function (r) { return keys.indexOf(r.productId) >= 0 && !r.voided; }) };
  });
}

// What one unit of a sales item cost on a day. Once the inventory items are
// set up, it comes from the item and the effect, dated: exchange = gas (+ the
// cylinder going out - the one coming back, floored at 0, for another type),
// sell_empty = cylinder, sell_full = gas + cylinder, unit = unit cost. On a day
// the item has no record for yet, the sales item's own cost history (the old
// way, below) still decides, so profit for past days does not move.
function costOfProduct_(p, date, hist, byId, items) {
  if (!p || !p.stockItemId || !stockItemsLive_()) return legacyCostOfProduct_(p, date, hist, byId);
  items = items || stockItemsById_();
  var it = items[p.stockItemId];
  if (!it) return legacyCostOfProduct_(p, date, hist, byId);
  hist = hist || costHistory_();
  var cyl = it.kind === 'cylinder';
  var eff = cyl ? (['exchange', 'sell_empty', 'sell_full'].indexOf(p.stockEffect) >= 0 ? p.stockEffect : 'exchange') : 'unit';
  var back = eff === 'exchange' && p.returnItemId && items[p.returnItemId] && items[p.returnItemId].kind === 'cylinder' && p.returnItemId !== it.id ? items[p.returnItemId] : null;
  var parts = eff === 'unit' ? [[it, 'unitCost', 1]] : eff === 'sell_empty' ? [[it, 'cylinderCost', 1]] : eff === 'sell_full' ? [[it, 'gasCost', 1], [it, 'cylinderCost', 1]]
    : back ? [[it, 'gasCost', 1], [it, 'cylinderCost', 1], [back, 'cylinderCost', -1]] : [[it, 'gasCost', 1]];
  var vals = parts.map(function (x) { return stockItemCostOn_(x[0], x[1], date, hist); });
  var sum = 0; vals.forEach(function (v, i) { sum += v.v * parts[i][2]; });
  // a downgrade swap (dearer cylinder taken back) never books a negative cost
  sum = Math.max(0, Math.round(sum * 10000) / 10000);
  if (vals.some(function (v) { return v.known; })) return sum;
  // an item made by the setup did not exist before its day: what the sales item cost then stands, even 0
  if (it.fromSetup && it.since && date < String(it.since)) return legacyCostOfProduct_(p, date, hist, byId || Object.create(null));
  var legacyInputs = (hist[p.id] && hist[p.id].length) || Number(p.unitCost || 0) > 0 || (p.stockOf && byId && byId[p.stockOf]);
  if (legacyInputs) {
    var l = legacyCostOfProduct_(p, date, hist, byId || Object.create(null));
    if (l > 0 || (it.since && date < String(it.since))) return l;
  }
  return sum;
}
// what one unit cost on a day, the old way: the history when there is one (a
// sale older than the first record takes the first cost known), else the
// product's own cost, else the cost of the product it draws from
function legacyCostOfProduct_(p, date, hist, byId) {
  hist = hist || Object.create(null); byId = byId || Object.create(null);
  var list = hist[p.id], own = Number(p.unitCost || 0);
  if (list && list.length) {
    var c = Number(list[0].unitCost || 0);
    for (var i = 0; i < list.length; i++) if (list[i].from <= date) c = Number(list[i].unitCost || 0);
    if (c > 0) return c;
    own = 0;                       // the history says "no cost of its own" for that day: the stock item's applies
  }
  if (own > 0) return own;
  var a = p.stockOf ? byId[p.stockOf] : null;
  if (a && a.id !== p.id) {
    if (p.stockEffect === 'sell_empty') return Number(a.emptyCost || 0);
    var gas = legacyCostOfProduct_(a, date, hist, Object.create(null));
    // an exchange that takes back another cylinder type: the customer leaves with this
    // type's cylinder and the branch keeps theirs, so the difference of the two is a cost
    var back = p.stockEffect === 'exchange' && p.returnOf ? byId[p.returnOf] : null;
    // floored at 0: a downgrade swap (dearer cylinder taken back) must not book a negative cost
    if (back && back.id !== a.id) return Math.max(0, gas + Number(a.emptyCost || 0) - Number(back.emptyCost || 0));
    // a full cylinder sold outright leaves with its cylinder; an exchange keeps it
    return p.stockEffect === 'sell_full' ? gas + Number(a.emptyCost || 0) : gas;
  }
  return 0;
}

// ---------- cost lines ----------
// the place a cost is charged to, or null
function costCentre_(type, id) {
  if (COST_CENTRES_.indexOf(type) < 0) return null;
  if (type === 'company') return { type: 'company', id: 'company' };
  if (type === 'city') {
    var key = normalizeName_(String(id == null ? '' : id));
    if (!key) return null;
    var loc = readSheet(SHEETS.LOCATIONS).filter(function (l) { return l.city && normalizeName_(l.city) === key; })[0];
    if (loc) return { type: 'city', id: loc.city };
    var city = readSheet(SHEETS.CITIES).filter(function (c) { return c.name && normalizeName_(c.name) === key; })[0];
    return city ? { type: 'city', id: city.name } : null;
  }
  var sheet = { car: SHEETS.CARS, store: SHEETS.STORES, location: SHEETS.LOCATIONS, cluster: SHEETS.CLUSTERS, channel: SHEETS.CHANNELS }[type];
  var row = getById_(sheet, id);
  return row ? { type: type, id: row.id } : null;
}
// one line's fields checked and normalised
function costCheckLine_(r) {
  r = r || {};
  var centre = costCentre_(String(r.centreType || ''), r.centreId);
  if (!centre) return { error: 'invalid_centre' };
  var type = getById_(SHEETS.COST_TYPES, r.typeId);
  if (!type || type.active === false) return { error: 'invalid_type' };
  var from = String(r.fromMonth == null ? '' : r.fromMonth);
  if (!costMonthOk_(from)) return { error: 'invalid_month' };
  var oneOff = r.oneOff === true;
  var to = oneOff ? from : (r.toMonth == null || r.toMonth === '' ? null : String(r.toMonth));
  if (to != null && (!costMonthOk_(to) || to < from)) return { error: 'invalid_month' };
  var amount, asset = null;
  if (r.asset != null && r.asset !== '') {
    // depreciation, straight line: (cost - what it will sell for) / months of use
    if (typeof r.asset !== 'object' || Array.isArray(r.asset)) return { error: 'invalid_input' };
    var cost = costAmount_(r.asset.cost), life = Number(r.asset.lifeMonths);
    var residual = r.asset.residual == null || r.asset.residual === '' ? 0 : Number(r.asset.residual);
    if (cost == null || !isFinite(residual) || residual < 0 || residual >= cost || !(life >= 1 && life <= 600) || Math.floor(life) !== life) return { error: 'invalid_asset' };
    amount = Math.round((cost - residual) / life * 100) / 100;
    if (!(amount > 0)) return { error: 'invalid_asset' };
    asset = { cost: cost, residual: Math.round(residual * 100) / 100, lifeMonths: life };
    var last = costMonthIndex_(from) + life - 1;
    if (last > costMonthIndex_('2099-12')) return { error: 'invalid_month' };
    to = costMonthOf_(last); oneOff = false;
  } else {
    amount = costAmount_(r.amount);
    if (amount == null) return { error: 'amount_required' };
  }
  var emp = null;
  if (r.employeeUserId) {
    var u = getById_(SHEETS.USERS, r.employeeUserId);
    if (!u) return { error: 'invalid_input' };
    emp = u.id;
  }
  return { line: {
    centreType: centre.type, centreId: centre.id, typeId: type.id, amount: amount, fromMonth: from, toMonth: to, oneOff: oneOff,
    label: String(r.label == null ? '' : r.label).replace(/\s+/g, ' ').trim().slice(0, 80), employeeUserId: emp, asset: asset,
    note: String(r.note == null ? '' : r.note).slice(0, 300)
  } };
}
// what tells two lines of one type on one place apart: a label or a person
function costLineKey_(l) { return [l.centreType, l.centreId, l.typeId, normalizeName_(l.label || ''), l.employeeUserId || ''].join('|'); }
function costActiveIn_(l, m) { return l.fromMonth <= m && (l.toMonth == null || l.toMonth >= m); }
// the same line twice, or two running lines of one type that overlap
function costClash_(line, lines) {
  var key = costLineKey_(line);
  for (var i = 0; i < lines.length; i++) {
    var x = lines[i];
    if (x.voided || costLineKey_(x) !== key) continue;
    if (x.fromMonth === line.fromMonth && (x.toMonth || null) === (line.toMonth || null) && Number(x.amount) === line.amount) return 'duplicate_line';
    if (x.oneOff || line.oneOff) continue;
    var endsX = x.toMonth || '9999-12', endsL = line.toMonth || '9999-12';
    if (x.fromMonth <= endsL && line.fromMonth <= endsX) return 'overlap_line';
  }
  return null;
}
function costRow_(line, user, extra) {
  var row = { id: Utilities.getUuid(), voided: false, createdBy: user.id, createdAt: new Date().toISOString() };
  safeOwnKeys_(line).forEach(function (k) { row[k] = line[k]; });
  safeOwnKeys_(extra || {}).forEach(function (k) { row[k] = extra[k]; });
  return row;
}
function costWrite_(line, user, extra) { return costAppendMany_(SHEETS.COST_LINES, [costRow_(line, user, extra)])[0]; }
function costLocked_(fn) {
  var lock = scriptLock_();
  lock.waitLock(30000);
  try { freshenExec_(); return fn(); } finally { try { lock.releaseLock(); } catch (e) {} }
}

function actionListCosts_(req, user) {
  requireCostRead_(user);
  var lines = readSheet(SHEETS.COST_LINES);
  if (!req.includeVoided) lines = lines.filter(function (l) { return !l.voided; });
  return { ok: true, types: readSheet(SHEETS.COST_TYPES), lines: lines, productCosts: readSheet(SHEETS.PRODUCT_COSTS).filter(function (r) { return !r.voided; }) };
}

function actionSaveCostLine_(req, user) {
  requirePerm_(user, 'costs_edit');
  var c = costCheckLine_(req);
  if (c.error) return { ok: false, error: c.error };
  return costLocked_(function () {
    var clash = costClash_(c.line, readSheet(SHEETS.COST_LINES));
    if (clash) return { ok: false, error: clash };
    var line = costWrite_(c.line, user);
    logAudit_('cost_line_add', user.id, line.id);
    return { ok: true, line: line };
  });
}

// A new amount from a month on: the old line ends the month before and a new
// one starts, so the months already reported keep their figures. From the
// line's own first month it is a correction: the old line is voided.
function costChange_(old, fromMonth, amount, user, batch) {
  var next = { centreType: old.centreType, centreId: old.centreId, typeId: old.typeId, amount: amount, fromMonth: fromMonth, toMonth: old.toMonth || null,
    oneOff: false, label: old.label || '', employeeUserId: old.employeeUserId || null, asset: null, note: old.note || '' };
  var now = new Date().toISOString();
  if (fromMonth === old.fromMonth) {
    old.voided = true; old.voidReason = 'replaced'; old.voidedBy = user.id; old.voidedAt = now;
  } else {
    old.toMonth = costMonthOf_(costMonthIndex_(fromMonth) - 1); old.endedBy = user.id; old.endedAt = now;
  }
  var ended = writeRow(SHEETS.COST_LINES, old);
  if (batch) { batch.push(costRow_(next, user, { replaces: old.id })); return { ended: ended, line: null }; }
  var line = costWrite_(next, user, { replaces: old.id });
  return { ended: ended, line: line };
}
function actionChangeCostLine_(req, user) {
  requirePerm_(user, 'costs_edit');
  var from = String(req.fromMonth == null ? '' : req.fromMonth), amount = costAmount_(req.amount);
  if (!costMonthOk_(from)) return { ok: false, error: 'invalid_month' };
  if (amount == null) return { ok: false, error: 'amount_required' };
  return costLocked_(function () {
    var old = getById_(SHEETS.COST_LINES, req.id);
    if (!old) return { ok: false, error: 'not_found' };
    if (old.voided) return { ok: false, error: 'already_voided' };
    // depreciation follows its asset and a one-month cost is one month: void and enter again
    if (old.asset || old.oneOff) return { ok: false, error: 'line_fixed' };
    if (from < old.fromMonth || (old.toMonth && from > old.toMonth)) return { ok: false, error: 'invalid_month' };
    if (amount === Number(old.amount)) return { ok: false, error: 'duplicate_line' };
    var res = costChange_(old, from, amount, user);
    logAudit_('cost_line_change', user.id, old.id + ' → ' + res.line.id + ' (' + from + ')');
    return { ok: true, line: res.line, ended: res.ended };
  });
}

function actionEndCostLine_(req, user) {
  requirePerm_(user, 'costs_edit');
  var to = String(req.toMonth == null ? '' : req.toMonth);
  if (!costMonthOk_(to)) return { ok: false, error: 'invalid_month' };
  return costLocked_(function () {
    var line = getById_(SHEETS.COST_LINES, req.id);
    if (!line) return { ok: false, error: 'not_found' };
    if (line.voided) return { ok: false, error: 'already_voided' };
    // a one-month cost is its month: void it and enter it again
    if (line.oneOff) return { ok: false, error: 'line_fixed' };
    if (to < line.fromMonth) return { ok: false, error: 'invalid_month' };
    // an ended line may stop earlier, never run on past its end unless nothing
    // else of its kind runs there; depreciation never outlives its asset
    if (line.toMonth && to > line.toMonth) {
      if (line.asset) return { ok: false, error: 'invalid_month' };
      var longer = {}; safeOwnKeys_(line).forEach(function (k) { longer[k] = line[k]; }); longer.toMonth = to; longer.amount = Number(line.amount);
      var clash = costClash_(longer, readSheet(SHEETS.COST_LINES).filter(function (l) { return l.id !== line.id; }));
      if (clash) return { ok: false, error: 'overlap_line' };
    }
    line.toMonth = to; line.endedBy = user.id; line.endedAt = new Date().toISOString();
    line = writeRow(SHEETS.COST_LINES, line);
    logAudit_('cost_line_end', user.id, line.id + ' ' + to);
    return { ok: true, line: line };
  });
}

function actionVoidCostLine_(req, user) {
  requirePerm_(user, 'costs_edit');
  var reason = String(req.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  return costLocked_(function () {
    var line = getById_(SHEETS.COST_LINES, req.id);
    if (!line) return { ok: false, error: 'not_found' };
    if (line.voided) return { ok: false, error: 'already_voided' };
    line.voided = true; line.voidReason = reason.slice(0, 300); line.voidedBy = user.id; line.voidedAt = new Date().toISOString();
    line = writeRow(SHEETS.COST_LINES, line);
    logAudit_('cost_line_void', user.id, line.id);
    return { ok: true, line: line };
  });
}

// A sheet of costs for one month, all or nothing. A row whose running line is
// already there with the same amount is skipped, with another amount it is a
// change from that month, so the same sheet can go in again without harm.
function actionImportCostLines_(req, user) {
  requirePerm_(user, 'costs_edit');
  var month = String(req.month == null ? '' : req.month), oneOff = req.oneOff === true;
  // a month's figures from the ledger (2026-11-25): one-month lines marked actual, which replace
  // running lines of the same item that month and are the basis of the next months' estimate
  var actual = req.actual === true;
  if (actual && !oneOff) return { ok: false, error: 'invalid_input' };
  if (!costMonthOk_(month)) return { ok: false, error: 'invalid_month' };
  var rows = Array.isArray(req.rows) ? req.rows : null;
  if (!rows || !rows.length || rows.length > 500) return { ok: false, error: 'invalid_input' };
  var checked = [], seen = Object.create(null);
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i] || {};
    var c = costCheckLine_({ centreType: r.centreType, centreId: r.centreId, typeId: r.typeId, amount: r.amount, fromMonth: month, oneOff: oneOff,
      label: r.label, employeeUserId: r.employeeUserId, note: r.note });
    if (c.error) return { ok: false, error: c.error, index: i };
    var k = costLineKey_(c.line);
    if (seen[k]) return { ok: false, error: 'duplicate_line', index: i };
    seen[k] = true;
    checked.push(c.line);
  }
  return costLocked_(function () {
    // every line's key worked out once: by its full key, and by place and type alone
    var byKey = Object.create(null), byType = Object.create(null), claimed = Object.create(null);
    readSheet(SHEETS.COST_LINES).forEach(function (l) {
      if (l.voided) return;
      var k = costLineKey_(l), tk = [l.centreType, l.centreId, l.typeId].join('|');
      (byKey[k] = byKey[k] || []).push(l); (byType[tk] = byType[tk] || []).push(l);
    });
    var plan = [];
    for (var j = 0; j < checked.length; j++) {
      var line = checked[j], key = costLineKey_(line);
      var same = byKey[key] || [];
      if (oneOff) {
        // the same one-month cost again is skipped; with another amount it replaces the first
        var ones = same.filter(function (l) { return l.oneOff && l.fromMonth === month; });
        if (ones.length > 1) return { ok: false, error: 'duplicate_line', index: j };
        if (!ones.length) plan.push({ add: line });
        else if (Number(ones[0].amount) === line.amount) plan.push({ skip: true });
        else plan.push({ replace: ones[0], add: line });
        continue;
      }
      var running = same.filter(function (l) { return !l.oneOff && costActiveIn_(l, month); })[0];
      if (!running && !line.label && !line.employeeUserId) {
        // A sheet row carries no label: it speaks for the one running line of
        // its type on that place, whatever label or person that line carries.
        // Two or more and the row cannot say which it means.
        var cand = (byType[[line.centreType, line.centreId, line.typeId].join('|')] || []).filter(function (l) { return !l.oneOff && costActiveIn_(l, month); });
        if (cand.length > 1) return { ok: false, error: 'overlap_line', index: j };
        running = cand[0];
      }
      if (running) {
        if (claimed[running.id]) return { ok: false, error: 'duplicate_line', index: j };
        claimed[running.id] = true;
        if (Number(running.amount) === line.amount) { plan.push({ skip: true }); continue; }
        if (running.asset) return { ok: false, error: 'invalid_input', index: j };
        plan.push({ change: running, amount: line.amount });
        continue;
      }
      // a line of the same kind starting later: this one runs up to it
      var later = same.filter(function (l) { return !l.oneOff && l.fromMonth > month; }).map(function (l) { return l.fromMonth; }).sort()[0];
      if (later) line.toMonth = costMonthOf_(costMonthIndex_(later) - 1);
      plan.push({ add: line });
    }
    // the old lines are closed one by one; every new row goes in one sheet call
    var created = 0, changed = 0, skipped = 0, batch = [], now = new Date().toISOString();
    plan.forEach(function (p) {
      if (p.skip) { skipped++; return; }
      if (p.replace) {
        p.replace.voided = true; p.replace.voidReason = 'replaced'; p.replace.voidedBy = user.id; p.replace.voidedAt = now;
        writeRow(SHEETS.COST_LINES, p.replace);
        batch.push(costRow_(p.add, user, actual ? { imported: true, actual: true, replaces: p.replace.id } : { imported: true, replaces: p.replace.id })); changed++; return;
      }
      if (p.add) { batch.push(costRow_(p.add, user, actual ? { imported: true, actual: true } : { imported: true })); created++; return; }
      costChange_(p.change, month, p.amount, user, batch); changed++;
    });
    var written = costAppendMany_(SHEETS.COST_LINES, batch);
    logAudit_('cost_lines_import', user.id, month + (actual ? ' (ledger actuals)' : '') + ' +' + created + ' ~' + changed + ' =' + skipped);
    return { ok: true, created: created, changed: changed, skipped: skipped, lines: written };
  });
}

// ---------- sales from the ledger, for months with no day entries (2026-12-02) ----------
// The owner: "every thing before october should match 100%". The app's day entries start in
// October 2026; the months before have their costs from the ledger (importCostLines actual) but no
// sales. A month's sales and cost of goods come in here, per branch (or a channel, or the company)
// and product, with units sold: one row per place, and a month sent again replaces the whole month,
// so nothing is ever counted twice. A month that has day entries is refused: the entries are its sales.
var HIST_MAX_ = 1000000000;
function histNum_(v, min) { var n = typeof v === 'number' ? v : NaN; return isFinite(n) && n >= min && Math.abs(n) <= HIST_MAX_ ? Math.round(n * 10000) / 10000 : null; }
function actionImportHistorySales_(req, user) {
  requireManager_(user);
  var month = String(req.month == null ? '' : req.month);
  if (!costMonthOk_(month)) return { ok: false, error: 'invalid_month' };
  var rows = Array.isArray(req.rows) ? req.rows : null;
  if (!rows || rows.length > 2000) return { ok: false, error: 'invalid_input' };
  var locs = Object.create(null), chans = Object.create(null), prods = Object.create(null);
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { locs[l.id] = true; });
  readSheet(SHEETS.CHANNELS).forEach(function (c) { chans[c.id] = true; });
  readSheet(SHEETS.PRODUCTS).forEach(function (p) { prods[p.id] = true; });
  var byPlace = Object.create(null), seen = Object.create(null), sum = { qty: 0, net: 0, cogs: 0 };
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i] || {}, ct = String(r.centreType || ''), cid = ct === 'company' ? 'company' : String(r.centreId || ''), pid = String(r.productId || '');
    if (ct === 'location' ? !locs[cid] : ct === 'channel' ? !chans[cid] : ct !== 'company') return { ok: false, error: 'invalid_centre', index: i };
    if (pid && !prods[pid]) return { ok: false, error: 'invalid_product', index: i };
    var qty = histNum_(r.qty == null ? 0 : r.qty, 0), net = histNum_(r.net == null ? 0 : r.net, -HIST_MAX_), cogs = histNum_(r.cogs == null ? 0 : r.cogs, -HIST_MAX_);
    if (qty === null || net === null || cogs === null) return { ok: false, error: 'invalid_amount', index: i };
    var k = ct + '|' + cid + '|' + pid;
    if (seen[k]) return { ok: false, error: 'duplicate_line', index: i };
    seen[k] = true;
    var pk = ct + '|' + cid;
    (byPlace[pk] = byPlace[pk] || { centreType: ct, centreId: cid, lines: [] }).lines.push([pid, qty, net, cogs]);
    sum.qty += qty; sum.net += net; sum.cogs += cogs;
  }
  return costLocked_(function () {
    // the day entries are a month's sales once there are any: never both
    var first = month + '-01', last = month + '-' + costDaysIn_(month);
    var has = readSheetRO_(SHEETS.ENTRIES).some(function (e) { return !e.voided && e.date >= first && e.date <= last; });
    if (has) return { ok: false, error: 'month_has_entries' };
    var old = readSheet(SHEETS.HISTORY_SALES).filter(function (h) { return h.month === month; });
    old.forEach(function (h) { deleteRow_(SHEETS.HISTORY_SALES, h.id); });
    var now = new Date().toISOString(), source = String(req.source || '').slice(0, 200);
    var add = Object.keys(byPlace).map(function (pk) {
      var b = byPlace[pk];
      return { id: 'hist|' + month + '|' + pk, month: month, centreType: b.centreType, centreId: b.centreId, lines: b.lines, source: source, createdBy: user.id, createdAt: now };
    });
    costAppendMany_(SHEETS.HISTORY_SALES, add);
    logAudit_('history_sales_import', user.id, month + ' places ' + add.length + ' (was ' + old.length + ') net ' + costR4_(sum.net) + ' cogs ' + costR4_(sum.cogs) + ' qty ' + costR4_(sum.qty));
    return { ok: true, month: month, places: add.length, replaced: old.length, qty: costR4_(sum.qty), net: costR4_(sum.net), cogs: costR4_(sum.cogs) };
  });
}
function actionListHistorySales_(req, user) {
  requireCostRead_(user);
  var by = Object.create(null);
  readSheet(SHEETS.HISTORY_SALES).forEach(function (h) {
    var m = by[h.month] || (by[h.month] = { month: h.month, places: 0, qty: 0, net: 0, cogs: 0 });
    m.places++;
    (h.lines || []).forEach(function (l) { m.qty += Number(l[1]) || 0; m.net += Number(l[2]) || 0; m.cogs += Number(l[3]) || 0; });
  });
  return { ok: true, months: Object.keys(by).sort().map(function (k) { var m = by[k]; m.qty = costR4_(m.qty); m.net = costR4_(m.net); m.cogs = costR4_(m.cogs); return m; }) };
}

// ---------- where things sit ----------
// The store or car a day entry belongs to: a POS machine's day is its
// owner's. Anything that cannot be placed stays on its branch ('none').
function costUnitOf_(e, posById, known) {
  var k = null;
  if (e.sourceType === 'store' || e.sourceType === 'car') k = e.sourceType + ':' + e.sourceId;
  else if (e.sourceType === 'pos') {
    var p = trailAt_(posById[e.sourceId], e.date);
    if (p && (p.ownerType === 'store' || p.ownerType === 'car') && p.ownerId) k = p.ownerType + ':' + p.ownerId;
  }
  return k && known[k] ? k : 'none:' + (e.locationId || '');
}
function costMaps_() {
  var m = { locById: Object.create(null), posById: posById_(), unitLoc: Object.create(null), unitRow: Object.create(null) };
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { m.locById[l.id] = l; });
  readSheet(SHEETS.STORES).forEach(function (s) { m.unitLoc['store:' + s.id] = s.locationId; m.unitRow['store:' + s.id] = s; });
  readSheet(SHEETS.CARS).forEach(function (c) { m.unitLoc['car:' + c.id] = c.locationId; m.unitRow['car:' + c.id] = c; });
  return m;
}

// The branches a car stood at over some days, each with its share of them: a car that moved leaves the cost of the
// days before at the branch it left (2027-01-02). null for a car that stayed in one place, as nearly all do.
function carShares_(car, from, n) {
  var t = car && Array.isArray(car.trail) ? car.trail : null;
  if (!t || t.length < 2 || t.every(function (r) { return r.locationId === car.locationId; })) return null;
  var by = Object.create(null);
  for (var i = 0; i < n; i++) { var at = trailAt_(car, costDateAdd_(from, i)).locationId || car.locationId; by[at] = (by[at] || 0) + 1 / n; }
  return by;
}
// ---------- the monthly expenses report ----------
// Every cost line month by month, with the branch, area and city it sits
// under, plus what the day entries show was paid out of the takings and the
// commissions paid, so "all monthly expenses" really is all of them.
function actionCostReport_(req, user) {
  requireCostRead_(user);
  var mf = String(req.monthFrom == null ? '' : req.monthFrom), mt = String(req.monthTo == null ? '' : req.monthTo);
  if (!costMonthOk_(mf) || !costMonthOk_(mt) || mf > mt) return { ok: false, error: 'invalid_period' };
  if (mt < BOOKS_START_.slice(0, 7)) return { ok: false, error: 'before_books', booksStart: BOOKS_START_ };
  if (mf < BOOKS_START_.slice(0, 7)) mf = BOOKS_START_.slice(0, 7);
  var a = costMonthIndex_(mf), b = costMonthIndex_(mt);
  if (b - a + 1 > 36) return { ok: false, error: 'period_too_long' };
  var months = [];
  for (var i = a; i <= b; i++) months.push(costMonthOf_(i));
  var maps = costMaps_(), typeById = Object.create(null);
  readSheet(SHEETS.COST_TYPES).forEach(function (t) { typeById[t.id] = t; });
  function place(row) {
    var at = row.at; delete row.at;
    var locId = at ? at : row.centreType === 'location' ? row.centreId : (row.centreType === 'car' || row.centreType === 'store') ? maps.unitLoc[row.centreType + ':' + row.centreId] : null;
    var loc = locId ? maps.locById[locId] : null;
    row.locationId = loc ? loc.id : null;
    row.clusterId = loc ? (loc.clusterId || null) : row.centreType === 'cluster' ? row.centreId : null;
    row.city = loc ? (loc.city || null) : row.centreType === 'city' ? row.centreId : null;
    return row;
  }
  var rows = [];
  readSheet(SHEETS.COST_LINES).forEach(function (l) {
    if (l.voided) return;
    var amounts = months.map(function (m) { return costActiveIn_(l, m) ? Number(l.amount) : 0; });
    var total = amounts.reduce(function (x, y) { return x + y; }, 0);
    if (!total) return;
    var t = typeById[l.typeId] || {};
    var parts = [{ loc: null, amounts: amounts, total: total }];
    if (l.centreType === 'car') {
      var car = maps.unitRow['car:' + l.centreId], split = Object.create(null), moved = false;
      amounts.forEach(function (a, i) { var sh = a ? carShares_(car, months[i] + '-01', costDaysIn_(months[i])) : null; if (sh) moved = true; else if (a) { sh = Object.create(null); sh[maps.unitLoc['car:' + l.centreId]] = 1; }
        Object.keys(sh || {}).forEach(function (k) { (split[k] || (split[k] = months.map(function () { return 0; })))[i] += a * sh[k]; }); });
      if (moved) parts = Object.keys(split).map(function (k) { var am = split[k].map(function (v) { return Math.round(v * 100) / 100; }); return { loc: k, amounts: am, total: am.reduce(function (x, y) { return x + y; }, 0) }; });
    }
    parts.forEach(function (pt) { amounts = pt.amounts; total = pt.total;
    rows.push(place({ at: pt.loc, source: 'line', lineId: l.id, centreType: l.centreType, centreId: l.centreId, typeId: l.typeId, group: t.group || 'operations', nature: t.nature || 'fixed',
      label: l.label || '', employeeUserId: l.employeeUserId || null, oneOff: !!l.oneOff, depreciation: !!l.asset, amounts: amounts, total: Math.round(total * 100) / 100 }));
    });
  });
  // from the day entries: paid out of the takings (by expense item) and commissions
  var from = mf + '-01', to = mt + '-' + costDaysIn_(mt), mIdx = Object.create(null), extra = Object.create(null);
  months.forEach(function (m, k) { mIdx[m] = k; });
  readSheetRO_(SHEETS.ENTRIES).forEach(function (e) {
    if (e.voided || !e.date || e.date < from || e.date > to) return;
    var exp = Number(e.expenseAmount || 0), com = Number(e.channelCommission || 0) + Number(e.creditCommission || 0);
    if (!(exp > 0) && !(com > 0)) return;
    var uk = costUnitOf_(e, maps.posById, maps.unitRow), sep = uk.indexOf(':');
    var ct = uk.slice(0, sep) === 'none' ? 'location' : uk.slice(0, sep), cid = uk.slice(sep + 1);
    // a car's day at a branch it has since left: the cost stays with that branch
    if (ct === 'car' && e.locationId && maps.unitLoc[uk] && maps.unitLoc[uk] !== e.locationId) { ct = 'location'; cid = e.locationId; uk = 'none:' + cid; }
    function add(source, itemId, amt) {
      var k = source + '|' + uk + '|' + (itemId || '');
      if (!extra[k]) extra[k] = place({ source: source, lineId: null, centreType: ct, centreId: cid, typeId: null, expenseItemId: itemId || null, group: 'operations', nature: 'variable',
        label: '', employeeUserId: null, oneOff: false, depreciation: false, amounts: months.map(function () { return 0; }), total: 0 });
      extra[k].amounts[mIdx[e.date.slice(0, 7)]] += amt; extra[k].total += amt;
    }
    if (exp > 0) add('takings', e.expenseItemId, exp);
    if (com > 0) add('commission', null, com);
  });
  Object.keys(extra).forEach(function (k) {
    extra[k].amounts = extra[k].amounts.map(function (v) { return Math.round(v * 100) / 100; });
    extra[k].total = Math.round(extra[k].total * 100) / 100;
    rows.push(extra[k]);
  });
  return { ok: true, months: months, rows: rows };
}

// ---------- profit ----------
function costZeroT_() {
  return { gross: 0, vat: 0, net: 0, deliveryIncome: 0, cogs: 0, gm: 0, commission: 0, expenses: 0,
    fixed: 0, fixedVehicle: 0, fixedStaff: 0, fixedPremises: 0, fixedOperations: 0, fixedAdmin: 0, cm: 0,
    ovhLocation: 0, ovhCluster: 0, ovhCity: 0, ovhCompany: 0, ovh: 0, profit: 0, qty: 0, uncostedSales: 0, estimated: 0 };
}
var COST_SUM_FIELDS_ = ['gross', 'vat', 'net', 'deliveryIncome', 'cogs', 'commission', 'expenses', 'fixed', 'fixedVehicle', 'fixedStaff', 'fixedPremises',
  'fixedOperations', 'fixedAdmin', 'ovhLocation', 'ovhCluster', 'ovhCity', 'ovhCompany', 'qty', 'uncostedSales', 'estimated'];
function costFinishT_(T) {
  T.gm = T.net + T.deliveryIncome - T.cogs;
  T.cm = T.gm - T.commission - T.expenses - T.fixed;
  T.ovh = T.ovhLocation + T.ovhCluster + T.ovhCity + T.ovhCompany;
  T.profit = T.cm - T.ovh;
  Object.keys(T).forEach(function (k) { T[k] = costR4_(T[k]); });
  return T;
}

// each unit and node also keeps what each cost type came to, under the line it sits on
// (fixedPremises|<typeId>, ovhCompany|<typeId>, ...), so the statement can name it (2026-10-29)
function costAddType_(holder, field, typeId, v) {
  if (!v) return;
  var m = holder.types || (holder.types = Object.create(null)), k = field + '|' + (typeId || '');
  m[k] = (m[k] || 0) + v;
}
// bucket: 'day' | 'month' | '' (2026-12-02, the owner: "I need month by month also"): the columns of every
// series; empty keeps the old rule (days up to 62, months beyond)
// opts.typeSeries (2026-12-02, the monthly IFRS statement): each unit also sends `tm`, what every
// line of `types` came to in each column ({ 'fixedStaff|<typeId>': [col0, col1, ...] }), so a month's
// statement can name its cost items and places from the same call. Off unless asked: it is large.
function profitCompute_(from, to, basis, vatIncl, bucket, opts) {
  var wantTM = !!(opts && opts.typeSeries);
  var vatHist = vatHistory_();
  var maps = costMaps_(), productsById = Object.create(null), typeById = Object.create(null), hist = costHistory_(), stkItems = stockItemsById_();
  readSheet(SHEETS.PRODUCTS).forEach(function (p) { productsById[p.id] = p; });
  readSheet(SHEETS.COST_TYPES).forEach(function (t) { typeById[t.id] = t; });

  // the columns of every series: days, or months for a long range
  var days = costDaysBetween_(from, to), byMonth = bucket === 'month' || (bucket !== 'day' && days > 62), buckets = [], bIdx = Object.create(null);
  if (byMonth) { for (var mi = costMonthIndex_(from.slice(0, 7)); mi <= costMonthIndex_(to.slice(0, 7)); mi++) buckets.push(costMonthOf_(mi)); }
  else { for (var di = 0; di < days; di++) buckets.push(costDateAdd_(from, di)); }
  buckets.forEach(function (b, i) { bIdx[b] = i; });
  // each month the range touches: its length, and where its days land
  var spans = [];
  for (var si = costMonthIndex_(from.slice(0, 7)); si <= costMonthIndex_(to.slice(0, 7)); si++) {
    var m = costMonthOf_(si), dim = costDaysIn_(m);
    var first = m + '-01' < from ? from : m + '-01', last = m + '-' + (dim < 10 ? '0' : '') + dim > to ? to : m + '-' + (dim < 10 ? '0' : '') + dim;
    // cols carry days, not shares: a line divides by its own month's length, an estimate by its basis month's
    var n = costDaysBetween_(first, last), cols = [];
    if (byMonth) cols.push([bIdx[m], n]);
    else for (var dj = 0; dj < n; dj++) cols.push([bIdx[costDateAdd_(first, dj)], 1]);
    spans.push({ month: m, dim: dim, days: n, cols: cols });
  }
  function zeros() { return buckets.map(function () { return 0; }); }
  // a line's figure in one column, or spread over the columns like a series
  function tmAdd(u, field, id, i, v) {
    if (!wantTM || !v || i == null) return;
    var m = u.tm || (u.tm = Object.create(null)), k = field + '|' + (id || '');
    (m[k] || (m[k] = zeros()))[i] += v;
  }
  function tmSer(u, field, id, ser, f) { if (wantTM) ser.forEach(function (v, i) { if (v) tmAdd(u, field, id, i, v * f); }); }

  var units = Object.create(null), order = [];
  function unit(key) {
    if (!units[key]) {
      var sep = key.indexOf(':'), type = key.slice(0, sep), rest = key.slice(sep + 1);
      var moved = key.indexOf('@'), at = moved > 0 ? key.slice(moved + 1) : null; // a car's days at a branch it has since left
      if (at) rest = rest.slice(0, rest.indexOf('@'));
      var row = maps.unitRow[at ? key.slice(0, moved) : key] || null;
      units[key] = { key: key, type: type, id: rest, row: row, locationId: type === 'none' ? rest : type === 'ovh' ? null : at || maps.unitLoc[key] || null,
        T: costZeroT_(), touched: false, series: { gross: zeros(), net: zeros(), other: zeros(), cogs: zeros(), variable: zeros(), fixed: zeros(), ovh: zeros(), est: zeros() } };
      order.push(key);
    }
    return units[key];
  }
  Object.keys(maps.unitRow).forEach(unit);

  // the day entries
  var noCost = Object.create(null);
  readSheetRO_(SHEETS.ENTRIES).forEach(function (e) {
    if (e.voided || !e.date || e.date < from || e.date > to) return;
    var homeKey = costUnitOf_(e, maps.posById, maps.unitRow), b = bIdx[byMonth ? e.date.slice(0, 7) : e.date];
    // a car that changed branch keeps the days it was entered at the old one (branch days carry their branch, 2027)
    if (homeKey.indexOf('car:') === 0 && e.locationId && maps.unitLoc[homeKey] && maps.unitLoc[homeKey] !== e.locationId) homeKey += '@' + e.locationId;
    // VAT inside the prices at the rate the day was saved with
    var div = vatIncl ? 1 + entryVatRate_(e, vatHist) : 1;
    // a discount (2026-10-07) is revenue not earned: sales are recorded at full price, the discount comes off
    var gross = Number(e.cashSales || 0) + Number(e.posSales || 0) - Number(e.discountAmount || 0), net = gross / div;
    var chDeliv = Number(e.channelDeliveryFee || 0) / div, crDeliv = Number(e.creditDeliveryFee || 0) / div;
    var chCom = Number(e.channelCommission || 0), crCom = Number(e.creditCommission || 0), exp = Number(e.expenseAmount || 0);
    var qty = Number(e.qty || 0), p = e.productId ? productsById[e.productId] : null, cogs = 0, uncosted = 0;
    if (p && p.type === 'services') { /* a service has no cost of goods */ }
    else if (p && qty > 0) {
      var c = costOfProduct_(p, e.date, hist, productsById, stkItems);
      var avgC = String(e.date) >= AVG_COGS_FROM_ && invAverage_() && stockItemsLive_() ? invAvgCostEx_(p, e.date, hist, stkItems) : null;
      if (avgC != null) cogs = qty * avgC;
      else if (c > 0) cogs = qty * costExVat_(c, e.date, vatHist);
      else if (net > 0) { uncosted = net; noCost[p.id] = true; }
    } else if (net > 0) uncosted = net;   // a sale typed as an amount only cannot be costed
    // Sales channels are their own line (2026-11-25, the owner): the part of a line sold through a
    // channel (channelQtys, or a whole line with channelId) leaves the branch with its share of the
    // sales and cost of goods, and takes the channel's delivery fee and commission; credit fees and
    // expenses stay at the branch. A line split by quantity splits its amounts in the same proportion.
    var parts = [], chQ = 0, chMap = e.channelQtys && typeof e.channelQtys === 'object' ? e.channelQtys : null;
    if (chMap) safeOwnKeys_(chMap).forEach(function (cid) { var q = Number(chMap[cid] || 0); if (q > 0) { parts.push({ key: 'channel:' + cid, q: q }); chQ += q; } });
    else if (e.channelId) { parts.push({ key: 'channel:' + e.channelId, q: qty > 0 ? qty : 1 }); chQ = qty > 0 ? qty : 1; }
    var chFrac = !parts.length ? 0 : qty > 0 ? Math.min(1, chQ / qty) : 1;
    parts.forEach(function (pt) { pt.f = chFrac * pt.q / chQ; pt.ch = pt.q / chQ; });
    parts.unshift({ key: homeKey, f: 1 - chFrac, ch: 0, home: true });
    var lineKey = e.productId || '';
    parts.forEach(function (pt) {
      var u = unit(pt.key), T = u.T, f = pt.f, h = !!pt.home;
      var dl = chDeliv * pt.ch + (h ? crDeliv : 0), cm = chCom * pt.ch + (h ? crCom : 0), ex = h ? exp : 0;
      if (gross * f || dl || cm || ex || qty * f) u.touched = true;
      T.gross += gross * f; T.net += net * f; T.vat += (gross - net) * f; T.deliveryIncome += dl; T.cogs += cogs * f; T.commission += cm; T.expenses += ex; T.uncostedSales += uncosted * f;
      // what each line is made of, for the statement's drill-down (2026-10-30)
      costAddType_(u, 'net', lineKey, net * f); costAddType_(u, 'cogs', lineKey, cogs * f);
      costAddType_(u, 'deliveryIncome', 'channel', chDeliv * pt.ch); if (h) costAddType_(u, 'deliveryIncome', 'credit', crDeliv);
      costAddType_(u, 'commission', 'channel', chCom * pt.ch); if (h) costAddType_(u, 'commission', 'credit', crCom);
      if (h) costAddType_(u, 'expenses', e.expenseItemId || '', ex);
      if (wantTM) {
        tmAdd(u, 'net', lineKey, b, net * f); tmAdd(u, 'cogs', lineKey, b, cogs * f);
        tmAdd(u, 'deliveryIncome', 'channel', b, chDeliv * pt.ch); if (h) tmAdd(u, 'deliveryIncome', 'credit', b, crDeliv);
        tmAdd(u, 'commission', 'channel', b, chCom * pt.ch); if (h) tmAdd(u, 'commission', 'credit', b, crCom);
        if (h) tmAdd(u, 'expenses', e.expenseItemId || '', b, ex);
      }
      // units sold per product (2026-12-02): the CEO reports' contribution and cost per unit by product
      if (p && p.type !== 'services') { T.qty += qty * f; costAddType_(u, 'units', lineKey, qty * f); tmAdd(u, 'units', lineKey, b, qty * f); }
      u.series.gross[b] += gross * f; u.series.net[b] += net * f; u.series.other[b] += dl; u.series.cogs[b] += cogs * f; u.series.variable[b] += cm + ex;
    });
  });

  // sales from the ledger for months with no day entries (2026-12-02): net of VAT, each month's
  // figures spread over its days like a cost line
  var histSpan = Object.create(null);
  spans.forEach(function (s) { histSpan[s.month] = s; });
  readSheet(SHEETS.HISTORY_SALES).forEach(function (h) {
    var s = histSpan[h.month];
    if (!s || !h.lines) return;
    var key = h.centreType === 'location' ? 'none:' + h.centreId : h.centreType === 'channel' ? 'channel:' + h.centreId : 'none:';
    var u = unit(key), T = u.T, f = s.days / s.dim, rate = vatIncl ? vatRateOn_(h.month + '-15', vatHist) : 0;
    h.lines.forEach(function (l) {
      var pid = l[0] || '', p = pid ? productsById[pid] : null, qty = Number(l[1]) * f, net = Number(l[2]) * f, cogs = Number(l[3]) * f, gross = net * (1 + rate);
      if (!qty && !net && !cogs) return;
      u.touched = true;
      T.gross += gross; T.net += net; T.vat += gross - net; T.cogs += cogs;
      costAddType_(u, 'net', pid, net); costAddType_(u, 'cogs', pid, cogs);
      if (p && p.type !== 'services') { T.qty += qty; costAddType_(u, 'units', pid, qty); }
      s.cols.forEach(function (c2) {
        var w = c2[1] / s.days; u.series.gross[c2[0]] += gross * w; u.series.net[c2[0]] += net * w; u.series.cogs[c2[0]] += cogs * w;
        tmAdd(u, 'net', pid, c2[0], net * w); tmAdd(u, 'cogs', pid, c2[0], cogs * w);
        if (p && p.type !== 'services') tmAdd(u, 'units', pid, c2[0], qty * w);
      });
    });
  });

  // the cost lines: a car's or store's own, and the pools above them.
  // Ledger actuals and the daily estimate (2026-11-25, the owner): a month loaded from
  // the ledger (one-month lines marked `actual`) is that month's real cost, and its
  // figure for a place and cost item replaces any running line of the same item there
  // that month (a lease line would otherwise count twice). A later month with no
  // ledger yet is estimated: each actual line's daily average (its amount / the days
  // of its month) on every day, and the running lines it replaces stay out too.
  var costLines = readSheet(SHEETS.COST_LINES).filter(function (l) { return !l.voided; });
  var actualMonth = Object.create(null), actualAt = Object.create(null);
  function itemKey(l) { return l.centreType + '|' + l.centreId + '|' + l.typeId; }
  costLines.forEach(function (l) { if (l.actual && l.oneOff) { actualMonth[l.fromMonth] = true; actualAt[l.fromMonth + '|' + itemKey(l)] = true; } });
  var actualMonths = Object.keys(actualMonth).sort(), estBasis = Object.create(null);
  spans.forEach(function (s) {
    if (actualMonth[s.month]) return;
    var b = null; actualMonths.forEach(function (a) { if (a < s.month) b = a; });
    if (b) estBasis[s.month] = b;
  });
  var pools = [];
  function placeCost(l, ser, total, est, key) {
    if (l.centreType === 'car' && !key) {
      var cr = maps.unitRow['car:' + l.centreId], parts = Object.create(null), any = false;
      ser.forEach(function (v, i) { if (!v) return; var s0 = byMonth ? (buckets[i] + '-01' < from ? from : buckets[i] + '-01') : buckets[i], e0 = byMonth ? buckets[i] + '-' + ('0' + costDaysIn_(buckets[i])).slice(-2) : s0; if (e0 > to) e0 = to;
        var sh = carShares_(cr, s0, costDaysBetween_(s0, e0)); if (sh) any = true; else return;
        Object.keys(sh).forEach(function (k) { (parts[k] || (parts[k] = zeros()))[i] += v * sh[k]; }); });
      if (any) { Object.keys(parts).forEach(function (k) { placeCost(l, parts[k], parts[k].reduce(function (x, y) { return x + y; }, 0), est, 'car:' + l.centreId + (k === cr.locationId ? '' : '@' + k)); }); return; }
    }
    if (l.centreType === 'car' || l.centreType === 'store' || l.centreType === 'channel') {
      var u = unit(key || l.centreType + ':' + l.centreId), g = COST_GROUP_FIELD_[(typeById[l.typeId] || {}).group] || 'fixedOperations';
      u.touched = true; u.T.fixed += total; u.T[g] += total; costAddType_(u, g, l.typeId, total); tmSer(u, g, l.typeId, ser, 1);
      if (est) u.T.estimated += total;
      if (l.asset || (typeById[l.typeId] || {}).depreciation) { costAddType_(u, 'dep', l.typeId, total); tmSer(u, 'dep', l.typeId, ser, 1); }
      ser.forEach(function (v, i) { u.series.fixed[i] += v; if (est) u.series.est[i] += v; });
    } else pools.push({ level: l.centreType, id: l.centreId, series: ser, total: total, typeId: l.typeId, est: est, dep: !!(l.asset || (typeById[l.typeId] || {}).depreciation) });
  }
  costLines.forEach(function (l) {
    var ser = null, total = 0, eser = null, etotal = 0, k = itemKey(l);
    spans.forEach(function (s) {
      if (costActiveIn_(l, s.month)) {
        // the ledger is the whole month (2026-11-29, the owner: no cost counted twice): in a month loaded from the
        // ledger, and in the days estimated from one, only the ledger's own lines count. A running or hand-typed
        // line counts only in months before the first ledger month; its cost is somewhere in the ledger after that.
        var replaced = !l.actual && !!(actualMonth[s.month] || estBasis[s.month]);
        if (!replaced) {
          if (!ser) ser = zeros();
          s.cols.forEach(function (c2) { ser[c2[0]] += Number(l.amount) * c2[1] / s.dim; });
          total += Number(l.amount) * s.days / s.dim;
        }
      }
      if (l.actual && l.oneOff && estBasis[s.month] === l.fromMonth) {
        var bd = costDaysIn_(l.fromMonth);
        if (!eser) eser = zeros();
        s.cols.forEach(function (c2) { eser[c2[0]] += Number(l.amount) * c2[1] / bd; });
        etotal += Number(l.amount) * s.days / bd;
      }
    });
    if (ser) placeCost(l, ser, total, false);
    if (eser) placeCost(l, eser, etotal, true);
  });

  // each pool is shared among the stores and cars under it
  function under(pool) {
    var cityKey = pool.level === 'city' ? normalizeName_(pool.id) : null;
    return order.map(function (k) { return units[k]; }).filter(function (u) {
      if (u.type === 'ovh') return false;
      if (u.type !== 'none' && !(u.row && u.row.active !== false) && !u.touched) return false;
      if (u.type === 'none' && !u.touched) return false;
      var loc = maps.locById[u.locationId] || null;
      if (pool.level === 'company') return true;
      if (!loc) return false;
      if (pool.level === 'location') return loc.id === pool.id;
      if (pool.level === 'cluster') return loc.clusterId === pool.id;
      return normalizeName_(loc.city || '') === cityKey;
    });
  }
  pools.forEach(function (pool) {
    var members = under(pool), field = COST_LEVEL_FIELD_[pool.level];
    var w = members.map(function (u) { return basis === 'equal' ? 1 : Math.max(0, basis === 'qty' ? u.T.qty : u.T.net + u.T.deliveryIncome); });
    var sum = w.reduce(function (a, b) { return a + b; }, 0);
    if (!sum) { w = members.map(function () { return 1; }); sum = members.length; }
    if (!members.length) {
      // nothing under it to carry the cost: it stays on the place itself
      members = [unit('ovh:' + pool.level + ':' + pool.id)]; w = [1]; sum = 1;
      members[0].touched = true;
    }
    members.forEach(function (u, i) {
      if (!w[i]) return;
      var share = w[i] / sum;
      u.T[field] += pool.total * share;
      if (pool.est) u.T.estimated += pool.total * share;
      costAddType_(u, field, pool.typeId, pool.total * share); tmSer(u, field, pool.typeId, pool.series, share);
      if (pool.dep) { costAddType_(u, 'dep', pool.typeId, pool.total * share); tmSer(u, 'dep', pool.typeId, pool.series, share); }
      pool.series.forEach(function (v, k) { u.series.ovh[k] += v * share; if (pool.est) u.series.est[k] += v * share; });
    });
  });

  // the tree: company > city > area within the city > branch > store or car
  var nodes = Object.create(null), nodeOrder = [];
  function node(key, level, parent, info) {
    if (!nodes[key]) { nodes[key] = { key: key, level: level, parent: parent, T: costZeroT_() }; safeOwnKeys_(info || {}).forEach(function (k) { nodes[key][k] = info[k]; }); nodeOrder.push(key); }
    return nodes[key];
  }
  node('company', 'company', null);
  var outUnits = [];
  order.forEach(function (k) {
    var u = units[k];
    if (u.type === 'none' || u.type === 'ovh') { if (!u.touched) return; }
    else if (!(u.row && u.row.active !== false) && !u.touched) return;
    var chain = ['company'], parent = 'company';
    var loc = maps.locById[u.locationId] || null;
    if (u.type === 'ovh') {
      var lvl = u.id.slice(0, u.id.indexOf(':')), cid = u.id.slice(u.id.indexOf(':') + 1);
      if (lvl === 'location' && maps.locById[cid]) loc = maps.locById[cid];
      else if (lvl === 'city') { node('city:' + cid, 'city', 'company', { city: cid }); chain.push('city:' + cid); parent = 'city:' + cid; }
    }
    if (loc) {
      var city = loc.city || '', ck = 'city:' + city, ak = 'cluster:' + city + '|' + (loc.clusterId || '_'), lk = 'location:' + loc.id;
      node(ck, 'city', 'company', { city: city });
      node(ak, 'cluster', ck, { city: city, clusterId: loc.clusterId || null });
      node(lk, 'location', ak, { city: city, clusterId: loc.clusterId || null, locationId: loc.id });
      chain.push(ck, ak, lk); parent = lk;
    }
    node(k, 'unit', parent, { unitType: u.type, unitId: u.id, locationId: loc ? loc.id : null, clusterId: loc ? (loc.clusterId || null) : null, city: loc ? (loc.city || '') : null });
    chain.push(k);
    chain.forEach(function (nk) {
      COST_SUM_FIELDS_.forEach(function (f) { nodes[nk].T[f] += u.T[f]; });
      if (u.types) Object.keys(u.types).forEach(function (tk) { costAddType_(nodes[nk], tk.slice(0, tk.indexOf('|')), tk.slice(tk.indexOf('|') + 1), u.types[tk]); });
    });
    var s = u.series, any = false, ser = {};
    ['gross', 'net', 'other', 'cogs', 'variable', 'fixed', 'ovh', 'est'].forEach(function (f) { ser[f] = s[f].map(function (v) { if (v) any = true; return costR4_(v); }); });
    var tm = null;
    if (wantTM && u.tm) Object.keys(u.tm).forEach(function (tk) {
      var arr = u.tm[tk].map(costR4_);
      if (arr.some(function (v) { return v; })) { (tm || (tm = {}))[tk] = arr; any = true; }
    });
    if (any) outUnits.push(tm ? { key: k, series: ser, tm: tm } : { key: k, series: ser });
  });
  var list = nodeOrder.map(function (k) {
    costFinishT_(nodes[k].T);
    var ty = nodes[k].types;
    if (ty) { var o = {}; Object.keys(ty).forEach(function (tk) { var v = costR4_(ty[tk]); if (v) o[tk] = v; }); nodes[k].types = o; }
    return nodes[k];
  });
  var company = nodes.company.T;
  return {
    bucket: byMonth ? 'month' : 'day', buckets: buckets, nodes: list, units: outUnits,
    // months estimated from an earlier month's ledger: { '2026-11': '2026-10' }; actualMonths: months loaded from the ledger
    estimate: estBasis, actualMonths: actualMonths,
    coverage: { sales: company.net, uncostedSales: company.uncostedSales, productsWithoutCost: Object.keys(noCost),
      unitsWithoutCosts: order.filter(function (k) { var u = units[k]; return (u.type === 'store' || u.type === 'car') && u.row && u.row.active !== false && k.indexOf('@') < 0 && !u.T.fixed; }) }
  };
}

// the period before: the calendar months before for whole months, else the
// same number of days before
function costPrevRange_(from, to) {
  var mf = from.slice(0, 7), mt = to.slice(0, 7);
  if (from === mf + '-01' && to === costDateAdd_(costMonthOf_(costMonthIndex_(mt) + 1) + '-01', -1)) {
    var n = costMonthIndex_(mt) - costMonthIndex_(mf) + 1;
    var pf = costMonthOf_(costMonthIndex_(mf) - n), pt = costMonthOf_(costMonthIndex_(mf) - 1);
    return [pf + '-01', pt + '-' + costDaysIn_(pt)];
  }
  var days = costDaysBetween_(from, to);
  return [costDateAdd_(from, -days), costDateAdd_(from, -1)];
}

// one year earlier, day for day (29 February falls back to the 28th)
function costYearBefore_(from, to) {
  function back(d) {
    var y = Number(d.slice(0, 4)) - 1, md = d.slice(5);
    if (md === '02-29') md = '02-28';
    return y + '-' + md;
  }
  return [back(from), back(to)];
}

// The books start on 1 January 2026 (the owner, 2026-12-02: "remove December 2025 from the whole system"). The
// recurring cost lines run back to 2020, so a month before it showed rent and salaries with no sales. Profit and
// cost reports start there; a period before it, or a comparison reaching before it, is left out.
var BOOKS_START_ = '2026-01-01';
function actionProfitReport_(req, user) {
  requireCostRead_(user);
  var today = todayRiyadh_();
  var from = req.dateFrom ? String(req.dateFrom) : today.slice(0, 8) + '01', to = req.dateTo ? String(req.dateTo) : today;
  if (invDateOk_(from) && invDateOk_(to) && to < BOOKS_START_) return { ok: false, error: 'before_books', booksStart: BOOKS_START_ };
  if (from < BOOKS_START_) from = BOOKS_START_;
  var basis = req.basis == null || req.basis === '' ? 'sales' : String(req.basis);
  if (COST_BASES_.indexOf(basis) < 0) return { ok: false, error: 'invalid_input' };
  if (!invDateOk_(from) || !invDateOk_(to) || from > to) return { ok: false, error: 'invalid_period' };
  if (costDaysBetween_(from, to) > 1100) return { ok: false, error: 'period_too_long' };
  var bucket = req.bucket == null ? '' : String(req.bucket);
  if (['', 'day', 'month'].indexOf(bucket) < 0) return { ok: false, error: 'invalid_input' };
  // a day column per day is for ranges a screen can show; past ~4 months it is months
  if (bucket === 'day' && costDaysBetween_(from, to) > 124) bucket = 'month';
  var vatIncl = salesIncludeVat_();
  // what every line came to each month, for the monthly statement: month columns only
  var opts = req.typeSeries && bucket === 'month' ? { typeSeries: true } : null;
  var res = profitCompute_(from, to, basis, vatIncl, bucket, opts);
  res.ok = true; res.dateFrom = from; res.dateTo = to; res.basis = basis; res.vatIncluded = vatIncl; res.vatRate = vatRate_();
  if (req.compare) {
    var pr = costPrevRange_(from, to);
    if (pr[0] >= BOOKS_START_) {
      var prev = profitCompute_(pr[0], pr[1], basis, vatIncl, bucket), map = Object.create(null);
      prev.nodes.forEach(function (n) { map[n.key] = { net: n.T.net, cogs: n.T.cogs, gm: n.T.gm, fixed: n.T.fixed, cm: n.T.cm, ovh: n.T.ovh, profit: n.T.profit, qty: n.T.qty }; });
      res.prev = map; res.prevNodes = prev.nodes; res.prevFrom = pr[0]; res.prevTo = pr[1];
      if (bucket === 'month') { res.prevBuckets = prev.buckets; res.prevUnits = prev.units; }
    }
  }
  // the same dates a year earlier (2026-12-02, the CEO reports): same-period-last-year comparison
  if (req.compareYear) {
    var yr = costYearBefore_(from, to);
    if (yr[0] >= BOOKS_START_) {
      var py = profitCompute_(yr[0], yr[1], basis, vatIncl, bucket), ymap = Object.create(null);
      py.nodes.forEach(function (n) { ymap[n.key] = { net: n.T.net, cogs: n.T.cogs, gm: n.T.gm, fixed: n.T.fixed, cm: n.T.cm, ovh: n.T.ovh, profit: n.T.profit, qty: n.T.qty }; });
      res.prevYear = ymap; res.prevYearNodes = py.nodes; res.prevYearFrom = yr[0]; res.prevYearTo = yr[1];
    }
  }
  return res;
}
