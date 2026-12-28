/* One WhatsApp message an answer, the PDF on a button, the month's free messages counted, and who may use the bot
 * (2026-12-28). node tests/wa-one.js */
var harness = require('./stub-harness.js'), crypto = require('crypto');
var pass = 0, fail = 0;
function check(ok, what) { if (ok) pass++; else { fail++; console.log('  ✗ ' + what); } }
var c = harness.buildContext(), S = c.SHEETS, D = c._debug, SECRET = 's3cret', GRAPH = 'https://graph.facebook.com/v21.0/P1/messages';
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function mk(id, role, phone, lg, x) { var salt = c.randomSalt_(); c.writeRow(S.USERS, Object.assign({ id: id, name: id + ' Name', email: id + '@example.test', role: role, active: true, language: lg || 'en', languageChosen: true, phone: phone, salt: salt, pass: c.hashPw_('Bootstrap#1', salt), mustChangePw: false }, x || {})); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
mk('oAdm', 'admin', '966520000001'); mk('oFin', 'finance', '966520000002', 'ar'); mk('oAm', 'cluster_manager', '966520000003', 'ur'); mk('oCol', 'collector', '966520000004'); mk('oNo', 'driver', '');
c.writeRow(S.CLUSTERS, { id: 'oC', name: 'North', clusterManagerUserId: 'oAm' });
[['oL1', 'Riyadh', 'النسيم'], ['oL2', 'Jeddah', 'الصفا'], ['oL3', 'Riyadh', 'العليا']].forEach(function (l) { c.writeRow(S.LOCATIONS, { id: l[0], name: l[2], city: l[1], clusterId: 'oC', collectorUserId: 'oCol' }); c.writeRow(S.STORES, { id: l[0] + 's', name: l[2], locationId: l[0] }); });
var today = c.todayRiyadh_(), dayBack = function (k) { var d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - k); return d.toISOString().slice(0, 10); };
for (var k = 0; k < 40; k++) ['oL1', 'oL2', 'oL3'].forEach(function (l, i) { c.writeRow(S.ENTRIES, { id: 'oe' + k + l, submissionId: 'os' + k + l, date: dayBack(k), sourceType: 'store', sourceId: l + 's', locationId: l, cashSales: 1000 + k * 10 + i, posSales: 200 + i, enteredBy: 'oAm', createdAt: new Date().toISOString() }); });
[['WA_TOKEN', 'T'], ['WA_PHONE_ID', 'P1'], ['WA_APP_SECRET', SECRET], ['WA_CARD_URL', 'https://cards.example/wa-card/'], ['WA_CARD_KEY', 'card-key-for-tests-0123456789']].forEach(function (p) { c.setScriptProp_(p[0], p[1]); });
var okAll = function (url) { return url === GRAPH ? { code: 200, body: '{"messages":[{"id":"x"}]}' } : { code: 404, body: '{}' }; };
D.urlFetch.responder = okAll;
var seq = 0, sign = function (b, s) { return 'sha256=' + crypto.createHmac('sha256', s || SECRET).update(b).digest('hex'); };
function hook(from, text, tap) {
  var body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'P1' }, messages: [tap ? { from: from, id: 'w' + (++seq), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: tap, title: 'x' } } } : { from: from, id: 'w' + (++seq), type: 'text', text: { body: text } }] } }] }] });
  D.urlFetch.log.length = 0; c.resetExecMemo_(); c.WA_PAGE_JOBS_ = null;
  ['oAdm', 'oFin', 'oAm', 'oCol'].forEach(function (u) { c.CacheService.getScriptCache().remove('war_' + u); });
  c.doPost({ postData: { contents: body, type: 'application/json' }, parameter: { wa: '1' }, headers: { 'x-hub-signature-256': sign(body) } });
  return { sent: D.urlFetch.log.filter(function (l) { return String(l.url).indexOf('graph.facebook') >= 0; }).map(function (l) { return JSON.parse(l.options.payload); }), jobs: c.WA_PAGE_JOBS_ || [] };
}
// what a person reads: not the "typing" sign
var answers = function (r) { return r.sent.filter(function (q) { return q.type; }); };
var btns = function (m) { return (((m || {}).interactive || {}).action || {}).buttons || []; };

