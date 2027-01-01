/**
 * The daily newspaper PDF of the WhatsApp reports (2026-12-23): cash and POS shares against the days before, the
 * lowest ten branches, expenses and other collections by branch and type. Every figure is worked out again here from
 * the entries. Made-up branches only. Run: node tests/wa-paper.js [folder to write the pages' data into]
 */
var harness = require('./stub-harness'), fs = require('fs');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
function near(a, b) { return Math.abs(a - b) < 0.011; }
var c = harness.buildContext(), S = c.SHEETS, today = c.todayRiyadh_(), yday = c.yesterdayRiyadh_();
c.writeRow(S.USERS, { id: 'npAdm', name: 'Np Admin', email: 'np@example.test', role: 'admin', active: true, language: 'en' });
c.writeRow(S.USERS, { id: 'npAm', name: 'Np Area', email: 'np2@example.test', role: 'cluster_manager', active: true, language: 'en' });
c.writeRow(S.CLUSTERS, { id: 'npC1', name: 'North', clusterManagerUserId: 'npAm' });
c.writeRow(S.CLUSTERS, { id: 'npC2', name: 'South', clusterManagerUserId: 'npAdm' });
var N = [['الياسمين', 'Al Yasmin'], ['النرجس', 'Al Narjis'], ['الملقا', 'Al Malqa'], ['الصحافة', 'As Sahafah'], ['العليا', 'Al Olaya'], ['الروضة', 'Ar Rawdah'], ['النسيم', 'An Naseem'], ['الشفا', 'Ash Shifa'],
  ['العزيزية', 'Al Aziziyah'], ['السويدي', 'As Suwaidi'], ['المروج', 'Al Muruj'], ['الصفا', 'As Safa'], ['الحمراء', 'Al Hamra'], ['البوادي', 'Al Bawadi'], ['السلامة', 'As Salamah'], ['النزهة', 'An Nuzhah'], ['الفيصلية', 'Al Faisaliyah'], ['المنار', 'Al Manar']];
var tr = function (src, en, ur) { c.writeRow(S.TRANSLATIONS, { id: 't' + src, src: src, en: en, ur: ur || en, auto: true }); };
N.forEach(function (n, i) {
  c.writeRow(S.LOCATIONS, { id: 'npL' + i, name: n[0], city: i < 11 ? 'الرياض' : 'جدة', clusterId: i < 9 ? 'npC1' : 'npC2', active: true, createdAt: '2026-01-01T00:00:00Z' });
  c.writeRow(S.STORES, { id: 'npS' + i, name: n[0], locationId: 'npL' + i }); tr(n[0], n[1]);
});
tr('الرياض', 'Riyadh', 'ریاض'); tr('جدة', 'Jeddah', 'جدہ');
var EX = [['x1', 'وقود', 'Fuel', 'ایندھن'], ['x2', 'صيانة', 'Maintenance', 'مرمت'], ['x3', 'ضيافة', 'Hospitality', 'مہمان نوازی']], IN = [['i1', 'بيع خردة', 'Scrap sale', 'اسکریپ'], ['i2', 'تأمين أسطوانات', 'Cylinder deposits', 'سلنڈر ڈپازٹ']];
EX.forEach(function (x) { c.writeRow(S.EXPENSE_ITEMS, { id: x[0], name: x[1], active: true }); tr(x[1], x[2], x[3]); });
IN.forEach(function (x) { c.writeRow(S.INCOME_ITEMS, { id: x[0], name: x[1], active: true }); tr(x[1], x[2], x[3]); });
c.writeRow(S.PRODUCTS, { id: 'npP', name: 'تبديل 11 كجم', type: 'goods', active: true }); tr('تبديل 11 كجم', 'Exchange 11 kg', 'ایکسچینج 11 کلو');
var raw = [], k = 0;
var put = function (o) { o = Object.assign({ id: 'npE' + (++k), submissionId: 'np' + k, sourceType: 'store', enteredBy: 'npAdm', createdAt: o.date + 'T10:00:00Z', productId: 'npP', qty: 5, unitPrice: 20 }, o); raw.push(o); c.writeRow(S.ENTRIES, o); };
for (var d = 15; d >= 0; d--) {
  var day = c.waAddDays_(today, -d);
  N.forEach(function (n, i) {
    if (i >= 16 && d <= 1) return;                       // two branches enter nothing yesterday and today
    var g = 900 + (17 - i) * 410 + ((d * 7 + i * 5) % 9) * 130;
    var o = { date: day, sourceId: 'npS' + i, locationId: 'npL' + i, cashSales: g, posSales: Math.round(g * (0.35 + 0.04 * ((d + i) % 6))) };
    if (i % 5 === 0) o.creditSales = 200;
    if ((d + i) % 3 === 0) { var x = EX[(d + i * 2) % 3]; o.expenseAmount = 40 + i * 13 + d * 3; o.expenseItemId = x[0]; o.expenseReason = i % 2 ? 'تعبئة السيارة' : 'إصلاح باب المستودع'; }
    if ((d * 2 + i) % 5 === 1) { o.otherCash = 75 + i * 21; o.otherCashItemId = IN[i % 2][0]; o.otherCashReason = 'x'; }
    put(o);
  });
}
put({ date: today, sourceId: 'npS1', locationId: 'npL1', cashSales: 99999, voided: true });    // cancelled: counts nowhere
c.resetExecMemo_();
var U = function (id) { return c.readSheet(S.USERS).filter(function (u) { return u.id === id; })[0]; };
var live = function (f) { return raw.filter(function (e) { return !e.voided && f(e); }); };
var sum = function (l, f) { return l.reduce(function (t, e) { return t + Number(typeof f === 'function' ? f(e) : e[f] || 0); }, 0); };
var gross = function (e) { return e.cashSales + (e.posSales || 0); };
var share = function (l) { var g = sum(l, gross), p = sum(l, 'posSales'), cr = sum(l, 'creditSales'); return { cash: (g - p - cr) / g * 100, pos: p / g * 100 }; };
var out = process.argv[2];

