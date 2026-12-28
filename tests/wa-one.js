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
    check(!/https?:|\uD83D\uDD2D|\n\n\n/.test(j.msg.body) && (j.msg.body.match(/\uD83D\uDCA1/g) || []).length <= 1 && (j.msg.body.match(/^> /gm) || []).length <= 2, 'one headline and one insight at most: ' + n);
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
check(p1.sent.length === 0 && p1.jobs.length === 1 && p1.jobs[0].lang === 'en' && /yday/.test(p1.jobs[0].filename) && JSON.stringify(p1.jobs[0].spec).indexOf('الصفا') < 0, 'a tap sends only the file, for that branch alone');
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