// ---- every report, in every language: one message, with its full picture, within Meta's limits
[['ar', '966520000002'], ['en', '966520000001'], ['ur', '966520000003']].forEach(function (L) {
  ['today', 'yday', 'mtd', 'lastm', 'monthly', 'full', 'report', 'collect', 'compare', 'cash', 'pending'].forEach(function (it) {
    if (c.waMenuFor_(c.getById_(S.USERS, L[0] === 'ar' ? 'oFin' : L[0] === 'en' ? 'oAdm' : 'oAm')).indexOf(it) < 0) return;
    var pickable = L[0] !== 'ur' && c.WA_PICK_INTENTS_.indexOf(it) >= 0, r = hook(L[1], null, pickable ? 'p:' + it + ':' + L[0] + ':all' : 'i:' + it + ':' + L[0]), m = r.sent[0] || {}, x = m.interactive || {}, b = btns(m), n = L[0] + ' ' + it;
    check(n && r.sent.every(function (q) { return q.type !== 'image' && !(q.interactive && q.interactive.header && q.interactive.header.type === 'image'); }), 'no picture: ' + n);
    check(r.jobs.length === 1 ? answers(r).length === 0 : answers(r).length === 1, 'one answer, never two and never none: ' + n + ' (' + answers(r).length + ', ' + r.jobs.length + ')');
    if (!r.jobs.length) return;
    var j = r.jobs[0]; check(j.msg && j.msg.body.trim() && j.msg.body.length <= 1024 && j.msg.buttons.length === 3 && j.msg.buttons[2].reply.id === 'i:help:' + L[0], 'a few words and three buttons, the menu last: ' + n);
    check(!/https?:|\uD83D\uDD2D|\n\n\n/.test(j.msg.body) && (j.msg.body.match(/\uD83D\uDCA1/g) || []).length <= 1 && /^> [\u200E\u200F]?\S+ \*[^*]+\*$/.test(j.msg.body.split('\n')[0]) && !/^> .*\d\.\d\d/m.test(j.msg.body) && (j.msg.body.match(/(^|\n)> /g) || []).length <= 4, 'a quoted title and one insight at most, no figure in the quote: ' + n);
    check(!/[▲▼_→]|\(|\d\/\d/.test(j.msg.body) && j.msg.body.split('\n').every(function (l) { return (l.match(/\*/g) || []).length % 2 === 0 && (!l || (L[0] === 'en' ? /^(> |- |\d+\. )?\u200E/ : /^(> |- |\d+\. )?\u200F/).test(l)); }), 'whole bold marks, no arrows or slashes, every line in its own direction: ' + n);
    D.urlFetch.log.length = 0; c.resetExecMemo_(); c.waSendAnswerDoc_({ to: j.to, link: 'https://cards.example/f/a.pdf', filename: j.filename, msg: JSON.parse(JSON.stringify(j.msg)) });
    var o = D.urlFetch.log.map(function (l) { return JSON.parse(l.options.payload); });
    check(o.length === 1 && o[0].type === 'interactive' && o[0].interactive.header.type === 'document' && /\.pdf$/.test(o[0].interactive.header.document.filename) && o[0].interactive.body.text.length <= 1024 && !('laid' in o[0]), 'the PDF, the words and the buttons in one message: ' + n);
  });
});
// ---- the PDF only for who taps: no words, the same report and place, once a minute
var y = hook('966520000001', null, 'p:yday:en:#loc:oL1'), pdf = 'd:yday:en:#loc:oL1';   // the button of messages sent before 2026-12-29
check(y.jobs.length === 1 && JSON.stringify(y.jobs[0].spec).indexOf('الصفا') < 0 && y.jobs[0].cars && y.jobs[0].cars.place.locationId === 'oL1', 'the PDF of a branch holds that branch alone');
check(y.sent.some(function (q) { return q.status === 'read' && q.message_id && q.typing_indicator; }), 'the chat shows typing while the file is made');
var p1 = hook('966520000001', null, pdf);
check(p1.sent.length === 0 && p1.jobs.length === 1 && p1.jobs[0].lang === 'en' && /^BestGas-Sales-\d{4}-\d\d-\d\d\.pdf$/.test(p1.jobs[0].filename) && JSON.stringify(p1.jobs[0].spec).indexOf('الصفا') < 0, 'a tap sends only the file, for that branch alone');
check(p1.jobs[0].cars && p1.jobs[0].cars.place && p1.jobs[0].cars.place.locationId === 'oL1', 'its cars are of that branch too');
var p2 = hook('966520000001', null, pdf); check(!p2.sent.length && !p2.jobs.length, 'a second tap within a minute asks for nothing');
var tp = hook('966520000001', 'yesterday sales in Riyadh'); check(tp.jobs.length === 1 && JSON.stringify(tp.jobs[0].spec).indexOf('الصفا') < 0, 'a typed place is kept');
check(hook('966520000001', null, 'd:nonsense:en:').jobs.length === 0, 'an unknown report makes no file');
// what the PDF of another role holds stays his own
var am = hook('966520000003', null, 'd:yday:ur:'); check(am.sent.length === 0 && am.jobs.length === 1, 'an area manager gets his own file');
D.urlFetch.log.length = 0; c.waPdfFail_({ to: '966520000001', lang: 'ar' }); check(/PDF/.test(D.urlFetch.log[0].options.payload), 'a file that could not be made is said in words');
// the file was not made, or Meta refuses it: the words with their buttons, then plain words, never silence
var one = function (e, no) { var s = []; D.urlFetch.responder = function (u, o) { var p = JSON.parse(o.payload); s.push(p); return no(p) ? { code: 400, body: '{"error":{"message":"bad"}}' } : { code: 200, body: '{}' }; }; c.resetExecMemo_(); c.waSendAnswerDoc_(e); return s; };
var jm = y.jobs[0], ev = function (x) { return Object.assign({ to: jm.to, filename: jm.filename, msg: JSON.parse(JSON.stringify(jm.msg)) }, x || {}); };
var s1 = one(ev(), function () { return false; }); check(s1.length === 1 && s1[0].type === 'interactive' && !s1[0].interactive.header, 'no file: the words and the buttons go');
var s2 = one(ev({ link: 'https://cards.example/f/a.pdf' }), function (p) { return p.interactive && p.interactive.header; }); check(s2.length === 2 && !s2[1].interactive.header, 'Meta refuses the file: the words still go');
var s3 = one(ev(), function (p) { return p.type === 'interactive'; }); check(s3[s3.length - 1].type === 'text' && /Sales/i.test(s3[s3.length - 1].text.body), 'Meta refuses the buttons: plain words');
D.urlFetch.responder = okAll;
// long words with no picture: one text, whole lines, with the way to the menu
var long = []; for (var q = 0; q < 200; q++) long.push('Line ' + q + ' with a figure of 1,234.50'); D.urlFetch.log.length = 0;
c.waSendAnswer_('966520000001', 'en', 'pending', long.join('\n'), null); var lm = D.urlFetch.log.map(function (l) { return JSON.parse(l.options.payload); });
check(lm.length === 1 && lm[0].type === 'text' && lm[0].text.body.length <= 4096 && /Send \*menu\*/.test(lm[0].text.body) && lm[0].text.body.split('\n').filter(function (l) { return /^Line/.test(l); }).every(function (l) { return /1,234\.50$/.test(l); }), 'long words go as one text and no figure is cut in half');
check(c.waFit_('a\nb\nc', 4, '') === 'a\nb' && c.waFit_('abcdefgh', 5, '').length <= 5, 'words are cut at a line');

// ---- the words are the figures: raw data laid out, every amount one the data holds
var RT = c.waT_('ar'), Y = c.yesterdayRiyadh_(), body = function (d, l) { return c.waRender_(d, l).body.replace(/[\u200E\u200F]/g, ''); };
var SD = { gross: 1234567.89, plusT: 1000, full: 1235567.89, lessT: 45678.9, toCollect: 1189888.99, dep: 400000.5, net: 789888.49, products: [{ name: 'أسطوانة *حديد* 11', units: 1200 }, { name: 'فايبر', units: 90.5 }, { name: 'ج', units: 5 }, { name: 'د', units: 4 }],
  branches: [{ name: 'فرع_الأجياد', v: 700000.11 }, { name: 'العكيشية', v: 500000 }, { name: 'الربوة', v: 34567.78 }, { name: 'صفر', v: 0 }] };
['ar', 'en', 'ur'].forEach(function (l) {
  var t = body({ i: 'yday', sd: SD, prev: { gross: 1000000 }, day: Y, rng: null, missing: 2, scope: 'x', vis: { acts: [{ k: 'rMissing', n: 2, names: ['أ', 'ب'] }], trend: { last7Days: 1, previous7Days: 2 } } }, l);
  ['1,234,567.89', '1,000.00', '1,235,567.89', '45,678.90', '1,189,888.99', '400,000.50', '789,888.49', '700,000.11', '34,567.78', '1,299.5', '1,200', '23.5%'].forEach(function (v) { check(t.indexOf(v) >= 0, l + ' shows ' + v); });
  check(t.indexOf('🟢') < 0 && t.indexOf('📌') > 0 && t.indexOf('💡') < 0 && !/حديد\*|_الأجياد/.test(t), l + ': a task goes before the trend, a name cannot break the bold');
  check(/\n\*[^*]*3[^*]*5\*\n|\n\*[^*]*5[^*]*3\*\n|\n\*[^*]*4[^*]*6\*\n|\n\*[^*]*6[^*]*4\*\n/.test(t), l + ': branches with no entry are said in bold');
  var dn = body({ i: 'yday', sd: SD, prev: { gross: 2000000 }, day: Y, missing: 0 }, l), eq = body({ i: 'yday', sd: SD, prev: { gross: 1234567.89 }, day: Y, missing: 0 }, l), no = body({ i: 'yday', sd: SD, prev: { gross: 0 }, day: Y, missing: 0 }, l);
  check(dn.indexOf('🔴') > 0 && dn.indexOf('38.3%') > 0 && !/[🟢🔴]/u.test(eq) && !/\d%/.test(eq) && !/\d%/.test(no), l + ': a fall, no change, and nothing to compare with');
  // cash that is still open shows even on a day without requests
  var cl = { n: 0, total: 0, dep: 0, rem: 0, shortT: 0, stages: [], openN: 3, open: 9876.5, byCol: [['سلطان', 9000], ['ب', 876.5]] }, cp = { from: Y, to: Y };
  check(body({ i: 'collect', cl: cl, p: cp }, l).indexOf('9,876.50') > 0, l + ': open cash is never hidden by an empty day');
  var c2 = body({ i: 'collect', cl: Object.assign({}, cl, { n: 4, total: 1000, dep: 250, rem: 750, shortT: 12.5, stages: [[['held', 'عهدة'], 2, 500], [['disputed', 'خلاف'], 1, 250]] }), p: cp }, l);
  check(['1,000.00', '250.00', '25.0%', '750.00', '12.50', '500.00'].every(function (v) { return c2.indexOf(v) > 0; }), l + ': a day of collections in full');
  var ks = Object.keys(c.waT_(l).kinds), by = {}; ks.forEach(function (k, i) { by[k] = { count: i + 1, amount: 1000000.25 * i }; });
  var pn = c.waRender_({ i: 'pending', order: ks, by: by }, l).body; check(pn.length <= 1024 && pn.indexOf(String(ks.length * (ks.length + 1) / 2)) > 0, l + ': every kind of waiting item counted, within the limit');
  var rows = []; for (var q = 0; q < 24; q++) rows.push({ gross: 1000000 + q, prev: q === 23 ? 900000 : undefined, s: { ym: (q < 12 ? '2025-' : '2026-') + ('0' + (q % 12 + 1)).slice(-2), partial: q === 23, pFrom: '2026-11-01', pTo: '2026-11-27' } });
  var mo = body({ i: 'monthly', n: 24, from: '2025-01-01', to: '2026-12-27', ml: { rows: rows, gross: 24000276, best: rows[23] }, scope: 'x' }, l); check(mo.length <= 1024 && mo.indexOf('24,000,276.00') > 0 && mo.indexOf('11.1%') > 0, l + ': two years of months within the limit');
  check(c.WA_RD_[l] && Object.keys(c.WA_RD_.ar).every(function (k) { return c.WA_RD_[l][k] !== undefined; }), l + ': every word is there');
});
// what the last review found
var LR = '\u200E', RL = '\u200F';
['ar', 'en', 'ur'].forEach(function (l) {
  var T3 = c.waT_(l), neg = Object.assign({}, SD, { toCollect: -1500, net: -1700.5, branches: [{ name: 'الصفا 2', v: 700 }, { name: 'Olaya', v: 300 }] });
  var raw = c.waRender_({ i: 'yday', sd: neg, prev: null, day: Y, missing: 0 }, l).body;
  check(raw.indexOf(LR + '-1,500.00') > 0 && raw.indexOf(LR + '-1,700.50') > 0, l + ': a net below zero keeps its minus');
  check(l === 'en' ? raw.indexOf('الصفا 2' + LR + ': 700.00') > 0 : raw.indexOf('Olaya' + RL + ': 300.00') > 0, l + ': a name in the other script does not move its figure');
  var f1 = body({ i: 'full', sd: SD, prev: null, missing: null, out: null, held: 0, pendN: 5, per: [], colRem: 0, vis: { acts: [{ k: 'rPending', n: 5 }] } }, l);
  check(f1.indexOf('*' + c.WA_RD_[l].nowH + '*') < 0, l + ': no heading over nothing');
  var six = { n: 0, stages: [], openN: 6, open: 120000, byCol: ['a', 'b', 'c', 'd', 'e', 'f'].map(function (x) { return [x, 20000]; }) };
  check((body({ i: 'collect', cl: six, p: { from: Y, to: Y } }, l).match(/: 20,000\.00/g) || []).length === 3 && body({ i: 'collect', cl: six, p: { from: Y, to: Y } }, l).indexOf('60,000.00') > 0, l + ': the collectors left out are added up in one row');
  var td = c.todayRiyadh_, yd = c.yesterdayRiyadh_;
  c.todayRiyadh_ = function () { return '2027-01-01'; }; c.yesterdayRiyadh_ = function () { return '2026-12-31'; };
  try {
    var j = body({ i: 'mtd', sd: SD, prev: { gross: 1000000 }, rng: { label: T3.pMonth, from: '2026-12-01', to: '2026-12-31' }, missing: null }, l);
    check(j.indexOf(c.WA_RD_[l].lastm) > 0 && j.indexOf(c.WA_RD_[l].bMtd) < 0, l + ': on 1 January the month to yesterday is last month');
    var pf = body({ i: 'full', sd: SD, prev: null, missing: 0, out: 1, held: 0, pendN: 0, per: [{ k: 'm', from: '2026-11-01', to: '2026-11-30', g: 5, pg: 4 }], colRem: 0 }, l);
    check(pf.indexOf('*' + c.WA_RD_[l].m + ':') < 0, l + ': on 1 January November is not called last month');
  } finally { c.todayRiyadh_ = td; c.yesterdayRiyadh_ = yd; }
});
check(c.waRtl_('سطر\n\nسطر').split('\n')[1] === '', 'an empty line gets no mark, so a full message is not cut');
var dash0 = c.actionDashboard_; c.actionDashboard_ = function () { return { heldAmount: 0, companyOutstanding: 9e6 }; };
try {
  var adm = c.readSheet(c.SHEETS.USERS).filter(function (u) { return u.role === 'admin'; })[0], lid = c.readSheet(c.SHEETS.LOCATIONS)[0].id;
  var hasOut = function (pl) { return c.waVision_(adm, 'en', pl, null).acts.some(function (a) { return a.k === 'rOut'; }); };
  check(hasOut(null) && !hasOut({ locationId: lid, name: 'x' }), 'the company cash is a note for the company, never for one branch');
} finally { c.actionDashboard_ = dash0; }

// nothing entered yet: the same layout, on its own, and never silence
var wq = c.waRender_({ i: 'today', sd: { branches: [], products: [] }, day: c.todayRiyadh_(), missing: null }, 'ar');
D.urlFetch.log.length = 0; c.waSendAnswerDoc_({ to: '966500000000', msg: c.waAnswerMsg_('ar', 'today', 'x', { d: { i: 'today', sd: { branches: [], products: [] }, day: c.todayRiyadh_(), missing: null } }) });
var em = JSON.parse(D.urlFetch.log[0].options.payload); check(em.type === 'interactive' && !em.interactive.header && /^> /.test(em.interactive.body.text) && em.interactive.body.text.indexOf(c.WA_RD_.ar.noSales) > 0 && wq.body.length > 0, 'nothing entered yet is said in the same layout, without a file');
// each language's own direction survives the way out, and refused words stay as they were laid out
D.urlFetch.log.length = 0; c.waPost_({ laid: true, type: 'text', text: { body: '\u200E*Net: 5.00*\n\u200E1. العليا\u200E: 5.00' } });
var lo = JSON.parse(D.urlFetch.log[0].options.payload).text.body; check(lo.indexOf('\u200F') < 0 && lo.indexOf('> ') < 0, 'an English line with an Arabic name stays left to right');

// ---- the month's count
var rep = function (list, phone, sec) { var t = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: phone || 'P1' }, statuses: list } }] }] }); return { text: t, sig: sign(t, sec) }; };
var st = function (s, to, cat) { return Object.assign({ id: 'm' + (++seq), status: s, recipient_id: to || '966520000001' }, cat ? { pricing: { category: cat, billable: false } } : {}); };
var go = function (calls) { c.resetExecMemo_(); return c.waCountHooks_({ calls: calls }); };
var g = go([rep([st('sent'), st('delivered', null, 'service'), st('read')]), rep([st('delivered', '966520000002', 'service')]), rep([st('read', '966520000002', 'service')]), rep([st('delivered', '966599999999')])]);
check(g.added === 4 && g.n === 4, 'a message counts once, on delivered, or on read when Meta skips delivered (' + g.added + ')');
check(go([rep([st('delivered')], 'OTHER')]).added === 0 && go([rep([st('delivered')], null, 'wrong')]).added === 0 && go([rep([st('delivered', null, 'marketing')])]).added === 0 && go([{ text: '{', sig: '' }]).added === 0, 'another number, a wrong signature, a paid template and a broken report are not counted');
var u = JSON.parse(c.scriptProps_().WA_USED); check(u.by.oAdm === 1 && u.by.oFin === 2 && u.by.other === 1 && u.m === today.slice(0, 7), 'and for whom (' + JSON.stringify(u) + ')');
var many = function (n) { var a = []; while (n--) a.push(st('delivered', null, 'service')); return [rep(a)]; };
D.mail = D.mail || []; var mails = function () { return (D.sentMail || D.mails || D.mail || []).length; }, m0 = mails();
var w1 = go(many(790)), w2 = go(many(10)), w3 = go(many(5)), w4 = go(many(160));
check(!w1.warned && w2.warned === 800 && !w3.warned && w4.warned === 950 && !go(many(100)).warned, 'the admins are told at 800 and at 950, once each (' + [w1.warned, w2.warned, w3.warned, w4.warned] + ')');
c.setScriptProp_('WA_USED', JSON.stringify({ m: '2020-01', n: 999, by: {}, warned: 950 })); c.resetExecMemo_();
check(go(many(1)).n === 1 && JSON.parse(c.scriptProps_().WA_USED).warned === 0, 'a new month starts at zero');

