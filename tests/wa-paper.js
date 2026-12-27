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
// ---- every morning at nine ----
(function () {
  var D = c._debug, mk = function (id, role, phone, lg, x) { c.writeRow(S.USERS, Object.assign({ id: id, name: id + ' Name', email: id + '@example.test', role: role, active: true, language: lg, languageChosen: true, phone: phone }, x || {})); };
  mk('mA', 'admin', '966511000001', 'ar'); mk('mB', 'admin', '966511000002', 'ar'); mk('mE', 'admin', '966511000003', 'en'); mk('mOff', 'admin', '966511000004', 'en', { active: false });
  mk('mStop', 'admin', '966511000005', 'en'); mk('mCm', 'cluster_manager', '966511000006', 'ar'); mk('mCol', 'collector', '966511000007', 'ar');
  mk('mFin', 'finance', '966511000008', 'ar'); mk('mAcc', 'accountant', '966511000009', 'ar'); mk('mOps', 'operations_manager', '966511000010', 'ar'); mk('mDep', 'deputy_operations_manager', '966511000011', 'ar'); mk('mSm', 'store_manager', '966511000012', 'ar'); mk('mDrv', 'driver', '966511000013', 'ar');
  c.writeRow(S.CLUSTERS, { id: 'npC2', name: 'South', clusterManagerUserId: 'mCm' });
  c.resetExecMemo_();
  check(c.waPaperStart_({}).off === true, 'morning paper: nothing before WhatsApp is set up');
  c.setScriptProp_('WA_TOKEN', 'T'); c.setScriptProp_('WA_PHONE_ID', 'P1'); c.setScriptProp_('WA_OPTOUT', JSON.stringify(['mStop'])); c.resetExecMemo_();
  var a = c.waPaperStart_({}); c.resetExecMemo_(); var b = c.waPaperStart_({});
  check(a.people.map(function (p) { return p.id; }).sort().join() === 'mA,mAcc,mB,mCm,mDep,mE,mFin,mOps' && a.day === yday, 'morning paper: every manager with a phone who did not send STOP, and no collector, branch manager or driver (' + JSON.stringify(a.people) + ')');
  var kOf = {}; a.people.forEach(function (p) { kOf[p.id] = p.key; });
  check(kOf.mA === kOf.mB && kOf.mA === kOf.mFin && kOf.mA !== kOf.mCm && b.already === true && !b.people.length, 'morning paper: one paper for the same readers, and once a day');
  c.setScriptProp_('WA_PAPER_ROLES', 'cluster_manager'); c.resetExecMemo_();
  var only = c.waPaperStart_({ force: true }).people;
  check(only.length === 1 && only[0].key === 'mCm|ar', 'morning paper: the roles can be narrowed, and an area manager gets a paper of his own');
  var w = c.waPaperFor_({ userId: 'mA' }), wm = c.waPaperFor_({ userId: 'mCm' });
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
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