['ar', 'en', 'ur'].forEach(function (lg) {
  [['today', today], ['yday', yday], ['full', yday], ['mtd', null]].forEach(function (q) {
    var card = {}, day = q[1], t0 = Date.now();
    c.WA_PAGE_JOBS_ = null;
    c.waAnswer_(c.waAsLang_(U('npAdm'), lg), q[0], card, '');
    var n = card.news, L = lg + ' ' + q[0] + ': ';
    check(!!n && !!card.page, L + 'the report carries its newspaper pages'); if (!n || !card.page) return;
    check(JSON.stringify(card.page).indexOf('"lead"') < 0 && JSON.stringify(card.page).indexOf('"share"') < 0, L + 'the picture itself is left as it was');
    c.waPdfQueue_('966500000000', lg, q[0], card.page, n);
    var spec = c.WA_PAGE_JOBS_[0].spec, B = spec.b, kinds = B.map(function (b) { return b.k; });
    if (out) fs.writeFileSync(out + '/np-' + q[0] + '-' + lg + '.json', JSON.stringify(spec));
    check(kinds[0] === 'lead' && kinds.filter(function (x) { return x === 'section'; }).length >= 5 && kinds[kinds.length - 1] !== 'section' && !kinds.some(function (x, i) { return x === 'section' && kinds[i + 1] === 'section'; }), L + 'a front page, then sections that each hold something (' + kinds.join(' ') + ')');
    check(card.page.b.every(function (b) { return B.some(function (x) { return x.t === b.t && x.k === b.k; }); }), L + 'nothing of the picture is lost in the paper');
    check(!/\{[a-z]+\}|undefined|NaN|null,"/.test(JSON.stringify(n.lead)), L + 'every story is filled in (' + n.lead.h + ')');
    var from = day || today.slice(0, 8) + '01', to = day || yday, list = live(function (e) { return e.date >= from && e.date <= to; });
    if (!list.length) return;
    var s = share(list);
    check(near(parseFloat(n.share.kp[0][2]), Math.round(s.cash * 10) / 10) && near(parseFloat(n.share.kp[1][2]), Math.round(s.pos * 10) / 10), L + 'cash ' + n.share.kp[0][2] + ' and POS ' + n.share.kp[1][2] + ' of sales');
    check(n.share.items.every(function (x) { return x[2] + x[3] + x[4] === 100 || x[2] + x[3] + x[4] === 0; }), L + 'each day\'s shares add up to 100');
    var ex = sum(list, 'expenseAmount'), ot = sum(list, 'otherCash'), tot = function (b) { return b.items.reduce(function (t, x) { return t + x[1]; }, 0); };
    if (ex) check(near(n.exB.all, ex) && near(tot(n.exT), ex) && (n.exB.items.length === 10 || near(tot(n.exB), ex)), L + 'expenses by type add up to all expenses (' + ex + ')');
    if (ot) check(near(n.otB.all, ot) && near(tot(n.otT), ot), L + 'other collections by type add up to all of them (' + ot + ')');
    var rk = B.filter(function (b) { return b.k === 'bars' && !b.q; })[0]; check(near(rk.all, sum(list, gross)), L + 'the ranking\'s percentages are of all sales');
    if (day) {
      check(n.share.kp[1][4].length === 3 && [1, 7].every(function (b, i) { var r = share(live(function (e) { return e.date === c.waAddDays_(day, -b); })); return near(n.share.kp[1][4][i * 2][1], Math.round((s.pos - r.pos) * 10) / 10); }), L + 'POS against the day before and the same day last week');
      var wk = share(live(function (e) { return e.date < day && e.date >= c.waAddDays_(day, -7); }));
      check(near(n.share.kp[0][4][1][1], Math.round((s.cash - wk.cash) * 10) / 10), L + 'cash against the 7-day average (' + n.share.kp[0][4][1] + ')');
      var by = {}; list.forEach(function (e) { by[e.locationId] = (by[e.locationId] || 0) + gross(e); });
      var asc = Object.keys(by).map(function (x) { return by[x]; }).sort(function (a, b) { return a - b; }).slice(0, 10).map(Math.round);
      check(JSON.stringify(n.low.items.map(function (x) { return x[1]; })) === JSON.stringify(asc), L + 'the ten lowest branches, lowest first');
      check(n.missing.items.length === 2, L + 'the two branches with no entry are named');
      check(day === today ? !n.up && !n.down : !!(n.up || n.down), L + 'risers and fallers only for a finished day');
      var bx = {}; list.forEach(function (e) { if (e.expenseAmount) bx[e.locationId] = (bx[e.locationId] || 0) + e.expenseAmount; });
      check(near(n.exB.items[0][1], Math.max.apply(null, Object.keys(bx).map(function (x) { return bx[x]; }))), L + 'the branch with the most expenses leads');
    }
    if (lg === 'en') check(!/[\u0600-\u06FF]/.test(JSON.stringify([n.lead, n.low, n.exB, n.exT, n.otB, n.otT, n.missing])), L + 'names are in English');
  });
});
// an area manager reads his own branches only
var ac = {}; c.waAnswer_(c.waAsLang_(U('npAm'), 'en'), 'yday', ac, '');
check(ac.news && !/As Suwaidi|Al Muruj|As Safa|Al Bawadi|As Salamah|An Nuzhah|Al Manar/.test(JSON.stringify(ac.news)) && /Al Yasmin/.test(JSON.stringify(ac.news)), 'an area manager\'s paper names no branch of another area');
// charts of collections stand under collections, wherever the report had put them
(function () {
  var T = c.WA_T_.en, X = c.WA_VIDX_.en, col = String(T.colH).replace(/[:：]\s*$/, '');
  var r = c.waPaperPage_({ page: 1, lang: 'en', b: [{ k: 'bars', t: 'Top', items: [] }, { k: 'bars', t: T.fColBy, items: [] }, { k: 'heat', t: X.heatK }, { k: 'pairs', t: col + ' · x' }, { k: 'gbars', t: X.weekC }] }, { gross: 1, lead: { k: 'lead' } }, 'en').b;
  var at = r.map(function (b) { return b.t; }).indexOf(c.WA_PAPER_.en.sCol);
  check(at === 3 && r.length === 8 && !r[5].all, 'collection charts go to their own section (' + r.map(function (b) { return b.t || b.k; }).join(' | ') + ')');
})();
// a day with no expense and no other collection says so and leaves the section out
var q0 = {}; (function () {
  var r = c.waSalesDay_, rr = c.waSalesRange_, strip = function (x) { if (x) x.rep.entries.forEach(function (e) { delete e.expenseAmount; delete e.otherCash; }); return x; };
  c.waSalesRange_ = function (u, f, t, p) { return strip(rr(u, f, t, p)); };
  try { c.waAnswer_(c.waAsLang_(U('npAdm'), 'en'), 'yday', q0, ''); } finally { c.waSalesRange_ = rr; }
  check(!q0.news.exB && !q0.news.otB && /No expenses recorded/.test(JSON.stringify(q0.news.lead)) && c.waPaperPage_(q0.page, q0.news, 'en').b.every(function (b) { return b.t !== c.WA_PAPER_.en.sSpend; }), 'no expenses: the paper says so and prints no empty section');
})();
// ---- the cars, from a made-up Odoo ----
var carSpecs = {};
(function () {
  var D = c._debug, CF = [], INV = {}, REF = {}, AN = {}, calls = 0, mode = '';
  c.writeRow(S.STOCK_ITEMS, { id: 'siC', name: 'Cyl', kind: 'cylinder' }); c.writeRow(S.STOCK_ITEMS, { id: 'siU', name: 'Reg', kind: 'unit' });
  c.writeRow(S.PRODUCTS, { id: 'pEx', name: 'Ex', type: 'goods', stockEffect: 'exchange', stockItemId: 'siC' }); c.writeRow(S.PRODUCTS, { id: 'pEx2', name: 'Ex2', type: 'goods', stockEffect: 'exchange', stockItemId: 'siC' });
  c.writeRow(S.PRODUCTS, { id: 'pEmp', name: 'Empty', type: 'goods', stockEffect: 'sell_empty', stockItemId: 'siC' }); c.writeRow(S.PRODUCTS, { id: 'pReg', name: 'Reg', type: 'goods', stockEffect: 'unit', stockItemId: 'siU' });
  c.writeRow(S.PRODUCTS, { id: 'pSrv', name: 'Delivery', type: 'services' });
  var conf = function (id, name, parent, an, x) { CF.push(Object.assign({ id: id, name: name, active: true, parent_pos_id: parent ? [parent, 'Odoo store ' + parent] : false, analytic_account_id: an ? [an, name] : false }, x || {})); };
  for (var i = 0; i < 12; i++) { conf(100 + i, 'Store ' + i, null, 500 + i); AN[500 + i] = 'npL' + i; INV[500 + i] = 900; }   // stores: never a car
  var want = [];
  for (i = 0; i < 30; i++) { var q = 310 - i * 10, st = i % 12; conf(200 + i, i % 3 === 0 ? 'Branch/' + (1200 + i) + ' EXA' : i % 3 === 1 ? 'N X A ' + (1200 + i) + ' / Branch' : 'فرع - أ ص ع ' + (1200 + i), 100 + st, 600 + i); INV[600 + i] = q; want.push([1200 + i, q, st]); }
  REF[600] = 25; want[0][1] -= 25;                       // the best car takes a return: 310 - 25 = 285, now third
  conf(300, 'Branch/Restaurants', 100, 700); INV[700] = 400;            // a restaurant account under a store is no car
  conf(301, 'Old/9999 AAA', 100, 501, { active: false });               // a closed car config on a store's account
  conf(302, 'Branch/8888 IDL', 101, 702); conf(303, 'Branch/1205 EXA', 102, 703);   // idle; and an old config of a car that sold
  conf(304, 'Festival/7777', null, 704); INV[704] = 105; AN[704] = 'npL13'; want.push([7777, 105, 13]);   // a car with no store above it
  conf(305, 'Lost/6666 ZZZ', 399, 705); INV[705] = 55; want.push([6666, 55, null]);                        // its store is not matched
  want.sort(function (a, b) { return b[1] - a[1]; });
  var asked = [];
  D.urlFetch.responder = function (url, o) {
    var p = JSON.parse(o.payload).params, a = p.args, res; calls++;
    if (mode === 'down') throw new Error('timeout');
    if (p.method === 'authenticate') res = 7;
    else if (a[3] === 'ideal.pos.config') res = mode === 'deny' ? null : CF;
    else { asked.push(a[5][0]); var M = a[5][0][2][2] === 'out_invoice' ? INV : REF; res = Object.keys(M).map(function (k) { return { analytic_account_id_main: [Number(k), 'x'], quantity: M[k], __count: 1 }; }).concat([{ analytic_account_id_main: false, quantity: 5 }]); }
    return { code: 200, body: JSON.stringify(res === null ? { error: { data: { message: 'Access denied' } } } : { result: res }) };
  };
  var base = { lang: 'en', paper: 1, title: 't', b: [{ k: 'lead', items: [['card', 'a', 'b'], ['sales', 'a', 'b'], ['store', 'a', 'b'], ['box', 'a', 'b']] }, { k: 'section', t: c.WA_PAPER_.en.sMoney, no: 1 }, { k: 'section', t: c.WA_PAPER_.en.sBranch, no: 2 }, { k: 'bars', t: 'x', items: [] }, { k: 'section', t: c.WA_PAPER_.en.sSpend, no: 3 }] };
  var add = function (uid, x) { c.resetExecMemo_(); return c.waPaperAddCars_(Object.assign({ userId: uid, day: yday, spec: base }, x || {})); };
  check(add('npAdm').spec.b.length === 5 && calls === 0, 'cars: nothing is asked and nothing printed before Odoo is set up');
  c.setScriptProp_('ODOO_CONN', JSON.stringify({ url: 'https://odoo.test', db: 'd', login: 'l', key: 'k' }));
  c.setScriptProp_('ODOO_MAP', JSON.stringify({ products: { 11: 'pEx', 12: 'pEx2', 13: 'pEmp', 14: 'pReg', 15: 'pSrv', 16: '' }, analytics: AN }));
  var frozen = JSON.stringify(base), r = add('npAdm'), B = r.spec.b, at = B.findIndex(function (b) { return b.t === 'Cars'; }), top = B[at + 1], low = B[at + 2], un = B[at + 3], idle = B[at + 4];
  check(r.ok && !r.error && JSON.stringify(base) === frozen, 'cars: the page passed in is never changed (a run can be replayed)');
  check(asked.length === 2 && asked.every(function (d) { return JSON.stringify(d).indexOf('["date","=","' + yday + '"]') > 0 && JSON.stringify(d).indexOf('["product_id","in",[11,12]]') > 0 && JSON.stringify(d).indexOf('["parent_state","=","posted"]') > 0; }), 'cars: only that day, only posted, only products that exchange a cylinder');
  check(B.filter(function (b) { return b.k === 'section'; }).map(function (b) { return b.no + b.t; }).join() === '1' + base.b[1].t + ',2' + base.b[2].t + ',3Cars,4' + base.b[4].t, 'cars: their section stands after the branches and the sections are numbered again');
  var digits = function (b) { return b.items.map(function (x) { return Number(x[0].match(/\d{4}/)[0]) + ':' + x[1]; }).join(); }, exp = function (l) { return l.map(function (x) { return x[0] + ':' + x[1]; }).join(); };
  check(want.length === 32 && digits(top) === exp(want.slice(0, 10)), 'cars: the top ten, returns taken off (' + digits(top) + ')');
  check(low.low === 1 && digits(low) === exp(want.slice(-10).reverse()), 'cars: the last ten, lowest first (' + digits(low) + ')');
  var U100 = want.filter(function (x) { return x[1] < 100; }).reverse();
  check(un.k === 'cells' && digits(un) === exp(U100) && !/:100\b/.test(digits(un)), 'cars: every car under 100 and none at 100 (' + digits(un) + ')');
  check(idle.items.length === 1 && /8888/.test(idle.items[0][0]), 'cars: the idle list leaves out a closed config and a car that sold under another branch');
  var tq = want.reduce(function (s, x) { return s + x[1]; }, 0);
  check(top.all === tq && top.n === '32 cars sold ' + tq.toLocaleString('en-US') + ' cylinders, ' + (tq / 32).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' per car on average', 'cars: the total and average (' + top.n + ')');
  check(B[0].items.length === 5 && B[0].items[3][0] === 'truck' && B[0].items[3][2].indexOf(U100.length + ' of 32 cars sold fewer than 100') > 0, 'cars: the front page tells it (' + B[0].items[3][2] + ')');
  check(JSON.stringify(B).indexOf('Restaurants') < 0 && JSON.stringify(B).indexOf('9999') < 0 && /^NXA 1201 - Al Narjis$/.test(top.items.filter(function (x) { return /1201/.test(x[0]); })[0][0]), 'cars: plate and branch, no store or restaurant account');
  var pn = function (name, l) { var p = c.odooPlate_(name); return c.plateIn_({ plate: p.label, no: p.no, lt: p.lt }, l); };
  check(pn('Store/1234 EXA', 'ar') === 'أ ص ع 1234' && pn('Store/ا ص ع 1235', 'en') === 'EXA 1235' && pn('T T B 1111 / X', 'ar') === 'ب ط ط 1111' && pn('X/ب ح ل 2222', 'en') === 'LJB 2222' && pn('X/ا ص ع ١٢٣٥', 'ur') === 'أ ص ع 1235', 'cars: a plate in the reader\'s own letters, both ways');
  check(pn('QQA 1234', 'ar') === 'QQA 1234' && pn('Festival/3333', 'ar') === '3333' && c.odooPlate_('Store القدس') === null, 'cars: an unknown letter leaves the plate as it is; no plate, no car');
  // an area manager: his nine branches only
  var am = add('npAm').spec.b, aAt = am.findIndex(function (b) { return b.t === 'Cars'; }), mineW = want.filter(function (x) { return x[2] != null && x[2] < 9; });
  check(digits(am[aAt + 1]) === exp(mineW.slice(0, 10)) && am[aAt + 1].n.indexOf(mineW.length + ' cars sold ' + mineW.reduce(function (s, x) { return s + x[1]; }, 0).toLocaleString('en-US')) === 0, 'cars: an area manager sees his branches\' cars and their total only (' + am[aAt + 1].n + ')');
  check(JSON.stringify(am).indexOf('6666') < 0 && JSON.stringify(am).indexOf('7777') < 0, 'cars: a car with no matched branch never reaches an area manager');
  c.writeRow(S.USERS, { id: 'npCol', name: 'Col', email: 'col@example.test', role: 'collector', active: true });
  var n0 = calls; check(add('npCol').spec.b.length === 5 && calls === n0, 'cars: none for a collector');
  var pl = add('npAdm', { place: { locationId: 'npL0' } }).spec.b; pl = pl[pl.findIndex(function (b) { return b.t === 'Cars'; }) + 1];
  check(digits(pl) === exp(want.filter(function (x) { return x[2] === 0; })), 'cars: a paper asked for one branch holds that branch\'s cars');
  // the same through the chat: a report asked for one branch or one city carries its place to the cars
  [['#loc:npL0', function (x) { return x[2] === 0; }], ['#city:جدة', function (x) { return x[2] != null && x[2] >= 11; }]].forEach(function (a) {
    var k0 = {}; c.waAnswer_(c.waAsLang_(c.getById_(S.USERS, 'npAdm'), 'en'), 'yday', k0, a[0]);
    c.WA_PAGE_JOBS_ = null; c.waPdfQueue_('9665', 'en', 'yday', k0.page, k0.news, 'npAdm'); var jb = c.WA_PAGE_JOBS_[0]; c.resetExecMemo_();
    var bb = c.waPaperAddCars_({ userId: jb.cars.userId, day: jb.cars.day, place: jb.cars.place, spec: jb.spec }).spec.b, w0 = want.filter(a[1]);
    check(w0.length > 1 && digits(bb[bb.findIndex(function (b) { return b.t === 'Cars'; }) + 1]) === exp(w0.slice(0, 10)), 'cars: through the chat, ' + a[0].slice(0, 5) + ' holds only its own');
  });
  c.WA_PAGE_JOBS_ = null; ['mtd'].forEach(function (it) { var k1 = {}; c.waAnswer_(c.waAsLang_(c.getById_(S.USERS, 'npAdm'), 'en'), it, k1, ''); c.waPdfQueue_('9665', 'en', it, k1.page, k1.news, 'npAdm'); check(!c.WA_PAGE_JOBS_[0].cars, 'cars: none in a paper of a whole month'); });
  var td = add('npAdm', { day: today }).spec.b.filter(function (b) { return b.k === 'cells'; });
  check(!td.length, 'cars: a day still open names nobody as under 100');
  // a branch day in English to look at, and the two failures
  var card = {}; c.waAnswer_(c.waAsLang_(c.getById_(S.USERS, 'npAdm'), 'en'), 'yday', card, '');
  ['ar', 'en', 'ur'].forEach(function (l) { var q0 = {}; c.waAnswer_(c.waAsLang_(c.getById_(S.USERS, 'npAdm'), l), 'yday', q0, ''); c.resetExecMemo_(); carSpecs[l] = c.waPaperAddCars_({ userId: 'npAdm', day: yday, spec: c.waPaperPage_(q0.page, q0.news, l) }).spec; });
  check(card.news.carDay === yday && carSpecs.ar.b.some(function (b) { return b.t === 'السيارات'; }) && !/undefined|NaN|\{[a-z]\}/.test(JSON.stringify(carSpecs)), 'cars: in all three languages with nothing left unfilled');
  ['down', 'deny'].forEach(function (m) { mode = m; var f = add('npAdm'); check(f.ok && f.error && f.spec.b.some(function (b) { return b.k === 'list' && /Odoo could not be reached/.test(b.items[0][0]); }) && f.spec.b.length === 7, 'cars: with Odoo ' + m + ' the paper still goes and says so'); });
  // the webhook hands the job over without asking Odoo itself
  mode = ''; n0 = calls; c.WA_PAGE_JOBS_ = null; c.waPdfQueue_('9665', 'en', 'yday', card.page, card.news, 'npAdm');
  check(calls === n0 && c.WA_PAGE_JOBS_[0].cars.userId === 'npAdm' && c.WA_PAGE_JOBS_[0].cars.day === yday, 'cars: the chat reply never waits for Odoo, the PDF job asks later');
  if (process.argv[2]) Object.keys(carSpecs).forEach(function (l) { fs.writeFileSync(process.argv[2] + '/np-cars-' + l + '.json', JSON.stringify(carSpecs[l])); });
  c.setScriptProp_('ODOO_CONN', ''); D.urlFetch.responder = function () { return { code: 404, body: '{}' }; };
})();
// ---- every morning at nine ----
(function () {
  var D = c._debug, mk = function (id, role, phone, lg, x) { c.writeRow(S.USERS, Object.assign({ id: id, name: id + ' Name', email: id + '@example.test', role: role, active: true, language: lg, languageChosen: true, phone: phone }, x || {})); };
  mk('mA', 'admin', '966511000001', 'ar'); mk('mB', 'admin', '966511000002', 'ar'); mk('mE', 'admin', '966511000003', 'en'); mk('mOff', 'admin', '966511000004', 'en', { active: false });
  mk('mStop', 'admin', '966511000005', 'en'); mk('mCm', 'cluster_manager', '966511000006', 'ar'); mk('mCol', 'collector', '966511000007', 'ar');
  mk('mFin', 'finance', '966511000008', 'ar'); mk('mAcc', 'accountant', '966511000009', 'ar'); mk('mOps', 'operations_manager', '966511000010', 'ar'); mk('mDep', 'deputy_operations_manager', '966511000011', 'ar'); mk('mSm', 'store_manager', '966511000012', 'ar'); mk('mDrv', 'driver', '966511000013', 'ar');
  c.writeRow(S.CLUSTERS, { id: 'npC2', name: 'South', clusterManagerUserId: 'mCm' });
  c.resetExecMemo_();
  check(c.waPaperStart_({}).off === true, 'morning paper: nothing before WhatsApp is set up');
  c.setScriptProp_('WA_TOKEN', 'T'); c.setScriptProp_('WA_PHONE_ID', 'P1'); c.resetExecMemo_();
  check(c.waPaperStart_({}).off === true, 'morning paper: off unless it is switched back on (2026-12-28)');
  c.setScriptProp_('WA_PAPER', 'on'); c.setScriptProp_('WA_OPTOUT', JSON.stringify(['mStop'])); c.resetExecMemo_();
  var a = c.waPaperStart_({}); c.resetExecMemo_(); var b = c.waPaperStart_({});
  check(a.people.map(function (p) { return p.id; }).sort().join() === 'mA,mAcc,mB,mCm,mDep,mE,mFin,mOps' && a.day === yday, 'morning paper: every manager with a phone who did not send STOP, and no collector, branch manager or driver (' + JSON.stringify(a.people) + ')');
  var kOf = {}; a.people.forEach(function (p) { kOf[p.id] = p.key; });
  check(kOf.mA === kOf.mB && kOf.mA === kOf.mFin && kOf.mA !== kOf.mCm && b.already === true && !b.people.length, 'morning paper: one paper for the same readers, and once a day');
  c.setScriptProp_('WA_PAPER_ROLES', 'cluster_manager'); c.resetExecMemo_();
  var only = c.waPaperStart_({ force: true }).people;
  check(only.length === 1 && only[0].key === 'mCm|ar', 'morning paper: the roles can be narrowed, and an area manager gets a paper of his own');
  var w = c.waPaperFor_({ userId: 'mA' }), wm = c.waPaperFor_({ userId: 'mCm' });
  check(w.cars && w.cars.userId === 'mA' && w.cars.day === yday, 'morning paper: it asks for the cars of the same day');
  check(w.ok && w.spec.paper === 1 && w.spec.b[0].k === 'lead' && w.filename === 'BestGas-newspaper-' + yday + '.pdf' && w.spec.b[0].date.indexOf(c.waDayShort_(yday)) >= 0, 'morning paper: it is yesterday\'s newspaper (' + w.filename + ')');
  check(wm.ok && JSON.stringify(wm.spec).indexOf('الياسمين') < 0 && JSON.stringify(wm.spec).indexOf('الصفا') >= 0, 'morning paper: the area manager\'s holds his own branches only');
  var mode = 'tpl', log = [];
  D.urlFetch.responder = function (url, o) { var p = JSON.parse(o.payload); log.push(p); return p.type === 'template' && mode !== 'tpl' ? { code: 400, body: '{"error":{"message":"Business eligibility payment issue","code":131042}}' } : { code: 200, body: '{"messages":[{"id":"x"}]}' }; };
  var s1 = c.waSendPaper_({ userId: 'mA', link: 'https://x/f/1.pdf', filename: 'a.pdf' });
  check(s1.ok && s1.via === 'template' && log.length === 1 && log[0].template.name === 'bgc_newspaper' && log[0].template.components[0].parameters[0].document.link === 'https://x/f/1.pdf' && log[0].to === '966511000001', 'morning paper: with the approved template it goes in the template');
  mode = 'no'; log.length = 0; var s2 = c.waSendPaper_({ userId: 'mA', link: 'https://x/f/1.pdf', filename: 'a.pdf' });
  check(s2.ok && s2.via === 'document' && log.length === 2 && log[1].type === 'document' && /صباح الخير mA/.test(log[1].document.caption) && /payment/.test(s2.template), 'morning paper: while Meta refuses the template it goes as a document, and the reason is kept (' + JSON.stringify(s2) + ')');
  log.length = 0; check(!c.waSendPaper_({ userId: 'mStop', link: 'https://x/f/1.pdf' }).ok && !c.waSendPaper_({ userId: 'mA', link: 'http://x' }).ok && !log.length, 'morning paper: never to a person who sent STOP');
  c.setScriptProp_('WA_PAPER', 'off'); c.resetExecMemo_(); check(c.waPaperStart_({ force: true }).off === true, 'morning paper: it can be switched off');
})();
// ---- the same newspaper by email at eight ----
(function () {
  var mk = function (id, role, lg, x) { c.writeRow(S.USERS, Object.assign({ id: id, name: id + ' Name', email: id + '@example.test', role: role, active: true, language: lg, languageChosen: true }, x)); };
  c.readSheet(S.USERS).forEach(function (u) { if (u.role === 'admin') { u.active = false; c.writeRow(S.USERS, u); } });
  mk('eA', 'admin', 'ar'); mk('eE', 'admin', 'en'); mk('eOff', 'admin', 'en', { active: false }); mk('eNo', 'admin', 'en', { email: '' });
  mk('eCeo', 'finance', 'ar', { noEmail: true }); mk('eFin', 'finance', 'ar'); mk('eAm', 'cluster_manager', 'ar'); mk('eDr', 'driver', 'ur');
  c.setScriptProp_('PAPER_MAIL_USERS', 'eCeo, eAm,eDr'); c.resetExecMemo_();
  var ids = function () { c.resetExecMemo_(); return c.paperMailStart_({}).people.map(function (p) { return p.id; }).sort().join(); };
  check(ids() === 'eA,eCeo,eE', 'paper mail: active admins and the CEO only, though WhatsApp is off and never a scoped role (' + ids() + ')');
  var k = {}; c.paperMailStart_({}).people.forEach(function (p) { k[p.id] = p.key; });
  check(k.eA === k.eCeo && k.eA !== k.eE, 'paper mail: one PDF for each language');
  ['eA', 'eE'].forEach(function (id) {
    var w = c.waPaperFor_({ userId: id }), lead = w.spec.b[0], m = c.paperMailMsg_({ userId: id, b: w.spec.b });
    check(m.ok && m.msg.to === id + '@example.test' && m.msg.html.indexOf(c.htmlEsc_(lead.h)) > 0 && m.msg.body.indexOf(lead.items[0][2]) > 0 && m.msg.subject.indexOf(c.waDayShort_(yday)) > 0, 'paper mail: the headline and the stories of the paper are in the message (' + id + ')');
    check(!/undefined|NaN|\{[a-z]+\}(?!<)/.test(m.msg.html.replace(/<style>[\s\S]*?<\/style>/, '')) && !/undefined|\{\w+\}/.test(m.msg.body + m.msg.subject), 'paper mail: nothing left unfilled (' + id + ')');
    var hero = w.spec.b.filter(function (x) { return x.k === 'hero'; })[0], til = w.spec.b.filter(function (x) { return x.k === 'tiles'; })[0], eq = w.spec.b.filter(function (x) { return x.k === 'eq'; })[0], bs = w.spec.b.filter(function (x) { return x.k === 'bars' && !x.low; })[0], H = m.msg.html;
    check(H.indexOf('>' + hero.value + '<') > 0 && til.items.every(function (x) { return H.indexOf('>' + x[1] + '<') > 0; }) && eq.rows.every(function (x) { return H.indexOf('>' + x[2] + '<') > 0; }) && bs.items.slice(0, 5).every(function (x) { return H.indexOf(c.htmlEsc_(x[0])) > 0; }), 'paper mail: the sales, the figures, the cash equation and the first branches of the paper are in the email (' + id + ')');
    check(Buffer.byteLength(H) < 95000 && !/<svg|display:flex|display:grid/.test(H), 'paper mail: short enough for Gmail to show whole, and nothing Outlook cannot draw (' + id + ', ' + Buffer.byteLength(H) + ')');
    check(H.split('<table').length === H.split('</table>').length && H.split('<td').length === H.split('</td>').length && H.split('<tr').length === H.split('</tr>').length, 'paper mail: every table is closed (' + id + ')');
    var bare = c.paperMailMsg_({ userId: id, b: [lead] }); check(bare.ok && !/undefined|NaN/.test(bare.msg.html) && c.paperMailMsg_({ userId: id }).ok, 'paper mail: a paper without charts still makes an email (' + id + ')');
    if (process.argv[2]) fs.writeFileSync(process.argv[2] + '/mail-' + id + '.html', m.msg.html);
  });
  check(/dir="rtl"/.test(c.paperMailMsg_({ userId: 'eCeo' }).msg.html) && !c.paperMailMsg_({ userId: 'eFin' }).ok && !c.paperMailMsg_({ userId: 'eAm' }).ok, 'paper mail: made for its own readers only');
  c.paperMailDone_({ userId: 'eA', ok: true }); c.paperMailDone_({ userId: 'eCeo', ok: false, error: 'x' });
  check(ids() === 'eCeo,eE', 'paper mail: sent once, and a failed one is still to go');
  c.paperMailDone_({ userId: 'eCeo', ok: false }); c.paperMailDone_({ userId: 'eCeo', ok: false });
  check(ids() === 'eE', 'paper mail: no more than three tries a day');
  c.paperMailDone_({ userId: 'eE', ok: true }); c.resetExecMemo_();
  check(c.paperMailStart_({}).already === true, 'paper mail: finished for the day');
  var st = JSON.parse(c.scriptProps_().PAPER_MAIL_SENT); st.day = yday; c.setScriptProp_('PAPER_MAIL_SENT', JSON.stringify(st));
  check(ids() === 'eA,eCeo,eE', 'paper mail: the next day starts again');
  c.setScriptProp_('PAPER_MAIL', 'off'); c.resetExecMemo_(); check(c.paperMailStart_({}).off === true, 'paper mail: it can be switched off');
  // the bridge puts the file on the email and says so
  var got = null, vm = require('vm'), ctx = { MailApp: { sendEmail: function (o) { got = o; } }, Utilities: { base64Decode: function (b) { return Buffer.from(b, 'base64'); }, newBlob: function (b, t, n) { return { b: b, t: t, n: n }; } }, PropertiesService: {}, ContentService: {} };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(__dirname + '/../bridge/Bridge.gs', 'utf8'), ctx);
  var r1 = ctx.mail_({ to: 'a@example.test', subject: 's', body: 'b', attachments: [{ name: 'n.pdf', mime: 'application/pdf', b64: Buffer.from('%PDF-1').toString('base64') }] });
  check(r1.ok && r1.attached === 1 && got.attachments[0].n === 'n.pdf' && got.attachments[0].b.toString() === '%PDF-1', 'paper mail: the bridge attaches the PDF');
  var r2 = ctx.mail_({ to: 'a@example.test', subject: 's', body: 'b' }); check(r2.ok && r2.attached === 0 && !('attachments' in got), 'paper mail: other emails go as before');
})();
// ---- the Best Gas Newspaper screen: the chatbot's own pages, over the app ----
(function () {
  var mk = function (id, role, x) { c.writeRow(S.USERS, Object.assign({ id: id, name: id + ' Name', email: id + '@example.test', role: role, active: true, language: 'en', languageChosen: true }, x)); };
  mk('nA', 'admin'); mk('nAm', 'cluster_manager'); mk('nCol', 'collector'); mk('nDr', 'driver'); mk('nSm', 'store_manager');
  c.writeRow(S.CLUSTERS, { id: 'npC2', name: 'South', clusterManagerUserId: 'nAm' });
  var st = c.readSheet(S.STORES).filter(function (x) { return x.id === 'npS12'; })[0]; st.storeManagerUserId = 'nSm'; c.writeRow(S.STORES, st); c.resetExecMemo_();
  var get = function (id, q) { c.resetExecMemo_(); return c.actionGetNewspaper_(q || {}, U(id)); };
  var a = get('nA'), card = {}; c.waAnswer_(U('nA'), 'yday', card, '');
  var pdf = c.waPaperPage_(card.page, card.news, 'en'), strip = function (p) { var o = JSON.parse(JSON.stringify(p)); delete o.foot; return JSON.stringify(o); };
  check(a.ok && strip(a.page) === strip(pdf), 'screen: every block of the PDF, figure for figure');
  check(a.vision && a.vision.outlook.length && a.vision.recommendations.length, 'screen: the outlook and the recommendations of the chat come too');
  check(a.cars && a.cars.day === yday && a.page.b[a.cars.at].k === 'section' && a.page.b[a.cars.at].t !== 'Branches', 'screen: the cars go after the branches');
  check(a.menu.map(function (m) { return m.k; }).join() === 'yday,today,week,mtd,lastm,full,report,monthly,collect,compare,cash,pending,ytd,lasty' && a.menu.every(function (m) { return m.t; }), 'screen: every chatbot report is on it');
  ['en', 'ar', 'ur'].forEach(function (lg) {
    a.menu.forEach(function (m) {
      var r = get('nA', { report: m.k, lang: lg, period: 'week' });
      check(r.ok && ((m.k === 'lastm' || m.k === 'mtd' || m.k === 'ytd' || m.k === 'lasty') && !r.page ? !!r.note : r.page && r.page.lang === lg && r.page.b.length) && !/undefined|NaN|\{[a-z]\}/.test(JSON.stringify(r)), 'screen: ' + m.k + ' in ' + lg + ' (' + (r.error || r.note || 'ok') + ')');
      if (process.argv[2]) fs.writeFileSync(process.argv[2] + '/scr-' + m.k + '-' + lg + '.json', JSON.stringify(r));
    });
  });
  // ---- this year and last year ----
  (function () {
    var t0 = c.todayRiyadh_, y0 = c.yesterdayRiyadh_, r0 = c.readSheetRO_, at = function (t, first) {
      c.todayRiyadh_ = function () { return t; }; c.yesterdayRiyadh_ = function () { return c.waAddDays_(t, -1); };
      c.readSheetRO_ = function (n) { return n === S.ENTRIES ? [{ date: '2020-01-01', voided: true }, { date: first }, { date: t }] : r0(n); };
      var T = c.waT_('en'), a = c.waPeriod_(' | #ytd', T), b = c.waPeriod_('#city:x | #lasty', T);
      return [a.from, a.to, a.pFrom, a.pTo, b.from, b.to, b.pFrom, b.pTo].join(' ');
    };
    check(at('2027-01-01', '2026-10-01') === '2027-01-01 2027-01-01 2026-09-30 2026-09-30 2026-10-01 2026-12-31 2026-09-30 2026-09-30', 'year: on 1 January this year is today, last year starts where the records start');
    check(at('2027-11-15', '2026-10-01') === '2027-01-01 2027-11-14 2026-09-30 2026-09-30 2026-10-01 2026-12-31 2026-09-30 2026-09-30', 'year: never set against a year the records cover only in part');
    check(at('2028-03-01', '2026-10-01') === '2028-01-01 2028-02-29 2027-01-01 2027-02-28 2027-01-01 2027-12-31 2026-09-30 2026-09-30', 'year: the same days of a full year, 29 February included');
    check(at('2029-01-02', '2026-10-01') === '2029-01-01 2029-01-01 2028-01-01 2028-01-01 2028-01-01 2028-12-31 2027-01-01 2027-12-31', 'year: a full year against the full year before');
    var mon = function (t) { at(t, '2026-10-01'); var p = c.waPeriod_('month', c.waT_('en')); return [p.from, p.to, p.pFrom, p.pTo, p.label].join(' '); };
    check(mon('2027-01-01') === '2027-01-01 2027-01-01 2026-12-01 2026-12-01 this month so far', 'month: on the 1st this month is the new month');
    check(mon('2027-01-02') === '2027-01-01 2027-01-01 2026-12-01 2026-12-01 this month to yesterday' && mon('2027-03-31') === '2027-03-01 2027-03-30 2027-02-01 2027-02-28 this month to yesterday', 'month: from the 2nd it runs to yesterday');
    c.todayRiyadh_ = t0; c.yesterdayRiyadh_ = y0; c.readSheetRO_ = r0; c.resetExecMemo_();
    ['ytd', 'lasty'].forEach(function (rp) { var p = c.waPeriod_('#' + rp, c.waT_('en')), own = live(function (e) { return e.date >= p.from && e.date <= p.to; }).reduce(function (t, e) { return t + c.entrySalesTotal_(e); }, 0), r = get('nA', { report: rp, lang: 'en' });
      check(own > 0.004 ? r.page && near(Number(r.page.b.filter(function (b) { return b.k === 'hero'; })[0].value.replace(/,/g, '')), own) : !r.page && r.note, 'year: ' + rp + ' is the sum of its entries'); });
  })();
  ['ar', 'en', 'ur'].forEach(function (lg) { check(c.PENDING_KINDS_.every(function (k) { return c.waT_(lg).kinds[k]; }), 'chatbot: every kind of waiting item has its name (' + lg + ')'); });
  var hero = function (r) { var h = r.page.b.filter(function (b) { return b.k === 'hero'; })[0]; return Number(String(h.value).replace(/,/g, '')); };
  var of = function (f, d) { return sum(live(function (e) { return e.date === d && f(Number(e.locationId.slice(3))); }), gross); };
  check(near(hero(a), of(function () { return true; }, yday)) && near(hero(get('nA', { place: { locationId: 'npL3' } })), of(function (i) { return i === 3; }, yday)), 'screen: the total, and one branch alone, match the entries');
  check(near(hero(get('nA', { place: { city: 'جدة' } })), of(function (i) { return i >= 11; }, yday)) && near(hero(get('nA', { place: { areaId: 'npC1' } })), of(function (i) { return i < 9; }, yday)), 'screen: one city, one area');
  var wk = 0; for (var d = 1; d <= 7; d++) wk += of(function (i) { return i === 3; }, c.waAddDays_(today, -d));
  check(near(hero(get('nA', { report: 'week', place: { locationId: 'npL3' } })), wk), 'screen: a branch and a period together');
  var am = get('nAm'), amO = get('nAm', { place: { locationId: 'npL0' } });
  check(near(hero(am), of(function (i) { return i >= 9; }, yday)) && JSON.stringify(am.page).indexOf('Al Yasmin') < 0, 'screen: an area manager sees his own branches only');
  check(amO.ok && !(amO.page && hero(amO) > 0), 'screen: and nothing of another area when he asks for it');
  check(get('nAm', { report: 'compare' }).error === 'invalid_input' && get('nA', { report: '__proto__' }).error === 'invalid_input' && get('nA', { report: 'constructor', period: 'constructor' }).error === 'invalid_input', 'screen: only the reports of his own chatbot menu');
  check(get('nCol').error === 'forbidden' && get('nDr').error === 'forbidden' && c.actionGetNewspaperCars_({ day: yday }, U('nDr')).error === 'forbidden', 'screen: closed to those who do not read the sales reports');
  check(!c.actionGetNewspaperCars_({ day: 'x' }, U('nA')).ok && c.actionGetNewspaperCars_({ day: yday }, U('nA')).ok, 'screen: the cars answer on their own');
})();
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