// ---- who may use the bot
var A = tok('oAdm'), use = function (x, t) { c.resetExecMemo_(); return call(Object.assign({ action: 'adminWhatsAppUse', token: t || A }, x || {})); };
var v = use(); check(v.ok && v.users === null && v.free === 1000 && v.people.length === 4 && !v.people.some(function (p) { return p.id === 'oNo'; }) && v.people.filter(function (p) { return p.id === 'oAdm'; })[0].asked > 5, 'the admin sees everyone with a phone, their questions and the use (' + JSON.stringify(v).slice(0, 200) + ')');
check(JSON.stringify(v).indexOf('9665') < 0, 'no phone number is sent back');
['oFin', 'oAm', 'oCol'].forEach(function (id) { check(!use({ data: { users: null } }, tok(id)).ok, 'only the admin: ' + id); });
check(!use({ data: { users: 'x' } }).ok && !call({ action: 'adminWhatsAppUse' }).ok, 'nonsense and strangers are refused');
var ch = use({ data: { users: ['oFin', 'oFin', 'ghost', '__proto__'] } }); check(ch.ok && ch.users.join() === 'oFin', 'only real people are kept, once each');
check(hook('966520000002', '4').sent.length === 1 && hook('966520000001', '4').sent.length === 0 && hook('966520000004', 'hello').sent.length === 0, 'the chosen person is answered, the others get nothing');
hook('966520000004', 'stop'); c.resetExecMemo_(); check(c.waOptedOut_('oCol') && D.urlFetch.log.length === 0, 'a STOP from somebody not chosen is still kept, silently');
var au = c.readSheet(S.AUDIT); check(au.filter(function (a) { return a.action === 'whatsapp_not_chosen' && a.userId === 'oCol'; }).length === 1 && au.some(function (a) { return a.action === 'whatsapp_bot_people'; }), 'the choice is on the audit trail, and a refused person once');
check(use({ data: { users: null } }).users === null && hook('966520000001', '4').sent.length === 1, 'and everyone again');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
